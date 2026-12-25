#!/usr/bin/env node
// Checks Performance Engineering 2-04 (overlapping cache misses): model.py output, that every loop in
// overlap.c and search.c computes the same answer, and the ratios quoted from the tables. The post's
// timings are not rerun; a small data size keeps this short. Needs an arm64 host with cc.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const file = 'src/content/blog/embedded/performance-engineering/part2-04-speculative-execution.md';
const source = readFileSync(file, 'utf8');
const block = (title) => {
  const found = [...source.matchAll(/^```\w+ title="([^"]*)"\n([\s\S]*?)^```$/gm)].filter((m) => m[1] === title);
  assert.equal(found.length, 1, `expected one block titled ${title}`);
  return found[0][2];
};
const work = mkdtempSync(join(tmpdir(), 'overlap-'));
const run = (cmd, args = []) => execFileSync(cmd, args, { cwd: work, encoding: 'utf8' });
try {
  writeFileSync(join(work, 'model.py'), block('model.py'));
  assert.ok(source.includes(`$ python3 model.py\n${run('python3', ['-I', 'model.py'])}\`\`\``), 'model.py output');
  console.log('PASS model.py output matches the post');

  // The numbers the prose derives from the tables.
  const ratio = (a, b, want, digits = 0) => assert.equal((a / b).toFixed(digits), want, `${a} / ${b}`);
  const cell = (re) => { const m = source.match(re); assert.ok(m, String(re)); return m.slice(1).map((x) => Number(x.replace(',', ''))); };
  const [one] = cell(/^\| 리스트: .* \| ([\d.]+) ns \|$/m), [tab] = cell(/^\| 번호표: .* \| ([\d.]+) ns \|$/m);
  ratio(one, tab, '29');
  const split = [...source.matchAll(/^\| (\d+) \| ([\d.]+) ns \| ([\d.]+) \|$/gm)];
  assert.equal(split.length, 4);
  for (const [, , ns, times] of split) ratio(one, Number(ns), times, (times.split('.')[1] ?? '').length);
  const [branch1, csel1] = cell(/^\| 앞의 답을 .* \| \**([\d,]+) ns\** \| \**([\d,]+) ns\** \|$/m);
  ratio(csel1, branch1, '1.7', 1);
  for (const [adds, big, small] of [...source.matchAll(/^\| (\d+) \| ([\d.]+) ns \| ([\d.]+) ns \| ([\d.]+) ns \|$/gm)]
    .map((m) => { assert.ok(Math.abs(m[2] - m[3] - m[4]) < 0.6, m[0]); return m.slice(1).map(Number); })
    .filter(([n]) => n >= 48 && n <= 200)) {
    const window = (130 / (big - small)) * (adds + 9);     // 9 instructions of the loop itself
    assert.ok(window > 395 && window < 465, `window ${window}`);
  }
  console.log('PASS ratios and memory waits quoted from the tables');

  if (process.arch !== 'arm64') {
    console.log('SKIPPED overlap.c and search.c: arm64 host required');
  } else {
    const cc = process.env.CC ?? 'cc';
    const shrink = (name, from, to) => {
      const code = block(name);
      assert.equal(code.split(from).length, 2, `${name}: ${from}`);
      writeFileSync(join(work, name), code.replace(from, to));
      run(cc, ['-O2', '-Wall', '-Wextra', '-Werror', name, '-o', name.replace('.c', '')]);
      return run(join(work, name.replace('.c', '')));
    };
    const sums = (text) => [...text.matchAll(/^([\w ]+?) +[\d. ]+(?:ns\/search, )? *sum (\d+)$/gm)].map((m) => [m[1], m[2]]);
    const [large, small] = shrink('overlap.c', '1u << 21', '1u << 14').split(/^-- .*$/m).map(sums);
    const branch = Object.fromEntries(large.filter(([n]) => n.startsWith('branch')));
    const same = large.filter(([n]) => !n.startsWith('branch'));
    assert.equal(same.length, 16); assert.equal(small.length, 10);
    for (const set of [same, small]) assert.equal(new Set(set.map(([, s]) => s)).size, 1, JSON.stringify(set));
    assert.equal(branch.branch_never, '0');
    assert.ok(BigInt(branch.branch_random) > 0n && BigInt(branch.branch_random) < BigInt(same[0][1]));
    writeFileSync(join(work, 'extra.c'), block('extra.c'));
    run(cc, ['-O2', '-Wall', '-Wextra', '-Werror', '-c', 'extra.c']);
    const found = sums(shrink('search.c', '1u << 26', '1u << 16'));
    assert.equal(found.length, 4); assert.equal(new Set(found.map(([, s]) => s)).size, 1, JSON.stringify(found));
    console.log('PASS overlap.c and search.c build cleanly and every variant returns the same sum');
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
