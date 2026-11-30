// Extract the published examples; host sanitizers and boardless Cortex-M fault/UART probes.
import assert from 'node:assert/strict';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
const work=resolve(process.env.RECIPES_REVIEW_WORK ?? '/private/tmp/recipes-fault-uart-review');
mkdirSync(work,{recursive:true});
const put=(name,s)=>writeFileSync(join(work,name),s);
put('commands.log','');
for(const f of ['part10-03-gdb-remote-debug.md','part10-04-hardfault-analysis.md','part10-05-uart-not-printing.md']) {
 const path='src/content/blog/embedded/modern-recipes/'+f;
 const s=readFileSync(path,'utf8');
 const old=spawnSync('git',['show','HEAD:'+path],{encoding:'utf8'});
 assert.equal(old.status,0); assert.equal(s.split('---')[1],old.stdout.split('---')[1]);
 for(const [,body] of s.matchAll(/^```(?:c|python)\n([\s\S]*?)^```/gm)) {
  const name=body.match(/^(?:\/\/|#) ([\w-]+\.(?:c|h|py))\b/m)?.[1];
  if(name) put(name,body);
 }
}
function run(cmd,args,{status=0,match,timeout=30000}={}) {
 const r=spawnSync(cmd,args,{cwd:work,encoding:'utf8',timeout,maxBuffer:4*1024*1024});
 const out=(r.stdout??'')+(r.stderr??'');
 writeFileSync(join(work,'commands.log'),`${cmd} ${args.join(' ')}\n${out}\n`,{flag:'a'});
 if(r.error) throw r.error;
 if(status==='failure') assert.ok(r.status!==0,out); else assert.equal(r.status,status,out);
 if(match)assert.match(out,match); return out;
}
put('frame-test.c',`#include "fault_frame.h"
#include "fault_record.h"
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
 volatile fault_record_t r={0}; assert(!fault_record_valid(&r));
 fault_record_save(&r,1,2,3,4,5); assert(fault_record_valid(&r));
 r.pc^=1; assert(!fault_record_valid(&r));r.pc^=1;
 r.magic=0;assert(!fault_record_valid(&r));
}
`);
put('watch-test.c',`#include "watch_fixed.c"
#include <assert.h>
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
for(const name of ['frame-test','watch-test','write-test']) {
 run('clang',['-std=c11','-O1','-g','-Wall','-Wextra','-Werror','-fsanitize=address,undefined',name+'.c','-o',name]);
 run(join(work,name),[]);console.log('PASS ASan/UBSan '+name);
}
put('bug-control.c',`#define main example_main
#include "watch_bug.c"
#undef main
#include <stdarg.h>
void pr(const char *s,...){(void)s;}
int main(void){return example_main();}
`);
run('clang',['-O1','-g','-fsanitize=undefined','-fno-sanitize-recover=all','bug-control.c','-o','bug-control']);
run(join(work,'bug-control'),[],{status:'failure',match:/index 8 out of bounds/});
console.log('PASS UBSan rejects original out-of-bounds example');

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
const linker=origin=>`ENTRY(Reset_Handler)
MEMORY { FLASH(rx):ORIGIN=${origin},LENGTH=1M RAM(rwx):ORIGIN=0x20000000,LENGTH=128K }
SECTIONS { .text : { KEEP(*(.vectors)) *(.text*) *(.rodata*) . = ALIGN(4); } >FLASH
 .data : { _sdata=.; *(.data*) . = ALIGN(4); _edata=.; } >RAM AT>FLASH
 _sidata=LOADADDR(.data);
 .bss (NOLOAD): { _sbss=.; *(.bss*) *(COMMON) . = ALIGN(4); _ebss=.; } >RAM
 .noinit (NOLOAD): { *(.noinit*) } >RAM
 __ram_start__=ORIGIN(RAM); __ram_end__=ORIGIN(RAM)+LENGTH(RAM); _estack=__ram_end__; }
`;
put('mps2.ld',linker('0'));put('l4.ld',linker('0x08000000'));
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
const flags=['-mcpu=cortex-m4','-mthumb','-O1','-g','-ffreestanding','-fno-builtin','-nostdlib'];
for(let i=1;i<=7;++i){
 run(arm,[...flags,'-DCASE='+i,'-mfpu=fpv4-sp-d16','-mfloat-abi=softfp','-T','mps2.ld','io.c','fault_handler.c','fault-trigger.c','-lgcc','-o',`fault${i}.elf`]);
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
put('retained.c',`#include "fault_record.h"
void pr(const char *,...);
__attribute__((section(".noinit"))) volatile fault_record_t record;
int main(void){if(fault_record_valid(&record)){record.magic=0;pr("retained record verified and cleared\\n");return 0;}
 fault_record_save(&record,1,2,3,4,5);__asm volatile("dsb":::"memory");
 *(volatile uint32_t*)0xe000ed0c=0x05fa0004;__asm volatile("dsb":::"memory");for(;;){}}
`);
run(arm,[...flags,'-T','mps2.ld','io.c','retained.c','-lgcc','-o','retained.elf']);
run('qemu-system-arm',['-M','mps2-an386','-display','none','-serial','none','-monitor','none','-semihosting-config','enable=on,target=native','-kernel','retained.elf'],{match:/retained record verified and cleared/});
console.log('PASS QEMU NOLOAD record survives SYSRESETREQ and validates next boot');
const deps='/private/tmp/recipes-fault-uart-20261129';
const core='/private/tmp/recipes-mpmc-debug-20261129/CMSIS_5-5.9.0/CMSIS/Core/Include';
for(const variant of ['normal','NO_TE','NO_CLOCK']){
 const serial=join(work,`uart-${variant}.txt`);put(`uart-${variant}.txt`,'');
 run(arm,[...flags,'-DSTM32L475xx',...(variant==='normal'?[]:['-D'+variant]),'-I'+core,'-I'+deps+'/cmsis-device-l4-1.7.3/Include','-T','l4.ld','io.c','uart_l4.c','-lgcc','-o',`uart-${variant}.elf`]);
 const out=run('qemu-system-arm',['-M','b-l475e-iot01a','-display','none','-serial','null','-serial','file:'+serial,'-monitor','none','-semihosting-config','enable=on,target=native','-kernel',`uart-${variant}.elf`],{status:variant==='NO_TE'?2:0,match:variant==='NO_TE'?/TX incomplete/:/sent/});
 assert.equal(readFileSync(serial,'utf8'),variant==='NO_TE'?'':'Hello\r\n',out);
 console.log(`PASS QEMU UART ${variant}: bounded exit and exact serial bytes; NO_CLOCK is a model limitation`);
}
assert.equal(Math.round(84000000/115200),729);
assert.ok(Math.abs((84000000/729/115200-1)*100-0.02286)<0.00001);
console.log('PASS baud arithmetic; evidence: '+work);
