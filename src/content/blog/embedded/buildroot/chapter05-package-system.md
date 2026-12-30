---
title: "Buildroot 패키지 시스템 분석 — .mk와 Config.in 동작 추적"
slug: "embedded/buildroot/chapter05-package-system"
date: 2026-05-19T09:05:00
description: "`make sensord`는 되는데 이미지에는 sensord가 없는 경우를 따라가며, Config.in이 고르는 것과 .mk가 만드는 것을 나누고 어긋난 곳을 명령으로 찾습니다."
series: "Buildroot Practical"
seriesOrder: 5
tags: [embedded, buildroot, package, mk, config-in]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **`Config.in`은 이미지에 넣을 패키지를 고르고, `.mk`는 그 패키지를 만드는 방법을 적습니다.** 둘을 잇는 것은 이름뿐입니다. 어긋나면 `make sensord`는 성공하는데 이미지에는 `sensord`가 없을 수 있습니다.

## 어떤 문제를 푸는가

센서 값을 읽는 프로그램 `sensord`를 Buildroot 패키지로 만들었다고 합시다. `make sensord`는 오류 없이 끝나고 보드에서도 잘 돕니다. 그런데 동료가 같은 트리를 받아 처음부터 빌드한 이미지에는 `/usr/bin/sensord`가 없습니다. 빌드 오류도 없습니다.

이 글은 이 패키지 하나를 따라가며 두 가지에 답합니다. **`Config.in`과 `.mk`는 각각 무엇을 정하는가**, 그리고 **결과가 기대와 다를 때 어느 쪽을 어떻게 확인하는가**입니다. autotools·cmake·python 패키지를 실제로 추가하는 절차는 [Ch 9](/blog/embedded/buildroot/chapter09-new-package)에서 다룹니다.

기준은 **Buildroot 2026.02.3**이고 설정은 `qemu_aarch64_virt_defconfig`입니다. 본문의 출력은 설정을 읽어 보여 주는 명령과 형식 검사 도구에서 얻었습니다. 빌드가 필요 없는 명령이라 macOS의 GNU make 4.4.1에서 실행했습니다. `sensord`를 끝까지 빌드하지는 않았습니다.

## 패키지 하나에 필요한 파일

내 패키지는 Buildroot 본체가 아니라 외부 트리(`BR2_EXTERNAL`)에 둡니다. 외부 트리를 만드는 법은 [Ch 6](/blog/embedded/buildroot/chapter06-br2-external)에 있고, 두 파일의 규칙은 본체의 `package/`에서도 같습니다.

```text
package/sensord/
├── Config.in
├── sensord.mk
└── src/
    ├── Makefile
    └── sensord.c
```

`Config.in`에는 menuconfig에 보일 선택지를 적습니다. `sensord`는 YAML 설정 파일을 읽으므로 `libyaml`도 함께 켭니다.

```text
config BR2_PACKAGE_SENSORD
	bool "sensord"
	select BR2_PACKAGE_LIBYAML
	help
	  Reads sensors listed in a YAML file.

	  https://example.com/sensord
```

이 파일은 한 단계 위의 `Config.in`이 읽어 줘야 메뉴에 나타납니다. 본체라면 `package/Config.in`의 알맞은 메뉴 안에 `source "package/sensord/Config.in"`을, 외부 트리라면 최상위 `Config.in`에 `source "$BR2_EXTERNAL_ACME_PATH/package/sensord/Config.in"`을 넣습니다.

`sensord.mk`에는 소스가 어디 있고 어떻게 빌드해 설치하는지 적습니다.

```makefile
################################################################################
#
# sensord
#
################################################################################

SENSORD_VERSION = 1.0
SENSORD_SITE = $(BR2_EXTERNAL_ACME_PATH)/package/sensord/src
SENSORD_SITE_METHOD = local
SENSORD_LICENSE = Proprietary
SENSORD_DEPENDENCIES = libyaml

define SENSORD_BUILD_CMDS
	$(MAKE) $(TARGET_CONFIGURE_OPTS) -C $(@D)
endef

define SENSORD_INSTALL_TARGET_CMDS
	$(INSTALL) -D -m 0755 $(@D)/sensord $(TARGET_DIR)/usr/bin/sensord
endef

$(eval $(generic-package))
```

