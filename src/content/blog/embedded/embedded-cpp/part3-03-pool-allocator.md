---
title: "Pool Allocator 구현 — Fixed-Size Block과 O(1) 보장"
slug: "embedded/embedded-cpp/part3-03-pool-allocator"
date: 2026-04-30T09:21:00
description: "객체 하나를 두 번 돌려줬더니 pool이 같은 칸을 세 번 내줬습니다. 빈 칸을 찾지 않는 free list를 만들고, 칸마다 1바이트로 잘못된 반납을 거절하고, 인터럽트를 막는 구간에서 생성자를 뺍니다."
series: "Embedded C++ for Real Systems"
seriesOrder: 21
tags: [cpp, embedded, pool-allocator, free-list, memory-management]
type: tech
topics: ["embedded"]
---

## 한 줄 요약

> **free list는 빈 칸을 찾지 않고 바로 꺼내지만, 잘못 돌려준 칸도 그대로 받습니다.** 칸마다 상태를 1바이트씩 따로 두면 O(1)을 지키면서 이중 반납을 거절합니다.

## 어떤 문제를 푸는가

[Part 3-02](/blog/embedded/embedded-cpp/part3-02-custom-allocator-basics)의 pool은 빈 칸(slot)을 처음부터 찾았습니다. 칸이 250개면 최악의 경우 250번을 봅니다. 인터럽트를 막고 찾는다면 그 시간만큼 다른 인터럽트가 밀립니다. 그래서 빈 칸끼리 줄을 세워 맨 앞 것만 꺼내는 **free list**를 씁니다. 가장 널리 쓰는 형태는 이렇습니다.

```cpp title="plain_pool.h"
#pragma once
#include <cstddef>

template <typename T, std::size_t N>
class PlainPool {                        // the usual free list: no checks
    union Slot {
        T value;
        Slot* next;                      // valid only while the slot is free
    };
    Slot slots_[N];
    Slot* free_ = nullptr;
    std::size_t used_ = 0;

public:
    PlainPool() {
        for (Slot& slot : slots_) { slot.next = free_; free_ = &slot; }
    }
    T* allocate() {
        if (!free_) return nullptr;
        Slot* slot = free_;
        free_ = slot->next;
        ++used_;
        return &slot->value;
    }
    void deallocate(T* p) {
        Slot* slot = reinterpret_cast<Slot*>(p);
        slot->next = free_;
        free_ = slot;
        --used_;
    }
    std::size_t allocated() const { return used_; }
};
```

꺼내기도 돌려주기도 반복문이 없습니다. 그런데 주문 객체를 이중으로 돌려주는 실수와, 돌려준 뒤에 쓰는 실수를 각각 한 번씩 해 보면 이렇게 됩니다.

```cpp title="returns.cpp"
#include <cstdio>
#include "object_pool.h"
#include "plain_pool.h"

struct Order {
    int id;
    int quantity;
    float price;
};

template <typename Pool>
void twice(const char* name) {
    static Pool pool;
    Order* a = pool.allocate();
    pool.deallocate(a);
    pool.deallocate(a);                          // the mistake
    Order* x = pool.allocate();
    Order* y = pool.allocate();
    Order* z = pool.allocate();
    std::printf("%s x==y %d, y==z %d, allocated %zu\n", name, x == y, y == z, pool.allocated());
}

template <typename Pool>
void late_write(const char* name) {
    static Pool pool;
    Order* a = pool.allocate();
    pool.deallocate(a);
    a->id = 7;                                   // the mistake
    a->quantity = 0;
    Order* b = pool.allocate();
    std::printf("%s first %s, ", name, b == a ? "ok" : "wrong");
    std::fflush(stdout);
    Order* c = pool.allocate();
    std::printf("second %s\n", c && c != b ? "ok" : "wrong");
}

int main() {
    twice<PlainPool<Order, 4>>("plain:  twice,");
    twice<ObjectPool<Order, 4>>("object: twice,");
    late_write<ObjectPool<Order, 4>>("object: late write,");
    late_write<PlainPool<Order, 4>>("plain:  late write,");
}
```

