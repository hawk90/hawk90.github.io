---
title: "링커 스크립트 기초 — SECTIONS·MEMORY·entry point"
slug: "embedded/modern-recipes/part3-04-linker-script-basics"
date: 2026-04-12T09:26:00
description: "STM32F407용 링커 스크립트를 한 블록씩 씁니다. MEMORY, SECTIONS, AT > FLASH, KEEP이 각각 무엇을 막는지 한 줄씩 망가뜨려 보고, 링커가 알려 주지 않는 실수를 표로 정리합니다."
series: "Modern Embedded Recipes"
seriesOrder: 26
tags: [recipes, toolchain, linker]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **"링커 스크립트는 코드와 변수의 주소를 정합니다. 틀려도 링크는 대개 성공하므로, 주소를 직접 확인해야 합니다."**

## 어떤 상황에서 쓰나

새 보드에 올릴 펌웨어를 만듭니다. `main.c`는 컴파일되는데, 보드에 맞는 `.ld` 파일이 없습니다. 인터넷에서 비슷한 칩의 것을 가져와 숫자만 바꾸면 링크는 됩니다. 그런데 보드가 켜지지 않거나, `uint32_t target_rpm = 1500;`이라고 적은 변수가 엉뚱한 값으로 읽힙니다. 스크립트의 어느 줄이 무슨 일을 하는지 모르면 어디를 의심할지도 알 수 없습니다.

이 글에서는 STM32F407용 스크립트를 처음부터 한 블록씩 씁니다. 그다음 한 줄씩 망가뜨려, **어떤 실수를 링커가 잡아 주고 어떤 실수를 조용히 넘기는지** 봅니다.

