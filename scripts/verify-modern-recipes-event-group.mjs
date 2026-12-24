#!/usr/bin/env node
// Checks Modern Recipes 6-07 (event group): builds settings.c, states.c and cost.c from the post with the
// common files of 6-08, runs them in QEMU and compares every quoted output and the cost table.
// Needs ARM_TOOLCHAIN_BIN (Arm GNU toolchain with newlib) and FREERTOS_KERNEL_DIR (V11.2.0).
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const { ARM_TOOLCHAIN_BIN: bin, FREERTOS_KERNEL_DIR: kernel } = process.env;
assert.ok(bin && kernel, 'set ARM_TOOLCHAIN_BIN and FREERTOS_KERNEL_DIR');
assert.match(readFileSync(join(kernel, 'include/task.h'), 'utf8'), /tskKERNEL_VERSION_NUMBER\s+"V11\.2\.0"/);
const dir = 'src/content/blog/embedded/modern-recipes/';
const post = readFileSync(`${dir}part6-07-event-group.md`, 'utf8');
const common = readFileSync(`${dir}part6-08-software-timer.md`, 'utf8');
const file = (text, name) => {
  const found = [...text.matchAll(/^```\w+ title="([^"]+)"\n([\s\S]*?)^```$/gm)].filter((m) => m[1] === name);
  assert.equal(found.length, 1, name);
  return found[0][2];
};
const base = mkdtempSync(join(tmpdir(), 'event-group-'));
const files = {};
const EG = 'FreeRTOS-Kernel/event_groups.c';
try {
  let id = 0;
  // Each run gets its own folder because run.sh always writes recipe.elf.
  const run = async (...args) => {
    const work = join(base, String(id++));
    mkdirSync(work);
    for (const [n, body] of Object.entries(files)) writeFileSync(join(work, n), body);
    symlinkSync(resolve(kernel), join(work, 'FreeRTOS-Kernel'));
    const { stdout, stderr } = await promisify(execFile)('bash', ['run.sh', args[0], EG, ...args.slice(1)],
      { cwd: work, env: { ...process.env, PATH: `${resolve(bin)}:${process.env.PATH}` }, timeout: 60000 });
    assert.ok(!/warning:/.test(stderr), stderr);
    return stdout;
  };
  for (const n of ['run.sh', 'FreeRTOSConfig.h', 'board.h', 'board.c', 'link.ld']) files[n] = file(common, n);
  for (const n of ['settings.c', 'states.c', 'cost.c']) files[n] = file(post, n);

  const settings = await Promise.all([0, 1, 2, 3, 4, 5].map((w) => run('settings.c', `-DWAY=${w}`)));
  for (const w of [0, 1, 2, 3, 4]) assert.ok(post.includes(`$ bash run.sh settings.c $EG -DWAY=${w}\n${settings[w]}\`\`\``), `WAY=${w}\n${settings[w]}`);
  assert.equal(settings[5], settings[3], 'notifications behave like one bit per task');
  console.log('PASS settings.c: five quoted outputs, notification variant equals one bit per task');

  const states = await Promise.all([0, 1].map((t) => run('states.c', `-DTIDY=${t}`)));
  states.forEach((out, t) => {
    const part = out.slice(out.indexOf('barrier,'), out.indexOf('set bit 24'));
    assert.ok(post.includes(`$ bash run.sh states.c $EG -DTIDY=${t}\n${part}\`\`\``), out);
    assert.match(out, /^boot: bits 0x7 at tick 30$/m);
    assert.match(out, /event_groups\.c:563\nexit code 70/);
    for (const start of ['no button', 'button:']) assert.ok(post.includes(`\n${out.split('\n').find((l) => l.startsWith(start))}\n`), start);
  });
  console.log('PASS states.c: boot, timeout value, interrupt, both barrier outputs, bit 24 assert at line 563');

  const slip = await run('states.c', '-DTIDY=1', '-DC_AT=10', '-DC_PRIO=3');
  assert.match(slip, /task C: everyone arrived, bits 0x7/);
  assert.equal((slip.match(/task [AB]: timeout/g) ?? []).length, 2, slip);
  console.log('PASS states.c: a higher priority C arriving on the timeout tick still slips through');

  const [task, isr] = await Promise.all([run('cost.c'), run('cost.c', '-DFROM_ISR=1')]);
  const numbers = (s) => [...s.matchAll(/^.*: (\d+) bytes, (\d+) instructions$/gm)].map((m) => [m[1], m[2]]);
  const rows = [...post.matchAll(/^\| (?:태스크 notification|binary semaphore|큐\(4바이트 한 칸\)|event group) \| (\d+) B \| (\d+) \| \**(\d+)\** \|$/gm)].map((m) => m.slice(1));
  const measured = numbers(task).map(([bytes, n], i) => [bytes, n, numbers(isr)[i][1]]);
  assert.deepEqual(rows, measured, `${task}${isr}`);
  const high = numbers(await run('cost.c', '-DFROM_ISR=1', '-DconfigTIMER_TASK_PRIORITY=7'));
  assert.ok(post.includes(`${Number(high[3][1]).toLocaleString('en-US')}개로 늘어납니다`), `daemon priority 7: ${high[3][1]}`);
  console.log('PASS cost.c: table equals the measured bytes and instruction counts');
} finally {
  rmSync(base, { recursive: true, force: true });
}
