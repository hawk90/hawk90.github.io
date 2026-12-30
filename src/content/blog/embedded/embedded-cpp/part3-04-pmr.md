---
title: "std::pmr 임베디드 활용 — Polymorphic Memory Resource 분석"
slug: "embedded/embedded-cpp/part3-04-pmr"
date: 2026-04-30T09:22:00
description: "명령 하나를 처리할 때마다 버퍼를 비우는 셸에서 '방금 명령 반복' 키가 엉뚱한 명령을 실행합니다. std::pmr 컨테이너를 복사하고 옮길 때 메모리가 어디서 오는지 따라가고, 자원을 빠뜨리거나 버퍼가 모자라면 바로 알게 만듭니다. pool 자원에 필요한 버퍼 크기도 잽니다."
series: "Embedded C++ for Real Systems"
seriesOrder: 22
tags: [cpp, embedded, pmr, polymorphic-allocator, cpp17, memory-resource]
type: tech
topics: ["embedded"]
---

## 한 줄 요약

> **`std::pmr` 컨테이너는 메모리를 어디서 받을지 실행 중에 고릅니다. 타입에는 그 출처가 보이지 않습니다.** 그래서 수명이 다른 데이터마다 자원을 따로 두고, 자원을 적지 않은 할당은 바로 멈추게 만들어 둡니다.

## 어떤 문제를 푸는가

장비에 명령을 치는 셸이 있습니다. 한 줄을 받으면 단어로 나눠 처리합니다. 줄마다 `std::string`과 `std::vector`를 만들고 버리는데, 힙을 쓰고 싶지는 않습니다. [Part 3-02](/blog/embedded/embedded-cpp/part3-02-custom-allocator-basics)의 arena처럼 고정 버퍼에서 앞부터 떼어 쓰고 줄이 끝나면 한꺼번에 비우면 됩니다.

C++17의 `std::pmr`(Polymorphic Memory Resource)에는 그런 부품이 들어 있습니다. 메모리를 내주는 객체를 메모리 자원(memory resource)이라 하고, 컨테이너를 만들 때 그 주소를 넘깁니다.

```cpp title="command.h"
#pragma once
#include <memory_resource>
#include <string>
#include <string_view>
#include <vector>

using Words = std::pmr::vector<std::pmr::string>;
inline constexpr std::size_t kMaxLine = 80, kMaxWords = 8;

// words must be empty; it keeps using the memory resource it was created with
inline bool split(std::string_view line, Words& words) {
    if (line.size() > kMaxLine) return false;
    words.reserve(kMaxWords);
    while (!line.empty()) {
        if (words.size() == kMaxWords) return false;
        const std::size_t end = line.find(' ');
        words.emplace_back(line.substr(0, end));
        line = end == line.npos ? std::string_view{} : line.substr(end + 1);
    }
    return true;
}
```

`split()`은 메모리가 어디서 오는지 모릅니다. `words`가 받은 자원을 원소인 `std::pmr::string`에도 넘겨주므로, 단어의 글자도 같은 곳에서 옵니다. `std::vector<T, MyAllocator>`였다면 출처가 타입에 들어가서, 출처마다 함수가 따로 만들어졌을 것입니다. pmr에서는 타입이 `Words` 하나입니다.

여기에 "방금 명령 반복" 키를 넣습니다. 처리한 명령을 `last`에 옮겨 둡니다.

```cpp title="saved.cpp"
#include <cstddef>
#include <cstdio>
#include <optional>
#include <utility>
#include "command.h"

alignas(std::max_align_t) static std::byte buffer[1024];
static std::pmr::monotonic_buffer_resource arena(buffer, sizeof buffer,
                                                 std::pmr::null_memory_resource());
static std::optional<Words> last;                 // the "repeat" key runs this one again

static void handle(std::string_view line) {
    arena.release();                              // start each command with an empty buffer
    Words words(&arena);
    if (split(line, words)) last.emplace(std::move(words));
}

int main() {
    handle("set motor/left-front-wheel/target-speed 3000");
    std::printf("saved: %s\n", (*last)[1].c_str());

    arena.release();                              // the next command arrives, and is refused
    Words words(&arena);
    split("get battery/pack-temperature/highest-cell x x x x x x x x", words);
    std::printf("saved: %s\n", (*last)[1].c_str());
}
```

