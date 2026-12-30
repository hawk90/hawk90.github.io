---
title: "Arm 임베디드 부트 단계 — TF-A BL1·BL2·BL31·BL33과 U-Boot SPL/TPL"
slug: "embedded/bootloader/chapter04-boot-stages"
date: 2026-05-09T09:04:00
description: "멈춘 보드의 PC 값 하나로 SPL, BL31, U-Boot 가운데 어느 프로그램이 멈췄는지 찾습니다. TF-A의 BL1·BL2·BL31·BL33과 U-Boot SPL/TPL이 어떤 역할로 어느 메모리에 놓이는지 QEMU와 i.MX 8M Mini에서 계산합니다."
series: "Bootloader Internals"
seriesOrder: 4
tags: [embedded, bootloader, u-boot, tf-a, spl]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **부트 단계는 저마다 다른 메모리에 놓이는 별개의 프로그램입니다.** 그래서 멈춘 CPU의 PC 하나면 어느 프로그램인지 대부분 알 수 있습니다. 다만 U-Boot는 실행 중에 자리를 옮기고, 앞 단계가 쓰던 메모리를 다음 단계가 다시 쓴다는 두 가지는 따로 확인합니다.

## 어떤 문제를 푸는가

i.MX 8M Mini 보드 세 대가 모두 조용히 멈췄습니다. 시리얼에는 쓸 만한 메시지가 없습니다. JTAG 디버거로 CPU를 세우고 PC(다음에 실행할 명령의 주소)를 읽었더니 서로 다릅니다.

```text
A: 0x7e2b18    B: 0x9262ac    C: 0x402637fc
```

디버거에 ELF 파일(주소와 함수 이름이 든 빌드 결과)을 하나 읽혀야 다음으로 나아갈 수 있습니다. 후보는 U-Boot SPL, TF-A의 BL31, U-Boot 본체입니다. **세 보드는 각각 어느 단계에서 멈췄고, 누구의 소스를 열어야 할까요?**

이 글은 단계가 왜 나뉘고 어디에 놓이는지 알아본 다음 이 질문에 답합니다. U-Boot v2024.04와 TF-A v2.15.0을 직접 빌드해 ELF의 주소를 읽었습니다. 세 PC 값은 그 ELF에서 고른 것이고, 보드에서 읽은 값이 아닙니다.

## 단계마다 맡은 일

부팅을 한 프로그램이 끝까지 맡지 못하는 이유는 세 가지입니다.

- **전원이 들어온 직후에는 DRAM을 쓸 수 없습니다.** SoC 안의 작은 메모리에 들어가는 프로그램이 먼저 DRAM을 켭니다.
- **칩에 새겨진 BootROM은 고칠 수 없습니다.** 고칠 수 있는 코드는 그다음 단계부터입니다.
- **필요한 권한과 수명이 다릅니다.** 다른 코어를 켜고 끄는 코드는 가장 높은 권한(EL3)으로, Linux가 뜬 뒤에도 남아 있어야 합니다.

TF-A는 단계에 BL(boot loader) 번호를 붙입니다. 두 플랫폼이 같은 역할을 누구에게 맡기는지 나란히 놓으면 다음과 같습니다.

| 역할 | TF-A의 이름 | QEMU `virt` | i.MX 8M Mini |
|---|---|---|---|
| 전원이 들어온 뒤 첫 코드 | BL1 | TF-A BL1 | SoC의 BootROM |
| 나머지 이미지를 메모리에 올림 | BL2 | TF-A BL2 | U-Boot SPL. DRAM도 켬 |
| EL3에 남아 전원 요청을 처리 | BL31 | TF-A BL31 | TF-A BL31 |
| 보안 OS(선택) | BL32 | 없음 | 없음 |
| Linux를 부팅하는 부트로더 | BL33 | U-Boot | U-Boot 본체 |

