---
title: "CMake 테스트와 CTest — add_test·테스트 fixture·리포트"
slug: "tools/build/cmake/chapter06-testing"
date: 2026-06-02T09:06:00
description: "ctest가 초록인데 버그가 남은 온도 변환 라이브러리를 따라가며, 등록 0개·빠진 assert·옛 실행 파일·건너뛴 테스트를 가려냅니다. Google Test, fixture, JUnit 리포트 검사까지 실제 출력으로 확인합니다."
tags: [cmake, build, cpp, testing, ctest]
series: "CMake"
seriesOrder: 6
draft: false
topics: ["tools", "tools/build"]
---

온도 센서 라이브러리에 테스트를 붙였습니다. 변경할 때마다 빌드와 테스트를 자동으로 돌리는 CI(Continuous Integration)에서 `ctest`는 종료 코드 0으로 끝나고 화면은 초록색입니다. 그런데 영하 25도가 231도로 표시된다는 신고가 들어옵니다. 그 값을 확인하는 테스트가 분명히 있는데도 그렇습니다. **통과했다는 테스트는 정말 돌았을까요?**

CTest는 CMake에 들어 있는 테스트 실행기입니다. 등록된 명령을 하나씩 실행하고, 종료 코드를 모아 결과를 냅니다. 그 앞뒤에는 등록·빌드·실행이라는 단계가 있고, 단계마다 테스트가 조용히 사라지는 길이 있습니다.

![등록, 빌드, 실행, 판정 순서로 이어지는 CTest 흐름. 등록에서는 테스트가 0개일 수 있고, 빌드에서는 실패 뒤 옛 파일이 남을 수 있고, 실행에서는 assert가 빠지거나 스스로 건너뛸 수 있는데도 종료 코드는 0이다](/images/blog/cmake/diagrams/ch06-ctest-flow.svg)

아래쪽 붉은 상자에 적은 것이 이 장에서 하나씩 만날 네 경우입니다. 어느 경우든 `ctest`의 종료 코드는 0입니다. 본문은 버그를 쫓는 순서대로 등록, 실행, 빌드, 건너뜀을 봅니다.

실행 환경은 CMake/CTest 4.5.2, Ninja 1.13.2, macOS 27.2.1, AppleClang 21입니다. 출력의 긴 경로는 `...`로 줄였습니다. CTest 4.3까지는 마지막 요약 줄이 `100% tests passed, 0 tests failed out of 1`처럼 나옵니다. 모두 통과했을 때 실패 개수를 빼는 표기는 4.4부터입니다.

## 테스트 하나를 등록한다

라이브러리 `thermo`는 온도 센서가 주는 12비트 값을 0.01도 단위의 정수로 바꿉니다. 한 단계가 0.0625도이고, 맨 위 비트(비트 11)는 부호입니다. 처음 쓴 코드는 부호를 잊었습니다.

```cpp title="include/thermo.hpp"
#pragma once
// Convert a 12-bit reading (0.0625 degC per step) to 1/100 degC.
int centi_from_raw(unsigned raw);
```

```cpp title="src/thermo.cpp"
#include "thermo.hpp"

int centi_from_raw(unsigned raw) {
    return static_cast<int>(raw) * 25 / 4;  // bug: bit 11 is the sign
}
```

테스트는 25도와 영하 25도를 확인합니다. 영하 25도는 -400단계이고, 12비트로 적으면 4096에서 400을 뺀 `0xE70`입니다. 두 번째 줄이 버그를 잡아야 합니다.

```cpp title="tests/test_raw.cpp"
#include <cassert>
#include "thermo.hpp"

int main() {
    assert(centi_from_raw(0x190) == 2500);   //  25.00 degC
    assert(centi_from_raw(0xE70) == -2500);  // -25.00 degC
}
```

`add_test()`로 이 실행 파일을 등록합니다. `COMMAND`에 타겟 이름을 쓰면 CMake가 빌드된 파일의 경로로 바꿔 줍니다.

```cmake title="tests/CMakeLists.txt"
enable_testing()
add_executable(test_raw test_raw.cpp)
target_link_libraries(test_raw PRIVATE thermo)
add_test(NAME raw COMMAND test_raw)
```

```cmake title="CMakeLists.txt"
cmake_minimum_required(VERSION 3.25)
project(thermo LANGUAGES CXX)

add_library(thermo src/thermo.cpp)
target_include_directories(thermo PUBLIC include)
add_subdirectory(tests)
```

CI와 같은 Release 설정으로 빌드하고 돌립니다.

```bash
cmake -S . -B build -G Ninja -DCMAKE_BUILD_TYPE=Release
cmake --build build
ctest --test-dir build; echo "exit $?"
```

## 등록: 테스트가 0개여도 성공이다

첫 결과입니다.

```text
Test project .../thermo/build
No tests were found!!!
exit 0
```

