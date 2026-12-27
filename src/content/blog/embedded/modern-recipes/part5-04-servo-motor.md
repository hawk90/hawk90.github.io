---
title: "서보 모터 제어 — 1500 µs를 보냈는데 왜 중앙이 어긋날까"
slug: "embedded/modern-recipes/part5-04-servo-motor"
date: 2026-04-14T09:52:00
description: "STM32F407의 TIM3 네 채널로 50 Hz 펄스를 만들고, 카메라의 중앙과 양 끝을 따로 보정한 뒤 20 ms마다 펄스 폭을 바꿔 천천히 움직입니다."
series: "Modern Embedded Recipes"
seriesOrder: 52
tags: [recipes, peripheral, servo]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **같은 각도를 명령해도 서보마다 보내야 할 펄스 폭은 다릅니다.** 먼저 핀에서 펄스 폭을 재고, 그다음 축의 각도와 짝을 맞춥니다.

## 어떤 상황에서 쓰나

카메라를 좌우로 돌리는 서보를 교체했다고 해 보겠습니다. 펌웨어는 전과 똑같이 1500 µs를 보내는데 카메라가 살짝 오른쪽을 봅니다. 중앙을 맞추려고 모든 명령에서 20 µs씩 뺐더니 이번에는 오른쪽 끝에서 각도가 틀어집니다. 왜 한 번에 맞지 않을까요?

앞 장의 [스테퍼 모터](/blog/embedded/modern-recipes/part5-03-stepper-motor)는 펄스가 하나 올 때마다 한 스텝씩 목표 위치가 바뀌었습니다. 여기서 쓰는 **위치 제어용 RC 서보**는 펄스 하나의 폭으로 목표 위치를 받습니다. 똑같은 펄스를 다시 보내면 같은 위치를 계속 요구합니다. 실제로 그 위치에 도착했는지는 신호선 한 가닥으로 알 수 없습니다. 연속 회전형 서보는 이 예제에서 제외합니다.

## 핀에서 먼저 확인할 두 시간

아래 그림에서 상승 에지부터 다음 상승 에지까지가 주기이고, 상승 에지부터 하강 에지까지가 펄스 폭입니다. 예제에서는 20 ms마다 펄스를 보냅니다. 이때 1.5 ms 동안 신호가 높으면 듀티 비는 7.5 %입니다.

![위쪽은 1.5 ms 펄스가 20 ms마다 되풀이되는 모습. 아래쪽은 펄스만 확대해 1.0 ms를 왼쪽 45°, 1.5 ms를 정면, 2.0 ms를 오른쪽 45°로 가정한 예](/images/blog/modern-recipes/diagrams/part5-04-servo-pulse.svg)