도구는 Arm GNU Toolchain 14.2.Rel1(GCC 14.2.1, GNU ld 2.43.1)입니다. 실행은 보드가 아니라 CPU 모델인 Unicorn 2.1.4로 했습니다. 플래시에 들어갈 바이트만 `0x08000000`에 놓고, RAM은 `0xA5`로 채운 뒤 벡터 테이블부터 시작합니다. 전원을 막 켠 RAM에는 정해진 값이 없다는 점을 흉내 낸 것입니다. 실험 파일은 [글 끝](#실험에-쓴-파일)에 있습니다.

## 스크립트를 한 블록씩 씁니다

예제 프로그램에는 성격이 다른 네 가지가 있습니다.

```c
uint32_t target_rpm = 1500;     /* starts with a value */
uint32_t samples[4];            /* starts as zero */
const char banner[] = "fan v1"; /* never changes */
int main(void) { /* code */ }
```

컴파일러는 이것들을 섹션이라는 묶음으로 나눠 담습니다. 초기값이 있는 변수는 `.data`, 0으로 시작하는 변수는 `.bss`, 바뀌지 않는 값은 `.rodata`, 코드는 `.text`입니다. 어느 주소에 놓을지는 컴파일러가 정하지 않습니다. 그것을 정하는 파일이 링커 스크립트입니다.

### 1) `MEMORY`: 칩에 있는 메모리를 적습니다

```text
MEMORY
{
    FLASH (rx)  : ORIGIN = 0x08000000, LENGTH = 1024K
    SRAM  (rwx) : ORIGIN = 0x20000000, LENGTH = 128K
}
```

이름은 마음대로 짓고, 시작 주소와 크기는 칩의 문서에서 옮깁니다. STM32F407에는 RAM이 192 KB 있지만 여기에는 128 KB만 적었습니다. 나머지 64 KB는 CCM(Core Coupled Memory)이라는 따로 떨어진 RAM이고 `0x10000000`에 있습니다(RM0090 Rev 23 2.3.1절). 붙어 있지 않은 메모리를 한 줄로 합치면 없는 주소에 변수가 놓입니다.

괄호 안의 `rx`는 접근 권한이 아닙니다. 어느 메모리에 놓을지 적지 않은 섹션의 자리를 링커가 고를 때 쓰는 힌트입니다. `(rx)`라고 적어도 그 메모리가 쓰기 금지되지는 않습니다.

### 2) `SECTIONS`: 무엇을 어디에 놓을지 적습니다

```text
SECTIONS
{
    .text :
    {
        *(.text*)
        *(.rodata*)
        . = ALIGN(4);
    } > FLASH
}
```

바깥의 `.text`는 결과 파일에 만들 섹션이고, 중괄호 안은 거기에 모을 재료입니다. `*(.text*)`에서 앞의 `*`는 "모든 파일에서", 괄호 안은 "이름이 `.text`로 시작하는 섹션"이라는 뜻입니다. 마지막의 `> FLASH`가 놓을 메모리입니다.

괄호 안의 별표는 꼭 필요합니다. `-ffunction-sections`로 컴파일하면 함수마다 `.text.main`처럼 다른 이름의 섹션이 생기고, `*(.text)`는 그것을 잡지 못합니다. 변수에 쓰는 `-fdata-sections`도 같습니다.

`.`은 지금 놓을 주소입니다. `. = ALIGN(4);`는 그 주소를 4의 배수로 올립니다.

### 3) 벡터 테이블을 맨 앞에 놓습니다

```text
.isr_vector :
{
    KEEP(*(.isr_vector))
    . = ALIGN(4);
} > FLASH
```

Cortex-M은 켜질 때 플래시의 첫 두 칸을 읽습니다. 첫 칸은 스택의 시작 주소, 둘째 칸은 처음 실행할 함수 `Reset_Handler`의 주소입니다. 그래서 이 블록은 `SECTIONS`에서 가장 먼저 나와야 합니다.

`KEEP`은 "아무도 쓰지 않는 것처럼 보여도 지우지 말라"는 표시입니다. `--gc-sections`를 켜면 링커는 어디서도 부르지 않는 섹션을 지웁니다. 벡터 테이블을 읽는 것은 하드웨어이고, 코드에는 읽는 곳이 없습니다.

첫 칸에 넣을 스택 주소도 스크립트에서 만듭니다. 스택은 높은 주소에서 낮은 주소로 자라므로 SRAM의 끝을 줍니다.

```text
_estack = ORIGIN(SRAM) + LENGTH(SRAM);
```

### 4) `>` (VMA)와 `AT >` (LMA)

`target_rpm`은 실행 중에 바뀌므로 RAM에 있어야 합니다. 그런데 RAM은 전원을 끄면 지워지니 1500이라는 초기값은 플래시에 있어야 합니다. 섹션 하나에 주소가 두 개 필요합니다.

| 이름 | 뜻 | `.data`에서 |
|---|---|---|
| VMA(Virtual Memory Address) | 실행할 때 쓰는 주소 | SRAM |
| LMA(Load Memory Address) | 저장해 두는 주소 | 플래시 |

```text
.data :
{
    . = ALIGN(4);
    _sdata = .;
    *(.data*)
    . = ALIGN(4);
    _edata = .;
} > SRAM AT > FLASH
_sidata = LOADADDR(.data);
```

`> SRAM`이 실행 주소를, `AT > FLASH`가 저장 주소를 정합니다. 코드가 `target_rpm`을 읽을 때 쓰는 주소는 언제나 앞의 것입니다.

### 5) 링커가 이름을 주고, 코드가 복사합니다

링커는 주소를 정할 뿐 옮기지는 않습니다. 켤 때 플래시에서 RAM으로 복사하는 것은 `main()`보다 먼저 도는 코드입니다. 그 코드가 시작과 끝을 알도록 스크립트가 이름을 만들어 줍니다. 위의 `_sdata`, `_edata`, `_sidata`가 그것입니다.

```c
extern uint32_t _sidata, _sdata, _edata, _sbss, _ebss;

void Reset_Handler(void)
{
    uint32_t *from = &_sidata;
    for (uint32_t *to = &_sdata; to < &_edata; ) *to++ = *from++;
    for (uint32_t *to = &_sbss; to < &_ebss; ) *to++ = 0;
    main();
    for (;;) { }
}
```

`_sdata`는 변수가 아니라 주소에 붙인 이름입니다. 그래서 값이 아니라 `&_sdata`를 씁니다. `&`를 빠뜨리면 그 주소에 들어 있는 내용을 주소로 쓰게 됩니다.

`.bss`에는 저장할 초기값이 없습니다. 자리만 정하고 코드가 0으로 채웁니다. 저장할 것이 없으니 `AT > FLASH`도 붙이지 않습니다. 붙여서 링크해 보니 섹션의 주소도 `.bin`도 그대로였습니다.

```text
.bss (NOLOAD) :
{
    . = ALIGN(4);
    _sbss = .;
    *(.bss*)
    *(COMMON)
    . = ALIGN(4);
    _ebss = .;
} > SRAM
```

`COMMON`은 초기값 없는 전역 변수를 옛 방식으로 담는 곳입니다. GCC 10부터는 기본으로 쓰지 않지만, `-fcommon`으로 만든 라이브러리가 섞이면 필요합니다.

### 6) `ALIGN`과 남은 RAM

복사하는 코드는 4바이트씩 옮깁니다. 그래서 시작과 끝을 `ALIGN(4)`로 맞춥니다. 예제에는 1바이트 변수 `gear`가 있어서, `_edata` 앞의 `ALIGN(4)`를 빼면 `_edata`가 `0x20000005`가 됩니다. 위의 코드는 `to < &_edata`로 비교하므로 그래도 잘 돌았습니다. 비교를 `!=`로 바꿨더니 끝을 지나쳐 RAM 밖에 쓰다가 멈췄습니다. 정렬해 두면 어느 쪽으로 써도 안전합니다.

마지막으로 힙과 스택이 쓸 최소한의 자리를 비워 둡니다.

```text
._heap_stack (NOLOAD) :
{
    . = ALIGN(8);
    PROVIDE(end = .);
    . = . + _heap_min + _stack_min;
    . = ALIGN(8);
} > SRAM
```

여기에는 아무것도 들어가지 않습니다. 변수가 늘어 이만큼도 남지 않으면 링커가 오류를 내게 하는 장치입니다. `PROVIDE(end = .)`는 `end`라는 이름을 쓰는 코드가 있고 아무도 정의하지 않았을 때만 만듭니다. newlib의 `malloc()`이 힙의 시작으로 이 이름을 찾습니다.

## 결과를 주소로 확인합니다

완성한 `board.ld`로 링크하고 섹션의 주소를 봅니다.

```bash
sh build.sh board.ld app.elf
arm-none-eabi-objdump -h app.elf | grep -E "^ +[0-4] "
```

```text
  0 .isr_vector   00000040  08000000  08000000  00001000  2**2
  1 .text         0000008c  08000040  08000040  00001040  2**2
  2 .data         00000008  20000000  080000cc  00002000  2**2
  3 .bss          00000020  20000008  080000d4  00002008  2**2
  4 ._heap_stack  00000600  20000028  080000d4  00002028  2**0
```

이름 뒤로 크기, 실행 주소(VMA), 저장 주소(LMA) 순서입니다. `.data`만 두 주소가 의미 있게 다릅니다. `.bss`와 `._heap_stack`의 저장 주소는 파일에 담긴 내용이 없으니 읽지 않아도 됩니다.

![플래시와 SRAM의 배치. 플래시에는 .isr_vector, .text와 .rodata, .data의 초기값이 차례로 있고, SRAM에는 .data, .bss, 힙과 스택의 최소 자리가 있다. 켤 때 .data의 초기값을 SRAM으로 복사하고 .bss를 0으로 채운다](/images/blog/modern-recipes/diagrams/part3-04-load-and-run.svg)

확인할 것은 네 가지입니다.

1. `.isr_vector`의 크기가 0이 아니고, 주소가 플래시의 시작인가
2. `.data`의 실행 주소는 RAM, 저장 주소는 플래시인가
3. 이름이 `.text.무엇`, `.data.무엇`, `.bss.무엇`인 섹션이 따로 남지 않았는가
4. 마지막 섹션이 RAM의 끝을 넘지 않는가. 넘으면 링크가 실패하므로 링커가 대신 봅니다

실행하면 변수가 맞게 시작합니다.

```text
first two words: 20020000 08000045
target_rpm = 1500  gear = 3
samples    = 00000000 00000000 00000000 00000000
banner at  = 080000c4
```

둘째 값 `08000045`는 `Reset_Handler`의 주소 `0x08000044`에 1을 더한 것입니다. 맨 아래 비트가 Thumb 명령을 쓴다는 표시라서 홀수가 정상입니다.

## 한 줄씩 망가뜨려 봅니다

`break.sh`는 `board.ld`에서 한 줄만 바꿔 링크하고 실행합니다.

> ⚠️ `AT > FLASH`를 뺀 실험은 약 403 MB짜리 `flash.bin`을 잠시 만듭니다. 스크립트가 끝나면 지워집니다.

| 바꾼 것 | 링커가 한 말 | 실행 결과 |
|---|---|---|
| `ENTRY(Reset_Handlr)`로 오타 | 경고 | 정상 |
| `KEEP`을 뺌 | 없음 | **첫 명령에서 멈춤** |
| `AT > FLASH`를 뺌 | 없음 | **`target_rpm = 2779096485`** |
| `*(.data*)`를 `*(.data)`로 | 없음 | **`target_rpm = 2779096485`** |
| `*(.bss*)`를 `*(.bss)`로 | 없음 | **`samples`가 모두 `a5a5a5a5`** |
| `*(.text*)`를 `*(.text)`로 | 없음 | 정상 |
| `*(.rodata*)` 줄을 지움 | 없음 | 정상 |
| 바꾸지 않고 130,000바이트 배열만 추가 | **오류**: `region 'SRAM' overflowed by 504 bytes` | 링크되지 않음 |
| 같은 배열을 추가하고 `._heap_stack`을 지움 | 없음 | 정상. 스택 자리는 1,032바이트만 남음 |

130,000바이트 줄은 `break.sh`에 없습니다. `sh build.sh board.ld big.elf -DBIG=130000`으로 따로 링크했습니다.

2779096485는 `0xA5A5A5A5`, 곧 RAM에 미리 채워 둔 값입니다. 아무도 1500을 써 주지 않았다는 뜻입니다.

**보드를 망가뜨리는 네 가지를 링커는 하나도 알려 주지 않았습니다.** 경고가 나온 `ENTRY`의 오타는 오히려 실행에 지장이 없었습니다. 왜 그런지 하나씩 봅니다.

### `AT > FLASH`를 빼면 `.bin`이 커집니다

초기값의 저장 주소가 SRAM이 됩니다. `objcopy -O binary`는 플래시의 시작부터 SRAM의 초기값까지를 빈 주소도 채워 한 파일로 만듭니다. 그래서 몇백 바이트여야 할 파일이 402,653,192바이트가 됐습니다. 자기 펌웨어의 `.bin`이 갑자기 수백 MB가 됐다면 이 실수부터 의심합니다.

### 스크립트에 없는 섹션은 버려지지 않습니다

`*(.data)`로 바꾸면 `.data.target_rpm`은 스크립트에 적히지 않은 섹션이 됩니다. 링커는 이런 고아 섹션(orphan section)을 버리지도, 알리지도 않습니다. 비슷한 섹션 뒤에 같은 이름으로 놓습니다. 변수에는 주소도 있고 초기값도 저장됩니다. 하지만 `_sdata`와 `_edata`는 비어 있는 `.data`의 앞뒤라서 같은 주소가 되고, 복사할 것이 없습니다.

`.text`와 `.rodata`는 고아가 되어도 플래시에 놓이고 복사할 필요가 없으니 우연히 동작했습니다. 그래도 고쳐 둡니다. 다음에 플래시 영역을 둘로 나누면 어디로 갈지 스크립트에 적혀 있지 않습니다.

고아를 알려 달라고 할 수 있습니다.

```bash
sh build.sh board.ld app.elf -Wl,--orphan-handling=warn 2>&1 | grep -E "orphan section .\.(text|rodata|data|bss)"
```

정상이면 아무것도 나오지 않습니다. `*(.text)`로 바꾼 스크립트에서는 이렇게 나옵니다.

```text
ld: warning: orphan section `.text.Default_Handler' from `ccZfMQGc.o' being placed in section `.text.Default_Handler'
ld: warning: orphan section `.text.Reset_Handler' from `ccZfMQGc.o' being placed in section `.text.Reset_Handler'
ld: warning: orphan section `.text.startup.main' from `ccJRbctp.o' being placed in section `.text.startup.main'
```

거르지 않으면 `.debug_info`나 `.comment`처럼 보드에 올라가지 않는 섹션까지 나옵니다. 거르는 이름에 없는 섹션, 예를 들어 직접 만든 `.calib`는 이 명령에서 보이지 않습니다. 이름을 새로 지었다면 `grep`에도 더합니다.

### ENTRY는 CPU가 읽지 않습니다

`ENTRY(Reset_Handler)`는 ELF 파일에 "시작 주소"를 적고, `--gc-sections`가 무엇을 남길지 따질 때 출발점이 됩니다. 디버거나 에뮬레이터는 이 주소를 볼 수 있지만, 보드의 CPU는 벡터 테이블의 둘째 칸을 봅니다. 오타가 있어도 켜진 것은 벡터 테이블이 `KEEP`으로 남았고, 거기에 적힌 `Reset_Handler`도 따라 남았기 때문입니다.

그렇다고 틀린 채로 둘 일은 아닙니다. 디버거로 올려 바로 실행하면 틀린 주소에서 시작할 수 있습니다.

### 자리 예약은 링크할 때만 지킵니다

`._heap_stack`이 있으면 변수가 너무 많을 때 링크가 실패합니다. 지우면 스택이 1,032바이트만 남아도 조용합니다. 이 검사는 예약한 만큼이 남았는지만 봅니다. 스택이 실행 중에 그보다 많이 쓰는지는 알지 못합니다. 실제로 필요한 크기를 계산하고, 넘쳤을 때 멈추게 만드는 방법은 [3-08](/blog/embedded/modern-recipes/part3-08-memory-layout)에 있습니다.

## 자주 보는 함정

### `KEEP`을 빠뜨리면 이름만 남습니다

`KEEP`을 빼고 링크한 뒤 섹션 표를 보면 `.isr_vector`가 여전히 있습니다.

```text
  0 .isr_vector   00000000  08000000  08000000  00002008  2**0
  1 .text         00000088  08000000  08000000  00001000  2**2
```

크기가 0입니다. 첫 두 칸 자리에는 `.text`의 명령어가 놓였고, CPU는 그것을 스택 주소와 함수 주소로 읽습니다. 섹션 이름이 있는지만 확인하면 놓칩니다. 무엇이 지워졌는지는 `-Wl,--print-gc-sections`로 볼 수 있습니다.

```text
ld: removing unused section '.isr_vector' in file 'ccYjXfsc.o'
```

### `used`는 링커를 막지 못합니다

부르는 곳이 없는 함수에 `__attribute__((used))`를 붙여도 `--gc-sections`는 지웁니다. 예제의 `spare()`가 그랬습니다. `used`는 컴파일러에게 하는 말입니다. 링커에게는 스크립트의 `KEEP`으로 말합니다. 함수를 `.keep_me` 같은 섹션에 넣고 `KEEP(*(.keep_me))`를 더합니다.

### `malloc()`은 예약한 힙에서 멈추지 않습니다

`_heap_min`은 링크할 때의 검사일 뿐입니다. newlib의 `libnosys`에 든 `_sbrk()`는 `end`에서 시작해 달라는 만큼 올려 주고, 끝을 확인하지 않습니다(`libgloss/libnosys/sbrk.c`). 힙이 스택을 덮어도 `malloc()`은 성공합니다. 제품에서는 상한을 검사하는 `_sbrk()`를 직접 만듭니다. 예는 [3-07](/blog/embedded/modern-recipes/part3-07-c-runtime)에 있습니다.

### C++에는 섹션과 시작 코드가 더 필요합니다

C++의 전역 객체는 `main()`보다 먼저 생성자가 불려야 합니다. 컴파일러는 부를 함수의 주소를 `.init_array` 섹션에 모아 두는데, 이 스크립트에는 그 섹션이 없습니다. 생성자가 있는 전역 객체를 넣고 링크해 보니 오류도 경고도 없이 생성자가 지워졌습니다. `-Wl,--print-gc-sections`를 붙여야 보입니다.

```text
ld: removing unused section '.init_array' in file 'ccOWzck4.o'
```

두 가지를 함께 더합니다. 스크립트에는 [3-05](/blog/embedded/modern-recipes/part3-05-linker-script-advanced)의 `.init_array` 블록을, `Reset_Handler()`에는 그 목록의 함수를 차례로 부르는 코드를 넣습니다. 블록만 넣으면 주소는 남지만 아무도 부르지 않습니다.

C++ 예외를 쓰면 `.ARM.exidx` 섹션과 `__exidx_start`, `__exidx_end`라는 이름도 필요합니다. 이쪽은 없으면 ``undefined reference to `__exidx_start'``로 링크가 멈추므로 바로 압니다.

## 다른 칩으로 옮길 때

| 바꿀 것 | 어디서 찾나 |
|---|---|
| `FLASH`의 시작과 크기 | 칩 품번의 데이터시트. 같은 이름의 칩도 끝 글자에 따라 크기가 다릅니다 |
| `SRAM`의 시작과 크기 | 매뉴얼의 메모리 맵. **붙어 있는** 영역만 합칩니다 |
| 벡터 테이블의 섹션 이름 | 스타트업 파일. `.isr_vector`가 아니라 `.vectors`인 것도 있습니다 |
| 복사 코드가 찾는 이름 | 스타트업 파일. `_sdata`가 아니라 `__data_start__`인 것도 있습니다 |

크기를 실제보다 크게 적으면 링커는 믿습니다. 512 KB짜리 칩에 `1024K`라고 적으면 700 KB짜리 펌웨어도 링크되고, 문제는 플래시에 쓸 때에야 드러납니다.

이름이 다르면 두 경우의 결과가 다릅니다. 복사 코드가 찾는 이름을 스크립트가 만들지 않으면 `undefined reference`로 링크가 멈추니 바로 압니다. 벡터 테이블의 섹션 이름이 다르면 고아가 되거나 지워지고, 링크는 성공합니다. 그래서 옮긴 뒤에는 앞의 [네 가지 확인](#결과를-주소로-확인합니다)을 다시 합니다.

플래시 앞쪽에 부트로더가 있다면 `FLASH`의 `ORIGIN`을 그만큼 올리고 `LENGTH`를 그만큼 줄입니다. 이때는 CPU에게도 벡터 테이블이 옮겨 갔다고 알려야 합니다. 방법은 [3-05](/blog/embedded/modern-recipes/part3-05-linker-script-advanced)에 있습니다.

## 실험에 쓴 파일

여섯 파일을 한 폴더에 저장합니다. 실행에는 Python 패키지 `unicorn`이 필요합니다.

```bash
python3 -m venv venv && . venv/bin/activate && pip install unicorn==2.1.4
sh build.sh board.ld app.elf && python3 run.py app.elf
sh break.sh
```

보드에서 확인하려면 `app.elf`를 써 넣고, 전원을 껐다 켠 뒤 디버거로 `target_rpm`을 읽습니다. 디버거로 올린 직후에는 RAM에 값이 이미 들어 있어 `AT > FLASH`를 빠뜨린 것이 드러나지 않을 수 있습니다.

<details>
<summary>board.ld, startup.c, main.c</summary>

```text title="board.ld"
ENTRY(Reset_Handler)

MEMORY
{
    FLASH (rx)  : ORIGIN = 0x08000000, LENGTH = 1024K
    SRAM  (rwx) : ORIGIN = 0x20000000, LENGTH = 128K
}

_estack    = ORIGIN(SRAM) + LENGTH(SRAM);   /* first stack pointer: end of SRAM */
_heap_min  = 0x200;
_stack_min = 0x400;

SECTIONS
{
    .isr_vector :
    {
        KEEP(*(.isr_vector))                /* must be the first thing in flash */
        . = ALIGN(4);
    } > FLASH

    .text :
    {
        *(.text*)
        *(.rodata*)
        . = ALIGN(4);
    } > FLASH

    .data :
    {
        . = ALIGN(4);
        _sdata = .;
        *(.data*)
        . = ALIGN(4);
        _edata = .;
    } > SRAM AT > FLASH
    _sidata = LOADADDR(.data);              /* where the initial values are stored */

    .bss (NOLOAD) :
    {
        . = ALIGN(4);
        _sbss = .;
        *(.bss*)
        *(COMMON)
        . = ALIGN(4);
        _ebss = .;
    } > SRAM

    ._heap_stack (NOLOAD) :                 /* reserves room, holds nothing */
    {
        . = ALIGN(8);
        PROVIDE(end = .);
        . = . + _heap_min + _stack_min;
        . = ALIGN(8);
    } > SRAM
}
```

```c title="startup.c"
#include <stdint.h>

extern uint32_t _estack, _sidata, _sdata, _edata, _sbss, _ebss;
int main(void);

void Reset_Handler(void)
{
    uint32_t *from = &_sidata;
    for (uint32_t *to = &_sdata; to < &_edata; ) *to++ = *from++;
    for (uint32_t *to = &_sbss; to < &_ebss; ) *to++ = 0;
    main();
    for (;;) { }
}

void Default_Handler(void) { for (;;) { } }

__attribute__((section(".isr_vector"), used))
static const uintptr_t vectors[16] = {
    (uintptr_t)&_estack, (uintptr_t)Reset_Handler,
    (uintptr_t)Default_Handler,             /* NMI */
    (uintptr_t)Default_Handler,             /* HardFault */
};
```

```c title="main.c"
#include <stdint.h>

uint8_t  gear = 3;                          /* .data: has an initial value */
uint32_t target_rpm = 1500;
uint8_t  log_text[6];                       /* .bss: starts as zero */
uint32_t samples[4];
const char banner[] = "fan v1";             /* .rodata: never changes */
#ifdef BIG
uint8_t  capture[BIG];
#endif

__attribute__((used)) void spare(void) { }  /* nobody calls it */

const char *volatile seen_text;
volatile uint32_t seen;

int main(void)
{
    seen_text = banner;
    seen = target_rpm + gear + samples[0] + log_text[0];
#ifdef BIG
    seen += capture[seen % BIG];
#endif
    for (;;) { }
}
```

</details>

<details>
<summary>build.sh, break.sh, run.py</summary>

```bash title="build.sh"
#!/bin/sh
# build.sh script.ld out.elf [more options]
ld=$1 out=$2; shift 2
arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -Os -g -ffunction-sections -fdata-sections -ffreestanding \
    -nostdlib -T "$ld" -Wl,--gc-sections,-Map="$out.map" "$@" startup.c main.c -o "$out"
```

```bash title="break.sh"
#!/bin/sh
# break.sh: change one line of board.ld at a time, link, run
try() {                                     # try "name" "sed command" [compiler option]
    sed "$2" board.ld > bad.ld
    cmp -s board.ld bad.ld && { echo "$1: nothing changed"; exit 1; }
    echo "== $1"
    rm -f bad.elf
    sh build.sh bad.ld bad.elf $3 && python3 run.py bad.elf
}
try "ENTRY has a typo"       's/ENTRY(Reset_Handler)/ENTRY(Reset_Handlr)/'
try "no KEEP"                's/KEEP(\*(.isr_vector))/*(.isr_vector)/'
try ".text without the star" 's/(.text\*)/(.text)/'
try "no .rodata line"        '/rodata/d'
try "no AT > FLASH"          's/ AT > FLASH//'
try ".data without the star" 's/(.data\*)/(.data)/'
try ".bss without the star"  's/(.bss\*)/(.bss)/'
try "big buffer, no reserve" '/_heap_stack (/,/> SRAM/d' -DBIG=130000
rm -f flash.bin
```

```python title="run.py"
"""run.py image.elf: write only what goes into flash, fill the RAM with 0xA5,
start from the vector table, then print the variables."""
import struct, subprocess, sys
from unicorn import *
from unicorn.arm_const import *

elf = sys.argv[1]
sym = {}
for line in subprocess.check_output(["arm-none-eabi-nm", elf], text=True).splitlines():
    if len(line.split()) == 3:
        sym[line.split()[2]] = int(line.split()[0], 16)
subprocess.check_call(["arm-none-eabi-objcopy", "-O", "binary", elf, "flash.bin"])
flash = open("flash.bin", "rb").read(1 << 20)

cpu = Uc(UC_ARCH_ARM, UC_MODE_THUMB | UC_MODE_MCLASS)
cpu.mem_map(0x08000000, 1 << 20)
cpu.mem_map(0x20000000, 128 << 10)
cpu.mem_write(0x08000000, flash.ljust(1 << 20, b"\xff"))
cpu.mem_write(0x20000000, b"\xa5" * (128 << 10))
sp, pc = struct.unpack("<II", cpu.mem_read(0x08000000, 8))
print(f"first two words: {sp:08x} {pc:08x}")
cpu.reg_write(UC_ARM_REG_SP, sp)
try:
    cpu.emu_start(pc, 0xFFFFFFFC, count=1000000)
except UcError as e:
    sys.exit(f"crashed: {e} at pc={cpu.reg_read(UC_ARM_REG_PC):08x}")
word = lambda name, i=0: struct.unpack("<I", cpu.mem_read(sym[name] + 4 * i, 4))[0]
print("target_rpm =", word("target_rpm"), " gear =", cpu.mem_read(sym["gear"], 1)[0])
print("samples    =", *(f"{word('samples', i):08x}" for i in range(4)))
print("banner at  =", f"{sym['banner']:08x}")
```

</details>

## 정리

- `MEMORY`에는 칩에 있는 메모리를, `SECTIONS`에는 무엇을 어디에 놓을지를 적습니다.
- 초기값이 있는 변수는 주소가 둘입니다. `> SRAM`이 실행 주소, `AT > FLASH`가 저장 주소이고, 그 사이의 복사는 내 코드가 합니다.
- 보드를 멈추거나 값을 틀리게 만드는 실수 네 가지에 링커는 아무 말도 하지 않았습니다. `objdump -h`로 주소와 크기를 직접 봅니다.
- 별표를 빠뜨리면 고아 섹션이 생깁니다. `--orphan-handling=warn`으로 찾습니다.
- `ENTRY`는 CPU가 읽지 않습니다. CPU가 읽는 것은 벡터 테이블이고, 그래서 `KEEP`이 필요합니다.

다음 편은 [링커 스크립트 고급](/blog/embedded/modern-recipes/part3-05-linker-script-advanced)입니다. RAM에서 도는 함수나 두 번째 RAM처럼 섹션을 더할 때 복사 코드가 함께 해야 할 일을 봅니다.

## 근거 자료

- [GNU ld 매뉴얼](https://sourceware.org/binutils/docs/ld/) — *MEMORY Command*, *Output Section LMA*, *Input Section and Garbage Collection*, *Orphan Sections*
- STM32F405/407 매뉴얼 RM0090 Rev 23 — 2.3.1절의 SRAM 구성
- newlib 4.4.0 `libgloss/libnosys/sbrk.c`

## 관련 항목

- [3-03: ELF 파일 구조](/blog/embedded/modern-recipes/part3-03-elf-format) — 다 만든 파일만 보고 같은 실수를 찾는 방법과 자동 검사
- [3-06: 스타트업 코드 분석](/blog/embedded/modern-recipes/part3-06-startup-code) — `Reset_Handler`가 복사 말고 더 하는 일
- [3-10: Map 파일 분석](/blog/embedded/modern-recipes/part3-10-map-file-analysis) — 플래시와 RAM을 누가 많이 쓰는지 찾는 방법
- [Embedded C++ 1-07: 링커 스크립트](/blog/embedded/embedded-cpp/part1-07-linker-scripts) — C++가 만드는 섹션과 배치
