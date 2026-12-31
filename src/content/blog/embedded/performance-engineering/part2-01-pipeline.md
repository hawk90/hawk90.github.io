---
title: "CPU 파이프라인 분석 — 5-stage·Cortex-M·Cortex-A 비교"
slug: "embedded/performance-engineering/part2-01-pipeline"
date: 2026-04-24T09:00:00
description: "명령 수가 같은 두 FIR 루프가 왜 네 배 차이 나는지를 5-stage 파이프라인 모델과 M2 Pro 측정으로 따라가고, Cortex-M·Cortex-A 문서의 값으로 합을 몇 개로 나누고 load를 어디에 둘지 정합니다."
series: "Embedded Performance Engineering"
seriesOrder: 9
tags: [cpu, pipeline, cortex-m, cortex-a]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **파이프라인(pipeline)은 명령을 겹쳐 실행하지만, 앞 결과를 기다리는 명령은 겹치지 못합니다.** 그래서 명령 수가 같아도 누가 누구를 기다리는지에 따라 속도가 몇 배 달라집니다.

## 명령 수가 같은데 네 배 느리다

FIR(Finite Impulse Response) 필터는 최근 표본에 계수를 하나씩 곱해 모두 더합니다. 계수 하나를 탭(tap)이라고 합니다. 다음은 탭을 네 개씩 처리하는 두 루프입니다. 곱셈도 덧셈도 메모리를 읽는 횟수도 같고, 더한 값을 담는 변수만 다릅니다.

```c
/* unroll4: one sum */
s += h[k] * x[k];         s += h[k + 1] * x[k + 1];
s += h[k + 2] * x[k + 2]; s += h[k + 3] * x[k + 3];

/* split4: four sums, added together after the loop */
s0 += h[k] * x[k];         s1 += h[k + 1] * x[k + 1];
s2 += h[k + 2] * x[k + 2]; s3 += h[k + 3] * x[k + 3];
```

탭 8,192개로 Apple M2 Pro에서 쟀습니다.

| 루프 | 탭당 명령 수 | 탭당 cycle |
|---|---:|---:|
| `unroll4` | 3.00 | 3.95 |
| `split4` | 3.00 | 0.99 |

역어셈블리를 보면 두 루프 모두 한 바퀴가 명령 12개, 곧 탭당 3개입니다. 명령을 줄이지 않았는데 네 배 빨라졌습니다. 이 글은 **왜 이런 차이가 나고, 내 코드는 어떤 순서로 고쳐야 하는지**를 따라갑니다. 먼저 작은 파이프라인 모델로 명령이 어느 cycle에 어디 있는지 보고, 같은 명령열을 M2 Pro에서 재고, 마지막으로 Cortex 코어의 문서에 있는 값을 넣습니다.

**숫자의 출처는 셋이고 서로 바꿔 쓸 수 없습니다.** 모델의 cycle은 원리를 보이려고 정한 규칙에서 나온 값이고 어느 실제 칩의 값도 아닙니다. M2 Pro의 측정값은 그 코어의 값입니다. Cortex 코어의 cycle은 Arm 문서에서 옮겼고 보드로 재지 않았습니다. QEMU는 cycle을 흉내 내지 않아 확인 수단이 되지 못합니다([1-03](/blog/embedded/performance-engineering/part1-03-measurement)).

## 다섯 단계로 나누면

세탁기와 건조기가 하나씩 있으면 첫 빨래를 말리는 동안 둘째 빨래를 돌릴 수 있습니다. 파이프라인도 명령 하나를 여러 단계로 나누고, 단계마다 다른 명령을 넣습니다. 교과서의 5단계는 다음과 같습니다.

| 단계 | 하는 일 |
|---|---|
| **F** (Fetch) | PC가 가리키는 메모리에서 명령을 가져옵니다 |
| **D** (Decode) | 명령을 해독하고 레지스터를 읽습니다 |
| **E** (Execute) | 계산합니다. load와 store는 주소를 계산합니다 |
| **M** (Memory) | load와 store가 메모리에 접근합니다 |
| **W** (Writeback) | 결과를 레지스터에 씁니다 |

