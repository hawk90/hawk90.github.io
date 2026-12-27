---
title: "MPMC Queue 구현 — Bounded Ring·Sequence·CAS"
slug: "embedded/modern-recipes/part9-10-mpmc-queue"
date: 2026-04-18T09:09:00
description: "작업 스레드 풀의 큐로 mutex 큐와 lock 없는 큐 중 무엇을 쓸지 정하고, Vyukov 큐가 칸마다 순번을 두는 까닭과 생산자가 멈추면 뒤의 작업까지 못 꺼내는 순간을 실행으로 확인합니다."
series: "Modern Embedded Recipes"
seriesOrder: 110
tags: [recipes, concurrency, queue, mpmc]
topics: ["embedded"]
---

## 한 줄 요약

> **작업 스레드 풀의 큐는 용량이 정해진 mutex 큐로 시작합니다.** 할 일이 없을 때 스레드를 재우는 일까지 함께 해결되기 때문입니다. mutex가 문제라는 것을 측정으로 확인했을 때 칸마다 순번을 둔 큐를 검토합니다. 그 큐도 넣던 스레드가 멈추면 뒤의 작업을 꺼내지 못합니다.

## 어떤 상황에서 쓰나

게이트웨이에서 수신 스레드 네 개가 패킷을 작업으로 만들고, 작업 스레드 네 개가 처리한다고 합시다. 어느 수신 스레드가 만든 작업이든 노는 작업 스레드가 가져가면 되므로 큐 하나를 함께 씁니다. 넣는 쪽인 생산자와 꺼내는 쪽인 소비자가 모두 여럿인 이런 큐를 MPMC(Multi-Producer Multi-Consumer) 큐라고 합니다.

구현은 여러 가지입니다. mutex로 감싼 큐, 직접 만든 lock 없는 큐, 라이브러리가 있습니다. 이 글은 두 질문에 답합니다. **작업 스레드 풀에는 무엇을 쓰나? 그리고 lock 없는 큐는 왜 칸마다 순번이 필요한가?** 두 번째 답을 알면 lock 없는 큐가 무엇을 해결하고 무엇을 해결하지 못하는지 보여서 첫 번째 답이 쉬워집니다.

생산자와 소비자가 하나씩이면 이 글의 큐는 필요 없습니다. [9-01](/blog/embedded/modern-recipes/part9-01-lock-free-ring)의 ring이 더 단순합니다.

## 먼저 mutex 큐로 만들기

작업 스레드 풀의 큐가 할 일은 값을 옮기는 것만이 아닙니다. 할 일이 없으면 작업 스레드를 재우고, 가득 차면 수신 스레드를 기다리게 하고, 프로그램을 끝낼 때 자고 있는 스레드를 모두 깨워야 합니다. mutex와 조건 변수(condition variable)를 쓰면 셋을 한곳에서 처리합니다.

```cpp
#pragma once
// work_queue.h — bounded queue for a worker pool: sleeps when full or empty
#include <condition_variable>
#include <cstddef>
#include <deque>
#include <mutex>
#include <optional>
#include <utility>

template <typename T>
class work_queue {
public:
    explicit work_queue(std::size_t capacity) : capacity_(capacity) {}

    // Waits while the queue is full. Returns false once the queue is closed.
    bool push(T value)
    {
        std::unique_lock<std::mutex> lock(mutex_);
        not_full_.wait(lock, [&] { return closed_ || items_.size() < capacity_; });
        if (closed_) return false;
        items_.push_back(std::move(value));
        lock.unlock();
        not_empty_.notify_one();
        return true;
    }

    // Waits while the queue is empty. Empty result: closed and fully drained.
    std::optional<T> pop()
    {
        std::unique_lock<std::mutex> lock(mutex_);
        not_empty_.wait(lock, [&] { return closed_ || !items_.empty(); });
        if (items_.empty()) return std::nullopt;
        std::optional<T> value(std::move(items_.front()));
        items_.pop_front();
        lock.unlock();
        not_full_.notify_one();
        return value;
    }

    void close()
    {
        {
            std::lock_guard<std::mutex> lock(mutex_);
            closed_ = true;
        }
        not_empty_.notify_all();
        not_full_.notify_all();
    }

private:
    std::mutex mutex_;
    std::condition_variable not_empty_, not_full_;
    std::deque<T> items_;
    const std::size_t capacity_;
    bool closed_ = false;
};
```

