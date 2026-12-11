---
title: "임베디드 에러 처리 정책 — 에러 분류표·재시도 예산·실패 맥락·Crash 기록"
slug: "embedded/embedded-cpp/part3-06-error-handling-patterns"
date: 2026-04-30T09:24:00
description: "에러마다 재시도 여부와 심각도를 한 표로 정하고, 재시도를 횟수와 시간 예산으로 묶고, 맥락은 모듈 경계에서 한 번 붙이고, fatal 기록은 reset 뒤에 검증할 수 있게 남기는 방법을 컴파일한 예제로 보여 줍니다."
series: "Embedded C++ for Real Systems"
seriesOrder: 24
tags: [cpp, embedded, error-handling, result-type, fatal-error]
type: tech
topics: ["embedded"]
---

## 한 줄 요약

> **에러 처리 정책은 네 가지를 정하는 일입니다.** 에러마다 재시도할지와 얼마나 심각한지, 재시도를 몇 번·얼마 동안 할지, 맥락을 어디서 붙일지, fatal일 때 무엇을 남길지입니다.

## 어떤 문제를 푸는가

[Part 3-05](/blog/embedded/embedded-cpp/part3-05-no-exception-design)는 예외 없이 실패를 돌려주는 도구(에러 코드, `std::optional`, `std::expected`)를 비교했고, [Part 3-07](/blog/embedded/embedded-cpp/part3-07-expected)은 `std::expected`의 API를 자세히 봅니다. 도구를 골랐다고 정책이 정해지지는 않습니다. 같은 `Timeout`을 어떤 함수는 세 번 다시 읽고, 어떤 함수는 곧바로 reset하고, 어떤 함수는 로그만 남기면, 장치가 실패했을 때 시스템이 어떻게 움직일지 코드를 다 읽기 전에는 알 수 없습니다.

이 글은 I2C 온도 센서 하나를 예로 네 가지 결정을 차례로 정합니다.

1. 에러 종류마다 재시도 여부와 심각도를 *한 표*에 적습니다.
2. 재시도는 횟수와 대기 시간을 함께 정해 최악 시간을 계산할 수 있게 합니다.
3. 실패 맥락은 모듈 경계에서 한 번만 붙입니다.
4. fatal이면 다음 부팅에서 검증할 수 있는 기록을 남기고 reset합니다.

![에러가 흘러가는 길: 드라이버가 Result로 실패를 돌려주면 policy_of(e).retry가 예일 때만 정해진 횟수 안에서 다시 읽고, 다 실패하거나 재시도 대상이 아니면 모듈 경계에서 ErrorContext로 감쌉니다. 호출자는 policy_of(code).severity에 따라 Recoverable이면 기본값이나 마지막 값을 쓰고, Degraded면 그 기능만 끄고, Fatal이면 fatal_error()가 CrashInfo를 기록하고 reset하며, 다음 부팅에서 crash_valid()가 참이면 보고합니다](/images/blog/embedded-cpp/diagrams/part3-06-error-flow.svg)

그림의 위 줄이 결정 1·2, 가운데가 결정 3, 아래 오른쪽이 결정 4입니다. 예제는 `std::expected`(C++23)와 `std::source_location`(C++20)을 쓰고, 그 기준으로만 빌드했습니다. C++23 이전 환경에서 쓸 수 있는 대안은 Part 3-05의 `tl::expected`입니다. 센서는 실패 횟수를 정할 수 있는 가짜 장치로 바꿔 host에서 실행했고, fatal 경로만 Cortex-M4용으로 컴파일했습니다. 보드에서는 돌리지 않았습니다.

## 결정 1 — 에러마다 재시도 여부와 심각도를 한 표에

재시도할지와 얼마나 심각한지를 에러가 나는 자리마다 따로 판단하면, 같은 에러가 호출한 곳에 따라 다르게 처리됩니다. 그래서 에러 종류를 한 enum에 모으고, 그 옆에 에러마다 정책을 적은 함수 하나를 둡니다.

