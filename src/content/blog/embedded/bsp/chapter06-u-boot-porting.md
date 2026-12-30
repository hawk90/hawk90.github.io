---
title: "U-Boot 새 보드 포팅 — defconfig·board.c·DTS 작성 흐름"
slug: "embedded/bsp/chapter06-u-boot-porting"
date: 2026-05-18T09:06:00
description: "평가 보드의 U-Boot 파일을 복사해 빌드가 통과해도 이미지는 아직 평가 보드용입니다. 콘솔, DRAM 크기, 저장 장치 번호가 새 보드의 것인지 빌드 결과에서 검사하고 첫 부팅까지 단계별로 확인합니다."
series: "BSP Development"
seriesOrder: 6
tags: [embedded, bsp, u-boot, porting]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **빌드가 통과했다는 것은 파일이 다 있다는 뜻이지, 우리 보드에 맞다는 뜻이 아닙니다.** 평가 보드를 복사한 U-Boot는 옛 콘솔과 옛 DRAM 크기를 그대로 담은 채 경고 없이 빌드됩니다. 보드에 쓰기 전에 빌드 결과를 열어 디바이스 트리와 비교합니다.

## 어떤 문제를 푸는가

[Ch 1](/blog/embedded/bsp/chapter01-what-is-bsp)에서 `acme/cam` 보드와 NXP의 i.MX 8M Plus EVK(평가 보드)가 다른 곳을 찾았습니다. 콘솔은 UART2가 아니라 UART3이고, DRAM은 6 GB가 아니라 2 GB이고, 이더넷은 EQOS 하나입니다. [Ch 3](/blog/embedded/bsp/chapter03-device-tree-design)에서는 이 보드의 디바이스 트리 `acme-cam.dts`도 만들었습니다.

이제 U-Boot에 이 보드를 넣을 차례입니다. EVK의 파일을 복사하고 이름을 바꾸고 `acme-cam.dts`를 넣으면 빌드가 됩니다. **그 이미지를 보드에 써도 될까요? 아직 EVK의 값으로 남은 곳은 어떻게 찾을까요?**

이 글은 U-Boot v2024.04에 `acme/cam`을 실제로 넣고 빌드한 기록입니다. 빌드는 macOS에서 `aarch64-elf-gcc` 16.2.0으로 했습니다. `acme/cam`은 가상의 보드이므로 부팅한 결과는 없습니다. 부팅 중의 동작은 소스가 하는 일로 설명하고, 프롬프트에서 받은 출력은 QEMU의 것이라고 따로 적습니다.

## 어느 파일이 어느 단계의 것인가

U-Boot는 한 번 빌드하면 프로그램이 둘 나옵니다. SPL(Secondary Program Loader)은 SoC 안의 작은 메모리에서 돌며 DRAM을 켭니다. U-Boot 본체는 그 DRAM에서 돌며 커널을 읽습니다. 둘 사이에 TF-A의 BL31이 끼어듭니다. 고칠 값이 어느 프로그램에 들어가는지 알아야 증상에서 파일을 거꾸로 찾을 수 있습니다.

![SPL은 내부 메모리 0x920000에서 돌며 spl.c와 lpddr4_timing.c, bootph 표시를 쓴다. BL31은 0x970000에서 돌고 TF-A의 빌드 옵션을 쓴다. U-Boot 본체는 DRAM 0x40200000에서 돌며 acme-cam.dts, acme_cam.h, defconfig를 쓴다](/images/blog/bsp/diagrams/ch06-stage-files.svg)

SPL과 본체는 같은 소스와 같은 `.config`를 씁니다. 이름이 `CONFIG_SPL_`로 시작하는 옵션만 SPL에 따로 적용됩니다. 디바이스 트리도 하나에서 갈라집니다. 본체는 전체를 갖고, SPL은 표시가 붙은 노드만 갖습니다. 그래서 같은 콘솔 설정이라도 한쪽에만 들어갈 수 있습니다.

## 복사하고 이름을 바꿉니다

복사할 파일은 여섯 곳에 흩어져 있습니다. U-Boot 소스 폴더에서 실행합니다.

```bash
mkdir board/acme
cp -r board/freescale/imx8mp_evk board/acme/cam
mv board/acme/cam/imx8mp_evk.c board/acme/cam/acme_cam.c
cp include/configs/imx8mp_evk.h include/configs/acme_cam.h
cp configs/imx8mp_evk_defconfig configs/acme_cam_defconfig
cp ../acme-cam.dts arch/arm/dts/          # the file from Ch 3
```

그다음 이름을 이어 줍니다.

