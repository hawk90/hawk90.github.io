---
title: "TF-A·TrustZone 통합 — 선택적 BL 단계와 secure world"
slug: "embedded/bsp/chapter07-tfa-trustzone"
date: 2026-05-18T09:07:00
description: "EVK용 BL31을 새 보드에 가져올 때 콘솔·주소·OP-TEE 옵션 가운데 무엇을 바꾸는지 정하고, 바꾼 값이 bl31.bin에 실제로 들어갔는지 확인한 뒤, 마지막 로그 줄로 멈춘 곳을 좁힙니다."
series: "BSP Development"
seriesOrder: 7
tags: [embedded, bsp, tf-a, trustzone, security]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **BL31에는 보드마다 다른 값이 빌드할 때 박힙니다.** 콘솔 UART와 secure OS 사용 여부가 대표적입니다. 옵션을 바꿨으면 `realclean` 뒤에 다시 빌드하고, `bl31.elf`를 열어 값이 바뀌었는지 봅니다. TF-A v2.15.0은 옵션만 바꿔 `make`를 다시 부르면 예전 파일을 그대로 둡니다.

## 어떤 문제를 푸는가

[Ch 6](/blog/embedded/bsp/chapter06-u-boot-porting)에서 i.MX 8M Plus EVK를 복사해 `acme/cam` 보드를 만들었습니다. 마지막에 남은 경고 가운데 하나가 `bl31.bin`이 없다는 것이었습니다. 이 파일은 TF-A(Trusted Firmware-A)를 빌드하면 나옵니다. EVK용 빌드 명령은 한 줄이고 몇 초면 끝납니다.

그런데 새 보드에는 BL31에 영향을 주는 차이가 두 가지 있다고 해 봅시다.

- 디버그 콘솔이 UART2가 아니라 UART3에 연결됐습니다. UART2는 SoC 안의 작은 코어인 Cortex-M7이 씁니다.
- 지금은 secure OS가 없지만, 나중에 키를 보관하려고 OP-TEE를 넣을 계획입니다.

**EVK용 `bl31.bin`을 그대로 넣어도 될까요? 바꿔야 한다면 무엇을 바꾸고, 잘못 바꾸면 화면에 무엇이 남을까요?** 이 글은 이 질문에 답합니다. 코드는 TF-A v2.15.0, U-Boot v2024.04, Linux v6.12의 것이고, BL31은 실제로 빌드해 안을 들여다봅니다. 보드에서 부팅한 결과는 없으므로, 부팅 중의 동작은 소스가 하는 일로 설명합니다.

## BL 단계 모델

Armv8 코어에는 권한 단계(Exception Level)가 있습니다. Linux는 EL1이나 EL2에서, 가장 높은 EL3에서는 BL31이 돕니다. 아파트로 치면 BL31은 관리사무소입니다. 다른 코어의 전원을 켜거나 시스템을 reset하는 일은 세대가 직접 하지 않고 관리사무소에 맡깁니다. 실제로는 Linux가 `smc`(Secure Monitor Call) 명령을 실행하면 코어가 EL3로 올라가 BL31의 코드를 실행하고, 끝나면 Linux로 돌아옵니다. 전원에 관한 요청의 형식이 PSCI(Power State Coordination Interface)입니다.

BL은 boot loader의 줄임말이고 뒤의 숫자는 맡은 역할입니다. TF-A의 일반적인 순서와 i.MX 8M Plus의 순서는 다음과 같이 다릅니다.

| 역할 | TF-A의 이름 | i.MX 8M Plus에서 하는 것 |
|---|---|---|
| 전원이 들어온 뒤 첫 코드 | BL1 | SoC의 BootROM |
| DRAM을 켜고 나머지를 메모리에 올림 | BL2 | U-Boot SPL |
| EL3에 남아 PSCI 요청을 처리 | BL31 | TF-A BL31 |
| secure OS | BL32 | OP-TEE. 넣을 때만 |
| Linux를 부팅하는 부트로더 | BL33 | U-Boot |

