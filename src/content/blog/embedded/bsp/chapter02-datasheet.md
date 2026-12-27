---
title: "SoC 데이터시트 읽기 — Pin Mux·Clock·Memory Map 파악법"
slug: "embedded/bsp/chapter02-datasheet"
date: 2026-05-18T09:02:00
description: "새 보드의 콘솔 UART 하나를 켜는 데 필요한 핀, 주소, 클록, 부팅 장치를 회로도와 Reference Manual에서 찾고, 찾은 값이 맞는지 커널과 U-Boot 소스로 확인합니다."
series: "BSP Development"
seriesOrder: 2
tags: [embedded, bsp, datasheet, reference-manual]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **수천 쪽짜리 매뉴얼은 처음부터 읽지 않고, 회로도에서 나온 질문을 들고 찾아봅니다.** "이 핀으로 콘솔을 켜려면?"이라는 질문 하나는 핀 기능, 레지스터 주소, 클록 세 곳으로 이어집니다. 찾은 값은 이미 동작하는 커널 소스와 비교해 확인합니다.

## 어떤 문제를 푸는가

i.MX 8M Plus로 만든 카메라 보드 `acme/cam`을 받았다고 해 봅시다. 이 시리즈에서 계속 쓸 가상의 보드입니다. 가장 먼저 할 일은 콘솔에 글자 하나를 띄우는 것입니다. 글자가 나와야 그다음 문제를 볼 수 있기 때문입니다.

회로도에서 디버그 헤더의 선 두 개를 따라가 보니 SoC의 `ECSPI1_SCLK`와 `ECSPI1_MOSI`에 닿습니다. SPI 핀처럼 보이는데, 회로도에는 UART3이라고 적혀 있습니다. **이 두 핀에서 글자가 나오게 하려면 문서의 어디에서 무엇을 찾아야 할까요?**

이 글은 그 답을 끝까지 따라갑니다. 값은 Linux v6.12와 U-Boot v2024.04 소스에서 확인했습니다. 매뉴얼은 쪽 번호 대신 찾을 장과 절의 이름을 적습니다. 실제 보드에서 글자를 확인한 것은 아닙니다.

## 어느 문서를 펴야 하나

SoC 회사는 한 칩에 문서를 여러 개 냅니다. 이름이 비슷하지만 답하는 질문이 다릅니다.

| 문서 | 답하는 질문 |
|---|---|
| 회로도 (보드 회사) | 이 보드에서 어느 핀이 무엇에 연결됐나 |
| 데이터시트(datasheet) | 핀의 위치와 전압, 전기적 한계는 얼마인가 |
| 레퍼런스 매뉴얼(Reference Manual, RM) | 어느 레지스터에 무엇을 쓰면 어떻게 동작하나 |
| 정오표(errata) | 매뉴얼대로 해도 안 되는 것은 무엇인가 |
| 애플리케이션 노트 | DDR 조정처럼 한 주제를 어떻게 하나 |

BSP 작업에서는 회로도와 RM을 가장 많이 오갑니다. RM은 칩이 **할 수 있는** 것을 모두 적고, 회로도는 그 가운데 우리 보드가 **고른** 것을 보여 줍니다. PMIC나 이더넷 PHY처럼 작은 부품은 RM이 따로 없고 데이터시트 안에 레지스터 표가 있는 경우가 많습니다.

이제 콘솔에 필요한 질문을 순서대로 풉니다.

| 질문 | 볼 곳 |
|---|---|
| 1. 이 핀을 UART3으로 쓸 수 있나 | RM 8.2절 IOMUXC |
| 2. UART3의 레지스터는 어디에 있나 | RM 2장 Memory Maps |
| 3. UART3에 들어가는 클록은 얼마인가 | RM 5.1절 CCM(Clock Control Module) |
| 4. 첫 코드는 어디에서 읽나 | RM 6.1절 System Boot, 보드의 스위치 |

장과 절의 번호는 RM Rev. 1(2021년 6월)의 목차 기준입니다. 개정판이 다르면 번호 대신 이름으로 찾습니다.

## 1. 핀이 무엇을 할 수 있는지 찾습니다

