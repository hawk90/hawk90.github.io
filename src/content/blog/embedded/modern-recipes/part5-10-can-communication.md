---
title: "CAN 통신 구현 — bxCAN Bit Timing·Filter·Mailbox·Error 상태"
slug: "embedded/modern-recipes/part5-10-can-communication"
date: 2026-04-14T09:58:00
description: "CAN 송신 함수는 성공했는데 상대가 못 받을 때, STM32F407 bxCAN의 오류 카운터와 LEC로 상대가 안 듣는지, 배선이 끊겼는지, 필터가 막는지 가립니다. 500 kbit/s 초기화부터 필터, 수신, bus-off 복구까지 한 드라이버로 만듭니다."
series: "Modern Embedded Recipes"
seriesOrder: 58
tags: [recipes, peripheral, can]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **"CAN 송신 함수가 돌려준 성공은 '보냈다'가 아니라 '맡겼다'입니다."** 정말 나갔는지는 mailbox의 상태로, 안 나간 이유는 오류 카운터로 봅니다.

## 어떤 상황에서 쓰나

STM32F407 보드에서 모터 제어기로 회전 명령을 보냅니다. `can_send_std()`는 0, 1, 2를 돌려주며 잘 되는 듯하더니 네 번째부터 -1만 돌려줍니다. 모터는 처음부터 한 번도 움직이지 않았습니다. 상대 보드의 케이블을 다시 꽂는 순간, 이번에는 아까 보낸 옛 명령 세 개가 한꺼번에 나가 모터가 갑자기 돕니다.

둘 다 CAN 컨트롤러가 정상으로 일한 결과입니다. CAN은 받았다는 응답이 없으면 하드웨어가 스스로 다시 보내기 때문입니다. 이 글은 STM32F407의 CAN 컨트롤러인 bxCAN으로 500 kbit/s 드라이버를 만들고, 위의 두 증상이 어디서 오는지 찾아 막습니다. 종단 저항과 트랜시버(transceiver), 케이블 길이는 [1-10](/blog/embedded/modern-recipes/part1-10-can-electrical)에서 다룹니다.

## 핵심 개념

### 프레임 하나와 응답 한 비트

가장 흔한 standard data frame은 다음 순서로 나갑니다.

| 부분 | 크기 | 하는 일 |
|---|---:|---|
| SOF(Start of Frame) | 1비트 | 시작을 알림 |
| identifier | 11비트 | 메시지의 종류. 작을수록 우선순위가 높음 |
| RTR(Remote Transmission Request) | 1비트 | 1이면 데이터를 달라는 요청 |
| IDE(Identifier Extension) | 1비트 | 1이면 29비트 identifier를 쓰는 extended frame |
| 예약 비트, DLC(Data Length Code) | 1 + 4비트 | 데이터의 바이트 수 |
| 데이터 | 0~8바이트 | |
| CRC와 구분 비트 | 15 + 1비트 | 오류 검사 |
| ACK와 구분 비트 | 1 + 1비트 | 받은 노드가 채우는 응답 |
| EOF(End of Frame) | 7비트 | 끝 |

버스에서는 0이 이깁니다. 한 노드가 1을, 다른 노드가 0을 보내면 버스는 0입니다. 0을 dominant, 1을 recessive라고 합니다. identifier가 작은 쪽이 먼저 나가는 것도 이 규칙 때문입니다.

보내는 노드는 ACK 자리에 1을 내놓고 버스를 봅니다. 프레임을 오류 없이 받은 노드가 하나라도 있으면 그 자리에 0을 써 줍니다. **아무도 0을 쓰지 않으면 보낸 쪽은 실패로 보고 다시 보냅니다.** 이 응답은 "누군가 제대로 들었다"는 뜻일 뿐입니다. 상대의 필터가 그 ID를 버려도 응답은 나갑니다.

### 실패할 때마다 카운터가 8씩 오릅니다

컨트롤러는 오류를 두 카운터로 셉니다. 보낼 때의 오류는 TEC(Transmit Error Counter), 받을 때의 오류는 REC(Receive Error Counter)입니다. TEC는 송신이 실패하면 8 오르고 성공하면 1 내려갑니다. 값에 따라 상태가 바뀝니다.

| 상태 | 조건 | 할 수 있는 일 |
|---|---|---|
| error active | 두 카운터가 모두 127 이하 | 정상 통신 |
| error passive | 하나라도 128 이상 | 통신은 하지만 오류를 남에게 강하게 알리지 못함 |
| bus-off | TEC가 256 이상 | 버스에서 빠짐. 보내지도 받지도 못함 |

여기에 예외가 하나 있습니다. 이미 error passive인 노드가 응답을 못 받은 것만으로는 TEC가 더 오르지 않습니다. 그래서 TEC가 **어디서 멈추는가**가 원인을 말해 줍니다.

![보낸 횟수에 따른 TEC 그래프. 듣는 노드가 없으면 16번 만에 128이 되고 더 오르지 않는다. TX 쪽이 끊기면 계속 오르고, 한 번에 8씩만 올린다면 32번 만에 256이 되어 bus-off에 들어간다](/images/blog/modern-recipes/diagrams/part5-10-tec-paths.svg)

듣는 노드가 없으면 128에서 멈춰 영원히 다시 보냅니다. 앞의 증상이 이것입니다. 데이터 1바이트짜리 프레임이면 500 kbit/s에서 128까지 2 ms쯤 걸린다고 계산되므로, 눈으로 볼 때는 이미 멈춘 뒤입니다. 자기가 보낸 0이 버스에서 1로 읽히는 고장이라면 예외에 들지 않아 bus-off까지 갑니다. 그림은 한 번에 8씩만 올린 단순한 경우입니다. TX가 정말 끊겼다면 오류를 알리는 0도 버스에 나가지 않아, error passive가 되기 전에는 한 번에 16 이상 오릅니다. 8번이면 128, 늦어도 24번이면 256입니다.

bxCAN은 마지막 오류의 종류를 `ESR`의 LEC(Last Error Code)에 남깁니다. 3은 응답 없음, 4는 1을 보냈는데 0이 읽힘, 5는 0을 보냈는데 1이 읽힘입니다. 1은 비트 채우기 규칙 위반, 2는 형식 오류, 6은 CRC 오류입니다. 0은 마지막 송수신에 오류가 없었다는 뜻입니다.

