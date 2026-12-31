// Builds and runs the named code blocks of recipes 8-07 (SIMD) and 8-08 (NEON).
// Needs an AArch64 host, clang, gcc (RECIPES_GCC), arm-none-eabi-gcc (ARM_CC) and qemu-system-arm.
// 8-09 (stack) has its own script: verify-modern-recipes-stack.mjs.
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';

const work = process.env.RECIPES_REVIEW_WORK ?? mkdtempSync(join(tmpdir(), 'recipes-simd-neon-'));
mkdirSync(work, {recursive: true});
const clang = process.env.RECIPES_CLANG ?? '/opt/homebrew/opt/llvm/bin/clang';
const gcc = process.env.RECIPES_GCC ?? 'gcc-16';
const armcc = process.env.ARM_CC ?? 'arm-none-eabi-gcc';

const names = new Set();
for (const file of ['part8-07-simd.md', 'part8-08-neon.md']) {
  const source = readFileSync(join('src/content/blog/embedded/modern-recipes', file), 'utf8');
  for (const [, name, body] of source.matchAll(/^```[\w+]+ title="([^"]+)"\n([\s\S]*?)^```/gm)) {
    assert.ok(!names.has(name), `duplicate snippet title: ${name}`);
    names.add(name);
    writeFileSync(join(work, name), body);
  }
}
function run(command, args) {
  const result = spawnSync(command, args, {cwd: work, encoding: 'utf8', timeout: 60000});
  if (result.error) throw result.error;
  const output = (result.stdout ?? '') + (result.stderr ?? '');
  assert.equal(result.status, 0, `${command} ${args.join(' ')}\n${output}`);
  return output;
}
const pass = (label) => console.log(`PASS ${label}`);
const warnings = ['-Wall', '-Wextra', '-Werror'];
const sanitize = '-fsanitize=address,undefined';

// 8-07
run(clang, ['-O2', ...warnings, sanitize, 'neon_test.c', '-o', 'neon_test']);
assert.match(run('./neon_test', []), /lengths 0\.\.17 match scalar/);
pass('8-07 NEON add matches scalar for every tail length');
assert.match(run(gcc, ['-O3', '-fopt-info-vec-optimized', '-c', 'loops.c']), /loop vectorized/);
assert.match(run(gcc, ['-O3', '-fopenmp-simd', '-fopt-info-vec-optimized', '-c', 'omp.c']), /loop vectorized/);
pass('8-07 GCC reports vectorized loops, OpenMP reduction included');
run(armcc, ['-ffreestanding', '-mcpu=cortex-m55', '-mfloat-abi=hard', '-O2', ...warnings, '-S', 'simd-add-mve.c']);
assert.match(readFileSync(join(work, 'simd-add-mve.s'), 'utf8'), /vctp\.16/);
pass('8-07 MVE tail compiles to vctp.16');
run(armcc, ['-ffreestanding', '-nostdlib', '-mcpu=cortex-m55', '-mfloat-abi=hard', '-O2', ...warnings,
  '-Wl,-Ttext=0x100,-Tdata=0x20000000,--section-start=.vectors=0x0,-e,main', '-o', 'mve_test.elf', 'mve_test.c']);
assert.match(run('qemu-system-arm', ['-M', 'mps3-an547', '-display', 'none', '-semihosting', '-kernel', 'mve_test.elf']),
  /MVE: lengths 0\.\.17 match scalar/);
pass('8-07 MVE add matches scalar for every tail length on QEMU');
run(gcc, ['-O3', 'overlap.c', 'loops.c', '-o', 'overlap']);
const overlap = run('./overlap', []);
assert.match(overlap, /no restrict:  1 2 3 4 5 6 7 8/);
assert.match(overlap, /restrict:     1 1 1 1 2 1 1 1/);
run(gcc, ['-O3', '-fopenmp-simd', '-c', 'loops.c', 'omp.c']);
run(clang, ['-O1', ...warnings, 'simd_bench.c', 'loops.o', 'omp.o', '-o', 'simd_bench']);
pass('8-07 overlapping restrict buffers give the printed wrong answer; the benchmark builds');

// 8-08
const kernels = ['matmul.c', 'gray.c', 'gray16.c', 'sobel.c'];
for (const cc of [clang, gcc]) {
  run(cc, ['-std=gnu11', '-O1', ...warnings, sanitize, 'check.c', ...kernels, '-o', 'check']);
  const output = run('./check', []);
  assert.equal(output.match(/^ok /gm)?.length, 6, output);
}
pass('8-08 kernels match their C versions under ASan and UBSan with both compilers');
assert.match(run(clang, ['-std=gnu11', '-O2', '-S', 'gray.c', '-o', '-']), /ld3\.16b/);
assert.match(run(gcc, ['-std=gnu11', '-O2', '-fopt-info-vec-missed', '-c', 'gray16.c']),
  /would need a runtime alias check/);
run(clang, ['-std=gnu11', '-O2', ...warnings, 'bench.c', ...kernels, '-o', 'bench']);
pass('8-08 compiler already emits ld3.16b; missing restrict stops GCC -O2');
console.log(`Extracted ${names.size} named blocks to ${work}`);