마지막 줄은 `generic-package`라는 매크로를 펼쳐 이 파일의 변수로 make 규칙을 만듭니다. 이런 매크로를 Buildroot에서는 infra(infrastructure)라고 부릅니다. 본문에 나온 이름의 뜻은 다음과 같습니다.

| 이름 | 뜻 |
|---|---|
| `$(@D)` | 이 패키지의 빌드 디렉터리. 여기서는 `output/build/sensord-1.0` |
| `$(TARGET_CONFIGURE_OPTS)` | `CC`, `CXX`, `AR`, `CFLAGS`처럼 교차 컴파일에 필요한 변수 묶음(`package/Makefile.in` 290행) |
| `$(INSTALL)` | 빌드 머신의 `install` 명령 |
| `$(TARGET_DIR)` | `output/target/`. rootfs 이미지의 재료가 되는 디렉터리 |

`src/Makefile`은 이 변수들을 받아 씁니다. `gcc`라고 직접 적으면 빌드 머신용 프로그램이 나옵니다.

```makefile
sensord: sensord.c
	$(CC) $(CPPFLAGS) $(CFLAGS) $(LDFLAGS) -o $@ $< -lyaml
```

## 두 파일을 잇는 것은 이름입니다

`sensord.mk` 어디에도 `BR2_PACKAGE_SENSORD`가 없습니다. 그런데도 옵션을 켜면 이 패키지가 빌드됩니다. infra가 `.mk`가 들어 있는 디렉터리의 이름에서 나머지 이름을 만들기 때문입니다.

| 어디에 쓰나 | 만드는 규칙 | `sensord` | `foo-bar`라면 |
|---|---|---|---|
| 디렉터리, `.mk` 파일, make 타깃 | 패키지 이름 그대로 | `sensord` | `foo-bar` |
| `.mk` 변수의 앞부분 | 대문자로, `-`와 `.`은 `_`로 | `SENSORD_` | `FOO_BAR_` |
| `Config.in`의 옵션 | 앞에 `BR2_PACKAGE_`를 붙임 | `BR2_PACKAGE_SENSORD` | `BR2_PACKAGE_FOO_BAR` |

infra는 이렇게 만든 옵션이 `y`일 때만 패키지를 `PACKAGES`라는 목록에 넣습니다(`package/pkg-generic.mk` 1193행과 1225행). 인자 없이 치는 `make`가 만드는 것은 이 목록에 있는 패키지입니다.

![위쪽은 Config.in에서 .config를 거쳐 PACKAGES 목록으로, 아래쪽은 sensord.mk에서 단계 실행을 거쳐 output/target과 rootfs 이미지로 이어짐. make는 목록에 있을 때만 단계를 실행하고, make sensord는 목록을 보지 않고 바로 실행함](/images/blog/buildroot/diagrams/chapter05-two-files.svg)

### 옵션이 꺼져 있어도 `make sensord`는 됩니다

그림의 점선이 처음 문제의 원인입니다. 옵션을 켜지 않은 상태에서 두 가지를 물어봤습니다. `show-targets`는 이미지를 만들 때 빌드할 목록을, `sensord-show-build-order`는 `make sensord`가 빌드할 순서를 출력합니다.

```text
$ make -s show-targets | tr ' ' '\n' | grep -c sensord
0
$ make -s sensord-show-build-order | tail -3
toolchain
libyaml
sensord
```

이미지에는 들어가지 않을 패키지인데, 이름을 직접 부르면 `libyaml`까지 갖춰 빌드할 수 있습니다. 결과는 `output/target/`에 설치됩니다. 다음에 `make`를 치면 rootfs 이미지는 `output/target/`을 통째로 복사해 만드므로(`fs/common.mk` 170~173행), **내 컴퓨터의 이미지에는 `sensord`가 들어갑니다.** 빈 상태에서 빌드한 동료의 `output/target/`에는 없습니다. [Ch 14](/blog/embedded/buildroot/chapter14-build-caching)의 패키지별 디렉터리를 켰다면 결과가 `output/per-package/` 아래로 가므로 이 차이는 생기지 않습니다.

