---
title: "Ready List 자료구조 분석 — Linked List·Bitmap·O(1) Scheduler"
slug: "embedded/rtos/practical-internals/part2-01-ready-list"
date: 2026-05-05T09:11:00
description: "CMSIS-RTOS2가 우선순위를 56개로 고정하면 FreeRTOS의 task 전환이 느려지는지, 실제 tasks.c를 PC에서 돌려 확인합니다. generic 검색과 bitmap 선택의 비용을 비교하고 우선순위 번호를 정하는 기준을 세웁니다."
series: "Practical RTOS Internals"
seriesOrder: 11
tags: [scheduler, ready-list, bitmap, linked-list, o1]
topics: ["embedded", "embedded/rtos"]
---

## 한 줄 요약

> **우선순위 수를 늘려서 느려지는 것은 bitmap을 쓰지 못할 때뿐이고, 그때도 비용은 우선순위의 개수보다 번호 사이의 간격이 정합니다.** bitmap을 쓰면 32개까지 간격과 상관없이 같은 시간에 찾습니다.

## 어떤 문제를 푸는가

CMSIS-RTOS2는 여러 RTOS를 같은 함수로 부르도록 Arm이 정한 API입니다. STM32 프로젝트에 이 API를 켰더니 `FreeRTOSConfig.h`에 이런 두 줄이 있습니다.

```c
#define configMAX_PRIORITIES                     56
#define configUSE_PORT_OPTIMISED_TASK_SELECTION  0
```

