---
title: "CMake 타겟과 라이브러리 — INTERFACE·PUBLIC·PRIVATE 전파"
slug: "tools/build/cmake/chapter03-targets"
date: 2026-06-02T09:03:00
description: "빌드는 성공했는데 라이브러리와 앱이 같은 구조체를 132바이트와 36바이트로 다르게 봅니다. 키워드 하나가 만든 이 버그를 따라가며, 설정마다 PRIVATE·PUBLIC·INTERFACE를 고르는 기준과 설정이 어디까지 전달됐는지 확인하는 법을 정리합니다."
tags: [cmake, build, cpp, library, target]
series: "CMake"
seriesOrder: 3
draft: false
topics: ["tools", "tools/build"]
---

센서 값을 모으는 링 버퍼 라이브러리 `ring`과, 그것을 쓰는 앱 `station`이 있습니다. 경고 하나 없이 빌드됐습니다. 그런데 같은 구조체 `Ring`의 크기를 양쪽에 물으니 답이 다릅니다.

```text
library: 132 bytes
app:     36 bytes
```

앱이 36바이트를 잡아 넘기면 라이브러리는 그것이 132바이트라고 믿고 씁니다. 남의 메모리를 덮어쓰는 버그인데 컴파일러도 링커도 조용합니다. **원인은 `CMakeLists.txt`의 단어 하나**입니다. `PUBLIC`이어야 할 자리에 `PRIVATE`이 있습니다.

이 장은 이 버그를 고치며, 설정을 적을 때마다 만나는 `PRIVATE`, `PUBLIC`, `INTERFACE`를 고르는 기준을 세웁니다. 이어서 설정이 여러 라이브러리를 거쳐 어디까지 가는지, 전달된 결과를 어떻게 확인하는지 봅니다. 출력은 CMake 4.5.2, Ninja 1.13.2, macOS 27.2, AppleClang 21에서 얻었고 긴 경로는 `...`로 줄였습니다.

## 문제의 프로젝트

파일은 다섯 개입니다. 최상위에서는 라이브러리 디렉터리를 더하고 앱을 만듭니다.

```cmake title="CMakeLists.txt"
cmake_minimum_required(VERSION 3.25)
project(station LANGUAGES CXX)

add_subdirectory(libs/ring)

add_executable(station src/main.cpp)
target_link_libraries(station PRIVATE Station::ring)
```

