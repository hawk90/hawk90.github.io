---
title: "Buildroot 커널 Customize — defconfig fragment와 DTS 통합"
slug: "embedded/buildroot/chapter12-kernel-customize"
date: 2026-05-19T09:12:00
description: "fragment에 적은 커널 옵션이 최종 .config에서 사라지는 네 가지 경로를 재현하고, 빠진 옵션이 있으면 빌드를 멈추는 검사를 Buildroot에 넣습니다. 커널 소스 고르기, 외부 DTS와 커널 모듈 추가도 다룹니다."
series: "Buildroot Practical"
seriesOrder: 12
tags: [embedded, buildroot, linux-kernel, defconfig, device-tree]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **fragment에 적은 옵션은 커널에 하는 부탁입니다. 들어갔는지는 최종 `.config`만 말해 줍니다.** Buildroot는 부탁이 거절돼도 멈추지 않으므로, 확인하는 단계를 직접 넣습니다.

## 어떤 문제를 푸는가

게이트웨이 보드에 올릴 커널을 준비한다고 합시다. 읽기 전용 루트 파일시스템을 쓰려고 squashfs의 zstd 압축을, 응답 시간을 맞추려고 실시간 커널을, 그리고 16 KB 페이지를 켜려고 합니다. 커널 설정 전체를 복사하지 않고 바꿀 줄만 파일에 적었습니다. 이런 파일을 fragment라고 합니다.

```text title="board/acme/linux-gw.config"
CONFIG_SQUASHFS=y
CONFIG_SQUASHFS_ZST=y
CONFIG_PREEMPT_RT=y
CONFIG_ARM64_16K_PAGES=y
```

Buildroot 설정에 이 파일을 지정하고 빌드하면 오류도 경고도 없이 끝납니다. 그런데 커널에 들어간 것은 첫 줄 하나뿐입니다. 나머지 세 줄은 서로 다른 이유로 빠졌습니다. 이 글은 세 줄이 각각 어디서 사라졌는지 따라가고, **빠진 줄이 있으면 빌드가 멈추게** 만듭니다. 그다음 같은 외부 트리에 디바이스 트리와 커널 모듈을 더합니다.

기준은 **Buildroot 2026.02.3**의 `qemu_aarch64_virt_defconfig`와 Linux 6.18.7입니다. 커널 옵션 자체를 고르는 방법과 `depends on`, `select`의 뜻은 [BSP Ch 8](/blog/embedded/bsp/chapter08-kernel-config)에서 다룹니다.

## 커널 소스와 base 설정 고르기

fragment는 혼자 쓰이지 않고 어떤 설정 위에 얹힙니다. 먼저 무엇을 바탕으로 삼을지 정합니다.

| 소스 옵션 (`BR2_LINUX_KERNEL_` 생략) | 고르는 경우 | 버전이 바뀌는 때 |
|---|---|---|
| `LATEST_VERSION` | 시험용. 2026.02.3에서는 6.19.14 | Buildroot를 올릴 때 |
| `CUSTOM_VERSION` | 공식 커널의 버전을 고정한다. 제품이라면 여기서 시작한다 | 값을 고칠 때 |
| `CUSTOM_GIT` | 칩 회사의 포크를 쓴다 | commit hash로 적었다면 값을 고칠 때 |
| `CUSTOM_TARBALL` | 압축 파일로만 받은 소스 | URL이 가리키는 파일이 바뀔 때 |

공식 커널은 `BR2_LINUX_KERNEL_CUSTOM_VERSION=y`와 `BR2_LINUX_KERNEL_CUSTOM_VERSION_VALUE="6.18.7"`을 함께 적습니다. Git이라면 주소와 버전을 적습니다. NXP의 `lf-6.6.23-2.0.0` 태그가 가리키는 commit으로 고정한 예입니다.

```text
BR2_LINUX_KERNEL_CUSTOM_GIT=y
BR2_LINUX_KERNEL_CUSTOM_REPO_URL="https://github.com/nxp-imx/linux-imx.git"
BR2_LINUX_KERNEL_CUSTOM_REPO_VERSION="b586a521770e508d1d440ccb085c7696b9d6d387"
```

