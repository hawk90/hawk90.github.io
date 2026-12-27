---
title: "임베디드 메모리 레이아웃 — .text·.rodata·.data·.bss·.heap·.stack"
slug: "embedded/modern-recipes/part3-08-memory-layout"
date: 2026-04-12T09:30:00
description: "전역 버퍼를 추가했더니 상관없는 보정값이 깨지는 펌웨어로, 변수가 놓이는 section과 heap·stack 사이의 여유를 계산하고 stack이 넘칠 때 바로 멈추게 배치합니다."
series: "Modern Embedded Recipes"
seriesOrder: 30
tags: [recipes, toolchain, memory]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **링크가 성공했다는 것은 예약한 크기가 RAM에 들어간다는 뜻일 뿐, stack이 그 안에 머문다는 뜻이 아닙니다.** 함수 호출이 예약보다 깊어지면 stack은 바로 아래에 놓인 데이터를 덮습니다. 무엇이 아래에 놓이는지는 링커 스크립트가 정합니다.

## 어떤 상황에서 쓰나

센서 값을 모아 플래시에 쓰는 로거가 몇 달째 잘 돌고 있습니다. 여기에 파형을 담을 124 KB짜리 전역 버퍼를 하나 추가했습니다. 링크는 통과했고 경고도 없습니다. 그런데 로그를 한 번 쓰고 나면 보정값의 뒤쪽 14개가 바뀝니다. 새 버퍼는 보정값을 건드리지 않습니다.

이 글은 이 펌웨어를 끝까지 따라가며 세 가지를 답합니다.

- 변수 하나를 선언하면 RAM과 Flash 중 어디를 얼마나 차지하는가
- heap과 stack에 남은 자리가 충분한지 실행 전에 어떻게 계산하는가
- stack이 넘치면 데이터가 조용히 깨지는 대신 그 자리에서 멈추게 할 수 있는가

[3-04](/blog/embedded/modern-recipes/part3-04-linker-script-basics)의 `MEMORY`·`SECTIONS` 문법과 [3-06](/blog/embedded/modern-recipes/part3-06-startup-code)의 startup이 하는 일은 안다고 가정합니다. 대상은 RAM이 0x20000000부터 128 KB인 STM32F407(Cortex-M4)입니다. 코드는 arm-none-eabi-gcc 16.2.0으로 컴파일하고 링크했습니다. section 주소와 함수별 stack 크기는 도구의 출력이고, stack이 실행 중 어디까지 내려가는지는 그 값으로 **계산**했습니다. 보드에서 실행한 결과는 아닙니다. QEMU에서 실행한 결과는 그 자리에 따로 적습니다.

## 변수는 어느 section으로 가나

`logger.c`는 수신 버퍼의 값을 압축해 플래시 한 page를 채웁니다. 플래시에 쓰는 동작은 변수 하나에 대입하는 것으로 줄였습니다.

```c title="logger.c"
#include <stddef.h>
#include <stdint.h>
void *malloc_simple(size_t size);

uint32_t sample_period_ms = 100;             /* has an initial value */
static volatile uint8_t rx_ring[2048];       /* starts as zero */
const uint8_t page_header[8] = "LOG v1\n";   /* never written */
#if CAPTURE_KB
static volatile uint8_t capture[CAPTURE_KB * 1024];
#endif
float *calibration;                          /* points into the heap */
volatile uint8_t flash_port;

__attribute__((noinline, noclone))
static size_t pack(uint8_t *out, size_t room) {
    int16_t delta[256];                      /* 512 bytes of work space */
    size_t n = 0;
    for (size_t i = 0; i < 256; i++)
        delta[i] = (int16_t)(rx_ring[2 * i] - rx_ring[2 * i + 1]);
    for (size_t i = 0; i < 256 && n < room; i++)
        if (delta[i]) out[n++] = (uint8_t)delta[i];
    return n;
}

__attribute__((noinline)) void flush_log(void) {
    uint8_t page[1024];                      /* one flash page */
    const size_t head = sizeof page_header;
    for (size_t i = 0; i < head; i++) page[i] = page_header[i];
    size_t n = head + pack(page + head, sizeof page - head);
    for (size_t i = 0; i < n; i++) flash_port = page[i];
}

int main(void) {
    calibration = malloc_simple(128 * sizeof *calibration);   /* 512 bytes */
    for (;;) {
#if CAPTURE_KB
        capture[0] = rx_ring[0];
#endif
        flush_log();
    }
}
```

