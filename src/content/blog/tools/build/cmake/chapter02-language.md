---
title: "CMake 언어 분석 — 변수·조건문·함수의 동작"
slug: "tools/build/cmake/chapter02-language"
date: 2026-06-02T09:02:00
description: "오류 없이 빌드됐는데 설정 일부가 빠진 CMakeLists.txt를 따라가며, 값이 함수 스코프·따옴표 없는 인자·if()의 변수 해석·빌드 구성에서 사라지는 자리를 찾고 고칩니다."
tags: [cmake, build, cpp, syntax]
series: "CMake"
seriesOrder: 2
draft: false
topics: ["tools", "tools/build"]
---

온도·습도 센서 값을 찍는 프로그램입니다. 로그 레벨과 센서 목록은 `CMakeLists.txt`에서 정합니다. Debug 빌드는 레벨 3, 센서는 `temp`와 `humid` 두 개로 적었습니다. 구성도 빌드도 경고 하나 없이 끝났는데 결과가 다릅니다.

```text
log level 0
sensor temp
```

레벨은 0이고, 습도 센서는 없고, 함께 찍혀야 할 온도 단위도 없습니다. **CMake는 왜 아무 말도 하지 않았고, 적어 둔 값은 어디서 사라졌을까요?**

CMake 언어에서는 값이 빠져도 대개 오류가 나지 않습니다. 정의하지 않은 변수는 빈 문자열이고, 빈 문자열은 거짓이라서 `if()`가 조용히 건너뜁니다. 이 장은 위 결과를 만든 파일 하나를 고쳐 가며 변수 스코프, 인자가 나뉘는 규칙, `if()`가 이름을 읽는 방식, 빌드 구성에 따라 달라지는 값을 차례로 봅니다. 뒤쪽에는 자주 찾는 문법을 표로 모았습니다.

