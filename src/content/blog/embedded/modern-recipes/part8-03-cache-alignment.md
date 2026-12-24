---
title: "Cache Line Alignment — alignas·Padding·SoA 적용"
slug: "embedded/modern-recipes/part8-03-cache-alignment"
date: 2026-04-17T09:02:00
description: "alignas를 붙였는데도 false sharing과 DMA 데이터 손실이 남는 까닭을 캐시 line 이동 횟수를 세어 보이고, 구조체에서 떨어뜨릴 필드와 붙일 필드를 정하는 순서, line 크기 확인, 컴파일 때 검사를 정리합니다."
series: "Modern Embedded Recipes"
seriesOrder: 91
tags: [recipes, cache, alignment, padding, soa]
topics: ["embedded"]
---

## 한 줄 요약

> **캐시는 한 바이트가 아니라 한 줄(line)씩 움직입니다. 그래서 구조체에서는 누가 쓰는지가 다른 필드를 떨어뜨리고, 한 루프가 함께 읽는 필드를 붙입니다.** `alignas`는 시작 주소만 맞추므로, 떨어뜨리려면 같은 line의 나머지 자리에 무엇이 들어오는지까지 정해야 합니다.

## 어떤 상황에서 쓰나

임베디드 Linux 게이트웨이에서 수신 스레드와 송신 스레드가 서로 다른 코어에서 돌고 있다고 합시다. 두 스레드는 링크마다 구조체 하나를 함께 씁니다.

```c
struct link {
    uint32_t rx;        /* RX thread adds 1 per packet */
    uint32_t tx;        /* TX thread adds 1 per packet */
    uint32_t mtu;       /* both read it per packet, written once at boot */
    char name[32];      /* for logs */
};
```

`rx`와 `tx`는 서로 다른 변수이고 두 스레드는 상대의 카운터를 건드리지 않습니다. 그런데도 두 코어는 이 구조체 때문에 서로를 기다립니다. 캐시가 필드가 아니라 line 단위로 데이터를 옮기기 때문입니다. 누군가 `rx`와 `tx`에 `alignas(64)`를 붙였지만 문제가 절반쯤 남았고, 다른 칩으로 옮기자 붙이기 전으로 돌아갔습니다.

MCU 쪽에도 닮은 사건이 있습니다. Cortex-M7에서 `alignas(32)`를 붙인 수신 버퍼로 DMA(Direct Memory Access)를 돌리는데, 버퍼와 상관없는 오류 카운터가 가끔 옛 값으로 돌아갑니다.

이 글의 질문은 하나입니다. **내 구조체에서 무엇을 떨어뜨리고 무엇을 붙여야 하며, 정렬을 붙였는데도 문제가 남는 까닭은 무엇인가.** 시간은 기계마다 다르고 잴 때마다 흔들리므로, 여기서는 line이 몇 번 움직이는지를 셉니다. 실제 시간이 얼마나 달라지는지는 [9-09](/blog/embedded/modern-recipes/part9-09-false-sharing)와 [PE 4-02](/blog/embedded/performance-engineering/part4-02-false-sharing)가 측정합니다. `alignas`와 padding의 기본 규칙은 [8-02](/blog/embedded/modern-recipes/part8-02-memory-alignment)에 있습니다.

## line이 몇 번 움직이는지 세기

코어마다 자기 캐시가 있으면 같은 line의 사본이 여러 곳에 생깁니다. 사본들이 서로 다른 값을 갖지 않도록 하드웨어가 지키는 규칙을 캐시 일관성(cache coherence)이라고 합니다. 대략 다음과 같습니다.

- 읽기만 할 때는 여러 코어가 같은 line의 사본을 함께 가질 수 있습니다.
- 한 코어가 쓰려면 그 line을 혼자 가져야 합니다. 다른 코어의 사본은 버려집니다.
- 사본을 잃은 코어가 같은 line의 아무 바이트나 다시 읽으면 line 전체를 다시 가져옵니다.

공유 문서를 한 사람만 편집할 수 있게 잠그는 것과 비슷합니다. 잠금이 문장마다가 아니라 문서마다 걸리므로, 서로 다른 문단을 고치는 두 사람도 번갈아 기다립니다. 서로 다른 변수인데 line이 같아 생기는 이 현상을 false sharing이라고 합니다.

세 규칙을 그대로 옮긴 작은 모델입니다. line마다 어느 코어가 유효한 사본을 가졌는지 비트로 적고, 필요한 권한이 없어서 line을 가져오거나 독점해야 할 때마다 `moves`를 1 올립니다. 이미 가진 사본을 혼자 쓰겠다고 요청하는 경우도 다른 코어를 거쳐야 하므로 이동 한 번으로 셉니다.

```c title="linesim.h"
#include <stddef.h>
#include <stdint.h>

/* Caches never run out of room here, so only first use and sharing move a line. */
struct linesim {
    size_t line;                        /* line size in bytes */
    unsigned long moves;
    unsigned char holders[1024];        /* one bit per core with a valid copy */
};

/* Core "core" reads or writes "size" bytes at p, inside the object at base. */
static inline void sim_touch(struct linesim *s, unsigned core, const void *base,
                             const void *p, size_t size, int write)
{
    size_t at = (size_t)((const char *)p - (const char *)base);
    unsigned char me = (unsigned char)(1u << core);

    for (size_t n = at / s->line; n <= (at + size - 1) / s->line; n++) {
        int ok = write ? s->holders[n] == me : (s->holders[n] & me) != 0;

        if (!ok)
            s->moves++;
        s->holders[n] = write ? me : (unsigned char)(s->holders[n] | me);
    }
}
```

이 모델에는 시간이 없습니다. 두 코어가 정확히 한 번씩 번갈아 접근하는 경우를 세므로, 배치끼리 비교하는 데 쓰고 "몇 배 느려진다"로 읽지 않습니다. 실제로는 한 코어가 연달아 여러 번 쓰는 동안 line이 머물러 있어 이동이 더 적을 수 있습니다. 이웃한 line을 함께 가져오는 prefetch와, 단계마다 line 크기가 다른 캐시도 이 모델에는 없습니다.

## 떨어뜨리기: 쓰는 코어가 다른 필드

패킷 하나를 처리할 때마다 수신 스레드(코어 0)는 `mtu`를 읽고 `rx`를 올리고, 송신 스레드(코어 1)는 `mtu`를 읽고 `tx`를 올립니다. 이 일을 1,000번씩 번갈아 하면서 배치만 바꿉니다.

```c title="link-count.c"
#include <stdalign.h>
#include <stdio.h>
#include "linesim.h"

struct plain { uint32_t rx, tx, mtu; char name[32]; };
struct first {                          /* alignas on the first field only */
    alignas(64) uint32_t rx;
    uint32_t tx, mtu;
    char name[32];
};
struct both {                           /* alignas on both counters */
    alignas(64) uint32_t rx;
    alignas(64) uint32_t tx;
    uint32_t mtu;
    char name[32];
};
#define GROUPED(NAME, LINE)             /* read-mostly fields get a line too */ \
    struct NAME {                       \
        alignas(LINE) uint32_t mtu;     \
        char name[32];                  \
        alignas(LINE) uint32_t rx;      \
        alignas(LINE) uint32_t tx;      \
    }
GROUPED(grouped64, 64);
GROUPED(grouped128, 128);

#define COUNT(T) do {                                                   \
    alignas(256) static struct T l;     /* the variable is aligned */   \
    printf("%-10s  sizeof %3zu  moves", #T, sizeof l);                  \
    for (size_t line = 32; line <= 128; line *= 2) {                    \
        struct linesim s = { .line = line };                            \
        for (int packet = 0; packet < 1000; packet++) {                 \
            sim_touch(&s, 0, &l, &l.mtu, sizeof l.mtu, 0);              \
            sim_touch(&s, 0, &l, &l.rx, sizeof l.rx, 1);                \
            sim_touch(&s, 1, &l, &l.mtu, sizeof l.mtu, 0);              \
            sim_touch(&s, 1, &l, &l.tx, sizeof l.tx, 1);                \
        }                                                               \
        printf("  %5lu", s.moves);                                      \
    }                                                                   \
    printf("\n");                                                       \
} while (0)

int main(void)
{
    printf("%-10s  %10s  line   32     64    128\n", "", "");
    COUNT(plain);
    COUNT(first);
    COUNT(both);
    COUNT(grouped64);
    COUNT(grouped128);
    return 0;
}
```

