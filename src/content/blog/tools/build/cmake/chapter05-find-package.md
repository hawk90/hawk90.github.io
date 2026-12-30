---
title: "CMake find_package와 외부 의존성 — Module·Config·FetchContent"
slug: "tools/build/cmake/chapter05-find-package"
date: 2026-06-02T09:05:00
description: "라이브러리를 새 버전으로 바꿨는데 CMake는 계속 옛 버전을 링크합니다. find_package가 어느 파일을 골랐는지 확인하고, 탐색 순서와 캐시와 버전 조건으로 원하는 것을 고르게 한 뒤, 없으면 FetchContent로 가져옵니다."
tags: [cmake, build, cpp, dependencies]
series: "CMake"
seriesOrder: 5
draft: false
topics: ["tools", "tools/build"]
---

온도 변환 라이브러리 `thermo`를 1.2.0에서 2.0.0으로 올렸습니다. 새 버전의 경로를 CMake에 알려 주고 다시 빌드했는데, 프로그램은 이렇게 답합니다.

```text
ninja: no work to do.
thermo 1.2.0: 25 C = 77 F
```

오류는 없습니다. **CMake는 어떤 `thermo`를 골랐고, 왜 새것을 보지 않았을까요?** `find_package`는 여러 곳을 정해진 순서로 뒤져 처음 맞는 것을 쓰고, 그 답을 기억합니다. 그래서 "못 찾음"보다 "엉뚱한 것을 찾음"이 더 골치 아픕니다.

이 장은 `thermo`를 두 버전으로 설치해 놓고, CMake가 고른 것을 확인하는 법과 고르게 만드는 법을 차례로 봅니다. 마지막에는 설치돼 있지 않을 때 소스를 가져오는 FetchContent를 씁니다. 네트워크 없이 모두 따라 할 수 있습니다. 출력은 CMake 4.5.2, Ninja 1.13.2, macOS 27.2, AppleClang 21에서 얻었고, 작업 디렉터리의 긴 경로는 `...`로 줄였습니다.

## 실험 준비 — 같은 라이브러리 두 버전

라이브러리는 헤더 하나입니다. 버전은 매크로로 넘겨, 어느 쪽이 쓰였는지 프로그램이 스스로 말하게 합니다.

```cpp title="thermo/include/thermo.h"
#pragma once
inline double to_fahrenheit(double c) { return c * 9.0 / 5.0 + 32.0; }
```

아래 파일은 이 라이브러리를 설치하는 쪽입니다. 지금 볼 것은 끝부분에서 `thermo-config.cmake`와 버전 파일을 함께 설치한다는 점뿐입니다. 자세한 뜻은 [Ch 7](/blog/tools/build/cmake/chapter07-install)에서 다룹니다.

```cmake title="thermo/CMakeLists.txt"
cmake_minimum_required(VERSION 3.25)
set(THERMO_VERSION 2.0.0 CACHE STRING "Version to install")
project(thermo VERSION ${THERMO_VERSION} LANGUAGES NONE)
include(CMakePackageConfigHelpers)

add_library(thermo INTERFACE)
add_library(thermo::thermo ALIAS thermo)
target_include_directories(thermo INTERFACE
    $<BUILD_INTERFACE:${PROJECT_SOURCE_DIR}/include>
    $<INSTALL_INTERFACE:include>)
target_compile_definitions(thermo INTERFACE THERMO_VERSION="${PROJECT_VERSION}")

install(DIRECTORY include/ DESTINATION include)
install(TARGETS thermo EXPORT thermo)
install(EXPORT thermo FILE thermo-config.cmake NAMESPACE thermo::
    DESTINATION lib/cmake/thermo)
write_basic_package_version_file(thermo-config-version.cmake
    COMPATIBILITY SameMajorVersion ARCH_INDEPENDENT)
install(FILES "${PROJECT_BINARY_DIR}/thermo-config-version.cmake"
    DESTINATION lib/cmake/thermo)
```

