---
title: "성능 지표 정의 — Latency·Throughput·Utilization 분석"
slug: "embedded/performance-engineering/part1-02-metrics"
date: 2026-04-23T09:02:00
description: "CPU 사용률은 50%인데 메시지가 늦거나 사라집니다. 처리량, 사용률, 응답 시간, 큐 길이, 유실이 같은 상황을 어떻게 다르게 말하는지 시뮬레이션으로 보고, 증상마다 먼저 볼 지표를 고릅니다."
series: "Embedded Performance Engineering"
seriesOrder: 2
tags: [performance, latency, throughput, utilization, jitter, deadline]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **지표 하나로는 성능을 말할 수 없습니다.** 평균 사용률이 같아도 일이 몰려서 오면 가장 늦은 응답이 20배 길어지고, 메시지를 잃으면 오히려 응답 시간이 좋아 보입니다. 처리량, 사용률, 응답 시간의 분포, 큐의 최대 길이, 유실을 함께 봅니다.

## 어떤 문제를 푸는가

센서 메시지를 받아 플래시에 적는 게이트웨이가 있습니다. 메시지는 1초에 1,000개 오고, 하나를 처리하는 데 0.5 ms가 걸립니다. 받은 지 5 ms 안에 처리해야 합니다. CPU 사용률을 재니 50%입니다. 절반이 놀고 있으니 충분해 보입니다.

그런데 현장에서 "메시지가 늦고, 가끔 사라진다"는 신고가 옵니다. 사용률이 50%인데 어떻게 그럴 수 있을까요? 잰 값은 맞습니다. 다만 **사용률은 "늦었나"에 답하는 숫자가 아닙니다.**

이 글은 같은 게이트웨이를 여러 지표로 보면서, 각 지표가 무엇에 답하고 무엇을 감추는지 정리합니다. 지표를 고른 뒤 어떻게 정확히 잴지는 [1-03](/blog/embedded/performance-engineering/part1-03-measurement)에서 다룹니다.

## 지표마다 답하는 질문이 다릅니다

먼저 이 글에서 쓸 말을 정합니다. 오른쪽 열이 그 지표로 답할 수 있는 질문입니다.

| 지표 | 뜻 | 답하는 질문 |
|---|---|---|
| 처리량(throughput) | 단위 시간에 끝낸 일의 수. 개/s, MB/s, 프레임/s | 들어오는 만큼 해내고 있나 |
| 사용률(utilization) | 잰 시간 가운데 일한 시간의 비율 | 자원이 얼마나 남았나 |
| 처리 시간(service time) | 일을 시작해서 끝낼 때까지 | 코드가 얼마나 걸리나 |
| 응답 시간(response time) | 도착해서 끝날 때까지. 기다린 시간 + 처리 시간 | 요청한 쪽이 얼마나 기다렸나 |
| 큐의 최대 길이 | 가장 많이 밀렸을 때의 개수 | 버퍼가 얼마나 필요한가 |
| 유실 | 버린 일의 수 | 빠뜨린 것이 있나 |

지연 시간(latency)이라는 말은 처리 시간을 뜻하기도 하고 응답 시간을 뜻하기도 합니다. 보고서에는 **어디서 시작해 어디서 끝나는 시간인지** 적습니다. 이 글에서는 응답 시간과 처리 시간으로 나눠 씁니다.

응답 시간은 일마다 다르므로 값 하나가 아니라 분포로 봅니다. 작은 값부터 세웠을 때의 자리로 적습니다.

| 표기 | 뜻 |
|---|---|
| p50(중앙값) | 절반은 이보다 빠름 |
| p99 | 100개 중 1개는 이보다 느림 |
| p99.9 | 1,000개 중 1개는 이보다 느림 |
| max | 이번에 잰 것 가운데 가장 느림. 앞으로도 이보다 느리지 않다는 보장은 아님 |

## 같은 50%, 다른 결과

게이트웨이를 흉내 내는 프로그램입니다. 태스크 하나가 큐에서 메시지를 꺼내 처리합니다. 시간은 모두 계산으로 정하므로 어느 컴퓨터에서 돌려도 결과가 같습니다. 볼 곳은 끝의 아홉 줄입니다. 바꾸는 것은 메시지가 오는 모양, 큐의 크기, 태스크가 막히는 시간, 묶어서 처리하는 방법입니다.

