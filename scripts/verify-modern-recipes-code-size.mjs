import assert from 'node:assert/strict';
import {readFileSync, writeFileSync, mkdirSync, statSync} from 'node:fs';
import {resolve, join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';

// Extract the article's source; generate all build artifacts outside the repo.
const file='src/content/blog/embedded/modern-recipes/part8-10-code-size-optimization.md';
const article=readFileSync(file,'utf8');
const work=resolve(process.env.CODE_SIZE_WORK??`/private/tmp/modern-code-size-${Date.now()}`);
assert.ok(process.env.ARM_TOOLCHAIN_BIN,'Set ARM_TOOLCHAIN_BIN to an Arm GNU bin directory.');
const env={...process.env,PATH:process.env.ARM_TOOLCHAIN_BIN+':'+process.env.PATH};
mkdirSync(work,{recursive:true});
const write=(f,s)=>writeFileSync(join(work,f),s);
for(const f of ['main.c','codec.c']) {
  const block=[...article.matchAll(/^```c title="([^"]+)"\n([\s\S]*?)^```/gm)].find(m=>m[1]===f);
  assert.ok(block,`Missing article source ${f}`);write(f,block[2]);
}
write('startup.S',`.syntax unified
.cpu cortex-m3
.thumb
.section .vectors,"a",%progbits
.word 0x20010000
.word Reset_Handler
.section .text.Reset_Handler,"ax",%progbits
.thumb_func
.global Reset_Handler
Reset_Handler:
 ldr r0, =_sidata
 ldr r1, =_sdata
 ldr r2, =_edata
1: cmp r1, r2
 bcs 2f
 ldr r3, [r0], #4
 str r3, [r1], #4
 b 1b
2: ldr r1, =_sbss
 ldr r2, =_ebss
 movs r3, #0
3: cmp r1, r2
 bcs 4f
 str r3, [r1], #4
 b 3b
4: bl app
 b .
.section .text.finish,"ax",%progbits
.thumb_func
.global finish
finish:
 cmp r0, #22
 bne 5f
 movs r0, #4
 ldr r1, =message
 bkpt 0xab
 movs r3, #0
 b 6f
5: movs r3, #1
6: sub sp, sp, #8
 ldr r2, =0x20026
 str r2, [sp]
 str r3, [sp, #4]
 mov r1, sp
 movs r0, #0x20
 bkpt 0xab
 b .
.section .rodata.message,"a",%progbits
message: .asciz "result=22\\n"
`);
const linker=`ENTRY(Reset_Handler)
MEMORY { FLASH (rx) : ORIGIN = 0, LENGTH = 64K
         RAM (rwx) : ORIGIN = 0x20000000, LENGTH = 64K }
SECTIONS {
 .vectors : { KEEP(*(.vectors)) } > FLASH
 .text : { *(.text*) *(.rodata*) } > FLASH
 .calibration : { *(.calibration) } > FLASH
 .data : { . = ALIGN(4); _sdata = .; *(.data*) . = ALIGN(4); _edata = .; } > RAM AT> FLASH
 _sidata = LOADADDR(.data);
 .bss (NOLOAD) : { . = ALIGN(4); _sbss = .; *(.bss*) *(COMMON) . = ALIGN(4); _ebss = .; } > RAM
}
`;
write('linker.ld',linker);
write('keep.ld',linker.replace('{ *(.calibration) }', '{ KEEP(*(.calibration)) }'));
const commands=[];
function run(args){const r=spawnSync(args[0],args.slice(1),{cwd:work,env,encoding:'utf8',timeout:30000,maxBuffer:4*1024*1024});const output=(r.stdout??'')+(r.stderr??'');commands.push({args,status:r.status,output});write('commands.json',JSON.stringify(commands,null,2)+'\n');assert.equal(r.status,0,`${args.join(' ')}\n${r.error??''}\n${output}`);return output;}
const compiler=run(['arm-none-eabi-gcc','--version']).split('\n')[0];
const linkerVersion=run(['arm-none-eabi-ld','--version']).split('\n')[0];
const qemu=run(['qemu-system-arm','--version']).split('\n')[0];
const target=['-mcpu=cortex-m3','-mthumb'];
run(['arm-none-eabi-gcc',...target,'-c','startup.S','-o','startup.o']);
const configs=[
 ['o2',['-O2'],false,false],
 ['os',['-Os'],false,false],
 ['gc-coarse',['-Os'],true,false],
 ['gc',['-Os','-ffunction-sections','-fdata-sections'],true,false],
 ['lto',['-Os','-ffunction-sections','-fdata-sections','-flto'],true,false],
 ['keep',['-Os','-ffunction-sections','-fdata-sections'],true,true],
];
const results=[];
for(const [name,flags,gc,keep] of configs){
 for(const src of ['main','codec'])run(['arm-none-eabi-gcc',...target,...flags,'-g',`-fdebug-prefix-map=${work}=/example`,'-ffreestanding','-Wall','-Wextra','-Werror','-c',src+'.c','-o',`${name}-${src}.o`]);
 const elf=name+'.elf';
 run(['arm-none-eabi-gcc',...target,...flags,'-nostdlib',`-T${keep?'keep':'linker'}.ld`,'startup.o',`${name}-main.o`,`${name}-codec.o`,`-Wl,-Map=${name}.map,--build-id=none`,...(gc?['-Wl,--gc-sections,--print-gc-sections']:[]),'-o',elf]);
 run(['arm-none-eabi-objcopy','-O','binary',elf,name+'.bin']);
 const size=run(['arm-none-eabi-size',elf]).trim().split('\n')[1].trim().split(/\s+/).slice(0,3).map(Number);
 const symbols=run(['arm-none-eabi-nm','-S','--size-sort',elf]);write(name+'.nm',symbols);
 const output=run(['qemu-system-arm','-M','mps2-an385','-nographic','-monitor','none','-serial','none','-semihosting-config','enable=on,target=native','-kernel',elf]);assert.ok(output.includes('result=22'));
 results.push({name,text:size[0],data:size[1],bss:size[2],binBytes:statSync(join(work,name+'.bin')).size,symbols,output});
}
const get=n=>results.find(r=>r.name===n);
assert.match(get('os').symbols,/unused_lookup/);
assert.match(get('gc-coarse').symbols,/unused_lookup/);
assert.doesNotMatch(get('gc').symbols,/unused_lookup|unused_diagnostic|calibration/);
assert.match(get('keep').symbols,/calibration/);
assert.match(get('gc').symbols,/encode/);assert.doesNotMatch(get('lto').symbols,/\bencode\b/);
run(['arm-none-eabi-strip','--strip-debug','-o','gc-stripped.elf','gc.elf']);
run(['arm-none-eabi-objcopy','-O','binary','gc-stripped.elf','gc-stripped.bin']);
assert.deepEqual(readFileSync(join(work,'gc.bin')),readFileSync(join(work,'gc-stripped.bin')));
const report={status:'PASS',file,sha256:createHash('sha256').update(article).digest('hex'),work,compiler,linkerVersion,qemu,results,strip:{before:statSync(join(work,'gc.elf')).size,after:statSync(join(work,'gc-stripped.elf')).size,binIdentical:true},commandCount:commands.length,qemuRuns:configs.length};
for(const r of results)assert.ok(article.includes(`| ${r.text} | ${r.data} | ${r.bss} | ${r.binBytes} |`),`Article size table is stale for ${r.name}`);
write('report.json',JSON.stringify(report,null,2)+'\n');
console.table(results.map(({name,text,data,bss,binBytes})=>({name,text,data,bss,binBytes})));
console.log(JSON.stringify(report.strip));console.log(`PASS: ${report.commandCount} commands, ${report.qemuRuns} QEMU runs; ${work}/report.json`);
