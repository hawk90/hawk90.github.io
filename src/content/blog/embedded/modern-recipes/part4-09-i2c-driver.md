---
title: "I2C 드라이버 구현 — STM32F405/407 Master·Repeated START·Clock Stretching·Bus Recovery"
slug: "embedded/modern-recipes/part4-09-i2c-driver"
date: 2026-04-13T09:43:00
description: "센서 선이 빠지면 메인 루프까지 멈추는 I2C 코드를 고칩니다. 어떤 고장에서도 돌아와 이유를 알려 주는 STM32F405/407 드라이버를 만들고, 마지막 바이트의 ACK와 STOP 순서, 오류마다 다시 시도할지 복구할지 정하는 기준을 다룹니다."
series: "Modern Embedded Recipes"
seriesOrder: 43
tags: [recipes, bare-metal, i2c]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **"I2C 드라이버의 일은 값을 읽는 것이 아니라 반드시 돌아오는 것입니다."** 모든 기다림에 끝을 두고, 돌아온 이유에 따라 다시 할지 버스를 복구할지 정합니다.

## 어떤 상황에서 쓰나

STM32F407 보드가 온습도 센서 BME280의 값을 읽어 화면에 보여 줍니다. 책상에서는 며칠을 돌려도 문제가 없었습니다. 현장에서는 센서 케이블이 한 번 빠지자 화면도 버튼도 모두 멈췄습니다. 케이블을 다시 꽂아도 그대로이고 전원을 껐다 켜야 돌아옵니다.

원인은 이런 코드입니다.

```c
I2C1->DR = 0x76 << 1;
while (!(I2C1->SR1 & I2C_SR1_ADDR)) { }     /* waits for an answer that never comes */
```

`ADDR`은 센서가 대답했을 때만 1이 됩니다. 센서가 없으면 대신 `AF`라는 다른 비트가 1이 되는데, 이 루프는 그것을 보지 않습니다. 센서 하나의 고장이 제품 전체의 고장이 됩니다.

이 글은 I2C1을 쓰는 드라이버를 만듭니다. 목표는 세 가지입니다.

- 센서가 없거나, 선이 눌려 있거나, 전송 도중에 끊겨도 정해진 시간 안에 돌아옵니다.
- 왜 실패했는지를 값으로 알려 줍니다.
- 한 바이트든 여러 바이트든 마지막에 버스를 깨끗하게 놓습니다.

신호의 모양, 풀업 저항, 선이 눌리는 이유는 [1-06](/blog/embedded/modern-recipes/part1-06-i2c-hardware)에서 다뤘습니다. 이 글은 controller가 하나인 버스에서 기다리면서 읽는 방식(polling)입니다. 레지스터의 동작은 레퍼런스 매뉴얼 RM0090 Rev 23의 27장을 따랐습니다.

## 핵심 개념: 하드웨어가 한 걸음 가고 기다립니다

F4의 I2C 주변장치는 전송을 끝까지 알아서 하지 않습니다. 한 단계를 마치면 상태 레지스터 `SR1`의 비트를 1로 만들고, 소프트웨어가 다음 일을 시킬 때까지 SCL을 low로 잡고 기다립니다.

![I2C 전송. START, 주소와 ACK, 데이터와 ACK, STOP 순서로 이어진다](/images/blog/modern-recipes/diagrams/part4-09-i2c-transaction.svg)

| 단계 | 1이 되는 비트 | 할 일 |
|---|---|---|
| START를 냄 | `SB` | `DR`에 주소를 씀 |
| 주소에 ACK가 옴 | `ADDR` | `SR1`을 읽고 `SR2`를 읽음. 이때 다음 바이트가 시작됨 |
| 보낼 자리가 빔 | `TXE` | `DR`에 다음 바이트를 씀 |
| 받은 바이트가 있음 | `RXNE` | `DR`을 읽음 |
| 두 자리가 모두 참(수신) 또는 모두 빔(송신) | `BTF` | 급하지 않음. SCL이 멈춰 있음 |
| ACK가 오지 않음 | `AF` | STOP을 내고 그만둠 |
| 다른 쪽이 선을 움직임 | `ARLO` | 그만둠. 선은 이미 놓였음 |

