---
title: "SPI OLED 제어 — SSD1306·Frame Buffer·Page 단위 갱신"
slug: "embedded/modern-recipes/part5-06-spi-oled"
date: 2026-04-14T09:54:00
description: "숫자 하나를 바꾸려고 1024바이트를 매번 보내지 않도록, SSD1306의 page 단위 창으로 바뀐 칸만 보냅니다. 부분 갱신이 못 고치는 화면, DMA로 바꿀 때, SH1106 모듈을 가려내는 방법까지 다룹니다."
series: "Modern Embedded Recipes"
seriesOrder: 54
tags: [recipes, peripheral, oled]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **"화면을 메모리에 그리고, 지난번에 보낸 것과 다른 칸만 보냅니다."** 128×64 화면은 1024바이트이지만, 숫자 하나가 바뀔 때 다른 칸은 수십 바이트입니다.

## 어떤 상황에서 쓰나

[앞 편](/blog/embedded/modern-recipes/part5-05-character-lcd)의 전압계를 그래픽 화면으로 바꿉니다. SSD1306 컨트롤러가 달린 128×64 OLED(Organic Light Emitting Diode) 모듈에 `10.02 V`를 띄우고, 아래쪽에는 전압의 추세를 선으로 그립니다.

처음 만든 코드는 값이 바뀔 때마다 화면 전체를 다시 보냈습니다. 잘 나오지만 한 번에 1.6 ms 가까이 CPU가 SPI에 묶입니다. 바뀐 것은 숫자 몇 자인데 나머지 화면까지 보내는 셈입니다. 바뀐 부분만 보내면 될까요? 되지만, 화면이 한번 망가졌을 때 스스로 낫지 않는 문제가 새로 생깁니다. 이 글은 STM32F407의 SPI1으로 두 방식을 만들고 언제 어느 쪽을 쓸지 정합니다.

## 핵심 개념

### 배선과 SPI 속도

모듈의 인터페이스가 4-wire SPI인지 먼저 봅니다. SSD1306은 BS 핀으로 I2C와 SPI를 고르므로, I2C로 배선된 모듈은 이 코드로 움직이지 않습니다.

| STM32F407 | SSD1306 | 하는 일 |
|---|---|---|
| PA5 (SPI1_SCK) | D0 (SCLK) | 클록. 올라가는 순간 데이터를 읽음 |
| PA7 (SPI1_MOSI) | D1 (SDIN) | 데이터. 최상위 비트부터 |
| PA4 | CS# | 0인 동안 선택됨 |
| PA3 | D/C# | 0이면 명령, 1이면 화면 데이터 |
| PA2 | RES# | 0이면 초기화 |

SPI mode 0, 8비트입니다. 클록 한 주기는 100 ns 이상이어야 하므로 10 MHz가 상한입니다. SPI1의 입력 클록이 84 MHz일 때 `BR` = 2(8분주)는 10.5 MHz라 조금 넘습니다. 그래서 `BR` = 3(16분주)인 5.25 MHz를 씁니다.

D/C#는 바이트마다 여덟 번째 클록에서 읽힙니다. 마지막 비트가 나가기 전에 D/C#를 바꾸면 그 바이트의 뜻이 달라집니다. 코드에서 `BSY`가 0이 되기를 기다린 뒤 핀을 바꾸는 이유입니다.

### 바이트 하나가 세로 8픽셀입니다

컨트롤러 안에는 화면 내용을 담는 GDDRAM(Graphic Display Data RAM)이 있습니다. 화면을 위에서부터 8줄씩 잘라 page라고 부르고, 바이트 하나가 page 안의 세로 8픽셀을 담습니다.

![SSD1306의 화면을 8개 page로 나눈 그림. y가 8인 숫자는 page 1 하나에 들어가 창 하나로 보낸다. y가 28인 숫자는 page 3과 4에 걸쳐 창 두 개가 필요하다. 오른쪽은 바이트 하나를 확대한 것으로 D0가 맨 위, D7이 맨 아래 픽셀이다](/images/blog/modern-recipes/diagrams/part5-06-page-window.svg)

픽셀 (x, y)는 page `y / 8`, column `x`인 바이트의 비트 `y % 8`입니다. 픽셀 하나만 바꾸려 해도 바이트 전체를 보내야 하고, 4-wire SPI에서는 GDDRAM을 읽을 수 없습니다. 그래서 MCU가 화면의 사본을 들고 있다가 고쳐서 보냅니다. 이 사본이 framebuffer입니다.

8픽셀 높이의 글자를 page 경계에 걸치면 두 page를 보내야 합니다. **글자의 y를 8의 배수로 맞추면 보낼 양이 반으로 줄어듭니다.**

### 창을 정하면 그 안만 채워집니다

