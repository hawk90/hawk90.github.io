---
title: "Preemption과 Cooperation — 강제 전환 vs 자발 양보"
slug: "embedded/rtos/practical-internals/part1-04-preemption"
date: 2026-05-04T09:04:00
description: "제어 task가 반쯤 바뀐 게인을 읽습니다. configUSE_PREEMPTION을 0으로 두면 사라지지만 응답이 늦어지고, 인터럽트가 전환을 요청하면 다시 나타납니다. 여섯 구성을 돌려 전환이 어디서 일어나는지 확인하고, 선점을 꺼도 되는 조건을 정합니다."
series: "Practical RTOS Internals"
seriesOrder: 4
tags: [rtos, preemption, cooperative, yield, tick]
draft: false
topics: ["embedded", "embedded/rtos"]
---

## 한 줄 요약

> **선점을 끄는 것은 데이터를 보호하는 방법이 아닙니다.** 커널이 스스로 끼워 넣던 전환만 없앱니다. 양보하는 줄과 전환을 요청하는 인터럽트는 그대로 남고, 급한 task는 다른 task가 비켜 줄 때까지 늦어집니다.

## 어떤 문제를 푸는가

모터를 돌리는 task가 둘 있습니다. 우선순위 1인 `tuner`는 5 tick 동안 계산해 새 게인 `kp`와 `kd`를 만듭니다. 오차에 얼마나 세게 반응할지 정하는 두 계수이고, 함께 계산한 짝으로 써야 합니다. 우선순위 3인 `control`은 2 tick마다 깨어나 두 값을 읽습니다. 그런데 모터가 가끔 튑니다. 기록을 보니 `control`이 **새 `kp`와 옛 `kd`를 함께** 쓰고 있었습니다.

```c
gain.kp = kp;          /* early in the calculation */
/* ... four more ticks of work ... */
gain.kd = kd;
```

`tuner`가 두 줄 사이에 있을 때 `control`이 끼어든 것입니다. `FreeRTOSConfig.h`에서 `configUSE_PREEMPTION`을 0으로 바꾸자 증상이 사라졌습니다. **이걸로 끝내도 될까요?**

답하려면 task가 언제 바뀌는지 알아야 합니다. 이 글은 FreeRTOS V11.2.0의 단일 코어를 기준으로, 선점을 켰을 때와 껐을 때 전환이 일어나는 자리를 견줍니다.

## task가 바뀌는 자리

더 급한 task가 실행할 수 있게 되었을 때 커널이 바로 바꿔 주면 **선점형**(preemptive), 돌던 task가 스스로 내줄 때까지 기다리면 **협력형**(cooperative)입니다. 어느 쪽이든 커널은 누군가 전환을 요청했을 때만 다음 task를 고릅니다. `configUSE_PREEMPTION`은 그 요청 가운데 일부를 넣고 뺍니다.

| 일어난 일 | 1 (선점형) | 0 (협력형) |
|---|---|---|
| tick 인터럽트가 더 높은 task를 깨움 | 그 tick에 전환 | 깨우기만 함 |
| tick이 왔고 같은 우선순위 task가 기다림 | 교대 (`configUSE_TIME_SLICING`이 1일 때) | 교대 없음 |
| task가 더 높은 task를 실행할 수 있게 함. 큐나 semaphore로 깨움, 새로 만듦, `vTaskResume()`, 우선순위 변경 | 그 함수 안에서 전환 | 전환 없음 |
| 멈춰 둔 스케줄러를 `xTaskResumeAll()`로 다시 켬 | 미뤄 둔 전환을 그 함수 안에서 함 | 전환 없음 |
| 인터럽트가 더 높은 task를 깨우고 **전환을 요청함** | 인터럽트가 끝나면 전환 | **똑같이 전환** |
| 인터럽트가 깨우기만 하고 요청을 빠뜨림 | 다음 tick에 전환 | 깨우기만 함 |
| idle task가 한 바퀴 돎 | 우선순위 0인 다른 task가 있으면 양보 (`configIDLE_SHOULD_YIELD`가 1일 때) | 매번 양보 |
| task가 `taskYIELD()`를 부름 | 우선순위가 같거나 높은 task로 | 똑같음 |
| task가 `vTaskDelay()`나 빈 큐에서 잠들거나, 자신을 멈추거나 지움 | 다음 task로 | 똑같음 |

