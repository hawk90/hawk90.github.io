---
title: "성능 모델링 — Amdahl·Gustafson·Roofline Model 적용"
slug: "embedded/performance-engineering/part1-07-modeling"
date: 2026-04-23T09:07:00
description: "SIMD와 코어 4개로 16배를 기대했지만 2.8배에서 멈춘 센서 보정 함수를 봅니다. 고치기 전에 이 한계를 Amdahl과 Roofline으로 계산하고, 메모리를 덜 오가게 바꿔 9.6배까지 올립니다."
series: "Embedded Performance Engineering"
seriesOrder: 7
tags: [amdahl, gustafson, roofline, operational-intensity]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **고치기 전에 두 가지를 계산합니다.** 고치는 부분이 전체에서 차지하는 비율(Amdahl)과, 그 부분이 메모리를 기다리는지 여부(Roofline)입니다. 아래의 센서 보정 함수는 SIMD와 코어 4개로 16배를 기대했지만 2.8배에서 멈췄고, 이 한계는 코드를 고치기 전에 계산으로 나옵니다.

## 어떤 문제를 푸는가

센서에서 받은 `float` 값을 보정하는 함수가 있습니다. 값마다 이득을 곱하고 오프셋을 더해 제자리에 다시 씁니다.

```c
for (size_t i = 0; i < n; i++) x[i] = x[i] * gain + offset;
```

이 함수가 느려서 두 가지 제안이 나왔습니다. 하나는 NEON입니다. 명령 하나로 여러 값을 처리하는 SIMD(Single Instruction, Multiple Data) 기능의 Arm 이름이고, `float` 네 개를 한 번에 계산하니 4배를 기대합니다. 다른 하나는 코어 네 개로 나누는 것이고 또 4배입니다. 합치면 16배라는 계산이 나옵니다.

Apple M2 Pro에서 스레드마다 64 MB씩, 네 개면 256 MB를 보정하며 잰 결과는 이렇습니다. GFLOP/s는 1초에 한 부동소수점 연산(FLOP)을 10억 번 단위로 센 값입니다. 클수록 빠릅니다.

| 구성 | GFLOP/s | 처음 대비 |
|---|---:|---:|
| 스레드 1개, NEON 없음 | 12.6 | |
| 스레드 1개, NEON | 21.6 | 1.7배 |
| 스레드 4개, NEON 없음 | 32.8 | 2.6배 |
| 스레드 4개, NEON | 35.6 | **2.8배** |