`21h`는 column의 시작과 끝, `22h`는 page의 시작과 끝을 정합니다. horizontal addressing mode에서 데이터를 보내면 이 창의 왼쪽 위부터 채우고, 오른쪽 끝에 닿으면 다음 page로 내려갑니다. 창의 끝에 닿으면 처음으로 돌아갑니다.

창은 다시 정할 때까지 남아 있습니다. 숫자만 갱신한 다음 창을 다시 잡지 않고 1024바이트를 보내면, 그 작은 창 안을 여러 번 덮어쓰게 됩니다. 두 명령은 쓰기 위치도 창의 시작으로 옮기므로 보낼 때마다 둘 다 씁니다.

| 보내는 것 | 명령 + 데이터 | 5.25 MHz에서 |
|---|---:|---:|
| 화면 전체 | 6 + 1024바이트 | 1569.5 µs |
| `10.02`에서 ` 9.98`로, y = 8 | 6 + 28바이트 | 51.8 µs |
| 같은 숫자, y = 28 | 12 + 54바이트 | 100.6 µs |

시간은 SPI 클록 수로 계산한 값입니다. 바이트 사이에 CPU가 쓰는 시간이 더해지므로 실제로는 더 깁니다.

### 전원 회로에 따라 켜는 순서가 다릅니다

패널을 켜는 데는 로직보다 높은 전압 VCC가 필요합니다. 모듈은 둘 중 하나입니다.

- **charge pump형**: SSD1306이 3.3~4.2 V의 VBAT에서 7.5 V를 만듭니다. `8Dh 14h`로 켜기를 허락하고 `AFh`로 화면을 켜면 펌프도 함께 켜집니다.
- **외부 VCC형**: 모듈이나 보드가 VCC를 따로 넣습니다. `8Dh 10h`로 펌프를 끄고, RES#를 올린 뒤 VCC를 켜서 안정된 다음 `AFh`를 보냅니다.

이 글은 charge pump형을 가정합니다. RES#는 3 µs 이상 0으로 두었다가 올립니다. `AFh`를 보내고 실제로 빛이 나오기까지는 100 ms가 걸립니다.

RES#를 내렸을 때 초기화되는 항목에 GDDRAM의 내용은 없습니다. 켜자마자 `AFh`를 보내면 전에 남은 그림이나 잡음이 보일 수 있으므로, 화면을 한 번 다 보낸 뒤 켭니다.

## 코드 예제

MCU에 딸린 부분을 `oled_port.c`로 떼어 두면 나머지는 PC에서도 그대로 돌릴 수 있습니다.

```c
/* oled.h */
#ifndef OLED_H
#define OLED_H
#include <stddef.h>
#include <stdint.h>

#define OLED_W     128
#define OLED_ROWS  64
#define OLED_PAGES (OLED_ROWS / 8)

/* oled_port.c: the part that depends on the MCU */
void oled_bus_init(void);                                    /* pins, SPI, RES# pulse */
void oled_bus_write(int data, const uint8_t *p, size_t n);   /* 0 = command, 1 = GDDRAM */
void oled_bus_write_dma(const uint8_t *p, size_t n);         /* GDDRAM data, returns at once */
extern volatile int oled_dma_failed;                         /* 1: send the whole frame again */
void delay_ms(uint32_t ms);                                  /* 4-06 */

/* oled.c */
void   oled_init(void);
void   oled_clear(void);          /* fb only, nothing is sent */
void   oled_pixel(int x, int y, int on);
void   oled_line(int x0, int y0, int x1, int y1);
void   oled_text(int x, int y, const char *s);
size_t oled_flush(void);          /* changed bytes only; returns how many it sent */
void   oled_flush_all(void);
void   oled_flush_all_dma(void);
#endif
```

### 1. SPI로 보내기

`oled_bus_write()`가 D/C#를 정하고 CS#를 내린 다음 보냅니다. `gpio_init()`은 [4-03](/blog/embedded/modern-recipes/part4-03-gpio-driver), `spi_init_master()`와 `spi_xfer8()`은 [4-08](/blog/embedded/modern-recipes/part4-08-spi-driver#화면과-센서-글이-쓰는-한-바이트-함수), `delay_ms()`는 [4-06](/blog/embedded/modern-recipes/part4-06-systick-timer)의 함수입니다. 아래쪽의 DMA 함수는 3번에서 설명합니다.

