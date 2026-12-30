---
title: "새 보드 Device Tree 설계 — node·property·phandle 작성 흐름"
slug: "embedded/bsp/chapter03-device-tree-design"
date: 2026-05-18T09:03:00
description: "SoC 파일과 회로도만 있는 보드의 디바이스 트리를 처음부터 씁니다. 상속, 주소, 인터럽트, phandle을 실제 파일로 익히고, 일부러 넣은 실수 열두 가지를 어떤 검사가 잡고 무엇이 놓치는지 확인합니다."
series: "BSP Development"
seriesOrder: 3
tags: [embedded, bsp, device-tree, dts]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **디바이스 트리는 SoC 파일을 물려받아, 회로도에서 온 사실만 덧붙여 씁니다.** 컴파일러와 스키마 검사는 문법과 이름의 실수를 잡습니다. 핀을 잘못 고른 것처럼 문법이 맞는 실수는 회로도와 대조해야만 드러납니다.

## 어떤 문제를 푸는가

[Ch 2](/blog/embedded/bsp/chapter02-datasheet)에서 `acme/cam`의 콘솔이 UART3이라는 것을 찾았습니다. 이제 DRAM 2 GB, eMMC, 전원 관리 칩(PMIC), 이더넷까지 커널에 알려 줘야 합니다. 이 정보를 담는 파일이 디바이스 트리(DT, Device Tree)입니다. 커널에 이 보드의 파일은 없습니다. **무엇을 적고, 무엇은 적지 않아도 되며, 보드에 올리기 전에 맞게 썼는지 어떻게 알까요?**

DT는 하드웨어 구성을 적은 데이터입니다. 덕분에 커널 하나로 여러 보드를 부팅합니다. Debian 13의 arm64 커널 패키지(6.12.116)에는 커널 이미지가 하나인데, i.MX 8M Plus 보드용 `imx8mp*.dtb` 파일은 36개입니다.

사람이 쓰는 파일은 DTS(Device Tree Source)이고, 여러 보드가 함께 쓰는 부분은 확장자가 `.dtsi`입니다. 컴파일러 `dtc`가 이것을 DTB(Device Tree Blob)로 바꾸면 부트로더가 커널에 넘깁니다. 이 글의 파일은 Linux v6.12 소스와 dtc 1.8.1로 컴파일하고 검사했습니다. `acme/cam`은 가상의 보드이므로 실제로 부팅하지는 않았습니다.

## 빈 보드 파일에서 시작합니다

가장 작은 보드 파일은 이렇습니다.

```dts
/dts-v1/;
#include "imx8mp.dtsi"
/ { model = "x"; compatible = "fsl,imx8mp"; };
```

`imx8mp.dtsi`에는 SoC 안의 장치가 모두 들어 있습니다. 주소, 인터럽트, 클록까지 적혀 있으므로 우리가 다시 쓸 필요가 없습니다. 대신 보드마다 쓰는 것이 다른 장치는 꺼져 있습니다. 이 파일에는 `status = "disabled"`가 63번 나오고 `"okay"`는 한 번도 없습니다. UART3도 꺼진 채입니다.

```dts
uart3: serial@30880000 {
	compatible = "fsl,imx8mp-uart", "fsl,imx6q-uart";
	reg = <0x30880000 0x10000>;
	interrupts = <GIC_SPI 28 IRQ_TYPE_LEVEL_HIGH>;
	clocks = <&clk IMX8MP_CLK_UART3_ROOT>,
		 <&clk IMX8MP_CLK_UART3_ROOT>;
	clock-names = "ipg", "per";
	/* dmas and dma-names left out */
	status = "disabled";
};
```

`uart3:`은 레이블(label)입니다. 보드 파일에서 `&uart3 { ... }`이라고 쓰면 이 노드를 찾아가 속성을 덧붙이거나 덮어씁니다. 그래서 보드 파일이 할 일은 세 가지로 줄어듭니다. **쓰는 장치를 켜고, 핀을 고르고, SoC 밖에 붙은 칩을 적습니다.**

`imx8mp.dtsi`를 복사해 고치지는 않습니다. 커널을 올릴 때 SoC 파일의 수정이 우리 보드에 오지 않기 때문입니다. EVK의 `imx8mp-evk.dts`도 `#include`하지 않고 참고만 합니다. EVK에만 있는 화면과 CAN까지 켜지기 때문입니다.

## 노드 하나를 읽는 법

