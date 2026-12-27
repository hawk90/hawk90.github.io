import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync,readdirSync,existsSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {resolve,join} from 'node:path';
import {createHash} from 'node:crypto';

// Read articles and official kernel; write only generated files under work.
const kernel=resolve(process.env.FREERTOS_KERNEL_DIR??'/private/tmp/FreeRTOS-Kernel-11.2.0');
const work=resolve(process.env.MODERN_RTOS_WORK??`/private/tmp/modern-rtos-${Date.now()}`);
const toolbin=process.env.ARM_TOOLCHAIN_BIN;
assert.ok(toolbin,'Set ARM_TOOLCHAIN_BIN to an Arm GNU bin directory with C headers.');
assert.ok(existsSync(join(kernel,'tasks.c')),'Set FREERTOS_KERNEL_DIR to official V11.2.0 sources.');
assert.match(readFileSync(join(kernel,'include/task.h'),'utf8'),/tskKERNEL_VERSION_NUMBER\s+"V11\.2\.0"/);
mkdirSync(work,{recursive:true});
const env={...process.env,PATH:toolbin+':'+process.env.PATH};
const sources=[1,2,3].map(n=>{const dir='src/content/blog/embedded/modern-recipes';const file=join(dir,readdirSync(dir).find(x=>x.startsWith(`part6-0${n}-`)));return{file,text:readFileSync(file,'utf8')};});
const blocks=(n,lang)=>[...sources[n-1].text.matchAll(new RegExp('^```'+lang+'\\n([\\s\\S]*?)^```','gm'))].map(m=>m[1]);
const extract=(n,lang,needle)=>{const b=blocks(n,lang).find(x=>x.includes(needle));assert.ok(b,needle);return b;};
const write=(f,s)=>writeFileSync(join(work,f),s);
const read=f=>readFileSync(join(work,f),'utf8');
const commands=[];const cases=[];
function run(args,expected=0,markers=[]){const r=spawnSync(args[0],args.slice(1),{cwd:work,env,encoding:'utf8',timeout:30000,maxBuffer:8*1024*1024});const output=(r.stdout??'')+(r.stderr??'');commands.push({args,status:r.status,expected,signal:r.signal,output});write('commands.json',JSON.stringify(commands,null,2)+'\n');assert.equal(r.status,expected,`${args.join(' ')}\n${r.error??''}\n${output}`);for(const m of markers)assert.ok(output.includes(m),m+'\n'+output);return output;}
write('FreeRTOSConfig.h',`#ifndef FREERTOS_CONFIG_H
#define FREERTOS_CONFIG_H
#ifndef configUSE_PREEMPTION_OVERRIDE
#define configUSE_PREEMPTION_OVERRIDE 1
#endif
#define configUSE_PREEMPTION configUSE_PREEMPTION_OVERRIDE
#ifndef configUSE_TIME_SLICING
#define configUSE_TIME_SLICING 1
#endif
#ifndef configUSE_TICKLESS_IDLE
#define configUSE_TICKLESS_IDLE 0
#endif
#define configCPU_CLOCK_HZ 25000000UL
#ifndef configTICK_RATE_HZ
#define configTICK_RATE_HZ 1000
#endif
#define configMAX_PRIORITIES 8
#define configMINIMAL_STACK_SIZE 256
#define configTOTAL_HEAP_SIZE (64*1024)
#define configMAX_TASK_NAME_LEN 16
#define configTICK_TYPE_WIDTH_IN_BITS TICK_TYPE_WIDTH_32_BITS
#define configSUPPORT_STATIC_ALLOCATION 0
#define configSUPPORT_DYNAMIC_ALLOCATION 1
#define configUSE_IDLE_HOOK 0
#define configUSE_TICK_HOOK 0
#define configUSE_MUTEXES 1
#define configUSE_RECURSIVE_MUTEXES 1
#define configUSE_COUNTING_SEMAPHORES 1
#define configUSE_TIMERS 1
#define configTIMER_TASK_PRIORITY 2
#define configTIMER_QUEUE_LENGTH 10
#define configTIMER_TASK_STACK_DEPTH 256
#define configUSE_TRACE_FACILITY 1
#define configUSE_PORT_OPTIMISED_TASK_SELECTION 1
#define configKERNEL_INTERRUPT_PRIORITY (7u<<5)
#define configMAX_SYSCALL_INTERRUPT_PRIORITY (5u<<5)
#define INCLUDE_xTaskDelayUntil 1
#define INCLUDE_vTaskDelay 1
#define INCLUDE_vTaskDelete 1
#define INCLUDE_vTaskSuspend 1
#define INCLUDE_uxTaskGetStackHighWaterMark 1
extern void assertion_failed(const char*,int);
#define configASSERT(x) do {if(!(x))assertion_failed(__FILE__,__LINE__);}while(0)
#ifdef COUNT_SYSTICK
extern volatile unsigned systick_entries;
#define traceISR_ENTER() (systick_entries++)
#endif
#endif
`);
write('link.ld',`ENTRY(Reset_Handler)
MEMORY { FLASH (rx) : ORIGIN = 0, LENGTH = 1M
 RAM (rwx) : ORIGIN = 0x20000000, LENGTH = 128K }
_estack = ORIGIN(RAM) + LENGTH(RAM);
SECTIONS {
 .vectors : { KEEP(*(.vectors)) } > FLASH
 .text : { *(.text*) *(.rodata*) } > FLASH
 .data : { . = ALIGN(4); _sdata = .; *(.data*) . = ALIGN(4); _edata = .; } > RAM AT > FLASH
 _sidata = LOADADDR(.data);
 .bss (NOLOAD) : { . = ALIGN(4); _sbss = .; *(.bss*) *(COMMON) . = ALIGN(4); _ebss = .; } > RAM
 ASSERT(_ebss + 4096 <= _estack, "RAM does not leave 4K MSP")
}
`);
write('startup.c',`#include <stdint.h>
extern uint32_t _sdata,_edata,_sidata,_sbss,_ebss,_estack;
extern int main(void);extern void hosted_exit(int);
void SVC_Handler(void),PendSV_Handler(void),SysTick_Handler(void);
void default_handler(void){hosted_exit(91);}
__attribute__((weak,alias("default_handler"))) void TIMER0_IRQHandler(void);
void Reset_Handler(void){uint32_t*s=&_sidata;for(uint32_t*p=&_sdata;p<&_edata;p++)*p=*s++;for(uint32_t*p=&_sbss;p<&_ebss;p++)*p=0;hosted_exit(main());}
__attribute__((section(".vectors"),used)) const void *const vectors[48]={&_estack,Reset_Handler,[2]=default_handler,[3]=default_handler,[11]=SVC_Handler,[14]=PendSV_Handler,[15]=SysTick_Handler,[24]=TIMER0_IRQHandler};
`);
write('io.c',String.raw`#include <stdint.h>
#include <stddef.h>
#include <stdarg.h>
static void out(char c){*(volatile uint32_t*)0x40004008=1;while(*(volatile uint32_t*)0x40004004&1u){}*(volatile uint32_t*)0x40004000=(unsigned char)c;}
static void str(const char*s){while(*s)out(*s++);}
static void number(unsigned n){char b[12];unsigned k=0;do{b[k++]=(char)('0'+n%10);n/=10;}while(n);while(k)out(b[--k]);}
void pr(const char*f,...){va_list a;va_start(a,f);while(*f){if(*f!='%'){out(*f++);continue;}f++;if(*f=='u')number(va_arg(a,unsigned));else if(*f=='d'){int n=va_arg(a,int);if(n<0){out('-');number(0u-(unsigned)n);}else number((unsigned)n);}else if(*f=='s')str(va_arg(a,const char*));else out(*f);if(*f)f++;}va_end(a);}
__attribute__((noreturn))void hosted_exit(int code){uint32_t block[]={0x20026u,(uint32_t)code};register int r0 __asm("r0")=0x20;register void*r1 __asm("r1")=block;__asm volatile("bkpt 0xab":"+r"(r0):"r"(r1):"memory");for(;;){}}
void assertion_failed(const char*f,int line){pr("ASSERT %s:%d\n",f,line);hosted_exit(70);}
void*memset(void*d,int c,size_t n){unsigned char*p=d;for(size_t i=0;i<n;i++)p[i]=(unsigned char)c;return d;}
void*memcpy(void*d,const void*s,size_t n){unsigned char*p=d;const unsigned char*q=s;for(size_t i=0;i<n;i++)p[i]=q[i];return d;}
size_t strlen(const char*s){size_t n=0;while(s[n])n++;return n;}
`);
write('stubs.c','void SVC_Handler(void){}void PendSV_Handler(void){}void SysTick_Handler(void){}\n');
const cc='arm-none-eabi-gcc';const flags=['-mcpu=cortex-m3','-mthumb','-O2','-std=c11','-ffreestanding','-fno-builtin','-nostdlib','-Wall','-Wextra','-I',work,'-I',join(kernel,'include'),'-I',join(kernel,'portable/GCC/ARM_CM3'),'-DvPortSVCHandler=SVC_Handler','-DxPortPendSVHandler=PendSV_Handler','-DxPortSysTickHandler=SysTick_Handler',
 // configASSERT stores __FILE__, so map the kernel path to a fixed one: the text size must not depend on where the kernel is.
 `-fmacro-prefix-map=${kernel}=/private/tmp/FreeRTOS-Kernel-11.2.0`];
