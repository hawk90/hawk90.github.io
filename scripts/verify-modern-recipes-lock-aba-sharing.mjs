// Extract published examples, check host correctness, and prepare reusable guest inputs.
import assert from 'node:assert/strict';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
const work = resolve(process.env.RECIPES_REVIEW_WORK ?? '/tmp/recipes-lock-aba-sharing-review');
mkdirSync(work, {recursive: true});
const dir = 'src/content/blog/embedded/modern-recipes';
for (const file of ['part9-07-spinlock-vs-mutex.md', 'part9-08-aba-problem.md', 'part9-09-false-sharing.md']) {
  const source = readFileSync(join(dir, file), 'utf8');
  const head = spawnSync('git', ['show', `HEAD:${dir}/${file}`], {encoding: 'utf8'});
  assert.equal(head.status, 0);
  assert.equal(source.split('---')[1], head.stdout.split('---')[1]);
  for (const [, body] of source.matchAll(/^```cpp\n([\s\S]*?)^```/gm)) {
    const name = body.match(/^\/\/ ([\w-]+\.(?:cpp|h))\b/m)?.[1];
    if (name) writeFileSync(join(work, name), body);
  }
}
console.log('PASS public metadata preserved; exact named snippets extracted');
for (const [folder, file] of [['rcu', 'part9-03-rcu-basics.md'], ['atomic', 'part9-06-atomic-cost.md']]) {
  mkdirSync(join(work, folder), {recursive: true});
  const source = readFileSync(join(dir, file), 'utf8');
  for (const [, body] of source.matchAll(/^```(?:c|cpp)\n([\s\S]*?)^```/gm)) {
    const name = body.match(/^\/\/ ([\w-]+\.(?:c|cpp))\b/m)?.[1];
    if (name) writeFileSync(join(work, folder, name), body);
  }
}
writeFileSync(join(work, 'rcu', 'Makefile'), 'obj-m += rcu_bench.o rcu_list.o\nall:\n\t$(MAKE) -C /lib/modules/$(shell uname -r)/build M=$(CURDIR) modules\n');
writeFileSync(join(work, 'run-previous-guest.sh'), `#!/bin/sh
set -eu
cd /root/review/rcu
make -s
insmod rcu_bench.ko
rmmod rcu_bench
insmod rcu_list.ko
rmmod rcu_list
dmesg | grep -E 'rcu_bench:|rcu_list:'
gcc -std=gnu11 -O1 -g -pthread -fsanitize=address,undefined urcu_cfg.c -o urcu_cfg -lurcu
timeout 40 ./urcu_cfg
gcc -std=gnu11 -O2 -pthread readscale.c -o readscale -lurcu
./readscale rcu 2
./readscale rwlock 2
cd /root/review/atomic
sed -e 's/N = 200000000/N = 2000000/' -e 's/M = 20000000/M = 1000000/' cost.cpp > cost-smoke.cpp
for arch in llsc lse; do
  if [ "$arch" = llsc ]; then flags='-march=armv8-a -mno-outline-atomics'; else flags='-march=armv8.1-a'; fi
  g++ -std=c++17 -O2 -pthread $flags cost-smoke.cpp -o cost-$arch
  ./cost-$arch
  g++ -std=c++17 -O2 $flags -c orders.cpp -o orders-$arch.o
  objdump -d -C orders-$arch.o
done
echo PASS_GUEST_PREVIOUS_RCU_ATOMIC
`);
writeFileSync(join(work, 'lock-boundaries.cpp'), `#include "locks.h"
#include <cassert>
#include <climits>
#include <cstdio>
int main() {
    ticket_lock t;
    t.next.store(UINT_MAX-1); t.now.store(UINT_MAX-1);
    for(int i=0;i<4;++i) { t.lock(); t.unlock(); }
    assert(t.now.load()==2 && t.next.load()==2);
    mcs_lock m; mcs_node n;
    for(int i=0;i<1000;++i) { m.lock(&n); m.unlock(&n); assert(m.tail.load()==nullptr); }
    std::puts("ticket wrap and MCS node reuse passed");
}
`);
writeFileSync(join(work, 'run-guest.sh'), `#!/bin/sh
set -eu
cd /root/review
uname -a
g++ --version | head -1
getconf GNU_LIBC_VERSION
getconf LEVEL1_DCACHE_LINESIZE
for f in lockbench aba_steps aba_stress tagwrap fs probe lock-boundaries; do
  g++ -std=c++17 -O2 -Wall -Wextra -Werror -pthread -DABA_OPS=200000 -DFS_OPS=200000 "$f.cpp" -o "$f" -latomic
done
./aba_steps
./aba_stress tagged
./tagwrap
./lock-boundaries
for k in tas ticket mcs mutex; do timeout 20 ./lockbench "$k" 4 10 10000; done
for n in 1 4 8; do ./fs "$n"; done
./probe
echo PASS_GUEST_LOCK_ABA_SHARING
`);
if (process.argv.includes('--prepare-only')) { console.log(`Prepared guest inputs: ${work}`); process.exit(0); }
const cxx = process.env.RECIPES_CXX ?? 'clang++';
writeFileSync(join(work, 'commands.log'), '');
function run(command, args, {fail = false, match} = {}) {
  const r = spawnSync(command, args, {cwd: work, encoding: 'utf8', timeout: 60000});
  if (r.error) throw r.error;
  const out = (r.stdout ?? '') + (r.stderr ?? '');
  writeFileSync(join(work, 'commands.log'), `${command} ${args.join(' ')}\n${out}\n`, {flag: 'a'});
  if (fail) assert.notEqual(r.status, 0, out); else assert.equal(r.status, 0, out);
  if (match) assert.match(out, match);
  return out;
}
function compile(name, san, extra = []) {
  const exe = join(work, `${name}-${san.replaceAll(',', '-')}`);
  run(cxx, ['-std=c++17', '-O1', '-g', '-Wall', '-Wextra', '-Werror', '-pthread',
    `-fsanitize=${san}`, ...extra, `${name}.cpp`, '-o', exe]);
  return exe;
}
for (const san of ['address,undefined', 'thread']) {
  const bench = compile('lockbench', san);
  for (const kind of ['tas', 'ticket', 'mcs', 'mutex'])
    run(bench, [kind, '4', '10', '10000'], {match: /\sok\s*$/});
  for (const args of [[], ['bad', '4', '0', '1'], ['mcs', '0', '0', '1'],
    ['ticket', '4', '-1', '1'], ['mutex', '4', '0', '1x']]) run(bench, args, {fail: true});
  run(compile('lock-boundaries', san), [], {match: /reuse passed/});
  run(compile('aba_steps', san), [], {match: /tagged CAS:\s+failed/});
  const stress = compile('aba_stress', san, ['-DABA_OPS=200000']);
  run(stress, ['tagged'], {match: /nodes reachable 64 of 64\s*$/});
  run(stress, ['bad'], {fail: true});
  run(compile('tagwrap', san), [], {match: /SUCCEEDED \(tag wrapped\)/});
  const fs = compile('fs', san, ['-DFS_OPS=20000']);
  for (const n of ['1', '4', '8']) run(fs, [n], {match: /128 B apart/});
  for (const args of [[], ['0'], ['17'], ['2bad']]) run(fs, args, {fail: true});
  console.log(`PASS ${san}: four locks, invalid inputs, ticket wrap, MCS reuse, deterministic ABA, tagged stress, tag wrap, sharing layouts/totals`);
}
run(compile('probe', 'address,undefined'), [], {match: /address % 128 = 0/});
console.log('PASS host alignment/interference/TLS probe; sanitizer timings excluded from performance claims');
console.log(`Evidence and guest inputs: ${work}`);
