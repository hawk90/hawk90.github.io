import assert from 'node:assert/strict';
import {readFileSync, writeFileSync, mkdirSync} from 'node:fs';
import {resolve, join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';

// Real Cortex-M main-stack probes; all generated artifacts stay in work.
const file='src/content/blog/embedded/modern-recipes/part8-09-stack-analysis.md';
const article=readFileSync(file,'utf8');
const work=resolve(process.env.STACK_WORK??`/private/tmp/modern-stack-${Date.now()}`);
assert.ok(process.env.ARM_TOOLCHAIN_BIN,'Set ARM_TOOLCHAIN_BIN');
const env={...process.env,PATH:process.env.ARM_TOOLCHAIN_BIN+':'+process.env.PATH};
mkdirSync(work,{recursive:true});
const put=(name,s)=>writeFileSync(join(work,name),s);
const sources={};
for(const name of ['main-stack-fill.S','stack-probes.S','watermark.c','frames.c']){
 const m=[...article.matchAll(/^```\w+ title="([^"]+)"\n([\s\S]*?)^```/gm)].find(m=>m[1]===name);
 assert.ok(m,`Missing ${name}`);sources[name]=m[2];put(name,m[2]);
}
const commands=[];
function run(args,expected=0){
 const r=spawnSync(args[0],args.slice(1),{cwd:work,env,encoding:'utf8',timeout:30000,maxBuffer:4*1024*1024});
 const output=(r.stdout??'')+(r.stderr??'');commands.push({args,expected,status:r.status,output});put('commands.json',JSON.stringify(commands,null,2)+'\n');
 assert.equal(r.status,expected,`${args.join(' ')}\n${r.error??''}\n${output}`);return output;
}
put('host.c',`#include <assert.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
size_t stack_untouched_bytes(const volatile uint32_t *, size_t);
int main(void) {
 uint32_t area[12];
 assert(stack_untouched_bytes(NULL, 0) == 0);
 for (unsigned i = 0; i < 12; ++i) area[i] = 0xa5a5a5a5;
 assert(stack_untouched_bytes(area, 12) == 48);
 area[11] = 0;
 assert(stack_untouched_bytes(area, 12) == 44);
 area[3] = 0;
 assert(stack_untouched_bytes(area, 12) == 12);
 area[0] = 0;
 assert(stack_untouched_bytes(area, 12) == 0);
 puts("PASS scanner empty/full-pattern/tail/hole/first-word");
 return 0;
}
`);
const linker=`ENTRY(Reset_Handler)
MEMORY { FLASH (rx) : ORIGIN = 0, LENGTH = 64K
         RAM (rwx) : ORIGIN = 0x20000000, LENGTH = 64K }
_stack_top = ORIGIN(RAM) + LENGTH(RAM);
_stack_limit = _stack_top - 2048;
SECTIONS {
 .vectors : { KEEP(*(.vectors)) } > FLASH
 .text : { *(.text*) *(.rodata*) . = ALIGN(4); } > FLASH
 .data : { _sdata = .; *(.data*) . = ALIGN(4); _edata = .; } > RAM AT> FLASH
 _sidata = LOADADDR(.data);
 .bss (NOLOAD) : { _sbss = .; *(.bss*) *(COMMON) . = ALIGN(4); _ebss = .; } > RAM
}
ASSERT((_stack_top & 7) == 0 && (_stack_limit & 7) == 0, "stack alignment")
ASSERT(_ebss <= _stack_limit, "RAM sections overlap main stack")
`;
put('linker.ld',linker);
put('vectors.S',`.syntax unified
.cpu cortex-m3
.thumb
.section .vectors,"a",%progbits
.word _stack_top
.word Reset_Handler
`);
put('driver.c',`#include <stddef.h>
#include <stdint.h>
extern uint32_t _sidata, _sdata, _edata, _sbss, _ebss, _stack_limit, _stack_top;
extern uintptr_t reserve_only(void), reserve_and_touch(void);
extern volatile uintptr_t leaf_sp;
extern uint32_t outer(uint32_t);
extern size_t stack_untouched_bytes(const volatile uint32_t *, size_t);
static volatile uint32_t sink;
static inline uintptr_t current_sp(void) {
 uintptr_t sp; __asm__ volatile("mov %0, sp" : "=r"(sp)); return sp;
}
static size_t scan(void) {
 return stack_untouched_bytes(&_stack_limit, ((uintptr_t)&_stack_top - (uintptr_t)&_stack_limit) / 4u);
}
static void text(const char *s) {
 register uint32_t op __asm("r0") = 4;
 register const char *arg __asm("r1") = s;
 __asm__ volatile("bkpt 0xab" : "+r"(op) : "r"(arg) : "memory");
}
static void number(uint32_t n) {
 char buf[12]; unsigned at=11; buf[at]=0;
 do {buf[--at]=(char)('0'+n%10u); n/=10u;} while(n);
 text(buf+at);
}
__attribute__((noreturn)) static void done(uint32_t status) {
 uint32_t block[2]={0x20026,status};
 register uint32_t op __asm("r0")=0x20;
 register const uint32_t *arg __asm("r1")=block;
 __asm__ volatile("bkpt 0xab" : "+r"(op) : "r"(arg) : "memory");
 for (;;) {}
}
__attribute__((noinline)) static void app(void) {
 size_t baseline=scan();
 uintptr_t caller=current_sp();
 uintptr_t reserved=reserve_only();
 size_t after_reserve=scan();
 uintptr_t touched=reserve_and_touch();
 size_t after_touch=scan();
 uintptr_t chain_before=current_sp();
 sink=outer(7);
 uintptr_t chain_used=chain_before-leaf_sp;
 if (baseline!=after_reserve || caller-reserved!=512 || reserved!=touched || after_touch>=after_reserve) done(1);
 text("baseline free="); number(baseline); text(" touched_span="); number(2048-baseline); text("\\n");
 text("reserve_only free="); number(after_reserve); text(" touched_span="); number(2048-after_reserve); text(" sp_drop="); number(caller-reserved); text("\\n");
 text("touch512 free="); number(after_touch); text(" touched_span="); number(2048-after_touch); text(" sp_drop="); number(caller-touched); text("\\n");
 text("outer+leaf sp_drop="); number(chain_used); text(" result="); number(sink); text("\\n");
 done(0);
}
void Reset_C(void) {
 uint32_t *s=&_sidata;
 for(uint32_t *p=&_sdata;p<&_edata;) *p++=*s++;
 for(uint32_t *p=&_sbss;p<&_ebss;) *p++=0;
 app();
 for (;;) {}
}
`);
const compiler=run(['arm-none-eabi-gcc','--version']).split('\n')[0];
const qemu=run(['qemu-system-arm','--version']).split('\n')[0];
const hostCompiler=run(['clang','--version']).split('\n')[0];
run(['clang','-std=c11','-O1','-g','-Wall','-Wextra','-Werror','-fsanitize=address,undefined','-fno-sanitize-recover=all','watermark.c','host.c','-o','host']);
const functional=run([join(work,'host')]);assert.ok(functional.includes('PASS scanner'));
const flags=['-mcpu=cortex-m3','-mthumb','-O2','-ffreestanding','-fno-builtin','-Wall','-Wextra','-Werror'];
for(const name of ['watermark','frames','driver'])run(['arm-none-eabi-gcc',...flags,'-fstack-usage','-c',name+'.c','-o',name+'.o']);
for(const name of ['main-stack-fill','stack-probes','vectors'])run(['arm-none-eabi-gcc',...flags,'-c',name+'.S','-o',name+'.o']);
const objects=['watermark.o','frames.o','driver.o','main-stack-fill.o','stack-probes.o','vectors.o'];
run(['arm-none-eabi-gcc',...flags,'-nostdlib','-Tlinker.ld',...objects,'-Wl,--build-id=none,-Map=stack.map','-o','stack.elf']);
const disassembly=run(['arm-none-eabi-objdump','-d','stack.elf']);put('stack.dis',disassembly);
const output=run(['qemu-system-arm','-M','mps2-an385','-display','none','-serial','none','-monitor','none','-nic','none','-semihosting-config','enable=on,target=native','-kernel','stack.elf']);
const stackUsage=readFileSync(join(work,'frames.su'),'utf8');
const frame=name=>Number(stackUsage.match(new RegExp(':'+name+'\\t(\\d+)\\tstatic'))?.[1]);
const chain=Number(output.match(/outer\+leaf sp_drop=(\d+)/)?.[1]);
assert.ok(frame('outer')>0 && frame('leaf')>0);assert.equal(chain,frame('outer')+frame('leaf'));
assert.match(output,/result=124/);
assert.ok(article.includes(`**${frame('outer')} + ${frame('leaf')} = ${chain} B**`),'Article frame sum is stale');
put('overlap.c','volatile unsigned char excessive_bss[64000];\n');
run(['arm-none-eabi-gcc',...flags,'-c','overlap.c','-o','overlap.o']);
const rejected=run(['arm-none-eabi-gcc',...flags,'-nostdlib','-Tlinker.ld',...objects,'overlap.o','-o','overlap.elf'],1);
assert.ok(rejected.includes('RAM sections overlap main stack'));
const report={status:'PASS',file,sha256:createHash('sha256').update(article).digest('hex'),work,compiler,qemu,hostCompiler,functional,output,stackUsage,scannerUsage:readFileSync(join(work,'watermark.su'),'utf8'),driverUsage:readFileSync(join(work,'driver.su'),'utf8'),chain:{outer:frame('outer'),leaf:frame('leaf'),observedBytes:chain},rejected,commandCount:commands.length,qemuRuns:1,limits:['Bare-metal Cortex-M3 MSP only; no RTOS, interrupts, FPU context or MPU/stack-protector execution','Pattern scan measures changed span, not every SP reservation or unexecuted paths','Frame-sum comparison is for this nonrecursive, noninlined compiled path only']};
put('report.json',JSON.stringify(report,null,2)+'\n');
console.log(output);console.log(stackUsage);console.log(`PASS ${commands.length} commands; ${work}/report.json`);
