// Verify Modern Recipes 5-03 (stepper motor): extract the code of the post, run it and
// compare every quoted number.
//
//   node scripts/verify-modern-recipes-stepper.mjs [--host]
//
// --host: only the PC part. Otherwise arm-none-eabi-gcc (14.2) and renode (1.17.1) must be on
// PATH and STEPPER_DEPS must name a directory that holds CMSIS_6 and cmsis-device-f4.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';

const root = 'src/content/blog/embedded/modern-recipes';
const read = (name) => readFileSync(join(root, name), 'utf8');
const post = read('part5-03-stepper-motor.md');
const work = mkdtempSync(join(tmpdir(), 'stepper-'));

for (const [, name, body] of post.matchAll(/^```\w+ title="([^"]+)"\n([\s\S]*?)^```$/gm)) {
  writeFileSync(join(work, name), body);
}

function run(command, args) {
  const r = spawnSync(command, args, {cwd: work, encoding: 'utf8', timeout: 600000});
  assert.equal(r.status, 0, `${command} ${args.join(' ')}\n${r.stdout}${r.stderr}${r.error ?? ''}`);
  return r.stdout;
}
const strict = ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-Wno-unused-function'];
const quoted = (text, header) => {
  assert.equal(text.split('\n')[0], header);        // cut at the wrong place would show here
  assert.ok(post.includes('```text\n' + text.trimEnd() + '\n```'), `not quoted:\n${text}`);
};
const says = (...phrases) => { for (const p of phrases) assert.ok(post.includes(p), `not in the post: ${p}`); };

run('cc', [...strict, '-o', 'plan_test', 'plan_test.c', 'plan.c', '-lm']);
run('cc', [...strict, '-o', 'motor', 'motor.c', '-lm']);
run('cc', [...strict, '-o', 'start', 'start.c', '-lm']);
const plan = run('./plan_test', []);
quoted(plan, 'interval 0: 3281 ticks');
says(`PC에서 계산한 ${plan.match(/last pulse: ([\d.]+) ms/)[1]} ms`);
const start = run('./start', []);
const cut = start.indexOf('\ntorque zeta |') + 1;
quoted(start.slice(0, cut), 'inertia torque zeta | bound | 1/8 step: fails from | full step: fails from');
quoted(start.slice(cut), 'torque zeta | bound | acceleration that fails first (full step/s^2)');
const percent = (x) => Math.round(x * 100);
const ratios = (text) => {
  const all = [...text.slice(0, text.indexOf('\ntorque zeta |')).matchAll(/\((\d\.\d+)\)/g)].map((m) => Number(m[1]));
  assert.equal(all.length, 12);
  return {min: Math.min(...all), max: Math.max(...all)};
};
const accels = (text) => [...text.matchAll(/^ ?(\d+)%\s+([\d.]+) \|\s+(\d+) \| (\d+)$/gm)]
  .map((m) => ({torque: +m[1], zeta: +m[2], bound: +m[3], fails: +m[4]}));
const variant = (...defs) => { run('cc', [...strict, ...defs, '-o', 'variant', 'start.c', '-lm']); return run('./variant', []); };

const base = ratios(start);
says(`식의 값의 ${percent(base.min)} ~ ${percent(base.max)} %에서 처음 실패`);
const half = accels(start).filter((a) => a.torque === 50).map((a) => percent(a.fails / a.bound));
says(`식의 ${Math.min(...half)} ~ ${Math.max(...half)} %에서 처음 실패`);
const dragText = variant('-DDRAG');
says(`${percent(ratios(dragText).min)} %까지 내려갔습니다`);
assert.ok(ratios(dragText).min > 0.5);
const drag = accels(dragText);
says(`감쇠 0.05일 때 ${drag.find((a) => a.torque === 50 && a.zeta === 0.05).fails.toLocaleString('en')} step/s²에서 이미 실패`);
assert.equal(drag.find((a) => a.torque === 50 && a.zeta === 0.10).fails, 20000);
const f40 = ratios(variant('-DFRICTION_SHARE=0.4')).min, f50 = ratios(variant('-DFRICTION_SHARE=0.5')).min;
const f40drag = ratios(variant('-DFRICTION_SHARE=0.4', '-DDRAG')).min;
says(`40 %로 올리면 ${percent(f40)} %에서, 50 %로 올리면 ${percent(f50)} %에서 실패`, `40 %에도 ${percent(f40drag)} %까지`);

