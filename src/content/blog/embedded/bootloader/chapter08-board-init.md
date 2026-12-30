---
title: "U-Boot 보드 초기화 시퀀스 — board_init_f와 board_init_r 분리 이유"
slug: "embedded/bootloader/chapter08-board-init"
date: 2026-05-09T09:08:00
description: "U-Boot의 board_early_init_f()에서 전역 변수에 넣은 값이 나중에 0이 됩니다. 그 쓰기가 device tree까지 깨뜨리는 것을 실제 빌드에서 확인하고, 초기화 코드를 재배치 전후 어디에 넣을지 정합니다."
series: "Bootloader Internals"
seriesOrder: 8
tags: [embedded, bootloader, u-boot, board-init]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **U-Boot는 자신을 DRAM 위쪽으로 옮기기 전과 옮긴 뒤로 초기화를 나눕니다.** 옮기기 전(`board_init_f`)에는 보통의 전역 변수를 쓸 수 없습니다. 값이 사라지는 데서 끝나지 않고, 그 자리에 있던 device tree를 망가뜨리기도 합니다. 꼭 일찍 해야 하는 일이 아니면 옮긴 뒤(`board_init_r`)에 둡니다.

## 어떤 문제를 푸는가

i.MX 8M Plus 보드에 복구 키를 달았습니다. 전원을 켤 때 키가 눌려 있으면 복구 모드로 부팅하려고 합니다. 사람이 금방 손을 뗄 수 있으니 되도록 일찍 읽어 전역 변수에 담아 두고, 환경 변수를 다룰 수 있는 마지막 단계에서 꺼내 쓰기로 했습니다.

```c title="board/freescale/imx8mp_evk/imx8mp_evk.c (더한 부분)"
#include <env.h>
#include <stdio.h>
#include <asm/io.h>

#define KEY_GPIO_DR	0x30200000	/* GPIO1 data register */
#define KEY_MASK	(1 << 5)	/* low while the key is pressed */

static u32 key_bss;			/* starts as 0: goes to .bss */
static u32 key_data __section(".data");	/* forced into .data */

int board_early_init_f(void)
{
	key_bss = !(readl(KEY_GPIO_DR) & KEY_MASK);
	key_data = key_bss;
	return 0;
}

int board_late_init(void)
{
	printf("recovery key: bss %u, data %u\n", key_bss, key_data);
	/* the original lines follow */
```

이 코드는 경고 없이 컴파일됩니다. 그런데 `key_bss`는 키를 눌러도 늘 0입니다. 게다가 이 코드를 넣은 뒤로 관계없는 장치들이 device tree에서 사라집니다. `key_data`에는 값이 남습니다. **두 변수는 무엇이 다르고, 이 코드는 어디에 두어야 했을까요?**

키의 주소와 비트는 예입니다. 기준 소스는 U-Boot v2024.04이고, 이 글에서 U-Boot라고 하면 SPL이 아니라 그다음에 뜨는 본체(U-Boot Proper)를 말합니다.

## 왜 초기화가 둘로 나뉘나

U-Boot가 막 시작했을 때는 자기가 어떤 메모리에서 도는지 믿을 수 없습니다. SPL이 DRAM에 올려 주었을 수도 있고, 쓰기가 안 되는 flash에서 바로 실행되는 중일 수도 있습니다. DRAM의 크기도 모릅니다. 그래서 먼저 DRAM의 크기를 알아낸 뒤 자신을 DRAM의 맨 위쪽으로 복사하고, 거기서 다시 시작합니다. 이 이사를 **재배치(relocation)**라고 합니다. 위쪽으로 가면 아래쪽 넓은 공간을 커널과 이미지에 내줄 수 있습니다.

