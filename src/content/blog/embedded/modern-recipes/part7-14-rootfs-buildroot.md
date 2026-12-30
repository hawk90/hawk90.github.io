---
title: "루트 파일시스템 구축 — Buildroot 기초·Package·Toolchain"
slug: "embedded/modern-recipes/part7-14-rootfs-buildroot"
date: 2026-04-16T09:13:00
description: "Buildroot로 내 프로그램이 부팅할 때 저절로 도는 작은 rootfs를 만듭니다. 코드를 고치고 make를 했는데 보드에서는 옛 프로그램이 돌 때, 변경이 어느 단계에서 멈췄는지 찾는 스크립트도 만듭니다."
series: "Modern Embedded Recipes"
seriesOrder: 88
tags: [recipes, linux, buildroot, rootfs]
topics: ["embedded"]
---

## 한 줄 요약

> **Buildroot의 `make`는 내 소스가 바뀌었는지 보지 않습니다.** 코드를 고쳤으면 `make myapp-rebuild`로 그 프로그램을 다시 만들고, 이어서 `make`로 이미지를 다시 만듭니다.

## 어떤 상황에서 쓰나

커널은 부팅하는데 그다음이 없습니다. 셸과 C 라이브러리, 그리고 내 프로그램이 든 파일 묶음이 있어야 합니다. 이것을 rootfs(root filesystem)라고 하고, 커널이 부팅 끝에 `/`로 붙입니다. Buildroot는 크로스 컴파일러부터 커널, rootfs 이미지까지 `make` 한 번으로 만들어 줍니다.

첫 이미지는 금방 만듭니다. 막히는 것은 그다음 날입니다. `myapp.c`의 문장 하나를 고치고 `make`를 했습니다. 오류는 없고, 이미지 파일의 시각도 방금입니다. 그런데 부팅하면 **어제 문장이 그대로 나옵니다.**

이 글은 프로그램 `myapp`이 부팅할 때 저절로 도는 이미지를 만든 다음, 이 문제를 풉니다. 여러 보드와 팀이 함께 쓰는 구성은 [Buildroot Ch 6](/blog/embedded/buildroot/chapter06-br2-external)에서 다룹니다.

## 고친 것이 보드에 닿기까지

![소스 myapp.c가 output/build와 output/target을 거쳐 rootfs.ext2 이미지가 되고 보드로 간다. 소스에서 output/target까지는 make myapp-rebuild가, overlay와 post-build를 output/target에 넣고 이미지를 만드는 일은 make가 한다](/images/blog/modern-recipes/diagrams/part7-14-change-path.svg)

내 프로그램은 네 곳을 거칩니다. 소스는 `output/build/`로 복사되어 컴파일되고, 결과가 `output/target/`에 설치됩니다. `output/target/`은 rootfs가 될 파일을 모아 둔 폴더입니다. 이것을 파일 하나로 묶은 것이 `rootfs.ext2`입니다.

Buildroot는 단계를 마칠 때마다 표시 파일(stamp)을 남기고, 표시가 있으면 건너뜁니다. 소스가 표시보다 새것인지는 비교하지 않습니다. 그래서 그냥 `make`를 하면 소스에서 `output/target/`까지는 건너뛰고, 마지막 이미지 만들기만 다시 합니다. 이미지는 새것인데 프로그램은 어제 것인 이유입니다.

