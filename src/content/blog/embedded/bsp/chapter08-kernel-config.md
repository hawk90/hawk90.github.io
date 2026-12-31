---
title: "Linux 커널 BSP 설정 — defconfig·Kconfig·DT 통합"
slug: "embedded/bsp/chapter08-kernel-config"
date: 2026-05-18T09:08:00
description: "arm64 defconfig에 보드 설정을 얹을 때 root 파일시스템보다 먼저 필요한 드라이버를 찾아 빌트인으로 바꾸고, 조각 파일에 적은 옵션이 .config에 정말 들어갔는지 확인합니다."
series: "BSP Development"
seriesOrder: 8
tags: [embedded, bsp, linux-kernel, defconfig]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **root 파일시스템을 여는 데 필요한 드라이버는 모두 커널 이미지 안에 있어야 합니다.** 그리고 설정 파일에 `=y`라고 적었다고 그대로 들어가는 것은 아닙니다. 의존하는 옵션이 `=m`이면 커널은 아무 말 없이 `=m`으로 낮춥니다. 적은 줄이 최종 `.config`에 있는지 직접 비교합니다.

## 어떤 문제를 푸는가

[Ch 6](/blog/embedded/bsp/chapter06-u-boot-porting)의 `acme/cam` 보드에서 Linux를 처음 부팅한다고 해 봅시다. 개발 중에는 root 파일시스템을 PC에 두고 네트워크로 읽는 NFS(Network File System) root를 쓰기로 했습니다. 파일을 고칠 때마다 저장 장치에 다시 쓰지 않아도 되기 때문입니다. 이 보드에는 이더넷 포트가 하나 있고, i.MX 8M Plus의 두 이더넷 컨트롤러 FEC와 EQOS(Ethernet QoS) 가운데 EQOS에 연결돼 있습니다.

커널은 메인라인 6.12의 `defconfig`로 빌드했습니다. i.MX 8M Plus를 지원하고, NFS root 기능도 켜져 있습니다. 그런데 이 커널로는 NFS root를 열 수 없습니다. **무엇이 빠졌고, 어떻게 찾아서 넣으며, 정말 들어갔는지는 어떻게 확인할까요?**

설정은 Linux v6.12 소스로 직접 만들어 확인했습니다. 산출물의 크기는 같은 버전을 Debian 13 arm64 가상 머신(4 vCPU)에서 빌드한 결과입니다. 보드에서 부팅하지는 않았으므로, 부팅 중의 동작은 소스를 근거로 설명합니다.

## 시작점은 `defconfig` 하나입니다

arm64 메인라인에는 보드별 설정 파일이 없습니다. `arch/arm64/configs/defconfig` 하나가 모든 SoC를 켜고, 어떤 보드인지는 디바이스 트리가 알려 줍니다. `imx_v8_defconfig`나 `bcm2711_defconfig`를 쓰라는 글은 NXP나 Raspberry Pi가 관리하는 커널 기준입니다. 32-bit ARM은 사정이 달라서 `arch/arm/configs/`에 `imx_v6_v7_defconfig`, `omap2plus_defconfig` 같은 파일이 있습니다.

PC에서 빌드한다면 먼저 대상과 컴파일러를 지정하고, 끝까지 같은 셸을 씁니다. `ARCH`를 빠뜨리면 `make`는 PC의 아키텍처로 설정을 만듭니다.

```bash
export ARCH=arm64 CROSS_COMPILE=aarch64-linux-gnu-
make defconfig
```

`make defconfig`는 이 파일에 적힌 1,726줄에 나머지 옵션의 기본값을 채워 `.config`를 만듭니다. 결과는 약 11,000줄입니다. 드라이버 옵션의 값은 대개 다음 셋 중 하나입니다.

| 값 | 뜻 | 쓸 수 있는 때 |
|---|---|---|
| `=y` | 빌트인(built-in). `Image` 안에 들어감 | 부팅하는 동안 언제든 |
| `=m` | 모듈(module). 따로 떨어진 `.ko` 파일 | root 파일시스템을 연 뒤 |
| `is not set` | 빌드하지 않음 | 쓸 수 없음 |

셋을 다 고를 수 있는 옵션을 `tristate`, 켜고 끄기만 하는 옵션을 `bool`이라고 합니다. `CONFIG_LOCALVERSION`처럼 문자열이나 숫자를 받는 옵션도 있습니다.

