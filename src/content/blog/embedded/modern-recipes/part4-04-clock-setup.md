---
title: "임베디드 클럭 설정 분석 — HSE·PLL·SYSCLK·AHB/APB 분주"
slug: "embedded/modern-recipes/part4-04-clock-setup"
date: 2026-04-13T09:38:00
description: "STM32F407 보드의 크리스털이 예제와 다를 때 PLL의 M·N·P·Q와 버스 분주를 직접 고릅니다. 켤 때 크리스털이 죽어 있어도 16 MHz로 돌아오는 초기화 코드를 만들고, 클록을 핀으로 내보내 확인합니다."
series: "Modern Embedded Recipes"
seriesOrder: 38
tags: [recipes, bare-metal, clock]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **"M은 크리스털에 맞추고, 나머지는 원하는 속도와 USB에 맞춥니다."** 클록은 크리스털에서 PLL, 버스 분주기를 거쳐 주변장치로 갑니다. 앞에서 하나를 바꾸면 뒤가 모두 바뀌므로 앞에서부터 정합니다.

## 어떤 상황에서 쓰나

STM32F407 평가 보드에서 잘 돌던 펌웨어를 직접 만든 보드로 옮깁니다. 평가 보드의 크리스털은 8 MHz인데, 새 보드에는 25 MHz를 달았습니다. 클록 설정 함수에는 8, 336, 7 같은 숫자가 적혀 있습니다. 무엇을 얼마로 바꿔야 할까요?

바꾸지 않으면 PLL에 정해진 범위 밖의 주파수가 들어갑니다. 반대로 아무 설정도 하지 않으면 칩은 리셋 직후의 내부 발진기 16 MHz로 돕니다. 낼 수 있는 168 MHz의 10분의 1이 안 되는 속도입니다.

이 글은 이 보드를 예로 숫자를 고르고, 실패해도 멈추지 않는 초기화 코드로 옮기고, 실제 주파수를 확인합니다. 시간이나 통신 속도가 이미 틀어져 있어 원인을 찾는 중이라면 [1-02](/blog/embedded/modern-recipes/part1-02-clock-timing)를 먼저 봅니다.

## 핵심 개념

### 클록이 나뉘는 길

클록의 출발점을 고르고, PLL(Phase-Locked Loop)로 올리고, 버스마다 나눕니다. 그림의 숫자는 8 MHz 크리스털로 168 MHz를 만들 때의 값입니다. 왼쪽에서 오른쪽으로 읽습니다.

![STM32F407 클록 경로. HSE 8 MHz를 PLL이 8로 나누고 336배 해 336 MHz를 만들고, 2로 나눈 168 MHz가 SW로 간다. HSI와 HSE도 SW로 바로 들어간다. SW 뒤의 AHB는 168 MHz, APB1은 42 MHz, APB2는 84 MHz이고 타이머는 그 두 배를 받는다. USB는 336을 7로 나눈 48 MHz다](/images/blog/modern-recipes/diagrams/part4-04-clock-tree.svg)

출발점이 될 수 있는 발진기는 네 개이고, CPU가 쓰는 것은 앞의 둘입니다.

| 발진기 | 주파수 | 쓰는 곳 |
| --- | --- | --- |
| HSI(High-Speed Internal) | 16 MHz, 칩 안에 있음 | 리셋 직후의 CPU 클록 |
| HSE(High-Speed External) | 4~26 MHz 크리스털 | 정확한 클록이 필요할 때 |
| LSI(Low-Speed Internal) | 17~47 kHz | 독립 워치독 |
| LSE(Low-Speed External) | 32.768 kHz 크리스털 | RTC |

CPU 쪽으로 보낼 클록은 `RCC->CFGR`의 `SW` 비트로 고르고, 고른 클록을 SYSCLK라고 부릅니다. 빠른 내부 버스인 AHB(Advanced High-performance Bus)의 분주기를 지나면 HCLK가 되고, 이것이 CPU의 속도입니다. 그 아래의 느린 버스 APB(Advanced Peripheral Bus) 두 개, APB1과 APB2에는 주변장치가 나뉘어 붙어 있습니다.

