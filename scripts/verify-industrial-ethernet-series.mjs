#!/usr/bin/env node
// Run the article examples without NICs, privileges, VM images or private /tmp checkouts.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { load } from 'js-yaml';
import { createMarkdownProcessor } from '@astrojs/markdown-remark';

const root = fileURLToPath(new URL('../', import.meta.url));
const directory = join(root, 'src/content/blog/embedded/protocols/industrial-ethernet');
const work = mkdtempSync(join(tmpdir(), 'industrial-ethernet-series-'));
const files = readdirSync(directory).filter(name => /^chapter\d+-.*\.md$/.test(name)).sort();
assert.equal(files.length, 12, 'expected all twelve chapters');
const articles = files.map(name => {
  const source = readFileSync(join(directory, name), 'utf8');
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(source);
  assert.ok(match, name);
  return { name, source, meta: load(match[1]), body: match[2] };
});
for (const [i, article] of articles.entries()) {
  assert.equal(article.meta.seriesOrder, i + 1, article.name);
  assert.equal(article.meta.series, 'Industrial Ethernet 심화', article.name);
  assert.equal(article.meta.draft, false, article.name);
}
function fence(chapter, title) {
  const matches = [...articles[chapter - 1].body.matchAll(/^```[^\n]*title="([^"]+)"\n([\s\S]*?)^```/gm)]
    .filter(match => match[1] === title);
  assert.equal(matches.length, 1, title);
  return matches[0][2];
}
async function example(chapter, title) {
  const path = join(work, title);
  writeFileSync(path, fence(chapter, title));
  return import(pathToFileURL(path));
}
function run(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8', timeout: 60000, cwd: work });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr || result.stdout);
}

// Chapter 1: hypothetical payload rates, excluding all transport overhead.
assert.equal(64 * 32 * 8 / 0.00025, 65536000);
assert.equal(256 * 100 * 8 / 0.001, 204800000);

// Chapter 2: construct timestamps from independent physical delays and a clock offset.
const { ptpExchange } = await example(2, 'ptp-four-timestamps.mjs');
for (const epoch of [10000n, 10n ** 20n]) {
  for (const offset of [-50n, 0n, 75n]) {
    for (const [forward, reverse] of [[100n, 100n], [200n, 100n]]) {
      const t1 = epoch, t2 = t1 + forward + offset;
      const t3 = t2 + 1000n, t4 = t3 - offset + reverse;
      assert.deepEqual(ptpExchange(t1, t2, t3, t4), {
        offsetTimesTwoNs: 2n * offset + forward - reverse,
        pathDelayTimesTwoNs: forward + reverse,
      });
    }
  }
}
for (const args of [[0, 1n, 2n, 3n], [-1n, 1n, 2n, 3n], [0n, 2n, 1n, 3n], [2n, 2n, 3n, 1n]]) {
  assert.throws(() => ptpExchange(...args), RangeError);
}
const scheduled = [0, 250, 500, 750], actual = [0, 270, 500, 790];
assert.deepEqual(actual.map((value, i) => value - scheduled[i]), [0, 20, 0, 40]);
const intervalErrors = actual.slice(1).map((value, i) => value - actual[i] - 250);
assert.deepEqual(intervalErrors, [20, -20, 40]);
assert.equal(Math.max(...intervalErrors) - Math.min(...intervalErrors), 60);