### 비트 하나를 14조각으로 나눕니다

500 kbit/s에서 비트 하나는 2 µs입니다. bxCAN은 이것을 TQ(Time Quantum)라는 조각으로 나누고, 정해진 조각의 끝에서 버스를 읽습니다. 읽는 자리를 sample point라고 합니다.

- 비트 시간 = prescaler × (1 + TS1 + TS2) / PCLK1
- sample point = (1 + TS1) / (1 + TS1 + TS2)

[4-04](/blog/embedded/modern-recipes/part4-04-clock-setup)의 PCLK1 42 MHz에서는 비트 하나가 84클록입니다. CAN 2.0 규격은 비트를 8~25 TQ로 나눌 수 있어야 한다고 정하므로, 84의 약수 가운데 쓸 수 있는 것은 셋입니다. 늦게 읽을수록 먼 노드의 신호가 도착할 시간이 길어지고, 대신 뒤에 남는 TS2가 줄어 클록 차이를 맞출 여유가 작아집니다. 표는 각각에서 sample point가 90 %를 넘지 않는 가장 늦은 값입니다.

| prescaler | 비트당 TQ | TS1 + TS2 | sample point | BTR(SJW = 2) |
|---:|---:|---|---:|---|
| 4 | 21 | 16 + 4 | 81.0 % | `0x013F0003` |
| **6** | **14** | **11 + 2** | **85.7 %** | `0x011A0005` |
| 7 | 12 | 9 + 2 | 83.3 % | `0x01180006` |

이 글은 가운데를 씁니다. SJW(Synchronization Jump Width)는 노드 사이의 클록 차이를 맞추려고 비트를 늘이거나 줄이는 최대 폭입니다. 버스가 길거나 1 Mbit/s로 올린다면 sample point를 지연에서 거꾸로 정해야 하고, 그 계산은 1-10에 있습니다. PCLK1이 다르면 아래 프로그램의 `pclk`를 바꿔 다시 찾습니다.

<details>
<summary><code>can_timing.c</code>: 가능한 조합을 모두 찾는 프로그램</summary>

```c
/* can_timing.c */
#include <stdio.h>
#include <stdint.h>

#define CAN_BTR_SJW_Pos 24
#define CAN_BTR_TS2_Pos 20
#define CAN_BTR_TS1_Pos 16
#define CAN_BTR_BRP_Pos 0
#define CAN_BTR(brp, ts1, ts2, sjw)                 \
    ((((uint32_t)(sjw) - 1u) << CAN_BTR_SJW_Pos) |  \
     (((uint32_t)(ts2) - 1u) << CAN_BTR_TS2_Pos) |  \
     (((uint32_t)(ts1) - 1u) << CAN_BTR_TS1_Pos) |  \
     (((uint32_t)(brp) - 1u) << CAN_BTR_BRP_Pos))

int main(void) {
    const uint32_t pclk = 42000000, rate = 500000;
    int n = 0;
    for (uint32_t brp = 1; brp <= 1024; brp++) {
        if (pclk % (brp * rate)) continue;
        uint32_t tq = pclk / (brp * rate);
        if (tq < 8 || tq > 25) continue;
        for (uint32_t ts2 = 1; ts2 <= 8; ts2++) {
            uint32_t ts1 = tq - 1 - ts2;
            if (ts1 < 1 || ts1 > 16) continue;
            n++;
            printf("brp=%2u tq=%2u ts1=%2u ts2=%u sample=%5.1f%% BTR=0x%08X\n",
                   brp, tq, ts1, ts2, 100.0 * (1 + ts1) / tq,
                   CAN_BTR(brp, ts1, ts2, ts2 < 4 ? ts2 : 4));
        }
    }
    printf("%d combinations; this post: 0x%08X\n", n, CAN_BTR(6, 11, 2, 2));
    return 0;
}
```

```bash
clang -O2 -Wall -o can_timing can_timing.c && ./can_timing
```

```text
brp= 4 tq=21 ts1=16 ts2=4 sample= 81.0% BTR=0x033F0003
brp= 4 tq=21 ts1=15 ts2=5 sample= 76.2% BTR=0x034E0003
brp= 4 tq=21 ts1=14 ts2=6 sample= 71.4% BTR=0x035D0003
brp= 4 tq=21 ts1=13 ts2=7 sample= 66.7% BTR=0x036C0003
brp= 4 tq=21 ts1=12 ts2=8 sample= 61.9% BTR=0x037B0003
brp= 6 tq=14 ts1=12 ts2=1 sample= 92.9% BTR=0x000B0005
brp= 6 tq=14 ts1=11 ts2=2 sample= 85.7% BTR=0x011A0005
brp= 6 tq=14 ts1=10 ts2=3 sample= 78.6% BTR=0x02290005
brp= 6 tq=14 ts1= 9 ts2=4 sample= 71.4% BTR=0x03380005
brp= 6 tq=14 ts1= 8 ts2=5 sample= 64.3% BTR=0x03470005
brp= 6 tq=14 ts1= 7 ts2=6 sample= 57.1% BTR=0x03560005
brp= 6 tq=14 ts1= 6 ts2=7 sample= 50.0% BTR=0x03650005
brp= 6 tq=14 ts1= 5 ts2=8 sample= 42.9% BTR=0x03740005
brp= 7 tq=12 ts1=10 ts2=1 sample= 91.7% BTR=0x00090006
brp= 7 tq=12 ts1= 9 ts2=2 sample= 83.3% BTR=0x01180006
brp= 7 tq=12 ts1= 8 ts2=3 sample= 75.0% BTR=0x02270006
brp= 7 tq=12 ts1= 7 ts2=4 sample= 66.7% BTR=0x03360006
brp= 7 tq=12 ts1= 6 ts2=5 sample= 58.3% BTR=0x03450006
brp= 7 tq=12 ts1= 5 ts2=6 sample= 50.0% BTR=0x03540006
brp= 7 tq=12 ts1= 4 ts2=7 sample= 41.7% BTR=0x03630006
brp= 7 tq=12 ts1= 3 ts2=8 sample= 33.3% BTR=0x03720006
21 combinations; this post: 0x011A0005
```

SJW는 TS2와 4 가운데 작은 값을 넣었습니다. TS2가 1인 두 줄은 쓰지 않습니다. CAN 2.0은 읽은 값을 처리하는 데 최대 2 TQ가 들 수 있다고 정합니다.

