---
title: "Buildroot 새 패키지 작성 — autotools·cmake·python 통합"
slug: "embedded/buildroot/chapter09-new-package"
date: 2026-05-19T09:09:00
description: "빌드는 성공했는데 보드에서 기능이 빠지는 패키지를 htop으로 재현하고, htop·cJSON·pySerial의 소스에서 무엇을 읽어 .mk에 옮겨 적을지, 빌드가 끝난 뒤 무엇을 더 확인할지 정리합니다."
series: "Buildroot Practical"
seriesOrder: 9
tags: [embedded, buildroot, package, autotools, cmake, python]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **`.mk`에는 소스가 이미 정해 둔 것을 옮겨 적고, 소스가 "알아서 찾겠다"고 남겨 둔 것은 내가 정해 적습니다.** 뒤쪽을 빠뜨려도 빌드는 성공합니다. 그래서 기능이 빠졌다는 것은 보드에서야 압니다.

## 어떤 문제를 푸는가

프로세스 상태를 보여 주는 `htop`을 고쳐 쓰는 회사가 있다고 합시다. 본체의 `package/htop`을 외부 트리에 복사해 `htop-acme`라는 이름을 붙였고, `make`는 오류 없이 끝납니다. 보드에서 `htop`도 잘 뜹니다. 그런데 코어가 여럿인 보드에서 프로세스를 특정 코어에 묶는 `a` 키를 눌러도 아무 일이 없습니다. htop의 매뉴얼에는 `a`가 CPU affinity를 정하는 키라고 적혀 있는데, 보드의 도움말 화면에는 그 줄이 없습니다. 오류 메시지도 없습니다.

원인은 빌드 로그에 한 단어로 남아 있습니다. 이 글은 그 단어를 찾는 데서 시작해 두 가지에 답합니다. **처음 보는 소스를 패키지로 만들 때 `.mk`의 각 줄을 어디서 읽어 채우는가**, 그리고 **빌드가 성공한 뒤 무엇을 더 확인해야 동료에게 넘길 수 있는가**입니다.

`Config.in`과 `.mk`가 각각 무슨 일을 하는지, 이름이 어떻게 이어지는지는 [Ch 5](/blog/embedded/buildroot/chapter05-package-system)에서 봤습니다. 여기서는 소스에 빌드 시스템이 이미 있는 경우만 다룹니다. 기준은 **Buildroot 2026.02.3**이고, 예로 쓰는 소스는 이 버전이 받는 htop 3.4.1, cJSON 1.7.19, pySerial 3.5입니다.

## 소스를 풀어 먼저 읽을 것

`.mk`를 쓰기 전에 받은 소스를 풀어 봅니다. 어떤 파일이 있는지로 인프라(infrastructure, `.mk` 마지막 줄에서 부르는 매크로)가 정해지고, 나머지 줄도 대부분 소스 안에 답이 있습니다. 아래 표는 자기 소스에 맞는 열 하나만 골라 찾아보는 용도입니다. `AC_`나 `PKG_`로 시작하는 이름은 `configure`의 원본인 `configure.ac`에서 컴파일러나 라이브러리를 찾는 명령입니다.

| 알고 싶은 것 | `configure`가 있음 | `CMakeLists.txt`가 있음 | `setup.py`나 `pyproject.toml`이 있음 |
|---|---|---|---|
| 인프라 | `autotools-package` | `cmake-package` | `python-package` |
| 필요한 라이브러리 | `configure.ac`의 `AC_CHECK_LIB`, `PKG_CHECK_MODULES` | `find_package`, `pkg_check_modules` | `install_requires`, `[project]`의 `dependencies` |
| 켜고 끌 기능 | `./configure --help` | `option(...)` | `extras_require`, `optional-dependencies` |
| C++이 필요한가 | `AC_PROG_CXX` | `project(...)`에 `LANGUAGES C`가 없음 | 확장 모듈의 소스 |
| 라이선스 | `COPYING`, `LICENSE`. 소스 파일 머리말도 확인 | 같음 | 같음 |
| 다른 패키지가 링크하는가 | 헤더와 라이브러리를 설치하는지 | `install(TARGETS ...)` | 해당 없음 |

마지막 줄의 답이 "그렇다"면 `_INSTALL_STAGING = YES`를 적습니다. staging은 다른 패키지를 컴파일할 때 쓰는 헤더와 라이브러리가 모이는 곳이고, 기본값은 설치하지 않는 것입니다.