느낌표가 세 개나 붙었지만 종료 코드는 0입니다. CI는 종료 코드만 보므로 이 단계를 성공으로 칩니다.

원인은 `enable_testing()`의 자리입니다. `ctest`는 빌드 폴더 맨 위의 `CTestTestfile.cmake`를 읽고 하위 폴더로 내려갑니다. 이 파일은 `enable_testing()`을 부른 폴더와 그 아래에만 생깁니다. `tests/`에서 부르면 맨 위에는 파일이 없습니다. 최상위 `CMakeLists.txt`로 옮기고 `tests/`의 것은 지웁니다.

```cmake
enable_testing()          # before add_subdirectory()
add_subdirectory(tests)
```

자리를 고쳐도 같은 일은 또 생깁니다. 라벨 이름에 오타를 내서 `ctest -L uint`로 부르면 고른 테스트가 0개이고, 이때도 종료 코드는 0입니다. 그래서 CI에서는 0개를 실패로 바꾸는 옵션을 늘 붙입니다.

```text
$ ctest --test-dir build --no-tests=error; echo "exit $?"
No tests were found!!!
Errors while running CTest
...
exit 8
```

### `BUILD_TESTING`이 켜고 끄는 것

테스트를 선택해서 빌드하려고 다음처럼 쓰는 프로젝트가 많습니다.

```cmake
include(CTest)
if(BUILD_TESTING)
    add_subdirectory(tests)
endif()
```

`include(CTest)`는 `BUILD_TESTING`이라는 옵션을 기본값 `ON`으로 만들고, 켜져 있으면 `enable_testing()`까지 부릅니다. `-DBUILD_TESTING=OFF`로 구성하면 테스트 타겟도 등록도 없어지고, `ctest`는 앞에서 본 `No tests were found!!!`와 종료 코드 0을 냅니다.

이 이름은 모든 프로젝트가 함께 씁니다. 내 라이브러리를 `add_subdirectory()`로 가져간 프로젝트가 자기 테스트를 켜면 내 테스트도 같이 켜집니다. 남이 가져다 쓸 라이브러리라면 `THERMO_BUILD_TESTS`처럼 접두사를 붙인 옵션을 쓰고, 기본값을 `${PROJECT_IS_TOP_LEVEL}`로 둡니다. 직접 빌드할 때는 켜지고, 하위 프로젝트로 들어가면 꺼집니다. 자세한 구성은 [Ch 8](/blog/tools/build/cmake/chapter08-best-practices)에서 다룹니다.

## 실행: 돌았지만 아무것도 확인하지 않았다

`enable_testing()`을 옮기고 새로 빌드하면 테스트가 보입니다.

```text
    Start 1: raw
1/1 Test #1: raw ..............................   Passed    0.37 sec

100% tests passed out of 1
```

이번에는 정말로 돌았습니다. 그런데 버그가 있는 코드가 통과했습니다. 같은 소스를 Debug로 빌드하면 결과가 다릅니다.

```text
1/1 Test #1: raw ..............................Subprocess aborted***Exception:   0.33 sec
Assertion failed: (centi_from_raw(0xE70) == -2500), function main, file test_raw.cpp, line 6.

0% tests passed, 1 tests failed out of 1
```

CMake의 Release 설정은 GCC와 Clang에 `-DNDEBUG`를 넘깁니다. 표준 `assert`는 이 매크로가 있으면 빈 문장이 됩니다. 테스트 실행 파일은 아무 비교도 하지 않고 0을 돌려주었고, CTest는 0을 통과로 읽었습니다. CTest가 아는 것은 종료 코드뿐입니다.

그래서 테스트에는 빌드 설정과 상관없이 남는 확인 함수를 씁니다. 테스트 프레임워크가 주는 것이 바로 그것입니다.

### Google Test로 바꾸기

Google Test(이하 GTest)의 `EXPECT_EQ`는 `NDEBUG`와 상관없이 비교하고, 실패하면 두 값을 함께 보여 줍니다. 세 번째 테스트는 실제 보드가 있어야 하는 것으로, 포트가 주어지지 않으면 스스로 건너뜁니다. 보드에서 읽는 코드는 이 글의 범위가 아니라서, 포트를 주면 일부러 실패하게 두었습니다.

```cpp title="tests/test_raw.cpp"
#include <cstdlib>
#include <gtest/gtest.h>
#include "thermo.hpp"

TEST(Raw, Positive) { EXPECT_EQ(centi_from_raw(0x190), 2500); }    //  25.00 degC
TEST(Raw, Negative) { EXPECT_EQ(centi_from_raw(0xE70), -2500); }   // -25.00 degC

TEST(Board, ReadsRoomTemperature) {
    if (std::getenv("THERMO_PORT") == nullptr) GTEST_SKIP() << "THERMO_PORT is not set";
    FAIL() << "not implemented";
}
```

