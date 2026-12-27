---
title: "RTOS Task 설계 패턴 — 우선순위·스택·State Machine"
slug: "embedded/modern-recipes/part6-02-task-design"
date: 2026-04-15T09:01:00
description: "모터 제어가 화면 전송에 밀리는 보드를 예로 task를 어디서 나눌지, 우선순위와 stack을 어떻게 정할지 마감 시간 계산으로 결정합니다."
series: "Modern Embedded Recipes"
seriesOrder: 64
tags: [recipes, rtos, task]
topics: ["embedded"]
---

## 한 줄 요약

> **마감이 다른 일은 task를 나누고, 마감이 짧은 순서로 우선순위를 줍니다.** 한 task 안에 넣은 일은 우선순위를 아무리 올려도 앞의 일이 끝나야 시작합니다.

## 어떤 상황에서 쓰나

모터를 돌리는 보드에 화면을 달았더니 화면이 바뀔 때마다 모터가 떱니다. 제어 task의 우선순위를 가장 높게 올려도 그대로입니다. 이럴 때는 우선순위를 더 만지기 전에 task를 어디서 나눴는지 봐야 합니다.

이 글은 이 보드의 task를 처음부터 다시 나눕니다. 보드가 하는 일은 다섯 가지입니다. 걸리는 시간은 가장 오래 걸릴 때를 가정한 값입니다.

| 일 | 시작 신호 | 걸리는 시간 | 마감 |
|---|---|---:|---:|
| 모터 제어. IMU(관성 센서)를 SPI로 읽고 모터 출력을 계산(PID) | 5 ms마다 | 1 ms | 5 ms |
| UART 명령 받기 | 128 B가 찰 때마다 | 0.5 ms | 11 ms |
| BLE 연결 관리 | 이벤트, 많아야 20 ms에 한 번 | 0.5 ms | 20 ms |
| 화면 갱신 | 100 ms마다 | 20.5 ms | 100 ms |
| 로그 저장 | 1초마다 | 30 ms | 1초 |

두 값은 계산해서 나왔습니다. UART는 115200 baud에서 초당 11,520 B를 받습니다. DMA가 256 B 버퍼를 반씩 번갈아 채운다면 반쪽 128 B가 차는 데 11.1 ms가 걸립니다. 그 안에 앞의 반쪽을 비우지 못하면 새 데이터가 덮어쓰므로 이것이 마감입니다. 화면은 128 × 160 픽셀에 픽셀당 2 B이고, 16 MHz SPI로 보내면 `40,960 B × 8 ÷ 16 MHz = 20.48 ms`입니다. 버스로 보내는 시간만 센 값이라 픽셀을 만드는 시간은 들어 있지 않습니다. 실제 보드에서는 그 시간도 재서 더합니다. IMU와 화면은 같은 SPI 버스에 달려 있습니다.

코드는 FreeRTOS V11.2.0, 단일 코어, tick 1 kHz를 기준으로 합니다. `pid_step()`처럼 정의가 없는 함수는 애플리케이션이 채울 자리입니다.

## 우선순위를 올려도 소용없는 이유

드라이버마다 task를 하나씩 두면 이런 코드가 나옵니다. SPI에 달린 두 장치를 한 task가 맡습니다.

```c
void task_spi(void *arg) {
    (void)arg;
    TickType_t next = xTaskGetTickCount();
    for (unsigned n = 0; ; n++) {
        (void)xTaskDelayUntil(&next, pdMS_TO_TICKS(5));
        pid_step();                          /* 1 ms, due every 5 ms */
        if (n % 20 == 0) draw_frame();       /* 20.5 ms, due every 100 ms */
    }
}
```

`draw_frame()`이 도는 20.5 ms 동안 `pid_step()`은 시작할 수 없습니다. 우선순위는 task끼리 겨룰 때만 쓰입니다. 한 task 안에서 줄을 선 두 함수의 순서는 바꾸지 못합니다. 아래 그림의 윗줄이 이 상황입니다.

