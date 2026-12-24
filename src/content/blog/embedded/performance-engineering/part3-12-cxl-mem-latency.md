---
title: "CXL.mem 지연·대역폭 실측 — Direct·Switch·Pooled 토폴로지 비교"
slug: "embedded/performance-engineering/part3-12-cxl-mem-latency"
date: 2026-06-16T09:01:00
description: "CXL 메모리의 지연 시간이 direct·switch·pool 경로의 어디에서 늘어나는지 공개 측정값으로 나누어 보고, 그 값으로 내 작업의 속도 저하를 예측하는 계산과 포인터 체이싱 측정법을 정리합니다."
series: "Embedded Performance Engineering"
seriesOrder: 54
tags: [cxl, cxl-mem, latency, bandwidth, numa, mlc, stream]
topics: ["embedded"]
---

## 한 줄 요약

> **CXL 메모리로 옮긴 작업이 얼마나 느려지는지는 장치의 지연 시간만으로 정해지지 않습니다.** CPU가 메모리를 기다리며 멈춘 시간의 비율과 함께 계산해야 합니다. 같은 장치라도 기다리는 시간이 5%인 작업은 5%, 30%인 작업은 28% 느려진다는 계산이 나옵니다.

## 어떤 문제를 푸는가

메모리가 모자란 서버가 있습니다. 메인보드의 메모리 슬롯은 다 찼고, CXL 메모리를 붙이면 용량은 늘어납니다. 그런데 담당자가 궁금한 것은 용량이 아닙니다. **지금 10분 걸리는 작업이 옮긴 뒤에는 몇 분 걸리는가**입니다.

집 근처에 창고를 빌리는 것과 비슷합니다. 창고까지 왕복 10분이 걸려도, 하루에 한 번 가는 사람은 거의 불편하지 않고 5분마다 가는 사람은 일을 못 합니다. 거리와 함께 **얼마나 자주 가서 기다리는지**를 알아야 답이 나옵니다.

[3-11](/blog/embedded/performance-engineering/part3-11-cxl-interconnect)에서 호스트 CPU가 CXL.mem 프로토콜로 장치의 메모리를 일반 메모리처럼 읽고 쓴다는 것을 봤습니다. 이 글은 그 뒤를 이어 세 가지를 합니다.

1. 장치를 붙이는 세 방식(direct·switch·pool)에서 지연 시간이 어디에 더해지는지 공개된 측정값으로 나누어 봅니다.
2. 그 값으로 내 작업의 속도 저하를 예측하는 짧은 계산을 만듭니다.
3. 직접 잴 때 쓰는 포인터 체이싱 프로그램을 만들고, 틀린 값이 나오는 경우를 확인합니다.

CXL 장치의 숫자는 모두 공개된 논문과 발표 자료에서 옮겼습니다. 직접 실행한 결과는 Apple M2 Pro와 그 위의 가상머신에서 나왔고, **측정 방법과 계산식을 검산하는 데만** 씁니다. CXL의 성능으로 읽으면 안 됩니다.

용량의 MB는 1024 기준이고, 대역폭의 GB/s는 10⁹ byte 기준입니다.

## 지연 시간은 경로의 어디에서 더해지나

지연 시간(latency)은 CPU가 읽기 명령을 내고 데이터를 받을 때까지의 시간입니다. 메모리 칩 자체는 CXL 장치에서도 같은 DRAM입니다. 늘어나는 것은 거기까지 오가는 길입니다.

![direct는 CPU 내부 75~170 ns, 포트와 선로 65 ns, 장치 내부 25 ns, DRAM 35~40 ns를 더해 200~300 ns이고, 포트가 여럿인 pool 장치는 260~300 ns, switch를 거치면 왕복 220 ns 이상이 더해져 490~600 ns가 되는 세 경로 그림](/images/blog/perf-eng/diagrams/part3-12-latency-path.svg)

세 방식의 차이는 길 중간에 무엇이 있느냐입니다.

- **direct**: 장치를 서버 한 대의 CXL 포트에 바로 꽂습니다.
- **switch**: 서버와 장치 사이에 CXL switch를 둡니다. 네트워크 스위치처럼 포트가 많아 서버와 장치를 여럿 이을 수 있습니다.
- **pool**: 여러 서버가 메모리 묶음 하나를 나누어 씁니다. 만드는 방법이 둘입니다. 장치에 포트를 여러 개 달아 서버를 바로 붙이거나, switch 뒤에 장치를 모읍니다.

