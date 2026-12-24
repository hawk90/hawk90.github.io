---
title: "Cache Line 최적화 — Alignment·Prefetch·False Sharing 처리"
slug: "embedded/performance-engineering/part2-07-cache-line"
date: 2026-04-24T09:06:00
description: "cache miss가 많은 루프에서 배치를 바꿀지 prefetch를 넣을지, 옮기는 line 수를 계산하고 Cachegrind로 세어 정합니다. prefetch 거리, 덮어쓰는 버퍼, 정렬과 분리의 손익분기도 다룹니다."
series: "Embedded Performance Engineering"
seriesOrder: 15
tags: [cache, line, alignment, prefetch, false-sharing]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **miss가 많은 루프는 고치기 전에 line부터 셉니다.** 옮긴 line에서 안 쓰는 바이트가 많으면 배치를 바꾸고, 더 줄일 수 없는데도 기다린다면 prefetch로 요청을 앞당깁니다. prefetch는 line 수를 줄이지 못합니다.

## 어떤 상황에서 쓰나

게이트웨이가 연결 65,536개를 표 하나로 관리합니다. 패킷이 올 때마다 항목 하나를 찾아 카운터를 올리고, 1초에 한 번은 표 전체를 훑어 오래된 항목을 찾습니다. 프로파일러는 이 표에서 cache miss가 많이 난다고 알려 줍니다.

인터넷에서 찾은 처방은 여러 가지입니다. 구조체를 64바이트로 정렬하라, 자주 쓰는 필드를 따로 떼라, `__builtin_prefetch`를 넣어라. 셋은 서로 다른 문제를 고치고, 하나를 고치면 다른 하나가 나빠지기도 합니다. 이 글은 셋 가운데 무엇을 고를지 정하는 방법을 다룹니다.

캐시는 바이트가 아니라 line 단위로 메모리를 가져옵니다. 그래서 다음 세 가지를 차례로 묻습니다.

| 순서 | 질문 | 문제라면 고칠 것 |
|---|---|---|
| 1 | 가져온 line에서 실제로 쓰는 바이트가 얼마인가 | 배치: 정렬, 필드 분리 |
| 2 | line이 필요해지기 전에 요청하고 있는가 | 시점: prefetch |
| 3 | 읽을 필요가 없는 line을 읽고 있지 않은가 | 쓰기: `memset`, `memcpy` |

miss의 종류(compulsory·capacity·conflict)를 가르는 방법은 [2-06](/blog/embedded/performance-engineering/part2-06-cache-miss)에서 다뤘습니다. 여기서는 표가 L1과 L2보다 커서 miss를 피할 수 없는 경우를 봅니다.

## 먼저 line 크기를 압니다

계산에 넣을 값은 칩마다 다릅니다.

| 대상 | line 크기 | 출처 |
|---|---:|---|
| Cortex-M7 L1 | 32바이트 | M7 TRM(DDI 0489F) 3.3.4 |
| Cortex-A53 L1·L2 | 64바이트 | A53 TRM(DDI 0500E) 2.1.7, 6.1 |
| Apple M2 Pro | 128바이트 | `sysctl hw.cachelinesize` |

