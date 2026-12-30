---
title: "Buildroot 보드 Customize — overlay·post-build·post-image 흐름"
slug: "embedded/buildroot/chapter07-board-customize"
date: 2026-05-19T09:07:00
description: "menuconfig에서 바꾼 호스트 이름이 이미지에 들어가지 않는 문제로 overlay, post-build, device table, post-image가 파일을 쓰는 순서를 배웁니다. 한 파일을 어느 단계가 건드리는지 찾는 스크립트와, 새 변경을 어디에 둘지 고르는 기준을 정리합니다."
series: "Buildroot Practical"
seriesOrder: 7
tags: [embedded, buildroot, overlay, post-build, post-image]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **같은 파일을 여러 단계가 쓰면 나중에 쓴 쪽이 이깁니다.** menuconfig의 설정보다 overlay가, overlay보다 post-build 스크립트가 나중입니다. 그래서 값을 고치기 전에 그 파일을 마지막으로 쓰는 곳부터 찾습니다.

## 어떤 문제를 푸는가

보드의 이름을 `edge-01`로 정하고 `make menuconfig`의 System configuration에서 System hostname을 바꿨습니다. 빌드는 오류 없이 끝났습니다. 그런데 이미지의 `/etc/hostname`에는 여전히 `edge-old`가 적혀 있습니다. `make clean` 뒤에 다시 빌드해도 같습니다.

원인은 [Ch 6](/blog/embedded/buildroot/chapter06-br2-external)에서 만든 것과 같은 overlay 폴더에 있었습니다. 누군가 전에 `etc/hostname`을 넣어 두었고, overlay는 menuconfig의 값을 쓴 **다음에** 복사됩니다.

이런 일은 호스트 이름에서만 생기지 않습니다. Buildroot에는 보드에 맞게 파일을 바꾸는 방법이 여럿 있고, 서로를 알려 주지 않습니다. 이 글은 이 파일 하나를 따라가며 **누가 언제 쓰는지, 새로 바꿀 것은 어디에 두어야 하는지**를 정리합니다. 기준은 Buildroot 2026.02.3입니다.

## 쓰는 순서

![루트 파일시스템을 쓰는 순서. 패키지, System configuration, overlay, post-build가 output/target을 고치고 device table과 post-fakeroot가 포맷별 복사본을 고친다. hostname은 edge-01, edge-old, edge-0042로 바뀌고 권한은 device table에서 600이 된다](/images/blog/buildroot/diagrams/chapter07-three-hooks.svg)

그림의 가운데 두 칸(주황)과 그 아래 두 칸(보라), 마지막 칸이 보드마다 직접 정하는 곳입니다. 모두 defconfig의 옵션으로 경로를 알려 줘야 실행됩니다.

| 단계 | 옵션 | 하는 일 | 스크립트의 첫 인자 |
|---|---|---|---|
| overlay | `BR2_ROOTFS_OVERLAY` | 폴더의 파일을 복사 | 해당 없음 |
| post-build | `BR2_ROOTFS_POST_BUILD_SCRIPT` | 스크립트로 수정, 삭제 | `output/target` |
| device table | `BR2_ROOTFS_DEVICE_TABLE` | 소유자와 권한을 지정 | 해당 없음 |
| post-fakeroot | `BR2_ROOTFS_POST_FAKEROOT_SCRIPT` | 이미지 포맷마다 복사본을 수정 | 그 포맷의 복사본 |
| post-image | `BR2_ROOTFS_POST_IMAGE_SCRIPT` | 완성된 이미지를 묶음 | `output/images` |

QEMU용 defconfig에 다섯 가지를 모두 넣고 빌드하면 로그에 이 순서가 나옵니다. 긴 경로는 줄였습니다.

