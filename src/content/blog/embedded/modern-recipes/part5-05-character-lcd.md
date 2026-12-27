---
title: "Character LCD 제어 — HD44780·4-bit Mode·Custom Char"
slug: "embedded/modern-recipes/part5-05-character-lcd"
date: 2026-04-14T09:53:00
description: "전원을 켜면 잘 나오는 문자 LCD가 MCU만 리셋하면 깨지는 이유를 HD44780의 4비트 수신 방식에서 찾습니다. 어느 상태에서든 되살아나는 초기화, 사용자 글자, PCF8574 I2C 배선까지 한 드라이버로 만듭니다."
series: "Modern Embedded Recipes"
seriesOrder: 53
tags: [recipes, peripheral, lcd]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **"HD44780은 한 바이트를 둘로 나눠 받습니다. 초기화는 그 나눔의 경계를 다시 맞추는 일입니다."** 전원 직후만 생각한 초기화는 MCU만 리셋했을 때 깨집니다.

## 어떤 상황에서 쓰나

전압계의 측정값을 16×2 문자 LCD에 띄웁니다. 전원을 켜면 `Volt 1.25`가 잘 나옵니다. 그런데 디버거로 펌웨어를 다시 올리거나 리셋 버튼을 누르면 화면이 옛날 값에 멈추거나 엉뚱한 글자가 나옵니다. 전원을 뺐다 꽂으면 또 멀쩡합니다.

코드는 같은데 결과가 다른 이유는 LCD에 있습니다. MCU는 리셋됐지만 LCD는 전원이 끊기지 않아 하던 일을 기억합니다. 이 글은 이 증상을 따라가며 HD44780 호환 LCD(Liquid Crystal Display)의 드라이버를 만듭니다. MCU는 STM32F407이고, GPIO 6개로 연결하는 방법과 PCF8574로 I2C 두 선에 연결하는 방법을 다룹니다.

## 핵심 개념

### 선 여섯 개로 충분합니다

HD44780은 화면의 글자를 스스로 기억하는 컨트롤러입니다. MCU는 바뀐 글자만 보냅니다. 이 글의 배선은 다음과 같습니다. 전원과 명암(VO), 백라이트는 모듈의 문서를 따릅니다.

| STM32F407 | LCD | 하는 일 |
|---|---|---|
| PA0 | RS | 0이면 명령, 1이면 글자 |
| PA1 | E | 1에서 0으로 내려갈 때 LCD가 핀을 읽음 |
| PB0~PB3 | DB4~DB7 | 데이터 4비트 |
| GND | R/W | 쓰기만 함 |

DB0~DB3은 4비트 방식에서 쓰지 않으므로 연결하지 않습니다.

LCD를 5 V로, MCU를 3.3 V로 돌려도 이 배선은 됩니다. LCD는 전원 4.5~5.5 V에서 2.2 V 이상을 1로 읽고, STM32F407은 VDD가 3.3 V일 때 8 mA를 내보내면서도 2.9 V 이상을 냅니다. 반대로 LCD를 읽으면 LCD가 5 V 쪽으로 핀을 올립니다. PB0~PB3은 5 V를 견디는 FT 핀이라 내부 풀업·풀다운을 끈 상태에서는 괜찮지만, 다른 핀으로 옮긴다면 DS8626의 핀 표에서 `FT`를 확인합니다. R/W를 GND에 묶으면 이 문제가 생기지 않습니다.

### 한 바이트를 두 번에 나눠 받습니다

글자 `H`는 `0x48`입니다. 상위 4비트 `0100`을 핀에 놓고 E를 한 번 내리고, 하위 4비트 `1000`을 놓고 또 한 번 내립니다. 점선이 LCD가 핀을 읽는 순간입니다.

![HD44780에 글자 H를 보내는 신호. RS가 1이 된 뒤 E가 두 번 올라갔다 내려간다. 첫 번째 하강에서 상위 4비트 0100을, 두 번째 하강에서 하위 4비트 1000을 읽고, 그 뒤 37 µs 동안 실행한다](/images/blog/modern-recipes/diagrams/part5-05-nibble-timing.svg)

신호의 간격마다 최소값이 있습니다. tDSW와 tcycE는 그림에 따로 표시하지 않았습니다. LCD의 전원이 낮을수록 느립니다.