반대로 `make myapp-rebuild`는 `output/target/`에서 멈춥니다. [매뉴얼](https://github.com/buildroot/buildroot/blob/2026.08/docs/manual/rebuilding-packages.adoc#L121-L125)에도 이미지는 다시 만들지 않는다고 적혀 있습니다. **둘을 차례로 해야 끝까지 갑니다.**

| 고친 것 | 칠 명령 |
|---|---|
| `myapp`의 소스, `myapp.mk`의 설치 명령 | `make myapp-rebuild && make` |
| `myapp.mk`의 빌드 명령(컴파일 옵션 등) | `make myapp-dirclean && make` |
| menuconfig에서 이미 빌드한 패키지의 옵션 | `make <패키지>-reconfigure && make` |
| overlay의 파일, post-build 스크립트 | `make` |
| menuconfig에서 새 패키지를 켬 | `make` |
| 패키지를 끔, 컴파일러나 C 라이브러리를 바꿈 | `make clean` 뒤 `make` |

컴파일 옵션만 바꾸면 `myapp.c`는 그대로입니다. `-rebuild`가 부른 `make`는 할 일이 없다고 보고 옛 실행 파일을 남깁니다. 그래서 폴더를 지우고 다시 빌드합니다.

새 패키지를 켤 때는 예외가 있습니다. 새로 켠 것이 라이브러리이고, 이미 빌드한 다른 패키지가 그것을 골라 쓸 수 있다면 그 패키지도 `-reconfigure`합니다. 패키지를 껐을 때 `make clean`까지 하는 것은 Buildroot가 어느 패키지가 무엇을 설치했는지 기억하지 않기 때문입니다. 끈 패키지의 파일은 `output/target/`에 남습니다.

overlay에서 지우거나 이름을 바꾼 파일도 `output/target/`에 남습니다. `S99myapp`의 이름을 바꾸면 옛 스크립트와 새 스크립트가 둘 다 실행됩니다. 옛 파일을 `output/target/`에서 직접 지우고 `make`합니다.

## 만들기

아래는 Buildroot 2026.08의 QEMU 보드 설정에 세 가지를 더해 빌드하고 부팅한 것입니다. 2026.08의 지원은 [2026년 12월에 끝나므로](https://buildroot.org/download.html) 새로 시작한다면 2026.11처럼 지원 중인 버전을 받습니다. 빌드는 Debian 13.7 arm64 VM(CPU 6개, RAM 8 GB)에서 했습니다.

경로의 `/root`는 한 번 쓰고 버리는 VM이라서 나온 것입니다. 매뉴얼은 **일반 사용자로 빌드하라**고 권합니다. 패키지의 설치 스크립트가 잘못되어도 PC의 파일을 건드리지 못하게 하기 위해서입니다.

### 1. 프로그램을 패키지로 — `myapp`

한 줄을 찍고 끝나는 프로그램과 그 `Makefile`입니다. 컴파일러 이름 `CC`는 Buildroot가 넘겨 줍니다.

```c
/* /root/myapp-src/myapp.c */
#include <stdio.h>
int main(void) { puts("myapp: hello from a Buildroot package"); return 0; }
```

```makefile
# /root/myapp-src/Makefile
myapp: myapp.c
	$(CC) $(CFLAGS) -o $@ $<
```

패키지는 파일 두 개입니다. `Config.in`은 메뉴에 보일 항목이고, `myapp.mk`는 만드는 방법입니다.

```text
# package/myapp/Config.in
config BR2_PACKAGE_MYAPP
	bool "myapp"
	help
	  My custom application.
```

```makefile
# package/myapp/myapp.mk
MYAPP_VERSION = 1.0
MYAPP_SITE = /root/myapp-src
MYAPP_SITE_METHOD = local
MYAPP_LICENSE = MIT

define MYAPP_BUILD_CMDS
	$(MAKE) CC="$(TARGET_CC)" -C $(@D)
endef

define MYAPP_INSTALL_TARGET_CMDS
	$(INSTALL) -D -m 0755 $(@D)/myapp $(TARGET_DIR)/usr/bin/myapp
endef

$(eval $(generic-package))
```

`SITE_METHOD = local`은 인터넷에서 받지 않고 내 폴더에서 복사하라는 뜻입니다. `$(@D)`는 복사된 빌드 폴더, `$(TARGET_DIR)`은 `output/target`입니다. 메뉴에 나타나게 하려면 본체의 `package/Config.in`에도 한 줄을 넣습니다.

```text
menu "Miscellaneous"
	source "package/myapp/Config.in"
```

### 2. 부팅할 때 실행 — overlay와 post-build

이미지에 파일을 그대로 넣고 싶으면 overlay에 둡니다. overlay는 rootfs와 같은 모양으로 만든 폴더이고, `make`가 `output/target/` 위에 덮어 복사합니다. 복사로 안 되는 일은 그 뒤에 도는 post-build 스크립트가 합니다. 첫 인자 `$1`로 `output/target`의 경로를 받습니다. 파일은 두 개입니다.

```text
board/vendor/myboard/
├── overlay/etc/init.d/S99myapp     # mode 644 in the source tree
└── post-build.sh                   # mode 755
```

`S99myapp`은 부팅할 때 `myapp`을 실행합니다.

```sh
#!/bin/sh
# board/vendor/myboard/overlay/etc/init.d/S99myapp
case "$1" in
  start) /usr/bin/myapp; cat /etc/board_info ;;
esac
```

`post-build.sh`는 보드 이름을 적은 파일을 만들고, `S99myapp`에 실행 권한을 줍니다.

```sh
#!/bin/sh
# board/vendor/myboard/post-build.sh
TARGET_DIR=$1
echo "myboard v1.0" > $TARGET_DIR/etc/board_info
chmod 755 $TARGET_DIR/etc/init.d/S99myapp
```

기본 init인 BusyBox는 부팅할 때 `/etc/init.d/`에서 `S`와 숫자로 시작하는 스크립트를 번호 순서로 실행합니다.

### 3. 설정하고 빌드

`menuconfig`에서 바꾼 것은 넷입니다. Target packages → Miscellaneous에서 `myapp`을 켰습니다. System configuration의 `Root filesystem overlay directories`에 `board/vendor/myboard/overlay`를, `Custom scripts to run before creating filesystem images`에 `board/vendor/myboard/post-build.sh`를 적었습니다. 부팅은 Mac의 QEMU로 하므로 Host utilities에서 host qemu를 껐습니다.

```bash
make qemu_aarch64_virt_defconfig
make menuconfig
make savedefconfig BR2_DEFCONFIG=configs/myboard_defconfig
```

마지막 줄은 기본값과 다른 것만 골라 19줄짜리 파일로 남깁니다. 이 파일과 위의 폴더들을 커밋하면 다른 사람도 `make myboard_defconfig && make`로 같은 설정에서 시작합니다. 다른 폴더에서 이 파일로 만든 `.config`를 견줘 보니 `BR2_DEFCONFIG`의 경로 한 줄만 달랐습니다. `myapp`의 소스는 이 트리 밖(`MYAPP_SITE`)에 있으므로 따로 관리합니다.

<details>
<summary>myboard_defconfig 전문</summary>

```text
$ cat configs/myboard_defconfig
BR2_aarch64=y
BR2_PACKAGE_HOST_LINUX_HEADERS_CUSTOM_6_18=y
BR2_GLOBAL_PATCH_DIR="board/qemu/patches"
BR2_DOWNLOAD_FORCE_CHECK_HASHES=y
BR2_SYSTEM_DHCP="eth0"
BR2_ROOTFS_OVERLAY="board/vendor/myboard/overlay"
BR2_ROOTFS_POST_BUILD_SCRIPT="board/vendor/myboard/post-build.sh"
BR2_ROOTFS_POST_IMAGE_SCRIPT="board/qemu/post-image.sh"
BR2_ROOTFS_POST_SCRIPT_ARGS="$(BR2_DEFCONFIG)"
BR2_LINUX_KERNEL=y
BR2_LINUX_KERNEL_CUSTOM_VERSION=y
BR2_LINUX_KERNEL_CUSTOM_VERSION_VALUE="6.18.7"
BR2_LINUX_KERNEL_USE_CUSTOM_CONFIG=y
BR2_LINUX_KERNEL_CUSTOM_CONFIG_FILE="board/qemu/aarch64-virt/linux.config"
BR2_LINUX_KERNEL_NEEDS_HOST_OPENSSL=y
BR2_PACKAGE_MYAPP=y
BR2_TARGET_ROOTFS_EXT2=y
BR2_TARGET_ROOTFS_EXT2_4=y
# BR2_TARGET_ROOTFS_TAR is not set
```

</details>

```text
$ time make
>>> host-skeleton  Extracting
...
>>>   Copying overlay board/vendor/myboard/overlay
>>>   Executing post-build script board/vendor/myboard/post-build.sh
...
>>>   Generating root filesystems common tables
...
>>>   Generating filesystem image rootfs.ext2
...
>>>   Executing post-image script board/qemu/post-image.sh
...
real	27m54.999s
user	76m27.831s
sys	5m51.190s
$ ls -l output/images/
-rw-r--r-- 1 root root 13302272 Nov 16 15:21 Image
-rw-r--r-- 1 root root 62914560 Nov 16 15:21 rootfs.ext2
lrwxrwxrwx 1 root root       11 Nov 16 15:21 rootfs.ext4 -> rootfs.ext2
-rwxr-xr-x 1 root root      809 Nov 16 15:21 start-qemu.sh
```

순서를 봅니다. overlay를 복사하고, post-build를 부르고, 그다음 이미지를 만듭니다. 같은 파일을 패키지와 overlay가 모두 넣으면 나중에 복사하는 overlay가 이깁니다.

### 4. 부팅해서 확인

만들어진 `Image`와 `rootfs.ext2`를 Mac으로 가져와 띄웁니다.

```bash
qemu-system-aarch64 -M virt -cpu cortex-a53 -nographic -smp 1 -kernel Image \
  -append "rootwait root=/dev/vda console=ttyAMA0" \
  -netdev user,id=eth0 -device virtio-net-device,netdev=eth0 \
  -drive file=rootfs.ext2,if=none,format=raw,id=hd0 -device virtio-blk-device,drive=hd0
```

```text
Linux version 6.18.7 (root@localhost) (aarch64-buildroot-linux-gnu-gcc.br_real (Buildroot 2026.08-dirty) 15.3.0, GNU ld (GNU Binutils) 2.45.1) #1 SMP Mon Nov 16 15:21:33 UTC 2026
...
Run /sbin/init as init process
...
Starting crond: OK
myapp: hello from a Buildroot package
myboard v1.0

Welcome to Buildroot
buildroot login: root
# ls -l /usr/bin/myapp /etc/init.d/S99myapp /etc/board_info
-rw-r--r--    1 root     root            13 Nov 16 15:21 /etc/board_info
-rwxr-xr-x    1 root     root            76 Nov 16 14:52 /etc/init.d/S99myapp
-rwxr-xr-x    1 root     root          5920 Nov 16 15:21 /usr/bin/myapp
# cat /proc/1/comm
init
# ls /etc/init.d
S01seedrng  S02klogd    S11modules  S50crond    rcK
S01syslogd  S02sysctl   S40network  S99myapp    rcS
# df -h /
Filesystem                Size      Used Available Use% Mounted on
/dev/root                51.1M      4.3M     42.6M   9% /
# free -m
              total        used        free      shared  buff/cache   available
Mem:            112          10          98           0           4          98
Swap:             0           0           0
```

셋 다 들어갔습니다. `myapp`의 문장은 패키지가, 그것을 실행한 `S99myapp`은 overlay가, `myboard v1.0`은 post-build가 넣은 것입니다.

## 고쳤는데 그대로일 때

이제 어제 문장이 나오는 문제를 풉니다. 새 코드에만 있는 문장 하나를 정해, 네 곳을 앞에서부터 뒤집니다. 계산식만 고쳐서 새 문장이 없다면 `puts("myapp build 2")`처럼 찍는 문장을 하나 넣고 고칠 때마다 숫자를 바꿉니다. 처음으로 없는 곳이 멈춘 자리입니다.

```sh title="where.sh"
#!/bin/sh
# where.sh - how far has my change travelled? run in the Buildroot tree
# usage: where.sh TEXT SOURCE-FILE BUILT-FILE TARGET-PATH
#   TEXT  a string that only the new program contains
OUT=${O:-output}
IMG=$OUT/images/rootfs.ext2
[ $# -eq 4 ] || { echo "usage: $0 TEXT SOURCE-FILE BUILT-FILE TARGET-PATH" >&2; exit 2; }

look() {        # stage, file, what to do when the text is missing
	if [ ! -s "$2" ]; then echo "$1: missing -> $3"; exit 1; fi
	if grep -aqF -- "$TEXT" "$2"; then echo "$1: new"; return; fi
	echo "$1: OLD -> $3"
	exit 1
}

TEXT=$1
[ -n "$TEXT" ] && [ -x "$OUT/host/sbin/debugfs" ] ||
	{ echo "empty TEXT, or no debugfs in $OUT/host/sbin" >&2; exit 2; }
tmp=$(mktemp) || exit 2
trap 'rm -f "$tmp"' EXIT
"$OUT/host/sbin/debugfs" -R "cat $4" "$IMG" > "$tmp" 2>/dev/null

look source "$2" "save the file, or check the text"
look build "$OUT/build/$3" "make <package>-rebuild"
look target "$OUT/target$4" "make <package>-reinstall, then check the install path"
look image "$tmp" "make"
echo "image is new: is this the image you booted?"
```

`myapp.c`의 문장을 `myapp: hello v2`로 고쳤다면 이렇게 부릅니다. 셋째 인자는 `output/build/` 아래의 경로입니다.

```bash
sh where.sh "hello v2" /root/myapp-src/myapp.c myapp-1.0/myapp /usr/bin/myapp
```

소스만 고치고 `make`만 했을 때의 답입니다.

```text
source: new
build: OLD -> make <package>-rebuild
```

`make myapp-rebuild`까지만 했다면 한 단계 더 갑니다.

```text
source: new
build: new
target: new
image: OLD -> make
```

이 스크립트는 같은 모양으로 만든 폴더와 작은 ext4 이미지로 단계마다 시험했고, 위의 28분짜리 빌드에서 돌린 것은 아닙니다. 파일의 해시를 비교하지 않는 데는 이유가 있습니다. 이미지를 만들기 직전에 디버그 정보를 떼어 내므로(strip) `output/build`와 `output/target`의 파일은 같은 프로그램이라도 다를 수 있습니다.

스크립트의 답과 다르게 보이면 셋을 확인합니다.

- **네 곳이 모두 새것인데 보드만 옛것**: 다른 이미지로 부팅했습니다. QEMU라면 `file=`의 경로를, 보드라면 새로 구웠는지를 봅니다.
- **두 명령을 모두 했는데 `target`이나 `image`만 옛것**: overlay에 같은 이름의 옛 파일이 있는지 찾습니다.
- **`BR2_PER_PACKAGE_DIRECTORIES`를 켰는데 `target`이 옛것**: 이 옵션에서는 `output/target`이 `make` 때 채워집니다. `make`부터 합니다.

두 명령에 걸린 시간은 이렇습니다. `myapp.c`를 `touch`한 뒤에 쟀습니다.

| 명령 | 시간 | 한 일 |
|---|---:|---|
| `make myapp-rebuild` | 6.6초 | 소스 복사, 컴파일, `output/target`에 설치 |
| 이어서 `make` | 6.8초 | overlay, post-build, 이미지 |

고칠 때마다 28분을 기다릴 필요가 없습니다. 보드에 SSH 서버를 켜 두었다면 `output/target/usr/bin/myapp`만 `scp`로 보드에 복사해 시험하고, 다 고친 뒤에 이미지를 만듭니다.

## 부팅 스크립트에서 자주 막히는 곳

### 로그인 화면이 나오지 않습니다

위의 `myapp`은 한 줄을 찍고 끝납니다. 실제 프로그램은 대개 끝나지 않습니다. 시작 스크립트는 하나가 끝나야 다음으로 넘어가고, 로그인 화면은 모두 끝난 뒤에 나옵니다. 그래서 끝나지 않는 프로그램을 그대로 적으면 **부팅이 거기서 멈춘 것처럼 보입니다.** 뒤에서 돌게 합니다.

```sh title="board/vendor/myboard/overlay/etc/init.d/S99myapp"
#!/bin/sh
PIDFILE=/var/run/myapp.pid
case "$1" in
  start) start-stop-daemon --start --background --make-pidfile \
           --pidfile "$PIDFILE" --exec /usr/bin/myapp ;;
  stop)  start-stop-daemon --stop --pidfile "$PIDFILE" --exec /usr/bin/myapp
         rm -f "$PIDFILE" ;;
esac
```

Buildroot가 `crond`를 띄우는 `S50crond`와 같은 방식입니다. `--background`가 뒤로 보내고, 번호를 적은 파일 덕분에 `stop`이 어느 프로세스를 끝낼지 압니다. 이때 프로그램의 출력은 `/dev/null`로 갑니다. 콘솔에 문장이 나오지 않아도 정상이니 `ps`로 확인합니다. 출력을 보려면 `--exec` 앞에 `--output /dev/console`을 넣습니다. 이 스크립트는 문법만 확인했습니다. 프로그램이 죽었을 때 다시 띄우는 일은 하지 않으므로, 필요하면 BusyBox의 `/etc/inittab`에 `respawn`으로 적습니다.

### `Permission denied`

스크립트에 실행 권한이 없는 경우입니다. Buildroot는 overlay를 복사할 때 **원본에 실행 권한이 있어야만** 실행 권한을 줍니다([`system.mk`](https://github.com/buildroot/buildroot/blob/2026.08/system/system.mk#L64-L68)의 `--chmod=u=rwX,go=rX`). 같은 옵션으로 복사해 보면 이렇습니다.

```text
$ chmod 644 s/a; chmod 755 s/b
$ rsync -a --ignore-times --chmod=u=rwX,go=rX s/ d/; ls -l d
total 8
-rw-r--r-- 1 root root 1 Nov 16 15:23 a
-rwxr-xr-x 1 root root 1 Nov 16 15:23 b
```

위의 빌드에서는 일부러 권한 없이 두고 post-build의 `chmod 755`로 고쳤습니다. 보통은 원본에 `chmod +x`를 하고 커밋하는 편이 낫습니다. Git도 실행 권한은 기억합니다. 소유자나 `0600` 같은 권한은 이 방법으로 지정할 수 없어 [Buildroot Ch 7](/blog/embedded/buildroot/chapter07-board-customize)의 device table을 씁니다.

### `make`가 시작하자마자 멈춥니다

Debian을 새로 설치한 VM에서 처음 만난 오류입니다.

```text
You must install 'wget' on your build machine
You must install 'unzip' on your build machine
make: *** [support/dependencies/dependencies.mk:27: dependencies] Error 1
```

PC에 필요한 도구가 없다는 말입니다. 적힌 것을 설치하고 다시 `make`합니다.

## 시간과 디스크

처음 28분이 어디에 쓰였는지 알면 무엇을 줄일지 보입니다. `output/build/build-time.log`를 패키지별로 더한 값입니다.

| 만든 것 | 시간 |
|---|---:|
| CMake (PC에서 쓸 빌드 도구) | 450초 |
| glibc | 211초 |
| GCC (둘째 단계) | 196초 |
| GCC (첫 단계) | 176초 |
| 커널 | 128초 |
| BusyBox | 100초 |

glibc와 GCC를 합하면 10분 가까이 됩니다. 이 몫은 미리 만든 컴파일러를 받아 쓰면 줄지만, 켤 수 있는 패키지와 제품에 들어가는 glibc 버전도 함께 바뀝니다. 바꾸기 전에 [Buildroot Ch 11](/blog/embedded/buildroot/chapter11-toolchain)을 봅니다. 소스를 받는 데는 모두 581초가 걸렸고, 이것은 `dl/`을 지우지 않으면 다시 들지 않습니다.

| 폴더나 파일 | 크기 |
|---|---:|
| `output/build` | 11 GB |
| `dl/` | 1.1 GB |
| `output/host` | 607 MB |
| `rootfs.ext2` | 60 MB. 이 가운데 4.3 MB 사용 |
| 커널 `Image` | 12.7 MB |

보드에 들어가는 것은 아래 두 줄뿐이지만, 빌드하는 PC에는 13 GB쯤 필요합니다.

## 정하고 넘어갈 것

- **init**: 기본은 BusyBox입니다. 서비스가 몇 개뿐이고 순서만 맞으면 되면 그대로 둡니다. 서로 의존하는 서비스가 많거나 죽은 서비스를 관리해야 하면 systemd를 검토합니다.
- **C 라이브러리**: 기본은 glibc이고 uClibc-ng와 musl도 고를 수 있습니다. 바꾸면 전체를 다시 빌드하므로 초기에 정합니다.
- **두 번 빌드해 똑같은 이미지**가 필요하면 `BR2_REPRODUCIBLE`이 있습니다. 2026.08에서도 experimental이고 같은 출력 경로에서만 보장하려는 기능이라, 켠 뒤 두 이미지를 직접 견줘 봅니다.

## 정리

- 소스를 고치면 `make myapp-rebuild`와 `make`를 차례로 합니다. overlay만 고쳤으면 `make`면 됩니다.
- 보드가 옛것이면 소스, `output/build`, `output/target`, 이미지 순서로 새 문장을 찾습니다.
- 패키지를 끄거나 컴파일러를 바꿨으면 비우고 다시 만듭니다. 내보낼 이미지도 비운 상태에서 한 번 더 만듭니다.

## 다음 편

rootfs 안에서 프로그램이 돌기 시작했습니다. [8-01: 임베디드 동적 메모리](/blog/embedded/modern-recipes/part8-01-dynamic-memory)부터는 그 프로그램과 펌웨어가 쓰는 메모리를 다룹니다.

## 관련 항목

- [7-01: Linux 부팅 흐름](/blog/embedded/modern-recipes/part7-01-linux-boot-flow) — 커널이 rootfs를 찾아 `/sbin/init`을 실행하기까지
- [7-05: 커널 빌드](/blog/embedded/modern-recipes/part7-05-kernel-build) — 커널만 따로 고쳐 빌드할 때
- [Buildroot Ch 5: 패키지 시스템](/blog/embedded/buildroot/chapter05-package-system) — 패키지가 이미지에 아예 없을 때
- [Buildroot Ch 6: BR2_EXTERNAL](/blog/embedded/buildroot/chapter06-br2-external) — `package/`에 넣은 `myapp`을 회사 폴더로 옮기는 방법
- [Buildroot Ch 20: Yocto 마이그레이션](/blog/embedded/buildroot/chapter20-yocto-migration) — Yocto와의 개념 대응