</details>

### 필터는 받기만 거릅니다

bxCAN은 필터를 통과한 프레임만 수신 FIFO에 넣습니다. 필터를 하나도 켜지 않으면 아무것도 받지 않습니다. 32비트 mask 방식에서는 `FR1`에 원하는 값을, `FR2`에 비교할 자리를 적습니다. 자리는 standard ID가 비트 31~21, IDE가 비트 2, RTR이 비트 1입니다.

IDE 자리를 비교에서 빼면 extended frame도 통과합니다. extended ID의 위쪽 11비트가 우연히 같을 때 엉뚱한 메시지를 받습니다.

## 코드 예제

드라이버가 내놓는 함수는 다음과 같습니다. 보내기와 "응답을 받았는지"가 따로인 점을 봅니다.

```c
/* can.h */
#ifndef CAN_H
#define CAN_H
#include <stdint.h>

typedef struct {
    uint32_t id;
    uint8_t  ext, rtr, len;
    uint8_t  data[8];
} can_rx_t;

typedef struct {
    int     bus_off;
    uint8_t lec;           /* last error code; 7 = nothing new since the last call */
    uint8_t tec, rec;      /* transmit and receive error counters */
    int     waiting;       /* mailboxes that have not gone out yet */
} can_diag_t;

int  can_init_500k(int loopback);
void can_filter_std(uint16_t id);
void can_filter_pass_all(void);

int  can_send_std(uint16_t id, const uint8_t *data, uint8_t len);  /* mailbox 0..2, or -1 */
int  can_tx_state(int mb);              /* 0 = still trying, 1 = acknowledged, -1 = given up */
int  can_tx_waiting(uint16_t id);       /* 1 = a standard frame with this ID is still waiting */
int  can_abort_all(void);

void can_rx_init(void);
int  can_recv(can_rx_t *f);
extern volatile uint32_t can_rx_lost;

can_diag_t can_diag(void);
int  can_recover(void);
void can_watch(void);                   /* call every 100 ms */
extern unsigned can_recoveries;         /* recoveries started since boot */
int  can_selftest(void);
#endif
```

구현은 `can.c` 한 파일이고, 설명하느라 다섯 조각으로 나눴습니다. 순서대로 이어 붙이면 됩니다. `gpio_init()`은 [4-03](/blog/embedded/modern-recipes/part4-03-gpio-driver)의 드라이버입니다.

### 1. 초기화

설정은 init mode에서만 쓸 수 있습니다. `INRQ`로 요청하고 `INAK`로 확인합니다. 나올 때는 bxCAN이 RX에서 1을 11비트 연속으로 볼 때까지 기다립니다. RX 핀이 0에 붙어 있으면 끝나지 않으므로 한도를 두고 -2를 돌려줍니다.

```c
/* can.c, part 1 of 5: init. CAN1, PA11 = RX, PA12 = TX */
#include <stddef.h>
#include "gpio.h"
#include "can.h"

#define WAIT_LIMIT 1000000u

static int wait_msr(uint32_t flag, uint32_t want) {
    for (uint32_t t = 0; t < WAIT_LIMIT; t++)
        if ((CAN1->MSR & flag) == want) return 0;
    return -1;
}

#define CAN_BTR(brp, ts1, ts2, sjw)                 \
    ((((uint32_t)(sjw) - 1u) << CAN_BTR_SJW_Pos) |  \
     (((uint32_t)(ts2) - 1u) << CAN_BTR_TS2_Pos) |  \
     (((uint32_t)(ts1) - 1u) << CAN_BTR_TS1_Pos) |  \
     (((uint32_t)(brp) - 1u) << CAN_BTR_BRP_Pos))

int can_init_500k(int loopback) {
    RCC->APB1ENR |= RCC_APB1ENR_CAN1EN;
    RCC->AHB1ENR |= RCC_AHB1ENR_GPIOAEN;
    (void)RCC->AHB1ENR;

    gpio_init(GPIOA, 11, &(gpio_config_t){ .mode = GPIO_MODE_AF, .pull = GPIO_PULL_UP, .af = 9 });
    gpio_init(GPIOA, 12, &(gpio_config_t){ .mode = GPIO_MODE_AF, .speed = GPIO_SPEED_HIGH, .af = 9 });

    CAN1->MCR |= CAN_MCR_INRQ;                      /* same order as HAL_CAN_Init() */
    if (wait_msr(CAN_MSR_INAK, CAN_MSR_INAK) != 0) return -1;
    CAN1->MCR &= ~CAN_MCR_SLEEP;
    if (wait_msr(CAN_MSR_SLAK, 0) != 0) return -1;

    CAN1->MCR |= CAN_MCR_TXFP;                      /* send in the order of the calls */
    CAN1->MCR &= ~(CAN_MCR_NART | CAN_MCR_ABOM);    /* retry; leave bus-off by software */

    /* 42 MHz / 6 = 7 MHz; 1 + 11 + 2 = 14 TQ -> 500 kbit/s, sample at 85.7 % */
    CAN1->BTR = CAN_BTR(6, 11, 2, 2) | (loopback ? (CAN_BTR_LBKM | CAN_BTR_SILM) : 0u);

    CAN1->MCR &= ~CAN_MCR_INRQ;
    return wait_msr(CAN_MSR_INAK, 0) == 0 ? 0 : -2; /* -2: RX never stayed recessive */
}
```

`TXFP`를 켜면 맡긴 순서대로 나갑니다. 끄면 ID가 작은 것이 먼저 나가, 같은 노드가 보낸 "정지" 뒤에 "출발"이 추월할 수 있습니다. `ABOM`은 끕니다. 켜면 bus-off에서 저절로 돌아오는데, 고장이 났다는 사실을 프로그램이 모르고 지나갑니다.

### 2. 필터

필터 0번 하나를 써서, 한 ID만 받는 함수와 모두 받는 함수를 만듭니다.

