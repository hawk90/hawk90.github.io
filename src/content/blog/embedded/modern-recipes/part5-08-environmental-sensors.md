---
title: "환경 센서 활용 — BME280 온습압·SHT3x 비교"
slug: "embedded/modern-recipes/part5-08-environmental-sensors"
date: 2026-04-14T09:56:00
description: "센서의 온습도가 기준 온습도계와 다를 때 원인이 코드인지, 센서인지, 놓인 자리인지 이슬점으로 가릅니다. BME280과 SHT3x의 드라이버를 만들고 데이터시트의 예제 값으로 확인한 뒤 둘 중 하나를 고릅니다."
series: "Modern Embedded Recipes"
seriesOrder: 56
tags: [recipes, peripheral, sensor]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **"온습도 값이 틀려 보이면 이슬점부터 비교합니다."** 이슬점이 기준과 같은데 온도만 높으면 따뜻한 자리만으로 설명되는 차이입니다. 다르면 코드의 변환과 놓인 곳, 센서를 차례로 봅니다.

## 어떤 상황에서 쓰나

방의 온습도를 기록하는 장비를 만들었습니다. 책상 위의 온습도계는 22.0 °C에 50 %를 가리키는데, 장비는 24.5 °C에 43 %라고 합니다. 온도는 높고 습도는 낮습니다. 변환식을 잘못 옮겼을까요, 센서가 불량일까요?

둘 다 아닐 수 있습니다. 이 글은 온도·상대 습도·기압을 재는 Bosch BME280과 온도·상대 습도를 재는 Sensirion SHT3x-DIS를 STM32F407에 연결합니다. 변환이 맞는지 먼저 PC에서 확인하고, 그다음 위의 차이가 어디서 왔는지 가립니다. 끝에서 어느 센서를 쓸지 정합니다.

## 핵심 개념

### 상대 습도는 온도에 딸린 값입니다

상대 습도(RH, Relative Humidity)는 공기가 품을 수 있는 수증기의 최대량 가운데 지금 몇 %가 차 있는지를 나타냅니다. 최대량은 따뜻할수록 큽니다. 그래서 **수증기의 양이 그대로여도 온도가 오르면 상대 습도는 내려갑니다.**

![이슬점이 11.1도인 같은 공기의 온도와 상대 습도 곡선. 18도에서 약 64퍼센트이고 온도가 오를수록 내려간다. 기준 온습도계의 22.0도 50퍼센트와 기판 위 센서의 24.5도 43퍼센트가 같은 곡선 위에 있다](/images/blog/modern-recipes/diagrams/part5-08-same-air.svg)

두 측정값이 한 곡선 위에 있습니다. 같은 공기를 하나는 22.0 °C에서, 하나는 24.5 °C로 데워진 자리에서 잰 것입니다. 이 차이를 설명하는 데 불량 센서나 틀린 코드는 필요 없습니다.

곡선마다 이름처럼 붙일 수 있는 값이 이슬점(dew point)입니다. 공기를 식힐 때 이슬이 맺히기 시작하는 온도이고, 데우거나 식혀도 수증기의 양이 그대로면 변하지 않습니다. **두 센서가 같은 공기를 재는지 알려면 습도가 아니라 이슬점을 비교합니다.**

### 센서가 주는 것은 단위가 없는 수입니다

두 센서 모두 °C나 %가 아니라 ADC의 값을 줍니다. 바꾸는 방법이 다릅니다.

- **BME280**: 칩마다 특성이 달라, 공장에서 잰 보정값 18개를 칩 안에 저장해 둡니다. 전원을 켠 뒤 이 값을 읽어 식에 넣습니다. 온도 식이 남기는 중간값 `t_fine`이 기압과 습도 식에 들어가므로 온도를 가장 먼저 계산합니다.
- **SHT3x**: 보정을 칩이 끝낸 값을 줍니다. 식은 모든 칩이 같고, 값마다 CRC-8이라는 검사 바이트가 따라와 전송 중에 깨졌는지 알 수 있습니다.

BME280에는 검사 바이트가 없습니다. 긴 선으로 떼어 놓는다면 이 차이가 큽니다.

### 한 번 재고 잠들게 합니다

BME280은 세 가지로 동작합니다. sleep은 멈춘 상태, normal은 스스로 반복해서 재는 상태, forced는 한 번 재고 sleep으로 돌아가는 상태입니다. 온습도 기록은 자주 잴 필요가 없으므로 이 글은 forced를 씁니다.

한 번 잴 때 몇 번 읽어 평균할지는 oversampling 설정으로 정합니다. 가장 작은 ×1이면 온도, 기압, 습도를 다 재는 데 최대 9.3 ms가 걸립니다. IIR(Infinite Impulse Response) 필터는 지난 값과 섞어 짧은 흔들림을 없애는 기능이고, 여기서는 끕니다.

## 코드 예제

계산과 통신을 다른 파일에 둡니다. 계산 파일은 레지스터를 모르므로 PC에서 그대로 시험할 수 있습니다.