## 사례 1: autotools-package — htop-acme

본체에 같은 이름의 패키지가 있으면 외부 트리에서 다시 정의할 수 없습니다([Ch 6](/blog/embedded/buildroot/chapter06-br2-external)). 그래서 이름을 바꿔 복사합니다.

```text
br2-acme/package/htop-acme/
├── Config.in
├── htop-acme.hash
└── htop-acme.mk
```

`Config.in`은 본체의 것에서 이름만 바꿉니다.

```text title="Config.in"
config BR2_PACKAGE_HTOP_ACME
	bool "htop-acme"
	depends on BR2_USE_MMU # fork()
	depends on !BR2_STATIC_LIBS # dlopen()
	select BR2_PACKAGE_NCURSES
	help
	  htop is an interactive text-mode process viewer for Linux.
	  It aims to be a better top.

	  https://htop.dev/

comment "htop-acme needs a toolchain w/ dynamic library"
	depends on BR2_USE_MMU
	depends on BR2_STATIC_LIBS
```

`comment`는 조건이 맞지 않아 메뉴에 보이지 않을 때 그 이유를 대신 보여 주는 줄입니다. 외부 트리의 최상위 `Config.in`에는 이 파일을 읽는 `source "$BR2_EXTERNAL_ACME_PATH/package/htop-acme/Config.in"`을 넣습니다.

### `configure`가 스스로 정하는 옵션 찾기

이제 `a` 키로 돌아갑니다. 소스를 푼 디렉터리에서 기본값이 `check`인 옵션을 찾습니다.

```bash
make htop-acme-patch
cd output/build/htop-acme-3.4.1
./configure --help | grep -B3 'default=check'
```

htop 3.4.1에는 다섯 개가 있습니다. `affinity`, `unwind`, `capabilities`, `delayacct`, `sensors`입니다. `check`는 "적어 주지 않으면 찾아보고 정하겠다"는 뜻입니다. 본체의 `htop.mk`가 적어 준 것은 이 가운데 `capabilities`와 `sensors` 둘뿐입니다. 나머지 셋은 `configure`가 정합니다.

문제는 교차 컴파일입니다. `affinity`는 작은 프로그램을 **실행해** 확인하는데, 보드용 프로그램은 빌드 머신에서 돌지 않습니다. Buildroot처럼 `--build`와 `--host`를 다르게 주고 `configure`를 돌리면 로그에 이렇게 나옵니다.

```text
checking for usable sched_setaffinity... assume yes (cross compiling)
...
  affinity:                  check
```

"yes로 가정한다"고 적고는 값을 `yes`로 바꾸지 않습니다. 뒤의 코드는 `yes`일 때만 기능을 켜므로 결과는 꺼짐입니다. `config.h`에서 확인할 수 있습니다.

```text
$ grep HAVE_AFFINITY config.h
/* #undef HAVE_AFFINITY */
```

이 값이 없으면 `a` 키를 맡은 함수는 아무 일도 하지 않고 돌아옵니다(`Action.c`의 `actionSetAffinity`). 도움말 화면의 `a` 줄도 같은 조건으로 묶여 있어 함께 빠집니다. 처음의 증상입니다.

찾는 방법에 따라 실패하는 모습도 다릅니다.

| `configure`가 찾는 방법 | htop의 예 | 교차 컴파일에서 생기는 일 |
|---|---|---|
| 프로그램을 실행해 본다 | `affinity` | 실행할 수 없어 소스에 적힌 대체 값으로 간다 |
| 라이브러리를 링크해 본다 | `capabilities`, `unwind` | 그때 staging에 있으면 켜지고 없으면 꺼진다 |
| `/usr/include/...`를 직접 본다 | `delayacct` | Buildroot의 컴파일러 래퍼가 빌드 머신의 경로를 거부하므로 찾지 못한다 |

둘째 줄이 더 까다롭습니다. **같은 `.config`라도 결과가 달라질 수 있습니다.** 의존성으로 적지 않은 라이브러리는 htop보다 먼저 빌드된다는 보장이 없습니다. 전체를 빌드한 트리와 `make htop-acme`만 먼저 한 트리에서 staging의 내용이 다를 수 있습니다. `cap_init()`만 든 가짜 `libcap`을 만들어 놓고 `configure`를 네 번 돌려 봤습니다.

| `libcap` | 준 옵션 | `capabilities` |
|---|---|---|
| 없음 | 없음 | `no` |
| 있음 | 없음 | **`yes`** |
| 있음 | `--disable-capabilities` | `no` |
| 없음 | `--enable-capabilities` | `configure: error: can not find required library libcap` |

