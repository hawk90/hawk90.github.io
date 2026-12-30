#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';

const root = process.cwd();
const series = 'src/content/blog/tools/emulation/driver-cosim';
const outDir = 'reports/adsense-audit/fixes';
const chapterPaths = [
  'chapter01-why-cosim.md', 'chapter02-dpi-c-basics.md',
  'chapter03-verilator.md', 'chapter04-cocotb.md',
  'chapter05-systemc-tlm.md', 'chapter06-bfm.md',
  'chapter07-uvm-c-model.md', 'chapter08-end-to-end.md',
].map((name) => `${series}/${name}`);
const simulatorLimits = [
  'NOT RUN: RTL simulation, Linux integration, and board execution',
  'NOT RUN: simulators other than Verilator',
  'NOT RUN: Verilator compile/run and FST generation',
  'NOT RUN: cocotb tests (set COCOTB_BIN to a virtual environment to run them)',
  'NOT RUN: SystemC kernel and TLM scheduler execution',
  'NOT RUN: SystemVerilog compile and AXI skew-channel simulation',
  'NOT RUN: simulator DPI open-array ABI and UVM scoreboard execution',
  'NOT RUN: Linux build of the kit, GitHub Actions workflow, and the slow test',
];

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', ...options });
  if (result.error) throw result.error;
  return { status: result.status, output: `${result.stdout ?? ''}${result.stderr ?? ''}` };
}

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

function read(pathname) {
  return fs.readFileSync(path.join(root, pathname), 'utf8');
}

function block(markdown, title) {
  const escaped = title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = markdown.match(new RegExp('```[^\\n]*title="' + escaped + '"[^\\n]*\\n([\\s\\S]*?)\\n```'));
  expect(match, `code block title not found: ${title}`);
  return `${match[1]}\n`;
}

function sha(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

function headText(pathname) {
  const result = run('git', ['show', `HEAD:${pathname}`], { cwd: root });
  expect(result.status === 0, `cannot read HEAD:${pathname}`);
  return result.output;
}

function frontmatter(markdown) {
  return markdown.match(/^---\n[\s\S]*?\n---\n/)?.[0] ?? '';
}

function stableFrontmatter(markdown) {
  const fields = ['slug', 'date', 'series', 'seriesOrder', 'draft'];
  const fm = frontmatter(markdown);
  return fields.map((field) => {
    const match = fm.match(new RegExp(`^${field}:.*$`, 'm'));
    return `${field}:${match?.[0] ?? '<missing>'}`;
  }).join('\n');
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'driver-cosim-'));
const logs = [];
const validations = new Map();
function record(chapter, line) {
  logs.push(`[${chapter}] ${line}`);
  validations.set(chapter, [...(validations.get(chapter) ?? []), line]);
}

