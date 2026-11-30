#!/usr/bin/env node
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve,dirname} from 'node:path';
const work=resolve(process.env.BOOT_REVIEW_WORK??'/private/tmp/bootloader-review-20261130');
const upstream=process.env.UBOOT_REVIEW_SOURCE??'/Users/hawk/Workspaces/code-review-sources/u-boot-v2024.04';
const lab=join(work,'ch19-21/abi');mkdirSync(lab,{recursive:true});
const put=(n,v)=>{mkdirSync(dirname(join(lab,n)),{recursive:true});writeFileSync(join(lab,n),v);};put('results.log','');
const pass=s=>{console.log('PASS '+s);writeFileSync(join(lab,'results.log'),'PASS '+s+'\n',{flag:'a'});};
// Compile the actual upstream function with host-side platform shims.
put('include/common.h','#include <stdint.h>\n#include <stdio.h>\n#include <assert.h>\n#include <stdbool.h>\ntypedef unsigned long ulong;\n#define le64_to_cpu(x) (x)\n#define le32_to_cpu(x) (x)\n#define ALIGN(x,a) (((x)+(a)-1)&~((a)-1))\n');
put('include/image.h','');put('include/mapmem.h','extern void *mapped;\nstatic inline void *map_sysmem(unsigned long a, unsigned long n) { (void)a;(void)n;return mapped; }\nstatic inline void unmap_sysmem(void *p) {(void)p;}\n');
put('include/asm/global_data.h','struct bd_info { struct { unsigned long start; } bi_dram[1]; };\nstruct global_data { struct bd_info *bd; };\nextern struct global_data *gd;\n#define DECLARE_GLOBAL_DATA_PTR\n');
put('include/linux/bitops.h','#define BIT(n) (1UL<<(n))\n');put('include/linux/sizes.h','#define SZ_2M (2UL*1024*1024)\n');
put('cases.c',`#include "${join(upstream,'arch/arm/lib/image.c')}"
void *mapped; struct bd_info bd={.bi_dram={{.start=0x40000000}}}; struct global_data global={.bd=&bd}; struct global_data *gd=&global;
int main(void) { struct Image_header h={.magic=LINUX_ARM64_IMAGE_MAGIC,.image_size=0x400000,.flags=8}; mapped=&h; ulong dst,size;
 assert(!booti_setup(0x40480000,&dst,&size,0));assert(dst==0x40600000);
 h.text_offset=0x80000;assert(!booti_setup(0x40480000,&dst,&size,0));assert(dst==0x40480000);
 assert(!booti_setup(0x40480000,&dst,&size,1));assert(dst==0x40080000);
 h.flags=0;assert(!booti_setup(0x40480000,&dst,&size,0));assert(dst==0x40080000);
 h.flags=8;h.image_size=0;assert(!booti_setup(0x40480000,&dst,&size,0));assert(size==16*1024*1024 && dst==0x40480000);
 h.magic=0;assert(booti_setup(0x40480000,&dst,&size,0)==1);puts("UPSTREAM_BOOTI_CASES_PASS");return 0; }
`);
function run(c,a){const r=spawnSync(c,a,{cwd:lab,encoding:'utf8',timeout:30000});assert.equal(r.status,0,r.stderr);return r.stdout+r.stderr;}
put('compile.log',run('cc',['-Wall','-Wextra','-Werror','-Iinclude','cases.c','-o','cases']));put('host-cases.log',run('./cases',[]));pass('actual upstream booti_setup covers zero/nonzero offset, placement flag, forced relocation, legacy header and invalid magic');
const image=readFileSync(join(work,'linux-export/Image'));assert.equal(image.readUInt32LE(56),0x644d5241);const offset=Number(image.readBigUInt64LE(8));const entry=Math.ceil((0x40480000-offset)/0x200000)*0x200000+offset;
put('header.json',JSON.stringify({fileBytes:image.length,textOffset:offset,imageSize:Number(image.readBigUInt64LE(16)),flags:Number(image.readBigUInt64LE(24)),entry},null,2));
async function observe(name,virtualization,port){
 let serial='',gdbOut='',armed=false,commandsSent=false,expired=false,gdb;
 const args=['-machine',virtualization?'virt,virtualization=on':'virt','-cpu','cortex-a57','-m','1024','-nographic','-monitor','none','-nic','none','-bios',join(work,'uboot-qemu/u-boot.bin'),'-device','loader,file='+join(work,'linux-export/Image')+',addr=0x40480000','-gdb','tcp:127.0.0.1:'+port];
 put(name+'-args.json',JSON.stringify(args,null,2));
 const q=spawn('qemu-system-aarch64',args,{cwd:lab,stdio:['pipe','pipe','pipe']});
 const timer=setTimeout(()=>{expired=true;q.kill('SIGTERM');gdb?.kill('SIGTERM');},45000);
 const qdata=b=>{serial+=b.toString();put(name+'-serial.log',serial);if(!armed&&/Hit any key to stop autoboot/.test(serial)){armed=true;q.stdin.write('\n');}};q.stdout.on('data',qdata);q.stderr.on('data',qdata);
 await new Promise((ok,fail)=>{const check=setInterval(()=>{if(/(?:^|[\r\n])=> /.test(serial)){clearInterval(check);ok();}else if(/Could not|Failed|Address already/.test(serial)||expired){clearInterval(check);fail(new Error(serial));}},50);q.on('error',fail);q.on('close',()=>{clearInterval(check);if(!/(?:^|[\r\n])=> /.test(serial))fail(new Error(serial));});}).catch(e=>{clearTimeout(timer);q.kill('SIGTERM');throw e;});
 const cmds=['set pagination off','set confirm off','target remote 127.0.0.1:'+port,'hbreak *0x'+entry.toString(16),'echo REVIEW_ARMED\\n','continue','info registers x0 x1 x2 x3 pc cpsr','x/4bx $x0','x/2i $pc','p/x ($cpsr >> 6) & 0xf','detach'];
 put(name+'-gdb-commands.json',JSON.stringify(cmds,null,2));gdb=spawn('aarch64-elf-gdb',['-nx','-batch',...cmds.flatMap(c=>['-ex',c])],{cwd:lab,stdio:['ignore','pipe','pipe']});
 const gdata=b=>{gdbOut+=b.toString();put(name+'-gdb.log',gdbOut);if(!commandsSent&&/REVIEW_ARMED/.test(gdbOut)){commandsSent=true;q.stdin.write('booti 0x40480000 - ${fdtcontroladdr}\n');}};gdb.stdout.on('data',gdata);gdb.stderr.on('data',gdata);
 const status=await new Promise((ok,fail)=>{gdb.on('error',fail);gdb.on('close',ok);});q.kill('SIGTERM');await new Promise(ok=>q.on('close',ok));clearTimeout(timer);assert.equal(expired,false,name+' timeout');assert.equal(status,0,gdbOut);
 const regs={};for(const n of ['x0','x1','x2','x3','pc','cpsr']){const m=gdbOut.match(new RegExp('^'+n+'\\s+0x([0-9a-f]+)','m'));assert.ok(m,n);regs[n]=parseInt(m[1],16);}
 assert.equal(regs.pc,entry);assert.ok(regs.x0>=0x40000000&&regs.x0<0x80000000);for(const n of ['x1','x2','x3'])assert.equal(regs[n],0);assert.equal(regs.cpsr&15,virtualization?9:5);assert.equal((regs.cpsr>>6)&15,0xb);assert.match(gdbOut,/0xd0\s+0x0d\s+0xfe\s+0xed/);assert.match(gdbOut,/ccmp/);put(name+'-registers.json',JSON.stringify(regs,null,2));
 pass('real Linux entry '+name+' has relocated PC, valid DTB x0, zero x1-x3 and observed DAIF=0xb');
}
await observe('el1',false,12341);await observe('el2',true,12342);
