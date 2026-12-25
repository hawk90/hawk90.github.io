// Runs the code of part11-11 exactly as printed and compares every quoted output and derived number.
//   node scripts/verify-modern-recipes-hls-ii.mjs     (needs python3, g++, iverilog)
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const post = readFileSync('src/content/blog/embedded/modern-recipes/part11-11-hls-optimization.md', 'utf8');
const work = mkdtempSync(join(tmpdir(), 'recipes-hls-'));
const titled = {};
for (const [, name, body] of post.matchAll(/^```\w+ title="([^"]+)"\n([\s\S]*?)^```/gm)) {
  titled[name] = body;
  writeFileSync(join(work, name), body);
}

function bash(script) {
  const r = spawnSync('bash', ['-ec', script], {cwd: work, encoding: 'utf8', timeout: 120000});
  if (r.error) throw r.error;
  assert.equal(r.status, 0, `${script}\n${r.stdout}${r.stderr}`);
  return r.stdout;
}

// 1. Each printed command gives the text block after it.
const pairs = [...post.matchAll(/^```bash\n([\s\S]*?)^```\n+^```text\n([\s\S]*?)^```/gm)];
assert.equal(pairs.length, 5);
const define = pairs.flatMap(([, c]) => c.split('\n')).find((l) => l.startsWith('run() {'));
for (const [, command, expected] of pairs) assert.equal(bash(`${define}\n${command}`), expected);
console.log(`PASS ${pairs.length} commands give the printed output`);

// 2. The hist_keep shown in the text is the one that was compiled.
const [, shown] = post.match(/^```cpp\n(void hist_keep[\s\S]*?)^```/m);
assert.ok(titled['hist.cpp'].includes(shown));

// 3. The circuit loses nothing exactly when II reaches the bound of ii.py.
const sim = (args) => bash(`${define}\nrun ${args}`);
const clean = (text) => [...text.matchAll(/(?:ramp|noise|stripes|flat|missing) (\d+)/g)].every(([, n]) => n === '0');
let cases = 0;
for (let D = 2; D <= 5; D++) {
  for (let keep = 0; keep < D; keep++) {
    for (let II = 1; II <= D; II++) {
      const out = sim(`II=${II} D=${D} KEEP=${keep}`);
      assert.equal(clean(out), II >= Math.ceil(D / (keep + 1)), out);
      assert.ok(out.includes(` ${4095 * II + D} clocks`), out);
      cases++;
    }
  }
  for (let lanes = 1; lanes <= 8; lanes++) {
    for (let II = 1; II <= D; II++) {
      const out = sim(`II=${II} D=${D} LANES=${lanes}`);
      assert.equal(clean(out), II >= Math.ceil(D / lanes), out);
      cases++;
    }
  }
}
console.log(`PASS ${cases} circuits: correct if and only if II >= ceil(clocks / distance)`);

// 4. Numbers in the tables and the text.
const naive = pairs[1][2].split('\n')[1];
const [, noise, flat] = naive.match(/noise (\d+), .*flat (\d+)/);
assert.ok(post.includes(`| **${noise}** | **${Number(flat).toLocaleString('en-US')}** |`));
assert.ok(post.includes(`4,096개 가운데 ${noise}개만`));
assert.ok(post.includes(`${cases}가지를`));
for (const [, n] of pairs[0][2].matchAll(/ (\d{4,})$/gm)) assert.ok(post.includes(`${Number(n).toLocaleString('en-US')}클록`), n);
const has = (s) => assert.ok(post.includes(s), `the post no longer says: ${s}`);
const ii = (label) => pairs[0][2].split('\n').find((l) => l.trim().startsWith(label)).match(/(\d+)$/)[1];
has(`| 그대로 두기 | ${ii('hist[px]++')} |`);
has(`| \`ARRAY_PARTITION type=cyclic\` | ${ii('hist[px]++')} |`);
has(`| 직전 결과를 레지스터에 두기 | ${ii('last sum kept')} |`);
has(`| 없음 | 배열 하나에 8번 | ${ii('8 reads')} |`);
has(`한 조각에 최대 4번 | ${ii('8 block')} |`);
has(`조각마다 2번 | ${ii('4 cyclic')} |`);
has(`계산도 ${ii('sum += m[i]')}, ${ii('m[i+1] = r*a')}, ${ii('r = m[i]; m')}입니다`);
has(`올림한 ${ii('sum += x, 5 clocks, 4')}가 II입니다`);
has(`${(1920 * 1080 * 60).toLocaleString('en-US')}화소`);
has(`약 ${(1920 * 1080 * 60 / 1e6).toFixed(1)} MHz`);
has(`${(1024 * 32).toLocaleString('en-US')}비트`);
for (const line of ['direction=RAW dependent=false', 'direction=RAW distance=2 dependent=true'])
  assert.equal(post.split(`#pragma HLS DEPENDENCE variable=hist type=inter ${line}`).length, 3, line);

// 5. How the memory answers a read of the bin being written changes the loss.
const lost = (args) => sim(args).match(/ramp.*flat \d+/)[0];
assert.equal(lost('II=1 D=3 KEEP=0'), 'ramp 0, noise 37, stripes 2048, flat 2730');
has('단색 이미지에서 2,730개를 잃습니다');
const read = titled['tally.v'].match(/ {8}v\[1\] <= valid;.*\n/)[0];
const late = titled['tally.v'].replace(read, '').replace('mem[a[D-1]] <= sum;', 'mem[a[D-1]] = sum;');
const end = late.lastIndexOf('    end\nendmodule');
writeFileSync(join(work, 'tally.v'), late.slice(0, end) + read + late.slice(end));
const none = 'ramp 0, noise 0, stripes 0, flat 0';
assert.equal(lost('II=1 D=2 KEEP=0'), none);
assert.equal(lost('II=1 D=2 KEEP=1'), none);
assert.equal(lost('II=1 D=3 KEEP=0'), 'ramp 0, noise 16, stripes 0, flat 2048');
console.log('PASS memory that returns the new value on a collision');
console.log('PASS table cells, main numbers in the text, and the two DEPENDENCE lines');
