---
title: "Buildroot → Yocto 마이그레이션 — 언제·어떻게 옮길까"
slug: "embedded/buildroot/chapter20-yocto-migration"
date: 2026-05-19T09:20:00
description: "공급사 보드 지원 코드와 빌드 기록으로 이전할 이유를 따져 봅니다. libcurl을 쓰는 앱 하나를 Buildroot 2026.02.3과 Yocto 5.0.22로 빌드해 QEMU에서 켜고, 같은 통과 조건에서도 달라진 TLS 지원과 패키지 제거 결과를 비교합니다."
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

아래 두 패키지 정의를 각각 `qemu_aarch64_virt`(Buildroot)와 `qemuarm64`(Yocto) 이미지에 넣어 빌드하고 QEMU에서 켰습니다. 두 빌드 모두 가상 CPU 4개와 메모리 6 GB를 준 Debian 13(arm64) 가상 머신에서 했습니다. 실제 보드에서는 돌리지 않았습니다.

예로 쓸 `myapp`은 설정 파일의 첫 줄과 링크된 libcurl 버전을 출력합니다. 네트워크에 접속할 필요는 없습니다. 실행 파일만 복사하면 설정이 빠진 것을 놓칠 수 있으므로 두 파일이 같은 이미지에 있어야 성공으로 봅니다.

| 확인 항목 | 통과 조건 |
|---|---|
| `/usr/bin/myapp` | 일반 사용자에게 실행 권한이 있음 |
| `/etc/myapp.conf` | 일반 사용자가 읽을 수 있고 첫 줄이 `mode=local`임 |
| 라이브러리 | 대상에서 `myapp`이 시작되어 libcurl 버전을 출력함 |
| 변경 반영 | 설정만 `mode=field`로 바꿔 다시 만든 이미지에서 새 값이 나옴 |

네 조건을 확인하는 명령은 두 이미지에서 같습니다. `root`로 로그인해 권한을 보고, 일반 사용자인 `nobody`로 앱을 실행합니다. `nobody`의 로그인 셸은 막혀 있으므로 `-s`로 셸을 지정합니다.

```bash
ls -l /usr/bin/myapp /etc/myapp.conf
su -s /bin/sh nobody -c /usr/bin/myapp
```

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