옵션을 적으면 결과가 하나로 정해집니다. 켜라고 했는데 라이브러리가 없으면 조용히 끄지 않고 멈춥니다. 그래서 `.mk`에는 켤 때와 끌 때를 모두 적습니다.

### htop-acme.mk

본체의 `htop.mk`에서 변수 이름을 바꾸고 빠진 세 옵션을 더한 파일입니다.

```makefile title="htop-acme.mk"
################################################################################
#
# htop-acme
#
################################################################################

HTOP_ACME_VERSION = 3.4.1
HTOP_ACME_SOURCE = htop-$(HTOP_ACME_VERSION).tar.xz
HTOP_ACME_SITE = https://github.com/htop-dev/htop/releases/download/$(HTOP_ACME_VERSION)
HTOP_ACME_DEPENDENCIES = ncurses
# Prevent htop build system from searching the host paths
HTOP_ACME_CONF_ENV = HTOP_NCURSES_CONFIG_SCRIPT=$(STAGING_DIR)/usr/bin/$(NCURSES_CONFIG_SCRIPTS)
HTOP_ACME_LICENSE = GPL-2.0+
HTOP_ACME_LICENSE_FILES = COPYING
HTOP_ACME_CONF_OPTS = --disable-delayacct --disable-unwind

# ac_cv_prog_cc_c99 is required for BR2_USE_WCHAR=n because the C99 test
# provided by autoconf relies on wchar_t.
HTOP_ACME_CONF_ENV += ac_cv_prog_cc_c99=-std=gnu99

# --enable-static links the main binary statically in htop.
ifeq ($(BR2_SHARED_STATIC_LIBS),y)
HTOP_ACME_CONF_OPTS += --disable-static
endif

# configure cannot probe affinity when cross-compiling, so choose here.
# htop rejects affinity together with hwloc.
ifeq ($(BR2_PACKAGE_HWLOC),y)
HTOP_ACME_CONF_OPTS += --enable-hwloc --disable-affinity
HTOP_ACME_DEPENDENCIES += hwloc
else
HTOP_ACME_CONF_OPTS += --disable-hwloc --enable-affinity
endif

ifeq ($(BR2_PACKAGE_LIBCAP),y)
HTOP_ACME_CONF_OPTS += --enable-capabilities
HTOP_ACME_DEPENDENCIES += libcap
else
HTOP_ACME_CONF_OPTS += --disable-capabilities
endif

ifeq ($(BR2_PACKAGE_LM_SENSORS),y)
HTOP_ACME_CONF_OPTS += --enable-sensors
HTOP_ACME_DEPENDENCIES += lm-sensors
else
HTOP_ACME_CONF_OPTS += --disable-sensors
endif

ifeq ($(BR2_PACKAGE_NCURSES_WCHAR),y)
HTOP_ACME_CONF_OPTS += --enable-unicode
else
HTOP_ACME_CONF_OPTS += --disable-unicode
endif

$(eval $(autotools-package))
```

`libcap` 부분이 되풀이해 쓰는 모양입니다. 켤 때는 `--enable-…`와 `_DEPENDENCIES`가 함께 가고, 끌 때는 `--disable-…`를 적습니다. `--enable-…`만 적으면 `libcap`이 먼저 빌드된다는 보장이 없어 앞의 표 마지막 줄처럼 멈출 수 있습니다. `HTOP_ACME_CONF_ENV`의 첫 줄은 `configure`가 빌드 머신의 `ncurses6-config`를 찾아 쓰지 않도록 staging의 것을 알려 줍니다.

Buildroot가 이 설정에서 만든 값은 다음과 같습니다.

```text
$ make -s printvars VARS=HTOP_ACME_CONF_OPTS QUOTED_VARS=YES
HTOP_ACME_CONF_OPTS='--disable-delayacct --disable-unwind --disable-hwloc --enable-affinity --disable-capabilities --disable-sensors --disable-unicode'
```

이 값을 그대로 주고 교차 컴파일로 `configure`를 다시 돌리면 요약이 `affinity: yes`로 바뀌고 `config.h`에 `#define HAVE_AFFINITY 1`이 들어갑니다. 위의 `configure` 시험은 macOS에서 clang으로 했고, 고친 패키지를 보드용으로 빌드해 `a` 키를 눌러 보지는 않았습니다. 이미 빌드한 트리라면 `make htop-acme-reconfigure`로 `configure`부터 다시 합니다.

