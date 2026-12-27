import assert from 'node:assert/strict';
import {readFileSync, writeFileSync, mkdirSync, readdirSync, statSync, utimesSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {join, resolve} from 'node:path';
import {createHash} from 'node:crypto';

// No downloads or repository content writes. All generated firmware stays in work.
// MODERN_TOOLCHAIN_ONLY=02        stop after 3-02
// MODERN_TOOLCHAIN_NO_QEMU=1      build and inspect everything, start no guest; the report says PARTIAL
// MODERN_TOOLCHAIN_UNICORN=DIR    site-packages with unicorn 2.1.4, for run.py of 3-04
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
// Guests go through these two, so that a run without QEMU lists what it left out.
const noQemu=process.env.MODERN_TOOLCHAIN_NO_QEMU==='1',skipped=[];
const guest=(args,markers=[],expected=0,cwd=work)=>{if(!noQemu)return run(args,markers,expected,cwd);skipped.push(`QEMU: ${args.join(' ')}`);return null;};
// Titled files of one chapter, written to their own directory.
const titledOf=n=>new Map([...sources[n-1].text.matchAll(/^```\w+ title="([^"]+)"\n([\s\S]*?)^```/gm)].map(m=>[m[1],m[2]]));
function unpack(n,dir,names){
 const files=titledOf(n);mkdirSync(dir,{recursive:true});
 for(const f of names){assert.ok(files.has(f),`${n} ${f}`);writeFileSync(join(dir,f),files.get(f));}
}
// Compare output with a quoted transcript line by line; a line of "..." stands for any number of lines.
function sameLines(output,quoted,what){
 const got=output.split('\n').map(x=>x.trim()).filter(Boolean);let at=0,gap=false;
 for(const line of quoted.map(x=>x.trim()).filter(Boolean)){
  if(line==='...'){gap=true;continue;}
  const i=gap?got.indexOf(line,at):at;
  assert.ok(i>=0&&got[i]===line,`${what}\nquoted: ${line}\ngot:\n${output}`);at=i+1;gap=false;
 }
 assert.ok(gap||at===got.length,`${what}: more output than quoted\n${output}`);
}
const cc='arm-none-eabi-gcc', flags=['-mcpu=cortex-m4','-mthumb','-O1','-ffreestanding','-fno-builtin','-Wall','-Wextra'];
const version=run([cc,'--version']);if(!noQemu)run(['qemu-system-arm','--version']);
assert.ok(run([cc,'-print-file-name=libc.a']).trim()!=='libc.a','newlib is required');
run([cc,'-dumpmachine'],['arm-none-eabi']);run([cc,...flags,'-print-multi-directory']);
// 3-02: the article's own blocks, its flags, and the output lines it quotes.
const p2=join(work,'pipeline');mkdirSync(p2,{recursive:true});
const named2=[...sources[1].text.matchAll(/^```c title="([^"]+)"\n([\s\S]*?)^```/gm)].map(m=>[m[1],m[2]]);
const block2=(f,i=0)=>{const b=named2.filter(x=>x[0]===f)[i];assert.ok(b,`2 ${f} #${i+1}`);return b[1];};
const put2=(f,s)=>writeFileSync(join(p2,f),s), get2=f=>readFileSync(join(p2,f),'utf8');
const quoted2=s=>assert.ok(sources[1].text.includes(s),`3-02 no longer quotes: ${s}`);
const app=['-mcpu=cortex-m4','-mthumb','-O2','-Wall','-Wextra'], m0clz=['-mcpu=cortex-m0','-mthumb','-O2'], bare2=['-nostdlib','-Wl,-e,main','-Wl,-Ttext=0x08000000'];
const cc2=(args,markers=[],expected=0)=>run([cc,...args],markers,expected,p2);
for(const f of ['timer.c','clz.c','e4.c','delay.c','area.c'])put2(f,block2(f));
assert.equal(named2.filter(x=>x[0]==='clock.h').length,2,'3-02 needs the wrong and the fixed clock.h');
// Wrong macro: no diagnostics, -1 in .s, unparenthesised text in .i. Fixed macro: 15.
for(const [i,expr,insn]of [[0,'return 16000000 / 16000000 / 16 - 1;',/^\tmov\tr0, #-1\n\tbx\tlr$/m],[1,'return 16000000 / (16000000 / 16) - 1;',/^\tmovs\tr0, #15\n\tbx\tlr$/m]]){
 put2('clock.h',block2('clock.h',i));
 assert.equal(cc2([...app,'-save-temps','-c','timer.c']),'','timer.c must build without diagnostics');
 quoted2(expr);assert.ok(get2('timer.i').includes(expr),expr);assert.match(get2('timer.s'),insn);
}
const timerDump=run(['arm-none-eabi-objdump','-d','timer.o','--disassemble=timer_prescaler'],[],0,p2).trimEnd().split('\n').slice(-2).join('\n');
quoted2(timerDump);
// clz.c: passes -fsyntax-only and -S, stops in the assembler; -flto moves the error to the link.
cc2([...m0clz,'-fsyntax-only','clz.c']);cc2([...m0clz,'-S','clz.c','-o','clz-only.s']);
const clzError="Error: selected processor does not support `clz r3,r0' in Thumb mode";quoted2(clzError);
cc2([...m0clz,'-save-temps','-c','clz.c'],['clz.s: Assembler messages:','clz.s:28: '+clzError],1);
const clzLines=get2('clz.s').split('\n').slice(26,28).join('\n');quoted2(clzLines);
put2('clz-main.c','unsigned highest_bit(unsigned);\nint main(void){return highest_bit(5);}\n');
cc2([...m0clz,'-flto','-c','clz.c','-o','clz-lto.o']);cc2([...m0clz,'-flto','-c','clz-main.c','-o','clz-main.o']);
cc2([...m0clz,'-flto',...bare2,'clz-lto.o','clz-main.o','-o','clz-lto.elf'],['Assembler messages:','collect2: error:'],1);
// Front-end errors do not move: the misspelled call still stops at -c with -flto.
put2('typo.c','int main(void) {\n    dely_ms(500);\n    for (;;) {}\n}\n');
for(const extra of [[],['-flto']])cc2([...app,...extra,'-c','typo.c'],["typo.c:2:5: error: implicit declaration of function 'dely_ms'"],1);
cc2([...app,'-std=gnu89',...bare2,'typo.c','-o','typo.elf'],["warning: implicit declaration of function 'dely_ms'","undefined reference to `dely_ms'"],1);
// e4.c + delay.c: undefined name, then library order.
cc2([...app,'-c','e4.c']);cc2([...app,'-c','delay.c']);
quoted2(run(['arm-none-eabi-nm','e4.o'],[],0,p2).trimEnd());
run(['arm-none-eabi-ar','rcs','libdelay.a','delay.o'],[],0,p2);
const undefinedDelay="e4.c:(.text.startup+0x6): undefined reference to `delay_ms'";quoted2(undefinedDelay);
for(const args of [['e4.o'],['-L.','-ldelay','e4.o']])cc2([...app,...bare2,...args,'-o','bad.elf'],[undefinedDelay,'collect2: error: ld returned 1 exit status'],1);
cc2([...app,...bare2,'e4.o','-L.','-ldelay','-o','app.elf']);
quoted2(run(['arm-none-eabi-nm','app.elf'],[],0,p2).split('\n').filter(x=>/main|delay/.test(x)).join('\n'));
// area.c: square() has a label at -O0 only, and GCC reports the inlining.
const labels=()=>get2('area.s').split('\n').filter(x=>x.endsWith(':'));
cc2([...app,'-S','area.c']);assert.deepEqual(labels(),['area:']);
cc2([...app,'-O0','-S','area.c']);assert.deepEqual(labels().sort(),['area:','square:']);
const inlined='area.c:2:29: optimized:  Inlining square/0 into area/1.';quoted2(inlined);cc2([...app,'-c','-fopt-info-inline','area.c'],[inlined]);
// Link fixtures used by the archive/GC (3-10) checks below. Not article text.
write('main.c','#include <stdint.h>\nint main(void){uint32_t pin=1<<5;return pin;}\n');
write('pipeline-startup.c',`#include <stdint.h>
extern uint32_t _estack;
extern int main(void);
void Reset_Handler(void){(void)main();for(;;){}}
__attribute__((section(".isr_vector"),used)) void (*vectors[])(void)={(void (*)(void))&_estack,Reset_Handler};
`);
write('pipeline.ld',`MEMORY { FLASH (rx) : ORIGIN = 0x08000000, LENGTH = 1M
         RAM  (rwx) : ORIGIN = 0x20000000, LENGTH = 128K }
ENTRY(Reset_Handler)
SECTIONS {
  .isr_vector : { KEEP(*(.isr_vector)) } > FLASH
  .text : { *(.text*) *(.rodata*) } > FLASH
  .data : { *(.data*) } > RAM AT > FLASH
  .bss  : { *(.bss*) *(COMMON) } > RAM
  _estack = ORIGIN(RAM) + LENGTH(RAM);
}
`);
run([cc,...flags,'-c','main.c','-o','main.o']);
run([cc,...flags,'-c','pipeline-startup.c','-o','pipeline-startup.o']);
run([cc,...flags,'-nostdlib','-T','pipeline.ld','pipeline-startup.o','main.o','-o','pipeline.elf']);
run(['arm-none-eabi-readelf','-h','main.o'],['REL (Relocatable file)','ARM']);
if(process.env.MODERN_TOOLCHAIN_ONLY==='02'){console.log(JSON.stringify({status:'PASS',scope:'3-02 only',work,compiler:version.split('\n')[0],commandCount:commands.length},null,2));process.exit(0);}
// Chapter 3-03: one good image, six broken ones, and the checker that tells them apart.
const titled=new Map([...sources[2].text.matchAll(/^```\w+ title="([^"]+)"\n([\s\S]*?)^```/gm)].map(m=>[m[1],m[2]]));
const elf=join(work,'elf');mkdirSync(elf,{recursive:true});
for(const f of ['board.h','main.c','filter.c','startup.c','reset.s','link.ld','build.sh','run.sh','check.sh','elfcheck.py']){assert.ok(titled.has(f),`3 ${f}`);writeFileSync(join(elf,f),titled.get(f));}
run(['sh','build.sh'],[],0,elf);
run(['arm-none-eabi-readelf','-r','main.o'],['R_ARM_THM_CALL','smooth'],0,elf);
run(['arm-none-eabi-readelf','-SWl','good.elf'],['.bss','NOBITS','.debug_info','LOAD'],0,elf);
guest(['sh','run.sh','good.elf'],['gain=7','timer ok'],0,elf);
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
// 3-04: the article's script, its section table, and what each broken line does to the image.
const p4=join(work,'linker');unpack(4,p4,['board.ld','startup.c','main.c','build.sh','break.sh','run.py']);
const quoted4=s=>assert.ok(sources[3].text.includes(s),`3-04 no longer quotes: ${s}`);
const basic=readFileSync(join(p4,'board.ld'),'utf8');write('basic.ld',basic);
const headers=(file,dir)=>new Map(run(['arm-none-eabi-objdump','-h',file],[],0,dir).split('\n').map(x=>x.trim().split(/\s+/)).filter(x=>/^\d+$/.test(x[0])).map(x=>[x[1],{size:parseInt(x[2],16),vma:parseInt(x[3],16),lma:parseInt(x[4],16),line:x.join(' ')}]));
const link4=(name,script,extra=[])=>{writeFileSync(join(p4,name+'.ld'),script);run(['sh','build.sh',name+'.ld',name+'.elf',...extra],[],0,p4);return headers(name+'.elf',p4);};
const edit4=(from,to)=>{const s=basic.replace(from,to);assert.notEqual(s,basic,`3-04 board.ld has no ${from}`);return s;};
const good4=link4('good',basic),inSram=a=>a>=0x20000000&&a<0x20020000,inFlash=a=>a>=0x08000000&&a<0x08100000;
const table4=sources[3].text.replace(/ +/g,' ');
for(const s of ['.isr_vector','.text','.data','.bss','._heap_stack'])assert.ok(table4.includes(good4.get(s).line),`3-04 no longer quotes: ${good4.get(s).line}`);
assert.ok(inSram(good4.get('.data').vma)&&inFlash(good4.get('.data').lma));
assert.equal(link4('no-keep',edit4('KEEP(*(.isr_vector))','*(.isr_vector)')).get('.isr_vector').size,0);
assert.ok(inSram(link4('no-at',edit4(' AT > FLASH','')).get('.data').lma));
const noStar=link4('no-star',edit4('*(.data*)','*(.data)'));assert.ok(!noStar.get('.data')?.size&&noStar.get('.data.target_rpm').size===4);
const overflow4="region `SRAM' overflowed by 504 bytes";quoted4(overflow4.replaceAll('`',"'"));
run(['sh','build.sh','good.ld','big.elf','-DBIG=130000'],[overflow4],1,p4);
if(process.env.MODERN_TOOLCHAIN_UNICORN){
 // run.py emulates only the CPU core. One of the images makes a 403 MB flash.bin, which break.sh deletes.
 const py={...env,PYTHONPATH:resolve(process.env.MODERN_TOOLCHAIN_UNICORN),PYTHONDONTWRITEBYTECODE:'1'};
 const emulate=args=>{const r=spawnSync('sh',args,{cwd:p4,env:py,encoding:'utf8',timeout:120000});const output=(r.stdout??'')+(r.stderr??'');commands.push({args:['sh',...args],cwd:p4,status:r.status,output});return output;};
 const good=emulate(['-c','python3 run.py good.elf']);assert.ok(good.trim());quoted4(good);
 const cases=new Map(emulate(['-c','sh break.sh 2>&1']).split(/^== /m).slice(1).map(x=>[x.slice(0,x.indexOf('\n')),x]));
 for(const [name,marker]of [['ENTRY has a typo','target_rpm = 1500'],['no KEEP','crashed:'],['.text without the star','target_rpm = 1500'],['no .rodata line','target_rpm = 1500'],['no AT > FLASH','target_rpm = 2779096485'],['.data without the star','target_rpm = 2779096485'],['.bss without the star','a5a5a5a5 a5a5a5a5 a5a5a5a5 a5a5a5a5'],['big buffer, no reserve','target_rpm = 1500']])assert.ok(cases.get(name)?.includes(marker),`3-04 ${name}\n${cases.get(name)}`);
}else skipped.push('unicorn: run.py and break.sh of 3-04');
const init=extract(6,'text','.preinit_array :');
const fini=`.fini_array : { PROVIDE_HIDDEN(__fini_array_start = .); KEEP(*(SORT_BY_INIT_PRIORITY(.fini_array.*))) KEEP(*(.fini_array)) PROVIDE_HIDDEN(__fini_array_end = .); } > FLASH\n`;
const initialized=basic.replace('    .data :',init+fini+'    .data :');write('initialized.ld',initialized);
const hard=['-mfpu=fpv4-sp-d16','-mfloat-abi=hard'];
for(const f of ['vectors','semi'])run([cc,...flags,...hard,'-c',f+'.c','-o',f+'.o']);
const qemu=(elf,markers,expected=0)=>guest(['qemu-system-arm','-M','netduinoplus2','-nographic','-monitor','none','-serial','none','-nic','none','-semihosting-config','enable=on,target=native','-kernel',elf],markers,expected);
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
// 3-05: all files of the recipe, then every command that the text shows with its output.
const p5=join(work,'advanced');
unpack(5,p5,['mem.ld','slot-a.ld','app.ld','board.h','board.c','boot-table.c','boot-hand.c','main.c','filter.h','filter.cpp','resets.c','service.c','vectors-ram.c','build.sh','run.sh','bootcheck.py','check.sh','break.sh']);
writeFileSync(join(p5,'elfcheck.py'),titled.get('elfcheck.py'));
run(['sh','build.sh'],[],0,p5);
let transcripts=0,guests=0;
for(const [,body]of sources[4].text.matchAll(/^```text\n(\$ [\s\S]*?)^```/gm))for(const part of body.split(/^\$ /m).slice(1)){
 const [command,...quoted]=part.split('\n');transcripts++;
 if(!quoted.some(x=>x.trim())){run(['sh','-c',command],[],0,p5);continue;}
 const isGuest=/\brun\.sh\b/.test(command);guests+=isGuest;
 // Some of these end with the exit status of a check that is meant to fail, so only the text is compared.
 const output=(isGuest?guest:run)(['sh','-c',command+'; true'],[],0,p5);
 if(output!==null)sameLines(output,quoted,`3-05: ${command}`);
}
assert.ok(transcripts>=15&&guests>=9,`3-05 shows only ${transcripts} commands, ${guests} of them guests`);
guest(['sh','-c','sh run.sh app.elf'],['filter size = 0x0000000c','  runs at     0x2000018c'],0,p5);
// The same facts read from the files, so that a run without QEMU still checks them.
const app5=headers('app.elf',p5),service5=headers('service.elf',p5),far5=headers('far.elf',p5),resets5=headers('resets.elf',p5);
for(const s of ['.ramfunc','.data'])assert.ok(inSram(app5.get(s).vma)&&inFlash(app5.get(s).lma),s);
assert.ok(app5.get('.ccmdata').vma>>>16===0x1000&&inFlash(app5.get('.ccmdata').lma));
assert.equal(service5.get('.ovl_test').vma,service5.get('.ovl_cal').vma);
assert.equal(service5.get('.ovl_cal').lma,service5.get('.ovl_test').lma+service5.get('.ovl_test').size);
assert.equal(far5.get('.ovl_test').lma,0x08080000);assert.equal(far5.get('.ovl_cal').lma,0x08080000+far5.get('.ovl_test').size);
assert.ok(resets5.get('.noinit').size>=8);
run(['arm-none-eabi-readelf','-SW','resets.elf'],['.noinit','NOBITS'],0,p5);
for(const [f,size]of [['app',1180],['bad-no-noload',2204]]){
 run(['arm-none-eabi-objcopy','-O','binary',f+'.elf',f+'.bin'],[],0,p5);assert.equal(statSync(join(p5,f+'.bin')).size,size);
 assert.ok(sources[4].text.includes(size.toLocaleString('en-US')+'바이트'),`3-05 no longer quotes ${size}`);
}
// 3-06: article's C++ main and exact assembly, linked against actual newlib.
write('ctor.cpp',extract(6,'cpp','extern "C" void SystemInit'));
run(['arm-none-eabi-g++',...flags,...hard,'-include','support.h','-fno-exceptions','-fno-rtti','-c','ctor.cpp','-o','ctor.o']);
run([cc,...flags,...hard,'-nostartfiles','-T','initialized.ld','startup.s','vectors.o','semi.o','ctor.o','-o','ctor.elf']);
qemu('ctor.elf',['1. SystemInit','2. Sensor() constructor, boot_magic = 0x5EED1234','3. main: s_sensor.ready = 0x00000001','float 1.5*2 = 0x00000003']);
write('no-ctor.s',startup.replace('    bl      __libc_init_array','    nop'));
run([cc,...flags,...hard,'-nostartfiles','-T','initialized.ld','no-ctor.s','vectors.o','semi.o','ctor.o','-o','no-ctor.elf']);
const noCtor=qemu('no-ctor.elf',['s_sensor.ready = 0x00000000']);if(noCtor!==null)assert.ok(!noCtor.includes('2. Sensor()'));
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
 if(outputs[name]!==null)assert.ok(!outputs[name].includes('destructor my_fini'));
 if(name!=='nano'&&outputs[name]!==null)assert.ok(outputs[name].includes('pi 3.141590'));
 run(['arm-none-eabi-size',name+'.elf']);
}
// 3-08: the article's allocator with the article's own linker script (top.ld).
write('heap.ld',extract(8,'text','_Min_Heap_Size  = 0x200'));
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
const report={status:skipped.length?'PARTIAL':'PASS',skipped,work,compiler:version.split('\n')[0],commandCount:commands.length,chapters:sources.map(x=>({file:x.file,sha256:createHash('sha256').update(x.text).digest('hex')})),validated:skipped.length?'only what commands.json lists; see skipped':['preprocess/assemble/link','ELF good image/six broken images/checker/bin stripping','startup data copy and poisoned bss clear','3-04 section table and broken scripts','3-05 every quoted command and output','newlib constructors and skipped-ctor negative','newlib/nano/nano-float exit order','heap exhaustion/zero/overflow no state mutation','sbrk INT_MIN/INT_MAX/exact limit/shrink','optimization and LTO','archive/GC/bad order','Make/CMake presets/linker dependency'],limits:['QEMU functional behavior, no silicon performance measurement','historical Debian size/address tables are scoped historical results; not byte-for-byte revalidated','HAL vendor family and external GitHub Actions jobs not executed','picolibc and ARM Linux sysroot examples not executed']};
write('report.json',JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report,null,2));
