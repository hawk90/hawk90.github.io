---
title: "FreeRTOS 소스 분석 — tasks.c·queue.c·port.c 추적"
slug: "embedded/rtos/practical-internals/part5-01-freertos-source"
date: 2026-05-08T09:46:00
description: "큐에 값을 보냈는데 더 높은 task가 바로 돌지 않습니다. PC에서 커널을 돌리며 debugger로 지나간 함수를 찍고, queue.c에서 tasks.c와 port 계층까지 그 길을 따라 읽습니다. 길이 끊긴 자리로 원인을 고르는 방법입니다."
series: "Practical RTOS Internals"
seriesOrder: 46
tags: [freertos, source-analysis, tasks, queue, port]
topics: ["embedded", "embedded/rtos"]
---

## 한 줄 요약

> **커널 소스는 파일 순서가 아니라 질문 하나를 따라 읽습니다.** 먼저 실행해서 지나가는 함수를 찍고, 그 함수만 엽니다. 기대한 길이 끊긴 자리가 답입니다.

## 어떤 문제를 푸는가

우선순위 2인 `consumer`가 큐에서 값을 기다립니다. 우선순위 1인 `producer`가 `xQueueSend()`로 값을 넣습니다. 더 급한 task가 깨어났으니 `consumer`가 바로 돌아야 합니다. 그런데 어떤 프로젝트에서는 `producer`가 **보낸 다음 줄까지 먼저 실행합니다.**

설정이 잘못됐을 수도, 우선순위가 다를 수도, 누군가 스케줄러를 멈췄을 수도 있습니다. 문서로 하나씩 추측하는 대신 커널이 실제로 무엇을 했는지 봅니다.

문제는 양입니다. FreeRTOS V11.2.0은 루트의 C 파일 일곱 개만 16,849줄이고, `tasks.c` 하나가 8,861줄입니다. 그 안에 `#if`로 시작하는 조건이 322개라 처음부터 읽으면 내 설정에서 쓰이지 않는 코드를 한참 읽게 됩니다.

## 세 파일이 나눠 맡은 일

| 파일 | 줄 수 | 맡은 일 | 여는 때 |
|---|---:|---|---|
| `tasks.c` | 8,861 | task의 상태를 바꾸고 다음 task를 고름 | 누가 왜 깨어났거나 못 깨어났는지 |
| `queue.c` | 3,387 | 큐, semaphore, mutex를 한 구현으로 처리 | 보내고 받는 함수가 왜 기다리는지 |
| `portable/<컴파일러>/<칩>/port.c`, `portmacro.h` | 칩마다 다름 | 레지스터 저장, tick, 인터럽트 막기 | 전환 자체가 안 되거나 멈출 때 |

나머지는 이 셋이 부르는 부품입니다. `list.c`(248줄)는 모든 대기 목록이 쓰는 연결 리스트이고, `include/FreeRTOS.h`에는 정의하지 않은 설정의 기본값이 있습니다. `portable/MemMang/`에는 heap 다섯 가지가 있습니다.

semaphore를 따로 찾아도 `semphr.h`의 매크로만 나옵니다. 크기가 0인 데이터를 주고받는 큐이기 때문입니다([3-02](/blog/embedded/rtos/practical-internals/part3-02-semaphore-impl)).

## 먼저 실행해서 길을 찾습니다

FreeRTOS에는 PC에서 도는 POSIX 포트가 있습니다. 보드가 없어도 진짜 `tasks.c`와 `queue.c`를 debugger로 볼 수 있습니다. 커널이 주는 CMake 파일에 얹습니다.

```cmake title="freertos-tour-CMakeLists.txt"
cmake_minimum_required(VERSION 3.20)
project(freertos_tour C)
if(NOT FREERTOS_SOURCE_DIR)
  message(FATAL_ERROR "Set FREERTOS_SOURCE_DIR to the pinned kernel")
endif()
add_library(freertos_config INTERFACE)
target_include_directories(freertos_config INTERFACE "${CMAKE_CURRENT_SOURCE_DIR}/config")
set(FREERTOS_PORT GCC_POSIX CACHE STRING "")
set(FREERTOS_HEAP 3 CACHE STRING "")
add_subdirectory("${FREERTOS_SOURCE_DIR}" kernel)
add_executable(tour main.c)
target_link_libraries(tour PRIVATE freertos_kernel)
```