우선순위는 세 개만 쓰는데 56개를 잡아 놓았고, 이름에 "optimised"가 들어간 옵션은 꺼져 있습니다. 32로 줄이고 옵션을 켜 보니 빌드가 멈춥니다. CMSIS-RTOS2를 FreeRTOS 위에 올려 주는 코드가 두 값을 확인하기 때문입니다([CMSIS-FreeRTOS v11.2.0 `freertos_os2.h` L345-L360](https://github.com/ARM-software/CMSIS-FreeRTOS/blob/v11.2.0/CMSIS/RTOS2/FreeRTOS/Include/freertos_os2.h#L345-L360)).

```c
#if (configMAX_PRIORITIES != 56)
  #error "Definition configMAX_PRIORITIES must equal 56 to implement Thread Management API."
#endif
#if (configUSE_PORT_OPTIMISED_TASK_SELECTION != 0)
  #error "Definition configUSE_PORT_OPTIMISED_TASK_SELECTION must be zero to implement Thread Management API."
#endif
```

이 설정 때문에 task 전환이 느려질까요? 느려진다면 얼마나 느려지고, 줄일 방법이 있을까요? 답은 커널이 돌 준비가 된 task를 어떻게 모아 두고 어떻게 고르는지에 있습니다. 이 글은 FreeRTOS V11.2.0의 단일 코어 구성을 봅니다.

## 우선순위마다 줄을 하나씩 세웁니다

스케줄러는 전환할 때마다 같은 질문에 답합니다. 지금 돌 수 있는 task 중 우선순위가 가장 높은 것은 무엇인가. 줄 하나에 모두 세우고 우선순위 순으로 정렬하면 고르기는 쉽습니다. 대신 task가 깨어날 때마다 자기 자리를 찾아 줄을 훑어야 합니다.

FreeRTOS는 우선순위마다 list를 따로 둡니다([`tasks.c` L475](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L475)).

```c
List_t pxReadyTasksLists[ configMAX_PRIORITIES ];
```

이것이 ready list입니다. 깨어난 task는 자기 우선순위의 list에 바로 들어갑니다. 넣는 함수 `vListInsertEnd()`와 빼는 함수 `uxListRemove()`는 앞뒤 포인터만 고치므로, task가 몇 개든 걸리는 시간이 같습니다([`list.c`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/list.c)).

남은 일은 비어 있지 않은 list 가운데 가장 높은 것을 찾는 것입니다. FreeRTOS에는 두 방법이 있고 `configUSE_PORT_OPTIMISED_TASK_SELECTION`이 고릅니다.

![우선순위 26의 task가 잠든 뒤 다음 task를 찾는 두 방법. 왼쪽은 빈 list 26과 25를 지나 24에 멈춘다. 오른쪽은 bitmap에서 앞에 있는 0이 7개임을 세어 31에서 7을 빼고 24를 바로 얻는다](/images/blog/rtos/diagrams/part2-01-ready-list-bitmap.svg)

## 0이면 한 칸씩 내려갑니다

값이 0이면 C만으로 된 방법을 씁니다. generic 방식이라고 부르겠습니다. `uxTopReadyPriority`에 ready task가 있을 만한 가장 높은 우선순위를 적어 두고, 거기서부터 빈 list를 지나 내려갑니다. 원본 매크로([`tasks.c` L194-L208](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L194-L208))를 함수 모양으로 풀면 다음과 같습니다.

```c
UBaseType_t top = uxTopReadyPriority;
while( listLIST_IS_EMPTY( &pxReadyTasksLists[ top ] ) )
{
    configASSERT( top );                /* the idle task keeps list 0 occupied */
    --top;
}
listGET_OWNER_OF_NEXT_ENTRY( pxCurrentTCB, &pxReadyTasksLists[ top ] );
uxTopReadyPriority = top;               /* start here next time */
```

`listGET_OWNER_OF_NEXT_ENTRY()`는 그 list에서 지난번에 고른 task의 다음 task를 `pxCurrentTCB`에 넣습니다. 그래서 우선순위가 같은 task끼리는 고를 때마다 차례가 넘어갑니다([2-03](/blog/embedded/rtos/practical-internals/part2-03-scheduler-algorithm)).

마지막 줄이 중요합니다. 내려간 자리를 기억하므로 다음 전환은 거기서 시작합니다. 더 높은 task가 깨어나면 `prvAddTaskToReadyList()`가 값을 다시 올립니다. 그러니 매번 56칸을 훑는 것이 아닙니다. **가장 높은 list가 방금 비었을 때만, 그다음 task까지의 간격만큼** 내려갑니다.

### 커널을 PC에서 돌려 세어 봅니다

말로만 확인하기에는 상태가 여럿이라 실제 `tasks.c`를 PC에서 돌렸습니다. task의 코드는 실행하지 않고, 커널 함수만 차례로 부르면서 list의 내용과 건너뛴 칸 수를 출력합니다. `sensor`와 `log`는 CMSIS-RTOS2의 `osPriorityNormal`인 24, `control`은 `osPriorityRealtime`인 48입니다. 전체 코드는 [글 끝](#재현-커널을-pc에서-돌리기)에 있습니다.

```text
$ ./ready-probe
start                  run control  top 48  ready  48: control  24: sensor log  0: IDLE
  switch: 24 empty lists skipped
control sleeps 2       run sensor   top 24  ready  24: sensor log  0: IDLE
  switch: 0 empty lists skipped
tick 1                 run log      top 24  ready  24: sensor log  0: IDLE
  switch: 0 empty lists skipped
tick 2                 run control  top 48  ready  48: control  24: sensor log  0: IDLE
  switch: 24 empty lists skipped
control sleeps 10      run sensor   top 24  ready  24: sensor log  0: IDLE
  switch: 0 empty lists skipped
sensor sleeps 10       run log      top 24  ready  24: log  0: IDLE
  switch: 24 empty lists skipped
log sleeps 10          run IDLE     top  0  ready  0: IDLE
```

`run`이 고른 task, `top`이 `uxTopReadyPriority`, `ready` 뒤가 각 list의 내용입니다. 세 가지를 볼 수 있습니다.

- **돌고 있는 task도 ready list에 있습니다.** 첫 줄에서 `control`은 돌고 있으면서 48번 list에도 있습니다. 잠들어야 빠집니다.
- **내려가는 것은 list가 비었을 때뿐입니다.** `control`이 잠들 때 48에서 24로 24칸을 지났습니다. tick마다 `sensor`와 `log`가 번갈아 돌 때는 0칸입니다. 같은 24번 list에서 다음 task를 집기만 하기 때문입니다.
- **깨어날 때는 훑지 않습니다.** tick 2에서 `control`이 깨어나자 `top`이 바로 48이 됐습니다.

### 그래서 얼마나 느린가

한 칸을 지나는 데 드는 명령을 셉니다. `tasks.c`를 arm-none-eabi-gcc 16.2.0 `-mcpu=cortex-m4 -O2`, `configMAX_PRIORITIES 56`으로 컴파일해 `vTaskSwitchContext()`의 반복문만 옮겼습니다. `configASSERT`는 정의하지 않았습니다.

```text
     882:	ldr.w	r1, [r2, #-20]!
     886:	subs	r3, #1
     888:	cmp	r1, #0
     88a:	beq.n	882 <vTaskSwitchContext+0x2e>
```

한 칸에 명령 네 개입니다. `List_t`가 20바이트라 주소를 20씩 줄이며 list의 task 수를 읽습니다. 위의 24칸이면 96개이고, 가장 먼 55칸이면 220개입니다.

명령 하나를 1~2 cycle로 가정하면 96개는 168 MHz에서 0.6~1.1 µs입니다. 1 ms마다 도는 `control`이 잠들 때 한 번씩 든다면 CPU의 0.1% 정도입니다. 대개는 문제가 되지 않습니다. 주기가 수십 µs인 task라면 이야기가 달라지므로 보드에서 재 봅니다. 재는 방법은 [2-10](/blog/embedded/rtos/practical-internals/part2-10-scheduler-latency)에 있습니다.

### 번호를 붙이면 줄어듭니다

CMSIS-RTOS2를 쓰면 56과 0은 바꿀 수 없습니다. 바꿀 수 있는 것은 task의 번호입니다. `control`을 `osPriorityRealtime`(48) 대신 `osPriorityNormal2`(26)로 옮겨도 `sensor`와 `log`보다 높은 것은 같습니다. 같은 프로그램에 26을 넣어 돌리면 처음 세 줄이 이렇게 바뀝니다.

```text
$ ./ready-probe 26
start                  run control  top 26  ready  26: control  24: sensor log  0: IDLE
  switch: 2 empty lists skipped
control sleeps 2       run sensor   top 24  ready  24: sensor log  0: IDLE
```

24칸이 2칸이 됐습니다. 우선순위는 순서만 맞으면 되므로 이름에 끌려 멀리 띄울 이유가 없습니다. 다만 모두 잠들어 IDLE로 갈 때의 24칸은 남습니다. 그때는 할 일이 없으므로 급한 task가 늦어지지 않습니다.

RAM도 조금 듭니다. 32비트 Cortex-M에서 `List_t`는 20바이트이므로([2-02](/blog/embedded/rtos/practical-internals/part2-02-blocked-list)의 크기 표) 56개면 1,120바이트입니다. 우선순위를 8개만 쓰는 프로젝트라면 160바이트입니다.

## 1이면 bitmap에서 한 번에 찾습니다

CMSIS-RTOS2를 쓰지 않고 FreeRTOS API를 직접 부른다면 1로 둘 수 있습니다. Cortex-M3·M4 포트는 정의하지 않았을 때의 기본값도 1입니다([`ARM_CM4F/portmacro.h` L144-L172](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM4F/portmacro.h#L144-L172)).

이때 `uxTopReadyPriority`의 뜻이 바뀝니다. 숫자 하나가 아니라 32비트 bitmap이고, bit 24가 1이면 우선순위 24에 ready task가 있습니다. 넣을 때 bit를 켜고, 빼서 list가 비면 끕니다. 아래의 `|=`와 `&=`는 값을 읽어 고친 뒤 다시 쓰는 동작이라 중간에 끊기면 bit를 잃을 수 있습니다. 그래서 커널은 critical section 안이나 스케줄러를 멈춘 동안에만 ready bitmap을 바꿉니다.

```c
#define portRECORD_READY_PRIORITY( uxPriority, uxReadyPriorities )  ( uxReadyPriorities ) |= ( 1UL << ( uxPriority ) )
#define portRESET_READY_PRIORITY( uxPriority, uxReadyPriorities )   ( uxReadyPriorities ) &= ~( 1UL << ( uxPriority ) )
#define portGET_HIGHEST_PRIORITY( uxTopPriority, uxReadyPriorities ) \
    uxTopPriority = ( 31UL - ( uint32_t ) ucPortCountLeadingZeros( ( uxReadyPriorities ) ) )
```

가장 높은 bit는 CLZ(Count Leading Zeros) 명령이 찾습니다. 맨 앞에서부터 이어지는 0의 개수를 세는 명령이라, 31에서 빼면 가장 높은 우선순위가 나옵니다. 같은 `tasks.c`를 이 옵션으로 컴파일하면 반복문이 있던 자리가 이렇게 바뀝니다.

```text
     8c8:	clz	r3, r3
     8cc:	uxtb	r3, r3
     8ce:	rsb	r3, r3, #31
```

찾는 일은 `clz`와 `rsb`가 하고, `uxtb`는 결과를 8비트 변수에 담느라 붙은 명령입니다. 31에서 0으로 내려가든 5에서 4로 내려가든 세 명령이면 됩니다. 우선순위와 task가 몇 개든 고르는 시간이 같아서 이런 방식을 O(1) scheduler라고 부릅니다. bitmap이 0이면 CLZ가 32를 돌려 엉뚱한 번호가 나오지만, IDLE이 늘 bit 0을 켜 두므로 그런 일은 없습니다.

대신 조건이 둘 있습니다.

| 조건 | 어기면 |
|---|---|
| `configMAX_PRIORITIES`가 32 이하 | `portmacro.h`가 `#error`로 멈춤 |
| CLZ 명령이 있는 코어(Cortex-M3·M4·M7·M33 등) | Cortex-M23 포트는 `#error`([`portmacrocommon.h` L559](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM23_NTZ/non_secure/portmacrocommon.h#L559)), Cortex-M0 포트는 `implicit declaration of function 'portRECORD_READY_PRIORITY'` 등 오류 세 개 |

Cortex-M0의 오류 메시지는 원인을 알려 주지 않습니다. 이 포트에는 위의 매크로 세 개가 아예 없어서 나는 오류이므로, 옵션을 0으로 두거나 지우면 됩니다.

## 32개를 넘으면서 빠르게 찾으려면

bitmap을 두 단계로 쌓으면 됩니다. RT-Thread가 그렇게 합니다. 우선순위가 32개를 넘으면 8개씩 묶어, 어느 묶음에 ready task가 있는지를 32비트 변수에 적고 묶음 안의 자리는 8비트 표에 적습니다([v5.1.0 `scheduler_up.c` L94-L101](https://github.com/RT-Thread/rt-thread/blob/v5.1.0/src/scheduler_up.c#L94-L101)).

```c
number = __rt_ffs(rt_thread_ready_priority_group) - 1;
highest_ready_priority = (number << 3) + __rt_ffs(rt_thread_ready_table[number]) - 1;
```

두 번만 찾으면 되고, 묶음 32개에 8을 곱해 256개까지 됩니다. RT-Thread는 숫자가 작을수록 높은 우선순위라서 가장 높은 bit 대신 가장 낮은 bit(`ffs`, find first set)를 찾습니다. FreeRTOS의 코드를 옮길 때 자주 헷갈리는 부분입니다.

우선순위마다 list를 두는 것이 유일한 답도 아닙니다.

| 커널 | ready task를 담는 곳 | 고른 이유 |
|---|---|---|
| FreeRTOS V11.2.0 | 우선순위별 list, 선택은 generic 또는 bitmap | 넣고 빼는 시간이 일정함 |
| RT-Thread v5.1.0 | 우선순위별 list, 두 단계 bitmap | 256개까지 일정한 시간에 찾음 |
| Zephyr v3.7.0 | list 하나(`SCHED_DUMB`), red-black tree(`SCHED_SCALABLE`), 우선순위별 list(`SCHED_MULTIQ`) 중 선택 | ready task가 서넛이면 list 하나가 가장 작음([`kernel/Kconfig` L307-L340](https://github.com/zephyrproject-rtos/zephyr/blob/v3.7.0/kernel/Kconfig#L307-L340)) |
| Linux v6.12의 일반 task | red-black tree | 급한 task를 먼저 돌리는 대신 CPU를 고르게 나눔([`sched-eevdf.rst`](https://git.kernel.org/pub/scm/linux/kernel/git/torvalds/linux.git/tree/Documentation/scheduler/sched-eevdf.rst?h=v6.12)) |

Linux의 일반 task는 목표가 달라서 이 글의 질문에 해당하지 않습니다. v6.6부터는 CPU를 덜 받은 task 가운데 가상 마감이 가장 이른 것을 고르는 EEVDF(Earliest Eligible Virtual Deadline First)로 옮겨 가고 있습니다.

## 내 task가 어느 list에 있는지 보기

ready list를 알면 "우선순위를 올렸는데도 안 돈다"를 나눠 볼 수 있습니다. task가 ready인데 밀리는 것과, 아직 ready가 아닌 것은 고칠 곳이 다릅니다.

FreeRTOS의 task에는 list에 거는 고리가 두 개 있습니다. `xStateListItem`은 ready, 시간을 정한 대기, 중지 가운데 한 곳에 걸립니다. `xEventListItem`은 queue나 semaphore의 대기 list에 걸립니다. 고리마다 지금 걸린 list의 주소가 `pxContainer`에 들어 있습니다. 보드를 멈추고 GDB(GNU Debugger)에서 확인합니다. `h`는 `xTaskCreate()`가 준 handle입니다.

```text
(gdb) print ((TCB_t *)h)->uxPriority
(gdb) info symbol ((TCB_t *)h)->xStateListItem.pxContainer
(gdb) print pxCurrentTCB->pcTaskName
```

이 세 명령은 V11.2.0 소스의 필드 이름으로 적은 것이고, 보드나 QEMU에 GDB를 붙여 실행해 보지는 않았습니다. `pxReadyTasksLists`는 배열이라 `info symbol`이 이름 뒤에 `+ 480`처럼 바이트 거리를 붙일 것입니다. 이 출력 모양도 확인하지 못했습니다. 거리를 `List_t`의 크기 20으로 나누면 우선순위이므로, 480이면 24번 list입니다.

| `info symbol`이 가리키는 곳 | 뜻 | 다음에 볼 것 |
|---|---|---|
| `pxReadyTasksLists` | 돌 준비가 됐음 | 지금 도는 task의 우선순위. 더 높거나 같은 task가 CPU를 놓지 않는지 |
| `xDelayedTaskList1` 또는 `2` | 시간을 정하고 기다리는 중 | delay 값, timeout |
| `xSuspendedTaskList` | 중지됐거나 `portMAX_DELAY`로 기다리는 중 | `xEventListItem.pxContainer`가 0이 아니면 그 queue나 semaphore에 누가 주는지. 0이면 `vTaskSuspend()`를 불렀거나 task notification을 기다리는지 |

기다리던 일이 생기거나 시간이 다 되면 커널이 두 고리를 모두 떼고 ready list에 넣습니다. queue나 semaphore에서 여러 task가 기다리면 우선순위가 높은 task부터, 같으면 먼저 온 순서로 깨어납니다. `vTaskPlaceOnEventList()`가 우선순위 순으로 정렬해 넣기 때문입니다([`tasks.c` L5317](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L5317)). 다른 RTOS로 옮길 때는 이 순서를 다시 확인합니다. 먼저 온 순서로만 깨우는 커널이라면 가장 급한 task가 맨 뒤에 설 수 있습니다.

시간을 기다리는 list와 tick마다 그것을 확인하는 `xTaskIncrementTick()`의 반복문은 [2-02](/blog/embedded/rtos/practical-internals/part2-02-blocked-list)에서 봅니다.

## 정리

| 상황 | 설정 | 할 일 |
|---|---|---|
| FreeRTOS API를 직접 쓰고 코어가 Cortex-M3 이상 | 기본값(1), 우선순위 32개 이하 | 그대로 둠 |
| CMSIS-RTOS2를 씀 | 56과 0으로 고정 | 자주 도는 task들의 번호를 붙여 둠 |
| Cortex-M0·M23 | 0만 가능 | `configMAX_PRIORITIES`를 쓰는 만큼만 잡고 번호를 붙여 둠 |

처음의 두 줄은 실수로 꺼진 최적화가 아니라 우선순위 56개를 지원하려고 치른 값입니다. 그 값은 한 칸에 명령 네 개이고, 번호를 붙이면 대부분 사라집니다. 필요한 우선순위의 수는 [1-03](/blog/embedded/rtos/practical-internals/part1-03-scheduling-algorithms)처럼 서로 다른 주기의 수로 정합니다.

다음 편은 시간을 기다리는 task를 모아 두는 blocked list를 다룹니다.

## 재현: 커널을 PC에서 돌리기

파일 두 개를 만들고 FreeRTOS V11.2.0의 소스와 함께 컴파일합니다. 첫 파일은 설정과 포트를 겸합니다. 인터럽트를 막는 매크로는 비워 두고, PendSV가 할 일은 `request_switch()`가 대신합니다. 64비트 PC에서 돌리므로 구조체의 크기는 보드와 다르지만 list의 순서와 건너뛰는 칸 수는 같습니다.

```c title="FreeRTOSConfig.h"
/* Enough of a config and a port to run tasks.c on a PC. No task code ever runs. */
#include <assert.h>
#include <stdint.h>
#define configUSE_PREEMPTION                     1
#define configUSE_IDLE_HOOK                      0
#define configUSE_TICK_HOOK                      0
#define configUSE_TIMERS                         0
#define configTICK_RATE_HZ                       1000
#define configTICK_TYPE_WIDTH_IN_BITS            TICK_TYPE_WIDTH_32_BITS
#define configMINIMAL_STACK_SIZE                 128
#define configMAX_TASK_NAME_LEN                  16
#define configMAX_PRIORITIES                     56
#define configUSE_PORT_OPTIMISED_TASK_SELECTION  0
#define configASSERT( x )                        assert( x )
#define INCLUDE_vTaskDelay                       1
#define INCLUDE_vTaskSuspend                     1

typedef uintptr_t StackType_t;
typedef long BaseType_t;
typedef unsigned long UBaseType_t;
typedef uint32_t TickType_t;
#define portMAX_DELAY             0xffffffffUL
#define portPOINTER_SIZE_TYPE     uintptr_t
#define portSTACK_GROWTH          ( -1 )
#define portBYTE_ALIGNMENT        16
#define portDISABLE_INTERRUPTS()
#define portENABLE_INTERRUPTS()
#define portENTER_CRITICAL()
#define portEXIT_CRITICAL()
#define portYIELD()               request_switch()
#define portTASK_FUNCTION_PROTO( f, arg )  void f( void * arg )
#define portTASK_FUNCTION( f, arg )        void f( void * arg )
void request_switch( void );
```

두 번째 파일은 `tasks.c`를 통째로 포함합니다. 그래야 `static`인 ready list를 읽을 수 있습니다.

```c title="ready-probe.c"
#include <stdio.h>
#include <stdlib.h>
#include "tasks.c"                        /* gives access to the static ready lists */

void *pvPortMalloc( size_t n ) { return calloc( 1, n ); }
void vPortFree( void *p ) { free( p ); }
StackType_t *pxPortInitialiseStack( StackType_t *top, TaskFunction_t f, void *arg ) { return top; }
BaseType_t xPortStartScheduler( void ) { return pdTRUE; }
void vPortEndScheduler( void ) { }
static void body( void *arg ) { }

static void show( const char *event )
{
    printf( "%-22s run %-8s top %2lu  ready", event, pxCurrentTCB->pcTaskName, uxTopReadyPriority );
    for( int p = configMAX_PRIORITIES - 1; p >= 0; p-- )
    {
        const List_t *l = &pxReadyTasksLists[ p ];
        if( listLIST_IS_EMPTY( l ) ) continue;
        printf( "  %d:", p );
        for( ListItem_t *i = listGET_HEAD_ENTRY( l ); i != listGET_END_MARKER( l ); i = listGET_NEXT( i ) )
            printf( " %s", ( ( TCB_t * ) listGET_LIST_ITEM_OWNER( i ) )->pcTaskName );
    }
    putchar( '\n' );
}
void request_switch( void )               /* PendSV would do this on a Cortex-M */
{
    UBaseType_t before = uxTopReadyPriority;
    vTaskSwitchContext();
    printf( "  switch: %lu empty lists skipped\n", before - uxTopReadyPriority );
}
static void tick( void ) { if( xTaskIncrementTick() ) request_switch(); }

int main( int argc, char **argv )
{
    int top = argc > 1 ? atoi( argv[ 1 ] ) : 48;           /* osPriorityRealtime */
    xTaskCreate( body, "sensor",  128, NULL, 24, NULL );   /* osPriorityNormal */
    xTaskCreate( body, "log",     128, NULL, 24, NULL );   /* osPriorityNormal */
    xTaskCreate( body, "control", 128, NULL, top, NULL );
    vTaskStartScheduler();
    show( "start" );
    vTaskDelay( 2 );       show( "control sleeps 2" );     /* called as control */
    tick();                show( "tick 1" );
    tick();                show( "tick 2" );
    vTaskDelay( 10 );      show( "control sleeps 10" );
    vTaskDelay( 10 );      show( "sensor sleeps 10" );
    vTaskDelay( 10 );      show( "log sleeps 10" );
}
```

```bash
git clone --depth 1 -b V11.2.0 https://github.com/FreeRTOS/FreeRTOS-Kernel.git
clang -std=c11 -I. -IFreeRTOS-Kernel/include -IFreeRTOS-Kernel \
    ready-probe.c FreeRTOS-Kernel/list.c -o ready-probe
./ready-probe
./ready-probe 26
```

`vTaskDelay()`는 부른 쪽이 누구인지 묻지 않고 `pxCurrentTCB`를 재웁니다. 그래서 `main()`에서 불러도 지금 "돌고 있는" task가 잠든 것과 같은 일이 커널 안에서 일어납니다. task의 스택과 레지스터는 바꾸지 않으므로 전환에 걸리는 시간은 이 방법으로 알 수 없습니다.

## 1차 자료

- [FreeRTOS V11.2.0 `tasks.c`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c): generic 선택(L194), ready list(L475), 대기 list 삽입(L5317)
- [`ARM_CM4F/portmacro.h`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM4F/portmacro.h) L144-L172: bitmap 선택과 32개 제한
- [CMSIS-FreeRTOS v11.2.0 `freertos_os2.h`](https://github.com/ARM-software/CMSIS-FreeRTOS/blob/v11.2.0/CMSIS/RTOS2/FreeRTOS/Include/freertos_os2.h): 56개 요구
- [RT-Thread v5.1.0 `scheduler_up.c`](https://github.com/RT-Thread/rt-thread/blob/v5.1.0/src/scheduler_up.c), [Zephyr v3.7.0 `kernel/Kconfig`](https://github.com/zephyrproject-rtos/zephyr/blob/v3.7.0/kernel/Kconfig)

## 관련 항목

- [1-02: Task와 Thread 개념](/blog/embedded/rtos/practical-internals/part1-02-task-thread) — list의 고리 두 개를 담은 TCB
- [2-02: Blocked List 자료구조](/blog/embedded/rtos/practical-internals/part2-02-blocked-list) — ready list에서 빠진 task가 가는 곳
- [2-03: Scheduler 알고리즘 구현](/blog/embedded/rtos/practical-internals/part2-03-scheduler-algorithm) — 이 글의 선택을 부르는 `vTaskSwitchContext()` 전체
- [2-04: Context Switch 원리](/blog/embedded/rtos/practical-internals/part2-04-context-switch) — 고른 task로 레지스터를 바꾸는 단계