출력은 모두 CMake 4.5.2, Ninja 1.13.2, macOS 27.2, AppleClang 21에서 얻었고, 긴 경로는 `...`로 줄였습니다. `cmake_minimum_required()`에는 3.25를 적었습니다. 이 숫자에 따라 언어의 규칙도 조금 달라집니다([자주 찾는 문법](#자주-찾는-문법)의 끝).

## 문제의 파일

프로그램은 컴파일러가 넘겨받은 매크로를 그대로 보여 줍니다.

```cpp title="main.cpp"
#include <cstdio>
#ifndef LOG_LEVEL
#define LOG_LEVEL 0
#endif

int main() {
    std::printf("log level %d\n", LOG_LEVEL);
#ifdef SENSOR_TEMP
    std::puts("sensor temp");
#endif
#ifdef SENSOR_HUMID
    std::puts("sensor humid");
#endif
#ifdef TEMP_IN_CELSIUS
    std::puts("temp unit: C");
#endif
}
```

`pick_level()`은 빌드 타입에 맞는 레벨을 고르고, `add_sensors()`는 센서마다 매크로를 하나씩 켭니다. 온도 센서에는 단위 매크로를 하나 더 붙입니다.

```cmake title="CMakeLists.txt"
cmake_minimum_required(VERSION 3.25)
project(sensor_log LANGUAGES CXX)

set(temp "${CMAKE_BINARY_DIR}/temp")   # directory for scratch files
set(SENSORS temp humid)

function(pick_level out)
    if(CMAKE_BUILD_TYPE STREQUAL "Debug")
        set(${out} 3)
    else()
        set(${out} 1)
    endif()
endfunction()

function(add_sensors target names)
    foreach(name ${names})
        string(TOUPPER "${name}" upper)
        target_compile_definitions(${target} PRIVATE SENSOR_${upper})
        if(${name} STREQUAL "temp")
            target_compile_definitions(${target} PRIVATE TEMP_IN_CELSIUS)
        endif()
    endforeach()
endfunction()

add_executable(app main.cpp)
pick_level(LEVEL)
if(LEVEL)
    target_compile_definitions(app PRIVATE LOG_LEVEL=${LEVEL})
endif()
add_sensors(app ${SENSORS})
```

`명령(인자1 인자2 ...)`이 이 언어의 전부입니다. 대입도 `set()`이라는 명령이고, `if()`와 `endif()`도 명령입니다. 명령 이름은 대소문자를 가리지 않지만 소문자로 쓰는 것이 관례이고, 변수 이름은 대소문자를 가립니다. `#`부터 줄 끝까지, 또는 `#[[`와 `]]` 사이가 주석입니다.

```bash
cmake -S . -B build -G Ninja -DCMAKE_BUILD_TYPE=Debug
cmake --build build
./build/app
```

실행하면 처음에 본 두 줄이 나옵니다.

## 값을 보는 세 곳

값이 정해지는 때는 한 번이 아닙니다. CMake가 스크립트를 실행하는 **구성**, 결과를 Ninja나 Make 파일로 적는 **생성**, 컴파일러가 도는 **빌드**가 차례로 옵니다. 어느 단계에서 값이 틀어졌는지에 따라 볼 곳이 다릅니다.

![구성, 생성, 빌드 세 단계. 구성에서는 set, if, function이 실행되고 trace-expand로 본다. 생성에서는 제너레이터 표현식을 구성마다 계산하고 file(GENERATE)로 본다. 빌드에서는 적어 둔 명령을 실행하고 build -v로 본다](/images/blog/cmake/diagrams/ch02-value-timeline.svg)

결과에서 거꾸로 올라갑니다. 먼저 컴파일러에 무엇이 넘어갔는지 봅니다. `--clean-first`는 이미 빌드된 파일도 다시 컴파일하게 해서 명령이 화면에 나오게 합니다.

```bash
cmake --build build --clean-first -v
```

컴파일 명령에 `-DSENSOR_TEMP` 하나만 있고 `LOG_LEVEL`은 없습니다. 소스나 컴파일러가 아니라 그 앞 단계의 문제입니다. 이제 구성 단계를 봅니다. `--trace-expand`는 실행한 명령을 변수까지 풀어서 한 줄씩 적습니다. CMake에 딸린 모듈까지 다 나오면 읽을 수 없으므로 `--trace-source`로 우리 파일만 고르고, 화면 대신 파일에 저장합니다.

```bash
cmake -S . -B build --trace-expand --trace-source=CMakeLists.txt --trace-redirect=trace.txt
```

추적을 켜면 평소에 숨겨 두던 정책 경고가 화면에 몇 개 더 나옵니다. 이번 문제와는 상관없습니다. 뒷부분을 앞의 파일과 나란히 읽어 봅니다.

```text
.../CMakeLists.txt(26):  pick_level(LEVEL )
.../CMakeLists.txt(8):  if(CMAKE_BUILD_TYPE STREQUAL Debug )
.../CMakeLists.txt(9):  set(LEVEL 3 )
.../CMakeLists.txt(12):  endif()
.../CMakeLists.txt(27):  if(LEVEL )
.../CMakeLists.txt(29):  endif()
.../CMakeLists.txt(30):  add_sensors(app temp;humid )
.../CMakeLists.txt(16):  foreach(name temp )
.../CMakeLists.txt(17):  string(TOUPPER temp upper )
.../CMakeLists.txt(18):  target_compile_definitions(app PRIVATE SENSOR_TEMP )
.../CMakeLists.txt(19):  if(temp STREQUAL temp )
.../CMakeLists.txt(21):  endif()
.../CMakeLists.txt(22):  endforeach()
```

이상한 자리가 셋입니다. 9번 줄에서 `LEVEL`이 3이 됐는데 28번 줄이 실행되지 않았습니다. 30번 줄에는 `humid`가 있는데 `foreach`는 `temp`만 돌았습니다. 19번 줄은 `temp`와 `temp`를 비교했는데 20번 줄이 빠졌습니다. 하나씩 풀어 봅니다.

추적까지 갈 일이 아니면 `message()`를 한 줄 넣습니다. 값을 대괄호로 감싸 `message("LEVEL=[${LEVEL}]")`처럼 쓰면, 비어 있거나 앞뒤에 공백이 붙은 값도 눈에 보입니다.

## 함수가 정한 값은 함수와 함께 사라진다

함수를 부르면 새 변수 스코프가 생깁니다. 함수 안에서는 바깥 변수를 읽을 수 있지만, 그냥 `set()`한 값은 함수가 끝날 때 버려집니다. 9번 줄은 함수 안의 `LEVEL`에 3을 넣었고, 27번 줄의 `LEVEL`은 처음부터 정의된 적이 없습니다. 부른 쪽에 돌려주려면 `PARENT_SCOPE`를 붙입니다.

```cmake
set(${out} 3 PARENT_SCOPE)
```

`out`에는 부른 쪽이 넘긴 이름 `LEVEL`이 들어 있으므로 이 줄은 `set(LEVEL 3 PARENT_SCOPE)`가 됩니다. CMake 함수에는 반환값이 없어서, 결과를 받을 변수 이름을 인자로 넘기는 이 모양이 관례입니다. `PARENT_SCOPE`는 부모에만 씁니다. 같은 함수 안에서 바로 `${LEVEL}`을 읽으면 새 값이 보이지 않습니다. 두 `set()`을 모두 고치면 `log level 3`이 나옵니다.

이번 실수가 조용했던 데는 두 줄이 더 거들었습니다. `if(LEVEL)`이 빈 값을 걸러 냈고, `main.cpp`의 기본값 0이 빈자리를 메웠습니다. 반드시 있어야 할 값이라면 건너뛰지 말고 `message(FATAL_ERROR "LEVEL is not set")`로 멈추는 편이 찾기 쉽습니다.

값이 어디까지 보이는지는 만든 방법에 따라 다릅니다.

| 쓰는 방법 | 보이는 범위 |
|-----------|-------------|
| 함수 안의 `set(X v)` | 그 함수와, 거기서 부른 함수 |
| `add_subdirectory()`로 들어간 폴더의 `set(X v)` | 그 폴더와 하위 폴더([Ch 3](/blog/tools/build/cmake/chapter03-targets)) |
| `block()`과 `endblock()` 사이의 `set(X v)` | 그 블록 안(CMake 3.25부터) |
| `set(X v PARENT_SCOPE)` | 한 단계 위. 지금 스코프는 그대로 |
| `set(X v CACHE STRING "...")` | 프로젝트 전체, 다음 구성까지 |
| 타겟 속성(`target_compile_definitions()` 등) | 타겟이 있는 한 어디서나 |

마지막 줄이 `add_sensors()`가 `PARENT_SCOPE` 없이도 일하는 이유입니다. 바꾸는 것이 변수가 아니라 `app` 타겟이기 때문입니다.

캐시 값은 스코프 바깥의 저장소에 따로 있습니다. `${X}`는 일반 변수를 먼저 찾고, 없으면 캐시를 찾습니다. 그래서 같은 이름의 일반 변수를 `unset(X)`로 지우면 값이 비는 것이 아니라 캐시에 있던 옛 값이 나타납니다. `-D`로 준 값이 안 먹거나, 지운 값이 되살아날 때 의심할 자리입니다. 자세한 규칙은 [Ch 4](/blog/tools/build/cmake/chapter04-options)에서 다룹니다.

### 매크로는 부른 쪽의 변수를 건드린다

`macro()`는 `function()`과 생김새가 같지만 새 스코프를 만들지 않습니다. `PARENT_SCOPE`가 필요 없어 편해 보이는데, 안에서 쓴 임시 변수까지 부른 쪽에 남습니다.

```cmake
set(tmp keep)
macro(shout text)
    string(TOUPPER "${text}" tmp)
    message("${tmp}")
endmacro()
shout(temp)
message("after: ${tmp}")   # after: TEMP
```

`keep`이 사라졌습니다. 매크로의 인자는 변수가 아니라 본문에서 글자를 바꿔 넣는 자리라서, `if(text)`처럼 이름으로 검사할 수도 없습니다. 공통 설정을 묶을 때는 `function()`을 기본으로 둡니다. 함수에서도 타겟은 바꿀 수 있고, 돌려줄 값은 `PARENT_SCOPE`로 드러나게 적습니다.

## 따옴표가 없으면 목록은 여러 인자가 된다

두 번째는 `humid`입니다. CMake의 값은 모두 문자열이고, 목록도 `temp;humid`처럼 세미콜론을 넣은 문자열 하나입니다. 이것이 언제 여럿으로 나뉘는지는 참조할 때의 따옴표가 정합니다. 받은 인자의 개수와 내용을 찍는 함수로 확인합니다. `ARGC`는 인자 개수, `ARGN`은 이름을 붙이지 않은 나머지 인자입니다.

```cmake
function(show)
    message("${ARGC} arg: [${ARGN}]")
endfunction()

set(FLAGS "-Wall -Wextra")
set(NAMES temp humid co2)
set(EMPTY "")
```

| 부르는 방법 | 출력 |
|-------------|------|
| `show(${NAMES})` | `3 arg: [temp;humid;co2]` |
| `show("${NAMES}")` | `1 arg: [temp;humid;co2]` |
| `show(${FLAGS})` | `1 arg: [-Wall -Wextra]` |
| `show(${EMPTY})` | `0 arg: []` |
| `show("${EMPTY}")` | `1 arg: []` |

`add_sensors(app ${SENSORS})`는 인자 세 개로 불렸습니다. 함수에 적은 이름은 `target`과 `names` 둘이라서 `names`에는 `temp`만 들어갔고, `humid`는 `ARGN`으로 밀려났습니다. 함수는 인자가 모자라면 오류를 내지만 남는 것은 조용히 받습니다. 부르는 쪽에서 따옴표로 묶으면 목록이 통째로 `names`에 들어갑니다.

```cmake
add_sensors(app "${SENSORS}")
```

그렇다고 언제나 따옴표를 붙이면 안 됩니다. 소스 파일이나 옵션처럼 **명령이 여러 인자를 기다리는 자리**라면 `add_executable(app ${SRCS})`처럼 나뉘어야 합니다. 목록 하나를 인자 하나로 넘길 때, 그리고 비어 있을 수 있는 값을 넘길 때 따옴표를 붙입니다.

표의 셋째 줄도 자주 걸립니다. 셸과 달리 공백으로는 나뉘지 않습니다. `target_compile_options(app PRIVATE ${FLAGS})`로 넘겼더니 컴파일 명령에 따옴표째 들어갔고, 경고 옵션은 둘 다 켜지지 않았습니다.

```text
[1/2] /usr/bin/c++   -arch arm64 "-Wall -Wextra" ...
warning: unknown warning option '-Wall -Wextra'; did you mean '-Wextra'? [-Wunknown-warning-option]
```

옵션은 `set(FLAGS -Wall -Wextra)`처럼 처음부터 목록으로 만듭니다. 공백이 든 경로는 반대로 이 규칙 덕분에 안전합니다. `C:/Program Files/app`은 따옴표 없이 참조해도 한 인자입니다.

## `if()`는 이름을 변수로 읽는다

세 번째가 가장 알아채기 어렵습니다. 추적에는 `if(temp STREQUAL temp )`라고 찍혔는데 거짓이었습니다. `if()`는 따옴표 없는 글자를 받으면 **그 이름의 변수가 있는지 먼저 찾습니다**. 4번 줄이 `temp`라는 변수에 폴더 경로를 넣어 두었으므로 실제 비교는 이렇게 됩니다.

| 단계 | 왼쪽 | 오른쪽 |
|------|------|--------|
| 적은 것 | `${name}` | `"temp"` |
| `${...}`를 푼 뒤 | `temp` | `"temp"` |
| `if()`가 읽은 값 | `.../build/temp` | `temp` |

4번 줄을 지우면 멀쩡히 동작합니다. 상관없어 보이는 변수 하나를 추가했더니 다른 자리의 조건이 뒤집히는 버그입니다. 따옴표로 감싼 인자는 변수로 다시 읽지 않으므로 이렇게 고칩니다. 정책 `CMP0054`가 정한 동작이고, 최소 버전을 3.1 이상으로 선언하면 적용됩니다.

```cmake
if("${name}" STREQUAL "temp")
```

따옴표가 막아 주는 오류가 하나 더 있습니다. `name`이 비어 있으면 따옴표 없는 쪽은 비교할 왼쪽 값이 아예 없어집니다. 이번에는 조용하지 않습니다. 첫 줄에 `cmake_minimum_required`를 적고 `set(name "")` 뒤에 같은 비교를 둔 `empty.cmake`의 출력입니다.

```text
CMake Error at empty.cmake:3 (if):
  if given arguments:

    "STREQUAL" "temp"

  Unknown arguments specified
```

### 참과 거짓을 물을 때는 따옴표를 빼고 이름만

비교와 반대로, 켜짐·꺼짐을 볼 때는 `if(USE_LOG)`처럼 이름만 씁니다. 거짓으로 보는 값은 `0`, `OFF`, `NO`, `FALSE`, `N`, `IGNORE`, `NOTFOUND`, 빈 문자열, `-NOTFOUND`로 끝나는 문자열이고, 대소문자는 가리지 않습니다. 정의하지 않은 변수도 거짓입니다. 나머지 값은 모두 참입니다.

| 값이 `text`인 변수 `V` | 결과 | 이유 |
|------------------------|------|------|
| `if(V)` | 참 | 변수의 값이 거짓 목록에 없음 |
| `if("${V}")` | 거짓 | 따옴표로 감싼 문자열은 `ON`·`1` 같은 참 상수일 때만 참 |
| `if(${V})` | 변수 `text`에 달림 | `if(text)`가 되어 한 번 더 찾음 |

빈 값과 정의하지 않은 것을 구별하려면 `if(DEFINED V)`를 씁니다. 자주 쓰는 조건은 다음과 같습니다.

| 물을 것 | 조건 |
|---------|------|
| 문자열이 같은가, 정규식에 맞는가 | `"${V}" STREQUAL "temp"`, `"${V}" MATCHES "^fw-"` |
| 수의 크기 | `N EQUAL 10`, `LESS`, `GREATER`, `LESS_EQUAL`, `GREATER_EQUAL` |
| 버전의 앞뒤 | `CMAKE_VERSION VERSION_LESS "3.30"`, `VERSION_GREATER_EQUAL` |
| 목록에 들었는가 | `"${V}" IN_LIST NAMES` |
| 있는가 | `DEFINED V`, `EXISTS "${path}"`, `IS_DIRECTORY "${path}"`, `TARGET mylib` |
| 묶기 | `NOT`, `AND`, `OR`, 괄호 |

버전은 꼭 `VERSION_` 비교를 씁니다. 수로 읽으면 3.9가 3.30보다 큽니다.

## 구성마다 다른 값은 생성 단계로 미룬다

세 곳을 고치면 Ninja의 Debug 빌드는 의도대로 나옵니다.

```text
log level 3
sensor temp
sensor humid
temp unit: C
```

이 파일을 동료가 Visual Studio로 빌드하면 레벨이 다시 틀어집니다. Visual Studio, Xcode, Ninja Multi-Config는 **multi-config 생성기**입니다. 한 번 구성한 폴더에서 `--config Debug`, `--config Release`를 골라 빌드합니다. `pick_level()`이 도는 구성 단계에는 무엇을 빌드할지 아직 정해지지 않았습니다. 생성기만 Ninja Multi-Config로 바꿔 네 경우를 모두 돌렸습니다.

| 구성할 때 | `--config Debug` | `--config Release` |
|-----------|:---:|:---:|
| `CMAKE_BUILD_TYPE` 없음 | `log level 1` | `log level 1` |
| `-DCMAKE_BUILD_TYPE=Debug` | `log level 3` | `log level 3` |

둘째 줄이 더 위험합니다. 개발자의 Debug는 맞게 나오고, 배포할 Release에 디버그 설정이 섞입니다.

### 왜 `if`로는 안 되는가

`if()`는 구성 단계에 한 번 돌고 끝나므로 답이 하나뿐입니다. 필요한 것은 Debug용 답과 Release용 답 둘입니다. 답을 구하지 않고 식 그대로 넘겨 두었다가 생성 단계에서 구성마다 계산하게 하는 것이 제너레이터 표현식(generator expression)입니다.

```cmake
target_compile_definitions(app PRIVATE LOG_LEVEL=$<IF:$<CONFIG:Debug>,3,1>)
```

안쪽부터 읽습니다. `$<CONFIG:Debug>`는 지금 계산하는 구성이 Debug면 `1`, 아니면 `0`이 됩니다. `$<IF:조건,참일 때,거짓일 때>`는 그 1과 0으로 둘 중 하나를 고릅니다.

| 구성 | `$<CONFIG:Debug>` | 전체 |
|------|:---:|------|
| Debug | `1` | `LOG_LEVEL=3` |
| Release | `0` | `LOG_LEVEL=1` |

거짓일 때 아무것도 넣지 않으려면 짧은 형태 `$<$<CONFIG:Debug>:DEBUG_MODE>`를 씁니다. Ninja 하나만 쓰더라도 얻는 것이 있습니다. `-DCMAKE_BUILD_TYPE=debug`처럼 소문자로 주면 `STREQUAL "Debug"`는 거짓이라 레벨이 1이 됐고, `$<CONFIG:Debug>`는 대소문자를 가리지 않아 3이 됐습니다.

대신 구성 단계에는 값이 아직 없습니다. `message("$<CONFIG>")`는 식을 글자 그대로 찍고, `if()`에 넣어도 비교할 수 없습니다. 계산된 값은 생성 단계에 파일로 적어서 봅니다. 아래 줄을 `CMakeLists.txt` 끝에 잠시 넣으면 빌드하기 전에 `build/level-Debug.txt` 같은 파일이 구성마다 생깁니다. 파일 이름에 `$<CONFIG>`를 넣어야 구성끼리 덮어쓰지 않습니다.

```cmake
file(GENERATE OUTPUT "${CMAKE_BINARY_DIR}/level-$<CONFIG>.txt"
    CONTENT "$<IF:$<CONFIG:Debug>,3,1>\n")
```

자주 만나는 식은 이 정도입니다.

| 식 | 뜻 |
|----|----|
| `$<CONFIG:Debug>` | Debug 구성이면 1 |
| `$<CXX_COMPILER_ID:GNU,Clang,AppleClang>` | C++ 컴파일러가 GCC나 Clang이면 1. macOS의 컴파일러는 이름이 `AppleClang`이라 따로 적음 |
| `$<PLATFORM_ID:Linux>` | 대상 플랫폼이 Linux면 1 |
| `$<AND:a,b>`, `$<OR:a,b>`, `$<NOT:a>` | 1과 0을 묶기 |
| `$<BOOL:값>` | 변수 값을 1이나 0으로. `$<$<BOOL:${USE_LOG}>:LOG>` |
| `$<TARGET_FILE:app>` | 빌드된 `app` 파일의 전체 경로 |
| `$<BUILD_INTERFACE:...>`, `$<INSTALL_INTERFACE:...>` | 빌드 폴더에서 쓸 때와 설치된 뒤에 쓸 때의 내용([Ch 7](/blog/tools/build/cmake/chapter07-install)) |

식 안에 공백이 들어가면 CMake가 먼저 인자로 잘라 버립니다. 옵션을 둘 이상 넣을 때는 세미콜론으로 나누고 전체를 따옴표로 묶어 `"$<$<CONFIG:Debug>:-Wall;-Wextra>"`처럼 씁니다.

컴파일러나 플랫폼은 구성 단계에 이미 정해져 있으므로 `if(MSVC)`, `if(CMAKE_CXX_COMPILER_ID STREQUAL "GNU")`, `if(WIN32)`로 갈라도 됩니다. 생성 단계로 미뤄야 하는 것은 **빌드할 때 고르는 구성**에 따라 달라지는 값입니다.

## 고친 파일

네 가지를 모두 반영했습니다. 레벨은 한 줄이 되어 `pick_level()`이 필요 없어졌습니다. `foreach(name ${names})`는 `foreach(name IN LISTS names)`로 적었습니다. 결과는 같고, 목록 변수를 돈다는 뜻이 드러납니다. `add_sensors()`에는 따옴표를 빠뜨린 호출을 잡는 검사를 넣었습니다. 목록이 나뉘어 들어오면 `ARGC`가 2보다 커지기 때문입니다.

```cmake title="CMakeLists.txt"
cmake_minimum_required(VERSION 3.25)
project(sensor_log LANGUAGES CXX)

set(temp "${CMAKE_BINARY_DIR}/temp")   # directory for scratch files
set(SENSORS temp humid)

function(add_sensors target names)
    if(ARGC GREATER 2)
        message(FATAL_ERROR "add_sensors: quote the sensor list")
    endif()
    foreach(name IN LISTS names)
        string(TOUPPER "${name}" upper)
        target_compile_definitions(${target} PRIVATE SENSOR_${upper})
        if("${name}" STREQUAL "temp")
            target_compile_definitions(${target} PRIVATE TEMP_IN_CELSIUS)
        endif()
    endforeach()
endfunction()

add_executable(app main.cpp)
target_compile_definitions(app PRIVATE LOG_LEVEL=$<IF:$<CONFIG:Debug>,3,1>)
add_sensors(app "${SENSORS}")
```

생성기를 바꾸므로 새 폴더에 구성합니다. 쓰던 폴더에 다른 `-G`를 주면 CMake가 거절합니다.

```bash
cmake -S . -B build-multi -G "Ninja Multi-Config"
cmake --build build-multi --config Debug
cmake --build build-multi --config Release
./build-multi/Debug/app
./build-multi/Release/app
```

Debug는 `log level 3`, Release는 `log level 1`이고 나머지 세 줄은 같습니다. 호출에서 따옴표를 다시 빼면 이번에는 구성이 멈춥니다.

```text
CMake Error at CMakeLists.txt:9 (message):
  add_sensors: quote the sensor list
Call Stack (most recent call first):
  CMakeLists.txt:22 (add_sensors)
```

이 검사는 목록에 원소가 하나뿐이면 따옴표가 없어도 통과시킵니다. 그때는 결과도 맞지만, 센서를 하나 더 넣는 날 멈춥니다. 소스 목록처럼 몇 개든 받고 싶은 함수라면 검사 대신 `ARGN`을 씁니다. `add_executable(${target} ${ARGN})`처럼 남는 인자를 그대로 넘기면 부르는 쪽에서 따옴표를 신경 쓰지 않아도 됩니다.

## 자주 찾는 문법

타겟이 필요 없는 문법은 프로젝트 없이 `cmake -P 파일`로 바로 돌려 볼 수 있습니다. 표에 적은 결과를 한꺼번에 확인하는 파일입니다.

```cmake title="language-check.cmake"
cmake_minimum_required(VERSION 3.25)

set(NAMES temp humid co2)
list(APPEND NAMES press)
list(REMOVE_ITEM NAMES humid)
list(LENGTH NAMES count)
list(GET NAMES -1 last)
list(FILTER NAMES INCLUDE REGEX "^[a-z]+$")
message("list: ${count} ${last} ${NAMES}")

string(REPLACE "." "_" macro "fw-2.7.1")
string(SUBSTRING "fw-2.7.1" 3 3 short)
string(STRIP "  temp  " stripped)
message("string: ${macro} ${short} [${stripped}]")

string(REGEX MATCH "[0-9]+" first "fw-2.7.1")
string(REGEX MATCHALL "[0-9]+" parts "fw-2.7.1")
string(REGEX REPLACE "[0-9]+" "N" shape "fw-2.7.1")
message("regex: ${first} ${parts} ${shape}")

math(EXPR sum "1 + 2 * 3")
math(EXPR quotient "10 / 3")
message("math: ${sum} ${quotient}")

foreach(i RANGE 1 10 4)
    list(APPEND range ${i})
endforeach()
set(n 0)
while(n LESS 3)
    math(EXPR n "${n} + 1")
endwhile()
message("loop: ${range} n=${n}")
```

```text
$ cmake -P language-check.cmake
list: 3 press temp;press
string: fw-2_7_1 2.7 [temp]
regex: 2 2;7;1 fw-N.N.N
math: 7 3
loop: 1;5;9 n=3
```

| 명령 | 알아 둘 점 |
|------|------------|
| `list(APPEND/GET/REMOVE_ITEM/FILTER/SORT ...)` | 첫 인자는 `${NAMES}`가 아니라 변수 **이름** `NAMES`. 번호는 0부터, `-1`은 마지막 |
| `string(REPLACE/SUBSTRING/TOUPPER/STRIP ...)` | 결과를 받을 변수 이름을 넘김. `SUBSTRING`은 시작과 길이 |
| `string(REGEX MATCH/MATCHALL/REPLACE ...)` | `MATCH`는 첫 번째 하나, `MATCHALL`은 목록 |
| `math(EXPR ...)` | 정수만. `10 / 3`은 3 |
| `foreach(x IN LISTS NAMES)` | 여기도 변수 이름. `RANGE 5`는 0부터 5까지 여섯 번 |
| `while(n LESS 3)` | `if()`와 같은 규칙이라 `n`만 써도 값을 읽음 |
| `$ENV{HOME}`, `set(ENV{X} v)` | 환경 변수. 바꾼 값은 이번 CMake 실행과 거기서 띄운 프로그램에만 적용되고 빌드 단계에는 남지 않음 |

`message()`의 첫 인자로 심각한 정도를 정합니다. `STATUS`와 `WARNING`은 찍고 계속 진행하고, `FATAL_ERROR`는 그 자리에서 멈춥니다. `SEND_ERROR`는 남은 스크립트를 끝까지 실행하지만, 빌드 파일은 만들지 않고 종료 코드 1로 끝납니다. 이름을 틀리면 오류가 되지 않습니다. `message(FATAL "...")`은 `FATAL`까지 보통 글자로 찍고 지나갑니다.

`cmake_minimum_required()`는 이 언어의 규칙도 함께 고릅니다. `CMP0054`처럼 번호가 붙은 정책마다 옛 동작 `OLD`와 새 동작 `NEW`가 있고, 선언한 버전까지의 정책이 `NEW`가 됩니다([Ch 1](/blog/tools/build/cmake/chapter01-intro)). 같은 코드가 다른 프로젝트에서 다르게 움직이면 `cmake_policy(GET CMP0054 value)`로 실제 값을 읽어 봅니다. 뜻은 `cmake --help-policy CMP0054`가 알려 줍니다.

## 정리

값이 예상과 다르면 컴파일 명령부터 보고 거꾸로 올라갑니다.

| 보이는 것 | 의심할 자리 | 고치는 법 |
|-----------|-------------|-----------|
| 함수 안에서는 맞는데 밖에서 비어 있음 | 함수·폴더 스코프 | `PARENT_SCOPE`, 또는 타겟 속성으로 |
| 목록의 첫 원소만 처리됨 | 따옴표 없이 넘긴 목록 | `"${LIST}"`, 여러 개를 받으려면 `ARGN` |
| 옵션 두 개가 따옴표에 묶여 컴파일러로 감 | 공백으로 이어 적은 문자열 | `set(FLAGS -Wall -Wextra)`처럼 목록으로 |
| 추적에서 같은 글자끼리 비교하는데 거짓 | 같은 이름의 변수 | `"${name}" STREQUAL "..."` |
| 지운 변수에 옛 값이 나타남 | 같은 이름의 캐시 값 | `CMakeCache.txt`에서 이름 확인([Ch 4](/blog/tools/build/cmake/chapter04-options)) |
| Debug와 Release의 값이 똑같음 | multi-config에서 `CMAKE_BUILD_TYPE`을 읽는 `if()` | `$<CONFIG:Debug>` |

`if()`에서는 비교할 때 따옴표를 붙이고, 켜짐과 꺼짐을 물을 때는 이름만 씁니다. 꼭 있어야 하는 값은 조용히 건너뛰지 말고 `FATAL_ERROR`로 멈춥니다.

## 다음 장 예고

이 장의 `add_sensors()`가 스코프를 걱정하지 않아도 됐던 것은 값을 변수가 아니라 타겟에 붙였기 때문입니다. [Ch 3: 타겟](/blog/tools/build/cmake/chapter03-targets)에서는 이 방식을 넓혀, 라이브러리의 설정을 `PRIVATE`·`PUBLIC`·`INTERFACE`로 필요한 곳에만 전달합니다.

## 참고 자료

- [cmake-language(7), CMake 4.4](https://cmake.org/cmake/help/v4.4/manual/cmake-language.7.html) — 인자가 나뉘는 규칙과 변수 스코프
- [if(), CMake 4.4](https://cmake.org/cmake/help/v4.4/command/if.html) — 거짓으로 보는 값과 변수를 다시 읽는 조건
- [macro(), CMake 4.4](https://cmake.org/cmake/help/v4.4/command/macro.html#macro-vs-function) — 매크로와 함수의 차이
- [cmake-generator-expressions(7), CMake 4.4](https://cmake.org/cmake/help/v4.4/manual/cmake-generator-expressions.7.html) — 제너레이터 표현식 전체 목록

## 관련 항목

- [Ch 1: CMake 소개와 첫 프로젝트](/blog/tools/build/cmake/chapter01-intro) — 구성과 빌드 두 단계, 생성기 선택
- [Ch 4: 옵션과 캐시 변수](/blog/tools/build/cmake/chapter04-options) — `-D`로 준 값이 저장되고 덮이는 순서
- [GNU Make 변수와 자동 변수](/blog/tools/build/gnu-make/chapter03-variables) — 같은 문제를 Make의 `=`와 `:=`는 어떻게 푸는가