```c
/* oled_port.c: SPI1 on PA5 (SCK) and PA7 (MOSI), CS# = PA4, D/C# = PA3, RES# = PA2 */
#include "gpio.h"
#include "oled.h"

void    spi_init_master(uint32_t br);      /* 4-08 */
uint8_t spi_xfer8(uint8_t b);              /* 4-08 */

static volatile int dma_busy;
volatile int oled_dma_failed;

static void pin(uint32_t n, int high) { GPIOA->BSRR = high ? 1u << n : 1u << (n + 16); }

static void begin(int data) {
    while (dma_busy) { }                   /* CS# and D/C# belong to the DMA until then */
    pin(3, data);
    pin(4, 0);
}

static void end(void) {
    while (SPI1->SR & SPI_SR_BSY) { }      /* D/C# and CS# must hold until the last bit */
    pin(4, 1);
}

void oled_bus_write(int data, const uint8_t *p, size_t n) {
    begin(data);
    while (n--) (void)spi_xfer8(*p++);
    end();
}

void oled_bus_init(void) {
    while (dma_busy) { }                   /* oled_init() may be called again later */
    spi_init_master(3);                    /* 84 MHz / 16 = 5.25 MHz; also PA4 high */
    pin(2, 1);
    gpio_init(GPIOA, 2, &(gpio_config_t){ .mode = GPIO_MODE_OUTPUT });
    gpio_init(GPIOA, 3, &(gpio_config_t){ .mode = GPIO_MODE_OUTPUT });
    delay_ms(2);                           /* supplies are stable */
    pin(2, 0);
    delay_ms(2);                           /* RES# low >= 3 us */
    pin(2, 1);
    delay_ms(2);

    RCC->AHB1ENR |= RCC_AHB1ENR_DMA2EN;    /* SPI1_TX: DMA2 stream 3, channel 3 */
    (void)RCC->AHB1ENR;
    NVIC_EnableIRQ(DMA2_Stream3_IRQn);
}

void oled_bus_write_dma(const uint8_t *p, size_t n) {
    begin(1);
    dma_busy = 1;
    DMA2->LIFCR = DMA_LIFCR_CTCIF3 | DMA_LIFCR_CHTIF3 | DMA_LIFCR_CTEIF3
                | DMA_LIFCR_CDMEIF3 | DMA_LIFCR_CFEIF3;
    DMA2_Stream3->PAR  = (uint32_t)&SPI1->DR;
    DMA2_Stream3->M0AR = (uint32_t)p;
    DMA2_Stream3->NDTR = n;
    DMA2_Stream3->FCR  = 0;                /* direct mode */
    DMA2_Stream3->CR   = (3u << DMA_SxCR_CHSEL_Pos) | DMA_SxCR_DIR_0
                       | DMA_SxCR_MINC | DMA_SxCR_TCIE | DMA_SxCR_TEIE;
    DMA2_Stream3->CR  |= DMA_SxCR_EN;
    SPI1->CR2 |= SPI_CR2_TXDMAEN;
}

void DMA2_Stream3_IRQHandler(void) {
    if (DMA2->LISR & DMA_LISR_TEIF3) oled_dma_failed = 1;
    DMA2->LIFCR = DMA_LIFCR_CTCIF3 | DMA_LIFCR_CTEIF3;
    SPI1->CR2 &= ~SPI_CR2_TXDMAEN;
    while (!(SPI1->SR & SPI_SR_TXE)) { }   /* up to two bytes are still on the way */
    while (SPI1->SR & SPI_SR_BSY) { }
    (void)SPI1->DR;                        /* nobody read RX: clear RXNE and OVR */
    (void)SPI1->SR;
    pin(4, 1);
    dma_busy = 0;
}
```

### 2. 그리기와 부분 갱신

배열이 두 개입니다. `fb`는 보여 주고 싶은 화면이고 `sent`는 이미 보낸 화면입니다. `oled_flush()`는 page마다 두 배열이 다른 첫 칸과 마지막 칸을 찾아 그 사이만 보냅니다. 그리는 쪽은 무엇이 바뀌었는지 기록할 필요가 없습니다. 숫자를 지우고 똑같이 다시 그려도 보낼 것은 0바이트입니다. 대가는 RAM 1 KB입니다.

