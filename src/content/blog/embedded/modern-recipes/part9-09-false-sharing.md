---
title: "False Sharing 해결 — Cache Line Padding·Per-CPU·thread_local"
slug: "embedded/modern-recipes/part9-09-false-sharing"
date: 2026-04-18T09:08:00
description: "스레드마다 카운터를 따로 줬는데도 느린 까닭을 주소와 측정으로 확인하고, 지역 변수·정렬한 배열·thread_local·커널 per-CPU 변수 중 스레드별 카운터를 둘 곳을 고릅니다."
series: "Modern Embedded Recipes"
seriesOrder: 109
tags: [recipes, concurrency, cache, false-sharing]
topics: ["embedded"]
---

## 한 줄 요약

> **변수를 스레드마다 나눠 줘도 같은 cache line에 있으면 코어들은 그 line을 서로 빼앗습니다.** 스레드별 카운터는 지역 변수로 세고, 다른 스레드에 보여 줄 값만 line 크기로 띄운 자기 칸에 가끔 씁니다. `thread_local`은 스레드끼리 떨어져 있다는 보장이 아니므로 주소를 확인합니다.

## 어떤 상황에서 쓰나

패킷을 처리하는 작업 스레드가 여덟 개 있고, 스레드마다 처리한 개수를 센다고 합시다. 카운터 하나를 함께 쓰면 느릴 것 같아 `count[8]` 배열을 만들고 스레드마다 한 칸씩 줬습니다. 각자 자기 칸만 쓰니 서로 방해할 일이 없어 보입니다. 그런데 스레드를 둘에서 여덟으로 늘리자 전체 처리량이 오히려 5분의 1로 줄었습니다.

이 글은 질문 하나를 따라갑니다. **스레드별 카운터를 어디에 두어야 서로 방해하지 않나?** 먼저 배열에서 무슨 일이 생기는지 보고, 간격을 띄운 배열, `thread_local`, 지역 변수, 커널의 per-CPU 변수를 같은 기준으로 비교합니다. 구조체의 필드를 나누는 방법과 칩의 line 크기를 알아내는 방법은 [8-03](/blog/embedded/modern-recipes/part8-03-cache-alignment)에서 다루므로, 여기서는 스레드별 카운터에 집중합니다.

## 자기 칸만 쓰는데 왜 느린가

캐시는 변수 하나가 아니라 **cache line**이라는 묶음 단위로 메모리를 가져옵니다. 어떤 코어가 line에 쓰려면 다른 코어가 가진 그 line을 먼저 무효로 만듭니다. 무효가 된 코어는 자기 변수를 쓸 때 line을 다시 받아 옵니다. 서로 다른 변수라도 같은 line에 있으면 이 일이 쓸 때마다 반복됩니다. 이것이 거짓 공유(false sharing)입니다.

8 B짜리 카운터 네 개를 붙여 놓으면 128 B line 하나에 다 들어갑니다. 아래 그림은 카운터의 간격만 바꿨을 때 누구와 line을 나눠 쓰는지 보여 줍니다. 64 B를 띄워도 line이 128 B인 칩에서는 두 개씩 함께 있습니다.

![128 B line 네 개에 카운터 t0~t3을 놓은 그림. 8 B 간격이면 넷이 line 0에 몰리고, 64 B 간격이면 두 개씩 line 0과 1을 나눠 쓰며, 128 B 간격이면 카운터마다 자기 line을 가진다.](/images/blog/modern-recipes/diagrams/part9-09-slot-layout.svg)

그림이 실제 배치와 같은지는 주소로 확인합니다. 이 프로그램은 각 카운터의 주소를 128로 나눠, 첫 카운터에서 몇 번째 line의 몇 바이트째에 있는지 출력합니다.

