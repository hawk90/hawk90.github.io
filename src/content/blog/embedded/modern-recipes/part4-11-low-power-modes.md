---
title: "저전력 모드 분석 — Sleep·Stop·Standby·Wake-up Source"
slug: "embedded/modern-recipes/part4-11-low-power-modes"
date: 2026-04-13T09:45:00
description: "1,000 mAh 배터리로 1년을 버텨야 하는 센서 노드에서 Sleep·Stop·Standby를 고릅니다. 허용 전류에서 거꾸로 계산해 모드와 주기를 정하고, STM32F407에서 RTC로 깨우는 코드와 잠들지 않거나 전류가 큰 원인을 찾는 순서를 다룹니다."
series: "Modern Embedded Recipes"
seriesOrder: 45
tags: [recipes, bare-metal, low-power]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **"모드는 얼마나 오래 자는지로 고릅니다."** 짧게 자면 빨리 깨는 Stop, 길게 자면 리셋을 감수하고 Standby입니다.

## 어떤 상황에서 쓰나

온도를 재서 보내는 노드를 만듭니다. 보드는 STM32F407이고 1,000 mAh 배터리로 1년을 버텨야 합니다. 한 번 일하는 데 10 ms가 걸리고, 나머지 시간에는 할 일이 없습니다.

1년은 8,760시간이므로 평균 전류는 1,000 ÷ 8,760 = **0.114 mA**까지 쓸 수 있습니다. 168 MHz로 계속 돌면 40 mA이고 배터리는 25시간 만에 끝납니다. 이 글은 이 숫자에서 거꾸로 올라가 모드와 주기를 정하고, 코드를 쓰고, 정말 잠들었는지 확인합니다.

