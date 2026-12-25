---
title: "실시간 성능 분석 — WCET·Jitter·Deadline Miss 측정"
slug: "embedded/performance-engineering/part1-05-realtime"
date: 2026-04-23T09:05:00
description: "10분 시험에서는 0번이던 데드라인 초과가 태스크 하나의 시작 시점만 달라지자 1,000번에 10번 나옵니다. 무엇을 기록하고, 관측한 최댓값으로 어디까지 말할 수 있는지 실험과 계산으로 정합니다."
series: "Embedded Performance Engineering"
seriesOrder: 5
tags: [realtime, wcet, jitter, deadline, tardiness, cyclictest]
draft: false
topics: ["embedded"]
---

상황을 하나 만들어 봅니다. 책상에서 10분을 돌리자 필터 태스크는 5만 번 돌았고 8 ms 데드라인을 한 번도 넘기지 않았습니다. 그런데 부팅 때 태스크 하나가 시작하는 시점만 바꾸자 1,000번 가운데 10번 늦습니다. 평균은 거의 같습니다.

현장 사례가 아니라 이 글을 위해 QEMU에서 만든 실험입니다. 아래에서 "책상"과 "제품"은 두 가지 시작 조건에 붙인 이름입니다.

이 글이 답할 질문은 하나입니다. **데드라인을 가끔 놓치는 시스템에서는 무엇을 기록하고, 얼마나 재야 "이제 안 놓친다"고 말할 수 있을까요?** 답을 먼저 적으면, 더 오래 재는 것으로는 부족할 때가 있습니다. 태스크가 겹치는 모양과 입력을 일부러 최악으로 만들어 재고, 그 값을 계산과 맞춰 봐야 합니다.

FreeRTOS에서 태스크를 만들고 우선순위를 정해 본 정도면 읽을 수 있습니다. 평균과 분위수가 숨기는 것은 [앞 편](/blog/embedded/performance-engineering/part1-04-statistics)에서 다뤘습니다.

## 먼저 네 가지 시각을 적습니다

태스크가 늦었는지 알려면 시각 네 개가 필요합니다.

- **도착(release):** 일을 시작해도 되는 예정 시각입니다. 주기 태스크라면 주기의 시작입니다.
- **시작:** 태스크의 첫 명령이 실제로 돈 시각입니다.
- **완료:** 일을 끝낸 시각입니다.
- **데드라인:** 도착부터 재서 끝내야 하는 한도입니다.

실시간 성능에서 쓰는 말은 모두 이 네 시각의 차이입니다.

| 이름 | 계산 | 답하는 질문 |
|---|---|---|
| 응답 시간 | 완료 - 도착 | 얼마나 걸렸나 |
| 시작 지연 | 시작 - 도착 | 얼마나 기다렸다 시작했나 |
| release jitter | 시작 지연의 최댓값 - 최솟값 | 시작이 얼마나 흔들리나 |
| 데드라인 초과(deadline miss) | 응답 시간 > 데드라인인 횟수 | 몇 번 늦었나 |
| 늦은 시간(tardiness) | 완료 - 데드라인(늦었을 때만) | 얼마나 늦었나 |

이론 문헌에서 release jitter는 도착한 태스크가 실행 대기 줄에 들어가기까지의 지연만 가리키기도 합니다. 여기서 재는 값은 다른 태스크에 밀린 시간까지 더한 것입니다.

기록하는 코드는 짧습니다. 태스크마다 다음 구조체 하나를 두고 일이 끝날 때 한 번 부릅니다.

```c title="deadline.h"
#include <stdint.h>

typedef struct {
    uint32_t limit_us;                      /* deadline, counted from the planned release */
    uint32_t jobs, miss;
    uint32_t start_min, start_max;          /* how late the job began */
    uint32_t resp_max, tardy_max;           /* release to completion, time past the deadline */
    uint64_t resp_sum;
} deadline_t;

/* Unsigned subtraction stays right when the 32-bit clock wraps. Returns 1 on a miss. */
static inline int deadline_record(deadline_t *d, uint32_t release, uint32_t start, uint32_t done)
{
    uint32_t late = start - release, resp = done - release;

    if (d->jobs++ == 0 || late < d->start_min) d->start_min = late;
    if (late > d->start_max) d->start_max = late;
    if (resp > d->resp_max) d->resp_max = resp;
    d->resp_sum += resp;
    if (resp <= d->limit_us) return 0;
    if (resp - d->limit_us > d->tardy_max) d->tardy_max = resp - d->limit_us;
    d->miss++;
    return 1;
}
```

태스크에서는 이렇게 씁니다. 뒤의 실험에서 쓴 필터 태스크를 줄인 것입니다.

```c
for (TickType_t next = first_release - 12;;) {
    xTaskDelayUntil(&next, 12);             // next is now the planned release tick
    uint32_t release = next * 1000, start = now_us();
    run_filter();
    if (deadline_record(&filter_stat, release, start, now_us())) freeze_trace();
}
```

**도착 시각을 `now_us()`로 읽지 않는다는 점이 중요합니다.** 시작한 뒤에 시계를 읽으면 그 전에 기다린 시간이 사라집니다. 뒤의 실험에서 필터는 최대 3 ms를 기다렸다가 시작했습니다. 시작부터 쟀다면 8.06 ms짜리 응답이 5 ms로 기록되고 데드라인 초과도 0번으로 나왔을 것입니다. `xTaskDelayUntil()`은 `next`를 예정 시각으로 갱신하므로 그 값을 그대로 씁니다. 처음에 한 주기(12 tick)를 빼 두는 것은 첫 호출이 12를 더해 `first_release`에 깨우기 때문입니다.