![화면 한 장을 한 번에 보내면 5 ms에 시작할 모터 제어가 21.5 ms에 시작하고 밀린 다섯 번이 잇달아 실행됨. 화면을 8줄씩 나눠 보내면 제어는 많아야 1 ms쯤 늦게 시작함](/images/blog/modern-recipes/diagrams/part6-02-split-timeline.svg)

5 ms에 시작할 제어가 21.5 ms에야 시작합니다. 그다음에는 밀린 다섯 번을 쉬지 않고 실행합니다. 이런 제어 계산은 일정한 간격으로 불린다고 보고 짜므로([5-02](/blog/embedded/modern-recipes/part5-02-dc-motor)) 이 몰아치기도 문제입니다.

## 어디서 나눌까

### 마감이 다르면 나눕니다

나누는 기준은 하드웨어가 아니라 **시작 신호와 마감**입니다. 긴 일을 잘라 부르지 않는 한, 그 실행 시간이 짧은 일의 여유보다 길면 둘은 한 task에 있을 수 없습니다. 제어의 여유는 `5 − 1 = 4 ms`이고 화면은 20.5 ms가 걸리므로 나눕니다.

거꾸로 시작 신호와 마감이 비슷하고 늘 차례로 하는 일은 합칩니다. 화면에 보여 줄 온도를 100 ms마다 읽는 일이 새로 생기면 화면 task에 넣습니다. task를 하나 더 만들면 stack도 하나 더 필요하기 때문입니다. 위 표에서는 다섯 가지 일의 마감이 모두 다르므로 task도 다섯 개가 됩니다.

### 같이 쓰는 버스도 나눠 씁니다

제어와 화면을 두 task로 나눴다고 끝난 것은 아닙니다. 둘은 여전히 SPI 버스 하나를 같이 씁니다. 화면 task가 mutex로 버스를 잡고 한 장을 다 보내면 제어 task는 그동안 IMU를 읽지 못합니다. **우선순위가 더 높아도 그림의 윗줄과 똑같이 늦습니다.**

그래서 버스를 잡는 시간을 잘라야 합니다. 8줄씩 보내면 한 번에 2,048 B, 1.0 ms입니다.

```c
enum { LCD_W = 128, LCD_H = 160, ROWS = 8 };
static uint16_t px[LCD_W * ROWS];            /* used by the display task only */

void draw_frame(void) {
    for (unsigned y = 0; y < LCD_H; y += ROWS) {
        render_rows(y, ROWS, px);            /* no lock needed here */
        xSemaphoreTake(spi_bus, portMAX_DELAY);
        lcd_write_rows(y, ROWS, px);         /* sets its own window, 1.0 ms */
        xSemaphoreGive(spi_bus);
    }
}
```

제어 task가 기다리는 동안 화면 task가 버스를 놓으면 곧바로 제어가 실행됩니다. 그림의 아랫줄에서 제어가 늦어지는 시간은 많아야 8줄을 보내는 1.0 ms입니다. `pid_step()`도 IMU를 읽을 때 같은 mutex를 잡습니다. `spi_bus`는 우선순위 상속이 있는 `xSemaphoreCreateMutex()`로 만듭니다. binary semaphore로 만들면 중간 우선순위 task가 화면 task를 밀어내는 동안 제어도 함께 기다립니다([6-10](/blog/embedded/modern-recipes/part6-10-priority-inversion)).

화면을 DMA로 보내도 이 작업은 필요합니다. DMA는 CPU를 비워 줄 뿐이고 버스는 전송이 끝날 때까지 잡혀 있습니다.

## 우선순위와 마감 확인

### 마감이 짧은 순서로 줍니다

FreeRTOS에서는 숫자가 클수록 우선순위가 높습니다. "중요한 일"이 아니라 마감이 짧은 일에 큰 숫자를 줍니다. 화면이 사용자에게 가장 중요해 보여도 100 ms 안에만 끝나면 되므로 제어보다 낮습니다. 주기가 짧은 순서로 주는 규칙을 Rate Monotonic, 마감이 짧은 순서로 주는 규칙을 Deadline Monotonic이라고 합니다. 이 보드에서는 두 순서가 같습니다. 이론은 [PRTOS 1-03](/blog/embedded/rtos/practical-internals/part1-03-scheduling-algorithms)에 있습니다.

