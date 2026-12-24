---
title: "스테퍼 모터 제어 — Full Step·Half Step·Microstepping"
slug: "embedded/modern-recipes/part5-03-stepper-motor"
date: 2026-04-14T09:51:00
description: "빨리 돌리면 웅 소리만 내고 위치를 잃는 스테퍼 모터를 위해, 시작 속도와 가속도를 계산하고 STM32F407 타이머로 펄스를 빠뜨리지 않고 내보냅니다."
series: "Modern Embedded Recipes"
seriesOrder: 51
tags: [recipes, peripheral, motor, stepper]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **"낮은 속도에서 시작해 가속하고, 펄스는 타이머가 내고, 센 개수도 타이머에게서 읽습니다."**

## 어떤 상황에서 쓰나

스테퍼 모터를 천천히 돌릴 때는 잘 되다가, 속도를 올리면 웅 소리만 내고 돌지 않습니다. 또는 돌기는 하는데 여러 번 왕복하고 나면 위치가 어긋나 있습니다. 펌웨어의 카운터는 보낸 펄스 수와 정확히 맞습니다.

스테퍼 모터는 보낸 펄스 수로 위치를 압니다. encoder가 없으므로 펄스와 회전자가 어긋나도 펌웨어는 모릅니다. 어긋나는 길은 두 가지입니다.

1. 펄스는 맞게 나갔는데 회전자가 따라가지 못합니다. 시작 속도, 가속도, 토크의 문제입니다.
2. 펌웨어가 센 수와 실제로 나간 펄스 수가 다릅니다. 타이머와 인터럽트의 문제입니다.

이 글은 두 가지를 차례로 다룹니다. 먼저 시작 속도와 가속도를 모터 데이터시트에서 계산하고, 그 값대로 펄스를 내는 드라이버를 STM32F407과 TI DRV8825용으로 만듭니다.

