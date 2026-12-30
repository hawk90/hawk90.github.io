---
title: "Buildroot Toolchain 선택 — Internal vs External 비교"
slug: "embedded/buildroot/chapter11-toolchain"
date: 2026-05-19T09:11:00
description: "빌드가 느려 external toolchain으로 바꾸면 패키지가 말없이 빠지고 제품의 glibc도 바뀝니다. 바꾸기 전에 볼 것, 빠진 패키지를 찾는 명령, 세 가지 toolchain을 고르는 기준을 정리합니다."
series: "Buildroot Practical"
seriesOrder: 11
tags: [embedded, buildroot, toolchain, cross-compile, glibc]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **External toolchain으로 바꾸면 빌드 시간만 바뀌지 않습니다.** 켤 수 있는 패키지, 빌드할 수 있는 PC, 제품에 실리는 glibc가 함께 바뀝니다. 시간은 줄이면서 버전은 직접 정하고 싶다면, toolchain만 한 번 빌드해 두고 external로 쓰는 셋째 길이 있습니다.

`qemu_aarch64_virt_defconfig`에 GPIO 라이브러리 `libgpiod2`를 더해 쓰고 있습니다. `make clean`을 할 때마다 컴파일러부터 다시 빌드하는 것이 답답해서, 설정에 한 줄을 넣었습니다.

```text
BR2_TOOLCHAIN_EXTERNAL=y
```

설정은 오류 없이 만들어집니다. 그런데 완성될 이미지에는 `libgpiod2`가 없습니다. **무엇이 바뀌었고, 바꿔도 되는지는 어떻게 판단할까요?**

내용은 **Buildroot 2026.02.3** 기준입니다. 빌드 시간은 이 시리즈의 arm64 VM에서 남긴 `build-time.log`에서 가져왔습니다. [Ch 1](/blog/embedded/buildroot/chapter01-problem)의 QEMU 빌드가 internal, [Ch 10](/blog/embedded/buildroot/chapter10-real-board)의 BeagleBone 빌드와 [Ch 14](/blog/embedded/buildroot/chapter14-build-caching)의 QEMU 빌드가 external입니다.

## 줄어드는 시간은 얼마인가

Internal toolchain은 Buildroot가 컴파일러를 소스부터 빌드하는 방식이고, 기본값입니다. 컴파일러가 있어야 glibc를 만들고 glibc가 있어야 완전한 컴파일러를 만들 수 있어서, gcc를 두 번 빌드합니다. Ch 1 빌드의 기록을 순서대로 적으면 이렇습니다.

| 패키지 | 다운로드 | 나머지 단계 |
|---|---:|---:|
| host-binutils 2.44 | 1.8초 | 35.0초 |
| host-gcc-initial 14.3.0 | 3.0초 | 244.3초 |
| linux-headers 6.18.7 | 0.2초 | 15.9초 |
| glibc 2.42 (git) | 470.9초 | 125.1초 |
| host-gcc-final 14.3.0 | 2.6초 | 343.3초 |

나머지 단계를 더하면 약 760초입니다. gcc가 쓰는 gmp·mpfr·mpc까지 넣으면 Ch 1에 적은 792초가 됩니다. 다운로드는 `dl/`에 남으므로 한 번이면 되지만, 이 시간은 `make clean`을 할 때마다 다시 듭니다.

External toolchain은 이미 빌드된 컴파일러를 받아서 씁니다. Ch 10 빌드에서는 압축 해제 6.6초, staging 복사 0.8초, target 복사 0.3초로 약 8초였습니다. 다운로드는 1,057초나 걸렸지만 역시 처음 한 번입니다. 따라서 `make clean` 한 번에 13분쯤 아낍니다. 거꾸로, `make clean`을 거의 하지 않는다면 아낄 시간도 거의 없습니다.

## 시간 말고 무엇이 바뀌나

Toolchain은 컴파일러만이 아닙니다. sysroot라는 폴더에 커널과 glibc의 헤더, 라이브러리가 함께 들어 있습니다. Buildroot는 이것을 세 곳에 나눠 넣습니다.

