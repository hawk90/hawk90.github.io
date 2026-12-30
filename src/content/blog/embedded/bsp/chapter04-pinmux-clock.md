---
title: "Pin Mux와 Clock Tree 분석 — 보드 부팅의 첫 두 관문"
slug: "embedded/bsp/chapter04-pinmux-clock"
date: 2026-05-18T09:04:00
description: "콘솔이 조용하거나 글자가 깨질 때 핀과 클록 가운데 어디가 틀렸는지 가릅니다. 증상이 바뀌는 단계와 비트 폭으로 좁히고, DTB의 값과 보드의 레지스터를 스크립트로 비교합니다."
series: "BSP Development"
seriesOrder: 4
tags: [embedded, bsp, pinmux, clock]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **핀과 클록은 한 번만 정해지지 않습니다. SPL, U-Boot, Linux가 차례로 다시 씁니다.** 그래서 콘솔이 언제부터 이상해졌는지를 보면 누가 틀린 값을 썼는지 좁힐 수 있습니다. 조용하면 핀이나 게이트를, 글자가 깨지면 클록을 봅니다.

## 어떤 문제를 푸는가

[Ch 2](/blog/embedded/bsp/chapter02-datasheet)와 [Ch 3](/blog/embedded/bsp/chapter03-device-tree-design)에서 `acme/cam`의 콘솔 UART3에 필요한 핀과 클록을 찾아 디바이스 트리(DT)에 적었습니다. 그런데 보드를 켜니 이런 일이 생겼다고 해 봅시다.

- 전원을 켠 뒤 한동안 조용하다가, 로그가 중간부터 나옵니다.
- 또는 처음에는 글자가 잘 나오다가 중간부터 모두 깨집니다.

**DT에는 맞게 적었는데 왜 이럴까요? 핀과 클록 가운데 어느 쪽이고, 누가 바꿨을까요?** 이 글은 두 증상을 끝까지 따라가 원인을 찾고, 보드의 레지스터를 읽어 확인하는 방법까지 만듭니다. 코드는 U-Boot v2024.04와 Linux v6.12의 i.MX 8M Plus용입니다. 보드에서 실행한 결과는 없습니다. 증상은 소스가 하는 일을 따라가 정리한 것이고, 스크립트는 PC에서 돌렸습니다.

## 핀 하나에 레지스터가 세 개입니다

핀 설정을 맡은 블록이 IOMUXC입니다. DT의 `fsl,pins` 한 줄은 여섯 개의 숫자로 바뀌고, 이 숫자가 레지스터 최대 세 개에 들어갑니다. UART3의 수신 핀을 예로 봅니다.

```dts
MX8MP_IOMUXC_ECSPI1_SCLK__UART3_DCE_RX	0x140	/* 0x1E0 0x440 0x5F8 0x1 0x4, then 0x140 */
```

| 레지스터 | 주소 | 쓰는 값 | 틀리면 |
|---|---|---:|---|
| 기능 선택 (mux) | `0x303301E0` | `0x1` | 핀이 UART3에 연결되지 않음 |
| 입력 선택 (select input) | `0x303305F8` | `0x4` | 출력은 되는데 입력이 안 됨 |
| 전기 설정 (pad control) | `0x30330440` | `0x140` | 약한 신호, 떠 있는 입력 |

주소는 IOMUXC의 시작인 `0x30330000`에 앞의 세 숫자를 더한 값입니다. 숫자를 찾는 법과 입력 선택이 왜 필요한지는 [Ch 2](/blog/embedded/bsp/chapter02-datasheet)에서 다뤘습니다. 송신 핀은 고를 입력이 없어 레지스터가 두 개입니다.

