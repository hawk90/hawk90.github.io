---
title: "Modern CMake 고급 — BUILD/INSTALL_INTERFACE·Presets·cmake -E"
slug: "tools/build/cmake/chapter09-modern-advanced"
date: 2026-06-02T09:09:00
description: "코드 생성이 들어간 프로젝트가 새 폴더에서만 가끔 깨지는 이유를 100번 빌드해 찾습니다. add_custom_command로 순서를 알리고, 생성한 헤더까지 설치하고, 팀과 개인의 프리셋을 나눕니다."
tags: [cmake, build, cpp, advanced, presets]
series: "CMake"
seriesOrder: 9
draft: false
topics: ["tools", "tools/build"]
---

코드를 생성하는 단계가 하나 있는 프로젝트가 있습니다. 내 PC에서는 언제나 빌드됩니다. 그런데 매번 새 폴더에서 시작하는 CI(Continuous Integration, 변경할 때마다 자동으로 빌드하고 시험하는 서버)에서는 가끔 실패합니다. 다시 돌리면 통과합니다. **왜 어떤 날만 깨질까요?**

이 장은 그 프로젝트를 고쳐 가면서 [Ch 8](/blog/tools/build/cmake/chapter08-best-practices)까지에서 미뤄 둔 도구를 만납니다. 생성 명령의 순서를 알리고, 만든 라이브러리를 다른 PC에 설치하고, 모두가 같은 설정으로 빌드하게 만듭니다. 고칠 때마다 정말 고쳐졌는지 확인하는 방법도 함께 봅니다.

실행 환경은 CMake 4.5.2, Ninja 1.13.2, macOS 27.2.1, AppleClang 21이고 코어는 12개입니다. 다른 버전에서 잰 값은 그 자리에 적었습니다.

## 가끔 깨지는 빌드

프로젝트 이름은 `meter`입니다. 전력계의 레지스터 주소를 `registers.txt`에 적어 두고, 작은 스크립트가 이 표로 C++ 헤더를 만듭니다.

```text title="meter/registers.txt"
VOLTAGE 0x10
CURRENT 0x14
```

라이브러리 `meter`와 프로그램 `app`이 생성된 `meter/ids.h`를 인클루드합니다. 처음 쓴 CMakeLists.txt입니다. 헤더를 만드는 명령을 타겟으로 두고 `ALL`을 붙여 기본 빌드에 넣었습니다.

```cmake
set(GEN "${PROJECT_BINARY_DIR}/generated")

add_custom_target(make_ids ALL
    COMMAND "${CMAKE_COMMAND}" -E make_directory "${GEN}/meter"
    COMMAND "${CMAKE_COMMAND}" -DIN=${PROJECT_SOURCE_DIR}/registers.txt
            -DOUT=${GEN}/meter/ids.h -P "${PROJECT_SOURCE_DIR}/tools/make_ids.cmake"
    VERBATIM)

add_library(meter lib/src/meter.cpp)
target_include_directories(meter PUBLIC lib/include "${GEN}")
add_executable(app app/main.cpp)
target_link_libraries(app PRIVATE meter)
```

