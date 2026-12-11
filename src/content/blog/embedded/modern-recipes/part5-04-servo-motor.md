---
title: "서보 모터 제어 — 50 Hz PWM·다채널·Calibration·천천히 움직이기"
slug: "embedded/modern-recipes/part5-04-servo-motor"
date: 2026-04-14T09:52:00
description: "STM32F407 TIM3 네 채널로 hobby servo 네 개에 50 Hz pulse를 내고, 각도→pulse 변환을 register와 분리해 host에서 검사하며, servo마다 다른 끝점을 calibration 표로 맞추고 dead band보다 큰 step으로 천천히 움직이는 방법을 정리합니다."
series: "Modern Embedded Recipes"
seriesOrder: 52
tags: [recipes, peripheral, servo]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **"hobby servo는 20 ms마다 오는 pulse의 폭으로 목표 각도를 받습니다."** 펌웨어는 각도를 pulse 폭으로 바꾸는 부분과 timer register에 쓰는 부분을 나누고, servo마다 다른 끝점은 calibration 표로 맞춥니다.

## 어떤 상황에서 쓰나

RC car 조향, 로봇 관절, 카메라 pan/tilt처럼 정해진 각도로 움직여야 하는 곳에 hobby servo를 씁니다. [5-02 DC 모터](/blog/embedded/modern-recipes/part5-02-dc-motor)는 H-bridge driver와 PWM duty로 회전 방향과 속도를 정했지만, servo는 위치 제어를 servo 안에서 하므로 MCU는 목표 각도에 해당하는 pulse만 보냅니다.

이 글은 STM32F407 TIM3의 PWM 채널 네 개로 servo 네 개를 움직이는 코드를 작성합니다. timer의 PSC·ARR·CCR이 무엇인지와 PWM mode 1은 [5-01 PWM 출력](/blog/embedded/modern-recipes/part5-01-pwm-output)에서 다뤘으므로, 여기서는 servo에 맞는 값을 고르는 데 집중합니다.

코드는 arm-none-eabi-gcc 16.2.0과 `stm32f407xx.h`로 `-Wall -Wextra` 경고 없이 빌드되는 것을 확인했고, 각도→pulse 변환은 host(Apple clang 21)에서 실행해 값을 확인했습니다. servo를 연결해 재지는 않았습니다.

## 핵심 개념

### pulse 폭과 각도

servo 제어 신호는 일정한 주기로 반복되는 pulse이고, high 구간의 길이가 목표 각도를 뜻합니다. 이 글의 코드는 주기 20 ms(50 Hz), 중앙 1500 µs, 90°당 1000 µs를 기본값으로 둡니다.

| pulse 폭 | 20 ms 중 비율 | 기본 표의 각도 |
| --- | --- | --- |
| 500 µs | 2.5 % | −90° |
| 1000 µs | 5 % | −45° |
| 1500 µs | 7.5 % | 0° (중앙) |
| 2000 µs | 10 % | +45° |
| 2500 µs | 12.5 % | +90° |

이 숫자는 servo 규격이 아니라 출발점입니다. 허용 pulse 범위와 회전 범위는 제조사와 모델마다 다르고, 제품 페이지에 적혀 있지 않은 경우도 있습니다. 예를 들어 Hitec HS-422 제품 페이지는 전원 전압과 전류, dead band(servo가 반응하는 데 필요한 최소 pulse 변화 폭)는 적지만 pulse 폭 범위와 회전 각도는 적지 않습니다. 그래서 실제 끝점은 servo를 움직여 보며 잰 calibration 표로 맞춥니다.

### timer 값 고르기

[4-04](/blog/embedded/modern-recipes/part4-04-clock-setup)의 clock 설정(SYSCLK 168 MHz, APB1 /4 = 42 MHz)에서 TIM3에 들어가는 clock은 APB1 clock(PCLK1)의 2배인 84 MHz입니다. RM0090 7.2절은 APB prescaler가 1이 아니면 timer clock을 "twice (×2) the frequency of the APB domain"으로 둔다고 적습니다. 여기서 PSC = 84 − 1로 나누면 counter가 1 µs마다 하나씩 올라가고, ARR = 20000 − 1이면 20000 µs = 20 ms마다 한 주기가 됩니다. 이렇게 두면 `CCR`에 쓰는 값이 곧 pulse 폭(µs)이라, 변환 없이 각도 표의 숫자를 그대로 쓸 수 있습니다.

