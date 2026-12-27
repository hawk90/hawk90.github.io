---
title: "Tickless 모드 구현 — Idle Tick Suppression·Sleep·Wake 보정"
slug: "embedded/rtos/practical-internals/part2-09-tickless"
date: 2026-05-05T09:19:00
description: "tickless에 깊은 저전력 모드를 더했더니 1분 대기가 끝나지 않습니다. FreeRTOS가 잠든 시간을 커널 시각에 채워 넣는 계산을 따라가 원인을 찾고, 어떤 타이머로 깨울지, 전류가 줄지 않을 때 무엇을 볼지 정합니다."
series: "Practical RTOS Internals"
seriesOrder: 19
tags: [tickless, low-power, suppress-tick, wfi, sleep]
draft: false
topics: ["embedded", "embedded/rtos"]
---

## 한 줄 요약

> **tick을 건너뛰려면 자는 동안에도 가는 시계가 있어야 합니다.** FreeRTOS의 기본 구현은 SysTick을 그 시계로 씁니다. SysTick까지 멈추는 저전력 모드라면 다른 타이머로 바꿔야 합니다.

## 어떤 문제를 푸는가

이런 제품을 생각해 봅니다. 배터리로 도는 센서가 1분마다 값을 재어 보냅니다. 나머지 시간에는 할 일이 없는데도 1 ms마다 tick 인터럽트가 CPU를 깨웁니다. 그래서 `configUSE_TICKLESS_IDLE`을 1로 켰더니 전류가 줄었습니다.

더 줄이려고 잠들기 직전에 불리는 hook에서 칩의 깊은 저전력 모드를 켰습니다. 전류는 목표까지 내려갔습니다. 그런데 **센서가 1분이 지나도 값을 보내지 않습니다.** 버튼을 눌러 깨워도 곧 다시 잠들 뿐입니다. 어디가 틀렸을까요?

FreeRTOS V11.2.0의 Cortex-M4F 포트를 따라가며 찾습니다. 이 기능의 코드는 Cortex-M3 포트에서도 똑같습니다.

## tick 때문에 드는 전류

얼마나 줄일 수 있는지부터 어림합니다. 깨어 있을 때와 잘 때의 전류를 시간으로 가중 평균합니다.

```js title="idle-energy.mjs"
export function idleEnergy(activeUa, sleepUa, activeUs, periodUs) {
  if (![activeUa, sleepUa, activeUs, periodUs].every(Number.isFinite) ||
      activeUa < 0 || sleepUa < 0 || periodUs <= 0 ||
      activeUs < 0 || activeUs > periodUs) throw new RangeError('inputs');
  const averageUa = (activeUa * activeUs +
      sleepUa * (periodUs - activeUs)) / periodUs;
  return {averageUa, annualMah: averageUa * 24 * 365 / 1000};
}
```

깨어서 10 mA를 3 µs, 자면서 1 µA를 997 µs 동안 쓴다고 **가정**하면 평균은 31.0 µA입니다. 1년이면 272 mAh입니다. 같은 3 µs를 671 ms에 한 번만 쓰면 평균 1.04 µA, 1년에 9.15 mAh로 줄어듭니다. 이 가정에서는 전류의 거의 전부가 tick 때문이었습니다.

반대로 자는 전류가 100 µA인 칩이라면 130 µA가 100 µA로 주는 데 그칩니다. 그때는 tick보다 **자는 전류**를 먼저 줄여야 합니다. 깊은 저전력 모드를 찾게 되는 이유입니다.

## 켜면 무엇이 달라지나

idle task는 다음에 깨어날 task까지 몇 tick이 남았는지 봅니다. 2 tick 이상이면 `vPortSuppressTicksAndSleep()`을 부릅니다(기준은 `configEXPECTED_IDLE_TIME_BEFORE_SLEEP`). 이 함수는 SysTick을 1 tick이 아니라 남은 시간만큼 길게 맞추고, `wfi`(Wait For Interrupt) 명령으로 잠듭니다.

QEMU에서 인터럽트를 셌습니다. SysTick 인터럽트가 돌 때마다 불리는 tick hook에서 횟수를 올리고, 잠들기 직전의 hook에서 예상 tick 수를 적었습니다. software timer의 task가 깨어나 잠을 끊지 않도록 `configUSE_TIMERS`는 껐습니다. task 하나가 500 tick과 2,000 tick을 잡니다.

