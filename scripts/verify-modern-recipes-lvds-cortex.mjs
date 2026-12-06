import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync,writeFileSync,mkdirSync,copyFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {resolve,join} from 'node:path';
const lab=resolve(process.env.MODERN_CORE_WORK??`/private/tmp/modern-lvds-cortex-20261202/run-${Date.now()}`);mkdirSync(lab,{recursive:true});
const root='src/content/blog/embedded/modern-recipes',before='/private/tmp/modern-lvds-cortex-20261202/before',deps='/private/tmp/modern-lvds-cortex-20261202/deps';
const dsp=join(deps,'CMSIS-DSP-1.16.2'),core=join(deps,'CMSIS_6-69b5aa3/CMSIS/Core/Include'),llvm='/opt/homebrew/opt/llvm/bin/clang';
const files=['part1-12-lvds-differential.md','part2-01-cortex-m-comparison.md','part2-02-cortex-a-comparison.md'];
const read=p=>readFileSync(p,'utf8'),write=(n,s)=>writeFileSync(join(lab,n),s),records=[];
function run(args,markers=[],expected=0){const r=spawnSync(args[0],args.slice(1),{cwd:lab,encoding:'utf8',timeout:90000,maxBuffer:8*1024*1024});const output=(r.stdout??'')+(r.stderr??'');records.push({command:args,status:r.status,signal:r.signal,expectedStatus:expected,output});write('commands.json',JSON.stringify(records,null,2)+'\n');assert.equal(r.status,expected,output);for(const m of markers)assert.ok(output.includes(m),m+'\n'+output);return output;}
const block=(s,lang,needle)=>{const b=[...s.matchAll(new RegExp('^```'+lang+'\\n([\\s\\S]*?)^```','gm'))].find(b=>b[1].includes(needle));assert.ok(b,needle);return b[1];};
run(['clang','--version']);run([llvm,'--version']);run(['arm-none-eabi-gcc','--version']);run(['qemu-system-arm','--version']);run(['iverilog','-V']);
const lv=block(read(join(root,files[0])),'verilog','OBUFDS #');write('lvds-fragment.v',lv);
for(const n of ['OBUFDS.v','IBUFDS.v','IOBUFDS.v','glbl.v'])copyFileSync(join(deps,n),join(lab,n));
write('lvds_tb.v',String.raw`module tb;
reg clk_int=0,DATA_P=0,DATA_N=1;wire CLK_P,CLK_N,data_int,bias;
`+lv+String.raw`
IBUFDS #(.IOSTANDARD("LVDS_25"),.DQS_BIAS("TRUE")) bias_buf(.O(bias),.I(DATA_P),.IB(DATA_N));
initial begin
 #200000;clk_int=0;#10;if(CLK_P!==0||CLK_N!==1)$fatal(1,"O0");
 clk_int=1;#10;if(CLK_P!==1||CLK_N!==0)$fatal(1,"O1");
 force glbl.GTS=1;#10;if(CLK_P!==1'bz||CLK_N!==1'bz)$fatal(1,"GTS");release glbl.GTS;#10;if(CLK_P!==1||CLK_N!==0)$fatal(1,"GTS release");
 DATA_P=1;DATA_N=0;#10;if(data_int!==1)$fatal(1,"I10");
 DATA_P=0;DATA_N=1;#10;if(data_int!==0)$fatal(1,"I01");
 DATA_P=1'bz;DATA_N=1'bz;#10;if(data_int!==1'bx||bias!==0)$fatal(1,"open bias");
 DATA_P=1'bx;DATA_N=0;#10;if(data_int!==1'bx)$fatal(1,"unknown");
 $display("LVDS_UNISIM_PASS cases=8; digital only, no analog eye or common-mode validation");$finish;
end
endmodule
`);
run(['iverilog','-g2012','-s','tb','-s','glbl','-o','lvds','lvds_tb.v','OBUFDS.v','IBUFDS.v','glbl.v']);run(['vvp','-n','lvds'],['LVDS_UNISIM_PASS cases=8']);
for(const [label,dir]of [['before',before],['current',root]])write(label+'-dot.c',block(read(join(dir,files[1])),'c','dot_q15'));
write('acle.c',block(read(join(root,files[1])),'c','mac2'));write('fir-wrapper.c',block(read(join(root,files[1])),'c','arm_fir_instance_q15'));
const vectors=[[],[32767],[-32768,-32768],[32767,-32768,123],Array.from({length:7},(_,i)=>i*3211-10000),Array.from({length:15},(_,i)=>i*2000-14000),Array(64).fill(-32768)];
const cvec=vectors.map((a,k)=>{const b=a.map((_,i)=>i%3?32767:-32768),expected=a.reduce((s,v,i)=>s+BigInt(v)*BigInt(b[i]),0n);return `static const int16_t a${k}[]={${a.length?a.join(','):'0'}},b${k}[]={${b.length?b.join(','):'0'}};\nif(dot_q15(a${k},b${k},${a.length})!=${expected}LL)return ${k+1};`;}).join('\n');
write('dot-check.inc',cvec+'\nif(dot_q15(0,0,-1)!=0)return 8;\n');
write('native-dot.c','#include <stdio.h>\n#include DOT_SOURCE\nint main(void){\n#include "dot-check.inc"\nputs("DOT_PASS cases=8");return 0;}\n');
// Dedicated two-full-scale counterfactual guarantees the old signed32 overflow is exercised.
write('before-overflow.c','#include "before-dot.c"\nint main(void){int16_t v[]={-32768,-32768};volatile int32_t r=dot_q15(v,v,2);(void)r;return 0;}\n');
run(['clang','-std=c11','-O1','-g','-fsanitize=undefined','-fno-sanitize-recover=undefined','before-overflow.c','-o','before-overflow']);run(['env','UBSAN_OPTIONS=halt_on_error=1:abort_on_error=0:exitcode=1','./before-overflow'],['signed integer overflow'],1);
run(['clang','-std=c11','-O1','-g','-Wall','-Wextra','-Werror','-fsanitize=address,undefined','-DDOT_SOURCE="current-dot.c"','native-dot.c','-o','native-dot']);run(['./native-dot'],['DOT_PASS cases=8']);
const cpus=['cortex-m0plus','cortex-m3','cortex-m4','cortex-m7','cortex-m33','cortex-m55','cortex-m85'];const macros=[];
for(const cpu of cpus)for(const abi of ['soft',...(['cortex-m0plus','cortex-m3'].includes(cpu)?[]:['hard'])]){
 const args=['arm-none-eabi-gcc','-mcpu='+cpu,'-mthumb','-mfloat-abi='+abi,'-dM','-E','-x','c','/dev/null'];const out=run(args);const defs=Object.fromEntries([...out.matchAll(/^#define (__ARM_(?:FP|FEATURE_DSP|FEATURE_MVE|ARCH_\w+)) (.+)$/gm)].map(m=>[m[1],m[2]]));
 if(abi==='soft'){assert.ok(!defs.__ARM_FP&&!defs.__ARM_FEATURE_MVE);}else assert.ok(defs.__ARM_FP);
 if(cpu==='cortex-m55'&&abi==='hard')assert.equal(defs.__ARM_FEATURE_MVE,'3');macros.push({cpu,abi,defs});
}
const noDsp=run(['arm-none-eabi-gcc','-mcpu=cortex-m33+nodsp','-mthumb','-dM','-E','-x','c','/dev/null']);assert.ok(!/^#define __ARM_FEATURE_DSP /m.test(noDsp));write('macro-results.json',JSON.stringify(macros,null,2)+'\n');
const asm=[];
for(const cpu of ['cortex-m0plus','cortex-m3','cortex-m4','cortex-m55']){run(['arm-none-eabi-gcc','-mcpu='+cpu,'-mthumb','-ffreestanding','-O2','-S','current-dot.c','-o','dot-'+cpu+'.s']);asm.push({cpu,compiler:'GCC16.2.0',assembly:read(join(lab,'dot-'+cpu+'.s'))});}
for(const [name,cc,opts]of [['m55-gcc-hard','arm-none-eabi-gcc',[]],['m55-clang',llvm,['--target=arm-none-eabi']]]){run([cc,...opts,'-mcpu=cortex-m55','-mthumb','-mfloat-abi=hard','-ffreestanding','-O3','-S','current-dot.c','-o',name+'.s']);asm.push({cpu:'cortex-m55',compiler:name,assembly:read(join(lab,name+'.s'))});}
write('assembly-results.json',JSON.stringify(asm,null,2)+'\n');
run(['arm-none-eabi-gcc','-mcpu=cortex-m4','-mthumb','-ffreestanding','-O2','-c','acle.c','-o','acle.o']);run(['arm-none-eabi-objdump','-d','acle.o'],['smlad']);run(['arm-none-eabi-gcc','-mcpu=cortex-m3','-mthumb','-ffreestanding','-O2','-c','acle.c','-o','acle-m3.o'],['int16x2_t'],1);
write('soft-call.c','extern float half(float);int soft_call(float x){return (int)half(x);}\n');write('hard-float.c','float half(float x){return x*0.5f;}\n');
run(['arm-none-eabi-gcc','-mcpu=cortex-m4','-mthumb','-mfloat-abi=soft','-ffreestanding','-O2','-c','soft-call.c','-o','soft-call.o']);run(['arm-none-eabi-gcc','-mcpu=cortex-m4','-mthumb','-mfloat-abi=hard','-ffreestanding','-O2','-c','hard-float.c','-o','hard-float.o']);run(['arm-none-eabi-gcc','-mcpu=cortex-m4','-mthumb','-nostdlib','soft-call.o','hard-float.o','-lgcc','-o','bad-abi.elf'],['VFP register arguments'],1);
copyFileSync('/private/tmp/modern-gpio-uart-spi-20261202/final/io.c',join(lab,'io.c'));write('io.c',read(join(lab,'io.c')).replace('0x20010000','0x20004000'));
write('link.ld',`ENTRY(Reset_Handler)\nMEMORY { FLASH (rx) : ORIGIN = 0, LENGTH = 256K\n RAM (rwx) : ORIGIN = 0x20000000, LENGTH = 16K }\nSECTIONS { .vectors : { KEEP(*(.vectors)) } >FLASH\n .text : { *(.text*) *(.rodata*) } >FLASH\n .data : { _sdata = .; *(.data*) _edata = .; } >RAM AT>FLASH\n _sidata = LOADADDR(.data);\n .bss (NOLOAD) : { _sbss = .; *(.bss*) *(COMMON) _ebss = .; } >RAM }\n`);
write('link-secure.ld',read(join(lab,'link.ld')).replace('ORIGIN = 0,','ORIGIN = 0x10000000,').replace('ORIGIN = 0x20000000','ORIGIN = 0x30000000'));
write('io-secure.c',read(join(lab,'io.c')).replace('0x20004000','0x30004000'));
write('dot-main.c','#include "current-dot.c"\nvoid pr(const char*,...);int main(void){\n#include "dot-check.inc"\npr("ARM_DOT_PASS cases=8\\n");return 0;}\n');
const baseFlags=['-mthumb','-O2','-ffreestanding','-fno-builtin','-nostdlib','-T','link.ld','-Wall','-Wextra','-Werror'];
for(const [cpu,machine]of [['cortex-m0','microbit'],['cortex-m3','mps2-an385'],['cortex-m4','mps2-an386'],['cortex-m7','mps2-an500'],['cortex-m33','mps2-an505'],['cortex-m55','mps3-an547']]){
 const secure=['cortex-m33','cortex-m55'].includes(cpu),elf='dot-'+cpu+'.elf';run(['arm-none-eabi-gcc','-mcpu='+cpu,...baseFlags.map(v=>v==='link.ld'&&secure?'link-secure.ld':v),secure?'io-secure.c':'io.c','dot-main.c','-lgcc','-o',elf]);run(['qemu-system-arm','-M',machine,'-kernel',elf,'-display','none','-serial','none','-monitor','none','-nic','none','-semihosting-config','enable=on,target=native'],['ARM_DOT_PASS cases=8']);
}
mkdirSync(join(lab,'shim'));write('shim/string.h','#include <stddef.h>\nvoid *memcpy(void*,const void*,size_t);void *memset(void*,int,size_t);\n');write('shim/math.h','double sqrt(double);float sqrtf(float);double fabs(double);float fabsf(float);double log(double);float logf(float);double exp(double);float expf(float);double pow(double,double);float powf(float,float);double sin(double);float sinf(float);double cos(double);float cosf(float);double floor(double);float floorf(float);\n');
write('memory.c','#include <stddef.h>\nvoid*memcpy(void*d,const void*s,size_t n){unsigned char*a=d;const unsigned char*b=s;while(n--)*a++=*b++;return d;}\nvoid*memset(void*d,int v,size_t n){unsigned char*a=d;while(n--)*a++=(unsigned char)v;return d;}\n');
write('fir-main.c',String.raw`#ifndef FIR_WRAPPER
#define FIR_WRAPPER "fir-wrapper.c"
#endif
#include FIR_WRAPPER
#ifndef REF_COEFF
#define REF_COEFF 512
#endif
void pr(const char*,...);
static q15_t hist[3*BLOCK_SIZE],x[BLOCK_SIZE],y[BLOCK_SIZE];
int main(void){
#if defined(__ARM_FP) && __ARM_FP
 *(volatile unsigned*)0xe000ed88u |= 0xfu<<20;__asm volatile("dsb\nisb":::"memory");
#endif
 if(fir_init()!=ARM_MATH_SUCCESS)return 1;
 for(unsigned b=0;b<3;++b){for(unsigned i=0;i<BLOCK_SIZE;++i){unsigned n=b*BLOCK_SIZE+i;hist[n]=x[i]=(q15_t)((int)((n*1777u)%65536u)-32768);}
 fir_run(x,y);for(unsigned i=0;i<BLOCK_SIZE;++i){unsigned n=b*BLOCK_SIZE+i;int64_t sum=0;for(unsigned k=0;k<NUM_TAPS&&k<=n;++k)sum+=(int64_t)hist[n-k]*REF_COEFF;int64_t ref=sum>=0?sum/32768:-((-sum+32767)/32768);if(ref>32767)ref=32767;if(ref< -32768)ref=-32768;if(y[i]!=ref){pr("FIR_MISMATCH block=%u i=%u\n",b,i);return 2;}}}
 pr("ARM_FIR_PASS samples=768 taps=64\n");return 0;}
`);
const inc=['-I','shim','-I',join(dsp,'Include'),'-I',join(dsp,'PrivateInclude'),'-I',core],fir=join(dsp,'Source/FilteringFunctions/arm_fir_q15.c'),init=join(dsp,'Source/FilteringFunctions/arm_fir_init_q15.c');
const mve32=read(join(lab,'fir-wrapper.c')).replace('#define NUM_TAPS   64','#define NUM_TAPS   32').replace(/static const q15_t coef\[NUM_TAPS\] = \{[\s\S]*?\n\};/,'static const q15_t coef[NUM_TAPS] = {'+Array(32).fill('1024').join(',')+'};');write('fir-wrapper-mve32.c',mve32);
run(['arm-none-eabi-gcc','-mcpu=cortex-m55','-mthumb','-mfloat-abi=hard','-ffreestanding','-O2',...inc,'-c','fir-wrapper.c','-o','unsafe-fir.o'],['requires ARM_MATH_AUTOVECTORIZE'],1);
const firAssembly=[];
for(const [name,cpu,machine,extra]of [['m4','cortex-m4','mps2-an386',[]],['m4-unroll','cortex-m4','mps2-an386',['-DARM_MATH_LOOPUNROLL']],['m55-fallback','cortex-m55','mps3-an547',['-DARM_MATH_AUTOVECTORIZE']],['m55-mve32','cortex-m55','mps3-an547',['-DFIR_WRAPPER=\"fir-wrapper-mve32.c\"','-DREF_COEFF=1024']]]){
 run(['arm-none-eabi-gcc','-mcpu='+cpu,'-mthumb','-mfloat-abi=hard','-ffreestanding','-O2',...inc,...extra,'-c',fir,'-o','fir-'+name+'.o']);const dis=run(['arm-none-eabi-objdump','-d','fir-'+name+'.o']);firAssembly.push({name,counts:Object.fromEntries(['smlalbb','smlald','smlaldx','vmlalva.s16'].map(m=>[m,dis.split('\n').filter(l=>l.includes('\t'+m+'\t')).length]))});
 run(['arm-none-eabi-gcc','-mcpu='+cpu,'-mfloat-abi=hard',...baseFlags.map(v=>v==='link.ld'&&cpu==='cortex-m55'?'link-secure.ld':v),...inc,...extra,cpu==='cortex-m55'?'io-secure.c':'io.c','memory.c','fir-main.c',fir,init,'-lgcc','-o','fir-'+name+'.elf']);run(['qemu-system-arm','-M',machine,'-kernel','fir-'+name+'.elf','-display','none','-serial','none','-monitor','none','-nic','none','-semihosting-config','enable=on,target=native'],['ARM_FIR_PASS samples=768 taps=64']);
}
write('fir-codegen.json',JSON.stringify(firAssembly,null,2)+'\n');
write('legacy-fir.c',String.raw`#include "arm_math.h"
void pr(const char*,...);
static struct {q15_t state[320];q15_t guard[512];} mem;
static q15_t input[512],output[256];static const q15_t coeff[64]={512};
int main(void){*(volatile unsigned*)0xe000ed88u|=0xfu<<20;__asm volatile("dsb\nisb":::"memory");for(unsigned i=0;i<512;i++){mem.guard[i]=0x5a5a;input[i]=(q15_t)i;}arm_fir_instance_q15 s;if(arm_fir_init_q15(&s,64,coeff,mem.state,256)!=ARM_MATH_SUCCESS)return 2;arm_fir_q15(&s,input,output,256);unsigned changed=0;for(unsigned i=0;i<512;i++)changed+=mem.guard[i]!=0x5a5a;pr("LEGACY_MVE_STATE_GUARD changed=%u\n",changed);return changed?3:0;}
`);
const oldDsp=join(deps,'CMSIS-DSP-5a28089'),oldInc=['-I','shim','-I',join(oldDsp,'Include'),'-I',join(oldDsp,'PrivateInclude'),'-I',core];
run(['arm-none-eabi-gcc','-mcpu=cortex-m55','-mfloat-abi=hard',...baseFlags.map(v=>v==='link.ld'?'link-secure.ld':v),...oldInc,'io-secure.c','memory.c','legacy-fir.c',join(oldDsp,'Source/FilteringFunctions/arm_fir_q15.c'),join(oldDsp,'Source/FilteringFunctions/arm_fir_init_q15.c'),'-lgcc','-o','legacy-fir.elf']);
const legacy=run(['qemu-system-arm','-M','mps3-an547','-kernel','legacy-fir.elf','-display','none','-serial','none','-monitor','none','-nic','none','-semihosting-config','enable=on,target=native'],['LEGACY_MVE_STATE_GUARD changed='],3);
write('legacy-fir-observation.json',JSON.stringify({commit:'5a28089',actualOutput:legacy,expectedExit:3,originalMve64Safe:false,fallbackAndMve32AreSeparate:true},null,2)+'\n');
write('numeric.mjs',String.raw`import assert from 'node:assert/strict';import {writeFileSync} from 'node:fs';
const gamma=(l,z)=>(l-z)/(l+z);assert.equal(gamma(100,100),0);assert.equal(gamma(50,100),-1/3);
let v=0,wave=.247;const bounce=[];for(let n=0;n<20;n++){v+=(1+gamma(50,100))*wave;bounce.push(v);wave*=gamma(50,100);}assert.ok(Math.abs(bounce[1]-.247*4/9)<1e-12);assert.ok(Math.abs(v-.1235)<1e-9);
const micro=s=>1-.48*Math.exp(-.96*s),strip=s=>1-.347*Math.exp(-2.9*s),z=100*micro(1)/micro(2),reflection=gamma(z,100)*.247;
assert.ok(Math.abs(z-87.8)<.1&&Math.abs(reflection+.016)<.001);
const ground={rxHigher:1.125-.454/2,rxLower:2.4-.454/2-1.375};assert.ok(Math.abs(ground.rxHigher-.898)<1e-12&&Math.abs(ground.rxLower-.798)<1e-12);
const prbs=(2**31-1)/100e6;assert.ok(Math.abs(prbs-21.47483647)<1e-9);
const legacyOverflow=2*(-32768)*(-32768);assert.ok(legacyOverflow>2**31-1);assert.equal(legacyOverflow,2147483648);
writeFileSync('numeric-results.json',JSON.stringify({idealBounce:bounce,idealResidualMv:(bounce[1]-.1)*1000,geometry:{micro2:micro(2),micro1:micro(1),strip1:strip(1),z,reflection},dcGroundBoundary:ground,prbs31PeriodSeconds:prbs,legacyOverflow,physicalEyeOrCurrentModelVerified:false},null,2)+'\n');console.log('NUMERIC_PASS LVDS conditional bounce/geometry/DC/PRBS and dot overflow');
`);
run(['node','numeric.mjs'],['NUMERIC_PASS']);
write('source-manifest.json',JSON.stringify(files.map(file=>({file:join(root,file),sha256:createHash('sha256').update(read(join(root,file))).digest('hex')})),null,2)+'\n');
write('dependency-sha256.json',JSON.stringify([...['OBUFDS.v','IBUFDS.v','IOBUFDS.v','glbl.v','cortex-m-table.pdf','sn65lvds31.pdf'].map(n=>join(deps,n)),fir,init,join(core,'cmsis_gcc.h')].map(file=>({file,sha256:createHash('sha256').update(readFileSync(file)).digest('hex')})),null,2)+'\n');
console.log('PASS LVDS8, native dot8, compiler/ABI boundaries, ARM dot6 and actual CMSIS FIR3 machines, numeric. '+lab);
