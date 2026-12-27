---
title: "RTOS Tick과 타이머 — SysTick·Generic Timer·configTICK_RATE_HZ"
slug: "embedded/rtos/practical-internals/part2-08-tick-timer"
date: 2026-05-05T09:18:00
description: "tick을 1000 Hz에서 100 Hz로 낮추자 5 ms 대기가 사라지고 낮은 태스크가 멈췄습니다. 대기 시간이 tick 수로 바뀔 때 무엇을 잃는지 실행으로 확인하고, tick 주기를 정하는 기준과 SysTick, RISC-V 타이머의 설정 조건을 정리합니다."
series: "Practical RTOS Internals"
seriesOrder: 18
tags: [tick, systick, hw-timer, time-slice]
draft: false
topics: ["embedded", "embedded/rtos"]
---

## 한 줄 요약

> **커널은 ms를 모르고 tick만 셉니다.** 한 tick보다 짧은 대기는 0이 되어 사라지고, 한 tick 대기는 거의 0에서 한 tick 사이 어디든 될 수 있습니다. tick 주기를 바꾸기 전에 코드에 있는 가장 짧은 대기부터 찾습니다.

## 어떤 문제를 푸는가

센서에 변환을 시키고 5 ms 뒤에 값을 읽는 태스크가 있습니다. 잘 돌던 코드인데, CPU가 덜 깨도록 `configTICK_RATE_HZ`를 1000에서 100으로 낮추자 두 가지가 달라졌습니다. 센서 값이 이상하고, 우선순위가 낮은 로그 태스크가 한 줄도 찍지 않습니다. 바꾼 것은 설정 한 줄뿐입니다.

**5 ms 대기는 어디로 갔을까요? 그리고 tick 주기는 무엇을 보고 정해야 할까요?** 커널은 FreeRTOS **V11.2.0**이고, 타이머 설정은 Cortex-M4F 포트를 기준으로 봅니다.

## 5 ms가 0이 됩니다

센서 태스크의 대기는 한 줄입니다.

```c
vTaskDelay(pdMS_TO_TICKS(5));
```