// Chapters 3–4: two synthetic mapped devices, and a literal wire-layout fixture.
assert.equal(4 + 8, 0x0c);
assert.equal(2 * 2 + 2, 6);
const { parseEtherCAT } = await example(4, 'ethercat-frame-parser.mjs');
const hex = articles[3].body.match(/```text\n((?:[0-9a-f]{2}(?: |\n))+?)```/);
assert.ok(hex, 'article LRW hex fixture');
const frame = Buffer.from(hex[1].replace(/\s/g, ''), 'hex');
assert.equal(frame.length, 44);
const [lrw] = parseEtherCAT(frame);
assert.deepEqual([lrw.command, lrw.index, lrw.address, lrw.length, lrw.wkc], [12, 1, 16, 16, 0]);
for (let size = 0; size < frame.length; size++) {
  assert.throws(() => parseEtherCAT(frame.subarray(0, size)), RangeError);
}
const padded = Buffer.concat([frame, Buffer.alloc(16)]);
assert.equal(parseEtherCAT(padded).length, 1);
const snapshot = parseEtherCAT(padded);
padded[26] = 123;
assert.equal(snapshot[0].data[0], 0, 'parsed payload must own its bytes');
assert.throws(() => parseEtherCAT(Buffer.concat([frame, Buffer.alloc(1515 - frame.length)])), RangeError);
const chain = Buffer.alloc(58);
frame.copy(chain);
chain.writeUInt16LE(0x102a, 14); // 42-byte chain.
chain.writeUInt16LE(0x8010, 22); // 16-byte first payload, More=1.
chain[44] = 4;                  // FPRD.
chain[45] = 2;
chain.writeUInt16LE(1, 46);     // Station address.
chain.writeUInt16LE(0x130, 48); // AL Status offset.
chain.writeUInt16LE(2, 50);
chain.writeUInt16LE(8, 54);     // Synthetic AL Status value.
chain.writeUInt16LE(1, 56);     // Synthetic returned WKC.
const decoded = parseEtherCAT(chain);
assert.equal(decoded.length, 2);
assert.equal(decoded[0].more, true);
assert.equal(decoded[1].address, 0x01300001);
assert.equal(decoded[1].data.readUInt16LE(0), 8);
assert.equal(decoded[1].wkc, 1);
for (const [offset, value] of [[12, 0], [15, 0x20], [15, 0x18], [23, 0x08], [23, 0x80], [22, 0xff]]) {
  const invalid = Buffer.from(frame);
  invalid[offset] = value;
  assert.throws(() => parseEtherCAT(invalid), RangeError);
}
const missingMore = Buffer.from(chain);
missingMore.writeUInt16LE(16, 22);
assert.throws(() => parseEtherCAT(missingMore), RangeError);

// Chapters 5–7: cycle pipeline arithmetic, update time and independently specified status bits.
assert.equal(3 * (1518 + 20) * 8 * 10, 369120); // ns at 100 Mbit/s.
const { updateTimeNs } = await example(7, 'profinet-update-time.mjs');
assert.equal(updateTimeNs(32, 1), 1000000);
assert.equal(updateTimeNs(2, 4), 250000);
assert.equal(updateTimeNs(8, 1), 250000);
assert.equal(updateTimeNs(32, 512), 512000000);
for (const args of [[0, 1], [1, -1], [1.5, 2], [Number.MAX_SAFE_INTEGER, 2]]) {
  assert.throws(() => updateTimeNs(...args), RangeError);
}
const { decodeApduStatus } = await example(7, 'profinet-apdu-status.mjs');
for (const [status, valid, run, normal] of [[0x35, true, true, true], [0x31, false, true, true],
  [0x25, true, false, true], [0x15, true, true, false]]) {
  const result = decodeApduStatus(Uint8Array.of(0x12, 0x34, status, 0));
  assert.equal(result.cycleCounter, 0x1234);
  assert.equal(result.primary, true);
  assert.deepEqual([result.dataValid, result.providerRun, result.stationNormal], [valid, run, normal]);
}
assert.throws(() => decodeApduStatus(Uint8Array.of(1, 2, 3)), TypeError);
assert.throws(() => decodeApduStatus([1, 2, 3, 4]), TypeError);
assert.equal((0 - 65528 + 65536) % 65536, 8);

