---
title: "ISR-Safe API 설계 — FromISR 패턴·Higher Priority Wake·Deferred Work"
slug: "embedded/rtos/practical-internals/part3-09-isr-safe-api"
date: 2026-05-06T09:30:00
description: "task에서 잘 쓰던 로그 함수를 인터럽트에서 부르자 보드가 멈춥니다. FreeRTOS가 FromISR 함수를 따로 둔 까닭을 따라가며, 인터럽트에서도 부를 수 있는 자기 함수를 만드는 규칙과 함수별 짝, 우선순위 조건을 정리합니다."
series: "Practical RTOS Internals"
seriesOrder: 30
tags: [isr-safe, fromisr, higher-priority, deferred]
draft: false
topics: ["embedded", "embedded/rtos"]
---

## 한 줄 요약

> **인터럽트용 함수는 네 가지가 다릅니다.** 기다리지 않고, 막기 전의 상태를 돌려놓고, task를 바꾸는 대신 바꿔야 한다고 알려 주고, 이름으로 구분됩니다. 자기 함수를 만들 때도 이 넷을 지키고, 양쪽이 함께 고치는 변수는 task 쪽에서도 막습니다.

## 어떤 문제를 푸는가

팀에서 쓰는 로그 함수가 있습니다. 기록 하나를 큐에 넣으면 로그 task가 꺼내 내보냅니다.

```c
BaseType_t log_put(const log_rec_t *rec, TickType_t wait)
{
    return xQueueSend(log_q, rec, wait);
}
```

