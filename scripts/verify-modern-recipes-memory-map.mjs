import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync,copyFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {join,resolve} from 'node:path';

const work=resolve(process.env.MODERN_MAP_WORK??`/private/tmp/modern-memory-map-20261202/run-${Date.now()}`);
mkdirSync(work,{recursive:true});
const file='src/content/blog/embedded/modern-recipes/part2-05-arm-memory-map.md';
const source=readFileSync(file,'utf8');
const blocks=lang=>[...source.matchAll(new RegExp('^```'+lang+'\\n([\\s\\S]*?)^```','gm'))].map(m=>m[1]);
const extract=(lang,needle)=>{const b=blocks(lang).find(s=>s.includes(needle));assert.ok(b,needle);return b;};
const write=(file,text)=>writeFileSync(join(work,file),text), read=file=>readFileSync(join(work,file),'utf8');
const commands=[];
function run(args,markers=[],expected=0){
 const r=spawnSync(args[0],args.slice(1),{cwd:work,encoding:'utf8',timeout:30000,maxBuffer:8*1024*1024});
 const output=(r.stdout??'')+(r.stderr??'');commands.push({command:args,status:r.status,signal:r.signal,expectedStatus:expected,output});
 write('commands.json',JSON.stringify(commands,null,2)+'\n');assert.equal(r.status,expected,output);for(const m of markers)assert.ok(output.includes(m),m+'\n'+output);return output;
}
run(['arm-none-eabi-gcc','--version']);run(['qemu-system-arm','--version']);
write('stores.c',extract('c','void send_plain'));
run(['arm-none-eabi-gcc','-mcpu=cortex-m4','-mthumb','-O2','-ffreestanding','-S','stores.c','-o','stores.s']);
const assembly=read('stores.s'), asmfn=name=>assembly.split(name+':')[1].split('.size')[0];
assert.equal((asmfn('fill').match(/\bstrh\b/g)??[]).length,1);
assert.equal((asmfn('send_plain').match(/\bstr\b/g)??[]).length,1);
assert.equal((asmfn('send_volatile').match(/\bstr\b/g)??[]).length,2);
const bitband=extract('c','#define BITBAND_SRAM').split('\n').filter(l=>!l.startsWith('*BITBAND_SRAM')).join('\n');
write('bitband.h',bitband);
write('address-check.c',String.raw`#include <stdint.h>
#include <stdio.h>
#include "bitband.h"
int main(void){unsigned n=0;for(unsigned a=0;a<1048576;a+=65535)for(unsigned b=0;b<8;b++){
 uintptr_t got=(uintptr_t)BITBAND_SRAM(0x20000000U+a,b + 0U);
 if(got!=0x22000000ULL+(uint64_t)a*32+b*4)return 1;n++;}
 if((uintptr_t)BITBAND_SRAM(0x200fffffU,7U)!=0x23fffffcU)return 2;
 printf("ALIAS_ADDRESS_PASS cases=%u\n",n+1);return 0;}
`);
run(['clang','-std=c11','-O1','-fsanitize=address,undefined','address-check.c','-o','address-check']);
run(['./address-check'],['ALIAS_ADDRESS_PASS cases=137']);
const previous=readFileSync('/private/tmp/modern-memory-map-20261202/before/part2-05-arm-memory-map.md','utf8');
const beforeMacro=[...previous.matchAll(/^```c\n([\s\S]*?)^```/gm)].find(m=>m[1].includes('#define BITBAND_SRAM'))[1].split('\n').filter(l=>!l.startsWith('*BITBAND_SRAM')).join('\n');
write('before-bitband.h',beforeMacro);
write('before-address-check.c',read('address-check.c').replace('"bitband.h"','"before-bitband.h"'));
run(['clang','-std=c11','-O1','-fsanitize=address,undefined','before-address-check.c','-o','before-address-check']);
run(['./before-address-check'],[],1);

