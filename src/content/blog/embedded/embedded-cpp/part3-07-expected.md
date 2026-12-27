---
title: "std::expected 분석 — C++23 결과 타입과 에러 전파"
slug: "embedded/embedded-cpp/part3-07-expected"
date: 2026-04-30T09:25:00
description: "센서 읽기·변환·보정을 std::expected로 이으면 실패했을 때 어느 단계가 실행되는지 추적합니다. 복구 단계가 오래된 값을 새 값처럼 보이게 하는 함정과, 체인 대신 if를 쓸 때를 정합니다."
series: "Embedded C++ for Real Systems"
seriesOrder: 25
tags: [cpp, embedded, expected, cpp23, result-type, monadic]
type: tech
topics: ["embedded"]
---

## 한 줄 요약

> **`std::expected`를 이으면 첫 실패 뒤의 단계는 건너뜁니다.** 짧아진 만큼 가려지는 것도 있으니, 어디서 복구하고 그 사실을 어떻게 알릴지 정해야 합니다.

## 어떤 문제를 푸는가

온도 센서를 읽는 함수가 있습니다. 변환을 시작하고, 값을 읽고, 섭씨로 바꾸고, 보정합니다. 앞의 세 단계는 실패할 수 있습니다. 단계마다 `if`로 확인하면 이렇게 됩니다.

```cpp
Result<float> with_if() {
    if (const auto started = start(); !started) return std::unexpected(started.error());
    const auto raw = read_raw();
    if (!raw) return std::unexpected(raw.error());
    const auto celsius = convert(*raw);
    if (!celsius) return std::unexpected(celsius.error());
    return calibrate(*celsius);
}
```

`std::expected`의 멤버 함수로 이으면 한 문장입니다.

```cpp
return start().and_then(read_raw).and_then(convert).transform(calibrate);
```

짧아졌지만 질문이 생깁니다. `read_raw()`가 실패하면 `convert()`는 실행될까요? 실패했을 때 마지막 값을 대신 돌려주면 호출한 쪽은 그것을 알 수 있을까요? 이 글은 단계 이름을 출력하는 프로그램으로 답을 확인합니다.

