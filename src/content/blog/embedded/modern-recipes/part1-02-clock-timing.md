---
title: "임베디드 클럭과 타이밍 — Skew·Jitter·PLL 분석"
slug: "embedded/modern-recipes/part1-02-clock-timing"
date: 2026-04-10T09:02:00
description: "시리얼이 깨지고 1초 지연이 3초가 될 때, 틀린 배수로 크리스털·PLL·SystemCoreClock·APB 분주 가운데 원인을 가립니다. 몇 %만 틀리면 UART의 오차 한도로, 빠른 통신만 깨지면 setup time의 여유로 판단합니다."
series: "Modern Embedded Recipes"
seriesOrder: 2
tags: [recipes, clock, timing, pll]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **시리얼 글자가 깨지면 1초 지연도 함께 재 봅니다.** 둘이 같은 배수로 틀리면 코드가 믿는 CPU 클록과 실제 클록이 다른 것입니다. 시리얼만 틀리면 버스 분주나 USART 설정을 봅니다. 틀린 배수를 알면 어느 설정이 잘못됐는지까지 좁혀집니다.

## 어떤 상황에서 쓰나

다른 보드에서 잘 돌던 펌웨어를 새 보드에 옮겼습니다. 새 보드의 8 MHz 크리스털에 맞춰 클록 설정도 고쳤습니다. 그런데 시리얼 터미널에는 알 수 없는 글자만 나오고, 1초마다 깜빡여야 할 LED는 3초마다 깜빡입니다.

MCU는 크리스털 하나의 진동을 곱하고 나눠 CPU, 타이머, 통신에 쓸 클록을 모두 만듭니다. 그래서 앞쪽 설정 하나가 틀리면 뒤의 여러 곳이 한꺼번에 어긋납니다. 이 글의 질문은 **틀린 곳이 어디인지 어떻게 찾나**입니다.

1. 같은 펌웨어를 다섯 가지로 고장 내고, 시간과 통신 속도가 몇 배로 틀리는지 잽니다.
2. 그 배수로 원인을 거꾸로 찾는 표를 만듭니다.
3. 배수가 아니라 몇 %만 틀릴 때와, 주파수는 맞는데 빠른 통신만 깨질 때를 따로 봅니다.