태그나 브랜치 이름도 받아 주지만 저장소 주인이 옮길 수 있으므로 제품에는 commit hash를 씁니다. 받은 소스의 hash는 `BR2_GLOBAL_PATCH_DIR`로 정한 디렉터리의 `linux/linux.hash`에 적습니다([Ch 5](/blog/embedded/buildroot/chapter05-package-system)).

커널에 얹을 패치도 같은 `linux/`에 번호를 붙여 둡니다.

```text
board/acme/patches/
└── linux/
    ├── 0001-net-stmmac-fix-reset-delay.patch
    ├── 0002-iio-add-acme-sensor.patch
    └── linux.hash
```

```text
BR2_GLOBAL_PATCH_DIR="$(BR2_EXTERNAL_ACME_PATH)/board/acme/patches"
```

압축을 푼 뒤 이름순으로 적용하고, 하나라도 맞지 않으면 빌드가 멈춥니다. `linux/6.18.7/`처럼 버전 이름의 디렉터리가 있으면 그 안의 것만 씁니다. defconfig에 이미 `BR2_GLOBAL_PATCH_DIR` 값이 있으면 공백으로 나눠 뒤에 더합니다. 이미 푼 소스에는 새 패치가 들어가지 않으므로 `make linux-dirclean`부터 다시 합니다.

base 설정도 셋 중 하나를 고릅니다.

| 옵션 (`BR2_LINUX_KERNEL_` 생략) | base가 되는 것 |
|---|---|
| `USE_ARCH_DEFAULT_CONFIG` | 아키텍처의 기본 설정. arm64라면 `arch/arm64/configs/defconfig` |
| `USE_DEFCONFIG` + `DEFCONFIG="omap2plus"` | 커널 소스의 `omap2plus_defconfig`. 이름에서 `_defconfig`는 뺀다 |
| `USE_CUSTOM_CONFIG` + `CUSTOM_CONFIG_FILE="…"` | 내가 가진 파일. QEMU 설정은 `board/qemu/aarch64-virt/linux.config`를 쓴다 |

칩에 맞는 defconfig가 커널에 있으면 그것을 base로 두고 바꿀 것만 fragment에 적습니다. 커널을 올릴 때 기본값의 변화를 자동으로 따라가고, 우리가 바꾼 것이 무엇인지도 파일에 그대로 남습니다.

```text
BR2_LINUX_KERNEL_CONFIG_FRAGMENT_FILES="$(BR2_EXTERNAL_ACME_PATH)/board/acme/linux-gw.config"
```

여러 개를 적을 때는 공백으로 나눕니다. `BR2_EXTERNAL_ACME_PATH`는 [Ch 6](/blog/embedded/buildroot/chapter06-br2-external)에서 만든 외부 트리의 위치입니다.

## 적은 옵션이 사라지는 곳

fragment가 최종 `.config`가 되기까지 세 단계를 거칩니다. 아래쪽 상자가 각 단계에서 값이 없어지는 방식입니다.

![base 설정과 fragment가 합치기, olddefconfig, Buildroot 보정을 차례로 거쳐 최종 .config가 되는 흐름. 단계마다 값이 빠지는 이유가 하나씩 달려 있다](/images/blog/buildroot/diagrams/chapter12-kernel-config.svg)

처음의 네 줄로 설정 단계를 돌렸을 때 나온 출력 전부입니다. 경로만 줄였습니다.

```text
Using output/build/linux-6.18.7/.config as base
Merging .../board/acme/linux-gw.config
#
# merged configuration written to output/build/linux-6.18.7/.config (needs make)
#
#
# configuration written to .config
#
>>> linux 6.18.7 Updating kernel config with fixups
#
# configuration written to .config
#
>>> linux 6.18.7 Configuring
```

문제가 있다는 말은 어디에도 없습니다. 결과를 봐야 압니다.

```text
$ grep -E 'SQUASHFS(_ZST|_ZSTD)?=|PREEMPT_RT|EXPERT|ARM64_(4|16)K_PAGES' output/build/linux-6.18.7/.config
# CONFIG_RCU_EXPERT is not set
# CONFIG_EXPERT is not set
CONFIG_ARM64_4K_PAGES=y
# CONFIG_ARM64_16K_PAGES is not set
CONFIG_SQUASHFS=y
```