| 간격 | 뜻 | 2.7~4.5 V | 4.5~5.5 V |
|---|---|---:|---:|
| tAS | RS를 놓고 E를 올리기까지 | 60 ns | 40 ns |
| PWEH | E를 1로 두는 시간 | 450 ns | 230 ns |
| tDSW | 데이터를 놓고 E를 내리기까지 | 195 ns | 80 ns |
| tH | E를 내리고 데이터를 유지하는 시간 | 10 ns | 10 ns |
| tcycE | E를 올리고 다음에 올리기까지 | 1000 ns | 500 ns |

모두 1 µs 이하이므로 코드에서는 단계마다 1 µs를 기다립니다.

두 번째 하강이 끝나면 LCD는 받은 명령을 실행합니다. 이 동안 온 명령은 받지 않습니다. 대부분 37 µs이고, 커서를 처음으로 돌리는 Return home은 1.52 ms입니다. 내부 발진기가 270 kHz일 때의 값입니다. 데이터시트가 허용하는 가장 느린 발진기는 190 kHz이고, 그때는 각각 53 µs와 2.16 ms로 계산됩니다. 그래서 이 글은 60 µs를 기다립니다.

화면을 지우는 Clear display는 이 표에서 시간이 비어 있습니다. 이 글은 느린 발진기의 Return home보다 긴 3 ms 이상을 기다립니다. 문서가 보장한 값은 아니므로, 지운 직후의 글자가 빠지는 모듈이라면 늘립니다. R/W까지 연결했다면 시간을 어림하지 않고 DB7로 나오는 busy 신호가 0이 될 때까지 기다릴 수 있습니다.

### 리셋 뒤에 깨지는 이유

LCD는 "지금 온 4비트가 상위인가 하위인가"를 순서로만 압니다. 알려 주는 선이 따로 없습니다. MCU가 리셋됐을 때 LCD는 세 상태 가운데 하나에 있습니다.

1. **8비트 상태**: 전원을 막 켰을 때입니다. E가 한 번 내려올 때마다 명령 하나로 봅니다.
2. **4비트, 경계에 맞음**: 이전 펌웨어가 바이트를 다 보낸 뒤 리셋됐습니다.
3. **4비트, 반만 받음**: 상위 4비트만 보낸 순간 리셋됐습니다. 다음에 오는 것을 하위로 봅니다.

전원 직후의 상태만 생각하고 "4비트로 바꿔라"(`0010`)부터 보내면 1에서만 맞습니다. 2에서는 `0010`과 다음 4비트가 한 명령으로 묶여 뒤가 모두 한 칸씩 밀립니다.

HD44780U 데이터시트의 초기화 순서는 `0011`을 세 번 보내고 `0010`을 보냅니다. `0011`로 시작하는 명령은 "8비트로 바꿔라"입니다. 세 상태에서 같은 신호가 어떻게 묶이는지 보면 왜 세 번인지 알 수 있습니다.

![0011 세 번과 0010을 세 상태의 LCD가 묶는 방법. 8비트 상태는 하나씩 읽는다. 4비트에서 경계가 맞으면 앞의 둘이, 반만 받은 상태면 뒤의 둘이 8비트로 바꾸는 명령이 된다. 세 번째가 끝나면 모두 8비트 상태다](/images/blog/modern-recipes/diagrams/part5-05-init-align.svg)

맨 아래 줄이 세 번이 필요한 이유입니다. 첫 `0011`은 남아 있던 4비트와 묶여 엉뚱한 명령이 되고, 나머지 둘이 비로소 8비트로 바꿉니다. 셋째가 끝나면 어디서 시작했든 8비트 상태이고, 그때 보낸 `0010`은 언제나 하나로 읽힙니다.

사이의 대기도 정해져 있습니다. LCD의 전원이 4.5 V에 오른 뒤 15 ms(2.7 V 기준이면 40 ms), 첫 `0011` 뒤 4.1 ms, 둘째 뒤 100 µs보다 길게 기다립니다. 첫 대기는 MCU가 아니라 **LCD의 전원**이 오른 때부터 셉니다. LCD의 전원이 늦게 켜지는 보드라면 그만큼 더 기다립니다.

### 글자의 자리