```c
/* oled.c: framebuffer and SSD1306 commands, no MCU registers */
#include <stdlib.h>
#include <string.h>
#include "oled.h"
#include "font5x7.h"

static uint8_t fb[OLED_PAGES][OLED_W];      /* what we want on the panel */
static uint8_t sent[OLED_PAGES][OLED_W];    /* what we have sent to it */

static const uint8_t init_cmds[] = {
    0xAE,          /* display off */
    0xD5, 0x80,    /* divide ratio 1, FOSC setting 1000b (reset values) */
    0xA8, 0x3F,    /* 64 rows */
    0xD3, 0x00,    /* display offset 0 */
    0x40,          /* start line 0 */
    0x8D, 0x14,    /* charge pump on, together with display on */
    0x20, 0x00,    /* horizontal addressing mode */
    0xA1,          /* column 127 -> SEG0 */
    0xC8,          /* scan COM63 -> COM0 */
    0xDA, 0x12,    /* alternative COM pins, no left/right remap (reset value) */
    0x81, 0xCF,    /* contrast (reset 0x7F) */
    0xD9, 0xF1,    /* pre-charge: phase 1 = 1 DCLK, phase 2 = 15 DCLK */
    0xDB, 0x20,    /* VCOMH about 0.77 x VCC (reset value) */
    0xA4,          /* show the RAM */
    0xA6,          /* 1 = lit */
};

/* The next data bytes fill this rectangle, left to right, then the next page. */
static void window(int x0, int x1, int p0, int p1) {
    const uint8_t cmd[6] = { 0x21, (uint8_t)x0, (uint8_t)x1,
                             0x22, (uint8_t)p0, (uint8_t)p1 };
    oled_bus_write(0, cmd, sizeof cmd);
}

void oled_flush_all(void) {
    window(0, OLED_W - 1, 0, OLED_PAGES - 1);
    memcpy(sent, fb, sizeof sent);
    oled_bus_write(1, sent[0], sizeof sent);
}

void oled_flush_all_dma(void) {
    window(0, OLED_W - 1, 0, OLED_PAGES - 1);         /* waits for a running DMA */
    memcpy(sent, fb, sizeof sent);                    /* fb is free to draw on again */
    oled_bus_write_dma(sent[0], sizeof sent);
}

size_t oled_flush(void) {
    size_t total = 0;
    for (int p = 0; p < OLED_PAGES; p++) {
        int lo = 0, hi = OLED_W - 1;
        while (lo < OLED_W && fb[p][lo] == sent[p][lo]) lo++;
        if (lo == OLED_W) continue;                   /* nothing new on this page */
        while (fb[p][hi] == sent[p][hi]) hi--;
        size_t n = (size_t)(hi - lo + 1);
        window(lo, hi, p, p);
        memcpy(&sent[p][lo], &fb[p][lo], n);
        oled_bus_write(1, &sent[p][lo], n);
        total += n;
    }
    return total;
}

void oled_init(void) {
    static const uint8_t display_on = 0xAF;
    oled_bus_init();
    oled_bus_write(0, init_cmds, sizeof init_cmds);
    oled_flush_all();                                 /* RAM first, then light */
    oled_bus_write(0, &display_on, 1);
    delay_ms(101);                                    /* SEG/COM on after 100 ms */
}

void oled_pixel(int x, int y, int on) {
    if (x < 0 || x >= OLED_W || y < 0 || y >= OLED_ROWS) return;
    uint8_t bit = (uint8_t)(1u << (y % 8));
    if (on) fb[y / 8][x] |= bit;
    else    fb[y / 8][x] &= (uint8_t)~bit;
}

void oled_clear(void) { memset(fb, 0, sizeof fb); }

void oled_line(int x0, int y0, int x1, int y1) {      /* Bresenham */
    int dx =  abs(x1 - x0), sx = x0 < x1 ? 1 : -1;
    int dy = -abs(y1 - y0), sy = y0 < y1 ? 1 : -1;
    int err = dx + dy;
    for (;;) {
        oled_pixel(x0, y0, 1);
        if (x0 == x1 && y0 == y1) return;
        int e2 = 2 * err;
        if (e2 >= dy) { err += dy; x0 += sx; }
        if (e2 <= dx) { err += dx; y0 += sy; }
    }
}

static void draw_char(int x, int y, char c) {         /* a full 6 x 8 cell */
    static const uint8_t box[5] = { 0x7F, 0x41, 0x41, 0x41, 0x7F };
    static const uint8_t none[5];
    const uint8_t *g = (c >= 32 && c <= 126) ? font5x7[c - 32] : box;
    if (c != ' ' && memcmp(g, none, 5) == 0) g = box; /* not in the table yet */
    for (int col = 0; col < 6; col++)
        for (int row = 0; row < 8; row++)
            oled_pixel(x + col, y + row, col < 5 && (g[col] >> row & 1));
}

void oled_text(int x, int y, const char *s) {
    for (; *s; s++, x += 6) draw_char(x, y, *s);
}
```

초기화 표에서 모듈에 따라 바뀌는 값은 네 가지입니다. `0xA1`과 `0xC8`은 패널을 어느 방향으로 붙였는지에 달린 값이라, 좌우나 상하가 뒤집혀 보이면 `0xA0`, `0xC0`으로 바꿉니다. contrast `0xCF`와 pre-charge `0xF1`은 UG-2864HSWEG01 패널의 사양서가 charge pump용으로 적은 값입니다. 다른 패널이면 그 패널의 문서를 따릅니다. 이 설정의 화면 주사율은 약 88 Hz로 계산됩니다. 그보다 자주 보내도 눈에 보이는 화면은 늘지 않습니다.

