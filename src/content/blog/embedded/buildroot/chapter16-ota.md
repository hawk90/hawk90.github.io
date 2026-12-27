---
title: "Buildroot OTA 업데이트 — RAUC와 SWUpdate의 A/B 슬롯 연결"
slug: "embedded/buildroot/chapter16-ota"
date: 2026-05-19T09:16:00
description: "Buildroot에서 만든 루트 파일 시스템을 RAUC 번들로 묶고, U-Boot와 장치 설정이 같은 슬롯을 가리키는지 확인한 뒤 SWUpdate에서 달라지는 설치 대상 선택을 비교합니다."
series: "Buildroot Practical"
seriesOrder: 16
tags: [embedded, buildroot, ota, rauc, swupdate, mender, ab-update]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **지금 A에서 실행 중이면 새 이미지는 B에 쓰고, B에서 제품이 제 기능을 하는지 확인한 뒤에야 부팅 성공을 기록합니다.**

## 서명이 맞는데도 부팅하지 못하는 경우

새 버전을 설치한 장치가 재부팅한 뒤 돌아오지 않는다고 합시다. 서명은 맞았고 이미지도 전부 썼습니다. 그런데 부트로더는 A를 첫 번째 파티션으로 알고, 설치 프로그램은 두 번째 파티션으로 알고 있습니다. 첫 번째 파티션에 커널만 들어 있다면 정상 이미지를 두 번째 파티션에 써도 A로 부팅할 수 없습니다.

무선으로 새 버전을 배포하는 OTA(Over-the-Air) 업데이트에서 Buildroot가 맡는 일은 장치에 들어갈 프로그램과 설정을 넣고, 배포할 이미지를 만드는 일입니다. 이 장에서는 [15장의 이미지 생성 단계](/blog/embedded/buildroot/chapter15-post-build-deep)에서 출발해 **어디에 쓰고, 어디에서 부팅하고, 실패하면 어디로 돌아올지** 한 보드의 예로 맞춰 보겠습니다.

### 한 보드에서 쓰는 세 가지 이름

루트 파일 시스템(rootfs)을 두 벌 둡니다. 각각을 슬롯이라고 합니다. 아래 보드는 커널과 장치 트리를 공유하고 rootfs만 교체합니다. 두 버전이 같은 커널과 호환된다는 전제입니다.

| 파티션 | 용도 | RAUC의 슬롯 이름 | U-Boot가 넘길 인자 |
|---|---|---|---|
| `/dev/mmcblk0p1` | 공용 부팅 파일 | — | — |
| `/dev/mmcblk0p2` | rootfs A | `rootfs.0` | `root=/dev/mmcblk0p2 rauc.slot=A` |
| `/dev/mmcblk0p3` | rootfs B | `rootfs.1` | `root=/dev/mmcblk0p3 rauc.slot=B` |
| `/dev/mmcblk0p4` | 공용 데이터 | — | — |

`root=`는 Linux가 루트로 마운트할 장치를, `rauc.slot=`은 업데이트 도구 RAUC(Robust Auto-Update Controller)가 현재 슬롯으로 인식할 이름을 정합니다. 한쪽만 바꾸면 실행 중인 파티션을 비활성으로 잘못 판단할 수 있습니다.

> ⚠️ 장치 이름과 번호는 이 예제의 배치입니다. 실제 장치에서는 파티션 표와 마운트된 루트, 커널 인자, RAUC의 부팅 슬롯을 대조합니다. 하나라도 다르면 설치를 중단합니다. 공용 부팅 파일과 부트로더는 이번 업데이트 대상에서 제외합니다.

[4장의 QEMU 이미지](/blog/embedded/buildroot/chapter04-first-build)는 60 MB입니다. 슬롯마다 512 MB를 잡는다면 rootfs 두 벌에 1,024 MB가 필요합니다. 번들 다운로드 공간과 공유 데이터는 별도입니다. 슬롯이 넉넉해도 60 MB짜리 파일 시스템을 그대로 쓰면 파일 시스템도 60 MB입니다. RAUC 슬롯 설정에 `resize=true`를 넣으면 설치한 뒤 ext4를 슬롯 크기까지 늘립니다. RAUC가 장치에서 `resize2fs`를 실행하므로 Buildroot에서 `BR2_PACKAGE_E2FSPROGS=y`와 `BR2_PACKAGE_E2FSPROGS_RESIZE2FS=y`도 켭니다.