```cpp title="errors.hpp"
#pragma once
#include <cstdint>
#include <expected>

// errors.hpp: one list for the whole project
enum class Error : std::uint16_t {
    InvalidParam = 1,          // 1-99: caller mistakes
    NotInitialized,
    Timeout = 100,             // 100-199: timing
    NotReady,
    BufferOverflow = 200,      // 200-299: memory
    BusError = 300,            // 300-399: I/O
    ChecksumMismatch = 400,    // 400-499: protocol
    SensorFault = 500,         // 500-599: device
    StackOverflow = 900,       // 900-999: system integrity
};

enum class Severity : std::uint8_t { Recoverable, Degraded, Fatal };

struct Policy {
    Severity severity;
    bool retry;                // worth asking the device again?
};

// No default: adding an Error without a policy is a -Wswitch warning.
constexpr Policy policy_of(Error e) {
    switch (e) {
    case Error::InvalidParam:     return {Severity::Recoverable, false};
    case Error::NotInitialized:   return {Severity::Recoverable, false};
    case Error::Timeout:          return {Severity::Recoverable, true};
    case Error::NotReady:         return {Severity::Recoverable, true};
    case Error::BufferOverflow:   return {Severity::Degraded,    false};
    case Error::BusError:         return {Severity::Recoverable, true};
    case Error::ChecksumMismatch: return {Severity::Recoverable, true};
    case Error::SensorFault:      return {Severity::Degraded,    false};
    case Error::StackOverflow:    return {Severity::Fatal,       false};
    }
    return {Severity::Fatal, false};   // value outside the enum
}

template <class T>
using Result = std::expected<T, Error>;

inline std::unexpected<Error> fail(Error e) { return std::unexpected(e); }
```

`Severity`의 세 값은 이렇게 나눴습니다. `Recoverable`은 다시 읽거나 기본값으로 이어 갈 수 있는 실패, `Degraded`는 그 기능만 끄고 나머지 시스템은 계속 도는 실패, `Fatal`은 시스템을 믿을 수 없어 reset해야 하는 실패입니다. 위 표는 이 예제의 결정일 뿐이고, 같은 `Timeout`이라도 제어 루프의 센서라면 `Degraded`로 올릴 수 있습니다. 중요한 것은 그 결정이 한 곳에 있다는 점입니다.

`policy_of()`의 `switch`에 `default`가 없는 이유는 새 에러를 넣고 정책을 빠뜨리는 실수를 컴파일러가 잡게 하기 위해서입니다. GCC와 Clang은 enum의 일부 값을 다루지 않는 `switch`에 `-Wswitch` 경고를 냅니다. GCC는 `-Wall`에서 이 경고를 켜고, Clang 23.1.7은 옵션 없이도 냅니다. `Error`에 `FlashWriteFailed = 301`만 추가하고 표를 고치지 않으면 `-Wall -Werror`에서 빌드가 멈춥니다.

```text
errors_new.hpp:28:12: error: enumeration value 'FlashWriteFailed' not handled in switch [-Werror=switch]
./errors_new.hpp:28:13: error: enumeration value 'FlashWriteFailed' not handled in switch [-Werror,-Wswitch]
```

첫 줄이 GCC 16.2.0, 둘째 줄이 Clang 23.1.7의 출력입니다. `switch` 뒤의 `return`은 enum 범위 밖의 값이 들어온 경우(메모리 손상 등)를 위한 것이고, 이때는 가장 보수적인 `Fatal`로 답합니다. 에러 번호를 100 단위로 나눈 것은 로그에서 번호만 보고 계열을 알기 위해서이고, 이 번호는 아래 crash 기록에도 그대로 남습니다.

## 결정 2 — 재시도는 횟수와 대기 시간으로

재시도에 상한이 없으면 고장 난 센서 하나가 태스크를 영원히 붙잡습니다. 상한이 횟수뿐이면 그 태스크가 최악에 얼마나 멈추는지 알 수 없습니다. 그래서 횟수와 읽기 사이의 대기를 함께 정합니다. 아래 `retry()`는 `policy_of()`가 재시도하라고 한 에러만 다시 읽고, 마지막 읽기 뒤에는 기다리지 않습니다.

예제의 센서는 실패 횟수를 정할 수 있는 가짜 장치입니다. `timeouts_left`만큼 `Timeout`을 돌려준 뒤 성공하고, `hard_error`가 있으면 매번 그 에러로 실패합니다.

