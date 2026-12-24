#!/usr/bin/env node
// Runs pciefeat.py exactly as published in PCIe Ch 19 against synthetic sysfs
// trees, and checks its AtomicOp verdict against the rule the kernel applies.
// The boots, the IOMMU command counts and the kernel module need the VMs
// described in the post and are not repeated here.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const post = new URL('../src/content/blog/embedded/hardware/pcie/chapter19-advanced-features.md', import.meta.url);
const text = readFileSync(post, 'utf8');
const work = mkdtempSync(join(tmpdir(), 'pcie-feature-'));
const listing = name => {
  const hit = text.match(new RegExp('```\\w+ title="' + name.replace('.', '\\.') + '"\\n([\\s\\S]*?)\\n```'));
  assert.ok(hit, `listing ${name} is missing from the post`);
  writeFileSync(join(work, name), hit[1] + '\n');
  return join(work, name);
};

const ENDPOINT = 0, ROOT = 4, UP = 5, DOWN = 6;
const EXP = 0x40;

/** One 4 KB config space with a PCI Express capability and extended capabilities. */
function config({kind, cap2 = 0, ctl2 = 0, ext = []}) {
  const raw = Buffer.alloc(4096);
  raw.writeUInt16LE(0x1af4, 0);
  raw.writeUInt16LE(0x10, 6);
  raw[0x34] = EXP;
  raw[EXP] = 0x10;
  raw.writeUInt16LE(2 | kind << 4, EXP + 2);
  raw.writeUInt32LE(cap2, EXP + 0x24);
  raw.writeUInt16LE(ctl2, EXP + 0x28);
  ext.forEach(([id, words], i) => {
    const at = 0x100 + i * 0x40;
    const next = i + 1 < ext.length ? at + 0x40 : 0;
    raw.writeUInt32LE((id | 1 << 16 | next << 20) >>> 0, at);
    for (const [off, value] of Object.entries(words)) raw.writeUInt16LE(value, at + Number(off));
  });
  return raw;
}

let count = 0;
/** chain is ordered from the root port down to the device. */
function run(chain, group) {
  const top = join(work, `tree${count++}`);
  const devices = join(top, 'devices');
  mkdirSync(devices, {recursive: true});
  let where = join(top, 'pci0000:00');
  const names = [];
  chain.forEach((fn, i) => {
    const bdf = i ? `0000:0${i}:00.0` : '0000:00:04.0';
    names.push(bdf);
    where = join(where, bdf);
    mkdirSync(where, {recursive: true});
    writeFileSync(join(where, 'config'), fn.raw ?? config(fn));
    symlinkSync(where, join(devices, bdf));
  });
  if (group) {
    const dir = join(top, 'groups', '6');
    mkdirSync(join(dir, 'devices'), {recursive: true});
    for (const bdf of group) writeFileSync(join(dir, 'devices', bdf), '');
    symlinkSync(dir, join(where, 'iommu_group'));
  }
  const result = spawnSync('python3', ['-I', script, names.at(-1), devices], {encoding: 'utf8'});
  const row = name => result.stdout.split('\n').find(line => line.startsWith(name)) ?? '';
  return {...result, row, names};
}

const script = listing('pciefeat.py');
try {
  // ATS: advertised, turned on, and the page-aligned promise.
  const port = {kind: ROOT, ext: [[0x0d, {4: 0x5f, 6: 0x1d}]]};
  let r = run([port, {kind: ENDPOINT, ext: [[0x0f, {4: 0x20, 6: 0x8000}]]}], ['0000:01:00.0']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.row('ATS'), /^ATS +yes +on +-$/);
  assert.match(r.stdout, /ACS at 0000:00:04\.0: cap 0x5f, ctl 0x1d, isolation on/);
  assert.match(r.stdout, /IOMMU group 6: 0000:01:00\.0/);
  r = run([port, {kind: ENDPOINT, ext: [[0x0f, {4: 0, 6: 0}]]}]);
  assert.match(r.row('ATS'), /^ATS +yes +off +requests not page aligned$/);
  assert.match(r.stdout, /IOMMU group: none/);
  r = run([port, {kind: ENDPOINT}]);
  assert.match(r.row('ATS'), /^ATS +no +off +-$/);

  // ACS: off, partly on, and bits the port cannot control.
  const acs = (cap, ctl) => run([{kind: ROOT, ext: [[0x0d, {4: cap, 6: ctl}]]}, {kind: ENDPOINT}]).stdout;
  assert.match(acs(0x5f, 0x00), /isolation off/);
  assert.match(acs(0x5f, 0x11), /isolation off/);
  assert.match(acs(0x5f, 0x15), /isolation off/);
  assert.match(acs(0x5f, 0x1f), /isolation on/);
  assert.match(acs(0x0d, 0x0d), /isolation on/);
  assert.match(run([{kind: ROOT}, {kind: ENDPOINT}]).stdout, /ACS at 0000:00:04\.0: no ACS/);

  // AtomicOp: every combination of three ports must agree with the kernel rule
  // in pci_enable_atomic_ops_to_root(), v6.12 drivers/pci/pci.c:3868-3897.
  const ROUTE = 0x40, COMP = 0x180, BLOCK = 0x80;
  for (let bits = 0; bits < 16; bits++) {
    const [root, up, down, block] = [1, 2, 4, 8].map(b => Boolean(bits & b));
    const kernel = root && up && down && !block;
    r = run([
      {kind: ROOT, cap2: root ? COMP : 0},
      {kind: UP, cap2: up ? ROUTE : 0, ctl2: block ? BLOCK : 0},
      {kind: DOWN, cap2: down ? ROUTE : 0},
      {kind: ENDPOINT, ctl2: kernel ? 0x40 : 0},
    ]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(/ok, 32\/64 bit$/.test(r.row('AtomicOp')), kernel, r.row('AtomicOp'));
    assert.equal(/ on /.test(r.row('AtomicOp')), kernel);
    assert.equal(/completes none/.test(r.row('AtomicOp')), !root);
  }

  // LTR, 10-bit Tag, TPH, PASID and PRI.
  r = run([
    {kind: ROOT, cap2: 0x800 | 0x10000 | 0x1000, ctl2: 0x400},
    {kind: ENDPOINT, cap2: 0x800 | 0x20000, ctl2: 0x400 | 0x1000,
      ext: [[0x17, {4: 2, 8: 0x100}], [0x1b, {6: 1}], [0x13, {4: 1}]]},
  ]);
  for (const name of ['LTR', '10-bit Tag', 'TPH']) assert.match(r.row(name), / yes +on +ok$/, r.row(name));
  for (const name of ['PASID', 'PRI']) assert.match(r.row(name), / yes +on +-$/, r.row(name));
  r = run([{kind: ROOT, cap2: 0x800}, {kind: ENDPOINT, cap2: 0x800}]);
  assert.match(r.row('LTR'), /0000:00:04\.0 has it off$/);

  // Without root only the first bytes are readable; the script must say so.
  r = run([port, {raw: config({kind: ENDPOINT}).subarray(0, 64)}]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /read only 64 bytes/);

  for (const name of ['run.sh', 'devtlb.sh']) {
    const check = spawnSync('sh', ['-n', listing(name)], {encoding: 'utf8'});
    assert.equal(check.status, 0, check.stderr);
  }
  listing('askatomic.c');
  console.log(`PASS pciefeat.py on ${count} synthetic trees, shell syntax, listings present`);
} finally {
  rmSync(work, {recursive: true, force: true});
}
