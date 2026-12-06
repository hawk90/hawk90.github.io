#!/usr/bin/env node
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdirSync,readFileSync,writeFileSync,openSync,ftruncateSync,closeSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const work=resolve(process.env.BOOT_REVIEW_WORK??'/private/tmp/bootloader-review-20261130');
const lab=join(work,'ch34-36/pci');mkdirSync(lab,{recursive:true});
const put=(n,v)=>writeFileSync(join(lab,n),v);put('results.log','');
const pass=s=>{console.log('PASS '+s);writeFileSync(join(lab,'results.log'),'PASS '+s+'\n',{flag:'a'});};
const article=readFileSync('src/content/blog/embedded/bootloader/chapter34-pcie-enumeration.md','utf8');
const code=article.match(/```js title="memory-bar-size.mjs"\n([\s\S]*?)\n```/)[1];put('memory-bar-size.mjs',code);
const {memoryBarSize}=await import(pathToFileURL(join(lab,'memory-bar-size.mjs')));
for(const [mask,width,size] of [[0xffffffffffffc004n,64,0x4000n],[0xffffffffc000000cn,64,0x40000000n],[0xffffffffffff0004n,64,0x10000n],[0xfffffffffffff004n,64,0x1000n],[0xfffff000n,32,0x1000n]])assert.equal(memoryBarSize(mask,width),size);
for(const [mask,width]of [[0n,32],[4n,64],[0xfff01000n,32],[0xfffff001n,32],[0xfffff004n,32],[-1n,32],[1n<<32n,32],[0xfffff000n,16]])assert.throws(()=>memoryBarSize(mask,width),RangeError);
pass('actual article BAR helper passes five device masks and rejects ambiguous/type/range/non-contiguous masks');
async function boot(name,devices,commands,wide=false){let out='',armed=false,index=0,expired=false;
 const args=['-machine',name==='cxl'?'virt,cxl=on':'virt','-cpu','cortex-a57','-m','1024','-nographic','-monitor','none','-nic','none','-bios',join(work,wide?'uboot-pci64/u-boot.bin':'uboot-qemu/u-boot.bin'),...devices];put(name+'-args.json',JSON.stringify(args,null,2));
 const p=spawn('qemu-system-aarch64',args,{cwd:lab,stdio:['pipe','pipe','pipe']});const timer=setTimeout(()=>{expired=true;p.kill('SIGTERM');},45000);
 const collect=b=>{out+=b.toString();put(name+'.log',out);if(!armed&&/Hit any key to stop autoboot/.test(out)){armed=true;p.stdin.write('\n');}const prompts=(out.match(/(?:^|[\r\n])=> /g)??[]).length;if(armed&&prompts>index&&index<commands.length)p.stdin.write(commands[index++]+'\n');if(/\r?\nREVIEW_DONE\r?\n/.test(out))p.kill('SIGTERM');};p.stdout.on('data',collect);p.stderr.on('data',collect);try{await new Promise((ok,fail)=>{p.on('error',fail);p.on('close',ok);});}finally{clearTimeout(timer);}assert.equal(expired,false,name+' timeout');assert.match(out,/\r?\nREVIEW_DONE\r?\n/);return out;
}
for(const n of ['nvme0.raw','nvme1.raw']){const fd=openSync(join(lab,n),'w');ftruncateSync(fd,64*1024*1024);closeSync(fd);}
const nvme=['-device','e1000','-drive','if=none,format=raw,id=n0,file='+join(lab,'nvme0.raw'),'-device','nvme,drive=n0,serial=review0','-device','pcie-root-port,id=rp0,chassis=1,slot=1','-drive','if=none,format=raw,id=n1,file='+join(lab,'nvme1.raw'),'-device','nvme,drive=n1,serial=review1,bus=rp0'];
const text=await boot('nvme',nvme,['echo BEFORE_SCAN','dm tree','nvme scan','echo AFTER_SCAN','dm tree','pci','pci header 0.3.0','pci bar 1.0.0','pci regions','echo REVIEW_DONE']);
const before=text.split('\r\nBEFORE_SCAN\r\n')[1]?.split('=> nvme scan')[0],after=text.split('\r\nAFTER_SCAN\r\n')[1];assert.ok(before&&after);assert.match(before,/\[   \].*nvme/);assert.match(after,/\[ \+ \].*nvme/);assert.match(after,/nvme-blk/);assert.match(text,/01\.00\.00.*0x1b36.*0x0010/);assert.match(text,/0x0000000000004000/);pass('real U-Boot binds two NVMe endpoints, probes on scan and forwards bridge resources to bus 1');
const bars=['-device','pci-testdev,membar=1G','-device','pci-testdev,membar=256M'];
const low=await boot('bar-low',bars,['pci','pci bar 0.1.0','pci bar 0.2.0','pci header 0.1.0','pci regions','echo REVIEW_DONE']);assert.match(low,/Failed autoconfig bar 18/);assert.match(low,/0xffffffffc0000000/);assert.match(low,/0x0000000020000000/);assert.match(low,/command register ID =\s+0x0007/);pass('real default build fails 1GiB BAR, leaves sizing value/decode and assigns 256MiB BAR below 4GiB');
const high=await boot('bar-high-multi',bars,['pci bar 0.1.0','pci bar 0.2.0','pci regions','echo REVIEW_DONE'],true);assert.match(high,/Failed autoconfig bar 10/);assert.match(high,/0x0000008000000000/);assert.match(high,/0x0000000010000000.*0x0000000010000000.*0x000000002eff0000/);assert.match(high,/0x00000000fffff000/);pass('real 64-bit plus MULTI_ENTRY build retains both windows but allocator still selects largest and rejects 32-bit BAR');
const cxl=['-object','memory-backend-ram,id=vmem0,size=256M','-device','pxb-cxl,bus_nr=12,bus=pcie.0,id=cxl.1','-device','cxl-rp,port=0,bus=cxl.1,id=root_port13,chassis=0,slot=2','-device','cxl-type3,bus=root_port13,volatile-memdev=vmem0,id=cxl-vmem0','-M','cxl-fmw.0.targets.0=cxl.1,cxl-fmw.0.size=4G'];
const raw=await boot('cxl',cxl,['pci','pci 12','md.l 0x4010c00000 8','md.l 0x4010d00000 4','mw.l 0x4010c00018 0x000d0d0c','md.l 0x4010d00000 4','md.l 0x4010d00100 20','mw.l 0x4010d00010 0xffffffff','mw.l 0x4010d00014 0xffffffff','mw.l 0x4010d00018 0xffffffff','mw.l 0x4010d0001c 0xffffffff','mw.l 0x4010d00020 0xffffffff','md.l 0x4010d00010 5','echo REVIEW_DONE']);assert.match(raw,/No such bus/);assert.match(raw,/70758086/);assert.match(raw,/0d938086/);assert.match(raw,/ffff0004 ffffffff fffff004 ffffffff/);assert.match(raw,/fffff000/);pass('real CXL ECAM shows Type3 only after bridge bus numbering; BAR masks expose 72KiB registers versus 256MiB device capacity');
