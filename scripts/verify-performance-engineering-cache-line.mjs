// Checks Performance Engineering 2-07 (cache line): builds the post's own code
// blocks, compares the prefetch model output, and recomputes the line counts
// that the post measured with Cachegrind. Timing is not checked.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const file = 'src/content/blog/embedded/performance-engineering/part2-07-cache-line.md';
const source = readFileSync(file, 'utf8');
const blocks = [...source.matchAll(/^```(\w+)(?: title="([^"]*)")?\n([\s\S]*?)^```$/gm)]
  .map(([, lang, title = '', body]) => ({ lang, title, body }));
const block = (title) => {
  const found = blocks.filter((b) => b.title === title);
  assert.equal(found.length, 1, `expected one block titled ${title}`);
  return found[0].body;
};
const work = mkdtempSync(join(tmpdir(), 'cache-line-'));
const cc = process.env.CC ?? 'cc';
const compile = (args) => execFileSync(cc, ['-std=c11', '-Wall', '-O2', ...args], { cwd: work });
try {
  for (const name of ['flow.h', 'burst.c', 'prefetch_model.c', 'soa.c']) {
    writeFileSync(join(work, name), block(name));
  }
  compile(['-c', 'burst.c']);
  compile(['-std=gnu11', '-c', 'soa.c']);
  compile(['prefetch_model.c', '-o', 'model']);
  assert.equal(execFileSync(join(work, 'model'), { encoding: 'utf8' }),
    block('패킷 하나에 드는 사이클'), 'prefetch model output');

  writeFileSync(join(work, 'layout.c'), `#include <stdio.h>
#include <stddef.h>
#include "flow.h"
int main(void) {
  printf("%zu %zu %zu %zu %zu", sizeof(struct packed), sizeof(struct aligned), sizeof(struct body),
    offsetof(struct packed, last_seen) + 4, offsetof(struct body, bytes) + 8);
}`);
  compile(['layout.c', '-o', 'layout']);
  const [packed, aligned, body, used, usedBody] =
    execFileSync(join(work, 'layout'), { encoding: 'utf8' }).split(' ').map(Number);
  assert.deepEqual([packed, aligned, body, used, usedBody], [48, 64, 64, 36, 32]);

  const N = 65536, L = 64;
  const lookup = (stride, span) => {
    let n = 0;
    for (let i = 0; i < N; i++) n += Math.floor((i * stride + span - 1) / L) - Math.floor(i * stride / L) + 1;
    return n;
  };
  const measured = Object.fromEntries([...source.matchAll(/^([1-6]): (\d+)$/gm)].map((m) => [m[1], +m[2]]));
  const near = (key, want) => assert.ok(Math.abs(measured[key] - want) <= 1, `test ${key}: ${measured[key]} vs ${want}`);
  near(1, lookup(packed, used));
  near(2, lookup(aligned, used));
  near(4, N * packed / L);
  near(5, N * aligned / L);
  near(6, N * 4 / L);
  const split = lookup(body, usedBody) + N;          // upper bound: no reuse of last_seen lines
  assert.ok(measured[3] <= split && measured[3] > split * 0.95);
  const even = (measured[5] - measured[6]) / ((measured[3] - measured[2]) / N);
  assert.ok(Math.abs(even - 65000) < 1000, `break-even ${even}`);

  // The two layout tables must say what the counts say.
  const row = (name) => {
    const cells = source.match(new RegExp(`^\\| ${name} \\| [\\d.]+ MB \\| ([\\d.]+) \\| ([\\d,]+) \\|$`, 'm'));
    assert.ok(cells, `layout row ${name}`);
    return [Number(cells[1]), Number(cells[2].replaceAll(',', ''))];
  };
  const layouts = [['48바이트 간격', 1, 4], ['64바이트 정렬', 2, 5], ['시각만 분리', 3, 6]];
  for (const [name, find, scan] of layouts) {
    const [perPacket, perScan] = row(name);
    assert.equal(perPacket.toFixed(2), (measured[find] / N).toFixed(2), `${name}: lines per packet`);
    assert.equal(perScan, measured[scan], `${name}: lines per scan`);
    const cost = source.match(new RegExp(`^\\| ${name} \\| ([\\d.]+) × \`P\` \\+ ([\\d,]+) \\| \\**([\\d.]+)만\\** \\| \\**([\\d.]+)만\\** \\|$`, 'm'));
    assert.ok(cost, `cost row ${name}`);
    for (const [cell, p] of [[cost[3], 1e4], [cost[4], 1e6]]) {
      assert.ok(Math.abs(Number(cell) * 1e4 - ((measured[find] / N) * p + perScan)) <= 600, `${name}: cost at P = ${p}: ${cell}`);
    }
  }
  console.log(`PASS PE 2-07: blocks build, model output and line counts match (break-even ${Math.round(even)})`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
