---
title: "FreeRTOS Queue 활용 — 포인터 수명·풀 크기·반환 책임"
slug: "embedded/modern-recipes/part6-06-queue-usage"
date: 2026-04-15T09:05:00
description: "FreeRTOS 포인터 큐에서 풀과 큐의 용량을 함께 정하고, 고갈·send 실패·소비 완료마다 버퍼를 누가 반환하는지 코드와 출력으로 확인합니다."
series: "Modern Embedded Recipes"
seriesOrder: 68
tags: [recipes, rtos, queue]
topics: ["embedded"]
---

## 한 줄 요약

> **"큐는 항목을 복사해 넣고, 먼저 넣은 항목부터 복사해 꺼내는 FIFO(First In, First Out)입니다."** 복사 비용이 item 크기에 비례하므로, 큰 데이터는 pool의 포인터만 넣는 by-pointer로 보냅니다.

## 어떤 상황에서 쓰나

ISR이 받은 byte를 태스크에 넘기거나, sensor 태스크가 측정값을 logger 태스크에 보낼 때 큐를 씁니다. semaphore는 "일어났다"는 신호만 전하고, 큐는 데이터도 함께 보냅니다.

실행 환경은 [6-01](/blog/embedded/modern-recipes/part6-01-rtos-decision)과 같습니다(FreeRTOS V11.2.0 `ARM_CM3` + `heap_4`, QEMU 11.1.4 `mps2-an385` `-icount shift=5`). 아래 코드 중 `read_accel()`, `radio_read()`, `parse()` 같은 함수는 애플리케이션 함수이고, 실행한 코드는 "측정" 절에 있습니다.

정할 것은 데이터를 복사해 넣을지(by-value), 다른 곳에 둔 데이터의 포인터만 넣을지(by-pointer)입니다. by-value는 item 크기만큼 매번 복사하고, by-pointer는 데이터가 언제까지 살아 있어야 하는지를 코드가 지켜야 합니다.

## 핵심 개념

| API | 동작 |
|-----|------|
| `xQueueCreate(N, sizeof(T))` | N개 슬롯, 항목 크기 `sizeof(T)` |
| `xQueueSend` | 뒤에 추가 (by value, 복사) |
| `xQueueSendToFront` | 앞에 추가 (긴급 신호) |
| `xQueueReceive` | 앞에서 제거 (by value, 복사) |
| `xQueuePeek` | 제거하지 않고 읽기 |

`queue.c`의 `prvCopyDataToQueue()`는 `memcpy( pxQueue->pcWriteTo, pvItemToQueue, pxQueue->uxItemSize )`로 넣고, 꺼낼 때도 `uxItemSize`만큼 `memcpy`합니다. send와 receive가 각각 item 크기만큼 복사합니다.

| 방식 | 적합한 경우 |
|------|------------|
| by-value | item이 작을 때. 복사본이 큐에 있으므로 보낸 쪽 변수는 바로 다시 써도 됨 |
| by-pointer | item이 클 때. pool에서 받은 버퍼의 포인터만 복사. ARM_CM3에서는 4 B |
| zero-copy | 데이터를 별도 버퍼에 두고 포인터나 인덱스를 전달. 큐는 그 작은 항목을 복사 |

Backpressure는 큐가 full일 때 producer가 어떻게 행동할지의 정책입니다. block, drop, replace 세 가지 중 선택합니다.

## 코드 / 실제 사용 예

### 값 복사(by-value): 작은 메시지

센서 값처럼 작은 레코드는 값으로 보내면 수명 관리가 단순합니다. 다음 코드는 애플리케이션 함수와 태스크 생성 부분을 생략한 발췌입니다.

```c
typedef struct { uint32_t ts; int16_t x, y, z; } sample_t;
QueueHandle_t samples;

void task_imu(void *arg) {
    sample_t s;
    for (;;) {
        read_accel(&s.x, &s.y, &s.z);
        s.ts = xTaskGetTickCount();
        if (xQueueSend(samples, &s, 0) != pdTRUE)
            stats.drop++;        /* Count a drop when full. */
    }
}

void task_logger(void *arg) {
    sample_t s;
    for (;;) {
        xQueueReceive(samples, &s, portMAX_DELAY);
        log_sample(&s);
    }
}

int main(void) {
    samples = xQueueCreate(64, sizeof(sample_t));
}
```