```python title="gateway.py"
# gateway.py - one task takes messages from a queue; same load, different arrivals
from collections import deque

END = 10_000_000                                  # 10 s, in microseconds
DEADLINE = 5_000

def steady():   return [t for t in range(0, END, 1000)]
def bursts():   return [t for t in range(0, END, 20_000) for _ in range(20)]

def run(name, arrivals, depth=10**9, fixed=400, each=100, batch=1, drain=False, stall=0):
    waiting, i, now = deque(), 0, 0
    need = 1 if drain else batch                  # drain: take what is there, do not wait for more
    response, windows, lost, peak = [], [0] * (END // 10_000 + 10), 0, 0
    next_stall = 500_000 if stall else END * 2
    while i < len(arrivals) or waiting:
        if len(waiting) < need and i < len(arrivals):
            now = max(now, arrivals[i])           # sleep until the next message
        if now >= next_stall:                     # the task is blocked, not running
            now, next_stall = now + stall, next_stall + 1_000_000
        while i < len(arrivals) and arrivals[i] <= now:
            if len(waiting) < depth:
                waiting.append(arrivals[i])
            else:
                lost += 1                         # queue full
            i += 1
        peak = max(peak, len(waiting))
        if len(waiting) < need and i < len(arrivals): continue
        group = [waiting.popleft() for _ in range(min(batch, len(waiting)))]
        cost = fixed + each * len(group)
        for t in range(now, now + cost, 100):     # busy time per 10 ms window
            windows[t // 10_000] += 100
        now += cost
        response += [now - t for t in group]
    response.sort()
    n = len(response)
    p = lambda q: response[min(n - 1, int(n * q))] / 1000
    print(f"{name:16} {n / 10:5.0f}/s  busy {sum(windows) / END:4.0%} worst 10 ms {max(windows) / 100:3.0f}%"
          f"  avg {sum(response) / n / 1000:5.2f} p50 {p(.5):5.1f} p99 {p(.99):5.1f} max {response[-1] / 1000:5.1f} ms"
          f"  late {sum(r > DEADLINE for r in response):4}  peak {peak:2}  lost {lost}")

run("steady", steady())
run("bursts", bursts())
run("bursts, queue 8", bursts(), depth=8)
run("bursts, queue 12", bursts(), depth=12)
run("steady, stalls", steady(), stall=15_000)
run("steady, batch 8", steady(), batch=8)
run("bursts, batch 8", bursts(), batch=8)
run("steady, take all", steady(), batch=20, drain=True)
run("bursts, take all", bursts(), batch=20, drain=True)
```

```text
$ python3 gateway.py
steady            1000/s  busy  50% worst 10 ms  50%  avg  0.50 p50   0.5 p99   0.5 max   0.5 ms  late    0  peak  1  lost 0
bursts            1000/s  busy  50% worst 10 ms 100%  avg  5.25 p50   5.5 p99  10.0 max  10.0 ms  late 5000  peak 20  lost 0
bursts, queue 8    400/s  busy  20% worst 10 ms  40%  avg  2.25 p50   2.5 p99   4.0 max   4.0 ms  late    0  peak  8  lost 6000
bursts, queue 12   600/s  busy  30% worst 10 ms  60%  avg  3.25 p50   3.5 p99   6.0 max   6.0 ms  late 1000  peak 12  lost 4000
steady, stalls    1000/s  busy  50% worst 10 ms 100%  avg  0.73 p50   0.5 p99  11.0 max  15.5 ms  late  210  peak 16  lost 0
steady, batch 8   1000/s  busy  15% worst 10 ms  22%  avg  4.70 p50   5.2 p99   8.2 max   8.2 ms  late 5000  peak  8  lost 0
bursts, batch 8   1000/s  busy  15% worst 10 ms  36%  avg  4.16 p50   2.4 p99  21.2 max  21.2 ms  late 1000  peak 24  lost 0
steady, take all  1000/s  busy  50% worst 10 ms  50%  avg  0.50 p50   0.5 p99   0.5 max   0.5 ms  late    0  peak  1  lost 0
bursts, take all  1000/s  busy  12% worst 10 ms  24%  avg  2.40 p50   2.4 p99   2.4 max   2.4 ms  late    0  peak 20  lost 0
```

이 글에서 볼 값만 모으면 다음과 같습니다. 늦음은 5 ms를 넘긴 개수입니다.

