---
title: "C++20 coroutine으로 드라이버의 상태 머신을 바꿀 수 있을까 — 비용과 수명"
slug: "embedded/embedded-cpp/part5-05-coroutine-driver"
date: 2026-12-31T15:00:00
description: "센서를 읽는 비동기 드라이버를 상태 머신과 C++20 coroutine으로 각각 만들어 비교합니다. heap 없이 frame을 두는 법, Cortex-M4에서 늘어나는 크기, 인자의 수명 때문에 이미 사라진 값을 읽는 실수를 확인합니다."
series: "Embedded C++ for Real Systems"
seriesOrder: 41
tags: [cpp, embedded, coroutine, state-machine, async]
draft: true
type: tech
topics: ["embedded"]
---

## 한 줄 요약

> **순서대로 기다리는 드라이버라면 바꿀 수 있습니다.** 흐름은 한눈에 읽히지만 이 글의 예에서 flash는 209바이트에서 433바이트로, RAM은 24바이트에서 81바이트로 늘었습니다. 대신 frame의 자리와 인자의 수명을 직접 챙겨야 합니다.

## 어떤 문제를 푸는가

I2C 온습도 센서를 읽습니다. 측정 명령을 보내고, 10 ms 기다렸다가, 2바이트를 읽습니다. 센서가 답하지 않으면(NACK) 세 번까지 처음부터 다시 합니다. 끝날 때까지 CPU를 붙잡지 않으려고 각 단계의 끝은 인터럽트로 받습니다.

말로는 두 줄인데, 코드에서는 상태 다섯 개와 `switch`가 됩니다. "10 ms 뒤에 읽는다"를 찾으려면 상태 사이를 눈으로 따라가야 합니다. C++20 coroutine을 쓰면 위의 두 줄을 그대로 적을 수 있다고 합니다. 정말 그런지, 무엇을 더 내는지 봅니다.

사용자의 버튼처럼 **어떤 이벤트가 올지 모르는** 상태 머신은 [4-06](/blog/embedded/embedded-cpp/part4-06-state-machine)에서 다뤘습니다. 여기서는 다음에 올 일이 정해져 있는 경우입니다.

실행은 PC에서 가짜 버스로 했고, 크기만 Cortex-M4용으로 빌드해 쟀습니다. 실제 센서와 인터럽트는 쓰지 않았습니다.

## 상태 머신으로

인터럽트는 결과만 적고, main 루프가 `sensor_poll()`로 다음 단계를 진행합니다. 두 방법 모두 이 구조입니다.

```cpp
void sensor_poll() {
    if (!ready) return;
    ready = false;
    switch (state) {
        case State::Commanding:
            if (!ready_ok) { failed(); break; }
            timer_start(10);
            state = State::Converting;
            break;
        case State::Converting:
            bus_read(config.addr, raw, 2);
            state = State::Reading;
            break;
        case State::Reading:
            if (!ready_ok) { failed(); break; }
            result = raw[0] << 8 | raw[1];
            state = State::Done;
            break;
        case State::Idle:
        case State::Done:
            break;
    }
}
```

재시도 횟수 `tries_left`, 버퍼 `raw`, 설정 `config`는 함수가 끝나도 남아야 하므로 모두 전역에 있습니다. 재시도는 `failed()`가 맡아 처음 상태로 돌립니다.

## coroutine으로

coroutine은 중간에 멈췄다가 이어서 도는 함수입니다. `co_await event`에서 부른 쪽으로 돌아가고, 나중에 누가 `resume()`을 부르면 그다음 줄부터 이어집니다.

```cpp
Task measure(Config cfg) {              // a copy lives in the frame
    uint8_t raw[2];
    for (int left = cfg.tries; left > 0; left--) {
        bus_write(cfg.addr, kCommand, 1);
        if (!co_await event) continue;
        timer_start(10);
        co_await event;
        bus_read(cfg.addr, raw, 2);
        if (co_await event) co_return raw[0] << 8 | raw[1];
    }
    co_return -1;
}
```

