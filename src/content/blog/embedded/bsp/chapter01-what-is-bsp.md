---
title: "BSP의 본질 분해 — 새 보드 부팅을 위한 코드의 자리"
slug: "embedded/bsp/chapter01-what-is-bsp"
date: 2026-05-18T09:01:00
description: "평가 보드의 이미지가 같은 SoC를 쓰는 우리 보드에서 왜 조용한지 따라가며, BSP가 무엇으로 이루어지고 회로도의 차이 하나가 어느 파일들로 흩어지는지 봅니다."
series: "BSP Development"
seriesOrder: 1
tags: [embedded, bsp, board-support-package]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **BSP는 보드가 바뀔 때 함께 바꿔야 하는 코드와 설정의 묶음입니다.** 회로도의 차이 하나는 파일 하나로 끝나지 않습니다. 콘솔 UART를 옮기면 SPL, BL31, U-Boot, 커널에 적힌 값을 각각 고칩니다. 그래서 새 보드의 첫 작업은 평가 보드와 다른 점을 적고, 차이마다 고칠 자리를 모두 찾는 것입니다.

## 어떤 문제를 푸는가

카메라 제품에 쓸 새 보드 `acme/cam`이 도착했습니다. 이 시리즈에서 계속 쓸 가상의 보드입니다. C 문법을 알고 Linux 터미널을 쓸 줄 알며 보드에 펌웨어를 올려 본 적이 있으면 따라올 수 있습니다. SoC는 NXP의 i.MX 8M Plus이고, 같은 칩을 쓰는 NXP의 평가 보드(EVK, Evaluation Kit)에서는 Linux가 잘 돕니다. EVK의 SD 카드를 새 보드에 꽂고 전원을 켰더니 콘솔에 글자가 하나도 나오지 않습니다.

CPU가 같은데 왜 안 될까요? 회로도를 EVK와 비교하면 세 가지가 다릅니다.

| 항목 | EVK | `acme/cam` |
|---|---|---|
| 콘솔 UART | UART2 | UART3 |
| DRAM | 6 GB | 2 GB |
| 이더넷 포트 | 두 개 (EQOS, FEC) | 한 개 (EQOS) |

EQOS와 FEC는 i.MX 8M Plus 안에 있는 두 이더넷 컨트롤러의 이름입니다.

**이 차이 셋은 어느 코드의 어디에 적혀 있고, 무엇을 고쳐야 새 보드가 부팅할까요?** 그 자리를 모두 모은 것이 BSP(Board Support Package)입니다. 이 글은 세 가지 차이를 따라가며 BSP의 구성 요소를 하나씩 만납니다. 코드는 U-Boot v2024.04, TF-A v2.15.0, Linux v6.12의 것입니다. 보드에서 부팅한 결과는 없고, 값의 위치는 소스에서, 디바이스 트리는 PC에서 컴파일해 확인했습니다.

## 부팅 순서대로 놓으면 구성 요소가 보입니다

전원을 켜면 프로그램 여러 개가 이어달리기처럼 실행됩니다. 앞 프로그램이 다음 프로그램을 메모리에 올리고 그리로 넘어갑니다. 위에서 아래로 실행 순서이고, 오른쪽은 `acme/cam`에서 고칠 것입니다.

![BootROM, U-Boot SPL, TF-A BL31, U-Boot, Linux 커널과 DTB, rootfs, 애플리케이션의 실행 순서와 단계마다 acme/cam에서 고칠 것. SPL부터 rootfs까지가 BSP이고, BootROM과 애플리케이션은 고칠 것이 없다](/images/blog/bsp/diagrams/chapter01-bsp-components.svg)