쓰는 쪽은 `find_package`로 찾고 타겟 이름으로 연결합니다.

```cmake title="app/CMakeLists.txt"
cmake_minimum_required(VERSION 3.25)
project(station LANGUAGES CXX)

find_package(thermo REQUIRED)

add_executable(station main.cpp)
target_link_libraries(station PRIVATE thermo::thermo)
```

```cpp title="app/main.cpp"
#include <cstdio>
#include <thermo.h>

int main() {
    std::printf("thermo %s: 25 C = %.0f F\n", THERMO_VERSION, to_fahrenheit(25));
}
```

두 버전을 서로 다른 디렉터리에 설치합니다. 컴파일할 것이 없어 곧바로 설치할 수 있습니다.

```bash
export CMAKE_GENERATOR=Ninja
for v in 1.2.0 2.0.0; do
    cmake -S thermo -B build-thermo-$v -DTHERMO_VERSION=$v
    cmake --install build-thermo-$v --prefix "$PWD/opt/thermo-$v"
done
```

## 오류 메시지가 알려 주는 것

경로를 알려 주지 않고 앱을 구성하면 실패합니다. 길지만 필요한 정보가 다 들어 있습니다.

```text
$ cmake -S app -B build
CMake Error at CMakeLists.txt:4 (find_package):
  By not providing "Findthermo.cmake" in CMAKE_MODULE_PATH this project has
  asked CMake to find a package configuration file provided by "thermo", but
  CMake did not find one.

  Could not find a package configuration file provided by "thermo" with any
  of the following names:

    thermo.cps
    thermoConfig.cmake
    thermo-config.cmake

  Add the installation prefix of "thermo" to CMAKE_PREFIX_PATH or set
  "thermo_DIR" to a directory containing one of the above files.  If "thermo"
  provides a separate development package or SDK, be sure it has been
  installed.
```

CMake가 찾아다닌 것은 `.so`나 헤더가 아닙니다. 첫 문단은 `Findthermo.cmake`를, 둘째 문단은 `thermo-config.cmake`를 찾았다고 말합니다. **`find_package`가 찾는 것은 라이브러리가 아니라 라이브러리를 설명하는 CMake 파일**입니다. 그래서 `.so`가 분명히 있어도 이 파일이 없으면 실패합니다. 목록 맨 앞의 `thermo.cps`는 CMake 4.3부터 함께 찾는 새 형식(Common Package Specification)의 파일이고, 이 장에서는 쓰지 않습니다. 배포판에서 헤더와 이 파일은 대개 개발용 패키지(`-dev`, `-devel`)에 들어 있습니다.

### 동작 방식 — Module 모드와 Config 모드

두 파일은 만드는 사람이 다릅니다.

| | Module 모드 | Config 모드 |
| --- | --- | --- |
| 찾는 파일 | `Find<이름>.cmake` | `<이름>Config.cmake`, `<이름>-config.cmake` |
| 만드는 쪽 | CMake 또는 내 프로젝트 | 라이브러리 자신 |
| 하는 일 | 헤더와 라이브러리를 직접 찾아본다 | 설치할 때 적어 둔 위치를 알려 준다 |
| 예 | `FindZLIB`, `FindOpenSSL`, `FindThreads` | fmt, nlohmann_json, `thermo` |

Config 파일은 라이브러리와 함께 설치되므로 버전과 위치가 정확합니다. Module은 CMake로 만들지 않은 오래된 라이브러리를 위한 것입니다. `find_package(thermo)`처럼 모드를 적지 않으면 **Module을 먼저, 없으면 Config를** 찾습니다. 오류 메시지의 두 문단이 바로 이 순서입니다.