`check`라는 표시는 소스를 쓴 사람이 도움말에 적어 줘야 보입니다. `auto`라고 적는 프로젝트도 있고 아무 표시가 없는 것도 있습니다. 그때는 `configure.ac`에서 `AC_CHECK_LIB`, `PKG_CHECK_MODULES`, `AC_RUN_IFELSE`를 찾아 옵션과 짝을 맞춥니다.

### htop-acme.hash

받은 파일이 바뀌지 않았는지 확인하는 값입니다. 파일을 만들지 않으면 검사도 하지 않습니다. `BR2_DOWNLOAD_FORCE_CHECK_HASHES=y`인 QEMU 설정에서도 경고만 나오고 빌드가 이어졌습니다.

```text
>>> htop-acme 3.4.1 Downloading
...
WARNING: no hash file for htop-3.4.1.tar.xz
```

값은 `sha256sum`으로 계산하고, 만든 쪽이 값을 공개했다면 그것과 비교합니다. 라이선스 파일도 함께 적어 두면 버전을 올릴 때 라이선스가 바뀐 것을 `make legal-info`가 알려 줍니다.

```bash
make htop-acme-extract
sha256sum dl/htop-acme/htop-3.4.1.tar.xz output/build/htop-acme-3.4.1/COPYING
```

```text title="htop-acme.hash"
# From https://github.com/htop-dev/htop/releases/download/3.4.1/htop-3.4.1.tar.xz.sha256
sha256  904f7d4580fc11cffc7e0f06895a4789e0c1c054435752c151e812fead9f6220  htop-3.4.1.tar.xz

# Locally calculated
sha256  8177f97513213526df2cf6184d8ff986c675afb514d4e68a404010521b880643  COPYING
```

값이 다르면 받은 파일을 지우고, 다른 서버에서도 맞는 파일을 얻지 못하면 빌드가 멈춥니다. 첫 글자를 일부러 바꿔 본 결과입니다.

```text
ERROR: htop-3.4.1.tar.xz has wrong sha256 hash:
ERROR: expected: 004f7d4580fc11cffc7e0f06895a4789e0c1c054435752c151e812fead9f6220
ERROR: got     : 904f7d4580fc11cffc7e0f06895a4789e0c1c054435752c151e812fead9f6220
ERROR: Incomplete download, or man-in-the-middle (MITM) attack
```

이어서 백업 서버 `sources.buildroot.net`에서도 찾다가 404로 끝났습니다. 내 외부 트리에만 있는 패키지는 그 서버에 없기 때문입니다. 그러니 **로그 끝의 404만 보면 원인을 잘못 짚습니다.** 위로 올라가 `wrong sha256 hash`가 있는지 봅니다. `got`의 값을 `.hash`에 그대로 옮겨 적는 것은 검사를 끄는 것과 같습니다. 만든 쪽이 공개한 값과 먼저 비교합니다.

## 사례 2: cmake-package — cJSON

두 번째는 라이브러리입니다. CMake 패키지에서는 무엇을 적느냐보다 **무엇이 이미 들어가 있는지**를 먼저 압니다. `cmake-package`는 모든 패키지에 다음을 넘깁니다(`package/pkg-cmake.mk`).

- 컴파일러와 staging의 위치를 적은 `CMAKE_TOOLCHAIN_FILE`
- `BUILD_SHARED_LIBS`. 정적 라이브러리만 쓰는 설정이면 `OFF`, 아니면 `ON`
- `BUILD_TESTING`, `BUILD_TESTS`, `BUILD_TEST`, `BUILD_EXAMPLES`, `BUILD_EXAMPLE`, `BUILD_DOCS`, `BUILD_DOC`은 모두 `OFF`

이것들은 `_CONF_OPTS`에 다시 적지 않습니다. 공유와 정적을 고르는 옵션을 패키지마다 만들 필요도 없습니다. 남는 일은 소스가 **다른 이름으로 만든 옵션**을 찾는 것입니다.

```text
$ grep -n 'option(' CMakeLists.txt | grep -E 'FLAGS|TEST|UTILS|STATIC'
18:option(ENABLE_CUSTOM_COMPILER_FLAGS "Enables custom compiler flags" ON)
117:option(BUILD_SHARED_AND_STATIC_LIBS "Build both shared and static libraries" Off)
174:option(ENABLE_CJSON_UTILS "Enable building the cJSON_Utils library." OFF)
240:option(ENABLE_CJSON_TEST "Enable building cJSON test" ON)
```

