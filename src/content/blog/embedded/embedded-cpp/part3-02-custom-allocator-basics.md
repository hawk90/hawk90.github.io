---
title: "Custom Allocator 기초 — std::allocator 인터페이스 분석"
slug: "embedded/embedded-cpp/part3-02-custom-allocator-basics"
date: 2026-04-30T09:20:00
description: "std::vector를 정해 둔 4 KB 버퍼 안에서만 쓰는 allocator를 만듭니다. 컨테이너가 메모리를 요청하는 순서를 로그로 보고, 규칙을 어기면 무엇이 깨지는지와 펌웨어에 힙이 남았는지를 직접 확인합니다."
series: "Embedded C++ for Real Systems"
seriesOrder: 20
tags: [cpp, embedded, allocator, custom-allocator, stl]
type: tech
topics: ["embedded"]
---

## 한 줄 요약

> **Allocator는 컨테이너가 메모리를 얻고 돌려주는 창구입니다.** 창구를 바꾸면 `std::vector`도 정해 둔 버퍼 안에서만 움직입니다. 다만 vector가 커지는 방식까지 바뀌지는 않으므로, 버퍼를 다 쓰려면 `reserve()`를 먼저 불러야 합니다.

## 어떤 문제를 푸는가

센서 샘플을 모으는 펌웨어를 생각해 봅니다. 샘플은 많아야 1,024개이고 하나가 4바이트입니다. `std::vector`가 편하지만 이 프로젝트는 힙(heap)을 쓰지 않기로 했고, 샘플에 쓸 RAM도 4 KB로 정했습니다.

```cpp
std::vector<uint32_t> samples;
samples.push_back(read_adc());  // asks the heap for memory
```

`std::vector<T>`는 `std::vector<T, std::allocator<T>>`를 줄여 쓴 것입니다. 두 번째 인자가 allocator이고, 기본값인 `std::allocator`는 `operator new`를 부릅니다. 이 자리에 직접 만든 타입을 넣으면 vector는 힙 대신 그 타입에 메모리를 요청합니다.

그래서 이 글의 질문은 하나입니다. **컨테이너는 allocator에게 언제 무엇을 묻고, 어떻게 답해야 4 KB 안에서 안전한가.** 먼저 컨테이너의 요청을 로그로 보고, 4 KB 버퍼에서 메모리를 떼어 주는 allocator를 완성합니다. 그다음 규칙을 하나씩 어겨 보고, 마지막에 펌웨어로 빌드해 힙이 정말 빠졌는지 확인합니다.