실행 중에 알아내는 방법과 C++ 상수가 이 값과 다른 까닭은 [Modern Recipes 8-03](/blog/embedded/modern-recipes/part8-03-cache-alignment#line-크기는-칩이-정한다)에 있습니다. 아래 계산은 64바이트로 합니다.

## line 수를 세어 배치를 고릅니다

표의 항목은 48바이트입니다. 패킷을 처리할 때는 앞의 36바이트(`src`부터 `last_seen`까지)를 쓰고, 훑을 때는 `last_seen` 4바이트만 봅니다. 배치 세 가지를 만들었습니다.

```c title="flow.h"
#include <stdint.h>
#define FLOWS 65536u

struct packed {                         /* 48 bytes */
    uint32_t src, dst;                  /* compared by a lookup */
    uint16_t sport, dport;
    uint32_t out_if;                    /* read by a lookup */
    uint64_t packets, bytes;            /* updated by a lookup */
    uint32_t last_seen;                 /* updated by a lookup, read by the scan */
    uint32_t flags, owner, created;     /* cold */
};
struct aligned {                        /* 64 bytes, one per line */
    _Alignas(64) struct packed f;
};
struct body {                           /* last_seen moved to its own array */
    _Alignas(64) uint32_t src;
    uint32_t dst;
    uint16_t sport, dport;
    uint32_t out_if;
    uint64_t packets, bytes;
    uint32_t flags, owner, created;
};
```

![48바이트 간격이면 항목 1과 2가 64바이트 경계에 걸치고, 64바이트로 정렬하면 항목마다 line 하나에 들어가는 대신 빈칸이 생기며, 시각만 떼면 line 하나에 시각 16개가 모임](/images/blog/perf-eng/diagrams/part2-07-entries-on-lines.svg)

주황색은 패킷을 처리할 때 쓰는 부분, 회색은 쓰지 않는 필드, 점선은 line의 경계입니다. 초록색은 따로 뗀 시각이고, 이것도 패킷마다 한 칸을 고칩니다. 그림만으로도 line 수를 계산할 수 있습니다.

- **하나씩 찾을 때:** 쓰는 범위가 걸친 line을 셉니다. 48바이트 간격이면 항목의 시작이 line 안에서 0, 48, 32, 16번째 바이트로 돌아갑니다. 36바이트를 쓰면 걸친 line은 1, 2, 2, 1개이고 평균은 1.5개입니다. 64바이트로 정렬하면 언제나 1개입니다. 시각만 떼면 항목의 line 하나와 시각의 line 하나로 2개입니다.
- **차례로 훑을 때:** 간격이 line보다 작거나 같으면 배열 전체의 크기를 line 크기로 나눕니다. 48바이트 간격은 항목마다 0.75개, 64바이트 간격은 1개, 4바이트 배열은 0.0625개입니다.

정렬은 찾을 때 이득이고 훑을 때 손해입니다.

이 결과는 line이 64바이트일 때의 것입니다. line이 32바이트인 Cortex-M7에서는 36바이트가 어느 배치에서나 line 두 개에 걸치므로, 64바이트로 정렬해도 찾는 비용이 줄지 않습니다. 대상 칩의 line 크기로 다시 계산합니다.

계산이 맞는지 Valgrind의 Cachegrind로 셉니다. 여기서는 L1 데이터 캐시를 32 KB로 두었습니다. Cachegrind는 프로그램의 메모리 접근을 정해 준 크기의 캐시에 넣어 보고 miss를 셉니다. 결과가 시간이 아니라 횟수라서 컴퓨터가 바빠도 달라지지 않습니다.

```c title="lines.c"
#include <stdio.h>
#include <stdlib.h>
#include <valgrind/cachegrind.h>
#include "flow.h"

static _Alignas(64) struct packed  a[FLOWS];
static _Alignas(64) struct aligned b[FLOWS];
static _Alignas(64) struct body    c[FLOWS];
static _Alignas(64) uint32_t       seen[FLOWS];

#define HIT(p) ((p)->src == 0 && (p)->dst == 0 && (p)->sport == 0 && (p)->dport == 0)
#define COUNT(p) ((p)->packets++, (p)->bytes += 64, sum += (p)->out_if)

int main(int argc, char **argv)
{
    int test = argc > 1 ? atoi(argv[1]) : 0;
    volatile uint32_t sink;
    uint32_t sum = 0;

    CACHEGRIND_START_INSTRUMENTATION;
    for (uint32_t i = 0; test && i < FLOWS; i++) {
        uint32_t k = i * 40503u % FLOWS;        /* visits every flow once, far apart */
        switch (test) {
        case 1: if (HIT(&a[k]))   { COUNT(&a[k]);   a[k].last_seen = i; }   break;
        case 2: if (HIT(&b[k].f)) { COUNT(&b[k].f); b[k].f.last_seen = i; } break;
        case 3: if (HIT(&c[k]))   { COUNT(&c[k]);   seen[k] = i; }          break;
        case 4: sum += a[i].last_seen < 100;   break;
        case 5: sum += b[i].f.last_seen < 100; break;
        case 6: sum += seen[i] < 100;          break;
        }
    }
    CACHEGRIND_STOP_INSTRUMENTATION;
    sink = sum;
    (void)sink;
}
```

```bash
gcc -O2 lines.c -o lines
misses() {
  valgrind --tool=cachegrind --cache-sim=yes --instr-at-start=no \
    --D1=32768,4,64 --LL=1048576,16,64 --cachegrind-out-file=/dev/null \
    ./lines $1 2>&1 | awk '/D1  misses/ { gsub(",", "", $4); print $4 }'
}
for t in 1 2 3 4 5 6; do echo "$t: $(($(misses $t) - $(misses 0)))"; done
```

```text
1: 98305
2: 65537
3: 126991
4: 49152
5: 65536
6: 4096
```

항목 수 65,536으로 나누면 계산과 비교할 수 있습니다.

| 배치 | 표 크기 | 패킷마다 L1로 옮기는 line | 한 번 훑을 때 L1로 옮기는 line |
|---|---:|---:|---:|
| 48바이트 간격 | 3.00 MB | 1.50 | 49,152 |
| 64바이트 정렬 | 4.00 MB | 1.00 | 65,536 |
| 시각만 분리 | 4.25 MB | 1.94 | 4,096 |

분리한 배치는 2개로 계산했는데 1.94개가 나왔습니다. 시각 배열은 line이 4,096개뿐이라, 앞의 패킷이 가져온 line이 캐시에 남아 있을 때가 있기 때문입니다.

**항상 이기는 배치는 없습니다.** 시각을 떼면 훑는 일은 16분의 1로 줄지만 패킷마다 line 하나를 더 옮깁니다. 어느 쪽이 나은지는 두 일의 횟수가 정합니다. 훑기 한 번 사이에 오는 패킷 수를 `P`라고 하면 옮기는 line은 다음과 같습니다.

| 배치 | 식 | `P` = 1만 | `P` = 100만 |
|---|---|---:|---:|
| 48바이트 간격 | 1.50 × `P` + 49,152 | 6.4만 | 154.9만 |
| 64바이트 정렬 | 1.00 × `P` + 65,536 | 7.6만 | **106.6만** |
| 시각만 분리 | 1.94 × `P` + 4,096 | **2.3만** | 194.2만 |

L1로 옮기는 line으로 비교하면 정렬과 분리의 식이 같아지는 곳은 `P`가 약 6만 5천일 때입니다. L2가 없는 칩이라면 이 값이 출발점입니다. 1초에 한 번 훑는다면 초당 패킷이 그보다 적을 때는 분리, 많을 때는 정렬이 line을 적게 옮깁니다. 48바이트 간격은 어느 쪽에서도 가장 적지 않지만 표가 가장 작습니다. RAM이 모자라면 고를 이유가 됩니다.

**L2가 있으면 손익분기가 달라집니다.** 시각 배열은 256 KB라서 L1에는 안 들어가도 L2에는 들어갈 수 있습니다. 그러면 분리한 배치의 두 번째 line은 메모리가 아니라 L2에서 옵니다. 위 명령의 `D1  misses`를 `LLd misses`로, `--LL`의 첫 숫자를 L2 크기로 바꾸면 L2에도 없어서 메모리에서 가져온 line만 셉니다.

| L2 크기 | 정렬, 패킷마다 | 시각만 분리, 패킷마다 |
|---:|---:|---:|
| 256 KB | 1.00 | 1.94 |
| 512 KB | 1.00 | 1.53 |
| 1 MB | 1.00 | 1.06 |

훑기는 L2 크기와 상관없이 분리한 쪽이 16분의 1입니다. 그래서 **따로 뗀 배열이 L2에 넉넉히 들어가면 분리가 유리한 범위가 6만 5천보다 훨씬 넓어집니다.** 정하기 전에 보드에서 두 배치의 시간을 잽니다. 차례로 훑는 line은 다음 절에서 보듯 하드웨어가 미리 가져오므로, 시간으로는 line 수만큼 비싸지 않습니다.

필드를 모두 배열로 쪼개는 SoA까지 포함한 배치의 종류는 [Modern Recipes 8-03](/blog/embedded/modern-recipes/part8-03-cache-alignment#붙이기-한-루프가-함께-읽는-필드)에 있습니다.

## line을 더 줄일 수 없다면 미리 요청합니다

64바이트로 정렬한 표에서 패킷 하나는 line 하나를 옮깁니다. 배치로는 더 줄일 수 없습니다. 그래도 코어는 패킷마다 메모리를 기다립니다. 이때 쓰는 것이 prefetch입니다. 옮기는 양은 그대로 두고, 기다리는 동안 다른 일을 하게 만듭니다.

### 하드웨어가 이미 하는 곳에는 넣지 않습니다

많은 코어가 접근 패턴을 보고 다음 line을 알아서 가져옵니다. Cortex-A53의 L1 데이터 캐시는 다음 두 경우에 시작합니다.

- 이웃한 line을 연달아 두 번 가져왔을 때(리셋 값. `CPUACTLR_EL1`의 `STRIDE` 비트로 세 번으로 바꿀 수 있음)
- line 네 개 이내의 일정한 간격으로 miss가 이어질 때. 간격이 line 하나보다 크면 세 번이 필요함

표를 훑는 루프는 세 배치 모두 여기에 듭니다. 반면 패킷이 고른 항목은 표 여기저기에 흩어져 있어 패턴이 없습니다. A53 TRM 6.6.2절도 짧은 순서나 불규칙한 접근에 `PRFM` 명령을 쓰라고 적습니다. 다음 주소를 코드가 **미리 알 수 있을 때**만 가능하므로, 패킷을 하나씩이 아니라 묶음으로 받는 구조가 필요합니다.

```c title="burst.c"
#include "flow.h"
enum { AHEAD = 3 };

void account(struct packed *f, uint32_t now);

/* k[] holds the table index of each packet in the burst. */
void account_burst(struct aligned *table, const uint32_t *k, int n, uint32_t now)
{
    for (int i = 0; i < AHEAD && i < n; i++)
        __builtin_prefetch(&table[k[i]], 1);
    for (int i = 0; i < n; i++) {
        if (i + AHEAD < n)
            __builtin_prefetch(&table[k[i + AHEAD]], 1);
        account(&table[k[i]].f, now);
    }
}
```

`AHEAD`의 3은 출발점일 뿐이고, 정하는 방법은 바로 아래에서 다룹니다. 첫 루프는 아직 아무도 요청하지 않은 맨 앞 세 개를 미리 요청합니다.

`__builtin_prefetch` 한 번은 line 하나만 요청합니다. 48바이트 간격의 표라면 두 line에 걸친 항목의 뒤쪽이 빠지고, 시각을 뗀 배치라면 시각 배열도 따로 요청해야 합니다.

둘째 인자는 읽을지 쓸지입니다. 카운터를 고칠 것이므로 1을 줬습니다. clang 23.1.8은 이 함수에 `prfm pstl1keep`을 냈습니다. `pst`는 쓰기를 위한 prefetch, `l1`은 가져다 둘 캐시, `keep`은 오래 둔다는 뜻입니다. A53에서 이 명령은 line을 쓸 수 있는 상태(exclusive)로 요청합니다(TRM 6.6.1). 셋째 인자는 캐시에 오래 둘지를 0~3으로 정하고, 생략하면 3입니다. [GCC 14.2 문서](https://gcc.gnu.org/onlinedocs/gcc-14.2.0/gcc/Other-Builtins.html)에 따르면 두 인자는 컴파일할 때 정해지는 상수여야 하고, prefetch가 없는 대상에서는 경고 없이 아무 명령도 만들지 않습니다.

### 거리는 기다리는 시간과 일의 양이 정합니다

`AHEAD`가 몇이어야 하는지는 간단한 모델로 감을 잡을 수 있습니다. 명령을 순서대로 실행하는 코어가 패킷 32개를 처리하고, line 하나를 가져오는 데 150사이클이 걸리며, 동시에 셋까지 기다릴 수 있다고 하겠습니다. 셋은 A53 TRM 6.1절이 적은 L1 data miss의 수이고, 150은 예로 고른 값입니다.

```c title="prefetch_model.c"
#include <stdio.h>
enum { BURST = 32, LATENCY = 150, SLOTS = 3 };

static int slot[SLOTS];                 /* cycle at which each line fill ends */

/* Start a line fill at cycle now. Waits for a free slot when all are busy. */
static int fill(int *now)
{
    int s = 0;
    for (int i = 1; i < SLOTS; i++) if (slot[i] < slot[s]) s = i;
    if (slot[s] > *now) *now = slot[s];
    return slot[s] = *now + LATENCY;
}

/* Cycles for one burst: lookup i needs one line and then `work` cycles. */
static int burst(int work, int distance, int prologue)
{
    int ready[BURST], now = 0;
    for (int i = 0; i < BURST; i++) ready[i] = -1;
    for (int i = 0; i < SLOTS; i++) slot[i] = 0;

    for (int i = 0; prologue && i < distance; i++) ready[i] = fill(&now);
    for (int i = 0; i < BURST; i++) {
        if (distance && i + distance < BURST) ready[i + distance] = fill(&now);
        if (ready[i] < 0) ready[i] = fill(&now);
        if (ready[i] > now) now = ready[i];     /* in-order core waits here */
        now += work;
    }
    return now;
}

int main(void)
{
    const int distances[] = { 0, 1, 2, 3, 4, 8, 16 };
    printf("distance   work 20  +prologue   work 100  +prologue\n");
    for (int i = 0; i < 7; i++) {
        int d = distances[i];
        printf("%8d %9d %10d %10d %10d\n", d, burst(20, d, 0) / BURST, burst(20, d, 1) / BURST,
               burst(100, d, 0) / BURST, burst(100, d, 1) / BURST);
    }
}
```

```text title="패킷 하나에 드는 사이클"
distance   work 20  +prologue   work 100  +prologue
       0       170        170        250        250
       1        85         85        128        128
       2        63         59        109        104
       3        59         52        114        104
       4        60         52        118        104
       8        71         53        137        110
      16        95         58        175        123
```

`work`는 miss 말고 패킷마다 하는 계산이고, `prologue`는 `burst.c`의 첫 루프처럼 맨 앞 몇 개도 미리 요청한 경우입니다.

- **거리 0에서는 매번 다 기다립니다.** 150 + 20 = 170사이클입니다.
- **거리의 최솟값은 나눗셈으로 나옵니다.** 패킷 하나의 시간이 100이면 150 ÷ 100을 올림한 2에서 거의 최저가 됩니다. 일이 20뿐이면 셋씩 겹쳐도 150 ÷ 3 = 50사이클이 바닥이고, 150 ÷ 50 = 3이 필요합니다. 표에서도 3이 최저입니다.
- **멀리 잡으면 다시 느려집니다.** 거리 16에 prologue가 없으면 앞의 16개는 미리 요청하지 못합니다. prologue를 넣어도 한꺼번에 셋을 넘는 요청은 자리가 날 때까지 기다립니다.

이 모델은 A53을 재현한 것이 아닙니다. L2 캐시와 하드웨어 prefetch가 없고, 자리가 없을 때 prefetch가 기다린다는 것도 가정입니다. 숫자는 고르는 데 쓰지 않습니다. 보드에서 거리를 1, 2, 3, 4, 8로 바꿔 가며 재고, 최저인 구간의 가운데를 고릅니다.

순서를 바꿔 실행하는(out-of-order) 코어에서는 이득이 훨씬 작을 수 있습니다. 서로 독립인 접근은 코어가 이미 겹쳐서 기다리기 때문입니다. M2 Pro에서 흩어진 원소를 읽은 [2-06의 측정](/blog/embedded/performance-engineering/part2-06-cache-miss#software-prefetch)에서는 가장 좋은 거리에서도 약 7%였고, 거리가 틀리면 오히려 느려졌습니다.

## 덮어쓸 버퍼는 읽어 올 필요가 없습니다

세 번째는 쓰기입니다. write-allocate 캐시는 쓰기가 miss이면 그 line을 먼저 메모리에서 가져온 뒤 고칩니다. 버퍼를 통째로 덮어쓸 때는 읽어 온 값을 한 바이트도 쓰지 않으므로 낭비입니다. 1 MB라면 64바이트 line 16,384개를 읽고 버립니다.

Cortex-A53과 Cortex-M7에서는 이 낭비를 막으려고 직접 할 일이 거의 없습니다. 두 코어 모두 line을 통째로 덮는 쓰기가 이어지면 읽어 오기를 멈춥니다(M7 TRM 5.9.1). A53의 장치는 두 가지입니다.

- **연속 쓰기 감지:** line을 통째로 덮는 쓰기가 이어지면 캐시에 할당하지 않습니다. 할당하지 않는 line은 먼저 읽어 둘 이유가 없습니다. 리셋 값은 L1이 네 번째 line부터, L2까지는 128번째 line부터입니다(`CPUACTLR_EL1`의 `L1RADIS`, `RADIS`. TRM 4.3.78).
- **`DC ZVA`:** 정렬된 64바이트를 0으로 채우는 명령입니다. 캐시에 없는 주소라면 L1과 L2에 할당하지 않고 메모리를 지웁니다(TRM 6.6.4). glibc의 AArch64 [`memset`](https://sourceware.org/git/?p=glibc.git;a=blob;f=sysdeps/aarch64/memset.S;hb=refs/tags/glibc-2.36)은 256바이트 이상을 0으로 채울 때 이 명령을 씁니다.

그래서 큰 버퍼를 채울 때는 직접 쓴 루프보다 `memset`이 출발점입니다. 복사도 `memcpy`로 하면 line을 빈틈없이 이어서 쓰므로 연속 쓰기 감지에 맞습니다.

non-temporal 명령도 있습니다. `LDNP`와 `STNP`는 레지스터 두 개를 한 번에 읽거나 쓰는 명령에 "곧 다시 쓰지 않을 데이터"라는 힌트를 붙인 것입니다. A53에서 `LDNP`로 읽은 line은 L2에만 들어가고 다른 line보다 일찍 쫓겨나기 쉽습니다(TRM 6.6.3). clang에서는 `__builtin_nontemporal_store()`로 쓰는데, 힌트가 사라질 수 있습니다. clang 23.1.8로 `-O2` 컴파일하면 `float` 하나를 저장하는 함수에는 평범한 `str`이, 128비트 벡터 하나를 저장하는 함수에는 `stnp`가 나왔습니다. 레지스터 두 개를 저장하는 명령이라 `float` 하나만으로는 만들 수 없습니다. 썼다면 생성된 코드를 확인합니다.

## 줄어든 line이 시간으로 이어지는지 잽니다

line 수는 배치를 고르는 근거이지 빨라지는 배수가 아닙니다. 입자 400만 개의 `x`를 갱신하는 루프로 확인합니다. 구조체 배열(AoS)은 원소마다 28바이트를 끌어오고, 필드별 배열(SoA)은 쓰는 8바이트만 가져옵니다. 바이트로는 3.5배 차이입니다.

```c title="soa.c"
#include <stdio.h>
#include <stdlib.h>
#include <time.h>
#ifndef N
#define N 4000000L
#endif
enum { ROUNDS = 15, REPEAT = N < 100000 ? 2000 : 1 };    /* repeat a small run */
struct particle { float x, y, z, vx, vy, vz, mass; };

__attribute__((noinline)) static void aos(struct particle *p, float dt)
{ for (long i = 0; i < N; i++) p[i].x += p[i].vx * dt; }
__attribute__((noinline)) static void soa(float *restrict x, const float *restrict vx, float dt)
{ for (long i = 0; i < N; i++) x[i] += vx[i] * dt; }

static double now(void)
{ struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec * 1e9 + t.tv_nsec; }

int main(void)
{
    struct particle *p = calloc(N, sizeof *p);
    float *x = calloc(N, sizeof *x), *vx = calloc(N, sizeof *vx);
    for (long i = 0; i < N; i++) p[i].vx = vx[i] = i;      /* touch every page first */
    double best[2] = { 1e18, 1e18 };
    for (int r = 0; r < ROUNDS; r++) {                     /* alternate, keep the fastest */
        double t = now(); for (int k = 0; k < REPEAT; k++) aos(p, 0.5f);
        t = (now() - t) / REPEAT; if (t < best[0]) best[0] = t;
        t = now(); for (int k = 0; k < REPEAT; k++) soa(x, vx, 0.5f);
        t = (now() - t) / REPEAT; if (t < best[1]) best[1] = t;
    }
    printf("AoS %.2f ns  SoA %.2f ns  %.1fx  (%g)\n", best[0] / N, best[1] / N, best[0] / best[1], p[9].x + x[9]);
}
```

M2 Pro에서 Apple clang 21로 네 번 빌드했습니다. 벡터 명령을 켠 것과 끈 것, 그리고 입자를 2,000개로 줄여 데이터가 캐시에 머무는 것입니다.

```bash
clang -O2 soa.c -o soa && ./soa
clang -O2 -fno-vectorize -fno-slp-vectorize soa.c -o soa-scalar && ./soa-scalar
clang -O2 -DN=2000L soa.c -o small && ./small
clang -O2 -DN=2000L -fno-vectorize -fno-slp-vectorize soa.c -o small-scalar && ./small-scalar
```

각각 세 번 실행해 가운데 값을 적었습니다.

| 입자 | 벡터 명령 | AoS | SoA | 배수 |
|---:|---|---:|---:|---:|
| 4,000,000 | 켬 | 0.59 ns | 0.14 ns | 4.1배 |
| 4,000,000 | 끔 | 0.58 ns | 0.46 ns | 1.3배 |
| 2,000 | 켬 | 0.29 ns | 0.06 ns | 4.8배 |
| 2,000 | 끔 | 0.31 ns | 0.31 ns | 1.0배 |

**줄어든 바이트와 벡터화가 함께 있어야 4배가 됩니다.** 캐시 안에서 벡터 명령을 끄면 두 배치가 같습니다. 그러니 400만 개에서 벡터 명령 없이 생긴 차이는 옮기는 바이트가 준 덕분입니다. AoS는 캐시 안에서 약 0.3 ns, 밖에서 약 0.6 ns로, 메모리를 기다린 만큼 느려졌습니다.

SoA는 벡터 명령이 없으면 계산 자체가 오래 걸려 줄어든 바이트의 이득이 가려집니다. 같은 필드가 이어져 있어 `float` 네 개를 명령 하나로 읽을 수 있고, 벡터 명령을 켜야 그 이득이 드러납니다. 벡터화 조건은 [2-09](/blog/embedded/performance-engineering/part2-09-simd-neon)에서 다룹니다.

다른 작업이 함께 도는 노트북에서 잰 값이므로 배수를 보드에 옮기지 않습니다. 가져갈 것은 재는 방법입니다. 배치를 바꿀 때는 벡터화를 끈 빌드와 캐시에 들어가는 작은 크기도 함께 재야 무엇 덕분인지 알 수 있습니다.

## 다른 주인과 line을 나눠 쓴다면

지금까지는 코어 하나가 자기 데이터를 다루는 경우였습니다. line을 다른 코어나 DMA와 나눠 쓰면 질문이 달라집니다.

- **다른 코어가 쓴다면 false sharing입니다.** 서로 다른 변수라도 같은 line에 있고 한쪽이 쓰면, 그 line이 코어 사이를 오갑니다. producer와 consumer의 카운터는 `_Alignas`로 각각 다른 line에서 시작하게 합니다. 간격은 대상 칩의 line 크기 이상이어야 합니다. M2 Pro에서 스레드 두 개가 카운터를 하나씩 atomic으로 올리자 8바이트 간격은 128바이트 간격보다 약 4배 느렸습니다. 64바이트로도 부족했고 128바이트부터 차이가 없어졌습니다. 측정과 `perf c2c`는 [4-02](/blog/embedded/performance-engineering/part4-02-false-sharing)에, 구조체를 나누는 순서는 [Modern Recipes 8-03](/blog/embedded/modern-recipes/part8-03-cache-alignment#떨어뜨리기-쓰는-코어가-다른-필드)에 있습니다.
- **DMA가 쓴다면 속도가 아니라 정확성 문제입니다.** Cortex-M7에서 캐시되는 버퍼는 시작 주소와 크기를 모두 32바이트의 배수로 맞춥니다. 다른 변수가 같은 line에 있으면 invalidate할 때 그 변수의 새 값도 함께 버려집니다. 보낼 때는 DMA를 시작하기 전에 clean합니다. 받을 때는 시작 전에 line을 비우고(clean+invalidate 또는 invalidate), 완료 뒤에 다시 invalidate합니다. 두 번 하는 까닭과 전체 코드는 [Modern Recipes 2-06](/blog/embedded/modern-recipes/part2-06-arm-cache#dma-방향별-순서)에 있습니다.

| CMSIS 함수 (Cortex-M7) | 하는 일 | 쓰는 때 |
|---|---|---|
| `SCB_CleanDCache_by_Addr` | 고친 line을 메모리에 씀 | DMA 송신 전 |
| `SCB_InvalidateDCache_by_Addr` | line을 버림 | DMA 수신 후(수신 전에도 가능) |
| `SCB_CleanInvalidateDCache_by_Addr` | 쓰고 나서 버림 | DMA 수신 전. 고친 내용을 버리지 않고 비울 때 |

## 명령도 line으로 옮깁니다

명령 캐시도 line 단위라, 자주 도는 함수 사이에 오류 처리 코드가 끼어 있으면 쓰지 않는 명령까지 가져옵니다. GCC에서는 `__attribute__((hot))`과 `__attribute__((cold))`로 함수를 표시합니다. [GCC 14.2 문서](https://gcc.gnu.org/onlinedocs/gcc-14.2.0/gcc/Common-Function-Attributes.html)에 따르면 많은 대상에서 두 종류를 text 섹션 안의 다른 자리에 모으고, `cold` 함수는 속도 대신 크기에 맞춰 최적화합니다. 손으로 표시하는 대신 실행 기록으로 정하게 하는 방법이 [1-08](/blog/embedded/performance-engineering/part1-08-profiling-overview)의 PGO입니다.

## 자주 보는 함정

> ⚠️ 모든 구조체를 64바이트로 정렬함

위에서 본 것처럼 정렬은 훑는 루프의 line을 늘립니다. 48바이트 항목이면 3분의 1만큼 늘고 캐시에 들어가는 항목도 줄어듭니다. 하나씩 찾는 일이 많은 표에만 씁니다.

> ⚠️ 구조체 크기를 필드의 합으로 계산함

컴파일러가 정렬을 맞추려고 필드 사이와 끝에 빈 바이트를 넣습니다. `char`, `int`, `char[3]`을 차례로 둔 구조체는 필드의 합이 8바이트인데 `sizeof`는 12입니다. line 계산에는 `sizeof`와 `offsetof`를 씁니다. 규칙은 [Modern Recipes 8-02](/blog/embedded/modern-recipes/part8-02-memory-alignment)에 있습니다.

> ⚠️ `volatile`로 cache line 문제를 고치려 함

`volatile`은 컴파일러가 접근을 지우거나 합치지 못하게 할 뿐입니다. 하드웨어가 line을 가져오고 주고받는 방식은 바뀌지 않습니다.

> ⚠️ Cortex-M7의 `CCR.BP`를 prefetch 스위치로 앎

`CCR.BP`(bit 18)는 분기 예측을 켜는 비트입니다(ARMv7-M ARM B3.2.8). 데이터 prefetch와는 관계가 없습니다.

## 정리

- line 수는 손으로 계산됩니다. 하나씩 찾는 코드는 쓰는 범위가 걸친 line을 세고, 훑는 코드는 배열 크기를 line 크기로 나눕니다.
- line이 64바이트인 칩에서 64바이트 정렬은 찾는 비용을 1.5개에서 1개로 줄였고 훑는 비용을 3분의 1 늘렸습니다. 어느 배치가 나은지는 두 일의 횟수와 L2의 크기로 정합니다.
- prefetch는 line 수가 아니라 기다리는 시간을 줄입니다. 주소를 미리 아는 불규칙한 접근에만 넣고, 거리는 보드에서 바꿔 가며 정합니다.
- 버퍼를 덮어쓸 때는 `memset`과 `memcpy`부터 씁니다. A53은 이어지는 쓰기를 알아보고 캐시에 할당하지 않습니다.
- M2 Pro에서 SoA가 4배 남짓 빨랐지만 벡터화를 끄면 1.3배였습니다. 옮기는 바이트가 줄어도 계산이 느리면 이득이 가려집니다. line 수의 비율을 속도의 배수로 읽지 않습니다.

다음 편은 [2-08: 메모리 대역폭 분석](/blog/embedded/performance-engineering/part2-08-memory-bandwidth)입니다. line을 옮기는 길 자체가 꽉 찼을 때를 다룹니다.

## 실행 환경

`lines.c`는 Debian 13 arm64 가상 머신의 GCC 14.2.0과 Valgrind 3.24.0으로 돌렸습니다. Cachegrind에 준 32 KB, 4-way, 64바이트 line은 Cortex-A53이 고를 수 있는 L1 데이터 캐시 구성입니다. Cachegrind는 하드웨어 prefetch, A53의 pseudo-random 교체, 연속 쓰기 감지를 흉내 내지 않습니다. L2 표는 L1 miss가 모두 L2에도 채워진다고 보고 센 값입니다. `prefetch_model.c`와 `soa.c`는 macOS의 Apple clang 21.0.0으로 빌드했습니다. `prfm`, `str`, `stnp`는 실행하지 않고 clang 23.1.8이 만든 arm64 어셈블리에서 확인했습니다. Cortex-A53이나 Cortex-M7 보드에서는 돌리지 않았습니다.

## 관련 항목

- [2-05: Cache 기초](/blog/embedded/performance-engineering/part2-05-cache-basics) — line, set, write-allocate의 뜻
- [2-06: Cache Miss](/blog/embedded/performance-engineering/part2-06-cache-miss) — miss의 원인을 셋으로 가르는 실험
- [1-08: 프로파일링 기법 개요](/blog/embedded/performance-engineering/part1-08-profiling-overview) — miss가 많은 루프를 찾는 방법과 PGO
- [Modern Recipes 8-03: Cache Line Alignment](/blog/embedded/modern-recipes/part8-03-cache-alignment) — 여러 코어나 DMA와 나누는 구조체의 배치

## 참고 자료

- [Valgrind Cachegrind manual](https://valgrind.org/docs/manual/cg-manual.html)
- Cortex-A53 MPCore Technical Reference Manual (DDI 0500E, r0p3) 2.1.7, 4.3.78, 6.1, 6.6
- Cortex-M7 Technical Reference Manual (DDI 0489F) 3.3.4, 5.9.1
- ARMv7-M Architecture Reference Manual (DDI 0403E) B3.2.8
- [GCC 14.2 Other Builtins](https://gcc.gnu.org/onlinedocs/gcc-14.2.0/gcc/Other-Builtins.html)
- [CMSIS_5 `cachel1_armv7.h`](https://github.com/ARM-software/CMSIS_5/blob/develop/CMSIS/Core/Include/cachel1_armv7.h)
