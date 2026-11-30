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
const lab=join(work,'ch13-15'),build=join(work,'uboot-io');mkdirSync(lab,{recursive:true});
const put=(n,v)=>writeFileSync(join(lab,n),v);put('results.log','');put('commands.log','');
const pass=s=>{console.log('PASS '+s);writeFileSync(join(lab,'results.log'),'PASS '+s+'\n',{flag:'a'});};
const hashes={};
for(const n of ['chapter13-env-bootcmd.md','chapter14-bootflow-bootmeth.md','chapter15-fit-image.md']){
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
 const timer=setTimeout(()=>{expired=true;child.kill('SIGTERM');},45000);
 const collect=b=>{out+=b.toString();put(n+'.log',out);if(!armed&&/Hit any key to stop autoboot/.test(out)){armed=true;child.stdin.write('\n');}const prompts=(out.match(/(?:^|[\r\n])=> /g)??[]).length;if(armed&&prompts>i&&i<commands.length)child.stdin.write(commands[i++]+'\n');if(/\r?\nREVIEW_DONE\r?\n/.test(out))child.kill('SIGTERM');};
 child.stdout.on('data',collect);child.stderr.on('data',collect);await new Promise((ok,fail)=>{child.on('error',fail);child.on('close',ok);});clearTimeout(timer);
 assert.equal(expired,false,n+' timeout');assert.match(out,/\r?\nREVIEW_DONE\r?\n/);return out;
}
const f0=Buffer.alloc(64*1024*1024,0xff);readFileSync(join(build,'u-boot.bin')).copy(f0);put('flash0.raw',f0);put('flash1.raw',Buffer.alloc(64*1024*1024,0xff));
const flashArgs=['-drive','if=pflash,format=raw,unit=0,file='+join(lab,'flash0.raw'),'-drive','if=pflash,format=raw,unit=1,file='+join(lab,'flash1.raw')];
const first=await qemu('env-save',flashArgs,['setenv greeting review-persisted','saveenv','setenv unsaved review-ram-only','setenv x 1',"setenv show_single 'echo SINGLE=${x}'",'setenv show_double "echo DOUBLE=${x}"','setenv x 2','run show_single','run show_double','setenv empty_me ""','env exists empty_me; echo EMPTY_RC=$?','setenv empty_me','env exists empty_me; echo DELETE_RC=$?','echo REVIEW_DONE']);
assert.match(first,/SINGLE=2/);assert.match(first,/DOUBLE=1/);assert.match(first,/EMPTY_RC=0/);assert.match(first,/DELETE_RC=1/);assert.match(first,/Saving Environment to Flash/);
const env=readFileSync(join(lab,'flash1.raw')).subarray(0,0x40000);assert.equal(env.readUInt32LE(0),crc32(env.subarray(4)));assert.match(env.subarray(4).toString(),/greeting=review-persisted\0/);assert.doesNotMatch(env.toString(),/unsaved=review/);
const second=await qemu('env-reboot',flashArgs,['printenv greeting unsaved','echo REVIEW_DONE']);assert.match(second,/Loading Environment from Flash\.\.\. OK/);assert.match(second,/greeting=review-persisted/);assert.match(second,/"unsaved" not defined/);
const bad=Buffer.from(env);bad[20]^=1;const ef=openSync(join(lab,'flash1.raw'),'r+');writeSync(ef,bad,0,bad.length,0);closeSync(ef);
const third=await qemu('env-corrupt',flashArgs,['printenv greeting','echo REVIEW_DONE']);assert.match(third,/bad CRC, using default environment/);assert.match(third,/"greeting" not defined/);
pass('real pflash save/reboot retains saved environment, drops RAM-only variable; CRC matches and one-byte corruption falls back');
pass('actual hush single/double quote expansion and empty-versus-deleted variable differ');

mkdirSync(join(lab,'root/boot'),{recursive:true});mkdirSync(join(lab,'root/extlinux'),{recursive:true});mkdirSync(join(lab,'root/efi/boot'),{recursive:true});
put('root/boot/boot.cmd','echo SCRIPT_CONTEXT=${devtype}:${devnum}:${distro_bootpart}\n');
run(join(build,'tools/mkimage'),['-A','arm64','-O','linux','-T','script','-C','none','-d','root/boot/boot.cmd','root/boot/boot.scr']);
put('root/extlinux/extlinux.conf','default review\nlabel review\n linux /boot/protocol-fixture.bin\n append console=ttyAMA0\n');
copyFileSync(join(work,'ch04-06/protocol-fixture.bin'),join(lab,'root/boot/protocol-fixture.bin'));
copyFileSync(join(build,'lib/efi_loader/helloworld.efi'),join(lab,'root/efi/boot/bootaa64.efi'));
copyFileSync(join(work,'ch10-12/gpt.raw'),join(lab,'bootflow.raw'));
copyFileSync(join(work,'ch10-12/fs.ext4'),join(lab,'fs.ext4'));run('mke2fs',['-q','-F','-t','ext4','-d',join(lab,'root'),'fs.ext4']);
const disk=openSync(join(lab,'bootflow.raw'),'r+'),fs=readFileSync(join(lab,'fs.ext4'));writeSync(disk,fs,0,fs.length,1024*1024);closeSync(disk);
const flow=await qemu('bootflow',['-bios',join(build,'u-boot.bin'),'-drive','if=none,id=vd,format=raw,file='+join(lab,'bootflow.raw'),'-device','virtio-blk-pci,drive=vd'],[
 'virtio scan','load virtio 0:1 0x48000000 /boot/boot.cmd','source 0x48000000','load virtio 0:1 0x48000000 /boot/boot.scr','source 0x48000000',
 'setenv devtype manual','setenv devnum 7','setenv distro_bootpart 3','source 0x48000000','bootflow scan -l virtio','bootflow select 1','bootflow boot','bootflow select 2','bootflow boot','setenv bootmeths "efi script"','bootmeth list','bootflow scan -l virtio','echo REVIEW_DONE']);
