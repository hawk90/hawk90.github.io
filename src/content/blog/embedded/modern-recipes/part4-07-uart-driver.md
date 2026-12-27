---
title: "UART 드라이버 구현 — polling·interrupt·DMA 3가지 방식 비교"
slug: "embedded/modern-recipes/part4-07-uart-driver"
date: 2026-04-13T09:41:00
description: "로그 한 줄을 찍는 3.3 ms 동안 제어 루프가 밀리고 받던 명령이 사라집니다. 같은 함수 네 개를 폴링·인터럽트·DMA로 만들어 레지스터 모델에서 비교하고, 언제 무엇으로 바꿀지와 버퍼 크기를 계산으로 정합니다."
series: "Modern Embedded Recipes"
seriesOrder: 41
tags: [recipes, bare-metal, uart]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **"기다릴 수 있으면 폴링, 기다릴 수 없으면 인터럽트와 버퍼, 인터럽트도 제때 못 들어오면 DMA입니다."** 세 방식 모두 선로에서 걸리는 시간은 같습니다. 달라지는 것은 그동안 CPU가 무엇을 하느냐입니다.

## 어떤 상황에서 쓰나

모터를 1 ms마다 제어하는 STM32F407 펌웨어가 있습니다. 상태를 보려고 10 ms마다 40바이트짜리 로그를 한 줄씩 찍기 시작했습니다. 그 뒤로 모터가 가끔 떨리고, PC에서 보낸 `SET 1500` 명령이 어쩌다 한 번씩 무시됩니다. 로그를 빼면 둘 다 사라집니다.

UART(Universal Asynchronous Receiver/Transmitter)는 느립니다. 115200 baud, 8N1에서 한 바이트는 start 1비트, 데이터 8비트, stop 1비트를 더한 10비트라 86.8 µs가 걸립니다. 40바이트면 3.5 ms로, 제어 주기의 세 배가 넘습니다. 이 글의 질문은 **그 시간에 누가 기다리는가**입니다. 같은 함수 네 개를 세 방식으로 만들고, 같은 상황에 넣어 비교합니다.

```c title="uart.h"
/* uart.h: one interface, three implementations (USART1 on STM32F407) */
#pragma once
#include "stm32f4xx.h"

#define UART_TX_SIZE 256u                    /* power of two */
#define UART_RX_SIZE 256u                    /* power of two */

extern volatile uint32_t uart_rx_lost;       /* overrun events, each lost 1 byte or more */

void uart_init(uint32_t pclk, uint32_t baud);
int  uart_write(const char *s, uint32_t n);  /* n, or -1: no room, nothing queued */
int  uart_getc(void);                        /* 0..255, or -1: nothing received */
void uart_flush(void);                       /* returns when the last stop bit has left */

void uart_pins_init(void);                   /* clocks, PA9 = TX, PA10 = RX */
```

