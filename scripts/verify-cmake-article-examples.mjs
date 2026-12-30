import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const chapter = process.argv[2];
const chapters = { '01': 'intro', '03': 'targets', '04': 'options', '05': 'find-package', '06': 'testing', '07': 'install', '08': 'best-practices', '09': 'modern-advanced' };
assert.ok(chapters[chapter], 'Pass a supported chapter number, for example 03');
const root = fileURLToPath(new URL('../', import.meta.url));
const source = readFileSync(join(root, `src/content/blog/tools/build/cmake/chapter${chapter}-${chapters[chapter]}.md`), 'utf8');
const blocks = [...source.matchAll(/^```\w+ title="([^"]+)"\n([\s\S]*?)^```/gm)];
assert.ok(blocks.length > 0, 'Named article examples are required');
assert.equal(new Set(blocks.map((block) => block[1])).size, blocks.length, 'Example filenames must be unique');
const work = mkdtempSync(join(tmpdir(), `cmake-ch${chapter}-`));
function write(path, content) {
  mkdirSync(dirname(join(work, path)), { recursive: true });
  writeFileSync(join(work, path), content);
}
for (const [, path, content] of blocks) write(path, content);
function run(command, args, { fail, cwd = work } = {}) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8' });
  const output = (result.stdout ?? '') + (result.stderr ?? '');
  console.log(`$ ${command} ${args.join(' ')}\n${output.trim()}`);
  if (result.error) throw result.error;
  if (fail) {
    assert.notEqual(result.status, 0, 'Expected failure');
    assert.match(output, fail);
  } else assert.equal(result.status, 0, output);
  return output;
}
function configure(dir, extra = []) {
  return run('cmake', ['-S', '.', '-B', dir, '-G', 'Ninja', ...extra]);
}
const original = chapter === '05' ? '' : readFileSync(join(work, 'CMakeLists.txt'), 'utf8');
console.log(`Chapter ${chapter}; workspace=${work}`);
run('cmake', ['--version']);
if (chapter === '01') {
  for (const [dir, generator] of [['ninja', 'Ninja'], ['make', 'Unix Makefiles']]) {
    run('cmake', ['-S', '.', '-B', dir, '-G', generator, '-DCMAKE_BUILD_TYPE=Debug']);
    run('cmake', ['--build', dir]);
    assert.equal(run(join(work, dir, 'hello'), []).trim(), 'Hello, CMake!');
  }
  run('cmake', ['-S', '.', '-B', 'ninja', '-G', 'Unix Makefiles'], { fail: /Does not match the generator used previously/ });
  write('CMakeLists.txt', original + '\nmessage(STATUS "AUTORECONFIGURED")\n');
  assert.match(run('cmake', ['--build', 'ninja']), /AUTORECONFIGURED/);
}
if (chapter === '03') {
  const ring = readFileSync(join(work, 'libs/ring/CMakeLists.txt'), 'utf8');
  const header = readFileSync(join(work, 'libs/ring/include/ring/ring.h'), 'utf8');
  const mainSource = readFileSync(join(work, 'src/main.cpp'), 'utf8');
  const sizes = (dir, library, app) => assert.equal(run(join(work, dir, 'station'), []).trim(), `library: ${library} bytes\napp:     ${app} bytes`);
  const withKeyword = (keyword) => ring.replace('PRIVATE RING_CAPACITY', `${keyword} RING_CAPACITY`);
  const properties = '\nget_target_property(own  ring COMPILE_DEFINITIONS)\nget_target_property(pass ring INTERFACE_COMPILE_DEFINITIONS)\nmessage(STATUS "own: ${own} / passed on: ${pass}")\n';
  write('CMakeLists.txt', original + properties);
  assert.match(configure('build'), /-- own: RING_CAPACITY=32 \/ passed on: pass-NOTFOUND/);
  const compile = run('cmake', ['--build', 'build', '--verbose']).split('\n');
  assert.match(compile.find((line) => line.endsWith('ring.cpp')), /-DRING_CAPACITY=32 .*-std=gnu\+\+17 .*-Wall -Wextra/);
  const appLine = compile.find((line) => line.endsWith('main.cpp'));
  assert.match(appLine, /libs\/ring\/include .*-std=gnu\+\+17/);
  assert.doesNotMatch(appLine, /RING_CAPACITY|-Wall/);
  sizes('build', 132, 36);
  write('libs/ring/CMakeLists.txt', withKeyword('PUBLIC'));
  assert.match(configure('public'), /-- own: RING_CAPACITY=32 \/ passed on: RING_CAPACITY=32/);
  run('cmake', ['--build', 'public']);
  sizes('public', 132, 132);
  write('CMakeLists.txt', original);
  write('libs/ring/CMakeLists.txt', withKeyword('INTERFACE'));
  configure('interface');
  run('cmake', ['--build', 'interface']);
  sizes('interface', 36, 132);
  write('libs/ring/CMakeLists.txt', ring.replace('PUBLIC include', 'PRIVATE include'));
  configure('private-header');
  run('cmake', ['--build', 'private-header'], { fail: /ring\/ring\.h.*(not found|No such file)/ });
  // With #error instead of a default, the original PRIVATE mistake no longer builds.
  const guard = source.match(/^```cpp\n(#ifndef RING_CAPACITY\n#error[\s\S]*?#endif\n)```/m)[1];
  write('libs/ring/CMakeLists.txt', ring);
  write('libs/ring/include/ring/ring.h', header.replace(/#ifndef RING_CAPACITY[\s\S]*?#endif\n/, guard));
  configure('guard');
  run('cmake', ['--build', 'guard', '--', '-k', '0'], { fail: /FAILED:.*main\.cpp[\s\S]*RING_CAPACITY must come from the ring target/ });
  write('libs/ring/include/ring/ring.h', header);
  // Three levels: what main.cpp receives and what the link line holds.
  write('libs/ring/CMakeLists.txt', withKeyword('PUBLIC').replace(' STATIC', ''));
  write('libs/sensor/include/sensor/sensor.h', 'void sensor_poll();\n');
  write('libs/sensor/src/sensor.cpp', '#include <ring/ring.h>\n#include <sensor/sensor.h>\nvoid sensor_poll() { Ring r{}; ring_push(r, 1); }\n');
  write('src/main.cpp', '#include <sensor/sensor.h>\nint main() { sensor_poll(); }\n');
  write('CMakeLists.txt', original.replace('add_subdirectory(libs/ring)', 'add_subdirectory(libs/ring)\nadd_subdirectory(libs/sensor)').replace('Station::ring', 'sensor'));
  for (const keyword of ['PRIVATE', 'PUBLIC']) for (const shared of ['OFF', 'ON']) {
    write('libs/sensor/CMakeLists.txt', `add_library(sensor src/sensor.cpp)\ntarget_include_directories(sensor PUBLIC include)\ntarget_link_libraries(sensor ${keyword} ring)\n`);
    const dir = `chain-${keyword}-${shared}`;
    configure(dir, [`-DBUILD_SHARED_LIBS=${shared}`]);
    const lines = run('cmake', ['--build', dir, '--verbose']).split('\n');
    assert.equal(/RING_CAPACITY=32.*libs\/ring\/include/.test(lines.find((line) => line.endsWith('main.cpp'))), keyword === 'PUBLIC');
    assert.equal(/libring\./.test(lines.find((line) => / -o station /.test(line))), keyword === 'PUBLIC' || shared === 'OFF');
  }
  // Without the option, the cached choice stays.
  configure('chain-PUBLIC-ON');
  assert.match(run('cmake', ['--build', 'chain-PUBLIC-ON', '--verbose', '--clean-first']), /-o libs\/ring\/libring\.(dylib|so)/);
  // Static cycles link twice, shared cycles stop.
  write('libs/ring/CMakeLists.txt', withKeyword('PUBLIC').replace(' STATIC', '') + 'target_link_libraries(ring PRIVATE sensor)\n');
  configure('cycle', ['-DBUILD_SHARED_LIBS=OFF']);
  assert.match(run('cmake', ['--build', 'cycle', '--verbose']), /(libs\/\w+\/lib(ring|sensor)\.a\s+){4}/);
  run('cmake', ['-S', '.', '-B', 'cycle-shared', '-G', 'Ninja', '-DBUILD_SHARED_LIBS=ON'], { fail: /strongly connected component/ });
  // Names and signatures.
  write('libs/ring/CMakeLists.txt', ring);
  write('src/main.cpp', mainSource);
  write('CMakeLists.txt', original.replace('Station::ring', 'Station::rnig'));
  run('cmake', ['-S', '.', '-B', 'typo-alias', '-G', 'Ninja'], { fail: /Station::rnig\s+but the target was not found/ });
  write('src/main.cpp', 'int main() {}\n');
  write('CMakeLists.txt', original.replace('Station::ring', 'rnig'));
  configure('typo-plain');
  run('cmake', ['--build', 'typo-plain'], { fail: /rnig.*not found|cannot find -lrnig/ });
  write('CMakeLists.txt', original.replace('PRIVATE Station::ring', 'ring') + 'target_link_libraries(station PRIVATE ring)\n');
  run('cmake', ['-S', '.', '-B', 'mixed', '-G', 'Ninja'], { fail: /plain signature.*already been used/s });
  // $<TARGET_OBJECTS> carries objects only.
  write('CMakeLists.txt', 'cmake_minimum_required(VERSION 3.25)\nproject(objects LANGUAGES CXX)\nadd_library(common OBJECT src/main.cpp)\ntarget_compile_definitions(common PUBLIC FROM_COMMON)\nadd_executable(linked empty.cpp)\ntarget_link_libraries(linked PRIVATE common)\nadd_executable(listed other.cpp $<TARGET_OBJECTS:common>)\n');
  write('empty.cpp', '\n');
  write('other.cpp', '\n');
  configure('objects');
  const objects = run('cmake', ['--build', 'objects', '--verbose']).split('\n');
  assert.match(objects.find((line) => line.endsWith('empty.cpp')), /FROM_COMMON/);
  assert.doesNotMatch(objects.find((line) => line.endsWith('other.cpp')), /FROM_COMMON/);
}
if (chapter === '04') {
  configure('build', ['-DENABLE_FEATURE_Y=OFF', '-DBACKEND=cpu']);
  assert.match(readFileSync(join(work, 'build/config.h'), 'utf8'), /#define ENABLE_FEATURE_Y 0/);
  run('cmake', ['--build', 'build']);
  assert.equal(run(join(work, 'build/app'), []).trim(), 'Y=OFF\nbackend=cpu');
  configure('build', ['-DENABLE_FEATURE_Y=ON', '-DBACKEND=gpu']);
  assert.match(readFileSync(join(work, 'build/config.h'), 'utf8'), /#define ENABLE_FEATURE_Y 1/);
  run('cmake', ['--build', 'build']);
  assert.equal(run(join(work, 'build/app'), []).trim(), 'Y=ON\nbackend=gpu');
  configure('build');
  assert.match(readFileSync(join(work, 'build/CMakeCache.txt'), 'utf8'), /BACKEND:STRING=gpu/);
  run('cmake', ['-S', '.', '-B', 'invalid', '-G', 'Ninja', '-DBACKEND=typo'], { fail: /Unsupported backend: typo/ });
  write('CMakeLists.txt', original + '\noption(YES_ACCEPTED "" yes)\nset(LOCAL_OVERRIDE OFF)\noption(LOCAL_OVERRIDE "" ON)\nif(NOT YES_ACCEPTED OR LOCAL_OVERRIDE)\nmessage(FATAL_ERROR "option semantics differ")\nendif()\nget_property(HAS_CACHE CACHE LOCAL_OVERRIDE PROPERTY TYPE SET)\nif(HAS_CACHE)\nmessage(FATAL_ERROR "CMP0077 NEW must not create cache here")\nendif()\n');
  configure('option-semantics');
}
if (chapter === '05') {
  const appSource = readFileSync(join(work, 'app/CMakeLists.txt'), 'utf8');
  const prefix = (version) => join(work, 'opt', `thermo-${version}`);
  for (const version of ['1.2.0', '2.0.0']) {
    run('cmake', ['-S', 'thermo', '-B', `build-thermo-${version}`, '-G', 'Ninja', `-DTHERMO_VERSION=${version}`]);
    run('cmake', ['--install', `build-thermo-${version}`, '--prefix', prefix(version)]);
  }
  const app = (dir, args, options) => run('cmake', ['-S', 'app', '-B', dir, '-G', 'Ninja', ...args], options);
  const uses = (dir, version) => {
    run('cmake', ['--build', dir]);
    assert.equal(run(join(work, dir, 'station'), []).trim(), `thermo ${version}: 25 C = 77 F`);
  };
  const path = (...versions) => `-DCMAKE_PREFIX_PATH=${versions.map(prefix).join(';')}`;
  const failure = app('build', [], { fail: /By not providing "Findthermo\.cmake"/ });
  const quoted = source.match(/^CMake Error at CMakeLists\.txt:4[\s\S]*?installed\.$/m)[0];
  assert.ok(failure.includes(quoted), 'The quoted error must match');
  app('build', [path('1.2.0')]);
  uses('build', '1.2.0');
  // The cached answer hides the new path until it is dropped.
  assert.match(app('build', [path('2.0.0')]), /not used by the project:\s+CMAKE_PREFIX_PATH/);
  uses('build', '1.2.0');
  app('build', ['-Uthermo_DIR', path('2.0.0')]);
  uses('build', '2.0.0');
  app('fresh', [path('1.2.0')]);
  app('fresh', ['--fresh', path('2.0.0')]);
  uses('fresh', '2.0.0');
  app('root', [path('2.0.0'), `-Dthermo_ROOT=${prefix('1.2.0')}`]);
  uses('root', '1.2.0');
  app('dir', [`-Dthermo_ROOT=${prefix('1.2.0')}`, `-Dthermo_DIR=${prefix('2.0.0')}/lib/cmake/thermo`]);
  uses('dir', '2.0.0');
  // Version requests, in the order of the table.
  for (const [index, [request, version]] of [['', '1.2.0'], ['1.0 ', '1.2.0'], ['2.0 ', '2.0.0'], ['3 ', null], ['2.0 EXACT ', null], ['1.0...<2 ', '1.2.0'], ['1.0...<3 ', null]].entries()) {
    write('app/CMakeLists.txt', appSource.replace('(thermo REQUIRED)', `(thermo ${request}REQUIRED)`));
    if (version) { app(`request-${index}`, [path('1.2.0', '2.0.0')]); uses(`request-${index}`, version); }
    else app(`request-${index}`, [path('1.2.0', '2.0.0')], { fail: /considered but not accepted/ });
  }
  // A version request looks past a cached answer that does not satisfy it.
  write('app/CMakeLists.txt', appSource);
  app('recheck', [path('1.2.0')]);
  write('app/CMakeLists.txt', appSource.replace('(thermo REQUIRED)', '(thermo 2.0 REQUIRED)'));
  app('recheck', [path('2.0.0')]);
  uses('recheck', '2.0.0');
  // The package decides: AnyNewerVersion accepts the range that SameMajorVersion rejects.
  write('newer/CMakeLists.txt', readFileSync(join(work, 'thermo/CMakeLists.txt'), 'utf8').replace('SameMajorVersion', 'AnyNewerVersion'));
  write('newer/include/thermo.h', readFileSync(join(work, 'thermo/include/thermo.h'), 'utf8'));
  run('cmake', ['-S', 'newer', '-B', 'build-newer', '-G', 'Ninja']);
  run('cmake', ['--install', 'build-newer', '--prefix', prefix('newer')]);
  write('app/CMakeLists.txt', appSource.replace('(thermo REQUIRED)', '(thermo 1.0...<3 REQUIRED)'));
  app('newer-range', [path('newer')]);
  // A Find module inside the project wins over the Config package.
  write('app/cmake/Findthermo.cmake', readFileSync(join(work, 'Findthermo.cmake'), 'utf8'));
  const withModule = appSource.replace('find_package(', 'list(APPEND CMAKE_MODULE_PATH "${PROJECT_SOURCE_DIR}/cmake")\nfind_package(');
  write('app/CMakeLists.txt', withModule);
  assert.match(app('module', ['--debug-find-pkg=thermo', path('2.0.0')]), /at CMakeLists\.txt:5[\s\S]*The file was found at\s+\S+app\/cmake\/Findthermo\.cmake/);
  uses('module', '0.9.0');
  assert.doesNotMatch(readFileSync(join(work, 'module/CMakeCache.txt'), 'utf8'), /thermo_DIR/);
  app('prefer', [path('2.0.0'), '-DCMAKE_FIND_PACKAGE_PREFER_CONFIG=ON']);
  uses('prefer', '2.0.0');
  write('app/CMakeLists.txt', withModule.replace('(thermo REQUIRED)', '(thermo 2.0 CONFIG REQUIRED)'));
  app('forced', [path('2.0.0')]);
  uses('forced', '2.0.0');
  write('app/CMakeLists.txt', appSource.replace(' REQUIRED', ''));
  app('optional', [], { fail: /but the target was not found/ });
  // FetchContent with FIND_PACKAGE_ARGS, in the order of the table.
  const fetchSource = readFileSync(join(work, 'app-fetch/CMakeLists.txt'), 'utf8');
  for (const [index, [request, args, version]] of [['', [path('1.2.0')], '1.2.0'], ['', [], '2.0.0'], [' 2.0', [path('1.2.0')], '2.0.0'], [' 2.0', [path('2.0.0')], '2.0.0'], ['', [path('1.2.0'), '-DFETCHCONTENT_TRY_FIND_PACKAGE_MODE=NEVER'], '2.0.0']].entries()) {
    write('app-fetch/CMakeLists.txt', fetchSource.replace('FIND_PACKAGE_ARGS', `FIND_PACKAGE_ARGS${request}`));
    run('cmake', ['-S', 'app-fetch', '-B', `fetch-${index}`, '-G', 'Ninja', ...args]);
    uses(`fetch-${index}`, version);
    const installed = /thermo_DIR:PATH=/.test(readFileSync(join(work, `fetch-${index}`, 'CMakeCache.txt'), 'utf8'));
    assert.equal(installed, index === 0 || index === 3);
  }
}
if (chapter === '06') {
  configure('build');
  const order = run('ctest', ['--test-dir', 'build', '-R', '^Order', '-V'], { fail: /OrderFirst.*Failed/s });
  assert.match(order, /ORDER_NEXT_RAN/);
  run('ctest', ['--test-dir', 'build', '-R', '^Fixture', '-V']);
  configure('build', ['-DFAIL_SETUP=ON']);
  const failure = run('ctest', ['--test-dir', 'build', '-R', '^Fixture', '-V'], { fail: /FixtureBody.*Not Run/s });
  assert.doesNotMatch(failure, /^\d+: FIXTURE_BODY_RAN$/m);
  assert.match(failure, /FIXTURE_CLEANUP_RAN/);
}
if (chapter === '07') {
  configure('build', ['-DCMAKE_BUILD_TYPE=Release']);
  run('cmake', ['--build', 'build']);
  run('cmake', ['--install', 'build', '--prefix', join(work, 'stage')]);
  function consumer(dir, prefix) {
    run('cmake', ['-S', 'consumer', '-B', dir, '-G', 'Ninja', `-DCMAKE_PREFIX_PATH=${prefix}`]);
    run('cmake', ['--build', dir]);
    assert.equal(run(join(work, dir, 'app'), []).trim(), 'answer=42');
  }
  consumer('consumer-build', join(work, 'stage'));
  renameSync(join(work, 'stage'), join(work, 'relocated-stage'));
  consumer('consumer-relocated', join(work, 'relocated-stage'));
  const consumerText = readFileSync(join(work, 'consumer/CMakeLists.txt'), 'utf8');
  write('consumer/CMakeLists.txt', consumerText.replace('MyLib 1.0', 'MyLib 1.9'));
  run('cmake', ['-S', 'consumer', '-B', 'too-new', '-G', 'Ninja', `-DCMAKE_PREFIX_PATH=${join(work, 'relocated-stage')}`], { fail: /not compatible|version: 1.9/s });
  run('cpack', ['--config', 'build/CPackConfig.cmake', '-G', 'TGZ', '-B', 'packages']);
  const archive = readdirSync(join(work, 'packages')).find((name) => name.endsWith('.tar.gz'));
  assert.ok(archive, 'TGZ archive must exist');
  const listing = run('cmake', ['-E', 'tar', 'tf', join(work, 'packages', archive)]);
  for (const pattern of [/mylib\/api.hpp/, /libmylib.a/, /MyLibConfig.cmake/, /MyLibConfigVersion.cmake/, /MyLibTargets.cmake/]) assert.match(listing, pattern);
}
if (chapter === '08') {
  assert.match(configure('build'), /top=ON; tests=ON/);
  run('cmake', ['--build', 'build', '--verbose']);
  run('ctest', ['--test-dir', 'build', '--output-on-failure']);
  const nested = run('cmake', ['-S', 'parent', '-B', 'parent-build', '-G', 'Ninja']);
  assert.match(nested, /top=OFF; tests=OFF/);
  run('cmake', ['--build', 'parent-build', '--verbose']);
  assert.match(run('ctest', ['--test-dir', 'parent-build', '-N']), /Total Tests: 0/);
  assert.match(run('cmake', ['-S', 'parent', '-B', 'parent-tests', '-G', 'Ninja', '-DCHECKLIST_BUILD_TESTS=ON']), /top=OFF; tests=ON/);
  run('cmake', ['--build', 'parent-tests']);
  run('ctest', ['--test-dir', 'parent-tests', '--output-on-failure']);
}
if (chapter === '09') {
  assert.match(run('cmake', ['--list-presets']), /personal/);
  run('cmake', ['--preset', 'debug']);
  assert.match(run('cmake', ['--build', '--preset', 'debug']), /Generating version.hpp/);
  assert.equal(run(join(work, 'build/debug/app'), []).trim(), 'version=1.0.0');
  assert.doesNotMatch(run('cmake', ['--build', '--preset', 'debug']), /Generating version.hpp/);
  for (let attempt = 0; attempt < 2; attempt++) assert.match(run('cmake', ['--build', 'build/debug', '--target', 'ping']), /PING/);
  run('cmake', ['--preset', 'personal']);
  run('cmake', ['--build', '--preset', 'personal']);
  assert.equal(run(join(work, 'build/personal/app'), []).trim(), 'version=1.0.0');
  write('version.hpp.in', readFileSync(join(work, 'version.hpp.in'), 'utf8').replace('1.0.0', '2.0.0'));
  assert.match(run('cmake', ['--build', '--preset', 'debug']), /Generating version.hpp/);
  assert.equal(run(join(work, 'build/debug/app'), []).trim(), 'version=2.0.0');
  const user = JSON.parse(readFileSync(join(work, 'CMakeUserPresets.json'), 'utf8'));
  user.configurePresets[0].name = 'debug';
  write('CMakeUserPresets.json', JSON.stringify(user));
  run('cmake', ['--list-presets'], { fail: /Duplicate preset/ });
}
console.log(`PASS chapter ${chapter}: article examples and negative controls`);