```cpp
// layout.cpp — which 128-byte block does each thread's counter fall into?
#include <atomic>
#include <cstdint>
#include <cstdio>

constexpr int THREADS = 4;
constexpr std::uintptr_t LINE = 128;

struct alignas(64)  slot64  { std::atomic<long> count{0}; };
struct alignas(128) slot128 { std::atomic<long> count{0}; };

alignas(128) std::atomic<long> packed[THREADS];
alignas(128) slot64 apart64[THREADS];
slot128 apart128[THREADS];

template <class Slot>
void show(const char *name, const Slot (&slots)[THREADS])
{
    const auto first = reinterpret_cast<std::uintptr_t>(&slots[0]) / LINE;
    std::printf("%-12s", name);
    for (int i = 0; i < THREADS; i++) {
        const auto address = reinterpret_cast<std::uintptr_t>(&slots[i]);
        std::printf("  t%d: line %d + %2d", i, static_cast<int>(address / LINE - first),
                    static_cast<int>(address % LINE));
    }
    std::printf("\n");
}

int main()
{
    show("8 B apart", packed);
    show("64 B apart", apart64);
    show("128 B apart", apart128);
}
```

```text
$ clang++ -std=c++17 -O2 layout.cpp -o layout && ./layout
8 B apart     t0: line 0 +  0  t1: line 0 +  8  t2: line 0 + 16  t3: line 0 + 24
64 B apart    t0: line 0 +  0  t1: line 0 + 64  t2: line 1 +  0  t3: line 1 + 64
128 B apart   t0: line 0 +  0  t1: line 1 +  0  t2: line 2 +  0  t3: line 3 +  0
```

`alignas(128)`을 구조체에 붙이면 시작 주소뿐 아니라 `sizeof`도 128의 배수가 됩니다. 그래서 배열 원소가 저절로 128 B씩 떨어지고, 빈 공간을 채우는 `pad` 배열을 손으로 넣지 않아도 됩니다.

### 간격만 바꾼 측정

배치가 속도에 얼마나 영향을 주는지 보려고, 스레드마다 자기 카운터를 5천만 번 올립니다. 세 배열에서 다른 것은 간격뿐입니다.

```cpp
// fs.cpp — T threads, each incrementing its own counter; only the layout of the counters changes
#include <atomic>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <thread>
#include <vector>

template <size_t ALIGN>
struct alignas(ALIGN) slot { std::atomic<long> v; };          // sizeof(slot) == ALIGN

template <class S>
double run(int threads, long ops)
{
    static S slots[16];
    std::vector<std::thread> t;
    auto t0 = std::chrono::steady_clock::now();
    for (int i = 0; i < threads; i++)
        t.emplace_back([i, ops] { for (long k = 0; k < ops; k++) slots[i].v.fetch_add(1, std::memory_order_relaxed); });
    for (auto &x : t) x.join();
    std::chrono::duration<double> d = std::chrono::steady_clock::now() - t0;
    return threads * ops / d.count() / 1e6;
}

int main(int argc, char **argv)
{
    int threads = std::atoi(argv[1]);
    const long ops = 50000000;
    std::printf("threads=%d  8 B apart %7.1f   64 B apart %7.1f   128 B apart %7.1f   M incs/s\n", threads,
                run<slot<8>>(threads, ops), run<slot<64>>(threads, ops), run<slot<128>>(threads, ops));
}
```

```text
host: Apple M2 Pro (8P+4E), macOS 27.2.1, Apple clang 21.0.0
$ clang++ -std=c++17 -O2 fs.cpp -o fs && ./fs 2; ./fs 4; ./fs 8   # 3 rounds
threads=2  8 B apart   139.2   64 B apart   990.8   128 B apart  1007.5   M incs/s
threads=4  8 B apart    67.6   64 B apart   798.0   128 B apart  2013.0   M incs/s
threads=8  8 B apart    27.1   64 B apart  1059.9   128 B apart  3522.1   M incs/s
threads=2  8 B apart   138.3   64 B apart   639.0   128 B apart   999.6   M incs/s
threads=4  8 B apart    61.8   64 B apart  1418.5   128 B apart  2004.0   M incs/s
threads=8  8 B apart    27.5   64 B apart  1100.7   128 B apart  3680.2   M incs/s
threads=2  8 B apart   142.4   64 B apart   674.9   128 B apart  1006.9   M incs/s
threads=4  8 B apart    61.1   64 B apart   987.9   128 B apart  1986.9   M incs/s
threads=8  8 B apart    32.5   64 B apart  1180.1   128 B apart  1935.3   M incs/s
```