순서를 정했으면 마감 안에 끝나는지 셉니다. **마감까지의 시간 안에 자기 일, 더 높은 우선순위의 일, 버스를 기다리는 시간이 모두 들어가면 됩니다.** 높은 우선순위의 일은 그동안 시작하는 횟수만큼 더하고, 횟수는 올림합니다. 이 계산은 마감이 그 일의 주기나 이벤트 간격보다 길지 않을 때만 씁니다. 마감이 더 길면 앞서 온 자기 일이 밀려 있을 수 있어, 자기 일을 한 번만 세면 모자랍니다.

| 일 | 우선순위 | 마감 | 자기 일 | 높은 우선순위의 일 | 버스 대기 | 합 |
|---|---:|---:|---:|---|---:|---:|
| 모터 제어 | 5 | 5 ms | 1.0 | 없음 | 1.0 | **2.0** |
| UART 받기 | 4 | 11 ms | 0.5 | 제어 3번 = 3.0 | 1.0 | **4.5** |
| BLE | 3 | 20 ms | 0.5 | 제어 4번 + UART 2번 = 5.0 | 1.0 | **6.5** |
| 화면 | 2 | 100 ms | 20.5 | 제어 20번 + UART 10번 + BLE 5번 = 27.5 | 0 | **48.0** |
| 로그 | 1 | 1,000 ms | 30.0 | 제어 200번 + UART 91번 + BLE 50번 + 화면 10번 = 475.5 | 0 | **505.5** |

다섯 줄 모두 합이 마감보다 작으므로 이 가정에서는 마감을 지킵니다. 합은 실제 응답 시간이 아니라 넉넉하게 잡은 값입니다.

UART와 BLE는 SPI를 쓰지 않는데도 버스 대기가 1.0 ms 있습니다. 제어가 버스를 기다리는 동안 화면 task가 제어의 우선순위를 물려받아 먼저 실행되기 때문입니다.

화면 한 장을 통째로 보내면 버스 대기가 20.5가 됩니다. 제어의 합은 `1.0 + 20.5 = 21.5 ms`로 마감 5 ms를 넘습니다. 앞 그림에서 제어가 시작한 시각도 21.5 ms지만 뜻은 다릅니다. 그림은 0 ms부터 잰 시각이고, 여기서는 시작 신호부터 끝날 때까지 걸리는 시간의 상한입니다. UART도 `0.5 + 3.0 + 20.5 = 24.0 ms`로 마감 11 ms를 넘어 비우지 못한 데이터가 덮어써질 수 있고, BLE도 `0.5 + 5.0 + 20.5 = 26.0 ms`로 마감 20 ms를 넘습니다. 우선순위는 그대로인데 버스를 잡는 시간 때문에 실패합니다.

합이 마감을 넘었다고 언제나 늦는 것은 아닙니다. 그때는 [PRTOS 1-10](/blog/embedded/rtos/practical-internals/part1-10-realtime-analysis)의 반복 계산으로 더 정확히 구합니다. 이 표에는 인터럽트와 task 전환 시간도 빠져 있으므로 합이 마감에 가까우면 그 시간까지 더해야 합니다.

### 같은 우선순위를 주면 일이 늘어집니다

마감이 다른데 같은 우선순위를 주면 어떻게 될까요? `configUSE_PREEMPTION`과 `configUSE_TIME_SLICING`이 모두 1이면 같은 우선순위의 task는 tick마다 번갈아 실행됩니다. 정해진 양의 일을 하는 제어 task 옆에 쉬지 않는 task를 두고 제어의 일이 몇 tick 걸리는지 쟀습니다.

```text
control prio 2 (hog prio 1): work took up to 3 tick(s)
control prio 1 (hog prio 1): work took up to 6 tick(s)
```

우선순위가 높으면 3 tick에 끝날 일이 같은 우선순위에서는 6 tick이 걸렸습니다. QEMU의 가상 시간이므로 볼 것은 tick 수가 아니라 CPU를 나눠 쓴 만큼 늘어진다는 점입니다.

<details>
<summary>prio.c 전체 코드</summary>