조건 변수의 `wait()`에는 기다릴 조건을 함께 넘깁니다. `wait()`는 자는 동안 lock을 풀고, 깨어나면 다시 얻습니다. 그래서 그 사이에 다른 스레드가 값을 넣거나 꺼낼 수 있습니다. 깨어났을 때 다른 스레드가 먼저 가져갔을 수도 있으므로, 조건이 참인지 다시 확인하고 아니면 다시 잠듭니다. `notify_one()`은 lock을 푼 뒤에 부릅니다. 깨어난 스레드가 아직 잡힌 lock을 다시 기다리지 않게 하려는 것입니다.

작업 스레드는 `pop()`이 빈 값을 줄 때까지 돌면 됩니다. `close()` 뒤에도 큐에 이미 들어간 작업은 모두 꺼내고 나서 끝납니다. 큐가 가득 차 `push()` 안에서 기다리던 작업은 다릅니다. `push()`가 `false`를 돌려주고 그 작업은 큐에 들어가지 않습니다. 버리면 안 되는 작업이라면 수신 스레드를 먼저 끝낸 뒤 `close()`를 부르거나, `false`를 받은 쪽에서 직접 처리합니다.

```cpp
void worker(work_queue<job> &queue)
{
    while (std::optional<job> item = queue.pop())
        handle(*item);
}
```

용량은 반드시 정합니다. 처리보다 수신이 빠른 동안 큐가 계속 커지면 메모리가 떨어질 때까지 문제가 드러나지 않습니다. 용량이 있으면 `push()`가 기다리므로 수신 쪽에서 바로 보입니다. 기다릴 수 없는 수신 스레드라면 기다리는 대신 실패를 돌려주는 함수를 추가하고, 버린 개수를 셉니다.

### mutex가 문제가 되는 때

lock을 쥔 시간은 값 하나를 옮기는 동안뿐이라, 작업 하나를 처리하는 시간이 길면 큐는 눈에 띄지 않습니다. 작업이 아주 짧고 스레드가 많으면 lock을 기다리는 시간이 커집니다. 이때도 큐를 바꾸기 전에 **작업을 여러 개씩 묶어** 넣고 꺼내는 방법을 먼저 봅니다. 32개를 한 번에 옮기면 lock을 잡는 횟수가 32분의 1이 됩니다. 꺼내는 쪽이라면 lock을 한 번 얻은 채 `items_`에서 최대 32개를 `std::vector`로 옮기고, 자리가 여러 개 났으므로 `not_full_.notify_all()`을 부릅니다.

실시간 스레드가 이 큐를 쓴다면 다른 문제가 있습니다. 낮은 우선순위 스레드가 lock을 쥔 채 밀려나면 높은 우선순위 스레드도 기다립니다. `std::mutex`에는 우선순위 상속을 켜는 표준 방법이 없습니다. [6-10](/blog/embedded/modern-recipes/part6-10-priority-inversion)의 `PTHREAD_PRIO_INHERIT`를 켠 pthread mutex로 바꿉니다. `std::condition_variable`은 `std::mutex`와만 쓸 수 있으므로 조건 변수도 `pthread_cond_t`로 함께 바꿉니다.

## lock 없는 큐에는 왜 순번이 필요한가

lock을 없애고 위치만 atomic으로 바꾸면 될 것 같습니다. 생산자마다 `fetch_add`로 다른 위치를 받아 가는 방법입니다.

