---
title: "Mutex 내부 구현 추적 — Owner·Recursion Count·ISR 금지"
slug: "embedded/rtos/practical-internals/part3-03-mutex-impl"
date: 2026-05-06T09:24:00
description: "mutex에서 멈춘 task를 찾았는데 그 코드에는 잘못이 없습니다. 소유자와 대기 목록을 번갈아 따라가 give 누락, 교착, 재귀 횟수, 인터럽트의 take를 구별하는 방법을 FreeRTOS V11.2.0에서 봅니다."
series: "Practical RTOS Internals"
seriesOrder: 24
tags: [mutex, owner, recursion, lock-count, queue]
draft: false
topics: ["embedded", "embedded/rtos"]
---

## 한 줄 요약

> mutex에서 멈춘 task를 찾았다면 그 task가 아니라 **mutex를 쥔 task**를 봐야 합니다. mutex에는 소유자가, task에는 기다리는 목록이 적혀 있어서 둘을 번갈아 따라가면 원인이 있는 곳에 닿습니다.

## 어떤 문제를 푸는가

장비가 응답하지 않아 디버거로 세웠습니다. `high`가 `xSemaphoreTake(bus, portMAX_DELAY)`에서 자고 있습니다. `bus`를 쥔 task는 `mid`인데, `mid`의 코드에는 give가 빠진 곳이 없습니다. `mid`도 자고 있을 뿐입니다. 그럼 누가 잘못했을까요?

[1-08](/blog/embedded/rtos/practical-internals/part1-08-mutex)은 mutex를 올바르게 쓰는 방법을 다뤘습니다. 여기서는 이미 멈춘 시스템에서 시작합니다. FreeRTOS **V11.2.0**이 mutex와 task에 무엇을 적어 두는지 보고, 그 값만으로 여섯 가지 고장을 구별합니다.

## 어디에 무엇이 적혀 있나

