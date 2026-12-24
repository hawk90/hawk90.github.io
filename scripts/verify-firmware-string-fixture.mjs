#!/usr/bin/env node
// Builds the images of embedded-security ch09 from the published code blocks and
// checks the printed results. Needs python3 and TC=<arm-none-eabi toolchain>/bin.
import assert from 'node:assert/strict';
import {readFileSync, writeFileSync, mkdtempSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {join} from 'node:path';
import {tmpdir} from 'node:os';

const TC = process.env.TC;
if (!TC) { console.error('SKIPPED: set TC to the arm-none-eabi toolchain bin directory'); process.exit(3); }

const article = readFileSync('src/content/blog/embedded/embedded-security/chapter09-firmware-analysis.md', 'utf8');
const work = mkdtempSync(join(tmpdir(), 'firmware-strings-'));
const files = ['startup.c', 'semi.h', 'link.ld', 'build.sh', 'diag.c', 'diag-v11.c', 'diag-v12.c', 'collide.c',
  'vectors.py', 'load_base.py', 'fpcheck.py', 'fwcheck.py', 'policy.json'];
for (const name of files) {
  const blocks = [...article.matchAll(/^```\w+ title="([^"]+)"\n([\s\S]*?)^```/gm)].filter((m) => m[1] === name);
  assert.equal(blocks.length, 1, `${name}: ${blocks.length} code blocks`);
  writeFileSync(join(work, name), blocks[0][2]);
}
function run(exe, args, status = 0) {
  const p = spawnSync(exe, args, {cwd: work, encoding: 'utf8', timeout: 60000});
  if (p.error) throw p.error;
  assert.equal(p.status, status, p.stdout + p.stderr);
  return p.stdout;
}

assert.match(run('bash', ['build.sh']), /built:\s+554\s+449\s+141 bytes/);
assert.match(run('python3', ['vectors.py', 'fw-app.bin']), /first guess\s+= 0x08000000/);
assert.match(run('python3', ['load_base.py', 'fw.bin']), /0x08000000 {2}\(8 /);
assert.match(run('python3', ['load_base.py', 'fw-app.bin']), /0x0800c000 {2}\(8 /);
run('python3', ['load_base.py', 'fw-v12.bin'], 1);
assert.equal(run('python3', ['fpcheck.py']).match(/0xa996404a/g).length, 2);

const strings = (f) => run(join(TC, 'arm-none-eabi-strings'), ['-a', '-n', '6', f]);
assert.match(strings('fw.bin'), /^unlockme-2024$/m);
assert.doesNotMatch(strings('fw-v11.bin'), /unlockme|test-key/);
assert.equal(strings('fw-v12.bin').trim(), 'TH-1 fw v1.2.0');

assert.match(run('python3', ['fwcheck.py', 'policy.json', 'fw.bin'], 2), /^3 finding/m);
assert.match(run('python3', ['fwcheck.py', 'policy.json', 'fw-v12.bin']), /^0 finding/m);
run('python3', ['fwcheck.py', 'policy.json', 'fw.elf'], 1);
console.log('PASS: ch09 images, load addresses, strings and fwcheck match the post. QEMU, radare2, Ghidra and binwalk steps are not run here.');
