---
title: "Lock-free Container 구현 — SPSC Queue·Ring Buffer"
slug: "embedded/embedded-cpp/part4-04-lock-free-container"
date: 2026-05-01T09:32:00
description: "UART 인터럽트와 태스크 사이의 SPSC 큐에 타이머 인터럽트도 push하면 이벤트가 사라집니다. 실패를 재현하고, 큐를 나눌지 마스크로 막을지 MPMC로 바꿀지 고릅니다."
series: "Embedded C++ for Real Systems"
seriesOrder: 32
tags: [cpp, embedded, lock-free, queue, stack, ring-buffer, spsc, mpmc]
type: tech
topics: ["embedded"]
---

## 한 줄 요약

> **SPSC 큐는 push끼리, pop끼리 겹치지 않을 때만 맞습니다.** 넣는 인터럽트가 하나 늘면 큐를 하나 더 두거나 push 동안 인터럽트를 막습니다.

## 어떤 문제를 푸는가

UART 인터럽트 핸들러(ISR, Interrupt Service Routine)가 이벤트를 큐에 넣고 태스크가 꺼냅니다. 몇 달 동안 잘 돌았습니다. 어느 날 타이머 ISR도 같은 큐에 이벤트를 넣게 했더니 가끔 이벤트가 사라집니다. `push()`는 매번 `true`를 돌려줬고, 큐가 가득 차 버린 횟수도 0입니다.

이 글은 그 큐를 만들고, 무엇이 깨졌는지 재현한 뒤 고칠 방법을 고릅니다. atomic과 release/acquire가 처음이라면 [Part 4-03](/blog/embedded/embedded-cpp/part4-03-lock-free-basics)을 먼저 읽습니다.

## SPSC Ring Buffer — 가장 기본

SPSC(Single Producer, Single Consumer) 큐는 넣는 쪽 하나와 꺼내는 쪽 하나가 쓰는 큐입니다. 고정 배열을 원형으로 돌려 쓰며, `head`는 다음에 쓸 칸을, `tail`은 다음에 읽을 칸을 가리킵니다.

![여덟 칸 배열에서 tail은 2, head는 6이고 2~5번 칸에 이벤트가 있다. 생산자는 6번 칸에 쓴 다음 head를 7로 바꾸고, 소비자는 2번 칸을 읽은 다음 tail을 3으로 바꾼다](/images/blog/embedded-cpp/diagrams/part4-04-spsc-ring-buffer.svg)

`head`는 생산자만, `tail`은 소비자만 바꿉니다. 같은 변수를 둘이 바꾸지 않으므로 CAS(Compare-And-Swap, 값이 예상과 같을 때만 바꾸는 연산)가 필요 없습니다.

```cpp title="spsc.h"
#pragma once
#include <atomic>
#include <cstddef>

template <typename T, std::size_t N>
class SpscQueue {
    static_assert(N >= 2 && (N & (N - 1)) == 0, "N must be a power of two, at least 2");

public:
    static constexpr std::size_t capacity() { return N - 1; }

    bool push(const T& value) {                                   // one producer only
        const std::size_t head = head_.load(std::memory_order_relaxed);
        const std::size_t next = (head + 1) & (N - 1);
        if (next == tail_.load(std::memory_order_acquire)) return false;   // full
        slots_[head] = value;
        head_.store(next, std::memory_order_release);             // publish the slot
        return true;
    }

    bool pop(T& out) {                                            // one consumer only
        const std::size_t tail = tail_.load(std::memory_order_relaxed);
        if (tail == head_.load(std::memory_order_acquire)) return false;   // empty
        out = slots_[tail];
        tail_.store((tail + 1) & (N - 1), std::memory_order_release);      // give the slot back
        return true;
    }

private:
    T slots_[N]{};
    std::atomic<std::size_t> head_{0};                            // written by the producer
    std::atomic<std::size_t> tail_{0};                            // written by the consumer
};
```

- **용량은 N−1개입니다.** `head == tail`을 "비었다"로 쓰므로 한 칸을 비워 둡니다. `N`이 2의 거듭제곱이어야 `& (N - 1)`로 처음 칸에 돌아갑니다.
- **`false`는 가득 찼다는 뜻일 뿐입니다.** 버릴지, 셀지, 다시 넣을지는 부르는 쪽이 정합니다.
- **`T`의 복사가 ISR 안에서 실행됩니다.** 복사하면서 메모리를 할당하거나 기다리는 타입은 넣지 않습니다.
- **비우거나 없애는 함수는 없습니다.** 그런 일은 양쪽을 모두 멈춘 뒤에 합니다.