`now_us()`는 tick과 **같은 시계**에서 만들어야 합니다. 여기서는 tick 수에 1000을 곱하고 SysTick으로 그 아래 자리를 채웁니다. 시작점이 다른 시계를 쓰면 두 시각을 뺄 수 없습니다.

이 방법은 일이 끝난 뒤에 검사합니다. 끝나지 않는 일은 기록되지 않으므로, 멈춘 태스크는 watchdog이 따로 잡아야 합니다.

## 실험 — 10분을 돌려도 안 보이는 초과

우선순위가 다른 태스크 셋을 FreeRTOS에서 돌렸습니다. 필터가 가장 낮습니다.

| 태스크 | 우선순위 | 주기 | 실행 시간 | 데드라인 |
|---|---|---:|---:|---:|
| MOTOR | 높음 | 4 ms | 1 ms | |
| COMM | 중간 | 6 ms | 1 ms, 긴 패킷이면 2 ms | |
| FILTER | 낮음 | 12 ms | 3 ms | 8 ms |

긴 패킷은 50개에 하나꼴로 섞었습니다. 바꾼 것은 **COMM이 처음 도착하는 시점 하나**입니다. 부팅 뒤 센서나 네트워크가 준비되는 순서에 따라 달라지는 값입니다. 이렇게 주기의 시작이 서로 어긋난 정도를 여기서는 위상이라고 부릅니다.

보드가 아니라 QEMU에서 돌렸습니다. `-icount shift=5`로 명령 하나가 가상 시간 32 ns를 쓰게 했으므로 태스크의 실행 시간은 제가 정한 값입니다. 스케줄러와 선점은 실제 FreeRTOS 코드가 합니다. 그래서 볼 것은 **누가 누구를 언제 막는가**이고, µs 값은 보드의 성능이 아닙니다.

| 조건 | 횟수 | 평균 | 최대 | 초과 |
|---|---:|---:|---:|---:|
| 책상: COMM이 필터보다 2 ms 뒤, 12초 | 1,000 | 5,055 µs | 7,051 µs | 0 |
| 책상: 같은 조건, 10분 | 50,000 | 5,075 µs | 7,052 µs | 0 |
| 제품: COMM이 필터와 동시, 12초 | 1,000 | 5,060 µs | 8,061 µs | **10** |
| 제품: 같은 조건, 10분 | 50,000 | 5,090 µs | 9,053 µs | **1,001** |

책상과 제품의 평균은 5~15 µs 차이라 아무것도 알려 주지 않습니다. 책상에서는 시험을 50배로 늘려도 최댓값이 7,051~7,052 µs로 그대로입니다. 모든 패킷을 긴 것으로 바꿔도 최댓값이 7,051 µs였습니다. **이 위상에서는 얼마를 돌려도 데드라인을 넘지 않습니다.**

제품에서는 오래 돌리자 최댓값이 8.06 ms에서 9.05 ms로 커졌습니다. 초과율도 1%에서 2%가 됐습니다. 필터와 함께 도착한 패킷이 길면 늦는데, 긴 패킷은 50개에 하나이기 때문입니다. 12초에 본 최댓값과 비율은 둘 다 작았습니다.

이유는 주기에 있습니다. 4, 6, 12의 최소공배수는 12입니다. 부팅 때 위상이 정해지면 태스크가 겹치는 모양은 12 ms마다 똑같이 되풀이됩니다. 10분 시험은 같은 12 ms를 5만 번 본 것입니다.

아래 그림에서 화살표는 FILTER와 COMM이 도착한 때입니다. 긴 패킷이 온 순간을 그렸습니다. 두 시간표 모두 6 ms까지 FILTER가 일을 거의 끝냈지만 조금 남습니다. 책상에서는 그 뒤에 MOTOR만 끼어들고, 제품에서는 MOTOR와 COMM이 함께 끼어들어 데드라인을 넘깁니다.

![필터가 도착한 뒤의 시간표 두 개. 책상에서는 COMM이 2 ms 뒤에 도착해 필터가 먼저 2 ms를 돌고 7.05 ms에 끝난다. 제품에서는 COMM이 동시에 도착해 필터가 3 ms를 기다렸다 시작하고, 6 ms에 온 다음 MOTOR와 COMM에도 밀려 8.06 ms에 끝나 데드라인을 넘는다](/images/blog/perf-eng/diagrams/part1-05-phase-miss.svg)

### 놓친 순간의 기록이 원인을 알려 줍니다

횟수만 셌다면 "1,000번에 10번 늦다"에서 멈춥니다. 태스크가 바뀔 때마다 시각과 이름을 작은 원형 버퍼에 남기고, **처음 늦은 순간에 기록을 멈추면** 그 직전에 있던 일이 그대로 남습니다. 제품 조건에서 멈춘 기록입니다. 시각은 필터의 도착을 0으로 했고, `M`은 MOTOR, `C`는 COMM, `F`는 FILTER입니다.

```text
     6 us  C
  2004 us  M
  3013 us  C
  3030 us  F
  6006 us  M
  7015 us  C
  8024 us  F
```

긴 패킷을 처리하는 COMM이 2 ms를 먼저 쓰고, MOTOR가 1 ms를 더 가져갔습니다. 필터는 3.03 ms에야 시작했습니다. 6 ms까지 거의 다 했지만 0.03 ms어치가 남았고, 그때 MOTOR와 COMM이 다시 도착해 2 ms를 더 기다렸습니다.

6 ms 직전에 끝났다면 늦지 않았을 일입니다. 실제로 필터를 0.05 ms만 줄이면 이 조건의 최댓값은 5.99 ms가 되고 초과가 사라집니다. 하지만 고친 것이 아닙니다. 같은 필터도 태스크 셋이 동시에 도착하고 긴 패킷이 이어지면 10.03 ms가 걸립니다. 그래서 먼저 볼 것은 COMM의 긴 패킷입니다.