```text
>>>   Copying overlay .../rootfs-overlay
>>>   Executing post-build script .../post-build.sh
>>>   Generating root filesystems common tables
>>>   Generating filesystem image rootfs.ext2
>>>   Executing fakeroot script .../post-fakeroot.sh
>>>   Generating filesystem image rootfs.tar
>>>   Executing fakeroot script .../post-fakeroot.sh
>>>   Executing post-image script board/qemu/post-image.sh
>>>   Executing post-image script .../post-image.sh
```

System configuration은 로그에 따로 나오지 않습니다. `Finalizing target directory` 줄 다음에, overlay를 복사하기 전에 끝납니다([`Makefile`](https://gitlab.com/buildroot.org/buildroot/-/blob/2026.02.3/Makefile#L755-832)). post-fakeroot는 만든 이미지가 ext2와 tar 두 개여서 두 번 실행됐습니다. device table은 그때마다 post-fakeroot 바로 앞에서 적용되지만 로그에는 나오지 않습니다.

### 겹치면 어떻게 되는지 확인하기

같은 `/etc/hostname`을 세 곳에 적고 빌드해 봤습니다. post-build는 파일에 적힌 번호로 이름을 만드는 실험용 스크립트입니다.

```bash title="post-build.sh"
#!/bin/sh
set -e
echo "edge-$(cat "$BR2_EXTERNAL_ACME_PATH/serial")" > "$TARGET_DIR/etc/hostname"
```

| 적은 곳 | `/etc/hostname` | `/etc/hosts`의 `127.0.1.1` |
|---|---|---|
| menuconfig만 | `edge-01` | `edge-01` |
| menuconfig, overlay | `edge-old` | `edge-01` |
| menuconfig, overlay, post-build | `edge-0042` | `edge-01` |

오른쪽 열이 이 방법의 부작용입니다. menuconfig의 호스트 이름은 [`/etc/hosts`에도 함께 적힙니다](https://gitlab.com/buildroot.org/buildroot/-/blob/2026.02.3/package/skeleton-init-common/skeleton-init-common.mk#L50-56). overlay나 post-build로 `/etc/hostname`만 바꾸면 두 파일의 이름이 달라집니다. **menuconfig에 옵션이 있는 값은 menuconfig에서 정하고, 겹치는 파일은 지우는 것이 답입니다.** 빌드할 때 정해지는데 옵션으로 줄 수 없는 값만 스크립트로 쓰고, 그때는 `/etc/hosts`도 같이 고칩니다. 대마다 다른 일련번호는 여기서 넣지 않습니다. 이미지 하나를 백 대에 구우면 백 대의 이름이 모두 `edge-0042`가 됩니다. 그런 이름은 부팅할 때 시작 스크립트가 보드에서 번호를 읽어 정합니다.

⚠️ root 암호도 같은 단계에서 `/etc/shadow`에 적힙니다. overlay에 `etc/shadow`가 있으면 menuconfig에서 암호를 바꿔도 **이전 암호가 그대로 이미지에 들어갑니다.** 이 파일은 overlay에 두지 않습니다.

이 표는 Buildroot의 실제 Makefile로 얻었습니다. 다만 macOS에서 순서만 보려고 패키지는 빌드한 것으로 표시해 건너뛰고, 소유자를 다루는 도구는 아무 일도 하지 않는 것으로 바꿨습니다. 권한과 소유자의 결과는 뒤에서 Linux 빌드로 확인합니다.

## 누가 이 파일을 쓰는지 찾기

overlay와 스크립트가 여러 개면 눈으로 찾기 어렵습니다. 다음 스크립트는 파일 하나를 언급하는 곳을 쓰는 순서대로 보여 줍니다. 경로는 Buildroot에 물어보므로 `$(BR2_EXTERNAL_ACME_PATH)`도 풀려서 나옵니다.

```bash title="layers.sh"
#!/bin/bash
# List the layers that name one file of the root filesystem, in build order.
# Run in the Buildroot directory after "make":  bash layers.sh etc/hostname [O=dir]
file=${1#/}
[ -n "$file" ] || { echo "usage: bash layers.sh etc/hostname [O=dir]" >&2; exit 2; }
shift
vars=$(make -s --no-print-directory "$@" printvars VARS='BUILD_DIR BR2_ROOTFS_%') || exit 2
value() { printf '%s\n' "$vars" | sed -n "s/^$1=//p" | tr -d '"'; }

list=$(value BUILD_DIR)/packages-file-list.txt
[ -f "$list" ] || { echo "no finished build: $list" >&2; exit 2; }
echo "packages:"
awk -F, -v p="./$file" '$2 == p { print "  " $1 }' "$list"

for name in OVERLAY POST_BUILD_SCRIPT DEVICE_TABLE POST_FAKEROOT_SCRIPT; do
	echo "$name:"
	for item in $(value "BR2_ROOTFS_$name"); do
		if [ -d "$item" ]; then
			ls -d "$item/$file" 2>/dev/null | sed 's/^/  /'
		else
			grep -Hn -F -e "$file" "$item" | sed 's/^/  /'
		fi
	done
done
```

빌드가 끝난 Buildroot 폴더에서 실행합니다. 출력 폴더를 따로 쓴다면 `make`에 주던 `O=`를 뒤에 붙입니다.

```text
$ bash layers.sh etc/hostname
packages:
OVERLAY:
  .../rootfs-overlay/etc/hostname
POST_BUILD_SCRIPT:
  .../post-build.sh:3:echo "edge-$(cat "$BR2_EXTERNAL_ACME_PATH/serial")" > "$TARGET_DIR/etc/hostname"
DEVICE_TABLE:
  .../device_table.txt:1:/etc/hostname	f	600	0	0	-	-	-	-	-
POST_FAKEROOT_SCRIPT:
```

아래쪽에 나온 줄이 나중에 쓴 곳입니다. 여기서 내용은 post-build가, 권한은 device table이 정했습니다.

menuconfig의 System configuration이 쓴 것은 이 목록에 나오지 않습니다. `etc/hosts`를 물으면 처음에 파일을 설치한 `skeleton-init-common`만 나오지만, 마지막 값은 menuconfig의 호스트 이름입니다. `/etc/shadow`의 root 암호와 `/etc/inittab`의 시리얼 콘솔도 같습니다. 그래서 아래쪽이 비어 있으면 menuconfig의 System configuration부터 봅니다. 거기에도 없으면 빌드의 마무리 단계가 쓴 것입니다. `/etc/os-release`가 그렇습니다.

스크립트는 파일 이름을 글자 그대로 찾습니다. `for f in ...`처럼 이름을 조립하는 스크립트나 다른 파일을 불러오는 스크립트는 놓칩니다. 아무것도 나오지 않으면 post-build를 직접 읽습니다. 사용자를 만드는 표(`BR2_ROOTFS_USERS_TABLES`)도 보여 주지 않습니다. 이 표는 post-build 다음에 `/etc/passwd`, `/etc/shadow`, `/etc/group`을 고칩니다. device table에서 `r`로 폴더 전체를 바꾼 줄도 그 안의 파일 이름으로는 찾지 못합니다.

## overlay — 폴더를 복사할 때 바뀌는 것

`BR2_ROOTFS_OVERLAY`가 가리키는 폴더의 바로 아래가 이미지의 `/`입니다. `rootfs-overlay/etc/hostname`은 `/etc/hostname`이 됩니다. 폴더를 여러 개 적으면 적은 순서대로 복사하므로, 공통 폴더를 앞에, 보드 폴더를 뒤에 둡니다.

```text
BR2_ROOTFS_OVERLAY="$(BR2_EXTERNAL_ACME_PATH)/board/common/rootfs-overlay $(BR2_EXTERNAL_ACME_PATH)/board/acme/edge/rootfs-overlay"
```

내용은 그대로 가지만 **권한은 그대로 가지 않습니다.** 복사 명령에 [`--chmod=u=rwX,go=rX`](https://gitlab.com/buildroot.org/buildroot/-/blob/2026.02.3/system/system.mk#L64-68)가 있기 때문입니다. Linux에서 QEMU용 이미지를 빌드해 확인한 결과입니다.

| overlay의 파일 | `output/target/`에서 | 이유 |
|---|---|---|
| `etc/hostname`, 600 | 644 | 읽기 권한이 모두에게 열림 |
| `etc/init.d/S99acme`, 755 | 755 | 실행 권한은 원래 있던 파일만 유지 |
| `opt/acme/config.json`, 4755 | 4755 | setuid 비트는 지우지 않음 |
| `var/log/acme/.empty` | 폴더만 남음 | `.empty`는 복사에서 제외 |
| `opt/acme/.gitkeep` | 그대로 들어감 | 제외 목록에 없음 |
| `opt/acme/notes~` | 없음 | `*~`는 제외 |

여기서 세 가지를 챙깁니다.

- **비밀 키처럼 600이어야 하는 파일은 overlay만으로 지킬 수 없습니다.** 뒤의 device table에 권한을 적습니다.
- **시작 스크립트는 저장소에서 `chmod +x`를 해 둡니다.** 없던 실행 권한이 생기지는 않습니다.
- **빈 폴더에는 `.empty`를 둡니다.** `.gitkeep`은 제품에 들어갑니다.

overlay에 실행 파일을 넣는 것은 피합니다. 디버그 정보를 지우는 strip은 overlay보다 먼저 끝나므로 파일이 그대로 커진 채 들어가고, 툴체인을 바꿔도 다시 컴파일되지 않습니다. 실행 파일은 [Ch 9](/blog/embedded/buildroot/chapter09-new-package)처럼 패키지로 만듭니다.

## post-build — 빌드할 때 정해지는 것

overlay로 할 수 없는 일은 셋입니다. 빌드할 때 값이 정해지는 파일을 쓰는 것, 파일의 일부만 바꾸는 것, 패키지가 설치한 파일을 지우는 것입니다.

```bash title="post-build.sh"
#!/bin/sh
set -e

# Record which commit built this image. A clock value would make every build differ.
git -C "$BR2_EXTERNAL_ACME_PATH" rev-parse --short HEAD > "$TARGET_DIR/etc/build-revision"

# Remove an init script installed by a package.
rm -f "$TARGET_DIR/etc/init.d/S50telnet"
```

`TARGET_DIR`은 `output/target`입니다. 자주 쓰는 변수로 `BINARIES_DIR`(`output/images`), `HOST_DIR`, `BR2_CONFIG`(`.config`의 경로)도 있습니다. 스크립트에는 실행 권한이 있어야 하고, 실패하면 빌드가 멈추도록 `set -e`를 둡니다. `git`이 실패했을 때 `unknown`을 적고 넘어가면 어느 소스로 만든 이미지인지 모르는 채 출하하게 됩니다.

여기서 소유자는 바꿀 수 없습니다. 스크립트는 빌드한 사용자로 실행되므로 `chown 0:0`은 이렇게 실패합니다.

```text
chown: changing ownership of 'etc/hostname': Operation not permitted
```

**여러 번 실행해도 결과가 같아야 합니다.** `make`를 다시 부르면 overlay부터 post-image까지 매번 다시 실행됩니다. `>>`로 줄을 더하는 스크립트에서 생기는 문제와 고치는 방법은 [Ch 15](/blog/embedded/buildroot/chapter15-post-build-deep#루트-파일시스템은-네-곳을-거칩니다)에 있습니다.

### 인자는 세 스크립트에 함께 갑니다

`BR2_ROOTFS_POST_SCRIPT_ARGS`에 적은 인자는 post-build, post-fakeroot, post-image에 똑같이 전달됩니다. BeagleBone의 defconfig는 여기에 `-c .../genimage.cfg`를 적습니다. 이 상태에서 내 post-build가 `$2`를 보드 이름으로 읽으면 `-c`가 들어옵니다.

한 스크립트에만 줄 인자는 `BR2_ROOTFS_POST_IMAGE_SCRIPT_ARGS`처럼 이름이 붙은 옵션에 적습니다. 공통 인자의 뒤에 붙습니다.

## device table — 소유자와 권한

소유자와 권한은 표에 적습니다. 기본 표인 `system/device_table.txt`를 앞에 두고 보드의 표를 뒤에 붙입니다. 기본 표를 빼면 `/etc/shadow`의 600과 `/tmp`의 1777 같은 설정도 함께 빠집니다.

```text
BR2_ROOTFS_DEVICE_TABLE="system/device_table.txt $(BR2_EXTERNAL_ACME_PATH)/board/acme/edge/device_table.txt"
```

```text title="device_table.txt"
# <name>	<type>	<mode>	<uid>	<gid>	<major>	<minor>	<start>	<inc>	<count>
/etc/hostname	f	600	0	0	-	-	-	-	-
/opt/acme	d	700	500	500	-	-	-	-	-
```

호스트 이름을 600으로 둔 것은 권한이 바뀌는 순서를 보려는 실험입니다. 제품에서는 이 자리에 비밀 키처럼 root만 읽어야 하는 파일을 적습니다.

`f`는 파일, `d`는 폴더입니다. 폴더는 그 폴더 자체만 바뀝니다. 안의 파일까지 모두 바꾸려면 `r`을 씁니다. 이때 권한 칸의 값은 파일과 폴더에 똑같이 적용되므로, 소유자만 바꾸려면 `-1`을 적습니다. 뒤의 다섯 칸은 장치 파일용이라 `-`로 둡니다.

이 표는 fakeroot 안에서 적용됩니다. fakeroot는 일반 사용자의 `chown`을 기억해 두었다가 이미지를 만드는 도구에만 그렇게 보여 주는 프로그램입니다. 그래서 `output/target/`의 파일은 끝까지 빌드한 사용자의 것이고, **결과는 이미지에서 확인해야 합니다.** tar 이미지를 함께 만들면(`BR2_TARGET_ROOTFS_TAR=y`) 쉽게 볼 수 있습니다.

```text
$ tar tvf output/images/rootfs.tar | grep -E "etc/hostname$|opt/acme"
-rw------- 0/0              10 2026-11-16 05:16 ./etc/hostname
drwx------ 500/500           0 2026-11-16 05:16 ./opt/acme/
-rw-r--r-- 0/0               0 2026-11-16 05:16 ./opt/acme/.gitkeep
-rwsr-xr-x 0/0               8 2026-11-16 05:16 ./opt/acme/config.json
```

`hostname`은 644에서 600으로 돌아왔습니다. `/opt/acme`는 표대로인데 그 안의 파일은 root 소유 그대로입니다. 마지막 줄의 `s`도 봅니다. overlay에 실수로 섞인 setuid가 이미지까지 갔습니다. **root 소유의 실행 파일에 이 비트가 있으면 누가 실행해도 root 권한으로 돕니다.** 배포하기 전에 `s`가 붙은 줄을 모두 확인합니다.

root 권한 전체 대신 일부만 주는 capability도 이 표에 적습니다. 문법과, 옵션을 켠 뒤 도구를 다시 빌드해야 하는 이유는 [Ch 15](/blog/embedded/buildroot/chapter15-post-build-deep#capability는-두-가지를-확인합니다)에서 다룹니다. 표로 적을 수 없는 일을 하는 post-fakeroot도 그 글에 있습니다.

## post-image — 디스크 이미지로 묶기

마지막 단계에서는 루트 파일시스템이 이미 완성돼 있습니다. 여기서 `output/target/`을 고쳐도 이번 이미지에는 들어가지 않습니다. 이 단계에서는 `output/images/`에 모인 파일들을 묶습니다. 보통은 본체의 `support/scripts/genimage.sh`를 그대로 씁니다. BeagleBone의 defconfig입니다.

```text
BR2_ROOTFS_POST_IMAGE_SCRIPT="support/scripts/genimage.sh"
BR2_ROOTFS_POST_SCRIPT_ARGS="-c board/beagleboard/beaglebone/genimage.cfg"
```

파티션 배치는 `genimage.cfg`에 있습니다. boot 파티션에 들어갈 파일은 루트 파일시스템이 아니라 `output/images/`에 있어야 합니다. 그래서 이 보드의 [post-build](https://gitlab.com/buildroot.org/buildroot/-/blob/2026.02.3/board/beagleboard/beaglebone/post-build.sh)는 `TARGET_DIR`이 아니라 `BINARIES_DIR`로 부팅 설정을 복사합니다.

```bash
cp "${BOARD_DIR}/uEnv.txt" "${BINARIES_DIR}/uEnv.txt"

install -m 0644 -D "${BOARD_DIR}/extlinux.conf" "${BINARIES_DIR}/extlinux/extlinux.conf"
```

두 파일을 모두 복사하지만 이 defconfig의 U-Boot 2026.01이 읽는 것은 `extlinux/extlinux.conf`입니다. `uEnv.txt`를 고쳐도 부팅에는 아무 변화가 없습니다. 이 스크립트를 가져다 내 보드에 맞출 때 `uEnv.txt` 줄만 남기면 부팅하지 못합니다. `genimage.cfg`의 내용과 굽기 전 검사는 [Ch 10](/blog/embedded/buildroot/chapter10-real-board#step-6-genimagecfg)에서 봅니다.

## 어디에 둘지 고르기

위에서부터 읽고 처음 맞는 줄을 고릅니다.

| 바꾸려는 것 | 둘 곳 |
|---|---|
| menuconfig에 옵션이 있는 값(호스트 이름, root 암호, 시리얼 콘솔) | menuconfig |
| 컴파일해야 하는 프로그램 | 패키지 |
| 사용자 계정 추가 | 사용자 표(`BR2_ROOTFS_USERS_TABLES`) |
| 소유자, 권한 | device table |
| 내용이 정해진 파일 | overlay |
| 빌드할 때 정해지는 값, 파일의 일부 수정, 삭제 | post-build |
| 특정 이미지 포맷에만 필요한 수정 | post-fakeroot |
| 파티션, SD 카드 이미지, 서명 | post-image |

패키지가 설치하는 파일을 바꾸고 싶다면, 그 패키지에 해당 옵션이 있는지도 먼저 봅니다. BusyBox의 명령을 하나 빼려고 post-build에서 링크를 지우는 것보다 BusyBox의 설정에서 끄는 편이 낫습니다.

이 기준으로 정리한 가상의 회사 ACME가 만드는 edge 보드의 폴더와 defconfig입니다. 호스트 이름은 menuconfig에서 정하므로 overlay의 `etc/hostname`은 지웠고, `post-build.sh`는 커밋을 기록하는 두 번째 것입니다. 폴더에 있는 파일은 모두 defconfig의 어느 줄에서 쓰입니다.

```text
board/acme/edge/
├── rootfs-overlay/          BR2_ROOTFS_OVERLAY
│   ├── etc/init.d/S99acme
│   ├── opt/acme/config.json
│   └── var/log/acme/.empty
├── post-build.sh            BR2_ROOTFS_POST_BUILD_SCRIPT
├── device_table.txt         BR2_ROOTFS_DEVICE_TABLE
└── genimage.cfg             BR2_ROOTFS_POST_IMAGE_SCRIPT_ARGS
```

```text
BR2_TARGET_GENERIC_HOSTNAME="edge-01"
BR2_ROOTFS_OVERLAY="$(BR2_EXTERNAL_ACME_PATH)/board/acme/edge/rootfs-overlay"
BR2_ROOTFS_POST_BUILD_SCRIPT="$(BR2_EXTERNAL_ACME_PATH)/board/acme/edge/post-build.sh"
BR2_ROOTFS_DEVICE_TABLE="system/device_table.txt $(BR2_EXTERNAL_ACME_PATH)/board/acme/edge/device_table.txt"
BR2_ROOTFS_POST_IMAGE_SCRIPT="support/scripts/genimage.sh"
BR2_ROOTFS_POST_IMAGE_SCRIPT_ARGS="-c $(BR2_EXTERNAL_ACME_PATH)/board/acme/edge/genimage.cfg"
BR2_PACKAGE_HOST_GENIMAGE=y
```

## 기대와 다를 때

| 증상 | 먼저 볼 곳 |
|---|---|
| 고친 값이 이미지에 없음 | `layers.sh`로 더 나중에 쓰는 곳을 찾음 |
| overlay의 파일이 엉뚱한 곳에 있음 | 로그의 `Copying overlay` 경로. 그 폴더 바로 아래가 `/`인지 |
| 600으로 둔 파일이 644 | overlay의 권한 변환. device table에 적음 |
| overlay에서 지운 파일이 계속 들어감 | `output/target/`에 남은 이전 복사본. `make clean` 뒤 다시 빌드 |
| post-build가 실행되지 않음 | 로그에 `Executing post-build script`가 있는지. 없으면 `.config`에 옵션이 들어갔는지 |
| `genimage`를 찾지 못함 | `BR2_PACKAGE_HOST_GENIMAGE=y` |

네 번째 줄은 파일에 따라 다릅니다. overlay에 넣었던 `etc/motd`를 지우고 다시 빌드하니 이미지에 그대로 남았습니다. 반면 `etc/hostname`은 `make clean` 없이도 menuconfig의 값으로 돌아왔습니다. System configuration이 빌드할 때마다 새로 쓰기 때문입니다. 어느 쪽인지 확실하지 않으면 `make clean`부터 합니다. 전체를 다시 빌드하므로 시간이 걸립니다.

## 정리

- 쓰는 순서는 패키지, System configuration, overlay, post-build, device table, post-fakeroot입니다. 나중에 쓴 쪽이 이깁니다.
- menuconfig에 옵션이 있으면 거기서 정합니다. overlay로 덮으면 `/etc/hosts`처럼 함께 쓰이는 파일과 어긋납니다.
- overlay는 내용만 믿고, 권한은 device table에 적은 다음 완성된 이미지에서 확인합니다.
- post-image에서는 루트 파일시스템을 고치지 않습니다.

## 다음 장 예고

완성된 `output/target/`을 어떤 형식의 이미지로 만들지는 [Ch 8: 출력 파일시스템](/blog/embedded/buildroot/chapter08-filesystems)에서 고릅니다.

## 관련 항목

- [Ch 6: 외부 트리](/blog/embedded/buildroot/chapter06-br2-external) — `$(BR2_EXTERNAL_ACME_PATH)`가 어디서 오는지
- [Ch 10: 실전 BeagleBone Black](/blog/embedded/buildroot/chapter10-real-board) — 이 글의 단계를 실제 보드의 SD 카드 이미지에 쓰는 예
- [Ch 15: post-build, post-image 심화](/blog/embedded/buildroot/chapter15-post-build-deep) — 네 복사본의 수명, 완성된 이미지의 자동 검사
- [Recipe 7-14: 루트 파일시스템 구축](/blog/embedded/modern-recipes/part7-14-rootfs-buildroot) — overlay와 post-build를 넣은 이미지를 QEMU로 부팅해 확인하기
- [Buildroot 매뉴얼: Customizing the generated target filesystem](https://buildroot.org/downloads/manual/manual.html#rootfs-custom)