### 두 release/acquire 관계

이 큐가 맞으려면 순서 두 개가 지켜져야 합니다.

| 쓰는 쪽 | 읽는 쪽 | 막는 일 |
| --- | --- | --- |
| 생산자: 칸에 쓰고 `head`를 release로 저장 | 소비자: `head`를 acquire로 읽고 칸을 읽음 | 덜 쓴 이벤트를 읽는 일 |
| 소비자: 칸을 읽고 `tail`을 release로 저장 | 생산자: `tail`을 acquire로 읽고 칸에 씀 | 아직 읽는 중인 칸을 덮어쓰는 일 |

자기 index는 자기만 바꾸므로 `relaxed`로 읽어도 됩니다. 두 번째 줄은 빠뜨리기 쉽습니다. 정말 필요한지 스레드 두 개로 확인합니다.

```cpp title="spsc-check.cpp"
#include <cassert>
#include <cstdint>
#include <cstdio>
#include <thread>
#ifdef RELAXED
#include "spsc_relaxed.h"
#else
#include "spsc.h"
#endif

struct Event { std::uint32_t number, inverted; };
#ifdef BAD_CAPACITY
SpscQueue<Event, 100> wrong;
#endif

int main() {
    SpscQueue<int, 4> small;
    int value = 0;
    assert(!small.pop(value) && small.capacity() == 3);
    assert(small.push(1) && small.push(2) && small.push(3) && !small.push(4));
    assert(small.pop(value) && value == 1 && small.push(4));      // wraps around
    for (int expected = 2; expected <= 4; ++expected) assert(small.pop(value) && value == expected);
    assert(!small.pop(value));

    static SpscQueue<Event, 64> queue;
    constexpr std::uint32_t kCount = 10'000'000;
    std::thread producer([] {
        for (std::uint32_t n = 0; n < kCount; ++n)
            while (!queue.push({n, ~n})) {}
    });
    std::uint32_t wrong_events = 0;
    for (std::uint32_t n = 0; n < kCount; ++n) {
        Event e;
        while (!queue.pop(e)) {}
        wrong_events += e.number != n || e.inverted != ~n;
    }
    producer.join();
    std::printf("%u events, %u wrong\n", kCount, wrong_events);
    return wrong_events != 0;
}
```

아래 명령은 `tail`의 순서만 `relaxed`로 낮춘 판을 만들어 보통 빌드와 ThreadSanitizer(TSan, 데이터 레이스를 찾는 컴파일러 기능) 빌드로 돌립니다. `/tail_/`을 `/head_/`로 바꾸면 다른 쪽을 낮춥니다. `-DRELAXED`를 빼면 원래 `spsc.h`를 시험합니다. `-DBAD_CAPACITY`를 주면 100칸짜리 큐가 `static_assert`에 걸려 컴파일되지 않습니다.

```bash
sed '/tail_/s/memory_order_[a-z]*/memory_order_relaxed/' spsc.h > spsc_relaxed.h
clang++ -std=c++17 -O2 -pthread -DRELAXED spsc-check.cpp -o plain && ./plain
clang++ -std=c++17 -O1 -g -pthread -fsanitize=thread -DRELAXED spsc-check.cpp -o tsan && ./tsan
```

Apple M2 Pro에서 Apple clang 21로 돌린 결과입니다. 보통 빌드는 세 번씩 돌렸고, 틀린 개수는 실행마다 다릅니다.

| 큐 | 틀린 이벤트 (1,000만 개 중) | TSan |
| --- | --- | --- |
| `spsc.h` 그대로 | 0, 0, 0 | 경고 없음 |
| `head`만 relaxed | 6,838, 3,688, 6,957 | `pop()`에서 data race |
| `tail`만 relaxed | 0, 0, 0 | `push()`에서 data race |

마지막 줄이 중요합니다. 1,000만 개가 모두 맞았는데도 코드는 틀렸습니다. 값만 비교하는 시험은 통과해도 순서가 맞다는 증거가 못 되므로 TSan을 함께 돌립니다.

### 이 결과를 Cortex-M으로 옮길 수 있나

그대로는 못 옮깁니다. M2 Pro는 코어 둘이 동시에 도는 환경이고, Cortex-M의 ISR과 태스크는 한 코어에서 번갈아 돕니다. 옮겨 오는 것은 "C++ 규칙으로 위의 두 관계가 필요하다"는 결론뿐입니다.