| 버스 | 한계 | 붙어 있는 것 | 켜는 레지스터 |
| --- | ---: | --- | --- |
| AHB1 | 168 MHz | GPIO, DMA, Ethernet | `RCC->AHB1ENR` |
| APB1 | 42 MHz | TIM2~7, USART2·3, SPI2·3, I2C | `RCC->APB1ENR` |
| APB2 | 84 MHz | TIM1·8, USART1·6, SPI1, ADC | `RCC->APB2ENR` |

주변장치가 어느 버스에 있는지는 마지막 칸으로 찾습니다. `stm32f407xx.h`에서 `USART2EN`을 검색하면 `RCC_APB1ENR_USART2EN`이 나오므로 USART2는 APB1에 있습니다.

### 타이머만 규칙이 다릅니다

APB 분주가 1이면 타이머는 버스와 같은 클록을 받습니다. **1이 아니면 버스의 두 배를 받습니다**(RM0090 7.2절). APB1이 4로 나눈 42 MHz일 때 TIM2가 84 MHz로 세는 이유입니다. UART의 분주값은 42로, 같은 버스에 있는 타이머의 분주값은 84로 계산해야 합니다.

STM32F42x와 F43x에는 이 배수를 바꾸는 `TIMPRE` 비트가 더 있습니다. F405와 F407에는 없습니다.

## PLL 숫자 고르기

PLL 안에는 VCO(Voltage-Controlled Oscillator)라는 발진기가 있습니다. 크리스털을 M으로 나눠 VCO에 넣으면 N배로 올라가고, 그것을 P와 Q로 각각 나눠 씁니다.

```text
VCO in  = crystal / M        1 .. 2 MHz
VCO out = VCO in * N       100 .. 432 MHz
SYSCLK  = VCO out / P        P = 2, 4, 6, 8
USB     = VCO out / Q        Q = 2 .. 15, must be 48 MHz for USB
```

오른쪽이 지켜야 할 범위입니다(RM0090 7.3.2절). 25 MHz 크리스털에 예제의 M = 8을 그대로 쓰면 VCO에 3.125 MHz가 들어가고 출력은 1050 MHz로 계산됩니다. 둘 다 범위를 벗어나므로 PLL이 어떻게 동작할지는 문서로 알 수 없습니다.

### 뒤에서 앞으로 풉니다

목표가 168 MHz와 USB 48 MHz라면 다음 순서로 정합니다.

1. **P와 VCO 출력**: 168 × 2 = 336 MHz는 범위 안입니다. 168 × 4 = 672 MHz는 넘으므로 P는 2뿐입니다.
2. **Q**: 336 ÷ 48 = 7. 나누어떨어지므로 USB를 쓸 수 있습니다.
3. **M**: 25 MHz를 1~2 MHz로 만들면서, 거기에 정수 N을 곱해 정확히 336이 나와야 합니다. M = 25이면 1 MHz이고 N = 336입니다.

3번은 여러 답이 나오거나 하나도 없을 수 있습니다. 매뉴얼은 VCO 입력을 2 MHz로 두면 지터(jitter), 곧 주기의 흔들림이 줄어든다고 권하므로 답이 여럿이면 2에 가까운 것을 고릅니다. 손으로 다 해 보는 대신 짧은 스크립트로 찾습니다.

```python title="pll_pick.py"
#!/usr/bin/env python3
"""List STM32F405/407 main PLL settings for a crystal and a target SYSCLK (MHz)."""
import sys
from fractions import Fraction as F

hse, target = F(sys.argv[1]), F(sys.argv[2])
if not 24 <= target <= 168:                     # PLL output range of the chip
    sys.exit("target must be 24..168 MHz")
rows = []
for m in range(2, 64):
    vin = hse / m
    if not 1 <= vin <= 2:                       # VCO input 1..2 MHz
        continue
    for n in range(50, 433):
        vco = vin * n
        if not 100 <= vco <= 432:               # VCO output 100..432 MHz
            continue
        for p in (2, 4, 6, 8):
            if vco / p == target:
                q48 = vco / 48                  # USB needs exactly 48 MHz
                usb = q48.denominator == 1 and 2 <= q48 <= 15
                rows.append((not usb, -vin, m, n, p, q48 if usb else None))
for no_usb, vin, m, n, p, q in sorted(rows, key=lambda r: r[:5])[:3]:
    print(f"M={m} N={n} P={p} Q={q or '-'}  VCO in={float(-vin):.3f} out={float(-vin*n):.0f}"
          f"  USB 48 MHz: {'no' if no_usb else 'yes'}")
if not rows:
    print("no exact setting")
```