| 경우 | 평균 사용률 | 최대 응답(ms) | 늦음 | 큐 최대 | 유실 |
|---|---:|---:|---:|---:|---:|
| 고르게 | 50% | 0.5 | 0 | 1 | 0 |
| 몰려서 | 50% | 10.0 | 5,000 | 20 | 0 |
| 몰려서, 큐 8칸 | 20% | 4.0 | 0 | 8 | 6,000 |
| 몰려서, 큐 12칸 | 30% | 6.0 | 1,000 | 12 | 4,000 |
| 고르게, 가끔 막힘 | 50% | 15.5 | 210 | 16 | 0 |
| 고르게, 8개씩 묶음 | 15% | 8.2 | 5,000 | 8 | 0 |
| 몰려서, 8개씩 묶음 | 15% | 21.2 | 1,000 | 24 | 0 |
| 고르게, 있는 만큼 묶음 | 50% | 0.5 | 0 | 1 | 0 |
| 몰려서, 있는 만큼 묶음 | 12% | 2.4 | 0 | 20 | 0 |

출력은 왼쪽부터 처리량, 10초 평균 사용률, 가장 바빴던 10 ms의 사용률, 응답 시간의 평균과 분포, 5 ms를 넘긴 개수(`late`), 큐의 최대 길이(`peak`), 유실입니다.

### 몰려서 오면 기다린다

첫 두 줄은 처리량과 사용률이 똑같습니다. 다른 것은 오는 모양입니다. `steady`는 1 ms마다 하나씩, `bursts`는 20 ms마다 20개씩 한꺼번에 옵니다.

![위쪽은 1 ms마다 메시지가 하나씩 와서 바로 처리된다. 아래쪽은 20개가 한꺼번에 와서 10 ms 동안 이어서 처리하고 10 ms를 논다. 마지막 메시지는 9.5 ms를 기다리고 0.5 ms 동안 처리된다](/images/blog/perf-eng/diagrams/part1-02-same-load.svg)

20개가 함께 오면 마지막 메시지는 앞의 19개가 끝날 때까지 9.5 ms를 기다립니다. 처리 시간은 여전히 0.5 ms인데 응답 시간은 10 ms가 됩니다. 1만 개 가운데 5,000개가 5 ms를 넘겼습니다. 태스크는 10 ms 동안 100% 바쁘고 그다음 10 ms는 놀기 때문에 평균은 50%입니다.

그래서 사용률은 **재는 구간을 응답 시간의 한도와 비슷하게 좁혀야** 쓸모가 있습니다. 10초 평균은 50%라고 하지만 10 ms 구간의 최댓값은 100%라고 말합니다.

### 잃어버리면 좋아 보인다

큐에 8개까지만 담는 경우를 봅니다(`bursts, queue 8`). 응답 시간의 최댓값이 10 ms에서 4 ms로 줄고, 늦은 메시지는 0개, 사용률은 20%가 됐습니다. 모든 숫자가 좋아졌습니다. 그런데 1만 개 가운데 **6,000개를 버렸습니다.**

버린 메시지에는 응답 시간이 없습니다. 끝낸 일만 모아 분포를 그리면 가장 늦었을 일들이 통계에서 빠집니다. 응답 시간을 보고할 때는 유실과 처리량을 반드시 옆에 둡니다. 처리량이 들어온 양보다 적으면 나머지 숫자를 믿기 전에 그 차이부터 찾습니다.

큐가 12칸이면 신고받은 두 증상이 함께 나옵니다. 4,000개를 잃고, 담긴 것 가운데 1,000개가 늦습니다. 한 번에 20개가 오는 이 게이트웨이에서는 큐가 11~19칸일 때만 둘이 함께 보입니다. 10칸까지는 잃기만 하고 20칸부터는 늦기만 합니다.

### 가끔 막히면 p50은 모른다

`steady, stalls`는 메시지가 고르게 오지만 1초에 한 번 플래시를 지우느라 태스크가 15 ms 멈춥니다. p50은 0.5 ms로 처음과 같고 평균도 0.73 ms입니다. p99가 11 ms, 최댓값이 15.5 ms입니다. 1만 개 가운데 210개가 늦었습니다.

막히는 간격이 더 길면 p99에도 나타나지 않습니다. 10초에 한 번이라면 늦는 것은 21개쯤, 0.2%이므로 p99는 0.5 ms 그대로입니다. 한도를 넘기면 안 되는 일이라면 분위수가 아니라 **최댓값과 넘긴 횟수**를 기록합니다. 표본을 얼마나 모을지는 [1-04](/blog/embedded/performance-engineering/part1-04-statistics)에 있습니다.

