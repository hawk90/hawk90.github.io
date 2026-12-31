---
title: "성능 측정의 기본 — Wall-Clock·CPU Cycle·Instruction Count"
slug: "embedded/performance-engineering/part1-03-measurement"
date: 2026-04-23T09:03:00
description: "18 ns짜리 함수를 재면 0 ns나 42 ns가 나오는 이유를 보고, 묶어서 재고 빈 구간을 빼서 바로잡습니다. 경과 시간, CPU 시간, cycle, 명령 수 가운데 무엇을 볼지, 보드와 Linux에서 어느 시계를 쓸지 고릅니다."
series: "Embedded Performance Engineering"
seriesOrder: 3
tags: [measurement, dwt, pmu, clock-gettime, gpio]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **재기 전에 시계부터 잽니다.** 시계의 눈금이 얼마나 굵은지, 읽는 데 얼마가 드는지, 기다린 시간까지 세는지를 알아야 숫자를 읽을 수 있습니다.

## 어떤 문제를 푸는가

패킷마다 부르는 짧은 해시 함수를 16단계에서 12단계로 줄였습니다. 정말 빨라졌는지 보려고 함수 앞뒤에서 시계를 읽고 뺐습니다. 고치기 전에도 후에도 0 ns 아니면 42 ns입니다. 고친 것이 소용없었을까요?

함수가 아니라 **시계**의 문제입니다. 초침만 있는 시계로 눈 깜박임을 잰 셈입니다. 이 글은 이 함수를 제대로 재는 방법부터 봅니다. 그다음 "느리다"는 말이 뜻하는 여러 시간을 나누고, 보드와 Linux에서 쓸 시계를 고릅니다. 재고 나서 무엇을 고칠지는 [1-01](/blog/embedded/performance-engineering/part1-01-methodology)에서, 잰 값이 흔들릴 때 어떻게 읽을지는 [1-04](/blog/embedded/performance-engineering/part1-04-statistics)에서 다룹니다.

## 시계의 눈금이 답을 정합니다