지금 고장을 찾는 중이라면 [배수로 원인 찾기](#배수로-원인-찾기)부터 봐도 됩니다. 고장 실험은 QEMU 11.2.0의 STM32L475 보드에서 했습니다. 이 가상 보드는 클록 레지스터에 쓴 값으로 CPU와 USART의 주파수를 계산하기 때문입니다. 뒤에 나오는 168 MHz 설정은 이 시리즈의 기준 칩인 STM32F407용입니다. 실제 보드에서는 실행하지 않았습니다.

## 세 값이 어긋나는 자리

클록을 볼 때는 값 세 개를 따로 생각해야 합니다.

| 값 | 어디에 있나 | 틀리는 이유 |
|---|---|---|
| 코드가 믿는 값 | 변수 `SystemCoreClock`, 상수 `HSE_VALUE` | 다른 보드의 상수를 그대로 씀, 갱신을 잊음 |
| 레지스터의 설정 | RCC(Reset and Clock Control) 레지스터 | 설정 코드가 실행되지 않음, 곱하고 나누는 값이 틀림 |
| 실제 주파수 | 핀과 전선 위 | 크리스털이 다른 부품임, 내부 발진기의 오차 |

HSE(High-Speed External)는 보드에 붙인 외부 크리스털이나 클록 입력입니다. PLL(Phase-Locked Loop)은 입력 주파수에 맞춰 더 빠른 클록을 만드는 회로로, 나누고 곱하는 값을 레지스터로 정합니다. 그 결과가 시스템 전체의 기준인 SYSCLK입니다. 주변장치로 가는 버스 APB(Advanced Peripheral Bus)는 SYSCLK를 한 번 더 나눠 씁니다. 이렇게 클록을 정수로 나누는 것을 분주라고 합니다.

![8 MHz 크리스털이 PLL에서 80 MHz SYSCLK가 되고, 한 갈래는 1초를 세는 SysTick으로, 다른 갈래는 APB2 분주를 거쳐 USART1로 가는 클록 경로. 크리스털과 PLL의 고장은 두 갈래 모두에, 코드가 믿는 값의 고장도 SysTick과 USART1 모두에, APB2 분주의 고장은 USART1에만 영향을 줌](/images/blog/modern-recipes/diagrams/part1-02-clock-faults.svg)

그림에서 갈래가 둘로 나뉘는 것이 핵심입니다. SysTick은 Cortex-M에 들어 있는 타이머로 SYSCLK 쪽을 셉니다. USART는 클록 선을 쓰는 통신도 할 수 있는 UART로, APB2를 거친 클록을 나눠 통신 속도(baud)를 만듭니다. 고장이 갈라지기 앞에 있으면 둘 다 틀리고, 뒤에 있으면 한쪽만 틀립니다.

코드가 믿는 값도 두 곳에 함께 쓰입니다. 실험에 쓸 펌웨어의 두 줄입니다.

```c
USART1->BRR = (SystemCoreClock + 57600u) / 115200u;   /* wrong once APB2 is divided */
SysTick_Config(SystemCoreClock / 20u);                /* one tick = 50 ms */
```

`BRR`은 USART가 클록을 나누는 값입니다. 57600은 115200의 절반으로, 나눗셈을 반올림하려고 더했습니다. 두 줄 모두 `SystemCoreClock`이 실제 주파수와 같다고 믿고 계산합니다. `SystemCoreClock`은 주파수를 재는 기능이 아니라 그냥 변수입니다.

## 다섯 가지로 고장 내 보기

펌웨어는 켜지면 클록 레지스터를 읽어 한 줄로 알리고, 1초를 셀 때마다 `tick`을 한 줄씩 보냅니다. PC에서는 그 줄이 도착한 간격을 잽니다. 정상일 때의 출력입니다.

```text
SYSCLK=PLL PLL input=HSE M=1 N=20 R=2 APB2=/1 SystemCoreClock=80000000 BRR=694
tick 2000: 0.995 s since the previous line
tick 3000: 1.001 s since the previous line
stm32l4x5_usart_update_params USART: speed: 115273, parity: N, data bits: 8, stop bits: 1
```

첫 줄은 레지스터에서 읽은 설정입니다. `M`·`N`·`R`은 PLL이 나누고, 곱하고, 다시 나누는 값이어서 8 MHz ÷ 1 × 20 ÷ 2 = 80 MHz입니다.

`tick` 뒤의 숫자는 펌웨어가 센 ms이고, 그 옆이 PC의 시계로 잰 시간입니다. 마지막 줄은 QEMU의 로그에서 옮긴 것으로, QEMU가 클록과 `BRR`로 계산한 통신 속도입니다. 이제 한 번에 하나씩 고장 냅니다.

| 고장 | `SystemCoreClock` | 실제 SYSCLK | 펌웨어의 1초 | 실제 baud |
|---|---:|---:|---:|---:|
| 없음 | 80 MHz | 80 MHz | 1.00초 | 115,273 |
| `HSE_VALUE`가 25 MHz로 남음 | 250 MHz | 80 MHz | 3.13초 | 36,866 |
| 8 MHz 자리에 4 MHz 크리스털 | 80 MHz | 40 MHz | 2.00초 | 57,636 |
| PLL 전환을 빠뜨리고 80 MHz라고 적음 | 80 MHz | 4 MHz | 20.0초 | 5,763 |
| PLL로 바꾼 뒤 `SystemCoreClock`을 갱신하지 않음 | 4 MHz | 80 MHz | 0.05초 | 2,285,714 |
| APB2를 4로 나누고 `BRR` 계산은 그대로 둠 | 80 MHz | 80 MHz | 1.00초 | 28,818 |

실제 SYSCLK 열은 가상 보드의 크리스털 값에 레지스터의 곱셈과 나눗셈을 적용한 값입니다. STM32L475는 리셋 뒤 4 MHz 내부 발진기로 시작하므로(RM0351 Rev 11 6.2절), PLL로 바꾸지 않으면 4 MHz에 머뭅니다.

`HSE_VALUE`부터 `SystemCoreClock`까지 네 줄에서는 시간과 baud가 **같은 배수로** 틀립니다. 1초가 3.13배로 늘면 baud는 3.13분의 1이 됩니다. 마지막 줄은 다릅니다. 시간은 정확한데 baud만 4분의 1입니다.

<details>
<summary>펌웨어와 측정 스크립트 전체, 실행 방법</summary>

```c title="clockcheck.c"
#include "stm32l4xx.h"

#ifndef APB2_DIV
#define APB2_DIV 1
#endif

static volatile uint32_t ms;
void SysTick_Handler(void) { ms += 50u; }

#ifndef SKIP_PLL
/* Every wait gives up after a while. */
static int wait_set(volatile uint32_t *reg, uint32_t mask, uint32_t want)
{
    for (uint32_t n = 0; n < 1000000u; n++)
        if ((*reg & mask) == want)
            return 0;
    return -1;
}

/* HSE 8 MHz / 1 x 20 / 2 = 80 MHz */
static int clock_80mhz(void)
{
    FLASH->ACR = (FLASH->ACR & ~FLASH_ACR_LATENCY) | FLASH_ACR_LATENCY_4WS;
    (void)FLASH->ACR;                     /* QEMU has no FLASH_ACR, so no check here */
    RCC->CR |= RCC_CR_HSEON;
    if (wait_set(&RCC->CR, RCC_CR_HSERDY, RCC_CR_HSERDY)) return -1;
    RCC->PLLCFGR = RCC_PLLCFGR_PLLSRC_HSE | (0u << RCC_PLLCFGR_PLLM_Pos)
                 | (20u << RCC_PLLCFGR_PLLN_Pos) | (0u << RCC_PLLCFGR_PLLR_Pos)
                 | RCC_PLLCFGR_PLLREN;
    RCC->CR |= RCC_CR_PLLON;
    if (wait_set(&RCC->CR, RCC_CR_PLLRDY, RCC_CR_PLLRDY)) return -2;
    RCC->CFGR = (APB2_DIV == 4 ? RCC_CFGR_PPRE2_DIV4 : RCC_CFGR_PPRE2_DIV1) | RCC_CFGR_SW_PLL;
    return wait_set(&RCC->CFGR, RCC_CFGR_SWS, RCC_CFGR_SWS_PLL) ? -3 : 0;
}
#endif

static void putch(char c)
{
    while (!(USART1->ISR & USART_ISR_TXE)) { }
    USART1->TDR = (uint8_t)c;
}
static void put(const char *s) { while (*s) putch(*s++); }
static void putn(const char *name, uint32_t v)
{
    char b[11], *p = b + 10;
    *p = 0;
    do *--p = (char)('0' + v % 10u); while (v /= 10u);
    put(name);
    put(p);
}

static void uart_start(void)
{
    RCC->APB2ENR |= RCC_APB2ENR_USART1EN;
    (void)RCC->APB2ENR;
    USART1->BRR = (SystemCoreClock + 57600u) / 115200u;   /* wrong once APB2 is divided */
    USART1->CR1 = USART_CR1_TE | USART_CR1_UE;
}

/* What the registers say, without using HSE_VALUE or SystemCoreClock. */
static void report(void)
{
    static const char *const src[] = { "MSI", "HSI16", "HSE", "PLL" };
    static const char *const in[] = { "none", "MSI", "HSI16", "HSE" };
    uint32_t cfgr = RCC->CFGR, pll = RCC->PLLCFGR;
    uint32_t ppre2 = (cfgr & RCC_CFGR_PPRE2) >> RCC_CFGR_PPRE2_Pos;
    put("SYSCLK=");
    put(src[(cfgr & RCC_CFGR_SWS) >> RCC_CFGR_SWS_Pos]);
    put(" PLL input=");
    put(in[(pll & RCC_PLLCFGR_PLLSRC) >> RCC_PLLCFGR_PLLSRC_Pos]);
    putn(" M=", ((pll & RCC_PLLCFGR_PLLM) >> RCC_PLLCFGR_PLLM_Pos) + 1u);
    putn(" N=", (pll & RCC_PLLCFGR_PLLN) >> RCC_PLLCFGR_PLLN_Pos);
    putn(" R=", (((pll & RCC_PLLCFGR_PLLR) >> RCC_PLLCFGR_PLLR_Pos) + 1u) * 2u);
    putn(" APB2=/", ppre2 < 4u ? 1u : 2u << (ppre2 - 4u));
    putn(" SystemCoreClock=", SystemCoreClock);
    putn(" BRR=", USART1->BRR);
    put("\r\n");
}

int main(void)
{
    int rc = 0;
#ifdef SKIP_PLL
    SystemCoreClock = 80000000u;          /* a constant that nobody made true */
#else
    rc = clock_80mhz();
#ifndef SKIP_UPDATE
    SystemCoreClockUpdate();
#endif
#endif
    uart_start();
    if (rc) { putn("clock failed at step ", (uint32_t)-rc); put("\r\n"); }
    SysTick_Config(SystemCoreClock / 20u);        /* one tick = 50 ms */
    report();
    for (uint32_t next = 1000u;; next += 1000u) {
        while ((int32_t)(ms - next) < 0) __WFI();
        putn("tick ", next);
        put("\r\n");
    }
}

/* ---- minimal startup: vectors, .data, .bss ---- */
extern uint32_t _estack, _sidata, _sdata, _edata, _sbss, _ebss;
void Reset_Handler(void)
{
    for (uint32_t *s = &_sidata, *d = &_sdata; d < &_edata;) *d++ = *s++;
    for (uint32_t *d = &_sbss; d < &_ebss;) *d++ = 0;
    main();
    for (;;) { }
}
static void hang(void) { for (;;) { } }
__attribute__((section(".vectors"), used)) void *const vectors[16] = {
    &_estack, Reset_Handler, hang, hang, hang, hang, hang, 0, 0, 0, 0, hang, hang, 0, hang,
    SysTick_Handler,
};
```

```text title="l475.ld"
ENTRY(Reset_Handler)
MEMORY { FLASH (rx) : ORIGIN = 0x08000000, LENGTH = 1024K
         RAM  (rwx) : ORIGIN = 0x20000000, LENGTH = 96K }
_estack = ORIGIN(RAM) + LENGTH(RAM);
SECTIONS {
  .text : { KEEP(*(.vectors)) *(.text*) *(.rodata*) . = ALIGN(4); } > FLASH
  _sidata = LOADADDR(.data);
  .data : { _sdata = .; *(.data*) . = ALIGN(4); _edata = .; } > RAM AT > FLASH
  .bss  : { _sbss = .; *(.bss*) *(COMMON) . = ALIGN(4); _ebss = .; } > RAM
}
```

도착 간격을 재는 스크립트는 표준 입력만 읽습니다. 실제 보드라면 시리얼 포트의 출력을 넣어도 됩니다.

```python title="rate.py"
import sys, time

last = None
for line in sys.stdin:
    now = time.monotonic()
    line = line.rstrip()
    if not line.startswith("tick"):
        print(line, flush=True)
        continue
    if last is not None:
        print(f"{line}: {now - last:.3f} s since the previous line", flush=True)
    last = now
```

헤더와 `system_stm32l4xx.c`는 [cmsis-device-l4 v1.7.4](https://github.com/STMicroelectronics/cmsis-device-l4/tree/v1.7.4)와 [CMSIS 5.9.0](https://github.com/ARM-software/CMSIS_5/tree/5.9.0)의 것이고, 컴파일러는 Arm GNU Toolchain 14.2.Rel1입니다.

```bash
arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -O2 -Wall -Wextra -DSTM32L475xx \
  -Icmsis-device-l4/Include -ICMSIS_5/CMSIS/Core/Include \
  -nostartfiles -T l475.ld --specs=nosys.specs \
  clockcheck.c cmsis-device-l4/Source/Templates/system_stm32l4xx.c -o clockcheck.elf
qemu-system-arm -M b-l475e-iot01a -kernel clockcheck.elf -display none -monitor none \
  -global stm32l4x5-rcc.hse_frequency=8000000 \
  -trace stm32l4x5_usart_update_params -D usart.log -serial stdio | python3 rate.py
```

고장은 컴파일 옵션 `-DHSE_VALUE=25000000U`, `-DSKIP_PLL`, `-DSKIP_UPDATE`, `-DAPB2_DIV=4`를 하나씩 더해 만듭니다. 4 MHz 크리스털은 `hse_frequency=4000000`으로 바꿉니다. baud는 `usart.log`의 마지막 줄에 있습니다.

QEMU는 baud가 틀려도 글자를 그대로 전달합니다. 그래서 깨진 글자는 아래에서 따로 계산했습니다. ready 비트는 켜자마자 1이 되므로 크리스털이 자리 잡거나 PLL이 고정되는 시간도 없습니다. flash의 wait state 레지스터는 구현되어 있지 않습니다.

</details>

## 배수로 원인 찾기

먼저 두 가지를 잽니다. 1초 지연은 LED를 열 번 깜빡이게 하고 스톱워치로 재도 충분합니다. 다만 `HAL_Delay()`처럼 `SystemCoreClock`으로 설정한 SysTick이 세는 지연이어야 합니다. 횟수를 맞춰 둔 빈 반복문은 `SystemCoreClock`을 쓰지 않으므로 아래 표에 맞지 않습니다.

통신 속도는 로직 애널라이저로 가장 짧은 펄스의 폭을 잽니다. 115200 baud라면 8.68 µs입니다.

| 1초 지연 | 통신 속도 | 의심할 곳 |
|---|---|---|
| 틀림 | 같은 배수로 틀림 | 코드가 믿는 CPU 클록이 실제와 다름. 아래 배수 표로 |
| 틀림 | 다른 배수로 틀림 | 고장이 둘 이상임. 통신의 배수를 지연의 배수로 나눠 봄 |
| 맞음 | 2·4·8·16배로 틀림 | APB 분주와 `BRR` 계산이 서로 다름. 느리면 분주를 빼고 계산한 것 |
| 맞음 | 그 밖의 배수로 틀림 | 클록을 바꾸기 전에 USART를 설정하고 다시 하지 않음. USART의 클록 소스를 따로 고르는 칩(STM32L4·H7 등)이면 그 선택도 봄([PE 3-08](/blog/embedded/performance-engineering/part3-08-peripheral-clock)) |
| 틀림 | 맞음 | SysTick 설정. 클록을 바꾸기 전에 설정했거나, STM32F4에서 CPU 클록을 8로 나눈 클록을 고름(RM0090 Rev 23 7.2절) |
| 맞음 | 맞음 | 클록 문제가 아님. 데이터 비트·패리티·배선을 [10-05](/blog/embedded/modern-recipes/part10-05-uart-not-printing)의 순서로 봄 |

둘째 줄의 예로, 앞의 펌웨어에 `HSE_VALUE` 25 MHz와 APB2 분주 고장을 함께 넣으면 지연은 3.125배 길고 baud는 12.5배 느립니다. 12.5 ÷ 3.125 = 4이므로 `HSE_VALUE`를 고쳐도 APB의 4분주가 남습니다.

첫 줄이라면 배수가 다음 단서입니다. 배수는 `코드가 믿는 값 ÷ 실제 값`입니다. 그래서 디버거로 읽은 `SystemCoreClock`을 배수로 나누면 실제 주파수가 나옵니다. 자주 나오는 비율은 다음과 같습니다.

| 1초가 이만큼 걸림 | 흔한 비율 | 원인 |
|---:|---|---|
| 3.125초 | 25 ÷ 8 | `HSE_VALUE`는 25 MHz, 크리스털은 8 MHz |
| 10.5초 | 168 ÷ 16 | STM32F407이 내부 16 MHz로 도는데 168 MHz라고 믿음 |
| 0.095초 | 16 ÷ 168 | 168 MHz로 올린 뒤 `SystemCoreClock`이 처음 값 16 MHz에 머묾 |
| 2초 | 8 ÷ 4 | 크리스털이 절반 주파수의 부품임 |

### 깨진 글자도 단서입니다

측정 장비가 없어도 방향은 알 수 있습니다. 받는 쪽은 115200 baud의 간격으로 선을 읽는데, 보내는 쪽이 느리면 한 비트를 여러 비트로 읽기 때문입니다. 11바이트 `tick 1000\r\n`을 여러 속도로 보내고 115200으로 읽는 과정을 계산했습니다. framing error는 바이트 끝의 정지 비트가 1이어야 하는데 0으로 읽힌 횟수입니다.

```text
$ python3 seen.py
correct   11 bytes   0 framing errors  b'tick 1000\r\n'
+2%       11 bytes   0 framing errors  b'tick 1000\r\n'
+4%        9 bytes   1 framing errors  b'tZ\xac\x0b\x8a0\x82\r\xe1'
+6%        9 bytes   7 framing errors  b'\xb4\xda\xac\x0b\x8a\xb0\x82\x8d\xe1'
/2        16 bytes   8 framing errors  b'`f\x9e\x1e\xe6\xe6\x06\x98\xe0\x18\x18\x18\x98\x1e\x98\x80'
/3.125    18 bytes  10 framing errors  b'\x00\xfc\x1c\xe0\x1c\x00\x1c\x1c\x1c\xe0\x00\xe0\xe0\xe0\xe0\xfc\xe0\x00'
/20       31 bytes  31 framing errors  b'\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00'
x20        1 bytes   0 framing errors  b'\xf1'
```

- **보낸 것보다 글자가 많이 옵니다:** 보내는 쪽이 느립니다. 열 배 넘게 느리면 0x00만 줄줄이 옵니다.
- **글자가 훨씬 적게 옵니다:** 보내는 쪽이 빠릅니다.
- **글자 수는 비슷한데 틀린 글자가 섞입니다:** 몇 % 차이입니다. 위의 4%에서는 11개를 보내 9개가 왔습니다. [몇 %만 틀릴 때](#몇-만-틀릴-때)로 갑니다.

배수를 짐작했다면 고치기 전에 PC 쪽을 맞춰 확인할 수 있습니다. 3.125배 느리다고 생각되면 터미널의 속도를 115200 ÷ 3.125 = 36864로 바꿉니다. 글자가 읽히면 짐작이 맞은 것이고, 펌웨어가 보내는 클록 보고도 그대로 읽을 수 있습니다. 

표준이 아닌 속도를 받아들이는 터미널과 USB-시리얼 변환기가 필요합니다. pyserial의 `miniterm`은 임의의 속도를 받습니다. 변환기는 칩마다 달라서, Linux 드라이버는 FTDI와 CH340에는 가까운 분주를 계산해 주지만 CP2102에서는 36864를 38400으로 바꿉니다([`cp210x.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/usb/serial/cp210x.c)). 그래서 글자가 읽히지 않아도 짐작이 틀렸다고 단정하지 않습니다.

