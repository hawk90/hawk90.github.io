---
title: "밀리초를 넘겼는데 열 배 오래 기다릴 때 — RTOS tick을 std::chrono 타입으로"
slug: "embedded/embedded-cpp/part5-06-chrono-rtos-tick"
date: 2026-12-31T16:00:00
description: "vTaskDelay(50)이 500 ms를 기다리는 까닭은 인자가 밀리초가 아니라 tick이기 때문입니다. std::chrono로 단위를 타입에 넣어 빌드에서 막고, 반올림 방향과 tick이 0으로 돌아갈 때의 비교, Cortex-M4 코드 크기를 확인합니다."
series: "Embedded C++ for Real Systems"
seriesOrder: 42
tags: [cpp, embedded, chrono, rtos, freertos, tick]
draft: true
type: tech
topics: ["embedded"]
---

## 한 줄 요약

> **tick을 `uint32_t`가 아니라 `std::chrono::duration`으로 받으면 밀리초를 잘못 넘긴 코드는 빌드되지 않습니다.** 상수라면 기계어는 그대로입니다. 다만 올림할지 버림할지, tick이 한 바퀴 돌 때 어떻게 비교할지는 타입이 대신 정해 주지 않습니다.

## 어떤 문제를 푸는가

LCD를 초기화할 때 50 ms를 기다리는 코드가 있습니다.

```cpp
vTaskDelay(50);
```

개발 보드에서는 잘 돌았습니다. 전류를 줄이려고 RTOS의 tick을 1 ms에서 10 ms로 바꾸자 화면이 0.5초 뒤에야 켜집니다. `vTaskDelay()`의 인자는 밀리초가 아니라 **tick 수**였습니다. 1 ms tick에서는 두 숫자가 우연히 같았을 뿐입니다.

FreeRTOS에는 `pdMS_TO_TICKS(50)`이라는 매크로가 있습니다. 쓰면 맞지만, 잊어도 컴파일러는 아무 말을 하지 않습니다. 둘 다 정수이기 때문입니다. [4-05](/blog/embedded/embedded-cpp/part4-05-type-safe-flags)에서 플래그마다 타입을 나눈 것처럼, 시간에도 단위를 타입으로 붙여 봅니다.

FreeRTOS V11.2.0의 이름과 매크로를 그대로 쓰되, 커널은 PC에서 가짜로 만들었습니다. tick은 10 ms이고 시험 코드가 직접 올립니다. 실제 커널과 보드에서는 돌리지 않았습니다.

## tick을 타입으로 만들기

`std::chrono::duration`은 숫자 하나에 "한 칸이 몇 초인지"를 타입으로 붙인 것입니다. tick 한 칸은 `1/configTICK_RATE_HZ`초입니다.

```cpp
using Ticks = std::chrono::duration<TickType_t, std::ratio<1, configTICK_RATE_HZ>>;

inline void delay(Ticks t) { vTaskDelay(t.count()); }
```

이제 단위 없는 숫자는 들어가지 않습니다.

```text
main.cpp:27:5: error: no matching function for call to 'delay'
   27 |     delay(50);                                  // does not compile
./tick_time.hpp:23:13: note: candidate function not viable: no known conversion from 'int' to 'Ticks' ...
```

`delay(50ms)`라고 써도 이 설정에서는 막힙니다. 50 ms는 5 tick으로 딱 떨어지지만 5 ms는 그렇지 않고, 컴파일러는 값이 아니라 타입만 보기 때문입니다. 어떻게 맞출지를 **코드에 적으라는 뜻**입니다. tick이 1 ms인 설정이라면 `delay(50ms)`가 그대로 빌드됩니다.

## 버릴까 올릴까

정수로 바꾸면 나머지가 생깁니다. 5 ms를 기다리려는 코드 네 가지입니다.

```cpp
    vTaskDelay(pdMS_TO_TICKS(5));
    delay(std::chrono::duration_cast<Ticks>(5ms));
    delay(std::chrono::ceil<Ticks>(5ms));
    delay(at_least(5ms));
```

```text
wait 5 ms
  vTaskDelay(0): up to 0 ms
  vTaskDelay(0): up to 0 ms
  vTaskDelay(1): up to 10 ms
  vTaskDelay(2): up to 20 ms
```

위의 둘은 나머지를 버려 0이 됩니다. 센서가 준비되기 전에 읽게 됩니다. `duration_cast`가 이름은 안전해 보여도 매크로와 똑같이 버립니다.