이 ARM ABI에서 `sizeof(sample_t)`는 정렬을 포함해 12 B입니다. 다른 ABI에서는 `sizeof`로 확인합니다. 복사본이 큐에 들어가므로 send 뒤 `s`를 바로 다시 채워도 됩니다.

### 포인터 전달(by-pointer): 큰 메시지

1 KB 버퍼를 매번 복사하지 않으려면 버퍼의 포인터를 보냅니다. 먼저 빈 버퍼의 소유자를 정하고, 모든 실패 경로에서 반환 책임을 유지해야 합니다.

```c
typedef struct { uint8_t data[1024]; size_t len; } pkt_t;
static pkt_t pool[8];
static QueueHandle_t free_q, pkt_q;

BaseType_t init_pool(void) {
    free_q = xQueueCreate(8, sizeof(pkt_t *));
    pkt_q = xQueueCreate(8, sizeof(pkt_t *));
    if (!free_q || !pkt_q) {
        if (free_q) vQueueDelete(free_q);
        if (pkt_q) vQueueDelete(pkt_q);
        return pdFAIL;
    }
    for (unsigned i = 0; i < 8; i++) {
        pkt_t *p = &pool[i];
        BaseType_t ok = xQueueSend(free_q, &p, 0);
        configASSERT(ok == pdPASS);
    }
    return pdPASS;
}

pkt_t *pkt_alloc(TickType_t timeout) {
    pkt_t *p = NULL;
    return xQueueReceive(free_q, &p, timeout) == pdPASS ? p : NULL;
}

void pkt_free(pkt_t *p) {
    BaseType_t ok = xQueueSend(free_q, &p, 0);
    configASSERT(ok == pdPASS);
}

void task_rx(void *arg) {
    (void)arg;
    for (;;) {
        pkt_t *p = pkt_alloc(pdMS_TO_TICKS(10));
        if (!p) { record_pool_empty(); continue; }
        if (!radio_read(p->data, sizeof(p->data), &p->len)) {
            pkt_free(p);
            continue;
        }
        if (xQueueSend(pkt_q, &p, pdMS_TO_TICKS(10)) != pdPASS) {
            pkt_free(p);                    /* sender still owns p */
            record_queue_full();
        }
    }
}

void task_parse(void *arg) {
    (void)arg;
    pkt_t *p;
    for (;;) {
        if (xQueueReceive(pkt_q, &p, portMAX_DELAY) != pdPASS) continue;
        parse(p);
        pkt_free(p);                        /* consumer returns it once */
    }
}
```

`init_pool()`은 스케줄러와 수신 IRQ를 켜기 전에 호출합니다. `radio_read()`는 두 번째 인자의 용량을 넘기지 않고 `len`을 채우는 애플리케이션 함수이고, 실패하면 false를 반환하는 계약입니다. 풀 관리에 큐를 쓰므로 별도 semaphore와 빈 버퍼 목록의 개수가 어긋날 여지가 줄어듭니다.

아래 그림에서 send 성공 전후로 버퍼의 소유자가 바뀝니다. 실패 경로는 송신 측이 직접 빈 버퍼 큐에 반환하는 경로입니다.

![빈 버퍼를 송신 태스크가 얻고, 전송 성공 뒤 수신 태스크가 처리해 반환하며 실패 때는 송신 태스크가 반환하는 소유권 흐름](/images/blog/modern-recipes/diagrams/part6-06-buffer-ownership.svg)

소유권은 **빈 버퍼 큐 → 송신 태스크 → 데이터 큐 → 수신 태스크 → 빈 버퍼 큐** 순서로 이동합니다. 데이터 큐 send가 실패하면 소유권은 여전히 송신 측에 있으므로 그쪽이 버퍼를 반환합니다. 성공한 뒤에는 송신 측이 버퍼를 수정하거나 반환하면 안 됩니다. 풀에서 받은 포인터만 정확히 한 번 반환한다는 계약이 필요하며, 이 풀은 임의 포인터나 이중 반환을 검출하는 일반 할당기는 아닙니다.

