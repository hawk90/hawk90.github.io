// Extract the published examples; host sanitizers and boardless Cortex-M fault/UART probes.
//   --no-qemu           host tests and Cortex-M builds only; QEMU probes are reported as SKIP
//   RECIPES_POSTS_DIR   read the posts from another directory (to check that broken input fails)
//   CMSIS_CORE_INCLUDE, CMSIS_L4_INCLUDE   headers for the QEMU UART probe
import assert from 'node:assert/strict';
import {mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
const work=resolve(process.env.RECIPES_REVIEW_WORK ?? '/private/tmp/recipes-fault-uart-review');
const qemu=!process.argv.includes('--no-qemu');
mkdirSync(work,{recursive:true});
const put=(name,s)=>writeFileSync(join(work,name),s);
put('commands.log','');
const posts='src/content/blog/embedded/modern-recipes/';
const source=process.env.RECIPES_POSTS_DIR ?? posts;
const needed={
 'part10-03-gdb-remote-debug.md':['wp.c','startup.c','sh.c','flash_and_test.py'],
 'part10-04-hardfault-analysis.md':['fault_frame.h','fault_handler.c','hf.c'],
 'part10-05-uart-not-printing.md':['uart_l4.c','uart_write.c'],
 'part10-12-postmortem-analysis.md':['dump.c','crash_record.h','crash.c','trail.c'],
};
const text={};
for(const [f,names] of Object.entries(needed)) {
 const s=text[f]=readFileSync(join(source,f),'utf8');
 const old=spawnSync('git',['show','HEAD:'+posts+f],{encoding:'utf8'});
 assert.equal(old.status,0); assert.equal(s.split('---')[1],old.stdout.split('---')[1]);
 for(const name of names) rmSync(join(work,name),{force:true}); // never test a file left by an earlier run
 const found=new Set();
 for(const [,title,body] of s.matchAll(/^```(?:c|python)(?: title="([^"]+)")?\n([\s\S]*?)^```/gm)) {
  const name=title ?? body.match(/^(?:\/\/|#) ([\w-]+\.(?:c|h|py))\b/)?.[1];
  if(name){put(name,body);found.add(name);}
 }
 for(const name of names) assert.ok(found.has(name),`${f}: no code block named ${name}`);
}
// Unnamed blocks are located by the definition they contain; exactly one must match.
function block(f,re) {
 const hits=[...text[f].matchAll(/^```\w+[^\n]*\n([\s\S]*?)^```/gm)].map(m=>m[1]).filter(b=>re.test(b));
 assert.equal(hits.length,1,`${f}: ${hits.length} blocks match ${re}`); return hits[0];
}
const wp=readFileSync(join(work,'wp.c'),'utf8');
const session=wp.match(/^struct session \{[\s\S]*?^\};\nstruct session g_sess[^\n]*\n/m);
assert.ok(session,'wp.c: struct session and g_sess not found');
put('watch_fixed.c','#include <stdint.h>\n#include <stddef.h>\n'+session[0]+block('part10-03-gdb-remote-debug.md',/^bool process_input\(/m));
// hf.c must carry the step 1 handler exactly as the post shows it.
const hits=[...text['part10-04-hardfault-analysis.md'].matchAll(/^```c\n([\s\S]*?)^```/gm)].map(m=>m[1]).filter(b=>/^void hardfault_report\(uint32_t \*sp,/m.test(b));
assert.equal(hits.length,1); assert.ok(readFileSync(join(work,'hf.c'),'utf8').includes(hits[0]),'hf.c and step 1 show different handlers');
put('link.ld',block('part10-03-gdb-remote-debug.md',/^ENTRY\(Reset_Handler\)/m));
function run(cmd,args,{status=0,match,timeout=30000}={}) {
 const r=spawnSync(cmd,args,{cwd:work,encoding:'utf8',timeout,maxBuffer:4*1024*1024});
 const out=(r.stdout??'')+(r.stderr??'');
 writeFileSync(join(work,'commands.log'),`${cmd} ${args.join(' ')}\n${out}\n`,{flag:'a'});
 if(r.error) throw r.error;
 if(status==='failure') assert.ok(r.status!==0,out); else assert.equal(r.status,status,out);
 if(match)assert.match(out,match); return out;
}
put('frame-test.c',`#include "fault_frame.h"
#include <assert.h>
int main(void) {
 _Alignas(8) uint32_t a[28]={0}; uintptr_t lo=(uintptr_t)a,hi=lo+sizeof a;
 uint32_t returns[]={0xffffffe1u,0xffffffe9u,0xffffffedu,0xfffffff1u,0xfffffff9u,0xfffffffdu};
 for(unsigned i=0;i<6;++i){a[6]=0x12345678;a[7]=1u<<9;
  assert(fault_core_frame(lo,returns[i],0,lo,hi)==a);
  unsigned bytes=(returns[i]&(1u<<4))?32:104;
  assert(fault_core_frame(lo,returns[i],0,lo,lo+bytes)==a);
  assert(!fault_core_frame(lo,returns[i],0,lo,lo+bytes-1));
  for(unsigned b=0;b<32;++b)if(((1u<<3)|(1u<<4)|(1u<<5)|(1u<<11)|(1u<<12)|(1u<<13))&(1u<<b))
   assert(!fault_core_frame(lo,returns[i],1u<<b,lo,hi));
 }
 assert(!fault_core_frame(lo,0,0,lo,hi));
 assert(!fault_core_frame(lo+1,returns[0],0,lo,hi));
 assert(!fault_core_frame(lo,returns[0],0,lo+4,hi));
 assert(!fault_core_frame(hi+4,returns[0],0,lo,hi));
 assert(!fault_core_frame(lo,returns[0],0,hi,lo));
 assert(!fault_core_frame(UINTPTR_MAX-3,returns[0],0,0,UINTPTR_MAX));
}
`);
// Core register double: what the two 10-12 listings use, nothing about real hardware.
put('stm32f4xx.h',`#pragma once
#include <stdint.h>
typedef struct {uint32_t CFSR,HFSR,BFAR,MMFAR;} scb_double;
typedef struct {uint32_t CSR;} rcc_double;
extern scb_double scb; extern rcc_double rcc; extern uint32_t primask; extern unsigned resets;
#define SCB (&scb)
#define RCC (&rcc)
#define RCC_CSR_RMVF (1u<<24)
#define RCC_CSR_BORRSTF (1u<<25)
#define RCC_CSR_PORRSTF (1u<<27)
#define RCC_CSR_IWDGRSTF (1u<<29)
static inline uint32_t __get_PRIMASK(void){return primask;}
static inline void __set_PRIMASK(uint32_t v){primask=v;}
static inline void __disable_irq(void){primask=1;}
static inline void NVIC_SystemReset(void){++resets;}
`);
put('crash-test.c',`#ifdef __APPLE__
#define section(x) used /* Mach-O rejects the ELF section name */
#endif
#define BUILD_ID 0x1c72f11bu
#include "crash.c"
#include "trail.c"
#include <assert.h>
#include <string.h>
scb_double scb={0x8200,0x40000000,0x60000000,0}; rcc_double rcc; uint32_t primask; unsigned resets; volatile uint32_t g_ms;
unsigned char __ram_start__,__ram_end__;
int main(void){
 const uint32_t frame[8]={0,1,2,3,12,0x31d,0x2ee,0x61000000}; bool has=true;
 rcc.CSR=RCC_CSR_IWDGRSTF; assert(crash_boot(&has)==RCC_CSR_IWDGRSTF&&!has&&(rcc.CSR&RCC_CSR_RMVF));
 crash_save(frame,0x2001ff00); assert(resets==1); crash_boot(&has); assert(has);
 assert(g_crash.pc==0x2ee&&g_crash.lr==0x31d&&g_crash.psr==0x61000000&&g_crash.build_id==BUILD_ID&&g_crash.sp==0x2001ff00);
 assert(g_crash.cfsr==0x8200&&g_crash.hfsr==0x40000000&&g_crash.bfar==0x60000000&&g_crash.mmfar==0);
 const unsigned bits=sizeof g_crash*8; uint8_t *p=(uint8_t*)&g_crash; assert(bits==352);
#define FLIP(b) (p[(b)/8]^=1u<<((b)%8))
 for(unsigned a=0;a<bits;a++){FLIP(a);assert(!crash_valid(&g_crash));
  for(unsigned b=a+1;b<bits;b++){FLIP(b);assert(!crash_valid(&g_crash));FLIP(b);} FLIP(a);}
 assert(crash_valid(&g_crash));
 scb.CFSR=1u<<12; crash_save(NULL,0x1ffffff0); assert(resets==2&&crash_valid(&g_crash)); // stack could not be read
 assert(!g_crash.pc&&!g_crash.lr&&!g_crash.psr&&g_crash.sp==0x1ffffff0&&g_crash.cfsr==1u<<12);
 hardfault_report((uint32_t*)(uintptr_t)0x100,0xfffffff9u); assert(resets==3&&crash_valid(&g_crash)&&!g_crash.pc&&g_crash.sp==0x100);
 g_crash.magic=0;crash_boot(&has);assert(!has);
 assert(trail_boot(0)==0);
 for(unsigned i=0;i<3;i++){g_ms=i;trail_add(i,0);} assert(trail_boot(RCC_CSR_IWDGRSTF)==3);
 assert(trail_prev(0)->code==2&&trail_prev(2)->code==0);
 for(unsigned i=0;i<70;i++)trail_add(i,0); assert(trail_boot(0)==64);
 assert(trail_prev(0)->code==69&&trail_prev(63)->code==6&&primask==0);
 primask=1;trail_add(1,0);assert(primask==1);
 assert(trail_boot(RCC_CSR_PORRSTF)==0); trail_add(1,0); assert(trail_boot(RCC_CSR_BORRSTF)==0);
 g_trail.magic=0;assert(trail_boot(0)==0);
}
`);
put('watch-test.c',`#include "watch_fixed.c"
#include <assert.h>
#include <string.h>
int main(void){uint8_t b[9]={1,2,3,4,5,6,7,8,9};
 assert(process_input(NULL,0)); assert(!process_input(NULL,1));
 assert(!process_input(b,SIZE_MAX));assert(!process_input(b,9));
 assert(process_input(b,8));assert(!memcmp(b,g_sess.rx_buf,8));assert(g_sess.user_count==5);}
`);
// A minimal HAL double verifies the retarget contract, not STM32 hardware or HAL timing.
put('stm32f4xx_hal.h',`#pragma once
#include <stdint.h>
#include <stddef.h>
typedef struct {int unused;} UART_HandleTypeDef;
typedef enum {HAL_OK,HAL_ERROR,HAL_BUSY,HAL_TIMEOUT} HAL_StatusTypeDef;
extern unsigned ipsr;static inline unsigned __get_IPSR(void){return ipsr;}
HAL_StatusTypeDef HAL_UART_Transmit(UART_HandleTypeDef *,const uint8_t *,uint16_t,uint32_t);
`);
put('write-test.c',`#include "uart_write.c"
#include <assert.h>
UART_HandleTypeDef huart1;unsigned ipsr,calls;static HAL_StatusTypeDef result;
HAL_StatusTypeDef HAL_UART_Transmit(UART_HandleTypeDef *h,const uint8_t *p,uint16_t n,uint32_t t){
 assert(h==&huart1&&p&&n==1&&t==100);++calls;return result;}
int main(void){char c='x';
 assert(_write(0,&c,1)==-1&&errno==EBADF);
 assert(_write(1,&c,-1)==-1&&errno==EINVAL);
 assert(_write(1,NULL,1)==-1&&errno==EINVAL);
 assert(_write(1,&c,65536)==-1&&errno==EOVERFLOW);
 assert(_write(1,NULL,0)==0);ipsr=3;
 assert(_write(1,&c,1)==-1&&errno==EWOULDBLOCK);assert(calls==0);ipsr=0;
 result=HAL_OK;assert(_write(1,&c,1)==1);
 result=HAL_BUSY;assert(_write(2,&c,1)==-1&&errno==EAGAIN);
 result=HAL_TIMEOUT;assert(_write(1,&c,1)==-1&&errno==ETIMEDOUT);
 result=HAL_ERROR;assert(_write(1,&c,1)==-1&&errno==EIO);assert(calls==4);}
`);
for(const name of ['frame-test','crash-test','watch-test','write-test']) {
 run('clang',['-std=c11','-O1','-g','-Wall','-Wextra','-Werror','-fsanitize=address,undefined',name+'.c','-o',name]);
 run(join(work,name),[]);console.log('PASS ASan/UBSan '+name);
}
put('bug-control.c',`#define main example_main
#include "wp.c"
#undef main
#include <stdarg.h>
void pr(const char *s,...){(void)s;}
int main(void){return example_main();}
`);
run('clang',['-O1','-g','-fsanitize=undefined','-fno-sanitize-recover=all','bug-control.c','-o','bug-control']);
run(join(work,'bug-control'),[],{status:'failure',match:/index 8 out of bounds/});
console.log('PASS UBSan rejects original out-of-bounds example');

run('python3',['-I','-c','import ast,sys; ast.parse(open(sys.argv[1]).read())','flash_and_test.py']);
{
 const ci=readFileSync(join(work,'flash_and_test.py'),'utf8');
 const at=t=>{const i=ci.indexOf(t);assert.ok(i>=0,'flash_and_test.py: missing '+t);return i;};
 assert.ok(at('"load "')<at('reset_input_buffer()')&&at('reset_input_buffer()')<at('reader.start()')&&at('reader.start()')<at('"monitor reset run"'),
  'flash_and_test.py: order must be load, clear UART, start reader, reset run');
 assert.ok(!/["']-ex["']/.test(ci),'flash_and_test.py: several -ex commands hide a failed load');
}
console.log('PASS flash_and_test.py parses and keeps its order (text check, not a run)');

// Shared freestanding startup and semihosting, with actual nonzero process exit propagation.
put('io.c',`#include <stdint.h>
#include <stdarg.h>
static int sh(int op,const void *p){register int r0 __asm("r0")=op;register const void *r1 __asm("r1")=p;
 __asm volatile("bkpt 0xab":"+r"(r0):"r"(r1):"memory");return r0;}
__attribute__((noreturn)) void sh_exit(int code){uint32_t a[]={0x20026u,(uint32_t)code};sh(0x20,a);for(;;){}}
void pr(const char *f,...){char b[256];unsigned n=0;va_list ap;va_start(ap,f);
 while(*f&&n<250){if(*f!='%'){b[n++]=*f++;continue;}++f;
 if(*f=='0'){++f;if(*f=='8')++f;}
 unsigned x=va_arg(ap,unsigned);char tmp[16];unsigned k=0,base=*f=='x'?16:10;
 do{tmp[k++]="0123456789abcdef"[x%base];x/=base;}while(x);
 if(*f=='x')while(k<8)tmp[k++]='0';while(k&&n<250)b[n++]=tmp[--k];++f;}
 b[n]=0;va_end(ap);sh(4,b);}
extern uint32_t _sdata,_edata,_sidata,_sbss,_ebss,_estack;int main(void);void HardFault_Handler(void);
void Reset_Handler(void){uint32_t *s=&_sidata;for(uint32_t *d=&_sdata;d<&_edata;) *d++=*s++;
 for(uint32_t *d=&_sbss;d<&_ebss;) *d++=0;sh_exit(main());}
void __attribute__((weak)) HardFault_Handler(void){for(;;){}}
__attribute__((section(".vectors"),used)) const uintptr_t vectors[]={
 (uintptr_t)&_estack,(uintptr_t)Reset_Handler,0,(uintptr_t)HardFault_Handler};
`);
put('fault-trigger.c',`#include <stdint.h>
void pr(const char *,...);
#ifndef CASE
#define CASE 1
#endif
__attribute__((noinline,noreturn)) void trigger(void){
#if CASE==1 || CASE==4 || CASE==5 || CASE==6
 __asm volatile("ldr r0,=0x60000000\\n ldr r1,[r0]":::"r0","r1","memory");
#elif CASE==2
 __asm volatile("ldr r0,=trigger\\n bic r0,r0,#1\\n bx r0":::"r0");
#elif CASE==3
 *(volatile uint32_t*)0xe000ed14 |=1u<<4;
 __asm volatile("movs r0,#1\\n movs r1,#0\\n udiv r2,r0,r1":::"r0","r1","r2");
#elif CASE==7
 *(volatile uint32_t*)0xe000ed14 |=1u<<3;
 __asm volatile("ldr r0,=0x20000101\\n ldr r1,[r0]":::"r0","r1");
#endif
 for(;;){}
}
int main(void){
#if CASE==4
 __asm volatile("ldr r0,=0x20010000\\n msr psp,r0\\n movs r0,#2\\n msr control,r0\\n isb":::"r0","memory");
#elif CASE==5 || CASE==6
 *(volatile uint32_t*)0xe000ed88|=0xfu<<20;
 __asm volatile("dsb\\n isb":::"memory");
#if CASE==5
 *(volatile uint32_t*)0xe000ef34 &=~(1u<<30); // eager stacking
#endif
 __asm volatile("movs r0,#42\\n vmov s0,r0":::"r0","s0");
#endif
 trigger();}
`);
const arm='arm-none-eabi-gcc';
// The harness printed in 10-03 must build with the listings that point to it.
put('an386.ld',readFileSync(join(work,'link.ld'),'utf8').replace(/ORIGIN = 0x08000000/,'ORIGIN = 0x00000000'));
assert.match(readFileSync(join(work,'an386.ld'),'utf8'),/FLASH[^\n]*ORIGIN = 0x00000000/);
const harness=['-mcpu=cortex-m4','-mthumb','-g','-ffreestanding','-nostdlib','-Wall','-Wextra','-Werror'];
run(arm,[...harness,'-O0','-T','link.ld','startup.c','sh.c','wp.c','-lgcc','-o','wp.elf']);
// 10-03: the fixed process_input() must link in the same harness and keep user_count at 5.
put('wp_fixed.c',readFileSync(join(work,'watch_fixed.c'),'utf8')+'void pr(const char *, ...);\n'+wp.slice(wp.indexOf('int main(void)')));
run(arm,[...harness,'-O0','-T','link.ld','startup.c','sh.c','wp_fixed.c','-lgcc','-o','wp_fixed.elf']);
if(qemu) for(const [elf,match] of [['wp.elf',/user_count = 1879048197/],['wp_fixed.elf',/user_count = 5 /]])
 run('qemu-system-arm',['-M','netduinoplus2','-display','none','-semihosting-config','enable=on,target=native','-kernel',elf],{match});
run(arm,[...harness,'-O1','-T','an386.ld','startup.c','sh.c','dump.c','-lgcc','-o','dump.elf']);
const hfLines={3:['read_unmapped',40],4:['write_null_next',35],5:['divide',48]}; // printed addr2line output of 10-04
for(let i=1;i<=5;++i){
 run(arm,[...harness,'-O1','-DCASE='+i,'-T','an386.ld','startup.c','sh.c','hf.c','-lgcc','-o',`hf${i}.elf`]);
 if(!hfLines[i]) continue;
 const [fn,line]=hfLines[i], symbols=run('arm-none-eabi-nm',[`hf${i}.elf`]);
 run('arm-none-eabi-addr2line',['-s','-e',`hf${i}.elf`,'0x'+symbols.match(new RegExp(`^(\\w+) T ${fn}$`,'m'))[1]],{match:new RegExp(`^hf\\.c:${line}\\b`)});
 assert.match(text['part10-04-hardfault-analysis.md'],new RegExp(`^${fn}\\nhf\\.c:${line}$`,'m'));
}
run(arm,[...harness,'-O1','-T','an386.ld','startup.c','sh.c','fault_handler.c','fault-trigger.c','-lgcc','-o','fault_handler.elf']);
console.log('PASS arm-none-eabi-gcc builds the 10-03 harness with wp.c, dump.c, hf.c (five cases, line numbers match) and fault_handler.c');
const flags=['-mcpu=cortex-m4','-mthumb','-O1','-g','-ffreestanding','-fno-builtin','-nostdlib'];
for(let i=1;i<=7;++i){
 run(arm,[...flags,'-DCASE='+i,'-mfpu=fpv4-sp-d16','-mfloat-abi=softfp','-T','an386.ld','io.c','fault_handler.c','fault-trigger.c','-lgcc','-o',`fault${i}.elf`]);
 if(!qemu){console.log(`PASS build, SKIP QEMU fault case ${i}`);continue;}
 const out=run('qemu-system-arm',['-M','mps2-an386','-display','none','-serial','none','-monitor','none','-semihosting-config','enable=on,target=native','-kernel',`fault${i}.elf`],{status:1,match:/PC=0x/});
 const cfsr=Number.parseInt(out.match(/CFSR=0x([0-9a-f]+)/)[1],16);
 const expected=i===2?1<<17:i===3?1<<25:i===7?1<<24:0x8200;
 assert.equal(cfsr,expected,out);assert.match(out,/HFSR=0x40000000/);
 const exc=out.match(/EXC_RETURN=0x([0-9a-f]+)/)[1];
 assert.equal(exc,i===4?'fffffffd':i===5||i===6?'ffffffe9':'fffffff9');
 const pc=out.match(/PC=0x([0-9a-f]+)/)[1];
 run('arm-none-eabi-addr2line',['-e',`fault${i}.elf`,pc],{match:/fault-trigger.c:/});
 console.log(`PASS QEMU fault case ${i}: EXC_RETURN=${exc}, CFSR=${cfsr.toString(16)}, stacked PC resolves to trigger`);
}
put('retained.c',`#include "crash_record.h"
void pr(const char *,...);
__attribute__((section(".noinit"))) crash_record_t record;
int main(void){if(crash_valid(&record)){record.magic=0;pr("retained record verified and cleared\\n");return 0;}
 record.magic=0;record.pc=1;record.lr=2;record.psr=3;record.cfsr=4;record.hfsr=5;crash_commit(&record);
 __asm volatile("dsb":::"memory");
 *(volatile uint32_t*)0xe000ed0c=0x05fa0004;__asm volatile("dsb":::"memory");for(;;){}}
`);
run(arm,[...flags,'-T','an386.ld','io.c','retained.c','-lgcc','-o','retained.elf']);
if(!qemu) {
 console.log('PASS build, SKIP QEMU retained record; SKIP QEMU dump.elf and hf.c; SKIP QEMU UART probes (uart_l4.c not built)');
} else {
run('qemu-system-arm',['-M','mps2-an386','-display','none','-serial','none','-monitor','none','-semihosting-config','enable=on,target=native','-kernel','retained.elf'],{match:/retained record verified and cleared/});
console.log('PASS QEMU NOLOAD record survives SYSRESETREQ and validates next boot');
run('qemu-system-arm',['-M','mps2-an386','-display','none','-serial','none','-monitor','none','-semihosting-config','enable=on,target=native','-kernel','dump.elf'],{match:/first boot: running[\s\S]*Previous crash: PC=0x[0-9a-f]{8} LR=0x[0-9a-f]{8} CFSR=0x00008200 BFAR=0x60000000/});
for(const [i,cfsr] of [[3,'00008200'],[4,'00020000'],[5,'02000000']])
 run('qemu-system-arm',['-M','mps2-an386','-display','none','-serial','none','-monitor','none','-semihosting-config','enable=on,target=native','-kernel',`hf${i}.elf`],{status:1,match:new RegExp(`CFSR = 0x${cfsr}`)});
console.log('PASS QEMU hf.c cases 3-5 report the CFSR printed in 10-04');
console.log('PASS QEMU dump.c reports the previous crash after SYSRESETREQ');
const core=process.env.CMSIS_CORE_INCLUDE, l4=process.env.CMSIS_L4_INCLUDE;
assert.ok(core&&l4,'set CMSIS_CORE_INCLUDE and CMSIS_L4_INCLUDE for the UART probe');
for(const variant of ['normal','NO_TE','NO_CLOCK']){
 const serial=join(work,`uart-${variant}.txt`);put(`uart-${variant}.txt`,'');
 run(arm,[...flags,'-DSTM32L475xx',...(variant==='normal'?[]:['-D'+variant]),'-I'+core,'-I'+l4,'-T','link.ld','io.c','uart_l4.c','-lgcc','-o',`uart-${variant}.elf`]);
 const out=run('qemu-system-arm',['-M','b-l475e-iot01a','-display','none','-serial','null','-serial','file:'+serial,'-monitor','none','-semihosting-config','enable=on,target=native','-kernel',`uart-${variant}.elf`],{status:variant==='NO_TE'?2:0,match:variant==='NO_TE'?/TX incomplete/:/sent/});
 assert.equal(readFileSync(serial,'utf8'),variant==='NO_TE'?'':'Hello\r\n',out);
 console.log(`PASS QEMU UART ${variant}: bounded exit and exact serial bytes; NO_CLOCK is a model limitation`);
}
}
assert.equal(Math.round(84000000/115200),729);
assert.ok(Math.abs((84000000/729/115200-1)*100-0.02286)<0.00001);
console.log('PASS baud arithmetic; evidence: '+work+(qemu?'':' (QEMU probes were skipped)'));