세 번 돌린 범위를 모으면 다음과 같습니다. 단위는 초당 백만 번입니다.

| 스레드 | 8 B 간격 | 64 B 간격 | 128 B 간격 |
|---:|---:|---:|---:|
| 2 | 138~142 | 639~991 | 1,000~1,008 |
| 4 | 61~68 | 798~1,418 | 1,987~2,013 |
| 8 | 27~32 | 1,060~1,180 | 1,935~3,680 |

8 B 간격에서는 스레드를 늘릴수록 전체 처리량이 줄었습니다. 8스레드에서 128 B 간격과의 차이는 같은 라운드끼리 비교해 60~134배입니다. 64 B 간격은 훨씬 낫지만 8스레드에서는 세 번 모두 128 B보다 느렸습니다. `fs.cpp`는 배열의 시작을 128 B 경계에 맞추지 않았으므로, 어느 두 카운터가 line을 나눠 쓰는지는 그림과 다를 수 있습니다.

128 B 간격의 8스레드 값은 1,935에서 3,680까지 크게 흔들립니다. 이 칩은 빠른 코어 8개와 느린 코어 4개를 갖고 있고, 스레드를 특정 코어에 고정하지 않았습니다. 그러니 이 표로 "8스레드면 몇 배"를 예측하지는 않습니다. 붙여 둔 카운터가 손해라는 방향만 읽습니다.

반복문에는 카운터를 올리는 일밖에 없으므로 차이가 가장 크게 나오는 조건이기도 합니다. 패킷 하나를 처리하는 데 훨씬 긴 시간이 걸린다면 전체에서 보이는 차이는 작아집니다.

## 몇 바이트를 띄우나

line 크기는 칩이 정합니다. 그런데 크기를 알려 준다는 값들이 서로 다릅니다.

| 물어본 곳 | 답 | 무엇을 뜻하나 |
|---|---:|---|
| M2 Pro의 macOS, `sysctl hw.cachelinesize` | 128 | 운영체제가 보고한 line 크기 |
| 같은 기계의 Debian arm64 가상 머신, `getconf LEVEL1_DCACHE_LINESIZE` | 64 | 가상 머신 안에서 보고한 값 |
| Apple clang 21과 GCC 16의 `std::hardware_destructive_interference_size` | 256 | 컴파일러가 권장하는 간격 |
| Linux 6.12 arm64의 `____cacheline_aligned` | 64 | 커널을 빌드할 때 정한 상수 |
| Cortex-M7의 CMSIS `__SCB_DCACHE_LINE_SIZE` | 32 | 이 코어의 데이터 캐시 line |

`std::hardware_destructive_interference_size`는 실행 중인 칩에 물어본 값이 아니라 컴파일할 때 정해진 상수입니다. 여러 칩에서 돌 프로그램이라면 이 값이 무난합니다. 다만 컴파일러나 옵션이 바뀌면 값도 달라질 수 있으므로, 라이브러리의 공개 구조체나 파일 형식의 크기를 이 값에 맞추지 않습니다.

칩이 하나로 정해진 제품이면 그 칩의 기술 문서에서 찾은 값을 이름 있는 상수로 적습니다. 가상 머신에서 읽은 64를 그대로 쓰면 이 Mac에서는 두 개씩 line을 나눠 쓰게 됩니다. 간격을 스스로 재는 방법은 [PE 4-02](/blog/embedded/performance-engineering/part4-02-false-sharing)에 있습니다.

띄우는 데는 메모리가 듭니다. 스레드 8개에 128 B면 1 KB지만, 연결마다 카운터를 두고 연결이 10만 개라면 약 12 MB입니다. 여러 코어가 동시에 자주 쓰는 변수에만 적용합니다.

## 카운터를 둘 곳 고르기

### 지역 변수로 세고 가끔 보여 주기

