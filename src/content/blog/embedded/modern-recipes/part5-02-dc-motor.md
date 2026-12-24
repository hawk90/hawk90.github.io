---
title: "DC 모터 제어 — H-Bridge·PWM Duty·Encoder Feedback"
slug: "embedded/modern-recipes/part5-02-dc-motor"
date: 2026-04-14T09:50:00
description: "STM32F407과 DRV8833으로 DC 모터를 양방향 구동하고, timer의 encoder mode로 속도를 재서 PI 제어로 목표 RPM을 유지하며, 배선이 뒤바뀌거나 축이 막힌 경우를 걸러 내는 방법을 정리합니다."
series: "Modern Embedded Recipes"
seriesOrder: 50
tags: [recipes, peripheral, motor]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **"PWM duty는 모터에 거는 전압을 정할 뿐, 속도를 정하지 않습니다."** 부하가 바뀌어도 같은 속도로 돌리려면 encoder로 속도를 재서 duty를 계속 고쳐야 합니다.

## 어떤 상황에서 쓰나

작은 로봇의 바퀴를 생각해 봅니다. 평지에서 duty 50 %로 맞춰 둔 바퀴는 오르막에서 느려지고, 좌우 모터의 특성이 조금만 달라도 로봇은 한쪽으로 휩니다. 팬처럼 속도가 대충 맞으면 되는 곳은 duty만으로 충분하지만, 바퀴처럼 정한 속도를 지켜야 하는 곳은 실제 속도를 재야 합니다.

이 글은 세 단계로 나아갑니다. H-bridge driver인 DRV8833을 PWM으로 양방향 구동하고, STM32F407의 timer로 encoder를 읽고, 둘을 PI(Proportional-Integral) 제어로 잇습니다. 전류를 재는 방법은 마지막에 선택 사항으로 덧붙입니다. PWM의 PSC·ARR·CCR은 [5-01 PWM 출력](/blog/embedded/modern-recipes/part5-01-pwm-output)에서 다룬 내용을 그대로 씁니다.