<details>
<summary>받는 쪽을 계산하는 seen.py</summary>

수신기는 비트마다 16번 읽고, 그 가운데 8·9·10번째의 다수결로 값을 정합니다. STM32F4 USART의 방식을 따랐고 잡음은 넣지 않았습니다. 실제 수신기가 내보내는 글자는 이와 조금 다를 수 있습니다.

```python title="seen.py"
"""What a 115200 8N1 receiver reads when the sender runs at another speed."""
MINE = 115200.0

def line(data, baud):                       # level of the wire at time t
    bits = [1] * 12                         # idle first
    for byte in data:
        bits += [0] + [byte >> i & 1 for i in range(8)] + [1]
    def level(t):
        i = int(t * baud)
        return bits[i] if i < len(bits) else 1
    return level, len(bits) / baud

def receive(data, baud):
    level, end = line(data, baud)
    step, t, out, bad = 1 / (16 * MINE), 0.0, bytearray(), 0
    while t < end:
        if level(t):                        # wait for a start bit
            t += step
            continue
        def vote(bit):                      # samples 8, 9, 10 of each bit
            return sum(level(t + (16 * bit + k) * step) for k in (7, 8, 9)) >= 2
        if vote(0):                         # start bit vanished: noise
            t += step
            continue
        out.append(sum(vote(1 + i) << i for i in range(8)))
        bad += not vote(9)                  # stop bit must be 1
        t += (16 * 9 + 10) * step
        while t < end and not level(t):     # line still low after a bad stop bit
            t += step
    return bytes(out), bad

text = b"tick 1000\r\n"
for name, baud in (("correct", 115273), ("+2%", 115200 * 1.02), ("+4%", 115200 * 1.04),
                   ("+6%", 115200 * 1.06), ("/2", 57636), ("/3.125", 36866),
                   ("/20", 5763), ("x20", 2285714)):
    got, bad = receive(text, baud)
    print(f"{name:8s} {len(got):3d} bytes  {bad:2d} framing errors  {got!r}")
```

