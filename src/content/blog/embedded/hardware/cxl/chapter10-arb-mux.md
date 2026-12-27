---
title: "Ch 10: ARB/MUX — 세 프로토콜의 PHY 다중화"
slug: "embedded/hardware/cxl/chapter10-arb-mux"
date: 2026-05-16T09:10:00
description: "CXL 카드의 큰 DMA와 CPU의 메모리 읽기가 링크 하나를 함께 쓸 때 읽기가 얼마나 밀리는지 계산합니다. 가중치가 지연과 대역폭을 바꾸는 방식, 한쪽만 쉴 때 링크가 잠들지 않는 이유, 실제 서버에서 확인할 순서를 설명합니다."
series: "CXL 4.0 Internals"
seriesOrder: 10
tags: [cxl, arb-mux, vlsm, almp, multiplexing]
draft: false
topics: ["embedded", "embedded/hardware"]
---

## 한 줄 요약

> **CXL.io의 DMA와 CXL.mem의 읽기는 링크 하나를 flit 단위로 번갈아 씁니다. 그래서 읽기가 밀리는 시간은 DMA의 크기가 아니라, CXL.mem이 자기 몫을 얼마나 채웠고 읽기가 얼마나 몰려 오는지로 정해집니다.** 이 글의 계산에서 몫에 한참 못 미치면 평균 몇 ns지만, 몫에 가까워지거나 읽기가 몰리면 수십 ns로 늡니다. 몫을 넘으면 읽기 대역폭이 거기서 멈춥니다. 이 순서를 정하는 곳이 ARB/MUX입니다.

## 어떤 문제를 푸는가

메모리와 DMA 엔진이 함께 있는 CXL 카드를 씁니다. 평소에는 CPU가 카드의 메모리를 잘 읽는데, 카드가 결과를 host 메모리로 크게 복사할 때마다 읽기가 느려집니다. DMA 때문일까요? 그렇다면 얼마나 밀리는 것이 정상일까요?

둘은 같은 길을 씁니다. DMA 쓰기는 CXL.io로, CPU가 읽은 데이터는 CXL.mem의 응답으로 나가는데, 둘 다 카드에서 host로 향합니다. 링크는 한 방향에 한 번에 하나만 보낼 수 있으므로 누군가 순서를 정해야 합니다. 그 일을 하는 회로가 ARB/MUX(Arbiter/Multiplexer)입니다. 이 글은 이 카드를 따라가며 다음에 답합니다. **읽기는 얼마나 밀리는가**, **가중치는 무엇을 바꾸는가**, **한쪽이 쉬면 링크도 쉬는가**입니다.

## ARB/MUX는 어디에 있나

CXL.io와 CXL.cache·CXL.mem은 링크 계층이 따로 있고, 물리 계층은 하나를 함께 씁니다. ARB/MUX는 그 사이에 있습니다. 활주로 하나를 함께 쓰는 두 항공사의 비행기를 번갈아 띄우는 관제탑과 비슷합니다.

| 보내는 쪽 | 하는 일 |
|---|---|
| CXL.io 링크 계층, CXL.cachemem 링크 계층 | 각자 메시지를 flit에 담음 |
| **ARB/MUX** | **다음에 보낼 flit을 어느 쪽에서 가져올지 고름** |
| 물리 계층 | 고른 flit을 전송 |