### 묶으면 처리량은 늘고 응답은 늦어진다

메시지 하나를 처리하는 0.5 ms 가운데 0.4 ms가 플래시 쓰기를 시작하는 준비라고 해 봅니다. 8개를 묶으면 준비를 한 번만 하므로 여덟 개에 1.2 ms가 듭니다. 처리할 수 있는 양은 초당 2,000개에서 약 6,700개로 늘고, 사용률은 50%에서 15%로 줄었습니다.

그런데 고르게 오는 경우의 최댓값은 0.5 ms에서 8.2 ms로 늘었습니다. 첫 메시지가 여덟째가 올 때까지 7 ms를 기다리기 때문입니다. 몰려 오는 경우는 21.2 ms까지 늦어집니다. 20개를 8개씩 묶으면 4개가 남고, 그 4개는 다음 묶음이 올 때까지 기다립니다.

늦어진 까닭은 묶어서가 아니라 **8개가 찰 때까지 기다려서**입니다. 기다리지 않고 큐에 있는 만큼 꺼내면(`take all`) 몰려 올 때는 20개를 한꺼번에 처리해 2.4 ms에 끝나고, 고르게 올 때는 하나씩 처리해 0.5 ms 그대로입니다. 대신 고르게 오면 묶이지 않으므로 사용률도 50% 그대로입니다. 꼭 모아야 이득이 나는 장치라면 "8개가 모이거나 2 ms가 지나면 처리한다"처럼 시간 한도를 함께 둡니다. 처리량을 올리는 변경을 했다면 응답 시간의 최댓값도 다시 잽니다.

## 사용률을 얼마까지 올려도 되나

고르게 오지도, 규칙적으로 몰리지도 않고 제멋대로 온다면 어떨까요? 도착 간격을 난수로 정하고 부하만 올려 봤습니다. 평균 처리 시간을 1로 두었으므로 결과는 처리 시간의 몇 배인지를 뜻합니다.

```python title="curve.py"
# curve.py - random arrivals at one server: how waiting grows with utilization
import random

def response_times(load, service, n=1_000_000):
    random.seed(1)
    arrival = free = 0.0
    out = []
    for _ in range(n):
        arrival += random.expovariate(load)       # mean service time is 1
        free = max(free, arrival) + service()
        out.append(free - arrival)
    out.sort()
    return sum(out) / n, out[n * 99 // 100]

print("load   random service      fixed service")
for load in 0.5, 0.7, 0.8, 0.9, 0.95:
    a = response_times(load, lambda: random.expovariate(1))
    b = response_times(load, lambda: 1.0)
    print(f"{load:4.2f}   avg {a[0]:5.2f} p99 {a[1]:5.1f}   avg {b[0]:5.2f} p99 {b[1]:5.1f}")
```

```text
$ python3 curve.py
load   random service      fixed service
0.50   avg  2.00 p99   9.2   avg  1.50 p99   4.3
0.70   avg  3.32 p99  15.2   avg  2.16 p99   7.4
0.80   avg  4.97 p99  22.9   avg  2.99 p99  11.1
0.90   avg  9.91 p99  45.2   avg  5.47 p99  22.2
0.95   avg 20.48 p99 104.2   avg 10.31 p99  44.9
```

`load`는 사용률이고, `random service`는 처리 시간도 제멋대로인 경우, `fixed service`는 늘 1인 경우입니다. 도착과 처리 시간이 모두 지수 분포인 앞의 경우를 큐 이론에서는 M/M/1이라고 부르며, 평균 응답 시간이 1/(1 − 사용률)이라는 식이 있습니다. 사용률 0.9에서 10이고, 결과는 9.91입니다.

- **절벽이 아니라 점점 가팔라지는 비탈입니다.** 0.5에서 0.9로 올리면 처리량은 1.8배가 되고 응답 시간은 약 5배가 됩니다. 0.9에서 0.95로 조금만 더 올려도 다시 두 배입니다. 부하가 높을수록 결과가 난수에 따라 흔들립니다. 0.95의 p99는 난수의 씨앗을 여섯 가지로 바꾸면 82에서 104 사이였고, 식으로 구한 값은 92입니다.
- **처리 시간이 일정하면 기다리는 시간이 절반쯤입니다.** 사용률 0.9에서 평균 응답 시간 9.91과 5.47은 처리 시간 1을 포함합니다. 기다린 시간만 보면 8.91에서 4.47로 줄었습니다. 가끔 오래 걸리는 일을 없애면 평균 처리 시간이 그대로여도 대기가 줄어듭니다.

