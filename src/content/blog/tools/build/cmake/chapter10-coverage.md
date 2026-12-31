---
title: "커버리지 93%인데 테스트가 놓친 것 — CMake 프리셋, llvm-cov, 일부러 고장 내기"
slug: "tools/build/cmake/chapter10-coverage"
date: 2026-12-31T17:00:00
description: "커버리지 93%와 통과한 테스트 뒤에 버그 두 개가 남아 있습니다. CMake 프리셋으로 내 코드만 재고, 줄과 분기를 나눠 보고, 코드를 한 줄씩 고장 내 테스트가 실행만 하고 확인하지 않은 곳을 찾습니다."
tags: [cmake, coverage, testing, llvm-cov, presets]
series: "CMake"
seriesOrder: 10
draft: true
topics: ["tools", "tools/build"]
---

## 한 줄 요약

> **커버리지는 "실행했다"만 셉니다.** 남의 코드와 테스트 파일을 빼고, 줄과 함께 분기를 보고, 그래도 남는 "실행했지만 확인하지 않은 곳"은 코드를 일부러 고장 내서 찾습니다.

## 숫자는 높은데 버그가 있다

온도에 따라 팬 속도를 정하는 작은 라이브러리입니다. 규칙은 두 가지입니다. 90도부터 경보를 켜고, 조용한 모드에서는 속도를 절반으로 낮추되 경보 중에는 낮추지 않습니다.

```cpp title="src/fan.cpp"
#include "fan.hpp"
#include <textnum.hpp>

bool fan_decide(const char* text, bool quiet, FanCommand& out) {
    int temp = 0;
    if (!textnum::parse(text, temp)) return false;
    if (temp < -40 || temp > 125) {
        out = {100, true};                      // broken sensor: be safe
        return true;
    }
    int percent = 0;
    if (temp >= 40) percent = 20 + (temp - 40) * 2;
    if (percent > 100) percent = 100;
    if (quiet) percent /= 2;                    // bug: also during an alarm
    out.percent = percent;
    out.alarm = temp > 90;                      // bug: 90 itself is missing
    return true;
}
```

주석에 적은 대로 두 규칙이 모두 틀려 있습니다. 그런데 테스트는 모두 통과하고 커버리지는 이렇게 나옵니다.

```text
100% tests passed out of 1
src/fan.cpp                          lines   15   80.00%   branches   12   75.00%
tests/fan_test.cpp                   lines   10  100.00%   branches   26   61.54%
third_party/textnum/textnum.hpp      lines   19  100.00%   branches   12   91.67%
TOTAL                                lines   44   93.18%   branches   50   72.00%
```