```c title="tickless.h"
#undef configUSE_TICK_HOOK
#define configUSE_TICK_HOOK 1
#undef configUSE_TIMERS
#define configUSE_TIMERS 0
#define configUSE_TICKLESS_IDLE TICKLESS
extern void pre_sleep(unsigned expected);
#define configPRE_SLEEP_PROCESSING( x ) pre_sleep( ( unsigned ) ( x ) )
```

```text
TICKLESS=0 vTaskDelay(500): tick count advanced 500, SysTick ISRs=500, sleeps=0
TICKLESS=0 vTaskDelay(2000): tick count advanced 2000, SysTick ISRs=2000, sleeps=0
largest xExpectedIdleTime passed to pre-sleep hook=0; first ones: 0 0 0 0 0 0
TICKLESS=1 vTaskDelay(500): tick count advanced 500, SysTick ISRs=1, sleeps=1
TICKLESS=1 vTaskDelay(2000): tick count advanced 2000, SysTick ISRs=3, sleeps=3
largest xExpectedIdleTime passed to pre-sleep hook=671; first ones: 500 671 671 658 0 0
```

`TICKLESS=1`에서 tick count는 똑같이 500이 늘었지만 SysTick 인터럽트는 500번에서 한 번이 되었습니다. `sleeps`는 잠든 횟수이고, 마지막 줄은 잠들 때마다 넘어온 예상 tick 수입니다. 끝의 `0 0`은 쓰지 않은 칸입니다.

