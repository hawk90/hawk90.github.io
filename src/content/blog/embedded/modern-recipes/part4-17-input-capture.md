---
title: "타이머로 주파수와 펄스 폭 재기 — 입력 캡처와 넘친 카운터"
slug: "embedded/modern-recipes/part4-17-input-capture"
date: 2026-12-31T16:30:00
description: "1 kHz 신호를 쟀는데 4,549 Hz가 나오는 까닭을 따라갑니다. 16비트 카운터가 두 에지 사이에 한 바퀴 돈 것을 PC 모델로 재현해 고치고, 분주비 고르기, 놓친 캡처, PWM input mode, 느린 신호와 빠른 신호의 측정법을 정리합니다."
series: "Modern Embedded Recipes"
seriesOrder: 171
tags: [recipes, timer, input-capture, frequency, stm32]
draft: true
topics: ["embedded"]
---

## 한 줄 요약

> **주파수는 두 에지 사이의 tick을 세어 구합니다. 그 사이에 카운터가 한 바퀴를 넘으면 값은 그럴듯하게 틀립니다.** 가장 느린 신호가 한 바퀴 안에 들어오게 분주하거나 32비트 타이머를 씁니다. 신호가 아주 빠르면 주기 대신 정해진 시간 동안의 에지 수를 셉니다.

## 어떤 상황에서 쓰나

팬의 회전 신호, 유량계의 펄스, RC(Remote Control) 수신기의 1~2 ms 펄스는 모두 "얼마나 길었나"를 재는 일입니다. GPIO 인터럽트에서 시각을 읽으면 인터럽트가 늦은 만큼 값이 흔들립니다. 타이머의 **입력 캡처(input capture)**는 에지가 온 순간의 카운터 값을 하드웨어가 레지스터에 적어 둡니다. 인터럽트가 늦어도 적힌 값은 그대로입니다.

STM32F407의 TIM3을 84 MHz로 돌리며 1 kHz 신호를 쟀다고 합시다. 두 에지의 값을 빼고 84 MHz를 나눴더니 4,549 Hz가 나옵니다. 값은 매번 똑같아서 잡음 같지도 않습니다.