### 없는 이름과 꺼진 의존성

`CONFIG_SQUASHFS_ZST`는 오타입니다. 진짜 이름은 `CONFIG_SQUASHFS_ZSTD`입니다. 커널이 모르는 이름은 두 번째 단계인 `olddefconfig`가 버립니다.

`CONFIG_PREEMPT_RT`는 이름이 맞지만 `depends on EXPERT`라는 조건이 있습니다. base가 `EXPERT`를 켜지 않았으므로 역시 버려집니다. `CONFIG_EXPERT=y`를 함께 적어야 합니다.

BSP Ch 8에서 본 `merge_config.sh`는 `-m` 없이 실행하면 `Value requested for … not in final .config`라고 알려 줍니다. Buildroot는 이 스크립트를 `-m`으로 부르기 때문에 그 검사에 이르기 전에 끝납니다. **로그에 이 메시지가 없다는 것은 모두 들어갔다는 뜻이 아닙니다.**

### Buildroot가 다시 쓰는 값

`CONFIG_ARM64_16K_PAGES`는 이름도 조건도 맞습니다. 앞의 두 단계만 따로 돌려 보면 `y`로 남아 있습니다. 이 값을 되돌린 것은 세 번째 단계입니다. Buildroot는 자신이 만드는 루트 파일시스템과 커널이 어긋나지 않도록, 자기 설정에서 정한 값을 마지막에 커널 설정에 다시 씁니다(`linux/linux.mk`의 `LINUX_KCONFIG_FIXUP_CMDS`).

| Buildroot에서 정한 것 | 커널에 다시 쓰는 값 |
|---|---|
| `BR2_ARM64_PAGE_SIZE_4K` | `ARM64_4K_PAGES`를 켜고 16K, 64K는 끈다 |
| cpio 루트 파일시스템 | `BLK_DEV_INITRD`를 켠다 |
| `/dev`를 만드는 방식(정적 방식 제외) | `DEVTMPFS`, `DEVTMPFS_MOUNT`를 켠다 |
| 커널 압축 방식 | 고른 것만 켜고 나머지는 끈다 |
| 켠 패키지 | 필요한 옵션을 켠다. `iptables`라면 `NETFILTER` 등 |
| 외부 커널 모듈 패키지 | `TRIM_UNUSED_KSYMS`를 끈다. 켜 두면 모듈이 부를 커널 함수가 잘려 나갈 수 있다 |
| 언제나 | `GCC_PLUGINS`를 끈다 |

이런 값은 fragment가 아니라 Buildroot 설정에서 바꿉니다. 16 KB 페이지는 `make menuconfig`의 *Target options*에서 *MMU Page Size*를 고릅니다. 프로그램도 같은 페이지 크기에 맞춰 링크돼야 하므로, 커널만 바뀌지 않게 막아 준 셈입니다. 이미 빌드한 트리에서 이 값을 바꿨다면 `make clean`부터 다시 합니다.

어느 단계에서 바뀌었는지는 `linux-diff-config`가 알려 줍니다. base와 fragment를 다시 합친 설정(2단계까지)과 지금의 `.config`를 비교하는 타깃입니다.

```text
$ make linux-diff-config
...
 CONFIG_ARM64_16K_PAGES y -> n
 CONFIG_ARM64_4K_PAGES n -> y
...
 CONFIG_GCC_PLUGINS y -> n
```

여기에 `y -> n`으로 나오면 보정이나 `menuconfig`가 바꾼 것이고, 나오지 않으면 그 전에 이미 빠진 것입니다. `PREEMPT_RT`와 `SQUASHFS_ZST`는 이 목록에 없습니다.

### 뒤에 적은 fragment

fragment가 여럿이면 같은 옵션은 뒤 파일의 값이 남습니다. 이때는 메시지가 나옵니다. `Value of CONFIG_… is redefined by fragment …` 아래에 이전 값과 새 값이 적힙니다. base의 값을 fragment가 바꿀 때도 같은 메시지가 나오므로, 의도한 변경인지 읽어 봅니다.

