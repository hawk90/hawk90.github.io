// Follow-up checks for the earlier batch: negative controls, emulated IRQs, actual RTOS headers.
import assert from 'node:assert/strict';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
const work = resolve(process.env.RECIPES_REVIEW_WORK ?? '/tmp/recipes-boardless-gaps-review');
mkdirSync(work, {recursive: true});
writeFileSync(join(work, 'commands.log'), '');
const dir = 'src/content/blog/embedded/modern-recipes';
for (const [folder, file] of [['hp', 'part9-04-hazard-pointer.md'], ['cas', 'part9-05-cas-patterns.md'],
  ['ring', 'part9-01-lock-free-ring.md'], ['wait', 'part9-02-wait-free.md']]) {
  mkdirSync(join(work, folder), {recursive: true});
  for (const [, body] of readFileSync(join(dir, file), 'utf8').matchAll(/^```(?:c|cpp)\n([\s\S]*?)^```/gm)) {
    const name = body.match(/^\/\/ ([\w-]+\.(?:c|cpp|h))\b/m)?.[1];
    if (name) writeFileSync(join(work, folder, name), body);
  }
}
function run(folder, cmd, args, {status = 0, match, env = {}} = {}) {
  const r = spawnSync(cmd, args, {cwd: join(work, folder), encoding: 'utf8', timeout: 60000,
    env: {...process.env, ...env}});
  const out = (r.stdout ?? '') + (r.stderr ?? '');
  writeFileSync(join(work, 'commands.log'), `${folder}: ${cmd} ${args.join(' ')}\n${out}\n`, {flag: 'a'});
  if (r.error) throw r.error;
  if (status === 'failure') assert.notEqual(r.status, 0, out); else assert.equal(r.status, status, out);
  if (match) assert.match(out, match);
  return out;
}
run('hp', 'clang++', ['-std=c++17', '-O1', '-g', '-pthread', '-fsanitize=address',
  '-DNO_HAZARD_POINTER', 'stack.cpp', '-o', 'nohp']);
run('hp', join(work, 'hp/nohp'), [], {status: 'failure', match: /AddressSanitizer: heap-use-after-free/});
console.log('PASS negative control: unprotected Treiber pop produces ASan use-after-free');
run('cas', 'clang++', ['-std=c++17', '-O1', '-g', '-pthread', '-fsanitize=thread', 'relaxed_push.cpp', '-o', 'relaxed']);
run('cas', join(work, 'cas/relaxed'), [], {status: 'failure', match: /ThreadSanitizer: data race/});
run('cas', 'clang++', ['-std=c++17', '-O1', '-g', '-pthread', '-fsanitize=thread',
  '-DPUSH_ORDER=std::memory_order_release', 'relaxed_push.cpp', '-o', 'release']);
const positive = run('cas', join(work, 'cas/release'), [], {match: /done \(/});
assert.doesNotMatch(positive, /WARNING: ThreadSanitizer/);
console.log('PASS negative/positive publication controls: relaxed races, release is clean');
run('wait', 'clang', ['-std=c11', '-O1', '-g', '-pthread', '-fsanitize=thread', 'seqlock.c', '-o', 'seqlock']);
run('wait', join(work, 'wait/seqlock'), [], {match: /torn 0,/});
console.log('PASS seqlock TSan execution; this does not prove acquire-fence ordering');
const volatileTest = readFileSync(join(work, 'ring/test.c'), 'utf8').replace('"spsc.h"', '"vol.h"');
writeFileSync(join(work, 'ring/volatile-test.c'), volatileTest);
run('ring', 'clang', ['-std=c11', '-O1', '-g', '-pthread', '-fsanitize=thread', 'volatile-test.c', '-o', 'volatile-test']);
run('ring', join(work, 'ring/volatile-test'), [], {status: 'failure', match: /ThreadSanitizer: data race/,
  env: {TSAN_OPTIONS: 'halt_on_error=1'}});
run('ring', 'clang', ['-std=c11', '-c', 'atomic_on_volatile.c'], {status: 'failure', match: /pointer to _Atomic/});
run('ring', 'arm-none-eabi-gcc', ['-std=c11', '-Wall', '-Wextra', '-O2', '-ffreestanding',
  '-mcpu=cortex-m7', '-mthumb', '-c', 'atomic_on_volatile.c', '-o', 'atomic_on_volatile.o']);
console.log('PASS volatile data-race and non-atomic API diagnostic/compiler-extension controls');

const harness = readFileSync(join(dir, 'part6-12-rtos-debugging.md'), 'utf8');
const blocks = [...harness.matchAll(/^```(?:c|text)\n([\s\S]*?)^```/gm)].map(m => m[1]);
const io = blocks.find(b => b.startsWith('/* mps2-an385 CMSDK UART0'));
const linker = blocks.find(b => b.startsWith('MEMORY { FLASH'));
const config = blocks.find(b => b.startsWith('#ifndef FREERTOS_CONFIG_H'));
const libc = blocks.find(b => b.startsWith('/* libc/stdio.h */'));
assert.ok(io && linker && config && libc);
for (const folder of ['ring', 'wait']) {
  writeFileSync(join(work, folder, 'io.c'), io);
  writeFileSync(join(work, folder, 'link.ld'), linker);
}
for (const [folder, source, expected] of [['ring', 'isr', /received 200000, out of order 0,/],
  ['wait', 'count', /handled \d+ in \d+ batches/]]) {
  run(folder, 'arm-none-eabi-gcc', ['-std=c11', '-mcpu=cortex-m3', '-mthumb', '-O2',
    '-ffreestanding', '-nostdlib', '-fno-builtin', '-I.', '-T', 'link.ld',
    `${source}.c`, 'io.c', '-lgcc', '-o', `${source}.elf`]);
  const out = run(folder, 'qemu-system-arm', ['-M', 'mps2-an385', '-nographic', '-semihosting',
    '-icount', 'shift=5', '-kernel', `${source}.elf`], {match: expected});
  assert.doesNotMatch(out, /ASSERT|unexpected exception/);
  console.log(`PASS Cortex-M3 emulated IRQ ${source}: ${out.trim()}`);
}
const kernel = process.env.FREERTOS_KERNEL_DIR ?? '/Users/hawk/Workspaces/code-review-sources/freertos-kernel';
writeFileSync(join(work, 'ring', 'FreeRTOSConfig.h'), config);
mkdirSync(join(work, 'ring', 'libc'), {recursive: true});
for (const [name, body] of [['stdio.h', libc.split('/* libc/stdio.h */')[1].split('/* libc/string.h */')[0]],
  ['string.h', libc.split('/* libc/string.h */')[1]], ['stdlib.h', '#pragma once\n']])
  writeFileSync(join(work, 'ring', 'libc', name), body);
run('ring', 'arm-none-eabi-gcc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-ffreestanding',
  '-mcpu=cortex-m3', '-mthumb', '-I.', '-Ilibc', '-I'+join(kernel,'include'),
  '-I'+join(kernel,'portable/GCC/ARM_CM3'), '-c', 'notify.c', '-o', 'notify.o']);
console.log('PASS ISR/task notification example compiles against actual local FreeRTOS headers');
console.log(readFileSync(join(kernel, 'include/task.h'), 'utf8').match(/^#define tskKERNEL_VERSION_NUMBER[^\n]+/m)?.[0]);
console.log(`Evidence: ${work}`);