FreeRTOS에서는 `traceTASK_SWITCHED_IN()` 매크로를 정의하면 태스크가 바뀔 때마다 원하는 함수가 불립니다. 뒤의 전체 코드에서 `log_switch()`가 그 함수입니다.

## 오래 재는 대신 최악을 만들어 잽니다

최악의 순간이 언제인지는 1973년에 증명된 결과가 있습니다. Liu와 Layland의 논문 Theorem 1에 따르면 어떤 태스크의 응답이 가장 늦어지는 때(critical instant)는 **자기보다 우선순위가 높은 태스크가 모두 같은 순간에 도착할 때**입니다. 단일 코어에서 서로 독립인 주기 태스크를 고정 우선순위로 돌린다는 조건이 붙습니다.

그래서 시험은 시간을 늘리는 쪽이 아니라 조건을 바꾸는 쪽으로 설계합니다.

1. **입력을 최악으로 고정합니다.** 여기서는 모든 패킷을 긴 것으로 합니다.
2. **위상을 바꿔 가며 다시 시작합니다.** MOTOR 4가지, COMM 6가지로 24가지입니다.
3. 조건마다 겹치는 모양이 몇 번 되풀이될 만큼만 돌립니다. 여기서는 1초입니다.

24가지를 모두 돌리는 데 16초가 걸렸습니다. 최댓값이 큰 순서로 앞의 네 줄입니다.

```text
$ sh sweep.sh | sort -k10nr | head -4
MOTOR 1 COMM 1  jobs 83 avg 10067 max 10080 us, start late 5..6 us, miss 83, tardy max 2080 us
MOTOR 0 COMM 1  jobs 83 avg 10065 max 10077 us, start late 3025..3029 us, miss 83, tardy max 2077 us
MOTOR 1 COMM 0  jobs 83 avg 10065 max 10077 us, start late 3027..3032 us, miss 83, tardy max 2077 us
MOTOR 0 COMM 0  jobs 83 avg 10064 max 10076 us, start late 3024..3028 us, miss 83, tardy max 2076 us
```

맨 윗줄은 셋이 동시에 도착한 위상이 아닙니다. 전환 비용이 없다면 이 위상의 필터는 COMM이 다시 오는 7 ms에 딱 끝납니다. 몇십 µs가 더 걸려 COMM과 MOTOR에 한 번씩 더 밀렸고, 동시에 도착한 `MOTOR 0 COMM 0`과 4 µs 차이인 값이 됐습니다. Theorem 1은 전환 비용을 0으로 보므로 이만한 차이는 순서를 바꿀 수 있습니다. 한 위상만 재지 않고 모두 돌리는 이유이기도 합니다.

**1초짜리 24번이 10분짜리 한 번보다 많은 것을 찾았습니다.** 최댓값은 10.08 ms이고, 24가지 가운데 13가지에서 데드라인을 넘었습니다. 그중 다섯은 긴 패킷이 드물 때 12초를 돌려서는 초과가 0번이던 위상입니다.

장치의 시계가 MCU의 시계와 따로 돈다면 위상은 저절로 조금씩 밀립니다. 이때는 오래 재는 것도 도움이 됩니다. 필요한 시간은 계산할 수 있습니다. 두 시계의 속도 차이가 20 ppm이면 6 ms를 한 바퀴 밀리는 데 0.006 / 0.00002 = 300초가 걸립니다. 그동안 긴 패킷도 알맞은 순간에 겹쳐야 하므로 실제로는 이보다 훨씬 길게 잡습니다.

## 계산한 상한과 맞춰 봅니다

위상을 다 돌려 봤다고 끝은 아닙니다. 이 실험은 모든 태스크가 1 ms tick에 맞춰 도착하므로 24가지가 전부였습니다. 인터럽트가 깨우는 태스크는 tick 사이에도 도착하고, 태스크가 늘면 조합도 감당할 수 없게 늘어납니다.

 고정 우선순위 스케줄러에서는 최악의 응답 시간을 계산할 수 있습니다. 응답 시간 분석(RTA, Response Time Analysis)입니다.

$$R_i = C_i + B_i + \sum_{j \in hp(i)} \left\lceil \frac{R_i}{T_j} \right\rceil \cdot C_j$$

말로 풀면 이렇습니다. 태스크 $i$의 응답 시간 $R_i$는 자기 실행 시간 $C_i$, 낮은 우선순위 태스크가 잠금을 쥐고 있어 기다리는 시간 $B_i$, 그리고 그동안 도착하는 더 높은 태스크들의 실행 시간을 모두 더한 값입니다. $B_i$는 낮은 태스크들의 critical section 가운데 $i$를 막을 수 있는 가장 긴 것으로 잡습니다(priority ceiling을 쓸 때).

$hp(i)$는 $i$보다 우선순위가 높은 태스크들이고 $T_j$는 그 태스크의 주기입니다. $\lceil R_i / T_j \rceil$은 나눈 값을 올림한 것으로, $R_i$ 동안 태스크 $j$가 몇 번 도착하는지 셉니다. 응답이 7 ms이고 주기가 4 ms라면 2번입니다. $R_i$가 양쪽에 있으므로 $C_i + B_i$에서 시작해 값이 바뀌지 않을 때까지 되풀이합니다.

이 식은 단일 코어에서 완전 선점으로 돌고, 데드라인이 주기보다 길지 않으며, 태스크가 도착하자마자 실행 대기 줄에 들어가고, 실행 도중 스스로 잠들지 않는다고 가정합니다. 인터럽트와 태스크 전환 시간도 식에 따로 없으므로 $C$에 더하거나 높은 태스크로 넣습니다.