## 빠진 옵션이 있으면 빌드를 멈추기

매번 `grep`할 수는 없으므로 Buildroot가 대신 확인하게 합니다. 먼저 fragment의 각 줄을 최종 `.config`와 비교하는 스크립트를 외부 트리에 둡니다. [BSP Ch 8의 `check-config.sh`](/blog/embedded/bsp/chapter08-kernel-config#적은-줄이-남아-있는지-비교합니다)와 하는 일은 같고, fragment를 여러 개 받고 잘못 적은 줄도 찾도록 넓혔습니다. 뒤 파일이 이기는 규칙을 따라, 옵션마다 마지막 값만 비교합니다.

```bash title="board/acme/check-kernel-config.sh"
#!/bin/sh
# Usage: check-kernel-config.sh <final .config> <fragment>...
config=$1
shift
[ -s "$config" ] || { echo "$config: missing or empty" >&2; exit 1; }
[ $# -eq 0 ] && exit 0

# Lines that Kconfig ignores: a leading space, or no CONFIG_ prefix.
if grep -nHEv '^(CONFIG_[A-Za-z0-9_]+=.*|#.*|[[:space:]]*)$' "$@" >&2; then
    echo "not a CONFIG_ line" >&2
    exit 1
fi

# The last fragment wins, so keep only the last value of each option.
cat "$@" |
    sed -e 's/[[:space:]]*$//' -e 's/^# \(CONFIG_[A-Za-z0-9_]*\) is not set$/\1=n/' |
    awk '/^CONFIG_/ { i = index($0, "="); want[substr($0, 1, i - 1)] = substr($0, i + 1) }
         END { for (name in want) print name "=" want[name] }' |
    sort |
    {
        bad=0
        while IFS='=' read -r name value; do
            have=$(sed -n "s/^$name=//p" "$config")
            if [ "${have:-n}" != "$value" ]; then
                echo "$name: want $value, have ${have:-n}" >&2
                bad=1
            fi
        done
        exit $bad
    }
```

줄 앞에 공백이 있거나 `CONFIG_`를 빠뜨린 줄은 커널이 무시하므로 먼저 찾아 멈춥니다. 줄 끝의 공백과 Windows식 줄바꿈은 지우고 비교합니다. `CONFIG_BTRFS_FS=y # note`처럼 값 뒤에 적은 주석은 커널이 받아 주더라도 다르다고 나옵니다. 주석은 따로 한 줄에 적습니다.

그리고 외부 트리의 `external.mk`에서 커널의 configure 단계 뒤에 끼워 넣습니다. hook은 정해진 단계의 앞뒤에 실행할 명령을 등록하는 변수입니다.

```makefile title="external.mk"
include $(sort $(wildcard $(BR2_EXTERNAL_ACME_PATH)/package/*/*.mk))

define ACME_CHECK_LINUX_CONFIG
	sh $(BR2_EXTERNAL_ACME_PATH)/board/acme/check-kernel-config.sh \
		$(@D)/.config $(LINUX_KCONFIG_FRAGMENT_FILES)
endef
LINUX_POST_CONFIGURE_HOOKS += ACME_CHECK_LINUX_CONFIG
```

처음의 fragment로 다시 돌리면 컴파일을 시작하기 전에 멈춥니다.

```text
CONFIG_ARM64_16K_PAGES: want y, have n
CONFIG_PREEMPT_RT: want y, have n
CONFIG_SQUASHFS_ZST: want y, have n
make: *** [package/pkg-generic.mk:264: output/build/linux-6.18.7/.stamp_configured] Error 1
```

셋을 고칩니다. 오타를 바로잡고 `EXPERT`를 더하고, 페이지 크기는 fragment에서 빼 Buildroot의 *MMU Page Size*로 옮깁니다.

```text title="board/acme/linux-gw.config (fixed)"
CONFIG_SQUASHFS=y
CONFIG_SQUASHFS_ZSTD=y
CONFIG_EXPERT=y
CONFIG_PREEMPT_RT=y
```

이번에는 검사를 통과했고, `.config`에 `CONFIG_PREEMPT_RT=y`, `CONFIG_SQUASHFS_ZSTD=y`, `CONFIG_ARM64_16K_PAGES=y`가 모두 있습니다. 이 결과는 설정 단계까지만 돌려 얻었습니다. 이 커널을 컴파일해 부팅하지는 않았습니다.

검사가 보는 것은 fragment에 적은 줄뿐입니다. base에서 바뀐 값과, 옵션을 켠 드라이버가 보드에서 동작하는지는 알 수 없습니다. `menuconfig`로 fragment와 다르게 바꿔 시험하는 동안에도 걸리므로, 그때는 `LINUX_POST_CONFIGURE_HOOKS` 줄을 잠시 주석으로 막습니다.

## 고친 설정이 커널까지 가게 하기

### fragment를 바꿨을 때 다시 빌드되는가

네 번째 경로는 합치기 자체가 다시 돌지 않는 경우입니다. 이미 빌드한 트리에서 무엇을 바꿨느냐에 따라 달라집니다. squashfs 옵션을 담은 fragment로 커널을 실제로 빌드하며 잰 결과입니다.

| 바꾼 것 | 실행한 명령 | 합치기가 다시 도는가 | 걸린 시간 |
|---|---|---|---:|
| 목록에 오래된 파일을 추가 | `make linux-rebuild` | 아니요. 커널에 반영되지 않음 | 19.64초 |
| 목록에 오래된 파일을 추가 | `make linux-reconfigure` | 예 | 26.29초 |
| 목록에 있는 파일의 내용 | `make` | 예 | 22.59초 |

첫 줄이 함정입니다. 명령은 성공했고 커널도 다시 설치됐지만 `Image`의 크기가 13,236,736바이트로 그대로였습니다. `linux-reconfigure` 뒤에는 13,302,272바이트가 됐습니다.

Buildroot는 합치기를 끝내면 `.stamp_dotconfig`라는 빈 파일을 만들고, `make`는 fragment가 그보다 새로운지만 봅니다. 파일을 고치면 수정 시각이 새로워져 다시 돕니다. 그러나 오래전에 만들어 둔 파일을 목록에 넣으면 시각은 그대로입니다. 목록이 바뀐 것은 `make`가 알지 못합니다. `linux-rebuild`는 컴파일과 설치만 다시 하고, `linux-reconfigure`가 `.stamp_dotconfig`까지 지웁니다.

- fragment의 **내용**을 고쳤으면 `make`
- fragment의 **목록**을 바꿨으면 `make linux-reconfigure`, 이어서 `make`

`linux-rebuild`와 `linux-reconfigure`는 루트 파일시스템 이미지를 만들지 않습니다. 모듈까지 이미지에 넣으려면 마지막에 `make`가 필요합니다. 앞 절의 검사 hook도 설정 단계에서 돌기 때문에, 이 첫 줄처럼 설정이 다시 돌지 않으면 잡아 주지 못합니다.

### `menuconfig`에서 찾은 값 옮기기

옵션을 찾아볼 때는 `make linux-menuconfig`가 편합니다. 저장하고 나와 `make`를 부르면 커널이 다시 빌드됩니다. 다만 바뀐 곳은 `output/build/` 안의 `.config`뿐입니다. `CONFIG_BRIDGE`를 `m`에서 `y`로 바꾼 뒤 `linux-reconfigure`에 해당하는 단계를 돌리니 다시 `m`이 됐습니다. `make clean`을 해도 사라집니다.

남길 값은 `make linux-diff-config`로 확인해 fragment에 옮겨 적습니다. Buildroot가 보정한 값도 함께 나오므로 직접 바꾼 줄만 고릅니다.

```text
$ make linux-diff-config | grep BRIDGE
 CONFIG_BRIDGE m -> y
```

`linux-update-defconfig`와 `linux-update-config`는 지금의 설정을 base 파일에 덮어쓰는 타깃입니다. fragment를 쓰는 동안에는 둘 다 거부됩니다. base와 fragment가 섞이는 것을 막기 위해서입니다.

```text
$ make linux-update-defconfig
Unable to perform linux-update-defconfig when fragment files are set
```

fragment 없이 `CUSTOM_CONFIG_FILE`만 쓴다면 이 타깃으로 저장합니다. 이때 덮어쓰는 것은 그 옵션이 가리키는 파일입니다. QEMU 설정을 그대로 두고 부르면 Buildroot 본체의 `board/qemu/aarch64-virt/linux.config`가 바뀌므로, 파일을 외부 트리로 복사해 경로를 바꾼 뒤에 씁니다.

## 외부 트리의 DTS 넣기

디바이스 트리는 보드에 어떤 장치가 어디에 연결됐는지 적은 파일입니다. 이 내용을 적은 소스가 DTS(Device Tree Source)이고, 커널에 이미 있는 것은 이름만 적으면 됩니다.

```text
BR2_LINUX_KERNEL_DTS_SUPPORT=y
BR2_LINUX_KERNEL_INTREE_DTS_NAME="freescale/imx8mm-evk"
```

`.dts`는 빼고 `freescale/` 같은 하위 디렉터리는 넣습니다. 직접 만든 DTS는 외부 트리에 커널과 같은 하위 디렉터리를 만들어 둡니다.

```text
board/acme/dts/
└── freescale/
    └── imx8mm-acme-gw.dts
```

```text
BR2_LINUX_KERNEL_DTS_SUPPORT=y
BR2_LINUX_KERNEL_CUSTOM_DTS_DIR="$(BR2_EXTERNAL_ACME_PATH)/board/acme/dts"
```

Buildroot는 빌드할 때 이 디렉터리를 커널의 `arch/arm64/boot/dts/` 위에 복사하고, 그 안의 `.dts`를 모두 찾아 빌드 목록에 넣습니다. 그래서 `INTREE_DTS_NAME`에 이름을 또 적을 필요가 없습니다. 예전 옵션 `CUSTOM_DTS_PATH`는 커널 6.12에서 빌드 방식이 바뀐 뒤로 쓰지 않도록 권합니다.

내용은 비슷한 보드의 파일을 포함하고 다른 점만 적습니다. NXP의 평가 보드에 온도 센서를 더한 예입니다.

```text title="imx8mm-acme-gw.dts"
/dts-v1/;
#include "imx8mm-evk.dts"

/ {
	model = "ACME i.MX8MM Gateway";
	compatible = "acme,imx8mm-gw", "fsl,imx8mm-evk", "fsl,imx8mm";
};

&i2c2 {
	temperature-sensor@4a {
		compatible = "ti,tmp102";
		reg = <0x4a>;
	};
};
```

커널을 올리면 평가 보드의 수정 사항은 그대로 따라옵니다. 대신 그쪽에서 이름이 바뀌면 내 파일이 깨집니다. `&i2c2`를 없는 이름으로 바꿔 컴파일하면 `Label or path i2c9 not found`로 멈춥니다. 이름은 같은데 배선이 달라진 경우는 오류가 나지 않으므로, 커널을 올릴 때 포함한 파일의 변경 내용을 읽어 봅니다.

빌드가 끝나면 `output/images/`에 `imx8mm-acme-gw.dtb`가 있는지, 부트로더가 그 이름을 읽는지 확인합니다. 파일을 고친 뒤에는 `make linux-rebuild`를 부릅니다. DTS는 fragment와 달리 수정 시각을 보지 않아서 `make`만으로는 다시 복사되지 않습니다.

## 외부 커널 모듈 넣기

커널 소스에 없는 드라이버는 패키지로 만듭니다. `kernel-module`은 커널을 먼저 빌드한 다음 그 소스에 맞춰 모듈을 빌드하고 설치하는 부분을 맡습니다.

```makefile title="package/acme-wifi/acme-wifi.mk"
ACME_WIFI_VERSION = 1.2.0
ACME_WIFI_SITE = $(BR2_EXTERNAL_ACME_PATH)/package/acme-wifi/src
ACME_WIFI_SITE_METHOD = local
ACME_WIFI_LICENSE = GPL-2.0
ACME_WIFI_LICENSE_FILES = COPYING

$(eval $(kernel-module))
$(eval $(generic-package))
```

`kernel-module`만으로는 패키지가 되지 않아 `generic-package`를 함께 부릅니다. 순서도 이대로여야 합니다. `linux` 의존성은 자동으로 붙으므로 적지 않습니다. `Config.in`에는 `depends on BR2_LINUX_KERNEL`을 적어, 커널을 빌드하지 않는 설정에서 고르지 못하게 합니다.

모듈은 `/lib/modules/<커널 버전>/` 아래에 설치되고, 모든 패키지가 끝난 뒤 `depmod`가 한 번 돌아 `modules.dep`를 만듭니다. `modprobe`는 이 파일에서 모듈을 찾습니다. 보드에서 `modprobe`가 실패하면 디렉터리 이름이 `uname -r`과 같은지부터 봅니다. fragment에서 `CONFIG_LOCALVERSION`을 바꾸면 이 이름도 바뀌므로, 커널만 새로 쓰고 루트 파일시스템을 그대로 두면 어긋납니다.

## 증상으로 찾기

| 보이는 것 | 확인할 것 |
|---|---|
| 적은 옵션이 `.config`에 없음 | `Updating kernel config with fixups`가 로그에 나왔는지. 없으면 `linux-reconfigure` |
| 다시 합쳤는데도 없음 | `linux-diff-config`에 `y -> n`이 있으면 Buildroot 설정, 없으면 이름과 `depends on` |
| `Kconfig file or fragment '…' for 'linux' does not exist` | 경로. `make -s printvars VARS=LINUX_KCONFIG_FRAGMENT_FILES`로 실제 값을 본다 |
| `.config`에는 있는데 보드에서 다름 | 보드가 새 커널로 부팅했는지. `uname -v`의 빌드 시각을 본다 |
| `output/images/`에 `.dtb`가 없음 | `BR2_LINUX_KERNEL_DTS_SUPPORT`, 하위 디렉터리를 포함한 이름 |
| 커널 패치가 적용되지 않아 멈춤 | 칩 회사의 포크에 같은 수정이 이미 들어 있는지 |
| 이유를 모르게 꼬임 | fragment에 옮길 값을 저장한 뒤 `make linux-dirclean`, `make` |

## 정리

- 커널 버전은 commit hash나 버전 번호로 고정하고, base 설정 위에 바꿀 줄만 fragment로 얹습니다.
- 오타와 맞지 않는 의존성은 `olddefconfig`가, 페이지 크기 같은 값은 Buildroot의 보정이 바꿉니다. 둘 다 경고하지 않습니다.
- `LINUX_POST_CONFIGURE_HOOKS`에 비교 스크립트를 걸어 빠진 줄이 있으면 컴파일 전에 멈춥니다.
- fragment의 내용을 고치면 `make`, 목록을 바꾸면 `make linux-reconfigure`입니다.
- `menuconfig`의 결과는 빌드 디렉터리에만 남으므로 `linux-diff-config`로 골라 fragment에 옮깁니다.

## 다음 장 예고

[Ch 13: U-Boot 통합](/blog/embedded/buildroot/chapter13-uboot-integration)에서는 같은 fragment 방식으로 부트로더를 빌드하고, U-Boot와 Linux가 같은 환경 변수를 읽고 쓰도록 맞춥니다.

## 관련 항목

- [BSP Ch 8: 커널 설정](/blog/embedded/bsp/chapter08-kernel-config) — 보드에 필요한 옵션을 찾고 `y`와 `m`을 고르는 방법
- [Ch 11: Toolchain 선택](/blog/embedded/buildroot/chapter11-toolchain) — 커널 헤더의 버전이 실행할 커널보다 높으면 안 되는 이유
- [BSP Ch 11: 부트로그 디버깅](/blog/embedded/bsp/chapter11-bootlog-debugging) — 바꾼 커널이 `Starting kernel ...` 뒤로 조용할 때
- [Buildroot Manual — Kconfig를 쓰는 패키지](https://buildroot.org/downloads/manual/manual.html#_infrastructure_for_packages_using_kconfig_for_configuration_files) — fragment 변수와 `linux-*config` 타깃
- [Buildroot Manual — 커널 모듈 패키지](https://buildroot.org/downloads/manual/manual.html#_infrastructure_for_packages_building_kernel_modules) — 소스가 여러 디렉터리일 때 쓰는 `_MODULE_SUBDIRS`
