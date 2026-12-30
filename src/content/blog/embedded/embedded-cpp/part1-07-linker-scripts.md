---
title: "임베디드 C++ 링커 스크립트 — vtable·정적 객체 배치 추적"
slug: "embedded/embedded-cpp/part1-07-linker-scripts"
date: 2026-04-28T09:07:00
description: "생성자에 constexpr을 붙였더니 CCM에 둔 객체가 쓰레기 값으로 시작했습니다. C++ 객체의 저장 공간·초깃값·vtable이 각각 어느 메모리에 놓이는지 ELF에서 읽고, 섹션을 고르는 기준과 빌드 때 잡는 검사를 만듭니다."
series: "Embedded C++ for Real Systems"
seriesOrder: 7
tags: [cpp, embedded, linker-script, sections, memory, init-array, vector-table]
type: tech
topics: ["embedded"]
---

## 한 줄 요약

> **객체를 어느 메모리에 둘지는 섹션 이름이 정하지만, 거기에 초깃값이 들어가는지는 생성자가 정합니다.** 생성자가 컴파일할 때 끝나는 객체를 초깃값을 버리는 섹션에 두면, 링크는 성공하고 객체는 쓰레기 값으로 시작합니다.

## 어떤 문제를 푸는가

STM32F407 펌웨어의 SRAM이 모자라서 객체 하나를 CCM(Core Coupled Memory, `0x10000000`에 따로 있는 64 KB RAM)으로 옮겼습니다. ADC 값을 나누는 `Scale` 객체입니다.

```cpp title="scale.h"
#pragma once
#ifndef CTOR
#define CTOR constexpr
#endif

struct Stage {
    virtual int apply(int raw) const = 0;
};

class Scale : public Stage {
public:
    CTOR explicit Scale(int divisor) : divisor_(divisor) {}
    int apply(int raw) const override { return raw / divisor_; }
private:
    int divisor_;
};
```

```cpp title="main.cpp"
#include "scale.h"

int read_trim();                                        // known only at run time

__attribute__((section(".ccmram"))) Scale adc_scale(8);
Scale dac_scale(4);
const Scale ref_scale(2);
const Scale trim_scale(read_trim());

volatile int trim_register = 5;                         // stands in for a hardware register
int read_trim() { return trim_register; }

volatile int results[4];
__attribute__((noipa)) int run(const Stage& stage) { return stage.apply(80); }

int main() {
    results[0] = run(adc_scale);
    results[1] = run(dac_scale);
    results[2] = run(ref_scale);
    results[3] = run(trim_scale);
}
```

