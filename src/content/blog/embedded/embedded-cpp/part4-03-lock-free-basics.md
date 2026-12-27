---
title: "임베디드 Lock-free 기초 — atomic·memory ordering·CAS"
slug: "embedded/embedded-cpp/part4-03-lock-free-basics"
date: 2026-05-01T09:31:00
description: "ISR이 세는 오류 횟수를 main이 읽고 지우면 몇 개가 사라집니다. atomic 변수로도 사라지는 까닭을 재현하고, load·exchange·CAS·임계 구역 중 무엇을 쓸지 고릅니다."
series: "Embedded C++ for Real Systems"
seriesOrder: 31
tags: [cpp, embedded, lock-free, atomic, cas, memory-order, isr]
type: tech
topics: ["embedded"]
---

## 한 줄 요약

> **atomic은 연산 하나를 쪼개지지 않게 할 뿐, 연산 두 개를 묶어 주지는 않습니다.** 나눠 쓰는 변수는 누가 쓰는지, 몇 개가 함께 맞아야 하는지를 보고 도구를 고릅니다.

## 어떤 문제를 푸는가

UART 인터럽트 핸들러(ISR, Interrupt Service Routine)가 수신 오류를 셉니다. `main`은 1초마다 횟수를 읽어 보고하고 0으로 지웁니다.

```cpp
const std::uint32_t n = errors;   // read
errors = 0;                       // clear
```

시험대에서 낸 오류의 수보다 보고서의 합이 가끔 작습니다. `errors`를 `volatile`로 해도, `std::atomic`으로 바꿔도 마찬가지입니다.

mutex로 감쌀 수도 없습니다. ISR은 잠금을 기다리며 잠들 수 없기 때문입니다. FreeRTOS `semphr.h`도 mutex를 ISR에서 쓰지 말라고 적습니다. 남는 도구는 atomic 연산과, 인터럽트를 잠깐 막는 임계 구역(critical section)입니다.

## 임베디드 — ISR-safe Counter

### 읽기와 지우기 사이