![find_package의 탐색 순서. Findthermo.cmake가 있으면 Module 모드로 끝난다. 없으면 Config 모드로 넘어가 캐시의 thermo_DIR, thermo_ROOT, CMAKE_PREFIX_PATH, PATH와 시스템 경로를 차례로 보고, 모두 없으면 오류를 낸다](/images/blog/cmake/diagrams/ch05-find-package-modes.svg)

위에서 아래로, 먼저 맞는 곳에서 멈춥니다. 이 장에서 겪을 문제는 모두 "내가 기대한 칸보다 위에서 멈췄다"는 한 문장으로 설명됩니다.

어느 쪽이든 찾고 나면 `thermo::thermo` 같은 **imported 타겟**이 생깁니다. 이 타겟에 헤더 경로와 매크로가 붙어 있어 `target_link_libraries` 한 줄이면 모두 전달됩니다([Ch 3](/blog/tools/build/cmake/chapter03-targets)).

## 경로를 알려 준다

설치 위치를 `CMAKE_PREFIX_PATH`로 줍니다. 헤더나 `lib`가 아니라 그 위의 **설치 루트**를 적습니다.

```text
$ cmake -S app -B build -DCMAKE_PREFIX_PATH="$PWD/opt/thermo-1.2.0"
$ cmake --build build && ./build/station
thermo 1.2.0: 25 C = 77 F
```

어느 파일을 골랐는지는 캐시에 남습니다. 패키지 문제를 만나면 가장 먼저 볼 줄입니다.

```text
$ grep thermo_DIR build/CMakeCache.txt
thermo_DIR:PATH=.../opt/thermo-1.2.0/lib/cmake/thermo
```

경로를 주는 방법은 몇 가지이고, 위에 있는 것이 이깁니다.

| 방법 | 언제 쓰나 |
| --- | --- |
| `-Dthermo_DIR=<Config 파일이 있는 디렉터리>` | 이 파일이라고 못 박을 때 |
| `-Dthermo_ROOT=<설치 루트>` | 패키지 하나만 다른 곳에서 가져올 때 |
| `-DCMAKE_PREFIX_PATH=<설치 루트;설치 루트>` | 여러 패키지가 든 곳을 알려 줄 때 |
| 환경 변수 `CMAKE_PREFIX_PATH` | 셸이나 CI 전체에 적용할 때 |

`CMAKE_PREFIX_PATH`에 2.0.0을, `thermo_ROOT`에 1.2.0을 함께 주면 1.2.0이 선택됩니다. 목록을 나누는 글자도 다릅니다. CMake 변수는 어디서나 세미콜론이고, 환경 변수는 운영체제의 경로 구분자(Unix는 콜론, Windows는 세미콜론)입니다. 세미콜론은 셸에서 명령의 끝이므로 따옴표로 감쌉니다.

## 새 버전을 줬는데 옛것을 쓴다

이제 처음의 문제를 만듭니다. 같은 빌드 디렉터리에 2.0.0의 경로를 줍니다.

```text
$ cmake -S app -B build -DCMAKE_PREFIX_PATH="$PWD/opt/thermo-2.0.0"
...
CMake Warning (unused-cli):
  Manually-specified variables were not used by the project:

    CMAKE_PREFIX_PATH
...
$ cmake --build build && ./build/station
ninja: no work to do.
thermo 1.2.0: 25 C = 77 F
$ grep 'thermo_DIR\|PREFIX_PATH' build/CMakeCache.txt
CMAKE_PREFIX_PATH:UNINITIALIZED=.../opt/thermo-2.0.0
thermo_DIR:PATH=.../opt/thermo-1.2.0/lib/cmake/thermo
```

경고가 원인을 정확히 말합니다. `CMAKE_PREFIX_PATH`를 **읽지 않았습니다**. 지난번에 찾은 `thermo_DIR`가 캐시에 있고, 그것이 여전히 쓸 만하니 탐색을 하지 않은 것입니다. 두 가지로 풉니다.