| 파일 | 고칠 것 |
|---|---|
| `board/acme/cam/Makefile` | `imx8mp_evk.o`를 `acme_cam.o`로 |
| `board/acme/cam/Kconfig` | `TARGET_ACME_CAM`, `SYS_BOARD "cam"`, `SYS_VENDOR "acme"`, `SYS_CONFIG_NAME "acme_cam"`, `IMX_CONFIG`의 경로 |
| `board/acme/cam/MAINTAINERS` | 담당자와 새 경로 |
| `arch/arm/mach-imx/imx8m/Kconfig` | `config TARGET_ACME_CAM`을 EVK와 같은 `select`로 추가, `source "board/acme/cam/Kconfig"` 추가 |
| `arch/arm/dts/Makefile` | `imx8mp-evk.dtb`가 있는 목록에 `acme-cam.dtb` 추가 |
| `configs/acme_cam_defconfig` | `CONFIG_TARGET_ACME_CAM=y`, `CONFIG_DEFAULT_DEVICE_TREE="acme-cam"` |

`SYS_VENDOR`와 `SYS_BOARD`는 컴파일할 폴더 `board/acme/cam`이 되고, `SYS_CONFIG_NAME`은 `include/configs/acme_cam.h`를 고릅니다. 하나라도 옛 이름이면 새 폴더를 고쳐도 빌드에 반영되지 않습니다. upstream에 낼 defconfig는 손으로 고친 파일이 아니라 `make savedefconfig`의 결과를 씁니다. 그때 생기는 차이는 [Bootloader Ch 21](/blog/embedded/bootloader/chapter21-board-porting)에서 다룹니다.

## 빌드는 두 번 멈춥니다

아직 NXP의 DDR 펌웨어와 BL31이 없으므로, 없는 파일을 눈감아 주는 `BINMAN_ALLOW_MISSING=1`을 넣고 빌드합니다. 컴파일러 이름은 Linux를 기준으로 적었습니다. macOS에서는 호스트 도구의 옵션을 몇 개 꺼야 하며, 그 스크립트가 [Bootloader Ch 9](/blog/embedded/bootloader/chapter09-dram-init)의 `build.sh`입니다.

```bash
export CROSS_COMPILE=aarch64-linux-gnu-
make O=build acme_cam_defconfig
make O=build BINMAN_ALLOW_MISSING=1 -j4
```

첫 빌드는 컴파일을 모두 마치고 마지막 포장에서 멈췄습니다.

```text
  BINMAN  .binman_stamp
binman: Device tree 'u-boot.dtb' does not have a 'binman' node
```

