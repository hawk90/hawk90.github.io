import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
const work = mkdtempSync(join(tmpdir(), 'build-system-contracts-'));
function put(name, body) { const path = join(work, name); mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, body); }
function run(command, args, failure) {
  const r = spawnSync(command, args, { cwd: work, encoding: 'utf8', timeout: 60000 });
  const output = (r.stdout ?? '') + (r.stderr ?? '');
  console.log('$', command, ...args, '\n', output, '\nstatus=', r.status, 'signal=', r.signal);
  assert.ifError(r.error); assert.equal(r.signal, null);
  if (failure) { assert.notEqual(r.status, 0); assert.match(output, failure); } else assert.equal(r.status, 0);
  return output;
}
console.log('Workspace:', work); run('cmake', ['--version']);
put('toolchain.cmake', 'set(TOOL_REV 1 CACHE INTERNAL "test revision")\n');
put('main.cpp', '#include <cstdio>\nint main(){printf("revision=%d\\n",TOOL_REV);}\n');
put('CMakeLists.txt', `cmake_minimum_required(VERSION 3.25)
project(ToolchainInput LANGUAGES CXX)
add_executable(app main.cpp)
target_compile_definitions(app PRIVATE TOOL_REV=\${TOOL_REV})
`);
run('cmake', ['-S', '.', '-B', 'build', '-G', 'Ninja', '-DCMAKE_TOOLCHAIN_FILE=' + join(work, 'toolchain.cmake')]);
run('cmake', ['--build', 'build']); assert.match(run(join(work, 'build/app'), []), /revision=1/);
put('toolchain.cmake', 'set(TOOL_REV 2 CACHE INTERNAL "test revision")\n');
assert.match(run('cmake', ['--build', 'build']), /Re-running CMake/);
assert.match(run(join(work, 'build/app'), []), /revision=2/);
put('scope.cmake', `cmake_minimum_required(VERSION 3.25)
set(V before CACHE STRING "")
set(V ignored CACHE STRING "")
if(NOT V STREQUAL "before")
 message(FATAL_ERROR "ordinary cache overwrote value")
endif()
set(V after CACHE INTERNAL "")
if(NOT V STREQUAL "after")
 message(FATAL_ERROR "INTERNAL must imply FORCE")
endif()
`); run('cmake', ['-P', 'scope.cmake']);
put('probe/CMakeLists.txt', `cmake_minimum_required(VERSION 3.25)
project(Probe LANGUAGES CXX)
include(CheckCXXSourceCompiles)
check_cxx_source_compiles("static_assert(__cplusplus >= 201703L, \\\"C++17 required\\\"); int main(){}" HAS_CXX17)
file(WRITE "\${CMAKE_BINARY_DIR}/result" "\${HAS_CXX17}")
`);
// CMake's quoted source needs literal C++ quotes after parsing.
put('probe/CMakeLists.txt', readFileSync(join(work, 'probe/CMakeLists.txt'), 'utf8').replaceAll('\\\"', '\\"'));
run('cmake', ['-S', 'probe', '-B', 'probe-cache', '-G', 'Ninja', '-DCMAKE_CXX_STANDARD=17']);
assert.equal(readFileSync(join(work, 'probe-cache/result'), 'utf8'), '1');
run('cmake', ['-S', 'probe', '-B', 'probe-cache', '-DCMAKE_CXX_STANDARD=11']);
assert.equal(readFileSync(join(work, 'probe-cache/result'), 'utf8'), '1');
run('cmake', ['-S', 'probe', '-B', 'probe-cache', '-U', 'HAS_CXX17']);
assert.equal(readFileSync(join(work, 'probe-cache/result'), 'utf8'), '');
put('ctest/CMakeLists.txt', `cmake_minimum_required(VERSION 3.25)
project(CTestExit LANGUAGES C)
enable_testing()
add_executable(exit-probe exit.c)
add_test(NAME Ordinary COMMAND exit-probe ordinary)
set_tests_properties(Ordinary PROPERTIES WILL_FAIL TRUE)
add_test(NAME Signal COMMAND exit-probe signal)
set_tests_properties(Signal PROPERTIES WILL_FAIL TRUE)
add_test(NAME Regex COMMAND exit-probe ordinary)
set_tests_properties(Regex PROPERTIES PASS_REGULAR_EXPRESSION EXPECTED_OUTPUT)
`);
put('ctest/exit.c', '#include <stdlib.h>\n#include <stdio.h>\n#include <string.h>\nint main(int n,char**v){if(n>1&&!strcmp(v[1],"signal"))abort();puts("EXPECTED_OUTPUT");return 7;}\n');
run('cmake', ['-S', 'ctest', '-B', 'ctest-build', '-G', 'Ninja']); run('cmake', ['--build', 'ctest-build']);
run('ctest', ['--test-dir', 'ctest-build', '-R', '^Ordinary$', '--output-on-failure']);
run('ctest', ['--test-dir', 'ctest-build', '-R', '^Regex$', '--output-on-failure']);
run('ctest', ['--test-dir', 'ctest-build', '-R', '^Signal$', '--output-on-failure'], /Subprocess aborted|Exception|Failed/);
put('version.cmake', `cmake_minimum_required(VERSION 3.25)
include(CMakePackageConfigHelpers)
write_basic_package_version_file("\${CMAKE_CURRENT_BINARY_DIR}/Version.cmake" VERSION 1.2.3 COMPATIBILITY SameMajorVersion)
set(PACKAGE_FIND_VERSION 1.2.0)
set(PACKAGE_FIND_VERSION_MAJOR 1)
include("\${CMAKE_CURRENT_BINARY_DIR}/Version.cmake")
if(NOT PACKAGE_VERSION_COMPATIBLE OR PACKAGE_VERSION_EXACT)
 message(FATAL_ERROR "minimum differs from exact")
endif()
`); run('cmake', ['-P', 'version.cmake']);
console.log('PASS: toolchain input regeneration, cache INTERNAL and probe invalidation, CTest exit/signal/regex and version compatibility contracts');