### 1. BME280의 계산

`bme280_parse()`는 보정값을 꺼내고, `bme280_convert()`는 8바이트를 온도·습도·기압으로 바꿉니다.

```c
/* bme280.h */
#ifndef BME280_H
#define BME280_H
#include <stdint.h>

struct env { int32_t t_c100; uint32_t rh_c100, p_pa; };   /* 0.01 degC, 0.01 %RH, Pa */

struct bme280_calib {
    uint16_t T1; int16_t T2, T3;
    uint16_t P1; int16_t P2, P3, P4, P5, P6, P7, P8, P9;
    uint8_t  H1; int16_t H2; uint8_t H3; int16_t H4, H5; int8_t H6;
};

void bme280_parse(const uint8_t a[26], const uint8_t h[7], struct bme280_calib *c);
int  bme280_convert(const uint8_t raw[8], const struct bme280_calib *c, struct env *out);

int  bme280_init(void);              /* 0, -1: wrong id, -2: calibration never loaded */
int  bme280_measure(struct env *e);  /* 0, -1: still measuring, -2: a channel is off */
#endif
```

```c
/* bme280_math.c: bytes from the sensor -> degC, %RH, Pa (datasheet 4.2) */
#include "bme280.h"

static uint16_t u16(const uint8_t *b) { return (uint16_t)(b[0] | b[1] << 8); }
static int16_t  s16(const uint8_t *b) { return (int16_t)u16(b); }

/* a: 0x88..0xA1, h: 0xE1..0xE7 */
void bme280_parse(const uint8_t a[26], const uint8_t h[7], struct bme280_calib *c) {
    c->T1 = u16(a);      c->T2 = s16(a + 2);  c->T3 = s16(a + 4);
    c->P1 = u16(a + 6);  c->P2 = s16(a + 8);  c->P3 = s16(a + 10);
    c->P4 = s16(a + 12); c->P5 = s16(a + 14); c->P6 = s16(a + 16);
    c->P7 = s16(a + 18); c->P8 = s16(a + 20); c->P9 = s16(a + 22);
    c->H1 = a[25];
    c->H2 = s16(h);      c->H3 = h[2];
    c->H4 = (int16_t)((int8_t)h[3] * 16 | (h[4] & 0x0F));   /* 12 bits, sign in 0xE4 */
    c->H5 = (int16_t)((int8_t)h[5] * 16 | h[4] >> 4);       /* 12 bits, sign in 0xE6 */
    c->H6 = (int8_t)h[6];
}

static int32_t temperature(int32_t adc, const struct bme280_calib *c, int32_t *t_fine) {
    int32_t a = (((adc >> 3) - ((int32_t)c->T1 << 1)) * c->T2) >> 11;
    int32_t d = (adc >> 4) - c->T1;
    int32_t b = (((d * d) >> 12) * c->T3) >> 14;
    *t_fine = a + b;
    return (*t_fine * 5 + 128) >> 8;                        /* 0.01 degC */
}

static uint32_t pressure(int32_t adc, const struct bme280_calib *c, int32_t t_fine) {
    int64_t v1 = (int64_t)t_fine - 128000;
    int64_t v2 = v1 * v1 * c->P6 + v1 * c->P5 * (1 << 17) + (int64_t)c->P4 * (1LL << 35);
    v1 = ((v1 * v1 * c->P3) >> 8) + v1 * c->P2 * (1 << 12);
    v1 = (((1LL << 47) + v1) * c->P1) >> 33;
    if (v1 == 0) return 0;
    int64_t p = (((int64_t)(1048576 - adc) * (1LL << 31) - v2) * 3125) / v1;
    p = ((p + ((c->P9 * (p >> 13) * (p >> 13)) >> 25) + ((c->P8 * p) >> 19)) >> 8)
      + (int64_t)c->P7 * 16;
    return (uint32_t)(p >> 8);                              /* Pa */
}

static uint32_t humidity(int32_t adc, const struct bme280_calib *c, int32_t t_fine) {
    int32_t v = t_fine - 76800;
    int32_t x = ((adc << 14) - c->H4 * (1 << 20) - c->H5 * v + 16384) >> 15;
    int32_t y = (((((v * c->H6) >> 10) * (((v * c->H3) >> 11) + 32768)) >> 10) + 2097152);
    v = x * ((y * c->H2 + 8192) >> 14);
    v -= (((((v >> 15) * (v >> 15)) >> 7) * c->H1) >> 4);
    if (v < 0) v = 0;
    if (v > 419430400) v = 419430400;
    return ((uint32_t)v >> 12) * 100u / 1024u;              /* 0.01 %RH */
}

/* raw: 0xF7..0xFE read in one burst */
int bme280_convert(const uint8_t raw[8], const struct bme280_calib *c, struct env *out) {
    int32_t adc_p = raw[0] << 12 | raw[1] << 4 | raw[2] >> 4;
    int32_t adc_t = raw[3] << 12 | raw[4] << 4 | raw[5] >> 4;
    int32_t adc_h = raw[6] << 8 | raw[7];
    if (adc_p == 0x80000 || adc_t == 0x80000 || adc_h == 0x8000) return -2;

    int32_t t_fine;                                         /* temperature must come first */
    out->t_c100  = temperature(adc_t, c, &t_fine);
    out->p_pa    = pressure(adc_p, c, t_fine);
    out->rh_c100 = humidity(adc_h, c, t_fine);
    return 0;
}
```

