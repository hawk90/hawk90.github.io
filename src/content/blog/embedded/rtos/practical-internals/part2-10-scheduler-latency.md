---
title: "Scheduler Latency 측정 기법 — GPIO Toggle·DWT·ftrace·cyclictest"
slug: "embedded/rtos/practical-internals/part2-10-scheduler-latency"
date: 2026-05-05T09:20:00
description: "코드로 잰 최댓값은 9 µs인데 센서는 400 µs 늦는다고 합니다. 신호부터 task까지를 세 구간으로 나누고, 핀·입력 캡처·DWT·ftrace·cyclictest가 각각 어디서부터 재는지, 측정이 지연을 놓치는 네 가지 경우를 봅니다."
series: "Practical RTOS Internals"
seriesOrder: 20
tags: [scheduler, latency, measurement, dwt, gpio, ftrace, cyclictest]
draft: false
topics: ["embedded", "embedded/rtos"]
---

## 한 줄 요약

> 응답이 얼마나 늦는지는 **신호가 핀에 들어온 순간부터** 재야 합니다. ISR(Interrupt Service Routine, 인터럽트 처리 함수) 안에서 읽은 시각으로 시작하면 ISR이 늦게 시작한 시간이 통째로 빠집니다.

## 어떤 문제를 푸는가

센서가 펄스를 보내면 인터럽트가 걸리고, ISR이 task를 깨우고, task가 답합니다. 답은 늦어도 200 µs 안에 시작해야 합니다. ISR 첫 줄과 task 첫 줄에서 시각을 읽어 빼 보니 최댓값이 9 µs입니다. 여유가 충분해 보입니다. 그런데 센서 쪽에서는 가끔 400 µs나 늦는다고 합니다.

둘 다 맞을 수 있습니다. 코드의 시계는 ISR이 시작해야 돌기 시작하고, 센서의 시계는 펄스를 보낼 때부터 돕니다. 이 글은 두 숫자가 갈라지는 네 가지 경우를 작은 모형으로 만들어 보고, 보드에서 어디에 표시를 해야 늦은 구간을 찾을 수 있는지 봅니다.