두 줄 사이에 인터럽트가 끼어들면 그때 늘어난 횟수를 `errors = 0`이 지웁니다. 끼어드는 자리를 함수 호출로 고정하면 PC에서도 매번 재현됩니다. 한 코어에서 ISR은 끝까지 실행된 뒤 돌아오므로 순서가 같습니다. 코드에 붙은 `memory_order_relaxed`는 이 변수 하나만 쪼개지지 않으면 충분하다는 뜻입니다. 다른 변수와의 순서까지 필요할 때는 [Memory Order](#memory-order)에서 다룹니다.

```cpp title="counter.cpp"
#include <atomic>
#include <cstdint>
#include <cstdio>

std::atomic<std::uint32_t> errors{0};

// The interrupt handler: one more receive error.
void uart_error() { errors.fetch_add(1, std::memory_order_relaxed); }

std::uint32_t read_then_clear() {                 // Bad
    const std::uint32_t n = errors.load(std::memory_order_relaxed);
    uart_error();                                 // the interrupt lands here
    errors.store(0, std::memory_order_relaxed);
    return n;
}
std::uint32_t swap_with_zero() {                  // Good: read and clear in one step
    const std::uint32_t n = errors.exchange(0, std::memory_order_relaxed);
    uart_error();                                 // before or after, but never inside
    return n;
}
std::uint32_t reported = 0;                       // used by the reader only
std::uint32_t difference() {                      // Good: never clear, only subtract
    const std::uint32_t now = errors.load(std::memory_order_relaxed);
    uart_error();
    const std::uint32_t n = now - reported;
    reported = now;
    return n;
}

void check(const char* name, std::uint32_t (*report)()) {
    errors = 0;
    reported = 0;
    for (int i = 0; i < 3; ++i) uart_error();     // 3 errors, then 1 more during each report
    const std::uint32_t first = report(), second = report();
    std::printf("%-16s first %u, second %u\n", name, first, second);
}
int main() {
    check("load, store(0):", read_then_clear);
    check("exchange(0):", swap_with_zero);
    check("subtract:", difference);
}
```

```text
$ clang++ -std=c++17 -Wall -Wextra counter.cpp -o counter && ./counter
load, store(0):  first 3, second 0
exchange(0):     first 3, second 1
subtract:        first 3, second 1
```

첫 보고가 도는 동안 네 번째 오류가 났습니다. 두 번째 보고에 1이 나와야 맞는데, 첫 줄에서는 사라졌습니다. `errors`는 atomic이고 load와 store도 각각 atomic입니다. **둘 사이가 비어 있는 것이 문제입니다.**

이 버그는 ThreadSanitizer(데이터 레이스를 찾는 컴파일러 기능)도 잡지 못합니다. 접근마다 atomic이라 데이터 레이스는 없기 때문입니다. 스레드 하나가 1,000만 번 세고 다른 하나가 가져가게 해 봅니다.

```cpp title="lost.cpp"
#include <atomic>
#include <cstdint>
#include <cstdio>
#include <thread>

std::atomic<std::uint32_t> errors{0};
std::atomic<bool> done{false};

std::uint32_t take() {
#ifdef EXCHANGE
    return errors.exchange(0, std::memory_order_relaxed);
#else                                             // Bad: a count can land between the two lines
    const std::uint32_t n = errors.load(std::memory_order_relaxed);
    errors.store(0, std::memory_order_relaxed);
    return n;
#endif
}
int main() {
    std::thread counter([] {
        for (int i = 0; i < 10'000'000; ++i) errors.fetch_add(1, std::memory_order_relaxed);
        done.store(true, std::memory_order_release);
    });
    std::uint32_t total = 0;
    while (!done.load(std::memory_order_acquire)) total += take();
    counter.join();
    total += take();
    std::printf("reported %u of 10000000\n", total);
}
```

```bash
clang++ -std=c++17 -O1 -g -pthread -fsanitize=thread lost.cpp -o lost && ./lost
clang++ -std=c++17 -O1 -g -pthread -fsanitize=thread -DEXCHANGE lost.cpp -o lost && ./lost
```

M2 Pro에서 첫 명령의 프로그램을 열두 번 돌리니 경고 없이 463만~590만 번만 보고됐습니다. 숫자는 실행마다, 컴파일 옵션마다 다릅니다. TSan 없이 `-O2`로 빌드했을 때는 226만 번까지 내려갔습니다. `exchange()`를 쓰는 둘째 명령은 1,000만 번을 모두 보고했습니다.

### 고치는 두 방법

- **`exchange(0)`**: 읽기와 지우기를 한 연산으로 합칩니다. 인터럽트는 그 앞이나 뒤에만 들어옵니다.
- **지우지 않고 빼기**: ISR만 `errors`를 쓰고, `main`은 지난번 값과의 차이를 구합니다. 부호 없는 정수라 끝까지 갔다가 0으로 돌아와도 차이는 맞습니다. 보고 사이에 늘어난 횟수가 2의 32제곱보다 작기만 하면 됩니다.

가능하면 두 번째를 씁니다. 쓰는 쪽이 하나로 줄어 다음 절의 문제까지 없어집니다. 누적값이 남아 있어 디버거로 보기도 쉽습니다.

## 어떤 연산이 어떤 명령이 되나

값을 읽고, 바꾸고, 다시 쓰는 연산을 RMW(Read-Modify-Write)라고 합니다. `fetch_add()`, `fetch_and()`, `exchange()`, CAS가 여기에 듭니다. 읽기나 쓰기 하나와는 비용도, 지원되는 CPU도 다릅니다. 증가를 두 방식으로 써서 비교합니다.

```cpp title="arm-atomic.cpp"
#include <atomic>
#include <cstdint>

std::atomic<std::uint32_t> errors{0};

void add_any_writer() { errors.fetch_add(1, std::memory_order_relaxed); }

void add_only_writer() {                          // correct when nothing else writes errors
    errors.store(errors.load(std::memory_order_relaxed) + 1, std::memory_order_relaxed);
}
```

```bash
arm-none-eabi-g++ -std=c++17 -mcpu=cortex-m4 -mthumb -Os -c arm-atomic.cpp
arm-none-eabi-objdump -d --no-show-raw-insn arm-atomic.o
```

Arm GNU 14.2로 만든 Cortex-M4 코드에서 핵심만 옮겼습니다.

```text
add_any_writer:                     add_only_writer:
   ldrex  r1, [r3]                     ldr   r3, [r2, #0]
   adds   r1, #1                       adds  r3, #1
   strex  r2, r1, [r3]                 str   r3, [r2, #0]
   cmp    r2, #0
   bne.n  (back to ldrex)
```

왼쪽의 `ldrex`는 값을 읽으면서 "내가 읽었다"는 표시를 남기고, `strex`는 표시가 남아 있을 때만 저장합니다. 예외가 일어나면 이 표시가 지워집니다(Cortex-M4 Devices Generic User Guide, DUI 0553B 2.2.7절). 그래서 `main`의 두 명령 사이에 ISR이 끼어들면 저장이 실패하고, 새 값을 읽어 다시 합니다. ISR과 `main`이 함께 더해도 횟수가 맞는 이유입니다. 이 과정을 인터럽트로 벌려 본 실험이 [Part 4-05](/blog/embedded/embedded-cpp/part4-05-type-safe-flags#읽고-고쳐-쓰는-사이에-인터럽트가-들어옵니다)에 있습니다.

오른쪽은 다시 하는 장치가 없습니다. `errors`를 쓰는 곳이 하나이고 그 ISR끼리 겹치지 않을 때만 맞습니다. `volatile` 변수에 `++`를 해도 똑같은 세 명령이 나옵니다. 즉 **`volatile`은 읽기와 쓰기를 없애지 않게 할 뿐, 셋을 하나로 묶지 않습니다.** 명령이 같더라도 ISR과 나누는 변수는 `std::atomic`으로 씁니다. 그래야 필요한 순서도 함께 적을 수 있습니다.

### ARM Cortex-M의 지원 범위를 확인하기

Cortex-M0와 M0+에는 `ldrex`와 `strex`가 없습니다. 같은 코드가 이렇게 달라집니다.

| 연산 (4바이트) | Cortex-M4 | Cortex-M0+ |
| --- | --- | --- |
| load, store | 명령 하나(와 `dmb`) | 명령 하나(와 `dmb`) |
| `fetch_add()`, `exchange()`, CAS | `ldrex`/`strex` 반복 | `__atomic_fetch_add_4` 같은 함수를 부름 |

그 함수는 Arm GNU 14.2에 들어 있지 않아 M0+에서는 **링크할 때** `undefined reference`로 실패합니다. 컴파일만 해 보면 모릅니다. 위의 "지우지 않고 빼기"는 ISR의 증가를 `add_only_writer()`처럼 쓰면 load와 store만 남으므로 M0+에서도 됩니다. RMW가 꼭 필요하면 그 부분을 임계 구역으로 감쌉니다.

컴파일러마다 다르기도 합니다. Clang 23.1.8은 M0+에서 4바이트 load까지 `__atomic_load_4` 호출로 만들었습니다. 쓰는 툴체인으로 링크까지 해 보고 판단합니다. M4에서도 `std::atomic<std::uint64_t>`는 load 하나에 `__atomic_load_8`을 찾다가 링크에 실패합니다.

## CAS — Compare-And-Swap

더하기나 교환으로 안 되는 규칙도 있습니다. "100까지만 센다"가 그렇습니다. `fetch_add()`는 한계를 모릅니다. 이때 쓰는 것이 CAS입니다. **내가 읽은 값이 아직 그대로일 때만 새 값으로 바꾸고, 아니면 실패를 알리는** 연산입니다.

아래 함수는 첫 시도 중에 다른 쪽이 값을 1 올리게 해 둔 것입니다.

```cpp title="saturate.cpp"
#include <atomic>
#include <cstdint>
#include <cstdio>

std::atomic<std::uint32_t> level{5};
constexpr std::uint32_t kMax = 100;

void interrupt_once() {                           // another writer, once
    static bool fired = false;
    if (!fired) { fired = true; level.fetch_add(1, std::memory_order_relaxed); }
}
void add_one_up_to_max() {
    std::uint32_t old = level.load(std::memory_order_relaxed);
    std::uint32_t next;
    do {
        std::printf("saw %u\n", old);
        if (old >= kMax) return;                  // already at the limit
        next = old + 1;
        interrupt_once();
    } while (!level.compare_exchange_weak(old, next, std::memory_order_relaxed));
    std::printf("stored %u\n", next);
}
int main() { add_one_up_to_max(); }
```

```text
$ clang++ -std=c++17 -Wall -Wextra saturate.cpp -o saturate && ./saturate
saw 5
saw 6
stored 7
```

![main이 5를 읽고 6을 계산하는 사이 ISR이 값을 6으로 올린다. main의 CAS 5에서 6은 실패하고 old가 6으로 바뀐다. 7을 다시 계산해 CAS 6에서 7이 성공한다](/images/blog/embedded-cpp/diagrams/part4-03-cas-retry.svg)

`compare_exchange_weak()`는 실패하면 `old`에 지금 값을 넣어 줍니다. 그래서 반복문 안에서 다시 읽지 않고 계산부터 합니다. `weak`는 값이 같아도 실패할 수 있습니다. 앞에서 본 대로 `ldrex`와 `strex` 사이에 예외가 끼면 값이 그대로여도 저장이 실패하는데, `weak`는 다시 하지 않고 실패를 알릴 수 있습니다. 그래서 반복문에서 씁니다. 한 번만 시도할 때는 `compare_exchange_strong()`을 씁니다. CAS로 만드는 다른 모양은 [Modern Recipes 9-05](/blog/embedded/modern-recipes/part9-05-cas-patterns)에 있습니다.

### ABA Problem

CAS는 값이 같은지만 봅니다. 그 사이 A에서 B로 갔다가 A로 돌아왔어도 성공합니다. 횟수라면 문제가 없습니다. 값이 포인터라면 다릅니다. 같은 주소의 노드가 빠졌다가 다시 들어오면서 뒤에 연결된 노드가 바뀌었을 수 있습니다. 단일 코어 Cortex-M에서 이런 리스트를 나눠 써야 한다면 짧은 임계 구역이 단순하고 안전합니다. 자세한 과정과 대책은 [Part 4-04](/blog/embedded/embedded-cpp/part4-04-lock-free-container#lock-free-stack-treiber-stack과-free-list)에 있습니다.

## 값 두 개가 함께 맞아야 할 때

오류 코드와 주소를 함께 넘긴다면 변수마다 atomic으로 만들어도 부족합니다. 코드는 새 것, 주소는 옛 것을 읽을 수 있습니다. "다 썼다"를 알리는 깃발을 하나 둡니다.

```cpp title="mailbox.h"
#pragma once
#include <atomic>
#include <cstdint>

struct Fault { std::uint32_t code, address; };

class Mailbox {                                   // one writer, one reader, one message
public:
    bool put(const Fault& f) {
        if (full_.load(std::memory_order_acquire)) return false;   // not read yet
        slot_ = f;
        full_.store(true, std::memory_order_release);              // now it may be read
        return true;
    }
    bool take(Fault& out) {
        if (!full_.load(std::memory_order_acquire)) return false;  // nothing new
        out = slot_;
        full_.store(false, std::memory_order_release);             // now it may be written
        return true;
    }

private:
    Fault slot_{};
    std::atomic<bool> full_{false};
};
```

여기서 순서가 중요해집니다. `slot_`을 쓰는 일이 `full_`을 켜는 일보다 늦게 보이면 읽는 쪽이 덜 쓴 값을 가져갑니다. release와 acquire가 이를 막습니다. **release로 쓴 값을 acquire로 읽었다면, release 앞에서 쓴 것이 모두 보입니다.** C++ 표준은 이 관계를 synchronizes-with라고 부릅니다. 반대 방향도 필요합니다. 읽는 쪽이 다 읽은 뒤에 `full_`을 꺼야 쓰는 쪽이 덮어쓰지 않습니다.

스레드 두 개로 100만 건을 넘기며 두 값이 섞이는지 봅니다.

```cpp title="mailbox-check.cpp"
#include <cstdio>
#include <thread>
#include "mailbox.h"

int main() {
    static Mailbox box;
    constexpr std::uint32_t kCount = 1'000'000;
    std::thread writer([] {
        for (std::uint32_t n = 0; n < kCount; ++n)
            while (!box.put({n, ~n})) std::this_thread::yield();
    });
    std::uint32_t mixed = 0;
    for (std::uint32_t n = 0; n < kCount; ++n) {
        Fault f;
        while (!box.take(f)) std::this_thread::yield();
        mixed += f.code != n || f.address != ~n;
    }
    writer.join();
    std::printf("%u messages, %u mixed\n", kCount, mixed);
    return mixed != 0;
}
```

```text
$ clang++ -std=c++17 -O1 -g -pthread -fsanitize=thread mailbox-check.cpp -o mailbox-check && ./mailbox-check
1000000 messages, 0 mixed
```

네 군데를 모두 `relaxed`로 바꿔도 M2 Pro에서는 똑같이 0이 나왔습니다. 대신 ThreadSanitizer가 `take()`에서 데이터 레이스를 보고했습니다. 결과가 맞았다는 것만으로는 순서가 맞다고 할 수 없습니다. PC에서 통과한 것이 Cortex-M의 동작을 증명하지도 않습니다. 옮겨 오는 것은 C++ 규칙으로 필요한 순서가 무엇인가입니다.

이 우편함은 읽지 않은 것이 있으면 새 것을 거절합니다. 여러 건을 쌓아야 하면 [Part 4-04의 SPSC 큐](/blog/embedded/embedded-cpp/part4-04-lock-free-container#spsc-ring-buffer--가장-기본)로 넓힙니다. 늘 가장 최근 값만 필요하면 두 값을 임계 구역 안에서 읽고 씁니다.

## Memory Order

순서를 고르는 인자가 memory order입니다. 명령은 Cortex-M4, Arm GNU 14.2 `-Os`의 결과입니다. `dmb`는 앞뒤 메모리 접근의 순서를 지키는 명령입니다.

| 순서 | 뜻 | 쓰는 곳 | load | store |
| --- | --- | --- | --- | --- |
| `relaxed` | 이 변수만 쪼개지지 않음. 다른 변수와의 순서는 없음 | 횟수 | `ldr` | `str` |
| `acquire` / `release` | release 앞에서 쓴 것이 acquire 뒤에서 보임 | 자료를 넘기는 깃발 | `ldr`, `dmb` | `dmb`, `str` |
| `seq_cst` (기본값) | 위에 더해, `seq_cst` 연산끼리 모두가 동의하는 한 줄의 순서 | 변수 여럿의 순서를 따질 때 | `dmb`, `ldr`, `dmb` | `dmb`, `str`, `dmb` |

RMW에는 둘을 합친 `acq_rel`도 있습니다. 고르는 법은 단순합니다. 이 값을 보고 **다른 변수**를 읽거나 쓰나요? 아니면 `relaxed`, 그렇다면 `release`와 `acquire`를 짝으로 씁니다. 판단이 서지 않으면 기본값으로 둡니다.

`release`와 `acquire`로 모자라는 모양이 하나 있습니다. 양쪽이 **자기 깃발을 쓰고 나서 상대 깃발을 읽는** 경우입니다.

```cpp
// thread 1                       // thread 2
mine.store(1);                    yours.store(1);
if (yours.load() == 0) enter();   if (mine.load() == 0) enter();
```

"둘 중 하나는 상대의 1을 본다"고 기대하지만, store가 `release`이고 load가 `acquire`이면 둘 다 0을 읽을 수 있습니다. M2 Pro에서 30만 번씩 세 번 맞붙이니 8번, 25번, 0번 그랬습니다. 네 연산이 모두 `seq_cst`이면 C++ 규칙이 이 결과를 막습니다. 위 코드처럼 순서를 적지 않으면 `seq_cst`입니다.

기본값은 느릴 수는 있어도 더 약해서 생기는 버그는 없습니다. 더 자세한 비교는 [Performance Engineering 4-08](/blog/embedded/performance-engineering/part4-08-memory-ordering)에 있습니다.

## 자료 정합성 — Critical Section vs Lock-free

임계 구역은 여러 줄을 통째로 묶습니다. 앞의 "읽고 지우기"도 그대로 쓸 수 있습니다. `IrqOff`는 인터럽트 상태를 저장했다가 되돌리는 [Part 2-02의 클래스](/blog/embedded/embedded-cpp/part2-02-raii-patterns#인터럽트를-다시-켜-버리는-잠금)입니다.

```cpp
std::uint32_t read_then_clear() {
    IrqOff guard;                 // the interrupt waits until the return
    const std::uint32_t n = errors.load(std::memory_order_relaxed);
    errors.store(0, std::memory_order_relaxed);
    return n;
}
```

| 상황 | 쓸 것 | 통하지 않는 경우 |
| --- | --- | --- |
| ISR만 쓰고 `main`은 읽기만 함 | load와 store, 차이 구하기 | 쓰는 ISR이 둘이고 우선순위가 다름 |
| 둘 이상이 더하거나 비트를 바꿈 | `fetch_add()`, `fetch_or()`, `exchange()` | M0/M0+, 코어 사이에서 `ldrex`/`strex`가 통하지 않는 멀티코어 칩 |
| 한계나 조건이 있는 변경 | CAS 반복 | 위와 같음, 시도 횟수에 상한이 필요한 곳 |
| 값 여러 개를 한 번 넘김 | release/acquire 깃발 | 쓰는 쪽이나 읽는 쪽이 둘 이상 |
| 여러 변수를 함께 고침, M0/M0+의 RMW | 임계 구역 | NMI(Non-Maskable Interrupt), 다른 코어, DMA와 나누는 자료 |

임계 구역 안에서는 다른 인터럽트도 기다립니다. 복사 몇 줄 정도로 짧게 유지합니다.

### lock-free라는 말

atomic을 썼다고 lock-free인 것은 아닙니다. lock-free는 누가 도중에 멈춰도 다른 쪽이 나아갈 수 있다는 성질입니다. atomic 깃발로 만든 스핀락은 여기에 들지 않습니다. 잡은 쪽이 멈추면 나머지는 풀릴 때까지 돌기만 합니다. 또 lock-free여도 **내** 호출이 언제 끝나는지는 정해지지 않습니다. CAS 반복은 다른 쪽이 계속 이기면 계속 실패합니다. 단일 코어에서는 끼어든 ISR 수만큼만 다시 하니 드물지만, 응답 시간의 상한이 필요하면 그 횟수를 따져 봅니다.

## 자주 보는 함정

### 1. load와 store로 RMW 만들기

`x.store(x.load() + 1)`은 쓰는 곳이 둘이면 횟수를 잃습니다. `x = x + 1`도 `std::atomic`에서는 같은 뜻입니다. `x++`와 `x += 1`은 `fetch_add()`라 안전합니다.

### 2. 큰 타입을 atomic으로 감싸기

`std::atomic<Fault>`는 컴파일되지만 M4에서 한 번에 다룰 수 있는 크기는 4바이트까지입니다. `static_assert(std::atomic<T>::is_always_lock_free)`를 걸어 두면 컴파일할 때 알 수 있습니다. GCC는 M0+에서 load와 store만 쓰는 4바이트 변수에도 `false`라고 답하므로, 그 경우에는 링크로 확인합니다.

### 3. DMA나 장치 레지스터에 쓰기

atomic은 CPU가 실행하는 코드끼리의 약속입니다. DMA가 채우는 버퍼의 완료 시점과 캐시는 따로 관리합니다. 장치 레지스터는 `volatile`로 접근하고, 여러 곳에서 고치면 임계 구역으로 감쌉니다.

## 정리

횟수가 모자라거나 값이 섞여 보이면 이 순서로 봅니다.

1. 그 변수를 **쓰는** 곳을 모두 찾습니다. 읽고 지우는 `main`도 쓰는 곳입니다.
2. 하나로 줄일 수 있으면 줄입니다. 지우는 대신 차이를 구합니다.
3. 둘 이상이면 한 번의 RMW로 합칩니다. M0/M0+라면 임계 구역을 씁니다.
4. 값 두 개가 함께 맞아야 하면 깃발을 release와 acquire로 넘기거나 임계 구역으로 묶습니다.
5. PC에서 ThreadSanitizer를 돌립니다. 순서 실수는 찾지만, load와 store 사이에서 잃는 횟수는 찾지 못합니다.

## 1차 자료

- [C++ 초안, atomics.order](https://eel.is/c++draft/atomics.order) — acquire와 release의 뜻
- [C++ 초안, atomics.types.operations](https://eel.is/c++draft/atomics.types.operations) — `compare_exchange_weak()`가 값이 같아도 실패할 수 있다는 설명
- [C++ 초안, intro.progress](https://eel.is/c++draft/intro.progress) — lock-free 실행의 진행
- Arm, *Cortex-M4 Devices Generic User Guide* (DUI 0553B, ID012616) 2.2.7절 — 예외가 exclusive 표시를 지움. 멀티코어에서는 시스템이 코어별 표시를 따로 관리함

## 관련 항목

- [Part 4-04: Lock-free Container](/blog/embedded/embedded-cpp/part4-04-lock-free-container) — 여러 건을 쌓는 큐와, 인터럽트가 둘일 때 깨지는 이유
- [Modern Recipes 9-05: CAS 패턴](/blog/embedded/modern-recipes/part9-05-cas-patterns) — 경쟁이 심할 때 CAS를 쓰는 방법
- [Part 4-05: Type-safe Flags](/blog/embedded/embedded-cpp/part4-05-type-safe-flags) — 이벤트 비트를 ISR과 나눠 쓸 때

## 다음 글

[Part 4-04: Lock-free Container](/blog/embedded/embedded-cpp/part4-04-lock-free-container) — UART 인터럽트와 태스크가 나눠 쓰는 SPSC 큐를 만들고, 타이머 인터럽트가 하나 더 넣기 시작하면 무엇이 깨지는지 재현합니다.
