import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {resolve,join} from 'node:path';
const lab=resolve(process.env.MODERN_BUS_WORK??`/private/tmp/modern-gpio-uart-spi-20261202/test-${Date.now()}`);mkdirSync(lab,{recursive:true});
const root='src/content/blog/embedded/modern-recipes',before='/private/tmp/modern-gpio-uart-spi-20261202/before';
const f4='/private/tmp/recipes-mpmc-debug-20261129/cmsis-device-f4-2.6.10/Include',l4='/private/tmp/recipes-fault-uart-20261129/cmsis-device-l4-1.7.3/Include',h7='/private/tmp/modern-gpio-uart-spi-20261202/deps',core='/private/tmp/recipes-mpmc-debug-20261129/CMSIS_5-5.9.0/CMSIS/Core/Include';
const files=['part1-03-gpio-internals.md','part1-04-uart-hardware.md','part1-05-spi-hardware.md'];
const read=(p,n)=>readFileSync(join(p,n),'utf8'),write=(n,s)=>writeFileSync(join(lab,n),s);
const blocks=s=>[...s.matchAll(/^```([^\n]*)\n([\s\S]*?)^```/gm)];
const snippet=(s,needle)=>{const b=blocks(s).find(b=>b[1]==='c'&&b[2].includes(needle));assert.ok(b,needle);return b[2];};
const records=[];function run(args,matches=[],expected=0,input){const r=spawnSync(args[0],args.slice(1),{cwd:lab,encoding:'utf8',timeout:60000,maxBuffer:8*1024*1024,input});const output=(r.stdout??'')+(r.stderr??'');records.push({command:args,status:r.status,signal:r.signal,expectedStatus:expected,output});write('commands.json',JSON.stringify(records,null,2));assert.equal(r.status,expected,output);for(const m of matches)assert.ok(output.includes(m),m+'\n'+output);return output;}
run(['clang','--version']);run(['arm-none-eabi-gcc','--version']);run(['qemu-system-arm','--version']);
for(const [label,path]of [['before',before],['current',root]]){
 write(label+'-spi.c',snippet(read(path,files[2]),'static void spi1_init'));
 const article=read(path,files[1]);write(label+'-uart.c','void configure_uart(void){\n'+snippet(article,'USART1->BRR =')+snippet(article,'USART1->CR1 &=')+'\n}\n');
}
write('od.c',snippet(read(root,files[0]),'static void sda_init_open_drain'));
const f4header=read(f4,'stm32f407xx.h'),h7header=read(h7,'stm32h743xx.h');
write('masks.h',f4header.split('\n').filter(l=>/^#define\s+(RCC_|SPI_|GPIO_)/.test(l)).join('\n')+'\n'+h7header.split('\n').filter(l=>/^#define\s+USART_(CR1_|CR2_|CR3_|RTOR_)/.test(l)).join('\n'));
mkdirSync(join(lab,'native-include'));write('native-include/stm32f407xx.h','/* Register proxies supplied by model.cpp. */\n');
for(const label of ['before','current'])write('native-'+label+'-spi.c',read(lab,label+'-spi.c').replace(/\(void\)RCC->(\w+)/g,'(void)static_cast<uint32_t>(RCC->$1)'));
write('model.cpp',String.raw`#include <cstdint>
#include <cstdio>
#include <string>
#include <stdexcept>
#include <vector>
#include "masks.h"
struct Timeout{};struct Reg{const char*name;uint32_t value=0;operator uint32_t();Reg&operator=(uint32_t);Reg&operator|=(uint32_t x){return *this=value|x;}template<class T>Reg&operator&=(T x){return *this=uint32_t(value&x);}};
struct Rcc{Reg AHB1ENR{"AHB1ENR"},APB2ENR{"APB2ENR"};}rcc;
struct Gpio{Reg MODER{"MODER"},OTYPER{"OTYPER"},OSPEEDR{"OSPEEDR"},BSRR{"BSRR"},AFR[2]={{"AFR0"},{"AFR1"}};}gpio;
struct Spi{Reg CR1{"SCR1"},SR{"SR"},DR{"DR"};}spi;
struct Uart{Reg CR1{"UCR1"},CR2{"UCR2"},CR3{"UCR3"},BRR{"BRR"},RTOR{"RTOR"};}uart;
#define RCC (&rcc)
#define GPIOA (&gpio)
#define SPI1 (&spi)
#define USART1 (&uart)
static bool selected;static unsigned sent,reads,busy,csEdges;static uint8_t family;static std::string fault;static std::vector<uint8_t> tx;
static void require(bool c,const char*m){if(!c)throw std::runtime_error(m);}
Reg::operator uint32_t(){if(++reads>500)throw Timeout{};
 if(this==&spi.SR){uint32_t v=SPI_SR_TXE|((spi.SR.value)&SPI_SR_RXNE);if(fault=="tx")v&=~SPI_SR_TXE;if(fault=="rx")v&=~SPI_SR_RXNE;if(busy||fault=="busy")v|=SPI_SR_BSY;if(busy&&fault!="busy")--busy;return v;}
 if(this==&spi.DR){spi.SR.value&=~SPI_SR_RXNE;return value;}
 return value;}
Reg&Reg::operator=(uint32_t v){
 if(this==&gpio.BSRR){if(v==GPIO_BSRR_BR4){require(!selected,"nested CS");selected=true;++csEdges;}if(v==GPIO_BSRR_BS4&&selected){require(busy==0,"CS raised before BSY clear");require(sent==4,"JEDEC transaction must be four bytes");selected=false;++csEdges;}}
 if(this==&spi.DR){require(selected,"SPI data without CS");require(spi.CR1.value&SPI_CR1_SPE,"SPI not enabled");tx.push_back(uint8_t(v));require(sent!=0||v==0x9f,"first opcode");const uint8_t reply[]={0,0xef,family,0x16};require(sent<4,"too many transfers");value=reply[sent++];spi.SR.value|=SPI_SR_RXNE;busy=4;return *this;}
 if(this==&uart.CR1&&((v^value)&USART_CR1_FIFOEN))require(!(value&USART_CR1_UE),"FIFOEN changed while UE=1");
 if(this==&uart.CR3&&((v^value)&USART_CR3_OVRDIS))require(!(uart.CR1.value&USART_CR1_UE),"OVRDIS changed while UE=1");
 if(this==&uart.BRR)require(!(uart.CR1.value&USART_CR1_UE),"BRR changed while enabled");
 value=v;return *this;}
#include SPI_SOURCE
#include UART_SOURCE
static void reset(){rcc=Rcc{};gpio=Gpio{};spi=Spi{};uart=Uart{};selected=false;sent=reads=busy=csEdges=0;tx.clear();fault.clear();}
int main(int argc,char**argv){try{std::string group=argc>1?argv[1]:"all";unsigned cases=0;
 if(group=="all"||group=="spi"||group=="spi-pin")for(uint8_t id:{uint8_t(0x40),uint8_t(0x70)}){
  reset();family=id;gpio.OTYPER.value=group=="spi-pin"?0xffff:0;gpio.AFR[0].value=0x12345678;gpio.MODER.value=0xffffffff;spi1_init();
  require(!(gpio.OTYPER.value&0xf0),"SPI pins must be push-pull");require(((gpio.AFR[0].value>>20)&0xfff)==0x555,"AF5");require(((gpio.MODER.value>>8)&0xff)==0xa9,"GPIO modes");
  require(!(spi.CR1.value&(SPI_CR1_CPOL|SPI_CR1_CPHA|SPI_CR1_DFF|SPI_CR1_LSBFIRST)),"mode/word order");require((spi.CR1.value&SPI_CR1_BR)==SPI_CR1_BR_1,"divide by8");
  uint8_t bytes[3];w25q_read_id(bytes);require(bytes[0]==0xef&&bytes[1]==id&&bytes[2]==0x16,"JEDEC bytes");require(csEdges==2&&!selected&&tx==std::vector<uint8_t>({0x9f,0,0,0}),"CS/clock transaction");++cases;
 }
 if(group=="all"||group=="uart")for(unsigned overrun:{0u,1u})for(unsigned seed:{0u,0xa0000000u}){
  reset();uart.CR1.value=USART_CR1_RE;uart.CR3.value=seed|(overrun?USART_CR3_OVRDIS:0);configure_uart();
  require(!(uart.CR3.value&USART_CR3_OVRDIS),"OVRDIS bypasses FIFO");require(uart.BRR.value==556,"rounded BRR");require((uart.CR1.value&(USART_CR1_UE|USART_CR1_RE|USART_CR1_FIFOEN|USART_CR1_RTOIE))==(USART_CR1_UE|USART_CR1_RE|USART_CR1_FIFOEN|USART_CR1_RTOIE),"CR1 configuration");
  require((uart.CR3.value&USART_CR3_RXFTCFG)==(2u<<USART_CR3_RXFTCFG_Pos),"half threshold");require(uart.CR3.value&USART_CR3_RXFTIE,"RXFTIE");require(uart.CR2.value&USART_CR2_RTOEN,"timeout enable");require(uart.RTOR.value==20,"20 bit timeout");require((uart.CR3.value&0xe0000000u)==seed,"TX threshold preservation");++cases;
 }
 if(group=="all")for(const char*f:{"tx","rx","busy"}){reset();family=0x40;spi1_init();fault=f;bool stopped=false;try{uint8_t id[3];w25q_read_id(id);}catch(Timeout&){stopped=true;}require(stopped&&selected,"fault must stop without releasing active CS");++cases;}
 printf("BUS_MODEL_PASS cases=%u group=%s\n",cases,group.c_str());return 0;
 }catch(const std::exception&e){fprintf(stderr,"BUS_INVARIANT: %s\n",e.what());return 1;}}
`);
for(const label of ['before','current'])run(['clang++','-std=c++20','-O1','-g','-Wall','-Wextra','-Werror','-fsanitize=undefined','-I','native-include','-DSPI_SOURCE="native-'+label+'-spi.c"','-DUART_SOURCE="'+label+'-uart.c"','model.cpp','-o',label+'-model']);
run(['./before-model','spi'],['CS raised before BSY clear'],1);run(['./before-model','spi-pin'],['SPI pins must be push-pull'],1);run(['./before-model','uart'],['OVRDIS bypasses FIFO'],1);run(['./current-model'],['BUS_MODEL_PASS cases=9']);
write('numeric.mjs',String.raw`import assert from 'node:assert/strict';import{writeFileSync}from'node:fs';
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-9,a+' != '+b);const rows=[];
const rmin=(3.3-.4)/.003;close(rmin,966.6666666666666);
for(const tr of [1000e-9,300e-9])for(const cap of [50e-12,100e-12,200e-12,400e-12]){const rmax=tr/(.8473*cap);rows.push({tr,cap,rmin,rmax,feasible:rmin<=rmax});}
assert.ok(!rows.at(-1).feasible);assert.ok((3.3-.6)/.006<rows.at(-1).rmax);
for(const r of [30000,40000,50000])assert.ok(.8473*r*50e-12>1000e-9);
const brr=[9600,115200,921600,3000000].map(baud=>{const div=Math.round(64000000/baud);return{baud,div,errorPercent:(64000000/div/baud-1)*100,frameUs:1e6*10/baud,kiBSeconds:1024*10/baud};});assert.deepEqual(brr.map(r=>r.div),[6667,556,69,21]);
const lo=-(.3/64+.02+.0012),hi=.3/64+.01+.0003,narrowLo=-(.3/64+.01+.0012);
const relative={full:(1+hi)/(1+lo)-1,narrow:(1+hi)/(1+narrowLo)-1,driftOnly:1.0103/.9788-1};assert.ok(relative.full>.0333&&relative.narrow<.0333&&relative.narrow>.0303);
for(const mhz of [42,21,10.5])rows.push({mhz,nominalLowNs:500/mhz,nominalReadSetupBudgetNs:500/mhz-6-6.5,read1KiBUs:8224/mhz,payloadMBs:mhz/8});
assert.ok(500/42-12.5<0);assert.ok(500/21-12.5>0);close(8224/10.5,783.2380952380952);close(10.5/8,1.3125);
close(5*20/30,10/3);assert.ok(7.3>5.5);close(10*.1+3.3,4.3);
writeFileSync('numeric-results.json',JSON.stringify({pullups:rows,uart:brr,relativeBaud:relative},null,2));console.log('BUS_NUMERIC_PASS pullup/UART/FIFO/SPI budgets');
`);run(['node','numeric.mjs'],['BUS_NUMERIC_PASS']);
write('io.c',String.raw`#include <stdint.h>
#include <stdarg.h>
static int sh(int op,const void*p){register int r0 __asm("r0")=op;register const void*r1 __asm("r1")=p;__asm volatile("bkpt 0xab":"+r"(r0):"r"(r1):"memory");return r0;}
void pr(const char*f,...){char b[256];unsigned n=0;va_list ap;va_start(ap,f);while(*f&&n<250){if(*f!='%'){b[n++]=*f++;continue;}++f;unsigned width=0;if(*f=='0'){++f;if(*f>='0'&&*f<='9')width=(unsigned)(*f++-'0');}unsigned v=va_arg(ap,unsigned),base=*f=='x'?16:10;char tmp[16];unsigned k=0;do{tmp[k++]="0123456789abcdef"[v%base];v/=base;}while(v);while(k<width)tmp[k++]='0';while(k)b[n++]=tmp[--k];++f;}b[n]=0;va_end(ap);sh(4,b);}
extern uint32_t _sdata,_edata,_sidata,_sbss,_ebss;int main(void);
void Reset_Handler(void){uint32_t*s=&_sidata;for(uint32_t*p=&_sdata;p<&_edata;)*p++=*s++;for(uint32_t*p=&_sbss;p<&_ebss;)*p++=0;uint32_t a[]={0x20026u,(uint32_t)main()};sh(0x20,a);for(;;){}}
__attribute__((section(".vectors"),used))const void*vectors[]={(void*)0x20010000,Reset_Handler};
`);
write('link.ld',`ENTRY(Reset_Handler)
MEMORY {
 FLASH (rx) : ORIGIN = 0x08000000, LENGTH = 1024K
 RAM (rwx) : ORIGIN = 0x20000000, LENGTH = 64K
}
SECTIONS {
 .vectors : { KEEP(*(.vectors)) } > FLASH
 .text : { *(.text*) *(.rodata*) } > FLASH
 .data : { _sdata = .; *(.data*) _edata = .; } > RAM AT > FLASH
 _sidata = LOADADDR(.data);
 .bss (NOLOAD) : { _sbss = .; *(.bss*) *(COMMON) _ebss = .; } > RAM
}
`);
const flags=['-mcpu=cortex-m4','-mthumb','-O1','-ffreestanding','-nostdlib','-I',core,'-Wall','-Wextra','-Werror'];
run(['arm-none-eabi-gcc',...flags,'-DSTM32L475xx','-I',l4,'-T','link.ld','io.c','od.c','-lgcc','-o','od.elf']);
run(['qemu-system-arm','-M','b-l475e-iot01a','-kernel','od.elf','-display','none','-serial','none','-monitor','none','-nic','none','-semihosting-config','enable=on,target=native'],['release -> IDR=1','low     -> IDR=0','floating)','drives HIGH, not low']);
write('h7-build.c','#include "stm32h743xx.h"\n'+read(lab,'current-uart.c'));
run(['arm-none-eabi-gcc','-mcpu=cortex-m7','-mthumb','-O2','-ffreestanding','-I',core,'-I',h7,'-Wall','-Wextra','-Werror','-c','h7-build.c','-o','h7-build.o']);
write('spi-build.c',read(lab,'current-spi.c')+'\nvoid spi_probe(uint8_t id[3]){spi1_init();w25q_read_id(id);}\n');
run(['arm-none-eabi-gcc','-mcpu=cortex-m4','-mthumb','-O2','-ffreestanding','-I',core,'-I',f4,'-Wall','-Wextra','-Werror','-c','spi-build.c','-o','spi-build.o']);
write('spi-qemu.c','#include "stm32f407xx.h"\n#undef SPI1\n#define SPI1 ((SPI_TypeDef*)0x40015400u)\n#include "current-spi.c"\nvoid pr(const char*,...);int main(void){uint8_t id[3];spi1_init();w25q_read_id(id);pr("JEDEC ID: %02x %02x %02x\\n",id[0],id[1],id[2]);return 0;}\n');
run(['arm-none-eabi-gcc',...flags,'-I',f4,'-T','link.ld','io.c','spi-qemu.c','-lgcc','-o','spi.elf']);
const spiProbe=run(['qemu-system-arm','-M','netduinoplus2','-kernel','spi.elf','-display','none','-serial','none','-monitor','none','-nic','none','-semihosting-config','enable=on,target=native','-device','w25q32,bus=ssi','-trace','m25p80_command_decoded'],['new command:0x9f','JEDEC ID:']);
assert.ok(spiProbe.includes('JEDEC ID: 16 00 00')||spiProbe.includes('JEDEC ID: ef 40 16'),'unexpected SPI model response: '+spiProbe);
write('spi-model-observation.json',JSON.stringify({physicalSpi1AddressTested:false,remappedAddress:'0x40015400',actualOutput:spiProbe,correctJedecId:spiProbe.includes('JEDEC ID: ef 40 16'),csWiringModeled:false},null,2));
write('source-manifest.json',JSON.stringify(files.map(file=>({file:join(root,file),sha256:createHash('sha256').update(read(root,file)).digest('hex')})),null,2));
write('dependency-sha256.json',JSON.stringify([join(f4,'stm32f407xx.h'),join(l4,'stm32l475xx.h'),join(h7,'stm32h743xx.h'),join(h7,'system_stm32h7xx.h')].map(file=>({file,sha256:createHash('sha256').update(readFileSync(file)).digest('hex')})),null,2));
console.log('PASS bus examples; native protocol model9, numeric budgets, ARM headers, L4 GPIO and F4 SPI model observations. Evidence: '+lab);