전류와 시간은 모두 데이터시트 [DS8626 Rev 12](https://www.st.com/resource/en/datasheet/stm32f407vg.pdf)의 대푯값(25 °C, 3.3 V)입니다. 보드에서 잰 값이 아닙니다. 레지스터의 동작은 레퍼런스 매뉴얼 RM0090 Rev 23을 따랐습니다.

## 핵심 개념: 무엇을 끄고 무엇을 남기나

세 모드는 끄는 범위가 다릅니다. 많이 끌수록 전류가 줄고, 깨어난 뒤 다시 준비할 것이 늘어납니다.

| 모드 | 멈추는 것 | 남는 것 | 깨는 시간 | 전류 |
|---|---|---|---|---|
| Run 168 MHz | 없음 | 전부 | — | 40 mA |
| **Sleep** | CPU | 전부. 주변장치도 계속 동작 | CPU 클록 5개 | 12 mA |
| **Stop** | 코어 쪽의 모든 클록 | SRAM과 레지스터 | 17 µs | 0.31 mA |
| **Standby** | 코어 쪽의 전원 | RTC, 백업 레지스터 | 375 µs 뒤 리셋부터 | 0.0033 mA |

- Run과 Sleep의 전류는 주변장치를 모두 껐을 때입니다. 모두 켜면 87 mA와 59 mA입니다. Sleep이 줄이는 것은 두 경우 모두 28 mA, CPU의 몫뿐입니다.
- Stop은 전압 레귤레이터를 저전력으로 둔 값입니다(`PWR_CR`의 `LPDS`). 레귤레이터를 그대로 두면 0.45 mA인 대신 13 µs에 깹니다.
- Standby는 RTC(Real-Time Clock)와 32.768 kHz 크리스털(LSE)을 켠 값입니다. Stop의 값에는 이것이 들어 있지 않습니다. 매뉴얼은 LSE의 몫을 보통 1 µA 미만이라고 적습니다. 아래 계산에서는 1 µA를 더해 0.311 mA로 둡니다.

표의 깨는 시간은 첫 명령을 읽을 때까지입니다. **일을 시작할 때까지는 더 걸립니다.** Stop에서 깨면 CPU는 16 MHz 내부 발진기(HSI)로 돕니다. 168 MHz로 돌아가려면 크리스털이 켜지는 데만 보통 2 ms가 듭니다. Standby에서 깨면 리셋과 같아서 클록에 더해 C 시작 코드와 주변장치 초기화를 모두 다시 합니다.

![한 주기의 전류. Stop은 짧게 클록을 준비하고 40 mA로 일한 뒤 0.31 mA로 잔다. Standby는 리셋부터 다시 시작하느라 40 mA 구간이 길지만 자는 동안 0.0033 mA만 쓴다](/images/blog/modern-recipes/diagrams/part4-11-one-period.svg)

그림은 비율을 맞춘 것이 아닙니다. 자는 시간이 짧으면 앞쪽의 준비 비용이, 길면 뒤쪽의 자는 전류가 평균을 정합니다.

## 모드와 주기를 계산합니다

평균 전류는 한 주기에 쓴 양을 주기로 나눈 값입니다. Standby에는 다시 시작하는 비용을 더해야 합니다. 여기서는 20 ms로 두었습니다. 센서를 다시 설정하는 시간까지 들어가므로 보드마다 다르고, 꼭 재서 바꿔야 하는 값입니다.

```python title="budget.py"
#!/usr/bin/env python3
"""Average current of a node that wakes once per period. Currents in mA, times in ms."""
RUN, STOP, STANDBY = 40.0, 0.311, 0.0033    # DS8626 Rev 12, 25 C, 3.3 V, typical
WORK, BOOT = 10.0, 20.0                     # measure these two on your board
BATTERY_MAH, DAYS = 1000.0, 365

def average(period, active, sleep):
    return (RUN * active + sleep * (period - active)) / period

target = BATTERY_MAH / (DAYS * 24)
print(f"allowed average: {target:.3f} mA")
print("period     Stop    Standby")
for s in (0.1, 1, 10, 60):
    stop, standby = average(s * 1000, WORK, STOP), average(s * 1000, WORK + BOOT, STANDBY)
    print(f"{s:5} s  {stop:6.3f}  {standby:6.3f}   -> {'Stop' if stop < standby else 'Standby'}")
print(f"equal at {RUN * BOOT / (STOP - STANDBY) / 1000:.1f} s")
print(f"Standby meets the target from {((RUN - STANDBY) * (WORK + BOOT) / (target - STANDBY)) / 1000:.1f} s")
```

```text
allowed average: 0.114 mA
period     Stop    Standby
  0.1 s   4.280  12.002   -> Stop
    1 s   0.708   1.203   -> Stop
   10 s   0.351   0.123   -> Standby
   60 s   0.318   0.023   -> Standby
equal at 2.6 s
Standby meets the target from 10.8 s
```

세 가지를 읽습니다.

- **Stop으로는 주기를 아무리 늘려도 안 됩니다.** 자는 동안의 0.311 mA가 이미 허용값 0.114 mA보다 큽니다. 일하는 시간을 줄이는 노력은 이 노드에서 소용이 없습니다.
- Standby는 주기가 10.8초 이상이면 목표에 들어옵니다. 1초마다 재야 하는 제품이라면 이 칩과 이 배터리로는 1년을 버틸 수 없습니다. 배터리를 키우거나 저전력 계열의 칩으로 바꾸는 결정을 지금 해야 합니다.
- 두 모드가 같아지는 주기는 2.6초입니다. 이 경계는 다시 시작하는 비용에 비례합니다. 20 ms가 5 ms로 줄면 0.65초가 됩니다.

이 계산은 가장 좋은 경우입니다. 배터리의 자가 방전, 레귤레이터가 쓰는 전류, 센서와 무선 모듈은 빠져 있습니다. 온도도 큽니다. 85 °C에서 Stop의 최댓값은 8 mA이고 Standby는 16 µA입니다. Stop에서 깬 뒤 크리스털이 안정될 때까지의 2 ms쯤도 뺐는데, 넣어도 경계가 2.3초쯤으로 바뀔 뿐 결론은 같습니다. 그래서 실제 설계에서는 10.8초에 맞추지 않고 더 길게 잡습니다. 30초면 0.043 mA로 두 배 반, 60초면 0.023 mA로 다섯 배의 여유가 남습니다. 아래 코드는 타이머 설정을 바꾸지 않고 쓸 수 있는 30초로 합니다.

### 일하는 동안의 클록은 빠를수록 좋은가

항상 그렇지는 않습니다. 168 MHz는 40 mA, 16 MHz는 5 mA입니다. 계산만 하는 일이라면 168 MHz가 10.5배 빨리 끝나고 전류는 8배이므로 빠른 쪽이 조금 유리합니다. 센서의 변환이 끝나기를 기다리는 일이라면 시간이 같으므로 16 MHz가 8분의 1입니다. 깨자마자 HSI로 기다리고, 계산할 때만 클록을 올립니다. 짧은 일에서는 크리스털을 기다리는 2 ms가 더 비쌀 수도 있습니다.

## RTC로 깨웁니다

Stop과 Standby에서는 SysTick과 일반 타이머가 모두 멈춥니다. 시간이 되어 깨려면 LSE로 도는 RTC의 wake-up 타이머를 씁니다. [5-14의 `rtc_init()`](/blog/embedded/modern-recipes/part5-14-rtc-utilization#2-lse-활성화--rtc-init)으로 RTC가 이미 돌고 있다고 가정합니다.

```c title="sleep.h"
#pragma once
#include <stdbool.h>
#include <stdint.h>

void wake_timer_start(uint32_t seconds);    /* 1..32; rtc_init() of 5-14 first */
bool stop_until_wake(void);                 /* true: the wake-up timer ended it */
void standby(void);                         /* returns only if the entry was refused */
bool woke_from_standby(void);               /* call once, early in main() */
```

깨우는 쪽과 잠드는 쪽을 나누었습니다. `wake_timer_start()`는 두 모드가 함께 쓰고, `deep_sleep()`에 들어가기 전의 `PDDS` 비트가 Stop과 Standby를 가릅니다.

```c title="sleep.c"
#include "stm32f4xx.h"
#include "sleep.h"

void clock_init_168mhz(void);               /* 4-04 */

#define WAKE_LINE (1u << 22)                /* EXTI line of the RTC wake-up timer */

static void clear_wake_flag(void)
{
    RTC->ISR = ~(RTC_ISR_WUTF | RTC_ISR_INIT) | (RTC->ISR & RTC_ISR_INIT);
    EXTI->PR = WAKE_LINE;
}

void wake_timer_start(uint32_t seconds)
{
    RCC->APB1ENR |= RCC_APB1ENR_PWREN;
    (void)RCC->APB1ENR;
    PWR->CR |= PWR_CR_DBP;                  /* allow writes to the RTC */
    RTC->WPR = 0xCA; RTC->WPR = 0x53;

    RTC->CR &= ~(RTC_CR_WUTE | RTC_CR_WUTIE);         /* 1. source off */
    while (!(RTC->ISR & RTC_ISR_WUTWF)) { }
    RTC->CR &= ~RTC_CR_WUCKSEL;                       /* 32768 / 16 = 2048 Hz */
    RTC->WUTR = seconds * 2048u - 1u;                 /* period is WUTR + 1 */
    clear_wake_flag();                                /* 2. flags off */
    PWR->CR |= PWR_CR_CWUF;
    NVIC_ClearPendingIRQ(RTC_WKUP_IRQn);
    EXTI->RTSR |= WAKE_LINE;
    EXTI->IMR  |= WAKE_LINE;
    NVIC_EnableIRQ(RTC_WKUP_IRQn);
    RTC->CR |= RTC_CR_WUTIE | RTC_CR_WUTE;            /* 3. source on */
    RTC->WPR = 0xFF;
}

void RTC_WKUP_IRQHandler(void) { clear_wake_flag(); __DSB(); }

static void deep_sleep(void)                /* call with interrupts masked */
{
    SysTick->CTRL &= ~SysTick_CTRL_TICKINT_Msk;       /* a pending tick refuses the entry */
    SCB->ICSR = SCB_ICSR_PENDSTCLR_Msk;
    SCB->SCR |= SCB_SCR_SLEEPDEEP_Msk;
    __DSB();
    __WFI();
    SCB->SCR &= ~SCB_SCR_SLEEPDEEP_Msk;
}

bool stop_until_wake(void)
{
    __disable_irq();                        /* WFI still wakes; the handler waits */
    PWR->CR = (PWR->CR & ~PWR_CR_PDDS) | PWR_CR_LPDS;
    deep_sleep();
    bool timer = (RTC->ISR & RTC_ISR_WUTF) != 0;
    clock_init_168mhz();                    /* we are on the 16 MHz HSI here */
    SysTick->CTRL |= SysTick_CTRL_TICKINT_Msk;
    __enable_irq();                         /* handlers run now, at the right speed */
    return timer;
}

void standby(void)
{
    __disable_irq();
    PWR->CR |= PWR_CR_PDDS;
    deep_sleep();                           /* a successful entry never comes back */
    PWR->CR &= ~PWR_CR_PDDS;
    SysTick->CTRL |= SysTick_CTRL_TICKINT_Msk;
    __enable_irq();
}

bool woke_from_standby(void)
{
    RCC->APB1ENR |= RCC_APB1ENR_PWREN;
    (void)RCC->APB1ENR;
    bool yes = (PWR->CSR & PWR_CSR_SBF) != 0;
    PWR->CR |= PWR_CR_CSBF;                 /* or the next reset looks like a wake-up */
    return yes;
}
```

순서에 이유가 있는 곳이 네 군데입니다.

- **타이머의 주기는 `WUTR` + 1입니다.** 30초면 61,440이 아니라 61,439를 씁니다. 16비트이므로 이 설정으로는 32초까지입니다. 더 길게는 `WUCKSEL`을 `100`으로 바꿔 1초 단위로 셉니다. 그러면 `WUTR`는 초 − 1이고 약 18시간까지 됩니다.
- **소스를 끄고, 플래그를 지우고, 다시 켭니다.** 깨우는 신호는 올라가는 순간에만 감지됩니다. 지난번 `WUTF`가 남은 채로 잠들면 다음 신호가 감지되지 않아 **깨지 못할 수 있습니다.** RM0090과 errata ES0182가 같은 순서를 요구합니다.
- **SysTick을 멈추고 대기 중인 요청도 지웁니다.** 이유는 다음 절에 있습니다. 자는 동안 밀리초 카운터가 멈추므로, 깬 뒤 잔 시간만큼 더해야 합니다.
- **인터럽트를 막은 채 `WFI`를 부릅니다.** 막혀 있어도 `WFI`는 깨어나고, 핸들러는 `__enable_irq()`에서 실행됩니다. 그 사이에 클록을 되돌리므로 핸들러가 16 MHz로 UART에 쓰는 일이 없습니다. "할 일이 있는지 확인하고 잔다"는 코드도 확인을 이 구간 안에서 합니다. 밖에서 하면 확인한 직후에 온 인터럽트를 놓치고 잠듭니다.

버튼으로 Standby에서 깨우려면 `PWR->CSR |= PWR_CSR_EWUP;`를 더합니다. PA0이 올라갈 때 깹니다. 이 핀이 이미 높으면 켜는 순간 깨는 신호로 잡히므로 플래그를 지우기 전에 켭니다. Stop은 EXTI로 설정한 어느 핀으로도 깨어납니다. 핀을 EXTI에 잇고 NVIC에서 켜는 코드는 [4-05](/blog/embedded/modern-recipes/part4-05-interrupt-handling#버튼을-인터럽트로-옮기기)의 것을 그대로 씁니다. Standby에서 깨우는 것은 WKUP 핀(PA0)의 올라가는 신호, RTC의 알람·wake-up·탬퍼·타임스탬프, NRST 핀, 독립 워치독의 리셋입니다.

Sleep에는 따로 함수가 필요 없습니다. `SLEEPDEEP`이 0일 때 `__WFI()`를 부르면 됩니다. SysTick이 1 ms마다 깨우므로 메인 루프 끝에 한 줄만 넣어도 CPU의 몫이 줄어듭니다.

## 깨어난 뒤에 이어서 합니다

Standby에서 깨면 `main()`의 처음부터 다시 시작하고 SRAM의 값은 사라집니다. 몇 번째 측정인지처럼 이어져야 하는 값은 RTC의 백업 레지스터에 둡니다. 32비트짜리가 20개 있습니다.

```c title="main.c"
#include <stdio.h>
#include "stm32f4xx.h"
#include "sleep.h"

void clock_init_168mhz(void);               /* 4-04 */
int  rtc_init(void);                        /* 5-14 */
void measure(uint32_t count);               /* the 10 ms of work */
void uart_flush(void);                      /* wait for USART TC */

int main(void)
{
    bool resumed = woke_from_standby();
    clock_init_168mhz();
    rtc_init();                             /* keeps the calendar if it is running */
    if (!resumed) RTC->BKP1R = 0;           /* first start or another reset */
    measure(++RTC->BKP1R);                  /* survives Standby, SRAM does not */

    uart_flush();
    wake_timer_start(30);
    standby();

    /* Only reached when the entry was refused. */
    printf("no standby: EXTI %08lx RTC %08lx NVIC %08lx %08lx %08lx SCB %08lx\n",
           EXTI->PR, RTC->ISR, NVIC->ISPR[0], NVIC->ISPR[1], NVIC->ISPR[2], SCB->ICSR);
    uart_flush();                           /* let the message out first */
    NVIC_SystemReset();
}
```

`woke_from_standby()`가 확인하자마자 플래그를 지우는 것은, 지우지 않으면 다음에 워치독으로 리셋됐을 때도 "잘 자고 일어남"으로 보이기 때문입니다. `rtc_init()`은 달력이 살아 있으면 건드리지 않습니다.

2초마다 깨는 Stop이라면 `main()`이 끝나지 않으므로 루프 안에서 `wake_timer_start(2);`를 부른 뒤 `while (!stop_until_wake()) { }`로 기다립니다. 다른 인터럽트가 깨우면 `false`가 돌아와 다시 잡니다. 전류가 줄지 않으면 이 줄이 쉬지 않고 도는지부터 봅니다.

핀도 이어지지 않습니다. Standby에서는 거의 모든 핀이 떠 있는 상태가 됩니다. 센서의 전원을 켜는 핀, 무선 모듈의 `CS`처럼 **자는 동안에도 정해진 값이어야 하는 핀에는 보드에 저항**을 답니다. Stop에서는 레지스터가 남으므로 이 문제가 없습니다.

## 잠들지 않으면

증상은 두 가지입니다. 전류가 몇 mA에서 내려가지 않거나, 30초를 기다리지 않고 루프가 계속 돕니다.

대기 중인 인터럽트가 하나라도 있으면 STM32는 **잠드는 요청을 무시하고 다음 줄로 갑니다.** EXTI의 플래그, 주변장치의 요청, RTC의 플래그가 모두 해당합니다. 오류 표시는 없습니다. 위 코드에서 `standby()`가 돌아왔다면 거절당한 것이고, `stop_until_wake()`가 `false`면 거절당했거나 다른 인터럽트가 깨운 것입니다. 그때 `main()`의 마지막 줄이 찍는 값을 봅니다.

| 0이 아닌 것 | 원인 |
|---|---|
| `EXTI`의 비트 n | n번 핀의 신호. 버튼의 떨림이나 떠 있는 입력 |
| `RTC`의 비트 8~13 | 알람, wake-up, 타임스탬프, 탬퍼 플래그를 지우지 않음 |
| `NVIC`의 비트 n | n번 IRQ. 번호를 `stm32f407xx.h`의 `IRQn_Type`에서 찾음 |
| `SCB`의 비트 26 | SysTick. 켜는 코드가 다른 곳에 또 있음 |

메시지를 찍기 전에 `__enable_irq()`가 실행되므로 핸들러가 플래그를 지웠을 수 있습니다. 해당하는 비트가 하나도 없으면 `standby()` 안에서 `deep_sleep()` 바로 뒤의 값을 변수에 저장합니다.

디버거를 붙이면 `WFI`가 더 자주 돌아옵니다. Stop을 디버그하도록 켜 둔 상태(`DBG_STOP`)에서는 SysTick 인터럽트가 칩을 깨운다고 ES0182가 적습니다. 판단은 디버거를 떼고 합니다.

## 자는데 전류가 크면

보드의 VDD로 들어가는 선에 전류계를 직렬로 넣고, 잠든 상태에서 아래 순서로 확인합니다. 하나 바꿀 때마다 다시 잽니다.

1. **디버그 설정.** `DBGMCU->CR`의 아래 세 비트가 켜져 있으면 자는 동안에도 클록이 돕니다. 이 레지스터는 시스템 리셋으로 지워지지 않습니다. 디버거를 떼고 리셋 버튼을 눌러도 남으므로 **전원을 껐다 켭니다.**
2. **보드의 다른 부품.** 전원 LED 하나가 1~2 mA를 쓰면 Stop의 다섯 배입니다. 개발 보드라면 칩만 재는 점퍼(보통 IDD라고 적힘)에서 잽니다.
3. **떠 있는 입력 핀.** 입력 핀의 전압이 중간에 머물면 입력 회로에 전류가 흐릅니다. 쓰지 않는 핀은 아날로그 모드로 둡니다.
4. **ADC와 DAC.** Stop에서도 켜져 있으면 계속 전류를 씁니다. `ADC_CR2`의 `ADON`과 `DAC_CR`의 `ENx`를 0으로 만듭니다.
5. **센서.** 전원을 끊을 수 있으면 끊습니다. 이때 센서로 가는 신호선도 낮춰야 합니다. 신호선을 통해 센서로 전류가 새어 들어갈 수 있습니다.

3번은 이렇게 합니다. 아날로그로 바꾼 뒤 클록을 꺼도 설정은 남습니다.

```c
RCC->AHB1ENR |= RCC_AHB1ENR_GPIODEN | RCC_AHB1ENR_GPIOEEN;     /* ports this board does not use */
(void)RCC->AHB1ENR;
GPIOD->MODER = 0xFFFFFFFFu;                                    /* 16 pins, analog */
GPIOE->MODER = 0xFFFFFFFFu;
RCC->AHB1ENR &= ~(RCC_AHB1ENR_GPIODEN | RCC_AHB1ENR_GPIOEEN);
```

PA13과 PA14는 디버거의 핀입니다. 포트 A 전체에 이 값을 쓰면 다음부터 디버거가 붙지 않습니다. 그럴 때는 리셋을 누른 채로 연결합니다.

목표는 자는 동안의 값입니다. Stop이면 0.31 mA, Standby면 3.3 µA 근처입니다. 열 배쯤 크면 위의 원인이 남아 있고, 수십 mA면 잠들지 않은 것이므로 앞 절로 돌아갑니다. 일반 멀티미터는 µA 범위에서 저항이 커서, 깨어나 40 mA를 쓰는 순간 전압이 떨어져 보드가 리셋될 수 있습니다. 평균까지 보려면 전류의 변화를 기록하는 장비를 씁니다.

## 자주 보는 함정

- **워치독이 깨웁니다.** 독립 워치독(IWDG)은 한 번 켜면 Stop과 Standby에서도 멈추지 않습니다. 최대 시간보다 길게 자면 리셋됩니다([4-12](/blog/embedded/modern-recipes/part4-12-watchdog)). 30초를 자는 이 노드는 최대 시간에 가까워 LSI의 오차만으로도 리셋될 수 있습니다. 짧게 여러 번 깨어 갱신하거나, 켤지 말지부터 다시 정합니다.
- **마지막 글자가 깨집니다.** UART가 아직 보내는 중에 클록이 멈췄습니다. DMA의 완료가 아니라 USART의 `TC`를 기다린 뒤 잠듭니다.
- **깨어난 뒤 UART가 엉뚱한 글자를 냅니다.** Stop 뒤에 168 MHz로 되돌리지 않아 16 MHz로 돌고 있습니다.
- **다시 프로그램할 수 없습니다.** 켜자마자 잠드는 펌웨어는 디버거가 붙을 틈을 주지 않습니다. 개발 중에는 처음 켜졌을 때 몇 초 기다린 뒤 자게 합니다. 이미 그렇게 됐다면 리셋을 누른 채로 연결합니다.

## 확인한 범위

`sleep.c`는 Arm GNU Toolchain 14.2로 빌드해 명령어 에뮬레이터(Unicorn)에서 실행했습니다. `WFI`에 닿았을 때 `SLEEPDEEP`, `PDDS`, `LPDS`, `WUTR` = 20479(10초로 시험), EXTI 22번의 설정이 맞고 대기 중인 플래그가 없는 것, 깬 뒤 클록 함수가 한 번 불리고 SysTick과 인터럽트가 돌아오는 것을 확인했습니다. 에뮬레이터에는 전원 회로가 없으므로 전류와 깨는 시간은 이 방법으로 알 수 없습니다. 보드에서는 실행하지 않았습니다.

## 정리

- 배터리 용량과 수명에서 허용 평균 전류를 먼저 구합니다. 자는 전류가 그보다 크면 그 모드는 탈락입니다.
- 남은 모드 가운데서는 주기로 고릅니다. 경계는 다시 시작하는 비용이 정하므로 그 시간을 잽니다.
- 잠들기 전에 깨우는 소스를 끄고, 플래그를 지우고, 다시 켭니다. 대기 중인 요청이 하나라도 있으면 잠들지 않습니다.
- 전류가 크면 전원을 껐다 켠 뒤 디버그 설정, 보드의 부품, 떠 있는 핀의 순서로 봅니다.

다음 편은 [4-12: 워치독](/blog/embedded/modern-recipes/part4-12-watchdog)입니다. 현장에 두고 온 노드가 멈췄을 때 스스로 다시 시작하게 합니다.

## 참고 자료

- [STM32F405xx/407xx 데이터시트](https://www.st.com/resource/en/datasheet/stm32f407vg.pdf) DS8626 Rev 12 — Table 20, 22~24(전류), Table 29(깨는 시간), Table 32(크리스털 시작 시간), 6.3.6절(핀의 전류)
- [STM32F405/407 레퍼런스 매뉴얼](https://www.st.com/resource/en/reference_manual/dm00031020.pdf) RM0090 Rev 23 — 5.3절(저전력 모드), 26.3.5절과 26.6.6절(wake-up 타이머), 38.16절(`DBGMCU_CR`)
- STM32F405/407 errata ES0182 Rev 19 — 2.2.3절, 2.2.6절
- [Armv7-M Architecture Reference Manual](https://developer.arm.com/documentation/ddi0403/latest/) DDI 0403E.b — B1.5.19절(`WFI`와 `PRIMASK`)

## 관련 항목

- [4-04: 클럭 설정](/blog/embedded/modern-recipes/part4-04-clock-setup) — `clock_init_168mhz()`와 크리스털이 켜지지 않을 때
- [5-14: RTC 활용](/blog/embedded/modern-recipes/part5-14-rtc-utilization) — 알람과 백업 레지스터
- [8-11: 전력 최적화](/blog/embedded/modern-recipes/part8-11-power-optimization) — `WFI` 직전에 온 인터럽트를 놓치는 실험과 한 주기의 에너지 계산
- [10-12: 다음 부팅에서 원인 읽기](/blog/embedded/modern-recipes/part10-12-postmortem-analysis) — 자는 노드가 왜 리셋됐는지 남기기