GTest는 [Ch 5](/blog/tools/build/cmake/chapter05-find-package)의 FetchContent로 가져옵니다. `gtest_main`은 `main()`을 대신 제공합니다.

```cmake title="tests/CMakeLists.txt"
include(FetchContent)
FetchContent_Declare(googletest
    GIT_REPOSITORY https://github.com/google/googletest.git
    GIT_TAG        v1.15.2)
FetchContent_MakeAvailable(googletest)
include(GoogleTest)

add_executable(test_raw test_raw.cpp)
target_link_libraries(test_raw PRIVATE thermo GTest::gtest_main)
gtest_discover_tests(test_raw)
```

```cmake title="CMakeLists.txt"
cmake_minimum_required(VERSION 3.25)
project(thermo LANGUAGES CXX)
set(CMAKE_CXX_STANDARD 17)

add_library(thermo src/thermo.cpp)
target_include_directories(thermo PUBLIC include)
enable_testing()
add_subdirectory(tests)
```

앞의 세 명령을 그대로 다시 돌리면, Release인데도 이번에는 잡힙니다. 실패한 테스트의 출력까지 보려고 `--output-on-failure`를 붙였습니다.

```text
1/3 Test #1: Raw.Positive .....................   Passed    0.00 sec
2/3 Test #2: Raw.Negative .....................***Failed    0.01 sec
...
.../tests/test_raw.cpp:6: Failure
Expected equality of these values:
  centi_from_raw(0xE70)
    Which is: 23100
  -2500
...
3/3 Test #3: Board.ReadsRoomTemperature .......***Skipped   0.00 sec

67% tests passed, 1 tests failed out of 3
```

23100은 231.00도입니다. 신고받은 값과 같습니다.

`add_test()` 대신 쓴 `gtest_discover_tests()`는 빌드가 끝난 직후 실행 파일을 `--gtest_list_tests`로 돌려 `TEST`마다 CTest 항목을 만듭니다. 그래서 실행 파일이 하나인데 항목은 셋입니다. 실패한 이름이 바로 보이고, 하나만 골라 돌릴 수도 있습니다. 같은 실행 파일을 `add_test()` 하나로 등록하면 `Passed` 한 줄만 나옵니다. 셋 가운데 하나를 건너뛰어도 실행 파일의 종료 코드는 0이라서, 건너뛴 것이 보이지 않습니다.

목록을 만드는 데 5초가 넘으면 빌드가 실패하므로 `DISCOVERY_TIMEOUT`으로 늘립니다. 테스트가 상대 경로로 파일을 읽는다면 `WORKING_DIRECTORY`로 시작 폴더를 정합니다.

실행 파일을 PC에서 돌릴 수 없는 교차 컴파일(cross compile, 다른 CPU용으로 빌드하는 것)에서는 이 목록 만들기부터 막힙니다. 툴체인 파일에 `CMAKE_CROSSCOMPILING_EMULATOR`를 지정하거나, `DISCOVERY_MODE PRE_TEST`로 목록 만들기를 `ctest` 실행 때로 미룹니다. 뒤의 방법도 `ctest`를 돌리는 곳에서 그 파일이 실행될 수 있어야 합니다.

> **Windows 메모**: 예전 예제에 자주 나오는 `gtest_force_shared_crt`는 `cmake_minimum_required`가 3.15보다 낮은 프로젝트에서 런타임 라이브러리가 어긋나는 것을 막는 옵션입니다. 이 장처럼 3.25를 요구하면 CMake가 런타임을 `MSVC_RUNTIME_LIBRARY` 속성으로 정하므로 필요하지 않습니다.

## 빌드: 옛 실행 파일이 통과한다

부호를 처리하도록 고칩니다. 비트 11이 켜져 있으면 0x1000을 뺍니다.

```cpp title="src/thermo.cpp"
#include "thermo.hpp"

int centi_from_raw(unsigned raw) {
    const int value = (raw & 0x800) ? static_cast<int>(raw) - 0x1000 : static_cast<int>(raw);
    return value * 25 / 4;
}
```

고친 뒤 `ctest`만 다시 돌리면 `Raw.Negative`는 여전히 실패합니다. `ctest`는 빌드하지 않기 때문입니다. 이 방향은 금방 눈치챕니다. 위험한 쪽은 반대입니다. 빌드해서 통과한 다음 소스를 망가뜨려 보았습니다.

```text
$ echo 'int x = ;' >> src/thermo.cpp
$ cmake --build build > /dev/null; echo "build exit $?"
build exit 1
$ ctest --test-dir build | grep passed
100% tests passed out of 3
```