```bash
cc -std=c11 -Wall -Wextra link-count.c -o link-count && ./link-count
```

```text
                        line   32     64    128
plain       sizeof  44  moves   3999   3999   3999
first       sizeof  64  moves   3999   3999   3999
both        sizeof 128  moves   2002   2002   3999
grouped64   sizeof 192  moves      4      4   2001
grouped128  sizeof 384  moves      4      4      4
```

먼저 line이 64바이트인 가운데 열을 위에서 아래로 읽습니다. 아래 그림은 그중 세 배치를 line 단위로 놓은 것입니다. 같은 line 안에 주황(코어 0이 씀)과 파랑(코어 1이 씀)이 함께 있거나, 초록(읽기만 함)이 주황이나 파랑과 함께 있으면 line이 오갑니다.

![64바이트 line으로 나눈 세 배치. plain은 rx·tx·mtu·name이 한 line, both는 tx와 mtu·name이 한 line을 나눠 쓰고, grouped64는 mtu·name, rx, tx가 각각 자기 line을 가진 그림. 이동 횟수는 3999, 2002, 4](/images/blog/modern-recipes/diagrams/part8-03-link-layouts.svg)

- **`plain`은 거의 모든 접근에서 line이 움직입니다.** 상대가 방금 썼으므로 `mtu`를 읽을 때 한 번, 카운터를 쓰려고 독점할 때 또 한 번입니다. 변수에는 `alignas(256)`을 붙여 두었지만 구조체 안쪽은 그대로라 소용이 없습니다.
- **`first`는 `plain`과 같습니다.** `rx`가 line의 시작에 놓였을 뿐이고, 바로 뒤에 `tx`와 `mtu`가 따라옵니다.
- **`both`는 절반만 나아졌습니다.** 두 카운터는 떨어졌지만 `mtu`가 `tx`의 line에 남았습니다. 코어 1이 `tx`를 쓸 때마다 코어 0은 바뀐 적도 없는 `mtu`를 다시 가져옵니다. 그러면 코어 1도 다음 `tx`를 쓰기 전에 그 line을 다시 독점해야 합니다. 패킷마다 두 번씩 2,000번이고, 나머지 두 번은 처음 가져온 것입니다. 도입에서 문제가 절반쯤 남은 까닭입니다.
- **`grouped64`의 4번은 처음 가져오는 횟수입니다.** `mtu`의 line을 두 코어가 한 번씩, 카운터의 line을 각자 한 번씩 가져온 뒤로는 움직이지 않습니다.