```cpp title="main.cpp"
#include "errors.hpp"
#include <cassert>
#include <cinttypes>
#include <cstdio>
#include <source_location>

// Simulated I2C temperature sensor: 0.01 degC units.
struct FakeSensor {
    int timeouts_left = 0;     // reads that time out before one succeeds
    Error hard_error{};        // nonzero: every read fails with this
    int reads = 0;
    Result<std::int16_t> read_raw() {
        ++reads;
        if (hard_error != Error{}) return fail(hard_error);
        if (timeouts_left > 0) { --timeouts_left; return fail(Error::Timeout); }
        return std::int16_t{2512};
    }
};
```

```cpp
// Retry only what the policy allows, at most `attempts` reads,
// waiting between reads but not after the last one.
template <class Read, class Wait>
auto retry(Read read, int attempts, Wait wait) -> decltype(read()) {
    Error last = Error::Timeout;               // returned when attempts <= 0
    for (int n = 0; n < attempts; ++n) {
        auto r = read();
        if (r || !policy_of(r.error()).retry) return r;
        last = r.error();
        if (n + 1 < attempts) wait();
    }
    return fail(last);
}
```

이 구조에서 최악 시간은 계산할 수 있습니다. 읽기 한 번이 드라이버의 timeout으로 끝나는 시간을 T_read, 대기를 T_wait, 횟수를 N이라 하면 최악은 N × T_read + (N − 1) × T_wait입니다. 예를 들어 I2C 읽기 timeout을 5 ms, 대기를 10 ms, 횟수를 3으로 정하면 3 × 5 + 2 × 10 = 35 ms입니다. 이 값은 이 태스크의 마감과 watchdog을 먹이는 주기 안에 들어가야 합니다. watchdog 주기를 정하는 방법은 [Modern Recipes 4-12](/blog/embedded/modern-recipes/part4-12-watchdog)에 있습니다.

`attempts`가 0 이하이면 장치를 한 번도 부르지 않고 `Timeout`을 돌려줍니다. 호출자가 설정값을 잘못 넣어도 무한 루프나 장치 호출 없이 끝나게 하려는 계약입니다. 재시도 대상이 아닌 에러(`SensorFault` 등)는 첫 실패에서 바로 돌려주므로, 고장 난 장치를 세 번 두드리느라 시간을 쓰지 않습니다.

## 결정 3 — 맥락은 모듈 경계에서 한 번

드라이버가 돌려주는 `Timeout`만으로는 어느 기능에서 실패했는지 알 수 없습니다. 반대로 모든 층에서 맥락을 붙이면 반환 타입이 커지고 층마다 변환 코드가 늘어납니다. 이 예제는 센서 모듈이 결과를 위로 넘기는 한 지점에서만 `ErrorContext`로 감쌉니다.

```cpp
// Context is added once, where the sensor module hands a result upward.
struct ErrorContext {
    Error code;                // what the caller acts on
    Error cause;               // what the driver reported
    std::uint_least32_t line;  // where the caller asked
};

template <class T>
using ContextResult = std::expected<T, ErrorContext>;

ContextResult<float> read_temperature(FakeSensor& s, int attempts, int& waits,
                                      std::source_location at = std::source_location::current()) {
    return retry([&] { return s.read_raw(); }, attempts, [&] { ++waits; })
        .transform([](std::int16_t raw) { return raw / 100.0f; })
        .transform_error([&](Error cause) {
            return ErrorContext{Error::SensorFault, cause, at.line()};
        });
}
```

`transform`은 성공일 때만 값을 바꾸고(원시값 → °C), `transform_error`는 실패일 때만 에러를 바꿉니다(`Error` → `ErrorContext`). 한쪽 콜백만 실행되므로 성공 경로에는 맥락을 만드는 비용이 없습니다.

`ErrorContext`는 세 가지를 담습니다. `code`는 호출자가 보고 행동을 정할 에러(`SensorFault`), `cause`는 드라이버가 실제로 낸 에러(`Timeout`), `line`은 `read_temperature()`를 부른 줄입니다. `line`은 `std::source_location::current()`를 기본 인자로 두어 얻습니다. 기본 인자는 호출하는 쪽에서 평가되므로, 매크로 없이 호출한 줄이 들어갑니다.