```bash
python3 pll_pick.py 25 168
python3 pll_pick.py 8 168
python3 pll_pick.py 8 100
```

```text
M=25 N=336 P=2 Q=7  VCO in=1.000 out=336  USB 48 MHz: yes

M=4 N=168 P=2 Q=7  VCO in=2.000 out=336  USB 48 MHz: yes
M=5 N=210 P=2 Q=7  VCO in=1.600 out=336  USB 48 MHz: yes
M=6 N=252 P=2 Q=7  VCO in=1.333 out=336  USB 48 MHz: yes

M=4 N=100 P=2 Q=-  VCO in=2.000 out=200  USB 48 MHz: no
M=4 N=200 P=4 Q=-  VCO in=2.000 out=400  USB 48 MHz: no
M=5 N=125 P=2 Q=-  VCO in=1.600 out=200  USB 48 MHz: no
```

명령마다 결과 사이에 빈 줄을 넣어 옮겼습니다. 목표가 24~168 MHz를 벗어나면 PLL이 낼 수 없는 속도라 계산하지 않고 끝냅니다. 새 보드의 답은 하나이고, 예제에서 **M만 8에서 25로** 바꾸면 됩니다. 8 MHz 보드에는 VCO 입력이 2 MHz인 답도 있습니다. 이 시리즈의 코드는 M만 크리스털의 MHz 값으로 바꾸면 되도록 1 MHz를 씁니다.

셋째 결과는 속도를 고를 때 조심할 점입니다. **100 MHz로는 USB를 쓸 수 없습니다.** VCO 출력이 200이나 400인데 둘 다 48로 나누어떨어지지 않습니다. USB가 필요하면 96이나 120을 고릅니다. USB를 쓰지 않더라도 Q를 비워 둘 수는 없습니다. 0과 1은 금지된 값이고, SD 카드 인터페이스(SDIO)와 난수 발생기는 48 MHz 이하를 받아야 하므로 200 MHz라면 Q = 5로 40 MHz를 만듭니다.

### 속도가 정해지면 따라오는 값

HCLK를 정하면 버스 분주와 flash 대기가 따라옵니다. flash는 CPU만큼 빠르지 않아, 속도에 맞춰 CPU를 몇 클록 기다리게 합니다. 이것이 wait state(WS)입니다. 전원 2.7~3.6 V일 때의 값입니다.

| HCLK | flash | APB1 | APB2 | TIM2 / TIM1 | `VOS` |
| ---: | ---: | --- | --- | --- | --- |
| 168 MHz | 5 WS | ÷4 = 42 | ÷2 = 84 | 84 / 168 | 1 필요 |
| 120 MHz | 3 WS | ÷4 = 30 | ÷2 = 60 | 60 / 120 | 0도 됨 |
| 96 MHz | 3 WS | ÷4 = 24 | ÷2 = 48 | 48 / 96 | 0도 됨 |

APB1의 한계는 42 MHz이고 분주는 1, 2, 4, 8, 16만 됩니다. 그래서 120 MHz에서도 ÷2를 쓰면 60 MHz로 넘습니다. `VOS`(Voltage Scaling)는 코어에 주는 내부 전압의 단계이고, 144 MHz를 넘기려면 1이어야 합니다.

flash 대기는 30 MHz마다 하나씩 늡니다. 30 MHz까지 0, 60까지 1, 90까지 2, 120까지 3, 150까지 4, 그 위는 5입니다. 전원이 낮으면 더 필요합니다. 2.4~2.7 V에서 168 MHz는 6, 2.1~2.4 V에서는 7이고, 2.1 V 아래에서는 160 MHz까지만 됩니다(RM0090 Table 11). 배터리로 전원이 내려가는 제품이라면 가장 낮은 전압의 줄을 봅니다.

## 코드 예제

<span id="2-qemu에서-보는-hse-대기-hang"></span>