const core='/private/tmp/modern-lvds-cortex-20261202/deps/CMSIS_6-69b5aa3/CMSIS/Core/Include';
const device=cpu=>`typedef enum {NonMaskableInt_IRQn=-14,HardFault_IRQn=-13,MemoryManagement_IRQn=-12,BusFault_IRQn=-11,UsageFault_IRQn=-10,SVCall_IRQn=-5,PendSV_IRQn=-2,SysTick_IRQn=-1,Test_IRQn=0} IRQn_Type;\n#define __MPU_PRESENT 1U\n#define __FPU_PRESENT 0U\n#define __NVIC_PRIO_BITS 3U\n#define __Vendor_SysTickConfig 0U\n#define __ICACHE_PRESENT 0U\n#define __DCACHE_PRESENT 0U\n#include "core_cm${cpu}.h"\n`;
write('device4.h',device(4));write('device7.h',device(7));
write('link.ld',`ENTRY(Reset_Handler)
MEMORY { FLASH (rx) : ORIGIN = 0, LENGTH = 256K
 RAM (rwx) : ORIGIN = 0x20000000, LENGTH = 64K }
SECTIONS { .vectors : { KEEP(*(.vectors)) } >FLASH
 .text : { *(.text*) *(.rodata*) } >FLASH
 .data : { _sdata = .; *(.data*) _edata = .; } >RAM AT>FLASH
 _sidata = LOADADDR(.data);
 .bss (NOLOAD) : { _sbss = .; *(.bss*) *(COMMON) _ebss = .; } >RAM }
`);
const io=readFileSync('/private/tmp/modern-gpio-uart-spi-20261202/final/io.c','utf8');
write('io.c',io.replace('__attribute__((section(".vectors"),used))const void*vectors[]={(void*)0x20010000,Reset_Handler};',String.raw`void HardFault_Handler(void){pr("UNEXPECTED_HARDFAULT\n");uint32_t a[]={0x20026u,8};sh(0x20,a);for(;;){}}
__attribute__((section(".vectors"),used))const void*vectors[]={(void*)0x20010000,Reset_Handler,0,HardFault_Handler};`));
write('bb.c',String.raw`#include <stdint.h>
#include "bitband.h"
void pr(const char*,...);
int main(void){volatile uint32_t *p=(volatile uint32_t*)0x20008000U;for(unsigned b=0;b<32;b++){
 *p=0xaaaaaaaaU;uint32_t old=*p;uintptr_t byte=(uintptr_t)p+b/8;
 *BITBAND_SRAM(byte,b%8)=1U; if(*p!=(old|(1U<<b)))return 1;
 if(*BITBAND_SRAM(byte,b%8)!=1U)return 2;
 *BITBAND_SRAM(byte,b%8)=0U;if(*p!=((old|(1U<<b))&~(1U<<b)))return 3;}
 *p=0;uint32_t snapshot=*p;*BITBAND_SRAM((uintptr_t)p,3)=1;*p=snapshot|16;
 if(*p!=16)return 4;
 pr("BITBAND_PASS bits=32 mixed_rmw_lost_bit=1\n");return 0;}
`);
const build=(cpu,main,elf,extra=[])=>run(['arm-none-eabi-gcc','-mcpu=cortex-m'+cpu,'-mthumb','-O2','-ffreestanding','-fno-builtin','-nostdlib','-Wall','-Wextra','-Werror','-I',core,'-T','link.ld',...extra,'io.c',main,'-lgcc','-o',elf]);
const qemu=(machine,elf,markers,exit=0)=>run(['qemu-system-arm','-M',machine,'-kernel',elf,'-display','none','-serial','none','-monitor','none','-nic','none','-semihosting-config','enable=on,target=native'],markers,exit);
for(const [cpu,machine]of [[4,'mps2-an386'],[7,'mps2-an500']]){build(cpu,'bb.c','bb'+cpu+'.elf');qemu(machine,'bb'+cpu+'.elf',['BITBAND_PASS bits=32 mixed_rmw_lost_bit=1']);}
const mpu=extract('c','MPU->RNR');write('mpu-fragment.c',mpu);
write('mpu.c','#include "device7.h"\nvoid pr(const char*,...);\nint main(void){if(MPU->CTRL!=0||(SCB->CCR&SCB_CCR_DC_Msk))return 1;\n'+mpu+String.raw`
 if(MPU->RASR!=0x130c001fU||MPU->CTRL!=5)return 2;
 volatile uint32_t *p=(volatile uint32_t*)0x20020000;*p=0x1234; if(*p!=0x1234)return 3;
 pr("MPU_PASS TYPE=%08x RASR=%08x BUFFER=%08x\n",MPU->TYPE,MPU->RASR,*p);return 0;}
`);
build(7,'mpu.c','mpu.elf');qemu('mps2-an500','mpu.elf',['MPU_PASS TYPE=00001000 RASR=130c001f BUFFER=00001234']);
write('mpu-codegen.txt',run(['arm-none-eabi-objdump','-d','mpu.elf']));
// Link actual article MEMORY/SECTIONS against one initialized object per region.
write('f407.ld',extract('text','MEMORY\n'));
write('placement.c','const unsigned ro=0xabcdef01;unsigned init=0x12345678;unsigned zero;__attribute__((section(".ccmram")))unsigned ccm=0x98765432;void entry(void){zero=init+ccm+ro;}\n');
run(['arm-none-eabi-gcc','-mcpu=cortex-m4','-mthumb','-ffreestanding','-c','placement.c','-o','placement.o']);
run(['arm-none-eabi-ld','-T','f407.ld','placement.o','-o','placement.elf']);
const sections=run(['arm-none-eabi-objdump','-h','placement.elf']);
assert.match(sections,/\.data\s+\S+\s+20000000\s+0800[0-9a-f]+/);assert.match(sections,/\.ccmram\s+\S+\s+10000000/);assert.match(sections,/\.bss\s+\S+\s+2000000[48]/);
write('placement-sections.txt',sections);
write('source-manifest.json',JSON.stringify([{file,sha256:createHash('sha256').update(source).digest('hex')}],null,2)+'\n');
const deps=[join(core,'core_cm7.h'),join(core,'cmsis_gcc.h'),'/private/tmp/modern-memory-map-20261202/deps/DDI0403Ee.pdf','/private/tmp/modern-i2c-adc-dac-20261202/deps/RM0090.pdf','/private/tmp/recipes-mpmc-debug-20261129/cmsis-device-f4-2.6.10/Include/stm32f407xx.h','/private/tmp/recipes-fault-uart-20261129/stm32f4xx-hal-driver-1.8.6/Inc/stm32f4xx_hal.h'];
write('dependency-sha256.json',JSON.stringify(deps.map(file=>({file,sha256:createHash('sha256').update(readFileSync(file)).digest('hex')})),null,2)+'\n');
write('result.json',JSON.stringify({commands:commands.length,expectedNonzero:commands.filter(c=>c.expectedStatus).length,aliasAddressCases:137,qemuBitbandBitsPerModel:32,qemuModels:2,mpuReadback:'0x130c001f',linkerPlacementVerified:true,physicalDma:false,actualCacheCoherency:false},null,2)+'\n');
console.log('PASS memory-map: compiler stores,137 alias addresses, before-macro control,2 QEMU bit-band models,MPU/linker. '+work);
