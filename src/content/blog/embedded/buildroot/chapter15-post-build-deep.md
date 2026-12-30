---
title: "Buildroot post-build·post-image 심화 — rootfs 최종 수정 흐름"
slug: "embedded/buildroot/chapter15-post-build-deep"
date: 2026-05-19T09:15:00
description: "두 번째 빌드에서야 나타나는 파일을 따라가며 Buildroot의 세 스크립트가 각각 어느 복사본을 고치는지 구분하고, 완성된 이미지의 권한과 capability, FIT 서명을 빌드 끝에서 자동으로 확인하는 방법을 정리합니다."
series: "Buildroot Practical"
seriesOrder: 15
tags: [embedded, buildroot, post-build, post-image, genimage, fakeroot]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **스크립트를 고르는 일은 어느 복사본을 고칠지 고르는 일입니다.** 엉뚱한 복사본을 고쳐도 오류가 나지 않으므로, 마지막에 만들어진 이미지를 열어 확인합니다.

## 어떤 문제를 푸는가

이미지에 버전 파일 `/etc/acme-release`를 넣으려고 post-image 스크립트에 한 줄을 적었습니다. 빌드하고 이미지를 열어 보니 파일이 없습니다. 아무것도 고치지 않고 다시 빌드하니 이번에는 있습니다. 버전을 올려 빌드하면 이미지에는 이전 버전이 적혀 있습니다.

비슷한 시기에 `/etc/inittab`에는 같은 줄이 세 번 들어갔습니다. 빌드를 세 번 했기 때문입니다.

둘 다 오류 메시지가 없고, 깨끗한 트리에서 빌드하는 CI와 내 컴퓨터의 결과가 달라집니다. 이 글은 이 두 증상에서 시작해 **내 수정이 어느 복사본에 들어가고 언제 사라지는지**를 정리하고, 출하할 이미지를 자동으로 검사합니다.

[Ch 7](/blog/embedded/buildroot/chapter07-board-customize)에서는 세 스크립트를 처음 쓰면서 받는 인자와 device table의 문법을 봤습니다. 이 글은 그다음 단계입니다. 기준은 **Buildroot 2026.02.3**입니다.

## 루트 파일시스템은 네 곳을 거칩니다

이미지에 들어갈 파일은 `output/target/`에서 출발해 세 번 옮겨집니다. 세 스크립트는 서로 다른 곳을 고칩니다.

![output/target, 포맷별 복사본, rootfs 이미지, 디스크 이미지로 이어지는 흐름. post-build는 첫 번째를, post-fakeroot는 두 번째를 고치고 post-image는 네 번째를 만든다](/images/blog/buildroot/diagrams/chapter15-four-copies.svg)

| 스크립트 | 고치는 곳 | 실행 횟수 | 수정이 남는 기간 |
|---|---|---|---|
| post-build | `output/target/` | 빌드마다 한 번 | `make clean`을 할 때까지 |
| post-fakeroot | `output/build/buildroot-fs/<포맷>/target` | 이미지 포맷마다 한 번 | 그 이미지 하나 |
| post-image | `output/images/` | 빌드마다 한 번 | 다시 만들 때까지 |

`make`를 다시 불러도 `output/target/`을 비우지 않습니다. 패키지를 다시 설치하지 않으므로 지난번에 고친 내용이 그대로 있고, post-build가 그 위에서 또 실행됩니다. 반대로 두 번째 복사본은 이미지를 만들 때마다 새로 복사하고 끝나면 지웁니다.