식은 데이터시트 4.2.3절의 정수 식을 옮긴 것입니다. 틀리기 쉬운 곳은 두 군데입니다. `H4`와 `H5`는 12비트이고 `0xE5` 한 바이트를 나눠 씁니다. 또 이 둘은 음수가 될 수 있어 위 바이트를 부호 있는 값으로 읽어야 합니다. Bosch는 직접 옮기지 말고 [공개 드라이버](https://github.com/boschsensortec/BME280_SensorAPI)를 쓰라고 강하게 권합니다. 제품에서는 그쪽을 쓰고, 이 코드는 그 안에서 일어나는 일을 이해하는 데 씁니다.

`0x80000`과 `0x8000`은 그 항목을 재지 않았다는 표시입니다. 계산하면 그럴듯한 숫자가 나오므로 먼저 거릅니다. 실제로 잰 값이 우연히 이 수와 같을 수도 있으니(온도라면 상온 근처), 한 번 나온 -2는 다시 재 보고 계속 나올 때만 오류로 봅니다.

### 2. BME280과 통신하기

이 글이 쓰는 레지스터입니다.

| 주소 | 하는 일 |
|---|---|
| `0xD0` | 칩 번호. BME280은 `0x60` |
| `0xE0` | `0xB6`을 쓰면 리셋 |
| `0xF2` | 비트 2~0: 습도 oversampling |
| `0xF3` | 비트 3: 재는 중, 비트 0: 보정값을 옮기는 중 |
| `0xF4` | 비트 7~5: 온도, 4~2: 기압 oversampling, 1~0: 동작 모드 |
| `0xF5` | 비트 7~5: normal의 쉬는 시간, 4~2: 필터 |
| `0xF7`~`0xFE` | 기압, 온도, 습도의 측정값 |
| `0x88`~`0xA1`, `0xE1`~`0xE7` | 보정값 |

SPI로 읽을 때는 주소의 맨 위 비트를 1로, 쓸 때는 0으로 보냅니다. SPI 모드는 0과 3을 모두 받고, 클록은 10 MHz까지입니다. [4-08](/blog/embedded/modern-recipes/part4-08-spi-driver#화면과-센서-글이-쓰는-한-바이트-함수)의 `spi_init_master(3)`이면 5.25 MHz이고 CS 핀 PA4도 준비됩니다.

```c
/* bme280.c: SPI1 (4-08), CS = PA4 */
#include "stm32f4xx.h"
#include "bme280.h"

uint8_t spi_xfer8(uint8_t b);        /* 4-08 */
void    delay_ms(uint32_t ms);       /* 4-06, may end up to 1 ms early */

static struct bme280_calib cal;

static void read_regs(uint8_t reg, uint8_t *buf, int n) {
    GPIOA->BSRR = 1u << (4 + 16);                /* CS low */
    spi_xfer8(reg | 0x80);                       /* bit 7 = 1: read */
    for (int i = 0; i < n; i++) buf[i] = spi_xfer8(0xFF);
    while (SPI1->SR & SPI_SR_BSY) { }
    GPIOA->BSRR = 1u << 4;                       /* CS high */
}

static void write_reg(uint8_t reg, uint8_t val) {
    GPIOA->BSRR = 1u << (4 + 16);
    spi_xfer8(reg & 0x7F);                       /* bit 7 = 0: write */
    spi_xfer8(val);
    while (SPI1->SR & SPI_SR_BSY) { }
    GPIOA->BSRR = 1u << 4;
}

int bme280_init(void) {
    uint8_t v, a[26], h[7];
    read_regs(0xD0, &v, 1);
    if (v != 0x60) return -1;                    /* chip id */

    write_reg(0xE0, 0xB6);                       /* soft reset: back to sleep mode */
    delay_ms(3);                                 /* start-up time is 2 ms */
    for (int tries = 0; ; tries++) {
        read_regs(0xF3, &v, 1);
        if (!(v & 0x01)) break;                  /* calibration copied from NVM */
        if (tries == 10) return -2;
        delay_ms(2);
    }
    read_regs(0x88, a, sizeof a);
    read_regs(0xE1, h, sizeof h);
    bme280_parse(a, h, &cal);
    write_reg(0xF5, 0x00);                       /* filter off */
    return 0;
}

int bme280_measure(struct env *e) {
    uint8_t raw[8], status;
    write_reg(0xF2, 0x01);                       /* humidity x1, takes effect with 0xF4 */
    write_reg(0xF4, 1u << 5 | 1u << 2 | 1u);     /* temperature x1, pressure x1, forced */
    delay_ms(11);                                /* 9.3 ms max for x1, x1, x1 */
    read_regs(0xF3, &status, 1);
    if (status & 0x08) return -1;
    read_regs(0xF7, raw, sizeof raw);
    return bme280_convert(raw, &cal, e);
}
```

순서에 이유가 있는 곳이 셋입니다.

- **리셋부터 합니다.** MCU만 리셋되면 센서는 이전 펌웨어의 설정으로 계속 돕니다. `0xB6`을 써서 sleep으로 돌려놓습니다.
- **습도 설정 `0xF2`는 `0xF4`를 써야 적용됩니다.** 거꾸로 쓰면 리셋 뒤 첫 측정에서 습도가 빠집니다. 다음 측정에서 `0xF4`를 다시 쓸 때 적용되므로 첫 값만 이상해 보입니다.
- **`0xF7`부터 8바이트를 한 번에 읽습니다.** normal로 바꿔 쓸 때 나눠 읽으면 사이에 새 측정이 끼어 서로 다른 때의 온도와 습도가 섞입니다.

`delay_ms(11)`은 [4-06](/blog/embedded/modern-recipes/part4-06-systick-timer)의 함수가 1 ms 일찍 끝날 수 있어 10 ms 이상을 뜻합니다.

보드에서는 [4-04](/blog/embedded/modern-recipes/part4-04-clock-setup)의 `clock_init_168mhz()`, 4-06의 `systick_init_1ms(168000000u)`, 4-08의 `spi_init_master(3)`을 부르고 `bme280_init()`을 한 번 부릅니다. 그다음부터 `bme280_measure(&e)`를 부릅니다. 둘 다 0을 돌려줬을 때만 값을 씁니다. `e.t_c100`이 2508이면 25.08 °C, `e.rh_c100`이 4300이면 43.00 %, `e.p_pa`가 100653이면 1006.53 hPa입니다.

### 3. SHT3x

명령을 보내고, 기다리고, 6바이트를 읽습니다. I2C 함수는 [4-09](/blog/embedded/modern-recipes/part4-09-i2c-driver)의 것입니다. 먼저 `i2c_init_fm()`을 한 번 부릅니다. 이 함수가 정하는 400 kHz는 이 센서의 한계인 1 MHz 안입니다.

```c
/* sht3x.c: I2C1 (4-09), ADDR pin low */
#include <stddef.h>
#include <stdint.h>

int  i2c_write(uint8_t addr7, const uint8_t *data, size_t n);  /* 4-09 */
int  i2c_read(uint8_t addr7, uint8_t *buf, size_t n);          /* 4-09 */
void delay_ms(uint32_t ms);                                    /* 4-06 */

#define SHT3X_ADDR 0x44u

static uint8_t crc8(const uint8_t *b) {          /* two bytes, polynomial 0x31, start 0xFF */
    uint8_t crc = 0xFF;
    for (int i = 0; i < 2; i++) {
        crc ^= b[i];
        for (int k = 0; k < 8; k++)
            crc = (uint8_t)((crc & 0x80) ? crc << 1 ^ 0x31 : crc << 1);
    }
    return crc;
}

/* b: T high, T low, CRC, RH high, RH low, CRC. Results in 0.01 degC and 0.01 %RH. */
int sht3x_convert(const uint8_t b[6], int32_t *t_c100, uint32_t *rh_c100) {
    if (crc8(b) != b[2] || crc8(b + 3) != b[5]) return -2;
    uint32_t t  = (uint32_t)b[0] << 8 | b[1];
    uint32_t rh = (uint32_t)b[3] << 8 | b[4];
    *t_c100  = (int32_t)(17500u * t / 65535u) - 4500;
    *rh_c100 = 10000u * rh / 65535u;
    return 0;
}

/* 0, -1: no answer, -2: damaged on the bus */
int sht3x_measure(int32_t *t_c100, uint32_t *rh_c100) {
    static const uint8_t cmd[2] = { 0x24, 0x00 };  /* one shot, high repeatability */
    uint8_t b[6];
    if (i2c_write(SHT3X_ADDR, cmd, sizeof cmd) != 0) return -1;
    delay_ms(17);                                  /* 15.5 ms max below 2.4 V */
    if (i2c_read(SHT3X_ADDR, b, sizeof b) != 0) return -1;
    return sht3x_convert(b, t_c100, rh_c100);
}
```

측정 시간은 전원 2.4 V 이상에서 최대 15 ms, 그 아래에서 15.5 ms입니다. 덜 기다리고 읽으면 센서가 NACK으로 답해 -1이 됩니다. 센서가 고장 난 것이 아니라 아직 준비되지 않은 것입니다.

## 측정 / 동작 확인

### 먼저 계산이 맞는지 봅니다

Bosch의 BMP280 데이터시트에는 보정값과 ADC 값, 정답이 모두 적힌 예가 있습니다. BME280의 온도와 기압 식은 BMP280과 같으므로 그대로 시험에 씁니다. 습도는 공개된 예가 없어, 정수 식과 데이터시트 8.1절의 실수 식이 같은 답을 내는지 봅니다. 습도의 보정값은 시험용으로 고른 것입니다.

통신 순서도 함께 봅니다. SPI 함수를 BME280의 레지스터를 흉내 낸 모형으로 바꾸고 `bme280.c`를 그대로 돌립니다.

<details>
<summary><code>env_host.c</code>와 빌드 방법</summary>

```c
/* env_host.c: check the conversions and the BME280 register order on a PC */
#include <math.h>
#include <stdio.h>
#include <string.h>
#include "stm32f4xx.h"
#undef GPIOA
#undef SPI1
static GPIO_TypeDef pa;
static SPI_TypeDef spi;
#define GPIOA (&pa)
#define SPI1  (&spi)
#include "bme280_math.c"
#include "bme280.c"
#include "sht3x.c"

/* ---- a BME280 that only knows its registers ---- */
static uint8_t reg[256];
static uint8_t hum_active;           /* ctrl_hum as latched by the last write to ctrl_meas */

static void put20(int at, uint32_t v) { reg[at] = v >> 12; reg[at + 1] = v >> 4; reg[at + 2] = v << 4; }

static void chip_write(uint8_t r, uint8_t v) {
    reg[r] = v;
    if (r != 0xF4) return;
    hum_active = reg[0xF2] & 7;
    put20(0xF7, v >> 2 & 7 ? 415148 : 0x80000);
    put20(0xFA, v >> 5     ? 519888 : 0x80000);
    uint16_t h = hum_active ? 30000 : 0x8000;
    reg[0xFD] = h >> 8; reg[0xFE] = (uint8_t)h;
}

uint8_t spi_xfer8(uint8_t b) {
    static int r, write;
    if (pa.BSRR == 1u << 20) {       /* first byte after CS went low */
        pa.BSRR = 0;
        write = !(b & 0x80);
        r = b | 0x80;
        return 0;
    }
    if (write) { chip_write((uint8_t)r, b); return 0; }
    return reg[r++ & 0xFF];
}
void delay_ms(uint32_t ms) { (void)ms; }
int i2c_write(uint8_t a, const uint8_t *d, size_t n) { (void)a; (void)d; (void)n; return 0; }
int i2c_read(uint8_t a, uint8_t *b, size_t n) { (void)a; (void)b; (void)n; return 0; }

/* ---- double-precision humidity, datasheet 8.1 ---- */
static double humidity_double(int adc, const struct bme280_calib *c, double t_fine) {
    double v = t_fine - 76800.0;
    v = (adc - (c->H4 * 64.0 + c->H5 / 16384.0 * v)) * (c->H2 / 65536.0 *
        (1.0 + c->H6 / 67108864.0 * v * (1.0 + c->H3 / 67108864.0 * v)));
    v *= 1.0 - c->H1 * v / 524288.0;
    return v < 0 ? 0 : v > 100 ? 100 : v;
}

int main(void) {
    /* T and P: the worked example of the BMP280 datasheet. H: values chosen for this test. */
    static const int16_t tp[12] = { 27504, 26435, -1000, (int16_t)36477, -10685, 3024,
                                    2855, 140, -7, 15500, -14600, 6000 };
    for (int i = 0; i < 12; i++) { reg[0x88 + 2 * i] = (uint8_t)tp[i]; reg[0x89 + 2 * i] = (uint8_t)(tp[i] >> 8); }
    const int h4 = 330, h5 = -50;
    reg[0xA1] = 75; reg[0xE1] = 360 & 0xFF; reg[0xE2] = 360 >> 8; reg[0xE3] = 0;
    reg[0xE4] = (uint8_t)(h4 >> 4); reg[0xE5] = (uint8_t)((h4 & 15) | (h5 & 15) << 4);
    reg[0xE6] = (uint8_t)(h5 >> 4); reg[0xE7] = 30;
    reg[0xD0] = 0x60;

    struct env e;
    int rc = bme280_init();
    printf("init %d, H4 %d, H5 %d\n", rc, cal.H4, cal.H5);
    rc = bme280_measure(&e);
    printf("measure %d: T %d (2508), P %u Pa (100653)\n", rc, (int)e.t_c100, (unsigned)e.p_pa);

    double worst = 0;
    int32_t fine;
    for (int t = 400000; t <= 640000; t += 8000) {
        temperature(t, &cal, &fine);
        for (int h = 0; h < 65536; h += 256)
            worst = fmax(worst, fabs(humidity(h, &cal, fine) / 100.0 - humidity_double(h, &cal, fine)));
    }
    printf("humidity, integer against double: %.3f %%RH at most\n", worst);

    reg[0xF2] = 0;                   /* as after a reset */
    write_reg(0xF4, 0x25);           /* wrong order: measure first, */
    write_reg(0xF2, 0x01);           /* turn humidity on afterwards */
    uint8_t raw[8];
    read_regs(0xF7, raw, 8);
    printf("0xF2 written last: humidity code 0x%02X%02X, convert %d\n", raw[6], raw[7],
           bme280_convert(raw, &cal, &e));
    printf("pressure with t_fine = 0: %u Pa\n", (unsigned)pressure(415148, &cal, 0));

    const uint8_t beef[2] = { 0xBE, 0xEF };
    uint8_t s[6] = { 0x66, 0x66, 0, 0x80, 0x00, 0 };
    int32_t t; uint32_t rh;
    s[2] = crc8(s); s[5] = crc8(s + 3);
    rc = sht3x_convert(s, &t, &rh);
    printf("sht3x: crc(BEEF) 0x%02X, rc %d, T %d, RH %u", crc8(beef), rc, (int)t, (unsigned)rh);
    s[4] ^= 1;
    printf(", one bit flipped: rc %d\n", sht3x_convert(s, &t, &rh));
    return 0;
}
```

세 드라이버 파일과 `env_host.c`를 한 디렉터리에 둡니다. `hostinc/core_cm4.h`에는 [4-04](/blog/embedded/modern-recipes/part4-04-clock-setup#pc에서-실패-경로-돌려-보기)에서 쓴 내용을 넣고, `cmsis-device-f4`도 그 글의 저장소를 씁니다.

```bash
clang -O2 -Wall -DSTM32F407xx -Ihostinc -Icmsis-device-f4/Include -I. -o env_host env_host.c -lm
./env_host
```

</details>

```text
init 0, H4 330, H5 -50
measure 0: T 2508 (2508), P 100653 Pa (100653)
humidity, integer against double: 0.017 %RH at most
0xF2 written last: humidity code 0x8000, convert -2
pressure with t_fine = 0: 96821 Pa
sht3x: crc(BEEF) 0x92, rc 0, T 2500, RH 5000, one bit flipped: rc -2
```

괄호 안이 데이터시트의 정답입니다. 온도 25.08 °C와 기압 100653 Pa가 모두 맞습니다. 두 습도 식의 차이는 0.017 %RH로 센서의 오차보다 훨씬 작습니다.

아래 두 줄은 일부러 틀리게 한 경우입니다. `0xF2`를 나중에 쓰면 습도만 `0x8000`에 머뭅니다. 온도를 먼저 계산하지 않아 `t_fine`이 0이면 기압이 38 hPa 낮게 나옵니다. 날씨로 있을 법한 값이라 눈으로는 알아채기 어렵습니다. 마지막 줄의 `0x92`는 SHT3x 데이터시트가 준 CRC 예의 답입니다.

### 이제 이슬점을 비교합니다

계산이 맞다면 보드의 값과 기준 온습도계의 값을 넣어 봅니다.

```python title="dewpoint.py"
#!/usr/bin/env python3
"""Same air or not? Compare two (degC, %RH) readings by dew point."""
import sys
from math import exp, log

def dew(t, rh):
    h = log(rh / 100) + 17.62 * t / (243.12 + t)
    return 243.12 * h / (17.62 - h)

def rh_at(t, dew_point):                      # %RH of the same air at temperature t
    return 100 * exp(17.62 * dew_point / (243.12 + dew_point) - 17.62 * t / (243.12 + t))

t1, rh1, t2, rh2 = map(float, sys.argv[1:5])
d1, d2 = dew(t1, rh1), dew(t2, rh2)
print(f"reference {t1} C {rh1} %RH: dew point {d1:.1f} C")
print(f"device    {t2} C {rh2} %RH: dew point {d2:.1f} C")
print(f"the reference air, warmed to {t2} C, reads {rh_at(t2, d1):.1f} %RH")
```

두 경우를 넣습니다. 앞의 두 수가 기준, 뒤의 두 수가 장비입니다.

```bash
python3 dewpoint.py 22.0 50 24.5 43
python3 dewpoint.py 22.0 50 22.2 58
```

```text
reference 22.0 C 50.0 %RH: dew point 11.1 C
device    24.5 C 43.0 %RH: dew point 11.1 C
the reference air, warmed to 24.5 C, reads 43.0 %RH
reference 22.0 C 50.0 %RH: dew point 11.1 C
device    22.2 C 58.0 %RH: dew point 13.5 C
the reference air, warmed to 22.2 C, reads 49.4 %RH
```

첫 번째가 이 글의 장비입니다. 이슬점이 같으므로 2.5 °C 데워진 자리만으로 차이가 설명됩니다. 자리부터 고칩니다. 두 번째는 온도가 거의 같은데 이슬점이 2.4 °C 다른 경우입니다. 데워진 자리로는 설명되지 않으니 표의 넷째 줄을 봅니다.

| 이슬점 | 온도 | 원인 | 할 일 |
|---|---|---|---|
| 같음 | 같음 | 정상 | — |
| 같음 | 장비가 높음 | 센서 주변의 열 | 아래 "자리를 고칩니다" |
| 같음 | 장비가 낮음 | 센서가 찬 곳에 닿아 있거나 기준 쪽이 데워짐 | 두 기기를 나란히 두고 다시 비교 |
| 다름 | 같음 | 펌웨어가 온도에서만 몇 도를 뺌. 습기가 다른 곳에 놓임. 습도 변환. 센서 | 온도만 고치는 코드를 지우고, 나란히 두고 비교하고, 위 PC 시험과 `H1`~`H6`을 봄. 센서 교체는 마지막 |
| 다름 | 다름 | 온도에만 더하거나 뺀 값. 다른 공기. 온도 변환. 센서 | 위와 같은 순서 |

펌웨어가 온도에서만 2.5 °C를 빼면 화면에는 22.0 °C, 43 %가 나옵니다. 온도는 기준과 맞지만 이슬점은 8.8 °C로 내려갑니다. 데워진 자리를 숫자로 가린 흔적입니다.

나란히 두어도 장비가 스스로 내는 열은 그대로입니다. 열을 빼고 비교하려면 장비를 끈 채 기준 온습도계 옆에 두어 방 온도와 같아지게 하고, 켠 뒤 처음 잰 값을 씁니다.

"같다"의 기준은 오차만큼 넉넉해야 합니다. 22 °C, 50 %에서 습도 3 %RH는 이슬점으로 약 0.9 °C입니다. 온도 오차 0.5 °C도 이슬점을 0.5 °C쯤 바꾸므로, BME280이라면 1.4 °C까지는 센서의 대푯값 오차만으로 생길 수 있습니다. 기준 온습도계에도 오차가 있으니, 싼 제품이라면 그만큼 더 넓힙니다.

넉넉한 만큼 놓치는 것도 있습니다. 1.4 °C를 허용하면 24.5 °C에서 39~47 %RH가 모두 "같음"이 됩니다. 이슬점이 같다고 센서의 정확도가 증명되지는 않습니다. 따뜻한 자리만으로 차이가 설명된다는 뜻입니다. 건조할수록 기준도 넓혀야 합니다. 22 °C, 20 %에서는 3 %RH가 이슬점으로 약 2 °C입니다.

이슬점을 비교할 수 없는 값도 둘 있습니다.

- **100 %에 붙어 있음**: 센서에 물이 맺혔을 수 있습니다. 이때 계산한 이슬점은 센서의 온도와 같아져 뜻이 없습니다. BME280은 이슬이 맺히지 않는 환경에서 쓰는 센서입니다. 말린 뒤 다시 잽니다.
- **0 %**: `dewpoint.py`가 `ValueError`로 멈춥니다. 위 코드는 계산한 습도가 음수면 0으로 자르므로, 방에서 0 %가 나오면 보정값이나 변환부터 봅니다.

### 자리를 고칩니다

이 장비에서 습도 식에 7 %를 더하면 오늘은 맞습니다. 그러나 화면을 꺼서 덜 데워지면 다시 틀립니다. 원인인 열을 줄입니다.

- 센서를 레귤레이터, MCU, 화면에서 떼어 놓습니다. 기판의 구리가 열을 나르므로 센서 둘레에 홈을 파고 연결선을 가늘게 합니다.
- 케이스에 구멍을 내 바깥 공기가 닿게 하고, 안에서 데워진 공기는 막습니다.
- 드물게 재고 사이에는 재웁니다. 이 글이 forced를 고른 이유이기도 합니다.

효과는 숫자로 봅니다. 장비를 끈 채 식혔다가 켜고 온도를 1분마다 기록합니다. 그동안 방의 온도가 그대로였다면, 켠 뒤 멈출 때까지 오른 만큼이 장비가 스스로 만든 오차입니다.

## 어느 센서를 고르나

자리를 고쳤다면 남는 차이는 센서의 오차입니다. 두 데이터시트의 값을 나란히 놓습니다.

| | BME280 | SHT30·SHT31 | SHT35 |
|---|---|---|---|
| 기압 | 잼 | 못 잼 | 못 잼 |
| 습도 오차(대푯값) | ±3 %RH | ±2 %RH | ±1.5 %RH |
| 온도 오차(대푯값) | ±0.5 °C | ±0.2 °C | ±0.1 °C |
| 통신 | SPI, I2C | I2C | I2C |
| I2C 주소 | `0x76`(SDO를 GND에), `0x77`(VDDIO에) | `0x44`(ADDR을 Low로), `0x45`(High로) | SHT30과 같음 |
| 재는 범위 | -40~85 °C, 300~1100 hPa | -40~125 °C | -40~125 °C |
| 전원 | 1.71~3.6 V | 2.15~5.5 V | 2.15~5.5 V |
| 전송 오류 검사 | 없음 | CRC-8 | CRC-8 |

조건은 같지 않습니다. BME280의 습도 오차는 25 °C, 20~80 %RH에서의 값이고 온도는 0~65 °C에서의 값입니다. SHT30의 온도는 0~65 °C, SHT31은 0~90 °C, SHT35는 20~60 °C에서의 값입니다. 범위 밖에서는 데이터시트의 그림을 봅니다.

- **기압이 필요하면 BME280**입니다. 층이 바뀌는 것이나 날씨의 흐름을 볼 때입니다.
- **방의 온도 자체가 중요하면 SHT3x**입니다. BME280의 데이터시트는 자기 온도 센서가 기판의 온도와 자체 발열의 영향을 받아 대개 주변보다 높게 나온다고 적습니다. 기압과 습도를 보정하는 데 먼저 쓰이는 값입니다.
- **센서를 선으로 떼어 놓는다면 SHT3x**입니다. 깨진 값을 CRC로 거를 수 있습니다.

다만 어느 쪽을 골라도 데워진 자리에 두면 소용없습니다. 90 %RH 근처에서는 1 °C 차이가 습도를 5 %RH나 바꿉니다. 이 글의 장비라면 SHT35로 바꾸는 것보다 센서를 레귤레이터에서 떼는 것이 먼저입니다.

이 글의 코드는 PC의 모형으로 확인했고, 실제 센서로 잰 값은 없습니다. 24.5 °C와 43 %는 설명을 위해 고른 예입니다.

## 자주 보는 함정

> ⚠️ `bme280_init()`이 -1을 돌려줌

`0xD0`에서 `0x60`을 읽지 못했습니다. `0x58`이면 습도가 없는 BMP280이 달린 모듈입니다. `0x00`이나 `0xFF`면 CS와 MISO의 배선을 봅니다.

> ⚠️ normal 모드에서 `0xF5`를 바꿈

데이터시트는 normal에서 쓴 `0xF5` 값이 무시될 수 있다고 적습니다. 필터를 바꾸려면 sleep으로 돌린 뒤 씁니다. 위 코드는 리셋 직후에 써서 이 문제가 없습니다.

> ⚠️ CRC가 틀린 값을 0으로 바꿔 기록

기록에 0 °C가 섞이면 나중에 진짜 값과 구분하지 못합니다. -2가 오면 다시 재고, 계속되면 "값 없음"으로 남깁니다.

## 정리

- 상대 습도는 센서의 온도에 따라 달라집니다. 두 센서를 비교할 때는 이슬점으로 바꿔 봅니다.
- 이슬점이 같고 온도만 높으면 자리를 고칩니다. 이슬점이 다르면 온도만 고치는 코드와 놓인 곳, 변환을 보고 센서는 마지막에 의심합니다.
- 변환은 데이터시트의 예제 값으로 PC에서 먼저 확인합니다. `t_fine`이나 설정 순서가 틀려도 그럴듯한 값이 나옵니다.
- 기압이 필요하면 BME280, 온습도의 정확도와 전송 검사가 필요하면 SHT3x입니다.

다음 편은 [5-09: IMU 센서](/blog/embedded/modern-recipes/part5-09-imu-sensor)입니다. 한 번에 여러 바이트를 읽는 방법은 같고, 1초에 100번 읽으므로 읽는 시점을 센서의 신호에 맞춘다는 점이 다릅니다.

## 참고 자료

- [Bosch BME280 데이터시트](https://www.bosch-sensortec.com/media/boschsensortec/downloads/datasheets/bst-bme280-ds002.pdf) 1.24판(BST-BME280-DS001-24, 2024년 2월) — 1장은 오차, 3.3절은 동작 모드, 4.2절은 보정값과 식, 5.4절은 레지스터, 6장은 주소와 SPI 모드, 9.1절은 측정 시간
- [Bosch BMP280 데이터시트](https://www.bosch-sensortec.com/media/boschsensortec/downloads/datasheets/bst-bmp280-ds001.pdf) 1.26판 — 3.12절은 정답이 있는 계산 예
- [Sensirion SHT3x-DIS 데이터시트](https://sensirion.com/file/datasheet_sht3x_digital) 7.1판(2025년 12월) — Table 1·2는 오차, Table 4는 측정 시간, Table 8은 주소, 4.3절은 명령, 4.12절은 CRC
- [Sensirion 이슬점 계산 안내](https://ts-ess-common.lsst.io/_downloads/421a976b01f93e168e9a41f8e63ee261/dewpoint_magnus_formula.pdf) — `dewpoint.py`가 쓰는 식과 상수(-45~60 °C)
- [Sensirion 온습도 센서 설계 안내](https://mouser.com/pdfDocs/sensirion-ht-design-guide.pdf) 2판(2024년 3월) — 1.1절은 온도와 상대 습도의 관계, 3장은 센서를 열에서 떼는 방법

## 관련 항목

- [5-07: TFT 디스플레이](/blog/embedded/modern-recipes/part5-07-tft-display) — 잰 값을 그래프로 보여 줄 화면
- [4-08: SPI 드라이버](/blog/embedded/modern-recipes/part4-08-spi-driver) — `spi_xfer8()`과 클록 선택
- [4-09: I2C 드라이버](/blog/embedded/modern-recipes/part4-09-i2c-driver) — 센서가 답하지 않을 때의 처리