맨 아래의 93%만 보면 안심하게 됩니다. [Ch 6](/blog/tools/build/cmake/chapter06-testing#커버리지로-알-수-있는-것과-없는-것)에서 두 줄짜리 함수로 "100%여도 버그가 남는다"는 것까지 봤습니다. 이 장은 그다음입니다. **그러면 무엇을 놓쳤는지는 어떻게 찾을까요?**

## 1. 남의 코드를 빼고 잽니다

93%는 세 파일의 평균입니다. 테스트 파일은 실행하면 거의 언제나 100%이고, `textnum`은 가져다 쓴 라이브러리입니다. 내 코드는 80%입니다.

이렇게 섞인 까닭은 `CMAKE_CXX_FLAGS`로 모든 타겟에 옵션을 넣었기 때문입니다. 대신 **내 라이브러리 타겟에만** 넣습니다.

```cmake
if(FAN_COVERAGE)
    target_compile_options(fan PRIVATE -fprofile-instr-generate -fcoverage-mapping)
    target_link_options(fan PUBLIC -fprofile-instr-generate)
endif()
```

컴파일 옵션은 `PRIVATE`라 테스트 파일로 퍼지지 않습니다. 링크 옵션은 `PUBLIC`이어야 합니다. 정적 라이브러리 `fan`은 스스로 링크하지 않고, 마지막에 `fan_test`가 링크할 때 측정용 런타임이 필요하기 때문입니다.

`textnum`은 헤더라서 `fan.cpp`에 끼어 함께 컴파일됩니다. 경로를 `SYSTEM`으로 추가했더니 보고서에서 빠졌습니다.

```cmake
target_include_directories(textnum SYSTEM INTERFACE third_party/textnum)
```

`SYSTEM`을 붙일 수 없으면 보고서를 만들 때 거릅니다. `llvm-cov report`에 `-ignore-filename-regex='third_party/'`를 주면 결과가 같았습니다.

옵션을 매번 손으로 적지 않도록 [프리셋](/blog/tools/build/cmake/chapter09-modern-advanced#cmakepresetsjson--빌드-설정의-표준-외부화-319)에 넣습니다. 측정용 빌드 폴더가 따로 생기므로 평소 빌드에는 섞이지 않습니다.

```json
{
  "name": "coverage",
  "binaryDir": "${sourceDir}/build/coverage",
  "cacheVariables": { "CMAKE_BUILD_TYPE": "Debug", "FAN_COVERAGE": "ON" }
}
```

테스트 프리셋에는 결과 파일의 이름을 정하는 환경 변수를 넣습니다. `%p`는 프로세스 번호라서, 테스트 프로그램이 여럿이어도 서로 덮어쓰지 않습니다.

```json
"environment": { "LLVM_PROFILE_FILE": "${sourceDir}/build/coverage/fan-%p.profraw" }
```

이름이 매번 다르니 지난번 파일도 남습니다. 함께 합치면 이미 지운 테스트의 실행까지 더해지므로, 재기 전에 지웁니다. 아래 `report.sh`가 그 일부터 합니다.

```text
src/fan.cpp                          lines   15   80.00%   branches   12   75.00%
TOTAL                                lines   15   80.00%   branches   12   75.00%
```

## 2. 줄이 아니라 분기를 봅니다

이제 `llvm-cov show`로 줄마다 봅니다. 둘째 칸이 실행한 횟수입니다.

```text
    7|      4|    if (temp < -40 || temp > 125) {
  ------------------
  |  Branch (7:9): [True: 0, False: 4]
  |  Branch (7:23): [True: 0, False: 4]
  ------------------
    8|      0|        out = {100, true};                      // broken sensor: be safe
    9|      0|        return true;
   10|      0|    }
```

8번과 9번 줄은 0입니다. 센서가 고장 났을 때의 처리를 한 번도 시험하지 않았습니다. 줄 커버리지만으로도 보이는 빈칸입니다. 다음은 줄만 봐서는 안 보입니다.

```text
   14|      4|    if (quiet) percent /= 2;                    // bug: also during an alarm
  ------------------
  |  Branch (14:9): [True: 0, False: 4]
```

줄은 네 번 실행됐지만 `True: 0`, 조용한 모드는 한 번도 켜 보지 않았습니다. 조건과 할 일을 한 줄에 적었기 때문에 줄 커버리지는 이 줄을 채운 것으로 칩니다. **분기 표시에서 0인 쪽이 아직 없는 테스트의 목록입니다.**

## 3. 실행했지만 확인하지 않은 곳

경보 줄은 분기도 없습니다. 네 번 실행됐고 0도 없습니다. 그런데 테스트에는 `c.alarm`을 보는 줄이 하나도 없습니다. 커버리지로는 이것을 찾을 수 없습니다.

얼마나 심할 수 있는지, 테스트 입력을 늘린 다음 값 비교를 모두 지워 봤습니다. 함수를 부르기만 하는 테스트입니다.

```text
100% tests passed out of 1
src/fan.cpp                          lines   15  100.00%   branches   12   91.67%
```

**아무 값도 확인하지 않아도 줄 100%, 분기 92%입니다.** 목표 숫자만 채우려고 하면 이런 테스트가 만들어집니다.

확인하는지 알아보는 방법은 간단합니다. 코드를 한 군데 고장 내고 테스트가 실패하는지 봅니다. 복사본에서 한 줄씩 바꾸는 스크립트를 처음 테스트로 돌린 결과입니다.

```text
caught       speed: 3 per degree
caught       limit: 99 percent
not noticed  quiet: a quarter
not noticed  alarm: from 96
not noticed  broken sensor: fan off
```

`not noticed`는 고장 냈는데도 테스트가 통과했다는 뜻입니다. 나머지 둘과 달리 `alarm`은 커버리지가 전혀 알려 주지 않던 곳입니다. 이 방법을 mutation testing이라고 하고, 자동으로 수백 곳을 바꿔 주는 도구도 있습니다. 여기서처럼 **중요한 규칙 몇 개만 손으로 바꿔도** 빈 곳이 드러납니다.

바꾼 것이 실제로 바뀌었는지, 빌드가 됐는지는 따로 확인해야 합니다. `sed`가 아무것도 못 바꾸면 "통과"가 나오고, 빌드가 깨지면 "실패"가 나와 둘 다 엉뚱한 답이 됩니다. `mutate.sh`는 이 두 경우를 `NOT CHANGED`와 `NO BUILD`로 나눠 적습니다.

## 빈 곳을 채우면 버그가 나옵니다

찾은 곳마다 규칙에서 값을 정해 테스트를 더합니다. 경계인 90과 바로 아래 89를 함께 넣습니다.

```cpp
    CHECK(fan_decide("90", false, c) && c.alarm);
    CHECK(fan_decide("89", false, c) && !c.alarm);
    CHECK(fan_decide("60", true, c) && c.percent == 30);
    CHECK(fan_decide("110", true, c) && c.percent == 100);
    CHECK(fan_decide("-60", false, c) && c.percent == 100 && c.alarm);
```

두 줄이 실패합니다. 처음부터 있던 버그 두 개입니다.

```text
line 17: fan_decide("90", false, c) && c.alarm
line 20: fan_decide("110", true, c) && c.percent == 100
```

코드를 고칩니다.

```cpp
    if (quiet && temp < 90) percent /= 2;
    out.percent = percent;
    out.alarm = temp >= 90;
```

다시 재고, 다시 고장 냅니다.

```text
100% tests passed out of 1
src/fan.cpp                          lines   15  100.00%   branches   14   92.86%
caught       speed: 3 per degree
caught       limit: 99 percent
caught       quiet: a quarter
caught       alarm: from 96
caught       broken sensor: fan off
```

분기는 아직 93%입니다. 남은 하나는 125도를 넘는 쪽이고, `-60`만 넣었으니 맞는 지적입니다. `126`을 하나 더하면 됩니다.

## 목표 숫자를 정해야 한다면

| 볼 것 | 어떻게 쓰나 |
|---|---|
| 전체 % | 쓰지 않음. 남의 코드가 섞이면 뜻이 없음 |
| 내 코드의 줄 % | 0인 줄을 읽고, 지울 코드인지 시험할 코드인지 정함 |
| 분기에서 0인 쪽 | 새 테스트의 목록 |
| 이번에 바꾼 줄 | 실행되지 않은 줄이 있으면 리뷰에서 물음 |
| 고장 내 본 결과 | 틀리면 다치는 규칙부터. 경계, 안전 동작 |

분기 100%가 늘 목표일 필요는 없습니다. 일어날 수 없는 오류를 막는 코드까지 채우려면 억지 테스트가 늘어납니다. 0으로 남긴 곳은 이유를 말할 수 있으면 됩니다.

## 직접 돌려 보기

아래 파일을 경로대로 두고 실행합니다. macOS의 Apple clang 21과 CMake 4.5.2에서 돌렸습니다. Linux에서는 clang을 쓰고, `LLVM`에 같은 버전의 `llvm-cov`가 있는 폴더를 넣습니다(Linux에서는 돌려 보지 않았습니다). GCC는 옵션과 도구가 달라 이 설정으로는 되지 않습니다.

```bash
export LLVM=$(dirname "$(xcrun -f llvm-cov)")      # Linux: e.g. /usr/lib/llvm-21/bin
sh report.sh coverage-all       # everything mixed: 93%
sh report.sh coverage           # our own code: 80%
"$LLVM/llvm-cov" show build/coverage/fan_test \
    -instr-profile=build/coverage/fan.profdata -show-branches=count src/fan.cpp
sh mutate.sh
sh report.sh coverage -DFAN_MORE_TESTS=ON     # stops: two checks fail
```

마지막 줄은 테스트가 실패하므로 실패한 검사를 보여 주고 멈춥니다. `fan.cpp`를 고친 뒤 같은 줄과 `sh mutate.sh -DFAN_MORE_TESTS=ON`을 다시 돌립니다.

<details>
<summary>나머지 파일 전체</summary>

```cmake title="CMakeLists.txt"
cmake_minimum_required(VERSION 3.25)
project(fan CXX)
set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

option(FAN_COVERAGE "Measure coverage of our own code" OFF)
option(FAN_MORE_TESTS "Build the added checks" OFF)
set(TEXTNUM_SYSTEM SYSTEM CACHE STRING "Empty: treat textnum as our own code")

add_library(textnum INTERFACE)                  # code from someone else
target_include_directories(textnum ${TEXTNUM_SYSTEM} INTERFACE third_party/textnum)

add_library(fan src/fan.cpp)
target_include_directories(fan PUBLIC include)
target_link_libraries(fan PRIVATE textnum)
if(FAN_COVERAGE)
    target_compile_options(fan PRIVATE -fprofile-instr-generate -fcoverage-mapping)
    target_link_options(fan PUBLIC -fprofile-instr-generate)
endif()

enable_testing()
add_executable(fan_test tests/fan_test.cpp)
target_link_libraries(fan_test PRIVATE fan)
if(FAN_MORE_TESTS)
    target_compile_definitions(fan_test PRIVATE MORE)
endif()
add_test(NAME fan_test COMMAND fan_test)
```

```json title="CMakePresets.json"
{
  "version": 6,
  "configurePresets": [
    {
      "name": "coverage",
      "binaryDir": "${sourceDir}/build/coverage",
      "cacheVariables": { "CMAKE_BUILD_TYPE": "Debug", "FAN_COVERAGE": "ON" }
    },
    {
      "name": "coverage-all",
      "binaryDir": "${sourceDir}/build/coverage-all",
      "cacheVariables": {
        "CMAKE_BUILD_TYPE": "Debug",
        "TEXTNUM_SYSTEM": "",
        "CMAKE_CXX_FLAGS": "-fprofile-instr-generate -fcoverage-mapping"
      }
    }
  ],
  "buildPresets": [
    { "name": "coverage", "configurePreset": "coverage" },
    { "name": "coverage-all", "configurePreset": "coverage-all" }
  ],
  "testPresets": [
    {
      "name": "coverage",
      "configurePreset": "coverage",
      "environment": { "LLVM_PROFILE_FILE": "${sourceDir}/build/coverage/fan-%p.profraw" },
      "output": { "outputOnFailure": true }
    },
    {
      "name": "coverage-all",
      "configurePreset": "coverage-all",
      "environment": { "LLVM_PROFILE_FILE": "${sourceDir}/build/coverage-all/fan-%p.profraw" },
      "output": { "outputOnFailure": true }
    }
  ]
}
```

```cpp title="include/fan.hpp"
#pragma once
struct FanCommand { int percent; bool alarm; };

// text: temperature in Celsius, for example "60".
// Alarm from 90 up. Quiet mode halves the speed, but never during an alarm.
bool fan_decide(const char* text, bool quiet, FanCommand& out);
```

```cpp title="third_party/textnum/textnum.hpp"
#pragma once
// textnum: a tiny number parser that we did not write.
namespace textnum {
inline bool parse(const char* s, int& value) {
    bool negative = false;
    if (*s == '-') {
        negative = true;
        s++;
    }
    if (*s == '\0') {
        return false;
    }
    int v = 0;
    for (; *s; s++) {
        if (*s < '0' || *s > '9') {
            return false;
        }
        v = v * 10 + (*s - '0');
    }
    value = negative ? -v : v;
    return true;
}
}
```

```cpp title="tests/fan_test.cpp"
#include <cstdio>
#include "fan.hpp"

static int failures;
#define CHECK(x) \
    do { if (!(x)) { printf("line %d: %s\n", __LINE__, #x); failures++; } } while (0)

int main() {
    FanCommand c{};
    CHECK(fan_decide("25", false, c) && c.percent == 0);
    CHECK(fan_decide("60", false, c) && c.percent == 60);
    CHECK(fan_decide("110", false, c) && c.percent == 100);
    CHECK(fan_decide("-5", false, c) && c.percent == 0);
    CHECK(!fan_decide("hot", false, c));
    CHECK(!fan_decide("", false, c));
#ifdef MORE
    CHECK(fan_decide("90", false, c) && c.alarm);
    CHECK(fan_decide("89", false, c) && !c.alarm);
    CHECK(fan_decide("60", true, c) && c.percent == 30);
    CHECK(fan_decide("110", true, c) && c.percent == 100);
    CHECK(fan_decide("-60", false, c) && c.percent == 100 && c.alarm);
#endif
    return failures != 0;
}
```

```sh title="report.sh"
#!/bin/sh
# usage: sh report.sh PRESET [cmake options]    LLVM = folder with llvm-cov
set -e
: "${LLVM:?set LLVM to the folder that holds llvm-cov}"
P=$1; shift
D=build/$P
rm -f $D/*.profraw                              # old runs would be added up
cmake --preset $P "$@" >/dev/null
cmake --build --preset $P >/dev/null
ctest --preset $P >$D/ctest.txt || { cat $D/ctest.txt; exit 1; }
grep 'tests passed' $D/ctest.txt
"$LLVM/llvm-profdata" merge -sparse $D/*.profraw -o $D/fan.profdata
"$LLVM/llvm-cov" report $D/fan_test -instr-profile=$D/fan.profdata \
    -show-region-summary=false |
    awk -v dir="$PWD/" '$7 ~ /%$/ { sub(dir, "", $1)
        printf "%-36s lines %4d %8s   branches %4d %8s\n", $1, $5, $7, $8, $10 }'
```

```sh title="mutate.sh"
#!/bin/sh
# Change one line at a time in a copy. A test should fail every time.
# usage: sh mutate.sh [cmake options]
rm -rf build/mutant && mkdir -p build/mutant
cp -R CMakeLists.txt include src tests third_party build/mutant
cmake -S build/mutant -B build/mutant/b "$@" >/dev/null || exit 1
while IFS='|' read -r name edit; do
    sed "$edit" src/fan.cpp > build/mutant/src/fan.cpp
    if cmp -s src/fan.cpp build/mutant/src/fan.cpp; then echo "NOT CHANGED  $name"; continue; fi
    if ! cmake --build build/mutant/b --clean-first >/dev/null 2>&1; then echo "NO BUILD     $name"; continue; fi
    if ctest --test-dir build/mutant/b >/dev/null 2>&1; then echo "not noticed  $name"; else echo "caught       $name"; fi
done <<'END'
speed: 3 per degree|s/(temp - 40) \* 2/(temp - 40) * 3/
limit: 99 percent|s/percent = 100;/percent = 99;/
quiet: a quarter|s,percent /= 2,percent /= 4,
alarm: from 96|s/out.alarm = .*;/out.alarm = temp > 95;/
broken sensor: fan off|s/{100, true}/{0, false}/
END
```

</details>

## 정리

- 측정 옵션은 내 타겟에만 넣고, 전체 평균은 보지 않습니다.
- 분기 표시에서 0인 쪽을 읽으면 어떤 테스트가 없는지 보입니다.
- 실행만 하고 확인하지 않은 곳은 커버리지에 나오지 않습니다. 코드를 고장 내 봅니다.
- 고장 내는 스크립트도 정말 바뀌었는지, 빌드됐는지 확인합니다.

## 참고 자료

- LLVM 21.1.0: [Source-based Code Coverage](https://releases.llvm.org/21.1.0/tools/clang/docs/SourceBasedCodeCoverage.html) — 컴파일 옵션, `LLVM_PROFILE_FILE`의 `%p`, 줄과 분기의 뜻
- LLVM 21.1.0: [llvm-cov](https://releases.llvm.org/21.1.0/docs/CommandGuide/llvm-cov.html) — `-show-branches`, `-ignore-filename-regex`
- CMake: [cmake-presets](https://cmake.org/cmake/help/v4.4/manual/cmake-presets.7.html) — 테스트 프리셋의 `environment`

## 관련 항목

- [Ch 6: 테스팅](/blog/tools/build/cmake/chapter06-testing) — 테스트가 0개이거나 옛 실행 파일일 때도 통과하는 경우
- [Ch 9: Modern CMake 고급](/blog/tools/build/cmake/chapter09-modern-advanced) — 팀과 개인의 프리셋 나누기
- [Sanitizers Ch 5: CMake와 CI](/blog/tools/debugging/sanitizers/chapter05-cmake-ci) — 같은 방법으로 검사용 빌드를 나누는 예