코드는 USART1(TX는 PA9, RX는 PA10)용입니다. 드라이버는 두 번 확인했습니다. 먼저 `arm-none-eabi-gcc` 16.2.0으로 경고 없이 빌드했습니다. 그다음 똑같은 파일을 PC에서 컴파일해, RM0090의 규칙대로 만든 레지스터 모델에 연결해 실행했습니다. 보드에서는 실행하지 않았습니다. 모델은 [글 끝](#모델로-재현하기)에 있습니다.

## 핵심 개념

### 플래그 네 개

USART는 바이트를 두 칸에 나눠 둡니다. CPU가 쓰는 `DR`(데이터 레지스터)과, 거기서 받아 핀으로 한 비트씩 내보내는 시프트 레지스터입니다. 받을 때도 순서만 반대입니다. 상태 레지스터 `SR`의 네 비트가 두 칸의 상태를 알려 줍니다.

| `SR` 비트 | 1이면 | 0으로 돌아가는 때 |
|---|---|---|
| `TXE` | `DR`이 비어 다음 바이트를 써도 됨 | `DR`에 쓸 때 |
| `TC` | 시프트 레지스터까지 비어 stop 비트가 나갔음 | `SR`을 읽고 `DR`에 쓸 때, 또는 0을 쓸 때 |
| `RXNE` | 받은 바이트가 `DR`에 있음 | `DR`을 읽을 때 |
| `ORE` | 앞 바이트를 읽기 전에 다음 바이트가 다 와서 **적어도 하나를 잃음** | `SR`을 읽고 `DR`을 읽을 때 |

받는 쪽의 `DR`은 한 칸뿐입니다. 그래서 받은 바이트를 86.8 µs 안에 꺼내지 않으면 다음 바이트가 사라집니다.

### 속도 정하기

USART1은 APB2에 있고, [4-04](/blog/embedded/modern-recipes/part4-04-clock-setup)의 설정에서 84 MHz를 받습니다. 16배 오버샘플링에서 `BRR`에는 클록을 baud로 나눈 값을 반올림해 넣습니다. 84,000,000 ÷ 115,200 = 729.17이므로 729입니다.

ST의 HAL은 중간 계산에서 한 번 버리므로 1만큼 다른 값이 나올 때가 있습니다. 42 MHz에서 HAL은 364, 이 식은 365입니다. 디버거로 본 `BRR`이 1 다르다고 해서 틀린 것은 아닙니다. 오차를 얼마까지 견디는지는 [1-04](/blog/embedded/modern-recipes/part1-04-uart-hardware)에서 계산합니다.

## 코드 예제

### 1. Polling UART

핀과 클록은 세 방식이 같습니다. `gpio.h`와 `gpio.c`는 [4-03](/blog/embedded/modern-recipes/part4-03-gpio-driver)의 드라이버입니다.

```c title="uart_pins.c"
/* uart_pins.c */
#include "gpio.h"
#include "uart.h"

void uart_pins_init(void)
{
    RCC->AHB1ENR |= RCC_AHB1ENR_GPIOAEN;
    RCC->APB2ENR |= RCC_APB2ENR_USART1EN;
    (void)RCC->APB2ENR;                      /* wait for the clock enable */
    gpio_init(GPIOA, 9,  &(gpio_config_t){ .mode = GPIO_MODE_AF, .speed = GPIO_SPEED_HIGH,
                                           .pull = GPIO_PULL_UP, .af = 7 });
    gpio_init(GPIOA, 10, &(gpio_config_t){ .mode = GPIO_MODE_AF, .pull = GPIO_PULL_UP, .af = 7 });
}
```

폴링은 플래그가 설 때까지 제자리에서 기다리는 방식입니다. `uart_write()`의 `while`을 보면 됩니다.

```c title="uart_poll.c"
/* uart_poll.c */
#include "uart.h"

volatile uint32_t uart_rx_lost;

void uart_init(uint32_t pclk, uint32_t baud)
{
    uart_pins_init();
    USART1->BRR = (pclk + baud / 2u) / baud;             /* rounded, OVER8 = 0 */
    USART1->CR1 = USART_CR1_UE | USART_CR1_TE | USART_CR1_RE;
}

int uart_write(const char *s, uint32_t n)
{
    for (uint32_t i = 0; i < n; i++) {
        while (!(USART1->SR & USART_SR_TXE)) { }         /* DR still full */
        USART1->DR = (uint8_t)s[i];
    }
    return (int)n;
}

int uart_getc(void)
{
    uint32_t sr = USART1->SR;
    if (!(sr & (USART_SR_RXNE | USART_SR_ORE))) return -1;
    uint8_t c = (uint8_t)USART1->DR;                     /* SR then DR also clears ORE */
    if (sr & USART_SR_ORE) uart_rx_lost++;
    return (sr & USART_SR_RXNE) ? c : -1;
}

void uart_flush(void)
{
    while (!(USART1->SR & USART_SR_TC)) { }
}
```

`uart_write()`는 마지막 바이트를 `DR`에 넣자마자 돌아옵니다. 처음 두 바이트는 시프트 레지스터와 `DR`로 바로 들어가므로, 기다리는 시간은 40바이트가 아니라 38바이트만큼인 38 × 86.8 µs = 3.30 ms입니다.

이 3.30 ms 동안 제어 계산은 시작하지 못합니다. `uart_getc()`도 불리지 않습니다. 로그를 찍기 시작하고 0.2 ms 뒤에 명령 9바이트가 도착하면 이렇게 됩니다.

![폴링에서는 uart_write가 3.30 ms 동안 돌아오지 않아 21, 22, 23 ms의 제어 계산이 밀리고 받는 명령은 첫 글자만 남는다. 인터럽트에서는 바로 돌아와 제어 계산이 제시간에 실행되고 아홉 바이트를 모두 받는다](/images/blog/modern-recipes/diagrams/part4-07-log-vs-command.svg)

처음 온 `S`는 `DR`에 남아 있고, 뒤의 여덟 바이트는 들어갈 곳이 없어 사라집니다. `ORE`는 비트 하나라 여덟 개를 잃어도 한 번만 섭니다. `uart_rx_lost`를 잃은 바이트 수로 읽으면 안 되는 이유입니다.

대기 루프 안에서 `RXNE`도 함께 확인하면 명령은 살릴 수 있습니다. 그래도 제어 계산이 밀리는 것은 그대로입니다.

### 2. Interrupt + ring buffer

`main()`은 보낼 것을 버퍼에 넣기만 하고, `DR`이 빌 때마다 ISR이 하나씩 옮깁니다. 버퍼는 끝에 닿으면 처음으로 돌아가는 링 버퍼입니다. `tx_head`는 지금까지 넣은 개수, `tx_tail`은 지금까지 꺼낸 개수이고, 버퍼 크기로 나눈 나머지가 칸 번호입니다. 두 값의 차이가 남은 바이트 수입니다.

![칸이 16개인 송신 링 버퍼. tx_head는 19로 3번 칸을 가리키고 main만 쓴다. tx_tail은 11로 11번 칸을 가리키고 ISR만 쓴다. 보낼 바이트는 11번부터 15번까지의 조각과 0번부터 2번까지의 조각으로 나뉜다](/images/blog/modern-recipes/diagrams/part4-07-tx-ring.svg)

그림은 칸을 16개로 줄인 것입니다. 아래의 두 조각은 DMA에서 다시 씁니다. 코드에서는 **누가 어느 변수를 쓰는지**와 `TXEIE`를 켜고 끄는 두 곳을 봅니다.

```c title="uart_irq.c"
/* uart_irq.c */
#include "uart.h"

volatile uint32_t uart_rx_lost;
static volatile uint8_t  tx_buf[UART_TX_SIZE], rx_buf[UART_RX_SIZE];
static volatile uint32_t tx_head, rx_tail;               /* written by main() only */
static volatile uint32_t tx_tail, rx_head;               /* written by the ISR only */

void uart_init(uint32_t pclk, uint32_t baud)
{
    uart_pins_init();
    USART1->BRR = (pclk + baud / 2u) / baud;
    USART1->CR1 = USART_CR1_UE | USART_CR1_TE | USART_CR1_RE | USART_CR1_RXNEIE;
    NVIC_SetPriority(USART1_IRQn, 5);
    NVIC_EnableIRQ(USART1_IRQn);
}

void USART1_IRQHandler(void)
{
    uint32_t sr = USART1->SR;

    if (sr & (USART_SR_RXNE | USART_SR_ORE)) {
        uint8_t c = (uint8_t)USART1->DR;                 /* clears RXNE and ORE */
        if (sr & USART_SR_ORE) uart_rx_lost++;
        if (sr & USART_SR_RXNE) {
            uint32_t h = rx_head;
            if (h - rx_tail < UART_RX_SIZE) {
                rx_buf[h % UART_RX_SIZE] = c;
                rx_head = h + 1;
            } else {
                uart_rx_lost++;                          /* main() came too late */
            }
        }
    }

    if ((sr & USART_SR_TXE) && (USART1->CR1 & USART_CR1_TXEIE)) {
        uint32_t t = tx_tail;
        if (t != tx_head) {
            USART1->DR = tx_buf[t % UART_TX_SIZE];
            tx_tail = ++t;                               /* main() may reuse the slot */
        }
        if (t == tx_head) USART1->CR1 &= ~USART_CR1_TXEIE;   /* nothing left to send */
    }
}

int uart_write(const char *s, uint32_t n)
{
    uint32_t h = tx_head;
    if (n > UART_TX_SIZE - (h - tx_tail)) return -1;     /* whole line or nothing */
    for (uint32_t i = 0; i < n; i++) tx_buf[(h + i) % UART_TX_SIZE] = (uint8_t)s[i];
    tx_head = h + n;                                     /* publish, then wake the ISR */
    USART1->CR1 |= USART_CR1_TXEIE;
    return (int)n;
}

int uart_getc(void)
{
    uint32_t t = rx_tail;
    if (t == rx_head) return -1;
    uint8_t c = rx_buf[t % UART_RX_SIZE];
    rx_tail = t + 1;
    return c;
}

void uart_flush(void)
{
    while (tx_tail != tx_head) { }                       /* ring empty */
    while (!(USART1->SR & USART_SR_TC)) { }              /* shift register empty */
}
```

- **`TXEIE`는 보낼 것이 있을 때만 켭니다.** `TXE`는 `DR`이 비어 있는 동안 늘 1입니다. 계속 켜 두면 보낼 것이 없어도 ISR이 끝없이 실행됩니다.
- **변수마다 쓰는 쪽이 하나입니다.** 그래서 인터럽트를 막지 않아도 개수가 어긋나지 않습니다. 이유는 [6-09](/blog/embedded/modern-recipes/part6-09-isr-api)에 있습니다. `CR1`은 양쪽이 고치지만, ISR은 `TXEIE`를 끄기만 하고 `main()`은 `tx_head`를 먼저 올린 뒤 켭니다. 엇갈려도 ISR이 한 번 더 들어와 다시 끌 뿐입니다.
- **자리가 모자라면 한 줄을 통째로 거절합니다.** 들어가는 만큼만 넣으면 잘린 줄과 다음 줄이 붙어, 틀린 값이 그럴듯하게 찍힙니다. `-1`을 받은 쪽은 버린 줄의 수를 세어 다음 줄에 함께 찍습니다.
- **`RXNE`가 0이어도 `ORE`가 1이면 `DR`을 읽습니다.** 그러지 않으면 `ORE`가 지워지지 않아 ISR이 끝없이 되풀이됩니다([10-07](/blog/embedded/modern-recipes/part10-07-interrupt-debugging#uart는-오류-플래그도-같은-irq로-옵니다)).

우선순위 5는 [4-05](/blog/embedded/modern-recipes/part4-05-interrupt-handling#우선순위-정하기)에서 데드라인으로 정한 값입니다.

### 3. DMA UART

인터럽트 방식은 바이트마다 CPU를 부릅니다. DMA(Direct Memory Access)는 `TXE`가 설 때마다 메모리에서 `DR`로 옮기는 일을 대신합니다. 부르는 쪽의 함수와 송신 버퍼는 그대로 두고, ISR이 하던 복사만 넘깁니다.

DMA는 버퍼 끝에서 처음으로 돌아갈 줄 모릅니다. 그래서 `tx_kick()`은 그림의 첫 조각만 맡기고, 끝나면 다음 조각을 맡깁니다.

```c title="uart_dma.c"
/* uart_dma.c: same tx ring, but the DMA copies each contiguous piece */
#include "uart.h"

#define S7_ALL (DMA_HIFCR_CTCIF7 | DMA_HIFCR_CHTIF7 | DMA_HIFCR_CTEIF7 \
              | DMA_HIFCR_CDMEIF7 | DMA_HIFCR_CFEIF7)
#define S5_ALL (DMA_HIFCR_CTCIF5 | DMA_HIFCR_CHTIF5 | DMA_HIFCR_CTEIF5 \
              | DMA_HIFCR_CDMEIF5 | DMA_HIFCR_CFEIF5)
#define ADDR(p) ((uint32_t)(uintptr_t)(p))

volatile uint32_t uart_rx_lost;                          /* never counted here: see 4-10 */
volatile uint32_t uart_tx_errors;
static volatile uint8_t  tx_buf[UART_TX_SIZE], rx_buf[UART_RX_SIZE];
static volatile uint32_t tx_head, tx_tail, tx_len;       /* tx_len: bytes the DMA owns now */
static uint32_t rx_pos;

void uart_init(uint32_t pclk, uint32_t baud)
{
    uart_pins_init();
    RCC->AHB1ENR |= RCC_AHB1ENR_DMA2EN;
    (void)RCC->AHB1ENR;

    DMA2_Stream5->CR = 0;                                /* RX: stream 5, channel 4 */
    while (DMA2_Stream5->CR & DMA_SxCR_EN) { }
    DMA2->HIFCR = S5_ALL;
    DMA2_Stream5->PAR  = ADDR(&USART1->DR);
    DMA2_Stream5->M0AR = ADDR(rx_buf);
    DMA2_Stream5->NDTR = UART_RX_SIZE;
    DMA2_Stream5->FCR  = 0;
    DMA2_Stream5->CR   = (4u << DMA_SxCR_CHSEL_Pos) | DMA_SxCR_MINC | DMA_SxCR_CIRC;
    DMA2_Stream5->CR  |= DMA_SxCR_EN;

    DMA2_Stream7->CR = 0;                                /* TX: stream 7, channel 4 */
    while (DMA2_Stream7->CR & DMA_SxCR_EN) { }
    DMA2->HIFCR = S7_ALL;
    DMA2_Stream7->PAR = ADDR(&USART1->DR);
    DMA2_Stream7->FCR = 0;
    DMA2_Stream7->CR  = (4u << DMA_SxCR_CHSEL_Pos) | DMA_SxCR_DIR_0 | DMA_SxCR_MINC
                      | DMA_SxCR_TCIE | DMA_SxCR_TEIE;
    NVIC_SetPriority(DMA2_Stream7_IRQn, 5);
    NVIC_EnableIRQ(DMA2_Stream7_IRQn);

    USART1->BRR = (pclk + baud / 2u) / baud;
    USART1->CR3 = USART_CR3_DMAT | USART_CR3_DMAR;
    USART1->CR1 = USART_CR1_UE | USART_CR1_TE | USART_CR1_RE;
}

static void tx_kick(void)                                /* only while the DMA is idle */
{
    uint32_t t = tx_tail, n = tx_head - t;
    uint32_t to_end = UART_TX_SIZE - t % UART_TX_SIZE;
    if (n > to_end) n = to_end;                          /* the rest goes next time */
    tx_len = n;
    if (n == 0) return;
    USART1->SR = ~USART_SR_TC;                           /* the DMA does not clear TC */
    DMA2_Stream7->M0AR = ADDR(&tx_buf[t % UART_TX_SIZE]);
    DMA2_Stream7->NDTR = n;
    __DMB();                                             /* bytes in memory before EN */
    DMA2_Stream7->CR |= DMA_SxCR_EN;
}

void DMA2_Stream7_IRQHandler(void)
{
    uint32_t done = DMA2->HISR & (DMA_HISR_TCIF7 | DMA_HISR_TEIF7);
    DMA2->HIFCR = S7_ALL;
    if (!done) return;
    if (done & DMA_HISR_TEIF7) uart_tx_errors++;         /* this piece is dropped */
    tx_tail += tx_len;                                   /* give the bytes back */
    tx_kick();
}

int uart_write(const char *s, uint32_t n)
{
    uint32_t h = tx_head;
    if (n > UART_TX_SIZE - (h - tx_tail)) return -1;
    for (uint32_t i = 0; i < n; i++) tx_buf[(h + i) % UART_TX_SIZE] = (uint8_t)s[i];
    tx_head = h + n;
    if (tx_len == 0) tx_kick();                          /* else the ISR will see tx_head */
    return (int)n;
}

int uart_getc(void)
{
    uint32_t w = (UART_RX_SIZE - DMA2_Stream5->NDTR) % UART_RX_SIZE;
    if (rx_pos == w) return -1;
    uint8_t c = rx_buf[rx_pos];
    rx_pos = (rx_pos + 1) % UART_RX_SIZE;
    return c;
}

void uart_flush(void)
{
    while (tx_tail != tx_head) { }
    while (!(USART1->SR & USART_SR_TC)) { }
}
```

- **스트림과 채널은 칩에 고정된 짝입니다.** USART1의 수신은 DMA2 스트림 2나 5, 송신은 스트림 7이고 채널은 모두 4입니다(RM0090 Table 44). 이 코드는 수신에 5를 씁니다.
- **`tx_len`이 0일 때만 새로 시작합니다.** 0이 아니면 DMA가 그 바이트들을 읽는 중입니다. 완료 인터럽트가 `tx_tail`을 옮긴 뒤에야 그 칸을 다시 쓸 수 있습니다. 전송 오류(`TEIF7`)에서도 `tx_tail`을 옮기므로 버퍼가 영영 막히지는 않습니다. 대신 그 조각은 잃습니다.
- **`__DMB()`는 버퍼를 먼저, `EN`을 나중에 쓰게 합니다.** DMA는 CPU와 따로 메모리를 읽으므로, 새 바이트가 메모리에 닿기 전에 시작하면 옛 값을 보낼 수 있습니다([2-10](/blog/embedded/modern-recipes/part2-10-memory-barrier)).
- **수신은 원형 모드로 계속 돕니다.** `NDTR`은 버퍼 끝까지 남은 개수이므로, 크기에서 빼면 DMA가 다음에 쓸 칸입니다.

이 수신 코드에는 구멍이 있습니다. `main()`이 버퍼 한 바퀴만큼 늦으면 덮어쓴 것을 알아차리지 못합니다. `uart_rx_lost`도 늘 0입니다. 덮어쓰기를 찾아내는 함수와, 선로가 조용해지면 알려 주는 IDLE 인터럽트는 [4-10](/blog/embedded/modern-recipes/part4-10-dma-basics#덮어쓰기를-알아차리는-함수)에서 만듭니다. STM32F407에는 CPU만 읽고 쓰는 CCM RAM이 따로 있어, 버퍼를 거기에 두면 DMA가 닿지 못한다는 점도 그 글에 있습니다.

## 측정 / 동작 확인

### 같은 1초를 세 방식으로

처음의 상황을 모델에서 1초 동안 돌렸습니다. 1 ms마다 제어 계산, 10 ms마다 로그 한 줄, 20.2 ms에 `SET 1500` 명령이 옵니다.

```text
$ ./t_poll 10
longest uart_write  3.30 ms, control late by up to    2.31 ms
lines sent 100, refused 0, wire ok
command received "S", overruns 1, interrupts 0
$ ./t_irq 10
longest uart_write  0.00 ms, control late by up to    0.00 ms
lines sent 100, refused 0, wire ok
command received "SET 1500$", overruns 0, interrupts 4014
$ ./t_dma 10
longest uart_write  0.00 ms, control late by up to    0.00 ms
lines sent 100, refused 0, wire ok
command received "SET 1500$", overruns 0, interrupts 113
```

`$`는 줄바꿈을 눈에 보이게 바꾼 것입니다. `wire ok`는 선로에 나간 바이트가 받아들인 줄과 모두 같고, `uart_flush()`가 마지막 바이트까지 기다렸다는 뜻입니다.

폴링은 제어 계산을 2.31 ms 늦췄고 명령은 `S`만 받았습니다. 모터의 떨림과 무시된 명령이 한 원인에서 나온 셈입니다. 나머지 둘은 모두 받았습니다. 차이는 인터럽트 횟수입니다. 인터럽트 방식은 보낸 4,005바이트와 받은 9바이트마다 한 번씩, DMA는 조각마다 한 번씩입니다.

`0.00 ms`는 공짜라는 뜻이 아닙니다. 모델은 레지스터 접근 한 번을 0.1 µs로 칠 뿐, 메모리 복사나 ISR에 들어가고 나오는 시간을 세지 않습니다. 바이트 시간으로 정해지는 3.30 ms와 횟수만 믿을 수 있습니다.

모델의 시간은 레지스터에 접근할 때만 흐르고, ISR도 그때만 끼어듭니다. 그래서 확인하지 못하는 것이 둘 있습니다.

- `main()`과 ISR이 링 버퍼의 변수를 두고 부딪치지 않는지는 알 수 없습니다. 그것은 [10-09](/blog/embedded/modern-recipes/part10-09-timing-race-diag#3-인터럽트를-모든-자리에-넣어-봅니다)처럼 명령마다 인터럽트를 넣어 봐야 합니다.
- 버퍼에 바이트가 남은 채 `uart_flush()`를 부르면 PC에서는 돌아오지 않습니다. 변수만 읽으며 기다리는 동안 시간이 멈춰 있기 때문입니다. 시험은 버퍼가 빈 다음에 부릅니다.

QEMU로는 이 비교를 할 수 없습니다. 그 USART 모델은 쓴 바이트를 곧바로 내보냅니다([10-05](/blog/embedded/modern-recipes/part10-05-uart-not-printing#qemu에서는-나오는데-보드에서-조용하다면)).

실제 보드에서는 `uart_write()` 앞뒤로 핀을 올렸다 내려 폭을 잽니다. 폴링에서 3.30 ms가 나오면 이 계산이 맞는 것입니다. 인터럽트 방식에서는 그 폭이 복사 시간으로 줄고, ISR의 클록 수는 [10-07의 방법](/blog/embedded/modern-recipes/part10-07-interrupt-debugging#누가-얼마나-막는지-잽니다)으로 재서 앞의 표에 넣습니다.

### 어느 방식도 선로를 넓혀 주지 않습니다

로그를 1 ms마다 찍으면 어떻게 될까요? 초당 40,000바이트인데 선로는 11,520바이트만 나릅니다.

```text
$ ./t_poll 1
longest uart_write  3.46 ms, control late by up to 2469.59 ms
lines sent 1000, refused 0, wire ok
command received "", overruns 0, interrupts 0
$ ./t_irq 1
longest uart_write  0.00 ms, control late by up to    0.00 ms
lines sent 294, refused 706, wire ok
command received "SET 1500$", overruns 0, interrupts 11774
$ ./t_dma 1
longest uart_write  0.00 ms, control late by up to    0.00 ms
lines sent 291, refused 709, wire ok
command received "SET 1500$", overruns 0, interrupts 127
```

폴링은 줄을 하나도 잃지 않은 대신 1초 분량에 3.47초가 걸렸습니다. 제어가 2.47초 밀렸으니 이쪽이 더 위험합니다. 나머지 둘은 제어를 지키고 열 줄 가운데 일곱 줄을 거절했습니다. DMA로 바꿔도 나가는 줄 수는 294와 291로 거의 같습니다. 버퍼를 키워도 처음 몇 줄을 더 받아 줄 뿐입니다. 이때는 로그를 줄이거나 baud를 올립니다.

폴링의 `overruns 0`은 잃지 않았다는 뜻이 아닙니다. `uart_getc()`를 한 번도 부르지 못해 세지 못한 것입니다. 부를 틈이 없던 코드의 카운터는 증거가 되지 않습니다.

## 어느 방식을 고를까

먼저 **평균**을 봅니다. 초당 보낼 바이트가 baud ÷ 10보다 많으면 방식을 고를 문제가 아닙니다. 그다음 송신과 수신을 따로 정합니다. 섞어 써도 됩니다.

| 방향 | 계산할 것 | 조건 | 방식 |
|---|---|---|---|
| 송신 | 한 번에 보낼 바이트 × 바이트 시간 | 그만큼 멈춰도 됨 | 폴링 |
| 송신 | 한 번에 보낼 바이트 × 바이트 시간 | 멈추면 안 됨 | 인터럽트 + 버퍼 |
| 수신 | `uart_getc()`를 부르는 가장 긴 간격 | 한 바이트 시간보다 짧음 | 폴링 |
| 수신 | USART ISR이 막히는 가장 긴 시간 | 한 바이트 시간보다 짧음 | 인터럽트 + 버퍼 |
| 수신 | USART ISR이 막히는 가장 긴 시간 | 한 바이트 시간보다 긺 | DMA |

마지막 두 줄의 막히는 시간에는 `__disable_irq()` 구간과, USART보다 급하거나 같은 ISR의 실행 시간이 들어갑니다. 한 바이트 시간은 115200 baud에서 86.8 µs이지만 921600 baud에서는 10.9 µs입니다. **같은 코드가 baud만 올려도 표의 다음 줄로 넘어갑니다.** DMA도 `main()`이 버퍼 한 바퀴보다 늦으면 잃습니다.

송신에서 DMA로 갈 이유는 CPU 시간입니다. ISR 한 번이 100클록이라고 하면(자기 코드에서 재서 바꿔 넣을 값입니다) 168 MHz에서 이렇게 계산됩니다.

| 상황 | ISR 횟수 | CPU 시간 |
|---|---:|---:|
| 이 글의 로그, 115200 baud | 초당 4,014번 | 0.24% |
| 921600 baud로 양방향을 쉬지 않고 | 초당 184,320번 | 11% |

첫 줄이라면 DMA로 바꿔서 얻을 것이 거의 없습니다. 스트림 설정과 버퍼의 주인을 챙기는 일만 늘어납니다. 둘째 줄이라면 바꿀 만합니다.

### 버퍼 크기

- **송신:** 몰아서 찍는 가장 긴 묶음이 들어가야 합니다. 256바이트면 40바이트 줄 여섯 개입니다. 부팅할 때 열 줄을 한꺼번에 찍는다면 모자랍니다.
- **수신:** `main()`이 자리를 비우는 가장 긴 시간을 바이트 시간으로 나눕니다. 화면을 그리느라 20 ms를 비운다면 231바이트이므로 256이 필요합니다.

코드의 `%`는 크기가 2의 거듭제곱일 때만 맞습니다. 개수가 2^32를 넘어 0으로 돌아가는 순간에 칸 번호가 어긋나기 때문입니다. 개수끼리의 뺄셈은 크기와 상관없이 맞습니다.

## 자주 보는 함정

> ⚠️ `TXE`를 전송 완료로 읽음

`TXE`는 `DR`이 비었다는 뜻이고, 마지막 바이트는 아직 핀으로 나가는 중입니다. 이때 클록을 끄거나 저전력 모드에 들어가거나 리셋하면 마지막 글자가 깨집니다. 송신이 끝났는지는 `TC`로 봅니다. `uart_flush()`에서 `TC` 대기를 빼고 모델을 돌리면 마지막 바이트가 나가기 전에 돌아와 `wire BROKEN`이 찍힙니다. RS-485에서 송신기를 끄는 때도 `TC`입니다([1-11](/blog/embedded/modern-recipes/part1-11-rs485-rs422)).

버퍼가 있으면 순서도 중요합니다. **버퍼가 빈 것을 먼저, `TC`를 나중에** 봅니다. 거꾸로 하면 지난 전송이 남긴 `TC` = 1을 보고 통과한 뒤 버퍼가 비기를 기다리게 됩니다. 버퍼가 빈 순간 마지막 바이트는 아직 나가는 중인데 `uart_flush()`는 돌아와 버립니다.

> ⚠️ DMA 송신에서 지난번 `TC`를 믿음

`TC`는 `SR`을 읽고 `DR`에 쓰면 지워집니다. DMA는 `DR`에 쓰기만 하므로 지난 전송의 `TC`가 1로 남습니다. RM0090 30.3.13절의 순서대로 새로 시작하기 전에 0을 써서 지웁니다. `tx_kick()`의 `USART1->SR = ~USART_SR_TC;`가 그 줄입니다. 이 줄을 빼도 모델은 `wire BROKEN`을 찍습니다.

> ⚠️ 인터럽트를 막은 채 `uart_flush()`를 부름

버퍼를 비우는 것은 ISR이나 DMA 완료 인터럽트입니다. 인터럽트를 막은 구간이나 우선순위가 같거나 더 급한 ISR 안에서 부르면 영원히 기다립니다. HardFault 핸들러처럼 인터럽트를 믿을 수 없는 곳에서는 폴링으로 직접 씁니다. 그래서 인터럽트 드라이버를 쓰는 펌웨어에도 폴링 출력 함수 하나는 남겨 둡니다.

> ⚠️ ISR과 `main()`이 함께 `uart_write()`를 부름

`tx_head`를 쓰는 곳이 둘이 되어 줄이 겹쳐 써집니다. ISR에서는 표시만 남기고 `main()`에서 찍거나, `uart_write()`의 본문을 임계 구역으로 감쌉니다. 여러 태스크가 찍는 로그는 [10-11](/blog/embedded/modern-recipes/part10-11-logging-system)에서 다룹니다.

> ⚠️ 다른 STM32에 그대로 옮김

STM32L4와 H7의 USART에는 `SR`과 `DR`이 없습니다. `ISR`, `ICR`, `RDR`, `TDR`로 나뉘어 있고, `ORE`는 `ICR`에 1을 써서 지웁니다. DMA의 스트림 번호도 칩마다 다시 찾습니다.

## 모델로 재현하기

[4-03](/blog/embedded/modern-recipes/part4-03-gpio-driver)의 `gpio.h`, `gpio.c`와 앞의 파일 다섯 개를 한 폴더에 두고, 아래 두 파일은 `host/` 폴더에 저장합니다. PC에서는 C++17 컴파일러만 있으면 됩니다. 이 글은 Apple clang 21로 실행했습니다.

```bash
build() { c++ -std=c++17 -O1 -Wall -Wextra -Ihost -I. -x c++ "$@" host/sim.cpp; }
build uart_poll.c -o t_poll
build uart_irq.c -DHAS_ISR=USART1_IRQHandler -DHAS_ISR_NO=37 -o t_irq
build uart_dma.c -DHAS_ISR=DMA2_Stream7_IRQHandler -DHAS_ISR_NO=70 -o t_dma
./t_poll 10; ./t_irq 10; ./t_dma 10
```

실행할 때 주는 숫자는 로그를 몇 ms마다 찍을지입니다. 칩에 올릴 때는 같은 드라이버 파일을 이렇게 빌드합니다.

```bash
git clone --depth 1 -b v6.1.0 https://github.com/ARM-software/CMSIS_6
git clone --depth 1 -b v2.6.10 https://github.com/STMicroelectronics/cmsis-device-f4
for f in gpio uart_pins uart_poll uart_irq uart_dma; do
  arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -O2 -ffreestanding -Wall -Wextra -DSTM32F407xx \
    -Icmsis-device-f4/Include -ICMSIS_6/CMSIS/Core/Include -I. -c $f.c
done
```

펌웨어에는 `uart_poll.c`, `uart_irq.c`, `uart_dma.c` 가운데 하나만 링크합니다.

<details>
<summary>레지스터 모델: host/stm32f4xx.h</summary>

드라이버가 `#include "stm32f4xx.h"`로 ST의 헤더 대신 이 파일을 읽습니다. 레지스터를 읽고 쓰는 일이 모두 함수 호출로 바뀝니다.

```cpp title="host/stm32f4xx.h"
/* host/stm32f4xx.h: USART1 + DMA2 streams 5 and 7, written from RM0090 Rev 23.
   Time moves 0.1 us per register access. That cost is arbitrary; the 86.8 us
   per byte is not. Not modelled: baud errors, noise, bus delays, ISR entry cost. */
#pragma once
#include <cstdint>
#include <cstring>

enum { USART_SR_ORE = 1 << 3, USART_SR_RXNE = 1 << 5, USART_SR_TC = 1 << 6, USART_SR_TXE = 1 << 7,
       USART_CR1_RE = 1 << 2, USART_CR1_TE = 1 << 3, USART_CR1_RXNEIE = 1 << 5,
       USART_CR1_TXEIE = 1 << 7, USART_CR1_UE = 1 << 13, USART_CR3_DMAR = 1 << 6, USART_CR3_DMAT = 1 << 7,
       DMA_SxCR_EN = 1, DMA_SxCR_TEIE = 1 << 2, DMA_SxCR_TCIE = 1 << 4, DMA_SxCR_DIR_0 = 1 << 6,
       DMA_SxCR_CIRC = 1 << 8, DMA_SxCR_MINC = 1 << 10, DMA_SxCR_CHSEL_Pos = 25,
       DMA_HISR_TEIF7 = 1 << 25, DMA_HISR_TCIF7 = 1 << 27,
       DMA_HIFCR_CTCIF7 = 1 << 27, DMA_HIFCR_CHTIF7 = 1 << 26, DMA_HIFCR_CTEIF7 = 1 << 25,
       DMA_HIFCR_CDMEIF7 = 1 << 24, DMA_HIFCR_CFEIF7 = 1 << 22,
       DMA_HIFCR_CTCIF5 = 1 << 11, DMA_HIFCR_CHTIF5 = 1 << 10, DMA_HIFCR_CTEIF5 = 1 << 9,
       DMA_HIFCR_CDMEIF5 = 1 << 8, DMA_HIFCR_CFEIF5 = 1 << 6, RCC_AHB1ENR_DMA2EN = 1 << 22 };
enum IRQn_Type { USART1_IRQn = 37, DMA2_Stream7_IRQn = 70 };
static inline void NVIC_SetPriority(IRQn_Type, uint32_t) {}
void NVIC_EnableIRQ(IRQn_Type irq);
static inline void __DMB() {}

uint32_t sim_read(int reg);
void sim_write(int reg, uint32_t value);
template <int R> struct Reg {                  /* one register: every access goes to the model */
    operator uint32_t() const { return sim_read(R); }
    Reg &operator=(uint32_t v) { sim_write(R, v); return *this; }
    Reg &operator|=(uint32_t v) { sim_write(R, sim_read(R) | v); return *this; }
    Reg &operator&=(uint32_t v) { sim_write(R, sim_read(R) & v); return *this; }
};
enum { SR, DR, BRR, CR1, CR3, AHB1ENR, HISR, HIFCR, S5 = 16, S7 = 32, S_CR = 0, S_NDTR, S_PAR, S_M0AR, S_FCR };
template <int B> struct Stream {
    Reg<B + S_CR> CR; Reg<B + S_NDTR> NDTR; Reg<B + S_PAR> PAR; Reg<B + S_M0AR> M0AR; Reg<B + S_FCR> FCR;
};
inline struct { Reg<SR> SR; Reg<DR> DR; Reg<BRR> BRR; Reg<CR1> CR1; Reg<CR3> CR3; } sim_usart1;
inline struct { Reg<AHB1ENR> AHB1ENR; } sim_rcc;
inline struct { Reg<HISR> HISR; Reg<HIFCR> HIFCR; } sim_dma2;
inline Stream<S5> sim_s5;
inline Stream<S7> sim_s7;
#define USART1       (&sim_usart1)
#define RCC          (&sim_rcc)
#define DMA2         (&sim_dma2)
#define DMA2_Stream5 (&sim_s5)
#define DMA2_Stream7 (&sim_s7)
```

</details>

<details>
<summary>모델의 동작과 시험 프로그램: host/sim.cpp</summary>

```cpp title="host/sim.cpp"
/* host/sim.cpp: the model behind the registers, and the test program */
#include <cstdio>
#include <cstdlib>
#include <string>
#include "uart.h"

static const double TICK = 0.1, BYTE = 10e6 / 115200;   /* us */
static uint32_t reg[64];
static double now_us, tx_done, rx_next;
static bool shifting, in_isr, irq_on[2];
static uint32_t shift_byte, tdr, sr_seen, irqs, dma_i5, dma_i7;
static std::string wire, rx_line;                        /* sent bytes, bytes to receive */
#ifdef HAS_ISR
void HAS_ISR();
static const int ISR_NO = HAS_ISR_NO;
#else
static void none() {}
#define HAS_ISR none
static const int ISR_NO = 0;
#endif

/* the drivers store 32-bit addresses; put the host's upper half back */
static uint8_t *host(uint32_t low) { return (uint8_t *)(((uintptr_t)reg & ~(uintptr_t)0xffffffff) | low); }
void uart_pins_init() {}
void NVIC_EnableIRQ(IRQn_Type irq) { irq_on[irq == DMA2_Stream7_IRQn] = true; }

static void put_dr(uint32_t v) {
    if (!shifting) { shifting = true; shift_byte = v; tx_done = now_us + BYTE; }   /* TXE stays 1 */
    else           { tdr = v; reg[SR] &= ~USART_SR_TXE; }
}

static void step(double us) {                            /* let hardware run for us */
    now_us += us;
    if (shifting && now_us >= tx_done) {
        wire += (char)shift_byte;
        shifting = !(reg[SR] & USART_SR_TXE);
        if (shifting) { shift_byte = tdr; tx_done += BYTE; reg[SR] |= USART_SR_TXE; }
        else reg[SR] |= USART_SR_TC;
    }
    if ((reg[CR3] & USART_CR3_DMAT) && (reg[S7 + S_CR] & DMA_SxCR_EN) && (reg[SR] & USART_SR_TXE)) {
        put_dr(host(reg[S7 + S_M0AR])[dma_i7++]);
        if (--reg[S7 + S_NDTR] == 0) { reg[S7 + S_CR] &= ~DMA_SxCR_EN; reg[HISR] |= DMA_HISR_TCIF7; }
    }
    if (!rx_line.empty() && now_us >= rx_next) {
        uint8_t c = (uint8_t)rx_line[0];
        rx_line.erase(0, 1); rx_next += BYTE;
        if ((reg[CR3] & USART_CR3_DMAR) && (reg[S5 + S_CR] & DMA_SxCR_EN)) {
            host(reg[S5 + S_M0AR])[dma_i5++] = c;
            if (--reg[S5 + S_NDTR] == 0) { reg[S5 + S_NDTR] = UART_RX_SIZE; dma_i5 = 0; }
        } else if (reg[SR] & USART_SR_RXNE) reg[SR] |= USART_SR_ORE;      /* new byte is lost */
        else { reg[DR] = c; reg[SR] |= USART_SR_RXNE; }
    }
    bool usart = irq_on[0] && (((reg[CR1] & USART_CR1_RXNEIE) && (reg[SR] & (USART_SR_RXNE | USART_SR_ORE)))
                            || ((reg[CR1] & USART_CR1_TXEIE) && (reg[SR] & USART_SR_TXE)));
    bool dma = irq_on[1] && (reg[HISR] & DMA_HISR_TCIF7);
    if (!in_isr && ((ISR_NO == 37 && usart) || (ISR_NO == 70 && dma))) {
        in_isr = true; irqs++; HAS_ISR(); in_isr = false;
    }
}

uint32_t sim_read(int r) {
    step(TICK);
    uint32_t v = reg[r];
    if (r == SR) sr_seen = v;
    if (r == DR) reg[SR] &= ~(USART_SR_RXNE | (sr_seen & USART_SR_ORE));   /* ORE: SR, then DR */
    return v;
}
void sim_write(int r, uint32_t v) {
    if (r == DR) { reg[SR] &= ~USART_SR_TC; put_dr(v); }
    else if (r == SR) reg[SR] &= v | ~(uint32_t)(USART_SR_TC | USART_SR_RXNE);
    else if (r == HIFCR) reg[HISR] &= ~v;
    else {
        if (r == S7 + S_CR && (v & 1) && !(reg[r] & 1)) dma_i7 = 0;
        reg[r] = v;
    }
    step(TICK);
}

/* 1 ms control loop for one second, one 40-byte log line every LOG_EVERY ms,
   and one command that arrives while a line is going out */
int main(int argc, char **argv) {
    int log_every = argc > 1 ? atoi(argv[1]) : 10;
    char line[48];
    std::string cmd, accepted;
    double longest = 0, late = 0;
    int dropped = 0, lines = 0;
    reg[SR] = USART_SR_TXE | USART_SR_TC;                /* reset value */
    uart_init(84000000u, 115200u);
    if (reg[BRR] != 729) { puts("BRR?"); return 1; }
    double t0 = now_us;
    rx_line = "SET 1500\n"; rx_next = t0 + 20200 + BYTE;

    for (int ms = 0; ms < 1000; ms++) {
        while (now_us < t0 + ms * 1000.0) {              /* idle part of the loop */
            int c = uart_getc();
            if (c >= 0) cmd += (char)c;
            step(TICK);
        }
        if (now_us - (t0 + ms * 1000.0) > late) late = now_us - (t0 + ms * 1000.0);
        step(10);                                        /* the control step itself */
        if (ms % log_every == 0) {
            int n = snprintf(line, sizeof line, "t=%05d rpm=1500 cur=123 temp=045 ok=1", ms);
            line[n++] = '\r'; line[n++] = '\n';
            double w = now_us;
            if (uart_write(line, (uint32_t)n) == n) { accepted.append(line, (size_t)n); lines++; }
            else dropped++;
            if (now_us - w > longest) longest = now_us - w;
            if (n != 40) return 1;
        }
    }
    while (wire.size() < accepted.size()) step(TICK);
    uart_write("bye\r\n", 5); accepted += "bye\r\n";
    while (wire.size() + 1 < accepted.size()) step(TICK);
    uart_flush();                                        /* one byte left: must wait for it */
    for (char &c : cmd) if (c == '\n') c = '$';
    printf("longest uart_write %5.2f ms, control late by up to %7.2f ms\n", longest / 1000, late / 1000);
    printf("lines sent %d, refused %d, wire %s\n", lines, dropped, wire == accepted ? "ok" : "BROKEN");
    printf("command received \"%s\", overruns %u, interrupts %u\n", cmd.c_str(), uart_rx_lost, irqs);
}
```

</details>

## 정리

- 폴링 송신은 (바이트 수 − 2) × 바이트 시간만큼 `main()`을 멈춥니다. 그동안 받는 바이트도 하나만 남습니다.
- 인터럽트로 바꾸면 이 시간이 사라집니다. 자리가 모자랄 때 줄을 통째로 버리고, 버렸다는 사실을 셉니다.
- DMA는 ISR이 한 바이트 시간보다 오래 막히거나, ISR에 드는 CPU 시간이 부담될 때 고릅니다.
- 보낼 양이 baud ÷ 10을 넘으면 어느 방식으로도 풀리지 않습니다.
- 송신이 끝났는지는 버퍼, `TC` 순서로 확인합니다.

다음 [SPI 드라이버 편](/blog/embedded/modern-recipes/part4-08-spi-driver)에서는 바이트 교환을 한 CS 구간으로 묶고, 제한된 대기와 실패 뒤 상태를 관리합니다.

## 참고 자료

- [RM0090](https://www.st.com/resource/en/reference_manual/rm0090-stm32f407-advanced-armbased-32bit-mcus-stmicroelectronics.pdf) Rev 23 — 30.3.2절은 `TXE`와 `TC`, 30.3.3절은 `ORE`, 30.3.13절은 DMA 송수신, 30.6.1절은 `SR`, Table 44는 DMA2의 요청 번호
- [cmsis-device-f4 v2.6.10](https://github.com/STMicroelectronics/cmsis-device-f4/blob/v2.6.10/Include/stm32f407xx.h) — 레지스터와 비트의 이름

## 관련 항목

- [1-04: UART 하드웨어 동작](/blog/embedded/modern-recipes/part1-04-uart-hardware) — 샘플링과 허용 오차, FIFO가 있는 USART
- [4-10: DMA 기초](/blog/embedded/modern-recipes/part4-10-dma-basics) — 짧은 메시지와 덮어쓰기까지 다루는 DMA 수신
- [10-05: UART가 안 찍힐 때](/blog/embedded/modern-recipes/part10-05-uart-not-printing) — 한 글자도 나오지 않을 때의 점검 순서
- [Embedded C++ 5-03](/blog/embedded/embedded-cpp/part5-03-peripheral-abstraction) — 송신 완료 시점을 C++ 타입으로 나타내기