try {
  const cc = run('clang', ['--version']);
  expect(cc.status === 0, 'clang is required for native fixtures');
  const py = run('python3', ['--version']);
  expect(py.status === 0, 'python3 is required for the C callback fixture');

  const docs = chapterPaths.map(read);
  for (let i = 0; i < chapterPaths.length; i++) {
    const current = docs[i];
    const baseline = headText(chapterPaths[i]);
    expect(stableFrontmatter(current) === stableFrontmatter(baseline), `stable frontmatter changed: ${chapterPaths[i]}`);
    record(String(i + 1).padStart(2, '0'), 'slug/date/series/seriesOrder/draft match HEAD');
  }

  for (const [chapter, needles] of [
    ['01', ['버그 네 개를 돌려 봅니다', '소켓으로 다른 프로그램과 잇기도 합니다', 'FPGA와 실제 칩은 문서로만 비교했습니다']],
    ['02', ['`words[0]`이 맨 아래 32비트입니다', 'len < 0 || len > 32', '시뮬레이션 시각은 바꾸지 않습니다', "Unsupported: Timing controls inside DPI-exported tasks"]],
    ['03', ['top->eventsPending()', 'top->nextTimeSlot()', '## Waveform — VCD vs FST', '+verilator+rand+reset+2']],
    ['04', ['Clock(dut.clk, 10, unit="ns")', 'cocotb_tools.runner', 'except BaseException:', 'with_timeout(bus.read(addr), 10, "us")', 'bus_type=[LibraryBus, FastBus], wait_config=[False, True]']],
    ['05', ['delay += sc_core::sc_time(10, sc_core::SC_NS)', '같은 시간을 두 번 셌습니다', 'value |= CFG_BUSY', 'AT 방식과 virtual platform에서의 리눅스 부팅은 실행하지 않았습니다']],
    ['06', ['dut.bready  = aw_done && w_done', 'BVALID dropped before BREADY', 'BVALID before both AW and W', 'AWVALID or AWADDR changed before AWREADY', '&& !(awvalid && wvalid && !ready && !bvalid)', 'assign addr    = write ? awaddr : araddr']],
    ['07', ['svOpenArrayHandle', 'svGetArrayPtr', 'svSize(a, 1) != svSize(b, 1)', 'n < 1 || n > 512', 'golden vector', 'compared != asked', 'if (j.y != want[i])']],
    ['08', ['if (!ready || bus_busy || irq_off || in_isr) return;', 'spin_lock_irqsave(&d->lock, flags);', 'cosim: irq still high after 100 handler calls at cycle 206']],
  ]) {
    const source = docs[Number(chapter) - 1];
    for (const needle of needles) expect(source.includes(needle), `chapter ${chapter} missing contract: ${needle}`);
    record(chapter, `static contract checks passed (${needles.length} assertions)`);
  }

  const dpi = docs[1];
  fs.writeFileSync(path.join(tmp, 'unpack-words.c'), block(dpi, 'unpack-words.c'));
  fs.writeFileSync(path.join(tmp, 'unpack-check.c'), `#include <assert.h>
#include <stdint.h>
#include <stdio.h>
int unpack_words(const uint32_t words[8], int len, uint8_t out[32]);
int main(void) {
    uint32_t words[8] = {0x78563412U, 0xEFCDAB90U}; uint8_t out[32] = {0};
    assert(unpack_words(words, 8, out));
    assert(out[0] == 0x12 && out[3] == 0x78 && out[4] == 0x90 && out[7] == 0xEF);
    assert(!unpack_words(words, 33, out) && !unpack_words(words, -1, out));
    assert(!unpack_words(0, 4, out) && !unpack_words(words, 4, 0));
    puts("packed word byte-order and bounds checks passed");
}
`);
  let result = run('clang', ['-std=c11', '-Wall', '-Wextra', '-Werror', 'unpack-words.c', 'unpack-check.c', '-o', 'dpi-check'], { cwd: tmp });
  expect(result.status === 0, `DPI byte helper compile failed:\n${result.output}`);
  result = run(path.join(tmp, 'dpi-check'), [], { cwd: tmp });
  expect(result.status === 0, `DPI byte helper check failed:\n${result.output}`);
  record('02', result.output.trim());
  if (spawnSync('verilator', ['--version']).status === 0) {
    const dir = path.join(tmp, 'dpi');
    fs.mkdirSync(dir);
    for (const name of ['adder.sv', 'tb.sv', 'drv.c']) fs.writeFileSync(path.join(dir, name), block(dpi, name));
    const noContext = block(dpi, 'tb.sv').replace('context function void drv_start', 'function void drv_start');
    expect(noContext !== block(dpi, 'tb.sv'), 'chapter 02 drv_start has no context to remove');
    fs.writeFileSync(path.join(dir, 'nc.sv'), noContext);
    for (const [name, top, flags, text] of [
      ['good', 'tb.sv', [], '[12] C: started, expect 36\n[95] C: finished, match\n[95] result 36'],
      ['hang', 'tb.sv', ['-DWAIT_IN_C'], '[12] C: started, expect 36\n[12] C: still not done after 100000000 polls\n[12] result -1'],
      ['nc', 'nc.sv', [], "%Error: unknown:0: Testbench C called 'dev_start' but scope wasn't set"],
    ]) {
      result = run('verilator', ['--binary', '--timing', '--top-module', 'tb', '--Mdir', name, ...flags, top, 'adder.sv', 'drv.c'], { cwd: dir, timeout: 300000 });
      expect(result.status === 0, `chapter 02 build ${name} failed:\n${result.output}`);
      result = run(path.join(dir, name, 'Vtb'), [], { cwd: dir });
      expect(result.output.startsWith(text), `chapter 02 ${name}:\n${result.output}`);
      expect(dpi.includes(text), `chapter 02 does not print: ${text}`);
    }
    record('02', 'Verilator: split driver, waiting driver and missing context end as printed');
  }

  // Chapter 3: build the timer kit and check that each variant ends as printed.
  const vl = docs[2];
  const timer = path.join(tmp, 'timer');
  fs.mkdirSync(timer);
  for (const name of ['timer.sv', 'timer_drv.c', 'timer_drv.h', 'main.cpp', 'build.sh', 'irq_watch.sv', 'tdelay.sv', 'tmain.cpp', 'counter.sv', 'bench.cpp']) {
    fs.writeFileSync(path.join(timer, name), block(vl, name));
  }
  result = run('clang', ['-std=c11', '-Wall', '-Wextra', '-Werror', '-fsyntax-only', 'timer_drv.c'], { cwd: timer });
  expect(result.status === 0, `chapter 03 driver does not compile:\n${result.output}`);
  if (spawnSync('verilator', ['--version']).status === 0) {
    const sed = vl.match(/^sed '.*' timer\.sv > noreset\.sv$/m)?.[0];
    expect(sed && run('sh', ['-c', sed], { cwd: timer }).status === 0, 'chapter 03 sed command failed');
    expect(!fs.readFileSync(path.join(timer, 'noreset.sv'), 'utf8').includes('count <= 0; done <= 0;'), 'chapter 03 noreset.sv still resets done');
    const watched = 'irq seen at t=85\npolls=5 irq=1';
    const failed = 'irq seen at t=5\n[15] %Error: irq_watch.sv:12: Assertion failed in TOP.timer.watch.reset_clears_irq: irq is high after reset';
    const ones = '+verilator+rand+reset+1';
    for (const [dir, args, runs] of [
      ['good', ['timer.sv'], [[['+wave'], 'polls=5 irq=1']]],
      ['noeval', ['timer.sv', '-CFLAGS', '-DBUG_NO_EVAL'], [[[], 'polls=0 irq=0']]],
      ['watch', ['timer.sv', 'irq_watch.sv'], [[[], watched], [[ones], `irq seen at t=5\n${watched}`]]],
      ['noreset', ['noreset.sv', 'irq_watch.sv'], [[[], watched], [[ones], failed]]],
    ]) {
      result = run('sh', ['build.sh', dir, ...args], { cwd: timer, timeout: 300000 });
      expect(result.status === 0, `chapter 03 build ${dir} failed:\n${result.output}`);
      for (const [flags, text] of runs) {
        result = run(path.join(timer, dir, 'Vtimer'), flags, { cwd: timer });
        expect((result.status === 0) === (text !== failed && dir !== 'noeval') && result.output.trim().startsWith(text), `chapter 03 ${dir} ${flags}:\n${result.output}`);
        expect(vl.includes(text), `chapter 03 does not print: ${text}`);
      }
    }
    expect(fs.readFileSync(path.join(timer, 'wave.vcd'), 'utf8').includes('#25\nb101 #\nb101 $\n1%\nb101 *\n'), 'chapter 03 wave.vcd differs from the printed lines');
    result = run('verilator', ['--cc', '--exe', '--build', 'tdelay.sv', 'tmain.cpp'], { cwd: timer });
    expect(result.status !== 0 && result.output.includes('NEEDTIMINGOPT'), 'chapter 03 delays must need --timing');
    result = run('verilator', ['--cc', '--exe', '--build', '--timing', 'tdelay.sv', 'tmain.cpp'], { cwd: timer, timeout: 300000 });
    expect(result.status === 0, `chapter 03 --timing build failed:\n${result.output}`);
    result = run(path.join(timer, 'obj_dir/Vtdelay'), [], { cwd: timer });
    expect(result.output.includes('evals=21'), `chapter 03 tdelay:\n${result.output}`);
    simulatorLimits[2] = 'NOT RUN: the speed table and the FST build';
    record('03', 'Verilator build: the timer, its two bugs, the DPI watcher and the --timing loop end as printed');
  } else {
    record('03', 'NOT RUN: Verilator is not installed; only the driver was compiled');
  }

  // Chapter 4 runs chapter 6's driver on chapter 5's block. The host part checks
  // that shim.c carries values and errors between C and Python.
  const cocotb = docs[3];
  const coco = path.join(tmp, 'cocotb');
  fs.mkdirSync(coco);
  for (const [source, names] of [
    [cocotb, ['test_accel.py', 'test_driver.py', 'test_pytest.py', 'shim.c', 'Makefile']],
    [docs[4], ['accel.sv']],
    [docs[5], ['port3.sv', 'accel_driver.c', 'accel_driver.h']],
  ]) for (const name of names) fs.writeFileSync(path.join(coco, name), block(source, name));
  result = run('clang', ['-std=c11', '-Wall', '-Wextra', '-Werror', '-shared', '-fPIC', 'accel_driver.c', 'shim.c', '-o', 'libdriver.so'], { cwd: coco });
  expect(result.status === 0, `chapter 04 driver library compile failed:\n${result.output}`);
  fs.writeFileSync(path.join(coco, 'ffi-check.py'), `import ctypes
lib = ctypes.CDLL("./libdriver.so")
WRITE = ctypes.CFUNCTYPE(ctypes.c_int, ctypes.c_uint32, ctypes.c_uint32)
READ = ctypes.CFUNCTYPE(ctypes.c_int, ctypes.c_uint32, ctypes.POINTER(ctypes.c_uint32))
lib.accel_run.argtypes = [ctypes.c_uint32, ctypes.c_bool]
seen = []
@WRITE
def write(addr, value):
    seen.append((addr, value))
    return 0
@READ
def read(addr, out):
    out[0] = 1
    return 0
lib.set_mmio(write, read)
assert lib.accel_run(0x80000001, True) == 0
assert seen == [(0, 0x80000001), (4, 1)], seen
failing = READ(lambda addr, out: -1)
lib.set_mmio(write, failing)
assert lib.accel_run(1, True) == -1
print("shim.c passes 32-bit values and the -1 of a failed access")
`);
  result = run('python3', ['ffi-check.py'], { cwd: coco });
  expect(result.status === 0, `chapter 04 shim check failed:\n${result.output}`);
  record('04', result.output.trim());

  // Optional: COCOTB_BIN=<venv>/bin with cocotb 2.0.1, cocotbext-axi 0.1.28, pytest.
  const cocotbBin = process.env.COCOTB_BIN;
  if (cocotbBin) {
    const env = { ...process.env, PATH: `${cocotbBin}:${process.env.PATH}` };
    const pytest = () => run(path.join(cocotbBin, 'pytest'), ['-q', 'test_pytest.py'], { cwd: coco, env, timeout: 300000 });
    result = pytest();
    expect(result.status === 1 && result.output.includes('2 failed, 2 passed'), `chapter 04 must reject the driver that does not wait:\n${result.output}`);
    const rewrite = (name, from, to) => {
      const text = fs.readFileSync(path.join(coco, name), 'utf8');
      expect(text.includes(from), `chapter 04 ${name} missing: ${from}`);
      fs.writeFileSync(path.join(coco, name), text.replace(from, to));
    };
    rewrite('test_driver.py', 'wait_config=[False, True]', 'wait_config=[True]');
    rewrite('test_pytest.py', '"test_driver", 4', '"test_driver", 2');
    result = pytest();
    expect(result.status === 0 && result.output.includes('4 passed'), `chapter 04 must accept the driver that waits:\n${result.output}`);
    // The coverage snippet replaces log_writes(): the library bus must leave gap 3 empty.
    if (run(path.join(cocotbBin, 'python'), ['-c', 'import importlib.util as u, sys; sys.exit(u.find_spec("cocotb_coverage") is None)']).status === 0) {
      const snippet = cocotb.match(/^from cocotb_coverage[\s\S]*?^dut\._log\.info\("gaps[^\n]*$/m)?.[0];
      expect(snippet, 'chapter 04 coverage snippet not found');
      const [definitions, report] = snippet.split(/^# at the end of run\(\)[^\n]*\n/m);
      const text = fs.readFileSync(path.join(coco, 'test_driver.py'), 'utf8');
      const from = text.indexOf('async def log_writes');
      const to = text.indexOf('@cocotb.test(', from);
      const call = '    rc = await accel_run()\n';
      expect(from > 0 && to > from && text.includes(call), 'chapter 04 log_writes or accel_run call not found');
      fs.writeFileSync(path.join(coco, 'test_driver.py'), (text.slice(0, from) + definitions + '\n' + text.slice(to)).replace(call, `${call}    ${report}\n`).replace('wait_config=[True]', 'wait_config=[False, True]'));
      for (const [bus, gap] of [['LibraryBus', '3: 0, 4: 1, 5: 1'], ['FastBus', '3: 1, 4: 0, 5: 1']]) {
        result = run('make', [], { cwd: coco, env: { ...env, COCOTB_TEST_FILTER: bus }, timeout: 300000 });
        expect(result.output.includes(gap), `chapter 04 coverage of ${bus}:\n${result.output}`);
      }
    }
    simulatorLimits[3] = 'RUN: cocotb on Verilator and Icarus rejects the driver that does not wait and accepts the one that does';
    record('04', simulatorLimits[3]);
  }

  // Chapter 7 prints the reference with its rounding bug and then the one-line
  // fix. The golden vectors must reject the first and accept the second.
  const ref = docs[6];
  const golden = (source) => {
    fs.writeFileSync(path.join(tmp, 'accel_ref.c'), source);
    const built = run('clang', ['-std=c11', '-Wall', '-Wextra', '-Werror', 'golden.c', 'accel_ref.c', '-o', 'golden'], { cwd: tmp });
    expect(built.status === 0, `C reference compile failed:\n${built.output}`);
    return run(path.join(tmp, 'golden'), [], { cwd: tmp });
  };
  for (const name of ['accel_ref.h', 'golden.c']) fs.writeFileSync(path.join(tmp, name), block(ref, name));
  const buggy = block(ref, 'accel_ref.c');
  const buggyLine = 'return (sum + 128) >> 8;';
  const fixedLine = ref.match(/^return sum < 0 \?.*;$/m)?.[0];
  expect(buggy.includes(buggyLine) && fixedLine, 'chapter 07 rounding line or its fix not found');
  result = golden(buggy);
  const failed = result.output.split('\n').filter((line) => line.startsWith('FAIL'));
  expect(result.status === 1 && failed.length === 1 && failed[0].includes('-0.5 -> -1'), `golden vectors must reject only -0.5:\n${result.output}`);
  result = golden(buggy.replace(buggyLine, fixedLine));
  expect(result.status === 0 && !result.output.includes('FAIL'), `golden vectors must accept the fix:\n${result.output}`);
  record('07', 'golden vectors reject the printed rounding bug (-0.5 only) and accept the printed fix');

  // Chapter 8: build the kit and check that each variant ends the way the text says.
  const e2e = docs[7];
  const kit = path.join(tmp, 'end-to-end');
  fs.mkdirSync(path.join(kit, 'kshim/linux'), { recursive: true });
  for (const name of ['aristos1.sv', 'aristos1.h', 'aristos1.c', 'harness.cpp', 'build.sh', 'test_aristos1.py',
    'kshim/linux/types.h', 'kshim/linux/errno.h', 'kshim/linux/io.h', 'kshim/linux/interrupt.h', 'kshim/linux/spinlock.h']) {
    fs.writeFileSync(path.join(kit, name), block(e2e, name));
  }
  const strict = ['-std=c11', '-Wall', '-Wextra', '-Werror', '-Wno-unused-parameter', '-Ikshim', '-fsyntax-only', 'aristos1.c'];
  for (const flags of [[], ['-DBUG_NO_LOCK'], ['-DBUG_NO_ACK']]) {
    result = run('clang', [...flags, ...strict], { cwd: kit });
    expect(result.status === 0, `chapter 08 driver ${flags} does not compile:\n${result.output}`);
  }
  if (spawnSync('verilator', ['--version']).status === 0) {
    const smoke = `import ctypes, sys
lib = ctypes.CDLL("./libcosim.so")
assert lib.cosim_reset() == 0
for _ in range(int(sys.argv[1])): lib.cosim_start()
print(lib.cosim_done(), lib.cosim_busy())
`;
    fs.writeFileSync(path.join(kit, 'smoke.py'), smoke);
    for (const [flags, jobs, status, text] of [
      [[], 2, 0, '2 0'],
      [['-DBUG_NO_LOCK'], 1, 0, '1 1'],
      [['-DISR_IN_TICK'], 1, 3, 'register access started inside another access'],
      [['-DBUG_NO_ACK'], 1, 3, 'irq still high after 100 handler calls'],
      [['-DBUG_NO_ACK', '-DEDGE_IRQ'], 1, 0, '1 0'],
      [['-DBUG_NO_ACK', '-DEDGE_IRQ'], 2, 0, '1 1'],
    ]) {
      result = run('bash', ['build.sh', ...flags], { cwd: kit });
      expect(result.status === 0, `chapter 08 build ${flags} failed:\n${result.output}`);
      result = run('python3', ['smoke.py', String(jobs)], { cwd: kit });
      expect(result.status === status && result.output.includes(text),
        `chapter 08 ${flags} with ${jobs} job(s): expected ${status} "${text}", got ${result.status} "${result.output}"`);
    }
    record('08', 'Verilator build: the correct driver and five variants end as printed');
  } else {
    record('08', 'NOT RUN: Verilator is not installed; only the driver was compiled');
  }

  const articles = chapterPaths.map((pathname, index) => {
    const head = headText(pathname);
    return {
      path: pathname,
      beforeSha256: sha(head),
      afterSha256: sha(docs[index]),
      status: 'remediated',
      validation: validations.get(String(index + 1).padStart(2, '0')).join('; '),
      simulatorValidation: simulatorLimits[index],
    };
  });
  fs.mkdirSync(path.join(root, outDir), { recursive: true });
  const log = [
    'driver-cosim example verification',
    `date: ${new Date().toISOString()}`,
    `compiler: ${cc.output.split('\n')[0]}`,
    `python: ${py.output.trim()}`,
    `simulation tools: ${process.env.COCOTB_BIN ? 'chapter 04 only' : 'NOT RUN'}`,
    ...logs,
  ].join('\n') + '\n';
  fs.writeFileSync(path.join(root, `${outDir}/driver-cosim-examples.txt`), log);
  fs.writeFileSync(path.join(root, `${outDir}/driver-cosim-2026-10-22.json`), JSON.stringify({
    date: '2026-10-22',
    sourceHead: run('git', ['rev-parse', 'HEAD'], { cwd: root }).output.trim(),
    beforeHashNote: 'beforeSha256 hashes the repository HEAD source; chapters 01-04 also contained pre-existing workspace edits when this continuation began.',
    rescored: false,
    articles,
  }, null, 2) + '\n');
  process.stdout.write(log);
} catch (error) {
  process.stderr.write(`${error.stack ?? error}\n`);
  process.exitCode = 1;
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
