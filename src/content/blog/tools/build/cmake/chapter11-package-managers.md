---
title: "펌웨어의 외부 라이브러리 — FetchContent, Conan, vcpkg 가운데 고르기"
slug: "tools/build/cmake/chapter11-package-managers"
date: 2026-12-31T15:40:00
description: "작은 C 라이브러리 하나를 Cortex-M4 펌웨어에 FetchContent, Conan, vcpkg로 각각 넣어 봅니다. PC용 라이브러리가 섞이는 실패, CPU를 바꿨는데 옛 라이브러리가 남는 경우, 버전 고정과 네트워크 없는 빌드를 비교합니다."
tags: [cmake, conan, vcpkg, dependencies, cross-compile]
series: "CMake"
seriesOrder: 11
draft: true
topics: ["tools", "tools/build"]
---

## 한 줄 요약

> **라이브러리가 몇 개뿐인 펌웨어라면 FetchContent로 시작합니다.** Conan과 vcpkg는 빌드해 둔 결과를 다시 쓸 때 이득이 큽니다. 대신 "이 라이브러리는 어떤 CPU용인가"를 직접 알려 줘야 하고, 빠뜨리면 틀린 것이 조용히 링크될 수 있습니다.

## 어떤 문제를 푸는가

Cortex-M4 펌웨어에 JSON 파서인 cJSON을 넣으려고 합니다. 소스를 복사해 넣으면 바로 되지만, 버전이 무엇이었는지 잊고 고친 곳도 섞입니다. 그래서 도구를 찾으면 셋이 나옵니다. PC 프로그램에서는 셋 다 잘 됩니다. 펌웨어에서는 라이브러리를 **내 컴퓨터가 아니라 칩의 CPU용으로** 빌드해야 한다는 조건이 붙습니다.

[Ch 5](/blog/tools/build/cmake/chapter05-find-package)에서 `find_package`와 FetchContent의 기본을 봤습니다. 이 장은 같은 라이브러리(cJSON 1.7.19)와 같은 `main.c`를 세 방법으로 빌드해 비교합니다.

CMake 4.5.2, Conan 2.36.0, vcpkg 2026.10.16, Arm GNU Toolchain 14.2를 macOS(Apple 실리콘)에서 썼습니다. Conan은 가상 환경에, vcpkg는 작업 폴더에 두었고 시스템에는 설치하지 않았습니다. **만든 펌웨어는 빌드와 CPU 종류까지만 확인했고 칩에서 실행하지 않았습니다.** 링커 스크립트와 시작 코드도 없는 최소 예제입니다.

## 공통 파일

세 방법이 함께 쓰는 툴체인 파일입니다. 폴더마다 `main.c`와 함께 하나씩 둡니다.

```cmake title="arm.cmake"
# arm.cmake: Cortex-M4 toolchain. ARM_GCC is the folder that holds bin/.
set(CMAKE_SYSTEM_NAME Generic)
set(CMAKE_SYSTEM_PROCESSOR arm)
set(CMAKE_C_COMPILER "$ENV{ARM_GCC}/bin/arm-none-eabi-gcc")
set(CMAKE_CXX_COMPILER "$ENV{ARM_GCC}/bin/arm-none-eabi-g++")
set(CMAKE_C_FLAGS_INIT "-mcpu=cortex-m4 -mthumb -ffunction-sections -fdata-sections")
set(CMAKE_CXX_FLAGS_INIT "-mcpu=cortex-m4 -mthumb -ffunction-sections -fdata-sections")
set(CMAKE_EXE_LINKER_FLAGS_INIT "--specs=nano.specs --specs=nosys.specs -Wl,--gc-sections")
set(CMAKE_TRY_COMPILE_TARGET_TYPE STATIC_LIBRARY)
set(CMAKE_FIND_ROOT_PATH_MODE_PROGRAM NEVER)
set(CMAKE_FIND_ROOT_PATH_MODE_LIBRARY ONLY)
set(CMAKE_FIND_ROOT_PATH_MODE_INCLUDE ONLY)
```