스레드가 네 개일 때는 NEON을 켜나 끄나 거의 같습니다. 이 글은 이런 결과를 **고치기 전에 계산으로 알아내는 방법**을 다룹니다. 쓸 식은 두 개입니다. 측정 조건과 전체 코드는 [글 끝](#전체-코드와-측정-조건)에 있습니다.

## 먼저 전체에서 차지하는 비율을 봅니다: Amdahl의 법칙

함수 하나를 아무리 빠르게 해도 나머지 시간은 그대로 남습니다. 고칠 부분이 전체의 비율 $P$이고 그 부분이 $S$배 빨라지면 전체는 이만큼 빨라집니다.

$$\text{전체 배수} = \frac{1}{(1 - P) + \frac{P}{S}}$$

[1-01](/blog/embedded/performance-engineering/part1-01-methodology)의 로거로 확인해 봅시다. CRC 계산이 전체의 52.5%였고, 이것을 3.13배 빠르게 고쳤습니다. 식에 넣으면 `1 ÷ (0.475 + 0.525 ÷ 3.13) = 1.56`배입니다. 실제로 잰 전체 시간은 62.79 µs에서 40.42 µs가 되었으니 1.55배입니다.

$S$를 무한대로 두면 넘을 수 없는 한계가 나옵니다. CRC가 공짜가 되어도 `1 ÷ 0.475 = 2.1`배입니다. **3배가 필요한데 한계가 2.1배라면 그 함수만 고쳐서는 닿지 못합니다.** 다른 부분을 함께 고치거나 할 일을 줄여야 합니다.

코어를 늘릴 때는 $P$가 나눠서 할 수 있는 부분의 비율이고 $S$가 코어 수입니다. 나눌 수 없는 직렬 부분이 10%만 있어도 이득은 빨리 줄어듭니다.

| 코어 수 | 직렬 0% | 직렬 10% |
|---:|---:|---:|
| 4 | 4배 | 3.1배 |
| 8 | 8배 | 4.7배 |
| 무한대 | 무한대 | 10배 |

이 값도 낙관적입니다. 식에는 코어끼리 기다리고 맞추는 비용이 없습니다. [4-03](/blog/embedded/performance-engineering/part4-03-lock-contention)에서 직렬 부분을 잠금으로 만들어 재니, 가상 머신의 스레드 8개에서 4.7배가 아니라 2.4배였습니다.

### 일의 양이 함께 늘면 계산이 달라집니다: Gustafson의 법칙

Amdahl의 식은 할 일의 양이 정해져 있다고 봅니다. [John Gustafson](http://www.johngustafson.net/pubs/pub13/amdahl.htm)은 프로세서 1,024개짜리 시스템을 쓰면서 다른 점을 지적했습니다. 프로세서가 늘면 사람들은 같은 문제를 빨리 푸는 대신 더 큰 문제를 풉니다. 프로그램을 읽어 들이거나 I/O를 하는 직렬 부분은 문제가 커져도 거의 늘지 않습니다. 이때 $N$개로 돌린 시간 가운데 직렬 부분의 비율을 $s'$라고 하면 같은 시간에 하는 일은 다음만큼 늘어납니다.

$$\text{늘어난 일의 양} = N - (N - 1)\, s'$$

$s'$가 10%이고 코어가 여덟 개면 `8 - 7 × 0.1 = 7.3`배입니다. 두 식은 서로 다른 질문의 답입니다.

- 카메라 프레임 한 장을 33 ms 안에 끝내야 한다면 일의 양이 정해져 있으므로 **Amdahl**입니다.
- 같은 33 ms에 카메라를 몇 대까지 처리할 수 있는지 묻는다면 일이 함께 늘어나므로 **Gustafson**입니다.

## Amdahl로 설명되지 않는 손실

다시 보정 함수로 돌아옵니다. 값마다 따로 계산하므로 직렬 부분이 거의 없습니다. Amdahl의 식으로는 스레드 네 개면 4배에 가까워야 합니다. 그런데 NEON을 켠 상태에서 스레드를 늘려도 21.6에서 35.6으로 1.6배에 그쳤습니다.

연산을 많이 하는 함수로 바꾸면 달라집니다. 곱셈과 덧셈을 한 번 하던 것을 16번 하는 16차 다항식으로 바꾸고, 이번에도 스레드마다 64 MB씩 처리했습니다.

| 스레드 수 | 1차 보정 | 16차 보정 |
|---:|---:|---:|
| 1 | 21.6 | 49.0 |
| 2 | 31.7 | 92.7 |
| 4 | 35.6 | 178.4 |
| 8 | 38.9 | 308.8 |

단위는 GFLOP/s이고 모두 NEON을 켰습니다. 16차는 스레드 네 개에서 3.6배, 여덟 개에서 6.3배입니다. 1차는 스레드가 둘을 넘으면 거의 늘지 않습니다. 데이터의 양도 나누는 방법도 같으니 다른 것은 하나뿐입니다. **값 하나를 메모리에서 가져와서 얼마나 많이 계산하느냐**입니다.

## 메모리를 기다리는지 계산합니다: Roofline

### 1바이트당 몇 번 계산하는지 셉니다

DRAM을 오간 1바이트당 연산 수를 **OI**(Operational Intensity)라고 합니다. 1차 보정은 값 하나에 곱셈과 덧셈을 한 번씩 해서 2 FLOP입니다. 4바이트를 읽고 4바이트를 쓰므로 8바이트가 오갑니다. OI는 `2 ÷ 8 = 0.25 FLOP/B`입니다. 16차는 `32 ÷ 8 = 4 FLOP/B`입니다.

셀 때 틀리기 쉬운 곳이 둘 있습니다.

- **캐시에서 찾은 데이터는 세지 않습니다.** OI를 정의한 [Roofline 논문](https://www2.eecs.berkeley.edu/Pubs/TechRpts/2008/EECS-2008-134.html)은 캐시를 거치고 남아 주메모리까지 간 바이트만 셉니다. 그래서 코드가 같아도 캐시를 잘 쓰면 OI가 올라갑니다.
- **쓰기만 하는 배열은 읽기가 숨어 있을 수 있습니다.** 많은 캐시가 쓰기 전에 그 라인을 메모리에서 먼저 읽어 옵니다(write-allocate). `double` 배열로 `a[i] = b[i] + q * c[i]`를 하면 코드에는 24바이트만 보이지만 실제로는 32바이트가 오갈 수 있습니다. OI는 1/12에서 1/16로 떨어집니다. 보정 함수는 방금 읽은 자리에 다시 쓰므로 이 문제가 없습니다.

### 두 상한 가운데 낮은 쪽이 한계입니다

이제 상한을 계산합니다. 메모리가 초당 보내 주는 바이트에 OI를 곱하면 메모리가 허락하는 연산 수가 됩니다. 이것과 코어의 연산 성능 가운데 낮은 쪽이 한계입니다.

$$\text{상한} = \min(\text{연산 성능},\ \text{메모리 대역폭} \times \text{OI})$$

실측이 넘을 수 없어야 상한이므로 두 값 모두 256 MB 측정과 따로 잰 **가장 빠른 값**에서 잡습니다.

- **메모리 대역폭**은 배열을 그대로 복사하는 Copy를 스레드 네 개로 돌려 얻은 가장 빠른 값, 173.8 GB/s입니다. 보정 함수처럼 읽는 양과 쓰는 양이 같은 루프입니다. 재는 방법은 [2-08](/blog/embedded/performance-engineering/part2-08-memory-bandwidth)에 있습니다. 2-08의 표는 나중에 다시 잰 것이라 최고값이 170.4 GB/s로 조금 다릅니다.
- **연산 성능**은 스레드 하나가 캐시 안의 32 KB를 되풀이해 처리하는 속도에 4를 곱합니다. 코어 네 개가 서로 전혀 방해하지 않는다고 본 값입니다. 하드웨어의 이론 최댓값을 써도 되지만, 그 값은 대개 실제 코드가 닿기 어려울 만큼 높습니다.

1차 보정에 넣으면 메모리 상한은 `173.8 × 0.25 = 43.5 GFLOP/s`입니다. 처음의 12.6에서 많아야 3.4배입니다. 제조사가 발표한 200 GB/s를 다 쓴다고 해도 50 GFLOP/s, 4배가 끝입니다. **16배라는 기대가 틀렸다는 것이 곱셈 한 번으로 나옵니다.** 실제로 잰 값은 35.6이었습니다.

다항식의 차수를 바꿔 가며 상한과 실측을 비교하면 이렇습니다.

| 차수 | OI | 메모리 상한 | 연산 상한 | 256 MB 실측 | 낮은 상한 대비 |
|---:|---:|---:|---:|---:|---:|
| 1 | 0.25 | **43.5** | 154 | 35.6 | 82% |
| 2 | 0.5 | **86.9** | 221 | 69.8 | 80% |
| 4 | 1 | **174** | 234 | 134.2 | 77% |
| 8 | 2 | 348 | **233** | 188.6 | 81% |
| 16 | 4 | 695 | **222** | 178.4 | 80% |

굵은 값이 낮은 쪽입니다. 메모리에 막힌 세 줄과 연산에 막힌 두 줄 모두 실측이 상한의 77~82%에 놓였습니다. 상한 두 개는 256 MB를 재기 전에 정할 수 있는 값이고, 어느 쪽이 막는지와 대략 얼마나 나올지를 미리 알려 줍니다.

![M2 Pro 스레드 4개의 roofline. 기울어진 메모리 상한 173.8 GB/s와 평평한 연산 상한 234 GFLOP/s가 OI 1.3에서 만남. 실측 다섯 점은 상한의 77~82%. 1차 보정은 12.6에서 시작해 35.6에서 막히고, 8단계를 묶어 OI를 2로 올리면 123.9](/images/blog/perf-eng/diagrams/part1-07-roofline.svg)

두 선이 만나는 점을 **ridge point**라고 합니다. 여기서는 `234 ÷ 173.8 = 1.3 FLOP/B`입니다. OI가 이보다 작으면 메모리가 막고(memory-bound), 크면 연산이 막습니다(compute-bound). 그림의 평평한 실선은 표에서 가장 높은 연산 상한이고, 점선은 1차 보정의 연산 상한입니다. 같은 코어라도 함수마다 낼 수 있는 연산 성능이 다르므로 자기 함수의 값과 비교합니다.

NEON이 왜 소용없었는지도 여기서 나옵니다. NEON은 평평한 쪽 상한을 올립니다. 1차 보정은 기울어진 상한에 막혀 있으므로 그대로입니다. 16차에서는 NEON이 제 몫을 해서 스레드 네 개에서 70.3이 178.4로, 2.5배가 됐습니다. 4배가 아닌 이유와 이를 끌어올리는 방법은 [2-09](/blog/embedded/performance-engineering/part2-09-simd-neon)에서 다룹니다.

## 메모리에 막혔다면 덜 오가게 고칩니다

기울어진 상한 아래에서는 오른쪽으로 가야 올라갈 수 있습니다. 1바이트를 가져왔을 때 더 많이 계산하면 됩니다.

실제 보정은 한 단계로 끝나지 않는 일이 많습니다. 오프셋을 빼고, 이득을 곱하고, 온도를 보정하는 식으로 함수를 이어 부릅니다. 1차 보정을 여덟 단계 한다고 합시다. 단계마다 배열 전체를 훑으면 데이터가 캐시에서 밀려나 여덟 번 모두 DRAM을 오갑니다. 대신 64 KB 조각 하나에 여덟 단계를 모두 하고 다음 조각으로 넘어가면 DRAM은 한 번만 오갑니다.

```c
/* Before: every pass walks the whole array */
for (int p = 0; p < passes; p++) correct(x, n);

/* After: all passes on one cache-sized block, then the next block */
for (size_t at = 0; at < n; at += block)
    for (int p = 0; p < passes; p++) correct(x + at, block);
```

계산량은 그대로이고 오가는 바이트만 8분의 1입니다. OI가 0.25에서 2로 올라 ridge point를 넘습니다. 그러면 연산이 한계가 되어야 합니다. 스레드 네 개로 256 MB를 여덟 단계 보정한 결과입니다. 단위는 GFLOP/s입니다.

| 순서 | NEON 없음 | NEON | NEON의 시간 |
|---|---:|---:|---:|
| 단계마다 배열 전체 | 35.5 | 37.3 | 28.8 ms |
| 64 KB 조각마다 여덟 단계 | 53.0 | **123.9** | 8.7 ms |

3.3배 빨라졌고 두 방법의 결과는 비트까지 같습니다. 함수는 여전히 1차이므로 비교할 연산 상한은 154이고, 123.9는 그 80%입니다. 막는 쪽이 메모리에서 연산으로 바뀌었습니다. 묶기 전에는 NEON을 켜도 5% 차이였는데, 묶은 뒤에는 2.3배가 됩니다. NEON 없이 스레드 하나로 여덟 단계를 하면 12.9 GFLOP/s이므로 처음부터 치면 9.6배입니다. **NEON과 스레드는 메모리를 덜 오가게 바꾼 다음에야 효과를 냈습니다.** 최적화의 순서가 중요한 이유입니다. 조각을 묶지 않은 채 NEON부터 넣었다면 스레드 네 개에서는 효과가 없다고 보고 버렸을 것입니다.

이 방법은 값마다 따로 계산할 때 그대로 쓸 수 있습니다. 앞뒤 값을 함께 보는 필터가 섞이면 조각의 경계에서 이웃 값을 챙겨야 합니다. 조각의 크기는 캐시에 맞춥니다. M2 Pro의 성능 코어는 L1 데이터 캐시가 128 KB라 64 KB로 잡았고, L1이 32 KB인 코어라면 16 KB쯤에서 시작해 재 봅니다.

행렬곱도 원리가 같습니다. 캐시가 넉넉해 세 행렬을 한 번씩만 옮기면 OI가 n/6까지 올라갑니다(`float`, n × n). 캐시가 열 하나도 담지 못하면 곱셈마다 64바이트 라인을 새로 가져와 0.03까지 떨어집니다. 이 차이를 줄이는 과정은 [6-02](/blog/embedded/performance-engineering/part6-02-case-cache-thrashing)에 있습니다.

## 대역폭을 다 못 쓰는 경우: Little의 법칙

Roofline은 메모리를 쉬지 않고 쓴다고 가정합니다. 요청을 충분히 보내지 못하면 상한 근처에도 가지 못합니다. 얼마나 보내야 하는지는 Little의 법칙으로 계산합니다. 시스템 안에 머무는 요청의 수는 들어오는 속도와 머무는 시간의 곱입니다([1-02](/blog/embedded/performance-engineering/part1-02-metrics)).

$$\text{동시에 떠 있어야 할 바이트} = \text{대역폭} \times \text{지연 시간}$$

대역폭이 12.8 GB/s이고 메모리의 지연 시간이 100 ns라면 `12.8 × 100 = 1,280`바이트입니다. 64바이트 라인으로 20개가 늘 떠 있어야 합니다. 코어 하나가 이만큼을 동시에 기다리지 못하면 혼자서는 대역폭을 채울 수 없습니다.

연결 리스트처럼 앞에서 읽은 값이 다음 주소가 되는 코드는 한 번에 하나만 요청합니다. 이런 코드는 대역폭이 아니라 지연 시간에 막힙니다. 더 빠른 DRAM보다 요청을 겹치는 쪽이 효과가 큽니다. [2-04](/blog/embedded/performance-engineering/part2-04-speculative-execution)에서는 리스트 하나를 16개로 나눠 레코드 하나당 130 ns를 8.3 ns로 줄였습니다.

## 코어를 늘릴수록 느려질 때: USL

지금까지의 식은 코어를 늘리면 적어도 느려지지는 않는다고 말합니다. 실제로는 느려지기도 합니다. Neil Gunther의 [USL](http://www.perfdynamics.com/Manifesto/USLscalability.html)(Universal Scalability Law)은 두 가지 비용을 더합니다.

$$C(N) = \frac{N}{1 + \alpha(N-1) + \beta N(N-1)}$$

$C(N)$은 코어가 $N$개일 때의 배수입니다. $\alpha$는 잠금처럼 공유 자원을 기다리는 비용이고, $\beta$는 코어끼리 데이터를 맞추는 비용입니다. $\beta$가 0이면 Amdahl의 식과 같아집니다. 0보다 크면 $N^2$으로 자라서, $\sqrt{(1-\alpha)/\beta}$개를 넘는 순간부터 코어를 더할수록 느려집니다.

잰 곡선이 평평해지면 $\alpha$나 메모리를, 꺾여 내려오면 $\beta$를 의심합니다. 여러 코어가 같은 캐시 라인에 쓰고 있지 않은지부터 봅니다. 예를 들어 $\alpha$가 0.05이고 $\beta$가 0.01이라고 가정하면 $\sqrt{0.95 / 0.01}$은 약 9.7이므로, 코어가 열 개쯤을 넘으면 더할수록 느려집니다. 값을 넣어 계산한 다른 예는 [4-10](/blog/embedded/performance-engineering/part4-10-smp-analysis)에 있습니다.

## 내 보드에서 계산하기

보드는 M2 Pro보다 메모리에 먼저 막히기 쉽습니다. 가상의 보드로 계산해 봅시다. 1.5 GHz 코어 네 개가 각각 한 클록에 NEON 곱셈-덧셈 하나(8 FLOP)를 하고, 메모리는 32비트 폭의 3200 MT/s DRAM이라고 가정합니다.

| 항목 | 계산 | 값 |
|---|---|---:|
| 연산 성능 | 1.5 × 8 × 4 | 48 GFLOP/s |
| 메모리 대역폭(이론값) | 3.2 × 4바이트 | 12.8 GB/s |
| ridge point | 48 ÷ 12.8 | 3.75 FLOP/B |
| 1차 보정의 상한 | 12.8 × 0.25 | 3.2 GFLOP/s |

1차 보정은 연산 성능의 15분의 1밖에 쓰지 못합니다. NEON 없이 한 클록에 곱셈-덧셈 하나(2 FLOP)만 해도 `1.5 × 2 × 4 = 12 GFLOP/s`라 이미 상한을 넘습니다. 그래서 이 보드에서 첫 번째로 할 일은 NEON이 아니라 단계를 묶는 것입니다. 실제 대역폭은 이론값보다 낮으니 [2-08](/blog/embedded/performance-engineering/part2-08-memory-bandwidth)의 방법으로 재서 넣습니다.

DRAM이 없는 마이크로컨트롤러에는 이 그래프를 그대로 쓸 수 없습니다. 그래도 같은 방법으로 물을 수는 있습니다. 함수가 쓰는 데이터를 가장 빠른 메모리(코어에 바로 붙은 TCM이나 대기 상태가 없는 SRAM)에 두고 한 번, 원래 자리에 두고 한 번 잽니다. 시간이 크게 다르면 메모리에, 비슷하면 연산에 막힌 것입니다. 한 주기에 쓸 수 있는 양은 클록과 주기의 곱입니다. 168 MHz에서 1 ms 주기라면 168,000 cycle이고, 구간별로 잰 cycle의 합을 이 값과 비교합니다. 다른 태스크와 인터럽트가 끼어들 때 마감 시간 안에 끝나는지 따지는 계산은 [1-05](/blog/embedded/performance-engineering/part1-05-realtime)에서 다뤘습니다.

## 고치기 전에 확인할 순서

1. 프로파일러나 구간 측정으로 고칠 부분의 비율 $P$를 구합니다. `1 ÷ (1 - P)`가 목표보다 작으면 함께 고칠 곳을 더 찾습니다.
2. 그 부분의 데이터를 캐시에 들어가는 크기로 줄여 다시 잽니다. 값 하나당 시간이 그대로면 연산에, 크게 줄면 메모리에 막힌 것입니다.
3. 결과에 맞는 방법을 고릅니다.

| 증상 | 막힌 곳 | 효과 있는 일 | 효과 없는 일 |
|---|---|---|---|
| 작은 배열에서도 값 하나당 시간이 같다 | 연산 | SIMD, 코어 추가, 연산 수 줄이기 | 캐시에 맞춰 조각내기 |
| 작은 배열에서는 빠르고, 스레드를 조금만 늘려도 멈춘다 | 메모리 대역폭 | 단계 묶기, 자료형 줄이기, 필요한 필드만 읽기 | SIMD, 코어 추가 |
| 작은 배열에서는 빠르고, 대역폭은 남는다 | 메모리 지연 시간 | 요청 겹치기, 순서대로 읽게 바꾸기 | 더 빠른 DRAM |
| 데이터가 작은데도 코어를 늘리면 멈추거나 느려진다 | 직렬 부분, 공유 쓰기 | 잠금 줄이기, 스레드별로 모았다 합치기 | SIMD |

계산한 상한은 약속이 아닙니다. 실측이 상한에 한참 못 미치면 아직 찾지 못한 원인이 있다는 뜻입니다. 상한을 넘으면 바이트나 연산 수를 잘못 셌거나 상한을 낮게 잡은 것입니다.

## 전체 코드와 측정 조건

Apple M2 Pro(성능 코어 8개, 효율 코어 4개), Apple clang 21, `-O2`입니다. NEON이 없는 쪽은 `-fno-vectorize -fno-slp-vectorize`를 더했습니다. 스레드마다 64 MB씩 맡으므로 "256 MB"는 스레드 네 개일 때의 양이고, 스레드 하나는 64 MB, 여덟 개는 512 MB입니다.

측정하는 동안 다른 프로그램이 돌고 있어서 1분 load average가 69~153이었습니다. 그래서 평균 대신 가장 빠른 값을 씁니다. 한 번 실행에 100회씩 네 번, 모두 400회 가운데 최고입니다. 256 MB의 값마다 네 번의 최고값끼리 비교하면 스레드 하나는 14% 안에서 같았고, 여러 개일 때는 최대 39%까지 벌어졌습니다. 스레드 여덟 개의 값은 더 한가한 컴퓨터에서 올라갈 수 있습니다.

연산 상한에 쓴 스레드 하나의 32 KB는 load average 40~46에서 따로 재서 세 번의 최고값이 2% 안에서 같았습니다. 스레드 네 개로 같은 32 KB를 돌리면 1차 보정이 90~132 GFLOP/s로 흔들렸습니다. 되풀이 횟수를 32배로 늘려도 흔들리는 폭이 줄지 않아 상한으로 쓰지 않았습니다.

<details>
<summary>roof.c</summary>

```bash
clang -O2 -DDEG=1 roof.c -o neon1
clang -O2 -fno-vectorize -fno-slp-vectorize -DDEG=1 roof.c -o plain1
./neon1 65536 4         # 64 MB per thread, 4 threads
./neon1 32 1 8          # 32 KB, 1 thread, 8 passes: stays in the L1 cache
./neon1 65536 4 8       # 8 passes, whole array each time
./neon1 65536 4 8 64    # 8 passes on each 64 KB block
```

```c title="roof.c"
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <time.h>

#ifndef DEG
#define DEG 1
#endif

/* Correct samples in place: DEG multiplies and DEG adds per sample,
 * 4 bytes read and 4 bytes written. */
static void __attribute__((noinline)) correct(float *x, size_t n) {
    for (size_t i = 0; i < n; i++) {
        float y = 0.5f;
        for (int k = 0; k < DEG; k++) y = y * x[i] + 0.25f;
        x[i] = y;
    }
}

struct job { float *x; size_t n, block; int passes, repeat; };

static void *worker(void *arg) {
    struct job *j = arg;
    for (int r = 0; r < j->repeat; r++)
        for (size_t at = 0; at < j->n; at += j->block)       /* all passes on one block */
            for (int p = 0; p < j->passes; p++) correct(j->x + at, j->block);
    return NULL;
}

static double now(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC_RAW, &t);
    return t.tv_sec + t.tv_nsec * 1e-9;
}

/* usage: roof <KB per thread> <threads> [passes] [block KB] */
int main(int argc, char **argv) {
    size_t kb = strtoul(argv[1], 0, 0), n = kb * 256;
    int threads = atoi(argv[2]), passes = argc > 3 ? atoi(argv[3]) : 1;
    size_t block = argc > 4 ? strtoul(argv[4], 0, 0) * 256 : n;
    int repeat = kb < 65536 ? (int)(65536 / kb) : 1;
    float *x = malloc(n * threads * sizeof *x);
    double best = 1e9;

    for (size_t i = 0; i < n * threads; i++) x[i] = 0.5f;
    for (int run = 0; run < 100; run++) {
        pthread_t id[16];
        struct job job[16];
        double start = now();
        for (int t = 0; t < threads; t++) {
            job[t] = (struct job){ x + n * t, n, block, passes, repeat };
            pthread_create(&id[t], NULL, worker, &job[t]);
        }
        for (int t = 0; t < threads; t++) pthread_join(id[t], NULL);
        double took = now() - start;
        if (took < best) best = took;
    }
    double samples = (double)n * threads * repeat;
    printf("%7.1f ms  %6.1f GFLOP/s\n", best * 1e3, samples * passes * 2 * DEG / best / 1e9);
}
```

</details>

## 정리

- 전체에서 차지하는 비율이 먼저입니다. 1-01의 CRC는 공짜가 되어도 2.1배가 한계였습니다.
- 나눌 수 있는 일인데도 코어를 늘려 멈춘다면 OI를 셉니다. 대역폭에 OI를 곱한 값이 넘을 수 없는 상한입니다.
- 메모리에 막힌 코드에는 SIMD보다 메모리를 덜 오가는 순서가 먼저입니다. 순서를 바꾸자 37.3이 123.9 GFLOP/s가 됐습니다.
- 상한에 한참 못 미치면 요청을 충분히 겹치고 있는지, 코어를 더할수록 느려지면 같은 라인에 함께 쓰는지 봅니다.

다음 글에서는 이 계산의 첫 입력인 비율 $P$를 구합니다. 프로파일러가 함수별 시간을 어떻게 추정하고 언제 틀리는지 다룹니다.

## 관련 항목

- [1-06: 벤치마킹 기초](/blog/embedded/performance-engineering/part1-06-benchmark): 반복 횟수와 warmup을 정하는 방법
- [1-08: 프로파일링 개요](/blog/embedded/performance-engineering/part1-08-profiling-overview): 비율 $P$를 재는 도구
- [2-08: 메모리 대역폭 분석](/blog/embedded/performance-engineering/part2-08-memory-bandwidth): 기울어진 상한의 높이를 재는 방법
- [HBM 5장: 메모리 대역폭 병목](/blog/embedded/hardware/hbm/chapter05-bandwidth-bottleneck): GPU에서 같은 그래프를 읽는 예

## 참고 자료

- S. Williams, A. Waterman, D. Patterson, [Roofline: An Insightful Visual Performance Model for Floating-Point Programs and Multicore Architectures](https://www2.eecs.berkeley.edu/Pubs/TechRpts/2008/EECS-2008-134.html), UCB/EECS-2008-134
- Gene M. Amdahl, "Validity of the single-processor approach to achieving large scale computing capabilities," *AFIPS Conference Proceedings* 30, 1967, pp.483-485
- John L. Gustafson, [Reevaluating Amdahl's Law](http://www.johngustafson.net/pubs/pub13/amdahl.htm)
- Neil J. Gunther, [Universal Scalability Law](http://www.perfdynamics.com/Manifesto/USLscalability.html)