```bash
cmake --fresh -S app -B build -DCMAKE_PREFIX_PATH="$PWD/opt/thermo-2.0.0"   # forget the whole cache
cmake -S app -B build -Uthermo_DIR -DCMAKE_PREFIX_PATH="$PWD/opt/thermo-2.0.0"   # forget one answer
```

`--fresh`는 캐시를 모두 지우므로 `-D`로 줬던 다른 옵션도 다시 적어야 합니다. `-U`는 그 이름만 지웁니다. 둘 다 `thermo 2.0.0`이 나옵니다.

## 필요한 버전을 적는다

위 문제가 조용히 지나간 진짜 이유는 앱이 **아무 버전이나 좋다**고 적었기 때문입니다. 버전을 적으면 캐시에 1.2.0이 남아 있어도 조건에 맞지 않아 다시 찾습니다.

```cmake
find_package(thermo 2.0 REQUIRED)
```

숫자의 뜻은 직관과 조금 다릅니다. 두 버전을 1.2.0, 2.0.0 순서로 `CMAKE_PREFIX_PATH`에 넣고 요구 조건만 바꾼 결과입니다.

| 적은 조건 | 고른 버전 | 이유 |
| --- | --- | --- |
| (없음) | 1.2.0 | 목록의 앞에 있다. 최신을 고르지 않는다 |
| `1.0` | 1.2.0 | 1.0 이상이고 메이저가 같다 |
| `2.0` | 2.0.0 | 1.2.0은 건너뛴다 |
| `3` | 오류 | 둘 다 낮다 |
| `2.0 EXACT` | 오류 | `2.0`과 `2.0.0`을 다르게 본다 |
| `1.0...<2` | 1.2.0 | 범위 안에 있다 |
| `1.0...<3` | 오류 | 두 메이저에 걸친 범위를 받지 않는다 |

마지막 줄이 뜻밖입니다. 1.2.0도 2.0.0도 숫자로는 범위 안인데 둘 다 거절됩니다. 판정은 CMake가 아니라 **패키지가 설치한 버전 파일**이 하기 때문입니다. `thermo`는 `COMPATIBILITY SameMajorVersion`, 곧 "메이저가 같아야 호환"이라고 적었습니다. 같은 조건도 `AnyNewerVersion`을 적은 패키지에서는 통과할 수 있습니다. 오류 메시지는 무엇을 보고 왜 거절했는지 나열합니다.

```text
  Could not find a configuration file for package "thermo" that is compatible
  with requested version range "1.0...<3".

  The following configuration files were considered but not accepted:

    .../opt/thermo-1.2.0/lib/cmake/thermo/thermo-config.cmake, version: 1.2.0
      The version found is not compatible with the version requested.
    .../opt/thermo-2.0.0/lib/cmake/thermo/thermo-config.cmake, version: 2.0.0
      The version found is not compatible with the version requested.
```

"못 찾았다"와 "찾았지만 버전이 안 맞는다"는 할 일이 다릅니다. `considered but not accepted`가 있으면 경로는 맞으니 버전을 봅니다.

큰 라이브러리는 쓸 부분을 `COMPONENTS`로 고릅니다. `find_package(Qt6 REQUIRED COMPONENTS Widgets Gui)`처럼 적고, 타겟 이름도 `Qt6::Widgets`처럼 나뉩니다.

## 경로도 버전도 맞는데 다른 것을 쓴다

캐시를 지우고 2.0.0의 경로를 줬는데도 `thermo 0.9.0`이 나온다고 합시다. 이때는 그림의 맨 위 칸을 의심합니다. 예전에 누군가 이런 파일을 `app/cmake/`에 넣어 뒀을 수 있습니다.

```cmake title="Findthermo.cmake"
set(thermo_FOUND TRUE)
add_library(thermo::thermo INTERFACE IMPORTED)
target_include_directories(thermo::thermo INTERFACE
    "${PROJECT_SOURCE_DIR}/../thermo/include")
target_compile_definitions(thermo::thermo INTERFACE THERMO_VERSION="0.9.0")
```