// Chapters 8–9: independent link-time arithmetic and schedule counterexamples.
const { checkSchedule } = await example(9, 'tsn-teaching-check.mjs');
const schedule = JSON.parse(fence(9, 'tsn-teaching-schedule.json'));
assert.deepEqual(checkSchedule(schedule), {
  totalMatches: true, criticalFits: true, boundaryGuardFits: true,
  criticalWireNs: '8832', requiredGuardNs: '12336',
});
assert.deepEqual(checkSchedule({ ...schedule, linkBps: 100000000 }), {
  totalMatches: true, criticalFits: false, boundaryGuardFits: false,
  criticalWireNs: '88320', requiredGuardNs: '123360',
});
assert.equal(12000 - 8832, 3168);
assert.ok(12000 - 5000 < 8832, 'late release misses window despite total capacity');
assert.equal((256 + 4 + 20) * 8 * 4, 8960);
const noGuard = structuredClone(schedule);
noGuard.entries[1].ns += 15000;
noGuard.entries[2].ns -= 15000;
assert.equal(checkSchedule(noGuard).totalMatches, true);
assert.equal(checkSchedule(noGuard).boundaryGuardFits, false);
const badTotal = { ...schedule, cycleNs: 999999 };
assert.equal(checkSchedule(badTotal).totalMatches, false);
const reordered = structuredClone(schedule);
[reordered.entries[1], reordered.entries[2]] = [reordered.entries[2], reordered.entries[1]];
assert.throws(() => checkSchedule(reordered), RangeError);
assert.throws(() => checkSchedule({ ...schedule, linkBps: 0 }), TypeError);

// Chapter 10: prefix parsing never implies a full valid POWERLINK frame.
const { decodeBasicPrefix } = await example(10, 'powerlink-basic-prefix.mjs');
const prefix = Uint8Array.from([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x88, 0xab, 1, 255, 240]);
assert.deepEqual(decodeBasicPrefix(prefix), { messageType: 1, destinationNodeId: 255, sourceNodeId: 240 });
for (let size = 0; size < 17; size++) assert.throws(() => decodeBasicPrefix(prefix.slice(0, size)), TypeError);
const wrongType = Uint8Array.from(prefix);
wrongType[13] = 0;
assert.throws(() => decodeBasicPrefix(wrongType), RangeError);
const { wireFloorNs } = await example(10, 'powerlink-wire-floor.mjs');
for (const [count, expected] of [[8, 120960n], [16, 228480n], [32, 443520n]]) {
  assert.equal(wireFloorNs(count), expected);
}
assert.equal(wireFloorNs(8) + 123040n, 244000n);
assert.ok(wireFloorNs(8) + 123040n > 200000n);
for (const args of [[0], [240], [1.5], [8, 0]]) assert.throws(() => wireFloorNs(...args), RangeError);

// Chapter 11: actual C from the article, exhaustive small-domain oracle and overflow cases.
writeFileSync(join(work, 'deadline.c'), fence(11, 'periodic-next-deadline.c'));
writeFileSync(join(work, 'deadline-test.c'), `#include <assert.h>
#include <stddef.h>
#include "deadline.c"
int main(void) {
    uint64_t next = 999, skipped = 888;
    for (uint64_t p = 1; p <= 100; p++) {
        for (uint64_t lag = 0; lag <= 1000; lag++) {
            uint64_t now = 5000 + lag, reference = 5000 + p, count = 0;
            while (reference <= now) { reference += p; count++; }
            assert(next_deadline(5000, now, p, &next, &skipped));
            assert(next == reference && skipped == count);
        }
    }
    next = 999; skipped = 888;
    assert(!next_deadline(100, 99, 1, &next, &skipped));
    assert(!next_deadline(0, 0, 0, &next, &skipped));
    assert(!next_deadline(0, 0, 1, NULL, &skipped));
    assert(!next_deadline(0, 0, 1, &next, &next));
    assert(!next_deadline(UINT64_MAX, UINT64_MAX, 1, &next, &skipped));
    assert(!next_deadline(0, UINT64_MAX, 1, &next, &skipped));
    assert(next == 999 && skipped == 888);
    assert(next_deadline(UINT64_MAX-2, UINT64_MAX-2, 1, &next, &skipped));
    assert(next == UINT64_MAX-1 && skipped == 0);
    return 0;
}
`);
run('clang', ['-std=c11', '-Wall', '-Wextra', '-Werror', '-fsanitize=address,undefined',
  join(work, 'deadline-test.c'), '-o', join(work, 'deadline-test')]);