여기서 zero-copy는 큰 payload를 큐 안으로 복사하지 않는다는 뜻입니다. 큐 자체는 포인터를 복사하고, `radio_read()`나 주변장치 경로가 payload를 복사하는지는 별개입니다. DMA(Direct Memory Access)와 캐시가 있는 장치라면 DMA 완료·캐시 유지보수·버퍼 소유권 이전도 별도로 맞춰야 합니다.

### 큐를 줄이면 풀보다 먼저 막힐까

위 예제는 버퍼 8개와 데이터 큐 8칸을 사용합니다. 각 버퍼를 한 소유자만 관리한다면 송신자가 버퍼 하나를 쥔 동안 큐 안에는 최대 7개만 있을 수 있습니다. 이 구성에서는 정상 상태에서 큐 포화보다 풀 고갈이 먼저 드러납니다. 큐 길이만 크게 잡아도 payload 저장 공간이 늘어나지는 않습니다.

반대로 큐를 1칸으로 줄이고 소비자를 아직 실행하지 않으면 두 번째 send는 timeout 뒤 실패합니다. 실행 스크립트의 `pool-send-fail` 시험은 앞의 `task_rx()`를 그대로 쓰되 `pkt_q`만 1칸으로 바꿉니다. 실패한 send의 버퍼를 반환한 직후와 큐에 있던 첫 버퍼까지 소비·반환한 뒤의 결과입니다.

```text
send failed: free=7 queued=1
after drain: free=8 queued=0
```

첫 줄에서 빠진 한 버퍼는 누수가 아니라 데이터 큐가 소유한 버퍼입니다. 두 번째 줄은 소비자가 그것까지 반환한 상태입니다. 따라서 고갈을 진단할 때는 빈 버퍼 수 하나만 보지 않고 다음 소유권 합계를 봅니다.

| 관찰 시점 | 빈 큐 | 송신 측 | 데이터 큐 | 수신 측 | 합계 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 두 번째 send 실패·반환 직후 | 7 | 0 | 1 | 0 | 8 |
| 첫 버퍼까지 소비·반환한 뒤 | 8 | 0 | 0 | 0 | 8 |

이는 역할을 멈춘 관찰 지점의 합계입니다. 태스크가 움직이는 동안 `uxQueueMessagesWaiting()`를 여러 번 따로 읽은 값은 한 시점의 snapshot이 아니므로, 그 합계만 보고 누수나 이중 반환을 단정하면 안 됩니다. 버퍼 수는 동시 작업 수와 보유 시간을, 큐 길이는 허용할 대기열과 backpressure를 결정하는 별도 예산입니다.

### ISR에서 send

인터럽트에서는 큐가 비기를 기다리지 않고 한 번만 전송을 시도합니다. 수신 큐와 손실 카운터는 IRQ를 켜기 전에 준비해야 합니다.

```c
void UART_IRQHandler(void) {
    BaseType_t hp = pdFALSE;
    uint8_t byte = USART1->DR;
    if (xQueueSendFromISR(rx_q, &byte, &hp) != pdPASS) rx_dropped++;
    portYIELD_FROM_ISR(hp);
}
```

`rx_dropped`는 이 ISR만 갱신하는 카운터입니다. 큐가 가득 차면 ISR에서 기다릴 수 없으므로 손실을 세고, 상위 계층에서 유입량이나 처리 정책을 조정합니다. ISR에서는 `FromISR` 변종과 허용된 인터럽트 우선순위를 지킵니다. 일반 `xQueueSend()`를 ISR에서 부르면 [6-01](/blog/embedded/modern-recipes/part6-01-rtos-decision)의 실행처럼 port의 `configASSERT`에 걸립니다.

### Backpressure 정책 비교

큐가 가득 찼다는 것은 저장 공간과 소비 속도 중 하나가 부족하다는 뜻입니다. 아래 세 정책에서 반환값은 손실 계수·재시도·상태 기록에 연결합니다.

```c
/* Drop: record a failed send. */
xQueueSend(q, &item, 0);

/* Block: producer may wait. */
xQueueSend(q, &item, portMAX_DELAY);

/* Replace: only the latest value matters. */
xQueueOverwrite(latest_q, &item);    /* Only for a length-one queue. */
```