주기를 10 ms로 줄이고 듀티 비를 7.5 %로 유지하면 폭도 750 µs로 줄어듭니다. 각도 명령까지 바뀌는 셈입니다. 그래서 펌웨어에서는 **폭을 µs 단위로** 다룹니다. 그림의 각도는 계산 예입니다. [Pololu의 서보 신호 설명](https://www.pololu.com/blog/17/servo-control-interface-in-detail)에 따르면 펄스 폭과 각도의 대응에는 표준이 없습니다. 폭을 1.0 ms에서 2.0 ms로 바꿀 때 어떤 서보는 100°, 어떤 서보는 80°를 움직일 수 있습니다.

[4-04 클록 설정](/blog/embedded/modern-recipes/part4-04-clock-setup)대로 STM32F407의 시스템 클록을 168 MHz, APB1 분주비를 4로 둡니다. 그러면 APB1 클록은 42 MHz이고 TIM3에는 그 두 배인 84 MHz가 들어갑니다. [5-01 PWM 출력](/blog/embedded/modern-recipes/part5-01-pwm-output)의 상향 카운트와 PWM 모드 1을 그대로 씁니다.

| 원하는 동작 | TIM3 설정 | 계산 |
| --- | --- | --- |
| 1 µs마다 한 번씩 세기 | `PSC = 83` | 84 MHz ÷ 84 = 1 MHz |
| 20 ms마다 다시 시작하기 | `ARR = 19999` | 0부터 19999까지 20000번 |
| 1500 µs 동안 높은 전압 유지하기 | `CCR1 = 1500` | `CNT`가 0부터 1499까지일 때 출력이 높음 |

네 채널이 카운터와 주기를 공유합니다. 펄스 폭은 `CCR1`부터 `CCR4`까지 따로 정할 수 있습니다. 이 설정에서 다른 채널의 주파수를 바꾸려고 `ARR`을 건드리면 네 서보의 주기가 모두 바뀝니다.

## 중앙을 맞춰도 양 끝이 틀리는 이유

카메라가 정면을 볼 때를 0°로 정하고, 기구가 무리 없이 움직이는 범위 안에서 좌우 45°까지 쓴다고 가정합니다. 아래는 계산을 위한 가상의 보정값입니다. 실제 서보에 보낼 수 있는 범위는 [기구에 맞춰 보정하기](#기구에-맞춰-보정하기)에서 따로 정합니다.

| 카메라 방향 | 그림의 기준값 | 20 µs씩 뺀 값 | 이 서보에 필요한 값 |
| --- | ---: | ---: | ---: |
| 왼쪽 45° | 1000 µs | 980 µs | 1060 µs |
| 정면 | 1500 µs | 1480 µs | 1480 µs |
| 오른쪽 45° | 2000 µs | 1980 µs | 1920 µs |

정면은 맞았습니다. 그런데 왼쪽은 필요한 폭보다 80 µs 짧고, 오른쪽은 60 µs 깁니다. 중앙에서 왼쪽까지는 420 µs, 오른쪽까지는 440 µs만 바꿔도 45°를 움직이기 때문입니다. 양 끝만 직선으로 이어도 가운데가 (1060 + 1920) ÷ 2 = 1490 µs가 되어 정면을 10 µs 지나칩니다.

그래서 중앙에서 양쪽 끝까지 직선을 하나씩 긋습니다. 예를 들어 왼쪽 15°는 45°의 3분의 1이므로 1480 − 420 ÷ 3 = 1340 µs입니다. 오른쪽 15°는 1480 + 440 ÷ 3으로 계산하고, 정수 나눗셈에서 소수점 아래를 버려 1626 µs를 보냅니다.

### 각도를 펄스 폭으로 바꾸기

아래 코드는 펄스 폭을 늘릴수록 각도가 커지는 방향을 양수로 잡습니다. 장착 방향이 반대면 호출하는 쪽에서 각도의 부호를 바꿉니다. `limit_deg`는 좌우로 쓸 각도입니다. 양쪽 가동 범위가 다르면 더 좁은 쪽에 맞춥니다.

```c title="servo_map.h"
#ifndef SERVO_MAP_H
#define SERVO_MAP_H
#include <stdbool.h>
#include <stdint.h>

typedef struct {
    uint16_t low_us, center_us, high_us;
    int16_t limit_deg;
} servo_cal_t;

static inline bool servo_valid(servo_cal_t c) {
    return c.limit_deg > 0 && c.low_us > 0 && c.low_us < c.center_us
        && c.center_us < c.high_us && c.high_us < 20000;
}

/* Requires a valid table. Saturate the angle before multiplying. */
static inline uint16_t servo_pulse_us(servo_cal_t c, int16_t deg) {
    int32_t d = deg;
    if (d < -c.limit_deg) d = -c.limit_deg;
    if (d >  c.limit_deg) d =  c.limit_deg;
    int32_t span = d < 0 ? c.center_us - c.low_us : c.high_us - c.center_us;
    return (uint16_t)(c.center_us + d * span / c.limit_deg);
}

static inline uint16_t servo_step_toward(uint16_t us, uint16_t target) {
    if (us + 10 < target) return us + 10;
    if (us > target + 10) return us - 10;
    return target;
}
#endif
```

`servo_valid()`는 중앙과 양 끝의 순서, 분모, 주기 안에 들어가는지만 검사합니다. 기구가 어디에서 걸리는지는 이 함수가 알아낼 수 없습니다. 한편 `servo_step_toward()`는 한 번에 최대 10 µs만 움직이고 마지막에 10 µs보다 적게 남으면 목표값에 멈춥니다.

### PC에서 계산만 확인하기

레지스터에 쓰기 전에 표와 변환식만 떼어 볼 수 있습니다. 예제의 ±60°는 각도 제한이 작동하는지 보려고 넣은 입력입니다.

```c title="host_test.c"
#include <stdio.h>
#include "servo_map.h"

int main(void) {
    const servo_cal_t cal = {1060, 1480, 1920, 45};
    if (!servo_valid(cal)) return 1;
    const int16_t angles[] = {-60, -45, -15, 0, 15, 45, 60};
    for (unsigned i = 0; i < sizeof angles / sizeof angles[0]; ++i) {
        printf("%d deg -> %u us\n", (int)angles[i],
               (unsigned)servo_pulse_us(cal, angles[i]));
    }
    uint16_t us = cal.center_us;
    unsigned frames = 0;
    while (us != cal.high_us) {
        us = servo_step_toward(us, cal.high_us);
        ++frames;
    }
    printf("%u frames\n", frames);
}
```

두 파일을 같은 디렉터리에 두고 다음 명령으로 실행합니다.

```bash
clang -std=c11 -Wall -Wextra -O2 host_test.c -o host_test && ./host_test
```

Apple clang 21에서 실행한 출력입니다. 이 글에서 실행한 것은 이 계산뿐입니다. 보드의 파형과 서보의 각도는 재지 않았습니다.

```text
-60 deg -> 1060 us
-45 deg -> 1060 us
-15 deg -> 1340 us
0 deg -> 1480 us
15 deg -> 1626 us
45 deg -> 1920 us
60 deg -> 1920 us
44 frames
```

양 끝에서 두 줄씩 같은 값이 나옵니다. ±60°가 ±45°로 제한됐기 때문입니다. 마지막 44는 정면에서 오른쪽 끝까지 440 µs를 10 µs씩 나눈 횟수입니다.

## 20 ms마다 한 번씩만 바꾸기

[4-06 SysTick](/blog/embedded/modern-recipes/part4-06-systick-timer)으로 10 ms를 셀 때마다 펌웨어가 폭을 10 µs씩 늘리면 서보도 그 순서대로 받을까요? TIM3에서 비교값 미리 쓰기(`OCxPE`)를 켜면 새 값은 다음 주기가 시작될 때 적용됩니다. 한 주기 안에 두 번 쓰면 뒤의 값만 남습니다.

| 시각 | 펌웨어가 쓴 비교값 | 그때 시작하는 펄스 |
| --- | ---: | ---: |
| 0 ms | — | 1480 µs |
| 5 ms | 1490 µs | 없음 |
| 15 ms | 1500 µs | 없음 |
| 20 ms | — | 1500 µs |

1490 µs 펄스가 빠졌습니다. 그래서 이 예제는 타이머가 한 주기를 마쳤다는 표시인 `UIF`를 보고 한 번씩만 값을 바꿉니다. 1480 µs 펄스가 시작된 직후 첫 값을 예약하면 20 ms 뒤에 1490 µs, 44 × 20 ms = 880 ms 뒤에 1920 µs 펄스가 시작됩니다. **880 ms는 첫 값을 레지스터에 쓴 때부터 마지막 명령이 나갈 때까지의 시간**입니다. 새 목표를 정한 때부터 재면 다음 `UIF`를 기다리는 시간이 최대 20 ms 더해집니다. 카메라가 멈추는 시각은 부하와 서보의 응답에 달려 있습니다.

[Hitec HS-422 사양표](https://hitecrcd.com/hs-422-deluxe-standard-servo/)에는 작은 명령 변화에 반응하지 않는 구간(dead band)이 8 µs로 나옵니다. 10 µs는 이 값보다 조금 크게 잡은 예입니다. 더 작게 나눠도 변화가 누적되면 움직일 수 있고, 매번 축이 같은 각도씩 움직인다는 보장도 없습니다.

### TIM3 네 채널에 연결하기

리셋 직후부터 TIM3을 이 용도로만 씁니다. 초기화는 한 번만 하고, 나머지 함수는 같은 메인 루프에서 호출합니다. [STM32F407 데이터시트의 핀 기능 표](https://www.st.com/resource/en/datasheet/stm32f407vg.pdf)에서 PA6·PA7·PB0·PB1의 AF2가 차례로 TIM3의 채널 1~4입니다. 코드에서 채널 번호 `id`는 0부터 시작합니다.

처음에는 네 채널 모두 펄스 폭을 0으로 둡니다. `servo_begin()`에 제조사 자료에서 확인한 하한·중립·상한을 넘기면 다음 주기부터 그 채널에 펄스가 나갑니다. **중립**은 보정하기 전에 처음 보내는 값입니다. 보정 표의 `center_us`는 카메라가 **정면**을 보는 것을 확인한 뒤 적는 값이라 중립과 다를 수 있습니다. `servo_set_us()`는 보정할 때, `servo_set_angle()`은 보정을 마친 뒤에 씁니다. 두 함수 모두 목표만 바꾸고, 다음 폭을 레지스터에 쓰는 일은 `servo_poll()`이 맡습니다.

```c title="servo.c"
#include "stm32f407xx.h"
#include "servo_map.h"

enum { CHANNELS = 4 };
static volatile uint32_t *const ccr[CHANNELS] = {
    &TIM3->CCR1, &TIM3->CCR2, &TIM3->CCR3, &TIM3->CCR4
};

typedef struct {
    uint16_t low, high, current, target;
    servo_cal_t cal;
} channel_t;
static channel_t ch[CHANNELS];

static void pin_af2(GPIO_TypeDef *port, unsigned pin) {
    unsigned shift = (pin % 8) * 4;
    volatile uint32_t *afr = &port->AFR[pin / 8];
    *afr = (*afr & ~(15u << shift)) | (2u << shift);
    port->MODER = (port->MODER & ~(3u << (pin * 2))) | (2u << (pin * 2));
}

void servo_init(void) {
    RCC->APB1ENR |= RCC_APB1ENR_TIM3EN;
    RCC->AHB1ENR |= RCC_AHB1ENR_GPIOAEN | RCC_AHB1ENR_GPIOBEN;
    (void)RCC->AHB1ENR;
    pin_af2(GPIOA, 6);
    pin_af2(GPIOA, 7);
    pin_af2(GPIOB, 0);
    pin_af2(GPIOB, 1);

    TIM3->PSC = 84 - 1;
    TIM3->ARR = 20000 - 1;
    TIM3->CCMR1 = (6u << TIM_CCMR1_OC1M_Pos) | TIM_CCMR1_OC1PE
                | (6u << TIM_CCMR1_OC2M_Pos) | TIM_CCMR1_OC2PE;
    TIM3->CCMR2 = (6u << TIM_CCMR2_OC3M_Pos) | TIM_CCMR2_OC3PE
                | (6u << TIM_CCMR2_OC4M_Pos) | TIM_CCMR2_OC4PE;
    for (unsigned i = 0; i < CHANNELS; ++i) *ccr[i] = 0;
    TIM3->EGR = TIM_EGR_UG;
    TIM3->SR = 0;
    TIM3->CCER = TIM_CCER_CC1E | TIM_CCER_CC2E | TIM_CCER_CC3E | TIM_CCER_CC4E;
    TIM3->CR1 = TIM_CR1_ARPE | TIM_CR1_CEN;
}

bool servo_begin(unsigned id, uint16_t low, uint16_t neutral, uint16_t high) {
    if (id >= CHANNELS || ch[id].current != 0) return false;
    if (!low || low >= neutral || neutral >= high || high >= 20000) return false;
    ch[id] = (channel_t){.low = low, .high = high,
                         .current = neutral, .target = neutral};
    *ccr[id] = neutral;
    return true;
}

bool servo_set_us(unsigned id, uint16_t us) {
    if (id >= CHANNELS || !ch[id].current) return false;
    if (us < ch[id].low || us > ch[id].high) return false;
    ch[id].target = us;
    return true;
}

bool servo_set_cal(unsigned id, servo_cal_t c) {
    if (id >= CHANNELS || !servo_valid(c)) return false;
    if (c.low_us < ch[id].low || c.high_us > ch[id].high) return false;
    ch[id].cal = c;
    return true;
}

bool servo_set_angle(unsigned id, int16_t deg) {
    if (id >= CHANNELS || !servo_valid(ch[id].cal)) return false;
    return servo_set_us(id, servo_pulse_us(ch[id].cal, deg));
}

void servo_poll(void) {
    if (!(TIM3->SR & TIM_SR_UIF)) return;
    TIM3->SR = 0;  /* Only update events are used on this timer. */
    for (unsigned i = 0; i < CHANNELS; ++i) {
        channel_t *s = &ch[i];
        if (s->current == s->target) continue;
        s->current = servo_step_toward(s->current, s->target);
        *ccr[i] = s->current;
    }
}
```

`EGR.UG`로 첫 주기 전에 분주비와 비교값을 반영하고, 이때 생긴 플래그를 지운 뒤 타이머를 켭니다. 미리 쓴 값이 언제 반영되는지는 ST [RM0090의 TIM2~TIM5 PWM 모드와 업데이트 이벤트](https://www.st.com/resource/en/reference_manual/rm0090-stm32f407-advanced-armbased-32bit-mcus-stmicroelectronics.pdf)에 나옵니다.

메인 루프를 돌 때마다 `servo_poll()`을 호출합니다. `UIF`가 켜진 뒤 다음 20 ms가 지나기 전에 네 채널의 쓰기를 마쳐야 합니다. `UIF`는 한 비트라 여러 주기를 놓쳐도 한 번만 진행합니다. 이 경우 움직임은 늦어집니다. 네 채널을 쓰는 도중에 주기 경계를 넘으면 일부 채널은 한 주기 뒤에 바뀝니다. 네 축의 동시 출발이 필수인 장치에는 이 방식만으로 부족합니다.

`servo.c`만 컴파일하려면 CMSIS 코어와 STM32F4 기기 헤더 디렉터리를 각각 `CMSIS_CORE`와 `F4_DEVICE`에 지정합니다. 이 명령은 오브젝트 파일까지만 만듭니다.

```bash
arm-none-eabi-gcc -std=c11 -ffreestanding -mcpu=cortex-m4 -mthumb \
    -Wall -Wextra -O2 -DSTM32F407xx -I"$CMSIS_CORE" -I"$F4_DEVICE" -c servo.c
```

## 기구에 맞춰 보정하기

> ⚠️ 서보를 꽂기 전에 전원과 신호 전압을 확인합니다. HS-422의 동작 전압은 4.8~6.0 V이고 축이 막혔을 때의 전류는 사양표상 800 mA입니다. 네 개라면 합계가 3.2 A입니다. 서보 전원은 따로 준비하고 MCU와 접지를 연결합니다. 서보가 3.3 V 신호를 인식하지 못하면 레벨 변환기도 필요합니다.

1. **아직 서보를 연결하지 않습니다.** `servo_init()`을 한 번 호출합니다. 해당 모델에서 확인한 펄스 폭 하한·중립·상한으로 `servo_begin()`을 호출하고 오실로스코프로 주기와 중립 폭을 잽니다. 앞에서 본 HS-422 사양표에도 펄스 폭 범위와 회전 각도는 나오지 않습니다. 범위를 모르면 제조사에 먼저 확인합니다.
2. 전원을 끄고 서보 한 개를 기구에서 분리한 상태로 연결합니다. 중립 신호를 넣어 축을 정렬한 뒤 전원을 끄고, 혼(축에 끼우는 팔)을 기구의 중앙에 맞춰 장착합니다. `servo_begin()`은 10 µs씩 나누지 않고 중립 폭을 바로 보냅니다. 축이 다른 각도에 멈춰 있었다면 첫 펄스를 받고 중립까지 단번에 움직입니다. 그래서 전원을 다시 넣을 때도 손과 배선이 가동 범위 밖에 있어야 합니다.
3. `servo_set_us()`를 부르는 코드를 버튼이나 시리얼 명령에 연결해 두고 중앙 근처에서 폭을 조금씩 바꿉니다. 값을 바꿀 때마다 펌웨어를 다시 올리면 매번 중립에서 다시 출발하므로 비교하기 어렵습니다. 매번 목표 폭에 도달하고 축이 멈춘 뒤 카메라가 정면을 보는 값을 적습니다. 같은 방법으로 양쪽에서 **필요한 각도**까지만 갑니다. 기구가 걸리거나 축이 멈춘 채 소리가 나면 즉시 전원을 끄고 간섭을 없앱니다. 기계적 한계를 찾아 밀어붙이지 않습니다.
4. 세 값과 각도를 `servo_set_cal()`에 넘깁니다. 이 함수는 RAM에만 저장합니다. 재시작할 때는 `servo_init()`과 `servo_begin()`을 부른 다음 채널별로 보관한 값을 `servo_set_cal()`에 다시 넣습니다. `servo_begin()`보다 먼저 부르면 허용 범위가 아직 0이라 `false`가 돌아옵니다. 함수가 `false`를 돌려주면 이전 목표가 그대로 남으므로 다음 명령을 보내기 전에 채널 번호와 범위를 확인합니다.

1단계에서 **서보를 연결하지 않고** 앞의 숫자로 파형을 보려면 다음 함수를 `servo.c` 끝에 붙입니다. 이 함수는 채널 0(PA6)에 앞의 보정값을 넣고 1480 µs 펄스를 시작합니다.

```c
bool setup_scope_example(void) {
    const servo_cal_t example = {1060, 1480, 1920, 45};
    return servo_begin(0, 1000, 1480, 2000) && servo_set_cal(0, example);
}
```

`main.c`에서는 다음 순서로 부릅니다. `clock_init_168mhz()`는 4-04의 첫 예제에 있는 함수입니다. 보드에 올릴 파일을 만들 때는 `main.c`, `servo.c`, 이 클록 함수에 시작 코드와 링커 스크립트를 함께 링크합니다. [4-01 첫 베어메탈](/blog/embedded/modern-recipes/part4-01-first-baremetal)의 두 파일은 STM32F411용이므로 벡터 표와 메모리 크기를 STM32F407에 맞춥니다.

```c title="main.c"
#include <stdbool.h>
#include <stdint.h>

void clock_init_168mhz(void);  /* from 4-04: SYSCLK 168 MHz, APB1 42 MHz */
void servo_init(void);
void servo_poll(void);
bool servo_set_angle(unsigned id, int16_t deg);
bool setup_scope_example(void);

int main(void) {
    clock_init_168mhz();
    servo_init();
    if (!setup_scope_example()) for (;;) {}
    /* Enable after 1480 us is confirmed on PA6: ramps to 1920 us. */
    /* servo_set_angle(0, 45); */
    for (;;) servo_poll();
}
```

PA6에서 1480 µs를 확인한 다음 `servo_set_angle(0, 45);`의 주석을 풀고 다시 올립니다. 폭이 1920 µs까지 늘어나야 합니다.

각도 명령은 보정한 범위로 제한하지만 `servo_set_us()`는 처음 지정한 범위까지 허용합니다. 보정이 끝난 뒤에는 일반 조작에서 이 함수를 직접 부르지 않습니다.

## 파형과 축이 다르게 움직일 때

카메라가 오른쪽을 보는 이유를 찾을 때는 서보를 바꾸기 전과 후의 파형을 겹쳐 봅니다. 두 파형이 일치한다면 같은 신호를 받은 두 서보의 장착 상태와 보정값을 비교할 차례입니다.

| 관찰한 현상 | 다음에 확인할 것 |
| --- | --- |
| 주기와 폭이 둘 다 두 배입니다 | `PSC`와 TIM3 입력 클록을 봅니다. 카운터가 절반 속도로 돌면 둘 다 두 배가 됩니다. |
| 주기는 20 ms인데 폭이 한 단계씩 건너뜁니다 | 한 주기에 `CCR`을 여러 번 쓰는지 확인합니다. 쓰기 시각과 다음 상승 에지를 짝지어 봅니다. |
| 폭은 맞는데 정면만 어긋납니다 | 혼의 장착 위치와 그 채널의 `center_us`를 확인합니다. |
| 세 점은 맞는데 중간에서만 각도가 틀립니다 | 중간 각도도 재 봅니다. 직선 두 개로 부족하면 그 지점을 보정 표에 추가해 구간을 나눕니다. |
| 한 개만 연결하면 맞고 여러 개가 움직일 때 흔들립니다 | 서보 커넥터에서 전원과 접지 사이의 전압을 움직이는 동안 잽니다. |

서보를 더 달 때는 채널이 네 개씩 있는 TIM2와 TIM4에도 같은 `PSC`와 `ARR`를 쓸 수 있습니다. 둘 다 APB1에 달려 있어 입력 클록이 TIM3와 같습니다. 핀이나 타이머가 부족하면 [NXP PCA9685 데이터시트 Rev. 4](https://www.nxp.com/docs/en/data-sheet/PCA9685.pdf)의 16채널 PWM 출력을 쓸 수 있습니다. 모든 채널이 주파수를 공유하고 한 주기를 4096칸으로 나눕니다. 주기를 정확히 20 ms로 가정해도 한 칸이 약 4.88 µs이므로 TIM3에 쓴 1480을 그대로 복사할 수 없습니다. 1480 × 4096 ÷ 20000을 반올림한 303칸이 대응합니다. 실제 주기는 핀에서 다시 잽니다.

## 정리

카메라가 비뚤어졌다면 먼저 중립 명령이 핀에서 몇 µs인지 봅니다. 폭이 맞으면 중앙을 맞춘 뒤 좌우를 따로 보정합니다. 천천히 움직일 때는 펌웨어가 값을 몇 번 썼는지보다 핀에 서로 다른 폭의 펄스가 몇 번 나갔는지가 중요합니다.

다음 편 [5-05 Character LCD](/blog/embedded/modern-recipes/part5-05-character-lcd)에서는 HD44780이 데이터를 받아들이는 순간에 맞춰 GPIO를 바꿉니다.

## 관련 항목

- [5-01 PWM 출력](/blog/embedded/modern-recipes/part5-01-pwm-output)에서 주기 중간에 비교값을 바꿀 때 펄스가 잘리는 조건을 확인할 수 있습니다.
- [5-02 DC 모터](/blog/embedded/modern-recipes/part5-02-dc-motor)는 엔코더로 속도를 재서 MCU가 듀티 비를 조절합니다.
- [5-03 스테퍼 모터](/blog/embedded/modern-recipes/part5-03-stepper-motor)는 펄스 수가 맞아도 축이 목표에 못 미치는 경우를 다룹니다.
- [ESP32-C3의 LEDC](/blog/embedded/riscv/esp32-c3-mastering/chapter04-gpio-ledc-pwm)는 같은 20 ms를 14비트로 나눌 때 펄스 폭을 카운트로 바꾸는 예입니다.