ISR이 끝난 뒤 task가 늦게 도는 원인을 고르는 일은 [Modern Recipes 6-03](/blog/embedded/modern-recipes/part6-03-scheduler-internals#지연을-재서-원인-고르기)이 다룹니다. 여기서는 그 앞 구간까지 넣어 **재는 방법**을 정합니다.

## 응답 한 번을 세 구간으로 나눕니다

![신호, ISR 핀, TASK 핀의 파형. 신호가 오른 뒤 ISR 핀이 오를 때까지가 A, ISR 핀이 높은 동안이 B, ISR 핀이 내린 뒤 TASK 핀이 오를 때까지가 C다. ISR에서 읽은 시계는 B와 C만 본다.](/images/blog/rtos/diagrams/part2-10-gpio-isr-trace.svg)

| 구간 | 시작과 끝 | 길어지는 이유 |
|---|---|---|
| A | 신호 → ISR 시작 | critical section이 인터럽트를 막고 있음, 우선순위가 같거나 높은 다른 ISR이 도는 중 |
| B | ISR 시작 → ISR 끝 | ISR이 하는 일이 많음, 더 높은 ISR이 끼어듦 |
| C | ISR 끝 → task 시작 | 전환 요청 누락, 더 높은 task가 도는 중, 스케줄러 정지, 다른 ISR, 이 task가 앞 신호를 아직 처리하는 중 |

critical section과 스케줄러 정지는 둘 다 "남이 못 끼어들게" 막는 코드지만 다른 구간에 나타납니다. `taskENTER_CRITICAL()`은 FreeRTOS API를 부르는 ISR 자체를 막으므로 **A**가 길어집니다. `vTaskSuspendAll()`은 ISR을 막지 않습니다. ISR은 제때 돌지만 깨어난 task는 [따로 둔 대기 목록](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L5441-L5446)에 들어가고, 전환 요청은 [표시만 남긴 채 미뤄집니다](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L5113-L5118). 그래서 **C**가 길어집니다. A와 C를 가르기만 해도 찾아볼 코드가 절반으로 줄어듭니다.

코드에서 읽은 시각끼리 빼면 B와 C만 나옵니다. A를 보려면 신호가 온 순간을 CPU가 아닌 무언가가 적어야 합니다.

## 같은 시스템, 다른 최댓값

펄스, ISR, task 하나로 된 시스템을 1 µs씩 진행하는 모형입니다. ISR은 4 µs, 전환은 5 µs, 답은 30 µs로 정했습니다. 이 값들은 어느 칩에서 잰 것이 아니라 임의로 고른 값입니다. 2초 동안 두 가지로 잽니다. `code`는 ISR이 저장한 시각부터, `pins`는 아직 처리하지 않은 가장 오래된 펄스부터 task가 처리를 시작할 때까지입니다.

```c title="latency-model.c"
/* One pulse input, one interrupt, one high-priority task. Time moves 1 us per step. */
#include <stdbool.h>
#include <stdio.h>

enum { RUN = 2000000, ISR = 4, SWITCH = 5, WORK = 30 };

struct test {
    const char *name;
    int every, spread;         /* us between pulses, plus 0..spread */
    bool after_reply;          /* send the next pulse only after the task answered */
    int mask_every, mask;      /* a low task turns interrupts off for `mask` us, this often */
    int long_every, long_work; /* one answer in `long_every` takes this long */
};

static void run(const struct test *k)
{
    unsigned seed = 1, pulses = 0, handled = 0;
    int next = 500, first = -1;              /* first: oldest pulse not handled yet */
    int irq_at = 0, isr = 0, sw = 0, work = 0, off = 0, code_max = 0, pin_max = 0;
    bool pending = false, sem = false, want_off = false;

    for (int t = 0; t < RUN; t++) {
        if (t == next) {                     /* a pulse on the pin */
            pulses++;
            pending = true;                  /* one bit: a second pulse adds nothing */
            if (first < 0) first = t;
            seed = seed * 1103515245u + 12345u;
            next = k->after_reply ? -1
                 : t + k->every + (int)((seed >> 16) % (unsigned)(k->spread + 1));
        }
        if (k->mask && t % k->mask_every == 0) want_off = true;

        if (off > 0) {                       /* nothing else can start */
            off--;
        } else if (isr > 0) {
            if (--isr == 0) { sem = true; sw = SWITCH; }
        } else if (pending) {
            pending = false;
            irq_at = t;                      /* what the code stores */
            isr = ISR;
        } else if (work > 0) {
            work--;
        } else if (sem && --sw <= 0) {       /* the task starts to handle the pulse */
            sem = false;
            if (t - irq_at > code_max) code_max = t - irq_at;
            if (t - first > pin_max) pin_max = t - first;
            first = -1;
            handled++;
            work = k->long_every && handled % (unsigned)k->long_every == 0 ? k->long_work : WORK;
            if (k->after_reply) next = t + work + k->every;
        } else if (want_off && !sem) {       /* the low task finally runs */
            want_off = false;
            off = k->mask;
        }
    }
    printf("%-26s pulses %4u handled %4u   code max %4d us   pins max %4d us\n",
           k->name, pulses, handled, code_max, pin_max);
}

int main(void)
{
    static const struct test tests[] = {
        { "nothing else running",      1000, 300, false,     0,   0,  0,    0 },
        { "interrupts off 400 us",     1000, 300, false,  7300, 400,  0,    0 },
        { "same, pulse every 1000 us", 1000,   0, false, 10000, 400,  0,    0 },
        { "one long answer in 50",     1000, 300, false,     0,   0, 50, 2600 },
        { "same, wait for the answer", 1000,   0, true,      0,   0, 50, 2600 },
    };
    for (unsigned i = 0; i < sizeof tests / sizeof tests[0]; i++) run(&tests[i]);
    return 0;
}
```

```text
$ cc -O2 -Wall -Wextra latency-model.c -o latency-model && ./latency-model
nothing else running       pulses 1739 handled 1739   code max    9 us   pins max    9 us
interrupts off 400 us      pulses 1739 handled 1739   code max    9 us   pins max  408 us
same, pulse every 1000 us  pulses 2000 handled 2000   code max    9 us   pins max    9 us
one long answer in 50      pulses 1739 handled 1705   code max  621 us   pins max 1623 us
same, wait for the answer  pulses 1836 handled 1836   code max    9 us   pins max    9 us
```

### 1. 시작점이 늦습니다

둘째 줄에서는 낮은 우선순위 task가 7.3 ms마다 인터럽트를 400 µs 동안 막습니다. `code`는 첫 줄과 똑같이 9 µs입니다. 펄스가 기다리는 동안 ISR이 돌지 않았으니 시각도 적히지 않았습니다. `pins`는 408 µs입니다. 앞의 센서 이야기가 이 경우입니다.

### 2. 시험 신호가 늘 같은 자리에 옵니다

셋째 줄도 인터럽트를 400 µs 막지만 `pins`마저 9 µs입니다. 펄스는 정확히 1,000 µs마다 오고 막는 구간은 10,000 µs마다 와서, 2,000번을 재는 동안 한 번도 겹치지 않았습니다. 신호 발생기와 보드의 클록이 조금씩 어긋나는 실제 장비에서는 겹치는 때가 언젠가 오지만, 재는 동안 온다는 보장은 없습니다. 보드의 타이머로 시험 펄스를 만들면 tick과 같은 클록을 씁니다. 그래서 펄스의 간격이 tick의 배수이면 이 모형처럼 늘 같은 자리에 옵니다. 모형에서 간격을 1,001 µs로만 바꿔도 `pins`는 402 µs가 됩니다.

시험 신호의 간격을 조금씩 바꿉니다. 모형의 첫 줄과 둘째 줄은 1,000~1,300 µs 사이에서 흔듭니다. 제품의 신호가 정말 tick에 맞춰 온다면 간격을 흔들지 않고 tick에 맞춘 채로도 따로 재야 합니다.

### 3. 펄스가 합쳐집니다

넷째 줄에서는 50번에 한 번 답이 2,600 µs 걸립니다. 그동안 펄스가 두 개 이상 오면 인터럽트는 걸려도 binary semaphore는 "왔다"는 사실 하나만 남깁니다. 펄스 1,739개 가운데 1,705개만 처리했습니다. `code`의 최댓값은 621 µs인데 실제로는 1,623 µs를 기다린 펄스가 있습니다. 나중에 온 펄스가 저장된 시각을 덮어썼기 때문입니다.

그래서 최댓값 옆에 **보낸 수와 처리한 수**를 늘 함께 적습니다. 두 수가 다르면 최댓값은 믿지 않습니다. 펄스를 하나도 합치면 안 되는 제품이라면 측정이 아니라 설계를 고칠 일입니다. 횟수를 세는 방법은 [1-07](/blog/embedded/rtos/practical-internals/part1-07-semaphore)에 있습니다.

### 4. 답을 기다렸다 보내면 밀린 신호가 사라집니다

다섯째 줄도 똑같이 2,600 µs 걸리는 답이 섞여 있습니다. 그런데 시험 장비가 답이 끝난 뒤에야 다음 펄스를 보냅니다. task가 바쁠 때는 펄스가 오지 않으니 합쳐지지도 않고 기다리지도 않습니다. 최댓값은 9 µs입니다.

이 방법이 틀린 것은 아닙니다. 답하는 시간을 빼고 **깨우는 데 드는 시간만** 재고 싶을 때는 한 번에 하나씩 보내는 것이 맞습니다. 하지만 제품의 센서는 답을 기다려 주지 않습니다. 제품이 얼마나 늦는지 알고 싶다면 제품과 같은 간격으로 보내야 합니다.

## 핀 두 개로 재기

로직 분석기가 있으면 가장 단순합니다. 센서 신호와 GPIO 두 개를 채널 세 개에 연결합니다.

```c title="latency-markers.c"
#include "FreeRTOS.h"
#include "task.h"
#include "semphr.h"

extern SemaphoreHandle_t pulse_sem;            /* binary, created before the interrupt is enabled */
extern void ack_pulse_irq(void);               /* clear the interrupt flag of your pin */
extern void isr_pin(int level), task_pin(int level);
extern void handle_pulse(void);

void pulse_irq(void)
{
    isr_pin(1);                                /* first statement */
    BaseType_t woken = pdFALSE;
    ack_pulse_irq();
    xSemaphoreGiveFromISR(pulse_sem, &woken);
    isr_pin(0);
    portYIELD_FROM_ISR(woken);
}

void pulse_task(void *arg)
{
    (void)arg;
    for (;;) {
        xSemaphoreTake(pulse_sem, portMAX_DELAY);
        task_pin(1);                           /* high for the whole answer */
        handle_pulse();
        task_pin(0);
    }
}
```

`isr_pin()`과 `task_pin()`은 GPIO 레지스터에 값 하나를 쓰는 함수로 채웁니다. 핀을 뒤집는(toggle) 방식은 쓰지 않습니다. 한 번 빠지면 그 뒤로 높고 낮음의 뜻이 바뀌어 어느 쪽이 시작인지 알 수 없습니다. 이 인터럽트의 우선순위 숫자는 `configMAX_SYSCALL_INTERRUPT_PRIORITY`보다 작으면 안 됩니다([1-05](/blog/embedded/rtos/practical-internals/part1-05-interrupts-rtos)).

파형은 이렇게 읽습니다.

1. **짝을 짓습니다.** 신호의 상승 하나마다 그 뒤에 처음 오는 ISR 핀 상승, TASK 핀 상승을 찾습니다. 그 전에 다음 신호가 또 왔다면 합쳐진 펄스로 따로 셉니다.
2. **가장 늦은 한 번을 고릅니다.** 신호 상승부터 TASK 핀 상승까지가 가장 긴 것입니다.
3. **그 한 번 안에서 A, B, C를 읽습니다.** A의 최댓값, C의 최댓값을 따로 구해 더하면 서로 다른 순간의 값이 섞여 실제로 없던 지연이 나옵니다.
4. **신호가 올랐을 때 TASK 핀이 이미 높았는지 봅니다.** 높았다면 깨우기가 늦은 것이 아니라 앞 신호의 처리가 길었습니다.

분석기의 샘플 간격보다 짧은 차이는 읽을 수 없습니다. 10 MHz로 받으면 간격이 0.1 µs입니다. 핀에 쓰는 시간도 B와 C에 조금 들어가므로 전환에 드는 cycle 수로 보고하지 않습니다.

## 분석기가 없다면 타이머가 신호를 적게 합니다

타이머의 **입력 캡처**는 핀이 바뀌는 순간의 카운터 값을 하드웨어가 레지스터에 복사하는 기능입니다. 인터럽트가 막혀 있어도 복사됩니다. ISR은 나중에 돌아도 그 값을 읽을 수 있으므로 A까지 코드로 잴 수 있습니다.

STM32F407의 TIM2는 32비트라 1 µs마다 세면 약 71분에 한 바퀴 돕니다. 기록하는 부분은 보드와 상관없는 코드로 떼어 두었습니다. 펄스 하나를 끝까지 따라가고, 그사이 온 펄스는 수만 셉니다.

```c title="latency-record.h"
#include <stdbool.h>
#include <stdint.h>

/* One pulse is followed at a time. All times come from the same 32-bit counter. */
struct latency {
    volatile uint32_t edge_at, isr_at;
    volatile bool waiting;             /* the ISR filled the two times above */
    volatile uint32_t merged;          /* pulses that came before the task started */
    uint32_t samples;
    uint32_t worst, worst_before_isr;  /* both from the same, slowest pulse */
};

static inline void latency_isr(struct latency *p, uint32_t edge, uint32_t now, bool missed)
{
    if (missed) p->merged++;           /* at least one more edge than interrupts */
    if (p->waiting) {                  /* keep the oldest pulse, count this one */
        p->merged++;
        return;
    }
    p->edge_at = edge;
    p->isr_at = now;
    p->waiting = true;
}

static inline void latency_task(struct latency *p, uint32_t now)
{
    if (!p->waiting) return;           /* woken for a pulse already counted as merged */
    uint32_t total = now - p->edge_at; /* unsigned: correct across one wrap */
    if (total > p->worst || p->samples == 0) {
        p->worst = total;
        p->worst_before_isr = p->isr_at - p->edge_at;
    }
    p->samples++;
    p->waiting = false;
}
```

아래는 이 함수들에 시각을 넣어 주는 STM32F407 코드입니다. ISR은 `CCR1`을 먼저 읽고 그다음에 `CC1OF`를 봅니다. 순서를 바꾸면 두 읽기 사이에 온 펄스를 놓칩니다.

```c title="capture-latency.c"
#include "stm32f407xx.h"
#include "FreeRTOS.h"
#include "task.h"
#include "semphr.h"
#include "latency-record.h"

#define TIM2_CLOCK_HZ 84000000u                /* set to your timer clock */

extern SemaphoreHandle_t pulse_sem;            /* binary, created before the task */
extern void handle_pulse(void);
struct latency lat;                            /* read it in the debugger */

/* PA0 = TIM2_CH1. Counts microseconds and copies the count on every rising edge. */
void capture_init(void)
{
    RCC->AHB1ENR |= RCC_AHB1ENR_GPIOAEN;
    RCC->APB1ENR |= RCC_APB1ENR_TIM2EN;
    (void)RCC->APB1ENR;
    GPIOA->AFR[0] = (GPIOA->AFR[0] & ~(0xFu << 0)) | (1u << 0);   /* AF1 */
    GPIOA->MODER = (GPIOA->MODER & ~(3u << 0)) | (2u << 0);

    TIM2->PSC = TIM2_CLOCK_HZ / 1000000u - 1u;
    TIM2->ARR = 0xFFFFFFFFu;
    TIM2->EGR = TIM_EGR_UG;                    /* load the prescaler now */
    TIM2->CCMR1 = TIM_CCMR1_CC1S_0;            /* channel 1 input, no filter */
    TIM2->CCER = TIM_CCER_CC1E;                /* rising edge */
    TIM2->SR = 0;
    TIM2->DIER = TIM_DIER_CC1IE;
    NVIC_SetPriority(TIM2_IRQn, 6);            /* must be allowed to call FromISR */
    NVIC_EnableIRQ(TIM2_IRQn);
    TIM2->CR1 = TIM_CR1_CEN;
}

void TIM2_IRQHandler(void)
{
    uint32_t edge = TIM2->CCR1;                /* reading it clears CC1IF */
    uint32_t now = TIM2->CNT;                  /* after CCR1, so it is never the older one */
    bool missed = (TIM2->SR & TIM_SR_CC1OF) != 0;
    if (missed) TIM2->SR = ~TIM_SR_CC1OF;
    BaseType_t woken = pdFALSE;
    latency_isr(&lat, edge, now, missed);
    xSemaphoreGiveFromISR(pulse_sem, &woken);
    portYIELD_FROM_ISR(woken);
}

void pulse_task(void *arg)
{
    (void)arg;
    capture_init();                            /* the scheduler runs, FromISR calls are safe */
    for (;;) {
        xSemaphoreTake(pulse_sem, portMAX_DELAY);
        latency_task(&lat, TIM2->CNT);
        handle_pulse();
    }
}
```

실제 보드로 옮길 때는 세 곳을 확인합니다. `TIM2_CLOCK_HZ`는 이 타이머에 들어가는 클록이고, `NVIC_SetPriority()`의 6은 `configMAX_SYSCALL_INTERRUPT_PRIORITY`가 우선순위 5일 때 맞는 값입니다. PA0을 다른 용도로 쓰고 있다면 TIM2 채널 1이 나오는 다른 핀을 고릅니다.

`lat`를 디버거로 읽습니다.

- **`merged`가 0**이고 `samples`가 보낸 펄스 수와 같으면 `worst`가 A+B+C의 최댓값입니다. 마지막 펄스가 처리된 뒤에 읽습니다.
- **`merged`가 0이 아니면** 합쳐진 펄스가 있습니다. ISR이 늦어 `CCR1`이 덮어써진 경우(`CC1OF`)에는 더 오래된 펄스의 시각이 이미 사라졌으므로, `worst`는 실제보다 짧을 수 있습니다.
- **`worst_before_isr`가 `worst`의 대부분이면** A가 문제입니다. critical section과 다른 ISR을 봅니다. 작으면 B와 C를 봅니다.

이 코드는 STM32F407용으로 경고 없이 컴파일되는 것까지 확인했고 보드에서 돌리지는 않았습니다. `latency-record.h`는 PC에서 카운터가 한 바퀴 도는 경우와 펄스가 합쳐지는 경우를 넣어 값이 맞는지 봤습니다.

## 짧은 구간은 cycle counter로

B 안의 어느 줄이 오래 걸리는지, critical section 하나가 얼마나 긴지는 1 µs보다 잘게 재야 합니다. 시작과 끝이 모두 코드 안에 있으니 신호를 적을 필요는 없습니다. Cortex-M4의 DWT(Data Watchpoint and Trace)에는 CPU 클록을 세는 `CYCCNT`가 있습니다.

```c title="cycle-counter.c"
#include <stdbool.h>
#include "stm32f407xx.h"

bool cycle_counter_start(void)
{
    CoreDebug->DEMCR |= CoreDebug_DEMCR_TRCENA_Msk;   /* power the DWT block first */
    if (DWT->CTRL & DWT_CTRL_NOCYCCNT_Msk) return false;
    DWT->CTRL |= DWT_CTRL_CYCCNTENA_Msk;
    uint32_t before = DWT->CYCCNT;
    __NOP(); __NOP(); __NOP(); __NOP();
    return DWT->CYCCNT != before;                     /* a counter that stays at 0 is no clock */
}

uint32_t cycle_read_cost(void)
{
    uint32_t start = DWT->CYCCNT;
    uint32_t end = DWT->CYCCNT;
    return end - start;                               /* subtract this from short intervals */
}
```

켜는 순서는 `TRCENA`, 그다음 `CYCCNTENA`입니다. 이 카운터는 빠질 수 있는 기능이고, 빠졌으면 `NOCYCCNT`가 1입니다. QEMU `mps2-an385`에서는 켜도 0만 읽히므로 값이 실제로 늘어나는지도 봅니다. 함수가 `false`를 돌려주면 그 뒤에 잰 0은 "빠르다"가 아니라 "못 쟀다"입니다.

두 번 읽는 비용은 `cycle_read_cost()`로 먼저 재서 뺍니다. 시작과 끝은 `uint32_t`로 빼면 카운터가 한 바퀴 돌아도 맞지만, 두 바퀴째부터는 알 수 없습니다. 168 MHz에서 한 바퀴는 2³² ÷ 168,000,000 ≈ 25.6초입니다. CPU가 잠든 동안에도 세는지는 칩마다 다르므로 idle에서 잠드는 시스템은 잠을 끄고 재거나 앞의 타이머로 잽니다.

## Linux에서는 도구마다 시작점이 다릅니다

Linux에는 재 주는 도구가 이미 있지만, 여기서도 숫자를 비교하기 전에 시작과 끝을 맞춰야 합니다.

| 도구 | 시작 | 끝 | 못 보는 것 |
|---|---|---|---|
| `cyclictest` | 깨어나기로 예약한 시각 | 스레드가 시계를 읽은 시각 | 내 장치의 인터럽트 경로, 내 코드의 처리 시간 |
| `sched_wakeup` → `sched_switch` | 커널이 스레드를 실행 가능으로 바꾼 때 | 그 스레드로 전환한 때 | 그 앞의 인터럽트 지연(A) |
| `irqsoff` tracer | 인터럽트를 끈 때 | 다시 켠 때 | 그 구간이 내 응답을 실제로 늦췄는지 |
| `wakeup_rt` tracer | 실시간 스레드를 깨운 때 | 그 스레드가 스케줄된 때 | 인터럽트 지연(A) |

`cyclictest`가 예약 시각부터 재는 것은 좋은 점입니다. 타이머 인터럽트가 늦게 처리된 시간도 들어갑니다. 다만 아주 늦게 깨어나면 이미 지나간 주기는 [건너뜁니다](https://git.kernel.org/pub/scm/utils/rt-tests/rt-tests.git/tree/src/cyclictest/cyclictest.c?h=v2.6#n801). 주기가 1,000 µs일 때 2,600 µs 늦었다면 표본은 하나만 남고, 그사이 깨어났어야 할 두 번은 세지 않습니다. 최댓값은 남지만 평균과 "늦은 비율"은 실제보다 좋게 나옵니다. 실행하는 방법과 결과의 예는 [Performance Engineering 1-05](/blog/embedded/performance-engineering/part1-05-realtime#linux라면-cyclictest부터)에 있습니다.

깨운 뒤가 느린지 확인할 때는 스케줄러 이벤트를 받습니다. root로 실행하고, 다른 기록과 섞이지 않도록 ftrace의 별도 기록 공간(instance)을 만듭니다. 아래의 `mkdir`이 그 일을 합니다.

```bash title="scheduler-events.sh"
set -eu
trace_dir=/sys/kernel/tracing/instances/rtos-latency
mkdir "$trace_dir"            # stops here if the name is already in use
echo 0 > "$trace_dir/tracing_on"
echo 1 > "$trace_dir/events/sched/sched_wakeup/enable"
echo 1 > "$trace_dir/events/sched/sched_switch/enable"
echo 1 > "$trace_dir/tracing_on"
sleep 10
echo 0 > "$trace_dir/tracing_on"
cat "$trace_dir/trace" > sched-trace.txt
rmdir "$trace_dir"            # removes this instance and its events
```

`sched-trace.txt`에서 같은 PID의 `sched_wakeup`과, `next_pid`가 그 PID인 다음 `sched_switch`를 짝짓습니다. 먼저 머리말의 `entries-in-buffer/entries-written`을 봅니다. 앞의 수가 더 작으면 버퍼가 넘쳐 기록이 사라진 것이라 짝이 맞지 않을 수 있습니다. 중간에 실패하면 instance가 남으니 `rmdir /sys/kernel/tracing/instances/rtos-latency`로 지웁니다. 이 스크립트는 Linux v6.12 문서를 보고 썼고 문법만 검사했으며 Linux에서 실행하지는 않았습니다.

## 무엇으로 잴지 고르기

도구보다 질문을 먼저 정합니다. 같은 "지연"이라도 질문에 따라 신호를 보내는 방식까지 달라집니다.

| 알고 싶은 것 | 방법 | 함께 적을 것 |
|---|---|---|
| 제품이 얼마나 늦게 답하나 | 신호와 TASK 핀, 또는 입력 캡처. 제품과 같은 간격으로 보냄 | 보낸 수와 처리한 수, 부하 |
| 늦은 곳이 ISR 앞인가 뒤인가 | 핀 두 개, 또는 `worst_before_isr` | 가장 늦은 한 번의 A, B, C |
| 깨우는 데만 얼마나 드나 | 한 번에 하나씩 보내고 답을 기다림 | "응답 시간이 아님" |
| critical section 하나가 얼마나 긴가 | `CYCCNT`로 앞뒤를 읽음 | 읽는 비용을 뺐는지 |
| C에서 누가 CPU를 쓰고 있었나 | 전환 기록([2-11](/blog/embedded/rtos/practical-internals/part2-11-tracing-observability)) | 기록이 넘쳤는지 |

어떤 방법으로 재든 최댓값은 **이번에 본 가장 늦은 값**입니다. 목표를 넘었다면 문제가 있다는 증거가 되지만, 넘지 않았다고 해서 앞으로도 넘지 않는다는 뜻은 아닙니다. 가장 긴 critical section과 가장 나쁜 겹침을 일부러 만들어 재고, 그 값을 계산한 상한과 맞춰 봅니다([1-10](/blog/embedded/rtos/practical-internals/part1-10-realtime-analysis)).

## 정리

- 코드의 시계는 ISR이 시작해야 돕니다. 신호부터 재려면 로직 분석기나 타이머의 입력 캡처가 필요합니다.
- 가장 늦은 한 번을 골라 그 안에서 A, B, C를 읽습니다. FreeRTOS에서 critical section은 A를, 스케줄러 정지는 C를 늘립니다.
- 시험 신호의 간격을 흔들고, 보낸 수와 처리한 수를 비교합니다.
- 답을 기다렸다 보내는 시험은 깨우는 시간을 재는 방법이지 제품의 응답 시간을 재는 방법이 아닙니다.
- Linux 도구도 시작점이 서로 다르므로 숫자끼리 바로 비교하지 않습니다.

C가 길다는 것까지 알았다면 그 시간에 누가 CPU를 쓰고 있었는지가 남습니다. [2-11](/blog/embedded/rtos/practical-internals/part2-11-tracing-observability)에서 task 전환을 기록해 찾습니다.

## 근거 자료

- [FreeRTOS V11.2.0 `tasks.c`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c): 스케줄러가 멈춘 동안 깨어난 task의 처리(L5441-L5446), 미뤄진 전환(L5113-L5118).
- RM0090 Rev 23(STM32F405/407 등), §18.3.5 Input capture mode: `CCRx`에 카운터가 복사되는 시점, `CCxOF`, 데이터를 먼저 읽고 플래그를 보는 순서.
- Armv7-M Architecture Reference Manual(DDI 0403E.b), C1.8: `CYCCNT`, `NOCYCCNT`, `CYCCNTENA`. 비트 이름은 CMSIS `core_cm4.h`를 따랐습니다.
- [Linux v6.12 `ftrace.rst`](https://github.com/torvalds/linux/blob/v6.12/Documentation/trace/ftrace.rst): instance, 버퍼에서 사라진 기록의 수, `irqsoff`, `wakeup_rt`. [`events.rst`](https://github.com/torvalds/linux/blob/v6.12/Documentation/trace/events.rst): 이벤트를 켜는 파일.
- [rt-tests v2.6 `cyclictest.c`](https://git.kernel.org/pub/scm/utils/rt-tests/rt-tests.git/tree/src/cyclictest/cyclictest.c?h=v2.6): 지연 계산과 지나간 주기를 건너뛰는 부분.
- 모형은 Apple clang 21.0.0에서, 보드용 코드 세 개는 `arm-none-eabi-gcc` 16.2.0과 FreeRTOS V11.2.0 `ARM_CM4F` 헤더로 컴파일했습니다.

## 관련 항목

- [2-09: Tickless 모드 구현](/blog/embedded/rtos/practical-internals/part2-09-tickless): 잠에서 깨어나는 시간이 A에 더해지는 경우.
- [2-08: RTOS Tick과 타이머](/blog/embedded/rtos/practical-internals/part2-08-tick-timer): 신호가 아니라 시간으로 깨우는 task의 지연.
- [Performance Engineering 3-05: Interrupt Latency 분석](/blog/embedded/performance-engineering/part3-05-interrupt-latency): 아무것도 막지 않아도 남는 A의 최소 시간.
- [Modern Recipes 6-03: RTOS Scheduler 동작 분석](/blog/embedded/modern-recipes/part6-03-scheduler-internals): C가 길 때 원인을 고르는 순서와 histogram 코드.
