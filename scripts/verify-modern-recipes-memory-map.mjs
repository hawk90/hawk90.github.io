// Builds and runs every code block of Modern Recipes 2-05 (ARM memory map) and
// compares the real output with the output blocks printed in the post.
// Needs Arm GNU Toolchain 14.2.Rel1 (ARM_GNU_BIN or PATH) and qemu-system-arm.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

const file = 'src/content/blog/embedded/modern-recipes/part2-05-arm-memory-map.md';
const source = readFileSync(file, 'utf8');
const blocks = [...source.matchAll(/^```(\w+)(?: title="([^"]*)")?\n([\s\S]*?)^```$/gm)]
  .map(([, lang, title = '', body]) => ({ lang, title, body }));
const block = (title) => {
  const found = blocks.filter((b) => b.title === title);
  assert.equal(found.length, 1, `expected one block titled ${title}`);
  return found[0].body;
};
const untitled = (lang, needle) => {
  const found = blocks.find((b) => b.lang === lang && !b.title && b.body.includes(needle));
  assert.ok(found, `${lang} block with ${needle}`);
  return found.body;
};

const toolchain = process.env.ARM_GNU_BIN
  ?? join(homedir(), '.cache/metl-toolchains/arm-gnu-toolchain-14.2.rel1-darwin-arm64-arm-none-eabi/bin');
const env = { ...process.env, PATH: `${toolchain}:${process.env.PATH}` };
const work = mkdtempSync(join(tmpdir(), 'memory-map-'));
function run(cwd, command) {
  const r = spawnSync('bash', ['-c', `set -e\n${command}`], { cwd, env, encoding: 'utf8', timeout: 60000 });
  assert.equal(r.status, 0, `${command}\n${r.stdout}${r.stderr}`);
  return r.stdout + r.stderr;
}
assert.match(run(work, 'arm-none-eabi-gcc --version'), /14\.2/, 'the post quotes GCC 14.2 output');

const names = ['startup.c', 'fault.c', 'fault.h', 'semi.h', 'probe.c', 'mpu.h', 'f407.ld'];
function project(dir, patch = {}) {
  const cwd = join(work, dir);
  mkdirSync(cwd);
  for (const name of names) writeFileSync(join(cwd, name), patch[name] ?? block(name));
  return cwd;
}
const build = untitled('bash', '-Map=probe.map');

const good = project('good');
assert.equal(run(good, build), block('실행 결과'), 'probe output differs from the post');

const map = readFileSync(join(good, 'probe.map'), 'utf8');
assert.ok(map.includes(block('probe.map (Memory Configuration)')), 'memory configuration');
let at = 0;
for (const line of block('probe.map (발췌)').trimEnd().split('\n')) {
  const next = map.indexOf(`${line}\n`, at);
  assert.ok(next >= 0, `map line not found in order: ${line}`);
  at = next + line.length;
}

const [rasr, ctrl] = untitled('c', 'no PRIVDEFENA').trimEnd().split('\n');
const wrongMpu = block('mpu.h')
  .replace(/^ {4}MPU_RASR[\s\S]*?;[^\n]*$(?=\n {4}MPU_CTRL)/m, rasr)
  .replace(/^ {4}MPU_CTRL = .*$/m, ctrl);
assert.ok(wrongMpu.includes(rasr) && wrongMpu.includes(ctrl) && !wrongMpu.includes('3u << 24'));
const wrong = project('wrong', { 'mpu.h': wrongMpu });
assert.equal(run(wrong, build).trimEnd().split('\n').at(-1), block('실행 결과의 마지막 줄').trimEnd());

// The post says the missing PRIVDEFENA alone is what stops the CPU.
const noDefault = project('no-privdefena', { 'mpu.h': block('mpu.h').replace(/^ {4}MPU_CTRL = .*$/m, ctrl) });
assert.equal(run(noDefault, build).trimEnd().split('\n').at(-1), block('실행 결과의 마지막 줄').trimEnd());

writeFileSync(join(work, 'stores.c'), block('stores.c'));
const asm = run(work, 'arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -O2 -ffreestanding -S stores.c -o -');
const instructions = asm.split('\n').filter((l) => l && !/^\s*[.@]/.test(l) && l !== 'buffer:').join('\n');
assert.equal(instructions.trim(), block('arm-none-eabi-gcc -O2 -S').trim());

// Inverse of the bit-band formula as printed in the post, over the corners of the 1 MB region.
const inverse = untitled('text', '원래 바이트 주소 =').trim().split('\n').map((l) => l.split(' = ')[1]);
assert.equal(inverse.length, 2);
const [toByte, toBit] = inverse.map((e) => new Function('alias', `return Math.floor(${e});`));
for (const offset of [0, 1, 0x300, 0x20000, 0xfffff]) {
  for (let bit = 0; bit < 8; bit++) {
    const alias = 0x22000000 + offset * 32 + bit * 4;
    assert.equal(toByte(alias), 0x20000000 + offset);
    assert.equal(toBit(alias), bit);
  }
}
console.log(`memory-map: all blocks of ${file} verified (${work})`);