받는 쪽에서는 flit의 종류를 보고 알맞은 링크 계층으로 넘깁니다. 고르는 대상은 둘입니다. CXL.cache와 CXL.mem은 링크 계층을 함께 쓰므로 ARB/MUX에는 한 줄로 도착합니다([CXL 소개 논문](https://arxiv.org/abs/2306.11227), 3.2절과 6.1절). 링크가 일반 PCIe로 동작하면 ARB/MUX는 우회됩니다.

flit 안을 채우는 것은 ARB/MUX의 일이 아닙니다. 그 규칙은 [Ch 9](/blog/embedded/hardware/cxl/chapter09-flit-format)에 있습니다.

## 읽기는 얼마나 밀리나

순서는 가중 라운드 로빈(WRR, Weighted Round Robin)으로 정한다고 하겠습니다. 줄마다 정해 둔 개수만큼 번갈아 보내는 방법입니다. CXL 2.0과 68B flit을 다룬 [ARB/MUX 해설](https://anysilicon.com/the-cxl-arbitrator-multiplexer-in-a-nutshell/)의 예에서는 CXL.io의 가중치가 4, CXL.cachemem이 2입니다. 양쪽에 보낼 것이 쌓여 있으면 io 4개, mem 2개를 되풀이합니다. 한쪽이 비면 차례를 상대에게 넘깁니다.

카드가 ×8, 32 GT/s로 연결됐다고 합시다. 한 방향으로 1 ns에 32 B를 보내므로 68B flit 하나에 2.125 ns가 걸립니다. DMA는 쉬지 않고 보내고, 읽기 응답은 무작위로 도착합니다. 아래 프로그램은 응답 flit이 도착해서 나갈 때까지 기다린 시간을 셉니다. `mem_load`는 링크 전체 가운데 읽기 응답이 쓰려는 비율입니다. 응답 하나를 flit 하나로 단순하게 놓았습니다. `burst`는 응답이 한꺼번에 몇 개씩 도착하는지입니다.

```python title="arb.py"
import random
from collections import deque

FLIT_NS = 68 / 32                  # 68B flit, x8 at 32 GT/s = 32 bytes per ns

def run(io_weight, mem_weight, mem_load, burst=1, io_busy=True, slots=200_000):
    rng = random.Random(1)
    queue, waits = deque(), []     # arrival times of waiting mem flits
    turn, left = "io", io_weight
    for now in range(slots):
        if rng.random() < mem_load / burst:
            queue.extend([now] * burst)   # this many reads answered at once
        ready = {"io": io_busy, "mem": bool(queue)}
        other = "mem" if turn == "io" else "io"
        if left == 0 or (not ready[turn] and ready[other]):
            turn = other           # weight used up, or nothing to send
            left = io_weight if turn == "io" else mem_weight
            if not ready[turn]:    # the other side is empty, so go back
                turn = "io" if turn == "mem" else "mem"
                left = io_weight if turn == "io" else mem_weight
        if not ready[turn]:
            continue               # both are empty
        left -= 1
        if turn == "mem":
            waits.append(now - queue.popleft())
    mean = sum(waits) / len(waits) * FLIT_NS
    return mean, max(waits) * FLIT_NS, len(queue)

print("io : mem   mem load   mean wait   worst wait   left in queue")
for io_w, mem_w in ((64, 64), (4, 2), (1, 1)):
    for load in (0.10, 0.30, 0.40):
        mean, worst, left = run(io_w, mem_w, load)
        print(f"{io_w:2} : {mem_w:<2}    {load:5.0%}   {mean:8.1f} ns  {worst:8.1f} ns   {left:8}")
mean, worst, left = run(4, 2, 0.40, io_busy=False)
print(f" 4 : 2      40%   {mean:8.1f} ns  {worst:8.1f} ns   {left:8}   io idle")
for io_w, mem_w in ((4, 2), (1, 1)):
    mean, worst, left = run(io_w, mem_w, 0.10, burst=16)
    print(f" {io_w} : {mem_w}      10%   {mean:8.1f} ns  {worst:8.1f} ns   {left:8}   bursts of 16")
```

첫 묶음 `64 : 64`는 비교를 위한 가상의 설정입니다. 64 flit은 약 4 KB이므로, DMA 데이터 4 KB를 다 보낼 때까지 읽기를 세워 두는 것과 비슷합니다.

```text
io : mem   mem load   mean wait   worst wait   left in queue
64 : 64      10%       66.9 ns     133.9 ns          6
64 : 64      30%       66.9 ns     136.0 ns          1
64 : 64      40%       67.2 ns     161.5 ns         24
 4 : 2       10%        3.6 ns      25.5 ns          1
 4 : 2       30%       20.8 ns     157.2 ns          5
 4 : 2       40%    34762.8 ns   69742.5 ns      13053
 1 : 1       10%        0.3 ns       8.5 ns          0
 1 : 1       30%        1.6 ns      21.2 ns          0
 1 : 1       40%        4.1 ns      57.4 ns          2
 4 : 2      40%        0.0 ns       0.0 ns          0   io idle
 4 : 2      10%       73.8 ns     465.4 ns          0   bursts of 16
 1 : 1      10%       41.3 ns     257.1 ns          0   bursts of 16
```

**번갈아 보내기의 효과부터 봅니다.** 읽기가 링크의 10%만 쓸 때, 4 KB를 다 기다리면 평균 66.9 ns를 기다립니다. 몫이 똑같이 절반인 1 : 1로 잘게 번갈아 보내면 0.3 ns입니다. 해설의 예인 4 : 2는 읽기의 몫이 3분의 1로 작은데도 3.6 ns입니다. 링크가 DMA로 꽉 차 있는데도 그렇습니다. DMA 크기를 4 KB에서 1 MB로 키워도 이 값은 달라지지 않습니다. io가 한 번에 보내는 양이 DMA 전체가 아니라 정해 둔 개수(1개나 4개)이기 때문입니다.

**다음은 자기 몫입니다.** 4 : 2에서 CXL.mem의 몫은 `2 ÷ (4 + 2)`, 곧 33%입니다. 30%를 쓰면 아직 몫 아래인데도 평균 20.8 ns, 가장 길 때 157.2 ns입니다. flit으로 세면 평균 10개, 최대 74개를 기다린 셈입니다. 몫에 가까울수록 한번 생긴 줄이 천천히 줄기 때문입니다. 40%를 쓰려 하면 평균이 34,763 ns가 되고 13,053개가 줄에 남습니다. 정확한 값은 중요하지 않습니다. 들어오는 양이 나가는 양보다 많아 **오래 돌릴수록 계속 커지기** 때문입니다. 실제 CPU는 읽기 여러 개를 동시에 내보내지만 그 개수에 한도가 있어 줄이 무한히 쌓이지는 않습니다. 대신 읽기 대역폭이 몫에서 멈추고 지연이 크게 늘어납니다.

**그다음은 가중치입니다.** 1 : 1이면 몫이 50%라 40%를 써도 평균 4.1 ns에 그칩니다. 몫 아래에서도 차이는 있습니다. 4 : 2를 1 : 1로 바꾸면 10%에서 3.6 ns가 0.3 ns로, 30%에서 20.8 ns가 1.6 ns로 줄어듭니다. 가중치는 DMA가 바쁜 동안 읽기의 지연을 늘 바꾸고, 읽기의 **대역폭**은 몫을 넘으려 할 때만 묶습니다. DMA가 쉬면(`io idle`) 4 : 2에서도 기다림이 없습니다. 쓰지 않는 몫은 상대가 가져가기 때문입니다.

**마지막은 몰려 오는 읽기입니다.** 맨 아래 두 줄은 똑같이 10%를 쓰지만 응답이 16개씩 한꺼번에 도착합니다. 4 : 2의 평균이 3.6 ns에서 73.8 ns로 늘었습니다. mem 2개를 보낼 때마다 io 4개를 기다리므로 뒤에 선 응답일수록 오래 걸립니다. CPU가 읽기 여러 개를 한꺼번에 내면 이런 모양이 될 수 있으므로, 평균 사용률이 낮다고 지연도 낮다고 보면 안 됩니다.

### 가정을 바꾸면 달라지는 것

- **flit 크기**: 256B flit을 ×8, 64 GT/s로 보내면 하나에 4 ns입니다. 같은 flit 수를 기다려도 시간은 약 두 배입니다. 대신 링크가 두 배 빠르므로 같은 읽기 양이 차지하는 비율은 줄어듭니다.
- **읽기 하나의 flit 수**: 실제로는 64 B 데이터에 헤더가 붙어 flit 하나를 넘습니다. 비율을 계산할 때는 [Ch 9](/blog/embedded/hardware/cxl/chapter09-flit-format)의 방법으로 flit 수를 셉니다.
- **중재 방법**: 제품이 WRR을 그대로 쓴다는 보장은 없습니다. 위 숫자는 정상 범위를 어림하는 데 쓰고, 제품의 규칙은 제조사 문서에서 확인합니다.

## 방향이 다르면 서로 막지 않습니다

링크는 두 방향이 따로입니다. 그래서 같은 DMA라도 방향에 따라 방해하는 상대가 다릅니다.

| 카드의 DMA | 큰 데이터가 가는 방향 | 함께 밀리는 CPU의 동작 |
|---|---|---|
| host 메모리에 쓰기 | 카드 → host | 카드 메모리 읽기의 응답 데이터 |
| host 메모리에서 읽기 | host → 카드 | 카드 메모리 쓰기의 데이터, 읽기 요청 |

처음의 카드에서 host로 쓰는 DMA 때만 CPU의 읽기가 느려지고, 반대 방향의 DMA 때는 덜 느려진다면 링크의 순서 다툼을 의심할 근거가 됩니다. 어느 방향이든 똑같이 느려진다면 카드 안의 DRAM이나 host의 메모리 쪽을 먼저 봅니다.

## 한쪽이 쉬면 링크도 쉬나

이번에는 CPU가 카드의 메모리를 한동안 쓰지 않습니다. 전력을 아끼려고 CXL.mem 쪽을 재우면 링크도 꺼질까요? DMA가 돌고 있다면 꺼지면 안 됩니다.

그래서 ARB/MUX는 링크 계층마다 상태를 따로 둡니다. 이것이 vLSM(Virtual Link State Machine)입니다. 각 링크 계층은 자기만의 링크를 가진 것처럼 Active나 절전 상태(L1)에 들어갑니다. 물리 링크에 어떤 상태를 요청할지는 ARB/MUX가 양쪽을 보고 정합니다. 하나라도 Active이면 링크는 켜 둡니다. 켜 둔 채 일부 레인만 쉬게 하는 L0p는 [PCIe Ch 19](/blog/embedded/hardware/pcie/chapter19-advanced-features#l0p-아직-볼-곳이-적다)에서 다룹니다.

상대편 ARB/MUX와는 ALMP(ARB/MUX Link Management Packet)라는 작은 제어 패킷으로 상태를 맞춥니다. CXL.mem만 재우는 과정은 다음과 같습니다.

![장치 쪽 ARB/MUX가 mem을 재우자는 PM Request를 보내면 host 쪽이 mem을 L1로 바꾸고 PM Status로 답하고, 장치 쪽도 mem을 L1로 바꾸는 순서도. io는 계속 Active라 물리 링크는 켜져 있음](/images/blog/cxl/diagrams/ch10-vlsm-sleep.svg)

- L1 진입은 장치 쪽(Upstream Port)만 요청할 수 있습니다. host 쪽이 준비되면 먼저 상태를 바꾸고 답합니다.
- host 쪽이 받아들이지 않으면 답을 보내지 않습니다. 양쪽 상태는 그대로 남습니다.
- 다시 깨울 때는 양쪽이 각각 Active를 요청하고 각각 답을 받아야 합니다. 한쪽만 깨어나 flit을 보내면 상대가 받을 준비가 안 됐을 수 있기 때문입니다.

위 순서는 CXL 2.0을 다룬 [ARB/MUX 해설](https://anysilicon.com/the-cxl-arbitrator-multiplexer-in-a-nutshell/)과 [Rambus 용어집](https://www.rambus.com/interface-ip/cxl-glossary/)의 설명을 따랐습니다. 둘 다 68B flit을 기준으로 하므로, 거절할 때 답을 보내지 않는 규칙을 256B flit 링크에 그대로 적용하지는 않습니다.

여기서 전력을 볼 때 쓸 순서가 나옵니다. CXL.mem이 조용한데 링크가 L1에 들어가지 않는다면, 먼저 `lspci -vv`의 `LnkCtl`에서 ASPM(Active State Power Management)이 L1을 허용하는지 봅니다. **허용되어 있는데도 그대로라면 CXL.io 쪽에 오가는 것이 있는지 봅니다.** 링크 계층마다의 상태는 Linux에서 볼 수 없으므로, 거기까지 확인하려면 제조사 도구나 프로토콜 분석기가 필요합니다.

## 실제 서버에서 확인하기

Linux에서 ARB/MUX를 직접 들여다볼 방법은 거의 없습니다. v6.12의 `drivers/cxl/`과 `drivers/perf/cxl_pmu.c`에서 `arb.?mux|almp|vlsm`을 대소문자 구분 없이 찾으면 0건입니다. 가중치를 읽고 바꾸는 공통 도구가 없다는 뜻입니다. QEMU 11.1.3도 이 레지스터 영역(component register의 `0xE000`부터 1 KB)의 이름만 선언하고 구현하지 않으므로 게스트에서 시험할 수 없습니다. 게스트에서 읽으면 `0xffffffff`가 나옵니다. 오류 bit가 모두 선 것이 아니라 그 자리에 레지스터가 없다는 뜻입니다. 그래서 바깥에서 나타나는 차이로 좁혀 갑니다.

장치에 CXL PMU(Performance Monitoring Unit)가 있으면 읽기 응답의 수를 셀 수 있습니다. 다음은 카드가 보낸 데이터 응답을 1초 동안 세는 명령입니다. 이벤트 이름은 v6.12의 `drivers/perf/cxl_pmu.c:413`에 있고, 실제 장치에서 실행하지는 않았습니다.

```bash
perf list | grep cxl_pmu
perf stat -a -e cxl_pmu_mem0.0/s2m_drs_memdata/ -- sleep 1
```

응답 하나가 64 B이므로 개수에 64를 곱하면 읽기 대역폭입니다. 이 PMU 드라이버는 시스템 전체만 셀 수 있어 프로세스별로는 나누지 못합니다([커널 문서](https://docs.kernel.org/6.12/admin-guide/perf/cxl.html)). CXL.io의 양을 세는 이벤트는 이름 목록에 없으므로, DMA 대역폭은 카드의 드라이버나 응용 프로그램에서 얻습니다.

확인은 다음 순서로 합니다.

| 순서 | 할 일 | 결과로 알 수 있는 것 |
|---|---|---|
| 1 | `lspci -vv`의 `LnkSta`에서 속도와 폭을 봄 | 예상보다 낮으면 중재보다 이것이 먼저임 |
| 2 | DMA를 끄고 읽기 지연과 대역폭을 잼 | 비교할 기준. 여기서도 느리면 DMA 탓이 아님 |
| 3 | host로 쓰는 DMA만, host에서 읽는 DMA만 따로 켬 | 한 방향에서만 느려지면 링크를 의심 |
| 4 | 읽기와 host로 쓰는 DMA의 대역폭을 더해 링크의 한계와 비교. ×8, 32 GT/s는 한 방향에 32 GB/s이고, 68B flit으로 읽기만 하면 [Ch 9](/blog/embedded/hardware/cxl/chapter09-flit-format)의 계산으로 약 27 GB/s가 상한 | 한계에 가까우면 몫 다툼, 한참 아래면 다른 원인 |
| 5 | DMA의 양을 줄여 봄 | 어느 지점에서 지연이 뚝 떨어지면 읽기가 몫을 넘었던 것 |

4번에서 링크가 꽉 찼다면 할 일은 셋입니다. DMA의 속도를 제한하거나, DMA를 읽기가 적은 시간으로 옮기거나, 제조사가 제공하는 방법으로 가중치를 바꿉니다. 앞의 둘은 소프트웨어만으로 되므로 먼저 해 봅니다. 가중치를 바꾸면 이번에는 DMA가 느려집니다. 링크가 빨라지는 것이 아니라 몫을 옮기는 일이기 때문입니다.

## 자주 하는 실수

### "DMA가 크면 그만큼 오래 밀린다"

DMA의 크기가 아니라 링크를 얼마나 채우는지가 중요합니다. flit 단위로 번갈아 보내므로 1 MB DMA 하나가 읽기를 1 MB만큼 세워 두지 않습니다. 몫을 넘었을 때의 지연은 CPU가 한 번에 내보내는 읽기 수에 따라 달라지므로 크기만으로 판단하지 않습니다. DMA가 도는 동안 읽기를 늘려도 대역폭이 어느 값에서 더 오르지 않으면 몫을 넘은 것으로 의심합니다.

### "가중치를 올리면 메모리가 빨라진다"

DMA가 함께 돌 때만 맞습니다. 그때는 몫 아래에서도 지연이 줄지만, 읽기 대역폭은 몫을 넘으려던 경우에만 늘어납니다. DMA가 쉴 때는 계산에서도 4 : 2의 기다림이 0이었습니다.

### "snoop이나 CXL.mem은 늘 CXL.io보다 먼저다"

늘 먼저 보내면 바쁜 CXL.mem 때문에 CXL.io가 멈출 수 있습니다. WRR은 양쪽 모두에 몫을 줍니다. 어느 쪽을 얼마나 우대하는지는 제품과 설정에 달렸습니다.

### "CXL.io, CXL.cache, CXL.mem이 따로 다툰다"

ARB/MUX가 고르는 줄은 둘입니다. CXL.cache와 CXL.mem의 순서는 그 앞의 링크 계층에서 정해집니다. 어떤 프로토콜을 켤지 정하는 것도 ARB/MUX가 아니라 링크를 처음 연결할 때의 협상입니다.

## 정리

- ARB/MUX는 CXL.io와 CXL.cachemem의 flit을 링크 하나에 번갈아 싣습니다.
- 읽기가 밀리는 시간은 DMA의 크기보다 몫을 얼마나 채웠는지에 달렸습니다. ×8, 32 GT/s, 4 : 2의 계산에서 평균은 링크의 10%를 쓸 때 3.6 ns, 30%를 쓸 때 20.8 ns입니다. 10%라도 16개씩 몰리면 73.8 ns입니다.
- 몫(33%)을 넘으면 읽기 대역폭이 몫에서 멈추고 지연이 크게 늘어납니다. 가중치는 DMA가 바쁜 동안의 지연과 이 대역폭의 한계를 함께 바꿉니다.
- 링크 계층마다 상태가 따로 있어 한쪽만 잘 수 있지만, 다른 쪽이 Active이면 물리 링크는 켜져 있습니다.
- 실제 서버에서는 DMA를 끈 기준값을 먼저 재고, 방향을 나눠 켜 보고, 대역폭의 합을 링크의 한계와 비교합니다.

## 다음 편

[Ch 11: Linux drivers/cxl/ 분석](/blog/embedded/hardware/cxl/chapter11-linux-driver)에서는 이 링크 위의 메모리를 Linux 드라이버가 어떻게 찾고 쓸 수 있게 만드는지 코드로 따라갑니다.

## 관련 항목

- [Ch 9: Flit Format](/blog/embedded/hardware/cxl/chapter09-flit-format) — 읽기와 쓰기에 flit이 몇 개 필요한지 세는 방법
- [Ch 6: CXL.io](/blog/embedded/hardware/cxl/chapter06-cxl-io) — 이 글의 DMA가 지나는 프로토콜
- [Ch 5: CXL 4.0의 핵심 새 기능](/blog/embedded/hardware/cxl/chapter05-cxl-4-features) — 몫을 나눠도 모자랄 때 링크 대역폭을 늘리는 방법

## 시리즈 자료 출처 안내

- [An Introduction to the Compute Express Link Interconnect](https://arxiv.org/abs/2306.11227) 3.2절(프로토콜 다중화와 ALMP), 6.1절(ARB/MUX의 위치)
- [The CXL Arbitrator & Multiplexer in a Nutshell](https://anysilicon.com/the-cxl-arbitrator-multiplexer-in-a-nutshell/) — CXL 2.0, 68B flit 기준의 WRR 예, vLSM, ALMP 순서
- [Rambus CXL Glossary](https://www.rambus.com/interface-ip/cxl-glossary/) — ALMP의 요청과 답, 거절될 때의 동작(68B flit 기준)
- Linux v6.12 [`drivers/perf/cxl_pmu.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/perf/cxl_pmu.c#L382-L414), QEMU v11.1.3 [`include/hw/cxl/cxl_component.h`](https://github.com/qemu/qemu/blob/v11.1.3/include/hw/cxl/cxl_component.h#L272-L287)

시리즈 전체의 자료 정책은 [Ch 1](/blog/embedded/hardware/cxl/chapter01-cxl-position#시리즈-자료-출처-안내)에 있습니다.