받는 자리가 두 개라는 점이 중요합니다. `DR`과 그 뒤의 시프트 레지스터입니다. `RXNE`는 하나가 찼다는 뜻이고 **그 사이에도 다음 바이트는 들어오고 있습니다.** `BTF`는 둘 다 차서 더 들어올 수 없다는 뜻입니다. 시간에 쫓기지 않고 다음 일을 정할 수 있는 순간은 `BTF`입니다.

SCL을 센서가 잡고 있을 수도 있습니다. 데이터를 준비할 시간을 버는 것으로 clock stretching이라고 합니다. 정상 동작이지만, 센서가 죽은 채로 잡고 있어도 겉보기는 똑같습니다. 둘을 가르는 것은 시간뿐이라 **모든 기다림에 제한 시간**을 둡니다.

## 돌아오는 이유를 먼저 정합니다

함수보다 반환값을 먼저 정합니다. 부르는 쪽이 할 일이 다르면 값도 달라야 합니다.

```c title="i2c.h"
#pragma once
#include <stddef.h>
#include <stdint.h>

enum {
    I2C_OK = 0,
    I2C_TIMEOUT = -1,       /* a flag never came: SCL held low, or no clock */
    I2C_NACK = -2,          /* nobody answered, or the target refused a byte */
    I2C_BUSY = -3,          /* the bus was not free before START */
    I2C_SDA_LOW = -4,       /* recovery: SDA still low after 9 clocks */
    I2C_SCL_LOW = -5,       /* recovery: SCL does not rise */
    I2C_BUS_ERROR = -6,     /* arbitration lost: something else drove SDA */
};

void i2c_init_fm(void);     /* I2C1 at 400 kHz, PB8 SCL, PB9 SDA */
int  i2c_write(uint8_t addr7, const uint8_t *data, size_t n);
int  i2c_read(uint8_t addr7, uint8_t *buf, size_t n);
int  i2c_read_reg(uint8_t addr7, uint8_t reg, uint8_t *buf, size_t n);
int  i2c_bus_recover(void);
```

`addr7`은 데이터시트에 적힌 7비트 주소입니다. 읽기·쓰기 비트를 붙이려고 왼쪽으로 한 칸 미는 일은 드라이버가 합니다. ST의 HAL은 반대로 이미 민 값을 받으므로, 코드를 옮길 때 두 번 밀거나 한 번도 밀지 않는 실수가 자주 납니다.

## 초기화와 쓰기

핀은 open-drain으로 두고 보드의 외부 풀업을 씁니다. `gpio.h`는 [4-03](/blog/embedded/modern-recipes/part4-03-gpio-driver)의 것이고 `millis()`는 [4-06](/blog/embedded/modern-recipes/part4-06-systick-timer)의 것입니다. 클록은 [4-04](/blog/embedded/modern-recipes/part4-04-clock-setup)의 168 MHz 설정이라 I2C가 받는 PCLK1은 42 MHz입니다.

여기서 볼 것은 `wait_sr1()`입니다. 이 드라이버에서 기다리는 곳은 이 함수와 `wait_idle()` 둘뿐이고, 둘 다 끝이 있습니다.

