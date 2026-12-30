---
title: "첫 bare-metal 프로그램 작성 — Linker·Startup·main의 최소 구성"
slug: "embedded/modern-recipes/part4-01-first-baremetal"
date: 2026-04-13T09:35:00
description: "Nucleo-F411RE의 LED를 라이브러리 없이 0.5초마다 바꾸는 프로그램을 파일 세 개로 만듭니다. 켜지지 않으면 GDB로 값 여섯 개를 읽어, 벡터 테이블부터 핀까지 어디에서 멈췄는지 찾습니다."
series: "Modern Embedded Recipes"
seriesOrder: 35
tags: [recipes, bare-metal, led]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **"LED가 안 켜지면 코드를 고치기 전에 어디까지 왔는지부터 봅니다."** 전원에서 LED까지는 다섯 단계이고, 단계마다 읽어 볼 값이 있습니다. 처음으로 틀린 값이 나온 곳이 고칠 곳입니다.

## 어떤 상황에서 쓰나

새 보드를 받았습니다. 라이브러리 없이 LED 하나를 깜빡이는 프로그램을 짜서 올렸는데 아무 일도 일어나지 않습니다. 컴파일 오류도 없고, 굽는 도구도 성공했다고 합니다. UART도 아직 없으니 물어볼 곳이 없습니다.

첫 프로그램으로 LED를 고르는 이유는 준비할 것이 가장 적기 때문입니다. 핀 하나를 출력으로 바꾸고 0과 1을 쓰면 됩니다. 그래도 LED가 켜지려면 벡터 테이블, 시작 코드, 링커 스크립트, 클록, 핀 설정이 모두 맞아야 합니다. 하나만 틀려도 결과는 똑같이 "안 켜짐"입니다.

이 글은 Nucleo-F411RE(STM32F411RE, Cortex-M4)용 프로그램을 파일 세 개로 만들고, 안 켜질 때 어느 단계에서 멈췄는지 가립니다. 시작 코드와 링커 스크립트를 한 줄씩 읽는 일은 [3-06](/blog/embedded/modern-recipes/part3-06-startup-code)과 [3-04](/blog/embedded/modern-recipes/part3-04-linker-script-basics)에서 했습니다. 여기서는 필요한 만큼만 줄여 씁니다.

## 핵심 개념

### 최소 boot 흐름

리셋이 풀리면 CPU는 플래시의 맨 앞을 읽습니다. 첫 워드를 스택 포인터(SP)에 넣고, 둘째 워드가 가리키는 곳에서 실행을 시작합니다. 주소를 늘어놓은 이 배열이 벡터 테이블(vector table)입니다. 둘째 워드의 비트 0은 Thumb 명령이라는 표시라 항상 1이고, 실제로 뛰는 주소는 이 비트를 뺀 값입니다.

![위 줄은 CPU가 벡터 테이블을 읽고, Reset_Handler가 .data를 복사하고, main()이 GPIOA 클록을 켜고 PA5를 출력으로 바꿔 LED가 0.5초마다 바뀌는 순서. 아래 줄은 단계마다 볼 값으로 첫 두 워드와 PC·SP, blink_ms, AHB1ENR, MODER, ODR](/images/blog/modern-recipes/diagrams/part4-01-checkpoints.svg)

윗줄이 해야 할 일의 순서이고 아랫줄이 그 일을 했는지 알려 주는 값입니다. 앞 단계가 틀리면 뒤는 볼 필요가 없습니다.

### 보드마다 LED가 다릅니다

핀 번호와 켜지는 쪽은 보드의 회로가 정합니다. 아래는 Zephyr v4.2.0의 보드 정의 파일에 적힌 값입니다.

| 보드 | LED | 핀 | 켜지는 값 | 파일 |
|------|-----|------|---|------------|
| **Nucleo-F411RE** | LD2 | PA5 | 1 | `nucleo_f411re.dts` |
| Nucleo-F767ZI | LD1, LD2, LD3 | PB0, PB7, PB14 | 1 | `nucleo_f767zi.dts` |
| STM32F4 Discovery | LD3, LD4, LD5, LD6 | PD13, PD12, PD14, PD15 | 1 | `stm32f4_disco.dts` |
| WeAct Black Pill F411CE | 사용자 LED | PC13 | 0 | `blackpill_f411ce.dts` |

