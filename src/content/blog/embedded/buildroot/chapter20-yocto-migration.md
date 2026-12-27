---
title: "Buildroot → Yocto 마이그레이션 — 언제·어떻게 옮길까"
slug: "embedded/buildroot/chapter20-yocto-migration"
date: 2026-05-19T09:20:00
description: "공급사 보드 지원 코드와 빌드 기록으로 이전할 이유를 따져 보고, libcurl을 쓰는 앱 하나를 Buildroot에서 Yocto로 옮기며 의존성과 최종 이미지의 차이를 확인합니다."
series: "Buildroot Practical"
seriesOrder: 20
tags: [embedded, buildroot, yocto, openembedded, migration]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **지난 릴리스에서 반복한 일 하나를 고르고, 앱 하나를 옮겨 그 일이 줄어드는지 봅니다.** 기존 이미지와 같은 일을 할 수 있어야 비용도 비교할 수 있습니다.

## 보드가 늘면 바로 옮겨야 할까

같은 칩을 쓰는 보드 두 종에서 센서만 다릅니다. 두 보드의 설정 파일을 한 외부 트리에 두고 빌드 결과만 `O=`로 나누면 됩니다. [19장의 지속적 통합(CI) 구성](/blog/embedded/buildroot/chapter19-cicd)처럼 같은 작업을 보드별로 돌릴 수도 있습니다. 이 경우 보드가 하나 더 생겨도 같은 방식을 쓰면 됩니다.

이번에는 보드가 한 종류뿐인데 칩 공급사가 커널과 부트로더 변경을 Yocto 레이어로만 배포한다고 합시다. 새 버전이 나올 때마다 팀이 패치와 설정을 뽑아 Buildroot에 맞추고 있습니다. 이때는 보드가 늘지 않아도 이전을 검토할 이유가 있습니다.

[1장](/blog/embedded/buildroot/chapter01-problem)에서는 처음 빌드 시스템을 고르는 문제를 다뤘습니다. 마지막 장에서는 이미 Buildroot로 출하하는 제품을 가정합니다. 기존 제품의 긴급 수정은 계속 내보내면서 새 보드에 한해 Yocto를 시험해 보는 상황입니다.

## 지난 릴리스 기록에서 찾을 것

Yocto 프로젝트가 사용하는 OpenEmbedded(OE)에서 **레시피**는 소스를 받아 빌드하고 설치하는 절차를 담은 `.bb` 파일입니다. 레시피와 설정을 모은 디렉터리를 레이어라고 부릅니다. BitBake는 이 파일들을 읽고 필요한 작업의 순서를 정해 실행합니다.

| 지난번에 반복한 일 | Buildroot에서 먼저 해 볼 일 | Yocto에서 비교할 일 |
|---|---|---|
| 공급사 보드 지원 패키지(BSP)의 변경을 다시 적용 | 패치와 설정을 외부 트리에 모으기 | 공급사 레이어를 그대로 쓰고 제품 변경만 별도 레이어로 관리할 수 있는가 |
| 보드마다 같은 앱의 옵션을 따로 수정 | 공통 패키지 정의와 보드별 설정 분리 | 같은 레시피에 보드별 차이만 덧붙일 수 있는가 |
| 앱 개발자가 라이브러리를 바꿀 때마다 개발 도구 재배포 | [17장 `make sdk`](/blog/embedded/buildroot/chapter17-sdk)로 필요한 헤더와 라이브러리 제공 | 확장형 개발 도구(eSDK)에서 `devtool`로 수정하고 다시 만들 수 있는가 |
| 깨끗한 CI 환경에서 매번 같은 패키지를 다시 빌드 | 내려받은 소스와 컴파일 캐시 공유 | 공통 작업의 결과를 얼마나 다시 쓸 수 있는가 |

예를 들어 팀의 일이 공급사 커널에 패치를 한 장 추가하는 것이라면 Yocto에서는 `.bbappend`로 다른 레이어의 레시피에 변경을 덧붙일 수 있습니다. 공급사 레시피가 바뀔 때 패치가 여전히 적용되는지는 확인해야 합니다. [6장의 Buildroot 외부 트리](/blog/embedded/buildroot/chapter06-br2-external)에서는 같은 이름의 패키지를 두 번 정의하면 빌드가 멈춥니다. 패치만 추가할 때는 `BR2_GLOBAL_PATCH_DIR`을 먼저 검토합니다.

