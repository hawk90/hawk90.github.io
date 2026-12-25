// Checks modern-recipes 4-13 (flash programming): builds the nine files printed in the
// post, runs the power-cut sweep and compares every number the post shows.
//   node scripts/verify-modern-recipes-flash-programming.mjs
// Optional: ARM_TOOLCHAIN_BIN=<dir> (Cortex-M4 build and size), RENODE=<binary> (needs the
// toolchain too), FLASH_WORK=<dir> (keep the work directory). Takes a few minutes on a busy PC.
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';

const post = readFileSync('src/content/blog/embedded/modern-recipes/part4-13-flash-programming.md', 'utf8');
const keep = process.env.FLASH_WORK;
const work = keep ?? mkdtempSync(join(tmpdir(), 'mr0413-'));
mkdirSync(work, {recursive: true});
function run(command, args, timeout = 300000) {
  const r = spawnSync(command, args, {cwd: work, encoding: 'utf8', timeout, maxBuffer: 2 ** 28});
  assert.equal(r.status, 0, `${command} ${args.join(' ')}\n${r.error ?? ''}${r.stdout}${r.stderr}`);
  return r.stdout;
}
const has = (text, why) => assert.ok(post.includes(text), `${why}: the post does not contain "${text}"`);
const n = value => Number(value).toLocaleString('en-US');

const files = {};
for (const [, name, body] of post.matchAll(/^```(?:c|bash) title="([^"]+)"\n([\s\S]*?)^```/gm)) {
  files[name] = body;
  writeFileSync(join(work, name), body);
}
assert.deepEqual(Object.keys(files).sort(), ['flash.c', 'hw.h', 'model.c', 'model.h', 'powercut.c',
  'rewrite.c', 'rules.c', 'run.sh', 'store.c']);
const excerpts = [...post.matchAll(/^```c\n([\s\S]*?)^```/gm)].map(m => m[1]);
assert.equal(excerpts.length, 3);
for (const e of excerpts) assert.ok(files['flash.c'].includes(e) || files['store.c'].includes(e), `stale excerpt:\n${e}`);

const out = run('bash', ['run.sh']);
const part = Object.fromEntries(out.split(/^== /m).slice(1).map(p => [p.slice(0, p.indexOf('\n')), p.slice(p.indexOf('\n') + 1)]));
has(part.rules, 'rules output');
has('== log in two sectors, header last\n' + part['log in two sectors, header last'], 'two-sector output');
function row(section, label) {
  const m = part[section].match(new RegExp(`^${label} +(\\d+) +(\\d+) +(\\d+) +(\\d+) +(\\d+)$`, 'm'));
  assert.ok(m, `${section}: ${label}`);
  return m.slice(1).map(Number);
}
const R = row('rewrite one sector', 'saving with an erase');
const A = row('log in one sector', 'adding one record');
const E = row('log in one sector', 'saving with an erase');
const H = row('log in two sectors, header first', 'saving with an erase');
const T = row('log in two sectors, header last', 'saving with an erase');
has(`| 다시 쓰기 | 저장마다 | ${n(R[0])} | ${n(R[1])} | ${n(R[2])} | **${n(R[3])}** |`, 'table 1');
has(`| 한 섹터 로그 | 기록 하나를 덧붙일 때 | ${n(A[0])} | ${n(A[1])} | ${n(A[2])} | ${A[3]} |`, 'table 1');
has(`| 한 섹터 로그 | 꽉 차서 지울 때 | ${E[0]} | ${E[1]} | ${E[2]} | **${E[3]}** |`, 'table 1');
has(`| 값을 옮긴 뒤 | ${T[0]} | ${T[1]} | ${T[2]} | ${T[3]} |`, 'order table');
has(`| 값을 옮기기 전 | ${H[0]} | ${H[1]} | ${H[2]} | **${H[3]}** |`, 'order table');
for (const label of ['adding one record', 'saving with an erase', '  and its retry', 'tidying at boot']) {
  const r = row('log in two sectors, header last', label);
  assert.ok(r[0] > 0 && r[3] === 0 && r[4] === 0, label);
}

const perErase = Number(out.match(/one erase every (\d+) saves/)[1]);
assert.equal(perErase, 2048 - 32);
const total = 10000 * 2 * perErase;
has(`약 ${n(Math.round(total / 1e4))}만 번`, 'lifetime');
has(`| 1분마다 | ${(10000 / 1440).toFixed(1)}일 | ${(total / 1440 / 365).toFixed(1)}년 |`, 'lifetime');
has(`| 1초마다 | ${(10000 / 3600).toFixed(1)}시간 | ${(total / 86400 / 365).toFixed(1)}년 |`, 'lifetime');
const worst = Number(out.match(/with an erase +[\d.]+ ms typical, +([\d.]+) ms at most\none erase/)[1]);
has(`최악에는 ${Math.round(worst)} ms`, 'stall');