재시도는 그냥 `for`이고 상태 이름이 없습니다. `left`와 `raw`도 지역 변수입니다. 멈춰 있는 동안 필요한 값은 컴파일러가 **frame**이라는 메모리에 옮겨 둡니다. 상태 번호도 그 안에 숨어 있습니다. 상태 머신이 없어진 것이 아니라 컴파일러가 대신 만든 것입니다.

같은 가짜 버스에 붙이면 두 프로그램의 출력이 똑같습니다.

```text
clean    : [40] cmd wait read -> 6699
one nack : [40] cmd(nack) [40] cmd wait read -> 6699
dead     : [40] cmd(nack) [40] cmd(nack) [40] cmd(nack) -> -1
```

`[40]`은 센서의 주소이고 6699는 가짜 센서가 준 `0x1A2B`입니다.

### 인터럽트가 직접 깨우지 않습니다

`co_await event`가 무엇을 하는지는 `Event`가 정합니다.

```cpp
struct Event {
    volatile bool ready = false, ok = false;
    std::coroutine_handle<> waiter{};

    void signal(bool result) { ok = result; ready = true; }   // interrupt
    void poll() {                                             // main loop
        if (!ready || !waiter) return;
        auto h = waiter;
        waiter = {};
        h.resume();
    }
    bool await_ready() const { return ready; }
    void await_suspend(std::coroutine_handle<> h) { waiter = h; }
    bool await_resume() { ready = false; return ok; }
};
```

`signal()`에서 바로 `resume()`을 부르면 더 빨라 보입니다. 그러면 `co_await` 뒤의 코드가 **전부 인터럽트 handler 안에서** 돕니다. 다음 `co_await`까지 계산이 길면 그동안 다른 인터럽트가 기다립니다. 소스에는 그런 표시가 없어 알아채기 어렵습니다. 그래서 인터럽트는 깃발만 세우고 main 루프가 이어 줍니다.

`await_ready()`는 멈추기 전에 이미 끝났는지 봅니다. `bus_write()`가 돌아오기 전에 인터럽트가 먼저 와도 신호를 놓치지 않습니다.

## frame을 둘 자리

따로 정하지 않으면 frame은 보통 `operator new`로 heap에서 얻습니다. `promise_type`에 전용 `operator new`를 두면 그 자리를 바꿀 수 있습니다. 여기서는 고정된 한 칸입니다.

```cpp
        static void* operator new(std::size_t n) noexcept {
            frame_bytes = n;
            if (used || n > kFrame) return nullptr;
            used = true;
            return frame;
        }
        static void operator delete(void*) noexcept { used = false; }
        static Task get_return_object_on_allocation_failure() { return {}; }
```

마지막 함수가 있으면 `operator new`가 `nullptr`을 돌려줄 때 본문을 시작하지 않고 빈 `Task`가 나옵니다. 부른 쪽은 빈 것인지 확인하고 멈춥니다. `kFrame`을 32로 줄여 실행하면 첫 측정에서 바로 멈췄습니다.

frame의 크기는 `constexpr`로 물어볼 수 없습니다. 실행 중에 `operator new`가 받은 값이 답입니다. PC의 Apple clang 21과 Cortex-M4용 GCC 14.2.1 모두 40바이트를 요구했습니다(ARM 쪽은 역어셈블리의 상수로 확인). 지역 변수를 하나 더하거나 컴파일러를 바꾸면 달라지므로, 여유를 두고 넘치면 멈추게 합니다.

## 얼마나 더 드나

`-Os`, Cortex-M4, 예외와 RTTI를 끄고 드라이버 파일만 비교했습니다. 버스와 타이머 함수는 들어 있지 않습니다.

| | flash | RAM |
|---|---:|---:|
| 상태 머신 | 209바이트 | 24바이트 |
| coroutine | 433바이트 | 81바이트 |
| 차이 | +224바이트 | +57바이트 |

RAM 81바이트 가운데 64바이트는 frame 자리이고, 4바이트는 크기를 보려고 둔 `frame_bytes`입니다. `-O2`에서는 flash가 253바이트와 445바이트였습니다.

