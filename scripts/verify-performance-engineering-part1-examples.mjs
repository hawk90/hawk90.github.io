#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const root = process.cwd();
const base = 'src/content/blog/embedded/performance-engineering';
const files = [
  '00-preface.md', 'part1-01-methodology.md', 'part1-02-metrics.md',
  'part1-03-measurement.md', 'part1-04-statistics.md', 'part1-05-realtime.md',
  'part1-06-benchmark.md', 'part1-07-modeling.md', 'part1-08-profiling-overview.md',
];
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'performance-part1-'));
const log = [];
function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { cwd: scratch, encoding: 'utf8', timeout: 60000, ...opts });
  if (r.error) throw r.error;
  return { status: r.status, output: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}
function source(title) {
  const escaped = title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`^\\x60\\x60\\x60c title="${escaped}"[^\\n]*\\n([\\s\\S]*?)^\\x60\\x60\\x60\\s*$`, 'm');
  const text = fs.readFileSync(path.join(root, base, 'part1-04-statistics.md'), 'utf8');
  const match = text.match(pattern);
  assert.ok(match, `named C fence missing: ${title}`);
  return match[1] + '\n';
}
function compileRun(title) {
  const code = source(title);
  const src = path.join(scratch, `${title}.c`);
  const exe = path.join(scratch, title);
  fs.writeFileSync(src, code);
  const c = run('clang', ['-std=c11', '-Wall', '-Wextra', '-Werror', src, '-o', exe]);
  assert.equal(c.status, 0, `${title}: clang failed\n${c.output}`);
  const e = run(exe, []);
  assert.equal(e.status, 0, `${title}: runtime assertions failed\n${e.output}`);
  log.push(`${title}: host C compile + assertions PASS`);
  return src;
}
const tested = ['bounded-log2-histogram'];
for (const title of tested) {
  compileRun(title);
}
// Prove that assertions catch an incorrect expected bucket, rather than only proving success.
const original = fs.readFileSync(sourcePath('bounded-log2-histogram'), 'utf8');
function sourcePath(title) {
  return path.join(scratch, `${title}.c`);
}
const bad = original.replace('hist[31] == 1', 'hist[31] == 2');
assert.notEqual(bad, original, 'negative fixture replacement must apply');
fs.writeFileSync(sourcePath('bounded-log2-histogram'), bad);
const badExe = path.join(scratch, 'bounded-log2-histogram-negative');
const cc = run('clang', ['-std=c11', '-Wall', '-Wextra', '-Werror', sourcePath('bounded-log2-histogram'), '-o', badExe]);
assert.equal(cc.status, 0, cc.output);
const negative = run(badExe, []);
assert.notEqual(negative.status, 0, 'mutated negative fixture unexpectedly passed');
log.push('negative assertion fixture: deliberately incorrect bucket expectation rejected PASS');

// 1-02: both models are deterministic, so their output must equal the article.
const metrics = fs.readFileSync(path.join(root, base, 'part1-02-metrics.md'), 'utf8');
for (const name of ['gateway.py', 'curve.py']) {
  const block = [...metrics.matchAll(/^\x60\x60\x60python title="([\w.]+)"\n([\s\S]*?)^\x60\x60\x60$/gm)].find((m) => m[1] === name);
  assert.ok(block, `1-02: no block ${name}`);
  fs.writeFileSync(path.join(scratch, name), block[2]);
  const model = run('python3', ['-I', path.join(scratch, name)]);
  assert.equal(model.status, 0, model.output);
  assert.ok(metrics.includes(`$ python3 ${name}\n${model.output}`), `${name} output differs from 1-02:\n${model.output}`);
}
// the diagnosis needs one queue that both loses and delays, and draining must cure the delay
assert.match(metrics, /^bursts, queue 12 .*late 1000 .*lost 4000$/m);
assert.match(metrics, /^bursts, take all .*max +2\.4 ms .*late +0 .*lost 0$/m);
log.push('1-02: gateway.py and curve.py output PASS');