보정값 128개는 heap에서 받습니다. `heap.c`의 할당 함수는 앞에서부터 잘라 주기만 하고 `free`는 없습니다. 자리가 모자라면 `NULL`을 돌려주고 상태를 바꾸지 않습니다.

```c
#include <stddef.h>
#include <stdint.h>
extern unsigned char _sheap[], _eheap[];
static uintptr_t heap_ptr;

void *malloc_simple(size_t size) {
    const size_t align = _Alignof(max_align_t);
    uintptr_t base = (uintptr_t)_sheap, limit = (uintptr_t)_eheap;
    uintptr_t current = heap_ptr ? heap_ptr : base;
    if (!size || current > limit || size > SIZE_MAX - (align - 1)) return NULL;
    size_t padded = (size + align - 1) / align * align;
    if (padded > limit - current) return NULL;
    heap_ptr = current + padded;
    return (void *)current;
}
```

실행 흐름이 하나일 때만 쓰는 예제입니다. 인터럽트나 여러 task가 함께 부르면 `heap_ptr`가 꼬입니다. `_sheap`과 `_eheap`은 heap의 시작과 끝이고, 아래 링커 스크립트가 정합니다.

`arm-none-eabi-nm -nS`는 변수의 주소와 크기, 그리고 놓인 section을 글자로 보여 줍니다. 버퍼를 추가한 펌웨어에서 변수 줄만 뽑았습니다.

```text
08000174 00000008 R page_header
20000000 00000004 D sample_period_ms
20000004 00000004 b heap_ptr
20000008 00000800 b rx_ring
20000808 00000001 B flash_port
2000080c 00000004 B calibration
20000810 0001f000 b capture
```

| 선언 | section | `nm` 글자 | Flash | RAM |
| --- | --- | --- | --- | --- |
| 함수 | `.text` | `T`, `t` | 차지함 | — |
| `const` 전역 | `.rodata` | `R`, `r` | 차지함 | — |
| 0이 아닌 초기값이 있는 전역·`static` | `.data` | `D`, `d` | 초기값만큼 | 차지함 |
| 초기값이 없거나 0인 전역·`static` | `.bss` | `B`, `b` | — | 차지함 |
| `malloc`으로 받은 메모리 | heap | 나오지 않음 | — | 예약만큼 |
| 지역 변수 | stack(또는 레지스터) | 나오지 않음 | — | 부르는 동안만 |

소문자는 `static`처럼 파일 밖에서 보이지 않는 이름입니다. `calibration`이라는 포인터 4 byte는 `.bss`에 있지만 그것이 가리키는 512 byte는 heap에 있으므로 `nm`에 나오지 않습니다.

**초기값을 주느냐에 따라 section이 바뀝니다.** `heap_ptr`는 초기값이 없어 `b`입니다. 이것을 `static unsigned char *heap_ptr = _sheap;`으로 쓰면 시작 주소를 Flash에 저장해 두었다가 복사해야 하므로 `d`가 됩니다. 4 byte라면 상관없지만 큰 배열에서는 차이가 큽니다. `rx_ring[2048]`에 `= {0xff}`를 붙이고 버퍼 추가 전 펌웨어의 크기를 비교했습니다.

```text
   text	   data	    bss	    dec	    hex	filename
    372	      4	   2572	   2948	    b84	logger-0.elf
    368	   2052	    524	   2944	    b80	logger-init.elf
```