U-Boot의 SPL(Secondary Program Loader)은 같은 U-Boot 소스를 작게 빌드한 것입니다. 이와 구분해 원래의 U-Boot를 이 글에서는 U-Boot 본체라고 하고, 문서와 다른 장에서는 U-Boot Proper라고도 합니다([Ch 3](/blog/embedded/bootloader/chapter03-build-system)). SPL도 들어가지 않을 만큼 처음 메모리가 작거나 DRAM 초기화를 떼어 내야 하면 그 앞에 TPL(Tertiary Program Loader)을 둡니다. v2024.04에서 `CONFIG_TPL=y`인 defconfig는 39개이고 28개가 Rockchip 보드입니다. 이 보드들에서는 [DRAM 초기화를 TPL이 맡습니다](https://github.com/u-boot/u-boot/blob/v2024.04/doc/board/rockchip/rockchip.rst). "SPL이 DRAM을 켠다"는 설명은 TPL이 없는 보드의 이야기입니다.

![두 플랫폼의 부트 단계. QEMU는 BL1, BL2, BL31, U-Boot가 0x0, 0x0e05b000, 0x0e090000, 0x60000000에, i.MX 8M Mini는 BootROM, SPL, BL31, U-Boot가 ROM, 0x7E1000, 0x920000, 0x40200000에 놓인다](/images/blog/bootloader/diagrams/chapter04-armv8-boot-stages.svg)

## QEMU: 주소를 헤더에서 계산합니다

TF-A는 이미지의 자리를 플랫폼 헤더의 매크로로 정합니다. [`platform_def.h`](https://github.com/TrustedFirmware-A/trusted-firmware-a/blob/v2.15.0/plat/qemu/qemu/include/platform_def.h)에서 관련된 줄만 옮겼습니다.

```c title="plat/qemu/qemu/include/platform_def.h (발췌)"
#define SEC_SRAM_BASE			0x0e000000
#define SEC_SRAM_SIZE			0x00100000
...
#define BL1_RW_BASE			(BL1_RW_LIMIT - 0x12000)
#define BL1_RW_LIMIT			(BL_RAM_BASE + BL_RAM_SIZE)
...
#define BL2_BASE			(BL31_BASE - 0x35000)
...
#define BL31_BASE			(BL31_LIMIT - 0x70000)
#define BL31_LIMIT			(BL_RAM_BASE + BL_RAM_SIZE - FW_HANDOFF_SIZE)
#define BL31_PROGBITS_LIMIT		BL1_RW_BASE
...
#define NS_IMAGE_OFFSET			(NS_DRAM0_BASE + 0x20000000)
```

`BL_RAM_BASE + BL_RAM_SIZE`는 SRAM의 끝인 `0x0e100000`입니다. `FW_HANDOFF_SIZE`는 `TRANSFER_LIST`를 켜지 않으면 0입니다. 끝에서 거꾸로 빼면 부팅 로그의 주소가 그대로 나옵니다.

| 이미지 | 계산 | 결과 | 부팅 로그(debug 빌드) |
|---|---|---|---|
| BL1 데이터 | `0x0e100000 - 0x12000` | `0x0e0ee000` | `BL1: RAM 0xe0ee000 - 0xe0f6000` |
| BL31 | `0x0e100000 - 0x70000` | `0x0e090000` | `Entry point address = 0xe090000` |
| BL2 | `0x0e090000 - 0x35000` | `0x0e05b000` | `Entry point address = 0xe05b000` |
| U-Boot | `0x40000000 + 0x20000000` | `0x60000000` | `Entry point address = 0x60000000` |

BL1의 코드는 이 표에 없습니다. flash를 ROM으로 쓰는 `0x0`에서 바로 실행되고, 바뀌는 데이터만 SRAM에 있습니다.

표를 보면 이상한 점이 있습니다. BL31에 준 범위 `0x0e090000`~`0x0e100000` 안에 BL1의 데이터가 들어 있습니다. 이것은 실수가 아닙니다. BL31이 시작하면 BL1은 다시 실행되지 않으므로 자리를 물려받아도 됩니다. 단, BL31을 **올리는 동안**에는 BL1이 아직 필요합니다. BL2가 이미지를 다 올린 뒤 [SMC(Secure Monitor Call, EL3의 코드를 부르는 명령)로 BL1을 불러](https://github.com/TrustedFirmware-A/trusted-firmware-a/blob/v2.15.0/bl2/bl2_main.c#L147) BL31로 넘어가기 때문입니다.

그래서 한도가 둘입니다. 파일에 들어 있어 미리 복사하는 부분은 `BL31_PROGBITS_LIMIT`, 즉 BL1의 데이터 앞에서 끝나야 합니다. 시작한 뒤 0으로 채우는 부분(스택, 0으로 초기화하는 변수)은 그 뒤로 넘어가도 됩니다. debug 빌드의 BL31은 파일이 63,643바이트이고, 실행 중에는 `0x0e0ce000`까지 씁니다. 지금은 둘 다 BL1의 데이터에 닿지 않습니다. **이미지 크기를 볼 때 파일 크기와 실행 중에 쓰는 크기를 나눠야 하는 이유**입니다.

## i.MX 8M Mini: 주소가 세 곳에 나뉘어 있습니다

이 보드에서는 단계마다 정하는 곳이 다릅니다. 값은 `imx8mm_evk` 설정과 TF-A의 `PLAT=imx8mm` 빌드에서 읽었습니다.

| 단계 | 놓이는 곳 | 크기 | 주소를 정하는 곳 |
|---|---|---:|---|
| BootROM | 칩 안의 ROM | - | SoC |
| SPL | TCM `0x7E1000` | 152,599바이트 | `CONFIG_SPL_TEXT_BASE` |
| BL31 | OCRAM `0x920000` | 35,104바이트 | FIT의 `atf` 노드, TF-A의 `BL31_BASE` |
| U-Boot 본체 | DRAM `0x40200000` | 672,720바이트 | `CONFIG_TEXT_BASE`, TF-A의 `PLAT_NS_IMAGE_OFFSET` |

TCM(Tightly Coupled Memory)과 OCRAM(On-Chip RAM)은 DRAM을 켜기 전에도 쓸 수 있는 SoC 안의 메모리입니다. SPL은 코드를 TCM에, 0으로 초기화하는 변수와 스택은 OCRAM에 둡니다.

BL31과 U-Boot 본체는 FIT(Flattened Image Tree)라는 묶음 파일로 저장 장치에 들어 있고, SPL이 여기서 꺼냅니다. FIT에는 이미지마다 놓을 주소가 적혀 있습니다. U-Boot 빌드 폴더에서 `dumpimage -l u-boot.itb`로 볼 수 있습니다. 관련 없는 줄과 Image 2는 뺐습니다. `bl31.bin` 없이 빌드한 파일이라 `atf`의 크기가 0입니다.

```text
 Image 0 (uboot)
  Data Size:    672720 Bytes = 656.95 KiB = 0.64 MiB
  Load Address: 0x40200000
  Entry Point:  unavailable
 Image 1 (atf)
  Data Size:    0 Bytes = 0.00 KiB = 0.00 MiB
  Load Address: 0x00920000
 Image 3 (fdt-1)
  Data Size:    41168 Bytes = 40.20 KiB = 0.04 MiB
...
  Firmware:     uboot
  FDT:          fdt-1
  Loadables:    atf
```

읽을 곳은 `uboot`의 `Entry Point: unavailable`입니다. 시작 주소가 없으면 SPL은 [다음 이미지의 시작 주소](https://github.com/u-boot/u-boot/blob/v2024.04/common/spl/spl_fit.c#L822-L828)를 대신 씁니다. 그래서 U-Boot를 먼저 올리고도 `atf`, 즉 BL31로 갑니다. BL31이 할 일을 마치면 `0x40200000`으로 넘어갑니다. 이 주소는 FIT에서 읽는 것이 아니라 [BL31을 빌드할 때 박힌 값](https://github.com/TrustedFirmware-A/trusted-firmware-a/blob/v2.15.0/plat/imx/imx8m/imx8mm/imx8mm_bl31_setup.c)입니다. 한쪽만 바꾸면 BL31이 빈 곳으로 넘어갑니다. 바꾸는 방법은 [BSP Ch 7](/blog/embedded/bsp/chapter07-tfa-trustzone#주소는-그대로-둡니다)에 있습니다.

## PC로 단계를 찾습니다

이제 PC가 어느 프로그램의 코드 안에 있는지 보면 됩니다. 표와 눈으로 비교해도 되지만, 함수 이름까지 알려면 ELF가 필요합니다. 다음 스크립트는 ELF를 차례로 열어 PC가 들어 있는 섹션과 함수를 찾습니다.

```python title="whichstage.py"
#!/usr/bin/env python3
"""Tell which boot stage a program counter belongs to.
usage: python3 whichstage.py PC NAME=ELF[@LOAD_ADDR] ...
LOAD_ADDR is where the first byte of the ELF really sits; leave it out when
the program runs at its link address."""
import os
import subprocess
import sys

CROSS = os.environ.get("CROSS_COMPILE", "aarch64-linux-gnu-")


def tool(name, *args):
    return subprocess.run([CROSS + name, *args], check=True,
                          capture_output=True, text=True).stdout


def sections(elf):
    """(name, address, size, is_code) of everything that occupies memory"""
    for line in tool("readelf", "-SW", elf).splitlines():
        if not line.lstrip().startswith("[") or "]" not in line:
            continue
        f = line.split("]", 1)[1].split()
        if len(f) < 9 or "A" not in f[6]:
            continue
        yield f[0], int(f[2], 16), int(f[4], 16), "X" in f[6]


def main():
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    pc, found = int(sys.argv[1], 16), 0
    for arg in sys.argv[2:]:
        name, _, rest = arg.partition("=")
        elf, _, load = rest.partition("@")
        parts = list(sections(elf))
        if not parts:
            sys.exit(f"{name}: no sections in {elf}")
        shift = int(load, 16) - min(p[1] for p in parts) if load else 0
        for sec, start, size, code in parts:
            if not start + shift <= pc < start + shift + size:
                continue
            if code:
                where = tool("addr2line", "-f", "-s", "-e", elf, hex(pc - shift))
                print(f"{name}: code, {' '.join(where.split())}")
            else:
                print(f"{name}: {sec}, data - not a place to execute")
            found += 1
    if not found:
        print("no stage: ROM, a moved U-Boot, the kernel, or a bad jump")
    sys.exit(0 if found == 1 else 1)


main()
```

```bash
export CROSS_COMPILE=aarch64-linux-gnu-
for pc in 0x7e2b18 0x9262ac 0x402637fc; do
  python3 whichstage.py $pc SPL=spl/u-boot-spl BL31=bl31.elf U-Boot=u-boot
done
```

```text
SPL: code, hang hang.c:33
BL31: code, plat_panic_handler ??:?
U-Boot: code, hang ??:?
```

세 보드 모두 스스로 멈추는 함수 안에 있지만 프로그램이 다릅니다.

- **A는 SPL입니다.** DRAM을 켜지 못했거나 다음 이미지를 읽지 못했을 때 `hang()`으로 갑니다. 누가 불렀는지는 디버거의 `bt`로 봅니다. DRAM 쪽이면 [Ch 9](/blog/embedded/bootloader/chapter09-dram-init#멈춘-pc로-단계-찾기)로 이어집니다.
- **B는 BL31입니다.** U-Boot의 소스를 아무리 봐도 답이 없습니다. release 빌드에는 줄 번호가 없어 `??:?`로 나옵니다. `DEBUG=1`로 다시 빌드한 BL31을 넣고 로그부터 봅니다. BL31은 코드와 읽기 전용 데이터가 한 섹션이라, `code`로 나와도 데이터 자리일 수 있습니다.
- **C는 U-Boot 본체이고, 아직 자리를 옮기기 전입니다.** 옮기기 전의 초기화 목록에서 한 단계가 실패했습니다([Ch 8](/blog/embedded/bootloader/chapter08-board-init)).

ELF는 **보드에 넣은 이미지와 같은 빌드**의 것이어야 합니다. 다른 빌드여도 스크립트는 그럴듯한 함수 이름을 내놓습니다.

### 주소가 맞지 않을 때

`no stage`가 나오면 다음 순서로 봅니다.

1. **`0x0`~`0xFFFFF`이면 BootROM입니다.** [U-Boot의 메모리 표](https://github.com/u-boot/u-boot/blob/v2024.04/arch/arm/mach-imx/imx8m/soc.c#L110-L116)가 이 범위를 ROM으로 봅니다. SPL을 찾지 못해 ROM이 USB 다운로드를 기다리는 경우가 여기에 들어갑니다. [Ch 23](/blog/embedded/bootloader/chapter23-bootrom-efuse-otp)에서 이미지의 위치부터 확인합니다. **단, SPL 배너가 이미 나왔다면** ROM으로 돌아간 것이 아니라 `0`번지로 잘못 뛴 것입니다. [BL31이 빠진 이미지](#bl31이-빠진-이미지는-어디로-갈지-모릅니다)에서 남아 있던 값이 0일 때도 이렇게 보입니다.
2. **DRAM의 끝 쪽이면 자리를 옮긴 U-Boot입니다.** U-Boot는 초기화 중간에 자신을 DRAM 위쪽으로 복사하고 거기서 계속합니다. 정상으로 부팅되는 같은 보드의 `bdinfo`에서 `relocaddr`를 읽어 `U-Boot=u-boot@<relocaddr>`로 넘깁니다. DRAM 크기나 설정이 다르면 이 값도 달라집니다.
3. **그 밖의 주소이면 잘못 뛴 것입니다.** 아래의 BL31이 빠진 이미지가 한 예입니다.

U-Boot를 `0`번지 기준으로 링크하는 보드도 있습니다. `qemu_arm64`가 그렇고, TF-A와 함께 쓰면 실제로는 `0x60000000`에 놓입니다. 이때 자리를 옮기기 전이라면 `U-Boot=u-boot@0x60000000`으로 넘깁니다. 그냥 넘기면 `0x0`에 있는 BL1과 겹쳐서 두 단계가 모두 나옵니다.

### 같은 주소를 두 단계가 씁니다

주소가 표에 맞아도 때를 함께 봐야 합니다. i.MX 8M Mini의 `0x930000`은 SPL이 도는 동안 [작은 힙](https://github.com/u-boot/u-boot/blob/v2024.04/include/configs/imx8mm_evk.h#L25-L28)입니다. BL31이 시작한 뒤에는 BL31의 주소 변환 표가 들어갑니다. 그래서 이 주소의 메모리를 들여다볼 때는 PC로 단계를 먼저 정하고 내용을 해석합니다.

권한도 같이 읽으면 확실합니다. 디버거에서 `CurrentEL`이나 CPSR을 봅니다. 이 보드에서 SPL과 BL31은 EL3이고 U-Boot는 EL2입니다. PC는 `0x4020....`인데 EL3이라면 BL31을 거치지 않고 U-Boot로 간 것입니다.

### BL31이 빠진 이미지는 어디로 갈지 모릅니다

앞의 FIT처럼 `atf`의 크기가 0이면 SPL은 경고를 찍고 성공으로 처리합니다. 이때 [`load_simple_fit()`](https://github.com/u-boot/u-boot/blob/v2024.04/common/spl/spl_fit.c#L257-L262)은 시작 주소를 채우지 않고 돌아옵니다. 부른 쪽의 `image_info`는 [초기화하지 않은 지역 변수](https://github.com/u-boot/u-boot/blob/v2024.04/common/spl/spl_fit.c#L711)이고, SPL은 거기 남아 있던 값을 시작 주소로 씁니다. 소스만으로는 목적지를 정할 수 없습니다.

따라서 PC가 엉뚱한 곳이면 JTAG을 더 뒤지기 전에, 보드에 넣은 이미지를 만든 폴더에서 `dumpimage -l u-boot.itb`로 `atf`의 크기를 봅니다. 0이면 BL31이 빠진 것입니다. 시리얼에는 `Skip load 'atf': image size is 0!`이 남습니다. SPL의 로그 설정에 따라 이 경고가 빠지기도 합니다([Ch 3](/blog/embedded/bootloader/chapter03-build-system)).

## JTAG이 없으면 마지막 줄을 봅니다

각 단계는 시작할 때 자기 이름을 찍습니다. 마지막으로 이름을 남긴 단계까지는 왔다는 뜻입니다.

| 마지막으로 보인 것 | 여기까지 왔음 | 다음에 볼 곳 |
|---|---|---|
| 아무것도 없음 | 알 수 없음 | BootROM이 SPL을 찾았는지, SPL의 콘솔 |
| `U-Boot SPL 2024.04 (...)` | SPL의 콘솔 | DRAM 초기화([Ch 9](/blog/embedded/bootloader/chapter09-dram-init)) |
| `Trying to boot from ...` | DRAM 초기화 뒤 | FIT의 위치와 `atf` 크기 |
| `NOTICE:  BL31: ...` | BL31 시작 | [BSP Ch 7의 표](/blog/embedded/bsp/chapter07-tfa-trustzone#마지막-줄로-멈춘-곳을-찾습니다) |
| `U-Boot 2024.04 (...)` | U-Boot 본체 | [Ch 8](/blog/embedded/bootloader/chapter08-board-init) |

반대로는 말할 수 없습니다. **이름이 안 보인다고 그 단계가 실행되지 않은 것은 아닙니다.** 단계마다 콘솔을 따로 설정하므로, BL31이 다른 UART로 찍고 있어도 화면은 똑같이 조용합니다. SPL 배너 앞의 구간은 [Ch 22](/blog/embedded/bootloader/chapter22-debugging)의 debug UART로 봅니다.

## 단계 사이에 넘기는 것

다음 단계로 갈 때는 주소와 함께 권한이 정해집니다. TF-A의 debug 로그에는 넘어갈 때마다 SPSR 값이 나옵니다. 이 값의 아래 네 비트가 다음 단계의 EL입니다. QEMU의 값입니다.

| 다음 단계 | SPSR | EL | world |
|---|---|---|---|
| BL2 | `0x3c5` | EL1 | secure |
| BL31 | `0x3cd` | EL3 | secure |
| U-Boot | `0x3c5` | EL1 | non-secure |

BL2와 U-Boot는 SPSR이 같습니다. Arm은 EL과 별도로 메모리와 장치를 secure와 non-secure 두 쪽으로 나누는데, 어느 쪽인지는 SPSR이 아니라 EL3만 쓸 수 있는 `SCR_EL3`의 NS 비트가 정합니다. 그래서 로그의 SPSR만 보고 두 단계를 구분할 수 없습니다.

QEMU에서 U-Boot가 EL1인 것은 이 구성에 EL2가 없기 때문입니다. `virtualization=on`을 주면 EL2로 들어갑니다([Ch 1](/blog/embedded/bootloader/chapter01-boot-problem)). i.MX 8M Mini의 BL31도 [CPU에 EL2가 있으면 EL2](https://github.com/TrustedFirmware-A/trusted-firmware-a/blob/v2.15.0/plat/imx/imx8m/imx8mm/imx8mm_bl31_setup.c#L118-L133)를 고릅니다.

레지스터로 넘기는 값은 단계마다 약속이 다릅니다. `x0`에 디바이스 트리의 주소를 넣고 `x1`~`x3`을 0으로 두는 것은 [Linux로 들어갈 때의 약속](https://docs.kernel.org/6.12/arch/arm64/booting.html)이고, 그 앞의 단계에는 해당하지 않습니다. U-Boot가 이 값을 만드는 과정은 [Ch 19](/blog/embedded/bootloader/chapter19-kernel-handoff)에서 봅니다.

RISC-V에서도 모양은 같습니다. SPL이 M-mode에서 시작해 OpenSBI와 U-Boot를 올리고, OpenSBI가 U-Boot를 S-mode로 시작합니다. BL31의 자리에 OpenSBI가 있는 셈입니다. 로그는 [Ch 2](/blog/embedded/bootloader/chapter02-u-boot-position)에 있습니다.

## 정리

- 단계는 처음 쓸 수 있는 메모리, 고칠 수 없는 ROM, 권한과 수명 때문에 나뉩니다. 역할은 같아도 맡는 프로그램은 플랫폼마다 다릅니다.
- 멈춘 PC를 각 단계의 ELF와 비교하면 어느 소스를 열지 정해집니다. 같은 빌드의 ELF를 씁니다.
- 맞는 단계가 없으면 BootROM, 자리를 옮긴 U-Boot, 잘못된 점프 순서로 확인합니다.
- 같은 주소도 단계가 바뀌면 다른 내용입니다. PC로 단계를 먼저 정하고 메모리를 봅니다.
- 이미지가 자리에 맞는지 볼 때는 파일 크기와 실행 중에 쓰는 크기를 나눕니다.
- BL31이 빠진 FIT은 SPL에서 오류로 처리되지 않습니다. `dumpimage -l`로 크기를 봅니다.

## 다음 편

[Ch 5: Falcon Mode](/blog/embedded/bootloader/chapter05-falcon-mode)에서는 SPL이 U-Boot 본체를 건너뛰고 커널을 바로 부팅하는 구성을 다룹니다.

## 근거 자료

- TF-A v2.15.0: [`plat/qemu/qemu/include/platform_def.h`](https://github.com/TrustedFirmware-A/trusted-firmware-a/blob/v2.15.0/plat/qemu/qemu/include/platform_def.h), [`plat/imx/imx8m/imx8mm/include/platform_def.h`](https://github.com/TrustedFirmware-A/trusted-firmware-a/blob/v2.15.0/plat/imx/imx8m/imx8mm/include/platform_def.h#L42-L66), [`bl31/bl31.ld.S`](https://github.com/TrustedFirmware-A/trusted-firmware-a/blob/v2.15.0/bl31/bl31.ld.S#L177-L192)(두 가지 크기 한도)
- [TF-A v2.15.0 Firmware Design](https://trustedfirmware-a.readthedocs.io/en/v2.15.0/design/firmware-design.html): 단계의 역할, BL31이 BL1과 BL2의 자리를 다시 쓰는 배치
- U-Boot v2024.04: [`arch/arm/dts/imx8mm-u-boot.dtsi`](https://github.com/u-boot/u-boot/blob/v2024.04/arch/arm/dts/imx8mm-u-boot.dtsi)(FIT의 주소), [`common/spl/spl_fit.c`](https://github.com/u-boot/u-boot/blob/v2024.04/common/spl/spl_fit.c), [`doc/board/emulation/qemu-riscv.rst`](https://github.com/u-boot/u-boot/blob/v2024.04/doc/board/emulation/qemu-riscv.rst)
- 주소와 크기는 `aarch64-elf-gcc` 16.2.0으로 빌드한 파일에서, QEMU의 로그는 TF-A v2.15.0 debug 빌드의 부팅에서 읽었습니다.

## 관련 항목

- [Ch 1: ROM부터 init까지](/blog/embedded/bootloader/chapter01-boot-problem) — 이 글의 QEMU 주소가 나온 부팅 로그 전체
- [Ch 9: DDR Controller 프로그래밍](/blog/embedded/bootloader/chapter09-dram-init) — SPL에서 멈췄을 때 PC로 원인을 더 좁히는 방법
- [Ch 15: FIT Image](/blog/embedded/bootloader/chapter15-fit-image) — SPL이 꺼내는 묶음 파일의 구조
- [Ch 24: SPL·TPL 내부 해부](/blog/embedded/bootloader/chapter24-spl-deep) — SPL의 메모리 배치와 BL31로 넘어가는 코드
- [BSP Ch 7: TF-A와 TrustZone 통합](/blog/embedded/bsp/chapter07-tfa-trustzone) — 새 보드에 맞는 BL31을 만들고 확인하기
- [Embedded Security Ch 2: Secure Boot 체인](/blog/embedded/embedded-security/chapter02-secure-boot) — 같은 단계에 서명 검증을 더하면 달라지는 것
