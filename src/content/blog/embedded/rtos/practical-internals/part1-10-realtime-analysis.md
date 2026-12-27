---
title: "실시간성 분석 — Latency·Jitter·Deadline·WCET·RMA"
slug: "embedded/rtos/practical-internals/part1-10-realtime-analysis"
date: 2026-05-04T09:10:00
description: "CPU가 15% 남는데 5 ms마다 도는 sensor가 가끔 마감을 놓칩니다. 낮은 task가 bus를 쥔 시간을 응답 시간 분석에 넣어 원인을 찾고, 몇 ms까지 쥐어도 되는지 구합니다. 계산에 넣을 WCET와 인터럽트 금지 시간을 재는 법도 다룹니다."
series: "Practical RTOS Internals"
seriesOrder: 10
tags: [realtime, latency, jitter, wcet, rma, deadline]
draft: false
topics: ["embedded", "embedded/rtos"]
---

## 한 줄 요약

> **마감을 지키는지는 가장 늦은 한 번이 정합니다.** 자기 실행 시간, 더 높은 task가 끼어드는 시간, 낮은 task를 기다리는 시간을 모두 최댓값으로 더해 마감과 비교합니다.

## 어떤 문제를 푸는가

[1-03](/blog/embedded/rtos/practical-internals/part1-03-scheduling-algorithms)의 보드에서 log의 일을 2 ms로 정했습니다. task는 셋이고 주기가 짧을수록 우선순위가 높습니다. 마감은 다음 주기가 시작할 때입니다.

| task | 실행 시간 | 주기 = 마감 | 우선순위 |
|---|---:|---:|---|
| motor | 1 ms | 4 ms | 높음 |
| sensor | 2 ms | 5 ms | 중간 |
| log | 2 ms | 10 ms | 낮음 |

CPU 사용률은 25 + 40 + 20 = 85%입니다. 1-03의 계산으로 세 task의 최악 응답 시간은 1, 3, 8 ms라서 모두 마감 안입니다. 그런데 보드에 올리니 sensor가 **가끔 6 ms 가까이** 걸린다고 합시다.

1-03의 계산에는 빠진 것이 하나 있습니다. sensor와 log는 같은 SPI bus를 쓰고, mutex로 번갈아 씁니다. log는 2 ms 내내 bus를 쥡니다.

## 네 가지 말부터 나눕니다

| 말 | 뜻 | 이 보드에서 |
|---|---|---|
| **지연**(latency) | 일이 생긴 때부터 시작할 때까지 | sensor가 깨어날 시각부터 첫 줄까지 |
| **흔들림**(jitter) | 그 지연이 회차마다 달라지는 폭 | 가장 늦은 시작 − 가장 빠른 시작 |
| **마감**(deadline) | 끝나 있어야 하는 시각 | sensor는 5 ms |
| **WCET**(Worst-Case Execution Time) | 방해받지 않을 때 가장 오래 걸리는 실행 시간 | sensor는 2 ms |

마감과 견줄 값은 이 가운데 없습니다. 일이 생긴 때부터 **끝날 때까지**, 곧 응답 시간입니다. 지연에 실행 시간을 더하고, 도는 도중에 끼어든 시간까지 넣은 값입니다.

마감을 놓쳤을 때의 결과에 따라 필요한 근거가 다릅니다. 한 번 놓치면 시스템이 실패하는 **hard**라면 상한을 계산해야 합니다. 늦은 결과를 버리고 계속 가는 **firm**이나 품질만 떨어지는 **soft**라면 얼마나 자주 놓치는지를 재서 판단할 수도 있습니다.

## Blocking을 넣으면 결론이 달라집니다

낮은 task가 가진 것을 기다리는 시간을 **blocking**이라 하고 $B$로 씁니다. 응답 시간 분석(RTA, Response Time Analysis)에는 항 하나로 들어갑니다.

$$R_i = C_i + B_i + \sum_{j \in hp(i)} \left\lceil \frac{R_i}{T_j} \right\rceil C_j$$

