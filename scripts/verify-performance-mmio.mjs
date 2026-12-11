import assert from 'node:assert/strict';
import {readFileSync, writeFileSync, mkdirSync} from 'node:fs';
import {resolve, join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';

const file = 'src/content/blog/embedded/performance-engineering/part3-07-mmio.md';
const article = readFileSync(file, 'utf8');
const source = article.match(/^```c title="mmio-access.c"\n([\s\S]*?)^```/m)?.[1];
assert.ok(source, 'Missing article source');
const work = resolve(process.env.MMIO_REVIEW_WORK ?? `/private/tmp/performance-mmio-${Date.now()}`);
mkdirSync(work, {recursive: true});
const put = (name, value) => writeFileSync(join(work, name), value);
const hash = value => createHash('sha256').update(value).digest('hex');
const env = {...process.env, PATH: (process.env.ARM_TOOLCHAIN_BIN ? process.env.ARM_TOOLCHAIN_BIN + ':' : '') + process.env.PATH};
const commands = [];
function run(args, expected = 0) {
  const r = spawnSync(args[0], args.slice(1), {cwd: work, env, encoding: 'utf8', timeout: 20000, maxBuffer: 2 ** 20});
  const output = (r.stdout ?? '') + (r.stderr ?? '');
  commands.push({args, status: r.status, expected, output});
  put('commands.json', JSON.stringify(commands, null, 2) + '\n');
  assert.equal(r.status, expected, `${args.join(' ')}\n${r.error ?? ''}\n${output}`);
  return output;
}
put('mmio-access.c', source);
put('start.S', `.syntax unified
.thumb
.section .vectors,"a"
.word 0x20008000
.word Reset_Handler
.word Default_Handler
.word HardFault_Handler
.rept 12
.word Default_Handler
.endr
.section .text
.global Reset_Handler
.thumb_func
Reset_Handler:
 bl main
 b .
`);
put('link.ld', `ENTRY(Reset_Handler)
MEMORY { FLASH (rx) : ORIGIN = 0, LENGTH = 64K
 RAM (rw) : ORIGIN = 0x20000000, LENGTH = 32K }
SECTIONS { .vectors : { KEEP(*(.vectors)) } > FLASH
 .text : { *(.text*) *(.rodata*) } > FLASH
 .bss (NOLOAD) : { *(.bss*) *(COMMON) } > RAM }
`);
put('driver.c', `#include <stdint.h>
#define REG(a) (*(volatile uint32_t *)(a))
#define CTRL ((volatile uint32_t *)0xe000e010)
#define ISPR ((volatile uint32_t *)0xe000e200)
#define ICPR ((volatile uint32_t *)0xe000e280)
extern uint32_t read_sum_plain(uint32_t *), read_sum_io(volatile uint32_t *), flags_plain(uint32_t *);
extern void set_pair_plain(uint32_t *), set_pair_io(volatile uint32_t *);
extern void clear_rmw(volatile uint32_t *, uint32_t), clear_direct(volatile uint32_t *, uint32_t);
static void say(const char *s) {
 register unsigned r0 __asm__("r0") = 4;
 register const char *r1 __asm__("r1") = s;
 __asm__ volatile("bkpt 0xab" : "+r"(r0) : "r"(r1) : "memory");
}
static void hex(uint32_t n) {
 char s[10];
 for (unsigned i=0; i<8; i++) s[i]="0123456789abcdef"[(n>>(28-4*i))&15];
 s[8]=10; s[9]=0; say(s);
}
__attribute__((noreturn)) static void finish(unsigned status) {
 const uint32_t block[2] = {0x20026, status};
 register unsigned r0 __asm__("r0") = 0x20;
 register const uint32_t *r1 __asm__("r1") = block;
 __asm__ volatile("bkpt 0xab" : "+r"(r0) : "r"(r1) : "memory");
 for (;;) {}
}
void Default_Handler(void) { finish(3); }
void HardFault_Handler(void) {
 uint32_t status=REG(0xe000ed28), address=REG(0xe000ed38);
 say("FAULT CFSR/BFAR\\n"); hex(status); hex(address);
#ifdef WIDTH_FAULT
 finish((status & 0x8200u)==0x8200u && address==0xe000e012u ? 1 : 2);
#else
 finish(2);
#endif
}
static void check(const char *name, uint32_t actual, uint32_t expected) {
 say(name); say("\\n"); hex(actual);
 if (actual!=expected) finish(4);
}
static void prime(void) {
 *CTRL=0; REG(0xe000e014)=1000; REG(0xe000e018)=0; *CTRL=5;
 for (unsigned i=0;i<50000;i++) __asm__ volatile("nop" ::: "memory");
 *CTRL=0; __asm__ volatile("dsb" ::: "memory");
}
void main(void) {
 __asm__ volatile("cpsid i" ::: "memory");
#ifdef WIDTH_FAULT
 prime(); hex(flags_plain((uint32_t *)CTRL)); finish(5);
#else
 prime(); check("plain_sum", read_sum_plain((uint32_t *)CTRL), OPTIMIZED ? 0x20000 : 0x10000);
 prime(); check("io_sum", read_sum_io(CTRL), 0x10000);
#if !OPTIMIZED
 prime(); check("plain_flags", flags_plain((uint32_t *)CTRL), 2);
#endif
 *ICPR=3; set_pair_plain((uint32_t *)ISPR); check("plain_pair", *ISPR & 3, OPTIMIZED ? 2 : 3);
 *ICPR=3; set_pair_io(ISPR); check("io_pair", *ISPR & 3, 3);
 *ICPR=3; *ISPR=3; check("seed", *ICPR & 3, 3);
 clear_rmw(ICPR,1); check("rmw", *ISPR & 3, 0);
 *ISPR=3; clear_direct(ICPR,1); check("direct", *ISPR & 3, 2);
 *ISPR=3; clear_direct(ICPR,0); check("zero", *ISPR & 3, 3);
 clear_direct(ICPR,3); check("all", *ISPR & 3, 0);
 say("PASS\\n"); finish(0);
#endif
}
`);
const versions = {gcc: run(['arm-none-eabi-gcc', '--version']).split('\n')[0], qemu: run(['qemu-system-arm', '--version']).split('\n')[0]};
assert.match(versions.gcc, /14\.2\.1/, 'This observation verifier requires the documented GCC 14.2.1; set ARM_TOOLCHAIN_BIN');
const flags = ['-mcpu=cortex-m3', '-mthumb', '-ffreestanding', '-fno-builtin', '-Wall', '-Wextra'];
const results = [];
for (const opt of [0, 2]) {
  run(['arm-none-eabi-gcc', ...flags, `-O${opt}`, '-c', 'mmio-access.c', '-o', `access-O${opt}.o`]);
  const asm = run(['arm-none-eabi-objdump', '-d', `access-O${opt}.o`]);
  put(`access-O${opt}.asm`, asm);
  if (opt === 2) {
    const expectations = {read_sum_plain: [1,0,0], read_sum_io: [2,0,0], flags_plain: [0,1,0], set_pair_plain: [0,0,1], set_pair_io: [0,0,2], clear_rmw: [1,0,1], clear_direct: [0,0,1]};
    for (const [name, expected] of Object.entries(expectations)) {
      const section = asm.split(`<${name}>:`)[1]?.split(/\n\s*\n/)[0];
      assert.ok(section, name);
      const actual = ['ldr', 'ldrh', 'str'].map(op => (section.match(new RegExp(`\\t${op}(?:\\.w)?\\s`, 'g')) ?? []).length);
      assert.deepEqual(actual, expected, `${name}: word loads / halfword loads / word stores`);
    }
  }
  for (const fault of opt === 2 ? [false, true] : [false]) {
    const name = `O${opt}${fault ? '-width-fault' : ''}`;
    run(['arm-none-eabi-gcc', ...flags, `-O${opt}`, `-DOPTIMIZED=${opt === 2 ? 1 : 0}`, ...(fault ? ['-DWIDTH_FAULT', '-Wno-unused-function'] : []), '-nostdlib', '-T', 'link.ld', 'start.S', 'driver.c', `access-O${opt}.o`, '-o', `${name}.elf`]);
    const output = run(['qemu-system-arm', '-M', 'mps2-an385', '-cpu', 'cortex-m3', '-display', 'none', '-serial', 'none', '-monitor', 'none', '-nic', 'none', '-icount', 'shift=0,align=off,sleep=off', '-semihosting-config', 'enable=on,target=native', '-kernel', `${name}.elf`], fault ? 1 : 0);
    if (fault) assert.match(output, /FAULT CFSR\/BFAR\n00008200\ne000e012/);
    else assert.match(output, /PASS/);
    put(`${name}.log`, output); results.push({name, expectedExit: fault ? 1 : 0, output});
  }
}
const report = {file, articleSha256: hash(article), sourceSha256: hash(source), versions, results, commandCount: commands.length, qemuRuns: results.length, disassemblyFunctions: 7, limits: ['Functional SysTick/NVIC model only; no target latency, cache, bus ordering or PCI completion measurement', 'QEMU onboard lan9118 peer warning is recorded, not a test failure'], status: 'PASS'};
put('report.json', JSON.stringify(report, null, 2) + '\n');
console.log(`PASS MMIO: O0/O2 behavior, 7 assembly functions, W1C masks, expected width fault; ${results.length} QEMU runs\n${join(work, 'report.json')}`);
