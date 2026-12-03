#!/usr/bin/env node
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync,copyFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
const work=resolve(process.env.BOOT_REVIEW_WORK??'/private/tmp/bootloader-review-20261130');
const lab=join(work,'ch26-28/chain'),build=join(work,'ch26-28/tbb/qemu/debug');
mkdirSync(lab,{recursive:true});
const put=(n,v)=>writeFileSync(join(lab,n),v);
const hash=b=>createHash('sha256').update(b).digest('hex');
function run(c,a){const r=spawnSync(c,a,{cwd:lab,encoding:'utf8',timeout:60000,maxBuffer:4_000_000});put('commands.log',readFileSync(join(lab,'commands.log'),'utf8')+c+' '+a.join(' ')+'\n'+(r.stdout??'')+(r.stderr??''));assert.equal(r.status,0,r.stderr);return r.stdout;}
const pass=s=>{console.log('PASS '+s);writeFileSync(join(lab,'results.log'),'PASS '+s+'\n',{flag:'a'});};
put('commands.log','');put('results.log','');
const openssl=join(work,'ch26-28/openssl3/bin/openssl');
const fiptool=join(build,'tools/fiptool/fiptool');
const mkimage=join(work,'uboot-ubi/tools/mkimage');
const root=readFileSync(join(build,'rotpk_sha256.bin'));
run(openssl,['pkey','-in',join(build,'rot_key.pem'),'-pubout','-outform','DER','-out','rot-public.der']);
assert.equal(hash(readFileSync(join(lab,'rot-public.der'))),root.toString('hex'));
const locations={};for(const n of ['bl1','bl2','bl31'])locations[n]=readFileSync(join(build,n+'.bin')).indexOf(root);
assert.ok(locations.bl1>=0&&locations.bl2>=0);assert.equal(locations.bl31,-1);
const info=run(fiptool,['info',join(build,'fip.bin')]);put('fip-info.log',info);assert.equal((info.match(/certificate:/g)??[]).length,6);
pass('actual ROTPK public-key digest is embedded in BL1/BL2, absent from BL31; real FIP contains six certificates');
const bad=Buffer.from(readFileSync(join(work,'uboot-qemu/u-boot.bin')));const original=bad[0x1000];bad[0x1000]^=0xff;put('changed-bl33.bin',bad);
copyFileSync(join(build,'fip.bin'),join(lab,'changed.fip'));run(fiptool,['update','--nt-fw',join(lab,'changed-bl33.bin'),'changed.fip']);
const fip=readFileSync(join(lab,'changed.fip')),bl1=readFileSync(join(build,'bl1.bin'));const bios=Buffer.alloc(Math.max(bl1.length,0x40000+fip.length));bl1.copy(bios);fip.copy(bios,0x40000);put('changed.bios',bios);
const base=['-machine','virt,secure=on','-cpu','cortex-a57','-smp','2','-m','1024','-nographic','-monitor','none','-nic','none'];
async function boot(name,extra,commands,stop){let out='',armed=false,index=0,expired=false;const args=[...base,...extra];put(name+'-args.json',JSON.stringify(args,null,2));const p=spawn('qemu-system-aarch64',args,{cwd:lab,stdio:['pipe','pipe','pipe']});const timer=setTimeout(()=>{expired=true;p.kill('SIGTERM');},30000);const collect=b=>{out+=b.toString();put(name+'.log',out);if(!armed&&/Hit any key to stop autoboot/.test(out)){armed=true;p.stdin.write('\n');}const prompts=(out.match(/(?:^|[\r\n])=> /g)??[]).length;if(armed&&prompts>index&&index<commands.length)p.stdin.write(commands[index++]+'\n');if(stop.test(out))p.kill('SIGTERM');};p.stdout.on('data',collect);p.stderr.on('data',collect);await new Promise((ok,fail)=>{p.on('error',fail);p.on('close',ok);});clearTimeout(timer);assert.equal(expired,false,name+' timeout');assert.match(out,stop);return out;}
const rejected=await boot('changed-bl33',['-bios',join(lab,'changed.bios')],[],/Failed to load image id 5 \(-80\)/);assert.doesNotMatch(rejected,/U-Boot 2024/);pass('one-byte BL33 change with unchanged certificates is rejected with EAUTH before U-Boot');
run('qemu-system-aarch64',[...base.slice(0,8),'-machine','virt,secure=on,dumpdtb='+join(lab,'padded.dtb'),'-display','none']);
run('dtc',['-I','dtb','-O','dtb','-o','secure.dtb','padded.dtb']);
copyFileSync(join(lab,'secure.dtb'),join(lab,'linux.dtb'));run('fdtput',['-t','s','linux.dtb','/psci','method','smc']);
copyFileSync(join(work,'linux-export/Image'),join(lab,'Image'));
put('kernel.its',`/dts-v1/; / { description = "Local trust-chain verification"; #address-cells = <1>;
 images { kernel { data = /incbin/("Image"); type = "kernel"; arch = "arm64"; os = "linux"; compression = "none"; load = <0x40200000>; entry = <0x40200000>; hash-1 { algo = "sha256"; }; };
 fdt { data = /incbin/("linux.dtb"); type = "flat_dt"; arch = "arm64"; compression = "none"; hash-1 { algo = "sha256"; }; }; };
 configurations { default = "conf-1"; conf-1 { kernel = "kernel"; fdt = "fdt"; signature-1 { algo = "sha256,rsa2048"; key-name-hint = "dev"; sign-images = "kernel", "fdt"; }; }; }; };`);
for(const name of ['trusted','alternate']){mkdirSync(join(lab,name),{recursive:true});run(openssl,['req','-new','-x509','-newkey','rsa:2048','-nodes','-keyout',name+'/dev.key','-out',name+'/dev.crt','-subj','/CN=Local-'+name,'-days','2']);copyFileSync(join(lab,'secure.dtb'),join(lab,name+'.dtb'));run(mkimage,['-f','kernel.its','-k',name,'-K',name+'.dtb','-r',name+'.itb']);}
const common=['-bios',join(build,'qemu_fw.bios'),'-device','loader,file='+join(lab,'alternate.itb')+',addr=0x50000000'];
const no=await boot('trusted-dtb',[...common,'-dtb',join(lab,'trusted.dtb')],['bootm 0x50000000','echo REVIEW_DONE'],/\r?\nREVIEW_DONE\r?\n/);assert.match(no,/Failed to verify required signature/);assert.doesNotMatch(no,/Starting kernel/);
const yes=await boot('alternate-dtb',[...common,'-dtb',join(lab,'alternate.dtb')],['bootm 0x50000000'],/Booting Linux on physical CPU/);assert.match(yes,/sha256,rsa2048:dev\+ OK/);assert.match(yes,/Starting kernel/);
for(const text of [no,yes])assert.match(text,/BL2: Loading image id 5[\s\S]*U-Boot 2024\.04/);
pass('same authenticated BL33 rejects alternate-key FIT with trusted DTB and boots real Linux with matching alternate external DTB');
put('manifest.json',JSON.stringify({rootDigest:root.toString('hex'),locations,changedOffset:0x1000,originalByte:original,firmwareSha256:hash(readFileSync(join(build,'qemu_fw.bios'))),kernelSha256:hash(readFileSync(join(lab,'Image'))),scope:'owned disposable keys, QEMU secure machine, native full TBB build, real Linux entry; no physical trust anchor or production deployment'},null,2)+'\n');