실행 환경과 빌드 방법은 [6-01의 측정](/blog/embedded/modern-recipes/part6-01-rtos-decision#측정)과 같습니다. `-DCTRL_PRIO=1`을 주면 두 task의 우선순위가 같아집니다. `pr()`은 출력, `hosted_exit()`은 종료 함수입니다.

```c
/* prio.c: 20-tick control task doing a fixed amount of work next to a
   CPU-bound task. CTRL_PRIO = 1 puts it at the hog's priority, 2 above it. */
#include "FreeRTOS.h"
#include "task.h"
extern void pr(const char *, ...); extern void hosted_exit(int);
#ifndef CTRL_PRIO
#define CTRL_PRIO 2
#endif

static void hog(void *arg) { (void)arg; for (;;) { } }   /* never blocks */

static void work(void) {                                  /* fixed instruction count */
    for (volatile uint32_t i = 0; i < 20000; i++) { }
}

static void control(void *arg) {
    (void)arg;
    TickType_t next = xTaskGetTickCount(), worst = 0;
    for (int k = 0; k < 10; k++) {
        vTaskDelayUntil(&next, 20);
        TickType_t t0 = xTaskGetTickCount();
        work();
        TickType_t d = xTaskGetTickCount() - t0;
        if (d > worst) worst = d;
    }
    pr("control prio %d (hog prio 1): work took up to %u tick(s)\n", CTRL_PRIO, (unsigned)worst);
    hosted_exit(0);
}

int main(void) {
    if (xTaskCreate(hog, "hog", 256, NULL, 1, NULL) != pdPASS) hosted_exit(2);
    if (xTaskCreate(control, "ctl", 256, NULL, CTRL_PRIO, NULL) != pdPASS) hosted_exit(2);
    vTaskStartScheduler();
    hosted_exit(3);                 /* scheduler start failed */
    return 3;
}
```

</details>

## 시작 신호에 맞춰 task를 씁니다

### 주기마다 하는 일

제어 task는 `xTaskDelayUntil()`로 기다립니다. `vTaskDelay()`는 부른 시점부터 세고, `xTaskDelayUntil()`은 지난번 깨어날 예정이던 시각부터 셉니다.

```c
static uint32_t control_overruns;

void task_control(void *arg) {
    (void)arg;
    TickType_t next = xTaskGetTickCount();
    const TickType_t period = pdMS_TO_TICKS(5);
    configASSERT(period > 0);           /* 5 ms is 0 ticks at 100 Hz */

    for (;;) {
        if (xTaskDelayUntil(&next, period) == pdFALSE) {
            control_overruns++;         /* the next period had already begun */
            next = xTaskGetTickCount(); /* drop the missed periods */
        }
        pid_step();
    }
}
```

`pdFALSE`는 다음에 깨어날 시각이 이미 되어 기다리지 않았다는 뜻입니다([`task.h` 898행](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/task.h#L898-L900)). 그냥 두면 밀린 횟수만큼 잇달아 실행합니다. 제어는 지난 주기를 뒤늦게 계산해도 쓸모가 없으므로 버리고 지금부터 다시 셉니다. 처리한 개수가 맞아야 하는 일이라면 버리지 않고 따라잡게 둡니다. 어느 쪽이든 `control_overruns`가 0이 아니면 앞의 계산에 빠진 것이 있습니다.

일에 0~3 tick이 걸리는 10 tick 주기 task로 두 함수를 비교하면 차이가 쌓이는 것이 보입니다.

| 몇 번째 | `vTaskDelay(10)`으로 깨어난 tick | `vTaskDelayUntil(&next, 10)`으로 깨어난 tick |
|---|---:|---:|
| 0 | 10 | 10 |
| 1 | 20 | 20 |
| 2 | 31 | 30 |
| 3 | 43 | 40 |
| 4 | 56 | 50 |
| 5 | 66 | 60 |
| 6 | 77 | 70 |
| 7 | 89 | 80 |

`vTaskDelay()`는 일한 시간만큼 밀려 8번째에는 9 tick 늦었습니다. 표의 `vTaskDelayUntil()`은 `xTaskDelayUntil()`을 부르고 반환값을 버리는 예전 이름입니다. 새 코드에는 반환값을 볼 수 있는 `xTaskDelayUntil()`을 씁니다.

<details>
<summary>period.c 전체 코드</summary>

`-DUSE_UNTIL`을 주면 `vTaskDelayUntil()`을 씁니다. 실행 환경은 위와 같습니다.

```c
/* period.c: 10-tick periodic task whose work takes 0..3 ticks.
   -DUSE_UNTIL selects vTaskDelayUntil(), otherwise vTaskDelay(). */
#include "FreeRTOS.h"
#include "task.h"
extern void pr(const char *, ...); extern void hosted_exit(int);

static void busy_ticks(TickType_t n) {          /* simulated work */
    TickType_t t0 = xTaskGetTickCount();
    while (xTaskGetTickCount() - t0 < n) { }
}

static void periodic(void *arg) {
    (void)arg;
    TickType_t next = xTaskGetTickCount();
    for (int k = 0; k < 8; k++) {
#ifdef USE_UNTIL
        vTaskDelayUntil(&next, 10);
#else
        vTaskDelay(10);
#endif
        TickType_t now = xTaskGetTickCount();
        pr("k=%d wake=%u\n", k, (unsigned)now);
        busy_ticks(k % 4);                      /* 0,1,2,3 ticks of work */
    }
    hosted_exit(0);
}

int main(void) {
    if (xTaskCreate(periodic, "p", 256, NULL, 2, NULL) != pdPASS) hosted_exit(2);
    vTaskStartScheduler();
    hosted_exit(3);                 /* scheduler start failed */
    return 3;
}
```

</details>

### 이벤트가 올 때 하는 일

UART task는 버퍼 반쪽이 찼다는 인터럽트를 queue로 기다립니다. 기다리는 동안에는 CPU를 쓰지 않습니다.

```c
QueueHandle_t rx_q;                     /* which half is full: 0 or 1 */
static uint8_t rx_buf[256];             /* circular DMA target */
static uint32_t log_drops;              /* written by task_rx only */

void UART_RX_DMA_IRQHandler(void) {
    BaseType_t woken = pdFALSE;
    uint8_t half = rx_dma_ack();
    (void)xQueueSendFromISR(rx_q, &half, &woken);
    portYIELD_FROM_ISR(woken);
}

void task_rx(void *arg) {
    (void)arg;
    uint8_t half;
    log_entry_t e;
    for (;;) {
        xQueueReceive(rx_q, &half, portMAX_DELAY);
        e = apply_commands(&rx_buf[half * 128], 128);
        if (xQueueSend(log_q, &e, 0) != pdPASS) log_drops++;
    }
}
```

`INCLUDE_vTaskSuspend`가 1이면 `portMAX_DELAY`는 시간 제한 없이 기다립니다. 명령이 짧아 128 B를 채우지 못하면 이 인터럽트가 오지 않으므로, 실제 드라이버에서는 수신이 멈췄음을 알리는 UART idle 인터럽트도 함께 씁니다. 그때는 반쪽 번호 대신 새로 받은 위치와 길이를 넘깁니다. task가 더 자주 깨어나므로, 앞의 표에서 UART 횟수도 명령이 올 수 있는 가장 짧은 간격으로 다시 셉니다.

마지막 줄에서는 명령을 받는 일과 로그를 저장하는 일이 나뉩니다. 저장에는 30 ms가 걸리므로 여기서 직접 하면 11 ms 마감을 놓칩니다. 그래서 queue에 넣기만 하고, 저장은 가장 낮은 우선순위의 로그 task가 합니다. 대기 시간이 0이라 queue가 가득 차면 기다리지 않고 버립니다. 버린 수를 `log_drops`로 세어야 로그가 비었을 때 이유를 알 수 있습니다. 하나도 버리면 안 되는 데이터라면 queue 길이와 보내는 속도를 함께 정합니다([6-06](/blog/embedded/modern-recipes/part6-06-queue-usage)).

### 여러 단계를 거치는 일

BLE 연결은 연결, 인증, 알림 설정을 차례로 거칩니다. 단계마다 task를 만들 필요는 없습니다. 한 번에 한 단계만 진행하고 대부분은 다음 이벤트를 기다리기 때문입니다. task 하나가 queue 하나를 기다리고, 어디까지 왔는지는 상태 변수에 적습니다.

```c
typedef enum { S_DISC, S_CONN, S_AUTH, S_READY } ble_state_t;

void task_ble(void *arg) {
    ble_state_t s = S_DISC;
    ble_event_t e;

    for (;;) {
        if (xQueueReceive(ble_evt_q, &e, portMAX_DELAY) != pdTRUE) continue;
        if (e == E_DISCONNECT) { s = S_DISC; continue; } /* valid in every state */

        switch (s) {
        case S_DISC: if (e == E_CONNECTED)  s = S_CONN; break;
        case S_CONN: if (e == E_AUTH_OK)    s = S_AUTH; break;
        case S_AUTH: if (e == E_NOTIFY_EN)  s = S_READY; break;
        case S_READY:
            if (e == E_PACKET)     handle_packet();
            break;
        }
    }
}
```

연결은 인증 도중에도 끊길 수 있으므로 끊김은 `switch`에 들어가기 전에 처리합니다. 각 단계 안에서 `xQueueReceive()`를 따로 부르며 순서대로 쓴 코드라면 기다리는 곳마다 끊김을 확인해야 합니다. 끊긴 뒤 늦게 도착한 인증·알림·패킷 이벤트는 `S_DISC`에 해당하는 처리가 없으므로 버려집니다. 다만 지난 연결의 `E_CONNECTED`가 늦게 오면 새 연결과 구별하지 못합니다. 그럴 수 있는 BLE 라이브러리라면 이벤트에 연결 번호를 함께 넣습니다.

같은 일을 하는 task를 여러 개 만들 때도 있습니다. 한 task가 응답을 기다리는 동안 다른 task가 queue에서 다음 일을 꺼내게 하는 구조로, 흔히 worker pool이라고 합니다. 단일 코어에서 계산만 하는 일이라면 task를 늘려도 빨라지지 않고 stack만 더 듭니다. 아래는 응답을 기다리는 요청을 세 개까지 함께 진행하는 코드입니다.

```c
void task_worker(void *arg) {
    (void)arg;
    job_t j;
    for (;;) {
        xQueueReceive(job_q, &j, portMAX_DELAY);
        execute(&j);                         /* may wait for a reply */
    }
}

void start_workers(void) {                   /* call before vTaskStartScheduler() */
    for (int i = 0; i < 3; i++)
        if (xTaskCreate(task_worker, "w", 256, NULL, 2, NULL) != pdPASS) init_failed();
}
```

세 task가 같은 함수를 실행하고 같은 `job_q`를 기다립니다. `execute()`가 여러 task에서 동시에 불리므로, 그 안에서 `static` 버퍼를 함께 쓰면 안 됩니다.

## stack 크기 정하기

`xTaskCreate()`의 stack 크기는 바이트가 아니라 word 단위입니다. Cortex-M에서 256을 주면 1,024 B입니다. 얼마를 줄지는 함수가 쓰는 양을 먼저 보고, 돌려서 잽니다.

앞의 `draw_frame()`에서 `px`를 `static`으로 둔 것도 stack 때문입니다. `px`를 함수 안의 지역 배열로 옮겨 GCC 16.2.0의 `-mcpu=cortex-m3 -O2 -fstack-usage`로 비교했습니다. 이 옵션을 주면 컴파일할 때 함수별 stack 크기가 `.su` 파일에 적힙니다.

| `px`의 위치 | `draw_frame()`의 stack |
|---|---:|
| 함수 밖 `static` | 16 B |
| 함수 안 지역 배열 | 2,064 B |

지역 배열로 두면 256 word짜리 stack은 함수에 들어가자마자 넘칩니다. `static`으로 옮긴 2,048 B가 사라지는 것은 아니지만, 링커가 RAM 사용량에 넣어 주므로 모자라면 빌드할 때 압니다. 대신 이 함수는 한 task에서만 불러야 합니다.

이 숫자는 함수 하나의 값입니다. 가장 깊은 호출 경로를 따라 더하고, task가 전환될 때 저장하는 레지스터를 더합니다. Cortex-M3에서는 64 B입니다. Cortex-M4F에서는 부동소수점을 쓰지 않는 task가 68 B, 쓰는 task가 204 B입니다([PRTOS 2-04](/blog/embedded/rtos/practical-internals/part2-04-context-switch)). 라이브러리 함수처럼 계산하기 어려운 부분이 있으므로 처음에는 넉넉히 주고 남은 양을 잽니다.

```c
/* Smallest free space so far, in bytes. Call after the worst paths have run. */
size_t stack_left(TaskHandle_t task) {
    return (size_t)uxTaskGetStackHighWaterMark(task) * sizeof(StackType_t);
}
```

이 함수를 쓰려면 `FreeRTOSConfig.h`에서 `INCLUDE_uxTaskGetStackHighWaterMark`를 1로 둡니다. 이 값은 지금까지 실행한 경로에서 가장 적게 남은 양입니다. 연결 끊김이나 저장 실패를 일부러 일으켜 본 뒤에 읽어야 줄여도 되는지 판단할 수 있습니다. 재는 방법은 [8-09](/blog/embedded/modern-recipes/part8-09-stack-analysis), 넘쳤을 때 잡는 설정은 [6-12](/blog/embedded/modern-recipes/part6-12-rtos-debugging)에서 다룹니다.

## 증상으로 찾기

| 증상 | 먼저 볼 것 | 고치는 방법 |
|---|---|---|
| 우선순위를 올려도 늦다 | 같은 task 안의 긴 일, mutex를 오래 잡는 task | task를 나누고 mutex를 잡는 시간을 자른다 |
| 다른 task를 추가했더니 일이 두 배쯤 늘어졌다 | 같은 우선순위 | 마감이 짧은 쪽을 높인다 |
| 주기가 조금씩 밀린다 | `vTaskDelay()`로 만든 주기 | `xTaskDelayUntil()`로 바꾼다 |
| 가끔 여러 번 잇달아 실행된다 | `xTaskDelayUntil()`이 `pdFALSE`를 돌려준 횟수 | 밀린 원인을 찾고, 지난 주기를 버릴지 정한다 |
| 낮은 우선순위 task가 전혀 돌지 않는다 | `while (!sensor_ready());`처럼 CPU를 쓰며 기다리는 코드 | 인터럽트가 주는 semaphore나 queue로 기다린다 |
| 특정 화면이나 오류에서만 멈춘다 | stack 넘침 | 큰 지역 배열을 옮기고 남은 양을 다시 잰다 |

실제 보드에서는 표에 넣은 걸리는 시간부터 재야 합니다. 이 글의 값은 가정이므로 숫자는 달라집니다. 측정한 최댓값도 시험한 경로의 최댓값일 뿐이라 여유를 둡니다.

## 정리

- 일마다 시작 신호, 가장 오래 걸리는 시간, 마감을 적습니다. task는 이 표에서 나옵니다.
- 긴 일이 짧은 일의 여유보다 길면 task를 나눕니다. 같은 버스를 쓰면 버스를 잡는 시간도 자릅니다.
- 마감이 짧은 순서로 우선순위를 주고, 마감 안에 들어갈 시간을 모두 더해 확인합니다.
- stack은 큰 지역 배열부터 찾고, 오류 경로까지 돌린 뒤 남은 양을 보고 줄입니다.

다음 편은 [6-03 Scheduler 동작 분석](/blog/embedded/modern-recipes/part6-03-scheduler-internals)입니다. 우선순위도 맞고 버스도 비었는데 깨어난 task가 늦게 시작한다면 어디를 볼지 다룹니다.

## 관련 항목

- [6-01: RTOS 도입 결정](/blog/embedded/modern-recipes/part6-01-rtos-decision): task를 늘릴 때 드는 RAM과 flash를 빌드 결과로 확인합니다.
- [6-10: Priority Inversion](/blog/embedded/modern-recipes/part6-10-priority-inversion): mutex를 기다리는 시간이 길어지는 경우와 그 상한을 계산합니다.
- [PRTOS 1-02: Task와 Thread](/blog/embedded/rtos/practical-internals/part1-02-task-thread): 커널이 task마다 저장하는 정보와 상태 변화를 다룹니다.