잃어도 되는 sample stream은 drop, 잃으면 안 되는 command는 block, 최신 값 하나만 의미 있는 상태값은 overwrite를 씁니다. `queue.h`는 `xQueueOverwrite()`를 "Only for use with queues that have a length of one"이라고 적습니다.

### Queue set으로 다중 입력 대기

명령과 타이머 큐를 한 태스크가 처리해야 한다면 큐 set으로 어느 입력이 준비됐는지 받을 수 있습니다. 아래는 이미 만든 빈 큐를 연결하는 발췌입니다.

```c
QueueSetHandle_t qs = xQueueCreateSet(20);
xQueueAddToSet(cmd_q, qs);
xQueueAddToSet(timer_q, qs);

void task_dispatch(void *arg) {
    for (;;) {
        QueueHandle_t active = xQueueSelectFromSet(qs, portMAX_DELAY);
        if (active == cmd_q) {
            cmd_t c; xQueueReceive(cmd_q, &c, 0);
            handle_cmd(&c);
        } else if (active == timer_q) {
            tick_t t; xQueueReceive(timer_q, &t, 0);
            handle_tick(&t);
        }
    }
}
```

한 태스크가 여러 큐를 동시에 기다립니다. `configUSE_QUEUE_SETS`를 1로 두어야 쓸 수 있고, 큐 set 자체도 handle을 담는 큐라 메모리를 추가로 씁니다. 20은 임의의 상수가 아니라 멤버 큐 용량의 합 이상이어야 합니다. 비어 있는 큐만 set에 추가하고, 반환된 handle에서 한 항목을 소비해야 set의 알림과 실제 큐 내용이 어긋나지 않습니다. 다른 소비자가 멤버 큐를 직접 비우는 구조와 섞지 않습니다([queue.h](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/queue.h)).

`xQueueAddToSet()`의 두 번째 인자에 set이 아니라 보통 큐를 넣는 실수도 조심합니다. 이 글이 쓰는 V11.2.0은 이를 확인하지 않습니다. 그대로 연결하면 커널이 나중에 그 큐의 항목 크기만큼 스택을 읽어 넣습니다. [V11.3.1부터는 `pdFAIL`을 돌려줍니다](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.3.4/History.txt). 어느 버전이든 위 두 호출의 반환값이 `pdPASS`인지 확인하는 코드를 넣어 둡니다.

### Stream 버퍼 (가변 길이)

레코드 경계 없이 들어오는 바이트는 stream 버퍼가 맞습니다. 아래는 한 송신자와 한 수신자가 같은 객체를 쓰는 발췌입니다.

```c
StreamBufferHandle_t sb = xStreamBufferCreate(1024, 1);

/* Sender: inspect the returned byte count. */
size_t sent = xStreamBufferSend(sb, "hello\n", 6, 0);
if (sent != 6) record_short_write(sent, 6);

/* receiver */
char buf[64];
size_t n = xStreamBufferReceive(sb, buf, sizeof(buf), portMAX_DELAY);
```

stream 버퍼는 **송신자 하나·수신자 하나**를 전제로 합니다. 송신자나 수신자가 여럿이면 외부 직렬화가 필요하며 일반 큐처럼 다중 producer를 그대로 붙이면 안 됩니다. send는 요청한 길이보다 짧게 쓸 수 있으므로 반환 길이도 확인합니다. 아래 `record_short_write()`는 애플리케이션의 손실 기록 함수입니다. 미전송 부분을 재시도하려면 이미 쓴 접두사를 빼고 남은 바이트만 보내야 합니다([stream_buffer.h](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/stream_buffer.h)).

byte 단위로 들어오는 stream은 stream 버퍼로 받으면 byte마다 큐 item을 쓰지 않고 한 번에 여러 byte를 꺼냅니다. `xStreamBufferCreate()`의 두 번째 인자는 받는 태스크를 깨우는 trigger level(byte)입니다.

## 측정