`freertos_config`는 `FreeRTOSConfig.h`가 어디 있는지 알려 주는 target입니다. 커널을 더하기 **전에** 만들어야 합니다. 이 target도 `FREERTOS_CONFIG_FILE_DIRECTORY` 변수도 없으면 `freertos_config target not specified`라며 [configure가 멈춥니다](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/CMakeLists.txt#L19-L22).

먼저 보내기 직전의 함수 `send_one()`에서 한 번만 멈춥니다. 커널이 시작하면서 지나간 함수를 빼기 위해서입니다. 그다음 의심 가는 함수 다섯 개에 breakpoint를 겁니다. 멈추지 않고 이름만 찍고 지나가게 합니다. 아래는 macOS의 lldb 명령입니다. gdb에서는 돌려 보지 않았습니다.

```text title="path.lldb"
settings set frame-format "${line.file.basename}:${line.number} ${function.name}\n"
settings set thread-stop-format ""
process launch --stop-at-entry
process handle SIGALRM SIGUSR1 --stop false --notify false --pass true
breakpoint set --name send_one --one-shot true
continue
breakpoint set --name xQueueGenericSend --name prvCopyDataToQueue --name xTaskRemoveFromEventList --name vPortYield --name vTaskSwitchContext --command "frame info" --auto-continue true
continue
```

`SIGALRM`과 `SIGUSR1`은 POSIX 포트가 tick과 전환에 쓰는 신호입니다. debugger가 가로채면 커널이 멈추므로 그대로 넘깁니다. 정상인 경우의 출력입니다.

```text
$ sh try.sh -DPREEMPT=1
queue.c:947 xQueueGenericSend
queue.c:2397 prvCopyDataToQueue
tasks.c:5417 xTaskRemoveFromEventList
port.c:389 vPortYield
tasks.c:5113 vTaskSwitchContext
consumer got 7
```

앞은 멈춘 줄, 뒤는 함수 이름입니다. 16,849줄 가운데 읽을 함수가 다섯 개로 줄었습니다.

## 찍힌 순서대로 읽습니다

![보내기의 길. queue.c가 데이터를 복사하고 tasks.c가 기다리던 task를 깨운다. 그 task가 더 높으면 queue.c가 양보하고 port 계층이 전환을 요청한다. tasks.c가 다음 task를 고르면 consumer가 xQueueReceive에서 나온다](/images/blog/rtos/diagrams/part5-01-send-path.svg)

### queue.c — 넣고, 깨우고, 양보합니다

[`xQueueGenericSend()`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/queue.c#L942)의 뼈대입니다. `xQueueSend()`는 이 함수를 부르는 매크로입니다.

```c
prvCopyDataToQueue( pxQueue, pvItemToQueue, xCopyPosition );

if( listLIST_IS_EMPTY( &( pxQueue->xTasksWaitingToReceive ) ) == pdFALSE )
{
    if( xTaskRemoveFromEventList( &( pxQueue->xTasksWaitingToReceive ) ) != pdFALSE )
    {
        queueYIELD_IF_USING_PREEMPTION();
    }
}
```

받으려고 기다리는 task가 있으면 하나를 깨웁니다. 그 결과가 참일 때만 양보합니다. 큐가 가득 찼을 때의 경로와 대기 목록의 변화는 [3-07](/blog/embedded/rtos/practical-internals/part3-07-queue-impl)에 있습니다.

### tasks.c — 깨운 task가 더 높은지 답합니다

[`xTaskRemoveFromEventList()`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L5394)는 목록의 맨 앞 task를 꺼냅니다. 목록은 우선순위 순서라 맨 앞이 가장 높습니다. 그 task를 실행 대기 목록에 올리고 우선순위를 비교합니다. 스케줄러가 멈춰 있으면 실행 대기 목록 대신 `xPendingReadyList`에 넣어 둡니다.

```c
if( pxUnblockedTCB->uxPriority > pxCurrentTCB->uxPriority )
{
    xReturn = pdTRUE;
    xYieldPendings[ 0 ] = pdTRUE;
}
```

`>`입니다. **같은 우선순위면 거짓**이라 양보하지 않습니다. `pxCurrentTCB`는 지금 도는 task의 TCB(Task Control Block, task 하나의 기록)를 가리킵니다.

### port 계층 — 레지스터를 바꿉니다

`queueYIELD_IF_USING_PREEMPTION()`은 `portYIELD()`가 되고, 여기서부터 칩마다 다릅니다. POSIX 포트에서는 `vPortYield()`가 바로 전환합니다. Cortex-M에서는 PendSV 예외를 요청만 합니다. 이때는 아직 critical section 안이라 PendSV가 막혀 있습니다. `taskEXIT_CRITICAL()`로 나온 뒤에 [`xPortPendSVHandler()`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM4F/port.c#L504)가 실행됩니다.

```c
"   stmdb r0!, {r4-r11, r14}            \n" /* Save the core registers. */
"   str r0, [r2]                        \n" /* Save the new top of stack into the first member of the TCB. */
...
"   bl vTaskSwitchContext               \n"
...
"   ldr r1, [r3]                        \n" /* The first item in pxCurrentTCB is the task top of stack. */
"   ldr r0, [r1]                        \n"
```

`r2`는 돌던 task의 TCB 주소입니다. 어셈블리가 TCB의 **맨 앞 칸**에 stack 위치를 쓰고, 새 task의 맨 앞 칸에서 읽습니다. 그래서 `tasks.c`는 TCB의 첫 필드 `pxTopOfStack`에 [대문자로 경고를 달아 두었습니다](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L374-L376). 그 앞에 필드를 하나 끼워 넣으면 컴파일은 되지만 첫 전환에서 엉뚱한 값이 stack 주소가 됩니다. 저장 순서는 [2-05](/blog/embedded/rtos/practical-internals/part2-05-cortex-m-context), 새 칩에 이 계층을 만드는 일은 [5-04](/blog/embedded/rtos/practical-internals/part5-04-porting)에서 다룹니다.

### 다시 tasks.c — 다음 task를 고릅니다

[`vTaskSwitchContext()`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L5109)는 먼저 스케줄러가 멈춰 있는지 봅니다. 멈춰 있으면 "나중에 전환"이라고 적기만 하고 돌아갑니다. 아니면 가장 높은 우선순위의 목록에서 다음 task를 골라 `pxCurrentTCB`에 넣습니다. 고르는 방법은 [2-01](/blog/embedded/rtos/practical-internals/part2-01-ready-list)에 있습니다.

## 길이 끊긴 자리가 원인입니다

이제 처음 문제로 돌아갑니다. 같은 프로그램에서 하나씩 바꿔 돌렸습니다. 먼저 `configUSE_PREEMPTION`을 0으로 했습니다.

```text
$ sh try.sh -DPREEMPT=0
queue.c:947 xQueueGenericSend
queue.c:2397 prvCopyDataToQueue
tasks.c:5417 xTaskRemoveFromEventList
send returned
port.c:389 vPortYield
tasks.c:5113 vTaskSwitchContext
consumer got 7
```

`consumer`는 깨어났지만 `vPortYield`가 없습니다. 그 뒤의 `vPortYield`는 `producer`가 `vTaskDelay()`로 잠들 때 부른 것입니다. `consumer`의 우선순위를 1로 낮춰도 **똑같은 출력**이 나옵니다. 둘은 끊긴 자리가 같으므로 `xTaskRemoveFromEventList()`가 돌려준 값으로 나눕니다. 이 함수에 자동으로 지나가지 않는 breakpoint를 걸고, 멈추면 `finish`를 입력합니다. 함수가 끝나면서 lldb가 `Return value: (BaseType_t) $0 = 1`처럼 보여 줍니다. 참인데 양보가 없으면 설정이고, 거짓이면 우선순위입니다.

`producer`가 `vTaskSuspendAll()`로 스케줄러를 멈춘 채 보내면 다른 자리에서 끊깁니다.

```text
$ sh try.sh -DPREEMPT=1 -DLOCK_SCHEDULER=1
queue.c:947 xQueueGenericSend
queue.c:2397 prvCopyDataToQueue
tasks.c:5417 xTaskRemoveFromEventList
port.c:389 vPortYield
tasks.c:5113 vTaskSwitchContext
send returned
port.c:389 vPortYield
tasks.c:5113 vTaskSwitchContext
consumer got 7
```

`vTaskSwitchContext`까지 갔는데도 `producer`가 이어서 돕니다. 이 함수가 "나중에"라고 적고 돌아간 것입니다. `xTaskResumeAll()`을 부르자 그제야 바뀝니다.

| 보내기가 끝나기 전 마지막 함수 | 뜻 | 확인할 것 |
|---|---|---|
| `xQueueGenericSend` | 큐가 가득 찼고 대기 시간이 0이라 넣지 못함 | `xQueueSend()`의 반환값. 실패한 전송을 버리고 있는지 |
| `prvCopyDataToQueue` | 넣었지만 기다리는 task가 없음 | `consumer`가 다른 일로 바쁜지, 다른 큐를 보는지. 큐를 queue set에 넣고 큐에서 직접 기다리는지 |
| `xTaskRemoveFromEventList` | 깨웠지만 양보하지 않음 | 반환값이 참이면 `configUSE_PREEMPTION`, 거짓이면 두 task의 **지금** 우선순위. mutex를 쥔 `producer`는 잠시 올라가 있을 수 있음 |
| `vTaskSwitchContext`. `prvCopyDataToQueue`는 없음 | 큐가 가득 찼고 대기 시간이 있어 `producer`가 잠듦 | 큐를 비우지 못하는 까닭. `consumer`가 왜 받지 않는지 |
| `vTaskSwitchContext`. `prvCopyDataToQueue`도 있음 | 전환을 시도했지만 `consumer`가 돌지 않음 | `uxSchedulerSuspended`. 0이 아니면 `vTaskSuspendAll()`을 부른 곳. 0이면 더 높은 다른 task |

큐를 queue set에 넣으면 `xQueueGenericSend()`는 set에서 기다리는 task만 깨웁니다. 그 큐에서 직접 기다리는 task는 값이 들어와도 깨어나지 않습니다.

Cortex-M에서는 요청과 전환 사이가 떨어져 있습니다. `ARM_CM0`와 `ARM_CM33` 포트에는 `vPortYield()` 함수가 있습니다. `ARM_CM3`와 `ARM_CM4F`에서는 `portYIELD()`가 매크로라 breakpoint를 걸 수 없으므로 `xPortPendSVHandler`에 겁니다. 여기에 오지 않으면 인터럽트를 막은 채 돌고 있는지, handler가 vector table에 연결됐는지 봅니다.

## 내 설정에서 컴파일되는 코드만 봅니다

`-DPREEMPT=0`에서 `queue.c`의 양보하는 줄은 그대로 있는데 실행되지 않았습니다. 매크로가 비었기 때문입니다. 이런 줄은 소스만 읽어서는 놓치기 쉽습니다. 컴파일러에게 매크로를 푼 결과를 달라고 합니다.

```bash
cc -E -P -DPREEMPT=0 -Iconfig -Ik/include -Ik/portable/ThirdParty/GCC/Posix k/queue.c |
  grep -A3 'xTaskRemoveFromEventList( &( pxQueue->xTasksWaitingToReceive' | head -4
```

`-DPREEMPT=1`이면 괄호 안이 `vPortYield();`이고, 0이면 `;`만 남습니다. 펌웨어 프로젝트라면 빌드 로그에서 그 파일의 컴파일 명령을 복사해 `-c`를 `-E`로 바꾸고 `-o`를 뺍니다. include 경로와 `-D`가 실제 빌드와 같아야 믿을 수 있습니다.

## 다른 질문도 같은 방법으로 따라갑니다

시작할 함수와 넘어가는 자리만 바뀝니다. 줄 번호는 V11.2.0의 `tasks.c`이고, `queue.c`는 따로 적었습니다.

| 질문 | 시작 | 이어지는 함수 | 자세한 글 |
|---|---|---|---|
| `vTaskDelay()`로 잠든 task를 누가 깨우나 | `vTaskDelay()` L2458 | `prvAddCurrentTaskToDelayedList()` L8579 → tick에서 `xTaskIncrementTick()` L4725 | [2-02](/blog/embedded/rtos/practical-internals/part2-02-blocked-list) |
| 새 task의 첫 줄은 어떻게 실행되나 | `xTaskCreate()` L1740 | `prvInitialiseNewTask()` L1815 → `pxPortInitialiseStack()` → `prvAddNewTaskToReadyList()` L2041 | [5-04](/blog/embedded/rtos/practical-internals/part5-04-porting) |
| 인터럽트에서 보냈는데 왜 늦나 | `xQueueGenericSendFromISR()` `queue.c` L1160 | `xTaskRemoveFromEventList()` → 내 코드의 `portYIELD_FROM_ISR()` | [1-05](/blog/embedded/rtos/practical-internals/part1-05-interrupts-rtos) |
| mutex를 쥔 task의 우선순위가 왜 올랐나 | `xQueueSemaphoreTake()` `queue.c` | `xTaskPriorityInherit()` L6639 | [3-05](/blog/embedded/rtos/practical-internals/part3-05-priority-inheritance) |

문서만으로 알기 어려운 동작도 이렇게 찾습니다. event group은 bit를 지우는 일을 모든 대기 task를 훑은 뒤에 하므로 같은 bit를 기다리던 task가 모두 깨어납니다([3-08](/blog/embedded/rtos/practical-internals/part3-08-event-group)). 코어가 둘 이상이면 `pxCurrentTCB` 대신 배열을 쓰는 다른 코드가 컴파일되므로 [4-07](/blog/embedded/rtos/practical-internals/part4-07-smp-rtos)에서 따로 봅니다.

## 자주 하는 실수

> ⚠️ 최신 `main`을 열어 놓고 제품의 동작을 설명함

줄 번호도 동작도 다를 수 있습니다. `include/task.h`의 `tskKERNEL_VERSION_NUMBER`를 보고 같은 태그를 엽니다. 칩 회사가 준 SDK라면 고쳐진 커널일 수 있으므로 SDK 안의 파일을 봅니다.

> ⚠️ 검색에서 처음 나온 함수를 읽음

`vTaskSwitchContext`는 `tasks.c`에 두 번 정의되어 있습니다. L5109가 단일 코어, L5194가 여러 코어용입니다. debugger가 멈춘 줄이나 `-E`의 결과로 어느 쪽인지 확인합니다.

> ⚠️ 블로그의 구조체 그림을 그대로 믿음

설정에 따라 TCB의 필드 수와 위치가 달라집니다. 메모리 dump를 해석한다면 `ptype`이나 `-E`로 내 빌드의 구조체를 뽑습니다. 이 글의 발췌도 마찬가지입니다.

## 정리

- 질문을 정하고, 실행해서 지나간 함수를 찍고, 그 함수만 읽습니다.
- `xQueueSend()`는 `queue.c`에서 넣고, `tasks.c`에서 깨우고, port 계층에서 바꿉니다.
- 깨운 task가 바로 도는 것은 선점형이고, 지금 우선순위가 돌던 task보다 **더 높고**, 준비된 다른 task보다도 높고, 스케줄러가 멈춰 있지 않고, 인터럽트가 막혀 있지 않을 때입니다.
- 매크로가 비었는지는 `cc -E`로 확인합니다.

다음 편은 [5-02 Zephyr 커널 분석](/blog/embedded/rtos/practical-internals/part5-02-zephyr-source)입니다. 하드웨어 설정까지 빌드 시스템이 만들어 주는 더 큰 RTOS를 봅니다.

## 직접 돌려 보기

폴더 하나에 이렇게 둡니다.

- `k/`: FreeRTOS-Kernel V11.2.0 소스
- `CMakeLists.txt`: 위의 `freertos-tour-CMakeLists.txt`를 이 이름으로 저장
- `config/FreeRTOSConfig.h`: [3-07](/blog/embedded/rtos/practical-internals/part3-07-queue-impl#직접-돌려-보기)의 것에서 `configUSE_PREEMPTION`의 값을 `PREEMPT`로 바꾸고 `#define configUSE_TIME_SLICING 0`을 더함
- `path.lldb`, `main.c`, `try.sh`

time slicing을 끈 것은 우선순위를 같게 했을 때 tick마다 바뀌는 전환이 출력에 섞이지 않게 하려는 것입니다.

```bash title="try.sh"
# usage: sh try.sh -DPREEMPT=1 [-DCONSUMER_PRIORITY=1] [-DLOCK_SCHEDULER=1]
rm -rf build
cmake -S . -B build -DFREERTOS_SOURCE_DIR="$PWD/k" -DCMAKE_BUILD_TYPE=Debug \
      -DCMAKE_C_FLAGS="$*" > build.log && cmake --build build >> build.log || exit 1
lldb -b -s path.lldb build/tour | grep -E '^ *[a-z]+\.c:[0-9]+ |^send returned|^consumer got' | uniq
```

끝의 `uniq`는 debugger가 같은 줄을 되풀이해 찍을 때 하나로 줄입니다. 같은 함수를 연달아 두 번 부른 경우도 하나로 보이므로, 횟수를 셀 때는 뺍니다.

<details>
<summary>main.c 전체</summary>

```c title="main.c"
#include <stdio.h>
#include <stdlib.h>
#include "FreeRTOS.h"
#include "task.h"
#include "queue.h"
#ifndef CONSUMER_PRIORITY
#define CONSUMER_PRIORITY 2
#endif
#ifndef LOCK_SCHEDULER
#define LOCK_SCHEDULER 0
#endif

static QueueHandle_t q;

static void consumer(void *arg)
{
    int v;
    (void)arg;
    xQueueReceive(q, &v, portMAX_DELAY);
    printf("consumer got %d\n", v);
    exit(0);
}
static void send_one(void)
{
    int v = 7;
    xQueueSend(q, &v, 0);
    printf("send returned\n");
}
static void producer(void *arg)          /* priority 1 */
{
    (void)arg;
    vTaskDelay(1);                       /* let the consumer start waiting */
    if (LOCK_SCHEDULER) vTaskSuspendAll();
    send_one();
    if (LOCK_SCHEDULER) xTaskResumeAll();
    vTaskDelay(portMAX_DELAY);
}
int main(void)
{
    q = xQueueCreate(1, sizeof(int));
    xTaskCreate(consumer, "cons", 1024, NULL, CONSUMER_PRIORITY, NULL);
    xTaskCreate(producer, "prod", 1024, NULL, 1, NULL);
    vTaskStartScheduler();
}
```

</details>

macOS 27.2.1, Apple clang 21.0.0과 그에 딸린 lldb에서 실행했습니다. Cortex-M의 handler는 소스만 읽었고 보드나 QEMU에서 따라가지 않았습니다.

## 근거 자료

- FreeRTOS V11.2.0 [`queue.c`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/queue.c), [`tasks.c`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c), [`CMakeLists.txt`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/CMakeLists.txt): 본문의 줄 번호는 이 태그 기준입니다.
- 같은 버전 [`ARM_CM4F/port.c`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM4F/port.c), [`Posix/port.c`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/ThirdParty/GCC/Posix/port.c#L385): 전환하는 코드

## 관련 항목

- [3-07: Queue 구현](/blog/embedded/rtos/practical-internals/part3-07-queue-impl) — 이 글이 지나친 대기 목록과 lock의 변화
- [2-05: Cortex-M Context Switch](/blog/embedded/rtos/practical-internals/part2-05-cortex-m-context) — PendSV가 저장하는 레지스터와 순서
- [2-11: RTOS Tracing과 Observability](/blog/embedded/rtos/practical-internals/part2-11-tracing-observability) — debugger로 멈출 수 없는 제품에서 같은 정보를 남기는 방법