칩 바깥으로 나온 단자를 pad라고 합니다. pad 하나는 여러 기능 가운데 하나를 골라 쓰며, 이 선택을 핀 먹스(pin mux)라고 합니다. pad 이름은 대표 기능을 따서 지은 이름일 뿐입니다. `ECSPI1_SCLK`도 UART3으로 쓸 수 있습니다.

RM의 IOMUXC 절은 pad마다 고를 수 있는 기능과 번호를 적습니다. PDF에서 pad 이름 `ECSPI1_SCLK`를 검색하면 그 자리로 갈 수 있습니다. 커널은 같은 내용을 [`imx8mp-pinfunc.h`](https://github.com/torvalds/linux/blob/v6.12/arch/arm64/boot/dts/freescale/imx8mp-pinfunc.h#L646-L653)에 매크로로 옮겨 두었습니다. 이쪽이 검색하기 쉽습니다. 이 파일에는 패키지의 ball 위치가 없습니다. 회로도에 ball 번호만 있다면 데이터시트의 핀 표에서 pad 이름을 먼저 찾습니다.

```text
$ cd arch/arm64/boot/dts/freescale
$ grep -E 'ECSPI1_(SCLK|MOSI)__UART3' imx8mp-pinfunc.h
#define MX8MP_IOMUXC_ECSPI1_SCLK__UART3_DCE_RX                       0x1E0 0x440 0x5F8 0x1 0x4
#define MX8MP_IOMUXC_ECSPI1_SCLK__UART3_DTE_TX                       0x1E0 0x440 0x000 0x1 0x0
#define MX8MP_IOMUXC_ECSPI1_MOSI__UART3_DCE_TX                       0x1E4 0x444 0x000 0x1 0x0
#define MX8MP_IOMUXC_ECSPI1_MOSI__UART3_DTE_RX                       0x1E4 0x444 0x5F8 0x1 0x5
```

이름에서 `__` 앞은 pad, 뒤는 기능입니다. 두 pad 모두 UART3으로 쓸 수 있으니 회로도와 맞습니다. DCE(Data Communications Equipment)와 DTE(Data Terminal Equipment)는 UART의 두 역할이며, 역할이 바뀌면 같은 pad의 송신과 수신이 뒤바뀝니다. [i.MX UART의 기본은 DCE](https://github.com/torvalds/linux/blob/v6.12/Documentation/devicetree/bindings/serial/fsl-imx-uart.yaml#L75-L78)이므로 `ECSPI1_SCLK`가 수신, `ECSPI1_MOSI`가 송신입니다. 회로도에서 이 방향까지 확인합니다. 회로도의 "TX"가 칩에서 본 것인지 PC에서 본 것인지 헷갈리기 쉽습니다.

USB-시리얼 어댑터를 꽂기 전에는 **신호의 전압**도 확인합니다. 회로도에서 두 pad가 속한 전원의 전압을 찾고, 중간에 전압을 바꿔 주는 부품이 있는지 봅니다. 어댑터의 전압을 헤더의 전압에 맞춥니다. 1.8 V 신호에 3.3 V 어댑터를 바로 꽂으면 SoC가 상할 수 있습니다.

숫자 다섯 개는 파일 첫머리의 설명대로 `mux_reg`, `conf_reg`, `input_reg`, `mux_mode`, `input_val`입니다. 앞의 셋은 IOMUXC의 시작 주소에서 떨어진 거리입니다. 시작 주소는 `imx8mp.dtsi`의 `pinctrl@30330000`에 있으므로 `0x1E0`의 실제 주소는 `0x303301E0`입니다. 수신 pad를 예로 읽으면 다음과 같습니다.

| 값 | 뜻 |
|---|---|
| `mux_reg` `0x1E0`, `mux_mode` `0x1` | IOMUXC의 `0x1E0`에 1을 쓰면 pad의 기능이 UART3이 됨 |
| `conf_reg` `0x440` | 풀업(pull-up)과 구동 세기처럼 전기적 설정을 쓸 곳 |
| `input_reg` `0x5F8`, `input_val` `0x4` | UART3의 수신 신호를 이 pad에서 받도록 고름 |

### 수신에는 설정이 하나 더 있습니다

송신 pad의 `input_reg`는 `0x000`, 즉 쓸 것이 없습니다. 수신은 다릅니다. UART3의 수신으로 쓸 수 있는 pad가 여러 개이므로, UART3 쪽에서도 어느 pad의 신호를 들을지 골라야 합니다.

그림은 DCE로 쓸 때의 네 후보입니다. 숫자는 `0x5F8`에 쓸 값입니다.

![UART3의 수신 신호는 네 pad 가운데 하나에서 온다. 입력 선택 레지스터 0x5F8에 1을 쓰면 SD1_DATA7, 2는 NAND_ALE, 4는 ECSPI1_SCLK, 6은 UART3_RXD를 고른다. acme/cam은 4를 쓴다](/images/blog/bsp/diagrams/ch02-uart3-input-select.svg)

pad의 기능만 바꾸고 이 값을 빠뜨리면 **글자는 나오는데 키보드 입력이 안 되는** 콘솔이 될 수 있습니다. 레지스터 값을 손으로 옮길 때 생기는 실수입니다. 매크로를 쓰면 다섯 값이 함께 들어가므로 피할 수 있습니다. 벤더 도구도 같은 일을 합니다. NXP의 [Config Tools for i.MX](https://www.nxp.com/design/design-center/software/development-software/config-tools-for-i-mx-applications-processors:CONFIG-TOOLS-IMX)는 화면에서 핀을 고르면 디바이스 트리 조각을 만들어 주고, TI에는 SysConfig가 있습니다.

## 2. 레지스터 주소는 표에서 읽습니다

RM의 Memory Maps 장은 칩의 주소를 여러 표로 나눠 보여 줍니다. UART처럼 느린 주변장치는 AIPS 버스의 표에 있습니다. U-Boot의 [`imx-regs.h`](https://github.com/u-boot/u-boot/blob/v2024.04/arch/arm/include/asm/arch-imx8m/imx-regs.h#L40-L42)에 옮겨진 UART 주소를 보면 순서가 이상합니다.

```c
#define UART1_BASE_ADDR		0x30860000
#define UART3_BASE_ADDR		0x30880000
#define UART2_BASE_ADDR		0x30890000
```

UART3이 UART2보다 앞에 있습니다. UART1과 UART2의 주소를 보고 규칙을 짐작하면 틀립니다. 우리가 쓸 주소는 `0x30880000`입니다. 커널의 `imx8mp.dtsi`에도 `uart3: serial@30880000`으로 같은 값이 있습니다. 두 곳이 서로 맞으면 옮겨 적다 생긴 실수를 걸러 낼 수 있습니다.

같은 장에서 DRAM이 시작하는 주소도 확인합니다. i.MX 8M Plus EVK는 `0x40000000`부터 3 GB, `0x100000000`부터 3 GB로 나눠 씁니다. 시작 주소는 칩이 정하고, 크기는 보드에 붙은 메모리 부품이 정합니다. 그래서 EVK의 크기를 그대로 베끼면 안 됩니다. 부품에 맞추는 방법은 [Ch 5](/blog/embedded/bsp/chapter05-ddr-params)에서 다룹니다.

## 3. 클록이 얼마로 들어오는지 봅니다

UART는 들어온 클록을 나눠 통신 속도를 만듭니다. 들어오는 클록이 얼마인지 잘못 알면 속도가 어긋나고, 화면에는 깨진 글자가 나옵니다.

클록은 수도관처럼 갈라집니다. 24 MHz 오실레이터(oscillator)에서 시작해 PLL(Phase-Locked Loop)이 주파수를 높이고, 분주기(divider)가 나눠 각 장치로 보냅니다. RM의 CCM 절에서 전체 구조를 봅니다. 아래는 커널의 `clk-imx8mp.c`에서 콘솔과 관련된 부분을 뽑은 것입니다. UART로 들어가는 화살표가 두 개인 것을 봅니다.

![24 MHz 오실레이터에서 SYS_PLL1, ARM_PLL, DRAM_PLL이 갈라진다. UART2의 클록은 입력 0번인 24 MHz 오실레이터나 입력 1번인 SYS_PLL1의 80 MHz 가운데 하나를 고른다](/images/blog/bsp/diagrams/ch02-clock-tree.svg)

그림은 EVK의 콘솔인 UART2이고, UART3의 입력도 0번이 24 MHz, 1번이 80 MHz로 같습니다. U-Boot에서 먼저 실행되는 작은 앞부분인 SPL(Secondary Program Loader)은 [`init_uart_clk()`](https://github.com/u-boot/u-boot/blob/v2024.04/arch/arm/mach-imx/imx8m/clock_imx8mm.c#L308-L339)에서 24 MHz를 고릅니다. 이 함수가 하는 일과 PLL을 거치지 않아서 생기는 차이는 [Ch 4](/blog/embedded/bsp/chapter04-pinmux-clock)에서 봅니다. 함수의 인자는 0부터 세기 때문에 UART3은 `init_uart_clk(2)`입니다.

실제로 24 MHz가 들어오는데 코드가 80 MHz라고 믿고 나누면, 115200을 의도한 속도가 약 34,560이 됩니다(115200 × 24 ÷ 80으로 계산한 값). 글자가 깨질 때 PC의 속도 설정 다음으로 의심할 곳입니다.

## 4. 첫 코드를 어디에서 읽는지 봅니다

앞의 세 값이 맞아도 SoC가 우리 코드를 읽지 않으면 아무것도 나오지 않습니다. 전원을 켠 SoC는 boot mode 핀과 퓨즈(fuse)를 보고 부팅 장치를 정합니다. 어떤 조합이 무엇인지는 RM의 System Boot 절에, 그 핀에 어떤 스위치나 저항이 달렸는지는 회로도에 있습니다.

EVK에서는 SW4 스위치가 이 핀을 정합니다. 자주 쓰는 조합만 옮겼습니다. 1은 ON입니다.

| 부팅 장치 | SW4-1 | SW4-2 | SW4-3 | SW4-4 |
|---|---:|---:|---:|---:|
| 퓨즈 설정을 따름 | 0 | 0 | 0 | 0 |
| USB 다운로드 | 0 | 0 | 0 | 1 |
| eMMC (USDHC3, 기본값) | 0 | 0 | 1 | 0 |
| SD 카드 (USDHC2) | 0 | 0 | 1 | 1 |

NAND, QSPI, ecSPI까지 담은 전체 표는 [NXP의 EVK 시작 안내서](https://www.nxp.com/document/guide/getting-started-with-the-i-mx-8m-plus-evk:GS-iMX-8M-Plus-EVK) 3.4절에 있습니다. 이 표는 EVK의 배선입니다. 우리 보드는 회로도의 저항값으로 같은 표를 새로 만듭니다.

기본값이 eMMC이므로 SD 카드에 U-Boot를 써도 스위치를 바꾸지 않으면 읽지 않습니다. USB 다운로드로 들어가는 방법도 미리 확인해 둡니다. 저장 장치에 잘못 쓴 뒤에도 보드를 되살릴 수 있는 길입니다.

## 찾은 값을 디바이스 트리에 적습니다

여기까지 찾은 것을 모으면 다음과 같습니다.

| 항목 | EVK의 콘솔 | `acme/cam`의 콘솔 |
|---|---|---|
| UART | UART2 | UART3 |
| 주소 | `0x30890000` | `0x30880000` |
| 수신 pad | `UART2_RXD` | `ECSPI1_SCLK` |
| 송신 pad | `UART2_TXD` | `ECSPI1_MOSI` |
| SPL의 클록 함수 | `init_uart_clk(1)` | `init_uart_clk(2)` |

커널에는 디바이스 트리(device tree)로 알려 줍니다. 하드웨어 구성을 적어 커널에 넘기는 파일이며, 문법은 [Ch 3](/blog/embedded/bsp/chapter03-device-tree-design)에서 다룹니다. UART3의 주소와 클록은 SoC 공통 파일 `imx8mp.dtsi`에 이미 있으므로, 보드 파일에는 콘솔로 쓴다는 것과 핀만 적습니다.

```text
/ {
	chosen {
		stdout-path = "serial2:115200n8";
	};
};

&uart3 {
	pinctrl-names = "default";
	pinctrl-0 = <&pinctrl_uart3>;
	status = "okay";
};

&iomuxc {
	pinctrl_uart3: uart3grp {
		fsl,pins = <
			MX8MP_IOMUXC_ECSPI1_SCLK__UART3_DCE_RX	0x140
			MX8MP_IOMUXC_ECSPI1_MOSI__UART3_DCE_TX	0x140
		>;
	};
};
```

`serial2`는 UART2가 아니라 UART3입니다. 커널이 0부터 세기 때문이며, Linux에서 장치 이름도 `ttymxc2`가 됩니다. 매크로 뒤의 `0x140`은 `conf_reg`에 쓸 전기적 설정으로, EVK가 같은 두 pad를 UART3으로 쓸 때의 값을 가져왔습니다. 핀마다 필요한 값이 달라서 EVK의 I2C1 핀에는 `0x400001c2`가 들어갑니다. 비트의 뜻은 [Ch 4](/blog/embedded/bsp/chapter04-pinmux-clock)와 RM에서 확인합니다.

### 빌드한 결과에서 값을 확인합니다

보드에 올리기 전에 컴파일된 파일에서 값을 읽어 봅니다. 위의 조각 앞에 `/dts-v1/;`과 `#include "imx8mp.dtsi"`를 적어 `acme-cam.dts`로 저장하고, [Ch 3의 명령](/blog/embedded/bsp/chapter03-device-tree-design#dtc--device-tree-compiler)으로 `acme-cam.dtb`를 만듭니다. `fdtget`은 `dtc`와 함께 설치되는 도구입니다.

```text
$ fdtget -t x acme-cam.dtb \
    /soc@0/bus@30000000/pinctrl@30330000/uart3grp fsl,pins
1e0 440 5f8 1 4 140 1e4 444 0 1 0 140
```

앞의 여섯 개가 수신, 뒤의 여섯 개가 송신입니다. 앞에서 찾은 다섯 값에 `140`이 하나씩 붙었습니다. RM의 표와 비교할 때는 이 숫자를 씁니다.

### 커널보다 먼저 글자를 봅니다

U-Boot는 드라이버를 준비하기 전에도 글자를 낼 수 있습니다. 새 보드에서는 이 디버그 UART를 켜 두면 더 앞 단계를 볼 수 있습니다.

```ini
CONFIG_DEBUG_UART=y
CONFIG_DEBUG_UART_MXC=y
CONFIG_DEBUG_UART_BASE=0x30880000
CONFIG_DEBUG_UART_CLOCK=24000000
CONFIG_DEBUG_UART_BOARD_INIT=y
```

`DEBUG_UART_MXC`를 빼면 [기본값인 NS16550](https://github.com/u-boot/u-boot/blob/v2024.04/drivers/serial/Kconfig#L232-L235) 드라이버가 선택돼 i.MX에서는 동작하지 않습니다.

핀과 클록은 이 설정만으로 켜지지 않습니다. arm64 U-Boot는 [`board_init_f()`보다 먼저 디버그 UART를 시작](https://github.com/u-boot/u-boot/blob/v2024.04/arch/arm/lib/crt0_64.S#L95-L100)하므로, SPL의 `board_init_f()` 안에 있는 `init_uart_clk(2)`는 그 뒤에야 실행됩니다. 마지막 줄의 `DEBUG_UART_BOARD_INIT`을 켜면 U-Boot가 UART를 쓰기 직전에 보드의 `board_debug_uart_init()`을 부릅니다. SPL과 U-Boot 본체가 모두 이 함수를 부르므로 양쪽에 들어가는 `acme_cam.c`에 둡니다.

```c
#include <debug_uart.h>
#include <asm/arch/clock.h>
#include <asm/arch/imx8mp_pins.h>
#include <asm/mach-imx/iomux-v3.h>

static const iomux_v3_cfg_t uart3_pads[] = {
	MX8MP_PAD_ECSPI1_SCLK__UART3_DCE_RX | MUX_PAD_CTRL(0x140),
	MX8MP_PAD_ECSPI1_MOSI__UART3_DCE_TX | MUX_PAD_CTRL(0x140),
};

void board_debug_uart_init(void)
{
	init_uart_clk(2);
	imx_iomux_v3_setup_multiple_pads(uart3_pads, ARRAY_SIZE(uart3_pads));
}
```

앞에서 찾은 pad, 클록, 전기적 설정이 그대로 들어갔습니다. 이 코드는 v2024.04의 헤더로 컴파일까지만 확인했습니다. 옮기는 과정 전체는 [Ch 6](/blog/embedded/bsp/chapter06-u-boot-porting)에서 다룹니다.

## 글자가 이상할 때 어느 표로 돌아가나

증상을 보면 네 질문 가운데 어디가 틀렸는지 좁힐 수 있습니다.

| 증상 | 다시 볼 것 |
|---|---|
| 아무것도 안 나옴 | 부팅 장치 스위치, 송신 pad와 방향, UART 주소 |
| 글자가 깨짐 | PC의 통신 속도, UART로 들어가는 클록 |
| 나오기는 하는데 입력이 안 됨 | 수신 pad와 `input_reg`·`input_val` |
| 앞부분만 나오고 끊김 | 다음 단계의 콘솔 설정. SPL, BL31([Ch 7](/blog/embedded/bsp/chapter07-tfa-trustzone)의 펌웨어), U-Boot, 커널이 각각 UART를 정함 |

첫 줄은 원인이 많습니다. 오실로스코프로 송신 pad를 보면 갈라집니다. 신호가 있으면 배선과 PC 쪽을, 없으면 부팅 장치와 핀 설정을 봅니다. 배선부터 클록까지 하나씩 지워 가는 점검 목록은 [Ch 4](/blog/embedded/bsp/chapter04-pinmux-clock)에 있습니다.

## 매뉴얼대로 해도 안 되면 정오표를 봅니다

RM은 칩이 설계대로 동작한다고 보고 쓴 문서입니다. 실제 칩의 결함과 피하는 방법은 정오표에 있습니다. 결함마다 번호가 있으므로 그 번호로 소스를 검색하면 우리 커널에 대책이 있는지 알 수 있습니다.

같은 NXP의 i.MX 95를 예로 듭니다. PCIe 결함 ERR051586은 수신기 설정의 기본값이 잘못돼 절전 상태 L1에서 불필요한 timeout을 일으킵니다. 대책은 비트 하나를 0으로 쓰는 것입니다. 메인라인 커널의 버전마다 이 번호가 몇 번 나오는지 세어 보았습니다.

| 커널 | `pci-imx6.c`에서 `ERR051586`이 나온 줄 |
|---|---:|
| v6.12 | 0 |
| v6.15 | 0 |
| v6.16 | 5 |

[대책은 v6.16에 들어왔습니다](https://github.com/torvalds/linux/blob/v6.16/drivers/pci/controller/dwc/pci-imx6.c#L1300-L1312). v6.12에서 갈라져 나온 i.MX 95 커널이라면 따로 가져왔는지 확인해야 합니다. 번호를 적지 않고 고친 코드도 있으므로, 검색 결과가 없으면 정오표가 말하는 레지스터 이름으로 한 번 더 찾습니다.

정오표는 다음 순서로 봅니다.

1. 칩에 찍힌 리비전(revision)을 확인하고, 벤더 사이트에서 최신 정오표를 받습니다. 결함은 칩이 나온 뒤에도 추가됩니다.
2. DDR, 부팅 장치, USB처럼 우리 보드가 쓰는 블록만 고릅니다.
3. 결함 번호로 U-Boot와 커널을 검색합니다.
4. 대책이 없으면 가져오거나, 알려진 문제로 기록해 둡니다.

## 나머지 장치도 같은 방법으로 찾습니다

콘솔이 켜지면 저장 장치, 이더넷, 전원으로 넓힙니다. 질문은 회로도에서 나오므로 먼저 아래 표를 채웁니다. 오른쪽은 그 답이 들어갈 곳입니다.

| 회로도에서 찾을 것 | 쓰이는 곳 |
|---|---|
| 콘솔 UART의 pad와 방향 | 디바이스 트리의 핀 설정, SPL |
| 오실레이터의 주파수 | 클록 설정 |
| boot mode 핀의 저항이나 스위치 | 부팅 장치 표 |
| SD와 eMMC가 연결된 USDHC 번호 | 디바이스 트리, U-Boot의 저장 장치 번호 |
| DDR 부품의 이름, 데이터 폭, rank | [Ch 5](/blog/embedded/bsp/chapter05-ddr-params)의 DDR 설정 |
| PMIC의 이름과 I2C 주소, 전원마다의 전압 | 디바이스 트리의 레귤레이터, SPL |
| 이더넷 PHY의 이름과 MDIO 주소 | 디바이스 트리의 PHY |
| Wi-Fi·BT 모듈의 이름과 연결된 버스 | 디바이스 트리, 커널 설정 |
| 리셋 회로 (`POR_B`, 워치독) | 재부팅과 복구 동작 |

예를 들어 BeagleBone Black은 PMIC가 I2C0의 주소 0x24에 연결돼 디바이스 트리에 `tps@24`로 적혀 있습니다.

첫 부팅과 관계없는 장은 미룹니다. GPU, 비디오 코덱, 카메라 ISP, DSP, NPU는 Linux가 뜬 뒤에 봅니다. PCIe와 CAN은 보드에서 쓸 때만 봅니다. 반대로 IOMUXC, Memory Maps, CCM, System Boot는 장치를 하나 켤 때마다 돌아옵니다.

동작하는 소스에서 거꾸로 찾는 방법도 있습니다. `imx8mp.dtsi`의 UART3에는 `interrupts = <GIC_SPI 28 ...>`이 있습니다. RM 7.1절의 인터럽트 표에서 28번을 찾으면 그 표를 읽는 법을 알 수 있고, 다음 장치부터는 혼자 찾을 수 있습니다. PDF에서 검색이 되지 않으면 스캔본일 수 있으니 벤더 사이트에서 원본을 다시 받습니다.

## 정리

- 회로도에서 질문을 만들고 RM에서 답을 찾습니다. 콘솔 하나에 핀, 주소, 클록, 부팅 장치 네 가지가 필요했습니다.
- pad의 이름으로 기능을 짐작하지 않습니다. `ECSPI1_SCLK`가 UART3의 수신이었습니다.
- 수신 pad에는 입력을 고르는 레지스터가 하나 더 있습니다. 출력만 되고 입력이 안 되면 먼저 봅니다.
- 찾은 값은 커널과 U-Boot 소스에서 한 번 더 확인하고, 컴파일한 DTB에서 읽어 봅니다.
- 매뉴얼대로 해도 안 되면 최신 정오표를 받아 결함 번호로 소스를 검색합니다.

## 다음 편

[Ch 3: Device Tree 설계](/blog/embedded/bsp/chapter03-device-tree-design)에서는 이 장에서 적은 조각을 보드 하나의 디바이스 트리로 완성합니다. SoC 공통 파일과 보드 파일을 어떻게 나누는지 봅니다.

## 관련 항목

- [Ch 1: BSP의 본질 분해](/blog/embedded/bsp/chapter01-what-is-bsp) — 회로도와 매뉴얼 말고도 시작 전에 받아 둘 자료
- [Ch 4: Pin Mux와 Clock](/blog/embedded/bsp/chapter04-pinmux-clock) — 이 장에서 찾은 핀과 클록을 U-Boot와 커널이 설정하는 과정
- [Ch 7: TF-A·TrustZone 통합](/blog/embedded/bsp/chapter07-tfa-trustzone) — 같은 UART3을 BL31의 콘솔로 바꾸는 방법
- [Embedded Debugging Ch 20: Errata·Workaround·ECO](/blog/tools/debugging/embedded/chapter20-errata-workaround-eco) — 결함을 확정하고 대책을 설계하는 과정
- [PCIe Ch 6: Power Management](/blog/embedded/hardware/pcie/chapter06-power-management) — ERR051586에 나온 L1이 어떤 상태인지
