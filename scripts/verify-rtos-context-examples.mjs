import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const kernel=process.env.FREERTOS_KERNEL_DIR??'/private/tmp/FreeRTOS-Kernel-11.2.0';
const llvm=process.env.RTOS_LLVM_BIN??'/opt/homebrew/opt/llvm/bin';
assert.match(readFileSync(join(kernel,'include/task.h'),'utf8'),/tskKERNEL_VERSION_NUMBER\s+"V11\.2\.0"/);
const work=mkdtempSync(join(tmpdir(),'rtos-context-'));
for(const name of ['part2-04-context-switch.md','part2-05-cortex-m-context.md','part2-06-cortex-a-context.md','part2-07-riscv-context.md']){
 const src=readFileSync('src/content/blog/embedded/rtos/practical-internals/'+name,'utf8');
 for(const [,file,body] of src.matchAll(/^```[\w+]+ title="([^"]+)"\n([\s\S]*?)^```/gm))writeFileSync(join(work,file),body);
}
function run(cmd,args,expected=0){const r=spawnSync(cmd,args,{cwd:work,encoding:'utf8',timeout:30000});const out=(r.stdout??'')+(r.stderr??'');console.log(`$ ${cmd} ${args.join(' ')}\n${out}status=${r.status}`);if(r.error)throw r.error;if(expected===0)assert.equal(r.status,0);else assert.notEqual(r.status,0);return out;}
console.log('Workspace: '+work);const cc=join(llvm,'clang');run(cc,['--version']);
const arm=['--target=arm-none-eabi','-mcpu=cortex-m4','-mthumb','-mfpu=fpv4-sp-d16','-mfloat-abi=softfp'];
run(cc,[...arm,'-std=c11','-ffreestanding','-Werror','-c','priority-encoding.c','-o','priority.o']);
run(cc,['--target=riscv32-unknown-elf','-march=rv32i_zicsr','-mabi=ilp32','-c','rv32-trap.S','-o','rv32.o']);
run(cc,['--target=riscv32-unknown-elf','-march=rv32i_zicsr','-mabi=ilp32','-c','trap-body.S','-o','trap-body.o']);
const rv=readFileSync(join(work,'rv32-trap.S'),'utf8');
function modelRv(source){
 for(let sample=0;sample<64;sample++){
  const regs=Array.from({length:32},(_,i)=>sample*1009+i*71);regs[0]=0;regs[2]=0x8000;const initial=[...regs];
  const csr={mepc:0x1000+sample*4,mstatus:0x1880},expected={...csr},mem=new Map();let base,frame;
  function reg(s){return s==='sp'?2:+s.slice(1);}
  for(const raw of source.split('\n')){const line=raw.trim();let m;
   if((m=/^addi (sp|x\d+), (sp|x\d+), (-?\d+)$/.exec(line))){const d=reg(m[1]);regs[d]=regs[reg(m[2])]+ +m[3];if(d===2&&+m[3]<0){base=regs[2];frame=-m[3];assert.equal(frame%16,0);}}
   else if((m=/^(sw|lw) (sp|x\d+), (\d+)\(sp\)$/.exec(line))){const addr=regs[2]+ +m[3];assert.ok(addr>=base&&addr+4<=base+frame,'frame bounds '+line);if(m[1]==='sw')mem.set(addr,regs[reg(m[2])]);else {assert.ok(mem.has(addr),'initialized slot '+line);regs[reg(m[2])]=mem.get(addr);}}
   else if((m=/^csrr (x\d+), (mepc|mstatus)$/.exec(line)))regs[reg(m[1])]=csr[m[2]];
   else if((m=/^csrw (mepc|mstatus), (x\d+)$/.exec(line)))csr[m[1]]=regs[reg(m[2])];
   else if(line==='call trap_body'){assert.equal(regs[2]%16,0);for(const r of [1,5,6,7,10,11,12,13,14,15,16,17,28,29,30,31])regs[r]=0xdead000+r;csr.mepc=0xbad;}
   else if(line==='mret'){assert.deepEqual(regs,initial);assert.deepEqual(csr,expected);assert.equal(csr.mstatus&8,0);}
   else if(line&&!line.startsWith('.')&&!line.endsWith(':'))throw Error('Unmodeled RV: '+line);
  }
 }
}
modelRv(rv);assert.throws(()=>modelRv(rv.replace('addi sp, sp, -144','addi sp, sp, -128').replace('addi x5, sp, 144','addi x5, sp, 128')),/frame bounds/);
console.log('PASS RV32 source-fence model: 64 distinct register/CSR samples, call clobber, SP restored last; old 128-byte allocation is rejected. Model only: no real trap/mret execution.');
// 2-07: which causes may move the saved mepc.
function modelBody(source,mcause){
 const lines=source.split('\n').map(l=>l.replace(/#.*/,'').trim()).filter(Boolean),regs={a0:0,t0:0};let slot=0x1000,ended;
 const local=t=>{const i=lines.findIndex((l,n)=>n>pc&&l.startsWith(t[0]+':'));assert.ok(i>=0,'label '+t);return i-1;};
 let pc=lines.indexOf('trap_body:')+1;assert.ok(pc>0);
 for(;!ended;pc++){assert.ok(pc<lines.length,'fell off trap_body');const line=lines[pc].replace(/^\d:\s*/,'').replace(/\s+/g,' ');let m;
  if(line==='csrr a0, mcause')regs.a0=mcause|0;
  else if((m=/^bltz (a0|t0), (\df)$/.exec(line))){if(regs[m[1]]<0)pc=local(m[2]);}
  else if((m=/^bne (a0|t0), (a0|t0), (\df)$/.exec(line))){if(regs[m[1]]!==regs[m[2]])pc=local(m[3]);}
  else if((m=/^li (a0|t0), (\d+)$/.exec(line)))regs[m[1]]=+m[2];
  else if((m=/^addi (a0|t0), (a0|t0), (\d+)$/.exec(line)))regs[m[1]]=regs[m[2]]+ +m[3];
  else if((m=/^lw (a0|t0), 124\(sp\)$/.exec(line)))regs[m[1]]=slot;
  else if((m=/^sw (a0|t0), 124\(sp\)$/.exec(line)))slot=regs[m[1]];
  else if((m=/^tail (\w+)$/.exec(line)))ended=m[1];
  else if(line==='ret')ended='ret';
  else throw Error('Unmodeled trap_body: '+line);
 }
 return {ended,moved:slot-0x1000};
}
function checkBody(source){
 assert.deepEqual(modelBody(source,0x80000007),{ended:'handle_interrupt',moved:0},'interrupt keeps mepc');
 assert.deepEqual(modelBody(source,11),{ended:'ret',moved:4},'ecall adds 4');
 assert.deepEqual(modelBody(source,2),{ended:'trap_fatal',moved:0},'illegal instruction is fatal');
}
const body=readFileSync(join(work,'trap-body.S'),'utf8');checkBody(body);
const noBranch=body.replace(/^.*bltz a0, 2f.*\n/m,'');assert.notEqual(noBranch,body);assert.throws(()=>checkBody(noBranch),/interrupt keeps mepc/);
console.log('PASS trap_body model: machine timer interrupt keeps mepc, M-mode ecall adds 4, illegal instruction goes to trap_fatal; removing bltz is rejected.');
run(cc,['--target=arm-none-eabi','-mcpu=cortex-a9','-mfpu=neon','-mfloat-abi=softfp','-marm','-c',join(kernel,'portable/GCC/ARM_CA9/portASM.S'),'-o','ca9.o']);
const ca9=run(join(llvm,'llvm-objdump'),['-d','ca9.o']);assert.match(ca9,/srsdb/);assert.match(ca9,/rfeia/);assert.match(ca9,/FreeRTOS_SWI_Handler/);
// 2-06: integer-only mix.c uses NEON registers at -O2 but not at -O1.
const mix=(name,flags)=>{run(cc,['--target=arm-none-eabi','-mcpu=cortex-a9','-mfpu=neon','-mfloat-abi=softfp','-marm','-ffreestanding',...flags,'-c','mix.c','-o',name]);return run(join(llvm,'llvm-objdump'),['-d',name]);};
assert.match(mix('mix-neon.o',['-O2']),/vadd\.i32/);assert.doesNotMatch(mix('mix-int.o',['-O1']),/\tv(ld1|add|st1)/);
writeFileSync(join(work,'FreeRTOSConfig.h'),`#define configUSE_PREEMPTION 1
#define configUSE_IDLE_HOOK 0
#define configUSE_TICK_HOOK 0
#define configCPU_CLOCK_HZ 168000000UL
#define configTICK_RATE_HZ 1000
#define configMAX_PRIORITIES 8
#define configMINIMAL_STACK_SIZE 128
#define configTOTAL_HEAP_SIZE 32768
#define configMAX_TASK_NAME_LEN 16
#define configTICK_TYPE_WIDTH_IN_BITS TICK_TYPE_WIDTH_32_BITS
#define configMAX_SYSCALL_INTERRUPT_PRIORITY 0x50
#define configKERNEL_INTERRUPT_PRIORITY 0xf0
#define configSUPPORT_DYNAMIC_ALLOCATION 1
#define configSUPPORT_STATIC_ALLOCATION 0
#define configUSE_TIMERS 0
#define configASSERT(x) do { if(!(x)) __builtin_trap(); } while(0)
`);
run(cc,[...arm,'-O2','-ffreestanding','-I'+work,'-I'+join(kernel,'include'),'-I'+join(kernel,'portable/GCC/ARM_CM4F'),'-c',join(kernel,'portable/GCC/ARM_CM4F/port.c'),'-o','m4f.o']);
const m4=run(join(llvm,'llvm-objdump'),['-d','m4f.o']);assert.match(m4,/stmdb[^\n]*r4[^\n]*r11[^\n]*lr/);assert.match(m4,/ldm[^\n]*r4[^\n]*r11[^\n]*lr/);assert.match(m4,/vstmdb/);assert.match(m4,/vldm/);
// 2-04: a float line leaves the reported stack usage alone, but adds FP instructions.
const m4gcc=['-mcpu=cortex-m4','-mthumb','-mfloat-abi=hard','-mfpu=fpv4-sp-d16','-O2','-ffreestanding','-Wall','-Wextra','-Werror','-fstack-usage','-I'+work,'-I'+join(kernel,'include'),'-I'+join(kernel,'portable/GCC/ARM_CM4F')];
const level=(...flags)=>{run('arm-none-eabi-gcc',[...m4gcc,...flags,'-c','level.c','-o','level.o']);return [readFileSync(join(work,'level.su'),'utf8'),run('arm-none-eabi-objdump',['-d','level.o'])];};
const [intUse,intCode]=level(),[floatUse,floatCode]=level('-DUSE_FLOAT');
assert.match(intUse,/level_task\t8\tstatic/);assert.equal(floatUse,intUse);assert.doesNotMatch(intCode,/\tv[a-z]+/);assert.match(floatCode,/\tvmul\.f32/);
assert.match(run('arm-none-eabi-gcc',[...m4gcc,'-DUSE_FLOAT','-mgeneral-regs-only','-c','level.c','-o','level.o'],1),/argument of type 'float' not permitted/);
run('arm-none-eabi-gcc',[...m4gcc,'-c','saved-words.c','-o','saved-words.o']);
// 2-05 compares where each port keeps EXC_RETURN.
const objects=(name,cpu,file)=>{run(cc,['--target=arm-none-eabi','-mthumb',...cpu,'-O2','-ffreestanding','-I'+work,'-I'+join(kernel,'include'),'-I'+join(kernel,'portable/GCC/'+name),'-c',join(kernel,'portable/GCC',name,file),'-o',name+'.o']);return run(join(llvm,'llvm-objdump'),['-d',name+'.o']);};
const cm3=objects('ARM_CM3',['-mcpu=cortex-m4','-mfpu=fpv4-sp-d16','-mfloat-abi=hard'],'port.c');assert.match(cm3,/stmdb\s+r0!, \{r4, r5, r6, r7, r8, r9, r10, r11\}/);assert.match(cm3,/push\.w\s+\{r3, lr\}[\s\S]*pop\.w\s+\{r3, lr\}/);assert.doesNotMatch(cm3,/vstmdb/);
const cm0=objects('ARM_CM0',['-mcpu=cortex-m0','-DconfigENABLE_MPU=0'],'portasm.c');
// Order matters: r4-r7 are saved before they carry r8-r11, and restored after.
const cm0Order=[/subs\s+r0, #0x24/,/mov\s+r3, lr/,/stm\s+r0!, \{r3, r4, r5, r6, r7\}/,/mov\s+r4, r8/,/mov\s+r5, r9/,/mov\s+r6, r10/,/mov\s+r7, r11/,/stm\s+r0!, \{r4, r5, r6, r7\}/,/\tbl\t/,/adds\s+r0, #0x14/,/ldm\s+r0!, \{r4, r5, r6, r7\}/,/mov\s+r8, r4/,/mov\s+r9, r5/,/mov\s+r10, r6/,/mov\s+r11, r7/,/msr\s+psp, r0/,/subs\s+r0, #0x24/,/ldm\s+r0!, \{r3, r4, r5, r6, r7\}/,/bx\s+r3/];
let cm0Rest=cm0.split('<PendSV_Handler>:')[1];assert.ok(cm0Rest);
for(const step of cm0Order){const hit=step.exec(cm0Rest);assert.ok(hit,'CM0 PendSV order: '+step);cm0Rest=cm0Rest.slice(hit.index+hit[0].length);}
assert.equal((8+9)*4,68);assert.equal((18+16)*4,136);assert.equal((8+9+18+16)*4,204);
console.log('PASS 2-04: level.c reports 8 bytes with and without float; -mgeneral-regs-only rejects the float build.');
console.log('PASS actual V11.2.0 port objects: CM4F saves r4-r11 with EXC_RETURN, and s16-s31; CM3 built hard-float for Cortex-M4 saves r4-r11 only and keeps EXC_RETURN on MSP; CM0 PendSV saves and restores EXC_RETURN, r4-r7 and r8-r11 in the order printed in 2-05; CA9 assembles; mix.c uses NEON at -O2 and not at -O1. Basic/extended frame arithmetic: 68/204 bytes plus alignment. Firmware link, IRQ/FP runtime, board latency and WCET NOT RUN.');
