---
title: "CPU Cache 기초 — L1·L2·L3·Set Associative·Replacement Policy"
slug: "embedded/performance-engineering/part2-05-cache-basics"
date: 2026-04-24T09:04:00
description: "32 KB 캐시에서 36 KB 표를 훑으면 왜 넘친 4 KB보다 훨씬 많은 데이터를 다시 가져올까요? line·set·way·교체 정책을 작은 시뮬레이터로 따라가며, 넘친 양을 재고 고칠 방법을 고릅니다."
series: "Embedded Performance Engineering"
seriesOrder: 13
tags: [cache, l1, l2, l3, set-associative]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **같은 데이터를 차례로 되풀이해 읽는 루프는 캐시를 조금만 넘쳐도 넘친 양의 몇 배를 다시 가져옵니다.** 그래서 데이터를 조금만 줄여도 miss가 크게 줄어듭니다. 시간이 얼마나 줄어드는지는 하드웨어가 다음 line을 미리 가져올 수 있는 순서인지에 달려 있습니다.

## 데이터를 12.5%만 키웠는데 miss가 22%, 56%

제어 루프가 주기마다 보정 표를 처음부터 끝까지 한 번 읽습니다. 표가 32 KB일 때는 주기 안에 넉넉히 끝났습니다. 보정점을 늘려 36 KB가 되자 주기 시간이 데이터가 늘어난 것보다 더 길어졌습니다. 데이터는 12.5%만 늘었고 계산도 그대로입니다.

이 코어의 데이터 캐시는 32 KB입니다. 4 KB가 넘쳤으니 그 4 KB만 메모리에서 다시 가져오면 될 것 같습니다. 36 KB 가운데 4 KB면 11%입니다. 작은 시뮬레이터로 세어 보니 실제로는 이렇습니다.

| 32 KB 캐시의 구조 | 36 KB를 되풀이해 읽을 때 miss가 나는 line |
|---|---:|
| 4-way, 무작위 교체 (Cortex-A53, Cortex-M7) | 22% |
| 2-way, LRU 교체 (Cortex-A72) | 33% |
| 4-way, LRU 교체 | 56% |

넘친 4 KB가 8 KB, 12 KB, 20 KB의 전송이 됩니다. 이 글은 way와 교체 정책이 무엇이길래 이런 차이가 나는지, 그리고 이 루프를 어떻게 고칠지를 다룹니다.