화면 메모리는 DDRAM(Display Data RAM)이고, 첫 줄은 0x00, 둘째 줄은 0x40에서 시작합니다. 줄마다 40칸이 있지만 16×2 모듈에는 앞의 16칸이 보입니다. 첫 줄에 긴 문장을 쓰면 둘째 줄로 넘어가지 않고 보이지 않는 칸에 들어가는 이유입니다.

글자 모양은 CGROM(Character Generator ROM)에 들어 있고, 코드 0~7은 직접 그리는 자리입니다. 그 모양을 담는 메모리가 CGRAM(Character Generator RAM)입니다. 글자 하나가 8바이트이고, 바이트마다 아래 5비트가 가로 점 다섯 개입니다. 비트 4가 맨 왼쪽 점이라 `0x10`은 왼쪽 끝, `0x01`은 오른쪽 끝에 점을 찍습니다. 마지막 줄은 커서와 겹치므로 보통 0으로 둡니다.

## 코드 예제

배선에 달린 부분은 "4비트를 한 번 보내기"뿐입니다. 이것을 따로 떼어 두면 GPIO든 I2C든 나머지 코드가 같습니다.

```c
/* lcd_bus.h: the part that depends on the wiring */
#ifndef LCD_BUS_H
#define LCD_BUS_H
#include <stdint.h>

#define CPU_HZ 168000000u

void lcd_bus_init(void);
void lcd_write4(uint8_t nibble, int rs);           /* one E pulse, 4 bits */

void delay_us_dwt(uint32_t us, uint32_t cpu_hz);   /* 4-06 */
void delay_ms(uint32_t ms);                        /* 4-06, may end up to 1 ms early */
#endif
```

`delay_us_dwt()`와 `delay_ms()`는 [4-06](/blog/embedded/modern-recipes/part4-06-systick-timer)의 함수입니다. `lcd_init()`보다 먼저 [4-04](/blog/embedded/modern-recipes/part4-04-clock-setup)의 `clock_init_168mhz()`, 4-06의 `systick_init_1ms(CPU_HZ)`와 DWT를 켜는 `dwt_init()`을 부릅니다. `dwt_init()`이 빠지면 카운터가 멈춰 있어 첫 µs 대기에서 돌아오지 않습니다.

### 1. GPIO로 보내기

`lcd_write4()`의 네 단계가 위 그림의 순서와 같습니다. `gpio_init()`은 [4-03](/blog/embedded/modern-recipes/part4-03-gpio-driver)의 드라이버입니다.

```c
/* lcd_gpio.c: PA0 = RS, PA1 = E, PB0..PB3 = DB4..DB7, R/W tied to GND */
#include "gpio.h"
#include "lcd_bus.h"

#define RS_PIN 0
#define E_PIN  1

void lcd_bus_init(void) {
    RCC->AHB1ENR |= RCC_AHB1ENR_GPIOAEN | RCC_AHB1ENR_GPIOBEN;
    (void)RCC->AHB1ENR;
    GPIOA->BSRR = (1u << (RS_PIN + 16)) | (1u << (E_PIN + 16));
    gpio_init(GPIOA, RS_PIN, &(gpio_config_t){ .mode = GPIO_MODE_OUTPUT });
    gpio_init(GPIOA, E_PIN,  &(gpio_config_t){ .mode = GPIO_MODE_OUTPUT });
    for (uint8_t pin = 0; pin < 4; pin++)
        gpio_init(GPIOB, pin, &(gpio_config_t){ .mode = GPIO_MODE_OUTPUT });
}

void lcd_write4(uint8_t nibble, int rs) {
    GPIOB->BSRR = ((~nibble & 0xFu) << 16) | (nibble & 0xFu);
    GPIOA->BSRR = rs ? (1u << RS_PIN) : (1u << (RS_PIN + 16));
    delay_us_dwt(1, CPU_HZ);              /* tAS */
    GPIOA->BSRR = 1u << E_PIN;
    delay_us_dwt(1, CPU_HZ);              /* PWEH, tDSW */
    GPIOA->BSRR = 1u << (E_PIN + 16);     /* the LCD reads the pins here */
    delay_us_dwt(1, CPU_HZ);              /* tH, tcycE */
}
```

`lcd_bus_init()`은 핀을 출력으로 바꾸기 전에 E를 0으로 정해 둡니다. 순서가 반대면 핀이 켜지는 순간 E가 움직여 LCD가 4비트를 하나 더 받을 수 있습니다.