$C_i$는 자기 실행 시간이고, $hp(i)$는 자기보다 높은 task들입니다. $\lceil R_i/T_j \rceil$은 그동안 높은 task가 몇 번 시작하는지를 셉니다. $R_i$가 양쪽에 있으므로 $C_i + B_i$에서 시작해 값이 멈출 때까지 되풀이합니다.

sensor에 넣어 봅니다. log가 bus를 막 쥔 직후에 sensor가 깨어나면 2 ms를 거의 다 기다리므로 $B$ = 2입니다. 2 + 2 = 4 ms에서 시작해 motor를 한 번 더하면 5 ms입니다. 5 ms 안에는 motor가 두 번 시작하므로 6 ms가 됩니다. **마감 5 ms를 넘습니다.**

![sensor의 시간 순서 두 가지. log가 bus를 2 ms 쥐면 sensor는 3 ms에 시작하고 4 ms에 motor가 끼어들어 6 ms에 끝난다. 1 ms만 쥐면 2 ms에 시작해 motor가 다시 오기 전인 4 ms에 끝난다](/images/blog/rtos/diagrams/part1-10-bus-wait.svg)

log는 가장 낮은 task라 CPU를 빼앗을 수 없는데도 sensor를 늦춥니다. 사용률은 85% 그대로입니다. log와 sensor의 시작이 이렇게 맞물릴 때만 생기므로 드물게 보입니다. motor는 bus를 쓰지 않고, 가장 낮은 log는 기다릴 상대가 없으므로 둘의 $B$는 0입니다.

### 얼마나 줄여야 하는지 계산합니다

쥐는 시간을 바꿔 가며 계산합니다. 넷째 줄부터는 커널이 쓰는 시간도 넣습니다. critical section 50 µs, tick 처리 10 µs, 전환 한 번 10 µs로 **가정한 값**입니다.

```js title="budget.mjs"
// All times in us. Tasks from the highest priority down, deadline D <= period T.
export function response(tasks, i) {
  const { C, D, B = 0 } = tasks[i];
  for (let r = C + B; ;) {
    const higher = tasks.slice(0, i).reduce((sum, h) => sum + Math.ceil(r / h.T) * h.C, 0);
    const next = C + B + higher;
    if (next === r) return r;                         // no more interruptions
    if (next > 100 * D) return Infinity;              // more work than CPU time
    r = next;
  }
}
export function board({ hold, mask = 0, tick = 0, swtch = 0 }) {
  const job = (C) => C + 2 * swtch;                 // switched in once, out once
  const bus = hold ? hold + 2 * swtch : 0;          // waiting adds two more switches
  return [
    { name: 'tick',   C: tick,      T: 1000,  D: 1000 },
    { name: 'motor',  C: job(1000), T: 4000,  D: 4000,  B: mask },
    { name: 'sensor', C: job(2000), T: 5000,  D: 5000,  B: mask + bus },
    { name: 'log',    C: job(2000), T: 10000, D: 10000 },
  ];
}
function show(label, tasks) {
  const cells = tasks.slice(1).map((t, i) => {
    const r = response(tasks, i + 1);
    return `${t.name} ${(r / 1000).toFixed(2)}${r > t.D ? ' MISS' : ''}`;
  });
  console.log(label.padEnd(32) + cells.join('   '));
}
const cost = { mask: 50, tick: 10, swtch: 10 };     // assumed, not measured
show('no waiting', board({ hold: 0 }));
show('log holds the bus 2.0 ms', board({ hold: 2000 }));
show('log holds the bus 1.0 ms', board({ hold: 1000 }));
show('  same, with kernel costs', board({ hold: 1000, ...cost }));
let hold = 0;
while (board({ hold: hold + 10, ...cost }).every((t, i, all) => response(all, i) <= t.D)) hold += 10;
show(`  longest hold that fits: ${(hold / 1000).toFixed(2)}`, board({ hold, ...cost }));
```