`find_package` 앞에 `list(APPEND CMAKE_MODULE_PATH "${PROJECT_SOURCE_DIR}/cmake")`가 있으면 이 파일이 먼저 잡혀 Module 모드에서 끝납니다. Config는 보지도 않습니다.

`--debug-find-pkg`는 CMake가 본 곳을 모두 찍습니다.

```text
$ cmake --fresh -S app -B build --debug-find-pkg=thermo -DCMAKE_PREFIX_PATH="$PWD/opt/thermo-2.0.0"
CMake Debug Log at CMakeLists.txt:5 (find_package):
  find_package considered the following paths for Findthermo.cmake:

    /opt/homebrew/share/cmake/Modules/Findthermo.cmake

  The file was found at

    .../app/cmake/Findthermo.cmake
```

캐시에 `thermo_DIR`가 아예 없는 것도 Module 모드로 찾았다는 단서입니다. 라이브러리가 Config 파일을 제공한다면 모드를 직접 적는 것이 가장 분명합니다.

```cmake
find_package(thermo 2.0 CONFIG REQUIRED)
```

프로젝트를 고칠 수 없으면 `-DCMAKE_FIND_PACKAGE_PREFER_CONFIG=ON`으로 순서를 뒤집습니다. 이 상태로 다시 구성하자 `thermo 2.0.0`이 나왔습니다.

Module 파일이 없을 때 같은 옵션을 주면 Config 모드가 뒤진 곳이 순서대로 나옵니다. `PATH`에 있는 디렉터리의 윗단계도 들어 있어, 직접 설치한 적 없는 `/usr/local`이나 `/opt/homebrew`의 라이브러리가 잡히는 까닭을 볼 수 있습니다. 패키지 하나만 못 찾은 것으로 하고 싶으면 `-DCMAKE_DISABLE_FIND_PACKAGE_<이름>=ON`을 줍니다. `REQUIRED`로 찾는 패키지에는 쓸 수 없습니다.

## 없어도 되는 의존성

`REQUIRED`를 빼면 못 찾아도 계속합니다. 대신 찾았는지 확인하는 책임이 넘어옵니다. 확인 없이 타겟을 연결하면 구성의 마지막 단계에서 이렇게 멈춥니다.

```text
CMake Error at CMakeLists.txt:7 (target_link_libraries):
  Target "station" links to:

    thermo::thermo

  but the target was not found.  Possible reasons include:

    * There is a typo in the target name.
    * A find_package call is missing for an IMPORTED target.
    * An ALIAS target is missing.
```

`<이름>_FOUND`로 감싸고, 코드에는 매크로로 알립니다. `QUIET`은 못 찾았다는 경고를 끕니다.

```cmake
find_package(thermo 2.0 QUIET)
if(thermo_FOUND)
    target_link_libraries(station PRIVATE thermo::thermo)
    target_compile_definitions(station PRIVATE HAS_THERMO)
endif()
```

이 방식은 같은 소스가 컴퓨터마다 다른 프로그램이 된다는 뜻이기도 합니다. 배포할 빌드라면 [Ch 4](/blog/tools/build/cmake/chapter04-options)의 옵션으로 켜고 끄고, 켰을 때는 `REQUIRED`로 찾는 편이 안전합니다.

## FetchContent — 소스를 가져와 함께 빌드한다

지금까지는 누군가 라이브러리를 설치해 뒀다고 가정했습니다. FetchContent는 구성 단계에서 소스를 내려받아 내 프로젝트의 일부로 빌드합니다. 팀원과 CI가 같은 소스를 쓰게 되고, 라이브러리 안까지 디버거로 들어갈 수 있습니다. 대신 빌드 시간이 늘고 첫 구성에 네트워크가 필요합니다.

