import assert from 'node:assert/strict';
import {readFileSync, writeFileSync, mkdirSync} from 'node:fs';
import {resolve, join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';

const file = 'src/content/blog/embedded/modern-recipes/part11-15-pcie-to-cxl.md';
const article = readFileSync(file, 'utf8');
const source = article.match(/^```js title="flex-bus.mjs"\n([\s\S]*?)^```/m)?.[1];
assert.ok(source, 'Article module missing');
const work = resolve(process.env.MODERN_CXL_WORK ?? `/private/tmp/modern-cxl-${Date.now()}`);
mkdirSync(work, {recursive: true, mode: 0o700});
const put = (name, value) => writeFileSync(join(work, name), value);
const hash = data => createHash('sha256').update(data).digest('hex');
put('flex-bus.mjs', source);
const {readFlexBus} = await import(pathToFileURL(join(work, 'flex-bus.mjs')).href);
const tests = [];
function check(name, fn) {fn(); tests.push({name, status: 'PASS'});}
function fixture(cap = 6, control = 2, status = 6) {
  const b = Buffer.alloc(32);
  b.writeUInt32LE(0x10023, 0);
  b.writeUInt32LE((32 << 20) | (2 << 16) | 0x1e98, 4);
  b.writeUInt16LE(7, 8);
  for (const [o, n] of [[10, cap], [12, control], [14, status]]) b.writeUInt16LE(n, o);
  return b;
}
for (const [label, bits, expected] of [['Type1', 3, ['cache', 'io']], ['Type2', 7, ['cache', 'io', 'mem']], ['Type3', 6, ['io', 'mem']]]) {
  check(`${label} support combination`, () => assert.deepEqual(readFlexBus(fixture(bits)).supported, expected));
}
check('control differs from reported state', () => {
  const r = readFlexBus(fixture());
  assert.deepEqual(r.control, ['io']); assert.deepEqual(r.reported, ['io', 'mem']);
  assert.equal(r.memoryAccess, 'not_tested'); assert.equal('type' in r, false);
});
check('higher bits do not change protocol mask', () => assert.deepEqual(readFlexBus(fixture(0x26, 2, 0x26)).supported, ['io', 'mem']));
check('short block rejected', () => assert.throws(() => readFlexBus(Buffer.alloc(31)), /short/));
for (const [label, offset, value] of [['wrong capability', 0, 1], ['wrong vendor', 4, 0x00220001], ['wrong revision', 4, 0x00211e98], ['wrong length', 4, 0x003021e98], ['wrong DVSEC ID', 8, 8]]) {
  check(`${label} rejected`, () => {const b = fixture(); b.writeUInt32LE(value, offset); assert.throws(() => readFlexBus(b), /unsupported/);});
}

// Walk the complete PCI snapshot rather than searching bytes for a matching ID.
function flexBlock(config) {
  assert.equal(config.length, 4096);
  assert.ok(![0, 0xffff].includes(config.readUInt16LE(0)));
  const seen = new Set();
  for (let o = 0x100; o;) {
    assert.ok(o >= 0x100 && !(o & 3) && o + 4 <= config.length && !seen.has(o), 'Invalid PCI chain');
    seen.add(o);
    const h = config.readUInt32LE(o); if (h === 0) break;
    assert.notEqual(h, 0xffffffff, 'Unreadable PCI header');
    if ((h & 0xffff) === 0x23) {
      assert.ok(o + 12 <= config.length);
      const h1 = config.readUInt32LE(o + 4), length = h1 >>> 20;
      if ((h1 & 0xffff) === 0x1e98 && config.readUInt16LE(o + 8) === 7) {
        assert.ok(length >= 12 && o + length <= config.length);
        return {offset: o, bytes: config.subarray(o, o + length)};
      }
    }
    o = h >>> 20;
  }
  throw new Error('Flex Bus DVSEC absent');
}
check('PCI chain loop rejected', () => {const b = Buffer.alloc(4096); b.writeUInt16LE(0x8086); b.writeUInt32LE((0x100 << 20) | 0x10001, 0x100); assert.throws(() => flexBlock(b), /chain/);});
check('missing DVSEC rejected', () => {const b = Buffer.alloc(4096); b.writeUInt16LE(0x8086); assert.throws(() => flexBlock(b), /absent/);});

let capture = null;
if (process.argv.includes('--capture')) {
  const raw = join(work, 'raw-capture');
  const child = spawnSync(process.execPath, ['scripts/verify-cxl-security-inventory.mjs', '--capture'], {
    env: {...process.env, CXL_SECURITY_WORK: raw}, encoding: 'utf8', timeout: 60000
  });
  put('collector.log', (child.stdout ?? '') + (child.stderr ?? ''));
  assert.equal(child.status, 0, child.error?.message ?? child.stderr);
  const provenance = JSON.parse(readFileSync(join(raw, 'report.json')));
  const rows = provenance.capture.rows.map(r => {
    const bytes = readFileSync(join(raw, r.port + '-config.bin'));
    assert.equal(hash(bytes), r.configSha256);
    const {offset, bytes: dvsec} = flexBlock(bytes);
    const words = [10, 12, 14].map(o => '0x' + dvsec.readUInt16LE(o).toString(16).padStart(4, '0'));
    return {port: r.port, role: r.port === 'mem0' ? 'Type3 endpoint model' : 'Root Port', bdf: r.bdf, dvsecOffset: '0x' + offset.toString(16), words, configSha256: r.configSha256, ...readFlexBus(dvsec)};
  });
  assert.equal(rows.length, 2);
  for (const r of rows) {
    assert.deepEqual(r.supported, ['io', 'mem']);
    assert.deepEqual(r.control, ['io']);
    assert.deepEqual(r.reported, ['io', 'mem']);
  }
  capture = {qemu: provenance.capture.qemu, rows, qtestCommandCount: provenance.capture.qtestCommandCount, rawReport: join(raw, 'report.json')};
}
const report = {status: 'PASS', recordedAt: new Date().toISOString(), file, sha256: hash(article), decoderSha256: hash(source), work, tests, capture,
  limits: ['Raw model PCI registers only; no Linux guest, region setup or data access', 'No physical link training, cache-coherence traffic or performance test', 'Type1/Type2 inputs are synthetic; port masks do not classify endpoint type']};
put('report.json', JSON.stringify(report, null, 2) + '\n');
console.log(`PASS cases=${tests.length}`);
for (const r of capture?.rows ?? []) console.log(`${r.port} ${r.bdf} ${r.dvsecOffset} cap/ctl/sta=${r.words.join('/')} ${JSON.stringify(readFlexBus(flexBlock(readFileSync(join(work, 'raw-capture', r.port + '-config.bin'))).bytes))}`);
console.log(join(work, 'report.json'));