```c
/* can.c, part 2 of 5: filter bank 0, one 32-bit mask, FIFO0 */
#define FILT_IDE (1u << 2)
#define FILT_RTR (1u << 1)

static void filter0(uint32_t id, uint32_t mask) {
    CAN1->FMR   |=  CAN_FMR_FINIT;
    CAN1->FA1R  &= ~1u;                             /* off while it changes */
    CAN1->FM1R  &= ~1u;                             /* mask mode */
    CAN1->FS1R  |=  1u;                             /* one 32-bit filter */
    CAN1->FFA1R &= ~1u;                             /* to FIFO0 */
    CAN1->sFilterRegister[0].FR1 = id;
    CAN1->sFilterRegister[0].FR2 = mask;            /* 1 = this bit must match */
    CAN1->FA1R  |=  1u;
    CAN1->FMR   &= ~CAN_FMR_FINIT;
}

void can_filter_std(uint16_t id) {                  /* this 11-bit ID, data frames only */
    filter0((uint32_t)id << 21, (0x7FFu << 21) | FILT_IDE | FILT_RTR);
}

void can_filter_pass_all(void) { filter0(0, 0); }
```

처음에는 `can_filter_pass_all()`로 받아 보고, 그다음 좁힙니다. 필터를 바꾸는 동안에는 수신이 멈춥니다.

### 3. 보내기

보낼 자리인 mailbox는 세 개입니다. `TXRQ`를 세우면 그때부터 하드웨어의 것이고, 성공하거나 취소될 때까지 비지 않습니다.

```c
/* can.c, part 3 of 5: send */
int can_send_std(uint16_t id, const uint8_t *data, uint8_t len) {
    if (id > 0x7FF || len > 8 || (len != 0 && data == NULL)) return -1;

    uint32_t tsr = CAN1->TSR;
    int mb = (tsr & CAN_TSR_TME0) ? 0 : (tsr & CAN_TSR_TME1) ? 1 : (tsr & CAN_TSR_TME2) ? 2 : -1;
    if (mb < 0) return -1;                          /* three frames are still waiting */

    uint32_t w[2] = { 0, 0 };
    for (uint8_t i = 0; i < len; i++) w[i / 4] |= (uint32_t)data[i] << (8 * (i % 4));

    CAN1->sTxMailBox[mb].TIR  = (uint32_t)id << CAN_TI0R_STID_Pos;   /* IDE = 0, RTR = 0 */
    CAN1->sTxMailBox[mb].TDTR = len;
    CAN1->sTxMailBox[mb].TDLR = w[0];
    CAN1->sTxMailBox[mb].TDHR = w[1];
    CAN1->sTxMailBox[mb].TIR |= CAN_TI0R_TXRQ;                       /* last: hand it over */
    return mb;
}

int can_tx_state(int mb) {
    uint32_t s = CAN1->TSR >> (8 * mb);
    if (!(s & CAN_TSR_RQCP0)) return 0;
    return (s & CAN_TSR_TXOK0) ? 1 : -1;
}

int can_tx_waiting(uint16_t id) {
    for (int mb = 0; mb < 3; mb++)
        if (!(CAN1->TSR & (CAN_TSR_TME0 << mb)) &&
            CAN1->sTxMailBox[mb].TIR >> CAN_TI0R_STID_Pos == id) return 1;
    return 0;
}

int can_abort_all(void) {
    CAN1->TSR = CAN_TSR_ABRQ0 | CAN_TSR_ABRQ1 | CAN_TSR_ABRQ2;
    for (uint32_t t = 0; t < WAIT_LIMIT; t++)
        if ((CAN1->TSR & CAN_TSR_TME) == CAN_TSR_TME) return 0;
    return -1;
}
```

`can_send_std()`의 반환값은 맡긴 자리의 번호입니다. 응답까지 받았는지는 `can_tx_state()`로 봅니다. 같은 mailbox에 새 프레임을 맡기면 앞의 결과는 지워집니다.

### 4. 받기

FIFO0에는 프레임이 세 개까지 쌓입니다. 인터럽트가 하나씩 꺼내 큐에 넣고, 메인 루프가 `can_recv()`로 가져갑니다. FIFO에 더 남아 있으면 인터럽트가 곧바로 다시 걸립니다.

```c
/* can.c, part 4 of 5: receive */
#define RX_Q 32u                                    /* power of two */
static can_rx_t rx_q[RX_Q];
static volatile uint32_t rx_head, rx_tail;
volatile uint32_t can_rx_lost;                      /* frames that nobody will see */

void can_rx_init(void) {
    CAN1->IER |= CAN_IER_FMPIE0;                    /* interrupt while FIFO0 is not empty */
    NVIC_EnableIRQ(CAN1_RX0_IRQn);
}

void CAN1_RX0_IRQHandler(void) {                    /* one frame per interrupt */
    uint32_t rf = CAN1->RF0R;
    if (rf & CAN_RF0R_FOVR0) {
        CAN1->RF0R = CAN_RF0R_FOVR0;                /* write 1 to clear, nothing else */
        can_rx_lost = can_rx_lost + 1;
    }
    if (!(rf & CAN_RF0R_FMP0)) return;

    can_rx_t f;
    uint32_t rir = CAN1->sFIFOMailBox[0].RIR;
    uint32_t w[2] = { CAN1->sFIFOMailBox[0].RDLR, CAN1->sFIFOMailBox[0].RDHR };
    f.ext = (rir & CAN_RI0R_IDE) != 0;
    f.rtr = (rir & CAN_RI0R_RTR) != 0;
    f.id  = f.ext ? rir >> CAN_RI0R_EXID_Pos : rir >> CAN_RI0R_STID_Pos;
    f.len = CAN1->sFIFOMailBox[0].RDTR & CAN_RDT0R_DLC;
    if (f.len > 8) f.len = 8;                       /* DLC 9..15 still means 8 bytes */
    for (int i = 0; i < 8; i++) f.data[i] = (uint8_t)(w[i / 4] >> (8 * (i % 4)));
    CAN1->RF0R = CAN_RF0R_RFOM0;                    /* give the mailbox back */

    uint32_t head = rx_head;
    if (head - rx_tail == RX_Q) { can_rx_lost = can_rx_lost + 1; return; }
    rx_q[head % RX_Q] = f;
    __DMB();                                        /* slot first, then the index */
    rx_head = head + 1;
}

int can_recv(can_rx_t *f) {
    uint32_t tail = rx_tail;
    if (tail == rx_head) return -1;
    __DMB();                                        /* index first, then the slot */
    *f = rx_q[tail % RX_Q];
    __DMB();                                        /* slot read before it is freed */
    rx_tail = tail + 1;
    return 0;
}
```