네 파티션은 첫 출하 이미지를 만들 때 [15장의 genimage](/blog/embedded/buildroot/chapter15-post-build-deep)로 함께 만듭니다. rootfs 부분은 다음과 같습니다.

```text
partition rootfs-A { image = "rootfs.ext4"; size = 512M; }
partition rootfs-B { image = "rootfs.ext4"; size = 512M; }
```

출하한 뒤에는 파티션 크기를 바꾸기 어려우므로 앞으로 커질 이미지까지 생각해 크기를 정합니다.

## 어떤 도구가 설치 대상을 고를까

[Buildroot 2026.02.3의 패키지](https://github.com/buildroot/buildroot/tree/2026.02.3/package)를 기준으로 보면 다음과 같습니다.

| 도구 | 빌드할 패키지 | 선택할 만한 경우 |
|---|---|---|
| RAUC 1.15.2 | `BR2_PACKAGE_RAUC` | 장치에 A와 B를 선언해 두고 같은 번들로 반대편 rootfs를 갱신할 때 |
| SWUpdate 2025.05 | `BR2_PACKAGE_SWUPDATE` | 장치별로 이미지와 파일, 스크립트를 조합하고 설치 대상을 직접 지정할 때 |
| Mender 3.5.3 | `BR2_PACKAGE_MENDER` | Mender의 장치 클라이언트와 배포 관리 서버를 함께 운영할 때 |

이 보드에는 A에서 B로 갈 때도, B에서 A로 갈 때도 같은 rootfs를 전달하는 RAUC를 고릅니다. 뒤에서 같은 배치를 SWUpdate로 표현할 때 달라지는 점을 봅니다. 서버 운영과 다운로드 재개 정책은 여기서 다루지 않습니다.

## RAUC에서 빌드 머신과 장치가 맡는 일

Buildroot 설정에서 `BR2_PACKAGE_HOST_RAUC`는 빌드 머신에 번들을 만드는 명령을, `BR2_PACKAGE_RAUC`는 대상 장치에 설치 프로그램을 넣습니다. 빌드 머신에 명령이 있다고 장치에도 들어간 것은 아닙니다.

```text
BR2_PACKAGE_HOST_RAUC=y
BR2_PACKAGE_RAUC=y
BR2_PACKAGE_LIBUBOOTENV=y
BR2_ROOTFS_OVERLAY="board/myboard/overlay"
BR2_ROOTFS_POST_IMAGE_SCRIPT="board/myboard/post-image.sh"
```

이 다섯 줄은 기존 보드 설정에서 확인할 항목입니다. RAUC는 U-Boot의 부팅 순서를 `fw_printenv`와 `fw_setenv`로 읽고 쓰는데, `BR2_PACKAGE_RAUC`를 골라도 이 도구가 함께 선택되지는 않습니다. 그래서 `BR2_PACKAGE_LIBUBOOTENV`를 직접 켭니다. 이미 다른 오버레이나 스크립트를 쓰고 있다면 기존 목록에 추가합니다. [RAUC 통합 문서](https://rauc.readthedocs.io/en/v1.15.2/integration.html)에 따라 대상 커널의 루프 장치(`CONFIG_BLK_DEV_LOOP`), SquashFS(`CONFIG_SQUASHFS`)와 무결성 검사 기능(`CONFIG_MD`, `CONFIG_BLK_DEV_DM`, `CONFIG_DM_VERITY`, `CONFIG_CRYPTO_SHA256`)도 준비합니다.

### 장치에 넣을 파일

[오버레이](/blog/embedded/buildroot/chapter07-board-customize)는 빌드할 때 루트 파일 시스템에 그대로 복사되는 디렉터리입니다. `board/myboard/overlay/etc/rauc/system.conf`를 다음과 같이 두면 장치에서는 `/etc/rauc/system.conf`가 됩니다.

```ini
[system]
compatible=myboard-v1
bootloader=uboot
bundle-formats=verity
boot-attempts=3
boot-attempts-primary=3

[keyring]
path=/etc/rauc/ca.cert.pem

[slot.rootfs.0]
device=/dev/mmcblk0p2
type=ext4
bootname=A

[slot.rootfs.1]
device=/dev/mmcblk0p3
type=ext4
bootname=B
```

`bootname`이 앞 표의 `rauc.slot`과 연결됩니다. `compatible`은 번들이 어느 제품용인지 확인하는 이름입니다. 이 보드에서는 `myboard-v1`만 받습니다. `bundle-formats=verity`는 허용할 번들 형식을 하나로 제한합니다.

`[keyring]`에는 서명자를 신뢰할지 판단할 기준이 되는 인증서를 지정합니다. 여기서는 서명용 인증서를 발급한 인증 기관(CA, Certificate Authority)의 공개 인증서를 오버레이의 `etc/rauc/ca.cert.pem`에 둡니다. 서명용 개인 키와 CA 개인 키는 장치에 넣지 않습니다.

시험용 CA와 서명 인증서를 만드는 명령은 [BSP 18장](/blog/embedded/bsp/chapter18-ota-recovery)에 있습니다. 그 글은 CA와 서명 인증서 사이에 중간 인증서를 하나 더 둡니다. 그대로 만들었다면 뒤에 나오는 `rauc bundle` 명령에 `--intermediate=int.crt`를 추가하고, 장치에는 `root.crt`를 `ca.cert.pem`으로 넣습니다.

또 필요한 파일은 U-Boot 환경의 위치를 적은 `/etc/fw_env.config`입니다. `libubootenv` 패키지는 도구만 설치하고 이 파일은 만들지 않으므로 오버레이에 직접 넣습니다. [13장의 환경 변수 설정](/blog/embedded/buildroot/chapter13-uboot-integration)에서 보드별 저장 위치와 크기를 확인합니다. 부트로더와 Linux가 같은 환경을 보고 있어야 다음 부팅을 바꿀 수 있습니다. 환경을 기록하다 전원이 끊기면 슬롯 정보가 깨질 수 있습니다. U-Boot에서 `CONFIG_SYS_REDUNDAND_ENVIRONMENT=y`와 `CONFIG_ENV_OFFSET_REDUND`를 설정해 부트로더와 겹치지 않는 곳에 사본을 두 벌 둡니다. `/etc/fw_env.config`에도 두 위치를 한 줄씩 적습니다.

### 현재 슬롯 대조하기

장치에서 읽기만 하는 확인 절차입니다. `findmnt`가 없는 작은 시스템이라면 `/proc/self/mountinfo`에서 루트 마운트의 장치 번호를 찾아 실제 파티션과 대조합니다.

```bash
cat /proc/cmdline
findmnt -n -o SOURCE /
rauc status
fw_printenv BOOT_ORDER BOOT_A_LEFT BOOT_B_LEFT
```

예를 들어 `rauc.slot=A`라면 루트 장치는 `p2`이고 RAUC는 `rootfs.0`으로 부팅했다고 표시해야 합니다. 반면 `BOOT_ORDER`는 **다음에 시도할 순서**입니다. B를 설치한 뒤 재부팅하기 전에는 A가 실행 중이어도 `B A`가 맞습니다.

### 번들에 넣을 파일

빌드 머신에는 `board/myboard/rauc/manifest.raucm`을 둡니다. 다음은 4장의 이미지로 만든 시험 번들에 사용한 내용입니다.

```ini
[update]
compatible=myboard-v1
version=2026.11.16-1
description=test bundle

[bundle]
format=verity

[image.rootfs]
filename=rootfs.ext4
```

여기에는 `/dev/mmcblk0p3`도 `B`도 없습니다. `[image.rootfs]`는 이미지가 들어갈 슬롯의 종류를 지정합니다. 장치가 현재 슬롯을 알아낸 뒤 같은 종류의 비활성 슬롯을 고릅니다. A와 B 모두 같은 파일을 받을 수 있는 이유입니다.

`verity` 형식에서는 커널의 dm-verity가 번들 안의 압축 파일 시스템을 읽을 때 블록의 무결성을 확인합니다. [번들의 무결성 검사](https://rauc.readthedocs.io/en/v1.15.2/advanced.html)는 설치 후 매번 부팅하는 rootfs까지 자동으로 보호하지는 않습니다.

## 60 MB 이미지가 1.97 MB 번들이 된 이유

[4장](/blog/embedded/buildroot/chapter04-first-build)에서 만든 `rootfs.ext2`는 이름과 달리 ext4 형식이고 `rootfs.ext4`는 이 파일을 가리키는 링크입니다. 파일 크기는 62,914,560 B지만 부팅해서 확인한 실제 사용량은 약 4.1 MB였습니다.

해당 빌드 트리에서 `make host-rauc`로 만든 `rauc 1.15.2`의 기록을 보겠습니다. `bundle/`에 `rootfs.ext4`와 `manifest.raucm` 두 파일을 넣었습니다. `keys/device.cert.pem`은 시험용 서명 인증서, `keys/device.key.pem`은 해당 개인 키, `keys/root.cert.pem`은 장치에도 넣은 시험용 CA 인증서입니다.

```text
$ rauc bundle --cert=keys/device.cert.pem --key=keys/device.key.pem bundle myboard.raucb
Creating 'verity' format bundle
rauc-Message: 07:21:45.147: No keyring given, skipping signature verification
$ ls -l myboard.raucb
-rw-r--r-- 1 br br 2066370 Nov 16 07:21 myboard.raucb
```

`skipping signature verification`이 눈에 띕니다. 이 호출에는 서명할 키와 인증서만 주었습니다. 장치에서 신뢰할 인증서로 서명을 검증하는 단계가 남아 있습니다. 같은 시험에서 `rauc info`를 실행한 출력 중 필요한 부분입니다.

```text
$ rauc info --keyring=keys/root.cert.pem myboard.raucb
rauc-Message: 07:21:45.153: Verified inline signature by 'CN = myboard-v1 build'
Compatible:     'myboard-v1'
Version:        '2026.11.16-1'
...
Bundle Format:  verity
...
  Verity Size:  20480
...
    Filename:  rootfs.ext4
    Type:      ext4 (detected)
...
    Size:      62.9 MB (62914560 bytes)
```

도구는 62,914,560 B를 십진 단위로 62.9 MB라 표시합니다. 1 MB를 1,024 × 1,024 B로 세면 원본은 60 MB, 번들 2,066,370 B는 약 1.97 MB입니다. 비어 있는 공간이 많은 이미지를 SquashFS로 압축한 결과입니다. 이미 압축된 영상으로 가득 찬 이미지가 이만큼 줄어든다고 기대하기는 어렵습니다.

**다운로드 공간은 번들 크기, 슬롯은 풀린 이미지 크기**로 계산합니다. 예를 들어 32 MB 슬롯은 이 번들을 파일로 저장할 수 있어도 60 MB 이미지를 설치할 수 없습니다.

같은 번들에 다른 인증 기관의 인증서를 주면 이 시험에서는 다음 오류가 났습니다.

```text
$ rauc info --keyring=other.pem myboard.raucb
rauc-Message: 07:21:45.190: Verifying bundle signature...
signature verification failed: Verify error: unable to get local issuer certificate
```

이 메시지가 나오면 장치의 CA 인증서와 서명 인증서의 발급자, 중간 인증서 누락을 먼저 살핍니다. 유효 기간 관련 오류라면 장치의 시계도 봅니다. 이 시험의 서명 인증서는 2026년 11월 16일 07:21:44 UTC부터 유효했습니다. 시계가 그보다 과거라면 신뢰할 수 있는 시각을 확보한 뒤 다시 검증합니다.

### 매번 같은 파일로 서명하고 검증하기

아래는 앞의 두 단계를 합친 `board/myboard/post-image.sh` 예입니다. `RAUC_CERT`와 `RAUC_KEY`는 빌드 환경에서 보호하는 서명 인증서와 개인 키의 절대 경로입니다. 중간 인증서를 쓴다면 그 경로를 `RAUC_INTERMEDIATE`에 넣습니다. 오버레이가 반영된 `TARGET_DIR`에서 장치용 CA 인증서를 읽습니다.

```bash
#!/bin/sh
set -eu
: "${BINARIES_DIR:?}" "${HOST_DIR:?}" "${TARGET_DIR:?}"
: "${RAUC_CERT:?}" "${RAUC_KEY:?}"
board=$(dirname "$0")
rauc="$HOST_DIR/bin/rauc"
ca="$TARGET_DIR/etc/rauc/ca.cert.pem"
work=$(mktemp -d "$BINARIES_DIR/.rauc.XXXXXX")
trap 'rm -rf "$work"' EXIT

mkdir "$work/input"
cp "$BINARIES_DIR/rootfs.ext4" "$work/input/rootfs.ext4"
cp "$board/rauc/manifest.raucm" "$work/input/"
"$rauc" bundle --cert="$RAUC_CERT" --key="$RAUC_KEY" \
    ${RAUC_INTERMEDIATE:+--intermediate="$RAUC_INTERMEDIATE"} \
    "$work/input" "$work/myboard.raucb"
"$rauc" info --keyring="$ca" "$work/myboard.raucb"
mv "$work/myboard.raucb" "$BINARIES_DIR/myboard.raucb"
```

새 번들이 검증되기 전까지는 같은 디렉터리의 이전 파일을 건드리지 않습니다. 빌드가 실패했다면 이전 파일이 남아 있을 수 있으므로 배포 단계는 이번 빌드의 성공 여부와 버전을 확인해야 합니다. 시험용 인증서와 양산용 인증서는 분리하고, 서명 키 교체 때는 이미 배포된 장치가 다음 버전의 서명을 검증할 수 있는지도 확인합니다.

## B로 세 번 부팅해도 정상 동작을 확인하지 못했다면

앞에서 대조한 슬롯 이름이 모두 맞으면 장치에서 번들을 설치합니다.

```bash
rauc install /data/myboard.raucb
fw_printenv BOOT_ORDER BOOT_B_LEFT
```

A에서 실행 중이었다면 [설치 명령](https://rauc.readthedocs.io/en/v1.15.2/using.html#installing-bundles)은 B에 이미지를 쓰고 다음 부팅 순서를 바꿉니다. 재부팅하기 전에 `BOOT_ORDER=B A`와 `BOOT_B_LEFT=3`이 저장됐는지 확인합니다. 설치부터 롤백까지는 이 글에서 실행하지 않았고, RAUC 문서와 소스를 기준으로 적었습니다.

![A에서 B를 설치한 뒤 매번 B의 남은 횟수를 하나씩 줄인다. 상태 점검을 통과하면 세 번으로 복원하고, 확정 없이 기회를 다 쓰면 A로 부팅한다.](/images/blog/buildroot/diagrams/chapter16-ota-trials.svg)

[RAUC의 U-Boot 연동](https://rauc.readthedocs.io/en/v1.15.2/integration.html#set-up-u-boot-boot-script-for-rauc)은 부팅 순서 `BOOT_ORDER`와 슬롯별 남은 횟수 `BOOT_A_LEFT`, `BOOT_B_LEFT`를 사용합니다. 위 설정에서 `boot-attempts-primary`는 새로 우선할 슬롯에 줄 횟수이고, `boot-attempts`는 정상으로 확인한 슬롯에 다시 채울 횟수입니다.

이 값을 읽어 슬롯을 고르는 일은 U-Boot 스크립트가 합니다. Buildroot나 RAUC가 자동으로 넣어 주지 않으므로 직접 준비해야 합니다. RAUC의 [예제 `contrib/uboot.sh`](https://github.com/rauc/rauc/blob/v1.15.2/contrib/uboot.sh)는 A를 `p1`, B를 `p2`로 부팅합니다. **그대로 복사하면 이 글 첫머리의 사고가 납니다.** 아래는 이 보드의 `p2`와 `p3`에 맞춘 것입니다. `boot.cmd`로 저장하고 [13장의 부팅 스크립트 설정](/blog/embedded/buildroot/chapter13-uboot-integration)으로 `boot.scr`를 만들어 공용 부팅 파티션에 넣습니다. 보드의 `bootcmd`가 이 파일을 실행하는지도 확인합니다. U-Boot 설정에는 `CONFIG_CMD_SETEXPR=y`가 필요합니다.

```text
test -n "${BOOT_ORDER}" || setenv BOOT_ORDER "A B"
test -n "${BOOT_A_LEFT}" || setenv BOOT_A_LEFT 3
test -n "${BOOT_B_LEFT}" || setenv BOOT_B_LEFT 3

setenv bootargs
for BOOT_SLOT in "${BOOT_ORDER}"; do
  if test "x${bootargs}" != "x"; then
    # skip remaining slots
  elif test "x${BOOT_SLOT}" = "xA"; then
    if test 0x${BOOT_A_LEFT} -gt 0; then
      setexpr BOOT_A_LEFT ${BOOT_A_LEFT} - 1
      setenv bootargs "${default_bootargs} root=/dev/mmcblk0p2 rauc.slot=A"
    fi
  elif test "x${BOOT_SLOT}" = "xB"; then
    if test 0x${BOOT_B_LEFT} -gt 0; then
      setexpr BOOT_B_LEFT ${BOOT_B_LEFT} - 1
      setenv bootargs "${default_bootargs} root=/dev/mmcblk0p3 rauc.slot=B"
    fi
  fi
done

if test -n "${bootargs}"; then
  saveenv
  run boot_kernel
else
  echo "No valid slot found, resetting tries to 3"
  setenv BOOT_A_LEFT 3
  setenv BOOT_B_LEFT 3
  saveenv
  reset
fi
```

횟수가 남은 첫 슬롯을 고르고, **커널을 실행하기 전에 횟수를 줄여 저장**합니다. `default_bootargs`와 `boot_kernel`에는 보드에 맞는 공통 인자와 커널 부팅 명령을 넣습니다. 예제처럼 두 슬롯의 기회가 모두 없으면 횟수를 되돌리고 다시 시작하는데, 둘 다 고장 난 장치라면 재부팅만 되풀이합니다. 이 스크립트는 보드에서 실행하지 않았습니다. 같은 구조를 QEMU에서 돌린 출력은 [부트로더 17장](/blog/embedded/bootloader/chapter17-ab-update)에 있습니다.

아래 표는 A에 기회가 세 번 남아 있고 B를 설치한 직후부터 시작합니다.

| 시점 | `BOOT_ORDER` | A 잔여 | B 잔여 | 다음 동작 |
|---|---|---:|---:|---|
| 설치 성공 직후 | `B A` | 3 | 3 | 재부팅 |
| B로 첫 시도 | `B A` | 3 | 2 | `p3`로 부팅 |
| 확정 없이 재부팅 | `B A` | 3 | 1 | `p3` 재시도 |
| 다시 확정 없이 재부팅 | `B A` | 3 | 0 | `p3` 마지막 시도 |
| 세 번째도 실패하고 재부팅 | `B A` | 2 | 0 | B를 건너뛰고 `p2`로 부팅 |

B의 횟수가 0이 된 순간에도 마지막 기회로 B가 실행 중일 수 있습니다. 그때 정상 동작을 확인하고 `rauc status mark-good`을 호출하면 B의 기회가 다시 세 번으로 찹니다. A로 돌아왔다면 A도 점검을 거쳐 성공을 기록합니다. 두 슬롯 모두 부팅하지 못할 때 쓸 복구 경로는 따로 준비합니다.

### 무엇을 확인하고 성공을 기록할까

센서 값을 저장하는 장치라면 서비스가 시작됐다는 사실만으로 부족합니다. 새 버전이 설정을 읽고, 센서에서 정상 샘플을 한 번 받고, 공유 데이터 영역에 기록할 수 있어야 합니다. 이 검사를 통과한 뒤 [부팅 성공을 알리는 명령](https://rauc.readthedocs.io/en/v1.15.2/using.html)을 실행합니다. 명령 자체가 실패했다면 확정되지 않은 상태로 처리합니다.

업데이트한 직후에 한 번만 부르면 안 됩니다. U-Boot는 정상으로 부팅할 때도 횟수를 하나씩 줄입니다. 다시 채우지 않으면 멀쩡한 슬롯도 몇 번 껐다 켜는 사이에 기회를 다 씁니다. 그래서 부팅할 때마다 다음 스크립트를 실행합니다. `health-check.sh`는 제품에서 만드는 검사 프로그램입니다.

```bash
#!/bin/sh
set -eu
/usr/local/bin/health-check.sh
rauc status mark-good
```

Buildroot의 기본 init인 BusyBox를 쓴다면 이 파일을 오버레이의 `etc/init.d/S99mark-good`에 두고 실행 권한을 줍니다. BusyBox는 `S`로 시작하는 파일을 번호 순서로 실행하므로 검사할 서비스보다 뒤 번호를 씁니다. systemd를 쓴다면 필요한 서비스가 모두 뜬 뒤에 실행되도록 `After=`로 순서를 정합니다.

실패한 채 계속 켜져 있으면 부팅 횟수는 줄지 않습니다. 진단 결과를 보관하고 재시작할 책임을 어디에 둘지 정합니다. 프로그램이 아예 멎는 경우에는 정상 동작을 확인한 쪽에서만 감시 타이머(watchdog)를 갱신해야 리셋이 일어납니다.

**A로 돌아가도 공유 데이터는 그대로 남습니다.** B가 설정 파일을 A가 읽을 수 없는 형식으로 바꿨다면 A를 부팅해도 제품은 복구되지 않습니다. 첫 부팅에서는 이전 형식의 사본을 보존하고, A가 그 사본으로 동작하는지까지 복구 시험에 넣습니다.

## SWUpdate에서는 누가 B를 고를까

[Buildroot의 SWUpdate 기본 설정](https://github.com/buildroot/buildroot/blob/2026.02.3/package/swupdate/swupdate.config)에는 `CONFIG_BOOTLOADER_NONE=y`가 들어 있습니다. Buildroot가 `libubootenv`를 함께 빌드해도 기본 설정만으로 U-Boot 환경을 바꾸지는 않습니다.

아래 SWUpdate 설정과 명령은 2025.05 문서와 소스에 맞춰 쓴 예이며 이 글에서 실행하지 않았습니다. 이 예에서는 다음처럼 [제품용 설정](https://github.com/buildroot/buildroot/blob/2026.02.3/package/swupdate/Config.in)을 따로 둡니다. 설정 파일 안에서는 libconfig 파서와 원시 이미지 쓰기, OpenSSL을 쓰는 서명 검증을 켭니다.

```text
BR2_PACKAGE_SWUPDATE=y
BR2_PACKAGE_SWUPDATE_CONFIG="board/myboard/swupdate/swupdate.config"
BR2_PACKAGE_LIBCONFIG=y
BR2_PACKAGE_OPENSSL=y
```

[SWUpdate 2025.05의 설정](https://github.com/sbabic/swupdate/blob/2025.05/bootloader/Kconfig)에서 U-Boot를 쓰려면 `CONFIG_UBOOT`를 켜고 기본 인터페이스로 지정하거나 실행할 때 `-B uboot`로 선택합니다. 서명 방식이 CMS(Cryptographic Message Syntax)라면 `CONFIG_SIGNED_IMAGES`와 `CONFIG_SIGALG_CMS`를 켭니다. 신뢰할 인증서는 장치에 두고 실행할 때 `-k`로 경로를 지정합니다. 지정하지 않으면 SWUpdate가 [설치를 시작하지 않고 멈춥니다](https://github.com/sbabic/swupdate/blob/2025.05/doc/source/signed_images.rst).

### 같은 이미지에 설치 대상 두 개를 선언합니다

SWUpdate의 설치 설명 파일 `sw-description` 일부입니다. [소프트웨어 모음과 모드](https://github.com/sbabic/swupdate/blob/2025.05/doc/source/sw-description.rst)를 써서 `stable,to-a`와 `stable,to-b`를 구분했습니다. 각각 어디에 쓸지만 보여 주기 위해 부팅 순서 변경은 아직 넣지 않았습니다.

```text
software = {
    version = "2026.11.16-1";
    stable = {
        to-a: {
            images: ( {
                filename = "rootfs.ext4";
                type = "raw";
                device = "/dev/mmcblk0p2";
                sha256 = "@ROOTFS_SHA256@";
            } );
        };
        to-b: {
            images: ( {
                filename = "rootfs.ext4";
                type = "raw";
                device = "/dev/mmcblk0p3";
                sha256 = "@ROOTFS_SHA256@";
            } );
        };
    };
};
```

A에서 실행 중이라고 확인했을 때만 `--select stable,to-b`를 선택합니다. B에서 실행 중이면 `--select stable,to-a`입니다. 이 결정을 내리는 것은 SWUpdate를 호출하는 제품 코드입니다. 현재 슬롯을 확인할 수 없거나 선택한 장치가 사용 중이라면 어느 쪽도 쓰지 않습니다.

이 설명에는 부팅 순서를 바꿀 값이 없습니다. 앞의 U-Boot 정책과 연결하려면 모드별로 `bootenv`를 추가해 이미지 설치 뒤 해당 슬롯의 남은 기회와 `BOOT_ORDER`를 갱신해야 합니다. B를 설치했다면 `fw_printenv`로 `BOOT_B_LEFT=3`과 `BOOT_ORDER=B A`가 저장됐는지 확인합니다. SWUpdate만 쓰는 보드에서는 부팅 성공을 기록할 프로그램도 필요합니다.

RAUC의 `compatible`에 해당하는 제품 확인도 이 예에는 없습니다. 다른 보드용 파일을 거르려면 `CONFIG_HW_COMPATIBILITY`를 켜고 `hardware-compatibility`를 적습니다.

### 서명한 설명 파일을 첫 번째에 둡니다

[서명된 SWUpdate 파일](https://github.com/sbabic/swupdate/blob/2025.05/doc/source/signed_images.rst)은 여러 파일을 순서대로 담는 CPIO(Copy In and Out) 아카이브입니다. 이미지의 해시를 설명 파일에 채운 다음 그 설명 파일에 서명합니다. 파일 목록을 이름순으로 정렬하면 `rootfs.ext4`가 먼저 올 수 있어 순서를 명시합니다.

빈 작업 디렉터리에 `rootfs.ext4`를 복사하고 앞의 예시를 `sw-description.in`으로 저장합니다. `SWUPDATE_CERT`와 `SWUPDATE_KEY`는 서명용 인증서와 개인 키 경로입니다. SWUpdate는 기본으로 `extendedKeyUsage=emailProtection`인 서명 인증서를 요구합니다. 코드 서명용 인증서를 쓴다면 `swupdate.cfg`의 `cert-purpose`도 맞춥니다.

```bash
#!/bin/sh
set -eu
: "${SWUPDATE_CERT:?}" "${SWUPDATE_KEY:?}"
sum=$(sha256sum rootfs.ext4)
sed "s/@ROOTFS_SHA256@/${sum%% *}/g" sw-description.in > sw-description
openssl cms -sign -binary -nosmimecap -outform DER \
    -in sw-description -out sw-description.sig \
    -signer "$SWUPDATE_CERT" -inkey "$SWUPDATE_KEY"
printf '%s\n' sw-description sw-description.sig rootfs.ext4 |
    cpio -o -H crc > myboard.swu
cpio -it < myboard.swu
```

목록은 `sw-description`, `sw-description.sig`, `rootfs.ext4` 순서여야 합니다. 순서가 맞더라도 서명 검증, 설치 대상 선택과 부팅 환경 갱신은 각각 확인해야 합니다.

## 정리

이 보드에서는 장치가 현재 슬롯을 알아내고 같은 번들을 반대편에 쓸 수 있어 RAUC를 골랐습니다. SWUpdate에서는 제품 코드가 현재 슬롯을 확인하고 그에 맞는 모드를 선택합니다. 두 경우 모두 설치를 마친 시점과 새 버전이 현장에서 제 역할을 하기 시작한 시점을 구분합니다.

여기서 실측한 범위는 빌드 머신에서 RAUC 번들을 만들고 인증서를 바꿔 검증한 부분입니다. 보드에 적용할 때는 B 설치 중 전원이 끊긴 경우, B가 부팅만 되고 센서가 동작하지 않는 경우, A로 돌아온 뒤 기존 데이터를 읽는 경우를 나눠 확인합니다.

## 다음 장

[17장 Buildroot SDK 생성과 배포](/blog/embedded/buildroot/chapter17-sdk)에서는 이미지와 함께 배포할 개발 도구를 `make sdk`로 묶고, 응용 프로그램을 같은 도구로 빌드합니다.

## 관련 항목

- [18장 보안과 CVE 추적](/blog/embedded/buildroot/chapter18-security-cve)에서 배포 이미지에 들어간 패키지와 알려진 취약점을 대조합니다.
- [부트로더의 A/B 부팅 이중화](/blog/embedded/bootloader/chapter17-ab-update)는 부팅 횟수와 슬롯별 남은 기회가 어떻게 다른지 보여 줍니다. 이 글과 파티션 배치가 다릅니다.
- [부트로더에서 본 RAUC와 SWUpdate](/blog/embedded/bootloader/chapter20-rauc-swupdate)는 QEMU에서 실제로 설치해 U-Boot 환경이 바뀐 결과와, SWUpdate가 기본값에서 `bootenv`를 적용하지 않은 사례를 보여 줍니다.
- [BSP의 OTA와 현장 복구](/blog/embedded/bsp/chapter18-ota-recovery)는 두 슬롯 모두 부팅에 실패했을 때 쓸 복구 경로를 다룹니다.