이 다섯 단계를 흉내 내는 파이썬 프로그램 `pipe.py`를 만들었습니다. 전체 코드는 [글 끝](#전체-코드로-재현하기)에 있습니다. 새 폴더에 저장한 뒤, 서로 상관없는 덧셈 네 개를 넣어 봅니다. 문법은 AArch64 어셈블리이고 `add x1, x2, x3`은 `x1 = x2 + x3`입니다.

```bash
printf 'add x1, x2, x3\nadd x4, x5, x6\nadd x7, x8, x9\nadd x10, x11, x12\n' > free.s
python3 pipe.py free.s
```

```text
                          1  2  3  4  5  6  7  8
add x1, x2, x3            F  D  E  M  W
add x4, x5, x6               F  D  E  M  W
add x7, x8, x9                  F  D  E  M  W
add x10, x11, x12                  F  D  E  M  W
```

가로가 cycle입니다. 5 cycle째부터 매 cycle 명령 하나가 W를 마칩니다. 명령 하나가 걸리는 시간인 **latency**는 여전히 5 cycle이지만, 시간당 끝내는 양인 **throughput**은 cycle당 하나입니다. 명령 N개를 겹치지 않고 실행하면 5N cycle, 겹치면 N + 4 cycle이 듭니다. N이 1,000이면 5,000 대 1,004이고 약 4.98배입니다. 이것은 아무도 기다리지 않을 때의 상한입니다.

## 앞 결과를 기다리면

이번에는 앞 명령의 결과를 다음 명령이 씁니다. 메모리에서 `x9`를 읽어 바로 더하는 경우입니다.

```bash
printf 'ldr x9, [x1]\nadd x10, x9, x11\nsub x12, x13, x14\n' > use.s
python3 pipe.py use.s
```

```text
                          1  2  3  4  5  6  7  8
ldr x9, [x1]              F  D  E  M  W
add x10, x9, x11             F  D  -  E  M  W
sub x12, x13, x14               F  -  D  E  M  W
```

`-`는 앞으로 가지 못하고 기다린 cycle, 곧 **stall**입니다. `ldr`은 M이 끝나야 값을 손에 쥡니다. `add`는 그 값이 필요한 E 앞에서 한 cycle 멈추고, 아무 상관 없는 `sub`까지 뒤에서 막힙니다.

![5단계 파이프라인의 타임라인. ldr이 4 cycle의 M에서 x9를 읽고, add는 4 cycle에 멈췄다가 5 cycle에 E로 들어간다. 뒤의 sub도 4 cycle에 함께 멈춘다](/images/blog/perf-eng/diagrams/part2-01-pipeline-stages.svg)

빨간 화살표가 **forwarding**입니다. 값이 W에서 레지스터에 적히기를 기다리지 않고, 나온 자리에서 다음 명령의 E로 바로 넘깁니다. 이 길이 없으면 얼마나 느린지는 덧셈 네 개를 한 레지스터에 이어 보면 드러납니다. `--no-forward`가 이 길을 끊는 옵션입니다.

```bash
printf 'add x1, x1, x2\nadd x1, x1, x3\nadd x1, x1, x4\nadd x1, x1, x5\n' > chain4.s
python3 pipe.py --no-forward chain4.s
```

```text
                          1  2  3  4  5  6  7  8  9 10 11 12 13 14
add x1, x1, x2            F  D  E  M  W
add x1, x1, x3               F  D  -  -  E  M  W
add x1, x1, x4                  F  -  -  D  -  -  E  M  W
add x1, x1, x5                           F  -  -  D  -  -  E  M  W
```

옵션을 빼면 `chain4.s`도 앞의 독립 덧셈처럼 8 cycle에 끝납니다. 덧셈의 결과는 E 한 cycle이면 나오고, 바로 뒤 명령의 E로 넘어가기 때문입니다.

이렇게 결과가 다음 입력으로 계속 이어지는 명령들을 **의존 사슬**이라고 합니다. 앞으로 쓸 규칙은 하나입니다. **사슬의 시간은 이어진 명령의 latency를 모두 더한 것보다 짧아질 수 없습니다.** 여기부터 latency는 5단계를 다 지나는 시간이 아니라 *그 결과를 쓰는 명령이 기다리는 시간*을 뜻합니다. 뒤의 표와 식도 모두 이 뜻입니다. 모델에서 정수 덧셈은 1, load는 2, 실수 덧셈과 곱셈 누적은 4로 정했습니다.

멈추는 이유가 데이터만은 아닙니다. 같은 하드웨어를 두 명령이 동시에 쓰려 할 때, 그리고 분기가 어디로 갈지 아직 모를 때도 멈춥니다. 이 세 가지를 hazard라고 부르며 종류마다의 비용과 대책은 [다음 편](/blog/embedded/performance-engineering/part2-02-pipeline-stall)에서 다룹니다. 이 글에는 분기만 조금 더 필요합니다.

```bash
printf 'cmp x0, x1\nb.eq 1f\nsub x2, x3, x4   // first instruction at label 1\n' > branch.s
python3 pipe.py branch.s
```

```text
                          1  2  3  4  5  6  7  8  9
cmp x0, x1                F  D  E  M  W
b.eq 1f                      F  D  E  M  W
sub x2, x3, x4                        F  D  E  M  W
```

뛸 곳을 E에서야 알기 때문에, 뛴 다음 명령의 F가 두 cycle 늦습니다. 루프는 한 바퀴마다 이 비용을 냅니다. `--predict`를 주면 두 cycle이 사라지며, 실제 코어에서는 분기 예측이 이 일을 합니다([2-03](/blog/embedded/performance-engineering/part2-03-branch-prediction)).

## 한 cycle에 명령을 둘씩

더 빠른 코어는 한 cycle에 명령을 여러 개 시작합니다. 둘씩 시작하면 **dual-issue**, 여럿이면 넓게 superscalar라고 합니다. 모델에서는 `-w 2`입니다.

```bash
python3 pipe.py -w 2 free.s
python3 pipe.py -w 2 chain4.s
```

```text
                          1  2  3  4  5  6
add x1, x2, x3            F  D  E  M  W
add x4, x5, x6            F  D  E  M  W
add x7, x8, x9               F  D  E  M  W
add x10, x11, x12            F  D  E  M  W
                          1  2  3  4  5  6  7  8
add x1, x1, x2            F  D  E  M  W
add x1, x1, x3            F  D  -  E  M  W
add x1, x1, x4               F  D  -  E  M  W
add x1, x1, x5               F  -  D  -  E  M  W
```

독립 덧셈은 8 cycle에서 6 cycle로 줄었습니다. 사슬은 그대로 8 cycle입니다. 한 번에 둘을 시작할 수 있어도 시작해도 되는 명령이 하나뿐입니다. **폭을 넓힌 이득은 독립 명령이 있을 때만 생깁니다.**

여기까지의 코어는 명령을 적힌 순서대로 시작합니다. 이것이 **in-order**입니다. 앞 명령이 막히면 `sub`처럼 상관없는 명령도 섭니다. **out-of-order** 코어는 입력이 준비된 명령부터 먼저 시작해 이 대기를 메웁니다([2-04](/blog/embedded/performance-engineering/part2-04-speculative-execution)). M2 Pro의 결과를 읽을 때 이 차이가 중요합니다.

## 같은 명령열을 모델과 칩에 넣기

이제 처음의 FIR 루프로 돌아갑니다. 한 바퀴에 탭 네 개를 처리하는 명령열을 네 가지로 배치했습니다. 모두 `ldr` 8개, `fmadd` 4개, 남은 횟수를 하나 줄이는 `subs`, 0이 아니면 처음으로 뛰는 `b.ne`로 14개입니다. 앞에서 센 12개보다 많은 것은 컴파일러가 값 두 개를 한 번에 읽는 `ldp`를 썼기 때문입니다. 여기서는 load를 하나씩 옮겨 보려고 `ldr`로 풀어 썼습니다. `fmadd s0, s16, s20, s0`은 `s0 = s16 × s20 + s0`이고, 이 명령이 사슬의 한 단계입니다.

| 파일 | 합의 수 | 명령의 순서 |
|---|---:|---|
| `sum1.s` | 1 | load 둘, `fmadd` 하나를 되풀이 |
| `sum4.s` | 4 | 위와 같음 |
| `sum1-loads.s` | 1 | load 여덟을 먼저, `fmadd` 넷을 뒤에 |
| `sum4-loads.s` | 4 | 위와 같음 |

![합이 하나면 fmadd 네 개가 한 줄로 이어져 16 cycle이 걸리고, 넷으로 나누면 사슬 네 개가 겹쳐 사슬 하나에 4 cycle이 걸린다](/images/blog/perf-eng/diagrams/part2-01-sum-chains.svg)

상자 하나가 `fmadd` 하나이고, 길이는 latency 4 cycle입니다. load와 분기는 뺐으므로 그림의 16과 4는 한 바퀴 전체의 시간이 아니라 사슬만의 길이입니다. 바로 아래 모델의 결과가 이보다 긴 것은 이 때문입니다. 위에서는 빨간 화살표가 다음 상자를 붙잡고, 아래에는 화살표가 없습니다. 아래 상자들이 조금씩 어긋난 것은 겹치는 모습을 보이려는 예시이고, 실제 간격은 코어에 따라 다릅니다.

`bench.sh`는 파일마다 한 바퀴의 cycle을 세 가지로 구합니다. 앞의 두 열은 모델에서 한 번에 하나, 둘씩 시작할 때이고, 마지막은 **같은 파일을** 기계어로 만들어 M2 Pro에서 잰 값입니다. 백만 바퀴를 15번 돌린 중앙값이고 괄호 안은 최소와 최대입니다. IPC(Instructions Per Cycle)는 cycle당 끝낸 명령 수입니다.

```bash
sh loops.sh
sh bench.sh sum1.s sum4.s sum1-loads.s sum4-loads.s
```

```text
loop         model 1 model 2   this machine: median (min-max)
sum1           20.00   19.00   16.02 (16.00-16.12)  IPC 0.87
sum4           20.00   16.00    4.08 (4.01-4.21)  IPC 3.43
sum1-loads     25.00   23.00   16.02 (16.01-16.05)  IPC 0.87
sum4-loads     16.00   13.00    4.01 (4.00-4.04)  IPC 3.49
```

M2 Pro의 열은 규칙대로입니다. `fmadd` 하나의 latency가 약 4 cycle이고, 네 개가 한 줄이면 16 cycle, 네 줄이면 4 cycle입니다. load를 앞으로 옮겨도 달라지지 않습니다. out-of-order 코어가 순서를 스스로 바꾸기 때문입니다.

모델의 첫 열은 다릅니다. **합을 넷으로 나누기만 하면 20 cycle 그대로입니다.** load 둘과 load를 기다리는 stall 하나 때문에 `fmadd`가 원래 4 cycle마다 하나씩 나갔고, latency 4가 그 뒤에 숨어 있었습니다. 합은 하나로 두고 load만 앞으로 모으면 25 cycle로 오히려 느려집니다. `fmadd` 넷이 붙으면서 숨어 있던 사슬이 드러났습니다. 둘 다 하면 16 cycle입니다. 명령 14개와 분기의 두 cycle이니, 한 번에 하나씩 시작하는 모델에서는 더 줄일 것이 없습니다.

숨은 사슬은 latency가 길어지면 나타납니다. `pipe.py`의 `"fmadd": 4`를 8로 바꾸면 `sum1`은 32 cycle로 늘고 `sum4`는 20 cycle에 머뭅니다. 바꾸기 전에 결과를 예상해 보면 규칙을 이해했는지 확인할 수 있습니다.

[다음 편](/blog/embedded/performance-engineering/part2-02-pipeline-stall)에도 `sum1`과 `sum4`가 나오지만 그쪽은 곱셈 없이 `double`을 더하는 루프입니다. 덧셈만 하는 `fadd`는 M2 Pro에서 사슬 한 단계가 약 3 cycle이라 여기의 4와 다릅니다.

### 정수 덧셈과 load의 사슬

사슬이 덧셈이나 load일 때도 재 보았습니다. 각 파일은 같은 종류의 명령 8개와 `subs`, `b.ne`입니다. `chain`은 한 줄로 이은 것, `free`는 서로 기다리지 않는 것입니다. `load-chain`은 읽은 값이 다음 주소가 되는 포인터 따라가기입니다.

```bash
sh bench.sh add-chain.s add-free.s load-chain.s load-free.s
```

```text
loop         model 1 model 2   this machine: median (min-max)
add-chain      12.00   11.00    8.09 (8.06-8.45)  IPC 1.24
add-free       12.00    8.00    1.84 (1.84-2.62)  IPC 5.43
load-chain     19.00   18.00   24.06 (24.01-24.42)  IPC 0.42
load-free      12.00   11.00    2.85 (2.84-4.09)  IPC 3.51
```

M2 Pro에서 정수 덧셈은 사슬 한 단계에 1 cycle, L1 캐시에 있는 load는 한 단계에 약 3 cycle입니다. 사슬을 풀면 덧셈은 약 4.4배, load는 8배 넘게 빨라집니다. `add-chain`의 IPC가 1보다 큰 것은 `subs`와 `b.ne`가 사슬에 걸리지 않아 함께 끝나기 때문입니다.

모델의 첫 열에서 두 덧셈은 똑같이 12 cycle입니다. 한 번에 하나씩만 시작하고 덧셈의 latency가 1이면 사슬이 있어도 잃을 것이 없습니다. **사슬을 풀어서 얻는 것은 코어의 폭과 latency가 정합니다.** Cortex-M4에서 이 점이 다시 나옵니다.

## 세 가지 한계로 읽기

결과를 하나의 규칙으로 묶습니다. 연산기는 곱셈 누적 같은 계산을 맡는 회로이고, 메모리 포트는 load와 store가 메모리로 나가는 문입니다. 문이 하나면 한 cycle에 하나만 나갑니다. 루프 한 바퀴의 cycle은 다음 세 값 중 가장 큰 것보다 작아질 수 없습니다.

| 한계 | 계산 |
|---|---|
| 사슬 | 가장 긴 사슬 하나에 걸린 latency의 합 |
| 연산기와 메모리 포트 | 그 종류의 명령 수 ÷ cycle당 처리할 수 있는 수 |
| 폭 | 전체 명령 수 ÷ cycle당 시작할 수 있는 수 |

모델의 메모리 포트는 하나입니다. `-w 2`로 돌린 네 루프에 넣으면 다음과 같습니다.

| 루프 | 사슬 | 메모리 포트 | 폭 | 가장 큰 값 | 모델의 결과 |
|---|---:|---:|---:|---:|---:|
| `sum1` | 16 | 8 | 7 | **16** | 19 |
| `sum4` | 4 | 8 | 7 | **8** | 16 |
| `sum1-loads` | 16 | 8 | 7 | **16** | 23 |
| `sum4-loads` | 4 | 8 | 7 | **8** | 13 |

여기서 고치는 순서가 나옵니다.

1. **가장 큰 한계부터 낮춥니다.** `sum1`에서 폭이나 메모리 포트를 손봐도 16 아래로 내려가지 않습니다. 합을 나눠야 합니다.
2. **그다음 결과와 한계의 차이를 봅니다.** in-order 코어에서 `sum4`의 16과 8의 차이는 순서와 분기에서 왔습니다. load를 앞으로 모으면 13이 됩니다.
3. **한계가 옮겨 갔는지 봅니다.** 합을 나눈 뒤에는 메모리 포트가 가장 큽니다. 여기서 합을 여덟로 늘려도 메모리 포트의 한계는 그대로라 얻을 것이 거의 없습니다. 다음은 한 번에 더 많이 읽는 명령이나 [SIMD](/blog/embedded/performance-engineering/part2-09-simd-neon)를 볼 차례입니다.

**세 한계는 바닥이지 예상값이 아닙니다.** 한 번에 하나씩 시작하는 모델에서 `sum1`의 한계는 사슬 16, 메모리 포트 8, 폭 14입니다. 사슬이 가장 크니 합을 나누면 바닥은 14로 내려갑니다. 그런데 실제로는 20 cycle 그대로였습니다. load 둘과 stall 하나가 `fmadd` 사이를 이미 4 cycle로 벌려 놓아서, 사슬 때문에 더 기다린 시간이 없었기 때문입니다. out-of-order 코어는 이런 대기를 스스로 메우므로 가장 큰 한계부터 낮추면 됩니다. in-order 코어에서는 합 나누기와 load 모으기를 함께 해 보고 잽니다.

합을 몇 개로 나눌지도 같은 방법으로 정합니다. 합이 N개면 사슬의 한계는 연산 하나에 `latency / N` cycle이고, 연산기의 한계는 `1 / throughput` cycle입니다. 둘이 같아지는 **N = latency × throughput**을 넘으면 더 나눠도 얻는 것이 없습니다.

## Cortex 코어의 값 넣기

이제 실제 코어입니다. 먼저 Arm 문서에 적힌 파이프라인의 모양입니다.

| 코어 | 단계 수 | 명령을 시작하는 방식 | 출처 |
|---|---|---|---|
| Cortex-M0 | 3 | — | Cortex-M0 Processor Datasheet |
| Cortex-M0+ | 2 | — | Generic User Guide DUI 0662B 1.1 |
| Cortex-M4 | 3 | — | Generic User Guide DUI 0553A 1.1 |
| Cortex-M7 | 6 | in-order, 많은 명령을 dual-issue | Generic User Guide DUI 0646C 1.1, TRM DDI 0489D 1.1 |
| Cortex-M55 | 정수 4, 실수 5 | in-order, 일부 16-bit 명령만 dual-issue | SOG 102692 Issue 03 2.2, 3.1 |
| Cortex-A53 | TRM에 없음 | in-order, 대부분 dual-issue | TRM DDI 0500E 1.3 |
| Cortex-A55 | 정수 8, 실수 10 | in-order, 대부분 dual-issue | SOG EPM-128372 Issue 4.0 3.1, 3.2 |
| Cortex-A72 | SOG에 없음 | cycle당 최대 3 µop을 보내고 그 뒤는 out-of-order | SOG UAN 0016A 2.1, 4.1 |

TRM은 Technical Reference Manual, SOG는 Software Optimization Guide입니다. `—`는 그 출처가 따로 적지 않은 것입니다. Cortex-M4의 3단계는 Generic User Guide가 코어 전체를 설명한 값입니다. M4 TRM에 나오는 three stage는 FPU의 파이프라인이라 근거로 쓰지 않았습니다. µop(micro-operation)은 코어가 명령을 쪼갠 내부 작업 단위입니다.

단계 수가 많다고 클럭당 빨라지지는 않습니다. M7이 클럭당 더 많은 일을 하는 것은 6단계여서가 아니라 여러 명령을 함께 시작할 장치가 있어서입니다. M7 TRM 1.2.1은 정수 연산기 두 개, 둘을 함께 시작할 만큼 늘린 레지스터 포트, stall을 줄이는 forwarding 회로를 듭니다. A72는 분기, 정수, 실수, load, store를 맡는 실행 파이프라인이 모두 8개입니다.

속도를 가르는 것은 다음 표입니다. FIR의 안쪽 루프에 쓰는 실수 곱셈 누적만, 출처가 latency와 throughput을 함께 적은 코어에서 뽑았습니다. Cortex-M4는 규칙이 달라 다음 절에서 따로 셉니다. M7은 이 글에서 본 문서에 명령별 값이 없어 넣지 않았으니 보드에서 잽니다.

| 코어 | 명령 | 사슬 한 단계의 latency | cycle당 throughput | 합의 수 N |
|---|---|---:|---:|---:|
| Cortex-M55 | `VFMA` | 2 | 1 | 2 |
| Cortex-A55 | `FMADD` | 4 | 2 | 8 |
| Cortex-A72 | `FMADD` | 3 | 2 | 6 |

출처는 M55 SOG 3.9, A55 SOG 4.11, A72 SOG 3.10입니다. A72의 `FMADD`는 결과가 나오기까지 7 cycle이지만, 누적할 값을 늦게 받는 전용 forwarding이 있어 누적끼리는 3 cycle마다 이어집니다.

**A55와 A72의 FIR에는 N보다 적은 합으로 충분합니다.** 표의 N은 *합만 볼 때의* 상한이고, 그 전에 load가 막힙니다. 두 코어 모두 load 명령은 cycle당 하나입니다. 표본과 계수를 `LDR`로 하나씩 읽으면 탭당 2 cycle 아래로 내려가지 못하고, 이 한계에는 합 두 개로 닿습니다. 컴파일러가 `LDP`로 `float`를 두 개씩 읽게 하면 한계는 탭당 1 cycle이고, 합은 A55에서 넷, A72에서 셋이면 닿습니다.

A55에서 정수 `LDR` 바로 뒤의 `ADD`가 한 cycle 멈춘다는 것은 SOG 3.3에 있고, 모델의 `use.s`와 같은 모습입니다. FIR처럼 실수 레지스터로 읽으면 load의 latency가 3이라(4.13) 더 오래 기다립니다.

### Cortex-M4에서는 load부터 모은다

Cortex-M4 TRM(DDI 0439B) 표 3-1에서 `ADD`와 `SMLAD`(16-bit 곱 두 개를 누적하는 DSP 명령, 표 3-2)는 1 cycle입니다. 모델의 `add-chain`처럼 **정수 합은 여러 개로 나눠도 사슬에서 얻을 것이 없습니다.** 대신 load가 비쌉니다. `LDR`은 2 cycle이고, 이웃한 load와 store 사이에서만 겹칩니다. 3.3.2절의 규칙은 이렇습니다.

- 다음 명령도 `LDR`이나 `STR`이고 앞 `LDR`의 결과를 주소 계산에 쓰지 않으면, 다음 명령에서 1 cycle이 빠집니다.
- 그래서 `LDR R0,[R1]; LDR R1,[R2]`는 보통 합쳐 3 cycle, 이렇게 셋을 이으면 보통 4 cycle입니다.
- `LDR PC,[any]`는 파이프라인을 다시 채우는 3 cycle이 붙어 최소 5 cycle입니다.

포인터를 따라가는 코드에서는 이 절약이 끊깁니다.

```asm
ldr r0, [r1]        @ 2 cycles
ldr r2, [r3]        @ r0 is not an address here: 1 cycle less
ldr r4, [r2]        @ r2 comes from the previous LDR: no saving
```

이 규칙으로 배열 네 칸을 더하는 두 배치를 셉니다. 둘 다 명령은 8개입니다.

| 배치 | 계산 | cycle |
|---|---|---:|
| `LDR`, `ADD`를 네 번 되풀이 | (2 + 1) × 4 | 12 |
| `LDR` 네 개, 그다음 `ADD` 네 개 | 2 + 1 + 1 + 1 + 4 | 9 |

표의 cycle은 wait state, 곧 느린 메모리가 답할 때까지 코어가 더 기다리는 cycle이 없다고 보고 센 값입니다(3.3.1). 플래시나 외부 메모리가 느리면 더 늘어납니다.

FPU가 있는 M4의 실수 연산에는 짧은 사슬 비용이 있습니다. TRM 7.2.3의 주석에 따르면 덧셈과 곱셈은 1 cycle이지만 결과를 *바로 다음* 명령이 쓰면 1 cycle이 더 듭니다. `VADD.F32`를 한 레지스터에 이으면 하나에 2 cycle, 두 레지스터에 번갈아 쌓으면 1 cycle입니다. 둘이면 충분하고, 넷이나 여덟으로 나누면 레지스터만 씁니다. FIR에 쓰는 `VFMA.F32`는 3 cycle이고, 누적할 값을 1 cycle 늦게 읽습니다. 문서대로라면 결과를 바로 쓸 때 더 드는 1 cycle과 상쇄되어, 한 줄로 이어 써도 하나에 3 cycle이고 합을 나눠 얻을 것이 없습니다. 보드의 `CYCCNT`로 두 배치를 재서 확인합니다.

분기도 셈에 넣습니다. 표 3-1에서 뛰는 조건 분기, `BL`, `BX`는 모두 1 + P cycle이고 P는 1~3입니다. 짧은 함수를 부르고 돌아오면 분기만으로 4~8 cycle이니, 루프 안에서 부르는 함수가 짧다면 본문보다 비쌀 수 있습니다. inline이나 [LTO](/blog/embedded/performance-engineering/part1-08-profiling-overview#link-time-optimization-lto)로 호출을 없앱니다.

## C로 고쳐 쓰고 다시 재기

명령열이 아니라 C에서도 같은 결과가 나오는지 봅니다. `fir.c`에는 여섯 버전이 있습니다. `plain`은 한 탭씩 더하는 보통의 루프, `unroll4`는 네 탭을 한 번에 처리하되 합은 하나, `split2`·`split4`·`split8`은 합을 그 수만큼 나눈 것입니다. `reassoc`은 `plain`에서 두 가지를 바꿉니다. 컴파일러의 벡터화와 펼치기를 막는 `AS_WRITTEN`을 빼고, "덧셈의 순서를 바꿔도 좋다"는 허락을 줍니다.

```bash
clang -O2 -fno-slp-vectorize -Wall -o fir fir.c && ./fir
```

`-fno-slp-vectorize`는 `split4`의 네 합을 컴파일러가 벡터 하나로 묶지 못하게 합니다. 사슬의 효과만 보려는 것이고, 제품 코드에서는 끌 이유가 없습니다.

```text
         inst/tap    cycle/tap (min-max)  result
plain        6.03     3.97 (3.97-4.04)       -7.3765173
unroll4      3.00     3.95 (3.94-3.99)       -7.3765173
split2       3.00     1.98 (1.98-2.06)      -7.37650824
split4       3.00     0.99 (0.99-1.00)      -7.37652206
split8       2.75     0.51 (0.50-0.52)      -7.37651157
reassoc      0.63     0.24 (0.24-0.25)      -7.37650633
```

- **풀기만 하면 빨라지지 않습니다.** `unroll4`는 명령을 절반으로 줄였지만 사슬은 그대로라 cycle이 거의 같습니다.
- **합을 나눈 만큼 빨라집니다.** 4, 2, 1, 0.5 cycle은 latency 4를 1, 2, 4, 8로 나눈 값입니다. 여덟까지 계속 줄었으니 이 코어의 N은 8 이상입니다. 3.95처럼 4보다 조금 작은 값은 앞 호출이 끝나기 전에 다음 호출이 시작된 만큼입니다. 이 겹침은 아래의 64탭에서 더 크게 보입니다.
- **허락하면 컴파일러가 나눕니다.** `reassoc`은 벡터 명령으로 컴파일됐습니다. 벡터 명령은 레지스터 하나에 `float` 네 개를 담아 한 번에 계산합니다([2-09](/blog/embedded/performance-engineering/part2-09-simd-neon)). 이런 벡터 합이 네 개라 합 16개에 해당하고, 4 / 16 = 0.25 cycle입니다. `plain`에서 `AS_WRITTEN`만 빼고 허락은 주지 않으면, 컴파일러는 곱셈만 벡터로 묶고 덧셈은 순서대로 이어 탭당 약 3 cycle에 그쳤습니다.

탭이 8,192개인 필터는 드뭅니다. 64개로 줄이면 숫자가 달라집니다.

```bash
clang -O2 -fno-slp-vectorize -Wall -DTAPS=64 -o fir64 fir.c && ./fir64
```

```text
         inst/tap    cycle/tap (min-max)  result
plain        6.16     1.95 (1.95-2.19)     -0.247846857
unroll4      2.94     1.28 (1.28-1.32)     -0.247846857
split2       2.98     0.87 (0.86-0.87)     -0.247846872
split4       3.03     0.57 (0.57-0.58)     -0.247846752
split8       3.03     0.51 (0.51-0.51)     -0.247846872
reassoc      0.74     0.18 (0.18-0.19)     -0.247846827
```

탭 수를 64로 바꾸면 컴파일러가 횟수를 세는 명령을 다르게 만들어 탭당 명령 수도 조금 달라집니다.

`plain`은 3.97에서 1.95 cycle로 줄었습니다. 호출마다 합이 0에서 새로 시작하므로 앞 호출의 사슬과 다음 호출의 사슬은 서로 독립이고, out-of-order 코어가 이 둘을 겹쳤습니다. 합을 0이 아니라 앞 호출의 `y`에서 시작하도록 바꾸면 사슬이 다시 하나로 이어집니다.

```bash
sed '/^FIR plain/,/^}/s/float s = 0/float s = y/' fir.c > carry.c
clang -O2 -fno-slp-vectorize -Wall -DTAPS=64 -o carry carry.c && ./carry | head -2
```

```text
         inst/tap    cycle/tap (min-max)  result
plain        6.17     4.13 (4.13-4.22)      -15382.1104
```

`plain`은 4.13 cycle로 돌아갔습니다. 합이 호출 사이에 계속 쌓이므로 결과 열도 달라집니다. 탭을 128개, 256개, 512개, 1,024개로 늘리면 원래 `plain`은 2.42, 2.97, 3.50, 3.75 cycle로 4에 가까워집니다.

**이 코어에서는 사슬이 길수록 나눌 가치가 큽니다.** 짧은 필터에서 `plain`이 덜 느린 것은 out-of-order 코어가 다음 호출을 미리 시작한 덕분입니다. 명령을 순서대로 시작하는 Cortex-M4나 M7에서는 이 이득을 기대하지 말고 그 보드에서 잽니다.

## 고쳐 쓸 때의 함정

> ⚠️ 실수 덧셈의 순서가 바뀌면 결과도 바뀝니다

위 출력의 마지막 열이 버전마다 다릅니다. 실수 덧셈은 매번 반올림하므로 더하는 순서가 다르면 반올림도 달라집니다. 극단적인 예를 하나 들면 이렇습니다.

```bash
python3 -c 'a = [1e16, 1, -1e16, 1]
print(((a[0] + a[1]) + a[2]) + a[3], (a[0] + a[2]) + (a[1] + a[3]))'
```

```text
1.0 2.0
```

정확한 합은 2입니다. 한 줄로 더하면 `1e16 + 1`에서 1이 사라집니다. 나눈 쪽이 늘 더 정확한 것도 아니니, 허용 오차를 정하고 비교합니다. 시험이 결과의 비트까지 맞는지 본다면 기준값도 새로 만들어야 합니다.

컴파일러가 합을 스스로 나누지 않는 까닭이 이것입니다. `plain`은 `AS_WRITTEN`으로도 막아 두었지만, 그것을 빼도 덧셈은 한 줄로 남았습니다.

`-fassociative-math`는 순서를 바꿔도 된다는 허락이지만 혼자서는 효력이 없습니다. GCC 문서는 `-fno-signed-zeros`와 `-fno-trapping-math`가 함께 있어야 한다고 적고, Apple clang 21에서도 `-fno-signed-zeros`를 같이 줘야 합이 나뉘었습니다. `-ffast-math`는 셋을 모두 켭니다. 파일 전체에 주면 순서에 기대는 다른 계산까지 바뀝니다. clang이라면 `fir.c`처럼 `#pragma clang fp reassociate(on)`으로 그 블록에만 줍니다. 정수 덧셈에는 이 문제가 없어 [컴파일러가 스스로 나눕니다](/blog/embedded/performance-engineering/part2-02-pipeline-stall#자주-하는-실수).

> ⚠️ C 문장의 순서는 명령의 순서가 아닙니다

M4에서 load를 모으려고 C를 이렇게 고쳤다고 합시다.

```c title="m4.c"
#include <stdint.h>

uint32_t mixed(const uint32_t *p, uint32_t n) {        /* n: a multiple of 4 */
    uint32_t s = 0;
    for (; n; n -= 4, p += 4) { s += p[0]; s += p[1]; s += p[2]; s += p[3]; }
    return s;
}
uint32_t loads_first(const uint32_t *p, uint32_t n) {
    uint32_t s = 0;
    for (; n; n -= 4, p += 4) {
        uint32_t a = p[0], b = p[1], c = p[2], d = p[3];
        s += a; s += b; s += c; s += d;
    }
    return s;
}
```

```bash
arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -O2 -c m4.c
arm-none-eabi-objdump -d --no-show-raw-insn m4.o
```

GCC 14.2.1은 두 함수에 똑같은 기계어를 냈습니다. 다음은 `mixed`의 루프이고, `loads_first`는 주소만 다릅니다.

```text
   8:	ldrd	r3, ip, [r2, #-16]
   c:	add	r3, ip
   e:	ldr.w	ip, [r2, #-8]
  12:	add	r3, ip
  14:	ldr.w	ip, [r2, #-4]
  18:	subs	r1, #4
  1a:	add	r3, ip
  1c:	add	r0, r3
  1e:	add.w	r2, r2, #16
  22:	bne.n	8 <mixed+0x8>
```

load는 여전히 흩어져 있습니다. 컴파일러는 결과가 같은 한 순서를 마음대로 정합니다. 앞에서 센 9 cycle짜리 배치는 C를 고친 것만으로 얻지 못한 셈입니다. 그 9 cycle도 TRM의 규칙으로 센 값이니, 어셈블리로 옮기기 전에 두 배치를 보드에서 재서 차이가 있는지부터 봅니다. **C를 고친 뒤에는 반드시 역어셈블리를 봅니다.** 이 루프가 정말 병목이라면 그때 어셈블리로 쓰거나 CMSIS-DSP처럼 이미 다듬은 라이브러리를 씁니다.

> ⚠️ NOP으로 stall을 메우기

`ldr`과 `add` 사이에 `nop`을 넣어도 기다리는 시간은 줄지 않습니다. `nop`도 자리를 차지하는 명령입니다.

```bash
printf 'ldr x0, [x1]\nnop\nnop\nadd x2, x0, x3\n' > nop.s
python3 pipe.py nop.s
```

```text
                          1  2  3  4  5  6  7  8
ldr x0, [x1]              F  D  E  M  W
nop                          F  D  E  M  W
nop                             F  D  E  M  W
add x2, x0, x3                     F  D  E  M  W
```

`nop` 없이는 7 cycle에 끝나고, 둘을 넣으면 8 cycle입니다. 빈자리에는 어차피 해야 할 *독립 명령*을 옮겨 와야 합니다. 컴파일러의 명령 스케줄링이 하는 일입니다.

> ⚠️ 남는 원소와 레지스터를 잊기

네 개씩 처리하는 루프는 길이가 4의 배수일 때만 맞습니다. 나머지를 처리하는 짧은 루프를 뒤에 붙이거나, 길이가 배수라는 조건을 코드에서 확인합니다. 합을 늘리면 레지스터도 그만큼 씁니다. 모자라면 컴파일러가 합을 스택에 두고 매번 load와 store를 하므로, 루프 안에 `[sp, ...]`가 생겼는지 봅니다.

## 내 코드에서 사슬이 병목인지 확인하기

앞의 결과를 코어별로 모으면 처음 해 볼 일이 다릅니다.

| 내 코어와 루프 | 먼저 해 볼 일 | 근거 |
|---|---|---|
| Cortex-M4, 정수 합 | `LDR`을 모음. 합은 나누지 않음 | `ADD`와 `SMLAD`가 1 cycle |
| Cortex-M4, `VADD.F32` 합 | 합을 둘로 나눔 | 바로 다음 명령이 쓰면 1 cycle 추가 |
| in-order, 실수 곱셈 누적 | load를 모으고 합도 나눔 | 모델에서 20 → 16 cycle |
| out-of-order | 합부터 나눔 | M2 Pro에서 16 → 4 cycle |

어느 경우든 고치기 전에 정말 사슬이 병목인지 확인합니다.

1. **가장 뜨거운 루프의 역어셈블리를 봅니다.** `objdump -d`에서 뒤로 뛰는 분기와 그 목적지 사이가 루프입니다.
2. **자기 자신을 다시 읽는 레지스터를 찾습니다.** `unroll4`의 루프는 이렇게 시작합니다.

    ```text
    ldp	s1, s2, [x9, #-0x8]
    ldp	s3, s4, [x8, #-0x8]
    fmadd	s0, s1, s3, s0
    fmadd	s0, s2, s4, s0
    ```

    `s0`이 목적지이면서 입력입니다. 바퀴가 바뀌어도 이어지는 사슬입니다. `ldr x3, [x3]`처럼 주소가 이어지는 것도 사슬이고, 한 단계는 load의 latency입니다. `s1`~`s4`는 매번 새로 읽으니 사슬이 아닙니다.
3. **세 한계를 계산합니다.** 사슬 한 단계의 latency와 throughput은 그 코어의 TRM이나 SOG에서 찾습니다.
4. **합의 수만 바꿔 잽니다.** 명령 수가 거의 같은 두 버전이어야 원인을 사슬로 좁힐 수 있습니다. Cortex-M에서는 DWT의 `CYCCNT`로([1-03](/blog/embedded/performance-engineering/part1-03-measurement)), Linux에서는 `perf stat -e cycles,instructions`로 잽니다. Cortex-M4에서 load가 쓴 추가 cycle만 보려면 [2-10](/blog/embedded/performance-engineering/part2-10-pmu#cortex-m-dwt의-8-bit-카운터)의 `DWT_LSUCNT`를 씁니다. Cortex-M0+에는 `CYCCNT`가 없어 SysTick 같은 타이머로 잽니다.

    카운터를 읽는 명령도 앞뒤 명령과 함께 파이프라인에 들어갑니다. 구간이 짧으면 경계의 몇 cycle이 결과를 좌우하므로, 빈 구간을 먼저 재서 빼거나 반복을 늘립니다.
5. **결과를 읽습니다.**

| 합을 나눈 결과 | 뜻 | 다음에 할 일 |
|---|---|---|
| 명령 수는 거의 같고 나눈 만큼 cycle이 줄어듦 | 사슬이 병목이었음 | 더 안 줄 때까지, 많아도 N까지 나눔 |
| 줄다가 멈춤 | 다른 한계에 닿음 | 명령 수와 load 수를 줄임. SIMD |
| 그대로이고 in-order 코어임 | 사슬이 load 뒤에 숨어 있거나, latency가 1이거나, 이미 다른 한계에 닿음 | load를 모으고 다시 잼 |
| 그대로이고 cycle이 세 한계보다 훨씬 큼 | 캐시 miss, 느린 메모리, 분기 예측 실패, 나눗셈 같은 다른 사슬을 의심 | [2-06 캐시 miss](/blog/embedded/performance-engineering/part2-06-cache-miss) |
| 명령 수가 함께 크게 변함 | 컴파일러가 다른 코드를 냄 | 1번부터 다시 |

책상 위의 다른 칩에서 빨라졌다고 끝난 것이 아닙니다. 위 실험에서 M2 Pro는 합만 나눠도 네 배가 됐지만, 한 번에 하나씩 시작하는 in-order 모델은 꿈쩍하지 않았습니다. **마지막 측정은 제품에 들어갈 코어에서 합니다.**

## 전체 코드로 재현하기

아래 여섯 파일을 새 폴더에 저장합니다. `pipe.py`는 파이썬 3만 있으면 어디서나 돕니다. 측정 코드는 관리자 권한 없이 프로세스의 cycle과 명령 수를 알려 주는 macOS의 `proc_pid_rusage()`를 쓰므로 Apple Silicon Mac에서만 돕니다. 측정은 M2 Pro, Apple clang 21.0.0에서 했습니다. 다른 작업이 함께 돌면 값이 흔들리고, 중앙값도 대체로 5% 안쪽에서 움직입니다. 한 번의 결과로 결론을 내지 말고 몇 번 되풀이합니다.

자기 명령열을 넣으려면 `my.s`에 루프 본문을 적습니다. 마지막 두 줄은 `subs x2, x2, #1`과 `b.ne 1b`여야 합니다. `x0`과 `x1`은 `float` 네 개짜리 배열, `x4`는 64-bit 정수 16개짜리 배열을 가리키고, `x5`~`x17`과 실수 레지스터는 마음대로 써도 됩니다. `python3 pipe.py my.s`로 표를 보고, `sh bench.sh my.s`로 모델과 칩을 비교합니다.

<details>
<summary>pipe.py: 파이프라인 모델</summary>

```python title="pipe.py"
#!/usr/bin/env python3
"""Toy in-order 5-stage pipeline (F D E M W). Not a model of any real chip."""
import argparse, re, sys

# Cycles from the start of E until another instruction may start E with the result.
LATENCY = {"ldr": 2, "mul": 3, "fadd": 4, "fmul": 4, "fmadd": 4}   # others: 1
KNOWN = "ldr str add sub subs mul fadd fmul fmadd cmp nop b bl ret".split()

ap = argparse.ArgumentParser()
ap.add_argument("file")
ap.add_argument("-w", "--width", type=int, default=1, help="instructions per cycle")
ap.add_argument("--no-forward", action="store_true", help="read results only from registers")
ap.add_argument("--predict", action="store_true", help="fetch the branch target in time")
ap.add_argument("-l", "--loop", action="store_true", help="print cycles per pass only")
args = ap.parse_args()

def parse(line):
    """-> text, operation, registers read, registers written, taken branch?"""
    code, _, note = line.partition("//")
    name, _, operands = code.strip().partition(" ")
    op, _, cond = name.partition(".")
    if op not in KNOWN or re.search(r"\][,!]|\b[qv]\d", operands):
        sys.exit(f"pipe.py does not know: {code.strip()}")
    regs = [{"w": "x", "s": "d"}.get(r[0], r[0]) + r[1:]         # w1 is part of x1
            for r in re.findall(r"\b[rswxd]\d+\b", operands)]
    if op in ("b", "bl", "ret"):
        return name + " " + operands, "b", ["flags"] if cond else [], [], "not taken" not in note
    if op in ("str", "cmp", "nop"):
        return name + " " + operands, op, regs, ["flags"] if op == "cmp" else [], False
    return name + " " + operands, op, regs[1:], regs[:1] + ["flags"] * (op == "subs"), False

def simulate(prog, width):
    """-> per instruction: cycle entering F, D, E, and the last cycle in E"""
    rows, ready, fetch_from = [], {}, 1
    for i, (_, op, reads, writes, taken) in enumerate(prog):
        before = rows[-1] if rows else (1, 1, 1, 1)
        room = rows[i - width] if i >= width else (0, 0, 0, 0)   # stages hold `width`
        f = max(fetch_from, before[0], room[1])
        d = max(f + 1, before[1], room[2])
        e = max([d + 1, before[2], room[2] + 1] + [ready.get(r, 0) for r in reads])
        if op in ("ldr", "str"):                                 # one memory port
            while any(rows[j][2] == e and prog[j][1] in ("ldr", "str")
                      for j in range(max(0, i - width), i)):
                e += 1
        latency = LATENCY.get(op, 1)
        last = e if op == "ldr" else e + latency - 1             # ldr waits in M instead
        for r in writes:
            ready[r] = max(last + 3, e + latency + 1) if args.no_forward else e + latency
        if taken and not args.predict:
            fetch_from = e + 1                                   # target known after E
        rows.append((f, d, e, last))
    return rows

prog = [parse(line) for line in open(args.file) if line.split("//")[0].strip()]
if args.loop:                                                    # skip the warm-up half
    rows = simulate(prog * 200, args.width)
    print(f"{(rows[-1][2] - rows[len(rows) // 2 - 1][2]) / 100:.2f}")
else:
    rows = simulate(prog, args.width)
    end = max(row[3] for row in rows) + 2
    print(" " * 24 + "".join(f"{c:3}" for c in range(1, end + 1)))
    for (text, *_), (f, d, e, last) in zip(prog, rows):
        stage = {f: "F", d: "D", last + 1: "M", last + 2: "W"}
        stage.update({c: "E" for c in range(e, last + 1)})
        print(f"{text:24}" + "".join(f"{stage.get(c, '-') if c >= f else '':>3}"
                                     for c in range(1, last + 3)))
```

</details>

모델이 다루지 않는 것도 알고 써야 합니다. 캐시 miss와 메모리의 wait state가 없고, 명령을 가져오는 데 늘 한 cycle이 걸리며, 늦게 끝나는 `fmadd`보다 뒤 명령이 먼저 W에 도착해도 막지 않습니다. `-w 2 --predict`에서는 뛰는 분기와 그 목적지의 명령을 같은 cycle에 가져옵니다.

아는 명령은 `KNOWN`에 적은 것뿐입니다. `ldp`, 주소를 함께 바꾸는 `ldr x0, [x1], #8`, NEON 명령을 만나면 틀린 답을 내지 않고 멈춥니다. `ldp`는 `ldr` 둘로 풀어 적습니다. 알아듣는 분기는 `b`, `b.<cond>`, `bl`, `ret`이고 모두 뛰는 것으로 봅니다. 뛰지 않는 분기는 줄 끝에 `// not taken`을 적습니다. `LATENCY` 표와 `-w`를 바꾸면 다른 코어에 가까워지지만 그 코어의 cycle이 되지는 않습니다.

<details>
<summary>loops.sh, bench.sh: 명령열 만들기와 비교</summary>

```bash title="loops.sh"
# One pass of each FIR loop handles 4 taps: 8 ldr, 4 fmadd, subs, b.ne.
load() { echo "ldr s$((16 + $1)), [x0, #$((4 * $1))]"
         echo "ldr s$((20 + $1)), [x1, #$((4 * $1))]"; }
mac()  { echo "fmadd s$2, s$((16 + $1)), s$((20 + $1)), s$2"; }   # tap $1 into sum $2
end()  { echo "subs x2, x2, #1"; echo "b.ne 1b"; }

{ for k in 0 1 2 3; do load $k; mac $k 0;  done; end; } > sum1.s
{ for k in 0 1 2 3; do load $k; mac $k $k; done; end; } > sum4.s
{ for k in 0 1 2 3; do load $k; done; for k in 0 1 2 3; do mac $k 0;  done; end; } > sum1-loads.s
{ for k in 0 1 2 3; do load $k; done; for k in 0 1 2 3; do mac $k $k; done; end; } > sum4-loads.s

# Eight equal instructions: one chain, or eight that do not wait for each other.
{ for k in 1 2 3 4 5 6 7 8; do echo "add x9, x9, #1"; done; end; } > add-chain.s
{ for k in 1 2 3 4 5 6 7 8; do echo "add x$((k + 8)), x$((k + 8)), #1"; done; end; } > add-free.s
{ for k in 1 2 3 4 5 6 7 8; do echo "ldr x3, [x3]"; done; end; } > load-chain.s
{ for k in 1 2 3 4 5 6 7 8; do echo "ldr x$((k + 8)), [x4, #$((8 * k))]"; done; end; } > load-free.s
```

```bash title="bench.sh"
printf '%-12s %7s %7s   %s\n' loop 'model 1' 'model 2' 'this machine: median (min-max)'
for f in "$@"; do
  clang -O2 -Wall -DBODY="\"$f\"" -o run run.c &&
  printf '%-12s %7s %7s  %s\n' "${f%.s}" "$(python3 pipe.py -l $f)" \
    "$(python3 pipe.py -l -w 2 $f)" "$(./run)"
done
```

</details>

<details>
<summary>cycles.h, run.c: 명령열 측정</summary>

```c title="cycles.h"
#pragma once
/* Cycles and instructions of this process, macOS only. No sudo needed. */
#include <libproc.h>
#include <pthread/qos.h>
#include <stdlib.h>
#include <sys/resource.h>
#include <unistd.h>

enum { RUNS = 15 };
typedef struct { double cycles, instructions; } count_t;

static inline count_t now(void) {
    struct rusage_info_v6 r;
    proc_pid_rusage(getpid(), RUSAGE_INFO_V6, (rusage_info_t *)&r);
    return (count_t){ (double)r.ri_cycles, (double)r.ri_instructions };
}
static inline void prefer_fast_core(void) {
    pthread_set_qos_class_self_np(QOS_CLASS_USER_INTERACTIVE, 0);
}
static int by_value(const void *a, const void *b) {
    double x = *(const double *)a, y = *(const double *)b;
    return (x > y) - (x < y);
}
static inline void sort_runs(double *v) { qsort(v, RUNS, sizeof *v, by_value); }
```

```c title="run.c"
#include <stdint.h>
#include <stdio.h>
#include "cycles.h"

/* Times the loop body in BODY. The body may use x5-x17 and any SIMD register. */
enum { PASSES = 1000000, NODES = 512 };

int main(void) {
    static float h[4] = {.5f, .5f, .5f, .5f}, x[4] = {.5f, .5f, .5f, .5f};
    static uint64_t data[16];
    static void *ring[NODES];                 /* pointers in shuffled order */
    int order[NODES];
    for (int i = 0; i < NODES; i++) order[i] = i;
    for (int i = NODES - 1; i > 0; i--) {
        int j = rand() % (i + 1), t = order[i];
        order[i] = order[j];
        order[j] = t;
    }
    for (int i = 0; i < NODES; i++) ring[order[i]] = &ring[order[(i + 1) % NODES]];

    double cycles[RUNS], ipc[RUNS];
    prefer_fast_core();
    for (int r = 0; r < RUNS; r++) {
        count_t a = now();
        register float *x0 __asm__("x0") = h, *x1 __asm__("x1") = x;
        register uint64_t x2 __asm__("x2") = PASSES;
        register void *x3 __asm__("x3") = ring;
        register uint64_t *x4 __asm__("x4") = data;
        __asm__ volatile("1:\n .include \"" BODY "\""
            : "+r"(x0), "+r"(x1), "+r"(x2), "+r"(x3), "+r"(x4) :
            : "cc", "memory", "x5", "x6", "x7", "x8", "x9", "x10", "x11", "x12",
              "x13", "x14", "x15", "x16", "x17", "v0", "v1", "v2", "v3", "v4", "v5",
              "v6", "v7", "v8", "v9", "v10", "v11", "v12", "v13", "v14", "v15", "v16",
              "v17", "v18", "v19", "v20", "v21", "v22", "v23", "v24", "v25", "v26",
              "v27", "v28", "v29", "v30", "v31");
        count_t b = now();
        cycles[r] = (b.cycles - a.cycles) / PASSES;
        ipc[r] = (b.instructions - a.instructions) / (b.cycles - a.cycles);
    }
    sort_runs(cycles);
    sort_runs(ipc);
    printf("%6.2f (%.2f-%.2f)  IPC %.2f\n",
           cycles[RUNS / 2], cycles[0], cycles[RUNS - 1], ipc[RUNS / 2]);
}
```

</details>

<details>
<summary>fir.c: C로 쓴 여섯 버전</summary>

```c title="fir.c"
#include <stdio.h>
#include "cycles.h"

#ifndef TAPS
#define TAPS 8192                      /* a multiple of 8 */
#endif
enum { CALLS = 4000000 / TAPS };
static float h[TAPS], x[TAPS], y;
typedef void fir_fn(const float *h, const float *x);
#define FIR __attribute__((noinline)) static void
/* Compile the loop as written: no vectors, no extra unrolling. */
#define AS_WRITTEN _Pragma("clang loop vectorize(disable) interleave(disable) unroll(disable)")

FIR plain(const float *h, const float *x) {
    float s = 0;
    AS_WRITTEN for (int k = 0; k < TAPS; k++) s += h[k] * x[k];
    y = s;
}
FIR unroll4(const float *h, const float *x) {
    float s = 0;
    AS_WRITTEN for (int k = 0; k < TAPS; k += 4) {
        s += h[k] * x[k];         s += h[k + 1] * x[k + 1];
        s += h[k + 2] * x[k + 2]; s += h[k + 3] * x[k + 3];
    }
    y = s;
}
FIR split2(const float *h, const float *x) {
    float s0 = 0, s1 = 0;
    AS_WRITTEN for (int k = 0; k < TAPS; k += 4) {
        s0 += h[k] * x[k];         s1 += h[k + 1] * x[k + 1];
        s0 += h[k + 2] * x[k + 2]; s1 += h[k + 3] * x[k + 3];
    }
    y = s0 + s1;
}
FIR split4(const float *h, const float *x) {
    float s0 = 0, s1 = 0, s2 = 0, s3 = 0;
    AS_WRITTEN for (int k = 0; k < TAPS; k += 4) {
        s0 += h[k] * x[k];         s1 += h[k + 1] * x[k + 1];
        s2 += h[k + 2] * x[k + 2]; s3 += h[k + 3] * x[k + 3];
    }
    y = (s0 + s1) + (s2 + s3);
}
FIR split8(const float *h, const float *x) {
    float s0 = 0, s1 = 0, s2 = 0, s3 = 0, s4 = 0, s5 = 0, s6 = 0, s7 = 0;
    AS_WRITTEN for (int k = 0; k < TAPS; k += 8) {
        s0 += h[k] * x[k];         s1 += h[k + 1] * x[k + 1];
        s2 += h[k + 2] * x[k + 2]; s3 += h[k + 3] * x[k + 3];
        s4 += h[k + 4] * x[k + 4]; s5 += h[k + 5] * x[k + 5];
        s6 += h[k + 6] * x[k + 6]; s7 += h[k + 7] * x[k + 7];
    }
    y = ((s0 + s1) + (s2 + s3)) + ((s4 + s5) + (s6 + s7));
}
FIR reassoc(const float *h, const float *x) {
    float s = 0;
    for (int k = 0; k < TAPS; k++) {   /* let the compiler reorder the sum */
#pragma clang fp reassociate(on)
        s += h[k] * x[k];
    }
    y = s;
}

int main(void) {
    static const struct { const char *name; fir_fn *f; } t[] = {
        {"plain", plain}, {"unroll4", unroll4}, {"split2", split2},
        {"split4", split4}, {"split8", split8}, {"reassoc", reassoc} };
    enum { T = sizeof t / sizeof *t };
    static double cycles[T][RUNS], inst[T];
    float result[T];
    for (int k = 0; k < TAPS; k++) {
        h[k] = rand() / (float)RAND_MAX - 0.5f;
        x[k] = rand() / (float)RAND_MAX - 0.5f;
    }
    prefer_fast_core();
    for (int r = 0; r < RUNS; r++)
        for (int i = 0; i < T; i++) {
            count_t a = now();
            for (int c = 0; c < CALLS; c++) {
                t[i].f(h, x);
                __asm__ volatile("" ::: "memory");     /* keep every call */
            }
            count_t b = now();
            cycles[i][r] = (b.cycles - a.cycles) / CALLS / TAPS;
            inst[i] = (b.instructions - a.instructions) / CALLS / TAPS;
            result[i] = y;
        }
    printf("%-8s %8s %22s  %s\n", "", "inst/tap", "cycle/tap (min-max)", "result");
    for (int i = 0; i < T; i++) {
        sort_runs(cycles[i]);
        printf("%-8s %8.2f %8.2f (%.2f-%.2f)  %15.9g\n", t[i].name, inst[i],
               cycles[i][RUNS / 2], cycles[i][0], cycles[i][RUNS - 1], result[i]);
    }
}
```

</details>

## 정리

- 명령 수가 같아도 앞 결과를 기다리는 사슬이 길면 느립니다. M2 Pro에서 합 하나는 탭당 4 cycle, 넷은 1 cycle이었습니다.
- 한 바퀴의 cycle은 사슬, 연산기와 메모리 포트, 폭 가운데 가장 큰 한계보다 작아질 수 없습니다. out-of-order 코어에서는 그 한계부터 낮추고, in-order 코어에서는 명령의 순서도 함께 고칩니다.
- 합은 많아도 latency × throughput개까지만 나눕니다. 곱셈 누적만 보면 Cortex-M55가 2, A72가 6, A55가 8이고, FIR처럼 load가 먼저 막히면 더 적어도 됩니다.
- in-order 코어에서는 합을 나누는 것만으로 부족할 수 있습니다. load를 앞으로 모으는 일까지 함께 합니다. Cortex-M4의 정수 합은 나눌 필요가 없고 `LDR`을 모으는 쪽이 낫습니다.
- 실수 덧셈의 순서를 바꾸면 결과가 달라질 수 있습니다. 고친 뒤에는 역어셈블리와 결과의 오차를 함께 확인합니다.

다음 편은 **Pipeline Stall**입니다. 이 글에서 이름만 본 hazard 세 가지를 나누고, 코어 안의 카운터로 어디서 멈췄는지 찾습니다.

## 관련 항목

- [2-02: Pipeline Stall](/blog/embedded/performance-engineering/part2-02-pipeline-stall) — hazard의 종류, 이름만 겹치는 의존성, Cortex-A53의 stall 이벤트
- [2-04: Speculative Execution](/blog/embedded/performance-engineering/part2-04-speculative-execution) — out-of-order 코어가 순서를 바꾸는 방법
- [2-09: SIMD와 NEON](/blog/embedded/performance-engineering/part2-09-simd-neon) — 합을 나눈 다음 단계. 벡터 하나에 여러 값을 담기
- [Modern Embedded Recipes 2-01: Cortex-M 시리즈 비교](/blog/embedded/modern-recipes/part2-01-cortex-m-comparison) — 코어마다 있는 DSP·FPU·Helium과 컴파일러가 고르는 명령

## 참고 자료

- Cortex-M4 TRM [DDI 0439B](https://developer.arm.com/documentation/ddi0439/b/) 3.3.1 표 3-1·3-2, 3.3.2, 7.2.3; Cortex-M7 TRM [DDI 0489D](https://developer.arm.com/documentation/ddi0489/d/) 1.1, 1.2.1; Cortex-A53 TRM [DDI 0500E](https://developer.arm.com/documentation/ddi0500/e/) 1.3
- [Arm Cortex-M0 Processor Datasheet](https://arm.com/-/media/Arm%20Developer%20Community/PDF/Processor%20Datasheets/Arm_Cortex-M0_Processor_Datasheet.pdf); Devices Generic User Guide의 1.1절: Cortex-M0+ [DUI 0662B](https://developer.arm.com/documentation/dui0662/b/), Cortex-M4 [DUI 0553A](https://developer.arm.com/documentation/dui0553/a/), Cortex-M7 [DUI 0646C](https://developer.arm.com/documentation/dui0646/c/)
- Software Optimization Guide: [Cortex-M55 (102692 Issue 03)](https://documentation-service.arm.com/static/654414b13f12c06bc0f7d000) 2.2, 3.1, 3.9; [Cortex-A55 (EPM-128372 Issue 4.0)](https://documentation-service.arm.com/static/6385cb83ff39817c1136abd8) 3.1~3.3, 4.11, 4.13; [Cortex-A72 (UAN 0016A)](https://documentation-service.arm.com/static/5ed75eeeca06a95ce53f93c7) 2.1, 3.10, 3.12, 4.1
- [GCC 14.2 Optimize Options](https://gcc.gnu.org/onlinedocs/gcc-14.2.0/gcc/Optimize-Options.html) `-fassociative-math`; [Clang Language Extensions](https://clang.llvm.org/docs/LanguageExtensions.html#extensions-to-specify-floating-point-flags) `#pragma clang fp`