간격을 띄우기 전에 물을 것이 있습니다. 매번 공유 메모리에 써야 하나요? 통계를 1초에 한 번 읽는다면 그럴 필요가 없습니다. 지역 변수는 컴파일러가 레지스터에 둘 수 있고, 다른 코어와 나눌 일도 없습니다.

아래 작업 스레드는 `local`로 세다가 1,024개마다 자기 칸에 현재 값을 씁니다. 볼 곳은 `fetch_add`가 없다는 점입니다. 칸마다 쓰는 스레드가 하나뿐이라 읽고 더해서 쓰는 과정을 다른 스레드가 가로채지 않습니다. 그래서 `store`로 충분합니다.

```cpp
// stats.cpp — count in a local variable, publish to an own cache line now and then
#include <atomic>
#include <cstdio>
#include <thread>
#include <vector>

constexpr int WORKERS = 8;
constexpr long PACKETS = 1000000;
constexpr long PUBLISH_EVERY = 1024;

struct alignas(128) slot { std::atomic<long> count{0}; };   // 128: line size of the target
slot published[WORKERS];

void worker(int id)
{
    long local = 0;
    for (long i = 0; i < PACKETS; i++) {
        // handle one packet here
        if (++local % PUBLISH_EVERY == 0)
            published[id].count.store(local, std::memory_order_relaxed);
    }
    published[id].count.store(local, std::memory_order_relaxed);
}

long total()
{
    long sum = 0;
    for (const slot &s : published) sum += s.count.load(std::memory_order_relaxed);
    return sum;
}

int main()
{
    std::vector<std::thread> pool;
    for (int id = 0; id < WORKERS; id++) pool.emplace_back(worker, id);
    for (std::thread &t : pool) t.join();
    std::printf("total %ld, expected %ld\n", total(), WORKERS * PACKETS);
}
```

```text
$ clang++ -std=c++17 -O2 stats.cpp -o stats && ./stats
total 8000000, expected 8000000
```

스레드가 모두 끝난 뒤의 합은 정확합니다. 실행 중에 `total()`을 부르면 스레드마다 최대 1,023개가 아직 빠져 있고, 여덟 칸을 읽는 동안에도 값이 바뀝니다. 화면에 보여 줄 통계라면 문제가 없습니다. 개수가 정확히 0이 된 순간을 찾는 용도로는 쓸 수 없습니다.

카운터가 `atomic`인 까닭은 속도가 아니라 규칙 때문입니다. 한 스레드가 쓰는 동안 다른 스레드가 읽으므로, 보통의 `long`이면 데이터 레이스(data race)입니다. `relaxed`는 이 값 하나만 온전하게 읽히면 되고 다른 데이터의 순서와는 관계가 없다는 뜻입니다.

### `thread_local`은 떨어져 있다는 보장이 아니다

`thread_local`로 선언하면 스레드마다 변수가 하나씩 생기고, 스레드 번호를 넘길 필요도 없습니다. 그러나 언어가 약속하는 것은 변수가 따로 있다는 것뿐입니다. 얼마나 떨어지는지는 약속하지 않습니다.

네 스레드가 모두 살아 있는 동안 같은 `thread_local` 변수의 주소를 모아 봅니다. 이미 끝난 스레드의 자리는 다시 쓰일 수 있으므로 함께 살아 있을 때 비교해야 합니다.

```cpp
// tls.cpp — where do four live threads keep the same thread_local counter?
#include <algorithm>
#include <atomic>
#include <cstdint>
#include <cstdio>
#include <thread>
#include <vector>

#ifndef ALIGN
#define ALIGN 8
#endif
constexpr int THREADS = 4;

struct alignas(ALIGN) slot { std::atomic<long> count{0}; };
thread_local slot counter;

int main()
{
    std::vector<std::uintptr_t> where(THREADS);
    std::atomic<int> ready{0};
    std::vector<std::thread> pool;
    for (int id = 0; id < THREADS; id++)
        pool.emplace_back([&, id] {
            where[id] = reinterpret_cast<std::uintptr_t>(&counter);
            ready.fetch_add(1);
            while (ready.load() != THREADS) std::this_thread::yield();  // keep all alive
        });
    for (std::thread &t : pool) t.join();

    std::sort(where.begin(), where.end());
    std::printf("alignas(%d):", ALIGN);
    for (std::uintptr_t address : where)
        std::printf("  line %d + %3d", static_cast<int>(address / 128 - where[0] / 128),
                    static_cast<int>(address % 128));
    std::printf("\n");
}
```

