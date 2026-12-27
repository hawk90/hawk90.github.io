---
title: "Bare-metal 프로파일링 — GPIO·DWT·SysTick·ITM 활용"
slug: "embedded/performance-engineering/part5-07-baremetal-profiling"
date: 2026-04-27T09:06:00
description: "1 ms 제어 루프가 가끔 넘칠 때, GPIO 핀으로 늦은 tick을 확인하고 DWT cycle counter로 구간과 인터럽트의 시간을 나눠 원인을 찾습니다. SysTick·ITM으로 바꿀 때도 다룹니다."
series: "Embedded Performance Engineering"
seriesOrder: 46
tags: [bare-metal, dwt, gpio, cycle-counter, itm, systick]
topics: ["embedded"]
---

## 한 줄 요약

> **핀은 정말 늦었는지를, 코어 안의 카운터는 어디서 늦었는지를 알려 줍니다.** 구간을 잴 때는 그사이에 끼어든 인터럽트의 시간을 따로 셉니다. 그러지 않으면 가만히 있던 함수가 범인으로 보입니다.

## 어떤 문제를 푸는가

모터 제어 보드에서 타이머 인터럽트가 1 ms마다 `control_tick()`을 부릅니다. 센서를 읽고, 필터를 돌리고, 출력을 계산합니다. 보통 610 µs면 끝나는데 가끔 1 ms를 넘겨 다음 tick이 밀립니다. **세 단계 가운데 어디서 시간을 더 썼을까요?**

운영체제가 없으니 `perf`도 없습니다. [5-06](/blog/embedded/performance-engineering/part5-06-arm-ds-lauterbach)의 trace 장비도 없다고 하겠습니다. 가장 먼저 떠오르는 `printf`는 여기서 쓸 수 없습니다. 115200 baud UART는 글자 하나에 10 bit를 보내므로 `"start\n"` 여섯 글자에 약 0.52 ms가 듭니다. 재려는 tick과 맞먹는 시간입니다.

남은 도구는 GPIO 핀과 코어 안의 카운터입니다. 핀은 결승선에서 누르는 초시계이고, 카운터는 선수가 손목에 찬 시계입니다. 결승선에서는 전체 기록이 정확하고, 손목시계로는 구간마다 기록을 남길 수 있습니다.

예로 쓰는 칩은 168 MHz로 도는 STM32F407(Cortex-M4)입니다. 보드에서 잰 값은 없습니다. 610 µs 같은 시간은 설명을 위해 정한 값이고, 코드는 컴파일한 뒤 계산 부분을 PC에서 확인했습니다.

## 핀으로 정말 늦었는지 봅니다

Tick이 시작할 때 핀을 올리고 끝날 때 내립니다. 의심 가는 인터럽트가 있으면 그 ISR(Interrupt Service Routine)에도 핀을 하나 더 씁니다.

```c
#define PIN_HIGH(n) (GPIOA->BSRR = 1u << (n))
#define PIN_LOW(n)  (GPIOA->BSRR = 1u << ((n) + 16))

void TIM3_IRQHandler(void)
{
    PIN_HIGH(5);
    TIM3->SR = ~TIM_SR_UIF;
    control_tick();
    PIN_LOW(5);
}
```

`BSRR`은 1을 쓴 핀만 바꾸는 레지스터입니다. 아래 16 bit는 핀을 올리고 위 16 bit는 내립니다. 읽고 고쳐 쓰는 과정이 없어서, 중간에 인터럽트가 다른 핀을 바꿔도 덮어쓰지 않습니다(ST 참조 매뉴얼 RM0090 8장). 핀 하나를 바꾸는 데 `str` 명령 하나면 됩니다.

오실로스코프나 로직 분석기에서 폭이 1 ms를 넘는 펄스에만 trigger를 겁니다. 그러면 가끔 나오는 늦은 tick만 화면에 잡힙니다.