`ceil`은 올려서 1이 되지만 아직 모자랍니다. `vTaskDelay(1)`은 "다음 tick까지"라서, 부른 시점이 tick 직전이면 거의 기다리지 않고 돌아옵니다. **"적어도 5 ms"를 원하면 이미 지나가고 있는 한 칸을 더합니다.**

```cpp
template <class Rep, class Period>
constexpr Ticks at_least(std::chrono::duration<Rep, Period> d) {
    return std::chrono::ceil<Ticks>(d) + Ticks{1};
}
```

| 원하는 것 | 고를 것 |
|---|---|
| 데이터시트의 "최소 5 ms" | `at_least(5ms)` |
| 대략 이쯤이면 되는 타임아웃 | `std::chrono::ceil<Ticks>(...)` |
| 이 시간을 넘기면 안 됨 | tick으로 재지 않음. 하드웨어 타이머 |
| 정확한 주기 | `xTaskDelayUntil()`에 tick으로 나누어떨어지는 값 |

5 ms를 기다리려고 최대 20 ms를 쓰는 것이 아깝다면 tick이 그 일에 너무 굵은 것입니다. 타이머를 고르는 기준은 [Modern Recipes 6-08](/blog/embedded/modern-recipes/part6-08-software-timer)에 있습니다.

## tick이 0으로 돌아갈 때

32비트 tick은 10 ms마다 올리면 약 497일, 1 ms마다 올리면 약 49.7일 만에 0으로 돌아갑니다. 타임아웃을 재려고 자체 시계를 만듭니다. 표준 시계 대신 만드는 까닭은 RTOS의 tick을 세는 시계가 표준에 없기 때문입니다. 이 툴체인의 `steady_clock`은 `gettimeofday`를 부르고, 그 함수는 직접 채워야 합니다.

```cpp
struct TickClock {
    using duration = Ticks;
    using rep = duration::rep;
    using period = duration::period;
    using time_point = std::chrono::time_point<TickClock>;
    static constexpr bool is_steady = false;    // the counter wraps
    static time_point now() noexcept { return time_point{Ticks{xTaskGetTickCount()}}; }
};
```

1초 타임아웃을 세 가지 방법으로 비교했습니다. 두 번째는 0으로 돌아가기 16 tick 전에 시작한 것입니다.

```text
timeout 1000 ms, start tick 0x000003E8
  now >= deadline        after 1000 ms
  now - start >= limit   after 1000 ms
  reached(deadline)      after 1000 ms
timeout 1000 ms, start tick 0xFFFFFFF0
  now >= deadline        after    0 ms
  now - start >= limit   after 1000 ms
  reached(deadline)      after 1000 ms
```

**`now >= deadline`은 시작하자마자 시간이 다 됐다고 합니다.** 마감 시각이 한 바퀴 돌아 작은 수가 됐기 때문입니다. `time_point`끼리의 비교는 표준이 주는 연산자라 자연스럽게 읽히지만, 안에서는 숫자의 크기만 봅니다. 타입을 붙여도 이 버그는 막히지 않습니다.

- **지난 시간으로 비교합니다.** 부호 없는 뺄셈은 한 바퀴 돌아도 차이가 맞습니다. 시작 시각을 갖고 있다면 이것이 가장 간단합니다.
- **마감 시각만 있다면** 차이를 부호 있는 수로 봅니다. 마감이 2³¹ tick 안에 있을 때 맞습니다. 10 ms tick이면 약 248일입니다.

```cpp
inline bool reached(TickClock::time_point deadline) {
    return static_cast<int32_t>((TickClock::now() - deadline).count()) >= 0;
}
```

이 함수는 `TickType_t`가 32비트일 때의 것입니다. 이런 버그는 몇 달 뒤에야 나오므로, 시험에서는 여기처럼 시작 tick을 끝 가까이에 두고 돌립니다.

## 코드가 커지나

Arm GNU 14.2.1, Cortex-M4, `-Os`에서 함수 하나씩의 크기입니다.

| 하는 일 | 매크로 | chrono |
|---|---:|---:|
| 상수 50 ms 기다리기 | 6바이트 | 6바이트 (`at_least`) |
| 1초 지났는지, tick으로 비교 | 20바이트 | 20바이트 |
| 1초 지났는지, `>= 1000ms`로 비교 | - | 50바이트 |
| 변수 ms를 tick으로 | 20바이트 + 64비트 나눗셈 | 44바이트 + 64비트 나눗셈 |
| 변수 ms를 tick으로, 32비트로 | - | 28바이트 |

