---
title: "Buildroot U-Boot 통합 — 빌드·env·fw_env 흐름"
slug: "embedded/buildroot/chapter13-uboot-integration"
date: 2026-05-19T09:13:00
description: "`fw_setenv`는 성공했는데 재부팅하면 값이 그대로인 이유를 재현하고, Buildroot에서 U-Boot 빌드와 `fw_env.config`를 함께 맞추는 방법을 정리합니다."
series: "Buildroot Practical"
seriesOrder: 13
tags: [embedded, buildroot, u-boot, bootloader, fw-env]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **U-Boot와 Linux가 같은 환경 변수를 보려면 위치, 크기, 사본 수가 모두 같아야 합니다.** U-Boot 쪽 값은 U-Boot 설정이, Linux 쪽 값은 `/etc/fw_env.config`가 정합니다. Buildroot는 U-Boot를 빌드해 주지만 이 둘을 맞춰 주지는 않습니다.

## 어떤 문제를 푸는가

다음 부팅을 B 슬롯으로 바꾸려고 Linux에서 `fw_setenv bootslot B`를 실행했습니다. 오류는 없습니다. `fw_printenv bootslot`도 `B`라고 답합니다. 그런데 재부팅하면 다시 A로 뜹니다.

이 글은 이 증상을 재현해 원인을 찾습니다. 그 전에 Buildroot가 U-Boot를 어떻게 빌드하고 어떤 파일을 내놓는지 봅니다. U-Boot가 환경 변수를 어디에 저장하는지가 그 빌드 설정에서 정해지기 때문입니다. 환경 변수의 저장 형식과 `bootcmd` 문법은 [Bootloader Ch 13: U-Boot 환경 변수와 bootcmd](/blog/embedded/bootloader/chapter13-env-bootcmd)에서 다룹니다.

예제는 [Ch 10](/blog/embedded/buildroot/chapter10-real-board)에서 빌드한 BeagleBone Black 이미지입니다. Buildroot 2026.02.3, U-Boot 2026.01, `am335x_evm` defconfig를 씁니다. 환경 변수 실험은 보드가 아니라 PC에서 했습니다. 조건은 그 절에 적었습니다.

## 부팅에 쓰이는 파일

AM335x는 전원이 켜지면 칩에 내장된 ROM 코드부터 실행합니다. ROM은 SD 카드의 `MLO`를 읽습니다. `MLO`에 든 것은 SPL(Secondary Program Loader)로, 외부 메모리인 SDRAM을 쓸 수 있게 초기화하고 본체인 U-Boot를 읽어 오는 작은 U-Boot입니다. U-Boot는 `bootcmd`에 적힌 명령을 실행해 커널을 띄웁니다.

![ROM이 MLO를, SPL이 u-boot.img를, U-Boot가 zImage와 DTB를 SD 카드의 FAT 파티션에서 읽음. 같은 파티션의 uboot.env는 U-Boot와 Linux의 fw_setenv가 둘 다 읽고 씀](/images/blog/buildroot/diagrams/chapter13-boot-env.svg)

그림에서 마지막 파일만 화살표가 둘입니다. `uboot.env`는 U-Boot와 Linux가 함께 쓰는 유일한 파일이고, 이 글의 문제가 생기는 곳입니다. 나머지 파일은 U-Boot 빌드가 만드는 `MLO`와 `u-boot.img`부터 봅니다.

## U-Boot를 Buildroot로 빌드하기

U-Boot를 따로 빌드해 SD 카드에 복사해도 부팅은 됩니다. 다만 U-Boot 설정과 rootfs의 `fw_env.config`가 서로 다른 저장소에서 바뀌면 한쪽만 고치기 쉽습니다. Buildroot 안에서 빌드하면 두 파일을 한 커밋에서 바꾸고 같은 이미지에 넣을 수 있습니다.

menuconfig의 `Bootloaders`에서 U-Boot를 켭니다. 다음은 `beaglebone_defconfig`의 U-Boot 부분입니다.

```text
BR2_TARGET_UBOOT=y
BR2_TARGET_UBOOT_BUILD_SYSTEM_KCONFIG=y
BR2_TARGET_UBOOT_CUSTOM_VERSION=y
BR2_TARGET_UBOOT_CUSTOM_VERSION_VALUE="2026.01"
BR2_TARGET_UBOOT_BOARD_DEFCONFIG="am335x_evm"
BR2_TARGET_UBOOT_NEEDS_DTC=y
BR2_TARGET_UBOOT_NEEDS_OPENSSL=y
BR2_TARGET_UBOOT_NEEDS_GNUTLS=y
# BR2_TARGET_UBOOT_FORMAT_BIN is not set
BR2_TARGET_UBOOT_FORMAT_IMG=y
BR2_TARGET_UBOOT_SPL=y
BR2_TARGET_UBOOT_SPL_NAME="MLO"
```