```c title="main.c"
#include <cjson/cJSON.h>

int main(void)
{
    cJSON *cfg = cJSON_Parse("{\"baud\":115200}");
    int baud = cJSON_GetObjectItem(cfg, "baud")->valueint;
    cJSON_Delete(cfg);
    return baud == 115200 ? 0 : 1;
}
```

```bash
export ARM_GCC=/path/to/arm-gnu-toolchain     # the folder that holds bin/
```

## FetchContent: 소스를 내 빌드에 넣는다

```cmake title="CMakeLists.txt"
cmake_minimum_required(VERSION 3.25)
project(node C)

include(FetchContent)
set(CMAKE_POLICY_VERSION_MINIMUM 3.5)                # cJSON asks for 3.0, CMake 4 refuses
set(ENABLE_CJSON_TEST OFF CACHE BOOL "" FORCE)      # before MakeAvailable
set(ENABLE_CJSON_UNINSTALL OFF CACHE BOOL "" FORCE)
set(BUILD_SHARED_LIBS OFF CACHE BOOL "" FORCE)
FetchContent_Declare(cjson
    URL https://github.com/DaveGamble/cJSON/archive/refs/tags/v1.7.19.tar.gz
    URL_HASH SHA256=7fa616e3046edfa7a28a32d5f9eacfd23f92900fe1f8ccd988c1662f30454562
    SOURCE_DIR ${CMAKE_BINARY_DIR}/fetched/cjson)      # so that <cjson/cJSON.h> works
FetchContent_MakeAvailable(cjson)

add_executable(node main.c)
target_include_directories(node PRIVATE ${CMAKE_BINARY_DIR}/fetched)
target_link_libraries(node PRIVATE cjson)
```

```bash
cmake -S . -B b -GNinja -DCMAKE_BUILD_TYPE=Release -DCMAKE_TOOLCHAIN_FILE=$PWD/arm.cmake
cmake --build b
$ARM_GCC/bin/arm-none-eabi-size b/node
```

```text
   text	   data	    bss	    dec	    hex	filename
  18508	    480	    376	  19364	   4ba4	b/node
```

cJSON이 내 프로젝트의 일부로 빌드되므로 **툴체인 파일이 그대로 적용됩니다.** CPU를 바꾸면 라이브러리도 다시 빌드됩니다. 펌웨어에서 가장 단순한 이유입니다.

대신 남의 `CMakeLists.txt`가 내 빌드 안에 들어옵니다. `CMAKE_POLICY_VERSION_MINIMUM` 줄이 그래서 필요했습니다. 이 줄이 없으면 구성이 멈춥니다.

```text
CMake Error at b/_deps/cjson-src/CMakeLists.txt:2 (cmake_minimum_required):
  Compatibility with CMake < 3.5 has been removed from CMake.
```

이 라이브러리의 옵션 이름도 알아야 끌 수 있습니다. 라이브러리가 열 개를 넘고 서로를 부르기 시작하면 이런 조정이 부담이 됩니다.

버전은 `URL_HASH`가 고정합니다. 해시의 첫 글자를 바꿔 보니 `does not match expected value`로 멈췄습니다. git 태그로 받는다면 태그는 옮겨질 수 있으니 커밋 해시를 적습니다.

## Conan: 빌드한 결과를 받아 쓴다

Conan은 라이브러리를 따로 빌드해 자기 저장소에 두고, 같은 설정이면 다시 씁니다. 설정은 프로파일이라는 파일에 적습니다. 프로파일은 둘입니다. 빌드하는 컴퓨터(`-pr:b`)와 실행할 칩(`-pr:h`)입니다.

```ini title="conanfile.txt"
[requires]
cjson/1.7.19

[generators]
CMakeDeps
CMakeToolchain
```

```cmake title="CMakeLists.txt"
cmake_minimum_required(VERSION 3.25)
project(node C)
find_package(cJSON CONFIG REQUIRED)
add_executable(node main.c)
target_link_libraries(node PRIVATE cjson::cjson)
```

