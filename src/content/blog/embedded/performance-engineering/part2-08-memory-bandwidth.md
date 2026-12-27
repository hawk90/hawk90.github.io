---
title: "메모리 대역폭 분석 — STREAM·Roofline·Bus Saturation 측정"
slug: "embedded/performance-engineering/part2-08-memory-bandwidth"
date: 2026-04-24T09:07:00
description: "스레드를 여덟 개로 늘려도 1.8배밖에 빨라지지 않는 영상 필터가 메모리 대역폭에 막혔는지 세 가지 시험으로 가립니다. STREAM으로 실제 상한을 재고, 막힌 필터와 막히지 않은 필터를 비교한 뒤, 보드의 대역폭 예산까지 계산합니다."
series: "Embedded Performance Engineering"
seriesOrder: 16
tags: [memory, bandwidth, stream, roofline]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **메모리에 막힌 루프는 코어를 더해도 빨라지지 않고, 옮기는 byte를 줄여야 빨라집니다.** 막혔는지는 실제 상한을 먼저 잰 뒤, 스레드를 늘리고 배열을 줄여 보면 알 수 있습니다.

## 어떤 문제를 푸는가

카메라 영상의 잡음을 줄이는 필터가 있습니다. 픽셀마다 지금까지의 평균을 새 프레임 쪽으로 4분의 1만큼 옮깁니다.

```c
for (size_t i = 0; i < n; i++)
    avg[i] += (cur[i] - avg[i]) * 0.25f;
```

픽셀끼리 상관이 없으니 나누기 쉬운 일입니다. 그런데 스레드를 하나에서 여덟로 늘려도 **1.8배**밖에 빨라지지 않습니다. 함께 고치는 변수도 lock도 없습니다. 메모리 대역폭이 의심되지만, 의심만으로 코드를 고칠 수는 없습니다. **이 루프가 정말 대역폭에 막혔는지 어떻게 확인하고, 막혔다면 무엇을 바꿔야 할까요?**

대역폭(bandwidth)은 1초에 옮길 수 있는 byte 수입니다. 이 글의 측정은 Apple M2 Pro(macOS 27.2.1, Apple clang 21.0.0 `-O2`)에서 했습니다. 다른 작업이 함께 도는 컴퓨터여서 흔들림이 큽니다. 그래서 설정마다 스무 번 돌린 최고값을 한 번의 결과로 삼고, 그것을 아홉 번 모아 중앙값과 범위를 적습니다.

## 사양의 숫자부터 계산하기

DRAM이 낼 수 있는 이론값은 곱셈으로 나옵니다.

$$\text{이론 대역폭} = \text{초당 전송 횟수} \times \text{버스 폭(byte)} \times \text{채널 수}$$

3200 MT/s(초당 32억 번 전송)에 32-bit 버스 하나라면 `3.2 × 4 = 12.8 GB/s`입니다. 사양에 1600 MHz처럼 클록이 적혀 있으면 DDR은 한 클록에 두 번 보내므로 3200 MT/s로 바꿔 넣습니다. 이미 MT/s로 적힌 값에는 2를 곱하지 않습니다.