### 2. 초기화와 글자 쓰기

`lcd_init()`의 앞 네 줄이 그림의 `0011` 세 번과 `0010`이고, 그 뒤부터 두 번에 나눠 보냅니다.

```c
/* lcd.c: HD44780 commands, the same for both wirings */
#include "lcd_bus.h"

static void lcd_send(uint8_t byte, int rs) {
    lcd_write4(byte >> 4, rs);
    lcd_write4(byte & 0xFu, rs);
    delay_us_dwt(60, CPU_HZ);                      /* 37 us at 270 kHz, 53 us at 190 kHz */
}

static void lcd_cmd(uint8_t cmd) { lcd_send(cmd, 0); }
void lcd_data(uint8_t ch)        { lcd_send(ch, 1); }

void lcd_clear(void) {
    lcd_cmd(0x01);
    delay_ms(4);                                   /* at least 3 ms */
}

void lcd_init(void) {
    lcd_bus_init();
    delay_ms(50);                                  /* > 40 ms after VCC reaches 2.7 V */
    lcd_write4(0x3, 0); delay_ms(6);               /* > 4.1 ms */
    lcd_write4(0x3, 0); delay_us_dwt(150, CPU_HZ); /* > 100 us */
    lcd_write4(0x3, 0); delay_us_dwt(60, CPU_HZ);  /* now 8-bit for sure */
    lcd_write4(0x2, 0); delay_us_dwt(60, CPU_HZ);  /* now 4-bit */

    lcd_cmd(0x28);                                 /* 4-bit, 2 lines, 5x8 dots */
    lcd_cmd(0x08);                                 /* display off */
    lcd_clear();
    lcd_cmd(0x06);                                 /* move right after each write */
    lcd_cmd(0x0C);                                 /* display on, no cursor */
}

void lcd_goto(uint8_t row, uint8_t col) {
    lcd_cmd((uint8_t)(0x80u | ((row ? 0x40u : 0x00u) + col)));
}

void lcd_print(const char *s) {
    while (*s) lcd_data((uint8_t)*s++);
}

void lcd_define_char(uint8_t code, const uint8_t rows[8]) {
    lcd_cmd((uint8_t)(0x40u | (code * 8u)));       /* address counter -> CGRAM */
    for (int i = 0; i < 8; i++) lcd_data(rows[i]);
    lcd_cmd(0x80);                                 /* address counter -> DDRAM */
}
```

4.1 ms가 필요한데 `delay_ms(6)`을 쓴 이유가 있습니다. 4-06의 `delay_ms(n)`은 1 ms 틱의 중간에서 시작하므로 **n − 1 ms만 기다리고 끝날 수 있습니다**. `delay_ms(5)`는 4.0 ms에 끝날 수 있어 모자랍니다. 화면을 지운 뒤의 `delay_ms(4)`도 같은 이유로 3 ms 이상을 뜻합니다.

`lcd_define_char()`의 마지막 줄은 다음 글자가 다시 화면에 써지게 합니다. 빠뜨리면 글자가 CGRAM에 들어가 화면에는 나오지 않고 다른 사용자 글자의 모양이 망가집니다.

쓰는 쪽은 다음과 같습니다. 사용자 글자는 0번도 되지만 1번에 둡니다. 0은 C 문자열의 끝이라 `lcd_print()`로 보낼 수 없기 때문입니다.

```c
static const uint8_t heart[8] = {
    0x00, 0x0A, 0x1F, 0x1F, 0x1F, 0x0E, 0x04, 0x00,
};

void show_voltage(void) {
    lcd_define_char(1, heart);
    lcd_goto(0, 0);
    lcd_print("Volt 1.25 \x01");
}
```

숫자를 갱신할 때는 `lcd_clear()`를 부르지 않고 `lcd_goto()`로 돌아가 같은 자리에 덮어씁니다. 매번 지우면 3 ms 넘게 빈 화면이 보여 깜빡입니다. 자릿수가 줄면 옛 글자가 남으므로 폭을 고정해 뒤를 빈칸으로 채웁니다.

### 3. I2C 두 선으로 보내기