테스트를 켜는 이름이 `BUILD_TESTING`이 아니라 `ENABLE_CJSON_TEST`입니다. 위의 `OFF`들만 주고 구성하면 CMake가 이렇게 알려 줍니다.

```text
CMake Warning:
  Manually-specified variables were not used by the project:

    BUILD_DOC
    BUILD_DOCS
    BUILD_EXAMPLE
    BUILD_EXAMPLES
    BUILD_TEST
    BUILD_TESTING
    BUILD_TESTS
```

이 경고는 오류가 아닙니다. 인프라가 모든 패키지에 같은 이름을 넘기므로 자주 나옵니다. 다만 `BUILD_TESTING`이 목록에 있으면 **테스트를 끄는 이름이 따로 있는지** 찾아볼 이유가 됩니다. 이 상태로 빌드하니 테스트 19개도 함께 컴파일됐습니다. 설치되는 파일은 같았으므로 이미지에는 차이가 없지만, 빌드가 길어지고 테스트 코드의 컴파일 오류로 패키지가 실패할 수도 있습니다.

본체의 `cjson.mk`는 이렇게 채웁니다. 취약점 추적용 변수와, Buildroot 설정에 따라 `BUILD_SHARED_AND_STATIC_LIBS`와 `ENABLE_CJSON_UTILS`를 켜고 끄는 부분은 뺐습니다.

```makefile
CJSON_VERSION = 1.7.19
CJSON_SITE = $(call github,DaveGamble,cjson,v$(CJSON_VERSION))
CJSON_INSTALL_STAGING = YES
CJSON_LICENSE = MIT
CJSON_LICENSE_FILES = LICENSE
# Set ENABLE_CUSTOM_COMPILER_FLAGS to OFF in particular to disable
# -fstack-protector-strong which depends on BR2_TOOLCHAIN_HAS_SSP
CJSON_CONF_OPTS += \
	-DENABLE_CJSON_TEST=OFF \
	-DENABLE_CUSTOM_COMPILER_FLAGS=OFF

$(eval $(cmake-package))
```

`ENABLE_CUSTOM_COMPILER_FLAGS`를 끄는 이유는 주석에 있습니다. 이 옵션이 켜지면 `-Werror`도 함께 붙습니다. 개발할 때는 좋지만, 컴파일러를 올려 새 경고가 하나 생기면 패키지 빌드가 멈춥니다. `INSTALL_STAGING = YES`는 다른 프로그램이 `cJSON.h`를 쓰기 때문입니다.

### `project()`에 언어가 없으면 C++까지 찾습니다

cJSON은 `project(cJSON VERSION 1.7.19 LANGUAGES C)`라고 적었습니다. `LANGUAGES`가 없으면 CMake는 C와 C++ 컴파일러를 둘 다 찾습니다. C++을 끈 toolchain이라면 `cmake-package`는 C++ 컴파일러 자리에 `/bin/false`를 넣습니다. 소스가 모두 C인 프로젝트도 이때는 C++ 컴파일러가 `is not able to compile a simple test program`이라는 오류로 멈춥니다. 고르는 길은 둘입니다.

- 소스가 정말 C뿐이면 `project()`에 `LANGUAGES C`를 넣는 패치를 만듭니다.
- C++ 소스가 있으면 `Config.in`에 `depends on BR2_INSTALL_LIBSTDCPP`를 적습니다.

내 설정에 C++이 켜져 있으면 이 차이는 드러나지 않습니다. 다른 설정을 쓰는 동료가 먼저 만납니다.

### 소스를 고쳐야 하면 패치로 남깁니다

cJSON 1.7.19를 CMake 4로 구성하면 시작하자마자 멈춥니다.

```text
CMake Error at CMakeLists.txt:2 (cmake_minimum_required):
  Compatibility with CMake < 3.5 has been removed from CMake.
```

Buildroot는 빌드 머신에 쓸 만한 CMake가 있으면 그것을 쓰므로, 최신 배포판으로 옮긴 날 갑자기 생기는 실패입니다. 본체는 `package/cjson/0001-make_compatible_with_cmake_4.0.patch`로 해결했습니다. 설명을 줄이면 이런 모양입니다.