```cpp
// Bad: a ticket says where to write, not whether the slot is free
std::size_t pos = head.fetch_add(1);
buffer[pos % N] = value;
```

생산자끼리 같은 번호를 받지는 않습니다. 그러나 두 가지를 알 수 없습니다. 이 칸에 한 바퀴 전의 값이 아직 남아 있는지, 그리고 소비자가 볼 때 이 칸에 값을 **다 썼는지**입니다. 번호를 받은 순간과 다 쓴 순간 사이에 틈이 있어서 `head`만 보고는 알 수 없습니다.

Dmitry Vyukov의 큐는 이 두 가지를 칸마다 적어 둡니다. 칸마다 순번(sequence)이 하나씩 있고, 위치 `pos`의 칸은 다음 순서로 바뀝니다.

| 칸의 순번 | 뜻 | 다음에 할 일 |
|---|---|---|
| `pos` | 비어 있음 | 생산자가 예약하고 값을 쓴 뒤 `pos + 1`로 바꿈 |
| `pos + 1` | 값이 있음 | 소비자가 예약하고 값을 읽은 뒤 `pos + N`으로 바꿈 |
| `pos + N` | 다음 바퀴에서 비어 있음 | 위치 `pos + N`의 생산자가 씀 |

칸이 네 개인 큐로 따라가 봅니다. 아래 그림의 2단계에서 생산자 A는 칸 0을 예약하고 값을 쓰는 도중에 멈춥니다. 3단계에서 생산자 B는 칸 1에 작업을 넣는 데 성공합니다. 이때 소비자는 칸 0의 순번이 1이 되기를 기다리므로, 작업 1이 있는데도 꺼내지 못합니다.

![칸 네 개의 순번이 바뀌는 다섯 단계. A가 칸 0을 예약하고 멈춘 사이 B가 칸 1에 작업 1을 넣으면, 칸 0의 순번이 아직 0이라 꺼내기는 false를 돌려준다. A가 다 쓰면 순번이 1이 되어 작업 0과 1이 차례로 나온다.](/images/blog/modern-recipes/diagrams/part9-10-slot-sequence.svg)

### 구현

다음 코드는 Vyukov의 구조를 C++17로 옮긴 것입니다. 볼 곳은 두 함수의 대칭입니다. 둘 다 칸의 순번을 읽고, 차례가 맞으면 CAS(compare-and-swap)로 위치를 예약하고, 값을 옮긴 뒤 순번을 바꿉니다. CAS는 값이 예상과 같을 때만 바꾸는 명령이며, 실패했을 때의 처리는 [9-05](/blog/embedded/modern-recipes/part9-05-cas-patterns)에서 다룹니다.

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

값을 쓴 뒤의 `release`와 값을 읽기 전의 `acquire`가 짝입니다. 소비자가 새 순번을 보았다면 그 전에 쓴 값도 보입니다. 반대 방향도 같습니다. 소비자가 값을 다 읽은 뒤 `pos + N`을 `release`로 적고, 다음 바퀴의 생산자가 그것을 `acquire`로 읽습니다. 그래서 생산자는 아직 읽는 중인 값을 덮어쓰지 않습니다. 위치를 예약하는 CAS는 누가 이 칸을 쓸지만 정하므로 `relaxed`로 충분합니다.

`delta`는 부호 없는 뺄셈입니다. 순번이 위치보다 뒤처져 있으면 결과가 아주 큰 수가 되므로 `SIZE_MAX / 2`보다 큰지로 구분합니다. 원문은 부호 있는 정수로 바꿔 뺍니다. 32비트 MCU처럼 위치가 실제로 한 바퀴 돌 수 있는 곳에서는 그 뺄셈이 넘칠 수 있고, C++에서 부호 있는 정수의 넘침은 정의되지 않은 동작입니다.