```c title="i2c.c (1/3)"
#include "stm32f4xx.h"
#include "gpio.h"                                   /* 4-03 */
#include "i2c.h"

uint32_t millis(void);                              /* 4-06 */
#define I2C_TIMEOUT_MS 50

void i2c_init_fm(void)
{
    RCC->APB1ENR |= RCC_APB1ENR_I2C1EN;
    RCC->AHB1ENR |= RCC_AHB1ENR_GPIOBEN;
    (void)RCC->AHB1ENR;

    const gpio_config_t pin = { .mode = GPIO_MODE_AF, .otype = GPIO_OTYPE_OD,
                                .speed = GPIO_SPEED_MED, .af = 4 };
    gpio_init(GPIOB, 8, &pin);                      /* external pull-ups on both */
    gpio_init(GPIOB, 9, &pin);

    I2C1->CR1   = I2C_CR1_SWRST;                    /* also clears a stuck BUSY */
    I2C1->CR1   = 0;
    I2C1->OAR1  = 1u << 14;                         /* RM0090: keep this bit at 1 */
    I2C1->CR2   = 42;                               /* PCLK1 in MHz */
    I2C1->CCR   = I2C_CCR_FS | 35;                  /* 42 MHz / (3 x 35) = 400 kHz */
    I2C1->TRISE = 13;                               /* 42 x 0.3 us + 1 */
    I2C1->CR1   = I2C_CR1_PE;
}

/* Every wait in this driver ends here: flag, error or time. */
static int wait_sr1(uint32_t flag)
{
    uint32_t start = millis();
    for (;;) {
        uint32_t sr1 = I2C1->SR1;
        if (sr1 & I2C_SR1_ARLO) return I2C_BUS_ERROR;
        if (sr1 & I2C_SR1_AF) return I2C_NACK;
        if (sr1 & flag) return I2C_OK;
        if (millis() - start > I2C_TIMEOUT_MS) return I2C_TIMEOUT;
    }
}

/* Wait until the last STOP is on the wire. CR1 must not be written before that. */
static int wait_idle(void)
{
    uint32_t start = millis();
    while ((I2C1->CR1 & I2C_CR1_STOP) || (I2C1->SR2 & I2C_SR2_BUSY))
        if (millis() - start > I2C_TIMEOUT_MS) return I2C_BUSY;
    I2C1->CR1 &= ~I2C_CR1_POS;                      /* left over from a 2-byte read */
    I2C1->SR1 = 0;                                  /* old AF, ARLO, BERR */
    return I2C_OK;
}

static int fail(int err)                            /* leave the bus, keep the reason */
{
    if (err != I2C_BUS_ERROR && !(I2C1->CR1 & I2C_CR1_STOP)) I2C1->CR1 |= I2C_CR1_STOP;
    return err;
}

/* START or repeated START, then the address. ADDR is set on success, not cleared. */
static int start(uint8_t addr7, uint32_t read)
{
    I2C1->CR1 |= I2C_CR1_START;
    int e = wait_sr1(I2C_SR1_SB);
    if (e) return e;
    I2C1->DR = (uint32_t)addr7 << 1 | read;
    return wait_sr1(I2C_SR1_ADDR);
}

static void clear_addr(void) { (void)I2C1->SR1; (void)I2C1->SR2; }

static int send(const uint8_t *data, size_t n)      /* returns with SCL held low */
{
    for (size_t i = 0; i < n; i++) {
        int e = wait_sr1(I2C_SR1_TXE);
        if (e) return e;
        I2C1->DR = data[i];
    }
    return n ? wait_sr1(I2C_SR1_BTF) : I2C_OK;      /* the last byte and its ACK */
}

int i2c_write(uint8_t addr7, const uint8_t *data, size_t n)
{
    int e = wait_idle();
    if (e) return e;
    if ((e = start(addr7, 0))) return fail(e);
    clear_addr();
    if ((e = send(data, n))) return fail(e);
    I2C1->CR1 |= I2C_CR1_STOP;
    return I2C_OK;
}
```