```text
$ g++ -std=c++17 -Wall -Wextra returns.cpp -o returns && ./returns
plain:  twice, x==y 1, y==z 1, allocated 2
object: twice, x==y 0, y==z 0, allocated 3
object: late write, first ok, second ok
plain:  late write, first ok, 
```

첫 줄에서 `x`, `y`, `z`가 모두 같은 주소입니다. 세 곳이 같은 메모리를 자기 것으로 알고 쓰는데, pool은 두 개만 나가 있다고 답합니다. 마지막 줄은 뒤가 없습니다. 돌려준 칸에 `id = 7`을 쓴 것이 다음 칸의 주소를 덮었고, 두 번째 `allocate()`가 7번지를 읽다가 프로그램이 죽었습니다. **멈춘 곳은 pool 안이지만 pool의 코드는 틀리지 않았습니다.** 같은 실수를 PC가 아니라 보드에서 하면 7번지가 읽히는 주소일 수 있어, 죽지도 않고 엉뚱한 주소를 내줍니다.

`object`로 시작하는 두 줄은 이 글에서 만들 pool입니다. 꺼내고 돌려주는 데 걸리는 단계는 여전히 일정하고, 위의 두 실수가 pool을 망가뜨리지 못합니다.

## Pool의 핵심 — Free List

`PlainPool`은 빈 칸의 메모리에 다음 빈 칸의 주소를 적습니다. 빈 칸은 어차피 아무도 쓰지 않으니 메모리가 더 들지 않습니다. 약점도 여기서 나옵니다. 돌려준 뒤에 누가 쓰면 줄이 끊기고, 칸이 줄에 서 있는지 아닌지는 어디에도 적혀 있지 않습니다.

`ObjectPool`은 줄을 칸 밖으로 옮깁니다. 칸마다 1바이트짜리 `state_`를 두고, 비어 있으면 다음 빈 칸의 번호를, 쓰는 중이면 0을 적습니다.

![PlainPool은 빈 칸 안에 다음 빈 칸의 주소를 적는다. ObjectPool은 칸 밖의 state_에 번호를 적는다. 쓰는 중인 칸 0은 0, 마지막 빈 칸 1은 254, 칸 2는 다음이 칸 1이라는 뜻의 2이고 head_는 3이다. 칸 3은 아직 쓴 적이 없다](/images/blog/embedded-cpp/diagrams/part3-03-pool-free-list.svg)

그림은 칸 0, 1, 2를 꺼낸 뒤 1, 2 순서로 돌려준 상태입니다. 번호는 0을 "없음"으로 쓰려고 1부터 셉니다. 그래서 칸 2를 가리키는 `head_`가 3입니다. 다음에 꺼내면 가장 나중에 돌려받은 칸 2가 나갑니다.

| `state_`의 값 | 뜻 |
|---:|---|
| 0 | 쓰는 중. `peak_`보다 뒤의 칸이면 아직 쓴 적 없음 |
| 1~253 | 비어 있음. 값은 다음 빈 칸의 번호 |
| 254 | 비어 있고 줄의 마지막 |
| 255 | 돌려받는 중. 소멸자가 도는 동안 |

한 번도 쓰지 않은 칸은 줄에 세우지 않습니다. 줄이 비면 `peak_`번째 칸을 새로 엽니다. 이렇게 하면 처음 상태가 모두 0이라, 부팅 때 줄을 만드는 코드가 필요 없습니다. `peak_`는 줄이 비었을 때만 늘어나므로 **동시에 가장 많이 쓴 칸 수**이기도 합니다.

## 구현