글자는 켤 점만 찍지 않고 6×8 칸 전체를 씁니다. 켤 점만 찍으면 `8` 위에 `1`을 그렸을 때 `8`이 비쳐 보입니다. 글꼴은 이 예제에 쓰는 글자만 채웠고, 표에 없는 글자는 네모로 나옵니다. 빈칸으로 두면 글꼴이 빠진 것인지 화면이 안 나오는 것인지 알 수 없기 때문입니다. 한글도 같은 방법으로 넣습니다. 16×16 글자 하나가 page 두 개에 걸친 32바이트입니다.

추세선은 `oled_line()`으로 그립니다. 이 함수는 점을 켜기만 하므로, 그래프가 움직이면 `oled_clear()`로 먼저 지우고 숫자와 선을 다시 그린 뒤 한 번 보냅니다. 지우는 곳은 `fb`뿐이라 그리는 도중의 빈 화면은 패널에 나가지 않습니다. 두 점 사이에서 정수 덧셈만으로 직선에 가장 가까운 픽셀을 고르는 Bresenham 방식입니다. `err`가 직선에서 벗어난 정도이고, 그 값에 따라 x와 y 가운데 어느 쪽으로 한 칸 갈지 정합니다.

```c
/* font5x7.h: 5 columns per character, bit 0 is the top row */
#include <stdint.h>
static const uint8_t font5x7[95][5] = {
    ['.' - 32] = {0x00, 0x60, 0x60, 0x00, 0x00}, ['-' - 32] = {0x08, 0x08, 0x08, 0x08, 0x08},
    ['0' - 32] = {0x3E, 0x51, 0x49, 0x45, 0x3E}, ['1' - 32] = {0x00, 0x42, 0x7F, 0x40, 0x00},
    ['2' - 32] = {0x42, 0x61, 0x51, 0x49, 0x46}, ['3' - 32] = {0x21, 0x41, 0x45, 0x4B, 0x31},
    ['4' - 32] = {0x18, 0x14, 0x12, 0x7F, 0x10}, ['5' - 32] = {0x27, 0x45, 0x45, 0x45, 0x39},
    ['6' - 32] = {0x3C, 0x4A, 0x49, 0x49, 0x30}, ['7' - 32] = {0x01, 0x71, 0x09, 0x05, 0x03},
    ['8' - 32] = {0x36, 0x49, 0x49, 0x49, 0x36}, ['9' - 32] = {0x06, 0x49, 0x49, 0x29, 0x1E},
    ['V' - 32] = {0x1F, 0x20, 0x40, 0x20, 0x1F},
};
```

값을 보여 주는 쪽은 자릿수를 고정합니다. `9.98`로 짧아졌을 때 앞자리를 빈칸으로 덮어야 `10`의 1이 남지 않습니다.

```c
#include <stdio.h>
#include "oled.h"

void show_voltage(unsigned mv) {                 /* 0 .. 99990 mV */
    char s[16];
    snprintf(s, sizeof s, "%2u.%02u V", mv / 1000, mv % 1000 / 10);
    oled_text(0, 8, s);
    oled_flush();
}
```

### 3. 화면 전체를 자주 바꾼다면 DMA

추세 그래프를 한 칸씩 옆으로 밀면 거의 모든 칸이 바뀝니다. 이때는 부분 갱신이 도움이 되지 않습니다. page마다 창을 잡느라 최악의 경우 48 + 1024바이트로 오히려 늘어납니다. 이런 화면은 `oled_flush_all_dma()`로 보냅니다. 전송하는 1.6 ms 동안 CPU는 다른 일을 합니다.

DMA가 읽는 곳은 `fb`가 아니라 방금 복사한 `sent`입니다. 함수가 돌아온 바로 뒤에 `fb`에 다음 화면을 그려도 보내는 중인 화면과 섞이지 않습니다. 다음 전송은 `begin()`이 앞의 DMA가 끝날 때까지 기다립니다.

DMA가 끝났다는 인터럽트는 마지막 바이트를 SPI에 **넘겼다**는 뜻입니다. 그때 SPI 안에는 아직 최대 2바이트, 약 3 µs분이 남아 있습니다. 그래서 `TXE`와 `BSY`를 본 뒤 CS#를 올립니다. 받은 쪽은 아무도 읽지 않아 overrun 표시가 서 있으므로 `DR`과 `SR`을 읽어 지웁니다. 지우지 않으면 다음 `spi_xfer8()`이 옛 수신값을 자기 것으로 읽습니다.

