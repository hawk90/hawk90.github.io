---
title: "Software Timer 분석 — Daemon Task·자료구조·ISR-Safe API"
slug: "embedded/rtos/practical-internals/part4-09-software-timer"
date: 2026-05-07T09:41:00
description: "5 ms마다 불려야 할 타이머 콜백이 조용하다가 한꺼번에 일곱 번 불립니다. FreeRTOS의 데몬 task가 놓친 만기를 따라잡는 과정을 재현하고, 모두 받기·최신만 받기·간격 지키기 가운데 고르는 기준을 정합니다."
series: "Practical RTOS Internals"
seriesOrder: 41
tags: [software-timer, daemon, callback, freertos]
topics: ["embedded", "embedded/rtos"]
---

## 한 줄 요약

> FreeRTOS의 software timer 콜백은 모두 **task 하나가 차례로** 부릅니다. 콜백 하나가 오래 걸리면 다른 타이머가 전부 늦고, 놓친 만큼 나중에 한꺼번에 불립니다.

## 어떤 문제를 푸는가

5 ms마다 센서를 읽는 타이머 콜백이 있습니다. 평소에는 잘 돌다가 가끔 30 ms 넘게 조용하더니, 같은 순간에 일곱 번 연달아 불립니다. 센서는 같은 값을 일곱 번 돌려주고, 그 값의 차이로 계산한 속도는 0이 됩니다. 센서 콜백의 코드는 짧고 기다리는 곳도 없습니다.

범인은 다른 타이머입니다. 이 글은 콜백이 **왜 함께 늦는지**, 늦은 만기가 **왜 사라지지 않고 몰려오는지**를 FreeRTOS **V11.2.0**의 구조에서 찾습니다. 그리고 몰려온 콜백을 세 가지로 다르게 처리해 보고, 내 타이머에는 무엇이 맞는지 정합니다.

타이머를 만들고 멈추고 지우는 방법은 [Modern Recipes 6-08](/blog/embedded/modern-recipes/part6-08-software-timer)에 있습니다.

## 콜백은 데몬 하나를 빌려 씁니다

`configUSE_TIMERS`를 1로 두면 커널이 타이머 전용 task를 하나 만듭니다. 이것을 데몬(daemon)이라고 부릅니다. 이름은 `Tmr Svc`이고, 하는 일은 셋입니다.

1. **가장 이른 만기를 봅니다.** 시각이 지났으면 콜백을 부릅니다.
2. **명령을 처리합니다.** `xTimerStart()`나 `xTimerStop()`은 타이머를 직접 바꾸지 않고 명령을 큐에 넣습니다. `pdPASS`는 큐에 들어갔다는 뜻입니다.
3. **할 일이 없으면 잡니다.** 다음 만기와 다음 명령 가운데 먼저 오는 쪽까지 잡니다.