컴파일도 안 되는 소스인데 테스트는 100% 통과합니다. 지난번에 만든 실행 파일이 그대로 남아 있어서입니다. `cmake --build build --target test`도 마찬가지로 테스트만 돌리고 다시 빌드하지 않습니다. CMake 3.29부터는 `CMAKE_SKIP_TEST_ALL_DEPENDENCY`를 `FALSE`로 두면 먼저 빌드하게 할 수 있습니다.

두 명령을 `&&`로 묶으면 빌드가 실패했을 때 `ctest`까지 가지 않습니다.

```bash
cmake --build build && ctest --test-dir build --output-on-failure --no-tests=error
```

빌드 폴더를 지우고 시작한 CI라면 옛 파일이 없습니다. 이때 GTest 항목은 `test_raw_NOT_BUILT`라는 이름으로 실패하고 종료 코드는 8입니다. 빌드 폴더를 캐시해 두는 CI에서는 옛 파일이 남아 있을 수 있습니다.

## 건너뜀: 100%라는 글자 속의 빈칸

망가뜨린 줄을 지우고 제대로 빌드하면 이렇게 끝납니다.

```text
1/3 Test #1: Raw.Positive .....................   Passed    0.00 sec
2/3 Test #2: Raw.Negative .....................   Passed    0.01 sec
3/3 Test #3: Board.ReadsRoomTemperature .......***Skipped   0.00 sec

100% tests passed out of 3

The following tests did not run:
	  3 - Board.ReadsRoomTemperature (Skipped)
```

셋 중 둘만 돌았는데 "3개 중 100% 통과"입니다. 종료 코드도 0입니다. `--no-tests=error`도 이 경우를 막지 못합니다. 고른 테스트가 하나라도 있으면 모두 건너뛰었어도 0입니다. 개발자 PC에서는 바라던 결과입니다. 그런데 보드를 연결해 둔 시험용 PC에서 환경 변수 이름이 바뀌었다면, 보드 테스트는 몇 달 동안 한 번도 돌지 않으면서 초록색으로 남습니다.

건너뛰기 자체를 막을 수는 없습니다. 대신 **몇 개가 돌았는지, 건너뛰어도 되는 것만 건너뛰었는지** 기계가 확인하게 합니다. CTest는 3.21부터 `--output-junit`으로 결과를 JUnit XML로 씁니다. 여러 CI 도구가 테스트 결과로 읽어 들이는 XML 파일 형식입니다.

```bash
ctest --test-dir build --output-junit junit.xml
```

상대 경로를 주면 파일은 빌드 폴더 안(`build/junit.xml`)에 생깁니다. 필요한 부분만 옮기면 다음과 같습니다.

```xml
<testsuite name="(empty)"
	tests="3"
	failures="0"
	disabled="0"
	skipped="1"
	...>
	<testcase name="Raw.Negative" classname="Raw.Negative" time="0.00622" status="run">
	...
	<testcase name="Board.ReadsRoomTemperature" classname="Board.ReadsRoomTemperature" time="0.004842" status="notrun">
		<skipped message="SKIP_REGULAR_EXPRESSION_MATCHED"/>
```

`status`가 `run`이면 돌아서 통과한 것, `fail`이면 돌아서 실패한 것입니다. `notrun`과 `disabled`는 돌지 않은 것입니다. 이 값으로 검사하는 스크립트입니다. 돌아야 할 최소 개수와, 건너뛰어도 되는 이름을 인자로 받습니다.

```python title="check_junit.py"
#!/usr/bin/env python3
"""Usage: check_junit.py REPORT MIN_RUN [ALLOWED_SKIP...]"""
import sys
import xml.etree.ElementTree as ET

report, min_run, allowed = sys.argv[1], int(sys.argv[2]), set(sys.argv[3:])
cases = ET.parse(report).getroot().findall("testcase")
ran = [c.get("name") for c in cases if c.get("status") in ("run", "fail")]
idle = [c.get("name") for c in cases if c.get("status") not in ("run", "fail")]
unexpected = sorted(name for name in idle if name not in allowed)

print(f"{len(ran)} ran, {len(idle)} did not run")
for name in unexpected:
    print(f"unexpected: {name} did not run")
if len(ran) < min_run:
    print(f"expected at least {min_run} tests to run")
sys.exit(len(ran) < min_run or bool(unexpected))
```

보드가 없는 PC에서는 보드 테스트를 허용 목록에 넣고, 보드가 있는 PC에서는 넣지 않습니다.

```text
$ python3 check_junit.py build/junit.xml 2 Board.ReadsRoomTemperature; echo "exit $?"
2 ran, 1 did not run
exit 0
$ python3 check_junit.py build/junit.xml 2; echo "exit $?"
2 ran, 1 did not run
unexpected: Board.ReadsRoomTemperature did not run
exit 1
```

이름이 같은 테스트가 둘이면 허용 목록이 둘 다 봐주게 됩니다. 실행 파일이 여럿이면 `gtest_discover_tests(test_bench TEST_PREFIX bench.)`처럼 접두사를 붙여 이름을 나눕니다.