```cpp title="object_pool.h"
#pragma once
#include <cstddef>
#include <cstdint>
#include <new>
#include <type_traits>
#include <utility>

struct NoLock {                                  // one task only, never an interrupt
    NoLock() {}
    ~NoLock() {}
};

template <typename T, std::size_t N, typename Lock = NoLock>
class ObjectPool {
    static_assert(N > 0 && N <= 253, "slot numbers are one byte");
    static_assert(std::is_nothrow_destructible_v<T>);

    // state_[i]: kInUse, kClosing, kLast, or the number (index + 1) of the next free slot
    static constexpr std::uint8_t kInUse = 0, kLast = 254, kClosing = 255;

    alignas(T) std::byte storage_[N * sizeof(T)]{};
    std::uint8_t state_[N]{};
    std::uint8_t head_ = 0;                      // number of the first free slot, 0: none
    std::uint8_t peak_ = 0;                      // slots handed out at least once
    std::uint8_t used_ = 0;
    std::uint8_t refused_ = 0;                   // returns that made no sense, stops at 255

    // Which slot starts at p? N when p is not the start of a slot.
    std::size_t index_of(const void* p) const {
        auto offset = reinterpret_cast<std::uintptr_t>(p) - reinterpret_cast<std::uintptr_t>(storage_);
        if (offset >= sizeof storage_ || offset % sizeof(T) != 0) return N;
        return offset / sizeof(T);
    }
    bool begin_return(std::size_t i) {           // false: not a slot that is in use
        Lock lock;
        if (i < N && i < peak_ && state_[i] == kInUse) { state_[i] = kClosing; return true; }
        if (refused_ < 255) ++refused_;
        return false;
    }
    void push(std::size_t i) {
        Lock lock;
        state_[i] = head_ ? head_ : kLast;
        head_ = static_cast<std::uint8_t>(i + 1);
        --used_;
    }

public:
    constexpr ObjectPool() = default;
    ObjectPool(const ObjectPool&) = delete;
    ObjectPool& operator=(const ObjectPool&) = delete;

    T* allocate() {                              // raw slot, no object in it yet
        Lock lock;
        std::size_t i;
        if (head_) {
            i = head_ - 1u;
            head_ = state_[i] == kLast ? 0 : state_[i];
            state_[i] = kInUse;
        } else if (peak_ < N) {
            i = peak_++;                         // never used before, already zero
        } else {
            return nullptr;
        }
        ++used_;
        return reinterpret_cast<T*>(storage_ + i * sizeof(T));
    }
    bool deallocate(T* p) {                      // the object is already gone
        std::size_t i = index_of(p);
        if (!begin_return(i)) return false;
        push(i);
        return true;
    }

    template <typename... Args>
    T* construct(Args&&... args) {
        static_assert(std::is_nothrow_constructible_v<T, Args...>);
        T* p = allocate();
        return p ? new (p) T(std::forward<Args>(args)...) : nullptr;
    }
    bool destroy(T* p) {
        std::size_t i = index_of(p);
        if (!begin_return(i)) return false;
        p->~T();                                 // interrupts are open here
        push(i);
        return true;
    }

    std::size_t allocated() const { return used_; }
    std::size_t available() const { return N - used_; }
    std::size_t peak() const { return peak_; }
    std::size_t refused() const { return refused_; }
    bool empty() const { return used_ == 0; }
    bool full() const { return used_ == N; }
};
```

객체를 다룰 때는 `construct()`와 `destroy()`를 씁니다. 칸만 빌려 바이트를 담을 때는 `allocate()`와 `deallocate()`를 짝으로 씁니다. 네 가지를 눈여겨봅니다.

- **소멸자보다 검사가 먼저입니다.** `destroy()`는 쓰는 중인 칸인지 확인하고 표시를 255로 바꾼 뒤에 소멸자를 부릅니다. 순서를 바꾸면 두 번째 `destroy()`에서 이미 사라진 객체의 소멸자가 한 번 더 돕니다. 소멸자가 다른 자원을 닫는다면 그것까지 두 번 닫습니다.
- **주소를 확인합니다.** `index_of()`는 다른 pool의 포인터와 칸 중간의 주소를 걸러냅니다. 나눗셈 한 번이라 칸 수와 상관이 없습니다.
- **거절한 횟수를 셉니다.** `refused()`가 0이 아니면 어딘가에서 잘못 돌려주고 있습니다. 개발 중에는 그 줄에 중단점을 걸어 누가 불렀는지 봅니다. `nullptr`를 돌려줘도 셉니다.
- **칸은 253개까지입니다.** 번호를 1바이트에 담기 때문입니다. 더 필요하면 `state_`, `head_`, `peak_`, `used_`를 `std::uint16_t`로 바꾸고 `kLast`와 `kClosing`을 65534와 65535로 옮깁니다. `static_assert`의 253은 65533으로, `push()`의 `static_cast<std::uint8_t>`는 `static_cast<std::uint16_t>`로 함께 고칩니다. 마지막 것을 빠뜨리면 경고 없이 컴파일되지만, 256번째 칸부터 번호가 잘려 칸을 잃습니다.

