#!/usr/bin/env node
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, closeSync, ftruncateSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const repo = fileURLToPath(new URL('../', import.meta.url));
const work = resolve(process.env.BOOT_REVIEW_WORK ?? '/private/tmp/bootloader-review-20261130');
const lab = join(work,'ch10-12'); mkdirSync(lab,{recursive:true});
const put=(n,v)=>writeFileSync(join(lab,n),v);
const pass=s=>{writeFileSync(join(lab,'results.log'),'PASS '+s+'\n',{flag:'a'});console.log('PASS '+s);};put('results.log','');put('commands.log','');
function run(cmd,args,{expected=0,cwd=lab}={}){
 const r=spawnSync(cmd,args,{cwd,encoding:'utf8',timeout:60000,maxBuffer:4_000_000});
 writeFileSync(join(lab,'commands.log'),cmd+' '+args.join(' ')+'\n'+(r.stdout??'')+(r.stderr??'')+'\n',{flag:'a'});
 assert.equal(r.status,expected,r.stderr??r.error?.message);return(r.stdout??'')+(r.stderr??'');
}
function sparse(name,size){const fd=openSync(join(lab,name),'w');ftruncateSync(fd,size);closeSync(fd);}
function crc32(data){let c=0xffffffff;for(const b of data){c^=b;for(let i=0;i<8;i++)c=(c>>>1)^((c&1)?0xedb88320:0);}return((c^0xffffffff)>>>0).toString(16).padStart(8,'0');}
const hashes={};
for(const name of ['chapter10-storage-boot.md','chapter11-network-boot.md','chapter12-usb-boot.md']){
 const path='src/content/blog/embedded/bootloader/'+name;const text=readFileSync(join(repo,path),'utf8');const old=spawnSync('git',['show','HEAD:'+path],{cwd:repo,encoding:'utf8'});
 assert.equal(old.status,0);assert.equal(text.split('---')[1],old.stdout.split('---')[1]);assert.match(text,/^draft: false$/m);
 hashes[name]={beforeSha256:createHash('sha256').update(old.stdout).digest('hex'),afterSha256:createHash('sha256').update(text).digest('hex')};
}
const hello=Buffer.from('hello from ext4 on GPT partition 1\n');
mkdirSync(join(lab,'root/boot'),{recursive:true});put('root/boot/hello.txt',hello);
copyFileSync(join(work,'ch04-06/packed.dtb'),join(lab,'root/boot/board.dtb'));
sparse('gpt.raw',64*1024*1024);sparse('fs.ext4',48*1024*1024);sparse('nvme4k.raw',8*1024*1024);
run('sgdisk',['--clear','--new=1:2048:+48M','--change-name=1:boot','--typecode=1:8300','--new=2:0:0','--change-name=2:data','gpt.raw']);
run('mke2fs',['-q','-F','-t','ext4','-d',join(lab,'root'),'fs.ext4']);
const fs=readFileSync(join(lab,'fs.ext4'));
const disk=openSync(join(lab,'gpt.raw'),'r+');
const {writeSync}=await import('node:fs');writeSync(disk,fs,0,fs.length,1024*1024);closeSync(disk);
// Only this dedicated disposable pflash backing is ever programmed.
put('flash.raw',Buffer.alloc(64*1024*1024,0xff));
const binary=join(work,'uboot-io/u-boot.bin');
async function qemu(name,extra,list,{fastboot=false}={}){
 let out='',armed=false,index=0,expired=false,busy=false,clientError;
 const args=['-machine','virt','-cpu','cortex-a57','-m','1024','-nographic','-monitor','none','-bios',binary,...extra];
 put(name+'-args.json',JSON.stringify(args,null,2));
 const child=spawn('qemu-system-aarch64',args,{cwd:lab,stdio:['pipe','pipe','pipe']});
 const timer=setTimeout(()=>{expired=true;child.kill('SIGTERM');},60000);
 let clients=Promise.resolve();
 function collect(b){
  out+=b.toString();put(name+'.log',out);
  if(!armed && /Hit any key to stop autoboot/.test(out)){armed=true;child.stdin.write('\n');}
  const prompts=(out.match(/(?:^|[\r\n])=> /g)??[]).length;
  if(armed&&prompts>index&&index<list.length)child.stdin.write(list[index++]+'\n');
  if(fastboot&&!busy&&/Listening for fastboot command/.test(out)){
   busy=true;clients=(async()=>{
    try{
     assert.match(run('fastboot',['-s','udp:127.0.0.1:5554','getvar','version']),/version:\s*0\.4/);
     assert.match(run('fastboot',['-s','udp:127.0.0.1:5554','getvar','nonexistent']),/Variable not implemented/);
     assert.match(run('fastboot',['-s','udp:127.0.0.1:5554','-S','128M','stage',join(lab,'fb-oversize.bin')],{expected:1}),/07000001|7000001|too large|too big/i);
     run('fastboot',['-s','udp:127.0.0.1:5554','stage',join(lab,'fb-payload.bin')]);
     child.stdin.write('\x03');
    }catch(e){clientError=e;child.kill('SIGTERM');}
   })();
  }
  if(/\r?\nREVIEW_DONE\r?\n/.test(out))child.kill('SIGTERM');
 }
 child.stdout.on('data',collect);child.stderr.on('data',collect);
 await new Promise((ok,fail)=>{child.on('error',fail);child.on('close',ok);});await clients;clearTimeout(timer);put(name+'.log',out);
 if(clientError)throw clientError;assert.equal(expired,false,name+' timed out');assert.match(out,/\r?\nREVIEW_DONE\r?\n/);return out;
}
for(const id of ['nv','vi','sa','us'])copyFileSync(join(lab,'gpt.raw'),join(lab,'gpt-'+id+'.raw'));
const drive=id=>'if=none,file='+join(lab,'gpt-'+id+'.raw')+',format=raw,id='+id;
const storage=await qemu('storage',['-nic','none',
 '-drive',drive('nv'),'-device','nvme,drive=nv,serial=review512',
 '-drive','if=none,file='+join(lab,'nvme4k.raw')+',format=raw,id=n4','-device','nvme,drive=n4,serial=review4096,logical_block_size=4096,physical_block_size=4096',
 '-drive',drive('vi'),'-device','virtio-blk-pci,drive=vi',
 '-drive',drive('sa'),'-device','ich9-ahci,id=ahci','-device','ide-hd,drive=sa,bus=ahci.0',
 '-drive',drive('us'),'-device','qemu-xhci,id=xhci','-device','usb-storage,drive=us,bus=xhci.0',
 '-drive','if=pflash,format=raw,index=1,file='+join(lab,'flash.raw')],
 ['nvme scan','nvme info','part list nvme 0','virtio scan','scsi scan','usb start','usb tree',
 'load nvme 0:1 ${kernel_addr_r} /boot/hello.txt','crc32 ${kernel_addr_r} ${filesize}',
 'load virtio 0:1 ${kernel_addr_r} /boot/hello.txt','crc32 ${kernel_addr_r} ${filesize}',
 'load scsi 0:1 ${kernel_addr_r} /boot/hello.txt','crc32 ${kernel_addr_r} ${filesize}',
 'load usb 0:1 ${kernel_addr_r} /boot/hello.txt','crc32 ${kernel_addr_r} ${filesize}',
 'load nvme 0:1 ${fdt_addr_r} /boot/board.dtb','setenv fdt_addr_r 0x43e00000','load nvme 0:1 ${fdt_addr_r} /boot/board.dtb','fdt addr ${fdt_addr_r}','fdt header',
 'erase 0x04040000 +0x20000','mw.b 0x40400000 f0 1','cp.b 0x40400000 0x04040000 1','md.b 0x04040000 1',
 'mw.b 0x40400000 e0 1','cp.b 0x40400000 0x04040000 1','md.b 0x04040000 1',
 'mw.b 0x40400000 f0 1','cp.b 0x40400000 0x04040000 1','md.b 0x04040000 1','echo REVIEW_DONE']);
