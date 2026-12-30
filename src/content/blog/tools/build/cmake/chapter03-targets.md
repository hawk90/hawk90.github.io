---
title: "CMake 타겟과 라이브러리 — INTERFACE·PUBLIC·PRIVATE 전파"
slug: "tools/build/cmake/chapter03-targets"
date: 2026-06-02T09:03:00
description: "Modern CMake의 핵심: 타겟 중심 접근법과 라이브러리 생성."
tags: [cmake, build, cpp, library, target]
series: "CMake"
seriesOrder: 3
draft: false
topics: ["tools", "tools/build"]
---

## 왜 타겟 중심 접근법인가

CMake 2.x 시절의 표준 패턴은 *전역 변수*에 모든 것을 담는 모양이었습니다.

```cmake
# 옛 CMake — 전역 설정
set(CMAKE_CXX_FLAGS "${CMAKE_CXX_FLAGS} -Wall")
include_directories(include)
link_libraries(pthread)

add_executable(app1 src/app1.cpp)
add_executable(app2 src/app2.cpp)
# 두 실행 파일 모두에 -Wall, include, pthread가 자동 적용됨
```

작은 프로젝트에서는 깔끔해 보입니다. 하지만 *프로젝트가 커지자마자* 세 가지 문제가 줄줄이 등장합니다.

1. **전역 오염**: 모든 타겟이 *모든 설정*을 받습니다. `app2`가 pthread를 안 쓰는데도 강제 링크되고, 라이브러리 X에만 필요한 매크로가 *모든 라이브러리*에 들어갑니다.
2. **의존성 불명확**: 어떤 타겟이 *무엇 때문에* 특정 옵션을 받았는지 추적이 안 됩니다. 코드 위에서 아래로 흐르는 *순서 의존성*이 모든 줄에 깔립니다.
3. **재사용 불가**: 다른 프로젝트에서 이 라이브러리를 쓰려면, 어떤 옵션·include·라이브러리가 *그 라이브러리를 위해* 필요했는지를 직접 다시 적어야 합니다.

