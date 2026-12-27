---
title: "Scheduler 알고리즘 구현 추적 — Next-Task Selection 로직"
slug: "embedded/rtos/practical-internals/part2-03-scheduler-algorithm"
date: 2026-05-05T09:13:00
description: "우선순위가 같은 task 둘이 CPU를 반씩 쓰지 않고 85%와 10%로 갈릴 수 있습니다. FreeRTOS가 다음 task를 고르는 코드를 따라가 원인을 찾고, 커널 코드를 PC에서 돌려 타이머 인터럽트의 위치, 양보, time slicing이 몫을 어떻게 바꾸는지 확인합니다."
series: "Practical RTOS Internals"
seriesOrder: 13
tags: [scheduler, next-task, pxcurrenttcb, clz]
draft: false
topics: ["embedded", "embedded/rtos"]
---

## 한 줄 요약

> **FreeRTOS는 task를 고를 때마다 같은 우선순위의 다음 차례로 넘어갑니다.** 나눠 주는 것은 차례이지 시간이 아닙니다. 급한 task가 끼어들었다 나가도 차례가 넘어가므로, 우선순위가 같아도 CPU를 반씩 쓴다고 볼 수 없습니다.

## 어떤 문제를 푸는가

화면을 그리는 `draw`와 데이터를 압축하는 `pack`이 있습니다. 둘 다 쉬지 않고 계산하므로 우선순위를 똑같이 2로 주었습니다. 반씩 쓸 것으로 기대했습니다. 여기에 우선순위 4인 `ctrl`이 더해집니다. 1 ms마다 타이머 인터럽트가 깨우고, 매번 tick의 5%만 일하고 잠듭니다. tick도 1 ms입니다.

남은 95%를 반으로 나누면 47.5%씩입니다. 그런데 커널이 고르는 코드를 PC에서 부르고 시간만 흉내 내어 몫을 세면 이렇게 나옵니다. 보드에서 잰 값은 아닙니다.

```text
timer 10% after each tick        draw  85.0%  pack  10.0%  ctrl  5.0%
timer 90% after each tick        draw   5.0%  pack  90.0%  ctrl  5.0%
```

첫 줄은 타이머 인터럽트가 tick보다 10% 늦게 오는 경우, 둘째 줄은 90% 늦게 오는 경우입니다. 우선순위도 하는 일도 같은데 한쪽이 거의 못 돕니다. **커널은 다음 task를 어떻게 고르기에 이런 일이 생길까요?** FreeRTOS **V11.2.0**의 단일 코어 구성으로 따라가 봅니다.

## 고르는 일은 한 함수가 합니다

전환을 요청하는 곳은 여럿입니다.

| 언제 | 요청하는 코드 |
|---|---|
| tick 인터럽트 | `xTaskIncrementTick()`이 `pdTRUE`를 돌려줌 |
| task가 양보 | `taskYIELD()` |
| task가 잠듦 | `vTaskDelay()` 같은 함수가 안에서 양보를 요청 |
| 인터럽트가 급한 task를 깨움 | `portYIELD_FROM_ISR(pdTRUE)` |
| 멈춘 스케줄러를 다시 켬 | `xTaskResumeAll()`이 미뤄 둔 요청을 처리 |

Cortex-M에서는 모두 PendSV라는 가장 낮은 우선순위의 예외를 예약합니다. PendSV는 레지스터를 저장하고 `vTaskSwitchContext()`를 부른 뒤 새 task의 레지스터를 꺼냅니다. 고르는 일은 이 함수가 하고, 레지스터는 [2-04](/blog/embedded/rtos/practical-internals/part2-04-context-switch)에서 다룹니다. 뼈대만 남기면 다음과 같습니다([`tasks.c` L5109](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L5109)).

```c
void vTaskSwitchContext( void )
{
    if( uxSchedulerSuspended != 0U )
    {
        xYieldPendings[ 0 ] = pdTRUE;        /* only remember the request */
    }
    else
    {
        xYieldPendings[ 0 ] = pdFALSE;
        traceTASK_SWITCHED_OUT();
        taskCHECK_FOR_STACK_OVERFLOW();      /* checks the task that is leaving */
        taskSELECT_HIGHEST_PRIORITY_TASK();  /* writes pxCurrentTCB */
        traceTASK_SWITCHED_IN();
    }
}
```

