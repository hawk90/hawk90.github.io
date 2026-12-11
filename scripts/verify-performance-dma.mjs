import assert from 'node:assert/strict';
import {readFileSync, writeFileSync, mkdirSync} from 'node:fs';
import {resolve, join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';

const file = 'src/content/blog/embedded/performance-engineering/part3-03-dma-performance.md';
const article = readFileSync(file, 'utf8');
const source = article.match(/^```c title="pl080-chain.c"\n([\s\S]*?)^```/m)?.[1];
assert.ok(source, 'Missing article module');
const work = resolve(process.env.DMA_REVIEW_WORK ?? `/private/tmp/performance-dma-${Date.now()}`);
mkdirSync(work, {recursive: true});
const put = (name, value) => writeFileSync(join(work, name), value);
const env = {...process.env, PATH: (process.env.ARM_TOOLCHAIN_BIN ? process.env.ARM_TOOLCHAIN_BIN + ':' : '') + process.env.PATH};
const hash = value => createHash('sha256').update(value).digest('hex');
const commands = [];
function run(args, expected = 0) {
  const r = spawnSync(args[0], args.slice(1), {cwd: work, env, encoding: 'utf8', timeout: 20000, maxBuffer: 2 ** 20});
  const output = (r.stdout ?? '') + (r.stderr ?? '');
  commands.push({args, expected, status: r.status, output});
  put('commands.json', JSON.stringify(commands, null, 2) + '\n');
  assert.equal(r.status, expected, `${args.join(' ')}\n${r.error ?? ''}\n${output}`);
  return output;
}
put('pl080-chain.c', source);
put('start.S', `.global _start
.section .text.start
_start:
 ldr sp, =0x08000000
 ldr r0, =_bss_start
 ldr r1, =_bss_end
 mov r2, #0
1:
 cmp r0, r1
 strlo r2, [r0], #4
 blo 1b
 bl main
 b .
`);
put('link.ld', `ENTRY(_start)
PHDRS { code PT_LOAD FLAGS(5); data PT_LOAD FLAGS(6); }
SECTIONS {
 . = 0x10000;
 .text : { *(.text.start) *(.text*) *(.rodata*) } :code
 . = ALIGN(0x1000);
 .data : { *(.data*) } :data
 .bss (NOLOAD) : { _bss_start = .; *(.bss*) *(COMMON) . = ALIGN(4); _bss_end = .; } :data
}
`);
put('driver.c', `#include "pl080-chain.c"
static void say(const char *s) {
 register unsigned r0 __asm__("r0") = 4;
 register const char *r1 __asm__("r1") = s;
 __asm__ volatile("svc 0x123456" : "+r"(r0) : "r"(r1) : "memory");
}
static void number(unsigned n) {
 char b[12]; unsigned i = 10; b[11] = 0;
 do { b[i--] = '0' + n % 10; n /= 10; } while (n);
 say(&b[i + 1]);
}
static void finish(unsigned status) {
 unsigned block[2] = {0x20026, status};
 register unsigned r0 __asm__("r0") = 0x20;
 register unsigned *r1 __asm__("r1") = block;
 __asm__ volatile("svc 0x123456" : "+r"(r0) : "r"(r1) : "memory");
 for (;;) {}
}
void main(void) {
 unsigned control; __asm__ volatile("mrc p15, 0, %0, c1, c0, 0" : "=r"(control));
 if (control & 5u) { say("FAIL MMU or data cache enabled\\n"); finish(1); }
 say("PASS MMU=off data_cache=off\\n");
 const unsigned codes[5] = {0, 1, 3, 1, 1};
 const unsigned beats[5] = {1, 4, 16, 4, 4};
 for (unsigned i = 0; i < 5; ++i) {
  dma_result r;
  int rc = run_chain(codes[i], i == 4, i != 3, &r);
  if (rc != 0) { say("FAIL bounded DMA completion\\n"); finish(1); }
  say("burst="); number(beats[i]); say(" skip="); number(i == 4);
  say(" notify="); number(i != 3); say(" bad_words="); number(r.bad_words);
  say(" tc="); number(r.tc); say(" error="); number(r.error);
  say(" enabled="); number(r.enabled); say(" guards="); number(r.guards_ok); say("\\n");
  if (r.bad_words != (i == 4 ? 32u : 0u) || r.tc != (i == 3 ? 0u : 1u) ||
      r.error || r.enabled || !r.guards_ok) finish(1);
 }
 dma_result r;
 if (run_chain(7, 0, 1, &r) != -2) finish(1);
 say("PASS unselected burst rejected\\n");
 finish(0);
}
`);
const compiler = run(['arm-none-eabi-gcc', '--version']).split('\n')[0];
const qemu = run(['qemu-system-arm', '--version']).split('\n')[0];
run(['arm-none-eabi-gcc', '-mcpu=arm926ej-s', '-marm', '-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-ffreestanding', '-fno-builtin', '-nostdlib', '-T', 'link.ld', 'start.S', 'driver.c', '-lgcc', '-o', 'dma.elf']);
run(['arm-none-eabi-objcopy', '-O', 'binary', 'dma.elf', 'dma.bin']);
const output = run(['qemu-system-arm', '-M', 'versatilepb', '-m', '128M', '-display', 'none', '-serial', 'none', '-monitor', 'none', '-nic', 'none', '-audio', 'none', '-semihosting-config', 'enable=on,target=native', '-kernel', 'dma.bin']);
assert.equal((output.match(/^burst=/gm) ?? []).length, 5);
assert.match(output, /PASS unselected burst rejected/);
put('qemu.log', output);

// Explicit input schedule, not controller timing or a real double-buffer run.
function schedule(dma, delay, cpu, count) {
  assert.ok([dma, delay, cpu, count].every(Number.isSafeInteger));
  assert.ok(dma > 0 && delay >= 0 && cpu >= 0 && count > 0 && count <= 100);
  let free = 0;
  const rows = [];
  for (let i = 0; i < count; ++i) {
    const ready = (i + 1) * dma;
    const start = Math.max(ready + delay, free);
    const end = start + cpu, reuse = (i + 2) * dma;
    rows.push({buffer: i % 2, ready, start, end, reuse, positiveMargin: end < reuse});
    free = end;
  }
  return rows;
}
const schedules = [7, 8, 9].map(cpu => ({dma: 10, delay: 2, cpu, count: 4, unit: 'assumed ms', rows: schedule(10, 2, cpu, 4)}));
assert.ok(schedules[0].rows.every(r => r.positiveMargin));
assert.equal(schedules[0].rows.at(-1).end, 49);
assert.equal(schedules[1].rows[0].end, schedules[1].rows[0].reuse);
assert.equal(schedules[1].rows[0].positiveMargin, false);
assert.equal(schedules[2].rows[0].end - schedules[2].rows[0].reuse, 1);
assert.equal(4 * (10 + 2 + 7), 76);
assert.equal(schedule(10, 0, 20, 3)[2].start, 50, 'CPU backlog retained');
assert.throws(() => schedule(0, 0, 7, 4));
assert.throws(() => schedule(10, -1, 7, 4));
put('schedules.json', JSON.stringify(schedules, null, 2) + '\n');
const report = {status: 'PASS', recordedAt: new Date().toISOString(), file, sha256: hash(article), sourceSha256: hash(source), work, compiler, qemu, output, qemuRuns: 1, commandCount: commands.length, schedules,
  limits: ['PL080 functional QEMU memory-to-memory transfers; no STM32H7 execution', 'No burst throughput, interrupt latency, cache behavior or physical timing measurement', 'Double-buffer schedule is a deterministic assumption model, not an executed peripheral stream', 'Compiler publication barrier is not a target CPU barrier or cache synchronization primitive']};
put('report.json', JSON.stringify(report, null, 2) + '\n');
console.log(output.trim());
console.log('PASS schedule safe/boundary/late, finite batch and CPU backlog');
console.log(join(work, 'report.json'));