- **오류를 원하는 비트보다 먼저 봅니다.** 원하는 비트만 보면 처음의 멈추는 코드와 같아집니다.
- **STOP은 요청이지 완료가 아닙니다.** `CR1`의 `STOP`에 1을 쓰면 실제 STOP은 조금 뒤에 나가고 비트는 그때 지워집니다. 매뉴얼은 그 전에 `CR1`에 쓰지 말라고 합니다. STOP이 한 번 더 나갈 수 있기 때문입니다. 그래서 다음 전송을 시작할 때 `wait_idle()`이 먼저 기다리고, `CR1`을 고치는 일은 그 뒤에 합니다.
- **실패해도 STOP을 냅니다.** 그냥 돌아가면 버스가 계속 사용 중으로 남아 다음 전송이 모두 실패합니다. `ARLO`만 예외입니다. 주변장치가 이미 선을 놓고 물러났으므로 STOP을 요청하지 않습니다.

`CCR`은 SCL의 속도입니다. 이 설정에서 SCL은 low가 `CCR`의 두 배, high가 한 배이므로 한 주기가 PCLK1의 3 × 35 = 105클록, 42 MHz에서 2.5 µs입니다. 계산은 400 kHz이지만 실제 속도는 풀업의 상승 시간에 따라 달라지므로 파형으로 확인합니다.

센서나 풀업 때문에 standard mode로 낮추려면 이렇게 바꿉니다. 100 kHz가 아니라 88 kHz인 것은 errata 때문입니다. ES0182의 2.10.4절은 88~100 kHz이면서 상승 시간이 300 ns를 넘거나 센서가 clock stretching을 하면 repeated START의 준비 시간이 규격에 조금 못 미칠 수 있다고 적고, 88 kHz로 낮추거나 fast mode를 쓰라고 합니다.

```c
I2C1->CCR   = 239;      /* standard mode: 42 MHz / (2 x 88 kHz), no FS bit */
I2C1->TRISE = 43;       /* 42 x 1.0 us + 1 */
```

두 레지스터는 `PE`가 0일 때 씁니다. 다른 PCLK1에서는 `CR2`까지 셋을 모두 다시 계산합니다.

## 읽기: 마지막 바이트가 어렵습니다

센서의 값을 읽을 때는 레지스터 번호를 쓰고, STOP 없이 다시 START를 내고(repeated START), 데이터를 받습니다. 중간에 STOP을 내도 되는 센서가 많지만, 그 틈에 다른 태스크가 버스를 쓰면 엉뚱한 레지스터를 읽게 됩니다.

받는 쪽은 바이트마다 ACK를 보냅니다. **마지막 바이트에는 ACK를 보내지 않습니다(NACK).** ACK를 받은 센서는 다음 바이트의 첫 비트를 SDA에 올리는데, 그 비트가 0이면 SDA가 low로 남아 STOP을 만들 수 없습니다. 그래서 마지막 바이트가 끝나기 **전에** ACK를 꺼야 하고, 필요 없는 바이트가 시작되기 전에 STOP을 요청해야 합니다. 바이트 수에 따라 그 순간이 다릅니다.

![수신 바이트 수에 따른 순서. 1바이트는 주소 뒤에 ACK를 끄고 ADDR을 지우고 STOP. 2바이트는 POS를 켜고 두 바이트가 찬 뒤 STOP. 3바이트 이상은 마지막 바이트 전에 ACK를 끄고 다 받은 뒤 STOP](/images/blog/modern-recipes/diagrams/part4-09-last-bytes.svg)

화살표는 모두 SCL이 멈춰 있는 자리입니다. 거기서 하면 소프트웨어가 늦어도 안전합니다.

- **3바이트 이상**: 세 개가 남았을 때 `RXNE`가 아니라 `BTF`를 기다립니다. 두 바이트가 자리를 채워 마지막 바이트는 아직 시작되지 않았습니다. 여기서 ACK를 끄고 하나를 읽어 자리를 비우면 마지막 바이트가 NACK와 함께 들어옵니다.
- **2바이트**: 주소 다음에 바로 두 바이트가 들어와 끼어들 자리가 없습니다. `POS` 비트를 켜면 ACK 설정이 지금 바이트가 아니라 **다음** 바이트에 적용됩니다. 첫째는 ACK, 둘째는 NACK가 됩니다.
- **1바이트**: `ADDR`을 지우는 순간 그 바이트가 시작되므로, 미리 ACK를 끄고 지운 직후 STOP을 요청합니다. 여기만 시간에 쫓깁니다. 그 사이에 긴 인터럽트가 끼면 한 바이트가 더 들어오므로 두 줄 동안 인터럽트를 막습니다.