반대 방향도 같습니다. 매뉴얼은 패키지를 설정에서 빼도 이미 설치된 파일은 지우지 않으며, 없애려면 전체를 다시 빌드해야 한다고 적습니다("Understanding when a full rebuild is necessary"). 그래서 이미지에 넣을 패키지는 `make sensord`의 성공이 아니라 `.config`와 `show-targets`로 확인합니다. 옵션을 켠 뒤에는 이렇게 바뀝니다.

```text
$ grep -E 'SENSORD|PACKAGE_LIBYAML' .config
BR2_PACKAGE_LIBYAML=y
BR2_PACKAGE_SENSORD=y
$ make -s show-targets | tr ' ' '\n' | grep -E 'sensord|libyaml'
libyaml
sensord
```

내 컴퓨터에서 켠 옵션은 `.config`에만 있습니다. 동료와 CI가 같은 이미지를 얻으려면 `make savedefconfig`로 defconfig에 저장해 커밋합니다([Ch 3](/blog/embedded/buildroot/chapter03-kconfig)).

## 의존성은 두 파일에 모두 적습니다

`libyaml`은 두 번 나왔습니다. `Config.in`의 `select`와 `.mk`의 `SENSORD_DEPENDENCIES`입니다. 중복처럼 보이지만 하는 일이 다릅니다. `select`는 `libyaml`을 이미지에 넣도록 켜고, `_DEPENDENCIES`는 `sensord`보다 먼저 빌드하게 합니다. 하나씩 빼 보면 차이가 드러납니다.

| `select` | `_DEPENDENCIES` | 결과 |
|---|---|---|
| 있음 | 있음 | `libyaml`을 먼저 빌드하고 이미지에도 넣는다 |
| 없음 | 있음 | `libyaml`이 꺼져 있으면 `make`가 시작하자마자 멈춘다. `make sensord`는 검사하지 않는다 |
| 있음 | 없음 | 오류가 없다. `libyaml`이 먼저 빌드된다는 보장이 없다 |

`select`를 빼고 `make`를 실행하면 Buildroot가 바로 알려 줍니다.

```text
Makefile:593: *** libyaml is in the dependency chain of sensord that has added it to its _DEPENDENCIES variable without selecting it or depending on it from Config.in.  Stop.
```

이 검사는 타깃 없이 `make`만 쳤을 때 돕니다(`Makefile` 577행). `Makefile`의 주석은 꺼진 패키지도 이름을 불러 빌드할 수 있게 하려고 그렇게 했다고 설명합니다. 그래서 `make sensord`만 되풀이하면 이 실수를 늦게 발견하고, `make all`처럼 타깃을 적는 CI에서도 지나갑니다. 다른 패키지가 이미 `libyaml`을 켜 둔 설정에서는 `make`도 멈추지 않습니다. 그 패키지를 끄는 날 드러납니다.

더 까다로운 쪽은 `_DEPENDENCIES`를 빠뜨린 경우입니다.

```text
$ make -s sensord-show-depends
host-skeleton host-tar skeleton toolchain
$ make -s show-build-order | grep -nE 'libyaml|sensord'
35:libyaml
65:sensord
```