```cmake
include(FetchContent)

FetchContent_Declare(
    googletest
    GIT_REPOSITORY https://github.com/google/googletest.git
    GIT_TAG        v1.15.2
)
set(INSTALL_GTEST OFF CACHE BOOL "" FORCE)   # must come before MakeAvailable

FetchContent_MakeAvailable(googletest)
```

`FetchContent_Declare`는 어디서 가져올지 적기만 하고, `FetchContent_MakeAvailable`이 실제로 내려받아 `add_subdirectory()`처럼 포함합니다. 그래서 가져온 프로젝트의 옵션은 **그 앞에서** 정합니다. 뒤에 적으면 이미 구성이 끝나 이번 빌드에는 반영되지 않습니다.

무엇을 고정할지도 정합니다. `GIT_TAG`에 브랜치 이름을 쓰면 내일 다른 코드가 됩니다. 태그는 보통 안전하지만 옮길 수 있으므로, 똑같이 재현해야 하면 커밋 해시 전체를 적습니다. 압축 파일은 `URL`과 `URL_HASH SHA256=…`을 함께 적어, 내용이 바뀌면 멈추게 합니다.

## 시스템 우선, FetchContent 폴백

설치된 것이 있으면 쓰고 없을 때만 가져오려면 `FIND_PACKAGE_ARGS`를 더합니다(CMake 3.24부터). 이번에는 원격 저장소 대신 옆 디렉터리의 `thermo` 2.0.0 소스를 씁니다.

```cmake title="app-fetch/CMakeLists.txt"
cmake_minimum_required(VERSION 3.25)
project(station LANGUAGES CXX)

include(FetchContent)
FetchContent_Declare(thermo
    SOURCE_DIR "${PROJECT_SOURCE_DIR}/../thermo"
    FIND_PACKAGE_ARGS)
FetchContent_MakeAvailable(thermo)

add_executable(station ../app/main.cpp)
target_link_libraries(station PRIVATE thermo::thermo)
```

`FIND_PACKAGE_ARGS` 뒤에는 `find_package`에 넘길 인자를 적습니다. 여기서도 버전을 빠뜨리면 같은 함정에 빠집니다. 빌드 디렉터리를 매번 새로 만들어 비교했습니다. 표의 첫 줄은 이렇게 돌립니다.

```bash
cmake -S app-fetch -B build-fetch -DCMAKE_PREFIX_PATH="$PWD/opt/thermo-1.2.0"
cmake --build build-fetch && ./build-fetch/station
```

나머지 줄은 `FIND_PACKAGE_ARGS`의 버전과 `CMAKE_PREFIX_PATH`만 바꿉니다.

| `FIND_PACKAGE_ARGS` | 설치된 버전 | 실제로 쓴 것 |
| --- | --- | --- |
| (인자 없음) | 1.2.0 | **1.2.0** |
| (인자 없음) | 없음 | 소스의 2.0.0 |
| `2.0` | 1.2.0 | 소스의 2.0.0 |
| `2.0` | 2.0.0 | 설치된 2.0.0 |

첫 줄이 문제입니다. 소스는 2.0.0을 가리키는데 설치된 1.2.0이 말없이 들어옵니다. `GIT_TAG`로 버전을 고정했더라도 마찬가지입니다. **폴백을 쓸 때는 `FIND_PACKAGE_ARGS`에 버전을 꼭 적습니다.**

설치된 것을 무시하고 늘 소스를 쓰려면 `-DFETCHCONTENT_TRY_FIND_PACKAGE_MODE=NEVER`로 구성합니다. 첫 줄과 같은 조건에서도 2.0.0이 나옵니다. 배포용 CI처럼 결과가 컴퓨터에 따라 달라지면 안 되는 곳에 어울립니다.

## 다른 도구가 필요한 경우

### pkg-config만 있는 라이브러리

CMake 파일 없이 `.pc` 파일만 설치하는 라이브러리도 많습니다. `PkgConfig` 모듈이 그 내용을 imported 타겟으로 바꿔 줍니다.

