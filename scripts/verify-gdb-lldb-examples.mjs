#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const root = process.cwd();
const chapter01 = readFileSync(resolve(root, 'src/content/blog/tools/debugging/gdb-lldb/chapter01-intro-and-install.md'), 'utf8');
const chapter08 = readFileSync(resolve(root, 'src/content/blog/tools/debugging/gdb-lldb/chapter08-remote-debugging.md'), 'utf8');

function extractFence(markdown, language, title) {
  const escaped = title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`^\\x60\\x60\\x60${language} title="${escaped}"[^\\n]*\\n([\\s\\S]*?)^\\x60\\x60\\x60\\s*$`, 'm');
  const match = markdown.match(pattern);
  assert.ok(match, `Could not find fenced ${language} example ${title}`);
  return match[1];
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', timeout: 30_000, ...options });
  if (result.error) throw result.error;
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

const temp = mkdtempSync(join(tmpdir(), 'gdb-lldb-examples-'));
const report = {
  timestamp: new Date().toISOString(),
  checks: [],
  limitations: [
    'GDB is not installed in this environment; no GDB session was run.',
    'No remote gdbserver, OpenOCD, J-Link probe, or target board was contacted.',
    'The chapter 8 case runs debugserver and LLDB on this Mac only; the GDB warnings come from the GDB 16.3 source.'
  ]
};
const logPath = resolve(root, 'reports/adsense-audit/fixes/gdb-lldb-2026-10-22.log');

function recordReport() {
  const body = JSON.stringify(report, null, 2) + '\n';
  mkdirSync(dirname(logPath), { recursive: true });
  writeFileSync(logPath, body);
  process.stdout.write(body);
}

try {
  const hello = extractFence(chapter01, 'c', 'hello.c');
  const sourcePath = join(temp, 'hello.c');
  const binaryPath = join(temp, 'hello');
  writeFileSync(sourcePath, hello);
  const compiler = process.env.GDB_LLDB_CC || 'clang';
  const compile = run(compiler, ['-g', '-O0', sourcePath, '-o', binaryPath]);
  assert.equal(compile.status, 0, compile.stderr || `Compiler exited ${compile.status}`);
  report.checks.push({ name: 'chapter01 named C code fence', status: 'PASS', command: `${compiler} -g -O0 <extracted hello.c> -o <temporary binary>` });

  const lldb = process.env.GDB_LLDB_LLDB || 'lldb';
  const args = [
    '--batch',
    '-o', `target create ${binaryPath}`,
    '-o', 'breakpoint set --name factorial',
    '-o', 'run',
    '-o', 'frame variable n',
    '-o', 'thread backtrace',
    '-o', 'breakpoint disable 1',
    '-o', 'continue'
  ];
  const live = run(lldb, args);
  assert.equal(live.status, 0, live.stderr || live.stdout || `LLDB exited ${live.status}`);
  assert.match(live.stdout, /n\s*=\s*5/);
  assert.match(live.stdout, /5! = 120/);
  report.checks.push({ name: 'chapter01 LLDB launch/breakpoint/inspection/normal exit', status: 'PASS', command: `${lldb} ${args.join(' ')}`, evidence: 'Stopped with n=5 in factorial, printed thread backtrace, then reached 5! = 120.' });

  // Chapter 8: a stripped "board" binary served by debugserver, first with the wrong host build.
  if (process.platform === 'darwin') {
    const shell = [...chapter08.matchAll(/^\x60\x60\x60bash\n([\s\S]*?)^\x60\x60\x60/gm)].map(m => m[1])
      .filter(body => body.includes('mkdir -p board') || body.includes('$stub 127.0.0.1'));
    assert.equal(shell.length, 3, 'chapter 8 needs the build, wrong-file and right-file blocks');
    const remote = run('zsh', ['-c', shell.join('\n')], { cwd: temp, timeout: 120_000 });
    assert.equal(remote.status, 0, remote.stderr || remote.stdout);
    const [wrong, right] = remote.stdout.split('target create "./hello"');
    assert.match(wrong, /board\/hello/);
    assert.match(wrong, /no locations \(pending\)/);
    assert.match(wrong, /exited with status = 0/);
    assert.match(right, /factorial\(n=5\)/);
    assert.match(right, /\(int\) n = 5/);
    report.checks.push({ name: 'chapter08 debugserver with wrong and right host file', status: 'PASS', evidence: 'Wrong build: breakpoint pending, program exits. Matching build: stops with n=5.' });
  }
  recordReport();
} catch (error) {
  report.checks.push({ name: 'verification', status: 'FAIL', error: String(error) });
  const body = JSON.stringify(report, null, 2) + '\n';
  mkdirSync(dirname(logPath), { recursive: true });
  writeFileSync(logPath, body);
  process.stderr.write(body);
  process.exitCode = 1;
} finally {
  rmSync(temp, { recursive: true, force: true });
}