핀이 모자라면 PCF8574를 씁니다. I2C로 받은 바이트를 핀 8개에 그대로 내는 칩입니다. 아래는 P0 = RS, P1 = R/W, P2 = E, P3 = 백라이트, P4~P7 = DB4~DB7로 이어진 보드를 가정합니다. 연결은 보드마다 다르므로 회로도나 테스터로 먼저 확인합니다. 주소는 A2·A1·A0 핀에 따라 0x20~0x27입니다.

이 파일을 `lcd_gpio.c` 대신 넣으면 `lcd.c`는 고치지 않아도 됩니다.

```c
/* lcd_i2c.c: PCF8574 at 0x27. P0 = RS, P1 = R/W, P2 = E, P3 = backlight, P4..P7 = DB4..DB7 */
#include <stddef.h>
#include "gpio.h"
#include "lcd_bus.h"

#define LCD_ADDR  0x27u
#define P_RS      0x01u
#define P_E       0x04u
#define P_LIGHT   0x08u

void i2c_init_fm(void);                                        /* 4-09 */
int  i2c_write(uint8_t addr7, const uint8_t *data, size_t n);  /* 4-09 */

int lcd_i2c_error;                        /* stays 0 while every write is acknowledged */

void lcd_bus_init(void) {
    i2c_init_fm();
    I2C1->CR1  &= ~I2C_CR1_PE;            /* CCR and TRISE need PE = 0 */
    I2C1->CCR   = 210;                    /* 42 MHz / (2 * 210) = 100 kHz */
    I2C1->TRISE = 43;                     /* 42 + 1 */
    I2C1->CR1  |= I2C_CR1_PE;
}

void lcd_write4(uint8_t nibble, int rs) {
    uint8_t v = (uint8_t)((nibble << 4) | P_LIGHT | (rs ? P_RS : 0u));
    uint8_t seq[3] = { v, (uint8_t)(v | P_E), v };             /* set up, E high, E low */
    for (int i = 0; i < 3; i++) {                              /* one transfer per byte */
        int rc = i2c_write(LCD_ADDR, &seq[i], 1);
        if (rc != 0) lcd_i2c_error = rc;
    }
}
```

`i2c_init_fm()`과 `i2c_write()`는 [4-09](/blog/embedded/modern-recipes/part4-09-i2c-driver)의 함수입니다. 그 초기화는 400 kHz인데 PCF8574는 100 kHz까지이므로 두 레지스터를 바꿨습니다.

세 바이트를 한 번에 보내지 않은 데에도 이유가 있습니다. TI 문서는 이어 보낸 바이트를 칩이 무시한다고 적으면서(SCPS068K 7.3.1절), 쓰기 그림(7.4절)에서는 둘째 바이트도 핀으로 내보냅니다. NXP 문서는 이어 보내는 바이트의 수에 제한이 없다고 적습니다(Rev. 5 8.2절). 무시하는 칩이라면 E가 올라가지 않습니다. 한 번에 한 바이트씩 보내면 어느 쪽이든 동작합니다.

E 앞뒤의 1 µs 대기는 필요 없습니다. 한 번 쓰는 데 주소와 데이터를 합쳐 18클록, 100 kHz에서 180 µs가 걸려 저절로 넘습니다. 대신 화면이 느려집니다.

| | GPIO | PCF8574 |
|---|---:|---:|
| MCU 핀 | 6개 | 2개, 다른 I2C 칩과 공유 |
| 32글자를 쓰는 시간(계산값) | 2.1 ms | 36 ms 이상 |
| 확장 칩이 없거나 주소가 틀렸을 때 | 해당 없음 | `lcd_i2c_error`로 앎. LCD만 떨어진 것은 모름 |

측정값을 1초에 몇 번 바꾸는 화면이면 I2C로 충분합니다. 표의 36 ms는 SCL 클록만 센 값이라 실제로는 더 걸립니다. 그동안 다른 일을 못 하는 것이 문제라면 바뀐 글자만 보내거나 GPIO를 씁니다.

PCF8574를 5 V로 돌린다면 I2C 선의 전압도 봅니다. 입력 1의 기준이 전원의 0.7배, 즉 3.5 V라 3.3 V로 풀업한 선은 기준에 못 미칩니다. 5 V로 풀업하면 되고, 4-09가 쓰는 PB8·PB9는 FT 핀이라 견딥니다. 이때 STM32의 내부 풀업은 끕니다. 같은 버스에 5 V를 못 견디는 센서가 있으면 레벨 변환기가 필요합니다.