이 검사는 `ctest`의 종료 코드를 대신하지 못합니다. 실패한 테스트도 돌기는 한 것이라 `ran`에 들어가고, 스크립트는 0을 돌려줍니다. 또 빌드가 실패해 `ctest`까지 가지 못하면 지난번 리포트를 읽고 통과합니다. 그래서 리포트를 먼저 지우고, 세 명령이 모두 성공해야 통과로 봅니다.

```bash
rm -f build/junit.xml
cmake --build build &&
    ctest --test-dir build --output-on-failure --no-tests=error --output-junit junit.xml &&
    python3 check_junit.py build/junit.xml 2 Board.ReadsRoomTemperature
```

최소 개수는 `-L`이나 `-R`로 일부만 돌리는 단계마다 다르게 줘야 합니다. 이 스크립트는 "돌았는가"만 봅니다. `assert`가 빠진 첫 테스트처럼 돌기는 했지만 확인하지 않은 경우는 잡지 못합니다. 그건 새 테스트를 쓸 때 **코드를 일부러 틀리게 고쳐 한 번 실패시켜 보는 것**으로 확인합니다.

## 통과의 뜻을 바꾸는 속성

`set_tests_properties()`로 테스트마다 속성을 붙일 수 있습니다. 그중 몇 개는 통과의 기준 자체를 바꿉니다. 프로그램이 `self-test done`을 출력하고 1을 돌려주는, 즉 실패하는 테스트로 확인했습니다.

```cmake
set_tests_properties(selftest PROPERTIES PASS_REGULAR_EXPRESSION "self-test done")
```

결과는 `Passed`입니다. 이 속성을 쓰면 CTest는 출력에 문구가 있는지만 보고, 종료 코드 1은 무시합니다. 끝났다는 문구가 아니라 `0 failures`처럼 성공했을 때만 나오는 문구를 써야 합니다. 종료 코드가 제대로 나오는 프로그램이라면 이 속성을 쓰지 않는 편이 낫습니다.

| 속성 | 하는 일 | 주의할 점 |
|------|---------|-----------|
| `PASS_REGULAR_EXPRESSION` | 출력이 맞으면 통과 | 종료 코드를 무시함. `abort()`로 죽은 경우는 실패로 남음 |
| `FAIL_REGULAR_EXPRESSION` | 출력이 맞으면 실패 | 문구가 바뀌면 조용히 통과함 |
| `WILL_FAIL TRUE` | 0이 아닌 종료를 통과로 봄 | 어떤 이유로 실패했는지는 보지 않음. `abort()`와 시간 초과는 실패로 남음 |
| `SKIP_RETURN_CODE 77` | 이 종료 코드를 건너뜀으로 봄 | 건너뜀은 전체를 실패시키지 않음 |
| `DISABLED TRUE` | 돌리지 않음 | `Not Run (Disabled)`로 표시되고 종료 코드에 영향이 없음 |
| `TIMEOUT 30` | 30초를 넘으면 실패 | 지정하지 않으면 아래 기본값 |

`TIMEOUT`의 기본값은 프로젝트에 따라 다릅니다. `enable_testing()`만 부르면 10000000초라서 사실상 제한이 없고, `include(CTest)`를 부르면 1500초입니다. `ctest -VV`의 `Test timeout computed to be:` 줄에 나옵니다. 멈출 수 있는 테스트에는 직접 지정합니다.

판정과 상관없이 실행 환경을 정하는 속성도 있습니다. `ENVIRONMENT "THERMO_PORT=/dev/ttyUSB0"`은 환경 변수를, `WORKING_DIRECTORY`는 시작 폴더를 정합니다. GTest 항목에는 `gtest_discover_tests(test_raw PROPERTIES TIMEOUT 30)`처럼 한꺼번에 붙입니다.

## 준비가 필요한 테스트

센서 시뮬레이터를 띄워 놓고 읽는 테스트를 생각해 봅니다. 시뮬레이터가 먼저 떠야 하고, 뜨지 않았다면 읽기 테스트는 돌아 봐야 의미가 없습니다. 끝나면 시뮬레이터를 꺼야 합니다. 이 관계를 픽스처(fixture)로 적습니다.