binman은 SPL과 본체를 `flash.bin` 하나로 묶는 도구이고, 묶는 방법을 디바이스 트리에서 읽습니다. 그 내용은 `acme-cam.dts`가 아니라 `-u-boot.dtsi`라는 짝 파일에 있습니다. U-Boot는 [DTS와 이름이 같은 `<이름>-u-boot.dtsi`를 찾아 자동으로 덧붙입니다](https://github.com/u-boot/u-boot/blob/v2024.04/scripts/Makefile.lib#L161-L166). 이름이 `acme-cam`으로 바뀌면서 짝을 잃은 것입니다.

EVK의 짝 파일을 `acme-cam-u-boot.dtsi`로 복사하면 이번에는 디바이스 트리 컴파일러가 멈춥니다. 앞의 경로는 줄였습니다.

```text
Error: acme-cam-u-boot.dtsi:32.1-17 Label or path reg_usdhc2_vmmc not found
Error: acme-cam-u-boot.dtsi:36.1-17 Label or path reg_usdhc2_vmmc not found
Error: acme-cam-u-boot.dtsi:40.1-15 Label or path pinctrl_uart2 not found
Error: acme-cam-u-boot.dtsi:44.1-21 Label or path pinctrl_usdhc2_gpio not found
Error: acme-cam-u-boot.dtsi:48.1-16 Label or path pinctrl_usdhc2 not found
Error: acme-cam-u-boot.dtsi:56.1-14 Label or path pinctrl_wdog not found
FATAL ERROR: Syntax error parsing input tree
```

EVK에만 있는 노드를 가리키기 때문입니다. 이 오류는 반갑습니다. EVK의 DTS까지 복사했다면 이 이름들이 모두 있어 조용히 넘어갔을 것입니다. **오류를 없애려고 EVK의 노드를 옮겨 오지 말고, 우리 보드에서 SPL이 쓸 것만 적습니다.** SPL이 쓰는 장치는 콘솔과, DRAM 전압을 정하는 전원 칩(PMIC)입니다.

```dts title="arch/arm/dts/acme-cam-u-boot.dtsi"
// SPDX-License-Identifier: GPL-2.0+

#include "imx8mp-u-boot.dtsi"

&uart3 {
	bootph-pre-ram;
};

&pinctrl_uart3 {
	bootph-pre-ram;
};

&i2c1 {
	bootph-all;
};

&pinctrl_i2c1 {
	bootph-all;
};

&{/soc@0/bus@30800000/i2c@30a20000/pmic@25} {
	bootph-all;
};

&{/soc@0/bus@30800000/i2c@30a20000/pmic@25/regulators} {
	bootph-all;
};

&pinctrl_pmic {
	bootph-all;
};

/* the PMIC interrupt pin */
&gpio1 {
	bootph-pre-ram;
};
```

첫 줄의 `imx8mp-u-boot.dtsi`가 `flash.bin`을 묶는 방법을 담은 SoC 공통 파일입니다. `bootph-pre-ram`은 SPL에 남기라는 표시이고, `bootph-all`은 모든 단계에 남기라는 표시입니다. 저장 장치에 표시를 하지 않은 이유는 [뒤의 부팅 순서](#첫-부팅은-순서대로-확인합니다)에 나옵니다. watchdog을 쓰는 보드라면 DTS에 노드를 넣은 뒤 여기에도 추가합니다.

## 빌드가 통과한 이미지는 아직 EVK입니다

이제 `flash.bin`이 나오고 종료 코드도 0입니다. 하지만 지금까지 고친 것은 이름과 디바이스 트리뿐입니다. C 코드와 헤더, defconfig에 숫자로 적힌 EVK의 값은 그대로입니다. 컴파일러는 이것이 틀렸는지 알 방법이 없습니다.

기준으로 삼을 것은 있습니다. 디바이스 트리에는 우리 보드의 값이 들어 있습니다. 아래 스크립트는 빌드 결과에서 `stdout-path`가 가리키는 UART와 `memory` 노드를 읽고, 나머지 값이 여기에 맞는지 비교합니다.

```python title="portcheck.py"
# usage (in the U-Boot source folder): python3 portcheck.py BUILD_DIR
import re, subprocess, sys
from pathlib import Path

out = Path(sys.argv[1])
FULL, SPL = out / "u-boot.dtb", out / "spl/u-boot-spl.dtb"
IOMUXC = "/soc@0/bus@30000000/pinctrl@30330000"
bad = 0


def fdt(dtb, node, prop=None, kind=()):
    """One property, or the child names; None when it is missing."""
    args = [*kind, dtb, node, prop] if prop else ["-l", dtb, node]
    r = subprocess.run(["fdtget", *args], capture_output=True, text=True)
    return r.stdout.strip() if r.returncode == 0 else None


def check(what, ok, found):
    global bad
    bad += not ok
    print(f"{'ok' if ok else 'BAD':4}{what}: {found}")


config = dict(re.findall(r'^CONFIG_(\w+)="?(.*?)"?$', (out / ".config").read_text(), re.M))
image = (out / "u-boot.bin").read_bytes()
env = {k.decode(): v.decode() for k, v in re.findall(rb"\0(\w+)=([ -~]*)(?=\0)", image)}
spl_c = Path("board", config["SYS_VENDOR"], config["SYS_BOARD"], "spl.c").read_text()
header = Path("include/configs", config["SYS_CONFIG_NAME"] + ".h").read_text()

# The device tree says which UART is the console: serial2 is UART3.
stdout = fdt(FULL, "/chosen", "stdout-path").split(":")[0]
uart = stdout if stdout.startswith("/") else fdt(FULL, "/aliases", stdout)
n = next(i for i in range(4) if fdt(FULL, "/aliases", f"serial{i}") == uart)
address = "0x" + uart.split("@")[-1]
print(f"console in u-boot.dtb: serial{n}, {address}")

clk = re.search(r"\binit_uart_clk\((\d+)\)", spl_c)[1]
check("SPL clock", int(clk) == n, f"init_uart_clk({clk})")
check("SPL console node", fdt(SPL, uart, "status") == "okay", uart)
groups = {fdt(SPL, f"{IOMUXC}/{g}", "phandle"): g for g in (fdt(SPL, IOMUXC) or "").split()}
pins = fdt(SPL, uart, "pinctrl-0")
check("SPL console pins", pins is not None and pins in groups, " ".join(groups.values()))
words = re.split("[ ,]", env["console"])
check("Linux console", f"ttymxc{n}" in words and address in words, env["console"])

cells = [int(c, 16) for c in fdt(FULL, "/memory@40000000", "reg", ("-t", "x")).split()]
memory = sum((cells[i + 2] << 32) + cells[i + 3] for i in range(0, len(cells), 4))
dram = sum(int(s, 16) for s in re.findall(r"#define PHYS_SDRAM(?:_2)?_SIZE\s+(\w+)", header))
check("DRAM", dram == memory, f"header {dram >> 20} MB, device tree {memory >> 20} MB")

check("DTB name", env["fdtfile"] == config["DEFAULT_DEVICE_TREE"] + ".dtb", env["fdtfile"])
disks = [("environment", config["SYS_MMC_ENV_DEV"])]
disks += [("boot target", d) for d in re.findall(r"mmc(\d)", env["boot_targets"])]
for what, d in disks:
    node = fdt(FULL, "/aliases", f"mmc{d}")
    status = node and fdt(FULL, node, "status")
    check(what, status == "okay", f"mmc{d} is {status}")
sys.exit(1 if bad else 0)
```

핀 검사는 SPL용 DTB에서 콘솔의 `pinctrl-0`이 가리키는 번호를 읽고, 그 번호를 가진 핀 그룹이 남아 있는지 봅니다. U-Boot 소스 폴더에서 빌드 폴더를 넘겨 실행합니다. `fdtget`은 `dtc` 패키지에 들어 있습니다. 방금 만든 이미지의 결과입니다.

```text
$ python3 portcheck.py build
console in u-boot.dtb: serial2, 0x30880000
BAD SPL clock: init_uart_clk(1)
ok  SPL console node: /soc@0/bus@30800000/spba-bus@30800000/serial@30880000
ok  SPL console pins: uart3grp i2c1grp pmicgrp
BAD Linux console: ttymxc1,115200 earlycon=ec_imx6q,0x30890000,115200
BAD DRAM: header 6144 MB, device tree 2048 MB
BAD DTB name: imx8mp-evk.dtb
BAD environment: mmc1 is disabled
BAD boot target: mmc1 is disabled
ok  boot target: mmc2 is okay
```

그대로 썼다면 여섯 가지가 모두 다른 때에 다른 모습으로 나타났을 것입니다.

| `BAD` 줄 | 보드에서 생길 일 | 고칠 곳 |
|---|---|---|
| SPL clock | UART3의 클록이 켜지지 않아 SPL부터 조용함 | `spl.c`의 `init_uart_clk(2)` |
| Linux console | `Starting kernel ...` 뒤가 조용함 | `acme_cam.h`의 `ttymxc2`, `0x30880000` |
| DRAM | `DRAM:` 줄에 실제보다 큰 `6 GiB`가 나옴. U-Boot가 없는 DRAM으로 옮겨 가므로 그 뒤의 동작은 믿을 수 없음 | `acme_cam.h`의 `PHYS_SDRAM_SIZE`를 `0x80000000`으로, `PHYS_SDRAM_2`와 `PHYS_SDRAM_2_SIZE`는 삭제 |
| DTB name | 커널에 넘길 DTB를 찾지 못하거나 EVK의 것을 읽음 | defconfig의 `CONFIG_DEFAULT_FDT_FILE` |
| environment | `saveenv`가 실패함 | defconfig의 `CONFIG_SYS_MMC_ENV_DEV=2` |
| boot target | 없는 장치부터 부팅을 시도함 | `acme_cam.h`의 `BOOT_TARGET_DEVICES`에서 `mmc, 1` 줄 삭제 |

SD와 eMMC의 번호는 디바이스 트리의 `aliases`가 정합니다. 이 SoC에서 `mmc1`은 USDHC2이고 `mmc2`는 USDHC3입니다. `acme-cam.dts`에는 eMMC가 달린 USDHC3만 있으므로 2번만 남깁니다. SD 카드도 쓰려면 헤더를 되돌리는 대신 DTS에 `usdhc2` 노드와 핀을 먼저 더합니다. 헤더의 `mmcroot=/dev/mmcblk1p2`도 함께 `mmcblk2p2`로 고칩니다. 스크립트는 이 줄까지 보지는 않습니다.

여섯 곳을 고치고 다시 빌드하면 모두 `ok`입니다. `mmc1`을 뺐으므로 부팅 순서를 보는 줄은 하나로 줄었습니다.

```text
console in u-boot.dtb: serial2, 0x30880000
ok  SPL clock: init_uart_clk(2)
ok  SPL console node: /soc@0/bus@30800000/spba-bus@30800000/serial@30880000
ok  SPL console pins: uart3grp i2c1grp pmicgrp
ok  Linux console: ttymxc2,115200 earlycon=ec_imx6q,0x30880000,115200
ok  DRAM: header 2048 MB, device tree 2048 MB
ok  DTB name: acme-cam.dtb
ok  environment: mmc2 is okay
ok  boot target: mmc2 is okay
```

이 검사가 실제로 잡는지도 확인했습니다. `&pinctrl_uart3`의 표시를 지우고 빌드하면 빌드는 성공하고 `SPL console pins`가 `BAD`입니다. [Ch 4](/blog/embedded/bsp/chapter04-pinmux-clock)에서 본, `Core:` 줄부터야 글자가 나오는 증상의 원인입니다. 원본 EVK의 빌드는 모든 줄이 `ok`입니다.

모두 `ok`여도 남는 것이 있습니다.

- **DDR 설정.** `lpddr4_timing.c`는 여전히 EVK의 6 GB 부품용입니다. [Ch 5](/blog/embedded/bsp/chapter05-ddr-params)의 방법으로 데이터시트와 비교합니다. 크기만 고쳐서는 DRAM이 맞게 켜지지 않습니다.
- **보드 이름.** 복사한 `acme_cam.c`의 [`board_late_init()`](https://github.com/u-boot/u-boot/blob/v2024.04/board/freescale/imx8mp_evk/imx8mp_evk.c#L13-L21)은 부팅할 때마다 환경 변수 `board_name`에 `EVK`를 넣습니다. 이 값으로 DTB를 고르는 부팅 스크립트가 있으면 EVK로 판단하므로 `CAM`으로 고칩니다.
- **PMIC.** `power_init_board()`는 EVK의 PCA9450에 전압을 씁니다. 회로도의 PMIC와 전원 연결이 같은지 확인하기 전에는 실행하지 않습니다.
- **디바이스 트리 자체.** 기준이 회로도와 다르면 모두 `ok`인 채로 틀립니다.

> ⚠️ PMIC에 잘못된 전압을 쓰면 SoC나 DRAM이 망가질 수 있습니다. EVK의 `flash.bin`이나 `spl.c`를 다른 보드에서 시험 삼아 돌리지 않습니다.

### defconfig에서 더 볼 것

`acme_cam_defconfig`에는 옵션이 140줄쯤 있습니다. 대부분은 SoC가 같으면 그대로 둡니다. 보드를 옮길 때 다시 볼 것은 다음과 같습니다.

| 옵션 | 값 | 언제 바꾸나 |
|---|---|---|
| `CONFIG_TEXT_BASE` | `0x40200000` | U-Boot 본체의 주소. DRAM이 같은 곳에서 시작하면 그대로 |
| `CONFIG_SPL_TEXT_BASE` | `0x920000` | SPL의 주소. SoC가 정하므로 그대로 |
| `CONFIG_SPL_MAX_SIZE` | `0x26000` | SPL의 상한 155,648바이트. 넘으면 링크가 실패하므로 늘리지 말고 기능을 뺌 |
| `CONFIG_SPL_IMX_ROMAPI_LOADADDR` | `0x48000000` | 본체 이미지를 잠시 두는 곳. DRAM 안인지 확인 |
| `CONFIG_ENV_OFFSET`, `CONFIG_ENV_SIZE` | `0x400000`, `0x1000` | 환경 변수의 자리. 파티션과 겹치지 않게 |

이 빌드의 SPL은 약 86 KB였습니다. 예전 글에 나오는 `CONFIG_SYS_TEXT_BASE`는 v2024.04에 없습니다. defconfig에 적어도 경고 없이 버려지므로, 옵션을 고친 뒤에는 `build/.config`에서 값을 다시 찾아봅니다.

## 아직 부팅할 수 없는 이미지입니다

빌드 끝에는 경고가 남아 있습니다.

```text
Image 'u-boot-spl-ddr' is missing external blobs and is non-functional: ddr-1d-imem-fw ddr-1d-dmem-fw ddr-2d-imem-fw ddr-2d-dmem-fw
...
Image 'itb' is missing external blobs and is non-functional: atf-blob
...
Some images are invalid
```

`BINMAN_ALLOW_MISSING=1`은 없는 파일의 자리를 비운 채 `flash.bin`을 만듭니다. 구조를 확인할 때만 쓰고, 보드에 쓸 이미지는 이 변수 없이 빌드합니다. 그러면 빠진 파일이 있을 때 `.binman_stamp] Error 103`으로 실패합니다. 실패해도 `flash.bin`은 남으므로 파일이 있는지가 아니라 빌드가 성공했는지를 봅니다. 필요한 것은 두 종류입니다.

- DDR training 펌웨어 네 파일. 받는 곳과 이름은 [Ch 5](/blog/embedded/bsp/chapter05-ddr-params#계산으로-정할-수-없는-값)에 있습니다.
- `bl31.bin`. [Ch 7](/blog/embedded/bsp/chapter07-tfa-trustzone)에서 UART3용으로 빌드합니다. EVK용을 넣으면 안 됩니다.

> **메모** v2024.04의 빌드 도구는 새 Python 패키지와 맞지 않는 곳이 있습니다. `pylibfdt`가 `SWIG_Python_AppendOutput` 오류로 멈추면 SWIG를 4.3보다 낮은 판으로, binman이 `No module named 'pkg_resources'`로 멈추면 `setuptools`를 81보다 낮은 판으로 가상 환경에 설치합니다.

## SD 카드에 씁니다

i.MX 8M Plus의 BootROM은 SD 카드의 [32 KB 위치](https://github.com/u-boot/u-boot/blob/v2024.04/doc/board/nxp/imx8mp_evk.rst)에서 이미지를 읽습니다. `/dev/sdX`는 자기 카드의 이름으로 바꿉니다.

> ⚠️ `of=`에 PC의 디스크를 적으면 그 디스크의 앞부분이 덮어써지고 되돌릴 수 없습니다. 카드를 꽂기 전과 후에 `lsblk`를 실행해 새로 나타난 장치인지, 크기가 카드와 맞는지 확인합니다. `/dev/sdX1` 같은 파티션이 아니라 장치 전체를 적고, 마운트된 파티션은 먼저 해제합니다.

```bash
lsblk -o NAME,SIZE,MODEL,TRAN,MOUNTPOINTS
sudo dd if=build/flash.bin of=/dev/sdX bs=1K seek=32 conv=notrunc,fsync
```

첫 부팅은 eMMC가 아니라 SD 카드로 합니다. 이미지가 틀려도 카드를 빼서 다시 쓰면 됩니다. eMMC에 든 부트로더를 덮어쓰면 USB 다운로드 말고는 되살릴 길이 없을 수 있습니다. 보드의 부트 스위치도 SD로 바꿉니다([Ch 2](/blog/embedded/bsp/chapter02-datasheet)). SPL은 ROM에게 받은 장치에서 본체까지 읽으므로, DTS에 SD 카드가 없어도 U-Boot 프롬프트까지는 갈 수 있습니다.

## 첫 부팅은 순서대로 확인합니다

SPL의 [`board_init_f()`](https://github.com/u-boot/u-boot/blob/v2024.04/board/freescale/imx8mp_evk/spl.c#L123-L146)가 하는 일의 순서가 곧 확인할 순서입니다. 오류 처리를 뺀 뼈대입니다.

```c
void board_init_f(ulong dummy)
{
	arch_cpu_init();
	init_uart_clk(2);		/* UART3 clock */
	spl_early_init();		/* reads the SPL device tree */
	preloader_console_init();	/* pins, then the first banner */
	enable_tzc380();
	power_init_board();		/* PMIC voltages */
	spl_dram_init();		/* DDR training */
}
```

1. **아무것도 없습니다.** BootROM이 SPL을 찾지 못했거나, SPL이 도는데 콘솔이 틀렸거나, SPL이 멈춘 것입니다. 화면만으로는 셋을 가릴 수 없습니다. 부트 스위치와 32 KB 위치를 다시 보고, `portcheck.py`에서 `SPL`로 시작하는 세 줄을 확인합니다. JTAG이 있으면 `0x920000`에 중단점을 걸어 SPL이 시작하는지 봅니다. 없으면 디바이스 트리를 쓰지 않는 디버그 UART를 켭니다([Ch 2](/blog/embedded/bsp/chapter02-datasheet)).
2. **`U-Boot SPL 2024.04` 뒤에서 멈춥니다.** PMIC나 DDR입니다. `Training FAILED`가 보이면 DDR 설정과 펌웨어의 판을 봅니다. 이 줄이 없어도 DDR일 수 있습니다. 응답을 끝없이 기다리는 곳이 있기 때문이고, 멈춘 자리를 찾는 방법은 [Bootloader Ch 9](/blog/embedded/bootloader/chapter09-dram-init)에 있습니다.
3. **`Trying to boot from BOOTROM` 뒤에서 멈춥니다.** DRAM 초기화 단계는 지났고, 본체를 읽거나 BL31로 넘어가는 중입니다. `BOOTROM`은 SPL이 직접 SD를 읽지 않고 [ROM의 함수](https://github.com/u-boot/u-boot/blob/v2024.04/arch/arm/mach-imx/spl_imx_romapi.c)에 맡긴다는 뜻입니다. 그래서 앞의 `-u-boot.dtsi`에 저장 장치가 필요 없었습니다. `failed to boot from all boot devices`가 나오면 `flash.bin`에 본체가 온전히 들었는지 봅니다. 빠진 파일이 있던 이미지가 아닌지 확인합니다.
4. **`U-Boot 2024.04`와 `DRAM:`이 나옵니다.** `DRAM:  2 GiB`인지 봅니다. 크기가 다르면 부팅이 이어지더라도 여기서 멈추고 헤더부터 고칩니다.

그 뒤의 줄이 무엇을 증명하는지는 [Ch 10](/blog/embedded/bsp/chapter10-first-boot)에서 끝까지 따라갑니다.

## 프롬프트에서 확인할 것

### `dm tree`의 빈칸은 실패가 아닙니다

`dm tree`는 디바이스 트리의 노드에 어떤 드라이버가 붙었는지 보여 줍니다. QEMU `virt` 머신의 `qemu_arm64_defconfig`에서 받은 출력의 일부입니다.

```text
=> dm tree
 Class     Index  Probed  Driver                Name
-----------------------------------------------------------
 root          0  [ + ]   root_driver           root_driver
 ...
 rtc           0  [   ]   rtc-pl031             |-- pl031@9010000
 serial        0  [ + ]   serial_pl01x          |-- pl011@9000000
```

`rtc-pl031`의 `[   ]`는 아직 아무도 쓰지 않아 켜지 않았다는 뜻입니다. U-Boot는 [장치를 처음 쓸 때 켭니다](https://github.com/u-boot/u-boot/blob/v2024.04/doc/develop/driver-model/design.rst). eMMC가 빈칸이면 `mmc dev 2`로 한 번 쓴 다음 다시 봅니다. 노드의 줄 자체가 없으면 드라이버가 빌드되지 않았거나 `compatible`이 다릅니다.

### `saveenv` 전에 쓸 자리를 확인합니다

부팅 방법은 환경 변수로 정합니다. `setenv`는 메모리의 값만 바꾸고, `saveenv`가 저장 장치에 씁니다. 저장한 적이 없는 보드의 `bad CRC, using default environment`는 정상입니다. 컴파일할 때 넣은 기본값을 쓴다는 뜻이며, 그 기본값이 앞에서 고친 `acme_cam.h`의 `CFG_EXTRA_ENV_SETTINGS`입니다. 새로 만드는 보드라면 `board/acme/cam/cam.env` 파일에 적는 방법도 있습니다. 둘 다 있으면 [파일의 내용 뒤에 헤더의 내용이 붙으므로](https://github.com/u-boot/u-boot/blob/v2024.04/include/env_default.h#L115-L121) 같은 변수를 양쪽에 두지 않습니다.

`acme/cam`의 `saveenv`는 SD로 부팅했더라도 eMMC(`mmc 2`)의 4 MB 위치에 4 KB를 씁니다.

> ⚠️ 이 자리에 파티션이 있으면 그 안의 데이터가 깨집니다. 처음 저장하기 전에 아래 명령으로 장치의 종류와 용량이 eMMC와 맞는지, 어떤 파티션도 4 MB(`0x400000`, 섹터 `0x2000`)를 포함하지 않는지 확인합니다.

```text
u-boot=> mmc dev 2
u-boot=> mmc info
u-boot=> mmc part
```

저장한 값을 언제 버려야 하는지는 [Bootloader Ch 13](/blog/embedded/bootloader/chapter13-env-bootcmd)에 있습니다.

### 커널은 TFTP로 받습니다

커널을 고칠 때마다 카드를 다시 쓰면 느립니다. TFTP(Trivial File Transfer Protocol)는 PC에 둔 파일을 네트워크로 받는 간단한 방법입니다. 받은 뒤에는 파일이 온전한지, DTB가 우리 보드의 것인지 확인합니다. QEMU에서 4 MB짜리 임의 파일과 다른 보드의 DTB로 흐름만 확인한 결과입니다.

```text
=> setenv autoload no
=> dhcp
DHCP client bound to address 10.0.2.15 (1 ms)
=> tftp 0x40400000 Image
...
Bytes transferred = 4194304 (400000 hex)
=> crc32 0x40400000 ${filesize}
crc32 for 40400000 ... 407fffff ==> a0965445
=> tftp 0x43000000 imx8mp-venice-gw74xx.dtb
Bytes transferred = 74511 (1230f hex)
=> fdt addr 0x43000000
Working FDT set to 43000000
=> fdt print / model
model = "Gateworks Venice GW74xx i.MX8MP board"
```

PC에서 같은 파일의 CRC를 계산한 값도 `0xa0965445`였습니다. EVK의 defconfig는 `crc32` 명령을 꺼 두므로(`# CONFIG_CMD_CRC32 is not set`) 쓰려면 이 줄을 지웁니다. `acme/cam`에서는 `serverip`를 PC의 주소로 정하고, `model`에 `ACME`가 나오는지 봅니다. 맞으면 `booti 0x40400000 - 0x43000000`으로 부팅합니다. 커널 인자와 그 뒤의 로그는 [Ch 10](/blog/embedded/bsp/chapter10-first-boot)에서 다룹니다. `dhcp`가 파일까지 받으려 하는 이유와 서버 설정은 [Bootloader Ch 11](/blog/embedded/bootloader/chapter11-network-boot)에서 다룹니다.

## 자주 하는 실수

### 콘솔 UART가 단계마다 다름

콘솔을 정하는 값은 다섯입니다. 모두 같은 UART를 가리켜야 합니다.

| 단계 | 값 | EVK(UART2) | `acme/cam`(UART3) |
|---|---|---|---|
| SPL의 클록 | `init_uart_clk()` | `1` | `2` |
| SPL과 본체의 핀 | `-u-boot.dtsi`의 표시, DTS | `&uart2` | `&uart3` |
| BL31 | `IMX_BOOT_UART_BASE` | `0x30890000` | `0x30880000` |
| Linux | `console=` | `ttymxc1` | `ttymxc2` |
| 디버그 UART를 켤 때 | `CONFIG_DEBUG_UART_BASE` | `0x30890000` | `0x30880000` |

`portcheck.py`는 BL31과 디버그 UART를 보지 않습니다. BL31은 [Ch 7](/blog/embedded/bsp/chapter07-tfa-trustzone)의 방법으로 확인합니다.

### 이더넷 PHY의 주소가 다름

PHY는 핀에 단 저항으로 자기 주소를 정합니다. DTS의 `ethernet-phy@N`과 `reg`가 그 주소와 다르면 링크가 잡히지 않습니다. `mii info`는 응답하는 주소를 모두 보여 주므로, 회로도에서 읽은 값과 비교합니다.

### 소스를 고치고 옛 이미지를 씁니다

`O=build`를 주지 않고 빌드한 적이 있으면 소스 폴더에도 `flash.bin`이 남습니다. 어느 것을 썼는지는 배너의 날짜로 알 수 있습니다. 첫 부팅 로그에서 `U-Boot SPL 2024.04 (...)`의 시각이 방금 빌드한 시각인지 확인합니다.

## 정리

- 빌드가 통과해도 콘솔 클록, DRAM 크기, DTB 이름, 저장 장치 번호는 EVK의 값일 수 있습니다. `portcheck.py`로 디바이스 트리와 비교합니다.
- `-u-boot.dtsi`는 EVK의 것을 복사하지 않고, SPL이 쓰는 장치만 골라 적습니다.
- 보드에 쓸 이미지는 `BINMAN_ALLOW_MISSING` 없이 빌드합니다.
- DDR 설정과 PMIC 전압은 이 검사가 보지 않습니다. 전원을 넣기 전에 회로도, 데이터시트와 비교합니다.
- 첫 부팅은 SD 카드로 하고, `dd`와 `saveenv` 전에는 쓸 장치를 눈으로 확인합니다.

## 다음 편

[Ch 7: TF-A와 TrustZone 통합](/blog/embedded/bsp/chapter07-tfa-trustzone)에서는 빠져 있던 `bl31.bin`을 만듭니다. EVK용 BL31에서 무엇을 바꾸는지 정하고, 바꾼 값이 파일에 들어갔는지 확인합니다.

## 관련 항목

- [Ch 4: Pin Mux와 Clock](/blog/embedded/bsp/chapter04-pinmux-clock) — 검사를 통과했는데도 콘솔이 이상할 때 레지스터를 비교하는 방법
- [Ch 5: DDR 매개변수](/blog/embedded/bsp/chapter05-ddr-params) — `lpddr4_timing.c`를 우리 부품에 맞추는 방법
- [Bootloader Ch 21: 새 보드 U-Boot 포팅 실전](/blog/embedded/bootloader/chapter21-board-porting) — QEMU 보드로 `savedefconfig`와 `initcall failed`를 직접 겪는 과정
- [Embedded Security Ch 2: Secure Boot 체인](/blog/embedded/embedded-security/chapter02-secure-boot) — 이 이미지에 서명을 붙일 때 달라지는 것
- [U-Boot v2024.04: 보드 추가 지침](https://github.com/u-boot/u-boot/blob/v2024.04/doc/develop/board_best_practices.rst) — upstream에 낼 보드가 지킬 것
