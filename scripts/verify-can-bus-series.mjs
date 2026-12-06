#!/usr/bin/env node
// Extract and run the examples; never configure a CAN interface or transmit on a physical bus.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync, mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { load } from 'js-yaml';
import { createMarkdownProcessor } from '@astrojs/markdown-remark';

const root = fileURLToPath(new URL('../', import.meta.url));
const base = 'src/content/blog/embedded/protocols/can-bus';
const work = mkdtempSync(join(tmpdir(), 'can-bus-series-'));
const arg = name => {
  const i = process.argv.indexOf(name);
  if (i < 0) return undefined;
  assert.ok(process.argv[i + 1] && !process.argv[i + 1].startsWith('--'), `${name} requires a value`);
  return process.argv[i + 1];
};
const python = arg('--python') ?? 'python3';
const reportPath = arg('--report');
const articles = readdirSync(join(root, base)).filter(name => /^chapter\d+-.*\.md$/.test(name)).sort().map(name => {
  const source = readFileSync(join(root, base, name), 'utf8');
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(source);
  assert.ok(match, name);
  return { name, source, meta: load(match[1]), body: match[2] };
});
assert.equal(articles.length, 12);
for (const [i, article] of articles.entries()) {
  assert.equal(article.meta.seriesOrder, i + 1, article.name);
  assert.equal(article.meta.series, 'CAN Bus 심화', article.name);
  assert.equal(article.meta.draft, true, 'review must not publish drafts');
  assert.ok(!/[ぁ-ゖァ-ヺ]/.test(article.body), 'Korean prose expected');
}
function fence(chapter, title) {
  const blocks = [...articles[chapter - 1].body.matchAll(/^```[^\n]*title="([^"]+)"\n([\s\S]*?)^```/gm)]
    .filter(block => block[1] === title);
  assert.equal(blocks.length, 1, title);
  return blocks[0][2];
}
async function module(chapter, title) {
  const path = join(work, title);
  writeFileSync(path, fence(chapter, title));
  return import(pathToFileURL(path));
}
function run(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8', cwd: work, timeout: 60000 });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result.stdout;
}

const { bitTiming } = await module(2, 'can-bit-timing.mjs');
assert.deepEqual(bitTiming(42000000, 6, 11, 2), { bitrate: 500000, samplePoint: 12 / 14 });
assert.deepEqual(bitTiming(80000000, 10, 13, 2), { bitrate: 500000, samplePoint: 0.875 });
assert.deepEqual(bitTiming(80000000, 2, 15, 4), { bitrate: 2000000, samplePoint: 0.8 });
for (const values of [[0, 1, 1, 1], [1, 0, 1, 1], [42000000, 6, 11, 3], [1, 1, NaN, 1]]) {
  assert.throws(() => bitTiming(...values), RangeError);
}
assert.equal(1 / (1 / 120 + 1 / 120), 60);
assert.equal(1 / (3 / 120), 40);

const { stuffBits } = await module(3, 'can-cc-stuff.mjs');
assert.equal(stuffBits('00000'), '000001');
assert.equal(stuffBits('11111'), '111110');
assert.equal(stuffBits('010101'), '010101');
// Independent decoder as an oracle, including a required final stuff bit at run length five.
function destuff(encoded) {
  let raw = '', last = '', run = 0;
  for (let i = 0; i < encoded.length; i++) {
    const bit = encoded[i];
    raw += bit;
    run = bit === last ? run + 1 : 1;
    last = bit;
    if (run === 5) {
      const inserted = encoded[++i];
      assert.ok(inserted !== undefined && inserted !== bit);
      last = inserted;
      run = 1;
    }
  }
  return raw;
}
let stuffingCases = 0;
for (let length = 0; length <= 12; length++) {
  for (let value = 0; value < 2 ** length; value++) {
    const raw = length ? value.toString(2).padStart(length, '0') : '';
    const encoded = stuffBits(raw);
    assert.equal(destuff(encoded), raw);
    assert.ok(!/000000|111111/.test(encoded));
    if (length) assert.ok(encoded.length - length <= Math.floor((length - 1) / 4));
    stuffingCases++;
  }
}
assert.throws(() => stuffBits('0102'), TypeError);
assert.equal(44 + 64 + 3, 111);
assert.equal(Math.floor((34 + 64 - 1) / 4), 24);
assert.equal(135 / 500000 * 1000000, 270);

const { arbitrationKey } = await module(4, 'can-arbitration-key.mjs');
assert.ok(arbitrationKey({ id: 0x120 }) < arbitrationKey({ id: 0x121 }));
for (const baseId of [0, 1, 0x123, 0x7ff]) {
  const standardData = arbitrationKey({ id: baseId });
  const standardRemote = arbitrationKey({ id: baseId, remote: true });
  const extendedData = arbitrationKey({ id: baseId * 0x40000, extended: true });
  assert.ok(standardData < standardRemote && standardRemote < extendedData);
}
assert.ok(arbitrationKey({ id: 0x100 * 0x40000, extended: true }) < arbitrationKey({ id: 0x123 }));
assert.throws(() => arbitrationKey({ id: 0x800 }), RangeError);
assert.throws(() => arbitrationKey({ id: 0x20000000, extended: true }), RangeError);