```cmake title="CMakeLists.txt"
cmake_minimum_required(VERSION 3.25)
project(fixture_check LANGUAGES NONE)
option(FAIL_SETUP "Make the setup step fail" OFF)
enable_testing()

add_test(NAME order_first COMMAND "${CMAKE_COMMAND}" -E false)
add_test(NAME order_next COMMAND "${CMAKE_COMMAND}" -E echo ran)
set_tests_properties(order_next PROPERTIES DEPENDS order_first)

if(FAIL_SETUP)
    add_test(NAME start_sim COMMAND "${CMAKE_COMMAND}" -E false)
else()
    add_test(NAME start_sim COMMAND "${CMAKE_COMMAND}" -E sleep 1)
endif()
add_test(NAME read_temp COMMAND "${CMAKE_COMMAND}" -E echo 25.00)
add_test(NAME read_alarm COMMAND "${CMAKE_COMMAND}" -E echo off)
add_test(NAME stop_sim COMMAND "${CMAKE_COMMAND}" -E echo stopped)
set_tests_properties(start_sim PROPERTIES FIXTURES_SETUP sim)
set_tests_properties(read_temp read_alarm PROPERTIES FIXTURES_REQUIRED sim)
set_tests_properties(stop_sim PROPERTIES FIXTURES_CLEANUP sim)
```

실제 시뮬레이터 대신 `cmake -E`의 작은 명령을 넣어, 별도 폴더에서 바로 돌려 볼 수 있습니다. 준비도 하나의 테스트라서 **끝나야** 다음 테스트가 시작됩니다. 시뮬레이터처럼 계속 떠 있는 프로그램은 백그라운드로 띄우고 곧바로 끝나는 스크립트로 감싸고, 정리 단계에서 끕니다. `read_temp` 하나만 골라도 준비와 정리가 따라옵니다.

```text
$ cmake -S . -B build -G Ninja > /dev/null
$ ctest --test-dir build -R read_temp -j4
1/3 Test #3: start_sim ........................   Passed    1.03 sec
2/3 Test #4: read_temp ........................   Passed    0.01 sec
3/3 Test #6: stop_sim .........................   Passed    0.01 sec
```

준비가 실패하면 읽기 테스트는 돌지 않고, 정리는 돕니다. 이때의 `Not Run`은 실패로 셉니다.

```text
$ cmake -S . -B build -DFAIL_SETUP=ON > /dev/null
$ ctest --test-dir build -R read -j4
1/4 Test #3: start_sim ........................***Failed    0.02 sec
Failed test dependencies: start_sim
2/4 Test #4: read_temp ........................***Not Run   0.00 sec
Failed test dependencies: start_sim
3/4 Test #5: read_alarm .......................***Not Run   0.00 sec
4/4 Test #6: stop_sim .........................   Passed    0.01 sec

25% tests passed, 3 tests failed out of 4
```

`DEPENDS`는 비슷해 보이지만 순서만 정합니다. 위 파일의 `order_first`는 늘 실패하는데, `order_next`는 그래도 돌아서 통과합니다. 앞 테스트의 성공이 필요하면 픽스처를 씁니다.

### 같은 파일을 쓰는 테스트

`ctest -j 4`로 동시에 돌리면 시간이 줄지만, 두 테스트가 같은 파일이나 포트를 쓰면 서로 덮어씁니다. 각자 자기 이름을 `result.txt`에 쓰고 0.3초 뒤 다시 읽는 두 테스트를 돌렸습니다.

```text
$ ctest --test-dir build | grep passed
100% tests passed out of 2
$ ctest --test-dir build -j2 --output-on-failure
...
1/2 Test #2: log_B ............................***Failed    0.35 sec
  wrote B, read A
...
```

가장 좋은 해결은 테스트마다 다른 파일을 쓰는 것입니다. 보드의 직렬 포트처럼 나눌 수 없는 자원이면 같은 이름의 잠금을 겁니다.

```cmake
set_tests_properties(log_A log_B PROPERTIES RESOURCE_LOCK result_file)
```

잠금을 건 뒤에는 `-j2`로 세 번 돌려 모두 통과했습니다. 잠금은 이름이 같은 테스트끼리만 겹치지 않게 합니다. 픽스처를 함께 쓰는 것만으로는 이런 보호가 생기지 않습니다. 시간을 재는 테스트처럼 다른 어떤 테스트와도 겹치면 안 되는 것에는 `RUN_SERIAL TRUE`를 붙입니다.

## 필요한 것만 골라 돌리기

테스트가 늘면 변경할 때마다 전부 돌리기 어렵습니다. 라벨을 붙여 묶음을 나눕니다.

```cmake
set_tests_properties(raw PROPERTIES LABELS "unit")
set_tests_properties(bus PROPERTIES LABELS "unit;sim")
set_tests_properties(board PROPERTIES LABELS "hw;slow")
```

`-N`을 붙이면 돌리지 않고 무엇이 골라졌는지만 보여 줍니다. 새 조건을 CI에 넣기 전에 이걸로 확인합니다.

| 명령 | 고른 테스트 |
|------|-------------|
| `ctest -N -L unit` | raw, bus |
| `ctest -N -L 'sim\|hw'` | bus, board |
| `ctest -N -L unit -L sim` | bus (두 조건을 모두 만족) |
| `ctest -N -LE slow` | raw, bus (`slow` 제외) |