드라이버는 Cortex-M4용으로 빌드해 Renode에서 돌리고, `STEP` 핀의 상승 에지를 모두 기록했습니다. 그 기록을 PC의 회전자 모델에 넣어 따라오는지 봤습니다. Renode의 타이머와 회전자는 모두 제가 쓴 모델입니다. **실제 보드와 모터로는 실행하지 않았습니다.** 빠진 것은 [모델이 다루지 않는 것](#모델이-다루지-않는-것)에 적었습니다.

일단 한 바퀴 돌려 보려면 [배선과 안전](#배선과-안전)에서 전류 제한을 맞추고 [펄스를 내는 드라이버](#2-펄스를-내는-드라이버)의 첫 예제로 갑니다. 속도를 올릴 때 계산으로 돌아오면 됩니다.

## 핵심 개념

### 스텝과 마이크로스텝

2상 bipolar 스테퍼 모터에는 코일이 두 개 있습니다. 두 코일의 전류 방향을 차례로 바꾸면 자기장이 돌고, 회전자가 그 자기장을 따라갑니다. 한 코일씩 켜면 순서는 이렇습니다.

| 스텝 | 코일 A | 코일 B | 전기각 |
| --- | --- | --- | --- |
| 1 | + | 0 | 0° |
| 2 | 0 | + | 90° |
| 3 | − | 0 | 180° |
| 4 | 0 | − | 270° |

네 스텝이 지나면 전류가 처음 상태로 돌아옵니다. 한 바퀴가 200스텝(1.8°)인 모터라면 이 순서가 50번 되풀이되어야 한 바퀴입니다.

두 코일의 전류를 사인에 가깝게 나누면 스텝 사이의 위치에도 설 수 있습니다. 이것이 마이크로스텝입니다. DRV8825는 `MODE` 핀 세 개로 고릅니다.

| MODE2/1/0 | 스텝 | 한 바퀴의 펄스 (200스텝 모터) |
| --- | --- | --- |
| 000 | full step, 두 코일을 71 %씩 | 200 |
| 001 | 1/2 | 400 |
| 010 | 1/4 | 800 |
| 011 | 1/8 | 1600 |
| 100 | 1/16 | 3200 |
| 101, 110, 111 | 1/32 | 6400 |

DRV8825의 full step은 위의 한 코일씩 켜는 순서와 달리 두 코일을 함께 켭니다. 그래서 전기각 45°, 135°, 225°, 315°에 섭니다.

이 글에서 속도와 가속도는 full step으로 적습니다. 1/8 스텝이라면 펄스 수는 그 8배입니다.

### 위치를 잃을 때는 네 스텝씩 잃습니다

회전자를 당기는 토크는 자기장과 회전자의 차이에 따라 사인 모양으로 바뀝니다. 한 스텝 뒤처졌을 때 가장 세고, 두 스텝 뒤처지면 0이 되고, 더 뒤처지면 반대로 밉니다. 네 스텝 뒤처지면 처음과 같은 상태입니다. 그래서 회전자가 한 번 미끄러지면 네 스텝, 1.8° 모터라면 7.2°를 잃고 그 자리에서 다시 맞물립니다([Labriola](https://www.machinedesign.com/motors-drives/article/21833271/why-openloop-steppers-lose-steps-and-how-to-solve-the-problem)).

이 성질은 원인을 가르는 데 쓸모가 있습니다. 어긋난 양이 네 스텝의 배수면 회전자가 미끄러진 것입니다. 한 스텝이나 1/8 스텝처럼 작게 어긋나면 펄스 수부터 의심합니다.

### 바로 빨리 시작하면 안 되는 까닭

자기장은 펄스가 나가는 순간 그 속도로 돌지만, 회전자는 멈춘 상태에서 관성을 이기고 속도를 올려야 합니다. 두 스텝 넘게 뒤처지기 전에 자기장의 속도를 따라잡지 못하면 미끄러집니다. 그 뒤로는 토크의 방향이 계속 뒤집혀 회전자가 제대로 나아가지 못합니다.

![모델에서 계산한 첫 40 ms. 바로 1500 step/s로 시작하면 보낸 스텝은 60까지 늘지만 회전자는 23에 머물고, 400 step/s에서 시작해 가속하면 두 선이 겹친다](/images/blog/modern-recipes/diagrams/part5-03-start-vs-ramp.svg)

점선이 보낸 스텝, 실선이 회전자이고 세로축은 full step입니다. 뒤에 나오는 회전자 모델에 토크는 데이터시트의 절반, 감쇠는 0.05를 넣어 계산했습니다. TI의 [SLVA488](https://www.ti.com/lit/pdf/slva488)도 같은 규칙을 적습니다. 모터마다 멈춘 상태에서 시작할 수 있는 최고 속도가 있고, 그보다 빨리 돌리려면 그 아래에서 시작해 가속해야 합니다.

## 시작 속도와 가속도 정하기

예제의 모터는 NEMA 17 크기의 SY42STH38-1684A입니다. [데이터시트](https://www.pololu.com/file/0J714/SY42STH38-1684A.pdf)에 회전자 관성이 없어서, 크기와 정격이 같은 LDO 42STH38-1684의 [값](https://datasheet.sic-components.com/ldo-42sth-info-sheet-1-14325.pdf)을 빌렸습니다.

| 값 | 크기 | 어디서 왔나 |
| --- | --- | --- |
| 정격 전류 | 1.68 A | 데이터시트 |
| 멈춰서 버티는 토크 | 0.36 N·m | 데이터시트 |
| 1500 step/s에서 낼 수 있는 토크 | 0.22 N·m | 그래프에서 눈으로 읽음 (24 V, half step 3000 pulse/s) |
| 회전자 관성 | 54 g·cm² | LDO의 표 |
| 부하 관성 | 162 g·cm² | 가정: 400 g을 반지름 6.37 mm 풀리로 끎 |
| 마찰 토크 | 0.03 N·m | 가정 |

벨트로 끄는 물체의 관성은 질량 × 반지름²입니다. 400 g × 0.637² cm² = 162 g·cm²이고, 회전자와 더하면 216 g·cm² = 2.16 × 10⁻⁵ kg·m²입니다.

### 시작 속도의 한계

회전자가 두 스텝 뒤처지기 전에 속도를 따라잡을 조건을 에너지로 풀면 다음 식이 나옵니다. T는 토크(N·m), J는 전체 관성(kg·m²)이고, 50은 한 바퀴에 들어 있는 전기각 회전 수입니다.

> 시작 속도의 한계 (step/s) = (4/π) × √(50 × T / J)

토크는 데이터시트의 절반을 넣습니다. 여유가 아니라 **실제로 나올 만한 값**입니다. 데이터시트의 0.36 N·m을 두 코일에 1.68 A씩 흘린 값으로 보면, 두 전류를 합친 크기는 1.68 × √2 = 2.38 A입니다. 뒤에서 드라이버를 1.2 A로 맞추면 마이크로스텝에서 합친 크기가 1.2 A이니 절반입니다. 토크가 전류에 비례한다는 가정도 들어 있습니다. 여유는 아래에서 속도를 낮춰 둡니다. T = 0.18, J = 2.16 × 10⁻⁵을 넣으면 822 step/s입니다.

이 식에는 마찰도, 스텝마다 생기는 흔들림도 없습니다. 그래서 실제 한계는 더 낮습니다. 얼마나 낮은지 보려고 관성, 토크, 감쇠를 바꾼 12가지 조건을 모델로 돌렸습니다. `inertia`는 전체 관성(g·cm²)으로 54는 회전자만, 216은 부하까지 더한 값입니다. `torque`는 데이터시트 토크의 몇 %를 쓰는지, `zeta`는 감쇠입니다. 감쇠가 클수록 회전자의 흔들림이 빨리 가라앉습니다. `bound`가 식의 값이고, `fails from`은 속도를 10 step/s씩 올리다가 처음으로 실패한 속도입니다.

```text
inertia torque zeta | bound | 1/8 step: fails from | full step: fails from
  54    100%  0.02  |  2325 |  1880 (0.81) |  1720
  54    100%  0.05  |  2325 |  1990 (0.86) |  1850
  54    100%  0.10  |  2325 |  2210 (0.95) |  2150
  54     50%  0.02  |  1644 |  1240 (0.75) |  1140
  54     50%  0.05  |  1644 |  1320 (0.80) |  1190
  54     50%  0.10  |  1644 |  1460 (0.89) |  1370
 216    100%  0.02  |  1162 |   990 (0.85) |   100
 216    100%  0.05  |  1162 |  1050 (0.90) |   980
 216    100%  0.10  |  1162 |  1160 (1.00) |  1130
 216     50%  0.02  |   822 |   660 (0.80) |   610
 216     50%  0.05  |   822 |   700 (0.85) |   630
 216     50%  0.10  |   822 |   770 (0.94) |   730
```

1/8 스텝에서는 식의 값의 75 ~ 100 %에서 처음 실패했습니다. 감쇠를 더 나쁘게 넣은 모델(`-DDRAG`로 빌드. 속도에 비례하는 저항이 움직이는 내내 걸림)에서는 62 %까지 내려갔습니다. 1/8 스텝으로 **식의 값의 절반 이하에서 시작하면** 두 모델의 모든 조건에서 괜찮았습니다. 단, 마찰과 중력을 더한 토크가 작을 때의 이야기입니다. 표의 조건에서 이 값은 쓰는 토크의 8 ~ 17 %입니다. 40 %로 올리면 51 %에서, 50 %로 올리면 41 %에서 실패하는 조건이 나왔고, `-DDRAG`에서는 40 %에도 40 %까지 내려갔습니다. 세로축처럼 부하가 늘 당기는 기계는 그 토크를 T에서 먼저 빼고, 절반보다 더 낮게 시작합니다.

예제는 822의 절반보다 조금 낮은 400 step/s로 정합니다.

표에서 100 step/s부터 실패한 full step 한 칸도 볼 만합니다. full step으로 돌리면 스텝마다 회전자가 흔들리고, 그 흔들림과 펄스가 박자를 맞추면 느린 속도에서도 미끄러집니다. 이것이 공진입니다. Labriola는 흔히 150 ~ 500 step/s 근처에서 생긴다고 적습니다. **더 천천히 돌렸는데 오히려 나빠진다면** 속도를 더 낮추지 말고 마이크로스텝을 씁니다. 1/8 스텝에서는 이 실패가 나오지 않았습니다.

### 가속도의 한계

가속에 쓸 수 있는 토크는 최고 속도에서 낼 수 있는 토크에서 마찰을 뺀 값입니다.

> 가속도의 한계 (step/s²) = (T − 마찰) / J × (100/π)

최고 속도의 토크도 절반인 0.11로 잡고 마찰 0.03을 빼면 0.08 N·m이고, 한계는 약 118,000 step/s²입니다. 모델로 400에서 1500 step/s까지 가속해 보면 처음 실패하는 값은 이렇습니다.

```text
torque zeta | bound | acceleration that fails first (full step/s^2)
100%  0.02 | 279995 | 240000
100%  0.05 | 279995 | 265000
100%  0.10 | 279995 | 325000
 50%  0.02 | 117893 | 75000
 50%  0.05 | 117893 | 80000
 50%  0.10 | 117893 | 95000
```

토크가 절반일 때는 식의 64 ~ 81 %에서 처음 실패했습니다. 식의 절반은 넘지 말아야 할 값일 뿐, 안전한 값이 아닙니다. 앞의 더 나쁜 모델(`-DDRAG`)에서는 토크 절반, 감쇠 0.05일 때 30,000 step/s²에서 이미 실패했습니다. 속도에 비례하는 저항이 최고 속도에서 토크의 절반 넘게 써 버렸기 때문입니다. 감쇠 0.10이면 그 저항이 토크보다 커서, 가속도와 상관없이 1500 step/s에 이르지 못합니다. 아래에서 고르는 20,000 step/s²도 이 조건에서는 실패합니다. 이때는 최고 속도를 낮춰야 합니다.

예제는 20,000 step/s²를 씁니다. 그래도 55 ms면 1500 step/s에 이르므로, 더 급하게 올려서 얻는 것이 거의 없습니다.

| 정한 값 | full step으로 | 1/8 스텝의 펄스로 |
| --- | --- | --- |
| 시작 속도 | 400 step/s | 3200 pulse/s |
| 최고 속도 | 1500 step/s (450 rpm) | 12000 pulse/s |
| 가속도 | 20,000 step/s² | 160,000 pulse/s² |

이 값은 출발점입니다. 실제 기계에서는 부하를 가장 무겁게 걸고, 최고 속도와 가속도를 각각 올려 실패하는 값을 찾은 뒤 그보다 충분히 낮게 씁니다.

## 배선과 안전

| MCU | DRV8825 | 하는 일 |
| --- | --- | --- |
| PA6 (TIM3_CH1) | `STEP` | 상승 에지마다 한 (마이크로)스텝 |
| PA1 | `DIR` | 방향 |
| PA2 | `nENBL` | low이면 출력이 켜짐. 10 kΩ으로 3.3 V에 pull-up |
| PB0, PB1, PB2 | `MODE0`, `MODE1`, `MODE2` | 스텝 나누기 |
| 3.3 V | `nSLEEP`, `nRESET` | 둘 다 high여야 동작. 칩 안에서 pulldown |
| — | `AOUT1/2`, `BOUT1/2` | 모터 코일 |
| — | `VMA`, `VMB` | 모터 전원 8.2 ~ 45 V |
| GND | GND | MCU와 모터 전원의 GND를 잇는다 |

`nENBL`은 칩 안에서 pulldown(약 100 kΩ)이라, 그냥 두면 MCU가 리셋되어 있는 동안 출력이 켜집니다. 그래서 pull-up을 답니다.

모터 선 네 가닥은 두 가닥씩 한 코일입니다. 예제 모터는 검정과 초록이 한 코일, 빨강과 파랑이 다른 코일입니다. 한 코일을 `AOUT1`과 `AOUT2`에, 다른 코일을 `BOUT1`과 `BOUT2`에 잇습니다. 색을 모르면 드라이버에 잇기 전에 멀티미터로 저항을 잽니다. 같은 코일의 두 선은 몇 Ω이고(예제 모터는 1.65 Ω), 다른 코일끼리는 이어지지 않습니다.

모터를 잇기 전에 **전류 제한**부터 맞춥니다. 식은 `ICHOP = VREF / (5 × RISENSE)`입니다. `ICHOP`은 코일 전류의 한계, `RISENSE`는 드라이버가 전류를 재는 저항, `VREF`는 `AVREF`와 `BVREF` 핀에 거는 기준 전압입니다. 저항이 0.1 Ω인 보드에서 1.2 A로 맞추려면 `VREF`는 1.2 × 5 × 0.1 = 0.6 V입니다. 저항값은 그 보드의 회로도에서 읽습니다.

Pololu 보드라면 모터를 빼고 전원을 넣은 뒤, `ref` 지점과 GND 사이의 전압을 재면서 가변 저항을 돌립니다. 맞추면 전원을 끄고 모터를 잇습니다. 정격 전압이 2.8 V인 모터에 24 V를 거는 것은 이 제한이 있어서 괜찮습니다. 전압이 높아야 빠른 속도에서도 코일 전류가 제때 올라갑니다.

> ⚠️ **전원이 들어온 채로 모터 선을 뽑거나 꽂지 않습니다.** 드라이버가 망가질 수 있습니다([Pololu](https://www.pololu.com/product/2133)). 선이 헐거운 커넥터도 같은 일을 합니다. 선을 바꿀 때는 모터 전원을 끄고 전원 커패시터가 방전된 뒤에 합니다.

> ⚠️ **모터와 드라이버는 화상을 입을 만큼 뜨거워집니다.** 이 모터의 데이터시트는 정격 전류에서 온도가 80 °C까지 오를 수 있다고 적습니다. 주위 온도에 더해지는 값입니다. DRV8825의 2.5 A도 방열이 충분하고 24 V, 25 °C일 때의 값입니다. Pololu 보드는 방열판 없이 약 1.5 A까지입니다. 멈춰 있을 때도 전류는 흐릅니다.

> ⚠️ **처음 돌릴 때는 벨트나 나사를 떼고 축만 돌립니다.** 손과 옷을 멀리하고, 모터 전원을 바로 끊을 스위치를 손 닿는 곳에 둡니다. 전원을 끊거나 `nENBL`을 올리면 붙잡는 힘이 사라지므로, 세로축은 떨어지지 않게 받쳐 둡니다.

모터 전원 단자 가까이에는 47 µF 이상의 전해 커패시터를 답니다. 전원 선이 길면 전원을 꽂는 순간 전압이 튀어 45 V를 넘을 수 있다고 Pololu가 경고합니다.

## 코드 예제

### 1. 펄스 간격 계산

속도는 거리의 제곱근으로 올라갑니다. `v² = v₀² + 2 × 가속도 × 거리`이고, 거리의 단위가 펄스이므로 k번째 펄스의 속도를 바로 계산할 수 있습니다. 감속은 가속을 거꾸로 한 것이라, 시작과 끝 중 가까운 쪽에서 센 k를 쓰면 됩니다. 짧은 이동이라 최고 속도에 이르지 못해도 같은 식이 맞습니다.

```c title="stepper.h"
/* stepper.h */
#ifndef STEPPER_H
#define STEPPER_H
#include <stdbool.h>
#include <stdint.h>

#define TICK_HZ     10500000u            /* TIM3 counter: 84 MHz / 8 */
#define PULSE_TICKS 21u                  /* STEP high for 2.0 us (DRV8825 needs 1.9 us) */

typedef struct {
    uint32_t pulses;                     /* STEP pulses in this move */
    float start, cruise;                 /* pulse/s */
    float accel;                         /* pulse/s^2 */
} step_plan_t;

/* plan.c: no registers, so it also runs on a PC */
bool     plan_ok(const step_plan_t *p);
uint32_t plan_ticks(const step_plan_t *p, uint32_t i);   /* from pulse i to pulse i + 1 */

/* stepper.c */
void    stepper_init(void);
bool    stepper_start(const step_plan_t *p, int dir);    /* dir: +1 or -1 */
bool    stepper_busy(void);
int32_t stepper_position(void);          /* pulses sent so far, signed. Read it when not busy */
#endif
```

```c title="plan.c"
/* plan.c */
#include <math.h>
#include "stepper.h"

bool plan_ok(const step_plan_t *p) {
    return p->pulses >= 2 && p->accel > 0.0f
        && p->start >= 200.0f            /* below 161 the interval no longer fits 16 bits */
        && p->cruise >= p->start
        && p->cruise <= 50000.0f;        /* 20 us per pulse: room for the interrupt */
}

uint32_t plan_ticks(const step_plan_t *p, uint32_t i) {
    uint32_t to_end = p->pulses - 2 - i;             /* the last interval is pulses - 2 */
    uint32_t k = i < to_end ? i : to_end;            /* the way down mirrors the way up */
    float v = sqrtf(p->start * p->start + 2.0f * p->accel * (float)k);
    if (v > p->cruise) v = p->cruise;
    return (uint32_t)((float)TICK_HZ / v + 0.5f);
}
```

레지스터를 쓰지 않으므로 PC에서 먼저 확인합니다. 5바퀴(1000스텝, 8000펄스) 이동입니다.

```text
interval 0: 3281 ticks
interval 1: 3231 ticks
interval 2: 3183 ticks
interval 4000: 875 ticks
cruising intervals: 7163 of 7999
first pulse to last pulse: 707.147 ms
```

타이머를 1 MHz로 세지 않고 10.5 MHz로 센 것은 반올림 때문입니다. 1/32 스텝으로 1500 step/s를 내면 48000 pulse/s이고, 간격은 20.83 µs입니다. 1 MHz로 세면 21로 반올림되어 속도가 0.8 % 느려집니다. 10.5 MHz에서는 219 tick이고 오차가 0.1 %입니다. 반올림은 속도만 조금 바꿀 뿐 **펄스 수는 바꾸지 않으므로** 위치를 잃는 원인은 아닙니다.

대신 16비트 카운터에 들어가는 간격이 6.2 ms로 짧아집니다. 161 pulse/s보다 느린 속도는 낼 수 없어서 `plan_ok()`가 200 미만을 거절합니다.

### 2. 펄스를 내는 드라이버

드라이버가 지킬 시간은 DRV8825 데이터시트에 있습니다.

| 항목 | DRV8825 | A4988 (비교) |
| --- | --- | --- |
| `STEP` high, low 각각 | 1.9 µs 이상 | 1 µs 이상 |
| `DIR`·`MODE`를 바꾸고 `STEP`까지 | 650 ns 이상 | 200 ns 이상 |
| `STEP` 뒤에 `DIR`·`MODE`를 유지 | 650 ns 이상 | 200 ns 이상 |
| `nSLEEP`을 올리고 첫 `STEP`까지 | 1.7 ms 이상 | 1 ms 이상 |

펄스는 [5-01](/blog/embedded/modern-recipes/part5-01-pwm-output)의 PWM으로 만듭니다. 주기 하나가 펄스 하나이고, 주기가 시작할 때 `STEP`이 올라가 2 µs 뒤에 내려옵니다. 인터럽트는 **다음** 간격을 `ARR`에 적어 두기만 합니다. `ARPE`를 켰으므로 그 값은 다음 주기가 시작할 때 쓰입니다. 인터럽트가 조금 늦어도 나가는 펄스는 흔들리지 않습니다.

몇 번째 펄스인지는 TIM2가 셉니다. TIM3은 `STEP`을 올릴 때마다 신호(TRGO)를 내보내고, TIM2가 그 신호를 클록으로 씁니다. 인터럽트는 자기가 몇 번 불렸는지 세지 않고 TIM2를 읽습니다. 왜 이렇게 하는지는 [아래](#인터럽트가-늦으면-생기는-일)에서 확인합니다.

```c title="stepper.c"
/* stepper.c: STEP = PA6 (TIM3_CH1), DIR = PA1, nENBL = PA2 */
#include "gpio.h"                        /* 4-03 */
#include "stepper.h"

void delay_us_dwt(uint32_t us, uint32_t cpu_hz);     /* 4-06, after dwt_init() */

#ifndef COUNT_IN_HARDWARE
#define COUNT_IN_HARDWARE 1              /* 0: count interrupts instead, to see it go wrong */
#endif

static step_plan_t plan;
static volatile bool busy;
static volatile int32_t position;
static int direction;
#if !COUNT_IN_HARDWARE
static uint32_t interrupts;
#endif

void stepper_init(void) {
    RCC->AHB1ENR |= RCC_AHB1ENR_GPIOAEN;
    RCC->APB1ENR |= RCC_APB1ENR_TIM2EN | RCC_APB1ENR_TIM3EN;
    (void)RCC->APB1ENR;                              /* wait until the clocks are on */

    TIM3->PSC   = 84000000u / TICK_HZ - 1u;
    TIM3->ARR   = 0xFFFF;
    TIM3->CCR1  = 0;                                 /* no pulse yet */
    TIM3->CCMR1 = 6u << TIM_CCMR1_OC1M_Pos | TIM_CCMR1_OC1PE;   /* high while CNT < CCR1 */
    TIM3->CCER  = TIM_CCER_CC1E;
    TIM3->CR2   = 4u << TIM_CR2_MMS_Pos;             /* TRGO = OC1REF: one edge per pulse */
    TIM3->CR1   = TIM_CR1_ARPE | TIM_CR1_URS;        /* URS: UG raises no interrupt */
    TIM3->EGR   = TIM_EGR_UG;
    TIM3->DIER  = TIM_DIER_UIE;

    TIM2->SMCR  = 2u << TIM_SMCR_TS_Pos | 7u << TIM_SMCR_SMS_Pos;  /* clocked by TIM3 TRGO */
    TIM2->CR1   = TIM_CR1_CEN;

    gpio_write(GPIOA, 2, 1);                         /* outputs off while the pins change */
    gpio_init(GPIOA, 2, &(gpio_config_t){.mode = GPIO_MODE_OUTPUT});
    gpio_init(GPIOA, 1, &(gpio_config_t){.mode = GPIO_MODE_OUTPUT});
    gpio_init(GPIOA, 6, &(gpio_config_t){.mode = GPIO_MODE_AF, .af = 2});
    gpio_write(GPIOA, 2, 0);                         /* nENBL low: hold the motor */

    NVIC_SetPriority(TIM3_IRQn, 5);
    NVIC_EnableIRQ(TIM3_IRQn);
}

bool stepper_start(const step_plan_t *p, int dir) {
    if (busy || !plan_ok(p)) return false;
    plan = *p;
    direction = dir;
    busy = true;
    gpio_write(GPIOA, 1, dir < 0);
    delay_us_dwt(1, 168000000u);                     /* 4-06. DIR before STEP: 650 ns */

    TIM3->ARR  = plan_ticks(&plan, 0) - 1u;
    TIM3->CCR1 = PULSE_TICKS;
    TIM2->CNT  = 0;
    TIM3->EGR  = TIM_EGR_UG;                         /* load both: pulse 0 goes out here */
    TIM3->ARR  = plan_ticks(&plan, plan.pulses > 2) - 1u;       /* waits for pulse 1 */
#if !COUNT_IN_HARDWARE
    interrupts = 1;                                  /* pulse 0 */
#endif
    TIM3->CR1 |= TIM_CR1_CEN;
    return true;
}

void TIM3_IRQHandler(void) {
    if (!(TIM3->SR & TIM_SR_UIF)) return;            /* cleared below while already pending */
    TIM3->SR = ~TIM_SR_UIF;
    (void)TIM3->SR;                                  /* the clear has reached the timer */
    if (TIM3->CCR1 == 0) {                           /* one quiet interval has started */
        TIM3->CR1 &= ~TIM_CR1_CEN;                   /* stopped: the count stands still now */
        TIM3->SR = ~TIM_SR_UIF;                      /* an update may have come in just before */
        (void)TIM3->SR;
#if COUNT_IN_HARDWARE
        position += direction * (int32_t)TIM2->CNT;
#else
        position += direction * (int32_t)interrupts;
#endif
        busy = false;
        return;
    }
#if COUNT_IN_HARDWARE
    uint32_t sent = TIM2->CNT;                       /* pulses so far, with the one now going out */
#else
    uint32_t sent = ++interrupts;
#endif
    if (sent >= plan.pulses) {                       /* the last pulse, or past it */
        TIM3->CCR1 = 0;                              /* the next interval has no pulse */
        TIM3->SR = ~TIM_SR_UIF;                      /* wait for an update after this write */
        (void)TIM3->SR;
    } else {
        uint32_t next = sent;                        /* its interval starts at the next update */
        if (next > plan.pulses - 2u) next = plan.pulses - 2u;
        TIM3->ARR = plan_ticks(&plan, next) - 1u;
    }
}

bool stepper_busy(void) { return busy; }
int32_t stepper_position(void) { return position; }
```

`stepper_start()`에서 `UG`를 쓰는 순간 첫 펄스가 나갑니다. 마지막 펄스가 나간 인터럽트에서는 `CCR1`을 0으로 적어, 다음 주기에 펄스가 없게 합니다. 그 빈 주기가 시작하면 타이머를 끄고, **그다음에** TIM2를 읽어 위치에 더합니다. 마지막 펄스에서 바로 읽으면 틀릴 수 있습니다. 읽은 뒤 `CCR1`에 0을 쓰기 전에 주기가 바뀌면 펄스가 하나 더 나가는데, 이미 읽은 수에는 없습니다. 멈춘 뒤에는 수가 변하지 않습니다.

다음 이동의 `DIR`은 마지막 펄스에서 적어도 한 간격 떨어집니다.

처음에는 천천히 한 바퀴만 돌립니다. **벨트를 떼고, 전류 제한을 맞추고, 모터 전원 스위치에 손을 둔 채로** 실행합니다. 1/8 스텝에서 200 step/s이고 1초쯤 걸립니다.

```c
const step_plan_t first = {.pulses = 1600, .start = 1600, .cruise = 1600, .accel = 160000};

clock_init_168mhz();                     /* 4-04 */
dwt_init();                              /* 4-06 */
stepper_set_microstep(8);
stepper_init();
stepper_start(&first, +1);               /* one slow turn, no ramp */
while (stepper_busy()) {}
```

축이 한 바퀴 돌아 제자리에 서면 배선이 맞은 것입니다. 떨기만 하면 전원을 끄고 코일 짝과 전류 제한을 봅니다. 이 이동도 Renode에서 1600펄스가 나갔고, 회전자 모델은 200스텝을 따라왔습니다.

그다음에 앞에서 정한 속도로 5바퀴를 갔다가 돌아옵니다.

```c
const step_plan_t p = {.pulses = 8000, .start = 3200, .cruise = 12000, .accel = 160000};

int32_t home = stepper_position();
stepper_start(&p, +1);
while (stepper_busy()) {}
stepper_start(&p, -1);
while (stepper_busy()) {}
/* stepper_position() == home again */
```

`dwt_init()`은 [4-06](/blog/embedded/modern-recipes/part4-06-systick-timer), `gpio.h`는 [4-03](/blog/embedded/modern-recipes/part4-03-gpio-driver), 타이머를 84 MHz로 맞추는 `clock_init_168mhz()`는 [4-04](/blog/embedded/modern-recipes/part4-04-clock-setup)의 것입니다. `nSLEEP`을 GPIO로 제어한다면 올린 뒤 2 ms를 기다립니다. 이 드라이버는 TIM3, TIM2, PA1을 씁니다. 5-01과 5-04는 TIM3을, 5-02는 TIM2, TIM4, PA1을 쓰므로 한 보드에서 그대로 함께 쓸 수 없습니다. 함께 쓰려면 한쪽의 타이머와 핀을 새로 정하고, 펄스를 세는 타이머의 `TS`도 Table 99에서 새 짝에 맞게 고칩니다.

### 3. 마이크로스텝 고르기

```c title="microstep.c"
/* microstep.c: MODE0..2 = PB0..PB2, DRV8825 datasheet Table 1 */
#include <stdbool.h>
#include <stdint.h>
#include "gpio.h"

bool stepper_set_microstep(uint32_t div) {           /* 1, 2, 4, 8, 16 or 32 */
    uint32_t mode = 0;
    while (mode < 6u && (1u << mode) != div) mode++;
    if (mode == 6u) return false;
    RCC->AHB1ENR |= RCC_AHB1ENR_GPIOBEN;
    (void)RCC->AHB1ENR;
    for (uint32_t i = 0; i < 3u; i++) {
        gpio_write(GPIOB, i, (int)((mode >> i) & 1u));
        gpio_init(GPIOB, i, &(gpio_config_t){.mode = GPIO_MODE_OUTPUT});
    }
    return true;
}
```

모터가 멈췄을 때만 부릅니다. 이동 중에 바꾸면 펄스 하나의 크기가 달라져 카운터의 뜻이 바뀝니다. 잘게 나눌수록 부드럽지만 펄스는 그만큼 빨라집니다. 1/8 스텝이면 12000 pulse/s이던 속도가 1/32에서는 48000 pulse/s입니다.

## 측정 / 동작 확인

### 펄스가 맞게 나갔는지

Renode에서 위의 이동을 실행해 `STEP`의 상승 에지를 모두 기록했습니다. 펄스는 8000개, 폭은 2.0 µs, 가장 짧은 간격은 83.3 µs였습니다. 첫 펄스에서 마지막 펄스까지는 707.147 ms로, PC에서 계산한 707.147 ms와 같습니다.

### 회전자가 따라왔는지

기록한 에지를 회전자 모델에 넣었습니다. 드라이버와 펄스 수는 그대로 두고 시작 방법만 바꿨습니다. 토크는 데이터시트의 절반이고, 감쇠는 0.02, 0.05, 0.10으로 바꿨습니다.

| 시작 | 감쇠 | 보낸 스텝 | 회전자 | 잃은 스텝 |
| --- | --- | --- | --- | --- |
| 바로 1500 step/s | 0.02 | 1000 | 68 | 932 |
| 바로 1500 step/s | 0.05 | 1000 | 548 | 452 |
| 바로 1500 step/s | 0.10 | 1000 | 988 | 12 |
| 400 step/s에서 가속 | 0.02 | 1000 | 1000 | 0 |
| 400 step/s에서 가속 | 0.05 | 1000 | 1000 | 0 |
| 400 step/s에서 가속 | 0.10 | 1000 | 1000 | 0 |

펌웨어는 여섯 번 모두 8000펄스를 보냈다고 알고 있고, 실제로도 그만큼 나갔습니다. 그런데 바로 1500 step/s로 시작한 쪽은 세 번 모두 회전자가 뒤처졌습니다. 얼마나 잃는지는 감쇠에 따라 크게 달라지므로 숫자 자체는 의미가 없습니다. **"잃는다"는 결과가 같다는 점만** 읽습니다. 토크를 온전히 쓰면 감쇠가 가장 클 때 한 번은 따라왔습니다. 책상 위에서는 되던 것이 부하를 걸면 안 되는 상황입니다.

가속이 모든 것을 해결하지는 않습니다. 토크를 데이터시트의 30 %로 낮추면 감쇠 0.02와 0.05에서는 같은 가속으로도 미끄러졌습니다. 이때는 가속이 아니라 전류, 전압, 최고 속도를 봅니다.

### 인터럽트가 늦으면 생기는 일

이번에는 이동 중에 인터럽트를 잠시 막았습니다. 다른 인터럽트가 오래 걸리거나, critical section이 길거나, flash를 지우는([4-13](/blog/embedded/modern-recipes/part4-13-flash-programming)) 상황입니다. 세 가지 방식을 견줍니다.

- **핸들러가 펄스를 냄**: 인터럽트 핸들러가 GPIO를 올리고 내립니다. 간단해서 흔히 쓰는 방식입니다.
- **타이머 + 불린 횟수**: 타이머가 펄스를 내고, 핸들러가 불린 횟수를 셉니다. `COUNT_IN_HARDWARE`를 0으로 한 드라이버입니다.
- **타이머 + TIM2**: 타이머가 펄스를 내고 TIM2가 셉니다. 위의 드라이버입니다.

| 펄스와 개수 | 막은 때와 시간 | 펌웨어가 아는 펄스 | 실제 펄스 | 회전자가 잃은 스텝 |
| --- | --- | --- | --- | --- |
| 핸들러가 펄스를 냄 | 최고 속도, 200 µs | 8000 | 8000 | 0 |
| 핸들러가 펄스를 냄 | 최고 속도, 20 ms | 8000 | 8000 | 248 |
| 타이머 + 불린 횟수 | 최고 속도, 200 µs | 8000 | 8002 | 0 |
| 타이머 + 불린 횟수 | 최고 속도, 20 ms | 8000 | 8239 | 0 |
| 타이머 + TIM2 | 최고 속도, 200 µs | 8000 | 8000 | 0 |
| 타이머 + TIM2 | 최고 속도, 20 ms | 8000 | 8000 | 0 |
| 타이머 + TIM2 | 감속하는 중, 20 ms | 8004 | 8004 | −4 (지나침) |
| 타이머 + TIM2 | 감속하는 끝, 20 ms | 8058 | 8058 | 0 |

회전자는 토크 절반, 감쇠 0.05로 계산했습니다. 막기 시작한 때는 최고 속도가 300 ms, 감속하는 중이 680 ms, 감속하는 끝이 700 ms입니다.

- 핸들러가 펄스를 내면 막힌 동안 펄스가 끊깁니다. 200 µs면 간격이 272 µs로 벌어졌다가 다음 간격이 61 µs로 줄지만, 회전자는 관성으로 넘깁니다. 20 ms가 끊기면 회전자가 서고, 막힘이 풀리자마자 1500 step/s로 펄스가 쏟아져 미끄러집니다. 이동 중에 '바로 빨리 시작하기'를 한 셈입니다.
- 핸들러가 불린 횟수를 세면 카운터가 틀립니다. 200 µs 동안 주기는 두세 번 바뀌는데, 상태 비트(`UIF`)는 하나라 인터럽트가 한 번만 불립니다. 놓친 만큼 펄스가 더 나가고, **펌웨어는 그 사실을 모릅니다.** 200 µs에 2펄스면 0.45°입니다. 한 번은 눈에 띄지 않고, 왕복할수록 쌓입니다.
- TIM2가 세면 최고 속도로 도는 동안에는 20 ms가 막혀도 결과가 같습니다. 간격이 그대로 되풀이되기 때문입니다.

마지막 두 행은 이 드라이버의 약점입니다. 감속하는 동안 막히면 간격이 늘어나지 않고, 멈추라는 명령도 늦습니다. 700 ms에서 막히면 58펄스가 더 나갔습니다. 680 ms에서 막히면 4펄스만 더 나갔지만, 빠른 채로 달리다 갑자기 멈춘 탓에 회전자가 네 스텝을 더 지나쳤습니다. 펌웨어가 아는 8004는 나간 펄스 수로는 맞고 **회전자의 위치로는 틀립니다.**

그러니 `stepper_position()`이 요청한 값과 다르면 그 차이만큼 되돌리지 않습니다. 가속이나 감속이 계획대로 되지 않았다는 신호로 보고, 끝단 스위치까지 천천히 돌아가 **원점을 다시 잡습니다.** 수가 같다고 위치까지 맞는 것도 아닙니다. 출발하고 5 ms 뒤에 20 ms를 막으면 수는 8000으로 맞지만, 간격이 갑자기 짧아져 감쇠 0.02에서 900스텝을 잃었습니다. 인터럽트를 오래 막지 않는 것이 먼저입니다.

펄스 수 자체는 일부러 어긋나게 해 봤습니다. 네 펄스짜리 이동에서 인터럽트를 늦추는 시간을 주기가 바뀌는 앞뒤로 한 cycle씩 옮겨 가며 1200번, 핸들러의 문장 사이마다 CPU를 세워 87번 돌렸습니다. 모두 `stepper_position()`과 `STEP` 에지 수가 같았습니다. 제가 쓴 타이머 모델에서의 결과이고, 실제 칩의 신호 지연까지 확인한 것은 아닙니다.

이 드라이버를 쓸 때는 다음을 지킵니다.

- 가속하고 감속하는 동안에는 인터럽트를 한 간격보다 오래 막지 않습니다. 이 예제에서 가장 짧은 간격은 83 µs입니다.
- 이동 중에는 내부 flash를 지우지 않습니다. CPU가 멈춘 동안에도 모터는 계속 돌아, 기계의 끝에 부딪힐 수 있습니다.
- 멈춘 뒤 `stepper_position()`을 요청한 값과 비교하고, 다르면 원점을 다시 잡습니다.
- 부딪히면 위험한 기계의 끝단 스위치는 펌웨어에만 맡기지 않습니다. CPU를 거치지 않고 모터 전원이나 `nENBL`을 끊는 회로를 둡니다.

### 보드에서 볼 것

1. 모터 전원을 끄고 `STEP`과 `DIR`만 오실로스코프로 봅니다. high 폭이 1.9 µs 이상인지, `DIR`이 바뀌고 `STEP`이 오를 때까지 650 ns 이상인지 봅니다. 펄스 간격은 312 µs에서 83 µs까지 줄고, 그대로 이어지다가, 끝에서 다시 312 µs로 늘어나야 합니다.
2. 부하 없이 축에 표시를 하고, 5바퀴를 갔다가 돌아오기를 100번 되풀이합니다. 표시가 제자리인지 봅니다. 1/8 스텝에서 한 번에 1펄스씩 어긋나면 100번 뒤 22.5°입니다.
3. 부하를 걸고 다시 합니다. 끝단 스위치가 있으면 시작할 때와 끝날 때 스위치가 눌리는 위치를 펄스 수로 비교합니다.

## 자주 보는 함정

| 보이는 증상 | 먼저 볼 것 |
| --- | --- |
| 웅 소리만 내고 돌지 않음 | 시작 속도를 절반으로 낮춘다. 그래도 같으면 코일 짝이 바뀌었는지, 전류 제한이 너무 낮은지 본다 |
| 천천히 돌리면 떨고 빨리 돌리면 부드러움 | 공진. full step이면 1/8 스텝 이상으로 나눈다 |
| 가속은 되는데 최고 속도에서 멈춤 | 그 속도의 토크가 모자란다. 최고 속도를 낮추거나 모터 전압을 높인다 |
| 중간 속도에서만 떨다가 멈춤 | 전류 제어가 못 따라가 생기는 불안정(mid-range instability)일 수 있다. 그 속도를 빨리 지나가거나 피하고, 전압을 높인다 |
| 7.2°의 배수로 어긋남 | 회전자가 미끄러졌다. 가속도와 부하를 본다 |
| 1펄스씩 조금 어긋남 | 놓친 인터럽트, `DIR`을 바꾸고 바로 낸 `STEP`, 너무 짧은 펄스를 본다 |
| 멈출 때마다 조금 움직임 | 멈춘 뒤 `nENBL`을 올렸는지 본다. 코일 전류가 끊겨 붙잡는 힘이 없다 |

펄스 폭을 `for (volatile int i = 0; i < 5; i++);` 같은 빈 반복문으로 만들지 않습니다. 클록과 컴파일러에 따라 길이가 달라져 1.9 µs를 보장하지 못합니다.

## 모델이 다루지 않는 것

- 회전자 모델은 관성, 토크, 감쇠, 마찰만 계산합니다. 코일의 인덕턴스와 전류 제어, 벨트의 탄성, 중간 속도의 불안정은 없습니다. 그래서 계산이 맞아도 실제 모터는 그 속도에서 멈출 수 있습니다. 데이터시트의 토크 그래프로 대신했습니다.
- 감쇠 0.02 ~ 0.10은 데이터시트에 없는 가정입니다. 그래서 한 값이 아니라 여러 값에서 같은 결론이 나오는지를 봤습니다.
- 부하 관성은 회전자의 3배 한 가지와 부하가 없는 경우만 봤습니다. 부하가 훨씬 크면 식에 그 값을 넣고 다시 계산합니다.
- Renode의 타이머 모델은 RM0090을 읽고 이 드라이버가 쓰는 기능만 만들었습니다. 명령어 하나를 168 MHz의 한 cycle로 셉니다. TRGO가 TIM2에 닿는 데 걸리는 몇 클록은 넣지 않았고, 타이머를 켜기 전에 `UG`만으로 첫 펄스가 올라간다고 보았습니다. 보드에서 `stepper_position()`과 실제 펄스 수를 비교해야 합니다.
- 핀의 AF 번호가 틀려도 이 실험은 알아채지 못합니다. PA6의 TIM3_CH1은 AF2입니다(DS8626).

## 전체 코드로 재현하기

앞의 `stepper.h`, `plan.c`, `stepper.c`와 아래 파일을 새 폴더에 저장합니다. `gpio.h`와 `gpio.c`는 4-03, `link.ld`는 5-01의 '전체 코드로 재현하기'에 있습니다. Arm GNU Toolchain 14.2.Rel1과 [Renode 1.17.1](https://github.com/renode/renode/releases/tag/v1.17.1)이 `PATH`에 있어야 합니다.

```bash
git clone --depth 1 -b v6.1.0 https://github.com/ARM-software/CMSIS_6
git clone --depth 1 -b v2.6.10 https://github.com/STMicroelectronics/cmsis-device-f4
cc -O2 -o plan_test plan_test.c plan.c -lm && ./plan_test
cc -O2 -o start start.c -lm && ./start        # about a minute
cc -O2 -DDRAG -o start_drag start.c -lm && ./start_drag
cc -O2 -DFRICTION_SHARE=0.4 -o start_heavy start.c -lm && ./start_heavy    # read the first table only
cc -O2 -o motor motor.c -lm

sh run.sh stepper.c && ./motor steps.csv 8 0.5 0.05
sh run.sh stepper.c -DMASK_US=20000
sh run.sh stepper.c -DMASK_US=20000 -DMASK_AT_MS=680 && ./motor steps.csv 8 0.5 0.05
sh run.sh stepper.c -DMASK_US=20000 -DMASK_AT_MS=700
sh run.sh stepper.c -DMASK_US=200 -DCOUNT_IN_HARDWARE=0
sh run.sh old.c -DMASK_US=20000 && ./motor steps.csv 8 0.5 0.05
sh run.sh stepper.c '-DMOVE={.pulses=8000,.start=12000,.cruise=12000,.accel=160000}'
sh run.sh stepper.c '-DMOVE={.pulses=1600,.start=1600,.cruise=1600,.accel=160000}'
```

`run.sh`는 펌웨어가 아는 펄스 수를 출력하고, 실제로 나간 에지를 `steps.csv`에 한 줄씩 적습니다. `wc -l steps.csv`가 실제 펄스 수입니다.

<details>
<summary>PC에서 도는 파일: plan_test.c, rotor.h, motor.c, start.c</summary>

```c title="plan_test.c"
/* plan_test.c: print the plan of one move on the PC */
#include <stdio.h>
#include "stepper.h"

int main(void) {
    const step_plan_t p = {.pulses = 8000, .start = 3200, .cruise = 12000, .accel = 160000};
    uint64_t total = 0;
    uint32_t cruising = 0;
    if (!plan_ok(&p)) return 1;
    for (uint32_t i = 0; i + 1 < p.pulses; i++) {
        uint32_t ticks = plan_ticks(&p, i);
        if (ticks != plan_ticks(&p, p.pulses - 2 - i)) return 1;     /* not symmetric */
        if (ticks == plan_ticks(&p, p.pulses / 2)) cruising++;
        if (i < 3 || i == p.pulses / 2) printf("interval %u: %u ticks\n", (unsigned)i, (unsigned)ticks);
        total += ticks;
    }
    printf("cruising intervals: %u of %u\n", (unsigned)cruising, (unsigned)(p.pulses - 1));
    printf("first pulse to last pulse: %.3f ms\n", total * 1000.0 / TICK_HZ);
    return 0;
}
```

```c title="rotor.h"
/* rotor.h: rotor of a 1.8 degree stepper pulled along by the field. A model, not a measurement. */
#include <math.h>
#define PI 3.14159265358979
#define DT 2e-6                                      /* s */

typedef struct {
    double torque;                                   /* share of the datasheet torque we count on */
    double inertia;                                  /* rotor + load, kg m^2 */
    double friction;                                 /* N m at the shaft */
    double zeta;                                     /* damping ratio of small swings */
    double angle, speed;                             /* rad, rad/s */
} rotor_t;

/* pull-out torque read off the SY42STH38-1684A graph (half step, 24 V, 1.68 A), in N m */
static double pull_out(double full_steps_per_s) {
    static const double pps[] = {200, 500, 700, 900, 1200, 1800, 2400, 3000, 4000, 5000};
    static const double ncm[] = {26, 29, 30, 28, 24, 24, 22.5, 22, 19.5, 18.5};
    double f = 2 * full_steps_per_s;
    if (f < pps[0]) return 0.36;                     /* holding torque */
    for (int i = 1; i < 10; i++)
        if (f < pps[i])
            return 0.01 * (ncm[i-1] + (ncm[i] - ncm[i-1]) * (f - pps[i-1]) / (pps[i] - pps[i-1]));
    return 0.185;
}

static double full_steps(const rotor_t *r) { return r->angle * 100 / PI; }

/* field: commanded position (full steps). rate: its speed (full steps/s).
 * The damper resists swings around the field speed; steady losses are already in pull_out(). */
static void rotor_step(rotor_t *r, double field, double rate) {
#ifdef DRAG                                          /* harsher: resists all motion */
    rate = 0;
#endif
    double pull = r->torque * pull_out(fabs(r->speed) * 100 / PI)
                * sin((field - full_steps(r)) * PI / 2);          /* repeats every 4 full steps */
    double damp = 2 * r->zeta * sqrt(50 * 0.36 * r->torque * r->inertia)
                * (r->speed - rate * PI / 100);
    double rub = r->speed > 1e-3 ? r->friction : r->speed < -1e-3 ? -r->friction : 0;
    r->speed += (pull - damp - rub) / r->inertia * DT;
    r->angle += r->speed * DT;
}
```

```c title="motor.c"
/* motor.c: does the rotor follow the STEP edges in steps.csv?
 *   ./motor steps.csv <pulses per full step> <torque share> <damping ratio> */
#include <stdio.h>
#include <stdlib.h>
#include "rotor.h"

int main(int argc, char **argv) {
    FILE *f = argc == 5 ? fopen(argv[1], "r") : NULL;
    double edge, high, zero, last, rate = 0, t = 0, end = 1e9;
    long pulses = 0;
    if (!f || fscanf(f, "%lf,%lf", &edge, &high) != 2) return 2;
    zero = edge;
    double micro = atof(argv[2]);
    rotor_t r = {.torque = atof(argv[3]), .inertia = 216e-7, .friction = 0.03, .zeta = atof(argv[4])};
    for (; t < end; t += DT) {
        while (edge >= 0 && t >= (edge - zero) * 1e-9) {
            pulses++;
            last = edge;
            if (fscanf(f, "%lf,%lf", &edge, &high) != 2) { edge = -1; end = t + 0.5; }
            rate = edge < 0 ? 0 : 1e9 / (edge - last) / micro;
        }
        rotor_step(&r, pulses / micro, rate);
    }
    printf("%ld pulses = %.2f full steps, rotor at %.2f, slipped %.0f\n", pulses, pulses / micro,
           full_steps(&r), 4 * round((pulses / micro - full_steps(&r)) / 4) + 0.0);
    return 0;
}
```

```c title="start.c"
/* start.c: from standstill, at which constant step rates does the rotor lock on? */
#include <stdio.h>
#include "rotor.h"
#ifdef FRICTION_SHARE                                /* friction as a share of the torque in use */
#define FRICTION(share) (FRICTION_SHARE * 0.36 * (share))
#else
#define FRICTION(share) 0.03                         /* N m */
#endif

static int follows(rotor_t r, double rate, int micro) {      /* rate: full steps per second */
    double t = 0, end = 200 / rate;
    for (; t < end + 0.4; t += DT) {
        double field = floor((t < end ? t : end) * rate * micro) / micro;
        rotor_step(&r, field, t < end ? rate : 0);
    }
    return fabs(200 - full_steps(&r)) < 2;
}

/* 1/8 step, 1000 full steps, 400 -> 1500 step/s. Same arithmetic as plan.c. */
static int climbs(rotor_t r, double accel) {
    const int pulses = 8000;
    double t = 0, next = 0, v = 0, end = 1e9;
    for (int sent = 0; t < end; t += DT) {
        while (sent < pulses && t >= next) {
            int k = sent < pulses - 2 - sent ? sent : pulses - 2 - sent;
            v = sqrt(3200.0 * 3200.0 + 2 * accel * 8 * (k > 0 ? k : 0));
            if (v > 12000) v = 12000;
            next += 1 / v;
            if (++sent == pulses) { end = t + 0.4; v = 0; }
        }
        rotor_step(&r, sent / 8.0, v / 8);
    }
    return fabs(1000 - full_steps(&r)) < 2;
}

int main(void) {
    puts("inertia torque zeta | bound | 1/8 step: fails from | full step: fails from");
    for (int j = 0; j < 2; j++)
        for (int k = 0; k < 2; k++)
            for (int z = 0; z < 3; z++) {
                rotor_t r = {.torque = k ? 0.5 : 1.0, .inertia = j ? 216e-7 : 54e-7,
                             .friction = FRICTION(k ? 0.5 : 1.0),
                             .zeta = (double[]){0.02, 0.05, 0.10}[z]};
                double bound = 4 / PI * sqrt(50 * 0.36 * r.torque / r.inertia);
                int first[2] = {0, 0};
                for (int m = 0; m < 2; m++)
                    for (int rate = 40; !first[m]; rate += 10)
                        if (!follows(r, rate, m ? 1 : 8)) first[m] = rate;
                printf("%4.0f    %3.0f%%  %.2f  | %5.0f | %5d (%.2f) | %5d\n", r.inertia * 1e7,
                       r.torque * 100, r.zeta, bound, first[0], first[0] / bound, first[1]);
            }
    puts("torque zeta | bound | acceleration that fails first (full step/s^2)");
    for (int k = 0; k < 2; k++)
        for (int z = 0; z < 3; z++) {
            rotor_t r = {.torque = k ? 0.5 : 1.0, .inertia = 216e-7, .friction = 0.03,
                         .zeta = (double[]){0.02, 0.05, 0.10}[z]};
            int a = 20000;
            while (climbs(r, a)) a += 5000;
            printf("%3.0f%%  %.2f | %6.0f | %d\n", r.torque * 100, r.zeta,
                   (0.22 * r.torque - r.friction) / r.inertia * 100 / PI, a);
        }
    return 0;
}
```

</details>

<details>
<summary>Cortex-M4에서 도는 파일: main.c, old.c, board.h, board.c</summary>

```c title="main.c"
/* main.c: one move of 1000 full steps at 1/8 step, with the interrupts masked once */
#include "board.h"
#include "stepper.h"

#ifndef MOVE
#define MOVE {.pulses = 8000, .start = 3200, .cruise = 12000, .accel = 160000}
#endif
#ifndef MASK_US
#define MASK_US 0                        /* how long the interrupts stay masked */
#endif
#ifndef MASK_AT_MS
#define MASK_AT_MS 300                   /* 300 ms: cruising */
#endif
void delay_us_dwt(uint32_t us, uint32_t cpu_hz);

int main(void) {
    static const step_plan_t move = MOVE;
    stepper_init();
    if (!stepper_start(&move, +1)) { pr("plan refused\n"); return 0; }
    delay_us_dwt(MASK_AT_MS * 1000u, 168000000u);
    __disable_irq();
    delay_us_dwt(MASK_US, 168000000u);
    __enable_irq();
    while (stepper_busy()) {}
    pr("asked %u, firmware says %d\n", (unsigned)move.pulses, (int)stepper_position());
    return 0;
}
```

```c title="old.c"
/* old.c: the same plan, but the interrupt makes the pulse itself (STEP = PA0) */
#include "gpio.h"
#include "stepper.h"

void delay_us_dwt(uint32_t us, uint32_t cpu_hz);
static step_plan_t plan;
static volatile uint32_t sent;
static volatile bool busy;

void stepper_init(void) {
    gpio_init(GPIOA, 0, &(gpio_config_t){.mode = GPIO_MODE_OUTPUT});
    TIM3->PSC  = 84000000u / TICK_HZ - 1u;
    TIM3->CR1  = TIM_CR1_URS;                        /* no ARPE */
    TIM3->DIER = TIM_DIER_UIE;
    NVIC_EnableIRQ(TIM3_IRQn);
}

bool stepper_start(const step_plan_t *p, int dir) {
    (void)dir;
    plan = *p; sent = 0; busy = true;
    TIM3->ARR  = plan_ticks(&plan, 0) - 1u;
    TIM3->EGR  = TIM_EGR_UG;
    TIM3->CR1 |= TIM_CR1_CEN;
    return true;
}

void TIM3_IRQHandler(void) {
    TIM3->SR = ~TIM_SR_UIF;
    if (sent == plan.pulses) { TIM3->CR1 &= ~TIM_CR1_CEN; busy = false; return; }
    gpio_write(GPIOA, 0, 1);
    delay_us_dwt(2, 168000000u);
    gpio_write(GPIOA, 0, 0);
    if (sent + 1u < plan.pulses) TIM3->ARR = plan_ticks(&plan, sent) - 1u;
    sent++;
}
bool stepper_busy(void) { return busy; }
int32_t stepper_position(void) { return (int32_t)sent; }
```

```c title="board.h"
/* board.h */
#ifndef BOARD_H
#define BOARD_H
#include <stdint.h>
#include "stm32f4xx.h"
void pr(const char *fmt, ...);
#endif
```

```c title="board.c"
/* board.c: startup and helpers for the Renode machine */
#include <stdarg.h>
#include <stdio.h>
#include "board.h"

extern uint32_t _sdata, _edata, _sidata, _sbss, _ebss, _estack;
int main(void);
void TIM3_IRQHandler(void);
static void fault(void) { for (;;) {} }

void Reset_Handler(void) {
    SCB->CPACR |= 0xFu << 20;            /* FPU on */
    __DSB(); __ISB();
    uint32_t *src = &_sidata;
    for (uint32_t *p = &_sdata; p < &_edata; p++) *p = *src++;
    for (uint32_t *p = &_sbss; p < &_ebss; p++) *p = 0;
    CoreDebug->DEMCR |= CoreDebug_DEMCR_TRCENA_Msk;      /* dwt_init() of 4-06 */
    DWT->CYCCNT = 0;
    DWT->CTRL |= DWT_CTRL_CYCCNTENA_Msk;
    main();
    for (;;) __WFI();
}
__attribute__((section(".vectors"), used))
const void *const vectors[16 + 30] = {
    &_estack, Reset_Handler, fault, fault, fault, fault, fault,
    [16 + TIM3_IRQn] = TIM3_IRQHandler,
};

void delay_us_dwt(uint32_t us, uint32_t cpu_hz) {        /* 4-06 */
    uint32_t start = DWT->CYCCNT, cycles = us * (cpu_hz / 1000000u);
    while (DWT->CYCCNT - start < cycles) {}
}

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
```

</details>

<details>
<summary>실행과 타이머 모델: run.sh, run.resc, f407.repl, StepTim.cs</summary>

```bash title="run.sh"
# sh run.sh stepper.c [-DMASK_US=200 ...]     Cortex-M4 build + Renode run
set -e
drv=$1; shift
arm-none-eabi-gcc -std=c11 -mcpu=cortex-m4 -mthumb -mfpu=fpv4-sp-d16 -mfloat-abi=hard -O2 -g \
  -Wall -Wextra -ffreestanding -fno-math-errno -ffunction-sections -DSTM32F407xx "$@" \
  -Icmsis-device-f4/Include -ICMSIS_6/CMSIS/Core/Include \
  -nostartfiles --specs=nano.specs --specs=nosys.specs -Wl,--gc-sections,--no-warn-rwx-segments \
  -T link.ld board.c main.c plan.c "$drv" gpio.c -lm -o lab.elf
rm -f out.txt steps.csv
renode --config renode.cfg --plain --disable-gui --console run.resc < /dev/null > renode.log 2>&1
cat out.txt
```

```text title="run.resc"
include @StepTim.cs
mach create "f407"
machine LoadPlatformDescription @f407.repl
sysbus.usart2 CreateFileBackend $CWD/out.txt true
sysbus.tim3 SaveTo $CWD/steps.csv
sysbus LoadELF @lab.elf
emulation RunFor "1.2"
quit
```

```text title="f407.repl"
nvic: IRQControllers.NVIC @ sysbus 0xE000E000
    priorityMask: 0xF0
    systickFrequency: 168000000
    IRQ -> cpu@0

cpu: CPU.CortexM @ sysbus
    cpuType: "cortex-m4f"
    PerformanceInMips: 168
    nvic: nvic

dwt: Miscellaneous.DWT @ sysbus 0xE0001000
    frequency: 168000000

flash: Memory.MappedMemory @ sysbus 0x08000000
    size: 0x100000

sram: Memory.MappedMemory @ sysbus 0x20000000
    size: 0x20000

rcc: Memory.MappedMemory @ sysbus 0x40023800       // storage only
    size: 0x400

gpioa: GPIOPort.STM32_GPIOPort @ sysbus <0x40020000, +0x400>
    0 -> tim3@0

usart2: UART.STM32_UART @ sysbus <0x40004400, +0x100>
    -> nvic@38

tim3: Timers.StepTim @ sysbus 0x40000400
    IRQ -> nvic@29
    Trgo -> tim2@0

tim2: Timers.CountTim @ sysbus 0x40000000
```

```csharp title="StepTim.cs"
// TIM3 and TIM2 of the STM32F407 for Renode 1.17.1, only what stepper.c and old.c use.
// Written from RM0090 Rev 23 chapter 18: up-counting, PSC/ARR/CCR1 preload, UG, URS, UIF,
// PWM mode 1 on CH1, TRGO on update, TIM2 in external clock mode 1.
// Every rising edge of STEP is written to steps.csv: time in ns, high time in ns.
using System;
using System.IO;
using Antmicro.Renode.Core;
using Antmicro.Renode.Peripherals.Bus;
using Antmicro.Renode.Peripherals.CPU;
using Antmicro.Renode.Time;

namespace Antmicro.Renode.Peripherals.Timers
{
    public class StepTim : IDoubleWordPeripheral, IKnownSize, IGPIOReceiver
    {
        public StepTim(IMachine machine)
        {
            bus = machine.GetSystemBus(this);
            IRQ = new GPIO(); Trgo = new GPIO();
            timer = new LimitTimer(machine.ClockSource, 84000000, this, "count", 1, Direction.Ascending,
                                   false, WorkMode.Periodic, true, true);
            timer.LimitReached += Update;
            Reset();
        }

        public GPIO IRQ { get; }
        public GPIO Trgo { get; }
        public long Size => 0x400;
        public void SaveTo(string path) { log = new StreamWriter(path) { AutoFlush = true }; }

        public void Reset()
        {
            Array.Clear(reg, 0, reg.Length);
            reg[Arr] = arr = 0xFFFF;
            psc = ccr = 0; start = 0; running = false;
            timer.Enabled = false; IRQ.Unset();
        }

        public uint ReadDoubleWord(long offset)
        {
            Sync();
            if(offset == 0x24) return Counter();
            return offset < 0x50 ? reg[offset / 4] : 0;
        }

        public void WriteDoubleWord(long offset, uint value)
        {
            Sync();
            if(offset >= 0x50) return;
            if(offset == 0x14) { if((value & 1) != 0) Generate(); return; }
            if(offset == 0x10) { reg[Sr] &= value; Line(); return; }
            reg[offset / 4] = value;
            if(offset == 0x00) Run((value & 1) != 0);
            if(offset == 0x2C && (reg[Cr1] & 0x80) == 0) LiveArr(value);
            if(offset == 0x34 && (reg[Ccmr1] & 8) == 0) ccr = value;
            Line();
        }

        public void OnGPIO(int number, bool level)      // STEP made with a GPIO write
        {
            if(log == null) return;
            Sync();
            var now = Now();
            if(level) rise = now;
            else log.WriteLine($"{rise * 1000 / 84},{(now - rise) * 1000 / 84}");
        }

        private void Run(bool on)
        {
            if(on == running) return;
            running = on;
            if(on) { start = Now(); Expect(start + Period()); }
            else timer.Enabled = false;
        }

        private void Expect(ulong at)                   // next update event, in 84 MHz clocks
        {
            due = at;
            timer.Enabled = false;
            timer.Value = 0;
            timer.Limit = due - Math.Min(Now(), due - 1);
            timer.Enabled = true;
        }

        private void Update()                           // the counter passed ARR
        {
            start = due;
            Load();
            Expect(start + Period());
            reg[Sr] |= 1; Line();
            Trigger(); Pulse(start);
        }

        private void Generate()                         // EGR.UG
        {
            Load();
            if(running) { start = Now(); Expect(start + Period()); }
            if((reg[Cr1] & 4) == 0) { reg[Sr] |= 1; Line(); }
            Trigger(); Pulse(Now());
        }

        private void LiveArr(uint value)                // ARPE = 0: compared at once
        {
            arr = value;
            if(!running) return;
            if(Counter() <= arr) { Expect(start + Period()); return; }
            // CNT is past ARR: it runs to 0xFFFF, restarts at 0 and only then meets ARR
            start += 65536ul * (psc + 1);
            Pulse(start);
            Expect(start + Period());
        }

        private ulong Period() => (arr + 1ul) * (psc + 1);
        private uint Counter() => running && Now() > start ? (uint)((Now() - start) / (psc + 1)) & 0xFFFF : 0;
        private void Load() { psc = reg[Psc]; arr = reg[Arr]; ccr = reg[Ccr1]; }
        private void Line() { IRQ.Set((reg[Sr] & reg[Dier] & 1) != 0); }
        private void Trigger() { if(((reg[Cr2] >> 4) & 7) == 2) { Trgo.Set(); Trgo.Unset(); } }

        private void Pulse(ulong at)                    // CNT = 0: OC1 goes high for CCR1 ticks
        {
            if(ccr == 0 || (reg[Ccer] & 1) == 0 || ((reg[Ccmr1] >> 4) & 7) != 6) return;
            if(((reg[Cr2] >> 4) & 7) == 4) { Trgo.Set(); Trgo.Unset(); }
            log.WriteLine($"{at * 1000 / 84},{(ulong)ccr * (psc + 1) * 1000 / 84}");
        }

        private void Sync() { if(bus.TryGetCurrentCPU(out var c)) ((TranslationCPU)c).SyncTime(); }
        private ulong Now()
        {
            if(!bus.TryGetCurrentCPU(out var c)) return start;
            return ((TranslationCPU)c).ExecutedInstructions / 2;
        }

        private const int Cr1 = 0, Cr2 = 1, Dier = 3, Sr = 4, Ccmr1 = 6, Ccer = 8, Psc = 10, Arr = 11, Ccr1 = 13;
        private readonly IBusController bus;
        private readonly LimitTimer timer;
        private StreamWriter log;
        private readonly uint[] reg = new uint[20];
        private uint psc, arr, ccr;
        private ulong start, due, rise;
        private bool running;
    }

    public class CountTim : IDoubleWordPeripheral, IKnownSize, IGPIOReceiver   // TIM2
    {
        public long Size => 0x400;
        public void Reset() { smcr = cr1 = cnt = 0; }
        public uint ReadDoubleWord(long offset) => offset == 0x24 ? cnt : offset == 8 ? smcr : offset == 0 ? cr1 : 0;
        public void WriteDoubleWord(long offset, uint value)
        {
            if(offset == 0x24) cnt = value; else if(offset == 8) smcr = value; else if(offset == 0) cr1 = value;
        }
        public void OnGPIO(int number, bool level)      // ITR2 = TIM3 TRGO (RM0090 Table 99)
        {
            if(level && (cr1 & 1) != 0 && (smcr & 7) == 7 && ((smcr >> 4) & 7) == 2) cnt++;
        }
        private uint smcr, cr1, cnt;
    }
}
```

</details>

## 정리

- 멈춘 모터를 바로 빠르게 돌리면 펄스는 맞아도 회전자가 미끄러집니다. 네 스텝의 배수로 잃습니다.
- 시작 속도는 (4/π) × √(50 × T / J)의 절반 이하(마찰과 중력이 크면 더 낮게), 가속도는 남는 토크로 계산한 값의 절반보다 훨씬 낮게 잡고, 실제 기계에서 확인합니다.
- 느린 속도에서 떨면 더 늦추지 말고 마이크로스텝으로 나눕니다.
- 펄스는 타이머가 내고, 다음 간격은 `ARPE`로 미리 적고, 펄스 수는 다른 타이머로 셉니다. 센 수가 요청과 다르면 원점을 다시 잡습니다.
- 전류 제한을 먼저 맞추고, 전원이 들어온 채로 모터 선을 건드리지 않습니다.

다음 편 [5-04: 서보 모터](/blog/embedded/modern-recipes/part5-04-servo-motor)는 50 Hz PWM의 펄스 폭으로 각도를 정하고, 서보마다 다른 끝점을 calibration 표로 맞추는 방법을 다룹니다.

## 근거 자료

- TI, [DRV8825 데이터시트 SLVSA73F](https://www.ti.com/lit/ds/symlink/drv8825.pdf) (2014-07): `STEP`과 `DIR`의 시간, `MODE` 표, 전류 제한 식, 시작 속도가 너무 높으면 돌지 않는다는 9.2.2.1절
- TI, [SLVA488B](https://www.ti.com/lit/pdf/slva488) (2021-01), Intelligent Stepper Motor Driver Control: 시작할 수 있는 최고 속도와 가속
- Allegro, [A4988 데이터시트](https://www.allegromicro.com/-/media/files/datasheets/a4988-datasheet.pdf) Rev. 5: 비교에 쓴 시간
- SOYO [SY42STH38-1684A](https://www.pololu.com/file/0J714/SY42STH38-1684A.pdf): 토크, 전류, 온도, 토크 그래프
- LDO [42STH 시리즈 표](https://datasheet.sic-components.com/ldo-42sth-info-sheet-1-14325.pdf): 회전자 관성
- Donald Labriola, [Why open-loop steppers lose steps](https://www.machinedesign.com/motors-drives/article/21833271/why-openloop-steppers-lose-steps-and-how-to-solve-the-problem), Machine Design, 2005: 네 스텝씩 잃는 까닭, 공진, 중간 속도의 불안정
- Pololu, [DRV8825 보드](https://www.pololu.com/product/2133): 전류 제한 맞추기, 모터 선, 커패시터, 방열 주의
- ST, RM0090 Rev 23 18장: `ARPE`, `UG`, `URS`, `MMS`(OC1REF를 TRGO로), Table 99(TIM2의 ITR2 = TIM3)

## 관련 항목

- [5-01: PWM 출력](/blog/embedded/modern-recipes/part5-01-pwm-output) — `ARR`과 `CCR`을 도는 중에 바꿀 때 생기는 일
- [5-02: DC 모터 제어](/blog/embedded/modern-recipes/part5-02-dc-motor) — encoder로 위치와 속도를 되돌려 받는 방식
- [5-04: 서보 모터](/blog/embedded/modern-recipes/part5-04-servo-motor) — 위치 제어가 모터 안에 있어 펄스 폭만 보내는 방식
- [4-05: 인터럽트 처리](/blog/embedded/modern-recipes/part4-05-interrupt-handling) — 인터럽트가 늦어지는 까닭과 우선순위
