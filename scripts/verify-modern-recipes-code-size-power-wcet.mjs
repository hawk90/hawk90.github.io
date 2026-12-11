// Delegate to the current article-extraction verifiers; no prose-pattern scoring.
import assert from 'node:assert/strict';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {resolve, join} from 'node:path';
import {spawnSync} from 'node:child_process';

const work = resolve(process.env.RECIPES_REVIEW_WORK ?? `/private/tmp/recipes-code-power-wcet-${Date.now()}`);
mkdirSync(work, {recursive: true});
const modules = [
  {name: 'code-size', script: 'scripts/verify-modern-recipes-code-size.mjs', variable: 'CODE_SIZE_WORK'},
  {name: 'power', script: 'scripts/verify-modern-recipes-power.mjs', variable: 'POWER_REVIEW_WORK'},
  {name: 'wcet', script: 'scripts/verify-modern-recipes-wcet.mjs', variable: 'WCET_WORK'}
].filter(m => !process.argv.includes('--power-only') || m.name === 'power');
const results = [];
for (const m of modules) {
  const childWork = join(work, m.name);
  const r = spawnSync(process.execPath, [m.script], {
    cwd: process.cwd(), env: {...process.env, [m.variable]: childWork},
    encoding: 'utf8', timeout: 120000, maxBuffer: 4 * 1024 * 1024
  });
  const output = (r.stdout ?? '') + (r.stderr ?? '');
  writeFileSync(join(work, m.name + '.log'), output);
  assert.equal(r.status, 0, `${m.name}: ${r.error ?? ''}\n${output}`);
  const report = JSON.parse(readFileSync(join(childWork, 'report.json'), 'utf8'));
  assert.equal(report.status, 'PASS');
  results.push({name: m.name, file: report.file, sha256: report.sha256, report: join(childWork, 'report.json'), commandCount: report.commandCount, qemuRuns: report.qemuRuns});
  console.log(`PASS ${m.name}: ${report.commandCount} commands, ${report.qemuRuns} QEMU runs`);
}
writeFileSync(join(work, 'report.json'), JSON.stringify({status: 'PASS', results}, null, 2) + '\n');
console.log(join(work, 'report.json'));