Mac(Apple M2 Pro)과 그 위의 Linux 가상 머신에서 시각을 만드는 카운터는 24 MHz입니다. 값이 약 41.7 ns마다 한 번씩만 바뀝니다([1-02](/blog/embedded/performance-engineering/part1-02-metrics#측정--time-source)). 0과 42 ns는 이 카운터의 눈금에서 나온 값입니다. 소수점 아래를 버리면 41 ns로도 보이고, 카운터의 주파수가 다르면 다른 숫자가 나옵니다. 함수가 `clock_gettime()`으로 나노초를 돌려준다고 1 ns까지 재는 것은 아닙니다.

![41.7 ns마다 눈금이 있는 시간축. 18 ns짜리 일이 두 눈금 사이에 들어가면 0 ns로, 눈금 하나에 걸치면 42 ns로 읽힌다](/images/blog/perf-eng/diagrams/part1-03-clock-grain.svg)

걸리는 시간을 미리 정해 두고 이 시계가 무엇을 보고하는지 계산해 봅니다. 고치기 전은 18.3 ns, 고친 뒤는 13.7 ns라고 하겠습니다. 실제로 잰 값이 아니라 눈금의 영향만 보는 모델입니다.

```python title="grain.py"
# grain.py - what a 24 MHz clock reports for work of a known length
import random
from collections import Counter

TICK = 1000 / 24                                 # ns between two values of the clock
random.seed(1)

def measure(length):                             # start anywhere between two ticks
    start = random.uniform(0, TICK)
    return int((start + length) / TICK) * TICK

for name, ns in ("before", 18.3), ("after", 13.7):
    once = Counter(round(measure(ns)) for _ in range(100000))
    batches = [measure(ns * 1000) / 1000 for _ in range(1000)]
    print(f"{name:6} true {ns} ns  one call: " +
          ", ".join(f"{v} ns {n / 1000:.0f}%" for v, n in sorted(once.items())) +
          f"  batch of 1000: {min(batches):.3f}-{max(batches):.3f} ns")
```

```text
$ python3 grain.py
before true 18.3 ns  one call: 0 ns 56%, 42 ns 44%  batch of 1000: 18.292-18.333 ns
after  true 13.7 ns  one call: 0 ns 67%, 42 ns 33%  batch of 1000: 13.667-13.708 ns
```

한 번씩 재면(`one call`) 두 버전 모두 0 아니면 42 ns입니다. 25%나 빨라졌는데 한 번 재서는 알 수 없습니다. 1,000번을 묶어 재면(`batch`) 두 값이 뚜렷이 갈립니다. 눈금 하나의 오차 41.7 ns를 1,000으로 나누면 호출마다 약 0.04 ns이기 때문입니다.

10만 번 따로 재서 평균을 내도 되지 않을까요? 이 모델에서는 됩니다. 실제 코드에서는 시계를 읽는 데도 시간이 들고, 그 일이 재려는 일과 겹쳐 실행됩니다. 구간이 짧을수록 평균에 이 영향이 크게 섞입니다. 그래서 묶어서 잽니다.

### 묶어서 재는 코드

<details>
<summary>short.c: 한 번씩 잰 값과 묶어 잰 값을 함께 출력</summary>

```c title="short.c"
#include <stdint.h>
#include <stdio.h>
#include <time.h>
#define CALLS 10000
#define ROUNDS 2000
#ifndef STEPS
#define STEPS 16                                   /* how much work() does */
#endif

static uint64_t now(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC_RAW, &t);
    return (uint64_t)t.tv_sec * 1000000000u + (uint64_t)t.tv_nsec;
}
__attribute__((noinline)) static uint32_t work(uint32_t x) {
    for (int k = 0; k < STEPS; k++) x = (x ^ x >> 3) * 31;   /* each step needs the one before */
    return x;
}
__attribute__((noinline)) static uint32_t empty(uint32_t x) { __asm__ volatile(""); return x; }

static double batch(uint32_t (*f)(uint32_t)) {     /* fastest of many rounds, ns per call */
    uint64_t best = UINT64_MAX;
    static volatile uint32_t sink;
    for (int r = 0; r < ROUNDS; r++) {
        uint64_t t0 = now();
        uint32_t x = sink;                         /* volatile: not before the first now() */
        for (int i = 0; i < CALLS; i++) x = f(x);
        sink = x;                                  /* volatile: not after the second now() */
        uint64_t t1 = now();
        if (t1 - t0 < best) best = t1 - t0;
    }
    return (double)best / CALLS;
}

int main(void) {
    static uint32_t seen[200];
    volatile uint32_t sink = 1;
    for (int i = 0; i < 1000000; i++) {            /* one call between two reads */
        uint64_t t0 = now();
        sink = work(sink);
        uint64_t d = now() - t0;
        if (d < 200) seen[d]++;
    }
    printf("one call:");
    for (int d = 0; d < 200; d++) if (seen[d] > 10000) printf("  %d ns %.0f%%", d, seen[d] / 1e4);
    double w = batch(work), e = batch(empty);
    printf("\nbatch: %.2f ns, empty %.2f ns, difference %.2f ns\n", w, e, w - e);
}
```

</details>

```bash
cc -O2 short.c -o before && ./before
cc -O2 -DSTEPS=12 short.c -o after && ./after      # less work per call
```

`one call`에는 내 시계의 눈금에 맞는 값만 몇 가지 나오고, `batch` 줄에서 두 버전이 갈립니다. `one call`의 비율은 앞의 모델과 다릅니다. 실제 구간에는 모델이 뺀 시계 읽는 시간의 일부도 들어가고, 그 일이 재려는 일과 겹치기도 합니다. 같은 명령을 다섯 번 넘게 돌려, 두 버전의 차이가 같은 버전끼리의 흔들림보다 큰지 봅니다. 묶어 재는 부분에서 지킬 것이 셋 있습니다.

```c
uint64_t t0 = now();
uint32_t x = sink;                         /* volatile: not before the first now() */
for (int i = 0; i < CALLS; i++) x = f(x);
sink = x;                                  /* volatile: not after the second now() */
uint64_t t1 = now();
```

1. **눈금보다 훨씬 길게 잽니다.** 눈금의 1,000배쯤 되면 눈금 때문에 생기는 오차가 0.1% 안으로 들어옵니다.
2. **빈 구간을 뺍니다.** 반복문과 함수 호출에도 시간이 듭니다. 아무 일도 안 하는 `empty()`를 똑같이 불러 뺍니다. 겹쳐 실행되는 CPU에서는 이 뺄셈이 정확히 맞지 않으므로, 뺀 값이 재려는 값보다 훨씬 작을 때만 믿습니다.
3. **입력과 결과를 두 읽기 사이에 묶습니다.** 결과를 쓰지 않으면 컴파일러가 계산을 통째로 없앨 수 있고, 써도 구간 밖으로 옮길 수 있습니다. 그래서 `volatile` 변수에서 입력을 읽고 거기에 결과를 쓰는 일을 모두 두 `now()` 사이에 둡니다. 0에 가까운 값이 나오면 이것부터 의심합니다.

`short.c`는 여러 묶음 가운데 가장 빠른 값을 고릅니다. 다른 프로그램이 끼어든 묶음을 버리기 위해서입니다. 두 버전의 코드를 비교할 때는 좋지만, 실제로 얼마나 늦어질 수 있는지는 알려 주지 않습니다. 그리고 묶음은 호출이 바로바로 이어질 때의 값입니다. 가끔 한 번 부르는 함수라면 캐시가 비어 있어 더 걸릴 수 있습니다.

## 네 숫자는 서로 다른 질문에 답합니다

### 경과 시간과 CPU 시간

경과 시간(wall-clock time)은 벽시계로 잰 시간입니다. 기다린 시간도 들어갑니다. CPU 시간은 그 스레드가 실제로 CPU를 쓴 시간입니다. 같은 루프(10억 번 덧셈)를 돌리고, 같은 CPU에 무한 루프를 하나 더 띄워 비교했습니다. 앞의 Mac에서 도는 Debian arm64 가상 머신에서 `gcc -O2`로 빌드하고 `taskset -c 0`으로 CPU 0에 고정한 결과입니다. 이 표와 뒤의 시계 비용 표는 전에 잰 값이고, 잰 프로그램은 저장소에 남아 있지 않습니다.

| 조건 | 경과 시간(3회) | CPU 시간(3회) |
|---|---|---|
| 혼자 실행 | 0.316 / 0.324 / 0.330 s | 0.316 / 0.324 / 0.330 s |
| 같은 CPU에 무한 루프 하나 | 0.705 / 0.704 / 0.639 s | 0.353 / 0.352 / 0.319 s |

CPU를 나눠 쓰자 경과 시간은 두 배가 됐지만 CPU 시간은 거의 그대로입니다. 코드는 느려지지 않았고 응답만 늦어졌습니다. **둘을 함께 재면** 코드를 고칠지, 우선순위와 함께 도는 일을 고칠지가 갈립니다.

### Cycle

Cycle은 CPU 클록이 한 번 뛰는 단위입니다. 클록이 168 MHz에서 84 MHz로 떨어지면 같은 계산의 시간은 두 배가 되지만 cycle 수는 비슷합니다(플래시를 기다리는 cycle은 달라질 수 있습니다). 그래서 cycle은 클록 설정이 다른 결과를 비교할 때 좋고, 실제 마감을 지키는지 볼 때는 시간으로 바꿔야 합니다. Cycle도 기다림을 셉니다. 구간 안에 인터럽트가 들어오면 그 처리 시간까지 들어갑니다.

### 명령 수

실행을 마친 명령의 개수입니다. 같은 입력으로 같은 길을 지나면 거의 같은 값이 나오므로 흔들림이 적습니다. [1-02의 `sum`](/blog/embedded/performance-engineering/part1-02-metrics#ipc-instructions-per-cycle)을 M2 Pro에서 세 번 돌렸을 때 명령 수는 0.04% 안에서 같았고 cycle은 1.1% 차이 났습니다. 코드 변경이 **일의 양**을 줄였는지 자동 시험으로 확인할 때 씁니다. 하지만 명령이 줄었다고 시간이 줄지는 않습니다. 같은 글의 두 프로그램은 명령 하나에 걸린 cycle이 약 50배 차이 났습니다.

## Bare-Metal — DWT_CYCCNT

보드에서는 눈금이 훨씬 고운 시계를 쓸 수 있습니다. Cortex-M3·M4·M7의 디버그 회로 DWT(Data Watchpoint and Trace)에는 코어 클록마다 1씩 오르는 `CYCCNT`가 있습니다. 168 MHz라면 눈금이 약 6 ns입니다. 칩에 없을 수도 있는 기능이라 켤 때 확인합니다.

```c title="cycles.h"
#pragma once
#include <stdbool.h>
#include <stdint.h>
#include "stm32f407xx.h"                      /* your device header */

static inline bool cycles_init(void) {
    CoreDebug->DEMCR |= CoreDebug_DEMCR_TRCENA_Msk;        /* power the DWT */
    if (DWT->CTRL & DWT_CTRL_NOCYCCNT_Msk) return false;   /* no cycle counter */
    DWT->CYCCNT = 0;
    DWT->CTRL |= DWT_CTRL_CYCCNTENA_Msk;
    uint32_t a = DWT->CYCCNT;
    __NOP(); __NOP();
    return DWT->CYCCNT != a;                  /* false: present but not counting */
}

/* Cycles that measuring itself costs. Call it once, with interrupts off. */
static inline uint32_t cycles_cost(void) {
    uint32_t start = DWT->CYCCNT;
    return DWT->CYCCNT - start;
}
```

쓰는 쪽은 시작 값을 빼고, 재는 비용을 한 번 더 뺍니다. `work()`는 다른 파일에 둡니다. 같은 파일이면 컴파일러가 계산을 두 읽기 밖으로 옮길 수 있습니다([5-07의 예](/blog/embedded/performance-engineering/part5-07-baremetal-profiling#재려는-일이-두-읽기-사이에-있는가)).

```c
uint32_t cost  = cycles_cost();
uint32_t start = DWT->CYCCNT;
work();
uint32_t used  = DWT->CYCCNT - start - cost;
uint64_t ns    = (uint64_t)used * 1000000000u / SystemCoreClock;
```

`SystemCoreClock`은 Arm의 공통 헤더 묶음 CMSIS(Common Microcontroller Software Interface Standard)가 코어 클록(Hz)을 담아 두는 변수입니다. 클록을 바꾼 뒤 `SystemCoreClockUpdate()`를 부르지 않으면 시간이 틀리게 계산됩니다. `ns`는 64비트로 둡니다. 32비트 나노초는 약 4.29초에서 넘쳐서, 5초를 재면 0.7초로 보입니다. 출력할 때는 `<inttypes.h>`의 `PRIu64`를 쓰고, `printf`가 64비트를 지원하지 않는 환경이면 `ns / 1000`을 `uint32_t` 마이크로초로 바꿔 출력합니다.

값이 이상하면 다음을 봅니다.

- **늘 0이다.** `NOCYCCNT`만 보고 믿지 않습니다. QEMU 11.1.3의 `mps2-an386`은 이 비트가 0인데도 `CYCCNT`가 늘 0이었습니다. 그래서 `cycles_init()`은 실제로 움직이는지까지 봅니다. 실물 보드라면 디버그 권한을 의심합니다. 양산하면서 디버그를 막으면(DBGEN과 NIDEN이라는 두 신호를 끔) 디버거가 멈춰 세운 때가 아닌 한 DWT도 꺼집니다(DDI 0403E C1.3.1). Cortex-M7은 [잠금](/blog/embedded/performance-engineering/part1-01-methodology#시계를-바꿉니다)도 확인합니다.
- **긴 구간의 값이 작다.** 32비트라 168 MHz에서 약 25.6초마다 0으로 돌아갑니다. 한 바퀴 안쪽이면 부호 없는 뺄셈이 맞습니다. 그보다 길면 밀리초 틱을 함께 읽습니다.
- **가끔 크게 튄다.** 인터럽트가 들어온 것입니다. ISR의 시간을 나눠 세는 방법은 [5-07](/blog/embedded/performance-engineering/part5-07-baremetal-profiling)에 있습니다.
- **쉬는 구간의 값이 너무 작다.** `CYCCNT`는 코어 클록을 셉니다. STM32F407은 `WFI`로 잠들면 코어 클록을 멈추므로 자는 동안은 세지 않을 것입니다. RM0090의 절전 설명과 DDI 0403E의 `CYCCNT` 정의에서 끌어낸 추론이고 보드로 확인하지 않았습니다. 자는 시간까지 재려면 계속 도는 타이머를 씁니다.
- **디버거로 멈췄다 돌렸다.** 멈춘 동안은 세지 않으므로 그 구간의 값은 버립니다.

QEMU에서는 다른 타이머로 바꿔도 소용이 없습니다. 같은 프로그램에서 SysTick은 움직였지만, 똑같은 1,000회 루프가 실행마다 350, 275, 325틱이었습니다. 기본 설정의 QEMU 타이머는 호스트의 시간을 따르고, 호스트는 그때그때 바쁜 정도가 다릅니다. **QEMU로는 동작을 확인하고, 시간은 보드에서 잽니다.**

### Cortex-M0/M0+의 대체 타이머

Cortex-M0와 M0+에는 `CYCCNT`가 없고 CMSIS 헤더에도 `DWT`가 정의되어 있지 않습니다. 멈추지 않고 도는 하드웨어 타이머가 있으면 그것을 씁니다. SysTick도 후보이지만, 거꾸로 세는 24비트 타이머이고 M0+에서는 이것도 없을 수 있습니다(DDI 0484C 5.1.1).

```c
/* SysTick counts down. Valid only with reload 0xFFFFFF and less than one period. */
uint32_t systick_elapsed(uint32_t start, uint32_t now) {
    return (start - now) & 0x00FFFFFFu;
}
```

이미 1 ms 틱으로 쓰고 있다면 이 식은 틀립니다. 재장전 값을 넣는 식은 [5-07](/blog/embedded/performance-engineering/part5-07-baremetal-profiling#cyccnt가-없으면-타이머로-바꿉니다)에 있습니다.

## Linux — clock_gettime

`clock_gettime()`은 첫 인자로 시계를 고릅니다. 설명은 man-pages 6.9.1에서 추렸습니다.

| 시계 | 세는 것 | 쓰는 곳 |
| --- | --- | --- |
| `CLOCK_REALTIME` | 달력 시각. 시간을 맞추면 앞뒤로 뜀 | 로그에 찍을 시각. **간격을 재지 않음** |
| `CLOCK_MONOTONIC` | 부팅 뒤 흐른 시간. 시스템이 절전(suspend)된 동안은 빠짐. 뒤로 가지 않지만 NTP가 빠르기를 조금씩 고침 | 마감과 시간 초과 |
| `CLOCK_BOOTTIME` | `CLOCK_MONOTONIC`에 절전된 시간까지 더함 | 자고 일어난 시간을 포함한 간격 |
| `CLOCK_MONOTONIC_RAW` | 빠르기도 고치지 않은 하드웨어 시간 | 짧은 구간 비교 |
| `CLOCK_THREAD_CPUTIME_ID` | 이 스레드가 쓴 CPU 시간 | 기다림을 뺀 비용 |
| `CLOCK_PROCESS_CPUTIME_ID` | 모든 스레드가 쓴 CPU 시간의 합 | 프로그램 전체의 비용 |

NTP(Network Time Protocol)는 네트워크로 시각을 맞추는 규약입니다. 시계마다 읽는 비용이 다릅니다. 100만 번씩 일곱 번 재서 중앙값을 골랐습니다.

| 읽는 방법 | Debian 가상 머신(`gcc -O2`) | M2 Pro macOS(`clang -O2`) |
| --- | ---: | ---: |
| `CLOCK_MONOTONIC_RAW` | 17.6 ns | 17.0 ns |
| `CLOCK_THREAD_CPUTIME_ID` | 175.2 ns | 112.2 ns |
| 카운터 레지스터 직접 읽기(아래) | 10.7 ns | 10.1 ns |

CPU 시간을 읽는 쪽이 Debian에서 약 10배, macOS에서 약 6.6배 비쌉니다. Linux는 자주 쓰는 시계를 커널에 들어가지 않고 읽게 해 줍니다. 커널이 프로그램의 메모리에 끼워 넣어 두는 작은 라이브러리 vDSO(virtual Dynamic Shared Object)가 이 일을 합니다. CPU 시간은 여기에 없어서([Linux 6.12의 목록](https://github.com/torvalds/linux/blob/v6.12/include/vdso/datapage.h#L29-L35)) 매번 커널에 다녀옵니다. 그래서 짧은 구간마다 CPU 시간을 읽지 말고 긴 구간의 앞뒤에서 한 번씩 읽습니다.

## arm64 — CNTVCT_EL0 직접 읽기

64비트 Arm에서는 vDSO가 읽는 카운터를 프로그램이 직접 읽을 수도 있습니다.

```c
static inline uint64_t cntvct(void) {
    uint64_t v;
    __asm__ volatile("isb; mrs %0, cntvct_el0" : "=r"(v) :: "memory");
    return v;
}
```

`isb`는 앞의 명령을 끝낸 뒤에 다음 명령을 가져오게 합니다. 없으면 코어가 카운터를 미리 읽어 버릴 수 있습니다. Linux도 같은 이유로 [`isb`를 앞에 둡니다](https://github.com/torvalds/linux/blob/v6.12/arch/arm64/include/asm/vdso/gettimeofday.h#L69-L100). 다만 FEAT_ECV라는 확장이 있는 코어에서는 `isb` 없이도 미리 읽히지 않는 `CNTVCTSS_EL0`를 대신 읽습니다.

읽는 값은 CPU의 cycle이 아니라 **고정된 주파수의 시각**입니다. 주파수는 `CNTFRQ_EL0`에 있고, 앞의 두 환경에서는 모두 24 MHz였습니다. 직접 읽으면 비용은 7 ns쯤 줄지만 눈금은 41.7 ns 그대로입니다. 처음의 문제는 풀리지 않으니, 대개는 `clock_gettime()`으로 충분합니다.

## PMU — Hardware Performance Counters

Cycle과 명령 수는 코어 안의 PMU(Performance Monitoring Unit)가 셉니다. Linux에서는 `perf`로 읽습니다.

```bash
perf stat -r 5 -e cycles:u,instructions:u -- ./app
```

`-r 5`는 다섯 번 돌려 평균과 흔들림을 보여 주고, `:u`는 커널이 쓴 몫을 빼고 셉니다. 줄 끝에 `(66.7%)` 같은 비율이 붙으면 카운터가 모자라 번갈아 세고 나머지를 추정한 값입니다. 이벤트를 줄여 다시 잽니다. `<not supported>`가 나오면 카운터가 보이지 않는 환경입니다. 이 시리즈의 가상 머신도 그렇습니다. 캐시 미스 같은 다른 이벤트와 숫자가 틀어지는 경우는 [2-10](/blog/embedded/performance-engineering/part2-10-pmu)에서 다룹니다.

프로그램 안의 짧은 구간만 세고 싶다면 arm64 Linux에서 카운터를 직접 읽을 수도 있습니다. `kernel.perf_user_access`를 1로 켜고, `perf_event_open()`에 `config1`의 비트 1을 세워 이벤트를 연 뒤, 그 파일을 `mmap()`한 페이지에서 카운터 번호를 받아 `mrs`로 읽습니다([Linux 6.12 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/arch/arm64/perf.rst)). 순서가 까다로우니 이 일을 대신해 주는 libperf부터 봅니다. `perf_evsel__mmap()`을 먼저 부른 뒤 `perf_evsel__read()`로 읽습니다. `mmap`을 빠뜨리거나 직접 읽을 수 없으면 [시스템 콜로 읽으므로](https://github.com/torvalds/linux/blob/v6.12/tools/lib/perf/evsel.c#L403-L408), 값은 나오지만 비용이 커집니다.

## GPIO + 로직 분석기 — 외부 측정

칩 안의 시계로는 **코드가 시작되기 전**을 잴 수 없습니다. 센서가 신호를 보낸 때부터 ISR의 첫 줄까지가 그렇습니다. 이때는 핀을 바꾸고 로직 분석기로 봅니다. ISR과, 그 ISR이 깨운 태스크에서 핀을 하나씩 올립니다.

```c
void EXTI0_IRQHandler(void) {                 /* sensor data-ready line */
    PIN_HIGH(IRQ_PIN);
    EXTI->PR = EXTI_PR_PR0;                   /* clear the request */
    BaseType_t woken = pdFALSE;
    vTaskNotifyGiveFromISR(sensor_task, &woken);
    portYIELD_FROM_ISR(woken);
}

void sensor_main(void *arg) {
    (void)arg;
    for (;;) {
        ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
        PIN_HIGH(TASK_PIN);
        read_sensor();
        PIN_LOW(IRQ_PIN);                     /* ready for the next event */
        PIN_LOW(TASK_PIN);
    }
}
```

![센서 신호가 올라간 뒤 IRQ_PIN이 올라갈 때까지가 ISR 시작까지의 시간이고, IRQ_PIN부터 TASK_PIN이 올라갈 때까지가 ISR에서 태스크까지의 시간이다](/images/blog/perf-eng/diagrams/part1-03-two-pins.svg)

두 간격이 늘어나는 원인은 다릅니다. 앞 간격은 인터럽트를 막은 구간이나 우선순위가 더 높거나 같은 ISR이 늘리고([3-05](/blog/embedded/performance-engineering/part3-05-interrupt-latency)), 뒤 간격에는 우선순위가 높은 태스크도 끼어듭니다. 처리하는 동안 센서 신호가 또 오면 `IRQ_PIN`이 이미 올라가 있어 두 번째가 보이지 않으니, 그런 신호라면 ISR 안에서 핀을 내려 짧은 펄스로 만듭니다.

장비에도 눈금이 있습니다. 초당 2,400만 번 표본을 뜨는 분석기는 약 42 ns보다 가는 차이를 못 봅니다. 핀을 쓰는 데도 시간이 드니, 바로 올렸다 내린 펄스의 폭을 먼저 재서 뺍니다. 한 구간의 폭을 보는 방법과 `PIN_HIGH`의 정의는 [5-07](/blog/embedded/performance-engineering/part5-07-baremetal-profiling#핀으로-정말-늦었는지-봅니다)에 있습니다.

## 잰 값을 내보내는 비용

재는 구간 안에서 출력하면 출력까지 잽니다. 115200 baud UART는 글자 하나에 10비트를 보내므로 86.8 µs, 20글자 한 줄이면 1.74 ms입니다(계산값). 168 MHz에서 약 29만 cycle이니 짧은 함수의 시간은 그 안에 묻힙니다. **구간 안에서는 메모리에 숫자만 적고, 출력은 끝난 뒤에 합니다.**

| 내보내는 방법 | 재는 코드가 하는 일 | 조심할 점 |
| --- | --- | --- |
| [RAM의 기록 버퍼](/blog/embedded/modern-recipes/part10-09-timing-race-diag#틀린-순간에-기록을-멈춥니다) | 메모리 쓰기 몇 번 | ISR과 함께 쓰면 칸을 잡을 때 인터럽트를 막음 |
| SEGGER RTT(Real-Time Transfer), SystemView | RAM 버퍼에 쓰고, 디버그 프로브가 실행 중에 읽어 감 | 프로브가 필요함. 버퍼가 찼을 때 버릴지 기다릴지 설정 |
| ITM(Instrumentation Trace Macrocell) | 레지스터에 쓰면 핀 하나로 나감 | CMSIS의 `ITM_SendChar()`는 자리가 날 때까지 기다림. M0·M0+에는 없음 |
| ETM(Embedded Trace Macrocell) | 없음. 실행한 명령의 흐름을 하드웨어가 내보냄 | 칩과 trace 장비가 지원해야 함([5-06](/blog/embedded/performance-engineering/part5-06-arm-ds-lauterbach)) |

## 무엇으로 잴까

| 알고 싶은 것 | 볼 숫자 | 도구 |
| --- | --- | --- |
| 사용자가 기다린 시간, 마감을 지켰는가 | 경과 시간 | `CLOCK_MONOTONIC`, 하드웨어 타이머, GPIO |
| 코드가 느린가, 기다린 것인가 | 경과 시간과 CPU 시간을 함께 | Linux의 두 시계. RTOS에서는 ISR과 태스크의 시간을 나눠 셈 |
| 수십 cycle짜리 함수를 고친 효과 | cycle 또는 묶어 잰 시간 | `CYCCNT`, 묶음 측정 |
| 변경이 일의 양을 늘렸는가 | 명령 수 | `perf stat -e instructions:u` |
| 외부 신호부터 반응까지 | 경과 시간 | GPIO와 로직 분석기 |

고른 뒤에는 이 순서로 확인합니다.

1. **눈금을 봅니다.** 시계를 이어서 여러 번 읽어 값이 얼마씩 바뀌는지 봅니다. 재려는 구간이 눈금의 1,000배가 안 되면 묶습니다. 묶을 수 없으면 더 고운 시계로 바꾸고, 그래도 안 되면 눈금만큼의 오차를 결과에 함께 적습니다.
2. **빈 구간을 잽니다.** 재려는 값의 몇 %인지 보고, 작지 않으면 뺍니다.
3. **답을 아는 일을 넣습니다.** 반복 횟수를 두 배로 하면 값도 두 배쯤 되어야 합니다. 그대로면 컴파일러가 일을 없앴거나 시계가 돌지 않는 것입니다.
4. **다시 재서 같은지 봅니다.** 고치기 전후의 차이가 같은 코드를 다시 쟀을 때의 차이보다 커야 합니다.

## 정리

- 짧은 함수를 한 번씩 재면 시계의 눈금이 나옵니다. 묶어서 재고, 빈 구간을 빼고, 결과를 씁니다.
- 경과 시간은 기다림까지, CPU 시간은 계산만 셉니다. 둘이 벌어지면 코드가 아니라 기다림을 봅니다.
- Cycle은 클록이 달라도 비교하기 쉽고, 명령 수는 덜 흔들리지만 시간을 말해 주지 않습니다.
- `CYCCNT`는 켠 뒤에 정말 움직이는지 확인합니다. QEMU의 시간은 보드의 시간이 아닙니다.
- 코드가 시작되기 전의 지연은 핀으로 잽니다.

## 관련 항목

- [2-10: PMU와 하드웨어 카운터](/blog/embedded/performance-engineering/part2-10-pmu) — 답을 아는 루프로 카운터를 확인하고, 넘침과 커널 몫을 다루는 방법
- [5-07: Bare-metal 프로파일링](/blog/embedded/performance-engineering/part5-07-baremetal-profiling) — `CYCCNT`로 구간과 ISR의 시간을 나눠 늦은 원인을 찾는 예
- [Modern Embedded Recipes 4-06](/blog/embedded/modern-recipes/part4-06-systick-timer) — SysTick으로 틱과 지연을 만드는 방법

## 참고 자료

- Armv7-M Architecture Reference Manual(DDI 0403E): C1.8.3 `CYCCNT`, C1.3.1 디버그 권한
- Cortex-M0+ Technical Reference Manual(DDI 0484C): 5.1.1 SysTick, 7.1.3 DWT의 기능
- Linux man-pages 6.9.1 `clock_gettime(2)`, Linux 6.12 `perf-stat(1)`
- Linux 6.12: [`include/vdso/datapage.h`](https://github.com/torvalds/linux/blob/v6.12/include/vdso/datapage.h), [`arch/arm64/include/asm/vdso/gettimeofday.h`](https://github.com/torvalds/linux/blob/v6.12/arch/arm64/include/asm/vdso/gettimeofday.h)
- [SEGGER RTT 설명](https://www.segger.com/products/debug-probes/j-link/technology/about-real-time-transfer/)

## 다음 글

[1-04: 통계적 분석](/blog/embedded/performance-engineering/part1-04-statistics) — 여러 번 잰 값이 서로 다를 때 평균 대신 무엇을 볼지, 표본을 얼마나 모을지 정합니다.
