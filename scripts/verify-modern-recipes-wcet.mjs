import assert from 'node:assert/strict';
import {readFileSync, writeFileSync, mkdirSync} from 'node:fs';
import {resolve, join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';

// Compile article code; generate fixtures and logs only in the work directory.
const file='src/content/blog/embedded/modern-recipes/part8-12-wcet-analysis.md';
const article=readFileSync(file,'utf8');
const source=article.match(/^```c title="decode.c"\n([\s\S]*?)^```/m)?.[1];
assert.ok(source,'Article must contain decode.c');
assert.ok(process.env.ARM_TOOLCHAIN_BIN,'Set ARM_TOOLCHAIN_BIN');
const work=resolve(process.env.WCET_WORK??`/private/tmp/modern-wcet-${Date.now()}`);
const env={...process.env,PATH:process.env.ARM_TOOLCHAIN_BIN+':'+process.env.PATH};
mkdirSync(work,{recursive:true});
const write=(f,s)=>writeFileSync(join(work,f),s);
const hash=s=>createHash('sha256').update(s).digest('hex');
const commands=[];
function run(args,expected=0){const r=spawnSync(args[0],args.slice(1),{cwd:work,env,encoding:'utf8',timeout:30000,maxBuffer:4*1024*1024});const output=(r.stdout??'')+(r.stderr??'');commands.push({args,status:r.status,expected,output});write('commands.json',JSON.stringify(commands,null,2)+'\n');assert.equal(r.status,expected,`${args.join(' ')}\n${r.error??''}\n${output}`);return output;}
write('decode.c',source);
write('decode.h',source.slice(0,source.indexOf('decode_result_t decode('))+'decode_result_t decode(const uint8_t *src, size_t n);\n');
write('host.c',`#include <assert.h>
#include <stdio.h>
#include "decode.h"
int main(void) {
    const uint8_t alphabet[] = {0x11, 0x7d, 0x5d, 0x5e};
    uint8_t raw[33], encoded[32];
    unsigned cases = 0, encoded_cases = 0;
    for (unsigned n = 0; n <= 6; ++n) {
        unsigned variants = 1u << (2u * n);
        for (unsigned key = 0; key < variants; ++key) {
            unsigned k = key;
            for (unsigned i = 0; i < n; ++i) { raw[i] = alphabet[k & 3u]; k >>= 2; }
            decode_result_t r = decode(raw, n);
            assert(r.steps <= n && r.produced <= r.steps && r.sum <= 255u * r.produced);
            assert(r.status != TOO_LONG);
            ++cases;
        }
    }
    for (unsigned n = 0; n <= 5; ++n) {
        unsigned variants = 1;
        for (unsigned i = 0; i < n; ++i) variants *= 3;
        for (unsigned key = 0; key < variants; ++key) {
            unsigned k = key, bytes = 0, sum = 0;
            for (unsigned i = 0; i < n; ++i) {
                const uint8_t values[] = {0x11, 0x7d, 0x7e};
                uint8_t b = values[k % 3]; k /= 3; sum += b;
                if (b == 0x7d || b == 0x7e) { encoded[bytes++] = 0x7d; encoded[bytes++] = b ^ 0x20; }
                else encoded[bytes++] = b;
            }
            decode_result_t r = decode(encoded, bytes);
            assert(r.status == DECODE_OK && r.produced == n && r.sum == sum);
            ++encoded_cases;
        }
    }
    decode_result_t empty = decode(NULL, 0), rejected = decode(NULL, 33);
    assert(empty.status == DECODE_OK && empty.steps == 0);
    assert(rejected.status == TOO_LONG && rejected.steps == 0);
    for (unsigned i = 0; i < 32; ++i) raw[i] = 0x11;
    decode_result_t max = decode(raw, 32);
    assert(max.status == DECODE_OK && max.steps == 32 && max.sum == 544);
    raw[31] = 0x7d;
    assert(decode(raw, 32).status == TRUNCATED);
    raw[0] = 0x7d; raw[1] = 0;
    assert(decode(raw, 32).status == BAD_ESCAPE);
    printf("raw=%u encoded=%u boundary=PASS\\n", cases, encoded_cases);
    return 0;
}
`);
write('startup.c',`#include <stdint.h>
extern uint32_t _sidata, _sdata, _edata, _sbss, _ebss;
extern void app(void);
void Reset_Handler(void) {
    uint32_t *s = &_sidata;
    for (uint32_t *p = &_sdata; p < &_edata;) *p++ = *s++;
    for (uint32_t *p = &_sbss; p < &_ebss;) *p++ = 0;
    app();
    for (;;) {}
}
__attribute__((section(".vectors"), used))
const uintptr_t vectors[] = {0x20010000, (uintptr_t)Reset_Handler};
`);
write('linker.ld',`ENTRY(Reset_Handler)
MEMORY { FLASH (rx) : ORIGIN = 0, LENGTH = 64K
         RAM (rwx) : ORIGIN = 0x20000000, LENGTH = 64K }
SECTIONS {
 .vectors : { KEEP(*(.vectors)) } > FLASH
 .text : { *(.text*) *(.rodata*) . = ALIGN(4); } > FLASH
 .data : { _sdata = .; *(.data*) . = ALIGN(4); _edata = .; } > RAM AT> FLASH
 _sidata = LOADADDR(.data);
 .bss (NOLOAD) : { _sbss = .; *(.bss*) *(COMMON) . = ALIGN(4); _ebss = .; } > RAM
}
`);
write('target.c',`#include "decode.h"
#define SYSTICK_CTRL (*(volatile uint32_t *)0xe000e010u)
#define SYSTICK_LOAD (*(volatile uint32_t *)0xe000e014u)
#define SYSTICK_VAL (*(volatile uint32_t *)0xe000e018u)
#ifndef TIMER_RELOAD
#define TIMER_RELOAD 0x00ffffffu
#endif
static volatile uint32_t sink;
static void puts_host(const char *s) {
    register uint32_t op __asm("r0") = 4;
    register const char *arg __asm("r1") = s;
    __asm volatile("bkpt 0xab" : "+r"(op) : "r"(arg) : "memory");
}
static void number(uint32_t n) {
    char buf[12]; unsigned at = 11; buf[at] = 0;
    do { buf[--at] = (char)('0' + n % 10u); n /= 10u; } while (n);
    puts_host(buf + at);
}
__attribute__((noreturn)) static void done(uint32_t status) {
    uint32_t block[2] = {0x20026, status};
    register uint32_t op __asm("r0") = 0x20;
    register const uint32_t *arg __asm("r1") = block;
    __asm volatile("bkpt 0xab" : "+r"(op) : "r"(arg) : "memory");
    for (;;) {}
}
static void consume(decode_result_t r) { sink = r.sum + r.produced + r.steps; }
static void fail_timer_wrap(void) { puts_host("TIMER_WRAP\\n"); done(1); }
static void sample(const char *name, const uint8_t *src, size_t n,
                   enum decode_status expected, uint32_t produced,
                   uint32_t sum, uint32_t steps) {
    uint32_t minimum = 0xffffffffu, maximum = 0;
    for (unsigned rep = 0; rep < 20; ++rep) {
        SYSTICK_CTRL = 0;
        SYSTICK_LOAD = TIMER_RELOAD;
        SYSTICK_VAL = 0;
        SYSTICK_CTRL = 5;
        while (SYSTICK_VAL == 0) {}
        (void)SYSTICK_CTRL;
        uint32_t start = SYSTICK_VAL;
        decode_result_t result = decode(src, n);
        uint32_t end = SYSTICK_VAL;
        uint32_t flags = SYSTICK_CTRL;
        if (flags & (1u << 16)) fail_timer_wrap();
        uint32_t elapsed = (start - end) & 0x00ffffffu;
        consume(result);
        SYSTICK_CTRL = 0;
        if (result.status != expected || result.produced != produced || result.sum != sum || result.steps != steps) done(2);
        if (elapsed < minimum) minimum = elapsed;
        if (elapsed > maximum) maximum = elapsed;
    }
    puts_host(name); puts_host(" status="); number(expected);
    puts_host(" steps="); number(steps);
    puts_host(" min="); number(minimum); puts_host(" max="); number(maximum); puts_host("\\n");
}
void app(void) {
    uint8_t normal[32], escaped[32], truncated[32], bad[32];
    for (unsigned i = 0; i < 32; ++i) {
        normal[i] = truncated[i] = bad[i] = 0x11;
        escaped[i] = (i & 1u) ? 0x5d : 0x7d;
    }
    truncated[31] = 0x7d; bad[0] = 0x7d; bad[1] = 0;
    sample("empty", 0, 0, DECODE_OK, 0, 0, 0);
    sample("short", normal, 1, DECODE_OK, 1, 17, 1);
    sample("normal32", normal, 32, DECODE_OK, 32, 544, 32);
    sample("escape32", escaped, 32, DECODE_OK, 16, 2000, 16);
    sample("truncated32", truncated, 32, TRUNCATED, 31, 527, 32);
    sample("bad32", bad, 32, BAD_ESCAPE, 0, 0, 1);
    sample("oversize", 0, 33, TOO_LONG, 0, 0, 0);
    done(0);
}
`);
const compiler=run(['arm-none-eabi-gcc','--version']).split('\n')[0];
const qemu=run(['qemu-system-arm','--version']).split('\n')[0];
const hostCompiler=run(['clang','--version']).split('\n')[0];
run(['clang','-std=c11','-O1','-g','-Wall','-Wextra','-Werror','-fsanitize=address,undefined','decode.c','host.c','-o','host']);
const functional=run([join(work,'host')]);assert.ok(functional.includes('raw=5461 encoded=364 boundary=PASS'));
const results=[];
for(const optimization of ['-O0','-O2']) {
    const name=optimization.slice(1);
    run(['arm-none-eabi-gcc','-mcpu=cortex-m3','-mthumb',optimization,'-std=c11','-ffreestanding','-fno-builtin','-nostdlib','-Wall','-Wextra','-Werror','-Tlinker.ld','startup.c','decode.c','target.c','-Wl,--build-id=none',`-Wl,-Map=${name}.map`,'-o',name+'.elf']);
    const disassembly=run(['arm-none-eabi-objdump','-d',name+'.elf']);write(name+'.dis',disassembly);
    const output=run(['qemu-system-arm','-M','mps2-an385','-display','none','-serial','none','-monitor','none','-nic','none','-semihosting-config','enable=on,target=native','-icount','shift=5','-kernel',name+'.elf']);
    const rows=[...output.matchAll(/^(\w+) status=(\d+) steps=(\d+) min=(\d+) max=(\d+)$/gm)].map(m=>({name:m[1],status:+m[2],steps:+m[3],min:+m[4],max:+m[5]}));assert.equal(rows.length,7);
    assert.ok(rows.every(r=>r.min>0&&r.max>=r.min));
    results.push({optimization,elfSha256:hash(readFileSync(join(work,name+'.elf'))),output,rows});
}
run(['arm-none-eabi-gcc','-mcpu=cortex-m3','-mthumb','-O2','-std=c11','-ffreestanding','-fno-builtin','-nostdlib','-Wall','-Wextra','-Werror','-DTIMER_RELOAD=31','-Tlinker.ld','startup.c','decode.c','target.c','-Wl,--build-id=none','-o','wrap-guard.elf']);
const wrapOutput=run(['qemu-system-arm','-M','mps2-an385','-display','none','-serial','none','-monitor','none','-nic','none','-semihosting-config','enable=on,target=native','-icount','shift=5','-kernel','wrap-guard.elf'],1);
assert.ok(wrapOutput.includes('TIMER_WRAP'));
for(let i=0;i<7;++i){const a=results[0].rows[i],b=results[1].rows[i];assert.ok(article.includes(`| ${a.steps} | ${a.min}~${a.max} | ${b.min}~${b.max} |`),`Article timing table is stale for ${a.name}`);}
const report={status:'PASS',file,sha256:hash(article),work,compiler,qemu,hostCompiler,functional,rawInputs:5461,encodedInputs:364,samplesPerCase:20,qemuRuns:3,commandCount:commands.length,results,wrapGuard:{expectedExit:1,output:wrapOutput},limits:['QEMU icount virtual SysTick counts, not physical cycles or WCET bounds','No cache, interrupt contention or task response-time model tested','Functional enumeration covers a restricted alphabet and lengths, not the entire length-32 domain']};
write('report.json',JSON.stringify(report,null,2)+'\n');
console.log(functional);for(const r of results){console.log(r.optimization);console.log(r.output);}console.log(`PASS ${commands.length} commands; ${work}/report.json`);
