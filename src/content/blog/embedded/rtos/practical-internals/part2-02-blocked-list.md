---
title: "Blocked List 자료구조 — Timeout 정렬·Delta List·Two-List Scheme"
slug: "embedded/rtos/practical-internals/part2-02-blocked-list"
date: 2026-05-05T09:12:00
description: "49.7일째에 heartbeat가 멈춘 장비가 있습니다. FreeRTOS가 잠든 task를 정렬된 list 두 개로 관리해 tick이 0으로 돌아가는 순간을 넘기는 방법을 따라가고, 내 코드의 시간 비교는 왜 틀렸는지, 49일을 기다리지 않고 어떻게 시험하는지 확인합니다."
series: "Practical RTOS Internals"
seriesOrder: 12
tags: [scheduler, blocked-list, timeout, delta-list, tick-wraparound]
draft: false
topics: ["embedded", "embedded/rtos"]
---

## 한 줄 요약

> **커널은 깨어날 시각이 0을 넘는 task를 다른 list에 따로 둡니다.** 그래서 `vTaskDelay()`는 tick이 0으로 돌아가도 맞습니다. 내 코드에는 그런 장치가 없으므로, 시각끼리 비교하지 말고 **지난 시간**(`now - last`)을 비교합니다.

## 어떤 문제를 푸는가

현장에 깔린 장비가 1초마다 서버에 heartbeat를 보냅니다. 켠 지 49.7일이 지난 날 51대 가운데 한 대의 heartbeat가 끊겼습니다. 다른 task는 잘 돌고, 재부팅하면 낫습니다. heartbeat task는 30 ms마다 이 함수를 불러 보낼 때가 됐는지 확인합니다.

```c
static int by_deadline( void )
{
    if( xTaskGetTickCount() < deadline ) return 0;
    deadline = xTaskGetTickCount() + PERIOD;      /* 1000 ticks */
    return 1;
}
```

49.7일은 32비트 tick이 1 kHz에서 끝까지 가는 시간입니다. $2^{32}$ ms가 약 49.7일이고, 그다음 tick은 다시 0입니다. 같은 task가 부르는 `vTaskDelay( 30 )`은 이날도 멀쩡했습니다. **커널은 되는데 내 비교는 왜 안 될까요?** 커널이 잠든 task를 어떻게 찾아 깨우는지부터 봅니다.

## 매 tick마다 모두 볼 수는 없습니다

`vTaskDelay( 100 )`을 부른 task는 100 tick 뒤에 깨어나야 합니다. 가장 단순한 방법은 tick마다 잠든 task를 전부 확인하는 것입니다. 1 kHz에서 20개가 자고 있으면 1초에 2만 번 비교합니다. 그것도 인터럽트 안에서 합니다.

깨어날 시각 순으로 줄을 세우면 **맨 앞만** 보면 됩니다. 맨 앞이 아직이면 뒤도 모두 아직입니다. FreeRTOS는 이 list를 delayed list라고 부릅니다. 이 글의 제목에 있는 blocked list가 이것입니다. 줄을 세우는 비용은 잠드는 task가 한 번 치릅니다.

줄에 적을 값은 두 가지 가운데 고릅니다. A, B, C가 각각 50, 80, 200 tick 뒤에 깨어난다고 하겠습니다.

| 방식 | 적는 값 | tick마다 하는 일 | tick이 0으로 돌아가면 |
|---|---|---|---|
| delta list | 50, 30, 120 (앞 task와의 차이) | 맨 앞의 값을 1 줄임 | 상관없음. 시각을 적지 않음 |
| 절대 시각 | 지금+50, 지금+80, 지금+200 | 지금 tick과 맨 앞을 비교 | **순서가 뒤집힘** |

delta list에는 다른 값이 듭니다. 데이터가 먼저 와서 중간의 task가 빠지면 그 뒤 task의 값을 고쳐야 하고, 맨 앞의 값은 tick마다 고쳐야 합니다. 절대 시각은 한 번 적으면 그대로입니다. FreeRTOS는 절대 시각을 쓰고, 마지막 칸의 문제를 list 두 개로 풉니다.