### 채널 수

`stm32f407xx.h`의 `IS_TIM_CC4_INSTANCE`는 TIM1·TIM2·TIM3·TIM4·TIM5·TIM8을 받으므로, 이 여섯 timer가 CH1~CH4 네 채널을 갖습니다. 아래 표처럼 general purpose timer TIM2~TIM4 세 개에 같은 50 Hz 설정을 하면 servo 12개를 MCU 핀으로 직접 다룹니다. 남은 timer도 같은 방법으로 쓸 수 있지만, 다른 기능이 이미 쓰는 핀·timer와 겹치지 않는지 먼저 봅니다.

| Timer | servo |
| --- | --- |
| TIM3 CH1-4 | 0-3 |
| TIM4 CH1-4 | 4-7 |
| TIM2 CH1-4 | 8-11 |

핀이나 timer가 모자라면 I2C PWM controller를 씁니다. NXP PCA9685(datasheet Rev. 4)는 "16-channel, 12-bit PWM Fm+ I2C-bus LED controller"이고, 출력 주파수를 "a typical of 24 Hz to 1526 Hz"에서 고를 수 있어 50 Hz도 들어갑니다.

## 코드 예제

### 1. 각도 → pulse 변환 (register와 분리)

변환 코드를 timer register와 섞으면 보드 없이는 검사할 수 없습니다. 그래서 각도를 pulse 폭으로 바꾸는 부분을 register를 모르는 header로 분리합니다. calibration 표는 servo마다 −90°·0°·+90°에서 잰 pulse 폭 세 개이고, 중앙 양쪽을 따로 직선으로 잇습니다. 중앙이 한쪽으로 치우친 servo도 0°에서 정확히 중앙 값이 나오게 하기 위해서입니다.

```c title="servo_map.h"
/* Pure angle -> pulse mapping: no registers, so it runs on the host too. */
#include <stdint.h>

typedef struct {
    uint16_t min_us;     /* pulse measured at -90 deg */
    uint16_t center_us;  /* pulse measured at 0 deg */
    uint16_t max_us;     /* pulse measured at +90 deg */
} servo_cal_t;

static inline int16_t clamp_deg(int16_t deg) {
    if (deg < -90) return -90;
    if (deg > 90) return 90;
    return deg;
}

/* Linear on each side of center, so a lopsided servo still hits 0 deg. */
static inline uint16_t servo_pulse_us(const servo_cal_t *cal, int16_t deg) {
    int32_t d = clamp_deg(deg);
    int32_t span = d < 0 ? (int32_t)cal->center_us - cal->min_us
                         : (int32_t)cal->max_us - cal->center_us;
    return (uint16_t)(cal->center_us + d * span / 90);
}

/* One smoothing step: move current toward target by at most step_us. */
static inline uint16_t servo_step_toward(uint16_t current, uint16_t target,
                                         uint16_t step_us) {
    if (current + step_us < target) return current + step_us;
    if (current > target + step_us) return current - step_us;
    return target;
}
```

`servo_pulse_us()`는 각도를 −90~+90°로 자르므로, calibration 표가 `min_us` ≤ `center_us` ≤ `max_us`를 지키면 결과는 항상 그 servo의 `min_us`~`max_us` 안에 있습니다. 이 순서가 뒤집힌 표를 넣으면 그쪽 각도에서 pulse가 반대 방향으로 움직이므로, 표를 저장할 때 순서를 확인합니다.

### 2. TIM3 네 채널로 servo 네 개