단계가 셋뿐인 작은 드라이버라 coroutine에 불리한 비교입니다. 단계가 늘면 차이가 좁혀지는지는 재지 않았습니다. 자기 드라이버로 재야 할 값입니다. 멈추고 잇는 데 걸리는 시간도 재지 않았습니다.

## 인자를 참조로 받으면 사라진 값을 읽습니다

평범한 함수라면 `const Config&`가 더 나아 보입니다. coroutine에서는 다릅니다.

```cpp
Task measure(const Config& cfg);        // Bad

sensor_start(Config{0x40, 3});          // the temporary dies at this ;
```

frame에는 `Config`가 아니라 **참조**가 저장됩니다. `sensor_start()`가 끝나면 임시 객체는 사라지고, 재시도할 때 `cfg.addr`를 다시 읽으면 남의 stack을 읽습니다. `-DBY_REFERENCE`와 AddressSanitizer로 확인했습니다.

```text
==91284==ERROR: AddressSanitizer: stack-use-after-scope on address 0x00016d812000 ...
READ of size 1 at 0x00016d812000 thread T0
    #0 0x0001025ed2ec in (anonymous namespace)::measure(Config const&) (.resume) coro.cpp:22
```

`.resume`은 다시 이어진 뒤에 터졌다는 표시입니다. 첫 `co_await` 전까지는 멀쩡해서, 값 하나만 처음에 쓰는 코드는 우연히 돌아갑니다. **coroutine의 인자는 값으로 받습니다.** `string_view`, `span`, 포인터도 가리키는 대상은 복사하지 않으므로 같은 문제가 있습니다.

반대 방향의 실수도 있습니다. `raw`는 frame 안에 있습니다. DMA가 `raw`에 쓰는 도중 `destroy()`로 frame을 지우면, DMA는 이미 다른 용도로 쓰는 메모리에 씁니다. 지우기 전에 전송부터 멈춥니다. 상태 머신에서는 `raw`가 전역이라 이런 일이 드러나지 않았습니다. 누가 언제 지울지는 [RTOS 4-13](/blog/embedded/rtos/practical-internals/part4-13-cpp-in-rtos)에서 더 다룹니다.

## 그래서 바꿀까

| 상황 | 고를 것 |
|---|---|
| 보내고, 기다리고, 읽는 순서가 정해져 있고 재시도나 반복이 있음 | coroutine이 읽기 쉬움 |
| 어느 상태에서나 정지, 취소 같은 이벤트가 옴 | 상태 머신. 빠진 전이를 찾기 쉬움 |
| flash가 수십 KB 이하로 빠듯함 | 두 가지를 모두 빌드해 크기를 비교 |
| 팀에 coroutine을 아는 사람이 없음 | 상태 머신. `Task`와 `Event`도 관리할 코드 |
| RTOS task를 하나 더 둘 RAM이 있음 | task에서 기다리는 평범한 함수 |

처음 도입한다면 `Task`와 `Event`를 한 파일에 두고 드라이버 하나만 바꿔 봅니다. 확인할 것은 세 가지입니다. 인자를 값으로 받는지, frame이 모자랄 때 멈추는지, `resume()`을 부르는 곳이 main 루프 하나뿐인지입니다.

## 직접 돌려 보기

PC에서는 Apple clang 21, 크기는 Arm GNU Toolchain 14.2.Rel1로 쟀습니다. Homebrew의 `arm-none-eabi-gcc`에는 `<coroutine>`이 없어 빌드되지 않습니다.

```bash
C="clang++ -std=c++20 -O1 -g -Wall -Wextra -fno-exceptions -fno-rtti -fsanitize=address,undefined"
sh -c "$C fsm.cpp main.cpp -o fsm" && ./fsm
sh -c "$C -DFRAME coro.cpp main.cpp -o coro" && ./coro
sh -c "$C -DBY_REFERENCE coro.cpp main.cpp -o ref" && ./ref     # stops with a report

A="arm-none-eabi-g++ -std=c++20 -mcpu=cortex-m4 -mthumb -Os -fno-exceptions -fno-rtti"
sh -c "$A -c fsm.cpp" && sh -c "$A -c coro.cpp" && arm-none-eabi-size fsm.o coro.o
```