writeFileSync(join(work, 'esr.c'), fence(5, 'bxcan-esr-decode.c'));
writeFileSync(join(work, 'esr-test.c'), `#include <assert.h>
#include "esr.c"
int main(void) {
  struct bxcan_status example = decode_bxcan_esr(0x05800032u);
  assert(example.tec == 128 && example.rec == 5 && example.lec == 3);
  assert(example.passive && !example.bus_off);
  unsigned cases = 0;
  for (unsigned tec = 0; tec < 256; tec++)
    for (unsigned lec = 0; lec < 8; lec++)
      for (unsigned flags = 0; flags < 4; flags++) {
        unsigned rec = 255 - tec;
        uint32_t word = (rec << 24) | (tec << 16) | (lec << 4) | (flags << 1);
        struct bxcan_status decoded = decode_bxcan_esr(word);
        assert(decoded.tec == tec && decoded.rec == rec && decoded.lec == lec);
        assert(decoded.passive == !!(flags & 1));
        assert(decoded.bus_off == !!(flags & 2));
        cases++;
      }
  assert(cases == 8192);
  return 0;
}
`);
run('clang', ['-std=c11', '-Wall', '-Wextra', '-Werror', '-fsanitize=address,undefined',
  join(work, 'esr-test.c'), '-o', join(work, 'esr-test')]);
run(join(work, 'esr-test'), []);
assert.equal(128 * 11 / 500000, 0.002816);

const { fdLength, fdDlc } = await module(7, 'can-fd-dlc.mjs');
const legal = [0, 1, 2, 3, 4, 5, 6, 7, 8, 12, 16, 20, 24, 32, 48, 64];
for (const [dlc, length] of legal.entries()) {
  assert.equal(fdLength(dlc), length);
  assert.equal(fdDlc(length), dlc);
}
for (let required = 0; required <= 64; required++) {
  const code = fdDlc(required);
  assert.ok(legal[code] >= required);
  assert.ok(code === 0 || legal[code - 1] < required);
}
assert.equal(fdLength(fdDlc(18)), 20);
for (const value of [-1, 65, 1.5, NaN]) assert.throws(() => fdDlc(value), RangeError);
assert.throws(() => fdLength(16), RangeError);
const { xlLength } = await module(8, 'can-xl-length.mjs');
for (let dlc = 0; dlc <= 2047; dlc++) assert.equal(xlLength(dlc), dlc + 1);
for (const value of [-1, 2048, 1.5]) assert.throws(() => xlLength(value), RangeError);
assert.equal(2048 * 8 / 10000000, 0.0016384);

const { sdoUploadResponse } = await module(9, 'canopen-sdo-response.mjs');
const bytes = hex => Uint8Array.from(Buffer.from(hex.replaceAll(' ', ''), 'hex'));
assert.deepEqual(sdoUploadResponse(0x2000, 0, bytes('43 00 20 00 78 56 34 12')), { size: 4, value: 0x12345678 });
for (const [command, size, value] of [[0x4f, 1, 0x78], [0x4b, 2, 0x5678], [0x47, 3, 0x345678]]) {
  const payload = bytes('43 00 20 00 78 56 34 12');
  payload[0] = command;
  assert.deepEqual(sdoUploadResponse(0x2000, 0, payload), { size, value });
}
assert.deepEqual(sdoUploadResponse(0x2000, 0, bytes('80 00 20 00 00 00 02 06')), { abort: 0x06020000 });
assert.throws(() => sdoUploadResponse(0x2001, 0, bytes('43 00 20 00 78 56 34 12')), RangeError);
assert.throws(() => sdoUploadResponse(0x2000, 0, bytes('40 00 20 00 00 00 00 00')), RangeError);
assert.throws(() => sdoUploadResponse(0x2000, 0, new Uint8Array(7)), RangeError);

const { decodeJ1939Id } = await module(10, 'j1939-id.mjs');
assert.deepEqual(decodeJ1939Id(0x0cf00400), { priority: 3, reserved: 0, dataPage: 0, pgn: 0xf004, source: 0, destination: null });
assert.deepEqual(decodeJ1939Id(0x18eaff80), { priority: 6, reserved: 0, dataPage: 0, pgn: 0xea00, source: 0x80, destination: 0xff });
assert.equal(decodeJ1939Id(0x18eeff80).pgn, 0xee00);
for (let destination = 0; destination < 256; destination++) {
  assert.equal(decodeJ1939Id(0x18ea0080 + destination * 256).pgn, 0xea00);
  assert.equal(decodeJ1939Id(0x18ea0080 + destination * 256).destination, destination);
}
assert.equal(decodeJ1939Id(0x1bff0180).pgn, 0x3ff01); // Both PGN page bits retained.
assert.throws(() => decodeJ1939Id(0x80000123), RangeError);
assert.equal(Math.ceil(20 / 7), 3);
assert.equal(255 * 7, 1785);

