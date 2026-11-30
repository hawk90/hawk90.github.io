// Extract article code; exercise ownership/wrap boundaries and target atomic codegen.
import assert from 'node:assert/strict';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {spawnSync} from 'node:child_process';

const work = resolve(process.env.RECIPES_REVIEW_WORK ?? '/tmp/recipes-ring-wait-rcu-review');
mkdirSync(work, {recursive: true});
const dir = 'src/content/blog/embedded/modern-recipes';
const articles = ['part9-01-lock-free-ring.md', 'part9-02-wait-free.md', 'part9-03-rcu-basics.md'];
const snippets = new Map();
for (const file of articles) {
  const source = readFileSync(join(dir, file), 'utf8');
  const original = spawnSync('git', ['show', `HEAD:${dir}/${file}`], {encoding: 'utf8'});
  assert.equal(original.status, 0);
  assert.equal(source.split('---')[1], original.stdout.split('---')[1], `${file}: metadata changed`);
  for (const [, body] of source.matchAll(/^```c\n([\s\S]*?)^```/gm)) {
    const name = body.match(/^\/\/ ([\w-]+\.[ch])\b/)?.[1];
    if (!name) continue;
    assert.ok(!snippets.has(name), `duplicate ${name}`);
    snippets.set(name, body);
    writeFileSync(join(work, name), body);
  }
}
console.log('PASS public metadata unchanged; named snippets extracted');
function run(cmd, args) {
  const result = spawnSync(cmd, args, {cwd: work, encoding: 'utf8', timeout: 60000});
  if (result.error) throw result.error;
  const output = (result.stdout ?? '') + (result.stderr ?? '');
  writeFileSync(join(work, 'commands.log'), `${cmd} ${args.join(' ')}\n${output}\n`, {flag: 'a'});
  assert.equal(result.status, 0, output);
  return output;
}
const clang = process.env.RECIPES_CLANG ?? 'clang';
const hostFlags = ['-std=c11', '-O1', '-g', '-Wall', '-Wextra', '-Werror', '-pthread',
  '-fsanitize=address,undefined', '-fno-sanitize-recover=all'];
function host(name, expect) {
  run(clang, [...hostFlags, `${name}.c`, '-o', name]);
  const output = run(join(work, name), []);
  assert.match(output, expect);
  console.log(`PASS ${name}: ${output.trim()}`);
}
host('test', /10000000 bytes, 0 out of order/);
host('flag', /1000000 samples, 0 bad/);
host('seqlock', /torn 0,/);
host('tbuf', /torn 0, went backwards 0,/);

writeFileSync(join(work, 'ring-boundaries.c'), `#include "spsc.h"
#include "pushn.h"
#include <assert.h>
#include <stdio.h>
int main(void) {
    ring_t r = {0};
    uint8_t b, payload[100];
    for (unsigned i = 0; i < sizeof payload; ++i) payload[i] = (uint8_t)i;
    assert(!ring_pop(&r, &b));
    assert(ring_push_n(&r, NULL, 0) == 0);
    for (unsigned round = 0; round < 200; ++round) {
        assert(ring_push_n(&r, payload, sizeof payload) == RING_SIZE - 1);
        assert(!ring_push(&r, 255));
        assert(ring_push_n(&r, NULL, 1) == 0);
        for (unsigned i = 0; i < RING_SIZE - 1; ++i) {
            assert(ring_pop(&r, &b)); assert(b == payload[i]);
        }
        assert(!ring_pop(&r, &b));
    }
    assert(ring_push_n(&r, payload, 23) == 23);
    for (unsigned i = 0; i < 23; ++i) { assert(ring_pop(&r, &b)); assert(b == i); }
    puts("ring empty/full/partial/wrap/null-zero boundaries passed");
}
`);
host('ring-boundaries', /boundaries passed/);

writeFileSync(join(work, 'ring-target.c'), `#include "spsc.h"
bool push(ring_t *r, uint8_t b) { return ring_push(r,b); }
bool pop(ring_t *r, uint8_t *b) { return ring_pop(r,b); }
`);
const armcc = process.env.ARM_CC ?? 'arm-none-eabi-gcc';
for (const cpu of ['cortex-m0plus', 'cortex-m3']) {
  run(armcc, ['-std=c11', '-O2', '-ffreestanding', '-mthumb', `-mcpu=${cpu}`,
    '-c', 'ring-target.c', '-o', `ring-${cpu}.o`]);
  assert.equal(run('arm-none-eabi-nm', ['-u', `ring-${cpu}.o`]).trim(), '');
}
console.log('PASS Cortex-M0+/M3 ring load/store objects have no undefined helpers');
for (const arch of ['armv8-a', 'armv8.1-a']) {
  run(clang, ['-target', 'aarch64-none-elf', `-march=${arch}`, '-mno-outline-atomics',
    '-std=c11', '-O2', '-ffreestanding', '-S', 'inc.c', '-o', `inc-${arch}.s`]);
  const asm = readFileSync(join(work, `inc-${arch}.s`), 'utf8');
  assert.match(asm, arch === 'armv8-a' ? /ldxr[\s\S]*stxr/ : /ldadd/);
}
console.log('PASS AArch64 v8 LL/SC versus v8.1 LSE code generation');
for (const [name, expected] of [['test', /0 out of order/], ['flag', /0 bad/],
  ['tbuf', /torn 0, went backwards 0/]]) {
  run(clang, ['-std=c11', '-O1', '-g', '-Wall', '-Wextra', '-Werror', '-pthread',
    '-fsanitize=thread', `${name}.c`, '-o', `${name}-tsan`]);
  const output = run(join(work, `${name}-tsan`), []);
  assert.match(output, expected);
  assert.doesNotMatch(output, /ThreadSanitizer:|WARNING:/);
  console.log(`PASS TSan ${name}: ${output.trim()}`);
}
console.log('SKIP RCU runtime in this host-only command; use verify-modern-recipes-lock-aba-sharing.mjs --prepare-only for separate Linux guest checks');
console.log('SKIP seqlock TSan (acquire fence modeling), board/ISR/DMA timing; sanitizer runs do not prove progress bounds');
console.log(`Evidence: ${work}`);