// 1-06: the simulation is seeded, and compare.py must tell its four answers apart by exit code.
const bench = fs.readFileSync(path.join(root, base, 'part1-06-benchmark.md'), 'utf8');
const ab = fs.mkdtempSync(path.join(scratch, 'benchmark-'));
for (const m of bench.matchAll(/^\x60\x60\x60\w+ title="([\w.]+)"\n([\s\S]*?)^\x60\x60\x60$/gm)) fs.writeFileSync(path.join(ab, m[1]), m[2]);
const simulated = run('python3', ['simulate.py'], { cwd: ab });
assert.equal(simulated.status, 0, simulated.output);
assert.ok(bench.includes(`$ python3 simulate.py\n${simulated.output}`), `simulate.py output differs from 1-06:\n${simulated.output}`);
for (const [scale, wobble, status, verdict] of [[0.9, 0, 0, /: faster$/m], [1, 0, 0, /: within the limit$/m], [1.1, 0, 1, /: slower$/m], [1, 0.2, 2, /: cannot tell$/m], [0, 0, 2, /zero, negative or not a number/]]) {
  fs.writeFileSync(path.join(ab, 'runs.txt'), Array.from({ length: 20 }, (_, i) => `100 ${100 * scale + (i % 2 ? 100 : -100) * wobble}\n`).join(''));
  const judged = run('python3', ['compare.py', '--file', 'runs.txt'], { cwd: ab });
  assert.equal(judged.status, status, judged.output);
  assert.match(judged.output, verdict);
}
for (const broken of ['', '100 101\n100', '100 101 102\n', '100 abc\n', '100 inf\n'.repeat(20)]) {
  fs.writeFileSync(path.join(ab, 'runs.txt'), broken);
  assert.equal(run('python3', ['compare.py', '--file', 'runs.txt'], { cwd: ab }).status, 2, `broken input must not read as slower: ${broken}`);
}
log.push('1-06: simulate.py output and compare.py verdicts PASS');

// 1-03: grain.py output, short.c on the host, cycles.h for Cortex-M4 when CMSIS_DEVICE_INCLUDE is set.
const measurement = fs.readFileSync(path.join(root, base, 'part1-03-measurement.md'), 'utf8');
const clocks = fs.mkdtempSync(path.join(scratch, 'measurement-'));
for (const m of measurement.matchAll(/^\x60\x60\x60\w+ title="([\w.]+)"\n([\s\S]*?)^\x60\x60\x60$/gm)) fs.writeFileSync(path.join(clocks, m[1]), m[2]);
const grain = run('python3', ['-I', path.join(clocks, 'grain.py')], { cwd: clocks });
assert.equal(grain.status, 0, grain.output);
assert.ok(measurement.includes(`$ python3 grain.py\n${grain.output}`), `grain.py output differs from 1-03:\n${grain.output}`);
const shortBuild = run('clang', ['-O2', '-Wall', '-Wextra', '-Werror', 'short.c', '-o', 'short'], { cwd: clocks });
assert.equal(shortBuild.status, 0, shortBuild.output);
assert.match(run(path.join(clocks, 'short'), []).output, /^one call:.*\nbatch: .* difference .* ns\n$/);
log.push('1-03: grain.py output and short.c host run PASS; timing not checked');
if (process.env.CMSIS_DEVICE_INCLUDE) {
  fs.writeFileSync(path.join(clocks, 'use.c'), '#include "cycles.h"\nbool on(void) { return cycles_init(); }\nuint32_t cost(void) { return cycles_cost(); }\n');
  const arm = run('arm-none-eabi-gcc', ['-std=c11', '-O2', '-mcpu=cortex-m4', '-mthumb', '-Wall', '-Wextra', '-Werror', '-DSTM32F407xx',
    '-isystem', path.resolve(process.env.CMSIS_DEVICE_INCLUDE), '-c', 'use.c', '-o', 'use.o'], { cwd: clocks });
  assert.equal(arm.status, 0, arm.output);
  log.push('1-03: cycles.h Cortex-M4 compile PASS; not run on a board');
}