```python title="rta.py"
import math

def rta(C, higher, B=0):                 # higher: [(C, T), ...] of the higher-priority tasks
    r, steps = C + B, []
    while not steps or r != steps[-1]:
        steps.append(r)
        r = C + B + sum(math.ceil(r / T) * c for c, T in higher)
    return steps

print("long packets  ", rta(3, [(1, 4), (2, 6)]))
print("split         ", rta(3, [(1, 4), (1, 6)]))
print("split + 0.02  ", [round(x, 2) for x in rta(3.02, [(1.02, 4), (1.02, 6)])])
```

```text
$ python3 rta.py
long packets   [3, 6, 7, 9, 10]
split          [3, 5, 6]
split + 0.02   [3.02, 5.06, 6.08, 7.1]
```

더 높은 태스크들의 사용률 합이 100% 이상이면 이 반복은 끝나지 않습니다. 실제로 쓸 때는 `r`이 데드라인을 넘는 순간 멈추고 "늦는다"고 판정합니다.

첫 줄이 지금의 설정입니다. 3에서 시작해 10에서 멈췄으므로 필터의 최악 응답은 10 ms입니다. 데드라인 8 ms를 넘으니 **태스크가 나쁘게 겹치면 늦는다는 것을 돌려 보기 전에 알 수 있었습니다.** 제품이 그런 위상으로 부팅할지는 계산이 알려 주지 않습니다. 부팅할 때마다 위상을 고정할 수 없다면, 언젠가 늦는다고 보고 고칩니다.

실험에서 찾은 최댓값 10.08 ms와도 맞습니다. 남는 0.08 ms는 식에 넣지 않은 tick 처리와 태스크 전환입니다.

계산값과 측정값이 어긋나면 그 방향이 단서가 됩니다.

| 결과 | 뜻 | 할 일 |
|---|---|---|
| 측정 ≈ 계산 | 모델이 시스템을 설명함 | 계산값을 데드라인과 비교 |
| 측정 > 계산 | 식에 빠진 것이 있음 | 인터럽트, 잠금, tick·전환 시간을 찾아 넣음 |
| 측정 < 계산 | 최악의 겹침을 아직 못 만들었거나 $C$를 크게 잡음 | 계산값을 믿고, 시험 조건을 다시 봄 |

CPU 사용률만으로 판정하는 더 간단한 식도 있습니다. 위 논문의 Theorem 5에 따르면 사용률의 합이 $n(2^{1/n} - 1)$ 이하면 모든 태스크가 제때 끝납니다. 태스크 셋이면 0.780입니다. 이 식은 데드라인이 주기와 같고 주기가 짧은 태스크의 우선순위가 높다는 전제를 둡니다. 필터의 데드라인은 주기보다 짧은 8 ms이므로 여기서는 쓸 수 없습니다. 반대로 이 값을 넘었다고 꼭 늦는 것도 아닙니다. 이 태스크 셋의 사용률은 1/4 + 2/6 + 3/12 = 0.833으로 0.780을 넘습니다. 그래도 데드라인이 주기와 같은 12 ms였다면 필터의 최악 응답 10 ms는 제때 끝나는 값입니다. 잠금까지 넣은 계산 예는 [Practical RTOS Internals 1-10](/blog/embedded/rtos/practical-internals/part1-10-realtime-analysis)에 있습니다.

### 고친 뒤에 같은 시험을 다시 합니다

긴 패킷의 뒤쪽 1 ms를 필터보다 낮은 태스크로 옮겼습니다. COMM은 언제나 1 ms만 쓰고, 나머지는 더 높은 태스크가 모두 쉴 때 처리됩니다.

계산에서는 함정이 하나 나옵니다. 둘째 줄의 답은 6 ms입니다. 그런데 셋째 줄처럼 실행 시간마다 0.02 ms만 더해도 7.1 ms가 됩니다. 6 ms는 COMM이 다시 도착하는 순간이라, **조금이라도 늦으면 1 ms를 통째로 더 기다리기** 때문입니다. 계산값이 어떤 주기의 배수에 딱 걸리면 tick과 전환 시간을 넣어 다시 계산합니다.

같은 24가지 시험을 되풀이한 결과의 최댓값은 7,064 µs이고 초과는 0번입니다. 계산한 7.1 ms 안에 들고, 데드라인까지 0.9 ms가 남습니다. 0.02 ms는 넉넉하게 잡은 어림값입니다. 실험에서는 실행 한 번에 약 0.013 ms가 붙었고, 이 비용이 0.2 ms가 될 때까지는 계산값이 8 ms를 넘지 않습니다.

그래서 **이 실험의 실행 시간과 주기가 지켜지는 한** "안 놓친다"고 말할 근거가 있습니다. 보드에서는 실행 시간과 이 비용을 다시 구해야 합니다. 옮긴 일은 사라지지 않았으므로, 뒤로 미룬 1 ms에도 데드라인이 있다면 그 태스크도 같은 식으로 확인합니다.

## 관측한 최댓값으로 말할 수 있는 것

실험에서 얻은 숫자마다 할 수 있는 말이 다릅니다.

| 가진 것 | 할 수 있는 말 | 할 수 없는 말 |
|---|---|---|
| 10분 동안 초과 0번 | 이 위상과 입력에서는 늦지 않았다 | 제품에서도 늦지 않는다 |
| 최악 입력과 모든 위상에서 잰 최댓값 | 시험한 조합에서는 이보다 늦지 않았다 | 시험하지 않은 겹침도 같다 |
| 근거 있는 $C$로 계산한 상한 | 가정이 맞는 한 모든 겹침에서 이 안에 끝난다 | 가정이 깨져도 끝난다 |