Cortex-M4용으로 컴파일하면(Arm GNU 14.2, `-Os`) `push()`의 acquire와 release는 각각 `dmb ish`(앞뒤 메모리 접근의 순서를 지키는 명령) 하나가 됩니다. 모두 `relaxed`로 낮추면 `dmb`만 사라지고, 칸에 쓰는 명령은 여전히 `head` 저장보다 앞에 있었습니다. 그렇다고 `relaxed`로 두지는 않습니다. 순서가 맞은 것은 이 컴파일러가 이번에 그렇게 배치했기 때문이고, `relaxed`는 컴파일러가 둘을 바꿔도 된다는 뜻입니다.

같은 툴체인으로는 Cortex-M0+에서도 이 헤더가 도우미 함수 없이 링크됩니다. load와 store만 쓰기 때문입니다. Clang 23은 M0+에서 load와 store까지 함수 호출로 만들므로 따로 확인합니다. `fetch_add`나 CAS를 쓰면 `__atomic_fetch_add_4` 같은 함수를 찾다가 링크가 실패합니다.

## 인터럽트가 하나 더 push하면

다시 처음 문제입니다. UART ISR이 `push()`를 실행하는 도중에 우선순위가 더 높은 타이머 ISR이 끼어들었습니다. 한 코어에서 끼어든 ISR은 끝까지 실행된 뒤 돌아오므로, 그 자리에서 함수를 부른 것과 순서가 같습니다. 그래서 PC에서도 정확히 재현할 수 있습니다. 이벤트의 복사가 끝나는 순간 "인터럽트"를 부르는 타입을 만듭니다.

```cpp title="event.h"
#pragma once
#include <cstdio>

inline void (*interrupt)() = nullptr;             // set: runs once, right after a copy
struct Event {
    int id = 0;
    Event() = default;
    explicit Event(int n) : id(n) {}
    Event(const Event&) = default;
    Event& operator=(const Event& other) {
        id = other.id;
        if (auto handler = interrupt) { interrupt = nullptr; handler(); }
        return *this;
    }
};
template <typename Queue>
void drain(const char* name, Queue& queue) {
    std::printf("%s", name);
    for (Event e; queue.pop(e);) std::printf(" %d", e.id);
    std::printf("\n");
}
```

UART 이벤트는 101, 타이머 이벤트는 201~203입니다. 잘못된 구성 하나와 고친 구성 둘을 차례로 돌립니다.

```cpp title="nested.cpp"
#include "event.h"
#include "spsc.h"

SpscQueue<Event, 8> shared, uart_events, timer_events;
int refused = 0;                                  // pushes that returned false

template <typename Queue>
void timer_pushes(Queue& queue) {
    for (int id = 201; id <= 203; ++id) refused += !queue.push(Event(id));
}

int main() {
    interrupt = [] { timer_pushes(shared); };     // Bad: preempts a push into the same queue
    refused += !shared.push(Event(101));
    drain("shared: ", shared);

    interrupt = [] { timer_pushes(timer_events); };   // Good: one queue per producer
    refused += !uart_events.push(Event(101));
    drain("uart:   ", uart_events);
    drain("timer:  ", timer_events);

    refused += !shared.push(Event(101));          // Good: the second push starts after the first
    timer_pushes(shared);
    drain("in turn:", shared);

    std::printf("refused: %d\n", refused);
}
```

```text
$ clang++ -std=c++17 -Wall -Wextra nested.cpp -o nested && ./nested
shared:  201
uart:    101
timer:   201 202 203
in turn: 101 201 202 203
refused: 0
```

첫 줄에서 네 개를 넣었는데 하나만 나왔고, 거절된 push는 없습니다. 증상 그대로입니다.

![세 단계의 큐. UART가 0번 칸에 101을 쓰고 head는 아직 0이다. 타이머가 끼어들어 0~2번 칸에 201, 202, 203을 쓰고 head를 3으로 만든다. UART가 돌아와 head를 1로 저장해 201만 읽힌다](/images/blog/embedded-cpp/diagrams/part4-04-overlapping-push.svg)

UART ISR은 끼어들기 전에 읽은 `head`로 다음 값 1을 계산해 두었습니다. 돌아와서 그 값을 저장하니 타이머가 3까지 옮긴 `head`가 되돌아갔습니다. 끼어드는 시점이 칸에 쓰기 전이면 이번에는 101이 201을 덮고, 타이머 이벤트 셋이 모두 사라집니다. `head`가 atomic이어도 소용없습니다. 읽기와 저장이 각각 atomic일 뿐, 그 사이에 다른 push가 들어오지 못하게 하지는 않습니다.