이제 register 쪽입니다. 네 채널의 `CCR` 주소를 배열로 두면 servo 번호로 바로 고를 수 있고, 채널마다 `switch`를 쓸 필요가 없습니다. PA6·PA7·PB0·PB1이 TIM3 CH1~CH4이고 alternate function 번호는 AF2입니다.

```c title="servo.c"
/* Four servos on TIM3 CH1..CH4 (PA6, PA7, PB0, PB1, AF2), 50 Hz, 1 us per tick. */
#include "stm32f407xx.h"
#include "servo_map.h"

#define SERVO_COUNT 4

static volatile uint32_t *const ccr[SERVO_COUNT] = {
    &TIM3->CCR1, &TIM3->CCR2, &TIM3->CCR3, &TIM3->CCR4,
};

static servo_cal_t cal[SERVO_COUNT] = {
    {500, 1500, 2500}, {500, 1500, 2500}, {500, 1500, 2500}, {500, 1500, 2500},
};

static void pin_af2(GPIO_TypeDef *port, unsigned pin) {
    port->MODER = (port->MODER & ~(3u << (pin * 2))) | (2u << (pin * 2));
    volatile uint32_t *afr = &port->AFR[pin / 8];
    *afr = (*afr & ~(0xFu << ((pin % 8) * 4))) | (2u << ((pin % 8) * 4));
}

void servo_init(void) {
    RCC->APB1ENR |= RCC_APB1ENR_TIM3EN;
    RCC->AHB1ENR |= RCC_AHB1ENR_GPIOAEN | RCC_AHB1ENR_GPIOBEN;
    pin_af2(GPIOA, 6);
    pin_af2(GPIOA, 7);
    pin_af2(GPIOB, 0);
    pin_af2(GPIOB, 1);

    TIM3->PSC = 84 - 1;                 /* 84 MHz timer clock -> 1 MHz tick */
    TIM3->ARR = 20000 - 1;              /* 20000 ticks = 20 ms = 50 Hz */
    TIM3->CCMR1 = (6u << TIM_CCMR1_OC1M_Pos) | TIM_CCMR1_OC1PE
                | (6u << TIM_CCMR1_OC2M_Pos) | TIM_CCMR1_OC2PE;   /* PWM mode 1 */
    TIM3->CCMR2 = (6u << TIM_CCMR2_OC3M_Pos) | TIM_CCMR2_OC3PE
                | (6u << TIM_CCMR2_OC4M_Pos) | TIM_CCMR2_OC4PE;
    for (unsigned i = 0; i < SERVO_COUNT; ++i) *ccr[i] = cal[i].center_us;
    TIM3->CCER = TIM_CCER_CC1E | TIM_CCER_CC2E | TIM_CCER_CC3E | TIM_CCER_CC4E;
    TIM3->EGR = TIM_EGR_UG;             /* load PSC/ARR/CCR before the first period */
    TIM3->CR1 = TIM_CR1_ARPE | TIM_CR1_CEN;
}

void servo_set_angle(unsigned id, int16_t deg) {
    if (id < SERVO_COUNT) *ccr[id] = servo_pulse_us(&cal[id], deg);
}

/* Raw pulse for calibration: write a width directly, clamped to 500..2500 us. */
void servo_set_us(unsigned id, uint16_t pulse_us) {
    if (id >= SERVO_COUNT) return;
    if (pulse_us < 500) pulse_us = 500;
    if (pulse_us > 2500) pulse_us = 2500;
    *ccr[id] = pulse_us;
}

/* Store the measured table; keep min <= center <= max or the mapping flips. */
void servo_set_cal(unsigned id, servo_cal_t measured) {
    if (id < SERVO_COUNT) cal[id] = measured;
}
```

`CCMR1`·`CCMR2`의 `OCxM = 6`이 PWM mode 1이고, `OCxPE`와 `ARPE`는 새 `CCR`·`ARR` 값을 다음 주기 시작에 반영하게 합니다. 그래서 `servo_set_angle()`이 주기 중간에 불려도 pulse 하나가 잘리지 않습니다. `EGR = UG`는 첫 주기 전에 이 값들을 한 번 적재합니다. 아래의 `servo_set_us()`는 각도를 거치지 않고 pulse 폭을 직접 쓰는 함수로, 5번의 calibration에서 쓰고, `servo_set_cal()`은 잰 표를 저장합니다.