```c title="i2c.c (2/3)"
static int receive(uint8_t addr7, uint8_t *buf, size_t n)
{
    int e;
    if (n > 1) I2C1->CR1 |= I2C_CR1_ACK;
    if ((e = start(addr7, 1))) return fail(e);

    if (n == 1) {
        I2C1->CR1 &= ~I2C_CR1_ACK;                  /* before ADDR is cleared */
        uint32_t masked = __get_PRIMASK();
        __disable_irq();
        clear_addr();                               /* the byte starts here */
        I2C1->CR1 |= I2C_CR1_STOP;                  /* must land during that byte */
        __set_PRIMASK(masked);
        if ((e = wait_sr1(I2C_SR1_RXNE))) return fail(e);
        buf[0] = (uint8_t)I2C1->DR;
        return I2C_OK;
    }
    if (n == 2) {
        I2C1->CR1 = (I2C1->CR1 & ~I2C_CR1_ACK) | I2C_CR1_POS;   /* NACK the second */
        clear_addr();
    } else {
        clear_addr();
        for (; n > 3; n--) {
            if ((e = wait_sr1(I2C_SR1_RXNE))) return fail(e);
            *buf++ = (uint8_t)I2C1->DR;
        }
        if ((e = wait_sr1(I2C_SR1_BTF))) return fail(e);        /* two bytes in, clock stopped */
        I2C1->CR1 &= ~I2C_CR1_ACK;                              /* NACK the last one */
        *buf++ = (uint8_t)I2C1->DR;                             /* lets the last one in */
    }
    if ((e = wait_sr1(I2C_SR1_BTF))) return fail(e);            /* all in, clock stopped */
    I2C1->CR1 |= I2C_CR1_STOP;
    *buf++ = (uint8_t)I2C1->DR;
    *buf   = (uint8_t)I2C1->DR;
    return I2C_OK;
}

int i2c_read(uint8_t addr7, uint8_t *buf, size_t n)
{
    if (n == 0) return I2C_OK;
    int e = wait_idle();
    return e ? e : receive(addr7, buf, n);
}

int i2c_read_reg(uint8_t addr7, uint8_t reg, uint8_t *buf, size_t n)
{
    if (n == 0) return I2C_OK;
    int e = wait_idle();
    if (e) return e;
    if ((e = start(addr7, 0))) return fail(e);
    clear_addr();
    if ((e = send(&reg, 1))) return fail(e);
    return receive(addr7, buf, n);                  /* repeated START: no STOP between */
}
```

## 버스를 되살립니다

센서가 0을 내보내던 중에 MCU만 리셋되면, 센서는 SDA를 low로 잡은 채 다음 클록을 기다립니다. I2C 주변장치를 다시 초기화해도 센서의 상태는 바뀌지 않습니다. SCL을 손으로 흔들어 센서가 그 바이트를 끝내게 해야 합니다.

