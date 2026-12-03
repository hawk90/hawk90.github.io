#!/usr/bin/env node
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {join,resolve} from 'node:path';
const lab=resolve(process.env.CPP_STARTUP_WORK??'/private/tmp/embedded-cpp-review-20261201/part1-04-06');mkdirSync(lab,{recursive:true});
const root='src/content/blog/embedded/embedded-cpp/';
const texts=Object.fromEntries(['04-code-size-analysis','05-abi-compatibility','06-startup-code','07-linker-scripts'].map(n=>[n.slice(0,2),readFileSync(root+'part1-'+n+'.md','utf8')]));
function block(text,name){const b=[...text.matchAll(/^```[^\n]*title="([^"]+)"\n([\s\S]*?)^```/gm)].find(x=>x[1]===name);assert(b,name);return b[2];}
const put=(n,s)=>writeFileSync(join(lab,n),s);let sequence=0;
function run(command,args,{exit=0,reject,input}={}){const r=spawnSync(command,args,{cwd:lab,encoding:'utf8',input,timeout:30000});put('check-'+String(++sequence).padStart(3,'0')+'.json',JSON.stringify({command,args,status:r.status,signal:r.signal,stdout:r.stdout,stderr:r.stderr},null,2)+'\n');assert(!r.error,r.error?.message);const out=(r.stdout??'')+(r.stderr??'');if(reject){assert.notEqual(r.status,0,out);assert.match(out,reject);}else assert.equal(r.status,exit,out);return out;}
const gcc='arm-none-eabi-g++',clang=process.env.EMBEDDED_CXX??'clang++';const flags=['-mcpu=cortex-m4','-mthumb','-std=c++17','-Os','-ffreestanding','-fno-exceptions','-fno-rtti','-ffunction-sections','-fdata-sections'];
put('fw.cpp',block(texts['04'],'fw.cpp'));put('memory.ld',block(texts['07'],'memory.ld'));
run(gcc,[...flags,'-g','-nostdlib','-Wl,--gc-sections','-T','memory.ld','-Wl,-Map=fw.map','fw.cpp','-lgcc','-o','fw.elf']);const size=run('arm-none-eabi-size',['fw.elf']);assert.match(size,/1364\s+24\s+1024/);put('fw-size.log',size);const symbols=run('arm-none-eabi-nm',['-S','--size-sort','--reverse-sort','--demangle','fw.elf']);put('fw-symbols.log',symbols);assert.match(symbols,/vtable for ConcreteDevice/);assert.match(symbols,/__udivmoddi4/);assert.doesNotMatch(symbols,/process</);
put('fwn.cpp',readFileSync(join(lab,'fw.cpp'),'utf8').replace('template <typename T> T process','template <typename T> __attribute__((noinline)) T process'));run(gcc,[...flags,'-g','-nostdlib','-Wl,--gc-sections','-T','memory.ld','fwn.cpp','-lgcc','-o','fwn.elf']);assert.match(run('arm-none-eabi-size',['fwn.elf']),/1448\s+24\s+1024/);assert.match(run('arm-none-eabi-nm',['-C','fwn.elf']),/process<int>/);
if(process.argv.includes('--bloaty')){
 put('bloaty-version.log',run('bloaty',['--version']));
 const library=run(gcc,[...flags,'-print-libgcc-file-name']).trim();
 run('arm-none-eabi-objcopy',['--strip-debug',library,'libgcc-nodebug.a']);
 for(const [source,name] of [['fw.cpp','fw-bloaty.elf'],['fwn.cpp','fwn-bloaty.elf']])run(gcc,[...flags,'-g','-gdwarf-4','-nostdlib','-Wl,--gc-sections','-T','memory.ld',source,'libgcc-nodebug.a','-o',name]);
 run('arm-none-eabi-objcopy',['-O','binary','fw.elf','fw-original.bin']);run('arm-none-eabi-objcopy',['-O','binary','fw-bloaty.elf','fw-bloaty.bin']);assert.deepEqual(readFileSync(join(lab,'fw-original.bin')),readFileSync(join(lab,'fw-bloaty.bin')));
 for(const dimension of ['sections','symbols','compileunits'])put('bloaty-'+dimension+'.log',run('bloaty',['-d',dimension,'fw-bloaty.elf']));
 put('bloaty-diff.log',run('bloaty',['-d','symbols','--demangle=full','fwn-bloaty.elf','--','fw-bloaty.elf']));
}
for(const n of ['logger.h','logger.cpp','app.c'])put(n,block(texts['05'],n));
put('opaque-check.cpp',`#include "logger.h"
#include <cassert>
#include <new>
#include <cstdlib>
static bool fail_next;static unsigned freed;
void* operator new(std::size_t n,const std::nothrow_t&)noexcept{if(fail_next){fail_next=false;return nullptr;}return std::malloc(n);}
void operator delete(void* p)noexcept{if(p)++freed;std::free(p);}void operator delete(void* p,std::size_t)noexcept{if(p)++freed;std::free(p);}
extern "C" void run();
int main(){run();assert(freed==1);logger_log(nullptr,"x");logger_destroy(nullptr);fail_next=true;Logger* l=logger_create(2);assert(l==nullptr);logger_log(l,"x");logger_destroy(l);assert(freed==1);}
`);run('clang',['-std=c11','-Wall','-Wextra','-Werror','-c','app.c','-o','opaque-c.o']);run(clang,['-std=c++17','-fsanitize=address,undefined','-fno-sanitize-recover=all','logger.cpp','opaque-check.cpp','opaque-c.o','-o','opaque-check']);run(join(lab,'opaque-check'),[]);
put('float-callee.cpp','extern "C" float callee(float x){return x+1.0f;}');put('float-caller.cpp','extern "C" float callee(float);extern "C" float entry(float x){return callee(x);}');run(gcc,[...flags,'-mfloat-abi=hard','-mfpu=fpv4-sp-d16','-c','float-callee.cpp','-o','hard.o']);run(gcc,[...flags,'-mfloat-abi=soft','-c','float-caller.cpp','-o','soft.o']);run(gcc,[...flags,'-nostdlib','-Wl,-e,entry','soft.o','hard.o','-lgcc','-o','mixed.elf'],{reject:/VFP register arguments|uses VFP/});
// Force observable RAM preparation even when the emulator starts with zeroed RAM.
let startup=block(texts['06'],'minimal-startup.cpp');startup=startup.replace('    // .data 복사','    // .data 복사\n#ifndef OMIT_COPY').replace('    // .bss 클리어','#endif\n    // .bss 클리어\n#ifndef OMIT_ZERO').replace('    // C++ static 생성자','#endif\n    // C++ static 생성자\n#ifndef OMIT_INIT').replace('    // main','#endif\n    // main');put('startup.cpp',startup);put('dynamic-init.cpp',block(texts['06'],'dynamic-init.cpp')+'\nint get_first(){return first.value;}int get_second(){return second.value;}\n');
put('startup.ld',`ENTRY(PoisonReset)
MEMORY { FLASH(rx): ORIGIN = 0, LENGTH = 256K
 RAM(rwx): ORIGIN = 0x20000000, LENGTH = 16K }
SECTIONS{ .vectors : { KEEP(*(.vectors)) } > FLASH
.text : { *(.text*) *(.rodata*) } > FLASH
.init_array : { __init_array_start = .; KEEP(*(SORT_BY_INIT_PRIORITY(.init_array.*))) KEEP(*(.init_array)) __init_array_end = .; } > FLASH
.data : { _sdata = .; *(.data*) . = ALIGN(4); _edata = .; } > RAM AT>FLASH
_sidata = LOADADDR(.data);
.bss(NOLOAD) : { _sbss = .; *(.bss*) *(COMMON) . = ALIGN(4); _ebss = .; } > RAM
.ARM.exidx : { *(.ARM.exidx*) } >FLASH }
`);
put('poison.S',`.syntax unified
.thumb
.global PoisonReset
.type PoisonReset,%function
.thumb_func
PoisonReset:
 ldr r0,=_sdata
 ldr r1,=_edata
 movs r2,#165
1: cmp r0,r1
 bcs 2f
 strb r2,[r0],#1
 b 1b
2: ldr r0,=_sbss
 ldr r1,=_ebss
3: cmp r0,r1
 bcs 4f
 strb r2,[r0],#1
 b 3b
4: b Reset_Handler
`);
put('support.cpp',`using U=unsigned;extern "C" void PoisonReset();using Fn=void(*)();__attribute__((section(".vectors"),used)) Fn vectors[]={reinterpret_cast<Fn>(0x20004000u),PoisonReset};
[[noreturn]]static void done(U code){U args[]={0x20026,code};register U r0 asm("r0")=0x20;register void* r1 asm("r1")=args;asm volatile("bkpt 0xab" : "+r"(r0) : "r"(r1):"memory");for(;;){}}
static void say(const char* s){register U r0 asm("r0")=4;register const char* r1 asm("r1")=s;asm volatile("bkpt 0xab" : "+r"(r0) : "r"(r1):"memory");}
volatile U boot_count=42;U ctor_calls;U zeroed;
int read_boot_value(){return static_cast<int>(boot_count+ctor_calls++);}
int get_first();int get_second();
#ifdef ORDER_CASE
U stage,copied,order;
int main(){bool ok=boot_count==42&&zeroed==0&&order==EXPECTED_ORDER&&copied==EXPECTED_COPY;say(ok?"PASS startup order\\n":"FAIL startup order\\n");done(ok?0:1);}
#else
int main(){bool ok=boot_count==42&&zeroed==0&&ctor_calls==2&&get_first()==42&&get_second()==43;say(ok?"PASS startup preparation\\n":"EXPECTED startup precondition failure\\n");done(ok?0:1);}
#endif
`);
put('order-a.cpp','extern unsigned stage,order;struct A{A(){stage=3;order=order*10+1;}} a;');put('order-b.cpp','extern unsigned stage,copied,order;struct B{B(){copied=stage;order=order*10+2;}} b;');
const cases=[['normal',[],['dynamic-init.cpp'],'startup.ld',0],['no-copy',['-DOMIT_COPY'],['dynamic-init.cpp'],'startup.ld',1],['no-zero',['-DOMIT_ZERO'],['dynamic-init.cpp'],'startup.ld',1],['no-init',['-DOMIT_INIT'],['dynamic-init.cpp'],'startup.ld',1],['no-keep',[],['dynamic-init.cpp'],'no-keep.ld',1],['order-ab',['-DORDER_CASE','-DEXPECTED_ORDER=12','-DEXPECTED_COPY=3'],['order-a.cpp','order-b.cpp'],'startup.ld',0],['order-ba',['-DORDER_CASE','-DEXPECTED_ORDER=21','-DEXPECTED_COPY=0'],['order-b.cpp','order-a.cpp'],'startup.ld',0]];
put('no-keep.ld',readFileSync(join(lab,'startup.ld'),'utf8').replace('KEEP(*(SORT_BY_INIT_PRIORITY(.init_array.*))) KEEP(*(.init_array))','*(SORT_BY_INIT_PRIORITY(.init_array.*)) *(.init_array)'));
for(const [name,defines,extra,ld,exit] of cases){run(gcc,[...flags,...defines,'-nostdlib','-Wl,--gc-sections','-T',ld,'poison.S','startup.cpp','support.cpp',...extra,'-lgcc','-o',name+'.elf']);if(process.argv.includes('--guest')){const out=run('qemu-system-arm',['-machine','mps2-an386','-nographic','-monitor','none','-nic','none','-semihosting-config','enable=on,target=native','-kernel',name+'.elf'],{exit});assert.match(out,exit?/EXPECTED startup precondition failure/:/PASS startup/);console.log(name+': '+out.trim());}}
console.log('PASS exact firmware sizes/GC/inline; actual C opaque interface failure/lifetime; mixed float ABI link refusal; seven Cortex-M startup configurations built'+(process.argv.includes('--guest')?' and executed':''));