이 글은 그 원인을 고치고, 주기와 켜진 시간을 함께 재는 코드까지 갑니다. 레지스터는 [RM0090 Rev 23](https://www.st.com/resource/en/reference_manual/rm0090-stm32f405415-stm32f407417-stm32f427437-and-stm32f429439-advanced-armbased-32bit-mcus-stmicroelectronics.pdf)의 18장을 따릅니다. **보드에서는 돌리지 않았습니다.** 계산과 넘침 처리는 PC의 작은 모델로 확인했고, 레지스터 코드는 컴파일까지만 했습니다.

## 한 바퀴가 사라집니다

1 kHz의 한 주기는 84,000,000 / 1,000 = 84,000 tick입니다. TIM3의 카운터는 16비트라 65,536에서 0으로 돌아갑니다. 두 값을 `uint16_t`로 빼면 84,000 - 65,536 = 18,464가 남고, 84,000,000 / 18,464가 바로 4,549 Hz입니다.

부호 없는 뺄셈이 넘침을 해결해 준다고 알고 있으면 여기서 헷갈립니다. [4-06](/blog/embedded/modern-recipes/part4-06-systick-timer)에서 본 것처럼 그 말은 맞지만, **두 시각의 차이가 한 바퀴보다 짧을 때만** 맞습니다. 몇 바퀴를 돌았는지는 뺄셈이 알려 주지 않습니다.

고치는 방법은 셋입니다.

| 방법 | 84 MHz에서 잴 수 있는 가장 느린 신호 | 대가 |
|---|---|---|
| 분주해서 천천히 셈 (`PSC = 83`, 1 MHz) | 약 15.3 Hz | 1 tick이 1 µs로 굵어짐 |
| 32비트 타이머 (TIM2, TIM5) | 약 0.02 Hz | 두 개뿐임 |
| 바퀴 수를 소프트웨어로 셈 | 제한이 거의 없음 | 인터럽트에서 경합 처리 |

분주비는 가장 느린 신호로 정합니다. 가장 긴 주기의 tick 수가 65,536보다 작아야 합니다.

```text
PSC + 1 > 타이머 클록 / (65536 × 가장 낮은 주파수)
```

20 Hz까지 재려면 84,000,000 / (65,536 × 20) ≒ 64.1이라 `PSC`는 64 이상입니다. 계산하기 쉽게 83을 넣어 1 µs로 맞추면 여유도 생깁니다. RC 펄스처럼 1~2 ms인 신호라면 이 설정으로 1,000~2,000 tick이 나와 충분합니다.

## 바퀴 수를 셀 때의 경합

32비트 타이머가 다른 일에 쓰이고 분주도 곤란하면 넘칠 때마다 바퀴 수를 하나 올립니다. 카운터가 넘치면 `UIF`, 에지가 오면 `CC1IF`가 켜지고, 같은 인터럽트 함수로 들어옵니다. 여기에 함정이 있습니다. **둘이 함께 켜져 있으면 어느 쪽이 먼저였을까요?**

넘침을 늘 먼저 처리하면 이렇게 됩니다. 에지가 65,530에서 오고 바로 뒤에 카운터가 넘쳤습니다. 인터럽트가 조금 늦어 둘을 한꺼번에 봅니다. 바퀴 수를 먼저 올리고 65,530에 붙이면 실제보다 한 바퀴 뒤의 시각이 됩니다.

캡처한 값으로 순서를 알 수 있습니다. 작은 값이면 넘친 뒤에 온 것이고, 큰 값이면 넘치기 전에 온 것입니다.

```c title="extend.h"
/* extend.h: turn a 16-bit capture into a 32-bit time stamp */
#include <stdint.h>
#define UIF   (1u << 0)     /* the counter wrapped */
#define CC1IF (1u << 1)     /* an edge was captured */
#define CC1OF (1u << 9)     /* another edge came before CCR1 was read */

/* sr: TIMx_SR and ccr: TIMx_CCR1, read in this order in one interrupt. */
static inline uint32_t extend(uint32_t *turns, uint32_t sr, uint16_t ccr) {
    uint32_t t = *turns;
    if (sr & UIF) {
        *turns += 1;
#ifdef WRONG
        t = *turns;                     /* assumes: wrap first, then edge */
#else
        if (ccr < 0x8000u) t = *turns;  /* a small value: after the wrap */
#endif
    }
    return t << 16 | ccr;
}
```

1 kHz 신호의 에지 10,000개를 넣고, 인터럽트를 0~1,999 tick씩 무작위로 늦췄습니다.

```text
16 bit only :  9999 of 9999 wrong, e.g. 18464 ticks = 4549 Hz
with turns  :   312 of 9999 wrong, 18464 to 149536 ticks
```

```text
16 bit only :  9999 of 9999 wrong, e.g. 18464 ticks = 4549 Hz
with turns  :     0 of 9999 wrong
```

위가 `-DWRONG`으로 넘침을 늘 먼저 처리한 것이고, 아래가 고친 것입니다. 잘못된 쪽도 97%는 맞습니다. 시각 하나가 한 바퀴 밀리면 앞 주기는 길어지고(149,536) 뒤 주기는 짧아집니다(18,464). 그래서 **어쩌다 한 번씩 크게 튀고 바로 반대로 튀는** 값으로 나타납니다. 이것을 센서 잡음으로 보고 평균을 내면 원인이 묻힙니다.

이 판정에도 조건이 있습니다. 인터럽트가 반 바퀴(32,768 tick, 84 MHz에서 약 390 µs)보다 늦지 않아야 합니다. 플래시를 지우거나 인터럽트를 오래 막는 코드가 있다면 32비트 타이머가 안전합니다.

## 놓친 에지: overcapture

`CCR1`은 한 칸뿐입니다. 읽기 전에 다음 에지가 오면 앞의 값이 덮이고 `CC1OF`가 켜집니다. 이때의 주기는 두세 배로 나옵니다. RM0090 18.3.5절은 **데이터를 먼저 읽고 이 플래그를 나중에 보라**고 권합니다. 플래그를 먼저 보면, 그 뒤 데이터를 읽기 전에 온 에지를 놓치기 때문입니다.

이 횟수를 세어 두면 인터럽트가 신호를 따라가지 못하는 때를 압니다. 늘어난다면 `IC1PSC`로 에지 2, 4, 8개마다 한 번만 캡처하게 하거나, DMA로 값을 모으거나, 아래의 세는 방법으로 바꿉니다.

## 주기와 켜진 시간을 함께: PWM input mode

duty나 펄스 폭까지 필요하면 채널 두 개를 한 핀에 연결합니다. 채널 1은 올라가는 에지, 채널 2는 내려가는 에지를 캡처합니다. 올라가는 에지에서 카운터도 0으로 돌아가게 하면 뺄셈이 필요 없습니다. `CCR1`이 주기, `CCR2`가 켜진 시간입니다. 이것이 PWM input mode이고, 특별한 기능이라기보다 캡처 둘과 카운터 리셋을 조합한 설정입니다.

32비트인 TIM2를 써서 84 MHz 그대로 재고, 1초 동안 에지가 없으면 신호가 멈췄다고 봅니다.

```c title="pulse_in.c"
/* pulse_in.c: period and high time of a signal on PA0, TIM2 in PWM input mode.
   Compiled for STM32F407, not run on a board. */
#include <stdbool.h>
#include "stm32f4xx.h"

#define TIM2_CLK 84000000u          /* after the clock setup of 4-04 */
#define SLOWEST_HZ 1u               /* no edge for longer: "stopped" */

static volatile uint32_t period_ticks, high_ticks;      /* 0: no signal */
static volatile uint32_t missed;    /* edges that came before CCR1 was read */
static bool skip = true;            /* the next capture has no valid start */

void pulse_init(void) {
    RCC->AHB1ENR |= RCC_AHB1ENR_GPIOAEN;
    RCC->APB1ENR |= RCC_APB1ENR_TIM2EN;
    (void)RCC->APB1ENR;             /* let the clock enable take effect */
    GPIOA->AFR[0] = (GPIOA->AFR[0] & ~0xFu) | 1u;       /* PA0: AF1 = TIM2_CH1 */
    GPIOA->MODER  = (GPIOA->MODER & ~3u) | 2u;

    TIM2->PSC   = 0;
    TIM2->ARR   = TIM2_CLK / SLOWEST_HZ - 1;
    TIM2->CCMR1 = TIM_CCMR1_CC1S_0 | (3u << TIM_CCMR1_IC1F_Pos)     /* TI1, filter */
                | TIM_CCMR1_CC2S_1 | (3u << TIM_CCMR1_IC2F_Pos);    /* also TI1 */
    TIM2->CCER  = TIM_CCER_CC1E | TIM_CCER_CC2E | TIM_CCER_CC2P;    /* 2: falling */
    TIM2->SMCR  = (5u << TIM_SMCR_TS_Pos) | (4u << TIM_SMCR_SMS_Pos);
                                    /* TI1FP1 (rising edge) resets the counter */
    TIM2->CR1   = TIM_CR1_URS;      /* UIF only when the counter overflows */
    TIM2->EGR   = TIM_EGR_UG;       /* load PSC */
    TIM2->SR    = 0;
    TIM2->DIER  = TIM_DIER_CC1IE | TIM_DIER_UIE;
    NVIC_EnableIRQ(TIM2_IRQn);
    TIM2->CR1  |= TIM_CR1_CEN;
}

void TIM2_IRQHandler(void) {
    const uint32_t sr = TIM2->SR;
    if (sr & TIM_SR_UIF) {          /* a whole second without an edge */
        TIM2->SR = ~TIM_SR_UIF;
        period_ticks = high_ticks = 0;
        skip = true;
    }
    if (sr & TIM_SR_CC1IF) {
        const uint32_t high = TIM2->CCR2;       /* before the next falling edge */
        const uint32_t period = TIM2->CCR1;     /* reading it clears CC1IF */
        if (TIM2->SR & TIM_SR_CC1OF) {          /* data first, then this flag */
            TIM2->SR = ~TIM_SR_CC1OF;
            missed++;
        }
        if (!skip) {
            period_ticks = period + 1;
            high_ticks = high + 1;
        }
        skip = false;
    }
}

/* false: no signal. Frequency in mHz and high time in ns. */
bool pulse_read(uint32_t *mhz, uint32_t *high_ns) {
    NVIC_DisableIRQ(TIM2_IRQn);     /* take both values of the same period */
    __DSB(); __ISB();
    const uint32_t period = period_ticks, high = high_ticks;
    NVIC_EnableIRQ(TIM2_IRQn);
    if (period == 0) return false;
    *mhz = (uint32_t)((uint64_t)TIM2_CLK * 1000u / period);
    *high_ns = (uint32_t)((uint64_t)high * 1000000000u / TIM2_CLK);
    return true;
}
```

설정에서 눈여겨볼 곳은 네 군데입니다.

- **`URS`를 켭니다.** 끄면 에지가 카운터를 0으로 돌릴 때마다 `UIF`가 켜져서, 신호가 살아 있는데도 멈춤으로 처리됩니다.
- **첫 캡처는 버립니다.** 카운터를 켠 순간부터 첫 에지까지의 길이라 주기가 아닙니다. 신호가 멈췄다 돌아올 때도 같습니다.
- **두 값을 같은 인터럽트에서 읽습니다.** 내려가는 에지가 오면 `CCR2`는 새 주기의 값으로 바뀝니다. 켜진 시간이 인터럽트 지연보다 짧은 신호라면 주기와 켜진 시간이 한 주기 어긋날 수 있습니다.
- **`+ 1`은 RM0090의 그림 162를 따른 것입니다.** 그림에서 카운터는 0부터 4까지 세고 `CCR1`에는 4가 남습니다. 84 MHz의 1 tick은 약 12 ns라 느린 신호에서는 티가 나지 않습니다. 빠른 신호에서 이 차이가 중요하면 주파수를 아는 신호를 넣어 확인합니다.

`IC1F`의 3은 같은 값이 여덟 번 이어져야 에지로 인정하는 필터입니다. 선이 길거나 에지가 느린 신호에서는 한 번의 변화가 여러 에지로 잡힐 수 있는데, 그때 값을 키웁니다. 필터보다 짧은 펄스는 사라지므로 재려는 가장 짧은 펄스보다 충분히 짧게 둡니다.

5 V 신호나 오픈 드레인 출력은 연결하기 전에 확인할 것이 있습니다. 팬의 회전 신호는 보통 오픈 드레인이라 풀업 저항이 있어야 신호가 올라옵니다. 풀업은 MCU의 전원 전압으로 연결합니다.

## 느리면 주기를, 빠르면 개수를

1 MHz 신호의 주기는 84 MHz에서 84 tick입니다. 1 tick만 틀려도 1%가 넘습니다. 이럴 때는 정해진 시간(gate) 동안 에지가 몇 번 왔는지 셉니다. 두 방법 모두 1만큼의 오차가 있는데, 그 1이 차지하는 비율이 다릅니다.

| 신호 | 주기를 잴 때 | 0.1초 동안 셀 때 |
|---:|---:|---:|
| 10 Hz | 0.1 ppm | 1,000,000 ppm |
| 100 Hz | 1.2 ppm | 100,000 ppm |
| 1 kHz | 11.9 ppm | 10,000 ppm |
| 10 kHz | 119 ppm | 1,000 ppm |
| 100 kHz | 1,190 ppm | 100 ppm |
| 1 MHz | 11,905 ppm | 10 ppm |

ppm은 백만분의 일이고, 표는 측정이 아니라 계산입니다. 두 오차가 같아지는 곳은 √(타이머 클록 / gate 시간)입니다. 84 MHz와 0.1초라면 약 29 kHz이고, 그보다 느리면 주기를, 빠르면 개수를 고릅니다.

개수를 셀 때는 신호를 타이머의 클록으로 넣습니다. `SMCR`의 `SMS`를 7(external clock mode 1), `TS`를 5(`TI1FP1`)로 두면 `CNT`가 에지마다 하나씩 오릅니다. 다른 타이머로 0.1초마다 `CNT`를 읽어 앞의 값과 뺍니다. 인터럽트는 에지마다가 아니라 0.1초에 한 번이면 됩니다. 채널 핀으로 넣을 수 있는 주파수는 타이머 클록의 절반까지입니다([DS8626 Rev 12](https://www.st.com/resource/en/datasheet/stm32f407vg.pdf)의 표 52).

표의 오차에는 **클록 자체의 오차가 들어 있지 않습니다.** 내부 발진기로 돌면 그 오차가 결과에 그대로 옮겨집니다. 1 ppm까지 세어도 기준이 1% 틀리면 결과도 1% 틀립니다. 정확도가 필요하면 외부 크리스털을 쓰고, 그 오차를 마지막 자릿수의 기준으로 삼습니다.

## 증상에서 원인으로

| 증상 | 먼저 볼 곳 |
|---|---|
| 값이 늘 같은 비율로 높음 | 한 주기의 tick 수가 65,536을 넘는지. 또는 타이머 클록을 잘못 알고 있는지 |
| 가끔 한 번 길고 바로 다음은 짧음 | 넘침과 캡처의 순서 |
| 가끔 정확히 두 배 | `CC1OF`. 또는 신호의 에지를 필터가 지웠는지 |
| 실제보다 몇 배 높고 들쭉날쭉 | 에지 하나가 여러 번 잡힘. 필터와 배선 |
| 신호를 뽑아도 마지막 값이 남음 | 멈춤 처리 |

첫 줄의 둘은 다른 주파수를 넣어 가릅니다. 클록이 틀렸다면 어느 주파수에서도 같은 비율이고, 넘침이라면 빠른 신호에서는 맞습니다.

## 직접 돌려 보기

`extend.h`와 아래 파일을 한 디렉터리에 둡니다.

```bash
cc -Wall -Wextra -DWRONG sim.c -o sim_wrong && ./sim_wrong
cc -Wall -Wextra sim.c -o sim && ./sim
```

<details>
<summary>sim.c — 16비트 타이머와 늦는 인터럽트</summary>

```c title="sim.c"
/* sim.c: a 16-bit timer at 84 MHz and an interrupt that comes late */
#include <stdio.h>
#include <stdlib.h>
#include "extend.h"

int main(void) {
    const uint64_t period = 84000;              /* 1 kHz at 84 MHz */
    const long edges = 10000;
    uint64_t edge = 5000, wrap = 65536;         /* time of the next event */
    uint32_t turns = 0, last32 = 0;
    uint16_t last16 = 0;
    long n = 0, bad16 = 0, bad32 = 0;
    uint32_t odd16 = 0, low32 = UINT32_MAX, high32 = 0;
    srand(1);
    while (n < edges) {
        uint64_t now = (edge < wrap ? edge : wrap) + (uint64_t)(rand() % 2000);
        uint32_t sr = 0;
        static uint16_t ccr;
        if (wrap <= now) { sr |= UIF; wrap += 65536; }
        if (edge <= now) { sr |= CC1IF; ccr = (uint16_t)edge; edge += period; }
        if (!(sr & CC1IF)) { turns++; continue; }       /* only a wrap */
        uint32_t t = extend(&turns, sr, ccr);
        if (n > 0) {                            /* the first edge has no period */
            uint16_t p16 = (uint16_t)(ccr - last16);
            uint32_t p32 = t - last32;
            if (p16 != period) { bad16++; odd16 = p16; }
            if (p32 != period) {
                bad32++;
                if (p32 < low32) low32 = p32;
                if (p32 > high32) high32 = p32;
            }
        }
        last16 = ccr; last32 = t; n++;
    }
    printf("16 bit only : %5ld of %ld wrong", bad16, edges - 1);
    if (bad16) printf(", e.g. %u ticks = %.0f Hz", odd16, 84e6 / odd16);
    printf("\nwith turns  : %5ld of %ld wrong", bad32, edges - 1);
    if (bad32) printf(", %u to %u ticks", low32, high32);
    puts("");
}
```

</details>

난수의 순서는 C 라이브러리마다 달라 312라는 수는 바뀔 수 있습니다. 위의 결과는 macOS에서 나왔습니다. 레지스터 코드는 `arm-none-eabi-gcc` 16.2.0과 cmsis-device-f4 v2.6.10의 헤더로 컴파일했습니다. 경로는 자기 것으로 바꿉니다.

```bash
arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -O2 -Wall -Wextra -ffreestanding \
    -DSTM32F407xx -Icmsis-device-f4/Include -ICMSIS/Core/Include -c pulse_in.c
```

보드에서는 먼저 [5-01](/blog/embedded/modern-recipes/part5-01-pwm-output)의 PWM 출력을 PA0에 연결해 봅니다. 주파수와 duty를 아는 신호라 바로 비교할 수 있습니다. 다만 같은 클록으로 만들고 재는 것이라, 클록이 틀렸을 때는 둘이 함께 틀려 맞아 보입니다.

## 정리

- 부호 없는 뺄셈은 한 바퀴보다 짧은 차이에서만 맞습니다. 가장 느린 신호로 분주비를 정합니다.
- 바퀴 수를 셀 때는 넘침과 캡처의 순서를 캡처 값으로 가립니다.
- 데이터를 읽은 뒤 `CC1OF`를 봅니다.
- 첫 캡처는 버리고, 신호가 멈춘 경우를 따로 처리합니다.
- 느린 신호는 주기를 재고 빠른 신호는 개수를 셉니다. 경계는 √(타이머 클록 / gate 시간)입니다.

## 관련 항목

- [4-06: SysTick 타이머](/blog/embedded/modern-recipes/part4-06-systick-timer) — 부호 없는 뺄셈으로 시간을 비교하는 법
- [1-09: PWM 신호 생성](/blog/embedded/modern-recipes/part1-09-pwm-signal) — 같은 타이머로 신호를 만들 때의 계산
- [5-01: PWM 출력](/blog/embedded/modern-recipes/part5-01-pwm-output) — 시험용 신호를 만드는 드라이버
- [5-02: DC 모터 제어](/blog/embedded/modern-recipes/part5-02-dc-motor) — 두 신호로 방향까지 아는 encoder mode