## 0을 넘기면 다른 list에 둡니다

tick이 `0xFFFFFFF0`일 때 32 tick을 자려는 task가 있습니다. 더하면 `0x00000010`입니다. 이것을 같은 줄에 세우면 가장 작은 값이라 맨 앞에 오고, 다음 tick에 바로 깨어납니다.

FreeRTOS는 더한 결과가 지금보다 작아졌는지 봅니다. 작아졌으면 0을 넘은 것이므로 다른 list에 넣습니다. 잠들 때 부르는 [`prvAddCurrentTaskToDelayedList()`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L8579)에서 추렸습니다.

```c
xTimeToWake = xConstTickCount + xTicksToWait;             /* may pass 0 */
listSET_LIST_ITEM_VALUE( &( pxCurrentTCB->xStateListItem ), xTimeToWake );
if( xTimeToWake < xConstTickCount )
    vListInsert( pxOverflowDelayedList, &( pxCurrentTCB->xStateListItem ) );
else
{
    vListInsert( pxDelayedList, &( pxCurrentTCB->xStateListItem ) );
    if( xTimeToWake < xNextTaskUnblockTime )
        xNextTaskUnblockTime = xTimeToWake;               /* earliest one so far */
}
```

그리고 tick이 0이 되는 순간 [두 list의 역할을 맞바꿉니다](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L4752-L4755). 옮기는 것은 포인터 두 개뿐이라 자는 task가 몇 개든 비용이 같습니다.

![tick이 0xFFFFFFF0일 때 B는 지금 보는 list에, 0을 지나 깨어날 C와 A는 다른 list에 있다. tick이 0이 되면 두 list의 역할이 바뀌어 C와 A가 있는 list를 보게 된다](/images/blog/rtos/diagrams/part2-02-two-lists.svg)

각 list 안에서는 모든 값이 같은 바퀴에 있으므로 크기 비교가 언제나 맞습니다. 이것이 커널이 0을 넘기는 방법의 전부입니다.

### 실제 커널에서 확인합니다

FreeRTOS V11.2.0의 `tasks.c`를 PC에서 돌렸습니다. 시작 tick을 `0xFFFFFFF0`으로 두고 A, B, C를 32, 5, 20 tick씩 재웠습니다. `now`는 지금 보는 list, `after 0`은 다른 list이고, `@` 뒤는 깨어날 tick입니다(16진수).

```text
$ ./lists
fffffff0 A sleeps 32    run B     now -  after 0 A@10  next ffffffff
fffffff0 B sleeps 5     run C     now B@fffffff5  after 0 A@10  next fffffff5
fffffff0 C sleeps 20    run IDLE  now B@fffffff5  after 0 C@4 A@10  next fffffff5
fffffff5 time is up     run B     now -  after 0 C@4 A@10  next ffffffff
00000000 lists swapped  run B     now C@4 A@10  after 0 -  next 4
00000004 time is up     run B     now A@10  after 0 -  next 10
00000010 time is up     run A     now -  after 0 -  next ffffffff
```

C는 A보다 늦게 잠들었지만 먼저 깨어나므로 앞에 섰습니다. 셋 다 요청한 만큼 자고 깨어났습니다. tick 4에서 C가 깼는데 계속 B가 도는 것은 B의 우선순위가 더 높아서입니다. **시간이 다 됐다는 것은 돌 준비가 됐다는 뜻이지, 바로 돈다는 뜻이 아닙니다.**

### tick마다 하는 일

마지막 열의 `next`가 `xNextTaskUnblockTime`입니다. 맨 앞 task가 깨어날 시각을 따로 적어 둔 값이고, tick 인터럽트는 보통 이것 하나만 비교합니다. 그 시각이 되면 [`xTaskIncrementTick()`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L4767-L4822)이 이 반복문에 들어갑니다. 주석과 선점 판정은 뺐습니다.