라이브러리는 버퍼 크기를 32로 정합니다. 경고 옵션 `-Wall -Wextra`는 GCC와 Clang의 것입니다. MSVC까지 지원할 때 나눠 적는 법은 [Ch 8](/blog/tools/build/cmake/chapter08-best-practices#컴파일-경고-타겟)에 있습니다.

```cmake title="libs/ring/CMakeLists.txt"
add_library(ring STATIC src/ring.cpp)
add_library(Station::ring ALIAS ring)

target_include_directories(ring PUBLIC include)
target_compile_features(ring PUBLIC cxx_std_17)
target_compile_options(ring PRIVATE -Wall -Wextra)
target_compile_definitions(ring PRIVATE RING_CAPACITY=32)
```

헤더는 크기가 주어지지 않으면 8을 씁니다. 이 기본값이 문제를 조용하게 만듭니다. 이어지는 `ring.cpp`는 값을 하나씩 돌려 가며 저장하고, 자기가 본 `Ring`의 크기를 돌려주는 함수를 하나 더 둡니다.

```cpp title="libs/ring/include/ring/ring.h"
#pragma once
#include <cstddef>

#ifndef RING_CAPACITY
#define RING_CAPACITY 8
#endif

struct Ring {
    int samples[RING_CAPACITY];
    int count;
};

void ring_push(Ring& ring, int sample);
std::size_t ring_bytes_in_library();
```

```cpp title="libs/ring/src/ring.cpp"
#include <ring/ring.h>

void ring_push(Ring& ring, int sample) {
    ring.samples[ring.count % RING_CAPACITY] = sample;
    ring.count++;
}

std::size_t ring_bytes_in_library() { return sizeof(Ring); }
```

앱은 라이브러리가 본 크기와 자기가 본 크기를 찍습니다.

```cpp title="src/main.cpp"
#include <cstdio>
#include <ring/ring.h>

int main() {
    std::printf("library: %zu bytes\n", ring_bytes_in_library());
    std::printf("app:     %zu bytes\n", sizeof(Ring));
}
```

`--verbose`를 주면 실제 컴파일 명령이 보입니다.

```bash
cmake -S . -B build -G Ninja
cmake --build build --verbose
./build/station
```

두 소스의 명령을 필요한 부분만 남기면 원인이 드러납니다.

```text
c++ -DRING_CAPACITY=32 -I.../libs/ring/include -std=gnu++17 -Wall -Wextra ... -c .../libs/ring/src/ring.cpp
c++  -I.../libs/ring/include -std=gnu++17 ... -c .../src/main.cpp
```

`-DRING_CAPACITY=32`가 `ring.cpp`에만 있습니다. 앱은 같은 헤더를 읽으면서 기본값 8로 구조체를 만들었습니다. 반대로 `-I`와 `-std`는 앱에 적은 적이 없는데 전달됐습니다. 이 차이를 만든 것이 키워드입니다.

## 타겟은 설정의 묶음이다

`add_library`와 `add_executable`은 **타겟**(target)을 만듭니다. 타겟은 만들 파일의 이름이면서, 그 파일을 만들 때 필요한 설정을 담는 상자입니다. `target_*` 명령은 이 상자에 설정을 넣습니다.

| 명령 | 넣는 것 |
| --- | --- |
| `target_include_directories` | 헤더를 찾을 경로 (`-I`) |
| `target_compile_definitions` | 매크로 (`-D`) |
| `target_compile_options` | 그 밖의 컴파일 옵션 |
| `target_compile_features` | 필요한 C++ 표준 (`cxx_std_17`) |
| `target_link_libraries` | 링크할 타겟과 라이브러리 |
| `target_link_options` | 링커 옵션 |

옛 방식인 `include_directories()`나 `CMAKE_CXX_FLAGS`는 상자가 아니라 디렉터리 전체에 설정을 뿌립니다. 그 아래 모든 타겟이 필요 없는 설정까지 받고, 다른 프로젝트가 라이브러리를 가져갈 때는 무엇이 필요한지 알 길이 없습니다. 타겟에 붙이면 `target_link_libraries` 한 줄로 필요한 것만 따라갑니다.

## 가시성 키워드: PRIVATE, PUBLIC, INTERFACE

상자에는 칸이 둘 있습니다. 하나는 **자기를 컴파일할 때** 쓰는 칸, 다른 하나는 **자기를 링크한 쪽에 건네주는** 칸입니다. 키워드는 어느 칸에 넣을지를 정합니다.

![ring 타겟의 설정 전달. PRIVATE인 -Wall -Wextra는 ring.cpp를 컴파일할 때만 쓰인다. PUBLIC인 include 경로와 RING_CAPACITY는 ring.cpp와 main.cpp 양쪽에 간다. INTERFACE는 main.cpp에만 간다](/images/blog/cmake/diagrams/ch03-visibility-propagation.svg)

가운데의 설정이 어느 쪽 화살표를 갖는지만 보면 됩니다. CMake 문서는 건네주는 칸의 내용을 사용 요구사항(usage requirement)이라고 부릅니다. "나를 쓰려면 이것이 필요하다"는 뜻입니다.

이제 버그를 고칩니다. `RING_CAPACITY`는 헤더에 나오고, 앱도 그 헤더를 읽습니다. 양쪽에 다 가야 하므로 `PUBLIC`입니다.

```cmake
target_compile_definitions(ring PUBLIC RING_CAPACITY=32)
```

```text
library: 132 bytes
app:     132 bytes
```

같은 자리에 `INTERFACE`를 적으면 버그가 뒤집힙니다. 이번에는 라이브러리가 36바이트, 앱이 132바이트라고 답합니다.

### 고르는 질문 두 개

설정을 하나 적을 때마다 두 가지를 묻습니다.

1. 내 `.cpp`를 컴파일할 때 필요한가?
2. **내 공개 헤더를 읽는 쪽도** 필요한가?

| 1번 | 2번 | 키워드 | 예 |
| --- | --- | --- | --- |
| 예 | 아니요 | `PRIVATE` | 경고 옵션, 내부 헤더 경로 `src/`, 구현에만 쓰는 라이브러리 |
| 예 | 예 | `PUBLIC` | 공개 헤더 경로, 헤더의 `#if`에 나오는 매크로, 헤더에 타입이 나오는 라이브러리 |
| 아니요 | 예 | `INTERFACE` | `.cpp`가 없는 헤더 전용 라이브러리의 모든 설정 |

2번이 헷갈리면 헤더 파일을 열어 봅니다. 그 매크로나 그 라이브러리의 이름이 헤더에 나오면 "예"입니다. 실행 파일은 보통 아무도 링크하지 않으므로 모두 `PRIVATE`으로 적습니다.

### 틀렸을 때 조용한 쪽과 시끄러운 쪽

잘못 고른 키워드가 언제나 이번처럼 숨지는 않습니다. `target_include_directories`를 `PRIVATE`으로 바꾸면 앱 컴파일이 바로 멈춥니다.

```text
.../src/main.cpp:2:10: fatal error: 'ring/ring.h' file not found
```

헤더 경로와 라이브러리는 빠지면 오류가 나고, **매크로는 빠져도 `#ifndef` 기본값이나 `#if`의 거짓 쪽으로 조용히 넘어갑니다.** 그래서 공개 헤더에 나오는 매크로가 가장 위험합니다. 앱과 맞아야 하는 매크로라면 기본값을 두지 않는 편이 낫습니다.

```cpp
#ifndef RING_CAPACITY
#error "RING_CAPACITY must come from the ring target"
#endif
```

이렇게 바꾸면 처음의 `PRIVATE` 실수도 `main.cpp`를 컴파일할 때 드러납니다.

반대로 무엇이든 `PUBLIC`으로 적는 것도 답이 아닙니다. `-Werror`가 `PUBLIC`이면 내 라이브러리를 쓰는 모든 프로젝트가 그 옵션을 받아, 남의 코드에 있던 경고 때문에 빌드가 깨집니다.

## 여러 단계를 거치면 어디까지 가나

실제 프로젝트에서는 라이브러리가 라이브러리를 씁니다. `station`은 `sensor`만 쓰고, `sensor`가 안에서 `ring`을 쓴다고 합시다.

```cmake
add_library(sensor src/sensor.cpp)
target_include_directories(sensor PUBLIC include)
target_link_libraries(sensor PRIVATE Station::ring)   # or PUBLIC

add_executable(station src/main.cpp)
target_link_libraries(station PRIVATE sensor)
```

`target_link_libraries`의 키워드도 같은 뜻입니다. `ring`의 사용 요구사항을 `sensor`를 쓰는 쪽까지 이어 줄지를 정합니다. `main.cpp`의 컴파일 명령과 `station`의 링크 명령에 무엇이 나타나는지 비교했습니다.

| `sensor`가 `ring`을 | `main.cpp`가 받는 것 | 링크, 정적 라이브러리 | 링크, 공유 라이브러리 |
| --- | --- | --- | --- |
| `PRIVATE` | `sensor`의 헤더 경로만 | `libsensor.a libring.a` | `libsensor.dylib` |
| `PUBLIC` | `ring`의 헤더 경로와 매크로도 | `libsensor.a libring.a` | `libsensor.dylib libring.dylib` |

판단 기준은 앞의 질문 그대로입니다. `sensor.h`가 `ring.h`를 포함하면 `PUBLIC`, `sensor.cpp`에서만 포함하면 `PRIVATE`입니다. `PRIVATE`이면 나중에 `ring`을 다른 것으로 바꿔도 앱은 다시 컴파일할 필요가 없습니다.

표의 첫 줄에서 정적 라이브러리는 예외처럼 보입니다. `PRIVATE`인데도 `libring.a`가 링크에 들어갑니다. 정적 라이브러리는 오브젝트 파일을 모은 것이라 그 안에서 부른 `ring_push`가 아직 연결되지 않았습니다. CMake가 최종 링크에만 `libring.a`를 더해 주고, 헤더 경로와 매크로는 막습니다. 그래서 `main.cpp`가 몰래 `ring.h`를 포함하면 여전히 `file not found`입니다.

### 서로를 링크하면

`ring`과 `sensor`가 서로를 링크하면 결과는 종류에 따라 갈립니다. 정적 라이브러리끼리는 `libsensor.a libring.a libsensor.a libring.a`처럼 반복해서 링크하고 넘어갑니다. 공유 라이브러리가 끼면 생성 단계에서 멈춥니다.

```text
CMake Error: The inter-target dependency graph contains the following strongly connected component (cycle):
  "ring" of type SHARED_LIBRARY
    depends on "sensor" (weak)
  "sensor" of type SHARED_LIBRARY
    depends on "ring" (weak)
At least one of these targets is not a STATIC_LIBRARY.  Cyclic dependencies are allowed only among static libraries.
```

통과하더라도 둘은 따로 떼어 쓸 수 없는 한 덩어리입니다. 둘이 함께 쓰는 부분을 세 번째 타겟으로 떼어 내면 방향이 한쪽으로 정리됩니다.

## 라이브러리의 종류

`add_library`의 둘째 인자가 결과물을 정합니다.

| 종류 | 만드는 것 | 고를 때 |
| --- | --- | --- |
| `STATIC` | `.a`, `.lib` | 실행 파일 하나에 다 넣을 때. 펌웨어는 대개 이것 |
| `SHARED` | `.so`, `.dylib`, `.dll` | 여러 프로그램이 함께 쓰거나 따로 교체할 때 |
| `INTERFACE` | 없음 | 헤더만 있는 라이브러리, 설정만 모은 타겟 |
| `OBJECT` | `.o`만 | 아카이브 없이 여러 타겟에 같은 오브젝트를 넣을 때 |
| (생략) | `STATIC` 또는 `SHARED` | 쓰는 사람이 고르게 할 때 |

종류를 생략하면 `BUILD_SHARED_LIBS`가 정하고, 이 값이 없으면 정적입니다. 이 변수는 캐시에 남습니다. 한 번 `-DBUILD_SHARED_LIBS=ON`으로 구성한 디렉터리는 다음에 아무 옵션 없이 구성해도 공유 라이브러리를 만듭니다. 되돌리려면 `OFF`를 직접 적습니다.

`OBJECT`에는 함정이 하나 있습니다. `target_link_libraries(app PRIVATE common)`은 오브젝트와 사용 요구사항을 함께 넘기지만, 소스 목록에 `$<TARGET_OBJECTS:common>`을 적으면 오브젝트만 들어가고 `common`의 `PUBLIC` 매크로와 헤더 경로는 오지 않습니다.

## 디렉터리를 나눠도 타겟은 보인다

`add_subdirectory(libs/ring)`은 그 디렉터리의 `CMakeLists.txt`를 읽습니다. 변수와 타겟은 이때 다르게 움직입니다.

- **변수**는 안으로만 들어갑니다. 하위 디렉터리에서 바꾼 값은 밖에서 보이지 않습니다([Ch 2](/blog/tools/build/cmake/chapter02-language#함수가-정한-값은-함수와-함께-사라진다)의 함수와 같습니다).
- **타겟**은 프로젝트 전체에서 보입니다. 그래서 최상위에서 `Station::ring`을 바로 링크할 수 있었습니다.

이 차이가 "설정을 변수로 주고받지 말고 타겟에 붙이라"는 조언의 실제 이유입니다. 하위 디렉터리가 `RING_FLAGS` 변수를 만들어 올려 보내는 대신 `ring` 타겟에 붙이면, 링크하는 곳이 어디든 따라갑니다.

예외가 하나 있습니다. `find_package`가 만드는 imported 타겟은 부른 디렉터리와 그 아래에서만 보입니다. 하위 디렉터리에서 찾은 패키지를 최상위에서 쓰려다 `target was not found`를 만나면 `find_package`를 최상위로 옮깁니다. 3.24부터는 `find_package(... GLOBAL)`도 됩니다.

가져온 저장소의 예제나 테스트까지 빌드되는 것이 싫다면 `add_subdirectory(third_party/x EXCLUDE_FROM_ALL)`을 씁니다. 내 타겟이 링크하는 것만 빌드됩니다.

### 전형적인 배치

공개 헤더와 내부 헤더를 다른 디렉터리에 두면 키워드가 저절로 정해집니다.

```text
libs/ring/
├── CMakeLists.txt
├── include/ring/ring.h     # PUBLIC include
└── src/
    ├── ring.cpp
    └── ring_impl.h         # PRIVATE src
```

`include/` 아래에 `ring/`을 한 겹 더 두면 `#include <ring/ring.h>`처럼 어느 라이브러리의 헤더인지 이름에 남습니다. 설치까지 할 라이브러리는 경로를 `BUILD_INTERFACE`와 `INSTALL_INTERFACE`로 나눠 적습니다. 이 부분은 [Ch 7](/blog/tools/build/cmake/chapter07-install)에서 다룹니다.

## 이름과 문법에서 틀리는 곳

### 별칭 없이 사용

`add_library(Station::ring ALIAS ring)`은 같은 타겟에 이름을 하나 더 붙입니다. `::`가 든 이름은 타겟으로만 해석되기 때문에 오타를 일찍 잡습니다. 별칭 없이 `ring`을 `rnig`로 잘못 적으면 CMake는 시스템 라이브러리 이름이라고 여기고 넘어갑니다. 오류는 링크할 때 나옵니다.

```text
c++ ... -o station  -lrnig
ld: library 'rnig' not found
```

`m`이나 `dl`처럼 CMake 타겟이 없는 시스템 라이브러리는 이 규칙을 써서 이름만 적습니다. 스레드 라이브러리는 `find_package(Threads REQUIRED)`로 찾은 `Threads::Threads`를 씁니다.

`Station::rnig`라고 잘못 적으면 빌드를 시작하기 전에 멈춥니다.

```text
CMake Error at CMakeLists.txt:7 (target_link_libraries):
  Target "station" links to:

    Station::rnig

  but the target was not found.  Possible reasons include:

    * There is a typo in the target name.
    * A find_package call is missing for an IMPORTED target.
    * An ALIAS target is missing.
```

`find_package`로 찾은 타겟도 이름이 `패키지::타겟` 꼴이라, 라이브러리를 소스로 넣든 설치해서 찾든 링크하는 줄이 같아지는 이점도 있습니다.

### 키워드를 적다 말다 하기

`target_link_libraries(station ring)`처럼 키워드를 뺀 옛 형식도 유효하고, 뜻은 `PUBLIC`에 가깝습니다. 하지만 한 타겟에서 두 형식을 섞으면 구성이 멈춥니다.

```text
CMake Error at CMakeLists.txt:8 (target_link_libraries):
  The plain signature for target_link_libraries has already been used with
  the target "station".  All uses of target_link_libraries with a target must
  be either all-keyword or all-plain.
```

처음부터 키워드를 적는 쪽으로 통일합니다.

## 전달된 결과를 확인한다

키워드를 바르게 골랐는지는 추측하지 말고 봅니다. 가장 확실한 것은 앞에서 쓴 `--verbose`의 실제 명령입니다. 이미 빌드된 파일은 명령이 찍히지 않으므로 `--clean-first`를 함께 줍니다.

```bash
cmake --build build --verbose --clean-first | grep main.cpp
```

타겟의 두 칸을 직접 볼 수도 있습니다. `CMakeLists.txt` 끝에 잠깐 넣습니다.

```cmake
get_target_property(own  ring COMPILE_DEFINITIONS)
get_target_property(pass ring INTERFACE_COMPILE_DEFINITIONS)
message(STATUS "own: ${own} / passed on: ${pass}")
```

처음의 `PRIVATE`에서는 건네주는 칸이 비어 있고, `PUBLIC`에서는 양쪽에 있습니다. `pass-NOTFOUND`는 오류가 아니라 그 속성에 값이 없다는 표시입니다.

```text
-- own: RING_CAPACITY=32 / passed on: pass-NOTFOUND
-- own: RING_CAPACITY=32 / passed on: RING_CAPACITY=32
```

속성 이름이 `INTERFACE_`로 시작하면 건네주는 칸입니다.

| 증상 | 의심할 것 | 고치기 |
| --- | --- | --- |
| 라이브러리는 빌드되고 앱에서 헤더를 못 찾는다 | 공개 헤더 경로가 `PRIVATE` | `PUBLIC include` |
| 같은 구조체의 크기나 동작이 양쪽에서 다르다 | 헤더의 매크로가 `PRIVATE` | `PUBLIC`, 헤더에 `#error` |
| 앱이 쓰지 않는 라이브러리 헤더까지 보인다 | 중간 라이브러리가 `PUBLIC`으로 링크 | 헤더에 안 나오면 `PRIVATE` |
| `-l이름`을 못 찾는다 | 타겟 이름 오타 | `::` 별칭 사용 |
| 하위 디렉터리에서 정한 변수가 비어 있다 | 디렉터리 스코프 | 변수 대신 타겟에 붙인다 |
| 옵션을 뺐는데 공유 라이브러리가 나온다 | 캐시의 `BUILD_SHARED_LIBS` | `OFF`를 직접 준다 |

## 정리

- 키워드는 설정을 "내가 컴파일할 때"와 "나를 링크한 쪽" 가운데 어디에 넣을지 정합니다. 공개 헤더에 나오면 `PUBLIC`, 안 나오면 `PRIVATE`, 컴파일할 것이 없으면 `INTERFACE`입니다.
- 경로를 잘못 고르면 오류가 나지만 매크로를 잘못 고르면 조용히 다른 프로그램이 됩니다. 공개 헤더의 매크로에는 `#error`를 둡니다.
- 여러 단계를 거칠 때는 중간 라이브러리의 `target_link_libraries` 키워드가 전달을 잇거나 끊습니다.
- 의심스러우면 `--verbose`로 실제 명령을 봅니다.

## 다음 장 예고

`RING_CAPACITY`를 32로 박아 두는 대신 빌드하는 사람이 정하게 하려면 옵션이 필요합니다. [Ch 4: 옵션과 캐시 변수](/blog/tools/build/cmake/chapter04-options)에서는 `option()`과 캐시로 값을 받아 타겟에 넘기는 방법을 봅니다. 파일을 생성하는 커스텀 타겟은 [Ch 9](/blog/tools/build/cmake/chapter09-modern-advanced#커스텀-타겟--add_custom_command-vs-add_custom_target)에서 따로 다룹니다.

## 참고 자료

- [cmake-buildsystem(7), CMake 4.4](https://cmake.org/cmake/help/v4.4/manual/cmake-buildsystem.7.html) — 타겟과 사용 요구사항의 공식 설명
- [target_link_libraries(), CMake 4.4](https://cmake.org/cmake/help/v4.4/command/target_link_libraries.html) — 키워드 형식, 순환, 오브젝트 라이브러리
- [add_library(), CMake 4.4](https://cmake.org/cmake/help/v4.4/command/add_library.html) — 라이브러리 종류와 별칭

## 관련 항목

- [Ch 2: CMake 언어](/blog/tools/build/cmake/chapter02-language) — 변수가 사라지는 자리와 제너레이터 표현식
- [Ch 5: find_package와 외부 의존성](/blog/tools/build/cmake/chapter05-find-package) — 남이 만든 타겟을 찾아 링크하기
- [Ch 8: Modern CMake 베스트 프랙티스](/blog/tools/build/cmake/chapter08-best-practices) — 타겟 중심 설계를 프로젝트 규모로 넓히기
- [GNU Make 규칙 분석](/blog/tools/build/gnu-make/chapter02-rules) — Make의 타겟은 파일이고 CMake의 타겟은 설정 묶음이라는 차이