### 칩 프로파일을 빠뜨리면

먼저 `conan install`을 아무 옵션 없이 했습니다.

```bash
python3 -m venv venv && . venv/bin/activate && pip install conan==2.36.0
export CONAN_HOME=$PWD/conan-home             # keep everything in this folder
conan profile detect
conan install . -of wrong/dep --build=missing
cmake -S . -B wrong/b -GNinja -DCMAKE_BUILD_TYPE=Release \
    -DCMAKE_TOOLCHAIN_FILE=$PWD/arm.cmake -DcJSON_DIR=$PWD/wrong/dep
cmake --build wrong/b
```

설치도 구성도 성공하고 링크에서 끝납니다.

```text
main.c:(.text.startup.main+0x4): undefined reference to `cJSON_Parse'
main.c:(.text.startup.main+0xc): undefined reference to `cJSON_GetObjectItem'
```

라이브러리를 링크하지 않은 것 같지만 링크 명령에는 `libcjson.a`가 있습니다. 안의 파일을 꺼내 `file`로 보면 답이 나옵니다.

```text
cJSON.c.o: Mach-O 64-bit object arm64
```

**Mac용 라이브러리입니다.** Arm 링커가 읽지 못해 함수가 없는 것으로 본 것입니다. 빌드하는 컴퓨터가 Linux라면 오류의 글자가 다를 수 있습니다. 여기서는 돌려 보지 않았습니다. 어느 쪽이든 "라이브러리는 있는데 함수가 없다"면 누구용인지부터 확인합니다.

### 칩 프로파일

```ini title="m4.profile"
[settings]
os=baremetal
arch=armv7
compiler=gcc
compiler.version=14
compiler.libcxx=libstdc++11
compiler.cppstd=gnu17
build_type=Release

[conf]
tools.cmake.cmaketoolchain:user_toolchain=["{{ os.path.join(profile_dir, 'arm.cmake') }}"]
tools.build:cflags=["-mcpu=cortex-m4", "-mthumb"]
tools.info.package_id:confs=["tools.build:cflags"]
```

```bash
conan install . -pr:h m4.profile -pr:b default -of right/dep --build=missing
cmake -S . -B right/b -GNinja -DCMAKE_BUILD_TYPE=Release \
    -DCMAKE_TOOLCHAIN_FILE=$PWD/right/dep/conan_toolchain.cmake
cmake --build right/b
```

`conan_toolchain.cmake`가 내 `arm.cmake`를 불러옵니다. 공개 저장소에서 이 설정으로 빌드된 것을 받지 못해 `--build=missing`이 소스에서 빌드했습니다. 크기는 `text` 18340 바이트로 FetchContent와 비슷합니다.

### CPU를 바꿨는데 옛것이 링크된다

프로파일의 마지막 두 줄은 처음에 없었습니다. 그 상태에서 `arm.cmake`의 `cortex-m4`를 `cortex-m0`으로 바꾸고 다시 빌드했습니다.

```text
cjson/1.7.19: Already installed! (1 of 1)
[2/2] Linking C executable node
```

오류도 경고도 없습니다. 결과 파일을 보면 이렇습니다.

```bash
$ARM_GCC/bin/arm-none-eabi-readelf -A m0/b/node | grep CPU_arch:
```

```text
  Tag_CPU_arch: v7E-M
```

`v7E-M`은 Cortex-M4입니다. **M0용으로 빌드했는데 M4용 cJSON이 들어갔습니다.** M0이 모르는 명령이 섞이면 그 자리에서 HardFault가 납니다. 실행해 보지는 않았습니다.

Conan은 설정값으로 이름표를 만들어 저장된 것을 찾습니다. `arch=armv7`은 그대로이고 `arm.cmake`의 내용은 이름표에 들어가지 않으니, 같은 것이라고 본 것입니다. 그래서 CPU 옵션을 `tools.build:cflags`에 적고, `tools.info.package_id:confs`로 이름표에 넣습니다. 이렇게 고친 뒤 CPU마다 프로파일을 따로 두었더니 M0에서는 `v6S-M`이 나왔습니다.