0일 때 사라지는 것은 첫 네 줄과 여섯째 줄입니다. "깨우기만 함"은 실행할 수 있는 목록에 올려 둘 뿐이라는 뜻이고, 그 task는 돌던 task가 양보하거나 잠들 때까지 기다립니다. 돌던 것이 idle task라면 [한 바퀴마다 양보하므로](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L5827-L5861) 오래 기다리지 않습니다. 소스에서는 [`tasks.c` L67-L72](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L67-L72)와 [`queue.c` L85-L89](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/queue.c#L85-L89)가 0일 때 양보 매크로를 비웁니다. tick이 전환을 요청하는 [세 곳](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L4826-L4919)도 1일 때만 컴파일됩니다.

다섯째 줄은 다릅니다. `portYIELD_FROM_ISR()`은 이 설정을 보지 않습니다.

### 요청과 전환은 따로 일어납니다

Cortex-M에서 요청은 PendSV라는 예외를 대기 상태로 표시하는 일입니다. `portYIELD_FROM_ISR(pdTRUE)`는 ICSR(Interrupt Control and State Register) 레지스터의 [bit 28에 1을 쓰고](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM3/portmacro.h#L88-L111) 돌아옵니다. PendSV는 [우선순위가 가장 낮으므로](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM3/port.c#L388-L391) 다른 인터럽트가 모두 끝난 뒤에야 실행되고, 그때 레지스터를 바꿉니다. 바꾸는 과정은 [2-05](/blog/embedded/rtos/practical-internals/part2-05-cortex-m-context)에 있습니다. `taskENTER_CRITICAL()`로 막은 구간에서도 PendSV가 막히므로, 그 안에서 한 요청은 구간을 나온 뒤에 이루어집니다.

인터럽트의 요청이 협력형에서도 통하는지 QEMU에서 확인했습니다. 우선순위 1인 `lo`가 타이머 인터럽트를 일으키면 인터럽트가 semaphore를 주어 우선순위 3인 `hi`를 깨웁니다. `lo`는 바로 다음 줄에서 `hi`가 이미 돌았는지 봅니다.

인터럽트 함수만 옮긴 발췌입니다.

```c title="isryield.c (발췌)"
void TIMER0_IRQHandler(void)
{
    BaseType_t w = pdFALSE;
    xSemaphoreGiveFromISR(sem, &w);
    woken_seen = w;
    portYIELD_FROM_ISR(USE_YIELD ? w : pdFALSE);
}
```

```text
USE_YIELD=1 PREEMPTION=1 woken=1 hi_ran right after IRQ=1, hi ran at tick +0
USE_YIELD=0 PREEMPTION=1 woken=1 hi_ran right after IRQ=0, hi ran at tick +1
USE_YIELD=1 PREEMPTION=0 woken=1 hi_ran right after IRQ=1, hi ran at tick +0
```

`woken`은 커널이 "더 높은 task를 깨웠으니 전환이 필요하다"고 알려 준 값입니다. 셋째 줄에서 선점을 껐는데도 `hi`는 인터럽트 직후에 돌았습니다. 둘째 줄처럼 요청을 빠뜨리면 선점형에서는 다음 tick이 메워 줍니다. 협력형에서 요청까지 빠뜨린 넷째 조합은 5초 뒤 강제로 끝낼 때까지 아무것도 출력하지 않았습니다. `lo`가 `while (!hi_ran) {}`에서 비켜 주지 않기 때문입니다. 요청을 빠뜨려 늦는 증상을 재고 찾는 방법은 [Recipe 6-03](/blog/embedded/modern-recipes/part6-03-scheduler-internals)에 있습니다.

## 여섯 구성으로 돌려 봅니다

처음의 문제를 PC에서 도는 POSIX 포트로 옮겼습니다. `tuner`는 5 tick 계산하는 동안 첫 tick 끝에 `kp`를, 마지막 tick 끝에 `kd`를 씁니다. `control`은 1,000번 깨어나면서 결과를 셉니다. `late`는 예정한 tick을 넘겨 시작한 횟수, `worst`는 가장 늦은 시작, `mixed`는 두 게인이 서로 다른 계산에서 나온 횟수입니다.

```text
A preemptive                        late   42  worst 1 ticks  mixed 793
B cooperative                       late  818  worst 8 ticks  mixed   0
C cooperative, yields               late   54  worst 2 ticks  mixed 797
D cooperative, yields, store once   late   67  worst 3 ticks  mixed   0
E cooperative, ISR wakes control    late   35  worst 1 ticks  mixed 798
F preemptive, store in critical     late   28  worst 1 ticks  mixed   0
```

`late`와 `worst`에는 PC가 다른 일로 바빠서 생긴 지연도 들어 있습니다. 그래서 몇십 번 수준의 차이는 읽지 않고, B만 수백 번이라는 것과 `mixed`가 0인지를 봅니다.

![세 구성의 시간 순서. 선점형은 tuner가 kp를 쓴 뒤 kd를 쓰기 전에 control이 2, 4 tick에 끼어들어 섞인 게인을 읽는다. 협력형은 섞이지 않지만 3 tick 늦는다. 협력형이라도 인터럽트가 전환을 요청하면 선점형과 같다](/images/blog/rtos/diagrams/part1-04-where-it-switches.svg)

- **A (선점형)**: 처음의 증상입니다. `control`은 제때 돌지만 열 번에 여덟 번꼴로 섞인 게인을 읽습니다. 틈을 4 tick으로 크게 벌려 둔 프로그램이라 이렇게 잦습니다. 두 줄이 붙어 있는 실제 코드라면 며칠에 한 번일 수 있습니다.
- **B (협력형)**: 섞이지 않는 대신 `control`이 늦습니다. `tuner`가 막 시작한 직후에 깨어나면 5 tick 가까이 기다립니다. 주기가 2 tick이니 두 번을 놓치는 시간입니다. `worst`의 8에는 PC가 바빠서 생긴 지연이 더해져 있습니다.
- **C (협력형, tick마다 양보)**: 늦지 않게 하려고 계산 사이에 `taskYIELD()`를 넣었습니다. 늦는 문제는 풀렸지만 섞인 게인이 돌아왔습니다. `kp`와 `kd` 사이에도 양보하는 줄이 생겼기 때문입니다.
- **D (협력형, 모아서 씀)**: 계산은 지역 변수에서 하고 끝에 두 값을 이어서 씁니다. 두 줄 사이에 양보가 없으므로 섞이지 않습니다.
- **E (협력형, 인터럽트가 깨움)**: B와 `tuner` 코드가 같습니다. `control`을 `xTaskDelayUntil()` 대신 인터럽트가 semaphore로 깨우고 전환을 요청하게만 바꿨습니다. 결과는 A와 같습니다. **협력형인데도 아무 줄 사이에서나 끼어듭니다.**
- **F (선점형, 모아서 critical section 안에서 씀)**: 제때 돌고 섞이지도 않습니다.

E가 처음 질문의 답입니다. 지금은 0으로 바꿔 증상이 사라졌더라도, 나중에 누군가 센서를 인터럽트로 바꾸면 `tuner`를 건드리지 않았는데 버그가 돌아옵니다. [FreeRTOS 책의 4.12.5](https://github.com/FreeRTOS/FreeRTOS-Kernel-Book/blob/main/ch04.md#4125-cooperative-scheduling)도 협력형의 전환 지점을 설명하면서 인터럽트가 전환을 직접 요청하지 않는다는 가정을 앞에 둡니다.

### 고친 코드

A를 F로 바꾸는 데는 설정이 필요 없습니다. 계산을 밖으로 빼고, 두 값을 쓰는 순간만 막습니다.

```c
unsigned kp = compute_kp();      /* preemption is harmless here */
unsigned kd = compute_kd();

taskENTER_CRITICAL();
gain.kp = kp;
gain.kd = kd;
taskEXIT_CRITICAL();
```

`control`이 읽는 쪽은 그대로 두었습니다. 우선순위가 더 높고 두 값을 읽는 사이에 잠들지 않아서, 읽는 도중에 `tuner`가 끼어들지 못하기 때문입니다. 둘 가운데 하나라도 아니라면 읽을 때도 같은 구간으로 감싸 복사합니다. 어디까지를 한 덩어리로 묶을지는 [1-06](/blog/embedded/rtos/practical-internals/part1-06-sync-basics), 상대에 따라 무엇으로 막을지는 [3-01](/blog/embedded/rtos/practical-internals/part3-01-critical-section)에서 정합니다.

## 선점을 꺼도 되는가

기본은 1로 두고 공유하는 데이터를 보호하는 쪽을 권합니다. 0이 유리한 때는 task가 몇 개뿐이고 모두 짧게 일하고 스스로 잠드는 펌웨어입니다. 전환될 수 있는 줄이 코드에 보이므로 따져 볼 곳이 적습니다. 그 이득을 얻으려면 다음 네 가지가 모두 참이어야 합니다.

| 조건 | 확인하는 방법 | 어긋나면 |
|---|---|---|
| 다른 task가 양보 없이 도는 **가장 긴** 구간이 급한 task의 여유보다 짧음 | 구간마다 앞뒤에서 시각을 읽어 최댓값을 남김. 라이브러리 호출도 포함 | B처럼 늦음 |
| 쓰는 쪽도 읽는 쪽도 **첫 접근부터 마지막 접근까지** 양보하거나 잠드는 함수가 없음 | 그 사이에서 부르는 함수를 끝까지 따라가 봄 | C처럼 섞임 |
| 인터럽트가 `portYIELD_FROM_ISR()`로 전환을 요청하지 않음 | 이름으로 검색. `portEND_SWITCHING_ISR()`도 찾음 | E처럼 섞임 |
| 코어가 하나임 | `configNUMBER_OF_CORES` | 다른 코어의 task가 동시에 읽고 씀 |

첫 줄의 여유는 마감까지의 시간에서 자기 실행 시간과 더 높은 task가 쓰는 시간을 뺀 값입니다. B의 `control`은 마감이 2 tick이므로, `tuner`의 구간이 5 tick이면 다른 것을 볼 필요도 없이 안 됩니다. 정확한 계산은 [1-10](/blog/embedded/rtos/practical-internals/part1-10-realtime-analysis)에서 합니다.

둘째 줄은 읽는 쪽에서 빠뜨리기 쉽습니다. D에서 `control`이 `kp`를 읽고 `vTaskDelay(1)`로 쉰 뒤 `kd`를 읽게 바꾸자, 쓰는 쪽은 그대로인데 1,000번 가운데 200번쯤 섞였습니다.

**가끔만 잠드는 함수**도 조심합니다. `xQueueSend()`는 빈자리가 있으면 협력형에서 전환하지 않지만, 큐가 가득 차고 대기 시간을 주었다면 잠듭니다. 평소에는 멀쩡하다가 큐가 밀린 날에만 섞입니다.

셋째 줄을 지키면 대신 인터럽트가 깨운 task도 다음 양보까지 기다립니다. 인터럽트에 빨리 답해야 하는 task가 있다면 이 조건은 맞추기 어렵습니다. 하나라도 어긋나면 1로 두고 보호합니다. 어긋난 채 0으로 두면 늦어지는 손해만 남습니다.

인터럽트와 task가 함께 고치는 데이터에는 이 표가 소용없습니다. 인터럽트 자체는 두 방식 모두에서 언제든 끼어듭니다.

## Tick Rate 선택

tick은 선점형에서 전환을 요청하는 때이면서, 두 방식 모두에서 `vTaskDelay()`의 눈금입니다. 주기를 정하는 기준은 [2-08](/blog/embedded/rtos/practical-internals/part2-08-tick-timer)에 있습니다. 여기서는 대기 시간을 읽는 법만 봅니다. `vTaskDelay(1)`은 "1 tick 동안"이 아니라 **"다음 tick이 올 때까지"** 입니다. QEMU에서 tick 직후와 tick이 90% 지난 때에 각각 불렀습니다.

```text
SysTick reload+1 = 25000 cycles per tick
right after tick: vTaskDelay(1) blocked for 25088 cycles (1.00 ticks)
late in tick : vTaskDelay(1) blocked for 2624 cycles (0.10 ticks)
```

같은 호출이 1 tick도 되고 0.1 tick도 됩니다. 첫 tick은 이미 일부가 지났기 때문입니다. 깨어난 뒤 실제로 도는 시각은 앞의 표를 따릅니다. 협력형이라면 여기에 다른 task의 가장 긴 구간이 더해집니다.

할 일이 없을 때 tick을 멈춰 전력을 아끼는 tickless는 [2-09](/blog/embedded/rtos/practical-internals/part2-09-tickless)에서 다룹니다.

## 자주 하는 실수

> ⚠️ 양보하면 낮은 task도 돈다고 생각함

`taskYIELD()`를 부른 task는 여전히 실행할 수 있는 상태입니다. 같거나 높은 우선순위에 기다리는 task가 없으면 자기가 다시 뽑힙니다. 낮은 task에 CPU를 주려면 `vTaskDelay()`처럼 실제로 잠들어야 합니다.

> ⚠️ 협력형에서 상태를 확인하며 돎

`while (!done) {}`은 `done`을 바꿔 줄 task에게 차례를 주지 않습니다. 선점형에서도 그 task의 우선순위가 더 낮으면 같은 일이 생깁니다. semaphore나 [task notification](/blog/embedded/rtos/practical-internals/part1-05-interrupts-rtos#isr과-task-통신-메커니즘-비교)을 기다리며 잠듭니다.

> ⚠️ critical section 안에서 출력함

막은 동안에는 tick도, 전환도, 커널을 쓰는 인터럽트도 기다립니다. 값만 복사하고 나와서 출력합니다. 인터럽트 함수가 길어도 결과는 같으므로, 긴 일은 [task로 넘깁니다](/blog/embedded/rtos/practical-internals/part1-05-interrupts-rtos).

## 정리

- `configUSE_PREEMPTION`이 0이면 tick과 커널 함수가 넣던 전환이 사라집니다. 양보, 잠들기, 인터럽트의 전환 요청은 남습니다.
- 섞인 값이 사라졌다면 보호된 것이 아니라 전환 자리가 옮겨 간 것입니다. 양보하는 줄이나 인터럽트를 하나 더하면 돌아올 수 있습니다.
- 협력형에서 급한 task가 늦는 시간은 다른 task의 가장 긴 구간이 정합니다.
- 여러 값을 짝지어 넘길 때는 계산을 끝낸 뒤 모아서 쓰고, 선점형이면 그 순간을 막습니다.

코어가 둘 이상이면 커널은 깨어난 task보다 낮은 우선순위를 돌리는 코어를 찾아 [그 코어에 전환을 요청합니다](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L890). 이 경우는 [4-07](/blog/embedded/rtos/practical-internals/part4-07-smp-rtos)에서 봅니다.

다음 편에서는 전환을 요청하는 쪽인 **인터럽트**를 다룹니다. 인터럽트 안에서 무엇을 부를 수 있고, 긴 일을 어떻게 task로 넘기는지 봅니다.

## 직접 돌려 보기

[1-06의 `build.sh`](/blog/embedded/rtos/practical-internals/part1-06-sync-basics#직접-돌려-보기)와 커널 소스를 같은 폴더에 둡니다. `FreeRTOSConfig.h`는 [3-07](/blog/embedded/rtos/practical-internals/part3-07-queue-impl#직접-돌려-보기)의 것에서 두 줄의 값을 바꾸고 한 줄을 더합니다.

```c
#define configUSE_PREEMPTION              PREEMPT
#define configUSE_TICK_HOOK               1
#define INCLUDE_xTaskDelayUntil           1
```

여섯 구성을 차례로 빌드해 실행합니다. `run.sh`로 저장하고 `sh run.sh`로 부릅니다. 1분쯤 걸립니다.

```bash title="run.sh"
run() {
  printf '%-36s' "$1"; shift
  sh build.sh "$@" gains.c -o gains && ./gains
}
run "A preemptive"                     -DPREEMPT=1
run "B cooperative"                    -DPREEMPT=0
run "C cooperative, yields"            -DPREEMPT=0 '-DSTEP()=taskYIELD()'
run "D cooperative, yields, store once" -DPREEMPT=0 '-DSTEP()=taskYIELD()' -DPUBLISH_ONCE=1
run "E cooperative, ISR wakes control" -DPREEMPT=0 -DWAKE_FROM_ISR=1
run "F preemptive, store in critical"  -DPREEMPT=1 -DPUBLISH_ONCE=1 -DPROTECT=1
```

<details>
<summary>gains.c 전체</summary>

```c title="gains.c"
#include <stdio.h>
#include <stdlib.h>
#include "FreeRTOS.h"
#include "task.h"
#include "semphr.h"

#ifndef STEP
#define STEP()                            /* runs after each tick of work */
#endif
#ifndef PUBLISH_ONCE
#define PUBLISH_ONCE 0                    /* 1: compute first, then store both */
#endif
#ifndef PROTECT
#define PROTECT 0                         /* 1: store both in a critical section */
#endif
#ifndef WAKE_FROM_ISR
#define WAKE_FROM_ISR 0                   /* 1: an interrupt wakes control */
#endif

static volatile struct { unsigned kp, kd; } gain;     /* always from one set */
static SemaphoreHandle_t sample;
static volatile TickType_t isr_at;        /* when the interrupt gave it */

void vApplicationTickHook(void)           /* runs inside the tick interrupt */
{
    BaseType_t woken = pdFALSE;
    if (WAKE_FROM_ISR && xTaskGetTickCountFromISR() % 2 == 0) {
        isr_at = xTaskGetTickCountFromISR();
        xSemaphoreGiveFromISR(sample, &woken);
    }
    portYIELD_FROM_ISR(woken);
}
static void work_1_tick(void)             /* busy until the tick count moves */
{
    TickType_t t = xTaskGetTickCount();
    while (xTaskGetTickCount() == t) {}
}
static void tuner(void *arg)              /* priority 1: a new set takes 5 ticks */
{
    (void)arg;
    for (unsigned set = 1;; set++) {
        unsigned kp = 0, kd = 0;
        for (int part = 0; part < 5; part++) {
            work_1_tick();
            if (part == 0) { kp = set; if (!PUBLISH_ONCE) gain.kp = kp; }
            if (part == 4) { kd = set; if (!PUBLISH_ONCE) gain.kd = kd; }
            STEP();
        }
        if (PUBLISH_ONCE) {
            if (PROTECT) taskENTER_CRITICAL();
            gain.kp = kp;
            gain.kd = kd;
            if (PROTECT) taskEXIT_CRITICAL();
        }
        taskYIELD();
    }
}
static void control(void *arg)            /* priority 3: every 2 ticks */
{
    (void)arg;
    TickType_t planned = xTaskGetTickCount(), worst = 0;
    unsigned late = 0, mixed = 0;
    for (int i = 0; i < 1000; i++) {
        if (WAKE_FROM_ISR) {
            xSemaphoreTake(sample, portMAX_DELAY);
            planned = isr_at;
        } else {
            xTaskDelayUntil(&planned, 2);
        }
        TickType_t delay = xTaskGetTickCount() - planned;
        if (delay > 0) late++;
        if (delay > worst) worst = delay;
        if (gain.kp != gain.kd) mixed++;
    }
    printf("late %4u  worst %lu ticks  mixed %3u\n", late, (unsigned long)worst, mixed);
    exit(0);
}
int main(void)
{
    sample = xSemaphoreCreateBinary();
    xTaskCreate(control, "control", configMINIMAL_STACK_SIZE, NULL, 3, NULL);
    xTaskCreate(tuner,   "tuner",   configMINIMAL_STACK_SIZE, NULL, 1, NULL);
    vTaskStartScheduler();
    return 0;
}
```

</details>

macOS 27.2.1, Apple clang 21.0.0에서 다른 작업이 함께 도는 상태로 얻었습니다. `mixed`가 0인 구성과 아닌 구성은 되풀이해도 같았고, `late`의 작은 수는 실행할 때마다 달랐습니다. `isryield.c`와 `vTaskDelay(1)`의 결과는 FreeRTOS V11.2.0 `ARM_CM3`, arm-none-eabi-gcc 16.2.0 `-O2`, QEMU 11.1.3 `mps2-an385 -icount shift=5`에서 얻었고 전체 소스는 싣지 않았습니다. 협력형에서도 인터럽트의 요청이 통하는 것은 위의 E로 확인할 수 있습니다. cycle은 명령 수에 비례하는 가상 시간이라 보드의 시간이 아닙니다.

## 근거 자료

- FreeRTOS V11.2.0 [`tasks.c`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c): 양보 매크로(L67-L109), `xTaskResumeAll()`의 전환(L4136), idle task의 양보(L5827-L5861), tick이 전환을 요청하는 조건(L4826, L4861, L4909), 빠뜨린 요청의 기록(L5456-L5458)
- 같은 버전 [`ARM_CM3/portmacro.h`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM3/portmacro.h), [`ARM_CM3/port.c`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM3/port.c): 전환 요청과 PendSV의 우선순위
- [Mastering the FreeRTOS Real Time Kernel, 4.12.5](https://github.com/FreeRTOS/FreeRTOS-Kernel-Book/blob/main/ch04.md#4125-cooperative-scheduling): 협력형에서 전환이 일어나는 때와 그 가정
- Arm DDI 0403E.e(Armv7-M Architecture Reference Manual) B1.5.4: 예외의 우선순위와 선점

## 관련 항목

- [1-03: 스케줄링 알고리즘](/blog/embedded/rtos/practical-internals/part1-03-scheduling-algorithms) — 우선순위를 어떤 순서로 줄지
- [1-05: 인터럽트와 RTOS](/blog/embedded/rtos/practical-internals/part1-05-interrupts-rtos) — 다음 편. 전환을 요청하는 인터럽트의 규칙
- [1-06: 동기화 기초](/blog/embedded/rtos/practical-internals/part1-06-sync-basics) — 드물게 섞이는 값을 일부러 드러내는 시험
- [Recipe 6-03: RTOS Scheduler 동작 분석](/blog/embedded/modern-recipes/part6-03-scheduler-internals) — 깨어난 task가 늦을 때 지연을 재서 원인 고르기