```c
for( ; ; )
{
    if( listLIST_IS_EMPTY( pxDelayedTaskList ) != pdFALSE )
    {
        xNextTaskUnblockTime = portMAX_DELAY;
        break;
    }
    pxTCB = listGET_OWNER_OF_HEAD_ENTRY( pxDelayedTaskList );
    xItemValue = listGET_LIST_ITEM_VALUE( &( pxTCB->xStateListItem ) );
    if( xConstTickCount < xItemValue )
    {
        xNextTaskUnblockTime = xItemValue;              /* nothing to do before this tick */
        break;
    }
    listREMOVE_ITEM( &( pxTCB->xStateListItem ) );
    if( listLIST_ITEM_CONTAINER( &( pxTCB->xEventListItem ) ) != NULL )
        listREMOVE_ITEM( &( pxTCB->xEventListItem ) );  /* it timed out: stop waiting */
    prvAddTaskToReadyList( pxTCB );
}
```

깰 task가 없는 tick은 비교 한 번으로 끝나고, 같은 tick에 여러 개가 깨면 그 수만큼 반복합니다. 주기가 10, 20, 50 ms인 task를 같은 순간에 시작시키면 100 ms마다 한꺼번에 깨어나 그 tick만 길어집니다. 시작을 1 tick씩 어긋나게 하면 나뉩니다.

## 내 코드에는 list가 하나뿐입니다

heartbeat 코드로 돌아갑니다. `deadline`은 커널이 한 줄에 세우지 않으려던 바로 그 값, 0을 넘을 수 있는 절대 시각입니다. 어떻게 틀리는지는 0 근처에서 언제 확인하느냐에 달렸습니다.

- **`deadline`이 0을 넘었을 때.** 값이 작아져서 `now < deadline`이 곧바로 거짓이 됩니다. tick이 0이 될 때까지 30 ms마다 계속 보냅니다.
- **`deadline`은 0 바로 앞인데 그 사이에 확인하지 못했을 때.** `deadline`이 `0xFFFFFFF6`이고 확인은 `0xFFFFFFEC`와 `0x0000000A`에 했습니다. 두 번 다 `now < deadline`이 참입니다. 다시 `0xFFFFFFF6`이 될 때까지, 곧 **49.7일 동안 보내지 않습니다.**

켠 시각을 1 tick씩 바꾼 장비 1,020대를 만들어 실제 커널에서 0을 넘겨 봤습니다. 1,020은 실제로 보내는 간격입니다. 30의 배수로만 확인하니 1,000 tick을 넘긴 첫 확인이 1,020 tick째입니다.

```text
$ ./heartbeat
of 1020 devices: 1000 send too often (up to 33 extra), 20 fall silent, 0 as intended
```

**한 대도 제대로 넘기지 못했습니다.** 대부분은 1초 안에 최대 33번을 더 보내고 스스로 나아서 아무도 모릅니다. 51대 가운데 한 대(20/1,020)만 조용해집니다. 그 한 대를 49.7일치 더 돌렸습니다.

```text
$ ./heartbeat long
first 10 s: 1 sends
next 49.7 days: 0 sends
next 30 s: 12 sends
```

49.7일 동안 한 번도 보내지 않다가, tick이 옛 `deadline`에 다시 닿은 뒤에야 보내기 시작했습니다. 정상이라면 30초에 29번쯤입니다. 현장에서는 그 전에 누군가 재부팅하므로 원인을 찾을 단서가 사라집니다.

### 시각이 아니라 지난 시간을 비교합니다

```c
static int by_elapsed( void )
{
    if( xTaskGetTickCount() - last < PERIOD ) return 0;
    last = xTaskGetTickCount();
    return 1;
}
```

부호 없는 뺄셈은 0을 넘어도 맞습니다. `last`가 `0xFFFFFFF0`이고 지금이 `0x00000004`이면 차이는 20입니다. 같은 1,020대에서 이 함수의 결과를 기준으로 앞의 수를 셌습니다. 이쪽은 0을 넘을 때도 보내는 간격이 그대로 1,020 tick입니다.

직접 비교하지 않는 방법도 있습니다. 상황에 맞춰 고릅니다.