<details>
<summary>파일 다섯 개 전체</summary>

```cpp title="sensor.hpp"
#pragma once
#include <cstdint>

// Bus and timer: start one operation, later its interrupt calls on_event().
void bus_write(uint8_t addr, const uint8_t* data, int n);
void bus_read(uint8_t addr, uint8_t* data, int n);
void timer_start(uint32_t ms);
void on_event(bool ok);                 // called by the interrupt handlers

struct Config { uint8_t addr; int tries; };

// One measurement: command, wait 10 ms, read two bytes; retry on NACK.
void sensor_start(const Config& cfg);
void sensor_poll();                     // called by the main loop
bool sensor_done();
int  sensor_result();                   // -1: gave up
```

```cpp title="fsm.cpp"
#include "sensor.hpp"

namespace {
enum class State : uint8_t { Idle, Commanding, Converting, Reading, Done };
const uint8_t kCommand[1] = {0xE3};

State state = State::Idle;
Config config;
int tries_left, result;
uint8_t raw[2];
volatile bool ready, ready_ok;

void command() {
    bus_write(config.addr, kCommand, 1);
    state = State::Commanding;
}
void failed() {
    if (--tries_left > 0) { command(); return; }
    result = -1;
    state = State::Done;
}
}

void on_event(bool ok) { ready_ok = ok; ready = true; }

void sensor_start(const Config& cfg) {
    config = cfg;
    tries_left = cfg.tries;
    ready = false;
    command();
}

void sensor_poll() {
    if (!ready) return;
    ready = false;
    switch (state) {
        case State::Commanding:
            if (!ready_ok) { failed(); break; }
            timer_start(10);
            state = State::Converting;
            break;
        case State::Converting:
            bus_read(config.addr, raw, 2);
            state = State::Reading;
            break;
        case State::Reading:
            if (!ready_ok) { failed(); break; }
            result = raw[0] << 8 | raw[1];
            state = State::Done;
            break;
        case State::Idle:
        case State::Done:
            break;
    }
}

bool sensor_done() { return state == State::Done; }
int sensor_result() { return result; }
```

```cpp title="coro.hpp"
#pragma once
#include <coroutine>
#include <cstddef>
#include <cstdint>

extern std::size_t frame_bytes;         // what the compiler asked for

// A task with one static frame: no heap, one measurement at a time.
struct Task {
    struct promise_type {
        static constexpr std::size_t kFrame = 64;
        alignas(8) static inline std::byte frame[kFrame];
        static inline bool used = false;

        static void* operator new(std::size_t n) noexcept {
            frame_bytes = n;
            if (used || n > kFrame) return nullptr;
            used = true;
            return frame;
        }
        static void operator delete(void*) noexcept { used = false; }
        static Task get_return_object_on_allocation_failure() { return {}; }

        int result = -1;
        Task get_return_object() { return {Handle::from_promise(*this)}; }
        std::suspend_never initial_suspend() noexcept { return {}; }
        std::suspend_always final_suspend() noexcept { return {}; }
        void return_value(int v) { result = v; }
        void unhandled_exception() noexcept { __builtin_trap(); }
    };
    using Handle = std::coroutine_handle<promise_type>;
    Handle handle{};
};

// co_await event: sleep until on_event(), wake in the main loop.
struct Event {
    volatile bool ready = false, ok = false;
    std::coroutine_handle<> waiter{};

    void signal(bool result) { ok = result; ready = true; }   // interrupt
    void poll() {                                             // main loop
        if (!ready || !waiter) return;
        auto h = waiter;
        waiter = {};
        h.resume();
    }
    bool await_ready() const { return ready; }
    void await_suspend(std::coroutine_handle<> h) { waiter = h; }
    bool await_resume() { ready = false; return ok; }
};
```