### 3. host에서 변환 확인

`servo_map.h`는 register를 쓰지 않으므로 host에서 그대로 컴파일됩니다. 기본 표와 calibration 예시 값(`550, 1480, 2400`)을 넣어 보았습니다.

```c title="host_test.c"
/* Host check of servo_map.h: nominal and calibrated tables, and a smooth move. */
#include <stdio.h>
#include "servo_map.h"

int main(void) {
    const servo_cal_t nominal = {500, 1500, 2500};
    const servo_cal_t measured = {550, 1480, 2400};    /* example values */
    const int16_t degs[] = {-150, -90, -45, 0, 45, 90, 150};
    for (unsigned i = 0; i < sizeof degs / sizeof degs[0]; ++i) {
        printf("%5d deg -> nominal %4u us, calibrated %4u us\n", degs[i],
               servo_pulse_us(&nominal, degs[i]), servo_pulse_us(&measured, degs[i]));
    }
    uint16_t us = 1500;
    unsigned ticks = 0;
    while (us != 2500) { us = servo_step_toward(us, 2500, 10); ++ticks; }
    printf("1500 -> 2500 us at 10 us/tick: %u ticks\n", ticks);
    return 0;
}
```

```bash
clang -std=c11 -Wall -Wextra -O2 host_test.c -o host_test && ./host_test
```

```text
 -150 deg -> nominal  500 us, calibrated  550 us
  -90 deg -> nominal  500 us, calibrated  550 us
  -45 deg -> nominal 1000 us, calibrated 1015 us
    0 deg -> nominal 1500 us, calibrated 1480 us
   45 deg -> nominal 2000 us, calibrated 1940 us
   90 deg -> nominal 2500 us, calibrated 2400 us
  150 deg -> nominal 2500 us, calibrated 2400 us
1500 -> 2500 us at 10 us/tick: 100 ticks
```

±150°는 양쪽 다 끝점으로 잘렸고, calibration 표에서 −45°는 1480 − 465 = 1015 µs, +45°는 1480 + 460 = 1940 µs로 중앙 양쪽의 기울기가 다르게 나옵니다. ARM 쪽 빌드 명령은 아래와 같습니다.

```bash
arm-none-eabi-gcc -std=c11 -ffreestanding -mcpu=cortex-m4 -mthumb -mfloat-abi=hard -mfpu=fpv4-sp-d16 \
    -Wall -Wextra -O2 -DSTM32F407xx -I. -c servo.c
```

### 4. 천천히 움직이기

목표 pulse를 한 번에 바꾸면 servo는 낼 수 있는 가장 빠른 속도로 움직입니다. 로봇 팔처럼 속도를 펌웨어가 정해야 하면, 일정한 주기마다 목표 쪽으로 조금씩 다가가는 값을 씁니다. 위 `servo_step_toward()`를 10 ms 주기 timer interrupt(예: [4-06 SysTick](/blog/embedded/modern-recipes/part4-06-systick-timer)의 tick을 10번 센 곳)에서 부르고, servo마다 지금 pulse 값을 변수에 두고 그 결과를 `servo_set_us()`로 씁니다. host 출력의 마지막 줄처럼 10 µs씩 움직이면 1500 µs에서 2500 µs(90°)까지 100 tick, 곧 1 s가 걸립니다.

step은 servo가 알아챌 수 있을 만큼 커야 합니다. HS-422 제품 페이지는 dead band를 8 µs로 적습니다. 위 예시는 step을 이보다 큰 10 µs로 두어, 한 번의 변화가 이 폭 안에 머물지 않게 했습니다.

### 5. calibration 표 만들기

servo마다 `servo_cal_t` 세 값을 잽니다.