| 하려는 일 | 쓸 것 |
|---|---|
| 일정한 주기로 돌기 | `xTaskDelayUntil()`. 0을 넘는 경우를 [안에서 처리함](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L2388-L2417) |
| 여러 번 기다리면서 전체 시간을 제한하기 | `vTaskSetTimeOutState()`와 `xTaskCheckForTimeOut()`. 남은 시간을 다시 계산해 줌 |
| 다른 일을 하다가 때가 됐는지 확인하기 | `now - last >= PERIOD` |

뺄셈에도 조건이 있습니다.

- **두 확인 사이가 한 바퀴보다 짧아야 합니다.** 32비트 1 kHz라면 49.7일입니다. 더 긴 시간은 64비트로 세거나 날짜로 다룹니다. 미래의 시각과 비교하는 방식은 한계가 그 절반인 24.8일입니다([Modern Recipes 4-06](/blog/embedded/modern-recipes/part4-06-systick-timer)).
- **tick이 16비트이면 결과를 다시 16비트로 바꿉니다.** 한 바퀴가 65.5초로 짧고, C는 `uint16_t`끼리의 뺄셈을 `int`로 합니다. 위의 예라면 20이 아니라 -65,516이 되어 영영 때가 되지 않습니다. `( TickType_t )( now - last ) >= period`로 씁니다.

### 49일을 기다리지 않고 시험합니다

