---
title: "ARM 메모리 맵 분석 — Normal·Device·Strongly-Ordered Region"
slug: "embedded/modern-recipes/part2-05-arm-memory-map"
date: 2026-04-11T09:17:00
description: "HardFault가 남긴 주소 하나로 어디까지 알 수 있는지, Cortex-M4 메모리 맵의 각 영역을 QEMU에서 일부러 건드려 CFSR·BFAR로 확인하고 STM32F407 주소표로 정리합니다."
series: "Modern Embedded Recipes"
seriesOrder: 17
tags: [recipes, arm, memory-map]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **"주소는 어느 영역인지를 말해 주고, 영역은 거기서 무엇이 허용되는지를 정합니다."** 다만 그 주소에 실제로 메모리가 있는지는 아키텍처가 아니라 칩의 메모리 맵이 정합니다.

## 어떤 상황에서 쓰나

보드가 HardFault로 멈췄고, 손에 남은 것은 `0x20020000` 같은 주소 하나뿐이라고 하겠습니다. 이 숫자만 보고 RAM 끝을 넘은 것인지, 함수 포인터가 깨진 것인지, 주변장치 주소를 잘못 쓴 것인지 구분할 수 있을까요?

Cortex-M의 4 GB 주소 공간은 영역마다 규칙이 다릅니다. 그래서 같은 실수도 어느 영역에서 했느냐에 따라 다른 fault가 되거나, 아무 일 없이 지나갑니다. 이 글은 영역을 하나씩 일부러 건드려 그 차이를 보고, 디버깅할 때 펼쳐 둘 [주소표](#주소로-찾는-표)를 만듭니다. 같은 지도는 다음 일에도 씁니다.

- 링커 스크립트로 메모리 배치를 정할 때
- DMA 버퍼를 둘 영역의 캐시 정책을 정할 때
- bit-band로 비트 하나를 한 번에 바꿀 때

실험은 QEMU 11.2.0의 `netduinoplus2`에서 했습니다. STM32F405를 흉내 내는 모델이라 Flash와 RAM의 주소와 크기가 STM32F407과 같습니다. [2-04](/blog/embedded/modern-recipes/part2-04-cortex-m-exceptions)에서 쓴 `mps2-an386`은 메모리 배치가 달라서 이 글에는 맞지 않습니다. 보드에서는 돌리지 않았으므로, 실물과 다를 수 있는 곳은 [따로 모아](#qemu와-보드가-다른-곳) 문서의 근거와 함께 적습니다.

## 핵심 개념

### 1) 표준 메모리 맵 (ARMv7-M)

ARMv7-M 아키텍처는 주소 공간을 0.5 GB씩 여덟 칸으로 나누고 칸마다 용도와 기본 규칙을 정해 둡니다. Cortex-M3·M4·M7을 쓰는 칩이면 제조사가 달라도 이 칸은 같습니다. 칸 안에 실제로 무엇을 넣을지는 칩 제조사가 정합니다.

![왼쪽은 ARMv7-M이 정한 영역과 실행 가능 여부, 오른쪽은 그 영역에 STM32F407이 실제로 넣은 메모리와 주변장치](/images/blog/modern-recipes/diagrams/part2-05-arm-memory-map.svg)

그림의 왼쪽이 아키텍처의 약속이고 오른쪽이 STM32F407의 선택입니다. 규칙이 비슷한 RAM 두 칸과 Device 두 칸은 하나로 묶고, 맨 위 칸은 PPB와 Vendor_SYS로 나눠 그렸습니다. 상자의 높이는 실제 크기와 관계없습니다.

주소를 읽을 때도 이 순서로 봅니다. 먼저 16진수 첫 자리로 영역을 찾습니다. 0·1은 Code, 2·3은 SRAM, 4·5는 Peripheral, 6~9는 RAM, A~D는 Device, E·F는 PPB와 Vendor_SYS입니다. 그다음 칩에 정말 그 주소가 있는지 확인합니다.

### 2) 영역별 기본 attribute

영역이 정하는 규칙을 속성(attribute)이라고 부릅니다. [ARMv7-M Architecture Reference Manual](https://documentation-service.arm.com/static/606dc36485368c4c2b1bf62f)(DDI 0403E.e, 이하 ARMv7-M ARM) B3.1절의 Table B3-1과 B3-2를 옮기면 다음과 같습니다.

| 주소 | 이름 | 메모리 타입 | 코드 실행 | 캐시 정책 |
| --- | --- | --- | --- | --- |
| 0x00000000–0x1FFFFFFF | Code | Normal | 가능 | WT |
| 0x20000000–0x3FFFFFFF | SRAM | Normal | 가능 | WBWA |
| 0x40000000–0x5FFFFFFF | Peripheral | Device | XN | — |
| 0x60000000–0x7FFFFFFF | RAM | Normal | 가능 | WBWA |
| 0x80000000–0x9FFFFFFF | RAM | Normal | 가능 | WT |
| 0xA0000000–0xBFFFFFFF | Device | Device, shareable | XN | — |
| 0xC0000000–0xDFFFFFFF | Device | Device, non-shareable | XN | — |
| 0xE0000000–0xE00FFFFF | PPB | Strongly-ordered | XN | — |
| 0xE0100000–0xFFFFFFFF | Vendor_SYS | Device | XN | — |

- **XN**(Execute Never)은 실행 금지입니다. 이 영역의 명령을 실행하려 하면 fault가 납니다.
- **WT**(Write-Through)는 쓴 값을 캐시와 메모리에 함께 보내는 정책이고, **WBWA**(Write-Back, Write-Allocate)는 캐시에만 써 두었다가 나중에 메모리로 보내는 정책입니다. 정책이 있다고 캐시가 있는 것은 아닙니다. Cortex-M4 코어에는 데이터 캐시가 없습니다.
- **shareable**은 CPU 말고 DMA 같은 다른 주체도 함께 쓰는 영역이라는 표시입니다.
- **PPB**(Private Peripheral Bus)에는 NVIC, SysTick, 그리고 이 글에서 읽을 fault 레지스터가 있습니다.
- Vendor_SYS 가운데 0xE0100000–0xEFFFFFFF는 Arm이 비워 두도록 권고하는 범위입니다.

이 표는 MPU(Memory Protection Unit)가 꺼져 있을 때의 기본값입니다. MPU로 바꾸는 방법은 [5절](#5-mpu로-attribute-override)에서 봅니다.

표에서 두 가지를 예상할 수 있습니다. 주변장치 영역으로 점프하면 실행 금지 때문에 막힐 것입니다. 비어 있는 외부 RAM 영역으로 점프하면 규칙은 허용하지만 가져올 명령이 없을 것입니다. 둘이 어떻게 다르게 보이는지 확인합니다.

### 영역을 일부러 건드려 보기

프로그램은 주소를 받아 읽기, 쓰기, 점프를 한 번씩 하고 결과를 출력합니다. 출력은 UART 대신, 글자를 QEMU가 찍어 주는 semihosting으로 합니다. fault가 나면 핸들러가 레지스터를 저장하고 `main`으로 돌아오게 해서, 한 번 실행으로 모두 볼 수 있습니다. 먼저 핸들러입니다.

```c title="fault.c"
#include <stdint.h>
#include "fault.h"
#include "semi.h"
#define CFSR   (*(volatile uint32_t *)0xE000ED28u)
#define HFSR   (*(volatile uint32_t *)0xE000ED2Cu)
#define MMFAR  (*(volatile uint32_t *)0xE000ED34u)
#define BFAR   (*(volatile uint32_t *)0xE000ED38u)

volatile struct fault last;

/* frame: r0 r1 r2 r3 r12 lr pc xpsr */
__attribute__((used)) void record(uint32_t *frame)
{
    last.mmfar = MMFAR;               /* addresses first, then the valid bits */
    last.bfar  = BFAR;
    last.cfsr  = CFSR;
    if (last.cfsr & 0x3838u) {        /* stacking failed: the frame is garbage */
        puts0("frame lost, CFSR "); hex(last.cfsr); puts0("\n");
        sys_exit();
    }
    last.pc    = frame[6];
    CFSR = last.cfsr;                 /* write 1 to clear */
    HFSR = HFSR;
    /* every probe is a leaf function, so LR is the way back to main */
    frame[6] = frame[5] & ~1u;
    frame[7] = 1u << 24;              /* Thumb state, no IT block */
}

__attribute__((naked)) void HardFault_Handler(void)
{
    __asm volatile("mrs r0, msp\n b record\n");
}
```

읽는 레지스터는 네 가지입니다. CFSR(Configurable Fault Status Register)은 fault의 종류를 담습니다. BFAR(BusFault Address Register)과 MMFAR(MemManage Fault Address Register)은 데이터 접근이 실패한 주소를 담고, 각각 CFSR의 bit 15와 bit 7이 1일 때만 믿을 수 있습니다. 마지막은 예외에 들어갈 때 스택에 저장된 `pc`입니다. bit 15와 bit 7의 이름은 `BFARVALID`와 `MMARVALID`입니다. 비트 전체의 의미와 스택 프레임 구조는 [10-04: 하드폴트 분석](/blog/embedded/modern-recipes/part10-04-hardfault-analysis)에 있습니다.

MemManage, BusFault, UsageFault는 핸들러를 따로 켜지 않으면 모두 HardFault로 올라옵니다. 그래서 핸들러 하나로 다 받고, 어떤 fault였는지는 CFSR로 구분합니다. 이렇게 올라왔다는 표시가 HFSR의 bit 30 `FORCED`이며, 여기서는 지우기만 합니다.

핸들러가 `lr`로 되돌아가는 방식은 이 실험용 함수에서만 안전합니다. 제품 코드에서 fault 난 명령을 이렇게 건너뛰면 잘못된 값을 가진 채 계속 돕니다.

다음은 영역을 건드리는 쪽입니다. `jump`가 가는 곳에 `bx lr` 명령(0x4770)이 있으면 곧바로 되돌아옵니다. 그래서 `ok`가 나오면 그 주소의 명령을 실행했다는 뜻입니다.

```c title="probe.c"
#include "semi.h"
#include "fault.h"

/* leaf functions: r0 = address, only the first instruction touches it */
#define PROBE(name, insn) \
    __attribute__((naked, noinline)) static uint32_t name(uint32_t addr) \
    { (void)addr; __asm volatile(insn "\n bx lr\n"); }
PROBE(read32,  "ldr  r0, [r0]")
PROBE(write32, "str  r0, [r0]")
PROBE(read64,  "ldrd r2, r3, [r0]")
PROBE(jump,    "orr  r0, r0, #1\n bx r0")      /* returns if the target is "bx lr" */

static void show(const char *what, uint32_t addr, uint32_t (*probe)(uint32_t))
{
    last.cfsr = 0;
    uint32_t v = probe(addr);
    puts0(what); puts0(" "); hex(addr);
    if (last.cfsr == 0) {
        puts0("  ok");
        if (probe == read32) { puts0(", value "); hex(v); }
    } else {
        puts0("  CFSR "); hex(last.cfsr);
        puts0("  pc ");   hex(last.pc);
        if (last.cfsr & (1u << 15)) { puts0("  BFAR ");  hex(last.bfar); }
        if (last.cfsr & (1u << 7))  { puts0("  MMFAR "); hex(last.mmfar); }
    }
    puts0("\n");
}

#define BX_LR 0x4770u
static volatile uint32_t word[2] = { 0x33221100u, 0x77665544u };
static volatile uint16_t code_ram[2] = { BX_LR, BX_LR };
__attribute__((section(".ccm_bss"))) static volatile uint16_t code_ccm[2];
#define SRAM2_CODE (*(volatile uint32_t *)0x2001C000u)

#define BITBAND_SRAM(addr, bit) \
    (0x22000000u + ((uint32_t)(addr) - 0x20000000u) * 32u + (bit) * 4u)

#include "mpu.h"

int main(void)
{
    code_ccm[0] = BX_LR;
    SRAM2_CODE = BX_LR << 16 | BX_LR;
    __asm volatile("dsb\n isb");

    puts0("-- data\n");
    show("read ", 0x00000000u, read32);
    show("read ", 0x70000000u, read32);
    show("write", 0x70000000u, write32);
    show("read ", 0x20020000u, read32);
    show("read ", 0x40020000u, read32);
    show("write", 0x08000000u, write32);
    puts0("-- execute\n");
    show("jump ", (uint32_t)code_ram, jump);
    show("jump ", (uint32_t)code_ccm, jump);
    show("jump ", 0x2001C000u, jump);
    show("jump ", 0x40020000u, jump);
    show("jump ", 0xE000E000u, jump);
    show("jump ", 0x70000000u, jump);
    puts0("-- unaligned\n");
    show("read ", (uint32_t)word + 1, read32);
    show("ldrd ", (uint32_t)word + 1, read64);
    show("read ", 0x40020001u, read32);
    puts0("-- bit-band\n");
    uint32_t alias = BITBAND_SRAM(&word[0], 3);
    *(volatile uint32_t *)alias = 1;
    puts0("alias "); hex(alias); puts0("  word[0] "); hex(word[0]); puts0("\n");
    show("read ", BITBAND_SRAM(0x20020000u, 0), read32);

    sram2_noncacheable_xn();
    puts0("-- MPU region on SRAM2\n");
    show("read ", 0x2001C000u, read32);
    show("jump ", 0x2001C000u, jump);
    sys_exit();
}
```

`mpu.h`는 5절에, 링커 스크립트는 [맵 파일 절](#링커-맵-파일과-맞춰-보기)에, 나머지 파일은 [글 끝](#실험에-쓴-나머지-파일)에 있습니다. Arm GNU Toolchain 14.2.Rel1로 빌드합니다. 명령은 bash에서 실행합니다. zsh는 `$CFLAGS`를 옵션별로 나누지 않아 빌드가 실패합니다.

```bash
CFLAGS="-mcpu=cortex-m4 -mthumb -O1 -g -ffreestanding -ffunction-sections -fdata-sections"
for f in startup fault probe; do arm-none-eabi-gcc $CFLAGS -c $f.c -o $f.o; done
arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -nostdlib -T f407.ld -Wl,-Map=probe.map \
  startup.o fault.o probe.o -o probe.elf
qemu-system-arm -M netduinoplus2 -nographic -monitor none -serial none \
  -semihosting-config enable=on,target=native -kernel probe.elf
```

```text title="실행 결과"
-- data
read  0x00000000  ok, value 0x2001c000
read  0x70000000  CFSR 0x00008200  pc 0x08000180  BFAR 0x70000000
write 0x70000000  CFSR 0x00008200  pc 0x08000184  BFAR 0x70000000
read  0x20020000  CFSR 0x00008200  pc 0x08000180  BFAR 0x20020000
read  0x40020000  ok, value 0x00000000
write 0x08000000  ok
-- execute
jump  0x20000000  ok
jump  0x10000000  ok
jump  0x2001c000  ok
jump  0x40020000  CFSR 0x00000001  pc 0x40020000
jump  0xe000e000  CFSR 0x00000001  pc 0xe000e000
jump  0x70000000  CFSR 0x00000100  pc 0x70000000
-- unaligned
read  0x20000005  ok, value 0x44332211
ldrd  0x20000005  CFSR 0x01000000  pc 0x08000188
read  0x40020001  ok, value 0x00000000
-- bit-band
alias 0x2200008c  word[0] 0x33221108
read  0x22400000  CFSR 0x00008200  pc 0x08000180  BFAR 0x22400000
-- MPU region on SRAM2
read  0x2001c000  ok, value 0x47704770
jump  0x2001c000  CFSR 0x00000001  pc 0x2001c000
```

### 결과 읽기: 주소가 남는 곳이 다르다

**같은 0x70000000도 읽을 때와 점프할 때가 다릅니다.** 읽기는 CFSR 0x8200입니다. bit 9 `PRECISERR`와 bit 15가 켜졌으니 BFAR의 0x70000000을 믿어도 됩니다. 점프는 CFSR 0x100, 곧 bit 8 `IBUSERR`(명령을 가져오다 버스 오류)입니다. 이때 BFAR에는 아무것도 남지 않고, 문제의 주소는 `pc`에 있습니다.

**점프가 실패한 이유는 영역이 정합니다.** 0x40020000은 Device 영역이라 실행 금지입니다. CFSR 0x1, bit 0 `IACCVIOL`이 켜졌습니다. MPU를 켜지 않았는데도 MemManage fault로 분류되는 점이 헷갈리기 쉽습니다. 기본 메모리 맵의 XN만으로 이 비트가 켜집니다(ARMv7-M ARM B3.2.15). 0x70000000은 외부 메모리용 주소라 실행은 허용되지만, 연결된 메모리가 없어서 버스 오류가 됐습니다.

| 점프한 곳 | 영역의 규칙 | 그 주소에 메모리가 있나 | 결과 |
| --- | --- | --- | --- |
| 0x20000000 | 실행 가능 | 있음 | 실행됨 |
| 0x70000000 | 실행 가능 | 없음 | `IBUSERR` |
| 0x40020000 | XN | 상관없음 | `IACCVIOL` |

**NULL을 읽어도 fault가 나지 않습니다.** 주소 0에는 Flash가 겹쳐 보입니다. 읽은 값 0x2001C000은 벡터 테이블의 첫 칸, 곧 스택 시작 주소입니다. NULL 포인터를 읽는 버그가 fault 없이 엉뚱한 값으로 나타나는 이유입니다.

**어긋난 주소는 명령에 따라 갈립니다.** 0x20000005에서 `ldr`은 성공했고 `ldrd`는 CFSR 0x01000000, bit 24 `UNALIGNED`가 됐습니다. 이 fault는 BFAR도 MMFAR도 채우지 않습니다. `pc`가 가리키는 명령을 찾고, 그 명령이 주소로 쓴 레지스터를 봐야 합니다. 명령별 규칙은 [8-02: 메모리 정렬](/blog/embedded/modern-recipes/part8-02-memory-alignment)에서 자세히 다룹니다.

**깨진 함수 포인터는 다른 비트로도 나타납니다.** `jump`는 주소의 bit 0을 1로 만든 뒤 점프합니다. Cortex-M은 이 비트가 1이어야 명령을 실행합니다. 실행할 수 있는 영역이라도 포인터 값이 짝수이면 bit 17 `INVSTATE`가 켜지고, `pc`에는 점프한 주소가 남습니다. 실제 출력은 [10-04의 CASE 4](/blog/embedded/modern-recipes/part10-04-hardfault-analysis#다섯-가지-fault를-실제로-일으켜-보기)에 있습니다.

따라서 주소를 읽기 전에 CFSR부터 봅니다. 그래야 주소를 어디에서 읽을지, 그것이 데이터 주소인지 코드 주소인지 알 수 있습니다. 그림의 `DACCVIOL`과 `IMPRECISERR`는 앞의 실행에 나오지 않았습니다. `DACCVIOL`은 [2-07](/blog/embedded/modern-recipes/part2-07-arm-mpu#guard를-일부러-건드려-확인하기)에서 일으켜 보고, `IMPRECISERR`는 3절에서 설명합니다.

![CFSR 비트에 따라 문제의 주소를 BFAR, MMFAR, 스택의 pc, 명령의 레지스터 중 어디에서 찾는지 보여 주는 판정도](/images/blog/modern-recipes/diagrams/part2-05-fault-address.svg)

### 3) Memory attribute — Strongly-ordered, Device, Normal

실행 가능 여부 말고도 영역은 하나를 더 정합니다. CPU가 접근을 **미루거나 순서를 바꿔도 되는지**입니다.

| 타입 | 쓰기를 버퍼에 두고 다음 명령으로 가도 되나 | 순서 | 어긋난 `ldr` |
| --- | --- | --- | --- |
| Normal | 됨. 접근을 합쳐도 됨 | 보장하지 않음 | 허용 |
| Device | 됨. 단, 횟수·크기·순서는 유지 | 같은 종류의 Device끼리, 그리고 Strongly-ordered와는 유지 | UNPREDICTABLE |
| Strongly-ordered | 안 됨 | Device·Strongly-ordered와 유지 | UNPREDICTABLE |

근거는 ARMv7-M ARM A3.5절과 [Cortex-M4 Generic User Guide](https://developer.arm.com/documentation/dui0553/a/)(DUI 0553A) 2.2.1·2.2.2절입니다. UNPREDICTABLE은 결과를 아키텍처가 약속하지 않는다는 뜻입니다. 표의 순서는 메모리에 도착하는 순서이고, Normal 메모리에 쓴 데이터와 Device 레지스터 쓰기 사이의 순서는 보장하지 않습니다. DMA를 시작하기 전에 `DSB`를 넣는 이유이며, [2-10: 메모리 배리어](/blog/embedded/modern-recipes/part2-10-memory-barrier)에서 이어집니다.

**버퍼가 있으면 fault에 주소가 남지 않을 수 있습니다.** `str`이 버퍼에 값을 맡기고 끝나면 CPU는 다음 명령으로 넘어갑니다. 버스 오류는 그 뒤에 돌아옵니다. 이때는 CFSR의 bit 10 `IMPRECISERR`가 켜지고, BFAR은 채워지지 않으며, `pc`는 그 `str`보다 뒤의 명령을 가리킵니다. 앞의 실행에서 0x70000000 쓰기가 정확한 주소를 남긴 것은 QEMU가 이 버퍼를 흉내 내지 않기 때문입니다. Cortex-M4의 쓰기 버퍼는 한 칸짜리입니다(Cortex-M4 TRM DDI 0439B 3.5절). 보드에서 `IMPRECISERR`를 만났을 때 버퍼를 끄고 다시 잡는 방법은 [10-04의 Imprecise 절](/blog/embedded/modern-recipes/part10-04-hardfault-analysis#imprecise-bfsr--가장-까다로움)에 있습니다.

**메모리 타입은 CPU의 규칙이고, 컴파일러는 이것을 모릅니다.** 주소가 Device 영역이어도 `volatile`이 없으면 컴파일러가 접근을 지우거나 합칩니다. 아래 코드를 `-O2 -mcpu=cortex-m4`로 컴파일했습니다.

```c title="stores.c"
#include <stdint.h>
uint8_t buffer[4];
void fill(void) { buffer[0] = 1; buffer[1] = 2; }            /* Normal SRAM data */

struct uart { uint32_t DR; uint32_t SR; };
void send_plain(struct uart *u)             { u->DR = 'A'; u->DR = 'B'; }
void send_volatile(volatile struct uart *u) { u->DR = 'A'; u->DR = 'B'; }
```

```text title="arm-none-eabi-gcc -O2 -S"
fill:
	ldr	r3, .L3
	movw	r2, #513
	strh	r2, [r3]	@ movhi
	bx	lr
send_plain:
	movs	r3, #66
	str	r3, [r0]
	bx	lr
send_volatile:
	movs	r2, #65
	movs	r3, #66
	str	r2, [r0]
	str	r3, [r0]
	bx	lr
```

`fill`의 바이트 쓰기 두 개는 하프워드 쓰기 하나(0x0201 = 513)가 됐습니다. `send_plain`에서는 `'A'`를 쓰는 명령이 사라졌습니다. UART라면 글자 하나를 잃은 것입니다. `volatile`을 붙인 `send_volatile`만 두 번 씁니다. CMSIS 장치 헤더가 레지스터를 `__IO`(= `volatile`)로 선언하는 이유입니다. 반대로 `volatile`은 다른 데이터와의 순서나 동기화를 만들지 않습니다. [GCC 문서](https://gcc.gnu.org/onlinedocs/gcc/Volatiles.html)도 `volatile`을 메모리 배리어로 쓰지 말라고 적습니다.

### 4) Bit-band: 주소가 비트 하나를 가리키는 구간

0x22000000이나 0x42000000으로 시작하는 주소를 만나면 bit-band alias일 수 있습니다. Cortex-M3·M4는 SRAM과 Peripheral 영역의 맨 아래 1 MB에 대해, 비트 하나를 워드 하나로 펼친 32 MB짜리 별칭(alias) 구간을 선택 기능으로 제공합니다. alias 워드에 1을 쓰면 버스가 원래 자리의 비트만 바꿉니다.

| 원래 구간 | alias 구간 |
| --- | --- |
| 0x20000000–0x200FFFFF | 0x22000000–0x23FFFFFF |
| 0x40000000–0x400FFFFF | 0x42000000–0x43FFFFFF |

alias 주소는 `alias 시작 + (바이트 offset × 32) + (비트 번호 × 4)`이고 비트 번호는 그 바이트 안의 0~7입니다(RM0090 2.3.3절). `probe.c`의 `BITBAND_SRAM`이 이 식입니다. 매크로는 범위를 검사하지 않으므로 하위 1 MB 밖의 주소를 넣으면 엉뚱한 곳을 가리킵니다.

실행에서 `word[0]`은 0x20000004에 있습니다. bit 3의 alias는 0x22000000 + 4×32 + 3×4 = 0x2200008C이고, 여기에 1을 쓰자 0x33221100이 0x33221108로 바뀌었습니다.

fault 주소를 볼 때는 거꾸로 계산합니다. 출력의 `BFAR 0x22400000`은 alias 주소 그대로입니다. offset 0x400000을 32로 나누면 0x20000이므로 원래 주소는 0x20020000, 곧 SRAM이 끝난 바로 다음입니다. 아래 두 줄로 되돌립니다.

```text
원래 바이트 주소 = 0x20000000 + (alias - 0x22000000) / 32
비트 번호        = (alias / 4) % 8
```

alias 쓰기 하나는 도중에 끼어들 틈이 없습니다. 하지만 다른 코드가 원래 워드를 읽어 고친 뒤 통째로 되쓰면 그사이의 alias 쓰기는 사라집니다. 인터럽트와 부딪히는 실험은 [4-02: MMIO 접근](/blog/embedded/modern-recipes/part4-02-mmio-access)에 있습니다. DMA는 alias를 쓸 수 없습니다.

Cortex-M7로 옮길 코드에는 쓰지 않습니다. [Cortex-M7 TRM r1p2](https://documentation-service.arm.com/static/5e906dc68259fe2368e2abbe) 2.3.1절은 M3·M4 코드가 bit-band에 기대지 않을 때만 호환된다고 적습니다. QEMU의 M7 모델(`mps2-an500`)은 bit-band를 흉내 내므로, 에뮬레이터에서 통과해도 보드에서는 믿을 수 없습니다. RAM의 공유 변수는 C11 atomic으로 바꿉니다. 주변장치 주소에는 C11 atomic을 쓰지 않고, 장치가 제공하는 SET/CLR 레지스터로 비트를 바꿉니다.

### 5) MPU로 attribute override

영역의 기본 규칙은 MPU로 바꿀 수 있습니다. SRAM은 원래 코드 실행이 되는 영역이고, 앞의 실행에서도 0x2001C000으로 점프해 돌아왔습니다. 이 16 KB(SRAM2)를 데이터 전용으로 바꿔 보겠습니다.

```c title="mpu.h"
#define MPU_CTRL (*(volatile uint32_t *)0xE000ED94u)
#define MPU_RNR  (*(volatile uint32_t *)0xE000ED98u)
#define MPU_RBAR (*(volatile uint32_t *)0xE000ED9Cu)
#define MPU_RASR (*(volatile uint32_t *)0xE000EDA0u)

static void sram2_noncacheable_xn(void)
{
    MPU_RNR  = 0;
    MPU_RBAR = 0x2001C000u;           /* must be a multiple of the size */
    MPU_RASR = (1u << 28)             /* XN: no instruction fetch */
             | (3u << 24)             /* AP=011: read/write for everyone */
             | (1u << 19)             /* TEX=001, C=0, B=0: Normal, non-cacheable */
             | (1u << 18)             /* S: shareable */
             | (13u << 1)             /* 2^(13+1) = 16 KB */
             | 1u;                    /* region enable */
    MPU_CTRL = (1u << 2) | 1u;        /* PRIVDEFENA | ENABLE */
    __asm volatile("dsb\n isb");
}
```

TEX·C·B 세 필드가 메모리 타입과 캐시 정책을 정합니다. TEX=001, C=0, B=0은 캐시하지 않는 Normal 메모리입니다(ARMv7-M ARM Table B3-13). Cortex-M7에서 DMA 버퍼를 둘 영역이 이 조합입니다. 시작 주소는 region 크기의 배수여야 합니다. `PRIVDEFENA`는 region에 들지 않은 주소에서 특권(privileged) 코드가 기본 메모리 맵을 계속 쓰게 하는 비트입니다.

실행 결과의 마지막 두 줄이 바뀐 규칙입니다. 읽기는 여전히 되지만 점프는 CFSR 0x1, 주변장치 영역으로 점프했을 때와 같은 `IACCVIOL`이 됐습니다. 즉 `IACCVIOL`에 `pc`가 SRAM 주소라면 MPU 설정을 봐야 합니다. 기본 맵만으로는 나올 수 없는 조합입니다.

흔한 실수도 돌려 봤습니다. `mpu.h`에서 `MPU_RASR`와 `MPU_CTRL`에 값을 넣는 대입문 두 개를 통째로 바꿉니다.

```c
    MPU_RASR = (1u << 18) | (1u << 16) | (13u << 1) | 1u;   /* S, B, 16 KB, enable */
    MPU_CTRL = 1u;                                          /* no PRIVDEFENA */
```

```text title="실행 결과의 마지막 줄"
frame lost, CFSR 0x00000011
```

틀린 곳은 셋이고, 데이터 전용으로 만드는 XN도 빠졌습니다. TEX=000, C=0, B=1은 캐시하지 않는 메모리가 아니라 Device입니다. AP를 쓰지 않아 0(접근 금지)이 됐습니다. 그리고 `PRIVDEFENA`가 없어서 region에 들지 않은 Flash와 스택까지 막혔습니다. 여기서 CPU를 바로 멈춘 것은 세 번째입니다. MPU를 켠 직후의 명령을 가져오지 못했고(`IACCVIOL`), fault를 처리하려고 스택에 레지스터를 저장하는 것도 실패했습니다(bit 4 `MSTKERR`). 스택 프레임이 없으니 `pc`도 믿을 수 없습니다. 핸들러가 `0x3838`로 이 경우를 먼저 걸러 내는 이유입니다.

Flash가 막혔는데도 핸들러가 실행된 것은 `MPU_CTRL`의 bit 1 `HFNMIENA`가 0이기 때문입니다. 이 값에서는 HardFault 핸들러가 도는 동안 MPU가 적용되지 않습니다(ARMv7-M ARM의 `MPU_CTRL` 설명). 기본 맵을 쓰지 않는 설계라면 코드, 스택, 주변장치 region을 모두 정의한 뒤에 MPU를 켭니다.

이 코드는 초기화 때 한 번 부르는 용도입니다. 이미 캐시된 버퍼의 속성을 실행 중에 바꾸려면 DMA와 접근을 멈추고 캐시부터 정리해야 합니다. DMA 버퍼용 64 KB region 설정과 캐시 처리는 [2-06: ARM 캐시](/blog/embedded/modern-recipes/part2-06-arm-cache#mpu-non-cacheable-region)에, 스택 보호와 태스크 격리는 [2-07: ARM MPU](/blog/embedded/modern-recipes/part2-07-arm-mpu)에 있습니다.

## 주소로 찾는 표

STM32F407에서 fault 주소를 만났을 때 쓰는 표입니다. 앞의 판정도로 찾은 주소가 첫 열의 어느 범위에 드는지 봅니다. 블록 주소는 [RM0090](https://www.st.com/resource/en/reference_manual/rm0090-stm32f405415-stm32f407417-stm32f427437-and-stm32f429439-advanced-armbased-32bit-mcus-stmicroelectronics.pdf) Rev 23 2.3절의 Table 3, 데이터시트 DS8626 Rev 12의 Figure 18과 Table 10, ST의 [stm32f407xx.h](https://github.com/STMicroelectronics/cmsis-device-f4/blob/v2.6.10/Include/stm32f407xx.h) v2.6.10에서 왔습니다.

| 주소 | 아키텍처 영역 | STM32F407에 있는 것 | 먼저 의심할 것 |
| --- | --- | --- | --- |
| 0x00000000–0x000FFFFF | Code | 부팅 메모리의 alias (보통 Flash 1 MB) | NULL 포인터, NULL 구조체의 멤버. 읽기는 fault 없이 지나갈 수 있음 |
| 0x08000000–0x080FFFFF | Code | Flash 1 MB | MPU가 막은 접근. `const`나 코드에 쓴 것은 fault 대신 `FLASH_SR`의 오류 비트에 남음 |
| 0x10000000–0x1000FFFF | Code | CCM(Core Coupled Memory) 64 KB | `pc`라면 CCM에 코드를 둠. DMA 주소로 썼다면 닿지 않음 |
| 0x1FFF0000–0x1FFF7A0F | Code | 시스템 메모리(ST 부트로더)와 OTP | 부트로더로 점프하는 코드 |
| 0x1FFF7A10–0x1FFF7A23 | Code | 칩 고유 ID와 Flash 크기 값 | 정상 읽기일 수 있음. 쓰기나 점프라면 깨진 포인터 |
| 0x1FFFC000–0x1FFFC007 | Code | 옵션 바이트 | Flash 설정을 읽거나 바꾸는 코드 |
| Code 영역의 나머지 | Code | 비어 있음 | Flash나 CCM의 끝을 넘음, 깨진 포인터 |
| 0x20000000–0x2001BFFF | SRAM | SRAM1 112 KB | 맵 파일에서 변수 찾기. `pc`라면 MPU의 XN |
| 0x2001C000–0x2001FFFF | SRAM | SRAM2 16 KB | 위와 같음 |
| 0x20020000–0x21FFFFFF | SRAM | 비어 있음 | 배열·스택이 RAM 끝을 넘음, 더 큰 칩의 링커 스크립트 |
| 0x22000000–0x23FFFFFF | SRAM | bit-band alias | 4절의 식으로 원래 주소를 구해 다시 찾기 |
| 0x24000000–0x3FFFFFFF | SRAM | 비어 있음 | 깨진 포인터 |
| 0x40000000–0x41FFFFFF, 0x44000000–0x5FFFFFFF | Peripheral | 주변장치. GPIOA 0x40020000, USART1 0x40011000 | `pc`라면 깨진 함수 포인터. 데이터라면 없는 레지스터 주소 |
| 0x42000000–0x43FFFFFF | Peripheral | bit-band alias | 원래 주소로 되돌려 다시 찾기 |
| 0x60000000–0x9FFFFFFF | RAM | FSMC(Flexible Static Memory Controller)로 연결한 외부 메모리 | 켜지 않은 FSMC 뱅크에 접근(0x70000000부터인 뱅크 2~4는 리셋 뒤 꺼져 있음), 깨진 포인터 |
| 0xA0000000–0xDFFFFFFF | Device | FSMC 제어 레지스터(0xA0000000부터 4 KB) | 깨진 포인터 |
| 0xE0000000–0xE00FFFFF | PPB | NVIC, SysTick, SCB, MPU | 비특권 코드에서 접근, `pc`라면 깨진 함수 포인터 |
| 0xE0100000–0xFFFFFFFF | Vendor_SYS | 비어 있음 | 음수를 주소로 씀. `pc`가 0xFFFFFFFx나 0xFFFFFFEx라면 예외 복귀용 값(EXC_RETURN)으로 Thread 모드에서 점프함 |

처음의 0x20020000을 이 표로 찾아보겠습니다. CFSR이 0x8200이면 BFAR에서 온 데이터 주소입니다. 표에서는 SRAM2가 0x2001FFFF에서 끝난 바로 다음, 비어 있는 곳입니다. 함수 포인터가 깨져 이곳으로 점프했다면 주소는 BFAR이 아니라 `pc`에 있었을 것입니다. 그러니 `pc`의 명령이 어떤 배열이나 포인터로 이 주소를 만들었는지 보고, 링커 스크립트의 RAM 크기가 칩과 맞는지 확인합니다.

마지막 열은 확인할 순서를 줄여 줄 뿐입니다. 범인은 `pc`나 `lr`의 코드에서 찾습니다.

CCM은 이름표와 실제가 어긋나는 예입니다. 주소로는 Code 영역이라 아키텍처는 실행을 허용합니다. 하지만 STM32F407은 CCM을 CPU의 D-bus(데이터 버스)에만 연결했습니다(RM0090 2.3.1절). 명령을 가져오는 I-bus로는 닿지 않으므로 코드를 둘 수 없고, bus matrix 밖에 있어 DMA도 접근하지 못합니다(2.1절). 앞의 실행에서 `jump 0x10000000`이 성공한 것은 QEMU가 이 배선을 구분하지 않기 때문입니다.

## 링커 맵 파일과 맞춰 보기

SRAM 주소를 얻었다면 그 자리에 어떤 변수가 있는지가 다음 질문입니다. 링커는 스크립트에 적힌 대로 변수를 배치하고, 결과를 맵 파일에 남깁니다. 실험에 쓴 링커 스크립트입니다.

```text title="f407.ld"
ENTRY(Reset_Handler)
MEMORY
{
    FLASH (rx) : ORIGIN = 0x08000000, LENGTH = 1024K
    CCM   (rw) : ORIGIN = 0x10000000, LENGTH = 64K
    RAM   (rwx): ORIGIN = 0x20000000, LENGTH = 112K   /* SRAM1 */
    RAM2  (rw) : ORIGIN = 0x2001C000, LENGTH = 16K    /* SRAM2 */
}
_estack = ORIGIN(RAM) + LENGTH(RAM);
SECTIONS
{
    .isr_vector : { KEEP(*(.isr_vector)) } > FLASH
    .text       : { *(.text*) *(.rodata*) } > FLASH
    .data       : { _sdata = .; *(.data*) . = ALIGN(4); _edata = .; } > RAM AT > FLASH
    _sidata = LOADADDR(.data);
    .bss (NOLOAD)     : { _sbss = .; *(.bss*) *(COMMON) . = ALIGN(4); _ebss = .; } > RAM
    .ccm_bss (NOLOAD) : { *(.ccm_bss*) } > CCM
}
```

`-Wl,-Map=probe.map`으로 만든 맵 파일의 앞부분에는 스크립트의 `MEMORY`가 그대로 나옵니다. 위 표와 비교해 틀린 크기를 찾는 곳입니다.

```text title="probe.map (Memory Configuration)"
Name             Origin             Length             Attributes
FLASH            0x08000000         0x00100000         xr
CCM              0x10000000         0x00010000         rw
RAM              0x20000000         0x0001c000         xrw
RAM2             0x2001c000         0x00004000         rw
*default*        0x00000000         0xffffffff
```

뒤쪽에는 변수별 주소가 있습니다. 필요한 줄만 옮겼습니다.

```text title="probe.map (발췌)"
.data           0x20000000        0xc load address 0x08000534
 .data.code_ram
                0x20000000        0x4 probe.o
 .data.word     0x20000004        0x8 probe.o
.bss            0x2000000c       0x10 load address 0x08000540
 .bss.last      0x2000000c       0x10 fault.o
.ccm_bss        0x10000000        0x4
 .ccm_bss       0x10000000        0x4 probe.o
```

`ldrd`가 실패한 0x20000005를 여기서 찾으면 0x20000004부터 8바이트인 `word` 안입니다. 시작에서 1만큼 어긋난 주소라는 것까지 보입니다. `static` 변수까지 이름으로 나오는 것은 `-fdata-sections`로 빌드했기 때문입니다. 0x2000001C 이후의 주소라면 어떤 변수도 없는 곳이니 스택이거나 깨진 포인터입니다. `.data` 줄의 `load address`는 초깃값이 Flash에 저장된 위치입니다.

스크립트의 `rw`나 `rwx`는 링커가 섹션을 배치할 때만 쓰는 표시입니다. CPU의 실행 권한은 바꾸지 않습니다. 실행을 막는 것은 2절의 기본 규칙과 5절의 MPU입니다.

`startup.c`에는 `.ccm_bss`를 0으로 채우는 코드가 없습니다. CCM 변수를 쓴다면 startup에서 직접 초기화합니다. 스크립트 문법은 [3-04: 링커 스크립트 기초](/blog/embedded/modern-recipes/part3-04-linker-script-basics)에, 맵 파일로 메모리 사용량을 줄이는 법은 [ELF와 MAP 파일 분석](/blog/tools/debugging/embedded/chapter05-elf-map)에 있습니다.

## QEMU와 보드가 다른 곳

QEMU는 "영역의 규칙"은 잘 흉내 냅니다. 기본 맵의 XN과 MPU 권한 검사가 [ptw.c](https://gitlab.com/qemu-project/qemu/-/blob/v11.2.0/target/arm/ptw.c)에 구현되어 있습니다. 반면 버스의 동작과 칩의 배선은 다릅니다.

| 실험 | QEMU 11.2.0 | STM32F407 | 근거 |
| --- | --- | --- | --- |
| 0x70000000 읽기, 점프 | BusFault | 꺼진 뱅크에 접근하면 버스 오류가 난다고 적음. FSMC 클록까지 꺼져 있을 때의 동작은 적지 않음 | RM0090 36.3절, `FSMC_BCRx`의 `MBKEN` |
| 0x70000000에 쓰기 | 항상 `PRECISERR`와 주소 | 버스 오류가 나더라도 쓰기 버퍼를 거쳤다면 `IMPRECISERR`이고 주소가 남지 않음 | Cortex-M4 TRM 3.5절, DUI 0553A의 ACTLR `DISDEFWBUF` 설명 |
| 0x20020000 읽기 | BusFault | RM0090은 이 주소를 비어 있는 곳으로 두고, 접근하면 어떻게 되는지는 적지 않음 | RM0090 2.2절 |
| CCM으로 점프 | 실행됨 | 명령을 가져올 길이 없음 | RM0090 2.3.1절 |
| Flash에 그냥 쓰기 | fault 없이 지나감 | 쓰지 않고 `FLASH_SR`에 오류 비트를 남김 | RM0090 3장, Programming errors |
| GPIOA 읽기 | 항상 0. 모델이 없음 | 레지스터의 실제 값 | [stm32f405_soc.c](https://gitlab.com/qemu-project/qemu/-/blob/v11.2.0/hw/arm/stm32f405_soc.c#L280) |
| GPIOA + 1에서 `ldr` | 그냥 읽힘 | 결과를 예측할 수 없음. Cortex-M7이라면 `UNALIGNED` fault | ARMv7-M ARM A3.5.5절, Cortex-M7 TRM 5.5.6절 |

영역별 접근 속도도 QEMU로는 잴 수 없습니다. 이 글의 결과에서 보드로 가져갈 것은 CFSR 비트의 의미와 XN·MPU 판정이고, 버스 오류가 정말 나는지와 언제 나는지는 보드에서 확인해야 합니다.

## 자주 보는 함정

> ⚠️ BFAR 값을 유효 비트 없이 믿음

BFAR과 MMFAR은 유효 비트가 꺼져 있으면 의미 없는 값입니다. 출력 함수가 두 레지스터를 무조건 찍으면 예전 fault의 주소나 0을 원인으로 착각합니다. CFSR의 bit 15와 bit 7을 먼저 봅니다.

> ⚠️ DMA 버퍼를 캐시되는 영역에 그대로 둠

SRAM 영역의 기본값은 WBWA입니다. Cortex-M7처럼 데이터 캐시가 있는 코어에서는 DMA가 메모리에 쓴 새 값 대신 캐시에 남은 옛 값을 읽을 수 있습니다. 5절처럼 캐시하지 않는 region을 만들거나, 전송 전후에 캐시를 정리합니다. 순서는 [2-06](/blog/embedded/modern-recipes/part2-06-arm-cache)에 있습니다. MPU의 shareable 비트를 켠다고 DMA와 캐시를 맞춰 주는 하드웨어가 생기지는 않습니다.

> ⚠️ 스택을 `.bss` 바로 위에 둠

스택이 아래로 자라다 넘치면 `.bss`와 `.data`를 덮어씁니다. 멀쩡히 쓸 수 있는 SRAM이라 fault도 나지 않고, 증상은 엉뚱한 변수에서 나타납니다. 스택 아래에 MPU로 접근 금지 영역을 두면 넘치는 순간 잡힙니다([2-07](/blog/embedded/modern-recipes/part2-07-arm-mpu)).

> ⚠️ 0x00000000에 맞춰 링크함

주소 0에 무엇이 보이는지는 BOOT 핀과 `SYSCFG_MEMRMP` 레지스터가 정합니다. Flash, 시스템 메모리, SRAM1, FSMC 중 하나입니다(RM0090 Table 3). 링커 스크립트에는 Flash의 실제 주소 0x08000000을 씁니다.

## 정리

- 주소의 첫 자리가 영역을 알려 줍니다. 영역은 실행해도 되는지, 쓰기를 미뤄도 되는지, 어긋난 접근을 받아 주는지를 정합니다. 메모리가 정말 있는지는 칩 문서에서 봅니다.
- 문제의 주소는 데이터 버스 오류면 BFAR, MPU가 막은 데이터 접근이면 MMFAR, 실행 실패면 `pc`, 정렬 fault면 명령이 쓴 레지스터에 있습니다. BFAR과 MMFAR은 유효 비트가 1일 때만 믿습니다. `IMPRECISERR`면 주소가 남지 않습니다.
- 점프 실패가 `IACCVIOL`이면 규칙이 막은 것이고, `IBUSERR`면 규칙은 통과했지만 명령을 가져오지 못한 것입니다.
- 메모리 타입은 CPU의 접근 순서를, `volatile`은 컴파일러의 삭제와 병합을 다룹니다. 서로를 대신하지 못합니다.
- QEMU는 쓰기 버퍼와 칩의 배선을 흉내 내지 않습니다. 에뮬레이터에서 fault가 없었다는 사실은 보드의 안전을 뜻하지 않습니다.

다음 편에서는 **ARM 캐시**를 다룹니다. Cortex-M7의 캐시와 DMA가 함께 쓰는 버퍼를 어떻게 관리하는지 봅니다.

## 실험에 쓴 나머지 파일

<details>
<summary>startup.c, semi.h, fault.h</summary>

```c title="startup.c"
#include <stdint.h>
extern uint32_t _estack, _sdata, _edata, _sidata, _sbss, _ebss;
int main(void);
void HardFault_Handler(void);

void Reset_Handler(void)
{
    for (uint32_t *d = &_sdata, *s = &_sidata; d < &_edata;) *d++ = *s++;
    for (uint32_t *d = &_sbss; d < &_ebss;) *d++ = 0;
    main();
    for (;;) { }
}
__attribute__((section(".isr_vector"), used))
static void *const vectors[] = { &_estack, Reset_Handler, HardFault_Handler, HardFault_Handler };
```

```c title="semi.h"
#include <stdint.h>
static inline uint32_t semi(uint32_t op, const void *arg)
{
    register uint32_t r0 __asm("r0") = op;
    register const void *r1 __asm("r1") = arg;
    __asm volatile("bkpt 0xAB" : "+r"(r0) : "r"(r1) : "memory");
    return r0;
}
static inline void puts0(const char *s) { semi(0x04, s); }
static inline void hex(uint32_t v)
{
    char b[11] = "0x00000000";
    for (int i = 9; i > 1; i--, v >>= 4) b[i] = "0123456789abcdef"[v & 15];
    puts0(b);
}
static inline void sys_exit(void) { semi(0x18, (void *)0x20026u); }
```

```c title="fault.h"
struct fault { uint32_t cfsr, mmfar, bfar, pc; };
extern volatile struct fault last;
```

</details>

## 관련 항목

- [2-04: Cortex-M4 예외 처리](/blog/embedded/modern-recipes/part2-04-cortex-m-exceptions) — fault가 났을 때 스택에 레지스터가 저장되는 과정
- [2-06: Cortex-M7 캐시와 DMA](/blog/embedded/modern-recipes/part2-06-arm-cache) — DMA 버퍼의 캐시 정리 순서
- [2-07: Cortex-M4 MPU 활용](/blog/embedded/modern-recipes/part2-07-arm-mpu) — 스택 끝을 넘는 순간 잡는 방법
- [3-04: 링커 스크립트 기초](/blog/embedded/modern-recipes/part3-04-linker-script-basics) — `MEMORY`와 `SECTIONS` 문법
- [8-02: 메모리 정렬](/blog/embedded/modern-recipes/part8-02-memory-alignment) — `UNALIGNED` fault의 원인과 고치는 법
- [10-04: Cortex-M 하드폴트 분석](/blog/embedded/modern-recipes/part10-04-hardfault-analysis) — CFSR 전체 비트와 제품용 핸들러