처음에는 생성자에 `constexpr`이 없었고 잘 돌았습니다. 그러다 [Part 1-06](/blog/embedded/embedded-cpp/part1-06-startup-code#순서에-기대지-않게-고치기)의 조언대로 생성자에 `constexpr`을 붙여 부팅 때 실행할 코드를 줄였습니다. `-DCTOR=`로 빌드한 `old.elf`가 `constexpr`을 붙이기 전이고, 옵션 없이 빌드한 `new.elf`가 붙인 뒤입니다. RAM을 `0xA5`로 채워 놓고 부팅한 결과입니다.

```text
$ ./link.sh old.elf memory.ld startup.cpp -DCTOR= && python3 run.py old.elf
results: 10 20 40 16
$ ./link.sh new.elf memory.ld startup.cpp && python3 run.py new.elf
stopped: Invalid memory read (UC_ERR_READ_UNMAPPED)  pc=080000ac lr=080000bb r0=10000000 r3=a5a5a5a5
results: 0 0 0 0
```

컴파일러도 링커도 아무 말이 없었는데 첫 가상 함수 호출에서 멈췄습니다. `r0`는 `adc_scale`의 주소이고, `r3`에는 그 객체에서 읽은 값이 들어 있습니다. RAM에 미리 채워 둔 `0xA5A5A5A5`입니다. **아무도 이 객체에 값을 써 주지 않았습니다.** 이 글은 왜 그렇게 되는지 ELF에서 추적하고, 객체마다 섹션을 고르는 기준을 정합니다.

링커 스크립트가 처음이라면 [Modern Recipes 3-04](/blog/embedded/modern-recipes/part3-04-linker-script-basics)에서 `MEMORY`, `SECTIONS`, `AT > FLASH`, `KEEP`을 먼저 봅니다. 여기서는 그 위에 C++가 더하는 것만 다룹니다. 도구는 Arm GNU Toolchain 14.2.Rel1(GCC 14.2.1, GNU ld 2.43.1)이고, 실행은 보드가 아니라 CPU 모델인 Unicorn 2.1.4로 했습니다. `link.sh`와 `run.py`는 [글 끝](#재현에-쓴-파일)에 있습니다.

## 링커 스크립트 예시 — SRAM과 CCM을 분리하기

이 시리즈의 여러 글이 함께 쓰는 스크립트입니다. 일반 SRAM 128 KB와 CCM 64 KB는 주소가 떨어져 있으므로 192 KB 하나로 합치지 않습니다.

```ld title="memory.ld"
ENTRY(Reset_Handler)
MEMORY {
    FLASH (rx) : ORIGIN = 0x08000000, LENGTH = 1024K
    RAM (rw)   : ORIGIN = 0x20000000, LENGTH = 128K
    CCM (rw)   : ORIGIN = 0x10000000, LENGTH = 64K
}
_estack = ORIGIN(RAM) + LENGTH(RAM);
_Min_Heap_Size = 0x200;
_Min_Stack_Size = 0x400;
SECTIONS {
    .isr_vector : { KEEP(*(.isr_vector)) } >FLASH
    .text : { *(.text .text.*) *(.rodata .rodata.*) } >FLASH
    .ARM.extab : { *(.ARM.extab* .gnu.linkonce.armextab.*) } >FLASH
    .ARM.exidx : {
        __exidx_start = .; *(.ARM.exidx*) __exidx_end = .;
    } >FLASH
    .preinit_array : {
        __preinit_array_start = .; KEEP(*(.preinit_array*)) __preinit_array_end = .;
    } >FLASH
    .init_array : {
        __init_array_start = .;
        KEEP(*(SORT_BY_INIT_PRIORITY(.init_array.*))) KEEP(*(.init_array))
        __init_array_end = .;
    } >FLASH
    .fini_array : {
        __fini_array_start = .;
        KEEP(*(SORT_BY_INIT_PRIORITY(.fini_array.*))) KEEP(*(.fini_array))
        __fini_array_end = .;
    } >FLASH
    .data : {
        . = ALIGN(4); _sdata = .; *(.data .data.*) . = ALIGN(4); _edata = .;
    } >RAM AT >FLASH
    _sidata = LOADADDR(.data);
    .bss (NOLOAD) : {
        . = ALIGN(4); _sbss = .; *(.bss .bss.*) *(COMMON) . = ALIGN(4); _ebss = .;
    } >RAM
    .dma (NOLOAD) : { . = ALIGN(4); *(.dma .dma.*) . = ALIGN(4); } >RAM
    . = ALIGN(8); _end = .;
    .ccmram (NOLOAD) : {
        . = ALIGN(8); _sccmram = .; *(.ccmram .ccmram.*) . = ALIGN(8); _eccmram = .;
    } >CCM
}
ASSERT(_end + _Min_Heap_Size + _Min_Stack_Size <= _estack, "RAM reserve overflow")
```

바깥 섹션마다 "초깃값을 플래시에 담는가"와 "부팅 때 누가 채우는가"가 다릅니다. startup은 Part 1-06의 `startup.cpp`를 그대로 씁니다.

| 섹션 | 실행 위치 | 플래시에 담는 것 | 부팅 때 채우는 쪽 |
|---|---|---|---|
| `.text`(`.rodata` 포함) | 플래시 | 코드, 상수, vtable | 필요 없음 |
| `.data` | SRAM | 초깃값 | startup이 복사 |
| `.bss` | SRAM | 없음 | startup이 0으로 채움 |
| `.dma` | SRAM | 없음(`NOLOAD`) | 없음 |
| `.ccmram` | CCM | 없음(`NOLOAD`) | 없음 |

`NOLOAD`는 [내용을 실행 파일에서 메모리로 싣지 않는 섹션](https://sourceware.org/binutils/docs/ld/Output-Section-Type.html)이라는 표시입니다. 입력에 초깃값이 있어도 최종 이미지에는 들어가지 않습니다. 마지막 두 줄은 플래시에도 없고 startup도 건드리지 않으니, 프로그램이 직접 써넣어야 합니다.

끝의 `ASSERT`는 힙과 스택의 최소 자리가 남았는지 링크할 때 검사합니다. 실행 중에 스택이 얼마나 쓰는지는 알지 못합니다.

## 객체 하나를 세 조각으로 나눠 추적하기

C++ 객체는 한 덩어리로 보이지만, 링커가 놓는 것은 셋입니다.

- **저장 공간**: 멤버와 vptr(가상 함수 표를 가리키는 포인터)이 들어갈 자리
- **채우는 방법**: 플래시에 담긴 초깃값, 또는 `.init_array`에 적힌 초기화 함수
- **가상 함수 표(vtable)**: 클래스마다 하나씩 있는 함수 주소의 표

`objdump -tC`는 심볼마다 주소와 섹션을 함께 보여 줍니다.

```text
$ arm-none-eabi-objdump -tC old.elf | grep -E "_scale$|vtable"
2000001c l     O .bss	00000008 ref_scale
20000014 l     O .bss	00000008 trim_scale
080000ec l     F .text	00000040 _GLOBAL__sub_I_adc_scale
20000024 g     O .bss	00000008 dac_scale
10000000 g     O .ccmram	00000008 adc_scale
0800012c  w    O .text	0000000c vtable for Scale
$ arm-none-eabi-objdump -tC new.elf | grep -E "_scale$|vtable"
08000114 l     O .text	00000008 ref_scale
2000001c l     O .bss	00000008 trim_scale
080000ec l     F .text	0000001c _GLOBAL__sub_I_adc_scale
20000004 g     O .data	00000008 dac_scale
10000000 g     O .ccmram	00000008 adc_scale
08000108  w    O .text	0000000c vtable for Scale
```

첫 열이 주소이고, `.text`·`.bss` 같은 이름이 최종 섹션, 그 뒤가 16진수 크기입니다. `O`는 데이터, `F`는 함수입니다. 두 빌드를 나란히 놓으면 이렇습니다.

| 객체 | 선언 | `constexpr` 없음 | `constexpr` 있음 |
|---|---|---|---|
| `ref_scale` | `const`, 값 2 | `.bss` | `.text`(플래시) |
| `dac_scale` | 값 4 | `.bss` | `.data` |
| `trim_scale` | `const`, 실행해야 아는 값 | `.bss` | `.bss` |
| `adc_scale` | 값 8, `section(".ccmram")` | `.ccmram` | `.ccmram` |

`constexpr`이 없으면 네 객체 모두 빈 RAM에서 시작하고, `_GLOBAL__sub_I_adc_scale`이라는 초기화 함수가 값을 씁니다. 이 함수의 크기는 64바이트(`0x40`)였습니다. `constexpr`을 붙이면 값이 정해진 셋은 초깃값으로 바뀌고, 함수는 `trim_scale`만 채우는 28바이트(`0x1c`)로 줄었습니다. `-O0`, `-O2`, `-O3`에서도 네 객체의 섹션은 같았습니다.

`adc_scale`만 두 빌드에서 주소도 섹션도 똑같습니다. **달라진 것은 채우는 방법인데 이 표시에는 나오지 않습니다.** 앞의 빌드에서는 생성자가 CCM에 직접 써넣었으니 `NOLOAD`여도 괜찮았습니다. 뒤의 빌드에서는 컴파일러가 오브젝트 파일에 초깃값을 담았고, 링커가 `NOLOAD`에 따라 버렸습니다. 생성자도 이미 없습니다.

![new.elf의 배치. vtable과 ref_scale은 플래시에 있다. dac_scale은 플래시의 초깃값을 startup이 복사하고 trim_scale은 생성자가 채운다. CCM의 adc_scale에는 플래시의 초깃값도 채워 줄 생성자도 없다](/images/blog/embedded-cpp/diagrams/part1-07-memory-map.svg)

vptr도 멤버와 함께 초깃값에 들어 있습니다. 그래서 `dac_scale`은 멤버가 0이어도 `.bss`가 아니라 `.data`에 놓입니다. 이번 고장이 멈춤으로 드러난 것도 vptr 덕분입니다. `Scale`에서 `virtual`을 빼고 같은 실험을 하면 멈추지 않고 `results: 0 20 40 16`이 나옵니다. 80을 쓰레기 값으로 나눠 0이 된 것이라, 계산이 틀린 줄 알고 엉뚱한 곳을 찾기 쉽습니다.

## 섹션을 고르는 기준

고치는 길은 둘입니다. 생성자에서 `constexpr`을 떼거나, CCM에도 초깃값을 싣는 섹션을 만드는 것입니다. 앞의 방법은 누군가 다시 붙이는 순간 깨지므로 뒤를 고릅니다. `memory.ld`를 `ccm.ld`로 복사하고 `_sidata = LOADADDR(.data);` 바로 아래에 넣습니다.

```ld
    .ccmdata : {
        . = ALIGN(4); _sccmdata = .; *(.ccmdata .ccmdata.*) . = ALIGN(4); _eccmdata = .;
    } >CCM AT >FLASH
    _siccmdata = LOADADDR(.ccmdata);
```

`startup.cpp`는 `startup-ccm.cpp`로 복사해 두 줄을 더합니다. 첫 줄은 다른 `extern` 옆에, 둘째 줄은 `.data`를 복사하는 줄 바로 아래에 둡니다.

```cpp
extern uint32_t _siccmdata, _sccmdata, _eccmdata;

    for (uint32_t *src = &_siccmdata, *dst = &_sccmdata; dst < &_eccmdata;) *dst++ = *src++;
```

마지막으로 `main.cpp`의 `.ccmram`을 `.ccmdata`로 바꿉니다. 이제 `constexpr`이 있든 없든 결과가 같습니다.

```text
$ ./link.sh fixed.elf ccm.ld startup-ccm.cpp && python3 run.py fixed.elf
results: 10 20 40 16
$ ./link.sh fixed.elf ccm.ld startup-ccm.cpp -DCTOR= && python3 run.py fixed.elf
results: 10 20 40 16
```

복사는 반드시 생성자를 부르기 **전에** 합니다. 순서를 바꿔 `-DCTOR=`로 돌리니 생성자가 써 둔 값을 플래시의 0이 덮어 다시 멈췄습니다.

대가는 플래시입니다. `.ccmdata`에 둔 만큼 플래시에도 자리를 씁니다. `Scale`은 8바이트라 문제가 없지만, 4,096바이트 버퍼를 두면 0만 4,096바이트를 플래시에 담게 됩니다. 그래서 이렇게 나눕니다.

| 두려는 것 | 섹션 | 이유 |
|---|---|---|
| 바뀌지 않는 객체 | 지정하지 않고 `constexpr` 변수로 | 플래시에만 있고 RAM을 쓰지 않음 |
| CPU만 쓰는 C++ 객체 | `.ccmdata` | 생성자가 어떻게 바뀌어도 맞음 |
| CPU만 쓰는 큰 배열 | `.ccmram` | 플래시를 쓰지 않음. 읽기 전에 직접 써넣음 |
| DMA(Direct Memory Access)가 읽거나 쓰는 버퍼 | `.dma` | CCM에는 DMA가 닿지 않음 |
| 큰 배열을 멤버로 가진 객체 | 배열은 `.ccmram`, 객체는 `.ccmdata` | 객체에는 배열의 주소만 둠 |

STM32F407의 CCM은 버스 매트릭스에 연결되지 않아 [CPU만 접근할 수 있습니다](https://www.st.com/resource/en/reference_manual/rm0090-stm32f405415-stm32f407417-stm32f427437-and-stm32f429439-advanced-armbased-32bit-mcus-stmicroelectronics.pdf)(RM0090 Rev 23, 2.1절과 2.3.1절). 링커는 이 제약을 모르므로 DMA 버퍼를 CCM에 두어도 통과시킵니다. 버퍼를 멤버로 가진 드라이버 객체를 통째로 옮길 때 특히 놓치기 쉽습니다.

외부 SDRAM에 전역 객체를 두는 것도 같은 눈으로 봅니다. 초깃값 복사와 생성자는 `main()`보다 먼저 돕니다. 메모리 컨트롤러를 `main()`에서 켠다면 이미 늦습니다.

## `const`인데 RAM에 있는 객체

`const`를 붙였다고 플래시에 놓이지는 않습니다. `ref_scale`은 `const`였지만 생성자에 `constexpr`이 없을 때 `.bss`에 있었습니다. 생성자가 `constexpr`이어도 RAM으로 가는 경우가 더 있어서, 클래스마다 `const` 객체를 하나씩 만들어 보았습니다.

| `const` 객체의 클래스 | 오브젝트 파일의 섹션(`.rodata`는 링크하면 `.text`에 합쳐짐) | RAM이 필요한 이유 |
|---|---|---|
| 생성자가 `constexpr` | `.rodata` | 필요 없음 |
| 생성자가 `constexpr`이 아님 | `.bss` | 부팅 때 써야 함 |
| `mutable` 멤버가 있음 | `.data` | `const`여도 그 멤버는 바뀜 |
| 본문을 직접 쓴 소멸자가 있음 | `.data` | 소멸자가 멤버를 바꿀 수 있음 |

막는 방법은 변수를 `const` 대신 `constexpr`로 선언하는 것입니다. 첫 줄이 아니면 대부분 컴파일 오류가 나서 바로 압니다. 예외는 `mutable`입니다. `constexpr` 변수로 선언해도 오류 없이 `.data`에 놓였습니다. 큰 표라면 선언만 믿지 말고 주소가 `0x08`로 시작하는지 봅니다. `constexpr`이 언제 계산을 강제하는지는 [Part 2-03](/blog/embedded/embedded-cpp/part2-03-constexpr-basics)에서 다룹니다.

## C++가 더하는 섹션

객체 말고도 C++ 컴파일러가 만드는 섹션이 있습니다. 스크립트를 C 프로젝트에서 가져왔다면 이 셋을 확인합니다.

### `.init_array` — 초기화 함수의 목록

`trim_scale`처럼 실행 중에 만들어지는 객체의 초기화 함수 주소가 모입니다. 코드가 이름으로 부르지 않으므로 `KEEP`이 없으면 `--gc-sections`가 경고 없이 지웁니다. `SORT_BY_INIT_PRIORITY`는 `init_priority`로 붙인 번호 순서를 지킵니다. 지워졌을 때의 증상과 순서를 읽는 법은 [Part 1-06](/blog/embedded/embedded-cpp/part1-06-startup-code#init_array-섹션이-flash에-있는지)에 있습니다. `.fini_array`는 종료할 때 부를 함수의 목록이라, `main()`이 끝나지 않는 펌웨어에서는 불리지 않습니다.

### COMDAT 그룹 — 파일마다 생긴 vtable을 하나로

`Scale`은 가상 함수를 헤더 안에서 정의했습니다. 그래서 `Scale` 객체를 만드는 `.cpp`마다 vtable이 하나씩 생깁니다. 컴파일러는 이런 사본을 COMDAT 그룹이라는 묶음에 넣고, 링커는 이름이 같은 묶음 중 하나만 남깁니다. 템플릿 함수와 `inline` 변수도 같은 방법을 씁니다. `Scale` 객체가 있는 두 파일을 봅니다.

```text
$ for f in main other; do arm-none-eabi-nm -SC $f.o | grep vtable; done
00000000 0000000c V vtable for Scale
00000000 0000000c V vtable for Scale
$ arm-none-eabi-nm -SC two.elf | grep vtable
08000108 0000000c V vtable for Scale
```

합쳐도 되는 것은 두 파일의 정의가 똑같기 때문입니다. 링커는 이름만 보고 내용은 비교하지 않습니다. 한 파일만 다른 매크로로 컴파일해 `Scale`이 달라졌다면 둘 중 하나가 조용히 버려집니다. 섹션 이름이 `.rodata._ZTV5Scale`처럼 길어지므로 스크립트에는 `*(.rodata .rodata.*)`처럼 별표가 있는 형태가 필요합니다.

### `.eh_frame` — 예외 unwind table

ARM에서는 예외가 났을 때 스택을 되감는 표가 `.eh_frame`이 아니라 `.ARM.exidx`와 `.ARM.extab`에 있습니다. `-fno-exceptions`로 빌드한다면 `/DISCARD/`로 버려 플래시를 줄일 수 있지만, 예외를 쓰면서 버리면 안 됩니다. 링크는 성공하고, `throw 1`을 바로 바깥의 `catch (int)`가 받지 못한 채 `terminate called after throwing an instance of 'int'`를 찍고 끝났습니다. 라이브러리 선택 때문에 같은 증상이 나는 경우는 [Part 1-03](/blog/embedded/embedded-cpp/part1-03-runtime-requirements)에 있습니다.

## 빌드할 때 잡기

`NOLOAD`로 사라진 초깃값은 최종 ELF에 흔적이 없습니다. 아직 남아 있는 오브젝트 파일에서 찾습니다. 다음 스크립트는 `.ccmram`에 0이 아닌 바이트나 링커가 채울 주소(vptr이 그렇습니다)가 있으면 실패합니다.

```bash title="check_noload.sh"
#!/bin/bash
# usage: ./check_noload.sh file.o...    fails if .ccmram holds initial values
[ $# -gt 0 ] || { echo "no object files given"; exit 2; }
bad=0
for obj in "$@"; do
    arm-none-eabi-objdump -h "$obj" > /dev/null || exit 2               # damaged file
    arm-none-eabi-readelf -h "$obj" | grep -q 'REL (Reloc' ||
        { echo "$obj: not an object file"; exit 2; }
    list=$(arm-none-eabi-readelf -SW "$obj") || exit 2
    case $list in *.gnu.lto_*) echo "$obj: built with -flto, cannot check"; exit 2;; esac
    for sec in $(echo "$list" | grep -o ' \.ccmram[^ ]*' | sort -u); do
        arm-none-eabi-objcopy -O binary -j "$sec" "$obj" noload.bin || exit 2
        if [ "$(tr -d '\0' < noload.bin | wc -c)" -ne 0 ] ||
           arm-none-eabi-readelf -rW "$obj" | grep -qF "'.rel$sec'"; then
            echo "$obj: $sec has initial values that NOLOAD will drop"; bad=1
        fi
        rm -f noload.bin
    done
done
exit $bad
```

```text
$ arm-none-eabi-g++ -std=c++20 -mcpu=cortex-m4 -mthumb -Os -fno-exceptions -fno-rtti -c main.cpp -o main.o
$ ./check_noload.sh main.o; echo $?
main.o: .ccmram has initial values that NOLOAD will drop
1
```

`section(".ccmram")`을 쓰는 처음의 `main.cpp`로 돌린 결과입니다. `-DCTOR=`를 붙이거나 `.ccmdata`로 바꾸면 0으로 끝납니다. 2는 검사하지 못했다는 뜻입니다. 링크가 끝난 ELF에는 버려진 초깃값이 이미 없으므로, 반드시 `.o` 파일을 줍니다. 이 검사에는 한계가 둘 있습니다.

- **0으로 시작해야 하는 객체는 통과합니다.** 모든 멤버가 0이고 가상 함수가 없으면 오브젝트에도 0만 있습니다. 그래도 `.ccmram`은 0으로 채워지지 않습니다. 앞의 기준대로 C++ 객체를 `.ccmdata`에 두면 이 경우도 막습니다.
- **`-flto`로 만든 오브젝트에는 초깃값이 없습니다.** 통과시키지 않고 `cannot check`와 종료 코드 2로 멈추게 했습니다. LTO를 뺀 빌드에서 검사합니다.

`.dma`처럼 `NOLOAD`인 섹션을 더 만들었다면 스크립트의 `.ccmram`을 그 이름으로도 돌립니다.

영역마다 얼마나 찼는지는 링크할 때 `-Wl,--print-memory-usage`를 주면 나옵니다. CCM에 둔 것은 RAM이 아니라 CCM 줄에 잡힙니다.

## 증상으로 찾기

`main()`의 첫 줄에 멈춰 객체의 첫 워드들을 읽습니다. 전원을 껐다 켠 뒤에 봅니다. 새 펌웨어를 굽고 리셋만 하면 앞선 펌웨어가 CCM에 남긴 값이 정상처럼 보일 수 있습니다.

| 객체의 값 | `objdump -tC`의 섹션과 주소 | 원인 | 고칠 곳 |
|---|---|---|---|
| 쓰레기 | `.ccmram`, `0x1000....` | 초깃값을 `NOLOAD`가 버림 | `.ccmdata`로 옮김 |
| 쓰레기 | `.ccmdata`, `0x1000....` | startup에 복사하는 줄이 없음 | startup |
| 쓰레기 | `.ccmdata`, `0x2000....` | 스크립트에 `.ccmdata`가 없어 링커가 SRAM에 놓음 | `-T`로 준 파일이 `ccm.ld`인지 |
| 모두 0 | `.bss` | 생성자가 아직 안 돌았거나 불리지 않음 | [Part 1-06](/blog/embedded/embedded-cpp/part1-06-startup-code#증상으로-찾기)의 표 |
| 맞음 | 어디든 | 시작은 정상 | 그 뒤에 값을 덮어쓴 코드 |

둘째 줄은 `ccm.ld`에 고치지 않은 `startup.cpp`를, 셋째 줄은 고친 `main.cpp`에 `memory.ld`를 써서 만들어 보았습니다. 셋 다 처음과 똑같이 `r3=a5a5a5a5`로 멈추므로 증상만으로는 가를 수 없고, 섹션과 주소를 봐야 합니다. 셋째는 `-Wl,--orphan-handling=warn`을 주면 ``orphan section `.ccmdata'``라는 경고로도 보입니다.

ST가 만들어 주는 스크립트의 `.ccmram`은 이 글의 것과 다릅니다. `NOLOAD`가 아니라 플래시에 초깃값을 담지만 [startup이 복사하지 않습니다](/blog/embedded/modern-recipes/part3-05-linker-script-advanced). 이름은 첫째 줄이어도 고칠 곳은 둘째 줄입니다.

## 재현에 쓴 파일

새 폴더에 이 글의 파일들과 Part 1-06의 `startup.cpp`를 저장합니다. `cstdint: No such file or directory`가 나오면 C++ 표준 라이브러리가 없는 툴체인입니다. [Part 1-03](/blog/embedded/embedded-cpp/part1-03-runtime-requirements#실험-준비)의 Arm GNU Toolchain을 `PATH` 앞에 둡니다. 실행에는 Python 패키지 `unicorn`이 필요합니다.

```bash
chmod +x link.sh check_noload.sh
python3 -m venv venv && . venv/bin/activate && pip install unicorn==2.1.4
```

<details>
<summary>link.sh, run.py, other.cpp</summary>

```bash title="link.sh"
#!/bin/bash
# usage: ./link.sh out.elf script.ld startup.cpp [options]
out=$1 ld=$2 start=$3; shift 3
arm-none-eabi-g++ -std=c++20 -mcpu=cortex-m4 -mthumb -Os -Wall -Wextra \
    -ffreestanding -fno-exceptions -fno-rtti -ffunction-sections -fdata-sections \
    -nostartfiles -T "$ld" -Wl,--gc-sections,--no-warn-rwx-segments \
    "$@" "$start" main.cpp -o "$out"
```

```python title="run.py"
"""run.py image.elf: put only the flash contents at 0x08000000, fill both RAMs with 0xA5,
start from the vector table, then print results[]."""
import struct, subprocess, sys
from unicorn import *
from unicorn.arm_const import *

elf = sys.argv[1]
names = subprocess.check_output(["arm-none-eabi-nm", elf], text=True).split("\n")
results = next(int(n.split()[0], 16) for n in names if n.endswith(" results"))
subprocess.check_call(["arm-none-eabi-objcopy", "-O", "binary", elf, elf + ".bin"])
flash = open(elf + ".bin", "rb").read()

cpu = Uc(UC_ARCH_ARM, UC_MODE_THUMB | UC_MODE_MCLASS)
cpu.ctl_set_cpu_model(UC_CPU_ARM_CORTEX_M4)
cpu.mem_map(0x08000000, 1 << 20)
cpu.mem_write(0x08000000, flash)
for base, size in (0x20000000, 128 << 10), (0x10000000, 64 << 10):
    cpu.mem_map(base, size)
    cpu.mem_write(base, b"\xa5" * size)
sp, pc = struct.unpack("<II", cpu.mem_read(0x08000000, 8))
cpu.reg_write(UC_ARM_REG_SP, sp)
try:
    cpu.emu_start(pc, 0xFFFFFFFC, count=100000)
except UcError as e:
    r = [cpu.reg_read(x) for x in (UC_ARM_REG_PC, UC_ARM_REG_LR, UC_ARM_REG_R0, UC_ARM_REG_R3)]
    print("stopped: %s  pc=%08x lr=%08x r0=%08x r3=%08x" % (e, *r))
print("results:", *struct.unpack("<4i", cpu.mem_read(results, 16)))
```

`two.elf`는 두 번째 파일을 더해 만듭니다.

```cpp title="other.cpp"
#include "scale.h"
Scale fan_scale(3);
```

```bash
for f in main other; do
  arm-none-eabi-g++ -std=c++20 -mcpu=cortex-m4 -mthumb -Os -fno-exceptions -fno-rtti -c $f.cpp -o $f.o
done
./link.sh two.elf memory.ld startup.cpp other.cpp -Wl,--undefined=fan_scale
```

`fan_scale`은 아무도 쓰지 않아 지워지므로 `--undefined`로 남겼습니다.

</details>

CPU 모델은 명령과 메모리만 흉내 냅니다. 이 글의 결과는 어떤 값이 어디에 놓이는지를 보여 줄 뿐, 실물의 전원 투입 직후 RAM 값이나 CCM의 속도, DMA 동작은 보여 주지 않습니다.

## 정리

- 객체가 어디 있는지와 누가 채우는지를 따로 봅니다. 주소가 맞아도 값이 비어 있을 수 있습니다.
- `constexpr` 생성자는 초깃값을 코드에서 데이터로 옮깁니다. 섹션을 직접 지정한 객체라면 그 섹션이 데이터를 싣는지 먼저 확인합니다.
- CCM에는 섹션을 둘 둡니다. C++ 객체는 초깃값을 싣는 쪽, 큰 배열은 싣지 않는 쪽입니다.
- 플래시에 있어야 할 표는 `constexpr` 변수로 선언하고 주소로 확인합니다.

## 관련 항목

- [Part 1-06: 스타트업 코드](/blog/embedded/embedded-cpp/part1-06-startup-code) — 초기화 함수가 불리는 순서
- [Part 1-04: 코드 크기 분석](/blog/embedded/embedded-cpp/part1-04-code-size-analysis) — 플래시와 RAM을 누가 쓰는지 map 파일에서 찾기
- [Modern Recipes 3-04: 링커 스크립트 기초](/blog/embedded/modern-recipes/part3-04-linker-script-basics) — `AT > FLASH`나 별표를 빠뜨렸을 때 생기는 일
- [Modern Recipes 3-05: 링커 스크립트 고급](/blog/embedded/modern-recipes/part3-05-linker-script-advanced) — 섹션이 늘어도 startup을 고치지 않는 복사 표

## 다음 글

[Part 1-08: C++ 표준 선택](/blog/embedded/embedded-cpp/part1-08-cpp-standard-choice) — 이 글에서 쓴 `constexpr` 생성자를 비롯해 어느 표준부터 무엇을 쓸 수 있는지 비교합니다.