FreeRTOS는 시작 tick을 [`configINITIAL_TICK_COUNT`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/FreeRTOS.h#L2899-L2900)로 정합니다. 시험용 빌드의 `FreeRTOSConfig.h`에 이 줄을 넣으면 켤 때마다 1분 뒤에 0을 넘깁니다.

```c
#define configINITIAL_TICK_COUNT  ( ( TickType_t ) 0 - 60000 )   /* wraps one minute after boot */
```

Linux도 같은 까닭으로 `jiffies`를 [부팅 5분 뒤에 0을 넘기도록](https://github.com/torvalds/linux/blob/v6.12/include/linux/jiffies.h#L316-L320) 시작합니다. 조용해지는 장비는 51대 가운데 한 대였으니 한 번 켜 보고 통과했다고 믿지 않습니다. 시작값을 조금씩 바꿔 여러 번 돌리고, 코드에서 `xTaskGetTickCount()`를 `<`나 `>=`로 바로 비교하는 곳을 검색합니다.

## 얼마나 오래 자는지는 어디에 걸려 있나

기다리는 방법에 따라 task가 걸리는 list가 다릅니다. task의 상태를 적은 구조체인 TCB(Task Control Block)에는 list에 거는 고리가 둘 있어서([2-01](/blog/embedded/rtos/practical-internals/part2-01-ready-list)) 두 곳에 함께 걸릴 수 있습니다.

| 부른 것 | `xStateListItem` | `xEventListItem` | 깨우는 것 |
|---|---|---|---|
| `vTaskDelay( 100 )` | delayed list | 없음 | 시간 |
| `xQueueReceive( q, &x, 100 )` | delayed list | queue의 대기 list | 데이터 또는 시간. 먼저 온 쪽이 둘 다 뗌 |
| `xQueueReceive( q, &x, portMAX_DELAY )` | **suspended list** | queue의 대기 list | 데이터만 |
| `vTaskSuspend( h )` | suspended list | 없음 | `vTaskResume()` |

셋째 줄에 주의합니다. `INCLUDE_vTaskSuspend`가 1이면 `portMAX_DELAY`는 "49.7일"이 아니라 "영원히"이고, 시간을 확인하는 list에 아예 들어가지 않습니다. 0으로 두면 delayed list에 들어가 49.7일 뒤에 timeout으로 돌아올 수 있습니다. 그래서 무한 대기라도 반환값은 확인합니다.

software timer도 [같은 방식의 list 두 개](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/timers.c#L143-L146)를 따로 씁니다. 자세한 것은 [4-09](/blog/embedded/rtos/practical-internals/part4-09-software-timer)에 있습니다.

### `vTaskSuspendAll()`로 멈춘 동안

스케줄러를 멈추면 tick 인터럽트는 list를 건드리지 않고 [밀린 tick 수만 셉니다](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L4958). `xTaskResumeAll()`이 [그 수만큼 `xTaskIncrementTick()`을 다시 불러](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L4040-L4118) 따라잡습니다. 시간은 잃지 않지만, 50 tick을 멈췄다면 깨우기도 그만큼 늦고 50번의 일이 한꺼번에 몰립니다.

## 줄 서는 비용

`vListInsert()`는 앞에서부터 한 명씩 지나가며 자리를 찾습니다. Arm GCC 14.2로 Cortex-M4용 `-O2` 빌드를 하면 한 명을 지나는 데 명령 다섯 개입니다.

```text
48:  mov    r4, r3
4a:  ldr    r3, [r3, #4]      ; next item
4c:  ldr    r2, [r3, #0]      ; its wake-up tick
4e:  cmp    r2, r5
50:  bls.n  48
```

자는 task가 20개이고 내가 맨 뒤라면 100개 남짓입니다. 100 MHz에서 몇 마이크로초이므로 보통은 문제가 아닙니다. task가 수백 개이거나, 짧은 timeout으로 자주 기다리면서 실제로는 거의 timeout이 나지 않는 구조라면 따져 봅니다. 같은 tick에 깨어날 task가 이미 있으면 그 뒤에 서므로, 우선순위까지 같으면 먼저 잠든 쪽이 먼저 돕니다.

list 자체의 메모리는 작습니다. 32비트 포인터와 32비트 tick, `configUSE_LIST_DATA_INTEGRITY_CHECK_BYTES` 0일 때의 바이트 수입니다.

| 설정 | `ListItem_t` | `MiniListItem_t` | `List_t` |
| --- | ---: | ---: | ---: |
| `configUSE_MINI_LIST_ITEM` 1(기본값) | 20 | 12 | 20 |
| `configUSE_MINI_LIST_ITEM` 0 | 20 | 20 | 28 |

`ListItem_t`가 고리이고 task마다 두 개, 곧 40바이트가 TCB에 들어 있습니다. `List_t`는 우선순위마다 하나씩 있습니다. 끝을 알리는 표시(`xListEnd`)는 값이 `portMAX_DELAY`라 줄에서 언제나 맨 뒤입니다.

## 자주 하는 실수

> ⚠️ `vTaskDelay( 1 )`이 1 ms를 보장한다고 생각합니다

다음 tick에 깨어나므로 tick 직전에 부르면 거의 바로 돌아옵니다. 적어도 1 ms를 쉬려면 2를 줍니다. `vTaskDelay( 0 )`은 자지 않고 [양보만 합니다](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L2465). [2-08](/blog/embedded/rtos/practical-internals/part2-08-tick-timer)에서 자세히 다룹니다.

> ⚠️ `vListInsert()`에서 멈춘 것을 list의 버그로 봅니다

반복문이 끝나지 않거나 HardFault가 나면 list를 망가뜨린 범인은 대개 다른 곳에 있습니다. [커널의 주석](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/list.c#L165-L188)은 스택 넘침, 인터럽트 우선순위 설정, 인터럽트에서 `FromISR`이 아닌 함수를 부른 것부터 보라고 합니다. `configASSERT()`를 켜 두면 더 가까운 곳에서 잡힙니다.

## 정리

- 커널은 깨어날 시각 순으로 줄을 세우고 tick마다 맨 앞만 봅니다.
- 0을 넘는 시각은 다른 list에 두고, tick이 0이 될 때 두 list를 맞바꿉니다.
- 내 코드에서는 `now - last >= PERIOD`로 지난 시간을 비교합니다. `now >= deadline`은 1,020대 모두에서 틀렸습니다.
- `configINITIAL_TICK_COUNT`로 0을 넘기는 순간을 시험에 넣습니다.

깨어난 task가 바로 도는 것은 아닙니다. [다음 편](/blog/embedded/rtos/practical-internals/part2-03-scheduler-algorithm)은 준비된 task 가운데 하나를 고르는 `vTaskSwitchContext()`를 다룹니다.

## 직접 돌려 보기

[2-01](/blog/embedded/rtos/practical-internals/part2-01-ready-list#재현-커널을-pc에서-돌리기)의 `FreeRTOSConfig.h`를 그대로 씁니다. `host.h`가 커널을 통째로 포함하고, `tick()`이 타이머 인터럽트를 대신합니다. task의 코드는 실행되지 않습니다. `vTaskDelay()`는 `pxCurrentTCB`를 재우므로 `main()`이 그 task인 것처럼 부릅니다. 걸린 시간은 이 방법으로 알 수 없습니다.

```c title="host.h"
/* The real FreeRTOS kernel on a PC: tick() is the timer interrupt, pxCurrentTCB is "the task that runs". */
#include <stdio.h>
#include <stdlib.h>
#include "tasks.c"

void *pvPortMalloc( size_t n ) { return calloc( 1, n ); }
void vPortFree( void *p ) { free( p ); }
StackType_t *pxPortInitialiseStack( StackType_t *top, TaskFunction_t f, void *arg ) { return top; }
BaseType_t xPortStartScheduler( void ) { return pdTRUE; }
void vPortEndScheduler( void ) { }
void request_switch( void ) { vTaskSwitchContext(); }
static void body( void *arg ) { }
static void tick( void ) { if( xTaskIncrementTick() ) request_switch(); }
```

```c title="lists.c"
#include "host.h"

static void show_list( const char *name, const List_t *l )
{
    printf( "  %s", name );
    if( listLIST_IS_EMPTY( l ) ) printf( " -" );
    for( ListItem_t *i = listGET_HEAD_ENTRY( l ); i != listGET_END_MARKER( l ); i = listGET_NEXT( i ) )
        printf( " %s@%x", ( ( TCB_t * ) listGET_LIST_ITEM_OWNER( i ) )->pcTaskName,
                ( unsigned ) listGET_LIST_ITEM_VALUE( i ) );
}
static void show( const char *event )
{
    printf( "%08x %-14s run %-4s", ( unsigned ) xTickCount, event, pxCurrentTCB->pcTaskName );
    show_list( "now", pxDelayedTaskList );
    show_list( "after 0", pxOverflowDelayedTaskList );
    printf( "  next %x\n", ( unsigned ) xNextTaskUnblockTime );
}

int main( void )
{
    xTaskCreate( body, "A", 128, NULL, 3, NULL );
    xTaskCreate( body, "B", 128, NULL, 2, NULL );
    xTaskCreate( body, "C", 128, NULL, 1, NULL );
    vTaskStartScheduler();
    vTaskDelay( 32 );   show( "A sleeps 32" );
    vTaskDelay( 5 );    show( "B sleeps 5" );
    vTaskDelay( 20 );   show( "C sleeps 20" );
    for( int i = 0; i < 32; i++ )
    {
        UBaseType_t asleep = pxDelayedTaskList->uxNumberOfItems;
        tick();
        if( xTickCount == 0 ) show( "lists swapped" );
        else if( pxDelayedTaskList->uxNumberOfItems != asleep ) show( "time is up" );
    }
}
```

`heartbeat.c`는 켠 시각을 바꾸려고 tick을 직접 고쳐 씁니다. 자는 task가 없을 때라 괜찮지만, 실제 펌웨어에서 할 일은 아닙니다.

```c title="heartbeat.c"
#include "host.h"
enum { PERIOD = 1000, LOOP = 30 };

static TickType_t deadline, last;

static int by_deadline( void )            /* wrong: compares two points in time */
{
    if( xTaskGetTickCount() < deadline ) return 0;
    deadline = xTaskGetTickCount() + PERIOD;
    return 1;
}
static int by_elapsed( void )             /* right: compares two lengths of time */
{
    if( xTaskGetTickCount() - last < PERIOD ) return 0;
    last = xTaskGetTickCount();
    return 1;
}

static const TCB_t *beat;
static void start( unsigned before )      /* this many ticks before the count returns to 0 */
{
    xTickCount = ( TickType_t ) 0 - before;
    deadline = last = xTickCount;
}
static int sends( int ( *due )( void ), uint64_t ticks )
{
    int sent = 0;
    for( uint64_t t = 0; t < ticks; )
    {
        sent += due();                    /* the body of the task's endless loop */
        vTaskDelay( LOOP );
        do { tick(); t++; } while( pxCurrentTCB != beat );
    }
    return sent;
}

int main( int argc, char **argv )
{
    xTaskCreate( body, "beat", 128, NULL, 1, NULL );
    vTaskStartScheduler();
    beat = pxCurrentTCB;

    if( argc > 1 )                        /* one device, from its last send to its next one */
    {
        start( 1010 );
        printf( "first 10 s: %d sends\n", sends( by_deadline, 10000 ) );
        printf( "next 49.7 days: %d sends\n", sends( by_deadline, 4294940000u ) );
        printf( "next 30 s: %d sends\n", sends( by_deadline, 30000 ) );
        return 0;
    }
    int extra = 0, silent = 0, same = 0, most = 0;
    for( unsigned boot = 0; boot < 1020; boot++ )             /* every phase of one send period */
    {
        start( 5000 + boot );
        int right = sends( by_elapsed, 15000 + boot );        /* until 10 s after the wrap */
        start( 5000 + boot );
        int wrong = sends( by_deadline, 15000 + boot );
        if( wrong < right ) silent++; else if( wrong > right ) extra++; else same++;
        if( wrong - right > most ) most = wrong - right;
    }
    printf( "of 1020 devices: %d send too often (up to %d extra), %d fall silent, %d as intended\n",
            extra, most, silent, same );
}
```

```bash
git clone --depth 1 -b V11.2.0 https://github.com/FreeRTOS/FreeRTOS-Kernel.git
FLAGS="-std=c11 -O2 -I. -IFreeRTOS-Kernel/include -IFreeRTOS-Kernel"
eval clang $FLAGS -DconfigINITIAL_TICK_COUNT=0xFFFFFFF0u lists.c FreeRTOS-Kernel/list.c -o lists
eval clang $FLAGS heartbeat.c FreeRTOS-Kernel/list.c -o heartbeat
./lists
./heartbeat
./heartbeat long        # 49.7 days of ticks: about 10 s on an M2 Pro
```

list의 크기는 이 파일을 보드용 설정으로 컴파일해 확인합니다. 값이 다르면 컴파일이 멈춥니다.

```c title="list-sizes.c"
#include "FreeRTOS.h"
#include "list.h"
_Static_assert(sizeof(void *) == 4 && sizeof(TickType_t) == 4, "ARM32/tick32 probe");
_Static_assert(sizeof(ListItem_t) == 20, "integrity=0 ListItem");
#if configUSE_MINI_LIST_ITEM == 1
_Static_assert(sizeof(MiniListItem_t) == 12 && sizeof(List_t) == 20, "mini sentinel");
#else
_Static_assert(sizeof(MiniListItem_t) == 20 && sizeof(List_t) == 28, "full sentinel");
#endif
char observed_list_size[sizeof(List_t)];
```

## 근거 자료

- [FreeRTOS V11.2.0 `tasks.c`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c): 두 list 교환(L264), 주기 대기(L2366), tick 처리(L4725), timeout 확인(L5587), 잠들기(L8579)
- [`list.c`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/list.c): `vListInsert()`. [`list.h`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/list.h#L144-L179): 구조체
- [Linux v6.12 `jiffies.h`](https://github.com/torvalds/linux/blob/v6.12/include/linux/jiffies.h): `INITIAL_JIFFIES`, `time_after()`

## 관련 항목

- [2-01: Ready List 자료구조](/blog/embedded/rtos/practical-internals/part2-01-ready-list) — 깨어난 task가 가는 곳, 멈춘 보드에서 task가 걸린 list 확인하기
- [2-08: Tick과 타이머](/blog/embedded/rtos/practical-internals/part2-08-tick-timer) — tick을 만드는 장치와 대기 시간의 오차
- [2-09: Tickless 모드](/blog/embedded/rtos/practical-internals/part2-09-tickless) — `xNextTaskUnblockTime`까지 tick 없이 자기