`RF0R`에는 `|=`를 쓰지 않습니다. 이 레지스터에는 1을 쓰면 지워지는 `FOVR0`이 있어, 읽은 값을 그대로 다시 쓰면 프레임을 잃었다는 표시까지 함께 지웁니다. 큐를 두 인덱스로 나눠 쓰는 방법은 [9-01](/blog/embedded/modern-recipes/part9-01-lock-free-ring)에서 다룹니다.

### 5. 진단과 복구

`can_diag()`는 상태를 한 번에 찍고, `can_recover()`는 bus-off에서 나옵니다. `can_selftest()`는 버스 없이 칩 안쪽만 시험합니다.

```c
/* can.c, part 5 of 5: diagnosis and recovery */
can_diag_t can_diag(void) {
    uint32_t esr = CAN1->ESR, tsr = CAN1->TSR;
    CAN1->ESR = CAN_ESR_LEC;                        /* 7: tells a new error from an old one */
    can_diag_t d = {
        .bus_off = (esr & CAN_ESR_BOFF) != 0,
        .lec     = (uint8_t)((esr & CAN_ESR_LEC) >> CAN_ESR_LEC_Pos),
        .tec     = (uint8_t)((esr & CAN_ESR_TEC) >> CAN_ESR_TEC_Pos),
        .rec     = (uint8_t)((esr & CAN_ESR_REC) >> CAN_ESR_REC_Pos),
        .waiting = !(tsr & CAN_TSR_TME0) + !(tsr & CAN_TSR_TME1) + !(tsr & CAN_TSR_TME2),
    };
    return d;
}

int can_recover(void) {                             /* then poll can_diag().bus_off */
    if (can_abort_all() != 0) return -1;            /* old commands must not go out later */
    CAN1->MCR |= CAN_MCR_INRQ;
    if (wait_msr(CAN_MSR_INAK, CAN_MSR_INAK) != 0) return -1;
    CAN1->MCR &= ~CAN_MCR_INRQ;                     /* now 128 x 11 recessive bits must pass */
    return 0;
}

unsigned can_recoveries;

void can_watch(void) {                              /* call every 100 ms */
    static unsigned off;                            /* calls since bus-off was first seen */
    if (!(CAN1->ESR & CAN_ESR_BOFF)) { off = 0; return; }
    if (off++ % 10 == 0) { can_recoveries++; can_recover(); }
}

int can_selftest(void) {
    static const uint8_t tx[4] = { 0x01, 0x02, 0x03, 0x04 };
    can_rx_t f;
    if (can_init_500k(1) != 0) return -1;
    can_filter_std(0x100);
    can_rx_init();
    if (can_send_std(0x100, tx, 4) < 0) return -2;
    for (uint32_t t = 0; t < WAIT_LIMIT; t++)
        if (can_recv(&f) == 0)
            return (f.id == 0x100 && f.len == 4 && f.data[3] == 0x04) ? 0 : -3;
    return -4;                                      /* nothing came back */
}
```

LEC는 다음 프레임이 성공할 때까지 옛 오류를 그대로 보여 줍니다. 그래서 `can_diag()`는 읽은 뒤 7을 써 둡니다. 하드웨어는 7을 쓰지 않으므로, 다음에 읽어 7이면 그 사이에 새로 일어난 일이 없습니다.

`can_recover()`는 기다리던 프레임을 먼저 버립니다. bus-off 동안 쌓인 옛 명령이 복구되자마자 나가는 것을 막으려는 것입니다. init mode에 들어갔다 나온 뒤 버스에서 1이 11비트 연속으로 128번 지나야 정상으로 돌아오고, 500 kbit/s에서 2.8 ms 이상입니다. 원인이 그대로면 다시 bus-off가 되므로, 바로 되풀이하지 않고 간격을 둡니다. `can_watch()`를 메인 루프에서 100 ms마다 부르면 bus-off가 이어지는 동안 1초에 한 번씩 다시 시도합니다. `can_recoveries`가 계속 늘면 배선을 볼 때입니다.

`can_selftest()`는 보낸 것을 칩 안에서 되받습니다. loopback과 silent를 함께 켜면 핀을 버스에서 떼고 응답 오류도 무시하므로 트랜시버가 없어도 됩니다. 끝나면 `can_init_500k(0)`으로 다시 초기화하고, 필터도 쓸 값으로 바꿉니다.

옛 명령이 뒤늦게 나가는 문제는 보내는 쪽에서 막습니다. 새 명령을 맡기기 전에 앞의 것이 아직 기다리는지 봅니다.

```c
/* motor.c: a command that is late is worse than no command */
#include "can.h"

int motor_send(int16_t rpm) {                    /* call every 10 ms */
    uint8_t d[2] = { (uint8_t)rpm, (uint8_t)((uint16_t)rpm >> 8) };
    int late = can_tx_waiting(0x201);
    if (late) can_abort_all();                   /* drops every waiting frame, not only ours */
    int mb = can_send_std(0x201, d, sizeof d);
    return (late || mb < 0) ? -1 : 0;            /* -1: the bus is not taking commands */
}
```

앞의 것은 mailbox 번호가 아니라 ID로 찾습니다. 번호를 기억해 두고 비교하면, 앞 명령이 나간 뒤 같은 자리에 들어온 다른 프레임을 옛 명령으로 착각해 취소합니다.

프레임 하나는 500 kbit/s에서 0.3 ms도 걸리지 않습니다. 10 ms가 지나도 못 나갔다면 응답이 없거나, 버스가 우선순위 높은 프레임으로 가득 찬 것입니다. 받는 쪽도 명령이 일정 시간 끊기면 스스로 멈추게 만듭니다. 보내는 쪽이 버린 명령만으로는 모터가 서지 않습니다.

## 측정 / 동작 확인

### PC에서 증상을 다시 만들기

bxCAN 레지스터를 흉내 낸 모형에 `can.c`를 그대로 연결했습니다. 모형은 mailbox와 필터를 처리하고, 한 번 보낼 때마다 위의 규칙대로 TEC를 바꿉니다. 듣는 노드가 없는 버스, TX가 끊긴 버스, 필터의 세 경우를 돌립니다.

<details>
<summary><code>can_host.c</code>와 빌드 방법</summary>

