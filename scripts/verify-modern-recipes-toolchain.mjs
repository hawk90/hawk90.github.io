import assert from 'node:assert/strict';
import {readFileSync, writeFileSync, mkdirSync, readdirSync, statSync, utimesSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {join, resolve} from 'node:path';
import {createHash} from 'node:crypto';

// No downloads or repository content writes. All generated firmware stays in work.
const work=resolve(process.env.MODERN_TOOLCHAIN_WORK ?? `/private/tmp/modern-toolchain-${Date.now()}`);
const bin=process.env.ARM_TOOLCHAIN_BIN;
assert.ok(bin,'Set ARM_TOOLCHAIN_BIN to an Arm GNU toolchain bin directory with newlib.');
mkdirSync(work,{recursive:true});
const env={...process.env,PATH:bin+':'+process.env.PATH};
const sources=Array.from({length:11},(_,i)=>{
 const name=readdirSync('src/content/blog/embedded/modern-recipes').find(x=>x.startsWith(`part3-${String(i+1).padStart(2,'0')}-`));
 const file='src/content/blog/embedded/modern-recipes/'+name;
 return {file,text:readFileSync(file,'utf8')};
});
const blocks=(n,lang)=>[...sources[n-1].text.matchAll(new RegExp('^```'+lang+'\\n([\\s\\S]*?)^```','gm'))].map(m=>m[1]);
const extract=(n,lang,needle)=>{const b=blocks(n,lang).find(x=>x.includes(needle));assert.ok(b,`${n} ${needle}`);return b;};
const commands=[];
const write=(f,s)=>writeFileSync(join(work,f),s);
const read=f=>readFileSync(join(work,f),'utf8');
function run(args,markers=[],expected=0,cwd=work){
 const r=spawnSync(args[0],args.slice(1),{cwd,env,encoding:'utf8',timeout:45000,maxBuffer:8*1024*1024});
 const output=(r.stdout??'')+(r.stderr??'');
 commands.push({args,cwd,status:r.status,signal:r.signal,expected,output});
 write('commands.json',JSON.stringify(commands,null,2)+'\n');
 assert.equal(r.status,expected,`${args.join(' ')}\n${r.error??''}\n${output}`);
 for(const m of markers)assert.ok(output.includes(m),`${m}\n${output}`);
 return output;
}
const cc='arm-none-eabi-gcc', flags=['-mcpu=cortex-m4','-mthumb','-O1','-ffreestanding','-fno-builtin','-Wall','-Wextra'];
const version=run([cc,'--version']);run(['qemu-system-arm','--version']);
assert.ok(run([cc,'-print-file-name=libc.a']).trim()!=='libc.a','newlib is required');
run([cc,'-dumpmachine'],['arm-none-eabi']);run([cc,...flags,'-print-multi-directory']);
// 3-02/03: exact article C plus the now-complete supporting files.
write('main.c',extract(2,'c','// main.c'));
write('pipeline-startup.c',extract(2,'c','uint32_t counter'));
write('pipeline.ld',extract(2,'text','MEMORY { FLASH'));
run([cc,...flags,'-E','main.c','-o','main.i']);assert.ok(read('main.i').includes('1 << 5'));
run([cc,...flags,'-O2','-S','main.c','-o','main.s']);
run([cc,...flags,'-c','main.c','-o','main.o']);
run([cc,...flags,'-c','pipeline-startup.c','-o','pipeline-startup.o']);
run([cc,...flags,'-nostdlib','-T','pipeline.ld','pipeline-startup.o','main.o','-o','pipeline.elf']);
run(['arm-none-eabi-readelf','-h','main.o'],['REL (Relocatable file)','ARM']);
// Chapter 3-03: one good image, six broken ones, and the checker that tells them apart.
const titled=new Map([...sources[2].text.matchAll(/^```\w+ title="([^"]+)"\n([\s\S]*?)^```/gm)].map(m=>[m[1],m[2]]));
const elf=join(work,'elf');mkdirSync(elf,{recursive:true});
for(const f of ['board.h','main.c','filter.c','startup.c','reset.s','link.ld','build.sh','run.sh','check.sh','elfcheck.py']){assert.ok(titled.has(f),`3 ${f}`);writeFileSync(join(elf,f),titled.get(f));}
run(['sh','build.sh'],[],0,elf);
run(['arm-none-eabi-readelf','-r','main.o'],['R_ARM_THM_CALL','smooth'],0,elf);
run(['arm-none-eabi-readelf','-SWl','good.elf'],['.bss','NOBITS','.debug_info','LOAD'],0,elf);
run(['sh','run.sh','good.elf'],['gain=7','timer ok'],0,elf);
const checked=run(['sh','check.sh','good.elf',...[1,2,3,4,5,6].map(i=>`bad${i}.elf`)],['good.elf: ok\nexit 0'],0,elf);
assert.equal(checked.match(/^exit 1$/gm).length,6);
run(['arm-none-eabi-objcopy','-O','binary','good.elf','good.bin'],[],0,elf);
run(['arm-none-eabi-strip','-o','stripped.elf','good.elf'],[],0,elf);
run(['arm-none-eabi-objcopy','-O','binary','stripped.elf','stripped.bin'],[],0,elf);
assert.deepEqual(readFileSync(join(elf,'good.bin')),readFileSync(join(elf,'stripped.bin')));
// Shared platform glue: only transport, vectors, and fault termination.
write('support.h',`#include <stdint.h>\n#ifdef __cplusplus\nextern "C" {\n#endif\nvoid puts_(const char*);\nvoid puthex(const char*,uint32_t);\n__attribute__((noreturn)) void exit_(int);\n#ifdef __cplusplus\n}\n#endif\n`);
write('semi.c',String.raw`#include <stdint.h>
static int sh(int op,const void *arg){register int r0 __asm("r0")=op;register const void *r1 __asm("r1")=arg;__asm volatile("bkpt 0xab":"+r"(r0):"r"(r1):"memory");return r0;}
void puts_(const char*s){sh(4,s);}
void puthex(const char*s,uint32_t n){char b[12]="0x00000000\n";for(int i=0;i<8;i++)b[9-i]="0123456789ABCDEF"[(n>>(4*i))&15];puts_(s);puts_(b);}
__attribute__((noreturn)) void exit_(int n){uint32_t b[]={0x20026u,(uint32_t)n};sh(0x20,b);for(;;){}}
void HardFault_Handler(void){puts_("UNEXPECTED_FAULT\n");exit_(90);}
void _init(void){}
`);
write('vectors.c',`#include <stdint.h>\nextern uint32_t _estack;\nextern void Reset_Handler(void),HardFault_Handler(void);\n__attribute__((section(".isr_vector"),used)) const void *const vectors[16]={&_estack,Reset_Handler,0,HardFault_Handler};\n`);
const startup='.syntax unified\n.thumb\n'+extract(6,'asm','.global Reset_Handler');write('startup.s',startup);
const basic=extract(4,'text','_Min_Heap_Size  = 0x200');write('basic.ld',basic);
const init=extract(6,'text','.preinit_array :');
const fini=`.fini_array : { PROVIDE_HIDDEN(__fini_array_start = .); KEEP(*(SORT_BY_INIT_PRIORITY(.fini_array.*))) KEEP(*(.fini_array)) PROVIDE_HIDDEN(__fini_array_end = .); } > FLASH\n`;
const initialized=basic.replace('    .data :',init+fini+'    .data :');write('initialized.ld',initialized);
const hard=['-mfpu=fpv4-sp-d16','-mfloat-abi=hard'];
for(const f of ['vectors','semi'])run([cc,...flags,...hard,'-c',f+'.c','-o',f+'.o']);
const qemu=(elf,markers,expected=0)=>run(['qemu-system-arm','-M','netduinoplus2','-nographic','-monitor','none','-serial','none','-nic','none','-semihosting-config','enable=on,target=native','-kernel',elf],markers,expected);
function firmware(name,script,main,extra=[],markers=['PASS'],expected=0){
 write(name+'.c',main);
 run([cc,...flags,...hard,'-include','support.h','-nostdlib','-T',script,'startup.s','vectors.o','semi.o',name+'.c',...extra,'-lgcc','-o',name+'.elf']);
 return qemu(name+'.elf',markers,expected);
}
const bareRuntime=`void SystemInit(void){}\nvoid __libc_init_array(void){}\n`;
firmware('basic','basic.ld',bareRuntime+`uint32_t value=0xcafef00d,zero[4]; int main(void){if(value!=0xcafef00d||zero[3])exit_(1);puts_("DATA_BSS_PASS\\n");exit_(0);}`,[],['DATA_BSS_PASS']);
// Startup poison test: verify bss is actually cleared, not merely zero at power-on.
firmware('poison','basic.ld',`extern uint32_t _sbss,_ebss; void SystemInit(void){for(volatile uint32_t*p=&_sbss;p<&_ebss;p++)*p=0xdeadbeef;} void __libc_init_array(void){} uint32_t zero[4]; int main(void){if(zero[3])exit_(2);puts_("BSS_POISON_PASS\\n");exit_(0);}`,[],['BSS_POISON_PASS']);
write('no-clear.s',startup.replace('    strlo   r2, [r0], #4','    addlo   r0, r0, #4'));
run([cc,...flags,...hard,'-include','support.h','-nostdlib','-T','basic.ld','no-clear.s','vectors.o','semi.o','poison.c','-lgcc','-o','no-clear.elf']);
qemu('no-clear.elf',[],2);
const ram=extract(5,'text','.ramfunc :');
const advanced=basic.replace('    .data :',ram+'\n.noinit_buf (NOLOAD) : { *(.noinit_buf) } > SRAM\n    .data :');write('advanced.ld',advanced);
firmware('ram','advanced.ld',bareRuntime+extract(5,'c','void copy_ramfunc')+extract(5,'c','uint32_t fast_isr_body')+`int main(void){copy_ramfunc();uint32_t pc=fast_isr_body();if(pc<0x20000000||pc>=0x20020000)exit_(3);puts_("RAM_EXEC_PASS\\n");exit_(0);}`,[],['RAM_EXEC_PASS']);
firmware('noinit','advanced.ld',`__attribute__((section(".noinit_buf"))) volatile uint32_t retained;void SystemInit(void){retained=0x12345678;}void __libc_init_array(void){}int main(void){if(retained!=0x12345678)exit_(4);puts_("NOINIT_STARTUP_PASS\\n");exit_(0);}`,[],['NOINIT_STARTUP_PASS']);
run(['arm-none-eabi-readelf','-SW','noinit.elf'],['.noinit_buf','NOBITS']);
write('overlay.ld',basic.replace('    .data :',extract(5,'text','OVERLAY 0x2001F000')+'\n    .data :'));
write('overlay.c',`__attribute__((section(".ovl1"))) int first(void){return 11;}\n__attribute__((section(".ovl2"))) int second(void){return 22;}\n`);
run([cc,...flags,'-nostdlib','-T','overlay.ld','pipeline-startup.o','main.o','overlay.c','-o','overlay.elf']);
const overlay=run(['arm-none-eabi-objdump','-h','overlay.elf']);
assert.match(overlay,/\.ovl1\s+[0-9a-f]+\s+2001f000\s+08080000/i);
assert.match(overlay,/\.ovl2\s+[0-9a-f]+\s+2001f000\s+0808000[4-9a-f]/i);
// 3-06: article's C++ main and exact assembly, linked against actual newlib.
write('ctor.cpp',extract(6,'cpp','extern "C" void SystemInit'));
run(['arm-none-eabi-g++',...flags,...hard,'-include','support.h','-fno-exceptions','-fno-rtti','-c','ctor.cpp','-o','ctor.o']);
run([cc,...flags,...hard,'-nostartfiles','-T','initialized.ld','startup.s','vectors.o','semi.o','ctor.o','-o','ctor.elf']);
qemu('ctor.elf',['1. SystemInit','2. Sensor() constructor, boot_magic = 0x5EED1234','3. main: s_sensor.ready = 0x00000001','float 1.5*2 = 0x00000003']);
write('no-ctor.s',startup.replace('    bl      __libc_init_array','    nop'));
run([cc,...flags,...hard,'-nostartfiles','-T','initialized.ld','no-ctor.s','vectors.o','semi.o','ctor.o','-o','no-ctor.elf']);
const noCtor=qemu('no-ctor.elf',['s_sensor.ready = 0x00000000']);assert.ok(!noCtor.includes('2. Sensor()'));
// 3-07: exact stub and C++ runtime example, full/nano/nano-float.
write('syscalls.c',extract(7,'c','#include <errno.h>'));
write('semi-runtime.c',read('semi.c').replace('void _init(void){}',''));
run([cc,...flags,...hard,'-c','semi-runtime.c','-o','semi-runtime.o']);
write('runtime.cpp',extract(7,'cpp','#include <stdio.h>'));
write('runtime.s',startup.replace('    bl      SystemInit','    nop').replace('    bl      main','    bl      main\n    bl      exit'));
run([cc,...flags,...hard,'-c','syscalls.c','-o','syscalls.o']);
// The article uses newlib's hosted C++ headers; freestanding libstdc++ hides malloc.
run(['arm-none-eabi-g++',...flags.filter(x=>x!=='-ffreestanding'),...hard,'-fno-exceptions','-fno-rtti','-c','runtime.cpp','-o','runtime.o']);
const outputs={};
for(const [name,extra]of [['full',[]],['nano',['--specs=nano.specs']],['nano-float',['--specs=nano.specs','-u','_printf_float']]]){
 run(['arm-none-eabi-g++',...flags,...hard,...extra,'-nostartfiles','-T','initialized.ld','runtime.s','vectors.o','semi-runtime.o','syscalls.o','runtime.o','-o',name+'.elf']);
 outputs[name]=qemu(name+'.elf',['ctor 101 early_init','ctor 200 normal_init','Sensor::Sensor','malloc(200 KB) = 0','atexit handler','Sensor::~Sensor']);
 assert.ok(!outputs[name].includes('destructor my_fini'));
 if(name!=='nano')assert.ok(outputs[name].includes('pi 3.141590'));
 run(['arm-none-eabi-size',name+'.elf']);
}
// 3-08: use exact allocator within an explicit linker heap.
const heap=extract(8,'text','_Min_Heap_Size  = 0x200');
const heapSections=heap.slice(heap.indexOf('    .heap'),heap.lastIndexOf('}'));
write('heap.ld',basic.replace('_estack = ORIGIN(SRAM) + LENGTH(SRAM);','').replace('    ._user_heap_stack :'+basic.split('    ._user_heap_stack :')[1],heapSections.replaceAll('> RAM','> SRAM').replaceAll('ORIGIN(RAM)','ORIGIN(SRAM)').replaceAll('LENGTH(RAM)','LENGTH(SRAM)')+'}\n').replace('_Min_Stack_Size = 0x400;','_Min_Stack_Size = 0x1000;'));
firmware('heap','heap.ld',bareRuntime+extract(8,'c','#include <stddef.h>')+`int main(void){void*a=malloc_simple(1);if(!a||(uintptr_t)a%_Alignof(max_align_t))exit_(5);uintptr_t old=heap_ptr;if(malloc_simple(SIZE_MAX)||heap_ptr!=old)exit_(6);if(malloc_simple(0)||heap_ptr!=old)exit_(7);unsigned n=0;while(malloc_simple(8))n++;old=heap_ptr;if(malloc_simple(8)||heap_ptr!=old||n<10)exit_(8);puts_("HEAP_BOUNDARY_PASS\\n");exit_(0);}`,[],['HEAP_BOUNDARY_PASS']);
// Direct _sbrk boundary tests use the exact article stub, including INT_MIN.
write('sbrk-check.c',String.raw`#include <limits.h>
#include <stdint.h>
#include <errno.h>
extern void *_sbrk(int);extern char end,_estack;void exit_(int);void puts_(const char*);
void SystemInit(void){}void __libc_init_array(void){}
int main(void){uintptr_t base=(uintptr_t)_sbrk(0),limit=(uintptr_t)&_estack-0x400u;if(base!=(uintptr_t)&end)exit_(10);if(_sbrk(INT_MAX)!=(void*)-1||errno!=ENOMEM||(uintptr_t)_sbrk(0)!=base)exit_(11);if(_sbrk(INT_MIN)!=(void*)-1||(uintptr_t)_sbrk(0)!=base)exit_(12);int room=(int)(limit-base);if((uintptr_t)_sbrk(room)!=base||(uintptr_t)_sbrk(0)!=limit)exit_(13);if(_sbrk(1)!=(void*)-1||(uintptr_t)_sbrk(0)!=limit)exit_(14);if((uintptr_t)_sbrk(-room)!=limit||(uintptr_t)_sbrk(0)!=base)exit_(15);puts_("SBRK_BOUNDARY_PASS\n");exit_(0);}
`);
// Avoid duplicate _init provided by transport; the actual syscall implementation remains otherwise intact.
write('syscalls-check.c',read('syscalls.c').replace('void _init(void) {}',''));
run([cc,...flags,...hard,'-nostartfiles','-T','initialized.ld','startup.s','vectors.o','semi.o','syscalls-check.c','sbrk-check.c','-o','sbrk-check.elf']);
qemu('sbrk-check.elf',['SBRK_BOUNDARY_PASS']);
write('exit-check.c','int main(void){return 23;}\n');
run([cc,...flags,...hard,'-nostartfiles','-T','initialized.ld','runtime.s','vectors.o','semi-runtime.o','syscalls.o','exit-check.c','-o','exit-check.elf']);
qemu('exit-check.elf',[],23);
// 3-09: compile exact C; assemble every displayed sum variant, retaining branch labels.
write('sum.c',extract(9,'c','int sum('));
write('sum-check.c',`#include <assert.h>\nint sum(const int*,int);int main(void){int a[]={1,-2,3,4};assert(sum(a,-1)==0);assert(sum(a,0)==0);assert(sum(a,4)==6);return 0;}\n`);
run(['clang','-O2','-fsanitize=address,undefined','sum.c','sum-check.c','-o','sum-check']);run(['./sum-check']);
for(const level of ['0','1','2','3','s','g'])run([cc,...flags,'-O'+level,'-c','sum.c','-o','sum-'+level+'.o']);
for(const [i,b] of blocks(9,'asm').entries()){write('sum-snippet-'+i+'.s','.syntax unified\n.thumb\n'+b);run([cc,...flags,'-c','sum-snippet-'+i+'.s','-o','sum-snippet-'+i+'.o']);}
const lto=extract(9,'c','/* a.c */').split('/* b.c */');write('a.c',lto[0]);write('b.c',lto[1]);
for(const [name,extra]of [['nolto',[]],['lto',['-flto']]])run([cc,...flags,'-O2','-nostdlib','-Wl,-e,main',...extra,'a.c','b.c','-o',name+'.elf']);
assert.ok(run(['arm-none-eabi-nm','nolto.elf']).includes(' T helper'));
assert.ok(!run(['arm-none-eabi-nm','lto.elf']).includes(' T helper'));
run(['arm-none-eabi-objdump','-d','lto.elf'],['#29']);
// 3-10: archive chain, GC and a deliberate bad-order link.
write('map-main.c','extern int drv_scale(int,int);extern void gpio_init(void);volatile int ticks;int main(void){gpio_init();return drv_scale(ticks,3);}\n');
write('gpio.c','volatile unsigned gpio_shadow[16];void gpio_init(void){gpio_shadow[0]=1;}void gpio_unused(void){gpio_shadow[1]=2;}\n');
write('drv_scale.c','int drv_scale(int x,int d){return x/d;}\n');write('drv_log.c','void drv_log(void){}\n');
const m0=['-mcpu=cortex-m0plus','-mthumb','-O1','-ffunction-sections','-fdata-sections'];
for(const f of ['map-main','gpio','drv_scale','drv_log','pipeline-startup'])run([cc,...m0,'-c',f+'.c','-o','m0-'+f+'.o']);
run(['arm-none-eabi-ar','rcs','libdrv.a','m0-drv_scale.o','m0-drv_log.o']);
const mapObjects=['m0-pipeline-startup.o','m0-map-main.o','m0-gpio.o'];
run([cc,...m0,'-nostdlib','-T','pipeline.ld','-Wl,--gc-sections,-Map=local.map,--cref',...mapObjects,'libdrv.a','-lgcc','-o','local.elf']);
const map=read('local.map');for(const m of ['Archive member included','Discarded input sections','Memory Configuration','Linker script and memory map','Cross Reference Table','__aeabi_idiv','drv_scale','gpio_unused'])assert.ok(map.includes(m),m);
assert.ok(!run(['arm-none-eabi-nm','local.elf']).includes('gpio_unused'));
run([cc,...m0,'-nostdlib','-T','pipeline.ld','libdrv.a',...mapObjects,'-lgcc','-o','bad-order.elf'],['undefined reference to `drv_scale'],1);
// 3-11: build the article's Make/CMake configurations against a minimal newlib firmware.
const project=join(work,'project');mkdirSync(join(project,'src'),{recursive:true});
writeFileSync(join(project,'src','main.c'),'int main(void){return 0;}\nvoid SystemInit(void){}\nvoid _exit(int n){(void)n;for(;;){}}\n');
writeFileSync(join(project,'startup.s'),startup+'\n.section .isr_vector,"a",%progbits\n.word _estack\n.word Reset_Handler\n');
writeFileSync(join(project,'linker.ld'),initialized);
writeFileSync(join(project,'Makefile'),extract(11,'makefile','# Makefile'));
writeFileSync(join(project,'toolchain-arm-none-eabi.cmake'),extract(11,'cmake','# toolchain-arm-none-eabi.cmake'));
writeFileSync(join(project,'CMakeLists.txt'),extract(11,'cmake','cmake_minimum_required'));
writeFileSync(join(project,'CMakePresets.json'),extract(11,'json','"configurePresets"'));
run(['make'],[],0,project);
const future=new Date(Date.now()+2000);utimesSync(join(project,'linker.ld'),future,future);
run(['make','-n'],['-T linker.ld'],0,project);run(['make'],[],0,project);
// Restore mtime to the present before generator tests.
utimesSync(join(project,'linker.ld'),new Date(),new Date());
for(const preset of ['debug-arm','release-arm']){
 run(['cmake','--preset',preset],[],0,project);run(['cmake','--build','--preset',preset],[],0,project);
}
const before=statSync(join(project,'build/release-arm/myapp.elf')).mtimeMs;
// A real script edit changes the map and binary's link timestamp.
writeFileSync(join(project,'linker.ld'),initialized+'\n/* dependency probe */\n');
run(['cmake','--build','--preset','release-arm','--verbose'],['-T'],0,project);
assert.ok(statSync(join(project,'build/release-arm/myapp.elf')).mtimeMs>before);
const report={status:'PASS',work,compiler:version.split('\n')[0],commandCount:commands.length,chapters:sources.map(x=>({file:x.file,sha256:createHash('sha256').update(x.text).digest('hex')})),validated:['preprocess/assemble/link','ELF good image/six broken images/checker/bin stripping','startup data copy and poisoned bss clear','RAM function copy and execution','NOLOAD excluded from startup','newlib constructors and skipped-ctor negative','newlib/nano/nano-float exit order','heap exhaustion/zero/overflow no state mutation','sbrk INT_MIN/INT_MAX/exact limit/shrink','optimization and LTO','archive/GC/bad order','Make/CMake presets/linker dependency'],limits:['QEMU functional behavior, no silicon performance measurement','historical Debian size/address tables are scoped historical results; not byte-for-byte revalidated','HAL vendor family and external GitHub Actions jobs not executed','picolibc and ARM Linux sysroot examples not executed']};
write('report.json',JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report,null,2));