2,000 tick은 671, 671, 658로 나눠 잤습니다. SysTick이 24비트라 한 번에 셀 수 있는 양이 정해져 있기 때문입니다. 한계는 `0xFFFFFF / (tick 하나의 count)`이고([L818](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM4F/port.c#L818)), 25 MHz에서는 671 tick, 168 MHz에서는 99 tick입니다. 1분을 자는 센서도 168 MHz라면 0.1초마다 한 번은 깹니다. SysTick에 더 느린 클록을 넣을 수 있는 칩이라면 `configSYSTICK_CLOCK_HZ`를 그 주파수로 정의해 한 번에 더 오래 잡니다.

## 잠든 시간을 채워 넣습니다

자는 동안에는 tick count가 늘지 않습니다. 깨어난 뒤 지난 만큼 한 번에 더해야 합니다. 얼마를 더할지는 **무엇이 깨웠는지**에 달렸습니다.

![평소에는 tick마다 깨어난다. 끝까지 자면 커널 시각에 7을 더하고 마지막 1은 SysTick 인터럽트가 더한다. 5.6에서 버튼이 깨우면 지난 5를 더하고 남은 0.4 tick만 세어 원래 눈금에 맞춘다](/images/blog/rtos/diagrams/part2-09-early-wake.svg)

- **SysTick이 끝까지 셈**: 예상보다 하나 적게 더합니다. 마지막 하나는 곧 들어올 SysTick 인터럽트가 더합니다([L728](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM4F/port.c#L728)).
- **다른 인터럽트가 먼저 깨움**: SysTick의 현재 값을 읽어 온전히 지난 tick만 더합니다. 남은 조각은 다음 tick의 길이로 돌려줍니다([L732-L763](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM4F/port.c#L732-L763)).

둘 다 SysTick이 자는 동안에도 **세고 있었다**고 믿습니다. 멈춰 있었다면 어떻게 되는지 보려고 포트의 이 함수를 그대로 떼어 PC에서 돌렸습니다. 레지스터는 변수로 바꾸고, 자는 동안 SysTick이 센 양을 손으로 넣었습니다. 168 MHz이고 예상 시간은 99 tick입니다.

```text
SysTick reaches zero               slept    98.7 ticks  kernel adds 98 + 1
another interrupt comes first      slept    30.4 ticks  kernel adds 30 + 0
SysTick stopped, button after 60 s slept 60000.0 ticks  kernel adds  0 + 0
```

`+` 앞은 함수가 더한 tick, 뒤는 이어서 SysTick 인터럽트가 더할 tick입니다. 잠들 때 이미 0.3 tick이 지나 있었으므로 첫 줄은 98.7 + 0.3 = 99로 맞습니다. 마지막 줄이 처음의 증상입니다. 60초를 잤는데 **커널 시각은 그대로**입니다.

이제 두 증상이 모두 설명됩니다. SysTick이 멈췄으니 시간이 되어도 깨우는 것이 없습니다. 버튼으로 깨워도 커널이 보기에는 아직 1분이 하나도 지나지 않았으므로 다시 잠듭니다.

## 깊이 자려면 다른 시계로 깨웁니다

어느 모드에서 SysTick이 멈추는지는 FreeRTOS가 아니라 칩이 정합니다. Arm은 깊은 잠을 고르는 `SLEEPDEEP` bit만 두고, 무엇을 끌지는 칩 회사에 맡깁니다(Armv7-M Architecture Reference Manual, DDI 0403E.e B1.5.17). 데이터시트와 레퍼런스 매뉴얼에서 그 모드에 살아 있는 클록과 깨울 수 있는 인터럽트를 찾습니다.

| 그 모드에서 | 할 일 |
|---|---|
| SysTick이 계속 돎 | 기본 구현을 그대로 씀. 모드 진입만 hook에 넣음 |
| SysTick은 멈추고 RTC나 저전력 타이머가 돎 | `vPortSuppressTicksAndSleep()`을 다시 작성 |
| RAM이 지워지고 reset으로 깨어남 | tickless로 다룰 수 없음. 부팅부터 다시 하는 구조로 설계 |

### SysTick이 살아 있을 때 — hook

잠들기 직전에 불리는 매크로에 칩의 저전력 모드로 들어가는 함수를 넣습니다.

```c
#define configUSE_TICKLESS_IDLE             1
#define configPRE_SLEEP_PROCESSING( x )     do { board_sleep(); ( x ) = 0; } while( 0 )
```

`board_sleep()`이 스스로 `wfi`를 실행한다면 인자를 0으로 바꿔 포트의 `wfi`를 건너뛰게 합니다([L668-L676](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM4F/port.c#L668-L676)). 그러지 않으면 `wfi`가 두 번 실행됩니다. 깨운 인터럽트가 아직 대기 중이면 두 번째는 바로 끝나지만, `board_sleep()`이 그 요청을 이미 지웠다면 다시 잠듭니다. 매크로 안에서 바꿔야 하고, 값을 받은 함수 안에서 0을 넣어서는 원래 변수가 바뀌지 않습니다.

### SysTick이 멈출 때 — 함수를 다시 씁니다

기본 함수는 weak로 선언되어 있습니다. 링커는 같은 이름의 보통 함수가 있으면 weak 함수 대신 그것을 고르므로, 내 파일에 같은 이름으로 만들면 됩니다. 순서는 이렇습니다.

1. `cpsid i`로 인터럽트를 막습니다. `taskENTER_CRITICAL()`로 막으면 가려진 인터럽트가 CPU를 깨우지 못합니다. `cpsid i`로 막은 동안에는 깨우기는 하고 처리만 미룹니다.
2. `eTaskConfirmSleepModeStatus()`가 `eAbortSleep`이면 되돌립니다. 막기 직전에 인터럽트가 task를 깨웠을 수 있습니다.
3. SysTick을 멈추고 저전력 타이머의 현재 값을 적은 뒤, 예상 시간에 깨우도록 맞춥니다.
4. 저전력 모드로 들어갑니다. 깨어나면 **클록부터 되돌립니다.** 어떤 클록으로 깨어나는지는 칩마다 다르므로 매뉴얼에서 확인합니다.
5. 타이머를 다시 읽어 지난 tick을 `vTaskStepTick()`에 넘기고, SysTick을 켜고, 인터럽트를 풉니다.

5번에서 단위가 어긋납니다. 32,768 Hz 타이머의 count는 1 ms로 나누어떨어지지 않으므로 tick으로 바꾸면 조각이 남습니다. 타이머가 끝까지 세고 깨운 때에는 늦는 시간도 있습니다. 클록을 되돌리는 동안 이미 예상 시간을 지났는데, 커널에는 예상보다 많이 넘길 수 없습니다. 1초를 자고 매번 16 count(약 0.5 ms) 늦게 깨는 기기를 하루 동안 계산했습니다.

```text
$ node drift.mjs
rest dropped                 other interrupts wake it  86.2 s   timer wakes it  42.2 s
rest kept                    other interrupts wake it   0.0 s   timer wakes it  42.2 s
rest kept, alarm shortened   other interrupts wake it   0.0 s   timer wakes it   0.0 s
```

숫자는 하루 뒤에 커널 시각이 뒤처진 양입니다. 남은 조각과 늦은 시간을 `rest`에 모아 두면 다른 인터럽트가 일찍 깨울 때는 갚아집니다. 하지만 늘 타이머가 끝까지 센다면 매번 예상 시간에서 잘리므로 갚을 기회가 없습니다. 그래서 **다음 알람을 `rest`만큼 앞당깁니다.**

```c
/* rtc: a 32768 Hz counter that keeps running during the sleep */
static uint64_t rest;                         /* time the kernel has not got yet */

static uint32_t alarm_counts(TickType_t expected)
{
    uint64_t need = (uint64_t)expected * 32768;
    if (need <= rest) return 0;               /* already due: do not sleep */
    return (uint32_t)((need - rest + configTICK_RATE_HZ - 1) / configTICK_RATE_HZ);
}
static TickType_t ticks_slept(uint32_t rtc, TickType_t expected)
{
    rest += (uint64_t)rtc * configTICK_RATE_HZ;
    uint64_t ticks = rest / 32768;
    if (ticks > expected) ticks = expected;   /* more would trip an assert */
    rest -= ticks * 32768;
    return (TickType_t)ticks;
}
```

3번에서 `alarm_counts()`로 알람을 맞추고 5번에서 `ticks_slept()`의 결과를 넘깁니다. `expected`는 타이머가 한 번에 셀 수 있는 길이로 먼저 자릅니다. `alarm_counts()`가 0이면 이미 깨울 때가 지난 것이므로, 4번을 건너뛰고 `ticks_slept(0, expected)`를 넘깁니다.

예상보다 많이 넘기면 안 됩니다. `vTaskStepTick()`은 다음에 깨어날 task의 시각을 지나치지 않는지 `configASSERT()`로 확인합니다([L4569](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L4569)). SysTick을 끄고 켜는 사이의 조각은 이 함수에 없습니다. 정확한 시각이 필요하면 tick count로 재지 말고 RTC를 직접 읽습니다. 기본 구현의 주석도 달력 시각과 조금씩 어긋난다고 적습니다.

## 깊이 자는 것이 언제나 이득은 아닙니다

깊은 모드는 들어가고 나오는 데 시간과 전류가 듭니다. 예상 시간이 짧으면 얕게 자는 편이 낫습니다. FreeRTOS는 고르는 방법을 정해 두지 않으므로 hook이나 다시 쓴 함수에서 예상 tick을 보고 나눕니다.

기준은 Zephyr의 것을 빌릴 수 있습니다. Zephyr 3.7.0은 모드마다 머물러야 할 최소 시간(`min-residency-us`)과 나오는 시간(`exit-latency-us`)을 적어 두고, **예상 시간이 둘의 합 이상인** 가장 깊은 모드를 고릅니다([`policy.c` L255-L277](https://github.com/zephyrproject-rtos/zephyr/blob/v3.7.0/subsys/pm/policy.c#L255-L277)). 나오는 시간이 급한 인터럽트의 허용 지연 이상인 모드는 뺍니다. 배터리와 응답 시간을 함께 보는 셈입니다.

## 전류가 줄지 않을 때

`configPRE_SLEEP_PROCESSING()`에서 횟수와 예상 tick을 변수에 남기고 1분 뒤에 읽습니다. 전류는 디버거를 떼고 잽니다. 디버거가 잠든 동안에도 클록을 켜 두게 하면 전류가 다르고, 멈춰야 할 SysTick이 돌아 처음의 증상도 가려질 수 있습니다. STM32F4에서는 `DBGMCU_CR`의 `DBG_STOP` bit가 Stop 모드에서 CPU 클록을 켜 둡니다(RM0090 Rev 23, 38.16.1).

| 기록 | 뜻 | 볼 곳 |
|---|---|---|
| 잠든 횟수가 0 | 잠들 조건이 안 됨 | 우선순위 0인 다른 task가 돌고 있는지, 1 tick마다 깨는 task가 있는지, idle hook이 돌아오는지 |
| 횟수가 많고 예상 tick이 작음 | 누군가 자주 깨움 | 짧은 `vTaskDelay()`와 polling, software timer의 주기 |
| 예상 tick은 큰데 횟수가 많음 | 인터럽트가 일찍 깨움 | 켜 둔 주변장치의 인터럽트. SysTick의 24비트 한계인지도 계산 |
| 횟수도 적고 예상 tick도 큼 | tickless는 제대로 돎 | 자는 전류. 켜진 주변장치, 떠 있는 핀, 저전력 모드의 깊이 |

첫 줄의 조건은 [`prvGetExpectedIdleTime()`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L3949)에 있습니다. idle과 같은 우선순위의 task가 하나라도 준비되어 있으면 0을 돌려줍니다. 할 일을 idle과 같은 우선순위의 무한 loop로 만든 코드에서는 tickless가 한 번도 동작하지 않습니다.

전류계의 측정 간격도 확인합니다. 3 µs만 깨어 있는 전류는 그보다 느리게 재면 보이지 않습니다. 평균을 바로 재는 장비를 쓰거나 전하를 적분합니다.

## 자주 하는 실수

> ⚠️ tick hook으로 시간을 셈

건너뛴 tick에는 `vApplicationTickHook()`이 불리지 않습니다. 위 실험에서도 500 tick 동안 한 번만 불렸습니다. 시간은 `xTaskGetTickCount()`로 읽습니다.

> ⚠️ 저전력 모드에서 UART나 PWM이 멈춤

CPU가 쉬는 것과 주변장치의 클록이 꺼지는 것은 다릅니다. 보내는 중인 데이터가 있으면 얕게 자거나 끝난 뒤에 잠듭니다.

> ⚠️ 짧은 시험으로 시각을 확인함

버린 조각은 한 번에 1 ms도 안 됩니다. 하루쯤 돌려 RTC와 비교해야 보입니다.

## 정리

- tickless는 SysTick을 길게 맞추고 잔 뒤, 지난 tick을 한 번에 더합니다.
- 기본 구현은 자는 동안에도 SysTick이 돈다고 믿습니다. 멈추는 모드에서는 깨어나지도 않고 시각도 가지 않습니다.
- 그런 모드에서는 살아 있는 타이머로 함수를 다시 쓰고, 커널에 넘기지 못한 시간만큼 다음 알람을 앞당깁니다.
- 전류가 줄지 않으면 잠든 횟수와 예상 tick부터 셉니다.

다음 [2-10](/blog/embedded/rtos/practical-internals/part2-10-scheduler-latency)에서는 인터럽트가 task를 깨워 실제로 돌기까지의 지연을 잽니다. 깊이 자는 기기라면 깨어나는 시간도 여기에 더해집니다.

## 직접 돌려 보기

커널 소스를 `k`라는 이름으로 같은 폴더에 두고 `sh build.sh`를 실행합니다. 첫 줄이 포트에서 함수만 떼어 옵니다.

```bash title="build.sh"
sed -n '/void vPortSuppressTicksAndSleep/,/^    }/p' k/portable/GCC/ARM_CM4F/port.c > sleep.inc
cc -std=c11 -Wall -Wextra wake.c -o wake && ./wake
```

<details>
<summary>wake.c와 drift.mjs 전체</summary>

```c title="wake.c"
/* Runs the port's own vPortSuppressTicksAndSleep() on a PC. Registers are
 * variables, and the pre-sleep hook moves the SysTick counter by hand. */
#include <stdint.h>
#include <stdio.h>
typedef uint32_t TickType_t;
enum { eAbortSleep, eStandardSleep };
static uint32_t load, current, count_flag, icsr;
static uint32_t ctrl;
#define portNVIC_SYSTICK_LOAD_REG           load
#define portNVIC_SYSTICK_CURRENT_VALUE_REG  current
#define portNVIC_SYSTICK_CTRL_REG           ctrl
#define portNVIC_INT_CTRL_REG               icsr
#define portNVIC_SYSTICK_CLK_BIT_CONFIG     4u
#define portNVIC_SYSTICK_CLK_BIT            4u
#define portNVIC_SYSTICK_INT_BIT            2u
#define portNVIC_SYSTICK_ENABLE_BIT         1u
#define portNVIC_SYSTICK_COUNT_FLAG_BIT     count_flag   /* nonzero: reached 0 */
#define portNVIC_PEND_SYSTICK_SET_BIT       (1u << 26)
#define portNVIC_PEND_SYSTICK_CLEAR_BIT     (1u << 25)

#define ONE_TICK 168000u                    /* 168 MHz SysTick, 1 kHz tick */
static uint32_t ulTimerCountsForOneTick = ONE_TICK;
static uint32_t xMaximumPossibleSuppressedTicks = 0xffffffu / ONE_TICK;
static uint32_t ulStoppedTimerCompensation = 0;          /* port uses 94 */
static int eTaskConfirmSleepModeStatus(void) { return eStandardSleep; }
static uint32_t stepped;
static void vTaskStepTick(TickType_t n) { stepped = n; }

static uint32_t counted;                    /* SysTick counts during the sleep */
static void sleep_now(void)
{
    count_flag = counted >= load ? 2u : 0u; /* set when it goes from 1 to 0 */
    if (counted > load) current = load - (counted - load - 1u);
    else                current = load - counted;
}
#define configPRE_SLEEP_PROCESSING(x)   do { sleep_now(); (x) = 0; } while (0)
#define configPOST_SLEEP_PROCESSING(x)  (void)(x)

#define __asm                               /* drop cpsid, dsb, isb, wfi */
#define volatile(...)
#define __attribute__(x)
#include "sleep.inc"

static void try_sleep(const char *what, double slept, int systick_runs)
{
    current = ONE_TICK / 10 * 7;            /* 0.3 tick into the current tick */
    icsr = 0;
    counted = systick_runs ? (uint32_t)(slept * ONE_TICK + 0.5) : 0;
    vPortSuppressTicksAndSleep(99);
    uint32_t pending = count_flag ? 1 : 0;  /* the SysTick interrupt adds it */
    printf("%-34s slept %7.1f ticks  kernel adds %2u + %u\n",
           what, slept, stepped, pending);
}
int main(void)
{
    try_sleep("SysTick reaches zero", 98.7, 1);
    try_sleep("another interrupt comes first", 30.4, 1);
    try_sleep("SysTick stopped, button after 60 s", 60000.0, 0);
}
```

```js title="drift.mjs"
const RTC = 32768, TICK = 1000, EXPECTED = 1000;     // asks for 1 s each time
function day({ keep, shorten, early }) {
  let rest = 0, kernel = 0, real = 0, x = 1;         // rest in 1/RTC ticks
  while (real < 86400 * RTC) {
    const need = EXPECTED * RTC - (shorten ? rest : 0);
    let counts = Math.ceil(need / TICK) + 16;         // wakes 16 counts late
    x = (x * 16807) % 2147483647;
    if (early) counts = Math.floor(counts * x / 2147483647);
    const total = counts * TICK + rest;
    const ticks = Math.min(Math.floor(total / RTC), EXPECTED);
    rest = keep ? total - ticks * RTC : 0;
    kernel += ticks;
    real += counts;
  }
  return (real / RTC - kernel / TICK).toFixed(1).padStart(5) + ' s';
}
for (const [name, how] of [
  ['rest dropped', {}],
  ['rest kept', { keep: true }],
  ['rest kept, alarm shortened', { keep: true, shorten: true }],
]) {
  console.log(name.padEnd(28), 'other interrupts wake it', day({ ...how, early: true }),
              '  timer wakes it', day(how));
}
```

</details>

Apple clang 21.0.0과 Node 24.23.0에서 실행했습니다. SysTick 인터럽트를 센 실험은 FreeRTOS V11.2.0 `ARM_CM3`, arm-none-eabi-gcc 16.2.0 `-O2`, QEMU 11.1.3 `mps2-an385 -icount shift=5`(25 MHz, 1 kHz tick)입니다. 이 실험의 전체 코드는 싣지 않았습니다. [Recipe 6-03](/blog/embedded/modern-recipes/part6-03-scheduler-internals)에 100 tick 동안 SysTick 인터럽트를 세는 비슷한 프로그램이 있습니다. 보드의 전류와 깊은 저전력 모드는 재지 않았습니다.

## 근거 자료

- FreeRTOS V11.2.0 [`ARM_CM4F/port.c`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM4F/port.c#L589): L589부터가 잠들고 채워 넣는 함수
- 같은 버전 [`tasks.c`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L3949): 예상 시간(L3949), `vTaskStepTick()`(L4559), 잠들어도 되는지의 확인(L5935)
- ST RM0090 Rev 23, 38.16.1: 디버거를 붙였을 때 저전력 모드의 클록
- Zephyr 3.7.0 [`subsys/pm/policy.c`](https://github.com/zephyrproject-rtos/zephyr/blob/v3.7.0/subsys/pm/policy.c): 모드를 고르는 기준
- Arm DDI 0403E.e(Armv7-M Architecture Reference Manual) B1.5.17, B1.5.19: `SLEEPDEEP`와 `wfi`가 깨어나는 조건

## 관련 항목

- [2-08: Tick과 타이머](/blog/embedded/rtos/practical-internals/part2-08-tick-timer) — tick 주기 정하기와 24비트 한계의 계산
- [4-09: Software Timer](/blog/embedded/rtos/practical-internals/part4-09-software-timer) — 잠을 자주 끊는 timer를 줄일 때
- [Recipe 8-11: 전력 최적화](/blog/embedded/modern-recipes/part8-11-power-optimization) — 인터럽트를 놓치지 않고 `wfi`로 들어가는 순서
