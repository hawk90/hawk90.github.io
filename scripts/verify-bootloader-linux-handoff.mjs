#!/usr/bin/env node
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawn,spawnSync} from 'node:child_process';
import {mkdirSync,readFileSync,writeFileSync,copyFileSync,openSync,closeSync,ftruncateSync,writeSync} from 'node:fs';
import {join,resolve} from 'node:path';
const work=resolve(process.env.BOOT_REVIEW_WORK??'/private/tmp/bootloader-review-20261130');
const lab=join(work,'linux-handoff'),build=join(work,'uboot-ab');mkdirSync(lab,{recursive:true});
const put=(n,v)=>writeFileSync(join(lab,n),v);put('commands.log','');put('results.log','');
function run(c,a){const r=spawnSync(c,a,{cwd:lab,encoding:'utf8',timeout:60000,maxBuffer:2_000_000});writeFileSync(join(lab,'commands.log'),c+' '+a.join(' ')+'\n'+r.stdout+r.stderr,{flag:'a'});assert.equal(r.status,0,r.stderr);return r.stdout;}
function sparse(n,s){const fd=openSync(join(lab,n),'w');ftruncateSync(fd,s);closeSync(fd);}
const image=readFileSync(join(work,'linux-export/Image')),initrd=readFileSync(join(work,'linux-export/initrd.gz'));
const sha=b=>createHash('sha256').update(b).digest('hex');const checks=readFileSync(join(work,'linux-export/SHA256SUMS'),'utf8');assert.ok(checks.includes(sha(image)));assert.ok(checks.includes(sha(initrd)));
mkdirSync(join(lab,'root/boot'),{recursive:true});mkdirSync(join(lab,'root/extlinux'),{recursive:true});put('root/boot/Image',image);put('root/boot/initrd.gz',initrd);
put('root/extlinux/extlinux.conf','default real\nlabel real\n linux /boot/Image\n initrd /boot/initrd.gz\n append console=ttyAMA0 earlycon review=extlinux\n');
sparse('disk.raw',256*1024*1024);sparse('fs.ext4',128*1024*1024);run('sgdisk',['--clear','--new=1:2048:+128M','--typecode=1:8300','disk.raw']);run('mke2fs',['-q','-F','-t','ext4','-d',join(lab,'root'),'fs.ext4']);const disk=openSync(join(lab,'disk.raw'),'r+'),fs=readFileSync(join(lab,'fs.ext4'));writeSync(disk,fs,0,fs.length,1024*1024);closeSync(disk);
copyFileSync(join(work,'ch04-06/packed.dtb'),join(lab,'qemu.dtb'));put('Image',image);put('initrd.gz',initrd);
put('real.its',`/dts-v1/; / { description="actual Debian handoff"; #address-cells=<1>; images {
 kernel { data=/incbin/("Image"); type="kernel"; arch="arm64"; os="linux"; compression="none"; load=<0x40400000>; entry=<0x40400000>; hash-1 { algo="sha256"; }; };
 fdt { data=/incbin/("qemu.dtb"); type="flat_dt"; arch="arm64"; compression="none"; load=<0x43000000>; hash-1 { algo="sha256"; }; };
 ramdisk { data=/incbin/("initrd.gz"); type="ramdisk"; arch="arm64"; os="linux"; compression="none"; load=<0x44000000>; hash-1 { algo="sha256"; }; };
 }; configurations { default="conf"; conf { kernel="kernel"; fdt="fdt"; ramdisk="ramdisk"; }; }; };`);
run(join(build,'tools/mkimage'),['-f','real.its','real.itb']);
async function boot(name,extra,commands,expected){
 const args=['-machine','virt','-cpu','cortex-a57','-m','1024','-nographic','-monitor','none','-nic','none','-bios',join(build,'u-boot.bin'),...extra];put(name+'-args.json',JSON.stringify(args,null,2));let out='',armed=false,i=0,expired=false,hit=false;
 const p=spawn('qemu-system-aarch64',args,{cwd:lab,stdio:['pipe','pipe','pipe']});const timer=setTimeout(()=>{expired=true;p.kill('SIGTERM');},90000);
 const collect=b=>{out+=b.toString();put(name+'.log',out);if(!armed&&/Hit any key to stop autoboot/.test(out)){armed=true;p.stdin.write('\n');}const prompts=(out.match(/(?:^|[\r\n])=> /g)??[]).length;if(armed&&prompts>i&&i<commands.length)p.stdin.write(commands[i++]+'\n');if(/No UEFI binary known|Bad Linux ARM64 Image magic/.test(out))p.kill('SIGTERM');if(expected.every(r=>r.test(out))){hit=true;p.kill('SIGTERM');}};
 p.stdout.on('data',collect);p.stderr.on('data',collect);await new Promise((ok,fail)=>{p.on('error',fail);p.on('close',ok);});clearTimeout(timer);assert.equal(expired,false,name+' timeout');assert.ok(hit,name+' did not reach expected Linux handoff');
 writeFileSync(join(lab,'results.log'),'PASS '+name+' actual Debian kernel reached command line and EFI state\n',{flag:'a'});console.log('PASS '+name);
}
const linux=/Linux version 6\.12\.118\+deb13-arm64/;
await boot('extlinux',['-drive','if=none,id=vd,format=raw,file='+join(lab,'disk.raw'),'-device','virtio-blk-pci,drive=vd'],['setenv bootmeths extlinux','bootflow scan -b'],[linux,/efi: UEFI not found\./,/Kernel command line:.*review=extlinux/]);
await boot('fit',['-device','loader,file='+join(lab,'real.itb')+',addr=0x50000000'],['setenv bootargs console=ttyAMA0 earlycon review=fit','bootm 0x50000000#conf'],[linux,/efi: UEFI not found\./,/Kernel command line:.*review=fit/]);
await boot('efi',['-device','loader,file='+join(lab,'Image')+',addr=0x50000000'],['setenv bootargs console=ttyAMA0 earlycon review=efi','bootefi 0x50000000:0x'+image.length.toString(16)+' 0x40000000'],[linux,/efi: EFI v2\.10 by Das U-Boot/,/Kernel command line:.*review=efi/]);
put('manifest.json',JSON.stringify({kernelSha256:sha(image),initrdSha256:sha(initrd),packageVersion:readFileSync(join(work,'linux-export/package-version.txt'),'utf8').trim(),scope:'actual Debian kernel handoff through extlinux, FIT and direct EFI; stop after Linux command line and EFI state',excluded:['root filesystem mount','userspace health','old Debian 6.12.107 output reproduced byte-for-byte','physical board']},null,2)+'\n');
