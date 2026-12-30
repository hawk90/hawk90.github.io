// Tests extracted examples and deterministic reclamation lifecycle boundaries.
import assert from 'node:assert/strict';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {spawnSync} from 'node:child_process';

const root = resolve(process.env.RECIPES_REVIEW_WORK ?? '/tmp/recipes-hazard-cas-atomic-review');
mkdirSync(root, {recursive: true});
writeFileSync(join(root, 'commands.log'), '');
const dir = 'src/content/blog/embedded/modern-recipes';
for (const [folder, file] of [['hp', 'part9-04-hazard-pointer.md'],
  ['cas', 'part9-05-cas-patterns.md'], ['atomic', 'part9-06-atomic-cost.md']]) {
  mkdirSync(join(root, folder), {recursive: true});
  const source = readFileSync(join(dir, file), 'utf8');
  const head = spawnSync('git', ['show', `HEAD:${dir}/${file}`], {encoding: 'utf8'});
  assert.equal(head.status, 0);
  assert.equal(source.split('---')[1], head.stdout.split('---')[1], `${file}: metadata changed`);
  for (const [, body] of source.matchAll(/^```cpp\n([\s\S]*?)^```/gm)) {
    const name = body.match(/^\/\/ ([\w-]+\.(?:cpp|h))\b/m)?.[1];
    if (name) writeFileSync(join(root, folder, name), body);
  }
}
console.log('PASS public metadata preserved; C++ examples extracted from all three articles');
function run(folder, command, args, {fail = false, match} = {}) {
  const result = spawnSync(command, args, {cwd: join(root, folder), encoding: 'utf8', timeout: 60000});
  if (result.error) throw result.error;
  const output = (result.stdout ?? '') + (result.stderr ?? '');
  writeFileSync(join(root, 'commands.log'), `${folder}: ${command} ${args.join(' ')}\n${output}\n`, {flag: 'a'});
  if (fail) assert.notEqual(result.status, 0, output);
  else assert.equal(result.status, 0, output);
  if (match) assert.match(output, match);
  return output;
}
const cxx = process.env.RECIPES_CXX ?? 'clang++';
const flags = ['-std=c++17', '-O1', '-g', '-Wall', '-Wextra', '-Werror', '-pthread'];
function compile(folder, name, san = 'address,undefined', extra = []) {
  const exe = `${name}-${san.replaceAll(',', '-')}`;
  run(folder, cxx, [...flags, `-fsanitize=${san}`, ...extra, `${name}.cpp`, '-o', exe]);
  return join(root, folder, exe);
}
for (const san of ['address,undefined', 'thread']) {
  run('hp', compile('hp', 'stack', san), [], {match: /popped sum 159999200000, expected 159999200000/});
  console.log(`PASS hazard-protected 8-thread stack under ${san}`);
  for (const [name, match] of [['sat', /counter 5000000 .*accepted increments 5000000/],
    ['spin', /shared_count 1600000/]]) {
    run('cas', compile('cas', name, san), [], {match});
    console.log(`PASS CAS ${name} under ${san}`);
  }
}

// Keep one node protected across the retiring owner's exit, adopt its list,
// mix two deleter types, then release and reclaim. No timing-dependent sleeps.
writeFileSync(join(root, 'hp', 'lifecycle.cpp'), `#include "hp.h"
#include <thread>
std::atomic<int> deleted_a{0}, deleted_b{0};
struct A { int value = 42; ~A() { ++deleted_a; } };
struct B { long padding[4]{}; ~B() { ++deleted_b; } };
std::atomic<A *> src{new A};
std::atomic<bool> held{false}, release_reader{false}, adopted{false}, rescan{false};
int main() {
    std::thread reader([] {
        A *p = hp_protect(src);
        assert(p && p->value == 42);
        held = true;
        while (!release_reader.load()) {}
        assert(p->value == 42 && deleted_a.load() == 0);
        hp_clear();
    });
    while (!held.load()) {}
    std::thread retiring([] { hp_retire(src.exchange(nullptr)); hp_retire(new B); });
    retiring.join();
    assert(deleted_a.load() == 0 && deleted_b.load() == 1);
    std::thread successor([] {
        hp_clear();
        assert(tl_hp.slot->count == 1);
        adopted = true;
        while (!rescan.load()) {}
        tl_hp.scan();
        assert(tl_hp.slot->count == 0);
    });
    while (!adopted.load()) {}
    assert(deleted_a.load() == 0);
    release_reader = true;
    reader.join();
    rescan = true;
    successor.join();
    assert(deleted_a.load() == 1 && deleted_b.load() == 1);
    for (int i = 0; i < MAX_THREADS * 3; ++i) {
        std::thread t([] { hp_retire(new B); }); t.join();
    }
    hp_cleanup_quiescent();
    assert(deleted_b.load() == 1 + MAX_THREADS * 3);
    for (auto &s : g_hp) assert(s.count == 0 && !s.used.load() && !s.ptr.load());
    std::puts("lifecycle: protected exit, typed deleters, adoption, slot reuse, quiescent cleanup passed");
}
`);
for (const san of ['address,undefined', 'thread']) {
  run('hp', compile('hp', 'lifecycle', san), [], {match: /cleanup passed/});
  console.log(`PASS deterministic hazard-pointer lifecycle under ${san}`);
}
const bench = compile('hp', 'bench');
run('hp', bench, [], {match: /threads=8/});
console.log('PASS hazard/mutex benchmark execution; sanitizer timing is not performance evidence');

const contend = compile('cas', 'contend');
for (const mode of ['faa', 'cas', 'backoff']) {
  run('cas', contend, [mode, '2'], {match: /counter 4000000/});
}
for (const args of [[], ['cas'], ['bad', '2'], ['cas', '0'], ['cas', '17'], ['cas', '2junk']])
  run('cas', contend, args, {fail: true});