```cmake
find_package(PkgConfig REQUIRED)
pkg_check_modules(LIBUSB REQUIRED IMPORTED_TARGET libusb-1.0>=1.0.20)
target_link_libraries(station PRIVATE PkgConfig::LIBUSB)
```

`IMPORTED_TARGET`을 적어야 `PkgConfig::LIBUSB`가 생깁니다. 못 찾으면 `pkg-config --modversion libusb-1.0`으로 `.pc` 파일이 보이는지부터 확인합니다. 기본 경로 밖에 설치했다면 `CMAKE_PREFIX_PATH`에 설치 루트를 주거나, 환경 변수 `PKG_CONFIG_PATH`에 `.pc`가 있는 디렉터리를 적습니다.

### 빌드를 섞고 싶지 않을 때

ExternalProject는 **빌드 단계**에서 별도 프로젝트를 내려받아 빌드하고 설치합니다. CMake를 쓰지 않는 라이브러리나, 툴체인을 다르게 써야 하는 프로젝트에 맞습니다. 구성하는 동안에는 결과물이 아직 없으므로 `find_package`로 찾을 수 없고, 라이브러리 경로와 빌드 순서를 직접 연결해야 합니다.

```cmake
include(ExternalProject)
ExternalProject_Add(
    external_zlib
    URL https://zlib.net/fossils/zlib-1.3.1.tar.gz
    URL_HASH SHA256=9a93b2b7dfdac77ceba5a558a580e74667dd6fede4585b91eefb60f03b72df23
    PREFIX ${CMAKE_BINARY_DIR}/external
    CMAKE_ARGS -DCMAKE_INSTALL_PREFIX=${CMAKE_BINARY_DIR}/external/install
)
```

구성만 끝낸 상태에서는 소스 디렉터리가 비어 있고, `cmake --build`를 돌려야 내려받기와 설치가 진행됩니다.

| | FetchContent | ExternalProject |
| --- | --- | --- |
| 내려받는 때 | 구성 단계 | 빌드 단계 |
| 타겟을 바로 연결 | 된다 | 안 된다 |
| CMake가 아닌 프로젝트 | 내려받기만 된다 | 빌드까지 된다 |

타겟을 바로 연결할 CMake 라이브러리면 FetchContent를 고릅니다. 어느 쪽이든 소스를 고정했다고 빌드까지 보장되지는 않습니다. zlib 1.3은 macOS 27.2 SDK에서 헤더의 `fdopen` 선언과 부딪혀 컴파일되지 않았고, 1.3.1로 올리자 빌드됐습니다.

## 자주 쓰는 패키지

타겟 이름은 패키지마다 다르고 오타는 앞의 `target was not found`로 이어집니다. 자주 쓰는 것을 모았습니다.

| 패키지 | `find_package` | 연결할 타겟 | 모드 |
| --- | --- | --- | --- |
| pthread | `Threads` | `Threads::Threads` | Module |
| OpenSSL | `OpenSSL` | `OpenSSL::SSL`, `OpenSSL::Crypto` | Module |
| zlib | `ZLIB` | `ZLIB::ZLIB` | Module |
| curl | `CURL` | `CURL::libcurl` | Module |
| fmt | `fmt CONFIG` | `fmt::fmt` | Config |
| nlohmann/json | `nlohmann_json CONFIG` | `nlohmann_json::nlohmann_json` | Config |

옛 예제의 `${ZLIB_INCLUDE_DIRS}`와 `${ZLIB_LIBRARIES}`도 동작하지만, 헤더와 링크를 따로 챙겨야 하고 이름을 잘못 적으면 빈 문자열이 되어 조용히 넘어갑니다. 타겟이 있으면 타겟을 씁니다.

### Boost