mutex는 큐와 같은 구조체 `Queue_t`를 씁니다. 저장할 항목이 없으므로 그 자리에 [소유자와 재귀 횟수](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/queue.c#L74-L78)를 적습니다. 나머지는 task의 구조체인 TCB(Task Control Block)에 있습니다.

| 있는 곳 | 필드 | 뜻 |
|---|---|---|
| mutex | `uxMessagesWaiting` | 1이면 비어 있음, 0이면 잠김 |
| mutex | `u.xSemaphore.xMutexHolder` | 쥔 task. 없으면 `NULL` |
| mutex | `u.xSemaphore.uxRecursiveCallCount` | 재귀 mutex에서 앞으로 더 해야 할 give의 수. 일반 mutex는 늘 0 |
| mutex | `xTasksWaitingToReceive` | 이 mutex를 기다리는 task의 목록 |
| task | `xEventListItem`의 container | 지금 들어 있는 대기 목록 |
| task | `uxMutexesHeld` | 쥐고 있는 mutex의 수. 어느 것인지는 적지 않음 |
| task | `uxPriority`, `uxBasePriority` | 지금 우선순위와 원래 우선순위 |

여기서 길이 생깁니다.

![high에서 bus로, bus에서 mid로, mid에서 log로, log에서 low로 이어지는 화살표. task에서 mutex로 가는 화살표는 기다림, mutex에서 task로 가는 화살표는 소유자다. 마지막 low는 기다리는 mutex가 없다.](/images/blog/rtos/diagrams/part3-03-follow-holder.svg)

1. task의 `xEventListItem`이 어느 mutex의 대기 목록에 들어 있는지 봅니다.
2. 그 mutex의 `xMutexHolder`로 갑니다.
3. 기다리는 mutex가 없는 task, 이미 지나온 task, `NULL` 가운데 하나가 나올 때까지 되풀이합니다.

처음 이야기의 답은 `low`입니다. `mid`는 `bus`를 쥔 채 로그를 쓰려고 `log`를 기다렸고, `log`는 `low`가 오류 경로로 빠져나가며 돌려주지 않았습니다. `high`와 `mid`의 코드만 보면 찾을 수 없습니다.

## 여섯 가지 고장을 따라가 봅니다

세 task와 mutex 두 개로 고장을 하나씩 만들고 `high`에서 출발해 따라간 결과입니다. 프로그램은 [아래](#직접-돌려-보기)에 있습니다. `nested`는 `uxRecursiveCallCount`, `owns`는 `uxMutexesHeld`입니다.

```text
busy
  high  waits for bus: count 0, holder mid, nested 0
  mid   waits for log: count 0, holder low, nested 0
  low   ready, waits for no mutex, owns 1, priority 2 (base 1)
leak
  high  waits for bus: count 0, holder mid, nested 0
  mid   waits for log: count 0, holder low, nested 0
  low   asleep, waits for no mutex, owns 1, priority 2 (base 1)
circle
  high  waits for bus: count 0, holder mid, nested 0
  mid   waits for log: count 0, holder low, nested 0
  low   waits for bus: count 0, holder mid, nested 0
  back at mid: nobody in this circle can run
self
  high  waits for bus: count 0, holder mid, nested 0
  mid   waits for bus: count 0, holder mid, nested 0
  back at mid: nobody in this circle can run
nested
  high  waits for bus: count 0, holder mid, nested 0
  mid   waits for log: count 0, holder low, nested 1
  low   asleep, waits for no mutex, owns 1, priority 2 (base 1)
noowner
  high  waits for bus: count 0, holder mid, nested 0
  mid   waits for log: count 0, holder NULL, nested 0
```

여섯 번 모두 `high`의 첫 줄은 똑같습니다. 차이는 **마지막 줄**에서 납니다.

| 마지막 줄 | 고장 | 확인할 곳 |
|---|---|---|
| `ready`이고 `owns`가 1 이상 (`busy`) | 쥔 채 오래 일하거나, 더 높은 task에 밀려 CPU를 못 받음 | 그 task가 지금 도는 코드. 도는 중이 아니라면 CPU를 쥔 task |
| `asleep`이고 `owns`가 1 이상 (`leak`) | give를 빠뜨렸거나, 쥔 채 다른 것을 기다림 | 그 task의 호출 스택. 잠든 자리가 잠금 구간 밖이면 빠뜨린 것 |
| `asleep`이고 앞줄의 `nested`가 1 이상 (`nested`) | 재귀 take와 give의 수가 다르거나, 위와 같은 이유 | take한 함수마다 give가 있는지 |
| `back at …`, 서로 다른 두 task (`circle`) | 서로의 mutex를 기다리는 교착 상태(deadlock) | 두 task가 mutex를 잡는 순서 |
| `back at …`, 자기 자신 (`self`) | 쥔 mutex를 또 take | 잠근 채 부른 함수 안의 take |
| `holder NULL`이고 `count 0` (`noowner`) | 인터럽트용 함수로 take | `xSemaphoreTakeFromISR()`을 mutex에 쓰는 코드 |

`busy`와 `leak`은 한 번 세운 것만으로 단정하지 않습니다. 잠깐 돌렸다가 다시 세워 봅니다. 소유자가 바뀌거나 `count`가 1이 되면 멈춘 것이 아니라 느린 것입니다. DMA가 끝나기를 기다리느라 mutex를 쥔 채 자는 것은 정상일 수 있습니다. 그때는 완료 신호가 왜 안 오는지를 찾습니다.

`leak`의 `priority 2 (base 1)`도 단서입니다. `mid`가 기다리는 동안 `low`는 우선순위를 물려받았습니다. give로는 쥔 mutex의 수가 0이 되어야 원래대로 돌아가므로, 기다리는 쪽이 `portMAX_DELAY`라면 give를 빠뜨린 task는 계속 높은 우선순위로 남습니다. 멈추기 전에 "낮은 task가 가끔 급한 task를 밀어낸다"는 증상이 먼저 보일 수 있습니다.

반대의 경우도 있습니다. 기다리던 task가 timeout으로 떠나면 mutex를 하나만 쥔 `low`는 give를 하지 않아도 1로 내려갑니다. 그러니 `priority`와 `base`가 같다고 해서 give를 빠뜨리지 않았다고 볼 수는 없습니다. 되돌리는 규칙은 [3-05](/blog/embedded/rtos/practical-internals/part3-05-priority-inheritance#multi-mutex-시나리오)가 다룹니다.

## 보드에서는 디버거로 같은 길을 갑니다

디버그 정보를 넣어 빌드했다면 위의 값을 디버거에서 바로 읽을 수 있습니다. PC에서 `leak`을 LLVM의 디버거 LLDB로 세워 읽은 것입니다. 아래 `follow.sh`의 `-O2`를 `-O0 -g`로 바꿔 빌드하고, `follow` 함수에 breakpoint를 걸어 멈췄습니다. 주소는 실행할 때마다 다릅니다.

```text
(lldb) p ((TCB_t *)((Queue_t *)bus)->u.xSemaphore.xMutexHolder)->pcTaskName
(char[16]) "mid"
(lldb) p ((TCB_t *)mid)->xEventListItem
(ListItem_t) {
  xItemValue = 5
  pxNext = 0x00000001005a1538
  pxPrevious = 0x00000001005a1538
  pvOwner = 0x00000001005a1010
  pvContainer = 0x00000001005a1528
}
(lldb) p &((Queue_t *)logm)->xTasksWaitingToReceive
(List_t *) 0x00000001005a1528
```

마지막 두 주소가 같으므로 `mid`는 `log`를 기다립니다(코드의 변수 이름은 `logm`입니다). 소스에는 필드 이름이 `pxContainer`라고 적혀 있지만 디버거에서는 `pvContainer`로 불러야 합니다. `FreeRTOS.h`가 [옛 이름을 새 이름으로 바꾸는 매크로](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/FreeRTOS.h#L2988)를 켜 두어 컴파일된 이름이 다르기 때문입니다. `configENABLE_BACKWARD_COMPATIBILITY`를 0으로 두면 소스의 이름 그대로입니다.

`pvContainer`가 `NULL`이면 그 task는 큐도 mutex도 기다리지 않습니다. `vTaskDelay()`로 쉬거나, task notification을 기다리거나, 멈춰 있거나(suspended), 실행할 수 있는 상태입니다. 아는 mutex 어느 것과도 다른 주소라면 큐, semaphore, event group을 기다리는 것이니 그 신호를 보낼 쪽을 찾습니다.

GDB에서도 같은 식을 씁니다. CPU를 세우면 제어 코드도 멈추므로 모터나 히터가 달린 장비는 출력을 먼저 끕니다.

## 디버거가 없는 제품에서는 timeout이 증거를 남깁니다

`portMAX_DELAY`로 기다리면 멈춘 뒤에 아무 기록도 남지 않습니다. 정상일 때 걸리는 가장 긴 시간보다 넉넉한 timeout을 주고, 실패하면 누가 쥐고 있었는지 적습니다.

```c title="bus-take.c"
#include "FreeRTOS.h"
#include "task.h"
#include "semphr.h"

extern SemaphoreHandle_t bus;
extern void log_lock_timeout(const char *lock, TaskHandle_t waiter, TaskHandle_t holder);

BaseType_t bus_take(void)
{
    if (xSemaphoreTake(bus, pdMS_TO_TICKS(100)) == pdTRUE) return pdTRUE;
    /* Log the handles only: the holder can have changed or been deleted by now. */
    log_lock_timeout("bus", xTaskGetCurrentTaskHandle(), xSemaphoreGetMutexHolder(bus));
    return pdFALSE;                            /* the caller must not touch the bus */
}
```

`INCLUDE_xSemaphoreGetMutexHolder`를 1로 둬야 합니다. 이 함수가 돌려주는 값은 **물어본 순간의** 소유자입니다. 로그를 쓰는 사이에 바뀔 수 있고, timeout과 거의 동시에 풀렸다면 `NULL`입니다. 진단 기록으로만 쓰고 "소유자가 아무도 없으니 써도 된다" 같은 판단에는 쓰지 않습니다. task를 지우는 시스템이라면 소유자의 이름을 읽는 것도 위험합니다. 이미 해제된 TCB일 수 있어 위 코드는 핸들만 적습니다.

알아낸 뒤에도 **남의 mutex를 대신 give하지 않습니다.** 일반 mutex라면 `configASSERT`에 [걸리고](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L6755), 검사를 끈 빌드라면 소유자가 쓰는 도중에 열립니다. 소유자 task를 지워도 mutex는 풀리지 않습니다. 물러난 task가 할 수 있는 안전한 일은 자기가 쥔 것을 놓고 실패를 위로 알리는 것입니다. 그래도 돌아오지 않으면 watchdog으로 다시 시작합니다.

## 원인별로 고치기

고칠 곳은 따라간 끝의 task입니다. 다만 길을 짧게 만드는 것도 고치는 방법입니다.

| 고장 | 고치는 방법 |
|---|---|
| give를 빠뜨림 | 잠근 뒤에는 `return`을 한 곳에만 두거나, C++이라면 스코프를 벗어날 때 give하는 객체를 씀([Recipe 6-05](/blog/embedded/modern-recipes/part6-05-mutex-usage)) |
| 쥔 채 오래 일함 | 계산과 출력은 give한 뒤로 옮김. 이 예의 `mid`도 `bus`를 놓은 뒤 로그를 쓰면 `low`의 실수에 `high`까지 멈추지 않음 |
| 순환 | 모든 코드가 같은 순서로 잡음([3-10](/blog/embedded/rtos/practical-internals/part3-10-deadlock)) |
| 자기 자신 | 잠그지 않는 안쪽 함수를 따로 둠([1-08](/blog/embedded/rtos/practical-internals/part1-08-mutex#같은-task가-또-잡아야-할-때)) |
| 재귀 횟수 | 함수마다 take와 give를 한 쌍으로 두고 give의 반환값을 확인 |
| 인터럽트가 take | 인터럽트에서는 semaphore나 notification을 씀 |

재귀 mutex의 give는 실수를 다르게 알립니다. 소유자가 아니거나 give를 더 했을 때 멈추지 않고 `pdFAIL`을 돌려줍니다([`xQueueGiveMutexRecursive()`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/queue.c#L759)). 반환값을 버리면 알 수 없습니다. 반대로 give가 모자란 쪽은 아무도 알려 주지 않습니다. `nested`의 경우가 그랬습니다.

인터럽트에 mutex를 쓰지 않는 이유도 같은 표에서 나옵니다. 소유자 칸에 적을 task가 없습니다. 그런데 mutex와 semaphore의 핸들 타입이 같아 컴파일은 됩니다. 그래서 `noowner`처럼 따라갈 길이 끊긴 mutex가 됩니다.

### Zephyr라면

이름만 다르고 길은 같습니다. Zephyr v3.7.0의 [`struct k_mutex`](https://github.com/zephyrproject-rtos/zephyr/blob/v3.7.0/include/zephyr/kernel.h#L2917-L2934)에는 `owner`와 `lock_count`가 있습니다. 다만 Zephyr의 mutex는 모두 재귀이고 `lock_count`는 한 번만 잡아도 1입니다. 자기 자신을 기다리는 고장은 생기지 않는 대신, 재귀인 줄 모르고 give를 덜 한 고장이 생깁니다. 인터럽트에서 잡으면 [assert](https://github.com/zephyrproject-rtos/zephyr/blob/v3.7.0/kernel/mutex.c#L111)가 켜진 빌드에서 바로 걸립니다.

## 정리

- 멈춘 task가 아니라 mutex를 쥔 task를 봅니다. 그 task도 기다리고 있으면 한 번 더 따라갑니다.
- 길은 `xEventListItem`의 container와 `xMutexHolder` 두 필드로 이어집니다.
- 끝이 자는 task면 빠뜨린 give, 지나온 task면 순환, `NULL`이면 인터럽트용 함수를 의심합니다.
- 느린 것과 멈춘 것은 두 번 세워 봐야 구별됩니다.
- 제품에는 timeout과 소유자 기록을 남기고, 남의 mutex를 대신 풀지 않습니다.

이 글의 mutex는 풀리지 않는 것이 문제였습니다. 제때 풀리는데도 급한 task가 오래 기다리는 경우는 [3-04](/blog/embedded/rtos/practical-internals/part3-04-priority-inversion)에서 봅니다.

## 직접 돌려 보기

FreeRTOS의 POSIX 포트로 PC에서 돌립니다. 커널 V11.2.0을 `k`라는 이름으로 두고, [3-07](/blog/embedded/rtos/practical-internals/part3-07-queue-impl)의 `FreeRTOSConfig.h`를 같은 폴더에 둡니다. 커널 안쪽 구조체를 읽으려고 `tasks.c`와 `queue.c`를 이 파일에 직접 넣었습니다. 시험용이며 제품 코드에는 쓰지 않습니다.

```bash title="follow.sh"
set -eu
P=k/portable/ThirdParty/GCC/Posix
cc -O2 -Wall -D_DARWIN_C_SOURCE -DconfigQUEUE_REGISTRY_SIZE=8 -DconfigUSE_RECURSIVE_MUTEXES=1 \
   -DINCLUDE_eTaskGetState=1 -I. -Ik -Ik/include -I$P who-holds.c k/list.c \
   k/portable/MemMang/heap_3.c $P/port.c $P/utils/wait_for_event.c -pthread -o who-holds
for t in busy leak circle self nested noowner; do ./who-holds "$t"; done
```

`follow()`가 위의 세 단계이고, 그 아래는 고장을 만드는 task들입니다.

```c title="who-holds.c"
/* The kernel is included here so that the private structures can be read. */
#include "tasks.c"
#include "queue.c"
#include "semphr.h"
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* Which registered mutex is this task queued on? */
static Queue_t *waits_for(TCB_t *t, const char **name)
{
    const List_t *list = listLIST_ITEM_CONTAINER(&t->xEventListItem);
    for (int i = 0; i < configQUEUE_REGISTRY_SIZE; i++) {
        Queue_t *q = xQueueRegistry[i].xHandle;
        if (q && q->uxQueueType == queueQUEUE_IS_MUTEX && list == &q->xTasksWaitingToReceive) {
            *name = xQueueRegistry[i].pcQueueName;
            return q;
        }
    }
    return NULL;
}

static void follow(TaskHandle_t first)
{
    enum { MAX = 8 };
    TCB_t *seen[MAX], *t = first;
    for (int hop = 0; hop < MAX; hop++) {
        seen[hop] = t;
        const char *name, *state = eTaskGetState(t) == eReady ? "ready" : "asleep";
        Queue_t *q = waits_for(t, &name);
        if (q == NULL) {
            printf("  %-5s %s, waits for no mutex, owns %lu, priority %lu (base %lu)\n",
                   t->pcTaskName, state, (unsigned long)t->uxMutexesHeld,
                   (unsigned long)t->uxPriority, (unsigned long)t->uxBasePriority);
            return;
        }
        TCB_t *holder = q->u.xSemaphore.xMutexHolder;
        printf("  %-5s waits for %s: count %lu, holder %s, nested %lu\n", t->pcTaskName, name,
               (unsigned long)q->uxMessagesWaiting, holder ? holder->pcTaskName : "NULL",
               (unsigned long)q->u.xSemaphore.uxRecursiveCallCount);
        if (holder == NULL) return;
        for (int i = 0; i <= hop; i++) {
            if (seen[i] == holder) {
                printf("  back at %s: nobody in this circle can run\n", holder->pcTaskName);
                return;
            }
        }
        t = holder;
    }
}

static SemaphoreHandle_t bus, logm;
static const char *test;
static TaskHandle_t low, mid, high;
#define IS(s) (strcmp(test, s) == 0)

static void spin(void) { for (;;) {} }

static bool write_log(bool fail)
{
    xSemaphoreTake(logm, portMAX_DELAY);
    if (fail) return false;                   /* bug: leaves without the give */
    xSemaphoreGive(logm);
    return true;
}

static void low_task(void *arg)
{
    (void)arg;
    if (IS("busy")) { xSemaphoreTake(logm, portMAX_DELAY); spin(); }
    if (IS("leak")) write_log(true);
    if (IS("circle")) {
        xSemaphoreTake(logm, portMAX_DELAY);
        vTaskDelay(20);
        xSemaphoreTake(bus, portMAX_DELAY);
    }
    if (IS("nested")) {
        xSemaphoreTakeRecursive(logm, portMAX_DELAY);
        xSemaphoreTakeRecursive(logm, portMAX_DELAY);
        xSemaphoreGiveRecursive(logm);        /* bug: one give is missing */
    }
    if (IS("noowner")) xSemaphoreTakeFromISR(logm, NULL);   /* what an interrupt would do */
    vTaskSuspend(NULL);                       /* waits for its next job */
}

static void mid_task(void *arg)
{
    (void)arg;
    vTaskDelay(10);
    xSemaphoreTake(bus, portMAX_DELAY);
    if (IS("self")) xSemaphoreTake(bus, portMAX_DELAY);
    if (IS("nested")) xSemaphoreTakeRecursive(logm, portMAX_DELAY);
    else write_log(false);
    xSemaphoreGive(bus);
    vTaskSuspend(NULL);
}

static void high_task(void *arg)
{
    (void)arg;
    vTaskDelay(30);
    xSemaphoreTake(bus, portMAX_DELAY);
    xSemaphoreGive(bus);
    vTaskSuspend(NULL);
}

static void report_task(void *arg)
{
    (void)arg;
    vTaskDelay(100);
    taskENTER_CRITICAL();
    printf("%s\n", test);
    follow(high);
    fflush(stdout);
    _Exit(0);
}

int main(int argc, char **argv)
{
    test = argc > 1 ? argv[1] : "leak";
    bus = xSemaphoreCreateMutex();
    logm = IS("nested") ? xSemaphoreCreateRecursiveMutex() : xSemaphoreCreateMutex();
    vQueueAddToRegistry(bus, "bus");
    vQueueAddToRegistry(logm, "log");
    xTaskCreate(low_task, "low", 4096, NULL, 1, &low);
    xTaskCreate(mid_task, "mid", 4096, NULL, 2, &mid);
    xTaskCreate(high_task, "high", 4096, NULL, 3, &high);
    xTaskCreate(report_task, "rep", 4096, NULL, 6, NULL);
    vTaskStartScheduler();
    return 1;
}
```

`noowner`는 인터럽트가 부를 함수를 task가 대신 부른 것입니다. 소유자가 적히지 않는 것은 같습니다. mutex 이름은 `vQueueAddToRegistry()`로 등록한 것이고, 등록하지 않은 mutex는 이 프로그램이 찾지 못해 "waits for no mutex"로 나옵니다.

재귀 mutex의 반환값은 아래 함수를 task 하나에서 불러 확인할 수 있습니다. `configUSE_RECURSIVE_MUTEXES`가 1이어야 합니다.

```c title="mutex-contract.c"
#include <assert.h>
#include "FreeRTOS.h"
#include "semphr.h"
void check_mutex_contract(void) {
    SemaphoreHandle_t m = xSemaphoreCreateMutex();
    assert(m != NULL);
    assert(xSemaphoreTake(m, 0) == pdTRUE);
    assert(xSemaphoreTake(m, 0) == pdFALSE);
    assert(xSemaphoreGive(m) == pdTRUE);
    vSemaphoreDelete(m);
    SemaphoreHandle_t r = xSemaphoreCreateRecursiveMutex();
    assert(r != NULL);
    assert(xSemaphoreTakeRecursive(r, 0) == pdTRUE);
    assert(xSemaphoreTakeRecursive(r, 0) == pdTRUE);
    assert(xSemaphoreGiveRecursive(r) == pdTRUE);
    assert(xSemaphoreGiveRecursive(r) == pdTRUE);
    assert(xSemaphoreGiveRecursive(r) == pdFALSE);
    vSemaphoreDelete(r);
}
```

## 근거 자료

- FreeRTOS V11.2.0 [`queue.c`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/queue.c): 소유자를 적는 곳(L1702-L1706), 재귀 take와 give(L818-L846, L759-L803). [`tasks.c`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c): 소유자가 아닌 give의 검사(L6755), 우선순위를 되돌리는 조건(L6764).
- 같은 버전의 [`semphr.h`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/semphr.h#L1141-L1144): `xSemaphoreGetMutexHolder()`의 값이 바뀔 수 있다는 설명.
- Zephyr v3.7.0 [`kernel/mutex.c`](https://github.com/zephyrproject-rtos/zephyr/blob/v3.7.0/kernel/mutex.c): `lock_count`와 `owner`를 바꾸는 곳(L117-L123).
- 실행 환경: macOS arm64, Apple clang 21.0.0, FreeRTOS V11.2.0 POSIX 포트. `bus-take.c`는 `arm-none-eabi-gcc` 16.2.0으로 컴파일만 했습니다.

## 관련 항목

- [3-02: Semaphore 내부 구현](/blog/embedded/rtos/practical-internals/part3-02-semaphore-impl#멈춘-semaphore-읽기): 소유자가 없는 semaphore에서 멈췄을 때 읽는 값.
- [3-07: Queue 내부 구현](/blog/embedded/rtos/practical-internals/part3-07-queue-impl#멈춘-큐-읽기): 따라간 끝이 큐를 기다리는 task일 때.
- [3-05: Priority Inheritance 구현](/blog/embedded/rtos/practical-internals/part3-05-priority-inheritance): `priority`와 `base`가 다를 때 그 값이 나온 과정.
- [3-10: Deadlock 분석](/blog/embedded/rtos/practical-internals/part3-10-deadlock): 순환을 미리 막는 방법과 감시 task로 찾는 방법.