Black Pill은 핀이 0일 때 켜집니다. 계속 깜빡이는 프로그램이라면 차이가 없지만, 한 번 켜 두는 프로그램이라면 반대로 보입니다.

## 코드 예제

파일은 `startup.c`, `main.c`, `stm32f411.ld` 세 개입니다. 같은 폴더에 둡니다.

### 1. 벡터 테이블과 시작 코드

벡터 테이블을 `.isr_vector`라는 섹션에 따로 두는 것과, `main()`을 부르기 전에 하는 두 가지 일을 봅니다.
```c title="startup.c"
/* startup.c: what runs before main() */
#include <stdint.h>

extern uint32_t _estack;                      /* defined by stm32f411.ld */
extern uint32_t _sidata, _sdata, _edata, _sbss, _ebss;

int main(void);

void Default_Handler(void) { for (;;) { } }

void Reset_Handler(void)
{
    uint32_t *from = &_sidata;
    for (uint32_t *to = &_sdata; to < &_edata; ) *to++ = *from++;
    for (uint32_t *to = &_sbss; to < &_ebss; ) *to++ = 0;
    main();
    for (;;) { }                              /* main() must not return */
}

typedef void (*handler_t)(void);

__attribute__((section(".isr_vector"), used))
const handler_t vector_table[16] = {
    [0] = (handler_t)&_estack,                /* not code: the first stack pointer */
    [1] = Reset_Handler,
    [2 ... 15] = Default_Handler,             /* NMI, HardFault, ..., SysTick */
};
```

`Reset_Handler()`는 `main()`이 믿고 쓸 RAM을 준비합니다. 처음 값이 있는 전역 변수(`.data`)는 값을 플래시에서 복사하고, 나머지(`.bss`)는 0으로 채웁니다. [3-06](/blog/embedded/modern-recipes/part3-06-startup-code)의 것에서 `SystemInit()`과 C++ 생성자를 부르는 부분을 뺐습니다.

벡터 테이블은 코어가 정한 16칸만 채웠습니다. 주변장치 인터럽트를 켜려면 그 뒤에 칩의 벡터를 이어 붙여야 합니다. 없는 칸의 인터럽트가 걸리면 뒤에 놓인 코드를 주소로 읽습니다.

### 2. main — LED toggle

주소는 ST의 헤더 `stm32f411xe.h`(cmsis-device-f4 v2.6.10)에서 확인해 직접 적었습니다. `RCC_AHB1ENR`은 주변장치에 클록을 넣는 레지스터, `GPIOA_MODER`는 핀의 방향, `GPIOA_ODR`은 핀에 내보낼 값입니다.

```c title="main.c"
/* main.c: LD2 of Nucleo-F411RE is on PA5, high = on */
#include <stdint.h>

#define REG(address)   (*(volatile uint32_t *)(address))
#define RCC_AHB1ENR    REG(0x40023830)
#define GPIOA_MODER    REG(0x40020000)
#define GPIOA_ODR      REG(0x40020014)
#define SYST_CSR       REG(0xE000E010)
#define SYST_RVR       REG(0xE000E014)
#define SYST_CVR       REG(0xE000E018)

#define LED_PIN        5u
#define CORE_HZ        16000000u              /* HSI, the clock after reset */

uint32_t blink_ms = 500;                      /* comes from Flash through .data */

static void delay_ms(uint32_t ms)
{
    SYST_RVR = CORE_HZ / 1000u - 1u;
    SYST_CVR = 0;
    SYST_CSR = 5;                             /* core clock, no interrupt, on */
    while (ms > 0) {
        if (SYST_CSR & (1u << 16)) ms--;      /* COUNTFLAG: reached 0 since the last read */
    }
}

int main(void)
{
    RCC_AHB1ENR |= 1u << 0;                   /* GPIOA clock on */
    (void)RCC_AHB1ENR;                        /* give it time to start */

    GPIOA_MODER &= ~(3u << (LED_PIN * 2));
    GPIOA_MODER |= 1u << (LED_PIN * 2);       /* 01: output */

    for (;;) {
        GPIOA_ODR ^= 1u << LED_PIN;
        delay_ms(blink_ms);
    }
}
```