값의 복사가 예외를 던지면 예약한 칸의 순번을 아무도 바꾸지 않아 큐가 영영 막힙니다. 그래서 복사가 예외를 던지지 않는 타입만 받습니다. 큰 구조체는 값 대신 미리 만들어 둔 버퍼의 번호를 넣습니다. 복사하는 시간만큼 칸이 "쓰는 중"으로 남기 때문입니다. `alignas(128)`은 위치 두 개가 같은 cache line에 놓이지 않게 하며, 값은 대상 칩에 맞춥니다([9-09](/blog/embedded/modern-recipes/part9-09-false-sharing)).

## 넣던 스레드가 멈추면

그림의 3단계는 우연히 만들기 어렵습니다. 예약과 공개 사이는 명령 몇 개뿐이라서입니다. 대신 값을 복사하는 함수에서 일부러 멈추면 큐를 고치지 않고도 재현할 수 있습니다. 아래 `job`은 번호가 0일 때만 복사 도중에 기다립니다.

```cpp
// stall.cpp — a producer stops between reserving slot 0 and publishing it
#include "mpmc.h"
#include <cstdio>
#include <thread>

std::atomic<bool> copying{false}, resume{false};

struct job {
    int id = -1;
    job() = default;
    explicit job(int n) : id(n) {}
    job(const job &) = default;
    job &operator=(const job &other) noexcept
    {
        if (other.id == 0 && !resume.load()) {          // job 0 stalls while being copied in
            copying.store(true);
            while (!resume.load()) std::this_thread::yield();
        }
        id = other.id;
        return *this;
    }
};

int main()
{
    static mpmc_queue<job, 4> queue;
    job out;

    std::thread a([] { queue.try_enqueue(job(0)); });
    while (!copying.load()) std::this_thread::yield();  // A owns slot 0, not published yet

    const bool put = queue.try_enqueue(job(1));         // B fills slot 1
    const bool got = queue.try_dequeue(out);
    std::printf("A stalled: enqueue(1)=%s, dequeue=%s\n", put ? "true" : "false", got ? "true" : "false");

    resume.store(true);
    a.join();
    while (queue.try_dequeue(out)) std::printf("A resumed: dequeued job %d\n", out.id);
}
```

아래 출력과 뒤의 검사는 Apple M2 Pro, macOS 27.2.1, Apple clang 21에서 실행한 것입니다.

```text
$ clang++ -std=c++17 -O2 stall.cpp -o stall && ./stall
A stalled: enqueue(1)=true, dequeue=false
A resumed: dequeued job 0
A resumed: dequeued job 1
```

A가 멈춘 동안 B는 넣는 데 성공했고, 소비자는 실패했습니다. 따라서 `try_dequeue()`의 `false`는 "큐가 비었다"가 아니라 **"다음 차례의 칸이 아직 준비되지 않았다"**입니다. `false`를 보고 일이 모두 끝났다고 판단해 스레드를 끝내면 작업이 남습니다. 끝내는 조건은 생산자가 모두 끝났다는 신호와 함께 확인합니다.

같은 상황을 mutex 큐와 비교하면 다음과 같습니다.

| 멈춘 스레드 | mutex 큐 | Vyukov 큐 |
|---|---|---|
| 넣는 도중의 생산자 | 넣기와 꺼내기가 모두 기다림 | 다른 생산자는 가득 찰 때까지 넣음. 소비자는 그 칸에서 막힘 |
| 꺼내는 도중의 소비자 | 넣기와 꺼내기가 모두 기다림 | 다른 소비자는 계속 꺼냄. 생산자는 한 바퀴 돌아 그 칸에서 막힘 |

그래서 원저자도 이 큐를 공식적인 의미의 lock-free는 아니라고 적습니다. mutex를 쓰지 않는다는 것과 한 스레드가 멈춰도 나머지가 진행한다는 것은 다른 성질입니다.