### 1. 168 MHz로 올리기

고른 숫자를 코드로 옮깁니다. 크리스털이 죽은 보드에서도 돌아오도록 기다림마다 한도를 두고, 어디서 실패하든 16 MHz로 되돌립니다.

```c
/* clock.c: STM32F405/407, crystal on HSE -> PLL -> 168 MHz */
#include "stm32f4xx.h"

#ifndef PLL_M
#define PLL_M 8u                    /* crystal in MHz: 8 -> 8, 25 -> 25 */
#endif
#define PLL_N 336u
#define PLL_Q 7u

static int wait_for(volatile uint32_t *reg, uint32_t mask, uint32_t want) {
    for (uint32_t spins = 200000u; spins != 0u; spins--) {
        if ((*reg & mask) == want) return 0;
    }
    return -1;
}

/* Call once after reset. 0: SYSCLK is 168 MHz. -1: still on HSI, 16 MHz. */
int clock_init_168mhz_safe(void) {
    /* 1. crystal */
    RCC->CR |= RCC_CR_HSEON;
    if (wait_for(&RCC->CR, RCC_CR_HSERDY, RCC_CR_HSERDY) != 0) goto fail;

    /* 2. regulator Scale 1, needed above 144 MHz */
    RCC->APB1ENR |= RCC_APB1ENR_PWREN;
    (void)RCC->APB1ENR;
    PWR->CR |= PWR_CR_VOS;

    /* 3. PLL: crystal / M * N / 2 */
    RCC->PLLCFGR = (PLL_M << RCC_PLLCFGR_PLLM_Pos) | (PLL_N << RCC_PLLCFGR_PLLN_Pos)
                 | (0u << RCC_PLLCFGR_PLLP_Pos)            /* 0 means divide by 2 */
                 | (PLL_Q << RCC_PLLCFGR_PLLQ_Pos) | RCC_PLLCFGR_PLLSRC_HSE;
    RCC->CR |= RCC_CR_PLLON;
    if (wait_for(&RCC->CR, RCC_CR_PLLRDY, RCC_CR_PLLRDY) != 0) goto fail;

    /* 4. slow the flash reads down before the CPU speeds up */
    FLASH->ACR = FLASH_ACR_PRFTEN | FLASH_ACR_ICEN | FLASH_ACR_DCEN | FLASH_ACR_LATENCY_5WS;
    if (wait_for(&FLASH->ACR, FLASH_ACR_LATENCY, FLASH_ACR_LATENCY_5WS) != 0) goto fail;

    /* 5. bus dividers first, then the switch */
    RCC->CFGR = RCC_CFGR_HPRE_DIV1 | RCC_CFGR_PPRE1_DIV4 | RCC_CFGR_PPRE2_DIV2;
    RCC->CFGR |= RCC_CFGR_SW_PLL;
    if (wait_for(&RCC->CFGR, RCC_CFGR_SWS, RCC_CFGR_SWS_PLL) == 0) return 0;

fail:
    RCC->CFGR = 0;                                         /* HSI, all dividers 1 */
    (void)wait_for(&RCC->CFGR, RCC_CFGR_SWS, RCC_CFGR_SWS_HSI);
    RCC->CR &= ~(RCC_CR_PLLON | RCC_CR_HSEON);
    return -1;
}

/* For the examples in this series: stop here instead of running at a wrong speed. */
void clock_init_168mhz(void) {
    if (clock_init_168mhz_safe() != 0) {
        for (;;) { }                                       /* a debugger shows this line */
    }
}
```

25 MHz 보드는 `-DPLL_M=25u`를 붙여 컴파일합니다. 순서는 다음 네 가지 조건에서 나왔습니다.

