---
title: "PWM 출력 실전 — LED 밝기·모터 속도 제어"
slug: "embedded/modern-recipes/part5-01-pwm-output"
date: 2026-04-14T09:49:00
description: "STM32F407 타이머로 LED 밝기와 모터 전압을 조절하고, 도는 중에 duty와 주파수를 바꿀 때 생기는 잘못된 펄스를 레지스터 쓰기 시점별로 재현해 막습니다. complementary 출력과 DMA 파형까지 다룹니다."
series: "Modern Embedded Recipes"
seriesOrder: 49
tags: [recipes, peripheral, pwm]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **"PWM은 켜는 것보다 도는 중에 바꾸는 것이 어렵습니다."** 주기는 `ARR`, duty는 `CCR`이 정합니다. 두 값을 아무 때나 바꾸려면 preload를 켜고, 함께 바꿀 때는 갱신을 잠깐 막습니다.

## 어떤 상황에서 쓰나

LED 밝기를 256단계로 나눠 서서히 밝혔는데 어두운 쪽에서 계단이 보입니다. 모터 PWM 주파수를 운전 중에 올렸더니 가끔 툭 하고 힘이 빠집니다. 스코프로 정지 화면을 보면 주기도 duty도 맞습니다. 두 증상 모두 PWM을 *만드는* 코드가 아니라 *값을 고르고 바꾸는* 코드에서 나옵니다.

이 글은 STM32F407의 TIM3으로 PWM 네 채널을 내는 작은 드라이버를 만들고, 그 위에 LED와 모터를 올립니다. 그다음 PWM이 도는 중에 레지스터를 써서 파형이 깨지는 경우를 재현합니다. 마지막으로 TIM1로 complementary 출력과 DMA 파형을 만듭니다. 주파수·해상도·dead-time의 숫자를 고르는 계산은 [1-09 PWM 신호 생성](/blog/embedded/modern-recipes/part1-09-pwm-signal)에 있습니다.