콜백은 1번 안에서 불리는 **보통 함수**입니다. 콜백이 돌아오지 않으면 2번과 3번으로 넘어가지 못합니다. 다른 타이머의 만기도, 다른 task가 보낸 정지 명령도 그동안 기다립니다. [`xTimerPendFunctionCall()`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/timers.c#L943-L963)로 맡긴 함수도 같은 데몬이 2번에서 부르므로 똑같이 앞을 막습니다.

만기는 정렬된 목록에 들어 있습니다. 맨 앞만 보면 가장 이른 만기를 알 수 있습니다. 목록은 두 개입니다. tick 카운터가 한 바퀴 돌아 0이 된 뒤의 만기는 숫자가 작아서, 같은 목록에 넣으면 맨 앞으로 와 버립니다. 그래서 [따로 모아 두었다가](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/timers.c#L890-L932) 카운터가 0이 될 때 두 목록을 바꿉니다. 타이머가 수천 개라면 정렬해서 넣는 비용이 문제가 되고, 그때 쓰는 구조는 [Modern Recipes 6-11](/blog/embedded/modern-recipes/part6-11-timer-services)이 다룹니다.

## 하나가 35 tick 멈추면

타이머 네 개를 함께 돌립니다. `slow`는 12 tick마다 불리고, 첫 콜백에서 flash 쓰기를 흉내 내어 35 tick을 기다립니다. 나머지 셋은 모두 5 tick 간격이지만 늦었을 때 하는 일이 다릅니다. 숫자는 콜백이 불린 tick입니다.

```text
long work in the callback
  slow     12 47 47 48 60
  every    5 10 47 47 47 47 47 47 47 50 55 60
  latest   5 10 47 50 55 60
  restart  5 10 47 52 57 62
  last callback started before tick 32: slow
```

![가로축은 tick이다. slow 콜백이 12부터 47까지 데몬을 막는다. every는 15부터 45까지 놓친 일곱 번을 47에 모두 부르고 50으로 돌아온다. latest는 47에 한 번, restart는 47에 한 번 부른 뒤 52, 57로 밀린다.](/images/blog/rtos/diagrams/part4-09-late-callbacks.svg)

12에서 47까지 아무 콜백도 불리지 않았습니다. 그다음이 서로 다릅니다.

**`every`는 평범한 자동 반복 타이머입니다.** 놓친 15, 20, …, 45의 일곱 번을 47에 모두 부르고, 50부터 원래 시각으로 돌아왔습니다. 처음 이야기의 센서가 이 경우입니다. 우연이 아니라 커널이 그렇게 합니다. 자동 반복 타이머의 다음 만기는 "지금 + 주기"가 아니라 "**지난 만기** + 주기"입니다. 그 시각도 이미 지났으면 [콜백을 부르고 한 주기를 더 나아가기를 되풀이합니다](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/timers.c#L695-L711).

**`latest`도 자동 반복이지만 밀린 것은 버립니다.** 47에 한 번만 일하고 50으로 돌아왔습니다. 콜백 맨 앞에 넣은 검사 덕분입니다.

```c
/* True if a newer expiry of the same auto-reload timer has already passed. */
static bool overdue_again(TimerHandle_t t)
{
    TickType_t left = xTimerGetExpiryTime(t) - xTaskGetTickCount();
    return left == 0 || left > xTimerGetPeriod(t);
}
```

커널은 콜백을 부르기 전에 다음 만기를 먼저 적습니다. 그래서 콜백 안에서 읽은 만기가 이미 지났다면, 곧 한 번 더 불린다는 뜻입니다. 그때는 그냥 돌아가고 마지막 한 번만 일합니다. 만기가 이미 지났다면 만기에서 현재 tick을 뺀 값은 음수여야 하지만, 부호 없는 수라서 아주 큰 값이 됩니다. 정상이라면 남은 시간이 주기보다 클 수 없으므로 `> period`로 걸러집니다. tick이 한 바퀴 돌아도 맞습니다. 이 함수는 **자동 반복 타이머의 콜백 맨 앞에서만** 씁니다. 한 번짜리 타이머에서는 만기가 늘 지난 값입니다.

**`restart`는 한 번짜리 타이머를 콜백에서 다시 시작합니다.** 한 번만 불리는 것은 같지만 그 뒤가 52, 57, 62로 2 tick씩 밀렸습니다. 다시 시작한 시각에서 5 tick을 세기 때문입니다. 늦을 때마다 밀림이 쌓입니다. 대신 콜백 사이의 간격은 5 tick보다 눈에 띄게 짧아지지 않습니다.

## 내 타이머에는 무엇이 맞나

| 콜백이 하는 일 | 늦었을 때 원하는 것 | 방법 |
|---|---|---|
| 횟수를 셈. 1초마다 시계를 올림 | 모두 부르기 | 자동 반복 그대로 |
| 최신 값만 필요. 센서 읽기, 화면 갱신 | 한 번만, 원래 박자로 | 자동 반복 + `overdue_again()` |
| 장치가 쉬어야 함. 명령 사이에 최소 간격 | 한 번만, 간격 유지 | 한 번짜리를 다시 시작 |
| 늦으면 위험함. 모터 정지, 제어 주기 | 늦지 않기 | software timer를 쓰지 않음. 전용 task나 하드웨어 타이머 |

센서로 속도를 계산한다면 `overdue_again()`만으로는 부족합니다. `latest`의 간격은 10에서 47로 37 tick, 그다음은 3 tick입니다. 주기를 5로 믿고 나누지 말고, 콜백에서 `xTaskGetTickCount()`를 읽어 실제로 지난 시간으로 나눕니다. 지난 시간이 0일 때는 계산하지 않습니다.

`restart`에서는 `xTimerStart()`의 반환값도 봅니다. 명령 큐가 가득 차 실패하면 그 타이머는 **다시는 불리지 않습니다.** 콜백 안에서 기다리는 시간을 주면 안 됩니다. 큐를 비울 task가 바로 자기 자신입니다.

## 고칠 곳은 늦은 콜백이 아니라 앞의 콜백입니다

위의 세 방법은 늦은 뒤를 정리할 뿐입니다. `slow`의 콜백이 일을 worker task에 넘기고 바로 돌아오게 바꾸면 이렇게 됩니다.

```text
long work in the worker task
  slow     12 24 36 48 60
  every    5 10 15 20 25 30 35 40 45 50 55 60
  latest   5 10 15 20 25 30 35 40 45 50 55 60
  restart  5 10 15 20 25 30 35 40 45 50 55 60
  last callback started before tick 32: restart
```

`slow`가 맡긴 일은 여전히 35 tick 걸리지만 데몬은 막히지 않습니다. 네 타이머 모두 제때 불립니다. 콜백에 남길 일은 셋뿐입니다. 플래그나 값을 바꾸고, 알림을 보내고, 큐에 대기 시간 0으로 넣습니다. flash 쓰기, `printf`, mutex 기다리기, `vTaskDelay()`는 task로 옮깁니다. worker가 앞의 일을 끝내기 전에 알림이 또 오는 경우도 정합니다. 이 예의 `ulTaskNotifyTake(pdTRUE, …)`는 그사이 온 알림을 한 번으로 합칩니다.

### 범인 찾기

타이머가 스무 개라면 누가 막는지부터 알아야 합니다. `FreeRTOSConfig.h`에 두 줄을 넣으면 커널이 콜백을 부르기 직전에 이름을 남깁니다.

```c
extern const char *volatile last_timer;        /* define it in one .c file */
#define traceTIMER_EXPIRED( pxTimer )  ( last_timer = ( pxTimer )->pcTimerName )
```

어셈블리 파일도 이 설정 파일을 읽는 포트라면 `#ifndef __ASSEMBLER__`로 감쌉니다.

조용할 때 장비를 세워 `last_timer`를 읽습니다. 위 실행에서는 32 tick에 `slow`가 적혀 있었습니다. 다만 이것은 **마지막으로 시작한** 콜백입니다. worker로 옮긴 실행에서는 `restart`가 적혀 있었지만, 그 콜백은 이미 끝났고 데몬은 자고 있었습니다. 그러니 `Tmr Svc` task의 호출 스택도 함께 봅니다. 콜백 안에 있으면 범인이고, 데몬이 자기 큐에서 기다리는 중이면 콜백은 문제가 아닙니다. `xTimerPendFunctionCall()`로 맡긴 함수는 이 매크로에 잡히지 않으므로 역시 호출 스택으로 찾습니다.

호출 스택이 콜백 안이 아니라면 데몬이 CPU를 못 받는 경우를 봅니다. `configTIMER_TASK_PRIORITY`보다 높은 task가 오래 돌면 모든 콜백이 똑같이 늦고 똑같이 몰립니다. 결과만 보면 구별되지 않습니다. 우선순위를 정하는 방법은 [Modern Recipes 6-08](/blog/embedded/modern-recipes/part6-08-software-timer#우선순위--configtimer_task_priority)에 있습니다.

## 막히지 않아도 남는 오차

콜백이 모두 짧아도 두 가지 오차는 남습니다.

- **첫 만기는 최대 1 tick 이릅니다.** 만기는 `xTimerStart()`를 부른 순간의 tick 번호에 주기를 더한 값입니다. tick의 끝에서 불렀다면 첫 tick은 거의 지나가 있습니다. 주기가 5이면 실제로는 4 tick 넘게, 5 tick 이하를 기다립니다. "적어도 5 tick"이 필요하면 6을 줍니다.
- **콜백끼리 줄을 섭니다.** 만기가 같은 타이머는 하나씩 불립니다. 콜백 하나가 가장 많이 늦는 시간은 두 가지를 더해 구합니다. 데몬보다 높은 task와 인터럽트가 쓰는 시간, 그리고 먼저 불릴 수 있는 콜백들의 실행 시간입니다. 이 합이 허용하는 오차를 넘으면 콜백을 줄이거나 그 타이머를 전용 task로 뺍니다.

인터럽트에서는 `xTimerStartFromISR()`처럼 `FromISR`이 붙은 함수를 씁니다. 이것도 큐에 명령을 넣을 뿐이고, 가득 차면 `pdFAIL`을 돌려줍니다. 인터럽트는 기다릴 수 없으니 반환값을 버리면 타이머 하나가 조용히 시작되지 않습니다. 데몬이 콜백에 막혀 있는 동안 특히 잘 찹니다.

## 정리

- 콜백은 데몬 하나가 차례로 부르므로, 하나가 기다리면 모두 늦습니다.
- 자동 반복 타이머는 놓친 만기를 버리지 않고 한꺼번에 부릅니다.
- 횟수가 중요하면 모두 받고, 최신 값만 필요하면 `overdue_again()`으로 거르고, 간격이 중요하면 한 번짜리를 다시 시작합니다.
- 진짜 고칠 곳은 앞에서 막은 콜백입니다. 긴 일은 task로 넘깁니다.
- 늦으면 안 되는 일은 software timer에 두지 않습니다.

콜백과 데몬은 같은 권한으로 돌므로 콜백의 잘못된 포인터 하나가 커널 전체를 멈출 수 있습니다. [4-10](/blog/embedded/rtos/practical-internals/part4-10-syscall)에서는 권한을 나누고, 그 경계를 넘는 요청을 검사합니다.

## 직접 돌려 보기

FreeRTOS의 POSIX 포트로 PC에서 돌립니다. 커널 V11.2.0을 `k`라는 이름으로 두고, [3-07](/blog/embedded/rtos/practical-internals/part3-07-queue-impl)의 `FreeRTOSConfig.h`를 같은 폴더에 둡니다. 그 설정은 타이머가 꺼져 있어 스크립트가 켠 사본을 만듭니다.

```bash title="burst.sh"
set -eu
mkdir -p cfg
sed 's/configUSE_TIMERS .*/configUSE_TIMERS 1/' FreeRTOSConfig.h > cfg/FreeRTOSConfig.h
cat >> cfg/FreeRTOSConfig.h <<'EOF'
extern const char *volatile last_timer;
#define traceTIMER_EXPIRED( pxTimer )  ( last_timer = ( pxTimer )->pcTimerName )
EOF
P=k/portable/ThirdParty/GCC/Posix
cc -O2 -Wall -D_DARWIN_C_SOURCE -DconfigTIMER_TASK_PRIORITY=7 -DconfigTIMER_QUEUE_LENGTH=10 \
   -DconfigTIMER_TASK_STACK_DEPTH=4096 -Icfg -Ik/include -I$P burst.c k/timers.c k/tasks.c \
   k/queue.c k/list.c k/portable/MemMang/heap_3.c $P/port.c $P/utils/wait_for_event.c -pthread -o burst
./burst callback
./burst worker
```

```c title="burst.c"
#include "FreeRTOS.h"
#include "task.h"
#include "timers.h"
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

enum { LOG = 32 };
struct log { const char *name; int n; TickType_t at[LOG]; };
static struct log slow = { "slow" }, every = { "every" }, latest = { "latest" }, restart = { "restart" };
const char *volatile last_timer;                       /* set by traceTIMER_EXPIRED */
static bool in_worker;
static TaskHandle_t worker;

static void note(struct log *l) { if (l->n < LOG) l->at[l->n++] = xTaskGetTickCount(); }

static void write_flash(void) { vTaskDelay(35); }      /* stands for 35 ticks of waiting */

static void slow_cb(TimerHandle_t t)                   /* period 12 */
{
    (void)t;
    note(&slow);
    if (slow.n != 1) return;                           /* only the first one is long */
    if (in_worker) xTaskNotifyGive(worker);
    else write_flash();
}

static void every_cb(TimerHandle_t t) { (void)t; note(&every); }        /* period 5 */

/* True if a newer expiry of the same auto-reload timer has already passed. */
static bool overdue_again(TimerHandle_t t)
{
    TickType_t left = xTimerGetExpiryTime(t) - xTaskGetTickCount();
    return left == 0 || left > xTimerGetPeriod(t);
}

static void latest_cb(TimerHandle_t t)                 /* period 5 */
{
    if (overdue_again(t)) return;
    note(&latest);
}

static void restart_cb(TimerHandle_t t)                /* one-shot, 5 ticks */
{
    note(&restart);
    if (xTimerStart(t, 0) != pdPASS) abort();
}

static void worker_task(void *arg)
{
    (void)arg;
    for (;;) { ulTaskNotifyTake(pdTRUE, portMAX_DELAY); write_flash(); }
}

static void show(const struct log *l)
{
    printf("  %-8s", l->name);
    for (int i = 0; i < l->n; i++) printf(" %d", (int)l->at[i]);
    printf("\n");
}

static void report_task(void *arg)
{
    (void)arg;
    vTaskDelay(32);
    const char *seen = last_timer;
    vTaskDelay(30);
    taskENTER_CRITICAL();
    printf("long work in the %s\n", in_worker ? "worker task" : "callback");
    show(&slow); show(&every); show(&latest); show(&restart);
    printf("  last callback started before tick 32: %s\n", seen);
    fflush(stdout);
    _Exit(0);
}

int main(int argc, char **argv)
{
    in_worker = argc > 1 && strcmp(argv[1], "worker") == 0;
    TimerHandle_t t[] = {
        xTimerCreate("slow", 12, pdTRUE, NULL, slow_cb),
        xTimerCreate("every", 5, pdTRUE, NULL, every_cb),
        xTimerCreate("latest", 5, pdTRUE, NULL, latest_cb),
        xTimerCreate("restart", 5, pdFALSE, NULL, restart_cb),
    };
    for (unsigned i = 0; i < sizeof t / sizeof t[0]; i++)
        if (t[i] == NULL || xTimerStart(t[i], 0) != pdPASS) return 1;
    xTaskCreate(worker_task, "worker", 4096, NULL, 1, &worker);
    xTaskCreate(report_task, "report", 4096, NULL, 6, NULL);
    vTaskStartScheduler();
    return 1;
}
```

PC가 바쁘면 숫자 하나가 1 tick 늦게 나올 때가 있습니다. 몇 번 돌려도 47 근처에 몰린 횟수는 `every` 7번, `latest`와 `restart` 1번으로 같습니다.

## 근거 자료

- FreeRTOS V11.2.0 [`timers.c`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/timers.c): 놓친 만기를 따라잡는 `prvReloadTimer()`(L695-L711), 콜백을 부르는 `prvProcessExpiredTimer()`(L714-L741), 두 목록에 넣는 조건(L890-L932), 명령 처리(L934 이후).
- 같은 버전의 [`timers.h`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/timers.h#L507-L508): `xTimerStart()`가 부른 순간의 tick을 함께 보내는 매크로.
- 실행 환경: macOS arm64, Apple clang 21.0.0, FreeRTOS V11.2.0 POSIX 포트, tick 1 ms, 데몬 우선순위 7.

## 관련 항목

- [2-08: RTOS Tick과 타이머](/blog/embedded/rtos/practical-internals/part2-08-tick-timer): 전용 task를 일정한 박자로 깨우는 방법.
- [2-09: Tickless 모드 구현](/blog/embedded/rtos/practical-internals/part2-09-tickless): 타이머가 기기의 잠을 끊는 문제.
- [3-09: ISR-Safe API](/blog/embedded/rtos/practical-internals/part3-09-isr-safe-api): 인터럽트에서 일을 넘기는 여러 방법과 `FromISR` 규칙.
- [Modern Recipes 6-08: Software Timer](/blog/embedded/modern-recipes/part6-08-software-timer): 디바운스와 타임아웃, 정지한 뒤에도 불리는 콜백, 명령 큐의 길이.