`sensord`가 `libyaml`에 의존한다는 정보는 사라졌는데 전체 순서에서는 `libyaml`이 앞에 있습니다. 본체의 `.mk`를 이름순으로 읽고 외부 트리를 나중에 읽어서 생긴 우연입니다. `sensord`만 따로 빌드하면 `libyaml`은 만들어지지 않고, 빈 트리에서는 `yaml.h`를 찾을 수 없습니다. 의존하는 라이브러리가 같은 외부 트리에 있고 이름이 `sensord`보다 뒤라면 순서도 뒤집힙니다. 이런 누락을 일부러 드러내는 방법이 [Ch 14의 패키지별 디렉터리](/blog/embedded/buildroot/chapter14-build-caching#br2_per_package_directories--sysroot-격리)입니다.

### `select`와 `depends on` 고르기

`depends on`은 조건이 맞아야 옵션이 메뉴에 보이게 합니다. 매뉴얼의 "Choosing depends on or select"는 다음처럼 나눕니다.

| 의존하는 것 | 쓰는 것 | 예 |
|---|---|---|
| 라이브러리 | `select` | `select BR2_PACKAGE_LIBYAML` |
| 아키텍처, MMU, toolchain 기능 | `depends on` | `depends on BR2_USE_MMU` |
| X.org처럼 사용자가 알고 골라야 하는 큰 것 | `depends on` | |

`select`에는 함정이 하나 있습니다. 켜려는 옵션의 `depends on`까지 확인해 주지 않습니다. 켜려는 라이브러리가 스레드를 요구한다면 내 `Config.in`에도 같은 `depends on` 줄을 옮겨 적습니다. 자주 만나는 조건은 다음과 같습니다.

| 조건 | 뜻 |
|---|---|
| `BR2_USE_MMU` | MMU가 있는 프로세서. `fork()`를 쓰는 프로그램에 필요 |
| `BR2_TOOLCHAIN_HAS_THREADS` | toolchain이 스레드를 지원 |
| `BR2_INSTALL_LIBSTDCPP` | C++ 지원 |
| `BR2_TOOLCHAIN_HEADERS_AT_LEAST_5_0` | 커널 헤더 5.0 이상 |
| `!BR2_STATIC_LIBS` | 동적 라이브러리를 쓸 수 있음 |

패키지 안의 선택 기능은 `if` … `endif` 안에 옵션으로 둡니다. 본체 `cjson`의 `Config.in`에서 도움말을 뺀 부분입니다.

```text
if BR2_PACKAGE_CJSON

config BR2_PACKAGE_CJSON_UTILS
	bool "cJSON utils"

endif
```

`cjson`을 켰을 때만 이 옵션이 메뉴에 보입니다. 켜진 옵션을 빌드 인자로 바꾸는 일은 `.mk`가 맡습니다. 짝이 되는 `cjson.mk`는 뒤에서 봅니다.

## 적지 않은 값은 infra가 채웁니다

`sensord.mk`에서는 빌드와 설치 명령을 직접 적었습니다. autotools처럼 방법이 정해진 빌드 시스템이라면 그마저 필요 없습니다. 본체의 `libyaml.mk`는 머리 주석을 빼면 이것이 전부입니다.

```makefile
LIBYAML_VERSION = 0.2.5
LIBYAML_SOURCE = yaml-$(LIBYAML_VERSION).tar.gz
LIBYAML_SITE = http://pyyaml.org/download/libyaml
LIBYAML_INSTALL_STAGING = YES
LIBYAML_LICENSE = MIT
LIBYAML_LICENSE_FILES = License
LIBYAML_CPE_ID_VENDOR = pyyaml

$(eval $(autotools-package))
$(eval $(host-autotools-package))
```

짧은 만큼 적히지 않은 값을 알아낼 방법이 필요합니다. `printvars`는 infra가 다 채운 뒤의 값을 보여 줍니다.

```text
$ make -s printvars VARS='LIBYAML_DEPENDENCIES LIBYAML_INSTALL_TARGET' QUOTED_VARS=YES
LIBYAML_DEPENDENCIES='skeleton toolchain host-skeleton'
LIBYAML_INSTALL_TARGET='YES'
```

의존성을 한 줄도 적지 않았는데 `toolchain`이 들어 있습니다. 컴파일러가 늘 먼저 준비되는 이유입니다. `INSTALL_TARGET`의 기본값은 `YES`이고 `INSTALL_STAGING`은 `NO`입니다. **라이브러리라면 `INSTALL_STAGING = YES`를 적어야** 헤더와 라이브러리가 staging에 들어가고, 다른 패키지가 그것으로 컴파일합니다. target과 staging의 차이는 [Ch 4](/blog/embedded/buildroot/chapter04-first-build)에서 봤습니다.

### 어느 infra를 쓸까

소스에 이미 있는 빌드 시스템을 따라 고릅니다. 자주 만나는 것만 골랐고, 표의 수는 2026.02.3의 `package/`, `boot/`, `linux/`, `toolchain/`, `fs/`에서 센 호출 수입니다.

| 소스에 있는 것 | infra | 호출 수 |
|---|---|---:|
| `configure` | `autotools-package` | 1,085 |
| Python 패키지 | `python-package` | 570 |
| 직접 만든 Makefile, 스크립트 | `generic-package` | 553 |
| `CMakeLists.txt` | `cmake-package` | 382 |
| `meson.build` | `meson-package` | 207 |
| 커널처럼 자체 Kconfig | `kconfig-package` | 9 |

빌드 중에 실행할 도구는 빌드 머신용으로 따로 만듭니다. 이런 패키지는 이름 앞에 `host-`가 붙고 `output/host/`에 설치됩니다. 쓰는 쪽은 `SENSORD_DEPENDENCIES = host-pkgconf libyaml`처럼 적습니다. 내 패키지를 빌드 머신용으로도 만들려면 `libyaml.mk`의 마지막 줄처럼 `host-autotools-package`를 한 번 더 부릅니다.

CMake 패키지 `cjson`은 의존성이 하나 더 붙는 예입니다. `cjson.mk`에는 `_DEPENDENCIES`가 없습니다.

```text
$ make -s printvars VARS='CJSON_DEPENDENCIES CJSON_SITE CJSON_SOURCE' QUOTED_VARS=YES
CJSON_DEPENDENCIES='host-pkgconf skeleton toolchain host-skeleton'
CJSON_SITE='https://github.com/DaveGamble/cjson/archive/v1.7.19'
CJSON_SOURCE='cjson-1.7.19.tar.gz'
```

`host-pkgconf`는 `cmake-package`가 붙였습니다. autotools나 generic 패키지는 `pkg-config`를 쓰더라도 붙여 주지 않으므로 직접 적습니다. `SITE`와 `SOURCE`는 `.mk`의 `$(call github,DaveGamble,cjson,v$(CJSON_VERSION))`에서 나왔습니다. `github`는 디렉터리 주소까지만 만들고, 파일 이름은 infra가 패키지 이름과 버전으로 채웁니다. GitLab용 `gitlab`도 있습니다(`package/pkg-download.mk` 54행과 57행).

앞에서 본 하위 옵션을 `cjson.mk`는 이렇게 빌드 인자로 바꿉니다.

```makefile
ifeq ($(BR2_PACKAGE_CJSON_UTILS),y)
CJSON_CONF_OPTS += -DENABLE_CJSON_UTILS=ON
else
CJSON_CONF_OPTS += -DENABLE_CJSON_UTILS=OFF
endif
```

꺼진 경우도 명시했습니다. 적지 않으면 소스의 기본값이나 찾아낸 라이브러리에 따라 결과가 달라질 수 있습니다. autotools라면 같은 자리에 `--enable-…`와 `--disable-…`를 적습니다.

### 오타는 다른 변수가 됩니다

infra는 정해진 이름의 변수만 읽습니다. `SENSORD_DEPENDENCIES`를 `SENSOR_DEPENDENCIES`로 잘못 적으면 make에게는 그냥 다른 변수입니다. 오류는 나지 않고, 앞에서 본 "`_DEPENDENCIES`가 없는" 상태가 됩니다. 꼭 필요한 변수라면 다릅니다. `SENSORD_SITE`를 잘못 적으면 곧바로 멈춥니다.

```text
sensord.mk:21: *** sensord has local site method, but `SENSORD_SITE` is not defined.  Stop.
```

조용한 오타는 `utils/check-package`가 찾습니다. 외부 트리의 파일이면 `-b`를 붙입니다. 출력에서 파일의 전체 경로는 줄였습니다.

```text
$ utils/check-package -b .../package/sensord/Config.in .../package/sensord/sensord.mk
sensord.mk:11: possible typo, variable not properly prefixed: SENSOR_DEPENDENCIES -> *SENSORD_XXXX* (https://nightly.buildroot.org/#_tips_and_tricks)
28 lines processed
1 warnings generated
```

이 도구는 변수 이름의 앞부분만 봅니다. `SENSORD_DEPENDENCY`처럼 뒤가 틀리면 지나칩니다. 그때는 `make sensord-show-depends`나 `printvars`로 infra가 읽은 값을 봅니다.

## 고친 것이 반영되지 않을 때

`.mk`를 고치고 `make`를 다시 쳤는데 아무 일도 없을 때가 있습니다. infra는 단계를 마칠 때마다 빌드 디렉터리에 stamp라는 빈 파일을 남기고, stamp가 있으면 그 단계를 건너뜁니다. `.mk`나 패치 파일이 바뀌었는지는 보지 않습니다. 그래서 어디서부터 다시 할지는 직접 골라야 합니다.

![패키지 빌드의 여섯 단계 source, extract, patch, configure, build, install과 단계마다 남는 stamp 파일. rebuild는 build부터, reconfigure는 configure부터, dirclean 뒤의 make는 처음부터 다시 실행함](/images/blog/buildroot/diagrams/chapter05-package-lifecycle.svg)

| 고친 것 | 할 일 |
|---|---|
| `_CONF_OPTS`, 패키지의 하위 옵션 | `make libyaml-reconfigure` |
| `_BUILD_CMDS`(컴파일 옵션 등) | `make sensord-dirclean` 뒤 `make sensord`. `-rebuild`는 소스가 그대로면 옛 실행 파일을 남길 수 있음 |
| `_INSTALL_TARGET_CMDS` | `make sensord-rebuild` |
| 패치 파일 | `make libyaml-dirclean` 뒤 `make libyaml` |
| `_VERSION` | `.hash`를 새 파일의 값으로 바꾸고 `make`([Ch 9의 `sha256sum` 예](/blog/embedded/buildroot/chapter09-new-package#htop-acmehash)). 빌드 디렉터리 이름이 바뀌어 처음부터 돈다 |
| `SITE_METHOD = local`인 `src/`의 소스 | `make sensord-rebuild` |

마지막 줄의 `sensord`는 그림과 조금 다릅니다. `local`이면 받기, 압축 풀기, 패치 대신 `src/`를 빌드 디렉터리로 복사하고(rsync), `-rebuild`가 이 복사도 다시 합니다. 매뉴얼에 따르면 `local` 패키지에는 패치도 적용되지 않습니다.

이 명령들은 패키지만 다시 설치합니다. 이미지까지 새로 만들려면 이어서 `make`를 칩니다. 빌드가 실패했을 때는 `make V=1 libyaml`로 실제 명령을 보고, `make libyaml-configure`처럼 단계 이름을 붙여 어디서 멈추는지 좁힙니다.

`output/build/` 안의 소스를 직접 고쳐 시험할 수는 있습니다. 다만 `dirclean`이나 `make clean` 한 번이면 사라지므로, 남길 수정은 패치로 만듭니다.

## 받은 소스를 확인하고 고치는 파일

`libyaml`처럼 인터넷에서 받는 패키지에는 파일이 더 붙습니다. `.hash`는 받은 파일이 그 파일이 맞는지 확인합니다. 본체의 `libyaml.hash`입니다.

```text
# Locally calculated
sha256  c642ae9b75fee120b2d96c712538bd2cf283228d2337df2cf2988e3c02678ef4  yaml-0.2.5.tar.gz
sha256  c40112449f254b9753045925248313e9270efa36d226b22d82d4cc6c43c57f29  License
```

한 줄에 hash 종류, 값, 파일 이름을 공백 두 칸으로 나눠 적습니다. 라이선스 파일의 hash는 버전을 올릴 때 라이선스가 바뀌었는지 찾는 용도이고 `make legal-info`에서 검사합니다. 어긋났을 때의 동작은 경우마다 다릅니다.

| 상태 | 동작 |
|---|---|
| hash가 다르다 | 받은 파일을 지우고 멈춘다 |
| `.hash`는 있는데 이 파일의 줄이 없다 | 받은 파일은 두고 멈춘다 |
| `.hash` 파일이 없다 | 검사 없이 계속한다 |
| 사용자가 버전이나 URL을 직접 정한 패키지다 | 기본은 검사하지 않는다. `BR2_DOWNLOAD_FORCE_CHECK_HASHES=y`면 줄이 없을 때 멈춘다 |

`qemu_aarch64_virt_defconfig`와 `beaglebone_defconfig`는 마지막 옵션을 켜 둡니다. 셋째 줄은 이 옵션을 켜도 막지 못합니다. [Ch 9의 hash 시험](/blog/embedded/buildroot/chapter09-new-package#htop-acmehash)에서 경고만 나오고 지나갔습니다. 그래서 새 패키지에는 `.hash`를 처음부터 둡니다.

소스를 고칠 때는 `0001-fix-cross-compile.patch`처럼 번호로 시작하는 패치를 패키지 디렉터리에 둡니다. 압축을 푼 직후 파일 이름순으로 적용하고, 이어서 `BR2_GLOBAL_PATCH_DIR`에 적은 디렉터리의 패치를 적용합니다. 패키지의 패치가 하나라도 맞지 않으면 빌드가 멈춥니다. 순서를 적는 `series` 파일은 매뉴얼이 곧 없앨 기능이라며 쓰지 말라고 하므로 번호로 순서를 정합니다.

## 이미지에 없을 때 좁히는 순서

처음 문제로 돌아가면, 앞에서 뒤로 한 칸씩 확인합니다. 처음 어긋난 칸이 고칠 곳입니다.

| 순서 | 확인 | 어긋났다면 |
|---:|---|---|
| 1 | `grep SENSORD .config`에 `=y`가 있는가 | 옵션이 꺼졌거나, `depends on`이 맞지 않거나, `source` 줄이 없다 |
| 2 | `make -s show-targets`에 `sensord`가 있는가 | 디렉터리 이름과 옵션 이름이 다르다. 외부 트리면 `external.mk`가 `.mk`를 읽는지도 본다 |
| 3 | `make -s sensord-show-depends`가 기대와 같은가 | 변수 이름의 오타나 빠진 의존성 |
| 4 | `output/build/sensord-1.0/`에 어떤 stamp가 있는가 | 없는 단계에서 멈췄다 |
| 5 | `output/target/usr/bin/sensord`가 있는가 | 설치 명령의 경로 |

다섯 칸이 모두 맞는데 이미지에만 없다면 `make`를 다시 해 이미지를 새로 만듭니다. 반대로 **1번이 어긋났는데 5번이 맞다면** 예전에 설치한 파일이 남은 것입니다. 빈 상태에서 다시 빌드하면 사라집니다. 배포할 이미지는 비운 뒤 한 번 더 만들어 이런 차이를 찾아냅니다.

```bash
make clean
make
```

`make clean all`로 합치면 타깃을 적은 것이 되어 앞의 `select` 검사가 돌지 않습니다. 타깃을 꼭 적어야 하는 스크립트라면 `make BR_FORCE_CHECK_DEPENDENCIES=YES all`로 검사를 켭니다.

## 더 알아둘 규칙

<details>
<summary>.mk에서 자주 쓰는 변수</summary>

`LIBFOO`는 패키지 이름을 대문자로 바꾼 자리입니다.

| 변수 | 뜻 |
|---|---|
| `LIBFOO_VERSION` | 버전 |
| `LIBFOO_SITE` | 소스가 있는 위치. 파일 이름은 뺀다 |
| `LIBFOO_SOURCE` | 파일 이름. 비우면 `<이름>-<버전>.tar.gz` |
| `LIBFOO_SITE_METHOD` | 받는 방법. 비우면 `SITE`의 주소에서 추정한다 |
| `LIBFOO_LICENSE` | SPDX 목록의 라이선스 이름. 비우면 `legal-info`에 `unknown`으로 나온다 |
| `LIBFOO_LICENSE_FILES` | 소스 안의 라이선스 파일 |
| `LIBFOO_CONF_OPTS`, `LIBFOO_CONF_ENV` | configure의 인자와 환경 변수 |
| `LIBFOO_MAKE_OPTS`, `LIBFOO_MAKE_ENV` | make의 인자와 환경 변수 |
| `LIBFOO_INSTALL_STAGING_OPTS`, `LIBFOO_INSTALL_TARGET_OPTS` | 설치 단계의 make 인자 |

`SITE_METHOD`에 쓸 수 있는 값은 `wget`, `scp`, `sftp`, `svn`, `cvs`, `git`, `hg`, `bzr`, `file`, `local`, `smb`입니다. `https://`로 시작하는 Git 저장소는 주소만으로 구분할 수 없으므로 `git`을 직접 적습니다.

</details>

<details>
<summary>부팅할 때 실행할 파일</summary>

데몬이라면 패키지 디렉터리에 시작 파일을 두고 `.mk`에서 설치합니다. BusyBox나 SysV init은 `S99sensord` 같은 스크립트를 `LIBFOO_INSTALL_INIT_SYSV`에서, systemd는 `sensord.service`를 `LIBFOO_INSTALL_INIT_SYSTEMD`에서 설치합니다. infra가 설정된 init에 맞는 쪽만 실행합니다.

</details>

<details>
<summary>python-package의 SETUP_TYPE</summary>

Python 패키지는 어떤 도구로 빌드할지 `_SETUP_TYPE`에 반드시 적습니다. 비우면 `"… _SETUP_TYPE must be set"` 오류로 멈춥니다. 값은 `setuptools`, `setuptools-rust`, `pep517`, `flit`, `flit-bootstrap`, `hatch`, `maturin`, `poetry` 중 하나이고, `flit-bootstrap`은 `host-` 패키지에만 씁니다(`package/pkg-python.mk` 308~319행). 그 도구의 `host-` 의존성은 infra가 붙입니다. 실제 예는 [Ch 9](/blog/embedded/buildroot/chapter09-new-package#사례-3-python-package--pyserial-같은-패키지)에 있습니다.

</details>

<details>
<summary>cmake-package가 교차 컴파일을 설정하는 방법</summary>

`cmake-package`는 `-DCMAKE_TOOLCHAIN_FILE`로 `output/host/share/buildroot/toolchainfile.cmake`를 넘깁니다(`package/pkg-cmake.mk` 109행). 컴파일러와 sysroot가 이 파일에 들어 있으므로 `_CONF_OPTS`에는 패키지 고유의 옵션만 적습니다. 빌드 머신의 CMake가 너무 오래됐으면 `host-cmake`도 의존성에 더해 직접 만듭니다.

</details>

## 정리

- 이미지에 들어갈지는 `Config.in`의 옵션이, 어떻게 만들지는 `.mk`가 정합니다. `make sensord`의 성공은 두 번째만 확인합니다.
- 라이브러리 의존성은 `select`와 `_DEPENDENCIES`에 모두 적습니다. 앞쪽은 넣을지를, 뒤쪽은 순서를 정합니다.
- 적은 값이 아니라 infra가 읽은 값을 봅니다. `show-targets`, `sensord-show-depends`, `printvars`가 그 값을 보여 줍니다.
- 고친 뒤 어디서부터 다시 할지는 직접 고릅니다. 헷갈리면 `dirclean`부터 합니다.

## 다음 장 예고

[Ch 6: 외부 트리 — BR2_EXTERNAL](/blog/embedded/buildroot/chapter06-br2-external)에서는 `sensord` 같은 회사 패키지와 보드 설정을 Buildroot 본체 밖에 두는 방법을 다룹니다.

## 관련 항목

- [Ch 3: Kconfig 설정 — menuconfig와 defconfig](/blog/embedded/buildroot/chapter03-kconfig)에서 `.config`와 defconfig의 관계를 봅니다.
- [Ch 9: 새 패키지 작성 — autotools, cmake, python](/blog/embedded/buildroot/chapter09-new-package)에서 소스를 읽어 `.mk`를 채우고, 빌드가 성공해도 빠지는 기능을 찾습니다.
- [BSP Development Ch 12: 드라이버 추가](/blog/embedded/bsp/chapter12-driver-add)는 프로그램이 아니라 커널 드라이버가 필요한지 판단할 때 봅니다.
- [Buildroot Manual — Adding new packages to Buildroot](https://buildroot.org/downloads/manual/manual.html#adding-packages)
- [Buildroot 2026.02.3의 `package/pkg-generic.mk`](https://gitlab.com/buildroot.org/buildroot/-/blob/2026.02.3/package/pkg-generic.mk)