</details>

### 레지스터까지 읽어 확정합니다

배수로 짐작한 뒤에는 디버거나 위 펌웨어의 보고로 레지스터를 읽습니다. 고장 난 펌웨어 세 개가 보낸 첫 줄입니다.

```text
SYSCLK=PLL PLL input=HSE M=1 N=20 R=2 APB2=/1 SystemCoreClock=250000000 BRR=2170
SYSCLK=PLL PLL input=HSE M=1 N=20 R=2 APB2=/1 SystemCoreClock=80000000 BRR=694
SYSCLK=MSI PLL input=none M=1 N=16 R=2 APB2=/1 SystemCoreClock=80000000 BRR=694
```

- **첫 줄**은 레지스터로 계산하면 8 ÷ 1 × 20 ÷ 2 = 80 MHz인데 변수는 250 MHz입니다. 변수를 만든 상수 `HSE_VALUE`가 틀렸습니다.
- **셋째 줄**은 PLL을 쓴다고 믿었는데 `SYSCLK=MSI`, 곧 리셋 직후의 내부 발진기로 돌고 있습니다. 설정 코드가 실행되지 않았거나 중간에 포기한 것입니다.
- **둘째 줄**은 정상과 똑같습니다. 4 MHz 크리스털을 붙인 경우입니다. 레지스터에는 크리스털의 주파수가 적혀 있지 않으므로, 여기서부터는 밖에서 재야 합니다.