// arithmetic in the prose
const J = 2.16e-5;
says(`넣으면 ${Math.round(4 / Math.PI * Math.sqrt(50 * 0.18 / J))} step/s`,
  `약 ${(Math.round((0.11 - 0.03) / J * 100 / Math.PI / 1000) * 1000).toLocaleString('en')} step/s²`,
  `1.68 × √2 = ${(1.68 * Math.SQRT2).toFixed(2)} A`, `쓰는 토크의 ${percent(0.03 / 0.36)} ~ ${percent(0.03 / 0.18)} %`,
  `1.2 × 5 × 0.1 = ${(1.2 * 5 * 0.1).toFixed(1)} V`, `400 g × 0.637² cm² = ${Math.round(400 * 0.637 ** 2)} g·cm²`,
  `${(1500 - 400) / 20000 * 1000} ms면 1500 step/s`, `간격이 ${(65536 / 10.5e3).toFixed(1)} ms로`,
  `${Math.ceil(10.5e6 / 65536)} pulse/s보다 느린`, `${Math.round(10.5e6 / 48000)} tick이고 오차가 ${((Math.round(10.5e6 / 48000) * 48000 / 10.5e6 - 1) * 100).toFixed(1)} %`,
  `21로 반올림되어 속도가 ${((1 - 1e6 / 21 / 48000) * 100).toFixed(1)} %`, `200 µs에 2펄스면 ${2 * 1.8 / 8}°`, `100번 뒤 ${100 * 1.8 / 8}°`);
console.log('PC part: plan_test and start match the post');
if (process.argv.includes('--host')) process.exit(0);

const deps = resolve(process.env.STEPPER_DEPS ?? '.');
for (const d of ['CMSIS_6', 'cmsis-device-f4']) symlinkSync(join(deps, d), join(work, d));
writeFileSync(join(work, 'link.ld'), read('part5-01-pwm-output.md').match(/^```text title="link.ld"\n([\s\S]*?)^```$/m)[1]);
const gpio = [...read('part4-03-gpio-driver.md').matchAll(/^```c[^\n]*\n([\s\S]*?)^```$/gm)].map((m) => m[1]);
for (const name of ['gpio.h', 'gpio.c']) {
  const block = gpio.find((b) => b.startsWith(`/* ${name} */`));
  assert.ok(block, `${name} not found in 4-03`);
  writeFileSync(join(work, name), block);
}
run('arm-none-eabi-gcc', ['-std=c11', '-mcpu=cortex-m4', '-mthumb', '-O2', '-Wall', '-Wextra', '-Werror',
  '-ffreestanding', '-DSTM32F407xx', '-Icmsis-device-f4/Include', '-ICMSIS_6/CMSIS/Core/Include', '-c', 'microstep.c']);

function firmware(driver, ...defs) {
  const out = run('sh', ['run.sh', driver, ...defs]);
  const known = Number(out.match(/firmware says (\d+)/)[1]);
  const edges = readFileSync(join(work, 'steps.csv'), 'utf8').trim().split('\n').map((l) => l.split(',').map(Number));
  const gaps = edges.slice(1).map((e, i) => e[0] - edges[i][0]);
  return {known, edges, gaps};
}
function motor(torque, zeta) {
  const m = run('./motor', ['steps.csv', '8', String(torque), String(zeta)]).match(/rotor at (-?[\d.]+), slipped (-?\d+)/);
  return {rotor: Math.round(m[1]), slipped: Number(m[2])};
}
const row = (...cells) => {
  const line = `| ${cells.join(' | ')} |`;
  assert.ok(post.includes(line), `not in the post: ${line}`);
  console.log(line);
};