1. 기본 표(500·1500·2500 µs)로 시작합니다.
2. `servo_set_us()`로 1500 µs를 보내고, 혼(horn)이 기구의 중앙을 가리킬 때까지 `center_us`를 조금씩 바꿉니다.
3. 같은 방법으로 pulse를 줄이고 늘리며, 각도기로 −90°·+90°가 되는 값을 찾아 `min_us`·`max_us`로 삼습니다. servo가 기계적 끝에 닿아 소리를 내면 그 값은 너무 넓은 것이므로 줄입니다.
4. 세 값을 `servo_set_cal()`로 servo 번호별로 저장합니다.

## 측정 / 동작 확인

오실로스코프로 signal 핀을 보면 아래 그림 같은 파형이 나와야 합니다.

![Servo PWM — 50 Hz period, 1.5 ms center pulse](/images/blog/modern-recipes/diagrams/part5-04-servo-pulse.svg)

주기가 20 ms(50 Hz)인지, high 폭이 그 채널의 `CCR` 값(µs)과 같은지 봅니다. 주기가 다르면 timer clock(84 MHz 가정)이나 PSC가 틀린 것이고, 폭이 다르면 각도→pulse 변환을 확인합니다. 이 글은 보드에서 파형을 재지 않았습니다.

## 자주 보는 함정

> ⚠️ MCU 보드의 전원에서 servo 전원을 끌어 씀

servo는 MCU와 전원 조건이 다릅니다. HS-422 제품 페이지는 동작 전압을 "4.8V ~ 6.0V", 멈춘 채 힘을 낼 때(stall) 전류를 800 mA로 적습니다. 3.3 V로 동작하는 MCU 쪽 regulator와 전압부터 다르고, servo 네 개가 동시에 stall하면 3.2 A까지 흐를 수 있습니다. servo 전원은 따로 두고, 신호의 기준이 맞도록 GND만 MCU와 공통으로 묶습니다.

> ⚠️ 신호 레벨을 확인하지 않음

STM32 GPIO push-pull 출력의 high는 MCU의 VDD 근처입니다(이 글은 VDD = 3.3 V 가정). servo 입력이 3.3 V를 high로 받는지는 쓰는 servo의 사양으로 확인하고, 아니면 level shifter를 둡니다.

> ⚠️ calibration 없이 기본 표의 끝점을 보냄

기본 표의 500·2500 µs가 그 servo의 허용 범위보다 넓으면, servo가 기계적 끝에 계속 밀어붙여 stall 전류가 흐릅니다. 끝점은 위 5번 절차로 잰 값을 씁니다.

## 정리

- servo는 20 ms마다 오는 pulse의 폭으로 목표 각도를 받고, 이 글은 1500 µs 중앙·90°당 1000 µs를 기본값으로 둡니다.
- 84 MHz timer clock에서 PSC = 83, ARR = 19999로 두면 `CCR` 값이 곧 pulse 폭(µs)이 됩니다.
- 각도→pulse 변환을 register와 분리하면 host에서 검사할 수 있습니다.
- calibration은 servo마다 다른 끝점과 중앙을 맞추는 일이고, 천천히 움직이기는 dead band보다 큰 step으로 목표에 다가가는 일입니다.
- servo 전원은 MCU와 분리하고 GND만 공통으로 묶습니다.

다음 편 [5-05: Character LCD](/blog/embedded/modern-recipes/part5-05-character-lcd)는 PWM을 떠나 GPIO로 HD44780 LCD에 command와 문자를 보내는 방법을 다룹니다.

## 관련 항목

- [5-01: PWM 출력](/blog/embedded/modern-recipes/part5-01-pwm-output) — PSC·ARR·CCR과 PWM mode 1, TIM3 다중 채널의 기초
- [5-02: DC 모터 제어](/blog/embedded/modern-recipes/part5-02-dc-motor) — H-bridge driver와 PWM duty로 방향과 속도를 정하는 경우
- [5-03: 스테퍼 모터](/blog/embedded/modern-recipes/part5-03-stepper-motor) — 피드백 없이 step 수로 위치를 정하는 다른 방법