```cpp title="coro.cpp"
#include "coro.hpp"
#include "sensor.hpp"

std::size_t frame_bytes;

namespace {
const uint8_t kCommand[1] = {0xE3};
Event event;
Task task;

#ifdef BY_REFERENCE                     // Bad: the caller's object is gone
Task measure(const Config& cfg) {
#else
Task measure(Config cfg) {              // a copy lives in the frame
#endif
    uint8_t raw[2];
    for (int left = cfg.tries; left > 0; left--) {
        bus_write(cfg.addr, kCommand, 1);
        if (!co_await event) continue;
        timer_start(10);
        co_await event;
        bus_read(cfg.addr, raw, 2);
        if (co_await event) co_return raw[0] << 8 | raw[1];
    }
    co_return -1;
}
}

void on_event(bool ok) { event.signal(ok); }

void sensor_start(const Config& cfg) {
    if (task.handle) task.handle.destroy();
    event = {};
    task = measure(cfg);
    if (!task.handle) __builtin_trap();     // frame too small
}

void sensor_poll() { event.poll(); }
bool sensor_done() { return task.handle.done(); }
int sensor_result() { return task.handle.promise().result; }
```

```cpp title="main.cpp"
// A fake bus: every operation "interrupts" once, some with a NACK.
#include <cstdio>
#include "sensor.hpp"

static bool pending, pending_ok;
static int nacks;                       // how many transfers will fail

static void later(const char* what, bool ok) {
    printf(" %s%s", what, ok ? "" : "(nack)");
    pending = true;
    pending_ok = ok;
}
void bus_write(uint8_t addr, const uint8_t*, int) {
    printf(" [%02x]", addr);
    later("cmd", nacks-- <= 0);
}
void bus_read(uint8_t, uint8_t* data, int) {
    data[0] = 0x1A;
    data[1] = 0x2B;
    later("read", nacks-- <= 0);
}
void timer_start(uint32_t) { later("wait", true); }

static void measure(const char* name, int fail) {
    nacks = fail;
    printf("%-9s:", name);
    sensor_start(Config{0x40, 3});
    for (int i = 0; i < 100 && !sensor_done(); i++) {
        if (pending) { pending = false; on_event(pending_ok); }
        sensor_poll();
    }
    printf(" -> %d\n", sensor_result());
}

#ifdef FRAME
#include <cstddef>
extern std::size_t frame_bytes;
#endif

int main() {
    measure("clean", 0);
    measure("one nack", 1);
    measure("dead", 99);
#ifdef FRAME
    printf("frame %u bytes\n", (unsigned)frame_bytes);
#endif
}
```

</details>

## 정리

- coroutine은 상태 머신을 컴파일러가 만들게 하는 방법입니다. 순서가 정해진 비동기 작업에 어울립니다.
- 전용 `operator new`로 frame을 고정된 자리에 두고, 모자라면 멈춥니다.
- 인터럽트는 신호만 남기고 `resume()`은 main 루프가 부릅니다.
- 인자는 값으로 받습니다. 참조는 첫 `co_await` 뒤에 이미 사라졌을 수 있습니다.

## 참고 자료

- C++20 초안 N4861: [dcl.fct.def.coroutine](https://timsong-cpp.github.io/cppwp/n4861/dcl.fct.def.coroutine) — frame 할당, `get_return_object_on_allocation_failure`, 인자의 복사
- [expr.await](https://timsong-cpp.github.io/cppwp/n4861/expr.await) — `await_ready`, `await_suspend`, `await_resume`이 불리는 순서

## 관련 항목

- [4-06: 상태 머신](/blog/embedded/embedded-cpp/part4-06-state-machine) — 빠진 전이를 빌드에서 찾는 법
- [4-07: 컴파일 시점 상태 머신](/blog/embedded/embedded-cpp/part4-07-compile-time-fsm) — 표를 검사하는 방법
- [5-03: 주변장치 추상화](/blog/embedded/embedded-cpp/part5-03-peripheral-abstraction) — 비동기 송신과 버퍼의 수명
- [RTOS 4-13: RTOS에서 C++ 쓰기](/blog/embedded/rtos/practical-internals/part4-13-cpp-in-rtos) — frame을 지우기 전에 확인할 것