*Modern CMake* 모델은 *모든 것을 타겟에 붙입니다*. CMake 3.0 릴리스 노트는 빌드 규칙 없이 사용 요구사항(usage requirement)만 갖는 `INTERFACE` 라이브러리 타입을 새 기능으로 적고 있고, 현재 [cmake-buildsystem(7)](https://cmake.org/cmake/help/latest/manual/cmake-buildsystem.7.html)은 타겟과 사용 요구사항을 중심으로 빌드 시스템을 설명합니다.

```cmake
# Modern CMake — 타겟별 설정
add_executable(app1 src/app1.cpp)
target_compile_options(app1 PRIVATE -Wall)
target_include_directories(app1 PRIVATE include)
target_link_libraries(app1 PRIVATE pthread)

add_executable(app2 src/app2.cpp)
target_compile_options(app2 PRIVATE -Wall)
target_include_directories(app2 PRIVATE include)
# app2는 pthread 없이 빌드 — 깔끔
```

이 모델의 장점은 *명시성*과 *전이성* 둘입니다. 설정이 *어느 타겟에 붙어 있는지* 코드에서 즉시 보입니다. 그리고 한 타겟을 다른 타겟이 *사용*하면, 필요한 설정이 *자동으로 따라옵니다*(PUBLIC/INTERFACE 가시성). 이게 *전이적 의존성 추적*이고, Modern CMake의 가장 중요한 능력입니다.

![Old CMake vs Modern CMake](/images/blog/cmake/diagrams/ch03-old-vs-modern.svg)

이 챕터의 목표는 셋입니다.

실행 확인은 macOS의 CMake 4.5.0·Ninja 1.13.2·AppleClang 21을 기준으로 합니다. 아래 완성 예제는 C++ 헤더·소스까지 제공하며, 공개 경로와 매크로가 소비자에게 전달되는지 컴파일 단계에서 확인합니다.

1. 타겟의 *세 종류*(실행 파일·라이브러리·커스텀)와 그 차이.
2. *PRIVATE / PUBLIC / INTERFACE* 세 가시성의 의미와 선택 기준.
3. 라이브러리를 *재사용 가능한 단위*로 만드는 표준 패턴.

---

## 타겟이란

CMake에서 **타겟**(target)은 빌드할 대상입니다. 세 가지 종류가 있습니다.

| 종류 | 생성 명령 | 설명 |
|------|-----------|------|
| **실행 파일** | `add_executable` | 프로그램 (.exe, ELF) |
| **라이브러리** | `add_library` | 정적/동적 라이브러리 |
| **커스텀 타겟** | `add_custom_target` | 빌드 단계 (코드 생성 등) |

타겟에는 **속성**(property)이 붙습니다. 컴파일 옵션, 인클루드 경로, 링크 라이브러리 등이 속성입니다.

```cmake
add_executable(app main.cpp)

# 타겟 속성 설정
target_compile_options(app PRIVATE -Wall)
target_include_directories(app PRIVATE include)
target_compile_definitions(app PRIVATE DEBUG_MODE)
target_link_libraries(app PRIVATE pthread)
```

---

## 실행 파일 타겟

### add_executable

```cmake
add_executable(myapp
    src/main.cpp
    src/utils.cpp
)
```

타겟 이름 `myapp`이 생성되는 실행 파일 이름이 됩니다. Linux에서 `myapp`, Windows에서 `myapp.exe`가 됩니다.

### 타겟 속성 설정 명령

```cmake
# 컴파일 옵션 (-Wall, -O2 등)
target_compile_options(myapp PRIVATE -Wall -Wextra)

# 전처리기 정의 (-DFOO=1)
target_compile_definitions(myapp PRIVATE VERSION="1.0.0" DEBUG_MODE)

# 인클루드 디렉터리 (-I)
target_include_directories(myapp PRIVATE include src)

# C++ 표준
target_compile_features(myapp PRIVATE cxx_std_17)

# 링크 옵션
target_link_options(myapp PRIVATE -static)

# 라이브러리 링크
target_link_libraries(myapp PRIVATE pthread mylib)
```

위 설정 명령에는 **가시성 키워드**(PRIVATE, PUBLIC, INTERFACE)를 명시합니다. 다만 `target_link_libraries(myapp mylib)`처럼 키워드를 생략하는 유효한 서명도 있습니다. 한 타겟에서 두 서명을 섞으면 오류가 나므로, 이 글은 명시적인 서명으로 통일합니다. 실행 파일 자체에 필요한 설정은 `PRIVATE`으로 지정합니다.

---

## 라이브러리 타겟

### 정적 라이브러리 (STATIC)

```cmake
add_library(mylib STATIC
    src/mylib.cpp
)
```

컴파일된 오브젝트 파일을 아카이브한 파일입니다.

| 플랫폼 | 확장자 |
|--------|--------|
| Linux/macOS | `.a` |
| Windows | `.lib` |

정적 라이브러리는 링크할 때 필요한 오브젝트를 실행 파일에 포함시킵니다. 해당 `.a`나 `.lib` 자체는 실행할 때 필요하지 않지만, 프로그램이 사용하는 다른 공유 라이브러리나 데이터 파일까지 없어지는 것은 아닙니다.

### 동적 라이브러리 (SHARED)

```cmake
add_library(mylib SHARED
    src/mylib.cpp
)
```

런타임에 로드되는 라이브러리입니다.

| 플랫폼 | 확장자 |
|--------|--------|
| Linux | `.so` |
| macOS | `.dylib` |
| Windows | `.dll` (+ `.lib` import library) |

동적 라이브러리는 여러 프로그램이 **공유**합니다. 실행 파일이 작아지지만, 배포 시 라이브러리 파일이 함께 필요합니다.

### 헤더 전용 라이브러리 (INTERFACE)

```cmake
add_library(mylib INTERFACE)
target_include_directories(mylib INTERFACE include)
target_compile_definitions(mylib INTERFACE USE_MYLIB)
```

컴파일할 소스가 없고 헤더만 있는 라이브러리입니다. 템플릿 라이브러리나 헤더 전용 라이브러리(Boost.Hana, Eigen 등)에 사용합니다.

위처럼 소스가 없는 INTERFACE 라이브러리의 사용 요구사항은 `INTERFACE`로 지정합니다. 모든 속성의 이름이 INTERFACE로 시작한다는 뜻은 아닙니다. 소스를 가진 INTERFACE 타겟이나 `target_sources(... PRIVATE ...)` 같은 별도 형식도 있으므로, 이 예제의 범위를 헤더 전용 사용 요구사항으로 한정합니다. [add_library의 INTERFACE 형식](https://cmake.org/cmake/help/v4.4/command/add_library.html#interface-libraries)에 차이가 정리되어 있습니다.

### 오브젝트 라이브러리 (OBJECT)

```cmake
add_library(common OBJECT
    src/utils.cpp
    src/config.cpp
)
```

오브젝트 파일(.o)만 생성하고 아카이브(.a)하지 않습니다. 여러 타겟에서 같은 소스를 공유할 때 중복 컴파일을 피할 수 있습니다.

```cmake
add_executable(app1 src/app1.cpp)
target_link_libraries(app1 PRIVATE common)

add_executable(app2 src/app2.cpp)
target_link_libraries(app2 PRIVATE common)

# 또는 제너레이터 표현식으로
add_executable(app3 src/app3.cpp $<TARGET_OBJECTS:common>)
```

`target_link_libraries(... common)`은 오브젝트와 사용 요구사항을 함께 전달합니다. 소스에 `$<TARGET_OBJECTS:common>`만 넣는 형식은 오브젝트를 넣을 뿐, `common`의 인클루드 경로나 매크로를 자동 상속하는 대체 문법은 아닙니다. [오브젝트 라이브러리 연결](https://cmake.org/cmake/help/v4.4/command/target_link_libraries.html#linking-object-libraries)을 참고합니다.

### 라이브러리 타입 미지정

```cmake
add_library(mylib src/mylib.cpp)
```

타입을 생략하면 `BUILD_SHARED_LIBS` 변수에 따라 결정됩니다.

```bash
cmake -B build -DBUILD_SHARED_LIBS=ON   # SHARED
cmake -B build -DBUILD_SHARED_LIBS=OFF  # STATIC (기본)
cmake -B build                          # 기존 캐시 값을 유지
```

4.5.0에서 `get_target_property(t mylib TYPE)`로 확인하면 새 빌드 디렉터리에서 변수 없이 구성했을 때 `STATIC_LIBRARY`, 같은 디렉터리에 `-DBUILD_SHARED_LIBS=ON`을 준 뒤 `SHARED_LIBRARY`, 그다음 아무 옵션 없이 다시 구성해도 `SHARED_LIBRARY`였습니다. 캐시에 `BUILD_SHARED_LIBS:UNINITIALIZED=ON`이 남아 있기 때문입니다.

---

## 가시성 키워드: PRIVATE, PUBLIC, INTERFACE

`target_*` 계열 명령에는 *가시성 키워드*가 거의 항상 필요합니다. 이 한 단어가 *설정이 어디까지 흘러가는지*를 결정합니다.

| 키워드 | 현재 타겟 빌드에 사용 | 의존 타겟에도 자동 전파 |
|--------|----------------------|-----------------------|
| `PRIVATE` | ✓ | ✗ |
| `PUBLIC` | ✓ | ✓ |
| `INTERFACE` | ✗ | ✓ |

이 표는 컴파일 옵션·헤더 경로·매크로 같은 **사용 요구사항**의 전파를 설명합니다. 링크 의존성은 라이브러리 종류에 따라 다르게 움직입니다. `B`가 `A`를 `PRIVATE`로 링크하고 `app`이 `B`만 링크하는 프로젝트를 4.5.0·Ninja로 생성해 `build.ninja`의 `app` 링크 줄을 보면 이렇습니다.

| `A`·`B` 종류 | `app`의 `LINK_LIBRARIES` |
|------|------|
| 둘 다 `STATIC` | `libB.a  libA.a` |
| 둘 다 `SHARED` | `-Wl,-rpath,<빌드 디렉터리>  libB.dylib` |

정적 라이브러리는 `A`의 심볼을 최종 링크에서 풀어야 하므로 `PRIVATE`이어도 `libA.a`가 따라옵니다. 공유 라이브러리는 `libB.dylib`가 `A`를 이미 링크했으므로 이 측정의 `app` 링크 줄에서 빠집니다. 이는 런타임에 A가 필요 없다는 뜻이 아닙니다. [정적 라이브러리의 링크 의존성](https://cmake.org/cmake/help/v4.4/manual/cmake-buildsystem.7.html#static-libraries)을 구분합니다.

### 한 줄 정의

- **PRIVATE** — "*나만* 쓸 거다."
- **PUBLIC** — "*나도 쓰고, 나를 쓰는 사람도* 쓸 거다."
- **INTERFACE** — "*나는 안 쓰지만, 나를 쓰는 사람은* 쓸 거다."

### 그림으로 — 의존 그래프와 전파

`app → mylib`라는 의존성이 있을 때, `mylib`에 붙인 옵션이 `app`까지 전파되는지를 가시성이 결정합니다.

![가시성 전파](/images/blog/cmake/diagrams/ch03-visibility-propagation.svg)

### 실제 코드로 — 어느 자리에 어떤 키워드

```cmake
add_library(mylib src/mylib.cpp)

# PRIVATE — mylib 내부 구현 디테일
target_include_directories(mylib PRIVATE src/internal)
target_compile_options(mylib PRIVATE -Wno-unused-parameter)

# PUBLIC — mylib도 쓰고, mylib 헤더를 #include하는 사람도 봐야 함
target_include_directories(mylib PUBLIC include)
target_compile_features(mylib PUBLIC cxx_std_17)

# INTERFACE — mylib는 안 쓰고, mylib 사용자만 알아야 할 매크로
target_compile_definitions(mylib INTERFACE USE_MYLIB)
```

```cmake
add_executable(app src/main.cpp)
target_link_libraries(app PRIVATE mylib)
# 위 한 줄로 app은 자동으로:
#   - include/ 인클루드 경로
#   - cxx_std_17 표준
#   - USE_MYLIB 매크로
# 를 받습니다 (PUBLIC + INTERFACE 항목).
#
# 받지 않는 것:
#   - src/internal 경로 (PRIVATE)
#   - -Wno-unused-parameter (PRIVATE)
```

### 선택 가이드 — 헷갈릴 때 묻는 세 질문

새 설정을 추가하려는데 어떤 키워드를 써야 할지 망설일 때, 다음 세 질문을 던집니다.

1. *내 .cpp가 이 설정을 직접 쓰는가?* — Yes면 (PRIVATE 또는 PUBLIC 후보).
2. *내 헤더가 이 설정에 의존하는가?* — 즉 헤더 안에서 매크로를 참조하거나, 헤더가 다른 라이브러리 헤더를 `#include`하거나. Yes면 (PUBLIC 또는 INTERFACE 후보).
3. *나는 안 쓰지만 다른 사람만 쓰는가?* — Yes면 (INTERFACE 후보).

조합하면:

| 1번 | 2번 | 정답 |
|-----|-----|-----|
| ✓ | ✗ | **PRIVATE** |
| ✓ | ✓ | **PUBLIC** |
| ✗ | ✓ | **INTERFACE** |

가장 흔한 패턴은 `target_include_directories`의 *공개 헤더 경로는 PUBLIC*, *내부 소스의 헤더 경로는 PRIVATE*입니다. 라이브러리 사용자가 보아야 할 헤더 경로가 PUBLIC으로 전파되어, `target_link_libraries`만 호출해도 자동으로 인클루드 경로가 더해집니다.

### 가시성 결정 가이드

| 상황 | 가시성 |
|------|--------|
| 내부 구현 헤더 | PRIVATE |
| 공개 API 헤더 | PUBLIC |
| 헤더 전용 라이브러리의 모든 설정 | INTERFACE |
| 구현 세부사항 (최적화 플래그 등) | PRIVATE |
| 의존 라이브러리 (pthread 등) — 내부 구현 | PRIVATE |
| 의존 라이브러리 — 공개 API에 노출 | PUBLIC |
| 실행 파일의 모든 설정 | PRIVATE |

### 전파 예시 다이어그램

위의 [가시성 전파 다이어그램](#그림으로--의존-그래프와-전파)을 참조하세요. `mylib`의 PUBLIC과 INTERFACE 속성은 `app`에 자동 전파되고, PRIVATE 속성은 전파되지 않습니다.

---

## 라이브러리 연결

### target_link_libraries

```cmake
target_link_libraries(app PRIVATE mylib)
```

`mylib`의 PUBLIC과 INTERFACE 속성이 `app`에 전파됩니다. 링크도 자동으로 처리됩니다.

### 의존성 체인

```cmake
# C가 B를 사용하고, B가 A를 사용
add_library(A src/a.cpp)
add_library(B src/b.cpp)
add_library(C src/c.cpp)

target_link_libraries(B PUBLIC A)    # B의 공개 API에서 A 타입 사용
target_link_libraries(C PRIVATE B)   # C의 내부에서만 B 사용

add_executable(app src/main.cpp)
target_link_libraries(app PRIVATE C)
# app → C → B → A (체인으로 연결)
```

### 시스템 라이브러리

```cmake
# 라이브러리 이름으로 (링커가 찾음)
target_link_libraries(app PRIVATE pthread m dl)

# 전체 경로로
target_link_libraries(app PRIVATE /usr/lib/libfoo.so)

# 플래그로
target_link_libraries(app PRIVATE -lz)
```

---

## 라이브러리 구조

### 전형적인 디렉터리 구조

```text
mylib/
├── CMakeLists.txt
├── include/
│   └── mylib/
│       ├── mylib.hpp      ← 공개 헤더
│       └── types.hpp
└── src/
    ├── mylib.cpp
    └── internal.hpp       ← 내부 헤더
```

공개 헤더는 `include/mylib/` 아래에, 내부 헤더는 `src/` 아래에 둡니다.

### CMakeLists.txt

```cmake
add_library(mylib
    src/mylib.cpp
)

# 별칭 (find_package와 일관된 사용)
add_library(MyLib::mylib ALIAS mylib)

# 인클루드 경로
target_include_directories(mylib
    PUBLIC
        $<BUILD_INTERFACE:${CMAKE_CURRENT_SOURCE_DIR}/include>
        $<INSTALL_INTERFACE:include>
    PRIVATE
        ${CMAKE_CURRENT_SOURCE_DIR}/src
)

# C++ 표준
target_compile_features(mylib PUBLIC cxx_std_17)

# 컴파일 옵션
target_compile_options(mylib
    PRIVATE
        "$<$<CXX_COMPILER_ID:GNU>:-Wall;-Wextra>"
        $<$<CXX_COMPILER_ID:MSVC>:/W4>
)
```

`BUILD_INTERFACE`와 `INSTALL_INTERFACE`는 제너레이터 표현식입니다.

- `BUILD_INTERFACE`: 빌드 트리에서 라이브러리를 사용할 때의 경로
- `INSTALL_INTERFACE`: `make install` 후 사용할 때의 경로

이 코드는 빌드 트리와 설치용 export에 사용할 경로를 구분합니다. 이것만으로 설치 패키지가 만들어지지는 않습니다. 설치·export·Config 파일을 연결하는 절차는 [Ch 7](/blog/tools/build/cmake/chapter07-install)에서 다룹니다.

---

## 별칭 타겟

```cmake
add_library(mylib src/mylib.cpp)
add_library(MyLib::mylib ALIAS mylib)
```

별칭(alias)은 타겟에 네임스페이스 형태의 이름을 붙입니다. 두 가지 장점이 있습니다.

1. **일관성**: `find_package(MyLib)`로 찾은 타겟과 같은 형식
2. **오류 감지**: `::`가 들어간 이름이 타겟이 아니면 빌드 전에 생성 단계에서 오류 발생

```cmake
# 내부에서 직접 빌드
add_subdirectory(libs/mylib)
target_link_libraries(app PRIVATE MyLib::mylib)

# find_package로 찾았을 때도 같은 코드
find_package(MyLib REQUIRED)
target_link_libraries(app PRIVATE MyLib::mylib)
```

별칭이 없으면 `mylib`이 실제 타겟인지 문자열인지 구분하기 어렵습니다. `::`가 들어간 이름은 ALIAS나 IMPORTED 타겟으로만 해석됩니다(정책 `CMP0028`, 3.0 도입, 4.0부터 OLD 동작 제거). 그래서 오타가 링크 단계까지 가지 않고 CMake 단계에서 멈춥니다. 실제 메시지는 아래 "별칭 없이 사용" 절에 있습니다.

---

## 서브디렉터리 추가 — `add_subdirectory`

### 기본 사용

```cmake
add_subdirectory(libs/mylib)
```

해당 디렉터리의 `CMakeLists.txt`를 *그 자리에서* 처리하고, 거기 정의된 타겟을 *현재 프로젝트 트리에 흡수*합니다. C 언어로 치면 `#include`와 비슷하지만 *스코프 처리가 다릅니다*.

### 스코프 — 변수가 어디까지 가는가

`add_subdirectory`는 *새로운 디렉터리 스코프*를 만듭니다. 자식 디렉터리에서 `set()`한 값이 부모로 돌아오면 사라져 있는 것이 이 스코프 때문입니다.

```cmake
# 최상위 CMakeLists.txt
set(MY_VAR "parent value")

add_subdirectory(libs/mylib)   # libs/mylib/CMakeLists.txt가 실행됨

message("After subdir: ${MY_VAR}")  # 여전히 "parent value"
```

```cmake
# libs/mylib/CMakeLists.txt
message("In subdir: ${MY_VAR}")     # "parent value" — 부모 값이 보임

set(MY_VAR "child value")            # 자기 스코프에서만 변경
message("After change: ${MY_VAR}")   # "child value"

# 이 스코프는 add_subdirectory가 끝나면 사라짐
```

규칙은 *두 줄*입니다.

1. *부모의 변수는 자식이 읽을 수 있다.* 자식 스코프는 부모 스코프를 상속합니다.
2. *자식의 변수 변경은 부모에게 안 보인다.* `set()`은 자기 스코프만 변경합니다.

이 두 줄이 *Modern CMake 모델*의 기반입니다. 자식 디렉터리에서 만든 *전역 변수가 부모를 오염시키지 않습니다*. 그 결과 모듈성이 보장됩니다.

자식의 값을 *명시적으로 부모로 올리고* 싶을 때는 `set(VAR value PARENT_SCOPE)`을 씁니다. 하지만 이게 자주 등장하면 설계 신호입니다 — *변수 전달 대신 타겟 속성*(이 글 앞쪽의 [PUBLIC/INTERFACE 가시성](#가시성-키워드-private-public-interface))을 쓸 수 있는지 다시 보세요.

### 타겟은 스코프를 가로질러 *전역*이다

일반 빌드 타겟의 이름은 프로젝트 전체에서 사용할 수 있습니다. 예외는 비전역 IMPORTED 타겟과 그것을 가리키는 로컬 ALIAS입니다. 하위 디렉터리에서 `add_library(imp STATIC IMPORTED)`를 만들면 최상위의 `if(TARGET imp)`는 거짓이었고, `IMPORTED GLOBAL`로 만들면 참이었습니다(4.5.0). `find_package()`가 만드는 타겟도 IMPORTED이므로, 하위 디렉터리에서 찾은 패키지 타겟은 부모에서 보이지 않습니다. 3.24부터는 `find_package(... GLOBAL)`이나 `CMAKE_FIND_PACKAGE_TARGETS_GLOBAL`로 전역 IMPORTED 타겟을 만들 수 있습니다. [별칭 타겟 범위](https://cmake.org/cmake/help/v4.4/command/add_library.html#alias-libraries)를 참고합니다.

```cmake
# libs/mylib/CMakeLists.txt
add_library(mylib src/mylib.cpp)
target_include_directories(mylib PUBLIC include)
```

```cmake
# 최상위
add_subdirectory(libs/mylib)

add_executable(myapp src/main.cpp)
target_link_libraries(myapp PRIVATE mylib)   # 자식이 만든 타겟이 보임
```

타겟에 붙인 PUBLIC/INTERFACE 옵션은 *스코프 경계를 무시하고* 전이됩니다. 변수처럼 사라지지 않습니다. 이게 Modern CMake가 *변수 대신 타겟에 모든 것을 붙이라*고 권하는 핵심 이유입니다.

### `EXCLUDE_FROM_ALL` — 디폴트 빌드에서 빼기

```cmake
add_subdirectory(third_party/google-benchmark EXCLUDE_FROM_ALL)
```

`EXCLUDE_FROM_ALL`은 서브디렉터리의 타겟을 상위 디렉터리의 기본 빌드에서 제외합니다. 4.5.0에서 `sub/`에 정적 라이브러리 `extra`를 두고 `add_subdirectory(sub EXCLUDE_FROM_ALL)`로 넣으면, `cmake --build`가 `app`만 빌드하고 `b/sub/libextra.a`는 생기지 않았습니다. `app`이 `extra`를 링크하게 바꾸자 같은 명령이 `libextra.a`를 만들었습니다. 다른 타겟이 의존하거나 `--target extra`로 직접 지정하면 빌드됩니다. [디렉터리 속성 문서](https://cmake.org/cmake/help/v4.4/prop_dir/EXCLUDE_FROM_ALL.html)에 예외가 정리되어 있습니다.

### 프로젝트 구조 예시

```text
project/
├── CMakeLists.txt          ← 최상위
├── libs/
│   ├── math/
│   │   ├── CMakeLists.txt
│   │   ├── include/
│   │   └── src/
│   └── utils/
│       ├── CMakeLists.txt
│       ├── include/
│       └── src/
├── src/
│   └── main.cpp
└── apps/
    └── cli/
        ├── CMakeLists.txt
        └── main.cpp
```

### 최상위 CMakeLists.txt

```cmake
cmake_minimum_required(VERSION 3.25)
project(MyProject VERSION 1.0.0 LANGUAGES CXX)

# 라이브러리들
add_subdirectory(libs/math)
add_subdirectory(libs/utils)

# 메인 실행 파일
add_executable(myapp src/main.cpp)
target_link_libraries(myapp PRIVATE MyProject::math MyProject::utils)

# 추가 앱
add_subdirectory(apps/cli)
```

### libs/math/CMakeLists.txt

```cmake
add_library(math
    src/add.cpp
    src/multiply.cpp
)
add_library(MyProject::math ALIAS math)

target_include_directories(math
    PUBLIC include
    PRIVATE src
)

target_compile_features(math PUBLIC cxx_std_17)
```

---

## 커스텀 타겟

`add_executable`·`add_library` 외에 *컴파일러 외부 도구*(protoc, doxygen, 셸 스크립트)를 빌드 단계에 통합하는 *커스텀 타겟* 메커니즘이 있습니다. `add_custom_command`와 `add_custom_target`이 그것입니다.

분량이 적지 않아 별도 챕터로 다룹니다 — [Ch 9: Modern Advanced](/blog/tools/build/cmake/chapter09-modern-advanced#커스텀-타겟--add_custom_command-vs-add_custom_target)에서 자세히.

---

## 실전 예시 — 전파를 컴파일로 확인하기

아래 네 파일을 같은 디렉터리 아래에 저장합니다. 공개 헤더 경로는 PUBLIC, 구현용 매크로는 PRIVATE, 소비자 전용 매크로는 INTERFACE로 지정합니다. 소스의 전처리 조건은 세 설정 중 하나라도 잘못 전파되면 컴파일 오류를 냅니다.

```cmake title="CMakeLists.txt"
cmake_minimum_required(VERSION 3.25)
project(TargetCheck LANGUAGES CXX)
add_library(calclib STATIC src/calc.cpp)
add_library(Calculator::calclib ALIAS calclib)
target_include_directories(calclib PUBLIC include)
target_compile_features(calclib PUBLIC cxx_std_17)
target_compile_definitions(calclib PRIVATE CALC_INTERNAL)
target_compile_definitions(calclib INTERFACE CALC_CONSUMER)
add_executable(calc main.cpp)
target_link_libraries(calc PRIVATE Calculator::calclib)
```

공개 헤더는 구현용 매크로에 의존하지 않습니다.

```cpp title="include/calc.hpp"
#pragma once
int add(int left, int right);
```

라이브러리 구현은 PRIVATE 매크로를 받고, 소비자 전용 매크로는 받지 않아야 합니다.

```cpp title="src/calc.cpp"
#include <calc.hpp>
#ifndef CALC_INTERNAL
#error "Library must receive CALC_INTERNAL"
#endif
#ifdef CALC_CONSUMER
#error "Library must not receive CALC_CONSUMER"
#endif
int add(int left, int right) { return left + right; }
```

소비자는 반대 조건을 검사합니다. 공개 헤더는 경로를 다시 지정하지 않아도 찾아야 합니다.

```cpp title="main.cpp"
#include <calc.hpp>
#include <iostream>
#ifdef CALC_INTERNAL
#error "Consumer must not receive CALC_INTERNAL"
#endif
#ifndef CALC_CONSUMER
#error "Consumer must receive CALC_CONSUMER"
#endif
int main() { std::cout << "sum=" << add(2, 3) << '\n'; }
```

Ninja와 C++ 컴파일러가 설치된 macOS·Linux 셸에서 실행합니다.

```bash
cmake -S . -B build -G Ninja -DCMAKE_BUILD_TYPE=Debug
cmake --build build --verbose
./build/calc
```

CMake 4.5.0·AppleClang 21에서 실행한 상세 빌드 출력입니다. 소스 경로는 `<src>`로 줄였습니다.

```text
[1/4] /usr/bin/c++ -DCALC_INTERNAL -I<src>/include -g -std=gnu++17 -arch arm64 -MD -MT CMakeFiles/calclib.dir/src/calc.cpp.o -MF CMakeFiles/calclib.dir/src/calc.cpp.o.d -o CMakeFiles/calclib.dir/src/calc.cpp.o -c <src>/src/calc.cpp
[2/4] /usr/bin/c++ -DCALC_CONSUMER -I<src>/include -g -std=gnu++17 -arch arm64 -MD -MT CMakeFiles/calc.dir/main.cpp.o -MF CMakeFiles/calc.dir/main.cpp.o.d -o CMakeFiles/calc.dir/main.cpp.o -c <src>/main.cpp
[3/4] : && /opt/homebrew/bin/cmake -E rm -f libcalclib.a && /usr/bin/ar qc libcalclib.a  CMakeFiles/calclib.dir/src/calc.cpp.o && /usr/bin/ranlib libcalclib.a && /opt/homebrew/bin/cmake -E touch libcalclib.a && :
[4/4] : && /usr/bin/c++ -g -arch arm64 -Wl,-search_paths_first -Wl,-headerpad_max_install_names CMakeFiles/calc.dir/main.cpp.o -o calc  libcalclib.a && :
$ ./build/calc
sum=5
```

`-DCALC_INTERNAL`은 라이브러리 컴파일(1번)에만, `-DCALC_CONSUMER`는 실행 파일 컴파일(2번)에만 있고, `-I<src>/include`와 PUBLIC으로 건 `-std=gnu++17`은 둘 다에 있습니다.

일부러 하나씩 망가뜨리면 어느 설정이 어디로 가는지 더 분명해집니다. `target_include_directories(calclib PUBLIC include)`를 PRIVATE으로 바꾸면 라이브러리는 빌드되고 소비자 컴파일에서 멈춥니다.

```text
[1/4] Building CXX object CMakeFiles/calclib.dir/src/calc.cpp.o
[2/4] Linking CXX static library libcalclib.a
[3/4] Building CXX object CMakeFiles/calc.dir/main.cpp.o
FAILED: [code=1] CMakeFiles/calc.dir/main.cpp.o
/usr/bin/c++ -DCALC_CONSUMER  -std=gnu++17 -arch arm64 ... -c <src>/main.cpp
<src>/main.cpp:1:10: fatal error: 'calc.hpp' file not found
```

`CALC_CONSUMER`를 INTERFACE 대신 PRIVATE으로 바꾸면 두 전처리 검사가 동시에 걸립니다.

```text
<src>/src/calc.cpp:6:2: error: "Library must not receive CALC_CONSUMER"
<src>/main.cpp:7:2: error: "Consumer must receive CALC_CONSUMER"
```

## 흔한 실수

### 전역 include_directories 사용

```cmake
# 회피: 모든 타겟에 영향
include_directories(include)
add_executable(app1 src/app1.cpp)
add_executable(app2 src/app2.cpp)

# Good: 타겟별 설정
add_executable(app1 src/app1.cpp)
target_include_directories(app1 PRIVATE include)

add_executable(app2 src/app2.cpp)
target_include_directories(app2 PRIVATE other_include)
```

### 링크 서명을 섞어서 사용

```cmake
# 유효한 plain 서명
target_link_libraries(app mylib)

# 별도 대안: 이 타겟의 호출을 처음부터 명시적 서명으로 통일
# 위 plain 호출과 같은 app에 섞어 호출하지 않음
target_link_libraries(app PRIVATE mylib)
```

키워드 생략 자체는 오류가 아닙니다. 위 두 줄을 같은 타겟에 함께 호출하는 것이 오류이고, 4.5.0은 구성 단계에서 이렇게 멈춥니다.

```text
CMake Error at CMakeLists.txt:6 (target_link_libraries):
  The plain signature for target_link_libraries has already been used with
  the target "app".  All uses of target_link_libraries with a target must be
  either all-keyword or all-plain.

  The uses of the plain signature are here:

   * CMakeLists.txt:5 (target_link_libraries)
```

순서를 바꾸면 "The keyword signature ... has already been used"로 같은 오류가 납니다. [target_link_libraries()의 서명](https://cmake.org/cmake/help/v4.4/command/target_link_libraries.html#libraries-for-both-a-target-and-its-dependents)과 혼용 제한을 구분합니다.

### 라이브러리에 모든 설정을 PRIVATE으로

```cmake
# 회피: 사용자가 헤더를 찾을 수 없음
add_library(mylib src/mylib.cpp)
target_include_directories(mylib PRIVATE include)  # 공개 헤더인데 PRIVATE

add_executable(app src/main.cpp)
target_link_libraries(app PRIVATE mylib)
# 오류: mylib.hpp를 찾을 수 없음

# Good: 공개 헤더는 PUBLIC
target_include_directories(mylib PUBLIC include)
```

### 별칭 없이 사용

```cmake
# 회피: 오타가 타겟이 아니라 링커 옵션 -lmyliib로 넘어감
target_link_libraries(app PRIVATE myliib)  # 오타!

# Good: 별칭 사용
add_library(MyLib::mylib ALIAS mylib)
target_link_libraries(app PRIVATE MyLib::myliib)  # 오타!
```

4.5.0에서 첫 번째 오타는 구성·생성을 통과하고 빌드의 링크 단계에서야 실패했습니다.

```text
FAILED: [code=1] app
ld: library 'myliib' not found
clang++: error: linker command failed with exit code 1 (use -v to see invocation)
```

`::`가 들어간 두 번째 오타는 빌드 전에 생성 단계에서 멈춥니다.

```text
CMake Error at CMakeLists.txt:6 (target_link_libraries):
  Target "app" links to:

    MyLib::myliib

  but the target was not found.  Possible reasons include:

    * There is a typo in the target name.
    * A find_package call is missing for an IMPORTED target.
    * An ALIAS target is missing.
...
CMake Generate step failed.  Build files cannot be regenerated correctly.
```

### 순환 의존성

순환이 오류인지는 라이브러리 종류가 정합니다. 4.5.0에서 아래 A·B를 `STATIC`으로 만들면 생성·빌드가 통과하고, `app` 링크 줄에 `libA.a  libB.a  libA.a  libB.a`처럼 두 아카이브가 반복해 들어갑니다. 둘을 `SHARED`로 바꾸면 생성 단계에서 멈춥니다.

```text
CMake Error: The inter-target dependency graph contains the following strongly connected component (cycle):
  "A" of type SHARED_LIBRARY
    depends on "B" (weak)
  "B" of type SHARED_LIBRARY
    depends on "A" (weak)
At least one of these targets is not a STATIC_LIBRARY.  Cyclic dependencies are allowed only among static libraries.
```

정적 라이브러리의 순환도 링크 줄을 반복해서 푸는 것이라, 두 라이브러리를 따로 떼어 쓸 수 없다는 점은 그대로입니다. 아래는 공통 부분을 분리해 의존 방향을 한쪽으로 만드는 설계입니다.

```cmake
# 회피: A → B → A
add_library(A src/a.cpp)
add_library(B src/b.cpp)
target_link_libraries(A PRIVATE B)
target_link_libraries(B PRIVATE A)  # 순환!

# 해결: 공통 부분을 분리
add_library(common src/common.cpp)
add_library(A src/a.cpp)
add_library(B src/b.cpp)
target_link_libraries(A PRIVATE common)
target_link_libraries(B PRIVATE common)
```

---

## 정리

- **타겟**은 CMake의 핵심 빌드 단위입니다.
- `add_executable`: 실행 파일, `add_library`: 라이브러리.
- 라이브러리 종류: `STATIC`, `SHARED`, `INTERFACE`, `OBJECT`.
- **가시성**: `PRIVATE`(내부만), `PUBLIC`(내부+전파), `INTERFACE`(전파만).
- `target_link_libraries`로 타겟을 연결하면 PUBLIC/INTERFACE 속성이 전파됩니다.
- **Modern CMake**: 전역 변수 대신 `target_*` 명령으로 타겟별 설정.
- **별칭**: `MyLib::mylib` 형태로 일관성과 오류 감지 향상.

## 다음 장 예고

[Ch 4: 옵션과 캐시 변수](/blog/tools/build/cmake/chapter04-options)에서는 옵션과 캐시 변수를 다룹니다. `option()`, `set(... CACHE ...)`, 그리고 CMakePresets.json으로 빌드 구성을 관리합니다.

## 참고 자료

- [CMake - add_library](https://cmake.org/cmake/help/v4.4/command/add_library.html)
- [CMake - target_link_libraries](https://cmake.org/cmake/help/v4.4/command/target_link_libraries.html)
- [It's Time To Do CMake Right](https://pabloariasal.github.io/2018/02/19/its-time-to-do-cmake-right/)

## 관련 항목

- [Ch 2: CMake 언어](/blog/tools/build/cmake/chapter02-language) — 타겟 명령에 들어가는 변수·제너레이터 표현식
- [Ch 4: 옵션과 캐시 변수](/blog/tools/build/cmake/chapter04-options) — 타겟 구성을 사용자가 고를 수 있게 만들기
- [Ch 8: Modern CMake 베스트 프랙티스](/blog/tools/build/cmake/chapter08-best-practices) — 타겟 중심 설계를 프로젝트 규모로 확장한 정리
- [GNU Make 규칙 분석](/blog/tools/build/gnu-make/chapter02-rules) — Make의 타겟은 파일, CMake의 타겟은 속성 묶음이라는 차이
- [cmake-buildsystem(7)](https://cmake.org/cmake/help/v4.4/manual/cmake-buildsystem.7.html) — 타겟과 사용 요구사항(usage requirements)의 공식 설명
