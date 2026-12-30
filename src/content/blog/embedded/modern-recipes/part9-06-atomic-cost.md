---
title: "Atomic Operation 비용 분석 — Fence·Cache Line·Contention"
slug: "embedded/modern-recipes/part9-06-atomic-cost"
date: 2026-04-18T09:05:00
description: "스레드 네 개가 함께 올리는 카운터 하나가 얼마나 느린지, memory order를 relaxed로 바꾸면 나아지는지 측정합니다. 카운터를 올리는 간격으로 손해를 계산해 그대로 둘지 나눌지 정합니다."
series: "Modern Embedded Recipes"
seriesOrder: 106
tags: [recipes, concurrency, atomic]
topics: ["embedded"]
---

## 한 줄 요약

> **공유 카운터가 느리면 memory order보다 얼마나 자주 올리는지부터 봅니다.** 이 글의 측정에서 카운터를 올리는 사이에 일이 있으면, 스레드 네 개가 함께 올린 카운터는 `relaxed`든 `seq_cst`든 한 번에 73~168 ns를 더 썼고, 스레드마다 따로 둔 카운터는 거의 0이었습니다.

## 어떤 상황에서 쓰나

작업 스레드 네 개가 패킷을 처리하고, 처리한 개수를 `std::atomic<long>` 하나에 셉니다. 스레드를 늘려도 처리량이 기대만큼 오르지 않습니다. 검색해 보면 조언이 셋 나옵니다.

- 기본값 `seq_cst`는 비싸니 `relaxed`로 바꾼다.
- 새 CPU의 atomic 명령을 쓰도록 컴파일 옵션을 바꾼다.
- 카운터를 스레드마다 나눈다.

**무엇부터 바꿔야 할까요? 바꿀 필요는 있을까요?** 앞의 둘은 한 줄만 고치면 되고, 셋째는 자료 구조와 읽는 쪽까지 바꿔야 합니다. 이 글은 셋을 같은 조건에서 재고, 자기 프로그램의 숫자를 넣어 결정하는 계산으로 끝냅니다.

## 한 줄 고치면 명령이 바뀌나

order를 바꿔서 빨라지려면 우선 CPU가 실행하는 명령이 달라져야 합니다. 연산마다 함수를 하나씩 만들어 확인합니다.

```cpp
// orders.cpp — one function per (operation, memory order)
#include <atomic>

std::atomic<long> a;

long load_relaxed() { return a.load(std::memory_order_relaxed); }
long load_acquire() { return a.load(std::memory_order_acquire); }
long load_seq_cst() { return a.load(std::memory_order_seq_cst); }
void store_relaxed(long v) { a.store(v, std::memory_order_relaxed); }
void store_release(long v) { a.store(v, std::memory_order_release); }
void store_seq_cst(long v) { a.store(v, std::memory_order_seq_cst); }
long add_relaxed() { return a.fetch_add(1, std::memory_order_relaxed); }
long add_seq_cst() { return a.fetch_add(1, std::memory_order_seq_cst); }
void fence_seq_cst() { std::atomic_thread_fence(std::memory_order_seq_cst); }
```

```bash
g++ -std=c++17 -O2 -march=armv8.1-a -c orders.cpp -o orders.o
objdump -d --no-show-raw-insn -C orders.o
```

`-march`를 바꿔 가며 g++ 14.2.0(Debian 13 arm64)이 낸 명령을 모았습니다. 주소를 계산하는 명령은 뺐습니다. `rcpc`는 뒤에 설명할 `ldapr` 명령이 있는 CPU라는 표시입니다.

| 연산 | `armv8-a` | `armv8.1-a` | `armv8.3-a+rcpc` |
|---|---|---|---|
| load `relaxed` | `ldr` | `ldr` | `ldr` |
| load `acquire` | `ldar` | `ldar` | `ldapr` |
| load `seq_cst` | `ldar` | `ldar` | `ldar` |
| store `relaxed` | `str` | `str` | `str` |
| store `release` | `stlr` | `stlr` | `stlr` |
| store `seq_cst` | `stlr` | `stlr` | `stlr` |
| `fetch_add` `relaxed` | `ldxr`/`stxr` 반복 | `ldadd` | `ldadd` |
| `fetch_add` `seq_cst` | `ldaxr`/`stlxr` 반복 | `ldaddal` | `ldaddal` |
| fence `seq_cst` | `dmb ish` | `dmb ish` | `dmb ish` |