// The sweep must notice a broken store, not only pass a good one.
function broken(name, from, to, args) {
  assert.equal(files['store.c'].split(from).length, 2, name);
  writeFileSync(join(work, `${name}.c`), files['store.c'].replace(from, to));
  run(process.env.CC ?? 'cc', ['-std=gnu11', '-O2', '-DHOST', '-o', name, 'powercut.c', 'model.c', 'flash.c', `${name}.c`]);
  return run(`./${name}`, args);
}
const counts = (text, label) => text.match(new RegExp(`^${label} +(\\d+) +(\\d+) +(\\d+) +(\\d+) +(\\d+)$`, 'm')).slice(1).map(Number);
const noCheck = broken('nocheck', ' && *word != 0 && *word != BLANK', '', ['4100', 'all']);
has(`지우는 저장에서 ${counts(noCheck, 'saving with an erase')[3]}번, 그 재시도에서 ${counts(noCheck, '  and its retry')[3]}번`, 'header check');
const reuse = counts(broken('reuse', 'next_slot = i + 1;', 'if (ok) next_slot = i + 1;', ['300']), 'adding one record');
has(`${n(reuse[0])}번 가운데 ${n(reuse[4])}번이 \`stuck\``, 'torn slot reuse');

let extra = 'Cortex-M4 build SKIPPED (set ARM_TOOLCHAIN_BIN)';
if (process.env.ARM_TOOLCHAIN_BIN) {
  const tool = name => join(process.env.ARM_TOOLCHAIN_BIN, `arm-none-eabi-${name}`);
  const flags = ['-mcpu=cortex-m4', '-mthumb', '-O2', '-Wall', '-Wextra', '-Werror', '-ffreestanding'];
  run(tool('gcc'), [...flags, '-c', 'flash.c', 'store.c']);
  const sizes = run(tool('size'), ['flash.o', 'store.o']).trim().split('\n').slice(1).map(l => l.trim().split(/\s+/).map(Number));
  has(`코드 ${sizes[0][0] + sizes[1][0]}바이트, RAM ${sizes[0][1] + sizes[0][2] + sizes[1][1] + sizes[1][2]}바이트`, 'size');
  extra = 'Cortex-M4 size OK, Renode SKIPPED (set RENODE)';
  if (process.env.RENODE) {
    writeFileSync(join(work, 'board.c'), `#include "hw.h"
extern uint32_t stack_top;
volatile uint32_t result[4];            /* open, wrong, raised word, boots */
void reset(void) {
    uint16_t v;
    result[0] = (uint32_t)store_open();
    result[1] = 0;
    if (result[0] == 1)                 /* empty: fill past two erases */
        for (uint32_t i = 0; i < 4200; i++)
            if (store_set(i % 32, (uint16_t)i) != 0) result[1]++;
    if (store_open() != 0) result[1]++;
    for (uint32_t k = 0; k < 32; k++)
        if (store_get(k, &v) != 0 || v != (k < 8 ? 4192 + k : 4160 + k))
            result[1]++;
    wr32(0x0800C000, 0x12340000);       /* no erase, no PG bit */
    wr32(0x0800C000, 0x00005678);
    result[2] = rd32(0x0800C000);
    result[3] = 0x600D;
    for (;;) {}
}
__attribute__((section(".vec"), used))
void *const vec[2] = { &stack_top, (void *)reset };
`);
    writeFileSync(join(work, 'board.ld'), `MEMORY { F(rx): ORIGIN = 0x08000000, LENGTH = 16K  R(rw): ORIGIN = 0x20000000, LENGTH = 64K }
stack_top = 0x20010000;
SECTIONS { .text : { KEEP(*(.vec)) *(.text*) *(.rodata*) } >F .bss (NOLOAD) : { *(.bss*) *(.data*) *(COMMON) } >R }
`);
    run(tool('gcc'), [...flags, '-nostdlib', '-T', 'board.ld', '-o', 'board.elf', 'board.c', 'flash.c', 'store.c']);
    const at = parseInt(run(tool('nm'), ['board.elf']).match(/^(\w+) \w result$/m)[1], 16);
    const read = [0, 4, 8, 12].map(o => `sysbus ReadDoubleWord 0x${(at + o).toString(16)}`).join('\n');
    writeFileSync(join(work, 'board.resc'), `logLevel 3
mach create
machine LoadPlatformDescription @platforms/cpus/stm32f4.repl
sysbus LoadELF @${work}/board.elf
emulation RunFor "2"
${read}
cpu Reset
sysbus WriteDoubleWord 0x${(at + 12).toString(16)} 0
cpu VectorTableOffset 0x08000000
emulation RunFor "1"
${read}
quit
`);
    const words = run(process.env.RENODE, ['--disable-xwt', '--console', '--plain', 'board.resc']).match(/^0x[0-9A-F]{8}\r?$/gm).map(Number);
    assert.deepEqual(words, [1, 0, 0x5678, 0x600D, 0, 0, 0x5678, 0x600D]);
    extra = 'Cortex-M4 size and Renode OK';
  }
}
if (!keep) rmSync(work, {recursive: true});
console.log(`4-13 flash programming: 9 files, power-cut tables, lifetime OK; ${extra}`);