| | 재배치 전 `board_init_f()` | 재배치 뒤 `board_init_r()` |
|---|---|---|
| 하는 일 | DRAM 크기 확인, 새 자리 계산 | 나머지 전부 |
| 스택 | 작은 임시 공간 | DRAM |
| 전역 변수 | 쓸 수 없음 | 쓸 수 있음 |
| `malloc()` | 수 KB짜리 임시 heap. `free()`해도 돌려받지 못함 | 정식 heap |
| 값을 남기는 곳 | GD(global data) 구조체 | 어디든 |

이름의 `f`와 `r`은 flash와 RAM에서 왔다고 외우면 쉽습니다. 두 함수의 본체는 함수 목록입니다. [`init_sequence_f`](https://github.com/u-boot/u-boot/blob/v2024.04/common/board_f.c#L862-L998)와 [`init_sequence_r`](https://github.com/u-boot/u-boot/blob/v2024.04/common/board_r.c#L567-L743)을 위에서부터 하나씩 부르고, 하나라도 0이 아닌 값을 돌려주면 `initcall failed`를 찍고 멈춥니다. 멈춘 함수를 찾는 방법은 [Ch 21](/blog/embedded/bootloader/chapter21-board-porting#첫-부팅이-멈출-때--initcall-failed)에 있습니다.

뒤의 목록에서 먼저 볼 것은 여섯입니다. 캐시를 켜고(`initr_caches`), 정식 heap을 열고(`initr_malloc`), 드라이버 모델을 다시 초기화한 다음(`initr_dm`) `board_init()`을 부릅니다. 재배치 전에 등록한 장치도 여기서 새로 등록됩니다. 저장 장치와 환경 변수가 준비된 뒤에 `board_late_init()`이 오고, 마지막의 `run_main_loop`가 프롬프트로 들어가 돌아오지 않습니다.

![왼쪽은 board_init_f가 DRAM 크기를 알아내고 자리를 예약한 뒤 어셈블리 코드가 재배치하고 board_init_r로 가는 순서. 오른쪽은 DRAM 꼭대기에서 아래로 MMU table과 framebuffer, U-Boot, malloc, gd, FDT, stack이 놓인 모습](/images/blog/bootloader/diagrams/chapter08-relocation-memory.svg)

전역 변수를 쓸 수 없다는 조건은 어셈블리 시작 코드의 [주석](https://github.com/u-boot/u-boot/blob/v2024.04/arch/arm/lib/crt0_64.S#L23-L30)에 적혀 있습니다. 재배치 전에는 초깃값이 있든 없든(BSS) 바뀌는 전역 변수를 쓸 수 없고 상수만 읽을 수 있다고 합니다. 컴파일러는 이 규칙을 모르므로 막아 주지 않습니다. 어기면 무슨 일이 생기는지 직접 봅니다.

## 그 쓰기는 어디로 갔나

앞의 코드를 넣고 빌드했습니다. 보드에 넣을 이미지까지는 필요 없고 `u-boot.bin`이면 됩니다.

```bash
export CROSS_COMPILE=aarch64-linux-gnu-
make imx8mp_evk_defconfig
scripts/config -e BOARD_EARLY_INIT_F
make olddefconfig
make -j4 u-boot.bin
${CROSS_COMPILE}nm -n u-boot | grep -E ' (key_(bss|data)|_end|__(bss|image_copy)_(start|end))$'
```

```text
0000000040200000 T __image_copy_start
000000004029c908 d key_data
00000000402a6118 R __image_copy_end
00000000402bbc10 D __bss_start
00000000402bbc10 R _end
00000000402bc2a8 b key_bss
00000000402c2170 D __bss_end
```

`_end`는 파일로 된 U-Boot의 끝입니다. BSS는 0으로 시작하는 변수들의 자리라서 파일에 담지 않고, arm64의 링커 스크립트는 `_end` 바로 뒤의 주소를 줍니다. 그런데 이 주소에는 이미 다른 것이 있습니다. SPL은 U-Boot를 `0x40200000`에 올리고 [바로 뒤에 device tree(DTB)를 붙입니다](https://github.com/u-boot/u-boot/blob/v2024.04/common/spl/spl_fit.c#L369-L373). U-Boot도 자기 DTB를 [`_end`에서 찾습니다](https://github.com/u-boot/u-boot/blob/v2024.04/lib/fdtdec.c#L1241-L1242).

![왼쪽은 링커가 정한 자리로 이미지 뒤 0x402bbc10부터 bss가 있고 그 안에 key_bss가 있다. 오른쪽은 재배치 전에 실제로 있는 것으로 같은 주소에 49,168바이트의 제어용 DTB가 있어 key_bss에 쓰면 DTB를 덮는다](/images/blog/bootloader/diagrams/chapter08-bss-over-dtb.svg)

이 그림은 앞의 그림과 반대로 아래로 갈수록 주소가 커집니다. BSS 25,952바이트가 모두 DTB의 앞부분과 겹칩니다. **이 빌드에서는 재배치 전에 BSS의 어느 변수를 건드려도 device tree를 건드리는 셈입니다.** 읽기만 해도 0이 아니라 DTB의 내용이 나옵니다.

### 쓰기 하나를 끝까지 따라가기

빌드 결과로 같은 메모리를 PC에 만들고, 쓰기 하나와 재배치를 흉내 내는 스크립트입니다. 재배치에서는 `__image_copy_start`부터 `__image_copy_end`까지만 복사하고 새 BSS를 0으로 채웁니다.

```python title="earlywrite.py"
#!/usr/bin/env python3
"""Follow one 32-bit write that U-Boot makes before relocation (arm64).
usage: python3 earlywrite.py BUILD_DIR SYMBOL VALUE
Uses u-boot, u-boot-nodtb.bin and dts/dt.dtb. Models: DTB placed at _end,
copy of [__image_copy_start, __image_copy_end), then BSS cleared."""
import os
import subprocess
import sys

out, name, value = sys.argv[1], sys.argv[2], int(sys.argv[3], 0)
nm = os.environ.get("CROSS_COMPILE", "aarch64-linux-gnu-") + "nm"
sym = {}
for line in subprocess.run([nm, f"{out}/u-boot"], check=True,
                           capture_output=True, text=True).stdout.splitlines():
    f = line.split()
    if len(f) == 3:
        sym[f[2]] = int(f[0], 16)

start, end = sym["__image_copy_start"], sym["_end"]
image = open(f"{out}/u-boot-nodtb.bin", "rb").read()
dtb = open(f"{out}/dts/dt.dtb", "rb").read()
if start + len(image) != end:
    sys.exit("u-boot-nodtb.bin does not end at _end")
ram = bytearray(image + dtb)
at = sym[name] - start
if at + 4 > len(ram):
    sys.exit(f"{name} is outside image and DTB")

ram[at:at + 4] = value.to_bytes(4, "little")            # the early write
new_dtb = bytes(ram[len(image):])
copy = bytearray(ram[:sym["__image_copy_end"] - start])  # relocate_code
in_bss = sym["__bss_start"] <= sym[name] < sym["__bss_end"]
after = 0 if in_bss else int.from_bytes(copy[at:at + 4], "little")

print(f"{name} at 0x{sym[name]:x}, {'.bss' if in_bss else 'copied part of the image'}")
if new_dtb != dtb:
    print(f"  write hits the DTB at offset 0x{at - len(image):x}")
    open("damaged.dtb", "wb").write(new_dtb)
print(f"  wrote {value}, board_init_r() reads {after}")
```

U-Boot 소스 디렉터리에서 키가 눌린 경우(1)를 넣어 봅니다. `dtc`와 `fdtget`은 device-tree-compiler 패키지에 있습니다.

```bash
python3 earlywrite.py . key_data 1
python3 earlywrite.py . key_bss 1
dtc -q -I dtb -O dts damaged.dtb -o /dev/null
fdtget dts/dt.dtb /chosen stdout-path
fdtget damaged.dtb /chosen stdout-path
```

```text
key_data at 0x4029c908, copied part of the image
  wrote 1, board_init_r() reads 1
key_bss at 0x402bc2a8, .bss
  write hits the DTB at offset 0x698
  wrote 1, board_init_r() reads 0
FATAL ERROR: Invalid opcode word 01000000 in device tree blob
/soc@0/bus@30800000/spba-bus@30800000/serial@30890000
Error at '/chosen': FDT_ERR_BADSTRUCTURE
```

- **`key_bss`는 두 번 실패합니다.** 새 BSS는 0으로 시작하므로 값이 사라집니다. 그 전에 DTB의 4바이트를 덮어 두 번째 CPU 노드의 중간을 깨뜨렸고, 그 뒤의 노드는 이름으로 찾을 수 없습니다. 콘솔을 어느 UART로 쓸지 적은 `/chosen`도 그중 하나입니다. 키를 누르지 않아 0을 써도 같은 자리가 깨집니다.
- **`key_data`는 살아남습니다.** `.data`는 복사되는 범위 안에 있어서 고친 값이 함께 옮겨집니다.

헤더는 멀쩡하므로 U-Boot가 시작할 때 하는 DTB 검사는 통과합니다. 증상은 엉뚱한 드라이버에서 나옵니다. 깨지는 자리는 변수의 주소에 달려 있어, 관계없는 코드를 고치면 증상이 바뀌거나 사라지기도 합니다. 보드에서 이 이미지를 부팅해 보지는 않았으므로 실제로 어떤 메시지로 멈추는지는 여기서 말할 수 없습니다. 스크립트도 쓰기 한 번만 따라갑니다.

### `.data`는 언제 안전한가

`key_data`가 된 것은 규칙을 지켜서가 아니라 **U-Boot가 쓸 수 있는 메모리에서 시작했기 때문**입니다. SPL이 DRAM에 올려 주는 보드가 그렇습니다. U-Boot 자신도 이 방법을 씁니다. i.MX의 [재부팅 원인](https://github.com/u-boot/u-boot/blob/v2024.04/arch/arm/mach-imx/cpu.c#L34-L49)은 초깃값이 -1인 전역 변수라 `.data`에 들어가고, 재배치 전에 도는 여러 드라이버가 `__section(".data")`로 변수의 자리를 옮깁니다.

flash에서 바로 실행되는 U-Boot라면 `.data`도 flash에 있어 쓰기가 되지 않습니다. QEMU의 `qemu_arm64`를 `-bios u-boot.bin`으로 띄울 때나 SPL 없이 NOR flash에서 시작하는 보드가 여기에 해당합니다. 어느 쪽인지는 U-Boot가 처음 실행될 때의 주소(대개 `CONFIG_TEXT_BASE`)가 DRAM인지 flash인지로 압니다.

## 초기화 코드를 어디에 둘까

보드 코드를 끼워 넣을 수 있는 자리는 정해져 있습니다. 자리마다 그때까지 준비된 것이 다릅니다. 순서대로 적었습니다.

| 함수 | 켜는 옵션 | 이때 쓸 수 있는 것 | 맞는 일 |
|---|---|---|---|
| `board_early_init_f()` | `BOARD_EARLY_INIT_F` | 스택, GD. 콘솔은 아직 없음(`serial_init`이 뒤에 있음) | 콘솔이나 DRAM보다 먼저 해야 하는 핀 설정, watchdog |
| `dram_init()` | 항상 | 위와 같음. 콘솔 있음 | `gd->ram_size` 채우기 |
| `board_init()` | ARM, RISC-V에서 항상 | 전역 변수, heap, 드라이버 | 대부분의 보드 초기화 |
| `board_late_init()` | `BOARD_LATE_INIT` | 위의 것과 저장 장치, 환경 변수 | 읽은 값을 환경 변수로 넘기기 |

앞 단계에서 값을 읽어 뒤 단계로 넘겨야 한다면 위에서부터 맞는 것을 고릅니다.

1. **늦게 읽어도 되면 늦게 읽습니다.** 복구 키는 `board_late_init()`에서 읽어도 됩니다. 재배치는 메모리를 복사하는 일이라 사람이 손을 떼는 시간에 견주면 짧습니다. 우리 코드의 답은 이것입니다. `board_early_init_f()`와 두 전역 변수를 지우고, 읽은 결과를 바로 환경 변수로 넘깁니다. 그다음 `bootcmd`에서 `recovery`가 1인지 보고 복구 이미지를 고릅니다.

   ```c
   int board_late_init(void)
   {
   	if (!(readl(KEY_GPIO_DR) & KEY_MASK))
   		env_set("recovery", "1");
   	/* the original lines follow */
   ```

2. **하드웨어가 값을 지키고 있으면 다시 읽습니다.** 부트 핀을 저장한 레지스터가 그렇습니다. 읽으면 지워지는 레지스터인지는 데이터시트에서 봅니다.
3. **U-Boot가 DRAM에서 시작하는 보드라면 `__section(".data")`를 씁니다.** 나중에 flash에서 바로 실행하도록 바꾸면 깨지므로 이유를 주석으로 남깁니다.
4. **그 밖에는 bloblist로 넘깁니다.** 단계 사이에 작은 자료를 넘기는 U-Boot의 기능입니다. [공식 문서](https://github.com/u-boot/u-boot/blob/v2024.04/doc/develop/bloblist.rst)가 드는 예가 바로 한 번 읽으면 지워지는 재부팅 원인입니다. `imx8mp_evk`의 기본 설정에는 꺼져 있습니다.

이미 작성된 코드에 같은 실수가 있는지는 `nm`으로 찾습니다. U-Boot 전체를 보면 BSS 변수가 너무 많으므로 보드 파일의 오브젝트부터 봅니다. `${CROSS_COMPILE}nm board/freescale/imx8mp_evk/imx8mp_evk.o`에서 종류가 `b`나 `B`인 변수를 재배치 전에 불리는 함수가 쓰면 고칠 대상입니다. 빌드한 뒤에 확인해야 합니다. `= 0`이라고 적은 변수도 컴파일러가 BSS로 보냅니다.

재배치 전에 드라이버가 많아져 `alloc space exhausted`가 나온다면 다른 문제입니다. 임시 heap의 크기인 `CONFIG_SYS_MALLOC_F_LEN`을 늘립니다. 기본값은 [칩마다 다르며](https://github.com/u-boot/u-boot/blob/v2024.04/Kconfig#L264-L278) i.MX 8M은 `0x10000`, 따로 정하지 않은 칩은 `0x2000`입니다. 이 시기에 어떤 드라이버가 올라오는지는 [Ch 7](/blog/embedded/bootloader/chapter07-driver-model#부팅-초기에만-장치가-없을-때)에 있습니다.

## 새 자리는 어떻게 정해지나

재배치된 주소는 디버거를 붙이거나 예외 주소를 풀 때 필요합니다. `board_init_f()`는 DRAM의 꼭대기에서 아래로 내려오면서 자리를 하나씩 떼어 냅니다. U-Boot 프롬프트의 `bdinfo`가 결과를 보여 줍니다. 다음은 `qemu_arm64_defconfig`로 빌드해 QEMU 11.1.3의 1 GB `virt` 보드에서 얻은 값입니다.

```bash
qemu-system-aarch64 -machine virt -cpu cortex-a57 -m 1G -nographic -bios u-boot.bin
```

```text
=> bdinfo
...
-> start    = 0x0000000040000000
-> size     = 0x0000000040000000
...
relocaddr   = 0x000000007f6d7000
reloc off   = 0x000000007f6d7000
...
TLB addr    = 0x000000007ffe0000
irq_sp      = 0x000000007e596d80
sp start    = 0x000000007e596d80
Early malloc usage: 540 / 2000
```

위에서부터 빼 보면 `relocaddr`가 그대로 나옵니다.

| 떼어 내는 것 | 크기 | 남은 꼭대기 | 크기를 안 곳 |
|---|---|---|---|
| (DRAM의 끝) | | `0x80000000` | `start + size` |
| MMU table | `0x20000`(128 KB) | `0x7ffe0000` | `TLB addr` |
| framebuffer | `0x800000`(8 MB) | `0x7f7e0000` | `.config`의 `CONFIG_VIDEO_PCI_DEFAULT_FB_SIZE` |
| U-Boot 이미지와 BSS | `0x109000` | `0x7f6d7000` | `__bss_end`가 `0x108c30`, 4 KB 단위로 올림 |
| heap, GD, FDT, 스택 | `0x1140280` | `0x7e596d80` | `sp start`까지의 차이. 이 가운데 heap이 `0x1000000` |

- **`relocaddr`는 설정에 따라 바뀝니다.** 화면 출력을 끄면 8 MB만큼 올라갑니다. 보드의 메모리 크기가 달라도 바뀝니다. 다른 보드에서 적어 둔 값을 쓰지 않고 그 보드에서 `bdinfo`를 봅니다.
- **`reloc off`는 이동한 거리입니다.** 재배치 뒤의 주소에서 이 값을 빼면 ELF의 주소가 됩니다. 이 빌드는 링크 주소가 0이라 `relocaddr`와 같지만, 앞의 `imx8mp_evk`처럼 `0x40200000`에 링크한 빌드에서는 다릅니다. gdb에 넣는 방법은 [Ch 22](/blog/embedded/bootloader/chapter22-debugging#3-relocation-뒤에-멈추기--gdb와-reloc-off)에 있습니다.
- **`Early malloc usage`는 16진수입니다.** 임시 heap `0x2000` 가운데 `0x540`(1,344바이트)을 썼습니다.

복사만 해서는 안에 적힌 주소들이 옛 자리를 가리킵니다. 그래서 `relocate_code`가 복사한 뒤 [`.rela.dyn`의 목록](https://github.com/u-boot/u-boot/blob/v2024.04/arch/arm/lib/relocate_64.S#L61-L83)을 따라가며 고칩니다. 32-bit ARM에서는 같은 목록의 이름이 `.rel.dyn`입니다. SPL은 재배치를 하지 않습니다. SPL 보드 파일에 있는 `board_init_f()`는 이 글의 함수와 이름만 같은 다른 함수이고, [Ch 9](/blog/embedded/bootloader/chapter09-dram-init)에서 다룹니다.

## GD는 레지스터에 있습니다

전역 변수를 쓸 수 없는데 `gd`는 어떻게 어디서나 보일까요? 변수가 아니라 CPU 레지스터 하나를 정해 두고 구조체의 주소를 담기 때문입니다.

```c
/* arch/arm/include/asm/global_data.h (v2024.04) */
#ifdef CONFIG_ARM64
#define DECLARE_GLOBAL_DATA_PTR		register volatile gd_t *gd asm ("x18")
#else
#define DECLARE_GLOBAL_DATA_PTR		register volatile gd_t *gd asm ("r9")
#endif
```

`gd`를 쓰는 파일에는 `DECLARE_GLOBAL_DATA_PTR;`이 한 줄 있어야 합니다. 직접 쓴 어셈블리나 다른 곳에서 빌드한 라이브러리가 `x18`을 덮어쓰면 그다음 `gd->`가 엉뚱한 메모리를 읽습니다. 다른 컴파일 설정으로 만든 라이브러리는 `-ffixed-x18`을 붙여 다시 빌드합니다.

## 증상으로 찾기

| 보이는 것 | 의심할 것 | 확인 |
|---|---|---|
| 재배치 전에 넣은 값이 0으로 돌아옴 | BSS 변수 | `nm`의 종류가 `b` |
| 보드 코드를 더한 뒤 엉뚱한 장치가 DT에서 사라짐 | BSS에 쓴 값이 DTB를 덮음 | `earlywrite.py`. 또는 그 함수를 빼고 비교 |
| 다른 보드에서는 되던 `.data` 변수가 값을 잃음 | flash에서 바로 실행 | 시작 주소가 flash인지 |
| `alloc space exhausted` | 임시 heap 부족 | `bdinfo`의 `Early malloc usage`, `SYS_MALLOC_F_LEN` |
| `initcall failed at call ...` | 목록의 한 함수가 실패 | [Ch 21](/blog/embedded/bootloader/chapter21-board-porting#첫-부팅이-멈출-때--initcall-failed) |
| gdb의 breakpoint에 멈추지 않음 | 재배치된 주소 | `reloc off`를 더해 심볼을 다시 읽음 |

DTB가 다른 곳에 있는 보드에서는 둘째 줄의 증상이 없을 수 있습니다. 예를 들어 이전 단계가 DTB를 bloblist로 넘기거나(`CONFIG_BLOBLIST`) 보드 코드가 다른 주소를 주는(`CONFIG_OF_BOARD`) 경우입니다. 그래도 값은 사라집니다. 32-bit ARM의 공통 링커 스크립트는 BSS를 재배치 목록(`.rel.dyn`)과 같은 주소에 둡니다. 그래서 먼저 깨지는 것은 device tree가 아니라 재배치할 때 고칠 주소의 목록입니다.

## 정리

- 재배치 전의 BSS는 아직 변수의 자리가 아닙니다. v2024.04의 `imx8mp_evk`에서는 그 자리에 DTB가 있어, 4바이트를 썼더니 뒤의 노드를 찾지 못했습니다.
- `.data`는 U-Boot가 DRAM에서 시작하는 보드에서만 값을 지킵니다.
- 초기화 코드는 `board_init()` 이후에 두는 것을 기본으로 하고, 콘솔이나 DRAM보다 먼저여야 하는 일만 `board_early_init_f()`에 둡니다.
- 재배치된 주소에서 `reloc off`를 빼면 ELF의 주소입니다. 값은 보드와 설정마다 다릅니다.

## 다음 편

[Ch 9: DRAM 초기화](/blog/embedded/bootloader/chapter09-dram-init)에서는 U-Boot가 크기만 확인한 그 DRAM을 SPL이 어떻게 켜는지, 멈추면 무엇을 보는지 다룹니다.

## 근거 자료

- U-Boot v2024.04 [`common/board_f.c`](https://github.com/u-boot/u-boot/blob/v2024.04/common/board_f.c), [`common/board_r.c`](https://github.com/u-boot/u-boot/blob/v2024.04/common/board_r.c), [`arch/arm/lib/crt0_64.S`](https://github.com/u-boot/u-boot/blob/v2024.04/arch/arm/lib/crt0_64.S): 두 목록의 순서, 재배치 전후의 조건
- 같은 버전의 [`arch/arm/cpu/armv8/u-boot.lds`](https://github.com/u-boot/u-boot/blob/v2024.04/arch/arm/cpu/armv8/u-boot.lds#L143-L165): `_end`와 BSS의 위치
- 빌드에는 `aarch64-elf-gcc` 16.2.0을 썼습니다. 컴파일러가 다르면 주소와 깨지는 노드가 달라집니다. macOS에서 빌드해 호스트 도구 옵션 세 개(`TOOLS_LIBCRYPTO`, `TOOLS_KWBIMAGE`, `TOOLS_MKEFICAPSULE`)를 껐습니다. 보드에 들어가는 코드에는 영향이 없습니다.

## 관련 항목

- [Ch 6: Device Tree와 부트로더](/blog/embedded/bootloader/chapter06-device-tree) — U-Boot가 쓰는 DTB를 얻는 세 경로와 커널에 넘기는 DTB
- [Ch 21: 보드 포팅](/blog/embedded/bootloader/chapter21-board-porting) — 새 보드 디렉터리를 만들고 첫 부팅까지 가는 순서
- [BSP Ch 6: U-Boot 보드 포팅](/blog/embedded/bsp/chapter06-u-boot-porting) — i.MX 8M Plus의 SPL과 보드 파일
