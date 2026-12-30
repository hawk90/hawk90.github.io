---
title: "Buildroot 실전 — BeagleBone Black 시스템 처음부터 끝까지"
slug: "embedded/buildroot/chapter10-real-board"
date: 2026-05-19T09:10:00
description: "Buildroot로 BeagleBone Black용 SD 카드 이미지를 만들고, 부팅에 필요한 파일이 빠졌는지 굽기 전에 검사합니다. 안전하게 굽는 순서와, 콘솔의 마지막 줄로 멈춘 곳을 찾는 표도 담았습니다."
series: "Buildroot Practical"
seriesOrder: 10
tags: [embedded, buildroot, beaglebone, practical]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **빌드가 성공했다고 부팅하는 이미지는 아닙니다.** 부팅은 여러 프로그램이 다음 파일을 차례로 찾아 읽는 일입니다. 누가 어떤 이름의 파일을 찾는지 알면, 보드에 꽂기 전에 이미지에서 확인할 수 있습니다.

BeagleBone Black에서 돌릴 `sdcard.img`를 만들었습니다. 빌드는 오류 없이 끝났고 boot 파티션에는 `MLO`, `u-boot.img`, `zImage`, `uEnv.txt`, DTB가 들어 있습니다. 부팅 설정을 `uEnv.txt`에 적는 방법은 이 보드의 예제에서 흔히 볼 수 있습니다. **그런데 이 카드로는 커널까지 가지 못합니다. 무엇이 빠졌을까요?**

빠진 것은 `extlinux/extlinux.conf`입니다. 이 장에서는 [Ch 9](/blog/embedded/buildroot/chapter09-new-package)까지 만든 외부 트리, 패키지, overlay를 실제 보드용 이미지 하나로 묶습니다. 그리고 이런 누락을 굽기 전에 찾는 검사를 만듭니다.

기준은 **Buildroot 2026.02.3**, U-Boot 2026.01, 커널 6.18.1입니다. 이미지는 PC에서 검사했습니다. **보드가 없어 굽기와 부팅은 해 보지 않았습니다.** 그 부분의 내용은 보드 매뉴얼과 U-Boot·커널 소스에서 가져왔고, 부팅 로그는 싣지 않습니다.

## 부팅할 때 누가 무엇을 읽나

![ROM은 MLO를, MLO는 u-boot.img를 읽는다. U-Boot는 extlinux.conf를 읽어 zImage와 DTB를 찾고, 커널은 2번 파티션의 squashfs를 루트로 연결한다](/images/blog/buildroot/diagrams/chapter10-full-flow.svg)

칩 안에 고정된 ROM은 작은 프로그램 하나만 읽을 수 있습니다. 그것이 `MLO`이고, U-Boot의 첫 단계인 SPL(Secondary Program Loader)입니다. `MLO`는 보드의 큰 메모리(DRAM)를 켠 뒤 본체인 `u-boot.img`를 읽습니다. U-Boot는 커널(`zImage`)과 보드의 하드웨어 구성을 적은 DTB(Device Tree Blob)를 메모리에 올리고 커널을 시작합니다. 커널은 마지막으로 루트 파일시스템이 있는 파티션을 연결합니다.

