---
title: "MPMC Queue 구현 — Bounded Ring·Sequence·CAS"
slug: "embedded/modern-recipes/part9-10-mpmc-queue"
date: 2026-04-18T09:09:00
description: "MPMC와 SPSC 차이, Vyukov bounded 큐 구현과 exactly-once 검사, mutex·moodycamel과의 처리량 비교, bounded와 unbounded를 정리합니다."
series: "Modern Embedded Recipes"
seriesOrder: 110
tags: [recipes, concurrency, queue, mpmc]
topics: ["embedded"]
---

## 한 줄 요약

> **"MPMC 큐는 slot마다 '지금 누구 차례인가'를 적어 두는 자료구조입니다."** SPSC는 head/tail 두 index로 충분하지만, 여기서 다루는 Vyukov bounded MPMC는 slot마다 sequence 번호를 둡니다. 모든 MPMC 설계가 같은 구조를 쓰는 것은 아닙니다. 이 글은 Vyukov의 bounded MPMC queue를 구현해 모든 값이 정확히 한 번 나오는지 확인하고, mutex 큐·moodycamel 큐와 처리량을 직접 비교합니다.

## 어떤 상황에서 쓰나

Worker pool, packet pipeline, 로그 수집처럼 여러 스레드가 넣고 여러 스레드가 꺼내는 곳입니다. 은행 번호표에 비유하면, 손님(생산자)과 창구(소비자)가 모두 여럿이라 번호표 기계 하나와 전광판 하나로는 모자라고, 창구마다 "몇 번 손님 차례인지"를 따로 표시해야 합니다. 그 표시가 slot의 sequence 번호입니다.

아래 측정에서 이 Mac의 4P/4C 조건으로는 `std::mutex` + `std::queue`가 Vyukov 큐와 moodycamel 큐보다 빨랐습니다. 아래 Vyukov bounded 큐는 mutex를 쓰지 않지만 엄밀한 의미의 lock-free는 아닙니다. 예약한 스레드가 멈췄을 때의 진행 보장과 처리량을 각각 확인해야 합니다.

## 핵심 개념

| 구성 | 필요한 것 |
|---|---|
| SPSC | head와 tail, 각자 한 스레드만 씀 ([9-01](/blog/embedded/modern-recipes/part9-01-lock-free-ring)) |
| MPMC (bounded, Vyukov) | slot마다 sequence 번호, enqueue·dequeue 위치를 CAS로 예약 |