assert.match(storage,/2048 x 4096/);assert.match(storage,/Partition Type: EFI/);
assert.ok((storage.match(new RegExp(crc32(hello),'g'))??[]).length>=4);
assert.match(storage,/Working FDT set to 43e00000/);assert.match(storage,/FDT_ERR|Usage:/);
assert.match(storage,/Flash not Erased|not erased/i);assert.match(storage,/04040000: f0/);assert.ok((storage.match(/04040000: e0/g)??[]).length>=2);
pass('actual 512/4096 NVMe plus SATA, virtio and USB read identical ext4 payload; undefined DTB address fails before corrected load');
pass('dedicated emulated NOR permits 1-to-0 programming and rejects 0-to-1 without erase');

mkdirSync(join(lab,'tftp/pxelinux.cfg'),{recursive:true});
const payload=Buffer.alloc(2*1024*1024);for(let i=0;i<payload.length;i++)payload[i]=i%251;
put('tftp/payload.bin',payload);put('tftp/pxelinux.cfg/default','default test\nlabel test\n kernel payload.bin\n append console=ttyAMA0\n');
const fb=payload.subarray(0,65536);put('fb-payload.bin',fb);sparse('fb-oversize.bin',0x07000001);
const network=await qemu('network',['-netdev','user,id=net0,tftp='+join(lab,'tftp')+',bootfile=payload.bin,hostfwd=udp:127.0.0.1:5554-:5554','-device','virtio-net-pci,netdev=net0','-object','filter-dump,id=cap,netdev=net0,file='+join(lab,'network.pcap')],
 ['dhcp','crc32 0x40200000 ${filesize}','setenv tftpblocksize 512','tftpboot 0x40400000 payload.bin','crc32 0x40400000 ${filesize}',
 'tftpboot 0x40400000 absent-file','pxe get','fastboot udp','crc32 0x50000000 0x10000','echo REVIEW_DONE'],{fastboot:true});
