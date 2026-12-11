import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync,readdirSync,existsSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {resolve,join} from 'node:path';
import {createHash} from 'node:crypto';

// Read articles and official kernel; write only generated files under work.
const kernel=resolve(process.env.FREERTOS_KERNEL_DIR??'/private/tmp/FreeRTOS-Kernel-11.2.0');
const work=resolve(process.env.MODERN_IPC_WORK??`/private/tmp/modern-ipc-${Date.now()}`);
const toolbin=process.env.ARM_TOOLCHAIN_BIN;
assert.ok(toolbin,'Set ARM_TOOLCHAIN_BIN to an Arm GNU bin directory with C headers.');
assert.ok(existsSync(join(kernel,'tasks.c')),'Set FREERTOS_KERNEL_DIR to official V11.2.0 sources.');
assert.match(readFileSync(join(kernel,'include/task.h'),'utf8'),/tskKERNEL_VERSION_NUMBER\s+"V11\.2\.0"/);
mkdirSync(work,{recursive:true});
const env={...process.env,PATH:toolbin+':'+process.env.PATH};
const sources=[4,5,6].map(n=>{const dir='src/content/blog/embedded/modern-recipes';const file=join(dir,readdirSync(dir).find(x=>x.startsWith(`part6-0${n}-`)));return{file,text:readFileSync(file,'utf8')};});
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
#define configSUPPORT_STATIC_ALLOCATION 1
#define configKERNEL_PROVIDED_STATIC_MEMORY 1
#define configUSE_QUEUE_SETS 1
#define INCLUDE_uxTaskPriorityGet 1
#define INCLUDE_xSemaphoreGetMutexHolder 1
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
static void number(unsigned n,unsigned base,unsigned width){char b[32];unsigned k=0;do{b[k++]="0123456789abcdef"[n%base];n/=base;}while(n);while(width>k){out(' ');width--;}while(k)out(b[--k]);}
void pr(const char*f,...){va_list a;va_start(a,f);while(*f){if(*f!='%'){out(*f++);continue;}f++;unsigned w=0;while(*f>='0'&&*f<='9'){w=w*10+(unsigned)(*f-'0');f++;}if(*f=='u')number(va_arg(a,unsigned),10,w);else if(*f=='x')number(va_arg(a,unsigned),16,w);else if(*f=='d'){int n=va_arg(a,int);if(n<0){out('-');number(0u-(unsigned)n,10,w);}else number((unsigned)n,10,w);}else if(*f=='s')str(va_arg(a,const char*));else out(*f);if(*f)f++;}va_end(a);}
__attribute__((noreturn))void hosted_exit(int code){uint32_t block[]={0x20026u,(uint32_t)code};register int r0 __asm("r0")=0x20;register void*r1 __asm("r1")=block;__asm volatile("bkpt 0xab":"+r"(r0):"r"(r1):"memory");for(;;){}}
void assertion_failed(const char*f,int line){pr("ASSERT %s:%d\n",f,line);hosted_exit(70);}
void*memset(void*d,int c,size_t n){unsigned char*p=d;for(size_t i=0;i<n;i++)p[i]=(unsigned char)c;return d;}
void*memcpy(void*d,const void*s,size_t n){unsigned char*p=d;const unsigned char*q=s;for(size_t i=0;i<n;i++)p[i]=q[i];return d;}
size_t strlen(const char*s){size_t n=0;while(s[n])n++;return n;}
`);
write('stubs.c','void SVC_Handler(void){}void PendSV_Handler(void){}void SysTick_Handler(void){}\n');
const cc='arm-none-eabi-gcc';const flags=['-mcpu=cortex-m3','-mthumb','-O2','-std=c11','-ffreestanding','-fno-builtin','-nostdlib','-Wall','-Wextra','-I',work,'-I',join(kernel,'include'),'-I',join(kernel,'portable/GCC/ARM_CM3'),'-DvPortSVCHandler=SVC_Handler','-DxPortPendSVHandler=PendSV_Handler','-DxPortSysTickHandler=SysTick_Handler'];
const kernelFiles=['tasks.c','queue.c','list.c','timers.c','event_groups.c','stream_buffer.c','portable/GCC/ARM_CM3/port.c','portable/MemMang/heap_4.c'].map(x=>join(kernel,x));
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
for(const kind of [0,1,2]){const name='events-'+kind;build(name,extract(1,'c','/* evcount.c'),['-DKIND='+kind]);execute(name,0,[kind===0?'events sent 30, give failed 20, taken 10':'events sent 30, give failed 0, taken 30']);}
for(const [name,extra] of [['pi-mutex',[]],['pi-binary',['-DUSE_BINARY']]]){build(name,extract(2,'c','/* pi.c'),extra);execute(name,0,['High asked at tick 2']);}
const wait=c=>Number(c.output.match(/waited (\d+)/)[1]);assert.ok(wait(cases.find(c=>c.name==='pi-mutex'))<wait(cases.find(c=>c.name==='pi-binary')));
build('nonowner',extract(2,'c','/* nonowner.c'));execute('nonowner',70,['A took the mutex','B gives it','ASSERT']);
build('qcost',extract(3,'c','/* qcost.c'));execute('qcost',0,['item   4 B','item 256 B']);
build('mismatch',extract(3,'c','/* mismatch.c'));execute('mismatch',0,['out = 11111111 0 0']);
const headers='#include "FreeRTOS.h"\n#include "task.h"\n#include "queue.h"\n#include "semphr.h"\n#include "stream_buffer.h"\nextern void pr(const char*,...);extern void hosted_exit(int);\n';
const taskMain=body=>headers+'static void check(void *arg){(void)arg;'+body+'}\nint main(void){if(xTaskCreate(check,"check",512,0,3,0)!=pdPASS)hosted_exit(2);vTaskStartScheduler();return 3;}\n';
build('count-limit',taskMain('SemaphoreHandle_t s=xSemaphoreCreateCounting(2,0);configASSERT(s);configASSERT(xSemaphoreTake(s,0)==pdFALSE);BaseType_t a=xSemaphoreGive(s),b=xSemaphoreGive(s),c=xSemaphoreGive(s);configASSERT(a==pdTRUE&&b==pdTRUE&&c==pdFALSE);configASSERT(uxSemaphoreGetCount(s)==2);pr("COUNT_LIMIT_PASS\\n");hosted_exit(0);'));
execute('count-limit',0,['COUNT_LIMIT_PASS']);
build('notify-clear',taskMain('TaskHandle_t self=xTaskGetCurrentTaskHandle();for(unsigned i=0;i<3;i++)xTaskNotifyGive(self);configASSERT(ulTaskNotifyTake(pdTRUE,0)==3);configASSERT(ulTaskNotifyTake(pdTRUE,0)==0);pr("NOTIFY_BATCH_PASS\\n");hosted_exit(0);'));
execute('notify-clear',0,['NOTIFY_BATCH_PASS']);
build('notify-wrap',taskMain('TaskHandle_t self=xTaskGetCurrentTaskHandle();xTaskNotify(self,UINT32_MAX,eSetValueWithOverwrite);xTaskNotifyGive(self);configASSERT(ulTaskNotifyTake(pdFALSE,0)==0);pr("NOTIFY_WRAP_PASS\\n");hosted_exit(0);'));
execute('notify-wrap',0,['NOTIFY_WRAP_PASS']);
build('recursive',taskMain('SemaphoreHandle_t m=xSemaphoreCreateRecursiveMutex();configASSERT(m);BaseType_t a=xSemaphoreTakeRecursive(m,0),b=xSemaphoreTakeRecursive(m,0);configASSERT(a==pdTRUE&&b==pdTRUE);BaseType_t c=xSemaphoreGiveRecursive(m);configASSERT(c==pdTRUE&&xSemaphoreGetMutexHolder(m)==xTaskGetCurrentTaskHandle());c=xSemaphoreGiveRecursive(m);configASSERT(c==pdTRUE&&xSemaphoreGetMutexHolder(m)==NULL);pr("RECURSIVE_PASS\\n");hosted_exit(0);'));
execute('recursive',0,['RECURSIVE_PASS']);
// Exact by-pointer pool functions; hardware operations are application stubs.
const pool=extract(3,'c','typedef struct { uint8_t data[1024]');
const poolStubs='void record_pool_empty(void){}void record_queue_full(void){}int radio_read(uint8_t*p,size_t capacity,size_t*len){(void)p;(void)capacity;*len=0;return 0;}void parse(void*p){(void)p;}\n';
const poolCheck='configASSERT(init_pool()==pdPASS);pkt_t *held[8];for(unsigned i=0;i<8;i++){held[i]=pkt_alloc(0);configASSERT(held[i]);for(unsigned j=0;j<i;j++)configASSERT(held[j]!=held[i]);}configASSERT(pkt_alloc(0)==NULL);for(unsigned i=0;i<8;i++)pkt_free(held[i]);configASSERT(uxQueueMessagesWaiting(free_q)==8);pr("POOL_EXHAUST_RETURN_PASS\\n");hosted_exit(0);';
write('pool.c',headers+poolStubs+pool+taskMain(poolCheck).slice(headers.length));
run([cc,...flags,'-T','link.ld','startup.c','io.c','pool.c',...kernelFiles,'-lgcc','-o','pool.elf']);execute('pool',0,['POOL_EXHAUST_RETURN_PASS']);
build('overwrite',taskMain('QueueHandle_t q=xQueueCreate(1,sizeof(unsigned));unsigned a=1,b=2,out=0;BaseType_t x=xQueueSend(q,&a,0);configASSERT(x==pdPASS);x=xQueueSend(q,&b,0);configASSERT(x==errQUEUE_FULL);x=xQueueOverwrite(q,&b);configASSERT(x==pdPASS);x=xQueueReceive(q,&out,0);configASSERT(x==pdPASS&&out==2);pr("OVERWRITE_PASS\\n");hosted_exit(0);'));
execute('overwrite',0,['OVERWRITE_PASS']);
build('queue-set',taskMain('QueueHandle_t a=xQueueCreate(2,sizeof(unsigned)),b=xQueueCreate(1,sizeof(unsigned));QueueSetHandle_t s=xQueueCreateSet(3);BaseType_t ok=xQueueAddToSet(a,s);configASSERT(ok==pdPASS);ok=xQueueAddToSet(b,s);configASSERT(ok==pdPASS);unsigned v=7;ok=xQueueSend(b,&v,0);configASSERT(ok==pdPASS);QueueSetMemberHandle_t active=xQueueSelectFromSet(s,0);configASSERT(active==b);v=0;ok=xQueueReceive(active,&v,0);configASSERT(ok==pdPASS&&v==7);configASSERT(xQueueSelectFromSet(s,0)==NULL);pr("QUEUE_SET_PASS\\n");hosted_exit(0);'));
execute('queue-set',0,['QUEUE_SET_PASS']);
build('stream-short',taskMain('StreamBufferHandle_t s=xStreamBufferCreate(4,1);configASSERT(s);size_t n=xStreamBufferSend(s,"hello!",6,0);configASSERT(n==4);char out[8]={0};n=xStreamBufferReceive(s,out,sizeof(out),0);configASSERT(n==4&&out[0]==\'h\'&&out[3]==\'l\');pr("STREAM_SHORT_WRITE_PASS\\n");hosted_exit(0);'));
execute('stream-short',0,['STREAM_SHORT_WRITE_PASS']);
const resource=extract(1,'c','#define DMA_CHANNELS').split('/* in main()')[0];
const resourceCheck='dma_slots=xSemaphoreCreateCounting(4,4);configASSERT(dma_slots);int slots[4];for(unsigned i=0;i<4;i++){BaseType_t ok=xSemaphoreTake(dma_slots,0);configASSERT(ok==pdTRUE);slots[i]=alloc_dma_channel();configASSERT(slots[i]>=0);for(unsigned j=0;j<i;j++)configASSERT(slots[i]!=slots[j]);}configASSERT(dma_busy==15);configASSERT(xSemaphoreTake(dma_slots,0)==pdFALSE);for(unsigned i=0;i<4;i++){free_dma_channel(slots[i]);BaseType_t ok=xSemaphoreGive(dma_slots);configASSERT(ok==pdTRUE);}configASSERT(dma_busy==0&&uxSemaphoreGetCount(dma_slots)==4);pr("RESOURCE_IDENTITY_PASS\\n");hosted_exit(0);';
build('resource',headers+'void start_transfer(int n){(void)n;}void wait_complete(int n){(void)n;}\n'+resource+taskMain(resourceCheck).slice(headers.length));execute('resource',0,['RESOURCE_IDENTITY_PASS']);
// Shrink the data queue to one slot so the exact sender exercises send failure.
const failPoolPrototypes='void record_pool_empty(void);void record_queue_full(void);int radio_read(uint8_t*,size_t,size_t*);void parse(void*);\n';
const failPoolHandlers='void record_pool_empty(void){hosted_exit(9);}void parse(void*p){(void)p;}int radio_read(uint8_t*p,size_t capacity,size_t*len){(void)capacity;p[0]=1;*len=1;return 1;}void record_queue_full(void){configASSERT(uxQueueMessagesWaiting(free_q)==7);pr("send failed: free=%u queued=%u\\n",(unsigned)uxQueueMessagesWaiting(free_q),(unsigned)uxQueueMessagesWaiting(pkt_q));pkt_t *p=NULL;BaseType_t ok=xQueueReceive(pkt_q,&p,0);configASSERT(ok==pdPASS);pkt_free(p);configASSERT(uxQueueMessagesWaiting(free_q)==8);pr("after drain: free=%u queued=%u\\n",(unsigned)uxQueueMessagesWaiting(free_q),(unsigned)uxQueueMessagesWaiting(pkt_q));pr("SEND_FAILURE_OWNERSHIP_PASS\\n");hosted_exit(0);}\n';
build('pool-send-fail',headers+failPoolPrototypes+pool+failPoolHandlers+'int main(void){BaseType_t ok=init_pool();configASSERT(ok==pdPASS);vQueueDelete(pkt_q);pkt_q=xQueueCreate(1,sizeof(pkt_t*));configASSERT(pkt_q);if(xTaskCreate(task_rx,"rx",512,0,3,0)!=pdPASS)hosted_exit(2);vTaskStartScheduler();return 3;}');execute('pool-send-fail',0,['SEND_FAILURE_OWNERSHIP_PASS']);
// Compile C++ guard against real headers; link with C kernel/platform objects.
const guard=extract(2,'cpp','class mutex_guard');
write('guard.cpp','extern "C" {\n'+headers+'}\n'+'#include <type_traits>\nSemaphoreHandle_t spi_mutex;static uint8_t buf[1];static unsigned len=1;void log_err(const char*){}void spi_write(const uint8_t*,unsigned){}\n'+guard+'\nstatic_assert(!std::is_copy_constructible<mutex_guard>::value,"guard must not copy");\nextern "C" void guard_test(void){SemaphoreHandle_t m=xSemaphoreCreateMutex();configASSERT(m);{mutex_guard first(m,0);configASSERT(first.owns_lock());{mutex_guard failed(m,0);configASSERT(!failed.owns_lock());}configASSERT(xSemaphoreGetMutexHolder(m)==xTaskGetCurrentTaskHandle());}BaseType_t ok=xSemaphoreTake(m,0);configASSERT(ok==pdTRUE);ok=xSemaphoreGive(m);configASSERT(ok==pdTRUE);}\n');
run(['arm-none-eabi-g++',...flags.filter(x=>x!=='-std=c11'),'-fno-exceptions','-fno-rtti','-c','guard.cpp','-o','guard.o']);
build('guard-main',taskMain('guard_test();pr("GUARD_OWNERSHIP_PASS\\n");hosted_exit(0);').replace('static void check','void guard_test(void);\nstatic void check'),['guard.o']);execute('guard-main',0,['GUARD_OWNERSHIP_PASS']);
const orderTypes='typedef struct{unsigned lock_id;SemaphoreHandle_t mtx;}account_t;static unsigned transferred;void log_err(const char*s){(void)s;hosted_exit(9);}void transfer_locked(account_t*a,account_t*b,unsigned n){configASSERT(xSemaphoreGetMutexHolder(a->mtx)==xTaskGetCurrentTaskHandle());configASSERT(xSemaphoreGetMutexHolder(b->mtx)==xTaskGetCurrentTaskHandle());transferred+=n;}\n';
const orderCheck='account_t a={2,xSemaphoreCreateMutex()},b={1,xSemaphoreCreateMutex()};configASSERT(a.mtx&&b.mtx);transfer(&a,&b,7);transfer(&b,&a,3);transfer(&a,&a,1);configASSERT(transferred==10);configASSERT(xSemaphoreGetMutexHolder(a.mtx)==NULL&&xSemaphoreGetMutexHolder(b.mtx)==NULL);pr("LOCK_ORDER_ID_PASS\\n");hosted_exit(0);';
build('lock-order',headers+orderTypes+extract(2,'c','void transfer(account_t')+taskMain(orderCheck).slice(headers.length));execute('lock-order',0,['LOCK_ORDER_ID_PASS']);
build('counter-boundary',extract(1,'c','/* counter_boundary.c'));execute('counter-boundary',0,['counting max=2: give=1,1,0 count=2','notify max+1: take=0']);
const spiHook='static unsigned spi_calls;static int driver_fail;int spi_xfer(const uint8_t*tx,uint8_t*rx,size_t n){(void)tx;(void)rx;(void)n;spi_calls++;return !driver_fail;}\n';
const spiCase='static SemaphoreHandle_t ready,release_owner;static TaskHandle_t owner_handle;\nstatic void owner(void*arg){(void)arg;BaseType_t ok=xSemaphoreTake(spi_mutex,portMAX_DELAY);configASSERT(ok==pdTRUE);ok=xSemaphoreGive(ready);configASSERT(ok==pdTRUE);ok=xSemaphoreTake(release_owner,portMAX_DELAY);configASSERT(ok==pdTRUE);ok=xSemaphoreGive(spi_mutex);configASSERT(ok==pdTRUE);vTaskDelete(NULL);}\nstatic void caller(void*arg){(void)arg;BaseType_t ok=xSemaphoreTake(ready,portMAX_DELAY);configASSERT(ok==pdTRUE);uint8_t byte=0;spi_result_t result=spi_xfer_safe(&byte,&byte,1);configASSERT(result==SPI_LOCK_TIMEOUT&&spi_calls==0&&xSemaphoreGetMutexHolder(spi_mutex)==owner_handle);pr("SPI_LOCK_TIMEOUT: calls=0 owner_kept=1\\n");ok=xSemaphoreGive(release_owner);configASSERT(ok==pdTRUE);result=spi_xfer_safe(&byte,&byte,1);configASSERT(result==SPI_OK&&spi_calls==1);pr("SPI_OK: calls=1\\n");driver_fail=1;result=spi_xfer_safe(&byte,&byte,1);configASSERT(result==SPI_IO_ERROR&&spi_calls==2&&xSemaphoreGetMutexHolder(spi_mutex)==NULL);pr("SPI_IO_ERROR: calls=2 released=1\\n");hosted_exit(0);}\nint main(void){spi_mutex=xSemaphoreCreateMutex();ready=xSemaphoreCreateBinary();release_owner=xSemaphoreCreateBinary();configASSERT(spi_mutex&&ready&&release_owner);if(xTaskCreate(owner,"owner",256,NULL,3,&owner_handle)!=pdPASS)hosted_exit(2);if(xTaskCreate(caller,"caller",512,NULL,2,NULL)!=pdPASS)hosted_exit(2);vTaskStartScheduler();return 3;}\n';
build('spi-contract',headers+spiHook+extract(2,'c','spi_result_t spi_xfer_safe')+spiCase);execute('spi-contract',0,['SPI_LOCK_TIMEOUT: calls=0 owner_kept=1','SPI_OK: calls=1','SPI_IO_ERROR: calls=2 released=1']);
for(const name of ['pi-mutex','pi-binary','qcost']){
  const body=sources[name==='qcost'?2:1].text;
  const output=cases.find(c=>c.name===name).output.split('qemu-system-arm:')[0].trim();
  for(const line of output.split('\n'))assert.ok(body.includes(line),'Article measurement differs: '+line);
}
const report={status:'PASS',work,sourceVersion:'FreeRTOS-Kernel V11.2.0',compiler:commands[0].output.split('\n')[0],commandCount:commands.length,qemuRuns:cases.length,cases,chapters:sources.map(s=>({file:s.file,sha256:createHash('sha256').update(s.text).digest('hex')})),kernelFiles:kernelFiles.map(file=>({file,sha256:createHash('sha256').update(readFileSync(file)).digest('hex')})),limits:['ARM_CM3 single-core QEMU behavior; no physical timing or STM32 ADC/EXTI execution','Byte-wise memcpy and generated UART affect virtual tick cost','Application pool contract requires valid pointers and exactly one return; not a general allocator']};write('report.json',JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report,null,2));
