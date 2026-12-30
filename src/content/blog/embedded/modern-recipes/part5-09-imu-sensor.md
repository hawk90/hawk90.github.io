---
title: "IMU 센서 활용 — MPU-6050·Data Ready·Complementary Filter"
slug: "embedded/modern-recipes/part5-09-imu-sensor"
date: 2026-04-14T09:57:00
description: "가만히 둔 보드의 기울기가 10초에 10도씩 흘러가고, 다른 방법으로 구하면 밀 때마다 튑니다. MPU-6050을 100 Hz로 놓치지 않고 읽어 두 값을 섞고, 섞는 비율을 0.98로 외우는 대신 내 장치의 오차로 정합니다."
series: "Modern Embedded Recipes"
seriesOrder: 57
tags: [recipes, peripheral, imu]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **"gyro는 천천히 틀리고 accel은 순간순간 틀립니다."** 짧은 시간은 gyro를, 긴 시간은 accel을 믿게 섞습니다. 그 경계가 시정수 τ입니다.

## 어떤 상황에서 쓰나

두 바퀴로 서는 로봇을 만들며 몸체의 기울기를 구합니다. 각속도계(gyro)가 준 회전 속도를 더해 갔더니 가만히 둔 로봇이 10초 뒤 10° 기울었다고 나옵니다. 가속도계(accel)로 바꿨더니 흘러가지는 않는데, 바퀴가 몸체를 밀 때마다 각도가 튑니다. 인터넷의 예제대로 둘을 0.98과 0.02로 섞으니 그럴듯합니다. 그런데 왜 0.98일까요? 읽는 속도를 100 Hz에서 1 kHz로 올렸더니 다시 튀기 시작합니다.

이 글은 MPU-6050을 STM32F407에 연결해 100 Hz로 읽고, 0.98 대신 내 장치의 숫자로 섞는 비율을 정합니다. 계산과 드라이버는 PC에서 시험했습니다. 센서와 보드로는 확인하지 않았습니다.

## 핵심 개념

IMU(Inertial Measurement Unit)는 가속도계(accel)와 각속도계(gyro)를 한 칩에 담은 센서입니다. x축을 도는 기울기를 roll, y축을 도는 기울기를 pitch라고 합니다.

### accel은 미는 힘과 중력을 구별하지 못합니다

가만히 둔 accel은 위쪽으로 1 g를 잽니다. 보드가 기울면 이 1 g가 두 축에 나뉘므로, 나뉜 비율에서 각도를 구합니다.

![왼쪽은 30도 기운 보드에서 위쪽 1 g가 y축 0.5 g와 z축 0.87 g로 나뉜 모습. 오른쪽은 수평인 보드를 옆으로 0.3 g로 밀어 합한 방향이 17도 기운 것처럼 보이는 모습](/images/blog/modern-recipes/diagrams/part5-09-gravity-split.svg)

왼쪽에서 roll은 atan2(0.5, 0.87) = 30°입니다. 오른쪽은 수평인데도 옆으로 밀리는 0.3 g가 더해져 17° 기운 것과 같은 값이 나옵니다. accel만으로는 둘을 구별할 수 없습니다. 이 오차는 미는 동안만 있고 사라집니다.

### gyro는 가만히 있어도 0이 아닙니다

gyro는 도는 속도를 °/s로 줍니다. 시간을 곱해 더하면 각도입니다. 밀어도 거의 영향이 없지만, 정지해 있어도 0이 아닌 값이 나옵니다. 이것을 bias라고 합니다. 1 °/s만 남아도 10초면 10°입니다. MPU-6050의 데이터시트는 25 °C에서 이 값을 ±20 °/s로, 온도에 따른 변화도 ±20 °/s로 적습니다. 켤 때마다 재서 빼야 하고, 데워지면 다시 생깁니다.

### 섞는 경계는 시간입니다

샘플마다 gyro로 각도를 나아가게 하고, accel의 각도 쪽으로 조금 당깁니다. 이것이 complementary filter입니다.

```text
angle = angle + rate * dt
angle = angle + k * (angle_accel - angle)        k = dt / (tau + dt)
```

`dt`는 샘플 간격입니다. τ(tau)보다 짧은 변화는 gyro를, 긴 변화는 accel을 따릅니다. 예제의 0.98은 `1 - k`이고, `dt`가 10 ms일 때 τ = 0.49초에 해당합니다. **0.98을 그대로 두고 1 kHz로 읽으면 τ가 0.049초로 줄어 accel을 열 배 빨리 따라갑니다.** 도입에서 다시 튀기 시작한 이유입니다. 그래서 코드에는 0.98이 아니라 τ를 적습니다.

τ를 키우면 미는 힘에 강해지는 대신 bias에 약해집니다. 한 샘플에 bias b가 b × dt만큼 밀고 accel이 k의 비율로 당기므로, 둘이 같아지는 b × τ에서 멈춥니다. bias 1 °/s, τ 0.5초면 0.5°입니다. bias를 빼지 않아 20 °/s가 남았다면 10°입니다.