이전 비용을 셀 때는 우리 제품에서 켠 패키지 목록을 기준으로 삼습니다. [OpenEmbedded Layer Index](https://layers.openembedded.org/layerindex/branch/scarthgap/recipes/)에서 같은 릴리스용 레시피를 찾고 필요한 버전과 기능도 확인합니다. 직접 관리해야 할 레시피, 유지할 패치, 보드별 설정과 이미지 후처리 스크립트를 나눠 적으면 어느 부분이 남는지 보입니다. 제품을 지원할 기간도 함께 적습니다. 두 도구의 장기 지원 버전(LTS)과 지원 기간은 [BSP 16장의 비교](/blog/embedded/bsp/chapter16-rootfs#어느-쪽을-고를까)에 있습니다. 이 글의 예제에 쓰는 Buildroot 2026.02는 LTS가 아니며 지원도 끝났습니다. 시리즈의 측정값과 맞추려고 쓴 버전이므로 실제 제품은 지원 중인 버전에서 시작합니다.

## 앱 하나로 이전 범위를 정합니다

아래 두 패키지 정의는 각 버전의 문서와 소스에 맞춰 쓴 예이며, 이미지로 빌드해 보지는 않았습니다. 통과 조건은 직접 빌드한 뒤 확인할 목록입니다.

예로 쓸 `myapp`은 설정 파일의 첫 줄과 링크된 libcurl 버전을 출력합니다. 네트워크에 접속할 필요는 없습니다. 실행 파일만 복사하면 설정이 빠진 것을 놓칠 수 있으므로 두 파일이 같은 이미지에 있어야 성공으로 봅니다.

| 확인 항목 | 통과 조건 |
|---|---|
| `/usr/bin/myapp` | 일반 사용자에게 실행 권한이 있음 |
| `/etc/myapp.conf` | 일반 사용자가 읽을 수 있고 첫 줄이 `mode=local`임 |
| 라이브러리 | 대상에서 `myapp`이 시작되어 libcurl 버전을 출력함 |
| 변경 반영 | 설정만 `mode=field`로 바꿔 다시 만든 이미지에서 새 값이 나옴 |

두 빌드에 같은 `myapp.c`와 `myapp.conf`를 넣습니다. 소스와 설정을 각각 한 번만 관리하도록 실제 이전에서는 같은 소스 리비전을 고정합니다. 여기서는 파일 위치를 드러내려고 로컬 소스를 씁니다.

```c title="myapp.c"
// SPDX-License-Identifier: MIT
#include <curl/curl.h>
#include <stdio.h>
#include <string.h>

int main(void)
{
    char line[80];
    FILE *fp = fopen("/etc/myapp.conf", "r");
    if (!fp) {
        perror("myapp.conf");
        return 1;
    }
    if (!fgets(line, sizeof line, fp)) {
        fclose(fp);
        return 2;
    }
    fclose(fp);
    line[strcspn(line, "\r\n")] = '\0';
    printf("%s\n%s\n", line, curl_version());
    return 0;
}
```

설정은 한 줄로 둡니다. 이 예에서는 한 줄이 버퍼에 들어간다고 가정합니다.

```text title="myapp.conf"
mode=local
```

### Buildroot에서 패키지 선택과 설치 확인하기

기준은 Buildroot 2026.02.3입니다. [6장](/blog/embedded/buildroot/chapter06-br2-external)에서 만든 방식으로 외부 트리 이름을 `ACME`로 정하고, `package/myapp/`을 `Config.in`과 `external.mk`에 연결했다고 하겠습니다. 그 아래 `src/`에 위의 두 파일과 프로젝트의 MIT 라이선스 파일 `LICENSE`를 둡니다.

```text title="package/myapp/Config.in"
config BR2_PACKAGE_MYAPP
    bool "myapp"
    select BR2_PACKAGE_LIBCURL
```

`select`는 패키지 선택을 묶습니다. 빌드 순서까지 정하려면 `.mk`에도 의존성을 적어야 합니다. 다음 파일에서 명령 앞의 들여쓰기는 탭입니다.

```makefile title="package/myapp/myapp.mk"
MYAPP_VERSION = 1.0
MYAPP_SITE = $(BR2_EXTERNAL_ACME_PATH)/package/myapp/src
MYAPP_SITE_METHOD = local
MYAPP_LICENSE = MIT
MYAPP_LICENSE_FILES = LICENSE
MYAPP_DEPENDENCIES = libcurl

define MYAPP_BUILD_CMDS
	$(TARGET_CC) $(TARGET_CPPFLAGS) $(TARGET_CFLAGS) \
		$(@D)/myapp.c -o $(@D)/myapp $(TARGET_LDFLAGS) -lcurl
endef

define MYAPP_INSTALL_TARGET_CMDS
	$(INSTALL) -D -m 0755 $(@D)/myapp $(TARGET_DIR)/usr/bin/myapp
	$(INSTALL) -D -m 0644 $(@D)/myapp.conf $(TARGET_DIR)/etc/myapp.conf
endef

$(eval $(generic-package))
```

보드 설정에서는 `BR2_PACKAGE_MYAPP=y`를 켭니다. [Buildroot의 libcurl 설정](https://github.com/buildroot/buildroot/blob/2026.02.3/package/libcurl/Config.in)에서 명령행 프로그램 `curl`은 `BR2_PACKAGE_LIBCURL_CURL`로 따로 고릅니다. 이 앱은 라이브러리만 사용합니다. 두 예 모두 공유 라이브러리를 쓸 수 있는 도구 모음을 전제로 합니다.

### Yocto에서 빌드 의존성과 설치 파일 나누기

여기서는 Yocto 5.0(Scarthgap)의 [새 레시피 작성 방식](https://docs.yoctoproject.org/5.0/dev-manual/new-recipe.html)을 따릅니다. 처음이라면 [Yocto 빌드에 필요한 패키지](https://docs.yoctoproject.org/5.0/ref-manual/system-requirements.html)를 설치하고 다음 명령으로 소스와 제품 레이어 `meta-acme`를 준비합니다.

```bash
git clone -b scarthgap https://git.yoctoproject.org/poky
cd poky
source oe-init-build-env
bitbake-layers create-layer ../meta-acme
bitbake-layers add-layer ../meta-acme
```

아래의 레시피 경로는 모두 `meta-acme/` 안의 위치입니다. `recipes-apps/myapp/files/`에 같은 소스와 설정을 놓고 그 옆에 `myapp_1.0.bb`를 만듭니다.

```bitbake title="recipes-apps/myapp/myapp_1.0.bb"
SUMMARY = "Show the device mode and libcurl version"
LICENSE = "MIT"
LIC_FILES_CHKSUM = "file://${COMMON_LICENSE_DIR}/MIT;md5=0835ade698e0bcf8506ecda2f7b4f302"

SRC_URI = "file://myapp.c file://myapp.conf"
S = "${WORKDIR}"
DEPENDS = "curl"

do_compile() {
    ${CC} ${CPPFLAGS} ${CFLAGS} ${S}/myapp.c -o myapp ${LDFLAGS} -lcurl
}

do_install() {
    install -D -m 0755 ${B}/myapp ${D}${bindir}/myapp
    install -D -m 0644 ${S}/myapp.conf ${D}${sysconfdir}/myapp.conf
}
```

눈에 띄는 변화가 세 군데 있습니다.

1. **소스 위치**가 달라졌습니다. Scarthgap의 [기본 설정](https://github.com/openembedded/openembedded-core/blob/fc431686/meta/conf/bitbake.conf)은 `S = "${WORKDIR}/${BP}"`입니다. `myapp-1.0/` 디렉터리가 있는 압축 파일이라면 기본값이 맞습니다. 여기서는 `file://`로 파일 두 개만 가져오므로 작업 디렉터리를 직접 지정했습니다. 이 줄은 5.0까지만 통합니다. [5.1부터는 `S = "${WORKDIR}"`이 오류](https://docs.yoctoproject.org/migration-guides/migration-5.1.html)이므로 `S = "${UNPACKDIR}"`로 바꿉니다. 소스를 압축 파일로 내려받는다면 `SRC_URI[sha256sum]`에 검사값도 적습니다. 라이선스 확인은 이 예제와 같은 MIT 조건을 전제로 OE의 공통 파일을 씁니다. 실제 이전에서는 프로젝트의 라이선스 원문과 검사값을 함께 관리합니다.
2. **의존성 이름**이 바뀌었습니다. Buildroot의 `libcurl`에 대응하는 OE [레시피 이름은 `curl`](https://github.com/openembedded/openembedded-core/blob/fc431686/meta/recipes-support/curl/curl_8.7.1.bb)입니다. 이 레시피가 실행 파일과 공유 라이브러리를 따로 포장합니다. `DEPENDS`에는 빌드에 필요한 레시피 이름을 넣습니다.
3. **설치 위치**도 다릅니다. `${D}`는 이 레시피가 파일을 설치하는 임시 디렉터리입니다. 이곳의 파일을 여러 패키지로 나눈 뒤 선택한 패키지로 최종 이미지를 만듭니다. 기본 `FILES:${PN}`에 `${bindir}/*`와 `${sysconfdir}`이 있어 이번 두 파일은 기본 패키지에 들어갑니다.

`DEPENDS`만 보고 실행 중에 필요한 패키지를 모두 손으로 다시 나열할 필요는 없습니다. OE는 [공유 라이브러리 의존성](https://docs.yoctoproject.org/5.0/overview-manual/concepts.html#automatically-added-runtime-dependencies)을 분석해 필요한 패키지를 찾습니다. 반면 앱이 외부 명령 `curl`을 따로 실행한다면 그 관계는 링크 정보에 없습니다. 그런 앱은 `RDEPENDS:${PN} += "curl"`처럼 실행 시 의존성을 따로 기록해야 합니다.

## 패키지를 만들었는데 장치에 없다면

Buildroot의 `defconfig`에는 보드 정보와 패키지 선택이 함께 들어갑니다. Yocto에서는 보드, 배포판, 이미지가 따로입니다. 실험을 시작할 때는 이미 부팅되는 `MACHINE`을 고정하고 먼저 앱만 추가합니다. 커널 패치와 설정 조각까지 옮길 때는 [BSP 16장의 대응표](/blog/embedded/bsp/chapter16-rootfs#두-시스템의-짝-맞추기)에서 짝을 찾습니다.

| 기존 설정에서 가져올 것 | Yocto에서 둘 곳 |
|---|---|
| 보드별 CPU, 커널 장치 트리와 부트로더 설정 | `conf/machine/<보드>.conf`와 BSP 레이어 |
| 공통 초기화 시스템, 배포판 전체의 기능 정책 | 배포판 설정 `conf/distro/<배포판>.conf` |
| `BR2_PACKAGE_MYAPP=y`와 같은 앱 선택 | 이미지 레시피의 `IMAGE_INSTALL` |
| 보드별 기본 설정 파일 | 해당 패키지 레시피와 보드별 파일 |
| 부팅 파티션과 rootfs가 들어갈 디스크 배치 | Wic의 디스크 배치 파일 `.wks` |

`bitbake myapp`이 성공해도 이미지가 `myapp`을 선택한다는 뜻은 아닙니다. 제품 레이어의 `recipes-core/images/acme-image.bb`에 다음 두 줄을 넣습니다.

```bitbake title="recipes-core/images/acme-image.bb"
require recipes-core/images/core-image-minimal.bb
IMAGE_INSTALL:append = " myapp"
```

[기본 이미지](https://github.com/openembedded/openembedded-core/blob/fc431686/meta/recipes-core/images/core-image-minimal.bb)는 부팅에 필요한 패키지 묶음을 이미 지정합니다. [`IMAGE_INSTALL:append`](https://docs.yoctoproject.org/5.0/ref-manual/variables.html#term-IMAGE_INSTALL)는 이 목록 뒤에 새 패키지를 붙입니다. 구분하는 공백도 직접 써야 하므로 따옴표 안에서 `myapp` 앞을 한 칸 띄웁니다.

보드 한 종에만 넣을 패키지라면 `IMAGE_INSTALL:append:<보드> = " 패키지"`처럼 보드 이름을 덧붙입니다. 보드 설정에 적는 `MACHINE_EXTRA_RDEPENDS`는 [`core-image-minimal`처럼 `packagegroup-base`가 없는 이미지에는 적용되지 않습니다](https://docs.yoctoproject.org/5.0/ref-manual/variables.html#term-MACHINE_EXTRA_RDEPENDS).

먼저 Yocto 소스 디렉터리에서 `source oe-init-build-env`를 실행해 빌드 환경을 엽니다. 같은 터미널에서 다음 순서로 [패키지 정보](https://docs.yoctoproject.org/5.0/dev-manual/debugging.html)를 확인하면 설정이 빠진 위치를 찾을 수 있습니다.

```bash
bitbake-layers show-recipes myapp
bitbake -e acme-image | grep '^IMAGE_INSTALL='
bitbake acme-image
oe-pkgdata-util list-pkg-files myapp
oe-pkgdata-util find-path /etc/myapp.conf
```

- 레시피가 안 보이면 `bblayers.conf`에 제품 레이어가 들어갔는지, 레이어가 `.bb` 파일을 찾았는지 확인합니다.
- 이미지의 설치 목록에 `myapp`이 없으면 선택한 이미지 이름과 `IMAGE_INSTALL`을 봅니다.
- 패키지에 설정 파일이 없으면 `do_install`이 쓴 경로와 `FILES` 분할 규칙을 확인합니다.
- 패키지에 두 파일이 다 있어도 마지막 확인이 남습니다. 배포한 이미지에서 일반 사용자로 `/usr/bin/myapp`을 실행해 설정값과 라이브러리 버전을 읽습니다.

### 두 이미지에 같은 기준을 적용합니다

Buildroot에서는 `make graph-size`를 실행한 뒤 `output/graphs/file-size-stats.csv`에서 새로 들어간 파일과 크기를 살필 수 있습니다. 빌드할 때 `O=`를 썼다면 그 디렉터리의 `graphs/`를 봅니다. 양쪽의 최종 파일 시스템을 비교할 때는 경로, 권한과 소유자, 실제 설정 내용까지 봅니다. 배포판이 부여한 사용자 번호가 다르다면 어느 사용자와 그룹이 접근할 수 있는지도 대조합니다.

이 방법을 적용한 실제 기록은 [BSP 16장의 이미지 확인](/blog/embedded/bsp/chapter16-rootfs#같은-스크립트로-이미지-확인하기)에 있습니다. 그 실험은 Buildroot와 Yocto 6.0.5에서 같은 에이전트와 설정 파일을 확인했습니다. 에이전트는 `0755 root:root`, 설정 파일은 `0640 root:mybsp`였습니다. 부팅 후에는 사용자 번호가 달랐습니다.

그 실험은 그룹을 제한하는 서비스 계정의 사례입니다. 이 장의 `myapp` 설정은 일반 사용자도 읽어야 하므로 `0644`가 맞습니다. 다른 제품의 검사 목록을 그대로 쓰기보다 **누가 파일을 읽어야 하는지부터** 정해야 합니다.

## 빌드 시간을 비교할 때 같은 조건이란

[14장의 캐시 실험](/blog/embedded/buildroot/chapter14-build-caching)에서는 Debian 13 arm64 가상 머신(가상 CPU 10개, 메모리 12 GB)에서 외부 도구 모음과 같은 다운로드 캐시를 썼습니다. Buildroot 2026.02.3으로 각각 한 번씩 측정한 기록입니다.

| Buildroot 빌드 조건 | 경과 시간 |
|---|---:|
| 컴파일 캐시(ccache)를 끈 새 빌드 | 500.78초 |
| ccache에 이전 결과가 있는 상태에서 `make clean` 뒤 빌드 | 423.88초 |
| 캐시를 끈 기본 설정에서 기존 결과를 두고 변경 없이 재빌드 | 16.62초 |

첫 두 줄의 차이는 76.90초입니다. 마지막 줄까지 비교하면 기존 빌드 디렉터리를 남겨 두는 효과가 훨씬 커 보입니다. 하지만 매번 빈 디렉터리에서 시작하는 CI라면 마지막 줄을 기준으로 Yocto로 옮겼을 때 줄어들 시간을 추정할 수 없습니다.

Yocto에서는 내려받은 소스를 보관하는 `DL_DIR`과 작업 결과를 보관하는 `SSTATE_DIR`을 구분합니다. [공유 상태 캐시(sstate)](https://docs.yoctoproject.org/5.0/overview-manual/concepts.html)는 재사용을 지원하는 작업의 입력과 일치하는 결과를 찾으면 그 결과를 복원합니다. 컴파일 단계에 들어가기 전에 끝나는 작업도 있습니다.

우리 제품에서는 같은 호스트에서 같은 기능의 이미지와 같은 병렬 작업 수를 두고 다음 상황을 따로 잽니다. 매번 손으로 캐시를 지우기보다는 비어 있는 별도 경로를 지정하는 편이 비교하기 쉽습니다.

| 실제로 궁금한 비용 | 고정할 것 | 바꿀 것 |
|---|---|---|
| 첫 이미지 생성 | 소스는 양쪽 모두 미리 내려받음 | 새 빌드 디렉터리와 빈 결과 캐시 |
| 새 CI 작업의 재사용 | 빌드 디렉터리는 매번 새로 만듦 | 이전 작업의 ccache 또는 sstate 제공 여부 |
| 앱 수정 한 건 | 같은 보드, 같은 출발 이미지 | `myapp.conf`의 한 줄만 수정하고 이미지 다시 생성 |
| 새 보드 추가 | 공통 앱과 버전 | 보드별 설정과 필요한 패치 |

설정 변경 시험에서는 Buildroot가 로컬 패키지의 소스 파일 변경을 자동으로 알아낸다고 가정하지 않습니다. 예제처럼 `local` 방식을 썼다면 `make myapp-dirclean`으로 해당 패키지의 작업 디렉터리를 비운 뒤 `make`로 이미지를 다시 만듭니다. Yocto에서는 `file://myapp.conf` 원본을 바꾸고 `bitbake acme-image`를 다시 수행합니다. 어느 쪽이든 `mode=field`가 나오지 않은 빌드는 짧게 끝났어도 비교에서 뺍니다.

## 이번 릴리스에서 어디까지 옮길까

처음 보드 두 종이 센서 설정만 달랐던 팀이라면 하나의 Buildroot 외부 트리와 보드별 설정을 유지합니다. 중복된 패키지 정의가 줄고 필요한 시간 안에 출하 이미지를 만들 수 있다면 두 빌드 시스템을 운영할 이유가 약합니다.

공급사 레이어를 매번 옮겨 적던 팀이라면 새 보드 한 대로 이전을 시작합니다. `myapp`이 같은 파일과 동작을 갖춘 뒤 공급사 레이어를 한 번 더 갱신해 봅니다. 그때도 손으로 다시 옮겨야 하는 패치가 몇 장인지, 어떤 검사가 빠진 설정을 잡아냈는지 기록합니다. 첫 빌드 성공만으로는 다음 릴리스에서 줄어들 일을 알 수 없습니다.

기존 제품의 보안 수정과 긴급 출하는 그동안 Buildroot로 계속합니다. 새 이미지가 부팅되고, 설정 변경이 반영되고, 이전 버전으로 복구할 수 있으며, 다음 공급사 갱신에서 반복 작업이 줄어드는 것까지 확인한 뒤 전환 범위를 넓힙니다.

## 시리즈를 마치며

첫 빌드에서 만든 이미지, 외부 트리에 뺀 패치, 이미지에 들어갈 파일 목록, CI의 시간 기록은 빌드 시스템을 바꿔도 쓸 수 있습니다. 다음 보드에서 어떤 도구를 선택하든 먼저 이 네 가지를 남겨 두면 이전에 성공했다는 말을 실제 산출물로 확인할 수 있습니다. 커널과 부트로더를 보드에 맞추는 일은 [BSP Development 시리즈의 첫 글](/blog/embedded/bsp/chapter01-what-is-bsp)에서 이어집니다.

## 관련 항목

- [6장 외부 트리](/blog/embedded/buildroot/chapter06-br2-external)에서 보드 설정과 패키지를 한 곳에 모으는 방법을 확인합니다.
- [16장 OTA 업데이트](/blog/embedded/buildroot/chapter16-ota)에서는 새 버전이 옛 설정 파일을 바꾼 뒤에도 이전 버전으로 돌아갈 수 있는지 살펴봅니다.
- [BSP 16장 RootFS 통합](/blog/embedded/bsp/chapter16-rootfs)은 두 빌드 시스템에 같은 커널 조각과 에이전트를 넣고 버전을 올렸을 때 어디서 차이가 생기는지 보여 줍니다.