두 번째 줄은 단어가 너무 많아 거절되는 명령입니다. `last`는 건드리지 않았으니 그대로여야 합니다.

```text
$ g++-16 -std=c++17 -Wall -Wextra saved.cpp -o saved && ./saved
saved: motor/left-front-wheel/target-speed
saved: battery/pack-temperature/highest-cell
```

저장해 둔 명령이 바뀌었습니다. 반복 키를 누르면 다른 명령이 실행됩니다. 경고도 없고, 메모리 오류를 찾아 주는 AddressSanitizer를 켜도 조용합니다. 버퍼가 전역 배열이라 도구가 보기에는 늘 쓸 수 있는 메모리이기 때문입니다.

`last`가 옮겨 받은 것은 단어가 아니라 **버퍼를 가리키는 포인터**였습니다. 그 버퍼를 다음 명령이 비우고 다시 썼습니다. 먼저 컨테이너를 넘길 때 자원이 어떻게 따라가는지 봅니다.

## 복사하고 옮길 때의 자원

자원 `a`를 쓰는 `Words from(&a)`를 여러 방법으로 넘긴 뒤, 받은 쪽이 어느 자원을 쓰는지 출력했습니다. `b`는 다른 자원입니다.

| 코드 | 받은 쪽의 자원 | 단어의 메모리 |
| --- | --- | --- |
| `Words x(from);` | **기본 자원** | 새로 할당 |
| `Words x(from, &b);` | `b` | 새로 할당 |
| `Words x(&b); x = from;` | `b` (그대로) | 새로 할당 |
| `Words x(std::move(from));` | **`a`** | 옮김. 포인터만 넘어감 |
| `Words x(std::move(from), &b);` | `b` | 자원이 다르면 새로 할당 |
| `Words x(&b); x = std::move(from);` | `b` (그대로) | 자원이 다르면 새로 할당 |

굵게 표시한 두 줄이 사고를 냅니다.