생성자는 예외를 던지지 않는 것만 받습니다. 생성자가 실패할 수 있다면 `construct()`가 칸을 다시 돌려줘야 하는데, 이 코드는 그 일을 하지 않고 컴파일 오류로 막습니다.

아래 시험은 바닥남, 재사용, 64바이트 정렬, 소멸자 횟수, 잘못된 주소를 확인합니다. GCC 16.2.0과 Clang 23.1.8의 ASan·UBSan 빌드에서 아무 출력 없이 끝났습니다.

```cpp title="life.cpp"
#undef NDEBUG
#include <cassert>
#include <cstdint>
#include "object_pool.h"

struct alignas(64) Message {
    static inline int live = 0;
    int value;
    explicit Message(int n) noexcept : value(n) { ++live; }
    ~Message() noexcept { --live; }
};
ObjectPool<Message, 2> pool;

int main() {
    Message* a = pool.construct(1);
    Message* b = pool.construct(2);
    assert(a && b && pool.full() && Message::live == 2);
    assert(reinterpret_cast<std::uintptr_t>(b) % 64 == 0);
    assert(pool.construct(3) == nullptr);                    // empty-handed, nothing constructed

    assert(pool.destroy(a) && Message::live == 1);
    assert(!pool.destroy(a) && Message::live == 1);          // refused, no second destructor
    assert(!pool.destroy(nullptr));
    Message outside(9);
    assert(!pool.destroy(&outside) && pool.refused() == 3);

    Message* c = pool.construct(3);
    assert(c == a && c->value == 3);                         // the slot is used again
    assert(pool.destroy(b) && pool.destroy(c));
    assert(pool.empty() && pool.peak() == 2 && Message::live == 1);
}
```

### 못 잡는 실수 하나

A가 돌려준 칸을 B가 받아 간 **다음에** A가 또 돌려주면 통과합니다. 그 칸은 정말로 쓰는 중이기 때문입니다. `state_`는 누가 쓰는지를 모릅니다. 이 pool은 가장 최근에 돌려받은 칸부터 다시 내주므로, 다른 곳에서 금방 꺼내 간다면 드문 일도 아닙니다. 막는 방법은 둘입니다. 포인터 옆에 빌려준 횟수를 함께 주고 비교하거나([Modern Recipes 8-01](/blog/embedded/modern-recipes/part8-01-dynamic-memory)), 두 번 돌려주는 코드를 아예 쓸 수 없게 하는 것입니다. C++에서는 뒤쪽이 쉽습니다.

## RAII wrapper — Pool unique_ptr

`std::unique_ptr`에 돌려주는 방법만 알려 주면 됩니다.

```cpp title="pool_ptr.h"
#pragma once
#include <memory>
#include "object_pool.h"

template <typename T, std::size_t N, typename Lock>
struct ReturnTo {
    ObjectPool<T, N, Lock>* pool;
    void operator()(T* p) const noexcept { pool->destroy(p); }
};

template <typename T, std::size_t N, typename Lock = NoLock>
using PoolUniquePtr = std::unique_ptr<T, ReturnTo<T, N, Lock>>;

template <typename T, std::size_t N, typename Lock, typename... Args>
PoolUniquePtr<T, N, Lock> make_pool_unique(ObjectPool<T, N, Lock>& pool, Args&&... args) {
    return {pool.construct(std::forward<Args>(args)...), {&pool}};
}
```

```cpp
struct Order {
    int id;
    int quantity;
    float price;
    Order(int i, int q, float p) noexcept : id(i), quantity(q), price(p) {}
};

ObjectPool<Order, 32> orders;

void process_request(int id, int quantity, float price) {
    auto order = make_pool_unique(orders, id, quantity, price);
    if (!order) { ++dropped_orders; return; }      // no free slot
    if (!is_valid(*order)) return;                 // returned here too
    submit(*order);
}                                                  // and here
```