`pdMS_TO_TICKS(ms)`는 `ms * configTICK_RATE_HZ / 1000`을 계산하고 [소수점 아래를 버립니다](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/projdefs.h#L42). 1000 Hz에서는 5이지만 100 Hz에서는 0.5를 버려 0이 됩니다. `vTaskDelay(0)`은 태스크를 재우지 않고 [다른 태스크에 양보만 합니다](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L2458-L2499). 양보를 받을 수 있는 것은 우선순위가 같은 태스크뿐이라, 센서 태스크는 쉬지 않고 돕니다.

PC의 POSIX 포트에서 같은 구조를 1초씩 돌렸습니다. 우선순위 2인 센서 태스크와, 늘 할 일이 있는 우선순위 1인 로그 태스크입니다.

```text
tick 1000 Hz: wait = 5 ticks, reads in 1 s = 198, logger ran: yes
tick  100 Hz: wait = 0 ticks, reads in 1 s = 1720928, logger ran: no
```

1초에 약 200번이던 읽기가 170만 번이 되었습니다. 변환이 끝나기 전에 읽으니 값이 이상하고, CPU를 놓지 않으니 로그 태스크는 한 번도 실행되지 못했습니다. 읽은 횟수는 PC 속도에 따라 달라지지만, 0 tick과 `no`는 세 번 모두 같았습니다.

## 한 tick은 한 tick보다 짧습니다

그럼 0만 피하면 될까요? 15 ms를 기다린다고 합시다. 100 Hz에서 `pdMS_TO_TICKS(15)`는 1입니다. `vTaskDelay(1)`은 "10 ms 동안"이 아니라 **"다음 tick이 올 때까지"** 입니다.

![100 Hz tick에서 15 ms를 요청한 네 경우. vTaskDelay(1)은 1 ms에 부르면 9 ms, 9 ms에 부르면 1 ms만 기다린다. vTaskDelay(3)은 같은 시각에 부르면 29 ms와 21 ms를 기다린다](/images/blog/rtos/diagrams/part2-08-wait-in-ticks.svg)

부르는 시각에 따라 9 ms도 되고 1 ms도 됩니다. [1-04](/blog/embedded/rtos/practical-internals/part1-04-preemption)의 QEMU 실험에서도 같은 `vTaskDelay(1)`이 1.00 tick과 0.10 tick을 쉬었습니다. 일반화하면 `vTaskDelay(n)`은 **n−1 tick보다 길고 n tick 이하**입니다. 깨어난 뒤에도 더 급한 태스크와 인터럽트가 끝나야 실행되므로 실제 간격은 더 길어질 수 있습니다.

적어도 그만큼 기다려야 한다면 올림하고 1을 더합니다. 더하는 1은 이미 지나가고 있는 tick의 몫입니다.

```c
#define TICKS_AT_LEAST(ms) \
    ((TickType_t)(((uint64_t)(ms) * configTICK_RATE_HZ + 999U) / 1000U + 1U))
```

| 필요한 대기 | tick | `pdMS_TO_TICKS` | 실제 대기 | `TICKS_AT_LEAST` | 실제 대기 |
| ---: | ---: | ---: | --- | ---: | --- |
| 5 ms | 1000 Hz | 5 | 4~5 ms | 6 | 5~6 ms |
| 5 ms | 100 Hz | 0 | 없음 | 2 | 10~20 ms |
| 15 ms | 1000 Hz | 15 | 14~15 ms | 16 | 15~16 ms |
| 15 ms | 100 Hz | 1 | 0~10 ms | 3 | 20~30 ms |

표의 실제 대기는 위 규칙으로 계산한 범위입니다. 1000 Hz에서도 `pdMS_TO_TICKS(5)`는 5 ms를 보장하지 않습니다. 잘 돌던 처음 코드도 여유가 있어서 맞았을 뿐입니다. 매크로의 결과는 `TickType_t`에 들어가야 합니다. 16비트 tick에 1000 Hz로 65,535 ms를 넣으면 65,536이 되어 **0으로 잘립니다**. 센서 태스크의 대기를 `TICKS_AT_LEAST(5)`로 바꾸면 100 Hz에서도 다시 정상입니다.

```text
tick  100 Hz: wait = 2 ticks, reads in 1 s = 50, logger ran: yes
```

읽기가 끝나면 tick 직후에 다시 대기하므로 매번 20 ms 가까이 쉬어 초당 50번입니다. 센서는 안전해졌지만 5 ms마다 읽지는 못합니다. 그 속도가 필요하면 tick 주기를 바꿔야 합니다.

## tick 주기 정하기

주기를 줄이면 대기는 정확해지고 인터럽트는 늘어납니다. 두 쪽을 차례로 따집니다.

**1. 가장 까다로운 대기를 찾습니다.** `TICKS_AT_LEAST`로 기다리면 필요한 시간보다 최대 두 tick 가까이 더 기다립니다. 5 ms 대기가 7 ms를 넘으면 안 된다면 여유가 2 ms이므로 tick을 1 ms로 두면 늘 맞습니다. 더 느린 tick도 될 수 있으니 후보마다 매크로의 값에 한 tick의 길이를 곱해 봅니다. 800 Hz라면 5 tick이고 최대 6.25 ms라서 이것도 맞습니다. timeout처럼 몇십 ms 늦어도 괜찮은 대기만 있다면 100 Hz로 충분합니다.

**2. tick 하나의 비용을 재서 곱합니다.** CPU를 쓰는 비율은 tick 인터럽트 한 번의 시간에 초당 횟수를 곱한 값입니다. QEMU `mps2-an385`에서 태스크 하나가 SysTick의 현재 값을 쉬지 않고 읽게 하고, 읽은 간격이 가장 벌어진 순간을 찾았습니다. 그 순간에 tick 인터럽트가 끼어든 것입니다.

```c title="tickcost.c (발췌)"
uint32_t prev = now(), maxgap = 0, mingap = ~0u;
unsigned n = 0, ticks0 = xTaskGetTickCount();
while (xTaskGetTickCount() - ticks0 < 200) {
    uint32_t x = now(), g = x - prev;
    prev = x;
    if (g > maxgap) maxgap = g;            /* a tick interrupt ran in between */
    if (g < mingap) mingap = g;            /* the cost of the loop itself */
    n++;
}
```

```text
SYST_RVR=24999
200 ticks, 189124 polls: min gap=26 max gap=66 -> tick ISR adds about 40 counts = 0.16% of a 1 kHz tick
```

깨울 태스크가 없는 tick 하나가 약 40 count이고 1 kHz에서 0.16%입니다. 같은 비용이면 10 kHz에서는 1.6%입니다. 태스크를 깨우는 tick은 더 비싸서, [1-10](/blog/embedded/rtos/practical-internals/part1-10-realtime-analysis)의 측정에서는 깨어난 태스크가 실행되기까지 128 count 이상이었습니다. 이 count는 명령 수에 비례하는 가상 시간이므로 보드의 비율은 같은 반복문으로 직접 재야 합니다. `now()`는 지금까지 흐른 count를 돌려주면 됩니다. SysTick은 거꾸로 세고 tick마다 처음으로 돌아가므로 이렇게 이어 붙입니다.

```c
static uint32_t now(void)
{
    uint32_t tick, left;
    do {                                   /* retry if a tick came in between */
        tick = xTaskGetTickCount();
        left = SysTick->VAL;
    } while (tick != xTaskGetTickCount());
    return tick * (SysTick->LOAD + 1) + (SysTick->LOAD - left);
}
```

앞의 출력에서 두 간격의 차이 66 − 26이 tick 하나의 비용입니다. 측정에는 FreeRTOS `ARM_CM3` 포트, arm-none-eabi-gcc 16.2.0 `-O2`, `-icount shift=5`를 썼습니다.

**3. 한두 군데만 정밀하면 tick을 건드리지 않습니다.** 100 µs 대기 하나 때문에 tick을 10 kHz로 올리면 모든 순간에 비용을 냅니다. 하드웨어 타이머 하나를 따로 써서, 그 인터럽트가 태스크를 깨우게 합니다. 소프트웨어 타이머와 하드웨어 타이머의 오차를 나란히 잰 결과는 [Recipe 6-08](/blog/embedded/modern-recipes/part6-08-software-timer)에 있습니다.

**4. 전력이 목적이라면 주기보다 tickless를 먼저 봅니다.** 앞의 사례처럼 100 Hz로 낮추면 모든 대기가 거칠어집니다. [tickless idle](/blog/embedded/rtos/practical-internals/part2-09-tickless)은 할 일이 없는 동안의 tick만 건너뛰므로 1 ms 단위를 그대로 둘 수 있습니다.

`configTICK_RATE_HZ`에는 커널 기본값이 없어 직접 정해야 합니다. 예제에 흔한 1000도 표준값은 아닙니다.

## SysTick에 넣을 수 있는 주기

Cortex-M 포트는 SysTick으로 tick을 만듭니다. SysTick은 RELOAD 값에서 0까지 세고 다시 RELOAD로 돌아가므로, 한 주기는 RELOAD + 1 count입니다. 포트는 [`( configSYSTICK_CLOCK_HZ / configTICK_RATE_HZ ) - 1`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM4F/port.c#L828)을 씁니다. 여기에 조건이 둘 있습니다.

- RELOAD는 24비트이고(DDI 0403E.e B3.3.4), 0을 쓰면 카운터가 멈추므로(B3.3.1) 1 이상이어야 합니다. 168 MHz로 세면 한 주기가 최대 약 0.1초라 10 Hz tick은 만들 수 없습니다.
- 나누어떨어지지 않으면 나머지를 버립니다. 32,768 Hz 클록으로 1000 Hz를 요청하면 32로 나뉘어 실제로는 1024 Hz가 됩니다. 커널 시간은 하루에 약 2,074초 빨리 갑니다. 이런 클록이라면 `configTICK_RATE_HZ`를 1024로 적는 편이 맞습니다.

두 조건을 확인하는 함수입니다. 포트는 이 검사를 하지 않으므로 설정을 바꿀 때 PC에서 입력 클록과 tick 주파수를 넣어 불러 봅니다. `false`가 나오면 다른 주파수를 고릅니다.

```c title="systick-period.c"
#include <stdbool.h>
#include <stdint.h>
bool systick_reload(uint32_t input_hz, uint32_t tick_hz,
                    uint32_t *reload) {
    if (reload == 0 || tick_hz == 0 || input_hz < tick_hz ||
        input_hz % tick_hz != 0) return false;
    uint32_t counts = input_hz / tick_hz;
    if (counts < 2 || counts > UINT32_C(0x1000000)) return false;
    *reload = counts - 1;
    return true;
}
```

여섯 조합을 넣고 결과를 찍었습니다.

```text
168000000 Hz /    1000 Hz -> RELOAD 167999
 25000000 Hz /    1000 Hz -> RELOAD 24999
168000000 Hz /      10 Hz -> rejected
    32768 Hz /    1000 Hz -> rejected
    32768 Hz /    1024 Hz -> RELOAD 31
     1000 Hz /    1000 Hz -> rejected
```

25 MHz로 도는 QEMU 설정에서는 스케줄러가 시작된 뒤 레지스터를 읽은 값도 앞의 출력처럼 24999였습니다.

계산이 맞는데도 시간이 몇 배로 빠르거나 느리면 입력 클록을 의심합니다. Cortex-M4F 포트는 `configSYSTICK_CLOCK_HZ`가 **정의되어 있는지**로 [클록을 고릅니다](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM4F/port.c#L107-L118).

- 정의하지 않으면 SysTick이 CPU 클록으로 셉니다. 값은 `configCPU_CLOCK_HZ`를 씁니다. 보통은 이대로 둡니다.
- 정의하면 값이 무엇이든 칩의 외부 기준 클록으로 셉니다. CPU 클록과 같은 값을 적어 두기만 해도 클록이 바뀝니다. 기준 클록이 CPU 클록의 1/8인 칩이라면 모든 대기가 8배로 늘어납니다.

그래서 이 설정은 외부 기준 클록을 쓸 때만, 그 클록의 실제 주파수로 정의합니다. 어느 쪽이든 적은 값이 실제 클록과 다르면 모든 대기가 그 비율만큼 달라집니다.

## tick이 오면 하는 일

[`xPortSysTickHandler()`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM4F/port.c#L560)는 커널이 쓰는 인터럽트를 막은 채 `xTaskIncrementTick()`을 부르고, 전환이 필요하다는 답을 받으면 PendSV를 요청합니다. 실제로 태스크를 바꾸는 것은 PendSV입니다. `xTaskIncrementTick()`은 세 가지를 합니다.

- tick 수를 1 올립니다. 스케줄러가 멈춰 있으면 밀린 수만 세어 두었다가 나중에 따라잡습니다.
- 깨어날 시각이 된 태스크를 실행 가능한 상태로 옮깁니다([2-02](/blog/embedded/rtos/practical-internals/part2-02-blocked-list)).
- 지금 태스크와 우선순위가 같은 태스크가 또 있으면 [교대를 요청합니다](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L4861-L4872). `configUSE_TIME_SLICING`을 0으로 두면 이 교대만 꺼집니다. 양보하거나 선점된 뒤의 교대는 남습니다([1-03](/blog/embedded/rtos/practical-internals/part1-03-scheduling-algorithms)).

tick 인터럽트는 임계 구역 동안 기다립니다. SysTick은 0까지 셀 때마다 예외를 대기(pending) 상태로 바꾸는데, 이 상태는 비트 하나라서 몇 번 바뀌었는지는 남지 않습니다(DDI 0403E.e B3.2.4, B3.3.3). 그래서 막힌 동안 tick이 두 번 이상 오면 핸들러는 한 번만 실행되고, 나머지는 사라져 **커널 시간이 늦어집니다**. 임계 구역이 한 tick보다 길면 시작한 시각에 따라 잃을 수 있고, 두 tick보다 길면 반드시 잃습니다. [2-11](/blog/embedded/rtos/practical-internals/part2-11-tracing-observability#앞이-사라진-기록)의 실험에서는 인터럽트를 오래 막은 프로그램이 1초에 tick 33번을 잃었습니다. 스케줄러를 멈춘 것과 달리 나중에 따라잡지 못합니다. 막는 시간을 재는 방법은 [3-01](/blog/embedded/rtos/practical-internals/part3-01-critical-section)에 있습니다.

## SysTick이 없는 칩

tick을 만드는 장치만 다르고, 그 뒤의 `xTaskIncrementTick()`은 같습니다.

| 칩 | 타이머 | FreeRTOS에서 정할 것 |
| --- | --- | --- |
| Cortex-M | SysTick. 스스로 다시 셈 | `configCPU_CLOCK_HZ`. 외부 기준 클록을 쓸 때만 `configSYSTICK_CLOCK_HZ` |
| Cortex-A | 칩의 타이머. AArch64라면 Generic Timer | `configSETUP_TICK_INTERRUPT()`를 직접 작성 |
| RISC-V | `mtime`과 `mtimecmp` | `configMTIME_BASE_ADDRESS`, `configMTIMECMP_BASE_ADDRESS`. `configCPU_CLOCK_HZ`에는 [`mtime`이 느는 속도](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/RISC-V/port.c#L92) |

Generic Timer와 `mtime`은 계속 늘어나는 카운터입니다. `mtime`은 64비트이고, Generic Timer는 [56비트 이상](https://github.com/torvalds/linux/blob/v6.12/drivers/clocksource/arm_arch_timer.c#L105-L119)입니다. "이 값이 되면 알려 달라"는 비교값을 매번 새로 써야 합니다. 이때 **지금 시각이 아니라 지난 비교값에 주기를 더합니다**. 지금 시각에 더하면 인터럽트에 늦게 들어간 만큼 주기가 매번 길어집니다. FreeRTOS의 RISC-V 포트도 [지난 예정 시각에 더합니다](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/RISC-V/portASM.S#L100-L131).

카운터가 1초에 얼마나 느는지는 칩마다 다릅니다. AArch64에서는 `CNTFRQ_EL0`를 읽습니다. 물리 타이머라면 지금 값은 `CNTPCT_EL0`에서 읽고 비교값은 `CNTP_CVAL_EL0`에 씁니다([Linux 6.12의 같은 접근](https://github.com/torvalds/linux/blob/v6.12/arch/arm64/include/asm/arch_timer.h#L65-L109)). QEMU 11.1.3 `virt` 보드에서 읽은 값은 62,500,000 Hz였습니다. 이 레지스터는 펌웨어가 적어 넣는 값이므로 보드마다 확인합니다.

32비트 RISC-V에서는 64비트 비교값을 두 번에 나눠 써야 합니다. 순서가 틀리면 잠깐 작은 값이 되어 엉뚱한 인터럽트가 생깁니다. RISC-V 규격의 [예제](https://docs.riscv.org/reference/isa/v20260120/priv/machine.html)는 아래쪽에 가장 큰 값을 먼저 써서 이를 막습니다.

```asm
# New comparand is in a1:a0.
li t0, -1
la t1, mtimecmp
sw t0, 0(t1)     # No smaller than old value.
sw a1, 4(t1)     # No smaller than new value.
sw a0, 0(t1)     # New value.
```

## 자주 하는 실수

> ⚠️ 주기 작업을 `vTaskDelay()`로 만듦

일한 시간만큼 주기가 밀립니다. `xTaskDelayUntil()`은 지난 예정 시각을 기준으로 다음 시각을 정합니다. 기본값이 0이므로 `FreeRTOSConfig.h`에 `INCLUDE_xTaskDelayUntil`을 1로 적어야 합니다.

```c title="periodic-task.c"
#include "FreeRTOS.h"
#include "task.h"
extern void do_work(void);
extern void report_overrun(void);
void periodic_task(void *arg) {
    (void)arg;
    const TickType_t period = pdMS_TO_TICKS(100);
    configASSERT(period > 0);
    TickType_t previous = xTaskGetTickCount();
    for (;;) {
        do_work();
        if (xTaskDelayUntil(&previous, period) == pdFALSE)
            report_overrun();
    }
}
```

`pdFALSE`는 예정 시각이 이미 지나 쉬지 않았다는 뜻입니다. 이때 밀린 주기를 연달아 실행하는 모습은 [1-01](/blog/embedded/rtos/practical-internals/part1-01-why-rtos)에 있습니다. 옛 이름 `vTaskDelayUntil()`은 [이 반환값을 버립니다](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/task.h#L933-L936).

> ⚠️ tick 수에 `portTICK_PERIOD_MS`를 곱해 ms를 구함

이 값은 [`1000 / configTICK_RATE_HZ`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM4F/portmacro.h#L82)의 정수 나눗셈입니다. 1024 Hz나 10 kHz처럼 1000보다 빠른 tick에서는 **0**이 되어 시간이 늘 0으로 나옵니다. 64비트로 계산하는 `pdTICKS_TO_MS()`를 씁니다.

> ⚠️ tick을 시계로 씀

tick은 부팅 뒤 몇 번 왔는지만 셉니다. 입력 클록이 틀린 만큼 그대로 틀립니다. 50 ppm이면 하루 4.32초, 1.5%면 1,296초입니다(계산값). 32비트 tick은 1 kHz에서 49.7일마다 0으로 돌아갑니다. 날짜와 시각은 RTC(Real-Time Clock)에서 읽습니다.

## 정리

처음의 5 ms 대기는 0.5 tick을 버림하면서 사라졌습니다. tick 주기를 바꿀 때는 이 순서로 확인합니다.

1. `pdMS_TO_TICKS`를 모두 찾아 새 주기에서 0이나 1이 되는 것을 봅니다. ms 대신 숫자를 그대로 넣은 `vTaskDelay(5)`도 함께 찾습니다.
2. 적어도 그만큼 기다려야 하는 곳은 올림하고 1을 더합니다.
3. 그 결과가 너무 길면 tick을 빠르게 하거나, 그곳만 하드웨어 타이머로 옮깁니다.
4. 입력 클록이 나누어떨어지는지, SysTick이면 24비트에 들어가는지 확인합니다.

주기를 낮춘 뒤 낮은 우선순위의 태스크가 멈췄다면 0 tick 대기부터 의심합니다.

다음 [2-09](/blog/embedded/rtos/practical-internals/part2-09-tickless)에서는 할 일이 없을 때 tick을 멈추고, 깨어난 뒤 지나간 시간을 채워 넣는 방법을 봅니다.

## 직접 돌려 보기

`FreeRTOSConfig.h`는 [3-07](/blog/embedded/rtos/practical-internals/part3-07-queue-impl#직접-돌려-보기)의 것을 쓰되 `configTICK_RATE_HZ`의 값을 `TICK_HZ`로 바꿉니다. macOS, Apple clang 21.0.0에서 돌렸습니다.

<details>
<summary>short-wait.c 전체와 빌드 명령</summary>

```c title="short-wait.c"
#include <stdio.h>
#include "FreeRTOS.h"
#include "task.h"
/* Never shorter than ms: round up, then add the tick already in progress. */
#define TICKS_AT_LEAST(ms) \
    ((TickType_t)(((uint64_t)(ms) * configTICK_RATE_HZ + 999U) / 1000U + 1U))
#ifndef WAIT
#define WAIT pdMS_TO_TICKS(5)
#endif

static volatile unsigned long reads, logs;

static void sensor(void *arg)                 /* priority 2 */
{
    (void)arg;
    for (;;) {
        reads++;                              /* start a conversion */
        vTaskDelay(WAIT);                     /* wait 5 ms for the result */
    }
}
static void logger(void *arg)                 /* priority 1, always has work */
{
    (void)arg;
    for (;;) logs++;
}
static void judge(void *arg)                  /* priority 3 */
{
    (void)arg;
    vTaskDelay(pdMS_TO_TICKS(1000));
    printf("tick %4lu Hz: wait = %lu ticks, reads in 1 s = %lu, logger ran: %s\n",
           (unsigned long)configTICK_RATE_HZ, (unsigned long)WAIT,
           reads, logs ? "yes" : "no");
    vTaskEndScheduler();
}
int main(void)
{
    xTaskCreate(judge,  "judge",  1024, NULL, 3, NULL);
    xTaskCreate(sensor, "sensor", 1024, NULL, 2, NULL);
    xTaskCreate(logger, "logger", 1024, NULL, 1, NULL);
    vTaskStartScheduler();
    return 0;
}
```

세 경우를 차례로 빌드해 실행합니다.

```bash
git clone --depth 1 -b V11.2.0 https://github.com/FreeRTOS/FreeRTOS-Kernel k
P=k/portable/ThirdParty/GCC/Posix
run() {
  cc -O2 "$@" -D_DARWIN_C_SOURCE -I. -Ik/include -I$P short-wait.c k/tasks.c k/list.c \
     k/portable/MemMang/heap_3.c $P/port.c $P/utils/wait_for_event.c -pthread -o short-wait
  ./short-wait
}
run -DTICK_HZ=1000
run -DTICK_HZ=100
run -DTICK_HZ=100 '-DWAIT=TICKS_AT_LEAST(5)'
```

</details>

## 근거 자료

- FreeRTOS V11.2.0 [`projdefs.h`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/projdefs.h#L42), [`tasks.c`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c): ms 변환, `vTaskDelay()`(2458행), `xTaskIncrementTick()`(4725행)
- 같은 버전 [`ARM_CM4F/port.c`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM4F/port.c), [`RISC-V/portASM.S`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/RISC-V/portASM.S): SysTick 설정과 `mtimecmp` 갱신. Cortex-A 포트는 [`ARM_AARCH64/port.c`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_AARCH64/port.c#L48-L50)
- Arm DDI 0403E.e(Armv7-M Architecture Reference Manual) B3.3: SysTick과 24비트 RELOAD, 0이 될 때 예외가 대기 상태로 바뀜. B3.2.4: 대기 상태를 나타내는 `PENDSTSET` 비트
- Linux v6.12 [`arm_arch_timer.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/clocksource/arm_arch_timer.c#L105-L119), [`arch_timer.h`](https://github.com/torvalds/linux/blob/v6.12/arch/arm64/include/asm/arch_timer.h#L65-L109): Generic Timer의 카운터 폭과 레지스터
- [RISC-V Machine-Level ISA](https://docs.riscv.org/reference/isa/v20260120/priv/machine.html): `mtime`, `mtimecmp`와 32비트에서 쓰는 순서

## 관련 항목

- [2-07: RISC-V Context Switch](/blog/embedded/rtos/practical-internals/part2-07-riscv-context) — 이전 편. `mtime` 주소를 받는 포트의 나머지 부분
- [2-09: Tickless 모드 구현](/blog/embedded/rtos/practical-internals/part2-09-tickless) — 다음 편. tick 주기를 낮추지 않고 덜 깨어나는 방법
- [4-09: Software Timer](/blog/embedded/rtos/practical-internals/part4-09-software-timer) — 같은 tick으로 움직이는 콜백 타이머와 그 오차
- [Recipe 4-06: SysTick 타이머](/blog/embedded/modern-recipes/part4-06-systick-timer) — RTOS 없이 같은 SysTick으로 대기를 만드는 코드와 µs 대기