- **옮겨서 만들면 원래 자원을 계속 씁니다.** `last.emplace(std::move(words))`가 이 경우였습니다. 자원보다 오래 살면 안 됩니다.
- **복사해서 만들면 기본 자원을 씁니다.** 원본의 자원을 [물려받지 않는다고 표준이 정했습니다](https://timsong-cpp.github.io/cppwp/n4659/mem.poly.allocator.mem#15). 기본 자원은 따로 정하지 않으면 `new_delete_resource()`, 즉 힙입니다. 앞의 버그를 `std::move`만 지워서 고치면 결과는 맞지만 힙을 쓰게 됩니다.

대입은 받는 쪽의 자원을 바꾸지 않으므로 안전합니다. 그 대신 자원이 다르면 `std::move`를 써도 단어를 하나씩 새로 할당합니다. 자원이 다른 두 컨테이너에 `swap()`을 쓰는 것은 [미정의 동작](https://timsong-cpp.github.io/cppwp/n4659/container.requirements.general#9)이므로 쓰지 않습니다.

컨테이너 안의 원소에도 규칙이 있습니다. `std::pmr::vector<std::pmr::string>`은 단어까지 같은 자원을 씁니다. `std::pmr::vector<std::string>`은 `std::string`이 자원을 받을 줄 모르므로, 긴 단어의 글자가 자원을 거치지 않고 `operator new`로 갑니다. 안쪽 타입까지 `pmr::`로 적습니다.

## 자원을 빠뜨리면 바로 멈추게 한다

규칙을 외우는 것보다 어겼을 때 알게 하는 편이 낫습니다. 자원은 `std::pmr::memory_resource`를 상속하고 함수 세 개를 채우면 만들 수 있습니다. 요청을 받으면 이름을 남기고 멈추는 자원입니다.

```cpp title="stop_resource.h"
#pragma once
#include <cstdio>
#include <cstdlib>
#include <memory_resource>

// Put this where nothing may ask for memory any more. It says who asked, then stops.
class StopResource final : public std::pmr::memory_resource {
    const char* name_;

    [[noreturn]] void* do_allocate(std::size_t bytes, std::size_t) override {
        std::printf("no memory: %s, asked for %lu bytes\n", name_,
                    static_cast<unsigned long>(bytes));
        std::fflush(stdout);
        std::abort();                             // a product would record the reason and reset
    }
    void do_deallocate(void*, std::size_t, std::size_t) override {}
    bool do_is_equal(const std::pmr::memory_resource& other) const noexcept override {
        return this == &other;
    }

public:
    explicit constexpr StopResource(const char* name) : name_(name) {}
};
```

`do_is_equal()`은 "여기서 받은 메모리를 저쪽에 돌려줘도 되는가"를 답합니다. 같은 객체일 때만 된다고 답하면 틀릴 일이 없고, `-fno-rtti`에서도 됩니다. 다른 자원의 속을 들여다보려고 `dynamic_cast`를 쓸 필요가 없습니다.

표준에도 비슷한 `null_memory_resource()`가 있습니다. 이것은 `std::bad_alloc`을 던집니다. 예외를 끈 펌웨어에서는 [아무 말 없이 `abort()`로 갑니다](/blog/embedded/embedded-cpp/part3-05-no-exception-design#예외를-끄면-실패는-어디로-가나). 이름이 남는 쪽이 찾기 쉽습니다.

이 자원을 두 곳에 둡니다. `std::pmr::set_default_resource()`로 기본 자원을 바꾸고, 버퍼가 바닥났을 때 넘겨받을 자원으로도 줍니다. 뒤에서 넘겨받는 자원을 upstream이라고 합니다.

```cpp title="guard.cpp"
#include <cstddef>
#include "command.h"
#include "stop_resource.h"

#ifndef SIZE
#define SIZE 512
#endif
alignas(std::max_align_t) static std::byte buffer[SIZE];

int main() {
    static StopResource forgotten("default resource"), full("line buffer");
    std::pmr::set_default_resource(&forgotten);

    std::pmr::monotonic_buffer_resource line(buffer, sizeof buffer, &full);
    Words words(&line);
    split("set motor/left-front-wheel/target-speed 3000", words);
    std::printf("split ok\n");
    Words copied = words;                         // no resource given
    std::printf("copied %u\n", static_cast<unsigned>(copied.size()));
}
```

```text
$ g++-16 -std=c++17 -Wall -Wextra guard.cpp -o guard && ./guard
split ok
no memory: default resource, asked for 120 bytes
$ g++-16 -std=c++17 -Wall -Wextra -DSIZE=256 guard.cpp -o guard && ./guard
no memory: line buffer, asked for 448 bytes
```

첫 번째는 자원을 빠뜨린 복사를, 두 번째는 작은 버퍼를 잡았습니다. 두 번째의 448은 모자란 크기가 아닙니다. `split()`이 요청한 것은 320바이트이고, libstdc++의 버퍼 자원은 upstream에 [다음 버퍼로 쓸 만큼](https://github.com/gcc-mirror/gcc/blob/releases/gcc-14.2.0/libstdc%2B%2B-v3/src/c%2B%2B17/memory_resource.cc#L289-L297) 더 크게 달라고 합니다. **이 숫자를 보고 버퍼를 늘리지 말고, 실제 요청을 셉니다.** 세는 방법은 뒤에 나옵니다.

이 장치가 못 잡는 것도 있습니다. `std::string`이나 `new`는 pmr을 거치지 않습니다. 힙을 부르는 함수가 펌웨어에 링크됐는지는 [Part 3-01](/blog/embedded/embedded-cpp/part3-01-no-dynamic-alloc)의 방법으로 확인합니다. pmr을 쓰면 실행 중에 부르지 않아도 `operator new`가 링크된다는 점도 그 글에 있습니다.

## 고치기: 수명마다 자원을 따로 둔다

`words`는 명령 하나 동안, `last`는 다음 명령이 성공할 때까지 살아야 합니다. 수명이 다르니 버퍼도 둘입니다.

![words는 line 버퍼에서, last는 keep 버퍼에서 할당받는다. words를 last로 넘길 때는 keep을 적어 복사한다. 두 버퍼가 모자라거나 자원을 적지 않은 컨테이너가 할당하면 각각의 StopResource가 알리고 멈춘다](/images/blog/embedded-cpp/diagrams/part3-04-lifetimes.svg)

```cpp title="repeat.cpp"
#include <cstddef>
#include <cstdio>
#include <optional>
#include "command.h"
#include "stop_resource.h"

static StopResource forgotten("default resource"), line_full("line buffer"), keep_full("keep buffer");

alignas(std::max_align_t) static std::byte line_buffer[512], keep_buffer[512];
static std::pmr::monotonic_buffer_resource line(line_buffer, sizeof line_buffer, &line_full);
static std::pmr::monotonic_buffer_resource keep(keep_buffer, sizeof keep_buffer, &keep_full);

static std::optional<Words> last;

static bool handle(std::string_view text) {
    line.release();                               // every Words of the last command is gone
    Words words(&line);
    if (!split(text, words)) return false;
    last.reset();                                 // the old copy goes first,
    keep.release();                               // then its buffer
    last.emplace(words, &keep);
    return true;
}

int main() {
    std::pmr::set_default_resource(&forgotten);
    for (int i = 0; i < 10000; ++i)
        if (!handle(i % 2 ? "stop" : "get battery/pack-temperature/highest-cell")) return 1;
    handle("set motor/left-front-wheel/target-speed 3000");
    const bool ok = handle("get battery/pack-temperature/highest-cell x x x x x x x x");
    std::printf("%s, saved: %s\n", ok ? "accepted" : "refused", (*last)[1].c_str());
}
```

```text
refused, saved: motor/left-front-wheel/target-speed
```

명령을 만 번 처리한 뒤에도 버퍼가 차지 않고, 거절된 명령은 저장된 것을 건드리지 않습니다. 순서에 주의할 곳이 둘 있습니다. `release()`는 그 버퍼를 쓰는 컨테이너가 **모두 사라진 뒤에** 부릅니다. `last.reset()`과 `keep.release()`를 바꿔 적으면 처음의 버그와 같은 상황이 됩니다. 자원 객체는 그것을 쓰는 컨테이너보다 먼저 선언해 더 오래 살게 합니다.

### 512바이트로 충분한지 계산하기

입력에 상한이 있으면 버퍼도 계산할 수 있습니다. `split()`이 80글자와 단어 8개를 넘으면 거절하는 이유가 이것입니다.

- `reserve(8)`이 받는 블록: 단어 객체 8개. `std::pmr::string` 하나는 Cortex-M4에서 28바이트, 64비트 PC에서 40바이트입니다. 224바이트 또는 320바이트입니다.
- 긴 단어의 글자: 15글자까지는 단어 객체 안에 들어갑니다. 16글자부터 글자 수에 1을 더해 받습니다. 띄어쓰기를 빼면 80글자 안에 이런 단어는 네 개까지 들어가고, 단어가 n개면 띄어쓰기가 n - 1개라 글자는 많아야 80 - (n - 1)개입니다. 단어마다 1을 더해도 합은 81바이트를 넘지 않습니다.

계산하면 M4에서 305바이트, PC에서 401바이트가 최대입니다. 512바이트면 두 곳 모두에서 모자랄 수 없습니다. 28바이트와 15글자는 libstdc++의 값이므로 라이브러리를 바꾸면 다시 확인합니다. `-fno-exceptions`에서는 할당이 실패한 뒤에 되돌아올 방법이 없으므로, 이렇게 **입력에서 먼저 거절하는 것**이 오류 처리입니다. `reserve()`를 빼면 이 계산이 깨집니다. 벡터가 커지면서 버린 블록까지 [버퍼에 남기 때문입니다](/blog/embedded/embedded-cpp/part3-02-custom-allocator-basics#버퍼의-절반이-사라집니다).

## 표준이 주는 자원 다섯 가지

| 자원 | 하는 일 | 펌웨어에서 |
| --- | --- | --- |
| `new_delete_resource()` | `operator new`와 `delete` | 힙을 허용할 때만. 처음의 기본 자원 |
| `null_memory_resource()` | 늘 `bad_alloc` | 예외를 켰을 때 upstream으로 |
| `monotonic_buffer_resource` | 앞에서부터 떼어 줌. 개별 반납은 무시하고 `release()`로 비움 | 함께 생겼다 함께 사라지는 데이터 |
| `unsynchronized_pool_resource` | 크기별로 칸을 나눠 두고 돌려받은 칸을 다시 줌 | 수명이 제각각인 데이터. 버퍼가 많이 듦 |
| `synchronized_pool_resource` | 위와 같고 여러 스레드에서 쓸 수 있음 | Arm GNU Toolchain 14.2에는 없음 |

마지막 줄은 이 툴체인의 C++ 라이브러리가 스레드 없이 만들어졌기 때문입니다. 이름을 쓰면 `does not name a type` 오류가 납니다. 나머지 자원은 스스로 잠그지 않습니다. 인터럽트나 여러 태스크가 자원 하나를 함께 쓰지 않게 하고, 태스크마다 버퍼를 따로 줍니다.

자원을 받는 컨테이너 이름은 `std::pmr::vector`, `string`, `list`, `map`, `deque`처럼 원래 이름 앞에 `pmr::`이 붙고, 각자의 헤더(`<vector>`, `<string>` 등)에 있습니다. 할당을 하지 않는 `std::array`에는 없습니다.

## 최근 명령 네 개를 남기려면

반복 키를 늘려 최근 명령 네 개를 고르게 하겠습니다. 이제 넷이 차례로 사라지므로 버퍼를 한꺼번에 비울 수 없습니다. 돌려받은 칸을 다시 쓰는 `unsynchronized_pool_resource`가 맞아 보입니다. 4 KB 버퍼에서 두 자원을 비교했습니다. 요청을 더하는 자원을 버퍼 앞에 끼워 얼마를 가져가는지 셉니다.

```cpp title="count_resource.h"
#pragma once
#include <memory_resource>

class CountResource final : public std::pmr::memory_resource {   // adds up what is requested
    std::pmr::memory_resource* upstream_;
    void* do_allocate(std::size_t bytes, std::size_t align) override {
        void* p = upstream_->allocate(bytes, align);
        total += bytes;
        return p;
    }
    void do_deallocate(void* p, std::size_t bytes, std::size_t align) override {
        upstream_->deallocate(p, bytes, align);
    }
    bool do_is_equal(const std::pmr::memory_resource& other) const noexcept override {
        return this == &other;
    }

public:
    std::size_t total = 0;
    explicit CountResource(std::pmr::memory_resource* upstream) : upstream_(upstream) {}
};
```

명령 두 가지를 번갈아 10,000번 넣은 `keep.cpp`의 결과입니다. Cortex-M4용으로 빌드해 명령어 에뮬레이터에서 실행했습니다.

| 자원 (버퍼 4,096바이트) | 처리한 명령 | 버퍼에서 가져간 양 |
| --- | ---: | ---: |
| `monotonic_buffer_resource` | 37개에서 멈춤 | 4,030바이트 |
| pool, 기본 설정 | **1개에서 멈춤** | 2,592바이트 |
| pool, 칸을 네 개씩 | 10,000개 | 1,472바이트 |

monotonic은 돌려받지 않으니 언젠가 멈춥니다. 뜻밖인 것은 둘째 줄입니다. pool은 필요한 칸 하나가 아니라 여러 칸짜리 덩어리를 upstream에서 받습니다. 기본 설정의 덩어리가 4 KB 버퍼에는 너무 컸습니다. 셋째 줄은 설정을 둘 바꿨습니다.

```cpp
std::pmr::pool_options options;
options.max_blocks_per_chunk = 4;                 // take four blocks at a time
options.largest_required_pool_block = kMaxWords * sizeof(std::pmr::string);
```

`largest_required_pool_block`보다 큰 요청은 pool을 거치지 않고 upstream으로 바로 갑니다. upstream이 monotonic이면 그 메모리는 돌아오지 않습니다. 이 값을 128로 줄이고 길이가 다른 명령을 계속 넣었더니 32 KB 버퍼도 바닥났습니다. **가장 큰 블록보다 작게 잡지 않습니다.**

### 다양한 입력으로 다시 재기

위 시험은 명령이 두 가지뿐이라 쓰는 칸의 크기도 몇 가지뿐입니다. pool은 크기마다 덩어리를 따로 받으므로, 길이가 다양하면 더 가져갑니다. 1글자부터 80글자까지 무작위 명령 100,000개를 넣어 봤습니다.

| 최근 명령 네 개를 남기는 방법 | 버퍼 (Cortex-M4) |
| --- | ---: |
| pool, 두 가지 명령 | 1,472바이트 |
| pool, 무작위 명령 100,000개 | 7,416바이트 |
| 명령마다 512바이트 monotonic 버퍼 하나씩, 네 개 | 2,048바이트 |

7,416바이트도 이 시험에서 나온 값일 뿐 상한이라고 증명된 것은 아닙니다. 마지막으로 늘어난 것이 21,500번째였으니 짧은 시험으로는 보이지 않았을 것입니다. 반면 셋째 줄은 앞에서 계산한 크기라 넘칠 수 없습니다. 명령을 덮어쓸 때 그 칸의 버퍼만 비우면 됩니다. 칸마다 버퍼, 자원, 단어를 함께 묶습니다. `keep_full`은 `repeat.cpp`의 것입니다.

```cpp
struct Slot {
    alignas(std::max_align_t) std::byte buffer[512];
    std::pmr::monotonic_buffer_resource keep{buffer, sizeof buffer, &keep_full};
    std::optional<Words> words;                   // declared last, destroyed first

    void save(const Words& from) {
        words.reset();                            // the old copy goes first,
        keep.release();                           // then its buffer
        words.emplace(from, &keep);
    }
};
static Slot history[4];                           // history[count++ % 4].save(words);
```

이 문제에서는 pool이 필요 없습니다.

pool 자원이 맞는 것은 `std::map`처럼 크기가 같은 노드가 아무 순서로 생기고 사라질 때입니다. 칸의 크기가 한두 가지라 필요한 버퍼도 짐작하기 쉽습니다. 컨테이너가 아니라 객체를 직접 다룬다면 [Part 3-03의 pool](/blog/embedded/embedded-cpp/part3-03-pool-allocator)이 작고 이중 반납도 잡습니다.

## 비용

자원의 함수는 가상 함수라 부를 때마다 주소를 읽고 건너뜁니다. 원소를 넣을 때마다가 아니라 **할당할 때만** 그렇습니다. `reserve()`를 한 벡터라면 한 번입니다. `std::pmr::list`나 `map`은 원소마다 노드를 할당하므로 원소 수만큼 부릅니다.

컨테이너마다 자원의 주소도 하나씩 들고 있습니다. Cortex-M4에서 `std::string`은 24바이트, `std::pmr::string`은 28바이트입니다.

플래시 쪽이 더 큽니다. `std::vector` 하나에 고정 버퍼를 붙였을 때 직접 만든 arena는 995바이트, pmr은 4,268바이트였습니다([Part 3-02](/blog/embedded/embedded-cpp/part3-02-custom-allocator-basics#크기-비교), newlib-nano 기준). `unsynchronized_pool_resource`까지 쓰면 작은 시험 프로그램에서 5,240바이트가 더 붙었습니다.

## 상황별로 고르기

| 상황 | 선택 |
| --- | --- |
| 최대 개수를 알고 컨테이너가 하나 | pmr 없이 `std::array`와 개수, 또는 [ETL](/blog/embedded/embedded-cpp/part4-02-etl-library) |
| 여러 컨테이너가 함께 생겼다 함께 사라지고, 같은 함수에 다른 버퍼를 넘겨야 함 | `monotonic_buffer_resource`와 `std::pmr` 컨테이너 |
| 수명이 두 가지 | 자원도 두 개. 넘길 때 받는 쪽 자원을 적어 복사 |
| 같은 크기의 노드가 아무 순서로 생기고 사라짐 | `unsynchronized_pool_resource`. 버퍼는 실제 입력으로 잼 |
| 플래시가 몇 KB도 아쉬움 | Part 3-02의 arena |
| 힙 함수가 링크되는 것도 금지 | pmr을 쓰지 않음 |

증상에서 거꾸로 찾는다면 이렇습니다.

| 증상 | 먼저 볼 것 |
| --- | --- |
| 저장해 둔 값이 나중에 다른 값으로 바뀜 | `std::move`로 만든 컨테이너가 비운 버퍼를 가리키는지 |
| 힙을 안 쓰기로 했는데 사용량이 늘어남 | 자원을 적지 않은 복사, `std::string`이 든 pmr 컨테이너. 기본 자원을 `StopResource`로 바꿔 봄 |
| 한참 돌다가 버퍼가 모자람 | monotonic을 비우지 않는 경로가 있는지, pool의 큰 요청이 upstream으로 새는지 |
| 처음부터 버퍼가 모자람 | `reserve()`를 빠뜨렸는지, pool 설정이 기본값인지 |

## 재현에 쓴 파일

PC 결과는 Apple Silicon Mac의 g++-16(16.2.0, libstdc++)에서 얻었습니다. Cortex-M4 숫자는 Arm GNU Toolchain 14.2.Rel1로 `-Os`를 줘서 만든 코드를 Unicorn 2.1.4에서 실행한 것입니다. 명령만 흉내 내는 도구라 할당 횟수와 바이트 수는 보드와 같지만, 시간은 알 수 없어 재지 않았습니다. Clang의 libc++는 문자열 객체의 크기와 pool이 덩어리를 받는 방식이 달라 숫자가 다릅니다. 쓰는 라이브러리로 다시 잽니다.

<details>
<summary>resources.cpp, keep.cpp, worst.cpp</summary>

```cpp title="resources.cpp"
#include <cstdio>
#include "command.h"

int main() {
    alignas(std::max_align_t) static std::byte buffer_a[2048], buffer_b[2048];
    std::pmr::monotonic_buffer_resource a(buffer_a, sizeof buffer_a), b(buffer_b, sizeof buffer_b);
    auto name = [&](const Words& words) {
        auto* used = words.get_allocator().resource();
        return used == &a ? "a" : used == &b ? "b" : "default";
    };
    Words from(&a);
    split("set motor/left-front-wheel/target-speed 3000", from);

    Words copied(from);
    Words copied_to_b(from, &b);
    Words assigned(&b);
    assigned = from;
    std::printf("%s %s %s\n", name(copied), name(copied_to_b), name(assigned));

    Words again(from, &a);
    assigned = std::move(again);
    Words moved_to_b(std::move(from), &b);
    Words other(copied_to_b, &a);
    Words moved(std::move(other));
    std::printf("%s %s %s\n", name(assigned), name(moved_to_b), name(moved));
}
```

```text
default b b
b b a
```

```cpp title="keep.cpp"
#include <array>
#include <cstddef>
#include <cstdio>
#include <new>
#include <optional>
#include "command.h"
#include "count_resource.h"

#ifndef KEEP
#define KEEP 4096
#endif
alignas(std::max_align_t) static std::byte line_buffer[512], keep_buffer[KEEP];

int fill(std::pmr::memory_resource* keep) {       // 10,000 commands, the last four are kept
    std::pmr::monotonic_buffer_resource line(line_buffer, sizeof line_buffer,
                                             std::pmr::null_memory_resource());
    std::array<std::optional<Words>, 4> history;
    int done = 0;
    try {
        for (; done < 10'000; ++done) {
            line.release();
            Words words(&line);
            split(done % 2 ? "set motor/left-front-wheel/target-speed 3000"
                           : "get battery/pack-temperature/highest-cell", words);
            auto& slot = history[done % 4];
            slot.reset();
            slot.emplace(words, keep);            // a copy that lives in `keep`
        }
    } catch (const std::bad_alloc&) {}
    return done;
}

int main() {
    {
        std::pmr::monotonic_buffer_resource arena(keep_buffer, KEEP, std::pmr::null_memory_resource());
        CountResource count(&arena);
        const int done = fill(&count);
        std::printf("monotonic: %d commands, %lu bytes taken\n", done,
                    static_cast<unsigned long>(count.total));
    }
    std::pmr::monotonic_buffer_resource arena(keep_buffer, KEEP, std::pmr::null_memory_resource());
    CountResource count(&arena);
    std::pmr::pool_options options;
#ifdef CHUNK4
    options.max_blocks_per_chunk = 4;
    options.largest_required_pool_block = kMaxWords * sizeof(std::pmr::string);
#endif
    std::pmr::unsynchronized_pool_resource pool(options, &count);
    const int done = fill(&pool);
    std::printf("pool:      %d commands, %lu bytes taken\n", done,
                static_cast<unsigned long>(count.total));
}
```

```cpp title="worst.cpp"
#include <array>
#include <cstddef>
#include <cstdio>
#include <optional>
#include "command.h"
#include "count_resource.h"

#ifndef LARGEST
#define LARGEST kMaxWords * sizeof(std::pmr::string)
#endif
alignas(std::max_align_t) static std::byte line_buffer[512], keep_buffer[32768];

int main() {
    std::pmr::monotonic_buffer_resource line(line_buffer, sizeof line_buffer, std::pmr::null_memory_resource());
    std::pmr::monotonic_buffer_resource arena(keep_buffer, sizeof keep_buffer, std::pmr::null_memory_resource());
    CountResource count(&arena);
    std::pmr::unsynchronized_pool_resource keep(std::pmr::pool_options{4, LARGEST}, &count);
    std::array<std::optional<Words>, 4> history;

    unsigned random = 1;
    auto next = [&](unsigned limit) { random = random * 1103515245u + 12345u; return (random >> 16) % limit; };
    char text[kMaxLine];
    std::size_t taken = 0;
    int when = 0;
    for (int i = 0; i < 100'000; ++i) {
        std::size_t size = 1 + next(kMaxLine), spaces = next(kMaxWords);
        for (std::size_t k = 0; k < size; ++k) text[k] = 'a';
        for (; spaces > 0; --spaces) text[next(size)] = ' ';
        line.release();
        Words words(&line);
        if (!split({text, size}, words)) return 1;
        auto& slot = history[i % 4];
        slot.reset();
        slot.emplace(words, &keep);
        if (count.total != taken) { taken = count.total; when = i; }
    }
    std::printf("taken %lu bytes, last grew at command %d\n", static_cast<unsigned long>(taken), when);
}
```

```bash
g++-16 -std=c++17 -Wall -Wextra -DCHUNK4 keep.cpp -o keep && ./keep     # without -DCHUNK4: default options
g++-16 -std=c++17 -Wall -Wextra worst.cpp -o worst && ./worst           # -DLARGEST=128 runs out of memory
```

64비트 PC에서는 단어 객체가 더 커서 숫자도 다릅니다. `keep`은 monotonic 29개, 기본 pool 1개, `-DCHUNK4`에서 10,000개이고, `worst`는 10,784바이트입니다. `printf`의 `%zu`는 newlib-nano에서 `zu`로 찍히므로 이 글의 코드는 `unsigned long`으로 바꿔 출력합니다.

</details>

## 정리

- pmr 컨테이너를 `std::move`로 만들면 원래 자원을 계속 쓰고, 복사로 만들면 기본 자원을 씁니다. 넘길 때는 받는 쪽의 자원을 적습니다.
- 기본 자원과 버퍼의 upstream을 이름을 남기고 멈추는 자원으로 바꾸면 빠뜨린 곳이 바로 드러납니다.
- 수명이 다른 데이터에는 버퍼를 따로 줍니다. `release()`는 컨테이너가 모두 사라진 뒤에 부릅니다.
- 버퍼 크기는 입력의 상한에서 계산하고, 상한을 넘는 입력은 할당하기 전에 거절합니다.
- pool 자원은 크기마다 덩어리를 받습니다. 기본 설정을 작은 버퍼에 그대로 쓰지 말고 다양한 입력으로 잽니다.

## 관련 항목

- [Part 3-02: Custom Allocator 기초](/blog/embedded/embedded-cpp/part3-02-custom-allocator-basics) — arena를 직접 만들고 allocator의 규칙을 확인하기
- [Part 3-03: Pool Allocator](/blog/embedded/embedded-cpp/part3-03-pool-allocator) — 이중 반납을 잡는 객체 pool
- [Part 3-01: 동적 할당 없는 임베디드 C++](/blog/embedded/embedded-cpp/part3-01-no-dynamic-alloc) — 힙 함수가 링크됐는지 검사하기
- C++17 초안 N4659: [메모리 자원](https://timsong-cpp.github.io/cppwp/n4659/mem.res), [pool 자원](https://timsong-cpp.github.io/cppwp/n4659/mem.res.pool), [버퍼 자원](https://timsong-cpp.github.io/cppwp/n4659/mem.res.monotonic.buffer)

## 다음 글

[Part 3-05: No-Exception 설계](/blog/embedded/embedded-cpp/part3-05-no-exception-design) — `-fno-exceptions`로 빌드한 펌웨어가 말없이 멈추는 이유를 따라가고, 오류 코드·`std::optional`·`std::expected`를 호출하는 쪽의 판단과 크기로 비교합니다.