const jump = '-DMOVE={.pulses=8000,.start=12000,.cruise=12000,.accel=160000}';
for (const [name, ...defs] of [['바로 1500 step/s', jump], ['400 step/s에서 가속']]) {
  const f = firmware('stepper.c', ...defs);
  assert.deepEqual([f.known, f.edges.length], [8000, 8000]);
  for (const zeta of ['0.02', '0.05', '0.10']) {
    const m = motor(0.5, zeta);
    row(name, zeta, 1000, m.rotor, m.slipped);
  }
  if (defs.length) {
    assert.deepEqual(['0.02', '0.05', '0.10'].map((z) => motor(1, z).slipped === 0), [false, false, true]);
  } else {
    assert.deepEqual(['0.02', '0.05', '0.10'].map((z) => motor(0.3, z).slipped > 0), [true, true, false]);
    const us = (ns) => Math.floor(ns / 1000);
    says(`${us(f.gaps[0])} µs에서 ${us(Math.min(...f.gaps))} µs까지 줄고`, `다시 ${us(f.gaps.at(-1))} µs로`);
    assert.ok(f.edges.every((e) => e[1] === 2000));
    assert.equal(Math.min(...f.gaps), 83333);
    const total = ((f.edges.at(-1)[0] - f.edges[0][0]) / 1e6).toFixed(3);
    says(`마지막 펄스까지는 ${total} ms`);
  }
}

const soft = '-DCOUNT_IN_HARDWARE=0';
for (const [name, driver, when, us, ...defs] of [
  ['핸들러가 펄스를 냄', 'old.c', '최고 속도, 200 µs', 200],
  ['핸들러가 펄스를 냄', 'old.c', '최고 속도, 20 ms', 20000],
  ['타이머 + 불린 횟수', 'stepper.c', '최고 속도, 200 µs', 200, soft],
  ['타이머 + 불린 횟수', 'stepper.c', '최고 속도, 20 ms', 20000, soft],
  ['타이머 + TIM2', 'stepper.c', '최고 속도, 200 µs', 200],
  ['타이머 + TIM2', 'stepper.c', '최고 속도, 20 ms', 20000],
  ['타이머 + TIM2', 'stepper.c', '감속하는 중, 20 ms', 20000, '-DMASK_AT_MS=680'],
  ['타이머 + TIM2', 'stepper.c', '감속하는 끝, 20 ms', 20000, '-DMASK_AT_MS=700'],
]) {
  const f = firmware(driver, `-DMASK_US=${us}`, ...defs);
  if (name === '타이머 + TIM2') assert.equal(f.known, f.edges.length);
  const lost = motor(0.5, 0.05).slipped;
  row(name, when, f.known, f.edges.length, lost < 0 ? `−${-lost} (지나침)` : lost);
  if (driver === 'old.c' && us === 200) {
    const i = f.gaps.indexOf(Math.min(...f.gaps));
    assert.deepEqual([f.gaps[i - 1], f.gaps[i]].map((g) => Math.round(g / 1000)), [272, 61]);
    says('272 µs로 벌어졌다가 다음 간격이 61 µs로');
  }
}
{
  const f = firmware('stepper.c', '-DMOVE={.pulses=1600,.start=1600,.cruise=1600,.accel=160000}');
  assert.deepEqual([f.known, f.edges.length], [1600, 1600]);
  for (const torque of [1, 0.5]) for (const zeta of [0.02, 0.05, 0.1]) assert.equal(motor(torque, zeta).slipped, 0);
  says('이 이동도 Renode에서 1600펄스가 나갔고');
}

{
  const f = firmware('stepper.c', '-DMASK_US=20000', '-DMASK_AT_MS=5');
  assert.deepEqual([f.known, f.edges.length], [8000, 8000]);
  says(`감쇠 0.02에서 ${motor(0.5, 0.02).slipped}스텝을 잃었습니다`);
}

