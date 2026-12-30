#!/usr/bin/env node
import assert from 'node:assert/strict';import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';import {spawnSync} from 'node:child_process';import {join,resolve} from 'node:path';
const lab=resolve(process.env.CPP_LINKER_WORK??'/private/tmp/embedded-cpp-review-20261201/part1-07-part2-01');mkdirSync(lab,{recursive:true});const root='src/content/blog/embedded/embedded-cpp/';const a=readFileSync(root+'part1-07-linker-scripts.md','utf8'),r=readFileSync(root+'part2-01-raii-basics.md','utf8');const put=(n,s)=>writeFileSync(join(lab,n),s);let seq=0;
function block(t,name){const b=[...t.matchAll(/^```[^\n]*title="([^"]+)"\n([\s\S]*?)^```/gm)].find(x=>x[1]===name);assert(b,name);return b[2];}
function klass(name){const start=r.indexOf('class '+name+' {');assert(start>=0);const end=r.indexOf('\n};',start)+3;return r.slice(start,end);}
function run(command,args,{reject}={}){const p=spawnSync(command,args,{cwd:lab,encoding:'utf8',timeout:30000});const out=(p.stdout??'')+(p.stderr??'');put('contract-'+String(++seq).padStart(3,'0')+'.json',JSON.stringify({command,args,status:p.status,signal:p.signal,stdout:p.stdout,stderr:p.stderr},null,2)+'\n');assert(!p.error,p.error?.message);if(reject){assert.notEqual(p.status,0,out);assert.match(out,reject);}else assert.equal(p.status,0,out);return out;}
put('memory.ld',block(a,'memory.ld'));
// Fixtures for memory.ld: the post itself traces main.cpp/scale.h, these exercise .dma, .ccmram and a vtable.
put('placement.cpp',`extern "C" {
__attribute__((section(".dma"), used, aligned(4))) unsigned char dma_buffer[4096];
__attribute__((section(".ccmram"), used, aligned(8))) unsigned char cpu_scratch[4096];
}
struct Sensor {
    virtual int read();
};
int Sensor::read() { return 42; }
Sensor sensor;
extern "C" int read_sensor() { return sensor.read(); }
`);
put('start.cpp',`#include <stdint.h>
extern "C" {
extern uint32_t _sidata, _sdata, _edata, _sbss, _ebss, _estack;
extern void (*__init_array_start[])(void);
extern void (*__init_array_end[])(void);
int read_sensor();
int counter = 42;
void Reset_Handler(void) {
  for (uint32_t *s = &_sidata, *d = &_sdata; d < &_edata;) *d++ = *s++;
  for (uint32_t *d = &_sbss; d < &_ebss;) *d++ = 0;
  for (auto* f = __init_array_start; f < __init_array_end; ++f) (*f)();
  counter += read_sensor();
  for (;;) {}
}
__attribute__((section(".isr_vector"), used)) const void* const vectors[2] = {&_estack, (const void*)Reset_Handler};
}
`);const flags=['-mcpu=cortex-m4','-mthumb','-std=c++17','-Os','-ffreestanding','-fno-exceptions','-fno-rtti'];
function link(ld,out,extra=[],reject){return run('arm-none-eabi-g++',[...flags,...extra,'-nostdlib','-T',ld,'start.cpp','placement.cpp','-lgcc','-Wl,-Map='+out+'.map','-o',out+'.elf'],{reject});}
link('memory.ld','placement');const headers=run('arm-none-eabi-readelf',['-lW','placement.elf']);assert.match(headers,/0x20000000 0x0800/);const symbols=run('arm-none-eabi-nm',['-S','placement.elf']);assert.match(symbols,/20000008.*dma_buffer/);assert.match(symbols,/10000000.*cpu_scratch/);
put('small.ld',readFileSync(join(lab,'memory.ld'),'utf8').replace('LENGTH = 128K','LENGTH = 4K'));link('small.ld','overflow',[],/overflow|will not fit/);
put('no-stack.ld',readFileSync(join(lab,'memory.ld'),'utf8').replace(/^_estack = .*;$/m,''));link('no-stack.ld','no-stack',[],/_estack/);
put('no-at.ld',readFileSync(join(lab,'memory.ld'),'utf8').replace('>RAM AT >FLASH','>RAM'));link('no-at.ld','no-at');const noAt=run('arm-none-eabi-readelf',['-lW','no-at.elf']);assert.match(noAt,/0x20000000 0x20000000/);put('lma-check.log',headers+'\nNO AT\n'+noAt+'\nGap computed from addresses, no 400MB binary generated.\n');
link('memory.ld','gc',['-ffunction-sections','-fdata-sections','-Wl,--gc-sections']);const gc=run('arm-none-eabi-nm',['gc.elf']);assert.doesNotMatch(gc,/dma_buffer|cpu_scratch/); // used emits input; absent references do not retain output.
put('raii-contract.cpp',`#include <cassert>\n#include <utility>\n#include <type_traits>\nstruct Pool{int count=0;void free(void* p){assert(p);++count;}};\n${klass('PoolHandle')}\nstruct ThrowingMember{~ThrowingMember()noexcept(false){throw 7;}};struct Owner{ThrowingMember member;};static_assert(!std::is_nothrow_destructible_v<Owner>);\nint main(){Pool p;int x=0,y=0;{PoolHandle a(&p,&x),b(&p,&y);b=std::move(a);assert(p.count==1&&a.get()==nullptr&&b.get()==&x);b=std::move(b);assert(p.count==1);}assert(p.count==2);bool caught=false;try{Owner o;}catch(int e){caught=e==7;}assert(caught);}\n`);run('clang++',['-std=c++17','-fsanitize=address,undefined','-fno-sanitize-recover=all','raii-contract.cpp','-o','raii-contract']);run(join(lab,'raii-contract'),[]);
put('exit-contract.cpp',`#include <cstdio>\n#include <cstdlib>\nstruct Static{~Static(){std::puts("STATIC");}} global;struct Auto{~Auto(){std::puts("AUTO");}};int main(int n,char**v){Auto a;if(n>1){if(v[1][0]=='e')std::exit(0);else std::_Exit(0);}return 0;}\n`);run('clang++',['-std=c++17','exit-contract.cpp','-o','exit-contract']);assert.equal(run(join(lab,'exit-contract'),[]),'AUTO\nSTATIC\n');assert.equal(run(join(lab,'exit-contract'),['exit']),'STATIC\n');assert.equal(run(join(lab,'exit-contract'),['_Exit']),'');
console.log('PASS real placement/NOLOAD/LMA, RAM overflow and undefined stack rejection; used does not retain unreferenced buffers; actual PoolHandle move/self-move; conditional destructor noexcept; return/exit/_Exit cleanup boundaries');