실시간 우선순위를 쓰면 이 차이가 멈춤으로 나타날 수 있습니다. 코어 하나에서 낮은 우선순위 생산자가 칸을 예약하고 밀려난 뒤, 높은 우선순위 소비자가 `try_dequeue()`를 쉬지 않고 반복한다고 합시다. 소비자가 코어를 내주지 않으므로 생산자는 칸을 완성하지 못합니다. mutex라면 기다리는 스레드가 잠들고, 우선순위 상속으로 lock을 쥔 스레드를 올릴 수도 있습니다. 이 큐에서는 운영체제가 누구를 기다리는지 모르므로 그런 도움을 받지 못합니다.

## 모든 값이 정확히 한 번 나오는지 확인하기

큐를 바꾸거나 고쳤다면 값이 사라지거나 두 번 나오지 않는지 확인합니다. 개수와 합계만 맞춰 보는 검사는 부족합니다. 1, 2, 3, 4 대신 1, 1, 4, 4가 나와도 개수와 합계가 같습니다. 아래 검사는 값마다 나온 횟수를 셉니다.

위치가 `size_t`의 끝을 넘어 0으로 돌아가는 순간도 지나가게 합니다. 처음부터 그만큼 돌릴 수는 없으므로 시작 위치를 끝에서 4,096 앞으로 둡니다.

```cpp
// verify.cpp — four producers, four consumers: does every value come out exactly once?
#include "mpmc.h"
#include "work_queue.h"
#include <cstdio>
#include <thread>
#include <vector>

constexpr int PRODUCERS = 4, CONSUMERS = 4;
constexpr int PER_PRODUCER = 100000, TOTAL = PRODUCERS * PER_PRODUCER;

template <class Put, class Take, class Finish>
void run(const char *name, Put put, Take take, Finish finish)
{
    std::vector<std::atomic<int>> seen(TOTAL);
    for (auto &count : seen) count.store(0);
    std::vector<std::thread> producers, consumers;
    for (int p = 0; p < PRODUCERS; p++)
        producers.emplace_back([&, p] {
            for (int i = 0; i < PER_PRODUCER; i++) put(p * PER_PRODUCER + i);
        });
    for (int c = 0; c < CONSUMERS; c++)
        consumers.emplace_back([&] {
            for (int value; take(value);) seen.at(value).fetch_add(1);
        });
    for (auto &t : producers) t.join();
    finish();
    for (auto &t : consumers) t.join();

    int lost = 0, repeated = 0;
    for (auto &count : seen) { lost += count.load() == 0; repeated += count.load() > 1; }
    std::printf("%-10s %d values: lost %d, repeated %d\n", name, TOTAL, lost, repeated);
}

int main()
{
    work_queue<int> locked(1024);
    run("work_queue", [&](int v) { locked.push(v); },
        [&](int &v) { auto item = locked.pop(); if (item) v = *item; return item.has_value(); },
        [&] { locked.close(); });

    // start 4096 tickets before size_t wraps around, so the run crosses zero
    static mpmc_queue<int, 1024> slots(SIZE_MAX - 4095);
    std::atomic<bool> done{false};
    run("mpmc_queue", [&](int v) { while (!slots.try_enqueue(v)) std::this_thread::yield(); },
        [&](int &v) {
            for (;;) {
                const bool last = done.load();          // read before trying
                if (slots.try_dequeue(v)) return true;
                if (last) return false;
                std::this_thread::yield();
            }
        },
        [&] { done.store(true); });
}
```

```text
$ clang++ -std=c++17 -O2 verify.cpp -o verify && ./verify
work_queue 400000 values: lost 0, repeated 0
mpmc_queue 400000 values: lost 0, repeated 0
```

`last`를 꺼내기 **전에** 읽는 순서가 중요합니다. 꺼내기에 실패한 뒤 `done`을 확인하면, 그 사이에 마지막 값이 들어오고 `done`이 참이 되어 값을 남긴 채 끝날 수 있습니다.