const kernelFiles=['tasks.c','queue.c','list.c','timers.c','event_groups.c','portable/GCC/ARM_CM3/port.c','portable/MemMang/heap_4.c'].map(x=>join(kernel,x));
run([cc,'--version']);run(['qemu-system-arm','--version']);
// Regression: a scan scope mixing individual files and a directory must index
// task.h/tasks.c too, rather than reporting all their APIs missing.
run(['python3','-c',`import importlib.util, pathlib, sys
spec=importlib.util.spec_from_file_location("cited",sys.argv[1]); module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
module.CACHE_DIR=pathlib.Path(sys.argv[3])/"symbol-cache"
scope=["tasks.c","include/task.h","portable/GCC/ARM_CM3/"]
tokens,count,cached=module.build_token_index(sys.argv[2],scope)
assert count >= 4, count
assert {"xTaskDelayUntil","vTaskDelayUntil","xPortSysTickHandler"} <= tokens
again,again_count,cache_hit=module.build_token_index(sys.argv[2],scope)
assert cache_hit and again==tokens and again_count==count
print("SYMBOL_FILE_DIRECTORY_PASS",count)
`,resolve('scripts/audit-cited-symbols.py'),kernel,work],0,['SYMBOL_FILE_DIRECTORY_PASS']);
function build(name,body,extra=[],withKernel=true){write(name+'.c',body);run([cc,...flags,...extra,'-T','link.ld','startup.c','io.c',name+'.c',...(withKernel?kernelFiles:['stubs.c']),'-lgcc','-o',name+'.elf']);return run(['arm-none-eabi-size',name+'.elf']);}
function execute(name,expected=0,markers=[]){const output=run(['qemu-system-arm','-M','mps2-an385','-display','none','-monitor','none','-serial','stdio','-nic','none','-semihosting-config','enable=on,target=native','-icount','shift=5','-kernel',name+'.elf'],expected,markers);cases.push({name,status:expected,output});return output;}
const sizes={};
sizes.rtos4=build('rtos4',extract(1,'c','/* rtos4.c'));const heapOutput=execute('rtos4',0,['heap total 65536']);
sizes.superloop=build('superloop',extract(1,'c','/* superloop.c'),[],false);execute('superloop',0,['superloop done']);
assert.ok(sources[0].text.includes(heapOutput.split('\n')[0]),'Heap output in article is stale.');
for(const size of Object.values(sizes))assert.ok(sources[0].text.includes(size.trim().split('\n').at(-1).trim()),'Size output in article is stale.');
for(const [name,extra,expected,markers]of [['isr-bad',[],70,['ASSERT']],['isr-good',['-DUSE_FROM_ISR'],0,['got 1','got 2','got 3']]]){build(name,extract(1,'c','/* isr_misuse.c'),extra);execute(name,expected,markers);}
build('isr-priority-bad',extract(1,'c','/* isr_misuse.c').replace('NVIC_IPR8 = 6u << 5','NVIC_IPR8 = 0u << 5'),['-DUSE_FROM_ISR']);execute('isr-priority-bad',70,['ASSERT']);
build('coop-isr-yield',extract(1,'c','/* isr_misuse.c'),['-DUSE_FROM_ISR','-DconfigUSE_PREEMPTION_OVERRIDE=0']);execute('coop-isr-yield',0,['got 1','got 2','got 3']);
for(const [name,extra]of [['period-relative',[]],['period-until',['-DUSE_UNTIL']]]){build(name,extract(2,'c','/* period.c'),extra);const out=execute(name);const ticks=[...out.matchAll(/k=(\d+) wake=(\d+)/g)].map(m=>Number(m[2]));assert.equal(ticks.length,8);if(extra.length)assert.deepEqual(ticks,[10,20,30,40,50,60,70,80]);else assert.ok(ticks[7]>80);}
for(const prio of [2,1]){const name='priority-'+prio;build(name,extract(2,'c','/* prio.c'),['-DCTRL_PRIO='+prio]);execute(name,0,['control prio '+prio]);}
for(const mode of [1,0]){const name='coop-'+mode;build(name,extract(3,'c','/* coop.c'),['-DconfigUSE_PREEMPTION_OVERRIDE='+mode]);const out=execute(name,0,['preemption '+mode]);assert.match(out,new RegExp(`urgent runs at tick ${mode?5:30} \\(`));}
for(const mode of [0,1]){const name='tickless-'+mode;build(name,extract(3,'c','/* tickless.c'),['-DCOUNT_SYSTICK','-DconfigUSE_TICKLESS_IDLE='+mode]);const out=execute(name);const m=out.match(/tickless=(\d): (\d+) ticks passed, (\d+) SysTick interrupts/);assert.ok(m);assert.equal(Number(m[2]),100);assert.equal(Number(m[3]),mode?1:100);}
build('tickless-long',extract(3,'c','/* tickless.c').replace('vTaskDelay(100);','vTaskDelay(1000);'),['-DCOUNT_SYSTICK','-DconfigUSE_TICKLESS_IDLE=1']);
const longSleep=execute('tickless-long');const longCount=longSleep.match(/1000 ticks passed, (\d+) SysTick interrupts/);assert.ok(longCount);assert.ok(Number(longCount[1])>1&&Number(longCount[1])<1000);
// Compile and run the article's actual 1 ms control task at two tick rates.
const controlBody=`#include "FreeRTOS.h"\n#include "task.h"\nextern void hosted_exit(int);void pid_step(void){hosted_exit(0);}\n`+extract(2,'c','void task_control')+`\nint main(void){if(xTaskCreate(task_control,"control",256,0,2,0)!=pdPASS)hosted_exit(2);vTaskStartScheduler();return 3;}\n`;
for(const rate of [1000,100]){const name='one-ms-'+rate;build(name,controlBody,['-DconfigTICK_RATE_HZ='+rate]);execute(name,rate===1000?0:70,rate===1000?[]:['ASSERT']);}
// Exercise disconnect during authentication with real kernel queues.
const stateBody=`#include "FreeRTOS.h"\n#include "task.h"\n#include "queue.h"\nextern void hosted_exit(int);extern void pr(const char*,...);\ntypedef enum {E_CONNECTED,E_AUTH_OK,E_NOTIFY_EN,E_PACKET,E_DISCONNECT} ble_event_t;\nQueueHandle_t ble_evt_q;\nvoid handle_packet(void){if(uxQueueMessagesWaiting(ble_evt_q)!=0)hosted_exit(9);pr("STATE_DISCONNECT_PASS\\n");hosted_exit(0);}\n`+extract(2,'c','typedef enum { S_DISC')+`\nint main(void){ble_evt_q=xQueueCreate(16,sizeof(ble_event_t));configASSERT(ble_evt_q);ble_event_t events[]={E_CONNECTED,E_DISCONNECT,E_AUTH_OK,E_NOTIFY_EN,E_PACKET,E_CONNECTED,E_AUTH_OK,E_NOTIFY_EN,E_PACKET};for(unsigned i=0;i<sizeof(events)/sizeof(events[0]);i++){BaseType_t ok=xQueueSend(ble_evt_q,&events[i],0);configASSERT(ok==pdPASS);}if(xTaskCreate(task_ble,"ble",256,0,2,0)!=pdPASS)hosted_exit(2);vTaskStartScheduler();return 3;}\n`;
build('state-disconnect',stateBody);execute('state-disconnect',0,['STATE_DISCONNECT_PASS']);
const report={status:'PASS',work,sourceVersion:'FreeRTOS-Kernel V11.2.0',compiler:commands[0].output.split('\n')[0],commandCount:commands.length,qemuRuns:cases.length,sizes,heapOutput,cases,chapters:sources.map(s=>({file:s.file,sha256:createHash('sha256').update(s.text).digest('hex')})),kernelFiles:kernelFiles.map(file=>({file,sha256:createHash('sha256').update(readFileSync(file)).digest('hex')})),limits:['QEMU functional/tick behavior only, no physical WCET/latency/power claim','Only documented ARM_CM3 single-core configuration; no other ports or SMP','Application hardware sketches are excerpts; runtime cases use CMSDK TIMER0 and generated platform glue']};write('report.json',JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report,null,2));