`std::expected<T, E>`는 값 `T`나 오류 `E` 중 하나를 담는 C++23의 상자입니다. Rust의 `Result<T, E>`에 해당합니다. 오류 코드나 `std::optional` 대신 이것을 고르는 기준은 [Part 3-05](/blog/embedded/embedded-cpp/part3-05-no-exception-design#무엇을-고를까)에, 프로젝트 전체의 오류 목록과 재시도 정책은 [Part 3-06](/blog/embedded/embedded-cpp/part3-06-error-handling-patterns)에 있습니다.

## 기본 사용

값은 그대로 반환하고, 오류는 `std::unexpected(…)`로 감싸 반환합니다. 받은 쪽은 `if (r)`로 확인한 다음 값은 `*r`로, 오류는 `r.error()`로 꺼냅니다. 확인하지 않고 `*r`를 쓰면 미정의 동작입니다. 실패했을 때 쓸 값이 정해져 있으면 `r.value_or(0)`처럼 씁니다. 값이 있으면 그 값을, 오류면 괄호 안의 값을 돌려줍니다.

아래 헤더가 예제의 센서입니다. `Result<T>`와 오류 번호는 Part 3-06의 `errors.hpp`에서 필요한 것만 옮겼습니다. 각 함수는 실행될 때 자기 이름을 출력합니다.

```cpp title="sensor.h"
#pragma once
#include <cstdint>
#include <cstdio>
#include <expected>

enum class Error : std::uint16_t { NotReady = 101, BusError = 300, SensorFault = 500 };
template <class T> using Result = std::expected<T, Error>;

// The bus driver has its own error type.
enum class I2cStatus : std::uint8_t { Nack, ArbitrationLost };
struct FakeBus { std::uint16_t raw = 0; bool fails = false; I2cStatus status{}; };
inline FakeBus bus;

inline Error to_error(I2cStatus s) {              // no default: -Wswitch reports a new status
    switch (s) {
        case I2cStatus::Nack:            return Error::NotReady;
        case I2cStatus::ArbitrationLost: return Error::BusError;
    }
    return Error::BusError;
}

inline Result<void> start() { std::printf(" start"); return {}; }
inline Result<std::uint16_t> read_raw() {
    std::printf(" read");
    std::expected<std::uint16_t, I2cStatus> r = bus.raw;
    if (bus.fails) r = std::unexpected(bus.status);
    return r.transform_error(to_error);
}
inline Result<float> convert(std::uint16_t raw) { // 0.01 degree steps
    std::printf(" convert");
    if (raw == 0xFFFF) return std::unexpected(Error::SensorFault);   // sensor not connected
    return raw / 100.0f;
}
inline float calibrate(float c) { std::printf(" calibrate"); return c + 0.5f; }
```

`start()`처럼 돌려줄 값이 없으면 `Result<void>`를 씁니다. 성공은 `return {};`입니다. 넘길 값이 없으므로 뒤에 `and_then(read_raw)`를 이으면 `read_raw()`를 인자 없이 부릅니다.

## Monadic operations (C++23)

이어 쓰는 멤버 함수들을 표준 문서는 monadic operation이라고 부릅니다. 상자를 열어 확인하고 다음 함수에 넘기는 일을 대신 해 준다는 뜻으로 읽으면 됩니다.

| 함수 | 실행되는 때 | 넘긴 함수가 돌려줄 것 |
| --- | --- | --- |
| `and_then(f)` | 값이 있을 때 | `expected`. 실패할 수 있는 단계. 오류 타입은 그대로 |
| `transform(f)` | 값이 있을 때 | 그냥 값. 실패하지 않는 단계 |
| `or_else(f)` | 오류일 때 | `expected`. 복구하거나 다시 실패. 값 타입은 그대로 |
| `transform_error(f)` | 오류일 때 | 바꾼 오류 |

네 상황을 넣어 봅니다. 센서가 준비되지 않았으면 마지막 값을 대신 쓰도록 `or_else()`를 끝에 붙였습니다.

```cpp title="chain.cpp"
#include "sensor.h"

float last_good = 23.0f;                          // already calibrated

Result<float> use_last(Error e) {
    std::printf(" use_last");
    if (e == Error::NotReady) return last_good;
    return std::unexpected(e);
}
Result<float> read_celsius() {
    return start()
        .and_then(read_raw)
        .and_then(convert)
        .transform(calibrate)
        .or_else(use_last);
}
Result<float> recover_too_early() {               // Bad: the old value is calibrated again
    return start().and_then(read_raw).and_then(convert).or_else(use_last).transform(calibrate);
}

void show(const char* name, Result<float> (*read)(), FakeBus state) {
    bus = state;
    std::printf("%-10s:", name);
    const Result<float> r = read();
    if (r) std::printf(" -> %.1f\n", *r);
    else   std::printf(" -> error %u\n", static_cast<unsigned>(r.error()));
}
int main() {
    show("normal", read_celsius, {.raw = 2350});
    show("unplugged", read_celsius, {.raw = 0xFFFF});
    show("bus error", read_celsius, {.fails = true, .status = I2cStatus::ArbitrationLost});
    show("not ready", read_celsius, {.fails = true, .status = I2cStatus::Nack});
    show("too early", recover_too_early, {.fails = true, .status = I2cStatus::Nack});
}
```

```text
$ g++-16 -std=c++23 -fno-exceptions -Wall -Wextra chain.cpp -o chain && ./chain
normal    : start read convert calibrate -> 24.0
unplugged : start read convert use_last -> error 500
bus error : start read use_last -> error 300
not ready : start read use_last -> 23.0
too early : start read use_last calibrate -> 23.5
```

첫 네 줄에서 규칙이 보입니다. **실패한 단계 뒤의 `and_then()`과 `transform()`은 건너뛰고, 오류를 다루는 `or_else()`로 곧장 갑니다.** 성공하면 반대로 `or_else()`를 건너뜁니다. 건너뛰는 것은 넘긴 함수뿐입니다. `.and_then(make_step())`처럼 인자 자리에서 부른 `make_step()`은 앞 단계가 실패해도 실행됩니다.

![두 갈래 길. 값의 길에서 and_then read_raw, and_then convert, transform calibrate를 차례로 지난다. read_raw나 convert가 실패하면 오류의 길로 내려가 or_else use_last에 닿는다. NotReady면 옛 값을 들고 값의 길로 돌아가고 아니면 오류로 끝난다](/images/blog/embedded-cpp/diagrams/part3-07-chain-rails.svg)

그림에서는 첫 단계 `start()`를 뺐습니다. 실패하면 마찬가지로 아래 길로 내려갑니다.

### 복구하는 자리

마지막 줄 `too early`는 `or_else()`를 `transform(calibrate)` 앞에 둔 것입니다. `last_good`은 이미 보정한 23.0인데 다시 보정되어 23.5가 됐습니다. `or_else()`가 값을 돌려주면 값의 길로 돌아가고, **그 뒤의 단계는 다시 실행되기** 때문입니다. 컴파일러는 둘 다 `float`라 알려 주지 못합니다. 복구한 값은 그 자리에서 나올 값과 같은 단계의 값이어야 합니다.

### 옛 값이 새 값처럼 보일 때

`not ready` 줄도 다시 봅니다. 결과는 성공, 값은 23.0입니다. 호출한 쪽에는 방금 읽은 값과 똑같아 보입니다. 센서가 한 시간째 응답하지 않아도 제어 루프는 멀쩡한 온도를 받는다고 믿습니다.

대신 쓴 값이라는 사실을 결과에 넣습니다. 아직 한 번도 성공하지 않았다면 돌려줄 옛 값도 없으니 오류를 그대로 냅니다.

```cpp title="fresh.cpp"
#include <optional>
#include "sensor.h"

struct Temperature { float celsius; bool fresh; };

std::optional<float> last_good;                   // empty until the first success

Result<Temperature> read_temperature() {
    return start()
        .and_then(read_raw)
        .and_then(convert)
        .transform(calibrate)
        .transform([](float c) { last_good = c; return Temperature{c, true}; })
        .or_else([](Error e) -> Result<Temperature> {
            if (e == Error::NotReady && last_good) return Temperature{*last_good, false};
            return std::unexpected(e);
        });
}
int main() {
    for (const bool fails : {true, false, true}) {
        bus = {.raw = 2350, .fails = fails, .status = I2cStatus::Nack};
        const auto t = read_temperature();
        if (t) std::printf(" -> %.1f %s\n", t->celsius, t->fresh ? "fresh" : "old");
        else   std::printf(" -> error %u\n", static_cast<unsigned>(t.error()));
    }
}
```

실패, 성공, 실패 순서로 부른 결과입니다.

```text
$ g++-16 -std=c++23 -fno-exceptions -Wall -Wextra fresh.cpp -o fresh && ./fresh
 start read -> error 101
 start read convert calibrate -> 24.0 fresh
 start read -> 24.0 old
```

얼마나 오래된 값인지에 따라 할 일이 달라지면 `bool` 대신 읽은 시각을 넣습니다.

## 임베디드 — 에러 변환

`and_then()`은 앞뒤의 오류 타입이 같아야 합니다. 버스 드라이버가 `I2cStatus`를 돌려주는데 `Error`를 쓰는 `convert()`를 바로 이으면 컴파일되지 않습니다. GCC 16.2의 메시지는 이렇습니다.

```text
error: static assertion failed: the function passed to std::expected<T, E>::and_then must return a std::expected with the same error_type
```

`sensor.h`의 `read_raw()`처럼 경계에서 `transform_error()`로 한 번 바꿉니다. 값은 건드리지 않고 오류만 바뀝니다. `to_error()`의 `switch`에 `default`를 쓰지 않은 것은 일부러 그런 것입니다. 드라이버에 새 상태가 생기면 `-Wswitch`(`-Wall`에 포함)가 빠진 것을 알려 줍니다.

바꾸면서 정보가 줄어듭니다. `Nack`과 "아직 준비 안 됨"을 하나로 묶었으므로, 주소를 잘못 적어 생긴 `Nack`도 `NotReady`로 보입니다. 원인을 로그에 남겨야 하면 [Part 3-06의 `ErrorContext`](/blog/embedded/embedded-cpp/part3-06-error-handling-patterns#결정-3--맥락은-모듈-경계에서-한-번)처럼 원래 오류를 함께 담습니다.

## 체인과 if 중 고르기

크기로는 한쪽이 늘 유리하지 않습니다. 네 단계의 함수를 다른 파일에 두고 앞의 두 방식을 Cortex-M4용으로 컴파일하니(Arm GNU 14.2, `-Os -mfloat-abi=hard -mfpu=fpv4-sp-d16`) 둘 다 84바이트였습니다. `sensor.h`처럼 단계가 `inline`이면 본문이 섞여 `if`가 116바이트, 체인이 96바이트로 달라집니다. 어느 쪽이든 자기 코드로 재 봅니다. 다만 최적화를 줄인 `-Og`에서는 `transform()`과 `and_then()`의 일부가 별도 함수로 남아, 디버거로 한 줄씩 따라가기가 번거롭습니다.

| 상황 | 고를 것 |
| --- | --- |
| 앞 단계의 값 하나만 다음 단계로 넘어감 | 체인 |
| 뒤 단계에서 앞의 값 여러 개가 필요함 | `if`. 체인으로 쓰면 람다가 겹침 |
| 실패마다 정리할 일이 다름(전원 끄기, 버스 풀기) | `if`, 또는 소멸자가 정리하는 객체와 체인 |
| 단계마다 로그를 남기거나 재시도함 | `if`나 반복문 |
| 오류 타입만 바꿈 | `transform_error()` 하나 |

온도와 압력을 둘 다 읽어야 하는 경우가 두 번째 줄입니다. 이때는 `if`가 읽기 쉽습니다.

```cpp
Result<Weather> read_weather() {
    const auto t = read_temperature();
    if (!t) return std::unexpected(t.error());    // pressure is not read at all
    const auto p = read_pressure();
    if (!p) return std::unexpected(p.error());
    return Weather{*t, *p};
}
```

두 결과를 인자로 받는 `combine(read_temperature(), read_pressure())`를 만들면 더 짧지만 동작이 다릅니다. 인자는 함수가 시작되기 전에 모두 계산되므로, 온도가 실패해도 압력을 읽습니다. 어느 쪽을 먼저 읽을지도 정해져 있지 않습니다.

## sizeof와 가용성

상자는 값과 오류 중 큰 쪽에 상태 표시와 정렬용 빈칸을 더한 크기입니다. Cortex-M4의 GCC 14.2에서 2바이트 오류를 쓰면 `expected<float, Error>`는 8바이트, `expected<void, Error>`는 4바이트입니다. 값은 상자 안에 있으므로 상자 자체는 힙을 쓰지 않습니다. `expected<std::string, Error>`라면 안의 문자열은 여전히 할당할 수 있습니다. 큰 구조체를 담으면 그 크기만큼 스택을 씁니다. 큰 버퍼는 호출하는 쪽이 넘겨주고 결과로는 길이만 돌려줍니다. `std::unique_ptr`처럼 복사할 수 없는 값은 성공을 확인한 뒤 `auto p = *std::move(r);`로 옮겨 꺼냅니다.

C++23 모드라도 표준 라이브러리가 오래됐으면 없습니다. 이어 쓰는 함수까지 있는지는 기능 매크로로 확인합니다.

```cpp
#include <expected>
#if !defined(__cpp_lib_expected) || __cpp_lib_expected < 202211L
#error "std::expected with and_then() is required"
#endif
```

C++17 프로젝트라면 [Part 3-05의 `tl::expected`](/blog/embedded/embedded-cpp/part3-05-no-exception-design#패턴-4--tlexpected-c11-이후)를 봅니다.

## 자주 보는 함정

앞의 두 함정은 다음 파일로 확인합니다.

```cpp title="traps.cpp"
#include <cstdio>
#include <expected>
enum class Error { NotReady };
int slow_default() { std::printf("slow_default() ran\n"); return 0; }
int main() {
    std::expected<int, Error> r = 42;
    std::printf("value_or: %d\n", r.value_or(slow_default()));
    std::printf("bool %d, == true %d\n", static_cast<bool>(r), r == true);
}
```

```text
$ g++-16 -std=c++23 -fno-exceptions -Wall -Wextra traps.cpp -o traps && ./traps
slow_default() ran
value_or: 42
bool 1, == true 0
```

### 1. `value_or()`에 비싼 기본값 넣기

값 42가 있는데도 `slow_default()`가 실행됐습니다. 인자는 함수를 부르기 전에 계산되기 때문입니다. 기본값을 얻으려고 플래시를 읽거나 센서를 부른다면 `or_else()`나 `if`로 씁니다. 상수라면 상관없습니다.

### 2. `r == true`로 성공 확인하기

`==`는 담긴 값과 비교합니다. 42는 1이 아니므로 거짓입니다. `if (r)`나 `r.has_value()`를 씁니다. `expected<bool, E>`라면 더 헷갈립니다. `if (r)`는 "읽는 데 성공했나"이고 `*r`가 읽은 값입니다.

### 3. 예외를 끈 펌웨어에서 value()를 부르기

오류 상태에서 `value()`를 부르면 표준은 예외를 던집니다. `-fno-exceptions`에서는 프로그램이 멈춥니다. 보드에서 멈춘 자리를 찾는 법은 [Part 3-05](/blog/embedded/embedded-cpp/part3-05-no-exception-design#예외를-끄면-실패는-어디로-가나)에 있습니다. 확인한 뒤 `*r`를 씁니다.

### 4. 결과를 버리기

`start();`만 적으면 실패가 사라집니다. 클래스에 `[[nodiscard]]`가 붙었는지는 라이브러리 버전마다 달라 경고가 안 나올 수 있습니다. 버리면 안 되는 함수에는 직접 붙입니다([Part 3-05의 비교](/blog/embedded/embedded-cpp/part3-05-no-exception-design#결과를-버린-호출을-빌드로-막기)). 받아 놓고 확인하지 않는 것은 이 표시로도 잡지 못합니다.

### 5. 람다에 큰 객체를 복사해 넣기

`and_then([config](auto raw) { … })`처럼 캡처하면 `config`를 통째로 복사합니다. 이 체인 안에서만 쓰고 끝나므로 `[&config]`로 충분합니다. 람다를 저장해 두고 나중에 부른다면 참조로 잡으면 안 됩니다.

## 정리

1. 실패할 수 있는 단계는 `and_then()`, 실패하지 않는 단계는 `transform()`으로 잇습니다.
2. 오류 타입이 다르면 경계에서 `transform_error()`로 한 번 바꿉니다.
3. `or_else()`로 복구한다면 그 뒤에 어떤 단계가 남았는지 보고, 대신 쓴 값이라는 표시를 결과에 넣습니다.
4. 앞 단계의 값이 여러 개 필요하거나 단계마다 할 일이 다르면 `if`로 씁니다.
5. 값이 이상하면 단계마다 이름을 찍어 봅니다. 어느 단계가 실행됐는지 보이면 복구가 일찍 일어났는지, 건너뛴 단계가 있는지 바로 드러납니다.

## 1차 자료

- [C++ 초안, expected](https://eel.is/c++draft/expected) — 네 함수의 조건과 반환 타입, `value()`의 예외
- [C++ 초안, expr.call](https://eel.is/c++draft/expr.call) — 인자를 계산하는 순서
- [Rust `Result` 문서](https://doc.rust-lang.org/std/result/) — 같은 생각을 다른 이름(`and_then`, `map`, `map_err`)으로 쓴 예

## 관련 항목

- [Part 3-05: No-Exception 설계](/blog/embedded/embedded-cpp/part3-05-no-exception-design) — 오류 코드, `optional`, `expected`의 크기와 명령 수 비교
- [Part 3-06: 에러 처리 정책](/blog/embedded/embedded-cpp/part3-06-error-handling-patterns) — 재시도 횟수와 치명적 오류의 기록
- [Part 1-08: C++ 표준 선택](/blog/embedded/embedded-cpp/part1-08-cpp-standard-choice) — C++23을 켜기 전에 확인할 것

## 다음 글

[Part 3-08: No-RTTI 설계](/blog/embedded/embedded-cpp/part3-08-no-rtti-design) — `-fno-rtti`를 켜면 `dynamic_cast`가 컴파일되지 않습니다. 가상 함수, 종류 번호, `std::variant`로 바꾸고, 새 드라이버가 조용히 빠지지 않는 방식을 고릅니다.