이 설정은 네 가지를 정합니다. 어느 소스를 쓸지, 어떤 보드용으로 설정할지, 빌드에 어떤 도구가 필요한지, 결과물 중 무엇을 `output/images/`로 꺼낼지입니다.

### 소스와 버전

| 옵션 | 고르는 경우 |
|---|---|
| `BR2_TARGET_UBOOT_LATEST_VERSION` | 시험용. Buildroot를 올리면 U-Boot 버전도 따라 바뀐다(2026.02.3에서는 2026.01) |
| `BR2_TARGET_UBOOT_CUSTOM_VERSION` | 공식 버전을 고정한다. 제품이라면 여기서 시작한다 |
| `BR2_TARGET_UBOOT_CUSTOM_TARBALL` | 압축 파일의 URL로 받는다 |
| `BR2_TARGET_UBOOT_CUSTOM_GIT` | 칩 회사의 포크처럼 Git 저장소에서 받는다 |

Git을 쓰면 주소와 버전을 함께 적습니다. NXP 포크라면 다음과 같습니다.

```text
BR2_TARGET_UBOOT_CUSTOM_GIT=y
BR2_TARGET_UBOOT_CUSTOM_REPO_URL="https://github.com/nxp-imx/uboot-imx"
BR2_TARGET_UBOOT_CUSTOM_REPO_VERSION="e3219a5a73445219df605d1492687918d488055c"
```

버전 자리에 브랜치 이름 `lf_v2024.04`를 적어도 받아지지만, 브랜치는 움직이므로 commit hash로 고정합니다. 위 hash는 2026년 12월 27일에 이 브랜치가 가리키던 commit입니다. 고칠 것이 적다면 포크 대신 공식 버전에 `BR2_TARGET_UBOOT_PATCH`로 패치를 얹는 편이 다음 버전으로 올리기 쉽습니다.

### 보드 설정과 fragment

`BR2_TARGET_UBOOT_BOARD_DEFCONFIG="am335x_evm"`은 U-Boot 소스의 `configs/am335x_evm_defconfig`를 쓴다는 뜻입니다. 여기서 몇 가지만 바꾸려면 바꿀 줄만 적은 fragment 파일을 더합니다.

```text
BR2_TARGET_UBOOT_CONFIG_FRAGMENT_FILES="$(BR2_EXTERNAL_ACME_PATH)/board/acme/bbb/uboot.fragment"
```