`Order`에 `noexcept` 생성자를 더한 것은 C++17에서 `construct()`의 `static_assert`를 통과하기 위해서입니다. 중간에 `return`이 늘어나도 칸은 한 번만 돌아갑니다. 복사할 수 없으니 주인이 둘이 되지 않고, `std::move`로 넘기면 원래 변수는 비어서 다시 돌려주지 않습니다. pool의 주소를 하나 더 담으므로 Cortex-M4에서 8바이트입니다.

지켜야 할 약속은 둘 남습니다. `get()`으로 꺼낸 포인터를 따로 보관하지 않고, pool을 포인터보다 오래 살게 둡니다. pool은 사라질 때 남아 있는 객체의 소멸자를 불러 주지 않습니다. 큐나 인터럽트로 소유권을 넘기는 방법은 [Part 3-10](/blog/embedded/embedded-cpp/part3-10-ownership-model)에서 다룹니다.

## 인터럽트와 함께 쓸 때 — 무엇을 잠글까

`head_`를 읽고 고치는 사이에 인터럽트가 끼어들어 같은 pool에서 꺼내면 둘이 같은 칸을 받습니다. `ObjectPool`의 셋째 인자가 그 구간을 지키는 타입입니다. 만들 때 잠그고 사라질 때 풉니다. Cortex-M에서 인터럽트를 막는 것은 이렇게 씁니다.

```cpp title="irq_lock.h"
#pragma once
#include <cstdint>

class IrqLock {                                  // Cortex-M: main code and interrupts
public:
    IrqLock() {
        __asm volatile("mrs %0, primask\n cpsid i" : "=r"(saved_) :: "memory");
    }
    ~IrqLock() { __asm volatile("msr primask, %0" :: "r"(saved_) : "memory"); }
    IrqLock(const IrqLock&) = delete;
    IrqLock& operator=(const IrqLock&) = delete;
private:
    std::uint32_t saved_;                        // stays closed if it was closed before
};
```

원래 막혀 있었다면 나갈 때도 막힌 채로 둡니다. 그래서 인터럽트 핸들러 안에서도, 이미 막아 둔 구간 안에서도 쓸 수 있습니다. 코어가 하나일 때만 맞습니다. 다른 코어는 이 명령으로 멈추지 않습니다.

C++에서 놓치기 쉬운 것은 **생성자와 소멸자가 구간 안에 들어가는 것**입니다. `construct()` 전체를 한 번에 잠그면 간단해 보이지만, 그러면 인터럽트를 막는 시간을 `T`의 작성자가 정하게 됩니다. 위 코드는 줄을 고치는 동안만 잠급니다. 얼마나 다른지 Cortex-M4용으로 컴파일해 CPU 모델(Unicorn 2.1.4)에서 실행한 명령을 셌습니다. `Frame`은 생성자와 소멸자가 256바이트를 지우는 객체입니다.

| 호출 | 실행한 명령 | 그중 인터럽트를 막은 것 |
|---|---:|---:|
| `allocate()`, 새 칸 | 20 | 15 |
| `allocate()`, 돌려받은 칸 | 23 | 18 |
| `deallocate()` | 38 | 11 |
| `deallocate()`, 이미 돌려준 칸 | 29 | 14 |
| `Frame`의 `construct()` | 1,047 | 13 |
| `Frame`의 `destroy()` | 1,064 | 11 |

구간이 여러 번이면 가장 긴 것을 적었습니다. `Frame`을 만드는 데 1,047개를 실행해도 막는 것은 13개입니다. 통째로 잠갔다면 1천 개가 넘는 동안 인터럽트가 기다립니다. 명령 수는 시간이 아닙니다. 플래시 대기와 인터럽트 응답 시간은 보드에서 재야 합니다.

`Order` 칸을 8개, 32개, 250개로 바꿔도 위의 첫 네 줄은 많아야 2개 달라졌습니다. 칸 수만큼 도는 반복문이 없다는 뜻입니다. 차이는 큰 구조체에서 멤버의 위치를 계산하는 명령에서 나왔습니다.

FreeRTOS 태스크끼리만 나눠 쓴다면 `taskENTER_CRITICAL()`과 `taskEXIT_CRITICAL()`을 부르는 타입을 넣습니다. 이 짝은 인터럽트 핸들러에서 쓸 수 없습니다. 빈 칸이 생길 때까지 **기다려야** 한다면 이 pool에는 그 기능이 없으므로, 큐로 만든 pool이 맞습니다([Practical RTOS 4-05](/blog/embedded/rtos/practical-internals/part4-05-memory-pool)).