통신 오류를 남기려고 인터럽트 함수에서 `log_put(&rec, 0)`을 불렀습니다. 기다리는 시간을 0으로 줬으니 괜찮아 보입니다. 컴파일도 됩니다. 그런데 오류가 처음 난 순간 보드가 `port.c`의 assert에서 멈췄습니다. 이름에 `FromISR`이 없는 함수를 [인터럽트에서 부른 것](/blog/embedded/rtos/practical-internals/part1-05-interrupts-rtos#자주-하는-실수)인데, 감싼 함수 안에 있어 부르는 줄에서는 보이지 않았습니다.

`xQueueSend()`를 `xQueueSendFromISR()`로 바꾸면 이번에는 task에서 부르는 쪽이 문제입니다. 이 글은 FreeRTOS가 함수를 왜 두 벌 두었는지 보고, **task와 인터럽트 양쪽에서 쓰는 함수를 직접 만드는 법**을 정리합니다. 인터럽트와 task가 일을 나누는 방법은 [1-05](/blog/embedded/rtos/practical-internals/part1-05-interrupts-rtos)에서 봤습니다. 기준은 FreeRTOS V11.2.0의 GCC `ARM_CM4F` 포트입니다. Cortex-M3 포트도 규칙은 같고 줄 번호만 다릅니다.

## 두 벌인 까닭

ISR(Interrupt Service Routine)은 돌고 있던 task를 끊고 들어온 코드입니다. 커널이 보기에 "지금 도는 task"는 여전히 끊긴 task입니다. 여기서 네 가지 차이가 나옵니다.

| | task용 | 인터럽트용 |
|---|---|---|
| 자리가 없을 때 | 정한 시간만큼 기다림 | 바로 실패를 돌려줌 |
| 커널 목록을 고치는 동안 | `taskENTER_CRITICAL()`. 몇 겹인지 셈 | `taskENTER_CRITICAL_FROM_ISR()`. 이전 상태를 받아 둠 |
| 더 급한 task를 깨웠을 때 | 함수 안에서 바로 넘어감 | `*pxHigherPriorityTaskWoken`에 적음 |
| 누가 전환을 요청하나 | 함수 | 부른 쪽이 `portYIELD_FROM_ISR()`로 |

**기다릴 수 없습니다.** 기다린다는 것은 지금 task를 대기 목록에 넣고 다른 task로 넘어가는 일입니다. ISR에서 하면 아무 상관 없는 끊긴 task를 재웁니다. 게다가 ISR이 끝나야 전환이 일어나므로 넘어가지도 못합니다.

**이전 상태를 돌려놓습니다.** 인터럽트는 겹칩니다. 바깥 ISR이 막아 둔 것을 안쪽 함수가 나가면서 풀어 버리면 바깥이 고치던 목록에 다른 인터럽트가 끼어듭니다. 그래서 막을 때 이전 값을 받아 두고, 나갈 때 0이 아니라 **그 값을** 다시 씁니다. 인터럽트가 겹치지 않는 포트에서는 [막는 일 자체가 필요 없어](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/FreeRTOS.h#L544-L562) 이 매크로가 아무 일도 하지 않습니다. 그래도 똑같이 적어 두면 포트를 바꿔도 코드가 맞습니다.

**바로 바꾸지 않고 알려 줍니다.** ISR 하나가 커널 함수를 여러 번 부를 수 있습니다. 부를 때마다 바꾸는 대신 "바꿔야 한다"는 사실만 모아 두었다가 마지막에 한 번 요청합니다.

처음의 고장은 둘째 줄에서 났습니다. 기다리는 시간이 0이어도 `xQueueSend()`는 `taskENTER_CRITICAL()`로 시작하고, `ARM_CM4F` 포트는 거기서 ISR 안인지 확인합니다([`port.c` L475-L487](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM4F/port.c#L475-L487)). `configASSERT`를 정의하지 않은 빌드에서는 이 확인이 없어 그대로 실행됩니다. 나중에 엉뚱한 곳에서 죽는 쪽보다 지금 멈춘 편이 낫습니다.

## 자기 함수도 두 벌로 만듭니다

로그 함수를 고칩니다. 버린 기록의 수도 세기로 했습니다.

```c title="log-api.c"
#include <stdint.h>
#include "FreeRTOS.h"
#include "task.h"
#include "queue.h"

typedef struct { uint16_t code, arg; } log_rec_t;

QueueHandle_t log_q;
volatile uint32_t log_dropped;                 /* tasks and interrupts both add to it */

/* From a task: may wait up to `wait` ticks for room. */
BaseType_t log_put(const log_rec_t *rec, TickType_t wait)
{
    BaseType_t ok = xQueueSend(log_q, rec, wait);
    if (ok != pdPASS) {
        taskENTER_CRITICAL();
        log_dropped++;
        taskEXIT_CRITICAL();
    }
    return ok;
}

/* From an interrupt: never waits. Sets *woken to pdTRUE, never back to pdFALSE. */
BaseType_t log_put_from_isr(const log_rec_t *rec, BaseType_t *woken)
{
    BaseType_t ok = xQueueSendFromISR(log_q, rec, woken);
    if (ok != pdPASS) {
        UBaseType_t saved = taskENTER_CRITICAL_FROM_ISR();
        log_dropped++;
        taskEXIT_CRITICAL_FROM_ISR(saved);
    }
    return ok;
}
```

이미 있는 함수를 인터럽트용으로 옮길 때는 안에서 부르는 것부터 적습니다. 커널 함수마다 `FromISR` 짝이 있으면 바꾸고([아래 표](#함수별-짝)), 짝이 없거나 오래 걸리면 task로 미룹니다. 그다음 규칙 넷을 지킵니다.

1. **기다리는 시간을 인자로 받지 않습니다.** 받아 봐야 지킬 수 없습니다. 자리가 없으면 실패를 돌려주고, 버린 수를 셉니다.
2. **양쪽이 고치는 변수는 양쪽 모두 막고 고칩니다.** `log_dropped++`는 값을 읽고, 더하고, 쓰는 세 단계라 사이에 끊기면 하나를 잃습니다. ISR 쪽은 `saved`를 받아 그대로 돌려놓습니다.
3. **`woken`을 받아 그대로 넘깁니다.** `pdTRUE`로 올릴 수는 있어도 `pdFALSE`로 내리지 않습니다. 처음에 `pdFALSE`로 두는 것은 ISR이 할 일입니다.
4. **안에서 `portYIELD_FROM_ISR()`을 부르지 않습니다.** ISR이 마지막에 한 번 부릅니다. 포트에 따라서는 이 매크로가 그 자리에서 다음 task를 골라 버립니다. RISC-V 포트가 그렇습니다([`portmacro.h` L95-L108](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/RISC-V/portmacro.h#L95-L108)).

쓰는 쪽은 이런 모양입니다.

```c
void uart_error_irq(void)
{
    BaseType_t woken = pdFALSE;
    log_rec_t rec = { ERR_UART, read_and_clear_error() };

    log_put_from_isr(&rec, &woken);
    vTaskNotifyGiveFromISR(recovery_task, &woken);   /* same variable */
    portYIELD_FROM_ISR(woken);
}
```

### 한쪽만 막으면 센 수가 모자랍니다

두 번째 규칙은 어겨도 눈에 띄지 않습니다. 큐를 넘치게 하고 "넣으려 한 수 = 받은 수 + 버린 수"인지 맞춰 봐도, `log_put()`의 `taskENTER_CRITICAL()`을 뺀 틀린 코드가 그대로 통과했습니다. 대부분의 시간이 `xQueueSend()` 안에서 지나가므로, 인터럽트가 하필 `log_dropped++` 사이에 들어오는 일이 드물기 때문입니다. **합이 맞았다는 것은 보호했다는 증거가 아닙니다.**

그래서 task가 그 틈만 반복해서 지나가게 만들었습니다. 큐 함수를 늘 실패하는 매크로로 바꾸면 양쪽이 세는 일만 합니다. PC에서 FreeRTOS의 POSIX 포트로 돌렸고, tick 인터럽트가 500번 세는 동안 task도 쉬지 않고 셌습니다. `uncounted`는 버렸는데 `log_dropped`에 남지 않은 수입니다. 첫 줄은 앞의 코드 그대로이고, 둘째 줄은 task 쪽 보호를 뺀 것입니다.

```text
from interrupt 500, uncounted 0
from interrupt 500, uncounted 434
```

인터럽트가 센 것 500개 가운데 434개가 사라졌습니다. task가 읽어 둔 옛 값에 1을 더해 덮어썼습니다. 막아야 할 쪽은 끊기는 쪽, 곧 task입니다. ISR 쪽의 보호는 더 급한 ISR도 같은 변수를 셀 때 필요합니다.

### `woken`을 내리면 깨운 것을 잊습니다

세 번째 규칙은 어기기 쉽습니다. "초기화는 친절하게 함수 안에서"라고 생각해 첫 줄에 `*woken = pdFALSE;`를 넣는 경우입니다. 함수 하나만 부르는 ISR에서는 아무 문제가 없습니다. 두 개를 부르면 달라집니다.

같은 프로그램에서 큐를 원래대로 두고 봅니다. tick 인터럽트에서 `log_put_from_isr()`로 우선순위가 높은 task를 깨우고, 이어서 기다리는 task가 없는 다른 큐에 넣습니다. 위는 바른 함수, 아래는 두 번째 함수가 `woken`을 먼저 내린 것입니다.

```text
woken after log_put_from_isr = 1, after stat_put_from_isr = 1
woken after log_put_from_isr = 1, after stat_put_from_isr = 0
```

아래에서는 앞에서 깨운 사실이 사라졌습니다. ISR은 `portYIELD_FROM_ISR(0)`을 부르고 나가고, 깨운 task는 기다립니다. 커널 함수는 `pdTRUE`만 쓰므로 이런 일이 없습니다.

반대로 `woken`이 `pdFALSE`라고 해서 전환이 없다는 뜻은 아닙니다. task가 큐를 [잠가 둔 순간](/blog/embedded/rtos/practical-internals/part3-02-semaphore-impl#take--즉시-성공과-block-경로)에 인터럽트가 왔다면 커널은 넣은 수만 적어 두고, 잠금을 푸는 task가 나중에 깨우고 전환합니다. 그래서 `woken`은 `portYIELD_FROM_ISR()`에 넘기는 데만 쓰고, "누가 깨어났는지" 판단하는 데는 쓰지 않습니다.

### 전환을 요청하지 않으면 얼마나 늦나

`woken`을 잃거나 `portYIELD_FROM_ISR()`을 빠뜨렸을 때의 차이입니다. QEMU의 Cortex-M4 보드에서 우선순위 1인 task가 카운터를 올리는 동안 인터럽트가 우선순위 3인 task를 깨웠습니다. `pend IRQ`는 인터럽트를 일으킨 때이고, `at ISR`과 `at handler`는 ISR과 깨어난 task가 각각 본 카운터 값입니다.

```text
[with portYIELD_FROM_ISR]
  pend IRQ at tick=3
  handler ran: low-task progress at ISR=0, at handler=0, tick=3
[without portYIELD_FROM_ISR]
  pend IRQ at tick=66
  handler ran: low-task progress at ISR=0, at handler=19430, tick=67
```

요청하면 카운터가 0일 때 바로 돌았습니다. 요청하지 않으면 tick이 66에서 67로 바뀔 때까지 밀렸고, 그동안 낮은 task가 카운터를 19430까지 올렸습니다. 카운터의 크기는 QEMU의 속도라 의미가 없습니다. 볼 것은 **다음 tick까지 밀린다**는 점입니다. 1 kHz tick이면 최대 1 ms입니다. tick이 메워 주므로 기능은 도는 것처럼 보이고, 응답 시간만 들쭉날쭉합니다. 선점을 끈 구성(`configUSE_PREEMPTION` 0)에서는 tick도 메워 주지 않습니다.

## 하나로 합치면 안 되나

함수 하나가 "지금 ISR 안인가"를 스스로 알아내면 편할 것 같습니다. Cortex-M 포트에는 `xPortIsInsideInterrupt()`가 있어 만들 수는 있습니다. 그래도 나눠 두는 편이 나은 까닭이 있습니다.

- 기다리는 시간을 준 호출이 ISR에서는 조용히 다른 뜻이 됩니다. 이름이 다르면 코드를 읽을 때 보입니다.
- `woken`을 돌려줄 자리가 없어 함수마다 전환을 요청해야 합니다.
- 이 확인 함수가 없는 포트도 있습니다. PC에서 돌리는 POSIX 포트가 그렇습니다.

RTOS마다 선택은 다릅니다. Zephyr의 `k_sem_give()`는 하나로 양쪽에서 부릅니다. 대신 `k_sem_take()`는 ISR에서 부르려면 기다리는 시간이 0이어야 하고, 어기면 assert에 걸립니다([v3.7.0 `kernel/sem.c` L132-L158](https://github.com/zephyrproject-rtos/zephyr/blob/v3.7.0/kernel/sem.c#L132-L158)). 코드를 옮길 때는 함수 이름만 바꾸지 말고 이 약속부터 확인합니다.

## 함수별 짝

| task에서 | ISR에서 | 주의 |
|---|---|---|
| `xQueueSend()`, `xQueueReceive()` | `xQueueSendFromISR()`, `xQueueReceiveFromISR()` | 꽉 차거나 비면 바로 실패 |
| `xSemaphoreGive()` | `xSemaphoreGiveFromISR()` | mutex에는 쓰지 않음 |
| `xSemaphoreTake()` | `xSemaphoreTakeFromISR()` | 위와 같음 |
| `xTaskNotify()`, `xTaskNotifyGive()` | `xTaskNotifyFromISR()`, `vTaskNotifyGiveFromISR()` | 뒤의 것은 돌려주는 값이 없음 |
| `xStreamBufferSend()`, `xMessageBufferSend()` | 이름 뒤에 `FromISR` | 넣은 바이트 수를 돌려줌 |
| `xTaskGetTickCount()` | `xTaskGetTickCountFromISR()` | |
| `xEventGroupSetBits()` | `xEventGroupSetBitsFromISR()` | 부탁만 함. 아래 참고 |
| `xTimerStart()`, `xTimerStop()`, `xTimerReset()` | 이름 뒤에 `FromISR` | 부탁만 함. 아래 참고 |
| `vTaskDelay()`, mutex, `pvPortMalloc()` | 없음 | task로 넘김 |

event group과 timer 함수는 **그 자리에서 일하지 않습니다.** timer task에게 메시지를 보내고, 실제 일은 그 task가 돌 때 합니다. event group은 기다리는 task를 모두 훑어야 해서 걸리는 시간을 미리 알 수 없으므로 ISR에서 하지 않습니다([`event_groups.c` L826](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/event_groups.c#L826)). 그래서 확인할 것이 셋 늘어납니다.

- **설정**이 필요합니다. timer 함수에는 `configUSE_TIMERS`가 1이어야 합니다. `xEventGroupSetBitsFromISR()`과 아래의 `xTimerPendFunctionCallFromISR()`에는 `INCLUDE_xTimerPendFunctionCall`도 1이어야 하는데, [기본값이 0](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/FreeRTOS.h#L290-L291)이라 적지 않으면 빌드가 실패합니다.
- `pdPASS`는 **메시지를 넣었다**는 뜻입니다. timer 큐(`configTIMER_QUEUE_LENGTH`)가 차면 실패합니다.
- timer task의 우선순위가 낮으면 비트가 늦게 바뀝니다. 급하면 task notification을 씁니다.

자기 함수도 같은 방법으로 미룰 수 있습니다. `xTimerPendFunctionCallFromISR()`에 함수와 인자 둘을 주면 timer task가 대신 부릅니다. 전용 task를 만들 만큼 자주 일어나지 않는 일에 알맞습니다. 포인터를 넘겼다면 가리키는 데이터가 그때까지 살아 있어야 합니다. 모든 software timer가 이 task에서 돌므로, 오래 걸리거나 기다리는 일은 맡기지 않습니다.

## 우선순위가 맞아야 부를 수 있습니다

이름이 `FromISR`이어도 모든 인터럽트에서 부를 수 있는 것은 아닙니다. Cortex-M에서 커널은 목록을 고치는 동안 BASEPRI 레지스터로 **경계까지만** 막습니다. 경계는 `configMAX_SYSCALL_INTERRUPT_PRIORITY`입니다.

![Cortex-M4F 포트의 인터럽트 우선순위 구간. 레지스터 값이 경계보다 작은 인터럽트는 critical section에도 들어오므로 FreeRTOS 함수를 부를 수 없다. 경계와 같거나 큰 인터럽트는 FromISR 함수를 부를 수 있다. PendSV와 SysTick은 가장 낮다](/images/blog/practical-internals/diagrams/part3-09-priority-bands.svg)

숫자가 작을수록 급합니다. 경계보다 급한 인터럽트는 커널이 목록을 고치는 도중에도 들어옵니다. 경계 앞뒤로 값을 바꿔 본 실험은 [1-05](/blog/embedded/rtos/practical-internals/part1-05-interrupts-rtos#인터럽트-우선순위는-두-조건으로-정합니다)에, 값을 밀어 넣는 방법과 잘못 적었을 때의 증상은 [2-05](/blog/embedded/rtos/practical-internals/part2-05-cortex-m-context#basepri에는-밀어-넣은-값을-씁니다)에 있습니다.

Cortex-M0와 M0+(ARMv6-M)에는 BASEPRI가 없습니다. 그쪽 포트는 [인터럽트를 모두 막으므로](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM0/portmacro.h#L306-L311) 이런 경계가 없고, 우선순위 때문에 `FromISR` 함수를 못 부르는 일도 없습니다. 대신 critical section의 길이가 모든 인터럽트의 지연에 더해집니다.

자기 함수도 이 조건을 물려받습니다. `log_put_from_isr()`은 안에서 부르는 `xQueueSendFromISR()`이 확인해 줍니다. 커널 함수를 부르지 않고 변수만 지키는 함수라면 **아무도 확인하지 않습니다.** 경계보다 급한 인터럽트는 이 critical section으로도 막히지 않아, 가끔 값이 틀릴 뿐 멈추지도 않습니다. 첫 줄에 커널과 같은 검사를 넣습니다.

```c
void rx_bytes_add_from_isr(uint32_t n)
{
    portASSERT_IF_INTERRUPT_PRIORITY_INVALID();    /* stops when the caller is above the boundary */
    UBaseType_t saved = taskENTER_CRITICAL_FROM_ISR();
    rx_bytes += n;
    taskEXIT_CRITICAL_FROM_ISR(saved);
}
```

이 매크로도 `configASSERT`를 정의해야 동작하고, 우선순위 경계가 없는 포트에서는 비어 있습니다.

**경계보다 급한 인터럽트에서 task를 깨워야 한다면** 두 단계로 나눕니다. 급한 ISR은 데이터만 옮기고, 경계 안쪽의 다른 인터럽트를 대기 상태로 만듭니다(`NVIC_SetPendingIRQ()`). 그 인터럽트가 `FromISR` 함수를 부릅니다. 쓰지 않는 주변장치의 인터럽트 번호 하나를 골라 씁니다.

## 증상으로 찾기

| 증상 | 먼저 볼 것 |
|---|---|
| ISR에서 `port.c`의 `VECTACTIVE` assert | 이름에 `FromISR`이 없는 커널 함수. 감싼 함수의 **안쪽**까지 봄 |
| `ucCurrentPriority >= ucMaxSysCallPriority` assert | 그 인터럽트의 우선순위. 정하지 않으면 0 |
| 깨운 task가 0–1 tick씩 늦음 | `portYIELD_FROM_ISR(woken)`이 있는지, 중간에 `woken`을 내리는 함수가 있는지 |
| 함수를 하나 더 부르고부터 늦음 | 뒤에 부른 함수가 `*woken = pdFALSE`를 하는지 |
| event group 비트가 가끔 안 켜짐 | `xEventGroupSetBitsFromISR()`의 반환값, timer 큐 길이 |
| 카운터가 조금씩 모자람 | task 쪽도 막고 고치는지. 경계보다 급한 인터럽트와 함께 쓰는지 |
| `xTimerPendFunctionCallFromISR`이 없다는 빌드 오류 | `INCLUDE_xTimerPendFunctionCall`과 `configUSE_TIMERS` |

assert의 메시지는 `configASSERT`를 정의해야 나옵니다. 개발하는 동안에는 반드시 켭니다.

## 정리

- 인터럽트용 함수는 기다리지 않고, 이전 상태를 돌려놓고, `woken`을 올리기만 하고, 전환은 부른 쪽에 맡깁니다.
- 커널 함수를 감싼 자기 함수도 두 벌로 만들고 이름으로 구분합니다.
- 함께 세는 변수는 task 쪽도 막습니다. 합이 맞는지로는 확인되지 않으니, 그 틈만 반복하는 시험을 만듭니다.
- event group과 timer의 `FromISR` 함수는 부탁만 합니다. 성공은 "넣었다"는 뜻입니다.
- 이 모든 것은 경계와 같거나 덜 급한 인터럽트에서만 통합니다.

다음 편 [3-10](/blog/embedded/rtos/practical-internals/part3-10-deadlock)에서는 여러 task가 서로를 기다리다 모두 멈추는 deadlock을 봅니다.

## 직접 돌려 보기

`log-api.c`와 아래 `log-test.c`를 [1-06의 `build.sh`와 커널 소스](/blog/embedded/rtos/practical-internals/part1-06-sync-basics#직접-돌려-보기), [3-07의 `FreeRTOSConfig.h`](/blog/embedded/rtos/practical-internals/part3-07-queue-impl#직접-돌려-보기)와 같은 폴더에 둡니다. 설정에서 `configUSE_TICK_HOOK`은 1로 바꿉니다.

```bash
sh build.sh log-test.c -o log-test && ./log-test
sh build.sh -DRESET_WOKEN log-test.c -o log-test && ./log-test
sh build.sh -DFULL log-test.c -o log-test && ./log-test
sh build.sh -DFULL -DNO_GUARD log-test.c -o log-test && ./log-test
```

<details>
<summary>log-test.c 전체</summary>

```c title="log-test.c"
#include <stdio.h>
#include <stdlib.h>
#include "FreeRTOS.h"
#include "task.h"
#include "queue.h"

#ifdef FULL                                    /* every put fails: the two sides only count */
#undef  xQueueSend
#undef  xQueueSendFromISR
#define xQueueSend(q, rec, wait)          ((void)(rec), (void)(wait), errQUEUE_FULL)
#define xQueueSendFromISR(q, rec, woken)  ((void)(rec), (void)(woken), errQUEUE_FULL)
#endif
#ifdef NO_GUARD                                /* the mistake: the task side is not protected */
#undef  taskENTER_CRITICAL
#undef  taskEXIT_CRITICAL
#define taskENTER_CRITICAL()
#define taskEXIT_CRITICAL()
#endif
#include "log-api.c"

static QueueHandle_t stat_q;                   /* nobody waits on this one */
static volatile uint32_t from_task, from_isr, received;
static volatile int woken_1 = -1, woken_2 = -1, stop;

static BaseType_t stat_put_from_isr(uint32_t v, BaseType_t *woken)
{
#ifdef RESET_WOKEN
    *woken = pdFALSE;                          /* the mistake */
#endif
    return xQueueSendFromISR(stat_q, &v, woken);
}

void vApplicationTickHook(void)                /* runs inside the tick interrupt */
{
    BaseType_t woken = pdFALSE;
    log_rec_t rec = { 1, 0 };
    if (stop) return;
    log_put_from_isr(&rec, &woken);
    from_isr++;
    if (woken_1 < 0 && woken) {
        woken_1 = (int)woken;
        stat_put_from_isr(7, &woken);
        woken_2 = (int)woken;
    }
    portYIELD_FROM_ISR(woken);
}

static void reader(void *arg)                  /* priority 3 */
{
    log_rec_t rec;
    (void)arg;
    for (;;)
        if (xQueueReceive(log_q, &rec, portMAX_DELAY) == pdPASS) {
            received++;
            if (received % 16 == 0) vTaskDelay(1);   /* a slow output now and then */
        }
}

static void worker(void *arg)                  /* priority 1 */
{
    log_rec_t rec = { 2, 0 };
    (void)arg;
    vTaskDelay(1);
    while (xTaskGetTickCount() < 500) {
        for (int i = 0; i < 100; i++) log_put(&rec, 0);
        from_task += 100;
    }
    stop = 1;
    vTaskDelay(20);                            /* let the reader empty the queue */
#ifndef FULL
    printf("woken after log_put_from_isr = %d, after stat_put_from_isr = %d\n", woken_1, woken_2);
#endif
    printf("from interrupt %u, uncounted %u\n", (unsigned)from_isr,
           (unsigned)(from_task + from_isr - received - log_dropped));
    exit(0);
}

int main(void)
{
    log_q = xQueueCreate(8, sizeof(log_rec_t));
    stat_q = xQueueCreate(8, sizeof(uint32_t));
    xTaskCreate(reader, "reader", 1024, NULL, 3, NULL);
    xTaskCreate(worker, "worker", 1024, NULL, 1, NULL);
    vTaskStartScheduler();
    return 0;
}
```

</details>

macOS, Apple clang 21.0.0에서 세 번 넘게 돌렸습니다. 보호를 뺀 쪽에서 잃은 수는 여섯 번에 424개에서 443개 사이였고, PC가 바쁠 때는 298개였습니다. tick 인터럽트 하나만 있으므로 겹친 인터럽트에서 이전 상태를 돌려놓는 부분은 확인하지 못합니다. `log-api.c`와 `rx_bytes_add_from_isr()`은 `ARM_CM4F` 포트로 컴파일되는 것도 확인했습니다. `portYIELD_FROM_ISR()`을 비교한 tick 출력은 arm-none-eabi-gcc 16.2.0과 QEMU 11.1.3 `mps2-an386`에서 얻었고, 그 시험 프로그램은 싣지 않았습니다.

## 근거 자료

- FreeRTOS V11.2.0 [`ARM_CM4F/portmacro.h` L85-L122](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM4F/portmacro.h#L85-L122): 전환 요청과 인터럽트를 막는 매크로
- 같은 버전 [`ARM_CM4F/port.c` L851-L888](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM4F/port.c#L851-L888): 우선순위 검사
- 같은 버전 [`queue.c` L1189-L1290](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/queue.c#L1189-L1290), [`timers.h` L1155-L1159](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/timers.h#L1155-L1159): `woken`을 쓰는 자리, 메시지를 넣은 결과

## 관련 항목

- [1-05: 인터럽트와 RTOS](/blog/embedded/rtos/practical-internals/part1-05-interrupts-rtos) — ISR과 task로 일을 나누고 큐 길이를 정하기
- [3-01: Critical Section](/blog/embedded/rtos/practical-internals/part3-01-critical-section) — 막는 방법마다 누가 들어오지 못하는지
- [3-08: Event Group](/blog/embedded/rtos/practical-internals/part3-08-event-group) — 비트 설정을 timer task에 맡기는 이유
- [Recipe 6-09: ISR-Safe API 설계](/blog/embedded/modern-recipes/part6-09-isr-api) — ISR과 task가 변수를 나눠 쓸 때 어긋나는 모습