// 1-05: deadline.h (clock wrap, tardiness), rta.py output, and the FreeRTOS experiment when KERNEL is set.
const realtime = fs.readFileSync(path.join(root, base, 'part1-05-realtime.md'), 'utf8');
const lab = fs.mkdtempSync(path.join(scratch, 'realtime-'));
for (const m of realtime.matchAll(/^\x60\x60\x60\w+ title="([\w.]+)"\n([\s\S]*?)^\x60\x60\x60$/gm)) fs.writeFileSync(path.join(lab, m[1]), m[2]);
fs.writeFileSync(path.join(lab, 'host.c'), `#include <assert.h>
#include "deadline.h"
int main(void) {
    deadline_t d = { .limit_us = 10 };
    assert(!deadline_record(&d, 100, 102, 110));
    assert(deadline_record(&d, 0xfffffff8u, 0xfffffffcu, 7));      /* wraps: late 4, response 15 */
    assert(d.jobs == 2 && d.miss == 1 && d.resp_max == 15 && d.tardy_max == 5);
    assert(d.start_min == 2 && d.start_max == 4 && d.resp_sum == 25);
    return 0;
}
`);
const hc = run('clang', ['-std=c11', '-Wall', '-Wextra', '-Werror', 'host.c', '-o', 'host'], { cwd: lab });
assert.equal(hc.status, 0, hc.output);
assert.equal(run(path.join(lab, 'host'), []).status, 0, 'deadline.h host assertions failed');
const rta = run('python3', ['-I', path.join(lab, 'rta.py')], { cwd: lab });
assert.equal(rta.status, 0, rta.output);
assert.ok(realtime.includes(`$ python3 rta.py\n${rta.output}`), `rta.py output differs from 1-05:\n${rta.output}`);
log.push('1-05: deadline.h wrap/tardiness assertions and rta.py output PASS');
if (process.env.KERNEL) {
  const desk = run('sh', ['run.sh', '-DP_MOTOR=2', '-DP_COMM=2'], { cwd: lab }).output;
  assert.match(desk, /^jobs 1000 avg 5055 max 7051 us, .* miss 0,/, desk);
  const product = run('sh', ['run.sh', '-DP_MOTOR=2', '-DP_COMM=0'], { cwd: lab }).output;
  assert.match(product, /^jobs 1000 avg 5060 max 8061 us, .* miss 10,/, product);
  assert.ok(realtime.includes(product.slice(product.indexOf('\n') + 1)), `miss trace differs from 1-05:\n${product}`);
  log.push('1-05: FreeRTOS phase experiment (desk 0 misses, product 10) PASS');
  // Two phases of the worst-input sweep and one after the fix, within 2 us of the post.
  const worst = (args) => run('sh', ['run.sh', '-DLONG_EVERY=1', '-DSECONDS=1', ...args], { cwd: lab }).output;
  for (const [args, max, miss] of [[['-DP_MOTOR=0', '-DP_COMM=0'], 10076, 83], [['-DP_MOTOR=1', '-DP_COMM=1'], 10080, 83], [['-DP_MOTOR=0', '-DP_COMM=0', '-DSPLIT'], 7064, 0]]) {
    const out = worst(args);
    const m = out.match(/^jobs 83 avg \d+ max (\d+) us, .* miss (\d+),/);
    assert.ok(m && Math.abs(m[1] - max) <= 2 && Number(m[2]) === miss, `${args.join(' ')}: ${out}`);
  }
  log.push('1-05: worst input at two phases and after the fix PASS');
} else log.push('1-05: FreeRTOS phase experiment NOT RUN (set KERNEL and put arm-none-eabi-gcc in PATH)');

const preface = fs.readFileSync(path.join(root, base, files[0]), 'utf8');
function frontmatter(text) {
  const fm = text.match(/^---\n([\s\S]*?)\n---/m)?.[1] ?? '';
  return Object.fromEntries(['slug', 'date', 'series', 'seriesOrder', 'draft', 'title', 'description'].map((key) => [key, fm.match(new RegExp(`^${key}:.*$`, 'm'))?.[0] ?? '']));
}
for (const f of files) {
  const rel = `${base}/${f}`;
  const head = spawnSync('git', ['show', `HEAD:${rel}`], { cwd: root, encoding: 'utf8' });
  assert.equal(head.status, 0, `cannot read HEAD:${rel}`);
  const current = fs.readFileSync(path.join(root, rel), 'utf8');
  const before = frontmatter(head.stdout);
  const after = frontmatter(current);
  for (const key of ['slug', 'date', 'series', 'seriesOrder', 'draft', 'title']) assert.equal(after[key], before[key], `${f}: ${key} changed`);
  if (f === 'part1-05-realtime.md') assert.match(after.description, /관측한 최댓값/, '1-05 description must match the rewritten question');
  else if (f === 'part1-06-benchmark.md') assert.match(after.description, /자기 자신과 비교/, '1-06 description must match the rewritten question');
  else assert.equal(after.description, before.description, `${f}: unexpected description change`);
}
log.push('metadata invariant: slug/date/series/order/draft/title preserved; descriptions unchanged except 1-05 and 1-06');

assert.match(preface, /본문은 6개 Part 56편입니다/);
const counts = [1, 2, 3, 4, 5, 6].map((p) => fs.readdirSync(path.join(root, base)).filter((f) => f.startsWith(`part${p}-`)).length);
assert.equal(counts.reduce((a, b) => a + b), 56, `files per part: ${counts}`);
counts.forEach((n, i) => assert.match(preface, new RegExp(`^### Part ${i + 1}: .*\\(${n}편\\)`, 'm'), `Part ${i + 1} count in the preface`));
log.push('series inventory: files per part match the preface');
for (const f of files) {
  const body = fs.readFileSync(path.join(root, base, f), 'utf8');
  assert.match(body, /^title: .+$/m, `${f} missing title`);
  assert.match(body, /^description: .+$/m, `${f} missing description`);
  assert.match(body, /^slug: "embedded\/performance-engineering\//m, `${f} slug mismatch`);
}
log.push('frontmatter required fields: title/description/series slug present on all 9 files');
console.log(log.join('\n'));
fs.rmSync(scratch, { recursive: true, force: true });