### atomic head만으로 lock-free가 되지 않는 이유

잠그는 대신 `head_`를 원자 변수로 바꾸고 CAS(Compare-And-Swap, 값이 예상과 같을 때만 바꾸는 연산)로 고치면 될 것 같지만, 함정이 있습니다. 태스크 A가 "맨 앞은 칸 2, 그다음은 칸 1"까지 읽고 끊깁니다. 그 사이 B가 칸 2와 칸 1을 꺼내고 칸 2만 돌려줍니다. A가 다시 돌면 맨 앞은 여전히 칸 2이므로 CAS가 성공하고, B가 쓰고 있는 칸 1이 맨 앞이 됩니다. 이것을 ABA 문제라고 합니다. 번호를 쓰든 주소를 쓰든 똑같이 생깁니다. 앞의 표처럼 잠그는 구간이 명령 스무 개 이하라면 코어 하나에서는 잠그는 쪽이 간단합니다. 바꿀 때마다 오르는 번호를 붙여 막는 방법과 그 한계는 [Part 4-04](/blog/embedded/embedded-cpp/part4-04-lock-free-container#lock-free-stack-treiber-stack과-free-list)에 있습니다.

## 검사의 값

12바이트짜리 `Order` 32칸으로 비교했습니다. 단위는 바이트입니다.

| | `PlainPool` | `ObjectPool` + `IrqLock` |
|---|---:|---:|
| RAM | 392 | 420 |
| 꺼내기와 돌려주기 코드 | 60 | 228 |
| 부팅 때 줄을 만드는 코드 | 있음 | 없음 |
| 이중 반납 | 같은 칸을 여럿에게 줌 | 거절하고 셈 |
| 돌려준 뒤의 쓰기 | 줄이 끊김 | 줄은 멀쩡함. 그 칸의 내용만 바뀜 |

RAM은 28바이트, 코드는 168바이트 늘었습니다. 칸이 작으면 RAM은 오히려 줄어듭니다. `PlainPool`의 칸은 주소를 담아야 하므로 4바이트보다 작아질 수 없지만, `ObjectPool`의 칸은 `T`의 크기 그대로입니다. 2바이트짜리 값 64개라면 264바이트와 196바이트입니다.

`PlainPool`의 생성자는 부팅 때 돌아야 하므로 `.init_array`에 한 칸이 생기고, 다른 파일의 전역 객체가 먼저 이 pool을 쓰면 줄이 아직 없습니다([Part 1-06](/blog/embedded/embedded-cpp/part1-06-startup-code)). `ObjectPool`은 모두 0인 상태가 곧 빈 pool이라 `.bss`가 지워진 순간부터 쓸 수 있습니다. 대신 0으로 채워지지 않는 섹션에 두면 안 됩니다. [Part 1-07](/blog/embedded/embedded-cpp/part1-07-linker-scripts)의 `.ccmram`이 그런 곳이고, CCM에 두려면 그 글의 `.ccmdata`를 씁니다.

## 언제 쓰고, 칸은 몇 개 둘까

| 상황 | 고를 것 |
|---|---|
| 객체를 아무 순서로 만들고 없앰 | 이 글의 pool과 `PoolUniquePtr` |
| 칸이 열 개 남짓이고 인터럽트가 급하지 않음 | 사용 중 표시를 훑는 pool. 코드가 더 짧음 |
| 빈 칸이 날 때까지 기다려야 함 | RTOS 큐로 만든 pool |
| `std::list`나 `std::map`에 넣음 | [Part 3-02](/blog/embedded/embedded-cpp/part3-02-custom-allocator-basics)의 allocator 형태나 [`std::pmr`](/blog/embedded/embedded-cpp/part3-04-pmr) |
| 칸 수를 부팅할 때 설정에서 읽음 | 부팅 때 한 번만 크게 할당해 나눠 씀. 실패를 그 자리에서 확인 |
| 크기가 여러 가지 | 크기마다 pool 하나. 한쪽이 바닥나도 다른 쪽을 빌리지 못함 |

크기를 몇 단계로 묶어 pool을 나누면 남는 자리가 생깁니다. 16·64·256바이트로 나눴다면 17바이트짜리 요청이 64바이트 칸을 써서 47바이트를 버립니다. 타입이 정해져 있다면 타입마다 pool을 두는 편이 낭비도 실수도 적습니다.

칸 수는 평균이 아니라 한꺼번에 몰리는 최대로 정합니다. 계산은 [Practical RTOS 4-05](/blog/embedded/rtos/practical-internals/part4-05-memory-pool#block을-몇-개-둘까)에 있습니다. 정한 뒤에는 `peak()`로 확인합니다. 이 값은 지금까지 본 최대일 뿐이므로, 시험에서 24가 나왔다고 24칸이면 된다는 뜻은 아닙니다.

## 증상으로 찾기

| 증상 | 먼저 볼 것 | 다음 |
|---|---|---|
| 두 객체의 내용이 섞임 | `refused()`가 0보다 큼 | 거절하는 줄에 중단점을 걸고 호출한 쪽을 봄. 첫 번째 반납이 틀린 것일 수도 있음 |
| 두 객체의 내용이 섞임 | `refused()`가 0 | 받아 간 뒤의 반납이거나 `get()`으로 보관한 포인터. `PoolUniquePtr`를 쓰지 않는 곳부터 찾음 |
| 잘 되다가 계속 `nullptr` | `allocated()`가 줄지 않음 | 돌려주지 않는 길이 있음. 일찍 끝나는 `return`을 봄 |
| 몰릴 때만 `nullptr` | `allocated()`가 곧 줄어듦 | 칸이 모자람 |
| 새로 만든 객체의 값이 저절로 바뀜 | 바뀐 주소에 watchpoint | 돌려준 뒤에도 쓰는 코드, 또는 앞 칸을 넘겨 쓰는 코드 |

PC 시험에서는 ASan을 켜도 칸을 돌려준 뒤의 접근이 보이지 않습니다. 칸은 전역 배열의 일부라 ASan에게는 늘 살아 있는 메모리입니다. 돌려받은 칸을 직접 막아 두는 두 줄은 [Part 3-10](/blog/embedded/embedded-cpp/part3-10-ownership-model#타입이-못-막는-것은-도구로-찾습니다)에 있습니다.

## 명령 수를 센 방법

[Part 1-06](/blog/embedded/embedded-cpp/part1-06-startup-code)의 `startup.cpp`와 [Part 1-07](/blog/embedded/embedded-cpp/part1-07-linker-scripts#링커-스크립트-예시--sram과-ccm을-분리하기)의 `memory.ld`를 같은 폴더에 둡니다. 컴파일러는 Arm GNU Toolchain 14.2.Rel1입니다. `-DPLAIN`을 붙이면 `PlainPool`을, `-DCOUNT=250`을 붙이면 250칸을 잽니다.

```bash
arm-none-eabi-g++ -std=c++17 -mcpu=cortex-m4 -mthumb -Os -Wall -Wextra -ffreestanding \
    -fno-exceptions -fno-rtti -nostartfiles -T memory.ld -Wl,--no-warn-rwx-segments \
    startup.cpp board.cpp -o board.elf
python3 count.py board.elf                       # needs: pip install unicorn==2.1.4
arm-none-eabi-nm -SC board.elf | grep -E ' (orders|get|put)$'
```

<details>
<summary>board.cpp, count.py</summary>

```cpp title="board.cpp"
#include "irq_lock.h"
#include "object_pool.h"
#include "plain_pool.h"

#ifndef COUNT
#define COUNT 32
#endif

struct Order { int id; int quantity; float price; };

struct Frame {                                   // a slower object: clears 256 bytes both ways
    unsigned char bytes[256];
    Frame() noexcept { clear(); }
    ~Frame() noexcept { clear(); }
    void clear() { for (volatile unsigned char& b : bytes) b = 0; }
};

#ifdef PLAIN
PlainPool<Order, COUNT> orders;
#else
ObjectPool<Order, COUNT, IrqLock> orders;
ObjectPool<Frame, 4, IrqLock> frames;
extern "C" Frame* frame_get() { return frames.construct(); }
extern "C" void frame_put(Frame* f) { frames.destroy(f); }
#endif

extern "C" Order* get() { return orders.allocate(); }
extern "C" void put(Order* p) { orders.deallocate(p); }

int main() {}
```

```python title="count.py"
"""count.py image.elf: call the pool functions on a Cortex-M4 model and count instructions."""
import subprocess, sys
from unicorn import *
from unicorn.arm_const import *

elf = sys.argv[1]
sym = {}
for line in subprocess.check_output(["arm-none-eabi-nm", elf], text=True).splitlines():
    sym[line.split()[-1]] = int(line.split()[0], 16)
subprocess.check_call(["arm-none-eabi-objcopy", "-O", "binary", elf, "count.bin"])

cpu = Uc(UC_ARCH_ARM, UC_MODE_THUMB | UC_MODE_MCLASS)
cpu.ctl_set_cpu_model(UC_CPU_ARM_CORTEX_M4)
cpu.mem_map(0x08000000, 1 << 20)
cpu.mem_map(0x20000000, 128 << 10)
cpu.mem_write(0x08000000, open("count.bin", "rb").read())
total = closed = longest = 0
masked = False

def step(uc, address, size, _):
    global total, closed, longest, masked
    code = bytes(uc.mem_read(address, size))
    total += 1
    if code == b"\x72\xb6":                                     # cpsid i
        masked, closed = True, 0
    elif masked and code[2:] == b"\x10\x88":                    # msr primask, rN
        masked, longest = False, max(longest, closed)
    elif masked:
        closed += 1

cpu.hook_add(UC_HOOK_CODE, step)

def call(name, arg=0):
    global total, longest
    total = longest = 0
    cpu.reg_write(UC_ARM_REG_SP, 0x20020000)
    cpu.reg_write(UC_ARM_REG_LR, 0x080FFFF1)
    cpu.reg_write(UC_ARM_REG_R0, arg)
    cpu.emu_start(sym[name] | 1, 0x080FFFF0)
    print(f"{name:9} {total:5} instructions, {longest:3} with interrupts closed")
    return cpu.reg_read(UC_ARM_REG_R0)

if "Reset_Handler" in sym:                                      # .bss and constructors
    cpu.reg_write(UC_ARM_REG_SP, 0x20020000)
    cpu.emu_start(sym["Reset_Handler"] | 1, sym["main"])
    total = 0
a = call("get"); b = call("get"); call("put", a); call("get"); call("put", b); call("put", b)
if "frame_get" in sym:
    call("frame_put", call("frame_get"))
```

</details>

보드에서 실행하지는 않았습니다.

## 정리

- free list는 빈 칸을 찾지 않으므로 칸이 늘어도 걸리는 단계가 같습니다.
- 줄을 칸 밖에 두면 칸마다 1바이트로 이중 반납을 거절하고, 돌려준 뒤의 쓰기가 pool을 망가뜨리지 못합니다.
- 소멸자를 부르기 전에 검사하고, 생성자와 소멸자는 잠그지 않은 채 부릅니다.
- 남이 받아 간 뒤의 반납은 검사로 못 잡습니다. `PoolUniquePtr`로 그런 코드를 쓰지 못하게 합니다.

## 관련 항목

- [Part 3-01: 동적 할당 없는 임베디드 C++](/blog/embedded/embedded-cpp/part3-01-no-dynamic-alloc) — pool이 필요한지부터 정하기
- [Part 3-10: 소유권 모델](/blog/embedded/embedded-cpp/part3-10-ownership-model) — pool에서 꺼낸 객체를 태스크 사이에 넘기기
- [Part 4-01: Intrusive 컨테이너](/blog/embedded/embedded-cpp/part4-01-intrusive-containers) — pool에서 꺼낸 객체를 할당 없이 줄 세우기
- [Practical RTOS 4-05: Memory Pool](/blog/embedded/rtos/practical-internals/part4-05-memory-pool) — 누가 오래 쥐고 있는지 찾는 pool

## 다음 글

[Part 3-04: std::pmr 활용](/blog/embedded/embedded-cpp/part3-04-pmr) — 표준 컨테이너가 쓸 메모리를 실행 중에 고르는 방법입니다. 이 글의 pool과 달리 컨테이너에 바로 넣을 수 있습니다.
