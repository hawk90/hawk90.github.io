import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync,writeFileSync,mkdirSync,readdirSync,existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {join,resolve} from 'node:path';
const lab=resolve(process.env.MODERN_SIGNAL_WORK??'/private/tmp/modern-foundations-20261202/host');mkdirSync(lab,{recursive:true});
const dir='src/content/blog/embedded/modern-recipes',before=process.env.MODERN_SIGNAL_BEFORE??'/private/tmp/modern-foundations-20261202/before';
const device=resolve(process.env.MODERN_SIGNAL_DEVICE??'/private/tmp/recipes-mpmc-debug-20261129/cmsis-device-f4-2.6.10');
const cmsis=resolve(process.env.MODERN_SIGNAL_CMSIS??'/private/tmp/recipes-mpmc-debug-20261129/CMSIS_5-5.9.0');
const blocks=s=>[...s.matchAll(/^```([^\n]*)\n([\s\S]*?)^```/gm)];
const read=(p,n)=>readFileSync(join(p,n),'utf8');
const digital=read(dir,'part1-01-digital-signal-basics.md'),clock=read(dir,'part1-02-clock-timing.md');
const body=(s,needle)=>{const b=blocks(s).find(b=>b[2].includes(needle));assert.ok(b,needle);return b[2];};
const write=(n,s)=>writeFileSync(join(lab,n),s);
const records=[];
function run(args,matches=[],expected=0){const r=spawnSync(args[0],args.slice(1),{cwd:lab,encoding:'utf8',timeout:90000});const output=(r.stdout??'')+(r.stderr??'');records.push({command:args,status:r.status,signal:r.signal,expectedStatus:expected,output});write('commands.json',JSON.stringify(records,null,2));assert.equal(r.status,expected,output);for(const m of matches)assert.ok(output.includes(m),m+'\n'+output);return output;}
run(['clang','--version']);run(['arm-none-eabi-gcc','--version']);run(['qemu-system-arm','--version']);
const files=readdirSync(dir).filter(n=>n.endsWith('.md')).map(file=>{const s=read(dir,file);return{file,series:s.match(/^series: "([^"]+)"/m)?.[1],order:Number(s.match(/^seriesOrder: (\d+)/m)?.[1]),draft:/^draft: true$/m.test(s)};});
assert.equal(files.length,153);assert.ok(files.every(f=>f.series==='Modern Embedded Recipes'&&!f.draft));assert.deepEqual(files.map(f=>f.order).sort((a,b)=>a-b),Array.from({length:153},(_,i)=>i));
const parts=Array.from({length:12},(_,i)=>({part:i+1,files:files.filter(f=>f.file.startsWith('part'+(i+1)+'-'))}));assert.deepEqual(parts.map(p=>p.files.length),[12,10,12,14,14,12,14,12,10,12,17,13]);write('inventory.json',JSON.stringify({documents:files.length,recipes:files.length-1,parts},null,2));
// HAL macro kept here; the post shows only the resulting table.
write('baud.c',String.raw`#include <stdio.h>
#include <stdint.h>
/* stm32f4xx_hal_uart.h, HAL v1.8.6, lines 860-868 */
#define UART_DIV_SAMPLING16(_PCLK_, _BAUD_)            ((uint32_t)((((uint64_t)(_PCLK_))*25U)/(4U*((uint64_t)(_BAUD_)))))
#define UART_DIVMANT_SAMPLING16(_PCLK_, _BAUD_)        (UART_DIV_SAMPLING16((_PCLK_), (_BAUD_))/100U)
#define UART_DIVFRAQ_SAMPLING16(_PCLK_, _BAUD_)        ((((UART_DIV_SAMPLING16((_PCLK_), (_BAUD_)) - (UART_DIVMANT_SAMPLING16((_PCLK_), (_BAUD_)) * 100U)) * 16U)\
                                                         + 50U) / 100U)
/* UART BRR = mantissa + overflow + fraction
            = (UART DIVMANT << 4) + (UART DIVFRAQ & 0xF0) + (UART DIVFRAQ & 0x0FU) */
#define UART_BRR_SAMPLING16(_PCLK_, _BAUD_)            ((UART_DIVMANT_SAMPLING16((_PCLK_), (_BAUD_)) << 4U) + \
                                                        (UART_DIVFRAQ_SAMPLING16((_PCLK_), (_BAUD_)) & 0xF0U) + \
                                                        (UART_DIVFRAQ_SAMPLING16((_PCLK_), (_BAUD_)) & 0x0FU))

int main(void) {
    const uint32_t clks[] = { 8000000, 16000000, 42000000, 84000000 };
    const uint32_t bauds[] = { 9600, 115200 };
    for (unsigned i = 0; i < 4; i++)
        for (unsigned j = 0; j < 2; j++) {
            uint32_t brr = UART_BRR_SAMPLING16(clks[i], bauds[j]);
            double actual = (double)clks[i] / brr;   /* BRR = 16 x USARTDIV */
            printf("PCLK=%8u baud=%6u BRR=0x%04x (%5u) actual=%10.2f err=%+.3f%%\n",
                   clks[i], bauds[j], brr, brr, actual, 100.0 * (actual / bauds[j] - 1));
        }
    return 0;
}
`);
run(['clang','-std=c11','-O2','-Wall','-Wextra','-Werror','-fsanitize=undefined','baud.c','-o','baud']);const baud=run(['./baud'],['0x0341','0x008b','0x016c','0x02d9']);assert.equal(baud.trim().split('\n').length,8);assert.deepEqual([...baud.matchAll(/\(\s*(\d+)\)/g)].map(m=>Number(m[1])),[833,69,1667,139,4375,364,8750,729]);
for(const m of baud.matchAll(/PCLK=\s*(\d+) baud=115200 BRR=0x\w+ \(\s*(\d+)\) actual=\s*([\d.]+) err=([+-][\d.]+)%/g)){const row=`| ${m[1]/1e6} MHz | ${m[2]} | ${Math.round(m[3]).toLocaleString('en-US')} | ${Number(m[4])<0?'−':'+'}${Math.abs(m[4]).toFixed(2)}% |`;assert.ok(clock.includes(row),row);}
write('seen.py',body(clock,'def receive(data, baud)'));{const out=run(['python3','seen.py']);assert.ok(clock.includes(out),'seen.py output differs from the post');}
write('numeric.py',`import math,json\n${body(digital,'def bounce(')}\n`+String.raw`
checks=[]
def close(a,b):assert math.isclose(a,b,rel_tol=1e-10,abs_tol=1e-10),(a,b)
close(2.4-2,.4);close(.8-.4,.4);close(3.3-.2-2,1.1);close(.8-.1,.7);close(.8-.55,.25)
for rs,initial in [(10,5.5),(25,4.4),(50,3.3)]:
 gs,rows=bounce(3.3,rs,50,100);close(rows[0][1],initial);close(rows[-1][1],3.3)
 checks.append({'sourceOhms':rs,'gamma':gs,'firstLoad':rows[0][1],'lastLoad':rows[-1][1]})
close(bounce(3.3,10+40,50)[1][0][1],3.3)
close(bounce(3.3,0,50,2)[1][0][1],6.6);close(bounce(3.3,0,50,2)[1][1][1],0)
assert bounce(3.3,50,50,0)[1]==[]
for bw,expected in [(100e6,math.sqrt(25+12.25)),(350e6,math.sqrt(26))]:
 scope=0.35/bw*1e9;measured=math.hypot(5,scope);close(measured,expected)
close((math.sqrt(1+1/9)-1)*100,5.40925533894598);close((math.sqrt(1+1/25)-1)*100,1.9803902718557)
for eps in [3,4,4.3]:checks.append({'eps':eps,'skewNs':math.sqrt(eps)/299792458*.05*1e9})
close(8e6/8*336/2,168e6);close(8e6/8*336/7,48e6);close(168e6/4,42e6);close(168e6/2,84e6)
for D in [7,8,9]:
 rs=(D+1)*16/(15+D*16+8);rf=(D+2)*16/((D+1)*16+9);assert rs<1<rf
close(2*(13-5),16)
# Exact relative baud bounds; equal oscillator errors cancel.
close((1+.01)/(1+.01),1);assert (1+.02)/(1-.02)>1.04
assert (1-.08)<1-.0333 and (1+.01)*(16e6/139/115200)<1.0333
close(25/8,3.125);close(168/16,10.5);close(115200/3.125,36864);assert round(42e6/1139)==36874
assert math.isclose(10000/100e6,100e-6)
json.dump({'checks':checks,'gaussianRiseModel3to1Percent':(math.sqrt(1+1/9)-1)*100,'uartOpposite2PercentRelative':(1+.02)/(1-.02)-1},open('numeric-results.json','w'),indent=2)
print('NUMERIC_PASS noise/bounce/rise/skew/PLL/UART/load-capacitance')
`);
run(['python3','numeric.py'],['NUMERIC_PASS']);
// The pre-fix versions are only checked when a copy is supplied.
const versions=existsSync(join(before,'part1-02-clock-timing.md'))?[['before',before],['current',dir]]:[['current',dir]];
for(const [label,root]of versions) {
 write(label+'-speed.c',body(read(root,'part1-01-digital-signal-basics.md'),'void gpio_speed_test('));
 write(label+'-clock.c',body(read(root,'part1-02-clock-timing.md'),'void clock_168mhz('));
 // A C++ proxy object needs an explicit conversion for C's discarded volatile load.
 for(const name of ['speed','clock'])write('native-'+label+'-'+name+'.c',read(lab,label+'-'+name+'.c').replace(/\(void\)RCC->(\w+)/g,'(void)static_cast<uint32_t>(RCC->$1)'));
}
const header=readFileSync(join(device,'Include/stm32f407xx.h'),'utf8');
// Use the actual CMSIS constants in a native proxy-register model; no ARM core
// intrinsics are executed on the host. Numeric dependencies are retained.
const defs=header.split('\n').filter(l=>/^#define\s+(RCC_|FLASH_ACR_|PWR_CR_VOS)/.test(l)).join('\n');write('device-masks.h',defs+'\n');
mkdirSync(join(lab,'model-include'),{recursive:true});write('model-include/stm32f4xx.h','/* Native proxy supplies register objects; ARM build uses actual CMSIS. */\n');
const systemSource=join(device,'Source/Templates/system_stm32f4xx.c');
const systemText=readFileSync(systemSource,'utf8');
const update=systemText.match(/void SystemCoreClockUpdate\(void\)\n\{[\s\S]*?^\}/m);assert.ok(update);
write('cmsis-clock-update.inc',`#ifndef HSE_VALUE
#define HSE_VALUE 25000000U
#endif
#define HSI_VALUE 16000000U
uint32_t SystemCoreClock=16000000;
${systemText.match(/^const uint8_t AHBPrescTable[^\n]+/m)[0]}
${update[0].replace('SystemCoreClockUpdate','CmsisClockUpdate')}
`);
write('model.cpp',String.raw`#include <cstdint>
#include <cstdio>
#include <stdexcept>
#include <string>
#include <vector>
#include "device-masks.h"
struct Done{};struct Timeout{};
struct Reg{const char* name;uint32_t value=0;operator uint32_t();Reg& operator=(uint32_t);Reg& operator|=(uint32_t x){return *this=value|x;}template<class T> Reg& operator&=(T x){return *this=static_cast<uint32_t>(value&x);}};
struct Rcc{Reg CR{"CR"},CFGR{"CFGR"},PLLCFGR{"PLLCFGR"},AHB1ENR{"AHB1ENR"},APB1ENR{"APB1ENR"};}rcc;
struct Gpio{Reg MODER{"MODER"},OSPEEDR{"OSPEEDR"},OTYPER{"OTYPER"},BSRR{"BSRR"};}gpioa,gpioc;
struct Pwr{Reg CR{"PWR"};}pwr;struct Flash{Reg ACR{"ACR"};}flash;
#define RCC (&rcc)
#define GPIOA (&gpioa)
#define GPIOC (&gpioc)
#define PWR (&pwr)
#define FLASH (&flash)
static int reads,writes,updates;static bool clockReadback;static std::string fault;static std::vector<std::string> trace;
static void require(bool c,const char* m){if(!c)throw std::runtime_error(m);}
Reg::operator uint32_t(){
 if(++reads>500)throw Timeout{};
 if(this==&rcc.AHB1ENR)clockReadback=true;
 if(this==&rcc.CR){
  if(value&RCC_CR_HSION){if(fault!="hsi")value|=RCC_CR_HSIRDY;}else value&=~RCC_CR_HSIRDY;
  if(value&RCC_CR_HSEON){if(fault!="hse")value|=RCC_CR_HSERDY;}else value&=~RCC_CR_HSERDY;
  if(value&RCC_CR_PLLON){if(fault!="pll")value|=RCC_CR_PLLRDY;}else value&=~RCC_CR_PLLRDY;
 }
 if(this==&rcc.CFGR&&fault!="switch"){
  uint32_t sw=value&RCC_CFGR_SW;bool ready=(sw==RCC_CFGR_SW_HSI&&(rcc.CR.value&RCC_CR_HSIRDY))||(sw==RCC_CFGR_SW_PLL&&(rcc.CR.value&RCC_CR_PLLRDY));
  if(ready)value=(value&~RCC_CFGR_SWS)|(sw<<2);
 }
 return value;
}
Reg& Reg::operator=(uint32_t v){
 trace.push_back(std::string(name)+"="+std::to_string(v));
 if(this==&gpioa.MODER||this==&gpioa.OSPEEDR||this==&gpioa.OTYPER)require((rcc.AHB1ENR.value&RCC_AHB1ENR_GPIOAEN)&&clockReadback,"GPIO configuration before clock readback");
 if(this==&rcc.PLLCFGR)require(!(rcc.CR.value&RCC_CR_PLLON)&&((rcc.CFGR.value&RCC_CFGR_SWS)!=RCC_CFGR_SWS_PLL),"PLLCFGR written with PLL active");
 if(this==&rcc.CFGR&&(v&RCC_CFGR_SW)==RCC_CFGR_SW_PLL){
  require(rcc.CR.value&RCC_CR_PLLRDY,"PLL selected before ready");require((flash.ACR.value&FLASH_ACR_LATENCY)==FLASH_ACR_LATENCY_5WS,"Flash latency not raised before PLL switch");
 }
 value=v;
 if(this==&gpioa.BSRR&&++writes==2)throw Done{};
 return *this;
}
#include "cmsis-clock-update.inc"
void SystemCoreClockUpdate(){++updates;require((rcc.CFGR.value&RCC_CFGR_SWS)==RCC_CFGR_SWS_PLL,"CMSIS clock updated before switch completes");CmsisClockUpdate();}
#include SPEED_SOURCE
#include CLOCK_SOURCE
static void reset(){rcc=Rcc{};gpioa=Gpio{};gpioc=Gpio{};pwr=Pwr{};flash=Flash{};reads=writes=updates=0;clockReadback=false;fault.clear();trace.clear();}
int main(int argc,char**argv){try{
 const std::string group=argc>1?argv[1]:"all";int cases=0;
 if(group=="gpio"||group=="gpio-state"||group=="gpio-mask"||group=="all")for(unsigned i=0;i<4;i++)for(uint32_t speed:{0u,1u,2u,3u,0xffu,0x80000000u}){
  reset();unsigned mode=group=="gpio-mask"?i:(i+3)%4;if(group=="gpio-state"||group=="gpio-mask"){rcc.AHB1ENR.value=RCC_AHB1ENR_GPIOAEN;clockReadback=true;}uint32_t other=0xa5a5a5a5u&~(3u<<10);gpioa.MODER.value=other|(mode<<10);gpioa.OSPEEDR.value=0x12345678u;gpioa.OTYPER.value=0xffffu;
  try{gpio_speed_test(speed);}catch(Done&){}
  require(gpioa.MODER.value==(other|(1u<<10)),"PA5 must become output from all initial modes");
  require(gpioa.OSPEEDR.value==((0x12345678u&~(3u<<10))|((speed&3)<<10)),"speed must preserve neighbor fields");
  require(gpioa.OTYPER.value==(0xffffu&~(1u<<5)),"push-pull must preserve neighbor pins");require(gpioa.BSRR.value==(1u<<21)&&writes==2,"BSRR high then low");++cases;
 }
 if(group=="clock"||group=="all")for(int initial:{1,0,2}){
  reset();rcc.CR.value=RCC_CR_HSION|RCC_CR_HSIRDY;
  if(initial){rcc.CR.value|=RCC_CR_PLLON|RCC_CR_PLLRDY;rcc.CFGR.value=initial==1?RCC_CFGR_SW_PLL|RCC_CFGR_SWS_PLL:0;}
  clock_168mhz();require(((rcc.PLLCFGR.value&RCC_PLLCFGR_PLLM)>>RCC_PLLCFGR_PLLM_Pos)==8,"PLLM");require(((rcc.PLLCFGR.value&RCC_PLLCFGR_PLLN)>>RCC_PLLCFGR_PLLN_Pos)==336,"PLLN");
  require((rcc.CFGR.value&(RCC_CFGR_HPRE|RCC_CFGR_PPRE1|RCC_CFGR_PPRE2))==(RCC_CFGR_HPRE_DIV1|RCC_CFGR_PPRE1_DIV4|RCC_CFGR_PPRE2_DIV2),"bus divider");require(((rcc.PLLCFGR.value&RCC_PLLCFGR_PLLP)>>RCC_PLLCFGR_PLLP_Pos)==0,"PLLP encoding");require(((rcc.PLLCFGR.value&RCC_PLLCFGR_PLLQ)>>RCC_PLLCFGR_PLLQ_Pos)==7,"PLLQ");require(updates==1,"SystemCoreClock cache must be updated");require(SystemCoreClock==168000000U,"SystemCoreClock must be 168MHz with correct HSE_VALUE");++cases;
 }
 if(group=="all")for(const char* f:{"hsi","hse","pll","switch"}){
  reset();fault=f;bool timed=false;try{clock_168mhz();}catch(Timeout&){timed=true;}require(timed,"ready/switch fault must not report success");require(updates==0,"failed switch must not update clock cache");++cases;
 }
 printf("MMIO_MODEL_PASS cases=%d group=%s\n",cases,group.c_str());return 0;
 }catch(const std::exception&e){fprintf(stderr,"MODEL_INVARIANT: %s\n",e.what());return 1;}}
`);
for(const [label] of versions)run(['clang++','-DHSE_VALUE=8000000U','-I','model-include','-std=c++20','-O1','-g','-Wno-deprecated-volatile','-Wall','-Wextra','-Werror','-Wno-deprecated-volatile','-fsanitize=undefined','-DSPEED_SOURCE="native-'+label+'-speed.c"','-DCLOCK_SOURCE="native-'+label+'-clock.c"','model.cpp','-o',label+'-model']);
if(versions.length>1){run(['./before-model','gpio'],['MODEL_INVARIANT'],1);run(['./before-model','gpio-state'],['PA5 must become output'],1);run(['./before-model','gpio-mask'],['speed must preserve neighbor fields'],1);run(['./before-model','clock'],['PLLCFGR written with PLL active'],1);}run(['./current-model'],['MMIO_MODEL_PASS cases=31']);
run(['clang++','-DHSE_VALUE=25000000U','-I','model-include','-std=c++20','-O1','-DSPEED_SOURCE="native-current-speed.c"','-DCLOCK_SOURCE="native-current-clock.c"','model.cpp','-o','wrong-hse-model']);run(['./wrong-hse-model','clock'],['SystemCoreClock must be 168MHz'],1);
const includes=['-I',join(device,'Include'),'-I',join(cmsis,'CMSIS/Core/Include')];
run(['arm-none-eabi-gcc','-mcpu=cortex-m4','-mthumb','-O2','-ffreestanding','-DSTM32F407xx','-DHSE_VALUE=8000000U',...includes,'-Wall','-Wextra','-Werror','-c',systemSource,'-o','cmsis-system.o']);
for(const name of ['current-speed','current-clock'])run(['arm-none-eabi-gcc','-mcpu=cortex-m4','-mthumb','-std=c11','-O2','-ffreestanding','-DSTM32F407xx',...includes,'-Wall','-Wextra','-Werror','-c',name+'.c','-o',name+'.o']);
run(['arm-none-eabi-objdump','-d','--no-show-raw-insn','current-speed.o'],['gpio_speed_test']);run(['arm-none-eabi-objdump','-dr','--no-show-raw-insn','current-clock.o'],['clock_168mhz','SystemCoreClockUpdate']);
write('probe.c',String.raw`#include "stm32f4xx.h"
static void sh(int op,const void* p){register int r0 __asm("r0")=op;register const void* r1 __asm("r1")=p;__asm volatile("bkpt 0xab":"+r"(r0):"r"(r1):"memory");}
static void hex(const char* name,uint32_t value){sh(4,name);char buf[10];for(int i=0;i<8;i++)buf[i]="0123456789abcdef"[(value>>(28-4*i))&15];buf[8]='\n';buf[9]=0;sh(4,buf);}
void Reset_Handler(void){RCC->AHB1ENR|=RCC_AHB1ENR_GPIOAEN;(void)RCC->AHB1ENR;GPIOA->MODER=(1u<<10);GPIOA->OSPEEDR=(3u<<10);GPIOA->ODR=(1u<<5);
 hex("AHB1ENR=",RCC->AHB1ENR);hex("MODER=",GPIOA->MODER);hex("OSPEEDR=",GPIOA->OSPEEDR);hex("ODR=",GPIOA->ODR);RCC->CR|=RCC_CR_HSEON;hex("HSERDY=",RCC->CR&RCC_CR_HSERDY);sh(4,"STM32_MODEL_PROBE_DONE\n");uint32_t exit_args[]={0x20026,0};sh(0x20,exit_args);for(;;){}}
__attribute__((section(".vectors"),used))const void* vectors[]={(void*)0x20020000,Reset_Handler};
`);
write('probe.ld','ENTRY(Reset_Handler)\nSECTIONS { . = 0x08000000; .vectors : { KEEP(*(.vectors)) } .text : { *(.text*) *(.rodata*) } .data : { *(.data*) } .bss : { *(.bss*) *(COMMON) } }\n');
run(['arm-none-eabi-gcc','-mcpu=cortex-m4','-mthumb','-O1','-ffreestanding','-DSTM32F407xx',...includes,'-nostdlib','-Wl,-T,probe.ld','probe.c','-o','probe.elf']);
run(['qemu-system-arm','-M','netduinoplus2','-kernel','probe.elf','-display','none','-serial','none','-monitor','none','-nic','none','-semihosting-config','enable=on,target=native'],['STM32_MODEL_PROBE_DONE']);
write('source-manifest.json',JSON.stringify(['00-preface.md','part1-01-digital-signal-basics.md','part1-02-clock-timing.md'].map(n=>({file:join(dir,n),sha256:createHash('sha256').update(read(dir,n)).digest('hex')})),null,2));
write('dependency-sha256.json',JSON.stringify([systemSource,join(device,'Include/stm32f407xx.h'),join(device,'Include/stm32f4xx.h'),join(cmsis,'CMSIS/Core/Include/core_cm4.h')].map(file=>({file,sha256:createHash('sha256').update(readFileSync(file)).digest('hex')})),null,2));
console.log(`PASS inventory153, numerical examples, ${versions.map(v=>v[0]).join('/')} MMIO31 cases, actual CMSIS ARM objects, QEMU capability probe. Evidence: `+lab);