각 단계는 **정해진 이름의 파일만** 찾습니다. 가운데의 붉은 칸이 이 장의 문제입니다. U-Boot는 어느 파일이 커널이고 루트가 어디인지 설정 파일에서 읽는데, 어떤 이름을 찾는지는 U-Boot의 버전에 따라 달라집니다. 이 보드의 U-Boot는 2021년에 [`uEnv.txt`를 읽는 코드를 없앴습니다](https://github.com/u-boot/u-boot/commit/ff8f277e9121). 지금은 다음 순서로 찾습니다.

1. SD 카드(`mmc 0`)의 부팅 파티션에서 `extlinux/extlinux.conf`
2. 같은 곳의 `boot.scr.uimg`, `boot.scr`
3. SD 카드에서 부팅하지 못하면 보드에 붙은 eMMC(`mmc 1`)에서 같은 순서로

파일은 파티션의 맨 위와 `/boot/`에서 찾습니다. eMMC에도 없으면 NAND, USB, 네트워크까지 시도합니다.

`uEnv.txt`는 목록에 없습니다. 파일이 있어도 읽지 않고 오류도 내지 않습니다. 게다가 3번 때문에, eMMC에 다른 시스템이 들어 있으면 **SD 카드를 꽂았는데 eMMC의 옛 시스템이 뜰 수 있습니다.** 이미지를 잘못 만든 것이 아니라 굽기가 안 된 것처럼 보입니다.

Buildroot 본체의 `board/beagleboard/beaglebone/`에는 두 파일이 모두 있고, [2023년 변경](https://gitlab.com/buildroot.org/buildroot/-/commit/588ccf38)에서 `extlinux.conf`가 더해졌습니다. 옛 예제를 보고 `uEnv.txt`만 가져오면 이 함정에 빠집니다.

## Step 1: 외부 트리 준비

[Ch 6](/blog/embedded/buildroot/chapter06-br2-external)의 `br2-acme`에 보드 폴더와 패키지를 더합니다.

```text
br2-acme/
├── Config.in
├── external.desc
├── external.mk
├── configs/
├── board/acme/bbb/
│   ├── check-boot.py
│   ├── extlinux.conf
│   ├── genimage.cfg
│   ├── linux-squashfs.config
│   ├── post-build.sh
│   └── rootfs-overlay/
│       ├── data/.empty
│       └── etc/init.d/
│           ├── S01overlay
│           └── S99led-blink
└── package/acme-led-blink/
    ├── Config.in
    ├── acme-led-blink.mk
    └── src/led-blink.c
```

`linux-squashfs.config`에는 세 줄을 적습니다. `CONFIG_SQUASHFS=y`와 `CONFIG_SQUASHFS_ZSTD=y`는 [Ch 8](/blog/embedded/buildroot/chapter08-filesystems)과 같습니다. `CONFIG_OVERLAY_FS=y`는 Step 5의 `S01overlay`에 필요합니다. Ch 8의 QEMU 커널에는 이미 켜져 있었지만, 이 보드의 `omap2plus` 설정에는 없습니다. 루트로 쓸 파일시스템은 모듈이 아니라 커널 안에 있어야 합니다. 모듈은 그 루트 안에 있기 때문입니다.

## Step 2: 본체의 defconfig에서 시작

본체의 `beaglebone_defconfig`를 적용하고 바꿀 줄만 더합니다. 바꿀 줄은 `$HOME/acme-bbb.config`에 적습니다.

```text
BR2_TARGET_GENERIC_HOSTNAME="acme-bbb"
BR2_ROOTFS_OVERLAY="$(BR2_EXTERNAL_ACME_PATH)/board/acme/bbb/rootfs-overlay"
BR2_ROOTFS_POST_BUILD_SCRIPT="$(BR2_EXTERNAL_ACME_PATH)/board/acme/bbb/post-build.sh"
BR2_ROOTFS_POST_SCRIPT_ARGS="-c $(BR2_EXTERNAL_ACME_PATH)/board/acme/bbb/genimage.cfg"
BR2_LINUX_KERNEL_CONFIG_FRAGMENT_FILES="$(BR2_EXTERNAL_ACME_PATH)/board/acme/bbb/linux-squashfs.config"
# BR2_TARGET_GENERIC_REMOUNT_ROOTFS_RW is not set
BR2_TARGET_ROOTFS_SQUASHFS=y
BR2_TARGET_ROOTFS_SQUASHFS4_ZSTD=y
BR2_PACKAGE_LIBUBOOTENV=y
BR2_PACKAGE_DROPBEAR=y
BR2_PACKAGE_ACME_LED_BLINK=y
```

`.config` 끝에 붙이면 뒤에 적은 값이 이깁니다. `override: reassigning` 경고는 그 뜻이므로 괜찮습니다. 마지막 명령은 결과를 외부 트리에 저장합니다.

```bash
cd ~/work/buildroot
make O=$HOME/out-bbb BR2_EXTERNAL=$HOME/work/br2-acme beaglebone_defconfig
cat $HOME/acme-bbb.config >> $HOME/out-bbb/.config
make O=$HOME/out-bbb olddefconfig
make O=$HOME/out-bbb savedefconfig \
    BR2_DEFCONFIG=$HOME/work/br2-acme/configs/acme_bbb_defconfig
```

저장한 뒤에는 사라진 줄이 없는지 두 번 봅니다. 먼저 `support/scripts/check-dotconfig.py $HOME/out-bbb/.config $HOME/acme-bbb.config`로 직접 더한 줄을 확인합니다. 아무것도 나오지 않아야 합니다. 다음으로 본체의 defconfig와 비교합니다. arm64 PC에서 실행하면 이렇게 나옵니다.

```text
$ support/scripts/check-dotconfig.py $HOME/out-bbb/.config configs/beaglebone_defconfig
WARN: defconfig configs/beaglebone_defconfig can't be used:
      Missing: BR2_TOOLCHAIN_EXTERNAL_BOOTLIN=y
      Missing: BR2_TOOLCHAIN_EXTERNAL_BOOTLIN_ARMV7_EABIHF_GLIBC_STABLE=y
      Missing: BR2_ROOTFS_POST_BUILD_SCRIPT="board/beagleboard/beaglebone/post-build.sh"
      Missing: BR2_ROOTFS_POST_SCRIPT_ARGS="-c board/beagleboard/beaglebone/genimage.cfg"
```

아래 두 줄은 일부러 바꾼 것입니다. 위 두 줄은 아닙니다. Bootlin toolchain은 x86_64 PC에서만 고를 수 있어서 Kconfig가 말없이 버렸고, 대신 Arm GNU toolchain이 골라졌습니다. x86_64 PC에서는 이 두 줄이 나오지 않습니다. 이 차이가 무엇을 바꾸는지는 [Ch 11](/blog/embedded/buildroot/chapter11-toolchain)에서 봅니다.

## Step 3: 부팅 설정 — extlinux.conf

U-Boot가 읽을 파일입니다. `/`는 boot 파티션의 맨 위를 뜻합니다.

```text
label acme-bbb
  kernel /zImage
  fdt /am335x-boneblack.dtb
  append console=ttyS0,115200n8 root=/dev/mmcblk0p2 ro rootfstype=squashfs rootwait
```

- `kernel`, `fdt`: 파일 이름을 boot 파티션에 넣을 이름과 똑같이 적습니다.
- `console=ttyS0`: 이 커널에서 첫 번째 시리얼 포트의 이름입니다. 옛 자료의 `ttyO0`가 아닙니다.
- `root=/dev/mmcblk0p2`: SD 카드의 2번 파티션입니다. 이 칩의 device tree가 SD 카드를 `mmc0`, eMMC를 `mmc1`로 정해 두었습니다. 같은 이미지를 eMMC에 쓴다면 `mmcblk1p2`로 바꿔야 합니다.
- `rootwait`: SD 카드가 준비될 때까지 커널이 기다리게 합니다.

이 파일은 루트 파일시스템이 아니라 boot 파티션에 들어가야 합니다. 그래서 overlay가 아니라 `post-build.sh`로 이미지 재료 폴더(`BINARIES_DIR`, 여기서는 `$HOME/out-bbb/images`)에 복사합니다.

```bash
#!/bin/sh
set -eu
install -D -m 0644 "$(dirname "$0")/extlinux.conf" "$BINARIES_DIR/extlinux/extlinux.conf"
```

실행 권한이 없으면 빌드가 멈추므로 `chmod +x post-build.sh`도 해 둡니다.

## Step 4: LED를 깜박이는 패키지

[Ch 9](/blog/embedded/buildroot/chapter09-new-package)의 방법으로 작은 패키지를 넣습니다. 화면이 없는 보드에서 LED는 "프로그램이 돌기 시작했다"는 표시가 됩니다.

```c
#include <fcntl.h>
#include <stdio.h>
#include <unistd.h>

static const char *LED = "/sys/class/leds/beaglebone:green:usr2/brightness";

int main(void)
{
	int fd = open(LED, O_WRONLY);
	if (fd < 0) { perror(LED); return 1; }
	/* the first "0" also removes the default "cpu0" trigger */
	for (int on = 0; ; on = !on) {
		if (write(fd, on ? "1" : "0", 1) != 1) { perror("write"); return 1; }
		sleep(1);
	}
}
```

LED의 이름은 커널의 device tree가 정합니다. 이 보드에는 `heartbeat`, `mmc0`, `usr2`, `usr3`가 있고, 넷 다 처음에는 커널이 용도를 정해 둡니다. `usr2`는 CPU 사용을 표시합니다. `0`을 쓰면 이 연결이 풀려서 프로그램이 직접 켜고 끌 수 있습니다.

```makefile
ACME_LED_BLINK_VERSION = 1.0
ACME_LED_BLINK_SITE = $(BR2_EXTERNAL_ACME_PATH)/package/acme-led-blink/src
ACME_LED_BLINK_SITE_METHOD = local
ACME_LED_BLINK_LICENSE = Proprietary

define ACME_LED_BLINK_BUILD_CMDS
	$(TARGET_CC) $(TARGET_CFLAGS) $(TARGET_LDFLAGS) \
		$(@D)/led-blink.c -o $(@D)/led-blink
endef

define ACME_LED_BLINK_INSTALL_TARGET_CMDS
	$(INSTALL) -D -m 0755 $(@D)/led-blink $(TARGET_DIR)/usr/sbin/led-blink
endef

$(eval $(generic-package))
```

패키지의 `Config.in`에는 다음 두 줄을 적고, 외부 트리 맨 위의 `Config.in`에 `source "$BR2_EXTERNAL_ACME_PATH/package/acme-led-blink/Config.in"`을 더합니다.

```text
config BR2_PACKAGE_ACME_LED_BLINK
	bool "acme-led-blink"
```

## Step 5: overlay

[Ch 7](/blog/embedded/buildroot/chapter07-board-customize)의 overlay에는 세 가지를 둡니다. 호스트 이름은 여기에 두지 않고 Step 2의 `BR2_TARGET_GENERIC_HOSTNAME`으로 정했습니다. 그래야 `/etc/hosts`에도 같은 이름이 들어갑니다. `data/`는 data 파티션을 연결할 빈 폴더입니다. squashfs는 읽기 전용이라 부팅한 뒤에는 폴더를 만들 수 없습니다. 연결하는 스크립트는 [Ch 8](/blog/embedded/buildroot/chapter08-filesystems)의 `S01overlay`를 `etc/init.d/`에 두고, 장치 이름을 `/dev/mmcblk0p3`로 바꿉니다.

세 번째는 부팅할 때 패키지를 실행하는 `etc/init.d/S99led-blink`입니다. 두 스크립트에는 실행 권한을 줘야 합니다.

```bash
#!/bin/sh
case "$1" in
    start) echo "Starting led-blink"; /usr/sbin/led-blink & ;;
    stop)  killall led-blink ;;
esac
```

## Step 6: genimage.cfg

`genimage`는 재료를 모아 디스크 이미지를 만드는 도구입니다. 본체의 `genimage.cfg`에서 루트를 squashfs로 바꾸고 data 파티션을 더했습니다. boot 파티션의 `files`가 앞에서 본 목록과 같은지 봅니다.

```text
image boot.vfat {
	vfat {
		files = {
			"MLO",
			"u-boot.img",
			"zImage",
			"am335x-boneblack.dtb",
			"extlinux",
		}
	}

	size = 16M
}

image data.ext4 {
	ext4 {
		label = "data"
	}
	size = 64M
	empty = true
}

image sdcard.img {
	hdimage {
	}

	partition u-boot {
		partition-type = 0xC
		bootable = "true"
		image = "boot.vfat"
	}

	partition rootfs {
		partition-type = 0x83
		image = "rootfs.squashfs"
		size = 128M
	}

	partition data {
		partition-type = 0x83
		image = "data.ext4"
	}
}
```

`empty = true`는 빈 파일시스템을 만들라는 뜻입니다. 결과는 이렇게 생깁니다.

![SD 카드 이미지는 FAT 16 MB boot, squashfs 128 MB rootfs, 빈 ext4 64 MB data 세 파티션이다. boot에는 MLO, u-boot.img, zImage, am335x-boneblack.dtb, extlinux 폴더가 들어간다](/images/blog/buildroot/diagrams/chapter10-sd-layout.svg)

## Step 7: 빌드

저장한 defconfig로 처음부터 빌드합니다.

```bash
make O=$HOME/out-bbb acme_bbb_defconfig
make O=$HOME/out-bbb
```

arm64 VM(vCPU 10개, RAM 12 GB)에서 41분 6초가 걸렸고, 그중 다운로드가 1,134초였습니다. 다운로드를 빼면 커널이 539초로 가장 길었습니다. 이 시간과 아래 크기는 앞선 빌드의 기록입니다. 그때는 boot 파티션에 `uEnv.txt`를 넣었고, 설정 몇 줄과 LED 패키지의 컴파일 방법이 달랐습니다.

| 파일 | 크기(바이트) | 가는 곳 |
|---|---:|---|
| `MLO` | 110,524 | boot |
| `u-boot.img` | 1,564,932 | boot |
| `zImage` | 7,633,984 | boot |
| `am335x-boneblack.dtb` | 70,448 | boot |
| `rootfs.squashfs` | 10,219,520 | 2번 파티션 |
| `sdcard.img` | 218,104,320 | SD 카드 전체 |

패키지가 보드용으로 컴파일됐는지도 봅니다.

```bash
file $HOME/out-bbb/target/usr/sbin/led-blink
```

`ELF 32-bit`와 `ARM`이 보여야 합니다. `x86-64`나 `aarch64`가 보이면 `.mk`가 PC의 컴파일러를 쓴 것입니다.

이 빌드에서는 `am33x-cm3` 패키지를 `git.ti.com`에서 받다가 멈춘 일도 있었습니다. Buildroot는 원래 주소가 실패하면 백업 서버 `sources.buildroot.net`에서 다시 받지만, 실패하지 않고 멈춰 있으면 넘어가지 못합니다. 이때는 백업 서버의 같은 파일을 `dl/am33x-cm3/`에 직접 넣습니다. 이 파일도 hash 검사를 거칩니다.

## Step 8: 굽기 전에 검사하기

이제 처음의 질문으로 돌아갑니다. `genimage`는 `files`에 적힌 파일이 없으면 멈추지만, **부팅에 필요한데 적지 않은 파일은 알려 주지 않습니다.** 그래서 부팅 순서를 그대로 따라가며 완성된 이미지를 읽는 검사를 만듭니다. `board/acme/bbb/check-boot.py`입니다.

```python
#!/usr/bin/env python3
"""usage: check-boot.py sdcard.img   (needs mcopy from host/bin in PATH)"""
import struct, subprocess, sys

img = sys.argv[1]
disk = open(img, "rb")
bad = 0

def check(ok, text):
    global bad
    bad += not ok
    print("ok   " if ok else "FAIL ", text)

def read_fat(path):
    r = subprocess.run(["mcopy", "-n", "-i", f"{img}@@{start[1] * 512}",
                        "::" + path, "-"], capture_output=True)
    return r.stdout if r.returncode == 0 else b""

# MBR: four 16-byte entries at 446: flag at 0, type at 4, start sector at 8
mbr = disk.read(512)
part = {n + 1: mbr[446 + 16 * n:462 + 16 * n] for n in range(4)}
start = {n: struct.unpack_from("<I", p, 8)[0] for n, p in part.items()}
active = [n for n, p in part.items() if p[0] == 0x80]
check(active == [1] and part[1][4] in (1, 4, 6, 0xB, 0xC, 0xE),
      f"partition 1: active FAT (active {active}, type {part[1][4]:#x})")

for name in ("/MLO", "/u-boot.img"):
    check(read_fat(name), name)

conf = read_fat("/extlinux/extlinux.conf").decode()
check(conf, "/extlinux/extlinux.conf")
entry = dict(l.split(None, 1) for l in conf.splitlines() if len(l.split()) > 1)
for key in ("kernel", "fdt"):
    path = entry.get(key, "").strip()
    check(path and read_fat(path), f"{key}: {path or 'not set'}")

args = dict(a.partition("=")[::2] for a in entry.get("append", "").split())
root, fs = args.get("root", ""), args.get("rootfstype", "")
magic = {"squashfs": (0, b"hsqs"), "ext4": (1080, b"\x53\xef")}
n = next((i for i in start if root == f"/dev/mmcblk0p{i}"), 0)
ok = bool(n and start[n] and fs in magic)
if ok:
    disk.seek(start[n] * 512 + magic[fs][0])
    ok = disk.read(len(magic[fs][1])) == magic[fs][1]
check(ok, f"root: {root or 'not set'} holds {fs or 'unknown'}")
sys.exit(bad > 0)
```

ROM은 부팅 표시가 켜진 FAT 파티션이 정확히 하나일 때만 `MLO`를 찾습니다([AM335x TRM](https://www.ti.com/lit/pdf/spruh73) 26.1.8.5). 그래서 파티션 표부터 봅니다. 그다음 `extlinux.conf`에 적힌 이름을 꺼내, 그 파일이 정말 boot 파티션에 있는지 봅니다. 루트로 적은 파티션에는 적어 둔 종류의 파일시스템이 있는지도 첫 바이트로 확인합니다. `mcopy`는 Buildroot가 `host/bin/`에 만들어 둔 것을 씁니다.

```bash
cd $HOME/out-bbb
PATH="$PWD/host/bin:$PATH" python3 $HOME/work/br2-acme/board/acme/bbb/check-boot.py images/sdcard.img
```

```text
ok    partition 1: active FAT (active [1], type 0xc)
ok    /MLO
ok    /u-boot.img
ok    /extlinux/extlinux.conf
ok    kernel: /zImage
ok    fdt: /am335x-boneblack.dtb
ok    root: /dev/mmcblk0p2 holds squashfs
```

`extlinux` 대신 `uEnv.txt`를 넣은 처음의 이미지에서는 이렇게 나옵니다. `genimage`는 이때도 성공했습니다.

```text
ok    partition 1: active FAT (active [1], type 0xc)
ok    /MLO
ok    /u-boot.img
FAIL  /extlinux/extlinux.conf
FAIL  kernel: not set
FAIL  fdt: not set
FAIL  root: not set holds unknown
```

두 출력은 Step 6의 `genimage.cfg`와 `genimage` 19로 만든 이미지에서 얻었습니다. 커널과 rootfs 자리에는 위 표와 크기가 같은 임의 데이터를 넣고 squashfs의 첫 네 바이트만 맞췄습니다. DTB를 빼거나 비웠을 때, 루트를 3번 파티션으로 잘못 적었을 때, 부팅 표시를 빼거나 파티션 종류를 `0x83`으로 바꿨을 때도 `FAIL`이 나왔습니다. 검사하는 것은 파일이 제자리에 있는지까지입니다. 커널이 squashfs를 지원하는지, DTB의 내용이 보드와 맞는지, `extlinux.conf`에 `label` 줄이 있는지, `console=`의 이름이 맞는지는 알 수 없습니다. 커널 쪽은 빌드한 설정에서 따로 봅니다.

```bash
grep -E 'CONFIG_(SQUASHFS(_ZSTD)?|OVERLAY_FS)=' build/linux-6.18.1/.config
host/bin/unsquashfs -l images/rootfs.squashfs | grep -E 'led-blink|etc/hostname'
```

첫 명령은 `=y` 세 줄, 둘째 명령은 `usr/sbin/led-blink`, `S99led-blink`, `etc/hostname` 세 줄을 보여야 합니다. 빌드할 때마다 이런 검사를 자동으로 돌리는 방법은 [Ch 15](/blog/embedded/buildroot/chapter15-post-build-deep#완성된-이미지를-빌드-끝에서-검사하기)에 있습니다.

## Step 9: SD 카드에 굽기

> ⚠️ 다음 `dd`는 지정한 장치를 처음부터 덮어씁니다. 이름을 틀리면 PC의 디스크가 지워지고 되돌릴 수 없습니다. 아래 확인을 건너뛰지 않습니다.

카드를 꽂기 전과 꽂은 뒤에 같은 명령을 실행해 **새로 나타난 장치**를 찾습니다.

```bash
lsblk -o NAME,SIZE,MODEL,TRAN,MOUNTPOINTS
```

이름을 변수에 넣고, 쓰기 직전에 한 번 더 봅니다. `sdX`를 방금 찾은 이름으로 바꿉니다. `sdX1` 같은 파티션이 아니라 장치 전체의 이름입니다. 카드 리더가 `mmcblk0`으로 잡히는 PC도 있습니다.

```bash
DEV=/dev/sdX
lsblk -o NAME,SIZE,MODEL,TRAN,MOUNTPOINTS "$DEV"
```

크기와 모델이 카드와 맞아야 합니다. 이미지가 약 208 MiB이므로 카드는 그보다 커야 합니다. `MOUNTPOINTS`에 `/`, `/boot`, `/home`이 보이면 PC의 디스크이므로 멈춥니다. 카드의 파티션이 자동으로 연결돼 있으면 `sudo umount`로 하나씩 풉니다. 그다음에 굽습니다.

```bash
sudo dd if=$HOME/out-bbb/images/sdcard.img of="$DEV" bs=4M conv=fsync status=progress
```

카드를 빼기 전에 PC에 남은 캐시를 비우고, 카드에서 다시 읽어 비교합니다. 아무것도 출력되지 않으면 같은 것입니다.

```bash
sudo blockdev --flushbufs "$DEV"
sudo cmp -n "$(stat -c %s $HOME/out-bbb/images/sdcard.img)" $HOME/out-bbb/images/sdcard.img "$DEV"
```

카드의 파티션이 자동으로 연결되는 PC에서는 연결된 것만으로 boot와 data 파티션의 몇 바이트가 바뀌어 `differ`가 나올 수 있습니다. 이때는 자동 연결을 끄고 다시 굽습니다.

## Step 10: 콘솔을 연결하고 켜기

이 보드에는 화면보다 시리얼 콘솔이 먼저 필요합니다. [보드 매뉴얼](https://docs.beagleboard.org/boards/beaglebone/black/ch07.html)에 따르면 시리얼 헤더 J1의 1번은 접지(GND), 4번은 보드의 수신(RX), 5번은 송신(TX)입니다. 어댑터의 TX를 4번에, RX를 5번에 잇습니다.

> ⚠️ 신호는 3.3 V입니다. 5 V로 신호를 내는 어댑터를 연결하면 보드가 망가질 수 있습니다.

```bash
picocom -b 115200 /dev/ttyUSB0
```

이 보드는 기본으로 eMMC를 먼저 봅니다. SD 카드로 부팅하려면 **Boot 버튼(S2)을 누른 채 전원을 넣습니다.** 버튼을 누르지 않으면 eMMC의 U-Boot가 먼저 실행될 수 있습니다. 어느 쪽인지는 첫 줄로 구별합니다. 이 장의 이미지라면 `U-Boot SPL 2026.01`로 시작합니다.

## 멈춘 곳 찾기

콘솔에 어느 줄까지 나왔는지가 멈춘 단계를 알려 줍니다. U-Boot는 실패하면 다음 장치로 넘어가므로, 마지막 줄이 아니라 **`mmc 0`을 읽는 부분**을 봅니다.

| 콘솔에 보인 것 | 뜻 | 볼 곳 |
|---|---|---|
| `CCCC…`만 나옴 | ROM이 카드에서 `MLO`를 찾지 못하고 시리얼 부팅으로 넘어감. 콘솔 연결은 정상 | 카드 비교(`cmp`), 부팅 표시가 켜진 FAT 파티션, `MLO` |
| 아무것도 없음 | 콘솔 연결 문제이거나, `C`가 나온 몇 초를 놓침 | 배선, 속도. 콘솔을 먼저 열고 전원을 다시 켬 |
| 다른 버전의 `U-Boot SPL` | eMMC의 U-Boot가 실행됨 | 전원을 끄고 Boot 버튼을 누른 채 다시 켬 |
| `U-Boot SPL 2026.01` 뒤에 `SPL: failed to boot from all boot devices` | `u-boot.img`를 읽지 못함 | boot 파티션의 `/u-boot.img` |
| `Scanning mmc 0:1...` 뒤에 `Found`가 없음 | 설정 파일이 없음 | `extlinux/extlinux.conf`의 위치와 이름 |
| `Skipping acme-bbb for failure retrieving …` | 설정 파일은 읽었지만 커널이나 DTB가 없음 | 바로 위 `Retrieving file:`에 나온 이름 |
| `Starting kernel ...` | U-Boot는 끝남. 커널이 멈췄거나 콘솔 이름이 틀림 | `console=ttyS0`, DTB가 이 보드용인지 |
| `Unable to mount root fs` | 커널은 돌지만 루트가 없음 | `root=`의 파티션 번호, 커널의 squashfs 설정 |
| `acme-bbb login:` | 부팅 성공 | LED `usr2`가 깜박이는지 |

로그인 이름은 `root`이고 비밀번호는 없습니다. 시험할 때만 쓸 설정이므로, 제품에서는 `BR2_TARGET_GENERIC_ROOT_PASSWD`를 정하거나 비밀번호 로그인을 막습니다. LED가 깜박이지 않으면 `/usr/sbin/led-blink`를 직접 실행해 오류를 봅니다. 파일이 없다고 나오면 LED 드라이버 모듈이 올라왔는지 `lsmod | grep leds_gpio`로 확인합니다.

## 정리

- 부팅은 ROM, `MLO`, U-Boot, 커널이 정해진 이름을 차례로 찾는 일입니다. 다른 보드로 옮길 때도 "누가 무슨 이름을 찾나"부터 적습니다.
- U-Boot가 읽는 설정 파일은 버전에 따라 바뀝니다. 예제를 가져올 때는 그 예제의 U-Boot 버전을 함께 봅니다. 보드에서는 `printenv bootcmd boot_targets`로 확인합니다.
- `genimage`의 성공은 적은 파일이 들어갔다는 뜻일 뿐입니다. 필요한 파일이 있는지는 완성된 이미지를 읽어 검사합니다.
- 굽기 전에는 새로 나타난 장치의 크기와 모델을, 구운 뒤에는 `cmp`로 내용을 확인합니다.

## 다음 장 예고

arm64 PC에서 toolchain이 말없이 바뀌었습니다. [Ch 11](/blog/embedded/buildroot/chapter11-toolchain)에서는 toolchain이 바뀌면 이미지의 무엇이 달라지는지, 어떤 것을 골라야 하는지 봅니다.

## 관련 항목

- [Ch 13: U-Boot 통합](/blog/embedded/buildroot/chapter13-uboot-integration) — 이 이미지의 U-Boot 설정을 바꾸고 Linux에서 환경 변수를 읽고 쓰는 법
- [BSP Ch 17: 이미지 패키징](/blog/embedded/bsp/chapter17-image-packaging) — 파티션이 겹치지 않게 배치하고, 장치 이름 대신 PARTUUID로 루트를 지정하는 법
- [BeagleBone Black 매뉴얼: 부팅 순서](https://docs.beagleboard.org/boards/beaglebone/black/ch06.html) — eMMC와 SD 카드, Boot 버튼
- [Buildroot 2026.02.3의 beaglebone 보드 파일](https://gitlab.com/buildroot.org/buildroot/-/tree/2026.02.3/board/beagleboard/beaglebone) — 출발점으로 쓴 원본