Vyukov는 이 큐를 "MPMC, array-based, fails on overflow ... blocking producers and consumers queue"로 분류하고, "not lockfree in the official meaning, just implemented by means of atomic RMW operations w/o mutexes", 연산마다 CAS 한 번이라고 적습니다([1024cores, Bounded MPMC queue, 2022-11-27 보관본](https://web.archive.org/web/20221127075938/https://www.1024cores.net/home/lock-free-algorithms/queues/bounded-mpmc-queue)). 생산자가 위치를 예약하고 데이터를 다 쓰기 전에 멈추면, 그 slot을 기다리는 소비자도 진행하지 못하기 때문입니다.

라이브러리로는 다음이 있습니다.

| 큐 | 설명 | 근거 |
|-------|------|------|
| `boost::lockfree::queue` | lock-free MPMC 큐, Michael·Scott의 *Simple, Fast, and Practical Non-Blocking and Blocking Concurrent Queue Algorithms* 기반. `fixed_sized`·`capacity`로 고정 크기 설정 가능 | Boost 1.86 문서, Boost.Lockfree 개요·Rationale |
| `moodycamel::ConcurrentQueue` | MPMC 큐. README가 "not linearizable"이라고 밝힘. 한 생산자가 넣은 순서는 지키지만 생산자 사이의 전체 순서는 보장하지 않음 | concurrentqueue v1.0.4 README 48–52, 74–80행 |

기존 성능 표에는 Boost를 포함하지 않았고, moodycamel은 아래에서 측정했습니다. 보강 검증의 Boost 실행·도구 버전과 sanitizer 관찰은 별도 작업 기록에 남깁니다.

## 코드 / 실제 사용 예

### Vyukov bounded MPMC

1024cores 원문의 구조를 C++17로 옮기되 signed 차이 계산은 unsigned modular 차이로 바꿨습니다. 원문의 `intptr_t`끼리 빼는 식은 경계에서 signed overflow가 가능합니다. Capacity와 비교하는 ticket의 간격이 카운터 공간의 절반 미만이라는 계약을 유지하며, 한 연산이 멈춘 동안 카운터가 임의 횟수 wrap해도 안전하다는 뜻은 아닙니다. `pos + N`으로 slot을 다음 바퀴에 넘기는 구조는 같습니다. 원문은 64바이트 패딩을 쓰지만, 이 글의 측정 기계(M2)에서 macOS가 보고한 line 크기가 128이고 [9-09](/blog/embedded/modern-recipes/part9-09-false-sharing) 측정에서 128 B 배치가 유리했으므로 `alignas(128)`로 바꿨습니다.

```cpp
#pragma once
// mpmc.h — bounded MPMC queue after Dmitry Vyukov's 1024cores design
#include <atomic>
#include <cstddef>
#include <cstdint>
#include <cassert>
#include <type_traits>

template <typename T, size_t N>                  // N must be a power of two
class mpmc_queue {
    static_assert(N >= 2 && (N & (N - 1)) == 0 && N < SIZE_MAX / 2, "invalid capacity");
    static_assert(std::is_default_constructible_v<T> && std::is_nothrow_copy_assignable_v<T>,
                  "T must be default constructible and nothrow copy assignable");
    struct cell {
        std::atomic<size_t> seq;
        T data;
    };
    alignas(128) cell buf_[N];
    alignas(128) std::atomic<size_t> enq_pos_{0};
    alignas(128) std::atomic<size_t> deq_pos_{0};

public:
    explicit mpmc_queue(size_t base = 0) : enq_pos_(base), deq_pos_(base) {
        assert((base & (N - 1)) == 0);             // aligned empty starting ticket; normally zero
        for (size_t i = 0; i < N; i++) buf_[i].seq.store(base + i, std::memory_order_relaxed);
    }

    bool try_enqueue(const T &v)
    {
        size_t pos = enq_pos_.load(std::memory_order_relaxed);
        cell *c;
        for (;;) {
            c = &buf_[pos & (N - 1)];
            size_t seq = c->seq.load(std::memory_order_acquire);
            size_t delta = seq - pos;
            if (delta == 0) {
                if (enq_pos_.compare_exchange_weak(pos, pos + 1, std::memory_order_relaxed))
                    break;                       // slot is ours
            } else if (delta > SIZE_MAX / 2) {
                return false;                    // next slot is unavailable
            } else {
                pos = enq_pos_.load(std::memory_order_relaxed);   // someone moved ahead
            }
        }
        c->data = v;
        c->seq.store(pos + 1, std::memory_order_release);        // publish to consumers
        return true;
    }

    bool try_dequeue(T &out)
    {
        size_t pos = deq_pos_.load(std::memory_order_relaxed);
        cell *c;
        for (;;) {
            c = &buf_[pos & (N - 1)];
            size_t seq = c->seq.load(std::memory_order_acquire);
            size_t delta = seq - (pos + 1);
            if (delta == 0) {
                if (deq_pos_.compare_exchange_weak(pos, pos + 1, std::memory_order_relaxed))
                    break;
            } else if (delta > SIZE_MAX / 2) {
                return false;                    // next ticket is not ready
            } else {
                pos = deq_pos_.load(std::memory_order_relaxed);
            }
        }
        out = c->data;
        c->seq.store(pos + N, std::memory_order_release);        // hand the slot back to producers
        return true;
    }
};
```

예약 후 payload 대입이 예외를 던지면 sequence를 공개/반환하지 못해 구멍이 남습니다. 그래서 이 예는 `T`의 copy assignment를 noexcept로 제한합니다. 생성·초기화·파괴는 모든 사용자가 멈춘 상태에서만 수행합니다. 반환용 참조는 쓰기 가능한 별도 객체를 가리켜야 하며 buffer와 alias하지 않아야 합니다. Pointer를 넣는 경우 대상 객체의 소유권과 회수는 별도 계약입니다. 기본 `base=0`이며 다른 base는 N의 배수여야 합니다. Wrap 검증에서만 끝에 가까운 aligned base를 사용합니다.

Slot의 sequence 번호가 상태를 나타냅니다.

- `seq == pos`: 위치 `pos`의 생산자가 쓸 수 있습니다. 생산자가 `enq_pos_`를 CAS로 하나 올려 자리를 잡고, 데이터를 쓴 뒤 `seq = pos + 1`로 공개합니다.
- `seq == pos + 1`: 위치 `pos`의 소비자가 읽을 수 있습니다. 소비자가 `deq_pos_`를 CAS로 잡고, 읽은 뒤 `seq = pos + N`으로 다음 바퀴의 생산자에게 넘깁니다.
- `delta > SIZE_MAX / 2`이면 반 범위 계약 아래 뒤처진 sequence로 분류해 실패를 반환합니다. 그 밖의 양수 차이는 위치를 다시 읽습니다. `try_dequeue`의 false는 다음 ticket이 준비되지 않았다는 뜻이며, 다른 producer가 뒤의 slot을 공개했어도 앞의 예약이 끝나지 않았으면 false일 수 있습니다. 이를 선형화 가능한 전역 empty/full 판정으로 일반화하지 않습니다.

### 시험: 모든 값이 정확히 한 번 나오는가

합계와 개수만으로 exactly-once를 증명할 수 없습니다. 예를 들어 1,2,3,4 대신 1,1,4,4가 나와도 합계와 개수는 같습니다. 아래 `verify` 모드는 범위를 검사하고 값별 atomic 출현 횟수가 모두 1인지 확인합니다. 이 검사가 추가하는 메모리 접근과 경합 때문에 처리량 비교용 `bench` 모드와 구분합니다. `bench`에서는 count/sum 일치만 검사하므로 exactly-once 결과라고 부르지 않습니다.

생산자 P개가 각자 다른 값을 넣고, 소비자는 local sum/count를 모읍니다. 모든 producer가 끝났음을 acquire로 확인한 뒤 drain하며, 최종 검사는 모든 thread를 join한 뒤 수행합니다. Loop를 돌며 기다리는 호출자는 별도의 시간 상한을 갖지 않습니다.

```cpp
// qbench.cpp — verify with per-value counts; benchmark only when requested
#include "mpmc.h"
#include "spsc.h"
#ifndef OMIT_MOODYCAMEL
#include "concurrentqueue.h"
#endif
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <mutex>
#include <queue>
#include <thread>
#include <vector>

struct mutex_queue {
    std::mutex m; std::queue<unsigned long> q;
    bool try_enqueue(unsigned long v) { std::lock_guard<std::mutex> g(m); q.push(v); return true; }
    bool try_dequeue(unsigned long &v) { std::lock_guard<std::mutex> g(m); if (q.empty()) return false; v = q.front(); q.pop(); return true; }
};

template <class Q>
bool run(const char *name, Q &q, int P, int C, unsigned long per_producer, bool verify)
{
    std::atomic<int> producers_done{0};
    std::atomic<unsigned long> got{0}, sum{0}, invalid{0};
    const unsigned long total = per_producer * P;
    std::vector<std::atomic<unsigned>> seen(verify ? total : 0);
    for (auto &s : seen) s.store(0, std::memory_order_relaxed);
    std::vector<std::thread> t;
    auto t0 = std::chrono::steady_clock::now();
    for (int p = 0; p < P; p++)
        t.emplace_back([&, p] {
            for (unsigned long i = 0; i < per_producer; i++) {
                unsigned long v = p * per_producer + i + 1;
                while (!q.try_enqueue(v)) {}
            }
            producers_done.fetch_add(1, std::memory_order_release);
        });
    for (int c = 0; c < C; c++)
        t.emplace_back([&] {
            unsigned long v, s = 0, n = 0;
            auto record = [&](unsigned long value) {
                s += value; n++;
                if (verify) {
                    if (value < 1 || value > total) invalid.fetch_add(1);
                    else seen[value - 1].fetch_add(1, std::memory_order_relaxed);
                }
            };
            for (;;) {
                if (q.try_dequeue(v)) { record(v); continue; }
                if (producers_done.load(std::memory_order_acquire) == P) {
                    while (q.try_dequeue(v)) record(v);
                    break;
                }
            }
            sum += s; got += n;
        });
    for (auto &x : t) x.join();
    std::chrono::duration<double> d = std::chrono::steady_clock::now() - t0;
    const unsigned long expect = total * (total + 1) / 2;
    bool ok = sum == expect && got == total && invalid == 0;
    if (verify) for (auto &s : seen) if (s.load() != 1) ok = false;
    std::printf("%-12s %dP/%dC %s %6.1f M items/s %s\n", name, P, C,
                verify ? "verify" : "bench", total / d.count() / 1e6,
                ok ? (verify ? "each value once" : "count/sum ok") : "CHECK FAILED");
    return ok;
}

int main(int argc, char **argv)
{
    static_assert(sizeof(unsigned long) == 8, "this fixture requires LP64");
    if (argc > 3) return 2;
    char *end;
    unsigned long n = argc > 1 ? std::strtoul(argv[1], &end, 10) : 2000000;
    if (argc > 1 && (end == argv[1] || *end != '\0')) return 2;
    if (n < 1 || n > 2000000) return 2;          // bounds sums, counts and validation storage
    const char *mode = argc > 2 ? argv[2] : "verify";
    if (std::strcmp(mode, "verify") && std::strcmp(mode, "bench")) return 2;
    bool verify = !std::strcmp(mode, "verify"), ok = true;
    { static spsc_queue<unsigned long, 1024> q; ok = run("spsc", q, 1, 1, n, verify) && ok; }
    { static mpmc_queue<unsigned long, 1024> q; ok = run("vyukov", q, 1, 1, n, verify) && ok; }
    { static mpmc_queue<unsigned long, 1024> q; ok = run("vyukov", q, 4, 4, n, verify) && ok; }
#ifndef OMIT_MOODYCAMEL
    { moodycamel::ConcurrentQueue<unsigned long> q(1024); ok = run("moodycamel", q, 4, 4, n, verify) && ok; }
#endif
    { mutex_queue q; ok = run("mutex+queue", q, 4, 4, n, verify) && ok; }
    return !ok;
}
```

```cpp
#pragma once
// spsc.h — single-producer single-consumer ring for comparison
#include <atomic>
#include <cstddef>
#include <type_traits>

template <typename T, size_t N>
struct spsc_queue {
    static_assert(N >= 2 && (N & (N - 1)) == 0, "N must be a power of two");
    static_assert(std::is_nothrow_copy_assignable_v<T>, "copy assignment must not throw");
    alignas(128) std::atomic<size_t> head{0};
    alignas(128) std::atomic<size_t> tail{0};
    alignas(128) T buf[N];

    bool try_enqueue(const T &v) {
        size_t h = head.load(std::memory_order_relaxed);
        size_t n = (h + 1) & (N - 1);
        if (n == tail.load(std::memory_order_acquire)) return false;
        buf[h] = v;
        head.store(n, std::memory_order_release);
        return true;
    }
    bool try_dequeue(T &v) {
        size_t t = tail.load(std::memory_order_relaxed);
        if (t == head.load(std::memory_order_acquire)) return false;
        v = buf[t];
        tail.store((t + 1) & (N - 1), std::memory_order_release);
        return true;
    }
};
```

아래 성능과 TSan 출력은 수정 전 코드의 기존 기록입니다. 이번 verify·입력·wrap·예외 계약의 검증 결과와 구분하고, verify 모드의 처리량을 benchmark 수치로 사용하지 않습니다.

```text
host: Apple M2 Pro (8P+4E), macOS 27.2.1, Apple clang 21.0.0; moodycamel concurrentqueue v1.0.4
$ clang++ -std=c++17 -O2 qbench.cpp -o qbench && ./qbench   # 3 rounds, 2M items per producer
spsc         1P/1C    21.7 M items/s  all items once
vyukov       1P/1C    75.9 M items/s  all items once
vyukov       4P/4C     5.4 M items/s  all items once
moodycamel   4P/4C     6.2 M items/s  all items once
mutex+queue  4P/4C    13.9 M items/s  all items once
spsc         1P/1C    19.7 M items/s  all items once
vyukov       1P/1C    63.1 M items/s  all items once
vyukov       4P/4C     6.0 M items/s  all items once
moodycamel   4P/4C     5.9 M items/s  all items once
mutex+queue  4P/4C    14.5 M items/s  all items once
spsc         1P/1C    18.5 M items/s  all items once
vyukov       1P/1C    49.1 M items/s  all items once
vyukov       4P/4C     6.5 M items/s  all items once
moodycamel   4P/4C     5.6 M items/s  all items once
mutex+queue  4P/4C    15.6 M items/s  all items once
$ clang++ -std=c++17 -O1 -g -fsanitize=thread qbench.cpp -o qbench_tsan && ./qbench_tsan 20000 2>&1 | grep -E '^(spsc|vyukov|moodycamel|mutex)|SUMMARY' | sort | uniq -c
   1 moodycamel   4P/4C     0.2 M items/s  all items once
   1 mutex+queue  4P/4C     0.3 M items/s  all items once
   1 spsc         1P/1C     1.8 M items/s  all items once
   3 SUMMARY: ThreadSanitizer: data race concurrentqueue.h:2544 in bool moodycamel::ConcurrentQueue<unsigned long, moodycamel::ConcurrentQueueDefaultTraits>::ImplicitProducer::enqueue<(moodycamel::ConcurrentQueue<unsigned long, moodycamel::ConcurrentQueueDefaultTraits>::AllocationMode)1, unsigned long const&>(unsigned long const&)
   1 vyukov       1P/1C     3.2 M items/s  all items once
   1 vyukov       4P/4C     2.0 M items/s  all items once
```

기존 실행에서 합계와 개수는 맞았지만 그것만으로 값별 exactly-once를 확인한 것은 아닙니다. 위 로그의 `all items once`는 당시 checker가 붙인 부정확한 라벨입니다. 수정한 `verify`의 출현 횟수 검사와 구분합니다. TSan 판에서 기존 Vyukov 큐와 SPSC, mutex 큐 실행에서는 경고가 없었고, moodycamel은 `concurrentqueue.h` 2544행(slot에 원소를 placement-new하는 줄)에서 data race 경고가 세 번 나왔습니다. v1.0.4 원문에는 TSan의 lock-free 코드 false report 가능성과 일부 bulk 경로의 `no_sanitize("thread")`가 명시되어 있습니다. 내부 acquire/release fence도 사용합니다. 따라서 경고나 무경고만으로 라이브러리의 정당성을 판정하지 않습니다. 자체 큐의 sanitizer 검사와 라이브러리를 포함한 integration 결과를 따로 기록하고, 새 경고를 조용히 숨기거나 전체 검증 통과로 세지 않습니다([v1.0.4 헤더](https://github.com/cameron314/concurrentqueue/blob/v1.0.4/concurrentqueue.h)).

### SPSC 비교

위 `spsc.h`는 [9-01](/blog/embedded/modern-recipes/part9-01-lock-free-ring)의 ring과 같은 구조입니다. 생산자·소비자가 하나씩이면 CAS 없이 load/store만으로 됩니다. 다만 이 측정의 1P/1C에서는 SPSC(18.5~21.7 M items/s)가 Vyukov 큐(49.1~75.9)보다 느렸습니다. SPSC는 원소마다 상대의 index(공유 head/tail)를 읽어야 하지만, Vyukov 큐는 각자 slot의 sequence만 봅니다. Vyukov는 이 구조를 "Producers and consumers are separated from each other (as in the two-lock queue), i.e. do not touch the same data while queue is not empty"라고 설명합니다(위 1024cores 보관본). "SPSC가 항상 가장 빠르다"는 이 측정에서는 성립하지 않았습니다.

### moodycamel::ConcurrentQueue

```cpp
#include "concurrentqueue.h"

moodycamel::ConcurrentQueue<int> q;
q.enqueue(42);
int v;
q.try_dequeue(v);

int items[16];
size_t n = q.try_dequeue_bulk(items, 16);   /* take up to 16 at once */
```

v1.0.4 헤더에서 `enqueue`(995행), `try_dequeue`(1125행), `try_dequeue_bulk`(1231행)를 확인했습니다. Unbounded가 기본이라 생산자가 계속 빠르면 메모리를 계속 씁니다. 위 측정의 4P/4C에서 5.6~6.2 M items/s였습니다. `qbench`는 `enqueue`가 아니라 `try_enqueue`를 부르는데, README(277행)는 "`try_enqueue`, unlike just plain `enqueue`, will never allocate memory"라고 적습니다. 이는 README의 element storage 계약입니다. Implicit producer의 최초 등록 등 보조 경로까지 포함한 전 과정의 무할당·시간 상한 증명은 아닙니다. 수정판은 1024 용량으로 미리 구성하지만 producer별 block 배분 때문에 strict bounded 큐와 동일한 capacity/full 의미도 아닙니다.

## 측정 / 성능 비교

위 `qbench` 세 라운드의 범위입니다(Apple M2 Pro, macOS 27.2.1, Apple clang 21.0.0, `-O2`, 원소는 `unsigned long`, 큐 크기 1024).

| 큐 | 1P/1C (M items/s) | 4P/4C (M items/s) |
| --- | --- | --- |
| SPSC ring | 18.5~21.7 | — |
| Vyukov bounded MPMC | 49.1~75.9 | 5.4~6.5 |
| moodycamel `ConcurrentQueue` | — | 5.6~6.2 |
| `std::mutex` + `std::queue` | — | 13.9~15.6 |

4P/4C에서는 mutex 큐가 Vyukov 큐와 moodycamel 큐의 두 배 넘게 빨랐습니다. 원소가 작고 enqueue·dequeue 사이에 하는 일이 없어 경합이 가장 심한 조건입니다. 원소를 처리하는 일이 긴 경우나 스레드 수가 코어 수보다 많아 lock을 쥔 스레드가 선점되는 경우는 이 글에서 재지 않았으므로, 그런 조건에서는 실제 작업을 넣고 다시 잽니다.

## 자주 보는 함정

> ⚠️ `fetch_add` 하나로 MPMC를 만듦

```cpp
size_t pos = head.fetch_add(1);
buf[pos & mask] = v;    /* no way to know the slot was consumed, or for a consumer to know it is filled */
```

`fetch_add`는 카운터가 겹치지 않는 동안 서로 다른 ticket을 줄 뿐, modulo로 매핑한 buffer 칸의 독점권까지 주지 않습니다. Ring 한 바퀴 간격의 ticket은 같은 칸이어서 생산자끼리도 충돌할 수 있습니다. 문제는 그 칸이 *이전 바퀴의 값이 아직 읽히지 않은 칸*인지, 소비자 입장에서 *값이 다 쓰인 칸*인지 알 방법이 없다는 것입니다. Vyukov 큐의 sequence 번호가 바로 그 두 정보를 칸마다 담습니다.

> ⚠️ Unbounded라고 capacity를 잊음

```cpp
moodycamel::ConcurrentQueue<Big> q;
for (;;) q.enqueue(make_big());    /* grows until memory runs out */
```

생산자가 소비자보다 빠르면 메모리가 계속 늘어납니다. Bounded 큐는 `try_enqueue`가 `false`를 돌려주므로, 그때 버릴지·기다릴지·덮어쓸지를 정해 둡니다.

> ⚠️ head와 tail을 같은 line에

```cpp
struct queue {
    std::atomic<size_t> head;
    std::atomic<size_t> tail;     /* same cache line */
};
```

[9-09](/blog/embedded/modern-recipes/part9-09-false-sharing)의 측정처럼 간격은 대상 칩의 line 크기로 둡니다. M2에서는 64 B로도 부족했습니다.

> ⚠️ SPSC 큐를 MPMC로 씀

```cpp
spsc_queue<unsigned long, 1024> q;
std::thread p1([&] { q.try_enqueue(1); });   /* two producers on an SPSC queue */
std::thread p2([&] { q.try_enqueue(2); });
```

SPSC의 `try_enqueue`는 `head`를 읽고 쓰는 사이에 다른 생산자가 끼어들지 않는다고 가정합니다. 생산자가 둘이면 같은 칸을 쓰고 한 값이 사라집니다. 타입 이름으로 구분해 섞어 쓰지 않습니다.

> ⚠️ 큰 원소를 값으로 넣음

```cpp
mpmc_queue<huge_struct, 1024> q;    /* every enqueue/dequeue copies huge_struct */
```

큰 원소는 pool에서 할당한 포인터나 index만 큐에 넣습니다. FreeRTOS queue에서의 같은 판단은 [6-06](/blog/embedded/modern-recipes/part6-06-queue-usage)에 있습니다.

## 정리

- MPMC 큐는 slot마다 sequence 번호를 두어 "쓸 차례"와 "읽을 차례"를 칸 단위로 표시합니다.
- 기존 count/sum 검사만으로 exactly-once를 입증할 수 없으므로 수정 verify는 범위·값별 횟수를 검사합니다. 자체 큐의 sanitizer와 라이브러리 integration을 구분합니다. 원저자는 이 큐를 엄밀한 의미의 lock-free가 아니라고 분류합니다.
- 이 Mac의 4P/4C에서는 `std::mutex` + `std::queue`가 Vyukov 큐와 moodycamel보다 빨랐습니다. 처리량은 실제 작업으로 재야 합니다.
- 1P/1C에서는 Vyukov 큐가 단순 SPSC ring보다 빨랐습니다.
- moodycamel은 linearizable하지 않고, TSan이 내부에서 경고를 냈습니다.
- Bounded 큐는 가득 찼을 때의 정책을, unbounded 큐는 메모리 상한을 정해 둡니다.

이 글로 Part 9 **Concurrency 응용**을 마칩니다.

## 관련 항목

- [9-01: Lock-Free Ring Buffer](/blog/embedded/modern-recipes/part9-01-lock-free-ring)
- [9-05: CAS 패턴](/blog/embedded/modern-recipes/part9-05-cas-patterns)
- [9-08: ABA 문제 회피](/blog/embedded/modern-recipes/part9-08-aba-problem)
- [9-09: False Sharing 해결](/blog/embedded/modern-recipes/part9-09-false-sharing)
- [6-06: Queue 활용](/blog/embedded/modern-recipes/part6-06-queue-usage)
- [ECPP 4-04: Lock-Free Container](/blog/embedded/embedded-cpp/part4-04-lock-free-container)
- [PE 4-07: Lock-Free](/blog/embedded/performance-engineering/part4-07-lock-free)