그래서 "80%까지는 안전하다" 같은 공통 기준은 없습니다. 이 표에서도 사용률 0.8의 p99는 처리 시간의 약 23배이거나 11배입니다. 앞의 게이트웨이는 50%에서 이미 늦었습니다. 한도를 먼저 정하고, 실제 부하를 단계별로 올리며 한도를 넘기 시작하는 곳을 찾습니다.

## 큐의 크기는 평균으로 정하지 않는다

큐 안에 평균 몇 개가 있는지는 **Little의 법칙**으로 계산합니다.

$$L = \lambda \cdot W$$

$L$은 시스템 안에 있는 일의 평균 개수, $\lambda$는 단위 시간에 들어오는 수, $W$는 한 건이 머문 평균 시간입니다. 기다리는 것과 처리 중인 것을 모두 셉니다. 도착이나 처리 시간의 분포를 몰라도 됩니다. 재기 시작할 때와 끝낼 때 시스템이 비어 있으면 그 구간에서 정확히 맞습니다(Little, 2011, 정리 LL.1).

`bursts`에 넣으면 1,000개/s × 5.25 ms = 5.25개입니다. 이 값으로 큐를 8칸으로 정하면 앞에서 본 대로 6,000개를 잃습니다. 실제로 필요한 것은 `peak`인 20칸이었습니다.

- **큐의 크기**는 최대 길이를 재서 정합니다. 가장 몰리는 입력으로 시험합니다. FreeRTOS라면 받는 태스크가 메시지를 꺼내기 직전에 `uxQueueSpacesAvailable()`을 불러 최솟값을 기록합니다. 이 함수는 인터럽트용(`FromISR`)이 없습니다.
- **유실**은 넣는 쪽에서 셉니다. `xQueueSend()`나 `xQueueSendFromISR()`이 `pdPASS`가 아닌 값을 돌려줄 때마다 카운터를 올립니다. 돌려준 값을 버리면 메시지가 소리 없이 사라집니다.
- **Little의 법칙**은 검산에 씁니다. 따로 잰 세 값이 맞지 않으면 일을 빠뜨렸거나 재는 범위가 서로 다른 것입니다.

## 데드라인과 jitter

한도가 있는 일에서는 "얼마나 빠른가"보다 "넘겼는가"를 셉니다. 한도를 넘기면 시스템이 실패하는 것을 hard, 품질만 나빠지는 것을 soft 데드라인이라고 합니다. *Mastering the FreeRTOS Real Time Kernel*은 충돌에 너무 늦게 반응한 에어백과 키 입력에 굼뜬 장치를 예로 듭니다. Soft라면 "p99가 5 ms 이하"처럼 비율로 정할 수 있지만, hard는 최댓값의 문제이고 잰 최댓값만으로는 증명되지 않습니다.

Jitter는 시작이 얼마나 흔들리는지입니다. 주기 태스크라면 예정보다 늦게 시작한 시간의 최댓값에서 최솟값을 뺍니다. 평균 지연이 커도 늘 같으면 jitter는 작습니다.

RTOS에서 네 시각을 기록해 늦은 원인을 찾는 방법은 [1-05](/blog/embedded/performance-engineering/part1-05-realtime)에 있습니다.

## 하드웨어 쪽 지표

앞의 지표는 "늦었나, 밀렸나"를 알려 줍니다. 처리 시간 자체가 길다면 CPU가 무엇을 하는지 봅니다.

### IPC (Instructions Per Cycle)

한 cycle에 끝낸 명령의 수입니다. Armv8에서는 PMU(Performance Monitoring Unit)의 `INST_RETIRED`를 `CPU_CYCLES`로 나눕니다. M2 Pro에서 두 프로그램을 `/usr/bin/time -l`로 쟀습니다(`clang -O2`, 각 3회). 두 프로그램의 소스는 남아 있지 않으므로, 값은 하는 일에 따라 IPC가 얼마나 벌어지는지 보는 예로만 씁니다.