- **BootROM**은 SoC 안에 새겨진 첫 코드입니다. 정해진 자리에서 SPL을 읽어 옵니다. 고칠 수 없으므로 우리가 이미지를 그 자리에 맞춥니다.
- **SPL**(Secondary Program Loader)은 U-Boot의 작은 앞부분입니다. 이때는 DRAM이 아직 꺼져 있어 SoC 안의 작은 메모리에서 돕니다. 할 일은 DRAM을 켜고 BL31과 U-Boot를 그 자리에 올리는 것입니다.
- **BL31**은 Arm의 공개 펌웨어 TF-A(Trusted Firmware-A)의 한 부분입니다. 부팅이 끝난 뒤에도 CPU의 가장 높은 권한에 남아 코어의 전원과 reset 요청을 처리합니다. 자세한 역할은 [Ch 7](/blog/embedded/bsp/chapter07-tfa-trustzone)에서 봅니다.
- **U-Boot**는 저장 장치나 네트워크에서 커널과 DTB를 메모리로 읽어 커널을 시작합니다.
- **DTB**(Device Tree Blob)는 보드에 무엇이 어떻게 연결됐는지 적은 데이터입니다. 커널은 이것을 읽고 드라이버를 붙입니다. 덕분에 커널 이미지 하나로 여러 보드를 부팅합니다.
- **rootfs**(root filesystem)에는 처음 실행되는 init과 라이브러리, login이 들어 있습니다.

여기에 이 조각들을 받아 빌드하고 SD 카드 이미지 하나로 묶는 **빌드 시스템**이 더해집니다. Buildroot나 Yocto가 이 일을 합니다.

BL31은 64비트 Arm 보드의 이야기입니다. 32비트인 BeagleBone Black에는 이 단계가 없고 BootROM, SPL, U-Boot, Linux로 바로 이어집니다. SPL을 두는 자리도 다릅니다. i.MX 8M Plus는 SD 카드의 32 KB 위치에서 읽고, Buildroot가 만드는 BeagleBone 이미지는 FAT 파티션에 `MLO`라는 파일로 넣습니다. 구성은 SoC마다 달라도 "단계마다 보드에 맞춘 값이 있다"는 점은 같습니다.

## 콘솔 하나가 네 이름으로 흩어져 있습니다

첫째 차이인 콘솔부터 찾습니다. EVK의 코드에서 UART2를 가리키는 곳을 모두 찾으면 고칠 자리의 목록이 됩니다. 그런데 `uart2`로만 검색하면 SPL과 BL31을 통째로 놓칩니다. 같은 UART를 단계마다 다르게 부르기 때문입니다.

| 이름 | 쓰는 곳 | UART3이라면 |
|---|---|---|
| `&uart2` | 디바이스 트리 | `&uart3` |
| `init_uart_clk(1)` | SPL의 C 코드. 0부터 셈 | `init_uart_clk(2)` |
| `0x30890000` | BL31의 빌드 옵션, `earlycon=` | `0x30880000` |
| `ttymxc1` | Linux의 장치 이름. 0부터 셈 | `ttymxc2` |

네 이름을 한꺼번에 찾습니다. 세 저장소를 한 폴더에 받아 두고 실행합니다.

```bash
git clone --depth 1 -b v2024.04 https://github.com/u-boot/u-boot
git clone --depth 1 -b v2.15.0 https://github.com/TrustedFirmware-A/trusted-firmware-a tf-a
git clone --depth 1 -b v6.12 https://github.com/torvalds/linux
```

`-o`는 줄 전체가 아니라 찾은 글자만 보여 줍니다.

```text
$ P='init_uart_clk\(1\)|&uart2|ttymxc1|0x30890000'
$ cd u-boot
$ grep -noE "$P" board/freescale/imx8mp_evk/spl.c include/configs/imx8mp_evk.h arch/arm/dts/imx8mp-evk*.dts*
board/freescale/imx8mp_evk/spl.c:130:init_uart_clk(1)
include/configs/imx8mp_evk.h:34:ttymxc1
include/configs/imx8mp_evk.h:34:0x30890000
arch/arm/dts/imx8mp-evk-u-boot.dtsi:80:&uart2
arch/arm/dts/imx8mp-evk.dts:16:&uart2
arch/arm/dts/imx8mp-evk.dts:397:&uart2
$ cd ../tf-a
$ grep -HnoE "$P" plat/imx/imx8m/imx8mp/platform.mk
plat/imx/imx8m/imx8mp/platform.mk:174:0x30890000
$ cd ../linux
$ grep -HnoE "$P" arch/arm64/boot/dts/freescale/imx8mp-evk.dts
arch/arm64/boot/dts/freescale/imx8mp-evk.dts:16:&uart2
arch/arm64/boot/dts/freescale/imx8mp-evk.dts:738:&uart2
```

