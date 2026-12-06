import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync,writeFileSync,mkdirSync,copyFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {resolve,join} from 'node:path';
const lab=resolve(process.env.MODERN_SERIAL_WORK??`/private/tmp/modern-pwm-can-rs485-20261202/run-${Date.now()}`);mkdirSync(lab,{recursive:true});
const root='src/content/blog/embedded/modern-recipes',before='/private/tmp/modern-pwm-can-rs485-20261202/before',deps='/private/tmp/modern-pwm-can-rs485-20261202/deps';
const f4='/private/tmp/recipes-mpmc-debug-20261129/cmsis-device-f4-2.6.10/Include',l4='/private/tmp/recipes-fault-uart-20261129/cmsis-device-l4-1.7.3/Include',core='/private/tmp/recipes-mpmc-debug-20261129/CMSIS_5-5.9.0/CMSIS/Core/Include';
const files=['part1-09-pwm-signal.md','part1-10-can-electrical.md','part1-11-rs485-rs422.md'];
const read=p=>readFileSync(p,'utf8'),write=(n,s)=>writeFileSync(join(lab,n),s),records=[];
function run(args,markers=[],expected=0){const r=spawnSync(args[0],args.slice(1),{cwd:lab,encoding:'utf8',timeout:60000,maxBuffer:8*1024*1024});const output=(r.stdout??'')+(r.stderr??'');records.push({command:args,status:r.status,signal:r.signal,expectedStatus:expected,output});write('commands.json',JSON.stringify(records,null,2)+'\n');assert.equal(r.status,expected,output);for(const m of markers)assert.ok(output.includes(m),m+'\n'+output);return output;}
const block=(s,lang,needle)=>{const b=[...s.matchAll(new RegExp('^```'+lang+'\\n([\\s\\S]*?)^```','gm'))].find(b=>b[1].includes(needle));assert.ok(b,needle);return b[1];};
run(['clang','--version']);run(['arm-none-eabi-gcc','--version']);run(['iverilog','-V']);run(['qemu-system-arm','--version']);
for(const [label,dir]of [['before',before],['current',root]]){const s=read(join(dir,files[2]));write(label+'-send.c',block(s,'c','modbus_send'));write(label+'-receive.c',block(s,'c','modbus_receive'));}
write('can-btr.c',block(read(join(root,files[1])),'c','can_btr_1m')+'\nuint32_t get_btr(void){return can_btr_1m;}\n');
const rtl=block(read(join(root,files[0])),'verilog','always @(posedge clk)');write('pwm-fragment.v',rtl);
const configs=[[4200,2100,42],[4200,22,42],[4200,21,42],[4200,4178,42],[4200,4179,42],[4200,0,42],[4200,4200,42],[840,420,42],[7,3,0]];
write('pwm_tb.v',`module pwm_case #(parameter ARR=4200, CCR=2100, DT=42)(output reg done=0);
reg clk=0; always #1 clk=~clk;
integer cnt=0;reg up=1,oref=0,oc=0,ocn=0;integer dly_p=0,dly_n=0;
\`include "pwm-fragment.v"
integer t,hp=0,hn=0,gaps=0,fallp=-1,falln=-1;reg prevp=0,prevn=0;
integer ep,en;
initial begin
 if(CCR==0)begin ep=0;en=2*ARR;end
 else if(CCR==ARR)begin ep=2*ARR;en=0;end
 else begin ep=2*CCR>DT?2*CCR-DT:0;en=2*(ARR-CCR)>DT?2*(ARR-CCR)-DT:0;end
 repeat(4*2*ARR+2*DT+10) @(negedge clk);
 for(t=0;t<8*2*ARR;t=t+1)begin
  @(negedge clk);if(oc&&ocn)$fatal(1,"overlap");hp=hp+oc;hn=hn+ocn;
  if(prevp&&!oc)fallp=t;if(prevn&&!ocn)falln=t;
  if(!prevp&&oc&&falln>=0)begin if(t-falln!=DT)$fatal(1,"gap n-p");gaps=gaps+1;end
  if(!prevn&&ocn&&fallp>=0)begin if(t-fallp!=DT)$fatal(1,"gap p-n");gaps=gaps+1;end
  prevp=oc;prevn=ocn;
 end
 if(hp!=8*ep||hn!=8*en)$fatal(1,"width ARR=%0d CCR=%0d got=%0d/%0d expected=%0d/%0d",ARR,CCR,hp,hn,8*ep,8*en);
 $display("PWM_PASS ARR=%0d CCR=%0d DT=%0d width=%0d/%0d valid_gaps=%0d",ARR,CCR,DT,hp/8,hn/8,gaps);done=1;
end
endmodule
module tb;
wire [${configs.length-1}:0] done;
${configs.map(([a,c,d],i)=>`pwm_case #(${a},${c},${d}) c${i}(done[${i}]);`).join('\n')}
initial begin wait(&done);$display("PWM_ALL_PASS cases=${configs.length}");$finish;end
endmodule
`);
run(['iverilog','-g2012','-s','tb','-o','pwm','pwm_tb.v']);run(['vvp','-n','pwm'],['PWM_ALL_PASS cases=9']);
const prefix=String.raw`#include <stdint.h>
#include <stddef.h>
#include <stdio.h>
#include <stdlib.h>
#include <limits.h>
#include <errno.h>
typedef uint64_t u64;typedef uint32_t u32;
#define CAN_SYNC_SEG 1
#define KILO 1000
#define KBUILD_MODNAME "bxcan"
#define abs(x) ((int)(x)<0?-(int)(x):(int)(x))
#define min(a,b) ((a)<(b)?(a):(b))
#define max(a,b) ((a)>(b)?(a):(b))
#define clamp(x,l,h) min(max(x,l),h)
#define do_div(x,y) ((x)/=(y))
#define NL_SET_ERR_MSG_FMT(...) ((void)0)
struct can_bittiming {unsigned bitrate,sample_point,tq,prop_seg,phase_seg1,phase_seg2,sjw,brp;};
struct can_bittiming_const {const char*name;unsigned tseg1_min,tseg1_max,tseg2_min,tseg2_max,sjw_max,brp_min,brp_max,brp_inc;};
struct can_priv {struct {unsigned freq;} clock;};struct net_device {struct can_priv priv;};struct netlink_ext_ack {int unused;};
static struct can_priv*netdev_priv(const struct net_device*d){return (struct can_priv*)&d->priv;}
static unsigned can_bit_time(const struct can_bittiming*b){return 1+b->prop_seg+b->phase_seg1+b->phase_seg2;}
`;
const sjw=read(join(deps,'bittiming.c')),calc=read(join(deps,'calc_bittiming.c')),bxcan=read(join(deps,'bxcan.c'));
assert.ok(bxcan.includes('bt->phase_seg1 +')&&bxcan.includes('bt->prop_seg - 1'));
write('linux-can.c',sjw.slice(0,sjw.indexOf('#include'))+prefix+sjw.slice(sjw.indexOf('void can_sjw_set_default'),sjw.indexOf('/* Checks the validity'))+calc.slice(calc.indexOf('#define CAN_CALC_MAX_ERROR'),calc.indexOf('void can_calc_tdco'))+String.raw`
static void check(int v,const char*m){if(!v){fprintf(stderr,"CAN_FAIL %s\n",m);exit(1);}}
int main(void){struct net_device dev={.priv.clock.freq=42000000};struct netlink_ext_ack ack={0};
`+bxcan.match(/static const struct can_bittiming_const bxcan_bittiming_const = \{[\s\S]*?\n\};/)[0]+String.raw`
 unsigned cases=0;
 for(unsigned rate=100000;rate<=1000000;rate+=100000){struct can_bittiming bt={.bitrate=rate};int r=can_calc_bittiming(&dev,&bt,&bxcan_bittiming_const,&ack);check(r==0,"automatic calculation");check(bt.brp>=1&&bt.brp<=1024&&bt.phase_seg1+bt.prop_seg<=16&&bt.phase_seg2>=1&&bt.phase_seg2<=8,"ranges");check(bt.prop_seg==(bt.prop_seg+bt.phase_seg1)/2,"Linux logical split");check(bt.sjw>=1&&bt.sjw<=bt.phase_seg2,"default SJW");printf("CAN_AUTO rate=%u actual=%u sp=%u brp=%u prop=%u ps1=%u ps2=%u sjw=%u\n",rate,bt.bitrate,bt.sample_point,bt.brp,bt.prop_seg,bt.phase_seg1,bt.phase_seg2,bt.sjw);++cases;}
 struct can_bittiming bt={.phase_seg1=2,.phase_seg2=2};can_sjw_set_default(&bt);check(bt.sjw==1,"9+2+2 default SJW");++cases;
 for(unsigned k=0;k<3;++k){bt=(struct can_bittiming){.phase_seg1=2,.phase_seg2=2,.sjw=2};if(k==0)bt.sjw=5;if(k==1)bt.phase_seg1=1;if(k==2)bt.phase_seg2=1;check(can_sjw_check(&dev,&bt,&bxcan_bittiming_const,&ack)==-EINVAL,"invalid SJW");++cases;}
 puts("LINUX_CAN_PASS cases=14; kernel functions with host shim, not a loaded driver");return cases!=14;}
`);
run(['clang','-std=c11','-O1','-g','-Wall','-Wextra','-Wno-unused-parameter','-Werror','-fsanitize=undefined','linux-can.c','-o','linux-can']);run(['./linux-can'],['LINUX_CAN_PASS cases=14']);
mkdirSync(join(lab,'native-include'));write('native-include/stm32l4xx.h','/* Register proxies supplied by serial model. */\n');
write('serial-masks.h',read(join(l4,'stm32l475xx.h')).split('\n').filter(l=>/^#define\s+USART_(ISR_|ICR_)/.test(l)).join('\n')+'\n');
const lib=read(join(deps,'modbus-rtu.c'));
write('libmodbus-crc.inc',lib.slice(0,lib.indexOf('#include'))+lib.slice(lib.indexOf('/* Table of CRC values for high-order byte */'),lib.indexOf('/* Define the slave ID'))+lib.match(/static uint16_t crc16\([\s\S]*?\n\}/)[0]+'\n');
write('serial.cpp',String.raw`#include <cstdint>
#include <cstdio>
#include <vector>
#include <string>
#include <stdexcept>
#include <algorithm>
#include "serial-masks.h"
struct Limit{};static unsigned regReads,tcCountdown;static uint64_t elapsed,deAt;static uint32_t offset;static bool de,tc;static std::string mode;static std::vector<uint8_t> tx;
struct Event{uint64_t t;uint8_t b;};static std::vector<Event> rx;static size_t nextRx;
static void need(bool v,const char*m){if(!v)throw std::runtime_error(m);}
struct Reg{const char*name;operator uint32_t();Reg&operator=(uint32_t);};
struct Gpio{Reg BSRR{"BSRR"};}gpio;
struct Uart{Reg ISR{"ISR"},ICR{"ICR"},TDR{"TDR"},RDR{"RDR"};}uart;
#define GPIOA (&gpio)
#define USART1 (&uart)
uint32_t now_us(){elapsed+=100;return uint32_t(offset+elapsed);}
void rs485_delay_us(uint32_t us){elapsed+=us;}
Reg::operator uint32_t(){if(++regReads>100000)throw Limit{};
 if(this==&uart.ISR){unsigned s=USART_ISR_TXE;if(mode=="tx-stuck")s=0;if(tcCountdown&&!--tcCountdown)tc=true;if(tc)s|=USART_ISR_TC;if(nextRx<rx.size()&&rx[nextRx].t<=elapsed)s|=USART_ISR_RXNE;return s;}
 if(this==&uart.RDR){need(nextRx<rx.size(),"read empty RDR");return rx[nextRx++].b;}return 0;}
Reg&Reg::operator=(uint32_t v){if(this==&gpio.BSRR){if(v&(1u<<5)){need(mode!="invalid","zero-length send enabled driver");de=true;deAt=elapsed;}if(v&(1u<<21)){need(tc,"DE fell before TC");de=false;}}
 if(this==&uart.ICR&&(v&USART_ICR_TCCF))tc=false;
 if(this==&uart.TDR){need(de,"TX while driver disabled");if(mode=="guard"||mode=="all")need(elapsed-deAt>=15,"TDR before enable guard");tx.push_back(v);tc=false;tcCountdown=4;}
 return *this;}
#include SEND_SOURCE
#include RECEIVE_SOURCE
#include "libmodbus-crc.inc"
static void reset(){elapsed=offset=regReads=tcCountdown=nextRx=0;tc=true;de=false;tx.clear();rx.clear();}
static int receive(uint8_t*b,int n,unsigned gap,unsigned timeout){
#ifdef CURRENT_SERIAL
 return modbus_receive(b,n,gap,timeout);
#else
 (void)timeout;return modbus_receive(b,n,gap);
#endif
}
static void feed(unsigned start,unsigned step){const uint8_t v[]={1,3,0,0,0,10,0xc5,0xcd};for(unsigned i=0;i<8;++i)rx.push_back({start+i*step,v[i]});}
int main(int argc,char**argv){try{mode=argc>1?argv[1]:"all";unsigned cases=0;uint8_t b[256]={1,3,0,0,0,10};
 if(mode=="invalid"){reset();
#ifdef CURRENT_SERIAL
 need(modbus_send(b,0)==-1,"invalid send accepted");
#else
 modbus_send(b,0);
#endif
 puts("INVALID_SEND_PASS");return 0;}
 if(mode=="overflow"){reset();feed(500,500);need(receive(b,3,4011,50000)==-1,"overflow accepted as truncated frame");puts("OVERFLOW_PASS");return 0;}
 if(mode=="first"){reset();feed(20000,1146);need(receive(b,256,4011,100000)==8,"first-byte latency confused with gap");puts("FIRST_WAIT_PASS");return 0;}
 if(mode=="all"||mode=="guard"){for(unsigned len:{2u,6u,254u}){reset();for(unsigned i=0;i<len;++i)b[i]=uint8_t(i*17+3);
#ifdef CURRENT_SERIAL
 need(modbus_send(b,len)==0,"send result");
#else
 modbus_send(b,len);
#endif
 need(!de&&tx.size()==len+2,"sent size/DE");uint16_t c=modbus_crc16(b,len);need(tx[len]==(c&255)&&tx[len+1]==(c>>8),"CRC byte order");++cases;}if(mode=="guard"){puts("ENABLE_GUARD_PASS");return 0;}}
 if(mode=="all"){
 for(unsigned a=0;a<65536;++a){uint8_t v[]={uint8_t(a),uint8_t(a>>8)};need(modbus_crc16(v,2)==crc16(v,2),"CRC reference");}for(unsigned n=0;n<=254;++n)need(modbus_crc16(b,n)==crc16(b,n),"CRC length reference");uint8_t known[]={2,7};need(modbus_crc16(known,2)==0x1241,"spec CRC");
#ifdef CURRENT_SERIAL
 for(int len:{-1,0,1,255}){reset();need(modbus_send(b,len)==-1&&tx.empty()&&!de,"bad length send");++cases;}reset();need(modbus_send(nullptr,6)==-1&&!de,"null send");++cases;
#endif
 reset();need(receive(b,256,4011,50000)==0,"no response");++cases;
 reset();feed(20000,1146);need(receive(b,256,4011,100000)==8,"late first byte");++cases;
 reset();feed(500,500);need(receive(b,3,4011,50000)==-1,"overflow");++cases;
 reset();for(unsigned i=0;i<30;++i)rx.push_back({1000+i*1000,uint8_t(i)});need(receive(b,256,4011,10000)==-2,"partial timeout");++cases;
 reset();offset=UINT32_MAX-1000;feed(2000,1146);need(receive(b,256,4011,100000)==8,"counter wrap");++cases;
 reset();need(receive(nullptr,1,4011,50000)==-1,"null RX");++cases;
 reset();need(receive(b,0,4011,50000)==-1&&receive(b,257,4011,50000)==-1,"capacity argument");++cases;
 reset();need(receive(b,256,0,50000)==-1&&receive(b,256,4011,1000)==-1&&receive(b,256,4011,0x80000000u)==-1,"timer argument");++cases;
 printf("SERIAL_PASS cases=%u CRC_pairs=65536 CRC_lengths=255\n",cases);return 0;}
 return 1;}catch(const std::exception&e){fprintf(stderr,"SERIAL_INVARIANT: %s\n",e.what());return 1;}catch(const Limit&){fprintf(stderr,"SERIAL_READ_LIMIT\n");return 2;}}
`);
for(const label of ['before','current'])run(['clang++','-std=c++20','-O1','-g','-Wall','-Wextra','-Werror','-fsanitize=address,undefined','-I','native-include',...(label==='current'?['-DCURRENT_SERIAL']:[]),'-DSEND_SOURCE="'+label+'-send.c"','-DRECEIVE_SOURCE="'+label+'-receive.c"','serial.cpp','-o',label+'-serial']);
for(const [mode,marker]of [['invalid','zero-length'],['guard','enable guard'],['overflow','truncated'],['first','latency']])run(['./before-serial',mode],[marker],1);
run(['./current-serial'],['SERIAL_PASS cases=16 CRC_pairs=65536']);
write('numeric.mjs',String.raw`import assert from 'node:assert/strict';import {writeFileSync} from 'node:fs';
const f=168e6,dtg=v=>v<128?v:v<192?(64+(v&63))*2:v<224?(32+(v&31))*8:(32+(v&31))*16;
const dt=Array.from({length:256},(_,v)=>dtg(v));assert.equal(dt[42],42);assert.equal(dt[127],127);assert.equal(dt[128],128);assert.equal(dt[191],254);assert.equal(dt[192],256);assert.equal(dt[223],504);assert.equal(dt[224],512);assert.equal(dt[255],1008);for(let i=1;i<256;i++)assert.ok(dt[i]>dt[i-1]);
assert.equal(42/f*1e9,250);assert.equal(f/(2*4200),20000);assert.equal(f/8400,20000);assert.equal(f/1680,100000);
assert.equal((65536&65535),0);assert.ok(65535/65536<1);assert.notEqual(8400-42,8400); // static endpoint is not a shortened periodic pulse
const candidates=[];
for(const [brp,ntq]of [[2,21],[3,14]])for(let prop=1;prop<=15;prop++)for(let p1=1;p1<=16-prop;p1++)for(let p2=2;p2<=8;p2++){
 if(1+prop+p1+p2!==ntq)continue;const sjw=Math.min(4,p1);if(sjw>p2)continue;
 const df=Math.min(Math.min(p1,p2)/(2*(13*ntq-p2)),sjw/(20*ntq)),ns=prop*brp/42e6*1e9;
 candidates.push({brp,ntq,prop,p1,p2,sjw,ns,df,length:(ns-500)/10,can20:p2===Math.max(p1,2),hartwich:p2===p1||p2===p1+1});
}
const frontier=candidates.filter(a=>a.length>=1&&!candidates.some(b=>b.ns>=a.ns-1e-8&&b.df>=a.df-1e-12&&(b.ns>a.ns+1e-8||b.df>a.df+1e-12)));
const expected=[[2,21,11,4,5],[2,21,12,4,4],[2,21,13,3,4],[3,14,9,2,2],[2,21,14,2,4],[3,14,10,1,2]];
assert.equal(frontier.length,6);for(const row of expected)assert.ok(frontier.some(x=>[x.brp,x.ntq,x.prop,x.p1,x.p2].every((v,i)=>v===row[i])));
assert.ok(Math.abs(Math.max(...candidates.map(x=>x.ns))-10000/14)<1e-8);assert.ok(795>10000/14);assert.ok(700<=10000/14&&720>10000/14);assert.ok(795>1000*15/19);
const sjwRow=frontier.find(x=>x.brp===3&&x.prop===9);assert.ok(Math.abs(sjwRow.df-1/180)<1e-12);assert.ok(Math.abs(1/(20*14)*100-.357142857)<1e-8);
const bias=[];for(const nodes of [2,32])for(const rb of [450,523,650]){const load=1/(1/60+nodes/12000),mv=5000*load/(2*rb+load);bias.push({nodes,rb,mv});}
assert.deepEqual(bias.map(x=>Math.round(x.mv)),[310,269,218,272,236,191]);assert.ok(bias[5].mv<200);assert.ok(Math.abs(4.75/(.25*(1/375+4/120))-527.7777777778)<1e-8);
assert.equal(Math.ceil(3.5*11/9600*1e6),4011);assert.equal(Math.ceil(1.5*11/9600*1e6),1719);assert.equal((32-20)/.125,96);assert.ok(Math.abs(100e-9/10*.78*9.8e8-7.644)<1e-9);
writeFileSync('numeric-results.json',JSON.stringify({dtgValues:dt,canCandidates:candidates.length,canFrontier:frontier,bias,modbusT35Us:4011,endpoint16BitDuty:65535/65536,scope:'conditional arithmetic, not a physical bus or hardware timer'},null,2)+'\n');console.log('NUMERIC_PASS DTG256, CAN frontier6, bias6, endpoint and Modbus ceil');
`);
run(['node','numeric.mjs'],['NUMERIC_PASS']);
const flags=['-mcpu=cortex-m4','-mthumb','-O2','-ffreestanding','-I',core,'-Wall','-Wextra','-Werror'];
run(['arm-none-eabi-gcc',...flags,'-DSTM32F407xx','-I',f4,'-c','can-btr.c','-o','can-btr.o']);
run(['arm-none-eabi-objdump','-d','can-btr.o'],['011a0002']);
for(const name of ['send','receive'])run(['arm-none-eabi-gcc',...flags,'-DSTM32L475xx','-I',l4,'-c','current-'+name+'.c','-o',name+'.o']);
copyFileSync('/private/tmp/modern-gpio-uart-spi-20261202/final/io.c',join(lab,'io.c'));copyFileSync('/private/tmp/modern-gpio-uart-spi-20261202/final/link.ld',join(lab,'link.ld'));
write('modbus-main.c',String.raw`#include "stm32l4xx.h"
#include <stdint.h>
#include <stddef.h>
int modbus_send(const uint8_t*,int);uint16_t modbus_crc16(const uint8_t*,size_t);void pr(const char*,...);
// QEMU fixture uses reset MSI4MHz, actual DE timing is unmodeled.
void rs485_delay_us(uint32_t us){for(volatile uint32_t i=0;i<us*4;i++) { }}
int main(void){RCC->AHB2ENR|=RCC_AHB2ENR_GPIOAEN;(void)RCC->AHB2ENR;RCC->APB2ENR|=RCC_APB2ENR_USART1EN;(void)RCC->APB2ENR;
GPIOA->BSRR=1u<<21;GPIOA->MODER=(GPIOA->MODER&~((3u<<10)|(3u<<18)|(3u<<20)))|(1u<<10)|(2u<<18)|(2u<<20);GPIOA->AFR[1]=(GPIOA->AFR[1]&~((15u<<4)|(15u<<8)))|(7u<<4)|(7u<<8);
USART1->CR1=0;USART1->CR2=0;USART1->BRR=417;USART1->CR1=USART_CR1_M0|USART_CR1_PCE|USART_CR1_TE|USART_CR1_RE|USART_CR1_UE;
uint8_t spec[]={2,7},req[]={1,3,0,0,0,10};unsigned before=(GPIOA->ODR>>5)&1;int r=modbus_send(req,6);pr("MODBUS_QEMU crc=%04x DE=%u/%u send=%u CR1=%08x\n",modbus_crc16(spec,2),before,(GPIOA->ODR>>5)&1,(unsigned)r,USART1->CR1);return r;}
`);
run(['arm-none-eabi-gcc',...flags,'-DSTM32L475xx','-I',l4,'-nostdlib','-T','link.ld','io.c','current-send.c','modbus-main.c','-lgcc','-o','modbus.elf']);
write('fault-io.c',read(join(lab,'io.c')).replace('__attribute__((section(".vectors"),used))const void*vectors[]={(void*)0x20010000,Reset_Handler};',String.raw`void HardFault_Handler(void){unsigned bfar=*(volatile unsigned*)0xe000ed38u,cfsr=*(volatile unsigned*)0xe000ed28u;pr("QEMU_MMIO_FAULT CFSR=%08x BFAR=%08x\n",cfsr,bfar);uint32_t a[]={0x20026u,1};sh(0x20,a);for(;;){}}
__attribute__((section(".vectors"),used))const void*vectors[]={(void*)0x20010000,Reset_Handler,0,HardFault_Handler};`));
run(['arm-none-eabi-gcc',...flags,'-DSTM32L475xx','-I',l4,'-nostdlib','-T','link.ld','fault-io.c','current-send.c','modbus-main.c','-lgcc','-o','modbus-original-fault.elf']);
run(['qemu-system-arm','-M','b-l475e-iot01a','-kernel','modbus-original-fault.elf','-display','none','-monitor','none','-serial','file:original-uart.bin','-nic','none','-semihosting-config','enable=on,target=native'],['QEMU_MMIO_FAULT','BFAR=40013828'],1);
write('qemu-send.c',read(join(lab,'current-send.c')).replace('USART1->TDR = b;', '*(volatile uint32_t *)((uintptr_t)USART1 + 0x28u) = b; /* QEMU-only width adaptation */'));
run(['arm-none-eabi-gcc',...flags,'-DSTM32L475xx','-I',l4,'-nostdlib','-T','link.ld','io.c','qemu-send.c','modbus-main.c','-lgcc','-o','modbus-qemu.elf']);
const observed=run(['qemu-system-arm','-M','b-l475e-iot01a','-kernel','modbus-qemu.elf','-display','none','-monitor','none','-serial','file:uart.bin','-nic','none','-semihosting-config','enable=on,target=native'],['MODBUS_QEMU crc=1241 DE=0/0 send=0']);
const serialHex=readFileSync(join(lab,'uart.bin')).toString('hex');assert.equal(serialHex,'01030000000ac5cd');write('qemu-observation.json',JSON.stringify({version:'11.1.4',output:observed,serialHex,semihostingExit:0,physicalDeTimingValidated:false,fullRtuComplianceValidated:false,tdrWriteWidenedForQemu:true,originalHalfwordCodeExecutedSuccessfully:false},null,2)+'\n');
write('source-manifest.json',JSON.stringify(files.map(file=>({file:join(root,file),sha256:createHash('sha256').update(read(join(root,file))).digest('hex')})),null,2)+'\n');
write('dependency-sha256.json',JSON.stringify([join(f4,'stm32f407xx.h'),join(l4,'stm32l475xx.h'),join(core,'core_cm4.h'),...['calc_bittiming.c','bittiming.c','bxcan.c','modbus-rtu.c'].map(f=>join(deps,f))].map(file=>({file,sha256:createHash('sha256').update(readFileSync(file)).digest('hex')})),null,2)+'\n');
console.log('PASS PWM9 / Linux CAN14 / native serial16+CRC / numeric / ARM / QEMU frame. Evidence: '+lab);