![toolchain의 컴파일러는 host로 가 빌드할 PC를 정하고, sysroot는 staging으로 가 켤 수 있는 패키지와 커널 하한을 정하며, 실행용 라이브러리는 target으로 가 제품의 glibc가 된다](/images/blog/buildroot/diagrams/chapter11-three-places.svg)

세 줄을 위에서부터 봅니다.

### 빌드할 수 있는 PC

미리 빌드된 컴파일러는 특정 PC용 실행 파일입니다. Buildroot가 아는 두 배포본의 조건은 다릅니다.

- **Bootlin**: x86_64 PC에서만 고를 수 있습니다. 아키텍처와 C 라이브러리의 조합이 많고, 본체의 `beaglebone_defconfig`가 이것을 씁니다.
- **Arm GNU 14.2.rel1**: x86_64와 aarch64 PC에서 고를 수 있습니다. 32비트용(`toolchain-external-arm-arm`)은 NEON(Arm의 벡터 연산 장치)이 있고 부동소수점 값을 FPU 레지스터로 넘기는 EABIhf 설정이어야 합니다.

조건이 맞지 않으면 오류가 아니라 **다른 toolchain으로 바뀝니다.** Ch 10의 arm64 VM에서 Bootlin이 Arm GNU로 바뀐 것이 이 경우입니다. 배포본 이름만 적고 세부 버전을 비워 두는 것도 피합니다. aarch64 보드에 `BR2_TOOLCHAIN_EXTERNAL_BOOTLIN=y`만 적으면 stable이 아니라 bleeding-edge가 골라집니다. 세부 버전을 고르는 `BR2_TOOLCHAIN_EXTERNAL_BOOTLIN_AARCH64_GLIBC_STABLE=y`까지 둘 다 적습니다. 반대로 둘째 줄만 적으면 x86_64 PC에서도 Arm GNU가 골라집니다.

### 켤 수 있는 패키지

`libgpiod2`가 사라진 이유는 커널 헤더입니다. 이 패키지의 `Config.in`에는 다음 줄이 있습니다.

```text
depends on BR2_TOOLCHAIN_HEADERS_AT_LEAST_5_10
```

패키지는 toolchain에 든 커널 헤더로 컴파일합니다. 5.10에서 생긴 GPIO 인터페이스를 쓰는데 헤더가 그보다 오래되면 필요한 정의가 없습니다. 같은 defconfig에서 toolchain만 바꿔 설정을 만들어 보면 이렇습니다.

| Toolchain | 커널 헤더 | `libgpiod2` |
|---|---|---|
| Internal | 6.18 | 켜짐 |
| Arm AArch64 14.2.rel1 | 4.20 | 사라짐 |
| Bootlin aarch64 glibc stable | 5.4 | 사라짐 |

실제로 빌드하는 커널은 셋 다 6.18.7입니다. 커널이 새것이어도 **패키지가 보는 것은 toolchain의 헤더**입니다. Arm 쪽에서는 `docker-engine`, `liburing`, `ufs-utils`도 같은 이유로 메뉴에서 사라집니다. 대신 그 자리에 `libgpiod2 needs kernel headers >= 5.10` 같은 줄이 남아 이유를 알려 줍니다. `.config`에서 `grep 'needs.*headers'`로도 찾습니다.

Kconfig는 조건이 맞지 않는 줄을 말없이 버립니다. 그래서 toolchain을 바꾼 뒤에는 defconfig의 줄이 모두 남았는지 검사합니다. Buildroot에 든 스크립트가 이 일을 합니다.

```bash
make O=$HOME/out-ext defconfig BR2_DEFCONFIG=$HOME/gw_defconfig
python3 support/scripts/check-dotconfig.py $HOME/out-ext/.config $HOME/gw_defconfig
```

처음의 한 줄을 넣은 설정에서는 이렇게 나옵니다. 경로는 줄였습니다.

```text
WARN: defconfig .../gw_defconfig can't be used:
      Missing: BR2_PACKAGE_HOST_LINUX_HEADERS_CUSTOM_6_18=y
      Missing: BR2_PACKAGE_LIBGPIOD2=y
```