저장소 세 개, 파일 여섯 개에서 아홉 군데가 나왔습니다. EVK의 SD 카드가 조용했던 이유도 여기서 설명됩니다. **SPL부터 커널까지 모두 정상으로 실행됐더라도 글자는 UART2로 나갑니다.** 우리가 보는 UART3에는 아무것도 오지 않습니다. 화면이 비었다는 것만으로는 부팅이 실패했는지 알 수 없습니다.

반대로 고치다가 한 군데를 빠뜨리면 증상은 단계마다 다릅니다. 커널에 넘기는 `console=`만 옛 값이면 `Starting kernel ...`까지 나오고 글자만 사라집니다. 이때 살아 있는 커널을 알아보는 방법은 [Ch 11](/blog/embedded/bsp/chapter11-bootlog-debugging)에 있습니다.

그 앞의 SPL, BL31, U-Boot는 글자만 사라지는 데서 끝나지 않고 멈출 수 있습니다. SPL은 `init_uart_clk()`로 고른 UART의 클록만 켭니다. SPL은 UART3으로 고쳤는데 BL31의 주소가 UART2로 남아 있으면, BL31은 클록이 없는 UART에 글자를 씁니다. [U-Boot](https://github.com/u-boot/u-boot/blob/v2024.04/drivers/serial/serial_mxc.c#L236-L246)와 [BL31](https://github.com/TrustedFirmware-A/trusted-firmware-a/blob/v2.15.0/plat/imx/common/imx_uart_console.S)의 출력 코드는 송신 버퍼에 자리가 날 때까지 제한 시간 없이 기다립니다. 소스에서 읽은 동작이며 칩에서 확인하지는 않았습니다.

이 검색도 목록의 시작일 뿐입니다. 찾은 것은 UART를 고르는 곳이고, 그 UART가 쓸 핀은 `pinctrl_uart2` 묶음에 따로 있습니다. BL31에는 어느 코어가 UART2를 쓸 수 있는지 정하는 표가 있고, rootfs에는 login을 띄울 콘솔 이름이 있습니다. 핀은 [Ch 2](/blog/embedded/bsp/chapter02-datasheet), BL31의 표는 [Ch 7](/blog/embedded/bsp/chapter07-tfa-trustzone)에서 고칩니다.

## DRAM 크기는 U-Boot의 값이 이깁니다

둘째 차이는 DRAM입니다. 커널의 디바이스 트리 소스(DTS, Device Tree Source)에는 `memory` 노드가 있습니다. DTB는 이 파일을 컴파일한 것입니다. 여기에 2 GB를 적으면 끝일까요?

[`memory` 노드의 값은 U-Boot가 다시 씁니다.](https://github.com/u-boot/u-boot/blob/v2024.04/boot/fdt_support.c#L462-L518) U-Boot는 커널로 넘어가기 직전에 DTB를 열어, 자기가 아는 DRAM 크기로 이 노드를 덮어씁니다. i.MX 8M Plus에서 그 크기는 보드 헤더의 `PHYS_SDRAM_SIZE`와 `PHYS_SDRAM_2_SIZE`를 [더한 값](https://github.com/u-boot/u-boot/blob/v2024.04/arch/arm/mach-imx/imx8m/soc.c#L226-L237)입니다.

덮어쓰는 함수를 PC에서 컴파일해 `acme/cam`의 DTB에 적용해 봤습니다. 넣은 값은 EVK의 6 GB입니다. `acme-cam.dtb`는 [Ch 3](/blog/embedded/bsp/chapter03-device-tree-design#dtc--device-tree-compiler)에서 만드는 파일이고, 값을 꺼내는 `fdtget`은 `dtc`와 함께 설치됩니다.

```text
$ fdtget -t x acme-cam.dtb /memory@40000000 reg
0 40000000 0 80000000
$ fdtget -t x acme-cam-after-uboot.dtb /memory@40000000 reg
0 40000000 0 c0000000 1 0 0 c0000000
```

숫자는 시작 주소와 크기를 위아래 32비트씩 나눠 적은 것입니다. 처음에는 `0x40000000`부터 `0x80000000`, 곧 2 GB였습니다. 뒤에는 3 GB짜리 영역 두 개가 됐습니다. DTS를 제대로 고쳤는데도 커널은 없는 메모리를 있다고 듣습니다.

다만 이 상태로는 커널까지 가기도 어렵습니다. U-Boot는 DRAM의 끝쪽으로 자기를 옮겨 놓고 계속 실행합니다. 6 GB로 알고 있으면 [4 GB 주소 바로 아래](https://github.com/u-boot/u-boot/blob/v2024.04/arch/arm/mach-imx/imx8m/soc.c#L339-L349)가 그 자리입니다. `acme/cam`의 DRAM은 `0xC0000000`에서 끝나므로 거기에는 메모리가 없습니다. `DRAM:` 줄 뒤에서 멈췄다면 이 값부터 봅니다.

거꾸로 DRAM이 늘어난 보드에서는 조용히 틀립니다. DTS에 4 GB를 적고 U-Boot에 2 GB를 남겨 두면, 같은 함수가 노드를 2 GB로 줄입니다. 부팅은 되지만 Linux가 2 GB만 씁니다. 그래서 크기는 두 곳에서 확인합니다. U-Boot가 찍는 `DRAM:` 줄과, 부팅한 뒤 `/sys/firmware/devicetree/base/memory@40000000/reg`입니다. DTS 파일을 읽어서는 알 수 없습니다. 뒤의 파일은 글자가 아니라 바이너리이므로 보드에서 이렇게 읽습니다.

```bash
od -An -tx1 /sys/firmware/devicetree/base/memory@40000000/reg
```

2 GB라면 `00 00 00 00 40 00 00 00 00 00 00 00 80 00 00 00`이어야 합니다. 앞의 8바이트가 시작 주소, 뒤의 8바이트가 크기입니다.

이것은 U-Boot가 디바이스 트리를 커널에 넘기고 `CONFIG_ARCH_FIXUP_FDT_MEMORY`가 켜져 있을 때의 동작입니다. v2024.04의 기본값은 켜짐입니다.

크기를 고치기 전에 먼저 맞아야 할 것이 있습니다. DRAM을 켜는 SPL의 `lpddr4_timing.c`는 EVK에 붙은 부품의 값입니다. 부품이 다르면 다시 만들어야 하며, [Ch 5](/blog/embedded/bsp/chapter05-ddr-params)가 이 일을 다룹니다.

## 차이마다 고칠 자리를 표로 만듭니다

셋째 차이인 이더넷까지 같은 방법으로 찾으면 다음 표가 됩니다. 새 보드를 받으면 이 표부터 만듭니다. 줄은 부팅 순서, 칸은 회로도의 차이입니다.

| 단계 | 콘솔 UART3 | DRAM 2 GB | 이더넷은 EQOS만 |
|---|---|---|---|
| SPL | `init_uart_clk()`, SPL용 DT의 핀 | `lpddr4_timing.c` | |
| BL31 | `IMX_BOOT_UART_BASE`, 접근 권한 표 | | |
| U-Boot | DT의 `stdout-path`와 핀, 환경 변수 `console`(`console=`과 `earlycon=`이 함께 들어 있음) | `PHYS_SDRAM_SIZE`, `PHYS_SDRAM_2` | DT의 `&eqos`, `&fec`, PHY |
| 커널 DT | `stdout-path`, `&uart3`, 핀 | `memory` 노드 | `&eqos`, `&fec`, PHY |
| 커널 설정 | | | NFS root라면 EQOS 드라이버를 모듈이 아니라 커널에 내장(`=y`, [Ch 8](/blog/embedded/bsp/chapter08-kernel-config)) |
| rootfs | login을 띄울 콘솔 | | |

빈칸은 이 보드에서 고칠 것이 없다는 뜻이고, 다른 보드에서도 늘 비는 것은 아닙니다. 예를 들어 BL31과 함께 OP-TEE라는 보안용 OS를 넣으면 그쪽 빌드 옵션에도 DRAM 크기를 적습니다([Ch 7](/blog/embedded/bsp/chapter07-tfa-trustzone)). PHY는 이더넷 컨트롤러와 케이블 사이에서 신호를 바꾸는 칩입니다. 컨트롤러가 EVK와 같아도 PHY의 종류나 주소가 다르면 이 줄을 고칩니다.

## SoC가 정한 것은 건드리지 않습니다

고칠 자리를 찾다 보면 `imx8mp.dtsi`처럼 이름에 보드가 없는 파일도 나옵니다. 이런 파일은 고치지 않습니다. UART3의 주소, 인터럽트 번호, 클록은 칩을 만들 때 정해졌고, 이 칩을 쓰는 모든 보드에서 같습니다.

| SoC가 정한 것 | 보드가 정한 것 |
|---|---|
| CPU 코어의 종류와 수 | DRAM의 부품과 크기 |
| 주변장치의 종류와 주소 | 콘솔로 쓸 UART, 핀마다 고른 기능 |
| 인터럽트와 클록의 구조 | 전원 관리 칩(PMIC), 이더넷 PHY |
| SoC 안의 메모리 | 부팅할 저장 장치, 화면, Wi-Fi 모듈 |

디바이스 트리는 이 경계를 파일로 나눕니다. SoC의 것은 `<soc>.dtsi`에, 보드의 것은 `<board>.dts`에 적습니다. 보드 파일은 SoC 파일을 `#include`하고 다른 값만 덧붙입니다. BeagleBone Black도 원래 BeagleBone의 공통 파일을 가져온 뒤 다른 것만 적습니다. 256 MB로 적힌 `memory` 노드를 512 MB로 덮어쓰고, eMMC와 그 전원을 [더합니다](https://github.com/torvalds/linux/blob/v6.12/arch/arm/boot/dts/ti/omap/am335x-boneblack-common.dtsi). 이 구조로 `acme/cam`의 파일을 쓰는 일은 [Ch 3](/blog/embedded/bsp/chapter03-device-tree-design)에서 합니다.

갈림길에서는 **같은 SoC를 쓰는 다른 보드에서도 참인가**를 묻습니다. 참이면 SoC 파일의 일이고, 아니면 보드 파일의 일입니다. SoC 파일이 정말 틀렸다면 우리 보드에서만 고치지 않고 원본 프로젝트에 고친 내용을 보냅니다. 그래야 커널을 올릴 때 같은 수정을 다시 옮기지 않습니다.

## 출발점은 두 가지입니다

BSP를 빈 폴더에서 시작하지는 않습니다. EVK에서 동작하는 것을 가져와 고칩니다. 가져올 곳은 SoC 회사의 저장소와 원본 프로젝트(mainline) 둘입니다. Buildroot 2026.02.3에는 같은 i.MX 8M Plus EVK의 설정이 두 벌 있어 나란히 볼 수 있습니다.

| 항목 | `imx8mp-evk_defconfig` | `freescale_imx8mpevk_defconfig` |
|---|---|---|
| Linux | mainline 6.12.16 | NXP `linux-imx` `lf-6.12.3-1.0.0` |
| 커널 설정 | arm64 `defconfig` | NXP의 `imx_v8_defconfig` |
| TF-A | mainline v2.12 | NXP `imx-atf` |
| U-Boot | mainline 2025.01 | NXP `uboot-imx` |

이 파일들이 BSP를 한 장으로 줄인 모습이기도 합니다. 어떤 부트로더, 펌웨어, 커널, 디바이스 트리를 어떤 버전으로 묶을지가 40여 줄에 모여 있습니다. 다음은 `imx8mp-evk_defconfig`에서 고른 줄입니다.

```ini
BR2_TARGET_GENERIC_GETTY_PORT="ttymxc1"
BR2_LINUX_KERNEL_CUSTOM_VERSION_VALUE="6.12.16"
BR2_LINUX_KERNEL_INTREE_DTS_NAME="freescale/imx8mp-evk"
BR2_TARGET_ARM_TRUSTED_FIRMWARE_CUSTOM_VERSION_VALUE="v2.12"
BR2_TARGET_ARM_TRUSTED_FIRMWARE_PLATFORM="imx8mp"
BR2_TARGET_UBOOT_CUSTOM_VERSION_VALUE="2025.01"
BR2_TARGET_UBOOT_BOARD_DEFCONFIG="imx8mp_evk"
```

첫 줄이 앞의 표에서 본 rootfs의 login 콘솔입니다. `acme/cam`이라면 `ttymxc2`가 됩니다. DTS와 U-Boot의 이름도 우리 보드의 것으로 바뀝니다.

어느 쪽을 고를지는 **제품에 꼭 필요한 장치가 mainline에 있는가**로 정합니다. "i.MX 8M Plus를 지원하는가"로 물으면 둘 다 "예"라서 답이 나오지 않습니다. 카메라인 `acme/cam`이 영상을 압축하려고 SoC의 인코더 VC8000E를 쓴다고 해 봅시다.

```text
$ cd linux
$ grep -rli vc8000e arch/arm64/boot/dts drivers
arch/arm64/boot/dts/freescale/imx8mp.dtsi
drivers/pmdomain/imx/imx8m-blk-ctrl.c
drivers/pmdomain/imx/gpcv2.c
drivers/clk/imx/clk-imx8mp.c
```

이름은 나오지만 전원과 클록을 켜는 코드뿐입니다. `imx8mp.dtsi`에도 전원과 클록 항목만 있고 인코더 자체의 노드는 없습니다. mainline v6.12로는 이 인코더를 쓸 수 없습니다. NXP의 `lf-6.12.3-1.0.0`에는 노드와 [드라이버](https://github.com/nxp-imx/linux-imx/tree/lf-6.12.3-1.0.0/drivers/mxc/hantro_vc8000e)가 있습니다. 반대로 필요한 장치가 mainline에 모두 있다면, 보안 수정과 새 버전을 바로 받을 수 있는 mainline이 오래 관리하기 쉽습니다. 이름이 안 나온다고 지원이 없다고 단정하지는 않습니다. 드라이버가 다른 이름을 쓸 수 있으므로 `compatible` 문자열로도 찾습니다. 찾는 방법은 [Ch 12](/blog/embedded/bsp/chapter12-driver-add)에 있습니다.

어느 쪽이든 받은 트리를 통째로 고치지 않습니다. 우리 보드의 파일과 패치만 따로 둡니다. Buildroot의 `BR2_EXTERNAL`이나 Yocto의 layer가 그 자리입니다. 무엇을 바꿨는지 보여야 다음 버전으로 옮길 수 있습니다.

## 어디까지 하면 끝났다고 할까

`login:`이 떴다고 BSP가 끝난 것은 아닙니다. login까지 가는 데 카메라나 Wi-Fi는 필요하지 않기 때문입니다. 빌드가 통과한 것은 더 약한 증거입니다. 단계마다 무엇이 보이면 다음으로 넘어갈지 정해 두고, 끝은 제품이 요구하는 장치의 목록으로 정합니다.

| 단계 | 다음으로 넘어가도 되는 신호 | 다루는 장 |
|---|---|---|
| 회로도와 매뉴얼 읽기 | 위의 표처럼 차이마다 고칠 자리가 적힘 | 2, 3, 4 |
| SPL과 DRAM | `U-Boot SPL` 배너가 나오고 메모리 시험을 통과함 | 5, 6 |
| BL31과 U-Boot | `U-Boot` 배너가 나오고 `DRAM:` 크기가 맞음 | 6, 7 |
| 커널과 rootfs | `login:` | 8~11, 16 |
| 주변장치 | 요구한 장치마다 드라이버가 붙고 기능 시험을 통과함 | 12~15 |
| 이미지 | 새로 받은 소스에서 명령 하나로 같은 이미지가 나옴 | 17, 20 |
| 업데이트와 양산 | 업데이트가 실패해도 되살아나고, 시험을 통과함 | 18~21 |

애플리케이션과의 경계도 정해 둡니다. 정하지 않으면 제품의 문제가 모두 BSP로 넘어옵니다.

| BSP가 보장하는 것 | 애플리케이션이 맡는 것 |
|---|---|
| Wi-Fi 장치가 올라오고 주변 AP가 보임 | 어느 AP에 어떤 암호로 붙을지 |
| 이더넷이 요구한 속도를 냄 | 서버와 주고받는 규칙 |
| 카메라에서 프레임을 읽을 수 있음 | 프레임으로 무엇을 할지 |

보드가 바뀔 때 함께 바뀌는지를 물으면 대부분 갈라집니다. 다만 이 기준만으로는 담당을 정할 수 없는 일이 있습니다. 커널의 보안 수정은 보드와 상관없이 나오지만 커널을 묶어 내보내는 쪽이 챙겨야 합니다. 이런 일은 기술로 나뉘지 않으므로 팀이 정해서 적어 둡니다.

BSP는 한 번 만들고 끝나지 않습니다. BeagleBone 공통 파일의 이더넷 PHY에는 "Support GPIO reset on revision C3 boards"라는 주석과 함께 reset 핀이 적혀 있습니다. 보드의 개정판 하나가 디바이스 트리의 줄로 남은 것입니다. 부품이 바뀌면 앞의 표를 다시 채웁니다.

## 보드가 오기 전에 받아 둘 것

차이를 찾는 일은 보드가 없어도 시작할 수 있습니다. 대신 문서가 필요합니다. 오른쪽 칸은 그 준비물이 없을 때 막히는 일입니다.

| 준비물 | 없으면 막히는 곳 |
|---|---|
| 우리 보드와 EVK의 회로도 | 차이를 적을 수 없음 |
| SoC의 레퍼런스 매뉴얼과 데이터시트 | 레지스터와 핀의 전압을 알 수 없음 |
| DRAM과 PMIC의 데이터시트 | DDR 설정과 전원 설정을 채울 수 없음 |
| SoC의 정오표(errata) | 칩의 결함을 우리 실수로 오해함 |
| 전압이 맞는 USB-시리얼 어댑터 | 첫 글자를 볼 수 없음 |
| EVK | 같은 이미지가 정상 보드에서 되는지 비교할 수 없음 |

JTAG 디버거, 로직 애널라이저, 오실로스코프가 있으면 첫 글자가 나오기 전의 문제를 훨씬 빨리 찾습니다. PCB 배치도는 측정할 지점을 찾을 때 씁니다. JTAG이 없어도 시작은 할 수 있습니다. i.MX의 BootROM에는 [USB로 이미지를 받는 모드](https://github.com/u-boot/u-boot/blob/v2024.04/doc/imx/misc/sdp.txt)가 있어, 저장 장치가 비어 있거나 잘못 썼을 때도 PC에서 U-Boot를 올립니다. 회로도에서 이 모드로 들어가는 스위치와 USB 포트가 있는지 먼저 확인합니다.

## 정리

- EVK의 이미지가 새 보드에서 조용한 것은 CPU가 달라서가 아니라, 코드에 EVK의 배선이 적혀 있어서입니다.
- 같은 하드웨어를 단계마다 다른 이름으로 부릅니다. UART2는 `&uart2`, `init_uart_clk(1)`, `0x30890000`, `ttymxc1`이었습니다. 이름을 모두 모은 뒤 검색합니다.
- 두 곳에 적힌 값은 어느 쪽이 이기는지 확인합니다. DRAM 크기는 DTS가 아니라 U-Boot의 값이 커널에 전달됐습니다.
- 같은 SoC의 다른 보드에서도 참인 값은 SoC 파일에 두고 건드리지 않습니다.
- mainline과 SoC 회사의 커널은 SoC 이름이 아니라 꼭 필요한 장치의 목록으로 고릅니다.

## 다음 편

[Ch 2: SoC 데이터시트 읽기](/blog/embedded/bsp/chapter02-datasheet)에서는 표의 첫 칸인 콘솔을 채웁니다. 회로도의 선 두 개에서 출발해 UART3의 핀, 주소, 클록을 매뉴얼과 소스에서 찾습니다.

## 관련 항목

- [Ch 6: U-Boot 보드 포팅](/blog/embedded/bsp/chapter06-u-boot-porting) — EVK의 파일을 복사해 `acme/cam`을 실제로 빌드하는 과정
- [Ch 10: 첫 부팅](/blog/embedded/bsp/chapter10-first-boot) — 단계마다 처음 찍는 줄과, 그 줄이 증명하는 것
- [Bootloader Ch 4: Arm 임베디드 부트 단계](/blog/embedded/bootloader/chapter04-boot-stages) — SPL이 BL31과 U-Boot를 읽어 올리는 과정을 이미지 안에서 확인
- [Buildroot Ch 10: BeagleBone Black 시스템 처음부터 끝까지](/blog/embedded/buildroot/chapter10-real-board) — BL31이 없는 32비트 보드에서 단계마다 어떤 파일을 찾는지와, 굽기 전 검사
- [원문: Linux and the Devicetree](https://www.kernel.org/doc/html/v6.12/devicetree/usage-model.html) — 커널이 보드 정보를 코드에서 떼어 낸 이유