예로 드는 모터는 [Pololu #5190](https://www.pololu.com/product/5190)입니다. 6 V에서 무부하 속도 330 RPM, 멈춰 있을 때(stall) 전류 1.5 A, 감속비 100.37:1이고 encoder가 붙어 있습니다. 보드와 모터를 연결해 재지는 않았습니다. register 코드는 arm-none-eabi-gcc 16.2.0으로 경고 없이 빌드되는 것까지, 제어 계산은 host에서 이상적인 모터 모델로 돌린 결과까지 확인했습니다.

## 핵심 개념

### H-bridge와 slow decay

H-bridge는 스위치 네 개로 모터 양 끝을 전원 VM이나 GND에 잇는 회로입니다. 대각선의 두 스위치를 켜면 전류가 한 방향으로 흐르고, 반대 대각선을 켜면 거꾸로 흐릅니다.

모터가 돌면 권선에는 속도에 비례하는 전압이 거꾸로 생깁니다. 이것이 역기전력(back-EMF)이고, 전류는 걸어 준 전압에서 역기전력을 뺀 만큼에 비례해 흐릅니다. 부하가 늘면 모터는 필요한 전류가 흐를 만큼 느려지고, 축이 막히면 역기전력이 0이라 전류가 가장 커집니다. 같은 duty에서도 부하에 따라 속도가 달라지는 이유입니다.

![H-bridge의 두 상태. 왼쪽은 Q1과 Q4가 켜져 전류가 VM에서 모터를 지나 GND로 흐르는 정방향 구동, 오른쪽은 아래쪽 Q2와 Q4가 켜져 모터 전류가 전원을 거치지 않고 도는 slow decay](/images/blog/modern-recipes/diagrams/part5-02-hbridge-current.svg)

같은 쪽 위아래(Q1과 Q2)를 동시에 켜면 전원이 그대로 단락됩니다. 이것이 shoot-through이고, driver IC는 스위치를 바꾸는 사이에 dead-time을 넣어 막습니다([1-09](/blog/embedded/modern-recipes/part1-09-pwm-signal)). DRV8833은 이 시간이 450 ns(VM = 5 V)입니다.

PWM의 off 구간에도 신경 쓸 것이 있습니다. 모터 권선은 inductor라서 스위치를 꺼도 전류가 바로 멈추지 않습니다. 이 전류를 흘려 보내는 방법이 두 가지입니다.

- **fast decay:** 네 스위치를 모두 끕니다. 전류는 MOSFET 안의 body diode를 지나며 빨리 줄어듭니다.
- **slow decay:** 아래쪽 두 스위치를 켜서 모터 양 끝을 묶습니다. 전류는 모터와 스위치 사이를 돌며 천천히 줄어듭니다.

이 글은 양방향 모두 slow decay를 씁니다. off 구간에 모터 양 끝의 전압이 0 V에 가까워서, 평균 전압이 VM × duty로 계산되기 때문입니다. 정방향과 역방향이 같은 방식이어야 뒤의 속도 제어도 두 방향에서 똑같이 동작합니다.

![slow decay에서 50 % duty, 20 kHz로 구동할 때 모터 양단의 이상적인 전압 파형과 평균 VM/2](/images/blog/modern-recipes/diagrams/part5-02-hbridge-pwm.svg)

DRV8833에는 H-bridge가 두 개(A·B) 있고, 이 글은 A 쪽 입력 AIN1·AIN2를 씁니다. 아래에서는 IN1·IN2로 줄여 부릅니다. 두 입력은 datasheet(TI SLVSAR1E) Table 1대로 네 상태를 고릅니다.

| IN1 / IN2 | 상태 | 이 글에서 쓰는 곳 |
| --- | --- | --- |
| 1 / 0 | 정방향 | 정방향 PWM의 on 구간 |
| 0 / 1 | 역방향 | 역방향 PWM의 on 구간 |
| 1 / 1 | brake (slow decay) | 두 방향 PWM의 off 구간, duty 0 |
| 0 / 0 | coast (fast decay) | 이상이 생겼을 때 손 떼기 |

표를 따라가면 규칙이 나옵니다. 정방향은 IN1을 1로 고정하고 IN2를 PWM하며, 역방향은 그 반대입니다. **구동하는 시간은 PWM하는 핀이 low인 구간**이므로 그 핀의 duty는 뒤집어 넣습니다. 이 반전을 빼먹으면 최고 속도 명령이 brake가 됩니다.

### encoder가 세는 것

quadrature encoder는 위상이 90° 어긋난 두 신호 A·B를 냅니다. 어느 쪽이 먼저 바뀌는지가 방향이고, 바뀐 횟수가 회전량입니다.

![quadrature encoder의 A, B 파형. 정방향에서는 A가 먼저 올라가고 edge마다 CNT가 0에서 7로 늘며, 역방향에서는 B가 먼저 올라가고 CNT가 8에서 1로 줄어든다](/images/blog/modern-recipes/diagrams/part5-02-quadrature.svg)

STM32의 timer에는 이 규칙을 하드웨어로 처리하는 encoder mode가 있습니다. A·B의 edge마다 `CNT`가 방향에 맞게 늘거나 줄기 때문에, edge마다 인터럽트를 받을 필요가 없습니다.

예로 든 모터의 encoder는 A·B의 상승·하강 edge를 모두 셀 때 모터 축 한 바퀴에 12 count입니다. 바퀴가 달리는 출력축은 감속비를 곱해 12 × 100.37 ≈ 1204 count입니다.

속도는 10 ms마다 count가 얼마나 변했는지로 구합니다. 330 RPM이면 10 ms에 약 66 count이고, 1 count는 4.98 RPM에 해당합니다. 즉 이 방법으로 잰 속도는 약 5 RPM 단위로 끊깁니다. 측정 주기를 늘리면 더 촘촘해지지만 제어가 그만큼 늦게 반응합니다.

### PI 제어

PI 제어는 목표와 측정값의 차이(오차)로 duty를 정합니다. P(비례)는 지금 오차에 비례해 밀고, I(적분)는 남은 오차를 계속 쌓아 더합니다. P만 쓰면 오차가 있어야 duty가 나오므로 속도가 목표보다 낮은 값에 머뭅니다. I가 그 나머지를 채웁니다.

I에는 주의할 점이 있습니다. duty가 이미 한계인 1000인데도 오차를 계속 쌓으면, 나중에 목표를 넘어선 뒤에도 쌓인 값이 다 빠질 때까지 duty가 내려오지 않습니다. 이것이 windup이고, 아래 코드는 duty가 한계에 닿아 있고 오차가 duty를 그 한계 밖으로 더 밀려고 하면 적분을 멈춥니다.

## 코드 예제

### 1. DRV8833 양방향 구동

먼저 전원을 연결합니다. 모터 전원 6 V는 MCU 보드의 전원과 따로 두어 DRV8833의 VM에 넣고, 신호의 기준이 맞도록 GND는 MCU와 공통으로 묶습니다. VM 핀 가까이에는 datasheet가 권하는 10 µF 커패시터를 답니다. 전류 제한 기능을 쓰지 않으면 ISEN 핀은 GND에 바로 연결합니다.

두 입력은 모두 TIM2의 PWM 채널에 연결합니다. 이 글의 timer clock은 [4-04 클럭 설정](/blog/embedded/modern-recipes/part4-04-clock-setup)을 적용한 뒤의 84 MHz를 전제로 합니다. 이를 4200으로 나누면 20 kHz이고, duty는 4200단계가 됩니다. 주파수를 올리면 단계 수가 줄어드는 맞바꿈은 5-01의 '자주 보는 함정'에서 다뤘습니다. `gpio_init()`과 `gpio_write()`는 [4-03 GPIO 드라이버](/blog/embedded/modern-recipes/part4-03-gpio-driver)의 것입니다.

```c title="motor.c"
/* DRV8833 on TIM2: AIN1 = PA0 (CH1), AIN2 = PA1 (CH2), nSLEEP = PA4. */
#include "gpio.h"                        /* 4-03 */

#define PWM_TOP 4200u                    /* 84 MHz / 4200 = 20 kHz */

void motor_init(void) {
    RCC->APB1ENR |= RCC_APB1ENR_TIM2EN;
    RCC->AHB1ENR |= RCC_AHB1ENR_GPIOAEN;

    TIM2->PSC = 0;
    TIM2->ARR = PWM_TOP - 1;
    TIM2->CCMR1 = (6u << TIM_CCMR1_OC1M_Pos) | TIM_CCMR1_OC1PE
                | (6u << TIM_CCMR1_OC2M_Pos) | TIM_CCMR1_OC2PE;  /* PWM mode 1 */
    TIM2->CCR1 = 0;                      /* both inputs low = coast */
    TIM2->CCR2 = 0;
    TIM2->CCER = TIM_CCER_CC1E | TIM_CCER_CC2E;
    TIM2->EGR = TIM_EGR_UG;
    TIM2->CR1 = TIM_CR1_ARPE | TIM_CR1_CEN;

    gpio_init(GPIOA, 0, &(gpio_config_t){.mode = GPIO_MODE_AF, .af = 1});
    gpio_init(GPIOA, 1, &(gpio_config_t){.mode = GPIO_MODE_AF, .af = 1});
    gpio_init(GPIOA, 4, &(gpio_config_t){.mode = GPIO_MODE_OUTPUT});
    gpio_write(GPIOA, 4, 1);             /* wake up; ready within 1 ms */
}

/* duty: -1000..+1000. Slow decay both ways: hold one input high, PWM the other. */
void motor_set(int32_t duty) {
    if (duty > 1000) duty = 1000;
    if (duty < -1000) duty = -1000;
    uint32_t drive = (uint32_t)(duty < 0 ? -duty : duty) * PWM_TOP / 1000u;
    TIM2->CCR1 = duty >= 0 ? PWM_TOP : PWM_TOP - drive;
    TIM2->CCR2 = duty >= 0 ? PWM_TOP - drive : PWM_TOP;
}

void motor_coast(void) {                 /* both inputs low */
    TIM2->CCR1 = 0;
    TIM2->CCR2 = 0;
}
```

`motor_set()`은 두 방향에서 식이 대칭입니다. 이 식의 핀 상태를 한 주기 동안 Table 1에 대입해 보면 다음과 같습니다.

| `motor_set()` | 정방향 | 역방향 | brake |
| ---: | ---: | ---: | ---: |
| 1000 | 100 % | 0 % | 0 % |
| 500 | 50 % | 0 % | 50 % |
| 0 | 0 % | 0 % | 100 % |
| −500 | 0 % | 50 % | 50 % |
| −1000 | 0 % | 100 % | 0 % |

duty 0은 자유 회전이 아니라 brake입니다. 모터에서 손을 떼려면 `motor_coast()`를 부릅니다. nSLEEP을 1로 올린 뒤 driver가 준비되기까지 최대 1 ms가 걸리므로, 초기화 직후에는 그만큼 기다립니다.

### 2. TIM4로 encoder 읽기

encoder의 A·B를 TIM4의 CH1·CH2에 연결합니다. 이 encoder의 출력은 전원 Vcc로 10 kΩ pull-up되어 있고 Vcc는 2.7 V부터 쓸 수 있으므로, 3.3 V를 주면 MCU 핀에 바로 연결할 수 있습니다. 코드에서 MCU의 pull-up도 켜는 것은 선이 빠졌을 때 핀이 떠서 엉뚱한 값을 세지 않게 하기 위해서입니다.

```c title="encoder.c"
/* Quadrature encoder on TIM4: A = PB6 (CH1), B = PB7 (CH2), AF2. */
#include "gpio.h"

void encoder_init(void) {
    RCC->APB1ENR |= RCC_APB1ENR_TIM4EN;
    RCC->AHB1ENR |= RCC_AHB1ENR_GPIOBEN;
    gpio_init(GPIOB, 6, &(gpio_config_t){
        .mode = GPIO_MODE_AF, .pull = GPIO_PULL_UP, .af = 2});
    gpio_init(GPIOB, 7, &(gpio_config_t){
        .mode = GPIO_MODE_AF, .pull = GPIO_PULL_UP, .af = 2});

    TIM4->ARR = 0xFFFF;                      /* use the full 16-bit range */
    TIM4->CCMR1 = (1u << TIM_CCMR1_CC1S_Pos) | (0xFu << TIM_CCMR1_IC1F_Pos)
                | (1u << TIM_CCMR1_CC2S_Pos) | (0xFu << TIM_CCMR1_IC2F_Pos);
    TIM4->SMCR = 3u << TIM_SMCR_SMS_Pos;     /* count both edges of A and B */
    TIM4->CR1 = TIM_CR1_CEN;
}

/* Signed counts since the previous call; correct across the 16-bit wrap. */
int16_t encoder_delta(void) {
    static uint16_t prev;
    uint16_t now = (uint16_t)TIM4->CNT;
    int16_t delta = (int16_t)(uint16_t)(now - prev);
    prev = now;
    return delta;
}
```

`CC1S`·`CC2S`가 1이면 두 채널은 각각 자기 핀을 입력으로 받고, `SMS = 3`이 A·B의 모든 edge를 세는 encoder mode입니다(RM0090 Rev 23, 18.3.12절). `IC1F`·`IC2F = 0xF`는 신호가 8번 연속 같은 값일 때만 받아들이는 noise filter입니다. 84 MHz를 32로 나눈 주기로 8번을 보므로 약 3 µs보다 짧은 튐을 걸러 냅니다. 330 RPM에서 edge 간격은 약 151 µs라 정상 신호는 막히지 않습니다.

`encoder_delta()`의 뺄셈은 `CNT`가 65535에서 0으로 넘어가도 맞습니다. 16-bit로 뺀 결과를 부호 있는 값으로 읽으면, 65530에서 5로 넘어간 경우가 +11이 됩니다. 한 주기에 32767 count를 넘게 움직이지 않는 한 성립하고, 이 모터의 10 ms당 66 count는 한참 아래입니다.

### 3. 속도 계산과 PI

계산은 register를 모르는 header로 분리합니다. 그래야 같은 코드를 host에서 돌려 볼 수 있습니다.

```c title="speed_ctrl.h"
/* Speed control math: no registers, so it runs on the host too. */
#include <stdbool.h>
#include <stdint.h>

#define TICK_S          0.01f                /* control period: 10 ms */
#define COUNTS_PER_REV  (12.0f * 100.37f)    /* encoder CPR x gear ratio */
#define RAMP_RPM        5.0f                 /* target change per tick */
#define STALL_DUTY      500.0f
#define STALL_TICKS     20u                  /* 200 ms */
#define STALL_COUNTS    2

static inline float counts_to_rpm(int16_t delta) {
    return (float)delta * 60.0f / (COUNTS_PER_REV * TICK_S);
}

/* Move the working target toward the requested one, a little per tick. */
static inline float ramp_toward(float ref, float target) {
    if (target > ref + RAMP_RPM) return ref + RAMP_RPM;
    if (target < ref - RAMP_RPM) return ref - RAMP_RPM;
    return target;
}

typedef struct { float kp, ki, integral; } pi_ctrl_t;

/* Returns duty in -1000..+1000. */
static inline float pi_step(pi_ctrl_t *c, float target, float measured) {
    float err = target - measured;
    float next = c->integral + c->ki * err * TICK_S;
    float out = c->kp * err + next;
    bool sat_hi = out > 1000.0f, sat_lo = out < -1000.0f;
    /* Anti-windup: stop integrating while it would push further into the limit. */
    if (!(sat_hi && err > 0) && !(sat_lo && err < 0)) c->integral = next;
    return sat_hi ? 1000.0f : sat_lo ? -1000.0f : out;
}

typedef struct { uint32_t ticks; int32_t moved; } stall_t;

/* True when 200 ms of hard drive moved the encoder by almost nothing.
   Net movement, not delta == 0: one broken wire makes CNT flip by +-1. */
static inline bool stall_check(stall_t *s, float duty, int16_t delta) {
    if (duty < STALL_DUTY && duty > -STALL_DUTY) {
        *s = (stall_t){0};
        return false;
    }
    s->moved += delta;
    if (++s->ticks < STALL_TICKS) return false;
    bool stuck = s->moved <= STALL_COUNTS && s->moved >= -STALL_COUNTS;
    *s = (stall_t){0};
    return stuck;
}
```

`ramp_toward()`는 목표가 바뀌어도 10 ms마다 5 RPM씩만 따라가게 합니다. 도는 모터의 방향을 한 번에 뒤집으면 역기전력이 걸어 준 전압에 더해져, 축이 막혔을 때보다 큰 전류가 흐를 수 있기 때문입니다.

`stall_check()`는 duty를 절반 이상 주는데도 200 ms 동안 encoder가 거의 나아가지 않은 상태를 찾습니다. 한 주기의 변화가 0인지가 아니라 200 ms의 합을 보는 데는 이유가 있습니다. A·B 중 한 선이 끊기면 남은 신호의 상승 edge와 하강 edge가 서로 반대로 세어져 `CNT`가 1씩 오르내립니다. 변화는 0이 아니지만 합은 0 근처이므로, 축이 막힌 경우와 함께 걸러집니다.

이제 세 조각을 10 ms마다 한 번 도는 함수로 잇습니다. 주기는 [4-06 SysTick](/blog/embedded/modern-recipes/part4-06-systick-timer)의 1 ms 인터럽트에서 열 번에 한 번 부르면 됩니다.

```c title="control.c"
/* Call control_tick() every 10 ms from one timer interrupt. */
#include "speed_ctrl.h"

void motor_set(int32_t duty);
void motor_coast(void);
int16_t encoder_delta(void);

volatile float g_target_rpm;                 /* written by the main loop */
volatile bool  g_motor_fault;                /* latched until reset */

void control_tick(void) {
    static pi_ctrl_t pi = {.kp = 2.0f, .ki = 20.0f};
    static stall_t stall;
    static float ref, duty;

    int16_t delta = encoder_delta();
    if (g_motor_fault || stall_check(&stall, duty, delta)) {
        g_motor_fault = true;
        motor_coast();
        return;
    }
    ref = ramp_toward(ref, g_target_rpm);
    duty = pi_step(&pi, ref, counts_to_rpm(delta));
    motor_set((int32_t)duty);
}
```

main loop는 `g_target_rpm`에 목표를 쓰기만 합니다. 이상이 감지되면 `motor_coast()`로 손을 떼고 `g_motor_fault`를 유지합니다. 원인을 모르는 채 다시 구동하지 않기 위해서입니다. `control_tick()`을 부르기 시작하기 직전에는 `encoder_delta()`를 한 번 불러 값을 버립니다. 그러지 않으면 그 전에 손으로 돌린 count가 첫 주기의 속도로 계산됩니다.

ARM용으로는 아래처럼 빌드했습니다. `-mfloat-abi=hard`를 쓰면 첫 float 연산 전에 FPU를 켜야 하고, 그 코드는 [3-06 스타트업 코드](/blog/embedded/modern-recipes/part3-06-startup-code)에 있습니다.

```bash
arm-none-eabi-gcc -std=c11 -ffreestanding -mcpu=cortex-m4 -mthumb \
  -mfloat-abi=hard -mfpu=fpv4-sp-d16 -Wall -Wextra -O2 -I. \
  -c gpio.c motor.c encoder.c control.c current.c
```

뒤의 `motor_tb.c`도 같은 옵션으로 경고 없이 컴파일됩니다. `motor.c`를 대신하는 파일이라 이 목록에는 넣지 않았습니다.

### 4. (선택) 모터 전류 읽기

위 세 단계는 전류를 재지 않아도 동작합니다. 전류까지 MCU가 알아야 한다면 션트(shunt) 저항을 씁니다. 전류가 지나는 길에 넣는 작은 저항이고, 양단 전압이 전류에 비례합니다. DRV8833에서는 ISEN 핀과 GND 사이가 그 자리입니다. 다음은 0.1 Ω 저항과 10배 증폭으로 1 A가 1 V가 되는 회로를 가정합니다. ISEN에 0.1 Ω을 달면 DRV8833의 전류 제한도 200 mV / 0.1 Ω = 2 A에서 켜집니다. ADC가 전압을 숫자로 바꾸는 원리는 [1-07 ADC 동작 원리](/blog/embedded/modern-recipes/part1-07-adc-principles)에서 다뤘습니다.

```c title="current.c"
#include "gpio.h"                        /* 4-03 */

/* PA5 = ADC1_IN5. 0.1 ohm shunt and a x10 amplifier give 1 V per ampere. */
void current_init(void) {
    RCC->AHB1ENR |= RCC_AHB1ENR_GPIOAEN;
    RCC->APB2ENR |= RCC_APB2ENR_ADC1EN;
    gpio_init(GPIOA, 5, &(gpio_config_t){.mode = GPIO_MODE_ANALOG});
    ADC123_COMMON->CCR = ADC_CCR_ADCPRE_0;   /* PCLK2 / 4 = 21 MHz, max is 36 MHz */
    ADC1->SMPR2 = 4u << ADC_SMPR2_SMP5_Pos;  /* sample for 84 ADC cycles */
    ADC1->CR2 = ADC_CR2_ADON;                /* wait 3 us before the first conversion */
}

/* Shunt current in mA at the moment of sampling. */
uint32_t shunt_current_ma(void) {
    ADC1->SQR3 = 5u;                         /* channel 5 */
    ADC1->CR2 |= ADC_CR2_SWSTART;
    while ((ADC1->SR & ADC_SR_EOC) == 0u) { }
    return ADC1->DR * 3300u / 4095u;         /* 1 mV at the pin = 1 mA in the shunt */
}
```

읽는 시점이 중요합니다. 구동 구간의 전류는 션트를 지나 GND로 가지만, slow decay 구간의 전류는 모터와 아래쪽 두 스위치 사이만 돌아 션트를 지나지 않습니다. 그때 읽으면 모터에 전류가 흘러도 0에 가깝습니다. 아무 때나 여러 번 읽어 평균 내면 모터 전류가 아니라 대략 모터 전류 × duty가 나옵니다.

그래서 ADC 변환을 구동 구간, 곧 PWM하는 핀이 low인 동안에 맞춥니다. 위 함수는 이 동기화를 하지 않으므로 회로와 ADC 설정을 확인하는 용도로만 씁니다. `motor.c`가 PA4를 nSLEEP에 쓰므로 여기서는 PA5를 골랐습니다.

## 동작 확인

`speed_ctrl.h`를 host에서 간단한 모터 모델에 연결했습니다. 모델은 duty에 비례하는 속도로 서서히 다가가는 1차 지연이고, 최고 속도 330 RPM은 제품 값, 시상수 100 ms와 부하 크기는 가정입니다. 실제 모터의 마찰이나 전류는 들어 있지 않으므로, 아래 숫자는 이 모터의 성능이 아니라 제어 코드가 의도대로 동작하는지를 보여 줍니다.

<details>
<summary>host_test.c 전체</summary>

```c title="host_test.c"
/* Host run of speed_ctrl.h against an ideal first-order motor model. */
#include <math.h>
#include <stdio.h>
#include "speed_ctrl.h"

typedef enum { OK, SWAPPED, B_BROKEN, LOCKED } fault_t;
typedef struct { float rpm, pos; uint16_t prev; } plant_t;

/* 330 RPM at full duty (Pololu #5190, 6 V); 100 ms time constant is assumed. */
static int16_t plant_tick(plant_t *p, float duty, float load_rpm, fault_t fault) {
    float settle = duty * 330.0f / 1000.0f - load_rpm;
    p->rpm = fault == LOCKED ? 0 : p->rpm + (settle - p->rpm) * (TICK_S / 0.1f);
    p->pos += p->rpm / 60.0f * COUNTS_PER_REV * TICK_S;
    int32_t edges = (int32_t)floorf(p->pos);
    if (fault == B_BROKEN) edges = ((edges + 1) >> 1) & 1;  /* only A toggles */
    uint16_t now = (uint16_t)edges;                         /* 16-bit counter */
    int16_t delta = (int16_t)(uint16_t)(now - p->prev);
    p->prev = now;
    return fault == SWAPPED ? (int16_t)-delta : delta;
}

/* Drive toward the target for up to 5 s, stopping if stall_check() fires. */
static void run_fault(const char *name, float target, float ki,
                      fault_t fault) {
    plant_t p = {0};
    pi_ctrl_t pi = {.kp = 2.0f, .ki = ki};
    stall_t stall = {0};
    float ref = 0, duty = 0;
    int16_t delta = 0;
    for (int k = 0; k < 500; k++) {
        if (stall_check(&stall, duty, delta)) {
            printf("%-14s fault at %.2f s\n", name, k * TICK_S);
            return;
        }
        ref = ramp_toward(ref, target);
        duty = pi_step(&pi, ref, counts_to_rpm(delta));
        delta = plant_tick(&p, duty, 0, fault);
    }
    printf("%-14s %.0f RPM, duty %.0f, no fault\n", name, p.rpm, duty);
}

int main(void) {
    printf("wrap: 65530->5 = %d, 5->65530 = %d\n",
           (int16_t)(uint16_t)(5 - 65530), (int16_t)(uint16_t)(65530 - 5));
    printf("1 count per tick = %.2f RPM\n\n", counts_to_rpm(1));

    plant_t open = {0}, loop = {0};
    pi_ctrl_t pi = {.kp = 2.0f, .ki = 20.0f};
    float ref = 0, duty = 0;
    int16_t delta = 0;
    printf("  t(s)  load  open RPM   PI RPM  PI duty\n");
    for (int k = 1; k <= 300; k++) {
        float load = k > 150 ? 60.0f : 0.0f;              /* load step at 1.5 s */
        plant_tick(&open, 150.0f / 330.0f * 1000.0f, load, OK);
        ref = ramp_toward(ref, 150.0f);
        duty = pi_step(&pi, ref, counts_to_rpm(delta));
        delta = plant_tick(&loop, duty, load, OK);
        if (k == 10 || k == 50 || k == 150 || k == 160 || k == 200 || k == 300)
            printf("%6.2f %5.0f %9.1f %8.1f %8.0f\n", k * TICK_S, load,
                   open.rpm, loop.rpm, duty);
    }

    printf("\n");
    run_fault("P only", 150.0f, 0.0f, OK);
    run_fault("PI", 150.0f, 20.0f, OK);
    run_fault("locked, 150", 150.0f, 20.0f, LOCKED);
    run_fault("locked, 10", 10.0f, 20.0f, LOCKED);
    run_fault("B wire broken", 150.0f, 20.0f, B_BROKEN);
    run_fault("A/B swapped", 150.0f, 20.0f, SWAPPED);
    return 0;
}
```

</details>

```bash
clang -std=c11 -O2 -Wall -Wextra host_test.c -o host_test && ./host_test
```

```text
wrap: 65530->5 = 11, 5->65530 = -11
1 count per tick = 4.98 RPM

  t(s)  load  open RPM   PI RPM  PI duty
  0.10     0      97.7     16.0      115
  0.50     0     149.2    133.5      429
  1.50     0     150.0    149.9      455
  1.60    60     110.9    122.9      539
  2.00    60      90.3    144.6      618
  3.00    60      90.0    150.0      637

P only         60 RPM, duty 180, no fault
PI             150 RPM, duty 455, no fault
locked, 150    fault at 0.42 s
locked, 10     fault at 2.60 s
B wire broken  fault at 0.43 s
A/B swapped    330 RPM, duty 1000, no fault
```

목표는 150 RPM이고 1.5초에 속도를 60 RPM 떨어뜨리는 부하를 겁니다. duty를 고정한 쪽(open)은 90 RPM으로 내려가 돌아오지 않습니다. PI 쪽은 duty를 455에서 637로 올려 150 RPM을 되찾습니다. 처음 0.1초에 PI 쪽이 더 느린 것은 `ramp_toward()`가 목표를 10 ms마다 5 RPM씩만 올리기 때문입니다. encoder를 붙이는 이유가 이 두 열의 차이입니다.

아래 줄들은 조건을 하나씩 바꾼 결과입니다.

- **P only:** 적분을 끄면 목표가 150 RPM이어도 60 RPM까지만 올라갑니다. 60 RPM일 때의 오차 90 RPM이 만드는 duty 180이 딱 60 RPM을 유지하는 값이기 때문입니다.
- **locked:** 축이 막히면 목표 150 RPM에서는 0.42초, 10 RPM에서는 2.60초 만에 fault가 됩니다. 목표가 낮으면 적분이 duty를 절반까지 올리는 데 오래 걸립니다. 느리게 돌리는 기구라면 `STALL_DUTY`를 낮춰야 합니다.
- **B wire broken:** 한 선이 끊겨도 0.43초 만에 fault가 됩니다.
- **A/B swapped:** 빨라질수록 측정값이 음수로 커지고, 제어는 더 세게 밀어 최고 속도까지 폭주합니다. encoder는 잘 움직이고 있으므로 `stall_check()`는 이 경우를 잡지 못합니다.

### 보드에서 켜는 순서

그래서 실제 모터에는 바퀴를 띄운 채로 다음 순서를 따릅니다. 앞 단계가 맞지 않으면 다음으로 넘어가지 않습니다.

1. **encoder만 확인합니다.** 구동하지 않고 출력축을 손으로 천천히 한 바퀴 돌려 `CNT`가 약 1204 변하는지 디버거로 봅니다. 절반(약 602)이면 `SMS`가 1이나 2라서 한쪽 신호의 edge만 세는 것이고, 1씩 오르내리기만 하면 A·B 중 한 선이 빠진 것입니다. 감속비가 커서 손으로 돌리기 어려우면 억지로 돌리지 말고 2단계에서 낮은 duty로 확인합니다.
2. **부호를 맞춥니다.** `control_tick()` 대신 `motor_set(300)`만 주고, 10 ms마다 `encoder_delta()`를 변수에 담아 봅니다. 무부하라면 330 RPM의 30 %인 약 99 RPM, 곧 20 안팎의 양수가 나와야 합니다. 음수면 encoder의 A·B를 바꿔 꽂거나 `TIM4->CCER`의 `CC1P`를 1로 둡니다.
3. **P만으로 돌립니다.** `ki`를 0으로 두고 `kp`를 작은 값부터 올립니다. 속도가 떨리기 시작하면 그보다 낮춥니다. 이 단계에서는 `stall_check()`를 믿지 않습니다. 적분이 없으면 축이 막혀도 duty가 `kp` × 목표에 머물러, `kp` 2에 목표 150 RPM이면 300이라 `STALL_DUTY`에 닿지 않습니다. 바퀴가 돌지 않으면 바로 전원을 끊습니다.
4. **I를 더합니다.** 남은 오차가 원하는 시간 안에 사라질 때까지 `ki`를 올립니다. 목표를 크게 넘었다 돌아오면 줄입니다.

`kp = 2`, `ki = 20`은 위 모델에서 고른 값입니다. 실제 모터에서는 3·4단계로 다시 정합니다.

## 자주 보는 함정

> ⚠️ 과전류 보호가 막힌 모터를 지켜 줄 것이라는 기대

DRV8833의 과전류 보호(OCP)가 걸리는 전류는 최소 2 A, 대표값 3.3 A입니다. 예로 든 모터의 stall 전류는 6 V에서 1.5 A이므로 축이 막혀도 OCP는 걸리지 않습니다. 그런데 Pololu는 이런 고출력 모터가 막히면 수 초 만에 권선과 brush가 열로 상할 수 있다고 적습니다. 그래서 `stall_check()`가 필요합니다. 전류 자체를 낮게 묶으려면 DRV8833의 ISEN 핀에 저항을 답니다. 한계 전류는 200 mV를 저항값으로 나눈 값입니다. 전류를 MCU가 직접 읽는 방법은 위의 '모터 전류 읽기'에 있습니다.

> ⚠️ driver를 바꾸면서 duty 반전을 그대로 둠

TB6612FNG는 방향 핀 두 개와 PWM 핀이 따로 있고, PWM이 high인 동안 구동합니다. 이 driver로 옮길 때는 duty를 뒤집지 않습니다.

```c title="motor_tb.c"
#include "gpio.h"                        /* 4-03 */

#define PWM_TOP 4200u                    /* same period as motor.c */

/* TB6612FNG: PA0 = PWMA (TIM2_CH1), PA2 = AIN1, PA3 = AIN2. STBY is tied high.
   duty: -1000..+1000, the same range as motor_set(). */
void motor_drive_tb(int32_t duty) {
    if (duty > 1000) duty = 1000;
    if (duty < -1000) duty = -1000;
    if (duty > 0) {
        GPIOA->BSRR = (1u << 2) | (1u << (3 + 16)); /* AIN1 = 1, AIN2 = 0 */
    } else if (duty < 0) {
        GPIOA->BSRR = (1u << (2 + 16)) | (1u << 3); /* AIN1 = 0, AIN2 = 1 */
    } else {
        GPIOA->BSRR = (1u << 2) | (1u << 3);        /* both high: short brake */
    }
    /* No inversion: this driver runs the motor while PWM is high. */
    TIM2->CCR1 = (uint32_t)(duty < 0 ? -duty : duty) * PWM_TOP / 1000u;
}
```

`duty`의 범위는 `motor_set()`과 같은 −1000~1000이라 `control_tick()`에서 함수 이름만 바꾸면 됩니다. PA2와 PA3은 GPIO 출력으로 미리 설정합니다. `motor_coast()`도 함께 바꿔야 합니다. `CCR1`을 0으로 두면 이 driver는 손을 떼지 않고 short brake가 되므로, 두 방향 핀을 low로 내리고 PWM을 high로 둡니다.

TB6612FNG는 방향 핀이 하나씩 high·low일 때 PWM이 low인 구간에서 모터 양단을 묶는 short brake가 되므로, 두 방향이 저절로 대칭입니다. 다른 driver로 바꿀 때도 진리표에 최고·절반·0을 대입해 보면 차이가 바로 드러납니다.

> ⚠️ 모터 전압과 전류를 보지 않고 driver를 고름

모터의 정격 전압과 stall 전류를 먼저 보고 고릅니다. 아래 값은 각 datasheet의 표지와 동작 범위 표에서 옮겼습니다(L293D: TI SLRS008D, TB6612FNG: Toshiba 2008-05-09판, DRV8833: TI SLVSAR1E, DRV8871: TI SLVSCY9B). 표의 DRV8833 값은 PWP·RTY 패키지 기준이고, PW 패키지는 연속 전류가 500 mA RMS로 3분의 1입니다.

| IC | 채널 | 출력 전류 | 모터 전원 | 입력 |
| --- | --- | --- | --- | --- |
| L293D | 2 | 600 mA, peak 1.2 A | 4.5 ~ 36 V | 방향 2 + enable |
| TB6612FNG | 2 | 1.2 A, peak 3.2 A | 2.5 ~ 13.5 V | 방향 2 + PWM + STBY |
| DRV8833 | 2 | 1.5 A RMS, peak 2 A | 2.7 ~ 10.8 V | IN1, IN2 |
| DRV8871 | 1 | peak 3.6 A | 6.5 ~ 45 V | IN1, IN2 |

## 정리

- duty는 전압이고 속도가 아닙니다. 부하가 바뀌는 곳에서 속도를 지키려면 재서 고쳐야 합니다.
- 양방향을 모두 slow decay로 구동하면 평균 전압이 duty에 비례하고 두 방향이 대칭이 됩니다.
- timer의 encoder mode가 edge를 대신 세고, 16-bit 뺄셈이 wrap을 처리합니다.
- duty가 한계에 닿아 있고 오차가 duty를 더 밀려고 하면 PI의 적분을 멈춥니다.
- 제어를 켜기 전에 encoder의 부호부터 확인합니다. 부호가 틀리면 폭주하고 stall 검사로도 못 잡습니다.

다음 편은 [스테퍼 모터](/blog/embedded/modern-recipes/part5-03-stepper-motor)입니다. encoder 없이 보낸 step 수로 위치를 아는 방식이라, 이 글과 반대쪽 선택지입니다.

## 관련 항목

- [5-01: PWM 출력](/blog/embedded/modern-recipes/part5-01-pwm-output) — PWM 주파수와 duty 해상도를 함께 정하는 방법
- [5-04: 서보 모터](/blog/embedded/modern-recipes/part5-04-servo-motor) — 위치 제어가 모터 안에 들어 있어 pulse만 보내는 경우
- [1-09: PWM 신호 생성](/blog/embedded/modern-recipes/part1-09-pwm-signal) — PWM 신호 자체의 원리
- [6-02: Task 설계](/blog/embedded/modern-recipes/part6-02-task-design) — 제어 주기를 RTOS task로 옮길 때의 우선순위와 주기 설계