이 코드는 클록을 건드리지 않습니다. 리셋 뒤의 STM32F411은 칩 안의 16 MHz 발진기(HSI)로 돕니다. `delay_ms()`는 코어에 든 타이머 SysTick을 16,000번 세어 1 ms를 만듭니다. 그래서 **LED가 0.5초 켜지고 0.5초 꺼지면 코어 클록이 16 MHz라는 것까지** 확인됩니다. `nop`을 몇 번 도는 지연이라면 최적화 옵션에 따라 길이가 바뀌어 이런 판단을 할 수 없습니다.

`blink_ms`를 전역 변수로 둔 것도 일부러입니다. 500이라는 값은 `.data` 복사가 되어야 RAM에 들어갑니다. LED 하나가 시작 코드까지 함께 시험합니다.

### 3. Linker script 최소 골격

플래시 512 KB와 RAM 128 KB는 STM32F411RE의 크기입니다.

```text title="stm32f411.ld"
/* stm32f411.ld */
MEMORY
{
    FLASH (rx)  : ORIGIN = 0x08000000, LENGTH = 512K
    RAM   (rwx) : ORIGIN = 0x20000000, LENGTH = 128K
}

ENTRY(Reset_Handler)
_estack = ORIGIN(RAM) + LENGTH(RAM);

SECTIONS
{
    .isr_vector : { KEEP(*(.isr_vector)) } > FLASH
    .text : { *(.text*) *(.rodata*) . = ALIGN(4); } > FLASH

    .data : { . = ALIGN(4); _sdata = .; *(.data*) . = ALIGN(4); _edata = .; } > RAM AT > FLASH
    _sidata = LOADADDR(.data);

    .bss (NOLOAD) : { . = ALIGN(4); _sbss = .; *(.bss*) *(COMMON) . = ALIGN(4); _ebss = .; } > RAM
}

ASSERT(ADDR(.isr_vector) == ORIGIN(FLASH) && SIZEOF(.isr_vector) >= 16, "no vector table at the start of Flash")
```