console.log('PASS contention increments and invalid mode/thread-count arguments');
run('cas', compile('cas', 'tagged'), [], {match: /sizeof\(tagged_ptr\)/});
console.log('PASS one-shot strong tagged CAS and host lock-free query');

const casArticle = readFileSync(join(dir, 'part9-05-cas-patterns.md'), 'utf8');
const enqueue = [...casArticle.matchAll(/^```cpp\n([\s\S]*?)^```/gm)]
  .map((m) => m[1]).find((body) => body.trimStart().startsWith('bool try_enqueue'));
assert.ok(enqueue);
writeFileSync(join(root, 'cas', 'ticket-boundaries.cpp'), `#include <atomic>
#include <array>
#include <cstdint>
#include <cstddef>
#include <thread>
#include <vector>
#include <cassert>
#include <cstdio>
template<class T> struct Queue {
    static constexpr size_t N = 8;
    struct cell { std::atomic<size_t> seq; T data{}; };
    std::array<cell,N> buf_;
    std::atomic<size_t> enq_pos_;
    explicit Queue(size_t base): enq_pos_(base) {
        assert(base % N == 0);
        for(size_t i=0;i<N;++i) buf_[i].seq.store(base+i);
    }
    ${enqueue}
};
int main() {
    for(size_t base : {size_t{0}, SIZE_MAX-size_t{7}}) {
        Queue<int> q(base);
        for(int i=0;i<8;++i) assert(q.try_enqueue(i));
        assert(!q.try_enqueue(99));
        for(size_t i=0;i<8;++i) {
            assert(q.buf_[i].data == static_cast<int>(i));
            assert(q.buf_[i].seq.load() == base+i+1);
        }
    }
    Queue<int> q(0);
    std::atomic<int> accepted{0};
    std::vector<std::thread> threads;
    for(int t=0;t<4;++t) threads.emplace_back([&,t]{
        for(int i=0;i<10;++i) if(q.try_enqueue(t*10+i)) ++accepted;
    });
    for(auto &t:threads) t.join();
    assert(accepted.load()==8);
    bool seen[40]{};
    for(auto &c:q.buf_) { assert(c.data>=0 && c.data<40 && !seen[c.data]); seen[c.data]=true; }
    std::puts("enqueue normal/full/wrapped tickets and concurrent unique reservations passed");
}
`);
for (const san of ['address,undefined', 'thread'])
  run('cas', compile('cas', 'ticket-boundaries', san), [], {match: /reservations passed/});
console.log('PASS extracted enqueue full/wrap boundaries and concurrent reservations');

let sb = readFileSync(join(root, 'hp', 'sb.cpp'), 'utf8').replace('ROUNDS = 5000000', 'ROUNDS = 100000');
writeFileSync(join(root, 'hp', 'sb-smoke.cpp'), sb);
run('hp', compile('hp', 'sb-smoke', 'address,undefined', ['-DSEQ_CST']), [],
  {match: /100000 rounds, both loads saw 0 in 0\s*$/});
console.log('PASS reduced SC store-buffering litmus; no performance inference');

// Reduced iteration fixture: same code, counts changed for correctness checks only.
let cost = readFileSync(join(root, 'atomic', 'cost.cpp'), 'utf8');
cost = cost.replace('GOOD_ROUNDS = 201', 'GOOD_ROUNDS = 3').replace('0.03 * wall[t]', '1.0 * wall[t]');
assert.match(cost, /GOOD_ROUNDS = 3[\s\S]*1\.0 \* wall/);
writeFileSync(join(root, 'atomic', 'cost-smoke.cpp'), cost);
for (const san of ['address,undefined', 'thread']) {
  run('atomic', compile('atomic', 'cost-smoke', san), [], {match: /(?:^ +[124] .*\n){12}/m});
}
const spin = compile('atomic', 'spin');
for (const mode of ['none', 'hot', 'yield', 'otherline']) run('atomic', spin, [mode], {match: /ns per store/});
for (const args of [[], ['bad'], ['hot', 'extra']]) run('atomic', spin, args, {fail: true});
console.log('PASS counter cost program under sanitizers and spinner modes/argument failures');

// Cross-check the actual C++ examples using the host AArch64 C++ headers.
if (process.arch === 'arm64' && process.platform === 'darwin') {
  for (const [arch, expected] of [['armv8-a', /ldxr[\s\S]*stxr/], ['armv8.1-a', /\bcas\b/]]) {
    run('cas', cxx, ['-std=c++17', '-O2', '-mcpu=generic', `-march=${arch}`, '-mno-outline-atomics', '-S', 'ws.cpp', '-o', `${arch}.s`]);
    assert.match(readFileSync(join(root, 'cas', `${arch}.s`), 'utf8'), expected);
  }
  for (const [arch, expected] of [['armv8-a', /ldar/], ['armv8.3-a+rcpc', /ldapr/]]) {
    run('atomic', cxx, ['-std=c++17', '-O2', '-mcpu=generic', `-march=${arch}`, '-mno-outline-atomics', '-S', 'orders.cpp', '-o', `${arch}.s`]);
    assert.match(readFileSync(join(root, 'atomic', `${arch}.s`), 'utf8'), expected);
  }
  console.log('PASS actual C++ AArch64 LL/SC, LSE CAS, acquire LDAR/LDAPR assembly');
} else console.log('SKIP C++ AArch64 target codegen: script expects a Darwin arm64 toolchain');
console.log('SKIP Linux guest performance remeasurement, ISR/board timing, formal progress/WCET proofs');
console.log(`Evidence: ${root}`);
