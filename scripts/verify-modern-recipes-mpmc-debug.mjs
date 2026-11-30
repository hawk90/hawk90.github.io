// Exact article snippets, queue negative controls, bisect, statistics, and CMSIS codegen.
import assert from 'node:assert/strict';
import {copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
const work = resolve(process.env.RECIPES_REVIEW_WORK ?? '/tmp/recipes-mpmc-debug-review');
const deps = process.env.RECIPES_DEPS_DIR ?? '/private/tmp/recipes-mpmc-debug-20261129';
mkdirSync(work, {recursive: true});
writeFileSync(join(work, 'commands.log'), '');
const dir = 'src/content/blog/embedded/modern-recipes';
for (const file of ['part9-10-mpmc-queue.md', 'part10-01-debug-mindset.md', 'part10-02-jtag-swd.md']) {
  const source = readFileSync(join(dir, file), 'utf8');
  const head = spawnSync('git', ['show', `HEAD:${dir}/${file}`], {encoding: 'utf8'});
  assert.equal(head.status, 0);
  const metadata = text => text.split('---')[1].replace(/^title:.*$/m, '');
  assert.equal(metadata(source), metadata(head.stdout), `${file}: non-title metadata changed`);
  for (const [, body] of source.matchAll(/^```(?:c|cpp)\n([\s\S]*?)^```/gm)) {
    const name = body.match(/^\/\/ ([\w-]+\.(?:cpp|c|h))\b/m)?.[1];
    if (name) writeFileSync(join(work, name), body);
  }
}
copyFileSync(join(deps, 'concurrentqueue-1.0.4/concurrentqueue.h'), join(work, 'concurrentqueue.h'));
function run(cmd, args, {cwd = work, status = 0, match, env = {}} = {}) {
  const r = spawnSync(cmd, args, {cwd, encoding: 'utf8', timeout: 60000, maxBuffer: 4*1024*1024,
    env: {...process.env, ...env}});
  const out = (r.stdout ?? '') + (r.stderr ?? '');
  writeFileSync(join(work, 'commands.log'), `${cmd} ${args.join(' ')}\n${out}\n`, {flag: 'a'});
  if (r.error) throw r.error;
  if (status === 'failure') assert.notEqual(r.status, 0, out);
  else if (status !== 'observe') assert.equal(r.status, status, out);
  if (match) assert.match(out, match);
  return {out, status:r.status, signal:r.signal};
}
function compile(name, san, extra = []) {
  const exe = join(work, `${name}-${san.replaceAll(',', '-')}`);
  run('clang++', ['-std=c++17', '-O1', '-g', '-Wall', '-Wextra', '-Werror', '-pthread',
    `-fsanitize=${san}`, ...extra, `${name}.cpp`, '-o', exe]);
  return exe;
}
writeFileSync(join(work, 'queue-boundaries.cpp'), `#include "mpmc.h"
#include "spsc.h"
#include <thread>
#include <cassert>
#include <cstdio>
#include <initializer_list>
std::atomic<bool> reserved{false}, release_copy{false};
struct payload {
    int value=0;
    payload &operator=(const payload &other) noexcept {
        if(other.value==1) { reserved=true; while(!release_copy.load()) {} }
        value=other.value; return *this;
    }
};
int main() {
    for(size_t base : {size_t{0}, SIZE_MAX-size_t{7}}) {
        mpmc_queue<unsigned,8> q(base); unsigned out=99;
        for(unsigned cycle=0;cycle<4;++cycle) {
            assert(!q.try_dequeue(out));
            for(unsigned i=0;i<8;++i) assert(q.try_enqueue(cycle*8+i));
            assert(!q.try_enqueue(999));
            for(unsigned i=0;i<8;++i) { assert(q.try_dequeue(out)); assert(out==cycle*8+i); }
            assert(!q.try_dequeue(out));
        }
    }
    spsc_queue<unsigned,8> s; unsigned out;
    for(unsigned i=0;i<7;++i) assert(s.try_enqueue(i));
    assert(!s.try_enqueue(8));
    for(unsigned i=0;i<7;++i) { assert(s.try_dequeue(out)); assert(out==i); }
    mpmc_queue<payload,8> q;
    std::thread first([&]{ payload x; x.value=1; assert(q.try_enqueue(x)); });
    while(!reserved.load()) {}
    payload second; second.value=2; assert(q.try_enqueue(second));
    payload result; assert(!q.try_dequeue(result)); // later ticket published, first still reserved
    release_copy=true; first.join();
    assert(q.try_dequeue(result) && result.value==1);
    assert(q.try_dequeue(result) && result.value==2);
    std::puts("empty/full/FIFO/wrap/SPSC capacity/reservation gap passed");
}
`);
writeFileSync(join(work, 'checker-control.cpp'), `#define OMIT_MOODYCAMEL
#define main benchmark_main
#include "qbench.cpp"
#undef main
#include <cassert>
struct corrupt_queue: mutex_queue {
    bool try_enqueue(unsigned long v) { return mutex_queue::try_enqueue(v==2?1:v==3?4:v); }
};
int main() {
    corrupt_queue a,b;
    assert(!run("histogram-negative",a,1,1,4,true));
    assert(run("sum-only-counterexample",b,1,1,4,false));
    std::puts("per-value checker rejects equal-count equal-sum corruption");
}
`);
for (const san of ['address,undefined', 'thread']) {
  const bench = compile('qbench', san, ['-DOMIT_MOODYCAMEL']);
  const result = run(bench, ['20000', 'verify'], {match:/each value once/});
  assert.equal((result.out.match(/each value once/g)??[]).length,4);
  for(const args of [['0'], ['-1'], ['2000001'], ['2junk'], ['10','bad']]) run(bench,args,{status:'failure'});
  run(compile('queue-boundaries', san), [], {match:/reservation gap passed/});
  run(compile('checker-control', san), [], {match:/rejects equal-count equal-sum corruption/});
  console.log(`PASS ${san}: own queues, exactly-once checker control, wrap and paused reservation`);
}
writeFileSync(join(work, 'throwing-type.cpp'), '#include "mpmc.h"\nstruct X { X &operator=(const X &) noexcept(false); }; mpmc_queue<X,8> q;\n');
run('clang++', ['-std=c++17', '-c', 'throwing-type.cpp'], {status:'failure', match:/nothrow copy assignable/});
writeFileSync(join(work, 'bad-capacity.cpp'), '#include "mpmc.h"\nmpmc_queue<int,3> q;\n');
run('clang++', ['-std=c++17', '-c', 'bad-capacity.cpp'], {status:'failure', match:/invalid capacity/});
console.log('PASS compile-time rejection of throwing copy and non-power-of-two capacity');
for(const san of ['address,undefined','thread']) {
  const exe=compile('qbench',san);
  const r=run(exe,['20000','verify'],{status:san==='thread'?'observe':0});
  writeFileSync(join(work,`moodycamel-${san.replaceAll(',','-')}.log`),r.out);
  const rows=(r.out.match(/each value once/g)??[]).length;
  assert.equal(rows,5,r.out);
  if(r.status!==0) assert.match(r.out,/ThreadSanitizer: data race/);
  console.log(`${r.status===0?'PASS':'OBSERVED'} full v1.0.4 integration ${san}: exit=${r.status}, signal=${r.signal}, all five per-value checks completed`);
}

// Exercise short/null input without the out-of-bounds pointer arithmetic in the old example.
writeFileSync(join(work,'process-test.c'), `#include "process.c"
#include <assert.h>
static unsigned parsed,decoded;
bool parse_header(const uint8_t *p,size_t n){++parsed;return n>=8 && p[0]==0x42;}
bool decode_payload(const uint8_t *p,size_t n){++decoded;return n==0 || p[0]==7;}
int main(void){ uint8_t b[9]={0}; assert(!process(NULL,8)); assert(!process(b,7));
 assert(parsed==0 && decoded==0); assert(!process(b,8)); b[0]=0x42;
 assert(process(b,8)); b[8]=7; assert(process(b,9)); assert(decoded==2); }
`);
run('clang',['-std=c11','-O1','-g','-fsanitize=address,undefined','process-test.c','-o','process-test']);
run(join(work,'process-test'),[]);
for(const p of [0.003,0.004,0.005]) {
  const n=Math.ceil(Math.log(0.05)/Math.log1p(-p));
  assert.ok(1-(1-p)**n>=0.95 && 1-(1-p)**(n-1)<0.95);
  assert.equal(n, p===0.003?998:p===0.004?748:598);
}
assert.ok(Math.abs((1-0.003)**100-0.740484)<0.00001);
const rise=(r,c)=>-Math.log(0.3)*r*c*1000;
for(const [r,c,want] of [[30000,1e-7,'3.6'],[50000,1e-7,'6.0'],[30000,1e-6,'36.1'],[50000,1e-6,'60.2']])
  assert.equal(rise(r,c).toFixed(1),want);
console.log('PASS process null/short boundaries, iid probability minima, RC arithmetic');

// Isolated git fixture: no writes/checkouts in the user's repository.
const repo=mkdtempSync(join(work,'bisect-'));
const empty=join(repo,'empty-hooks');mkdirSync(empty);
const gitEnv={GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1'};
const git=args=>run('git',['-c',`core.hooksPath=${empty}`,'-c','commit.gpgsign=false',
  '-c','user.name=Review Fixture','-c','user.email=fixture@example.invalid',...args],{cwd:repo,env:gitEnv});
git(['init','-q']);const commits=[];
for(let i=1;i<=50;++i) {
  writeFileSync(join(repo,'config.h'),`#define REV ${i}\n#define TIMEOUT_MS ${i<37?10:20}\n`);
  git(['add','config.h']);git(['commit','-qm',`revision ${i}`]);commits.push(git(['rev-parse','HEAD']).out.trim());
}
git(['tag','v1.2.0',commits[0]]);
const test=join(work,'bisect-test.sh');
writeFileSync(test,'#!/bin/sh\ntest -f config.h || exit 125\ngrep -Eq "^#define TIMEOUT_MS 10$" config.h\nrc=$?\ncase "$rc" in 0|1) exit "$rc";; *) exit 128;; esac\n');
git(['bisect','start','HEAD','v1.2.0']);
const bisect=git(['bisect','run','sh',test]);assert.ok(bisect.out.includes(commits[36]));
git(['bisect','reset']);
git(['bisect','start','HEAD','v1.2.0']);
const abort=run('git',['bisect','run','sh','-c','exit 128'],{cwd:repo,env:gitEnv,status:'failure'});
assert.match(abort.out,/failed|abort/);git(['bisect','reset']);
const skip=join(work,'bisect-skip.sh');
writeFileSync(skip,`#!/bin/sh\ngrep -q '^#define REV 37$' config.h && exit 125\nsh '${test}'\n`);
git(['bisect','start','HEAD','v1.2.0']);
const skipped=run('git',['bisect','run','sh',skip],{cwd:repo,env:gitEnv,status:'failure'});
assert.match(skipped.out,/could be|only skipped|cannot bisect/);git(['bisect','reset']);
console.log('PASS real 50-commit bisect, infrastructure abort, and ambiguous skipped boundary');

const arm='arm-none-eabi-gcc';
const dev=join(deps,'cmsis-device-f4-2.6.10/Include');
const core=join(deps,'CMSIS_5-5.9.0/CMSIS/Core/Include');
run(arm,['-std=c11','-mcpu=cortex-m4','-mthumb','-O2','-ffreestanding','-DSTM32F407xx',
  '-Wall','-Wextra','-Werror','-I'+dev,'-I'+core,'-c','debug_pins.c','-o','debug_pins.o']);
writeFileSync(join(work,'conditions.c'),'extern void handle(void); void a(unsigned status){if(status&1u)handle();} void b(unsigned status){if((status&1u)!=0)handle();}\n');
for(const opt of ['-O0','-O2']) {
  run(arm,['-mcpu=cortex-m4','-mthumb',opt,'-ffreestanding','-c','conditions.c','-o',`conditions${opt}.o`]);
  const dis=run('arm-none-eabi-objdump',['-d','--no-show-raw-insn',`conditions${opt}.o`]).out;
  const body=(name)=>dis.split(new RegExp(`<${name}>:\\n`))[1].split(/\n[0-9a-f]+ </)[0]
    .split('\n').map(l=>/^\s*[0-9a-f]+:\s+(.+)/.exec(l)?.[1]).filter(Boolean)
    .map(l=>l.replace(/\s+/g,' ').replace(/\b([a-z.]+)\s+[0-9a-f]+ <[^>]+>/g,'$1 TARGET').trim());
  assert.deepEqual(body('a'),body('b'),dis);
}
console.log('PASS STM32F407 code against pinned CMSIS headers and both conditional forms at O0/O2');
console.log(`Evidence: ${work}`);