마지막 `ASSERT`는 벡터 테이블이 플래시 맨 앞에 없으면 링크를 실패하게 합니다. 이 줄이 없으면 무슨 일이 생기는지는 [자주 보는 함정](#자주-보는-함정)에서 봅니다.

### 4. 빌드하고 굽기

빌드한 다음, 굽기 전에 바이너리의 첫 여덟 바이트를 찍어 봅니다.
```bash
arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -Og -g -Wall -Wextra -ffreestanding -nostdlib \
    -T stm32f411.ld -o blink.elf startup.c main.c
arm-none-eabi-objcopy -O binary blink.elf blink.bin
arm-none-eabi-size -A blink.elf
xxd -l 8 blink.bin
```

Arm GNU Toolchain 14.2의 결과에서 디버그 섹션을 뺐습니다.

```text
section           size        addr
.isr_vector         64   134217728
.text              176   134217792
.data                4   536870912
.bss                 0   536870916
00000000: 0000 0220 4300 0008                      ... C...
```

134217728은 `0x08000000`, 곧 플래시의 시작입니다. 바이너리의 첫 여덟 바이트를 뒤에서부터 네 개씩 읽으면 `0x20020000`과 `0x08000043`입니다. 앞은 RAM의 끝이고, 뒤는 `Reset_Handler`의 주소 `0x08000042`에 비트 0을 더한 값입니다. **보드에 올리기 전에 이 두 값부터 봅니다.** 첫 값이 `0x2000`으로, 둘째 값이 `0x0800`으로 시작하지 않으면 켜질 수 없습니다.

USB를 연결하고 둘 중 하나로 굽습니다.

```bash
st-flash --reset write blink.bin 0x08000000

openocd -f interface/stlink.cfg -f target/stm32f4x.cfg \
  -c "program blink.elf verify reset exit"
```

## 측정 / 동작 확인

LD2가 0.5초 켜지고 0.5초 꺼지면 끝입니다. 오실로스코프가 있다면 PA5에서 1 Hz 사각파가 보입니다. 아니라면 값을 읽습니다.

### 값 여섯 개로 멈춘 곳 찾기

보드의 ST-LINK로 CPU를 멈추고 값을 읽는 GDB 스크립트입니다. 앞의 그림과 번호가 같습니다.

```text title="where.gdb"
# where.gdb: how far did the program get? Attach first, then source this file.
set pagination off
printf "1 vectors     %08x %08x\n", *(unsigned *)0x08000000, *(unsigned *)0x08000004
printf "2 pc, sp      %08x %08x\n", $pc, $sp
info symbol $pc
printf "3 blink_ms    %u\n", blink_ms
printf "4 AHB1ENR     %08x\n", *(unsigned *)0x40023830
printf "5 MODER       %08x\n", *(unsigned *)0x40020000
printf "6 ODR         %08x\n", *(unsigned *)0x40020014
```

터미널 하나에서 `openocd -f interface/stlink.cfg -f target/stm32f4x.cfg`를 켜 두고, 다른 터미널에서 실행합니다. GDB가 붙으면 CPU가 멈춥니다. 다 본 뒤에는 보드의 리셋 버튼을 누릅니다.

```bash
arm-none-eabi-gdb -q -batch -ex "target extended-remote :3333" -x where.gdb blink.elf
```

GDB가 끝나도 CPU는 멈춘 채로 있습니다. 여섯째 줄처럼 여러 번 읽어야 할 때는 `-x where.gdb` 뒤에 `-ex "monitor resume"`을 더해, 읽을 때마다 다시 돌게 합니다.

위에서부터 보고, 처음으로 다른 줄에서 멈춥니다.

| 줄 | 맞는 값 | 다르면 |
|---|---|---|
| 1 | `20020000 08000043` | 둘 다 `ffffffff`: 플래시가 비어 있음. 다시 굽기. 다른 값: 벡터 테이블이 맨 앞에 없음 |
| 2 | PC가 `delay_ms`나 `main`, SP가 `2001ffxx` | PC가 `fffffffe`: CPU가 멈춘 상태(lockup). `Default_Handler`: 예외가 남. `1fffxxxx`: 칩에 든 부트로더로 켜짐, BOOT0 핀 확인 |
| 3 | `500` | `.data`를 복사하지 않음 |
| 4 | 비트 0이 1 | GPIOA의 클록을 켜지 않음 |
| 5 | `a8000400` | 비트 11:10이 `01`이 아님. 핀 번호나 시프트가 틀림 |
| 6 | `monitor resume`을 넣고 여러 번 읽으면 `00000020`과 `00000000`이 섞여 나옴 | 늘 같음: `delay_ms`에서 나오지 못함. SysTick 설정 확인 |

여섯 줄이 모두 맞는데 LED가 안 켜지면 코드가 아니라 핀입니다. 보드의 LED가 정말 PA5인지 앞의 표와 회로도에서 확인합니다. 깜빡이는 속도만 다르면 코어 클록이 16 MHz가 아닙니다. 부트로더가 먼저 실행되어 클록을 올려 두었을 때 이렇게 됩니다.

둘째 줄이 `Default_Handler`이면 어떤 예외인지 [10-04](/blog/embedded/modern-recipes/part10-04-hardfault-analysis)의 방법으로 찾습니다.

`MODER`의 `a8000400`에서 `a8`은 리셋 값입니다. PA13부터 PA15까지는 디버거가 쓰는 핀이라 처음부터 다른 모드로 되어 있습니다. `MODER`에 `0x400`을 통째로 쓰면 이 핀들이 입력으로 바뀌어 **디버거 연결이 끊깁니다.** 코드가 읽고, 필요한 두 비트만 고쳐 쓰는 이유입니다.

### 보드 없이 앞의 세 단계 보기

QEMU 11.2.0의 `netduinoplus2`로 같은 `blink.elf`를 돌려 볼 수 있습니다. STM32F405를 흉내 낸 보드이고 이 프로그램이 쓰는 주소는 F411과 같습니다.

```bash
qemu-system-arm -M netduinoplus2 -display none -monitor none -serial null \
  -kernel blink.elf -gdb tcp::3333
```

다른 터미널에서 앞의 GDB 명령을 그대로 실행하면 이렇게 나옵니다.

```text
1 vectors     20020000 08000043
2 pc, sp      0800009e 2001fff0
delay_ms + 26 in section .text
3 blink_ms    500
4 AHB1ENR     00000001
5 MODER       00000000
6 ODR         00000000
```

넷째 줄까지 맞습니다. 다섯째와 여섯째는 **프로그램이 틀린 것이 아니라 이 모델에 GPIO가 없어서** 0입니다. 쓴 값은 `-d unimp`를 더해 실행하면 볼 수 있습니다.

```text
GPIOA: unimplemented device write (size 4, offset 0x000, value 0x00000400)
GPIOA: unimplemented device write (size 4, offset 0x014, value 0x00000020)
```

`a8000400`은 GPIOA 자리에 리셋 값을 넣은 메모리를 두고 PC의 Unicorn에서 실행해 확인했습니다. LED와 깜빡이는 속도는 보드에서만 확인됩니다. 보드에서는 실행하지 않았습니다.

## 일부러 망가뜨려 봅니다

표를 믿을 수 있는지 세 군데를 하나씩 망가뜨리고 QEMU에서 같은 스크립트를 돌렸습니다. 첫째는 QEMU가 바로 끝나므로 `-S`로 시작 전에 멈춰 두고 읽었습니다.

| 망가뜨린 것 | 처음 다른 줄 | 나온 값 |
|---|---|---|
| `.isr_vector`의 이름을 바꾸고 `ASSERT`를 뺌 | 1 | `b508e7fe 4a0b4b0a` |
| `.data`를 복사하는 줄을 지움 | 3 | `0` |
| `RCC_AHB1ENR`을 켜는 줄을 지움 | 4 | `00000000` |

둘째 경우에 `main()`은 정상으로 도는데 `blink_ms`가 0이라 기다리지 않습니다. 보드였다면 LED가 너무 빨리 바뀌어 **흐리게 켜진 것처럼** 보입니다. QEMU는 RAM을 0으로 시작하므로 0이 나왔고, 보드라면 전원을 켤 때마다 다른 값일 수 있습니다.

## 자주 보는 함정

> ⚠️ 벡터 테이블의 섹션 이름이 다름

`startup.c`의 `.isr_vector`를 `.vectors`로 적어도 컴파일러와 링커는 아무 말을 하지 않습니다. 링커 스크립트가 모르는 섹션은 `.text` 뒤로 밀리고, 플래시의 맨 앞에는 코드가 옵니다. 앞의 `b508e7fe`는 주소가 아니라 명령입니다. `e7fe`는 `Default_Handler`의 무한 루프이고 `b508`은 `Reset_Handler`의 첫 `push`입니다.

그다음 CPU가 어떻게 되는지는 QEMU에 `-d int`를 주면 보입니다. 주요 줄만 옮겼습니다.

```text
Loaded reset SP 0xb508e7fe PC 0x4a0b4b0a from vector table
Taking exception 3 [Prefetch Abort] on CPU 0
...at fault address 0x4a0b4b0a
...BusFault with BFSR.STKERR
...loaded new PC 0xf8431b04
Taking exception 3 [Prefetch Abort] on CPU 0
...at fault address 0xf8431b04
qemu: fatal: Lockup: can't escalate 3 to HardFault (current priority -1)
```

1. 명령을 SP와 PC로 읽었습니다.
2. PC가 가리키는 곳에 코드가 없어 HardFault(예외 3)가 났습니다.
3. 레지스터를 스택에 저장하려는데 SP도 엉뚱해 저장하지 못했습니다(`STKERR`).
4. HardFault 핸들러의 주소도 테이블에서 읽는데, 그 자리도 코드입니다.
5. HardFault를 처리하다가 다시 fault가 났습니다. CPU는 더 할 수 있는 일이 없어 멈춥니다. 이 상태가 lockup입니다.

보드에서 PC가 `fffffffe`로 보이면 이 경우를 먼저 의심합니다. 링커 스크립트의 `ASSERT`가 있으면 보드에 올리기 전에 `no vector table at the start of Flash`로 멈춥니다.

> ⚠️ `MODER`에 OR만 함

핀 하나는 두 비트입니다. `00`이 입력, `01`이 출력, `10`이 대체 기능, `11`이 아날로그입니다. PA5는 리셋 뒤에 `00`이라 OR만 해도 됩니다. 그런데 부트로더나 앞선 코드가 `10`으로 바꿔 두었다면 OR한 결과는 `11`이 되어 LED가 켜지지 않습니다. 두 비트를 지우고 나서 씁니다.

> ⚠️ 클록을 켠 바로 다음 줄에서 레지스터를 씀

클록을 켜는 쓰기가 끝나기 전에 GPIO에 쓰면 그 값이 사라질 수 있습니다. `main.c`의 `(void)RCC_AHB1ENR;`은 켠 레지스터를 다시 읽어 그 틈을 메웁니다. ST의 HAL도 `__HAL_RCC_GPIOA_CLK_ENABLE()`에서 같은 레지스터를 다시 읽습니다.

> ⚠️ `cannot find -lc`

C 라이브러리가 없는 툴체인에서 `-nostdlib` 대신 `-nostartfiles`만 주면 나옵니다. Homebrew의 `arm-none-eabi-gcc`가 그렇습니다. 이 프로그램은 C 라이브러리를 쓰지 않으므로 `-nostdlib`로 충분합니다. `printf`나 `malloc`이 필요해지면 newlib이 든 Arm GNU Toolchain을 씁니다.

## 정리

- 전원에서 LED까지는 벡터 테이블, 시작 코드, 클록, 핀 설정, 반복의 다섯 단계입니다.
- 굽기 전에는 `.bin`의 첫 여덟 바이트를, 구운 뒤에는 `where.gdb`의 여섯 줄을 봅니다. 처음 틀린 줄이 고칠 곳입니다.
- 0.5초로 정확히 깜빡이면 `.data` 복사와 16 MHz 클록까지 맞는 것입니다.
- 섹션 이름이 틀려도 링크는 성공합니다. `ASSERT` 한 줄이 이것을 빌드 오류로 바꿉니다.

다음 편은 [4-02: 레지스터 직접 접근](/blog/embedded/modern-recipes/part4-02-mmio-access)입니다. 여기서 그냥 쓴 `volatile`과 읽고 고쳐 쓰기가, 최적화를 켜거나 인터럽트가 끼어들면 어떻게 되는지 봅니다.

## 참고 자료

- [RM0383](https://www.st.com/resource/en/reference_manual/rm0383-stm32f411xce-advanced-armbased-32bit-mcus-stmicroelectronics.pdf) Rev 4 — 2.4절(부팅 위치와 BOOT0), 6.2절(리셋 뒤의 HSI), 8.4.1절(`GPIOx_MODER`와 리셋 값)
- [Armv7-M Architecture Reference Manual](https://developer.arm.com/documentation/ddi0403/latest/) DDI 0403E.b — B1.5.5(`TakeReset()`), B1.5.15(lockup과 `0xFFFFFFFE`), B3.3(SysTick)
- [Zephyr v4.2.0의 보드 정의](https://github.com/zephyrproject-rtos/zephyr/tree/v4.2.0/boards) — LED의 핀

## 관련 항목

- [3-06: 스타트업 코드 분석](/blog/embedded/modern-recipes/part3-06-startup-code) — 이 글에서 뺀 FPU와 C++ 생성자까지
- [3-04: 링커 스크립트](/blog/embedded/modern-recipes/part3-04-linker-script-basics) — `KEEP`과 `AT >`를 하나씩 빼 본 결과
- [1-03: GPIO 내부 구조](/blog/embedded/modern-recipes/part1-03-gpio-internals) — `MODER`가 바꾸는 회로
- [4-03: GPIO 드라이버](/blog/embedded/modern-recipes/part4-03-gpio-driver) — 핀을 여러 개 쓰게 될 때