두 배열은 일반 SRAM에 둡니다. 링커 스크립트로 0x10000000의 CCM RAM에 옮기면 CPU로 그리는 것은 되지만 DMA가 읽지 못합니다. 이때 `oled_dma_failed`가 1이 됩니다. DMA 자체의 설정은 [4-10](/blog/embedded/modern-recipes/part4-10-dma-basics)에서 다룹니다.

## 측정 / 동작 확인

### PC에서 보낸 양과 화면 비교

OLED 모듈 없이도 창과 page 계산은 확인할 수 있습니다. 명령을 해석해 GDDRAM을 채우는 작은 모형을 만들고 `oled.c`를 그대로 연결했습니다. 줄마다 보낸 바이트 수와, 모형의 GDDRAM이 `fb`와 같은지를 찍습니다.

<details>
<summary><code>oled_host.c</code>와 빌드 방법</summary>

```c
/* oled_host.c: run oled.c against a small SSD1306 model */
#include <stdio.h>
#include "oled.c"

static uint8_t ram[8][128];                   /* the panel's GDDRAM */
static int mode, col, page, c0, c1, p0, p1, on;
static int cur, need, got, arg[2];
static size_t bytes;                          /* commands and data on the wire */

static void panel_reset(void) {               /* RES#: registers only, RAM is not cleared */
    mode = 2; col = page = c0 = p0 = on = need = 0; c1 = 127; p1 = 7;
}

static void command(uint8_t b) {
    if (need) {
        arg[got++] = b;
        if (got < need) return;
        if (cur == 0x20) mode = arg[0] & 3;
        if (cur == 0x21) { c0 = col = arg[0]; c1 = arg[1]; }
        if (cur == 0x22) { p0 = page = arg[0]; p1 = arg[1]; }
        need = 0;
        return;
    }
    cur = b; got = 0;
    if (b == 0x21 || b == 0x22) need = 2;
    else if (b == 0x20 || b == 0x81 || b == 0x8D || b == 0xA8 || (b >= 0xD3 && b <= 0xDB)) need = 1;
    else if (b == 0xAE || b == 0xAF) on = b & 1;
}

void oled_bus_write(int data, const uint8_t *p, size_t n) {
    bytes += n;
    for (; n; n--, p++) {
        if (!data) { command(*p); continue; }
        ram[page][col] = *p;
        if (mode != 0) { col = col == c1 ? c0 : col + 1; continue; }
        if (col++ == c1) { col = c0; page = page == p1 ? p0 : page + 1; }
    }
}
void oled_bus_init(void) { memset(ram, 0xA5, sizeof ram); panel_reset(); }
void oled_bus_write_dma(const uint8_t *p, size_t n) { oled_bus_write(1, p, n); }
void delay_ms(uint32_t ms) { (void)ms; }

static void report(const char *what) {
    printf("%-26s %5zu bytes %7.1f us   panel == fb: %s\n", what, bytes, bytes * 8 / 5.25,
           !on ? "OFF" : memcmp(ram, fb, sizeof fb) ? "NO" : "yes");
    bytes = 0;
}

int main(void) {
    oled_init();                      report("init + full screen");
    oled_text(0, 8, "10.02 V");  oled_flush();   report("first text, y = 8");
    oled_text(0, 8, " 9.98 V");  oled_flush();   report("10.02 -> 9.98");
    oled_text(0, 8, " 9.98 V");  oled_flush();   report("same value again");
    for (int y = 0; y < 16; y++, putchar('\n'))
        for (int x = 0; x < 42; x++) putchar(ram[y / 8][x] >> (y % 8) & 1 ? '#' : '.');

    oled_text(0, 28, "10.02 V"); oled_flush();   bytes = 0;
    oled_text(0, 28, " 9.98 V"); oled_flush();   report("10.02 -> 9.98, y = 28");
    oled_line(0, 63, 127, 40);   oled_flush();   report("line across the screen");

    memset(ram, 0xA5, sizeof ram);               /* glitch: the panel lost its content */
    oled_text(0, 8, " 9.97 V");  oled_flush();   report("glitch, then oled_flush");
    oled_flush_all();                            report("then oled_flush_all");
    panel_reset();                               /* glitch: the panel lost its settings */
    oled_flush_all();                            report("reset, oled_flush_all");
    oled_init();                                 report("then oled_init");
    return 0;
}
```

`oled.h`, `oled.c`, `font5x7.h`와 같은 폴더에 두고 빌드합니다.

```bash
clang -O2 -Wall -Wextra -o oled_host oled_host.c
./oled_host
```

</details>