// Does stepper_position() equal the edges when the interrupt is disturbed at every moment?
// Many moves of four pulses, 1 ms apart. Interval: 3280 ticks = 52480 CPU cycles.
const head = `#include "board.h"
#include "stepper.h"
#define INTERVAL 52480u
void delay_us_dwt(uint32_t us, uint32_t cpu_hz);
static const step_plan_t move = {.pulses = 4, .start = 3201, .cruise = 3201, .accel = 1};
static int32_t before;
__attribute__((noinline)) static void spin(uint32_t c) {
    if (c & 1u) __NOP();
    c /= 2u;
    __asm volatile("1: subs %0, #1\\n bne 1b" : "+l"(c) : : "cc");
}
static void report(int disturbed) {
    while (stepper_busy()) {}
    pr("%d %d\\n", (int)(stepper_position() - before), disturbed);
    before = stepper_position();
    delay_us_dwt(1000, 168000000u);
}
`;
function disturbed(source, driver) {
  writeFileSync(join(work, 'main.c'), head + source);
  run('sh', ['run.sh', driver]);
  const out = readFileSync(join(work, 'out.txt'), 'utf8').trim().split('\n');
  assert.equal(out.pop(), 'done');
  const times = readFileSync(join(work, 'steps.csv'), 'utf8').trim().split('\n').map((l) => Number(l.split(',')[0]));
  const edges = [1];
  for (let i = 1; i < times.length; i++) if (times[i] - times[i - 1] > 900000) edges.push(1); else edges[edges.length - 1]++;
  const moves = out.map((l) => l.split(' ').map(Number));
  assert.equal(moves.length, edges.length);
  const wrong = moves.map(([known], i) => [i, known, edges[i]]).filter(([, known, sent]) => known !== sent);
  return {wrong, extra: edges.filter((e) => e > 4).length, hit: moves.filter((m) => m[1]).length};
}
writeFileSync(join(work, 'run.resc'), readFileSync(join(work, 'run.resc'), 'utf8').replace('RunFor "1.2"', 'RunFor "5"'));

const sweep = disturbed(`int main(void) {
    stepper_init();
    for (uint32_t update = 1; update <= 5u; update++)
        for (uint32_t c = 0; c < 240u; c++) {
            __disable_irq();
            stepper_start(&move, +1);
            spin(update * INTERVAL - 80u + c);       /* from 80 cycles before the update */
            __enable_irq();
            report(1);
        }
    pr("done\\n");
    return 0;
}
`, 'stepper.c');
assert.deepEqual(sweep.wrong, []);
assert.ok(sweep.extra > 0);                            // the late cases really happened
says(`한 cycle씩 옮겨 가며 ${sweep.hit}번`);

// Hold the CPU after each statement of the interrupt handler, for 0.75, 1.5 and 2.25 intervals.
const driver = readFileSync(join(work, 'stepper.c'), 'utf8');
const from = driver.indexOf('void TIM3_IRQHandler'), to = driver.indexOf('\n}\n', from);
let points = 0;
const handler = driver.slice(from, to).split('\n').map((line) => {
  const m = line.match(/^(.*;)\s*(\/\*.*)?$/);
  return m && !line.trim().startsWith('return') ? `${m[1]} hit(${points++});` : line;
}).join('\n');
writeFileSync(join(work, 'held.c'), `void hit(int);\n#pragma GCC diagnostic ignored "-Wmisleading-indentation"\n${driver.slice(0, from)}${handler}${driver.slice(to)}`);
const held = disturbed(`static volatile int point, visit, seen, happened;
static volatile uint32_t stall;
void hit(int n) {
    if (n != point || seen++ != visit) return;
    happened = 1;
    spin(stall);
}
int main(void) {
    stepper_init();
    for (int p = 0; p < ${points}; p++)
        for (int v = 0; v < 5; v++)
            for (uint32_t q = 3; q <= 9; q += 3) {
                point = p; visit = v; seen = 0; happened = 0; stall = q * INTERVAL / 4u;
                stepper_start(&move, +1);
                while (stepper_busy()) {}
                report(happened);
            }
    pr("done\\n");
    return 0;
}
`, 'held.c');
assert.deepEqual(held.wrong, []);
says(`CPU를 세워 ${held.hit}번`);
console.log(`position == edges: ${sweep.hit} late interrupts (${sweep.extra} with extra pulses), ${held.hit} stops inside the handler`);
console.log(`all quoted results match (${work})`);