miss의 비율은 모두 직접 짠 시뮬레이터로 센 값이고, 시간은 M2 Pro 노트북에서 따로 쟀습니다. Cortex 보드에서는 돌리지 않았습니다. 코어의 구조는 Arm과 ST의 문서에서 확인했습니다. 전체 코드는 [글 끝](#전체-코드로-재현하기)에 있습니다.

## 캐시가 데이터를 찾는 방법

캐시는 자주 쓰는 데이터를 코어 가까이에 두는 작고 빠른 메모리입니다. 보통 여러 단계로 둡니다. 코어에 가장 가깝고 작은 것이 **L1**, 그다음이 L2이고, 칩에 따라 L3가 더 있습니다. 아래로 갈수록 크고 느립니다. M2 Pro에서는 L1에서 읽으면 1 ns, L2에서는 6 ns, 메모리에서는 120 ns쯤 걸렸습니다([L2와 L3](#l2와-l3도-같은-방식입니다) 절의 측정). 이 글은 L1 가운데 데이터를 담는 쪽, L1 데이터 캐시를 봅니다. 찾는 데이터가 있으면 **hit**, 없어서 다음 메모리까지 가면 **miss**입니다.

### line: 한 번에 옮기는 단위

캐시는 바이트가 아니라 **line** 단위로 데이터를 가져옵니다. Cortex-A53은 64바이트, Cortex-M7은 32바이트입니다. 4바이트짜리 배열을 차례로 읽으면, 64바이트 line에서는 첫 번째만 miss이고 나머지 15개는 hit입니다. 그래서 아래에서는 바이트가 아니라 **line에 들른 횟수**로 셉니다. 계산은 64바이트 line으로 합니다. 32바이트라면 line과 set이 모두 두 배가 되므로 miss의 비율은 같습니다.

### set과 way: 놓을 수 있는 자리

32 KB 캐시에는 64바이트 line이 512개 들어갑니다. 512곳을 모두 뒤지면 느리므로, 주소를 보고 찾을 곳을 몇 자리로 좁힙니다. 그 묶음이 **set**이고, set 하나에 든 자리의 수가 **way**입니다. 4-way라면 512 ÷ 4 = 128개의 set이 생깁니다.

주소는 세 조각으로 나뉩니다. 시뮬레이터에서는 나눗셈 두 줄입니다.

```c
uint32_t line = addr / LINE;                   /* drop the offset inside the line */
uint32_t set = line % sets, tag = line / sets;
```

| 조각 | 하는 일 | 32 KB, 4-way, 64바이트 line |
|---|---|---|
| offset | line 안에서 몇 번째 바이트인가 | 아래 6비트 |
| index | 어느 set에서 찾을까 | 그다음 7비트 |
| tag | set 안의 자리 가운데 내 것이 있는가 | 나머지 비트 |

set 번호는 line마다 하나씩 늘고 128에서 0으로 돌아갑니다. 그래서 **128 × 64바이트 = 8 KB 떨어진 주소는 같은 set으로 갑니다.** 캐시 크기를 way 수로 나눈 값이 이 간격입니다. 예를 들어 `0x20001040`은 64로 나눈 몫의 아래 7비트가 65라서 set 65로 갑니다. 8 KB 뒤의 `0x20003040`도 set 65입니다. way가 넷이므로 이런 주소를 네 개까지 함께 담습니다.

way가 하나뿐이면 direct mapped, set이 하나뿐이라 어디에나 놓을 수 있으면 fully associative라고 부릅니다. fully associative는 찾을 때마다 모든 tag를 비교해야 하므로 작은 구조에 씁니다. A53에서는 항목이 10개인 micro TLB가 그렇습니다(TRM 5.1).

### 교체 정책: 누구를 내보낼까

set이 꽉 찼는데 새 line이 오면 하나를 내보내야 합니다.

- **LRU(Least Recently Used):** 가장 오래 쓰지 않은 line을 내보냅니다. way가 많으면 순서를 모두 기억하기 어려워, 몇 비트로 흉내 내는 pseudo-LRU를 쓰기도 합니다.
- **무작위(pseudo-random):** 아무 line이나 내보냅니다. 순서를 기억하지 않아도 됩니다.

LRU가 더 똑똑해 보입니다. 그런데 이 글의 루프에서는 반대입니다.

## 조금 넘쳤을 때 벌어지는 일

36 KB는 line이 576개이고 set은 128개입니다. 앞의 512개가 모든 set을 네 개씩 채우고, 남은 64개가 set 64개에 하나씩 더 들어갑니다. **절반의 set은 딱 맞고, 나머지 절반은 네 자리에 다섯 line이 찾아옵니다.**

다섯 line을 A, B, C, D, E라고 하겠습니다. 루프는 언제나 A부터 E까지 차례로 읽고 다시 A로 돌아갑니다. LRU라면 이렇게 됩니다.

| 읽는 line | 읽기 전에 있던 line(오래된 순) | 결과 | 내보내는 line |
|---|---|---|---|
| E | A B C D | miss | A |
| A | B C D E | miss | B |
| B | C D E A | miss | C |
| C | D E A B | miss | D |

가장 오래된 line은 **바로 다음에 읽을 line**입니다. LRU는 매번 그것을 내보내므로 hit이 한 번도 나지 않습니다. 한 line이 넘쳤을 뿐인데 다섯 line이 모두 miss입니다. 이런 set이 64개이므로 64 × 5 = 320개, 576개의 56%입니다.

무작위라면 다음에 쓸 line을 내보낼 때도, 한참 뒤에 쓸 line을 내보낼 때도 있습니다. 시뮬레이션에서는 넘친 set마다 평균 두 개가 miss였습니다. 이유는 이렇습니다. 다섯 line 가운데 하나는 언제나 캐시 밖에 있습니다. 그것을 읽으면 miss가 나고, 나머지 넷 가운데 하나가 무작위로 나갑니다. 나간 line의 차례는 한 걸음에서 네 걸음 뒤, 평균 2.5걸음 뒤에 옵니다. 한 바퀴가 다섯 걸음이므로 miss는 5 ÷ 2.5 = 2번입니다. way가 몇 개든 같은 계산으로 2번이 나옵니다. 64 × 2 = 128개, 22%입니다.

여기서 넘친 양이 적을 때 쓸 수 있는 어림이 나옵니다.

| 교체 정책 | 1 KB 넘칠 때마다 한 바퀴에 다시 가져오는 양 |
|---|---|
| LRU | (way 수 + 1) KB. 2-way는 3 KB, 4-way는 5 KB |
| 무작위 | 약 2 KB |

어림은 set마다 넘친 line이 하나를 넘지 않을 때까지 맞습니다. 4-way라면 8 KB를 넘칠 때까지입니다. 그 지점에서 LRU는 모든 line이 miss가 됩니다. 앞 바퀴에서 가져온 것을 하나도 다시 쓰지 못합니다.

![표의 크기에 따른 miss 비율. 32 KB까지는 모두 0%다. 40 KB에서 4-way LRU는 100%, 2-way LRU는 60%, 4-way 무작위는 40%이고, 넘친 만큼만 다시 온다면 20%다](/images/blog/perf-eng/diagrams/part2-05-over-capacity.svg)

맨 아래 점선이 처음에 기대한 "넘친 만큼만"입니다. 한 방향으로 되풀이해 읽으면 어느 구조도 거기에 이르지 못합니다.

### way를 늘려도 풀리지 않습니다

way가 많을수록 좋은 캐시라고 배웁니다. 이 루프에서는 그렇지 않습니다. 32 KB를 그대로 두고 way만 바꿨습니다.

```text
ways        rand     LRU
   1        22.2    22.2
   2        22.2    33.3
   4        22.2    55.6
   8        22.3   100.0
  16        21.7   100.0
 512        21.3   100.0
```

LRU는 way가 많을수록 나빠져 8-way부터는 전부 miss입니다. 무작위는 way 수와 거의 상관이 없습니다. way가 막아 주는 것은 **데이터가 캐시보다 작은데도 같은 set으로 몰리는 경우**입니다. 그 경우는 [2-06](/blog/embedded/performance-engineering/part2-06-cache-miss)에서 conflict miss로 다룹니다. 지금은 set마다 고르게 나눠 담고도 자리가 모자랍니다. 배열 사이에 padding을 넣어도 나아지지 않습니다.

## miss가 늘면 시간도 그만큼 느는가

시뮬레이터에는 정해 준 규칙만 들어 있습니다. miss가 시간으로 얼마나 나타나는지는 실제 칩에서 재야 합니다. M2 Pro로 재 봤습니다. 이 코어의 L1 데이터 캐시는 128 KB입니다(`sysctl hw.perflevel0.l1dcachesize`). 두 가지 루프를 비교합니다.

- **따라가기:** [2-04](/blog/embedded/performance-engineering/part2-04-speculative-execution)의 리스트처럼 line들을 무작위 순서의 고리로 잇고 계속 따라갑니다. 다음 주소가 앞 line 안에 있어 하나씩 기다리게 되고, 순서가 무작위라 하드웨어가 다음 line을 미리 가져오기 어렵습니다.
- **차례로 더하기:** 같은 크기의 `int` 배열을 처음부터 끝까지 더합니다. 처음에 본 보정 표처럼 차례로 읽습니다.

세 번 실행해 가운데 값을 적었습니다. 모두 line 하나에 든 시간입니다.

| 표 | 넘친 비율 | 따라가기, 한 방향 | 따라가기, 왕복 | 차례로 더하기 |
|---:|---:|---:|---:|---:|
| 112 KB | | 0.91 ns | 0.90 ns | 1.20 ns |
| 128 KB | 0% | 0.91 ns | 0.91 ns | 1.25 ns |
| 136 KB | 6% | 2.14 ns | 1.21 ns | 1.31 ns |
| 144 KB | 13% | 3.44 ns | 1.48 ns | 1.51 ns |
| 160 KB | 25% | 4.45 ns | 1.94 ns | 1.48 ns |
| 208 KB | 63% | 5.62 ns | 2.96 ns | 1.44 ns |

**따라가기는 6%를 넘치자 2.4배, 13%에서 3.8배 느려졌습니다.** 꺾이는 곳은 128 KB와 136 KB 사이로, 캐시 크기와 맞습니다. 208 KB의 5.62 ns를 모두 miss인 값으로 보면, 136 KB에서는 약 26%가 miss입니다. 넘친 만큼만 다시 온다면 6%여야 합니다. M2 Pro의 way 수와 교체 정책은 공개된 자료에서 확인하지 못했으므로, 이 값을 위의 어느 줄과 맞추지는 않습니다.

**차례로 더하기는 같은 13%에서 1.2배 느려지는 데 그쳤습니다.** 다음 line을 하드웨어가 미리 가져오고, 덧셈을 하는 동안 기다림이 가려지기 때문으로 보입니다. miss의 수만 보고 시간을 짐작하면 이런 루프에서는 크게 틀립니다.

노트북용 코어의 시간이라 보드의 값으로 쓰지 않습니다. 미리 가져오는 능력이 약한 코어라면 두 루프의 차이도 작을 것입니다. 가져갈 것은 두 가지입니다. 꺾이는 곳은 캐시 크기에 있고, 꺾이는 정도는 읽는 순서에 달려 있습니다.

가운데 열의 "왕복"은 뒤에서 다룰 고치는 방법입니다.

## 내 코어는 어느 쪽인가

| | Cortex-M7 | Cortex-A53 | Cortex-A72 |
|---|---|---|---|
| L1 데이터 캐시 | 없음 또는 4~64 KB | 8~64 KB | 32 KB |
| way, line | 4-way, 32바이트 | 4-way, 64바이트 | 2-way, 64바이트 |
| 교체 정책 | 무작위(STM32F7·H7) | 무작위 | LRU |
| L1 명령 캐시 | 없음 또는 4~64 KB, 2-way | 8~64 KB, 2-way, 무작위 | 48 KB, 3-way, LRU |
| L2 | 없음 | 선택, 128 KB~2 MB, 16-way | 512 KB~4 MB, 16-way |
| 출처 | M7 TRM 1.1.3, 5.9, ST AN4839 | A53 TRM 2.1.1, 2.1.6, 2.1.7, 6.1 | A72 TRM 6.1, 7.1 |

M7 TRM에는 교체 정책이 나오지 않습니다. 표의 값은 ST가 [AN4839](https://www.st.com/resource/en/application_note/an4839-level-1-cache-on-stm32f7-series-and-stm32h7-series-stmicroelectronics.pdf)에서 STM32F7과 STM32H7에 대해 적은 것입니다. 크기가 범위로 적힌 것은 칩을 만드는 회사가 고르기 때문이므로, 실제 크기는 칩의 데이터시트에서 봅니다. Cortex-M4 코어에는 캐시가 없습니다.

> ⚠️ Cachegrind의 결과를 그대로 믿기

Cachegrind는 프로그램의 메모리 접근을 정해 준 크기의 캐시에 넣어 보고 miss를 세는 도구입니다([2-06](/blog/embedded/performance-engineering/part2-06-cache-miss)에서 씁니다). 이 도구는 LRU로 셉니다([소스](https://sourceware.org/git/?p=valgrind.git;a=blob;f=cachegrind/cg_sim.c;hb=refs/tags/VALGRIND_3_24_0)). 크기와 way를 A53에 맞춰도, 살짝 넘친 루프에서는 A53보다 miss가 훨씬 많게 나옵니다. 36 KB라면 line에 들른 횟수로 따져 22%가 아니라 56%입니다. 게다가 Cachegrind가 보여 주는 비율은 접근 횟수로 나눈 값이라, 4바이트씩 읽으면 그 16분의 1인 3.5%쯤으로 나옵니다. 넘쳤는지 아닌지를 볼 때 쓰고, 넘친 정도를 비교할 때는 조심합니다.

### Linux에서는 32 KB를 다 못 쓸 수도 있습니다

지금까지는 표가 물리 메모리에 이어져 있다고 봤습니다. 가상 주소를 물리 주소로 바꾸는 MMU(Memory Management Unit)가 없는 Cortex-M7은 그렇습니다. Linux에서는 메모리를 4 KB 페이지로 나눠 받으므로, 프로그램에서 이어진 주소라도 물리 주소는 흩어질 수 있습니다. A53과 A72의 L1 데이터 캐시는 **물리 주소로 set을 고릅니다**(A53 TRM 6.5, A72 TRM 6.1).

A53의 32 KB 캐시는 8 KB마다 같은 set이 돌아옵니다. 페이지는 4 KB이므로 set의 앞 절반에 갈지 뒤 절반에 갈지를 페이지의 물리 주소가 정합니다. 한쪽으로 몰리면 넘치지 않은 표에서도 miss가 납니다. 페이지마다 물리 주소를 무작위로 뽑아 2,000번 평균했습니다.

```text
table     rand 4   LRU 2   LRU 4
 8 KB        0.0     0.0     0.0
16 KB        0.0    15.1     0.0
24 KB        7.8    36.6    18.7
32 KB       26.5    56.0    49.9
40 KB       44.8    70.3    74.3
```

32 KB 표가 A53과 같은 구조에서 27%, A72와 같은 구조에서 56%입니다. 이것은 페이지가 완전히 흩어진 나쁜 경우입니다. 커널이 이어진 페이지를 주면 앞의 표에 가까워집니다. 그래도 다음 두 가지는 기억해 둡니다.

- 같은 프로그램이 **실행할 때마다 다른 속도**로 돌 수 있습니다. 여러 번 실행해서 비교합니다.
- 캐시 크기에 딱 맞춘 표는 안전하지 않습니다. 페이지가 어떻게 흩어져도 들어가는 크기는 `4 KB × way 수`입니다. A53은 16 KB, A72는 8 KB입니다. 더 큰 페이지(huge page)를 쓰면 페이지 안에서는 물리 주소가 이어집니다.

## 넘쳤는지 확인하는 방법

추측하지 말고 크기를 바꿔 가며 잽니다.

1. **한 바퀴에 쓰는 데이터를 모두 더합니다.** 표만이 아니라 같은 루프에서 쓰는 다른 배열, 스택, 버퍼도 캐시를 나눠 씁니다. 32 KB 표와 2 KB 버퍼를 함께 쓰면 34 KB입니다.
2. **표를 줄여 가며 한 바퀴의 시간을 잽니다.** 계산 결과가 틀려도 됩니다. 원소 하나당 시간으로 비교합니다.
3. **꺾이는 곳을 찾습니다.** 어느 크기 아래에서 원소당 시간이 뚝 떨어져 평평해지면 캐시를 넘친 것이 원인입니다. 꺾이는 크기와 지금 크기의 차이가 줄여야 할 양입니다.

| 크기를 줄였을 때 원소당 시간 | 뜻 | 다음에 할 일 |
|---|---|---|
| 한 곳에서 뚝 떨어짐 | 그 크기부터 캐시를 넘침 | 아래에서 고칠 방법을 고름 |
| 처음부터 끝까지 같음 | 캐시가 병목이 아니거나, 미리 가져오기가 가려 주고 있거나, 재 본 크기가 모두 캐시보다 큼 | 계산과 분기를 봄([2-01](/blog/embedded/performance-engineering/part2-01-pipeline)) |
| 크기를 조금 바꿀 때마다 오르내림 | 같은 set으로 몰림 | 배열의 간격을 바꿔 봄([2-06](/blog/embedded/performance-engineering/part2-06-cache-miss)) |
| 같은 크기인데 실행할 때마다 다름 | Linux에서 페이지가 흩어짐 | 여러 번 실행해 비교하고, 표를 `4 KB × way 수`까지 줄이거나 huge page로도 재 봄 |

A53처럼 PMU 카운터가 있는 코어에서는 L1 접근(`L1D_CACHE`, 0x04)과 다시 채운 횟수(`L1D_CACHE_REFILL`, 0x03)로도 봅니다(A53 TRM 12.9). 두 값을 나눈 비율은 line이 아니라 접근 횟수를 기준으로 합니다. 4바이트씩 읽으면 이 글의 22%가 1.4%쯤으로 보이므로, 비율보다 한 바퀴에 다시 채운 횟수를 표의 line 수와 비교합니다. 쓰는 방법은 [2-10](/blog/embedded/performance-engineering/part2-10-pmu)에 있습니다.

miss가 늘어난 만큼 시간이 늘지 않을 수도 있습니다. 차례로 읽는 배열은 A53의 하드웨어가 다음 line을 미리 가져오기 때문입니다([2-07](/blog/embedded/performance-engineering/part2-07-cache-line)). 그래서 마지막 판단은 언제나 시간으로 합니다.

## 무엇으로 고칠까

36 KB 표와 32 KB 캐시로 돌아갑니다. 방법마다 남는 miss를 비교했습니다. A53, M7처럼 4-way에 무작위 교체이고, 표가 물리 메모리에 이어져 있을 때입니다.

| 방법 | 남는 miss | 쓸 수 있는 조건 |
|---|---:|---|
| 그대로 둠 | 22% | |
| 한 바퀴씩 번갈아 거꾸로 읽음 | 15% | 읽는 순서가 결과를 바꾸지 않음 |
| 이어진 표를 4 KB 이상 줄임 | 0% | 필드의 폭을 줄이거나 안 쓰는 필드를 떼어 냄 |
| 표의 맨 끝 4 KB를 TCM으로 옮김 | 0% | TCM이 있는 코어(Cortex-M7) |
| way가 더 많은 캐시 | 22% | 효과 없음. 페이지가 흩어진 Linux에서는 도움이 됨 |

- **줄이기가 첫 번째입니다.** 표의 항목이 `float` 세 개, 12바이트라면 36 KB는 3,072개입니다. 셋 가운데 하나를 `int16_t`로 충분히 나타낼 수 있다면 항목당 10바이트, 30 KB가 됩니다. 구조체 안에서 바꾸면 정렬 때문에 다시 12바이트가 되므로, 필드마다 배열을 따로 두고 세 배열을 메모리에 이어 붙입니다. 떨어져 있으면 30 KB라도 같은 set에 몰려 miss가 날 수 있으니 링커 맵에서 주소를 확인합니다. 17%를 줄여 miss를 모두 없앤 셈입니다. 캐시를 몇 배로 넘친 표라면 이만큼 줄여도 대부분 여전히 miss입니다.
- **번갈아 거꾸로 읽기는 코드 한 줄입니다.** 끝까지 읽은 뒤 되돌아오면 방금 읽은 line부터 다시 만나므로 hit이 됩니다. LRU라면 56%가 11%로, 넘친 만큼만 남습니다. 무작위 교체에서는 22%가 15%로 줄어드는 데 그칩니다. 위의 M2 Pro 표에서도 따라가기의 144 KB가 3.44 ns에서 1.48 ns로 줄었습니다. 덧셈이나 최댓값처럼 순서가 상관없는 정수 계산에 씁니다. 부동소수점 덧셈은 순서가 바뀌면 끝자리가 달라질 수 있습니다.
- **TCM(Tightly Coupled Memory)은 캐시를 거치지 않는 코어 전용 SRAM입니다.** Cortex-M7은 명령용과 데이터용을 따로 둘 수 있습니다(M7 TRM 1.1.3). 표의 맨 앞이나 맨 끝에서 넘친 만큼을 옮기고, 스택과 다른 버퍼의 몫도 더해 옮깁니다. **가운데를 떼어 내면 안 됩니다.** 36 KB 표에서 4~8 KB 구간을 옮기면 다섯 line이 몰리던 set은 그대로 남고 넉넉하던 set만 비어, miss가 25%로 오히려 늘어납니다. `__attribute__((section(".dtcm")))`처럼 섹션을 지정하고, 이름은 프로젝트의 링커 스크립트에 맞춥니다. 어느 DMA가 TCM에 닿는지는 칩마다 다릅니다([Modern Recipes 8-04](/blog/embedded/modern-recipes/part8-04-dma-allocator)).
- **표에 여러 계산을 차례로 돌린다면** 표를 토막 내어 토막마다 계산을 모두 끝냅니다. [2-06](/blog/embedded/performance-engineering/part2-06-cache-miss)의 blocking입니다.

miss가 시간으로 얼마인지는 line 하나의 비용으로 어림합니다. line 하나를 처리하는 데 20사이클, 다시 가져오는 데 100사이클이 든다고 하겠습니다. 둘 다 예로 고른 값입니다. 32 KB에서는 line마다 20사이클, 36 KB에서는 20 + 0.22 × 100 = 42사이클입니다. 표를 12.5% 키웠는데 한 바퀴는 `42 × 576 ÷ (20 × 512)`, 약 2.4배가 됩니다. miss마다 100사이클을 모두 기다린다고 본 가장 나쁜 쪽의 값입니다. 처음의 보정 표처럼 차례로 읽는 루프는 A53이나 A72의 하드웨어가 다음 line을 미리 가져오므로 이보다 덜 느려집니다. 표를 불규칙한 순서로 읽거나 다음 자리를 방금 읽은 값에서 얻는 루프는 이 값에 가까워집니다.

## 표에 쓰기도 한다면

지금까지는 읽기만 했습니다. 루프가 표를 고치기도 하면 넘쳤을 때의 비용이 더 커집니다.

| 정책 | 쓸 때 하는 일 | 표가 캐시에 들어갈 때 | 넘칠 때 |
|---|---|---|---|
| write-back | 캐시만 고치고 표시(dirty)해 둠. 내보낼 때 메모리에 씀 | 되풀이해 써도 메모리 쓰기가 없음 | 고친 line을 내보낼 때마다 메모리 쓰기가 붙음 |
| write-through | 캐시와 메모리를 함께 고침 | 쓸 때마다 메모리 쓰기 | 같음 |

write-back에서 모든 line을 고치는 루프라면 miss마다 읽기 하나와 쓰기 하나가 생겨 전송량이 두 배입니다. Cortex-M7은 영역마다 MPU로 둘 중 하나를 고릅니다.

캐시에 없는 주소에 쓸 때의 정책도 둘입니다. write-allocate는 line을 먼저 가져온 뒤 고치고, no-write-allocate는 캐시에 넣지 않고 메모리에 바로 씁니다. 버퍼를 통째로 덮어쓸 때 생기는 낭비는 [2-07](/blog/embedded/performance-engineering/part2-07-cache-line)에서 다룹니다.

write-back에서는 메모리의 값이 캐시보다 오래됐을 수 있습니다. DMA와 버퍼를 나눠 쓸 때 clean과 invalidate가 필요한 까닭입니다. 버퍼를 line 크기에 맞춰 정렬하는 법과 송수신 순서는 [Modern Recipes 2-06](/blog/embedded/modern-recipes/part2-06-arm-cache#dma-방향별-순서)에 있습니다. Cortex-M7의 캐시는 리셋 뒤에 꺼져 있으므로 `SCB_EnableICache()`와 `SCB_EnableDCache()`로 켭니다.

## L2와 L3도 같은 방식입니다

L1을 넘친 line은 메모리가 아니라 다음 캐시에서 올 수도 있습니다. 그러면 miss 하나의 값이 훨씬 쌉니다. 그래서 넘친 비용은 **어느 캐시를 넘쳤는지**에 따라 달라집니다.

<details>
<summary>M2 Pro에서 8 KB부터 512 MB까지 잰 계단</summary>

line들을 무작위 순서로 이은 고리를 2천만 번 따라간 값입니다. 앞의 표와는 다른 날 다른 프로그램으로 두 번 실행했습니다.

| 표 | 1회차 | 2회차 |
|---:|---:|---:|
| 8~128 KB | 0.90~0.94 ns | 0.90~0.94 ns |
| 256 KB | 5.85 ns | 5.68 ns |
| 1~4 MB | 6.14~6.57 ns | 5.91~6.16 ns |
| 8 MB | 11.09 ns | 7.57 ns |
| 12 MB | 22.93 ns | 18.62 ns |
| 16 MB | 40.55 ns | 52.49 ns |
| 24 MB | 48.83 ns | 117.42 ns |
| 32~512 MB | 107.94~122.38 ns | 122.02~135.17 ns |

L1을 넘치면 6 ns, L2까지 넘치면 120 ns 안팎입니다. L2는 16 MB로 보고되지만(`hw.perflevel0.l2cachesize`) 8 MB부터 오르기 시작합니다. L2는 여러 코어가 나눠 쓰고, 주소를 변환하는 TLB의 miss도 섞입니다. 어느 쪽 때문인지는 이 측정으로 가리지 못합니다.

</details>

<details>
<summary>L1을 둘로 나누는 이유, inclusive와 exclusive</summary>

**명령과 데이터.** 코어는 명령을 가져오면서 데이터도 읽고 써야 합니다. L1을 명령용(I-cache)과 데이터용(D-cache)으로 나누면 두 일을 같은 사이클에 할 수 있습니다. 하나뿐이면 서로 기다리는 [structural hazard](/blog/embedded/performance-engineering/part2-02-pipeline-stall)가 생깁니다. L2부터는 보통 함께 씁니다.

![L1이 명령 캐시와 데이터 캐시로 나뉘어 fetch와 load/store가 각각 다른 캐시를 쓰고, 둘 다 하나의 L2로 이어짐](/images/blog/perf-eng/diagrams/part2-05-l1-split.svg)

**위아래 캐시가 같은 line을 함께 갖는가.**

| 정책 | L1에 있는 line이 L2에도 있는가 | 얻는 것 |
|---|---|---|
| inclusive | 반드시 있음 | L2만 보고 L1에 있는지 알 수 있음 |
| exclusive | 없음 | 두 캐시의 용량이 겹치지 않음 |
| non-inclusive | 정해져 있지 않음 | |

Cortex-A72의 L2는 L1 데이터 캐시를 포함합니다(TRM 7.1). 이런 L2는 L1에 든 것까지 함께 담으므로, 두 크기를 더한 만큼 쓸 수는 없습니다.

</details>

## 자주 하는 실수

- **"캐시가 32 KB니까 32 KB 표는 들어간다."** 스택과 다른 버퍼도 같은 캐시를 씁니다. Linux에서는 페이지가 흩어져 더 작은 크기에서도 넘칩니다.
- **"조금 넘쳤으니 조금만 다시 가져온다."** 되풀이해 읽는 루프에서는 넘친 양의 두 배에서 다섯 배가 다시 옵니다.
- **"miss가 이만큼 늘었으니 시간도 이만큼 는다."** 차례로 읽는 루프는 미리 가져오기가 가려 줍니다. 시간은 따로 잽니다.
- **"miss가 많으니 데이터를 절반으로 줄여야 한다."** 넘친 양만 줄이면 됩니다. 꺾이는 크기부터 찾습니다.
- **"구조체에서 필드 하나만 읽으니 캐시를 조금만 쓴다."** line 단위로 가져오므로 옆의 필드도 자리를 차지합니다. 예를 들어 68바이트 구조체에서 4바이트만 차례로 읽어도 배열의 거의 모든 line이 캐시를 지나갑니다. 나누는 기준은 [2-07](/blog/embedded/performance-engineering/part2-07-cache-line)에 있습니다.
- **"2차원 배열은 어느 쪽으로 읽어도 같다."** C에서 열 방향으로 읽으면 원소마다 다른 line을 건드립니다. [2-06](/blog/embedded/performance-engineering/part2-06-cache-miss)에서 잽니다.

## 이 계산이 다루지 않는 것

- **되풀이하지 않는 접근.** 한 번만 읽는 데이터는 크기와 상관없이 처음에 모두 miss입니다. 36 KB 표에서 항목을 고르게 무작위로 찾는다면 miss는 넘친 만큼인 11% 안팎입니다. 이 글의 결과는 같은 데이터를 같은 순서로 다시 읽는 루프의 것입니다.
- **미리 가져오기.** 시뮬레이터는 line이 언제 오는지 모릅니다. 하드웨어가 미리 가져오면 miss 하나의 비용이 줄어듭니다.
- **실제 교체 회로.** pseudo-random은 완전한 무작위가 아닙니다. 코어마다 만드는 방법이 다르고 공개되지 않은 것도 있습니다. set마다 자리를 차례로 내보내는 round-robin이라면 이 루프에서는 LRU와 똑같이 56%입니다.

## 전체 코드로 재현하기

돌려 보지 않는다면 [정리](#정리)로 넘어가도 됩니다. 시뮬레이터는 C 컴파일러만 있으면 되고 5초쯤 걸립니다. 난수의 시작값이 정해져 있어 결과는 언제나 같습니다.

```bash
cc -O2 cache.c -o cache && ./cache
```

```text
32 KB cache     one direction             back and forth
table     rand 4   LRU 2   LRU 4    rand 4   LRU 2   LRU 4
30 KB        0.0     0.0     0.0      0.0     0.0     0.0
32 KB        0.0     0.0     0.0      0.0     0.0     0.0
34 KB       11.8    17.6    29.4      7.9     5.9     5.9
36 KB       22.2    33.3    55.6     14.8    11.1    11.1
38 KB       31.6    47.4    78.9     21.1    15.8    15.8
40 KB       40.0    60.0   100.0     26.7    20.0    20.0
48 KB       61.5   100.0   100.0     42.5    33.3    33.3
```

`rand 4`는 4-way 무작위, `LRU 2`는 2-way LRU, `LRU 4`는 4-way LRU입니다. 숫자는 line에 들를 때 miss가 난 비율(%)입니다. `back and forth`는 한 바퀴씩 번갈아 거꾸로 읽은 결과입니다. 본문의 way 표와 페이지 표도 이어서 나옵니다. 내 코어에 맞추려면 `LINE`과 `CACHE`, `row()`의 way 수와 정책을 바꿉니다.

<details>
<summary>cache.c — 교체 정책 둘을 비교하는 시뮬레이터</summary>

```c title="cache.c"
/* cache.c: a loop reads a whole table again and again. How many line visits miss? */
#include <stdint.h>
#include <stdio.h>
#include <string.h>
enum { LINE = 64, KB = 1024, CACHE = 32 * KB, MAX_LINES = CACHE / LINE, PAGE = 4 * KB };
enum policy { LRU, RANDOM };

static struct { uint32_t tag, used; int valid; } way[MAX_LINES];   /* set 0's ways, set 1's ways, ... */
static uint32_t ways, sets, now;
static uint64_t seed;
static enum policy policy;

static uint32_t rnd(void)                         /* splitmix64 */
{
    uint64_t z = seed += 0x9e3779b97f4a7c15u;
    z = (z ^ z >> 30) * 0xbf58476d1ce4e5b9u;
    z = (z ^ z >> 27) * 0x94d049bb133111ebu;
    return (uint32_t)((z ^ z >> 31) >> 32);
}

static int miss(uint32_t addr)                     /* 1 if the line was not in the cache */
{
    uint32_t line = addr / LINE;                   /* drop the offset inside the line */
    uint32_t set = line % sets, tag = line / sets;
    uint32_t first = set * ways, victim = first;

    for (uint32_t w = first; w < first + ways; w++)
        if (way[w].valid && way[w].tag == tag) { way[w].used = ++now; return 0; }

    for (uint32_t w = first; w < first + ways; w++) {
        if (!way[w].valid) { victim = w; goto fill; }              /* an empty way comes first */
        if (way[w].used < way[victim].used) victim = w;            /* the oldest */
    }
    if (policy == RANDOM) victim = first + rnd() % ways;
fill:
    way[victim].tag = tag; way[victim].valid = 1; way[victim].used = ++now;
    return 1;
}

/* Percent of line visits that miss. turn: every second pass runs backwards.
   scatter: each 4 KB page sits at a random physical address, averaged over many placements. */
static double percent(int table_kb, uint32_t n_ways, enum policy p, int turn, int scatter)
{
    static uint32_t page[1024];
    int lines = table_kb * KB / LINE, warm = 40;
    int tries = scatter ? 2000 : 1, passes = scatter ? 20 : 1000;
    long misses = 0;
    ways = n_ways; sets = CACHE / LINE / ways; policy = p;
    for (int t = 0; t < tries; t++) {
        memset(way, 0, sizeof way);
        now = 0;
        for (int i = 0; i <= table_kb * KB / PAGE; i++)
            page[i] = scatter ? rnd() % (1u << 20) : (uint32_t)i;
        for (int pass = 0; pass < warm + passes; pass++)
            for (int i = 0; i < lines; i++) {
                uint32_t v = (uint32_t)(turn && pass % 2 ? lines - 1 - i : i) * LINE;
                misses += miss(page[v / PAGE] * PAGE + v % PAGE) && pass >= warm;
            }
    }
    return 100.0 * misses / ((double)lines * passes * tries);
}

static void row(int kb, int turn, int scatter)
{
    printf(" %8.1f", percent(kb, 4, RANDOM, turn, scatter));
    printf(" %7.1f", percent(kb, 2, LRU, turn, scatter));
    printf(" %7.1f", percent(kb, 4, LRU, turn, scatter));
}

int main(void)
{
    puts("32 KB cache     one direction             back and forth");
    puts("table     rand 4   LRU 2   LRU 4    rand 4   LRU 2   LRU 4");
    for (int kb = 30; kb <= 48; kb += kb < 40 ? 2 : 8) {
        printf("%2d KB  ", kb); row(kb, 0, 0); row(kb, 1, 0); puts("");
    }
    puts("\n36 KB table\nways        rand     LRU");
    for (int w = 1; w <= MAX_LINES; w *= w < 16 ? 2 : 32)
        printf("%4d    %8.1f %7.1f\n", w, percent(36, w, RANDOM, 0, 0), percent(36, w, LRU, 0, 0));
    puts("\nscattered 4 KB pages\ntable     rand 4   LRU 2   LRU 4");
    for (int kb = 8; kb <= 40; kb += 8) {
        printf("%2d KB  ", kb); row(kb, 0, 1); puts("");
    }
}
```

</details>

<details>
<summary>chase.c — M2 Pro에서 꺾이는 곳을 잰 코드</summary>

`LINE`은 M2 Pro의 128바이트(`sysctl hw.cachelinesize`)입니다. 크기마다 순서를 섞어 15번 재고 가장 빠른 값을 고릅니다. 120 KB와 152 KB도 출력되지만 본문의 표에서는 뺐습니다. Apple clang 21에서 `clang -O2 chase.c -o chase`로 빌드했습니다. 다른 코어에서는 `LINE`과 크기의 범위를 바꿉니다.

```c title="chase.c"
/* chase.c: follow a shuffled ring of cache lines (each load needs the one before it),
   and add up an int array of the same size in order */
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <time.h>
enum { LINE = 128, MAX = 208 * 1024 / LINE, PASSES = 2000, TRIES = 15 };
struct node { struct node *next, *prev; char pad[LINE - 2 * sizeof(void *)]; };

static double now(void)
{ struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec * 1e9 + t.tv_nsec; }

static double add_in_order(int bytes)
{
    static uint32_t v[208 * 1024 / 4];
    double best = 1e9;
    for (int t = 0; t < TRIES; t++) {
        uint32_t sum = 0;
        double start = now();
        for (int pass = 0; pass < PASSES; pass++) {
            for (int i = 0; i < bytes / 4; i++) sum += v[i];
            __asm__ volatile("" : "+r"(sum) : "r"(v) : "memory");   /* keep every pass */
        }
        double ns = (now() - start) / PASSES / (bytes / LINE);
        if (ns < best) best = ns;
    }
    return best;
}

int main(void)
{
    struct node *a = aligned_alloc(16384, 16384 * 13);
    static int order[MAX];
    puts("table    one direction   back and forth   add in order   (ns per line)");
    for (int kb = 112; kb <= 208; kb += kb < 160 ? 8 : 48) {
        int n = kb * 1024 / LINE;
        double best[2] = { 1e9, 1e9 };
        for (int t = 0; t < TRIES * 2; t++) {
            for (int i = 0; i < n; i++) order[i] = i;
            for (int i = n - 1; i > 0; i--) {
                int j = rand() % (i + 1), x = order[i];
                order[i] = order[j]; order[j] = x;
            }
            for (int i = 0; i < n; i++) {
                a[order[i]].next = &a[order[(i + 1) % n]];
                a[order[i]].prev = &a[order[(i + n - 1) % n]];
            }
            struct node *p = &a[order[0]];
            double start = now();
            for (int pass = 0; pass < PASSES; pass++) {
                if (t % 2 && pass % 2) for (int i = 1; i < n; i++) p = p->prev;
                else                   for (int i = t % 2; i < n; i++) p = p->next;
            }
            __asm__ volatile("" : : "r"(p));        /* keep the loop */
            double ns = (now() - start) / PASSES / n;
            if (ns < best[t % 2]) best[t % 2] = ns;
        }
        printf("%3d KB %12.2f %16.2f %14.2f\n", kb, best[0], best[1], add_in_order(kb * 1024));
    }
}
```

</details>

## 정리

- 캐시는 line 단위로 옮기고, 주소가 정한 set 안의 몇 자리(way)에만 놓습니다. 자리가 없으면 교체 정책이 하나를 내보냅니다.
- 같은 순서로 되풀이해 읽는 루프가 캐시를 넘치면, 무작위 교체는 넘친 양의 약 두 배, LRU는 (way 수 + 1)배를 다시 가져옵니다.
- way를 늘리거나 padding을 넣어도 이 miss는 줄지 않습니다. 표의 끝에서 넘친 양을 줄이거나 TCM으로 옮기고, 순서가 상관없다면 번갈아 거꾸로 읽습니다.
- miss가 는 만큼 시간이 느는 것은 하드웨어가 미리 가져오지 못하는 순서일 때입니다. 그래서 마지막 판단은 시간으로 합니다.
- 넘쳤는지는 데이터 크기를 바꿔 가며 원소당 시간이 꺾이는 곳으로 확인합니다.
- Linux에서는 페이지가 흩어지면 캐시 크기보다 작은 표에서도 miss가 납니다.

다음 편은 [Cache Miss 분석](/blog/embedded/performance-engineering/part2-06-cache-miss)입니다. 여기서 본 넘침(capacity)을 처음 읽는 miss, set이 몰리는 miss와 구분하고, 종류마다 하나씩 만들어 센 뒤 저마다 다른 고치는 방법을 봅니다.

## 관련 항목

- [2-06: Cache Miss 분석](/blog/embedded/performance-engineering/part2-06-cache-miss) — miss의 세 종류를 하나씩 만들어 세기
- [2-07: Cache Line 최적화](/blog/embedded/performance-engineering/part2-07-cache-line) — line 안에서 쓰지 않는 바이트를 줄이는 배치와 prefetch
- [Modern Recipes 2-06: ARM Cache](/blog/embedded/modern-recipes/part2-06-arm-cache) — Cortex-M7에서 캐시를 켜고 DMA와 함께 쓰는 순서

## 참고 자료

- Arm Cortex-A53 MPCore Technical Reference Manual (DDI 0500E) 2.1.1, 2.1.6, 2.1.7, 5.1, 6.1, 6.5, 12.9절
- Arm Cortex-A72 MPCore Technical Reference Manual r0p1 ([100095_0001_02](https://documentation-service.arm.com/static/5e7b6c287158f500bd5bfb61)) 6.1, 7.1, 7.2.2절
- Arm Cortex-M7 Technical Reference Manual (DDI 0489F) 1.1.3, 5.9절
- Arm Cortex-M4 Technical Reference Manual (DDI 0439B) 2.2.1절
- ST [AN4839](https://www.st.com/resource/en/application_note/an4839-level-1-cache-on-stm32f7-series-and-stm32h7-series-stmicroelectronics.pdf) Rev 2, Level 1 cache on STM32F7 Series and STM32H7 Series
- Valgrind 3.24.0 [`cachegrind/cg_sim.c`](https://sourceware.org/git/?p=valgrind.git;a=blob;f=cachegrind/cg_sim.c;hb=refs/tags/VALGRIND_3_24_0)