```text
$ clang++ -std=c++17 -O2 -DALIGN=8 tls.cpp -o tls8 && ./tls8
alignas(8):  line 0 +  64  line 10 +  96  line 10 + 112  line 11 +   0
$ clang++ -std=c++17 -O2 -DALIGN=128 tls.cpp -o tls128 && ./tls128
alignas(128):  line 0 +  96  line 1 +  96  line 2 +  96  line 3 +  96
```

첫 줄에서 두 스레드의 카운터가 line 10에 함께 있습니다. 16 B 간격입니다. `thread_local`로 바꿨는데도 배열에 붙여 둔 것과 같은 문제가 생기는 배치입니다.

둘째 줄은 더 조심해서 읽습니다. `alignas(128)`을 붙이자 네 카운터가 서로 다른 line에 놓였지만, 주소를 128로 나눈 나머지가 0이 아니라 96입니다. **요청한 정렬이 지켜지지 않았습니다.** 서로 떨어진 것은 구조체의 크기가 128 B로 커진 덕분입니다. 구조체에 카운터를 여러 개 넣어 앞의 32 B를 넘기면, 뒤쪽 카운터는 다음 스레드의 앞쪽 카운터와 같은 line에 들어갈 수 있습니다.

이 결과는 macOS 27.2.1의 Apple clang 21에서 나온 것입니다. 같은 기계에서 GCC 16으로 빌드하면 `alignas(128)`의 나머지가 모두 0이었습니다. Linux에서 glibc를 쓰면 `thread_local` 영역의 위치를 계산할 때 요청한 정렬을 반영합니다. 어느 쪽이든 대상 툴체인에서 주소를 한 번 찍어 봅니다.

그래서 스레드를 직접 만드는 프로그램이라면 번호로 찾는 정렬된 배열이 더 단순합니다. `thread_local`은 스레드 번호를 받을 수 없는 라이브러리 코드에 남겨 둡니다. 이때 다른 스레드가 합계를 구하려면 각 변수의 주소를 등록하고 스레드가 끝날 때 빼는 코드도 필요합니다.

### 커널에서는 per-CPU 변수

Linux 커널에는 이 문제를 위한 변수 종류가 있습니다. `DEFINE_PER_CPU`로 선언하면 CPU마다 떨어진 영역에 사본이 하나씩 생기고, `this_cpu_inc()`가 지금 CPU의 사본을 올립니다. 드라이버에서 받은 패킷을 센다면 다음과 같습니다.

```c
#include <linux/percpu.h>
#include <linux/cpumask.h>

static DEFINE_PER_CPU(unsigned long, rx_packets);

static void rx_one(void)
{
    this_cpu_inc(rx_packets);       /* no lock, no shared line */
}

static unsigned long rx_total(void)
{
    unsigned long sum = 0;
    int cpu;

    for_each_possible_cpu(cpu)
        sum += per_cpu(rx_packets, cpu);
    return sum;
}
```

`this_cpu_inc()`는 CPU를 고르는 일과 더하는 일 사이에 스레드가 다른 CPU로 옮겨지거나 인터럽트가 끼어들어도 안전합니다. 커널 문서는 CPU 하나의 값에는 의미가 없고 합계만 의미가 있다고 설명합니다. 세는 도중에도 스레드가 CPU를 옮겨 다니기 때문입니다. 합계를 자주 읽는다면 CPU마다 모았다가 일정량이 되면 공용 값에 더하는 `percpu_counter`가 있습니다.