상수는 빌드할 때 계산이 끝나서 명령어가 같습니다. 크기가 늘어난 두 줄은 `std::chrono::milliseconds`의 숫자가 64비트라서 생깁니다. 이 툴체인에서는 `long long`입니다. 비교하기 전에 상수를 tick으로 바꾸거나, 변수에는 32비트 타입을 쓰면 줄어듭니다.

```cpp
bool expired_ticks(TickClock::time_point t0) {
    return TickClock::now() - t0 >= std::chrono::ceil<Ticks>(1000ms);
}

using Ms32 = std::chrono::duration<uint32_t, std::milli>;
```

64비트 나눗셈은 매크로도 똑같이 부릅니다. Cortex-M4에는 그 명령이 없어 라이브러리 함수가 들어옵니다. 표의 크기에는 그 함수가 빠져 있습니다.

## 기존 코드에 넣는 순서

1. 헤더 하나에 `Ticks`, `at_least()`, `delay()`를 둡니다.
2. 새 드라이버의 인자를 `uint32_t timeout`에서 `Ticks timeout`으로 바꿉니다. 부르는 곳이 모두 빌드 오류로 드러납니다.
3. `.count()`는 RTOS 함수를 부르는 한 줄에만 둡니다. 여기저기서 꺼내면 다시 숫자가 됩니다.
4. `portMAX_DELAY`는 시간이 아니라 "끝없이"라는 표시입니다. `Ticks{portMAX_DELAY}`에 1을 더하면 0이 되므로 `at_least()`에 넣지 않습니다.
5. `>=`로 `time_point`를 비교하는 곳을 찾아 `reached()`로 바꿉니다.

## 직접 돌려 보기

가운데 두 줄은 빌드가 실패해야 맞습니다.

```bash
clang++ -std=c++20 -O1 -Wall -Wextra -fsanitize=address,undefined main.cpp -o tick && ./tick
clang++ -std=c++20 -DPLAIN_NUMBER -fsyntax-only main.cpp     # must fail
clang++ -std=c++20 -DNOT_EXACT -fsyntax-only main.cpp        # must fail
arm-none-eabi-g++ -std=c++20 -mcpu=cortex-m4 -mthumb -Os -fno-exceptions -fno-rtti -c size.cpp
arm-none-eabi-nm -S -t d size.o
```

PC는 Apple clang 21입니다. `arm-none-eabi-g++`는 C++ 표준 라이브러리가 들어 있는 배포판이어야 합니다.

<details>
<summary>파일 네 개 전체</summary>

```cpp title="rtos.h"
#pragma once
#include <stdint.h>
// The parts of FreeRTOS V11.2.0 that we use, with a 10 ms tick.
#define configTICK_RATE_HZ 100
typedef uint32_t TickType_t;
#define pdMS_TO_TICKS(ms) \
    ((TickType_t)(((uint64_t)(ms) * (uint64_t)configTICK_RATE_HZ) / (uint64_t)1000U))
extern "C" void vTaskDelay(TickType_t ticks);
extern "C" TickType_t xTaskGetTickCount(void);
```

```cpp title="tick_time.hpp"
#pragma once
#include <chrono>
#include <cstdint>
#include "rtos.h"

using Ticks = std::chrono::duration<TickType_t, std::ratio<1, configTICK_RATE_HZ>>;

struct TickClock {
    using duration = Ticks;
    using rep = duration::rep;
    using period = duration::period;
    using time_point = std::chrono::time_point<TickClock>;
    static constexpr bool is_steady = false;    // the counter wraps
    static time_point now() noexcept { return time_point{Ticks{xTaskGetTickCount()}}; }
};

// Wait at least this long: round up, and add the tick that is already running.
template <class Rep, class Period>
constexpr Ticks at_least(std::chrono::duration<Rep, Period> d) {
    return std::chrono::ceil<Ticks>(d) + Ticks{1};
}

inline void delay(Ticks t) { vTaskDelay(t.count()); }

// True from the deadline on. Works across the wrap, while the deadline is
// less than 2^31 ticks away.
inline bool reached(TickClock::time_point deadline) {
    return static_cast<int32_t>((TickClock::now() - deadline).count()) >= 0;
}
```