그래서 떨어뜨리는 단위는 필드가 아니라 **쓰는 코어**입니다. 한 스레드만 쓰는 필드들은 한 line에 모아도 되고, 모두가 읽기만 하는 필드들도 한 line에 모읍니다. Linux 커널의 [false sharing 문서](https://docs.kernel.org/6.12/kernel-hacking/false-sharing.html)도 주로 읽는 필드끼리 묶고, 자주 읽는 필드와 자주 쓰는 필드를 다른 line에 두라고 권합니다.

두 코어가 같은 `rx`를 함께 올린다면 배치로는 줄지 않습니다. 정말로 공유하는 데이터이므로, 아래의 코어별 카운터처럼 데이터를 나눠야 합니다.

### `alignas`는 시작만 맞춘다

`alignas`를 어디에 붙이는지에 따라 바뀌는 것이 다릅니다. C11의 `alignas`는 변수와 필드에 붙이고(N1570 6.7.5절), C++에서는 `struct alignas(64) S`처럼 타입에도 붙입니다.

| 붙이는 자리 | 바뀌는 것 | 그대로인 것 |
|---|---|---|
| 변수 `alignas(64) uint32_t c[4];` | 배열의 시작 주소 | 원소 간격 4바이트, 배열 끝 뒤에 놓이는 이웃 |
| 첫 필드 | 구조체의 정렬과 크기. 다음 구조체와는 떨어짐 | 뒤따르는 필드의 위치 |
| 떨어뜨릴 묶음마다 그 첫 필드 | 각 묶음의 시작. 앞 묶음의 뒤는 빈칸이 됨 | 같은 묶음 안의 필드 |
| 타입 전체 (C++) | 첫 필드에 붙인 것과 같고, 배열 원소의 간격도 64의 배수 | 구조체 안의 배치 |

필드나 타입에 붙이면 구조체의 크기까지 정렬의 배수가 됩니다. 배열로 놓아도 원소마다 정렬이 맞도록 컴파일러가 끝에 padding을 넣기 때문입니다. 변수에 붙였을 때는 그런 일이 없습니다. **시작을 맞추는 것은 `alignas`이고, 끝을 채워 주는 것은 타입의 크기입니다.**

배열에서 이 차이가 크게 드러납니다. C++에서는 값 하나를 감싸는 타입을 만들어 원소마다 line을 줍니다.

```cpp title="cache-slot.hpp"
#pragma once
#include <atomic>
#include <cstddef>
#include "cacheline.h"

template<std::size_t Spacing, class T>
struct alignas(Spacing) CacheSlot {
    static_assert(Spacing != 0 && (Spacing & (Spacing - 1)) == 0,
                  "spacing must be a power of two");
    static_assert(sizeof(T) <= Spacing && alignof(T) <= Spacing,
                  "payload exceeds chosen spacing");
    T value{};
};

constexpr std::size_t kSpacing = CACHE_LINE;
using CounterSlot = CacheSlot<kSpacing, std::atomic<unsigned>>;
static_assert(sizeof(CounterSlot) == kSpacing, "slot stride");
```

`cacheline.h`는 [뒤에서](#값을-코드에-넣는-방법) 만드는 설정 헤더이고 기본값은 64입니다. `char pad[64 - sizeof(T)]`로 빈칸을 직접 넣는 코드도 흔합니다. 이 방식은 `sizeof(T)`가 64면 길이가 0인 배열이 되고, 64보다 크면 뺄셈이 큰 양수로 넘칩니다. `alignas`에 맡기면 컴파일러가 계산합니다.

C에서는 필드에 붙여 같은 결과를 얻습니다. 다음은 모든 코어가 올리는 카운터 하나를 코어별 칸으로 나눈 것입니다.

```c title="counter-shards.c"
#include <stdalign.h>
#include <stdatomic.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include "cacheline.h"

enum { COUNTER_SHARDS = 4 };
struct counter_shard { alignas(CACHE_LINE) _Atomic(uint64_t) value; };
_Static_assert(sizeof(struct counter_shard) == CACHE_LINE, "shard stride");
static struct counter_shard counters[COUNTER_SHARDS];

bool counter_add(size_t worker, uint64_t delta)
{
    if (worker >= COUNTER_SHARDS)
        return false;
    atomic_fetch_add_explicit(&counters[worker].value, delta,
                              memory_order_relaxed);
    return true;
}

uint64_t counter_sum(void)
{
    uint64_t sum = 0;
    for (size_t i = 0; i < COUNTER_SHARDS; ++i)
        sum += atomic_load_explicit(&counters[i].value, memory_order_relaxed);
    return sum;
}
```

`worker`는 호출하는 쪽이 정한 작업 스레드 번호이고 코어 번호가 아닙니다. 스케줄러가 스레드를 다른 코어로 옮겨도 칸 하나를 쓰는 스레드는 하나뿐이므로 배치는 그대로 유효합니다.

`memory_order_relaxed`는 덧셈이 빠지지 않는 것만 보장하고 다른 데이터와의 순서는 보장하지 않습니다. 그러므로 이 값을 보고 다른 데이터가 준비됐다고 판단하지 않습니다. `counter_sum()`은 칸을 하나씩 읽으므로, 다른 스레드가 올리는 중이면 서로 다른 순간의 값을 더합니다. 통계로는 충분하지만 정확한 합계가 필요하면 모든 스레드가 끝난 뒤에 읽습니다. 이 코드를 32비트 Cortex-M7용으로 컴파일하면 64비트 덧셈과 읽기가 `__atomic_fetch_add_8()`과 `__atomic_load_8()` 호출로 바뀝니다. Arm GNU Toolchain 14.2에는 그 함수가 없어 링크가 실패하므로, 그쪽에서는 `uint32_t` 카운터를 씁니다.

### 떨어뜨려도 남는 이동

생산자와 소비자가 하나씩인 SPSC(Single-Producer Single-Consumer) ring은 `head`와 `tail`을 떼어 놓는 대표적인 예입니다.

```cpp title="spsc-layout.hpp"
#pragma once
#include "cache-slot.hpp"

template<class T, std::size_t N>
struct SpscLayout {
    static_assert(N > 1, "at least two slots required");
    CacheSlot<kSpacing, std::atomic<std::size_t>> head;   // producer writes
    CacheSlot<kSpacing, std::atomic<std::size_t>> tail;   // consumer writes
    alignas(kSpacing) T buf[N]{};
};
```

같은 모델로 배열과 ring을 셉니다. 세는 프로그램 `slot-count.cpp`는 [글 뒤](#실험-환경-만들기)에 있습니다. ring은 생산자가 소비자보다 32칸 앞선 채로 4바이트 값을 1,000개 넘깁니다. `peek`은 상대의 index를 몇 개마다 읽는지입니다. 1이면 값마다 읽고, 32면 한 번 읽은 값을 지역 변수에 두었다가 32개마다 다시 읽습니다.

```bash
c++ -std=c++17 -Wall -Wextra slot-count.cpp -o slot-count && ./slot-count
```

```text
array  plain 4000  slots 4
ring   peek  1  packed 4124  split 4126
ring   peek 32  packed 2364  split 255
```

변수만 정렬한 배열은 4,000번 모두 움직였고, 원소마다 line을 준 배열은 처음 네 번뿐입니다.

ring의 결과는 뜻밖입니다. 이 모델처럼 두 코어가 정확히 번갈아 움직이면, 값마다 상대의 index를 읽을 때 `head`와 `tail`을 떼어도 줄지 않습니다. 상대가 방금 쓴 index를 매번 읽으니 그 line은 어디에 있든 건너와야 합니다. 상대의 index를 32개마다 읽으면 붙인 배치는 2,364번, 떼어 놓은 배치는 255번입니다. 실제 코어는 이렇게 맞물려 움직이지 않으므로 값마다 읽는 ring은 떼어 놓을 필요가 없다는 뜻은 아닙니다. [9-01의 측정](/blog/embedded/modern-recipes/part9-01-lock-free-ring)에서는 그런 ring도 다섯 번 중 네 번은 떼어 놓은 쪽이 빨랐습니다.

실제 코드는 개수를 세지 않습니다. 저장해 둔 상대의 index로 보아 ring이 가득 찼거나 비어 보일 때만 다시 읽습니다. 정말로 32개마다만 읽으면 값이 10개 온 뒤 멈췄을 때 소비자가 그 값을 보지 못합니다. ring이 늘 비어 있으면 소비자는 매번 다시 읽어야 하므로 이득도 표만큼 크지 않습니다.

두 결과를 합치면 배치는 **필요 없는 이동**만 없애고, 실제로 주고받는 데이터의 이동은 접근을 줄여야 없어집니다. 값이 상대에게 올바른 순서로 보이게 하는 일은 배치와 별개이며 이것도 9-01이 다룹니다.

## line 크기는 칩이 정한다

처음 표를 가로로 읽으면 두 번째 까닭이 보입니다. `alignas(64)`로 만든 `grouped64`는 32와 64바이트 line에서 4번이지만, 128바이트 line에서는 2,001번입니다. `mtu`와 `rx`가 64바이트 떨어져 있어도 128바이트짜리 한 줄에 함께 들어가기 때문입니다. `both`는 128에서 아예 `plain`과 같아집니다. 도입에서 다른 칩으로 옮기자 붙이기 전으로 돌아간 일이 이것입니다.

반대로 line이 32바이트인 칩에서는 동작은 맞고 메모리만 더 씁니다. 간격이 실제 line과 같거나 크면 두 묶음은 한 line에 들어가지 않습니다. 작으면 일부 필드가 다시 같은 line에 들어가, `grouped64`의 2,001번처럼 문제가 덜 풀리거나 `both`처럼 원래대로 돌아갑니다.

### 크기 알아내기

| 대상 | 확인하는 곳 | 값 |
|---|---|---|
| Cortex-M7 | TRM의 `CTR`과 `CCSIDR`, CMSIS의 `__SCB_DCACHE_LINE_SIZE` | 32바이트로 고정 |
| Cortex-A, Linux 사용자 프로그램 | sysfs의 `coherency_line_size`, `CTR_EL0` | 칩마다 다름 |
| arm64 Linux 커널 코드 | `____cacheline_aligned` | 컴파일 때 64로 고정 |
| Apple M2 Pro, macOS | `sysctl hw.cachelinesize` | 128바이트 |

Cortex-M7의 값은 [CMSIS 6.1.0 헤더 43~45행](https://github.com/ARM-software/CMSIS_6/blob/v6.1.0/CMSIS/Core/Include/m-profile/armv7m_cachel1.h#L43-L45)에 있습니다. 레지스터에서도 같은 값이 나옵니다. [Cortex-M7 TRM(Technical Reference Manual)](https://documentation-service.arm.com/static/5e906dc68259fe2368e2abbe)의 `CTR`(`0xE000ED7C`)은 `0x8303C003`이고, bit 19~16의 `DminLine`이 3입니다. 단위가 4바이트 워드의 log2이므로 4 × 2³ = 32바이트입니다. QEMU 11.2.0의 Cortex-M7은 캐시를 흉내 내지 않고 이 레지스터도 0으로 읽히므로, 값은 보드나 문서에서 확인합니다.

Linux에서는 sysfs를 먼저 봅니다.

```bash
grep . /sys/devices/system/cpu/cpu0/cache/index*/coherency_line_size
```

가상 머신이나 캐시 정보가 빠진 Device Tree에서는 이 파일이 없을 수 있습니다. 그때는 AArch64의 `CTR_EL0`를 읽습니다. 아래 프로그램은 빌드할 때 정한 값이 레지스터가 알려 주는 값보다 작은지도 함께 검사합니다. Linux에서 실행합니다. macOS는 이 명령을 허용하지 않아 프로그램이 죽습니다.

```c title="line-size.c"
#include <stdint.h>
#include <stdio.h>
#include "cacheline.h"

int main(void)
{
    uint64_t ctr;

    __asm__("mrs %0, ctr_el0" : "=r"(ctr));
    unsigned smallest = 4u << ((ctr >> 16) & 0xF);  /* DminLine */
    unsigned cwg = (ctr >> 24) & 0xF;               /* 0: not reported */
    unsigned largest = cwg ? 4u << cwg : 128;       /* same fallback as Linux v6.12 */

    printf("CTR_EL0 0x%08lx  smallest line %u  write-back granule %u  built for %d\n",
           (unsigned long)ctr, smallest, largest, CACHE_LINE);
    return largest > CACHE_LINE || smallest > CACHE_LINE;
}
```

Debian 13 arm64 가상 머신에서 실행한 결과입니다.

```bash
gcc -std=gnu11 line-size.c -o line-size && ./line-size
```

```text
CTR_EL0 0x9444c004  smallest line 64  write-back granule 64  built for 64
```

두 값의 뜻이 다릅니다. `DminLine`은 여러 데이터 캐시 가운데 **가장 작은** line이라, 떨어뜨릴 간격으로 쓰기에는 모자랄 수 있습니다. `CWG`(Cache Writeback Granule)는 수정된 line 하나가 밀려날 때 덮어쓸 수 있는 메모리의 최대 크기입니다. 칩이 이 값을 알리지 않으면 0이고, 그때 위 프로그램은 128로 봅니다. Linux 커널의 `cache_line_size()`도 sysfs에 보이는 값이 있으면 그중 가장 큰 것을, 없으면 `CWG`를, 그것도 0이면 128을 씁니다([cacheinfo.c 15~21행](https://github.com/torvalds/linux/blob/v6.12/arch/arm64/kernel/cacheinfo.c#L15-L21), [cache.h 79~84행](https://github.com/torvalds/linux/blob/v6.12/arch/arm64/include/asm/cache.h#L79-L84)). `getconf LEVEL1_DCACHE_LINESIZE`는 arm64 glibc에서 `DminLine`을 돌려줍니다([sysconf.c 44~46행](https://github.com/bminor/glibc/blob/glibc-2.41/sysdeps/unix/sysv/linux/aarch64/sysconf.c#L44-L46)).

> ⚠️ 이 가상 머신은 M2 Pro 위에서 돕니다. macOS는 같은 칩을 128바이트라고 하고, [9-09의 측정](/blog/embedded/modern-recipes/part9-09-false-sharing)에서도 64바이트 간격은 모자랐습니다. 레지스터 값만으로는 떼어 놓을 간격을 보장할 수 없습니다. 성능이 중요한 구조체는 제품 하드웨어에서 간격을 바꿔 가며 재서 확정합니다.

커널 매크로 `____cacheline_aligned`는 arm64에서 64로 고정된 `L1_CACHE_BYTES`를 따릅니다([linux/cache.h 13행과 67행](https://github.com/torvalds/linux/blob/v6.12/include/linux/cache.h#L13), [asm/cache.h 8~9행](https://github.com/torvalds/linux/blob/v6.12/arch/arm64/include/asm/cache.h#L8-L9)). `_in_smp`가 붙은 변종은 코어가 하나인 커널 설정(`CONFIG_SMP` 없음)에서 정렬을 하지 않습니다. 같은 arm64 헤더가 DMA에 쓸 할당의 최소 정렬은 128로 따로 둡니다(28~35행). 간격이 모자랄 때 false sharing은 느려지는 데 그치지만, DMA 버퍼는 CPU가 옛 데이터를 보게 되기 때문입니다.

### 값을 코드에 넣는 방법

구조체의 배치는 컴파일할 때 정해지므로, 실행 중에 읽은 값으로 바꿀 수 없습니다. 제품마다 빌드 옵션으로 넣고 한 헤더에서만 받습니다.

```c title="cacheline.h"
#ifndef CACHELINE_H
#define CACHELINE_H

/* Bytes that must not be shared. Set it per product: -DCACHE_LINE=128 */
#ifndef CACHE_LINE
#define CACHE_LINE 64
#endif

#if CACHE_LINE < 32 || (CACHE_LINE & (CACHE_LINE - 1)) != 0
#error "CACHE_LINE must be a power of two, at least 32"
#endif

#endif
```

바이너리 하나로 여러 칩을 지원하면 그중 가장 큰 값을 씁니다. 그리고 `line-size.c`의 검사를 프로그램 시작 부분에 넣으면, 레지스터가 알려 주는 값보다 작게 빌드한 바이너리를 걸러 냅니다. 통과했다고 간격이 충분하다는 뜻은 아닙니다. 앞의 가상 머신에서는 128이 필요한 칩인데도 64로 빌드한 것이 통과했습니다.

C++17의 `std::hardware_destructive_interference_size`는 실행 중인 CPU의 값이 아니라 컴파일러가 정한 상수입니다. GCC 14.2의 [`destructive-interference-size` 설명](https://gcc.gnu.org/onlinedocs/gcc-14.2.0/gcc/Optimize-Options.html)에 따르면 여러 칩을 묶은 대상에서는 큰 쪽 값을 고릅니다. GCC 14.2로 arm64용 프로그램을 만들어 출력하면 256이 나왔습니다. 표준 라이브러리가 이 상수를 제공하는지는 `__cpp_lib_hardware_interference_size` 매크로로 확인합니다. 컴파일러 옵션이 바뀌면 값도 바뀔 수 있으므로, 여러 바이너리가 함께 쓰는 구조체에는 `CACHE_LINE`처럼 프로젝트가 정한 값을 씁니다.

### 메모리 비용 계산하기

떨어뜨리는 비용은 묶음마다 line의 배수로 올림해 더하면 나옵니다. `struct link`는 읽는 묶음이 36바이트, 카운터 묶음이 4바이트씩 둘입니다.

| line | 읽는 묶음 | `rx` | `tx` | 합계 | 링크 100개 |
|---:|---:|---:|---:|---:|---:|
| 떨어뜨리지 않음 | 36 | 4 | 4 | 44바이트 | 4,400바이트 |
| 32 | 64 | 32 | 32 | 128바이트 | 12,800바이트 |
| 64 | 64 | 64 | 64 | 192바이트 | 19,200바이트 |
| 128 | 128 | 128 | 128 | 384바이트 | 38,400바이트 |

임베디드 Linux에서 링크 몇 개라면 무시할 만하지만, 원소가 수천 개인 배열이라면 캐시와 TLB에 올라갈 자리까지 padding이 차지합니다. 다음 두 경우에는 비용을 치를 이유가 없습니다.

- **자주 쓰는 필드와 이웃하지 않는 데이터.** 모두가 읽기만 하는 설정끼리 모여 있거나, 한 스레드만 만지는 객체가 다른 스레드의 데이터와 line을 나누지 않는 경우입니다. 앞의 `mtu`처럼 읽기만 하는 필드라도 남이 쓰는 카운터 옆에 있으면 떼어야 합니다.
- **코어가 하나인 MCU.** 다른 코어의 캐시가 없으므로 false sharing도 없습니다. Cortex-M7에서 떼어 놓을 곳은 DMA 버퍼입니다.

## 붙이기: 한 루프가 함께 읽는 필드

지금까지는 여러 코어가 다투는 경우였습니다. 코어 하나가 배열을 훑을 때는 반대로 생각합니다. line을 가져올 때마다 쓸모없는 바이트가 함께 따라오므로, 루프가 쓰는 필드를 빽빽하게 모을수록 가져올 line이 줄어듭니다.

센서 128개에서 경보를 찾는 루프를 봅시다. 필요한 것은 `value`와 `limit`인데, 이름과 보정값이 같은 구조체에 있어 원소 간격이 108바이트입니다. 자주 쓰는 필드(hot)와 드물게 쓰는 필드(cold)를 두 배열로 나누면 간격이 12바이트로 줄어듭니다.

```cpp title="hot-cold.hpp"
#pragma once
#include <cstddef>
#include <cstdint>

constexpr std::size_t kSensors = 128;

struct Sensor {                         // everything in one struct
    char name[32];
    float calibration[16];
    std::uint32_t value, limit, flags;
};

struct SensorHot  { std::uint32_t value, limit, flags; };
struct SensorCold { char name[32]; float calibration[16]; };
struct SensorTable {                    // the same index is the same sensor
    alignas(128) SensorHot hot[kSensors]{};
    alignas(128) SensorCold cold[kSensors]{};
};
```

`hot`을 구조체 앞쪽으로 옮기기만 해서는 효과가 없습니다. 다음 원소까지의 간격이 그대로이기 때문입니다. 나눈 뒤에는 정렬하거나 지울 때 두 배열을 함께 움직여야 index가 어긋나지 않습니다.

이 방법을 끝까지 밀면 필드마다 배열을 하나씩 두게 됩니다. 구조체의 배열을 AoS(Array of Structures), 필드별 배열의 묶음을 SoA(Structure of Arrays)라고 합니다. 아래는 같은 입자 데이터를 두 가지로 놓고 `x`만 갱신하는 코드입니다.

```cpp title="particle-layout.hpp"
#pragma once
#include <cstddef>

constexpr std::size_t kParticles = 128;
struct Particle { float x, y, z, vx, vy, vz, mass; };
struct ParticleSoa {
    alignas(64) float x[kParticles]{};
    alignas(64) float y[kParticles]{};
    alignas(64) float z[kParticles]{};
    alignas(64) float vx[kParticles]{};
    alignas(64) float vy[kParticles]{};
    alignas(64) float vz[kParticles]{};
    alignas(64) float mass[kParticles]{};
};

inline void advance_aos(Particle (&p)[kParticles], float dt) {
    for (std::size_t i = 0; i < kParticles; ++i) p[i].x += p[i].vx * dt;
}
inline void advance_soa(ParticleSoa& p, float dt) {
    for (std::size_t i = 0; i < kParticles; ++i) p.x[i] += p.vx[i] * dt;
}
```

이번에는 직접 만든 모델 대신 Valgrind의 Cachegrind로 셉니다. Cachegrind는 컴파일된 프로그램의 메모리 접근을 하나씩 따라가며 정해 준 크기의 캐시를 흉내 냅니다. `scan`은 번호로 고른 작업 하나만 계측하고, 0번은 아무 일도 하지 않는 기준입니다. 소스는 [글 뒤](#실험-환경-만들기)에 있습니다.

```bash
g++ -std=c++17 -O2 scan.cpp -o scan
misses() {
  valgrind --tool=cachegrind --cache-sim=yes --instr-at-start=no \
    --D1=32768,8,64 --LL=1048576,16,64 --cachegrind-out-file=/dev/null \
    ./scan $1 2>&1 | awk '/D1  misses/ { print $4 }'
}
for t in 1 2 3 4 5 6; do echo "$t: $(($(misses $t) - $(misses 0)))"; done
```

```text
1: 136
2: 24
3: 56
4: 16
5: 2
6: 7
```

| 번호와 작업 | 배치 | 원소마다 쓰는 바이트 | 가져온 64바이트 line |
|---|---|---:|---:|
| 1. 경보 찾기, 센서 128개 | 한 구조체 | 8 | 136 |
| 2. 경보 찾기, 센서 128개 | hot/cold 분리 | 8 | 24 |
| 3. `x` 갱신, 입자 128개 | AoS | 8 | 56 |
| 4. `x` 갱신, 입자 128개 | SoA | 8 | 16 |
| 5. 입자 하나의 필드 7개 모두 읽기 | AoS | 28 | 2 |
| 6. 입자 하나의 필드 7개 모두 읽기 | SoA | 28 | 7 |

결과는 손으로도 계산됩니다. 처음부터 끝까지 훑는 루프에서 간격이 line보다 작으면 배열 전체의 크기를 line 크기로 나눕니다. AoS는 128 × 28 ÷ 64 = 56, SoA는 배열 두 개라 2 × 128 × 4 ÷ 64 = 16입니다. 간격이 line보다 크면 원소마다 하나 이상입니다. 센서 구조체는 원소마다 한 line이고, `value`와 `limit`이 경계에 걸친 8개에서 하나씩 더 들어 136입니다. 5번이 한 line이 아니라 둘인 것도 고른 입자의 28바이트가 line 경계에 걸쳤기 때문입니다.

5번과 6번은 반대 결과입니다. **배열을 훑으며 일부 필드만 쓰면 SoA나 hot/cold 분리가, 한 원소를 골라 모든 필드를 쓰면 AoS가 line을 적게 가져옵니다.** 두 접근이 섞여 있다면 훑는 루프가 쓰는 필드만 hot 배열로 빼는 2번이 무난한 출발점입니다. SoA는 같은 필드가 이어져 있어 SIMD 명령으로 읽기에도 맞습니다. 이어진 배열을 벡터 명령으로 읽는 루프는 [8-07](/blog/embedded/modern-recipes/part8-07-simd)에 있습니다.

Cachegrind가 센 것도 흉내 낸 캐시가 가져온 line의 수이지 시간이 아닙니다. 136과 24의 비율을 빨라지는 배수로 읽지 않습니다. 시간으로 잰 결과와 prefetch는 [PE 2-07](/blog/embedded/performance-engineering/part2-07-cache-line)에 있습니다.

붙이기와 떨어뜨리기가 부딪칠 때도 있습니다. 여러 코어가 `hot` 배열의 이웃한 원소를 동시에 쓰면 붙여 둔 것이 false sharing이 됩니다. 이때는 원소마다 padding을 넣기 전에 코어마다 이어진 구간을 맡깁니다. 그러면 다투는 곳이 구간의 경계로 줄어들고, 구간의 길이를 원소 크기와 line의 공배수로 잡으면 그것도 사라집니다. 12바이트 원소와 64바이트 line이라면 192바이트, 곧 16개 단위입니다.

## DMA에서는 line 전체의 소유권 관리하기

마지막은 다른 코어가 아니라 DMA 장치와 line을 나눠 쓰는 경우입니다. 코어가 하나인 MCU에서도 생기고, 느려지는 데 그치지 않고 값이 사라집니다.

Cortex-M7은 write-back, write-allocate로 설정한 메모리(SRAM 영역의 기본값)에서 CPU가 쓴 값을 캐시 line에 모아 두었다가, 그 line을 비울 때 RAM으로 내보냅니다. 아직 내보내지 않은 line을 dirty라고 합니다. DMA는 캐시를 거치지 않고 RAM에 바로 쓰므로, 소프트웨어가 두 가지 명령으로 맞춥니다. invalidate는 캐시의 line을 버리고, clean은 dirty line을 RAM에 씁니다. 둘 다 바이트가 아니라 **line 전체**에 작용합니다.

도입의 수신 버퍼를 그대로 만들어 주소를 봅니다.

```c title="rx-neighbour.c"
#include <stdalign.h>
#include <stdint.h>

uint32_t rx_errors;                     /* counted by an interrupt */
alignas(32) uint8_t rx_buf[65];         /* start aligned, size not */

int main(void) { return 0; }
```

```bash
arm-none-eabi-gcc -std=c11 -mcpu=cortex-m7 -mthumb -O2 rx-neighbour.c \
  board.c --specs=rdimon.specs -T board.ld -o rx-neighbour.elf
arm-none-eabi-nm -n -S rx-neighbour.elf | grep rx_
```

```text
200006c0 00000041 B rx_buf
20000704 00000004 B rx_errors
```

`rx_buf`는 32의 배수에서 시작합니다. 하지만 크기가 65(`0x41`)라 마지막 바이트는 `0x20000700`에 있고, `rx_errors`는 `0x20000704`입니다. 둘이 `0x20000700`부터 시작하는 line을 함께 씁니다. 앞의 배열과 같은 이유입니다. 변수에 붙인 `alignas`는 시작만 맞추고, 끝의 남은 자리에는 컴파일러나 링커가 다른 변수를 놓습니다. 이 예제도 `-O0`으로 빌드하면 순서가 바뀌어 우연히 떨어집니다.

주소는 실험용 링커 스크립트의 것입니다. STM32H743이라면 `0x20000000`은 캐시를 거치지 않는 DTCM이므로, 캐시를 거치는 SRAM에 버퍼가 있을 때의 이야기입니다.

### 나눠 쓴 line은 어느 쪽으로도 구할 수 없다

QEMU는 캐시를 흉내 내지 않으므로 이 문제를 재현하지 못합니다. 대신 32바이트 line 네 개짜리 캐시를 C로 옮겨 순서를 따라갑니다. RAM의 버퍼에는 옛 값 `x`가 있고, DMA가 `D` 65개를 쓰는 동안 인터럽트가 `rx_errors`를 7에서 8로 올립니다. 아래는 수신 한 번의 순서이고, 전체 소스 `dma-line.c`는 [글 뒤](#실험-환경-만들기)에 있습니다.

```c
/* from dma-line.c */
maintain(before, RX);
memset(ram, 'D', LINE);             /* DMA writes the first 32 bytes */
evict(0);                           /* the cache needs room */
fill(1);                            /* speculative linefill */
cpu_write(errors_at, (unsigned char)(cpu_read(errors_at) + 1));
memset(ram + LINE, 'D', RX - LINE); /* DMA writes the rest and stops */
maintain(after, RX);
```

`evict()`와 `fill()`은 CPU가 버퍼를 건드리지 않아도 일어나는 일입니다. 캐시는 자리가 모자라면 dirty line을 RAM에 쓰며 비우고, Cortex-M7은 명령이 시키지 않은 line도 추측으로 미리 읽어 올 수 있습니다(Cortex-M7 TRM 5.2절).

```bash
cc -std=c11 -Wall -Wextra dma-line.c -o dma-line && ./dma-line
```

```text
shared, inv / inv              rx[0] D  rx[32] D  rx[64] D  errors 7
shared, inv / clean+inv        rx[0] D  rx[32] D  rx[64] x  errors 8
own lines, none / inv          rx[0] x  rx[32] D  rx[64] D  errors 8
own lines, inv / none          rx[0] D  rx[32] x  rx[64] D  errors 8
own lines, inv / inv           rx[0] D  rx[32] D  rx[64] D  errors 8
```

`/`의 앞은 DMA를 시작하기 전, 뒤는 DMA가 끝난 뒤의 캐시 명령입니다. 맞는 결과는 모두 `D`이고 `errors`가 8입니다. 먼저 `shared` 두 줄을 봅니다.

![rx의 마지막 바이트와 errors가 함께 든 line. DMA가 끝나면 RAM은 D와 7, 캐시는 x와 8이다. invalidate하면 D와 7이 남아 카운터를 잃고, clean+invalidate하면 x와 8이 남아 받은 바이트를 잃는 그림](/images/blog/modern-recipes/diagrams/part8-03-dma-boundary.svg)

인터럽트가 `rx_errors`를 올리려고 line을 캐시로 가져올 때, DMA가 아직 쓰지 않은 `rx[64]`의 옛 값 `x`도 함께 들어왔습니다. 그 뒤 DMA는 RAM에만 `D`를 씁니다. 그래서 RAM에는 새 수신 바이트가, 캐시에는 새 카운터가 있습니다. 명령은 line을 통째로 다루므로 한쪽을 고르면 다른 쪽을 잃습니다. invalidate는 카운터를 7로 되돌리고, clean은 받은 바이트를 옛 값으로 덮습니다. 도입의 오류 카운터가 가끔만 옛 값으로 돌아가는 것은 새 값이 아직 캐시에만 있을 때 invalidate가 겹쳐야 하기 때문입니다.

**write-back으로 캐시되는 메모리에서 DMA 도중 CPU가 이웃 변수를 쓴다면, 어느 명령도 둘 다 살리지 못합니다.** 그 line이 완료 전에 밀려나면 invalidate만 써도 받은 바이트를 잃습니다. 버퍼가 line을 혼자 쓰게 하거나, 뒤에서 볼 것처럼 그 영역의 캐시를 끕니다. `SCB_InvalidateDCache_by_Addr()`에 정확한 길이 65를 넘겨도 소용이 없습니다. 함수가 범위에 걸친 line을 모두 버립니다([CMSIS 6.1.0 356~375행](https://github.com/ARM-software/CMSIS_6/blob/v6.1.0/CMSIS/Core/Include/m-profile/armv7m_cachel1.h#L356-L375)).

아래 세 줄은 버퍼가 자기 line을 혼자 쓰는 경우입니다. 배치가 맞아도 명령 하나를 빠뜨리면 여전히 깨집니다.

- **시작 전의 invalidate를 빠뜨리면** 전에 CPU가 써 둔 dirty line이 DMA 도중에 밀려나면서 이미 받은 데이터를 덮습니다(`rx[0]`이 `x`).
- **끝난 뒤의 invalidate를 빠뜨리면** DMA 도중에 추측으로 읽어 둔 옛 값이 캐시에 남아 CPU가 그것을 읽습니다(`rx[32]`가 `x`).

### 시작과 크기를 함께 맞춘 버퍼

실제 코드에서는 저장 공간의 크기를 line의 배수로 올립니다. 필요한 65바이트를 96바이트로 올리면 이웃이 들어올 자리가 없습니다.

```c title="dma-cache-storage.c"
/* include the device header here, e.g. stm32h7xx.h */
#include <stdalign.h>
#include <stdint.h>

enum { M7_LINE = 32, RX_BYTES = 65 };
enum { RX_STORAGE = ((RX_BYTES + M7_LINE - 1) / M7_LINE) * M7_LINE };
alignas(M7_LINE) static uint8_t dma_rx[RX_STORAGE];
_Static_assert(sizeof(dma_rx) % M7_LINE == 0, "whole cache lines");

void rx_before_dma(void)
{
    SCB_InvalidateDCache_by_Addr(dma_rx, (int32_t)sizeof(dma_rx));
}

void rx_after_dma_complete(void)
{
    SCB_InvalidateDCache_by_Addr(dma_rx, (int32_t)sizeof(dma_rx));
}
```

`SCB_InvalidateDCache_by_Addr()`는 칩 벤더의 헤더가 포함하는 CMSIS에 있습니다. 부르는 쪽이 지킬 것은 세 가지입니다.

1. `rx_before_dma()`는 버퍼의 옛 내용을 버려도 될 때 부릅니다. 그 뒤 완료될 때까지 CPU는 버퍼에 손대지 않습니다.
2. `rx_after_dma_complete()`는 DMA가 실제로 멈춘 뒤에 부릅니다. 오류나 취소로 끝난 전송도 장치가 멈춘 것을 확인한 다음입니다.
3. 보내는 버퍼는 방향이 반대입니다. CPU가 다 쓴 뒤 `SCB_CleanDCache_by_Addr()`로 RAM에 내보내고 DMA를 시작합니다.

버퍼를 구조체의 필드로 둔다면 버퍼와 그 다음 필드에 모두 `alignas(32)`를 붙입니다. 그러면 65바이트 뒤가 빈칸이 됩니다. `malloc()`으로 받은 구조체에서는 이 정렬이 지켜지지 않으므로 `aligned_alloc()`이나 정적 변수를 씁니다.

DMA 방향마다 필요한 명령의 순서와 근거는 [2-06](/blog/embedded/modern-recipes/part2-06-arm-cache#dma-방향별-순서)이 자세히 다룹니다. 버퍼를 장치가 닿는 RAM에 놓는 방법과 MPU로 캐시를 끄는 방법, Linux의 DMA API는 [8-04](/blog/embedded/modern-recipes/part8-04-dma-allocator)에 있습니다. DMA 영역의 캐시를 끄면 invalidate와 clean은 필요 없지만, 전송이 끝났는지는 여전히 확인해야 합니다. 캐시를 켠 뒤에 영역의 속성을 바꾼다면 그 전에 `SCB_CleanInvalidateDCache()`를 부릅니다. 부트로더가 캐시를 켜 둔 경우도 마찬가지입니다.

## 구조체 하나를 점검하는 순서

지금까지의 판단을 구조체 하나에 적용하는 순서입니다.

1. **필드마다 누가 쓰는지 적습니다.** 코어(스레드), DMA, 아무도 쓰지 않음(읽기 위주)으로 나눕니다.
2. **DMA가 쓰는 필드는 무조건 떼어 냅니다.** 시작과 크기를 모두 line의 배수로 맞춥니다. 느려지는 문제가 아니라 데이터가 깨지는 문제입니다.
3. **서로 다른 코어가 자주 쓰는 필드를 다른 묶음에 넣습니다.** 읽기 위주 필드도 자기 묶음을 갖습니다. 한 코어만 쓰는 필드끼리는 한 묶음입니다. 여러 코어가 함께 쓰는 필드는 떼어 놓아도 줄지 않으므로 `counter-shards.c`처럼 데이터를 나눕니다.
4. **배열이면 훑는 루프가 쓰는 필드를 봅니다.** 원소 크기에 비해 적게 쓰면 hot/cold로 나눕니다.
5. **크기를 계산해 개수를 곱합니다.** 감당할 수 없으면 3번에서 드물게 쓰는 필드를 도로 합칩니다.
6. **배치를 컴파일 때 검사로 묶습니다.** 다음에 필드를 추가하는 사람은 이 이유를 모릅니다.

처음의 `struct link`에 1~3번을 적용하고 6번의 검사를 붙인 결과입니다.

```c title="link.h"
#include <assert.h>
#include <stdalign.h>
#include <stddef.h>
#include <stdint.h>
#include "cacheline.h"

/* a comes before b, and the last byte of a is on an earlier line than b. */
#define ON_SEPARATE_LINES(T, a, b)                                      \
    static_assert((offsetof(T, a) + sizeof(((T *)0)->a) - 1) / CACHE_LINE \
                  < offsetof(T, b) / CACHE_LINE, #a " and " #b " share a line")

struct link {
    /* read by both threads, written at boot */
    alignas(CACHE_LINE) uint32_t mtu;
    char name[32];
    /* written by the RX thread */
    alignas(CACHE_LINE) uint32_t rx;
    /* written by the TX thread */
    alignas(CACHE_LINE) uint32_t tx;
};
static_assert(alignof(struct link) % CACHE_LINE == 0, "link must start on a line");
ON_SEPARATE_LINES(struct link, name, rx);
ON_SEPARATE_LINES(struct link, rx, tx);
```

offset만 비교해서는 부족하고 `alignof` 검사도 필요합니다. 구조체가 line 중간에서 시작하면 offset으로 계산한 경계가 실제 경계와 어긋나기 때문입니다. C++에서도 이 헤더를 그대로 쓸 수 있습니다.

### CI에 넣을 검사

검사가 실제로 막는지 확인합니다. 누군가 `tx`의 `alignas`를 지웠을 때와, `alignas(CACHE_LINE)` 대신 64를 박아 넣고 128바이트 제품으로 빌드했을 때입니다.

```bash
echo '#include "link.h"' > check.c
( for line in 32 64 128; do
    gcc -std=c11 -DCACHE_LINE=$line -fsyntax-only check.c || exit 1
    echo "$line ok"
  done )

sed 's/alignas(CACHE_LINE) uint32_t tx/uint32_t tx/' link.h > bad.h
echo '#include "bad.h"' | gcc -std=c11 -I. -fsyntax-only -x c - 2>&1 | grep error
sed 's/alignas(CACHE_LINE)/alignas(64)/' link.h > bad.h
echo '#include "bad.h"' | gcc -std=c11 -DCACHE_LINE=128 -I. -fsyntax-only -x c - 2>&1 | grep error
```

```text
32 ok
64 ok
128 ok
bad.h:9:5: error: static assertion failed: "rx and tx share a line"
bad.h:21:1: error: static assertion failed: "link must start on a line"
bad.h:9:5: error: static assertion failed: "name and rx share a line"
```

괄호로 묶은 반복문을 CI에 넣습니다. 하나라도 실패하면 `exit 1`이 반복을 멈추고 단계를 실패로 끝냅니다. `|| exit 1` 없이 이어 쓰면 마지막 값의 결과만 남아 앞의 실패가 묻힙니다. 제품이 쓰는 `CACHE_LINE`마다 한 번씩 컴파일하면, 숫자를 박아 넣은 구조체가 다음 칩에서 드러나기 전에 걸립니다.

이 검사는 이름을 적은 두 필드만 봅니다. `tx` 뒤에 수신 스레드가 쓰는 필드를 넣으면 그대로 통과하므로, 필드를 추가할 때는 쓰는 쪽을 적은 주석을 보고 묶음을 고르고 검사도 한 줄 더합니다. `malloc()`으로 받은 객체나 `#pragma pack`으로 감싼 구조체 안에서는 시작 주소가 어긋나도 통과합니다. C++에서는 `CacheSlot`을 상속하거나 `[[no_unique_address]]`를 붙이면 빈칸에 다른 필드가 들어올 수 있으므로 일반 멤버로 둡니다.

이미 있는 구조체를 살펴볼 때는 `pahole`이 편합니다. 디버그 정보(`-g`)를 읽어 필드의 offset과 빈칸, line의 경계를 보여 줍니다. `-c`로 line 크기를 바꿀 수 있습니다.

```bash
gcc -std=c11 -g -c link-count.c
pahole -C both link-count.o 2>/dev/null
```

```text
struct both {
	uint32_t                   rx __attribute__((__aligned__(64))); /*     0     4 */

	/* XXX 60 bytes hole, try to pack */

	/* --- cacheline 1 boundary (64 bytes) --- */
	uint32_t                   tx __attribute__((__aligned__(64))); /*    64     4 */
	uint32_t                   mtu;                  /*    68     4 */
	char                       name[32];             /*    72    32 */

	/* size: 128, cachelines: 2, members: 4 */
	/* sum members: 44, holes: 1, sum holes: 60 */
	/* padding: 24 */
	/* forced alignments: 2, forced holes: 1, sum forced holes: 60 */
} __attribute__((__aligned__(64)));
```

`tx`와 `mtu`가 같은 line에 있는 것이 `cacheline 1 boundary` 아래에 바로 보입니다. 앞에서 2,002번을 만든 자리입니다.

DMA 버퍼는 최종 ELF에서도 확인합니다. 시작 주소와 크기가 둘 다 32의 배수인지 봅니다.

```bash
arm-none-eabi-nm -S rx-neighbour.elf | awk '$4 == "rx_buf" || $4 == "dma_rx" { print $4, $1, $2 }' | {
  bad=0 seen=0
  while read -r name addr size; do
    seen=1
    if [ $((0x$addr % 32)) -ne 0 ] || [ $((0x$size % 32)) -ne 0 ]; then
      echo "$name: address 0x$addr size 0x$size, not whole lines"; bad=1
    fi
  done
  [ $seen -eq 1 ] && [ $bad -eq 0 ]     # fail if misaligned or not found
}
```

```text
rx_buf: address 0x200006c0 size 0x00000041, not whole lines
```

마지막 줄 덕분에 이 명령도 종료 코드 1로 끝납니다. 버퍼 이름이 바뀌어 하나도 찾지 못했을 때도 실패합니다.

정적 검사는 배치가 의도대로인지만 알려 줍니다. 그 배치로 실제로 빨라졌는지는 [9-09](/blog/embedded/modern-recipes/part9-09-false-sharing)처럼 제품에서 잽니다.

## 실험 환경 만들기

모델과 C++ 예제는 Apple clang 21.0.0과 Debian의 GCC 14.2에서, Cachegrind와 `pahole`은 Debian 13 arm64의 Valgrind 3.24.0과 pahole 1.30으로 돌렸습니다. `rx-neighbour.c`는 newlib이 든 Arm GNU Toolchain 14.2.Rel1로 빌드하고, 함께 쓰는 `board.h`, `board.c`, `board.ld`는 [8-02의 실험 환경](/blog/embedded/modern-recipes/part8-02-memory-alignment#실험-환경-만들기)에 있는 파일입니다. 다른 파일은 모두 이 글에 있고, 한 디렉터리에 둡니다.

```bash
sudo apt-get install gcc g++ valgrind pahole      # Debian 13
```

<details>
<summary>배열과 ring을 센 프로그램 <code>slot-count.cpp</code></summary>

```cpp title="slot-count.cpp"
#include <cstdio>
#include "linesim.h"
#include "spsc-layout.hpp"

struct PackedRing {
    std::atomic<std::size_t> head, tail;
    unsigned buf[64];
};

template<class Array>
static unsigned long four_cores(const Array& a) {
    linesim s{};
    s.line = 64;
    for (int i = 0; i < 1000; ++i)
        for (unsigned core = 0; core < 4; ++core)
            sim_touch(&s, core, &a, &a[core], sizeof(unsigned), 1);
    return s.moves;
}

template<class Ring>
static unsigned long ring(const Ring& r, int peek) {
    linesim s{};
    s.line = 64;
    for (int i = 0; i < 1000; ++i) {
        if (i % peek == 0) sim_touch(&s, 0, &r, &r.tail, sizeof(std::size_t), 0);
        sim_touch(&s, 0, &r, &r.buf[(i + 32) % 64], sizeof(unsigned), 1);
        sim_touch(&s, 0, &r, &r.head, sizeof(std::size_t), 1);
        if (i % peek == 0) sim_touch(&s, 1, &r, &r.head, sizeof(std::size_t), 0);
        sim_touch(&s, 1, &r, &r.buf[i % 64], sizeof(unsigned), 0);
        sim_touch(&s, 1, &r, &r.tail, sizeof(std::size_t), 1);
    }
    return s.moves;
}

int main() {
    alignas(64) static unsigned plain[4];               // variable aligned
    static CounterSlot slots[4];                        // type aligned
    alignas(64) static PackedRing packed;
    static SpscLayout<unsigned, 64> split;

    std::printf("array  plain %lu  slots %lu\n", four_cores(plain), four_cores(slots));
    for (int peek = 1; peek <= 32; peek *= 32)
        std::printf("ring   peek %2d  packed %lu  split %lu\n",
                    peek, ring(packed, peek), ring(split, peek));
}
```

</details>

<details>
<summary>Cachegrind로 센 프로그램 <code>scan.cpp</code></summary>

```cpp title="scan.cpp"
#include <cstdio>
#include <cstdlib>
#include <valgrind/cachegrind.h>
#include "hot-cold.hpp"
#include "particle-layout.hpp"

alignas(128) Sensor sensors[kSensors];
SensorTable table;
alignas(128) Particle aos[kParticles];
alignas(128) ParticleSoa soa;

template<class T>
static unsigned alarms(const T (&s)[kSensors]) {
    unsigned n = 0;
    for (std::size_t i = 0; i < kSensors; ++i) n += s[i].value > s[i].limit;
    return n;
}

int main(int argc, char** argv) {
    const int test = argc > 1 ? std::atoi(argv[1]) : 0;
    const std::size_t k = 77;           // one particle picked by a lookup
    volatile float sink = 0;
    volatile unsigned count = 0;

    CACHEGRIND_START_INSTRUMENTATION;   // the simulated cache is empty here
    switch (test) {
    case 1: count = alarms(sensors); break;
    case 2: count = alarms(table.hot); break;
    case 3: advance_aos(aos, 0.25f); break;
    case 4: advance_soa(soa, 0.25f); break;
    case 5: {
        const Particle& p = aos[k];
        sink = p.x + p.y + p.z + p.vx + p.vy + p.vz + p.mass;
        break;
    }
    case 6:
        sink = soa.x[k] + soa.y[k] + soa.z[k] + soa.vx[k] + soa.vy[k]
             + soa.vz[k] + soa.mass[k];
        break;
    }
    CACHEGRIND_STOP_INSTRUMENTATION;
    (void)sink;
    (void)count;
}
```

</details>

<details>
<summary>write-back 캐시와 DMA의 모델 <code>dma-line.c</code></summary>

```c title="dma-line.c"
#include <stdio.h>
#include <string.h>

/* One Cortex-M7 style write-back cache in front of 128 bytes of RAM. */
enum { LINE = 32, LINES = 4, RX = 65 };
static unsigned char ram[LINES * LINE];
static struct { int valid, dirty; unsigned char data[LINE]; } cache[LINES];

static void fill(int n)                 /* linefill: RAM -> cache */
{
    if (!cache[n].valid) {
        memcpy(cache[n].data, ram + n * LINE, LINE);
        cache[n].valid = 1;
        cache[n].dirty = 0;
    }
}
static unsigned char cpu_read(int at)
{
    fill(at / LINE);
    return cache[at / LINE].data[at % LINE];
}
static void cpu_write(int at, unsigned char v)
{
    fill(at / LINE);
    cache[at / LINE].data[at % LINE] = v;
    cache[at / LINE].dirty = 1;
}
static void clean(int n)                /* cache -> RAM, only if dirty */
{
    if (cache[n].valid && cache[n].dirty)
        memcpy(ram + n * LINE, cache[n].data, LINE);
    cache[n].dirty = 0;
}
static void evict(int n) { clean(n); cache[n].valid = 0; }

enum op { NONE, INVALIDATE, CLEAN_INVALIDATE };
static void maintain(enum op op, int size)      /* rounds up to whole lines */
{
    for (int n = 0; n * LINE < size && op != NONE; n++) {
        if (op == CLEAN_INVALIDATE)
            clean(n);
        cache[n].valid = 0;                     /* a dirty line is lost here */
    }
}

/* Receive 65 bytes of 'D' while an interrupt counts one error (7 -> 8). */
static void receive(const char *name, int errors_at, enum op before, enum op after)
{
    memset(cache, 0, sizeof cache);
    memset(ram, 'x', sizeof ram);
    ram[errors_at] = 7;
    for (int i = 0; i < RX; i++)
        cpu_write(i, 'x');              /* the CPU used the buffer earlier */

    maintain(before, RX);
    memset(ram, 'D', LINE);             /* DMA writes the first 32 bytes */
    evict(0);                           /* the cache needs room */
    fill(1);                            /* speculative linefill */
    cpu_write(errors_at, (unsigned char)(cpu_read(errors_at) + 1));
    memset(ram + LINE, 'D', RX - LINE); /* DMA writes the rest and stops */
    maintain(after, RX);

    printf("%-30s rx[0] %c  rx[32] %c  rx[64] %c  errors %d\n", name,
           cpu_read(0), cpu_read(32), cpu_read(64), cpu_read(errors_at));
}

int main(void)
{
    receive("shared, inv / inv", 68, INVALIDATE, INVALIDATE);
    receive("shared, inv / clean+inv", 68, INVALIDATE, CLEAN_INVALIDATE);
    receive("own lines, none / inv", 96, NONE, INVALIDATE);
    receive("own lines, inv / none", 96, INVALIDATE, NONE);
    receive("own lines, inv / inv", 96, INVALIDATE, INVALIDATE);
    return 0;
}
```

</details>

## 자주 보는 함정

> ⚠️ 지역 변수의 `alignas`와 `malloc()`

지역 변수에 붙인 `alignas(64)`는 컴파일러가 스택에서 맞춰 줍니다. `malloc()`으로 받은 구조체는 그렇지 않습니다. `struct link`처럼 정렬이 64인 타입은 C11의 `aligned_alloc()`으로 받고, C++17부터는 `new`가 타입의 정렬을 지킵니다. 사용법은 [8-02](/blog/embedded/modern-recipes/part8-02-memory-alignment#더-큰-정렬이-필요할-때)에 있습니다.

> ⚠️ 통신이나 파일에 쓰는 구조체에 `alignas(CACHE_LINE)`

제품마다 크기가 달라져 서로 읽을 수 없게 됩니다. 바깥과 주고받는 형식은 따로 두고, 이 글의 배치는 한 프로그램 안의 데이터에만 씁니다.

## 정리

- `alignas`는 시작을 맞출 뿐입니다. 카운터 뒤의 `mtu`, 배열의 다음 원소, 65바이트 버퍼 뒤의 카운터가 모두 남은 자리에 들어온 이웃이었습니다.
- 떨어뜨리는 기준은 쓰는 쪽입니다. 카운터 둘만 떼면 이동이 3,999번에서 2,002번으로 줄고, 읽기 위주 필드까지 떼면 4번이 됩니다.
- 붙이는 기준은 루프입니다. 훑는 루프는 hot/cold나 SoA로, 한 원소를 통째로 쓰는 코드는 AoS로 둡니다.
- 간격은 칩의 line보다 크거나 같아야 합니다. 값은 한 헤더에 두고 제품마다 컴파일해 봅니다.
- false sharing은 느려지는 문제라 비용과 저울질하지만, 캐시되는 메모리에서 DMA와 나눠 쓴 line은 데이터를 잃는 문제라 예외 없이 떼어 놓습니다.

새 구조체라면 필드를 쓰는 쪽별로 묶어 선언하고 `ON_SEPARATE_LINES` 검사를 붙이는 것에서 시작합니다. padding의 폭은 그다음에 제품에서 재며 조정해도 됩니다.

다음 편은 **DMA Allocator**입니다. line을 혼자 쓰는 버퍼를 장치가 닿는 메모리에서 얻고, CPU와 장치가 차례를 지키며 쓰는 방법을 다룹니다.

## 관련 항목

- [8-02: 메모리 정렬](/blog/embedded/modern-recipes/part8-02-memory-alignment) — 이전 편. `alignas`와 padding의 규칙, 정렬이 어긋났을 때의 fault
- [8-04: DMA Allocator](/blog/embedded/modern-recipes/part8-04-dma-allocator) — DMA 버퍼를 놓을 메모리와 소유권 전환
- [9-09: False Sharing 해결](/blog/embedded/modern-recipes/part9-09-false-sharing) — 간격을 8·64·128바이트로 바꿔 처리량을 재는 프로그램
- [9-01: Lock-Free Ring Buffer](/blog/embedded/modern-recipes/part9-01-lock-free-ring) — SPSC ring의 순서 보장과 구현
- [PE 4-02: False Sharing 진단](/blog/embedded/performance-engineering/part4-02-false-sharing) — 접근 방식별 측정과 `perf c2c`
- [PE 2-07: Cache Line](/blog/embedded/performance-engineering/part2-07-cache-line) — SoA와 AoS의 시간, prefetch

## 1차 자료

- [Linux v6.12 False Sharing](https://docs.kernel.org/6.12/kernel-hacking/false-sharing.html): 조건 두 가지와 필드를 묶고 떼는 권고입니다.
- [Cortex-M7 TRM r1p2, DDI 0489F](https://documentation-service.arm.com/static/5e906dc68259fe2368e2abbe): `CTR` 값, `CCSIDR`(Table 3-7), 추측 접근(5.2절), dirty line을 내보내는 동작입니다.
- [ARMv7-M Architecture Reference Manual, DDI 0403E.e](https://documentation-service.arm.com/static/606dc36485368c4c2b1bf62f): B4.8.4절의 `DminLine`과 `CWG` 정의입니다.
- [CMSIS 6.1.0 armv7m_cachel1.h](https://github.com/ARM-software/CMSIS_6/blob/v6.1.0/CMSIS/Core/Include/m-profile/armv7m_cachel1.h): 32바이트 상수와 주소 범위로 부르는 캐시 함수입니다.
- [C11 초안 N1570](https://www.open-std.org/jtc1/sc22/wg14/www/docs/n1570.pdf): 6.7.5절 `_Alignas`입니다. C++의 배치 상수는 [C++ 초안 hardware.interference](https://eel.is/c++draft/hardware.interference)에 있습니다.
- [Cachegrind 매뉴얼](https://valgrind.org/docs/manual/cg-manual.html): `--D1`, `--instr-at-start`와 흉내 내는 캐시의 규칙입니다.
