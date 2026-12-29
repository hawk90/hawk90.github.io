---
title: "Semaphore 내부 구현 추적 — Counter·Wait List·ISR-Safe Variant"
slug: "embedded/rtos/practical-internals/part3-02-semaphore-impl"
date: 2026-05-06T09:23:00
description: "count를 확인하고 잠드는 함수를 직접 만들었더니 가끔 깨어나지 않습니다. 확인과 잠들기 사이에 온 신호를 FreeRTOS semaphore가 어떻게 지키는지, 커널의 take 다섯 곳에 give를 끼워 넣어 확인합니다."
series: "Practical RTOS Internals"
seriesOrder: 23
tags: [semaphore, wait-list, counter, queue, isr-safe]
draft: false
topics: ["embedded", "embedded/rtos"]
---

## 한 줄 요약

> **"없음을 확인했다"와 "잠들었다" 사이에 신호가 올 수 있습니다.** FreeRTOS의 take는 큐를 잠그고, count를 한 번 더 보고, 줄을 선 다음, 잠금을 풀면서 그사이 온 신호를 처리합니다. 이 순서에서 하나라도 빼면 가끔 깨어나지 않는 task가 생깁니다.

## 어떤 문제를 푸는가

semaphore 없이 간단히 만들어 보기로 했습니다. 인터럽트가 횟수를 올리고 task를 깨웁니다. task는 횟수가 0이면 잠듭니다.

```c
/* interrupt */
events++;
xTaskResumeFromISR(own);

/* task */
while (events == 0)
    vTaskSuspend(NULL);
```

책상에서는 하루 종일 잘 됩니다. 현장에서는 며칠에 한 번 task가 **깨어나지 않습니다.** 디버거로 보면 `events`는 1입니다. 할 일이 있는데 자고 있습니다. 다음 인터럽트가 오면 그제야 깨어나고, 한 번만 오는 신호였다면 영영 잡니다.