실행 결과는 보드에서 잰 값이 아닙니다. 아래 C 코드를 Cortex-M4용으로 빌드해 에뮬레이터 Renode 1.17.1에서 돌리고, 타이머는 RM0090 Rev 23의 정의대로 직접 만든 모델을 붙여 출력 핀의 펄스 폭을 타이머 tick으로 셌습니다. 레지스터를 어떤 순서와 시점에 쓰면 어떤 펄스가 나오는지는 확인할 수 있지만, 핀의 전압, LED와 모터의 반응은 알 수 없습니다. 모델과 실험 코드는 [글 끝](#전체-코드로-재현하기)에 있습니다.

## 핵심 개념

### 카운터와 비교값

타이머는 카운터 `CNT`를 0부터 `ARR`까지 세고 0으로 돌아갑니다. PWM mode 1에서는 `CNT`가 `CCR`보다 작은 동안 출력이 켜집니다.

| 레지스터 | 정하는 것 | 이 글의 값 |
| --- | --- | --- |
| `PSC` | 카운터 속도. 타이머 클록을 `PSC + 1`로 나눔 | 0 (84 MHz 그대로) |
| `ARR` | 한 주기의 길이. `ARR + 1` tick | 4199 (4200 tick, 20 kHz) |
| `CCR1`~`CCR4` | 채널마다 켜져 있는 길이 | 0 ~ 4200 tick |

```text
PWM 주파수 = 타이머 클록 / ((PSC + 1) × (ARR + 1))
duty       = CCR / (ARR + 1)
```

100%를 내려면 `CCR`에 `ARR`이 아니라 `ARR + 1`을 써야 합니다. RM0090 17.3.10절은 "비교값이 `ARR`보다 크면 `OCxREF`가 1로, 비교값이 0이면 0으로 고정된다"고 정의합니다. `OCxREF`는 비교 결과를 담는 타이머 안의 신호이고, 극성을 거쳐 핀으로 나갑니다.

반대로 mode 2는 `CNT`가 `CCR`보다 작은 동안 꺼집니다. 이 글은 `CCR`을 키우면 켜진 시간이 늘어나는 mode 1만 씁니다. 켜짐이 high인지 low인지는 `CCER`의 `CCxP`가 따로 정하고, 리셋 값 0은 high입니다.

### 쓰는 레지스터와 쓰이는 레지스터

`ARR`과 `CCR`에는 값이 두 벌 있습니다. 코드가 읽고 쓰는 preload 레지스터와, 카운터가 실제로 비교하는 shadow 레지스터입니다. preload 값이 언제 shadow로 넘어가는지는 비트가 정합니다.

| 대상 | 0일 때 | 1일 때 |
| --- | --- | --- |
| `CCRx` — `CCMRx`의 `OCxPE` | 쓰는 즉시 반영 | 다음 update event에 반영 |
| `ARR` — `CR1`의 `ARPE` | 쓰는 즉시 반영 | 다음 update event에 반영 |
| `PSC` | 선택할 수 없음. 언제나 다음 update event에 반영 | |

update event는 카운터가 한 바퀴를 마칠 때 나고, `EGR`의 `UG` 비트로 직접 낼 수도 있습니다(17.3.1, 17.3.2, 17.4.7절). 그래서 preload를 켜면, 0부터 위로만 세는 지금 방식(upcounting)에서는 새 값이 언제나 주기의 경계에서 적용됩니다. 끄면 주기 한가운데에서도 적용됩니다. 그 차이는 [뒤에서](#도는-중에-값-바꾸기) 펄스로 확인합니다.

## 코드 예제

### 1. 네 채널 PWM 드라이버

TIM3의 네 채널을 PA6, PA7, PB0, PB1로 냅니다. 네 핀 모두 AF2입니다. 타이머 클록은 [4-04 클럭 설정](/blog/embedded/modern-recipes/part4-04-clock-setup)을 마친 뒤의 84 MHz이고, `gpio_init()`은 [4-03 GPIO 드라이버](/blog/embedded/modern-recipes/part4-03-gpio-driver)의 `gpio.h`·`gpio.c`입니다.

```c title="pwm.h"
/* pwm.h: four PWM outputs on TIM3, channels 1 to 4 = PA6, PA7, PB0, PB1 */
#ifndef PWM_H
#define PWM_H
#include <stdint.h>

void     pwm_init(uint32_t hz);          /* 1282 Hz or more */
uint32_t pwm_period(void);               /* timer ticks in one period */
void     pwm_write(uint32_t ch, uint32_t ticks);     /* 0 .. pwm_period() */
void     pwm_hold(void);                 /* collect several changes ... */
void     pwm_release(void);              /* ... and apply them together */
void     pwm_set_hz(uint32_t hz);        /* rescales every duty, rounds down */
#endif
```

```c title="pwm.c"
/* pwm.c */
#include "gpio.h"                        /* 4-03 */
#include "pwm.h"

#define TIM3_CLK 84000000u               /* after the clock setup of 4-04 */
#define PWM1     6u                      /* OCxM = 110: active while CNT < CCR */

static volatile uint32_t *const ccr[4] = {
    &TIM3->CCR1, &TIM3->CCR2, &TIM3->CCR3, &TIM3->CCR4,
};

void pwm_init(uint32_t hz) {
    RCC->APB1ENR |= RCC_APB1ENR_TIM3EN;
    RCC->AHB1ENR |= RCC_AHB1ENR_GPIOAEN | RCC_AHB1ENR_GPIOBEN;
    (void)RCC->AHB1ENR;                  /* let the clock enable take effect */

    TIM3->PSC   = 0;
    TIM3->ARR   = TIM3_CLK / hz - 1;
    TIM3->CCMR1 = (PWM1 << TIM_CCMR1_OC1M_Pos) | TIM_CCMR1_OC1PE
                | (PWM1 << TIM_CCMR1_OC2M_Pos) | TIM_CCMR1_OC2PE;
    TIM3->CCMR2 = (PWM1 << TIM_CCMR2_OC3M_Pos) | TIM_CCMR2_OC3PE
                | (PWM1 << TIM_CCMR2_OC4M_Pos) | TIM_CCMR2_OC4PE;
    for (uint32_t ch = 1; ch <= 4; ch++) pwm_write(ch, 0);
    TIM3->CCER = TIM_CCER_CC1E | TIM_CCER_CC2E | TIM_CCER_CC3E | TIM_CCER_CC4E;
    TIM3->EGR  = TIM_EGR_UG;             /* load PSC, ARR and CCR now */
    TIM3->CR1  = TIM_CR1_ARPE | TIM_CR1_CEN;

    /* Pins last: they go from input straight to a timer that outputs 0. */
    const gpio_config_t af2 = {.mode = GPIO_MODE_AF, .speed = GPIO_SPEED_MED, .af = 2};
    gpio_init(GPIOA, 6, &af2);
    gpio_init(GPIOA, 7, &af2);
    gpio_init(GPIOB, 0, &af2);
    gpio_init(GPIOB, 1, &af2);
}

uint32_t pwm_period(void) { return TIM3->ARR + 1; }

void pwm_write(uint32_t ch, uint32_t ticks) {
    const uint32_t top = pwm_period();
    *ccr[ch - 1] = ticks < top ? ticks : top;
}

void pwm_hold(void)    { TIM3->CR1 |= TIM_CR1_UDIS; }
void pwm_release(void) { TIM3->CR1 &= ~TIM_CR1_UDIS; }

void pwm_set_hz(uint32_t hz) {
    const uint32_t old = pwm_period(), top = TIM3_CLK / hz;
    pwm_hold();
    TIM3->ARR = top - 1;
    for (uint32_t i = 0; i < 4; i++) *ccr[i] = *ccr[i] * top / old;
    pwm_release();
}
```

`PWM1`의 6은 `OCxM` 필드에 넣는 2진수 110이고, PWM mode 1이라는 뜻입니다. 채널 1은 `CCMR1`의 bit 6:4, 채널 2는 bit 14:12에 이 값이 들어갑니다. 자리는 헤더의 `_Pos` 매크로가 알려 줍니다.

초기화 순서에는 이유가 두 가지 있습니다.

- **`UG`를 `CEN`보다 먼저 씁니다.** preload를 켰으므로 방금 쓴 `CCR`은 아직 비교에 쓰이지 않습니다. RM0090 17.3.10절도 카운터를 켜기 전에 `UG`로 모든 레지스터를 초기화하라고 적습니다.
- **핀은 맨 끝에 바꿉니다.** 타이머가 이미 0을 내고 있을 때 핀을 넘기면 초기화 도중의 값이 밖으로 나가지 않습니다.

리셋부터 `gpio_init()`까지 핀은 입력 상태로 떠 있습니다(8.3.1절). 이때 MOSFET 게이트가 떠 있으면 모터가 제멋대로 돌 수 있으므로, 게이트와 GND 사이에 pull-down 저항을 답니다. 이 구간은 코드로 막을 수 없습니다.

채널 1에 값을 쓰고 한 주기를 재면 다음과 같습니다.

```text
write    0: constant 0
write    1: high 1 of 4200 ticks
write 1050: high 1050 of 4200 ticks
write 2100: high 2100 of 4200 ticks
write 4199: high 4199 of 4200 ticks
write 4200: constant 1
write 9999: constant 1
```

4200에서 출력이 1로 고정되어야 진짜 100%입니다. 계산 실수로 큰 값이 들어와도 `pwm_write()`가 100%에서 멈춥니다.

### 2. LED 밝기

흔한 코드는 `ARR = 255`로 두고 `uint8_t` 값을 그대로 `CCR`에 씁니다. 여기에는 문제가 두 개 있습니다.

첫째, 최댓값 255를 써도 완전히 켜지지 않습니다. 한 주기가 256 tick이기 때문입니다. 8-bit 값을 그대로 쓰려면 한 주기를 255 tick으로, 즉 `ARR = 254`로 둡니다.

```text
period 256, duty 255: high 255 of 256 ticks
period 255, duty 255: constant 1
```

둘째, 눈은 빛의 양에 비례해 밝기를 느끼지 않습니다. Linux의 백라이트 드라이버 [`pwm_bl.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/video/backlight/pwm_bl.c#L141-L151)는 이 관계를 CIE 1931 밝기 공식으로 보정합니다. 느끼는 밝기를 0~100으로 놓고 이 공식에 넣으면, 255단계 duty를 1에서 2로 올릴 때는 밝기가 3.5만큼 뛰지만 200에서 201로 올릴 때는 0.2도 늘지 않습니다. 어두운 쪽에서만 계단이 보이는 이유입니다. 아래 함수는 거꾸로 느끼는 밝기를 0~255로 받아 duty를 계산합니다.

```c title="light.c"
/* light.c: brightness level to duty, using the CIE 1931 lightness formula */
#include "pwm.h"

uint32_t light_ticks(uint32_t level, uint32_t period) {   /* level 0 .. 255 */
    const float l = 100.0f * (float)level / 255.0f;
    const float y = (l + 16.0f) / 116.0f;
    const float lum = l <= 8.0f ? l / 903.3f : y * y * y;
    return (uint32_t)(lum * (float)period + 0.5f);
}

void rgb_set(uint32_t r, uint32_t g, uint32_t b) {
    const uint32_t top = pwm_period();
    const uint32_t tr = light_ticks(r, top), tg = light_ticks(g, top), tb = light_ticks(b, top);
    pwm_hold();
    pwm_write(1, tr);
    pwm_write(2, tg);
    pwm_write(3, tb);
    pwm_release();
}
```

서서히 밝히려면 단계를 하나씩 올립니다. `delay_ms()`는 [4-06 SysTick](/blog/embedded/modern-recipes/part4-06-systick-timer)의 것입니다.

```c
for (uint32_t level = 0; level < 256; level++) {
    pwm_write(1, light_ticks(level, pwm_period()));
    delay_ms(5);
}
```

0~255단계를 tick으로 바꾼 결과입니다. 한 주기의 tick 수를 바꿔 가며 `light_ticks()`를 PC에서 돌려 얻었고, 프로그램은 [글 끝](#전체-코드로-재현하기)의 `light_table.c`입니다.

| 한 주기 | 서로 다른 밝기 수 (256단계 중) | 1~255단계 중 꺼져 있는 단계 | 단계 1, 2, 3, 10의 tick |
| ---: | ---: | --- | --- |
| 255 tick | 174 | 1~4 | 0, 0, 0, 1 |
| 1000 tick | 235 | 1 | 0, 1, 1, 4 |
| 4200 tick | 256 | 없음 | 2, 4, 5, 18 |

보정하면 어두운 쪽 단계들이 몇 tick 안에 몰립니다. 한 주기가 255 tick이면 여러 단계가 같은 값이 되고, 처음 네 단계는 아예 꺼집니다. **LED에서 해상도가 필요한 곳은 밝은 쪽이 아니라 어두운 쪽입니다.** 이 글의 4200 tick이면 256단계가 모두 다른 값이 됩니다.

`rgb_set()`은 세 색을 `pwm_hold()`와 `pwm_release()` 사이에서 씁니다. 한 색만 먼저 바뀐 주기가 생기지 않게 하기 위해서이고, 원리는 [뒤에서](#arr과-ccr을-함께-바꿀-때) 설명합니다.

### 3. 모터 구동

한 방향으로만 도는 팬이나 펌프는 채널 하나와 N-channel MOSFET 하나로 돌립니다. 모터를 전원과 MOSFET 사이에 두고, MOSFET이 꺼진 동안에도 모터 전류가 흐를 길이 있도록 모터와 나란히 다이오드를 답니다. 다이오드의 음극(띠가 있는 쪽)은 모터 전원의 +를 향합니다. 거꾸로 달면 MOSFET이 켜질 때 전원이 다이오드를 거쳐 단락됩니다. MCU 핀이 게이트를 바로 구동한다면 3.3 V 게이트 전압에서 켜짐 저항이 보장된 MOSFET을 고릅니다. MCU 핀에 모터를 바로 연결하지 않습니다.

![PB1이 N-channel MOSFET의 게이트를 구동하고, 게이트와 GND 사이에 pull-down 저항, 모터와 나란히 다이오드가 달린 회로. 다이오드 음극은 모터 전원 +를 향하고, 모터 전원과 보드가 GND를 함께 씀](/images/blog/modern-recipes/diagrams/part5-01-lowside-motor.svg)

모터는 LED와 고르는 기준이 다릅니다.

- **주파수는 20 kHz 이상으로 둡니다.** 전류가 PWM 주기마다 오르내리고, 이 떨림이 귀에 들리는 대역에 있으면 소리가 납니다. Portescap의 [brushed DC 모터 PWM 글](https://www.machinedesign.com/materials/article/21125511/controlling-brushed-dc-motors-using-pwm)도 가청 대역 위, 20 kHz 이상을 권합니다. 너무 올리면 MOSFET이 켜고 꺼지며 잃는 전력이 늘고 해상도가 줄어듭니다.
- **출발은 서서히 합니다.** 모터가 돌면 권선에 속도에 비례하는 전압이 거꾸로 생겨 전류를 줄입니다. 이 전압이 역기전력(back-EMF)입니다. 멈춘 모터에는 이것이 없어 전류를 막는 것이 권선 저항뿐입니다. 처음부터 100%를 걸면 전원 전압을 권선 저항으로 나눈 만큼의 전류가 흐릅니다.

```c title="fan.c"
/* fan.c: one-direction motor on channel 4 (PB1) through a low-side MOSFET */
#include "pwm.h"

#define RAMP 2u                          /* permille per ms: 0 to 100 % in 0.5 s */
static volatile uint32_t target;
static uint32_t now;

void fan_set(uint32_t permille) { target = permille < 1000 ? permille : 1000; }

void fan_tick_1ms(void) {                /* call from a 1 ms interrupt */
    const uint32_t t = target;
    if (now < t) now = now + RAMP < t ? now + RAMP : t;
    else now = t;                        /* slowing down needs no ramp */
    pwm_write(4, pwm_period() * now / 1000);
}
```

`fan_set(1000)` 뒤에 `fan_tick_1ms()`를 부른 횟수별 출력입니다. 0에서 100%까지 500번, 1 ms마다 부르면 0.5초가 걸립니다.

```text
  1 ms: high 8 of 4200 ticks
100 ms: high 840 of 4200 ticks
250 ms: high 2100 of 4200 ticks
500 ms: constant 1
stop: constant 0
```

0.5초는 예시입니다. 관성이 큰 부하라면 더 길게 잡고, 전원 전류를 보면서 줄입니다.

duty가 정하는 것은 모터에 걸리는 평균 전압이지 속도가 아닙니다. 같은 duty라도 부하가 무거우면 느려집니다. 팬은 이것으로 충분하지만, 정한 속도를 지키거나 방향을 바꿔야 한다면 H-bridge와 encoder를 쓰는 [5-02 DC 모터 제어](/blog/embedded/modern-recipes/part5-02-dc-motor)로 넘어갑니다.

## 도는 중에 값 바꾸기

### `CCR` 하나를 바꿀 때

preload를 끄고(`OC1PE = 0`) `CNT`가 2000일 때 `CCR1`을 바꿨습니다. 아래 줄은 핀에서 기록한 펄스이고, H와 L 뒤의 숫자가 tick입니다. 정상이라면 H는 1000이나 3000만 나와야 합니다.

```text
OC1PE = 0
3000 -> 1000 at CNT 2000: L998 H2004 L2196 H1000 L3200 H1000 L3200
1000 -> 3000 at CNT 2000: L2998 H1000 L1004 H996 L1200 H3000 L1200
OC1PE = 1
3000 -> 1000 at CNT 2000: L998 H3000 L1200 H1000 L3200 H1000 L3200
1000 -> 3000 at CNT 2000: L2999 H1000 L3200 H3000 L1200 H3000 L1200
```

줄일 때는 펄스가 쓰는 순간에 잘려 2004 tick이 됩니다. `CNT`가 2000인 것을 읽고 `CCR1`에 쓰기까지 4 tick이 지났기 때문이고, 아래 그림은 이 4 tick을 빼고 그렸습니다. 늘릴 때는 이미 꺼진 출력이 2004에서 다시 켜져 3000까지 996 tick 동안 이어지므로, 한 주기에 펄스가 두 번 나옵니다. `CNT`를 0에서 4000까지 100씩 옮겨 가며 바꾸면 두 방향 모두 41곳 중 20곳에서 이런 펄스가 나왔고, preload를 켜면 한 곳도 없었습니다.

![CCR1을 3000에서 1000으로, 1000에서 3000으로 바꿀 때의 출력. preload를 끄면 바꾸는 주기에 2000 tick짜리 펄스나 두 번째 펄스가 생기고, 켜면 다음 주기부터 새 폭으로 바뀐다](/images/blog/modern-recipes/diagrams/part5-01-live-update.svg)

어긋난 펄스는 바꿀 때마다 한 주기, 50 µs뿐입니다. 가끔 바꾸는 LED라면 눈에 띄지 않습니다. 문제가 되는 것은 주기마다 바꾸는 파형과, 스위치가 한 번 더 켜고 꺼지는 전력 회로입니다. `OCxPE`를 켜는 데는 비용이 없으므로 처음부터 켜 둡니다.

### `ARR`만 잘못 바꿔도 멈춥니다

`ARR`은 결과가 더 큽니다. 20 kHz, 50%로 돌다가 `CNT`가 3000일 때 40 kHz로 바꿨습니다. `ARR`은 4199에서 2099로 줄어듭니다.

```text
ARPE = 0: L1698 H2100 L63436 H3150 L1050 H1050
ARPE = 1: L1698 H2100 L2100 H1050 L1050 H1050
```

`ARPE`가 0이면 출력이 63436 tick, **755 µs 동안 꺼집니다.** 원래 꺼져 있던 시간의 30배입니다. 카운터가 이미 새 `ARR`을 지나쳤기 때문입니다. 0으로 돌아가는 조건은 `CNT`가 `ARR`과 *같아지는* 것이라, 3000에서 출발한 카운터는 16-bit 끝인 65535까지 갔다가 돌아와야 2099를 만납니다.

![CNT가 3000일 때 ARR을 4199에서 2099로 줄인 경우. ARPE가 0이면 카운터가 65535까지 올라갔다 돌아오는 755 µs 동안 출력이 꺼지고, 1이면 그 주기를 마친 뒤 새 주기로 바뀐다](/images/blog/modern-recipes/diagrams/part5-01-arr-overshoot.svg)

그림에서 볼 곳은 `ARR` 선이 카운터보다 *아래로* 내려가는 순간입니다. 두 선이 다시 만나려면 한 바퀴를 다 돌아야 합니다.

이 동작은 매뉴얼에 직접 적혀 있지 않아 모델의 해석이 들어갔습니다([글 끝](#전체-코드로-재현하기)의 목록). 돌아온 뒤의 `H3150`은 옛 `CCR` 2100으로 켜진 주기에 새 주기의 1050이 이어진 것입니다.

회로는 핀이 low일 때 켜지는데 `CCxP`를 0으로 둔 채 쓰고 있었다면, 755 µs 동안 완전히 켜집니다. 주파수를 실행 중에 바꾸는 코드에서는 `ARPE`가 선택 사항이 아닙니다.

### `ARR`과 `CCR`을 함께 바꿀 때

preload를 모두 켜도 구멍이 하나 남습니다. `ARR`을 쓴 뒤 `CCR`을 쓰기 전에 주기가 끝나면, 새 `ARR`과 옛 `CCR`이 짝을 이룬 주기가 하나 나옵니다. 50%에서 40 kHz로 바꾸는 중이었다면 `ARR + 1`과 옛 `CCR`이 둘 다 2100이라, 그 주기는 duty가 100%입니다.

두 쓰기가 붙어 있으면 틈이 몇 cycle뿐이라 시험에서는 거의 보이지 않습니다. 하지만 그 사이에 인터럽트가 들어오면 틈이 벌어집니다. 바꾸기 시작하는 시점을 한 주기에 840곳으로 나눠 모두 돌렸습니다. 인터럽트를 실제로 걸지는 않고, 두 쓰기 사이에 5 µs를 도는 반복문을 넣어 같은 틈을 만들었습니다.

| 바꾸는 방법 | 잘못된 펄스가 나온 시점 |
| --- | ---: |
| `ARR`, `CCR`을 이어서 씀 | 0 / 840 |
| 두 쓰기 사이에 5 µs 대기 | 85 / 840 |
| 같은 5 µs 대기, `pwm_hold()`와 `pwm_release()` 사이에서 씀 | 0 / 840 |
| `pwm_set_hz(40000)` | 0 / 840 |

첫 줄의 0은 안전하다는 뜻이 아닙니다. 틈이 좁아서 840곳 중 어디에도 걸리지 않았을 뿐입니다. 걸릴 확률은 틈의 길이를 주기로 나눈 값입니다. 5 µs면 50 µs의 10%이고, 85/840이 그 값입니다. 실제로 나온 펄스는 다음과 같습니다. 가운데 틈이 있어야 할 자리까지 이어져 3150 tick이 됐습니다.

```text
  CNT 3775: H3150 L1050 H1050 L1050 H1050
```

`pwm_hold()`는 `CR1`의 `UDIS`를 켭니다. 그동안 카운터는 옛 값으로 계속 돌지만 update event가 나지 않아 shadow가 바뀌지 않습니다. RM0090 17.3.2절은 이 비트의 용도를 "preload 레지스터에 새 값을 쓰는 동안 shadow 레지스터가 갱신되는 것을 피하려는 것"이라고 적습니다. 인터럽트를 막지 않고도 여러 값을 한 주기에 맞출 수 있습니다.

다만 `pwm_hold()`는 겹쳐 부를 수 없습니다. main에서 막아 둔 사이에 인터럽트가 `pwm_release()`를 부르면 main의 묶음이 풀립니다. 그래서 두 함수는 한 곳에서만 부릅니다. 앞의 `fan_tick_1ms()`는 인터럽트에서 돌지만 `pwm_write()`로 채널 4 하나만 쓰므로, main의 LED 코드와 함께 써도 묶음을 풀지 않습니다.

`pwm_set_hz()`는 다릅니다. `ARR`을 쓴 직후에 `fan_tick_1ms()`가 끼어들어 새 주기로 계산한 `CCR4`를 써 놓으면, 남은 반복문이 그 값을 한 번 더 환산합니다. 40 kHz에서 20 kHz로 내리면서 이 순서를 재현했더니 50%여야 할 채널 4가 4200 tick, 곧 100%가 됐습니다. 다음 1 ms tick까지 그대로입니다. 팬을 함께 쓸 때는 주파수도 `fan_tick_1ms()`를 부르는 인터럽트 안에서 바꿉니다.

환산할 때마다 소수점 아래를 버리는 것도 알아 둡니다. 20 → 40 → 20 kHz로 돌아오면 1 tick이던 duty는 0이 됩니다. LED는 주파수를 바꾼 뒤 밝기를 다시 씁니다.

## 두 스위치를 번갈아 켜기

모터를 양방향으로 돌리는 H-bridge는 스위치 네 개로 된 회로입니다. 전원과 GND 사이에 위아래로 놓인 스위치 한 쌍이 모터의 한쪽 단자를 맡고, 이 한 쌍을 half bridge라고 합니다. 위아래가 동시에 켜지면 전원이 GND로 바로 이어집니다. 그래서 둘은 서로 반대로 켜고, 바꾸는 사이에 둘 다 꺼진 시간(dead-time)을 둡니다.

이렇게 짝을 이루어 반대로 움직이는 출력이 complementary 출력이고, 타이머에서는 CH1과 CH1N이 한 쌍입니다. 두 핀은 MOSFET에 바로 잇지 않고 게이트 드라이버의 위쪽·아래쪽 입력에 연결합니다. F407에서 이 출력을 내는 것은 TIM1과 TIM8뿐입니다. TIM1은 APB2 타이머라 168 MHz로 돕니다. dead-time을 고르는 방법과 양 끝에서 잃는 duty는 [1-09](/blog/embedded/modern-recipes/part1-09-pwm-signal#dead-time--complementary-출력)에서 계산했고, 여기서는 그 값 `DTG = 42`(250 ns)를 씁니다.

```c title="bridge.c"
/* bridge.c: one half bridge on TIM1, PA8 = high side, PB13 = low side */
#include "gpio.h"                        /* 4-03 */

#define HALF_PERIOD 4200u                /* 168 MHz / (2 * 4200) = 20 kHz */

void bridge_init(void) {
    RCC->APB2ENR |= RCC_APB2ENR_TIM1EN;
    RCC->AHB1ENR |= RCC_AHB1ENR_GPIOAEN | RCC_AHB1ENR_GPIOBEN;
    (void)RCC->AHB1ENR;

    TIM1->PSC   = 0;
    TIM1->ARR   = HALF_PERIOD;           /* center-aligned: no "- 1" */
    TIM1->CR1   = TIM_CR1_CMS_0 | TIM_CR1_ARPE;
    TIM1->CCMR1 = (6u << TIM_CCMR1_OC1M_Pos) | TIM_CCMR1_OC1PE;
    TIM1->CCR1  = 0;
    TIM1->CCER  = TIM_CCER_CC1E | TIM_CCER_CC1NE;
    TIM1->BDTR  = (42u << TIM_BDTR_DTG_Pos) | TIM_BDTR_OSSI;   /* 42 / 168 MHz = 250 ns */
    TIM1->EGR   = TIM_EGR_UG;
    TIM1->CR1  |= TIM_CR1_CEN;

    const gpio_config_t af1 = {.mode = GPIO_MODE_AF, .speed = GPIO_SPEED_HIGH, .af = 1};
    gpio_init(GPIOA, 8, &af1);
    gpio_init(GPIOB, 13, &af1);
}

void bridge_write(uint32_t ticks) { TIM1->CCR1 = ticks < HALF_PERIOD ? ticks : HALF_PERIOD; }
void bridge_on(void)  { TIM1->BDTR |= TIM_BDTR_MOE; }
void bridge_off(void) { TIM1->BDTR &= ~TIM_BDTR_MOE; }   /* both switches off */
```

TIM3 코드와 다른 점은 세 가지입니다.

- **`ARR`에서 1을 빼지 않습니다.** center-aligned mode는 0에서 `ARR`까지 올라갔다 내려오므로 한 주기가 2 × `ARR` tick입니다. update event도 꼭대기와 바닥에서 한 번씩 납니다. 그래서 새 `CCR1`이 주기의 한가운데에서 적용되어 좌우 폭이 다른 주기가 하나 나올 수 있습니다. 펄스가 하나 더 생기지는 않습니다.
- **`MOE`가 1이어야 출력이 나옵니다.** 리셋 값은 0입니다. 초기화를 마치고도 출력을 끈 채로 두었다가, 준비가 되면 `bridge_on()`을 부릅니다.
- **`OSSI`를 켭니다.** `MOE = 0`일 때 타이머가 핀을 놓지 않고 꺼짐 레벨로 잡고 있게 합니다. 0이면 핀이 GPIO 설정으로 넘어갑니다(17.4.18절).

`bridge_off()`가 별도 함수인 것도 중요합니다. `bridge_write(0)`은 끄는 명령이 아닙니다.

```text
MOE = 0: high side constant 0
CCR1 = 0
  high side constant 0
  low side  constant 1
CCR1 = 21
  high side constant 0
  low side  high 8316 of 8400 ticks
CCR1 = 2100
  high side high 4158 of 8400 ticks
  low side  high 4158 of 8400 ticks
CCR1 = 4200
  high side constant 1
  low side  constant 0
MOE = 0: low side  constant 0
```

`CCR1 = 21`에서는 위쪽이 켜질 시간 42 tick이 dead-time 42 tick과 같아, duty를 주었는데도 위쪽 출력이 나오지 않습니다. RM0090은 dead-time이 펄스보다 *길* 때만 펄스가 사라진다고 적으므로, 꼭 같은 이 경계의 결과는 모델의 해석입니다.

`CCR1 = 0`이면 아래쪽 스위치가 계속 켜져 있습니다. H-bridge 양쪽이 이 상태면 모터 두 단자가 GND로 묶여 brake가 걸립니다. 손을 떼려면 `MOE`를 내립니다. 50%에서 두 출력이 각각 4158 tick이고, 8400에서 모자라는 84 tick이 dead-time 두 번입니다.

양 끝도 봐 두어야 합니다. 위쪽 스위치의 게이트 전압을 bootstrap 커패시터로 만드는 게이트 드라이버는 아래쪽이 켜져 있을 때 커패시터를 충전합니다(TI [SLUA887](https://www.ti.com/lit/pdf/slua887)). `CCR1 = 4200`을 계속 유지하면 충전할 틈이 없으므로, 그런 드라이버를 쓴다면 데이터시트의 최대 duty를 상한으로 둡니다.

## DMA로 주기마다 duty 바꾸기

duty를 주기마다 바꾸면 사인파 같은 파형을 만들 수 있습니다. 1초에 2만 번 인터럽트를 받는 대신 DMA가 표에서 다음 값을 꺼내 `CCR3`에 씁니다. TIM1 채널 3의 요청은 DMA2 stream 6, channel 6으로 들어갑니다(RM0090 Table 44). DMA 설정의 의미는 [4-10 DMA 기초](/blog/embedded/modern-recipes/part4-10-dma-basics)에서 다뤘습니다. `sine.c`와 `bridge.c`는 둘 다 TIM1을 처음부터 설정하므로, 한 프로그램에서는 둘 중 하나만 부릅니다.

```c title="sine.c"
/* sine.c: TIM1 channel 3 on PE13, duty from a table through DMA2 stream 6 */
#include <math.h>
#include "gpio.h"                        /* 4-03 */

#define TOP    8400u                     /* 168 MHz / 8400 = 20 kHz */
#define POINTS 256u                      /* 20 kHz / 256 = 78.1 Hz sine */
static uint16_t table[POINTS];

void sine_init(void) {
    for (uint32_t i = 0; i < POINTS; i++)
        table[i] = (uint16_t)(TOP / 2 + 4000.0f * sinf(6.2831853f * (float)i / POINTS));

    RCC->APB2ENR |= RCC_APB2ENR_TIM1EN;
    RCC->AHB1ENR |= RCC_AHB1ENR_DMA2EN | RCC_AHB1ENR_GPIOEEN;
    (void)RCC->AHB1ENR;

    TIM1->PSC   = 0;
    TIM1->ARR   = TOP - 1;
    TIM1->CCMR2 = (6u << TIM_CCMR2_OC3M_Pos) | TIM_CCMR2_OC3PE;  /* preload is required */
    TIM1->CCR3  = table[POINTS - 1];
    TIM1->CCER  = TIM_CCER_CC3E;
    TIM1->BDTR  = TIM_BDTR_MOE;
    TIM1->EGR   = TIM_EGR_UG;

    DMA2_Stream6->CR   = 0;
    while (DMA2_Stream6->CR & DMA_SxCR_EN) {}
    DMA2->HIFCR        = 0x3Du << 16;    /* old flags of stream 6 */
    DMA2_Stream6->PAR  = (uint32_t)&TIM1->CCR3;
    DMA2_Stream6->M0AR = (uint32_t)table;
    DMA2_Stream6->NDTR = POINTS;
    DMA2_Stream6->CR   = (6u << DMA_SxCR_CHSEL_Pos) | DMA_SxCR_DIR_0 | DMA_SxCR_MINC
                       | DMA_SxCR_PSIZE_0 | DMA_SxCR_MSIZE_0 | DMA_SxCR_CIRC;
    DMA2_Stream6->CR  |= DMA_SxCR_EN;

    TIM1->DIER = TIM_DIER_CC3DE;         /* one request per compare match */
    TIM1->CR1  = TIM_CR1_ARPE | TIM_CR1_CEN;
    gpio_init(GPIOE, 13, &(gpio_config_t){.mode = GPIO_MODE_AF, .speed = GPIO_SPEED_MED, .af = 1});
}
```

여기서 `OC3PE`를 빼면 어떻게 될까요. 값이 주기마다 바뀌므로 앞에서 본 어긋난 펄스가 계속 나옵니다. 그런데 결과는 그보다 나쁩니다.

```text
OC3PE = 1: 256 periods, 256 pulses, 256 table entries used
  H4024 L4299 H4200 L4200 H4298 L4102 H4396 L4004
OC3PE = 0: 256 periods, 433 pulses, 432 table entries used
  H4019 L12 H283 L12 H86 L12 H86 L12
```

DMA 요청은 `CNT`가 `CCR3`과 같아질 때 납니다. preload가 없으면 DMA가 쓴 다음 값이 곧바로 비교에 쓰입니다. 사인파가 커지는 구간에서는 그 값이 지금 `CNT`보다 크므로 출력이 다시 켜지고, 조금 뒤 또 같아져 요청이 또 나갑니다. 출력의 `L12`가 그 틈으로, 요청이 나간 뒤 DMA가 새 값을 쓸 때까지의 12 tick입니다. 한 주기에 표가 여러 칸씩 넘어가 256주기 동안 432칸을 썼습니다. 파형이 일그러질 뿐 아니라 **주파수까지 빨라집니다.**

432라는 수는 모델에 넣은 DMA 지연 12 tick(`dmaDelay`)에 따라 달라집니다. 지연을 2, 30, 60, 120 tick으로 바꾸면 446, 408, 366, 257칸이었습니다. 이 표에서 가장 큰 증가폭이 99 tick이라, 지연이 그보다 길면 증상이 거의 사라집니다. 실제 칩의 지연은 버스가 얼마나 바쁜지에 달려 있으므로, 어떤 날은 되고 어떤 날은 안 되는 버그가 됩니다. preload를 켠 결과는 다섯 경우 모두 256칸이었습니다.

PE13에 RC low-pass filter를 달면 20 kHz는 줄고 20 kHz / 256 = 78.1 Hz 사인파가 남습니다. 차단 주파수 1 / (2πRC)를 두 주파수 사이에 둡니다. 1 kΩ과 0.1 µF이면 약 1.6 kHz입니다. 스코프에서는 0 V가 아니라 핀 전압의 절반을 중심으로 오르내립니다.

## 측정 / 동작 확인

보드에서는 다음 프로그램을 올리고 PA6을 스코프로 봅니다. 처음 5초는 duty 25%를 유지하고, 그 뒤로는 1 ms마다 `CCR1`을 3000과 1000으로 번갈아 바꿉니다.

```c title="main.c"
/* main.c: bench program for channel 1 (PA6) */
#include "stm32f4xx.h"
#include "pwm.h"

#define PRELOAD 1                        /* 0: watch the wrong pulses appear */

int  clock_init_168mhz_safe(void);       /* 4-04 */
void systick_init_1ms(uint32_t cpu_hz);  /* 4-06 */
void delay_ms(uint32_t ms);              /* 4-06 */

int main(void) {
    if (clock_init_168mhz_safe() != 0) for (;;) {}
    systick_init_1ms(168000000u);
    pwm_init(20000);
    pwm_write(1, 1050);                  /* 25 %: check 50 us and 12.5 us first */
    delay_ms(5000);
    if (!PRELOAD) TIM3->CCMR1 &= ~TIM_CCMR1_OC1PE;
    for (uint32_t n = 0; ; n++) {
        delay_ms(1);
        for (volatile uint32_t d = n % 1000; d; d--) {}   /* move along the period */
        pwm_write(1, n & 1 ? 3000 : 1000);
    }
}
```

쓰기 바로 앞의 빈 반복문은 쓰는 시점을 주기 안에서 옮깁니다. SysTick과 TIM3은 같은 클록에서 나오고 1 ms가 정확히 20주기라서, 이것이 없거나 `delay_ms()` *앞에* 있으면 언제나 거의 같은 `CNT`에서 쓰게 됩니다. 실제로 앞에 두고 모델에서 돌렸더니 preload를 껐는데도 펄스 6,000개 가운데 1개만 어긋났습니다. 증상이 안 나온다고 코드가 맞는 것은 아닙니다. 지금 순서로는 `PRELOAD` 0에서 1,000번 바꾸는 동안 어긋난 펄스가 591개 나왔고, 1에서는 하나도 없었습니다. 모델에서 돌릴 때는 1 ms 대기를 SysTick 플래그를 기다리는 반복문으로 바꾸고, 처음 5초는 뺐습니다.

스코프로 볼 순서는 다음과 같습니다.

1. **주기.** `pwm_init(20000)`이면 50 µs입니다. 262.5 µs이면 4-04의 클록 설정이 적용되지 않아 타이머가 리셋 뒤의 16 MHz로 돌고 있는 것입니다. 두 배나 절반이면 `TIM3_CLK`가 실제 클록과 다릅니다. 4-04의 APB1 prescaler를 확인합니다.
2. **duty 25%와 75%.** high가 12.5 µs와 37.5 µs여야 합니다. 둘이 뒤바뀌었다면 극성이나 회로가 반전되어 있습니다.

![20 kHz PWM의 duty 25%와 75%. 주기는 둘 다 50 µs이고 high가 각각 12.5 µs와 37.5 µs다](/images/blog/modern-recipes/diagrams/part5-01-pwm-duty-compare.svg)

3. **0%와 100%.** 펄스가 하나도 없는 직선이어야 합니다. 100%에서 주기마다 가는 틈이 보이면 `CCR`이 `ARR + 1`에 못 미친 것입니다.
4. **바꾸는 순간.** 일반 트리거로는 한 번뿐인 펄스를 놓칩니다. `PRELOAD`를 0으로 바꿔 올리고 pulse-width 트리거를 두 번 나눠 겁니다. 한 번은 폭이 두 값 *사이*인 펄스에, 한 번은 두 값보다 넓거나 좁은 펄스에 멈추게 합니다. 앞에서 본 2004 tick짜리 펄스(23.9 µs)는 11.9 µs와 35.7 µs 사이라서 첫 번째 설정에만 걸립니다. `PRELOAD`를 1로 되돌리면 어느 쪽도 걸리지 않아야 합니다.
5. **complementary 출력.** 모터 전원은 끄고 보드 전원만 켠 채로 `bridge_write(2100)`과 `bridge_on()`을 부른 뒤, 두 채널로 CH1과 CH1N을 함께 보고, 바뀌는 곳마다 250 ns 간격이 있는지 확인합니다.

디버거로 멈출 때도 PWM은 멈추지 않습니다. `DBG_TIMx_STOP`의 리셋 값이 0이라 breakpoint에서 코어가 서도 타이머는 마지막 duty를 계속 냅니다(38.16.2절, 리셋 값은 38.16.4·38.16.5절). 속도를 고쳐 주던 코드는 멈췄는데 모터는 계속 돕니다. TIM1은 `DBGMCU->APB2FZ`의 `DBG_TIM1_STOP`을 켜 두면 카운터가 멈추고 출력도 `MOE = 0`처럼 꺼집니다. 이 출력 차단은 complementary 출력이 있는 타이머에만 해당합니다.

TIM3에서 `DBG_TIM3_STOP`을 켜면 카운터만 멈춥니다. 비교 결과가 더 바뀌지 않으니 핀도 그 순간의 레벨에 남는다고 봐야 합니다. 켜진 구간에서 멈추면 모터에 100%가 계속 걸리는 셈입니다. 모터를 단 TIM3에는 이 비트를 켜지 말고, breakpoint를 걸기 전에 모터 전원을 끊습니다.

## 자주 보는 함정

> ⚠️ 주파수를 올리면 해상도가 줄어듭니다

한 주기의 tick 수가 곧 duty 단계 수입니다. 84 MHz 타이머에서 20 kHz는 4200단계, 100 kHz는 840단계, 328 kHz는 256단계입니다. 모터는 소리 때문에 20 kHz가 필요하지만 LED는 그렇지 않습니다. 같은 타이머의 네 채널은 `ARR`을 공유하므로, 둘의 요구가 다르면 타이머를 나눕니다.

> ⚠️ 16-bit를 넘는 `ARR`

TIM3의 `ARR`은 16-bit입니다. `PSC = 0`이면 84 MHz / 65536 ≈ 1282 Hz가 가장 낮은 주파수입니다. 더 낮은 주파수가 필요하면 `PSC`를 올립니다. 이때 초기화의 `UG`를 빼먹으면 첫 주기가 `PSC = 0`의 속도로 돕니다. [5-04 서보 모터](/blog/embedded/modern-recipes/part5-04-servo-motor)의 50 Hz가 그런 경우입니다.

> ⚠️ TIM1에서 출력이 전혀 안 나옴

설정이 모두 맞는데 핀이 조용하면 `BDTR`의 `MOE`부터 봅니다. TIM3에는 없는 비트라서, TIM3 코드를 TIM1로 옮길 때 빠지기 쉽습니다.

> ⚠️ 너무 짧은 dead-time

250 ns는 예시입니다. 쓰는 MOSFET이 꺼지는 데 걸리는 시간과 게이트 드라이버의 지연 차이보다 길게 잡습니다.

## 정리

- 한 주기는 `ARR + 1` tick이고, 100%를 내려면 `CCR`에 `ARR + 1`을 씁니다.
- LED는 어두운 쪽 해상도가, 모터는 20 kHz 이상의 주파수가 값을 정합니다.
- `OCxPE`와 `ARPE`는 처음부터 켭니다. `ARPE` 없이 `ARR`을 줄이면 카운터가 새 값을 지나쳐 755 µs 동안 출력이 사라질 수 있습니다.
- `ARR`과 `CCR`처럼 짝을 이루는 값은 `UDIS`로 묶어 한 주기에 함께 바꿉니다.
- complementary 출력에서 duty 0은 끄는 것이 아닙니다. 끌 때는 `MOE`를 내립니다.

다음 편은 **DC 모터 제어**입니다. H-bridge를 PWM으로 양방향 구동하고, encoder로 속도를 재서 유지합니다.

## 전체 코드로 재현하기

아래 파일과 앞의 `pwm.h`, `pwm.c`, `light.c`, `fan.c`, `bridge.c`, `sine.c`, 그리고 4-03의 `gpio.h`, `gpio.c`를 새 폴더에 저장합니다. 필요한 것은 Arm GNU Toolchain 14.2.Rel1과 [Renode 1.17.1](https://github.com/renode/renode/releases/tag/v1.17.1)이고, `arm-none-eabi-gcc`와 `renode`가 `PATH`에 있어야 합니다. macOS의 Renode는 `Renode.app/Contents/MacOS` 안에 있습니다.

```bash
git clone --depth 1 -b v6.1.0 https://github.com/ARM-software/CMSIS_6
git clone --depth 1 -b v2.6.10 https://github.com/STMicroelectronics/cmsis-device-f4
for lab in duty byte fan ccr arr pair bridge sine; do sh run.sh lab_$lab; done
```

실험 이름은 본문 순서와 같습니다. `duty`·`byte`·`fan`은 코드 예제의 1·2·3절, `ccr`·`arr`·`pair`는 '도는 중에 값 바꾸기'의 세 소절, `bridge`는 half bridge, `sine`은 DMA입니다. DMA 지연은 `f407.repl`의 `tim1`에 `dmaDelay: 60`처럼 한 줄을 더해 바꿉니다. `sh run.sh lab_ccr -O0`처럼 최적화 수준도 바꿀 수 있습니다. `-O0`과 `-Os`에서는 쓰는 시점이 몇 tick 달라져 잘린 펄스의 폭이 조금 바뀌고, 판정은 같았습니다.

모델이 실물과 다른 점은 다음과 같습니다.

- 카운터가 `ARR`을 지나친 뒤의 동작은 RM0090이 upcounting mode에서 따로 적지 않습니다. "0부터 `ARR`까지 센 뒤 0으로 돌아간다"(17.3.2절)와, center-aligned에서 `CNT`에 `ARR`보다 큰 값을 쓰면 계속 올라간다는 설명(17.3.10절)을 따랐습니다. 65535에서 0으로 넘어갈 때는 update event가 없다고 보았습니다.
- 명령어 하나를 168 MHz의 한 cycle로 셉니다. 실제 코어의 실행 시간이 아니므로, 틈이 몇 cycle인지 같은 값은 이 결과에서 읽지 않습니다.
- `CEN`을 켠 뒤 카운터가 1 클록 늦게 출발하는 것과 레지스터 쓰기가 버스를 건너는 지연은 넣지 않았습니다.
- 구현한 것은 upcounting, center-aligned mode 1, PWM mode 1, 정방향 극성뿐입니다. break 입력, repetition counter, OSSI에 따른 Hi-Z는 없습니다. `MOE = 0`은 모두 0으로 기록합니다.
- GPIO와 RCC는 값을 저장하기만 합니다. 핀의 AF 번호가 틀려도 이 실험은 알아채지 못합니다.
- DMA는 메모리에서 `CCR3`로 가는 16-bit 원형 전송만 흉내 냅니다.

<details>
<summary>실행: run.sh, build.sh, run.resc, f407.repl, link.ld</summary>

```bash title="run.sh"
# sh run.sh lab_duty [-O0]
set -e
sh build.sh "$@"
rm -f out.txt
renode --config renode.cfg --plain --disable-gui --console run.resc < /dev/null > renode.log 2>&1
cat out.txt
```

```bash title="build.sh"
# sh build.sh lab_duty [-O0]
set -e
arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -mfloat-abi=soft ${2:--O2} -g -Wall -Wextra \
  -ffreestanding -ffunction-sections -fdata-sections -DSTM32F407xx -DLAB=$1 \
  -Icmsis-device-f4/Include -ICMSIS_6/CMSIS/Core/Include \
  -nostartfiles --specs=nano.specs --specs=nosys.specs -Wl,--gc-sections,--no-warn-rwx-segments \
  -Wno-unused-function -T link.ld board.c labs.c pwm.c light.c fan.c bridge.c sine.c gpio.c -lm -o lab.elf
```

```text title="run.resc"
include @Rm0090Tim.cs
mach create "f407"
machine LoadPlatformDescription @f407.repl
sysbus.usart2 CreateFileBackend $CWD/out.txt true
sysbus LoadELF @lab.elf
emulation RunFor "2"
quit
```

```text title="f407.repl"
nvic: IRQControllers.NVIC @ sysbus 0xE000E000
    priorityMask: 0xF0
    systickFrequency: 168000000
    IRQ -> cpu@0

cpu: CPU.CortexM @ sysbus
    cpuType: "cortex-m4"
    PerformanceInMips: 168
    nvic: nvic

flash: Memory.MappedMemory @ sysbus 0x08000000
    size: 0x100000

sram: Memory.MappedMemory @ sysbus 0x20000000
    size: 0x20000

ahb1: Memory.MappedMemory @ sysbus 0x40020000      // GPIO, RCC and DMA registers: storage only
    size: 0x8000

apb1: Memory.MappedMemory @ sysbus 0x40000800
    size: 0x800

usart2: UART.STM32_UART @ sysbus <0x40004400, +0x100>
    -> nvic@38

tim3: Timers.Rm0090Tim @ sysbus 0x40000400
    clockDivider: 2
    advanced: false

tim1: Timers.Rm0090Tim @ sysbus 0x40010000
    clockDivider: 1
    advanced: true
```

```text title="link.ld"
ENTRY(Reset_Handler)
MEMORY {
  FLASH (rx)  : ORIGIN = 0x08000000, LENGTH = 1M
  RAM   (rwx) : ORIGIN = 0x20000000, LENGTH = 112K
}
_estack = ORIGIN(RAM) + LENGTH(RAM);
SECTIONS {
  .text : { KEEP(*(.vectors)) *(.text* .rodata*) } > FLASH
  .ARM.exidx : { *(.ARM.exidx*) } > FLASH
  .data : { . = ALIGN(4); _sdata = .; *(.data*) . = ALIGN(4); _edata = .; } > RAM AT > FLASH
  _sidata = LOADADDR(.data);
  .bss (NOLOAD) : { . = ALIGN(4); _sbss = .; *(.bss* COMMON) . = ALIGN(8); _ebss = .; } > RAM
  end = .;
}
```

</details>

<details>
<summary>타이머 모델: Rm0090Tim.cs</summary>

```csharp title="Rm0090Tim.cs"
// STM32F405/407 timer outputs for Renode 1.17.1, written from RM0090 Rev 23 chapters 17 and 18.
// Covers: up and center-aligned counting, PSC/ARR/CCR preload, UDIS, UG, PWM mode 1,
// dead time, MOE, and DMA requests from CCx or update events (memory to CCR only).
// Time: one executed instruction counts as one 168 MHz core cycle.
using System;
using System.Collections.Generic;
using Antmicro.Renode.Core;
using Antmicro.Renode.Peripherals.Bus;
using Antmicro.Renode.Peripherals.CPU;

namespace Antmicro.Renode.Peripherals.Timers
{
    public class Rm0090Tim : IDoubleWordPeripheral, IKnownSize
    {
        // clockDivider: core cycles per timer clock. dmaDelay: timer clocks from request to write.
        public Rm0090Tim(IMachine machine, uint clockDivider, bool advanced, uint dmaDelay = 12)
        {
            bus = machine.GetSystemBus(this);
            this.clockDivider = clockDivider;
            this.advanced = advanced;
            this.dmaDelay = dmaDelay;
            Reset();
        }

        public long Size => 0x400;

        public void Reset()
        {
            Array.Clear(reg, 0, reg.Length);
            reg[Arr] = arr = 0xFFFF;
            psc = cnt = prescaled = 0;
            Array.Clear(ccr, 0, 4);
            down = false;
            dmaAt.Clear();
            edges.Clear();
        }

        public uint ReadDoubleWord(long offset)
        {
            Advance();
            if(offset == 0x24) return cnt;
            if(offset == 0x104) return edges.Count == 0 ? 0 : edges.Dequeue();
            if(offset == 0x108) return last ? 1u : 0;
            if(offset == 0x10C) return transfers;
            return offset < 0x50 ? reg[offset / 4] : 0;
        }

        public void WriteDoubleWord(long offset, uint value)
        {
            Advance();
            if(offset == 0x100)                         // probe: record edges of one pin
            {
                probe = value; edges.Clear(); last = Pin(probe); since = 0;
                return;
            }
            if(offset == 0x24) { cnt = value & 0xFFFF; return; }
            if(offset == 0x14) { if((value & 1) != 0) Generate(); return; }
            if(offset >= 0x50) return;
            reg[offset / 4] = value;
            if(!Bit(Cr1, 7)) arr = reg[Arr];            // ARPE = 0: not buffered
            for(var i = 0; i < 4; i++) if(!Preloaded(i)) ccr[i] = reg[Ccr1 + i];
        }

        private void Advance()                          // run the timer up to this instruction
        {
            if(inside || !bus.TryGetCurrentCPU(out var c)) return;
            var cpu = (TranslationCPU)c;
            cpu.SyncTime();
            var now = cpu.ExecutedInstructions / clockDivider;
            inside = true;
            for(; clock < now; clock++) Tick();
            inside = false;
        }

        private void Tick()
        {
            since++;
            if(dmaAt.Count > 0 && dmaAt.Peek() == clock) { dmaAt.Dequeue(); Transfer(); }
            if(Bit(Cr1, 0) && arr != 0 && ++prescaled > psc) { prescaled = 0; Count(); }
            for(var i = 0; i < 4; i++)                  // dead time counts timer clocks
            {
                high[i] = Reference(i) ? high[i] + 1 : 0;
                low[i] = Reference(i) ? 0 : low[i] + 1;
            }
            var level = Pin(probe);
            if(level == last) return;
            edges.Enqueue((last ? 1u << 31 : 0) | (uint)Math.Min(since, 0x7FFFFFFF));
            last = level; since = 0;
        }

        private void Count()
        {
            var overflow = false;
            if((reg[Cr1] & 0x60) == 0)                  // 17.3.2 upcounting: ARR, then 0
            {
                overflow = cnt == arr;
                cnt = overflow ? 0 : (cnt + 1) & 0xFFFF;
                if(overflow) Update();
            }
            else if(!down)                              // center-aligned: 0..ARR-1, then ARR..1
            {
                overflow = cnt == arr - 1;
                cnt = (cnt + 1) & 0xFFFF;
                if(overflow) { down = true; Update(); }
            }
            else
            {
                cnt--;
                if(cnt == 0) { down = false; Update(); }
            }
            for(var i = 0; i < 4; i++)                  // CCxIF, 17.4.5
                if((cnt == ccr[i] || (ccr[i] > arr && overflow)) && Bit(Dier, 9 + i)) Request();
        }

        private void Update()
        {
            if(Bit(Cr1, 1)) return;                     // UDIS
            Load();
            if(Bit(Dier, 8)) Request();                 // UDE
        }

        private void Generate()                         // EGR.UG
        {
            cnt = prescaled = 0; down = false;
            Update();
        }

        private void Load()
        {
            psc = reg[Psc]; arr = reg[Arr];
            for(var i = 0; i < 4; i++) ccr[i] = reg[Ccr1 + i];
        }

        private void Request() { dmaAt.Enqueue(clock + dmaDelay); }

        private void Transfer()                         // the DMA2 stream that serves CC3 or UP
        {
            foreach(var s in new[] { 6u, 5u })          // stream 6: TIM1_CH3, stream 5: TIM1_UP
            {
                var b = 0x40026410u + 0x18 * s;
                var cr = bus.ReadDoubleWord(b);
                if((cr & 1) == 0 || ((cr >> 25) & 7) != 6) continue;
                if(left == 0) left = length = bus.ReadDoubleWord(b + 4);
                var data = bus.ReadWord(bus.ReadDoubleWord(b + 12) + 2 * (length - left));
                bus.WriteDoubleWord(bus.ReadDoubleWord(b + 8), data);
                left--;                                 // circular: reloads when it reaches 0
                transfers++;
                return;
            }
        }

        private bool Reference(int i)                   // OCxREF, PWM mode 1 only
        {
            var mode = (reg[Ccmr1 + i / 2] >> (i % 2 * 8 + 4)) & 7;
            return mode == 6 && (down ? !(cnt > ccr[i]) : cnt < ccr[i]);
        }

        private bool Pin(uint p)                        // 0..3: CH1..CH4, 4..6: CH1N..CH3N
        {
            var i = (int)p % 4;
            if(advanced && !Bit(Bdtr, 15)) return false;                    // MOE
            var both = Bit(Ccer, i * 4) && Bit(Ccer, i * 4 + 2);
            var wait = both ? DeadTime() : 0;
            if(p < 4) return Bit(Ccer, i * 4) && high[i] > wait;
            return Bit(Ccer, i * 4 + 2) && low[i] > wait;
        }

        private uint DeadTime()                         // 17.4.18, CKD = 0
        {
            var d = reg[Bdtr] & 0xFF;
            return d < 128 ? d : d < 192 ? (64 + (d & 63)) * 2 : (32 + (d & 31)) * (d < 224 ? 8u : 16u);
        }

        private bool Preloaded(int i) => ((reg[Ccmr1 + i / 2] >> (i % 2 * 8 + 3)) & 1) != 0;
        private bool Bit(int r, int n) => ((reg[r] >> n) & 1) != 0;

        private const int Cr1 = 0, Dier = 3, Ccmr1 = 6, Ccer = 8, Psc = 10, Arr = 11, Ccr1 = 13, Bdtr = 17;
        private readonly IBusController bus;
        private readonly uint clockDivider, dmaDelay;
        private readonly bool advanced;
        private readonly uint[] reg = new uint[20], ccr = new uint[4], high = new uint[4], low = new uint[4];
        private readonly Queue<uint> edges = new Queue<uint>();
        private readonly Queue<ulong> dmaAt = new Queue<ulong>();
        private uint psc, arr, cnt, prescaled, probe, left, length, transfers;
        private ulong clock, since;
        private bool down, inside, last;
    }
}
```

</details>

<details>
<summary>실험: labs.c, board.h, board.c</summary>

```c title="labs.c"
/* labs.c: one experiment per build, chosen with -DLAB=lab_... */
#include "board.h"
#include "pwm.h"

void bridge_init(void), bridge_write(uint32_t), bridge_on(void), bridge_off(void);
void sine_init(void), fan_set(uint32_t), fan_tick_1ms(void);

#define MS 168000u                       /* core cycles */

static void train(TIM_TypeDef *t, uint32_t max) {   /* print recorded pulse widths */
    for (uint32_t e; max-- && (e = EDGE(t)) != 0; )
        pr(" %c%lu", e >> 31 ? 'H' : 'L', (unsigned long)(e & 0x7FFFFFFF));
    pr("\n");
}

static void one_period(TIM_TypeDef *t, uint32_t pin, uint32_t cycles, const char *name) {
    PROBE(t) = pin;
    spin(4 * cycles);
    (void)EDGE(t);                       /* the first one started before the probe */
    const uint32_t a = EDGE(t) & 0x7FFFFFFF, b = EDGE(t);
    if (!b) { pr("%s constant %lu\n", name, (unsigned long)LEVEL(t)); return; }
    const uint32_t w = b & 0x7FFFFFFF, hi = b >> 31 ? w : a;
    pr("%s high %lu of %lu ticks\n", name, (unsigned long)hi, (unsigned long)(a + w));
}

/* 1. the driver at the ends and in the middle */
static void __attribute__((unused)) lab_duty(void) {
    static const uint32_t duty[] = {0, 1, 1050, 2100, 4199, 4200, 9999};
    pwm_init(20000);
    for (uint32_t i = 0; i < 7; i++) {
        char name[24];
        pwm_write(1, duty[i]);
        spin(3 * 8400);
        name[0] = 0;
        pr("write %4lu:", (unsigned long)duty[i]);
        one_period(TIM3, 0, 8400, name);
    }
}

/* 2. eight-bit duty on a 256-tick and on a 255-tick period */
static void __attribute__((unused)) lab_byte(void) {
    static const uint32_t hz[] = {328125, 329411};
    for (uint32_t i = 0; i < 2; i++) {
        pwm_init(hz[i]);
        pwm_write(1, 255);
        spin(5000);
        pr("period %lu, duty 255:", (unsigned long)pwm_period());
        one_period(TIM3, 0, 512, "");
    }
}

/* Wait for a given CNT in a fresh period. */
static void __attribute__((unused)) at(uint32_t cnt) {
    while (TIM3->CNT < 4100) {}
    while (TIM3->CNT > 4000) {}
    while (TIM3->CNT < cnt) {}
}

/* 3. change CCR1 at 41 places of the period, with and without preload */
static uint32_t odd_pulses(uint32_t from, uint32_t to) {   /* pulses of neither width */
    uint32_t n = 0;
    for (uint32_t e; (e = EDGE(TIM3)) != 0; )
        if (e >> 31) { const uint32_t w = e & 0x7FFFFFFF; n += w != from && w != to; }
    return n;
}
static void sweep(uint32_t from, uint32_t to) {
    uint32_t bad = 0;
    for (uint32_t cnt = 0; cnt < 4100; cnt += 100) {
        pwm_write(1, from);
        spin(3 * 8400);
        at(0);
        spin(2 * 4150);
        PROBE(TIM3) = 0;
        at(cnt);
        pwm_write(1, to);
        spin(3 * 8400);
        bad += odd_pulses(from, to) != 0;
    }
    pr("%lu -> %lu: %lu of 41 places give a wrong pulse\n",
       (unsigned long)from, (unsigned long)to, (unsigned long)bad);
}
static void sample(uint32_t from, uint32_t to) {
    pwm_write(1, from);
    spin(3 * 8400);
    at(from + 200);                      /* start inside the low part */
    PROBE(TIM3) = 0;
    at(2000);
    pwm_write(1, to);
    spin(3 * 8400);
    pr("%lu -> %lu at CNT 2000:", (unsigned long)from, (unsigned long)to);
    train(TIM3, 7);
}
static void __attribute__((unused)) lab_ccr(void) {
    pwm_init(20000);
    for (int preload = 0; preload < 2; preload++) {
        if (!preload) TIM3->CCMR1 &= ~TIM_CCMR1_OC1PE;
        else          TIM3->CCMR1 |= TIM_CCMR1_OC1PE;
        pr("OC1PE = %d\n", preload);
        sample(3000, 1000);
        sample(1000, 3000);
        sweep(3000, 1000);
        sweep(1000, 3000);
    }
}

/* 4. go from 20 kHz to 40 kHz at 50 % duty */
static void __attribute__((unused)) lab_arr(void) {
    pwm_init(20000);
    for (int arpe = 0; arpe < 2; arpe++) {
        if (!arpe) TIM3->CR1 &= ~TIM_CR1_ARPE;
        else       TIM3->CR1 |= TIM_CR1_ARPE;
        TIM3->ARR = 4199;
        pwm_write(1, 2100);
        TIM3->EGR = TIM_EGR_UG;
        spin(3 * 8400);
        at(2500);
        PROBE(TIM3) = 0;
        at(3000);
        TIM3->ARR = 2099;
        TIM3->CCR1 = 1050;
        spin(20 * 8400);
        pr("ARPE = %d:", arpe);
        train(TIM3, 6);
    }
}

/* 5. the same change started at 840 places; an interrupt may split the two writes */
static void plain_40k(void)  { TIM3->ARR = 2099; TIM3->CCR1 = 1050; }
static void split_40k(void)  { TIM3->ARR = 2099; spin(840); TIM3->CCR1 = 1050; }
static void held_40k(void)   { pwm_hold(); split_40k(); pwm_release(); }
static void driver_40k(void) { pwm_set_hz(40000); }

static void pair(const char *name, void (*change)(void)) {
    uint32_t bad = 0;
    for (uint32_t cnt = 0; cnt < 4200; cnt += 5) {
        pwm_set_hz(20000);
        pwm_write(1, 2100);
        spin(4 * 8400);
        at(2500);
        PROBE(TIM3) = 0;
        if (cnt < 2600) while (TIM3->CNT > 2400) {}
        while (TIM3->CNT < cnt && TIM3->CNT >= (cnt < 2600 ? 0 : 2500)) {}
        change();
        spin(3 * 8400);

        uint32_t e[6], n = 0, odd = 0;
        while (n < 6 && (e[n] = EDGE(TIM3)) != 0) n++;
        for (uint32_t i = 1; i < n; i++) {           /* e[0] began before the probe */
            const uint32_t w = e[i] & 0x7FFFFFFF;
            odd |= e[i] >> 31 && w != 2100 && w != 1050;
        }
        if (odd && !bad) {
            pr("  CNT %lu:", (unsigned long)cnt);
            for (uint32_t i = 1; i < n; i++)
                pr(" %c%lu", e[i] >> 31 ? 'H' : 'L', (unsigned long)(e[i] & 0x7FFFFFFF));
            pr("\n");
        }
        bad += odd;
    }
    pr("%s: %lu of 840 starts give a wrong pulse\n", name, (unsigned long)bad);
}
static void __attribute__((unused)) lab_pair(void) {
    pwm_init(20000);
    pair("two writes", plain_40k);
    pair("two writes, 5 us apart", split_40k);
    pair("same, inside pwm_hold", held_40k);
    pair("pwm_set_hz", driver_40k);
}

/* 6. half bridge */
static void __attribute__((unused)) lab_bridge(void) {
    static const uint32_t duty[] = {0, 21, 2100, 4200};
    bridge_init();
    one_period(TIM1, 0, 8400, "MOE = 0: high side");
    bridge_on();
    for (uint32_t i = 0; i < 4; i++) {
        bridge_write(duty[i]);
        spin(3 * 8400);
        pr("CCR1 = %lu\n", (unsigned long)duty[i]);
        one_period(TIM1, 0, 8400, "  high side");
        one_period(TIM1, 4, 8400, "  low side ");
    }
    bridge_off();
    one_period(TIM1, 4, 8400, "MOE = 0: low side ");
}

/* 7. DMA table, with the preload bit and without it */
static void __attribute__((unused)) lab_sine(void) {
    for (int preload = 1; preload >= 0; preload--) {
        TIM1->CR1 = 0; TIM1->DIER = 0;
        sine_init();
        if (!preload) TIM1->CCMR2 &= ~TIM_CCMR2_OC3PE;
        const uint32_t t0 = TRANSFERS(TIM1);
        PROBE(TIM1) = 2;
        spin(256 * 8400);
        uint32_t pulses = 0;
        const uint32_t n = TRANSFERS(TIM1) - t0;
        uint32_t first[8], k = 0;
        for (uint32_t e; (e = EDGE(TIM1)) != 0; ) {
            pulses += e >> 31;
            if (k < 8) first[k++] = e;
        }
        pr("OC3PE = %d: 256 periods, %lu pulses, %lu table entries used\n ", preload,
           (unsigned long)pulses, (unsigned long)n);
        for (uint32_t i = 0; i < k; i++)
            pr(" %c%lu", first[i] >> 31 ? 'H' : 'L', (unsigned long)(first[i] & 0x7FFFFFFF));
        pr("\n");
    }
}

/* 8. motor ramp */
static void __attribute__((unused)) lab_fan(void) {
    pwm_init(20000);
    fan_set(1000);
    for (uint32_t ms = 1; ms <= 500; ms++) {
        fan_tick_1ms();
        if (ms == 1 || ms == 100 || ms == 250 || ms == 500) {
            spin(2 * 8400);
            pr("%3lu ms:", (unsigned long)ms);
            one_period(TIM3, 3, 8400, "");
        } else spin(MS / 20);
    }
    fan_set(0);
    fan_tick_1ms();
    spin(2 * 8400);
    one_period(TIM3, 3, 8400, "stop:");
}

int main(void) { LAB(); return 0; }
```

```c title="board.h"
/* board.h: report channel and the probe of the timer model */
#ifndef BOARD_H
#define BOARD_H
#include <stdint.h>
#include "stm32f4xx.h"

/* Extra words after the real registers of the model: a one-pin logic analyser. */
#define PROBE(tim)     (*(volatile uint32_t *)((uintptr_t)(tim) + 0x100))
#define EDGE(tim)      (*(volatile uint32_t *)((uintptr_t)(tim) + 0x104))
#define LEVEL(tim)     (*(volatile uint32_t *)((uintptr_t)(tim) + 0x108))
#define TRANSFERS(tim) (*(volatile uint32_t *)((uintptr_t)(tim) + 0x10C))

void pr(const char *fmt, ...);
void spin(uint32_t cycles);
#endif
```

```c title="board.c"
/* board.c: startup and helpers for the Renode machine */
#include <stdarg.h>
#include <stdio.h>
#include "board.h"

extern uint32_t _sdata, _edata, _sidata, _sbss, _ebss, _estack;
int main(void);
static void fault(void) { for (;;) {} }

void Reset_Handler(void) {
    uint32_t *src = &_sidata;
    for (uint32_t *p = &_sdata; p < &_edata; p++) *p = *src++;
    for (uint32_t *p = &_sbss; p < &_ebss; p++) *p = 0;
    main();
    pr("done\n");
    for (;;) __WFI();
}
__attribute__((section(".vectors"), used))
const void *const vectors[7] = {&_estack, Reset_Handler, fault, fault, fault, fault, fault};

void pr(const char *fmt, ...) {
    char line[160];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(line, sizeof line, fmt, ap);
    va_end(ap);
    USART2->CR1 = USART_CR1_UE | USART_CR1_TE;
    for (const char *p = line; *p; p++) {
        while (!(USART2->SR & USART_SR_TXE)) {}
        USART2->DR = (uint8_t)*p;
    }
}

void spin(uint32_t cycles) {             /* two instructions per turn */
    cycles /= 2;
    __asm volatile("1: subs %0, #1\n bne 1b" : "+r"(cycles) : : "cc");
}
```

```c title="light_table.c"
/* light_table.c: print the level-to-tick table on a PC */
#include <stdio.h>
#include "pwm.h"

uint32_t light_ticks(uint32_t level, uint32_t period);

/* light.c also holds rgb_set(); these stand in for the timer on a PC. */
uint32_t pwm_period(void) { return 4200; }
void pwm_write(uint32_t ch, uint32_t ticks) { (void)ch; (void)ticks; }
void pwm_hold(void) {}
void pwm_release(void) {}

int main(void) {
    static const uint32_t period[] = {255, 1000, 4200};
    for (int p = 0; p < 3; p++) {
        uint32_t distinct = 1, dark = 0;
        for (uint32_t level = 1; level < 256; level++) {
            const uint32_t t = light_ticks(level, period[p]);
            distinct += t != light_ticks(level - 1, period[p]);
            dark += t == 0;
        }
        printf("%4u ticks: %u distinct, %u dark, levels 1 2 3 10 = %u %u %u %u\n",
               (unsigned)period[p], (unsigned)distinct, (unsigned)dark,
               (unsigned)light_ticks(1, period[p]), (unsigned)light_ticks(2, period[p]),
               (unsigned)light_ticks(3, period[p]), (unsigned)light_ticks(10, period[p]));
    }
    return 0;
}
```

</details>

## 근거 자료

- ST, [RM0090 Rev 23](https://www.st.com/resource/en/reference_manual/rm0090-stm32f405415-stm32f407417-stm32f427437-and-stm32f429439-advanced-armbased-32bit-mcus-stmicroelectronics.pdf) (2026-11): 8.3.1절 리셋 뒤의 핀, Table 44 DMA2 요청, 17.3.1·17.3.2·17.3.10~17.3.12절과 17.4절 TIM1, 18장 TIM3, 38.16절 디버그
- ST, DS8626 Rev 12: STM32F407의 핀별 AF 번호
- ST, [cmsis-device-f4 v2.6.10](https://github.com/STMicroelectronics/cmsis-device-f4/tree/v2.6.10)의 `stm32f407xx.h`: 레지스터와 비트 이름
- TI, [SLUA887A](https://www.ti.com/lit/pdf/slua887): half bridge의 bootstrap 커패시터가 충전되는 경로
- Linux v6.12, [`pwm_bl.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/video/backlight/pwm_bl.c#L141-L151): CIE 1931 밝기 공식
- Sunil Kedia(Portescap), [Controlling Brushed DC Motors Using PWM](https://www.machinedesign.com/materials/article/21125511/controlling-brushed-dc-motors-using-pwm), Machine Design, 2020-03-06

## 관련 항목

- [1-09: PWM 신호 생성](/blog/embedded/modern-recipes/part1-09-pwm-signal) — 이 글에 넣은 `ARR`과 `DTG`를 정하는 계산
- [5-02: DC 모터 제어](/blog/embedded/modern-recipes/part5-02-dc-motor) — H-bridge와 encoder로 속도를 지키기
- [5-04: 서보 모터](/blog/embedded/modern-recipes/part5-04-servo-motor) — 같은 TIM3에서 펄스 폭으로 각도를 보내기
- [ESP32-C3 LEDC PWM](/blog/embedded/riscv/esp32-c3-mastering/chapter04-gpio-ledc-pwm) — 다른 칩에서 주파수와 해상도를 맞바꾸는 방법