TF-A 문서의 [i.MX 8M 부팅 순서](https://github.com/TrustedFirmware-A/trusted-firmware-a/blob/v2.15.0/docs/plat/imx8m.rst)에도 BL1과 BL2가 없습니다. 이 보드를 위해 TF-A에서 빌드할 것은 BL31 하나입니다. BL1부터 BL33까지 모두 거치는 부팅 로그는 [Bootloader Ch 25](/blog/embedded/bootloader/chapter25-tfa-optee)에서 볼 수 있습니다.

그림의 화살표는 다음 프로그램으로 넘어가는 순서입니다. 화살표마다 주소가 하나씩 필요하고, 그 주소가 적힌 저장소가 서로 다르다는 점을 봐 둡니다.

![U-Boot SPL이 0x970000의 BL31로 넘어가고, BL31이 0x40200000의 U-Boot로 넘어가는 그림. OP-TEE를 넣으면 그 전에 0x56000000의 OP-TEE를 먼저 실행한다. 첫 주소는 U-Boot의 atf 노드, 나머지는 TF-A의 값이 정한다](/images/blog/bsp/diagrams/ch07-bl31-handoff.svg)

## 먼저 빌드하고 열어 봅니다

EVK 설정으로 한 번 빌드합니다. macOS에서는 도구를 몇 개 더 지정해야 하는데, 방법은 [Bootloader Ch 25](/blog/embedded/bootloader/chapter25-tfa-optee#빌드와-fip)에 있습니다.

```bash
make CROSS_COMPILE=aarch64-linux-gnu- PLAT=imx8mp bl31
```

파일은 `build/imx8mp/release/bl31.bin`에 생깁니다. `aarch64-elf-gcc` 16.2.0으로 빌드하니 39,312바이트였습니다. 이 파일만 봐서는 어떤 보드용인지 알 수 없습니다. 같은 폴더의 `bl31/bl31.elf`를 역어셈블하면 코드에 박힌 주소가 보입니다.

```text
$ aarch64-elf-objdump -d build/imx8mp/release/bl31/bl31.elf |
    grep -E 'mov.*#0x(308[6-9]0000|30a60000|40200000|56000000)'
  974f1c:	d2a61120 	mov	x0, #0x30890000            	// #814284800
  974fbc:	d2a80401 	mov	x1, #0x40200000            	// #1075838976
```

`0x30890000`은 UART2, `0x40200000`은 BL31이 끝나고 넘어갈 U-Boot의 주소입니다. 패턴에 넣은 나머지는 UART1·3·4와 OP-TEE의 주소입니다. OP-TEE의 `0x56000000`이 없으니, 이 BL31은 secure OS를 시작하지 않습니다.

### 옵션만 바꾸면 바뀌지 않습니다

이제 콘솔을 UART3(`0x30880000`)으로 바꿉니다. 같은 폴더에서 옵션 하나를 더해 다시 불렀습니다.

```text
$ make ... PLAT=imx8mp IMX_BOOT_UART_BASE=0x30880000 bl31
make: Nothing to be done for 'bl31'.
```

오류가 아니라서 지나치기 쉽습니다. `make`는 소스 파일이 바뀌었는지만 보고, 명령줄의 옵션이 바뀐 것은 모릅니다. `bl31.elf`에는 여전히 `0x30890000`이 들어 있습니다.

`SPD=opteed`를 더하면 더 헷갈립니다. OP-TEE용 파일 네 개를 새로 컴파일하고 `Built ... successfully`까지 찍습니다. 그러나 OP-TEE의 주소를 정하는 `imx8mp_bl31_setup.c`는 이미 컴파일돼 있어 건너뜁니다. 결과물에는 OP-TEE를 부르는 코드만 있고 `0x56000000`이 없습니다. 이 BL31은 OP-TEE의 시작 주소를 0으로 보고 [초기화를 포기합니다](https://github.com/TrustedFirmware-A/trusted-firmware-a/blob/v2.15.0/services/spd/opteed/opteed_main.c#L186-L193).

옵션을 바꿀 때는 빌드 폴더를 지웁니다.

```bash
make realclean
make CROSS_COMPILE=aarch64-linux-gnu- PLAT=imx8mp \
     IMX_BOOT_UART_BASE=0x30880000 bl31
```

이번에는 `mov x0, #0x30880000`이 나옵니다. 파일 크기는 39,312바이트로 EVK용과 같습니다. **크기나 빌드 성공 메시지로는 두 파일을 구분할 수 없으니, 옵션을 바꾼 뒤에는 역어셈블한 값을 봅니다.** `DEBUG=1`로 빌드한 파일은 `release`가 아니라 `debug` 폴더에 생깁니다. 두 폴더를 헷갈리면 역시 예전 파일을 복사하게 됩니다.

## 보드에 맞춰 정할 값

EVK에서 `acme/cam`으로 옮길 때 확인할 값은 다섯 가지입니다. 실제로 바꿀 것은 콘솔이고, 그 때문에 UART의 접근 권한도 함께 고칩니다. 나머지는 그대로 두어도 되는지 확인합니다.

| 정할 것 | EVK의 값 | `acme/cam`에서 | 바꾸는 곳 |
|---|---|---|---|
| 콘솔 UART | UART2 `0x30890000` | UART3 `0x30880000` | `IMX_BOOT_UART_BASE` |
| U-Boot의 주소 | `0x40200000` | 그대로 | `PRELOADED_BL33_BASE`. U-Boot `CONFIG_TEXT_BASE`와 같게 |
| BL31의 주소 | `0x970000` | 그대로 | U-Boot `atf` 노드 |
| reset 방법 | 외부 핀 `WDOG_B` | 회로도에서 확인 | `platform_def.h`의 `IMX_WDOG_B_RESET` |
| secure OS | 없음 | 지금은 없음 | `SPD=opteed`와 OP-TEE 이미지를 함께 |

### 콘솔을 옮기면 접근 권한도 봅니다

BL31은 콘솔 주소를 device tree에서 읽지 않습니다. 빌드할 때 준 주소에 그대로 글자를 씁니다. `IMX_BOOT_UART_BASE=auto`로 빌드하면 UART1부터 차례로 보며 [클록이 들어오고 켜져 있는 첫 UART](https://github.com/TrustedFirmware-A/trusted-firmware-a/blob/v2.15.0/plat/imx/imx8m/imx8m_ccm.c#L33-L58)를 고릅니다. SPL이 UART를 둘 이상 켜는 보드라면 콘솔이 아닌 쪽이 뽑힐 수 있으므로 주소를 직접 적는 편이 분명합니다.

BL31은 UART를 켜지 않습니다. 이 포트의 [콘솔 초기화 함수](https://github.com/TrustedFirmware-A/trusted-firmware-a/blob/v2.15.0/plat/imx/common/imx_uart_console.S#L43-L46)는 아무 일도 하지 않고, SPL이 켜 둔 UART를 그대로 씁니다. EVK의 SPL은 `init_uart_clk(1)`로 UART2의 클록만 켭니다. 그러므로 `acme/cam`에서는 SPL도 `init_uart_clk(2)`로 바꾸고, SPL이 쓰는 핀도 UART3에 맞춥니다. 단계마다 맞춰야 할 콘솔 설정은 [Ch 6](/blog/embedded/bsp/chapter06-u-boot-porting#콘솔-uart가-단계마다-다름)에 모여 있습니다.

그다음은 접근 권한입니다. i.MX 8M Plus에는 어느 코어가 어떤 주변장치에 접근할지 정하는 RDC(Resource Domain Controller)가 있고, BL31이 부팅 중에 이것을 설정합니다. [기본 표](https://github.com/TrustedFirmware-A/trusted-firmware-a/blob/v2.15.0/plat/imx/imx8m/imx8mp/imx8mp_bl31_setup.c#L52-L67)는 다음과 같습니다.

```c
static struct imx_rdc_cfg rdc[] = {
	/* Master domain assignment */
	RDC_MDAn(RDC_MDA_M7, DID1),

	/* peripherals domain permission */
	RDC_PDAPn(RDC_PDAP_UART1, D0R | D0W | D1R | D1W | D2R | D2W | D3R | D3W),
	RDC_PDAPn(RDC_PDAP_UART2, D0R | D0W),
	RDC_PDAPn(RDC_PDAP_UART3, D0R | D0W | D1R | D1W | D2R | D2W | D3R | D3W),
```

M7은 도메인 1(`DID1`)인데 UART2는 도메인 0만 읽고 쓸 수 있습니다. 콘솔로 고른 UART3은 `imx_rdc_init()`이 도메인 0 전용으로 바꿔 줍니다. 반대로 콘솔에서 풀려난 UART2를 다시 열어 주는 코드는 없습니다. 그래서 `acme/cam`에서 M7이 UART2를 쓰려면 `imx8mp_bl31_setup.c`의 UART2 줄을 다음과 같이 바꿔야 합니다.

```c
	RDC_PDAPn(RDC_PDAP_UART2, D0R | D0W | D1R | D1W),
```

이 줄을 놓치면 M7 펌웨어를 아무리 고쳐도 UART2가 동작하지 않습니다.

### 주소는 그대로 둡니다

U-Boot의 주소는 두 저장소에 따로 적혀 있습니다. SPL은 `CONFIG_TEXT_BASE`에 U-Boot를 올리고, BL31은 `PLAT_NS_IMAGE_OFFSET`으로 넘어갑니다. `CONFIG_TEXT_BASE`를 바꿀 일이 생기면 TF-A도 `PRELOADED_BL33_BASE=<새 주소>`로 다시 빌드합니다.

BL31의 주소는 사정이 조금 다릅니다. SPL은 U-Boot의 `imx8mp-u-boot.dtsi`에 적힌 `0x970000`에 BL31을 올리고 바로 그 주소로 점프합니다. TF-A의 `BL31_BASE`와 다르더라도 SPL이 빈 곳으로 뛰는 것은 아닙니다. 이 포트는 위치에 맞춰 스스로 주소를 고치는 방식(`ENABLE_PIE := 1`)으로 빌드되기 때문입니다. TF-A의 BL2까지 쓰려고 `NEED_BL2=yes`로 빌드하면 `BL31_BASE`는 `0x950000`이 되고 `0x970000`은 BL2의 자리가 됩니다. SPL을 쓰는 이 보드에는 필요 없는 옵션이므로, 다른 문서에서 `0x950000`을 보았다면 이 옵션을 쓴 구성인지 확인합니다.

정작 조심할 것은 다른 SoC의 값을 가져오는 일입니다. 같은 계열인 i.MX 8M Mini는 `0x920000`에 BL31을 올립니다. i.MX 8M Plus에서는 그 자리에 실행 중인 SPL이 있습니다. 이 값을 복사하면 SPL이 자기 코드를 덮어씁니다. 완성된 이미지의 값은 `dtc`에 든 `fdtget`으로 읽습니다.

```bash
fdtget -t x u-boot.itb /images/atf load /images/atf entry /images/uboot load
```

`970000`, `970000`, `40200000`이 차례로 나와야 합니다.

### reset 핀은 회로도로 확인합니다

Linux의 `reboot`은 PSCI를 거쳐 BL31의 [`imx_system_reset()`](https://github.com/TrustedFirmware-A/trusted-firmware-a/blob/v2.15.0/plat/imx/imx8m/imx8m_psci_common.c#L210-L217)에 도착합니다. i.MX 8M Plus 포트에는 `IMX_WDOG_B_RESET`이 정의돼 있어, 이 함수는 watchdog으로 `WDOG_B` 핀을 움직여 외부 reset을 요청합니다. EVK는 이 핀을 GPIO1_IO02에 내보냅니다.

보드에서 이 핀이 PMIC(전원 관리 칩)로 가지 않으면 외부 부품은 reset되지 않습니다. U-Boot 소스의 [주석](https://github.com/u-boot/u-boot/blob/v2024.04/arch/arm/mach-imx/imx8m/soc.c#L95-L101)도 외부 reset이 없으면 주변장치와 DDR, PMIC가 reset되지 않아 시스템이 비정상으로 동작할 수 있다고 적습니다. 전원을 껐다 켜면 되는데 `reboot`만 하면 부팅하지 못하는 보드라면 이 배선부터 봅니다. Linux watchdog 쪽 설정은 [Ch 14](/blog/embedded/bsp/chapter14-thermal-watchdog)에 있습니다.

### M7이나 보안 부팅(HAB)을 쓴다면 제조사 전용 SMC도 봅니다

PSCI 말고도 SoC 제조사가 정한 SMC 요청이 있고, SiP(Silicon Provider) 서비스라고 부릅니다. Linux가 M7을 켜는 `fsl,imx8mp-cm7` 드라이버도 `IMX_SIP_SRC`(`0xC2000005`)로 BL31에 부탁합니다. U-Boot v2024.04의 EVK 문서는 NXP의 `imx-atf`를 쓰라고 안내하는데, 이것을 upstream TF-A로 바꾸면 받아 주는 번호가 달라질 수 있습니다. v2.15.0의 i.MX 8M Plus용 [`imx_sip_svc.c`](https://github.com/TrustedFirmware-A/trusted-firmware-a/blob/v2.15.0/plat/imx/common/imx_sip_svc.c#L58-L92)는 DDR 주파수, 전원 도메인(GPC), M7(SRC), 보안 부팅 확인(HAB), 빌드 정보를 받습니다. 새 번호를 직접 만든다면 이 목록과 겹치지 않게 `0xC2000000`대에서 고릅니다. 번호를 나누는 규칙은 [Bootloader Ch 31](/blog/embedded/bootloader/chapter31-tfa-bl31-runtime)에서 다룹니다.

## OP-TEE를 넣는다면 양쪽을 함께 바꿉니다

TrustZone은 코어와 메모리를 secure와 non-secure로 나눕니다. OP-TEE는 secure 쪽에서 도는 작은 OS이고, Linux가 직접 읽을 수 없는 곳에서 키를 다룹니다. 넣으려면 두 가지가 필요합니다. BL31에는 OP-TEE를 시작하고 요청을 전달하는 코드(`SPD=opteed`)를, U-Boot 이미지에는 OP-TEE 바이너리를 넣습니다. 한쪽만 바꾸면 다음과 같이 됩니다.

| BL31 | OP-TEE 이미지 | 결과 |
|---|---|---|
| 기본 빌드 | 없음 | 정상. U-Boot로 넘어감 |
| `SPD=opteed` | `0x56000000`에 있음 | OP-TEE를 초기화하고 돌아와 U-Boot로 넘어감 |
| `SPD=opteed` | **없음** | 그래도 `0x56000000`으로 넘어감. 거기에 무엇이 있는지 검사하지 않음 |
| 기본 빌드 | **있음** | 아무도 OP-TEE를 시작하지 않음. U-Boot와 Linux는 그 메모리를 일반 DRAM으로 씀 |

셋째 줄이 위험합니다. BL31이 보는 것은 주소가 0인지뿐이고, 이 포트는 `SPD=opteed`면 주소를 항상 `BL32_BASE`로 채웁니다. 이때 U-Boot 배너가 나오지 않으므로 U-Boot 문제로 오해하기 쉽습니다.

U-Boot v2024.04의 `imx8mp-u-boot.dtsi`에는 OP-TEE **이미지** 항목이 없습니다. `CONFIG_OPTEE`를 켜면 `/firmware/optee` 노드가 생기지만, U-Boot에 OP-TEE가 있다고 알려 줄 뿐 바이너리를 넣지는 않습니다. 보드의 `acme-cam-u-boot.dtsi`에서 `tee` 이미지를 추가하고, `loadables`를 `"atf", "tee"`로 바꿔야 합니다. [v2025.10의 같은 파일](https://github.com/u-boot/u-boot/blob/v2025.10/arch/arm/dts/imx8mp-u-boot.dtsi#L188-L201)에는 이 항목이 있어 본보기로 삼을 수 있습니다. 다만 그 파일이 `load`와 `entry`에 쓰는 `CONFIG_IMX8M_OPTEE_LOAD_ADDR`은 v2024.04에 없으므로, 옮겨 올 때는 두 곳에 `0x56000000`을 직접 적습니다.

### OP-TEE의 주소는 기본값이 다릅니다

TF-A의 기본값은 `0x56000000`부터 32 MB입니다. OP-TEE 4.4.0의 EVK 설정(`mx8mpevk`)은 시작 주소를 정하지 않아 [공통 계산식](https://github.com/OP-TEE/optee_os/blob/4.4.0/core/arch/arm/plat-imx/conf.mk#L538-L541)이 쓰입니다. DRAM의 맨 끝에서 32 MB를 뺀 자리입니다.

$$
\mathtt{0x40000000} + \mathtt{0x180000000} - \mathtt{0x2000000} = \mathtt{0x1BE000000}
$$

`0x180000000`은 EVK의 DRAM 6 GB입니다. 계산한 주소는 4 GB를 넘습니다. TF-A를 여기에 맞추는 방법은 쓸 수 없습니다. 이 포트가 다루는 주소 공간이 [4 GB까지](https://github.com/TrustedFirmware-A/trusted-firmware-a/blob/v2.15.0/plat/imx/imx8m/imx8mp/include/platform_def.h#L76-L77)입니다. `BL32_BASE=0x1BE000000`을 주어도 빌드는 오류 없이 끝나므로, 빌드 성공을 근거로 삼으면 안 됩니다. OP-TEE를 TF-A에 맞춥니다.

`acme/cam`의 DRAM은 2 GB(`0x80000000`)입니다. 같은 식으로 계산하면 `0xBE000000`입니다. 4 GB 안이지만 TF-A의 `0x56000000`과는 여전히 다릅니다. 이 보드에서도 OP-TEE의 시작 주소를 직접 적습니다. `0x56000000`은 두 보드의 DRAM 범위에 모두 들어 있어 그대로 쓸 수 있습니다.

```bash
make PLATFORM=imx-mx8mpevk CFG_TZDRAM_START=0x56000000 \
     CFG_DDR_SIZE=0x80000000 CFG_UART_BASE=UART3_BASE
```

`CFG_DDR_SIZE`에는 EVK의 6 GB 대신 이 보드의 2 GB를 적습니다. 콘솔도 여기서 한 번 더 정합니다. EVK 설정의 기본값이 UART2라서, BL31만 UART3으로 바꾸면 OP-TEE의 로그가 보이지 않습니다. 이 글에서는 OP-TEE를 빌드하지 않았습니다. 위 변수의 이름과 기본값은 `conf.mk`에서 읽은 것입니다.

### 주소를 적었다고 보호되는 것은 아닙니다

`BL32_BASE`와 `BL32_SIZE`는 위치를 알려 줄 뿐입니다. DRAM의 일부를 non-secure 접근에서 막는 장치는 TZASC(TrustZone Address Space Controller)입니다. SPL의 `enable_tzc380()`은 이 장치를 켜면서 전체를 양쪽에 모두 열어 둡니다. 이 포트의 BL31은 영역을 따로 나누지 않습니다. 영역을 닫는 것은 [OP-TEE의 `imx_configure_tzasc()`](https://github.com/OP-TEE/optee_os/blob/4.4.0/core/arch/arm/plat-imx/tzc380.c#L50-L84)입니다. OP-TEE가 초기화를 마쳐야 비로소 그 메모리가 보호됩니다. 32 MB가 모두 닫히는 것도 아닙니다. 기본값으로는 앞의 30 MB만 secure 전용이고, 마지막 2 MB는 Linux와 데이터를 주고받는 공유 메모리라 양쪽에 열려 있습니다.

Linux가 그 자리를 쓰지 않게 하는 일은 U-Boot가 맡습니다. BL31은 `SPD=opteed`일 때 OP-TEE의 시작 주소와 크기를 U-Boot에 넘깁니다. U-Boot는 그만큼 DRAM에서 빼고, Linux를 부팅할 때 device tree에 [`optee` 노드와 예약 메모리](https://github.com/u-boot/u-boot/blob/v2024.04/arch/arm/mach-imx/imx8m/soc.c#L1322-L1396)를 추가합니다. 그래서 이 U-Boot로 부팅한다면 Linux DTS에 `/firmware/optee`를 손으로 적지 않습니다. 같은 이름의 노드가 이미 있으면 추가가 실패하고, U-Boot는 `ERROR: system-specific fdt fixup failed`를 찍고 부팅을 멈춥니다.

값이 전달됐는지는 U-Boot의 `bdinfo`로 봅니다. 첫 DRAM bank의 크기가 `0x16000000`이고 다음 bank가 `0x58000000`에서 시작하면 `0x56000000`부터 32 MB가 빠진 것입니다. DRAM이 2 GB면 두 번째 bank의 크기는 `0x68000000`으로 계산됩니다.

UART나 I2C 같은 장치를 OP-TEE에만 주고 싶다면 device tree에서도 나눠 적습니다. `status`는 non-secure 쪽, `secure-status`는 secure 쪽의 값입니다. `secure-status`를 안 적으면 `status`를 따라가므로, OP-TEE 전용 장치는 `status = "disabled"; secure-status = "okay";`로 적습니다. 이 표시는 [device tree를 읽는 소프트웨어에 알리는 정보](https://github.com/torvalds/linux/blob/v6.12/Documentation/devicetree/bindings/arm/secure.txt)이고, 하드웨어의 접근 권한은 앞에서 본 RDC 같은 장치로 따로 막습니다.

## 마지막 줄로 멈춘 곳을 찾습니다

처음 부팅할 때는 `DEBUG=1`로 빌드합니다. release 빌드의 기본 로그 수준은 20이라 BL31의 버전 두 줄 정도만 나옵니다. debug 빌드는 40이고, 어디로 넘어가는지까지 찍습니다. debug 로그에 `CPU workaround for erratum ... was missing!`이 보이면, 그 코어의 결함을 피하는 코드를 켜지 않고 빌드했다는 경고입니다. 멈춘 자리를 가리키는 줄은 아닙니다.

| 콘솔에 보이는 것 | 뜻 | 먼저 볼 곳 |
|---|---|---|
| BL31 줄은 없고 U-Boot 배너가 나옴 | BL31은 실행됐음 | BL31의 UART 주소, `realclean` 여부 |
| `Trying to boot from BOOTROM` 뒤로 아무것도 없음 | BL31이 시작하지 못했거나, 다른 UART로 찍고 멈춤 | `u-boot.itb`의 `atf` 주소, `bl31.elf`의 UART 주소 |
| `ERROR: Error initializing runtime service opteed_fast` | OP-TEE의 시작 주소가 0 | `SPD=opteed`를 준 뒤 `realclean`을 했는지 |
| `INFO: BL31: Initializing BL32`가 마지막 | OP-TEE로 넘어간 뒤 돌아오지 않음 | OP-TEE 이미지가 들어 있는지, `CFG_TZDRAM_START` |
| `INFO: Entry point address = 0x40200000` 근처가 마지막 | U-Boot로 넘어갔음 | U-Boot의 `CONFIG_TEXT_BASE`, U-Boot의 콘솔 |
| Linux에서 `optee: api uid mismatch` | DT에는 OP-TEE가 있는데 응답이 없음 | BL31을 `SPD=opteed`로 빌드했는지 |

첫 줄과 둘째 줄의 차이가 중요합니다. **BL31의 로그가 없다는 사실만으로는 BL31이 멈췄다고 말할 수 없습니다.** U-Boot proper의 배너가 나왔다면 BL31은 이미 일을 마쳤습니다.

## 정리

- `acme/cam`에는 EVK용 `bl31.bin`을 그대로 넣을 수 없습니다. 콘솔을 SPL과 함께 UART3으로 바꾸고, M7이 쓸 UART2를 RDC 표에서 열어야 합니다.
- 옵션을 바꾸면 `make realclean`부터 합니다. 그리고 `bl31.elf`에서 UART와 다음 단계의 주소를 확인합니다.
- BL31과 U-Boot의 주소는 이유가 없으면 바꾸지 않고, 다른 i.MX 8M의 값을 가져오지 않습니다.
- OP-TEE는 `SPD=opteed`와 이미지를 함께 넣고, OP-TEE 쪽 주소를 `0x56000000`으로 맞춥니다. 메모리를 실제로 막는 것은 OP-TEE입니다.

## 다음 편

[Ch 8 — Linux 커널 설정](/blog/embedded/bsp/chapter08-kernel-config)에서는 U-Boot가 다음으로 읽을 Linux 커널을 이 보드에 맞게 설정하고 빌드합니다.

## 관련 항목

- [Ch 6: U-Boot 보드 포팅](/blog/embedded/bsp/chapter06-u-boot-porting) — `bl31.bin`을 넣을 U-Boot 이미지
- [Ch 9: Multi-core SMP bring-up](/blog/embedded/bsp/chapter09-smp-bringup) — BL31이 나머지 코어를 켜는 과정
- [Bootloader Ch 25: ARM TF-A 통합](/blog/embedded/bootloader/chapter25-tfa-optee) — QEMU에서 본 BL1부터 BL33까지의 로그
- [Embedded Security Ch 4: TrustZone](/blog/embedded/embedded-security/chapter04-trustzone) — secure 쪽에 둔 키가 새는 경우
- [Embedded Security Ch 5: TEE — OP-TEE](/blog/embedded/embedded-security/chapter05-tee) — OP-TEE 위에서 도는 프로그램
- [TF-A v2.15.0 — i.MX 8M 문서](https://github.com/TrustedFirmware-A/trusted-firmware-a/blob/v2.15.0/docs/plat/imx8m.rst)
- [Arm PSCI 규격 (DEN0022)](https://developer.arm.com/documentation/den0022/latest)