크리스털이 의심되면 부품에 찍힌 숫자를 먼저 봅니다. 그다음에는 클록을 핀으로 내보내는 MCO(Microcontroller Clock Output)를 스코프로 잽니다. 설정은 [4-04](/blog/embedded/modern-recipes/part4-04-clock-setup#측정--동작-확인)에 있습니다.

스코프가 없다면 STM32F407은 칩 안에서도 대강 잴 수 있습니다. 내부 발진기로 도는 동안 HSE를 `RTCPRE`로 나눈 클록(HSE_RTC)을 TIM11의 입력 캡처에 연결해 두 발진기의 비를 셉니다(RM0090 7.2.11절). 내부 발진기의 오차가 몇 %여도 8 MHz와 25 MHz는 충분히 구분됩니다.

## STM32F407에서 같은 고장이 나는 이유

처음에 본 3초짜리 LED는 STM32F407에서 기본값을 그대로 써도 생깁니다. ST가 주는 `system_stm32f4xx.c`는 `HSE_VALUE`의 기본값이 25 MHz인데([50~52행](https://github.com/STMicroelectronics/cmsis-device-f4/blob/v2.6.10/Source/Templates/system_stm32f4xx.c#L50-L52)), STM32F4-Discovery 보드의 크리스털은 8 MHz입니다.

아래는 8 MHz 크리스털로 168 MHz를 만드는 코드입니다. 클록 값은 STM32CubeF4 v1.28.3의 Discovery 예제(`GPIO_EXTI`의 `SystemClock_Config()`)와 같습니다.

```c title="clock168.c"
#include "stm32f4xx.h"

/* STM32F407: 8 MHz HSE -> PLL -> 168 MHz SYSCLK, AHB /1, APB1 /4, APB2 /2. */
void clock_168mhz(void)
{
    RCC->CR |= RCC_CR_HSION;
    while (!(RCC->CR & RCC_CR_HSIRDY)) { }
    RCC->CFGR = (RCC->CFGR & ~RCC_CFGR_SW) | RCC_CFGR_SW_HSI;
    while ((RCC->CFGR & RCC_CFGR_SWS) != RCC_CFGR_SWS_HSI) { }
    RCC->CR &= ~RCC_CR_PLLON;
    while (RCC->CR & RCC_CR_PLLRDY) { }

    RCC->APB1ENR |= RCC_APB1ENR_PWREN;          /* PWR clock */
    (void)RCC->APB1ENR;                         /* let the enable take effect */
    PWR->CR |= PWR_CR_VOS;                      /* regulator Scale 1 */

    RCC->CR |= RCC_CR_HSEON;
    while (!(RCC->CR & RCC_CR_HSERDY)) { }

    FLASH->ACR = FLASH_ACR_ICEN | FLASH_ACR_DCEN | FLASH_ACR_PRFTEN
               | FLASH_ACR_LATENCY_5WS;         /* before the clock goes up */
    while ((FLASH->ACR & FLASH_ACR_LATENCY) != FLASH_ACR_LATENCY_5WS) { }

    RCC->PLLCFGR = (8u   << RCC_PLLCFGR_PLLM_Pos)   /* 8 MHz / 8   = 1 MHz   */
                 | (336u << RCC_PLLCFGR_PLLN_Pos)   /* 1 MHz x 336 = 336 MHz */
                 | (0u   << RCC_PLLCFGR_PLLP_Pos)   /* 0 = /2  -> 168 MHz    */
                 | (7u   << RCC_PLLCFGR_PLLQ_Pos)   /* 336 / 7 = 48 MHz      */
                 | RCC_PLLCFGR_PLLSRC_HSE;

    RCC->CR |= RCC_CR_PLLON;
    while (!(RCC->CR & RCC_CR_PLLRDY)) { }

    RCC->CFGR = (RCC->CFGR & ~(RCC_CFGR_HPRE | RCC_CFGR_PPRE1 | RCC_CFGR_PPRE2))
              | RCC_CFGR_HPRE_DIV1 | RCC_CFGR_PPRE1_DIV4 | RCC_CFGR_PPRE2_DIV2;

    RCC->CFGR = (RCC->CFGR & ~RCC_CFGR_SW) | RCC_CFGR_SW_PLL;
    while ((RCC->CFGR & RCC_CFGR_SWS) != RCC_CFGR_SWS_PLL) { }
    SystemCoreClockUpdate();
}
```

이 함수를 부른 뒤 `SystemCoreClock`, SysTick의 reload, `BRR`을 USART2로 내보내는 짧은 `main()`을 붙였습니다. `HSE_VALUE`만 달리해 두 번 빌드하고, Renode 1.17.1의 `stm32f4_discovery-kit`에서 출력을 받았습니다. `clock168.c`는 다음과 같이 빌드합니다.

```bash
arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -O2 -Wall -Wextra -DSTM32F407xx -DHSE_VALUE=8000000U \
  -Icmsis-device-f4/Include -ICMSIS_5/CMSIS/Core/Include -c clock168.c
```

```text
-DHSE_VALUE=8000000U    SystemCoreClock=168000000 SysTick reload=167999 BRR=365
-DHSE_VALUE=25000000U   SystemCoreClock=525000000 SysTick reload=524999 BRR=1139
```

`BRR`은 APB1의 42 MHz를 쓰는 USART2에 `SystemCoreClock / 4`를 넣어 계산한 값입니다. 둘째 줄은 이 칩이 낼 수 없는 525 MHz를 아무 경고 없이 믿습니다. 실제 클록이 168 MHz인 보드라면 1 ms마다 와야 할 SysTick이 3.125 ms마다 오고, baud는 42,000,000 ÷ 1139 = 36,874가 됩니다. Renode는 클록 주파수를 흉내 내지 않으므로 이 두 값은 계산한 것입니다.

고치는 곳은 빌드 설정입니다. `-DHSE_VALUE=8000000U`를 주거나, HAL을 쓴다면 `stm32f4xx_hal_conf.h`의 `HSE_VALUE`를 보드의 크리스털에 맞춥니다.

### 코드에서 지켜야 할 순서

위 코드의 순서에는 이유가 있습니다.

| 순서 | 하는 일 | 어기면 |
|---|---|---|
| 1 | 내부 발진기 HSI(High-Speed Internal)로 옮기고 PLL을 끔 | 켜진 PLL의 설정값은 바꿀 수 없음(RM0090 7.2.3절) |
| 2 | 전압 단계(`VOS`)를 올리고, HSE를 켠 뒤 `HSERDY`를 기다림 | `VOS`가 0이면 144 MHz까지만 허용됨(RM0090 3.5.1절). HSE는 `HSERDY`가 1이 되기 전에는 클록을 내보내지 않음(7.2.1절) |
| 3 | flash를 읽을 때 CPU가 기다리는 횟수(wait state)를 5로 늘리고 읽어서 확인 | 빨라진 CPU를 flash가 따라오지 못함. 168 MHz, 2.7~3.6 V에서는 5가 필요함(RM0090 Table 11) |
| 4 | PLL을 설정하고 켠 뒤 `PLLRDY`를 기다림 | 하드웨어가 PLL이 준비될 때까지 전환을 미룸(RM0090 7.2.6절). 그동안 HSI 16 MHz로 도는데 코드는 168 MHz라고 믿음 |
| 5 | 분주를 정하고 PLL로 바꾼 뒤 지금 쓰는 소스를 알리는 `SWS`를 확인 | APB1이 한계인 42 MHz를 넘거나, 바뀌지 않은 채 진행함 |
| 6 | `SystemCoreClockUpdate()` | 위 표의 0.095초 고장 |

이미 켜 둔 SysTick과 UART는 클록을 바꾼 뒤 다시 설정합니다. `SystemCoreClockUpdate()`는 변수만 고치고 레지스터는 건드리지 않습니다.

이 코드는 ready 비트를 끝없이 기다립니다. 크리스털이 망가진 보드에서는 `HSERDY`에서 멈추므로, 제품에 넣을 때는 [시간 제한을 둔 4-04의 코드](/blog/embedded/modern-recipes/part4-04-clock-setup#2-qemu에서-보는-hse-대기-hang)를 씁니다. 그 코드는 `SystemCoreClock`을 갱신하지 않으므로, 부른 뒤에 `SystemCoreClockUpdate()`를 이어서 부릅니다. PLL 값을 고르는 식과 버스마다 다른 한계도 4-04에 있습니다.

## 몇 %만 틀릴 때

글자가 대부분 맞고 가끔 깨진다면 설정이 아니라 오차를 봅니다. UART는 클록 선이 없어서 받는 쪽이 자기 클록으로 비트의 위치를 짐작합니다. 두 쪽의 속도가 다르면 바이트의 뒤쪽 비트로 갈수록 읽는 자리가 밀립니다.

STM32F4 수신기가 견디는 차이는 8N1(데이터 8비트, 패리티 없음, 정지 1비트), 16배 샘플링에서 3.33%입니다. `BRR`의 아래 4비트가 0이면 3.75%입니다(RM0090 30.3.5절 Table 145·146, `ONEBIT` = 0). 이 한도 안에 보내는 쪽의 오차, 받는 쪽의 오차, 나눗셈의 오차, 선로의 오차가 모두 들어가야 합니다. 위 계산에서 2%는 멀쩡하고 4%에서 깨진 것과도 맞습니다.

### 나눗셈의 오차

`BRR`은 정수라서 나누어떨어지지 않으면 오차가 납니다. HAL v1.8.6의 `UART_BRR_SAMPLING16()`이 115200 baud에서 만드는 값입니다.

| USART에 들어가는 클록 | `BRR` | 실제 baud | 오차 |
|---:|---:|---:|---:|
| 8 MHz | 69 | 115,942 | +0.64% |
| 16 MHz | 139 | 115,108 | −0.08% |
| 42 MHz | 364 | 115,385 | +0.16% |
| 84 MHz | 729 | 115,226 | +0.02% |

클록이 느릴수록 `BRR`이 작아져 한 칸의 차이가 커집니다. 8 MHz에서는 나눗셈만으로 한도 3.33%의 5분의 1을 씁니다.

42 MHz에서 가장 가까운 정수는 365(−0.11%)이지만 HAL은 중간 계산에서 소수 셋째 자리 아래를 버려 364를 냅니다. 앞의 Renode 실험은 반올림을 직접 해서 365가 나왔습니다. 둘 다 한도 안입니다.

### 발진기의 오차

내부 발진기는 부품값과 보드 면적을 아끼지만 온도에 따라 주파수가 변합니다. STM32F407의 HSI는 다음과 같습니다([DS8626 Rev 12](https://www.st.com/resource/en/datasheet/stm32f407vg.pdf) Table 34, V_DD = 3.3 V, PLL OFF).

| 온도 | HSI 16 MHz의 오차 | 115200 baud, 8N1 |
|---|---:|---|
| 25 °C(공장 보정, 납땜 전) | ±1% | 상대가 정확하면 한도 안 |
| −10~85 °C | ±4% | 혼자서 한도를 넘을 수 있음 |
| −40~105 °C | −8~+4.5% | 혼자서 한도를 넘을 수 있음 |

책상 위에서 잘 되다가 더운 곳에서만 글자가 깨지면 이 표를 떠올립니다. UART를 넓은 온도에서 쓴다면 HSE로 클록을 만듭니다. 다른 칩의 내부 발진기로 통신해도 되는지 계산하는 방법은 [1-04](/blog/embedded/modern-recipes/part1-04-uart-hardware)에 있습니다.

### 크리스털이 조금 어긋날 때

크리스털은 정해진 부하 용량 C_L이 붙었을 때 적힌 주파수로 진동합니다. 두 커패시터를 같은 값 C로 쓰면 `C = 2 × (C_L − C_S)`입니다. C_S는 배선과 핀에 저절로 생기는 용량으로, Microchip [AN826](https://ww1.microchip.com/downloads/en/AppNotes/00826a.pdf)은 2~5 pF로 잡으라고 합니다. C_L이 13 pF, C_S가 5 pF라면 16 pF짜리 두 개입니다.

커패시터를 키우면 주파수가 조금 내려가고 줄이면 올라갑니다. 너무 크면 발진이 시작되지 않을 수 있습니다. 3배나 10배로 틀리는 고장은 커패시터 때문이 아닙니다.

## 주파수는 맞는데 빠를 때만 깨질 때

UART도 1초 지연도 정확한데 SPI를 42 MHz로 올리면 깨지고 21 MHz로 낮추면 되는 경우가 있습니다. 평균 주파수가 아니라 **에지 하나하나가 제때 오는가**의 문제입니다.

### Setup time과 hold time

플립플롭은 클록 에지에서 데이터를 읽습니다. 데이터는 에지보다 setup time만큼 먼저 와 있어야 하고, 에지 뒤 hold time 동안 바뀌지 않아야 합니다.

![클록 에지 앞의 setup time과 뒤의 hold time 동안 데이터가 바뀌지 않고 머무는 파형](/images/blog/modern-recipes/diagrams/part1-02-setup-hold.svg)

이 구간에 데이터가 바뀌면 출력이 0과 1의 중간에 머물다가 늦게 정해질 수 있습니다. 이것이 metastability입니다. 어길 때마다 생기는 것은 아니고, 다음 회로가 그 값을 쓰기 전에 정해지지 않으면 고장이 됩니다(TI [SCZA004A](https://www.ti.com/lit/an/scza004a/scza004a.pdf)). 클록이 서로 다른 회로 사이에서 이를 막는 방법은 [11-01](/blog/embedded/modern-recipes/part11-01-fpga-basics)에서 다룹니다.

클록이 빨라지면 한 주기가 짧아져 setup에 쓸 시간이 줄어듭니다. [1-05](/blog/embedded/modern-recipes/part1-05-spi-hardware#sck-상한--네-제약-중-가장-낮은-값)의 SPI flash는 21 MHz에서 배선 왕복 지연에 쓸 시간이 공칭으로 11.3 ns 남지만, 42 MHz에서는 배선이 없어도 0.6 ns가 모자랍니다. 앞에서 든 고장은 이것만으로 설명됩니다.

여러 칩이 한 클록을 나눠 받는 회로라면 두 가지를 더 뺍니다. 같은 클록이 칩마다 다른 때에 도착하는 차이가 skew이고, 에지가 매번 조금씩 흔들리는 것이 jitter입니다.

<details>
<summary>skew와 jitter를 숫자로 볼 때</summary>

### Skew: 도착하는 때가 다름

같은 클록도 배선의 길이가 다르면 다른 때에 도착합니다. 이 차이가 skew입니다.

![한 클록 출력이 10 cm 배선으로 칩 A에, 5 cm 배선으로 칩 B에 가서 0.33 ns 차이로 도착하는 모습](/images/blog/modern-recipes/diagrams/part1-02-clock-skew.svg)

신호가 1 m를 가는 데 걸리는 시간은 `√ε_eff ÷ c`입니다. c는 빛의 속도이고, ε_eff는 기판의 재질과 배선 구조로 정해지는 유효 유전율입니다. 3.0~4.3으로 바꿔 계산하면 1 m에 5.8~6.9 ns이고, 5 cm 차이는 0.29~0.35 ns가 됩니다. 배선에 쓸 시간이 11.3 ns인 21 MHz SPI에서는 작은 값이지만, 여유가 1 ns도 안 되는 버스에서는 배선 길이를 맞춰야 합니다.

### Jitter: 에지마다 조금씩 흔들림

실제 클록의 주기는 매번 조금씩 다릅니다. 이 흔들림이 jitter입니다. SiTime의 [AN10007](https://www.sitime.com/support/resource-library/application-notes/an10007-clock-jitter-definitions-and-measurement-methods)은 다섯 가지로 나누는데, 여기서는 앞의 셋을 봅니다.

| 종류 | 재는 것 | 쓰는 곳 |
|---|---|---|
| Period jitter | 한 주기가 평균 주기에서 벗어난 정도 | setup·hold의 여유 계산 |
| Cycle-to-cycle jitter | 이웃한 두 주기의 차이 | 주파수를 일부러 흔드는 클록의 확인 |
| Long-term jitter | 여러 주기 뒤의 에지가 이상적인 자리에서 벗어난 정도 | 영상 출력, 거리 측정기 같은 원거리 계측 |

같은 문서의 예가 뜻을 잘 보여 줍니다. 데이터가 에지보다 1 ns 먼저 와야 하는 회로에서 에지가 1.5 ns 일찍 오면, 데이터가 준비되기 전에 읽어 버립니다. 그래서 여유를 계산할 때 period jitter의 최댓값을 뺍니다.

스코프로 잴 때는 화면 안의 모든 주기를 재도록 설정하고 10,000주기를 담습니다. 100 MHz라면 10,000주기가 100 µs이고, 가로가 10칸인 스코프에서는 한 칸에 10 µs입니다. 최댓값과 최솟값의 차이는 오래 볼수록 커지므로, 이 측정을 25번 되풀이해 평균을 냅니다.

</details>

## 자주 보는 함정

> ⚠️ HAL을 떼어 내면서 `HSE_VALUE`를 잃어버림

HAL 프로젝트에서는 `stm32f4xx_hal_conf.h`가 `HSE_VALUE`를 정합니다. HAL 없이 `system_stm32f4xx.c`만 가져오면 이 헤더가 빠져 기본값 25 MHz가 쓰이고, 컴파일은 경고 없이 끝납니다. 이 값을 컴파일 옵션으로 주는 프로젝트라면 `main.c`처럼 직접 관리하는 파일의 맨 위에 다음 줄을 넣습니다. 옵션이 빠지면 컴파일이 멈춥니다.

```c
#if !defined(HSE_VALUE) || (HSE_VALUE != 8000000U)
#error "HSE_VALUE must match the 8 MHz crystal on this board"
#endif
```

> ⚠️ 잘 돌다가 갑자기 느려짐

STM32F4에서 CSS(Clock Security System)를 켜 두었다면 크리스털이 멈춘 순간 하드웨어가 SYSCLK를 HSI로 바꾸고 NMI(Non-Maskable Interrupt)를 냅니다(RM0090 7.2.7절). 이때도 `SystemCoreClock`은 옛 값 그대로입니다. 레지스터의 `SWS`를 읽어 확인합니다.

NMI 핸들러에서는 먼저 `RCC->CIR`의 `CSSC`에 1을 써서 대기 비트를 지웁니다. 지우지 않으면 NMI가 끝없이 되풀이됩니다. 그다음 클록과 통신 설정을 다시 합니다.

> ⚠️ 틀린 배수를 상수로 덮음

지연이 3배 길다고 지연 값을 3으로 나누면 LED는 맞아 보여도 UART, 타이머, watchdog은 계속 틀립니다. 배수는 원인을 찾는 단서로만 쓰고, 고치는 것은 클록 설정입니다.

## 정리

- 시간과 통신 속도가 같은 배수로 틀리면 코드가 믿는 클록과 실제 클록이 다릅니다. 통신만 틀리면 버스 분주, USART를 설정한 순서, USART의 클록 소스를 봅니다.
- 배수를 주파수의 비로 풀면 원인이 보입니다. 3.125는 25 ÷ 8, 10.5는 168 ÷ 16입니다.
- `SystemCoreClock`은 측정값이 아니라 계산값입니다. `HSE_VALUE`가 틀리면 레지스터가 옳아도 함께 틀립니다.
- 레지스터까지 모두 맞는데 틀리면 남은 것은 크리스털입니다. 핀으로 내보내 잽니다.
- 몇 %의 오차는 3.33%라는 한도 안에서 더해 보고, 빠를 때만 깨지면 setup time에서 skew와 jitter를 뺀 여유를 봅니다.

다음 편은 [GPIO 내부 구조](/blog/embedded/modern-recipes/part1-03-gpio-internals)입니다. 핀이 0과 1을 내보내고 읽는 회로를 봅니다.

## 관련 항목

- [1-04: UART 하드웨어 동작](/blog/embedded/modern-recipes/part1-04-uart-hardware) — 수신기가 비트를 읽는 자리와 오차 한도의 계산
- [4-04: 클럭 설정](/blog/embedded/modern-recipes/part4-04-clock-setup) — PLL 값을 고르는 식, 버스별 최대 주파수, MCO 설정
- [PE 3-08: 주변장치 클록](/blog/embedded/performance-engineering/part3-08-peripheral-clock) — 버스 클록과 따로 고르는 USART·SPI의 클록 소스
- [10-06: 부팅 안 될 때](/blog/embedded/modern-recipes/part10-06-boot-failure) — 크리스털이 준비되지 않아 멈춘 펌웨어를 찾는 방법
- [4-06: SysTick 타이머](/blog/embedded/modern-recipes/part4-06-systick-timer) — 같은 고장이 tick 간격에 나타나는 모습과, 클록을 인자로 넘기는 방법
- [Practical RTOS Internals 2-08: RTOS Tick과 타이머](/blog/embedded/rtos/practical-internals/part2-08-tick-timer) — SysTick을 스케줄러의 시계로 쓰는 방법

## 1차 자료

- [RM0090](https://www.st.com/resource/en/reference_manual/rm0090-stm32f405415-stm32f407417-stm32f427437-and-stm32f429439-advanced-armbased-32bit-mcus-stmicroelectronics.pdf) Rev 23 — STM32F405/407의 클록 트리(7장), flash wait state(3장), USART(30장)
- [RM0351](https://www.st.com/resource/en/reference_manual/rm0351-stm32l47xxx-stm32l48xxx-stm32l49xxx-and-stm32l4axxx-advanced-armbased-32bit-mcus-stmicroelectronics.pdf) Rev 11 — STM32L475의 클록 트리(6장)
- QEMU 11.2.0의 [`stm32l4x5_rcc.c`](https://gitlab.com/qemu-project/qemu/-/blob/v11.2.0/hw/misc/stm32l4x5_rcc.c)와 [`stm32l4x5_usart.c`](https://gitlab.com/qemu-project/qemu/-/blob/v11.2.0/hw/char/stm32l4x5_usart.c) — 실험에서 주파수와 baud를 계산한 모델
