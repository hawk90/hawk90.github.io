#!/usr/bin/env node
// Extract the files printed in Security Ch 7, run them, and compare with the outputs printed there.
// usage: PYTHON=<python with numpy and unicorn> [MCUBOOT_FIH=<dir with the two FIH files>] node scripts/verify-leakage-correlation.mjs
import assert from 'node:assert/strict';
import {chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';

const python = process.env.PYTHON || 'python3';
const article = readFileSync('src/content/blog/embedded/embedded-security/chapter07-side-channel.md', 'utf8');
const dir = mkdtempSync(path.join(tmpdir(), 'security-ch07-'));
const run = (command, args) => {
  const result = spawnSync(command, args, {cwd: dir, encoding: 'utf8'});
  assert.equal(result.status, 0, `${command} ${args.join(' ')}\n${result.stderr}`);
  return result.stdout.trimEnd();
};
const printed = output => assert.ok(article.includes('```text\n' + output + '\n```'), `not in the article:\n${output}`);

try {
  for (const name of ['leak.py', 'boot.c', 'build.sh', 'skip.py']) {
    const block = article.match(new RegExp('^```\\w+ title="' + name.replace('.', '\\.') + '"\\n([\\s\\S]*?)^```', 'm'));
    assert.ok(block, `${name} is missing`);
    writeFileSync(path.join(dir, name), block[1]);
  }
  chmodSync(path.join(dir, 'build.sh'), 0o755);
  if (process.env.MCUBOOT_FIH) {
    mkdirSync(path.join(dir, 'bootutil'));
    copyFileSync(path.join(process.env.MCUBOOT_FIH, 'fault_injection_hardening.h'), path.join(dir, 'bootutil/fault_injection_hardening.h'));
    copyFileSync(path.join(process.env.MCUBOOT_FIH, 'fault_injection_hardening.c'), path.join(dir, 'fault_injection_hardening.c'));
  }
  printed(run(python, ['leak.py', 'traces']));
  printed(run(python, ['leak.py', 'fine']));                    // the slow part: about a minute
  const five = run(python, ['leak.py', 'ttest', '5000']), fifty = run(python, ['leak.py', 'ttest', '50000']);
  const cells = (text, name) => text.split('\n').find(line => line.startsWith(name.padEnd(16))).slice(16).trim().split(/\s+/);
  for (const name of ['none', 'noise', 'delay', 'shuffle', 'mask', 'mask-reg', 'broken setup']) {
    const row = article.split('\n').find(line => line.startsWith(`| \`${name}\` | `) && /\d\.\d/.test(line));
    const values = row.replaceAll('*', '').split('|').slice(2, 5).map(cell => cell.trim());
    assert.deepEqual(values, [cells(five, name)[0], ...cells(fifty, name)], name);
  }
  const levels = {};
  for (const level of ['-O0', '-O1', '-Os', '-O2', '-O3']) {
    run('./build.sh', [level]);
    const output = run(python, ['skip.py', 'boot.elf']);
    if (level === '-O2') printed(output);
    for (const line of output.split('\n')) (levels[line.split(' ')[0]] ??= []).push(line.match(/boot +(\d+)/)[1]);
  }
  for (const [name, counts] of Object.entries(levels))
    assert.ok(article.includes(`| \`${name}\` | ${counts.join(' | ')} |`), `${name}: ${counts}`);
  console.log('PASS: leak.py and skip.py reproduce the printed tables. Simulated traces and an emulated core only: no device was measured.');
} finally {
  rmSync(dir, {recursive: true, force: true});
}