첫 byte 하나에만 값을 줬는데 2,048 byte 전체가 `.bss`에서 `.data`로 옮겨 갔습니다. 이 배열의 초기값 2,048 byte는 Flash에도 들어갑니다. Flash에 저장할 크기는 `text + data`, 링크할 때 정해지는 RAM은 `data + bss`로 읽습니다. 이 출력의 `bss`에는 아래에서 예약할 heap 512 byte도 들어 있습니다. 시작 값이 필요하면 큰 배열은 초기값 대신 `main`에서 채우는 편이 Flash를 아낍니다.

## heap과 stack은 자리만 잡아 둡니다

컴파일러가 만든 section과 달리 heap과 stack은 내용이 없습니다. 링커 스크립트가 주소만 정해 줍니다. 아래 `top.ld`는 ST의 스크립트처럼 stack을 RAM 맨 위에 두고, `.bss` 바로 위에 heap을 둡니다. 볼 곳은 끝의 `.heap`과 `ASSERT`입니다. `NOLOAD`는 실행 파일에 담을 내용이 없는 영역이라는 표시입니다.

```text
ENTRY(Reset_Handler)
MEMORY
{
    FLASH (rx)  : ORIGIN = 0x08000000, LENGTH = 1024K
    RAM   (rwx) : ORIGIN = 0x20000000, LENGTH = 128K
}
_Min_Heap_Size  = 0x200;        /* 512 bytes */
_Min_Stack_Size = 0x400;        /* 1 KB */

SECTIONS
{
    .isr_vector : { KEEP(*(.isr_vector)) } > FLASH
    .text   : { *(.text*)   . = ALIGN(4); } > FLASH
    .rodata : { *(.rodata*) . = ALIGN(4); } > FLASH
    .data   : { . = ALIGN(4); _sdata = .; *(.data*) . = ALIGN(4); _edata = .; } > RAM AT > FLASH
    _sidata = LOADADDR(.data);
    .bss    : { . = ALIGN(4); _sbss = .; *(.bss*) *(COMMON) . = ALIGN(4); _ebss = .; } > RAM

    .heap (NOLOAD) :
    {
        . = ALIGN(8);
        _sheap = .;
        . = . + _Min_Heap_Size;
        _eheap = .;
    } > RAM

    _estack = ORIGIN(RAM) + LENGTH(RAM);
    ASSERT(_eheap + _Min_Stack_Size <= _estack, "not enough RAM for heap and stack")
}
```

