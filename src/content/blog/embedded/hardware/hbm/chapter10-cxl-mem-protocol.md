---
title: "CXL.mem 프로토콜 분해 — 214 ns가 걸리는 카드에서 어떻게 24 GB/s를 읽을까"
slug: "embedded/hardware/hbm/chapter10-cxl-mem-protocol"
date: 2026-06-15T09:02:00
description: "CXL 메모리에서 캐시 라인 하나를 읽는 경로를 따라가고, 필요한 동시 요청 수와 카드별 주소 분포를 계산해 링크가 비어 있는데도 느린 이유를 찾습니다."
series: "HBM·GDDR 심화"
seriesOrder: 10
tags: [cxl, cxl-mem, hdm-decoder, cache-coherency]
draft: false
topics: ["embedded", "embedded/hardware"]
---

## 한 줄 요약

> **64 B를 읽고 매번 214 ns를 기다리면 0.30 GB/s가 나옵니다.** 같은 카드에서 24 GB/s를 읽으려면 앞서 보낸 요청의 답이 오기 전에 다음 요청을 보내야 합니다.

## 한 번에 한 줄씩 읽어 보면

[Ch 9](/blog/embedded/hardware/hbm/chapter09-cxl-mem)에서 서버에 메모리를 더했을 때 어떤 데이터가 CXL 카드에 놓이는지 봤습니다. 그때 쓴 [Melody 논문의 표 1](https://people.cs.vt.edu/huaicheng/p/asplos25-melody.pdf#page=3)에는 CXL-A 카드의 읽기 지연 시간이 214 ns, 대역폭이 24 GB/s로 나옵니다.

수치 두 개를 나란히 놓으면 이상해 보입니다. CPU가 캐시 라인 하나를 가져올 때마다 214 ns씩 기다린다면 1초에 약 467만 줄을 읽습니다. 한 줄이 64 B이므로 전부 합쳐도 0.30 GB/s입니다. 표의 24 GB/s와 80배나 차이가 납니다. 이 글에서 대역폭은 1 GB/s를 초당 10억 바이트로 셉니다.

차이는 **다음 주소를 언제 아느냐**에 있습니다. 연결 리스트에서는 지금 읽는 노드 안에 다음 주소가 있습니다. 반면 배열에서는 첫 값이 돌아오기 전에도 그다음 주소를 압니다. 메모리가 첫 요청을 처리하는 동안 다른 요청도 보낼 수 있습니다.

## 캐시 라인 하나가 돌아오는 길

CPU가 요구한 데이터를 캐시에서 찾으면 그 읽기를 위해 카드까지 갈 일이 없습니다. 캐시에서 찾지 못했고 주소가 카드에 배정되어 있다고 하겠습니다. 호스트의 HDM(Host-managed Device Memory) 디코더가 주소에 따라 요청을 보낼 포트를 고릅니다. 카드의 컨트롤러는 메모리에서 데이터를 꺼내 응답으로 돌려줍니다.

![직결 경로에서는 호스트와 카드가 요청과 응답을 주고받습니다. 중간에 스위치가 있으면 읽기 요청이 갈 때 한 번, 64 B 데이터 응답이 올 때 한 번 스위치를 지납니다.](/images/blog/hardware/hbm/diagrams/ch10-cxl-roundtrip.svg)

위쪽부터 따라가면 읽기 요청과 64 B 응답이 서로 반대 방향으로 움직입니다. 아래쪽도 왕복은 한 번입니다. 다만 같은 스위치를 갈 때와 올 때 각각 통과합니다. 두 경로의 지연 차이를 구하려면 스위치에서 기다린 시간까지 알아야 합니다. 스위치를 거친 공개 측정값은 220.5 ns에서 658 ns까지 갈립니다. 출처와 조건은 [CXL.mem 지연·대역폭 실측](/blog/embedded/performance-engineering/part3-12-cxl-mem-latency#공개된-측정값을-한자리에-놓기)에 있습니다.

### 214 ns는 어디에서 쓰일까

214 ns를 구간별로 나눈 값은 Melody 논문에 없습니다. 대신 Intel Xeon 6에서 직결 경로를 버스 분석기로 나눠 잰 [Octopus 논문](https://arxiv.org/abs/2501.09020v3) 2절의 값이 있습니다. 서버와 카드가 다르므로 214 ns에 그대로 맞춰 넣을 수는 없지만, 어느 구간이 큰지는 볼 수 있습니다.

| 구간 | 걸린 시간 |
| --- | ---: |
| CPU 내부 | 75~170 ns |
| 포트와 선로 | 65 ns |
| 장치 내부 | 25 ns |
| DRAM | 35~40 ns |

합하면 200~300 ns입니다. 이 측정에서 가장 길고 가장 크게 흔들린 곳은 카드가 아니라 CPU 내부였습니다. 그렇다고 모든 카드의 장치 내부가 25 ns라는 뜻은 아닙니다. 카드끼리 비교하면 컨트롤러에 따라 큰 차이가 나며, 그 예는 아래에서 봅니다. 이 값의 원문과 측정 조건은 [구간별 측정](/blog/embedded/performance-engineering/part3-12-cxl-mem-latency#측정으로-나눈-구간)에서 확인할 수 있습니다.

### 레인을 두 배로 늘리면 얼마나 줄어들까

한 방향의 원시 전송률을 PCIe 5.0 기준으로 계산해 보겠습니다. 레인 하나가 초당 320억 번씩 한 비트를 전송하므로 8개를 쓰면 32 GB/s입니다. 아래 표는 인코딩, 헤더와 제어 정보까지 모두 뺀 이상적인 계산입니다.

| 링크 | 한 방향 원시 전송률 | 64 B의 데이터 비트를 선로에 싣는 시간 |
| --- | ---: | ---: |
| 32 GT/s × 8레인 | 32 GB/s | 64 ÷ 32 = 2 ns |
| 32 GT/s × 16레인 | 64 GB/s | 64 ÷ 64 = 1 ns |

레인을 두 배로 늘리면 **응답 데이터의 직렬화 시간**이 1 ns 줄어듭니다. 214 ns에는 호스트에서 주소를 처리하는 시간, 링크 양쪽에서 메시지를 처리하는 시간, 카드에서 기다리고 메모리를 읽는 시간도 들어갑니다. 표만으로 16레인 카드의 지연을 107 ns로 예측할 수 없는 이유입니다. 같은 Melody 표에서 16레인 카드 CXL-D의 대역폭은 52 GB/s로 CXL-A의 두 배가 넘지만 지연 시간은 239 ns로 오히려 깁니다. 메모리와 서버도 다르므로 레인 수만의 효과는 아닙니다. 반대로 요청이 몰려 링크에서 줄을 섰다면 전송이 빨라지면서 대기 시간도 줄 수 있습니다.

카드 자체의 차이도 큽니다. [Sun 등의 MICRO 2023 논문 그림 3](https://tianyin.github.io/pub/cxl-mem.pdf#page=4)은 Xeon 6430 두 개와 Linux 6.2를 쓴 서버에서 세 카드를 비교했습니다. **원격 소켓의 DDR5**를 기준으로 읽기 지연 시간이 각각 1.35배, 약 2배, 약 3배였습니다. 같은 DDR4를 쓴 두 카드 사이에서도 더 빠른 DDR4-3200을 단 CXL-C가 DDR4-2400을 단 CXL-B보다 67% 길었습니다. 논문은 컨트롤러 설계를 주요 원인으로 꼽습니다. 여기서 CXL-A·B·C는 이 논문이 붙인 이름입니다. 앞의 Melody 논문과 카드 이름만 같으므로 두 논문의 값을 같은 장치의 결과로 합칠 수 없습니다.

### 왕복 횟수로 읽기와 쓰기를 비교할 수 있을까

[CXL 해설 논문](https://arxiv.org/abs/2306.11227)의 3.5절과 6.3절은 메모리 확장 카드(Type 3)를 읽고 쓸 때 오가는 메시지를 설명합니다. 읽기와 쓰기 모두 왕복은 한 번이지만 데이터를 보내는 방향이 반대입니다. 그래서 왕복 횟수가 같다는 것만으로 걸리는 시간도 같다고 볼 수 없습니다.

| 동작 | 호스트에서 카드로 | 카드에서 호스트로 |
| --- | --- | --- |
| 읽기 | `MemRd` | `MemData`와 데이터 |
| 한 줄 쓰기 | `MemWr`와 데이터 | 완료 응답 `Cmp` |

논문은 `MemWr`를 `MemWrite`라고 적는데 같은 메시지입니다. 표는 메시지 하나의 왕복이며 프로그램의 쓰기 한 번과 같지는 않습니다. 고칠 줄이 캐시에 없으면 CPU는 보통의 쓰기에서도 그 줄을 먼저 `MemRd`로 읽어 옵니다. 고친 줄은 나중에 캐시에서 밀려날 때 `MemWr`로 나갑니다. [Melody 논문 2절](https://people.cs.vt.edu/huaicheng/p/asplos25-melody.pdf#page=3)이 이 순서를 설명합니다. 그래서 쓰기만 하는 프로그램도 링크에서는 읽기와 쓰기를 함께 만듭니다. 이미 캐시에 있는 줄을 여러 번 고칠 때는 매번 카드까지 가지 않고 나중에 한꺼번에 내보낼 수 있습니다. 카드의 완료 응답을 받은 시각과 CPU가 쓰기 명령을 마친 시각도 구별해야 합니다.

가속기가 자기 메모리도 쓰는 Type 2에는 질문이 하나 더 생깁니다. 호스트와 가속기가 같은 주소에서 서로 다른 값을 읽지 않게 맞추는 일을 일관성(coherency) 유지라고 합니다. [Synopsys의 CXL 해설](https://www.synopsys.com/articles/compute-express-link-standard.html)에 따르면 Host Bias에서는 가속기가 자기 메모리를 읽을 때도 호스트에 요청합니다. Device Bias에서는 가속기가 직접 읽습니다. 호스트도 접근할 수 있지만 성능이 떨어집니다. 둘 중 하나를 고르지 않으면 Host Bias로 동작하고, 상태는 4 KB 페이지 단위로 바꿀 수 있습니다. 앞서 본 Type 3 카드의 읽기에는 이 전환을 더하지 않습니다. 언제 바꾸는 편이 이득인지는 [CXL 일관성 모델](/blog/embedded/hardware/cxl/chapter03-coherency-model)에서 메시지 수를 세어 비교합니다.

## 동시에 몇 줄을 요청해야 할까

24 GB/s를 내려면 1 ns에 평균 24 B가 돌아와야 합니다. 한 요청의 응답을 기다리는 214 ns 동안에는 24 × 214 = 5136 B가 돌아와야 합니다. 요청마다 64 B를 받는다면 그동안 평균 80.25개가 처리 중이어야 합니다.

> 평균 미완료 요청 수 = 초당 완료하는 요청 수 × 평균 응답 시간

이 관계를 리틀의 법칙(Little’s law)이라고 합니다. 정상 상태에서 같은 구간에 들어오고 나간 요청을 셉니다. 소수점이 붙는 이유는 시간 평균이기 때문입니다. 예컨대 4분의 3 동안 80개, 나머지 동안 81개를 유지하면 평균이 80.25개입니다.

| 목표 읽기 대역폭 | 가정한 평균 응답 시간 | 평균 미완료 요청 수 | 동시에 기다릴 수 있어야 하는 최소 요청 수 |
| --- | ---: | ---: | ---: |
| 24 GB/s | 214 ns | 80.25개 | 81개 |
| 24 GB/s | 320 ns | 120개 | 120개 |
| 52 GB/s | 239 ns | 194.19개 | 195개 |

첫 줄은 두 수치를 **동시에 달성한다고 가정한 계산**입니다. 논문 표의 214 ns만으로는 24 GB/s를 읽는 동안에도 한 요청이 214 ns 만에 끝난다고 볼 수 없습니다. 실제로 Melody 논문 3.2절의 그림 3에서는 트래픽이 늘수록 응답을 더 오래 기다리는 장치가 보입니다. 두 번째 줄처럼 부하를 걸었을 때 320 ns가 걸린다고 가정하면 81개를 계속 유지해도 81 × 64 ÷ 320 = 16.2 GB/s에 그칩니다. 세 번째 줄은 앞서 본 16레인 카드 CXL-D의 값입니다. 대역폭이 두 배가 넘으므로 기다리는 요청도 두 배 넘게 필요합니다.

그렇다면 링크의 크레디트(credit)를 81개로 맞추면 될까요? 크레디트는 수신 측 버퍼가 메시지를 더 받아도 된다는 표시입니다. 앞의 해설 논문에 따르면 크레디트는 링크 계층이 관리합니다. 즉 링크 한 구간의 버퍼에 대한 값입니다. 표에서 센 것은 CPU 쪽에서 요청해 아직 응답이 돌아오지 않은 **전체 경로의 읽기**입니다. 특정 포트의 버퍼 수를 이 값으로 정할 수는 없습니다. 스레드 81개가 필요하다는 뜻도 아닙니다. 배열을 차례로 읽는 스레드는 앞의 답을 기다리지 않고 다음 줄을 요청할 수 있어서, 스레드 하나가 여러 요청을 맡습니다. 반대로 연결 리스트 한 줄기만 따라가는 스레드는 한 번에 하나만 기다립니다.

그래서 요청 수는 조금씩 늘려 가며 잽니다. 처음에는 늘린 만큼 대역폭이 오릅니다. 링크나 카드가 한계에 가까워지면 대역폭은 거의 그대로이고 새 요청이 줄을 서는 시간만 길어집니다. Melody 논문의 CXL 카드에서는 대역폭을 50~86% 썼을 때 이미 평균 지연이 60 ns 이상 늘었습니다. 다만 16레인인 CXL-D는 한계 근처까지 지연이 안정적이었습니다. 같은 시험에서 CPU 소켓에 달린 DDR은 90~95%를 써도 지연이 안정적이었습니다. 대역폭이 더 오르지 않는 지점을 넘겨 요청을 늘릴 이유는 없습니다.

## 주소를 따라 읽기와 차례로 읽기

두 경우를 C로 나란히 놓으면 다음 주소를 계산하는 줄이 다릅니다. `chase_index()`에서는 `ring[idx]`를 읽어야 다음 `idx`를 얻습니다. `stream_sum()`에서는 `buf[i]`의 값과 관계없이 다음 원소가 있으면 그 주소는 `&buf[i + 1]`입니다. 합계에 앞의 값이 필요하더라도 다음 읽기는 미리 시작할 수 있습니다.

```c title="cxl-access-shapes.c"
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
bool chase_index(const size_t *ring, size_t n, size_t steps, size_t *out) {
    if (!ring || !out || n == 0) return false;
    size_t idx = 0;
    for (size_t i = 0; i < steps; ++i) {
        size_t next = ring[idx];
        if (next >= n) return false;
        idx = next;
    }
    *out = idx;
    return true;
}
bool stream_sum(const uint64_t *buf, size_t n, uint64_t *out) {
    if (!out || (!buf && n != 0)) return false;
    uint64_t sum = 0;
    for (size_t i = 0; i < n; ++i) sum += buf[i];
    *out = sum; // uint64_t addition is modulo 2^64
    return true;
}
```

같은 디렉터리에 다음 파일을 두면 배열 밖을 가리키는 인덱스와 정상 경로의 차이도 확인할 수 있습니다.

```c title="main.c"
#include <inttypes.h>
#include <stdio.h>
#include "cxl-access-shapes.c"

int main(void) {
    const size_t ring[] = {2, 0, 3, 1};
    const size_t broken[] = {2, 0, 4, 1};
    const uint64_t buf[] = {1, 2, 3, UINT64_MAX};
    size_t idx = 0;
    uint64_t sum = 0;
    if (!chase_index(ring, 4, 3, &idx) || !stream_sum(buf, 4, &sum))
        return 1;
    printf("idx=%zu sum=%" PRIu64 "\n", idx, sum);
    if (chase_index(broken, 4, 3, &idx)) return 1;
    puts("bad index rejected");
}
```

`main.c`가 함수 두 개를 포함하므로 이 파일만 컴파일합니다.

```bash
clang -std=c11 -O2 -Wall -Wextra main.c -o cxl-access-shapes
./cxl-access-shapes
```

예상 결과는 다음과 같습니다.

```text
idx=1 sum=5
bad index rejected
```

첫 배열의 인덱스는 0, 2, 3, 1 순으로 바뀝니다. 두 번째 배열은 인덱스 2에서 다음 값 4가 범위를 벗어납니다. 합계는 1 + 2 + 3에 부호 없는 64비트 정수의 최댓값을 더해 한 바퀴 돌아 5입니다.

이 짧은 배열로 확인하는 것은 주소 의존성뿐입니다. 실제로 재려면 캐시보다 큰 데이터를 카드에 놓고 무작위 순서로 연결합니다. 연결 리스트 한 줄기를 따라가며 지연 시간을 재고, 같은 양을 여러 줄기로 나눠 동시에 따라가며 처리량을 비교합니다. 이렇게 서로의 결과를 기다리지 않는 줄기를 독립된 사슬이라고 부릅니다. [CXL.mem 지연·대역폭 실측](/blog/embedded/performance-engineering/part3-12-cxl-mem-latency)은 사슬을 늘리는 옵션과 페이지가 놓인 노드를 확인하는 절차를 함께 설명합니다.

## 카드가 두 장인데 한쪽만 바쁘다면

이번에는 대기 중인 요청이 충분한데도 카드 하나의 대역폭밖에 나오지 않는다고 하겠습니다. [Ch 9](/blog/embedded/hardware/hbm/chapter09-cxl-mem)의 페이지 배치는 운영체제가 어느 메모리 노드에 페이지를 줄지 정하는 일이었습니다. 여기서는 **한 메모리 영역 안에서** 연속된 주소를 두 카드가 얼마씩 나눠 맡는지 봅니다.

예를 들어 256 B씩 번갈아 맡으면 처음 256 B는 카드 0, 다음 256 B는 카드 1, 그다음은 다시 카드 0으로 갑니다. 주소를 나누는 이 단위를 인터리브 단위(interleave granularity)라고 합니다. 영역 시작점에서부터 4 KB씩 건너뛰며 읽으면 매번 16구간씩 건너뜁니다. 짝수만큼 건너뛰니 카드 0만 읽게 됩니다.

| 시작 주소에서 떨어진 거리 | 256 B씩 번갈아 배치 | 4 KB씩 번갈아 배치 |
| --- | --- | --- |
| 0 B | 카드 0 | 카드 0 |
| 256 B | 카드 1 | 카드 0 |
| 4096 B | 카드 0 | 카드 1 |

반대로 0 B와 256 B만 읽으면 256 B 단위에서 두 카드가 일을 나눕니다. 따라서 먼저 자주 읽는 주소가 얼마나 떨어져 있는지부터 봅니다.

### 내 주소를 표에 대입하기

아래 계산은 영역 안의 바이트 오프셋을 배치 단위로 나눈 몫에서 카드 번호를 구합니다. 여기서 오프셋은 프로그램의 포인터 값이 아니라 **물리 주소에서 영역의 시작 주소를 뺀 값**입니다. 4 KB 페이지를 쓰면 포인터와 물리 주소는 페이지 안의 위치만 같습니다. 그래서 256 B씩 두 카드에 나눌 때는 페이지 안의 위치만으로 카드 번호를 알 수 있지만, 4 KB씩 나눌 때는 그 페이지가 어느 물리 주소에 놓였는지 알아야 합니다. 한 단계에서 순서대로 나눠 맡는 모델입니다. 여러 디코더를 거치거나 주소 비트를 섞는 구성은 제외했습니다.

```js title="cxl-simple-stripe.mjs"
export function stripeTarget(offset, granularity, ways) {
  if (typeof offset !== 'bigint' || offset < 0n ||
      ![256,512,1024,2048,4096,8192,16384].includes(granularity) ||
      ![1,2,4,8,16].includes(ways)) throw new RangeError('invalid teaching model input');
  return Number((offset / BigInt(granularity)) % BigInt(ways));
}
```

같은 파일 아래에 다음 반복문을 붙입니다. `0n`처럼 뒤에 `n`을 붙이는 이유는 큰 주소도 정수로 정확히 다루기 위해서입니다.

```js
for (const g of [256, 4096]) {
  const targets = [0n, 256n, 4096n].map(o => stripeTarget(o, g, 2));
  console.log(g, targets.join(' '));
}
```

`node cxl-simple-stripe.mjs`로 계산하면 첫 열은 배치 단위, 나머지는 위 표를 위에서 아래로 읽은 카드 번호가 됩니다.

```text
256 0 1 0
4096 0 0 1
```

[Linux v6.12의 `granularity_to_eig()`](https://github.com/torvalds/linux/blob/adc218676eef25575469234709c2d87185ca223a/drivers/cxl/cxl.h#L108-L115)는 256 B부터 16 KB까지 2의 거듭제곱만 허용합니다. 이 범위 안에서도 호스트 브리지 여러 개가 주소를 나눠 맡으면 [`interleave_granularity_store()`](https://github.com/torvalds/linux/blob/adc218676eef25575469234709c2d87185ca223a/drivers/cxl/core/region.c#L549-L563)가 루트 디코더와 단위가 같은지 확인합니다. `cxl create-region -g`로 영역을 만들 때 다른 값을 지정하기 전에 이 조건과 각 장치의 지원 범위를 봅니다.

## 정리

링크가 한산한데 프로그램이 느리다면 부하를 하나씩 바꿔 봅니다. 그때마다 읽기 대역폭과 평균 응답 시간을 함께 기록해야 원인을 좁힐 수 있습니다.

| 관찰한 결과 | 다음에 해 볼 일 |
| --- | --- |
| 독립된 사슬을 늘리자 대역폭이 오릅니다 | 요청을 묶어 처리하거나 다음에 쓸 주소를 일찍 알 수 있게 자료구조를 바꿉니다. |
| 대역폭은 그대로이고 응답 시간만 늘어납니다 | 동시에 보낸 요청을 줄여 같은 처리량에서 대기 시간을 줄일 수 있는지 봅니다. |
| 특정 간격으로 읽을 때만 카드 한쪽에 몰립니다 | 물리 주소 간격과 디코더의 배치 단위를 비교합니다. Linux에서는 `/sys/bus/cxl/devices/region0/interleave_granularity`에서 배치 단위를, `interleave_ways`에서 나눠 맡는 장치 수를 읽습니다. `region0`은 자기 영역의 이름으로 바꿉니다. |

## 다음 편

[Ch 11의 CXL Type 1·2·3](/blog/embedded/hardware/hbm/chapter11-cxl-device-types)에서는 카드에 메모리가 있다는 사실만으로 서버가 쓸 수 있는 용량을 계산하면 왜 틀리는지 살펴봅니다. 특히 가속기의 메모리를 CPU가 읽을 수 있는 경우와 운영체제가 그곳에 일반 페이지를 배정할 수 있는 경우를 구분합니다.

## 관련 항목

- [Ch 7 HBM 컨트롤러](/blog/embedded/hardware/hbm/chapter07-memory-controller)에서는 두 배열이 같은 메모리 뱅크에 모이는 경우를 계산합니다.
- [Ch 12 메모리 풀링](/blog/embedded/hardware/hbm/chapter12-cxl-pooling-fabric)은 스위치를 거치면서 얻는 용량 절감과 늘어나는 지연을 함께 따집니다.
- [CXL.mem과 HDM Decoder](/blog/embedded/hardware/cxl/chapter08-cxl-mem)는 요청의 필드와 주소 매핑을 더 자세히 다룹니다.
- [CXL 일관성 모델](/blog/embedded/hardware/cxl/chapter03-coherency-model)은 호스트와 장치가 같은 메모리에 접근할 때의 약속을, [플릿 형식](/blog/embedded/hardware/cxl/chapter09-flit-format)은 링크에서 데이터 이외에 차지하는 공간을 설명합니다.
- [Linux CXL 드라이버](/blog/embedded/hardware/cxl/chapter11-linux-driver)는 커널이 장치를 발견한 뒤 메모리 영역을 만드는 과정을 보여 줍니다.
- [PCIe에서 CXL로](/blog/embedded/modern-recipes/part11-15-pcie-to-cxl)에서는 포트가 지원하는 기능과 실제로 협상한 기능을 구분합니다.