// Real third-party parsers and transport, not replacements that mirror the article code.
writeFileSync(join(work, 'vehicle.dbc'), fence(12, 'vehicle.dbc'));
for (const [chapter, title] of [[11, 'can-virtual-roundtrip.py'], [12, 'dbc-virtual-roundtrip.py']]) {
  writeFileSync(join(work, title), fence(chapter, title));
  run(python, [join(work, title)]);
}
writeFileSync(join(work, 'negative-cases.py'), `import can, cantools
from cantools.database.errors import DecodeError, EncodeError
db = cantools.database.load_file("vehicle.dbc")
m = db.get_message_by_name("EngineData")
assert m.frame_id == 0x100 and not m.is_extended_frame and m.length == 8
for length in range(8):
    try: m.decode(bytes(length))
    except DecodeError: pass
    else: raise AssertionError("truncated payload accepted")
try: db.decode_message(0x101, bytes(8))
except KeyError: pass
else: raise AssertionError("unknown ID accepted")
try: m.encode({"EngineSpeed": 512, "Throttle": 101, "EngTemp": 25})
except EncodeError: pass
else: raise AssertionError("out-of-range signal accepted")
with can.Bus(interface="virtual", channel="negative") as rx, can.Bus(interface="virtual", channel="negative") as tx:
    rx.set_filters([{"can_id": 0x123, "can_mask": 0x7ff, "extended": False}])
    tx.send(can.Message(arbitration_id=0x124, is_extended_id=False, data=[1], check=True))
    assert rx.recv(timeout=0.01) is None
    tx.send(can.Message(arbitration_id=0x123, is_extended_id=True, data=[1], check=True))
    assert rx.recv(timeout=0.01) is None
    tx.send(can.Message(arbitration_id=0x123, is_extended_id=False, data=[1], check=True))
    result = rx.recv(timeout=1)
    assert result is not None and bytes(result.data) == b"\\x01"
print(can.__version__, cantools.__version__)
`);
const pythonVersions = run(python, [join(work, 'negative-cases.py')]).trim();
let shellBlocks = 0, pythonBlocks = 0;
for (const article of articles) {
  for (const match of article.body.matchAll(/^```(bash|python)[^\n]*\n([\s\S]*?)^```/gm)) {
    const isPython = match[1] === 'python';
    const path = join(work, `syntax-${isPython ? pythonBlocks++ : shellBlocks++}.${isPython ? 'py' : 'sh'}`);
    writeFileSync(path, match[2]);
    if (isPython) run(python, ['-c', 'import ast,sys; ast.parse(open(sys.argv[1]).read())', path]);
    else run('bash', ['-n', path]);
  }
}

const slugs = new Map();
const contentRoot = join(root, 'src/content/blog');
for (const name of readdirSync(contentRoot, { recursive: true }).filter(name => name.endsWith('.md'))) {
  const source = readFileSync(join(contentRoot, name), 'utf8');
  const match = /^---\n([\s\S]*?)\n---\n/.exec(source);
  if (!match) continue;
  const meta = load(match[1]);
  if (meta?.slug) slugs.set(`/blog/${meta.slug}`, source.replace(match[0], ''));
}
const markdown = await createMarkdownProcessor({ syntaxHighlight: false });
const rendered = new Map();
let localLinks = 0, images = 0;
for (const article of articles) {
  await markdown.render(article.body);
  for (const match of article.body.matchAll(/(!?)\[[^\]]*\]\((\/[^\s)]+)\)/g)) {
    const [path, fragment] = match[2].split('#');
    localLinks++;
    if (path.startsWith('/blog/')) {
      assert.ok(slugs.has(path), `${article.name}: missing ${path}`);
      if (fragment) {
        if (!rendered.has(path)) rendered.set(path, await markdown.render(slugs.get(path)));
        assert.ok(rendered.get(path).metadata.headings.some(h => h.slug === decodeURIComponent(fragment)), fragment);
      }
    } else if (path.startsWith('/images/')) {
      assert.ok(existsSync(resolve(root, 'public', path.slice(1))), path);
      if (match[1]) images++;
    }
  }
}
const report = {
  status: 'PASS', chapters: 12, draftsPreserved: 12, stuffingCases, esrCases: 8192,
  xlLengthCases: 2048, shellBlocks, pythonBlocks, localLinks, images, pythonVersions,
  verified: ['article-extracted timing/stuffing/arbitration/FD/XL/SDO/J1939 examples',
    'C ESR extraction with ASan/UBSan', 'real cantools DBC parsing and python-can virtual transport',
    'unknown ID, truncated payload, range errors, filtering and timeout', 'Markdown rendering, links and image paths'],
  unverified: ['physical bus and controller execution', 'Linux SocketCAN/vcan runtime',
    'wire arbitration, ACK, FD/XL CRC generation, bus-off recovery and timing guarantees'],
  articles: articles.map(a => ({ file: `${base}/${a.name}`, sha256: createHash('sha256').update(a.source).digest('hex') })),
};
if (reportPath) writeFileSync(resolve(reportPath), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));