이름으로 고를 때는 `-R`, 뺄 때는 `-E`입니다. 값은 정규식이고 일부만 맞아도 고릅니다. 앞의 GTest 예에서 `-R Raw`는 둘을, `-R '^Raw\.Negative$'`는 하나를 골랐습니다.

실패를 쫓을 때 자주 쓰는 옵션은 다음과 같습니다.

| 옵션 | 쓰는 때 |
|------|---------|
| `--output-on-failure` | 실패한 테스트의 출력만 보기 |
| `-V`, `-VV` | 통과한 테스트의 출력과 실행한 명령까지 보기 |
| `--rerun-failed` | 지난번에 실패한 것만 다시 돌리기 |
| `--stop-on-failure` | 첫 실패에서 멈추기 |
| `--repeat until-fail:20` | 가끔 실패하는 테스트를 최대 20번 되풀이하기 |

## Catch2를 쓴다면

Catch2를 쓰는 프로젝트도 모양은 같습니다. 다음은 v3.5.0을 붙인 것으로, 타겟 이름만 다르게 해서 앞의 `thermo`를 확인합니다.

```cmake
FetchContent_Declare(Catch2
    GIT_REPOSITORY https://github.com/catchorg/Catch2.git
    GIT_TAG        v3.5.0)
FetchContent_MakeAvailable(Catch2)
list(APPEND CMAKE_MODULE_PATH "${catch2_SOURCE_DIR}/extras")
include(Catch)

add_executable(test_raw_catch test_raw_catch.cpp)
target_link_libraries(test_raw_catch PRIVATE thermo Catch2::Catch2WithMain)
catch_discover_tests(test_raw_catch)
```

```cpp title="tests/test_raw_catch.cpp"
#include <catch2/catch_test_macros.hpp>
#include "thermo.hpp"

TEST_CASE("raw value is converted", "[raw]") {
    SECTION("positive") { REQUIRE(centi_from_raw(0x190) == 2500); }
    SECTION("negative") { REQUIRE(centi_from_raw(0xE70) == -2500); }
}
```

CTest에는 `raw value is converted` 한 항목만 생깁니다. `SECTION`은 따로 등록되지 않으므로, 개수를 세는 검사에서는 1개로 셉니다. 따로 고르거나 세고 싶은 것은 `TEST_CASE`로 나눕니다. v3.5.0에서는 `SKIP()`으로 건너뛴 테스트가 CTest에 `***Failed`로 나옵니다. `***Skipped`로 나오는 것은 v3.7.1부터입니다.

## 커버리지로 알 수 있는 것과 없는 것

커버리지(coverage)는 테스트가 소스의 어느 줄을 실행했는지 잰 값입니다. GCC와 Clang에서는 `--coverage`를 붙여 빌드합니다. 최적화가 여러 줄을 합치면 줄 단위 숫자를 읽기 어려우므로 `-O0`과 함께, 측정용 빌드 폴더에서만 켭니다.

```cmake
option(THERMO_COVERAGE "Measure line coverage" OFF)
if(THERMO_COVERAGE)
    target_compile_options(thermo PRIVATE --coverage -O0 -g)
    target_link_options(thermo PUBLIC --coverage)
endif()
```

부호 버그가 있던 첫 코드에, 25도 하나만 확인하는 테스트를 붙이고 GCC 16으로 쟀습니다.

```text
$ ctest --test-dir build | grep passed
100% tests passed out of 1
$ cd build/CMakeFiles/thermo.dir/src && gcov-16 thermo.cpp.gcda
Lines executed:100.00% of 2
```

테스트도 통과하고 커버리지도 100%인데 버그는 그대로 있습니다. 실행한 줄을 셀 뿐, 어떤 값을 넣었는지는 모르기 때문입니다. 반대 방향은 믿을 만합니다. 한 번도 실행되지 않은 줄은 `.gcov` 파일에 `#####`로 표시되고, 그 줄을 확인한 테스트는 확실히 없습니다. 커버리지는 빈 곳을 찾는 데 쓰고, 충분하다는 증거로는 쓰지 않습니다.