`defconfig`가 모든 기능을 켜 두지는 않습니다. 실행 중인 커널에 디바이스 트리 조각을 얹는 `OF_OVERLAY`는 꺼져 있습니다.

## root보다 먼저 필요한 드라이버를 고릅니다

빌트인은 차에 달린 장비, 모듈은 트렁크에 실은 공구와 같습니다. 트렁크를 여는 데 필요한 공구를 트렁크에 넣어 두면 꺼낼 수 없습니다. `.ko` 파일은 root 파일시스템의 `/lib/modules`에 있으므로, root를 여는 드라이버를 모듈로 두면 똑같은 일이 생깁니다.

위쪽은 SD 카드가 root일 때, 아래쪽은 EQOS로 NFS root를 열 때입니다. 아래쪽에서 화살표가 한 바퀴 도는 것을 봅니다.

![SD 드라이버가 Image 안에 있으면 카드를 읽어 root를 마운트한다. NFS root에서는 이더넷 드라이버 dwmac-imx.ko가 root 안에 있는데, 그 파일을 읽으려면 이더넷이 먼저 열려야 해서 진행할 수 없다](/images/blog/bsp/diagrams/ch08-root-boundary.svg)

필요한 드라이버는 장치 하나로 끝나지 않습니다. SD 카드 슬롯의 디바이스 트리 노드는 클록, 핀, 전원을 다른 노드에서 받습니다. EVK의 SD 카드 전원은 GPIO로 켜는 레귤레이터이므로 GPIO 드라이버까지 있어야 합니다. 하나라도 준비되지 않으면 SD 드라이버는 뒤로 미뤄집니다. `defconfig`에서 root를 둘 곳마다 필요한 옵션의 값을 찾으면 다음과 같습니다.

| root를 둘 곳 | 필요한 옵션 | `defconfig`의 값 |
|---|---|---|
| eMMC | `MMC_SDHCI_ESDHC_IMX`, `CLK_IMX8MP`, `PINCTRL_IMX8MP` | 모두 `y` |
| SD 카드 | eMMC의 옵션과 `REGULATOR_FIXED_VOLTAGE`, `GPIO_MXC` | 모두 `y` |
| NFS, FEC 포트 | `FEC`, `ROOT_NFS`, `IP_PNP_DHCP` | 모두 `y` |
| **NFS, EQOS 포트** | `STMMAC_ETH`, `STMMAC_PLATFORM`, `DWMAC_IMX8` | **모두 `m`** |
| NVMe SSD | `PCI_IMX6_HOST`는 `y`, `BLK_DEV_NVME` | **`m`** |