`-mfloat-abi`처럼 결과를 바꾸는 다른 옵션도 똑같이 적어야 합니다. C++ 라이브러리라면 `tools.build:cxxflags`도 필요합니다. 이 둘은 돌려 보지 않았습니다.

## vcpkg: 칩용 triplet을 만든다

vcpkg에서는 대상의 이름을 triplet이라고 합니다. `arm-none-eabi`는 들어 있지 않아 직접 만듭니다.

```cmake title="triplets/arm-none-eabi.cmake"
set(VCPKG_TARGET_ARCHITECTURE arm)
set(VCPKG_CRT_LINKAGE dynamic)
set(VCPKG_LIBRARY_LINKAGE static)
set(VCPKG_CMAKE_SYSTEM_NAME Generic)
set(VCPKG_CHAINLOAD_TOOLCHAIN_FILE ${CMAKE_CURRENT_LIST_DIR}/../arm.cmake)
set(VCPKG_ENV_PASSTHROUGH ARM_GCC)
```

`VCPKG_ENV_PASSTHROUGH`는 빌드할 때 `ARM_GCC` 환경 변수를 넘겨주라는 뜻입니다. 필요한 라이브러리는 매니페스트에 적습니다.

```json title="vcpkg.json"
{
  "name": "node",
  "version": "1.0.0",
  "dependencies": [ "cjson" ],
  "builtin-baseline": "9eec002df1cd109f8f104cd966a763daf9751489"
}
```

`CMakeLists.txt`는 Conan 것과 마지막 줄만 다릅니다. 타겟 이름이 `cjson::cjson`이 아니라 `cjson`입니다. **같은 라이브러리도 도구마다 타겟 이름이 다를 수 있어서**, 도구를 바꾸면 이 줄을 고쳐야 합니다.

```bash
git clone --depth 1 -b 2026.10.16 https://github.com/microsoft/vcpkg
./vcpkg/bootstrap-vcpkg.sh -disableMetrics
export VCPKG_ROOT=$PWD/vcpkg
cmake -S . -B b -GNinja -DCMAKE_BUILD_TYPE=Release \
    -DCMAKE_TOOLCHAIN_FILE=$VCPKG_ROOT/scripts/buildsystems/vcpkg.cmake \
    -DVCPKG_CHAINLOAD_TOOLCHAIN_FILE=$PWD/arm.cmake \
    -DVCPKG_TARGET_TRIPLET=arm-none-eabi -DVCPKG_OVERLAY_TRIPLETS=$PWD/triplets
cmake --build b
```

툴체인 자리에는 vcpkg의 파일이 들어가고 내 것은 `CHAINLOAD`로 넘깁니다. triplet을 빠뜨리면 구성에서 `Invalid triplet: arm64-`로 멈춥니다. 이 경우에는 Conan보다 일찍 알려 줍니다.

CPU를 `cortex-m0`으로 바꾸자 vcpkg는 `Building cjson:arm-none-eabi@1.7.19...`를 찍고 다시 빌드했고, 결과도 `v6S-M`이었습니다. 따로 적지 않았는데도 `arm.cmake`가 바뀐 것을 알아챘습니다.

## 버전 고정과 네트워크 없는 빌드

반년 뒤에 같은 펌웨어를 다시 만들려면 버전이 고정돼야 하고, 회사 빌드 서버는 인터넷이 막혀 있기도 합니다. 프록시 주소를 없는 곳으로 바꾸거나 `--no-remote`를 주어 확인했습니다.