`_estack`은 0x20020000으로, RAM의 마지막 byte보다 하나 뒤입니다. Cortex-M은 push할 때 stack pointer(SP)를 먼저 줄이고 그 자리에 쓰므로([Cortex-M4 Generic User Guide](https://developer.arm.com/documentation/dui0553/a/) 2.1.2절) 첫 word는 0x2001FFFC에 들어갑니다. 코어는 reset 때 vector table의 첫 word에서 이 값을 읽어 SP에 넣습니다. 나머지 준비는 `startup.c`가 합니다.

```c title="startup.c"
#include <stdint.h>
extern uint32_t _estack, _sidata, _sdata, _edata, _sbss, _ebss;
int main(void);
void Reset_Handler(void);
void HardFault_Handler(void);

__attribute__((section(".isr_vector"), used))
const void *const vectors[16] = { &_estack, Reset_Handler, 0, HardFault_Handler };

void Reset_Handler(void) {
    for (uint32_t *src = &_sidata, *dst = &_sdata; dst < &_edata;) *dst++ = *src++;
    for (uint32_t *p = &_sbss; p < &_ebss;) *p++ = 0;
    main();
    for (;;) {}
}

__attribute__((weak)) void HardFault_Handler(void) { for (;;) {} }
```

`CAPTURE_KB`를 바꿔 버퍼가 없는 펌웨어, 124 KB, 125 KB를 차례로 만듭니다.

```bash
F=(-mcpu=cortex-m4 -mthumb -Os -ffreestanding -fno-builtin -Wall -Wextra)
for kb in 0 124 125; do
  arm-none-eabi-gcc "${F[@]}" -DCAPTURE_KB=$kb -nostdlib -T top.ld \
      -Wl,--print-memory-usage startup.c heap.c logger.c -o logger-$kb.elf
done
```

```text
Memory region         Used Size  Region Size  %age Used
           FLASH:         376 B         1 MB      0.04%
             RAM:        2576 B       128 KB      1.97%
Memory region         Used Size  Region Size  %age Used
           FLASH:         384 B         1 MB      0.04%
             RAM:      129552 B       128 KB     98.84%
ld: not enough RAM for heap and stack
Memory region         Used Size  Region Size  %age Used
           FLASH:         384 B         1 MB      0.04%
             RAM:      130576 B       128 KB     99.62%
collect2: error: ld returned 1 exit status
```

125 KB는 `ASSERT`가 막았고 124 KB는 통과했습니다. 여기까지 보면 124 KB는 안전해 보입니다. 하지만 이 검사가 비교한 것은 heap의 끝에 `_Min_Stack_Size` 1 KB를 더한 주소입니다. **1 KB는 스크립트를 쓴 사람이 적은 숫자이고, 코드가 실제로 쓰는 양과는 아무 관계가 없습니다.** STM32CubeF4 v1.27.1의 [STM32F407 예제 스크립트](https://github.com/STMicroelectronics/STM32CubeF4/blob/v1.27.1/Projects/STM32F4-Discovery/Templates/SW4STM32/STM32F4-Discovery/STM32F407VGTx_FLASH.ld)에도 heap 0x200, stack 0x400이 적혀 있고, 주석은 이 자리를 RAM이 충분히 남았는지 확인하는 용도라고 설명합니다.

`--print-memory-usage`의 98.84%에도 stack은 들어 있지 않습니다. stack은 section이 아니라 `_estack`이라는 주소 하나뿐이기 때문입니다. 남은 1.16%가 stack의 자리입니다.

## 필요한 stack을 계산합니다

`-fstack-usage`를 주면 GCC가 함수마다 쓰는 stack의 크기를 `.su` 파일에 적습니다. 끝의 `static`은 크기가 실행 중에 변하지 않는다는 뜻입니다.

```bash
for f in startup heap logger; do
  arm-none-eabi-gcc "${F[@]}" -DCAPTURE_KB=124 -fstack-usage -c $f.c -o $f.o
done
cat startup.su heap.su logger.su
```

```text
startup.c:17:28:HardFault_Handler	0	static
startup.c:10:6:Reset_Handler	8	static
heap.c:6:7:malloc_simple	0	static
logger.c:15:15:pack	528	static
logger.c:25:32:flush_log	1032	static
logger.c:33:5:main	8	static
```

동시에 살아 있는 함수만 더합니다. `pack()`이 도는 동안에는 자기를 부른 함수들의 자리도 그대로 남아 있습니다.

| 호출 경로 | 함수가 쓰는 크기 | 누적 | 그때의 SP |
| --- | ---: | ---: | --- |
| `Reset_Handler` | 8 | 8 | 0x2001FFF8 |
| → `main` | 8 | 16 | 0x2001FFF0 |
| → `flush_log` | 1,032 | 1,048 | 0x2001FBE8 |
| → `pack` | 528 | 1,576 | 0x2001F9D8 |

`malloc_simple()`은 `flush_log()`보다 먼저 끝나므로 더하지 않습니다. 이 펌웨어에 필요한 stack은 적어도 1,576 byte입니다. 예약한 1,024 byte로는 모자랍니다.

실제로 쓸 수 있는 자리는 예약이 아니라 `_estack - _eheap`입니다. 두 주소는 `arm-none-eabi-nm logger-124.elf | grep -E '_eheap|_estack'`으로 봅니다.

| | `_eheap` | stack이 쓸 수 있는 자리 | 필요한 양 | 결과 |
| --- | --- | ---: | ---: | --- |
| 버퍼 없음 | 0x20000A10 | 128,496 | 1,576 | 남음 |
| 124 KB 추가 | 0x2001FA10 | 1,520 | 1,576 | **56 byte 넘침** |

처음 펌웨어도 예약을 이미 넘기고 있었습니다. heap과 stack 사이에 빈 공간이 커서 드러나지 않았을 뿐입니다. 새 버퍼가 그 공간을 가져가자 숨어 있던 문제가 나타났습니다.

깨지는 곳도 계산으로 나옵니다. `pack()`의 가장 낮은 SP에는 `delta[0]`이 놓이고, 0x2001F9D8부터 0x2001FA0F까지 56 byte가 heap의 끝과 겹칩니다. `calibration`은 heap 512 byte를 모두 쓰므로 4 byte짜리 `float`의 마지막 14개, 곧 `calibration[114]`부터 `calibration[127]`까지가 `delta` 값으로 바뀝니다. 처음에 본 증상입니다.

인터럽트가 들어오면 더 필요합니다. 코어가 레지스터 8개(32 byte)를 같은 stack에 쌓고 그 위에서 handler가 돕니다. 부동소수점 레지스터까지 쌓으면 S0~S15와 FPSCR이 더해져 104 byte입니다(같은 문서 2.3.7절). `.su`에 나오지 않는 것도 있습니다. 미리 빌드된 라이브러리와 어셈블리 함수는 `.su`가 없고, 재귀 함수와 함수 포인터로 부르는 함수는 몇 번, 무엇을 부르는지 알 수 없습니다. 그래서 [8-09](/blog/embedded/modern-recipes/part8-09-stack-analysis)처럼 stack을 미리 채워 두고 실제로 덮인 범위를 함께 봅니다.

## 넘치면 멈추는 배치로 바꿉니다

stack의 크기를 고치는 것과 별개로, 다음에 또 넘쳤을 때 알아채는 방법이 필요합니다. 지금 배치에서는 stack 아래에 정상적으로 쓸 수 있는 RAM이 있습니다. 코어가 보기에 heap을 덮는 쓰기는 평범한 쓰기입니다.

이 점은 다른 시험 펌웨어로 확인했습니다. heap 바로 위에 4 KB stack을 두고, 72 byte씩 쓰는 재귀 함수 `burn()`을 62번 불러 4,464 byte를 쌓았습니다. STM32F405를 흉내 내는 QEMU 11.1.3 `netduinoplus2`에서 heap의 값이 바뀌었지만 fault는 없었고 프로그램은 정상으로 끝났습니다.

```text
heap buf words changed by burn(62) = 0x00000005
```

stack을 RAM 맨 아래에 놓으면 달라집니다. 넘친 stack이 가는 곳은 0x20000000보다 낮은 주소이고, 그 주소가 쓰기를 오류로 돌려주는 칩이라면 넘치는 순간 fault가 납니다. 칩마다 다르므로 먼저 확인해야 합니다. Rust 임베디드에서 쓰는 링커 도구 [flip-link](https://github.com/knurling-rs/flip-link)가 이 방법을 씁니다. C에서는 링커 스크립트의 순서만 바꾸면 됩니다.

![RAM 배치 세 가지. 버퍼 추가 전에는 stack과 heap 사이가 비어 있고, 124 KB 버퍼를 추가하면 stack 56 byte가 heap 끝과 겹침. stack을 RAM 맨 아래에 두면 넘친 부분이 0x20000000 아래로 나가고, 그 쓰기를 오류로 돌려주는 칩에서는 HardFault가 남](/images/blog/modern-recipes/diagrams/part3-08-ram-layouts.svg)

왼쪽 둘은 같은 `top.ld`이고 오른쪽이 새 배치입니다. 빨간 부분이 자기 자리를 벗어난 stack입니다. 칸의 높이는 실제 비율이 아닙니다.

### 먼저 칩이 오류를 내는지 확인합니다

시험용 펌웨어에서 다음 두 줄을 한 번 실행합니다. HardFault로 가면 이 배치를 쓸 수 있습니다. 가지 않으면 배치를 바꿔도 넘침이 조용히 지나갑니다.

```c
*(volatile uint32_t *)(0x20000000 - 4) = 0;   /* just below RAM */
__asm volatile("dsb");                        /* wait for the write to finish */
```

STM32F407의 메모리 표에서 0x20000000 아래로 처음 만나는 것은 0x1FFFC00F에서 끝나는 option byte입니다(RM0090 Rev 23, Table 5). 그 사이는 비어 있지만, 빈 주소에 쓰면 오류가 난다고 적은 곳은 찾지 못했습니다. 그래서 이 시험을 건너뛸 수 없습니다.

NXP MK64F12는 시험할 것도 없이 쓸 수 없습니다. [링커 스크립트](https://github.com/nxp-mcuxpresso/mcux-sdk/blob/MCUX_2.16.100/devices/MK64F12/gcc/MK64FN1M0xxx12_flash.ld)에서 보듯 RAM이 0x1FFF0000부터 0x20000000을 지나 이어집니다. 0x20000000에 stack을 놓으면 넘친 값이 아래쪽 RAM에 그대로 써집니다.

### 링커 스크립트를 고칩니다

`top.ld`를 `bottom.ld`로 복사해 네 곳을 고칩니다. `_Min_Stack_Size` 줄을 `_Stack_Size = 0x400;`으로 바꾸고, 끝의 `_estack`과 `ASSERT` 두 줄을 지우고, `.data` 앞에 다음 section을 넣습니다.

```text
    .stack (NOLOAD) :
    {
        _sstack = .;
        . = . + _Stack_Size;
        _estack = .;
    } > RAM
```

`ASSERT`는 더 필요 없습니다. 이제 stack도 크기가 있는 section이라 모자라면 링커가 RAM이 넘친다고 알려 줍니다. 이름에서 `Min`을 뺀 이유도 같습니다. **이 배치에서는 적은 크기가 곧 한도입니다.** 남는 RAM이 있어도 stack이 가져가지 못합니다.

크기를 1 KB로 두면 링크는 되지만 `flush_log()`까지 누적 1,048 byte라서 `pack()`을 부르기도 전에 SP가 0x20000000보다 24 byte 아래인 0x1FFFFFE8로 내려갑니다. `page[0]`을 쓰는 순간이 곧 RAM 밖에 쓰는 순간입니다. 위 시험을 통과한 칩이라면 로그를 처음 쓸 때 멈추므로 개발 중에 발견합니다. 크기를 2 KB(`0x800`)로 올려 124 KB 버퍼와 함께 다시 링크했습니다.

```text
ld: b2.elf section `.bss' will not fit in region `RAM'
ld: region `RAM' overflowed by 528 bytes
collect2: error: ld returned 1 exit status
```

이번에는 링커가 정확한 답을 줍니다. 필요한 stack을 확보하려면 528 byte를 다른 데서 줄여야 합니다. 파형 버퍼를 123 KB로 줄이면 링크되고, stack에는 472 byte가 인터럽트 몫으로 남습니다.

### handler는 SP부터 되돌립니다

Cortex-M4는 reset 뒤 BusFault handler를 켜지 않은 상태라서 이 오류가 HardFault로 올라갑니다. 이때 코어는 이미 RAM 밖을 가리키는 SP에 레지스터를 쌓으려다 또 실패합니다. 그래도 handler는 시작합니다([Armv7-M Architecture Reference Manual](https://developer.arm.com/documentation/ddi0403/ee/) DDI 0403E.e B1.5의 "Derived exceptions on exception entry"). 평범한 C 함수로 만든 handler는 여기서 push를 하다가 또 RAM 밖에 씁니다.

그 결과는 오류가 보고되는 방식에 따라 다릅니다(같은 문서 B1.5의 lockup 설명). 쓰는 명령에서 바로 보고되면(precise) 코어는 lockup 상태로 멈춥니다. 나중에 보고되면(imprecise) lockup 없이 대기 상태로만 남고, handler는 저장되지 않은 값을 stack에서 다시 읽으며 계속 돕니다. 어느 쪽이든 원인을 기록할 수 없습니다.

그래서 stack을 쓰지 않는 어셈블리로 SP를 먼저 RAM 안으로 돌려놓습니다. 코드의 `msp`는 MSP(Main Stack Pointer)로, 이 글의 `main`과 모든 handler가 함께 쓰는 SP입니다.

```c title="fault.c"
#include <stdint.h>
extern uint32_t _sstack;
volatile uint32_t fault_sp;
volatile uint32_t stack_overflowed;

__attribute__((used)) void fault_main(uint32_t old_sp) {
    fault_sp = old_sp;
    stack_overflowed = old_sp < (uint32_t)&_sstack;
    for (;;) {}                                /* read both with a debugger */
}

__attribute__((naked)) void HardFault_Handler(void) {
    __asm volatile("mrs r0, msp        \n"     /* where the stack had got to */
                   "ldr r1, =_estack   \n"
                   "msr msp, r1        \n"     /* back inside RAM before any push */
                   "b   fault_main     \n");
}
```

쌓기에 실패해도 SP는 그만큼 내려가 있으므로(Generic User Guide 4.3.10절의 `STKERR`) `old_sp`가 `_sstack`보다 작으면 stack이 넘친 것입니다. 다른 원인으로 난 HardFault와 이 값으로 구분합니다. 넘친 함수로 돌아갈 수는 없으니 제품에서는 값을 기록한 뒤 reset합니다. 빌드할 때는 `-T bottom.ld`로 바꾸고 `fault.c`를 함께 넣습니다. `startup.c`의 `HardFault_Handler`는 `weak`라서 이 함수가 대신 들어갑니다.

## 어떤 방법을 고를까

| 상황 | 할 일 |
| --- | --- |
| 벤더 스크립트를 그대로 써야 함 | `_Min_Stack_Size`를 `.su`로 계산한 값에 인터럽트 몫을 더해 고침. 넘쳐도 알려 주지 않는 것은 그대로임 |
| 스크립트를 고칠 수 있고 RAM 바로 아래에 쓰면 HardFault가 남 | stack을 RAM 맨 아래로 옮기고 HardFault handler에서 SP를 되돌림 |
| RAM 아래에 써도 오류가 없거나 배치를 못 바꿈 | stack 바닥에 MPU guard를 둠([2-07](/blog/embedded/modern-recipes/part2-07-arm-mpu)). `main`의 stack은 PSP(Process Stack Pointer)로 옮겨 handler와 나누고, guard는 가장 큰 함수의 stack 크기보다 크게 잡음. 시작 주소는 guard 크기의 배수 |
| Cortex-M33 같은 Armv8-M Mainline | stack 한계 레지스터 `MSPLIM`에 바닥 주소를 넣음([Embedded Debugging 5장](/blog/tools/debugging/embedded/chapter05-elf-map)) |
| RTOS를 씀 | 아래 설명처럼 task stack은 따로 확인함 |

RTOS에서는 이 글의 계산이 `main`과 인터럽트가 쓰는 stack에만 맞습니다. FreeRTOS V11.2.0의 `xTaskCreate()`는 task마다 stack을 RTOS heap에서 받고(`tasks.c`의 `pvPortMallocStack`), `heap_4`의 heap은 `ucHeap`이라는 전역 배열이라 `.bss`에 들어 있습니다. task stack이 넘치면 옆 task의 메모리를 덮으므로 배치를 바꿔도 잡히지 않습니다. [PRTOS 4-06](/blog/embedded/rtos/practical-internals/part4-06-stack-overflow)이 이 경우를 다룹니다.

이미 값이 깨지는 펌웨어를 받았다면 다음 순서로 봅니다.

1. `nm -n`에서 깨진 변수의 주소를 찾습니다. heap 안이거나 `.bss`의 끝에 가까우면 stack을 의심합니다.
2. `_estack - _eheap`으로 실제 여유를 구합니다.
3. 의심하는 동작의 호출 경로를 따라 `.su` 값을 더합니다. 여유보다 크면 찾은 것입니다.
4. 여유보다 작으면 8-09의 방법으로 실제로 덮인 범위를 재고, 그래도 아니면 [10-08](/blog/embedded/modern-recipes/part10-08-memory-corruption)에서 다른 원인을 찾습니다.

## 자주 보는 함정

> ⚠️ 큰 지역 배열

이 글의 원인도 `page[1024]`와 `delta[256]`이었습니다. `-Wstack-usage=1024`를 켜면 함수 하나가 기준을 넘을 때 컴파일러가 알려 줍니다.

```text
logger.c: In function 'flush_log':
logger.c:25:32: warning: stack usage is 1032 bytes [-Wstack-usage=]
   25 | __attribute__((noinline)) void flush_log(void) {
      |                                ^~~~~~~~~
```

`static`으로 바꾸면 `.bss`로 가서 링커가 크기를 검사합니다. 대신 그 함수를 인터럽트와 `main`이 함께 부르면 같은 배열을 나눠 쓰게 됩니다. 이 경고는 함수 하나만 보므로 작은 함수가 여러 겹 쌓이는 경우는 위의 표처럼 더해야 합니다.

> ⚠️ `malloc`의 한도가 `_Min_Heap_Size`라고 생각함

`malloc_simple()`은 `_eheap`에서 멈추지만 newlib의 `malloc()`은 `_sbrk()`가 허락하는 만큼 자랍니다. 상한을 검사하지 않는 `_sbrk()`를 쓰면 반대로 heap이 stack을 덮습니다. 상한이 있는 구현은 [3-07](/blog/embedded/modern-recipes/part3-07-c-runtime)에 있습니다. 어떤 할당기를 쓸지, 조각난 빈 공간(fragmentation)을 어떻게 피할지는 [8-01](/blog/embedded/modern-recipes/part8-01-dynamic-memory)에서 다룹니다.

> ⚠️ heap을 `_end`에서 바로 시작함

많은 스크립트가 `.bss` 끝에 `_end`나 `end`를 정의합니다. `.bss`는 4 byte 단위로 끝날 수 있어서 이 주소가 8의 배수라는 보장이 없습니다. `double`이나 8 byte 정렬이 필요한 구조체를 담으려면 `top.ld`의 `_sheap`처럼 `ALIGN(8)` 뒤의 주소를 씁니다.

> ⚠️ 한 번에 크게 뛰어넘는 함수

stack을 맨 아래에 두어도 SP를 수십 KB 내린 뒤 먼 곳부터 쓰면 빈 구간을 지나 다른 메모리에 닿을 수 있습니다. MPU guard도 같은 한계가 있습니다. 큰 지역 배열을 먼저 없애야 하는 이유입니다.

## 정리

- 초기값이 있으면 `.data`로 가서 Flash와 RAM을 모두 쓰고, 없으면 `.bss`로 가서 RAM만 씁니다.
- 링커 스크립트의 stack 크기는 자리가 남는지 보는 검사값입니다. 필요한 양은 `.su`를 호출 경로대로 더해 구합니다.
- 실제 여유는 `_estack - _eheap`입니다. 전역 변수를 추가하면 이 값이 줄어듭니다.
- stack을 RAM 맨 아래에 두면 넘칠 때 데이터가 깨지는 대신 HardFault가 납니다. RAM 바로 아래에 쓰면 오류가 나는 칩에서만 통하므로 보드에서 먼저 시험합니다.

다음 편에서는 **컴파일러 최적화**를 다룹니다. 같은 코드가 `-O0`과 `-Os`에서 어떻게 달라지는지 봅니다. 최적화 수준이 바뀌면 이 글에서 더한 함수별 stack 크기도 바뀝니다.

## 관련 항목

- [3-04: 링커 스크립트 기초](/blog/embedded/modern-recipes/part3-04-linker-script-basics) — `top.ld`에 쓴 문법과 `.data`의 저장 위치
- [3-10: 맵 파일 분석](/blog/embedded/modern-recipes/part3-10-map-file-analysis) — RAM을 차지한 변수가 어느 파일에서 왔는지 찾는 방법
- [8-09: Cortex-M3 스택 분석](/blog/embedded/modern-recipes/part8-09-stack-analysis) — 계산한 stack 크기를 실행 결과와 맞춰 보는 방법
- [2-07: ARM MPU](/blog/embedded/modern-recipes/part2-07-arm-mpu) — 배치를 바꿀 수 없을 때 쓰는 stack guard