스레드가 하나뿐이라 TSan은 이 프로그램에 아무 경고도 내지 않습니다. 두 ISR을 저마다 `push()`를 부르는 스레드 두 개로 바꾸면 `push()`에서 data race를 보고합니다. 다만 시험을 그렇게 짜려면 push하는 곳이 둘이라는 것을 이미 알아야 합니다. **그래서 먼저 "누가 이 함수를 부르는가"를 셉니다.**

### push가 정말 겹치는지 따지기

한 코어에서 규칙은 "ISR이 하나"가 아니라 "push가 겹치지 않음"입니다. Cortex-M은 처리 중인 예외와 우선순위가 같은 인터럽트로 선점하지 않습니다. 우선순위를 그룹과 하위로 나눠 쓴다면 그룹 우선순위만 봅니다(Cortex-M4 Devices Generic User Guide, DUI 0553B 2.3.5~2.3.6절). 그래서 한 코어에서 두 ISR의 그룹 우선순위가 같으면 한 큐에 넣어도 됩니다.

이 판단이 통하지 않는 경우도 있습니다.

- **태스크도 push한다.** 태스크는 언제든 ISR에게 끊기므로 겹칩니다.
- **코어가 둘 이상이다.** 우선순위가 같아도 두 코어에서 동시에 실행됩니다. 시간만 어긋나게 해도 부족합니다. 코어 A가 칸을 채운 뒤 코어 B가 다음 칸을 채우고 `head`를 저장했다고 합시다. B의 `head`를 읽은 소비자에게 A가 쓴 칸까지 다 보인다는 보장이 없습니다. push를 잠금으로 감싸 A와 B 사이의 순서도 맞추거나, 코어마다 큐를 둡니다.
- **나중에 누가 우선순위를 바꾼다.** 큐 옆에 이유를 적고, 초기화 코드에서 두 우선순위가 같은지 검사합니다.

### 고치는 방법 고르기

| 방법 | 맞는 경우 | 대가 |
| --- | --- | --- |
| 생산자마다 큐 하나 | 생산자 수가 정해져 있음 | RAM이 늘고, 큐 사이의 선후를 모름. 필요하면 이벤트에 시각을 넣음 |
| 두 ISR을 같은 그룹 우선순위로 | 한 코어, ISR만 push, 급한 정도가 비슷함 | 타이머가 UART ISR이 끝나길 기다림 |
| push 동안 인터럽트 막기 | 이벤트가 작고, 태스크도 push함 | 복사하는 동안 다른 인터럽트도 늦어짐 |
| RTOS 큐 | 여러 태스크가 넣거나 꺼내고, 기다려야 함 | 호출마다 커널 코드가 실행됨 |
| MPMC 큐 | 여러 코어의 스레드가 넣고 꺼냄 | CAS가 필요하고 RAM이 큼(아래). 멀티코어 MCU라면 코어 사이에서도 `ldrex`/`strex`가 통하는 메모리인지 칩 문서로 확인 |

생산자가 둘뿐이고 순서가 상관없다면 첫 번째부터 봅니다. 기존 큐를 그대로 쓰고 새로 따질 것이 적습니다. 태스크는 두 큐를 차례로 비웁니다.