```text
$ node budget.mjs
no waiting                      motor 1.00   sensor 3.00   log 8.00
log holds the bus 2.0 ms        motor 1.00   sensor 6.00 MISS   log 8.00
log holds the bus 1.0 ms        motor 1.00   sensor 4.00   log 8.00
  same, with kernel costs       motor 1.09   sensor 5.19 MISS   log 9.22
  longest hold that fits: 0.85  motor 1.09   sensor 4.00   log 9.22
```

1 ms로 줄이면 4 ms에 끝나 1 ms가 남는 것처럼 보입니다. 그런데 커널 시간을 더하면 4.15 ms가 되고, 4 ms를 넘겼으므로 **motor가 한 번 더 끼어들어** 5 ms를 넘기고, 그 사이의 tick까지 더해 5.19 ms에 끝납니다. 0.15 ms 때문에 1 ms가 통째로 붙은 것입니다. 응답 시간은 계단처럼 뜁니다. 남은 시간이 아니라 다음 계단까지의 거리를 봐야 합니다. 이 가정에서 log가 bus를 쥐어도 되는 시간은 0.85 ms입니다.

이제 고칠 방법이 정해집니다. log가 2 ms 동안 쓰던 것을 0.8 ms 이하로 세 번에 나누고, 사이마다 mutex를 놓습니다. 이 보드처럼 함께 쓰는 mutex가 하나면 $B$에는 **가장 긴 한 번**만 들어갑니다. sensor는 bus를 얻은 뒤 끝날 때까지 돌므로 log가 다시 끼어들 틈이 없기 때문입니다. sensor가 중간에 bus를 놓고 잠든다면 다시 기다릴 수 있으므로 그만큼 더합니다.

### 계산을 믿어도 되는지 확인합니다

식은 상한입니다. 실제로 그만큼 늦는 때가 있는지는 따로 확인했습니다. 커널 시간을 빼고, motor와 sensor의 시작을 0.1 ms씩 옮긴 2,000가지를 모두 흉내 냈습니다.

```text
$ node witness.mjs
hold 0 ms: motor 1  sensor 3  log 8   (motor +0, sensor +0)
hold 1 ms: motor 1  sensor 3.9  log 8   (motor +0, sensor +0.1)
hold 2 ms: motor 1  sensor 5.9  log 6   (motor +0.1, sensor +0.1)
```

괄호는 sensor가 가장 늦었던 시작 시각이고 단위는 ms입니다. 2 ms를 쥐면 5.9 ms까지 늦어져 정말 마감을 놓칩니다. 식의 6 ms와 0.1 ms 다른 것은 log가 먼저 bus를 쥐려면 한 칸 일찍 시작해야 하기 때문입니다. 반대로 식이 마감을 넘었다고 해서 실제로 꼭 놓치는 것은 아닙니다. 그때 할 수 있는 말은 "지킨다고 보장할 수 없다"입니다.