```cpp title="main.cpp"
#include <cstdio>
#include "tick_time.hpp"
using namespace std::chrono_literals;

// ---- a fake kernel: time moves only when we say so ----
static TickType_t tick;
extern "C" void vTaskDelay(TickType_t n) {
    printf("  vTaskDelay(%u): up to %u ms\n", (unsigned)n, (unsigned)n * 10);
    tick += n;
}
extern "C" TickType_t xTaskGetTickCount(void) { return tick; }

template <class F>
static void when(const char* name, TickType_t start, F expired) {
    for (unsigned i = 0; i <= 200; i++) {
        tick = start + i;
        if (expired()) { printf("  %-22s after %4u ms\n", name, i * 10); return; }
    }
    printf("  %-22s never\n", name);
}

int main() {
    puts("wait 50 ms");
    vTaskDelay(50);                             // Bad: 50 is a tick count
    delay(at_least(50ms));
#ifdef PLAIN_NUMBER
    delay(50);                                  // does not compile
#endif
#ifdef NOT_EXACT
    delay(5ms);                                 // does not compile
#endif

    puts("wait 5 ms");
    vTaskDelay(pdMS_TO_TICKS(5));
    delay(std::chrono::duration_cast<Ticks>(5ms));
    delay(std::chrono::ceil<Ticks>(5ms));
    delay(at_least(5ms));

    for (TickType_t start : {1000u, 0xFFFFFFF0u}) {
        printf("timeout 1000 ms, start tick 0x%08X\n", (unsigned)start);
        tick = start;
        auto t0 = TickClock::now();
        auto deadline = t0 + std::chrono::ceil<Ticks>(1000ms);
        when("now >= deadline", start, [&] { return TickClock::now() >= deadline; });
        when("now - start >= limit", start, [&] { return TickClock::now() - t0 >= 1000ms; });
        when("reached(deadline)", start, [&] { return reached(deadline); });
    }
}
```

```cpp title="size.cpp"
#include "tick_time.hpp"
using namespace std::chrono_literals;
extern "C" {
void wait_macro()                 { vTaskDelay(pdMS_TO_TICKS(50)); }
void wait_chrono()                { delay(std::chrono::duration_cast<Ticks>(50ms)); }
void wait_at_least()              { delay(at_least(50ms)); }

bool expired_plain(TickType_t t0) { return xTaskGetTickCount() - t0 >= pdMS_TO_TICKS(1000); }
bool expired_ticks(TickClock::time_point t0) {
    return TickClock::now() - t0 >= std::chrono::ceil<Ticks>(1000ms);
}
bool expired_ms(TickClock::time_point t0) { return TickClock::now() - t0 >= 1000ms; }

TickType_t run_macro(uint32_t ms) { return pdMS_TO_TICKS(ms); }
TickType_t run_ceil(uint32_t ms)  {
    return std::chrono::ceil<Ticks>(std::chrono::milliseconds{ms}).count();
}
TickType_t run_ceil32(uint32_t ms) {
    using Ms32 = std::chrono::duration<uint32_t, std::milli>;
    return std::chrono::ceil<Ticks>(Ms32{ms}).count();
}
}
```

</details>

## 정리

- tick에 타입을 붙이면 밀리초와 섞는 실수가 빌드에서 멈춥니다.
- `pdMS_TO_TICKS()`와 `duration_cast`는 버립니다. 최소 시간이 필요하면 올리고 한 칸을 더합니다.
- tick은 0으로 돌아갑니다. 시각의 크기가 아니라 차이를 비교합니다.
- 상수는 비용이 없습니다. 실행 중에 바꾸는 값은 32비트 타입으로 둡니다.

## 참고 자료

- FreeRTOS V11.2.0 [`projdefs.h` L41-L43](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/projdefs.h#L41-L43) — `pdMS_TO_TICKS()`의 나눗셈
- FreeRTOS V11.2.0 [`task.h`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/task.h) — `vTaskDelay()`와 `xTaskDelayUntil()`의 설명
- C++20 초안 N4861: [time.duration.cons](https://timsong-cpp.github.io/cppwp/n4861/time.duration.cons) — 나머지가 생기는 변환을 막는 조건

## 관련 항목

- [1-03: C++ 런타임 요구사항](/blog/embedded/embedded-cpp/part1-03-runtime-requirements) — 표준 라이브러리가 직접 채우라고 하는 함수들
- [4-05: 타입 안전 플래그](/blog/embedded/embedded-cpp/part4-05-type-safe-flags) — 숫자에 이름표를 붙이는 다른 방법
- [Modern Recipes 6-08: 소프트웨어 타이머](/blog/embedded/modern-recipes/part6-08-software-timer) — tick의 정확도와 타이머를 고르는 기준
