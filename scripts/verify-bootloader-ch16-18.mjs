#!/usr/bin/env node
import assert from 'node:assert/strict';
import {gzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {spawn,spawnSync} from 'node:child_process';
import {mkdirSync,readFileSync,writeFileSync,copyFileSync,openSync,closeSync,writeSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
const repo=fileURLToPath(new URL('../',import.meta.url));
const work=resolve(process.env.BOOT_REVIEW_WORK??'/private/tmp/bootloader-review-20261130');
const lab=join(work,'ch16-18'),build=join(work,'uboot-ab');mkdirSync(lab,{recursive:true});
const put=(n,v)=>writeFileSync(join(lab,n),v);put('results.log','');put('commands.log','');
const pass=s=>{console.log('PASS '+s);writeFileSync(join(lab,'results.log'),'PASS '+s+'\n',{flag:'a'});};
const hashes={};
for(const n of ['chapter16-verified-boot.md','chapter17-ab-update.md','chapter18-efi-in-uboot.md']){
 const p='src/content/blog/embedded/bootloader/'+n,t=readFileSync(join(repo,p),'utf8');
 const old=spawnSync('git',['show','HEAD:'+p],{cwd:repo,encoding:'utf8'});assert.equal(old.status,0);
 assert.equal(t.split('---')[1],old.stdout.split('---')[1]);assert.match(t,/^draft: false$/m);
 hashes[n]={beforeSha256:createHash('sha256').update(old.stdout).digest('hex'),afterSha256:createHash('sha256').update(t).digest('hex')};
}
function run(c,a,{expected=0}={}){const r=spawnSync(c,a,{cwd:lab,encoding:'utf8',timeout:60000,maxBuffer:4_000_000});writeFileSync(join(lab,'commands.log'),c+' '+a.join(' ')+'\n'+(r.stdout??'')+(r.stderr??'')+'\n',{flag:'a'});assert.equal(r.status,expected,r.stderr);return(r.stdout??'')+(r.stderr??'');}
function crc32(b){let c=0xffffffff;for(const v of b){c^=v;for(let i=0;i<8;i++)c=(c>>>1)^((c&1)?0xedb88320:0);}return(c^0xffffffff)>>>0;}
async function qemu(n,extra,commands){
 let out='',armed=false,i=0,expired=false;
 const args=['-machine','virt','-cpu','cortex-a57','-m','1024','-nographic','-monitor','none','-nic','none',...extra];put(n+'-args.json',JSON.stringify(args,null,2));
 const child=spawn('qemu-system-aarch64',args,{cwd:lab,stdio:['pipe','pipe','pipe']});
 const timer=setTimeout(()=>{expired=true;child.kill('SIGTERM');},60000);
 const collect=b=>{out+=b.toString();put(n+'.log',out);if(!armed&&/Hit any key to stop autoboot/.test(out)){armed=true;child.stdin.write('\n');}const prompts=(out.match(/(?:^|[\r\n])=> /g)??[]).length;if(armed&&prompts>i&&i<commands.length)child.stdin.write(commands[i++]+'\n');if(/\r?\nREVIEW_DONE\r?\n/.test(out))child.kill('SIGTERM');};
 child.stdout.on('data',collect);child.stderr.on('data',collect);await new Promise((ok,fail)=>{child.on('error',fail);child.on('close',ok);});clearTimeout(timer);
 assert.equal(expired,false,n+' timeout');assert.match(out,/\r?\nREVIEW_DONE\r?\n/);return out;
}
// All keys are disposable test fixtures, generated under the temporary lab.
const openssl='/opt/homebrew/opt/openssl@3/bin/openssl';
for(const dir of ['keys','other-keys']){mkdirSync(join(lab,dir),{recursive:true});run(openssl,['genpkey','-algorithm','RSA','-out',dir+'/dev.key','-pkeyopt','rsa_keygen_bits:2048']);run(openssl,['req','-batch','-new','-x509','-key',dir+'/dev.key','-out',dir+'/dev.crt','-subj','/CN=review-fixture']);}
copyFileSync(join(work,'ch13-15/valid.itb'),join(lab,'unsigned.itb'));
for(const f of ['kernel.bin','revA.dtb','revB.dtb'])copyFileSync(join(work,'ch13-15',f),join(lab,f));
// The kernel is a protocol fixture. Only bootm start is used, never bootm go.
const unsigned=readFileSync(join(work,'ch13-15/board.its'),'utf8');
const signed=unsigned.replace('conf-b { kernel="kernel"; fdt="fdt-b"; };','conf-b { kernel="kernel"; fdt="fdt-b"; signature-1 { algo="sha256,rsa2048"; key-name-hint="dev"; sign-images="kernel", "fdt"; }; };');
assert.notEqual(signed,unsigned);put('signed.its',signed);
copyFileSync(join(work,'ch04-06/packed.dtb'),join(lab,'control.dtb'));
run(join(build,'tools/mkimage'),['-f','signed.its','-k','keys','-K','control.dtb','-r','signed.itb']);
run(join(build,'tools/mkimage'),['-f','signed.its','-k','other-keys','other.itb']);
assert.equal(run('fdtget',['control.dtb','/signature/key-dev','required']).trim(),'conf');
assert.equal(run('fdtget',['control.dtb','/signature/key-dev','algo']).trim(),'sha256,rsa2048');
const sig=readFileSync(join(lab,'signed.itb')),payload=readFileSync(join(lab,'kernel.bin')),offset=sig.indexOf(payload);assert.ok(offset>0);const damaged=Buffer.from(sig);damaged[offset+129]^=1;put('damaged.itb',damaged);
const sigArgs=['-bios',join(build,'u-boot.bin'),'-dtb',join(lab,'control.dtb'),...['signed','unsigned','other','damaged'].flatMap((n,i)=>['-device','loader,file='+join(lab,n+'.itb')+',addr=0x'+(0x50000000+i*0x1000000).toString(16)])];
const siglog=await qemu('signature',sigArgs,['echo CASE_GOOD','bootm start 0x50000000#conf-b','echo CASE_UNSIGNED','bootm start 0x51000000#conf-b','echo CASE_OTHER','bootm start 0x52000000#conf-b','echo CASE_DATA','bootm start 0x53000000#conf-b','echo REVIEW_DONE']);
const section=(s,a,b)=>s.split('=> echo '+a)[1].split('=> echo '+b)[0];
assert.match(section(siglog,'CASE_GOOD','CASE_UNSIGNED'),/sha256,rsa2048:dev\+ OK/);
for(const [a,b] of [['CASE_UNSIGNED','CASE_OTHER'],['CASE_OTHER','CASE_DATA']])assert.match(section(siglog,a,b),/Failed to verify required signature/);
assert.match(section(siglog,'CASE_DATA','REVIEW_DONE'),/sha256,rsa2048:dev\+ OK/);assert.match(section(siglog,'CASE_DATA','REVIEW_DONE'),/Bad Data Hash/);assert.doesNotMatch(siglog,/Starting kernel/);
pass('required configuration key accepts real signed fixture, rejects unsigned/other-key and catches modified data in hash phase; payload never entered');

function flashes(prefix){const f=Buffer.alloc(64*1024*1024,0xff);readFileSync(join(build,'u-boot.bin')).copy(f);put(prefix+'0.raw',f);put(prefix+'1.raw',Buffer.alloc(64*1024*1024,0xff));return ['-drive','if=pflash,format=raw,unit=0,file='+join(lab,prefix+'0.raw'),'-drive','if=pflash,format=raw,unit=1,file='+join(lab,prefix+'1.raw')];}
const countArgs=flashes('count');
const count=await qemu('bootcount',countArgs,['setenv bootlimit 3','setenv upgrade_available 1','setenv bootcount 0',"setenv bootcmd 'echo TRY_COUNT=${bootcount}; reset'","setenv altbootcmd 'echo ROLLBACK_COUNT=${bootcount}; setenv upgrade_available 0; setenv bootcount 0; saveenv; echo REVIEW_DONE'",'saveenv','reset']);
for(const n of [1,2,3])assert.match(count,new RegExp('\\r?\\nTRY_COUNT='+n+'\\r?\\n'));assert.match(count,/\r?\nROLLBACK_COUNT=4\r?\n/);
const idle=await qemu('bootcount-disabled',countArgs,['setenv upgrade_available 0','setenv bootcount 99',"setenv bootcmd 'echo INACTIVE_COUNT=${bootcount}; echo REVIEW_DONE'",'saveenv','reset']);assert.match(idle,/\r?\nINACTIVE_COUNT=1\r?\n/);
pass('actual bootcount ENV persists attempts 1/2/3 and executes altbootcmd at 4; upgrade_available zero suppresses persisted count');

const rauc=`setenv bootargs
for BOOT_SLOT in "\${BOOT_ORDER}"; do
 if test "x\${bootargs}" != "x"; then
  echo SLOT_ALREADY_SELECTED
 elif test "x\${BOOT_SLOT}" = "xA"; then
  if test 0x\${BOOT_A_LEFT} -gt 0; then
   echo SELECT_A_LEFT=\${BOOT_A_LEFT}
   setexpr BOOT_A_LEFT \${BOOT_A_LEFT} - 1
   setenv bootargs rauc.slot=A
  fi
 elif test "x\${BOOT_SLOT}" = "xB"; then
  if test 0x\${BOOT_B_LEFT} -gt 0; then
   echo SELECT_B_LEFT=\${BOOT_B_LEFT}
   setexpr BOOT_B_LEFT \${BOOT_B_LEFT} - 1
   setenv bootargs rauc.slot=B
  fi
 fi
done
saveenv
printenv bootargs BOOT_A_LEFT BOOT_B_LEFT
`;
put('rauc.cmd',rauc);run(join(build,'tools/mkimage'),['-A','arm64','-O','linux','-T','script','-C','none','-d','rauc.cmd','rauc.scr']);
const raucArgs=[...flashes('rauc'),'-device','loader,file='+join(lab,'rauc.scr')+',addr=0x48000000'];
for(let i=0;i<4;i++){
 const commands=i===0?['setenv BOOT_ORDER "B A"','setenv BOOT_A_LEFT 3','setenv BOOT_B_LEFT 3']:[];
 const log=await qemu('rauc-'+i,raucArgs,[...commands,'source 0x48000000','echo REVIEW_DONE']);
 assert.match(log,new RegExp('\\r?\\nSELECT_'+(i<3?'B_LEFT='+(3-i):'A_LEFT=3')+'\\r?\\n'));
 assert.match(log,new RegExp('bootargs=rauc.slot='+(i<3?'B':'A')));
}
pass('actual RAUC-style old-hush slot loop persists B attempts 3/2/1 then selects A across four QEMU process boots; no OS success simulated');

// Create a disposable ESP and ext4 partition. Files are copied by real fatwrite.
put('efi.raw',Buffer.alloc(128*1024*1024));put('esp.fat',Buffer.alloc(64*1024*1024));
run('sgdisk',['--clear','--new=1:2048:+64M','--typecode=1:EF00','--new=2:0:0','--typecode=2:8300','efi.raw']);
run('mkfs.fat',['-F','32','esp.fat']);
const disk=openSync(join(lab,'efi.raw'),'r+'),fat=readFileSync(join(lab,'esp.fat'));writeSync(disk,fat,0,fat.length,1024*1024);closeSync(disk);
const efiArgs=['-bios',join(build,'u-boot.bin'),'-drive','if=none,id=vd,format=raw,file='+join(lab,'efi.raw'),'-device','virtio-blk-pci,drive=vd','-device','loader,file='+join(build,'lib/efi_loader/helloworld.efi')+',addr=0x48000000'];
const efisize=readFileSync(join(build,'lib/efi_loader/helloworld.efi')).length.toString(16);
const efi=await qemu('efi-save',efiArgs,['virtio scan','fatwrite virtio 0:1 0x48000000 hello.efi '+efisize,'efidebug boot add 1 old-syntax virtio 0:1 hello.efi',"efidebug boot add -b 1 review-efi virtio 0:1 hello.efi -s 'review-load-options'",'efidebug boot order 1','bootefi bootmgr','fatls virtio 0:1','echo REVIEW_DONE']);
assert.match(efi,/Usage:/);assert.match(efi,/Hello, world!/);assert.match(efi,/review-load-options/);assert.match(efi,/ubootefi.var/);
const reboot=await qemu('efi-reboot',efiArgs,['virtio scan','efidebug boot dump','efidebug boot order','printenv -e BootOrder','echo REVIEW_DONE']);
assert.match(reboot,/label: review-efi/);assert.match(reboot,/Boot0001: review-efi/);assert.match(reboot,/NV\|BS\|RT/);
pass('actual EFI boot add syntax, fatwrite and boot manager execute hello-world with load options; NV BootOrder survives process reboot in ESP ubootefi.var');
put('manifest.json',JSON.stringify({hashes,scope:'real RSA fixture validation, ENV bootcount, persisted RAUC-style chooser, EFI hello-world and ESP variable persistence',excluded:['physical board','production keys','Linux EFI stub execution','actual OTA installation','power-cut atomicity','OS mark-good integration'],signedKernel:'synthetic protocol fixture; bootm start only'},null,2)+'\n');
