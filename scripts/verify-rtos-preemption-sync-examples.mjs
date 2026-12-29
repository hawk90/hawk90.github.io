import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,readFileSync,writeFileSync,existsSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const kernel=process.env.FREERTOS_KERNEL_DIR??'/private/tmp/FreeRTOS-Kernel-11.2.0';
const llvm=process.env.RTOS_LLVM_BIN??'/opt/homebrew/opt/llvm/bin';
assert.ok(existsSync(join(kernel,'include/task.h')));assert.match(readFileSync(join(kernel,'include/task.h'),'utf8'),/tskKERNEL_VERSION_NUMBER\s+"V11\.2\.0"/);
const work=mkdtempSync(join(tmpdir(),'rtos-preemption-sync-'));
for(const name of ['part1-04-preemption.md','part1-05-interrupts-rtos.md','part1-06-sync-basics.md']){
 const source=readFileSync('src/content/blog/embedded/rtos/practical-internals/'+name,'utf8');
 for(const [,file,body]of source.matchAll(/^```[\w+]+ title="([^"]+)"\n([\s\S]*?)^```/gm))writeFileSync(join(work,file),body);
}
writeFileSync(join(work,'FreeRTOSConfig.h'),`#ifndef FREERTOS_CONFIG_H
#define FREERTOS_CONFIG_H
#define configUSE_PREEMPTION 1
#define configUSE_IDLE_HOOK 0
#define configUSE_TICK_HOOK 0
#define configCPU_CLOCK_HZ 16000000UL
#define configTICK_RATE_HZ 1000
#define configMAX_PRIORITIES 8
#define configMINIMAL_STACK_SIZE 128
#define configTOTAL_HEAP_SIZE 4096
#define configMAX_TASK_NAME_LEN 16
#define configTICK_TYPE_WIDTH_IN_BITS TICK_TYPE_WIDTH_32_BITS
#define configSUPPORT_STATIC_ALLOCATION 1
#define configSUPPORT_DYNAMIC_ALLOCATION 1
#define configUSE_TIMERS 0
#define configMAX_SYSCALL_INTERRUPT_PRIORITY 0x50
#define configKERNEL_INTERRUPT_PRIORITY 0xf0
#define configASSERT(x) do { if(!(x)) __builtin_trap(); } while(0)
#define INCLUDE_vTaskSuspend 1
#endif
`);
function run(cmd,args){const r=spawnSync(cmd,args,{cwd:work,encoding:'utf8',timeout:20000});const out=(r.stdout??'')+(r.stderr??'');console.log(`$ ${cmd} ${args.join(' ')}\n${out}status=${r.status}`);if(r.error)throw r.error;assert.equal(r.status,0);return out;}
console.log('Workspace: '+work);run(join(llvm,'clang'),['--version']);
run(join(llvm,'clang'),['-std=c11','-Wall','-Wextra','-Werror','-pthread','-fsanitize=undefined','-fno-sanitize-recover=all','publication.c','-o','publication']);assert.match(run(join(work,'publication'),[]),/PASS one-shot/);
const flags=['--target=arm-none-eabi','-mcpu=cortex-m4','-mthumb','-O2','-std=c11','-ffreestanding','-Wall','-Wextra','-Werror','-I'+work,'-I'+join(kernel,'include'),'-I'+join(kernel,'portable/GCC/ARM_CM4F')];
run(join(llvm,'clang'),[...flags,'-c','uart-handoff.c','-o','uart-handoff.o']);const undefineds=run(join(llvm,'llvm-nm'),['-u','uart-handoff.o']);assert.match(undefineds,/xQueueGenericSendFromISR/);assert.match(undefineds,/xQueueReceive/);assert.match(undefineds,/record_rx_drop_from_isr/);
// Part 1-04: build the six configurations printed in the post and check what it claims about them.
const lab=mkdtempSync(join(tmpdir(),'rtos-preemption-lab-'));
const post=(name)=>readFileSync('src/content/blog/embedded/rtos/practical-internals/'+name,'utf8');
const block=(name,title)=>post(name).match(new RegExp('^```\\w+ title="'+title+'"\\n([\\s\\S]*?)^```','m'))[1];
const labConfig=block('part3-07-queue-impl.md','FreeRTOSConfig\\.h').replace(/(#define configUSE_PREEMPTION\s+)1/,'$1PREEMPT').replace(/(#define configUSE_TICK_HOOK\s+)0/,'$11')+'#define INCLUDE_xTaskDelayUntil 1\n';
assert.match(labConfig,/PREEMPTION\s+PREEMPT\n/);assert.match(labConfig,/TICK_HOOK\s+1\n/);
writeFileSync(join(lab,'FreeRTOSConfig.h'),labConfig);
for(const [name,file] of [['part1-06-sync-basics.md','build.sh'],['part1-04-preemption.md','gains.c'],['part1-04-preemption.md','run.sh']])writeFileSync(join(lab,file),block(name,file.replace('.','\\.')));
symlinkSync(kernel,join(lab,'k'));
const lab6=spawnSync('sh',['run.sh'],{cwd:lab,encoding:'utf8',timeout:240000});console.log(lab6.stdout+lab6.stderr);assert.equal(lab6.status,0);
const rows=[...lab6.stdout.matchAll(/^([A-F]) .*late\s+(\d+)\s+worst\s+\d+ ticks\s+mixed\s+(\d+)$/gm)].map(m=>({id:m[1],late:+m[2],mixed:+m[3]}));
assert.equal(rows.map(r=>r.id).join(''),'ABCDEF');
for(const {id,late,mixed} of rows){if('BDF'.includes(id))assert.equal(mixed,0,id);else assert.ok(mixed>400,id);if(id==='B')assert.ok(late>500);}
// Part 1-05: the queue length formula, run with the program and script printed in the post.
const rx=mkdtempSync(join(tmpdir(),'rtos-rx-length-'));
writeFileSync(join(rx,'FreeRTOSConfig.h'),block('part3-07-queue-impl.md','FreeRTOSConfig\\.h').replace(/(#define configUSE_TICK_HOOK\s+)0/,'$11'));
for(const [name,file] of [['part1-06-sync-basics.md','build.sh'],['part1-05-interrupts-rtos.md','rx-length.c'],['part1-05-interrupts-rtos.md','run.sh']])writeFileSync(join(rx,file),block(name,file.replace('.','\\.')));
symlinkSync(kernel,join(rx,'k'));
const lengths=spawnSync('sh',['run.sh'],{cwd:rx,encoding:'utf8',timeout:120000});console.log(lengths.stdout+lengths.stderr);assert.equal(lengths.status,0);
const lost=[...lengths.stdout.matchAll(/^length\s+(\d+)\s+busy\s+(\d+)\s+work (\d)\s+got\s+(\d+)\s+dropped\s+(\d+)/gm)].map(m=>m.slice(1).map(Number));
assert.equal(lost.length,8);
for(const [length,busy,work,got,dropped] of lost){assert.equal(got+dropped,64);const expected=Math.max(0,(busy?busy+1:work===2?32:1)-length);assert.ok(Math.abs(dropped-expected)<=2,`length ${length}: dropped ${dropped}, expected ${expected}`);}
// Part 3-09: the pair of log functions, driven by tasks and the tick interrupt together.
for(const file of ['log-api.c','log-test.c'])writeFileSync(join(rx,file),block('part3-09-isr-safe-api.md',file.replace('.','\\.')));
for(const [flag,second] of [[[],1],[['-DRESET_WOKEN'],0]]){
 let r=spawnSync('sh',['build.sh',...flag,'log-test.c','-o','log-test'],{cwd:rx,encoding:'utf8',timeout:120000});assert.equal(r.status,0,r.stderr);
 r=spawnSync('./log-test',[],{cwd:rx,encoding:'utf8',timeout:60000});console.log(r.stdout+r.stderr);assert.equal(r.status,0);
 assert.match(r.stdout,new RegExp(`log_put_from_isr = 1, after stat_put_from_isr = ${second}\\nmade == received \\+ dropped, dropped > 0`));
}
// Part 4-05: double return, stale return and the leak report of the buffer pool.
for(const file of ['pool.c','pool-test.c'])writeFileSync(join(rx,file),block('part4-05-memory-pool.md',file.replace('.','\\.')));
for(const leak of [0,1]){
 let r=spawnSync('sh',['build.sh',`-DLEAK=${leak}`,'pool-test.c','-o','pool-test'],{cwd:rx,encoding:'utf8',timeout:120000});assert.equal(r.status,0,r.stderr);
 r=spawnSync('./pool-test',[],{cwd:rx,encoding:'utf8',timeout:60000});console.log(r.stdout+r.stderr);assert.equal(r.status,0);
 assert.match(r.stdout,/length 8, 0 other out: second return accepted, then 5 gets, 1 shared\nlength 4, 0 other out: second return refused , then 4 gets, 0 shared\nlength 4, 1 other out: second return accepted, then 4 gets, 1 shared\n/);
 assert.match(r.stdout,/checked: return 1, again 0, a\+1 0, NULL 0\nchecked: late writes seen 1, ninth get NULL\nchecked: stale return while someone else holds it: 1\n/);
 assert.match(r.stdout,leak?/free now 0, lowest 0\n(  block \d: parser, for \d+ ticks\n){8}/:/dropped 0 of 300, free now 8/);
}
console.log('PASS: one-shot C11 release/acquire publication; UART queue API compiles for ARM_CM4F; six preemption configurations behave as Part 1-04 says on the POSIX port. The queue length formula of Part 1-05 holds. Part 3-09 keeps woken and loses no record. Part 4-05 shows the double return and names the leaking stage. Hardware IRQ/PendSV/DMA/timing NOT RUN.');
