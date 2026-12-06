#!/usr/bin/env node
// Recheck Part1-01/02/03 with actual ARM GCC objects, native runtimes and QEMU.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {join,resolve} from 'node:path';
const lab=resolve(process.env.CPP_RUNTIME_WORK??'/private/tmp/embedded-cpp-review-20261201/part1-01-03');mkdirSync(lab,{recursive:true});
const dir='src/content/blog/embedded/embedded-cpp/';
const article=n=>readFileSync(dir+n,'utf8');
const texts=['part1-01-cpp-vs-c.md','part1-02-compiler-flags.md','part1-03-runtime-requirements.md'].map(article);
function extract(text,name){const b=[...text.matchAll(/^```[^\n]*title="([^"]+)"\n([\s\S]*?)^```/gm)].find(x=>x[1]===name);assert(b,name);writeFileSync(join(lab,name),b[2]);return b[2];}
for(const [i,names] of [[0,['exc.cpp','rtti-layout.cpp']],[1,['flags.cpp','registration.cpp','opt-module.cpp','opt-main.cpp']],[2,['widths.cpp','heap-window.cpp']]])for(const n of names)extract(texts[i],n);
let sequence=0;
function run(command,args,{failure,exitCode=0,input}={}){const r=spawnSync(command,args,{cwd:lab,encoding:'utf8',timeout:30000,input});const output=(r.stdout??'')+(r.stderr??'');writeFileSync(join(lab,(process.argv.includes('--guest-only')?'guest-':'host-')+String(++sequence).padStart(3,'0')+'-command.json'),JSON.stringify({command,args,status:r.status,signal:r.signal,stdout:r.stdout,stderr:r.stderr},null,2)+'\n');assert(!r.error,r.error?.message);if(failure){assert(r.status!==0||r.signal,output);assert.match(output,failure);}else assert.equal(r.status,exitCode,output);return r.stdout;}
const put=(name,code)=>writeFileSync(join(lab,name),code);
const gcc='arm-none-eabi-g++';const clang=process.env.EMBEDDED_CXX??'/opt/homebrew/opt/llvm/bin/clang++';
const arm=['-mcpu=cortex-m4','-mthumb','-std=c++17','-Os'];
function compile(source,out,flags=[],options={}){run(gcc,[...arm,...flags,'-c',source,'-o',out],options);}
function sections(file){return Object.fromEntries([...run('arm-none-eabi-size',['-A',file]).matchAll(/^(\S+)\s+(\d+)\s+\d+/gm)].map(m=>[m[1],Number(m[2])]));}
const sum=(s,prefix)=>Object.entries(s).filter(([k])=>k.startsWith(prefix)).reduce((a,[,v])=>a+v,0);
if(!process.argv.includes('--guest-only')){
const result={};result.tools={armGcc:run(gcc,['--version']).split('\n')[0],clang:run(clang,['--version']).split('\n')[0],nativeGcc:run('g++-16',['--version']).split('\n')[0]};
compile('exc.cpp','exc.o',['-fno-rtti','-fexceptions']);result.exceptionSections=sections('exc.o');result.exceptionUndefined=run('arm-none-eabi-nm',['-u','exc.o']);assert.match(result.exceptionUndefined,/__cxa_throw/);
compile('exc.cpp','no-throw.o',['-fno-exceptions'],{failure:/exception handling disabled/});
put('guarded.cpp','struct Guard {~Guard();};void work();void guarded(){Guard g;work();}\n');
result.guard={};for(const flag of ['-fexceptions','-fno-exceptions']){compile('guarded.cpp','guard'+flag+'.o',[flag]);result.guard[flag]=sections('guard'+flag+'.o');}
result.rtti={};for(const flag of ['-frtti','-fno-rtti']){const file='rtti'+flag+'.o';compile('rtti-layout.cpp',file,[flag,'-fno-exceptions']);const s=sections(file);const symbols=run('arm-none-eabi-nm',['-S',file]);if(flag==='-frtti')assert.match(symbols,/_ZTI/);else assert.doesNotMatch(symbols,/_ZTI|_ZTS/);assert.match(symbols,/_ZTV4Temp/);result.rtti[flag]={sections:s,readonly:sum(s,'.rodata'),symbols};}
result.registration={};for(const flag of ['', '-fno-use-cxa-atexit']){const file=flag?'plain-arm.o':'cxa-arm.o';compile('registration.cpp',file,['-fno-exceptions','-fno-rtti',...(flag?[flag]:[])]);result.registration[flag||'default']={sections:sections(file),symbols:run('arm-none-eabi-nm',['-u',file])};}
assert.match(result.registration.default.symbols,/__aeabi_atexit/);assert.doesNotMatch(result.registration['-fno-use-cxa-atexit'].symbols,/atexit/);assert.equal(result.registration['-fno-use-cxa-atexit'].sections['.fini_array'],4);
for(const cpu of ['cortex-m0','cortex-m3']){
 const common=['-mcpu='+cpu,'-mthumb','-std=c++17','-Os','-ffunction-sections','-fdata-sections'];
 run(gcc,[...common,'-c','widths.cpp','-o',cpu+'.o']);const undefineds=run('arm-none-eabi-nm',['-u',cpu+'.o']);assert.match(undefineds,/__aeabi_fmul/);assert.match(undefineds,/__aeabi_uldivmod/);cpu==='cortex-m0'?assert.match(undefineds,/__aeabi_uidiv/):assert.doesNotMatch(undefineds,/__aeabi_uidiv/);
 run(gcc,[...common,'-nostdlib','-Wl,-e,_Z8divide32mm','-Wl,--undefined=_Z8divide64yy','-Wl,--undefined=_Z8multiplyff','-Wl,--gc-sections','-Wl,-Map='+cpu+'.map',cpu+'.o','-lgcc','-o',cpu+'.elf']);result[cpu]={undefineds,sections:sections(cpu+'.elf'),symbols:run('arm-none-eabi-nm',['-S',cpu+'.elf'])};
}
result.optimization={};for(const opt of ['-O0','-O1','-O2','-O3','-Os','-Oz']){compile('opt-module.cpp','module'+opt+'.o',[opt,'-fno-exceptions','-fno-rtti','-ffreestanding']);result.optimization[opt]=sum(sections('module'+opt+'.o'),'.text');}
result.link={};for(const [name,flags] of [['base',[]],['gc',['-ffunction-sections','-fdata-sections','-Wl,--gc-sections']],['lto',['-flto','-ffunction-sections','-fdata-sections','-Wl,--gc-sections']],['debug',['-flto','-ffunction-sections','-fdata-sections','-Wl,--gc-sections','-g3']]]){
 run(gcc,[...arm,'-ffreestanding','-fno-exceptions','-fno-rtti','-nostdlib','-Wl,-e,main',...flags,'opt-module.cpp','opt-main.cpp','-lgcc','-Wl,-Map='+name+'.map','-o',name+'.elf']);result.link[name]={sections:sections(name+'.elf'),symbols:run('arm-none-eabi-nm',['-S',name+'.elf'])};run('arm-none-eabi-objcopy',['-O','binary',name+'.elf',name+'.bin']);
}
assert.deepEqual(readFileSync(join(lab,'lto.bin')),readFileSync(join(lab,'debug.bin')));
put('freestanding.cpp','struct Block{char bytes[1024];};void copy(Block* to,const Block* from){*to=*from;}\n');compile('freestanding.cpp','freestanding.o',['-ffreestanding','-O2']);result.freestanding=run('arm-none-eabi-nm',['-u','freestanding.o']);assert.match(result.freestanding,/memcpy/);
const macros=run(gcc,['-ffreestanding','-dM','-E','-x','c++','-'],{input:''});assert.match(macros,/#define __STDC_HOSTED__ 0/);
run(clang,['-std=c++17','-Wall','-Wextra','-Werror','-fsanitize=address,undefined','-fno-sanitize-recover=all','heap-window.cpp','-o','heap-window']);result.heap=run(join(lab,'heap-window'),[]);
put('casts.cpp',`#include <cassert>
struct Left{virtual ~Left()=default;};struct Right{virtual ~Right()=default;};struct Both:Left,Right{};
int main(){Both b;Right* r=&b;assert(dynamic_cast<void*>(r)==static_cast<void*>(&b));assert(dynamic_cast<Right*>(&b)==r);}
`);run(clang,['-std=c++17','-fno-rtti','-fsanitize=address,undefined','casts.cpp','-o','casts']);run(join(lab,'casts'),[]);
put('lifetime.cpp',`#include <cstdio>
struct Tracker{Tracker(){std::puts("CTOR");}~Tracker(){std::puts("DTOR");}} tracker;
int main(){std::puts("MAIN");}
`);
result.lifetime={};for(const [name,flags] of [['default',[]],['plain',['-fno-use-cxa-atexit']],['nodtor',['-fno-c++-static-destructors']]]){run(clang,['-std=c++17',...flags,'lifetime.cpp','-o','lifetime-'+name]);const out=run(join(lab,'lifetime-'+name),[]);assert.equal(out,name==='nodtor'?'CTOR\nMAIN\n':'CTOR\nMAIN\nDTOR\n');result.lifetime[name]=out;}
put('at.cpp',`#include <vector>
#include <exception>
#include <cstdlib>
#include <cstdio>
int main(){std::set_terminate([]{std::puts("TERMINATE");std::fflush(stdout);std::_Exit(86);});std::vector<int> v(3);return v.at(5);}
`);run('g++-16',['-std=c++17','-fno-exceptions','at.cpp','-o','at']);result.at=run(join(lab,'at'),[],{exitCode:86});assert.match(result.at,/TERMINATE/);
put('allocation.cpp',`#include <functional>
#include <memory>
#include <cstdio>
#include <cstdlib>
#include <new>
#include <cassert>
static unsigned calls;
void* operator new(std::size_t n){++calls;if(void* p=std::malloc(n?n:1))return p;throw std::bad_alloc();}
void operator delete(void* p)noexcept{std::free(p);}void operator delete(void* p,std::size_t)noexcept{std::free(p);}
template<class F>unsigned count(F f){calls=0;std::function<long()> fn(f);assert(fn()==42);return calls;}
int main(){long a=20,b=22;struct Big{long a,b,c;}big{10,12,20};auto n=count([]{return 42L;});auto s=count([a,b]{return a+b;});auto l=count([big]{return big.a+big.b+big.c;});assert(n==0&&s==0&&l==1);std::printf("function size=%zu allocation calls=%u/%u/%u\\n",sizeof(std::function<long()>),n,s,l);calls=0;{auto p=std::shared_ptr<int>(new int(1));assert(*p==1);}unsigned separate=calls;calls=0;{auto p=std::make_shared<int>(1);assert(*p==1);}assert(separate==2&&calls==1);std::printf("shared allocation calls=%u/%u\\n",separate,calls);}
`);run('g++-16',['-std=c++17','-O0','-Wall','-Wextra','-Werror','allocation.cpp','-o','allocation']);result.allocation=run(join(lab,'allocation'),[]);
writeFileSync(join(lab,'runtime-results.json'),JSON.stringify(result,null,2)+'\n');console.log('PASS ARM exception/RTTI/registration/width helpers, six optimization levels, GC/LTO/debug images, freestanding memcpy dependency, native ASan/UBSan heap/casts, lifetime, hosted terminate and allocation counts');
}
// A separate Cortex-M fixture executes actual article arithmetic against the real libgcc.
put('guest.ld',`ENTRY(Reset_Handler)
MEMORY { FLASH(rx): ORIGIN = 0, LENGTH = 256K
 RAM(rwx): ORIGIN = 0x20000000, LENGTH = 16K }
SECTIONS { .vectors : { KEEP(*(.vectors)) } > FLASH
 .text : { *(.text*) *(.rodata*) } > FLASH
 .data : { _sdata = .; *(.data*) _edata = .; } > RAM AT> FLASH
 _sidata = LOADADDR(.data);
 .bss (NOLOAD) : { _sbss = .; *(.bss*) *(COMMON) _ebss = .; } > RAM
 .ARM.exidx : { *(.ARM.exidx*) } > FLASH }
`);
put('guest.cpp',`extern "C" {extern unsigned _sidata,_sdata,_edata,_sbss,_ebss;void Reset_Handler();}
using U=unsigned;using Fn=void(*)();
extern "C" void* memcpy(void* dst,const void* src,__SIZE_TYPE__ n){auto d=static_cast<volatile unsigned char*>(dst);auto s=static_cast<const volatile unsigned char*>(src);for(__SIZE_TYPE__ i=0;i<n;++i)d[i]=s[i];return dst;}
__attribute__((section(".vectors"),used)) Fn vectors[]={reinterpret_cast<Fn>(0x20004000u),Reset_Handler};
static void semi(U op,void* arg){register U r0 asm("r0")=op;register void* r1 asm("r1")=arg;asm volatile("bkpt 0xab" : "+r"(r0) : "r"(r1) : "memory");}
[[noreturn]]static void done(U code){U args[]={0x20026,code};semi(0x20,args);for(;;){}}
unsigned long divide32(unsigned long,unsigned long);unsigned long long divide64(unsigned long long,unsigned long long);float multiply(float,float);
extern "C" void Reset_Handler(){auto src=&_sidata;for(auto dst=&_sdata;dst<&_edata;)*dst++=*src++;for(auto dst=&_sbss;dst<&_ebss;)*dst++=0;
 if(divide32(123456789u,37u)!=3336669u||divide64(0xfedcba9876543210ULL,12345ULL)!=1487627261603326ULL||multiply(1.5f,2.0f)!=3.0f)done(1);
 char msg[]="PASS actual ARM article divide32/divide64/float helpers\\n";semi(4,msg);done(0);}
`);
for(const [cpu,machine] of [['cortex-m0','microbit'],['cortex-m3','mps2-an385']]){
 const flags=['-mcpu='+cpu,'-mthumb','-std=c++17','-Os','-ffreestanding','-fno-exceptions','-fno-rtti','-ffunction-sections','-fdata-sections'];
 run(gcc,[...flags,'-nostdlib','-T','guest.ld','-Wl,--gc-sections','guest.cpp','widths.cpp','-lgcc','-o','guest-'+cpu+'.elf']);
 if(process.argv.includes('--guest')||process.argv.includes('--guest-only')){const out=run('qemu-system-arm',['-machine',machine,'-nographic','-monitor','none','-nic','none','-semihosting-config','enable=on,target=native','-kernel','guest-'+cpu+'.elf']);const record=JSON.parse(readFileSync(join(lab,(process.argv.includes('--guest-only')?'guest-':'host-')+String(sequence).padStart(3,'0')+'-command.json'),'utf8'));assert.match(record.stdout+record.stderr,/PASS actual ARM article divide32\/divide64\/float helpers/);console.log(record.stdout+record.stderr);}
}