이 검사를 `-fsanitize=thread`를 붙여 한 번 더 돌립니다. 두 큐 모두 경고가 없었습니다. 같은 도구로 값을 쓴 뒤의 `release`를 `relaxed`로 바꾼 큐를 돌리면 데이터 레이스 경고가 나옵니다. 경고가 없다고 모든 실행 순서가 안전하다는 증명은 아니지만, 이런 실수는 찾아 줍니다.

## 라이브러리를 쓸 때 확인할 것

직접 만든 큐를 유지하기 부담스러우면 라이브러리를 씁니다. 널리 쓰이는 `moodycamel::ConcurrentQueue` 1.0.4를 예로 들면, 이름이 같은 "큐"라도 약속이 다릅니다.

- **순서**: 생산자마다 따로 큐를 두고 소비자가 돌아가며 찾습니다. 한 생산자가 넣은 순서는 지켜지지만, 서로 다른 생산자가 넣은 값 사이의 순서는 보장하지 않습니다.
- **용량**: `enqueue()`는 자리가 없으면 메모리를 더 할당합니다. `try_enqueue()`는 자리가 없으면 할당하지 않고 `false`를 돌려줍니다. 다만 스레드가 처음 넣을 때 그 스레드의 내부 큐를 만드느라 메모리를 할당할 수 있습니다. 실행 중 할당을 피하려면 생산자 수까지 고려해 용량을 미리 잡고, 생산자마다 `ProducerToken`을 시작할 때 만들어 `try_enqueue(token, item)`으로 넣습니다.
- **기다리기**: `try_dequeue()`는 꺼낼 것을 찾지 못하면 바로 돌아옵니다. 스레드를 재우려면 함께 제공되는 `BlockingConcurrentQueue`의 `wait_dequeue()`를 씁니다. 기다리는 스레드가 있는 동안 큐를 없애면 안 되므로, 끝낼 때 깨울 방법을 정해 둡니다.

ThreadSanitizer로 프로그램 전체를 검사한다면 라이브러리 안에서 경고가 나올 수 있습니다. 이 라이브러리의 헤더는 lock 없는 코드에서 거짓 경고가 나올 수 있다고 적고 일부 함수를 검사에서 뺍니다. 그 경고를 자기 코드의 경고와 섞지 않도록 나눠서 봅니다. Boost.Lockfree를 포함한 API 사용법은 [ECPP 4-04](/blog/embedded/embedded-cpp/part4-04-lock-free-container)에 있습니다.

## 고르는 순서

생산자와 소비자의 수를 먼저 세고, 할 일이 없을 때 스레드가 자야 하는지를 봅니다. 대부분은 표의 앞쪽 네 줄에서 끝납니다.

| 상황 | 선택 | 까닭 |
|---|---|---|
| 생산자 하나, 소비자 하나 | [9-01](/blog/embedded/modern-recipes/part9-01-lock-free-ring)의 ring | 다툴 상대가 없어 CAS도 순번도 필요 없음 |
| 생산자 수가 고정되고 소비자 하나 | 생산자마다 ring 하나 | 소비자가 돌아가며 읽으면 됨 |
| 작업 스레드 풀 | 용량이 있는 mutex 큐 | 재우기, 가득 참, 종료를 함께 처리 |
| FreeRTOS 태스크 사이 | [FreeRTOS queue](/blog/embedded/modern-recipes/part6-06-queue-usage) | 태스크를 재우고 깨우는 일이 들어 있음 |
| mutex 대기가 크다는 측정이 있고, 스레드가 쉬지 않고 돎 | Vyukov 큐나 라이브러리 | lock을 기다리며 잠드는 일을 없앰 |

마지막 줄로 가기 전에 세 가지를 확인합니다.

