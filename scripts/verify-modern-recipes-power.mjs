import assert from 'node:assert/strict';
import {readFileSync, writeFileSync, mkdirSync} from 'node:fs';
import {resolve, join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';

const file = 'src/content/blog/embedded/modern-recipes/part8-11-power-optimization.md';
const article = readFileSync(file, 'utf8');
const work = resolve(process.env.POWER_REVIEW_WORK ?? `/private/tmp/modern-power-${Date.now()}`);
mkdirSync(work, {recursive: true});
const put = (name, value) => writeFileSync(join(work, name), value);
const hash = value => createHash('sha256').update(value).digest('hex');
const sources = {};
for (const [, name, source] of article.matchAll(/^```\w+ title="([^"]+)"\n([\s\S]*?)^```/gm)) {
  sources[name] = source; put(name, source);
}
assert.ok(sources['idle-once.c'] && sources['budget.mjs']);
const env = {...process.env, PATH: (process.env.ARM_TOOLCHAIN_BIN ? process.env.ARM_TOOLCHAIN_BIN + ':' : '') + process.env.PATH};
const commands = [];
function run(args) {
  const r = spawnSync(args[0], args.slice(1), {cwd: work, env, encoding: 'utf8', timeout: 20000, maxBuffer: 2 ** 20});
  const output = (r.stdout ?? '') + (r.stderr ?? '');
  commands.push({args, status: r.status, output});
  put('commands.json', JSON.stringify(commands, null, 2) + '\n');
  assert.equal(r.status, 0, `${args.join(' ')}\n${r.error ?? ''}\n${output}`);
  return output;
}
put('start.S', `.syntax unified
.thumb
.section .vectors,"a"
.word 0x20008000
.word Reset_Handler
.rept 13
.word 0
.endr
.word SysTick_Handler
.word IRQ0_Handler
.section .text
.global Reset_Handler
.thumb_func
Reset_Handler:
 ldr r0, =_bss_start
 ldr r1, =_bss_end
 movs r2, #0
1:
 cmp r0, r1
 bhs 2f
 str r2, [r0], #4
 b 1b
2:
 bl main
 b .
`);
put('link.ld', `ENTRY(Reset_Handler)
MEMORY { FLASH (rx) : ORIGIN = 0, LENGTH = 64K
 RAM (rw) : ORIGIN = 0x20000000, LENGTH = 32K }
SECTIONS {
 .vectors : { KEEP(*(.vectors)) } > FLASH
 .text : { *(.text*) *(.rodata*) } > FLASH
 .bss (NOLOAD) : { _bss_start = .; *(.bss*) *(COMMON) . = ALIGN(4); _bss_end = .; } > RAM
}
`);
assert.equal((sources['idle-once.c'].match(/cpsid i/g) ?? []).length, 1);
put('unprotected.c', sources['idle-once.c'].replace('cpsid i', 'nop'));
put('driver.c', `#include <stdint.h>
#define REG(a) (*(volatile uint32_t *)(a))
volatile uint32_t work_ready;
static volatile uint32_t rescues, irqs, injections, inject_enabled;
extern void idle_once(void);
void IRQ0_Handler(void) { work_ready = 1; ++irqs; }
void SysTick_Handler(void) { ++rescues; REG(0xe000e010) = 0; }
void inject_irq0(void) {
 if (inject_enabled) {
  ++injections; REG(0xe000e200) = 1;
  __asm__ volatile("dsb\\nisb" ::: "memory");
 }
}
static uint32_t mask(void) { uint32_t n; __asm__ volatile("mrs %0, primask" : "=r"(n)); return n; }
static void unlock(void) { __asm__ volatile("cpsie i\\nisb" ::: "memory"); }
static void say(const char *s) {
 register unsigned r0 __asm__("r0") = 4;
 register const char *r1 __asm__("r1") = s;
 __asm__ volatile("bkpt 0xab" : "+r"(r0) : "r"(r1) : "memory");
}
static void number(unsigned n) {
 char b[12]; unsigned i = 10; b[11] = 0;
 do { b[i--] = '0' + n % 10; n /= 10; } while (n); say(&b[i + 1]);
}
static void finish(unsigned code) {
 unsigned block[2] = {0x20026, code};
 register unsigned r0 __asm__("r0") = 0x20;
 register unsigned *r1 __asm__("r1") = block;
 __asm__ volatile("bkpt 0xab" : "+r"(r0) : "r"(r1) : "memory");
 for (;;) {}
}
static void test(const char *name, unsigned ready, unsigned inject, unsigned masked,
                 unsigned want_work, unsigned want_rescue, unsigned want_irq) {
 unlock(); REG(0xe000e010) = 0; REG(0xe000ed04) = 1u << 25;
 REG(0xe000e280) = 1; REG(0xe000e100) = 1; REG(0xe000ed10) = 0;
 work_ready = ready; rescues = 0; irqs = 0; injections = 0; inject_enabled = inject;
 REG(0xe000e014) = 250000; REG(0xe000e018) = 0; REG(0xe000e010) = 7;
 if (masked) __asm__ volatile("cpsid i" ::: "memory");
 idle_once();
 REG(0xe000e010) = 0;
 unsigned returned_mask = mask(), work = work_ready, irq = irqs;
 unsigned pending = REG(0xe000e200) & 1u;
 unlock();
 say(name); say(" work="); number(work); say(" rescue="); number(rescues);
 say(" irq="); number(irq); say(" inject="); number(injections);
 say(" mask="); number(returned_mask); say(" pending="); number(pending);
 say(" after_restore="); number(work_ready); say("\\n");
 if (work != want_work || rescues != want_rescue || irq != want_irq || returned_mask != masked) finish(1);
 if (injections != (ready ? 0u : inject)) finish(1);
 if (masked && (!pending || !work_ready || irqs != 1)) finish(1);
}
void main(void) {
#ifdef UNPROTECTED
 test("unprotected", 0, 1, 0, 1, 1, 1);
#else
 test("guarded", 0, 1, 0, 1, 0, 1);
 test("already_ready", 1, 1, 0, 1, 0, 0);
 test("timer_only", 0, 0, 0, 0, 1, 0);
 test("mask_preserved", 0, 1, 1, 0, 0, 0);
#endif
 finish(0);
}
`);
const compiler = run(['arm-none-eabi-gcc', '--version']).split('\n')[0];
const qemu = run(['qemu-system-arm', '--version']).split('\n')[0];
const flags = ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-ffreestanding', '-mcpu=cortex-m3', '-mthumb'];
run(['arm-none-eabi-gcc', ...flags, '-c', 'idle-once.c', '-o', 'ordinary.o']);
const ordinaryUndefined = run(['arm-none-eabi-nm', '--undefined-only', 'ordinary.o']);
assert.match(ordinaryUndefined, /work_ready/); assert.doesNotMatch(ordinaryUndefined, /inject_irq0/);
const wakes = [];
for (const [name, source, extra] of [['guarded', 'idle-once.c', []], ['unprotected', 'unprotected.c', ['-DUNPROTECTED']]]) {
  run(['arm-none-eabi-gcc', ...flags, '-DIDLE_TEST_INJECT', ...extra, '-nostdlib', '-T', 'link.ld', 'start.S', 'driver.c', source, '-lgcc', '-o', name + '.elf']);
  const output = run(['qemu-system-arm', '-M', 'mps2-an385', '-display', 'none', '-serial', 'none', '-monitor', 'none', '-nic', 'none', '-icount', 'shift=0,align=off,sleep=off', '-semihosting-config', 'enable=on,target=native', '-kernel', name + '.elf']);
  put(name + '.log', output);
  for (const m of output.matchAll(/^(\w+) work=(\d+) rescue=(\d+) irq=(\d+) inject=(\d+) mask=(\d+) pending=(\d+) after_restore=(\d+)$/gm)) {
    wakes.push({name: m[1], work: +m[2], rescue: +m[3], irq: +m[4], inject: +m[5], mask: +m[6], pending: +m[7], afterRestore: +m[8]});
  }
}
assert.equal(wakes.length, 5);

const {budget} = await import(pathToFileURL(join(work, 'budget.mjs')).href);
const state = (durationUs, currentUa, voltageV = 3) => ({durationUs, currentUa, voltageV});
const shallow = period => [state(2000, 5000), state(period - 2000, 5)];
const deep = period => [state(2000, 5000), state(500, 10000), state(period - 4000, 1), state(1500, 10000)];
const checks = [];
function check(name, fn) {fn(); checks.push({name, status: 'PASS'});}
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);
const examples = [];
for (const periodUs of [1000000, 10000000]) {
  for (const [name, segments] of [['shallow', shallow(periodUs)], ['deep', deep(periodUs)]]) {
    const result = budget(periodUs, segments); examples.push({name, periodUs, segments, ...result});
  }
}
check('1s shallow charge/current/energy', () => {near(examples[0].chargeUc, 14.99); near(examples[0].averageUa, 14.99); near(examples[0].energyUj, 44.97);});
check('1s deep charge/current/energy', () => {near(examples[1].chargeUc, 30.996); near(examples[1].averageUa, 30.996); near(examples[1].energyUj, 92.988);});
check('10s shallow', () => {near(examples[2].chargeUc, 59.99); near(examples[2].averageUa, 5.999); near(examples[2].energyUj, 179.97);});
check('10s deep', () => {near(examples[3].chargeUc, 39.996); near(examples[3].averageUa, 3.9996); near(examples[3].energyUj, 119.988);});
const delta = t => budget(t, deep(t)).chargeUc - budget(t, shallow(t)).chargeUc;
check('crossover with both transitions included', () => {near(delta(5001500), 0); assert.ok(delta(5001499) > 0); assert.ok(delta(5001501) < 0);});
check('zero sleep interval is allowed', () => near(budget(4000, deep(4000)).averageUa, 7500));
check('period too short for transitions rejected', () => assert.throws(() => budget(3999, deep(3999)), RangeError));
check('each segment voltage contributes its own energy', () => {const r = budget(1000000, [state(500000, 10, 3), state(500000, 10, 1)]); near(r.chargeUc, 10); near(r.energyUj, 20);});
for (const [name, period, segments] of [
  ['time gap', 1000000, [state(999999, 5)]],
  ['time excess', 1000000, [...shallow(1000000), state(500, 10000)]],
  ['negative current', 1, [state(1, -1)]],
  ['negative voltage', 1, [state(1, 1, -1)]],
  ['nonfinite current', 1, [state(1, NaN)]],
  ['nonfinite voltage', 1, [state(1, 1, Infinity)]],
  ['empty segments', 1, []], ['null segment', 1, [null]],
  ['zero period', 0, [state(0, 1)]], ['fractional duration', 1, [state(0.5, 1)]],
  ['energy overflow', 1000000, [state(1000000, Number.MAX_VALUE, 3)]]
]) check(name + ' rejected', () => assert.throws(() => budget(period, segments), RangeError));
const report = {status: 'PASS', recordedAt: new Date().toISOString(), file, sha256: hash(article), sourceHashes: Object.fromEntries(Object.entries(sources).map(([name, source]) => [name, hash(source)])), work, compiler, qemu, ordinaryUndefined, wakes, budgetChecks: checks, examples, crossoverPeriodUs: 5001500, commandCount: commands.length, qemuRuns: 2,
  limits: ['Cortex-M3 model wake/order observations only; no measured current, power or physical latency', 'No MCU Stop/Standby, peripheral clock gating, DVFS or FreeRTOS tickless execution', 'Energy results are assumed piecewise-constant inputs at one measurement boundary', 'One flag, one core, privileged Thread mode; event consumption and clearing are application responsibilities']};
put('report.json', JSON.stringify(report, null, 2) + '\n');
for (const r of wakes) console.log(JSON.stringify(r));
for (const r of examples) console.log(`${r.name} periodUs=${r.periodUs} Q=${r.chargeUc}uC avg=${r.averageUa}uA E=${r.energyUj}uJ`);
console.log(`PASS budget checks=${checks.length}`);
console.log(join(work, 'report.json'));