위 노드의 속성은 거의 모든 장치에 나옵니다.

| 속성 | 뜻 | 누가 정하나 |
|---|---|---|
| `compatible` | 어떤 드라이버가 맡나. 앞이 정확한 이름, 뒤가 호환되는 이름 | SoC, 부품 |
| `reg` | 레지스터의 시작 주소와 크기 | SoC. I2C 장치라면 회로도의 주소 핀 |
| `interrupts` | 인터럽트 번호와 신호 모양 | SoC. 외부 칩이라면 회로도 |
| `clocks`, `clock-names` | 필요한 클록과 그 역할 이름 | SoC |
| `status` | `"okay"`면 켬. 아예 없어도 켜진 것으로 봄 | 보드 |

`compatible`은 마음대로 짓지 않습니다. 드라이버가 가진 이름표와 글자까지 같아야 붙습니다. 예외는 맨 위 `/` 노드에 적는 보드 이름입니다. 여기에는 `acme,imx8mp-cam`처럼 새 이름을 짓고 뒤에 `fsl,imx8mp`를 붙입니다.

### 인터럽트 번호에 32를 더하지 않습니다

`GIC_SPI 28`의 GIC(Generic Interrupt Controller)는 Arm의 인터럽트 컨트롤러입니다. 이때 SPI는 통신 버스가 아니라 여러 코어가 함께 받는 주변장치 인터럽트(Shared Peripheral Interrupt)입니다. GIC 하드웨어는 앞의 32개를 코어끼리 쓰는 신호와 코어마다 따로 있는 신호에 쓰고 SPI를 32번부터 셉니다. DT에는 SPI 안에서의 번호 28을 적고, 32는 [드라이버가 더합니다](https://github.com/torvalds/linux/blob/v6.12/drivers/irqchip/irq-gic-v3.c#L1631). 매뉴얼의 표가 어느 쪽 번호인지 확인해야 합니다. 같은 SoC의 다른 장치 하나를 `imx8mp.dtsi`와 비교하면 알 수 있습니다.

부팅한 뒤 로그에 나오는 번호는 또 다릅니다. QEMU의 가상 보드에서 DT에 1번으로 적힌 UART가 `ttyAMA0 at MMIO 0x9000000 (irq = 13, ...)`으로 나왔습니다. 13은 커널이 붙인 번호이므로 DT와 비교하지 않습니다.

### `&이름`은 숫자로 바뀝니다

`clocks = <&clk ...>`처럼 한 노드가 다른 노드를 가리키면, `dtc`는 대상 노드에 `phandle`이라는 번호를 붙이고 `&clk` 자리에 그 번호를 적습니다. 뒤에서 만들 DTB에서 UART3의 핀 설정을 읽어 보면 보입니다. `fdtget`은 `dtc`와 함께 설치되는 도구입니다.

```text
$ U=$(fdtget acme-cam.dtb /aliases serial2); echo $U
/soc@0/bus@30800000/spba-bus@30800000/serial@30880000
$ fdtget acme-cam.dtb $U pinctrl-0
40
$ fdtget acme-cam.dtb /soc@0/bus@30000000/pinctrl@30330000/uart3grp phandle
40
```

40은 컴파일할 때마다 달라질 수 있는 번호입니다. 그래서 직접 적지 않고 늘 `&이름`으로 씁니다.

### 노드 이름의 주소가 CPU 주소가 아닐 수 있습니다

노드 이름의 `@` 뒤에는 그 노드의 `reg` 첫 주소를 적습니다. i.MX 8M Plus에서는 이 값이 매뉴얼의 주소와 같습니다. 모든 SoC가 그렇지는 않습니다. BeagleBone Black의 콘솔 UART는 CPU에서 `0x44e09000`인데 노드 이름은 `serial@0`입니다.

![BeagleBone Black의 콘솔 UART 주소가 만들어지는 순서. serial@0의 0x0에 target-module@9000이 0x9000을, segment@200000이 0x200000을, interconnect@44c00000이 0x44c00000을 더해 CPU가 보는 주소 0x44e09000이 된다](/images/blog/bsp/diagrams/ch03-ranges.svg)

부모 노드의 `ranges` 속성이 자식의 주소를 한 층씩 옮깁니다. 이런 SoC에서는 매뉴얼의 주소로 노드를 검색하면 나오지 않습니다. `/aliases`에서 `serial0`의 경로를 찾아 부모를 따라 올라갑니다.

`reg`에 숫자를 몇 개 적을지도 부모가 정합니다. 32비트 숫자 하나를 셀(cell)이라고 하고, 부모의 `#address-cells`와 `#size-cells`가 주소와 크기의 셀 수입니다. i.MX 8M Plus의 맨 위는 둘 다 2라서 `memory`는 숫자 네 개를 쓰고, `soc@0` 아래의 UART는 둘 다 1이라 두 개를 씁니다.

## 회로도의 사실을 한 덩어리씩 옮깁니다

이제 `acme-cam.dts`를 씁니다. 아래 네 조각을 순서대로 이어 붙이면 컴파일되는 파일 하나가 됩니다. 먼저 보드의 이름, 콘솔, 메모리입니다.

```dts
/dts-v1/;

#include "imx8mp.dtsi"

/ {
	model = "ACME i.MX 8M Plus Camera Board";
	compatible = "acme,imx8mp-cam", "fsl,imx8mp";

	chosen {
		stdout-path = "serial2:115200n8";
	};

	memory@40000000 {
		device_type = "memory";
		reg = <0x0 0x40000000 0x0 0x80000000>;	/* 2 GB */
	};
};
```

`serial2`가 UART3인 이유는 [Ch 2](/blog/embedded/bsp/chapter02-datasheet)에서 봤습니다. `memory`의 크기는 U-Boot가 자기 값으로 덮어쓰므로 [U-Boot 쪽도 함께 고칩니다](/blog/embedded/bsp/chapter01-what-is-bsp#dram-크기는-u-boot의-값이-이깁니다).

다음은 콘솔과 eMMC입니다. SoC 안에 있는 장치라 켜고 핀만 고르면 됩니다.

```dts
&uart3 {
	pinctrl-names = "default";
	pinctrl-0 = <&pinctrl_uart3>;
	status = "okay";
};

&usdhc3 {
	pinctrl-names = "default";
	pinctrl-0 = <&pinctrl_usdhc3>;
	bus-width = <8>;	/* eight data lines on the schematic */
	non-removable;		/* soldered eMMC, no card detect */
	status = "okay";
};
```

PMIC와 이더넷 PHY는 SoC 밖의 칩입니다. 이들이 매달린 버스 노드 안에 새 노드를 만듭니다.

```dts
&i2c1 {
	pinctrl-names = "default";
	pinctrl-0 = <&pinctrl_i2c1>;
	clock-frequency = <400000>;
	status = "okay";

	pmic@25 {
		compatible = "nxp,pca9450c";
		reg = <0x25>;
		pinctrl-names = "default";
		pinctrl-0 = <&pinctrl_pmic>;
		interrupt-parent = <&gpio1>;
		interrupts = <3 IRQ_TYPE_LEVEL_LOW>;

		regulators {
			BUCK2 {
				regulator-name = "BUCK2";
				regulator-min-microvolt = <720000>;
				regulator-max-microvolt = <1025000>;
				regulator-boot-on;
				regulator-always-on;
			};
			/* add one node for every other rail the board uses */
		};
	};
};

&eqos {
	pinctrl-names = "default";
	pinctrl-0 = <&pinctrl_eqos>;
	phy-mode = "rgmii-id";
	phy-handle = <&ethphy0>;
	status = "okay";

	mdio {
		compatible = "snps,dwmac-mdio";
		#address-cells = <1>;
		#size-cells = <0>;

		ethphy0: ethernet-phy@1 {
			compatible = "ethernet-phy-ieee802.3-c22";
			reg = <1>;
			reset-gpios = <&gpio4 22 GPIO_ACTIVE_LOW>;
			reset-assert-us = <10000>;
			reset-deassert-us = <80000>;
		};
	};
};
```

회로도에서 확인할 것은 다음과 같습니다. 이 예는 해당 회로가 EVK와 같다고 보고 EVK의 값을 가져왔습니다.

| 적은 값 | 회로도와 부품 데이터시트에서 볼 것 |
|---|---|
| `reg = <0x25>` | PMIC의 I2C 주소 |
| `interrupts = <3 IRQ_TYPE_LEVEL_LOW>` | PMIC의 인터럽트 선이 닿은 핀(GPIO1의 3번), 신호가 켜질 때의 전압 |
| `reg = <1>` | PHY의 주소 핀 |
| `phy-mode` | 송수신 지연을 PHY가 만드는지(`rgmii-id`), 배선이나 SoC가 만드는지 |
| `reset-gpios`와 시간 | 리셋 선이 닿은 핀, PHY 데이터시트의 최소 시간 |
| `regulator-*-microvolt` | 각 전원이 받아도 되는 전압 범위 |

PMIC의 인터럽트는 GIC가 아니라 GPIO 컨트롤러로 들어갑니다. `interrupt-parent`를 바꾸면 숫자의 개수와 뜻도 바뀝니다. GPIO에서는 핀 번호와 신호 모양, 두 개입니다.

> ⚠️ `regulator-min-microvolt`와 `regulator-max-microvolt`는 커널이 그 전원을 실제로 바꿀 수 있는 범위입니다. 부품이 견디는 전압보다 높게 적으면 칩이 망가질 수 있습니다. 위의 BUCK2 값은 EVK의 것이므로 그대로 옮기지 말고 회로도와 부품 데이터시트의 범위를 적습니다.

`mdio` 노드의 `compatible`은 빼기 쉽지만 필요합니다. EQOS의 드라이버는 자식 노드의 이름이 아니라 `snps,dwmac-mdio`라는 [`compatible`로 PHY가 달린 버스를 찾습니다](https://github.com/torvalds/linux/blob/v6.12/drivers/net/ethernet/stmicro/stmmac/stmmac_platform.c#L309-L332). 찾지 못하면 버스를 만들지 않아 PHY도 읽지 못합니다.

EVK의 PHY 노드에 있는 `eee-broken-1000t`와 `realtek,clkout-disable`은 옮기지 않았습니다. EVK에 붙은 Realtek PHY와 그 회로를 위한 값이기 때문입니다. 우리 보드의 PHY가 같은 부품이라면 필요한지 따로 확인합니다.

마지막은 핀입니다. pad 이름과 값을 찾는 법은 [Ch 2](/blog/embedded/bsp/chapter02-datasheet)에, 값의 비트 뜻은 [Ch 4](/blog/embedded/bsp/chapter04-pinmux-clock)에 있습니다.

<details>
<summary>핀 그룹 다섯 개 전체</summary>

```dts
&iomuxc {
	pinctrl_uart3: uart3grp {
		fsl,pins = <
			MX8MP_IOMUXC_ECSPI1_SCLK__UART3_DCE_RX	0x140
			MX8MP_IOMUXC_ECSPI1_MOSI__UART3_DCE_TX	0x140
		>;
	};

	pinctrl_i2c1: i2c1grp {
		fsl,pins = <
			MX8MP_IOMUXC_I2C1_SCL__I2C1_SCL		0x400001c2
			MX8MP_IOMUXC_I2C1_SDA__I2C1_SDA		0x400001c2
		>;
	};

	pinctrl_pmic: pmicgrp {
		fsl,pins = <
			MX8MP_IOMUXC_GPIO1_IO03__GPIO1_IO03	0x1c0
		>;
	};

	pinctrl_usdhc3: usdhc3grp {
		fsl,pins = <
			MX8MP_IOMUXC_NAND_WE_B__USDHC3_CLK	0x190
			MX8MP_IOMUXC_NAND_WP_B__USDHC3_CMD	0x1d0
			MX8MP_IOMUXC_NAND_DATA04__USDHC3_DATA0	0x1d0
			MX8MP_IOMUXC_NAND_DATA05__USDHC3_DATA1	0x1d0
			MX8MP_IOMUXC_NAND_DATA06__USDHC3_DATA2	0x1d0
			MX8MP_IOMUXC_NAND_DATA07__USDHC3_DATA3	0x1d0
			MX8MP_IOMUXC_NAND_RE_B__USDHC3_DATA4	0x1d0
			MX8MP_IOMUXC_NAND_CE2_B__USDHC3_DATA5	0x1d0
			MX8MP_IOMUXC_NAND_CE3_B__USDHC3_DATA6	0x1d0
			MX8MP_IOMUXC_NAND_CLE__USDHC3_DATA7	0x1d0
			MX8MP_IOMUXC_NAND_CE1_B__USDHC3_STROBE	0x190
		>;
	};

	pinctrl_eqos: eqosgrp {
		fsl,pins = <
			MX8MP_IOMUXC_ENET_MDC__ENET_QOS_MDC				0x2
			MX8MP_IOMUXC_ENET_MDIO__ENET_QOS_MDIO				0x2
			MX8MP_IOMUXC_ENET_RD0__ENET_QOS_RGMII_RD0			0x90
			MX8MP_IOMUXC_ENET_RD1__ENET_QOS_RGMII_RD1			0x90
			MX8MP_IOMUXC_ENET_RD2__ENET_QOS_RGMII_RD2			0x90
			MX8MP_IOMUXC_ENET_RD3__ENET_QOS_RGMII_RD3			0x90
			MX8MP_IOMUXC_ENET_RXC__CCM_ENET_QOS_CLOCK_GENERATE_RX_CLK	0x90
			MX8MP_IOMUXC_ENET_RX_CTL__ENET_QOS_RGMII_RX_CTL			0x90
			MX8MP_IOMUXC_ENET_TD0__ENET_QOS_RGMII_TD0			0x16
			MX8MP_IOMUXC_ENET_TD1__ENET_QOS_RGMII_TD1			0x16
			MX8MP_IOMUXC_ENET_TD2__ENET_QOS_RGMII_TD2			0x16
			MX8MP_IOMUXC_ENET_TD3__ENET_QOS_RGMII_TD3			0x16
			MX8MP_IOMUXC_ENET_TX_CTL__ENET_QOS_RGMII_TX_CTL			0x16
			MX8MP_IOMUXC_ENET_TXC__CCM_ENET_QOS_CLOCK_GENERATE_TX_CLK	0x16
			MX8MP_IOMUXC_SAI2_RXC__GPIO4_IO22				0x10
		>;
	};
};
```

</details>

## dtc — Device Tree Compiler

커널 소스 안에서는 파일을 `arch/arm64/boot/dts/freescale/`에 넣고 그 폴더의 `Makefile`에 `dtb-$(CONFIG_ARCH_MXC) += acme-cam.dtb`를 더합니다. 그다음 커널 소스의 맨 위 폴더에서 빌드합니다.

```bash
export ARCH=arm64 CROSS_COMPILE=aarch64-linux-gnu-
make defconfig
make dtbs
```

x86 PC에서 `ARCH`를 정하지 않으면 PC의 아키텍처로 설정하므로 이 DTB는 만들어지지 않습니다. 툴체인 준비는 [Ch 8](/blog/embedded/bsp/chapter08-kernel-config)에 있습니다. 파일 하나만 빨리 확인하고 싶다면 두 단계를 직접 부를 수 있습니다. `#include`와 `GIC_SPI` 같은 매크로를 C 전처리기가 먼저 풀고, 그 결과를 `dtc`가 받습니다.

```bash
# K is the Linux v6.12 source tree; acme-cam.dts is in the current directory
K=$HOME/linux
D=$K/arch/arm64/boot/dts/freescale
clang -E -nostdinc -undef -D__DTS__ -x assembler-with-cpp \
    -I $K/include -I $D -o acme-cam.pp acme-cam.dts
dtc -I dts -O dtb -o acme-cam.dtb acme-cam.pp
```

`gcc`로 바꿔도 되는 옵션입니다. 전처리 없이 `dtc`에 바로 넣으면 `#include` 줄에서 멈춥니다. 우리 파일이 맞아도 `imx8mp.dtsi`의 `pcie` 노드에 대한 경고 다섯 줄이 나옵니다. 빈 보드 파일을 컴파일해도 나오는 줄이므로, 새로 생긴 줄만 봅니다.

오류가 가리키는 파일 이름도 조심해서 읽습니다. `&pinctrl_uart3`을 `&pinctrl_uart9`로 잘못 적었을 때입니다.

```text
.../imx8mp.dtsi:1086.28-1096.7: ERROR (phandle_references): /soc@0/.../serial@30880000: Reference to non-existent node or label "pinctrl_uart9"
  also defined at acme-cam.dts:19.8-23.3
```

앞에 나온 `imx8mp.dtsi`는 노드가 처음 만들어진 자리입니다. 고칠 곳은 `also defined at` 뒤의 우리 파일입니다. (경로는 줄였습니다.)

## 이름은 스키마 검사가 봅니다

`dtc`는 `compatible`이나 속성의 이름이 맞는지 모릅니다. 장치마다 어떤 속성이 있어야 하는지는 커널의 `Documentation/devicetree/bindings/`에 YAML 파일로 적혀 있습니다. 이것을 바인딩(binding)이라고 하고, `dt-validate`가 DTB와 대조합니다.

```bash
python3 -m venv venv
venv/bin/pip install "jsonschema<4.18" dtschema==2025.8
venv/bin/dt-mk-schema -j $K/Documentation/devicetree/bindings > schema.json
venv/bin/dt-validate -m -s schema.json acme-cam.dtb
```

`-m`은 맞는 바인딩이 하나도 없는 `compatible`까지 출력하라는 옵션입니다. Python 3.9에서 실행했습니다. 3.15에서는 `dt-mk-schema`가 `TypeError`로 멈췄습니다. 커널 소스 안에서는 `make dtbs_check`가 같은 일을 합니다.

맞게 쓴 `acme-cam.dtb`도 깨끗하게 끝나지는 않습니다. 보드 이름 `acme,imx8mp-cam`이 [i.MX 보드 목록](https://github.com/torvalds/linux/blob/v6.12/Documentation/devicetree/bindings/arm/fsl.yaml)에 없다는 긴 오류와, SoC 파일의 `pcie-ep`에 대한 오류 둘이 나옵니다. 커널에 보드를 등록하려면 앞의 목록에 이름을 더하고, 회사 안에서만 쓴다면 이 출력을 저장해 두고 새로 생긴 줄만 봅니다. 그 비교를 스크립트로 만든 것이 [Ch 12](/blog/embedded/bsp/chapter12-driver-add#전체-코드로-재현하기)의 `static.sh`입니다.

## 어떤 검사가 무엇을 놓치나

`acme-cam.dts`에 실수를 하나씩 넣고 두 검사를 돌렸습니다.

| 넣은 실수 | `dtc` | `dt-validate` |
|---|---|---|
| 없는 레이블 `&pinctrl_uart9` | **오류** | |
| `memory`의 `reg`를 두 셀로 적음 | **경고** `reg_format` | **잡음** |
| GPIO 인터럽트를 한 셀로 적음 | **경고** `interrupts_property` | 놓침 |
| 이름은 `pmic@26`, `reg`는 `0x25` | **경고** `i2c_bus_reg` | 놓침 |
| `pinctrl-0`을 `pinctrl0`으로 적음 | 놓침 | **잡음** |
| `nxp,pca9450c`를 `nxp,pca9405c`로 적음 | 놓침 | **잡음** (`-m`이 있을 때) |
| `mdio`의 `compatible`을 뺌 | 놓침 | **잡음** |
| `&uart3`의 `status`를 뺌 | 놓침 | 놓침 |
| `&uart3`의 핀 설정을 통째로 뺌 | 놓침 | 놓침 |
| 송신 pad를 옆의 `ECSPI1_MISO`로 적음 | 놓침 | 놓침 |
| pad 하나를 두 그룹에 적음 | 놓침 | 놓침 |
| PHY 주소를 1 대신 3으로 적음 | 놓침 | 놓침 |

위의 일곱 줄은 파일만 보고 알 수 있는 실수입니다. 아래 다섯 줄은 문법도 이름도 맞습니다. UART3을 쓰지 않는 보드도 있고 PHY 주소가 3인 보드도 있으니, 틀렸다는 것은 우리 회로도만 압니다. **경고가 하나도 없다는 것은 보드와 맞다는 뜻이 아닙니다.**

`dtc`의 첫 줄만 오류이고 나머지는 경고입니다. 경고가 있어도 DTB는 만들어지므로 빌드가 성공했는지만 보면 지나칩니다.

노드 이름의 주소와 `reg`가 다른 실수는 자리에 따라 잡히기도 하고 안 잡히기도 합니다. `dtc`가 부모 버스의 종류를 알아야 비교할 수 있기 때문입니다.

| 넣은 실수 | `dtc`의 경고 |
|---|---|
| I2C 버스 아래에서 `pmic@26`, `reg = <0x25>` | `i2c_bus_reg` |
| `simple-bus`인 `bus@30000000` 아래에서 `foo@30990000`, `reg`는 `0x30880000` | `simple_bus_reg`, 맞는 이름도 알려 줌 |
| `widget@10`에 `reg`가 없음 | `unit_address_vs_reg` |
| 루트 바로 아래에서 `memory@50000000`, `reg`는 `0x40000000` | 없음 |

### 남은 다섯 가지는 DTB를 읽어 확인합니다

DTS가 아니라 컴파일된 DTB를 회로도와 대조합니다. 여러 파일을 거쳐 나온 최종값이기 때문입니다.

```text
$ fdtget acme-cam.dtb $U status
okay
$ fdtget -t x acme-cam.dtb /soc@0/bus@30000000/pinctrl@30330000/uart3grp fsl,pins
1e0 440 5f8 1 4 140 1e4 444 0 1 0 140
```

`$U`는 앞에서 `serial2`로 찾은 경로입니다. 콘솔로 고른 UART가 켜져 있는지, 그 핀의 레지스터가 회로도의 pad와 맞는지를 한 줄씩 확인합니다. 숫자를 pad로 옮기는 법은 [Ch 2](/blog/embedded/bsp/chapter02-datasheet)에 있습니다.

보드에서는 이렇게 나타납니다.

| 실수 | 보드에서 보이는 것 |
|---|---|
| `status`를 뺌 | 드라이버 로그가 한 줄도 없음. 장치가 만들어지지 않았기 때문 |
| 핀 설정을 뺌 | 부트로더가 같은 핀을 이미 맞춰 두었다면 동작함. 부트로더를 바꾸면 갑자기 멈춤 |
| 다른 pad를 고름 | 드라이버는 정상으로 붙고 신호만 나오지 않음. 부트로더가 맞는 pad를 이미 맞춰 두었다면 신호가 나와서 실수가 가려짐 |
| pad를 두 번 씀 | 나중에 켜지는 장치가 [`pin ... already requested by ...`](https://github.com/torvalds/linux/blob/v6.12/drivers/pinctrl/pinmux.c#L130-L136)를 남기고 실패 |
| PHY 주소가 틀림 | 이더넷 컨트롤러는 보이는데 PHY를 찾지 못함 |

이 표는 커널 소스에서 확인한 동작으로, `acme/cam`에서 본 로그는 아닙니다. 드라이버가 붙지 않는 이유를 순서대로 찾는 법은 [Ch 12](/blog/embedded/bsp/chapter12-driver-add)가 다룹니다.

## 부팅한 뒤에는 커널이 받은 것을 봅니다

파일이 맞아도 다른 DTB로 부팅했거나 부트로더가 고쳤을 수 있습니다. 커널이 실제로 받은 트리는 `/sys/firmware/devicetree/base/`에 폴더와 파일로 나옵니다.

```bash
tr '\0' '\n' < /sys/firmware/devicetree/base/compatible
dtc -I fs -O dts /sys/firmware/devicetree/base > running.dts
```

첫 줄의 결과가 `acme,imx8mp-cam`인지부터 봅니다. 둘째 줄은 트리 전체를 DTS로 되돌립니다. 이 폴더가 비어 있다면 DT로 부팅한 것이 아닙니다. QEMU의 arm64 가상 머신을 기본 설정으로 부팅하면 그렇습니다. 이때는 PC처럼 ACPI라는 다른 표가 하드웨어를 설명합니다.

## 보드가 여러 종류라면

`acme/cam`에 카메라 모듈이 다른 제품이 생기면 두 가지 방법이 있습니다.

| 방법 | 맞는 경우 |
|---|---|
| 공통 `.dtsi` + 제품마다 `.dts` | 제품의 종류가 출하할 때 정해짐 |
| 기본 DTB + 오버레이(overlay) | 모듈을 나중에 바꿔 끼움. 조합이 많음 |

오버레이는 기본 DTB에 얹는 조각입니다. 커널 v6.12에도 Gateworks 보드에 IMX219 카메라를 더하는 `imx8mp-venice-gw74xx-imx219.dtso`가 있습니다. 이 조각은 `&i2c4`에 센서 노드를 더하고, 센서에 줄 24 MHz 클록 노드 `cam24m`도 정의합니다. 조각이 `&i2c4`처럼 레이블을 쓰므로 기본 DTB를 `dtc -@`로 컴파일해 레이블을 남겨야 합니다. 전처리는 앞과 같고 `dtc`의 옵션만 다릅니다.

```bash
G=$D/imx8mp-venice-gw74xx
pp() { clang -E -nostdinc -undef -D__DTS__ -x assembler-with-cpp \
           -I $K/include -I $D -o $2 $1; }
pp $G.dts base.pp
pp $G-imx219.dtso imx219.pp
dtc -@ -I dts -O dtb -o base.dtb base.pp
dtc -@ -I dts -O dtb -o imx219.dtbo imx219.pp
fdtoverlay -i base.dtb -o merged.dtb imx219.dtbo
fdtget merged.dtb /cam24m clock-frequency    # 24000000
```

기본 DTB에서 `-@`를 빠뜨리면 합치는 단계에서 멈춥니다. 아래의 `base-nosym.dtb`가 그렇게 만든 파일입니다.

```text
$ fdtoverlay -i base-nosym.dtb -o merged2.dtb imx219.dtbo

Failed to apply 'imx219.dtbo': FDT_ERR_BADOFFSET
base blob does not have a '/__symbols__' node, make sure you have compiled the base blob with '-@' option
```

합치는 일은 빌드할 때 `fdtoverlay`로 하거나 U-Boot의 `fdt apply`로 합니다. 메인라인 커널에는 부팅한 뒤 사용자가 오버레이를 넣는 파일이 없습니다. 적용 과정은 [Device Tree Overlay 적용](/blog/embedded/modern-recipes/part7-04-device-tree-overlay)에서 따라 할 수 있습니다.

## 자주 하는 실수

### EVK 파일을 통째로 include합니다

빨리 부팅되지만 우리 보드에 없는 장치까지 켜집니다. EVK에서 쓰던 핀이 우리 보드에서 다른 일을 하면 충돌합니다. 실험용으로만 쓰고, 제품 파일은 `imx8mp.dtsi`에서 시작합니다.

### 드라이버를 붙이려고 `compatible`을 새로 짓습니다

`acme,super-uart`라고 적으면 맡을 드라이버가 없습니다. 부품의 바인딩 파일에 있는 이름을 그대로 씁니다. 바인딩이 없는 부품이라면 [Ch 12](/blog/embedded/bsp/chapter12-driver-add#맞는-드라이버가-없을-때)의 순서를 따릅니다.

### 경고가 많아서 끕니다

`imx8mp.dtsi`에서 나오는 경고를 없애려고 `dtc -q`를 쓰면 우리 파일의 `interrupts_property` 경고도 사라집니다. 끄지 말고 빈 보드 파일의 출력과 비교합니다.

## 정리

- 보드 파일은 `imx8mp.dtsi`를 물려받아 쓰는 장치를 켜고, 핀을 고르고, SoC 밖의 칩을 적습니다. 주소와 클록은 다시 쓰지 않습니다.
- 인터럽트는 SPI 안에서의 번호를 적습니다. 노드 사이의 참조는 `&이름`으로 쓰고 번호는 `dtc`에 맡깁니다.
- `dtc`는 셀 수와 버스 아래의 주소를, `dt-validate`는 이름을 봅니다. 둘 다 돌립니다.
- 켜지 않은 장치, 잘못 고른 핀, 틀린 PHY 주소는 두 검사가 놓칩니다. DTB를 `fdtget`으로 읽어 회로도와 대조합니다.
- 부팅한 뒤에는 `/sys/firmware/devicetree/base/`에서 커널이 받은 값을 봅니다.

## 다음 편

[Ch 4: Pin Mux와 Clock](/blog/embedded/bsp/chapter04-pinmux-clock)에서는 여기서 적은 핀과 클록을 SPL, U-Boot, Linux가 차례로 레지스터에 쓰는 과정을 따라갑니다. 콘솔이 조용하거나 깨질 때 어느 단계가 틀린 값을 썼는지 가립니다.

## 관련 항목

- [Ch 2: SoC 데이터시트 읽기](/blog/embedded/bsp/chapter02-datasheet) — 핀 그룹에 적은 pad와 값을 회로도와 매뉴얼에서 찾는 방법
- [Ch 6: U-Boot 보드 포팅](/blog/embedded/bsp/chapter06-u-boot-porting) — 같은 보드의 DT를 U-Boot에도 넣는 방법
- [Ch 12: BSP 드라이버 추가](/blog/embedded/bsp/chapter12-driver-add) — 노드를 적었는데 장치가 동작하지 않을 때의 진단 순서
- [Device Tree 실전](/blog/embedded/modern-recipes/part7-03-device-tree-basics) — QEMU에 노드를 더하고 드라이버가 속성을 읽는 것까지 실행
- [Bootloader Ch 6: Device Tree DTB 부트로더 처리](/blog/embedded/bootloader/chapter06-device-tree) — 부트로더가 DTB를 읽고 고치는 시점
- [Linux v6.12: Device Tree usage model](https://www.kernel.org/doc/html/v6.12/devicetree/usage-model.html) — 커널이 DT를 읽어 장치를 만드는 과정의 원문