defconfig를 통째로 복사해 고치면 U-Boot 버전을 올릴 때 바뀐 기본값을 직접 옮겨야 합니다. fragment에는 바꾼 것만 남습니다. 맞는 defconfig가 아예 없는 보드라면 `BR2_TARGET_UBOOT_USE_CUSTOM_CONFIG`로 설정 파일 전체를 줍니다. fragment를 고친 뒤 언제 다시 반영되는지는 커널과 같은 규칙이고, [Ch 12의 fragment 실험](/blog/embedded/buildroot/chapter12-kernel-customize#fragment를-바꿨을-때-다시-빌드되는가)에 있습니다.

### `NEEDS_*`는 빌드 도구입니다

`BR2_TARGET_UBOOT_NEEDS_OPENSSL` 같은 옵션은 U-Boot의 기능을 켜지 않습니다. 그 기능을 빌드할 때 필요한 도구를 Buildroot가 먼저 준비하게 할 뿐입니다. `boot/uboot/Config.in`의 설명을 짝지으면 다음과 같습니다.

| 옵션 | 필요한 경우 |
|---|---|
| `NEEDS_DTC` | device tree 컴파일러가 필요한 보드 |
| `NEEDS_OPENSSL` | `CONFIG_FIT_SIGNATURE`를 켠 설정 |
| `NEEDS_GNUTLS` | `CONFIG_TOOLS_MKEFICAPSULE`을 켠 설정 |
| `NEEDS_ATF_BL31` | TF-A의 BL31을 U-Boot 이미지에 넣는 칩(Allwinner A64 등) |

U-Boot 빌드가 헤더나 명령을 찾지 못해 멈추면 이 목록부터 확인합니다.

### 결과물 고르기

U-Boot를 빌드하면 여러 파일이 나옵니다. BeagleBone 빌드의 결과입니다.

```text
$ ls -l output/build/uboot-2026.01/{MLO,spl/u-boot-spl.bin,u-boot.bin,u-boot.img}
-rw-r--r-- 1 br br  110524 Nov 16 07:56 MLO
-rwxr-xr-x 1 br br  110004 Nov 16 07:56 spl/u-boot-spl.bin
-rw-r--r-- 1 br br  717536 Nov 16 07:56 u-boot.bin
-rw-r--r-- 1 br br 1564932 Nov 16 07:56 u-boot.img
```

`MLO`는 `u-boot-spl.bin`보다 520바이트 큽니다. AM335x용 이미지 도구가 앞에 512바이트와 8바이트 헤더를 붙이기 때문입니다(`tools/omapimage.c`). 두 파일의 내용은 같은 SPL이지만 ROM이 읽는 것은 `MLO`이므로 그쪽을 꺼내야 합니다.

`output/images/`로 복사할 파일은 두 옵션으로 고릅니다. U-Boot 본체는 `BR2_TARGET_UBOOT_FORMAT_*`, SPL은 `BR2_TARGET_UBOOT_SPL`과 `BR2_TARGET_UBOOT_SPL_NAME`입니다.

| 옵션 | 복사되는 파일 |
|---|---|
| `FORMAT_BIN` | `u-boot.bin` |
| `FORMAT_IMG` | `u-boot.img` |
| `FORMAT_ITB` | `u-boot.itb`(FIT) |
| `FORMAT_IMX` | `u-boot.imx` |
| `FORMAT_KWB` | `u-boot.kwb`(Marvell) |
| `FORMAT_CUSTOM` | `FORMAT_CUSTOM_NAME`에 적은 파일 |
| `SPL_NAME` | 적은 파일. 기본값은 `spl/u-boot-spl.bin`, OMAP은 `MLO`, i.MX6은 `SPL` |

어느 파일이 필요한지는 U-Boot 소스의 `doc/board/`에 있는 보드 문서로 확인합니다. `MLO`를 빠뜨리면 [Ch 10의 `genimage.cfg`](/blog/embedded/buildroot/chapter10-real-board#step-6-genimagecfg)가 그 파일을 찾지 못해 이미지를 만들 때 멈춥니다.

## 부팅 명령을 파일로 넣기

U-Boot가 커널을 어떻게 띄울지는 `bootcmd`가 정하고, 보드에 따라 SD 카드의 `boot.scr`, `uEnv.txt`, `extlinux/extlinux.conf`를 읽습니다. Ch 10의 이미지는 `extlinux/extlinux.conf`를 씁니다. 그 보드의 U-Boot 2026.01은 `uEnv.txt`를 읽지 않습니다. `boot.scr`는 Buildroot가 만들어 줄 수 있습니다.

```text
BR2_PACKAGE_HOST_UBOOT_TOOLS=y
BR2_PACKAGE_HOST_UBOOT_TOOLS_BOOT_SCRIPT=y
BR2_PACKAGE_HOST_UBOOT_TOOLS_BOOT_SCRIPT_SOURCE="$(BR2_EXTERNAL_ACME_PATH)/board/acme/bbb/boot.cmd"
```

`boot.cmd`에는 U-Boot 명령을 그대로 적습니다. Ch 10의 `extlinux.conf`와 같은 일을 하는 예입니다.

```text
setenv bootargs "console=ttyS0,115200n8 root=/dev/mmcblk0p2 ro rootfstype=squashfs rootwait"
load mmc 0:1 ${loadaddr} zImage
load mmc 0:1 ${fdtaddr} am335x-boneblack.dtb
bootz ${loadaddr} - ${fdtaddr}
```

마지막 명령은 커널 형식에 맞춥니다. `bootz`는 32비트 Arm의 `zImage`, `booti`는 arm64의 `Image`, `bootm`은 uImage와 FIT용입니다. Buildroot는 이 파일을 `mkimage -T script`로 감싸 `output/images/boot.scr`에 둡니다. 원본 경로를 비워 두면 `Please define a source file for U-Boot boot script` 오류로 멈춥니다.

만든 파일이 SD 카드에 저절로 들어가지는 않습니다. Ch 10의 `genimage.cfg`에는 `boot.scr`가 없으므로 `boot.vfat`의 `files` 목록에 `"boot.scr"`를 더합니다. 이 보드는 `extlinux.conf`를 먼저 찾으므로 `boot.scr`로 부팅하려면 목록에서 `"extlinux"`를 뺍니다. 다른 보드라면 `printenv bootcmd`로 무엇을 찾는지 확인합니다.

만들어진 파일의 종류와 크기는 `mkimage -l`로 확인합니다.

```text
$ host/bin/mkimage -l images/boot.scr
Image Name:   
Created:      Mon Nov 16 07:55:08 2026
Image Type:   ARM Linux Script (uncompressed)
Data Size:    209 Bytes = 0.20 KiB = 0.00 MiB
Load Address: 00000000
Entry Point:  00000000
Contents:
   Image 0: 201 Bytes = 0.20 KiB = 0.00 MiB
```

이 헤더에 든 검사값(CRC)은 파일이 깨졌는지만 알려 줍니다. 누가 만들었는지는 증명하지 못하므로 서명 검증이 필요하면 FIT를 씁니다. FIT에서는 서명을 확인할 공개키가 U-Boot 자신의 device tree 안에 있어야 합니다. 그래서 서명 키를 바꾸면 U-Boot도 다시 빌드합니다. 실제 서명 과정은 [Ch 15](/blog/embedded/buildroot/chapter15-post-build-deep)에 있습니다.

## U-Boot가 환경 변수를 저장하는 곳

환경 변수(environment)는 `bootcmd`나 부팅 슬롯처럼 재부팅 뒤에도 남아야 하는 `이름=값` 목록입니다. 어디에 저장할지는 U-Boot 설정의 `CONFIG_ENV_IS_IN_*`가 정합니다. 표의 이름은 U-Boot 2026.01의 `env/Kconfig` 기준이고, 옛 버전에서는 다른 이름이 둘 있습니다.

| 저장소 | 옵션 | 위치를 정하는 값 |
|---|---|---|
| FAT 파일 | `CONFIG_ENV_IS_IN_FAT` | `CONFIG_ENV_FAT_INTERFACE`, `CONFIG_ENV_FAT_DEVICE_AND_PART`, `CONFIG_ENV_FAT_FILE` |
| eMMC·SD의 정해진 위치 | `CONFIG_ENV_IS_IN_MMC` | `CONFIG_ENV_MMC_DEVICE_INDEX`, `CONFIG_ENV_MMC_EMMC_HW_PARTITION`(0은 일반 영역, 1은 `boot0`), `CONFIG_ENV_OFFSET` |
| SPI NOR | `CONFIG_ENV_IS_IN_SPI_FLASH` | `CONFIG_ENV_OFFSET`, `CONFIG_ENV_SECT_SIZE` |
| NAND | `CONFIG_ENV_IS_IN_NAND` | `CONFIG_ENV_OFFSET`, `CONFIG_ENV_RANGE` |
| UBI 볼륨 | `CONFIG_ENV_IS_IN_UBI` | `CONFIG_ENV_UBI_PART`, `CONFIG_ENV_UBI_VOLUME` |
| 저장하지 않음 | `CONFIG_ENV_IS_NOWHERE` | 부팅할 때마다 기본값 |

v2025.07까지는 `CONFIG_ENV_MMC_DEVICE_INDEX`가 `CONFIG_SYS_MMC_ENV_DEV`였고, 뒤에 나올 `CONFIG_ENV_REDUNDANT`는 `CONFIG_SYS_REDUNDAND_ENVIRONMENT`였습니다. 앞에서 예로 든 NXP 포크는 v2024.04 기반이라 옛 이름을 씁니다. **버전에 없는 이름을 fragment에 적으면 오류 없이 버려집니다.** 2026.01에 옛 이름을 넣어 보니 `.config`의 `CONFIG_ENV_REDUNDANT`는 꺼진 채였습니다.

크기는 모든 저장소에서 `CONFIG_ENV_SIZE`입니다. 추측하지 말고 빌드된 설정에서 읽습니다. BeagleBone 빌드의 값입니다.

```text
$ grep -E '^CONFIG_ENV_(SIZE|IS_IN|FAT|REDUND)' output/build/uboot-2026.01/.config
CONFIG_ENV_SIZE=0x20000
CONFIG_ENV_IS_IN_FAT=y
CONFIG_ENV_FAT_INTERFACE="mmc"
CONFIG_ENV_FAT_DEVICE_AND_PART="0:1"
CONFIG_ENV_FAT_FILE="uboot.env"
```

U-Boot에서 `saveenv`를 실행하면 0번 MMC의 첫 파티션에 `uboot.env`라는 128 KB(`0x20000`) 파일이 생깁니다. 파일의 맨 앞 4바이트는 나머지 전체로 계산한 검사값인 CRC32(Cyclic Redundancy Check)입니다. **CRC를 계산하는 범위가 `CONFIG_ENV_SIZE`에서 나오므로**, 읽는 쪽이 크기를 다르게 알면 내용이 멀쩡해도 CRC가 맞지 않습니다.

FAT 파일 대신 eMMC의 정해진 위치에 두려면 fragment에 이렇게 적습니다. `am335x_evm` 설정에 합쳐 모두 `.config`에 남는 것을 확인했습니다.

```text
# CONFIG_ENV_IS_IN_FAT is not set
CONFIG_ENV_IS_IN_MMC=y
CONFIG_ENV_MMC_DEVICE_INDEX=0
CONFIG_ENV_OFFSET=0xC0000
CONFIG_ENV_SIZE=0x20000
```

이 위치는 파일 시스템을 거치지 않고 바로 씁니다. `0xC0000`부터 `0xDFFFF`까지가 U-Boot 이미지나 파티션과 겹치지 않는지 `genimage.cfg`에서 먼저 확인합니다.

기본값을 바꾸고 싶다면 `이름=값`을 적은 텍스트 파일을 `BR2_TARGET_UBOOT_DEFAULT_ENV_FILE`에 지정합니다. 이 값은 U-Boot 바이너리에 들어가며, 저장된 환경이 없거나 깨졌을 때 쓰입니다.

## Linux에서 같은 곳을 보게 하기

Linux에서 환경 변수를 읽고 쓰는 명령은 `fw_printenv`와 `fw_setenv`입니다. Buildroot에는 두 구현이 있고, 하나만 고릅니다.

```text
# tools from libubootenv (SWUpdate selects this one)
BR2_PACKAGE_LIBUBOOTENV=y

# or the tools from the U-Boot source tree
BR2_PACKAGE_UBOOT_TOOLS=y
BR2_PACKAGE_UBOOT_TOOLS_FWPRINTENV=y
```

어느 쪽도 `/etc/fw_env.config`를 만들지 않습니다. Ch 10 빌드에 `libubootenv`를 넣었을 때도 `/usr/bin/fw_printenv`와 `fw_setenv`만 설치됐습니다. U-Boot 설정에서 읽은 값으로 직접 만들어 [overlay](/blog/embedded/buildroot/chapter07-board-customize)에 둡니다.

```text
# /etc/fw_env.config
# device            offset    size
/boot/uboot.env     0x0000    0x20000
```

| 칸 | BeagleBone의 값 | 가져오는 곳 |
|---|---|---|
| 장치나 파일 | `/boot/uboot.env` | FAT 파티션을 마운트한 경로 + `CONFIG_ENV_FAT_FILE` |
| 시작 위치 | `0x0000` | 파일이면 0, 아니면 `CONFIG_ENV_OFFSET` |
| 크기 | `0x20000` | `CONFIG_ENV_SIZE` |
| sector 크기(선택) | 없음 | NOR·NAND의 지우기 단위 |
| sector 수(선택) | 없음 | 주로 NAND |

앞의 fragment처럼 eMMC의 정해진 위치에 둔다면 파일 대신 장치를 적습니다. U-Boot 소스의 예제에 있는 줄입니다.

```text
/dev/mmcblk0        0xc0000   0x20000
```

U-Boot의 0번 MMC가 Linux에서도 `mmcblk0`이라는 보장은 없으므로 보드에서 번호를 확인합니다. eMMC의 `boot0`에 뒀다면 장치는 `/dev/mmcblk0boot0`입니다.

FAT 파일이라면 `/boot`가 마운트돼 있어야 합니다. Buildroot의 기본 `/etc/fstab`에는 `/boot`가 없습니다. overlay에 `/boot` 디렉터리와 `/etc/fstab`을 함께 넣습니다.

overlay의 파일은 기본 파일을 통째로 덮습니다. 한 줄짜리 `fstab`을 넣으면 `/tmp`, `/run`, `/dev/shm`, `/dev/pts`를 마운트하는 줄이 사라집니다. 먼저 빌드 출력의 `target/etc/fstab`을 overlay로 복사하고, 그 끝에 다음 줄을 더합니다.

```text
/dev/mmcblk0p1	/boot		vfat	defaults	0	0
```

## 크기가 다르면 무슨 일이 생기나

U-Boot 소스의 예제 `tools/env/fw_env.config`에는 FAT용 줄이 있습니다. `/boot/uboot.env 0x0000 0x4000`입니다. 파일 이름까지 같아서 그대로 복사하기 쉽지만, 크기가 BeagleBone의 `0x20000`과 다릅니다. 이 한 칸만 틀렸을 때를 재현했습니다.

실험은 macOS에서 했습니다. U-Boot 2026.01의 `mkenvimage`로 `bootslot=A`가 든 `0x20000` 크기의 `uboot.env`를 만들고, libubootenv 0.3.7의 `fw_printenv`와 `fw_setenv`로 읽고 썼습니다. 이 도구들은 PC용으로 컴파일했고, 플래시 장치용 코드는 뺐습니다. U-Boot가 어떻게 볼지는 `0x20000` 범위의 CRC를 직접 계산해 확인했습니다. 보드에서 재부팅한 결과는 아닙니다.

먼저 크기가 맞는 설정입니다. `good.config`에는 `0x20000`이 적혀 있습니다.

```text
$ fw_setenv -c good.config bootslot B
$ fw_printenv -c good.config bootslot
bootslot=B
```

파일에 저장된 CRC와 계산한 CRC가 `260612d9`로 같았습니다. U-Boot도 이 값을 읽을 수 있습니다. 이제 새 파일에 `0x4000`이 적힌 `small.config`를 씁니다. `-f`로는 기본값 파일을 줬습니다.

```text
$ fw_setenv -c small.config -f env.txt bootslot B
Cannot read environment, using default
$ echo $?
0
$ fw_printenv -c small.config bootslot
bootslot=B
```

처음의 증상이 그대로 나왔습니다. 명령은 성공했고 다시 읽어도 `B`입니다. 그런데 U-Boot가 볼 `0x20000` 범위에서는 CRC가 깨졌습니다.

| 계산한 범위 | 저장된 CRC | 계산한 CRC | 결과 |
|---|---|---|---|
| `0x4000`(Linux 설정) | `d9668a83` | `d9668a83` | 맞음 |
| `0x20000`(U-Boot 설정) | `d9668a83` | `4fb782b9` | 틀림 |

`fw_setenv`는 다음 순서로 움직였습니다.

1. `0x4000`까지만 읽어 CRC를 계산하니 맞지 않습니다.
2. 환경이 깨졌다고 보고 기본값 파일을 대신 읽습니다. 경고는 이때 한 줄 나옵니다.
3. 기본값에 `bootslot=B`를 더해 앞의 `0x4000`만 덮어씁니다.

U-Boot는 부팅할 때 CRC가 틀린 것을 보고 저장된 값을 모두 버립니다(`env/common.c`의 `env_import()`). 그래서 기본값인 A로 뜹니다. `bootslot`만 잃은 것이 아닙니다. **전에 저장해 둔 다른 변수도 함께 사라집니다.** 설정을 `0x20000`으로 고쳐도 이미 덮어쓴 내용은 돌아오지 않습니다.

기본값 파일이 없었다면 `Cannot read default environment from file`이 나오고 0이 아닌 값으로 끝나며, 파일은 바뀌지 않았습니다. Buildroot에서 `BR2_TARGET_UBOOT_INITIAL_ENV`를 켜면 `/etc/u-boot-initial-env`가 설치되고 `libubootenv`는 이것을 기본값으로 씁니다. 설정이 틀렸을 때는 이 파일이 오류를 가립니다.

그래서 갱신 스크립트는 `fw_setenv`의 종료 코드만 믿으면 안 됩니다. **쓰기 전에 `fw_printenv`를 실행해 `Cannot read environment`가 나오는지 봅니다.** 이 줄이 나오면 쓰지 않고 멈춥니다.

여기까지의 메시지는 `libubootenv`의 것입니다. `BR2_PACKAGE_UBOOT_TOOLS_FWPRINTENV`로 고른 도구는 `Warning: Bad CRC, using default environment`를 찍습니다. 기본값이 프로그램 안에 들어 있어 `/etc/u-boot-initial-env`가 없어도 덮어쓰기까지 갑니다. 이 도구는 실행하지 않고 소스(`tools/env/fw_env.c` 1452행)로만 확인했습니다. 이쪽을 쓴다면 스크립트가 찾을 문구도 바꿉니다.

### 아직 한 번도 저장하지 않은 보드

새 보드에는 읽을 환경이 없습니다. 저장소에 따라 결과가 다릅니다. 둘 다 `-f`로 기본값 파일을 준 `fw_setenv`입니다.

| 상태 | 결과 |
|---|---|
| FAT의 `uboot.env`가 없음 | `Cannot initialize environment`, 종료 코드 1. 파일을 만들지 않는다 |
| 정해진 위치가 `0xff`로 비어 있음 | `Cannot read environment, using default`, 종료 코드 0. 기본값과 새 값을 저장한다 |

둘째 줄은 2 MB 파일을 장치 대신 쓰고 `0xC0000`에 저장한 결과입니다. 기본값 파일은 이렇게 **장치는 있고 내용만 없을 때** 도움이 됩니다. FAT를 쓰는 BeagleBone에서는 U-Boot에서 `saveenv`를 한 번 실행해 파일을 만들거나, `mkenvimage`로 만든 `uboot.env`를 처음부터 이미지에 넣습니다.

## 쓰는 도중 전원이 꺼진다면

크기가 맞아도 사본이 하나뿐이면 쓰는 도중 전원이 꺼졌을 때 CRC가 깨집니다. 결과는 앞과 같습니다. 부팅 슬롯을 환경 변수로 바꾸는 제품이라면 사본을 두 개 둡니다. U-Boot 2026.01에서는 fragment에 한 줄을 더하고, 빌드한 뒤 `.config`에 남았는지 봅니다.

```text
CONFIG_ENV_REDUNDANT=y
```

`am335x_evm` 설정에 이 줄을 합치면 `CONFIG_ENV_FAT_FILE_REDUND="uboot-redund.env"`가 함께 생깁니다. Linux 쪽도 두 줄이 됩니다.

```text
/boot/uboot.env           0x0000    0x20000
/boot/uboot-redund.env    0x0000    0x20000
```

이 설정은 **두 파일이 모두 있어야** 동작합니다. 하나만 있으면 `fw_printenv`는 `Cannot initialize environment`로 끝났습니다. U-Boot의 `saveenv`는 한 번에 한 파일만 쓰므로(`env/fat.c`의 `env_fat_save()`), 새 보드에서는 `saveenv`를 두 번 실행하거나 두 파일을 처음부터 이미지에 넣습니다. 정해진 위치에 두는 환경이라면 파일 이름 대신 `CONFIG_ENV_OFFSET_REDUND`로 둘째 사본의 위치를 정합니다. 앞의 fragment에서는 `0xE0000`이 바로 다음 자리입니다.

같은 PC 환경에서 두 파일을 미리 만들어 두고, 두 번 쓴 다음 들여다봤습니다. `flags`는 CRC 바로 뒤의 1바이트로, 어느 사본이 새것인지 나타냅니다.

| 한 일 | `uboot.env` | `uboot-redund.env` |
|---|---|---|
| 처음 | `flags=1`, A | `flags=1`, A |
| `fw_setenv … bootslot B` | `flags=1`, A | `flags=2`, B |
| `fw_setenv … bootslot C` | `flags=3`, C | `flags=2`, B |
| `uboot.env`를 일부러 깨뜨림 | CRC 틀림 | `flags=2`, B |

매번 오래된 쪽에 쓰므로 직전 값이 늘 남습니다. 마지막 상태에서 `fw_printenv`는 `B`를 돌려줬습니다. C는 잃었지만 모든 변수를 잃지는 않았습니다. 막아 주는 것은 한 파일의 내용이 깨진 경우까지입니다. 두 파일이 한 FAT 파티션에 있으므로 파일 시스템 자체가 망가지면 둘 다 읽지 못합니다. 그것까지 피하려면 파일 시스템을 쓰지 않는 정해진 위치에 두 사본을 둡니다.

> ⚠️ 이미 출하한 보드에서 이 옵션을 켜면 저장 형식이 바뀝니다. `flags` 1바이트가 끼어들어 기존 환경의 CRC가 맞지 않습니다. 실험에서도 사본 두 개용 파일을 한 줄 설정으로 읽거나, 한 개용 파일을 두 줄 설정으로 읽으면 모두 `Cannot read environment`였습니다. U-Boot를 갱신하기 전에 필요한 변수를 백업하고 옮기는 절차를 먼저 정합니다.

## 값이 남지 않을 때 좁히는 순서

보드에서는 다음 순서로 확인합니다. 앞의 세 단계는 읽기만 합니다. 메시지는 `libubootenv` 기준입니다.

| 순서 | 확인 | 어긋났다면 |
|---:|---|---|
| 1 | `fw_printenv`에 `Cannot initialize environment`가 나오는가 | 설정 파일이나 거기 적힌 파일이 없다. `/boot`가 마운트됐는지, `saveenv`를 한 적이 있는지 본다. 사본이 둘이면 두 파일이 다 필요하다 |
| 2 | `fw_printenv`에 `Cannot read environment`가 나오는가 | 위치·크기·사본 수가 다르거나, 정해진 위치에 아직 저장한 적이 없다. 어느 쪽인지 알기 전에는 쓰지 않는다 |
| 3 | U-Boot의 `.config`와 `fw_env.config`가 같은가 | 앞의 표대로 다시 옮긴다 |
| 4 | 재부팅해 U-Boot에서 `printenv bootslot`이 새 값인가 | U-Boot 로그에 `bad CRC`가 있는지 본다 |
| 5 | 값은 맞는데 부팅이 그대로인가 | 저장은 정상이다. `bootcmd`가 그 변수를 쓰는지 본다 |

반대 방향도 시험하면 더 확실합니다. U-Boot에서 `setenv probe 1`과 `saveenv`를 실행하고 Linux에서 `fw_printenv probe`로 읽습니다. 두 방향이 모두 되면 같은 곳을 보는 것입니다.

환경을 eMMC의 `mmcblk0boot0` 같은 boot 파티션에 뒀다면 쓰기 보호도 있습니다. 커널은 이 장치를 기본으로 읽기 전용으로 두고, `/sys/block/mmcblk0boot0/force_ro`에 0을 써야 풀어 줍니다. libubootenv 0.3.7은 쓰기 전후에 이 값을 스스로 바꿉니다(`src/uboot_env.c`의 `fileprotect()`). 다른 도구를 쓴다면 직접 풀고, 끝나면 1로 되돌립니다.

## 정리

- U-Boot 설정과 `fw_env.config`는 한 커밋에서 함께 바꿉니다. Buildroot 안에서 U-Boot를 빌드하는 실질적인 이점이 여기 있습니다.
- 값은 빌드된 `.config`에서 읽습니다. 예제 파일의 크기를 그대로 쓰지 않습니다.
- `fw_setenv`의 성공은 Linux가 자기 설정대로 썼다는 뜻일 뿐입니다. U-Boot가 읽는지는 재부팅해 확인합니다.
- 부팅 슬롯을 환경 변수에 둔다면 사본을 두 개 두고, 첫 출하 전에 정합니다.

## 다음 장 예고

[Ch 14: 빌드 캐싱](/blog/embedded/buildroot/chapter14-build-caching)에서는 U-Boot와 커널까지 포함한 전체 빌드를 다시 할 때 무엇을 재사용할 수 있는지 잽니다.

## 관련 항목

- [Bootloader Ch 13: U-Boot 환경 변수와 bootcmd](/blog/embedded/bootloader/chapter13-env-bootcmd)에서 CRC와 `flags`가 놓인 형식을 바이트 단위로 봅니다.
- [Bootloader Ch 4: Arm 임베디드 부트 단계](/blog/embedded/bootloader/chapter04-boot-stages)는 TF-A가 들어가는 arm64 보드의 순서를 다룹니다.
- [Ch 16: Buildroot OTA 업데이트](/blog/embedded/buildroot/chapter16-ota)에서 이 환경 변수로 A/B 슬롯을 바꿉니다.
- [U-Boot 2026.01의 `env/Kconfig`](https://github.com/u-boot/u-boot/blob/v2026.01/env/Kconfig)에 저장소별 옵션 설명이 있습니다.
- [libubootenv 0.3.7의 `fw_env.config` 설명](https://github.com/sbabic/libubootenv/blob/v0.3.7/docs/fw_env_config.md)에 NOR·NAND·UBI의 예가 있습니다.
- [Buildroot 2026.02.3의 `boot/uboot/Config.in`](https://gitlab.com/buildroot.org/buildroot/-/blob/2026.02.3/boot/uboot/Config.in)
- [Linux 커널 문서: SD and MMC Device Partitions](https://docs.kernel.org/driver-api/mmc/mmc-dev-parts.html)