그래서 pool은 거리의 이름이 아닙니다. 포트가 여럿인 장치로 만든 pool은 direct에 가깝고, switch로 만든 pool은 switch만큼 멉니다. 앞의 장치를 multi-headed device라고 부릅니다. 이와 별도로, 장치 하나를 최대 16개의 논리 장치(LD, Logical Device)로 쪼개 서버마다 나누어 주는 MLD(Multi-Logical Device)도 있습니다([해설 논문](https://arxiv.org/abs/2306.11227) 4.1절). 서버에는 자기 몫의 LD만 보통의 메모리 장치처럼 보입니다.

### 측정으로 나눈 구간

그림의 숫자는 Microsoft 등이 쓴 Octopus 논문(arXiv v3, 2026년 4월)의 2절과 Figure 2에서 옮겼습니다. 저자들은 Intel Xeon 6에서 버스 분석기로 direct 경로를 나누어 쟀습니다. 네 구간의 작은 값끼리 더하면 75 + 65 + 25 + 35 = 200 ns, 큰 값끼리 더하면 300 ns입니다. 같은 CPU에서 로컬 DDR5는 약 115 ns였습니다.

여기서 볼 것은 두 가지입니다. 첫째, 가장 크게 흔들리는 구간은 장치가 아니라 CPU 내부입니다. Xeon 6 플랫폼 안에서도 이 구간이 75 ns에서 170 ns까지 벌어졌습니다. 둘째, switch는 한 번만 거치는 것 같아도 요청이 갈 때와 데이터가 올 때 두 번 지나갑니다. 지날 때마다 직렬 신호를 풀었다가 다시 만들어야 하므로 왕복에 220 ns 이상이 더 듭니다. direct 경로 하나를 거의 한 번 더 가는 셈입니다. 이 220 ns는 Octopus가 switch 제조사 XConn의 발표자료에서 인용한 값입니다. 저자들이 전체 경로를 잰 한가운데 값(P50)은 direct가 230~270 ns, switch가 490~600 ns였습니다.

### 목표값과 추정값은 따로 둡니다

자료를 찾다 보면 훨씬 작은 숫자도 나옵니다. 재는 구간이 다르거나, 아직 만들지 않은 장치를 계산한 값입니다.

| 숫자 | 성격 | 무엇을 뜻하나 |
|---|---|---|
| 80 ns | CXL이 정한 목표 | 장치의 핀에 읽기 요청이 들어와 데이터가 나갈 때까지. CPU와 선로는 빠짐 |
| 155 ns, 180 ns, 270 ns 초과 | 설계 단계의 가정 | 8소켓 pool, 16소켓 pool, switch를 넣은 32·64소켓 pool. 로컬 85 ns 기준 |
| 170 ns, 250 ns | 추정 | direct, switch 경유 |

첫 줄은 Intel의 CXL 설계자 등이 쓴 해설 논문의 6.1절에서 옮겼습니다. DRAM이나 HBM을 읽을 때 장치의 핀에서 핀까지 걸리는 시간의 목표값입니다. 둘째 줄은 Pond 논문(ASPLOS 2023)의 Figure 7, 셋째 줄은 같은 해설 논문의 Table 2입니다.

해설 논문은 switch가 왕복에 62~70 ns를 더한다고 추정했습니다. XConn 발표자료의 220 ns 이상과 세 배 넘게 차이 납니다. switch를 거친 전체 지연 시간도 추정값 250 ns는 Octopus가 잰 490~600 ns의 절반 수준입니다. **추정값만으로 계획을 세우지 않습니다.**

## 공개된 측정값을 한자리에 놓기

장치마다 서버도 도구도 다르므로 ns만 나란히 놓으면 비교가 어긋납니다. 그래서 같은 자료가 함께 적은 로컬 메모리의 값으로 나눈 **배수**를 붙였습니다.

| 경로 | 지연 시간 | 로컬 | 배수 | 읽기 대역폭 | 출처와 조건 |
|---|---:|---:|---:|---:|---|
| 원격 소켓 DDR5 | 193 ns | 111 ns | 1.74 | 120 GB/s | Melody Table 1, EMR2S |
| direct CXL-A | 214 ns | 111 ns | 1.93 | 24 GB/s | 같음, x8 |
| direct CXL-D | 239 ns | 117 ns | 2.04 | 52 GB/s | 같음, x16, EMR2S′ |
| direct CXL-B | 271 ns | 111 ns | 2.44 | 22 GB/s | 같음, x8 |
| direct CXL-C | 394 ns | 111 ns | 3.55 | 18 GB/s | 같음, FPGA로 만든 장치 |
| direct, 여러 장치 | 230~270 ns | 115 ns | 2.00~2.35 | — | Octopus Figure 2, P50 |
| pool, 포트 2개 | 267 ns | 115 ns | 2.32 | 30 GB/s | Octopus 2절, x8 포트당 |
| pool, switch 뒤 | 658 ns | 214 ns | 3.07 | — | CXL-CCL Table 1, MLC |
| switch 경유 | 490~600 ns | 115 ns | 4.26~5.22 | — | Octopus Figure 2, P50 |

원격 소켓은 CPU가 두 개인 서버에서 옆 CPU에 달린 메모리입니다. Melody는 CXL 장치 4종으로 작업 265개를 돌린 ASPLOS 2025 논문이고, EMR2S와 EMR2S′는 그 논문이 쓴 5세대 Xeon 서버의 이름입니다. 장치 이름 CXL-A~D도 이 논문의 것이라, 3-11에 나온 CXL-A·B·C와는 **이름만 같고 다른 장치**입니다. x8과 x16은 링크의 레인 수이고, MLC(Memory Latency Checker)는 Intel이 배포하는 측정 도구입니다. Octopus 세 줄의 배수는 어림입니다. 로컬 115 ns는 Xeon 6의 값인데, 포트 2개짜리 장치는 AMD EPYC 9825 서버에서, Figure 2의 값은 Xeon 6와 AMD Turin에서 쟀습니다. CXL-A·B·C는 Xeon 4세대와 5세대 서버에 달렸고 표의 값이 어느 쪽인지는 논문에 없어서, 5세대인 EMR2S의 111 ns로 나눴습니다. CXL-CCL은 로컬부터 214 ns로 길어 배수가 작게 나옵니다. 30 GB/s는 원문의 28 GiB/s를 환산했습니다. 두 switch 자료는 CPU 쪽 읽기 대역폭을 적지 않아 비워 두었습니다.

표에서 세 가지를 읽을 수 있습니다.

- **direct 안에서도 두 배 가까이 갈립니다.** CXL-A는 214 ns, CXL-C는 394 ns입니다. CXL-A가 쓰는 메모리는 CXL-B보다 한 세대 전인 DDR4인데도 더 빠릅니다. 장치의 컨트롤러가 DRAM 세대보다 크게 작용합니다. 3-11에서 본 장치 3종의 결론과 같습니다. 다만 3-11의 35%~3배는 원격 소켓과 비교한 값이라, 로컬로 나눈 이 표의 배수와 바로 견줄 수 없습니다.
- **포트를 늘린 pool은 direct보다 조금 깁니다.** Figure 2에서 direct는 230~270 ns, 포트가 2개나 4개인 장치는 260~300 ns입니다. 저자들의 AMD 서버에서는 233 ns 대 267 ns로 34 ns 차이였습니다.
- **switch는 자료끼리도 맞지 않습니다.** 위 두 자료 말고도, 같은 회사(XConn)의 switch를 쓴 2026년 8월 논문은 MLC로 220.5 ns와 47.2 GB/s를 보고합니다. 논문에 MLC의 실행 옵션이 없어 왜 다른지는 확인할 수 없었습니다. switch 구성은 카탈로그나 논문 하나로 정하지 말고 반드시 직접 잽니다.

## 내 작업은 얼마나 느려지나

지연 시간이 4배가 되면 작업도 4배 느려질까요? 대부분은 그렇지 않습니다. 작업에는 메모리와 상관없이 계산하는 시간이 있고, 그 시간은 그대로이기 때문입니다.

로컬 메모리에서 10초 걸리는 작업이 있다고 합시다. 그중 3초는 CPU가 DRAM의 답을 기다리며 멈춘 시간입니다. 지연 시간이 두 배인 메모리로 옮기면 7초는 그대로고 3초만 6초가 됩니다. 합이 13초이므로 1.3배입니다. 식으로 쓰면 다음과 같습니다.

$$
\text{실행 시간 배수} = 1 + s \times \left(\frac{L_{far}}{L_{local}} - 1\right)
$$

$s$는 로컬에서 돌 때 메모리를 기다리며 멈춘 시간의 비율이고, 이 글에서는 **대기 비율**이라고 부릅니다. $L$은 앞의 표에서 본 지연 시간입니다. 위 예는 $1 + 0.3 \times (2 - 1) = 1.3$입니다.

한계가 하나 더 있습니다. 작업이 초당 40 GB를 읽는데 장치가 24 GB/s밖에 못 내면, 지연 시간과 상관없이 실행 시간은 적어도 40 / 24 = 1.67배로 늘어납니다. 그래서 둘 중 큰 쪽을 답으로 씁니다. 다음 프로그램이 앞의 표에 이 계산을 적용합니다.

```python title="predict.py"
# predict.py - from two memory latencies to a slowdown estimate
PATHS = [  # name, local ns, far ns, far GB/s (None: not reported)
    ("remote socket",      111, 193, 120),
    ("direct CXL-A",       111, 214, 24),
    ("direct CXL-B",       111, 271, 22),
    ("direct CXL-C, FPGA", 111, 394, 18),
    ("pool, 2-port",       115, 267, 30.1),
    ("switch, low end",    115, 490, None),
    ("switch, high end",   115, 600, None),
]

def slowdown(stall, need, local, far, limit):
    """Run time on far memory divided by run time on local memory."""
    by_latency = 1 + stall * (far / local - 1)
    by_bandwidth = need / limit if limit else 0
    return max(by_latency, by_bandwidth)

def stall_from_two_runs(ratio, near, far):
    """Memory stall share, from a run on a second, slower node."""
    return (ratio - 1) / (far / near - 1)

print(f"{'path':20} {'ratio':>5} {'stall for +10%':>14} {'compute':>8} {'lookup':>7} {'scan':>6}")
for name, local, far, limit in PATHS:
    room = 0.10 / (far / local - 1)
    cells = [slowdown(s, need, local, far, limit)
             for s, need in ((0.05, 2), (0.30, 2), (0.10, 40))]
    print(f"{name:20} {far / local:5.2f} {room:14.1%} "
          + f"{cells[0]:8.2f} {cells[1]:7.2f} {cells[2]:6.2f}")

s = stall_from_two_runs(1.06, 111, 193)
print(f"\n6% slower on the remote socket -> stall share {s:.1%}")
for name, local, far, limit in PATHS[1:]:
    print(f"  {name:20} +{slowdown(s, 0, local, far, limit) - 1:.0%}")

print("\nshare of misses left on the far memory, lookup job, switch low end")
for f in (1.0, 0.5, 0.2, 0.1):
    print(f"  {f:4.0%}  {slowdown(0.30 * f, 0, 115, 490, None):.2f}")
```

```bash
python3 predict.py
```

출력의 첫 부분입니다.

```text
path                 ratio stall for +10%  compute  lookup   scan
remote socket         1.74          13.5%     1.04    1.22   1.07
direct CXL-A          1.93          10.8%     1.05    1.28   1.67
direct CXL-B          2.44           6.9%     1.07    1.43   1.82
direct CXL-C, FPGA    3.55           3.9%     1.13    1.76   2.22
pool, 2-port          2.32           7.6%     1.07    1.40   1.33
switch, low end       4.26           3.1%     1.16    1.98   1.33
switch, high end      5.22           2.4%     1.21    2.27   1.42
```

`ratio`는 지연 시간의 배수입니다. 나머지 세 열은 성격이 다른 세 작업의 실행 시간 배수입니다. 작업의 숫자는 제가 정한 가정입니다.

| 작업 | 대기 비율 | 필요한 대역폭 | 성격 |
|---|---:|---:|---|
| `compute` | 5% | 2 GB/s | 계산이 대부분인 작업 |
| `lookup` | 30% | 2 GB/s | 큰 해시 표를 여기저기 찾는 작업 |
| `scan` | 10% | 40 GB/s | 큰 배열을 차례로 훑는 작업 |

`lookup`은 지연 시간에 민감합니다. direct CXL-A에서 1.28배, switch에서는 1.98~2.27배로 나빠집니다. 처음에 물었던 10분짜리 작업이라면 12.8분과 19.8~22.7분입니다. `scan`은 순서가 뒤집힙니다. 지연 시간이 더 긴 2포트 pool(1.33배)이 CXL-A(1.67배)보다 낫습니다. 대역폭이 30 GB/s로 더 넓기 때문입니다. 같은 논문의 6.2절은 이 대역폭을 24.7 GiB/s(26.5 GB/s)로 적는데, 그 값을 넣어도 1.51배로 순서는 같습니다. 다만 이것은 서버 하나만 쓸 때입니다. 두 서버가 함께 쓰자 서버당 22.1 GiB/s(약 24 GB/s)에서 막혔습니다. 그때는 약 1.7배로 CXL-A와 비슷해지므로, pool의 대역폭은 옆 서버도 쓰는 상태에서 재야 합니다.

switch 두 줄의 `scan`은 대역폭 자료가 없어 지연 시간만 넣은 값이므로, 다른 줄과 비교하지 않습니다.

`stall for +10%`는 거꾸로 계산한 값입니다. 느려짐을 10%까지 참을 수 있다면 대기 비율이 얼마 이하여야 하는지 알려 줍니다. direct CXL-A는 10.8%까지 괜찮지만 switch는 2.4~3.1%가 한계입니다. **장치를 고르기 전에 작업의 대기 비율부터 재야 하는 이유**가 이 열에 있습니다.

실제 작업의 분포도 이 방향과 맞습니다. Melody에서 10%보다 적게 느려진 작업은 CXL-D에서 60%, CXL-A에서 54%, CXL-B에서 32%였습니다. Octopus는 10%까지 참는다고 할 때 옮길 수 있는 메모리를 포트가 여럿인 장치에서는 65%, switch에서는 35%로 추정했습니다.

## 대기 비율을 재는 두 가지 방법

### CPU 카운터로 어림하기

CPU는 멈춘 cycle을 셉니다. 4세대 Xeon이라면 Linux의 `perf`에 DRAM을 기다린 비율을 계산하는 지표가 들어 있습니다. 작업을 로컬 메모리에 두고 실행합니다. `./job`은 재려는 내 프로그램입니다.

CPU가 둘인 서버에서 Linux는 CPU와 그 옆 메모리를 **노드**라는 묶음으로 나누고 번호를 붙입니다. `numactl`의 `--cpunodebind`는 실행할 CPU의 노드를, `--membind`는 메모리를 가져올 노드를 고정합니다.

```bash
numactl --cpunodebind=0 --membind=0 perf stat -M tma_dram_bound -- ./job
```

이 지표는 마지막 캐시까지 놓친 load 때문에 멈춘 cycle을 전체 cycle로 나눈 값입니다(Linux v6.12의 `spr-metrics.json`). 쓰기와 prefetch(다음에 읽을 데이터를 미리 가져오는 기능)의 영향은 들어 있지 않습니다. 이 글의 환경은 Arm이라 이 명령은 실행하지 않았습니다. Melody도 한쪽 메모리에서만 센 멈춤으로는 느려짐을 설명할 수 없고, 두 메모리에서 센 값의 **차이**를 써야 한다고 적습니다. 그러니 첫 어림으로만 씁니다.

### 느린 메모리에서 한 번 더 돌리기

CXL 장치가 없어도 CPU가 둘인 서버는 많습니다. 원격 소켓의 메모리는 Melody의 서버에서 로컬보다 1.7배쯤 느리므로 연습용 '먼 메모리'가 됩니다. Pond의 저자들도 이 방법으로 CXL을 흉내 냈습니다.

```bash
numactl --cpunodebind=0 --membind=0 ./job   # near: local socket
numactl --cpunodebind=0 --membind=1 ./job   # far: the other socket's memory
```

두 실행 시간의 비로 식을 거꾸로 풀면 대기 비율이 나옵니다. 원격 소켓에서 6% 느려졌고 지연 시간이 111 ns와 193 ns라면 $s = 0.06 / (193/111 - 1) = 8.1\%$입니다. `predict.py`의 둘째 출력이 이 값으로 다른 장치를 예측합니다. 대역폭은 넣지 않았습니다.

```text
6% slower on the remote socket -> stall share 8.1%
  direct CXL-A         +8%
  direct CXL-B         +12%
  direct CXL-C, FPGA   +21%
  pool, 2-port         +11%
  switch, low end      +26%
  switch, high end     +34%
```

원격 소켓에서 6%면 가벼워 보이지만 switch에서는 26~34%가 됩니다. 측정 오차도 같은 비율로 커집니다. 6%가 아니라 3%나 9%였다면 switch의 낮은 쪽 예측은 26%가 아니라 13%나 40%입니다. 예측이 중요할수록 두 실행을 여러 번 번갈아 돌려 오차를 먼저 줄입니다.

### 이 예측이 빗나가는 곳

이 식은 지연 시간이 늘어도 대기의 모양이 그대로라고 가정합니다. 실제로는 더 나빠질 수 있습니다. Melody는 지연 시간이 길어질수록 느려짐이 그보다 가파르게 커지는 작업이 있다고 보고합니다. 원인 하나는 prefetch입니다. 메모리가 멀어지면 미리 가져온 데이터도 제때 도착하지 못합니다.

그래서 계산 결과는 이렇게 씁니다. **허용치를 크게 넘는 구성은 뒤로 미루고, 경계에 있거나 통과한 구성은 실제 장치에서 확인합니다.**

## 지연 시간을 올바로 재기

식에 넣을 지연 시간은 어떻게 잴까요? 배열을 차례로 읽으며 시간을 재면 안 됩니다. CPU가 다음 자리를 예측해 미리 가져오고, 여러 읽기를 겹쳐 보내기 때문에 실제보다 훨씬 짧게 나옵니다.

3-11에서 쓴 **포인터 체이싱**(pointer chasing)은 이 두 가지를 막습니다. 보물찾기 쪽지와 같습니다. 쪽지를 펼쳐야 다음 장소를 알 수 있으므로 미리 갈 수도, 두 곳을 동시에 갈 수도 없습니다. 메모리에서는 읽은 값이 다음에 읽을 위치가 되고, 순서는 무작위로 섞습니다.

다음 프로그램이 그 일을 합니다. `-w`는 읽기 사이에 계산을 넣고, `-c`는 서로 독립인 사슬을 여러 개 돌리고, `-t`는 옆에서 메모리를 계속 읽는 스레드를 띄웁니다.

```c title="memlat.c"
// memlat.c - measure load latency by pointer chasing (Linux, macOS)
#define _GNU_SOURCE
#include <pthread.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/mman.h>
#include <time.h>
#include <unistd.h>

enum { LINE = 128, REPS = 41, MAXC = 16, MAXT = 64, LOADS = 400000 };

static size_t bytes = 256u << 20;               /* -m MB: buffer size */
static int chains = 1, work = 0, threads = 0;   /* -c, -w, -t */
static int huge = 0;                            /* -H: huge pages (Linux) */
static atomic_int stop;
static atomic_ullong moved;

static double now_ns(void)
{
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return t.tv_sec * 1e9 + t.tv_nsec;
}

static char *get_buffer(void)
{
    void *p;
    if (posix_memalign(&p, 2u << 20, bytes)) exit(1);
#ifdef MADV_HUGEPAGE
    madvise(p, bytes, huge ? MADV_HUGEPAGE : MADV_NOHUGEPAGE);
#endif
    for (size_t i = 0; i < bytes; i += 4096) ((char *)p)[i] = 1; /* place pages now */
    return p;
}

static void *traffic(void *arg)                 /* reads its own buffer in order */
{
    uint64_t *b = (uint64_t *)get_buffer(), sum = 0;
    while (!stop)
        for (size_t i = 0; i < bytes / 8 && !stop; i += 1u << 17) {
            for (size_t j = 0; j < 1u << 17; j++) sum += b[i + j];
            moved += 1u << 20;
        }
    *(uint64_t *)arg = sum;
    return NULL;
}

static int cmp(const void *a, const void *b)
{
    double x = *(const double *)a, y = *(const double *)b;
    return (x > y) - (x < y);
}

int main(int argc, char **argv)
{
    for (int o; (o = getopt(argc, argv, "m:c:w:t:H")) != -1;) {
        if (o == 'm') bytes = (size_t)atoi(optarg) << 20;
        else if (o == 'c') chains = atoi(optarg);
        else if (o == 'w') work = atoi(optarg);
        else if (o == 't') threads = atoi(optarg);
        else if (o == 'H') huge = 1;
        else return 2;
    }
    if (chains < 1 || chains > MAXC || threads < 0 || threads > MAXT || !bytes) return 2;

    /* Link all lines into one random cycle. Each line stores an offset. */
    size_t n = bytes / LINE, *order = malloc(n * sizeof *order);
    char *buf = get_buffer();
    uint64_t x = 88172645463325252u;
    if (!order) return 1;
    for (size_t i = 0; i < n; i++) order[i] = i * LINE;
    for (size_t i = n - 1; i > 0; i--) {
        x ^= x << 13; x ^= x >> 7; x ^= x << 17;
        size_t j = x % (i + 1), t = order[i];
        order[i] = order[j]; order[j] = t;
    }
    for (size_t i = 0; i < n; i++) *(uint64_t *)(buf + order[i]) = order[(i + 1) % n];

    /* Check the cycle: a short one would time a smaller buffer. */
    size_t seen = 0;
    uint64_t pos = 0;
    do { pos = *(uint64_t *)(buf + pos); seen++; } while (pos && seen <= n);
    if (seen != n) { puts("broken cycle"); return 1; }

    uint64_t p[MAXC];
    for (int c = 0; c < chains; c++) p[c] = order[n / chains * c];
    free(order);

    pthread_t id[MAXT];
    static uint64_t sink[MAXT];
    for (int i = 0; i < threads; i++) pthread_create(&id[i], NULL, traffic, &sink[i]);
    if (threads) sleep(1);

    double ns[REPS], begin = now_ns();
    unsigned long long before = moved;
    for (int r = 0; r < REPS; r++) {
        double t0 = now_ns();
        for (long i = 0; i < LOADS / chains; i++)
            for (int c = 0; c < chains; c++) {
                uint64_t next = *(uint64_t *)(buf + p[c]), k = next, z;
                for (int w = 0; w < work; w++) k = k * 3 + 1;
                z = k;
                __asm__ volatile("" : "+r"(z)); /* the compiler must not know z == k */
                p[c] = next ^ k ^ z;            /* equals next, but waits for the work */
            }
        ns[r] = (now_ns() - t0) / (LOADS / chains * chains);
    }
    double gbs = (moved - before) / (now_ns() - begin);
    stop = 1;
    for (int i = 0; i < threads; i++) pthread_join(id[i], NULL);

    qsort(ns, REPS, sizeof *ns, cmp);
    printf("%zu MB, chains %d, work %d, traffic %d: min %.1f median %.1f max %.1f ns",
           bytes >> 20, chains, work, threads, ns[0], ns[REPS / 2], ns[REPS - 1]);
    if (threads) printf(", %.1f GB/s", gbs);
    puts("");
    return p[0] % LINE != 0;
}
```

```bash
cc -std=gnu11 -O2 -Wall -Wextra -o memlat memlat.c -lpthread
./memlat -m 256
```

코드에서 볼 곳은 네 군데입니다.

- 시작하기 전에 사슬을 한 바퀴 돌아 모든 줄을 정확히 한 번씩 지나는지 셉니다. 사슬이 짧게 닫히면 작은 버퍼, 곧 캐시를 재게 됩니다.
- 그 한 바퀴가 워밍업도 겸합니다. page는 버퍼를 만들 때 미리 써서 배정해 둡니다.
- 읽기 40만 번의 평균을 한 값으로 삼고, 이것을 41번 되풀이해 최솟값·중앙값·최댓값을 적습니다. 읽기 하나하나의 분포가 아니므로, 앞의 표에 나온 P50이나 뒤에 나올 p99와는 다른 값입니다.
- 줄 간격은 128 byte입니다. 캐시 라인이 64 byte인 CPU에서 옆 줄을 함께 가져오는 경우까지 피하려는 값입니다.

### 답을 아는 경우로 검산하기

이 도구와 앞의 식이 맞는지 M2 Pro에서 확인했습니다. 여기서는 L2 캐시에 들어가는 1 MB 버퍼를 '가까운 메모리', DRAM까지 가는 256 MB 버퍼를 '먼 메모리'로 놓았습니다. 읽기 사이에 곱셈을 0개, 40개, 80개, 160개 넣어 계산이 많은 작업을 흉내 냈습니다.

```bash
for w in 0 40 80 160; do
  for m in 1 256; do ./memlat -m $m -w $w; done
done
```

이 명령을 다섯 번 되풀이해 조건마다 가장 작은 값을 골랐습니다. 첫 줄에서 두 지연 시간은 8.2 ns와 127.2 ns입니다. 여기에는 `memlat`이 읽기마다 위치를 저장하고 섞는 시간도 들어 있습니다. 두 버퍼에 같은 비용이 붙으므로 아래 예측에는 영향이 없습니다. 나머지 줄의 대기 비율은 8.2 ns를 가까운 쪽 시간으로 나눈 값이고, 예측은 그 비율을 앞의 식에 넣은 결과입니다.

| 곱셈 | 가까운 쪽 | 대기 비율 | 예측한 먼 쪽 | 측정한 먼 쪽 |
|---:|---:|---:|---:|---:|
| 0 | 8.2 ns | 100% | — | 127.2 ns |
| 40 | 45.1 ns | 18.2% | 164.1 ns | 164.7 ns |
| 80 | 82.0 ns | 10.0% | 201.0 ns | 202.4 ns |
| 160 | 156.0 ns | 5.3% | 275.0 ns | 275.3 ns |

예측은 1% 안에서 맞았습니다. 읽기가 하나씩 차례로 일어나고 계산과 겹치지 않게 만든 프로그램이라 이만큼 맞습니다. 실제 작업에서는 읽기가 겹칩니다. 사슬을 여러 개로 늘리면 그 효과가 보입니다. 사슬끼리는 서로 기다리지 않으므로 CPU가 읽기를 겹쳐 보냅니다.

| 독립인 사슬 | 1 | 2 | 4 | 8 |
|---|---:|---:|---:|---:|
| 읽기당 시간 (256 MB) | 127.2 ns | 64.3 ns | 33.0 ns | 17.9 ns |

메모리는 그대로인데 읽기 하나에 드는 시간은 7분의 1이 됐습니다. 그래서 **'캐시 miss 횟수 × 지연 시간'으로 느려짐을 계산하면 크게 틀립니다.** 식에 miss 횟수가 아니라 멈춘 시간의 비율을 넣은 이유입니다.

### 포인터를 그대로 저장하면 생기는 일

처음에는 흔히 하듯 다음 줄의 주소를 버퍼에 그대로 저장했습니다. 사슬만 돌릴 때는 차이가 없었는데, 읽기 사이에 곱셈 160개를 넣자 먼 쪽이 275.3 ns가 아니라 172.2 ns로 나왔습니다. 예측보다 100 ns 넘게 빠릅니다.

원인으로 짐작되는 것은 Apple CPU의 특이한 prefetcher입니다. GoFetch 연구는 M1·M2·M3가 읽어 온 데이터 가운데 **주소처럼 생긴 값**을 찾아 그곳을 미리 읽는다는 것을 밝혔습니다. 계산하는 동안 다음 줄이 먼저 도착했다면 이 숫자가 설명됩니다. [3-11](/blog/embedded/performance-engineering/part3-11-cxl-interconnect)의 `chase.c`도 주소를 저장하지만, 읽기 사이에 계산이 없어 이 문제를 겪지 않았습니다. 저장하는 값을 주소에서 버퍼 안의 위치로 바꾸자 현상이 사라졌고, 위 프로그램은 이 방식을 씁니다. 비슷한 기능은 13세대 Intel CPU에서도 확인됐지만, 동작하는 조건은 더 까다롭습니다.

## CXL 노드에서 잴 때의 순서

Linux에서 CXL 메모리는 보통 CPU 없이 메모리만 있는 NUMA 노드로 보입니다. NUMA(Non-Uniform Memory Access)는 메모리마다 거리가 다른 구조입니다. 장치가 노드로 올라오는 과정은 [CXL 메모리 진단](/blog/tools/debugging/memory/chapter06-cxl-memory-diagnostics)에 있습니다.

### 도구부터 의심하기: 같은 메모리 두 번 재기

CXL을 재기 전에 할 일이 있습니다. **차이가 없어야 하는 두 곳을 재서 도구가 만드는 가짜 차이를 확인하는 것**입니다. 이를 위해 메모리를 두 노드로 나눈 가상머신을 만들었습니다(QEMU 11.2.0, HVF, Alpine Linux 3.25.1, 커널 7.3.9). 노드 1에는 CXL 노드처럼 CPU가 없습니다. 하지만 두 노드 모두 실제로는 같은 M2 Pro의 메모리이므로 답은 '차이 없음'입니다. 아래 출력에서 `free` 줄은 뺐습니다.

```text
# numactl -H
available: 2 nodes (0-1)
node 0 cpus: 0 1 2 3 4 5 6 7
node 0 size: 2923 MB
node 1 cpus:
node 1 size: 3008 MB
node distances:
node     0    1
   0:   10   20
   1:   20   10
```

`node distances`는 노드 1이 두 배 멀다고 말합니다. 이 값은 제가 QEMU 옵션으로 적어 넣은 숫자입니다. 실제 서버에서도 펌웨어가 적어 준 상대값일 뿐이니 지연 시간의 배수로 쓰지 않습니다.

두 노드를 번갈아 다섯 번씩 쟀습니다. `-H`는 2 MB짜리 큰 page를 요청합니다.

```bash
for i in 1 2 3 4 5; do
  for n in 0 1; do
    printf "node%d  " $n; numactl --cpunodebind=0 --membind=$n ./memlat -H
  done
done
```

결과는 다음과 같습니다. `min`과 `median`을 견주어 봅니다.

```text
node0  256 MB, chains 1, work 0, traffic 0: min 143.0 median 146.4 max 157.4 ns
node1  256 MB, chains 1, work 0, traffic 0: min 141.6 median 146.2 max 180.0 ns
node0  256 MB, chains 1, work 0, traffic 0: min 141.4 median 145.4 max 181.2 ns
node1  256 MB, chains 1, work 0, traffic 0: min 142.2 median 148.9 max 159.6 ns
node0  256 MB, chains 1, work 0, traffic 0: min 142.3 median 144.9 max 156.9 ns
node1  256 MB, chains 1, work 0, traffic 0: min 142.1 median 148.9 max 202.4 ns
node0  256 MB, chains 1, work 0, traffic 0: min 142.6 median 144.5 max 149.7 ns
node1  256 MB, chains 1, work 0, traffic 0: min 144.2 median 146.7 max 162.6 ns
node0  256 MB, chains 1, work 0, traffic 0: min 143.0 median 150.9 max 188.7 ns
node1  256 MB, chains 1, work 0, traffic 0: min 143.2 median 164.1 max 504.9 ns
```

다른 작업이 함께 도는 컴퓨터라 마지막 줄의 중앙값은 164.1 ns까지 올랐습니다. 이 줄만 봤다면 '노드 1이 9% 느리다'고 썼을 것입니다. 최솟값은 열 번 모두 141.4~144.2 ns로 2% 안에 있습니다. 방해하는 작업은 시간을 늘리기만 하므로, 부하가 없는 지연 시간을 구할 때는 최솟값이 덜 흔들립니다. 그래도 만능은 아닙니다. 컴퓨터가 훨씬 바쁠 때 되풀이하자 최솟값도 한 번은 180.0 ns까지 올랐습니다. 그래서 한 번이 아니라 번갈아 여러 번 잽니다.

큰 page를 쓰지 않으면(`-H` 없이) 최솟값이 157.0 ns로 늘었습니다. page가 작으면 주소 변환표를 찾는 시간이 섞이기 때문입니다. 두 노드를 비교할 때는 page 크기도 같게 맞춥니다.

측정하는 동안 다른 터미널에서 `numastat -p`를 실행하면 메모리가 정말 그 노드에 있는지 볼 수 있습니다. 다음은 버퍼를 1024 MB로 키워 노드 1에 둔 실행에서 일부 줄만 옮긴 것입니다.

```text
# numastat -p memlat
Per-node process memory usage (in MBs) for PID 2122 (memlat)
                           Node 0          Node 1           Total
Private                      0.46         1024.04         1024.50
```

없는 노드를 적으면 실행되지 않습니다. 이 가상머신에서 `numactl --membind=2 true`는 `<2> is invalid`를 출력하고 종료 코드 1로 끝났습니다.

### Intel 서버에서는 MLC로 대조하기

앞에 나온 MLC는 Melody와 CXL-CCL이 쓴 도구입니다. CPU 없는 노드도 잴 수 있고, 재는 동안 하드웨어 prefetcher를 끕니다. 그래서 root 권한이 필요합니다.

```bash
sudo ./mlc --latency_matrix     # idle latency, node by node
sudo ./mlc --idle_latency       # idle latency, one CPU and one buffer
sudo ./mlc --bandwidth_matrix   # bandwidth, node by node
sudo ./mlc --loaded_latency     # latency while other threads generate traffic
```

`_matrix`가 붙은 두 명령의 표는 가로줄이 요청하는 CPU 쪽, 세로 열이 메모리 노드입니다. 프로그램을 돌릴 CPU의 줄에서 CXL 노드의 열을 찾아 `memlat`의 값과 비교합니다. `--loaded_latency`가 어느 노드를 재는지는 Intel 페이지에 없으므로, 노드를 고르는 옵션을 도구의 readme에서 확인하고 씁니다. Intel 페이지(v3.13)가 적은 지원 운영체제는 Linux와 Windows이고 Arm에 대한 언급은 없습니다. 이 글의 환경은 Arm이라 MLC는 실행하지 않았습니다.

### 부하를 준 지연 시간도 재기

지금까지는 읽기를 하나씩만 보냈습니다. 도로가 비었을 때의 통근 시간을 잰 셈입니다. 실제 작업은 출퇴근 시간에 달립니다. `-t`로 옆에서 메모리를 읽는 스레드를 늘리며 다시 잽니다.

```bash
for t in 0 1 2 3 4 5 6 7; do numactl --cpunodebind=0 --membind=1 ./memlat -H -t $t; done
```

| 읽는 스레드 | 대역폭 (GB/s) | 지연 시간 중앙값 (ns) |
|---:|---:|---:|
| 0 | — | 144.1 |
| 1 | 19.2 | 150.8 |
| 2 | 34.1 | 174.2 |
| 3 | 48.1 | 199.9 |
| 4 | 56.9 | 205.9 |
| 5 | 62.9 | 220.3 |
| 6 | 51.4 | 337.4 |
| 7 | 38.0 | 575.4 |

대역폭은 옆 스레드들이 읽은 양입니다.

부하가 있을 때의 지연 시간이 알고 싶은 값이므로 여기서는 최솟값이 아니라 중앙값을 봅니다. 스레드 5개까지는 대역폭과 지연 시간이 함께 올랐습니다. 6개와 7개에서는 지연 시간이 더 늘었는데 대역폭은 62.9 GB/s에서 38.0 GB/s로 떨어졌습니다.

이 표만으로는 원인을 가를 수 없습니다. 메모리 앞에 요청이 몰려 줄을 서도 지연 시간이 늘고, 다른 프로그램이 CPU를 빼앗아도 늘어납니다. 가상머신의 CPU는 8개이고, 스레드가 7개면 재는 스레드까지 8개를 모두 씁니다. 호스트에서도 다른 작업이 돌고 있었습니다. 같은 명령을 되풀이하자 값도 크게 달라졌습니다.

| 되풀이 | 스레드 | 대역폭 (GB/s) | 지연 시간 중앙값 (ns) |
|---|---:|---:|---:|
| 첫 번째(위의 표) | 5 | 62.9 | 220.3 |
| 두 번째, 컴퓨터가 더 바쁠 때 | 5 | 28.5 | 631.5 |
| 세 번째 | 3 | 60.3 | 155.7 |

그래서 대역폭과 지연 시간은 꼭 함께 보고, 여러 번 잽니다. 되풀이할 때마다 **같은 대역폭에서** 지연 시간이 치솟으면 메모리가 꽉 찼다는 신호입니다. 두 번째 실행처럼 대역폭 자체가 흔들리면 그 값은 장치의 성질로 읽지 않습니다. 위의 표도 메모리의 한계가 아니라 재는 방법의 예로만 봅니다.

CXL 장치는 로컬 메모리보다 낮은 대역폭에서 지연 시간이 오르기 시작합니다. Melody에 따르면 로컬과 원격 소켓은 최대 대역폭의 90~95%까지 지연 시간이 안정적이었지만, CXL 장치는 50~86%에서 이미 평균 60 ns 이상 늘었습니다. CXL-A와 CXL-B는 포화 근처에서 약 350 ns에서 1.2 µs로 뛰었습니다. 다만 x16인 CXL-D는 포화 근처까지 로컬처럼 안정적이었습니다. 그러니 `predict.py`에 넣을 $L_{far}$는 빈 상태의 값이 아니라 **내 작업이 쓰는 대역폭에서 잰 값**이어야 합니다.

### 대역폭은 번갈아 여러 번 재기

대역폭은 [2-08](/blog/embedded/performance-engineering/part2-08-memory-bandwidth)에서 다룬 STREAM으로 잽니다. 배열 하나가 8천만 개 `double`(6.4 × 10⁸ byte, 약 610 MB)이라 캐시보다 훨씬 큽니다. 노드 0과 1을 번갈아 다섯 번 돌렸습니다(STREAM 5.10, GCC 15.2.0).

```bash
gcc -O3 -fopenmp -DSTREAM_ARRAY_SIZE=80000000 -DNTIMES=10 -o stream stream.c
OMP_NUM_THREADS=8 numactl --cpunodebind=0 --membind=0 ./stream
OMP_NUM_THREADS=8 numactl --cpunodebind=0 --membind=1 ./stream
```

배열 셋을 모두 쓰는 Triad 커널의 Best Rate입니다. Copy와 Scale에서도 노드 1이 40% 넘게 빠르게 나온 실행이 있었습니다.

| 실행 | 1 | 2 | 3 | 4 | 5 |
|---|---:|---:|---:|---:|---:|
| 노드 0 (GB/s) | 70.7 | 88.6 | 105.2 | 102.1 | 97.6 |
| 노드 1 (GB/s) | 101.0 | 72.1 | 101.4 | 76.0 | 112.5 |

같은 메모리인데 첫 실행만 보면 노드 1이 43% 빠르고, 넷째 실행만 보면 26% 느립니다. 이 컴퓨터에서는 STREAM을 한 번씩 돌려 나온 40% 차이도 아무 뜻이 없습니다. **실제 장치를 비교할 때도 같은 노드를 두 번 잰 차이보다 큰 차이만 결론으로 삼습니다.**

## 느려짐을 줄이려면 무엇을 남길까

지금까지는 작업의 메모리를 모두 CXL로 옮긴다고 가정했습니다. 자주 읽는 부분을 로컬에 남기면 CXL까지 가는 miss의 비율만큼만 손해를 봅니다. `lookup`을 switch 뒤로 옮길 때의 계산입니다.

```text
share of misses left on the far memory, lookup job, switch low end
  100%  1.98
   50%  1.49
   20%  1.20
   10%  1.10
```

miss의 20%만 CXL로 가면 1.98배가 1.20배로 줄어듭니다. 여기서 20%는 메모리 용량의 비율이 아니라 **miss의 비율**입니다. 거의 읽지 않는 메모리라면 용량의 절반을 옮겨도 miss는 몇 %일 수 있습니다.

그렇다면 어느 메모리를 거의 읽지 않을까요? Linux의 DAMON(Data Access MONitor)이 알려 줍니다. 도서관 사서가 책을 다 세지 않고 서가마다 한 권씩 꺼내 먼지를 보는 식입니다. 이웃한 page를 region으로 묶고, region마다 page 하나만 골라 접근이 있었는지 봅니다. 자세한 동작과 설정은 [5-11](/blog/embedded/performance-engineering/part5-11-cxl-profiling-tools)에 있습니다.

답을 아는 프로그램으로 확인해 봅니다. 448 MB는 처음에 한 번만 쓰고, 64 MB는 계속 씁니다. `MiB`는 `1 << 20`이고 `end`는 끝낼 시각이며, 두 정의와 주소를 출력하는 줄은 생략했습니다.

```c
char *cold = malloc(448 * MiB), *hot = malloc(64 * MiB);
memset(cold, 1, 448 * MiB);                  /* touched once */
while (time(NULL) < end)
    for (size_t i = 0; i < 64 * MiB; i += 4096) hot[i]++;
```

사용자 공간 도구 [damo](https://github.com/damonitor/damo) 3.4.5로 25초 동안 기록했습니다. DAMON이 켜진 커널이 필요해서 이 실험은 Debian 13 가상머신(커널 6.12.116)에서 했습니다. `damo record`는 Ctrl+C를 누르면 멈춥니다.

```bash
./hotcold 40 &                       # prints hot=0xffff60e7e010 cold=0xffff64e7f010
damo record -o damon.data $(pgrep -n hotcold)
damo report access -i damon.data --style detailed --raw_number
```

마지막 결과를 표로 옮기면 다음과 같습니다. 5 ms마다 확인하므로 가장 높은 빈도는 200 Hz입니다.

| region의 시작 주소 | 크기 | 접근 빈도 | 그 상태가 이어진 시간 |
|---|---:|---:|---:|
| `0xffff60e7e000` | 64 MB | 200 Hz | 100 ms |
| `0xffff64e7e000`부터 4개 | 합계 450.06 MB | 0 Hz | 16.8~22.9 s |

계속 쓴 64 MB가 region 하나로, 한 번만 쓴 448 MB는 0 Hz로 나왔습니다. 합계가 2 MB쯤 큰 것은 region의 경계가 `malloc`한 범위와 정확히 같지 않기 때문입니다. CXL로 보낼 후보는 0 Hz인 region들입니다.

후보를 고른 뒤 실제로 옮기는 일은 커널에 맡길 수 있습니다. 커널은 노드를 빠르기에 따라 tier라는 층으로 나누고, 차가운 page를 아래층으로 내립니다. tier 번호를 읽는 법과 page를 내리고 올리는 실험은 [Tiered Memory 진단](/blog/tools/debugging/memory/chapter07-tiered-memory-diagnostics)에 있습니다.

## 어느 방식을 고를까

대기 비율과 필요한 대역폭을 알면 남는 선택지가 줄어듭니다. 아래 기준의 비율은 '10%까지 느려져도 된다'는 가정으로 `stall for +10%` 열에서 가져왔습니다.

| 내 작업 | 먼저 볼 방식 | 이유 |
|---|---|---|
| 대기 비율이 10%를 넘고 자주 쓰는 메모리를 가를 수 없음 | 로컬 DRAM 증설 | 가장 빠른 direct에서도 10% 넘게 느려집니다. |
| 대기 비율이 7~10%, 서버 한 대의 용량이 모자람 | 지연 시간이 로컬의 두 배 안팎인 direct | CXL-A(1.93배)는 10.8%까지, CXL-D(2.04배)는 9.6%까지 버팁니다. |
| 대기 비율이 3~7%, 서버 한 대의 용량이 모자람 | direct | CXL-A·B·D가 기준 안에 듭니다. FPGA로 만든 CXL-C는 3.9%까지입니다. |
| 대기 비율이 3~7%, 서버 몇 대가 남는 메모리를 나눠 써야 함 | 포트가 여럿인 pool | direct보다 조금 느립니다. 서버 수는 장치의 포트 수로 제한됩니다. |
| 대기 비율이 2.4% 아래이거나 차가운 데이터만 보냄 | switch도 가능 | 600 ns인 switch도 기준 안에 듭니다. 2.4~3.1%라면 쓰려는 switch의 지연 시간을 먼저 잽니다. |
| 필요한 대역폭이 장치 하나를 넘음 | 레인이 많은 장치, 여러 장치에 나누어 배치 | 지연 시간보다 대역폭이 먼저 막힙니다. |

허용치가 다르면 `predict.py`의 `0.10`을 바꿉니다.

## 자주 보는 함정과 안티패턴

> ⚠️ 목표값 80 ns를 CXL 메모리의 지연 시간으로 읽기

80 ns는 장치의 핀에서 핀까지입니다. CPU 내부와 선로가 빠져 있어 프로그램이 느끼는 200~300 ns와 비교할 수 없습니다.

> ⚠️ 커널이 알려 주는 지연 시간을 측정값으로 쓰기

서버에 따라 `/sys/devices/system/node/node1/access0/initiators/read_latency`에 ns 값이 보입니다. 커널 문서는 이 값이 플랫폼의 정격값(rated)이라고 적습니다. 배치를 정하는 참고값이지 부하가 걸린 실제 값이 아닙니다.

> ⚠️ 옆 소켓의 CXL 장치를 재기

장치가 꽂힌 소켓과 프로그램이 도는 소켓이 다르면 소켓 사이의 길이 하나 더 붙습니다. Melody의 CXL-A는 이때 214 ns에서 375 ns로 늘었습니다. `--cpunodebind`에는 장치가 꽂힌 소켓의 노드를 적습니다.

> ⚠️ 평균만 보기

Melody의 CXL-B와 CXL-C에서는 1,000번에 한 번꼴로 나오는 느린 읽기(p99.9)가 중앙값보다 최대 약 160 ns 길었습니다. 응답 시간의 약속이 있는 작업이라면 평균과 함께 p99도 잽니다. p99를 읽는 법은 [성능 지표 정의](/blog/embedded/performance-engineering/part1-02-metrics)에 있습니다.

## 정리

- Octopus의 한가운데 값(P50)은 direct 230~270 ns, 포트가 여럿인 pool 260~300 ns, switch 경유 490~600 ns였습니다. pool이 멀지 가까울지는 switch를 거치느냐가 정합니다.
- 실행 시간 배수는 `1 + 대기 비율 × (지연 시간 배수 − 1)`과 `필요한 대역폭 ÷ 장치의 대역폭` 가운데 큰 쪽입니다. 탈락시킬 구성을 고르는 데 쓰고, 남은 구성은 장치에서 확인합니다.
- CXL 장치가 없어도 원격 소켓에서 한 번 더 돌리면 대기 비율을 구할 수 있습니다.
- 지연 시간은 무작위 포인터 체이싱으로 재고, 같은 노드를 두 번 재서 도구의 오차부터 확인합니다.
- 자주 읽는 메모리를 로컬에 남기면 CXL로 가는 miss의 비율만큼만 느려집니다.

다음 [CXL 성능 프로파일링 도구](/blog/embedded/performance-engineering/part5-11-cxl-profiling-tools)에서는 장치가 노드로 올라왔는지, 어떤 코드가 CXL 메모리를 읽는지를 `cxl`·DAMON·`perf mem`으로 확인합니다.

## 관련 항목

- [3-11: CXL Interconnect 분석](/blog/embedded/performance-engineering/part3-11-cxl-interconnect) — CXL의 세 프로토콜과 링크 대역폭의 상한
- [2-08: 메모리 대역폭 분석](/blog/embedded/performance-engineering/part2-08-memory-bandwidth) — STREAM의 커널과 byte 계산 규칙
- [CXL.mem 프로토콜 분해](/blog/embedded/hardware/hbm/chapter10-cxl-mem-protocol) — 지연 시간이 길수록 더 많은 요청을 겹쳐야 대역폭이 나오는 이유
- [메모리 풀링과 데이터센터 토폴로지](/blog/embedded/hardware/hbm/chapter12-cxl-pooling-fabric) — pool로 메모리를 얼마나 아낄 수 있는지

## 참고 자료

- [Octopus: Enhancing CXL Memory Pods via Sparse Topology](https://arxiv.org/abs/2501.09020v3), arXiv v3, 2026-04-03 — 2절(구간별 지연 시간, 장치 종류), Figure 2(P50), 4.1·4.2절(옮길 수 있는 비율), 6.2절(233 ns와 267 ns)
- [Systematic CXL Memory Characterization and Performance Analysis at Scale](https://doi.org/10.1145/3676641.3715987)(Melody), ASPLOS 2025 — Table 1(지연 시간·대역폭), 3.2절(부하와 tail), 4절(느려짐의 분포), 5절(멈춘 cycle의 차이)
- [Pond: CXL-Based Memory Pooling Systems for Cloud Platforms](https://arxiv.org/abs/2203.00241), ASPLOS 2023 — Figure 7(구간별 가정), 3.3절·6.1절(원격 소켓으로 흉내 낸 실험)
- [CXL-CCL: Inter-Node Collective GPU-Communication Using a CXL Shared Memory Pool](https://arxiv.org/abs/2602.22457v3), arXiv v3, 2026-05-06 — Table 1(MLC로 잰 switch 뒤 pool)
- [Building A CSFQ-Inspired Transport for Switched CXL Memory Pooling](https://arxiv.org/abs/2608.21731v1), arXiv v1, 2026-08-22 — 2.3절(220.5 ns)
- [An Introduction to the Compute Express Link (CXL) Interconnect](https://arxiv.org/abs/2306.11227) — 4.1절(MLD), 6.1절(핀에서 핀까지의 목표값), 6.2절과 Table 2(구성별 추정값)
- [GoFetch](https://gofetch.fail/) — 주소처럼 생긴 값을 미리 읽는 prefetcher
- [Intel Memory Latency Checker](https://www.intel.com/content/www/us/en/developer/articles/tool/intelr-memory-latency-checker.html) v3.13 — 실행 옵션과 측정 방식
- [Linux v6.12 `numaperf.rst`](https://github.com/torvalds/linux/blob/v6.12/Documentation/admin-guide/mm/numaperf.rst), [`spr-metrics.json`](https://github.com/torvalds/linux/blob/v6.12/tools/perf/pmu-events/arch/x86/sapphirerapids/spr-metrics.json) — 노드의 정격값, `tma_dram_bound`의 정의
- [STREAM](https://www.cs.virginia.edu/stream/) 5.10