새 폴더에서 빌드하는 일을 100번 되풀이해 봅니다. 스크립트는 [전체 코드](#전체-코드)에 있습니다.

```text
$ ./clean.sh 100
10 of 100 clean builds failed
$ ./clean.sh 10 -j2
10 of 10 clean builds failed
```

코어를 다 쓰면 열 번에 한 번꼴로 실패하고, 동시에 두 개만 돌리면 열 번 다 실패합니다. 실패할 때의 메시지는 이렇습니다.

```text
meter/lib/include/meter/meter.h:2:10: fatal error: 'meter/ids.h' file not found
```

CMake에게 "헤더를 만드는 일이 컴파일보다 먼저"라고 말한 적이 없기 때문입니다. 두 일은 서로 모르는 채 함께 출발합니다. 헤더가 먼저 완성되면 성공하고, 컴파일러가 먼저 찾으면 실패합니다. `-j2`의 로그를 보면 자리 두 개를 컴파일 두 개가 먼저 차지했고, 생성은 시작도 하기 전이었습니다. 비율은 PC와 생성 도구의 속도에 따라 달라집니다.

![헤더를 만드는 단계와 컴파일의 순서. 위에서는 ids.h와 meter.cpp.o 사이의 관계를 빌드 도구가 몰라 생성과 컴파일이 동시에 출발한다. 아래에서는 OUTPUT 파일을 타겟에 연결해 ids.h가 먼저 끝나야 컴파일이 시작된다](/images/blog/cmake/diagrams/ch09-generated-header.svg)

내 PC에서 보이지 않는 이유도 여기서 나옵니다. 생성이 컴파일과 함께 출발했다면, 실패하더라도 `ids.h`는 남습니다. 같은 폴더에서 다시 빌드하면 성공합니다. 한 번 만들어진 폴더를 계속 쓰는 개발자는 이 문제를 만나지 않습니다. `-j2`처럼 생성이 시작도 못 했다면 남은 것이 없어서 다시 빌드해도 실패합니다.

> **확률에 기대지 않고 찾는 방법이 있습니다.** 새 폴더에서 타겟 하나만 빌드합니다. `cmake --build build --target app`은 `app`에 필요하다고 알려진 것만 만들므로, 빠진 순서가 있으면 드러납니다. 위의 CMakeLists.txt는 이 명령으로 곧바로 실패합니다. 지킬 것이 셋 있습니다.
>
> - **타겟마다 폴더를 새로 만듭니다.** 같은 폴더에서 `app` 다음에 다른 타겟을 빌드하면, 먼저 만든 `ids.h` 덕분에 통과합니다.
> - **라이브러리까지 하나씩 빌드합니다.** `app`에만 순서를 적고 `meter`에는 빠뜨렸더니, `--target app`은 열 번 모두 성공하고 `--target meter`는 열 번 모두 실패했습니다.
> - **입력을 바꿨을 때의 문제는 찾지 못합니다.** 새 폴더에서는 언제나 처음 만들기 때문입니다. [아래](#입력을-빠뜨리면-옛-값으로-빌드된다)에서 따로 확인합니다.

## 커스텀 타겟 — `add_custom_command` vs `add_custom_target`

두 명령은 이름이 비슷하지만 빌드 도구에 알려 주는 것이 다릅니다.

| 명령 | 알려 주는 것 | 언제 실행되나 |
|---|---|---|
| `add_custom_command(OUTPUT ...)` | 이 파일은 이 명령으로 만든다 | 그 파일이 필요한데 없거나 입력보다 오래됐을 때 |
| `add_custom_target(...)` | 이름이 있는 할 일 | 부를 때마다. 결과 파일이 없으니 [언제나 오래된 것으로 취급](https://cmake.org/cmake/help/v4.4/command/add_custom_target.html) |

처음의 코드는 파일을 만드는 일에 두 번째 명령을 썼습니다. 그래서 부작용이 하나 더 있습니다. 바꾼 것이 없어도 빌드할 때마다 헤더를 새로 쓰고, 날짜가 바뀌었으니 전체를 다시 컴파일합니다. 게다가 순서가 없으니 `registers.txt`를 고친 직후의 빌드가 옛 헤더를 읽을 수 있습니다. 전압 레지스터를 `0x20`으로 바꾸고 `-j2`로 빌드했더니 프로그램은 여전히 `0x10`을 찍었고, 한 번 더 빌드해야 `0x20`이 나왔습니다.

### 파일을 만드는 명령으로 바꾼다

`OUTPUT`에 만들 파일을, `DEPENDS`에 입력을 적습니다. 그리고 그 파일을 쓰는 타겟의 소스 목록에 넣습니다.

```cmake
add_custom_command(OUTPUT "${GEN}/meter/ids.h"
    COMMAND "${CMAKE_COMMAND}" -E make_directory "${GEN}/meter"
    COMMAND "${CMAKE_COMMAND}" -DIN=${PROJECT_SOURCE_DIR}/registers.txt
            -DOUT=${GEN}/meter/ids.h -P "${PROJECT_SOURCE_DIR}/tools/make_ids.cmake"
    DEPENDS registers.txt tools/make_ids.cmake
    COMMENT "Generating meter/ids.h"
    VERBATIM)

add_library(meter lib/src/meter.cpp "${GEN}/meter/ids.h")
```

헤더는 컴파일하지 않으니 소스 목록에 넣는 것이 어색해 보입니다. 이 줄이 빠지면 안 됩니다. **아무 타겟도 가져가지 않는 `OUTPUT`은 만들어지지 않습니다.** 이 줄을 지우고 빌드하면 `Generating`이 한 번도 나오지 않고 헤더가 없다며 실패합니다.

고친 뒤의 결과입니다.

```text
$ ./clean.sh 100
0 of 100 clean builds failed
$ ./clean.sh 10 -j1
0 of 10 clean builds failed
$ cmake --build build
ninja: no work to do.
```

`app`은 `ids.h`를 직접 적지 않았는데도 괜찮습니다. `app`이 `meter`에 링크하므로, `meter`가 필요로 하는 생성 파일이 먼저 끝나기를 기다립니다.

### 입력을 빠뜨리면 옛 값으로 빌드된다

`DEPENDS`를 지우면 어떻게 될까요? 깨끗한 빌드는 여전히 성공합니다. 문제는 그다음입니다. 전압 레지스터를 `0x20`으로 바꾸고 다시 빌드합니다.

```text
$ cmake --build build
ninja: no work to do.
$ build/app
voltage register 0x10 reads 230
```

입력이 바뀐 것을 모르니 할 일이 없다고 합니다. 프로그램에는 옛 주소가 남습니다. 에러가 없어서 앞의 문제보다 찾기 어렵습니다. `DEPENDS`가 있으면 `[1/5] Generating meter/ids.h`부터 다시 돌고 `0x20`이 나옵니다. 입력 파일만이 아니라 **생성 스크립트도** 적습니다. 스크립트를 고쳤을 때도 다시 만들어야 하기 때문입니다.

### 쓰는 곳이 여럿이면 타겟 하나로 모은다

레지스터 값만 찍는 도구 `dump`를 다른 폴더에 추가했습니다. 라이브러리는 필요 없고 `ids.h`만 있으면 됩니다. 인클루드 경로만 잡아 주면 전체 빌드는 대개 성공하지만, 타겟 하나만 빌드하면 드러납니다.

```text
$ cmake --build build --target dump
dump/main.cpp:2:10: fatal error: 'meter/ids.h' file not found
```

`dump`의 소스 목록에도 `ids.h`를 넣으면 될 것 같지만, 두 가지 문제가 있습니다. 만드는 규칙은 **같은 CMakeLists.txt의 타겟에만** 붙습니다. `dump`는 다른 폴더에 있으므로, Ninja와 Makefile 모두에서 `--target dump`가 여전히 실패합니다. `dump`를 같은 CMakeLists.txt로 옮기면, 이번에는 Makefile에서 두 타겟이 같은 헤더를 따로 만듭니다. `-G "Unix Makefiles"`로 구성하고 `-j4`로 빌드한 결과입니다. Ninja는 한 번만 만들었습니다.

```text
[ 12%] Generating meter/ids.h
[ 25%] Generating meter/ids.h
```

한쪽이 읽는 동안 다른 쪽이 다시 쓸 수 있습니다. [문서](https://cmake.org/cmake/help/v4.4/command/add_custom_command.html)도 병렬로 빌드될 수 있는 독립된 타겟 여럿에 같은 출력을 적지 말라고 합니다. 만드는 일은 커스텀 타겟 하나에 맡기고, 쓰는 쪽은 `ids`라는 이름에 링크하게 합니다.

```cmake
add_custom_target(make_ids DEPENDS "${GEN}/meter/ids.h")

add_library(ids INTERFACE)
add_dependencies(ids make_ids)
target_include_directories(ids INTERFACE "${GEN}")
```

`ids`는 컴파일할 것이 없는 INTERFACE 라이브러리입니다. 링크한 타겟에 헤더 경로와 "`make_ids`가 먼저"라는 순서를 함께 넘깁니다. `dump`는 `target_link_libraries(dump PRIVATE ids)` 한 줄이면 됩니다. 이제 `--target dump`가 성공하고, Makefile에서도 헤더는 한 번만 만들어집니다. `add_custom_target`은 여기서 제 역할을 합니다. 파일을 만들지 않고 **이름을 붙여 묶습니다.**

### 선택 기준

| 하려는 일 | 쓸 것 |
|---|---|
| 컴파일러가 읽을 파일을 만든다 | `add_custom_command(OUTPUT ...)` |
| 그 파일을 여러 타겟이 쓴다 | 위의 명령 + `add_custom_target` 하나 + INTERFACE 라이브러리 |
| 부를 때마다 할 일이 있다(문서, 배포, 포맷) | `add_custom_target` |
| 그 일을 기본 빌드에도 넣는다 | `add_custom_target(... ALL ...)` |
| 링크한 뒤에 결과물을 손질한다(strip, 서명, 복사) | `add_custom_command(TARGET ... POST_BUILD ...)` |

마지막 형태는 타겟에 붙는 후처리입니다. 예를 들어 다음 명령은 `app`을 링크한 직후에 디버그 심볼을 지웁니다.

```cmake
add_custom_command(TARGET app POST_BUILD
    COMMAND ${CMAKE_STRIP} $<TARGET_FILE:app>
    COMMENT "Stripping debug symbols")
```

링크할 때만 돌기 때문에, 바꾼 것이 없는 빌드에서는 실행되지 않습니다. 부를 때마다 할 일은 이름만 붙인 타겟으로 둡니다. 다음은 `app`을 압축하는 타겟입니다.

```cmake
add_custom_target(pack
    COMMAND "${CMAKE_COMMAND}" -E tar czf app.tar.gz "$<TARGET_FILE_NAME:app>"
    WORKING_DIRECTORY "$<TARGET_FILE_DIR:app>"
    COMMENT "Packing app"
    VERBATIM)
add_dependencies(pack app)
```

`ALL`이 없으므로 보통의 빌드에서는 돌지 않고, `cmake --build build --target pack`으로 부를 때마다 압축합니다. 마지막 줄은 압축하기 전에 `app`을 먼저 만들게 합니다.

## `BUILD_INTERFACE` vs `INSTALL_INTERFACE` — 라이브러리의 두 얼굴

빌드는 안정됐습니다. 이제 옆 팀이 `meter`를 가져다 쓰고 싶어 합니다. [Ch 7](/blog/tools/build/cmake/chapter07-install)에서 배운 대로 설치 규칙을 붙이고 구성하면 CMake가 멈춥니다.

```text
CMake Error in CMakeLists.txt:
  Target "ids" INTERFACE_INCLUDE_DIRECTORIES property contains path:

    ".../build/generated"

  which is prefixed in the build directory.
```

`ids`에 링크하면 받는 헤더 경로가 내 PC의 빌드 폴더입니다. 다른 PC에는 없는 경로이므로, 내보내기 전에 막아 주는 것입니다. `lib/include`에도 소스 폴더라는 같은 에러가 납니다.

필요한 경로가 두 가지이기 때문입니다. 이 프로젝트 안에서는 소스와 빌드 폴더를 봐야 하고, 설치한 뒤에는 설치 폴더의 `include`를 봐야 합니다. 둘을 나눠 적습니다.

```cmake
target_include_directories(ids INTERFACE
    "$<BUILD_INTERFACE:${GEN}>"
    "$<INSTALL_INTERFACE:${CMAKE_INSTALL_INCLUDEDIR}>")
target_include_directories(meter PUBLIC
    "$<BUILD_INTERFACE:${PROJECT_SOURCE_DIR}/lib/include>"
    "$<INSTALL_INTERFACE:${CMAKE_INSTALL_INCLUDEDIR}>")
```

`$<...>`는 빌드 파일을 만들 때 값이 정해지는 제너레이터 표현식입니다. 같은 프로젝트의 타겟은 `BUILD_INTERFACE`의 경로를, `find_package`로 가져온 쪽은 `INSTALL_INTERFACE`의 경로를 받습니다. 설치 쪽은 상대 경로로 적습니다. 그래야 설치한 폴더를 옮겨도 따라갑니다.

### 생성한 헤더도 설치한다

에러가 사라졌고 설치도 성공합니다. 아직 끝난 것이 아닙니다. 설치한 폴더를 다른 곳으로 옮기고 내 빌드 폴더를 치운 다음, 별도의 프로젝트에서 써 봅니다.

```text
moved/include/meter/meter.h:2:10: fatal error: 'meter/ids.h' file not found
```

`install(DIRECTORY lib/include/ ...)`는 소스 폴더의 헤더만 복사했습니다. 생성된 `ids.h`는 빌드 폴더에 있어서 빠졌습니다. **내 PC에서는 `find_package`까지 성공했으니, 빌드해 보지 않으면 모릅니다.** 생성 폴더도 함께 설치합니다.

```cmake
install(DIRECTORY lib/include/ "${GEN}/" DESTINATION ${CMAKE_INSTALL_INCLUDEDIR})
```

```text
$ user-build/user
voltage register 0x10 reads 230
```

설치를 확인할 때는 **빌드 폴더를 치우거나 이름을 바꾸고** 해야 합니다. 그대로 두면 잘못 남은 경로가 우연히 맞아 통과할 수 있습니다. `EXPORT`와 버전 파일의 세부는 [Ch 7의 완성 예제](/blog/tools/build/cmake/chapter07-install#실전-예시--설치한-라이브러리를-별도-프로젝트에서-사용하기)에 있습니다. CMake 3.23부터는 `target_sources`의 `FILE_SET HEADERS`로 헤더를 타겟에 등록하고 `install(TARGETS ... FILE_SET HEADERS)`로 설치할 수도 있습니다. 헤더 목록과 경로를 한곳에 적는 방법입니다.

```cmake
target_sources(meter PUBLIC FILE_SET HEADERS
    BASE_DIRS lib/include
    FILES lib/include/meter/meter.h)
install(TARGETS meter ids EXPORT meterTargets
    FILE_SET HEADERS DESTINATION ${CMAKE_INSTALL_INCLUDEDIR})
install(DIRECTORY "${GEN}/" DESTINATION ${CMAKE_INSTALL_INCLUDEDIR})
```

등록만으로는 설치되지 않으므로 설치 규칙은 따로 씁니다. `BASE_DIRS` 아래의 `meter/meter.h`라는 구조는 그대로 유지됩니다. 생성된 `ids.h`는 앞에서처럼 폴더째 설치했습니다. 이렇게 바꿔도 `user`가 똑같이 빌드됩니다.

## CMakePresets.json — 빌드 설정의 표준 외부화 (3.19+)

CI에서만 실패할 때는 폴더 말고도 의심할 것이 있습니다. 개발자와 CI가 서로 다른 옵션으로 빌드하고 있을 수 있습니다. 프리셋은 그 명령을 파일에 적어 저장소에 넣습니다. 기본 구조와 `inherits`는 [Ch 4](/blog/tools/build/cmake/chapter04-options#cmakepresetsjson)에서 다뤘으므로, 여기서는 **팀의 파일과 개인의 파일을 나누는 방법**만 봅니다.

프리셋은 3.19부터 있지만 아래 예제의 `"version": 6`은 **CMake 3.25 이상**에서 읽힙니다. 실험은 `meter`가 아닌 작은 별도 프로젝트로 합니다. 소스는 [전체 코드](#전체-코드)에 있습니다.

```json title="CMakePresets.json"
{
  "version": 6,
  "configurePresets": [{
    "name": "debug",
    "generator": "Ninja",
    "binaryDir": "${sourceDir}/build/${presetName}",
    "cacheVariables": { "CMAKE_BUILD_TYPE": "Debug" }
  }],
  "buildPresets": [{ "name": "debug", "configurePreset": "debug" }]
}
```

이 파일은 저장소에 넣고 CI도 `cmake --preset debug`를 부릅니다. 나만 쓰는 설정은 `CMakeUserPresets.json`에 적고, 이 파일은 저장소에서 제외합니다.

```json title="CMakeUserPresets.json"
{
  "version": 6,
  "configurePresets": [{
    "name": "personal",
    "inherits": "debug",
    "cacheVariables": { "CMAKE_BUILD_TYPE": "Release" }
  }],
  "buildPresets": [{ "name": "personal", "configurePreset": "personal" }]
}
```

```text
$ cmake --list-presets
Available configure presets:

  "personal"
  "debug"
```

`personal`을 고르면 물려받은 `${presetName}`이 `personal`로 바뀌어 `build/personal/`에 따로 만들어집니다. 개인 파일에서 팀의 `debug`를 고쳐 쓰려고 같은 이름을 붙이면 덮어쓰지 않고 실패합니다.

```text
CMake Error: Could not read presets from <src>:
Duplicate preset: "debug"
```

개인 설정은 언제나 새 이름으로 만들고 상속합니다.

시험도 같은 방법으로 묶습니다. `CMakePresets.json`의 맨 바깥에 다음을 더하면 `ctest --preset debug`가 그 빌드 폴더의 시험을 돌립니다.

```json
"testPresets": [{ "name": "debug", "configurePreset": "debug" }]
```

프리셋이 없애는 것은 **옵션의 차이**입니다. 컴파일러 버전과 코어 수는 여전히 다르고, 순서가 빠진 첫 문제도 그대로입니다. 그 문제는 CI에 타겟마다 새 폴더에서 `--target`으로 빌드하는 단계를 넣어 잡습니다.

## `cmake -E` — 크로스 플랫폼 셸 유틸리티

앞의 생성 명령은 폴더를 만들 때 `mkdir -p` 대신 `cmake -E make_directory`를 썼습니다. Windows의 기본 셸에는 `mkdir -p`가 없기 때문입니다. CMake에는 이런 명령을 대신하는 작은 도구가 들어 있고, `"${CMAKE_COMMAND}" -E 명령`으로 부릅니다.

| 명령 | 하는 일 |
|---|---|
| `make_directory` | 폴더를 만듦. 이미 있어도 됨 |
| `copy`, `copy_directory` | 파일, 폴더 복사 |
| `copy_if_different` | 내용이 다를 때만 복사 |
| `rm -rf` | 삭제. `remove`, `remove_directory`는 폐기 예정(4.5.0 도움말) |
| `env 이름=값 명령` | 환경 변수를 주고 실행 |
| `compare_files` | 두 파일 비교 |
| `create_symlink`, `tar`, `chdir`, `time` | 링크, 압축, 폴더를 바꿔 실행, 시간 재기 |

`copy_if_different`는 매번 돌려야 하는 생성에 쓸모가 있습니다. Git 커밋을 헤더에 넣는 명령은 입력 파일로 표현하기 어려워 매번 돌리게 되는데, 임시 파일에 쓴 다음 다를 때만 옮기면 헤더의 날짜가 유지되어 전체를 다시 컴파일하지 않습니다.

```cmake
add_custom_target(commit
    COMMAND "${CMAKE_COMMAND}" -DOUT=${GEN}/commit.h.tmp -P "${PROJECT_SOURCE_DIR}/tools/commit.cmake"
    COMMAND "${CMAKE_COMMAND}" -E copy_if_different "${GEN}/commit.h.tmp" "${GEN}/commit.h"
    BYPRODUCTS "${GEN}/commit.h"
    VERBATIM)
add_dependencies(app commit)
```

`tools/commit.cmake`는 커밋 번호를 `OUT`에 쓰는 스크립트입니다. **`BYPRODUCTS`를 빠뜨리지 않습니다.** 커밋 대신 텍스트 파일의 값으로 시험해 보니, 이 줄이 없을 때 Ninja는 값이 바뀐 직후의 빌드에서 옛 값을 넣었고 그다음 빌드에서야 새 값을 넣었습니다. 명령이 헤더를 바꿀 수 있다는 것을 몰랐기 때문입니다. 줄을 넣으니 첫 빌드에 새 값이 들어갔고, 값이 그대로일 때는 다시 컴파일하지 않았습니다.

명령만 같아질 뿐 환경까지 같아지지는 않습니다. `env LD_LIBRARY_PATH=...`는 Windows에서 의미가 없고, 심볼릭 링크를 만들 권한도 운영체제마다 다릅니다.

## 그 밖의 타겟 명령 — `target_*` 패밀리

[Ch 3](/blog/tools/build/cmake/chapter03-targets)의 다섯 명령 말고도 타겟에 붙이는 명령이 더 있습니다. 필요할 때 찾아 씁니다.

| 명령 | 언제 쓰나 | 주의할 점 |
|---|---|---|
| `target_sources` | 하위 폴더에서 소스를 나눠 추가 | 공개 헤더는 `FILE_SET`으로 |
| `target_link_options` | 링커에 줄 옵션 | 라이브러리는 `target_link_libraries`로 |
| `target_precompile_headers` | 무거운 헤더를 미리 컴파일(3.16+) | 효과는 직접 재야 앎 |
| `set_target_properties` | 전용 명령이 없는 속성 | 아래의 목록 |
| `target_compile_features` | 필요한 C++ 표준을 소비자에게도 전달 | `CMAKE_CXX_STANDARD`는 그 뒤에 만드는 타겟의 기본값일 뿐 |

**링크 옵션은 플랫폼을 가립니다.** 라이브러리와 옵션은 링크 명령에서 놓이는 자리도 다릅니다. `target_link_options(app PRIVATE -Wl,--as-needed)`는 GNU ld와 lld의 옵션이라, macOS의 링커는 `ld: unknown options: --as-needed`로 거부합니다. `$<$<PLATFORM_ID:Linux>:-Wl,--as-needed>`처럼 감쌉니다.

**PCH(Precompiled Header)는 재 보고 씁니다.** 자주 쓰는 헤더를 미리 컴파일해 두고 소스마다 다시 읽지 않는 기능입니다. `std::regex`를 쓰는 소스 40개와 `main.cpp`를 Debug, `-j1`로 새로 빌드했을 때, 세 번 잰 시간이 22.5~23.3초에서 14.9~15.3초로 줄었습니다(CMake 4.5.0, AppleClang 21). 미리 컴파일한 것은 `<vector>`, `<string>`, `<unordered_map>`, `<map>`, `<iostream>`, `<regex>`, `<algorithm>`, `<functional>`, `<memory>`입니다. 가벼운 헤더만 쓰는 프로젝트라면 이만큼 줄지 않습니다. `PUBLIC`으로 적으면 헤더 목록만 전달되고, 만든 파일을 함께 쓰려면 `REUSE_FROM`을 씁니다. 이때 [두 타겟의 컴파일 옵션이 같아야 합니다](https://cmake.org/cmake/help/v4.4/command/target_precompile_headers.html).

**자주 쓰는 속성은 넷입니다.**

- `VERSION`, `SOVERSION`: 공유 라이브러리의 버전. macOS에서 1.0.0과 1을 주면 `libmylib.1.0.0.dylib`와 링크 두 개가 생깁니다.
- `POSITION_INDEPENDENT_CODE ON`: 정적 라이브러리를 공유 라이브러리에 넣을 때 필요합니다. AppleClang에서는 `-fPIC`가 붙었습니다.
- `INTERPROCEDURAL_OPTIMIZATION TRUE`: LTO(Link Time Optimization)를 켜서 링크할 때 파일 경계를 넘어 최적화합니다. AppleClang 21에서는 `-flto=thin`이 붙었습니다.
- `EXPORT_NAME`: 내보낸 타겟의 이름을 바꿉니다.

## 증상에서 원인으로

| 증상 | 먼저 볼 것 | 확인 방법 |
|---|---|---|
| 가끔 생성 헤더가 없다고 실패하고, 다시 돌리면 성공 | 헤더를 만드는 일과 컴파일의 순서가 없음 | 타겟마다 새 폴더를 만들어 `--target`으로 하나씩 빌드 |
| 생성 명령이 아예 돌지 않음 | `OUTPUT`을 가져가는 타겟이 없음 | 출력에 `COMMENT`가 나오는지 |
| 입력을 고쳤는데 `no work to do` | `DEPENDS`에 입력이나 스크립트가 빠짐. 새 폴더 시험으로는 보이지 않음 | 입력을 바꾸고 결과까지 확인 |
| 바꾼 것이 없는데 매번 다시 컴파일 | 파일을 `add_custom_target`으로 만듦 | 두 번째 빌드가 `no work to do`인지 |
| 같은 파일을 두 번 생성 | 독립된 타겟 둘이 같은 `OUTPUT`을 가짐 | 생성 타겟 하나로 모음 |
| 바꾼 값이 두 번째 빌드에서야 들어감 | 매번 도는 타겟에 `BYPRODUCTS`나 순서가 없음 | 값을 바꾸고 한 번만 빌드해 확인 |
| `prefixed in the build directory` | 내보낼 경로에 내 PC의 폴더가 있음 | `BUILD_INTERFACE`와 `INSTALL_INTERFACE`로 나눔 |
| 설치는 됐는데 옆 팀의 빌드가 실패 | 생성한 헤더를 설치하지 않음 | 빌드 폴더를 치우고 별도 프로젝트로 빌드 |
| `Duplicate preset` | 개인 파일이 팀의 이름을 다시 씀 | 새 이름으로 상속 |

## 정리

- 가끔 깨지던 이유는 헤더 생성과 컴파일의 **순서를 알리지 않아서**였습니다. 100번 중 10번 실패했고, 순서를 알린 뒤에는 0번이었습니다.
- 여러 번 성공한 것보다 나은 증거는 **타겟마다 새 폴더에서 그 타겟만 빌드해 보는 것**입니다. 라이브러리도 빠뜨리지 않습니다. 빠진 `DEPENDS`는 이 방법으로 보이지 않으므로, 입력을 바꾸고 다시 빌드해 확인합니다.
- 파일을 만들면 `add_custom_command(OUTPUT)`, 할 일에 이름을 붙이면 `add_custom_target`입니다. 입력과 스크립트는 모두 `DEPENDS`에 적습니다.
- 내보낼 라이브러리는 빌드할 때의 경로와 설치한 뒤의 경로를 나누고, 생성한 헤더까지 설치합니다.
- 프리셋은 명령을 같게 만들 뿐 환경까지 같게 만들지는 않습니다.

## 시리즈 마무리

CMake 시리즈는 여기서 마칩니다. [Ch 1](/blog/tools/build/cmake/chapter01-intro)의 세 줄짜리 파일에서 시작해, 다른 프로젝트가 가져다 쓸 수 있는 라이브러리까지 왔습니다.

> Modern CMake는 필요한 것을 **타겟에 붙이는 일**에서 시작해, 그 타겟을 **다른 프로젝트가 쓸 수 있게 내보내는 일**로 끝납니다.

이 장의 실패들도 같은 말로 묶입니다. 헤더의 순서도, 경로도, 설치할 파일도 타겟에 적혀 있지 않으면 CMake는 모릅니다. 지금 다루는 프로젝트가 있다면 타겟마다 새 폴더를 만들어 하나씩 빌드하고, 생성에 쓰는 입력을 바꿔 다시 빌드해 봅니다. 그다음에는 [Sanitizers Ch 5](/blog/tools/debugging/sanitizers/chapter05-cmake-ci)에서 같은 프리셋에 메모리 검사 빌드를 더할 수 있습니다.

## 전체 코드

`meter`를 다시 만들어 보려면 `meter/registers.txt`와 아래 파일을 제목의 경로대로 저장합니다. 이 CMakeLists.txt가 마지막에 완성된 모습입니다. 처음의 실패를 보려면 `cmake_minimum_required`와 `project` 두 줄만 남기고 그 아래를 본문의 첫 CMake 코드로 바꾼 다음 `./clean.sh 100`을 돌립니다. 잘 실패하지 않으면 `./clean.sh 10 -j2`로 해 봅니다.

<details>
<summary>meter 프로젝트와 소비자, 반복 빌드 스크립트</summary>

```cmake title="meter/CMakeLists.txt"
cmake_minimum_required(VERSION 3.25)
project(meter VERSION 1.0 LANGUAGES CXX)
include(GNUInstallDirs)
set(GEN "${PROJECT_BINARY_DIR}/generated")

add_custom_command(OUTPUT "${GEN}/meter/ids.h"
    COMMAND "${CMAKE_COMMAND}" -E make_directory "${GEN}/meter"
    COMMAND "${CMAKE_COMMAND}" -DIN=${PROJECT_SOURCE_DIR}/registers.txt
            -DOUT=${GEN}/meter/ids.h -P "${PROJECT_SOURCE_DIR}/tools/make_ids.cmake"
    DEPENDS registers.txt tools/make_ids.cmake
    COMMENT "Generating meter/ids.h"
    VERBATIM)
add_custom_target(make_ids DEPENDS "${GEN}/meter/ids.h")

add_library(ids INTERFACE)
add_dependencies(ids make_ids)
target_include_directories(ids INTERFACE
    "$<BUILD_INTERFACE:${GEN}>"
    "$<INSTALL_INTERFACE:${CMAKE_INSTALL_INCLUDEDIR}>")

add_library(meter lib/src/meter.cpp)
target_include_directories(meter PUBLIC
    "$<BUILD_INTERFACE:${PROJECT_SOURCE_DIR}/lib/include>"
    "$<INSTALL_INTERFACE:${CMAKE_INSTALL_INCLUDEDIR}>")
target_link_libraries(meter PUBLIC ids)
add_executable(app app/main.cpp)
target_link_libraries(app PRIVATE meter)
add_subdirectory(dump)

install(TARGETS meter ids EXPORT meterTargets)
install(DIRECTORY lib/include/ "${GEN}/" DESTINATION ${CMAKE_INSTALL_INCLUDEDIR})
install(EXPORT meterTargets NAMESPACE meter:: FILE meterConfig.cmake
        DESTINATION ${CMAKE_INSTALL_LIBDIR}/cmake/meter)
```

```cmake title="meter/tools/make_ids.cmake"
# usage: cmake -DIN=registers.txt -DOUT=ids.h -P make_ids.cmake
file(STRINGS "${IN}" lines)
set(text "#pragma once\n")
foreach(line IN LISTS lines)
    string(REPLACE " " ";" pair "${line}")
    list(GET pair 0 name)
    list(GET pair 1 address)
    string(APPEND text "#define REG_${name} ${address}\n")
endforeach()
file(WRITE "${OUT}" "${text}")
```

```cpp title="meter/lib/include/meter/meter.h"
#pragma once
#include <meter/ids.h>
int meter_read(int address);
```

```cpp title="meter/lib/src/meter.cpp"
#include <meter/meter.h>
int meter_read(int address) { return address == REG_VOLTAGE ? 230 : 5; }
```

```cpp title="meter/app/main.cpp"
#include <cstdio>
#include <meter/meter.h>
int main() { std::printf("voltage register 0x%x reads %d\n", REG_VOLTAGE, meter_read(REG_VOLTAGE)); }
```

```cmake title="meter/dump/CMakeLists.txt"
add_executable(dump main.cpp)
target_link_libraries(dump PRIVATE ids)
```

```cpp title="meter/dump/main.cpp"
#include <cstdio>
#include <meter/ids.h>
int main() { std::printf("0x%x 0x%x\n", REG_VOLTAGE, REG_CURRENT); }
```

```cmake title="user/CMakeLists.txt"
cmake_minimum_required(VERSION 3.25)
project(user LANGUAGES CXX)
find_package(meter REQUIRED)
add_executable(user main.cpp)
target_link_libraries(user PRIVATE meter::meter)
```

```bash title="clean.sh"
#!/bin/bash
# usage: clean.sh N [cmake --build options]    build N times from an empty directory and count failures
n=$1; shift; bad=0
for i in $(seq "$n"); do
    rm -rf build && cmake -S meter -B build -G Ninja > /dev/null
    cmake --build build "$@" > build.log 2>&1 || bad=$((bad + 1))
done
echo "$bad of $n clean builds failed"
```

</details>

`user/main.cpp`는 `meter/app/main.cpp`를 복사해 씁니다. 설치한 라이브러리를 옮겨서 확인하는 순서입니다.

```bash
cp meter/app/main.cpp user/main.cpp
cmake -S meter -B build -G Ninja && cmake --build build
cmake --install build --prefix "$PWD/stage"
mv build hidden && mv stage moved
cmake -S user -B user-build -G Ninja -DCMAKE_PREFIX_PATH="$PWD/moved"
cmake --build user-build && user-build/user
```

<details>
<summary>프리셋 실험에 쓴 작은 프로젝트</summary>

두 JSON 파일과 같은 폴더에 둡니다. `version.hpp.in`을 고치면 다시 생성되고, `ping`은 부를 때마다 실행됩니다.

```cmake title="CMakeLists.txt"
cmake_minimum_required(VERSION 3.25)
project(AdvancedCheck LANGUAGES CXX)
set(GENERATED_DIR "${CMAKE_CURRENT_BINARY_DIR}/generated")
add_custom_command(OUTPUT "${GENERATED_DIR}/version.hpp"
    COMMAND "${CMAKE_COMMAND}" -E make_directory "${GENERATED_DIR}"
    COMMAND "${CMAKE_COMMAND}" -E copy_if_different
        "${CMAKE_CURRENT_SOURCE_DIR}/version.hpp.in" "${GENERATED_DIR}/version.hpp"
    DEPENDS "${CMAKE_CURRENT_SOURCE_DIR}/version.hpp.in"
    COMMENT "Generating version.hpp"
    VERBATIM)
add_executable(app main.cpp "${GENERATED_DIR}/version.hpp")
target_include_directories(app PRIVATE "${GENERATED_DIR}")
add_custom_target(ping COMMAND "${CMAKE_COMMAND}" -E echo PING VERBATIM)
```

```cpp title="version.hpp.in"
#pragma once
#define APP_VERSION "1.0.0"
```

```cpp title="main.cpp"
#include "version.hpp"
#include <iostream>
int main() { std::cout << "version=" << APP_VERSION << '\n'; }
```

```bash
cmake --preset debug
cmake --build --preset debug
./build/debug/app
cmake --preset personal
cmake --build --preset personal
```

</details>

## 참고 자료

- CMake 4.4 문서의 [`add_custom_command`](https://cmake.org/cmake/help/v4.4/command/add_custom_command.html), [`add_custom_target`](https://cmake.org/cmake/help/v4.4/command/add_custom_target.html), [프리셋](https://cmake.org/cmake/help/v4.4/manual/cmake-presets.7.html), [`target_precompile_headers`](https://cmake.org/cmake/help/v4.4/command/target_precompile_headers.html)
- [Modern CMake](https://cliutils.gitlab.io/modern-cmake/): Henry Schreiner의 무료 온라인 책
- [Professional CMake](https://crascit.com/professional-cmake/): Craig Scott의 책

## 관련 항목

- [Ch 3: 타겟과 라이브러리](/blog/tools/build/cmake/chapter03-targets) — INTERFACE 라이브러리가 경로를 전달하는 원리
- [Ch 7: 설치와 패키징](/blog/tools/build/cmake/chapter07-install) — `EXPORT`와 버전 파일까지 갖춘 설치
- [Ch 8: Modern CMake 베스트 프랙티스](/blog/tools/build/cmake/chapter08-best-practices) — 이 장의 구조가 서 있는 원칙
- [GNU Make 규칙 분석](/blog/tools/build/gnu-make/chapter02-rules) — `OUTPUT`과 `DEPENDS`가 만들어 내는 규칙의 모습
- [Sanitizers Ch 5: CMake와 CI](/blog/tools/debugging/sanitizers/chapter05-cmake-ci) — 같은 프리셋으로 검사용 빌드를 나누는 예
