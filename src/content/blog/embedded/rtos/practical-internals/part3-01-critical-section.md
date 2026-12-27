---
title: "Critical Section 구현 비교 — IRQ Disable·BASEPRI·Spinlock"
slug: "embedded/rtos/practical-internals/part3-01-critical-section"
date: 2026-05-06T09:22:00
description: "태스크와 인터럽트가 함께 쓰는 값이 가끔 어긋납니다. mutex, vTaskSuspendAll, taskENTER_CRITICAL이 태스크와 인터럽트를 막는지 실행으로 비교하고, PRIMASK와 SMP까지 넣어 상대에 맞는 방법과 막아도 되는 시간을 정합니다."
series: "Practical RTOS Internals"
seriesOrder: 22
tags: [critical-section, irq-disable, basepri, spinlock]
draft: false
topics: ["embedded", "embedded/rtos"]
---

## 한 줄 요약

> **임계 구역은 코드를 잠그는 것이 아니라 끼어들 상대를 막는 것입니다.** 같은 데이터를 누가 또 만지는지 먼저 찾고, 그 상대를 막는 방법 가운데 가장 좁은 것을 짧게 씁니다.

## 어떤 문제를 푸는가

통신 드라이버가 통계 두 개를 셉니다. `calls`는 처리 횟수, `items`는 처리한 항목 수이고, 한 번에 하나씩 처리하므로 둘은 늘 같아야 합니다. 그런데 화면에 찍는 태스크가 가끔 `calls=7, items=8`을 보여 줍니다. 태스크가 `calls`를 읽고 `items`를 읽기 전에 누군가 둘을 모두 올린 것입니다.

그래서 읽는 부분을 mutex로 감쌌는데 증상이 그대로입니다. 스케줄러를 멈추는 `vTaskSuspendAll()`로 바꿔도 같습니다. **무엇으로 막아야 할까요?** 답은 값을 올리는 쪽이 태스크인지, 인터럽트인지, 얼마나 급한 인터럽트인지에 달려 있습니다.

FreeRTOS **V11.2.0**의 단일 코어 Cortex-M3/M4 포트를 기준으로 설명합니다. 코어가 여럿이면 달라지는 점은 뒤에서 따로 짚습니다. Cortex-M0/M0+에는 BASEPRI가 없어 `taskENTER_CRITICAL()`이 PRIMASK로 우선순위를 설정할 수 있는 인터럽트를 모두 막습니다([2-05](/blog/embedded/rtos/practical-internals/part2-05-cortex-m-context)). 이런 칩에는 아래에 나오는 '경계보다 급한 인터럽트'가 없습니다.

## 같은 코드를 네 가지로 감싸 보기

증상을 일부러 크게 만들었습니다. 우선순위 1의 `reader`가 `calls`를 읽고, 빈 반복문으로 시간을 끈 뒤 `items`를 읽습니다. 그동안 tick마다 한 번씩 두 값을 올립니다. 올리는 쪽은 한 번은 우선순위 3의 태스크, 한 번은 tick 인터럽트입니다.

```c title="who-blocks.c (발췌)"
lock();                                        /* none, mutex, suspend or critical */
uint32_t calls = totals.calls;
for (volatile int n = 0; n < 200000; n++) {}   /* widen the gap */
uint32_t items = totals.items;
unlock();
torn += calls != items;
```

FreeRTOS를 PC에서 돌리는 POSIX 포트로 1,000번씩 읽었습니다. `torn`은 두 값이 어긋난 횟수입니다.

```text
task      writes, reader uses none               torn  117 / 1000
task      writes, reader uses mutex              torn    0 / 1000
task      writes, reader uses vTaskSuspendAll    torn    0 / 1000
task      writes, reader uses taskENTER_CRITICAL torn    0 / 1000
interrupt writes, reader uses none               torn  163 / 1000
interrupt writes, reader uses mutex              torn  170 / 1000
interrupt writes, reader uses vTaskSuspendAll    torn  152 / 1000
interrupt writes, reader uses taskENTER_CRITICAL torn    0 / 1000
```

상대가 태스크이면 셋 다 막습니다. 상대가 인터럽트이면 mutex와 `vTaskSuspendAll()`은 **아무것도 하지 않은 것과 같습니다**. 앞의 드라이버가 고쳐지지 않은 이유입니다. 어긋난 횟수는 실행할 때마다 다르지만, 세 번 돌려 0인 줄은 늘 0이었습니다. 실제 코드에는 시간을 끄는 반복문이 없어 틈이 훨씬 짧고, 증상도 그만큼 드뭅니다. 시험에서 보이지 않는다고 안전한 것은 아닙니다.