첫 줄은 internal toolchain에서만 쓰는 옵션이라 사라져도 됩니다. defconfig에서 지웁니다. 둘째 줄은 제품의 기능입니다. 이 검사는 **`savedefconfig`를 하기 전에** 돌립니다. 저장하면 사라진 줄이 defconfig에서도 지워져 비교할 것이 없어집니다. CI에 넣는 방법은 [Ch 19](/blog/embedded/buildroot/chapter19-cicd#설정이-조용히-빠지는-것을-막기)에 있습니다.

### 제품에 실리는 glibc

앞의 둘은 빌드하는 동안 드러납니다. 셋째는 드러나지 않습니다. target에 복사되는 `libc.so.6`은 toolchain에 든 파일이므로, 버전과 보안 수정이 toolchain 제공자의 것입니다.

| | Internal | Arm AArch64 14.2.rel1 |
|---|---|---|
| glibc | 2.42와 그 뒤의 안정판 수정(`2.42-67-g4ebd33d…`) | 2.40과 그 뒤의 안정판 수정 54개에서 멈춤 |
| `make show-info`에 나오는 이름 | `glibc` | `toolchain-external-arm-aarch64` |
| CPE | `cpe:2.3:a:gnu:glibc:2.42…` | 없음 |

CVE는 공개된 취약점에 붙는 번호이고, CPE는 취약점 데이터베이스에서 제품을 찾는 이름입니다. [Ch 18](/blog/embedded/buildroot/chapter18-security-cve)의 `pkg-stats`는 CPE의 제품 이름이나 패키지 이름으로 CVE를 찾습니다. External에서는 둘 다 `glibc`가 아니어서, **glibc에 취약점이 나와도 이 보고서에는 나오지 않습니다.** 보고서가 깨끗하다는 말이 glibc까지 확인했다는 뜻이 아니게 됩니다. 그러니 이미지에 든 버전을 직접 읽어 따로 추적합니다.

```bash
strings $HOME/out-ext/target/lib/libc.so.6 | grep 'GNU C Library'
```

이 명령이 알려 주는 것은 `2.40`까지입니다. 그 뒤의 수정이 어디까지 들었는지는 [제공자의 manifest](https://developer.arm.com/-/media/Files/downloads/gnu/14.2.rel1/manifest/arm-gnu-toolchain-aarch64-none-linux-gnu-abe-manifest.txt)에 적힌 glibc 커밋으로 봅니다. 예를 들어 [CVE-2025-0395](https://github.com/bminor/glibc/blob/master/advisories/GLIBC-SA-2025-0001)는 2.40의 66번째 수정에서 고쳐졌으므로, 54번째에서 멈춘 Arm 14.2.rel1에는 그 수정이 없습니다.

수정이 필요할 때도 다릅니다. Internal은 수정이 들어간 Buildroot 버전으로 올리거나 패치를 넣을 수 있습니다. 이 글의 2026.02.x는 LTS가 아니고 지원이 끝났으므로, 오래 유지할 제품이라면 LTS에서 시작합니다([Ch 4](/blog/embedded/buildroot/chapter04-first-build)). 배포본은 제공자의 새 버전을 기다려야 합니다.

## 셋째 길: 내 toolchain을 한 번만 빌드하기

Internal이 느린 것은 매번 다시 빌드하기 때문입니다. Toolchain만 따로 한 번 빌드해 묶어 두고, 제품 빌드에서는 external로 가져오면 됩니다. [매뉴얼](https://buildroot.org/downloads/manual/manual.html#build-toolchain-with-buildroot)의 "Build an external toolchain with Buildroot" 절이 이 방법입니다. 버전은 직접 정하고, 제품 빌드는 압축만 풉니다.

먼저 toolchain 전용 설정을 만듭니다. init, 셸, BusyBox, rootfs 이미지를 모두 꺼서 toolchain만 남깁니다. `$HOME/tc_defconfig`로 저장합니다.

```text
BR2_aarch64=y
BR2_KERNEL_HEADERS_6_12=y
BR2_TOOLCHAIN_BUILDROOT_CXX=y
BR2_INIT_NONE=y
BR2_SYSTEM_BIN_SH_NONE=y
# BR2_PACKAGE_BUSYBOX is not set
# BR2_TARGET_ROOTFS_TAR is not set
```

CPU 설정은 제품과 같게 맞춥니다. 커널 헤더는 다음 절의 기준으로 고릅니다. 아무것도 적지 않으면 이 버전에서는 가장 새로운 6.19가 되므로 반드시 적습니다. `BR2_SDK_PREFIX`는 묶음의 이름입니다.

```bash
make O=$HOME/out-tc defconfig BR2_DEFCONFIG=$HOME/tc_defconfig
make O=$HOME/out-tc sdk BR2_SDK_PREFIX=acme-aarch64-gcc14-linux6.12-r1
sudo install -d /srv/toolchains
sudo cp $HOME/out-tc/images/acme-aarch64-gcc14-linux6.12-r1.tar.gz /srv/toolchains/
```

제품 defconfig에는 받을 곳과 toolchain의 내용을 적습니다. 아래의 `file://`은 한 PC에서 시험할 때의 주소입니다. 동료나 CI도 이 defconfig를 쓴다면 사내 서버의 `https://` 주소로 바꿉니다.

```text
BR2_TOOLCHAIN_EXTERNAL=y
BR2_TOOLCHAIN_EXTERNAL_CUSTOM=y
BR2_TOOLCHAIN_EXTERNAL_DOWNLOAD=y
BR2_TOOLCHAIN_EXTERNAL_URL="file:///srv/toolchains/acme-aarch64-gcc14-linux6.12-r1.tar.gz"
BR2_TOOLCHAIN_EXTERNAL_CUSTOM_PREFIX="aarch64-buildroot-linux-gnu"
BR2_TOOLCHAIN_EXTERNAL_GCC_14=y
BR2_TOOLCHAIN_EXTERNAL_HEADERS_6_12=y
BR2_TOOLCHAIN_EXTERNAL_CUSTOM_GLIBC=y
# BR2_TOOLCHAIN_EXTERNAL_INET_RPC is not set
BR2_TOOLCHAIN_EXTERNAL_CXX=y
```

이 설정으로는 `libgpiod2`가 남습니다. 설정 해석까지만 확인했고, 이 묶음으로 이미지를 끝까지 빌드하지는 않았습니다. 처음 만들 때 걸리기 쉬운 곳이 셋 있습니다.

- **RPC 옵션은 꺼야 합니다.** glibc를 고르면 `BR2_TOOLCHAIN_EXTERNAL_INET_RPC`가 기본으로 켜지는데, Buildroot가 빌드한 glibc에는 RPC 헤더가 없습니다. 그대로 두면 `RPC support not available in C library`로 멈춥니다.
- **묶음은 만든 PC와 같은 종류의 PC에서만 돕니다.** arm64와 x86_64 서버를 함께 쓰면 각각 만듭니다([Ch 17](/blog/embedded/buildroot/chapter17-sdk#make-sdk--무엇이-생기는가)). 아키텍처가 같아도 PC의 배포판이 더 오래되면 `GLIBC_2.xx not found`가 날 수 있으므로, 쓸 PC 가운데 가장 오래된 배포판에서 만듭니다.
- **내용을 바꾸면 이름도 바꿉니다.** 같은 이름의 파일이 `dl/`에 있으면 다시 받지 않습니다. `r1`을 `r2`로 올립니다.

### Hash는 직접 적어야 검사합니다

Arm과 Bootlin 배포본은 Buildroot에 hash가 들어 있어 받은 파일을 검사합니다. 직접 지정한 toolchain에는 없습니다. 이때는 경고만 찍고 계속합니다.

```text
WARNING: no hash file for acme-aarch64-gcc14-linux6.12-r1.tar.gz
```

컴파일러가 바뀌면 이미지의 모든 실행 파일이 달라지므로 hash를 적어 둡니다. 패치와 같은 자리, 즉 `BR2_GLOBAL_PATCH_DIR`가 가리키는 폴더 아래에 둡니다. 외부 트리에서 그 값에 `$(BR2_EXTERNAL_ACME_PATH)/patches`가 들어 있다면 이렇게 만듭니다. QEMU defconfig에서 시작했다면 이미 있는 `board/qemu/patches`를 지우지 말고 뒤에 공백으로 이어 적습니다. 커널의 hash가 그 폴더에 있습니다.

```bash
cd br2-acme
mkdir -p patches/toolchain-external-custom
f=acme-aarch64-gcc14-linux6.12-r1.tar.gz
printf 'sha256  %s  %s\n' "$(sha256sum /srv/toolchains/$f | cut -d' ' -f1)" "$f" \
    > patches/toolchain-external-custom/toolchain-external-custom.hash
```

그 뒤로는 파일이 다르면 `has wrong sha256 hash`로, 이름이 hash 파일에 없으면 `No hash found`로 멈춥니다.

## 커널 헤더는 어느 버전으로 고르나

기준은 하나입니다. **제품이 부팅할 가장 오래된 커널보다 새것이면 안 됩니다.** 그 안에서는 새것일수록 켤 수 있는 패키지가 많습니다.

헤더가 새것이면 왜 문제가 되는지는 glibc에서 볼 수 있습니다. Buildroot는 glibc를 빌드할 때 헤더 버전을 "이보다 오래된 커널은 지원하지 않아도 된다"는 값(`--enable-kernel`)으로 넘깁니다. 그러면 glibc는 옛 커널용 우회 코드를 뺍니다. glibc 2.42의 [`fchmodat()`](https://github.com/bminor/glibc/blob/glibc-2.42/sysdeps/unix/sysv/linux/fchmodat.c)이 그런 함수입니다.

```c
#if __ASSUME_FCHMODAT2   /* 1 when the minimum kernel is 6.6 or newer */
  return INLINE_SYSCALL_CALL (fchmodat2, fd, file, mode, flag);
#else
  if (flag == 0)
    return INLINE_SYSCALL_CALL (fchmodat, fd, file, mode);
```

`fchmodat2`는 6.6에서 생긴 시스템 콜입니다. 헤더 6.12로 만든 rootfs를 6.1 커널로 부팅하면, 파일 권한을 바꾸는 이 평범한 함수가 `ENOSYS`(없는 시스템 콜)로 실패합니다. 빌드 때는 아무 표시가 없습니다.

Internal toolchain에서 커널도 함께 빌드하면 기본값이 "빌드하는 커널과 같은 헤더"입니다. 이 rootfs를 그 커널로만 부팅한다면 맞습니다. 하지만 OTA로 rootfs만 새것이 되고 커널은 옛것이 남거나, 벤더가 준 커널로 부팅한다면 어긋납니다. 이때는 기본값인 `BR2_KERNEL_HEADERS_AS_KERNEL` 대신 `BR2_KERNEL_HEADERS_6_1=y`처럼 가장 오래된 커널의 버전을 고릅니다. Internal에서 헤더를 새것으로 두어야 한다면 `BR2_PACKAGE_GLIBC_KERNEL_COMPAT=y`로 glibc의 우회 코드를 남길 수 있습니다. 다만 새 시스템 콜을 직접 부르는 다른 패키지까지 해결해 주지는 않습니다.

glibc가 요구하는 커널의 하한은 실행 파일에 적혀 있습니다. `file`로 봅니다.

| 만든 toolchain | `file`이 보여 준 하한 |
|---|---|
| Internal, 헤더 6.18 ([Ch 17](/blog/embedded/buildroot/chapter17-sdk)) | `for GNU/Linux 6.18.0` |
| Arm ARM 14.2.rel1 ([Ch 10](/blog/embedded/buildroot/chapter10-real-board)) | `for GNU/Linux 3.2.0` |

배포본은 여러 제품에 쓰도록 하한을 낮게 잡습니다. 오래된 커널에서 돌려야 한다면 이 점은 배포본의 장점입니다. 다만 이 값은 glibc의 하한입니다. Arm 배포본도 헤더는 4.20이므로, 그보다 오래된 커널에서는 다른 패키지가 문제없는지 따로 시험합니다.

## 다른 toolchain을 가져올 때

칩 벤더가 준 toolchain도 앞의 custom 설정으로 넣을 수 있습니다. 파일을 받는 대신 PC에 깔린 폴더를 쓰려면 `_DOWNLOAD`와 `_URL` 대신 `BR2_TOOLCHAIN_EXTERNAL_PREINSTALLED=y`와 `BR2_TOOLCHAIN_EXTERNAL_PATH`를 적습니다. 적을 값은 짐작하지 말고 컴파일러에게 묻습니다.

```bash
CC=/opt/vendor/cross-toolchain/bin/aarch64-none-linux-gnu-gcc
$CC -dumpversion
grep LINUX_VERSION_CODE "$($CC -print-sysroot)/usr/include/linux/version.h"
```

Arm AArch64 14.2.rel1에서는 둘째 값이 이랬습니다.

```text
#define LINUX_VERSION_CODE 267277
```

267277 = 4 × 65536 + 20 × 256 + 13이므로 4.20.13이고, 적을 옵션은 `BR2_TOOLCHAIN_EXTERNAL_HEADERS_4_20`입니다.

값을 틀리게 적으면 toolchain을 풀고 나서 바로 멈춥니다. 보드용 패키지를 컴파일하기 전이라 시간을 많이 잃지는 않습니다. 예를 들어 헤더를 5.15로 적으면 이렇습니다.

```text
Incorrect selection of kernel headers: expected 5.15.x, got 4.20.x
```

버전 말고도 C++, Fortran, OpenMP, RPC가 들어 있는지 검사합니다. toolchain에 있는데 적지 않아도 멈춥니다. `Fortran support is not selected but is available`이 나오면 `BR2_TOOLCHAIN_EXTERNAL_FORTRAN=y`를, OpenMP라면 `BR2_TOOLCHAIN_EXTERNAL_OPENMP=y`를 더합니다.

OpenEmbedded나 Yocto가 만든 SDK(앱 개발용으로 컴파일러와 라이브러리를 묶은 것)는 가져올 수 없습니다. Buildroot는 sysroot를 통째로 staging에 복사하는데, 그 안에 이미 빌드된 라이브러리가 잔뜩 들어 있으면 Buildroot가 만들 것과 겹치기 때문입니다. 매뉴얼도 지원하지 않는다고 적습니다. [Ch 17](/blog/embedded/buildroot/chapter17-sdk)처럼 제품 전체를 빌드한 뒤 만든 SDK도 같은 문제가 있으므로, 앞 절처럼 toolchain만 든 설정에서 따로 만듭니다.

## 바꾼 뒤 확인하기

Toolchain을 바꾸면 전체를 다시 빌드해야 합니다. 이미 빌드된 output에 덮어 빌드하지 말고 새 `O=` 폴더를 쓰거나 `make clean`을 합니다. 이미지가 나오면 실행 파일이 요구하는 glibc 버전을 봅니다. `readelf`는 `host/bin/`에 있는 것을 씁니다.

```bash
cd $HOME/out-ext
host/bin/aarch64-none-linux-gnu-readelf -V target/bin/busybox | grep -oE 'GLIBC_[0-9.]+' | sort -uV | tail -1
```

Ch 14 빌드의 BusyBox에서는 `GLIBC_2.38`이 나왔습니다. 이 파일은 glibc 2.38 이상이 있어야 돕니다. 이미지에는 2.40이 들어가므로 괜찮습니다. 이 파일만 2.36이 든 보드에 복사하면 실행할 때 `version 'GLIBC_2.38' not found`가 나옵니다.

이 오류는 앱만 따로 빌드해 옮길 때 자주 만납니다. 보드의 rootfs를 만든 toolchain이나 그 SDK로 앱을 다시 빌드하면 됩니다. 정적 링크로도 피할 수 있지만, 그러면 rootfs의 glibc를 고쳐도 그 앱에는 반영되지 않습니다.

| 증상 | 먼저 의심할 것 | 확인 |
|---|---|---|
| 패키지가 메뉴나 이미지에 없음 | 헤더나 C++ 같은 toolchain 조건 | `check-dotconfig.py`, 패키지의 `Config.in` |
| 고른 것과 다른 toolchain이 쓰임 | 빌드하는 PC의 아키텍처 | `.config`의 `BR2_TOOLCHAIN_EXTERNAL_` 줄 |
| `Cannot execute cross-compiler` | 폴더·이름 앞부분이 틀림, 또는 다른 PC용 파일 | 그 `gcc`에 `file` |
| `Incorrect selection of …` | defconfig에 적은 값 | 위의 두 명령 |
| 보드에서 `GLIBC_2.xx not found` | 보드의 glibc가 더 오래됨 | `readelf -V`와 보드의 `libc.so.6` |
| 보드에서만 `ENOSYS` | 커널이 헤더보다 오래됨. 커널 설정에서 꺼진 기능일 수도 있음 | `uname -r`과 `file`의 하한 |

## C 라이브러리를 바꾸는 선택

Internal toolchain에서는 glibc 대신 musl이나 uClibc-ng를 고를 수 있습니다. 여기서도 먼저 볼 것은 패키지입니다. 이 defconfig에서 고를 수 있는 패키지를 `.config`로 세면 glibc 1,223개, musl 1,176개, uClibc-ng 1,002개입니다. 예를 들어 `samba4`와 `podman`은 musl에서 사라집니다. 이미지를 줄이려고 바꾼다면 필요한 패키지가 남는지 확인하고, 두 번 빌드해 `target/`의 크기를 비교합니다.

## 정리: 무엇을 고를까

세 방법을 나란히 놓으면 이렇습니다.

| | Internal | 배포본 (Arm, Bootlin) | 직접 만든 toolchain |
|---|---|---|---|
| `make clean` 뒤 | 약 13분 | 약 8초 | 압축 해제만 (직접 재지 않음) |
| 커널 헤더 | 고름 | 고정 (4.20, 5.4 등) | 만들 때 고름 |
| glibc 수정 | Buildroot를 올리면 따라옴 | 제공자를 기다림 | 다시 만들어 배포 |
| glibc의 CVE 보고 | `pkg-stats`에 나옴 | 나오지 않음 | 제품 쪽에는 나오지 않음. toolchain 설정에서 돌림 |
| `package/gcc/`의 gcc 패치 | 적용됨 | 적용되지 않음 | 만들 때 적용됨 |
| 관리할 것 | 없음 | 없음 | 파일, hash, PC 종류별 묶음 |

- **혼자 쓰거나 `make clean`이 드물면** internal을 그대로 둡니다. 관리할 것이 가장 적습니다.
- **시험용이거나, 필요한 패키지가 모두 남고 glibc를 따로 추적할 수 있으면** 배포본이 가장 간단합니다.
- **CI가 매번 처음부터 빌드하고 제품을 오래 유지해야 하면** toolchain을 직접 만들어 둡니다. 대신 glibc 수정이 나올 때 다시 만들 담당을 정합니다.

어느 쪽이든 바꾸기 전에 `check-dotconfig.py`로 사라지는 줄부터 봅니다.

## 다음 장 예고

[Ch 12](/blog/embedded/buildroot/chapter12-kernel-customize)는 커널입니다. 이 장에서 패키지 설정이 말없이 사라진 것처럼, 커널 옵션도 fragment에 적었는데 사라질 수 있습니다. 사라진 줄이 있으면 빌드를 멈추게 합니다.

## 관련 항목

- [Ch 17: SDK 생성·배포](/blog/embedded/buildroot/chapter17-sdk) — 앱 개발자에게 줄 SDK. 이 장의 toolchain 묶음과 만드는 명령은 같고 내용이 다릅니다
- [Ch 14: 빌드 캐싱](/blog/embedded/buildroot/chapter14-build-caching) — toolchain을 바꾸고도 느리면 볼 `dl/`과 ccache
- [Ch 18: Security·CVE 추적](/blog/embedded/buildroot/chapter18-security-cve) — `pkg-stats`를 돌리고 결과를 읽는 법
- [Buildroot 매뉴얼: Cross-compilation toolchain](https://buildroot.org/downloads/manual/manual.html#_cross_compilation_toolchain) — internal과 external의 공식 설명