클록을 몇 번, 어떤 순서로 내야 하는지와 그 이유는 [1-06의 복구 코드](/blog/embedded/modern-recipes/part1-06-i2c-hardware#버스를-되살리는-코드)에서 만들고 시험했습니다. 여기서는 그 파일 `i2c_recover.h`, `i2c_recover.c`와 `stm32-i2c1.c`를 프로젝트에 넣고 핀을 넘겨줍니다. 이 코드가 쓰는 `delay_us_dwt()`를 위해 부팅할 때 `dwt_init()`을 한 번 부릅니다(4-06).

```c title="i2c.c (3/3)"
#include "i2c_recover.h"                            /* 1-06, with stm32-i2c1.c */
extern const struct i2c_pins i2c1_pins;

int i2c_bus_recover(void)
{
    I2C1->CR1 &= ~I2C_CR1_PE;                       /* let go of both lines */
    GPIOB->BSRR = 1u << 8 | 1u << 9;                /* ODR = 1 before output mode */
    const gpio_config_t pin = { .mode = GPIO_MODE_OUTPUT, .otype = GPIO_OTYPE_OD };
    gpio_init(GPIOB, 8, &pin);
    gpio_init(GPIOB, 9, &pin);

    switch (i2c_recover(&i2c1_pins)) {
    case I2C_SCL_STUCK: return I2C_SCL_LOW;
    case I2C_SDA_STUCK: return I2C_SDA_LOW;
    default: i2c_init_fm(); return I2C_OK;
    }
}
```

순서를 지킬 곳은 둘입니다. 주변장치를 먼저 꺼야 같은 선을 둘이 움직이지 않습니다. 핀을 출력으로 바꾸기 전에 `BSRR`로 1을 써 두어야 합니다. 출력 레지스터의 초기값은 0이라, 먼저 바꾸면 MCU가 스스로 SDA를 눌러 복구가 항상 실패합니다.

## 다시 할까, 복구할까

반환값을 받아 할 일을 정합니다. 무조건 다시 하는 것은 해결이 아닙니다. 없는 센서를 계속 부르면 메인 루프의 시간만 씁니다.

```c title="i2c_policy.c"
#include "i2c.h"

/* One retry, and only when a retry can help. */
int i2c_read_reg_safe(uint8_t addr7, uint8_t reg, uint8_t *buf, size_t n)
{
    int e = i2c_read_reg(addr7, reg, buf, n);
    if (e == I2C_OK || e == I2C_NACK) return e;     /* the bus is fine */
    int r = i2c_bus_recover();
    if (r) return r;                                /* wiring or a dead chip */
    return i2c_read_reg(addr7, reg, buf, n);
}
```

| 반환값 | 뜻 | 할 일 |
|---|---|---|
| `I2C_NACK` | 버스는 정상이고 대답할 장치가 없음 | 복구하지 않음. 이번 값을 버리고 다음 주기에 다시 |
| `I2C_TIMEOUT` | SCL이 멈춤 | 복구하고 한 번 더 |
| `I2C_BUSY` | 지난 전송이 끝나지 않았거나 SDA가 눌림 | 복구하고 한 번 더 |
| `I2C_BUS_ERROR` | 드라이버가 1을 냈는데 선이 0 | 복구하고 한 번 더. 반복되면 배선과 잡음 |
| `I2C_SDA_LOW`, `I2C_SCL_LOW` | 복구로도 풀리지 않음 | 센서의 리셋 핀이나 전원을 끊었다 켬. 없으면 고장으로 표시 |

선이 한 번 막혔을 때 돌아오기까지의 시간도 어림할 수 있습니다. 기다림 하나가 50 ms이므로 복구하고 다시 해도 막히면 100 ms를 조금 넘습니다. 화면이 멈춘 것처럼 보이지 않게 하려면 제한 시간을 줄입니다. 400 kHz에서 한 바이트는 약 23 µs이므로, 센서의 데이터시트에 적힌 가장 긴 clock stretching보다 몇 배만 길면 됩니다. 센서 읽기가 세 번 연달아 실패하면 읽는 주기를 늘려 다른 일에 시간을 돌려줍니다.

메인 루프는 실패해도 다음 일로 넘어갑니다. `uint8_t id; int e = i2c_read_reg_safe(0x76, 0xD0, &id, 1);`처럼 부르고, `e`가 0이 아니면 화면의 값 자리에 `--`와 오류 번호를 표시한 뒤 버튼 처리로 갑니다. 센서가 빠져도 화면과 버튼은 계속 움직입니다.

이 함수들을 `millis()`가 멈추는 곳에서 부르면 제한 시간이 듣지 않습니다. SysTick보다 우선순위가 높거나 같은 인터럽트 핸들러 안, 인터럽트를 막은 구간이 그렇습니다. 읽기는 메인 루프나 태스크에서 합니다.

## 동작을 확인합니다

보드에 올리면 센서보다 먼저 버스를 봅니다. 데이터 없이 주소만 보내면 대답하는 장치를 알 수 있습니다.

```c title="scan"
for (uint8_t a = 0x08; a <= 0x77; a++)
    if (i2c_write(a, NULL, 0) == I2C_OK) printf("0x%02x\n", a);
```

- BME280의 주소(0x76 또는 0x77)가 나오면 배선과 풀업이 맞습니다. 다음으로 ID 레지스터 `0xD0`을 읽어 `0x60`인지 봅니다.
- 아무것도 나오지 않는데 금방 끝나면 모두 NACK입니다. 센서의 전원, 주소 핀, SDA와 SCL이 바뀌었는지 봅니다.
- 주소 하나마다 50 ms씩 걸리면 모두 시간 초과나 `I2C_BUSY`입니다. 멀티미터로 두 선이 전원 전압에 있는지 확인합니다. low라면 풀업이 없거나 어딘가 붙은 것입니다.

그다음 일부러 고장을 냅니다. 읽는 중에 센서의 SDA 선을 뽑고, SCL을 GND에 잠깐 댑니다. 화면이 계속 움직이고 반환값이 위 표와 같으며, 되돌렸을 때 값이 다시 나오면 됩니다. 데이터를 받는 도중에 뽑힌 그 한 번은 오류 없이 `0xFF`가 나올 수 있고, 다음 읽기부터 `I2C_NACK`입니다. 센서에 CRC가 있으면 확인합니다.

### 레지스터 모델로 확인한 것

보드 없이 순서가 맞는지 보려고, RM0090의 설명대로 비트를 바꾸는 간단한 모델을 만들어 컴파일한 드라이버를 명령어 에뮬레이터(Unicorn)에서 실행했습니다. 1~8바이트와 40바이트 읽기, 0~7바이트 쓰기를 두 번씩, 소프트웨어가 버스보다 빠를 때와 여덟 바이트 늦을 때까지 바꿔 가며 돌렸습니다. 모두 맞는 값이 나왔고, 마지막 바이트에만 NACK가 있었으며 STOP은 한 번이었습니다. 버스에 나간 순서를 적으면 이렇습니다. 소문자 `a`는 ACK, `n`은 NACK입니다.

```text
read 3 bytes      S Ad0a D20a Sr Ad1a R20a R21a R22n P      -> 0
no such address   S Ad0n P                                  -> -2
SCL held low      S Ad0a D20a Sr Ad1a R20a                  -> -1
```

순서를 일부러 틀리면 모델에서 이렇게 됐습니다.

| 바꾼 것 | 결과 |
|---|---|
| 세 개 남았을 때 `BTF` 대신 `RXNE`를 기다림 | 3바이트 읽기의 마지막이 `0xFF`. NACK가 한 바이트 일찍 나감 |
| 2바이트에서 `POS`를 켜지 않음 | 첫 바이트에 NACK, 둘째는 `0xFF` |
| 1바이트에서 인터럽트를 막지 않고 늦음 | 값은 맞지만 버스에 한 바이트가 더 나감 |

셋 다 오류 없이 0을 돌려줍니다. **마지막 바이트만 `0xFF`라면 센서가 아니라 이 순서를 의심합니다.** 모델은 매뉴얼의 설명을 옮긴 것이라 실제 칩과 다를 수 있습니다. 신호의 시간과 전압은 보드에서 로직 애널라이저로 확인해야 하고, 이 드라이버를 보드에서 실행하지는 않았습니다.

## 자주 보는 함정

- **디버거로 한 줄씩 넘기면 결과가 달라집니다.** 디버거의 레지스터 창이 `SR1`과 `SR2`를 읽으면 `ADDR`이 지워집니다. I2C 창을 닫고, 멈추는 자리는 전송이 끝난 뒤로 잡습니다.
- **두 태스크가 함께 부릅니다.** 이 드라이버에는 잠금이 없습니다. RTOS에서는 `i2c_read_reg_safe()` 전체를 mutex 하나로 감쌉니다. 읽기와 복구가 따로 잠기면 남의 전송 도중에 핀을 바꾸게 됩니다.
- **MCU가 리셋된 직후에만 실패합니다.** 센서는 리셋되지 않았으므로 전송 도중의 상태로 남아 있습니다. 부팅할 때 `i2c_init_fm()` 대신 `i2c_bus_recover()`를 한 번 부르면 초기화까지 함께 합니다. 이때 GPIOB의 클록을 먼저 켭니다.
- **다른 STM32에 그대로 옮깁니다.** F7, H7, L4 등의 I2C는 `CCR` 대신 `TIMINGR`을 쓰고 바이트 수를 하드웨어가 셉니다. 반환값과 복구의 원칙은 같지만 이 레지스터 코드는 쓸 수 없습니다.

## 정리

- 기다리는 곳을 한두 함수로 모으고, 오류 비트와 제한 시간을 함께 봅니다.
- 마지막 바이트의 ACK와 STOP은 SCL이 멈춰 있는 `BTF`에서 정합니다. 1바이트와 2바이트는 따로 처리합니다.
- NACK면 버스는 정상이므로 다음 주기에 다시 합니다. 시간 초과와 BUSY면 복구하고 한 번만 다시 합니다.
- 복구도 실패하면 소프트웨어로 풀 수 없습니다. 센서의 전원을 끊을 수 있게 보드를 설계해 둡니다.

다음 편은 [4-10: DMA 기초](/blog/embedded/modern-recipes/part4-10-dma-basics)입니다. 여기서는 바이트마다 CPU가 기다렸습니다. 하드웨어가 메모리로 옮기게 하고, 그 버퍼를 언제 CPU가 써도 되는지 정합니다.

## 참고 자료

- [STM32F405/407 레퍼런스 매뉴얼](https://www.st.com/resource/en/reference_manual/dm00031020.pdf) RM0090 Rev 23 — 27.3.3절(controller mode의 순서와 1·2·N바이트 수신), 27.3.4절(오류), 27.6.1절(`CR1`의 `POS`와 STOP 주의), 27.6.8절(`CCR`)
- [I2C-bus specification UM10204 Rev. 7.0](https://www.nxp.com/docs/en/user-guide/UM10204.pdf) — 3.1.16절(버스 복구)
- STM32F405/407 errata ES0182 Rev 19 — 2.10.4절(standard mode의 repeated START)
- [ST HAL v1.8.5 `stm32f4xx_hal_i2c.c`](https://github.com/STMicroelectronics/stm32f4xx-hal-driver/blob/v1.8.5/Src/stm32f4xx_hal_i2c.c) — `HAL_I2C_Master_Receive()`가 같은 세 갈래를 처리하는 코드

## 관련 항목

- [1-06: I2C 하드웨어](/blog/embedded/modern-recipes/part1-06-i2c-hardware) — 값이 가끔 틀릴 때 보는 풀업과 상승 시간, 복구 순서의 실험
- [5-08: 환경 센서](/blog/embedded/modern-recipes/part5-08-environmental-sensors) — 이 드라이버로 SHT30을 읽는 코드와, BME280의 측정값을 온습도로 바꾸는 계산. BME280은 SPI로 읽으므로 I2C로 달았다면 레지스터를 읽고 쓰는 두 함수를 이 글의 것으로 바꿉니다
- [4-08: SPI 드라이버](/blog/embedded/modern-recipes/part4-08-spi-driver) — 더 빠르게 읽어야 하거나 선이 짧을 때의 다른 선택
- [4-12: 워치독](/blog/embedded/modern-recipes/part4-12-watchdog) — 드라이버가 막지 못한 멈춤을 마지막에 잡는 장치