## 센서가 하는 일을 정합니다

이 글에서 쓰는 레지스터입니다.

| 주소 | 이름 | 쓰는 값 | 뜻 |
|---|---|---|---|
| `0x75` | `WHO_AM_I` | 읽어서 `0x68` | AD0 핀이 high여서 주소가 `0x69`일 때도 `0x68` |
| `0x6B` | `PWR_MGMT_1` | `0x01` | 리셋 값 `0x40`은 잠든 상태. 깨우고 클록을 X축 gyro에 맞춤 |
| `0x1A` | `CONFIG` | `3` | 저역 통과 필터. accel 44 Hz, gyro 42 Hz |
| `0x19` | `SMPLRT_DIV` | `9` | 1 kHz ÷ (1 + 9) = 100 Hz |
| `0x1B` | `GYRO_CONFIG` | `0x08` | ±500 °/s, 1 °/s당 65.5 |
| `0x1C` | `ACCEL_CONFIG` | `0x08` | ±4 g, 1 g당 8192 |
| `0x37` | `INT_PIN_CFG` | `0x30` | INT 핀이 high로 머물고, 아무 레지스터나 읽으면 내려감 |
| `0x38` | `INT_ENABLE` | `0x01` | 새 샘플이 나올 때마다 INT |
| `0x3B`부터 | 측정값 14바이트 | | accel, 온도, gyro. 각 16비트, 큰 바이트 먼저 |

범위와 나누는 수는 함께 바뀝니다.

| 설정값 | accel 범위 | 1 g당 | gyro 범위 | 1 °/s당 |
|---:|---|---:|---|---:|
| 0 | ±2 g | 16384 | ±250 °/s | 131 |
| 1 | ±4 g | 8192 | ±500 °/s | 65.5 |
| 2 | ±8 g | 4096 | ±1000 °/s | 32.8 |
| 3 | ±16 g | 2048 | ±2000 °/s | 16.4 |

범위는 실제 움직임보다 넓게 잡습니다. 넘친 값은 끝값에 붙어 버리고, 특히 gyro가 넘치면 그동안의 회전을 잃습니다. 저역 통과 필터는 진동을 줄이지만 늦어집니다. 44/42 Hz에서 약 5 ms, 10 Hz에서 약 14 ms입니다. 균형을 잡는 제어에서는 이 지연도 계산에 넣습니다.

14바이트를 한 번에 읽는 이유는 같은 순간의 값을 얻기 위해서입니다. 데이터시트는 연속으로 읽는 동안에만 이를 보장합니다. 400 kHz에서는 주소까지 17바이트, 바이트마다 9클록이므로 약 383 µs가 걸립니다. 100 Hz면 버스의 3.8 %이고, 1 kHz면 38 %입니다.

## 코드 예제