```c
/* can_host.c: run can.c against a small bxCAN model */
#include <stdio.h>
#include <string.h>
#include "can.c"

enum bus { NOBODY, TX_CUT, PEER };             /* what is on the other side */
static enum bus bus;
static can_regs_t r;
static uint32_t tsr, rf0r, esr;                /* what the hardware last showed */
static int lec, tec, rec, bus_off, leaving, order[3], turn;
static int sent;
static uint32_t sent_id[64];

can_regs_t *can1(void) {                       /* react to what the driver wrote */
    uint32_t in = r.MCR & CAN_MCR_INRQ;
    if (in) leaving = 1;
    else if (leaving) { leaving = 0; if (bus_off) { bus_off = 0; tec = rec = 0; } }
    r.MSR = (in ? CAN_MSR_INAK : 0) | ((r.MCR & CAN_MCR_SLEEP) ? CAN_MSR_SLAK : 0);

    for (int m = 0; m < 3; m++) {
        uint32_t tme = CAN_TSR_TME0 << m, st = (CAN_TSR_RQCP0 | CAN_TSR_TXOK0) << 8 * m;
        if (r.sTxMailBox[m].TIR & CAN_TI0R_TXRQ) {
            if (tsr & tme) { tsr &= ~(tme | st); order[m] = ++turn; }
            if (r.TSR & (CAN_TSR_ABRQ0 << 8 * m)) {
                r.sTxMailBox[m].TIR &= ~(uint32_t)CAN_TI0R_TXRQ;
                tsr |= tme | CAN_TSR_RQCP0 << 8 * m;
            }
        }
    }
    r.TSR = tsr;
    if (r.RF0R != rf0r) {
        if (r.RF0R & CAN_RF0R_RFOM0) rf0r &= ~(uint32_t)CAN_RF0R_FMP0;
        if (r.RF0R & CAN_RF0R_FOVR0) rf0r &= ~(uint32_t)CAN_RF0R_FOVR0;
    }
    r.RF0R = rf0r;
    if (r.ESR != esr) lec = 7;                 /* the driver only ever writes LEC = 7 */
    r.ESR = esr = (uint32_t)(rec << 24 | (tec & 255) << 16 | lec << 4 | bus_off << 2);
    return &r;
}

static void frame_arrives(uint32_t rir, uint32_t dlc, uint32_t lo, uint32_t hi) {
    if (!(can1()->FA1R & 1) || ((rir ^ r.sFilterRegister[0].FR1) & r.sFilterRegister[0].FR2)) return;
    r.sFIFOMailBox[0] = (can_rx_mb_t){ rir, dlc, lo, hi };
    r.RF0R = rf0r = 1;
    if (r.IER & CAN_IER_FMPIE0) CAN1_RX0_IRQHandler();
    can1();
}

static void attempt(void) {                    /* one try of the oldest waiting mailbox */
    int m = -1;
    can1();
    for (int i = 0; i < 3; i++)
        if (!(tsr & (CAN_TSR_TME0 << i)) && (m < 0 || order[i] < order[m])) m = i;
    if (m < 0 || bus_off) return;
    can_tx_mb_t *b = &r.sTxMailBox[m];
    int loop = (r.BTR & CAN_BTR_LBKM) != 0;
    if (loop || bus == PEER) {
        lec = 0; if (tec) tec--;                                   /* rule 7 */
        b->TIR &= ~(uint32_t)CAN_TI0R_TXRQ;
        tsr |= CAN_TSR_TME0 << m | (CAN_TSR_RQCP0 | CAN_TSR_TXOK0) << 8 * m;
        if (sent < 64) sent_id[sent] = b->TIR >> 21;
        sent++;
        if (loop) frame_arrives(b->TIR, b->TDTR, b->TDLR, b->TDHR);
    } else {
        lec = bus == NOBODY ? 3 : 5;
        if (bus != NOBODY || tec < 128) tec += 8;                  /* rule 3, exception 1 */
        if (tec > 255) bus_off = 1;
    }
    can1();
}

static void show(const char *when) {
    can_diag_t d = can_diag();
    printf("%-26s waiting=%d TEC=%3d LEC=%d%s\n", when, d.waiting, d.tec, d.lec,
           d.bus_off ? " BUS-OFF" : "");
}

static void start(enum bus b) {
    memset(&r, 0, sizeof r);
    r.MCR = CAN_MCR_SLEEP; tsr = CAN_TSR_TME; rf0r = esr = 0;
    lec = tec = rec = bus_off = leaving = turn = sent = 0; bus = b;
    can_init_500k(0); can_filter_std(0x100); can_rx_init();
}

int main(void) {
    const uint8_t on[1] = { 1 };
    can_rx_t f;

    start(NOBODY);
    puts("[nobody else on the bus]");
    printf("can_send_std() x 5:");
    for (uint16_t i = 0; i < 5; i++) printf(" %d", can_send_std(0x201 + i, on, 1));
    puts("");
    attempt();                          show("after 1 try");
    for (int i = 1; i < 16; i++) attempt();   show("after 16 tries");
    for (int i = 16; i < 500; i++) attempt(); show("after 500 tries");
    bus = PEER;                                    /* somebody plugs the other board in */
    can_send_std(0x2FF, on, 1);
    for (int i = 0; i < 5; i++) attempt();
    printf("%-26s", "the other board is on:");
    for (int i = 0; i < sent; i++) printf(" 0x%03X", (unsigned)sent_id[i]);
    puts(" went out");

    puts("[TX line cut]");
    start(TX_CUT);
    can_send_std(0x201, on, 1);
    for (int i = 0; i < 31; i++) attempt();   show("after 31 tries");
    attempt();                          show("after 32 tries");
    bus = PEER; can_recover();          show("repaired, can_recover()");
    can_send_std(0x2FF, on, 1); attempt();
    printf("%-26s first ID on the bus: 0x%03X\n", "", (unsigned)sent_id[0]);

    puts("[filter for 0x100]");
    start(PEER);
    frame_arrives(0x100u << 21, 1, 0x11, 0);                      /* standard 0x100 */
    frame_arrives(0x101u << 21, 1, 0x22, 0);                      /* standard 0x101 */
    frame_arrives(0x100u << 21 | CAN_RI0R_IDE, 1, 0x33, 0);       /* extended, same top bits */
    frame_arrives(0x100u << 21 | CAN_RI0R_RTR, 1, 0, 0);          /* remote frame */
    while (can_recv(&f) == 0) printf("received id=0x%X ext=%d data=0x%02X\n", (unsigned)f.id, f.ext, f.data[0]);
    return 0;
}
```

STM32 헤더 대신 쓰는 `hostinc/gpio.h`입니다.