여러 파일의 결과를 HTML이나 XML로 모을 때는 [gcovr](https://gcovr.com/en/stable/)나 lcov를 씁니다.

## CI에 옮기기

지금까지의 확인을 GitHub Actions 단계로 옮기면 다음과 같습니다.

```yaml
- name: Build
  run: |
    rm -f build/junit.xml
    cmake -S . -B build -G Ninja -DCMAKE_BUILD_TYPE=Release
    cmake --build build
- name: Test
  run: ctest --test-dir build --output-on-failure --no-tests=error --output-junit junit.xml
- name: Check that the tests really ran
  run: python3 check_junit.py build/junit.xml 2 Board.ReadsRoomTemperature
- name: Keep the report
  if: always()
  uses: actions/upload-artifact@v4
  with:
    name: junit
    path: build/junit.xml
```

빌드 단계가 실패하면 뒤 단계는 돌지 않으므로 옛 실행 파일이 통과할 일이 없습니다. `Test` 단계가 실패해도 마찬가지라서, `ctest`의 종료 코드와 리포트 검사가 둘 다 지켜집니다. 첫 줄은 빌드 폴더를 캐시할 때 지난번 리포트가 남는 것을 막습니다. 리포트를 올리는 단계에만 `if: always()`를 붙여, 실패한 날에도 결과가 남게 합니다. 이 순서의 명령은 로컬에서 차례로 돌려 확인했고, GitHub Actions에서 돌린 것은 아닙니다.

여러 PC의 결과를 한 서버에 모으려면 CTest의 [대시보드 모드](https://cmake.org/cmake/help/v4.5/manual/ctest.1.html#dashboard-client)(`ctest -S`)와 CDash 서버를 쓰는 방법도 있습니다.

## 초록색을 의심할 때

출력에 나온 말로 어느 단계를 볼지 정합니다. 위의 네 줄은 종료 코드가 0이라 CI가 알려 주지 않는 경우이고, 아래 세 줄은 실패로 드러나는 경우입니다.

| 보이는 것 | 뜻 | 할 일 |
|-----------|----|-------|
| `No tests were found!!!`, 종료 코드 0 | 등록이나 선택된 테스트가 없음 | `ctest -N`으로 확인. `enable_testing()` 위치, `BUILD_TESTING`, `-L`·`-R` 값 점검 |
| Debug는 실패, Release는 통과 | `assert`가 빠졌을 수 있음 | 프레임워크의 확인 함수로 바꿈 |
| 소스를 고쳤는데 결과가 그대로, 또는 망가뜨렸는데도 통과 | 다시 빌드하지 않음 | `cmake --build build && ctest ...` |
| `***Skipped`, `Not Run (Disabled)` | 돌지 않았고 종료 코드에 영향 없음 | 허용한 것인지 JUnit 리포트로 검사 |
| `***Not Run`과 `Failed test dependencies` | 픽스처 준비가 실패함. 전체는 실패 | 준비 테스트의 출력부터 봄 |
| `..._NOT_BUILT` | GTest 실행 파일이 없음. 전체는 실패 | 빌드 로그를 봄 |
| `-j`를 붙일 때만 실패 | 파일이나 포트를 함께 씀 | 경로를 나누거나 `RESOURCE_LOCK` |

## 정리

- CTest가 보는 것은 주로 종료 코드입니다. 0은 "실패를 보지 못했다"는 뜻이지 "확인했다"는 뜻이 아닙니다.
- CI에는 `--no-tests=error`를 붙이고, 빌드가 실패하면 테스트로 넘어가지 않게 합니다.
- 테스트의 확인에는 `assert` 대신 프레임워크의 매크로를 씁니다. 새 테스트는 코드를 일부러 틀리게 해서 한 번 실패시켜 봅니다.
- 건너뛴 테스트는 100% 통과 안에 숨습니다. JUnit 리포트에서 돌아간 개수를 확인합니다.
- 앞 단계의 성공이 필요하면 `DEPENDS`가 아니라 픽스처를 씁니다.

## 다음 장 예고

테스트를 통과한 라이브러리를 이제 다른 프로젝트가 쓸 수 있게 내놓습니다. [Ch 7](/blog/tools/build/cmake/chapter07-install)에서 `install()`과 CPack을 다룹니다.

## 참고 자료

- [CMake 4.5: ctest(1)](https://cmake.org/cmake/help/v4.5/manual/ctest.1.html) — 종료 코드와 `--no-tests`, `--output-junit`
- [CMake 4.5: GoogleTest 모듈](https://cmake.org/cmake/help/v4.5/module/GoogleTest.html) — 발견 시점과 교차 컴파일
- [CMake 4.5: 테스트 속성](https://cmake.org/cmake/help/v4.5/manual/cmake-properties.7.html#properties-on-tests) — 이 장의 표에 없는 속성까지
- [Catch2 v3.5.0: CMake 통합](https://github.com/catchorg/Catch2/blob/v3.5.0/docs/cmake-integration.md)

## 관련 항목

- [Ch 5: find_package와 외부 의존성](/blog/tools/build/cmake/chapter05-find-package) — GTest를 시스템에서 찾을지 내려받을지 정하기
- [Ch 8: Modern CMake 베스트 프랙티스](/blog/tools/build/cmake/chapter08-best-practices) — 하위 프로젝트로 들어갈 때 테스트 끄기
- [Sanitizers Ch 5: CMake와 CI 통합](/blog/tools/debugging/sanitizers/chapter05-cmake-ci) — 통과한 테스트에 숨은 메모리 오류 찾기