run(join(work, 'deadline-test'), []);
assert.equal(1240 - 1000, 240);
assert.equal(1250 - 1240, 10);

// Chapter 12: directions have independent RPIs; empty payload still costs packets.
const { cyclicLoad } = await example(12, 'ethernet-ip-load.mjs');
assert.deepEqual(cyclicLoad(32, 32, 64, 1000, 2000), { packetsPerSecond: 48000, payloadBitsPerSecond: 16384000 });
assert.deepEqual(cyclicLoad(32, 32, 64, 500, 1000), { packetsPerSecond: 96000, payloadBitsPerSecond: 32768000 });
assert.deepEqual(cyclicLoad(1, 0, 0, 1000, 1000), { packetsPerSecond: 2000, payloadBitsPerSecond: 0 });
assert.deepEqual(cyclicLoad(1, 8, 16, 1000000, 2000000), { packetsPerSecond: 1.5, payloadBitsPerSecond: 128 });
for (const args of [[0, 1, 1, 1, 1], [1, -1, 1, 1, 1], [1, 1, 1, 0, 1], [1, 1, 1, 1, NaN]]) {
  assert.throws(() => cyclicLoad(...args), RangeError);
}

// Parse shell examples without executing configuration or transmitting traffic.
let shellBlocks = 0;
for (const article of articles) {
  for (const block of article.body.matchAll(/^```bash[^\n]*\n([\s\S]*?)^```/gm)) {
    const path = join(work, `shell-${shellBlocks++}.sh`);
    writeFileSync(path, block[1]);
    run('bash', ['-n', path]);
  }
}

// Resolve article links from frozen slugs and fragments from Astro's Markdown renderer.
const slugs = new Map();
const contentRoot = join(root, 'src/content/blog');
for (const file of readdirSync(contentRoot, { recursive: true }).filter(name => name.endsWith('.md'))) {
  const source = readFileSync(join(contentRoot, file), 'utf8');
  const match = /^---\n([\s\S]*?)\n---\n/.exec(source);
  if (!match) continue;
  const meta = load(match[1]);
  if (meta?.slug) slugs.set(`/blog/${meta.slug}`, { source, meta });
}
const markdown = await createMarkdownProcessor({ syntaxHighlight: false });
const rendered = new Map();
let localLinks = 0;
for (const article of articles) {
  await markdown.render(article.body);
  for (const match of article.body.matchAll(/\]\((\/[^\s)]+)\)/g)) {
    const [path, fragment] = match[1].split('#');
    localLinks++;
    if (path.startsWith('/blog/')) {
      const target = slugs.get(path.replace(/\/$/, ''));
      assert.ok(target, `${article.name}: missing ${path}`);
      assert.notEqual(target.meta.draft, true, `${article.name}: link targets draft ${path}`);
      if (fragment) {
        if (!rendered.has(path)) rendered.set(path, await markdown.render(target.source.replace(/^---\n[\s\S]*?\n---\n/, '')));
        const ids = rendered.get(path).metadata.headings.map(heading => heading.slug);
        assert.ok(ids.includes(decodeURIComponent(fragment)), `${article.name}: missing ${path}#${fragment}`);
      }
    } else if (path.startsWith('/images/')) {
      assert.ok(existsSync(resolve(root, 'public', path.slice(1))), `${article.name}: missing ${path}`);
    }
  }
}
console.log(JSON.stringify({
  status: 'PASS', chapters: articles.length, shellBlocks, localLinks,
  checks: ['article-extracted JS examples and literal frame fixtures',
    'symmetric/asymmetric PTP, truncated/chained frames, PROFINET status and timing',
    'TSN capacity/guard/late readiness, POWERLINK floor and asynchronous budget',
    '100100 C release cases with ASan/UBSan and overflow rejection',
    'EtherNet/IP directional load, Markdown rendering, published link targets and anchors'],
  limits: 'Synthetic and arithmetic checks only. No VM capture reproduction, upstream stack build, NIC or clock configuration, physical I/O, timing guarantee or conformance certification.',
}, null, 2));