```c
/* hostinc/gpio.h: the CAN1 registers that can.c uses, in RAM */
#pragma once
#include <stdint.h>
typedef struct { uint32_t TIR, TDTR, TDLR, TDHR; } can_tx_mb_t;
typedef struct { uint32_t RIR, RDTR, RDLR, RDHR; } can_rx_mb_t;
typedef struct { uint32_t FR1, FR2; } can_filter_t;
typedef struct {
    uint32_t MCR, MSR, TSR, RF0R, IER, ESR, BTR, FMR, FM1R, FS1R, FFA1R, FA1R;
    can_tx_mb_t  sTxMailBox[3];
    can_rx_mb_t  sFIFOMailBox[1];
    can_filter_t sFilterRegister[1];
} can_regs_t;
can_regs_t *can1(void);                 /* the model reacts at every register access */
#define CAN1 can1()

enum { CAN_MCR_INRQ = 1, CAN_MCR_SLEEP = 2, CAN_MCR_TXFP = 4, CAN_MCR_NART = 16, CAN_MCR_ABOM = 64,
       CAN_MSR_INAK = 1, CAN_MSR_SLAK = 2,
       CAN_TSR_RQCP0 = 1, CAN_TSR_TXOK0 = 2, CAN_TSR_ABRQ0 = 0x80, CAN_TSR_ABRQ1 = 0x8000,
       CAN_TSR_ABRQ2 = 0x800000, CAN_TSR_TME0 = 1 << 26, CAN_TSR_TME1 = 1 << 27,
       CAN_TSR_TME2 = 1 << 28, CAN_TSR_TME = 7 << 26,
       CAN_RF0R_FMP0 = 3, CAN_RF0R_FOVR0 = 0x10, CAN_RF0R_RFOM0 = 0x20, CAN_IER_FMPIE0 = 2,
       CAN_ESR_BOFF = 4, CAN_ESR_LEC_Pos = 4, CAN_ESR_LEC = 0x70, CAN_ESR_TEC_Pos = 16,
       CAN_ESR_TEC = 0xFF0000, CAN_ESR_REC_Pos = 24, CAN_BTR_LBKM = 1 << 30,
       CAN_BTR_SJW_Pos = 24, CAN_BTR_TS2_Pos = 20, CAN_BTR_TS1_Pos = 16, CAN_BTR_BRP_Pos = 0,
       CAN_FMR_FINIT = 1, CAN_TI0R_TXRQ = 1, CAN_TI0R_STID_Pos = 21, CAN_RI0R_RTR = 2,
       CAN_RI0R_IDE = 4, CAN_RI0R_EXID_Pos = 3, CAN_RI0R_STID_Pos = 21, CAN_RDT0R_DLC = 15 };
#define CAN_ESR_REC  0xFF000000u
#define CAN_BTR_SILM 0x80000000u

static struct { uint32_t APB1ENR, AHB1ENR; } rcc_model;
#define RCC (&rcc_model)
enum { RCC_APB1ENR_CAN1EN = 1, RCC_AHB1ENR_GPIOAEN = 1 };
#define gpio_init(...)     ((void)0)
#define NVIC_EnableIRQ(n)  ((void)0)
#define __DMB()            ((void)0)
```

`can.h`, `can.c`, `can_host.c`를 새 폴더에 두고 빌드합니다. 4-03의 `gpio.h`가 같은 폴더에 있으면 그쪽을 먼저 찾아 실패합니다.

```bash
clang -O2 -Wall -Wextra -Ihostinc -I. -o can_host can_host.c
./can_host
```

</details>

```text
[nobody else on the bus]
can_send_std() x 5: 0 1 2 -1 -1
after 1 try                waiting=3 TEC=  8 LEC=3
after 16 tries             waiting=3 TEC=128 LEC=3
after 500 tries            waiting=3 TEC=128 LEC=3
the other board is on:     0x201 0x202 0x203 went out
[TX line cut]
after 31 tries             waiting=1 TEC=248 LEC=5
after 32 tries             waiting=1 TEC=  0 LEC=5 BUS-OFF
repaired, can_recover()    waiting=0 TEC=  0 LEC=7
                           first ID on the bus: 0x2FF
[filter for 0x100]
received id=0x100 ext=0 data=0x11
```

첫 묶음이 도입의 증상입니다. 네 번째부터 -1이고, TEC는 128에서 멈춰 500번을 더 보내도 그대로입니다. 상대가 연결되자 맡겨 둔 세 개가 순서대로 나갔습니다. 그 뒤에 부른 `0x2FF`는 mailbox가 꽉 차 맡겨지지도 못했습니다.

둘째 묶음에서 bus-off가 된 순간 TEC는 0으로 보입니다. TEC는 9비트인데 레지스터에는 아래 8비트만 나오기 때문입니다. TEC만 보면 정상으로 오해하므로 `BOFF`를 먼저 봅니다. 복구한 뒤 처음 나간 것은 옛 `0x201`이 아니라 새 `0x2FF`입니다. 셋째 묶음에서는 넷 가운데 standard data frame `0x100`만 들어왔습니다.

이 모형은 규칙을 옮긴 것이라 파형, sample point, 인터럽트 타이밍은 보여 주지 못합니다. 오류를 알리다 생기는 오류도 세지 않아, TX가 끊긴 경우의 횟수는 실제보다 많게 나옵니다. `can.c`는 Arm GNU 14.2.Rel1로 `-Wall -Wextra` 경고 없이 컴파일했고, 보드에서는 돌리지 않았습니다.

### 보드에서 원인을 좁히는 순서

먼저 `can_selftest()`를 부릅니다. 0이 아니면 칩 안의 문제이므로 버스를 볼 필요가 없습니다. CAN1과 GPIOA의 클록을 켰는지, 필터와 인터럽트 등록이 맞는지 봅니다. 0이어도 비트레이트가 맞다는 뜻은 아닙니다. 보내는 쪽과 받는 쪽이 같은 칩이라, PCLK1이 42 MHz가 아니어도 서로 맞습니다. 비트레이트는 버스에 붙인 뒤 TX 핀에서 가장 좁은 폭이 2 µs인지로 확인합니다.

0이면 `can_init_500k(0)`으로 버스에 붙이고, 프레임 하나를 맡긴 뒤 0.1초 뒤에 `can_diag()`를 읽습니다.

