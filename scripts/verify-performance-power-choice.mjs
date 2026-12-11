import assert from 'node:assert/strict';
import {readFileSync, writeFileSync, mkdirSync} from 'node:fs';
import {resolve, join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';

const file = 'src/content/blog/embedded/performance-engineering/part3-09-power-vs-performance.md';
const article = readFileSync(file, 'utf8');
const work = resolve(process.env.POWER_CHOICE_WORK ?? `/private/tmp/performance-power-choice-${Date.now()}`);
mkdirSync(work, {recursive: true});
const hash = input => createHash('sha256').update(input).digest('hex');
const sources = {};
for (const [, name, source] of article.matchAll(/^```js title="([^"]+)"\n([\s\S]*?)^```/gm)) {
  sources[name] = source;
  writeFileSync(join(work, name), source);
}
assert.ok(sources['job-energy.mjs'] && sources['compare-job.mjs']);
const demo = spawnSync(process.execPath, ['compare-job.mjs'], {cwd: work, encoding: 'utf8', timeout: 10000});
assert.equal(demo.status, 0, demo.stderr);
assert.match(demo.stdout, /totalMJ: 68/);
const {evaluate} = await import(pathToFileURL(join(work, 'job-energy.mjs')).href);
const job = {work: 'sensor-block-v1', units: 1, windowMs: 100, deadlineMs: 100};
const base = {work: job.work, units: 1, activeMs: 20, activeW: 3,
  idleW: 0.1, wakeMs: 0, wakeW: 0, enterMs: 0, enterW: 0};
const checks = [], results = {};
function check(name, fn) { fn(); checks.push(name); }
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-10, `${actual} != ${expected}`);
for (const [name, patch, expected] of [
  ['Slow', {activeMs: 100, activeW: 1}, 100],
  ['Fast A', {activeW: 5}, 108],
  ['Fast B', {}, 68],
]) check(name, () => {
  const r = evaluate(job, {...base, ...patch});
  near(r.totalMJ, expected); assert.equal(r.meetsDeadline, true); results[name] = r;
});
for (const [power, expected] of [[6.4, 99.5], [6.5, 100], [6.6, 100.5]]) {
  check(`transition ${power}W`, () => {
    const r = evaluate(job, {...base, wakeMs: 2, enterMs: 3, wakeW: power, enterW: power});
    near(r.totalMJ, expected); near(r.completionMs, 22); near(r.idleMs, 75);
    near(r.activeMJ, 60); near(r.idleMJ, 7.5); near(r.transitionMJ, power * 5);
    results[`transition ${power}W`] = r;
  });
}
check('short deadline filters Slow without changing energy', () => {
  const slow = evaluate({...job, deadlineMs: 30}, {...base, activeMs: 100, activeW: 1});
  const fast = evaluate({...job, deadlineMs: 30}, base);
  assert.equal(slow.meetsDeadline, false); assert.equal(fast.meetsDeadline, true);
  near(slow.totalMJ, 100); near(fast.totalMJ, 68);
});
for (const [wakeMs, ok] of [[9.999, true], [10, true], [10.001, false], [11, false]]) {
  check(`completion boundary wake=${wakeMs}ms`, () => {
    const r = evaluate({...job, deadlineMs: 30}, {...base, wakeMs, wakeW: 0.1});
    assert.equal(r.meetsDeadline, ok);
    if (wakeMs === 11) { near(r.completionMs, 31); results['late wake'] = r; }
  });
}
check('entry after completion still fits entire window', () => {
  const r = evaluate({...job, deadlineMs: 20}, {...base, enterMs: 80, enterW: 0.1});
  assert.equal(r.meetsDeadline, true); near(r.idleMs, 0); near(r.totalMJ, 68);
  assert.throws(() => evaluate(job, {...base, enterMs: 80.001}), /phases exceed window/);
});
check('same job metadata must match', () => {
  assert.throws(() => evaluate(job, {...base, units: 2}), /different completed work/);
  assert.throws(() => evaluate(job, {...base, work: 'different-input'}), /different completed work/);
});
for (const key of ['windowMs', 'deadlineMs', 'units']) {
  check(`reject invalid job ${key}`, () => {
    for (const value of [0, -1, NaN, Infinity, '100', undefined])
      assert.throws(() => evaluate({...job, [key]: value}, base), RangeError);
  });
}
for (const key of ['activeMs', 'activeW', 'idleW', 'wakeMs', 'wakeW', 'enterMs', 'enterW']) {
  check(`reject invalid mode ${key}`, () => {
    for (const value of [-1, NaN, Infinity, '1', undefined])
      assert.throws(() => evaluate(job, {...base, [key]: value}), RangeError);
  });
}
check('invalid work id and deadline outside window', () => {
  for (const work of ['', null, 7]) assert.throws(() => evaluate({...job, work}, {...base, work}), RangeError);
  assert.throws(() => evaluate({...job, deadlineMs: 101}, base), RangeError);
});
check('overflow is rejected', () => {
  assert.throws(() => evaluate(job, {...base, activeW: Number.MAX_VALUE}), /energy overflow/);
  const hugeJob = {...job, windowMs: Number.MAX_VALUE, deadlineMs: Number.MAX_VALUE};
  assert.throws(() => evaluate(hugeJob, {...base, activeMs: Number.MAX_VALUE, wakeMs: Number.MAX_VALUE}), /phases exceed window/);
});
const report = {status: 'PASS', file, articleSha256: hash(article), node: process.version, work,
  sourceHashes: Object.fromEntries(Object.entries(sources).map(([name, source]) => [name, hash(source)])),
  exampleRun: {args: [process.execPath, 'compare-job.mjs'], status: demo.status, stdout: demo.stdout},
  checks, checkGroups: checks.length, results,
  limits: ['All power/duration inputs are assumptions, no board or power sensor execution',
    'No Linux governor change, CPU affinity, hotplug or OPP transition',
    'Deadline feasibility excludes competing jobs, IRQ delays and execution-time uncertainty',
    'Work identity/completed units are caller metadata; output equivalence needs a separate check']};
writeFileSync(join(work, 'report.json'), JSON.stringify(report, null, 2) + '\n');
console.log(`PASS power choice: ${checks.length} check groups; demo, deadline and transition boundaries, invalid inputs\n${join(work, 'report.json')}`);
