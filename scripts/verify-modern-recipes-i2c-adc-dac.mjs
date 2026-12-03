import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync,writeFileSync,mkdirSync,copyFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {join,resolve} from 'node:path';
const lab=resolve(process.env.MODERN_ANALOG_WORK??`/private/tmp/modern-i2c-adc-dac-20261202/run-${Date.now()}`);
mkdirSync(lab,{recursive:true});
const root='src/content/blog/embedded/modern-recipes',before='/private/tmp/modern-i2c-adc-dac-20261202/before';
const f4='/private/tmp/recipes-mpmc-debug-20261129/cmsis-device-f4-2.6.10/Include',core='/private/tmp/recipes-mpmc-debug-20261129/CMSIS_5-5.9.0/CMSIS/Core/Include';
const files=['part1-06-i2c-hardware.md','part1-07-adc-principles.md','part1-08-dac-principles.md'];
const read=p=>readFileSync(p,'utf8'),write=(n,s)=>writeFileSync(join(lab,n),s),records=[];
function run(args,markers=[],expected=0,input){const r=spawnSync(args[0],args.slice(1),{cwd:lab,encoding:'utf8',timeout:60000,maxBuffer:8*1024*1024,input});const output=(r.stdout??'')+(r.stderr??'');records.push({command:args,status:r.status,signal:r.signal,expectedStatus:expected,output});write('commands.json',JSON.stringify(records,null,2)+'\n');assert.equal(r.status,expected,output);for(const m of markers)assert.ok(output.includes(m),m+'\n'+output);return output;}
const snippet=(s,needle)=>{const b=[...s.matchAll(/^```c\n([\s\S]*?)^```/gm)].find(b=>b[1].includes(needle));assert.ok(b,needle);return b[1];};
run(['clang++','--version']);run(['arm-none-eabi-gcc','--version']);run(['qemu-system-arm','--version']);
for(const [label,dir]of [['before',before],['current',root]]){
 for(const [i,name,needle]of [[0,'i2c','void i2c1_init'],[1,'adc','void adc_init'],[2,'dac','void dac_sine_start']]){
  const source=snippet(read(join(dir,files[i])),needle);write(label+'-'+name+'.c',source);
  write('native-'+label+'-'+name+'.c',source.replaceAll('(void)RCC->','(void)(uint32_t)RCC->').replaceAll('(void)I2C1->','(void)(uint32_t)I2C1->').replaceAll('(uint32_t)&DAC->','(uintptr_t)&DAC->').replaceAll('(uint32_t)sine_table','(uintptr_t)sine_table').replace(/for \(volatile uint32_t i = 0;([^;]+);([^)]*)\)/g,'for (uint32_t i = 0;$1;$2)'));
 }
 write(label+'-recover.c',snippet(read(join(dir,files[0])), 'i2c_recover(void)'));
}
// Recovery snippets retain their original return types in separate fixtures.
mkdirSync(join(lab,'native-include'));write('native-include/stm32f407xx.h','/* Register proxies supplied by native model. */\n');
write('masks.h',read(join(f4,'stm32f407xx.h')).split('\n').filter(l=>/^#define\s+(RCC_|GPIO_|I2C_|ADC_|DAC_|DMA_|TIM_)/.test(l)).join('\n')+'\n');
write('model.cpp',String.raw`#include <cstdint>
#include <cstdio>
#include <stdexcept>
#include <string>
#include <vector>
#include <cmath>
#include "masks.h"
struct Limit{};static unsigned reads,phase,irq,starts;static bool ug,preload,clearDma,clearDac;static std::string mode;
static std::vector<uint32_t> sent;
static void need(bool v,const char*m){if(!v)throw std::runtime_error(m);}
struct Reg{const char*name;uintptr_t value=0;operator uint32_t();Reg&operator=(uintptr_t);Reg&operator|=(uint32_t v){return *this=value|v;}template<class T>Reg&operator&=(T v){return *this=value&uintptr_t(v);}};
struct Rcc{Reg AHB1ENR{"AHB1ENR"},APB1ENR{"APB1ENR"},APB2ENR{"APB2ENR"};}rcc;
struct Gpio{Reg MODER{"MODER"};}gpio;
struct I2c{Reg OAR1{"OAR1"},CR1{"ICR1"},CR2{"ICR2"},CCR{"ICCR"},TRISE{"ITRISE"},SR1{"ISR1"},SR2{"ISR2"},DR{"IDR"};}i2c;
struct Adc{Reg CR1{"ACR1"},CR2{"ACR2"},SQR1{"SQR1"},SQR3{"SQR3"},SMPR2{"SMPR2"},SR{"ASR"},DR{"ADR"};}adc;
struct Common{Reg CCR{"ACCR"};}common;
struct Dac{Reg CR{"DCR"},DHR12R1{"DHR"},SR{"DSR"};}dac;
struct Dma{Reg HIFCR{"HIFCR"};}dma;
struct Stream{Reg CR{"MCR"},FCR{"FCR"},PAR{"PAR"},M0AR{"M0AR"},NDTR{"NDTR"};}stream;
struct Tim{Reg CR1{"TCR1"},CR2{"TCR2"},PSC{"PSC"},ARR{"ARR"},EGR{"EGR"},CNT{"CNT"},SR{"TSR"};}tim;
#define RCC (&rcc)
#define GPIOA (&gpio)
#define I2C1 (&i2c)
#define ADC1 (&adc)
#define ADC123_COMMON (&common)
#define DAC (&dac)
#define DMA1 (&dma)
#define DMA1_Stream5 (&stream)
#define TIM6 (&tim)
uint32_t __get_PRIMASK(){return irq;}void __disable_irq(){irq=1;}void __set_PRIMASK(uint32_t v){irq=v;}
Reg::operator uint32_t(){if(++reads>1000)throw Limit{};
 if(this==&i2c.SR1){if(phase==1||phase==4)return I2C_SR1_SB;if(phase==2||phase==5)return I2C_SR1_ADDR;if(phase==3)return I2C_SR1_BTF;if(phase==6)return I2C_SR1_RXNE;}
 if(this==&i2c.SR2){if(phase==2)phase=3;else if(phase==5){need(!(i2c.CR1.value&I2C_CR1_POS),"one byte needs POS=0");need(!(i2c.CR1.value&I2C_CR1_ACK),"ACK must clear before ADDR");need(irq==1,"ADDR/STOP gap can be preempted");phase=6;}return 0;}
 if(this==&i2c.DR&&phase==6)return 0x68;
 if(this==&adc.SR)return mode=="adc-stuck"?0:ADC_SR_EOC;
 if(this==&adc.DR)return value;
 return value;}
Reg&Reg::operator=(uintptr_t v){
 if(this==&i2c.CR1){if((v&I2C_CR1_START)&&!(value&I2C_CR1_START)){++starts;phase=starts==1?1:4;v&=~I2C_CR1_START;}if(v&I2C_CR1_STOP)need(phase==6&&irq==1,"STOP must follow ADDR under mask");}
 if(this==&i2c.DR){sent.push_back(v);if(v==0xd0)phase=2;else if(v==0x75)phase=3;else if(v==0xd1)phase=5;else need(false,"unexpected I2C byte");}
 if(this==&tim.EGR){need(!(dac.CR.value&DAC_CR_TEN1),"UG must not trigger active DAC");ug=(v&TIM_EGR_UG);}
 if(this==&dac.DHR12R1)preload=true;
 if(this==&dma.HIFCR)clearDma=(v&(DMA_HIFCR_CFEIF5|DMA_HIFCR_CDMEIF5|DMA_HIFCR_CTEIF5|DMA_HIFCR_CHTIF5|DMA_HIFCR_CTCIF5))==(DMA_HIFCR_CFEIF5|DMA_HIFCR_CDMEIF5|DMA_HIFCR_CTEIF5|DMA_HIFCR_CHTIF5|DMA_HIFCR_CTCIF5);
 if(this==&dac.SR)clearDac=(v&DAC_SR_DMAUDR1);
 if(this==&tim.CR1&&(v&TIM_CR1_CEN)){need(ug,"timer shadow not initialized by UG");need(tim.CNT.value==0,"timer CNT not reset");need(preload,"first DAC DHR sample not initialized");need(clearDma&&clearDac,"stale DMA/DAC flags");}
 value=v;return *this;}
#include I2C_SOURCE
#include ADC_SOURCE
#undef HCLK_HZ
#include DAC_SOURCE
int main(int argc,char**argv){try{mode=argc>1?argv[1]:"all";unsigned cases=0;
 if(mode=="all"||mode=="i2c"||mode=="i2c-irq")for(unsigned mask:{0u,1u}){irq=mask;phase=starts=reads=0;sent.clear();i2c.CR1.value=mode=="i2c-irq"?0:I2C_CR1_POS|I2C_CR1_ACK;i2c1_init();if(mode=="all")need(i2c.OAR1.value==(1u<<14),"OAR1 bit14");need(i2c.CCR.value==0x8023&&i2c.TRISE.value==13,"I2C timing setup");need(mpu_who_am_i()==0x68,"WHOAMI result");need(sent==std::vector<uint32_t>({0xd0,0x75,0xd1})&&starts==2,"repeated START address sequence");need(irq==mask,"PRIMASK not restored");++cases;}
 if(mode=="all"||mode=="adc"||mode=="adc-stuck")for(unsigned res:{unsigned(ADC_CR1_RES_1|ADC_CR1_SCAN|ADC_CR1_EOCIE),0u}){reads=0;adc.CR1.value=res;common.CCR.value=ADC_CCR_MULTI|ADC_CCR_DMA;adc_init();need(adc.CR1.value==0,"ADC stale RES/scan/IRQ");need(!(common.CCR.value&(ADC_CCR_MULTI|ADC_CCR_DMA|ADC_CCR_ADCPRE)),"ADC common not independent");adc.DR.value=2048;
 if(mode=="adc-stuck"){try{adc_read();need(false,"stuck ADC returned");}catch(const Limit&){++cases;}continue;}
 need(adc_read()==2048,"ADC data");for(unsigned c=0;c<4096;++c)need(std::abs(adc_to_volt(c,3.3f)-c*3.3/4096)<0.000001,"ADC voltage scale");++cases;}
 if(mode=="all"||mode=="dac")for(unsigned dirty:{0u,1u}){reads=0;ug=preload=clearDma=clearDac=false;tim.CR1.value=dirty?TIM_CR1_CEN:0;tim.CNT.value=dirty?731:0;dac.CR.value=dirty?DAC_CR_EN1|DAC_CR_TEN1:0;stream.CR.value=dirty?DMA_SxCR_EN:0;dac_sine_start();need(tim.ARR.value==1749&&tim.PSC.value==0,"DAC sample rate");need(dac.DHR12R1.value==sine_table[63],"DAC preload phase");need(stream.NDTR.value==64&&(stream.CR.value&DMA_SxCR_CIRC),"DMA circular64");std::vector<unsigned> output{unsigned(dac.DHR12R1.value)};unsigned holding=output[0];for(unsigned n=0;n<129;++n){need(holding==sine_table[(n+63)%64],"DAC trigger/next DMA sample ordering");holding=sine_table[n%64];}for(unsigned c:sine_table)need(c*3.3/4096>=0.2&&c*3.3/4096<=3.1,"DAC buffer range");++cases;}
 std::printf("ANALOG_MODEL_PASS cases=%u group=%s\n",cases,mode.c_str());return 0;
 }catch(const std::exception&e){std::fprintf(stderr,"ANALOG_INVARIANT: %s\n",e.what());return 1;}catch(const Limit&){std::fprintf(stderr,"unexpected register read limit\n");return 2;}}
`);
for(const label of ['before','current'])run(['clang++','-std=c++20','-O1','-g','-Wall','-Wextra','-Werror','-fsanitize=undefined','-I','native-include',...['i2c','adc','dac'].map(n=>'-D'+n.toUpperCase()+'_SOURCE="native-'+label+'-'+n+'.c"'),'model.cpp','-o',label+'-model']);
for(const [mode,marker]of [['i2c','POS=0'],['i2c-irq','preempted'],['adc','stale RES'],['dac','shadow']])run(['./before-model',mode],[marker],1);
run(['./current-model'],['ANALOG_MODEL_PASS cases=6']);run(['./current-model','adc-stuck'],['cases=2']);
write('recover.cpp',String.raw`#include <cstdint>
#include <cstdio>
#include <stdexcept>
#include <string>
#define SCL 0
#define SDA 1
static bool sclLow,sdaLow,stuckScl,stuckSda;static unsigned remaining,timeUs,rises,starts,stops,sclReads;
static bool scl(){return !sclLow&&!stuckScl&&!remaining;}
static bool sda(){return !sdaLow&&(!stuckSda&&rises>=9);}
static void tick(unsigned n){while(n--){bool a=scl();++timeUs;if(remaining)--remaining;if(!a&&scl())++rises;}}
void gpio_set_low(int pin){if(pin==SCL){sclLow=true;remaining=0;}else{if(scl()&&sda())++starts;sdaLow=true;}}
void gpio_set_high(int pin){if(pin==SCL){if(sclLow){sclLow=false;remaining=20;}}else{bool a=sda();sdaLow=false;if(!a&&sda()&&scl())++stops;}}
int gpio_read(int pin){if(pin==SCL){++sclReads;return scl();}return sda();}
void delay_us_dwt(unsigned us,unsigned){tick(us);}
#include RECOVER_SOURCE
int main(int argc,char**argv){unsigned cases=0;try{for(unsigned fault=0;fault<3;++fault){if(argc>1&&std::string(argv[1])=="stuck"&&fault!=1)continue;
 sclLow=sdaLow=false;remaining=timeUs=rises=starts=stops=sclReads=0;stuckScl=fault==1;stuckSda=fault==2;
#ifdef CURRENT_RECOVERY
 bool ok=i2c_recover();
#else
 i2c_recover();bool ok=true;
#endif
 if(fault==1){if(ok)throw std::runtime_error("stuck SCL reported success");if(timeUs>1100)throw std::runtime_error("unbounded recovery");}
 else if(fault==2){if(ok)throw std::runtime_error("stuck SDA reported success");}
 else if(!ok||starts||stops!=1||sclReads<10||rises!=10)throw std::runtime_error("delayed SCL/STOP recovery contract");
 ++cases;}std::printf("RECOVERY_PASS cases=%u\n",cases);return 0;}catch(const std::exception&e){std::fprintf(stderr,"RECOVERY_INVARIANT: %s\n",e.what());return 1;}}
`);
for(const label of ['before','current'])run(['clang++','-std=c++20','-O1','-Wall','-Wextra','-Werror','-fsanitize=undefined',...(label==='current'?['-DCURRENT_RECOVERY']:[]),'-DRECOVER_SOURCE="'+label+'-recover.c"','recover.cpp','-o',label+'-recover']);
run(['./before-recover','stuck'],['stuck SCL reported success'],1);
run(['./current-recover'],['RECOVERY_PASS cases=3']);
const dacText=read(join(root,files[2])),pyBlocks=[...dacText.matchAll(/^```python\n([\s\S]*?)^```/gm)].map(b=>b[1]);
pyBlocks.push([...read(join(root,files[0])).matchAll(/^```python\n([\s\S]*?)^```/gm)][0][1]);
write('numeric.py',`import math,random,json\nfrom pathlib import Path\n`+pyBlocks.join('\n')+String.raw`
rows=[]
for sigma in [0,.0001,.001,.01]:
 for seed in ([0] if sigma==0 else [1,2,3]):
  rng=random.Random(seed);R=[1+rng.gauss(0,sigma) for _ in range(12)];R2=[2*(1+rng.gauss(0,sigma)) for _ in range(12)];term=2*(1+rng.gauss(0,sigma))
  volts=[ladder(c,R,R2,term) for c in range(4096)]
  dnls=[(b-a)*4096-1 for a,b in zip(volts,volts[1:])];mono=all(b>=a for a,b in zip(volts,volts[1:]))
  if sigma==0:assert max(map(abs,dnls))==0 and mono
  if sigma==.0001:assert mono and max(map(abs,dnls))<.41
  if sigma==.001 and seed==2:assert not mono and abs(min(dnls)+1.6398842730050092)<1e-10
  rows.append(dict(sigma=sigma,seed=seed,maxAbsDnl=max(map(abs,dnls)),minimumDnl=min(dnls),monotonic=mono,maxAbsAt=max(range(4095),key=lambda k:abs(dnls[k]))))
for dc,prefix,mean in [(0,'1010101010101010',0),(.3,'1011011011010110',.2998046875),(-.7,'0001000001000000',-.7001953125)]:
 out=modulate([dc]*4096);assert ''.join('1' if x>0 else '0' for x in out[:16])==prefix;assert sum(out)/4096==mean
xs=[.5*math.sin(2*math.pi*1000*i/48000) for i in range(256)]
ys=modulate([x for x in xs for _ in range(64)])
es=[sum(ys[i*64:(i+1)*64])/64-xs[i] for i in range(256)]
sineRms=math.sqrt(sum(e*e for e in es)/256);sineMax=max(map(abs,es))
assert abs(sineRms-.006986515152310276)<1e-12 and abs(sineMax-.014212913144534822)<1e-12
settling=[]
for k in [3,15,28,56,84,480]:
 low=(k-.5)/(18e6*4e-12*math.log(2**14))-6000;total=(k-.5)/(30e6*4e-12*math.log(2**14));settling.append(dict(cycles=k,lowVoltageExternalOhm=low,highVoltageTotalOhm=total,conversionUs=(k+12)/30))
assert settling[0]['lowVoltageExternalOhm']<0 and round(settling[4]['highVoltageTotalOhm']/1000,1)==71.7
assert round(settling[5]['highVoltageTotalOhm']/1000,1)==411.8
assert abs(30e6/(27*8)-138888.88888888888)<1e-8 and 4374/8==546.75
zoh={f:20*math.log10(math.sin(math.pi*f/48000)/(math.pi*f/48000)) for f in [1000,10000,20000,24000]}
assert round(zoh[20000],2)==-2.64 and round(zoh[24000],2)==-3.92
arbitration={}
for a,b in [(0xa0,0x90),(0x90,0xa0),(0xa0,0xa0)]:
 alive={'A':a,'B':b}
 for bit in range(7,-1,-1):
  bits={k:(v>>bit)&1 for k,v in alive.items()};level=min(bits.values())
  for k in list(alive):
   if bits[k] and not level:del alive[k]
 arbitration[f'{a:02x}/{b:02x}']=list(alive)
assert arbitrate(0xa0,0x90)=='B' and arbitrate(0x90,0xa0)=='A' and arbitrate(0xa0,0xa0)=='tie'
assert arbitration['a0/90']==['B'] and arbitration['90/a0']==['A'] and len(arbitration['a0/a0'])==2
Path('numeric-results.json').write_text(json.dumps(dict(r2r=rows,adcSettling=settling,zohDb=zoh,arbitration=arbitration,sineInputSamples=256,sineOsr=64,sineRms=sineRms,sineMax=sineMax),indent=2)+'\n')
print('NUMERIC_PASS 4096code R2R x10, DC sigma-delta3+sine256, ADC6, ZOH4, arbitration3')
`);
run(['python3','numeric.py'],['NUMERIC_PASS']);
const flags=['-mcpu=cortex-m4','-mthumb','-O2','-ffreestanding','-I',f4,'-I',core,'-Wall','-Wextra','-Werror'];
for(const name of ['i2c','adc','dac'])run(['arm-none-eabi-gcc',...flags,'-c','current-'+name+'.c','-o',name+'.o']);
write('recover-build.c','#include \"stm32f407xx.h\"\n#define SCL 0\n#define SDA 1\nvoid gpio_set_low(int);void gpio_set_high(int);int gpio_read(int);void delay_us_dwt(unsigned,unsigned);\n#include \"current-recover.c\"\n');
run(['arm-none-eabi-gcc',...flags,'-c','recover-build.c','-o','recover.o']);
copyFileSync('/private/tmp/modern-gpio-uart-spi-20261202/final/io.c',join(lab,'io.c'));copyFileSync('/private/tmp/modern-gpio-uart-spi-20261202/final/link.ld',join(lab,'link.ld'));
write('adc-probe.c',String.raw`#include "current-adc.c"
void pr(const char*,...);
int main(void){adc_init();ADC1->CR2|=ADC_CR2_SWSTART;unsigned n=0;while(!(ADC1->SR&ADC_SR_EOC)&&n<1000)++n;unsigned sr=ADC1->SR,first=ADC1->DR,cleared=!(ADC1->CR2&ADC_CR2_SWSTART);ADC1->CR2|=ADC_CR2_SWSTART;unsigned second=ADC1->DR;pr("ADC_MODEL polls=%u EOC=%u DR=%u/%u SWSTARTcleared=%u\n",n,!!(sr&ADC_SR_EOC),first,second,cleared);return !(n==1000&&!(sr&ADC_SR_EOC)&&first==7&&second==14&&cleared);}
`);
run(['arm-none-eabi-gcc',...flags,'-nostdlib','-T','link.ld','io.c','adc-probe.c','-lgcc','-o','adc-probe.elf']);
const observation=run(['qemu-system-arm','-M','netduinoplus2','-kernel','adc-probe.elf','-display','none','-serial','none','-monitor','none','-nic','none','-semihosting-config','enable=on,target=native'],['ADC_MODEL polls=1000 EOC=0 DR=7/14 SWSTARTcleared=1']);
write('qemu-adc-observation.json',JSON.stringify({output:observation,normalSemihostingExit:0,actualConversionValidated:false,boundedProbe:true},null,2)+'\n');
const memoryMap=run(['qemu-system-arm','-M','netduinoplus2','-S','-display','none','-serial','none','-monitor','stdio','-nic','none'],['stm32f2xx-adc','(qemu)'],0,'info mtree\nquit\n');
const placeholders=memoryMap.split('\n').filter(l=>/\(prio -1000, i\/o\): (I2C1|DAC|timer\[6\]|DMA1)\s*$/.test(l));
assert.equal(placeholders.length,8,'four placeholder regions appear in both address spaces');
write('qemu-placeholder-observation.json',JSON.stringify({functionalI2cDacTim6Dma1:false,regions:placeholders},null,2)+'\n');
write('source-manifest.json',JSON.stringify(files.map(file=>({file:join(root,file),sha256:createHash('sha256').update(read(join(root,file))).digest('hex')})),null,2)+'\n');
write('dependency-sha256.json',JSON.stringify([join(f4,'stm32f407xx.h'),join(core,'core_cm4.h'),'/private/tmp/modern-i2c-adc-dac-20261202/deps/RM0090.pdf','/private/tmp/modern-i2c-adc-dac-20261202/deps/DS8626.pdf'].map(file=>({file,sha256:createHash('sha256').update(readFileSync(file)).digest('hex')})),null,2)+'\n');
console.log('PASS I2C/ADC/DAC; native6+ADCstuck2+recovery3, negative controls5, numeric and ARM/QEMU model boundaries. Evidence: '+lab);