`0x140`은 비트마다 뜻이 있습니다. i.MX 8M Plus의 배치는 U-Boot의 [`iomux-v3.h`](https://github.com/u-boot/u-boot/blob/v2024.04/arch/arm/include/asm/mach-imx/iomux-v3.h#L98-L114)에 이름으로 정리돼 있습니다.

| 비트 | 이름 | 뜻 | `0x140` | `0x1c2` |
|---:|---|---|---:|---:|
| 8 | PE | 풀업·풀다운을 켬 | 1 | 1 |
| 7 | HYS | 입력에 히스테리시스를 켬 | 0 | 1 |
| 6 | PUE | 1이면 풀업, 0이면 풀다운 | 1 | 1 |
| 5 | ODE | 오픈 드레인 출력 | 0 | 0 |
| 4–3 | FSEL | RM의 pad별 설명에서 확인. 두 값에서는 0 | 0 | 0 |
| 2–1 | DSE | 구동 세기. 값의 순서가 세기 순서는 아님 | 0 (X1) | 1 (X4) |

`0x140`은 풀업을 켜고 가장 약하게 구동하는 설정입니다. UART는 쉬는 동안 선이 1이어야 하므로 풀업과 맞습니다. `0x1c2`는 I2C 핀에 쓰는 값인데, DT에는 `0x400001c2`로 적습니다. 맨 앞의 `0x40000000`은 pad control의 비트가 아닙니다. 커널과 U-Boot의 핀 드라이버가 이 비트를 떼어 [기능 선택 레지스터의 비트 4](https://github.com/torvalds/linux/blob/v6.12/drivers/pinctrl/freescale/pinctrl-imx.c#L496-L499)로 옮깁니다. SION(Software Input On)이라는 이 비트는 출력하는 중에도 핀의 값을 읽게 합니다. I2C는 자기가 내보낸 선의 실제 값을 다시 읽어야 하므로 필요합니다.

IOMUXC는 NXP의 이름입니다. 다른 회사의 SoC는 레지스터의 모양도 비트도 다르므로 위의 표를 가져다 쓰지 않습니다.

## 누가 언제 쓰나

위의 레지스터는 부팅하는 동안 세 번까지 다시 쓰입니다. 아래 그림에서 가운데 열을 봅니다. 앞의 두 증상은 모두 U-Boot가 이 열의 값을 쓰는 순간에 달라집니다.

![UART3의 핀과 클록을 쓰는 순서. SPL은 SPL용 DTB의 핀 그룹과 init_uart_clk(2)를, 재배치한 U-Boot는 전체 DTB의 핀 그룹과 assigned-clock-parents를, Linux는 커널 DTB의 pinctrl-0과 assigned-clock-parents를 쓰고 쓰지 않는 게이트를 닫는다](/images/blog/bsp/diagrams/ch04-who-writes.svg)

재배치(relocation)는 U-Boot가 자신을 DRAM의 위쪽으로 옮기는 일입니다. 로그에서는 `DRAM:` 줄과 `Core:` 줄 사이입니다. 이때 장치를 처음부터 다시 찾기 때문에 핀과 클록도 다시 씁니다.

### 중간까지 조용한 것은 SPL의 DT 때문입니다

SPL은 작은 메모리에서 돌아야 하므로 DT를 통째로 갖지 않습니다. `bootph-pre-ram`이나 `bootph-all`이라는 표시가 붙은 노드만 남깁니다. 표시는 [`imx8mp-evk-u-boot.dtsi`](https://github.com/u-boot/u-boot/blob/v2024.04/arch/arm/dts/imx8mp-evk-u-boot.dtsi)에 모여 있습니다. `acme/cam`이라면 이 두 노드가 필요합니다.

```dts
&uart3 {
	bootph-pre-ram;
};

&pinctrl_uart3 {
	bootph-pre-ram;
};
```

EVK의 파일에는 `uart2`가 적혀 있으므로 복사한 뒤 고치다가 하나를 빠뜨리기 쉽습니다. 둘은 빠졌을 때의 증상이 다릅니다.

- **`&pinctrl_uart3`에 없을 때:** U-Boot는 핀 설정에 실패해도 [장치를 그대로 켭니다](https://github.com/u-boot/u-boot/blob/v2024.04/drivers/core/device.c#L544-L549). SPL은 멀쩡히 돌며 글자를 UART3에 쓰지만, 핀이 연결되지 않아 밖으로 나오지 않습니다. SPL 다음에 실행되는 보안 펌웨어 BL31([Ch 7](/blog/embedded/bsp/chapter07-tfa-trustzone))도 핀을 건드리지 않으므로 조용합니다. U-Boot가 재배치한 뒤 전체 DTB로 핀을 설정하고 나서야 `Core:` 줄부터 보입니다.
- **`&uart3`에 없을 때:** SPL이 콘솔 장치를 찾지 못해 [panic으로 끝납니다](https://github.com/u-boot/u-boot/blob/v2024.04/drivers/serial/serial-uclass.c#L151-L153). 그 메시지를 찍을 콘솔도 없으므로 끝까지 조용합니다.

SPL용 DTB에 두 노드가 남았는지는 빌드한 PC에서 `spl/u-boot-spl.dtb`를 열어 확인합니다. 남은 핀 그룹은 `fdtget -l spl/u-boot-spl.dtb /soc@0/bus@30000000/pinctrl@30330000`으로 나옵니다. `uart3grp`가 있어야 합니다. 콘솔 설정 전체를 한 번에 검사하는 스크립트는 [Ch 6](/blog/embedded/bsp/chapter06-u-boot-porting)에 있습니다.

### 중간부터 깨지는 것은 클록이 바뀌어서입니다

클록은 핀과 다른 길로 갑니다. SPL의 `board_init_f()`가 [`init_uart_clk(2)`](https://github.com/u-boot/u-boot/blob/v2024.04/arch/arm/mach-imx/imx8m/clock_imx8mm.c#L308-L343)를 불러 UART3의 입력을 24 MHz 오실레이터로 고르고 게이트(gate)를 엽니다. 오실레이터와 PLL이 UART까지 갈라지는 모습은 [Ch 2의 클록 트리 그림](/blog/embedded/bsp/chapter02-datasheet)에 있습니다. 게이트는 클록을 통과시키는 문입니다. 인자는 0부터 세므로 UART3이 2입니다.

U-Boot의 UART 드라이버는 이 선택을 다시 읽지 않습니다. 통신 속도를 계산할 때 [24 MHz라는 상수](https://github.com/u-boot/u-boot/blob/v2024.04/arch/arm/mach-imx/imx8m/clock_imx8mm.c#L498-L501)를 씁니다. 그러니 누군가 입력을 바꾸면 속도가 어긋납니다. 바꾸는 것은 뜻밖에도 DT입니다. Linux의 `imx8mp-evk.dts`에는 UART3이 이렇게 적혀 있습니다.

```dts
&uart3 {
	pinctrl-names = "default";
	pinctrl-0 = <&pinctrl_uart3>;
	assigned-clocks = <&clk IMX8MP_CLK_UART3>;
	assigned-clock-parents = <&clk IMX8MP_SYS_PLL1_80M>;
	uart-has-rtscts;
	status = "okay";
};
```

`assigned-clock-parents`는 장치를 켜기 전에 클록의 입력을 80 MHz로 바꾸라는 뜻입니다. EVK에서 UART3은 콘솔이 아니므로 괜찮습니다. 이 노드를 `acme/cam`의 U-Boot DT에 그대로 옮기면 문제가 됩니다. U-Boot는 이 속성을 [SPL이나 재배치 뒤에만](https://github.com/u-boot/u-boot/blob/v2024.04/drivers/clk/clk-uclass.c#L378-L385) 처리하고, EVK의 설정은 SPL에 클록 드라이버를 넣지 않습니다. 그래서 `DRAM:` 줄까지는 정상이고 재배치 뒤부터 깨집니다.

콘솔 노드에서 `assigned-clocks`와 `assigned-clock-parents` 두 줄을 지우면 됩니다. Linux는 실제 클록을 읽어 속도를 다시 계산하므로 같은 DT로도 콘솔이 나옵니다. "Linux에서는 되는 DT"라는 사실이 U-Boot에서도 된다는 보장은 아닙니다.

## 깨진 글자는 비트 폭으로 되짚습니다

위의 추리가 맞는지는 오실로스코프로 확인할 수 있습니다. 이 드라이버는 분주값을 `24000000 / (2 × 115200)`의 정수 부분인 104로 정하고, UART는 들어온 클록을 2로 나눈 뒤 다시 105(104 + 1)로 나눕니다. 실제로 들어온 클록마다 속도를 계산하면 다음과 같습니다.

| UART3의 입력 번호와 클록 | 실제 속도 | 비트 하나의 폭 |
|---|---:|---:|
| 0번, 24 MHz 오실레이터 | 114,286 baud | 8.75 µs |
| 1번, SYS_PLL1의 80 MHz | 380,952 baud | 2.63 µs |
| 3번, SYS_PLL2의 100 MHz | 476,190 baud | 2.10 µs |
| 2번, SYS_PLL2의 200 MHz | 952,381 baud | 1.05 µs |

정상일 때도 115,200과 0.8% 다르지만 통신에는 지장이 없습니다. 송신 핀에서 가장 짧은 펄스의 폭을 재면 비트 하나의 폭입니다. 거기서 실제 클록이 나옵니다.

$$
f_{UART} = 24\ \text{MHz} \times \frac{8.75\ \text{µs}}{\text{잰 폭}}
$$

2.6 µs가 나오면 80 MHz가 들어온 것이니 DT의 `assigned-clock-parents`를 찾습니다. 8.7 µs가 나오는데도 글자가 깨지면 클록은 맞습니다. PC의 통신 속도와 접지, 신호 전압을 봅니다. 표에 없는 폭이면 보드의 오실레이터가 24 MHz가 맞는지, 클록 레지스터에 분주가 들어가지 않았는지 확인합니다. 이 식은 U-Boot의 드라이버가 정한 분주값에만 맞습니다. Linux가 콘솔을 넘겨받은 뒤에는 쓰지 않습니다.

> ⚠️ 탐침을 대기 전에 신호의 전압과 접지 위치를 회로도에서 확인합니다. 인접한 핀을 단락시키면 SoC가 상할 수 있습니다.

## 보드의 레지스터를 DTB와 비교합니다

콘솔이 아닌 장치라면 증상만으로 알기 어렵습니다. eMMC나 I2C가 안 될 때는 U-Boot 프롬프트에서 레지스터를 읽어 DTB와 비교합니다. 아래 스크립트는 DTB의 핀 그룹 하나를 받아 읽을 주소를 만들고, 읽어 온 로그를 비교합니다.

```python title="padcheck.py"
# usage: python3 padcheck.py board.dtb group [md.log]
import re, subprocess, sys

PINCTRL = "/soc@0/bus@30000000/pinctrl@30330000"
BASE = 0x30330000

dtb, group = sys.argv[1:3]
out = subprocess.run(["fdtget", "-t", "x", dtb, f"{PINCTRL}/{group}", "fsl,pins"],
                     capture_output=True, text=True, check=True).stdout
cells = [int(c, 16) for c in out.split()]
if not cells:
    sys.exit("no pins in " + group)
want = {}
for i in range(0, len(cells), 6):
    mux_reg, conf_reg, input_reg, mode, input_val, conf = cells[i:i + 6]
    sion = 0x10 if conf & 0x40000000 else 0
    want[BASE + mux_reg] = ("mux", mode | sion)
    if input_reg:
        want[BASE + input_reg] = ("input", input_val)
    if not conf & 0x80000000:
        want[BASE + conf_reg] = ("pad", conf & ~0x40000000)

if len(sys.argv) == 3:
    for addr in want:
        print(f"md.l {addr:#x} 1")
    sys.exit()

log = open(sys.argv[3], errors="replace").read()
got = {int(a, 16): int(v, 16)
       for a, v in re.findall(r"^([0-9a-f]{8}): ([0-9a-f]{8})\b", log, re.M)}
bad = 0
for addr, (what, value) in want.items():
    read = got.get(addr)
    state = "MISSING" if read is None else "ok" if read == value else "DIFF"
    bad += state != "ok"
    shown = "-" if read is None else f"{read:#x}"
    print(f"{state:8}{what:6}{addr:#x}  dtb {value:#x}  board {shown}")
sys.exit(1 if bad else 0)
```

먼저 로그 없이 실행해 명령을 얻습니다. U-Boot 프롬프트에서 비교할 때는 U-Boot를 빌드한 폴더의 `u-boot.dtb`를 씁니다. 커널에 넘기는 DTB와 다를 수 있기 때문입니다. 여기서는 핀 그룹이 같은 [Ch 3](/blog/embedded/bsp/chapter03-device-tree-design)의 `acme-cam.dtb`로 보입니다.

```text
$ python3 padcheck.py acme-cam.dtb uart3grp
md.l 0x303301e0 1
md.l 0x303305f8 1
md.l 0x30330440 1
md.l 0x303301e4 1
md.l 0x30330444 1
```

`md.l`은 메모리를 32비트씩 읽어 보여 주는 U-Boot 명령입니다. 읽기만 하므로 값을 바꾸지 않습니다. 이 다섯 줄을 프롬프트에 붙여 넣고 화면을 `md.log`로 저장합니다. 아래는 입력 선택이 0으로 남고 마지막 명령의 결과를 빠뜨린 로그를 손으로 만들어 돌린 결과입니다. 보드에서 읽은 값이 아닙니다.

```text
$ python3 padcheck.py acme-cam.dtb uart3grp md.log
ok      mux   0x303301e0  dtb 0x1  board 0x1
DIFF    input 0x303305f8  dtb 0x4  board 0x0
ok      pad   0x30330440  dtb 0x140  board 0x140
ok      mux   0x303301e4  dtb 0x1  board 0x1
MISSING pad   0x30330444  dtb 0x140  board -
```

`DIFF`는 값이 다르다는 뜻이고, `MISSING`은 로그에 그 주소가 없다는 뜻입니다. 둘 중 하나라도 있으면 종료 코드가 1입니다. `DIFF`가 나왔을 때 DTB가 틀렸다고 바로 결론짓지 않습니다. 세 가지를 순서대로 봅니다.

1. **U-Boot가 그 장치를 켰는가.** 핀은 장치를 처음 쓸 때 설정됩니다. `dm tree`에 `[ + ]`가 없으면 아직 아무도 쓰지 않은 것입니다. I2C라면 `i2c dev 0`과 `i2c probe`를 먼저 실행하고 다시 읽습니다.
2. **다른 그룹이 같은 핀을 썼는가.** U-Boot의 i.MX 핀 드라이버는 겹치는지 검사하지 않으므로 마지막에 쓴 값이 남습니다. DTB의 `fsl,pins`에서 같은 주소를 찾습니다.
3. **같은 DTB인가.** `fdt addr ${fdtcontroladdr}` 뒤에 `fdt print / model`로 U-Boot가 쓰는 트리를 확인합니다.

모두 `ok`여도 증명되는 것은 DTB의 값이 들어갔다는 것뿐입니다. DTB의 pad가 회로도와 다르면 이 검사는 통과합니다.

클록은 레지스터 두 개를 봅니다. 클록을 맡은 블록이 CCM(Clock Control Module)이고 시작 주소는 `0x30380000`입니다. 오프셋은 커널의 `clk-imx8mp.c`에 있습니다([입력 선택](https://github.com/torvalds/linux/blob/v6.12/drivers/clk/imx/clk-imx8mp.c#L584), [게이트](https://github.com/torvalds/linux/blob/v6.12/drivers/clk/imx/clk-imx8mp.c#L668)).

| 볼 것 | 명령 | 읽는 법 | SPL이 쓴 값 |
|---|---|---|---|
| UART3의 입력 선택과 분주 | `md.l 0x3038b000 1` | 비트 28이 켜짐, 26–24가 입력 번호, 18–16과 5–0이 분주 | `10000000` |
| UART3의 게이트 | `md.l 0x303844b0 1` | 비트 1–0이 `11`이면 열림 | 끝자리 `3` |

입력 선택이 `11000000`이면 1번, 즉 80 MHz입니다. 게이트가 닫혀 있으면 그 장치의 레지스터를 읽지 않습니다. 앞의 1번처럼 장치를 한 번 쓰게 해서 드라이버가 게이트를 열게 한 다음 읽습니다. 장치의 레지스터를 읽는 데에도 클록이 필요하기 때문입니다.

프롬프트까지 가지 못하는 보드에서는 JTAG 디버거로 같은 주소를 읽습니다. 프롬프트가 있다면 `md.l`로 충분합니다.

## U-Boot에서는 됐는데 Linux에서 안 될 때

Linux는 드라이버의 probe를 부르기 직전에 [`pinctrl-names`의 `"default"`에 해당하는 핀을 적용](https://github.com/torvalds/linux/blob/v6.12/drivers/base/pinctrl.c#L21-L56)합니다. `"init"`이 있으면 그것을 먼저 씁니다. `"sleep"`은 적어 두기만 해서는 쓰이지 않고, 드라이버가 절전 경로에서 `pinctrl_pm_select_sleep_state()`를 불러야 적용됩니다.

클록에서는 한 가지가 U-Boot와 다릅니다. Linux는 부팅이 끝날 무렵 [어느 드라이버도 켜지 않은 클록을 끕니다](https://github.com/torvalds/linux/blob/v6.12/drivers/clk/clk.c#L1531-L1570). U-Boot가 열어 둔 게이트에 기대어 동작하던 장치는 이때 멈춥니다. 커널 인자에 `clk_ignore_unused`를 넣었을 때 살아나면 원인은 여기입니다. 이 인자는 확인용이고, 고칠 곳은 DT의 `clocks`나 클록을 켜지 않는 드라이버입니다.

| 확인할 것 | 볼 곳 | 정상 |
|---|---|---|
| 핀을 누가 쓰나 | `/sys/kernel/debug/pinctrl/30330000.pinctrl/pinmux-pins` | `pin 120 (MX8MP_IOMUXC_ECSPI1_SCLK)` 줄에 UART3 장치와 `uart3grp` |
| 전기 설정의 실제 값 | 같은 폴더의 `pinconf-pins` | pad control 레지스터에서 읽은 `0x140` |
| 클록의 경로와 주파수 | `/sys/kernel/debug/clk/clk_summary` | `osc_24m` 아래 `uart3`, 그 아래 `uart3_root_clk` |

핀 번호 120은 기능 선택의 오프셋 `0x1E0`을 4로 나눈 값입니다.

아래는 QEMU virt 머신(커널 6.12.116)에서 받은 `clk_summary`의 한 줄입니다. 클록의 이름은 보드마다 다르지만 열의 뜻은 같습니다.

```text
                                 enable  prepare  protect                                duty  hardware                            connection
   clock                          count    count    count        rate   accuracy phase  cycle    enable   consumer                         id
...
 clk24mhz                            3       4        0        24000000    0          0     50000      Y   9030000.pl061                   apb_pclk
...
```

`clk_summary`에서는 세 열을 봅니다. `rate`는 지금 주파수, `enable count`는 켜 달라고 한 횟수, `consumer`는 쓰는 장치입니다. `consumer`에 장치가 없으면 DT의 `clocks`를, 장치는 있는데 `enable count`가 0이면 드라이버를 봅니다. 절전 중인 장치도 0이므로 장치를 쓰는 동안에 읽습니다([Ch 13](/blog/embedded/bsp/chapter13-power-management)).

세 파일을 보려면 root 권한과 `CONFIG_DEBUG_FS`가 필요합니다.

## 증상에서 거꾸로 찾습니다

배선부터 클록까지 순서대로 지워 갑니다. 배선과 PC 쪽은 다시 빌드하지 않고 확인할 수 있으므로 맨 앞에 둡니다.

| 증상 | 먼저 볼 것 | 가르는 방법 |
|---|---|---|
| 끝까지 조용함 | 어댑터의 TX·RX 교차, 접지, 전압, PC의 포트 | 어댑터의 TX와 RX를 서로 이어 입력한 글자가 돌아오는지 |
| 끝까지 조용함, 배선은 맞음 | 부트 스위치, SD의 32 KB 위치에 쓴 `flash.bin`, `&uart3`의 `bootph-pre-ram`, `init_uart_clk()`의 인자 | 송신 핀에 펄스가 있는지. 없으면 SPL이 돌지 않았거나 핀·클록이 틀림 |
| `Core:` 줄부터 나옴 | `&pinctrl_uart3`의 `bootph-pre-ram` | `spl/u-boot-spl.dtb`에 `uart3grp`가 있는지 |
| 처음부터 깨짐 | PC의 속도(115200), 오실레이터 | 비트 폭이 8.75 µs인지 |
| 재배치 뒤부터 깨짐 | U-Boot DT의 `assigned-clock-parents` | 비트 폭이 2.63 µs인지 |
| 출력만 되고 입력이 안 됨 | 어댑터의 TX 선, 입력 선택 레지스터 | `padcheck.py`의 `input` 줄 |
| SPL은 나오는데 BL31만 안 보임 | BL31을 빌드할 때 준 UART 주소, `LOG_LEVEL` | [Ch 7](/blog/embedded/bsp/chapter07-tfa-trustzone) |
| Linux가 뜬 뒤 멈춤 | `console=`의 이름, 꺼진 클록 | [Ch 11](/blog/embedded/bsp/chapter11-bootlog-debugging), `clk_ignore_unused` |

어댑터를 스스로 되돌려 볼 때는 보드에서 선을 떼고 합니다. 둘째 줄에서 펄스가 없는 경우는 원인이 여럿이라 콘솔만으로는 더 나뉘지 않습니다. 이때 [Ch 2](/blog/embedded/bsp/chapter02-datasheet)의 디버그 UART를 켜면 SPL의 DT 없이도 글자가 나옵니다. 디버그 UART는 나오는데 배너가 없으면 DT를, 둘 다 없으면 그 앞을 봅니다.

"PLL은 콘솔과 상관없다"고 생각하기 쉬운데 절반만 맞습니다. UART3은 PLL을 거치지 않고 24 MHz를 받습니다. 하지만 SPL은 콘솔을 켜기 전에 PLL부터 설정하고, [PLL이 안정될 때까지 제한 시간 없이 기다립니다](https://github.com/u-boot/u-boot/blob/v2024.04/arch/arm/mach-imx/imx8m/clock_imx8mm.c#L298-L300). PLL이 안정되지 않으면 콘솔도 조용합니다.

## 자주 하는 실수

### `clocks`에 게이트가 아닌 클록을 적습니다

UART3의 클록은 이름이 둘입니다. `IMX8MP_CLK_UART3`은 입력 선택과 분주이고 `IMX8MP_CLK_UART3_ROOT`는 그 뒤의 게이트입니다. 장치의 `clocks`에는 `_ROOT`를 적습니다. 앞의 것을 적으면 드라이버가 클록을 켜도 게이트는 열리지 않습니다. 반대로 `assigned-clocks`는 입력을 바꾸는 속성이므로 `_ROOT`가 아닌 쪽을 적습니다. SoC 파일 `imx8mp.dtsi`가 `clocks`를 이미 적어 두었으니 보드 파일에서 다시 쓰지 않으면 이 실수는 생기지 않습니다.

### 핀 충돌은 커널이 모두 알려 준다고 믿습니다

두 장치가 같은 핀을 핀 그룹으로 요청하면 커널이 `already requested by`를 남기고 나중 것을 거절합니다. 실제 로그는 [Ch 12](/blog/embedded/bsp/chapter12-driver-add)에 있습니다. 하지만 한쪽이 핀 그룹 없이 GPIO로만 요청하면 거절하지 않습니다. i.MX의 핀 드라이버는 [둘을 함께 막는 `strict`](https://github.com/torvalds/linux/blob/v6.12/drivers/pinctrl/pinmux.c#L127-L144)를 켜지 않기 때문입니다. `pinmux-pins`의 한 줄에 장치 이름과 `30220000.gpio:80` 같은 GPIO 이름이 나란히 있으면, 같은 장치가 함께 쓰는 것인지 확인합니다.

### 공유하는 PLL의 주파수를 바꿉니다

디스플레이 보드 파일에는 `assigned-clocks`에 `IMX8MP_VIDEO_PLL1`을 넣고 `assigned-clock-rates`로 주파수를 정하는 예가 있습니다. 패널에 맞는 픽셀 클록을 만들기 위해서입니다. 이 PLL을 입력으로 쓰는 다른 화면이 있으면 그쪽의 주파수도 함께 바뀝니다. `clk_summary`에서 그 PLL 아래에 달린 클록을 먼저 보고, 주파수를 정하는 노드는 하나만 둡니다.

## 정리

- DT의 핀 한 줄은 기능 선택, 입력 선택, 전기 설정 레지스터에 들어갑니다. SPL, 재배치한 U-Boot, Linux가 차례로 다시 씁니다.
- `Core:` 줄부터 나오면 SPL용 DT의 핀 그룹을, 그 줄부터 깨지면 U-Boot DT의 `assigned-clock-parents`를 봅니다.
- 깨진 글자는 비트 폭을 재서 실제 클록으로 되짚습니다.
- 콘솔이 아닌 장치는 `padcheck.py`로 DTB와 레지스터를 비교합니다. 모두 맞아도 회로도와의 비교는 따로 합니다.
- Linux에서만 멈추면 `clk_ignore_unused`로 꺼진 클록 때문인지 확인하고, DT나 드라이버를 고칩니다.

## 다음 편

[Ch 5: DDR 매개변수](/blog/embedded/bsp/chapter05-ddr-params)에서는 데이터시트의 시간이 DDR 레지스터 값이 되는 과정과, EVK의 표를 다른 DRAM에 복사하면 틀리는 곳을 보드에 올리기 전에 찾는 방법을 다룹니다.

## 관련 항목

- [Ch 2: SoC 데이터시트 읽기](/blog/embedded/bsp/chapter02-datasheet) — 여기서 쓴 pad 이름과 다섯 숫자를 회로도에서 찾는 과정
- [Ch 6: U-Boot 보드 포팅](/blog/embedded/bsp/chapter06-u-boot-porting) — SPL용 DTB를 열어 보는 방법과 보드 파일 전체
- [Ch 12: BSP 드라이버 추가](/blog/embedded/bsp/chapter12-driver-add) — 핀과 클록이 맞는데도 드라이버가 붙지 않을 때
- [주변장치 클록](/blog/embedded/performance-engineering/part3-08-peripheral-clock) — 마이크로컨트롤러에서 클록 소스를 고르는 기준과 전류
- [Linux v6.12: Common Clock Framework](https://www.kernel.org/doc/html/v6.12/driver-api/clk.html) — `clk_prepare_enable()`과 클록 드라이버의 구조
- [Linux v6.12: pinctrl](https://www.kernel.org/doc/html/v6.12/driver-api/pin-control.html) — 핀 상태와 충돌 검사의 원문