| MPU-6050 | STM32F407 | 설정 |
|---|---|---|
| SCL, SDA | PB8, PB9 | I2C1, 400 kHz. 풀업은 [1-06](/blog/embedded/modern-recipes/part1-06-i2c-hardware#4-풀업-저항-계산) |
| INT | PA0 | EXTI0 |
| AD0 | GND | 주소 `0x68` |

I2C 함수는 [4-09](/blog/embedded/modern-recipes/part4-09-i2c-driver), 시간 함수는 [4-06](/blog/embedded/modern-recipes/part4-06-systick-timer), `gpio.h`는 [4-03](/blog/embedded/modern-recipes/part4-03-gpio-driver)의 것입니다. 앞의 둘은 헤더 하나로 선언합니다.

```c
/* board.h: functions from recipes 4-06 and 4-09 */
#ifndef BOARD_H
#define BOARD_H
#include <stddef.h>
#include <stdint.h>

uint32_t millis(void);
void delay_ms(uint32_t ms);
void dwt_init(void);
void i2c_init_fm(void);                 /* I2C1 at 400 kHz, PB8 and PB9 */
int i2c_write(uint8_t addr7, const uint8_t *data, size_t n);
int i2c_read_reg(uint8_t addr7, uint8_t reg, uint8_t *buf, size_t n);
int i2c_bus_recover(void);

#endif
```

### 1. 센서 드라이버

쓴 설정은 다시 읽어 확인합니다. 버스가 불안하면 여기서 드러납니다.

```c
/* mpu6050.h */
#ifndef MPU6050_H
#define MPU6050_H

typedef struct {
    float ax, ay, az;   /* g */
    float gx, gy, gz;   /* deg/s */
    float temp_c;
} mpu_data_t;

int mpu_init(void);                     /* 0: ok, -1: no answer, -2: wrong ID, -3: setup */
int mpu_read_all(mpu_data_t *d);        /* 0: ok, <0: I2C error, d unchanged */
int mpu_int_enable(void);               /* INT goes high for each new sample */
int mpu_int_release(void);              /* pulls INT low again */

#endif
```

```c
/* mpu6050.c: +-4 g, +-500 deg/s, 100 Hz */
#include <stdint.h>
#include "board.h"
#include "mpu6050.h"

#define MPU_ADDR   0x68         /* AD0 pin low */
#define SMPLRT_DIV 0x19
#define CONFIG     0x1A
#define GYRO_CFG   0x1B
#define ACCEL_CFG  0x1C
#define INT_PIN    0x37
#define INT_ENABLE 0x38
#define INT_STATUS 0x3A
#define ACCEL_OUT  0x3B
#define PWR_MGMT_1 0x6B
#define WHO_AM_I   0x75

static int rd(uint8_t reg, uint8_t *v) { return i2c_read_reg(MPU_ADDR, reg, v, 1); }

static int wr(uint8_t reg, uint8_t val) {
    uint8_t b[2] = {reg, val};
    return i2c_write(MPU_ADDR, b, 2);
}

int mpu_init(void) {
    static const uint8_t setup[][2] = {
        {PWR_MGMT_1, 0x01},             /* wake up, clock from the X gyro PLL */
        {CONFIG,     0x03},             /* low-pass: accel 44 Hz, gyro 42 Hz */
        {SMPLRT_DIV, 9},                /* 1 kHz / (1 + 9) = 100 Hz */
        {GYRO_CFG,   1u << 3},          /* +-500 deg/s: 65.5 LSB per deg/s */
        {ACCEL_CFG,  1u << 3},          /* +-4 g: 8192 LSB per g */
    };
    uint8_t v;
    if (rd(WHO_AM_I, &v)) return -1;
    if (v != 0x68) return -2;
    if (wr(PWR_MGMT_1, 0x80)) return -3;                /* reset all registers */
    delay_ms(100);
    if (rd(PWR_MGMT_1, &v) || (v & 0x80)) return -3;    /* reset bit clears itself */
    for (unsigned i = 0; i < sizeof setup / sizeof setup[0]; i++) {
        if (wr(setup[i][0], setup[i][1])) return -3;
        if (rd(setup[i][0], &v) || v != setup[i][1]) return -3;
    }
    delay_ms(100);                                      /* gyro start-up */
    return 0;
}

static int16_t be16(const uint8_t *p) { return (int16_t)((p[0] << 8) | p[1]); }

int mpu_read_all(mpu_data_t *d) {
    uint8_t b[14];
    int err = i2c_read_reg(MPU_ADDR, ACCEL_OUT, b, sizeof b);   /* one burst, one sample */
    if (err) return err;
    d->ax = be16(b)     / 8192.0f;
    d->ay = be16(b + 2) / 8192.0f;
    d->az = be16(b + 4) / 8192.0f;
    d->temp_c = be16(b + 6) / 340.0f + 36.53f;
    d->gx = be16(b + 8)  / 65.5f;
    d->gy = be16(b + 10) / 65.5f;
    d->gz = be16(b + 12) / 65.5f;
    return 0;
}

int mpu_int_enable(void) {
    int err = wr(INT_PIN, 0x30);        /* active high, stay high, any read clears it */
    return err ? err : wr(INT_ENABLE, 0x01);
}

int mpu_int_release(void) {
    uint8_t v;
    return rd(INT_STATUS, &v);
}
```

### 2. 각도 계산

하드웨어를 모르는 파일이라 PC에서 그대로 시험합니다. `wrap180()`은 179°와 −179°가 2° 차이라는 것을 알려 줍니다. `bias_t`는 정지한 동안의 gyro 평균을 구하고, 그 사이 값이 3 °/s보다 크게 흔들렸으면 거부합니다.

```c
/* imu_filter.h: roll and pitch from accelerometer and gyro */
#ifndef IMU_FILTER_H
#define IMU_FILTER_H
#include <math.h>

#define RAD2DEG (180.0f / 3.14159265f)

typedef struct { float ax, ay, az, gx, gy; } imu_in_t;      /* g, deg/s without bias */
typedef struct { float roll, pitch, tau; int ready; } tilt_t;

static inline float wrap180(float deg) {
    while (deg > 180.0f) deg -= 360.0f;
    while (deg <= -180.0f) deg += 360.0f;
    return deg;
}

static inline void accel_to_tilt(const imu_in_t *d, float *roll, float *pitch) {
    *roll  = atan2f(d->ay, d->az) * RAD2DEG;
    *pitch = atan2f(-d->ax, sqrtf(d->ay * d->ay + d->az * d->az)) * RAD2DEG;
}

/* dt: seconds since the previous sample. After a long gap, start again from gravity. */
static inline void tilt_update(tilt_t *f, const imu_in_t *d, float dt) {
    float roll_acc, pitch_acc;
    accel_to_tilt(d, &roll_acc, &pitch_acc);
    if (!f->ready || dt > 0.1f) {
        f->roll = roll_acc;
        f->pitch = pitch_acc;
        f->ready = 1;
        return;
    }
    float k = dt / (f->tau + dt);       /* share taken from the accelerometer */
    float roll  = f->roll  + d->gx * dt;
    float pitch = f->pitch + d->gy * dt;
    f->roll  = wrap180(roll + k * wrap180(roll_acc - roll));
    f->pitch = pitch + k * (pitch_acc - pitch);
}

/* Gyro average while the board is at rest. */
typedef struct { float sum[2], min[2], max[2]; int n; } bias_t;

static inline void bias_add(bias_t *b, float gx, float gy) {
    float v[2] = {gx, gy};
    for (int i = 0; i < 2; i++) {
        b->sum[i] += v[i];
        if (b->n == 0 || v[i] < b->min[i]) b->min[i] = v[i];
        if (b->n == 0 || v[i] > b->max[i]) b->max[i] = v[i];
    }
    b->n++;
}

/* 0: ok, -1: the readings spread over more than 3 deg/s, so the board moved */
static inline int bias_get(const bias_t *b, float *bx, float *by) {
    if (b->n == 0 || b->max[0] - b->min[0] > 3.0f || b->max[1] - b->min[1] > 3.0f) return -1;
    *bx = b->sum[0] / b->n;
    *by = b->sum[1] / b->n;
    return 0;
}

#endif
```

이 식은 두 축의 회전이 서로 섞이지 않는다고 봅니다. pitch가 작을 때는 맞지만 크게 기운 채로 돌면 틀리고, pitch가 90°에 가까우면 roll을 정할 수 없습니다. 위에서 본 방향인 yaw도 구하지 못합니다. yaw를 돌려도 중력의 방향은 그대로라 accel이 바로잡아 줄 것이 없기 때문입니다. 드론처럼 모든 방향으로 도는 장치에는 quaternion을 쓰는 필터와 지자기 센서가 필요합니다.

### 3. 샘플마다 한 번 계산하기

INT의 상승 에지가 새 샘플을 알립니다. `dt`는 10 ms라고 믿지 않고 에지 사이의 CPU 클록으로 잽니다. 샘플 하나를 놓쳐도 `dt`가 20 ms로 커져 계산이 맞습니다.

```c
/* imu_app.c: MPU-6050 INT on PA0, one filter step per sample */
#include "stm32f407xx.h"
#include "board.h"
#include "gpio.h"
#include "imu_filter.h"
#include "mpu6050.h"

#define CPU_HZ 168000000.0f

static volatile uint32_t irq_count, irq_cycle;
tilt_t imu_tilt = {.tau = 0.5f};
uint32_t imu_late, imu_stuck, imu_i2c_errors;       /* look at these in the debugger */

void EXTI0_IRQHandler(void) {
    EXTI->PR = 1u << 0;
    irq_cycle = DWT->CYCCNT;
    irq_count++;
}

static int imu_irq_init(void) {
    RCC->AHB1ENR |= RCC_AHB1ENR_GPIOAEN;
    RCC->APB2ENR |= RCC_APB2ENR_SYSCFGEN;
    (void)RCC->APB2ENR;
    gpio_init(GPIOA, 0, &(gpio_config_t){.mode = GPIO_MODE_INPUT});
    SYSCFG->EXTICR[0] &= ~SYSCFG_EXTICR1_EXTI0;     /* EXTI0 from port A */
    EXTI->RTSR |= 1u << 0;
    EXTI->PR = 1u << 0;
    EXTI->IMR |= 1u << 0;
    NVIC_EnableIRQ(EXTI0_IRQn);
    return mpu_int_enable();                        /* last, so that no edge is missed */
}

/* 0: a new sample is ready, -1: no edge for 30 ms (three samples) */
static int wait_sample(uint32_t *seen) {
    uint32_t start = millis();
    while (irq_count == *seen)
        if (millis() - start > 30) return -1;
    *seen = irq_count;
    return 0;
}

static void unstick(void) {
    imu_stuck++;
    if (mpu_int_release()) i2c_bus_recover();       /* a read pulls INT low again */
}

int imu_run(void) {
    uint32_t seen = 0, last = 0, miss = 0;
    float bx, by;
    mpu_data_t d;

    dwt_init();
    i2c_init_fm();
    int err = mpu_init();
    if (err) return err;
    if (imu_irq_init()) return -4;

    bias_t bias = {0};
    while (bias.n < 200) {                          /* 2 s at rest */
        if (wait_sample(&seen)) { unstick(); if (imu_stuck > 10) return -5; continue; }
        if (mpu_read_all(&d)) { imu_i2c_errors++; continue; }
        bias_add(&bias, d.gx, d.gy);
    }
    if (bias_get(&bias, &bx, &by)) return -6;       /* the board moved */

    last = irq_cycle;
    for (;;) {
        if (++miss > 4) imu_tilt.ready = 0;         /* no data: the angle is not valid */
        if (wait_sample(&seen)) { unstick(); continue; }
        uint32_t now = irq_cycle;
        if (mpu_read_all(&d)) { imu_i2c_errors++; continue; }
        miss = 0;
        float dt = (float)(now - last) / CPU_HZ;    /* measured, not assumed */
        last = now;
        if (dt > 0.015f) imu_late++;
        imu_in_t in = {d.ax, d.ay, d.az, d.gx - bx, d.gy - by};
        tilt_update(&imu_tilt, &in, dt);
    }
}
```

`imu_run()`은 시작에 실패하면 음수를 돌려주고, 성공하면 돌아오지 않습니다. 시작할 때 2초 동안 보드를 가만히 둡니다. `imu_tilt.ready`가 0이면 각도를 쓰지 않습니다. 균형 로봇이라면 이때 모터를 끕니다.

## 측정 / 동작 확인

### 드라이버와 INT를 PC에서 확인하기

레지스터를 흉내 낸 가짜 센서에 `mpu6050.c`를 그대로 연결했습니다.

```bash
cc -std=c11 -O2 -Wall -Wextra -o mpu_host mpu_host.c mpu6050.c && ./mpu_host
```

```text
no init:   az 0.00 g, 36.5 C
init:      0
after:     ay 0.50 az 0.87 g, gx 10.0 deg/s, 25.0 C
unplugged: init -1, read -2
samples in 1 s: EXTI first 100, sensor INT first 0, INT_PIN_CFG 0x20 1
stuck line: 0 edges, after mpu_int_release() 1
```

첫 줄이 깨우지 않은 센서입니다. 통신은 성공하는데 가속도가 모두 0이고 온도가 36.5 °C로 나옵니다. **온도 36.53은 읽은 값이 0이라는 뜻**이라 좋은 단서입니다.

다섯째 줄은 1초 동안 읽은 샘플 수입니다. INT를 받을 STM32 쪽(EXTI)을 먼저 켜면 100개입니다. 센서의 INT를 먼저 켜고 그 사이에 샘플이 하나 나오면 **0개**입니다. 핀은 이미 high이고, 읽어 주기 전에는 내려가지 않으니 상승 에지가 다시 오지 않습니다. 읽기는 에지를 기다리므로 영원히 멈춥니다. 우연히 순서가 맞으면 잘 되므로 가끔만 멈추는 버그로 보입니다. `INT_PIN_CFG`를 `0x20`으로 두면 `INT_STATUS`를 읽을 때만 내려가므로 한 번 읽고 멈춥니다. `0x00`이면 읽기와 상관없이 샘플마다 50 µs짜리 펄스가 나와 핀이 high로 남지 않으므로, 에지만 쓰는 이 코드에서는 이 설정으로도 됩니다. 대신 아직 읽지 않은 샘플이 있는지를 핀의 상태로 볼 수는 없습니다.

마지막 줄이 빠져나오는 방법입니다. 한 번 읽으면 핀이 내려가고 다음 에지가 옵니다. `imu_app.c`는 센서의 INT를 마지막에 켜고, 그래도 30 ms 동안 에지가 없으면 이 방법으로 풀어 줍니다. I2C 오류로 읽지 못한 경우도 같은 길로 풀립니다.

가짜 센서는 늘 같은 원시값을 주므로 범위 설정과 나누는 수가 서로 맞는지는 가리지 못합니다. 그것은 보드를 평평하게 놓고 `az`가 1 g인지로 확인합니다.

<details>
<summary>mpu_host.c — 가짜 센서와 시험 코드</summary>

```c
/* mpu_host.c: run mpu6050.c against a small register model. Time moves only in delay_ms(). */
#include <stdio.h>
#include <string.h>
#include "board.h"
#include "mpu6050.h"

static uint8_t reg[128];
static int unplugged, int_line, edges, listening;

static void power_on(void) { memset(reg, 0, sizeof reg); reg[0x6B] = 0x40; reg[0x75] = 0x68; int_line = 0; }
static void set_int(int level) { edges += listening && level && !int_line; int_line = level; }

static void sample(void) {                          /* roll 30 deg, 10 deg/s, 25 C */
    int16_t v[7] = {0, 4096, 7094, -3920, 655, 0, 0};
    if (reg[0x6B] & 0x40) return;                   /* asleep: data stays 0 */
    for (int i = 0; i < 7; i++) {
        reg[0x3B + 2 * i] = (uint8_t)((uint16_t)v[i] >> 8);
        reg[0x3C + 2 * i] = (uint8_t)v[i];
    }
    if (reg[0x38] & 1) {
        set_int(1);
        if (!(reg[0x37] & 0x20)) set_int(0);        /* 50 us pulse */
    }
}

uint32_t millis(void) { return 0; }
void delay_ms(uint32_t ms) { for (uint32_t i = 0; i < ms; i += 10) sample(); }

int i2c_write(uint8_t addr, const uint8_t *d, size_t n) {
    if (unplugged || addr != 0x68 || n != 2) return -2;
    reg[d[0]] = d[1];
    if (d[0] == 0x6B && (d[1] & 0x80)) power_on();
    return 0;
}

int i2c_read_reg(uint8_t addr, uint8_t r, uint8_t *b, size_t n) {
    if (unplugged || addr != 0x68) return -2;
    memcpy(b, reg + r, n);
    if ((reg[0x37] & 0x10) || r == 0x3A) set_int(0);
    return 0;
}

static int run(int first, int use_status_only) {    /* samples read in 100 periods */
    mpu_data_t d;
    int got = 0, seen;
    power_on();
    mpu_init();
    edges = listening = 0;
    if (first) listening = 1;                       /* EXTI on before the sensor's INT */
    mpu_int_enable();
    if (use_status_only) reg[0x37] = 0x20;          /* INT_RD_CLEAR left off */
    delay_ms(10);
    listening = 1;
    seen = 0;
    for (int i = 0; i < 100; i++) {
        if (edges != seen) { seen = edges; mpu_read_all(&d); got++; }
        delay_ms(10);
    }
    return got;
}

int main(void) {
    mpu_data_t d = {0};
    power_on();
    delay_ms(10);
    mpu_read_all(&d);
    printf("no init:   az %.2f g, %.1f C\n", d.az, d.temp_c);
    printf("init:      %d\n", mpu_init());
    delay_ms(10);
    mpu_read_all(&d);
    printf("after:     ay %.2f az %.2f g, gx %.1f deg/s, %.1f C\n", d.ay, d.az, d.gx, d.temp_c);
    unplugged = 1;
    printf("unplugged: init %d, read %d\n", mpu_init(), mpu_read_all(&d));
    unplugged = 0;
    printf("samples in 1 s: EXTI first %d, sensor INT first %d, INT_PIN_CFG 0x20 %d\n",
           run(1, 0), run(0, 0), run(1, 1));
    delay_ms(10);
    listening = 1; edges = 0;
    delay_ms(20); printf("stuck line: %d edges", edges);
    mpu_int_release(); delay_ms(10); printf(", after mpu_int_release() %d\n", edges);
    return 0;
}
```

</details>

### τ를 고릅니다

만든 움직임으로 필터를 돌립니다. 2초부터 1초 동안 30° 기울고 그대로 있습니다. accel에는 ±0.05 g의 잡음을 넣었습니다.

```bash
cc -std=c11 -O2 -Wall -Wextra -o imu_host imu_host.c -lm && ./imu_host
```

```text
gyro bias 1 deg/s, tau 0.5 s
  t(s)   true  gyro only  accel only  filter
   2.0    0.0        2.0        -1.6     0.7
   4.0   30.0       34.0        27.5    30.6
   6.0   30.0       36.0        31.2    30.7
   8.0   30.0       38.0        29.1    30.5
  10.0   30.0       40.0        30.5    30.4

bias 0.5 deg/s, 0.3 g sideways for 0.5 s
  tau   still: average  ripple   push: worst
 0.05       -0.02        2.66       17.16 deg
 0.20        0.06        1.36       15.52 deg
 0.50        0.22        0.75       10.85 deg
 1.00        0.47        0.42        7.12 deg
 2.00        0.98        0.23        4.74 deg
 5.00        2.49        0.10        4.13 deg
10.00        4.96        0.06        5.82 deg

upside down: accelerometer says -179, filter is at 179
after 0.5 s: with wrap180 -179.7, without -48.6
bias at rest: 0 (-3.2, 1.1), moved: -1
```

첫 표가 도입의 증상입니다. gyro만 쓰면 10초에 10° 흘러갔고, accel만 쓰면 3° 가까이까지 흔들립니다. 섞은 값은 30.4~30.7°입니다. 남은 0.5°가 b × τ입니다.

둘째 표가 이 글의 답입니다. 모두 bias 0.5 °/s가 남았고, 기운 채로 0.5초 동안 옆으로 0.3 g를 받았습니다.

- `average`는 가만히 있을 때의 평균 오차입니다. τ에 비례해 커집니다.
- `ripple`은 잡음으로 출렁인 폭입니다. τ가 크면 줄어듭니다.
- `worst`는 밀릴 때의 최대 오차입니다. τ를 키우면 17°에서 4°까지 줄다가, 10초에서는 bias 때문에 다시 커집니다. 미는 방향과 bias의 부호가 같아 두 오차가 더해지는, 나쁜 쪽의 값입니다.

밀릴 때만 보면 5초가 가장 낫지만 정지 오차가 2.5°입니다. 2초는 정지 1°, 밀릴 때 4.7°로 둘을 나눠 갖습니다. 예제의 0.98에 해당하는 0.5초는 밀릴 때 11°나 틀립니다. 반대로 거의 밀리지 않고 bias가 큰 장치라면 0.5초가 낫습니다. **정답은 0.98이 아니라 두 오차를 비교한 결과입니다.** 다음 순서로 정합니다.

1. 데워진 상태에서 bias를 뺀 뒤 남는 양을 잽니다. 정지한 채 10분 동안 gyro 평균이 얼마나 움직이는지 봅니다.
2. 허용할 정지 오차를 그 값으로 나눕니다. 1°까지 괜찮고 0.5 °/s가 남으면 τ는 2초 이하입니다.
3. 그 안에서 가장 큰 τ를 고르고, 실제로 움직이며 튀는 양을 봅니다.
4. 둘 다 만족하는 τ가 없으면 필터가 아니라 bias를 고칩니다. 멈춘 것이 확실할 때마다 다시 재는 방법이 간단합니다.

`imu_app.c`의 0.5초는 시작점입니다. 균형 로봇처럼 자주 밀리는 장치라면 위의 순서로 다시 정합니다.

셋째 부분은 거꾸로 뒤집힌 경우입니다. 179°와 −179°를 그냥 섞으면 0.5초 뒤 −48.6°가 나옵니다. 실제로는 2° 움직였을 뿐입니다. 뒤집힐 일이 없는 장치라도 넘어졌을 때는 이 값이 나옵니다.

<details>
<summary>imu_host.c — 움직임을 만들고 필터를 비교하는 코드</summary>

```c
/* imu_host.c: run the filter on made-up motion */
#include <stdio.h>
#include "imu_filter.h"

static unsigned seed;
static float noise(float amp) {                     /* uniform in [-amp, amp] */
    seed = seed * 1103515245u + 12345u;
    return amp * (((seed >> 8) & 0xFFFF) / 32767.5f - 1.0f);
}

/* Roll 0 deg, then 30 deg from t = 2 s to 3 s. push: sideways acceleration in g, 8.0 to 8.5 s. */
static imu_in_t motion(float t, float bias, float push, float *truth) {
    *truth = t < 2 ? 0 : t < 3 ? 30 * (t - 2) : 30;
    float r = *truth / RAD2DEG;
    float a = (t > 8.0f && t <= 8.5f) ? push : 0;
    return (imu_in_t){0, sinf(r) + a * cosf(r) + noise(0.05f), cosf(r) - a * sinf(r),
                      (t > 2 && t <= 3 ? 30.0f : 0) + bias, 0};
}

int main(void) {
    const float dt = 0.01f;
    float truth, ra, pa, gyro_only = 0;
    tilt_t f = {.tau = 0.5f};

    seed = 12345;
    puts("gyro bias 1 deg/s, tau 0.5 s");
    puts("  t(s)   true  gyro only  accel only  filter");
    for (int k = 1; k <= 1000; k++) {
        imu_in_t in = motion(k * dt, 1.0f, 0, &truth);
        accel_to_tilt(&in, &ra, &pa);
        gyro_only += in.gx * dt;
        tilt_update(&f, &in, dt);
        if (k % 200 == 0)
            printf("%6.1f %6.1f %10.1f %11.1f %7.1f\n", k * dt, truth, gyro_only, ra, f.roll);
    }

    puts("\nbias 0.5 deg/s, 0.3 g sideways for 0.5 s");
    puts("  tau   still: average  ripple   push: worst");
    const float taus[] = {0.05f, 0.2f, 0.5f, 1, 2, 5, 10};
    for (unsigned i = 0; i < sizeof taus / sizeof taus[0]; i++) {
        tilt_t g = {.tau = taus[i]};
        float sum = 0, lo = 1e9f, hi = -1e9f, worst = 0;
        int n = 0;
        seed = 12345;
        for (int k = 1; k <= 6000; k++) {
            float t = k * dt;
            imu_in_t in = motion(t > 50 ? t - 45 : t < 8 ? t : 7, 0.5f, 0.3f, &truth);
            tilt_update(&g, &in, dt);
            float e = g.roll - truth;
            if (t > 40 && t <= 50) { sum += e; n++; if (e < lo) lo = e; if (e > hi) hi = e; }
            if (t > 53 && fabsf(e) > worst) worst = fabsf(e);
        }
        printf("%5.2f %11.2f %11.2f %11.2f deg\n", taus[i], sum / n, hi - lo, worst);
    }

    puts("\nupside down: accelerometer says -179, filter is at 179");
    tilt_t u = {.roll = 179, .tau = 0.5f, .ready = 1};
    imu_in_t in = {0, sinf(-179 / RAD2DEG), cosf(-179 / RAD2DEG), 0, 0};
    float plain = 179;
    for (int k = 0; k < 50; k++) {
        tilt_update(&u, &in, dt);
        plain = 0.98f * plain + 0.02f * -179;
    }
    printf("after 0.5 s: with wrap180 %.1f, without %.1f\n", u.roll, plain);

    bias_t rest = {0}, moved = {0};
    float bx = 0, by = 0;
    for (int k = 0; k < 200; k++) {
        bias_add(&rest, -3.2f + noise(0.3f), 1.1f + noise(0.3f));
        bias_add(&moved, -3.2f + (k > 100 ? 20 : 0), 1.1f);
    }
    int ok = bias_get(&rest, &bx, &by);
    printf("bias at rest: %d (%.1f, %.1f), moved: %d\n", ok, bx, by, bias_get(&moved, &bx, &by));
    return 0;
}
```

</details>

### 보드에서 확인할 순서

1. 평평하게 두고 `az`가 약 1 g인지 봅니다. 0.5나 2면 범위와 나누는 수가 맞지 않습니다.
2. 손으로 90° 세워 roll이 90°가 되는지 봅니다. 반대로 움직이면 축의 방향이 다릅니다. 데이터시트 11.1절의 그림과 부품의 점 표시를 맞춥니다.
3. 이번에는 1초 안에 90°까지 **빠르게** 돌립니다. 끝났을 때 값이 지나쳤다가 돌아오거나 천천히 따라오면 gyro의 부호나 나누는 수가 틀린 것입니다.
4. 디버거로 `imu_late`, `imu_stuck`, `imu_i2c_errors`를 봅니다. 셋 다 늘지 않아야 합니다. `imu_late`가 늘면 다른 코드가 오래 막고 있습니다.
5. INT 핀의 주기를 스코프로 잽니다. 10 ms에서 벗어나도 `dt`를 재므로 각도는 맞지만, 크게 다르면 설정이 틀린 것입니다.

정지한 채 각도가 몇 도 어긋나 있고 흘러가지 않는다면 필터의 문제가 아닙니다. 이 센서의 accel은 x, y축에서 ±50 mg까지 어긋날 수 있고, 50 mg면 2.9°입니다. 부착이 기울었을 수도 있습니다. 수평으로 둔 값을 저장해 두고 뺍니다.

## 자주 보는 함정

> ⚠️ 읽기 실패를 무시하고 지난 값으로 계산함

I2C가 실패했는데 배열을 그대로 쓰면 마지막 각속도가 계속 더해집니다. 센서 선이 빠졌는데 각도는 매끄럽게 돌아갑니다. 읽기 함수의 반환값을 확인하고, 오래 실패하면 각도를 쓰지 않습니다.

> ⚠️ 손에 든 채로 전원을 켬

bias를 재는 2초 동안 움직이면 그 움직임이 bias로 들어갑니다. 코드는 값의 폭이 3 °/s를 넘으면 `-6`을 돌려줍니다. 다만 일정한 속도로 도는 받침 위라면 폭이 작아 통과합니다. 켤 때 정지할 수 없는 장치는 지난번 bias를 저장해 시작값으로 씁니다.

> ⚠️ 인터럽트 안에서 센서를 읽음

ISR에서 383 µs짜리 I2C 읽기를 기다리면 그동안 우선순위가 같거나 낮은 인터럽트가 모두 밀립니다. 4-09의 시간 제한은 SysTick에 기대므로, ISR의 우선순위에 따라서는 오류 때 빠져나오지도 못합니다. ISR은 시각만 적고 읽기는 루프에서 합니다([4-05](/blog/embedded/modern-recipes/part4-05-interrupt-handling)).

## 정리

| 증상 | 원인 | 할 일 |
|---|---|---|
| 각도가 일정하게 흘러감 | gyro bias, accel을 섞지 않음 | bias를 빼고 섞기 |
| 정지했는데 일정하게 어긋남 | b × τ, accel의 어긋남, 부착 | bias를 줄이거나 수평에서 뺌 |
| 밀 때마다 튐 | τ가 작음. 샘플 속도를 올리며 0.98을 그대로 둠 | τ를 초로 적고 다시 고르기 |
| 가끔 갱신이 멈춤 | INT가 high로 남음 | EXTI 먼저, 시간 제한 뒤 한 번 읽기 |
| 값이 모두 0, 온도 36.5 °C | 센서가 잠들어 있음 | `PWR_MGMT_1` |

- τ의 상한은 남은 bias와 허용 오차가, 하한은 장치가 밀리는 세기와 시간이 정합니다.
- 이 필터로 얻는 것은 roll과 pitch뿐입니다.

다음 편은 [5-10: CAN 통신](/blog/embedded/modern-recipes/part5-10-can-communication)입니다. 한 칩과 주고받는 대신 여러 노드가 한 버스를 나눠 쓸 때, 보낸 메시지가 도착했는지 확인하는 방법을 봅니다.

## 참고 자료

- [MPU-6000/MPU-6050 Register Map, Revision 4.0](https://cdn.sparkfun.com/datasheets/Sensors/Accelerometers/RM-MPU-6000A.pdf)(사본): 레지스터 값, 4.15절 INT 핀, 4.18절 연속 읽기
- [MPU-6000/MPU-6050 Product Specification, Revision 3.3](https://cdn.sparkfun.com/datasheets/Components/General%20IC/PS-MPU-6000A.pdf)(사본): 6.1절 gyro bias, 6.2절 accel의 어긋남, 11.1절 축 방향

## 관련 항목

- [5-08: 환경 센서](/blog/embedded/modern-recipes/part5-08-environmental-sensors) — 가끔 읽는 센서를 같은 I2C 함수로 다루는 방법
- [10-07: 인터럽트 누락·중복 진단](/blog/embedded/modern-recipes/part10-07-interrupt-debugging) — INT 에지가 오는데 ISR이 돌지 않을 때
- [10-10: 통신 프로토콜 분석](/blog/embedded/modern-recipes/part10-10-protocol-analyzer) — I2C 응답을 선에서 확인하기