[`BR2_PER_PACKAGE_DIRECTORIES`](/blog/embedded/buildroot/chapter14-build-caching#br2_per_package_directories--sysroot-격리)를 켰다면 조금 다릅니다. 빌드마다 패키지의 파일을 `output/target/`에 다시 복사하므로, 패키지가 설치한 `inittab` 같은 파일은 고치기 전으로 돌아갑니다. 스크립트가 새로 만든 파일은 이때도 남습니다. 아래 실험은 이 옵션을 끈 경우입니다.

이제 두 증상을 재현합니다. 실험용 스크립트는 다음과 같습니다.

```bash title="post-build.sh (wrong)"
#!/bin/sh
set -e
echo "::respawn:/usr/bin/acmed" >> "$TARGET_DIR/etc/inittab"
```

버전 파일은 post-image에서 씁니다.

```bash title="post-image.sh (wrong)"
#!/bin/sh
set -e
echo 1.4.2 > "$TARGET_DIR/etc/acme-release"
```

스크립트가 실행되는 순서만 보는 실험이라 패키지는 실제로 빌드하지 않았습니다. macOS에서 돌리느라 fakeroot는 받은 명령을 실행만 하는 것으로, `chown`과 `makedevs`는 아무 일도 하지 않는 것으로, GNU tar는 bsdtar로 바꿨습니다. 그래서 이 결과로 소유자와 권한은 알 수 없습니다. `make`를 세 번 부르고 매번 `rootfs.tar`를 열어 봤습니다.

| 빌드 | `inittab`의 `acmed` 줄 | `/etc/acme-release` |
|---:|---:|---|
| 1 | 1 | 없음 |
| 2 | 2 | 있음 |
| 3 | 3 | 있음 |

post-image에서도 환경 변수 `TARGET_DIR`은 `output/target`을 가리킵니다. 하지만 그때는 이미지가 이미 완성돼 있습니다. 거기에 쓴 파일은 **다음 빌드의 재료**가 됩니다. `inittab`은 매번 한 줄이 더 쌓였습니다.

고치는 방법은 두 가지입니다. 버전 파일은 post-build에서 씁니다. 줄을 더하는 작업은 이미 있는지 먼저 봅니다.

```bash title="post-build.sh"
#!/bin/sh
set -e
line="::respawn:/usr/bin/acmed"
grep -qxF "$line" "$TARGET_DIR/etc/inittab" || echo "$line" >> "$TARGET_DIR/etc/inittab"
echo 1.4.2 > "$TARGET_DIR/etc/acme-release"
```

깨끗한 `output/target/`에서 세 번 빌드하니 매번 한 줄이었습니다. 하지만 이미 세 줄이 쌓인 트리에서는 **스크립트를 고쳐도 세 줄이 그대로 남았습니다.** 스크립트는 쌓인 줄을 지우지 않기 때문입니다. post-build나 overlay에서 무언가를 뺐다면 `make clean` 뒤에 다시 빌드해야 결과를 믿을 수 있습니다.

`>>`가 언제나 문제인 것은 아닙니다. `/usr/lib/os-release`는 Buildroot가 post-build 직전에 매번 새로 만들므로 여기에 덧붙인 줄은 쌓이지 않습니다. 파일을 누가 언제 만드는지에 따라 다르므로, 확실하지 않으면 `grep`으로 확인하고 더합니다.

## 소유자와 권한은 두 번째 복사본에서 정해집니다

`output/target/`의 파일은 모두 빌드한 사용자의 것입니다. root 소유로 바꾸려면 root 권한이 필요하지만, Buildroot는 일반 사용자로 실행됩니다. 이 틈을 메우는 것이 fakeroot입니다.

fakeroot 안에서 `chown`을 하면 디스크의 파일은 바뀌지 않습니다. 대신 "이 파일은 root의 것"이라고 기억해 두었다가, 같은 fakeroot 안에서 실행된 프로그램이 물어보면 그렇게 답합니다. `tar`나 `mkfs`도 그 안에서 실행되므로 이미지에는 root 소유로 기록됩니다. **기억은 fakeroot가 끝나면 사라집니다.** 그래서 소유자를 바꾸는 일과 이미지를 만드는 일이 한 번에 이루어져야 합니다.

포맷마다 이 안에서 실행되는 순서는 다음과 같습니다(`fs/common.mk`).

1. 모든 파일을 root 소유로 바꾼다.
2. 사용자 표를 적용한다. 사용자의 홈 디렉터리와 그 소유자가 여기서 정해진다.
3. device table을 적용한다.
4. post-fakeroot 스크립트를 실행한다.
5. `/run`과 `/tmp`의 내용을 지운다.
6. SELinux 정책(`BR2_PACKAGE_REFPOLICY`)을 켰다면 파일마다 label을 붙인다.
7. 이미지를 만든다.

이 순서에서 몇 가지가 나옵니다. post-build의 `chown`은 `Operation not permitted`로 실패하고, 1번 앞이라 성공하더라도 의미가 없습니다. device table과 post-fakeroot가 같은 파일을 고치면 post-fakeroot가 이깁니다. `/tmp`에 넣어 둔 파일은 어느 스크립트로 넣어도 이미지에 없습니다. 실험에서도 post-fakeroot가 만든 `/tmp/acme.tmp`는 사라지고 `/etc/acme-seed`는 남았습니다.

소유자와 권한은 우선 device table에 적습니다. 한 파일에 모이고, 모든 포맷에 똑같이 들어갑니다. post-fakeroot는 표로 쓸 수 없는 일에만 씁니다. 포맷마다 실행되므로 난수나 시각을 넣으면 ext4와 squashfs의 내용이 서로 달라집니다.

### capability는 두 가지를 확인합니다

`ping`처럼 특별한 권한이 하나만 필요한 프로그램에 setuid로 root 권한 전체를 주는 것은 과합니다. 필요한 권한만 파일에 붙이는 방법이 file capability이고, 파일의 확장 속성(xattr)에 저장됩니다. device table에서는 파일 줄 바로 아래에 `|xattr` 줄로 적습니다.

```text
/usr/bin/acme-ping  f  755  0  0  -  -  -  -  -
|xattr cap_net_raw+ep
```

`cap_net_raw`는 raw 소켓을 여는 권한이고, `+ep`는 실행하자마자 켜진 상태로 준다는 뜻입니다. 두 가지가 맞아야 이미지에 들어갑니다.

- `BR2_ROOTFS_DEVICE_TABLE_SUPPORTS_EXTENDED_ATTRIBUTES=y`. 꺼져 있으면 `makedevs: line … not supported`로 멈춥니다.
- 이 옵션을 켜기 전에 이미 빌드했다면 `make host-makedevs-dirclean`. 표를 읽는 도구를 다시 컴파일해야 합니다.

ext4 이미지에서는 `debugfs`로 확인합니다. QEMU용 빌드에서 같은 권한을 `busybox`에 붙였을 때의 결과입니다.

```text
$ output/host/sbin/debugfs -R "ea_list /bin/busybox" output/images/rootfs.ext2
Extended attributes:
  security.capability (20) = 01 00 00 02 00 20 00 00 00 00 00 00 00 00 00 00 00 00 00 00
```

4바이트씩 끊어 리틀 엔디언으로 읽으면 두 번째 값이 `0x00002000`입니다. 13번 비트가 1이고, 커널에서 `CAP_NET_RAW`의 번호가 13입니다. 다른 포맷은 이미지를 만드는 도구가 따로이므로, 출하하는 포맷에서도 확인합니다.

## 완성된 이미지를 빌드 끝에서 검사하기

지금까지의 실수는 모두 빌드가 성공한 뒤 이미지를 열어 봐야 보입니다. 그 일을 post-image 스크립트에 맡깁니다. 확인할 파일을 목록으로 적고, 이미지에 있는 값과 다르면 빌드를 실패시킵니다.

```text title="board/acme/rootfs.expect"
# path                  mode  uid:gid  [caps] | absent       (d = directory, l = link)
/etc/hostname           600   0:0
/opt/acme               d700  500:500
/usr/bin/acme-ping      755   0:0      caps=0x2000+ep
/etc/init.d/S50telnet   absent
```

디렉터리는 권한 앞에 `d`를 붙입니다. 같은 이름의 파일이 잘못 들어간 경우를 가려냅니다. 마지막 줄처럼 **없어야 할 파일**도 적습니다. 지운 줄 알았던 파일이 `output/target/`에 남아 들어가는 실수를 잡습니다.

```python title="board/acme/check-rootfs.py"
#!/usr/bin/env python3
"""post-image script: compare rootfs.tar with the list in rootfs.expect."""
import pathlib
import struct
import sys
import tarfile

CAP_KEY = "SCHILY.xattr.security.capability"
KIND = {tarfile.DIRTYPE: "d", tarfile.SYMTYPE: "l", tarfile.CHRTYPE: "c", tarfile.BLKTYPE: "b"}


def caps_of(member):
    """Return the permitted capabilities and the effective flag, or None."""
    text = member.pax_headers.get(CAP_KEY)
    if text is None:
        return None
    raw = text.encode("utf-8", "surrogateescape")
    magic, low, high = struct.unpack_from("<II4xI", raw)
    return f"caps={high << 32 | low:#x}" + ("+ep" if magic & 1 else "+p")


with tarfile.open(f"{sys.argv[1]}/rootfs.tar") as tar:
    files = {m.name.lstrip("."): m for m in tar}

failed = False
for line in pathlib.Path(__file__).with_name("rootfs.expect").open():
    fields = line.split()
    if not fields or fields[0].startswith("#"):
        continue
    path, want = fields[0], fields[1:]
    member = files.get(path)
    if member is None:
        have = ["absent"]
    else:
        have = [f"{KIND.get(member.type, '')}{member.mode:o}", f"{member.uid}:{member.gid}"]
        if caps_of(member) is not None:
            have.append(caps_of(member))
    if have != want:
        print(f"{path}: want {' '.join(want)}, have {' '.join(have)}")
        failed = True
sys.exit(failed)
```

`tar`에는 소유자와 권한이 그대로 적혀 있어 root 권한 없이 읽을 수 있습니다. 두 파일을 외부 트리에 두고 `check-rootfs.py`에 실행 권한을 준 뒤, 다른 post-image 스크립트보다 앞에 적습니다.

```text
BR2_TARGET_ROOTFS_TAR=y
BR2_ROOTFS_POST_IMAGE_SCRIPT="$(BR2_EXTERNAL_ACME_PATH)/board/acme/check-rootfs.py support/scripts/genimage.sh"
BR2_ROOTFS_POST_SCRIPT_ARGS="-c $(BR2_EXTERNAL_ACME_PATH)/board/acme/genimage.cfg"
```

네 줄이 모두 어긋나도록 만든 `rootfs.tar`를 넣으면 다음처럼 나오고 종료 코드가 1입니다. 맞게 만든 파일에서는 아무것도 나오지 않고 0입니다.

```text
/etc/hostname: want 600 0:0, have 644 0:0
/opt/acme: want d700 500:500, have d700 0:0
/usr/bin/acme-ping: want 755 0:0 caps=0x2000+ep, have 755 0:0
/etc/init.d/S50telnet: want absent, have 755 0:0
```

post-image 스크립트가 0이 아닌 값으로 끝나면 `make`도 `target-post-image`에서 멈춥니다. 뒤에 적은 genimage는 실행되지 않습니다. 직접 쓰는 셸 스크립트에 `set -e`를 넣는 것도 같은 이유입니다. 중간 명령이 실패해도 마지막 명령이 성공하면 Buildroot는 실패를 알 수 없습니다.

`caps` 끝이 `+ep`가 아니라 `+p`로 나오면 권한은 붙었지만 실행할 때 켜지지 않는 상태입니다. `cap_net_raw+p`로 잘못 적은 경우입니다.

목록을 쓸 때 두 가지를 조심합니다. `BR2_TARGET_ROOTFS_TAR`를 끄면 `output/images/`에 남은 옛 `rootfs.tar`를 검사하고 통과할 수 있습니다. 또 경로는 `tar`에 적힌 그대로 써야 합니다. `/bin`이 `/usr/bin`을 가리키는 링크인 설정에서 `/bin/ping absent`라고 적으면, 파일이 `/usr/bin/ping`으로 들어 있어도 통과합니다.

이 검사는 `tar`만 봅니다. 앞 절의 표처럼 모든 포맷이 같은 표를 거치므로 소유자와 권한의 실수는 여기서 드러나지만, capability는 이미지를 만드는 도구에 따라 빠질 수 있습니다. 출하하는 것이 ext4라면 위의 `debugfs` 결과를 한 번은 확인합니다.

## 디스크 이미지로 묶기

post-image의 원래 용도는 완성된 이미지를 조립하는 것입니다. `genimage`는 파티션 표와 각 파티션의 내용을 설정 파일대로 배치해 SD 카드나 eMMC에 쓸 파일 하나를 만듭니다. 부팅 파티션과 rootfs, 비어 있는 데이터 파티션을 두는 예입니다.

```text title="board/acme/genimage.cfg"
image boot.vfat {
	vfat {
		files = { "zImage", "am335x-boneblack.dtb" }
	}
	size = 32M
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
	partition boot {
		partition-type = 0xC
		bootable = "true"
		image = "boot.vfat"
	}
	partition rootfs {
		partition-type = 0x83
		image = "rootfs.ext4"
		size = 512M
	}
	partition data {
		partition-type = 0x83
		image = "data.ext4"
	}
}
```

`BR2_PACKAGE_HOST_GENIMAGE=y`와, 여기에 쓰이는 `BR2_PACKAGE_HOST_DOSFSTOOLS=y`, `BR2_PACKAGE_HOST_MTOOLS=y`를 켭니다. Buildroot의 `support/scripts/genimage.sh`는 루트 디렉터리로 빈 디렉터리를 넘기므로 `data.ext4`는 어차피 비어 있습니다. `empty = true`는 다른 방법으로 `genimage`를 부를 때도 비어 있게 합니다. **`output/target/`을 넘겨 rootfs를 다시 만들게 하면 안 됩니다.** fakeroot 밖이라 앞에서 정한 소유자가 모두 사라집니다. 이미 만들어진 `rootfs.ext4`를 넣기만 합니다.

위 예에는 부트로더의 위치가 없습니다. 보드마다 다르므로 [Ch 10](/blog/embedded/buildroot/chapter10-real-board)의 BeagleBone 설정과, 배치를 검사하는 [BSP Ch 17](/blog/embedded/bsp/chapter17-image-packaging)을 참고합니다.

## FIT에 서명하기

FIT(Flattened Image Tree)는 커널과 디바이스 트리를 한 파일로 묶고 서명까지 담는 U-Boot의 형식입니다. 두 파일이 모두 `output/images/`에 나온 뒤에 만들므로 post-image의 일입니다. 무엇을 묶고 어떤 키로 서명할지는 `.its` 파일에 적습니다. 서명과 관련된 부분은 다음과 같습니다.

```text title="fit.its (configurations)"
	configurations {
		default = "conf-1";
		conf-1 {
			kernel = "kernel-1";
			fdt = "fdt-1";
			signature-1 {
				algo = "sha256,rsa2048";
				key-name-hint = "dev";
				sign-images = "kernel", "fdt";
			};
		};
	};
```

`key-name-hint`가 `dev`이므로 `mkimage`는 키 디렉터리에서 `dev.key`와 `dev.crt`를 찾고, 공개키 노드의 이름은 `key-dev`가 됩니다. 그런데 이 서명도 조용히 빠질 수 있습니다.

### 종료 코드가 0인데 서명이 없습니다

Buildroot에는 `BR2_PACKAGE_HOST_UBOOT_TOOLS_FIT_SIGNATURE_SUPPORT`라는 옵션이 있습니다. 이 옵션을 켜고 `host-uboot-tools`(2025.10)를 다시 빌드한 다음, Ch 10의 커널과 디바이스 트리에 서명했습니다.

```text
$ mkimage -f fit.its -k keys -K u-boot.dtb -r fitImage
...
  Sign algo:    sha256,rsa2048:dev
  Sign value:   unavailable
  Timestamp:    unavailable
$ echo $?
0
$ mkimage -h 2>&1 | grep Signing
Signing / verified boot not supported (CONFIG_TOOLS_FIT_SIGNATURE undefined)
```

Buildroot는 `CONFIG_FIT_SIGNATURE`를 켜서 넘기는데, 이 버전의 `mkimage`는 `CONFIG_TOOLS_FIT_SIGNATURE`를 봅니다. 이름이 바뀐 것을 따라가지 못해 서명 기능이 빠졌고, `-k`는 오류 없이 무시됐습니다.

### U-Boot 빌드 디렉터리의 mkimage로 서명

보드의 U-Boot를 빌드할 때 함께 나온 `mkimage`에는 기능이 들어 있었습니다. U-Boot를 자기 설정으로 빌드하면 도구용 옵션 `CONFIG_TOOLS_FIT_SIGNATURE`가 기본으로 켜지기 때문입니다(v2024.04의 `tools/Kconfig`로 확인). 이것은 빌드 머신의 도구에만 해당합니다. 보드의 U-Boot가 서명을 검증하는지는 `CONFIG_FIT_SIGNATURE`가 따로 정합니다.

```text
$ output/build/uboot-2026.01/tools/mkimage -f fit.its -k keys -K u-boot.dtb -r fitImage
...
  Sign algo:    sha256,rsa2048:dev
  Sign value:   285dc755215a28535b55d86f1c85a356770c2165...
$ fdtget u-boot.dtb /signature/key-dev required
conf
$ fit_check_sign -f fitImage -k u-boot.dtb
Signature check OK
$ fit_check_sign -f fitImage -k other.dtb
Signature check bad (error 1)
```

`-K`는 검증에 쓸 공개키를 디바이스 트리에 넣고, `-r`은 그 키의 서명이 반드시 있어야 한다고 표시합니다. `other.dtb`에는 이름만 같은 다른 키를 넣었고, 검증이 실패했습니다.

### 검사도 두 단계로 합니다

`fit_check_sign` 하나로는 부족합니다. U-Boot의 검증 코드는 디바이스 트리에 `/signature`가 없으면 확인할 것이 없다고 보고 성공을 돌려줍니다(v2024.04 `boot/image-fit-sig.c`). 앞의 실패한 `mkimage`는 서명도 하지 않고 키도 넣지 않았으므로, **서명 없는 FIT가 검사를 통과할 수 있는 바로 그 경우**입니다. 키가 필수로 들어갔는지 먼저 확인합니다.

```bash title="board/acme/sign-fit.sh"
#!/bin/sh
# post-image script: build a signed FIT and refuse to finish without a signature.
set -e
board_dir="$(cd "$(dirname "$0")" && pwd)"
keys="${SIGNING_KEYDIR:?set SIGNING_KEYDIR to the key directory}"
# uboot-tools-* is the package for the target, not the bootloader.
tools="$(ls -d "${BUILD_DIR}"/uboot-*/tools | grep -v '/uboot-tools-' || true)"
[ -x "${tools}/mkimage" ] || { echo "need exactly one U-Boot build, found: ${tools:-none}" >&2; exit 1; }

cd "${BINARIES_DIR}"
cp "${board_dir}/fit.its" fit.its
cp u-boot.dtb u-boot-pubkey.dtb
"${tools}/mkimage" -f fit.its -k "${keys}" -K u-boot-pubkey.dtb -r fitImage
rm -f fit.its

[ "$(fdtget -t s u-boot-pubkey.dtb /signature/key-dev required)" = conf ]
"${tools}/fit_check_sign" -f fitImage -k u-boot-pubkey.dtb
```

`fit.its`를 `output/images/`로 복사하는 이유는 그 안의 `/incbin/("zImage")`가 `.its` 파일이 있는 디렉터리를 기준으로 파일을 찾기 때문입니다. `u-boot.dtb`는 `BR2_TARGET_UBOOT_FORMAT_DTB=y`를 켜야 `output/images/`에 나옵니다. U-Boot 버전을 바꾼 뒤 옛 빌드 디렉터리가 남아 있으면 둘 중 어느 것을 쓸지 알 수 없으므로 멈춥니다. 키는 저장소에 두지 않고 경로만 환경 변수로 받습니다. 변수가 비어 있으면 바로 멈춥니다.

아직 보드가 서명을 검증하는 것은 아닙니다. 두 가지가 더 필요합니다. 먼저 U-Boot 설정에 `CONFIG_FIT_SIGNATURE=y`를 넣어 검증 코드를 켭니다. `am335x_evm_defconfig`에는 v2024.04 기준으로 이 줄이 없습니다. 그리고 공개키가 든 `u-boot-pubkey.dtb`를 U-Boot 바이너리 안에 넣습니다. U-Boot를 `EXT_DTB=`로 이 파일을 주고 다시 빌드하는데, Buildroot에서 U-Boot는 post-image보다 먼저 만들어집니다. 그래서 키가 든 디바이스 트리는 제품 키를 만들 때 한 번 준비해 두고, `BR2_TARGET_UBOOT_CUSTOM_MAKEOPTS`로 넘깁니다. 넣은 뒤 보드에서 다른 키의 이미지가 거부되는지 확인하는 과정은 [Bootloader Ch 16](/blog/embedded/bootloader/chapter16-verified-boot)에 있습니다. 여기서는 빌드 머신의 검증까지만 했습니다.

## 증상으로 찾기

| 보이는 것 | 원인 | 고칠 곳 |
|---|---|---|
| 두 번째 빌드부터 파일이 들어감 | post-image에서 `TARGET_DIR`에 씀 | post-build로 옮긴다 |
| 같은 줄이 빌드마다 늘어남 | post-build의 `>>` | 있는지 확인하고 더한다. 이미 쌓였다면 `make clean` |
| overlay에서 지운 파일이 이미지에 있음 | `output/target/`에 남아 있음 | `make clean`. 목록에 `absent`로 적는다 |
| post-build의 `chown`이 `Operation not permitted` | 일반 사용자로 실행됨 | device table |
| `/tmp`나 `/run`에 넣은 파일이 없음 | 이미지를 만들기 직전에 지움 | 부팅할 때 만들거나 다른 위치에 둔다 |
| 이미지의 소유자가 모두 빌드 사용자 | fakeroot 밖에서 이미지를 다시 만듦 | Buildroot가 만든 rootfs 이미지를 그대로 쓴다 |
| `Sign value: unavailable` | 서명 기능이 빠진 `mkimage` | U-Boot 빌드 디렉터리의 `mkimage` |

## 정리

- 파일의 내용은 post-build, 소유자와 권한은 device table, 완성된 이미지의 조립은 post-image에서 다룹니다.
- `output/target/`은 빌드 사이에 남습니다. 두 번 실행해도 결과가 같은 스크립트를 쓰고, 무언가를 뺐다면 `make clean` 뒤의 결과로 판단합니다.
- fakeroot가 기억한 소유자는 그 안에서 만든 이미지에만 남습니다.
- 이미지의 권한과 서명은 post-image에서 검사하고, 틀리면 0이 아닌 값으로 끝내 빌드를 멈춥니다.

## 다음 장 예고

[Ch 16: OTA](/blog/embedded/buildroot/chapter16-ota)에서는 여기서 만든 이미지를 이미 출하한 장치에 설치하고, 새 이미지로 부팅하지 못하면 이전 것으로 돌아가게 합니다.

## 관련 항목

- [Ch 7: 보드 customize](/blog/embedded/buildroot/chapter07-board-customize) — overlay와 device table의 문법, 스크립트가 받는 인자와 환경 변수
- [Ch 13: U-Boot 통합](/blog/embedded/buildroot/chapter13-uboot-integration) — 서명된 FIT를 읽을 U-Boot를 설정하는 쪽
- [Bootloader Ch 16: Verified Boot](/blog/embedded/bootloader/chapter16-verified-boot) — 키를 필수로 표시하지 않으면 생기는 일
- [Buildroot Manual — rootfs 고치기](https://buildroot.org/downloads/manual/manual.html#rootfs-custom) — 세 스크립트와 overlay의 공식 설명
- [Buildroot Manual — device table 문법](https://buildroot.org/downloads/manual/manual.html#makedev-syntax) — `|xattr`을 포함한 열의 뜻