힙을 피하는 이유와 `std::array` 같은 대안은 [Part 3-01](/blog/embedded/embedded-cpp/part3-01-no-dynamic-alloc)에서 다뤘습니다. 도구를 고르러 왔다면 [무엇을 고를까](#무엇을-고를까)로 건너가도 됩니다.

## 컨테이너는 언제 무엇을 묻나

메모리를 두고 vector가 allocator에게 하는 말은 둘뿐입니다. "`T` `n`개가 들어갈 메모리를 주세요"(`allocate(n)`)와 "아까 받은 `n`개짜리를 돌려드립니다"(`deallocate(p, n)`)입니다. 그 안에 객체를 만들고 없애는 일은 컨테이너가 합니다.

아래 `TraceAllocator`는 메모리를 `std::allocator`에서 받아 오면서 요청을 모두 출력합니다. PC에서 돌립니다.

```cpp title="trace.cpp"
#include <cstdio>
#include <list>
#include <map>
#include <memory>
#include <vector>

template<typename T>
struct TraceAllocator {  // asks std::allocator, and prints every request
    using value_type = T;
    TraceAllocator() noexcept = default;
    template<typename U> TraceAllocator(const TraceAllocator<U>&) noexcept {}

    T* allocate(std::size_t n) {
        live += n * sizeof(T);
        if (live > peak) peak = live;
        print("allocate  ", n);
        return std::allocator<T>{}.allocate(n);
    }
    void deallocate(T* p, std::size_t n) noexcept {
        live -= n * sizeof(T);
        print("deallocate", n);
        std::allocator<T>{}.deallocate(p, n);
    }
    static void print(const char* what, std::size_t n) {
        std::printf("  %s n=%-2u x %2u bytes, live %3u\n", what, unsigned(n),
                    unsigned(sizeof(T)), unsigned(live));
    }
    static inline std::size_t live = 0, peak = 0;
};
template<typename T, typename U>
bool operator==(const TraceAllocator<T>&, const TraceAllocator<U>&) noexcept { return true; }
template<typename T, typename U>
bool operator!=(const TraceAllocator<T>&, const TraceAllocator<U>&) noexcept { return false; }

int main() {
    std::printf("vector, 5 push_back\n");
    { std::vector<int, TraceAllocator<int>> v;
      for (int i = 0; i < 5; ++i) v.push_back(i); }
    std::printf("vector, reserve(5) first\n");
    { std::vector<int, TraceAllocator<int>> v;
      v.reserve(5);
      for (int i = 0; i < 5; ++i) v.push_back(i); }
    std::printf("list, 2 push_back\n");
    { std::list<int, TraceAllocator<int>> l;
      l.push_back(1); l.push_back(2); }
    std::printf("map, 1 insert\n");
    { using Entry = std::pair<const int, int>;
      std::map<int, int, std::less<int>, TraceAllocator<Entry>> m;
      m[1] = 10; }
}
```

```bash
c++ -std=c++17 -Wall -Wextra trace.cpp -o trace
./trace
```

```text
vector, 5 push_back
  allocate   n=1  x  4 bytes, live   4
  allocate   n=2  x  4 bytes, live  12
  deallocate n=1  x  4 bytes, live   8
  allocate   n=4  x  4 bytes, live  24
  deallocate n=2  x  4 bytes, live  16
  allocate   n=8  x  4 bytes, live  48
  deallocate n=4  x  4 bytes, live  32
  deallocate n=8  x  4 bytes, live   0
vector, reserve(5) first
  allocate   n=5  x  4 bytes, live  20
  deallocate n=5  x  4 bytes, live   0
list, 2 push_back
  allocate   n=1  x 24 bytes, live  24
  allocate   n=1  x 24 bytes, live  48
  deallocate n=1  x 24 bytes, live  24
  deallocate n=1  x 24 bytes, live   0
map, 1 insert
  allocate   n=1  x 40 bytes, live  40
  deallocate n=1  x 40 bytes, live   0
```

로그에서 세 가지가 보입니다.

**커질 때는 새 블록이 먼저이고 옛 블록이 나중입니다.** 이사와 같습니다. 새 집을 얻고 짐을 다 옮겨야 옛 집을 비울 수 있으니, 이사하는 동안에는 집이 두 채 필요합니다. vector도 원소를 옮기는 동안 두 블록을 함께 쥡니다. 그래서 원소 5개, 20바이트를 담는 vector가 한때 48바이트를 썼습니다.

**`reserve()`는 이사를 없앱니다.** 필요한 개수를 먼저 알려 주면 요청이 한 번으로 끝납니다.

**`std::list`와 `std::map`은 내가 적은 타입을 요청하지 않습니다.** `std::list<int>`의 원소는 4바이트인데 24바이트씩 요청했습니다. 앞뒤 노드를 가리키는 포인터까지 담은 *노드*를 할당하기 때문입니다. [뒤의 `run.sh`](#보드에서--실패와-힙-확인)로 Cortex-M4용을 빌드해 돌리면(`./run.sh nano trace.cpp`) 포인터가 4바이트라 list 노드는 12바이트, map 노드는 24바이트입니다.

### int용 allocator가 노드를 할당하는 방법

`TraceAllocator<int>`의 `allocate()`는 `int*`를 돌려주므로 노드를 줄 수 없습니다. 그래서 list는 받은 allocator를 `TraceAllocator<노드>`로 바꿔 씁니다. 이렇게 같은 allocator의 `T`만 갈아 끼우는 것을 rebind라고 합니다. `TraceAllocator<U>`를 받는 생성자 템플릿이 필요한 이유도 이것입니다.

직접 적은 것은 `value_type`과 두 함수, 생성자, 비교 연산자뿐입니다. 나머지는 `std::allocator_traits`가 기본값으로 채웁니다. 컨테이너는 allocator를 직접 부르지 않고 이 traits를 거칩니다. rebind도 기본값이 있어서 `이름<T>`처럼 타입 인자만 받는 템플릿이면 traits가 알아서 바꿉니다. 숫자 인자가 섞이면 직접 적어야 하며, [고정 크기 pool](#원소가-들락날락하면--pool)에서 그 경우를 봅니다.

## 4 KB arena에 vector를 넣으면

이제 `std::allocator` 자리에 4 KB 버퍼를 둡니다. 가장 단순한 방법은 앞에서부터 차례로 떼어 주는 arena입니다. 메모지 한 권을 앞장부터 뜯어 쓰는 것과 같습니다. 어디까지 썼는지만 기억하면 되므로 할당은 덧셈과 비교 몇 번으로 끝납니다. 대신 중간에 뜯은 장은 다시 붙일 수 없고, 다 쓰면 새 권으로 바꾸듯 한꺼번에 비웁니다.

```cpp title="arena.hpp"
#pragma once
#include <cstddef>
#include <cstdint>

enum class ArenaError { exhausted, foreign_block };
[[noreturn]] void arena_fail(ArenaError error, std::size_t bytes);  // the program defines it

class Arena {
public:
    template<std::size_t N>
    constexpr explicit Arena(std::byte (&buffer)[N]) noexcept
        : begin_(buffer), top_(buffer), end_(buffer + N) {}
    Arena(const Arena&) = delete;             // two arenas on one buffer would hand out
    Arena& operator=(const Arena&) = delete;  // the same bytes twice

    void* allocate(std::size_t bytes, std::size_t alignment) {  // alignment: a power of two
        const std::size_t room = std::size_t(end_ - top_);
        const std::size_t pad = (0 - address(top_)) & (alignment - 1);
        if (pad > room || bytes > room - pad) arena_fail(ArenaError::exhausted, bytes);
        std::byte* const block = top_ + pad;
        top_ = block + bytes;
        return block;
    }
    void deallocate(void* p, std::size_t bytes) noexcept {
        std::byte* const block = static_cast<std::byte*>(p);
        const std::size_t offset = address(block) - address(begin_);  // wraps if p is below
        if (offset > used() || bytes > used() - offset)
            arena_fail(ArenaError::foreign_block, bytes);
        if (block + bytes == top_) top_ = block;  // only the newest block comes back
    }
    void reset() noexcept { top_ = begin_; }      // every container must be gone already
    std::size_t used() const noexcept { return std::size_t(top_ - begin_); }
    std::size_t capacity() const noexcept { return std::size_t(end_ - begin_); }

private:
    static std::uintptr_t address(const void* p) noexcept {
        return reinterpret_cast<std::uintptr_t>(p);
    }
    std::byte *begin_, *top_, *end_;
};
```

`Arena`의 약속은 네 가지입니다.

- **정렬을 맞춥니다.** 타입마다 놓일 수 있는 주소가 정해져 있습니다. 8바이트 정렬이 필요한 `double`이면 주소가 8의 배수여야 합니다. `pad`는 다음 배수까지 건너뛸 바이트 수입니다.
- **넘치면 돌아오지 않습니다.** `pad + bytes`를 더해서 비교하면 더하는 순간 값이 넘칠 수 있어, 남은 공간에서 빼는 쪽으로 비교합니다. 모자라면 `arena_fail()`을 부릅니다. 이 함수가 할 일은 프로그램마다 정합니다. 뒤에서 PC 시험은 예외를 던지고, 펌웨어는 메시지를 남기고 멈춥니다. 예외로 받을 수 있는 것은 용량 부족뿐입니다. `deallocate()`는 `noexcept`라서 그 안에서 던지면 `catch`로 가지 않고 프로그램이 끝납니다.
- **마지막 블록만 되돌립니다.** `deallocate()`가 받은 크기로 그 블록이 마지막인지 알 수 있습니다. `n`을 함께 돌려받는 덕분에 블록마다 크기를 적어 두지 않아도 됩니다. 정렬 때문에 건너뛴 바이트는 돌아오지 않습니다. 그래서 정렬이 다른 컨테이너를 번갈아 만들면 역순으로 없애도 조금씩 쌓이고, 이때는 `reset()`으로 비웁니다.
- **내준 적 없는 블록을 거절합니다.** 다른 arena에서 온 포인터나 이미 되돌린 마지막 블록이면 `foreign_block`으로 멈춥니다. 비교 두 번으로 [뒤에 나올 실수](#규칙을-어기면-무엇이-깨지나)를 잡아 줍니다.

복사를 막은 이유는 `top_`이 둘이 되면 같은 바이트를 두 번 내주기 때문입니다. 생성자의 `constexpr`는 전역 arena를 위한 것입니다. 컴파일할 때 값이 정해지므로, 다른 파일의 전역 vector가 `main` 전에 먼저 만들어져도 arena는 이미 준비돼 있습니다.

### arena를 가리키는 allocator

컨테이너와 arena를 잇는 것이 `ArenaAllocator`입니다. 가진 것은 arena의 주소 하나입니다. 이렇게 어디서 할당할지를 멤버로 들고 있는 allocator를 상태가 있다(stateful)고 하고, `TraceAllocator`처럼 멤버가 없으면 상태가 없다(stateless)고 합니다.

```cpp title="arena_allocator.hpp"
#pragma once
#include <limits>
#include <type_traits>
#include <vector>
#include "arena.hpp"

template<typename T>
class ArenaAllocator {
public:
    using value_type = T;
    using propagate_on_container_copy_assignment = std::false_type;
    using propagate_on_container_move_assignment = std::false_type;
    using propagate_on_container_swap = std::false_type;
    using is_always_equal = std::false_type;

    ArenaAllocator(Arena& arena) noexcept : arena_(&arena) {}
    template<typename U>
    ArenaAllocator(const ArenaAllocator<U>& other) noexcept : arena_(other.arena()) {}

    T* allocate(std::size_t n) {
        constexpr std::size_t most = std::numeric_limits<std::size_t>::max();
        if (n > most / sizeof(T)) arena_fail(ArenaError::exhausted, most);  // n * sizeof(T) wraps
        return static_cast<T*>(arena_->allocate(n * sizeof(T), alignof(T)));
    }
    void deallocate(T* p, std::size_t n) noexcept { arena_->deallocate(p, n * sizeof(T)); }
    Arena* arena() const noexcept { return arena_; }

private:
    Arena* arena_;
};
template<typename T, typename U>
bool operator==(const ArenaAllocator<T>& a, const ArenaAllocator<U>& b) noexcept {
    return a.arena() == b.arena();
}
template<typename T, typename U>
bool operator!=(const ArenaAllocator<T>& a, const ArenaAllocator<U>& b) noexcept {
    return !(a == b);
}
template<typename T>
using ArenaVector = std::vector<T, ArenaAllocator<T>>;
```

`allocate()`의 첫 검사는 곱셈을 위한 것입니다. 32비트 MCU에서 4바이트 원소를 `0x40000001`개 요청하면 `n * sizeof(T)`는 한 바퀴 돌아 4가 됩니다. 검사가 없으면 4바이트만 주고 성공했다고 답하는 셈입니다. libstdc++의 vector는 요청하기 전에 스스로 최대 개수를 확인하지만, allocator를 직접 부르는 코드에는 이 검사뿐입니다.

기본 생성자는 일부러 두지 않았습니다. `ArenaVector<int> v;`처럼 arena를 빠뜨리면 컴파일이 멈춥니다. GCC의 메시지는 `no matching function for call to 'ArenaAllocator<int>::ArenaAllocator()'`이고, Clang도 기본 생성자가 없다는 오류를 냅니다. 비교 연산자와 `propagate_…` 세 줄, `is_always_equal`은 [다음 절](#규칙을-어기면-무엇이-깨지나)에서 설명합니다.

### 버퍼의 절반이 사라집니다

같은 4 KB에 `int`를 채웁니다. 첫 번째는 `push_back`만 하고, 두 번째는 `reserve(1024)`를 먼저 부릅니다. 세 번째는 list를 큐처럼 써서 뒤에 넣고 앞에서 뺍니다.

버퍼에는 `alignas`를 붙입니다. `std::byte` 배열은 아무 주소에나 놓일 수 있어서, 시작 주소가 4의 배수가 아니면 `pad`가 몇 바이트를 먹고 4,096바이트짜리 `reserve(1024)`가 실패합니다.

```cpp title="grow.cpp"
#include <cstdio>
#include <list>
#include <new>
#include "arena_allocator.hpp"

void arena_fail(ArenaError, std::size_t) { throw std::bad_alloc(); }  // host only
alignas(std::max_align_t) static std::byte buffer[4096];

int main() {
    Arena arena(buffer);
    {
        ArenaVector<int> v(arena);
        try { for (int i = 0;; ++i) v.push_back(i); }
        catch (const std::bad_alloc&) {}
        std::printf("push_back only: %zu ints, arena used %zu\n", v.size(), arena.used());
    }
    arena.reset();
    {
        ArenaVector<int> v(arena);
        v.reserve(1024);
        for (int i = 0; i < 1024; ++i) v.push_back(i);
        std::printf("reserve(1024):  %zu ints, arena used %zu\n", v.size(), arena.used());
    }
    std::printf("after the vector is gone: used %zu\n", arena.used());
    {
        std::list<int, ArenaAllocator<int>> queue(arena);
        int moved = 0;
        try { for (;; ++moved) { queue.push_back(moved); if (queue.size() > 2) queue.pop_front(); } }
        catch (const std::bad_alloc&) {}
        std::printf("list as a queue: stopped after %d items, holding %zu\n", moved, queue.size());
    }
}
```

```bash
c++ -std=c++17 -Wall -Wextra grow.cpp -o grow
./grow
```

```text
push_back only: 512 ints, arena used 4092
reserve(1024):  1024 ints, arena used 4096
after the vector is gone: used 0
list as a queue: stopped after 170 items, holding 2
```

`push_back`만 하면 1,024개가 들어갈 버퍼가 512개에서 멈춥니다. vector가 버린 블록이 앞쪽에 그대로 남기 때문입니다.

![4096바이트 arena 두 개. push_back만 한 쪽은 앞의 2044바이트가 버린 블록이고 뒤의 2048바이트만 쓰는 중이라 다음 4096바이트 요청이 들어가지 못함. reserve(1024)를 먼저 부른 쪽은 4096바이트 블록 하나로 가득 참](/images/blog/embedded-cpp/diagrams/part3-02-vector-in-arena.svg)

회색이 버린 블록, 초록색이 쓰는 블록입니다. 옛 블록을 돌려줄 때는 이미 새 블록이 뒤에 있으므로 "마지막 블록만 되돌리기"도 소용이 없습니다. 버린 블록을 재사용하는 더 똑똑한 allocator로 바꿔도 1,024개는 안 됩니다. 512개에서 1,024개로 이사하는 순간 2,048 + 4,096바이트가 동시에 필요한데 버퍼는 4,096바이트입니다.

`reserve(1024)`를 부르면 블록 하나로 끝나고, vector가 사라질 때 그 블록이 마지막이라 `used`도 0으로 돌아옵니다. **arena 위의 vector는 최대 개수를 정해 `reserve()`하고, 그 개수를 넘기지 않습니다.**

세 번째 결과는 arena가 맞지 않는 쓰임입니다. 큐에는 늘 두세 개뿐인데 170번째 뒤에 멈췄습니다. 앞에서 뺀 노드는 마지막 블록이 아니어서 24바이트씩 계속 쌓였습니다.

### PC에서 먼저 시험합니다

보드에 올리기 전에 정렬, 용량 부족, 곱셈 넘침, rebind, 복사를 시험합니다. 주소와 미정의 동작을 검사하는 ASan(AddressSanitizer)과 UBSan(UndefinedBehaviorSanitizer)을 함께 켭니다.

```cpp title="arena_test.cpp"
#include <cassert>
#include <list>
#include <map>
#include <new>
#include "arena_allocator.hpp"

void arena_fail(ArenaError, std::size_t) { throw std::bad_alloc(); }
struct alignas(64) DmaBlock { unsigned char bytes[64]; };

template<typename F>
bool fails(F f) {
    try { f(); } catch (const std::bad_alloc&) { return true; }
    return false;
}
int main() {
    alignas(64) std::byte buffer[1024];
    Arena arena(buffer);
    ArenaAllocator<char> chars(arena);
    ArenaAllocator<DmaBlock> blocks(chars);  // what a container does to reach another type
    assert(blocks == chars && ArenaAllocator<char>(blocks) == chars);

    (void)chars.allocate(1);
    DmaBlock* block = blocks.allocate(1);  // skips 63 bytes to reach a 64-byte boundary
    assert(reinterpret_cast<std::uintptr_t>(block) % 64 == 0 && arena.used() == 128);
    blocks.deallocate(block, 1);  // the newest block: the top moves back
    assert(arena.used() == 64);

    assert(fails([&] { (void)chars.allocate(1024); }));  // too big for the room left
    ArenaAllocator<int> ints(arena);
    assert(fails([&] { (void)ints.allocate(SIZE_MAX / sizeof(int) + 2); }));  // would wrap to 4
    assert(arena.used() == 64);  // a failed request takes nothing

    arena.reset();
    {
        std::list<int, ArenaAllocator<int>> list(arena);
        std::map<int, int, std::less<int>, ArenaAllocator<std::pair<const int, int>>> map(arena);
        for (int i = 0; i < 5; ++i) { list.push_back(i); map[i] = i * i; }
        assert(list.back() == 4 && map[4] == 16);
    }
    arena.reset();
    ArenaVector<int> samples(arena);
    samples.push_back(7);
    ArenaVector<int> copy = samples;  // the copy draws from the same arena
    assert(copy.get_allocator().arena() == &arena && copy[0] == 7);
}
```

```bash
c++ -std=c++17 -Wall -Wextra -Werror -fsanitize=address,undefined arena_test.cpp -o arena_test
./arena_test && echo passed
```

```text
passed
```

마지막 세 줄은 놓치기 쉬운 동작입니다. vector를 복사하면 복사본도 원본의 allocator를 받아 *같은 arena*에서 할당합니다. 값으로 받는 함수에 넘기면 함수가 도는 동안 4 KB에서 그만큼 더 씁니다. 함수 안에서 복사본이 더 커졌다면 버린 블록이 `reset()`까지 남습니다. 읽기만 하는 함수는 `const` 참조로 받습니다.

## 규칙을 어기면 무엇이 깨지나

컴파일러는 allocator가 약속을 지키는지 모릅니다. 틀려도 빌드가 되고, 값이 틀어진 뒤에야 드러납니다. 그중 가장 조용한 것이 `operator==`입니다.

`a == b`는 "두 allocator가 비슷한가"가 아니라 "**`a`에서 받은 메모리를 `b`에 돌려줘도 되는가**"를 묻습니다. 컨테이너는 그 답을 믿고 메모리를 통째로 넘겨받을지 정합니다. 짐 보관소에 비유하면, 두 창구가 같은 창고를 쓴다고 답했을 때만 보관증을 넘겨받고 아니면 짐을 하나씩 옮깁니다.

아래 `measure()`는 함수 안의 임시 버퍼에서 vector를 만들고, 오래 사는 vector `latest`에 이동 대입합니다. 이동 대입(`out = std::move(work)`)은 원소를 복사하는 대신 `work`가 쥔 메모리 블록을 통째로 넘겨받으려는 대입입니다. `-DLIE`는 `operator==`가 언제나 true라고 답하게 합니다. `-DTRAVEL`은 뒤에서 설명합니다.

```cpp title="broken.cpp"
#include <cstdio>
#include <cstdlib>
#include "arena_allocator.hpp"

void arena_fail(ArenaError, std::size_t bytes) {
    std::fprintf(stderr, "foreign block, %zu bytes\n", bytes);
    std::_Exit(2);
}
template<typename T>
struct Alloc : ArenaAllocator<T> {
    using ArenaAllocator<T>::ArenaAllocator;
#ifdef TRAVEL
    using propagate_on_container_move_assignment = std::true_type;
#endif
};
template<typename T, typename U>
bool operator==(const Alloc<T>& a, const Alloc<U>& b) noexcept {
#ifdef LIE
    return (void)a, (void)b, true;  // Bad: says that every arena is the same one
#else
    return a.arena() == b.arena();
#endif
}
template<typename T, typename U>
bool operator!=(const Alloc<T>& a, const Alloc<U>& b) noexcept { return !(a == b); }

using Samples = std::vector<int, Alloc<int>>;
alignas(8) static std::byte long_buffer[256];
static Arena long_arena(long_buffer);

void measure(Samples& out) {
    alignas(8) std::byte scratch[256];  // gone when this function returns
    Arena scratch_arena(scratch);
    Samples work(scratch_arena);
    work.reserve(8);
    for (int i = 0; i < 8; ++i) work.push_back(100 + i);
    out = std::move(work);
}
int main() {
    Samples latest(long_arena);
    measure(latest);
    std::fprintf(stderr, "long_arena used %zu\n", long_arena.used());
    std::fprintf(stderr, "latest[0] = %d\n", latest[0]);
}
```

```text
$ c++ -std=c++17 -Wall -Wextra -g broken.cpp -o broken && ./broken
long_arena used 32
latest[0] = 100

$ c++ -std=c++17 -Wall -Wextra -g -DLIE -fsanitize=address broken.cpp -o broken
$ ASAN_OPTIONS=detect_stack_use_after_return=1 ./broken
long_arena used 0
ERROR: AddressSanitizer: stack-use-after-return
READ of size 4
    [32, 288) 'scratch' (line 32) <== Memory access at offset 32 is inside this variable
```

두 번째 출력은 ASan 보고서에서 필요한 줄만 줄인 것입니다. `detect_stack_use_after_return=1`은 함수가 끝난 뒤 그 함수의 지역 변수를 읽는지까지 검사하는 옵션입니다. 정직한 쪽은 `long_arena`에서 32바이트를 받아 원소 8개를 옮겼습니다. 거짓말한 쪽은 `long_arena`를 전혀 쓰지 않고 `scratch` 안의 블록을 그대로 가져왔습니다. 그 버퍼는 함수가 끝나면서 사라졌으니 `latest[0]`은 죽은 스택을 읽습니다.

ASan 없이 돌리면 컴파일러마다 다른 엉뚱한 값이 나왔고, vector가 사라질 때 `foreign block, 32 bytes`로 멈춥니다. `Arena`의 검사가 잡은 것입니다. 이 검사마저 없으면 엉뚱한 arena에 돌려준 채 그대로 진행합니다.

### 대입하거나 바꿀 때 allocator도 따라가나

컨테이너끼리 대입하거나 `swap`할 때 allocator까지 옮길지는 `propagate_on_container_…` 세 타입이 정합니다. 적지 않으면 셋 다 false이고, `ArenaAllocator`도 같은 값을 눈에 보이게 적어 두었습니다. "이 vector의 메모리는 이 arena"라는 관계가 vector가 사라질 때까지 바뀌지 않는다는 뜻입니다.

| 연산 | false일 때 (`ArenaAllocator`) | true로 바꾸면 |
| --- | --- | --- |
| 복사 대입 | 내 arena에 원소를 복사 | 상대의 arena로 갈아탐 |
| 이동 대입 | 같으면 블록을 넘겨받고, 다르면 원소를 하나씩 옮김 | 블록과 arena 주소를 함께 넘겨받음 |
| `swap` | **같을 때만 허용**, 다르면 미정의 동작 | arena 주소까지 맞바꿈 |

이동 대입을 true로 하면 언제나 빠르지만 arena 주소가 따라옵니다. `-DTRAVEL`로 빌드하면 `operator==`가 정직한데도 ASan이 같은 `stack-use-after-return`을 보고합니다. `latest`가 이미 사라진 `scratch_arena`를 쓰게 된 것입니다. 수명이 다른 arena를 섞어 쓴다면 false가 안전합니다.

대신 false에는 `swap`이라는 함정이 있습니다. arena가 다른 두 vector를 바꾸면 규칙 위반인데 컴파일러는 알려 주지 않습니다.

```cpp title="swap.cpp"
#include <cstdio>
#include <cstdlib>
#include "arena_allocator.hpp"

void arena_fail(ArenaError, std::size_t bytes) {
    std::fprintf(stderr, "foreign block, %zu bytes\n", bytes);
    std::_Exit(2);
}
alignas(8) static std::byte fast_buffer[256], slow_buffer[256];

int main() {
    Arena fast(fast_buffer), slow(slow_buffer);
    ArenaVector<int> a(fast), b(slow);
    a.push_back(1);
    b.push_back(2);
    a.swap(b);  // Bad: the allocators differ and do not travel with the swap
}
```

```text
$ c++ -std=c++17 -O1 swap.cpp -o swap && ./swap
foreign block, 4 bytes

$ g++ -std=c++17 -O1 -D_GLIBCXX_ASSERTIONS swap.cpp -o swap && ./swap
stl_vector.h:1837: … Assertion '_Alloc_traits::propagate_on_container_swap::value || _M_get_Tp_allocator() == __x._M_get_Tp_allocator()' failed.
```

블록은 바뀌었는데 arena 주소는 그대로라, 서로 상대의 블록을 자기 arena에 돌려주려 했습니다. 두 번째 명령의 `g++`는 GCC여야 합니다. 개발 빌드에 `-D_GLIBCXX_ASSERTIONS`를 켜 두면 libstdc++가 바꾸는 자리에서 바로 멈춥니다. GCC 16은 최적화가 없으면 이 검사가 이미 켜져 있어서 둘 다 `-O1`로 비교했습니다. arena가 다르면 `swap` 대신 원소를 복사합니다.

그 아래의 `is_always_equal`은 "비교해 볼 것도 없이 늘 같은가"입니다. true면 이동 대입은 `==`를 묻지 않고 블록을 넘겨받아도 되며, libstdc++가 그렇게 합니다. 적지 않으면 빈 클래스(`std::is_empty`)인지로 정합니다. 객체마다 갖는 멤버가 있으면 false이고, `static` 멤버는 세지 않습니다. `ArenaAllocator`는 arena에 따라 답이 다르므로 false입니다.

### 나머지 약속

| 어긴 약속 | 결과 | 드러나는 방법 |
| --- | --- | --- |
| `alignof(T)`를 무시 | `char` 하나 뒤에 `double`을 두면 홀수 주소에 씀. `::operator new(n)`으로 받을 때도 `alignas(64)` 같은 타입은 정렬을 따로 넘겨야 함 | `arena_test.cpp`의 64바이트 정렬 검사, UBSan의 `misaligned address` |
| 곱셈 넘침을 검사하지 않음 | 작은 블록을 주고 성공이라고 답함 | `arena_test.cpp` 같은 경계 시험 |
| 넘칠 때 null을 돌려줌 | vector가 0번지에 원소를 씀 | [아래 실험](#null을-돌려주면-0번지에-씁니다). 컨테이너는 검사하지 않음 |
| 컨테이너보다 먼저 `reset()` | 옛 vector가 사라지기만 해도 새 vector의 블록을 되돌릴 수 있음. 그 자리를 다음 vector가 또 받아 값이 덮어써짐 | 새 블록이 같은 자리를 덮으면 `Arena`의 검사도 잡지 못함. 수명을 지킴 |

마지막 줄은 ASan에도 걸리지 않습니다. 버퍼 자체는 멀쩡히 살아 있기 때문입니다. `reset()`은 arena를 쓰는 컨테이너가 모두 사라진 자리, 예를 들어 프레임 처리 함수를 부르기 직전에만 둡니다.

## 보드에서 — 실패와 힙 확인

펌웨어는 보통 `-fno-exceptions`로 빌드하고 힙이 없어야 합니다. 실패하면 누가 무엇을 부르는지, 힙이 정말 빠졌는지 확인합니다.

준비물은 [Part 1-03의 실험 준비](/blog/embedded/embedded-cpp/part1-03-runtime-requirements#실험-준비)와 같습니다. 바로 앞 글의 툴체인과 다르므로, Arm GNU Toolchain 14.2.Rel1을 `PATH` 앞에 두고 QEMU 11.2.0을 씁니다. 그 글에서 `board.h`, `board.cpp`, `port.cpp`, `run.sh`를, [Part 1-07](/blog/embedded/embedded-cpp/part1-07-linker-scripts#링커-스크립트-예시--sram과-ccm을-분리하기)에서 `memory.ld`를 복사해 이 글의 헤더와 같은 디렉터리에 두고, `chmod +x run.sh`를 한 번 실행합니다. `run.sh`의 첫 인자는 링크할 라이브러리입니다. `none`은 libgcc만, `nano`는 예외 없이 작게 빌드한 C++ 라이브러리, `full`은 예외를 포함한 라이브러리입니다.

아래 펌웨어는 샘플 1,024개를 모아 합을 출력합니다. 옵션으로 힙이나 PMR(Polymorphic Memory Resource, C++17의 표준 메모리 출처 인터페이스)로 바꿔 비교할 수 있습니다.

```cpp title="firmware.cpp"
#include <cstddef>
#include <memory_resource>
#include <vector>
#include "arena_allocator.hpp"
#include "board.h"

#ifndef RESERVE
#define RESERVE 1024
#endif
#ifdef SHOW_HEAP
extern "C" { extern char _end; void* _sbrk(ptrdiff_t); }
#endif
#ifndef USE_HEAP
alignas(8) static std::byte buffer[4096];  // .bss: the linker checks that it fits
#endif

void arena_fail(ArenaError error, std::size_t bytes) {
    put(error == ArenaError::exhausted ? "arena exhausted: " : "foreign block: ");
    put_num("bytes=", bytes);
    _exit(2);  // a product would record the reason and reset
}

int main() {
#if defined(USE_HEAP)
    std::vector<uint32_t> samples;
#elif defined(USE_PMR)
    std::pmr::monotonic_buffer_resource pool(buffer, sizeof buffer, std::pmr::null_memory_resource());
    std::pmr::vector<uint32_t> samples(&pool);
#else
    Arena arena(buffer);
    ArenaVector<uint32_t> samples(arena);
#endif
    samples.reserve(RESERVE);
    for (uint32_t i = 0; i < 1024; ++i) samples.push_back(read_baud() + i);
    uint32_t sum = 0;
    for (uint32_t s : samples) sum += s;
    put_num("sum=", sum);
#ifdef SHOW_HEAP
    put_num("heap bytes=", static_cast<char*>(_sbrk(0)) - &_end);
#endif
    return 0;
}
```

버퍼를 `.bss`에 둔 것도 이유가 있습니다. 4 KB를 함수 안에 두면 스택에서 나가고, 넘쳐도 링커가 알 수 없습니다. 전역 버퍼는 RAM을 넘으면 링크가 실패합니다.

```text
$ ./run.sh nano firmware.cpp
sum=118488576
exit=0

$ ./run.sh nano firmware.cpp -DRESERVE=0
arena exhausted: bytes=4096
exit=2
```

`reserve()`를 뺀 두 번째는 PC에서 본 그대로 4,096바이트를 요청하다 멈췄습니다. 크기 두 줄과 링커 경고는 생략했습니다.

### 실패하면 부르는 함수는 세 갈래입니다

내 allocator에 `throw std::bad_alloc();`을 적으면 `-fno-exceptions`에서는 컴파일되지 않습니다(`exception handling disabled, use '-fexceptions' to enable`). 그래서 `arena_fail()`을 불렀습니다. 하지만 컨테이너 안에는 내가 쓰지 않은 실패 경로가 하나 더 있습니다.

| 실패 | 부르는 함수 | `nano` | `full` |
| --- | --- | --- | --- |
| arena가 모자람 | 내 `arena_fail()` | 내가 정한 동작 | 내가 정한 동작 |
| vector의 최대 개수를 넘는 요청 | `std::__throw_length_error()` | 말없이 `abort()` | `length_error`를 던지고 종료 |
| 힙이 모자람 (`std::allocator`) | `operator new` | 말없이 `abort()` | `bad_alloc`을 던지고 종료 |

가운데 줄은 `-DRESERVE=0x20000000`으로 볼 수 있습니다. `uint32_t`를 5억 개 넘게 예약하는 요청입니다. allocator까지 오기 전에 vector가 멈춥니다.

```text
$ ./run.sh full firmware.cpp -DRESERVE=0x20000000
terminate called after throwing an instance of 'std::length_error'
  what():  vector::reserve
exit=1
```

`nano`에서는 메시지 없이 `exit=1`만 나옵니다. 마지막 줄의 힙 실패는 [Part 1-03의 `new`와 `delete`](/blog/embedded/embedded-cpp/part1-03-runtime-requirements#new와-delete--null을-돌려주면-안-됩니다)에서 다뤘습니다.

### null을 돌려주면 0번지에 씁니다

C의 `malloc`에 익숙하면 모자랄 때 `nullptr`를 돌려주고 싶어집니다. 표준이 `allocate()`에 열어 둔 실패 방법은 예외뿐이라 컨테이너는 null을 검사하지 않습니다. 64바이트를 넘으면 null을 돌려주는 allocator에 원소 9개를 넣어 봅니다.

```cpp title="null.cpp"
#include <cstddef>
#include <vector>
#include "board.h"

alignas(4) static std::byte buffer[64];
static std::size_t used = 0;
template<typename T>
struct NullAllocator {  // Bad: allocate() may return null
    using value_type = T;
    NullAllocator() noexcept = default;
    template<typename U> NullAllocator(const NullAllocator<U>&) noexcept {}
    T* allocate(std::size_t n) {
        if (n * sizeof(T) > sizeof(buffer) - used) return nullptr;
        T* p = reinterpret_cast<T*>(buffer + used);
        used += n * sizeof(T);
        return p;
    }
    void deallocate(T*, std::size_t) noexcept {}
};
template<typename T, typename U>
bool operator==(const NullAllocator<T>&, const NullAllocator<U>&) noexcept { return true; }
template<typename T, typename U>
bool operator!=(const NullAllocator<T>&, const NullAllocator<U>&) noexcept { return false; }

int main() {
    std::vector<uint32_t, NullAllocator<uint32_t>> v;
    for (uint32_t i = 0; i < 9; ++i) v.push_back(100 + i);  // 16 elements do not fit
    put_num("size=", v.size());
    put_num("data=0x", reinterpret_cast<uintptr_t>(v.data()), 16);
    put_num("v[0]=0x", v[0], 16);
    return 0;
}
```

```text
$ ./run.sh nano null.cpp
size=9
data=0x0
v[0]=0x20020000
exit=0
```

vector는 성공했다고 믿습니다. 원소가 9개라고 답하지만 데이터는 0번지에 있고, `v[0]`은 100이 아니라 `0x20020000`입니다. 이 보드의 0번지에는 플래시의 벡터 테이블이 보이고, 그 첫 칸이 스택의 시작 주소입니다. QEMU는 플래시에 쓴 값을 버렸으므로 fault도 나지 않았습니다. 실제 STM32F405도 메인 플래시로 부팅하면 0번지에 같은 플래시가 보입니다. 이때의 쓰기는 취소되고 `FLASH_SR`의 PGSERR가 켜집니다. SRAM을 0번지에 매핑했다면 그 자리를 실제로 덮어씁니다. 가득 찼을 때도 계속 실행해야 한다면 allocator가 아니라 [고정 용량 컨테이너](#무엇을-고를까)를 씁니다.

### 힙이 정말 빠졌는지 확인합니다

arena만 쓰도록 고쳤으니 힙이 없어야 합니다. 최종 ELF에서 두 함수를 찾습니다. `_malloc_r`는 newlib(이 툴체인의 C 라이브러리)이 메모리를 할당하는 함수이고, `_sbrk`는 `port.cpp`에 있는, 힙을 늘리는 보드 함수입니다. 아무것도 나오지 않으면 힙이 링크되지 않은 것입니다.

```text
$ ./run.sh nano firmware.cpp
$ arm-none-eabi-nm out.elf | grep -E ' [Tt] (_malloc_r|_sbrk)$'

$ ./run.sh full firmware.cpp
$ arm-none-eabi-nm out.elf | grep -E ' [Tt] (_malloc_r|_sbrk)$'
08009acc T _malloc_r
080002e0 T _sbrk
```

`nano`에는 없는데 `full`에는 있습니다. 소스는 같습니다. 누가 불러왔는지는 `run.sh`가 만드는 링크 맵 `out.map`의 첫 부분에 나옵니다. 경로를 지우고 필요한 줄만 고릅니다.

```bash
sed 's#[^ ]*/##' out.map |
  grep -A1 -E '^lib.*\((functexcept|eh_alloc|libc_a-malloc)\.o\)' | grep -v '^--'
```

```text
libstdc++.a(functexcept.o)
                              ccWB34PR.o (std::__throw_length_error(char const*))
libstdc++.a(eh_alloc.o)
                              libstdc++.a(functexcept.o) (__cxa_allocate_exception)
libc.a(libc_a-malloc.o)
                              libstdc++.a(eh_alloc.o) (malloc)
```

윗줄이 링크된 파일이고 아랫줄이 그것을 부른 쪽입니다. `ccWB34PR.o`는 컴파일러가 만든 임시 이름이라 매번 다르며 여기서는 `firmware.cpp`입니다. 거꾸로 읽으면 `malloc`은 예외 객체를 만들려고, 예외는 `__throw_length_error()`를 위해, 그 함수는 내 vector 때문에 들어왔습니다. **메모리를 arena에서 받아도 vector의 개수 검사가 힙을 끌고 옵니다.**

이 힙은 링크만 되고 마는 것도 아닙니다. `-DSHOW_HEAP`으로 `main`이 끝날 때 힙이 얼마나 늘었는지 출력하면 이렇습니다.

```text
$ ./run.sh full firmware.cpp -DSHOW_HEAP
sum=118488576
heap bytes=1464
exit=0
```

libstdc++는 메모리가 바닥나도 예외를 던질 수 있도록 비상용 버퍼를 준비하는데, 전역 생성자에서 `malloc`으로 받습니다. 한 번도 예외를 던지지 않은 프로그램이 `main`보다 먼저 힙을 쓴 것입니다. 요청한 크기는 [Part 1-03](/blog/embedded/embedded-cpp/part1-03-runtime-requirements)에서 본 1,088바이트입니다. 나머지는 newlib의 `malloc`이 힙 끝을 4,096바이트 경계에 맞추느라 더 가져간 것이라, `.bss` 크기가 바뀌면 이 숫자도 바뀝니다.

예외를 쓰지 않는 펌웨어라면 `nano`로 링크하고, 위 `nm` 검사를 빌드에 넣어 다시 들어오면 실패하게 합니다. `malloc`이 아니라 `_malloc_r`를 찾는 이유는 newlib 안에서 `malloc`을 거치지 않고 부르는 경우가 있어서입니다. 다음 표의 PMR이 그랬습니다. `-DSHOW_HEAP`으로 만든 ELF는 `_sbrk`를 직접 부르고, 앞에서 권한 `-D_GLIBCXX_ASSERTIONS`는 실패 메시지를 `fprintf`로 찍느라 `nano`에도 힙을 끌고 옵니다. 그래서 이 검사는 두 옵션을 모두 끈 빌드에 겁니다.

```bash
if arm-none-eabi-nm out.elf | grep -E ' [Tt] (_malloc_r|_sbrk)$'; then
  echo "heap is linked" && exit 1
fi
```

### 크기 비교

같은 일을 네 방법으로 빌드했습니다. 고정 배열은 개수를 직접 세는 다음 파일입니다.

```cpp title="array.cpp"
#include <array>
#include <cstddef>
#include "board.h"
static std::array<uint32_t, 1024> samples;
static std::size_t count = 0;

bool add(uint32_t value) {
    if (count == samples.size()) return false;
    samples[count++] = value;
    return true;
}
int main() {
    for (uint32_t i = 0; i < 1024; ++i)
        if (!add(read_baud() + i)) { put("full\n"); return 2; }
    uint32_t sum = 0;
    for (std::size_t i = 0; i < count; ++i) sum += samples[i];
    put_num("sum=", sum);
    return 0;
}
```

| 방법 (`nano`) | text | data | bss | 힙 함수 |
| --- | --- | --- | --- | --- |
| `std::array`와 개수 (`array.cpp`) | 462 | 4 | 4,100 | 없음 |
| `ArenaAllocator` | 995 | 84 | 4,100 | 없음 |
| PMR (`-DUSE_PMR`) | 4,268 | 104 | 4,124 | **있음** |
| 힙 (`-DUSE_HEAP`) | 1,474 | 88 | 20 | **있음** |

힙의 `.bss` 20바이트는 RAM을 아꼈다는 뜻이 아닙니다. `-DUSE_HEAP -DSHOW_HEAP`으로 돌리면 실행 중에 4,104바이트를, `-DRESERVE=0`까지 붙이면 8,276바이트를 가져갑니다. PMR은 힙으로 넘어가지 않게 `null_memory_resource()`를 뒤에 두었는데도 힙 코드가 링크됐습니다. 부르지는 않지만 위 `nm` 검사에는 걸립니다. 같은 `firmware.cpp`를 `full`로 링크하면 text가 83,516바이트입니다.

### 인터럽트와 태스크

`Arena::allocate()`는 `top_`을 읽고, 더하고, 다시 씁니다. 읽은 뒤 쓰기 전에 인터럽트가 끼어들어 같은 arena에서 할당하면 둘이 같은 주소를 받습니다. RTOS(Real-Time Operating System) 태스크 두 개가 나눠 써도 마찬가지입니다. `ArenaAllocator`에는 잠금이 없으므로 다음처럼 씁니다.

- 태스크마다 버퍼와 arena를 따로 둡니다. 나눠 쓰지 않으면 잠글 것도 없습니다.
- ISR(Interrupt Service Routine)에서는 할당하지 않습니다. 재할당이 일어나면 원소 수만큼 시간이 걸립니다.
- `reserve()`를 끝냈어도 ISR의 `push_back()`과 `main`의 읽기가 겹치면 안전하지 않습니다. vector의 크기도 여러 단계로 바뀌는 값입니다. ISR에서 `main`으로 넘길 데이터는 [SPSC(Single-Producer Single-Consumer) 큐](/blog/embedded/embedded-cpp/part4-04-lock-free-container)에 넣습니다. 한쪽만 넣고 한쪽만 꺼낼 때 잠금 없이 쓰는 큐입니다.

## 원소가 들락날락하면 — pool

앞의 list 큐는 arena에서 170개를 넘기지 못했습니다. 노드 크기는 모두 같으므로 같은 크기의 칸을 여러 개 두고 빈 칸을 다시 쓰면 됩니다. 이런 구조를 pool이라고 합니다. 아래는 칸 `N`개를 두고 한 번에 한 칸만 내주는 PC 실험용 allocator입니다. 펌웨어에서는 `throw` 자리에 `arena_fail()`처럼 돌아오지 않는 함수를 부릅니다.

```cpp title="pool_list.cpp"
#include <bitset>
#include <cstddef>
#include <cstdio>
#include <list>
#include <new>
#include <vector>

template<typename T, std::size_t N>
class PoolAllocator {  // hands out one slot at a time; every copy shares the static storage
public:
    using value_type = T;
#ifndef NO_REBIND
    template<typename U> struct rebind { using other = PoolAllocator<U, N>; };
#endif
    PoolAllocator() noexcept = default;
    template<typename U> PoolAllocator(const PoolAllocator<U, N>&) noexcept {}

    T* allocate(std::size_t n) {
        if (n == 1)
            for (std::size_t i = 0; i < N; ++i)
                if (!in_use[i]) {
                    in_use.set(i);
                    return reinterpret_cast<T*>(&storage[i * sizeof(T)]);
                }
        throw std::bad_alloc();
    }
    void deallocate(T* p, std::size_t) noexcept {
        in_use.reset(std::size_t(reinterpret_cast<std::byte*>(p) - storage) / sizeof(T));
    }

private:
    alignas(T) static inline std::byte storage[N * sizeof(T)];
    static inline std::bitset<N> in_use;
};
template<typename T, typename U, std::size_t N>
bool operator==(const PoolAllocator<T, N>&, const PoolAllocator<U, N>&) noexcept { return true; }
template<typename T, typename U, std::size_t N>
bool operator!=(const PoolAllocator<T, N>&, const PoolAllocator<U, N>&) noexcept { return false; }

template<typename Container>
void fill(const char* name) {
    Container c;
    try { for (;;) c.push_back(0); }
    catch (const std::bad_alloc&) { std::printf("%s: %zu elements\n", name, c.size()); }
}
int main() {
    fill<std::list<int, PoolAllocator<int, 8>>>("list");
    fill<std::vector<int, PoolAllocator<int, 8>>>("vector");

    std::list<int, PoolAllocator<int, 8>> queue;
    for (int i = 0; i < 1000; ++i) {
        queue.push_back(i);
        if (queue.size() > 2) queue.pop_front();
    }
    std::printf("queue: 1000 items went through, holding %zu\n", queue.size());
}
```

```text
$ c++ -std=c++17 -Wall -Wextra pool_list.cpp -o pool_list && ./pool_list
list: 8 elements
vector: 1 elements
queue: 1000 items went through, holding 2
```

칸 8개로 큐가 1,000개를 처리했습니다. 반대로 vector는 두 번째 `push_back`에서 실패합니다. 로그에서 본 `n=2` 요청, 곧 *이어진* 두 칸을 줄 수 없기 때문입니다. **pool은 한 개씩 요청하는 컨테이너에, arena는 `reserve()`한 vector에 맞습니다.**

`PoolAllocator<T, N>`에는 `rebind`를 직접 적었습니다. `N`이 타입이 아니라 숫자라서 `allocator_traits`가 `T`만 바꾸는 방법을 알지 못합니다. `-DNO_REBIND`로 빼면 컴파일이 멈춥니다.

```text
GCC:   error: no type named 'type' in 'struct std::__replace_first_arg<PoolAllocator<int, 8>, int>'
Clang: error: static assertion failed … This allocator has to implement rebind
```

이 pool은 빈 칸을 처음부터 찾으므로 `N`이 크면 느려집니다. 찾지 않고 바로 꺼내는 구조는 [Part 3-03](/blog/embedded/embedded-cpp/part3-03-pool-allocator)에서 만듭니다.

## 무엇을 고를까

위에서부터 읽다가 처음 맞는 줄을 고릅니다.

| 상황 | 선택 | 이유 |
| --- | --- | --- |
| 최대 개수를 알고, 가득 찼을 때 계속 실행해야 함 | 고정 용량 컨테이너: `std::array`와 개수, [ETL](/blog/embedded/embedded-cpp/part4-02-etl-library) | 넣기 전에 가득 찼는지 확인하고 계속 실행할 수 있습니다. ETL은 `push_back`이 실패를 돌려주지 않으므로 `full()`을 먼저 봅니다. 이 글의 비교에서는 `std::array`가 가장 작았습니다 |
| 같은 크기의 객체를 아무 순서로 만들고 없앰 | 객체를 직접 다루면 [Part 3-03의 pool](/blog/embedded/embedded-cpp/part3-03-pool-allocator), `std::list`에 넣으려면 앞 절의 `PoolAllocator` 형태 | 돌려받은 칸을 다시 씁니다. Part 3-03의 pool은 allocator 인터페이스가 아니어서 컨테이너에 바로 넣을 수 없습니다 |
| 크기가 다른 컨테이너 여러 개가 함께 생겼다 함께 사라짐 | 이 글의 `ArenaAllocator` | 버퍼 하나를 나눠 쓰고 한꺼번에 비웁니다 |
| 메모리 출처가 다른 vector를 같은 함수에 넘겨야 함 | [Part 3-04의 PMR](/blog/embedded/embedded-cpp/part3-04-pmr) | 출처가 달라도 타입이 같습니다. 코드 크기를 먼저 잽니다 |

도입의 센서 샘플은 vector 하나이고 최대 개수가 정해져 있으니 첫 줄이면 충분합니다. 같은 4 KB를 샘플 vector, 필터 계수, 이벤트 목록이 나눠 쓰다가 프레임이 끝날 때 함께 사라진다면 `ArenaAllocator`를 만들 이유가 생깁니다.

## 자주 보는 함정

### 1. 원소가 따로 할당하는 메모리를 잊습니다

`ArenaVector<std::string>`에서 arena에 들어가는 것은 `std::string` 객체까지입니다. 긴 문자열의 글자는 `std::string` 자신의 allocator인 `std::allocator`가 맡으므로 힙으로 갑니다.

```cpp title="names.cpp"
#include <string>
#include "arena_allocator.hpp"
#include "board.h"
extern "C" { extern char _end; void* _sbrk(ptrdiff_t); }
void arena_fail(ArenaError, std::size_t) { _exit(2); }
alignas(8) static std::byte buffer[256];

int main() {
    Arena arena(buffer);
    ArenaVector<std::string> names(arena);
    names.reserve(2);
    put_num("arena used=", arena.used());
    names.emplace_back("left-front-wheel-speed-sensor-channel-07");
    put_num("arena used=", arena.used());
    put_num("heap bytes=", static_cast<char*>(_sbrk(0)) - &_end);
    return 0;
}
```

```text
$ ./run.sh nano names.cpp
arena used=48
arena used=48
heap bytes=52
exit=0
```

40자짜리 이름을 넣었는데 arena 사용량은 그대로이고 힙이 늘었습니다. 원소도 힙을 쓰지 않는 타입인지 확인합니다.

### 2. static 저장소가 하나라고 생각합니다

`PoolAllocator`는 저장소가 `static` 멤버라 객체를 만들 때 아무것도 넘기지 않아도 됩니다. 대신 `T`마다 다른 클래스이므로 저장소도 `T`마다 하나씩 생깁니다. GCC로 컴파일해 이름을 봅니다.

```text
$ g++ -std=c++17 -c pool_list.cpp && nm -C pool_list.o | grep -o 'PoolAllocator.*::storage$'
PoolAllocator<std::_List_node<int>, 8ul>::storage
PoolAllocator<int, 8ul>::storage
```

list는 rebind한 노드용 저장소를 쓰므로, `PoolAllocator<int, 8>`의 남은 칸을 세거나 비워도 list와는 상관이 없습니다. 같은 `T`와 `N`을 쓰는 컨테이너끼리는 반대로 한 저장소를 나눠 씁니다. `ArenaAllocator`처럼 저장소를 밖에 두고 가리키면 둘 다 겪지 않습니다.

## 정리

- 컨테이너는 `allocate(n)`과 `deallocate(p, n)`만 부르지만, vector는 커질 때 두 블록을 동시에 쥐고 list와 map은 노드를 요청합니다. 버퍼 크기는 이 요청에 맞춰 정합니다.
- arena 위의 vector는 `reserve()`가 용량을 정합니다. 빼면 4 KB의 절반만 씁니다.
- `operator==`는 "서로의 메모리를 해제해도 되는가"입니다. arena가 다르면 false로 답하고, 그런 컨테이너끼리는 `swap`하지 않습니다.
- `allocate()`는 null을 돌려주지 않습니다. 넘치면 돌아오지 않는 함수로 끝냅니다.
- 힙을 뺐다는 말은 `nm`으로 확인한 뒤에 합니다. `full` 라이브러리는 vector의 개수 검사만으로 `malloc`을 끌고 왔습니다.

펌웨어의 크기는 Cortex-M4용 `-Os` 빌드의 값이고 실행 결과는 QEMU에서 나왔습니다. 할당에 걸리는 시간은 재지 않았습니다. PC 실험은 Apple clang 21, Homebrew Clang 23.1.8(libc++), GCC 16.2.0(libstdc++)에서 돌렸고, 오류 메시지, ASan 보고서의 주소와 위치 번호, libstdc++ 전용 검사와 내부 타입 이름, 일부러 망가뜨린 프로그램이 읽은 값을 빼면 결과가 같았습니다.

## 참고 자료

- C++17 초안 N4659: [\[allocator.requirements\]](https://timsong-cpp.github.io/cppwp/n4659/allocator.requirements) — `==`의 뜻, `is_always_equal`과 `propagate_…`의 기본값, 정렬, [\[allocator.traits.types\]](https://timsong-cpp.github.io/cppwp/n4659/allocator.traits.types) — rebind의 기본값
- C++17 초안 N4659: [\[container.requirements.general\]](https://timsong-cpp.github.io/cppwp/n4659/container.requirements.general) — 복사할 때의 allocator, 대입과 `swap`의 전파, allocator가 다른 `swap`의 미정의 동작
- GCC 14.2.0 libstdc++: [`stl_vector.h`](https://github.com/gcc-mirror/gcc/blob/releases/gcc-14.2.0/libstdc%2B%2B-v3/include/bits/stl_vector.h) — `_M_check_len`, `_M_allocate`, `_M_move_assign`, [`vector.tcc`](https://github.com/gcc-mirror/gcc/blob/releases/gcc-14.2.0/libstdc%2B%2B-v3/include/bits/vector.tcc) — `_M_realloc_append`
- GCC 14.2.0 libstdc++: [`functexcept.cc`](https://github.com/gcc-mirror/gcc/blob/releases/gcc-14.2.0/libstdc%2B%2B-v3/src/c%2B%2B11/functexcept.cc) — `__throw_length_error`, [`eh_alloc.cc`](https://github.com/gcc-mirror/gcc/blob/releases/gcc-14.2.0/libstdc%2B%2B-v3/libsupc%2B%2B/eh_alloc.cc) — 시작할 때 받는 비상용 버퍼
- [libstdc++ 매뉴얼: Exceptions](https://gcc.gnu.org/onlinedocs/libstdc++/manual/using_exceptions.html) — `-fno-exceptions`로 빌드한 라이브러리에서 `throw`가 `abort()`로 바뀌는 방식
- [libstdc++ 매뉴얼: Macros](https://gcc.gnu.org/onlinedocs/libstdc++/manual/using_macros.html) — `_GLIBCXX_ASSERTIONS`

## 관련 항목

- [Part 3-01: 동적 할당 없는 임베디드 C++](/blog/embedded/embedded-cpp/part3-01-no-dynamic-alloc) — allocator를 만들기 전에 볼 정적 저장소와 placement new
- [Part 3-04: std::pmr 임베디드 활용](/blog/embedded/embedded-cpp/part3-04-pmr) — 이 글의 arena와 비슷한 표준 타입. 다만 `release()`를 부를 때까지 마지막 블록도 돌려받지 않고, 복사본은 원본의 버퍼가 아니라 기본 자원(처음에는 힙)을 씁니다
- [Part 1-03: 임베디드 C++ 런타임 요구사항](/blog/embedded/embedded-cpp/part1-03-runtime-requirements) — `nano`와 `full`의 차이, `operator new`의 실패
- [Modern Recipes 8-01: 임베디드 동적 메모리](/blog/embedded/modern-recipes/part8-01-dynamic-memory) — C로 만든 byte pool과 arena, FreeRTOS의 힙

## 다음 글

[Part 3-03: Pool Allocator 구현](/blog/embedded/embedded-cpp/part3-03-pool-allocator) — 빈 칸을 찾지 않고 바로 꺼내는 free list로 pool을 다시 만듭니다. 컨테이너 없이 객체를 직접 만들고 돌려주는 인터페이스가 중심입니다.