첫 줄을 확률로 바꾸고 싶을 때도 조심합니다. 실패 확률이 같은 시험을 서로 독립으로 N번 해서 0번 실패했다면, 실패율은 95% 신뢰 수준에서 약 3/N 이하라고 말합니다([Eypasch 외, 1995](https://pmc.ncbi.nlm.nih.gov/articles/PMC2550668)). 5만 번이면 0.006%입니다. 그런데 제품 조건에서 10분을 돌리면 50,000번 가운데 1,001번, 2%가 늦습니다.

이 식은 시험한 조건의 실패율만 말해 줍니다. 5만 번은 모두 책상의 위상 하나에서 나왔고, 제품에서 생기는 다른 위상은 한 번도 뽑히지 않았습니다.

관측한 최댓값에 1.5를 곱해 상한이라고 부르는 것도 근거가 없습니다. 책상의 7.05 ms에 1.5를 곱하면 이번에는 우연히 10.08 ms를 넘지만, 다른 시스템에서도 그럴 이유는 없습니다.

### 실행 시간 C는 어디서 오나

계산의 가장 약한 고리는 $C$입니다. 실험에서는 제가 정한 값이지만 제품에서는 태스크마다 **최악 실행 시간**(WCET, Worst-Case Execution Time)을 알아야 합니다. 구하는 방법은 넷으로 나눌 수 있습니다. 앞의 둘은 [Wilhelm 외의 조사 논문](https://www.es.mdu.se/pdf_publications/1258.pdf) 2.2절의 분류이고, 뒤의 둘은 거기서 갈라져 나온 방법입니다.

| 방법 | 하는 일 | 결과 |
|---|---|---|
| 정적 분석 | 실행하지 않고, 가능한 경로 전체와 하드웨어 모델을 합침 | 넘지 않는다고 보장하는 상한. 모델과 루프 상한이 맞아야 함 |
| 끝에서 끝까지 측정 | 입력을 넣고 시간을 잼 | 최악의 입력을 안다면 한 번으로 충분하지만 대개는 모름. 그러면 추정값 |
| 혼합(hybrid) | 짧은 코드 조각을 재고, 경로는 정적으로 합침 | 조각마다 잰 값이 최악이 아니면 안전하지 않음 |
| 확률적(pWCET) | 어떤 시간을 넘을 확률의 상한을 분포로 냄 | 측정이 미래의 운용 조건을 대표해야 유효 |

같은 논문 6절은 정적 분석 도구로 AbsInt의 aiT와 Tidorum의 Bound-T 등을 소개합니다. 확률적 방법은 [Davis와 Cucu-Grosjean의 조사 논문](https://www-users.york.ac.uk/~rd17/papers/LITESProbabilisticTiming.pdf)이 정리했고, 측정이 운용 조건을 대표하는지가 핵심 과제라고 적습니다. 입력 길이와 루프 횟수를 묶어 $C$를 준비하는 과정은 [Modern Embedded Recipes 8-12](/blog/embedded/modern-recipes/part8-12-wcet-analysis)에서 다룹니다.

어디까지 근거를 갖출지는 늦었을 때의 결과로 정합니다. 한 번 늦으면 시스템이 실패하는 **hard real-time**이라면 상한과 그 가정을 보고합니다. 늦어도 품질만 떨어지는 **soft real-time**이라면 분위수와 최댓값, 초과 횟수, 잰 시간과 조건을 보고합니다.

## 보드로 옮길 때

QEMU에서 정한 값을 제품에서는 하나씩 찾아 넣어야 합니다. 다음 표의 빈칸이 남아 있으면 계산값도 아직 상한이 아닙니다.

| 식의 항 | 제품에서 값을 얻는 곳 |
|---|---|
| 더 높은 태스크와 모든 ISR의 실행 시간 | 위 네 방법. ISR도 우선순위가 높은 태스크처럼 넣음 |
| 막히는 시간 $B$ | 낮은 태스크가 가장 오래 쥐는 잠금, 가장 긴 critical section |
| 인터럽트 진입 | Cortex-M4 TRM(Arm 100166_0001_00) 3.9.1: 대기 상태가 없는 메모리에서 최대 12 cycle. 168 MHz면 71 ns. FPU 문맥이 살아 있고 lazy stacking을 껐다면 최대 29 cycle. flash 대기 상태가 있으면 늘어남 |
| tick과 태스크 전환 | 보드에서 측정 |
| 출력 장치에 쓰는 시간 | 주변장치 데이터시트 |

이벤트가 온 뒤 태스크가 실행 대기 줄에 들어가기까지 늦어질 때도 있습니다. 1 kHz tick으로 이벤트를 확인하는 태스크는 이벤트가 tick 직후에 오면 다음 tick까지 최대 1 ms를 기다립니다. 분석하는 태스크 자신의 지연이면 응답 시간에 그대로 더합니다. 더 높은 태스크의 지연 $J_j$라면 식의 올림 안에 $\lceil (R_i + J_j)/T_j \rceil$로 넣습니다. 한 번 더 끼어들 수 있기 때문입니다.

측정할 때 조심할 것은 네 가지입니다.

- **시계:** 아래 전체 코드의 `now_us()`는 tick과 SysTick만 읽으므로 Cortex-M 보드로 옮기기 쉽습니다. 상수 25와 24999를 보드의 클록에 맞춥니다. 실행 중에 클록을 바꾸는 시스템이라면 바뀌지 않는 타이머를 씁니다.
- **기록하는 비용:** 데드라인을 검사하는 자리에서 `printf`를 부르지 않습니다. 115200 baud(8N1)에서는 한 글자가 10비트이므로 20글자를 내보내는 데만 200 / 115200 = 1.74 ms가 걸립니다. UART로 나가는 `printf`가 측정을 바꾸는 문제는 [1-03](/blog/embedded/performance-engineering/part1-03-measurement)에서도 다뤘습니다. 메모리에 남겼다가 나중에 꺼냅니다.
- **실제 부하:** DMA, 인터럽트, 무선처럼 제품에서 켜지는 것을 모두 켭니다. 캐시와 버스 경쟁은 QEMU가 흉내 내지 않으므로 보드에서만 보입니다.
- **시간에 따른 변화:** 온도와 클록을 같은 시간축에 함께 적습니다. 부하가 바뀌는 시험이라면 결과를 시간대별로 나눠 봅니다([1-04](/blog/embedded/performance-engineering/part1-04-statistics)). 뒤로 갈수록 느려졌다면 [발열 제한](/blog/embedded/performance-engineering/part3-10-thermal)부터 의심합니다.

## Linux라면 cyclictest부터

Linux에서는 `cyclictest`가 앞의 시작 지연을 대신 재 줍니다. 주기 스레드를 정한 시각에 깨우고, 얼마나 늦게 깨어났는지 셉니다.

```bash
cyclictest -m -t1 -p80 -i1000 -l30000 -q
# load, in another shell: stress-ng --cpu 4 --timeout 40s
```

Debian 13 가상 머신(QEMU HVF, 커널 6.12.116)에서 30초씩 네 번 돌린 결과입니다. PREEMPT_RT 커널이 아니고 호스트에서 다른 가상 머신도 돌고 있었으므로, 실시간 Linux의 성능으로 읽지 않습니다.

| 조건 | 평균 | 최대 |
|---|---:|---:|
| 부하 없음, 1회 | 290 µs | 13,490 µs |
| 부하 없음, 2회 | 439 µs | 34,040 µs |
| `stress-ng --cpu 4`, 1회 | 733 µs | 125,767 µs |
| `stress-ng --cpu 4`, 2회 | 106 µs | 50,478 µs |

같은 조건인데도 최댓값이 2.5배씩 다릅니다. 여기서도 `Max`는 그 30초의 최댓값이지 상한이 아닙니다. 그리고 `cyclictest`가 재는 것은 깨어나기까지입니다. 내 코드가 끝난 시각은 앞의 방법으로 따로 재야 합니다. PREEMPT_RT가 무엇을 바꾸는지, 지연의 원인을 어떻게 찾는지는 [Practical RTOS Internals 5-07](/blog/embedded/rtos/practical-internals/part5-07-preempt-rt-linux)에서 다룹니다.

## 전체 코드로 재현하기

돌려 보지 않는다면 [정리](#정리)로 넘어가도 됩니다. `deadline.h`, `rta.py`와 아래 파일을 한 폴더에 둡니다. Arm GNU Toolchain 14.2.Rel1, FreeRTOS-Kernel V11.3.3, QEMU 11.2.0에서 확인했습니다. 컴파일러 버전이 다르면 명령 수가 달라져 숫자가 조금 바뀝니다. 같은 도구로 돌려도 1~2 µs는 달라질 수 있습니다.

```bash
git clone --depth 1 -b V11.3.3 https://github.com/FreeRTOS/FreeRTOS-Kernel
export KERNEL=$PWD/FreeRTOS-Kernel
sh run.sh -DP_MOTOR=2 -DP_COMM=2                    # desk: no miss
sh run.sh -DP_MOTOR=2 -DP_COMM=0                    # product: 10 misses and the trace
sh sweep.sh | sort -k10nr | head -4                 # worst input, 24 phases
sh sweep.sh -DSPLIT | sort -k10nr | head -4         # after the fix
```

10분 시험은 첫 명령에 `-DSECONDS=600`을 더합니다. 제 PC에서는 1분 30초쯤 걸렸습니다.

<details>
<summary>phase.c — 태스크 셋과 기록</summary>

`M`과 `C`의 위상은 빌드할 때 정합니다. `log_switch()`는 커널이 태스크를 바꿀 때마다 부릅니다.

```c title="phase.c"
#include <stdio.h>
#include <stdlib.h>
#include "FreeRTOS.h"
#include "task.h"
#include "deadline.h"

#ifndef P_MOTOR
#define P_MOTOR 0                            /* first release after boot, in ms */
#endif
#ifndef P_COMM
#define P_COMM 0
#endif
#ifndef LONG_EVERY
#define LONG_EVERY 50                       /* about one long packet in this many */
#endif
#ifndef SECONDS
#define SECONDS 12
#endif

#define SYST_VAL (*(volatile uint32_t *)0xE000E018)
#define ICSR     (*(volatile uint32_t *)0xE000ED04)

uint32_t now_us(void)                       /* RTOS tick + SysTick counter */
{
    uint32_t tick, val, pending;
    do {
        tick = xTaskGetTickCountFromISR();
        val = SYST_VAL;
        pending = (ICSR >> 26) & 1;         /* tick happened, kernel has not counted it */
        if (pending) val = SYST_VAL;
    } while (tick != xTaskGetTickCountFromISR());
    return (tick + pending) * 1000 + (24999 - val) / 25;
}

static struct { uint32_t us; char who; } ring[32];
static unsigned ring_n, frozen;

void log_switch(const char *name)           /* called by the kernel at every task switch */
{
    if (frozen) return;
    ring[ring_n % 32].us = now_us();
    ring[ring_n++ % 32].who = name[0];
}

static void busy_ms(uint32_t ms)            /* 31,250 instructions are 1 ms here */
{
    uint32_t n = ms * 15625;
    __asm volatile("1: subs %0, #1\n bne 1b" : "+r"(n) : : "cc");
}

#define T0 64                               /* tick where the schedule begins */
static deadline_t filter_stat = { .limit_us = 8000 };
static uint32_t miss_release;
static TaskHandle_t tail;

static void motor_task(void *arg)            /* every 4 ms, runs 1 ms */
{
    (void)arg;
    vTaskDelay(T0 - 1);
    for (TickType_t next = T0 + P_MOTOR - 4;;) {
        xTaskDelayUntil(&next, 4);
        busy_ms(1);
    }
}

static void comm_task(void *arg)            /* every 6 ms, runs 1 ms, or 2 ms on a long packet */
{
    uint32_t x = 1;
    (void)arg;
    vTaskDelay(T0 - 1);
    for (TickType_t next = T0 + P_COMM - 6;;) {
        xTaskDelayUntil(&next, 6);
        busy_ms(1);
        x = x * 1103515245 + 12345;
        if (LONG_EVERY == 0 || (x >> 16) % LONG_EVERY) continue;
#ifdef SPLIT
        xTaskNotifyGive(tail);              /* the second half runs below FILTER */
#else
        busy_ms(1);
#endif
    }
}

static void filter_task(void *arg)          /* every 12 ms, runs 3 ms, must finish in 8 ms */
{
    (void)arg;
    vTaskDelay(T0 - 1);
    for (TickType_t next = T0 - 12;;) {
        xTaskDelayUntil(&next, 12);
        uint32_t release = next * 1000, start = now_us();
        busy_ms(3);
        if (deadline_record(&filter_stat, release, start, now_us()) && !frozen) {
            frozen = 1;                     /* keep the switches that led to the first miss */
            miss_release = release;
        }
    }
}

static void tail_task(void *arg)
{
    (void)arg;
    for (;;) {
        ulTaskNotifyTake(pdFALSE, portMAX_DELAY);
        busy_ms(1);
    }
}

static void report_task(void *arg)
{
    const deadline_t *d = &filter_stat;
    (void)arg;
    vTaskDelay(T0 + SECONDS * 1000);
    printf("jobs %lu avg %lu max %lu us, start late %lu..%lu us, miss %lu, tardy max %lu us\n",
           d->jobs, (uint32_t)(d->resp_sum / d->jobs), d->resp_max,
           d->start_min, d->start_max, d->miss, d->tardy_max);
    for (unsigned i = ring_n > 32 ? ring_n - 32 : 0; frozen && i < ring_n; i++) {
        int32_t us = (int32_t)(ring[i % 32].us - miss_release);
        if (us >= 0) printf("%6ld us  %c\n", us, ring[i % 32].who);
    }
    exit(0);
}

void vApplicationIdleHook(void) { __asm volatile("wfi"); }

int main(void)
{
    xTaskCreate(report_task, "report", 512, NULL, 5, NULL);
    xTaskCreate(motor_task, "MOTOR", 128, NULL, 4, NULL);
    xTaskCreate(comm_task, "COMM", 128, NULL, 3, NULL);
    xTaskCreate(filter_task, "FILTER", 128, NULL, 2, NULL);
    xTaskCreate(tail_task, "tail", 128, NULL, 1, &tail);
    vTaskStartScheduler();
}
```

</details>

<details>
<summary>나머지 파일 — 설정, 시작 코드, 링커 스크립트, 실행 스크립트</summary>

`traceTASK_SWITCHED_IN()`을 정의하는 곳이 `FreeRTOSConfig.h`의 마지막 줄입니다.

```c title="FreeRTOSConfig.h"
#include <stdint.h>
extern uint32_t now_us(void);
extern void log_switch(const char *name);
#define configCPU_CLOCK_HZ              25000000UL   /* mps2-an385 */
#define configTICK_RATE_HZ              1000
#define configMAX_PRIORITIES            6
#define configMINIMAL_STACK_SIZE        128
#define configTOTAL_HEAP_SIZE           (32 * 1024)
#define configMAX_TASK_NAME_LEN         8
#define configUSE_TASK_NOTIFICATIONS    1
#define configTICK_TYPE_WIDTH_IN_BITS   TICK_TYPE_WIDTH_32_BITS
#define configUSE_PREEMPTION            1
#define configUSE_IDLE_HOOK             1
#define configUSE_TICK_HOOK             0
#define configKERNEL_INTERRUPT_PRIORITY         0xE0
#define configMAX_SYSCALL_INTERRUPT_PRIORITY    0x40
#define configCHECK_HANDLER_INSTALLATION        0
#define INCLUDE_xTaskDelayUntil         1
#define INCLUDE_vTaskDelay              1
#define traceTASK_SWITCHED_IN()         log_switch(pxCurrentTCB->pcTaskName)
```

```asm title="start.S"
    .syntax unified
    .thumb
    .section .vectors, "a"
    .word __StackTop, _start, hang, hang, hang, hang, hang, 0, 0, 0, 0
    .word vPortSVCHandler, hang, 0, xPortPendSVHandler, xPortSysTickHandler
    .text
    .thumb_func
hang: b hang
```

```text title="phase.ld"
MEMORY { FLASH (rx) : ORIGIN = 0, LENGTH = 256K  RAM (rwx) : ORIGIN = 0x20000000, LENGTH = 256K }
ENTRY(_start)
SECTIONS {
  .text : { KEEP(*(.vectors)) *(.text*) KEEP(*(.init)) KEEP(*(.fini)) *(.rodata*) *(.ARM.*) } > FLASH
  .data : { *(.data*) } > RAM
  .bss : { __bss_start__ = .; *(.bss*) *(COMMON) __bss_end__ = .; end = .; __end__ = .; } > RAM
  __StackTop = ORIGIN(RAM) + LENGTH(RAM);
}
```

```bash title="run.sh"
#!/bin/sh
# usage: run.sh [-DP_MOTOR=1 -DP_COMM=2 ...]
P=$KERNEL/portable; O=$(mktemp -d)
arm-none-eabi-gcc -O2 -Wall -Wextra -Wno-format -mcpu=cortex-m3 -mthumb "$@" -I. -I$KERNEL/include -I$P/GCC/ARM_CM3 \
  phase.c start.S $KERNEL/tasks.c $KERNEL/list.c $KERNEL/queue.c $P/GCC/ARM_CM3/port.c $P/MemMang/heap_4.c \
  --specs=rdimon.specs -T phase.ld -o $O/phase.elf &&
qemu-system-arm -M mps2-an385 -nographic -monitor none -serial none -semihosting -icount shift=5,sleep=off -kernel $O/phase.elf
```

```bash title="sweep.sh"
#!/bin/sh
# usage: sweep.sh [-DSPLIT]   worst input, every phase in 1 ms steps, 1 s each
for m in 0 1 2 3; do for c in 0 1 2 3 4 5; do
  printf 'MOTOR %s COMM %s  ' $m $c
  sh run.sh -DP_MOTOR=$m -DP_COMM=$c -DLONG_EVERY=1 -DSECONDS=1 "$@" | head -1
done; done
```

</details>

## 정리

- 태스크마다 도착·시작·완료 시각을 남깁니다. 도착은 예정 시각을 쓰고, 처음 늦은 순간의 태스크 전환 기록을 멈춰 둡니다.
- 위상이 고정된 시스템에서는 오래 재도 같은 겹침만 봅니다. 10분에 0번이던 초과가 위상 하나를 바꾸자 12초에 10번 나왔습니다.
- 입력을 최악으로 고정하고 위상을 바꿔 가며 짧게 여러 번 잽니다.
- 계산한 상한과 맞춰 봅니다. 측정이 계산보다 크면 식에 빠진 것이 있습니다. 계산값이 주기의 배수에 걸리면 tick과 전환 시간을 넣어 다시 계산합니다.
- 관측한 최댓값은 시험한 조건의 최댓값입니다. "안 놓친다"고 말하려면 근거 있는 실행 시간으로 계산한 상한이 필요합니다.

다음 편은 [벤치마킹 기초](/blog/embedded/performance-engineering/part1-06-benchmark)입니다. 코드를 고친 전후를 비교할 때 결과를 다시 얻을 수 있게 재는 방법을 다룹니다.

## 관련 항목

- [1-04: 통계적 분석](/blog/embedded/performance-engineering/part1-04-statistics) — 평균과 분위수가 숨기는 꼬리, 필요한 표본 수
- [3-05: 인터럽트 지연 시간](/blog/embedded/performance-engineering/part3-05-interrupt-latency) — 식에 넣을 인터럽트 진입과 마스킹 구간
- [Practical RTOS Internals 1-10: 실시간성 분석](/blog/embedded/rtos/practical-internals/part1-10-realtime-analysis) — 잠금을 넣은 응답 시간 계산
- [Modern Embedded Recipes 8-12: WCET 분석 준비](/blog/embedded/modern-recipes/part8-12-wcet-analysis) — 입력 상한과 경로별 실행 시간

## 참고 자료

- C. L. Liu, J. W. Layland, "Scheduling Algorithms for Multiprogramming in a Hard-Real-Time Environment," *JACM* 20(1), 1973, pp.46-61 ([PDF](https://www.cis.upenn.edu/~lee/07cis505/Lec/liu73scheduling.pdf)) — Theorem 1, 5
- N. Audsley et al., "Applying New Scheduling Theory to Static Priority Pre-emptive Scheduling," *Software Engineering Journal*, 1993, pp.284-292 ([York 목록](https://www.cs.york.ac.uk/rts/publications/Audsley1993.html)) — 응답 시간 식 (1)~(3)과 $B_i$, release jitter
- R. Wilhelm et al., "The Worst-Case Execution-Time Problem—Overview of Methods and Survey of Tools," *ACM TECS* 7(3), 2008 ([PDF](https://www.es.mdu.se/pdf_publications/1258.pdf)) — 2.2절, 4절, 6절
- R. I. Davis, L. Cucu-Grosjean, "A Survey of Probabilistic Timing Analysis Techniques for Real-Time Systems," *LITES* 6(1), 2019 ([PDF](https://www-users.york.ac.uk/~rd17/papers/LITESProbabilisticTiming.pdf))
- FreeRTOS-Kernel V11.3.3: [`xTaskDelayUntil()`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.3.3/tasks.c#L2414)
- QEMU v11.2.0: [`-icount` 설명](https://github.com/qemu/qemu/blob/v11.2.0/qemu-options.hx#L5367)
- E. Eypasch et al., "Probability of adverse events that have not yet occurred," *BMJ* 311, 1995 ([PMC](https://pmc.ncbi.nlm.nih.gov/articles/PMC2550668)) — 0번 실패했을 때의 95% 상한 3/n
- Cortex-M4 Technical Reference Manual(Arm 100166_0001_00, 옛 번호 DDI 0439) 3.9.1
- 더 읽을 것: [Linux PREEMPT_RT 동작 원리](https://docs.kernel.org/core-api/real-time/theory.html) — 높은 우선순위 스레드의 지연을 줄이는 방법, [`rtla timerlat hist`](https://docs.kernel.org/tools/rtla/rtla-timerlat-hist.html) — 깨어나는 지연을 히스토그램으로 보는 커널 도구