assert.match(flow,/Wrong image format/);assert.match(flow,/SCRIPT_CONTEXT=::/);for(const m of ['extlinux','script','efi'])assert.match(flow,new RegExp(m+'\\s+ready'));
assert.match(flow,/SCRIPT_CONTEXT=manual:7:3/);assert.match(flow,/SCRIPT_CONTEXT=virtio:0:1/);assert.match(flow,/Hello, world!/);assert.match(flow,/Boot failed \(err=-14\)/);assert.match(flow,/Failed to persist EFI variables/);
put('bootflow-after-order.log',flow.split('=> setenv bootmeths')[1]??'');
pass('real bootstd finds three filesystem candidates, rejects plain script and executes actual EFI hello-world; config candidate is never booted');

copyFileSync(join(work,'ch04-06/packed.dtb'),join(lab,'revA.dtb'));copyFileSync(join(work,'ch04-06/packed.dtb'),join(lab,'revB.dtb'));
run('fdtput',['-t','s','revA.dtb','/','compatible','vendor,review-a']);
const payload=readFileSync(join(work,'ch04-06/protocol-fixture.bin'));payload.write('review-fit-protocol-fixture',128);put('kernel.bin',payload);
copyFileSync(join(lab,'kernel.bin'),join(lab,'Image'));copyFileSync(join(lab,'revA.dtb'),join(lab,'virt-revA.dtb'));copyFileSync(join(lab,'revB.dtb'),join(lab,'virt-revB.dtb'));put('rootfs.cpio.gz',gzipSync(Buffer.from('format-only fixture')));
const article=readFileSync(join(repo,'src/content/blog/embedded/bootloader/chapter15-fit-image.md'),'utf8');put('article.its',article.match(/```dts\n([\s\S]*?)```/)[1]);run(join(build,'tools/mkimage'),['-f','article.its','article.itb']);assert.equal(run('fdtget',['article.itb','/images/fdt-2','type']).trim(),'flat_dt');assert.equal(run('fdtget',['article.itb','/images/fdt-2/hash-1','algo']).trim(),'sha256');pass('complete article ITS builds with both DTB nodes and SHA256 hashes; fixture initramfs is format-only');
const its=`/dts-v1/; / { description="review FIT"; #address-cells=<1>; images {
 kernel { data=/incbin/("kernel.bin"); type="kernel"; arch="arm64"; os="linux"; compression="none"; load=<0x40400000>; entry=<0x40400000>; hash-1 { algo="sha256"; }; };
 fdt-a { data=/incbin/("revA.dtb"); type="flat_dt"; arch="arm64"; compression="none"; hash-1 { algo="sha256"; }; };
 fdt-b { data=/incbin/("revB.dtb"); type="flat_dt"; arch="arm64"; compression="none"; hash-1 { algo="sha256"; }; };
 }; configurations { default="conf-a"; conf-a { kernel="kernel"; fdt="fdt-a"; }; conf-b { kernel="kernel"; fdt="fdt-b"; }; }; };`;
put('board.its',its);run(join(build,'tools/mkimage'),['-f','board.its','valid.itb']);
const valid=readFileSync(join(lab,'valid.itb')),offset=valid.indexOf(payload);assert.ok(offset>0);const corrupt=Buffer.from(valid);corrupt[offset+128]^=1;put('corrupt.itb',corrupt);
const changed=Buffer.from(payload);changed[128]^=1;put('kernel.bin',changed);run(join(build,'tools/mkimage'),['-f','board.its','rehashed.itb']);
const fit=await qemu('fit',['-bios',join(build,'u-boot.bin'),...['valid','corrupt','rehashed'].flatMap((n,i)=>['-device','loader,file='+join(lab,n+'.itb')+',addr=0x'+(0x50000000+i*0x1000000).toString(16)])],[
 'echo FIT_BEST','bootm start 0x50000000','echo FIT_EXPLICIT','bootm start 0x50000000#conf-a','echo FIT_BAD','bootm start 0x51000000#conf-b','echo FIT_DISABLED','setenv verify no','bootm start 0x51000000#conf-b','echo FIT_REHASH','setenv verify yes','bootm start 0x52000000#conf-b','echo REVIEW_DONE']);
assert.match(fit.split('=> echo FIT_EXPLICIT')[0],/Using 'conf-b' configuration/);
assert.match(fit.split('=> echo FIT_EXPLICIT')[1].split('=> echo FIT_BAD')[0],/Using 'conf-a' configuration/);
assert.match(fit.split('=> echo FIT_BAD')[1].split('=> echo FIT_DISABLED')[0],/Bad Data Hash/);
assert.doesNotMatch(fit.split('=> echo FIT_DISABLED')[1].split('=> echo FIT_REHASH')[0],/Bad Data Hash|sha256 error/);
assert.match(fit.split('=> echo FIT_REHASH')[1],/sha256\+ OK/);assert.doesNotMatch(fit,/Starting kernel/);
pass('real bootm start selects best compatible or explicit config, rejects corrupted hash, accepts disabled check and rehashed fixture; payload never entered');
put('manifest.json',JSON.stringify({hashes,scope:'real QEMU environment persistence, CRC failure, hush, bootstd, EFI hello-world, FIT parse/hash/config selection',excluded:['physical media endurance','power-cut atomicity','redundant-environment runtime','Linux kernel execution','FIT signature enforcement'],fitKernel:'synthetic ARM64 protocol fixture, bootm start only'},null,2)+'\n');
