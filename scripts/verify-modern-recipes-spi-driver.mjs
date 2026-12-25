import assert from 'node:assert/strict';
import {readFileSync, writeFileSync, mkdirSync} from 'node:fs';
import {resolve, join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
const file = 'src/content/blog/embedded/modern-recipes/part4-08-spi-driver.md';
const article = readFileSync(file, 'utf8');
const work = resolve(process.env.SPI_DRIVER_WORK ?? `/private/tmp/modern-spi-driver-${Date.now()}`);
mkdirSync(work, {recursive: true});
const put = (name, value) => writeFileSync(join(work, name), value);
const hash = value => createHash('sha256').update(value).digest('hex');
const sources = {};
for (const [, name, source] of article.matchAll(/^```c title="([^"]+)"\n([\s\S]*?)^```/gm)) {
  sources[name] = source; put(name, source);
}
assert.equal(Object.keys(sources).length, 5);
const env = {...process.env, PATH: (process.env.ARM_TOOLCHAIN_BIN ? process.env.ARM_TOOLCHAIN_BIN + ':' : '') + process.env.PATH};
const commands = [];
function run(args, expected = 0) {
  const r = spawnSync(args[0], args.slice(1), {cwd: work, env, encoding: 'utf8', timeout: 20000, maxBuffer: 2 ** 20});
  const output = (r.stdout ?? '') + (r.stderr ?? '');
  commands.push({args, status: r.status, expected, output}); put('commands.json', JSON.stringify(commands, null, 2));
  assert.equal(r.status, expected, `${args.join(' ')}\n${r.error ?? ''}\n${output}`); return output;
}
const versions = {cc: run([process.env.CC ?? 'clang', '--version']).split('\n')[0],
  gcc: run(['arm-none-eabi-gcc', '--version']).split('\n')[0], qemu: run(['qemu-system-arm', '--version']).split('\n')[0]};
assert.match(versions.gcc, /14\.2\.1/);
put('host.c', String.raw`#include "spi-transaction.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
extern spi_result read_flash_id(spi_bus *, uint8_t [3]);
#define CHECK(c,m) do { if (!(c)) { fprintf(stderr,"SPI_CONTRACT: %s\n",m); exit(1); } } while(0)
static unsigned sent, received, reads, edges, busy, aborts, cases;
static bool selected, aborted, echo_mode;
static unsigned fault;
static uint8_t family, pending, sent_bytes[128];
static uint32_t sr(void) {
    ++reads;
    uint32_t s=SPI_TX_READY;
    if (sent!=received && fault!=2) s|=SPI_RX_READY;
    if (busy || (fault==3 && sent==4)) s|=SPI_BUSY;
    if (busy) --busy;
    if (fault==1) s&=~SPI_TX_READY;
    if (fault==4 && sent==2) s|=1u<<6;
    if (fault==5 && sent==2) s|=1u<<5;
    if (fault==6) s|=SPI_BUSY;
    if (fault==7) s|=SPI_RX_READY;
    return s;
}
static void select_cs(bool active) {
    if (active) { CHECK(!selected,"nested CS"); selected=true; ++edges; }
    else if (selected) {
        CHECK(aborted || busy==0,"CS released before BSY cleared");
        selected=false; ++edges;
    }
}
static void put8(uint8_t value) {
    CHECK(selected,"write without CS"); CHECK(sent==received,"RX not drained");
    CHECK(sent<128,"test buffer overflow");
    sent_bytes[sent]=value;
    if (echo_mode) pending=value^0x5a;
    else { const uint8_t reply[4]={0,0xef,family,0x16};
        CHECK(sent<4,"too many ID clocks"); CHECK(value==(sent?0:0x9f),"ID opcode/dummy mismatch"); pending=reply[sent]; }
    ++sent; busy=3;
}
static uint8_t get8(void) {
    CHECK(selected && sent==received+1,"unexpected RX read"); ++received; return pending;
}
static void abort_port(void) { ++aborts; aborted=true; busy=0; }
static const spi_io io={sr,put8,get8,select_cs,abort_port};
static void reset(void) {
    sent=received=reads=edges=busy=aborts=0; selected=aborted=echo_mode=false;
    family=0x40; fault=0; memset(sent_bytes,0,sizeof sent_bytes);
}
static void normal(void) {
    reset(); spi_bus b={&io,false}; uint8_t id[3]={0};
    CHECK(read_flash_id(&b,id)==SPI_OK,"ID result");
    CHECK(id[0]==0xef && id[1]==0x40 && id[2]==0x16,"ID alignment");
    CHECK(sent==4 && received==4 && edges==2 && !selected && !aborts,"ID boundaries");
    printf("ID ef4016 polls=%u bytes=%u edges=%u\n",reads,sent,edges); ++cases;
}
int main(int argc,char **argv) {
    normal(); if (argc>1 && strcmp(argv[1],"normal")==0) return 0;
    reset(); family=0x70; spi_bus b={&io,false}; uint8_t id[3]={0};
    CHECK(read_flash_id(&b,id)==SPI_OK && id[1]==0x70,"second ID"); ++cases;
    for (unsigned kind=0;kind<3;kind++) {
        reset(); echo_mode=true; b=(spi_bus){&io,false}; uint8_t tx[64],rx[64];
        for (unsigned i=0;i<64;i++) tx[i]=(uint8_t)(i*7);
        if (kind==0) {
            CHECK(spi_transfer(&b,NULL,rx,64,0xff,1000)==SPI_OK,"dummy read");
            for(unsigned i=0;i<64;i++) CHECK(rx[i]==0xa5 && sent_bytes[i]==0xff,"dummy bytes");
        } else if (kind==1) CHECK(spi_transfer(&b,tx,NULL,64,0,1000)==SPI_OK,"write only");
        else {
            CHECK(spi_transfer(&b,tx,tx,64,0,1000)==SPI_OK,"in place");
            for(unsigned i=0;i<64;i++) CHECK(tx[i]==(uint8_t)((i*7)^0x5a),"in place bytes");
        }
        CHECK(sent==64 && received==64 && edges==2 && !aborts,"64byte contract"); ++cases;
    }
    for(unsigned f=1;f<=7;f++) {
        reset(); fault=f; b=(spi_bus){&io,false};
        const spi_result expected=f<=3?SPI_TIMEOUT:(f<=5?SPI_HARDWARE:SPI_DIRTY);
        CHECK(read_flash_id(&b,id)==expected,"fault classification");
        CHECK(b.failed && aborts==1 && !selected,"fault abort/latch");
        unsigned previous=reads,previous_edges=edges;
        CHECK(read_flash_id(&b,id)==SPI_NEEDS_RESET,"fault reuse");
        CHECK(reads==previous && edges==previous_edges,"retry touched bus");
        printf("FAULT kind=%u result=%u polls=%u bytes=%u\n",f,expected,reads,sent); ++cases;
    }
    reset(); b=(spi_bus){&io,false};
    CHECK(spi_transfer(&b,NULL,NULL,0,0,10)==SPI_ARGUMENT,"zero length");
    CHECK(spi_transfer(&b,NULL,NULL,1,0,0)==SPI_ARGUMENT,"zero budget");
    CHECK(spi_transfer(NULL,NULL,NULL,1,0,1)==SPI_ARGUMENT,"null bus");
    CHECK(reads==0 && edges==0 && aborts==0 && !b.failed,"invalid touched bus"); ++cases;
    reset(); b=(spi_bus){&io,false}; CHECK(read_flash_id(&b,id)==SPI_OK,"budget baseline"); unsigned needed=reads;
    const uint8_t tx[4]={0x9f,0,0,0}; uint8_t rx[4];
    reset(); b=(spi_bus){&io,false};
    CHECK(spi_transfer(&b,tx,rx,4,0,needed)==SPI_OK,"exact budget"); ++cases;
    reset(); b=(spi_bus){&io,false};
    CHECK(spi_transfer(&b,tx,rx,4,0,needed-1)==SPI_TIMEOUT && b.failed && aborts==1,"short budget"); ++cases;
    printf("SPI_HOST_PASS cases=%u minimum_polls=%u\n",cases,needed); return 0;
}
`);
const cc = process.env.CC ?? 'clang';
const hostFlags = ['-std=c11','-O1','-g','-Wall','-Wextra','-Werror','-fsanitize=address,undefined'];
run([cc,...hostFlags,'spi-transaction.c','flash-id.c','host.c','-o','host']);
const hostOutput = run(['./host']); assert.match(hostOutput,/SPI_HOST_PASS cases=15/); put('host.log',hostOutput);
const removeBusy = '    r = wait_flag(io, &polls, SPI_BUSY, false);\n    if (r != SPI_OK) goto failed;\n';
assert.equal(sources['spi-transaction.c'].split(removeBusy).length,2);
put('without-busy.c',sources['spi-transaction.c'].replace(removeBusy,''));
run([cc,...hostFlags,'without-busy.c','flash-id.c','host.c','-o','without-busy']);
const negative=run(['./without-busy','normal'],1); assert.match(negative,/CS released before BSY cleared/);
const armFlags=['-mcpu=cortex-m4','-mthumb','-O2','-ffreestanding','-fno-builtin','-Wall','-Wextra','-Werror'];
for(const name of ['spi-transaction','spi-f4','flash-id','spi-byte']) run(['arm-none-eabi-gcc',...armFlags,'-c',`${name}.c`,'-o',`${name}.o`]);
const asm=run(['arm-none-eabi-objdump','-d','spi-f4.o']); put('spi-f4.asm',asm);
for(const [name,op]of [['put8','strb'],['get8','ldrb']]) {
  const section=asm.split(`<${name}>:`)[1]?.split(/\n\s*\n/)[0];assert.ok(section,name);
  assert.match(section,new RegExp(`\\t${op}(?:\\.w)?\\s`));
}
put('start.S',`.syntax unified
.thumb
.section .vectors,"a"
.word 0x20010000
.word Reset_Handler
.section .text
.global Reset_Handler
.thumb_func
Reset_Handler:
 bl main
 b .
`);
put('link.ld',`ENTRY(Reset_Handler)
MEMORY { FLASH (rx) : ORIGIN = 0x08000000, LENGTH = 1024K
 RAM (rw) : ORIGIN = 0x20000000, LENGTH = 64K }
SECTIONS { .vectors : { KEEP(*(.vectors)) } > FLASH
 .text : { *(.text*) *(.rodata*) } > FLASH
 .bss (NOLOAD) : { *(.bss*) } > RAM }
`);
put('qemu.c',String.raw`#include "spi-transaction.h"
extern const spi_io spi_f4_io;
extern void spi_f4_init(void);
extern spi_result read_flash_id(spi_bus *,uint8_t [3]);
static void say(const char*s){register unsigned r0 __asm__("r0")=4;register const char*r1 __asm__("r1")=s;__asm__ volatile("bkpt 0xab":"+r"(r0):"r"(r1):"memory");}
static void finish(unsigned result){const unsigned block[2]={0x20026,result};register unsigned r0 __asm__("r0")=0x20;register const unsigned*r1 __asm__("r1")=block;__asm__ volatile("bkpt 0xab"::"r"(r0),"r"(r1):"memory");for(;;){}}
void main(void) {
 spi_f4_init();
#ifdef WRITE_ONLY
 const uint8_t tx[4]={0x9f,0,0,0}; spi_f4_io.select(true);
 for(unsigned i=0;i<4;i++){unsigned limit=1000;while(!(spi_f4_io.status()&SPI_TX_READY)&&--limit){}if(!limit)finish(2);spi_f4_io.put8(tx[i]);}
 spi_f4_io.select(false);say("WRITE_ONLY_DONE\n");finish(0);
#else
 spi_bus bus={&spi_f4_io,false};uint8_t id[3]={0xa5,0xa5,0xa5};
 spi_result result=read_flash_id(&bus,id); if(result!=SPI_OK)finish(3);
 char out[11]="ID=000000\n";for(unsigned i=0;i<3;i++){out[3+i*2]="0123456789abcdef"[id[i]>>4];out[4+i*2]="0123456789abcdef"[id[i]&15];}say(out);finish(0);
#endif
}
`);
const qemuResults=[];
for(const writeOnly of [false,true]) {
 const name=writeOnly?'write-only':'transaction';
 run(['arm-none-eabi-gcc',...armFlags,'-DSPI_BASE=0x40015400u',...(writeOnly?['-DWRITE_ONLY']:[]),'-nostdlib','-T','link.ld','start.S','spi-transaction.c','spi-f4.c','flash-id.c','qemu.c','-o',`${name}.elf`]);
 const output=run(['qemu-system-arm','-M','netduinoplus2','-kernel',`${name}.elf`,'-display','none','-serial','none','-monitor','none','-nic','none','-semihosting-config','enable=on,target=native','-device','w25q32,bus=ssi','-trace','m25p80_transfer']);
 const transfers=(output.match(/m25p80_transfer /g)??[]).length;
 // QEMU before 11.2.0 started an extra transfer on every data register read.
 const [major,minor]=versions.qemu.match(/version (\d+)\.(\d+)/).slice(1).map(Number);
 const fixed=major>11||(major===11&&minor>=2);
 assert.equal(transfers,writeOnly||fixed?4:8,'Observed QEMU behavior changed; inspect raw trace and update article');
 assert.match(output,writeOnly?/WRITE_ONLY_DONE/:fixed?/ID=ef4016/:/ID=160000/);
 put(`${name}.log`,output);qemuResults.push({name,transfers,output});
}
put('report.json',JSON.stringify({status:'PASS',file,articleSha256:hash(article),sourceHashes:Object.fromEntries(Object.entries(sources).map(([n,s])=>[n,hash(s)])),versions,hostCases:15,hostOutput,negative,commandCount:commands.length,qemuRuns:2,qemuResults,limits:['Host contract model validates software sequencing, not silicon','QEMU transaction response mismatches expected ef4016; not successful flash communication','QEMU SPI address remapped and GPIO CS not wired to flash model','ARM object byte access only; no physical SCK/CS or reset recovery validation','polls bounds reads, not wall-clock time; single caller only']},null,2));
console.log(`PASS SPI:15host contract cases, early-CS negative, ARM byte access; QEMU mismatch recorded in2runs\n${join(work,'report.json')}`);