## 측정 / 동작 확인

### 세 상태에서 모두 살아나는지

LCD를 정확히 반 바이트만 받은 상태로 만들기는 어렵습니다. 그래서 LCD의 수신 규칙을 흉내 낸 모형을 PC에 만들고, 드라이버를 그대로 연결했습니다. 세 상태마다 `0011`을 0번부터 3번까지 보내 봅니다. 반만 받은 상태는 남아 있을 수 있는 4비트 16가지를 다 시험합니다.

<details>
<summary><code>lcd_host.c</code>와 빌드 방법</summary>

```c
/* lcd_host.c: run lcd.c against a small HD44780 model */
#include <stdio.h>
#include <string.h>
#include "lcd.c"
#include "lcd_gpio.c"

port_t PA, PB;

static struct {
    int four_bit, half, high;        /* half: a high nibble is waiting for its pair */
    int cgram_sel, ac, on;
    uint8_t ddram[0x80], cgram[64];
    double busy_until;
} lcd;
static double now_us;
static int early;                    /* bytes that arrived while the LCD was busy */

static void execute(int rs, uint8_t b) {
    double t = 53;                   /* slowest oscillator, 190 kHz */
    if (now_us < lcd.busy_until) { early++; return; }
    if (rs) {
        if (lcd.cgram_sel) lcd.cgram[lcd.ac & 63] = b;
        else               lcd.ddram[lcd.ac & 127] = b;
        lcd.ac++;
    }
    else if (b & 0x80) { lcd.cgram_sel = 0; lcd.ac = b & 0x7F; }
    else if (b & 0x40) { lcd.cgram_sel = 1; lcd.ac = b & 0x3F; }
    else if (b & 0x20) { lcd.four_bit = !(b & 0x10); lcd.half = 0; }
    else if (b & 0x10) { }                          /* cursor or display shift */
    else if (b & 0x08) { lcd.on = b >> 2 & 1; }
    else if (b & 0x04) { }                          /* entry mode: increment assumed */
    else if (b & 0x02) { lcd.cgram_sel = 0; lcd.ac = 0; t = 2160; }
    else if (b & 0x01) { memset(lcd.ddram, ' ', 128); lcd.cgram_sel = 0; lcd.ac = 0; t = 2160; }
    lcd.busy_until = now_us + t;
}

static void e_falls(void) {
    int rs = PA.ODR & 1, nib = PB.ODR & 0xF;
    if (!lcd.four_bit)  execute(rs, (uint8_t)(nib << 4 | 0xF));   /* DB0-3 pulled up */
    else if (!lcd.half) { lcd.high = nib; lcd.half = 1; }
    else                { lcd.half = 0; execute(rs, (uint8_t)(lcd.high << 4 | nib)); }
}

static void apply(port_t *p) {
    int e = PA.ODR >> 1 & 1;
    p->ODR = (p->ODR & ~(p->BSRR >> 16)) | (p->BSRR & 0xFFFF);
    p->BSRR = 0;
    if (p == &PA && e && !(PA.ODR >> 1 & 1)) e_falls();
}

/* Pins change between delays, so each delay first applies the last BSRR writes. */
void delay_us_dwt(uint32_t us, uint32_t hz) { (void)hz; apply(&PB); apply(&PA); now_us += us; }
void delay_ms(uint32_t ms) { apply(&PB); apply(&PA); now_us += (ms - 1) * 1000.0; }

/* Same as lcd_init(), but with n times 0011 instead of three. */
static void init_n(int n) {
    delay_ms(50);
    for (int i = 0; i < n; i++) { lcd_write4(0x3, 0); delay_ms(6); }
    lcd_write4(0x2, 0); delay_us_dwt(60, CPU_HZ);
    lcd_cmd(0x28); lcd_cmd(0x08); lcd_clear(); lcd_cmd(0x06); lcd_cmd(0x0C);
}

static void start(int state, int high) {     /* what the LCD was doing before our reset */
    memset(&lcd, 0, sizeof lcd);
    memset(lcd.ddram, ' ', sizeof lcd.ddram);
    memcpy(lcd.ddram, "Volt 3.30", 9);
    lcd.on = 1; lcd.four_bit = state != 0; lcd.half = state == 2; lcd.high = high;
    PA.ODR = PB.ODR = 0; now_us = 0; early = 0;
}

static int shows(const char *text) { return !early && !memcmp(lcd.ddram, text, strlen(text)); }

int main(void) {
    static const char *state[] = { "power-on, 8-bit", "4-bit, idle", "4-bit, half a byte" };
    printf("%-20s", "0011 sent");
    for (int n = 0; n <= 3; n++) printf("%8d", n);
    for (int s = 0; s < 3; s++) {
        printf("\n%-20s", state[s]);
        for (int n = 0; n <= 3; n++) {
            int ok = 0;
            for (int high = 0; high < 16; high++) {
                start(s, high); init_n(n); lcd_print("Volt 1.25");
                ok += shows("Volt 1.25");
            }
            printf("%5d/16", ok);
        }
    }
    static const uint8_t heart[8] = { 0x00, 0x0A, 0x1F, 0x1F, 0x1F, 0x0E, 0x04, 0x00 };
    start(2, 4);
    lcd_init(); lcd_define_char(1, heart);
    lcd_goto(0, 0); lcd_print("Volt 1.25 \x01");
    printf("\nlcd.c + heart: %s, early bytes: %d\n",
           shows("Volt 1.25 \x01") && !memcmp(lcd.cgram + 8, heart, 8) ? "ok" : "wrong", early);
    return 0;
}
```