이 함수는 **왜 불렸는지 받지 않습니다.** 인자가 없습니다. tick 때문인지, 양보 때문인지, 급한 task가 잠들어서인지 구분하지 않고 매번 똑같이 고릅니다. 앞의 85%와 10%는 여기서 나옵니다.

## 두 단계로 고릅니다

첫 단계는 비어 있지 않은 가장 높은 우선순위를 찾는 것입니다. Cortex-M3 이상의 포트는 우선순위마다 한 bit를 두고, 앞의 0을 세는 `clz` 명령으로 바로 찾습니다. 자세한 것은 [2-01](/blog/embedded/rtos/practical-internals/part2-01-ready-list)에 있습니다. 0번에는 잠들지 않는 idle task가 있어서 반드시 하나는 찾습니다.

둘째 단계는 그 우선순위의 list에서 task 하나를 집는 것입니다. list마다 `pxIndex`라는 표시가 있고, [`listGET_OWNER_OF_NEXT_ENTRY`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/list.h#L286-L297)가 이렇게 씁니다.

```c
pxIndex = pxIndex->pxNext;                   /* always move first */
if( pxIndex == &xListEnd )
    pxIndex = xListEnd.pxNext;               /* skip the end marker */
pxCurrentTCB = pxIndex->pvOwner;
```

**먼저 한 칸 옮기고 집습니다.** 방금 돌던 task가 할 일이 남았는지는 보지 않습니다. 우선순위 2의 list에 `draw`와 `pack`이 있으면, 이 list에서 고를 때마다 상대로 넘어갑니다.

## 85%와 10%가 되는 과정

세 tick 동안 전환을 모두 찍었습니다. `0.10`은 tick 0에서 10% 지난 시점입니다.

```text
  0.00  tick             -> pack
  0.10  timer interrupt  -> ctrl
  0.15  ctrl waits       -> draw
  1.00  tick             -> pack
  1.10  timer interrupt  -> ctrl
  1.15  ctrl waits       -> draw
```

1. tick이 오면 같은 우선순위에 task가 둘이므로 차례를 넘깁니다. `pack`이 됩니다.
2. 10% 뒤 `ctrl`이 끼어듭니다.
3. `ctrl`이 잠들면 다시 고릅니다. **`pack`으로 돌아가지 않고 `draw`로 넘어갑니다.**
4. `draw`가 다음 tick까지 85%를 씁니다. 다음 tick에 다시 `pack` 차례가 됩니다.

한 tick에 세 번 고르지만, 하나는 우선순위 4의 `ctrl`입니다. 우선순위 2의 list에서 고른 것은 두 번이라 차례가 두 번 넘어가 제자리로 돌아오고, 매 tick이 같은 모양으로 시작합니다. `pack`은 늘 짧은 앞 토막을, `draw`는 늘 뒤 토막을 받습니다.

![세 tick 동안의 실행 순서. 타이머 인터럽트가 tick의 10% 지점이면 pack이 10, draw가 85를 쓰고, 90% 지점이면 pack이 90, draw가 5를 쓴다](/images/blog/rtos/diagrams/part2-03-uneven-slices.svg)

누가 앞 토막을 받는지는 처음의 차례로 정해집니다. 부팅 순서가 바뀌면 `draw`가 10%가 될 수도 있습니다. 코드를 고치지 않았는데 화면이 갑자기 느려지는 증상은 이렇게도 생깁니다.

## 조건을 바꿔 보기

1000 tick씩 돌린 몫입니다. 고르는 코드는 커널의 것이고, task가 쓴 시간은 tick을 100칸으로 나눠 센 값입니다.

| 조건 | time slicing 1: `draw` / `pack` | time slicing 0: `draw` / `pack` |
|---|---:|---:|
| 타이머 인터럽트 없음 | 50.0 / 50.0 | 0.0 / 100.0 |
| tick의 10% 지점 | 85.0 / 10.0 | 47.5 / 47.5 |
| tick의 50% 지점 | 45.0 / 50.0 | 47.5 / 47.5 |
| tick의 90% 지점 | 5.0 / 90.0 | 47.5 / 47.5 |
| tick마다 두 번 (10%, 60% 지점) | 45.0 / 45.0 | 45.0 / 45.0 |
| 타이머 주기가 0.97 tick | 47.3 / 47.5 | 47.5 / 47.4 |
| 타이머 없이 `draw`가 tick의 10%만 쓰고 양보 | 10.0 / 90.0 | 0.0 / 100.0 |

세 가지를 읽을 수 있습니다.

**같은 모양이 되풀이되고, 그때마다 차례가 제자리로 돌아올 때 기웁니다.** task가 둘이면 한 주기에 차례가 짝수 번 넘어갈 때입니다. tick마다 타이머가 한 번이면 두 번 넘어가서 기울고, 두 번이면 세 번 넘어가서 다음 tick에는 자리가 바뀌어 고르게 됩니다. 주기가 0.97 tick이면 끼어드는 자리가 계속 밀려 긴 시간으로는 고르지만, 짧은 구간에서는 기웁니다. 같은 클록에서 만든 1 kHz tick과 1 kHz 타이머는 기우는 쪽에 드는 흔한 조합입니다.

**time slicing을 꺼도 해결이 아닙니다.** `configUSE_TIME_SLICING`을 0으로 두면 tick이 차례를 넘기지 않습니다. [1-03의 실험](/blog/embedded/rtos/practical-internals/part1-03-scheduling-algorithms#숫자가-같으면-tick마다-번갈아-돕니다)에서 한쪽이 끝까지 CPU를 가진 구성입니다. `ctrl`이 매 tick 한 번 넘겨 주는 동안은 정확히 반씩이지만, 타이머가 멈추면 한쪽이 전부 가집니다. 누구도 차례를 넘겨 주지 않기 때문입니다.

**양보는 남은 시간을 통째로 내놓는 일입니다.** `draw`가 10%만 쓰고 `taskYIELD()`를 부르면 `pack`이 나머지 90%를 씁니다. 다음 tick에 `draw`가 새 토막을 받아 또 10%만 씁니다. 실제로 task를 돌려도 같은 방향입니다. FreeRTOS POSIX 포트에서 `draw`만 계산 한 묶음마다 양보하게 하고 3초씩 세 번 쟀습니다. 양보하지 않으면 49.7~50.0%, 양보하면 17.9~18.2%였습니다. 다른 작업이 함께 도는 PC에서 잰 값이니 비율의 방향만 봅니다.

## 그러면 어떻게 정할까

같은 우선순위는 **몫이 얼마가 되든 괜찮은 task끼리** 씁니다. 마감이 있다면 숫자를 나눕니다. `draw`가 8 tick어치 일을 끝내는 데 걸린 시간입니다(time slicing 1).

| 타이머 위치 | `draw`도 우선순위 2 | `draw`를 3으로 |
|---|---:|---:|
| 10% | 79.1 tick | 8.4 tick |
| 50% | 17.9 tick | 8.4 tick |
| 90% | 160.0 tick | 8.4 tick |

3으로 올리면 `ctrl`에게 밀리는 시간만 더해지고 타이머 위치와 상관이 없습니다. 10% 줄이 앞의 85%와 다르게 느린 것은 이번에는 `draw`가 앞 토막을 받았기 때문입니다.

대신 조건이 하나 붙습니다. **올린 task는 일을 마치면 잠들어야 합니다.** 쉬지 않는 `draw`를 3으로 올리면 `pack`은 한 번도 돌지 못합니다. 둘 다 쉬지 않는 일이고 비율이 중요하다면, task 하나로 합쳐 `draw` 한 조각과 `pack` 한 조각을 번갈아 부릅니다. 비율을 커널이 아니라 코드가 정하게 됩니다.

| 상황 | 할 일 |
|---|---|
| 한쪽에 마감이 있음 | 그쪽 우선순위를 높이고, 일이 끝나면 잠들게 함 |
| 둘 다 마감 없음, 비율도 상관없음 | 같은 우선순위로 둠 |
| 둘 다 쉬지 않고 비율이 중요함 | task 하나로 합쳐 번갈아 부름 |
| `taskYIELD()`로 몫을 맞추고 있음 | 양보를 빼고 위에서 고름 |

보드에서 몫이 의심되면 추측하지 말고 잽니다. `configGENERATE_RUN_TIME_STATS`를 켜면 task마다 쓴 시간이 쌓입니다. 켜는 법은 [2-11](/blog/embedded/rtos/practical-internals/part2-11-tracing-observability)에 있습니다. 몫이 타이머 위치에 따라 달라지면 이 글의 문제입니다.

## 전환 순서를 직접 기록하기

몫이 아니라 순서가 궁금하면 `traceTASK_SWITCHED_IN()`을 채웁니다. 새 task를 고른 직후에 불리는 빈 매크로라서, `FreeRTOSConfig.h`에서 정의하면 커널 안에 들어갑니다.

```c title="trace.h"
extern void trace_in(const char *name);
#define traceTASK_SWITCHED_IN() trace_in(pxCurrentTCB->pcTaskName)
```

QEMU의 Cortex-M3에서 task 이름과 tick을 기록한 예입니다. `A`와 `B`는 우선순위 2로 1 tick씩 일하고 양보합니다. `HI`(3)는 3 tick 자고 1 tick 일한 뒤 semaphore를 기다리고, `IRQ`(4)는 7 tick 뒤 인터럽트를 일으켜 그 semaphore를 give합니다. `Tmr`는 커널의 timer task입니다.

```text
0:Tmr 0:IRQ 0:HI 0:A 1:B 2:A 2:B 2:A 3:HI 4:B 5:A 5:B 5:A 6:B 7:IRQ 7:HI
```

tick 2를 봅니다. `A`, `B`, `A`로 한 tick 안에 여러 번 넘어갔습니다. tick이 넘긴 차례와 `taskYIELD()`가 넘긴 차례가 겹친 것입니다. tick 4에서는 `HI`가 잠들자 끼어들기 전에 돌던 `A`가 아니라 `B`가 됐습니다. 앞에서 본 규칙 그대로입니다. 이 기록을 만든 task 코드는 싣지 않았습니다. 똑같이 재현하기보다 기록을 읽는 예로 봅니다. FreeRTOS V11.2.0 `ARM_CM3`, arm-none-eabi-gcc 16.2.0 `-O2`, QEMU 11.1.3 `mps2-an385 -icount shift=5`에서 얻었습니다.

## 자주 하는 실수

> ⚠️ 스케줄러가 멈춘 동안 잠드는 함수를 부름

`vTaskSuspendAll()` 뒤에는 고르지 않고 요청만 적어 둡니다. 그 안에서 시간을 정해 기다리는 `xQueueSend()` 등을 부르면 `configASSERT`에 걸립니다. 인터럽트는 계속 들어옵니다.

> ⚠️ critical section 안에서 양보하면 바로 바뀐다고 생각함

Cortex-M3 포트에서 PendSV는 예약되지만 BASEPRI에 막혀 기다립니다. 가장 바깥 `taskEXIT_CRITICAL()`에서 바뀝니다. 이 구간은 [3-01](/blog/embedded/rtos/practical-internals/part3-01-critical-section)에서 다룹니다.

> ⚠️ 스택이 넘친 자리에서 검사가 걸린다고 생각함

`configCHECK_FOR_STACK_OVERFLOW`를 켜면 위 함수가 **나가는** task를 검사합니다. 넘친 순간이 아니라 그 뒤 전환될 때 알게 되므로, 멈춘 위치가 아니라 그 task의 코드를 봅니다.

> ⚠️ 인터럽트에서 `pxCurrentTCB`를 직접 바꿈

PendSV는 이 포인터가 가리키는 TCB(Task Control Block)에 나가는 task의 스택 위치를 저장합니다. 미리 바꾸면 남의 TCB에 저장됩니다. 이름이 `FromISR`로 끝나는 함수로 깨웁니다.

## 정리

- 고르는 함수는 불린 이유를 모릅니다. 가장 높은 우선순위를 찾고, 그 list에서 다음 차례를 집습니다.
- 급한 task가 나간 뒤 하던 task로 돌아오지 않습니다. 같은 우선순위가 또 있으면 차례가 넘어갑니다.
- 그래서 같은 우선순위의 몫은 인터럽트의 위치와 양보에 따라 달라집니다. 마감이 있는 일은 우선순위를 나눕니다.

여기까지는 코어가 하나일 때입니다. 코어가 여럿이면 지금 도는 task를 `pxCurrentTCBs[]`에 코어마다 따로 적습니다. 고르는 일도 코어마다 하고, 이미 다른 코어에서 도는 task는 건너뜁니다. [4-07](/blog/embedded/rtos/practical-internals/part4-07-smp-rtos)에서 봅니다. 선점을 끈 구성은 [1-04](/blog/embedded/rtos/practical-internals/part1-04-preemption)에 있습니다.

다음 편은 **context switch**입니다. 고른 task로 레지스터를 바꾸는 단계를 따라갑니다.

## 직접 돌려 보기

`share.c`는 `tasks.c`를 통째로 포함해 커널의 고르는 코드를 그대로 부릅니다. 인터럽트와 task가 쓰는 시간만 반복문이 흉내 냅니다. 보드와 다른 점이 하나 있습니다. tick과 타이머가 같은 순간에 오면 `share.c`는 요청마다 한 번씩 두 번 고르지만, Cortex-M에서는 두 요청이 PendSV 하나로 합쳐져 한 번만 고릅니다. 그래서 0% 지점은 표에 넣지 않았습니다. [2-01](/blog/embedded/rtos/practical-internals/part2-01-ready-list#재현-커널을-pc에서-돌리기)의 `FreeRTOSConfig.h`와 `FreeRTOS-Kernel` 폴더를 같은 자리에 두고 빌드합니다.

```bash
for t in 1 0; do
  clang -std=c11 -DconfigUSE_TIME_SLICING=$t -DINCLUDE_vTaskPrioritySet=1 \
      -I. -IFreeRTOS-Kernel/include -IFreeRTOS-Kernel \
      share.c FreeRTOS-Kernel/list.c -o share$t && ./share$t
done
```

<details>
<summary>share.c: 조건을 바꿔 가며 몫을 세기</summary>

```c title="share.c"
#include <stdio.h>
#include <stdlib.h>
#include "tasks.c"                        /* the kernel itself: static lists are visible */

void *pvPortMalloc(size_t n) { return calloc(1, n); }
void vPortFree(void *p) { free(p); }
StackType_t *pxPortInitialiseStack(StackType_t *top, TaskFunction_t f, void *arg)
{ (void)f; (void)arg; return top; }
BaseType_t xPortStartScheduler(void) { return pdTRUE; }
void vPortEndScheduler(void) { }
static void body(void *arg) { (void)arg; }
void request_switch(void) { vTaskSwitchContext(); }        /* what PendSV calls */

enum { TICK = 100, CTRL_WORK = 5 };       /* one tick is 100 steps */
static TaskHandle_t ctrl, draw, pack;
static unsigned used_ctrl, used_draw, used_pack;
static int log_on;

static void note(unsigned now, const char *why)
{
    if (log_on) printf("  %u.%02u  %-16s -> %s\n", now / TICK, now % TICK, why,
                       pxCurrentTCB->pcTaskName);
}

/* The timer interrupt comes at step irq_at and then every irq_every steps.
   draw calls taskYIELD() after draw_yields steps, or never if 0.
   Stops after `steps`, or when draw has run for draw_needs steps. */
static unsigned run(unsigned irq_at, unsigned irq_every, unsigned draw_yields,
                    unsigned steps, unsigned draw_needs)
{
    unsigned now, ctrl_left = 0, in_a_row = 0;
    used_ctrl = used_draw = used_pack = 0;
    for (now = 0; now < steps && used_draw < draw_needs; now++) {
        if (now % TICK == 0 && xTaskIncrementTick()) { request_switch(); note(now, "tick"); }
        if (irq_every && now >= irq_at && (now - irq_at) % irq_every == 0) {
            ctrl_left = CTRL_WORK;
            if (xTaskResumeFromISR(ctrl)) { request_switch(); note(now, "timer interrupt"); }
        }
        if (pxCurrentTCB == ctrl) {       /* the current task runs for one step */
            used_ctrl++;
            if (--ctrl_left == 0) { vTaskSuspend(NULL); note(now + 1, "ctrl waits"); }
        } else if (pxCurrentTCB == draw) {
            used_draw++;
            if (draw_yields && ++in_a_row == draw_yields) { in_a_row = 0; taskYIELD(); }
        } else {
            used_pack++;
        }
    }
    return now;
}
static void share(const char *name, unsigned irq_at, unsigned irq_every, unsigned draw_yields)
{
    double n = run(irq_at, irq_every, draw_yields, 100000, -1u) / 100.0;
    printf("%-32s draw %5.1f%%  pack %5.1f%%  ctrl %4.1f%%\n", name,
           used_draw / n, used_pack / n, used_ctrl / n);
}

int main(void)
{
    xTaskCreate(body, "draw", 128, NULL, 2, &draw);
    xTaskCreate(body, "pack", 128, NULL, 2, &pack);
    xTaskCreate(body, "ctrl", 128, NULL, 4, &ctrl);
    vTaskStartScheduler();
    vTaskSuspend(NULL);                   /* ctrl waits for its first interrupt */

    printf("time slicing %d\n", configUSE_TIME_SLICING);
    log_on = 1; run(10, TICK, 0, 300, -1u); log_on = 0;
    share("no timer interrupt",           0,  0,    0);
    share("timer 10% after each tick",    10, TICK, 0);
    share("timer 50% after each tick",    50, TICK, 0);
    share("timer 90% after each tick",    90, TICK, 0);
    share("timer twice per tick",         10, TICK / 2, 0);
    share("timer drifts (0.97 tick)",     10, 97,   0);
    share("draw yields after 10%",        0,  0,    10);

    for (int p = 2; p <= 3; p++) {
        vTaskPrioritySet(draw, p);
        for (unsigned at = 10; at <= 90; at += 40)
            printf("draw priority %d, timer at %u%%: 8 ticks of drawing take %.1f ticks\n",
                   p, at, run(at, TICK, 0, 100000, 800) / 100.0);
    }
}
```

</details>

양보 실험은 task를 실제로 돌립니다. [1-06의 `build.sh`](/blog/embedded/rtos/practical-internals/part1-06-sync-basics#직접-돌려-보기)와 [3-07의 `FreeRTOSConfig.h`](/blog/embedded/rtos/practical-internals/part3-07-queue-impl#직접-돌려-보기)를 **다른 폴더**에 두고 `sh build.sh yield-share.c -o yield-share && ./yield-share`로 돌립니다.

<details>
<summary>yield-share.c: 양보하는 task의 몫 재기</summary>

```c title="yield-share.c"
#include <stdio.h>
#include <stdlib.h>
#include "FreeRTOS.h"
#include "task.h"

static volatile unsigned long work[2];
static volatile int yields;

static void unit(void) { for (volatile int i = 0; i < 100000; i++) {} }

static void draw(void *arg) { (void)arg; for (;;) { unit(); work[0]++; if (yields) taskYIELD(); } }
static void pack(void *arg) { (void)arg; for (;;) { unit(); work[1]++; } }

static void control(void *arg)
{
    (void)arg;
    for (int round = 0; round < 3; round++)
        for (yields = 0; yields <= 1; yields++) {
            work[0] = work[1] = 0;
            vTaskDelay(pdMS_TO_TICKS(3000));
            unsigned long d = work[0], p = work[1];
            printf("draw yields %d: draw %4.1f%%  pack %4.1f%%\n", yields,
                   100.0 * d / (d + p), 100.0 * p / (d + p));
        }
    exit(0);
}
int main(void)
{
    xTaskCreate(control, "control", configMINIMAL_STACK_SIZE, NULL, 3, NULL);
    xTaskCreate(draw, "draw", configMINIMAL_STACK_SIZE, NULL, 2, NULL);
    xTaskCreate(pack, "pack", configMINIMAL_STACK_SIZE, NULL, 2, NULL);
    vTaskStartScheduler();
}
```

</details>

## 근거 자료

- FreeRTOS V11.2.0 [`tasks.c`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c): 고르는 매크로(L194-L208), tick이 차례를 넘기는 조건(L4861-L4872), `vTaskSwitchContext()`(L5109)
- 같은 버전 [`list.h`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/list.h#L286-L297): `pxIndex`를 옮기고 집는 순서
- 같은 버전 [`ARM_CM3/port.c`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM3/port.c#L443-L452): critical section이 끝날 때 BASEPRI를 되돌리는 코드

## 관련 항목

- [2-01: Ready List 자료구조](/blog/embedded/rtos/practical-internals/part2-01-ready-list) — 첫 단계인 가장 높은 우선순위 찾기와 그 비용
- [2-02: Blocked List 자료구조](/blog/embedded/rtos/practical-internals/part2-02-blocked-list) — 잠든 task가 ready list로 돌아오는 길
- [1-03: 스케줄링 알고리즘](/blog/embedded/rtos/practical-internals/part1-03-scheduling-algorithms) — 우선순위 숫자를 주기로 정하고 마감을 계산하는 법
- [2-04: Context Switch 원리](/blog/embedded/rtos/practical-internals/part2-04-context-switch) — 다음 편. 고른 뒤 레지스터를 바꾸는 단계