사용자 프로그램에서 `sched_getcpu()`로 CPU 번호를 얻어 배열을 고르는 방법은 이것과 다릅니다. 번호를 얻은 직후 스레드가 다른 CPU로 옮겨질 수 있어 두 스레드가 같은 칸에 쓸 수 있습니다. 그래서 칸은 `fetch_add`로 올려야 합니다.

Linux에는 사용자 프로그램이 `fetch_add` 없이 CPU별 칸을 올리게 해 주는 rseq(restartable sequences)도 있습니다. 짧은 명령 구간을 커널에 알려 두면, 그 도중에 스레드가 밀려나거나 다른 CPU로 옮겨지거나 시그널을 받았을 때 구간을 처음부터 다시 실행하게 합니다. 이 구간은 어셈블리로 작성해야 하므로 보통은 librseq 같은 라이브러리를 씁니다. 작업 스레드의 번호를 알 수 있다면 앞의 배열이 더 쉽습니다.

### 비교

| 상황 | 둘 곳 | 올리는 방법 |
|---|---|---|
| 끝난 뒤에만 합계가 필요함 | 지역 변수. 스레드가 끝날 때 공용 `atomic`에 한 번 더함 | 세는 동안 `++`, 끝에 `fetch_add` |
| 실행 중에도 읽음, 스레드를 직접 만듦 | 지역 변수와 정렬된 배열의 자기 칸 | 가끔 `store` |
| 한 칸을 여러 스레드가 쓸 수 있음 | 정렬된 배열 | `fetch_add` |
| 스레드 번호를 받을 수 없는 라이브러리 | `thread_local`과 등록 목록 | 가끔 `store`, 주소 확인 |
| Linux 커널 | `DEFINE_PER_CPU`, `percpu_counter` | `this_cpu_inc()`, `percpu_counter_add()` |

## 이미 있는 코드에서 찾기

카운터만의 문제는 아닙니다. 한 스레드가 자주 쓰는 변수와 다른 스레드가 자주 읽는 변수가 한 구조체에 붙어 있어도 같습니다. 다음 구조체에서 `alignas`는 `produced`의 시작만 맞추므로 `consumed`는 바로 뒤, 같은 line에 옵니다.

```cpp
// Bad: only the first member starts a new line
struct progress_bad {
    alignas(128) std::atomic<long> produced;   // written by the producer
    std::atomic<long> consumed;                // written by the consumer, same line
};

// Good: each writer has its own line
struct progress {
    alignas(128) std::atomic<long> produced;
    alignas(128) std::atomic<long> consumed;
};
```

[9-01](/blog/embedded/modern-recipes/part9-01-lock-free-ring)의 ring buffer에서 `head`와 `tail`이 이런 관계입니다. 다만 그 글의 측정에서는 떼어 놓은 쪽이 다섯 번 중 네 번만 빨랐습니다. ring은 상대의 위치를 어차피 읽어야 하므로, 띄워도 코어 사이를 오가는 line이 남습니다. 띄우기는 **나눌 필요가 없는데 나눠 쓰는 line**만 없앱니다.

의심이 갈 때는 다음 순서로 확인합니다.

1. 스레드를 하나에서 둘로 늘렸을 때 전체 처리량이 줄어드는지 봅니다. 일을 나눴는데 줄어든다면 무언가를 다투고 있습니다.
2. lock 대기나 하나의 atomic 변수를 함께 쓰는 곳이 있는지 먼저 봅니다. 그 경우는 거짓 공유가 아니라 진짜 공유이므로 띄워도 나아지지 않습니다.
3. 여러 스레드가 쓰는 변수들의 주소를 찍어 line 크기로 나눈 몫을 비교합니다. 몫이 같고 쓰는 스레드가 다르면 후보입니다.
4. 후보만 띄우고 같은 부하로 다시 잽니다. 달라지지 않으면 되돌립니다.

변수를 짐작하기 어려우면 `perf c2c`를 씁니다. 다른 코어의 캐시에서 고친 채로 있던 line을 읽은 접근(HITM)을 모아, 다툼이 심한 line과 그 안의 위치를 보여 줍니다.

```bash
perf c2c record -o c2c.data -- ./server
perf c2c report -i c2c.data
```

