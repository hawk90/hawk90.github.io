// Builds the programs printed in Embedded C++ 1-04 and checks the byte counts the post states.
// Needs Arm GNU Toolchain 14.2.Rel1: ARM_TOOLCHAIN_BIN=/path/to/bin node scripts/verify-embedded-cpp-size-examples.mjs
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {delimiter, join} from 'node:path';

const bin = process.env.ARM_TOOLCHAIN_BIN;
if (!bin) {
  console.error('ARM_TOOLCHAIN_BIN is not set: NOT CHECKED');
  process.exit(3);
}
const posts = 'src/content/blog/embedded/embedded-cpp';
const work = mkdtempSync(join(tmpdir(), 'embedded-size-'));
const take = (post, names) => {
  const text = readFileSync(join(posts, post), 'utf8');
  for (const name of names) {
    const block = [...text.matchAll(/^```\w+ title="([^"]+)"\n([\s\S]*?)^```/gm)].find((m) => m[1] === name);
    assert.ok(block, `${post}: no block ${name}`);
    writeFileSync(join(work, name), block[2]);
  }
};
take('part1-04-code-size-analysis.md',
  ['app.cpp', 'crt.cpp', 'build.sh', 'why.py', 'members.py', 'errors.cpp', 'size_gate.sh']);
take('part1-06-startup-code.md', ['startup.cpp']);
take('part1-07-linker-scripts.md', ['memory.ld']);

const run = (command, args, env = {}, status = 0) => {
  const result = spawnSync(command, args, {
    cwd: work, encoding: 'utf8', timeout: 120000,
    env: {...process.env, SPECS: '', APP: 'app', ...env, PATH: bin + delimiter + process.env.PATH},
  });
  if (result.error) throw result.error;
  assert.equal(result.status, status, `${command} ${args.join(' ')}\n${result.stdout}${result.stderr}`);
  return result.stdout;
};
const build = (name, options, env) => {
  const row = run('bash', ['build.sh', name, ...options], env).trim().split('\n').at(-1);
  return row.trim().split(/\s+/).slice(0, 3).map(Number);
};
const [V, T, A] = ['-DCHANGE_VIRTUAL', '-DCHANGE_TEMPLATE', '-DCHANGE_AT'];
const nano = {SPECS: '--specs=nano.specs'};
const errors = {APP: 'errors'};
const expected = [
  ['base', [], {}, [32192, 1744, 412]],
  ['virt', [V], {}, [32208, 1752, 412]],
  ['tmpl', [T], {}, [32256, 1744, 412]],
  ['at', [A], {}, [84024, 1776, 884]],
  ['pr', [V, T, A], {}, [84096, 1784, 884]],
  ['fixed', [V, T, '-DCHANGE_CHECK'], {}, [32272, 1752, 412]],
  ['float', ['-DCHANGE_FLOAT'], {}, [32160, 1744, 412]],
  ['ram', ['-DSAMPLES=512'], {}, [32192, 1744, 1420]],
  ['nano_base', [], nano, [2896, 80, 48]],
  ['nano_at', [A], nano, [3156, 80, 48]],
  ['nano_pr', [V, T, A], nano, [3264, 88, 48]],
  ['nano_float', ['-DCHANGE_FLOAT', '-u', '_printf_float'], nano, [15353, 456, 364]],
  ['ret', [], errors, [256, 0, 16]],
  ['ret_exceptions', ['-fexceptions'], errors, [4848, 328, 332]],
  ['throw', ['-fexceptions', '-DUSE_THROW'], errors, [77532, 1756, 440]],
];
for (const [name, options, env, sizes] of expected) {
  assert.deepEqual(build(name, options, env), sizes, name);
  console.log(`PASS ${name} ${sizes.join(' ')}`);
}
const why = run('python3', ['why.py', 'pr.map', 'd_print_comp_inner']);
assert.match(why, /cp-demangle\.o[\s\S]*wanted by app\.o: std::__throw_out_of_range_fmt/);
assert.match(run('python3', ['why.py', 'fixed.map', '_malloc_r']), /wanted by app\.o: snprintf/);
run('python3', ['why.py', 'fixed.map', 'd_print_comp_inner'], {}, 1);
// -Os puts main in .text.startup.main and std::terminate in .text.unlikely.*: both must be found
assert.match(run('python3', ['why.py', 'pr.map', 'main']), /main is in app\.o/);
assert.match(run('python3', ['why.py', 'pr.map', '_ZSt9terminatev']), /eh_terminate\.o/);
build('lto', ['-flto', V, T, A], {});
run('python3', ['why.py', 'lto.map', 'main'], {}, 1);
assert.match(run('python3', ['why.py', 'lto.map', 'd_print_comp_inner']), /cp-demangle\.o[\s\S]*__throw_out_of_range_fmt/);
assert.match(run('arm-none-eabi-objdump', ['--disassemble=_GLOBAL__sub_I__ZN9__gnu_cxx9__freeresEv', 'pr.elf']), /mov\.w\s+r4, #1088/);   // emergency pool, before main()
assert.match(run('python3', ['members.py', 'pr.map', 'base.map']), /\+30608 {2}libstdc\+\+\.a\(cp-demangle\.o\)/);
const gate = (elf, status) => run('bash', ['size_gate.sh', elf, 'base.elf', '256', '256'], {}, status);
assert.match(gate('pr.elf', 1), /flash 51944 of 256[\s\S]*__cxa_throw/);
assert.match(gate('fixed.elf', 0), /flash 88 of 256/);
assert.match(gate('ram.elf', 1), /flash 0 of 256, ram 1008 of 256/);
gate('missing.elf', 1);
console.log(`PASS: sizes, pull chain and size gate match the post. Files: ${work}`);