![보통 tick과 늦은 tick의 시간표. 보통 tick은 read, filter, control로 610 µs에 끝남. 늦은 tick은 filter 도중에 UART ISR이 480 µs 끼어들어 1090 µs가 되고 다음 tick을 넘김. filter 앞뒤만 재면 790 µs로 보임](/images/blog/perf-eng/diagrams/part5-07-late-tick-pins.svg)

그림의 PA6은 UART ISR의 처음과 끝에 `PIN_HIGH(6)`과 `PIN_LOW(6)`을 넣은 것입니다. 핀 두 개만으로도 늦은 tick에 UART 인터럽트가 겹쳤다는 사실이 보입니다. 하지만 이것은 UART를 의심했을 때의 이야기입니다. 의심할 곳을 모르면 단계와 인터럽트마다 핀을 써야 하고, 핀은 금방 모자랍니다. 그때 코어 안의 카운터로 넘어갑니다.

핀으로만 잴 수 있는 구간도 있습니다. 바깥에서 들어오는 신호를 다른 채널에 함께 걸면 신호가 온 때부터 ISR이 시작될 때까지가 보입니다. 카운터를 읽는 코드는 ISR이 시작된 뒤에야 실행되므로 그 앞은 재지 못합니다.

## 카운터로 구간과 인터럽트를 나눠 셉니다

Cortex-M3·M4·M7에는 DWT(Data Watchpoint and Trace)라는 디버그 회로가 있고, 그 안의 `CYCCNT`가 코어 클록마다 1씩 오릅니다. 두 번 읽어 빼면 그 사이의 cycle 수입니다. 기본 사용법은 [1-03](/blog/embedded/performance-engineering/part1-03-measurement)에 있습니다.

그림의 `filter()`를 이 방법으로 재면 790 µs가 나옵니다. 실제로 필터가 쓴 시간은 보통 때와 같은 310 µs입니다. 앞뒤만 재서는 **함수가 느려진 것인지 다른 일이 끼어든 것인지 구분할 수 없습니다.**

그래서 숫자를 둘로 나눕니다. ISR은 끝날 때마다 자기가 쓴 시간을 `isr_total`에 더합니다. 구간은 시작과 끝에서 `CYCCNT`와 `isr_total`을 함께 읽습니다. 구간 전체에서 그사이 늘어난 `isr_total`을 빼면 함수가 직접 쓴 시간이 남습니다.

```c title="prof.h"
#pragma once
#include <stdint.h>
#include "port.h"                /* cycles(), irq_save(), irq_restore() */

enum { READ, FILTER, CONTROL, NSECT };

struct stamp { uint32_t cyc, isr; };
struct tick  { uint32_t wall, own[NSECT], isr[NSECT]; };   /* all in cycles */

extern volatile uint32_t isr_total;                /* defined once, in app.c */
extern struct tick cur, longest, shortest;

static inline struct stamp stamp_now(void)
{
    uint32_t m = irq_save();                       /* no ISR between the two reads */
    struct stamp s = { cycles(), isr_total };
    irq_restore(m);
    return s;
}

static inline struct stamp sect_end(int id, struct stamp a)
{
    struct stamp b = stamp_now();
    cur.isr[id] = b.isr - a.isr;
    cur.own[id] = (b.cyc - a.cyc) - cur.isr[id];
    return b;                                      /* the next section starts here */
}

static inline void tick_end(struct stamp a, struct stamp b)
{
    cur.wall = b.cyc - a.cyc;
    if (cur.wall > longest.wall)  longest  = cur;
    if (cur.wall < shortest.wall) shortest = cur;
}

static inline void isr_end(struct stamp a)         /* last statement of an ISR */
{
    uint32_t m = irq_save();
    isr_total = a.isr + (cycles() - a.cyc);        /* a nested ISR is counted once */
    irq_restore(m);
}
```

짚을 곳이 넷 있습니다.