```diff
Subject: [PATCH] Make compatible with CMake 4.0

Signed-off-by: Peter Korsgaard <peter@korsgaard.com>
Upstream: https://github.com/DaveGamble/cJSON/pull/935
---
--- a/CMakeLists.txt
+++ b/CMakeLists.txt
@@ -1,5 +1,5 @@
 set(CMAKE_LEGACY_CYGWIN_WIN32 0)
-cmake_minimum_required(VERSION 3.0)
+cmake_minimum_required(VERSION 3.5)
 
 project(cJSON
     VERSION 1.7.19
```

매뉴얼은 패치 머리에 이유와 `Signed-off-by`를 적고, 가능하면 `Upstream:`으로 원래 프로젝트의 커밋이나 제안을 남기라고 합니다. 버전을 올릴 때 이 줄을 보고 패치를 지워도 되는지 판단합니다. 파일 이름의 번호가 적용 순서이고, 이미 푼 소스에는 새 패치가 들어가지 않으므로 `make cjson-dirclean`부터 다시 합니다.

autotools 패키지에서 패치가 `configure.ac`나 `Makefile.am`을 고친다면 `HTOP_ACME_AUTORECONF = YES`도 적습니다. `configure`는 그 파일에서 만들어진 결과물이라, 다시 만들지 않으면 고친 내용이 반영되지 않습니다.

## 사례 3: python-package — pyserial 같은 패키지

Python 패키지에서는 먼저 **무엇으로 빌드하는지**를 적습니다. Buildroot가 추측하지 않으므로 `_SETUP_TYPE`이 없으면 오류로 멈춥니다. 답은 `pyproject.toml`의 `build-backend`에 있습니다.

| 소스에 적힌 것 | `_SETUP_TYPE` | 본체에서 쓴 줄 수 |
|---|---|---:|
| `setuptools.build_meta`, 또는 `setup.py`만 있음 | `setuptools` | 450 |
| `hatchling.build` | `hatch` | 50 |
| `flit_core.buildapi` | `flit` | 48 |
| `poetry.core.masonry.api` | `poetry` | 22 |
| `backend-path`로 소스 안의 빌드 코드를 가리킴 | `pep517` | 16 |
| `maturin`(Rust) | `maturin` | 5 |
| `setuptools`에 `setuptools-rust`를 더함 | `setuptools-rust` | 4 |

앞의 다섯 줄은 본체의 `utils/scanpypi`가 판단하는 규칙과 같습니다. 줄 수는 `package/python-*/*.mk`에서 셌습니다. 빌드 머신용으로만 쓰는 `flit-bootstrap`은 뺐습니다.

pySerial 3.5에는 `pyproject.toml`이 없고 `setup.py`만 있습니다. 그래서 본체의 `python-serial.mk`는 이렇습니다.

```makefile
PYTHON_SERIAL_VERSION = 3.5
PYTHON_SERIAL_SOURCE = pyserial-$(PYTHON_SERIAL_VERSION).tar.gz
PYTHON_SERIAL_SITE = https://files.pythonhosted.org/packages/1e/7d/ae3f0a63f41e4d2f6cb66a5b57197850f919f59e558159a4dd3a818f5082
PYTHON_SERIAL_LICENSE = BSD-3-Clause
PYTHON_SERIAL_LICENSE_FILES = LICENSE.txt
PYTHON_SERIAL_SETUP_TYPE = setuptools

$(eval $(python-package))
$(eval $(host-python-package))
```

`SITE`의 긴 경로는 PyPI의 다운로드 링크에서 파일 이름을 뺀 것입니다. 마지막 줄은 빌드 머신에서도 이 모듈이 필요할 때만 적습니다. `python3`는 인프라가 의존성에 붙입니다. 외부 트리에 둘 때는 `Config.in`에 `depends on BR2_PACKAGE_PYTHON3`도 적습니다. 본체의 Python 모듈은 그 조건이 걸린 메뉴 안에 있어서 적지 않아도 됩니다.

### 실행할 때 필요한 모듈은 빌드가 알려 주지 않습니다

Python 모듈은 `import`할 때 서로를 찾습니다. 빌드 중에는 실행하지 않으므로, 빠뜨린 모듈이 있어도 이미지는 만들어지고 보드에서 `ModuleNotFoundError`가 납니다. `install_requires`나 `dependencies`에 적힌 것을 다음처럼 나눠 옮깁니다.