기준은 Buildroot 2026.02.3입니다. [6장](/blog/embedded/buildroot/chapter06-br2-external)에서 만든 방식으로 외부 트리 `br2-acme`의 이름을 `ACME`로 정하고, `package/myapp/`을 `Config.in`과 `external.mk`에 연결합니다. [Buildroot 2026.02.3](https://buildroot.org/downloads/buildroot-2026.02.3.tar.xz)은 `buildroot/`라는 이름으로 풀어 둡니다. 같은 폴더에서 외부 트리의 세 파일을 만듭니다. 6장의 트리를 이어서 쓴다면 `Config.in`에 `source` 줄만 더합니다.

```bash
mkdir -p br2-acme/package/myapp/src
echo 'name: ACME' > br2-acme/external.desc
echo 'source "$BR2_EXTERNAL_ACME_PATH/package/myapp/Config.in"' > br2-acme/Config.in
echo 'include $(sort $(wildcard $(BR2_EXTERNAL_ACME_PATH)/package/*/*.mk))' > br2-acme/external.mk
```

`package/myapp/src/`에는 위의 두 파일과 프로젝트의 MIT 라이선스 파일 `LICENSE`를 둡니다. `LICENSE`는 `make legal-info`가 모으는 파일이며, 이 실험에서는 그 명령을 실행하지 않았습니다.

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

두 트리를 나란히 두고 그 위의 폴더에서 빌드합니다. 외부 도구 모음을 고르면 컴파일러를 만드는 시간이 빠집니다.

```bash
make -C buildroot O=$PWD/out BR2_EXTERNAL=$PWD/br2-acme qemu_aarch64_virt_defconfig
printf 'BR2_TOOLCHAIN_EXTERNAL=y\nBR2_PACKAGE_MYAPP=y\n' >> out/.config
make -C out olddefconfig
make -C out
out/images/start-qemu.sh
```

`qemu_aarch64_virt_defconfig`는 QEMU도 함께 빌드합니다. 이미 설치한 QEMU를 쓰려면 `out/.config`에 `# BR2_PACKAGE_HOST_QEMU is not set`을 더 적고 `start-qemu.sh --use-system-qemu`로 켭니다. 이 실험도 그렇게 했습니다. `root`는 암호 없이 로그인됩니다. 시험용 설정이므로 제품에서는 `BR2_TARGET_GENERIC_ROOT_PASSWD`로 암호를 정하거나 `root` 로그인을 끕니다. 로그인한 뒤 앞의 두 명령을 실행한 결과입니다. 끝낼 때는 `Ctrl-A`를 누른 뒤 `x`를 누릅니다.

```text
-rw-r--r--    1 root     root            11 Dec 31 01:35 /etc/myapp.conf
-rwxr-xr-x    1 root     root          5920 Dec 31 01:35 /usr/bin/myapp
mode=local
libcurl/8.20.0
```

세 조건을 통과했습니다. [Buildroot의 libcurl 설정](https://github.com/buildroot/buildroot/blob/2026.02.3/package/libcurl/Config.in)에서 명령행 프로그램 `curl`은 `BR2_PACKAGE_LIBCURL_CURL`로 따로 고릅니다. 이 앱은 라이브러리만 사용하므로 이미지에 `curl` 명령은 없습니다. 두 예 모두 공유 라이브러리를 쓸 수 있는 도구 모음을 전제로 합니다.

네 번째 조건에서는 실수하기 쉽습니다. `br2-acme`의 `myapp.conf`를 `mode=field`로 고치고 `make`만 다시 실행하면 빌드는 성공하고 이미지도 새로 만들어집니다. 그런데 켜 보면 여전히 `mode=local`입니다. Buildroot는 이미 빌드한 패키지의 소스가 바뀌었는지 살피지 않습니다. 패키지를 지정해 다시 빌드해야 합니다.

```bash
make -C out myapp-rebuild all
```

`local` 방식의 패키지에서는 이 명령이 원본 폴더를 다시 복사하고 빌드와 설치를 되풀이합니다. 이번에는 `mode=field`가 나왔습니다. 작업 폴더까지 비우고 싶다면 `make myapp-dirclean all`도 같은 결과를 냅니다.

### Yocto에서 빌드 의존성과 설치 파일 나누기

여기서는 Yocto 5.0.22(Scarthgap)를 쓰고 [새 레시피 작성 방식](https://docs.yoctoproject.org/5.0/dev-manual/new-recipe.html)을 따릅니다. 처음이라면 [Yocto 빌드에 필요한 패키지](https://docs.yoctoproject.org/5.0/ref-manual/system-requirements.html)를 설치합니다. Debian 13은 5.0의 시험 목록에 없어서 경고가 나오고, 목록의 `liblz4-tool` 대신 `lz4`를 설치해야 했습니다. 목록에 없는 `python3-websockets`도 설치합니다. 뒤에서 공개된 빌드 결과를 찾을 때 쓰는 `wss://` 연결에 필요합니다. 없으면 `BB_HASHSERVE_UPSTREAM is not valid`라는 경고만 나오고 빌드는 계속되지만, 받아 쓸 수 있는 결과가 줄 수 있습니다. 이어서 소스를 받고 제품 레이어 `meta-acme`를 준비합니다. BitBake는 `root`로 실행하면 멈추므로 일반 사용자로 진행합니다.

```bash
git clone --depth 1 -b yocto-5.0.22 https://git.yoctoproject.org/poky
cd poky
source oe-init-build-env
bitbake-layers create-layer ../meta-acme
bitbake-layers add-layer ../meta-acme
```

`source` 줄은 빌드 폴더 `build/`를 만들고 그 안으로 이동합니다. 터미널을 새로 열 때마다 다시 실행합니다. 대상 보드는 `build/conf/local.conf`에서 고릅니다. 적지 않으면 PC용인 `qemux86-64` 이미지가 나옵니다. 끝에 다음을 더합니다.

```bitbake title="build/conf/local.conf"
MACHINE = "qemuarm64"
INHERIT += "rm_work"
BB_HASHSERVE_UPSTREAM = "wss://hashserv.yoctoproject.org/ws"
SSTATE_MIRRORS = "file://.* http://sstate.yoctoproject.org/all/PATH;downloadfilename=PATH"
```

`rm_work`는 끝난 레시피의 작업 폴더를 지워 디스크를 아낍니다. 이 실험에서 빌드 폴더는 가장 클 때 7 GB쯤이었습니다. QEMU를 빼고 빌드한 Buildroot의 `out/`은 3.9 GB였습니다. 마지막 두 줄은 Yocto 프로젝트가 공개한 빌드 결과를 내려받아 쓰게 합니다. `local.conf`에 주석으로 들어 있는 예와 같습니다.

아래의 레시피 경로는 모두 `poky/meta-acme/` 안의 위치입니다. `recipes-apps/myapp/files/`에 같은 소스와 설정을 놓고 그 옆에 `myapp_1.0.bb`를 만듭니다.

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
3. **설치 위치**도 다릅니다. `${D}`는 이 레시피가 파일을 설치하는 임시 디렉터리입니다. 이곳의 파일을 여러 패키지로 나눈 뒤, 이미지를 만들 때 고른 패키지만 설치합니다. 기본 `FILES:${PN}`에 `${bindir}/*`와 `${sysconfdir}`이 있어 이번 두 파일은 기본 패키지에 들어갑니다.

`DEPENDS`만 보고 실행 중에 필요한 패키지를 모두 손으로 다시 나열할 필요는 없습니다. OE는 [공유 라이브러리 의존성](https://docs.yoctoproject.org/5.0/overview-manual/concepts.html#automatically-added-runtime-dependencies)을 분석해 필요한 패키지를 찾습니다. 빌드한 뒤 `oe-pkgdata-util read-value RDEPENDS myapp`으로 보면 레시피에 적지 않은 `libcurl (>= 8.7.1)`과 `glibc`가 들어 있습니다. 반면 앱이 외부 명령 `curl`을 따로 실행한다면 그 관계는 링크 정보에 없습니다. 그런 앱은 `RDEPENDS:${PN} += "curl"`처럼 실행 시 의존성을 따로 기록해야 합니다.

### Yocto 이미지에 넣고 켜기

Buildroot의 `defconfig`에는 보드 정보와 패키지 선택이 함께 들어갑니다. Yocto에서는 보드, 배포판, 이미지가 따로입니다. 실험을 시작할 때는 이미 부팅되는 `MACHINE`을 고정하고 먼저 앱만 추가합니다. 여기서는 `qemuarm64`입니다. 커널 패치와 설정 조각까지 옮길 때는 [BSP 16장의 대응표](/blog/embedded/bsp/chapter16-rootfs#두-시스템의-짝-맞추기)에서 짝을 찾습니다.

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

레시피와 이미지를 모두 적었으면 [캐시를 확인하는 절](#캐시가-정말-쓰였는지-먼저-봅니다)의 한 줄을 먼저 고칩니다. 이 실험에서는 고치기 전에 공개된 결과를 하나도 받지 못했습니다. 그런 다음 `build/`에서 공개된 결과를 얼마나 쓸 수 있는지 봅니다. `-n`은 실제로 빌드하지 않습니다. 미러에 파일이 있는지는 실제로 물어봅니다. 결과를 하나씩 물어보므로 오래 걸립니다. 이 실험에서는 13분이 걸렸고, 그동안 화면에는 아무것도 나오지 않습니다.

```bash
bitbake -n acme-image | grep 'Sstate summary'
```

`0% match`가 나오면 컴파일러부터 모두 직접 만들게 되므로 멈추고 원인부터 찾습니다. 이 실험에서는 고친 뒤 93%였습니다. 이제 빌드하고 켭니다. `slirp`를 주면 `runqemu`가 네트워크를 준비할 때 관리자 권한을 요구하지 않습니다.

```bash
bitbake acme-image
runqemu qemuarm64 nographic slirp
```

`root`로 로그인합니다. `local.conf`의 기본값인 `debug-tweaks` 덕분에 암호가 없습니다. 시험용 설정이므로 제품 이미지에서는 뺍니다. 같은 두 명령의 결과입니다.

```text
-rw-r--r--    1 root     root            11 Mar  9  2018 /etc/myapp.conf
-rwxr-xr-x    1 root     root         67552 Mar  9  2018 /usr/bin/myapp
mode=local
libcurl/8.7.1 OpenSSL/3.5.9 zlib/1.3.1 libidn2/2.3.7
```

여기서도 세 조건을 통과했습니다. 날짜가 2018년인 것은 Yocto가 같은 입력에서 같은 이미지가 나오도록 파일 시각을 고정하기 때문입니다. `myapp.conf`를 `mode=field`로 고치고 `bitbake acme-image`를 다시 실행하면 새 값이 나옵니다. 어느 패키지를 다시 만들지 지정하지 않아도 됩니다. BitBake가 `file://`로 적은 파일의 내용까지 비교하기 때문입니다.

## 패키지를 만들었는데 장치에 없다면

`bitbake myapp`은 되는데 켠 이미지에 파일이 없다면, 어느 단계에서 빠졌는지 다음 순서로 찾습니다. [패키지 정보](https://docs.yoctoproject.org/5.0/dev-manual/debugging.html)를 읽는 `oe-pkgdata-util`은 `myapp`을 한 번 빌드한 뒤에 쓸 수 있습니다. 아래는 정상일 때의 출력입니다.

```text
$ bitbake-layers show-recipes myapp
myapp:
  meta-acme            1.0
$ bitbake -e acme-image | grep '^IMAGE_INSTALL='
IMAGE_INSTALL="packagegroup-core-boot  myapp"
$ oe-pkgdata-util list-pkg-files myapp
myapp:
	/etc/myapp.conf
	/usr/bin/myapp
$ oe-pkgdata-util find-path /etc/myapp.conf
myapp: /etc/myapp.conf
```

- 레시피가 안 보이면 `bblayers.conf`에 제품 레이어가 들어갔는지, 레이어가 `.bb` 파일을 찾았는지 확인합니다.
- 이미지의 설치 목록에 `myapp`이 없으면 선택한 이미지 이름과 `IMAGE_INSTALL`을 봅니다.
- 패키지에 설정 파일이 없으면 `do_install`이 쓴 경로와 `FILES` 분할 규칙을 확인합니다.
- 패키지에 두 파일이 다 있어도 마지막 확인이 남습니다. 이미지에 설치된 패키지 목록은 `tmp/deploy/images/qemuarm64/acme-image-qemuarm64.rootfs.manifest`에 있습니다. 여기에도 있다면 켠 이미지가 방금 만든 것인지 봅니다.

## 네 조건을 통과했는데도 다른 것

두 이미지에서 확인한 결과를 나란히 놓습니다.

| 확인 항목 | Buildroot 2026.02.3 | Yocto 5.0.22 |
|---|---|---|
| `/usr/bin/myapp` | `0755 root:root` | `0755 root:root` |
| `/etc/myapp.conf` | `0644 root:root`, `mode=local` | `0644 root:root`, `mode=local` |
| `nobody`로 실행 | `libcurl/8.20.0` | `libcurl/8.7.1 OpenSSL/3.5.9 …` |
| 설정을 고친 뒤 | `make`만 하면 옛 값. `make myapp-rebuild all`이면 새 값 | `bitbake acme-image`로 새 값 |

네 줄 모두 통과로 적을 수 있습니다. 하지만 셋째 줄은 그냥 넘기면 안 됩니다.

### libcurl의 기능이 다릅니다

Buildroot의 출력에는 `OpenSSL`이 없습니다. libcurl과 함께 설치되는 `curl-config`로 지원하는 프로토콜을 물으면 차이가 더 분명합니다. 이 파일은 이미지가 아니라 빌드 폴더에 있습니다.

```bash
out/staging/usr/bin/curl-config --protocols
sh $(find tmp/sysroots-components/cortexa57/curl -name curl-config) --protocols
```

첫 줄은 Buildroot의 상위 폴더, 둘째 줄은 Yocto의 `build/`에서 실행합니다.

| 프로토콜 | Buildroot 기본값 | Yocto 기본값 |
|---|---|---|
| HTTP, FTP | 있음 | 있음 |
| HTTPS, FTPS | **없음** | 있음 |
| SMTP, IMAP, POP3, MQTT, RTSP, TFTP, TELNET | 있음 | **없음** |

Buildroot의 libcurl은 `https://` 주소에 접속하지 못합니다. `select BR2_PACKAGE_LIBCURL`은 라이브러리만 고르고, HTTPS에 필요한 암호화 통신(TLS)은 [이미지에 TLS 라이브러리가 있을 때만](https://github.com/buildroot/buildroot/blob/2026.02.3/package/libcurl/Config.in) 켤 수 있기 때문입니다. 반대로 libcurl로 메일을 보내던 제품이라면 [5.0의 `curl` 레시피](https://github.com/openembedded/openembedded-core/blob/fc431686/meta/recipes-support/curl/curl_8.7.1.bb)로 옮긴 뒤 메일 전송 프로토콜인 SMTP를 쓸 수 없습니다. 제품 레이어에 `recipes-support/curl/curl_%.bbappend`를 만들고, 레시피의 기능 목록인 `PACKAGECONFIG`에 `PACKAGECONFIG:append = " smtp"`로 더합니다. 옵션 이름은 레시피에서 확인했고, 이 실험에서 빌드해 보지는 않았습니다. 두 경우 모두 `myapp`은 실행되고 버전도 출력합니다. 그래서 통과 조건에는 "버전을 출력함" 대신 제품이 쓰는 기능을 적습니다.

Buildroot에서 HTTPS를 맞추려면 설정 세 줄을 더하고 libcurl을 다시 빌드합니다. 셋째 줄은 서버를 확인할 때 쓰는 인증 기관(CA) 인증서입니다. 이것이 없으면 TLS를 켜도 `https://` 접속이 인증서 오류로 끝납니다. Yocto에서는 `curl` 레시피가 `ca-certificates`를 함께 넣어 줍니다.

```bash
printf 'BR2_PACKAGE_OPENSSL=y\nBR2_PACKAGE_LIBCURL_OPENSSL=y\nBR2_PACKAGE_CA_CERTIFICATES=y\n' >> out/.config
make -C out olddefconfig
make -C out libcurl-dirclean all
```

이제 앱이 `libcurl/8.20.0 OpenSSL/3.6.2 zlib/1.3.2`를 출력합니다. 마지막 줄을 `make`로만 실행했을 때는 OpenSSL은 빌드됐지만 libcurl은 예전 그대로였습니다. 첫 줄에서 `BR2_PACKAGE_OPENSSL`만 더해도 바뀌지 않습니다. 이미 만들어진 `.config`에 "TLS 없음"을 고른 기록이 남아 있기 때문입니다. `out/.config`에만 적은 줄은 defconfig를 다시 적용하면 사라집니다. 제품에서는 이 세 줄을 외부 트리의 defconfig에도 적습니다.

버전에 `OpenSSL`이 나온 것은 TLS가 들어갔다는 뜻일 뿐입니다. 이 실험은 앞의 두 줄만 넣고 버전을 확인한 것이고, 인증서까지 넣어 실제 서버에 `https://`로 접속해 보지는 않았습니다. 제품에서는 그 접속을 통과 조건에 넣습니다.

### 앱을 뺐을 때 남는 것이 다릅니다

시험이 끝나 `myapp`을 빼는 경우도 비교했습니다. Buildroot에서는 `BR2_PACKAGE_MYAPP`을 끄고 `make`를 실행했습니다. 빌드는 성공했지만 두 파일이 이미지에 그대로 남았습니다. Yocto에서는 `IMAGE_INSTALL:append` 줄을 지우고 `bitbake acme-image`를 실행했습니다. `myapp`이 사라졌고, `myapp` 때문에 들어왔던 libcurl과 TLS 라이브러리 `libssl`, CA 인증서 등도 함께 빠져 패키지가 38개에서 30개로 줄었습니다. OpenSSL의 암호 라이브러리 `libcrypto`는 커널 모듈 도구 `kmod`도 쓰므로 남습니다.

![이미지가 만들어지는 두 길. Buildroot는 모든 패키지가 output/target에 파일을 바로 복사하고 이 폴더를 통째로 묶는다. Yocto는 레시피마다 RPM 패키지를 만들고, 빈 rootfs에 IMAGE_INSTALL이 고른 패키지만 설치한다.](/images/blog/buildroot/diagrams/chapter20-two-image-paths.svg)

Buildroot의 `target/`에는 지금까지 설치한 파일이 쌓이고, Yocto는 빈 폴더에서 시작해 고른 패키지를 다시 설치합니다. Buildroot에서 패키지를 뺄 때는 `make clean`부터 다시 빌드해야 합니다. 출하 이미지를 매번 빈 `output/`에서 만드는 CI라면 이 차이는 드러나지 않습니다.

### 제품의 두 이미지를 비교할 때

실제 이전에서는 앱 하나가 아니라 이미지 전체를 견줍니다. Buildroot에서 패키지가 설치한 파일은 `out/build/packages-file-list.txt`에, Yocto의 패키지와 버전은 `.manifest`에 있습니다. Buildroot에서 파일마다 차지하는 크기까지 보려면 `make graph-size`를 씁니다([4장](/blog/embedded/buildroot/chapter04-first-build)). 두 목록에서 한쪽에만 있는 것을 찾은 뒤, 파일의 권한과 소유자, 실제 설정 내용까지 봅니다. 배포판이 부여한 사용자 번호가 다르다면 어느 사용자와 그룹이 접근할 수 있는지도 대조합니다.

이 방법을 서비스 계정이 있는 제품에 적용한 기록은 [BSP 16장의 이미지 확인](/blog/embedded/bsp/chapter16-rootfs#같은-스크립트로-이미지-확인하기)에 있습니다. 거기서는 같은 스크립트로 두 이미지를 검사했고, 설정 파일은 `0640 root:mybsp`였습니다. 이 장의 설정은 일반 사용자도 읽어야 하므로 `0644`가 맞습니다. 다른 제품의 검사 목록을 그대로 쓰기보다 누가 파일을 읽어야 하는지부터 정합니다.

## 빌드 시간을 비교할 때 같은 조건이란

Buildroot의 시간은 [14장의 캐시 실험](/blog/embedded/buildroot/chapter14-build-caching)에 있습니다. 그 실험은 가상 CPU 10개와 메모리 12 GB에서 했으므로 이 장에서 잰 시간과 직접 견주지 않습니다. 거기서 변경 없이 다시 만들 때 걸린 16.62초는 기존 빌드 폴더가 있어서 나온 값입니다. 매번 빈 폴더에서 시작하는 CI라면 새 빌드의 500.78초와 비교하고, 이전 작업의 ccache를 이어받는다면 423.88초와 비교해야 합니다. 어느 쪽이든 이 숫자만으로 Yocto로 옮겼을 때 줄어들 시간을 추정할 수는 없습니다.

Yocto에서는 내려받은 소스를 보관하는 `DL_DIR`과 작업 결과를 보관하는 `SSTATE_DIR`을 구분합니다. [공유 상태 캐시(sstate)](https://docs.yoctoproject.org/5.0/overview-manual/concepts.html)는 작업의 입력이 일치하는 결과를 찾으면 그 결과를 복원하고 컴파일을 건너뜁니다. `myapp.conf`를 `mode=field`로 바꿨다가 `mode=local`로 되돌리자, `myapp`을 다시 컴파일하지 않고 처음 결과를 꺼내 이미지를 만들었습니다.

### 캐시가 정말 쓰였는지 먼저 봅니다

시간을 재기 전에 로그의 `Sstate summary` 줄을 봅니다. 앞의 `local.conf`로 처음 실행했을 때는 이렇게 나왔습니다.

```text
Sstate summary: Wanted 2012 Local 0 Mirrors 0 Missed 2012 Current 0 (0% match, 0% complete)
```

작업 2,012개의 결과를 찾았는데 공개 미러에서 하나도 얻지 못했다는 뜻입니다. 미러에 관한 오류나 경고는 없었습니다. 그런데 `curl`로 물어보면 같은 파일이 미러에 있었습니다. 원인은 BitBake가 보내는 `User-Agent`였습니다. 5.0.22의 BitBake는 파일이 있는지 물을 때 자신을 Firefox라고 소개하고, 실험한 날의 서버는 그 요청을 403으로 거절했습니다. BitBake는 거절도 "없음"으로 셉니다. Yocto 5.2에 들어간 BitBake부터는 [자기 이름과 버전을 그대로 보내도록](https://git.openembedded.org/bitbake/commit/?id=234f9e810494394527f59fdf22eb86435d046d53) 바뀌었습니다. 5.0과 5.1에는 이 변경이 없습니다. `poky` 폴더에서 같은 한 줄을 고치고, `build/`에서 `bitbake -m`을 실행해 이미 떠 있는 BitBake 서버를 끝냅니다.

```bash
sed -i 's|"User-Agent", self.user_agent|"User-Agent", "bitbake/{}".format(bb.__version__)|' \
    bitbake/lib/bb/fetch2/wget.py
```

```text
Sstate summary: Wanted 2012 Local 0 Mirrors 1888 Missed 124 Current 0 (93% match, 0% complete)
```

이제 컴파일러, glibc, 커널을 받아 쓰고 레시피 20개만 컴파일했습니다. `-n`으로 확인을 마친 뒤 `bitbake acme-image`에만 31분이 걸렸는데, 같은 가상 머신에서 다른 작업을 함께 돌린 때라 성능 비교에는 쓰지 않습니다. 사내 캐시를 연결할 때도 같은 줄로 확인합니다. `Mirrors`가 0이면 캐시가 비었는지와 서버가 요청을 거절하는지를 나눠 봅니다.

### 무엇을 고정하고 잴까

우리 제품에서는 같은 호스트에서 같은 기능의 이미지와 같은 병렬 작업 수를 두고 다음 상황을 따로 잽니다. 매번 손으로 캐시를 지우기보다는 비어 있는 별도 경로를 지정하는 편이 비교하기 쉽습니다.

| 실제로 궁금한 비용 | 고정할 것 | 바꿀 것 |
|---|---|---|
| 첫 이미지 생성 | 소스는 양쪽 모두 미리 내려받음 | 새 빌드 폴더와 빈 결과 캐시 |
| 새 CI 작업의 재사용 | 빌드 폴더는 매번 새로 만듦 | 이전 작업의 ccache 또는 sstate 제공 여부 |
| 앱 수정 한 건 | 같은 보드, 같은 출발 이미지 | `myapp.conf`의 한 줄만 수정하고 이미지 다시 생성 |
| 새 보드 추가 | 공통 앱과 버전 | 보드별 설정과 필요한 패치 |

셋째 줄은 이 실험에서 재 봤습니다. `myapp.conf` 한 줄을 고쳐 새 이미지를 만드는 데 Buildroot의 `make myapp-rebuild all`은 36초, Yocto의 `bitbake acme-image`는 132초가 걸렸습니다. 다른 작업을 멈추고 한 번씩 잰 값이며, Yocto의 시간에는 공개 미러에 결과가 있는지 묻는 시간도 들어 있지만, 그것이 차이의 대부분은 아닙니다. 미러를 끄고 `myapp`의 이전 결과를 꺼내 쓴 실행도 115초가 걸렸습니다. Yocto는 이 시간에 ext4 이미지 말고도 `tar.bz2`와 소프트웨어 목록(SPDX)을 함께 만듭니다. 작은 이미지에서는 Buildroot가 빨랐지만, 다시 만들 패키지를 사람이 알고 있어야 했습니다. 여러 패키지가 함께 바뀌는 제품의 시간은 이 값으로 짐작할 수 없습니다. 어느 쪽이든 새 값이 나오지 않은 빌드는 짧게 끝났어도 비교에서 뺍니다.

## 이번 릴리스에서 어디까지 옮길까

처음 보드 두 종이 센서 설정만 달랐던 팀이라면 하나의 Buildroot 외부 트리와 보드별 설정을 유지합니다. 중복된 패키지 정의가 줄고 필요한 시간 안에 출하 이미지를 만들 수 있다면 두 빌드 시스템을 운영할 이유가 약합니다.

공급사 레이어를 매번 옮겨 적던 팀이라면 새 보드 한 대로 이전을 시작합니다. `myapp`이 같은 파일과 동작을 갖춘 뒤 공급사 레이어를 한 번 더 갱신해 봅니다. 그때도 손으로 다시 옮겨야 하는 패치가 몇 장인지, 어떤 검사가 빠진 설정을 잡아냈는지 기록합니다. 첫 빌드 성공만으로는 다음 릴리스에서 줄어들 일을 알 수 없습니다.

기존 제품의 보안 수정과 긴급 출하는 그동안 Buildroot로 계속합니다. 새 이미지가 부팅되고, 설정 변경이 반영되고, 이전 버전으로 복구할 수 있으며, 다음 공급사 갱신에서 반복 작업이 줄어드는 것까지 확인한 뒤 전환 범위를 넓힙니다.

## 정리

- 보드 수가 아니라 지난 릴리스에서 반복한 일을 보고 이전을 정합니다.
- 앱 하나를 두 시스템에 넣으면 의존성 이름, 설치 위치, 이미지에 넣는 방법의 차이가 드러납니다.
- 통과 조건에는 버전이 아니라 필요한 기능을 적습니다. 같은 `myapp`이 돌아도 한쪽 libcurl에는 TLS가 없었습니다.
- Buildroot는 소스를 고치거나 패키지를 뺄 때 무엇을 다시 만들지 사람이 정하고, Yocto는 입력을 비교해 정합니다.
- Yocto의 시간을 재기 전에 `Sstate summary`로 캐시가 쓰였는지 봅니다.

## 시리즈를 마치며

첫 빌드에서 만든 이미지, 외부 트리에 뺀 패치, 이미지에 들어갈 파일 목록, CI의 시간 기록은 빌드 시스템을 바꿔도 쓸 수 있습니다. 다음 보드에서 어떤 도구를 선택하든 먼저 이 네 가지를 남겨 두면 이전에 성공했다는 말을 실제 산출물로 확인할 수 있습니다. 커널과 부트로더를 보드에 맞추는 일은 [BSP Development 시리즈의 첫 글](/blog/embedded/bsp/chapter01-what-is-bsp)에서 이어집니다.

## 관련 항목

- [6장 외부 트리](/blog/embedded/buildroot/chapter06-br2-external)에서 보드 설정과 패키지를 한 곳에 모으는 방법을 확인합니다.
- [16장 OTA 업데이트](/blog/embedded/buildroot/chapter16-ota)에서는 새 버전이 옛 설정 파일을 바꾼 뒤에도 이전 버전으로 돌아갈 수 있는지 살펴봅니다.
- [BSP 16장 RootFS 통합](/blog/embedded/bsp/chapter16-rootfs)은 두 빌드 시스템에 같은 커널 조각과 에이전트를 넣고 버전을 올렸을 때 어디서 차이가 생기는지 보여 줍니다.
