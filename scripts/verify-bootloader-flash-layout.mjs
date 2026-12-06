#!/usr/bin/env node
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {mkdirSync,readFileSync,writeFileSync,copyFileSync,openSync,closeSync,ftruncateSync,writeSync} from 'node:fs';
import {join,resolve} from 'node:path';
const work=resolve(process.env.BOOT_REVIEW_WORK??'/private/tmp/bootloader-review-20261130');
const lab=join(work,'ch26-28/layout');mkdirSync(lab,{recursive:true});
const put=(n,v)=>writeFileSync(join(lab,n),v);const pass=(name,s)=>{console.log('PASS '+s);writeFileSync(join(lab,name+'-results.log'),'PASS '+s+'\n',{flag:'a'});};
function run(c,a,{expect=0}={}){const r=spawnSync(c,a,{cwd:lab,encoding:'utf8',timeout:30000,maxBuffer:3_000_000});writeFileSync(join(lab,'commands.log'),c+' '+a.join(' ')+'\n'+(r.stdout??'')+(r.stderr??'')+'\n',{flag:'a'});if(expect!==null)assert.equal(r.status,expect,r.stderr);return {status:r.status,out:(r.stdout??'')+(r.stderr??'')};}
function sparse(n,s){const fd=openSync(join(lab,n),'w');ftruncateSync(fd,s);closeSync(fd);}
function writeAt(n,b,offset){const fd=openSync(join(lab,n),'r+');writeSync(fd,b,0,b.length,offset);closeSync(fd);}
function crc32(b){let c=0xffffffff;for(const v of b){c^=v;for(let i=0;i<8;i++)c=(c>>>1)^((c&1)?0xedb88320:0);}return(c^0xffffffff)>>>0;}
if(!process.argv.includes('--ubi-only')){
 put('host-results.log','');put('commands.log','');sparse('template.raw',64*1024*1024);run('sgdisk',['--clear','--new=1:16384:+32M','--typecode=1:8300','template.raw']);
 const flash=readFileSync(join(work,'imx8mm-full/flash.bin'));for(const n of ['good','bad','repair'])copyFileSync(join(lab,'template.raw'),join(lab,n+'.raw'));
 writeAt('good.raw',flash,33*1024);writeAt('bad.raw',flash,1024);writeAt('repair.raw',flash,1024);
 const good=run('sgdisk',['--verify','good.raw']);assert.match(good.out,/No problems found/);put('gpt-good.log',good.out);
 const bad=run('sgdisk',['--verify','bad.raw'],{expect:null});assert.match(bad.out,/Main partition table:\s+ERROR|Main partition table CRC mismatch/);put('gpt-bad.log',bad.out);
 run('sgdisk',['--sort','repair.raw']);const fixed=run('sgdisk',['--verify','repair.raw']);assert.match(fixed.out,/No problems found/);assert.notDeepEqual(readFileSync(join(lab,'repair.raw')).subarray(1024,1056),flash.subarray(0,32));put('gpt-repair.log',fixed.out);
 const config=readFileSync(join(work,'imx8mm-full/.config'),'utf8');const cfg=n=>Number(config.match(new RegExp('^CONFIG_'+n+'=(.+)$','m'))[1]);const offset=cfg('ENV_OFFSET'),size=cfg('ENV_SIZE');assert.equal(offset,0x400000);assert.equal(size,0x1000);
 sparse('unsafe-fs.ext4',32*1024*1024);run('mke2fs',['-q','-F','-t','ext4','-b','4096','unsafe-fs.ext4']);const fs=readFileSync(join(lab,'unsafe-fs.ext4'));assert.equal(fs.readUInt16LE(1024+56),0xef53);
 const env=Buffer.alloc(size,0xff);Buffer.from('bootcmd=review\0\0').copy(env,4);env.writeUInt32LE(crc32(env.subarray(4)),0);writeAt('unsafe-fs.ext4',env,0);const after=readFileSync(join(lab,'unsafe-fs.ext4'));assert.notEqual(after.readUInt16LE(1024+56),0xef53);
 const check=run('e2fsck',['-fn','unsafe-fs.ext4'],{expect:null});assert.notEqual(check.status,0);put('ext4-overlap.log',check.out);
 put('host-manifest.json',JSON.stringify({flashBytes:flash.length,goodOffset:33*1024,badOffset:1024,badGptVerifyExit:bad.status,envOffset:offset,envSize:size,unsafePartitionStart:offset,scope:'dedicated sparse files; actual GPT corruption/repair and ext4 superblock overlap; no physical device'},null,2)+'\n');
 pass('host','actual GPT survives correct SD offset, detects bad offset and repair overwrites misplaced boot header');pass('host','actual 4KiB environment range at a 4MiB partition start destroys ext4 primary superblock');
 if(process.argv.includes('--layout-only'))process.exit(0);
}
put('ubi-results.log','');put('nor.raw',Buffer.alloc(64*1024*1024,0xff));
let out='',armed=false,index=0,expired=false;const args=['-machine','virt','-cpu','cortex-a57','-m','1024','-nographic','-monitor','none','-nic','none','-bios',join(work,'uboot-ubi/u-boot.bin'),'-drive','if=pflash,format=raw,index=1,file='+join(lab,'nor.raw')];put('ubi-args.json',JSON.stringify(args,null,2));
const p=spawn('qemu-system-aarch64',args,{cwd:lab,stdio:['pipe','pipe','pipe']});const timer=setTimeout(()=>{expired=true;p.kill('SIGTERM');},60000);
const commands=['mtd list','setenv mtdids nor1=nor1','setenv mtdparts mtdparts=nor1:1m(env),32m(ubi)','mtdparts','ubi part ubi','ubi info','ubi create rootfs','ubi info l','mw.b 0x40400000 aa 0x10000','crc32 0x40400000 0x10000','md.b 0x40400000 10','ubi write 0x40400000 rootfs 0x10000','ubi read 0x40500000 rootfs 0x10000','md.b 0x40500000 10','crc32 0x40500000 0x10000','echo REVIEW_DONE'];
const collect=b=>{out+=b.toString();put('ubi.log',out);if(!armed&&/Hit any key to stop autoboot/.test(out)){armed=true;p.stdin.write('\n');}const prompts=(out.match(/(?:^|[\r\n])=> /g)??[]).length;if(armed&&prompts>index&&index<commands.length)p.stdin.write(commands[index++]+'\n');if(/\r?\nREVIEW_DONE\r?\n/.test(out))p.kill('SIGTERM');};p.stdout.on('data',collect);p.stderr.on('data',collect);await new Promise((ok,fail)=>{p.on('error',fail);p.on('close',ok);});clearTimeout(timer);assert.equal(expired,false,'UBI runtime timeout');assert.match(out,/\r?\nREVIEW_DONE\r?\n/);
for(const pattern of [/partitioning exceeds flash size/,/size truncated to 0x1f00000/,/LEB size: 130944/,/available PEBs: 244/,/total reserved PEBs: 4/,/PEBs reserved for bad PEB handling: 0/])assert.match(out,pattern);
const expectedCrc=crc32(Buffer.alloc(65536,0xaa)).toString(16);
assert.match(out,new RegExp('crc32 for 40400000 \\.\\.\\. 4040ffff ==> '+expectedCrc));
assert.match(out,new RegExp('crc32 for 40500000 \\.\\.\\. 4050ffff ==> '+expectedCrc));
assert.ok(readFileSync(join(lab,'nor.raw')).subarray(0,1024*1024).every(v=>v===0xff));pass('ubi','real U-Boot NOR/UBI truncates oversized partition, measures 130944-byte LEB and four reserved PEBs');pass('ubi','actual UBI volume write/read CRC matches while first MiB reserved for environment stays untouched');