| 프로그램 | instructions retired | cycles elapsed | IPC (3회) |
|---|---:|---:|---|
| `sum`: L1에 들어가는 16 KB 배열을 20만 번 합산 | 630,567,192 | 121,263,922 | 5.20, 5.23, 5.26 |
| `chase`: 256 MB 무작위 포인터 사슬 2천만 단계 (셔플 준비 포함) | 1,087,548,378 | 9,302,601,066 | 0.117, 0.106, 0.107 |

개수는 첫 번째 실행의 값입니다. `chase`는 앞에서 읽은 값이 다음 주소이므로, 메모리에서 답이 올 때까지 다음 일을 시작하지 못합니다. 같은 코어에서도 하는 일에 따라 약 50배 차이가 나므로 "좋은 IPC"의 기준값은 없습니다. 낮으면 무엇을 기다리는지 [2-02](/blog/embedded/performance-engineering/part2-02-pipeline-stall)와 [2-06](/blog/embedded/performance-engineering/part2-06-cache-miss)에서 찾습니다.

IPC가 올랐다고 빨라진 것도 아닙니다. 필요 없는 명령을 더 실행해도 IPC는 오릅니다. 같은 일을 끝낸 시간이나 cycle 수와 함께 봅니다.

### 캐시 적중률

전체 접근 가운데 캐시에서 찾은 비율입니다. L1 데이터 캐시라면 1에서 `L1D_CACHE_REFILL / L1D_CACHE`를 뺀 값입니다. 두 이벤트가 무엇을 세는지는 코어마다 다르므로 다른 칩의 값과 바로 비교하지 않습니다([2-10](/blog/embedded/performance-engineering/part2-10-pmu)). C에서 계산할 때는 나누기 전에 실수로 바꿉니다. 정수끼리 나누면 결과가 0이 되어 적중률이 늘 100%로 나옵니다.

### CoreMark와 DMIPS

칩의 데이터시트에서 자주 보는 점수입니다. DMIPS는 Dhrystone 벤치마크의 결과를 MIPS(초당 백만 명령)로 나타낸 값이고, CoreMark는 EEMBC의 벤치마크가 1초에 몇 번 도는지입니다. 둘 다 정해진 프로그램 하나의 점수이므로 내 코드의 속도를 예측하지는 못합니다. 칩을 고를 때 후보를 좁히는 데까지만 씁니다.

