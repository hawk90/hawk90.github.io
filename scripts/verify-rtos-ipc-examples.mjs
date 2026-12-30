import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,readFileSync,writeFileSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const kernel=process.env.FREERTOS_KERNEL_DIR??'/private/tmp/FreeRTOS-Kernel-11.2.0';
const cc=process.env.RTOS_CC??'/opt/homebrew/opt/llvm/bin/clang';
assert.ok(existsSync(join(kernel,'include/task.h')),'Set FREERTOS_KERNEL_DIR to official V11.2.0 source');
assert.match(readFileSync(join(kernel,'include/task.h'),'utf8'),/tskKERNEL_VERSION_NUMBER\s+"V11\.2\.0"/);
const work=mkdtempSync(join(tmpdir(),'rtos-ipc-'));
for(const name of ['part1-07-semaphore.md','part1-09-queues.md']){
 const source=readFileSync('src/content/blog/embedded/rtos/practical-internals/'+name,'utf8');
 for(const [,file,body]of source.matchAll(/^```[\w+]+ title="([^"]+)"\n([\s\S]*?)^```/gm))writeFileSync(join(work,file),body);
}
// Queue API boundaries. Not printed in 1-09; kept here so the copy/FIFO/full/empty contract stays covered.
writeFileSync(join(work,'queue-check.c'),`#include <assert.h>
#include "FreeRTOS.h"
#include "queue.h"
void check_queue(void) {
    QueueHandle_t q = xQueueCreate(2, sizeof(int));
    assert(q);
    int value = 42, out = 0;
    assert(xQueueSend(q, &value, 0) == pdPASS);
    value = 99;
    assert(xQueueReceive(q, &out, 0) == pdPASS && out == 42);
    assert(xQueueReceive(q, &out, 0) == errQUEUE_EMPTY);
    for (int round = 0; round < 3; ++round) {
        int a = round * 2, b = a + 1;
        assert(xQueueSend(q, &a, 0) == pdPASS);
        assert(xQueueSend(q, &b, 0) == pdPASS);
        assert(xQueueSend(q, &value, 0) == errQUEUE_FULL);
        assert(xQueueReceive(q, &out, 0) == pdPASS && out == a);
        assert(xQueueReceive(q, &out, 0) == pdPASS && out == b);
    }
    vQueueDelete(q);
}
`);
writeFileSync(join(work,'FreeRTOSConfig.h'),`#ifndef FREERTOS_CONFIG_H
#define FREERTOS_CONFIG_H
#include <stdlib.h>
#define configUSE_PREEMPTION 1
#define configUSE_TIME_SLICING 1
#define configUSE_IDLE_HOOK 0
#define configUSE_TICK_HOOK 0
#define configCPU_CLOCK_HZ 100000000UL
#define configTICK_RATE_HZ 1000
#define configMAX_PRIORITIES 8
#define configMINIMAL_STACK_SIZE 1024
#define configTOTAL_HEAP_SIZE (128*1024)
#define configMAX_TASK_NAME_LEN 16
#define configTICK_TYPE_WIDTH_IN_BITS TICK_TYPE_WIDTH_64_BITS
#define configSUPPORT_STATIC_ALLOCATION 0
#define configSUPPORT_DYNAMIC_ALLOCATION 1
#define configUSE_TIMERS 0
#define configUSE_MUTEXES 1
#define configUSE_RECURSIVE_MUTEXES 1
#define configUSE_COUNTING_SEMAPHORES 1
#define configASSERT(x) do { if(!(x)) abort(); } while(0)
#define INCLUDE_vTaskDelay 1
#define INCLUDE_xTaskDelayUntil 1
#define INCLUDE_vTaskDelete 1
#define INCLUDE_vTaskSuspend 1
#define INCLUDE_uxTaskPriorityGet 1
#define INCLUDE_vTaskEndScheduler 1
#endif
`);
writeFileSync(join(work,'controller.c'),`#include <assert.h>
#include <stdio.h>
#include "FreeRTOS.h"
#include "task.h"
void check_semaphore(void);
void check_queue(void);
static int passed;
static void controller(void *arg) {
    (void)arg;
    check_semaphore();
    check_queue();
    vTaskDelay(2); /* observe the POSIX tick thread before scheduler shutdown */
    passed = 1;
    vTaskEndScheduler();
}
int main(void) {
    assert(xTaskCreate(controller,"control",2048,NULL,3,NULL)==pdPASS);
    vTaskStartScheduler();
    assert(passed);
    puts("PASS actual FreeRTOS V11.2.0 POSIX: binary/counting full-empty, queue copy/FIFO/wraparound");
    return 0;
}
`);
function run(cmd,args,timeout=30000){const r=spawnSync(cmd,args,{cwd:work,encoding:'utf8',timeout});const out=(r.stdout??'')+(r.stderr??'');console.log(`$ ${cmd} ${args.join(' ')}\n${out}status=${r.status} signal=${r.signal}`);if(r.error)throw r.error;assert.equal(r.status,0);return out;}
console.log('Workspace: '+work);run(cc,['--version']);
const port=join(kernel,'portable/ThirdParty/GCC/Posix');
run(cc,['-std=c11','-D_DARWIN_C_SOURCE','-Wall','-Wextra','-I'+work,'-I'+join(kernel,'include'),'-I'+port,'controller.c','semaphore-check.c','queue-check.c',...['tasks.c','queue.c','list.c','portable/MemMang/heap_3.c'].map(p=>join(kernel,p)),join(port,'port.c'),join(port,'utils/wait_for_event.c'),'-pthread','-o','ipc-check']);
assert.match(run(join(work,'ipc-check'),[],10000),/PASS actual FreeRTOS/);
// 1-09's own program: the sequence numbers printed in the post.
const kernelFiles=[...['tasks.c','queue.c','list.c','portable/MemMang/heap_3.c'].map(p=>join(kernel,p)),join(port,'port.c'),join(port,'utils/wait_for_event.c')];
run(cc,['-std=c11','-D_DARWIN_C_SOURCE','-Wall','-I'+work,'-I'+join(kernel,'include'),'-I'+port,'queue-loss.c',...kernelFiles,'-pthread','-o','queue-loss']);
for(const [how,numbers]of Object.entries({flag:'1 4 8 11 12',latest:'1 4 8 11 12',pointer:'1 4 8 11 12 12 12 12',drop:'1 2 3 4 5 6 9 12',oldest:'1 2 5 8 9 10 11 12',wait:'1 2 3 4 5 6 7 8 9 10 11 12'}))
 assert.equal(run(join(work,'queue-loss'),[how],10000).split('\n')[0].slice(8).trim(),numbers);
console.log('PASS 1-09 queue-loss sequence numbers');
console.log('PASS host kernel API boundaries. Actual UART IRQ, MCU timing/WCET, multi-task PI chain/timeout, DMA and Linux cyclictest NOT RUN.');