Boost는 모드를 꼭 적습니다. 예전에는 CMake가 `FindBoost`를 제공했지만, 3.30부터는 Boost 1.70 이상이 설치하는 `BoostConfig.cmake`를 쓰도록 바뀌는 중입니다. 최소 버전이 3.25인 프로젝트에서 `find_package(Boost)`라고만 적으면 `Policy CMP0167 is not set` 경고와 함께 옛 모듈을 씁니다. `CONFIG`를 적으면 버전과 관계없이 같은 것을 찾습니다.

```cmake
find_package(Boost 1.70 CONFIG REQUIRED COMPONENTS filesystem)
target_link_libraries(station PRIVATE Boost::filesystem)   # headers only: Boost::headers
```

## 증상에서 원인으로

| 증상 | 볼 것 | 고치기 |
| --- | --- | --- |
| `Could not find a package configuration file` | 설치 루트에 `<이름>Config.cmake`나 `<이름>-config.cmake`가 있는지 | 개발용 패키지 설치, `CMAKE_PREFIX_PATH` |
| `considered but not accepted` | 메시지의 `version:` | 요구 버전을 고치거나 맞는 버전 설치 |
| `CMAKE_PREFIX_PATH` not used 경고 | 캐시의 `<이름>_DIR` | `-U<이름>_DIR` 또는 `--fresh` |
| 버전이 다르고 `<이름>_DIR`가 캐시에 없다 | `--debug-find-pkg=<이름>` | `CONFIG`를 적는다 |
| `target was not found` | 타겟 이름, `REQUIRED` 여부 | 이름을 고치거나 `_FOUND`로 감싼다 |
| 내 PC와 CI의 버전이 다르다 | `FIND_PACKAGE_ARGS`의 버전 | 버전을 적거나 `NEVER`로 고정 |

## 정리

- `find_package`는 라이브러리를 설명하는 CMake 파일을 찾습니다. Module이 먼저, Config가 나중이고, 처음 맞는 곳에서 멈춥니다.
- 무엇을 골랐는지는 `CMakeCache.txt`의 `<이름>_DIR`로 확인합니다. 이 값이 남아 있으면 새 경로를 줘도 다시 찾지 않습니다.
- 필요한 버전을 `find_package`와 `FIND_PACKAGE_ARGS`에 적습니다. 적지 않으면 먼저 찾은 것이 최신인지 아닌지 아무도 알려 주지 않습니다.
- 직접 만든 프로젝트에서는 `find_package(이름 버전 CONFIG REQUIRED)`를 기본 모양으로 삼고, 필요할 때 하나씩 뺍니다.

## 다음 장 예고

GoogleTest는 이 장의 방법으로 가져오는 대표적인 라이브러리입니다. [Ch 6](/blog/tools/build/cmake/chapter06-testing)은 테스트를 CTest에 등록하고, 100% 통과라는 결과가 정말 무엇을 확인했는지 따집니다.

## 참고 자료

- [find_package(), CMake 4.4](https://cmake.org/cmake/help/v4.4/command/find_package.html) — 탐색 순서 전체와 버전 조건
- [FetchContent, CMake 4.4](https://cmake.org/cmake/help/v4.4/module/FetchContent.html) — `FIND_PACKAGE_ARGS`와 탐색 모드 변수
- [cmake-packages(7), CMake 4.4](https://cmake.org/cmake/help/v4.4/manual/cmake-packages.7.html) — Config 파일과 버전 파일의 규칙

## 관련 항목

- [Ch 3: 타겟](/blog/tools/build/cmake/chapter03-targets) — imported 타겟의 헤더 경로와 매크로가 전달되는 방식
- [Ch 7: 설치와 패키징](/blog/tools/build/cmake/chapter07-install) — 이 장의 `thermo-config.cmake`를 만드는 쪽
- [Ch 8: Modern CMake 베스트 프랙티스](/blog/tools/build/cmake/chapter08-best-practices) — 폴백을 여러 라이브러리에 되풀이할 때