STM32 헤더 대신 쓰는 `hostinc/gpio.h`입니다.

```c
#pragma once
#include <stdint.h>
typedef struct { uint32_t ODR, BSRR; } port_t;
extern port_t PA, PB;
#define GPIOA (&PA)
#define GPIOB (&PB)
static struct { uint32_t AHB1ENR; } rcc_model;
#define RCC (&rcc_model)
#define RCC_AHB1ENR_GPIOAEN 1u
#define RCC_AHB1ENR_GPIOBEN 2u
#define GPIO_MODE_OUTPUT 1
typedef struct { int mode; } gpio_config_t;
#define gpio_init(port, pin, cfg) ((void)(port), (void)(pin), (void)(cfg))
```

```bash
clang -O2 -Wall -Wextra -Ihostinc -I. -o lcd_host lcd_host.c
./lcd_host
```

</details>

```text
0011 sent                  0       1       2       3
power-on, 8-bit        16/16   16/16   16/16   16/16
4-bit, idle             0/16    0/16   16/16   16/16
4-bit, half a byte     14/16    1/16    1/16   16/16
lcd.c + heart: ok, early bytes: 0
```

숫자는 `Volt 1.25`가 제대로 나온 횟수입니다. 첫 줄은 전원을 껐다 켜며 시험하면 어떤 초기화든 통과한다는 뜻입니다. 시험한 0~3번 가운데 세 번을 보낸 열만 모든 줄이 16입니다.

맨 아래 줄의 `14/16`은 우연입니다. 남은 4비트와 `0010`이 묶이며 경계가 저절로 맞은 경우라, 시험 몇 번을 통과한 것이 증거가 되지 못함을 보여 줍니다. `early bytes`는 LCD가 바쁠 때 보낸 바이트의 수입니다. 모형은 가장 느린 발진기의 53 µs와 2.16 ms를 쓰고, Clear display는 Return home과 같다고 가정했습니다.

### 보드에서 볼 것

화면이 안 나올 때 코드부터 고치지 않고 다음 순서로 좁힙니다.

| 증상 | 먼저 볼 것 |
|---|---|
| 아무것도 안 보임 | 명암 가변저항을 돌려 VO의 전압을 바꿔 봅니다. 글자가 있는데 안 보이는 경우를 먼저 제외합니다 |
| 명암을 돌려도 없음 | 스코프로 E를 봅니다. 초기화에서 네 번, 그 뒤 바이트마다 두 번 내려와야 합니다 |
| MCU를 리셋했을 때만 깨짐 | `0011` 세 번과 그 사이의 대기 |
| 잘 나오다가 어느 순간부터 계속 깨짐 | E 선의 잡음. 한 번 더 내려오면 그 뒤가 모두 밀립니다. `lcd_init()`을 다시 불러 살아나면 이 경우입니다 |
| 지운 직후의 글자만 빠짐 | `lcd_clear()`의 대기 |
| I2C에서 아무 변화 없음 | `lcd_i2c_error`, 주소, P 핀의 연결 |