```text
init + full screen          1055 bytes  1607.6 us   panel == fb: yes
first text, y = 8             46 bytes    70.1 us   panel == fb: yes
10.02 -> 9.98                 34 bytes    51.8 us   panel == fb: yes
same value again               0 bytes     0.0 us   panel == fb: yes
..........................................
..........................................
..........................................
..........................................
..........................................
..........................................
..........................................
..........................................
.......###.........###...###........#...#.
......#...#.......#...#.#...#.......#...#.
......#...#.......#...#.#...#.......#...#.
.......####........####..###........#...#.
..........#...........#.#...#.......#...#.
.........#...##......#..#...#........#.#..
.......##....##....##....###..........#...
..........................................
10.02 -> 9.98, y = 28         66 bytes   100.6 us   panel == fb: yes
line across the screen       146 bytes   222.5 us   panel == fb: yes
glitch, then oled_flush       11 bytes    16.8 us   panel == fb: NO
then oled_flush_all         1030 bytes  1569.5 us   panel == fb: yes
reset, oled_flush_all       1030 bytes  1569.5 us   panel == fb: OFF
then oled_init              1055 bytes  1607.6 us   panel == fb: yes
```

숫자를 바꾼 셋째 줄은 전체의 약 30분의 1만 보냈고, 값이 같으면 아무것도 보내지 않았습니다. 화면을 가로지르는 선은 page 세 개에 걸쳐 146바이트입니다.

아래 네 줄이 부분 갱신의 약점입니다. 잡음으로 패널의 내용이 망가졌다고 해 봅니다. UG-2864HSWEG01 사양서도 이때 화면을 리셋하라고 적습니다. `oled_flush()`는 자기가 보낸 기록과 비교할 뿐이라 바뀐 5칸만 보내고, 망가진 곳은 그대로 남습니다. 전체를 보내면 낫습니다. 패널이 리셋돼 설정까지 잃었다면 전체를 보내도 화면은 꺼져 있고(`OFF`), 초기화를 다시 해야 돌아옵니다.

SPI로는 패널의 상태를 읽을 수 없으니 코드가 이 고장을 알아챌 방법이 없습니다. 그래서 **부분 갱신을 쓰는 제품은 주기적으로 `oled_init()`까지 다시 부르거나, 사용자가 화면을 되살릴 길을 둡니다.** `oled_init()`은 `AFh` 뒤에 약 0.1초 동안 화면이 꺼지므로 화면을 바꾸는 때처럼 눈에 덜 띄는 순간에 넣습니다.

이 실행은 `oled_port.c`를 거치지 않습니다. `oled_port.c`는 Arm GNU 14.2.Rel1로 `-Wall -Wextra` 경고 없이 컴파일되는 것까지 확인했고, 핀의 움직임과 DMA는 보드에서 봐야 합니다.

### 보드에서 볼 것

화면이 이상하면 모양으로 원인을 좁힙니다.

| 증상 | 먼저 볼 것 |
|---|---|
| 아무것도 안 보임, CS#·SCLK는 움직임 | 모듈이 charge pump형인지. 맞으면 `8Dh 14h`, 아니면 VCC 전압. 그다음 RES#가 1로 돌아왔는지 |
| 아무것도 안 보임, SCLK가 멈춰 있음 | SPI1 클록과 PA5의 대체 기능 |
| 좌우나 상하가 뒤집힘 | `0xA1`/`0xA0`, `0xC8`/`0xC0` |
| 줄의 순서가 뒤섞임 | `DAh`의 값. 줄 수가 다른 패널의 초기화를 가져왔을 때 |
| 8줄 높이의 띠 일부만 채워지고 나머지는 잡음, 숫자를 바꿔도 그대로 | SH1106 모듈. 아래 함정 |
| 일부만 옛 그림이나 잡음, 새로 쓰는 곳은 정상 | 패널의 내용이 망가짐. `oled_flush_all()`로 나으면 이 경우 |
| 숫자는 맞는데 앞자리에 옛 글자가 남음 | 자릿수를 고정하지 않은 형식 |

로직 분석기가 있으면 전체 갱신 한 번을 잡습니다. CS#가 0인 구간이 둘이어야 합니다. D/C#가 0인 구간에서 클록 48개, 1인 구간에서 8192개입니다. 수가 맞는데 화면이 틀리면 배선이 아니라 초기화 값을 봅니다.

## 자주 보는 함정

> ⚠️ SH1106 모듈에 이 코드를 씀

겉모습과 핀이 비슷한 모듈 가운데 SH1106을 쓴 것이 있습니다. SH1106의 화면 메모리는 가로가 132칸이고, 데이터를 이어 보내도 다음 page로 내려가지 않습니다. column 131에서 멈춥니다. 1024바이트를 이어 보내도 많아야 한 page만 채워집니다. `oled_flush()`처럼 page마다 창을 잡는 것도 SH1106의 명령표에 `21h`·`22h`가 없어 통하지 않습니다. 뒤따르는 인자까지 명령으로 읽힐 수 있어, `7Fh`가 화면의 시작 줄을 63으로 바꾸는 식으로 다른 설정도 흐트러집니다. page는 `B0h`+번호, column은 `00h`+하위 4비트와 `10h`+상위 4비트로 정합니다. `window()`와 전체 전송을 이 세 명령을 쓰는 page별 전송으로 바꾸고, 패널이 132칸 가운데 몇 번째부터 이어졌는지를 모듈 문서에서 찾아 더합니다.