[실행 스크립트](https://github.com/hawk90/hawk90.github.io/blob/main/scripts/verify-modern-recipes-rtos-ipc.mjs)는 아래 코드를 FreeRTOS V11.2.0·GCC 14.2.1·QEMU 11.1.4로 빌드합니다. 6-01의 공통 설정에 큐 set과 static allocation을 켜고, 동일한 바이트 단위 `memcpy` 보조 코드를 사용합니다. 실행 방법은 [6-04의 알림 비교](/blog/embedded/modern-recipes/part6-04-semaphore-usage)에 있습니다.

### item 크기와 비용

64칸 큐를 item 4 B(포인터), 12 B, 64 B, 256 B로 만들어 힙 사용량을 재고, 각각 send+receive를 20,000번 해서 지난 tick을 셌습니다.

```c
/* qcost.c: heap cost and send+receive time per item size.
   Time is QEMU icount virtual time (instruction-count based), not board time. */
#include <string.h>
#include "FreeRTOS.h"
#include "task.h"
#include "queue.h"
extern void pr(const char *, ...); extern void hosted_exit(int);

static uint8_t item[256];

static void run(size_t size, int n) {
    size_t h0 = xPortGetFreeHeapSize();
    QueueHandle_t q = xQueueCreate(64, size);
    configASSERT(q != NULL);
    size_t used = h0 - xPortGetFreeHeapSize();
    TickType_t t0 = xTaskGetTickCount();
    for (int i = 0; i < n; i++) {                  /* send + receive, no blocking */
        if (xQueueSend(q, item, 0) != pdPASS) hosted_exit(4);
        if (xQueueReceive(q, item, 0) != pdPASS) hosted_exit(4);
    }
    TickType_t dt = xTaskGetTickCount() - t0;
    pr("item %3u B: heap %5u B for 64 slots, %u send+receive pairs took %u ticks\n",
       (unsigned)size, (unsigned)used, n, (unsigned)dt);
    vQueueDelete(q);
}

static void t(void *a) {
    (void)a;
    run(4, 20000);      /* ARM_CM3 pointer-sized item */
    run(12, 20000);
    run(64, 20000);
    run(256, 20000);
    hosted_exit(0);
}

int main(void) {
    if (xTaskCreate(t, "t", 512, NULL, 1, NULL) != pdPASS) hosted_exit(2);
    vTaskStartScheduler();
    hosted_exit(3);
    return 3;
}
```

```text
item   4 B: heap   352 B for 64 slots, 20000 send+receive pairs took 139 ticks
item  12 B: heap   864 B for 64 slots, 20000 send+receive pairs took 181 ticks
item  64 B: heap  4192 B for 64 slots, 20000 send+receive pairs took 447 ticks
item 256 B: heap 16480 B for 64 slots, 20000 send+receive pairs took 1432 ticks
```

힙 사용량은 64 × 항목 크기에 큐 제어 정보·`heap_4` header·정렬을 더한 값입니다. 이 설정의 4 B 항목은 저장 공간 256 B와 나머지 96 B를 합쳐 352 B를 사용합니다. 큐 set용 필드도 포함된 설정입니다.

시간은 QEMU icount의 명령 수 기반 가상 시간입니다. 여기서 사용하는 `memcpy`는 한 바이트씩 복사하므로 4 B에서 256 B로 늘린 비용 비율 약 10.3배는 이 보조 코드의 결과입니다. 실제 C 라이브러리나 실물 CPU의 복사 성능을 뜻하지 않습니다. 버퍼 포인터를 전달해 payload 복사를 줄이더라도 풀 관리와 수명 관리 비용은 따로 남습니다.

### create와 send의 크기가 다를 때

```c
/* mismatch.c: a queue created for pointers, sent a whole struct */
#include "FreeRTOS.h"
#include "task.h"
#include "queue.h"
extern void pr(const char *, ...); extern void hosted_exit(int);
typedef struct { uint32_t a, b, c; } pkt_t;
static void t(void *arg) {
    (void)arg;
    QueueHandle_t q = xQueueCreate(4, sizeof(pkt_t *));   /* 4-byte slots */
    pkt_t in = {0x11111111, 0x22222222, 0x33333333}, out = {0, 0, 0};
    configASSERT(q != NULL);
    xQueueSend(q, &in, 0);                                /* copies 4 bytes */
    xQueueReceive(q, &out, 0);
    pr("out = %x %x %x\n", (unsigned)out.a, (unsigned)out.b, (unsigned)out.c);
    hosted_exit(0);
}
int main(void) {
    if (xTaskCreate(t, "t", 256, NULL, 1, NULL) != pdPASS) hosted_exit(2);
    vTaskStartScheduler(); hosted_exit(3); return 3;
}
```

```text
out = 11111111 0 0
```

큐는 만들 때 정한 `uxItemSize`(4 B)만 복사하므로 12 B 구조체의 첫 field만 건너갔습니다. 컴파일러는 이 차이를 잡지 못합니다.

## 자주 보는 함정

> Lifetime 관리 실패 (by-pointer)

```c
void send_msg(void) {
    char buf[64];               /* Automatic storage. */
    char *p = buf;
    sprintf(buf, "hello");
    xQueueSend(q, &p, 0);       /* Invalid after this function returns. */
}
```

포인터 큐에 스택 변수의 주소를 넣으면, 함수가 돌아간 뒤에는 그 스택 영역을 다른 호출이 덮어쓰므로, 받는 태스크는 덮어쓴 값을 읽습니다. 포인터로 보내는 버퍼는 pool이나 static에서 가져옵니다.

> Pool exhaustion 무시

```c
pkt_t *p = pkt_alloc(0);
xQueueSend(q, &p, 0);    /* NULL must be handled before send. */
```

pool이 비면 `pkt_alloc()`이 NULL을 돌려주고, 받는 쪽은 NULL을 역참조합니다. 보내기 전에 확인하고, pool이 빈 경우의 정책(drop, 대기)을 정합니다.

> sizeof 실수

```c
QueueHandle_t q = xQueueCreate(64, sizeof(pkt_t *));   /* 4 B per slot */
pkt_t p;
xQueueSend(q, &p, 0);    /* Only one pointer-sized prefix is copied. */
```

위 측정처럼 앞 4 B만 복사되고 나머지는 조용히 빠집니다. 포인터 큐는 이름이나 typedef로 표시합니다.

> Full에서 portMAX_DELAY로 sender block

```c
xQueueSend(q, &item, portMAX_DELAY);   /* May wait forever if the consumer stops. */
```

consumer가 멈추면 producer도 큐가 찬 시점에 영원히 멈춥니다. timeout을 두고 실패를 셉니다.

## 정리

- 큐는 send·receive 때 **item 크기만큼 memcpy**합니다. 위 측정(byte 단위 memcpy harness)에서 4 B → 256 B로 비용이 약 10.3배, 힙이 352 → 16,480 B가 되었습니다.
- 큰 record는 by-pointer와 pool로 보냅니다. 이때 버퍼의 수명과 pool 고갈을 코드가 지켜야 합니다.
- ISR은 `xQueueSendFromISR`과 `portYIELD_FROM_ISR`을 함께 씁니다.
- Backpressure 정책(block, drop, replace)을 코드 단위로 명시합니다.
- Queue set은 여러 입력을 한 태스크에서 대기할 때 씁니다.
- Stream 버퍼는 byte stream에, 큐는 record 단위에 적합합니다.

다음 편은 **Event Group**입니다. 여러 태스크에 한꺼번에 알릴 때 bit를 누가 끄는지 다룹니다.

## 관련 항목

- [PRTOS 1-09: Queues](/blog/embedded/rtos/practical-internals/part1-09-queues) — 큐의 복사 계약과 기본 연산을 정리합니다.
- [PRTOS 3-07: Queue 내부 구현 추적](/blog/embedded/rtos/practical-internals/part3-07-queue-impl) — 슬롯·대기 목록이 send와 receive를 처리하는 과정을 따라갑니다.
- [PRTOS 3-11: Stream/Message Buffer](/blog/embedded/rtos/practical-internals/part3-11-stream-message-buffer) — 레코드 경계와 송수신자 제약이 다른 버퍼를 비교합니다.
- [9-01: Lock-Free Ring Buffer](/blog/embedded/modern-recipes/part9-01-lock-free-ring) — 한 생산자·한 소비자 구조의 다른 설계를 살펴봅니다.
- [6-07: Event Group](/blog/embedded/modern-recipes/part6-07-event-group) — 데이터 대신 여러 상태 조건을 함께 기다리는 방법을 다룹니다.
