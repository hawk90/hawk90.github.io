// Execute the examples of CMake Ch 2 directly from the article, without modifying sources.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const article = readFileSync(resolve(root, 'src/content/blog/tools/build/cmake/chapter02-language.md'), 'utf8');
const work = mkdtempSync(join(tmpdir(), 'cmake-language-check-'));
const blocks = [...article.matchAll(/^```\w+ title="([^"]+)"\n([\s\S]*?)^```/gm)];
function examples(name, count) {
  const found = blocks.filter((block) => block[1] === name).map((block) => block[2]);
  assert.equal(found.length, count, `Expected ${count} article example(s): ${name}`);
  return found;
}
const run = (command, args, cwd = work) =>
  execFileSync(command, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

console.log(`Workspace: ${work}\n${run('cmake', ['--version'])}`);
const [mainSource] = examples('main.cpp', 1);
const [broken, fixed] = examples('CMakeLists.txt', 2);
const swap = (text, from, to) => {
  assert.equal(text.split(from).length, 2, `Expected one occurrence: ${from}`);
  return text.replace(from, () => to);
};
function project(name, lists) {
  const dir = join(work, name);
  mkdirSync(dir);
  writeFileSync(join(dir, 'main.cpp'), mainSource);
  writeFileSync(join(dir, 'CMakeLists.txt'), lists);
  return dir;
}
function single(name, lists, type) {
  const dir = project(name, lists);
  run('cmake', ['-S', '.', '-B', 'build', '-G', 'Ninja', `-DCMAKE_BUILD_TYPE=${type}`], dir);
  run('cmake', ['--build', 'build'], dir);
  return run(join(dir, 'build/app'), []).trim().split('\n');
}
function multi(name, lists, args = []) {
  const dir = project(name, lists);
  run('cmake', ['-S', '.', '-B', 'build', '-G', 'Ninja Multi-Config', ...args], dir);
  return ['Debug', 'Release'].map((config) => {
    run('cmake', ['--build', 'build', '--config', config], dir);
    return run(join(dir, 'build', config, 'app'), []).trim().split('\n');
  });
}
const all = (level) => [`log level ${level}`, 'sensor temp', 'sensor humid', 'temp unit: C'];

// The broken file, then the three fixes in the article's order.
assert.deepEqual(single('broken', broken, 'Debug'), ['log level 0', 'sensor temp']);
let step = swap(swap(broken, 'set(${out} 3)', 'set(${out} 3 PARENT_SCOPE)'), 'set(${out} 1)', 'set(${out} 1 PARENT_SCOPE)');
assert.deepEqual(single('scope', step, 'Debug'), ['log level 3', 'sensor temp']);
step = swap(step, 'add_sensors(app ${SENSORS})', 'add_sensors(app "${SENSORS}")');
assert.deepEqual(single('quoted', step, 'Debug'), ['log level 3', 'sensor temp', 'sensor humid']);
step = swap(step, 'if(${name} STREQUAL', 'if("${name}" STREQUAL');
assert.deepEqual(single('compare', step, 'Debug'), all(3));
assert.deepEqual(single('lowercase-if', step, 'debug'), all(1));

// CMAKE_BUILD_TYPE does not follow --config in a multi-config generator.
assert.deepEqual(multi('multi-unset', step), [all(1), all(1)]);
assert.deepEqual(multi('multi-debug', step, ['-DCMAKE_BUILD_TYPE=Debug']), [all(3), all(3)]);

// The fixed file.
assert.deepEqual(single('fixed-debug', fixed, 'Debug'), all(3));
assert.deepEqual(single('fixed-lowercase', fixed, 'debug'), all(3));
assert.deepEqual(single('fixed-release', fixed, 'Release'), all(1));
assert.deepEqual(multi('fixed-multi', fixed), [all(3), all(1)]);
const unquoted = project('fixed-unquoted', swap(fixed, 'add_sensors(app "${SENSORS}")', 'add_sensors(app ${SENSORS})'));
const refused = spawnSync('cmake', ['-S', '.', '-B', 'build', '-G', 'Ninja'], { cwd: unquoted, encoding: 'utf8' });
assert.notEqual(refused.status, 0);
assert.match(refused.stderr, /CMakeLists\.txt:9 \(message\):\s+add_sensors: quote the sensor list[\s\S]*CMakeLists\.txt:22 \(add_sensors\)/);

// The grammar script prints exactly what the article shows.
const [grammar] = examples('language-check.cmake', 1);
writeFileSync(join(work, 'language-check.cmake'), grammar);
const printed = article.match(/^\$ cmake -P language-check\.cmake\n([\s\S]*?)^```/m)[1];
const actual = spawnSync('cmake', ['-P', 'language-check.cmake'], { cwd: work, encoding: 'utf8' });
assert.equal(actual.status, 0);
assert.equal(actual.stderr, printed);
console.log('PASS: broken file, three fixes, multi-config table, fixed file, unquoted call, grammar output.');