> ⚠️ 인터럽트에서 `oled_flush()`를 부름

`begin()`은 DMA가 끝날 때까지 기다립니다. DMA의 인터럽트보다 우선순위가 같거나 높은 인터럽트 안에서 부르면 끝났다는 인터럽트가 실행되지 못해 영원히 멈춥니다. 그리기와 전송은 메인 루프나 태스크 하나에서만 합니다.

> ⚠️ `oled_dma_failed`를 보지 않음

DMA가 실패해도 `sent`에는 보낸 것으로 적혀 있습니다. 이 표시가 1이면 0으로 지우고 `oled_flush_all()`을 부릅니다. 바로 `oled_flush()`를 부르면 다른 칸이 없다고 판단해 아무것도 보내지 않습니다.

> ⚠️ 같은 SPI에 다른 장치를 붙임

`BR` = 3과 mode 0은 이 화면에 맞춘 값이고, DMA가 도는 동안에는 SPI1을 화면이 차지합니다. 다른 드라이버는 `dma_busy`를 모르므로 그 사이에 SPI1을 건드리면 두 전송이 섞입니다. 버스를 나눠 쓰려면 전송 전체를 감싸는 잠금이 필요합니다.

## 정리

| 화면이 바뀌는 모습 | 쓸 것 |
|---|---|
| 숫자와 아이콘 몇 개 | `oled_flush()`. y를 8의 배수로 맞춤 |
| 스크롤이나 애니메이션처럼 거의 전부 | `oled_flush_all_dma()` |
| 전체가 가끔 바뀌고 1.6 ms를 써도 됨 | `oled_flush_all()`. `sent`와 DMA 없이도 됨 |

- 부분 갱신은 "패널이 내가 보낸 것을 그대로 갖고 있다"는 가정 위에 있습니다. 가정이 깨졌을 때 전체 전송과 초기화로 돌아갈 길을 함께 둡니다.
- 창은 남는 상태입니다. 보낼 때마다 `21h`와 `22h`를 다시 보냅니다.
- 화면이 이상하면 배선보다 증상의 모양을 먼저 봅니다. 컨트롤러가 SSD1306이 맞는지도 확인합니다.

다음 편은 [5-07: TFT 디스플레이](/blog/embedded/modern-recipes/part5-07-tft-display)입니다. 색이 들어가 한 화면이 153,600바이트가 되면 MCU가 사본을 들고 있기 어렵습니다. 이때 화면 메모리를 어디에 둘지부터 정합니다.

## 참고 자료

- [Solomon Systech SSD1306 데이터시트](https://cdn-shop.adafruit.com/datasheets/SSD1306.pdf)(Rev 1.1, 2008년 4월) — 8.1.3절은 4-wire SPI, 8.7절은 GDDRAM, 8.9절은 전원 순서, 10.1.3~10.1.5절은 창, Table 13-4는 SPI 타이밍. 파일 끝의 Application Note(Rev 0.4)는 charge pump
- [UG-2864HSWEG01 사양서](https://cdn-shop.adafruit.com/datasheets/UG-2864HSWEG01.pdf)(SAS1-9046-B) — 4.4절은 charge pump와 외부 VCC의 초기화 값
- [Sino Wealth SH1106 데이터시트](https://ssd1306.readthedocs.io/en/1.5.0/_downloads/SH1106.pdf)(V2.2) — Display Data RAM과 명령 1·2·12
- [ST RM0090](https://www.st.com/resource/en/reference_manual/dm00031020.pdf)(Rev 23) — DMA2 요청 표의 SPI1_TX, CCM RAM과 버스 연결
- [ST HAL v1.8.3 `stm32f4xx_hal_spi.c`](https://github.com/STMicroelectronics/stm32f4xx-hal-driver/blob/v1.8.3/Src/stm32f4xx_hal_spi.c) — DMA 전송을 마치는 순서

## 관련 항목

- [4-08: SPI 드라이버](/blog/embedded/modern-recipes/part4-08-spi-driver) — 멈추지 않는 대기와 CS 경계
- [4-10: DMA 기초](/blog/embedded/modern-recipes/part4-10-dma-basics) — 전송 중인 버퍼를 고쳤을 때 생기는 일
- [10-10: 통신 프로토콜 분석](/blog/embedded/modern-recipes/part10-10-protocol-analyzer) — SPI 파형을 바이트로 풀어 보기