파일시스템 드라이버도 빌트인이어야 합니다. `EXT4_FS`와 `SQUASHFS`는 `y`이지만 `F2FS_FS`는 꺼져 있습니다. squashfs는 압축 방식마다 옵션이 따로 있어서 `SQUASHFS_ZSTD`도 꺼져 있습니다. 이 때문에 멈춘 로그는 [Buildroot Ch 8](/blog/embedded/buildroot/chapter08-filesystems#커널이-squashfs를-모르면)에 있습니다.

콘솔도 빌트인이어야 합니다. 모듈이면 root를 열기 전의 로그가 UART에 나오지 않습니다. `SERIAL_IMX`와 `SERIAL_IMX_CONSOLE`은 `defconfig`에서 둘 다 `y`이므로 끄지만 않으면 됩니다.

나머지는 모듈로 두어도 됩니다. 소리, 카메라, 화면, Wi-Fi가 그렇습니다. 부팅에 initramfs를 쓰면 경계가 달라집니다. initramfs는 커널과 함께 메모리에 올라오는 작은 파일시스템이라, 거기에 `.ko`를 넣고 먼저 불러올 수 있습니다.

### 디바이스 트리에서 드라이버를 찾습니다

위 표를 손으로 만들 필요는 없습니다. 커널 소스의 `scripts/dtc/dt_to_config`가 DTB의 노드마다 맞는 드라이버와 옵션, 지금 `.config`의 값을 찾아 줍니다. EVK의 DTB로 실행하고 필요한 노드만 골랐습니다. 줄 끝의 값을 봅니다.

```text
$ make freescale/imx8mp-evk.dtb
$ ./scripts/dtc/dt_to_config --short-name -c .config \
    arch/arm64/boot/dts/freescale/imx8mp-evk.dtb > drivers.txt
$ grep -E 'ethernet@30bf|regulator-usdhc2|pinctrl@3033' drivers.txt
-dDc-------y- : regulator-usdhc2 : regulator-fixed : drivers/gpio/gpiolib-of.c : CONFIG_OF_GPIO : y
-dDc-------y- : regulator-usdhc2 : regulator-fixed : drivers/regulator/fixed.c : CONFIG_REGULATOR_FIXED_VOLTAGE : y
-d-c-------y- : pinctrl@30330000 : fsl,imx8mp-iomuxc : drivers/pinctrl/freescale/pinctrl-imx8mp.c : CONFIG_PINCTRL_IMX8MP : y
Md-c------m-F : ethernet@30bf0000 : nxp,imx8mp-dwmac-eqos : drivers/net/ethernet/stmicro/stmmac/dwmac-imx.c : CONFIG_DWMAC_IMX8 : m
Md-c----x---- : ethernet@30bf0000 : snps,dwmac-5.10a : drivers/net/ethernet/stmicro/stmmac/stmmac_platform.c : stmmac-platform-objs : x
```

`CONFIG_DWMAC_IMX8 : m`으로 끝나는 줄이 이 글의 원인입니다. EQOS의 드라이버가 모듈입니다. 이 도구는 소스에서 `compatible` 문자열을 검색해 추측하므로 상관없는 드라이버도 섞여 나옵니다. EQOS 드라이버가 의존하는 `STMMAC_ETH`처럼 노드에 직접 나타나지 않는 옵션은 알려 주지 않습니다. 이더넷 PHY나 PCIe에 꽂은 NVMe처럼 부팅 중에 찾는 장치도 나오지 않습니다. 이 도구로는 빠진 드라이버의 후보를 찾고, 답은 다음 절처럼 `.config`에서 확인합니다.

PHY는 회로도에서 부품 이름을 찾아 따로 확인합니다. `defconfig`에서 `REALTEK_PHY`는 `y`이지만 `MARVELL_PHY`는 `m`입니다. Marvell PHY를 쓰는 보드라면 조각 파일에 `CONFIG_MARVELL_PHY=y`도 적습니다.

## 보드의 설정은 조각 파일에 적습니다

`defconfig`를 복사해 고치면 커널을 올릴 때마다 1,700줄을 비교해야 합니다. 보드에서 바꾼 것만 작은 파일에 적고 `defconfig` 위에 얹는 편이 관리하기 쉽습니다. 이런 파일을 config fragment라고 합니다. EQOS 드라이버를 `y`로 바꾸고, 카메라 처리가 늦지 않도록 실시간 커널(`PREEMPT_RT`)도 켜려고 합니다.

```text
$ cat acme-cam.config
CONFIG_LOCALVERSION="-acme-cam"
CONFIG_DWMAC_IMX8=y
CONFIG_PREEMPT_RT=y
```

`merge_config.sh -m`으로 합치고 `make olddefconfig`로 의존 관계를 다시 계산합니다.

```text
$ make defconfig
$ cp .config before.config
$ ./scripts/kconfig/merge_config.sh -m .config acme-cam.config
...
Value of CONFIG_DWMAC_IMX8 is redefined by fragment acme-cam.config:
Previous value: CONFIG_DWMAC_IMX8=m
New value: CONFIG_DWMAC_IMX8=y
...
$ make olddefconfig
#
# configuration written to .config
#
```

`New value: CONFIG_DWMAC_IMX8=y`가 나왔고 오류도 없습니다. 그런데 실제로 바뀐 것은 이름뿐입니다.

```text
$ ./scripts/diffconfig before.config .config
 LOCALVERSION "" -> "-acme-cam"
$ grep DWMAC_IMX8 .config
CONFIG_DWMAC_IMX8=m
```

### 적은 줄이 남아 있는지 비교합니다

`merge_config.sh`가 보여 준 값은 합친 직후의 값입니다. 그 뒤 `olddefconfig`가 의존 관계에 맞지 않는 값을 고치는데, 무엇을 고쳤는지는 말하지 않습니다. 조각 파일의 줄마다 최종 `.config`의 값을 찾아 비교하는 스크립트를 둡니다. `check-config.sh`로 저장합니다.

```bash
frag=acme-cam.config
for f in .config "$frag"; do
    [ -s "$f" ] || { echo "$f: missing or empty" >&2; exit 1; }
done
bad=$(sed 's/^# \(CONFIG_[A-Za-z0-9_]*\) is not set$/\1=n/' "$frag" |
    grep '^CONFIG_' | while IFS='=' read -r name want; do
        have=$(grep "^$name=" .config | cut -d= -f2-)
        [ "${have:-n}" = "$want" ] || echo "$name: want $want, have ${have:-n}"
    done)
if [ -n "$bad" ]; then
    echo "$bad" >&2
    exit 1
fi
```

두 설정을 비교하면 빠진 옵션과 실제 값이 나옵니다.

```text
$ sh check-config.sh
CONFIG_DWMAC_IMX8: want y, have m
CONFIG_PREEMPT_RT: want y, have n
```

아무것도 나오지 않고 종료 코드가 0이어야 정상입니다. 조각 파일의 주석은 건너뛰고, 두 파일 가운데 하나라도 없거나 비어 있으면 실패합니다. 옵션을 끌 때는 `# CONFIG_X is not set`이라고 적습니다.

두 옵션이 빠진 이유는 서로 다릅니다.

- **`DWMAC_IMX8`은 `m`으로 낮아졌습니다.** 이 옵션은 `STMMAC_PLATFORM` 아래에 있고, 그것은 다시 `STMMAC_ETH`에 의존합니다. 둘이 `m`이면 그 위의 드라이버만 `y`가 될 수 없습니다. `Image` 안의 코드가 아직 읽지 않은 `.ko`의 함수를 부를 수는 없기 때문입니다.
- **`PREEMPT_RT`는 아예 사라졌습니다.** 이 옵션은 `depends on EXPERT && ARCH_SUPPORTS_RT`이고, `defconfig`는 `EXPERT`를 켜지 않습니다. 6.12의 arm64는 별도 패치 없이 실시간 커널을 고를 수 있지만, `CONFIG_EXPERT=y`를 함께 적어야 합니다. `defconfig`의 선점 방식은 `PREEMPT=y`입니다. 둘이 어떻게 다른지는 [Practical RTOS Internals 5-07](/blog/embedded/rtos/practical-internals/part5-07-preempt-rt-linux)에서 측정합니다.

의존 관계는 `make menuconfig`에서 `/`를 누르고 옵션 이름을 검색하면 보입니다. `Depends on` 줄 옆에 각 옵션의 지금 값이 함께 나옵니다.

실시간 커널은 지금 필요한 것이 아니므로 빼고, 이더넷 쪽은 의존하는 옵션까지 적습니다.

```text
$ cat acme-cam.config
CONFIG_LOCALVERSION="-acme-cam"
CONFIG_STMMAC_ETH=y
CONFIG_STMMAC_PLATFORM=y
CONFIG_DWMAC_IMX8=y
```

같은 순서로 다시 합치면 검사를 통과하고, `diffconfig`에는 원한 변화가 나옵니다.

```text
$ sh check-config.sh
$ ./scripts/diffconfig before.config .config
 DWMAC_IMX8 m -> y
 LOCALVERSION "" -> "-acme-cam"
 PCS_XPCS m -> y
 STMMAC_ETH m -> y
 STMMAC_PLATFORM m -> y
```

`PCS_XPCS`는 적지 않았는데도 바뀌었습니다. `STMMAC_ETH`가 이 옵션을 `select`하기 때문입니다. 빌드 스크립트에서는 `make olddefconfig` 바로 뒤에 `sh check-config.sh || exit 1`을 넣습니다. 빠진 옵션이 있으면 컴파일을 시작하기 전에 멈춥니다.

`-m` 없이 `merge_config.sh`를 실행하면 스크립트가 `olddefconfig`에 해당하는 일까지 하고 `Value requested for CONFIG_PREEMPT_RT not in final .config`라고 알려 줍니다. 다만 이때도 종료 코드는 0입니다. 자동 빌드에서는 위의 검사가 필요합니다.

### `depends on`과 `select`는 방향이 반대입니다

드라이버를 직접 추가하면 `Kconfig`에도 항목을 적습니다. 두 관계를 섞어 쓰기 쉬우므로 예로 구분합니다.

```text
config ACME_CAM_LED
    tristate "acme/cam LED driver"
    depends on GPIOLIB && OF
    select NEW_LEDS
    select LEDS_CLASS
    help
      Control the status LED on the acme/cam board.
```

`depends on`은 **조건**입니다. `GPIOLIB`이 꺼져 있으면 이 옵션은 메뉴에 나오지 않고, 조각 파일에 적어도 사라집니다. `select`는 **요구**입니다. 이 옵션을 켜면 `LEDS_CLASS`를 강제로 켭니다. 이때 `LEDS_CLASS` 자신의 의존성은 확인하지 않습니다. `LEDS_CLASS`는 `NEW_LEDS` 아래에 있으므로 예에서는 둘을 함께 적었습니다. 커널의 [Kconfig 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/kbuild/kconfig-language.rst#L137-L155)는 그래서 메뉴에 보이지 않거나 의존성이 없는 옵션에만 `select`를 쓰라고 권합니다. `imply`는 약한 `select`여서, 켜도록 권하지만 사용자가 끌 수 있습니다.

## 빌드하고 결과물을 나눠 담습니다

디바이스 트리는 커널과 함께 빌드합니다. 새 보드의 DTS를 `arch/arm64/boot/dts/freescale/`에 두고, 같은 폴더의 `Makefile`에 한 줄을 더합니다. 이 줄이 없으면 `make dtbs`가 파일을 건너뜁니다.

```make
dtb-$(CONFIG_ARCH_MXC) += acme-cam.dtb
```

그다음 커널, 모듈, DTB를 빌드하고 모듈을 root 파일시스템에 설치합니다. `ARCH`와 `CROSS_COMPILE`을 지정한 처음의 셸에서 이어서 실행합니다.

```bash
make -j"$(nproc)" Image Image.gz modules dtbs
make INSTALL_MOD_PATH=/srv/nfs/acme-cam modules_install
```

메인라인 `defconfig` 그대로 빌드했을 때의 결과물입니다. 4 vCPU 가상 머신에서 다른 작업과 함께 돌려 18분 48초가 걸렸습니다. 모듈의 전체 용량까지 잰 결과는 [Modern Recipes 7-05](/blog/embedded/modern-recipes/part7-05-kernel-build)에 있습니다.

| 결과물 | 크기·개수 | 가는 곳 |
|---|---|---|
| `arch/arm64/boot/Image` | 38,246,912바이트 | 부트 파티션이나 TFTP 서버 |
| `arch/arm64/boot/Image.gz` | 13,874,511바이트 | `Image` 대신. 부트로더가 압축을 풀어야 함 |
| `arch/arm64/boot/dts/<vendor>/*.dtb` | 1,191개 | 보드의 것 하나만 `Image`와 함께 |
| `*.ko` | 1,309개 | root 파일시스템의 `/lib/modules/<버전>/` |
| `vmlinux` | 153,683,816바이트 | PC에 보관. [Ch 11](/blog/embedded/bsp/chapter11-bootlog-debugging)에서 오류 주소를 소스 줄로 바꿀 때 사용 |

arm64 커널에는 [스스로 압축을 푸는 코드가 없습니다](https://github.com/torvalds/linux/blob/v6.12/Documentation/arch/arm64/booting.rst#L63-L67). `Image.gz`를 쓰려면 부트로더가 그 압축을 지원해야 합니다.

`Image`와 모듈은 **한 번의 빌드에서 나온 것끼리** 써야 합니다. 모듈은 커널 버전 이름의 폴더에서 찾으므로, 커널만 새로 바꾸면 모듈을 하나도 찾지 못할 수 있습니다. `CONFIG_LOCALVERSION`으로 이름을 붙여 두면 보드에서 구분할 수 있습니다.

### 필요 없는 SoC는 나중에 끕니다

`Image`가 36 MB인 것은 모든 SoC의 드라이버가 들어 있기 때문입니다. `Kconfig.platforms`의 SoC 옵션 가운데 `ARCH_NXP`와 `ARCH_MXC`만 남기고 끄면 다음과 같이 줄었습니다.

| 설정 | `=y` | `=m` |
|---|---:|---:|
| `defconfig` | 3,167 | 1,167 |
| i.MX만 남김 | 2,095 | 735 |

옵션의 개수만 셌고 줄어든 `Image`의 크기는 재지 않았습니다. 개수도 PC의 도구에 따라 몇 개 달라집니다. 컴파일러로 사용자 프로그램을 링크할 수 있는지 같은 결과도 `.config`에 기록되기 때문입니다. 앞에서 본 SD 카드와 eMMC의 드라이버는 모두 `y`로 남았습니다. 그래도 첫 부팅에 성공한 다음에 줄입니다. 처음부터 줄이면 부팅에 실패했을 때 보드가 문제인지 뺀 옵션이 문제인지 구분할 수 없습니다. 부팅 시간에 주는 영향은 [Ch 15](/blog/embedded/bsp/chapter15-boot-time-optimization)에서 측정합니다.

`defconfig`가 켜 둔 옵션 가운데 두 가지는 남길지 먼저 정합니다. `CONFIG_DEBUG_FS`를 끄면 [Ch 4](/blog/embedded/bsp/chapter04-pinmux-clock)에서 본 `clk_summary`와 뒤에서 쓸 `devices_deferred`가 사라집니다. `CONFIG_PRINTK_TIME`을 끄면 로그에서 시간이 빠져 부팅이 어디서 느린지 알 수 없습니다. 제품에서 debugfs를 막을지는 보안 정책으로 정하되, 개발용 설정에는 둘 다 남깁니다.

### 조각 파일과 `savedefconfig`

`menuconfig`에서 이것저것 바꾼 뒤 무엇을 바꿨는지 잊었다면 `make savedefconfig`를 씁니다. 기본값과 다른 옵션만 `defconfig`라는 파일로 뽑아 줍니다. 바꾸기 전과 후를 각각 뽑아 비교합니다. 소스 트리의 `defconfig`와 바로 비교하면 안 되는 이유와 예는 [Modern Recipes 7-05](/blog/embedded/modern-recipes/part7-05-kernel-build)에 있습니다.

## NFS root로 부팅하고 확인합니다

NFS 서버의 `/srv/nfs/acme-cam`에는 앞에서 설치한 모듈만이 아니라 `/sbin/init`까지 갖춘 root 파일시스템이 있어야 합니다. 모듈만 있으면 root를 연 뒤 실행할 프로그램이 없어 멈춥니다.

드라이버가 준비돼도 root가 어디인지 알려 주지 않으면 열리지 않습니다. 부트로더가 커널에 다음 인자를 넘겨야 합니다. 주소는 NFS 서버가 도는 PC의 것으로 바꿉니다.

```text
root=/dev/nfs nfsroot=192.168.0.10:/srv/nfs/acme-cam ip=dhcp rw
```

`root=/dev/nfs`는 실제 장치가 아니라 NFS를 쓰라는 표시이고, `ip=dhcp`는 커널이 스스로 주소를 받게 합니다. 나머지 형식은 [커널의 NFS root 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/admin-guide/nfs/nfsroot.rst)에 있습니다. 콘솔을 정하는 `console=` 인자는 그대로 둡니다.

### 보드에서 도는 커널이 맞는지 봅니다

설정을 고쳤는데 증상이 그대로라면 예전 커널이 부팅했을 수 있습니다. `defconfig`는 `IKCONFIG_PROC`를 켜므로 실행 중인 커널의 설정을 읽을 수 있습니다.

```bash
uname -r
zcat /proc/config.gz | grep DWMAC_IMX8
```

`uname -r`에 `-acme-cam`이 붙고 `CONFIG_DWMAC_IMX8=y`가 나와야 합니다. NFS root가 아직 안 열리면 위의 두 명령은 쓸 수 없습니다. 그때는 부팅 로그 첫머리의 `Linux version 6.12.0-acme-cam`으로 이름만 확인합니다.

### 메시지로 원인을 좁힙니다

root를 열지 못할 때 나오는 메시지는 원인에 따라 다릅니다. NFS에서는 앞쪽의 `IP-Config:` 줄까지 함께 봅니다.

| 보이는 메시지 | 먼저 볼 것 |
|---|---|
| `IP-Config:` 줄 없이 `VFS: Unable to mount root fs via NFS.` | 이더넷 드라이버가 `=y`인지, `ip=dhcp`를 넘겼는지 |
| `IP-Config: Retrying forever (NFS root)...` 반복 | 이더넷은 열렸음. 케이블, PHY 드라이버, DHCP 서버 |
| `IP-Config: Complete:` 다음에 `VFS: Unable to mount root fs via NFS.` | 주소까지 받았음. 서버 주소와 경로, 서버의 export 설정 |
| `Waiting for root device ...`에서 멈춤 | `root=`의 장치 이름, 저장 장치와 그 클록·핀·전원 드라이버가 `=y`인지 |
| `VFS: Unable to mount root fs on unknown-block(179,...)` | 저장 장치는 찾았음. 파일시스템 옵션이 `=y`인지 |

첫 줄이 이 글의 실패입니다. 드라이버가 모듈이면 커널은 [네트워크 장치가 나타나기를 12초쯤 기다리다가](https://github.com/torvalds/linux/blob/v6.12/net/ipv4/ipconfig.c#L1438-L1471) 아무 메시지 없이 그만둡니다. 드라이버가 없다는 말은 어디에도 나오지 않습니다.

`Waiting for root device`는 `rootwait`를 준 경우입니다. 이 옵션은 [장치가 나타날 때까지 제한 없이 기다립니다](https://github.com/torvalds/linux/blob/v6.12/Documentation/admin-guide/kernel-parameters.txt#L5907-L5909). 필요한 드라이버가 모듈이면 장치는 나타나지 않고, 화면은 오류 없이 멈춥니다. 개발 중에는 `rootwait=10`처럼 시간을 주면 10초 뒤 오류로 바뀝니다.

## vendor 커널 vs mainline 커널

지금까지는 메인라인 커널을 썼습니다. SoC 회사가 고쳐서 내놓는 vendor 커널을 쓸 수도 있습니다. 이 시리즈의 두 보드는 서로 다른 선택을 보여 줍니다. i.MX 8M Plus EVK는 메인라인의 `defconfig`와 `imx8mp-evk.dts`로 빌드됩니다. Buildroot의 BeagleBone Black 설정은 메인라인에 DTS가 있는데도 vendor 커널 `6.1.46-ti-r13`을 씁니다.

SoC 이름이 아니라 **제품에 필요한 장치**로 정합니다. 카메라, 화면, 비디오 코덱, NPU처럼 필요한 장치를 적고, 하나씩 메인라인에 드라이버와 디바이스 트리 binding이 있는지 찾습니다. 모두 있으면 메인라인을 고릅니다. 없는 것이 있으면 그 드라이버만 가져올 수 있는지, vendor 커널을 통째로 써야 하는지 비교합니다. vendor 커널을 고르면 보안 수정도 그 회사가 내놓는 일정에 맞춰야 합니다. 이 비용은 [Ch 21](/blog/embedded/bsp/chapter21-maintenance)에서 다룹니다.

이 장의 방법은 어느 쪽에나 쓸 수 있습니다. 시작하는 `defconfig`의 이름만 다릅니다.

## 정리

- `acme/cam`의 NFS root가 열리지 않은 것은 EQOS 드라이버가 `=m`이었기 때문입니다. 그 드라이버가 의존하는 `STMMAC_ETH`와 `STMMAC_PLATFORM`까지 `=y`로 바꿔야 했습니다.
- root를 둘 곳을 정하고, 거기까지 가는 데 필요한 클록·핀·전원·장치·파일시스템 드라이버를 빌트인으로 둡니다.
- 조각 파일을 합친 뒤에는 적은 값과 최종 `.config`의 값을 스크립트로 비교합니다.
- 첫 부팅은 `defconfig`에 필요한 것만 더해서 하고, 성공한 다음에 줄입니다.

## 다음 편

[Ch 9: Multi-core SMP bring-up](/blog/embedded/bsp/chapter09-smp-bringup)에서는 이 커널로 부팅했는데 코어가 네 개보다 적게 올라올 때, 어디서 막혔는지 찾습니다.

## 관련 항목

- [Ch 7: TF-A·TrustZone 통합](/blog/embedded/bsp/chapter07-tfa-trustzone) — 커널보다 먼저 실행되고 부팅 뒤에도 남는 BL31
- [Ch 11: 부트로그 디버깅](/blog/embedded/bsp/chapter11-bootlog-debugging) — root를 열지 못한 실제 panic 로그
- [Ch 12: BSP 드라이버 추가](/blog/embedded/bsp/chapter12-driver-add) — 드라이버가 있는데도 장치에 붙지 않을 때
- [Buildroot Ch 12: 커널 Customize](/blog/embedded/buildroot/chapter12-kernel-customize) — 같은 조각 파일을 Buildroot에 넣는 법
- [Bootloader Ch 11: 네트워크 부팅](/blog/embedded/bootloader/chapter11-network-boot) — U-Boot가 네트워크로 커널을 받는 단계
