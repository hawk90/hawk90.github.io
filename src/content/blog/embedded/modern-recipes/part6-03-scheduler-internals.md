---
title: "RTOS Scheduler 동작 분석 — Tick·Context Switch·Yield"
slug: "embedded/modern-recipes/part6-03-scheduler-internals"
date: 2026-04-15T09:02:00
description: "우선순위가 가장 높은 태스크가 인터럽트 뒤에 최대 1 ms 늦게 도는 이유를 추적합니다. 원인 다섯 가지를 QEMU에서 재현해 지연 시간의 분포를 비교하고, 분포의 모양에서 원인을 고릅니다."
series: "Modern Embedded Recipes"
seriesOrder: 65
tags: [recipes, rtos, scheduler]
topics: ["embedded"]
---

## 한 줄 요약

> **깨어났다고 바로 실행되지는 않습니다.** 인터럽트가 태스크(task)를 실행 가능 상태로 만들고, 누군가 전환을 요청하고, 다른 인터럽트가 모두 끝나야 그 태스크가 실행됩니다. 늦었다면 셋 중 어디서 멈췄는지 찾습니다.

## 어떤 상황에서 쓰나

UART로 요청을 받아 곧바로 답하는 장치가 있습니다. 인터럽트가 semaphore를 주면 우선순위가 가장 높은 `task_rx`가 깨어나 답을 보냅니다. 그런데 답이 어떤 때는 바로 나가고 어떤 때는 1 ms 가까이 늦습니다. CPU는 거의 놀고 있고, `task_rx`보다 높은 우선순위의 태스크도 없습니다.

이 지연은 계산이 느려서 생긴 것이 아닙니다. `task_rx`는 이미 실행할 수 있는데 CPU를 받지 못하고 있습니다. 이 글은 그 사이에 일어나는 일을 따라가고, 지연 시간을 재서 원인을 고릅니다.