| 보이는 것 | 뜻 | 다음에 볼 것 |
|---|---|---|
| 초기화가 -2 | RX가 0에 붙어 있음 | 트랜시버 전원, RX 배선, CAN_H와 CAN_L의 단락 |
| `can_tx_state()`가 1, 상대는 못 받음 | 누군가 응답함 | 상대의 필터와 인터럽트. 버스에 셋째 노드가 있으면 그쪽이 응답했을 수도 있음 |
| LEC 3, TEC 128에서 멈춤 | 응답이 없음 | 상대의 REC. 아래 설명 |
| LEC 5, bus-off | 보낸 0이 돌아오지 않음 | 트랜시버의 대기(standby) 핀과 전원, TX와 RX 배선 |
| LEC 4가 섞이며 TEC가 오름 | 다른 노드가 0을 겹쳐 씀 | 노드마다 bit timing이 같은지. 상대가 오류를 알리는 중일 수 있음 |
| TEC가 0, `waiting`도 0 | 보낼 것이 없음 | 송신 함수가 -1을 돌려주는지 |

응답이 없는 원인은 두 가지로 갈립니다. 상대에게 신호가 닿지 않았거나, 닿았지만 읽지 못한 것입니다. **상대 보드의 REC를 보면 갈립니다.** REC가 0이면 듣지 못했거나 듣기만 하는 것입니다. 상대의 전원과 배선, 초기화를 하고 silent mode를 껐는지 봅니다. REC가 오르면 신호는 닿았는데 프레임을 끝까지 받지 못한 것입니다. bit timing과 종단, 그리고 상대의 TX 배선을 봅니다.

`ESR`에는 단계를 알리는 비트도 있습니다. `EWGF`는 카운터가 96 이상, `EPVF`는 127을 넘었을 때, `BOFF`는 bus-off일 때 1입니다.

LEC 5는 스코프로 나눕니다. MCU의 TX 핀, CAN_H와 CAN_L의 차이, MCU의 RX 핀을 차례로 봐서 신호가 처음 사라지는 곳이 고장 난 구간입니다. 버스의 정상 전압은 1-10에 있습니다.

## 자주 보는 함정

> ⚠️ 보드 하나로 시험하면서 응답을 기다림

혼자서는 아무리 해도 TEC가 128까지 오르고 프레임이 나간 것으로 처리되지 않습니다. CAN 2.0 규격도 혼자 켜진 노드는 error passive까지만 간다고 적습니다. 보드가 하나면 `can_selftest()`를 쓰고, 버스 시험에는 최소 두 노드를 씁니다.

> ⚠️ -1이 나왔다고 될 때까지 다시 부름

mailbox가 꽉 찬 것은 버스가 막혔다는 뜻입니다. 되풀이하면 메인 루프까지 함께 멈춥니다. `motor_send()`처럼 옛것을 버리거나, 이번 것을 버립니다. 어느 쪽인지는 메시지의 성격이 정합니다. 명령은 최신이 맞고, 로그는 순서가 맞습니다.

> ⚠️ CAN2만 켬

F407의 필터는 CAN1과 CAN2가 나눠 쓰고 CAN1이 관리합니다. CAN2만 쓰더라도 CAN1의 클록을 켜고 `CAN1`의 필터 레지스터에 적습니다. 리셋 직후 `CAN2SB`는 14이므로 CAN2의 필터는 14번부터입니다.

> ⚠️ 디버거로 멈춰 두고 오류를 관찰함

`MCR`의 `DBF`와 디버그 설정에 따라 CPU가 멈출 때 CAN도 멈출 수 있습니다. 그러면 중단점에 걸린 보드가 응답하지 않아 **상대 쪽**의 TEC가 오릅니다. 진단 값은 멈추지 않고 UART로 찍습니다.

## 정리

- 송신 함수의 성공은 맡긴 것입니다. `RQCP`와 `TXOK`가 응답까지 받았는지를 알려 줍니다.
- TEC가 128에서 멈추면 듣는 노드가 없는 것이고, bus-off까지 가면 보낸 신호가 버스에서 깨지는 것입니다. 응답이 없을 때는 상대의 REC로 한 번 더 나눕니다.
- 다시 보내기는 늦은 명령을 만듭니다. 늦으면 해로운 메시지는 기한을 두고 취소합니다.
- 필터는 받는 쪽의 일이라 응답과 관계가 없습니다. 보낸 쪽이 성공이면 받는 쪽의 필터를 봅니다.

다음 편은 [5-11: USB Device 기초](/blog/embedded/modern-recipes/part5-11-usb-device)입니다. CAN처럼 하드웨어가 응답과 재전송을 맡지만, 누가 언제 말할지를 호스트 하나가 정하는 버스입니다.

## 참고 자료

- [Bosch CAN Specification 2.0](http://esd.cs.ucr.edu/webres/can20.pdf)(1991년 9월, 제3자 사본) — Part A 3절은 프레임과 ACK, 6절은 오류의 종류, 7절은 카운터 규칙과 예외, 8절은 비트 시간
- [ST RM0090](https://www.st.com/resource/en/reference_manual/dm00031020.pdf)(Rev 23) 32장 — 32.4절은 모드, 32.5절은 loopback과 silent, 32.7.1절은 송신과 취소, 32.7.4절은 필터, 32.7.6절은 bus-off 복구, 32.9절은 레지스터
- [ST HAL v1.8.3 `stm32f4xx_hal_can.c`](https://github.com/STMicroelectronics/stm32f4xx-hal-driver/blob/v1.8.3/Src/stm32f4xx_hal_can.c) — 초기화와 송신의 순서
- [Linux v6.12 `include/uapi/linux/can/error.h`](https://github.com/torvalds/linux/blob/v6.12/include/uapi/linux/can/error.h) — LEC 4와 5가 각각 어느 비트를 못 보낸 것인지

## 관련 항목

- [1-10: CAN 버스 전기적 특성](/blog/embedded/modern-recipes/part1-10-can-electrical) — 종단과 전압을 재는 순서, 길이에서 sample point를 정하는 계산
- [4-05: 인터럽트 핸들링](/blog/embedded/modern-recipes/part4-05-interrupt-handling) — ISR 등록과 우선순위
- [10-10: 통신 프로토콜 분석](/blog/embedded/modern-recipes/part10-10-protocol-analyzer) — 로직 분석기로 프레임을 풀어 보기