드라이버를 다 만든 뒤에는 글자를 계속 쓰게 해 두고 리셋 버튼을 여러 번 눌러 봅니다. 전원만 껐다 켜는 시험으로는 이 글의 문제가 드러나지 않습니다.

## 자주 보는 함정

> ⚠️ `lcd_cmd(0x33)`으로 `0011` 두 번을 묶음

바이트로 보내면 두 `0011` 사이가 3 µs뿐입니다. 첫 `0011` 뒤에 필요한 4.1 ms를 지키지 못합니다. 초기화의 앞 네 번은 `lcd_write4()`로 하나씩 보냅니다.

> ⚠️ 리셋 중에 E가 떠 있음

STM32의 PA1은 리셋부터 `lcd_bus_init()`까지 아무것도 내보내지 않는 입력입니다. LCD에는 RS, R/W, DB 핀에만 내부 풀업이 있고 E에는 없습니다. 떠 있는 E가 흔들려도 초기화가 경계를 다시 맞추지만, 그 사이 화면에 엉뚱한 글자가 찍힐 수 있습니다. E에 10 kΩ 정도의 풀다운을 답니다.

> ⚠️ PB3과 SWO를 함께 씀

PB3은 리셋 직후 디버그 출력(JTDO, SWO)입니다. 이 배선에서 SWO로 로그를 보고 있었다면 `lcd_init()` 뒤로 끊깁니다. SWO를 쓰려면 데이터 핀을 다른 곳으로 옮깁니다.

> ⚠️ 한글을 보내려고 함

HD44780U의 글꼴에는 일본어판(ROM 코드 A00)과 유럽어판(A02)이 있고 한글은 없습니다. 직접 그릴 수 있는 글자도 한 번에 8개뿐입니다. "온도" 같은 고정 문구 몇 자가 아니라 문장을 보여야 한다면 다음 편의 그래픽 화면을 씁니다.

## 정리

- LCD는 4비트가 상위인지 하위인지 순서로만 압니다. MCU만 리셋되면 그 경계가 어긋날 수 있습니다.
- `0011` 세 번은 어떤 상태에서든 8비트로 되돌립니다. 그다음 `0010`으로 4비트를 시작합니다.
- 4-06의 `delay_ms(n)`은 n − 1 ms에 끝날 수 있습니다. 꼭 지켜야 하는 시간에 1 ms를 더하고 올려서 넣습니다.
- 핀이 넉넉하고 빨라야 하면 GPIO, 핀을 아끼려면 PCF8574를 고릅니다.
- 시험은 전원이 아니라 리셋으로 합니다.

다음 편은 [5-06: SPI OLED (SSD1306)](/blog/embedded/modern-recipes/part5-06-spi-oled)입니다. 글자 대신 점을 직접 그리는 화면이라, 한글과 그래프도 띄울 수 있습니다.

## 참고 자료

- [Hitachi HD44780U 데이터시트](https://www.sparkfun.com/datasheets/LCD/HD44780.pdf)(ADE-207-272(Z), Rev. 0.0) — Figure 9는 4비트 전송, Table 6은 명령과 실행 시간, Figure 24는 4비트 초기화, Bus Timing Characteristics는 신호 간격
- [TI PCF8574 데이터시트](https://www.ti.com/lit/ds/symlink/pcf8574.pdf)(SCPS068K) — 5.3절은 입력 전압, 7.3.1절과 7.4절은 쓰기 순서, 7.3.3절은 주소
- [NXP PCF8574 데이터시트](https://www.nxp.com/docs/en/data-sheet/PCF8574_PCF8574A.pdf) Rev. 5 — 8.2절은 이어 쓰기
- [ST DS8626](https://www.st.com/resource/en/datasheet/stm32f407vg.pdf) Rev 12 — 핀 표의 FT 표시와 출력 전압

## 관련 항목

- [4-06: SysTick 타이머](/blog/embedded/modern-recipes/part4-06-systick-timer) — `delay_ms()`가 1 ms 일찍 끝날 수 있는 이유
- [4-09: I2C 드라이버](/blog/embedded/modern-recipes/part4-09-i2c-driver) — `i2c_write()`의 반환값과 버스가 멈췄을 때의 복구
- [5-07: TFT 디스플레이](/blog/embedded/modern-recipes/part5-07-tft-display) — 색이 필요할 때