소스는 FreeRTOS-Kernel V11.2.0의 `ARM_CM3` port, 단일 코어를 기준으로 합니다. 세 실험은 QEMU 11.2.0의 `mps2-an385`에서 tick 1 kHz로 실행했고, 시간은 QEMU가 실행한 명령어 수로 정한 가상 시간입니다. 전체 코드와 명령은 [직접 돌려 보기](#직접-돌려-보기)에 있습니다.

## 깨어난 태스크가 실행되기까지

FreeRTOS는 실행할 수 있는 태스크를 우선순위별 목록(ready list)에 넣어 두고 가장 높은 우선순위의 태스크를 고릅니다. 하지만 목록을 늘 지켜보는 것은 아닙니다. 다시 고르라는 요청이 있을 때만 봅니다. 인터럽트에서 시작하면 순서는 이렇습니다.

1. **실행 가능 상태로 바꿉니다.** `xSemaphoreGiveFromISR()`이 `task_rx`를 ready list로 옮깁니다. `task_rx`가 지금 실행 중이던 태스크보다 우선순위가 높으면 두 번째 인자로 `pdTRUE`를 알려 줍니다.
2. **전환을 요청합니다.** `portYIELD_FROM_ISR()`에 그 값을 넘기면 PendSV를 대기 상태로 만듭니다. PendSV는 Cortex-M의 예외이고, FreeRTOS는 인터럽트 우선순위를 가장 낮게 둡니다([`port.c` 390행](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM3/port.c#L390-L391)).
3. **전환합니다.** 다른 인터럽트가 모두 끝나면 PendSV가 실행됩니다. 지금 태스크의 레지스터를 스택에 저장하고, 다음 태스크를 고르고, 그 태스크의 레지스터를 꺼냅니다.

인터럽트 우선순위는 태스크의 우선순위와 다른 값이고, Cortex-M에서는 숫자가 클수록 낮습니다.

2단계는 저절로 일어나지 않습니다. 인터럽트 함수에 직접 써야 합니다.

## 첫 번째로 볼 것: 전환 요청

아래 두 함수는 한 줄만 다릅니다.

```c
// 회피
void UART_IRQHandler(void) {
    uart_rx_ack();
    xSemaphoreGiveFromISR(rx_sem, NULL);      /* nobody asks for a switch */
}

// Good
void UART_IRQHandler(void) {
    BaseType_t woken = pdFALSE;
    uart_rx_ack();
    xSemaphoreGiveFromISR(rx_sem, &woken);
    portYIELD_FROM_ISR(woken);
}
```

위 함수도 `task_rx`를 깨웁니다. 그래서 답은 나가고 버그는 숨습니다. 인터럽트가 끝나면 원래 실행하던 태스크가 이어서 실행되고, `task_rx`는 기본 설정인 선점형(`configUSE_PREEMPTION` 1)에서 다음 tick까지 기다립니다. tick은 커널이 시간을 세려고 일정한 간격으로 받는 타이머 인터럽트이고, 이 글의 설정에서는 1 ms마다 옵니다.

![전환을 요청하면 인터럽트가 끝나자마자 task_rx가 실행됨. 요청을 빠뜨리면 다른 태스크가 이어서 실행되고 task_rx는 다음 tick 인터럽트 뒤에야 실행됨](/images/blog/modern-recipes/diagrams/part6-03-wake-paths.svg)

선점형에서 다음 tick에라도 실행되는 것은 커널이 기록을 남겨 두기 때문입니다. 더 높은 우선순위의 태스크를 깨우면 `xYieldPendings[0]`이 켜지고([`tasks.c` 5449행](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L5449-L5459)), tick 인터럽트가 이 값을 보고 전환을 요청합니다([4909행](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L4909-L4917)). tick이 이 값을 보는 코드는 `configUSE_PREEMPTION`이 1일 때만 컴파일됩니다. 0이면 빠뜨린 요청을 tick이 메워 주지 않습니다. tick 인터럽트도 직접 전환하지는 않습니다. 똑같이 PendSV를 대기 상태로 만들 뿐입니다([`port.c` 491행](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM3/port.c#L491-L516)).

그러니 지연은 인터럽트가 tick 사이의 어디에서 왔는지에 달려 있습니다. tick 직후라면 1 ms 가까이, 직전이라면 거의 기다리지 않습니다. 그사이에 실행 중인 태스크가 먼저 기다림에 들어가면 그때 전환되어 더 짧아집니다. "어떤 때는 바로, 어떤 때는 1 ms"라는 처음의 증상과 맞습니다. [PRTOS 1-04](/blog/embedded/rtos/practical-internals/part1-04-preemption)에서는 같은 코드를 요청이 있을 때와 없을 때로 나눠 실행해, 같은 tick에 도는 것과 다음 tick에 도는 것을 확인했습니다.

CPU가 놀고 있어도 마찬가지입니다. idle 태스크도 태스크라서 전환을 요청해야 비켜 줍니다. 선점형의 idle 태스크는 우선순위 0의 다른 태스크가 실행 가능할 때만 스스로 양보하고, 더 높은 우선순위의 태스크가 생겼는지는 확인하지 않습니다([`tasks.c` 5841행](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L5827-L5859)). 다만 tickless로 잠들어 있었다면 깨어나면서 전환이 일어나기도 합니다.

### 우선순위가 같으면 요청해도 기다립니다

깨운 태스크의 우선순위가 실행 중인 태스크와 **같으면** `woken`은 `pdFALSE`로 남습니다. 커널은 깨운 쪽이 더 높을 때만 전환이 필요하다고 보기 때문입니다. 그러면 `portYIELD_FROM_ISR(woken)`을 썼어도 전환되지 않고, 차례는 설정이 정합니다.

- `configUSE_TIME_SLICING`이 1이면(기본값) tick마다 같은 우선순위의 태스크가 돌아가며 실행됩니다. 실행 가능한 태스크가 둘뿐이면 다음 tick에, 셋 이상이면 그만큼 더 뒤에 차례가 옵니다.
- 0이면 tick마다 바뀌지 않습니다. 실행 중인 태스크가 기다림에 들어가거나 양보할 때, 또는 더 높은 우선순위의 태스크가 끼어들었다가 끝날 때 차례가 옵니다.

급한 태스크라면 우선순위를 더 높여야 합니다([6-02](/blog/embedded/modern-recipes/part6-02-task-design)).

## 요청했는데도 늦다면

### 다른 인터럽트나 스케줄러 정지

PendSV는 가장 낮은 우선순위라 다른 인터럽트가 하나라도 실행 중이면 기다립니다. `vTaskSuspendAll()`로 스케줄러를 멈춘 구간도 전환을 막습니다. 두 경우 모두 UART 인터럽트 함수는 제때 끝났는데 태스크만 늦을 수 있습니다. 이런 지연은 가끔만 나타나고, 가장 길 때 막고 있던 구간의 길이와 비슷합니다.

막는 구간을 줄이는 것이 답입니다. 인터럽트 함수 하나가 태스크를 여러 개 깨우는 코드도 줄일 후보입니다.

```c
for (int i = 0; i < N; i++)
    xSemaphoreGiveFromISR(s[i], &woken);      /* N wakeups before any task runs */
```

급한 태스크 하나만 깨우고 나머지는 그 태스크가 깨우게 하면 인터럽트가 짧아집니다.

### critical section은 인터럽트부터 늦춥니다

`taskENTER_CRITICAL()`로 막은 구간도 답을 늦추지만 늦는 자리가 다릅니다. `xSemaphoreGiveFromISR()`을 부를 수 있는 인터럽트는 critical section이 막는 우선순위에 있어야 합니다. 그래서 이 구간에 온 요청은 UART 인터럽트 함수부터 늦게 시작합니다. 일단 시작하면 그 뒤의 전환은 늦지 않습니다. 인터럽트 함수 안에서 시각을 읽어 재면 이 지연은 보이지 않습니다. 뒤의 실험에서 확인합니다.

### 협력형 설정

`configUSE_PREEMPTION`이 0이면 협력형(cooperative)이고, 커널은 실행 중인 태스크를 스스로 밀어내지 않습니다. 그 태스크가 기다리거나 `taskYIELD()`를 부를 때까지 기다립니다. 실행 중인 것이 idle 태스크라면 한 바퀴마다 스스로 `taskYIELD()`를 부르므로 금방 넘어갑니다. 우선순위 2의 `urgent`가 tick 5에 깨어나는데 우선순위 1의 `worker`가 30 tick 동안 계산하는 프로그램을 두 설정으로 실행했습니다.

```text
urgent runs at tick 5 (preemption 1)
worker yields at tick 30
urgent runs at tick 30 (preemption 0)
```

1이면 tick 5에 실행됐고, 0이면 `worker`가 양보한 tick 30까지 밀렸습니다. `worker`가 끝내 양보하지 않으면 `vTaskDelay()`로 기다리던 `urgent`는 계속 실행되지 못합니다.

다만 이 설정이 막는 것은 커널의 자동 전환입니다. 인터럽트에서 부른 `portYIELD_FROM_ISR()`은 0이어도 동작합니다. 그래서 협력형에서는 인터럽트가 깨운 태스크는 빠른데, `vTaskDelay()`가 끝났거나 다른 태스크가 깨운 태스크만 늦는 모습이 나올 수 있습니다.

<details>
<summary>coop.c 전체 코드</summary>

[직접 돌려 보기](#직접-돌려-보기)의 파일과 함께 `sh run.sh coop.c`와 `sh run.sh coop.c -DconfigUSE_PREEMPTION=0`으로 실행합니다. `pr()`은 출력, `hosted_exit()`은 종료 함수이고 `board.c`에 있습니다.

```c
/* coop.c: a prio-2 task wakes at tick 5 while a prio-1 task computes for
   about 30 ticks and then yields. Build with -DconfigUSE_PREEMPTION=0
   for cooperative scheduling. */
#include "FreeRTOS.h"
#include "task.h"
extern void pr(const char *, ...); extern void hosted_exit(int);

static void worker(void *arg) {                     /* prio 1 */
    (void)arg;
    TickType_t t0 = xTaskGetTickCount();
    while (xTaskGetTickCount() - t0 < 30) { }       /* long computation */
    pr("worker yields at tick %u\n", (unsigned)xTaskGetTickCount());
    taskYIELD();
    for (;;) vTaskDelay(100);
}

static void urgent(void *arg) {                     /* prio 2 */
    (void)arg;
    vTaskDelay(5);                                  /* wants to run at tick 5 */
    pr("urgent runs at tick %u (preemption %d)\n", (unsigned)xTaskGetTickCount(), configUSE_PREEMPTION);
    hosted_exit(0);
}

int main(void) {
    if (xTaskCreate(worker, "w", 256, NULL, 1, NULL) != pdPASS) hosted_exit(2);
    if (xTaskCreate(urgent, "u", 256, NULL, 2, NULL) != pdPASS) hosted_exit(2);
    vTaskStartScheduler();
    hosted_exit(3);                 /* scheduler start failed */
    return 3;
}
```

</details>

협력형에서 긴 계산을 해야 한다면 일을 조각내고 조각마다 양보합니다.

```c
for (int i = 0; i < N; i += CHUNK) {
    process_chunk(i);
    taskYIELD();
}
```

`taskYIELD()`는 우선순위가 같거나 높은 태스크에만 자리를 내줍니다. 지금 태스크도 여전히 실행 가능하므로 낮은 우선순위 태스크에는 순서가 가지 않습니다. 낮은 쪽에도 CPU를 주려면 `vTaskDelay()`나 큐처럼 실제로 기다리는 함수를 써야 합니다. 선점형에서는 높은 우선순위 태스크를 위해 일부러 양보할 필요가 없습니다.

## 지연을 재서 원인 고르기

짐작하기 전에 잽니다. 인터럽트에서 시각을 적고 태스크가 깨어난 직후에 다시 읽습니다. Cortex-M3와 M4에는 CPU 클록을 세는 `DWT_CYCCNT`가 있습니다. 이 카운터가 빠진 칩도 있으므로 보드에서 값이 늘어나는지 먼저 확인합니다([PRTOS 2-10](/blog/embedded/rtos/practical-internals/part2-10-scheduler-latency#짧은-구간은-cycle-counter로)). CPU가 잠든 동안에도 세는지는 칩마다 다르므로, 재는 동안에는 idle hook의 `__WFI()`와 tickless를 끕니다. 끌 수 없다면 핀과 로직 분석기로 잽니다.

최솟값과 최댓값만 남기면 지연이 고르게 퍼졌는지, 드물게 한 번 튀었는지 구별할 수 없습니다. 그래서 0.1 ms 칸마다 횟수를 셉니다. 마지막 칸에는 1.1 ms 이상이 모두 들어갑니다.

```c
#define DEMCR       (*(volatile uint32_t *)0xE000EDFC)
#define DWT_CTRL    (*(volatile uint32_t *)0xE0001000)
#define DWT_CYCCNT  (*(volatile uint32_t *)0xE0001004)
#define CPU_HZ      168000000u                /* set to your core clock */
#define BIN_CYCLES  (CPU_HZ / 10000u)         /* 0.1 ms */
#define BINS        12u                       /* last bin: 1.1 ms or more */

static volatile uint32_t irq_at;
static volatile uint32_t wake_max, wake_hist[BINS];   /* read in a debugger */

void cycle_counter_init(void) {
    DEMCR |= 1u << 24;                        /* TRCENA */
    DWT_CTRL |= 1u;                           /* CYCCNTENA */
}

void UART_IRQHandler(void) {
    BaseType_t woken = pdFALSE;
    irq_at = DWT_CYCCNT;
    uart_rx_ack();
    xSemaphoreGiveFromISR(rx_sem, &woken);
    portYIELD_FROM_ISR(woken);
}

void task_rx(void *arg) {
    (void)arg;
    for (;;) {
        xSemaphoreTake(rx_sem, portMAX_DELAY);
        uint32_t waited = DWT_CYCCNT - irq_at;
        uint32_t bin = waited / BIN_CYCLES;
        wake_hist[bin < BINS ? bin : BINS - 1u]++;
        if (waited > wake_max) wake_max = waited;
        send_reply();
    }
}
```

`cycle_counter_init()`은 `main()`에서 스케줄러를 시작하기 전에 한 번 부릅니다. 빠뜨리면 카운터가 멈춰 있어 횟수가 모두 0번 칸에 쌓이고, 정상처럼 보입니다. `wake_max`가 0이면 이것부터 확인합니다. `wake_max`를 CPU 클록으로 나누면 시간이 됩니다. 168 MHz라면 168,000이 1 ms입니다. 앞 요청을 처리하기 전에 다음 인터럽트가 오면 `irq_at`이 덮어써져 실제보다 짧게 나오므로, 답을 받은 뒤 다음 요청을 보내며 잽니다. 요청 간격도 조금씩 바꿉니다. 정확히 1 ms의 배수로 보내면 늘 tick의 같은 위치에 걸려 지연이 한 값으로만 보일 수 있습니다.

### 원인마다 분포가 다릅니다

수백 번 잰 `wake_hist`는 어떤 모양일까요? 원인을 하나씩 일부러 넣고 500번씩 쟀습니다. `wake.c`는 위 코드와 같은 자리에서 시각을 읽습니다. 다만 QEMU에서는 `DWT_CYCCNT`가 0으로만 읽히므로 보드의 타이머를 시계로 쓰고, 요청도 UART 대신 다른 타이머가 2–3 ms마다 보냅니다. `max`는 이렇게 잰 값 가운데 가장 긴 것입니다. `late`는 요청이 온 뒤 인터럽트 함수가 시작할 때까지 가장 오래 걸린 시간이고, 단위는 둘 다 µs입니다.

```text
0.1 ms bins         0   1   2   3   4   5   6   7   8   9  10 11+  max late
yield requested   500   0   0   0   0   0   0   0   0   0   0   0   20    3
yield forgotten    53  64  52  46  52  52  45  44  58  34   0   0  988    4
equal priority     36  65  51  47  46  47  45  47  67  48   1   0 1002    1
+ other interrupt 468  18  14   0   0   0   0   0   0   0   0   0  299    2
+ scheduler stop  454  24  20   2   0   0   0   0   0   0   0   0  306    2
+ critical sect.  500   0   0   0   0   0   0   0   0   0   0   0   18  297
```

- **`yield requested`**: 500번 모두 0번 칸입니다. 제대로 만든 코드의 모양입니다.
- **`yield forgotten`**: `portYIELD_FROM_ISR()`을 빼자 0번부터 9번 칸까지 고르게 퍼졌습니다. 처음의 증상인 "어떤 때는 바로, 어떤 때는 1 ms"가 이것입니다.
- **`equal priority`**: 요청은 했지만 같은 우선순위의 태스크가 CPU를 쓰고 있었습니다. 바로 위와 모양이 거의 같아 분포만으로는 구별할 수 없습니다.
- **`+ other interrupt`**, **`+ scheduler stop`**: UART보다 덜 급한 0.3 ms짜리 인터럽트와 0.3 ms짜리 스케줄러 정지를 3 ms마다 넣었습니다. 대부분 0번 칸이고 일부만 0.3 ms까지 늘어났습니다.
- **`+ critical sect.`**: 같은 0.3 ms를 critical section으로 막았습니다. 분포는 정상과 같은데 `late`가 297 µs입니다. 답은 늦었지만 `wake_hist`에는 아무 흔적이 없습니다.

이 모양을 거꾸로 읽어 원인을 고릅니다. 선점형과 tick 1 ms일 때입니다. 둘째 줄의 같은 우선순위는 `wake.c`에 `peer`를 하나 더 만들어 확인했습니다. 500번이 모두 10번 칸과 마지막 칸에 쌓였습니다. `configUSE_TIME_SLICING` 0과 긴 스케줄러 정지는 커널의 동작에서 끌어냈습니다.

| 분포 | 의심할 것 | 확인 |
|---|---|---|
| 0–9번 칸에 고르게 퍼짐 | 전환 요청이 빠짐, 또는 같은 우선순위의 태스크가 하나 더 있음. 드물게는 1 ms에 가까운 스케줄러 정지가 잦음 | `portYIELD_FROM_ISR(woken)`이 있는지, 두 태스크의 우선순위 |
| 마지막 칸에도 쌓임 | 같은 우선순위 태스크가 여럿이거나 `configUSE_TIME_SLICING`이 0, 스케줄러를 1 ms 넘게 멈춤 | 설정값, `vTaskSuspendAll()` 구간의 길이 |
| 0번 칸에 몰리고 다른 칸에 드물게 있음 | 다른 인터럽트, 스케줄러 정지 | 튄 길이와 비슷한 구간을 찾아 줄인다 |
| 0번 칸에만 있는데 답은 늦음 | critical section이나 UART와 같거나 더 급한 인터럽트 때문에 UART 인터럽트가 늦게 시작함, 또는 `send_reply()`가 느림 | 핀을 토글해 요청 신호부터 잰다 |

협력형이라면 실행 중인 태스크가 CPU를 놓는 시점에 따라 달라지므로 이 표를 쓰지 않고 앞 절의 설정부터 봅니다.

마지막 줄은 이 방법의 한계입니다. 인터럽트 함수가 시작하기 전의 지연은 `irq_at`에 들어가지 않습니다. 실험의 `late`는 요청을 보낸 타이머가 만료 뒤에도 계속 세기 때문에 알 수 있었습니다. 보드에서 핀과 로직 분석기, 타이머의 입력 캡처로 전체 구간을 재는 방법은 [PRTOS 2-10](/blog/embedded/rtos/practical-internals/part2-10-scheduler-latency)에 있습니다. 인터럽트가 늦게 시작하는 것으로 드러나면 [Performance Engineering 3-05](/blog/embedded/performance-engineering/part3-05-interrupt-latency#인터럽트를-막는-구간--primask와-basepri)의 코드로 가장 긴 critical section을 잽니다.

전환 자체에 드는 시간은 저장할 레지스터 수와 칩에 따라 다릅니다. `ARM_CM3` port에서는 하드웨어가 레지스터 8개를, PendSV가 r4–r11 8개를 저장합니다. 저장하는 순서는 [PRTOS 2-05](/blog/embedded/rtos/practical-internals/part2-05-cortex-m-context)가, 스택에 드는 크기와 전환 횟수로 따진 부담은 [PRTOS 2-04](/blog/embedded/rtos/practical-internals/part2-04-context-switch)가 다룹니다.

## tick을 더 자주 돌리면 나아질까

`configTICK_RATE_HZ`를 1,000에서 10,000으로 올리면 전환 요청을 빠뜨린 코드의 지연도 1 ms에서 0.1 ms로 줄어듭니다. 고친 것처럼 보이지만 원인은 그대로이고 tick 인터럽트만 열 배로 늘어납니다. 전환을 제대로 요청했다면 인터럽트가 깨운 태스크는 tick을 기다리지 않습니다. tick 주기가 정하는 것은 `vTaskDelay()`처럼 시간으로 기다리는 일의 눈금입니다.

오히려 반대로 갈 수 있습니다. 할 일이 없는 동안 tick을 멈추는 것이 tickless idle입니다. `configUSE_TICKLESS_IDLE`을 1로 두면 idle 시간이 충분히 길 때 SysTick을 다음 깨어날 시각에 맞추고 잠듭니다. 깨어나면 그동안 지난 tick을 한꺼번에 더합니다. 태스크 하나가 100 tick을 기다리는 동안 SysTick 인터럽트를 셌습니다.

```text
tickless=0: 100 ticks passed, 100 SysTick interrupts
tickless=1: 100 ticks passed, 1 SysTick interrupts
```

두 경우 모두 100 tick 뒤에 깨어났지만 인터럽트는 100번에서 1번으로 줄었습니다. 언제나 한 번인 것은 아닙니다. SysTick은 24비트라 이 실험의 25 MHz에서는 한 번에 671 tick까지만 잘 수 있고, 다른 인터럽트가 오면 더 일찍 깹니다. 구현과 한계는 [PRTOS 2-09](/blog/embedded/rtos/practical-internals/part2-09-tickless)에 있습니다. 전류가 얼마나 줄어드는지는 칩의 절전 상태에 달려 있어 보드에서 재야 합니다. 깊은 절전에 들어가고 나오는 비용까지 셈하는 방법은 [8-11](/blog/embedded/modern-recipes/part8-11-power-optimization)에 있습니다.

<details>
<summary>SysTick 인터럽트를 세는 코드</summary>

port는 SysTick 처리 함수의 첫머리에서 `traceISR_ENTER()`를 부릅니다. [직접 돌려 보기](#직접-돌려-보기)의 설정 파일은 `COUNT_SYSTICK`이 있으면 이 매크로를 카운터 증가로 바꿉니다. `sh run.sh tickless.c -DCOUNT_SYSTICK`과, 여기에 `-DconfigUSE_TICKLESS_IDLE=1`을 더한 명령으로 각각 실행합니다.

```c
/* tickless.c: one task sleeps 100 ticks; count SysTick interrupts.
   Build with and without -DconfigUSE_TICKLESS_IDLE=1. */
#include "FreeRTOS.h"
#include "task.h"
extern void pr(const char *, ...); extern void hosted_exit(int);
volatile unsigned systick_entries;

static void sleeper(void *arg) {
    (void)arg;
    vTaskDelay(1);                                  /* align to a tick */
    unsigned n0 = systick_entries; TickType_t t0 = xTaskGetTickCount();
    vTaskDelay(100);
    pr("tickless=%d: %u ticks passed, %u SysTick interrupts\n", configUSE_TICKLESS_IDLE,
       (unsigned)(xTaskGetTickCount() - t0), systick_entries - n0);
    hosted_exit(0);
}

int main(void) {
    if (xTaskCreate(sleeper, "s", 256, NULL, 1, NULL) != pdPASS) hosted_exit(2);
    vTaskStartScheduler();
    hosted_exit(3);                 /* scheduler start failed */
    return 3;
}
```

</details>

tickless 없이도 idle hook에서 CPU를 재울 수 있습니다.

```c
void vApplicationIdleHook(void) {
    __WFI();        /* sleep until the next interrupt */
}
```

`configUSE_IDLE_HOOK`이 1이면 idle 태스크가 이 함수를 되풀이해 부릅니다. tick 인터럽트는 그대로 1 ms마다 CPU를 깨웁니다.

> ⚠️ idle hook에서는 기다리는 함수를 부르지 않습니다. idle 태스크는 언제나 실행할 수 있는 상태로 남아 있어야 하기 때문입니다. 플래시에 로그를 쓰는 것처럼 오래 걸리는 일도 넣지 않습니다. 삭제한 태스크의 메모리를 정리하는 일과 tickless 진입이 그만큼 밀립니다. 이런 일은 우선순위가 낮은 태스크로 만듭니다.

## 정리

- 인터럽트가 태스크를 깨우면 `portYIELD_FROM_ISR(woken)`까지 써야 바로 전환됩니다. 빠뜨려도 선점형에서는 다음 tick에 전환되므로 버그가 숨습니다. 협력형에서는 tick도 구해 주지 않습니다.
- 지연이 0에서 1 tick 사이로 고르게 퍼지면 전환 요청과 우선순위를, 가끔만 튀면 다른 인터럽트와 스케줄러 정지를 먼저 봅니다.
- 분포는 정상인데 답이 늦으면 critical section처럼 인터럽트의 시작을 늦추는 것을 의심하고, 인터럽트 함수가 아니라 요청 신호부터 다시 잽니다.
- `configUSE_PREEMPTION`이 0이면 실행 중인 태스크가 CPU를 놓는 시점이 다른 태스크의 지연을 정합니다.
- tick을 빠르게 해서 지연이 줄었다면 전환 요청이 빠지지 않았는지 의심합니다.

다음 편은 [6-04 Semaphore 선택](/blog/embedded/modern-recipes/part6-04-semaphore-usage)입니다. 이 글의 `rx_sem`에 인터럽트가 두 번 겹쳐 오면 한 번은 사라질 수 있습니다. 횟수를 잃지 않으려면 무엇을 써야 하는지 다룹니다.

## 직접 돌려 보기

새 폴더에 아래 파일을 두고 실행합니다. `coop.c`와 `tickless.c`는 앞의 접힌 코드에 있습니다.

```bash
git clone --depth 1 -b V11.2.0 https://github.com/FreeRTOS/FreeRTOS-Kernel k
sh run.sh wake.c
```

`stdlib.h`나 `string.h`가 없다는 오류가 나면 C 라이브러리가 빠진 컴파일러입니다. Homebrew의 `arm-none-eabi-gcc`가 그렇습니다. 필요한 함수는 `board.c`에 있으므로 짧은 헤더 두 개로 대신합니다.

```bash
mkdir nolibc
echo '#include <stddef.h>' > nolibc/stdlib.h
echo '#include <stddef.h>
void *memset(void *, int, size_t);
void *memcpy(void *, const void *, size_t);' > nolibc/string.h
sh run.sh wake.c -isystem nolibc
```

위 출력은 arm-none-eabi-gcc 16.2.0으로 얻었습니다. 컴파일러가 다르면 명령어 수가 달라져 칸마다의 횟수는 조금씩 바뀝니다. µs 값도 QEMU의 가상 시간이라 실제 칩의 속도가 아닙니다. 비교할 것은 모양입니다.

<details>
<summary>wake.c</summary>

```c title="wake.c"
/* wake.c: 500 requests per case, 2 to 3 ms apart. The bins count the time from
   the ISR to the task. max: longest of these, late: latest ISR start, in us. */
#include "FreeRTOS.h"
#include "task.h"
#include "semphr.h"

#define REG(a)        (*(volatile uint32_t *)(a))
#define TIMER0(o)     REG(0x40000000u + (o))     /* raises the request */
#define TIMER1(o)     REG(0x40001000u + (o))     /* free-running clock, 25 MHz */
#define NOW()         (~TIMER1(4))               /* it counts down: invert */
#define US            25u
#define BINS          12u

enum { YIELD, NO_YIELD, EQUAL_PRIO, OTHER_IRQ, SCHED_STOP, CRITICAL, CASES };
static const char *const name[CASES] = {
    "yield requested  ", "yield forgotten  ", "equal priority   ",
    "+ other interrupt", "+ scheduler stop ", "+ critical sect. " };
static volatile uint32_t mode, irq_at, late_max;
static SemaphoreHandle_t rx_sem;

static void hold(uint32_t us) { uint32_t t = NOW(); while (NOW() - t < us * US) { } }

void TIMER0_IRQHandler(void) {                   /* the "UART" interrupt */
    BaseType_t woken = pdFALSE;
    irq_at = NOW();
    uint32_t late = TIMER0(8) - TIMER0(4);       /* counts since it expired */
    TIMER0(0) = 0; TIMER0(12) = 1;               /* stop, clear */
    if (late > late_max) late_max = late;
    xSemaphoreGiveFromISR(rx_sem, &woken);
    if (mode != NO_YIELD) portYIELD_FROM_ISR(woken);
}
void TIMER1_IRQHandler(void) { hold(300); }      /* a long, less urgent interrupt */

static void next_request(void) {
    static uint32_t seed = 1;
    seed = seed * 1664525u + 1013904223u;
    TIMER0(8) = (2000u + (seed >> 16) % 1000u) * US;
    TIMER0(0) = 9;                               /* enable, interrupt on */
}

static void task_rx(void *arg) {
    (void)arg;
    TIMER1(8) = 0xFFFFFFFFu; TIMER1(0) = 1;
    REG(0xE000E408) = (6u << 13) | (5u << 5);    /* IRQ 9: 6, IRQ 8: 5 */
    REG(0xE000E100) = 3u << 8;
    pr("0.1 ms bins         0   1   2   3   4   5   6   7   8   9  10 11+  max late\n");
    for (mode = 0; mode < CASES; mode++) {
        uint32_t hist[BINS] = { 0 }, max = 0;
        late_max = 0;
        for (int i = 0; i < 500; i++) {
            next_request();
            xSemaphoreTake(rx_sem, portMAX_DELAY);
            uint32_t waited = NOW() - irq_at, bin = waited / (100u * US);
            hist[bin < BINS ? bin : BINS - 1u]++;
            if (waited > max) max = waited;
        }
        pr("%s", name[mode]);
        for (unsigned b = 0; b < BINS; b++) pr("%4u", (unsigned)hist[b]);
        pr("%5u%5u\n", (unsigned)(max / US), (unsigned)(late_max / US));
    }
    hosted_exit(0);
}

static void peer(void *arg) {                    /* same priority as task_rx */
    (void)arg;
    for (;;) { while (mode == EQUAL_PRIO) { } vTaskDelay(1); }
}
static void low(void *arg) {                     /* 0.3 ms of trouble, then 2.7 ms of work */
    (void)arg;
    for (;;) {
        if (mode == OTHER_IRQ) REG(0xE000E200) = 1u << 9;       /* pend TIMER1_IRQ */
        if (mode == SCHED_STOP) { vTaskSuspendAll(); hold(300); xTaskResumeAll(); }
        if (mode == CRITICAL) { taskENTER_CRITICAL(); hold(300); taskEXIT_CRITICAL(); }
        if (mode < OTHER_IRQ) vTaskDelay(1); else hold(2700);
    }
}
int main(void) {
    rx_sem = xSemaphoreCreateBinary();
    configASSERT(rx_sem);
    configASSERT(xTaskCreate(task_rx, "rx", 512, NULL, 3, NULL) == pdPASS);
    configASSERT(xTaskCreate(peer, "peer", 256, NULL, 3, NULL) == pdPASS);
    configASSERT(xTaskCreate(low, "low", 256, NULL, 1, NULL) == pdPASS);
    vTaskStartScheduler();
    return 0;
}
```

</details>

<details>
<summary>board.c, FreeRTOSConfig.h, board.ld, run.sh</summary>

```c title="board.c"
/* board.c: start-up, UART output and exit for QEMU mps2-an385 */
#include <stdarg.h>
#include <stddef.h>
#include <stdint.h>
#define UART(o) (*(volatile uint32_t *)(0x40004000u + (o)))

static void put(char c) { UART(8) = 1; UART(0) = (uint8_t)c; }
static void num(uint32_t v, int width) {
    char b[10]; int n = 0;
    do b[n++] = (char)('0' + v % 10); while (v /= 10);
    while (width-- > n) put(' ');
    while (n) put(b[--n]);
}
void pr(const char *f, ...) {                 /* %s, %u and %d with a width */
    va_list a; va_start(a, f);
    for (; *f; f++) {
        if (*f != '%') { put(*f); continue; }
        int w = 0;
        while (*++f >= '0' && *f <= '9') w = w * 10 + *f - '0';
        if (*f == 's') for (const char *s = va_arg(a, const char *); *s; s++) put(*s);
        else num(va_arg(a, uint32_t), w);
    }
    va_end(a);
}
void hosted_exit(int code) {                  /* semihosting SYS_EXIT_EXTENDED */
    uint32_t block[2] = { 0x20026, (uint32_t)code };
    register uint32_t r0 __asm("r0") = 0x20;
    register void *r1 __asm("r1") = block;
    __asm volatile("bkpt 0xab" : "+r"(r0) : "r"(r1) : "memory");
    for (;;) { }
}
void *memset(void *d, int c, size_t n) { char *p = d; while (n--) *p++ = (char)c; return d; }
void *memcpy(void *d, const void *s, size_t n) {
    char *p = d; const char *q = s; while (n--) *p++ = *q++; return d;
}
extern uint32_t _stack[], _bss[], _ebss[];
extern int main(void);
void SVC_Handler(void); void PendSV_Handler(void); void SysTick_Handler(void);
void reset(void) { for (uint32_t *p = _bss; p < _ebss; p++) *p = 0; main(); hosted_exit(9); }
static void fault(void) { pr("fault\n"); hosted_exit(8); }
void TIMER0_IRQHandler(void) __attribute__((weak, alias("fault")));
void TIMER1_IRQHandler(void) __attribute__((weak, alias("fault")));
__attribute__((section(".vectors"), used)) static void *const vectors[] = {
    _stack, reset, fault, fault, fault, fault, fault, [11] = SVC_Handler,
    [14] = PendSV_Handler, [15] = SysTick_Handler,
    [24] = TIMER0_IRQHandler, [25] = TIMER1_IRQHandler
};
```

```c title="FreeRTOSConfig.h"
#ifndef FREERTOS_CONFIG_H
#define FREERTOS_CONFIG_H
#ifndef configUSE_PREEMPTION
#define configUSE_PREEMPTION                  1
#endif
#define configCPU_CLOCK_HZ                    25000000
#define configTICK_RATE_HZ                    1000
#define configTICK_TYPE_WIDTH_IN_BITS         TICK_TYPE_WIDTH_32_BITS
#define configMAX_PRIORITIES                  8
#define configMINIMAL_STACK_SIZE              256
#define configTOTAL_HEAP_SIZE                 65536
#define configUSE_IDLE_HOOK                   0
#define configUSE_TICK_HOOK                   0
#define configUSE_COUNTING_SEMAPHORES         1
#define INCLUDE_vTaskDelay                    1
#define INCLUDE_vTaskSuspend                  1
#define configKERNEL_INTERRUPT_PRIORITY       (7 << 5)      /* 3 priority bits */
#define configMAX_SYSCALL_INTERRUPT_PRIORITY  (5 << 5)
#define vPortSVCHandler                       SVC_Handler
#define xPortPendSVHandler                    PendSV_Handler
#define xPortSysTickHandler                   SysTick_Handler
extern void pr(const char *, ...); extern void hosted_exit(int);
#define configASSERT(x) \
    do { if (!(x)) { pr("ASSERT %s:%d\n", __FILE__, __LINE__); hosted_exit(7); } } while (0)
#ifdef COUNT_SYSTICK
extern volatile unsigned systick_entries;
#define traceISR_ENTER()                      (systick_entries++)
#endif
#endif
```

```text title="board.ld"
ENTRY(reset)
MEMORY
{
    FLASH (rx)  : ORIGIN = 0x00000000, LENGTH = 4M
    RAM   (rwx) : ORIGIN = 0x20000000, LENGTH = 4M
}
SECTIONS
{
    .text : { KEEP(*(.vectors)) *(.text*) *(.rodata*) } > FLASH
    .data : { *(.data*) } > RAM                  /* QEMU loads it straight into RAM */
    .bss (NOLOAD) : { _bss = .; *(.bss*) *(COMMON) . = ALIGN(4); _ebss = .; } > RAM
    _stack = ORIGIN(RAM) + LENGTH(RAM);
}
```

```bash title="run.sh"
app=$1; shift                                    # sh run.sh wake.c [options]
P=k/portable/GCC/ARM_CM3
arm-none-eabi-gcc -mcpu=cortex-m3 -mthumb -O2 -Wall -ffreestanding -nostdlib \
  "$@" -I. -Ik/include -I$P -T board.ld board.c "$app" k/tasks.c k/queue.c k/list.c \
  k/portable/MemMang/heap_4.c $P/port.c -lgcc -o app.elf &&
qemu-system-arm -M mps2-an385 -display none -serial stdio -monitor none \
  -semihosting -icount shift=5 -kernel app.elf
```

</details>

## 관련 항목

- [6-02: Task 설계 패턴](/blog/embedded/modern-recipes/part6-02-task-design): 깨어난 뒤에도 늦는다면 태스크를 나눈 방식과 버스 대기를 봅니다.
- [6-09: ISR-Safe API](/blog/embedded/modern-recipes/part6-09-isr-api): 인터럽트에서 부를 수 있는 함수를 고릅니다.
- [PRTOS 2-03: Scheduler 알고리즘 구현](/blog/embedded/rtos/practical-internals/part2-03-scheduler-algorithm): 커널이 다음 태스크를 고르는 코드를 읽습니다.