1. `perf`나 lock 통계로 큐의 lock을 기다리는 시간이 실제로 큰지 봅니다. 처리 시간이 대부분이면 바꿔도 달라지지 않습니다.
2. 여러 개씩 묶어 넣고 꺼내 봅니다. 이것으로 충분하면 거기서 멈춥니다.
3. 같은 작업, 같은 스레드 수, 같은 용량으로 두 큐를 비교합니다. 빈 작업만 옮기는 측정은 실제 부하와 다르고, 코어보다 스레드가 많을 때는 순위가 달라질 수 있습니다. 평균 처리량과 함께 가장 오래 걸린 시간도 봅니다. 이 글은 두 큐의 처리량을 비교하지 않았으므로, 어느 쪽이 빠른지는 여기서 답하지 않습니다.

lock 없는 큐로 바꿨다면 비었을 때 무엇을 할지도 정합니다. 계속 확인하면 할 일이 없어도 코어 하나를 다 씁니다. 세마포어나 조건 변수로 재우면 넣을 때마다 깨우는 비용이 다시 생깁니다. 이 비용까지 넣고도 이득이 남아야 바꿀 까닭이 있습니다.

## 정리

- 작업 스레드 풀에는 용량이 있는 mutex 큐가 출발점입니다. 재우기와 종료까지 해결하고, 느리면 묶어서 옮기는 방법부터 씁니다.
- 위치만 atomic으로 나눠 주면 칸이 비었는지, 값을 다 썼는지 알 수 없습니다. Vyukov 큐는 칸마다 순번을 두어 둘을 구분합니다.
- 칸을 예약한 생산자가 멈추면 뒤의 작업이 있어도 꺼내기가 실패합니다. `false`를 "비었음"으로 읽고 끝내지 않습니다.
- 큐를 고친 뒤에는 합계가 아니라 값마다 나온 횟수를 확인합니다.

이 글로 Part 9 **Concurrency 응용**을 마칩니다. 다음 편은 [10-01: 임베디드 디버깅 마인드셋](/blog/embedded/modern-recipes/part10-01-debug-mindset)입니다. 이 글에서 멈춤을 일부러 만들어 가정을 확인한 것처럼, 증상에서 가설을 세우고 측정으로 가르는 방법을 다룹니다.

## 관련 항목

- [9-01: Lock-Free Ring Buffer](/blog/embedded/modern-recipes/part9-01-lock-free-ring) — 생산자와 소비자가 하나씩일 때의 큐
- [9-05: CAS 패턴](/blog/embedded/modern-recipes/part9-05-cas-patterns) — 위치를 예약하는 반복문이 실패를 다루는 방법
- [9-09: False Sharing 해결](/blog/embedded/modern-recipes/part9-09-false-sharing) — `alignas(128)`의 값을 정하는 방법
- [6-06: Queue 활용](/blog/embedded/modern-recipes/part6-06-queue-usage) — FreeRTOS queue의 용량과 큰 메시지를 다루는 방법
- [ECPP 4-04: Lock-Free Container](/blog/embedded/embedded-cpp/part4-04-lock-free-container) — Boost와 moodycamel의 API를 쓰는 예
- [PE 4-07: Lock-Free](/blog/embedded/performance-engineering/part4-07-lock-free) — 스레드가 멈췄을 때 나머지가 진행하는지를 기준으로 한 분류

## 1차 자료

- [1024cores, Bounded MPMC queue (2022-11-27 보관본)](https://web.archive.org/web/20221127075938/https://www.1024cores.net/home/lock-free-algorithms/queues/bounded-mpmc-queue): 원래의 구조와 "not lockfree in the official meaning"이라는 분류입니다.
- moodycamel ConcurrentQueue v1.0.4 [README](https://github.com/cameron314/concurrentqueue/blob/v1.0.4/README.md), [concurrentqueue.h](https://github.com/cameron314/concurrentqueue/blob/v1.0.4/concurrentqueue.h#L264): 순서와 할당의 약속, 기다리는 큐, ThreadSanitizer에 대한 설명입니다. 첫 `try_enqueue()`의 할당은 헤더의 [recycle_or_create_producer](https://github.com/cameron314/concurrentqueue/blob/v1.0.4/concurrentqueue.h#L3227)에서 확인할 수 있습니다.