| 필요한 때 | 예 | `Config.in` | `.mk` |
|---|---|---|---|
| 보드에서 실행할 때만 | 순수 Python 모듈 | `select BR2_PACKAGE_PYTHON_SERIAL # runtime` | 적지 않음 |
| 빌드할 때 링크하고 실행할 때도 | PyYAML의 `libyaml` | `select BR2_PACKAGE_LIBYAML` | `PYTHON_PYYAML_DEPENDENCIES = … libyaml` |
| 빌드할 때만 | Cython | 적지 않음 | `host-python-cython` |

첫 줄 끝의 `# runtime`은 `_DEPENDENCIES`에 없는 이유를 읽는 사람에게 알려 주는 관례입니다. `ssl`이나 `sqlite3`처럼 Python에 딸린 모듈도 확인합니다. Buildroot에서는 이런 모듈을 `BR2_PACKAGE_PYTHON3_SSL` 같은 옵션으로 따로 켜는데, 패키지의 의존성 목록에는 나오지 않습니다.

PyPI에 있는 패키지라면 `utils/scanpypi <이름> -o <외부 트리의 package 디렉터리>`가 `.mk`, `Config.in`, `.hash`의 초안을 만듭니다. 매뉴얼은 라이선스가 추측한 값이고 Python에 딸린 모듈은 알아낼 수 없으니 직접 확인하라고 적습니다. 의존성을 읽으려고 받은 패키지의 빌드 코드를 내 컴퓨터에서 실행하기도 하므로, 믿을 수 없는 패키지에는 쓰지 않습니다.

## 빌드가 성공한 뒤 확인할 것

`make htop-acme`의 성공은 내 트리에서 컴파일됐다는 뜻입니다. 나머지는 따로 확인합니다. 아래로 갈수록 오래 걸립니다.

| 확인 | 찾아내는 것 | 찾지 못하는 것 |
|---|---|---|
| `utils/check-package -b <파일들>` | 형식, 변수 이름 앞부분(`HTOP_ACME_`)의 오타 | `_DEPENDENCY`처럼 뒷부분이 틀린 이름, 옵션이나 의존성의 누락 |
| `config.h`나 `CMakeCache.txt`에서 기능별 값 | 조용히 꺼지거나 켜진 기능 | 보드에서의 동작 |
| `make clean` 뒤 `make htop-acme` | 적지 않은 필수 라이브러리, 손으로 고친 소스 | 있으면 쓰고 없으면 마는 라이브러리 |
| `utils/test-pkg -c <설정> -p htop-acme` | C++, 스레드, 정적 링크 같은 toolchain 조건의 누락 | 기능이 빠진 채 성공한 빌드 |
| `make legal-info` | 라이선스 파일의 이름과 hash | 라이선스 판단이 맞는지 |
| 보드에서 기능을 하나씩 실행 | 실행할 때 필요한 모듈과 데이터 파일 | |

둘째 줄이 이 글의 `a` 키를 잡습니다. 셋째와 넷째는 잡지 못합니다. 기능이 꺼진 채 빌드가 성공하기 때문입니다.

