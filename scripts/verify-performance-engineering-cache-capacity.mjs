#!/usr/bin/env node
// Checks Performance Engineering 2-05 (a loop slightly larger than the cache): runs cache.c from the post,
// compares its output with the quoted blocks, the main prose numbers and the chart points, and with closed-form values.
// The M2 Pro timings are not rerun; chase.c is only compiled. Needs cc.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const post = readFileSync('src/content/blog/embedded/performance-engineering/part2-05-cache-basics.md', 'utf8');
const figure = readFileSync('public/images/blog/perf-eng/diagrams/part2-05-over-capacity.tex', 'utf8');
const has = (text) => assert.ok(post.includes(text), `not in the post: ${text}`);
const near = (a, b, tolerance, what) => assert.ok(Math.abs(a - b) <= tolerance, `${what}: ${a} vs ${b}`);
const work = mkdtempSync(join(tmpdir(), 'cache-capacity-'));
try {
  for (const name of ['cache.c', 'chase.c']) {
    const found = [...post.matchAll(/^```c title="([^"]+)"\n([\s\S]*?)^```$/gm)].filter((m) => m[1] === name);
    assert.equal(found.length, 1, name);
    writeFileSync(join(work, name), found[0][2]);
    execFileSync('cc', ['-O2', '-Wall', '-Wextra', '-Werror', name, '-o', name.slice(0, -2)], { cwd: work });
  }
  const [sizes, ways, pages] = execFileSync(join(work, 'cache'), { encoding: 'utf8' }).trimEnd().split('\n\n');
  has(`\`\`\`text\n${sizes}\n\`\`\``);
  for (const part of [ways, pages]) has(`\`\`\`text\n${part.slice(part.indexOf('\n') + 1)}\n\`\`\``);
  console.log('PASS cache.c output matches the three quoted blocks');

  const rows = (part) => new Map(part.split('\n').map((l) => l.trim().split(/\s+/).filter((x) => x !== 'KB').map(Number))
    .filter((r) => r.every(Number.isFinite)).map(([k, ...v]) => [k, v]));
  const size = rows(sizes), page = rows(pages);
  const LINES = 512;                                             // 32 KB of 64-byte lines
  const lru = (kb, w) => {                                       // a set with more lines than ways always misses
    const sets = LINES / w, n = kb * 16;
    let bad = 0;
    for (let s = 0; s < sets; s++) { const k = Math.floor(n / sets) + (s < n % sets); if (k > w) bad += k; }
    return 100 * bad / n;
  };
  for (const [kb, [random, lru2, lru4]] of size) {
    near(lru2, lru(kb, 2), 0.051, `LRU 2-way ${kb}`);
    near(lru4, lru(kb, 4), 0.051, `LRU 4-way ${kb}`);
    if (kb > 32 && kb <= 40) near(random, 200 * (kb - 32) / kb, 0.2, `random ${kb}: 2 KB per KB over`);
  }
  const choose = (n, k) => (k === 0 ? 1 : choose(n, k - 1) * (n - k + 1) / k);
  const scattered = (n, colours, w) => {                         // pages per colour follow a binomial
    let sum = 0;
    for (let k = w + 1; k <= n; k++) sum += k * choose(n, k) * colours ** -k * (1 - 1 / colours) ** (n - k);
    return 100 * sum * colours / n;
  };
  for (const [kb, [, lru2, lru4]] of page) {
    near(lru2, scattered(kb / 4, 4, 2), 1.5, `scattered 2-way ${kb}`);
    near(lru4, scattered(kb / 4, 2, 4), 1.5, `scattered 4-way ${kb}`);
  }
  console.log('PASS LRU, random and scattered-page results agree with the closed forms');

  // Numbers the prose takes from the output.
  const [r36, a36, b36, r36turn, , b36turn] = size.get(36).map(Math.round);
  has(`| 4-way, 무작위 교체 (Cortex-A53, Cortex-M7) | ${r36}% |`);
  has(`| 2-way, LRU 교체 (Cortex-A72) | ${a36}% |`);
  has(`| 4-way, LRU 교체 | ${b36}% |`);
  has(`miss가 ${r36}%, ${b36}%`);
  has(`| 그대로 둠 | ${r36}% |`);
  has(`| 한 바퀴씩 번갈아 거꾸로 읽음 | ${r36turn}% |`);
  has(`LRU라면 ${b36}%가 ${b36turn}%로`);
  has(`무작위 교체에서는 ${r36}%가 ${r36turn}%로`);
  has(`A53과 같은 구조에서 ${Math.round(page.get(32)[0])}%, A72와 같은 구조에서 ${Math.round(page.get(32)[1])}%`);
  const visit = 20 + (r36 / 100) * 100;
  has(`20 + 0.${r36} × 100 = ${visit}사이클`);
  has(`약 ${(visit * 576 / (20 * 512)).toFixed(1)}배`);

  const mac = new Map([...post.matchAll(/^\| (\d+) KB \| (?:\d+%)? ?\| ([\d.]+) ns \| ([\d.]+) ns \| ([\d.]+) ns \|$/gm)].map((m) => [Number(m[1]), m.slice(2).map(Number)]));
  assert.equal(mac.size, 6);
  const [flat] = mac.get(128), [full] = mac.get(208);
  near(mac.get(136)[0] / flat, 2.4, 0.06, '136 KB'); near(mac.get(144)[0] / flat, 3.8, 0.06, '144 KB'); near(mac.get(144)[2] / mac.get(128)[2], 1.2, 0.05, 'in order');
  has(`약 ${Math.round(100 * (mac.get(136)[0] - flat) / (full - flat))}%가 miss`);
  has(`144 KB가 ${mac.get(144)[0]} ns에서 ${mac.get(144)[1]} ns로`);
  const cut = (from) => {                                        // random 4-way: 2 misses per set with 5 lines
    const count = Array(128).fill(0);
    for (let n = 0; n < 576; n++) if (n < from * 16 || n >= (from + 4) * 16) count[n % 128]++;
    return 100 * 2 * count.filter((k) => k === 5).length / 512;
  };
  assert.deepEqual([0, 4, 32].map(cut), [0, 25, 0]);
  has('4~8 KB 구간을 옮기면'); has('miss가 25%로');
  has(`64 × 5 = 320개, 576개의 ${b36}%`); has(`64 × 2 = 128개, ${r36}%`);
  has(`${(b36 / 16).toFixed(1)}%쯤으로 나옵니다`); has(`${r36}%가 ${(r36 / 16).toFixed(1)}%쯤으로 보이므로`);
  console.log('PASS numbers in the prose and tables');

  // Chart: x is (KB - 28), y is percent.
  const line = (colour) => new Map([...figure.match(new RegExp(`draw=${colour}[^\\n]*?(\\(.*);`))[1].matchAll(/\((\d+),([\d.]+)\)/g)].map((m) => [Number(m[1]) + 28, Number(m[2])]));
  const [red, orange, blue, green] = ['conbord', 'hibord', 'absbord', 'impbord'].map(line);
  for (const [kb, y] of red) near(y, lru(kb, 4), 0.06, `chart LRU 4 ${kb}`);
  for (const [kb, y] of orange) near(y, lru(kb, 2), 0.06, `chart LRU 2 ${kb}`);
  for (const [kb, y] of green) near(y, 100 * (kb - 32) / kb, 0.06, `chart excess ${kb}`);
  for (const [kb, [random]] of size) if (kb >= 32) near(blue.get(kb), random, 0.11, `chart random ${kb}`);
  console.log('PASS chart points');
} finally {
  rmSync(work, { recursive: true, force: true });
}