이 계산에는 조건이 있습니다. 코어가 하나이고, 선점형이고, task마다 우선순위가 다르며 바뀌지 않고, 마감이 주기를 넘지 않고, task가 도중에 스스로 잠들지 않아야 합니다. 시작 시각도 주기에 정확히 맞아야 합니다. 높은 task의 시작이 $J_j$만큼 흔들린다면 올림 안을 $\lceil (R_i + J_j)/T_j \rceil$로 바꿉니다. 주기보다 바짝 붙어 한 번 더 끼어들 수 있기 때문입니다([Performance Engineering 1-05](/blog/embedded/performance-engineering/part1-05-realtime#보드로-옮길-때)).

mutex에는 priority inheritance가 필요합니다. mutex를 쥔 낮은 task를, 그것을 기다리는 task의 우선순위까지 잠시 올리는 기능입니다. 없으면 두 task 사이의 우선순위를 가진 task가 log를 밀어내면서 $B$가 끝없이 늘어날 수 있습니다([3-04](/blog/embedded/rtos/practical-internals/part3-04-priority-inversion)). FreeRTOS의 mutex에는 있고 binary semaphore에는 없습니다([1-08](/blog/embedded/rtos/practical-internals/part1-08-mutex)). 이 기능이 있어도 mutex가 여럿이면 mutex마다 한 번씩 막힐 수 있습니다(Sha 외, Theorem 6). 그때는 mutex마다 가장 긴 시간을 구해 모두 더합니다.

사용률만 보는 **RMA**(Rate Monotonic Analysis)로는 이 문제가 보이지 않습니다. task가 셋일 때 사용률의 합이 78% 이하면 통과라는 기준인데, task끼리 기다리지 않는다는 가정 위에 있습니다. 85%처럼 기준을 넘었거나 공유하는 것이 있으면 RTA로 계산합니다.

## 계산에 넣을 값을 잽니다

식은 넣은 값만큼만 맞습니다. 실행 시간 $C$, 막히는 시간 $B$, 커널이 쓰는 시간을 하나씩 구합니다.

### 실행 시간은 가장 긴 경로로 잽니다

아래 함수는 0이 아닌 값마다 `complex_op()`를 부릅니다. 곱셈과 덧셈을 20번 하는 loop로 두고, `MAX`는 64로 정해 QEMU에서 입력별로 쟀습니다.

```c
int process(int *data, int n) {
    if (n < 0 || n > MAX || (n > 0 && data == NULL)) return ERROR;       // early return
    for (int i = 0; i < n; i++) {    // loop bound depends on n
        if (data[i] == 0) continue;
        complex_op(data[i]);
    }
    return SUCCESS;
}
```

```text
n=-1          : 5
n=MAX+1       : 5
n=8, NULL     : 6
n=0           : 5
n=MAX, zeros  : 266
n=MAX, 1/8 set: 1066
n=MAX, ones   : 6666
```

단위는 SysTick count입니다. 길이가 같아도 데이터에 따라 266과 6,666으로 25배 다릅니다. 평소 데이터가 대부분 0이라면 며칠을 재도 6,666을 못 볼 수 있습니다. 그래서 오래 재는 대신 코드를 읽고 최악의 입력을 만듭니다. 여기서는 반복이 가장 많고(`n = MAX`) 매번 긴 쪽으로 가는(모두 1) 입력입니다.

`n > MAX`를 거절하는 첫 줄이 없다면 반복 횟수에 끝이 없으므로 최댓값도 없습니다. **길이 검사가 실행 시간의 상한을 만듭니다.**

이렇게 잰 값도 시험한 입력의 최댓값입니다. hard 마감이라면 정적 분석처럼 더 강한 근거가 필요합니다. 방법 네 가지의 차이는 [Performance Engineering 1-05](/blog/embedded/performance-engineering/part1-05-realtime#실행-시간-c는-어디서-오나), 함수 하나로 근거를 모으는 과정은 [Recipe 8-12](/blog/embedded/modern-recipes/part8-12-wcet-analysis)에 있습니다.

### 쥐는 시간은 실패하는 경로까지 잽니다

mutex를 얻은 직후와 놓기 직전에 시각을 읽어 최댓값을 남깁니다. 두 가지를 조심합니다.

- 그 사이에 높은 task가 끼어든 시간은 뺍니다. 식의 마지막 항에 이미 들어 있어 두 번 세게 됩니다. 높은 task를 멈추고 재면 간단합니다.
- 쥔 채로 DMA나 장치를 기다린 시간은 넣습니다. CPU를 쓰지 않아도 sensor는 기다립니다.

평소 경로만 재면 모자랍니다. 장치가 답하지 않아 100 ms timeout까지 기다리고 세 번 다시 시도하는 코드가 mutex 안에 있다면 $B$는 300 ms가 넘습니다. timeout과 재시도 횟수를 곱해 넣거나, 재시도하기 전에 mutex를 놓습니다.

### 인터럽트를 막는 시간도 잽니다

mutex를 쓰지 않는 motor도 막힐 수 있습니다. 낮은 task가 `taskENTER_CRITICAL()`로 들어가 있으면 tick과 전환이 함께 기다립니다([3-01](/blog/embedded/rtos/practical-internals/part3-01-critical-section)). 그래서 `budget.mjs`의 `mask`는 motor와 sensor에 모두 들어갑니다.

얼마나 늦추는지 QEMU에서 쟀습니다. SysTick은 `RVR`에 넣은 값부터 거꾸로 세고 `CVR`이 지금 값입니다. 그래서 `RVR - CVR`이 마지막 tick 뒤로 흐른 count입니다. 우선순위 3인 `periodic`이 매 tick 깨어나, tick이 온 뒤 자기 첫 줄까지 흐른 count를 남깁니다. 우선순위 1인 `background`는 길이가 매번 다른 critical section을 쉬지 않고 드나듭니다.

```c title="latency.c (발췌)"
static void periodic(void *a)
{
    TickType_t last = xTaskGetTickCount();
    for (int i = 0; i < NS; i++) {
        vTaskDelayUntil(&last, 1);
        lat[i] = RVR - CVR;                    /* counts since the tick */
    }
    /* ... min/avg/max ... */
}
static void background(void *a)
{
    uint32_t x = 12345;
    for (;;) {
        x = x * 1103515245u + 12345u;          /* pseudo-random length */
        uint32_t n = CS_LEN ? (x >> 16) % CS_LEN : 0;
        taskENTER_CRITICAL();
        for (volatile uint32_t i = 0; i < n; i++) {}
        taskEXIT_CRITICAL();
    }
}
```

```text
CS_LEN=0 samples=500 min=128 avg=136 max=147 (>1000: 0 samples)  [SysTick counts, 25000 per tick]
CS_LEN=200 samples=500 min=128 avg=433 max=1039 (>1000: 4 samples)  [SysTick counts, 25000 per tick]
CS_LEN=2000 samples=500 min=128 avg=3322 max=9588 (>1000: 416 samples)  [SysTick counts, 25000 per tick]
```

`CS_LEN`은 critical section 안에서 도는 빈 loop 횟수의 한계입니다. 없을 때의 128~147은 tick 처리와 전환에 든 시간입니다. 길게 하자 최댓값이 147에서 9,588로, tick의 38%까지 늘었습니다. 최솟값은 셋 다 128이므로 흔들림도 19에서 9,460으로 커졌습니다.

가운데 줄이 가장 조심할 결과입니다. 평균은 433인데 500번 가운데 4번이 1,000을 넘었습니다. 100번만 쟀다면 한 번도 못 볼 수 있습니다. 가장 긴 critical section은 표본에서 기다리지 말고 **코드에서 찾아 직접 잽니다.** 커널과 드라이버 안의 것도 셉니다.

### 인터럽트와 전환도 넣습니다

- **인터럽트**: 모든 task보다 먼저 도므로 가장 높은 task처럼 $hp(i)$에 넣습니다. $T$에는 평균이 아니라 연달아 들어올 수 있는 가장 짧은 간격을 씁니다. 처리하는 동안 더 급한 인터럽트가 겹칠 수 있으므로 인터럽트마다 항을 하나씩 둡니다. 간격을 막아 둘 수 없는 외부 신호라면 계산도 할 수 없습니다([1-05](/blog/embedded/rtos/practical-internals/part1-05-interrupts-rtos#isr-storm-방지)).
- **tick**: 1 ms마다 도는 인터럽트입니다. [`xTaskIncrementTick()`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L4767)은 그때 깨어날 task를 모두 옮기므로, 여럿이 한꺼번에 깨어나는 tick이 더 깁니다. 그 경우로 잽니다.
- **전환**: 한 회차에 들어갈 때와 나올 때 두 번입니다. mutex를 기다리면 log로 갔다가 돌아오는 두 번이 더해집니다. FPU를 쓰는 task는 저장할 레지스터가 많아 더 걸립니다([2-05](/blog/embedded/rtos/practical-internals/part2-05-cortex-m-context)). cache가 있는 칩이라면 끼어든 task가 밀어낸 내용을 다시 읽느라 전환 뒤의 $C$도 늘어납니다.

보드에서는 DWT(Data Watchpoint and Trace)의 cycle counter나 GPIO와 로직 분석기로 잽니다. 켜는 순서와 측정 비용을 빼는 방법은 [2-10](/blog/embedded/rtos/practical-internals/part2-10-scheduler-latency)에 있습니다. QEMU `mps2-an385`에서는 이 카운터를 켜도 0만 읽혀서 SysTick을 썼습니다. cache miss와 DMA와의 bus 경쟁도 QEMU에는 없으므로 보드에서 부하를 모두 켜고 재야 보입니다. Linux라면 `cyclictest`가 깨어나는 지연을 재 줍니다([Performance Engineering 1-05](/blog/embedded/performance-engineering/part1-05-realtime#linux라면-cyclictest부터)).

## 마감을 넘었을 때 무엇부터 줄이나

값을 다 넣은 `response()`가 마감을 넘었다면 가장 큰 항이 아니라 **줄이면 계단을 내려가는 항**을 고릅니다. 하나씩 바꿔 다시 계산해 봅니다.

| 줄일 항 | 방법 | 확인할 것 |
|---|---|---|
| $B$ | 쥐는 구간을 나눔. 출력과 재시도를 밖으로 뺌 | 나눈 사이에 데이터가 섞여도 되는지 |
| 자기 $C$ | 급하지 않은 일을 낮은 task로 옮김 | 옮긴 일의 마감도 다시 계산 |
| 높은 task의 $C$ | 긴 인터럽트를 짧게 하고 task로 넘김 | 넘겨받은 task의 응답 시간 |
| 주기 | 덜 자주 돌림 | 제어나 통신이 견디는지 |

이 보드의 sensor라면 $B$를 2 ms에서 0.8 ms로 줄이는 것이 답이었습니다. $B$가 2 ms인 동안에는 커널 시간을 0으로 만들어도 6 ms입니다.

바꾼 뒤에는 모든 task를 다시 계산합니다. 보드에서도 같은 상황을 일부러 만들어 봅니다. log가 bus를 쥔 직후에 sensor를 깨우고, 끝난 시각의 최댓값이 계산한 값 안에 드는지 봅니다. **잰 값이 계산보다 크면** 빠뜨린 항이 있습니다.

## 자주 하는 실수

> ⚠️ 평균이나 사용률로 판단함

sensor는 사용률 85%, 평소 응답 3 ms에서도 마감을 놓쳤습니다. 가장 늦은 한 번을 계산합니다.

> ⚠️ 잰 최댓값에 여유를 곱해 상한으로 씀

`process()`를 0만 넣고 재서 266을 얻었다면 두 배로 잡아도 532입니다. 실제 최댓값 6,666에 한참 모자랍니다. 곱할 숫자를 고르기보다 최악의 입력을 찾습니다.

> ⚠️ 같은 시간을 두 번 넣음

"인터럽트부터 task 첫 줄까지"를 한 번에 쟀다면 그 안에 전환과 tick이 이미 있습니다. 항마다 시작과 끝을 적어 겹치지 않게 합니다.

## 정리

- 응답 시간은 자기 실행, 높은 task의 끼어듦, 낮은 task를 기다린 시간의 합이고, 모두 최댓값을 넣습니다.
- 사용률이 그대로여도 낮은 task가 오래 쥐면 마감을 놓칩니다.
- 응답 시간은 계단처럼 뜁니다. 여유가 1 ms 있어 보여도 0.15 ms에 무너질 수 있습니다.
- 오래 재는 것보다 가장 긴 경로와 가장 긴 critical section을 찾아 재는 편이 확실합니다.

Part 1이 끝났습니다. Part 2부터는 커널 안으로 들어갑니다. 첫 글 [2-01](/blog/embedded/rtos/practical-internals/part2-01-ready-list)은 다음에 돌 task를 찾는 자료구조를 봅니다.

## 직접 돌려 보기

`budget.mjs`는 위의 코드 그대로입니다. 아래 파일은 시작 시각을 모두 바꿔 보는 쪽입니다. mutex에는 priority inheritance가 있다고 보고, 커널 시간은 넣지 않았습니다.

<details>
<summary>witness.mjs 전체</summary>

```js title="witness.mjs"
// Runs the same three tasks for every start offset; the bus is a mutex with inheritance.
const STEP = 100, HYPER = 20000;                 // us
function worst(hold) {
  const top = { motor: 0, sensor: 0, log: 0 };
  let at = null;
  for (let m = 0; m < 4000; m += STEP) for (let s = 0; s < 5000; s += STEP) {
    const tasks = [
      { name: 'motor',  C: 1000, T: 4000,  next: m, pri: 3, bus: 0 },
      { name: 'sensor', C: 2000, T: 5000,  next: s, pri: 2, bus: 2000 },
      { name: 'log',    C: 2000, T: 10000, next: 0, pri: 1, bus: hold },
    ].map((t) => ({ ...t, ran: 0, on: false, since: 0 }));
    let owner = null;
    for (let now = 0; now < 3 * HYPER; now += STEP) {
      for (const t of tasks) if (!t.on && t.next <= now) { t.on = true; t.ran = 0; t.since = t.next; t.next += t.T; }
      let run = tasks.find((t) => t.on);
      if (!run) continue;
      if (run.ran < run.bus && owner && owner !== run) run = owner;     // wait: the owner inherits
      if (run.ran === 0 && run.bus) owner = run;
      run.ran += STEP;
      if (owner === run && run.ran >= run.bus) owner = null;
      if (run.ran >= run.C) {
        run.on = false;
        const r = now + STEP - run.since;
        if (r > top[run.name]) { top[run.name] = r; if (run.name === 'sensor') at = [m, s]; }
      }
    }
  }
  return { ...top, at };
}
for (const hold of [0, 1000, 2000]) {
  const { motor, sensor, log, at } = worst(hold);
  console.log(`hold ${hold / 1000} ms: motor ${motor / 1000}  sensor ${sensor / 1000}  log ${log / 1000}   (motor +${at[0] / 1000}, sensor +${at[1] / 1000})`);
}
```

</details>

둘은 Node 24.23.0에서 실행했습니다. `process()`와 `latency.c`는 FreeRTOS V11.2.0 `ARM_CM3`, arm-none-eabi-gcc 16.2.0 `-O2`, QEMU 11.1.3 `mps2-an385 -icount shift=5`에서 쟀습니다. count는 명령 수에 비례하는 가상 시간이라 보드의 µs로 바꿀 수 없습니다. 보드에서는 재지 않았습니다.

## 근거 자료

- L. Sha, R. Rajkumar, J. P. Lehoczky, "Priority Inheritance Protocols: An Approach to Real-Time Synchronization", *IEEE Transactions on Computers* 39(9), 1990 ([PDF](https://www.math.unipd.it/~tullio/RTS/2009/SRL-1990.pdf)): 낮은 task를 기다리는 횟수의 상한(Theorem 3, 6)
- C. L. Liu, J. W. Layland, *J. ACM* 20(1), 1973 ([PDF](https://www.cs.ru.nl/~hooman/DES/liu-layland.pdf)): 가정 (A1)-(A5)와 사용률 기준(Theorem 5)
- FreeRTOS V11.2.0 [`tasks.c`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L4767), [`ARM_CM3` 포트](https://github.com/FreeRTOS/FreeRTOS-Kernel/tree/V11.2.0/portable/GCC/ARM_CM3): tick 처리와 critical section. QEMU 측정에 쓴 포트입니다.

## 관련 항목

- [1-03: 스케줄링 알고리즘](/blog/embedded/rtos/practical-internals/part1-03-scheduling-algorithms) — 기다리는 시간이 없을 때의 계산과 우선순위 정하기
- [3-04: Priority Inversion](/blog/embedded/rtos/practical-internals/part3-04-priority-inversion) — 기다리는 시간이 끝없이 늘어나는 경우
- [2-10: Scheduler Latency 측정](/blog/embedded/rtos/practical-internals/part2-10-scheduler-latency) — 보드에서 지연을 재는 절차
- [Performance Engineering 1-05: 실시간 성능 분석](/blog/embedded/performance-engineering/part1-05-realtime) — 인터럽트가 겹치는 순간을 만들어 재고 계산과 맞춰 보는 예