- PLL의 숫자는 PLL이 꺼져 있을 때만 쓸 수 있습니다. 이 함수를 리셋 직후 한 번만 부르는 이유입니다. 이미 PLL로 돌고 있다면 [1-02의 코드](/blog/embedded/modern-recipes/part1-02-clock-timing#stm32f407에서-같은-고장이-나는-이유)처럼 HSI로 옮기고 PLL을 끈 뒤 바꿉니다.
- `VOS`와 flash 대기는 **빨라지기 전에** 바꿉니다. 매뉴얼은 flash 대기를 쓴 뒤 다시 읽어 적용됐는지 확인하라고 합니다.
- 버스 분주도 전환 전에 정합니다. 나중에 하면 그 사이 APB1이 168 MHz를 받습니다.
- `SW`를 쓴 것만으로는 바뀌었다고 할 수 없습니다. 실제로 쓰는 클록은 `SWS`에 나타나므로 그것을 기다립니다.

`HSERDY`를 기다리는 루프는 `-O2`에서 한 바퀴가 명령 5개입니다. 16 MHz에서 20만 번이면 적어도 62 ms로 계산됩니다. 8 MHz 크리스털이 켜지는 시간은 데이터시트의 대푯값이 2 ms이고 크리스털에 따라 크게 달라집니다. ST의 HAL은 100 ms까지 기다립니다.

### 2. 실패했을 때 할 일을 정합니다

한도 없이 `while (!(RCC->CR & RCC_CR_HSERDY));`로 기다리면 크리스털이 죽은 보드는 그 줄에서 영원히 멈춥니다. UART도 아직 켜지 않아 아무 단서도 남지 않습니다. 멈춘 모습을 디버거로 보는 과정은 [10-06](/blog/embedded/modern-recipes/part10-06-boot-failure)에 있습니다.

`clock_init_168mhz_safe()`가 -1을 돌려주면 칩은 16 MHz로 멀쩡히 돕니다. 이때 무엇을 할지는 제품이 정합니다.

| 하는 일 | 맞는 경우 | 조심할 것 |
| --- | --- | --- |
| 멈추고 LED로 알림 | 개발 중, 생산 검사 | 현장에서는 복구할 수 없음 |
| 16 MHz로 계속 동작 | 느려도 되는 일, 오류 보고 | UART·타이머의 분주를 16 MHz로 다시 계산 |
| HSI를 PLL에 넣어 168 MHz로(M = 16, `RCC_PLLCFGR_PLLSRC_HSI`, 크리스털 단계는 건너뜀) | 속도가 꼭 필요할 때 | HSI는 −10~85 °C에서 ±4%라 UART가 틀어질 수 있음 |

위의 `clock_init_168mhz()`는 첫째를 택했습니다. 이 시리즈의 뒤 장은 168 MHz를 전제로 분주값을 정하므로, 틀린 속도로 도는 것보다 멈추는 편이 원인을 찾기 쉽습니다. 제품에서는 `_safe()`의 반환값을 받아 둘째나 셋째를 고릅니다.

이 코드가 막는 것은 **켤 때** 크리스털이 죽어 있는 경우입니다. 돌던 중에 죽는 것을 알려면 CSS(Clock Security System)를 켭니다. `RCC->CR`의 `CSSON`을 켜 두면 HSE가 멈출 때 칩이 HSI로 옮기고 NMI(Non-Maskable Interrupt)를 일으킵니다. `NMI_Handler()`에서 `RCC->CIR`의 `CSSC`를 써서 지우지 않으면 NMI가 끝없이 되풀이됩니다(RM0090 7.2.7절). 그 뒤의 속도는 16 MHz이므로 둘째와 같은 처리가 필요합니다.

둘째를 고른다면 분주값을 상수로 적어 두면 안 됩니다. 버스 클록을 변수로 들고 다니거나 CMSIS의 `SystemCoreClock`을 씁니다. 이 함수는 `SystemCoreClock`을 고치지 않으므로 `SystemCoreClockUpdate()`를 이어서 부르고, 크리스털 값을 `-DHSE_VALUE=25000000U`처럼 알려 줍니다. 그러지 않아 생기는 고장은 [1-02](/blog/embedded/modern-recipes/part1-02-clock-timing#stm32f407에서-같은-고장이-나는-이유)에서 다뤘습니다.

### 3. 주변장치 클록 켜기

버스에 클록이 와도 주변장치마다 스위치가 하나 더 있습니다. 전력을 아끼려고 리셋 직후에는 대부분 꺼져 있습니다. 주변장치의 레지스터를 쓰기 전에 먼저 켭니다.

```c
RCC->AHB1ENR |= RCC_AHB1ENR_GPIOAEN | RCC_AHB1ENR_GPIOCEN;
RCC->APB1ENR |= RCC_APB1ENR_USART2EN | RCC_APB1ENR_TIM2EN;
RCC->APB2ENR |= RCC_APB2ENR_USART1EN | RCC_APB2ENR_SPI1EN;
(void)RCC->APB2ENR;                 // read back before touching the peripheral
```

마지막 줄은 스위치를 켠 것이 적용될 시간을 줍니다. ST의 HAL도 켠 비트를 바로 다시 읽습니다. 이유는 [4-02](/blog/embedded/modern-recipes/part4-02-mmio-access)에 있습니다.

## 측정 / 동작 확인

### PC에서 실패 경로 돌려 보기

보드에서 크리스털을 떼어 내지 않아도 실패했을 때의 흐름은 확인할 수 있습니다. `clock.c`를 그대로 가져와 레지스터를 평범한 변수로 바꾸고, 다른 스레드가 칩 대신 준비 비트를 세웁니다.

<details>
<summary><code>clock_host.c</code>와 빌드 방법</summary>

```c
/* clock_host.c: run clock.c on a PC against a small model of RCC and FLASH */
#include <pthread.h>
#include <stdio.h>
#include <string.h>
#include "stm32f4xx.h"
#undef RCC
#undef PWR
#undef FLASH
static RCC_TypeDef rcc;
static PWR_TypeDef pwr;
static FLASH_TypeDef flash;
#define RCC   (&rcc)
#define PWR   (&pwr)
#define FLASH (&flash)
#include "clock.c"

static volatile int hse_ok, pll_ok, stop;

static void *hardware(void *arg) {          /* sets the ready bits like the chip does */
    (void)arg;
    while (!stop) {
        uint32_t cr = rcc.CR, ready = 0;
        if ((cr & RCC_CR_HSEON) && hse_ok) ready |= RCC_CR_HSERDY;
        if ((cr & RCC_CR_PLLON) && pll_ok) ready |= RCC_CR_PLLRDY;
        __atomic_or_fetch(&rcc.CR, ready, __ATOMIC_SEQ_CST);
        uint32_t sw = rcc.CFGR & RCC_CFGR_SW;
        if (sw != RCC_CFGR_SW_PLL || (rcc.CR & RCC_CR_PLLRDY)) {
            __atomic_and_fetch(&rcc.CFGR, ~(uint32_t)RCC_CFGR_SWS, __ATOMIC_SEQ_CST);
            __atomic_or_fetch(&rcc.CFGR, sw << RCC_CFGR_SWS_Pos, __ATOMIC_SEQ_CST);
        }
    }
    return NULL;
}

static void show(const char *name) {
    int rc = clock_init_168mhz_safe();
    printf("%-14s rc=%2d  SYSCLK=%s  APB1=/%d APB2=/%d  flash=%dWS  HSEON=%d PLLON=%d\n", name, rc,
           (rcc.CFGR & RCC_CFGR_SWS) == RCC_CFGR_SWS_PLL ? "PLL" : "HSI",
           (rcc.CFGR & RCC_CFGR_PPRE1) == RCC_CFGR_PPRE1_DIV4 ? 4 : 1,
           (rcc.CFGR & RCC_CFGR_PPRE2) == RCC_CFGR_PPRE2_DIV2 ? 2 : 1,
           (int)(flash.ACR & FLASH_ACR_LATENCY),
           !!(rcc.CR & RCC_CR_HSEON), !!(rcc.CR & RCC_CR_PLLON));
}

int main(void) {
    const struct { const char *name; int hse, pll; } run[] = {
        { "crystal dead", 0, 1 }, { "PLL not locked", 1, 0 }, { "all good", 1, 1 },
    };
    for (int i = 0; i < 3; i++) {
        memset(&rcc, 0, sizeof rcc); memset(&flash, 0, sizeof flash);
        hse_ok = run[i].hse; pll_ok = run[i].pll; stop = 0;
        pthread_t t;
        pthread_create(&t, NULL, hardware, NULL);
        show(run[i].name);
        stop = 1;
        pthread_join(t, NULL);
    }
    return 0;
}
```

ST 헤더가 Cortex-M 전용 헤더를 부르므로, PC에서는 다음 내용만 있는 `hostinc/core_cm4.h`를 대신 씁니다. `cmsis-device-f4`는 ST의 공개 저장소입니다.

```c
#include <stdint.h>
#define __I  volatile const
#define __O  volatile
#define __IO volatile
```

```bash
clang -O2 -Wall -DSTM32F407xx -Ihostinc -Icmsis-device-f4/Include -o clock_host clock_host.c -lpthread
./clock_host
```

</details>

```text
crystal dead   rc=-1  SYSCLK=HSI  APB1=/1 APB2=/1  flash=0WS  HSEON=0 PLLON=0
PLL not locked rc=-1  SYSCLK=HSI  APB1=/1 APB2=/1  flash=0WS  HSEON=0 PLLON=0
all good       rc= 0  SYSCLK=PLL  APB1=/4 APB2=/2  flash=5WS  HSEON=1 PLLON=1
```

두 실패 모두 HSI로 돌아오고, 켜다 만 HSE와 PLL은 꺼집니다. 이 시험은 코드의 흐름만 봅니다. 진짜 주파수는 보드에서 재야 합니다.

### 핀으로 내보내 재기

MCO(Microcontroller Clock Output)는 내부 클록을 핀으로 내보내는 기능입니다. PC9에 스코프를 대고 **크리스털부터** 봅니다. M은 크리스털이 정말 25 MHz라는 가정에서 나왔기 때문입니다. `gpio_init()`은 [4-03](/blog/embedded/modern-recipes/part4-03-gpio-driver)의 드라이버입니다.

```c
/* mco.c: PC9 = MCO2. Call after clock_init_*(), which rewrites RCC->CFGR. */
#include "gpio.h"

#define MCO2_SYSCLK  0u
#define MCO2_HSE     2u
#define MCO2_DIV1    0u
#define MCO2_DIV4    6u

void mco2_out(uint32_t source, uint32_t div) {
    RCC->AHB1ENR |= RCC_AHB1ENR_GPIOCEN;
    (void)RCC->AHB1ENR;
    RCC->CFGR = (RCC->CFGR & ~(RCC_CFGR_MCO2 | RCC_CFGR_MCO2PRE))
              | (source << RCC_CFGR_MCO2_Pos) | (div << RCC_CFGR_MCO2PRE_Pos);
    gpio_init(GPIOC, 9, &(gpio_config_t){
        .mode = GPIO_MODE_AF, .otype = GPIO_OTYPE_PP, .speed = GPIO_SPEED_VH, .af = 0,
    });
}
```

| 부르는 값 | PC9에서 읽은 값 | 뜻 |
| --- | --- | --- |
| `MCO2_HSE`, `MCO2_DIV1` | 25 MHz | 크리스털이 가정과 같음 |
| | 8 MHz나 12 MHz | 크리스털 값이 다름. M을 다시 고름 |
| | 신호 없음 | HSE가 꺼졌거나 죽음. 반환값이 -1인지 확인 |
| `MCO2_SYSCLK`, `MCO2_DIV4` | 42 MHz | SYSCLK 168 MHz |
| | 4 MHz 근처 | HSI 16 MHz로 돌고 있음 |

SYSCLK를 나누지 않고 내보내면 안 됩니다. MCO는 100 MHz까지이고, 전원 2.7~3.0 V에서 핀이 낼 수 있는 클록은 48 MHz까지입니다(DS8626 Table 15). 42 MHz는 그 안에 듭니다. 스코프의 대역폭이 낮으면 42 MHz는 사인파처럼 둥글게 보이지만 주파수는 읽을 수 있습니다.

스코프가 없으면 1초마다 LED를 바꾸고 1분을 세어 봅니다. 16 MHz로 돌고 있다면 10배 넘게 느려 바로 드러납니다.

## 자주 보는 함정

> ⚠️ 크리스털이 없는 보드에서 HSE를 켬

ST의 Nucleo 보드 가운데는 크리스털 대신 디버거 칩이 만든 8 MHz를 받는 것이 있습니다([NUCLEO-F411RE의 설정 예](https://github.com/zephyrproject-rtos/zephyr/blob/v4.0.0/boards/st/nucleo_f411re/nucleo_f411re.dts#L52-L56)). 이때는 크리스털을 떨게 하는 회로를 건너뛰어야 합니다. `HSEON`을 켜기 **전에** `RCC->CR |= RCC_CR_HSEBYP;`를 넣습니다. HSE가 켜진 뒤에는 이 비트가 써지지 않습니다.

> ⚠️ 클록을 바꾼 뒤 UART가 깨짐

UART와 타이머의 분주값은 설정하던 순간의 클록으로 계산한 것입니다. 클록 설정을 `main()`의 맨 앞에 두고, 주변장치는 그 뒤에 켭니다.

> ⚠️ 예제의 5 WS를 낮은 전압에서 씀

5 WS는 2.7 V 이상일 때의 값입니다. 1.8 V로 동작하는 보드라면 대기를 7로 늘리고, HCLK를 160 MHz 이하로 낮추고, 미리 읽기(`PRFTEN`)를 끕니다. 부족한 대기는 컴파일러도 디버거도 알려 주지 않습니다.

> ⚠️ F407 코드를 F42x에 그대로 씀

`PLLCFGR`의 자리는 같지만 `VOS`는 한 비트가 아니라 두 비트이고, 168 MHz를 넘기려면 over-drive라는 절차가 더 있습니다. 타이머의 배수도 `TIMPRE`에 따라 달라집니다. 부품 번호에 맞는 장(RM0090은 두 계열의 RCC를 6장과 7장으로 나눕니다)을 봅니다.

## 정리

- 크리스털이 바뀌면 M을 바꿉니다. VCO 입력이 1~2 MHz, 출력이 100~432 MHz에 드는지 확인합니다.
- USB가 필요하면 VCO 출력이 48의 배수여야 합니다. 그래서 100 MHz는 안 되고 96과 120은 됩니다.
- HCLK를 정하면 flash 대기, `VOS`, APB 분주가 따라옵니다. 모두 빨라지기 전에 바꿉니다.
- 기다림에는 한도를 두고, 실패했을 때 멈출지 느리게 돌지 정해 둡니다.
- 보드에서는 크리스털, SYSCLK 순서로 핀에 내보내 잽니다.

다음 편은 [4-05: 인터럽트 핸들링](/blog/embedded/modern-recipes/part4-05-interrupt-handling)입니다. 여기서 만든 84 MHz 타이머로 1 ms마다 인터럽트를 받습니다.

## 참고 자료

- [RM0090](https://www.st.com/resource/en/reference_manual/rm0090-stm32f407-advanced-armbased-32bit-mcus-stmicroelectronics.pdf) Rev 23 — 3.5.1절과 Table 11은 flash 대기, 7.2절은 클록 경로와 타이머 배수, 7.2.7절은 CSS, 7.3.2절과 7.3.3절은 `PLLCFGR`과 `CFGR`
- [DS8626](https://www.st.com/resource/en/datasheet/stm32f407vg.pdf) Rev 12 — Table 14는 버스의 한계, Table 32·34·35는 발진기, Table 36은 PLL의 입력과 출력 범위
- [stm32f4xx-hal-driver v1.8.3](https://github.com/STMicroelectronics/stm32f4xx-hal-driver/blob/v1.8.3/Src/stm32f4xx_hal_rcc.c) — `HAL_RCC_OscConfig()`와 `HAL_RCC_ClockConfig()`의 순서와 시간 제한

## 관련 항목

- [1-02: 클럭과 타이밍](/blog/embedded/modern-recipes/part1-02-clock-timing) — 이미 틀어진 클록의 원인을 배수로 찾는 방법
- [4-06: SysTick 타이머](/blog/embedded/modern-recipes/part4-06-systick-timer) — 여기서 정한 HCLK로 1 ms를 만드는 방법
- [4-11: 저전력 모드](/blog/embedded/modern-recipes/part4-11-low-power-modes) — Stop에서 깨면 HSI로 돌아오므로 이 함수를 다시 부르는 경우
- [PE 3-08: 주변장치 클록](/blog/embedded/performance-engineering/part3-08-peripheral-clock) — 주변장치마다 클록 소스를 따로 고르는 칩