task가 `events == 0`을 확인하고 아직 `vTaskSuspend()`를 부르기 전에 인터럽트가 왔기 때문입니다. 그 순간 task는 아직 깨어 있으므로 깨우는 함수는 할 일이 없어 그냥 끝납니다. 그다음 task가 잠듭니다. 깨워 줄 신호는 이미 지나갔습니다. FreeRTOS 헤더도 이 함수를 인터럽트와 맞추는 데 쓰지 말라고 경고합니다([`task.h` L1312-L1315](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/task.h#L1312-L1315)).

이렇게 신호를 잃는 것을 lost wakeup이라고 합니다. semaphore는 신호의 개수(count)를 세는 도구입니다. **give**가 하나 올리고 **take**가 하나 가져가며, 0이면 take를 부른 task가 잠듭니다. 똑같이 "확인하고 잠드는" 일을 하는데 왜 신호를 잃지 않을까요? [1-07](/blog/embedded/rtos/practical-internals/part1-07-semaphore)에서 semaphore를 언제 쓰는지 봤으니, 이 글은 그 안을 따라갑니다. 코어가 하나인 FreeRTOS V11.2.0이고, 줄 번호는 따로 적지 않으면 [`queue.c`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/queue.c)입니다.

## Semaphore와 Queue의 연결

semaphore 전용 구조체는 없습니다. **길이가 최대 count이고 항목 크기가 0인 큐**입니다. `semphr.h`의 함수는 대부분 큐 함수를 부르는 매크로입니다.

| 부르는 것 | 실제로 실행되는 것 |
| --- | --- |
| `xSemaphoreCreateBinary()` | `xQueueGenericCreate()`, 길이 1, 항목 크기 0 |
| `xSemaphoreTake()` | `xQueueSemaphoreTake()` |
| `xSemaphoreGive()` | `xQueueGenericSend()`, 기다리는 시간 0 |
| `xSemaphoreGiveFromISR()` | `xQueueGiveFromISR()` |

이 글에 나오는 필드는 셋입니다.

- `uxMessagesWaiting`: 지금의 count입니다.
- `xTasksWaitingToReceive`: take하려고 기다리는 task의 줄입니다. 우선순위가 높은 task가 앞에 섭니다.
- `cTxLock`: 큐가 잠긴 동안 온 give의 수입니다. 잠겨 있지 않으면 -1, 잠그기만 했으면 0입니다. 깨울 task보다 많이 셀 필요가 없어 task 수에서 멈춥니다(L277-L285).

## Take — 즉시 성공과 Block 경로

`xQueueSemaphoreTake()`(L1655)는 전체가 반복문입니다. count가 있으면 바로 가져가고 끝납니다. 없을 때의 길이 이 글의 주제입니다.

| 순서 | 하는 일 | 줄 |
| ---: | --- | --- |
| 1 | critical section에서 count를 봅니다. 있으면 1 줄이고 끝. 없고 기다릴 시간도 0이면 실패하고 끝 | L1684-L1767 |
| 2 | critical section을 나와 스케줄러를 멈추고 큐를 잠급니다 | L1771-L1772 |
| 3 | 시간이 남았는지, **아직도 count가 0인지** 다시 봅니다 | L1775-L1781 |
| 4 | 줄을 섭니다. ready list에서도 빠집니다 | L1802 |
| 5 | 큐의 잠금을 풉니다. 잠긴 동안 온 give가 있으면 여기서 깨웁니다 | L1803 |
| 6 | 스케줄러를 다시 움직입니다. 다른 task로 넘어가고, 깨어나면 1로 돌아갑니다 | L1805 |

처음부터 끝까지 인터럽트를 막으면 간단할 텐데 그러지 않는 이유가 있습니다. 줄을 서는 일은 목록을 훑어 자기 자리를 찾는 일이라 기다리는 task가 많을수록 오래 걸립니다. 그동안 인터럽트를 막으면 상관없는 인터럽트까지 늦어집니다. 그래서 커널은 count 확인, 잠그기, 재확인, 잠금 풀기를 저마다 **짧은 critical section**으로 나누고, 줄을 서는 4번은 **인터럽트를 연 채** 진행합니다.

대신 두 가지로 막습니다. 다른 task는 스케줄러가 멈춰 있어 끼어들지 못합니다. 인터럽트는 들어올 수 있지만, 큐가 잠겨 있으면 count만 올리고 **기다리는 줄은 건드리지 않습니다**. `cTxLock`에 "하나 넣었으니 나중에 깨워 달라"고 적고 나갑니다(L1486). task가 줄을 고치는 도중에 인터럽트가 같은 줄을 고치면 목록이 망가지기 때문입니다.

## 다섯 곳에 신호를 끼워 넣어 봅니다

이 순서가 정말 빈틈이 없는지 확인했습니다. `queue.c`를 그대로 `#include`하고 그 안에서 부르는 함수 넷만 매크로로 감싸, take가 진행되는 동안 정한 자리에서 `xSemaphoreGiveFromISR()`을 한 번 부릅니다. 실제 인터럽트라면 며칠을 기다려야 맞는 자리입니다.

![take의 여섯 단계 사이 다섯 곳에 인터럽트의 give가 들어온다. count 확인 뒤와 큐를 잠근 뒤에 온 것은 재확인이 늘어난 count를 보고, 재확인 뒤와 줄을 선 뒤에 온 것은 잠금을 풀면서 깨우고, 잠금을 푼 뒤에 온 것은 ISR이 직접 깨운다](/images/blog/rtos/diagrams/part3-02-give-in-the-gap.svg)

PC에서 FreeRTOS의 POSIX 포트로 돌린 출력입니다. `count`, `tx`(`cTxLock`), `waiting`(줄 선 task 수)은 give 직후의 값입니다. take는 최대 100 tick을 기다립니다.

```text
step 0  count=0 tx= 0 waiting=0  ->  take=0 after 100 ticks
step 1  count=1 tx=-1 waiting=0  ->  take=1 after   0 ticks
step 2  count=1 tx= 1 waiting=0  ->  take=1 after   0 ticks
step 3  count=1 tx= 1 waiting=0  ->  take=1 after   0 ticks
step 4  count=1 tx= 1 waiting=1  ->  take=1 after   0 ticks
step 5  count=1 tx=-1 waiting=0  ->  take=1 after   0 ticks
```

`step 0`은 아무도 give하지 않은 경우로, 100 tick을 다 기다리고 실패합니다. 나머지는 어디에 끼워 넣어도 바로 성공했습니다. 구해 주는 방법은 자리마다 다릅니다.

- **①과 ②.** 아직 줄을 서지 않았으므로 깨울 사람도 없습니다. 3번의 재확인이 늘어난 count를 보고 처음으로 돌아갑니다. 처음의 코드에 없던 단계입니다.
- **③.** 재확인도 끝난 뒤라 가장 위험한 자리입니다. `waiting`이 0이라 인터럽트가 직접 깨우려 했다면 헛일이었습니다. `tx`가 1로 남았고, 줄을 선 **다음에** 잠금을 풀면서 그것을 보고 깨웁니다.
- **④.** 줄은 섰지만 큐가 잠겨 있어 ③과 똑같이 처리됩니다. 줄에 한 명이 있는데도 인터럽트가 건드리지 않은 것이 보입니다.
- **⑤.** 잠금이 풀렸으므로(`tx`가 -1) 인터럽트가 줄에서 직접 뺐습니다. 스케줄러가 멈춰 있어 ready list 대신 `xPendingReadyList`에 잠시 두고, 스케줄러를 다시 움직일 때 옮깁니다.

5번이 4번보다 뒤에 있다는 순서가 핵심입니다. 먼저 잠금을 풀고 줄을 섰다면 그 사이가 다시 빈틈이 됩니다.

직접 만든 코드도 같은 프로그램에서 돌렸습니다.

```text
own wait, give after sleep  events=1  woke
own wait, give in the gap   events=1  still asleep
```

잠든 뒤에 온 신호로는 깨어났고, 틈에 온 신호로는 100 tick이 지나도 자고 있습니다. 현장에서 본 모습 그대로입니다.

## 직접 만든 대기를 고치려면

커널의 순서를 흉내 내지 않습니다. **신호가 먼저 와도 기억하는 것**으로 기다리면 됩니다. semaphore가 그렇고, 받는 task가 하나라면 task notification이 가볍습니다.

```c
/* interrupt */
events++;
vTaskNotifyGiveFromISR(own, &woken);

/* task */
while (events == 0)
    ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
```

틈에 온 알림은 task의 TCB에 남아 있어 `ulTaskNotifyTake()`가 기다리지 않고 나옵니다. 위 프로그램을 `-DFIXED`로 빌드하면 이 코드가 되고, 두 줄 모두 `woke`로 바뀝니다. 인터럽트를 나갈 때 `portYIELD_FROM_ISR(woken)`도 잊지 않습니다.

깨어난 뒤 `events = 0`으로 지우면 문제가 다시 생깁니다. 처리를 마치고 지우기 직전에 온 신호까지 함께 지워집니다. 횟수가 필요하면 변수를 따로 두지 않고 알림의 값을 씁니다. `ulTaskNotifyTake(pdTRUE, …)`는 그동안 쌓인 횟수를 돌려주면서 0으로 만들고, 이 두 가지를 critical section 하나에서 합니다. 인터럽트에서는 `vTaskNotifyGiveFromISR()`만 부르면 됩니다.

```c
uint32_t n = ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
while (n--) handle_event();
```

task가 깨어나기 전에 세 번 알리자 `n`이 3이었고, `handle_event()`도 세 번 불렸습니다.

다음 두 가지는 고친 것처럼 보이지만 아닙니다.

- **기다리는 시간을 짧게 잘라 다시 확인하기.** 멈추지는 않지만 신호가 그만큼 늦게 처리됩니다. 원인도 숨습니다.
- **critical section 안에서 잠들기.** 확인과 잠들기를 한꺼번에 막으려는 생각이지만 FreeRTOS에서는 critical section 안에서 기다리는 함수를 부르면 안 됩니다([3-01](/blog/embedded/rtos/practical-internals/part3-01-critical-section)).

## 깨어난 task가 count를 갖는 것은 아닙니다

give는 count를 올리고 줄의 맨 앞 task를 ready로 옮길 뿐입니다. count는 그 task가 실행되어 1번으로 돌아왔을 때 가져갑니다. 그사이 다른 task가 먼저 take하면 다시 줄을 섭니다. 이 모습은 [3-07](/blog/embedded/rtos/practical-internals/part3-07-queue-impl#깨어났다고-받은-것은-아닙니다)에서 큐로 확인합니다.

모든 RTOS가 이렇지는 않습니다. Zephyr v3.7.0의 `k_sem_give()`는 기다리는 thread가 있으면 count를 올리지 않고 **그 thread에 바로 넘깁니다**([`kernel/sem.c` L96-L113](https://github.com/zephyrproject-rtos/zephyr/blob/v3.7.0/kernel/sem.c#L96-L113)). 빼앗길 일이 없는 대신, 급한 thread가 막 take하려 해도 이미 넘어간 몫은 가져올 수 없습니다. 코드를 옮길 때 "깨어났으니 내 차례"라고 가정했는지 살펴봅니다.

줄을 선 순서도 확인했습니다. 우선순위가 1, 2, 3, 2, 1인 다섯 task를 차례로 재우고, 하나씩 give했습니다. QEMU의 Cortex-M3에서 얻은 결과입니다.

```text
blocked in order L1 M1 H M2 L2 (prio 1 2 3 2 1); acquired in order: H M1 M2 L1 L2 
```

높은 우선순위가 먼저이고, 같으면 먼저 온 순서입니다. 한꺼번에 다섯을 give하면 다섯이 모두 ready가 되므로, 그때부터는 이 줄이 아니라 스케줄러가 순서를 정합니다.

## 멈춘 semaphore 읽기

task가 semaphore에서 자고 있다면 보드를 세우고 네 값을 봅니다. GDB에서 핸들을 펼치는 방법은 [3-07](/blog/embedded/rtos/practical-internals/part3-07-queue-impl#멈춘-큐-읽기)과 같습니다.

| 보이는 값 | 뜻 | 다음에 볼 곳 |
| --- | --- | --- |
| count 0, 줄에 task 있음 | 정상으로 기다림. give가 오지 않음 | give하는 쪽. 인터럽트가 도는지 |
| count 1 이상, 깨어난 task가 ready에 있음 | 깨어났지만 아직 실행되지 못함. 줄에 다른 task가 남아 있을 수 있음 | 더 높은 우선순위의 task가 CPU를 쓰는지 |
| count 1 이상, 줄에 task 있음, 깨어난 task는 없음, 잠금은 -1 | 깨어난 task가 take하기 전에 멈췄거나 지워짐. 아니라면 커널의 순서로는 남지 않는 상태 | `vTaskSuspend()`와 `vTaskDelete()`를 부르는 코드. 그다음 인터럽트 우선순위가 커널 경계보다 급한지([1-05](/blog/embedded/rtos/practical-internals/part1-05-interrupts-rtos)), 메모리가 덮였는지 |
| 잠금이 0 이상 | take나 give 도중에 세운 순간 | 조금 더 돌리고 다시 세움 |
| 자기가 만든 변수는 1인데 task는 suspended | 이 글의 처음 문제 | 확인하고 잠드는 코드 |

셋째 줄은 PC에서 재현됩니다. 두 task를 재우고 한 번 give한 뒤, 깨어난 task를 실행되기 전에 `vTaskSuspend()`로 멈추면 count는 1이고 다른 task는 계속 잡니다. 깨우기는 give 한 번에 한 task뿐이라, 그 task가 가져가지 않은 신호를 다음 task에게 다시 알리지 않습니다. 이런 코드가 없다면 `configASSERT`를 켜고 다시 돌립니다. 우선순위를 잘못 준 인터럽트는 바로 걸립니다.

## 자주 하는 실수

> ⚠️ 기다리는 task가 있는데 semaphore를 지움

`vSemaphoreDelete()`는 줄 선 task를 깨우지 않고 메모리만 해제합니다. 그 task는 해제된 메모리에 줄을 서 있게 됩니다. 기다리는 task가 있는지 [`vQueueDelete()`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/queue.c)는 확인하지 않습니다. 쓰는 task를 먼저 모두 내보내고 지웁니다.

> ⚠️ give가 실패한 것을 보지 않음

count가 최댓값이면 give는 실패하고 count는 그대로입니다. "틈에 온 신호"는 지켜 주지만 **넘친 신호**는 지켜 주지 않습니다. 횟수가 중요하면 실패를 셉니다. 신호가 합쳐질 때 생기는 고장은 [1-07](/blog/embedded/rtos/practical-internals/part1-07-semaphore)에 있습니다.

> ⚠️ 스케줄러를 멈춘 채 기다림

`vTaskSuspendAll()` 뒤에 시간을 주고 `xSemaphoreTake()`를 부르면 넘어갈 수 있는 다른 task가 없습니다. 기다리는 시간을 0으로 두거나 스케줄러를 먼저 움직입니다.

## 정리

- 확인과 잠들기 사이의 신호를 지키려면 큐를 잠그고, 다시 확인하고, 줄을 선 **다음에** 잠금을 풀어야 합니다.
- 인터럽트는 잠긴 큐의 줄을 건드리지 않고 `cTxLock`에 적습니다. 잠금을 푸는 task가 대신 깨웁니다.
- 대기를 직접 만들지 않습니다. 신호를 기억하는 semaphore나 task notification으로 기다립니다.
- count나 자기 변수는 1인데 자고 있는 task가 보이면, 확인하고 잠드는 코드부터 의심합니다.

다음 편 [3-03](/blog/embedded/rtos/practical-internals/part3-03-mutex-impl)에서는 같은 구조체에 소유자와 우선순위 상속을 더한 mutex를 봅니다.

## 직접 돌려 보기

[3-07의 `FreeRTOSConfig.h`](/blog/embedded/rtos/practical-internals/part3-07-queue-impl#직접-돌려-보기)를 두고, FreeRTOS V11.2.0 커널 소스를 `k`라는 이름으로 연결합니다. `sh run.sh`와 `sh run.sh -DFIXED`로 실행합니다.

```bash title="run.sh"
P=k/portable/ThirdParty/GCC/Posix
cc -Wall -D_DARWIN_C_SOURCE -I. -Ik -Ik/include -I$P "$@" gap.c k/tasks.c k/list.c \
   k/portable/MemMang/heap_3.c $P/port.c $P/utils/wait_for_event.c -pthread -o gap && ./gap
```

<details>
<summary>gap.c 전체</summary>

```c title="gap.c"
#include <stdio.h>
#include <stdlib.h>
#include "FreeRTOS.h"
#include "task.h"

/* Give the semaphore at one chosen step inside the kernel's take. */
static void at(int step);
#define vTaskSuspendAll()           do { at(1); (vTaskSuspendAll)(); } while (0)
#define xTaskCheckForTimeOut(a, b)  (at(2), (xTaskCheckForTimeOut)(a, b))
#define vTaskPlaceOnEventList(l, t) do { at(3); (vTaskPlaceOnEventList)(l, t); at(4); } while (0)
#define xTaskResumeAll()            (at(5), (xTaskResumeAll)())
#include "queue.c"                  /* the kernel file itself, with those four calls watched */
#include "semphr.h"

static Queue_t *sem;
static int armed, count, tx, waiting;

static void at(int step)
{
    if (step != armed)
        return;
    armed = 0;
    xSemaphoreGiveFromISR((SemaphoreHandle_t)sem, NULL);
    count = (int)sem->uxMessagesWaiting;
    tx = sem->cTxLock;
    waiting = (int)sem->xTasksWaitingToReceive.uxNumberOfItems;
}

/* A wait written by hand: look at the count, then sleep. */
static volatile int events, own_done, own_gap;
static TaskHandle_t own;

#ifdef FIXED
#define SLEEP()  ulTaskNotifyTake(pdTRUE, portMAX_DELAY)
#define WAKE()   vTaskNotifyGiveFromISR(own, NULL)
#else
#define SLEEP()  vTaskSuspend(NULL)
#define WAKE()   xTaskResumeFromISR(own)
#endif

static void own_give_from_isr(void) { events++; WAKE(); }

static void own_task(void *arg)
{
    (void)arg;
    while (events == 0) {
        if (own_gap) own_give_from_isr();    /* the interrupt comes here */
        SLEEP();
    }
    own_done = 1;
    vTaskSuspend(NULL);
}

static void demo(void *arg)
{
    (void)arg;
    sem = (Queue_t *)xSemaphoreCreateBinary();
    for (int step = 0; step <= 5; step++) {
        count = tx = waiting = 0;
        armed = step;                        /* 0: nobody gives */
        TickType_t start = xTaskGetTickCount();
        int ok = (int)xSemaphoreTake((SemaphoreHandle_t)sem, 100);
        int ticks = (int)(xTaskGetTickCount() - start);
        printf("step %d  count=%d tx=%2d waiting=%d  ->  take=%d after %3d ticks\n",
               step, count, tx, waiting, ok, ticks);
    }
    for (own_gap = 0; own_gap <= 1; own_gap++) {
        events = own_done = 0;
        xTaskCreate(own_task, "own", 1024, NULL, 3, &own);     /* runs at once, above demo */
        if (!own_gap) own_give_from_isr();                     /* it already sleeps */
        vTaskDelay(100);
        printf("own wait, give %s  events=%d  %s\n",
               own_gap ? "in the gap " : "after sleep", events, own_done ? "woke" : "still asleep");
    }
    exit(0);
}

int main(void)
{
    xTaskCreate(demo, "demo", 2048, NULL, 2, NULL);
    vTaskStartScheduler();
    return 0;
}
```

</details>

macOS, Apple clang 21.0.0에서 세 번씩 돌려 같은 결과를 얻었습니다. 신호는 진짜 인터럽트가 아니라 같은 task가 정한 자리에서 부른 것입니다. 커널이 지나가는 코드는 같지만, 인터럽트가 명령 하나하나 사이에 들어오는 모든 경우를 확인한 것은 아닙니다. 우선순위 순서는 QEMU 11.1.3 `mps2-an385`에서 얻었고 그 프로그램은 싣지 않았습니다.

semaphore의 약속만 짧게 확인하는 함수도 있습니다. 처음 값, 최댓값에서 실패하는 give, 3 tick timeout을 봅니다. 커널 버전이나 포트를 바꿨을 때 task 하나에서 부릅니다. `NDEBUG`를 정의하면 `assert` 안의 호출까지 사라지므로 정의하지 않습니다.

<details>
<summary>semaphore-contract.c 전체</summary>

```c title="semaphore-contract.c"
#include <assert.h>
#include "FreeRTOS.h"
#include "task.h"
#include "semphr.h"
void check_semaphore_contract(void) {
    SemaphoreHandle_t b = xSemaphoreCreateBinary();
    assert(b != NULL);
    assert(xSemaphoreTake(b, 0) == pdFALSE);
    assert(xSemaphoreGive(b) == pdTRUE);
    assert(xSemaphoreGive(b) == pdFALSE);
    assert(xSemaphoreTake(b, 0) == pdTRUE);
    vSemaphoreDelete(b);
    SemaphoreHandle_t s = xSemaphoreCreateCounting(2, 0);
    assert(s != NULL);
    assert(xSemaphoreGive(s) == pdTRUE);
    assert(xSemaphoreGive(s) == pdTRUE);
    assert(xSemaphoreGive(s) == pdFALSE);
    assert(xSemaphoreTake(s, 0) == pdTRUE);
    assert(xSemaphoreTake(s, 0) == pdTRUE);
    TickType_t start = xTaskGetTickCount();
    assert(xSemaphoreTake(s, 3) == pdFALSE);
    assert((TickType_t)(xTaskGetTickCount() - start) >= 3);
    vSemaphoreDelete(s);
}
```

</details>

## 근거 자료

- FreeRTOS V11.2.0 [`queue.c` L1655-L1860](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/queue.c#L1655-L1860): take의 순서
- 같은 파일 [L1396-L1490](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/queue.c#L1396-L1490), [L2497-L2560](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/queue.c#L2497-L2560): 인터럽트의 give, 잠금을 풀 때의 처리
- 같은 버전 [`tasks.c` L3507-L3511](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L3507-L3511): 스케줄러가 멈춰 있을 때 깨운 task를 두는 곳

## 관련 항목

- [1-07: Semaphore 개념](/blog/embedded/rtos/practical-internals/part1-07-semaphore) — 신호가 합쳐질 때와 binary, counting을 고르는 기준
- [3-07: Queue 내부 구현](/blog/embedded/rtos/practical-internals/part3-07-queue-impl) — 같은 구조체에 데이터가 들어갈 때
- [Recipe 6-04: FreeRTOS Semaphore 선택](/blog/embedded/modern-recipes/part6-04-semaphore-usage) — 보드에서 쓰는 코드와 task notification