- **두 값을 한순간에 읽습니다.** `cycles()`와 `isr_total` 사이에 인터럽트가 들어오면 한쪽 값에만 ISR의 시간이 들어갑니다. 그래서 읽는 동안만 인터럽트를 막습니다.
- **구간 사이에 틈을 두지 않습니다.** `sect_end()`가 돌려준 시각에서 다음 구간이 바로 시작합니다. 구간마다 시작 시각을 새로 읽으면, 두 읽기 사이에 끼어든 ISR은 어느 구간에도 들어가지 않습니다.
- **ISR이 겹쳐도 한 번만 셉니다.** 안쪽 ISR의 시간은 바깥쪽 ISR의 시간에 이미 들어 있습니다. `isr_end()`는 더하지 않고 `시작할 때의 값 + 내가 쓴 시간`으로 고쳐 씁니다.
- **가장 긴 tick과 가장 짧은 tick을 통째로 남깁니다.** 구간마다 최댓값만 모으면 서로 다른 tick의 값이 섞여, 있지도 않은 tick이 만들어집니다.

쓰는 쪽은 다음과 같습니다. 타이머 인터럽트를 켜기 전에 `main()`에서 `cycles_init()`을 한 번 부르고, `false`가 돌아오면 재지 않습니다. 이 함수는 [아래](#카운터가-정말-도는가)에 있습니다.

```c title="app.c"
#include "prof.h"

volatile uint32_t isr_total;                       /* time spent in marked ISRs */
struct tick cur, longest, shortest = { .wall = UINT32_MAX };

void control_tick(void)                            /* timer ISR, every 1 ms */
{
    struct stamp tick = stamp_now(), t = tick;
    read_sensors();   t = sect_end(READ, t);
    filter();         t = sect_end(FILTER, t);
    control();        t = sect_end(CONTROL, t);
    tick_end(tick, t);
}

void uart_isr(void)                                /* higher priority than the tick */
{
    struct stamp t = stamp_now();
    receive_and_parse();
    isr_end(t);
}
```

UART의 우선순위가 tick보다 높아서 tick 도중에 끼어듭니다. 다른 ISR도 같은 방법으로 앞뒤를 감쌉니다.

ISR이 다른 파일에 있어도 `isr_total`은 하나여야 합니다. 그래서 헤더에는 `extern` 선언만 두고 변수는 `app.c`에서 한 번 만듭니다. 헤더에 `static`으로 두면 파일마다 따로 생겨서, 다른 파일의 ISR이 쓴 시간이 `isr`이 아니라 `own`에 들어갑니다.

### 결과를 읽습니다

답을 아는 시간표로 먼저 확인했습니다. PC에서 시간을 변수로 흉내 내고, 50번에 한 번 문제가 생기는 tick을 1,000번 돌렸습니다. A는 UART ISR이 480 µs를 쓴 경우, B는 `filter()`가 스스로 480 µs를 더 쓴 경우입니다. 32 bit 카운터가 한 바퀴 넘어가는 순간도 넣었습니다.

```text
A: a 480 us ISR in one tick out of 50
                shortest tick       longest tick
[us]        own    isr           own    isr
read        120      0           120      0
filter      310      0           310    480
control     180      0           180      0
wall        610                 1090

B: filter() itself takes 480 us longer in one tick out of 50
                shortest tick       longest tick
[us]        own    isr           own    isr
read        120      0           120      0
filter      310      0           790      0
control     180      0           180      0
wall        610                 1090
```

`filter()` 앞뒤만 쟀다면 두 경우 모두 790 µs입니다. 나눠 세자 A는 `isr`이, B는 `own`이 늘었습니다. 고칠 곳이 서로 다릅니다.

구간이 서로 맞닿아 있으므로 한 tick의 `own`과 `isr`을 모두 더하면 언제나 `wall`이 됩니다. 구간을 더 나눈 뒤 이 합이 맞지 않으면 `t`를 이어받지 않은 곳이 있습니다.

실제 보드에서도 두 tick을 나란히 놓고 **늘어난 칸**을 찾습니다.

| 가장 긴 tick에서 늘어난 것 | 뜻 | 다음에 할 일 |
|---|---|---|
| 한 구간의 `isr` | 그때 ISR이 끼어듦 | ISR마다 값을 따로 모아 누구인지 찾고, 긴 일을 ISR 밖으로 옮김 |
| 한 구간의 `own` | 일을 더 했거나, 같은 일이 느려졌거나, 감싸지 않은 ISR이 있음 | 반복 횟수도 함께 저장해 가름 |
| 늘어난 것이 없는데 핀의 폭은 늘어남 | 코어 클록이 느려짐. 드물게는 핀과 `control_tick()` 사이에 ISR이 끼어듦 | 클록 설정과 절전 전환을 봄 |
| 핀의 폭도 그대로인데 늦음 | tick이 늦게 시작함 | [3-05](/blog/embedded/performance-engineering/part3-05-interrupt-latency)의 순서로 봄 |

둘째 줄에서 반복 횟수가 늘었다면 입력에 따라 일이 많아진 것입니다. 횟수가 같은데 cycle만 늘었다면 flash나 버스를 기다렸을 수 있습니다([3-02](/blog/embedded/performance-engineering/part3-02-bus-contention)). 셋째 줄은 핀과 카운터를 함께 써야만 보입니다. `CYCCNT`는 시간이 아니라 cycle을 세므로, 클록이 반으로 떨어져도 같은 일에는 비슷한 값이 나옵니다.

이 예의 원인이 A라면 UART ISR에서 할 일을 줄입니다. 받은 byte를 버퍼에 넣기만 하고 해석은 메인 루프로 옮깁니다. Tick이 610 µs를 쓰면 1 ms마다 390 µs가 남으니, 480 µs짜리 해석은 두 번에 나뉘어 끝납니다. UART의 우선순위를 tick보다 낮추는 방법도 있지만, tick이 도는 610 µs 동안 들어온 byte를 담을 곳이 있어야 합니다. 어느 쪽이든 고친 뒤 같은 조건으로 다시 재서 `longest`가 줄었는지 봅니다. 이 값은 시험하는 동안 본 최댓값이고, 앞으로도 넘지 않는다는 보장은 아닙니다.

`longest`와 `shortest`는 메인 루프에서 인터럽트를 잠깐 막고 복사한 뒤 UART로 보냅니다. 값은 cycle이므로 코어 클록이 168 MHz라면 168로 나눠야 µs가 됩니다. 캐시가 있는 Cortex-M7 같은 코어에서는 캐시가 빈 첫 tick이 가장 길게 나올 수 있습니다. 몇 tick이 지난 뒤 `longest.wall`을 0으로 지우고 다시 모읍니다. 지울 때도 인터럽트를 막습니다. 출력은 재는 구간 밖에서 하므로 느려도 됩니다. 모터가 도는 보드를 디버거로 멈춰서 읽지는 않습니다.

## 숫자를 믿기 전에 확인합니다

### 카운터가 정말 도는가

보드에 맞추는 부분은 `port.h`에 모았습니다.

```c title="port.h"
#pragma once
#include <stdbool.h>
#include "stm32f407xx.h"

static inline uint32_t cycles(void)          { return DWT->CYCCNT; }
static inline void irq_restore(uint32_t m)   { __set_PRIMASK(m); }
static inline uint32_t irq_save(void)
{
    uint32_t m = __get_PRIMASK();
    __disable_irq();
    return m;
}

static inline bool cycles_init(void)
{
    CoreDebug->DEMCR |= CoreDebug_DEMCR_TRCENA_Msk;
    if (DWT->CTRL & DWT_CTRL_NOCYCCNT_Msk) return false;
    DWT->CYCCNT = 0;
    DWT->CTRL |= DWT_CTRL_CYCCNTENA_Msk;
    uint32_t a = DWT->CYCCNT;
    __NOP(); __NOP();
    return DWT->CYCCNT != a;                 /* false: it does not really count */
}
```

`CYCCNT`는 칩에 꼭 있어야 하는 기능이 아닙니다. 없으면 `NOCYCCNT` 비트가 1입니다(ARMv7-M 매뉴얼 DDI 0403E.e C1.8.3절). 그런데 이 비트만 보면 속을 수 있습니다. [1-03](/blog/embedded/performance-engineering/part1-03-measurement)에서 본 QEMU는 `NOCYCCNT`가 0인데도 카운터가 늘 0입니다. 그래서 켠 다음 두 번 읽어 값이 달라지는지까지 봅니다.

Cortex-M7에서 `false`가 나오면 잠금을 의심합니다. CMSIS의 `core_cm7.h`에는 DWT의 잠금을 푸는 레지스터 `LAR`가 있습니다. `TRCENA`는 `cycles_init()`이 이미 켰으므로 `DWT->LAR = 0xC5ACCE55;`를 넣고 `cycles_init()`을 한 번 더 부릅니다.

### 재려는 일이 두 읽기 사이에 있는가

짧은 계산을 재면 컴파일러가 그 계산을 밖으로 옮기기도 합니다.

```c
extern volatile uint32_t took;

uint32_t avg(uint32_t sum, uint32_t n)
{
    uint32_t t0 = cycles();
    uint32_t q = sum / n;
    uint32_t t1 = cycles();
    took = t1 - t0;
    return q;
}
```

`arm-none-eabi-gcc` 16.2.0에서 `-mcpu=cortex-m4 -O2`로 컴파일하면 나눗셈이 첫 읽기보다 앞에 놓입니다. `[r3, #4]`가 `CYCCNT`입니다.

```text
   2:	udiv	r0, r0, r1
   6:	ldr	r2, [r3, #4]
   8:	ldr	r3, [r3, #4]
```

`CYCCNT`를 연달아 두 번 읽었으니 나눗셈은 재지 못했습니다. 주변 코드가 달라지면 순서도 달라질 수 있습니다. `volatile`은 카운터를 읽는 순서만 지켜 줄 뿐, 보통 변수의 계산까지 붙잡지 않습니다. 함수로 빼고 `noinline`을 붙여도 `-Os`에서는 호출이 통째로 앞으로 나왔습니다. GCC가 그 함수의 내용을 들여다보고, 순서를 바꿔도 결과가 같다고 판단했기 때문입니다. 재려는 함수를 **다른 파일에 두면** 막을 수 있습니다. LTO(링크할 때 파일을 넘나드는 최적화)를 켰거나 같은 파일에 둬야 한다면 GCC의 `noipa` 속성을 붙입니다. 어느 쪽이든 `objdump -d`로 두 `ldr` 사이에 재려는 코드가 있는지 봅니다.

### 재는 데 드는 시간은 얼마인가

아무 일도 하지 않는 구간을 하나 만들어 재면 재는 비용이 나옵니다. 수백 µs짜리 구간에서는 무시해도 되지만, 수십 cycle짜리 함수를 잴 때는 꼭 뺍니다.

ISR 쪽에도 못 재는 부분이 있습니다. 인터럽트가 들어올 때 레지스터를 스택에 쌓는 시간과 돌아갈 때의 시간은 ISR의 첫 줄과 마지막 줄 바깥입니다. 이 시간은 구간의 `own`에 섞입니다. 짧은 ISR이 아주 많이 들어온다면 그 횟수도 셉니다.

두 가지를 더 조심합니다. 168 MHz에서 `CYCCNT`는 약 25.6초마다 한 바퀴 돕니다. 그보다 짧은 구간은 넘어가도 뺄셈이 맞습니다. 디버거로 코어를 세운 동안에는 카운터도 멈추므로, breakpoint를 지난 값은 버립니다.

## CYCCNT가 없으면 타이머로 바꿉니다

Cortex-M0와 M0+에는 `CYCCNT`가 없습니다. 이때는 `port.h`의 `cycles()`를 바꾸고, `cycles_init()`은 그 타이머를 켜는 코드로 바꿉니다. M0 계열의 CMSIS 헤더에는 `DWT`가 없어서 그대로 두면 컴파일되지 않습니다. 멈추지 않고 도는 32 bit 타이머가 가장 간단합니다.

```c
static inline uint32_t cycles(void) { return TIM2->CNT; }   /* 32-bit, never reloaded early */
```

`TIM2`의 자동 재장전 값(`ARR`)을 `0xFFFFFFFF`로 두어야 뺄셈이 맞습니다. 단위는 코어 cycle이 아니라 타이머의 클록입니다.

SysTick은 조심해서 씁니다. 24 bit이고 거꾸로 세는 데다, 1 ms tick을 만들려고 이미 쓰고 있을 때가 많습니다. 그러면 1 ms마다 처음 값으로 돌아가므로 1,090 µs짜리 구간은 90 µs로 보입니다. 이 글의 문제에는 맞지 않습니다. 한 주기보다 짧은 구간만 잰다면 1-03의 `systick_elapsed()`를 씁니다. 그 함수는 재장전 값이 최대(`0xFFFFFF`)일 때만 맞습니다. SysTick을 1 ms tick으로 이미 쓰고 있다면 재장전 값을 넣어 계산합니다.

```c
/* SysTick counts down. Valid only if less than one period has passed. */
uint32_t systick_diff(uint32_t start, uint32_t end, uint32_t reload)
{
    return start >= end ? start - end : start + reload + 1u - end;
}
```

재장전 값이 999일 때 5에서 읽기 시작해 990에서 끝났다면 15클록이 지난 것입니다. 0까지 다섯 번, 999로 돌아가는 데 한 번, 990까지 아홉 번입니다.

네 방법을 나란히 놓으면 다음과 같습니다.

| 방법 | 가장 작은 눈금 | 한 바퀴 | 쓸 수 없는 곳 |
|---|---|---|---|
| 핀 | 장비의 표본 간격(초당 1억 번이면 10 ns) | 없음 | 남는 핀이 없는 보드 |
| `CYCCNT` | 1 cycle(168 MHz에서 약 6 ns) | 168 MHz에서 약 25.6초 | M0, M0+ |
| 32 bit 타이머 | 타이머의 1클록 | 2³²클록 | 32 bit 타이머가 없는 칩 |
| SysTick | 1클록 | 재장전 값 + 1클록. 최대인 2²⁴클록이면 168 MHz에서 약 0.1초 | 한 주기보다 긴 구간 |

핀은 어떤 코어에서도 쓸 수 있습니다. 카운터를 만들기 번거로우면 핀 두 개로 먼저 좁히는 편이 빠릅니다.

## 어디를 감쌀지 모르겠다면

**어느 함수가 시간을 많이 쓰는지부터 모를 때.** 디버거가 실행 중인 주소를 계속 읽어 오게 합니다. DWT에는 최근에 실행한 주소를 보여 주는 `PCSR` 레지스터가 있고(없는 칩도 있습니다), OpenOCD의 `profile` 명령이 이것을 읽어 gprof 형식으로 저장합니다. 펌웨어는 고치지 않습니다.

```bash
openocd -f board/stm32f4discovery.cfg -c "init" -c "profile 10 gmon.out" -c "shutdown"
arm-none-eabi-gprof -b -p firmware.elf gmon.out
```

`Starting Cortex-M profiling. Sampling DWT_PCSR`가 나오는지 확인합니다. 처음에는 **모터를 떼고** 실행합니다. `PCSR sampling not supported`가 나오면 OpenOCD가 코어를 멈췄다 돌리기를 되풀이하는 것이므로, 그 보드에서는 모터를 연결한 채 쓰지 않습니다. 이 방법은 평소에 무거운 함수를 찾습니다. 50번에 한 번 있는 늦은 tick은 평균에 묻힙니다.

**보드를 멈출 수 없고 UART도 바쁠 때.** ITM(Instrumentation Trace Macrocell)은 레지스터에 쓴 값을 SWO(Serial Wire Output) 핀 하나로 내보냅니다. 늦은 tick마다 `wall`과 `isr`을 보내기 좋습니다. 다만 CMSIS의 `ITM_SendChar()`는 자리가 날 때까지 끝없이 기다립니다. 재려고 넣은 코드가 tick을 늦출 수 있으니, 자리가 없으면 버리는 함수를 씁니다. 코드는 [Embedded Debugging 6장](/blog/tools/debugging/embedded/chapter06-trace)에 있습니다. M0와 M0+에는 ITM이 없습니다.

**RTOS 태스크의 순서가 궁금할 때.** SEGGER SystemView가 태스크와 ISR을 시간축에 그려 줍니다. [설명서](https://www.segger.com/downloads/jlink/UM08027)(UM08027, 4.12)는 이벤트 하나에 1 µs가 안 걸린다고 적습니다(200 MHz Cortex-M4 기준). M0 계열에서는 시각을 만드는 함수를 직접 넣어야 합니다. 도구를 고르는 기준은 [Practical RTOS Internals 2-11](/blog/embedded/rtos/practical-internals/part2-11-tracing-observability)에 있습니다.

**`own`이 늘었는데 까닭을 모르겠을 때.** 실행한 명령의 순서를 봐야 합니다. [5-06](/blog/embedded/performance-engineering/part5-06-arm-ds-lauterbach)의 trace가 필요한 때입니다. 이제는 어느 구간인지 알고 있으니, 그 구간이 길었던 순간에만 기록을 멈추면 됩니다.

## 정리

- 늦었는지는 핀으로, 어디서 늦었는지는 카운터로 봅니다. 두 값이 어긋나면 클록을 의심합니다.
- 구간의 시간에서 ISR의 시간을 나눕니다. 앞뒤만 재면 끼어든 ISR의 시간이 엉뚱한 함수에 붙습니다.
- 평균 대신 가장 긴 tick 하나를 통째로 남겨 가장 짧은 tick과 견줍니다.
- 처음 쓰는 칩에서는 카운터가 도는지, 재려는 코드가 두 읽기 사이에 있는지부터 확인합니다.

다음 글은 GPU가 있는 보드로 넘어갑니다. Nsight Systems로 GPU가 쉬는 동안 CPU가 무엇을 했는지 셉니다. 구간에 이름을 붙이고 끼어든 시간을 나누는 생각은 그대로입니다.

## 관련 항목

- [1-03: 성능 측정의 기본](/blog/embedded/performance-engineering/part1-03-measurement) — `CYCCNT`와 SysTick의 기본 사용법
- [3-06: Interrupt Storm](/blog/embedded/performance-engineering/part3-06-interrupt-storm) — ISR이 너무 자주 들어올 때 줄이는 세 가지 방법
- [5-06: ARM DS·Lauterbach](/blog/embedded/performance-engineering/part5-06-arm-ds-lauterbach) — 실행한 명령의 순서까지 봐야 할 때
- [5-08: Nsight Systems](/blog/embedded/performance-engineering/part5-08-nsight) — GPU가 있는 보드에서 같은 질문에 답하는 법

## 참고 자료

- [Armv7-M Architecture Reference Manual](https://developer.arm.com/documentation/ddi0403/ee/) DDI 0403E.e — C1.8.3절(`CYCCNT`), C1.8.5절(`PCSR`), C1.7.3절(ITM)
- [RM0090](https://www.st.com/resource/en/reference_manual/dm00031020.pdf) Rev 23 — 8장(`BSRR`), 18장(32 bit `TIM2`)
- [CMSIS 5.9.0 `core_cm4.h`](https://github.com/ARM-software/CMSIS_5/blob/5.9.0/CMSIS/Core/Include/core_cm4.h), [`core_cm7.h`](https://github.com/ARM-software/CMSIS_5/blob/5.9.0/CMSIS/Core/Include/core_cm7.h)
- [OpenOCD `cortex_m.c`](https://github.com/openocd-org/openocd/blob/8f919a9/src/target/cortex_m.c#L2370) — `cortex_m_profiling()`