`armv8-a` 열은 `-mno-outline-atomics`를 함께 준 결과입니다. 표에서 셋을 읽습니다.

- **`seq_cst` store를 `release`로 낮춰도 같은 `stlr`입니다.** 64비트 Arm에서 이 변경은 속도를 바꾸지 못합니다. load도 `ldapr`가 없는 CPU라면 `acquire`와 `seq_cst`가 같습니다. x86-64나 32비트 Arm은 다르므로 [PE 4-08의 표](/blog/embedded/performance-engineering/part4-08-memory-ordering)에서 확인합니다.
- **`fetch_add`는 order마다 명령이 다릅니다.** 읽고 더해서 쓰는 과정을 하나로 묶는 연산이라, 바꿔 볼 만한 곳은 여기입니다.
- **ARMv8.1에는 더하기 전용 명령이 있습니다.** 그 전 CPU는 읽은 뒤 아무도 건드리지 않았을 때만 쓰고, 실패하면 다시 돕니다. 이 방식을 LL/SC(Load-Linked/Store-Conditional), ARMv8.1의 새 명령들을 LSE(Large System Extensions)라고 합니다.

`-march=armv8-a`만 주면 GCC 14는 `__aarch64_ldadd8_relax` 같은 함수를 부릅니다. 이 함수가 실행 중에 CPU를 보고 LSE와 LL/SC 가운데 하나를 고릅니다([`-moutline-atomics`](https://gcc.gnu.org/onlinedocs/gcc-14.2.0/gcc/AArch64-Options.html), 기본으로 켜짐). 여러 CPU에서 돌 바이너리라면 그대로 두고, CPU가 정해진 제품이면 `-mcpu=`에 그 이름을 줍니다.

## 카운터 하나에 얼마를 더 내나

명령이 다르다고 걸리는 시간이 꼭 달라지지는 않습니다. 이제 시간을 잽니다. 흔한 시험은 `fetch_add`만 계속 도는 반복문인데, 실제 프로그램은 패킷을 처리하다가 한 번씩 올립니다. 그래서 **카운터를 올리는 사이의 일**을 0에서 약 1 µs까지 바꿔 가며, 카운터가 없을 때보다 늘어난 시간을 봅니다.

비교하는 것은 셋입니다. 함께 쓰는 카운터를 `relaxed`로, `seq_cst`로, 그리고 스레드마다 따로 둔 카운터로 올립니다.

<details>
<summary>cost.cpp — 측정 프로그램 전체</summary>

```cpp
// cost.cpp - what one more atomic count costs when threads share the counter
#include <algorithm>
#include <atomic>
#include <chrono>
#include <cstdint>
#include <cstdio>
#include <ctime>
#include <thread>
#include <vector>

using namespace std;
constexpr auto RLX = memory_order_relaxed, SEQ = memory_order_seq_cst;
constexpr int GOOD_ROUNDS = 201, MAX_ROUNDS = 40000;

struct alignas(128) cell { atomic<long> v{0}; };   // 128 B: line size of the test Mac
static cell total, shard[8];

static double read_ns(clockid_t c)
{
    timespec t;
    clock_gettime(c, &t);
    return (double)t.tv_sec * 1e9 + (double)t.tv_nsec;
}

static uint32_t work(uint32_t s, int steps)     // private work: touches no shared memory
{
    for (int i = 0; i < steps; i++) s = s * 1664525u + 1013904223u;
    return s;
}

// ns per loop, or -1 if a thread was taken off its core: then they did not really overlap
template <class F> static double one_run(int threads, int steps, long loops, F count)
{
    atomic<int> ready{0};
    atomic<bool> go{false};
    vector<double> wall(threads), cpu(threads);
    vector<thread> pool;
    for (int t = 0; t < threads; t++)
        pool.emplace_back([&, t] {
            uint32_t s = (uint32_t)t;
            ready++;
            while (!go.load()) {}
            double w = read_ns(CLOCK_MONOTONIC), c = read_ns(CLOCK_THREAD_CPUTIME_ID);
            for (long i = 0; i < loops; i++) { s = work(s, steps); count(t); }
            cpu[t] = read_ns(CLOCK_THREAD_CPUTIME_ID) - c;
            wall[t] = read_ns(CLOCK_MONOTONIC) - w;
            volatile uint32_t keep = s; (void)keep;
        });
    while (ready.load() != threads) this_thread::yield();
    go = true;
    for (auto &th : pool) th.join();
    double sum = 0;
    for (int t = 0; t < threads; t++) {
        if (wall[t] - cpu[t] > 0.03 * wall[t]) return -1;
        sum += wall[t];
    }
    return sum / threads / (double)loops;
}

enum { NONE, SHARED_RLX, SHARED_SEQ, OWN, KINDS };

static double run_kind(int kind, int threads, int steps, long loops)
{
    switch (kind) {
    case SHARED_RLX: return one_run(threads, steps, loops, [](int) { total.v.fetch_add(1, RLX); });
    case SHARED_SEQ: return one_run(threads, steps, loops, [](int) { total.v.fetch_add(1, SEQ); });
    case OWN:        return one_run(threads, steps, loops, [](int t) { shard[t].v.fetch_add(1, RLX); });
    default:         return one_run(threads, steps, loops, [](int) { __asm__ volatile("" ::: "memory"); });
    }
}

static double median(vector<double> v)
{
    nth_element(v.begin(), v.begin() + (long)v.size() / 2, v.end());
    return v[v.size() / 2];
}

int main()
{
    printf("threads  work ns   extra ns per count: shared relaxed  shared seq_cst  own counter\n");
    for (int threads : {1, 2, 4})
        for (int steps : {0, 100, 300, 1000}) {
            long loops = 400000 / (steps + 10);         // well under one scheduler slice
            vector<double> d[KINDS];
            for (int r = 0; r < MAX_ROUNDS && (int)d[0].size() < GOOD_ROUNDS; r++) {
                double ns[KINDS];
                bool ok = true;                         // keep a round only if all four ran undisturbed
                for (int k = 0; k < KINDS && ok; k++) ok = (ns[k] = run_kind(k, threads, steps, loops)) > 0;
                if (!ok) continue;
                for (int k = 0; k < KINDS; k++) d[k].push_back(k == NONE ? ns[k] : ns[k] - ns[NONE]);
            }
            if ((int)d[0].size() < GOOD_ROUNDS) { fputs("too few undisturbed rounds\n", stderr); return 1; }
            printf("%7d %8.0f %35.1f %15.1f %12.1f\n", threads, median(d[NONE]),
                   median(d[SHARED_RLX]), median(d[SHARED_SEQ]), median(d[OWN]));
        }
    return 0;
}
```

</details>

네 가지를 붙여서 한 회로 재고, 어느 스레드든 도중에 코어에서 밀려났으면 그 회를 버립니다. 스레드가 쉬는 동안은 경합도 없어 값이 작게 나오기 때문입니다. 표의 값은 그렇게 남은 201회의 중앙값입니다.

```text
$ clang++ -std=c++17 -O2 -mcpu=generic -march=armv8-a cost.cpp -o cost-llsc && ./cost-llsc
threads  work ns   extra ns per count: shared relaxed  shared seq_cst  own counter
      1        0                                 1.7             4.2          1.9
      1       98                                 0.0             0.0          0.0
      1      295                                 0.0             0.0          0.0
      1      982                                 0.0             0.0          0.0
      2        1                                 6.1            13.6          1.8
      2       99                                62.3            61.7          0.0
      2      295                                67.4            51.9          0.0
      2      975                                70.7            55.6          0.0
      4        0                                22.5            53.9          1.9
      4       99                               145.4           148.1          0.1
      4      297                               164.9           167.8          0.2
      4      990                                80.2            79.5          0.0
```

Apple M2 Pro(macOS 27.2.1, Apple clang 21.0.0)에서 LL/SC로 빌드한 두 번째 실행입니다. `-march=armv8.1-a`로 바꾼 LSE판까지 두 번씩 돌려, 스레드 네 개의 범위를 모았습니다. 단위는 ns입니다. 스레드가 둘일 때는 사이에 일이 있는 줄이 3~84 ns로 크게 흔들려 비교에서 뺐습니다.

스레드를 어느 코어에 둘지, 다른 프로그램이 얼마나 도는지는 고정하지 않았습니다. 그래서 두 번의 범위가 좁아도 빌드끼리의 차이를 명령의 차이로 읽지 않습니다.

| 사이의 일 | LL/SC `relaxed` | LL/SC `seq_cst` | LSE `relaxed` | LSE `seq_cst` | 따로 둔 카운터 |
|---:|---:|---:|---:|---:|---:|
| 없음 | 23 | 54 | 37~40 | 71~72 | 2 |
| 약 100 ns | 144~145 | 143~148 | 145~146 | 109~132 | 0 |
| 약 300 ns | 163~165 | 164~168 | 73 | 74~76 | 0 |
| 약 1 µs | 80~81 | 78~80 | 75~76 | 76~77 | 0 |

처음의 조언 셋에 답이 나옵니다.

**`relaxed`로 바꾸면 빨라지나?** 빈 반복문에서는 두 배쯤 빨라집니다. 사이에 일이 있으면 차이가 거의 사라집니다. "`seq_cst`는 두 배 비싸다"는 측정은 카운터만 올리는 프로그램의 이야기입니다.

**LSE로 바꾸면 빨라지나?** 약 300 ns에서는 절반이고, 빈 반복문에서는 오히려 느리고, 나머지는 비슷합니다. 어느 쪽이 낫다고 미리 말할 수 없습니다.

**나누면 빨라지나?** 모든 줄에서 그렇습니다. 사이에 일이 있으면 따로 둔 카운터의 비용은 측정에 잡히지 않을 만큼 작습니다.

약 1 µs에서 비용이 다시 80 ns 안팎으로 줄어든 이유는 이 측정만으로 알 수 없습니다. 그래서 간격이 길어지면 얼마나 줄어드는지 어림하지 않고, 뒤의 계산에는 가장 나쁜 값을 씁니다.

한 스레드만 쓸 때도 비용은 0에 가깝습니다. 그러니 이 CPU에서 **비싼 것은 atomic 명령이 아니라 함께 쓰는 일입니다.**

### 왜 빈 반복문이 더 싸게 나오나

이상한 점이 하나 있습니다. 쉬지 않고 두드릴 때보다 드물게 올릴 때 한 번의 비용이 더 큽니다. 코어가 카운터를 올리려면 카운터가 든 cache line을 자기 캐시로 가져와 혼자 가져야 합니다. 시간이 드는 것은 이 이동입니다.

![빈 반복문에서는 코어 A가 cache line을 받아 카운터를 여러 번 올린 뒤 코어 B로 넘긴다. 카운터를 올리는 사이에 패킷 처리가 있으면 한 번 올릴 때마다 line이 두 코어 사이를 오간다](/images/blog/modern-recipes/diagrams/part9-06-line-moves.svg)

`fetch_add`가 돌려준 값이 자기가 마지막으로 받은 값보다 정확히 1 크면, 그 사이에 다른 스레드가 끼어들지 않은 것입니다. 네 스레드로 세어 보니 빈 반복문에서는 84~90%가 그랬고, 사이에 약 100 ns의 일이 있으면 4~11%였습니다. 빈 반복문은 이동 한 번의 비용을 여러 번으로 나눠 내므로 싸 보입니다.

<details>
<summary>streak.cpp — 끼어든 스레드가 있었는지 세는 프로그램</summary>

```cpp title="streak.cpp"
// streak.cpp - how often a thread gets the counter twice in a row
#include <atomic>
#include <cstdint>
#include <cstdio>
#include <thread>
#include <vector>

alignas(128) std::atomic<long> total;
alignas(128) std::atomic<long> own;
std::atomic<bool> go;

int main()
{
    for (int steps : {0, 100, 1000}) {
        total = 0; own = 0; go = false;
        long loops = 20000000 / (steps / 4 + 1);
        std::vector<std::thread> pool;
        for (int t = 0; t < 4; t++)
            pool.emplace_back([&, t, steps, loops] {
                uint32_t s = (uint32_t)t;
                long last = -2, hits = 0;
                while (!go) {}
                for (long i = 0; i < loops; i++) {
                    for (int k = 0; k < steps; k++) s = s * 1664525u + 1013904223u;
                    long v = total.fetch_add(1, std::memory_order_relaxed);
                    hits += v == last + 1;
                    last = v;
                }
                own += hits;
                volatile uint32_t keep = s; (void)keep;
            });
        go = true;
        for (auto &th : pool) th.join();
        printf("steps %d: nobody in between %.0f %%\n", steps, 100.0 * own / total);
    }
}
```

</details>

그래서 카운터만 올리는 벤치마크로는 실제 프로그램의 손해를 알 수 없습니다. 사이의 일까지 넣고 재야 합니다.

## 바꿀지 계산으로 정하기

스레드 하나가 카운터를 올리는 간격을 W, 공유해서 더 내는 시간을 C라고 하면, 처리량에서 잃는 몫은 C ÷ (W + C)입니다. 표의 가장 나쁜 값 168 ns를 넣은 계산입니다.

| 스레드마다 올리는 간격 W | 잃는 몫 | 판단 |
|---:|---:|---|
| 100 ns (초당 1,000만 번) | 63% | 나눈다 |
| 1 µs (초당 100만 번) | 14% | 재 보고 나눈다 |
| 10 µs (초당 10만 번) | 1.7% | 그대로 둔다 |
| 1 ms (초당 천 번) | 0.02% | 그대로 둔다 |

간격은 처리량으로 구합니다. 스레드 네 개가 초당 40만 패킷을 처리하면 스레드마다 초당 10만 번, 간격은 10 µs입니다. 공유 카운터를 넣은 채 잰 간격에는 C가 이미 들어 있으므로 C ÷ (잰 간격)으로 계산합니다. 간격이 C보다 훨씬 길면 두 계산이 거의 같습니다. 300 ns처럼 짧으면 36%와 56%로 갈립니다.

패킷마다 카운터를 세 개 올리면 C도 세 번 냅니다. 이때는 셋을 한 line에 모으면 이동이 줄 수 있으므로 그 모양대로 다시 잽니다.

C는 CPU와 스레드 수에 따라 달라지므로 168 ns를 보드에 그대로 쓰지 않습니다. `cost.cpp`를 대상에서 돌립니다. Linux에서는 `g++ -std=c++17 -O2 -pthread`로 빌드하고, `{1, 2, 4}`를 제품의 스레드 수로, 128을 대상의 cache line 크기에 맞게 바꿉니다. 크기를 찾는 법은 [9-09](/blog/embedded/modern-recipes/part9-09-false-sharing#몇-바이트를-띄우나)에 있습니다. 스레드가 여덟보다 많으면 `shard[8]`의 8도 함께 늘립니다. `too few undisturbed rounds`가 나오면 스레드가 코어보다 많거나 다른 프로그램이 코어를 쓰고 있는 것입니다. 값은 중앙값이므로 마감 시간이 있는 코드의 최악값으로 쓰지 않습니다.

나누기로 했다면 방법은 [9-09](/blog/embedded/modern-recipes/part9-09-false-sharing#카운터를-둘-곳-고르기)에 있습니다. 스레드마다 지역 변수로 세다가 가끔 자기 칸에 내보내는 방법까지 비교합니다. 합계를 읽는 쪽은 칸을 모두 더해야 하고, 더하는 동안에도 값이 올라가므로 정확한 한 순간의 값은 아닙니다. 한도를 정확히 지켜야 하는 카운터라면 나눌 수 없습니다.

## order는 속도가 아니라 뜻으로 고른다

패킷 카운터에는 그래도 `relaxed`를 씁니다. 빨라서가 아니라, 이 값으로 다른 데이터의 준비를 알리지 않는다는 뜻이 코드에 드러나기 때문입니다. 반대로 속도를 기대하고 아무 데나 `relaxed`를 넣으면 버그가 됩니다.

```cpp
// OK: nothing else depends on this counter
packets.fetch_add(1, std::memory_order_relaxed);

// Bad: the reader may see ready == true and still read old data
result = compute();
ready.store(true, std::memory_order_relaxed);

// Good: whoever sees true with an acquire load also sees result
result = compute();
ready.store(true, std::memory_order_release);
```

| 값의 쓰임 | order |
|---|---|
| 통계. 다른 데이터와 상관없음 | `relaxed` |
| 데이터를 넘기는 표시 | 쓰는 쪽 `release`, 읽는 쪽 `acquire` |
| 두 스레드가 자기 표시를 쓰고 상대 표시를 읽음 | `seq_cst` |

둘째 줄을 `relaxed`로 잘못 써서 검사 도구에 걸린 예는 [9-05](/blog/embedded/modern-recipes/part9-05-cas-patterns)에 있습니다. 셋째 줄은 `release`와 `acquire`로 부족합니다. [9-04의 실험](/blog/embedded/modern-recipes/part9-04-hazard-pointer#왜-releaseacquire로는-부족한가)에서 두 스레드가 모두 상대의 표시를 못 본 일이 500만 번 중 498만 번 넘게 나왔습니다. 헷갈리면 기본값인 `seq_cst`로 둡니다. 앞의 표처럼 64비트 Arm의 store에서는 `release`와 같은 명령입니다.

`volatile`은 이 표에 없습니다. 컴파일러가 읽기와 쓰기를 없애지 못하게 할 뿐이고, `volatile long packets; packets++;`는 두 스레드가 동시에 올리면 하나를 잃습니다.

## 읽으며 기다리는 스레드도 line을 가져간다

쓰는 스레드가 하나뿐이어도 다른 스레드가 같은 line을 계속 읽으면 느려집니다. 상태 표시를 카운터 옆에 두고 `while`로 기다리는 코드가 그렇습니다. 한 스레드가 2억 번 store하는 동안 다른 스레드가 무엇을 읽는지만 바꿨습니다. 같은 Mac에서 세 번 잰 범위입니다.

| 기다리는 스레드 | store 한 번 |
|---|---:|
| 없음 | 0.30 ns |
| 같은 line의 표시를 계속 읽음 | 0.51~0.55 ns |
| 같은 line을 읽되 매번 `yield` 명령 | 0.51~0.56 ns |
| 다른 line의 표시를 계속 읽음 | 0.30~0.31 ns |

`yield`를 넣어도 나아지지 않았고, 표시를 다른 line으로 옮기자 원래대로 돌아왔습니다. 여기서도 고칠 것은 명령이 아니라 자리입니다. 기다림이 길다면 읽지 않고 잠드는 편이 낫습니다. 그 선택은 [9-07](/blog/embedded/modern-recipes/part9-07-spinlock-vs-mutex)이 다룹니다.

<details>
<summary>spin.cpp — 측정 프로그램</summary>

```cpp
// spin.cpp — how a spinning reader slows a writer that stores to the same cache line
#include <atomic>
#include <chrono>
#include <cstdio>
#include <cstring>
#include <thread>

struct alignas(128) line { std::atomic<long> word; std::atomic<int> flag; };
line shared;                                   // chosen layout: verify the actual cache-line size
alignas(128) std::atomic<int> other_flag;        // separate when the target line size is <= 128 B
std::atomic<bool> stop;

int main(int argc, char **argv)
{
    if (argc != 2 || (std::strcmp(argv[1], "none") != 0 && std::strcmp(argv[1], "hot") != 0 &&
        std::strcmp(argv[1], "yield") != 0 && std::strcmp(argv[1], "otherline") != 0)) return 1;
    const char *mode = argv[1];                // none | hot | yield | otherline
    std::thread spinner([mode] {
        if (!std::strcmp(mode, "none")) return;
        std::atomic<int> &f = !std::strcmp(mode, "otherline") ? other_flag : shared.flag;
        bool yield = !std::strcmp(mode, "yield");
        while (!stop.load(std::memory_order_relaxed)) {
            while (f.load(std::memory_order_acquire) == 0 && !stop.load(std::memory_order_relaxed))
                if (yield) __asm__ volatile("yield" ::: "memory");
        }
    });
    constexpr long N = 200000000;
    auto t0 = std::chrono::steady_clock::now();
    for (long i = 0; i < N; i++) shared.word.store(i, std::memory_order_relaxed);
    std::chrono::duration<double, std::nano> d = std::chrono::steady_clock::now() - t0;
    stop = true;
    spinner.join();
    std::printf("spinner=%-9s writer %.2f ns per store\n", mode, d.count() / N);
}
```

```bash
clang++ -std=c++17 -O2 spin.cpp -o spin
for m in none hot yield otherline; do ./spin $m; done
```

</details>

## Cortex-M에서는 질문이 다르다

코어가 하나인 MCU에는 line을 빼앗아 갈 다른 코어가 없습니다. 거기서는 비용보다 **그 연산이 이 코어에 있는지**를 먼저 봅니다. `arm-none-eabi-gcc` 16.2.0에서 `relaxed`로 빌드한 결과입니다.

| 연산 | Cortex-M0+ | Cortex-M4, M7, M33 |
|---|---|---|
| 32비트 load | `ldr` | `ldr` |
| 32비트 `fetch_add` | `__atomic_fetch_add_4` 호출 | `ldrex`/`strex` 반복 |
| 64비트 load | `__atomic_load_8` 호출 | `__atomic_load_8` 호출 |
| 64비트 `fetch_add` | `__atomic_fetch_add_8` 호출 | `__atomic_fetch_add_8` 호출 |

호출이라고 적힌 칸은 링크할 때 ``undefined reference to `__atomic_fetch_add_8'``로 드러날 수 있습니다. 링크 옵션을 더해 없애기 전에 그 함수가 안에서 무엇을 하는지 봅니다. 잠금을 쓰는 구현이면, 잠금을 쥔 태스크를 끊고 들어온 인터럽트 핸들러가 같은 함수를 부를 때 풀리지 않는 잠금을 기다리게 됩니다. 인터럽트를 잠깐 막고 읽거나, 하위 32비트만 세고 태스크에서 넘침을 더하는 편이 분명합니다. 코드별 명령은 [9-02](/blog/embedded/modern-recipes/part9-02-wait-free#cortex-m-single-word-atomic)에 있습니다.

## 정리

1. 스레드마다 카운터를 올리는 간격 W를 구합니다.
2. 대상에서 `cost.cpp`로 C를 재고 C ÷ (W + C)를 계산합니다. 카운터를 넣은 채 잰 간격이면 C ÷ 간격입니다.
3. 무시할 만하면 카운터 하나에 `relaxed`로 두고, 크면 스레드마다 나눕니다.
4. order는 뜻에 맞게 고릅니다. 컴파일 옵션과 order를 바꿔 빨라졌다는 결과는 사이의 일까지 넣고 다시 잽니다.

## 다음 편

[9-07: Spinlock vs Mutex](/blog/embedded/modern-recipes/part9-07-spinlock-vs-mutex)에서는 값이 둘이라 atomic 하나로 끝나지 않을 때 어떤 잠금을 쓸지 고릅니다.

## 관련 항목

- [9-05: CAS 패턴](/blog/embedded/modern-recipes/part9-05-cas-patterns) — 더하기가 아닌 갱신을 atomic으로 만드는 법
- [9-09: False sharing 해결](/blog/embedded/modern-recipes/part9-09-false-sharing) — 나눈 카운터를 어디에 두어야 하는가
- [PE 4-08: Memory Ordering](/blog/embedded/performance-engineering/part4-08-memory-ordering) — x86-64와 32비트 Arm에서 order마다 나오는 명령