## 방법마다 막는 상대

![단일 코어에서 네 방법이 막는 상대. mutex는 같은 mutex를 잡는 태스크만, vTaskSuspendAll은 다른 태스크를, taskENTER_CRITICAL은 경계와 같거나 덜 급한 인터럽트까지, PRIMASK는 더 급한 인터럽트까지 막는다. NMI, HardFault, DMA는 모두 들어온다](/images/blog/rtos/diagrams/part3-01-who-is-blocked.svg)

- **mutex**는 같은 mutex를 잡으려는 태스크만 기다리게 합니다. 인터럽트는 기다릴 수 없으므로 mutex를 잡지 않고, 그래서 막히지도 않습니다.
- **`vTaskSuspendAll()`** 은 태스크 전환을 멈춥니다. 커널 헤더는 이 함수가 인터럽트를 끄지 않은 채 스케줄러를 멈춘다고 적고 있습니다([`task.h`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/task.h#L1585-L1594)).
- **`taskENTER_CRITICAL()`** 은 BASEPRI 레지스터에 경계값 `configMAX_SYSCALL_INTERRUPT_PRIORITY`를 씁니다. 그 값과 같거나 덜 급한 인터럽트가 막힙니다. 태스크를 바꾸는 PendSV도 가장 낮은 우선순위라 함께 막혀, 다른 태스크도 들어오지 못합니다.
- **PRIMASK**를 1로 하면 우선순위를 설정할 수 있는 인터럽트가 모두 막힙니다. 우선순위가 고정된 NMI와 HardFault는 들어옵니다(DDI 0403E.e B1.4.3).

Cortex-M에서는 **우선순위 숫자가 작을수록 급합니다**. 경계보다 급한 인터럽트를 열어 두는 것은 의도한 설계입니다. 모터 제어처럼 늦으면 안 되는 인터럽트는 커널의 임계 구역에도 밀리지 않습니다. 그 대신 커널 함수를 부르지 않기로 약속합니다. 약속을 어기면 어떻게 걸리는지는 [1-05](/blog/embedded/rtos/practical-internals/part1-05-interrupts-rtos)에서 실행해 봤습니다.

그림은 단일 코어 포트를 기준으로 합니다. 다른 코어는 [따로](#코어가-둘-이상이면) 봅니다. DMA는 CPU가 아니라서 어떤 마스크로도 막을 수 없습니다. 전송을 멈추거나, 완료를 알릴 때까지 그 버퍼를 건드리지 않습니다.

## `taskENTER_CRITICAL()`이 하는 일

들어갈 때는 BASEPRI를 올리고 `uxCriticalNesting`을 1 늘립니다. 나갈 때는 1 줄이고, **0이 되었을 때만** BASEPRI를 0으로 씁니다([`ARM_CM3/port.c` L426-L452](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM3/port.c#L426-L452), `ARM_CM4F`도 같은 코드). 여기서 알아 둘 동작이 세 가지 나옵니다.

### 겹쳐 불러도 안쪽에서 풀리지 않습니다

스스로를 보호하는 함수를 이미 보호된 구간에서 불러도 됩니다.

```c title="critical-update.c"
#include <stdint.h>
#include "FreeRTOS.h"
#include "task.h"
struct CriticalTotals { uint32_t calls, items; };
static struct CriticalTotals totals;
static void count_call(void) {
    taskENTER_CRITICAL();
    ++totals.calls;
    taskEXIT_CRITICAL();
}
void critical_update(void) {
    taskENTER_CRITICAL();
    count_call();
    ++totals.items;
    taskEXIT_CRITICAL();
}
struct CriticalTotals critical_snapshot(void) {
    taskENTER_CRITICAL();
    struct CriticalTotals copy = totals;
    taskEXIT_CRITICAL();
    return copy;
}
```

`count_call()`이 끝나도 `items`를 올릴 때까지 보호가 이어집니다. QEMU에서 BASEPRI를 단계마다 읽은 값입니다. 이 설정의 경계는 0xa0입니다. 우선순위 5를 레지스터의 위쪽 비트로 옮긴 값이고(`5 << 5`), 우선순위 비트가 4개인 칩이라면 같은 5가 0x50(`5 << 4`)입니다. `NVIC_SetPriority()`에는 옮기기 전의 5를 넣으므로 두 숫자를 그대로 비교하지 않습니다.

```text
BASEPRI: before=0x0 outer=0xa0 inner=0xa0 after-inner-exit=0xa0 after-outer-exit=0x0
```

안쪽에서 나온 뒤에도 0xa0이고, 바깥에서 나올 때 0이 됩니다. 앞의 증상은 `critical_snapshot()`처럼 두 값을 한 구역에서 복사하고, 출력은 밖에서 하면 사라집니다.

### 직접 바꾼 BASEPRI는 잃어버립니다

나갈 때 쓰는 값은 저장해 둔 값이 아니라 0입니다. 다른 코드가 BASEPRI를 이미 0x40으로 바꿔 두었다면 어떻게 될까요? 0x40은 0xa0보다 더 급한 인터럽트까지 막는 값입니다. `basepri()`와 `set_basepri()`는 레지스터를 읽고 쓰는 함수입니다.

```c title="nest.c (발췌)"
  set_basepri(0x40);                         /* code that masked more IRQs on its own */
  taskENTER_CRITICAL(); uint32_t in=basepri(); taskEXIT_CRITICAL();
  pr("raw BASEPRI 0x40 -> inside taskENTER_CRITICAL 0x%x -> after taskEXIT_CRITICAL 0x%x\n",in,basepri());
```

```text
raw BASEPRI 0x40 -> inside taskENTER_CRITICAL 0xa0 -> after taskEXIT_CRITICAL 0x0
```

들어가면서 보호가 0xa0으로 약해지고, 나오면서 완전히 풀렸습니다. 큐나 semaphore 함수도 안에서 같은 임계 구역을 쓰므로 결과가 같습니다. BASEPRI를 직접 바꾼 구간에서는 커널 함수를 부르지 않습니다.

두 QEMU 결과는 `ARM_CM3` 포트, arm-none-eabi-gcc 16.2.0 `-O2`, QEMU 11.1.3 `mps2-an385 -icount shift=5`에서 얻었습니다.

### 인터럽트에는 다른 함수를 씁니다

인터럽트 핸들러에서 `taskENTER_CRITICAL()`을 부르면 `configASSERT`에 걸립니다. 다만 중첩이 1이 될 때만 검사하므로, 이미 임계 구역에 있는 태스크를 경계보다 급한 인터럽트가 끊었을 때는 걸리지 않습니다. 인터럽트에서는 이전 BASEPRI를 받아 두었다가 되돌리는 쌍을 씁니다.

```c title="isr-critical.c"
#include "FreeRTOS.h"
#include "task.h"
extern void update_isr_state(void);
void update_from_isr(void) {
    UBaseType_t saved = taskENTER_CRITICAL_FROM_ISR();
    update_isr_state();
    taskEXIT_CRITICAL_FROM_ISR(saved);
}
```

경계보다 급한 인터럽트에서는 이 쌍이 도움이 되지 않습니다. 이 쌍이 막는 덜 급한 인터럽트는 원래 끼어들지 못하고, 더 급한 인터럽트는 그대로 들어오기 때문입니다.

## 경계보다 급한 인터럽트와 나누는 데이터

값을 올리는 쪽이 경계보다 급한 인터럽트라면 `taskENTER_CRITICAL()`을 써도 앞의 증상이 남습니다. 두 가지 길이 있습니다.

1. 그 인터럽트가 정말 그만큼 급한지 다시 봅니다. 아니라면 우선순위를 경계 안쪽으로 내립니다. 그 뒤로는 다른 인터럽트처럼 다룰 수 있습니다.
2. 급해야 한다면 태스크 쪽에서 PRIMASK로 막고, 값 몇 개만 복사한 뒤 바로 풉니다.

```c title="irq-state.c"
#include <stdint.h>
/* Include the actual MCU CMSIS device header before this file. */
uint32_t irq_save(void) {
    uint32_t saved = __get_PRIMASK();
    __disable_irq();
    return saved;
}
void irq_restore(uint32_t saved) {
    __set_PRIMASK(saved);
}
```

`irq_restore()`는 무조건 켜지 않고 들어오기 전 값으로 되돌립니다. 이미 막힌 구간에서 불려도 안쪽에서 풀리지 않습니다. 이 구간에서는 커널 함수를 부르지 않습니다.

## 코어가 둘 이상이면

마스크 레지스터는 코어마다 따로 있습니다. 내 코어의 인터럽트를 모두 막아도 다른 코어는 그대로 메모리에 씁니다. 그래서 SMP용 `taskENTER_CRITICAL()`은 자기 코어의 인터럽트를 막은 뒤 [커널의 lock 두 개](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L7035-L7036)까지 잡습니다. 만지는 코드가 모두 이 함수나 `FromISR` 쌍을 쓰던 데이터는 그대로 두어도 됩니다. 단일 코어의 사정에 기댄 다음 두 경우는 고쳐야 합니다.

- `portDISABLE_INTERRUPTS()`만으로 지키던 데이터. 다른 코어를 막지 못합니다.
- 한쪽만 `vTaskSuspendAll()`로 지키고 다른 쪽은 그냥 접근하던 데이터. 단일 코어에서는 다른 태스크가 실행되지 않아 안전했지만, SMP에서는 [이미 다른 코어에서 실행 중인 태스크](/blog/embedded/rtos/practical-internals/part4-07-smp-rtos)가 그대로 접근합니다.

얻을 때까지 돌며 기다리는 lock을 **spinlock**이라고 합니다. 뼈대는 값을 1로 바꾸면서 이전 값을 돌려받는 연산입니다. 이전 값이 0이었던 코어만 들어갑니다.

```c title="flag-lock.c"
#include <stdatomic.h>
#include <stdbool.h>
static atomic_flag guard = ATOMIC_FLAG_INIT;
bool try_guard(void) {
    return !atomic_flag_test_and_set_explicit(&guard, memory_order_acquire);
}
void release_guard(void) {
    atomic_flag_clear_explicit(&guard, memory_order_release);
}
```

이 코드는 원리만 보여 줍니다. 단일 코어에서 이런 lock을 돌며 기다리면, lock을 쥔 낮은 우선순위 태스크가 실행될 수 없어 영원히 기다립니다. 마스크만 쓴 코드가 두 코어에서 값을 잃는 실험은 [4-07](/blog/embedded/rtos/practical-internals/part4-07-smp-rtos)에, lock이 어떤 명령으로 바뀌는지는 [4-08](/blog/embedded/rtos/practical-internals/part4-08-spinlock-smp)에 있습니다.

## 얼마나 오래 막아도 되는가

50 µs 동안 막으면, 막은 직후에 들어온 인터럽트는 50 µs를 더 기다립니다. 막히는 인터럽트 가운데 여유가 가장 적은 것이 상한을 정합니다. [1-10](/blog/embedded/rtos/practical-internals/part1-10-realtime-analysis)의 QEMU 측정에서는 낮은 태스크의 임계 구역을 늘리자 높은 태스크가 깨어나는 최대 지연이 147에서 9,588 count로 늘었습니다. 높은 태스크의 코드는 그대로였습니다.

줄이는 방법은 대개 같습니다. **구역 안에서는 복사만 하고 계산과 출력은 밖에서 합니다.** 길이를 재려면 바깥쪽 한 쌍에서만 시계를 읽습니다.

```c title="hold-time.c"
#include <stdint.h>
#include "FreeRTOS.h"
#include "task.h"
extern uint32_t now(void);            /* Cortex-M3/M4: return DWT->CYCCNT; */
static uint32_t depth, started;
uint32_t longest_hold;

void hold_enter(void)
{
    taskENTER_CRITICAL();
    if (depth++ == 0) started = now();
}
void hold_exit(void)
{
    if (--depth == 0) {
        uint32_t held = now() - started;
        if (held > longest_hold) longest_hold = held;
    }
    taskEXIT_CRITICAL();
}
```

`now()`가 읽는 `CYCCNT`는 켜야 셉니다. 켜는 코드는 [2-10](/blog/embedded/rtos/practical-internals/part2-10-scheduler-latency)에 있습니다. `longest_hold`가 계속 0이면 이 설정부터 봅니다.

들어갈 때마다 시작 시각을 덮어쓰면 안 됩니다. 300을 일하고, 안쪽 구역에서 100, 나와서 100을 더 일하면 막힌 시간은 500입니다. 덮어쓰는 방식은 안쪽에 들어간 시각부터 세어 200만 기록합니다. 직접 움직이는 가짜 시계로 두 방식을 돌려 200과 500을 확인했습니다. 이 함수는 자기가 감싼 구역만 잽니다. 큐에 큰 항목을 복사하는 시간처럼 커널 안의 구역은 나오지 않습니다.

막는 시간이 길 수밖에 없다면 방법을 바꿉니다. 상대가 태스크뿐이면 mutex가 낫습니다. 상관없는 태스크와 인터럽트가 계속 실행됩니다. 상대가 인터럽트이면 데이터를 함께 고치지 말고 [큐](/blog/embedded/rtos/practical-internals/part1-09-queues)로 넘깁니다.

`vTaskSuspendAll()`은 상대가 태스크뿐인데 모든 쪽에 같은 mutex를 잡게 할 수 없을 때 씁니다. 인터럽트는 늦추지 않지만 **급한 태스크까지 모두 기다리게** 합니다. [2-11](/blog/embedded/rtos/practical-internals/part2-11-tracing-observability)의 늦은 메시지가 이 경우였습니다.

## 자주 하는 실수

> ⚠️ 쓰는 쪽만 막고 읽는 쪽은 그대로 둠

두 값을 함께 읽어야 의미가 있다면 읽기도 보호합니다. 반대로 `volatile`로 선언한 정렬된 32비트 값 하나를 읽기만 한다면 한 번의 접근으로 끝나므로 구역이 필요 없습니다. `counter++`와 64비트 값은 다릅니다. [Recipe 6-09](/blog/embedded/modern-recipes/part6-09-isr-api)에 측정이 있습니다.

> ⚠️ atomic 변수 두 개로 두 값을 맞추려고 함

`calls`와 `items`를 각각 atomic으로 바꿔도 둘 사이에는 틈이 있습니다. atomic은 변수 하나만 지킵니다. 배리어를 넣어도 마찬가지입니다. 데이터를 쓴 뒤 깃발로 알리는 방법은 [1-06](/blog/embedded/rtos/practical-internals/part1-06-sync-basics)에 있습니다.

> ⚠️ 막은 채로 기다리는 함수를 부름

임계 구역이나 `vTaskSuspendAll()` 안에서 `vTaskDelay()`나 시간을 준 `xQueueSend()`를 부르지 않습니다. 전환을 막아 놓고 전환을 요청하는 셈입니다. 스케줄러를 멈춘 채 기다리는 큐 호출은 `configASSERT`가 잡습니다([`queue.c` L958](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/queue.c#L958), `configUSE_TIMERS`나 `INCLUDE_xTaskGetSchedulerState`가 1일 때).

## 정리

값이 가끔 어긋나면 그 값을 만지는 코드를 모두 찾아 가장 막기 어려운 상대를 고릅니다.

| 상대 | 쓸 것 | 확인할 것 |
| --- | --- | --- |
| 다른 태스크, 구역이 짧음 | `taskENTER_CRITICAL()` | 인터럽트를 늦추는 시간 |
| 다른 태스크, 구역이 김 | mutex | 모든 쪽이 같은 mutex를 잡는지 |
| 경계와 같거나 덜 급한 인터럽트 | 태스크는 `taskENTER_CRITICAL()`, 인터럽트는 `FromISR` 쌍 | 인터럽트의 우선순위 숫자 |
| 경계보다 급한 인터럽트 | 우선순위를 내리거나 PRIMASK | 막는 구간이 복사 몇 번뿐인지 |
| 다른 코어 | SMP용 `taskENTER_CRITICAL()` 또는 공통 spinlock | 모든 코어가 같은 lock을 잡는지 |
| DMA | 막을 수 없음. 완료 뒤에 접근 | 버퍼를 누가 쓰는 중인지 |

다음 [3-02](/blog/embedded/rtos/practical-internals/part3-02-semaphore-impl)에서는 커널이 이 도구를 어떻게 쓰는지 봅니다. semaphore의 count를 확인하고 줄을 서기까지의 틈을 막는 과정입니다.

## 직접 돌려 보기

`FreeRTOSConfig.h`는 [3-07](/blog/embedded/rtos/practical-internals/part3-07-queue-impl#직접-돌려-보기)의 것을 그대로 쓰되 `configUSE_TICK_HOOK`만 1로 바꿉니다. 위 결과는 macOS 27.2.1, Apple clang 21.0.0에서 얻었습니다. POSIX 포트의 인터럽트는 시그널이라 **인터럽트 우선순위가 없습니다**. BASEPRI 경계는 이 프로그램으로 확인할 수 없습니다.

<details>
<summary>who-blocks.c 전체와 빌드 명령</summary>

```c title="who-blocks.c"
#include <stdint.h>
#include <stdio.h>
#include "FreeRTOS.h"
#include "task.h"
#include "semphr.h"

enum guard { NONE, MUTEX, SUSPEND_ALL, CRITICAL };
static const char *const name[] = {
    "none", "mutex", "vTaskSuspendAll", "taskENTER_CRITICAL"
};
static volatile struct { uint32_t calls, items; } totals;   /* always equal */
static volatile enum guard guard;
static volatile BaseType_t irq_writes;    /* 1: interrupt writes, 0: task writes */
static SemaphoreHandle_t mutex;

static void lock(void)
{
    if (guard == MUTEX)       xSemaphoreTake(mutex, portMAX_DELAY);
    if (guard == SUSPEND_ALL) vTaskSuspendAll();
    if (guard == CRITICAL)    taskENTER_CRITICAL();
}
static void unlock(void)
{
    if (guard == CRITICAL)    taskEXIT_CRITICAL();
    if (guard == SUSPEND_ALL) (void)xTaskResumeAll();
    if (guard == MUTEX)       xSemaphoreGive(mutex);
}

void vApplicationTickHook(void)           /* runs inside the tick interrupt */
{
    if (irq_writes) { totals.calls++; totals.items++; }
}
static void writer(void *arg)             /* priority 3, once per tick */
{
    (void)arg;
    for (;;) {
        vTaskDelay(1);
        if (!irq_writes) { lock(); totals.calls++; totals.items++; unlock(); }
    }
}
static void reader(void *arg)             /* priority 1 */
{
    (void)arg;
    for (irq_writes = 0; irq_writes <= 1; irq_writes++) {
        for (int g = NONE; g <= CRITICAL; g++) {
            unsigned torn = 0;
            guard = (enum guard)g;
            for (int i = 0; i < 1000; i++) {
                lock();
                uint32_t calls = totals.calls;
                for (volatile int n = 0; n < 200000; n++) {}   /* widen the gap */
                uint32_t items = totals.items;
                unlock();
                torn += calls != items;
            }
            printf("%-9s writes, reader uses %-18s torn %4u / 1000\n",
                   irq_writes ? "interrupt" : "task", name[g], torn);
        }
    }
    vTaskEndScheduler();
}
int main(void)
{
    mutex = xSemaphoreCreateMutex();
    configASSERT(mutex != NULL);
    xTaskCreate(writer, "writer", configMINIMAL_STACK_SIZE, NULL, 3, NULL);
    xTaskCreate(reader, "reader", configMINIMAL_STACK_SIZE, NULL, 1, NULL);
    vTaskStartScheduler();
    return 0;
}
```

두 파일이 있는 디렉터리에서 다음을 실행합니다.

```bash
git clone --depth 1 -b V11.2.0 https://github.com/FreeRTOS/FreeRTOS-Kernel k
P=k/portable/ThirdParty/GCC/Posix
cc -O2 -D_DARWIN_C_SOURCE -I. -Ik/include -I$P who-blocks.c k/tasks.c k/queue.c k/list.c \
   k/portable/MemMang/heap_3.c $P/port.c $P/utils/wait_for_event.c -pthread -o who-blocks
./who-blocks
```

</details>

## 근거 자료

- FreeRTOS V11.2.0 [`ARM_CM3/port.c`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM3/port.c#L426-L452)와 [`portmacro.h`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM3/portmacro.h#L117-L121): 중첩, BASEPRI 쓰기, 인터럽트용 저장과 복원. [`ARM_CM4F/port.c`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM4F/port.c#L475-L501)의 두 함수도 같습니다
- 같은 버전 [`task.h`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/task.h#L1585-L1594): `vTaskSuspendAll()`이 막는 것과 그 안에서 부르면 안 되는 함수
- Arm DDI 0403E.e(Armv7-M Architecture Reference Manual) B1.4.3: PRIMASK와 BASEPRI
- [CMSIS 6.1.0 `core_cm4.h`](https://github.com/ARM-software/CMSIS_6/blob/v6.1.0/CMSIS/Core/Include/core_cm4.h): 레지스터 접근 함수

## 관련 항목

- [1-06: 동기화 기초](/blog/embedded/rtos/practical-internals/part1-06-sync-basics) — 경쟁 상태가 생기는 이유와 배리어. 이 글의 전제입니다
- [3-02: Semaphore 내부 구현](/blog/embedded/rtos/practical-internals/part3-02-semaphore-impl) — 다음 편. 커널이 임계 구역을 쓰는 예
- [4-07: SMP RTOS 설계](/blog/embedded/rtos/practical-internals/part4-07-smp-rtos) — 같은 비교를 두 코어에서 한 결과
- [Performance Engineering 3-05: 인터럽트 지연](/blog/embedded/performance-engineering/part3-05-interrupt-latency) — 막는 시간이 최악 지연에 더해지는 계산