`make htop-acme-dirclean`은 이 패키지의 빌드 디렉터리만 지웁니다. 다른 패키지가 staging에 남긴 라이브러리는 그대로라서, 적지 않은 의존성을 찾으려면 `make clean`이 필요합니다. 처음부터 다시 빌드하기가 부담스럽다면 [패키지별 디렉터리](/blog/embedded/buildroot/chapter14-build-caching#br2_per_package_directories--sysroot-격리)를 켭니다.

`test-pkg`는 여러 toolchain 설정에 내 옵션을 더해 하나씩 빌드해 보는 도구입니다. x86_64 Linux에서 Buildroot 디렉터리로 가서 실행합니다. 기본으로 쓰는 여섯 설정이 모두 x86_64 빌드 머신용이기 때문입니다. 외부 트리의 패키지라면 `BR2_EXTERNAL`을 환경 변수로 줍니다.

```bash
echo 'BR2_PACKAGE_HTOP_ACME=y' > htop-acme.config
BR2_EXTERNAL=/path/to/br2-acme utils/test-pkg -c htop-acme.config -p htop-acme
```

기본으로 여섯 가지 toolchain을 돌고 결과를 `OK`, `SKIPPED`, `FAILED`로 적습니다. `SKIPPED`는 `Config.in`의 조건이 맞지 않아 건너뛴 것입니다. 의도한 조건인지 `~/br-test-pkg/<toolchain>/missing.config`에서 확인합니다. **모두 `SKIPPED`여도 실패로 끝나지 않으므로** `OK`가 하나라도 있는지 봅니다.

라이선스는 `_LICENSE`에 `GPL-2.0+` 같은 짧은 이름으로 적습니다. 라이선스 이름을 통일하려고 만든 표준인 [SPDX의 목록](https://spdx.org/licenses/)을 따릅니다. 여러 개가 함께 적용되면 쉼표로, 둘 중 하나를 고를 수 있으면 `or`로, 부분마다 다르면 괄호로 적습니다.

```makefile
LIBFOO_LICENSE = GPL-2.0+ (programs), LGPL-2.1+ (libraries)
LIBBAR_LICENSE = AFL-2.1 or GPL-2.0+
```

`make legal-info`가 이 값으로 만드는 목록과, 자동으로 모이지 않는 자료는 [Ch 18](/blog/embedded/buildroot/chapter18-security-cve#make-legal-info--license-산출)에서 다룹니다.

## 오류 메시지로 찾기

| 보이는 것 | 먼저 볼 곳 |
|---|---|
| 로그 끝에 다운로드 404 | 위쪽에 `wrong sha256 hash`가 있는지 |
| `configure: error: can not find required library …` | `--enable-…`와 짝이 되는 `_DEPENDENCIES`. 자세한 이유는 빌드 디렉터리의 `config.log` |
| `No package '…' found` | 그 라이브러리가 `_DEPENDENCIES`에 있는지, 그 패키지가 `INSTALL_STAGING = YES`인지. autotools라면 `host-pkgconf`도 있는지 |
| `ERROR: unsafe header/library path used in cross-compilation` | 소스가 `/usr/include` 같은 빌드 머신의 경로를 직접 적은 곳. 옵션으로 끄거나 패치로 고친다 |
| `… _SETUP_TYPE must be set` | `pyproject.toml`의 `build-backend` |
| 오류는 없는데 기능이 없음 | `config.h`, `CMakeCache.txt`의 값과 `_CONF_OPTS` |

`CMAKE_FIND_ROOT_PATH_MODE_LIBRARY` 같은 값은 Buildroot가 넘기는 toolchain 파일에 이미 있습니다. CMake가 빌드 머신의 라이브러리를 잡는다고 `_CONF_OPTS`에 다시 적어도 달라지지 않습니다. `CMakeLists.txt`에 절대 경로가 적혀 있는지 봅니다.

## 정리

- 소스에 있는 파일로 인프라를 고르고, `configure --help`, `option()`, `build-backend`를 읽어 `.mk`를 채웁니다.
- 소스가 스스로 찾아 정하는 옵션은 켤지 끌지 직접 적습니다. 켤 때는 라이브러리도 `_DEPENDENCIES`에 적습니다.
- CMake 인프라는 `BUILD_TESTING`과 `BUILD_SHARED_LIBS`를 이미 넘깁니다. 이름이 다른 옵션만 찾아 적습니다.
- Python의 실행 의존성은 빌드가 확인해 주지 않습니다. `select … # runtime`으로 적고 보드에서 실행해 봅니다.
- 빌드 성공 다음에는 `config.h`에서 기능을, 빈 트리에서 의존성을, `test-pkg`에서 toolchain 조건을 확인합니다.

## 다음 장 예고

[Ch 10: 실전 — BeagleBone Black](/blog/embedded/buildroot/chapter10-real-board)에서는 직접 만든 패키지와 보드 설정을 모아 SD 카드 이미지를 만듭니다.

## 관련 항목

- [Ch 5: 패키지 시스템](/blog/embedded/buildroot/chapter05-package-system) — `Config.in`과 `.mk`의 역할, 고친 뒤 어디서부터 다시 빌드할지
- [Ch 6: 외부 트리](/blog/embedded/buildroot/chapter06-br2-external) — `br2-acme`를 만들고 Buildroot에 연결하는 방법
- [Ch 14: 빌드 캐싱](/blog/embedded/buildroot/chapter14-build-caching) — 적지 않은 의존성을 드러내는 패키지별 디렉터리
- [CMake Ch 6: 테스트와 CTest](/blog/tools/build/cmake/chapter06-testing) — `BUILD_TESTING`이 무엇을 켜고 끄는지
- [Buildroot Manual — Adding new packages](https://buildroot.org/downloads/manual/manual.html#adding-packages) — 각 인프라의 변수 전체
- [htop 3.4.1의 `configure.ac`](https://github.com/htop-dev/htop/blob/3.4.1/configure.ac) — `affinity`를 확인하는 부분