| | 버전을 고정하는 것 | 네트워크 없이 |
|---|---|---|
| FetchContent | `URL_HASH` | 받은 압축 파일을 저장소에 두고 `URL ${CMAKE_SOURCE_DIR}/third_party/cjson-1.7.19.tar.gz`로 바꿈. 해시는 그대로 |
| Conan | `conan lock create`가 만드는 `conan.lock` | `conan cache save`로 파일 하나에 담아 옮기고 `conan cache restore`. 설치할 때 `--no-remote` |
| vcpkg | `builtin-baseline`에 적은 vcpkg의 커밋 | 빌드 결과 캐시 폴더(`VCPKG_DEFAULT_BINARY_CACHE`)와 vcpkg 폴더가 있으면 됨 |

셋 다 이 방법으로 빌드됐습니다. Conan은 새 `CONAN_HOME`에 캐시를 풀어서 확인했습니다. vcpkg는 같은 컴퓨터에서 캐시만 다시 쓴 것이고, 다른 컴퓨터로 옮기는 것은 해 보지 않았습니다. 컴파일러가 달라지면 캐시가 맞지 않아 소스부터 다시 빌드해야 합니다.

`conan.lock`에는 라이브러리의 버전과 조립 방법의 개정 번호가 들어갑니다. **컴파일러와 CPU 옵션은 들어가지 않으므로** 프로파일도 저장소에 함께 넣습니다. vcpkg도 triplet과 `arm.cmake`를 함께 넣습니다.

## 고르는 기준

| 상황 | 고를 것 |
|---|---|
| 작은 C 라이브러리 몇 개, CMake 프로젝트 | FetchContent. 압축 파일을 저장소에 두면 네트워크도 필요 없음 |
| 라이브러리가 많고 서로를 부름. 보드도 여럿 | Conan이나 vcpkg |
| 회사 안에서 직접 만든 라이브러리를 버전을 매겨 나눠 줌 | Conan. 빌드된 결과를 사내 서버에 두는 흐름이 기본 |
| PC 프로그램과 펌웨어가 같은 저장소에 있고 이미 vcpkg를 씀 | vcpkg에 triplet을 더함 |
| 칩 회사의 HAL이나 RTOS | 그 회사나 RTOS의 방법(west, ESP-IDF 컴포넌트)을 따름 |

뒤의 네 줄은 이 실험의 결과가 아니라 세 도구가 하는 일에서 끌어낸 권고입니다. 어느 것을 고르든 마지막에 한 번은 `readelf -A`로 결과의 CPU를 봅니다. CI에 넣어 두면 앞에서 본 조용한 실수를 잡습니다.

## 정리

- FetchContent는 라이브러리를 내 툴체인으로 함께 빌드합니다. 남의 `CMakeLists.txt`를 다루는 수고가 따릅니다.
- Conan에는 칩용 프로파일이, vcpkg에는 triplet이 필요합니다. 없으면 PC용을 찾습니다.
- Conan은 툴체인 파일의 내용이 바뀐 것을 모릅니다. CPU 옵션을 프로파일에 적고 이름표에 넣습니다.
- 버전 고정 파일과 함께 툴체인 파일, 프로파일, triplet도 저장소에 넣습니다.

## 참고 자료

- CMake 4.4: [FetchContent](https://cmake.org/cmake/help/v4.4/module/FetchContent.html), [CMAKE_POLICY_VERSION_MINIMUM](https://cmake.org/cmake/help/v4.4/variable/CMAKE_POLICY_VERSION_MINIMUM.html)
- Conan 2: [설정 목록](https://docs.conan.io/2/reference/config_files/global_conf.html)(`user_toolchain`, `package_id:confs`), [lockfile](https://docs.conan.io/2/tutorial/versioning/lockfiles.html)
- vcpkg: [triplet](https://learn.microsoft.com/en-us/vcpkg/users/triplets), [vcpkg.json](https://learn.microsoft.com/en-us/vcpkg/reference/vcpkg-json)

## 관련 항목

- [Ch 5: find_package와 외부 의존성](/blog/tools/build/cmake/chapter05-find-package) — `find_package`가 고른 파일을 확인하는 법
- [Ch 9: Modern CMake 고급](/blog/tools/build/cmake/chapter09-modern-advanced) — 긴 `cmake` 명령을 프리셋에 담기