`code`를 원인과 상관없이 `SensorFault`로 정한 것은 이 모듈의 계약입니다. 재시도할 만한 실패는 모듈 안에서 이미 재시도 예산을 다 썼으므로, 경계를 넘은 실패는 호출자에게 더 이상 "다시 해 보라"는 신호가 아닙니다. 그래서 호출자는 `SensorFault`의 정책(`Degraded`)대로 이 기능을 끄고, 원인은 `cause`로 로그에 남깁니다. 그림의 `Recoverable` 분기는 경계 안에서 드라이버를 직접 부르는 코드(잘못된 인자를 받은 `InvalidParam` 등)가 쓰는 길이고, 그림은 세 심각도 분기를 한 자리에 모아 그렸습니다.

에러 타입이 `Error`에서 `ErrorContext`로 바뀌므로 `Result<float>`에 담을 수 없습니다. 그래서 별칭을 `ContextResult`로 따로 두었습니다. 경계 안쪽 함수들은 계속 `Result<T>`를 쓰고, 경계를 넘는 함수만 `ContextResult<T>`를 씁니다. `transform`·`transform_error`의 동작은 [Part 3-07의 에러 변환](/blog/embedded/embedded-cpp/part3-07-expected#임베디드--에러-변환)에서 자세히 다룹니다.

## TRY 매크로 — 쓰기 전에 아는 것

경계 안쪽에서 `Result`를 받아 실패면 그대로 돌려주는 코드가 반복되면, 다음 매크로로 줄이고 싶어집니다.

```cpp
// GNU statement expression: not ISO C++.
#define TRY(expr)                                                    \
    ({                                                               \
        auto _r = (expr);                                            \
        if (!_r) return std::unexpected(_r.error());                 \
        *_r;                                                         \
    })

Result<std::int16_t> fahrenheit_x100(FakeSensor& s) {
    std::int16_t c = TRY(s.read_raw());
    return static_cast<std::int16_t>(c * 9 / 5 + 3200);
}
```

`({ ... })`는 ISO C++가 아니라 GCC의 statement expression 확장이고, 블록의 마지막 식이 전체 식의 값이 됩니다. GCC 16.2.0과 Clang 23.1.7은 `-std=c++23`에서도 이 확장을 받아들이고, `-pedantic`을 주면 경고를 냅니다.

```text
main.cpp:55:5: warning: ISO C++ forbids braced-groups within expressions [-Wpedantic]
main.cpp:62:22: warning: use of GNU statement expression extension from macro expansion [-Wgnu-statement-expression-from-macro-expansion]
```

이 확장이 없는 컴파일러(MSVC 등)로도 빌드해야 하는 코드라면 이 매크로를 쓸 수 없고, `and_then` 체인이나 `if (!r) return std::unexpected(r.error());`를 직접 씁니다. 함수 안에 반환이 숨어 있어 읽을 때 흐름이 보이지 않는다는 점도 쓰기 전에 팀이 합의할 부분입니다.

## 실행 — 네 경우를 확인하기

아래는 로그 함수와 `main()`입니다. 이 절까지 `main.cpp` 제목 아래 나온 블록들을 빈 줄 하나씩 두고 이으면 컴파일한 파일 그대로이고, 출력의 줄 번호도 그 파일 기준입니다. `main()`은 재시도로 회복하는 경우, 다 실패하는 경우, 재시도 대상이 아닌 경우, 횟수 0인 경우를 차례로 확인합니다.

```cpp
void log_error(const ErrorContext& e) {
    std::printf("line %" PRIuLEAST32 ": error %u (cause %u)\n", e.line,
                static_cast<unsigned>(e.code), static_cast<unsigned>(e.cause));
}
```

```cpp
int main() {
    static_assert(policy_of(Error::Timeout).retry);
    static_assert(policy_of(Error::StackOverflow).severity == Severity::Fatal);
    int waits = 0;

    FakeSensor flaky{.timeouts_left = 2};
    auto t = read_temperature(flaky, 3, waits);
    assert(t && *t == 25.12f && flaky.reads == 3 && waits == 2);

    waits = 0;
    FakeSensor dead{.timeouts_left = 5};
    auto d = read_temperature(dead, 3, waits);
    assert(!d && dead.reads == 3 && waits == 2 && d.error().cause == Error::Timeout);
    log_error(d.error());

    FakeSensor broken{.hard_error = Error::SensorFault};
    auto b = read_temperature(broken, 3, waits);
    assert(!b && broken.reads == 1);           // policy: do not retry

    FakeSensor idle{};
    auto z = read_temperature(idle, 0, waits);
    assert(!z && idle.reads == 0 && z.error().cause == Error::Timeout);

    FakeSensor ok{};
    assert(fahrenheit_x100(ok).value_or(0) == 7721);
    FakeSensor bus{.hard_error = Error::BusError};
    assert(fahrenheit_x100(bus).error() == Error::BusError);

    std::puts("ok");
}
```

`errors.hpp`와 위 `main.cpp`를 GCC 16.2.0과 Clang 23.1.7에서 `-std=c++23 -fno-exceptions -Wall -Wextra -Werror -fsanitize=address,undefined`로 빌드해 실행하면 둘 다 같은 출력을 내고 0으로 끝납니다.

```text
line 82: error 500 (cause 100)
ok
```

`500`은 `SensorFault`, `100`은 `Timeout`이고, `82`는 `main.cpp`에서 `read_temperature(dead, 3, waits)`를 부른 줄입니다. 호출자는 `500`의 정책(`Degraded`)을 보고 이 센서 기능만 끄고, 로그에는 원인과 위치가 함께 남습니다. 예외를 끈 빌드이므로 실패한 `expected`에 예외를 던지는 `value()` 대신 검사 뒤 `*`, `value_or()`, `error()`만 씁니다.

## 결정 4 — Fatal: 검증할 수 있는 기록을 남기고 reset

`Fatal`은 시스템 상태를 믿을 수 없다는 뜻이므로, 할 일은 짧습니다. 인터럽트를 막고, 무엇이 왜 실패했는지 남기고, reset합니다. 남긴 기록이 쓸모 있으려면 다음 부팅에서 *이 기록이 완전한지*를 판단할 수 있어야 합니다. 전원을 막 켠 RAM의 쓰레기 값이나, 쓰는 도중 reset돼 반쯤 쓴 기록을 crash로 보고하면 안 되기 때문입니다.

아래 `crash_record.hpp`는 이를 위해 세 가지를 합니다. 쓰기를 시작할 때 `magic`을 0으로 지우고 마지막에 다시 씁니다. 그래서 중간에 reset되면 `magic`이 맞지 않아 기록이 무시됩니다. CRC는 구조체 바이트 전체가 아니라 필드를 하나씩 넣어 계산합니다. `error`(2바이트) 뒤에는 `sp`를 4바이트 경계에 맞추려는 padding 2바이트가 있고, 이 값은 정해져 있지 않으므로 CRC에 섞이면 같은 기록도 다르게 계산될 수 있습니다. 직전 기록이 유효하면 `reset_count`를 이어서 세어, 같은 fatal이 반복되는지 알 수 있게 합니다.

```cpp title="crash_record.hpp"
#pragma once
#include <stddef.h>
#include <stdint.h>

// Survives a reset only if the linker keeps it out of .bss/.data and
// startup code does not clear it.
struct CrashInfo {
    uint32_t magic;            // written last: record is complete
    uint32_t reset_count;
    uint16_t error;            // raw Error value, stable across firmware versions
    uint32_t sp;
    uint32_t lr;               // caller of fatal_error()
    char message[64];
    uint32_t crc;              // over reset_count..message: not magic, not padding
};

inline constexpr uint32_t kCrashMagic = 0xC0A5E0F1u;

#define COMPILER_BARRIER() __asm__ volatile("" ::: "memory")

inline uint32_t crc32_feed(uint32_t crc, const void* data, size_t n) {
    const auto* p = static_cast<const uint8_t*>(data);
    for (size_t i = 0; i < n; ++i) {
        crc ^= p[i];
        for (int b = 0; b < 8; ++b) crc = (crc >> 1) ^ (0xEDB88320u & (0u - (crc & 1u)));
    }
    return crc;
}

inline uint32_t crash_crc(const CrashInfo& c) {
    uint32_t crc = 0xFFFFFFFFu;
    crc = crc32_feed(crc, &c.reset_count, sizeof c.reset_count);
    crc = crc32_feed(crc, &c.error, sizeof c.error);
    crc = crc32_feed(crc, &c.sp, sizeof c.sp);
    crc = crc32_feed(crc, &c.lr, sizeof c.lr);
    crc = crc32_feed(crc, c.message, sizeof c.message);
    return ~crc;
}

inline bool crash_valid(const CrashInfo& c) {
    return c.magic == kCrashMagic && c.crc == crash_crc(c);
}

inline void crash_record(CrashInfo& c, uint16_t error, uint32_t sp, uint32_t lr,
                         const char* msg) {
    uint32_t count = crash_valid(c) ? c.reset_count + 1 : 1;
    c.magic = 0;               // a reset from here on leaves an invalid record
    COMPILER_BARRIER();
    c.reset_count = count;
    c.error = error;
    c.sp = sp;
    c.lr = lr;
    size_t i = 0;
    for (; i + 1 < sizeof c.message && msg[i] != '\0'; ++i) c.message[i] = msg[i];
    for (; i < sizeof c.message; ++i) c.message[i] = '\0';
    c.crc = crash_crc(c);
    COMPILER_BARRIER();
    c.magic = kCrashMagic;
}
```

`COMPILER_BARRIER()`는 컴파일러가 `magic` 쓰기를 다른 필드 쓰기와 순서를 바꾸지 못하게 막습니다. `error`를 `Error`가 아닌 `uint16_t`로 둔 것은 이 기록이 펌웨어 버전을 넘어 읽히기 때문입니다. 번호가 남아 있으면 enum 이름이 바뀌어도 결정 1의 번호표로 읽을 수 있습니다.

host에서 시험해 보면 padding 바이트를 바꿔도 기록은 유효하고, 메시지 한 비트가 바뀌면 무효가 됩니다. RAM을 `0xA5`로 채운 상태(전원을 막 켠 RAM 흉내)에서는 기록이 없다고 판단합니다.

```cpp title="crash_test.cpp"
#include "crash_record.hpp"
#include <cassert>
#include <cstdio>
#include <cstring>

int main() {
    CrashInfo c;
    std::memset(&c, 0xA5, sizeof c);           // power-on RAM: garbage
    assert(!crash_valid(c));

    crash_record(c, 900, 0x2001FF80u, 0x08000F41u, "stack overflow in sensor task");
    assert(crash_valid(c) && c.reset_count == 1);

    unsigned char* raw = reinterpret_cast<unsigned char*>(&c);
    raw[offsetof(CrashInfo, error) + sizeof c.error] ^= 0xFF;   // padding byte
    assert(crash_valid(c));                    // padding is not part of the CRC

    crash_record(c, 900, 0x2001FF80u, 0x08000F41u, "again");
    assert(c.reset_count == 2);                // previous record was valid

    c.message[0] ^= 1;                         // a bit flip in the record
    assert(!crash_valid(c));

    std::printf("sizeof %zu, sp at %zu, crc %08x\n", sizeof(CrashInfo),
                offsetof(CrashInfo, sp), (unsigned)c.crc);
}
```

GCC 16.2.0과 Clang 23.1.7에서 `-std=c++23 -Wall -Wextra -Werror -fsanitize=address,undefined`로 실행하면 둘 다 0으로 끝나고 `sizeof 88, sp at 12, crc a4d42957`을 출력합니다.

### 보드 쪽 — `fatal_error()`

보드에서는 CMSIS 함수로 인터럽트를 막고, stack pointer를 읽고, reset을 요청합니다. `__disable_irq()`·`__get_CONTROL()`·`__get_PSP()`·`__get_MSP()`는 CMSIS 5.9.0의 `cmsis_gcc.h`에, `NVIC_SystemReset()`은 `core_cm4.h`에 있는 함수이고, 칩 헤더(`stm32f407xx.h`)를 포함하면 함께 들어옵니다.

```cpp title="fatal.cpp"
#include "crash_record.hpp"
#include "stm32f407xx.h"   // CMSIS device header; brings in core_cm4.h

static_assert(sizeof(CrashInfo) == 88 && offsetof(CrashInfo, sp) == 12);

__attribute__((section(".noinit"))) CrashInfo g_crash;

[[noreturn]] __attribute__((noinline)) void fatal_error(uint16_t error, const char* msg) {
    __disable_irq();           // nothing below may wait for an interrupt
    uint32_t sp = (__get_CONTROL() & 2u) ? __get_PSP() : __get_MSP();
    crash_record(g_crash, error, sp,
                 reinterpret_cast<uint32_t>(__builtin_return_address(0)), msg);
    NVIC_SystemReset();
}

void report_previous_crash(void (*log)(const CrashInfo&)) {
    if (crash_valid(g_crash)) log(g_crash);
}
```

`fatal_error()` 안의 코드는 인터럽트에 기대면 안 됩니다. `__disable_irq()` 뒤에는 DMA 완료나 UART 송신 완료 인터럽트가 오지 않으므로, flash나 UART로 로그를 쓰는 함수를 부르면 영원히 기다릴 수 있습니다. 그래서 여기서는 RAM에 쓰기만 하고, 보고는 다음 부팅의 `report_previous_crash()`로 미룹니다.

stack pointer는 지금 쓰는 쪽을 골라 읽습니다. 태스크에 `PSP`를 쓰는 RTOS(FreeRTOS 등)의 태스크에서 부르면 `PSP`, 인터럽트 핸들러에서 부르면 `MSP`입니다. ARMv7-M ARM(DDI 0403E) B1.5.6의 예외 진입 의사 코드는 핸들러로 들어갈 때 `CONTROL.SPSEL`을 0으로 만들므로, `SPSEL`(bit 1)을 보면 어느 쪽인지 알 수 있습니다. `lr`에는 `__builtin_return_address(0)`으로 `fatal_error()`를 부른 곳의 복귀 주소를 남기고, 함수가 인라인되면 이 값이 달라지므로 `noinline`을 붙였습니다. CMSIS 5.9.0의 `__NVIC_SystemReset()`은 `SCB->AIRCR`에 reset 요청을 쓰기 전에 `__DSB()`를 실행하므로, 앞의 RAM 쓰기가 끝난 뒤 reset됩니다.

`arm-none-eabi-g++` 16.2.0(`-std=c++23 -mcpu=cortex-m4 -mthumb -mfloat-abi=hard -mfpu=fpv4-sp-d16 -O2 -ffreestanding -fno-exceptions -fno-rtti -Wall -Wextra -Werror`)으로 컴파일하면 `static_assert`가 통과해 Cortex-M4에서도 크기 88바이트, `sp` offset 12임을 확인합니다. 디스어셈블리에서 함수 첫 부분은 이렇습니다.

```text
00000000 <fatal_error(unsigned short, char const*)>:
   0:	stmdb	sp!, {r7, fp, lr}
   4:	mov	r6, r0
   6:	sub	sp, #12
   8:	mov	r7, lr
   a:	cpsid	i
   c:	mrs	r3, CONTROL
  10:	lsls	r3, r3, #30
  12:	bpl.w	14e <fatal_error(unsigned short, char const*)+0x14e>
  16:	mrs	r8, PSP
```

`cpsid i`가 인터럽트를 막는 명령이고, 그 앞에는 레지스터 저장·복사와 stack 확보만 있습니다. `0x8`에서 `lr`을 `r7`에 옮겨 둔 것이 나중에 `lr` 필드에 들어갈 복귀 주소입니다.

### `.noinit`이 reset을 넘기는 조건

`section(".noinit")`을 붙였다고 값이 남지는 않습니다. 컴파일 결과의 섹션 정보를 보면 GCC는 `.noinit`을 내용 없이 자리만 차지하는 섹션으로 만듭니다.

```text
  3 .noinit       00000058  00000000  00000000  0000038c  2**2
                  ALLOC
```

이 자리가 실제로 reset을 넘기려면 두 가지가 더 필요합니다. 링커 스크립트가 `.noinit`을 `NOLOAD`로 두고 startup 코드가 0으로 채우는 `.bss` 범위 밖에 배치해야 하고, 그 칩의 reset이 SRAM 내용을 지우지 않아야 합니다. 일반 SRAM은 전원이 끊기면 내용을 잃으므로, 전원 차단까지 넘겨야 하는 기록은 배터리로 유지되는 backup SRAM이나 flash에 써야 합니다. 링커 스크립트 설정과 reset 뒤 기록을 읽어 내는 과정은 [Modern Recipes 10-12](/blog/embedded/modern-recipes/part10-12-postmortem-analysis)가 QEMU에서 끝까지 실행합니다.

## 자주 보는 함정

- **`Timeout` 하나에 reset합니다.** `Recoverable`인 실패까지 `fatal_error()`로 보내면, 케이블이 잠깐 흔들려도 장치가 재시작합니다. 결정 1의 표에서 `Fatal`은 시스템 무결성이 깨진 경우(stack overflow 등)로 좁힙니다.
- **매 호출마다 로그를 씁니다.** 10 ms마다 읽는 센서가 고장 나면 초당 100줄이 쌓여 다른 로그를 밀어냅니다. 에러 번호별로 횟수를 세어 처음 한 번과 주기적인 합계만 남기는 식으로 줄입니다.
- **재시도 루프가 원인을 덮어씁니다.** 다 실패한 뒤 항상 `Timeout`만 돌려주면 마지막 실패가 `BusError`였는지 알 수 없습니다. 위 `retry()`는 마지막 에러(`last`)를 돌려줍니다.

## 정리

- 에러마다 재시도 여부와 심각도를 `policy_of()` 한 곳에 적고, `default` 없는 `switch`와 `-Wall -Werror`로 정책 빠진 에러를 컴파일 단계에서 막습니다.
- 재시도는 정책이 허락한 에러만, 횟수 N과 대기 T_wait를 정해 최악 N × T_read + (N − 1) × T_wait 안에 끝냅니다. 이 값이 마감과 watchdog 주기 안에 들어가야 합니다.
- 맥락(`ErrorContext`)은 모듈 경계에서 한 번 붙이고, 에러 타입이 바뀌므로 별칭을 따로 둡니다.
- TRY 매크로는 GCC 확장이라 `-pedantic`에서 경고가 나고, 이 확장이 없는 컴파일러에서는 쓸 수 없습니다.
- fatal 기록은 `magic`을 마지막에 쓰고 padding을 뺀 CRC로 완전성을 판단하며, `.noinit`은 링커 스크립트·startup·칩의 reset 동작이 맞아야 남습니다.

## 근거와 검증 범위

- [ISO C++ working draft N4950 (C++23)](https://open-std.org/jtc1/sc22/wg21/docs/papers/2023/n4950.pdf): [expected], [support.srcloc]
- [GCC 문서 — Statements and Declarations in Expressions](https://gcc.gnu.org/onlinedocs/gcc/Statement-Exprs.html), [Warning Options (-Wswitch)](https://gcc.gnu.org/onlinedocs/gcc/Warning-Options.html)
- [CMSIS 5.9.0](https://github.com/ARM-software/CMSIS_5/tree/5.9.0): `CMSIS/Core/Include/cmsis_gcc.h`(`__disable_irq`, `__get_CONTROL`, `__get_PSP`, `__get_MSP`), `core_cm4.h`(`__NVIC_SystemReset`)
- Arm DDI 0403E, ARMv7-M Architecture Reference Manual B1.5.6 Exception entry behavior

## 관련 항목

- [Part 3-05: No-Exception 설계](/blog/embedded/embedded-cpp/part3-05-no-exception-design) — 이 글이 고른 `expected`와 다른 실패 전달 도구를 비교한 글
- [Part 3-07: std::expected](/blog/embedded/embedded-cpp/part3-07-expected) — `transform_error`로 경계에서 에러 타입을 바꾸는 방법
- [Part 4-06: State Machine](/blog/embedded/embedded-cpp/part4-06-state-machine) — 기능을 켜고 끄는 상태 전이를 enum `switch`·`std::variant`·`etl::fsm`으로 만드는 방법
- [Modern Recipes 10-12: 포스트모템 분석](/blog/embedded/modern-recipes/part10-12-postmortem-analysis) — `.noinit` 링커 설정과 reset 뒤 기록 읽기를 QEMU에서 실행
- [Modern Recipes 4-12: Watchdog](/blog/embedded/modern-recipes/part4-12-watchdog) — 재시도 최악 시간과 맞춰야 할 watchdog 주기

## 다음 글

[Part 3-07: std::expected (C++23)](/blog/embedded/embedded-cpp/part3-07-expected)은 이 글에서 쓴 `std::expected`의 크기, `and_then`·`transform_error` 같은 monadic 연산, 예외 없는 빌드에서 피할 함수를 자세히 다룹니다.