assert.ok((network.match(new RegExp(crc32(payload),'g'))??[]).length>=2);assert.match(network,new RegExp(crc32(fb)));
assert.match(network,/TFTP error: 'File not found'/);assert.match(network,/Config file/);
pass('real DHCP/TFTP/PXE transfer and Fastboot UDP stage match source CRC; missing TFTP and unknown Fastboot variable fail');
// Parse Ethernet/IPv4/UDP PCAP records directly; group each TFTP RRQ transaction.
const pcap=readFileSync(join(lab,'network.pcap'));const little=pcap.readUInt32LE(0)===0xa1b2c3d4;
const u32=p=>little?pcap.readUInt32LE(p):pcap.readUInt32BE(p);
const transfers=[],active=new Map(),dhcp=[];
for(let p=24;p+16<=pcap.length;){const len=u32(p+8);const frame=pcap.subarray(p+16,p+16+len);p+=16+len;
 if(frame.length<42||frame.readUInt16BE(12)!==0x800||frame[23]!==17)continue;
 const at=14+(frame[14]&15)*4;const sport=frame.readUInt16BE(at),dport=frame.readUInt16BE(at+2);const data=frame.subarray(at+8,at+frame.readUInt16BE(at+4));
 if(sport===67||sport===68){for(let k=240;k<data.length;){const opt=data[k++];if(opt===255)break;if(opt===0)continue;const n=data[k++];if(opt===53)dhcp.push(data[k]);k+=n;}}
 if(dport===69&&data.length>2&&data.readUInt16BE(0)===1){const t={port:sport,file:data.subarray(2).toString().split('\0')[0],blocks:[],sizes:[]};transfers.push(t);active.set(sport,t);}
 if(data.length>=4&&data.readUInt16BE(0)===3&&active.has(dport)){const t=active.get(dport);t.blocks.push(data.readUInt16BE(2));t.sizes.push(data.length-4);}
}
const payloads=transfers.filter(t=>t.file==='payload.bin');assert.equal(payloads.length,2);
assert.equal(payloads[0].blocks.length,1429);assert.equal(payloads[0].sizes.at(-1),848);
assert.equal(payloads[1].blocks.length,4097);assert.equal(payloads[1].sizes.at(-1),0);
assert.deepEqual(dhcp.slice(0,4),[1,2,3,5]);
assert.ok(transfers.some(t=>t.file==='pxelinux.cfg/default'));
put('packets.json',JSON.stringify({dhcp,transfers},null,2));
pass('actual PCAP confirms DHCP four-message sample, TFTP 1429/4097 DATA blocks including empty terminator and PXE fallback');
put('manifest.json',JSON.stringify({hashes,scope:'actual QEMU storage, emulated NOR, isolated slirp DHCP/TFTP/PXE and real Fastboot client; only disposable files and RAM',excluded:['physical media','USB gadget transport','DFU flash','UMS host writes','ROM recovery','actual Linux boot','network performance guarantees']},null,2)+'\n');