인터럽트를 막는 방법은 [Part 2-02의 `IrqOff`](/blog/embedded/embedded-cpp/part2-02-raii-patterns#인터럽트를-다시-켜-버리는-잠금)로 씁니다. 이전 상태를 저장했다가 되돌리는 클래스입니다. 위 실행의 `in turn`처럼 한 push가 끝난 뒤 다음 push가 시작됩니다.

```cpp
bool post(const Event& e) {
    IrqOff guard;                 // every producer must go through post()
    return events.push(e);
}
```

`PRIMASK`는 NMI(Non-Maskable Interrupt)와 다른 코어를 막지 못합니다. 그쪽에서도 push한다면 이 방법은 틀립니다.

FreeRTOS의 `xQueueSendFromISR()`도 안에서 인터럽트를 막고 복사합니다(V11.2.0 `queue.c` 1199~1324행). 막는 범위는 `configMAX_SYSCALL_INTERRUPT_PRIORITY`까지이므로, 그보다 급한 ISR에서는 부를 수 없습니다.

## 임베디드 — ISR과 태스크 잇기

큐는 자료만 옮기고 태스크를 깨우지는 않습니다. FreeRTOS에서는 바이너리 세마포어를 함께 씁니다. 바이너리 세마포어는 토큰을 하나까지만 담습니다. 태스크가 깨기 전에 ISR이 세 번 실행되면 이벤트는 셋, 토큰은 하나입니다. 그래서 한 번 깨면 큐가 빌 때까지 꺼냅니다.

```cpp title="event_task.h"
#pragma once
#include "FreeRTOS.h"
#include "semphr.h"
#include "task.h"
#include "spsc.h"

struct Reading { TickType_t tick; int value; };
void handle(const Reading&);

inline SpscQueue<Reading, 16> readings;
inline SemaphoreHandle_t readings_ready;          // xSemaphoreCreateBinary() before the interrupt is on
inline volatile unsigned dropped = 0;             // written by the interrupt only

inline void on_reading_from_isr(const Reading& r) {
    if (!readings.push(r)) dropped = dropped + 1;
    BaseType_t woken = pdFALSE;
    xSemaphoreGiveFromISR(readings_ready, &woken);
    portYIELD_FROM_ISR(woken);
}

inline void reading_task(void*) {
    for (;;) {
        xSemaphoreTake(readings_ready, portMAX_DELAY);
        Reading r;
#ifdef POP_ONE                                    // Bad: three interrupts may leave one token
        if (readings.pop(r)) handle(r);
#else                                             // Good: empty the queue, then sleep
        while (readings.pop(r)) handle(r);
#endif
    }
}
```

하나만 꺼내면 어떻게 되는지 PC에서 봅니다. FreeRTOS V11.2.0의 POSIX 포트(리눅스와 macOS에서 도는 시뮬레이터)로 틱마다 이벤트 세 개씩, 모두 300개를 넣습니다.

이 포트는 보드와 다른 점이 있습니다. `portYIELD_FROM_ISR()`이 그 자리에서 태스크를 바꾸므로 첫 이벤트를 넣자마자 태스크가 돕니다. Cortex-M4 포트는 태스크를 바꾸는 예외인 PendSV를 예약만 하고, 실제 전환은 ISR이 끝난 뒤에 일어납니다. 그래서 시험 코드에서는 이 매크로를 비워, 전환을 틱 인터럽트가 끝날 때로 미룹니다.

```cpp title="FreeRTOSConfig.h"
#pragma once
#define configUSE_PREEMPTION 1
#define configUSE_IDLE_HOOK 0
#define configUSE_TICK_HOOK 1
#define configTICK_RATE_HZ 1000
#define configTICK_TYPE_WIDTH_IN_BITS TICK_TYPE_WIDTH_32_BITS
#define configMINIMAL_STACK_SIZE 4096
#define configTOTAL_HEAP_SIZE 1000000
#define configMAX_PRIORITIES 5
#define INCLUDE_vTaskDelay 1
```

```cpp title="wakeup.cpp"
#include <cstdio>
#include <cstdlib>
#include "FreeRTOS.h"
#include "task.h"
#ifndef SWITCH_NOW                                // switch when the interrupt ends, like PendSV
#undef portYIELD_FROM_ISR
#define portYIELD_FROM_ISR(woken) (void)(woken)
#endif
#include "event_task.h"

int sent = 0, handled = 0;
void handle(const Reading&) { ++handled; }

extern "C" void vApplicationTickHook() {          // runs inside the tick interrupt
    for (int i = 0; i < 3 && sent < 300; ++i)
        on_reading_from_isr({xTaskGetTickCountFromISR(), sent++});
}
void report(void*) {
    vTaskDelay(400);
    int left = 0;
    for (Reading r; readings.pop(r);) ++left;
    std::printf("sent %d, handled %d, dropped %u, left %d\n", sent, handled, dropped, left);
    std::fflush(stdout);
    std::_Exit(0);
}
int main() {
    readings_ready = xSemaphoreCreateBinary();
    xTaskCreate(reading_task, "read", 4096, nullptr, 3, nullptr);
    xTaskCreate(report, "report", 4096, nullptr, 4, nullptr);
    vTaskStartScheduler();
}
```

```bash
K=FreeRTOS-Kernel                                 # V11.2.0
P=$K/portable/ThirdParty/GCC/Posix
I="-I. -I$K/include -I$P -I$P/utils"
clang $I -c $K/{tasks,queue,list}.c $K/portable/MemMang/heap_4.c $P/port.c $P/utils/wait_for_event.c
clang++ -std=c++17 $I -DPOP_ONE wakeup.cpp *.o -pthread -o wakeup && ./wakeup
clang++ -std=c++17 $I wakeup.cpp *.o -pthread -o wakeup && ./wakeup
```

```text
sent 300, handled 100, dropped 186, left 14
sent 300, handled 300, dropped 0, left 0
```

세 번씩 돌려도 같았습니다. 첫 줄이 `-DPOP_ONE`입니다. 틱마다 셋이 들어오는데 토큰은 하나라 하나만 나갑니다. 큐가 곧 가득 차서 186개를 버렸고, 이벤트가 끊긴 뒤에는 깨울 토큰이 없어 14개가 남았습니다. 끝까지 비우는 쪽은 300개를 모두 처리했습니다.

`-DSWITCH_NOW`로 이 포트의 원래 매크로를 쓰면 하나만 꺼내도 세 번 모두 295개 이상을 처리해 버그가 덜 보입니다. 이 결과는 PC에서 순서를 흉내 낸 것입니다. Cortex-M4용으로는 `event_task.h`를 컴파일만 했고 보드에서 돌리지는 않았습니다.

- **세마포어는 "볼 것이 있을지도 모른다"는 신호입니다.** 큐를 이미 비운 뒤에 토큰이 남아 빈손으로 깰 수도 있습니다. 위 반복문은 그때 그냥 다시 잠듭니다.
- **세마포어를 만든 다음 인터럽트를 켭니다.** 순서가 바뀌면 첫 ISR이 없는 세마포어를 씁니다.
- **꺼내는 태스크도 하나여야 합니다.** 두 태스크가 `pop()`하면 `tail`에서 같은 일이 벌어집니다. 여럿이 꺼내야 하면 RTOS 큐를 씁니다.

## 여러 생산자·소비자용 자료구조

### Lock-free Stack (Treiber Stack)과 free list

Treiber stack은 맨 위 노드를 가리키는 `top` 하나를 CAS로 바꾸는 스택입니다. 메모리 풀의 빈칸 목록(free list)도 같은 모양입니다. 위험한 곳은 `pop()`입니다.

1. 스레드 1이 `top = A`와 `A.next = B`를 읽습니다.
2. 끼어든 스레드 2가 A와 B를 꺼내고, A만 다시 넣습니다.
3. 스레드 1이 돌아옵니다. `top`은 여전히 A라서 CAS가 성공하고, `top`은 이미 꺼낸 B가 됩니다.

값이 A에서 B를 거쳐 다시 A가 된 것을 알아채지 못하는 이 문제가 ABA입니다. 흔한 해법은 포인터 옆에 바뀔 때마다 늘어나는 번호(tag)를 붙여 함께 CAS하는 것입니다. 32비트 포인터와 32비트 번호를 묶으면 64비트 CAS가 필요한데, ARMv7-M에는 그 명령이 없습니다. Cortex-M에서는 포인터 대신 **풀의 칸 번호 16비트와 tag 16비트**를 32비트 하나에 묶습니다.

```cpp
struct Top {                      // fits one 32-bit compare-and-swap
    std::uint16_t index;          // slot number in the pool, not an address
    std::uint16_t tag;            // +1 on every change
};
```

tag도 65,536번 바뀌면 제자리로 돌아옵니다. 스레드 1이 멈춘 동안 정확히 그만큼 바뀌면 다시 속습니다. 또 tag는 꺼낸 칸을 다른 스레드가 아직 읽고 있는 문제까지 해결하지는 않습니다. 노드를 CAS로 넣는 코드는 [Modern Recipes 9-05](/blog/embedded/modern-recipes/part9-05-cas-patterns#lock-free-stack-push)에, ABA를 단계별로 재연한 코드는 [Modern Recipes 9-08](/blog/embedded/modern-recipes/part9-08-aba-problem)에, 풀에서 `head`만 atomic으로 바꿔서는 안 되는 이유는 [Part 3-03](/blog/embedded/embedded-cpp/part3-03-pool-allocator#atomic-head만으로-lock-free가-되지-않는-이유)에 있습니다. 단일 코어라면 짧은 임계 구역으로 감싼 보통 풀부터 씁니다.

### Boost.Lockfree

여러 스레드가 넣고 꺼내는 큐를 MPMC(Multi Producer, Multi Consumer) 큐라고 합니다. 스레드가 기다려도 된다면 용량을 정한 mutex 큐부터 씁니다. 잠금을 기다리는 시간이 크다는 측정이 나오면 lock-free 큐로 바꾸고, 그때도 직접 만들기보다 라이브러리를 봅니다. 고르는 순서는 [Modern Recipes 9-10](/blog/embedded/modern-recipes/part9-10-mpmc-queue#고르는-순서)에 있습니다. ISR은 mutex를 기다릴 수 없으므로 여기에 들지 않습니다.

Boost.Lockfree에서 용량을 고정하면 실행 중에 힙을 쓰지 않습니다.

```cpp title="boost-queues.cpp"
#include <cstdint>                                // 1.87.0 queue.hpp needs it on arm-none-eabi
#include <boost/lockfree/queue.hpp>
#include <boost/lockfree/spsc_queue.hpp>

boost::lockfree::spsc_queue<int, boost::lockfree::capacity<128>> one_producer;
boost::lockfree::queue<int, boost::lockfree::capacity<128>> many_producers;

bool put_one(int v) { return one_producer.push(v); }
bool put_many(int v) { return many_producers.bounded_push(v); }
bool get_many(int& v) { return many_producers.pop(v); }
```

Boost 1.87.0을 Cortex-M4용으로 컴파일하니(Arm GNU 14.2, `-Os`) 두 큐의 크기가 크게 달랐습니다.

| 큐 (`int` 128개) | RAM |
| --- | ---: |
| `spsc_queue` | 584바이트 |
| `queue` (MPMC) | 8,512바이트 |

`queue`는 노드 하나하나를 캐시 라인 크기로 정렬합니다(`queue.hpp`의 `BOOST_ALIGNMENT`). 이 타깃에서는 64바이트입니다. 멀티코어 서버에는 어울리지만 RAM이 64 KB인 MCU에는 큰 비용입니다. 함정이 셋 더 있습니다.

- **`push()`가 아니라 `bounded_push()`를 씁니다.** 용량을 고정하지 않은 큐에서 `push()`는 노드가 모자라면 메모리를 할당합니다.
- **TSan은 `queue` 안에서 data race를 보고합니다.** 생산자 둘과 소비자 둘로 40,000개를 옮긴 결과는 맞았지만 빈 노드 목록을 읽는 코드에서 경고가 났습니다. 관리자는 비슷한 보고(Boost 1.71)에 대해, 다른 스레드가 바꾸는 중인 노드를 읽을 수는 있지만 CAS로 확인해 잘못 읽은 값은 버린다고 설명했습니다([이슈 #78](https://github.com/boostorg/lockfree/issues/78)). 우리가 본 경고가 모두 이 경우인지는 확인하지 못했습니다. 자기 코드의 경고와 나눠서 봅니다.
- **`pop(v)`가 `false`를 돌려줘도 `v`는 바뀌었을 수 있습니다.** 위 설명처럼 버릴 값을 `v`에 먼저 복사하기 때문입니다(`queue.hpp`의 `pop()` 주석). 반환값을 확인하고, 성공했을 때만 `v`를 씁니다.

`boost::lockfree::stack`도 같은 방식으로 용량을 고정합니다.

### moodycamel::ConcurrentQueue

이 큐는 `enqueue()`가 자리가 모자라면 할당합니다. 실행 중 할당을 피하려면 시작할 때 생산자별 토큰을 만들고 `try_enqueue()`만 씁니다.

```cpp
moodycamel::ConcurrentQueue<int> queue(128, 2, 0);   // room for 128, 2 tokens, no implicit producers
moodycamel::ProducerToken uart(queue), timer(queue);

bool stored = queue.try_enqueue(uart, 42);           // false when there is no room
int value;
bool found = queue.try_dequeue(value);
```

1.0.4로 할당 횟수를 세어 보니 준비하면서 5번, 그 뒤 가득 찰 때까지는 0번이었습니다. 준비할 때는 힙을 쓰므로 힙이 아예 없는 펌웨어라면 할당 함수를 바꿔야 합니다. 서로 다른 생산자가 넣은 값 사이의 순서는 보장하지 않습니다. 이 약속과 MPMC 큐의 내부는 [Modern Recipes 9-10](/blog/embedded/modern-recipes/part9-10-mpmc-queue#라이브러리를-쓸-때-확인할-것)에서 다룹니다.

## 자주 보는 함정

### 1. 가득 찼을 때 생산자가 오래된 것을 버리기

"새 이벤트가 더 중요하니 가장 오래된 것을 버리자"며 ISR에서 `pop()`을 부르기 쉽습니다. 그러면 생산자가 두 번째 소비자가 됩니다. 태스크가 1번 이벤트를 꺼내는 도중에 ISR이 4와 5를 넣는 상황입니다.

```cpp title="oldest.cpp"
#include "event.h"
#include "spsc.h"

SpscQueue<Event, 4> queue;                        // holds 3

void push_newest(int id) {                        // Bad: pop() makes the producer a second consumer
    Event oldest;
    while (!queue.push(Event(id))) queue.pop(oldest);
}

int main() {
    for (int id = 1; id <= 3; ++id) push_newest(id);
    interrupt = [] { push_newest(4); push_newest(5); };   // arrives while pop() copies event 1
    Event e;
    queue.pop(e);
    std::printf("popped: %d\n", e.id);
    drain("left:  ", queue);
}
```

```text
$ clang++ -std=c++17 -Wall -Wextra oldest.cpp -o oldest && ./oldest
popped: 1
left:  
```

3, 4, 5가 남아야 하는데 큐가 비어 보입니다. ISR이 옮긴 `tail`을 태스크가 옛 값으로 되돌려, 하필 `head`와 같아졌습니다. 이 큐에서는 새 이벤트를 버리고 횟수를 셉니다. 꼭 최신 값이 필요하면 꺼내는 쪽이 큐를 비우면서 마지막 것만 씁니다.

### 2. 단일 코어에 `alignas(64)` 붙이기

인터넷의 SPSC 예제는 `head_`와 `tail_`에 `alignas(64)`를 붙이곤 합니다. 두 코어가 같은 캐시 라인의 변수를 번갈아 바꿀 때 느려지는 현상(false sharing)을 줄이려는 것입니다. 코어가 하나면 다툴 상대가 없습니다. Cortex-M4에서 `std::uint32_t` 네 칸짜리 큐는 24바이트인데, 두 index를 64바이트로 정렬하면 192바이트가 됩니다. 멀티코어라면 [Modern Recipes 9-09](/blog/embedded/modern-recipes/part9-09-false-sharing#몇-바이트를-띄우나)에서 간격을 정합니다.

### 3. ISR에서 끝없이 재시도하기

`while (!queue.push(e)) {}`를 ISR에 쓰면 멈춥니다. 자리를 비워 줄 태스크는 ISR이 끝나야 실행됩니다. CAS 반복문도 다른 쪽이 계속 이기면 몇 번 만에 끝날지 정해져 있지 않습니다. 응답 시간에 상한이 있는 곳에서는 재시도 횟수를 제한하고 실패를 셉니다.

## 정리

이벤트가 사라지는데 버린 횟수가 0이라면 이 순서로 봅니다.

1. `push()`를 부르는 곳을 모두 찾습니다. 태스크, ISR, 다른 코어를 구분합니다. `pop()`도 똑같이 찾습니다.
2. 서로 겹칠 수 있는지 따집니다. 한 코어에서 그룹 우선순위가 같은 ISR끼리는 겹치지 않습니다.
3. 겹치면 생산자마다 큐를 나눕니다. 어렵다면 push를 인터럽트 차단으로 감싸거나 RTOS 큐로 바꿉니다.
4. 겹치지 않는데도 값이 틀리면 release/acquire 두 쌍을 확인하고 PC에서 TSan을 돌립니다.
5. 이벤트가 늦게 처리될 뿐이라면 태스크가 한 번 깰 때 큐를 끝까지 비우는지 봅니다.

## 1차 자료

- [C++ 초안, atomics.order](https://eel.is/c++draft/atomics.order) — release와 acquire가 만드는 순서
- Arm, *Cortex-M4 Devices Generic User Guide* (DUI 0553B, ID012616) 2.3.5~2.3.6절 — 같은 우선순위의 예외와 그룹 우선순위
- [FreeRTOS-Kernel V11.2.0](https://github.com/FreeRTOS/FreeRTOS-Kernel/tree/V11.2.0) — `queue.c`의 `xQueueGenericSendFromISR()`, `xQueueGiveFromISR()`
- [Boost.Lockfree 1.87.0](https://www.boost.org/doc/libs/1_87_0/doc/html/lockfree.html) — 용량 고정과 `bounded_push()`
- [Boost.Lockfree 이슈 #78](https://github.com/boostorg/lockfree/issues/78) — TSan 보고에 대한 관리자의 설명
- [moodycamel::ConcurrentQueue v1.0.4](https://github.com/cameron314/concurrentqueue/tree/v1.0.4) — 토큰과 `try_enqueue()`

## 관련 항목

- [Part 4-03: Lock-free 기초](/blog/embedded/embedded-cpp/part4-03-lock-free-basics) — 큐까지 필요 없는 카운터와 플래그
- [Part 3-03: Pool Allocator](/blog/embedded/embedded-cpp/part3-03-pool-allocator) — 큰 이벤트는 풀에 두고 큐에는 포인터만 넣을 때
- [Modern Recipes 9-01: Lock-free Ring](/blog/embedded/modern-recipes/part9-01-lock-free-ring) — 같은 큐를 C로 쓰고 바이트 여러 개를 한 번에 넣을 때

## 다음 글

[Part 4-05: Type-safe Flags](/blog/embedded/embedded-cpp/part4-05-type-safe-flags) — UART의 플래그를 DMA 설정에 섞어도 C 매크로는 그대로 컴파일됩니다. 플래그의 종류를 타입으로 나눠 컴파일 오류로 바꾸고, 타입으로도 못 막는 실수를 가려냅니다.