이 도구는 하드웨어의 도움이 필요합니다. Arm64에서는 메모리 접근을 표본으로 뽑는 SPE(Statistical Profiling Extension)가 있어야 하고 커널도 지원해야 합니다. 가상 머신에서는 이 기능이 보이지 않을 수 있으므로 실제 장비에서 돌립니다.

## 정리

- 스레드마다 변수를 나눠도 같은 line에 있으면 쓸 때마다 서로의 캐시를 무효로 만듭니다. M2 Pro에서 8 B 간격의 카운터는 8스레드에서 128 B 간격보다 60~134배 느렸습니다.
- 먼저 공유 메모리에 쓰는 횟수를 줄입니다. 지역 변수로 세고, 정렬된 자기 칸에 가끔 씁니다.
- `thread_local`은 스레드끼리 같은 line에 놓일 수 있고, Apple clang에서는 `alignas(128)`도 지켜지지 않았습니다. 주소로 확인합니다.
- 띄우기로 없앨 수 있는 것은 나눌 필요가 없는 공유뿐입니다.

다음 편은 [9-10: MPMC 큐](/blog/embedded/modern-recipes/part9-10-mpmc-queue)입니다. 이번에는 여러 스레드가 정말로 같은 위치를 다투는 경우이고, 칸마다 순번을 붙여 차례를 정합니다.

## 관련 항목

- [8-03: Cache Line Alignment](/blog/embedded/modern-recipes/part8-03-cache-alignment) — `alignas`의 규칙과 line 크기를 찾는 방법, DMA 버퍼의 정렬
- [9-06: Atomic 비용](/blog/embedded/modern-recipes/part9-06-atomic-cost) — 카운터 하나를 정말로 함께 쓸 때의 비용
- [PE 4-02: False Sharing 진단](/blog/embedded/performance-engineering/part4-02-false-sharing) — 간격을 256 B까지 바꿔 재며 line 크기를 찾는 실험
- [PE 4-09: Cache Coherency](/blog/embedded/performance-engineering/part4-09-cache-coherency) — line의 소유권이 코어 사이를 옮겨 다니는 규칙

## 1차 자료

- [C++ working draft, hardware.interference](https://eel.is/c++draft/hardware.interference): `std::hardware_destructive_interference_size`의 정의입니다.
- [Linux v6.12 this_cpu operations](https://docs.kernel.org/6.12/core-api/this_cpu_ops.html), [lib/percpu_counter.c](https://github.com/torvalds/linux/blob/v6.12/lib/percpu_counter.c#L93): per-CPU 변수를 올리고 합치는 규칙입니다.
- Linux v6.12 [arch/arm64/include/asm/cache.h](https://github.com/torvalds/linux/blob/v6.12/arch/arm64/include/asm/cache.h#L8), [include/linux/cache.h](https://github.com/torvalds/linux/blob/v6.12/include/linux/cache.h#L67): arm64의 `L1_CACHE_SHIFT`와 `____cacheline_aligned`입니다.
- Linux v6.12 [include/uapi/linux/rseq.h](https://github.com/torvalds/linux/blob/v6.12/include/uapi/linux/rseq.h#L62), [librseq](https://git.kernel.org/pub/scm/libs/librseq/librseq.git/): rseq의 CPU 번호와 다시 시작하는 조건입니다.
- [Linux v6.12 perf-c2c](https://github.com/torvalds/linux/blob/v6.12/tools/perf/Documentation/perf-c2c.txt): HITM 분석과 Arm64의 SPE 조건입니다.
- [glibc 2.36 elf/dl-tls.c](https://sourceware.org/git/?p=glibc.git;a=blob;f=elf/dl-tls.c;hb=refs/tags/glibc-2.36): `thread_local` 영역의 정렬 계산입니다.
- [CMSIS 5.9.0 cachel1_armv7.h](https://github.com/ARM-software/CMSIS_5/blob/5.9.0/CMSIS/Core/Include/cachel1_armv7.h#L46): Cortex-M7의 line 크기입니다.