M2 Pro의 발표값은 200 GB/s입니다([Apple, 2023](https://www.apple.com/newsroom/2023/01/apple-unveils-m2-pro-and-m2-max-next-generation-chips-for-next-level-workflows/)). 프로그램이 이 값을 다 쓰지는 못합니다. 비교할 기준은 사양이 아니라 **같은 컴퓨터에서 잰 상한**입니다.

## 실제 상한 재기

상한은 계산을 거의 하지 않고 데이터만 옮기는 루프로 잽니다. John McCalpin의 [STREAM](https://www.cs.virginia.edu/stream/ref.html)이 쓰는 네 루프가 표준처럼 쓰입니다.

| 이름 | 하는 일 (`double`) | 원소당 byte |
|---|---|---:|
| Copy | `a[i] = b[i]` | 16 |
| Scale | `a[i] = q * b[i]` | 16 |
| Add | `a[i] = b[i] + c[i]` | 24 |
| Triad | `a[i] = b[i] + q * c[i]` | 24 |

STREAM의 규칙 두 가지를 지켜야 값이 뜻을 가집니다. 첫째, 배열 하나가 마지막 단계 캐시를 모두 합친 크기의 네 배와 원소 100만 개(`double`이면 8 MB) 가운데 큰 쪽 이상이어야 합니다. 작으면 캐시를 재게 됩니다. 이 글은 배열 하나를 256 MB로 잡았습니다. 둘째, byte는 **프로그램이 읽고 쓰라고 한 양**만 셉니다.

둘째 규칙은 값을 읽을 때 중요합니다. 캐시에 없는 곳에 쓰면 CPU가 그 line을 먼저 읽어 올 수 있습니다. 그런 칩이라면 버스를 지나는 양이 Copy는 16이 아니라 24 byte, Triad는 24가 아니라 32 byte입니다. 이 읽기를 없애는 방법은 [2-07](/blog/embedded/performance-engineering/part2-07-cache-line#덮어쓸-버퍼는-읽어-올-필요가-없습니다)에 있습니다.

같은 네 루프를 직접 써서 쟀습니다. 단위는 GB/s입니다.

| 스레드 | Copy | Scale | Add | Triad |
|---:|---:|---:|---:|---:|
| 1 | 80.8 | 86.3 | 87.1 | 86.2 |
| 2 | 134.8 | 129.4 | 127.1 | 127.0 |
| 4 | 152.1 | 153.5 | 139.0 | 135.8 |
| 8 | 158.5 | 149.3 | 143.4 | 137.1 |

2까지 크게 오르고 그 뒤로는 조금만 늘거나 제자리입니다. 가장 높았던 한 번은 스레드 넷의 Copy로 170.4 GB/s였습니다. **이 컴퓨터의 지금 상한은 135~170 GB/s쯤**으로 봅니다. 한가할 때 재면 더 높을 수 있습니다. 스레드 하나로만 재면 상한을 80~87로 잘못 알게 됩니다. 왜 하나로는 다 쓰지 못하는지는 이 측정으로 알 수 없습니다. 유력한 설명은 코어 하나가 동시에 기다릴 수 있는 요청의 수이고, 얼마나 필요한지는 [1-07](/blog/embedded/performance-engineering/part1-07-modeling)에서 계산합니다.

## 필터가 막혔는지 세 가지로 시험하기

필터는 픽셀 하나에 `avg` 읽기 4, `cur` 읽기 4, `avg` 쓰기 4로 12 byte를 옮깁니다. 비교하려고 같은 12 byte를 옮기면서 계산만 훨씬 많은 필터를 하나 더 만들었습니다. 앞의 것이 `smooth32`, 계산이 많은 것이 `heavy32`입니다. 둘 다 쓰는 자리를 방금 읽었으므로, 쓰기 전에 line을 먼저 읽어 오는 칩에서도 옮기는 양은 12 byte 그대로입니다.

### 시험 1: 스레드를 늘린다

![스레드 수에 따른 두 필터의 GB/s. smooth32는 87에서 시작해 130, 144, 157로 꺾이고, heavy32는 11, 22, 44로 비례해 늘다가 여덟 개에서 73. 잰 상한 135~170이 띠로 표시됨](/images/blog/perf-eng/diagrams/part2-08-saturation.svg)

| 스레드 | `smooth32` | `heavy32` |
|---:|---:|---:|
| 1 | 86.9 (73.1~90.2) | 11.4 (10.9~11.8) |
| 2 | 129.9 (99.6~150.9) | 22.4 (21.3~22.9) |
| 4 | 143.7 (128.6~153.8) | 43.9 (41.5~44.2) |
| 8 | 156.9 (139.6~165.3) | 73.3 (52.1~84.9) |

`heavy32`는 넷까지 거의 비례해 늘었습니다. `smooth32`는 둘부터 꺾였습니다. `heavy32`는 여덟에서 중앙값이 6.4배인데, 범위가 52~85 GB/s로 넓어 몇 배라고 못 박기 어렵습니다. 여덟 배가 안 된 까닭은 재지 않았습니다. 일을 똑같이 나누면 가장 늦은 스레드를 모두가 기다리므로, 하나라도 느린 코어나 바쁜 코어에 놓이면 이렇게 될 수 있습니다.

### 시험 2: 상한과 견준다

그림의 회색 띠가 앞에서 잰 상한입니다. `smooth32`의 157 GB/s는 이미 그 안에 들어가 더 올라갈 자리가 거의 없습니다. `heavy32`는 여덟에서 73 GB/s로 상한의 절반쯤이고, 가장 높았던 한 번도 85 GB/s로 띠에 닿지 않습니다. 여덟 배가 안 된 까닭이 무엇이든 **대역폭은 아닙니다.** 스레드 수만 보면 둘 다 "기대만큼 안 늘어남"이므로 이 비교가 필요합니다.

견줄 때는 요청한 byte가 아니라 **건드린 line의 수 × line 크기**로 셉니다. 메모리는 line째로 오가기 때문입니다. 이 필터처럼 배열을 빈틈없이 훑으면 두 값이 같습니다. 띄엄띄엄 건드리면 크게 달라집니다. 128 byte 구조체의 4 byte 필드 하나만 고치는 루프라면 요청은 읽기 4와 쓰기 4로 8 byte인데, line이 128 byte인 이 컴퓨터에서는 읽어 오고 되쓰느라 256 byte가 오갑니다. 8로 세면 상한의 몇 %로 보여, 막힌 루프를 놓칩니다.

상한에도 여유를 두고 읽습니다. 쓰기 전에 line을 읽어 오는 칩에서는 Copy의 GB/s가 실제로 오간 양보다 작게 적힙니다. 그런 칩에서는 추가로 읽을 것이 없는 `smooth32`가 Copy로 잰 "상한"을 넘을 수도 있습니다.

어느 쪽이 막을지는 계산으로도 짐작할 수 있습니다. 메모리를 오간 1 byte마다 부동소수점 연산(FLOP)을 몇 번 하는지 셉니다. `smooth32`는 픽셀마다 3번이라 `3 ÷ 12 = 0.25 FLOP/B`, `heavy32`는 51번이라 `51 ÷ 12 = 4.25 FLOP/B`입니다. 스레드 넷이 배열을 캐시에 두고 `heavy32`를 돌리면 초당 1,870억 번(187 GFLOP/s)을 계산합니다. 이것을 Copy의 152.1 GB/s로 나누면 **1.2 FLOP/B**쯤이 경계입니다. 이보다 작은 `smooth32`는 메모리가, 큰 `heavy32`는 계산이 막습니다. 메모리 상한과 계산 상한을 한 그림에 겹쳐 이렇게 읽는 방법이 **roofline**이고, 그리는 법은 [1-07](/blog/embedded/performance-engineering/part1-07-modeling#메모리를-기다리는지-계산합니다-roofline)에 있습니다.

### 시험 3: 배열을 캐시에 들어가게 줄인다

스레드 넷으로 같은 양의 일을 하되 배열만 작게 했습니다. 작은 배열은 여러 번 되풀이합니다.

| 배열 하나 | `smooth32` GB/s | `heavy32` GB/s |
|---:|---:|---:|
| 256 KB | 645.3 (525.7~673.3) | 44.0 (40.6~44.5) |
| 4 MB | 387.2 (322.6~410.0) | 43.5 (39.1~45.2) |
| 32 MB | 159.8 (141.1~169.9) | 43.5 (37.8~44.2) |
| 256 MB | 143.7 (128.6~153.8) | 43.9 (41.5~44.2) |

DRAM에 가지 않게 하자 `smooth32`는 네 배 넘게 빨라졌습니다. 코어는 그만큼 계산할 힘이 있었는데 데이터를 기다린 것입니다. `heavy32`는 배열이 어디에 있든 같습니다.

세 시험을 모으면 원인이 갈립니다.

| 원인 | 스레드를 늘리면 | 오간 byte(line으로 셈)를 상한과 견주면 | 배열을 줄이면 |
|---|---|---|---|
| **대역폭** | 곧 멈춤 | 가까움 | 빨라짐 |
| 계산 | 늘어남 | 멂 | 그대로 |
| 메모리 지연 시간 (포인터 따라가기) | 늘어남 | 멂 | 빨라짐 |
| 함께 고치는 변수나 lock | 멈추거나 느려짐 | 멂 | 거의 그대로 |

아래 두 줄은 여기서 재지 않았습니다. 지연 시간은 1-07의 Little의 법칙, 공유는 [4-01](/blog/embedded/performance-engineering/part4-01-concurrency-basics)에서 나옵니다. 시험 하나만으로는 두 원인이 겹치니 둘 이상을 함께 봅니다.

## 막혔다면 byte를 줄인다

`smooth32`에 코어를 더하거나 SIMD를 손으로 짜도 소용없습니다. 픽셀 하나에 옮기는 byte를 줄입니다. 카메라 픽셀이 8-bit라면 `float` 대신 소수부 6-bit를 둔 `int16_t`로 충분합니다.

```c
int16_t *avg, *cur;                       /* pixel value * 64 */
for (size_t i = 0; i < n; i++)
    avg[i] += (int16_t)(cur[i] - avg[i]) >> 2;
```

픽셀당 12 byte가 6 byte가 됩니다. 카메라가 준 8-bit 픽셀을 `cur`로 바꾸는 반복문을 따로 돌리면 읽기 1과 쓰기 2, 3 byte가 다시 더해집니다. 이 루프 안에서 8-bit 값을 바로 읽어 64를 곱하면 픽셀당 5 byte입니다. 두 값은 계산한 것이고 재지는 않았습니다.

| 스레드 | `float`: GB/s | `int16_t`: GB/s | `float`: 초당 픽셀 | `int16_t`: 초당 픽셀 |
|---:|---:|---:|---:|---:|
| 1 | 86.9 | 87.3 | 72억 | 146억 |
| 4 | 143.7 | 143.7 | 120억 | 239억 |
| 8 | 156.9 | 154.9 | 131억 | 258억 |

**GB/s는 그대로인데 처리한 픽셀은 두 배입니다.** GB/s만 보면 좋아졌는지 알 수 없습니다. 고치기 전후는 초당 픽셀처럼 일의 양으로 비교합니다. 이 결과를 대역폭에 막혔다는 증거로 쓰지는 않습니다. 벡터 명령은 16-bit 값을 한 번에 두 배 처리하므로, 계산에 막힌 루프도 자료형을 줄이면 비슷한 모양이 나옵니다. 원인은 앞의 세 시험으로 가립니다.

정밀도는 확인하고 바꿉니다. 200을 100프레임, 0을 100프레임 넣으며 두 방식을 나란히 돌립니다.

```c title="fixed.c"
#include <math.h>
#include <stdint.h>
#include <stdio.h>
int main(void)
{
    float f = 0, worst = 0;
    int16_t q = 0;                        /* pixel value * 64 */
    for (int frame = 0; frame < 200; frame++) {
        int pixel = frame < 100 ? 200 : 0;
        f += (pixel - f) * 0.25f;
        q += (int16_t)(pixel * 64 - q) >> 2;
        worst = fmaxf(worst, fabsf(f - q / 64.0f));
        if (frame == 99) printf("after 100 frames of 200: float %.3f  fixed %.3f\n", f, q / 64.0f);
    }
    printf("largest difference %.3f\n", worst);
}
```

```text
after 100 frames of 200: float 200.000  fixed 199.953
largest difference 0.047
```

차이는 최대 0.05 픽셀값입니다. 버린 소수부 때문에 `int16_t`는 목표보다 최대 3/64만큼 모자란 곳에서 멈춥니다. 필터를 여러 번 이어 쓰면 이런 오차가 쌓입니다.

다른 방법도 모두 byte를 줄이는 방향입니다.

| 상황 | 방법 | 자세히 |
|---|---|---|
| 필터를 여러 개 이어 돌림 | 캐시에 들어가는 조각마다 모두 처리 | [1-07](/blog/embedded/performance-engineering/part1-07-modeling) |
| 구조체에서 한두 필드만 씀 | 그 필드만 따로 모음 | [2-07](/blog/embedded/performance-engineering/part2-07-cache-line) |
| 전부 덮어쓰는 버퍼 | 먼저 읽어 오는 일을 없앰 | [2-07](/blog/embedded/performance-engineering/part2-07-cache-line#덮어쓸-버퍼는-읽어-올-필요가-없습니다) |

DMA는 이 목록에 없습니다. CPU를 쉬게 해 주지만 같은 byte가 같은 메모리를 지나갑니다. 언제 이득인지는 [3-04](/blog/embedded/performance-engineering/part3-04-dma-vs-cpu)에서 다룹니다.

## 보드의 예산으로 계산하기

개발 전에 되는 일인지 볼 때도 같은 셈을 씁니다. FHD(1920×1080) 카메라 네 대를 60 fps로 받아 이 필터를 돌린다고 합시다.

$$1920 \times 1080 \times 60 \times 4 \approx 4.98\text{억 픽셀/s}$$

| 자료형 | 필요한 대역폭 (계산값) | 이론값 12.8 GB/s 대비 |
|---|---:|---:|
| `float`, 12 byte | 5.97 GB/s | 47% |
| `int16_t`, 6 byte | 2.99 GB/s | 23% |

이 표는 **필터만** 센 것입니다. 카메라가 프레임을 메모리에 쓰는 양과 8-bit를 바꾸는 양은 빠져 있습니다. 8-bit 픽셀이라면 카메라의 쓰기로 0.50 GB/s, 변환 반복문을 따로 두면 1.49 GB/s가 더해집니다(계산값). 필터 하나가 이론값의 절반을 쓴다면 이미 위험합니다. 실제 상한은 이론값보다 낮고, 화면 출력과 다른 코어도 같은 메모리를 나눠 씁니다. 그래서 보드가 오면 `bw`로 상한부터 재고, 다른 장치를 모두 켠 채 한 번 더 잽니다. 남이 끼어들 때 얼마나 늦어지는지는 [3-02](/blog/embedded/performance-engineering/part3-02-bus-contention)에서 봅니다.

대역폭이 모자란데 데이터가 작다면 DRAM 밖에 두는 길도 있습니다. Cortex-M7의 TCM처럼 코어에 붙은 메모리는 [3-01](/blog/embedded/performance-engineering/part3-01-bus-architecture)에 있습니다. CPU 소켓이 여럿인 서버는 소켓마다 가까운 메모리가 따로 있습니다. 이런 구조를 NUMA(Non-Uniform Memory Access)라고 하고, `numactl --cpunodebind=0 --membind=0 ./bw ...`처럼 CPU와 메모리를 같은 쪽에 묶고 재야 그쪽의 상한이 나옵니다. 묶지 않으면 결과를 잘못 읽기 쉽습니다. `bw.c`는 main 스레드가 배열을 모두 초기화하는데, Linux는 보통 메모리를 처음 건드린 쪽에 둡니다. 배열이 한쪽에 몰려 그쪽 메모리만 막힐 수 있고, 이때는 byte를 줄이기 전에 스레드마다 자기 몫을 초기화해 나눠 두는 것이 먼저입니다.

## 자주 하는 실수

> ⚠️ `cache-misses`로 대역폭을 계산함

miss 수에 line 크기를 곱해도 DRAM을 지난 양이 되지 않습니다. 하드웨어가 미리 가져온 line이나 되쓰기는 이 수에 들지 않을 수 있습니다. Cortex-A53의 `BUS_ACCESS`도 접근 *횟수*라 한 번의 폭을 모르면 byte로 바꿀 수 없습니다. Arm의 CMN(Coherent Mesh Network) 같은 interconnect가 있는 칩이라면 Linux가 [별도의 PMU](https://github.com/torvalds/linux/blob/v6.12/Documentation/admin-guide/perf/arm-cmn.rst)로 메모리 쪽 양을 셉니다. 없다면 이 글처럼 옮긴 byte를 시간으로 나눕니다.

> ⚠️ STREAM 값을 다른 셈법의 값과 견줌

STREAM은 요청한 byte만 셉니다. 하드웨어 카운터는 먼저 읽어 온 line까지 셀 수 있어 같은 루프에서 더 큰 값이 나옵니다. 비교하기 전에 무엇을 센 값인지 맞춥니다.

> ⚠️ 메모리 용량을 늘리면 빨라진다고 봄

대역폭은 전송 속도, 버스 폭, 채널 수로 정해집니다. 모듈을 더해 채널이 늘면 빨라지지만, 용량만 커지면 그대로입니다.

## 정리

1. 이론값을 계산하고, 데이터만 옮기는 루프로 **실제 상한**을 잽니다. 배열은 캐시보다 훨씬 크게, 스레드는 1부터 늘려 봅니다.
2. 내 루프가 원소마다 건드리는 line을 세어 GB/s로 바꾸고 상한과 견줍니다. 빈틈없이 훑는 루프라면 읽고 쓰는 byte를 그대로 세면 됩니다.
3. 배열을 캐시에 들어가게 줄여 봅니다. 빨라지고 2번이 상한에 가까우면 대역폭입니다.
4. 대역폭이면 자료형, 필드, 훑는 횟수를 줄입니다. 코어나 SIMD는 그다음입니다.
5. 고친 결과는 GB/s가 아니라 처리한 일의 양으로 봅니다.

다음 편은 **SIMD와 NEON**입니다. 데이터가 제때 도착할 때 계산을 몇 배까지 올릴 수 있는지 다룹니다.

## 직접 돌려 보기

인자는 루프 이름, 스레드 수, 배열 하나의 KB입니다. Linux의 GCC에서는 `-O2` 대신 `-O3`로 빌드해 벡터 명령을 쓰게 합니다. Linux에서는 돌려 보지 않았습니다.

```bash
cc -std=gnu11 -O2 -pthread bw.c -o bw
./bw copy 4 262144                        # the ceiling
./bw smooth32 4 262144                    # the filter, in DRAM
./bw smooth32 4 256                       # the filter, in the cache
./bw smooth16 4 262144                    # half the bytes per pixel
sh sweep.sh                               # everything, nine times: about 90 seconds
```

<details>
<summary>bw.c: 네 루프와 세 필터의 대역폭 재기</summary>

```c title="bw.c"
#include <pthread.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#ifdef __APPLE__
#include <pthread/qos.h>
#endif

#define KERNEL(name) __attribute__((noinline)) static void name(void *pa, void *pb, void *pc, size_t n)

/* Ceiling tests. The bytes per element are the ones the program asks for. */
KERNEL(copy)  { double *a = pa, *b = pb; (void)pc; for (size_t i = 0; i < n; i++) a[i] = b[i]; }
KERNEL(scale) { double *a = pa, *b = pb; (void)pc; for (size_t i = 0; i < n; i++) a[i] = 3.0 * b[i]; }
KERNEL(add)   { double *a = pa, *b = pb, *c = pc; for (size_t i = 0; i < n; i++) a[i] = b[i] + c[i]; }
KERNEL(triad) { double *a = pa, *b = pb, *c = pc; for (size_t i = 0; i < n; i++) a[i] = b[i] + 3.0 * c[i]; }

/* The filter in question: move the average a quarter of the way to the new frame. */
KERNEL(smooth32) { float *avg = pa, *cur = pb; (void)pc;
    for (size_t i = 0; i < n; i++) avg[i] += (cur[i] - avg[i]) * 0.25f; }
KERNEL(smooth16) { int16_t *avg = pa, *cur = pb; (void)pc;
    for (size_t i = 0; i < n; i++) avg[i] += (int16_t)(cur[i] - avg[i]) >> 2; }
/* The same traffic with much more arithmetic for each pixel. */
KERNEL(heavy32) { float *avg = pa, *cur = pb; (void)pc;
    for (size_t i = 0; i < n; i++) {
        float d = cur[i] - avg[i], w = 0.25f;
        for (int k = 0; k < 24; k++) w = w * d + 0.125f;
        avg[i] += d * w;
    } }

static const struct { const char *name; void (*run)(void *, void *, void *, size_t); int size, bytes; } table[] = {
    { "copy", copy, 8, 16 }, { "scale", scale, 8, 16 }, { "add", add, 8, 24 }, { "triad", triad, 8, 24 },
    { "smooth32", smooth32, 4, 12 }, { "smooth16", smooth16, 2, 6 }, { "heavy32", heavy32, 4, 12 },
};
static int k, repeat;
static char *mem[3];
static size_t per_thread;                 /* elements */

static void *worker(void *arg)
{
#ifdef __APPLE__
    pthread_set_qos_class_self_np(QOS_CLASS_USER_INTERACTIVE, 0);   /* ask for fast cores */
#endif
    size_t at = (size_t)(uintptr_t)arg * per_thread * table[k].size;
    for (int r = 0; r < repeat; r++) table[k].run(mem[0] + at, mem[1] + at, mem[2] + at, per_thread);
    return NULL;
}
static double now(void)
{
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return t.tv_sec + t.tv_nsec * 1e-9;
}
int main(int argc, char **argv)           /* bw KERNEL THREADS KB_PER_ARRAY */
{
    if (argc != 4) return 2;
    while (strcmp(argv[1], table[k].name)) if (++k == sizeof table / sizeof table[0]) return 2;
    int threads = atoi(argv[2]);
    size_t bytes = strtoul(argv[3], NULL, 0) * 1024;
    per_thread = bytes / table[k].size / threads;
    repeat = bytes < (64u << 20) ? (int)((64u << 20) / bytes) : 1;
    for (int m = 0; m < 3; m++) { mem[m] = aligned_alloc(16384, bytes); memset(mem[m], 1, bytes); }

    double best = 1e9;
    for (int run = 0; run < 20; run++) {
        pthread_t th[64];
        double start = now();
        for (int t = 0; t < threads; t++) pthread_create(&th[t], NULL, worker, (void *)(uintptr_t)t);
        for (int t = 0; t < threads; t++) pthread_join(th[t], NULL);
        double took = now() - start;
        if (run && took < best) best = took;                /* the first run is a warm-up */
    }
    double elements = (double)per_thread * threads * repeat;
    printf("%-8s threads %d  %7s KB  %7.1f GB/s  %6.2f Gelements/s\n", argv[1], threads, argv[3],
           elements * table[k].bytes / best / 1e9, elements / best / 1e9);
}
```

</details>

<details>
<summary>sweep.sh: 모든 설정을 아홉 번씩 재고 중앙값 내기</summary>

```bash title="sweep.sh"
# nine rounds, every setting once per round; prints the middle and the range of GB/s
for round in 1 2 3 4 5 6 7 8 9; do
  for kernel in copy scale add triad smooth32 smooth16 heavy32; do
    for threads in 1 2 4 8; do ./bw $kernel $threads 262144; done
  done
  for kernel in smooth32 heavy32; do
    for kb in 256 4096 32768; do ./bw $kernel 4 $kb; done
  done
done > sweep.txt
sort -k1,1 -k4,4n -k3,3n -k6,6n sweep.txt | awk '
  { v[++n] = $6; e[n] = $8 }
  n == 9 { printf "%-8s %7s KB threads %d  %6.1f (%.1f to %.1f) GB/s  %6.2f Gelements/s\n",
                  $1, $4, $3, v[5], v[1], v[9], e[5]; n = 0 }'
```

</details>

`fixed.c`는 `cc -std=gnu11 -O2 fixed.c -o fixed -lm && ./fixed`로 돌립니다.

재는 동안 1분 load average는 4.7~7.9였습니다. macOS는 스레드를 특정 코어에 묶는 방법을 주지 않아 빠른 코어를 써 달라고 요청만 했습니다. 메모리는 배열 세 개로 768 MB를 씁니다. 작은 보드에서는 KB를 줄이되 앞의 크기 규칙은 지킵니다.

## 관련 항목

- [1-07: 성능 모델링](/blog/embedded/performance-engineering/part1-07-modeling) — 여기서 잰 상한으로 최적화의 최대 이득을 미리 계산하는 roofline
- [2-07: Cache Line 최적화](/blog/embedded/performance-engineering/part2-07-cache-line) — 옮기는 line 수를 세고 줄이는 방법
- [2-09: SIMD·NEON 활용](/blog/embedded/performance-engineering/part2-09-simd-neon) — 다음 편. 계산이 한계일 때 하는 일
- [HBM 5장: 메모리 대역폭 병목](/blog/embedded/hardware/hbm/chapter05-bandwidth-bottleneck) — GPU에서 같은 판단을 하는 예

## 참고 자료

- [STREAM: Sustainable Memory Bandwidth in High Performance Computers](https://www.cs.virginia.edu/stream/ref.html): byte를 세는 규칙과 배열 크기
- [Apple Newsroom, M2 Pro and M2 Max (2023-01-17)](https://www.apple.com/newsroom/2023/01/apple-unveils-m2-pro-and-m2-max-next-generation-chips-for-next-level-workflows/): 200 GB/s
- Cortex-A53 MPCore Technical Reference Manual (DDI 0500E) 12.9 표 12-28: `BUS_ACCESS`
- [Linux v6.12 `arm-cmn.rst`](https://github.com/torvalds/linux/blob/v6.12/Documentation/admin-guide/perf/arm-cmn.rst): interconnect의 PMU