CoreMark끼리 비교하려면 조건이 같아야 합니다. [공개된 규칙](https://github.com/eembc/coremark/blob/1f483d5/README.md)(커밋 `1f483d5`)은 다음을 요구합니다.

- 10초 이상 실행하고, 정해진 두 seed의 검증을 통과합니다.
- 모든 소스를 같은 플래그로 컴파일하고, 이식용 파일(`core_portme*`) 말고는 고치지 않습니다.
- 결과를 `CoreMark 1.0 : N / C [/ P] [/ M]`으로 적습니다. N은 초당 반복 수, C는 컴파일러와 플래그, P는 코드와 데이터를 둔 곳, M은 병렬 실행 방법입니다. CoreMark/MHz를 적을 때는 P를 빼면 안 됩니다.

데이터시트의 두 점수를 비교하기 전에 C와 P가 같은지 봅니다. 플래시에서 돌린 것과 RAM에서 돌린 것은 다른 시험입니다.

## 측정 — Time Source

지표를 정했으면 시계를 고릅니다. 재려는 시간보다 눈금이 훨씬 고와야 합니다.

| 시계 | 눈금 | 재기 좋은 것 |
|---|---|---|
| FreeRTOS `xTaskGetTickCount()` | tick 하나. 1 kHz면 1 ms | 수십 ms가 넘는 응답 시간 |
| Cortex-M의 `DWT->CYCCNT` | cycle 하나. 168 MHz에서 약 25.6초마다 0으로 돌아감 | 처리 시간, 짧은 응답 시간 |
| Linux `clock_gettime()` | 카운터의 눈금. 아래 참고 | 응답 시간 |
| 핀과 로직 분석기 | 분석기의 표본 간격 | 외부 신호부터 반응까지 |

함수가 돌려주는 단위와 눈금은 다릅니다. Debian 가상 머신에서 `clock_getres(CLOCK_MONOTONIC_RAW)`는 1 ns라고 답했지만, 커널 로그에는 `sched_clock: 56 bits at 24MHz, resolution 41ns`가 찍혀 있었습니다. 같은 Mac의 macOS에서는 42 ns라고 답합니다. 두 환경 모두 24 MHz 카운터를 읽으므로 값은 약 41.7 ns마다 바뀝니다. 짧은 시간을 재는 방법은 [1-03](/blog/embedded/performance-engineering/part1-03-measurement)에서 이어집니다.

## 증상으로 고르기

신고받은 증상에서 시작해, 먼저 잴 것과 결과에 따라 할 일을 정합니다.

| 증상 | 먼저 볼 지표 | 이렇게 나오면 | 다음에 할 일 |
|---|---|---|---|
| 가끔 늦음 | 응답 시간의 최댓값과 한도를 넘긴 횟수, 처리 시간의 최댓값 | 처리 시간은 그대로인데 응답만 김 | 기다린 까닭을 찾음. 큐의 최대 길이와 막힌 시간을 기록 |
| 가끔 늦음 | 위와 같음 | 처리 시간도 김 | 그 입력에서 코드가 하는 일을 봄 |
| 늘 늦음 | 처리 시간, 들어오는 양 | 처리량이 들어오는 양보다 적음 | 처리 시간을 줄이거나 묶음 처리 |
| 데이터가 빠짐 | 유실 횟수, 큐의 최대 길이 | 최대 길이가 큐의 크기와 같음 | 몰리는 양만큼 큐를 키움. 늦어도 되는지 함께 확인 |
| 사용률이 높음 | 짧은 구간의 사용률, 응답 시간 | 한도를 넘긴 일이 없음 | 그대로 두어도 됨. 여유가 얼마나 남았는지만 기록 |
| 처리 시간이 김 | IPC, 캐시 적중률 | IPC가 낮음 | 메모리나 분기를 기다리는지 확인 |

게이트웨이로 돌아가면 신고는 두 가지였습니다. 큐가 12칸이라면 두 증상이 모두 설명됩니다. 사라지는 것은 큐를 20칸으로 키우면 막을 수 있습니다. 그러나 늦는 메시지는 1,000개에서 5,000개로 오히려 늘어납니다. 잃어버리던 것까지 뒤늦게 처리하기 때문입니다. 20개가 한꺼번에 오면 마지막은 20 × 0.5 = 10 ms가 걸리므로, 5 ms 안에 끝내려면 하나를 0.25 ms 안에 처리하거나 묶어서 처리해야 합니다. 이때는 정해진 개수를 기다리지 않고 큐에 있는 만큼 한꺼번에 꺼냅니다. 20칸짜리 큐와 이 방법을 함께 쓰면 잃는 것도 늦는 것도 없고, 가장 늦은 응답이 2.4 ms입니다. 사용률만 보고 있었다면 이 계산을 시작하지 못했을 것입니다.

## 정리

- 처리량은 "해내고 있나", 사용률은 "얼마나 남았나", 응답 시간은 "얼마나 기다렸나"에 답합니다. 서로 대신하지 못합니다.
- 평균 사용률은 몰림을 감춥니다. 응답 한도와 비슷한 길이로 잘라 최댓값을 봅니다.
- 응답 시간은 유실과 처리량 옆에 적습니다. 버린 일은 분포에 나타나지 않습니다.
- 큐의 크기는 평균이 아니라 최대 길이로 정합니다.
- 안전한 사용률의 공통 기준은 없습니다. 한도를 먼저 정하고 부하를 올리며 찾습니다.

## 관련 항목

- [1-01: 성능 분석 방법론](/blog/embedded/performance-engineering/part1-01-methodology) — 지표가 나쁘게 나온 뒤 고칠 곳을 찾는 순서
- [1-04: 통계적 분석](/blog/embedded/performance-engineering/part1-04-statistics) — 분위수와 히스토그램을 읽는 방법
- [1-07: 성능 모델링](/blog/embedded/performance-engineering/part1-07-modeling) — Little의 법칙으로 메모리 요청 수를 정하는 예

## 참고 자료

- John D. C. Little, "Little's Law as Viewed on Its 50th Anniversary," *Operations Research* 59(3), 2011, pp.536-549
- [*Mastering the FreeRTOS Real Time Kernel*](https://github.com/FreeRTOS/FreeRTOS-Kernel-Book) 1.1절
- [EEMBC CoreMark의 실행 규칙](https://github.com/eembc/coremark/blob/1f483d5/README.md)

## 다음 글

[1-03: 측정의 기본](/blog/embedded/performance-engineering/part1-03-measurement) — 시계의 눈금보다 짧은 일을 재는 방법과 경과 시간, CPU 시간, cycle의 차이를 다룹니다.
