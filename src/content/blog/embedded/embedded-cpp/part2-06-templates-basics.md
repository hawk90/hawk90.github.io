---
title: "임베디드 Templates 기초 — 타입 안전과 코드 재사용 분석"
slug: "embedded/embedded-cpp/part2-06-templates-basics"
date: 2026-04-29T09:14:00
description: "UART용 링 버퍼를 복사해 크기만 100으로 바꿨더니 세 개밖에 들어가지 않습니다. 원본 하나가 타입과 크기를 인자로 받는 템플릿으로 바꾸고 잃어버린 조건을 static_assert로 적습니다. 함수 템플릿·헤더 배치·오류 읽는 법·코드 크기까지 이어서 봅니다."
series: "Embedded C++ for Real Systems"
seriesOrder: 14
tags: [cpp, embedded, templates, generic, type-safe, instantiation]
type: tech
topics: ["embedded"]
---

## 한 줄 요약

> **템플릿은 타입이나 크기만 다른 코드를 컴파일러가 대신 복사하게 하는 문법입니다.** 손으로 복사할 때와 달리 원본이 하나라서, 고칠 곳도 지켜야 할 조건을 적을 곳도 한 군데입니다. 실행 중에 드는 비용은 손으로 복사한 것과 같고, 플래시도 똑같이 복사한 만큼 듭니다.

## 어떤 문제를 푸는가

UART 수신에 쓰던 링 버퍼가 있습니다. 256바이트를 담고 잘 동작합니다. 로그를 모아 둘 버퍼도 필요해서 파일을 복사한 뒤 원소의 타입과 크기만 바꿨습니다.

```cpp title="copied.cpp"
#include <cstdint>
#include <cstdio>

#define LOG_SIZE 100                              // the UART copy of this file says 256
struct LogEntry { std::uint32_t time_ms; std::uint8_t code; };
static LogEntry buffer[LOG_SIZE];
static unsigned head, tail;

bool log_push(LogEntry entry) {
    const unsigned next = (head + 1) & (LOG_SIZE - 1);
    if (next == tail) return false;               // full
    buffer[head] = entry;
    head = next;
    return true;
}
int main() {
    int stored = 0;
    while (log_push({0, 1})) ++stored;
    std::printf("stored %d of %d\n", stored, LOG_SIZE);
}
```

```text
$ g++-16 -std=c++17 -Wall -Wextra copied.cpp -o copied && ./copied
stored 3 of 100
```

100개짜리 버퍼에 세 개만 들어갑니다. 범인은 `& (LOG_SIZE - 1)`입니다. 이 식은 크기가 2의 거듭제곱일 때만 "끝에 닿으면 처음으로"라는 뜻이 됩니다. 256이면 마스크가 255(`1111 1111`)라 모든 비트가 살지만, 100이면 99(`0110 0011`)라 가운데 비트가 지워집니다. 네 번째로 넣을 때 다음 위치가 `4 & 99`, 곧 0이 되어 버퍼가 찼다고 판단합니다.

원본에는 "2의 거듭제곱이어야 한다"는 조건이 있었지만 코드에 적혀 있지 않았습니다. 복사할 때 따라오지 않은 것입니다. 이 실수만 막으려면 복사한 파일에 `static_assert` 한 줄을 적어도 됩니다. 그래도 복사본이 셋이면 고칠 곳은 셋입니다. 하나로 합치자니 C에서 쓰는 방법에는 저마다 빈틈이 있습니다.

| 방법 | 빈틈 |
| --- | --- |
| 함수를 통째로 만드는 매크로 | 만들어진 코드가 모두 매크로를 쓴 한 줄에 놓여, 디버거로 따라가기 어려움 |
| `void*`와 원소 크기를 넘김 | 다른 타입의 주소를 넘겨도 컴파일됨 |
| 파일을 복사 | 고칠 때 모든 복사본을 찾아야 함 |

`MAX(a, b)`처럼 식을 만드는 매크로에는 다른 함정이 있습니다. `MAX(i++, 3)`은 `i++`을 두 번 계산할 수 있습니다.

C++의 템플릿은 셋째 방법을 컴파일러에게 시킵니다. 원본은 하나만 두고, 지켜야 할 조건도 거기에 한 번 적습니다.

## 함수 템플릿

작은 것부터 봅니다. 값을 범위 안으로 자르는 함수입니다.

```cpp
template <typename T>
T limit(T value, T low, T high) {
    if (value < low) return low;
    if (value > high) return high;
    return value;
}

limit(1.5f, 0.0f, 1.0f);                          // T is float
```

`template <typename T>`는 "`T` 자리에 들어갈 타입은 나중에 정한다"는 뜻입니다. 이 코드만으로는 기계어가 만들어지지 않습니다. `limit(1.5f, 0.0f, 1.0f)`처럼 부르면 컴파일러가 인자를 보고 `T`를 `float`으로 정하고, `T`를 모두 `float`으로 바꾼 함수를 만듭니다. 이 일을 **인스턴스화(instantiation)**, 만들어진 함수 하나를 인스턴스라고 합니다.

인스턴스는 그 타입으로 직접 쓴 함수와 같습니다. 두 값을 더하는 `add<T>`를 `int`와 `float`으로 만들어 Cortex-M4용 명령을 보면 각각 한 줄과 복귀 명령뿐입니다.

```text
<int add<int>(int, int)>:            <float add<float>(float, float)>:
    add   r0, r1                         vadd.f32  s0, s0, s1
    bx    lr                             bx        lr
```

이 글의 Cortex-M4 결과는 Arm GNU Toolchain 14.2.Rel1에서 `-mcpu=cortex-m4 -mthumb -mfloat-abi=hard -mfpu=fpv4-sp-d16 -std=c++17 -Os -fno-exceptions -fno-rtti`로 나온 것입니다.

### 인자마다 타입이 다르면 멈춥니다

ADC 값을 PWM 범위로 자르려고 부르면 처음 보는 오류가 나옵니다.

```cpp
std::uint16_t duty(std::uint16_t adc) { return limit(adc, 100, 4000); }
```

```text
clamp.cpp:14:17: error: no matching function for call to 'limit(uint16_t&, int, int)'
clamp.cpp:14:17: note:   deduced conflicting types for parameter 'T' ('short unsigned int' and 'int')
```

`adc`를 보면 `T`는 `uint16_t`이고, `100`을 보면 `int`입니다. 보통 함수라면 `uint16_t`를 `int`로 바꿔 불렀겠지만, `T`를 알아내는 동안에는 이런 변환을 하지 않습니다. 어느 타입으로 계산할지 직접 적습니다.

```cpp
return limit<int>(adc, 100, 4000);
```

`limit<std::uint16_t>`도 컴파일되지만 음수가 들어올 수 있는 자리라면 위험합니다. `-5`를 넘기면 `65531`로 바뀐 뒤에 비교합니다. 이 함수는 C++17의 `std::clamp`와 같으므로 실제 코드에서는 표준 것을 쓰고, 거기서도 `std::clamp<int>(...)`처럼 적습니다. 다만 `std::clamp`는 값이 아니라 참조를 돌려줍니다. 여기서는 변환하면서 생긴 임시 값을 가리키므로 결과를 `const auto&`로 받지 말고 `int`에 복사합니다.

## 클래스 템플릿으로 링 버퍼를 하나로 합칩니다

이제 링 버퍼입니다. 바뀌는 것은 원소의 타입과 크기이니 둘 다 템플릿 인자로 받습니다. 크기처럼 타입이 아니라 **값**을 받는 인자는 비타입 템플릿 매개변수(non-type template parameter)라고 부릅니다. 컴파일할 때 정해진 상수만 넣을 수 있습니다.

```cpp title="ring_buffer.h"
#pragma once
#include <cstddef>

template <typename T, std::size_t N>
class RingBuffer {
    static_assert(N > 1 && (N & (N - 1)) == 0, "N must be a power of two, 2 or more");
public:
    bool push(const T& value) {
        const std::size_t next = (head_ + 1) & kMask;
        if (next == tail_) return false;          // full
        buffer_[head_] = value;
        head_ = next;
        return true;
    }
    bool pop(T& value) {
        if (tail_ == head_) return false;         // empty
        value = buffer_[tail_];
        tail_ = (tail_ + 1) & kMask;
        return true;
    }
    static constexpr std::size_t capacity() { return N - 1; }
private:
    static constexpr std::size_t kMask = N - 1;
    T buffer_[N]{};
    std::size_t head_ = 0;
    std::size_t tail_ = 0;
};
```

복사할 때 잃어버린 조건을 `static_assert`로 적었습니다. 빌드를 멈추는 것은 이 줄이고, 템플릿은 이 줄이 모든 크기에 적용되게 합니다. 크기에 100을 적으면 이렇게 나옵니다.

```text
ring_buffer.h: In instantiation of 'class RingBuffer<LogEntry, 100>':
ring_test.cpp:7:27:   required from here
ring_buffer.h:6:42: error: static assertion failed: N must be a power of two, 2 or more
```

나머지는 원래 코드와 같습니다. 가득 찬 것과 빈 것을 구별하려고 한 칸을 비워 두므로 실제로 담는 개수는 `N - 1`입니다.

![크기 4인 링 버퍼의 세 상태. 1, 2, 3을 넣으면 3번 칸을 비운 채 가득 찬다. 1을 꺼내면 tail이 1로 간다. 4를 3번 칸에 넣으면 head가 0으로 돌아가고, 0번 칸을 비운 채 다시 가득 찬다](/images/blog/embedded-cpp/diagrams/part2-06-ring-slots.svg)

`head`는 다음에 넣을 자리이고 `tail`은 다음에 꺼낼 자리입니다. 둘이 같으면 빈 것이고, `head`의 다음이 `tail`이면 가득 찬 것입니다. 네 칸짜리로 만들면 이 경계를 몇 줄로 시험할 수 있습니다. 템플릿으로 만든 덕분에 펌웨어의 256칸짜리와 같은 코드를 작은 크기로 시험하는 것입니다.

```cpp title="ring_test.cpp"
#include <cassert>
#include <cstdint>
#include "ring_buffer.h"

struct LogEntry { std::uint32_t time_ms; std::uint8_t code; };
#ifdef BAD_SIZE
RingBuffer<LogEntry, 100> logs;
#endif

int main() {
    RingBuffer<std::uint8_t, 4> rx;
    std::uint8_t byte = 0;
    assert(!rx.pop(byte));                                  // empty
    assert(rx.push(1) && rx.push(2) && rx.push(3));
    assert(!rx.push(4));                                    // full: one slot stays free
    assert(rx.pop(byte) && byte == 1);
    assert(rx.push(4));                                     // wraps around
    for (int expected = 2; expected <= 4; ++expected) assert(rx.pop(byte) && byte == expected);
    assert(!rx.pop(byte));

    RingBuffer<LogEntry, 64> logs;
    int stored = 0;
    while (logs.push({0, 1})) ++stored;
    assert(stored == 63 && logs.capacity() == 63);
}
```

이 버퍼는 한 흐름에서만 쓸 수 있습니다. 인터럽트가 넣고 메인 루프가 꺼낸다면 `head_`와 `tail_`을 다르게 다뤄야 합니다. [Part 4-04](/blog/embedded/embedded-cpp/part4-04-lock-free-container#spsc-ring-buffer--가장-기본)에서 바꿉니다. `T`에도 조건이 있습니다. 칸을 모두 미리 만들어 두므로 기본 생성과 복사 대입이 되는 타입이어야 합니다.

### 크기가 다르면 다른 타입입니다

`RingBuffer<std::uint8_t, 64>`와 `RingBuffer<std::uint8_t, 256>`은 이름만 비슷할 뿐 서로 상관없는 클래스입니다. 64칸짜리를 받는 함수에 256칸짜리를 넘길 수 없습니다. 크기를 멤버에 저장하지 않아도 되고 마스크가 상수가 되는 대신 치르는 값입니다.

크기와 상관없이 받고 싶다면 함수도 템플릿으로 만들거나(`template <std::size_t N> void drain(RingBuffer<std::uint8_t, N>&)`), 필요한 바이트만 포인터와 개수로 넘깁니다.

플래시도 따로 듭니다. `push()`와 `pop()`의 크기를 더해 보았습니다.

| 인스턴스 | `push()` + `pop()` |
| --- | ---: |
| `RingBuffer<std::uint8_t, 64>` | 60 B |
| `RingBuffer<std::uint8_t, 256>` | 66 B |
| `RingBuffer<LogEntry, 64>` | 92 B |

파일을 세 번 복사했을 때와 같은 양입니다. 함수가 이만큼 작으면 신경 쓸 일이 아닙니다. 수백 바이트짜리 함수를 여러 타입으로 부를 때는 [Part 2-07](/blog/embedded/embedded-cpp/part2-07-templates-cost)의 방법으로 공통 부분을 떼어 냅니다.

## 템플릿은 헤더에 둡니다

보통 함수처럼 선언은 `send.h`에, 정의는 `send.cpp`에 두면 컴파일은 되고 링크에서 멈춥니다.

```cpp
// send.h
template <typename T> void send(T value);

// send.cpp
#include "send.h"
template <typename T> void send(T) {}

// main.cpp
#include "send.h"
int main() { send(1); }
```

```text
main.cpp:(.text.startup+0x4): undefined reference to `void send<int>(int)'
```

컴파일러는 `.cpp` 파일을 하나씩 따로 봅니다. `main.cpp`를 볼 때는 `send<int>`가 필요한 것을 알지만 본문이 없고, `send.cpp`를 볼 때는 본문이 있지만 `int`로 부른다는 것을 모릅니다. 그래서 아무도 `send<int>`를 만들지 않습니다.

정의까지 헤더에 두면 됩니다. 여러 파일이 같은 인스턴스를 만들어도 링커가 하나만 남깁니다. 쓸 타입이 몇 개로 정해져 있다면 정의를 `.cpp`에 두고 `template void send<int>(int);`처럼 만들 것을 직접 적을 수도 있습니다. 이것을 명시적 인스턴스화(explicit instantiation)라고 합니다.

## 임베디드 — GPIO 추상화

값을 받는 인자에는 레지스터 주소도 넣을 수 있습니다. STM32F4의 GPIOA(`0x40020000`) 5번 핀을 켜는 예이고, 보드에서 돌리지는 않고 컴파일한 명령만 봅니다.

```cpp title="gpio.cpp"
#include <cstdint>
template <std::uintptr_t Port, unsigned Pin>
struct Gpio {
    static_assert(Pin < 16, "pin must be 0..15");
    static void set() { *reinterpret_cast<volatile std::uint32_t*>(Port + 0x18) = 1u << Pin; }   // BSRR
};
using Led = Gpio<0x40020000, 5>;
void on() { Led::set(); }
#define LED_ON() (*(volatile std::uint32_t*)0x40020018u = 1u << 5)
void on_macro() { LED_ON(); }
```

`on()`과 `on_macro()`는 같은 명령이 됩니다.

```text
    ldr   r3, [pc, #4]      @ 0x40020000
    movs  r2, #32           @ 1 << 5
    str   r2, [r3, #24]     @ BSRR
    bx    lr
```

포트와 핀이 타입에 들어 있으니 객체도, 저장할 멤버도 없습니다. 매크로와 다른 점은 둘입니다. 핀 번호에 16을 적으면 `Led::set()`을 부르는 곳에서 빌드가 멈춥니다. `using` 줄만으로는 클래스를 만들지 않으므로 아직 멈추지 않습니다. 그리고 `Led`를 다른 템플릿에 타입으로 넘길 수 있습니다. 입력과 출력을 나누고 보드마다 핀을 바꾸는 방법은 [Part 5-02](/blog/embedded/embedded-cpp/part5-02-gpio-abstraction)에서 만듭니다.

## 인자의 개수도 정하지 않을 수 있습니다

`printf`는 형식 문자와 값이 맞지 않아도 컴파일됩니다. `printf("%d", 1.5f)`는 미정의 동작이고, 경고를 끄면 아무 말이 없습니다. 형식 문자 대신 타입을 보고 고르게 하면 이런 짝 맞추기가 사라집니다.

```cpp title="log.cpp"
#include <cstdint>
#include <cstdio>

void put(const char* text) { std::printf("%s", text); }       // a UART driver on the board
void put(int value) {
    char text[12];
    std::snprintf(text, sizeof text, "%d", value);
    put(text);
}
void put(bool value) { put(value ? "true" : "false"); }

template <typename... Args>
void log(const Args&... args) {
    (put(args), ...);                             // put(first), put(second), ...
    put("\n");
}

int main() {
    const std::uint8_t channel = 3;
    log("channel ", channel, ": ", -40, " mV, valid ", true);
#ifdef FLOAT
    log("volts ", 1.5f);
#endif
#ifdef UNSIGNED
    log("ticks ", std::uint32_t{7});
#endif
}
```

```text
$ g++-16 -std=c++17 -Wall -Wextra log.cpp -o log && ./log
channel 3: -40 mV, valid true
```

`typename... Args`는 타입을 몇 개든 받는다는 뜻입니다. `(put(args), ...)`는 C++17의 fold expression으로, 인자마다 `put()`을 왼쪽부터 차례로 부르는 코드로 펼쳐집니다. 타입마다 다른 일은 템플릿이 아니라 **보통 함수 오버로드**인 `put()`이 합니다.

준비하지 않은 타입을 넘기면 어떻게 될까요. `-DUNSIGNED`를 주고 Arm 툴체인으로 컴파일해 `uint32_t`를 넘겼습니다. PC에서는 `long unsigned int` 자리에 `unsigned int`가 나옵니다.

```text
log.cpp:25:8:   required from here
log.cpp:14:9: error: call of overloaded 'put(const long unsigned int&)' is ambiguous
```

`int`로도 `bool`로도 바꿀 수 있어서 고르지 못했습니다. `-DFLOAT`로 `1.5f`를 넘겨도 같은 이유로 멈춥니다. 멈춰 준 것은 운이 좋았기 때문입니다. `put(bool)`이 없었다면 남은 `put(int)`가 둘 다 받아서, `1.5f`는 `1`로 찍힙니다. 변환을 아예 막으려면 나머지를 받는 템플릿을 지워 둡니다.

```cpp
template <typename T> void put(T) = delete;       // only the overloads above are allowed
```

이 줄은 `put(bool)`과 `log()` 사이에 둡니다. `log()` 뒤에 두면 `log()`가 보지 못합니다. 맨 위에 두면 `put(int)` 안의 `put(text)`까지 막힙니다. `text`는 `char` 배열이라, `const char*`를 받는 함수보다 `T`가 `char*`인 이 템플릿이 더 잘 맞기 때문입니다. 이제 `uint8_t`인 `channel`도 `int(channel)`로 바꿔 넘겨야 합니다.

C++20의 `std::format`은 같은 일을 하는 표준 함수입니다. `std::format("{:d}", 1.5f)`처럼 형식과 값이 맞지 않으면 컴파일이 멈춥니다. 펌웨어에는 큽니다. 앞의 플래그에서 표준만 C++20으로 바꾸고 `--gc-sections`로 링크했을 때, `1.5`와 `7`을 찍는 프로그램의 `text`가 `std::printf`로는 32,744바이트, `std::format`으로는 551,232바이트였습니다.

`float`을 `snprintf`의 `%f`로 찍는 오버로드를 더한다면 라이브러리 설정을 먼저 확인합니다([Part 1-03](/blog/embedded/embedded-cpp/part1-03-runtime-requirements)).

## 타입마다 다른 값이 필요하면 특수화합니다

통신 메시지마다 번호를 붙인다고 합시다. 어떤 타입에는 어떤 값, 하는 식으로 짝을 적어 두려면 클래스 템플릿을 특수화(specialization)합니다. 특정 타입일 때 쓸 정의를 따로 적는 것입니다.

```cpp title="ids.cpp"
#include <cstdint>
struct Sample { std::int16_t value; };
struct Alarm { std::uint8_t code; };
struct Debug { int line; };

template <typename T> struct MessageId;                      // no definition: unknown types stop here
template <> struct MessageId<Sample> { static constexpr std::uint8_t value = 1; };
template <> struct MessageId<Alarm>  { static constexpr std::uint8_t value = 2; };

void send_header(std::uint8_t id);
template <typename T> void send(const T&) { send_header(MessageId<T>::value); }

void report() {
    send(Alarm{7});
#ifdef UNKNOWN
    send(Debug{12});
#endif
}
```

`MessageId`의 원래 템플릿은 선언만 있습니다. 번호를 정하지 않은 `Debug`를 보내면(`-DUNKNOWN`) 멈춥니다.

```text
ids.cpp:16:9:   required from here
ids.cpp:11:71: error: incomplete type 'MessageId<Debug>' used in nested name specifier
```

함수 템플릿도 특수화할 수 있지만 권하지 않습니다. 함수는 앞의 `put()`처럼 오버로드하면 되고, 특수화는 타입이 정확히 같을 때만 골라지기 때문입니다. `const char*`용으로 특수화한 함수에 `char` 배열을 넘기면 `T`가 `char*`로 정해져 그 특수화를 지나칩니다. 정수인지 실수인지처럼 **타입의 성질**에 따라 가르는 방법과, 값을 약속한 순서의 바이트로 만들어 보내는 방법은 [Part 2-09](/blog/embedded/embedded-cpp/part2-09-type-traits#약속한-바이트를-만드는-sendn)에서 다룹니다.

## 오류 메시지는 내 줄부터 찾습니다

템플릿 오류는 길고, 첫 줄이 내 코드가 아닐 때가 많습니다. `std::list`를 `std::sort`로 정렬하면 28줄이 나오는데, `error:`는 표준 라이브러리 안을 가리킵니다.

```text
sortlist.cpp:7:14:   required from here
.../bits/stl_algo.h:1906:50: error: no match for 'operator-' (operand types are 'std::_List_iterator<int>' and 'std::_List_iterator<int>')
```

다음 순서로 읽습니다.

1. **`required from here`** 앞의 줄 번호로 갑니다. 내가 쓴 줄은 여기입니다. Clang은 `requested here`라고 적습니다.
2. **`In instantiation of … [with T = …]`** 에서 `T`가 무엇으로 정해졌는지 봅니다. 생각한 타입이 아닐 때가 많습니다.
3. **`error:`** 에서 그 타입으로 무엇을 못 했는지 봅니다. 위에서는 두 반복자의 뺄셈입니다. `std::list`는 원소가 이어져 있지 않아 거리를 뺄셈으로 구하지 못하고, 그래서 `std::sort`를 쓸 수 없습니다. `samples.sort()`를 부릅니다.

내가 만드는 템플릿이라면 `RingBuffer`처럼 조건을 `static_assert`로 적어 두는 것이 읽는 사람을 가장 많이 돕습니다. C++20이라면 받을 타입의 조건을 [concept](/blog/embedded/embedded-cpp/part2-10-concepts)으로 적을 수 있습니다. 조건이 붙은 함수는 부른 줄에서 걸립니다. 같은 실수를 `std::ranges::sort(samples)`로 쓰면 출력은 29줄로 비슷하지만, 첫 `error:`가 내 파일의 `sortlist.cpp:5:22`를 가리킵니다.

## 언제 템플릿으로 만들까

| 상황 | 선택 |
| --- | --- |
| 타입이나 크기만 다른 자료 구조가 둘 이상 | 클래스 템플릿, 조건은 `static_assert` |
| 타입마다 하는 일이 다름 | 함수 오버로드 |
| 타입마다 정해진 값이 다름 | 클래스 템플릿의 특수화 |
| 길이만 다른 배열을 받음 | 템플릿 없이 포인터와 개수, C++20이면 `std::span` |
| 실행 중에 구현이 바뀜 | 가상 함수. 템플릿은 컴파일할 때 정해짐 |
| 쓰는 타입이 하나뿐 | 템플릿으로 만들지 않음. 둘째가 필요할 때 바꿈 |

가상 함수와 템플릿을 한 함수에 함께 쓸 수는 없습니다. `template <class T> virtual void f(T);`는 `templates may not be 'virtual'`로 멈춥니다. 가상 함수 표에는 칸이 정해져 있어야 하는데, 몇 가지 타입으로 부를지 미리 알 수 없기 때문입니다.

C++14부터는 `[](auto value) { … }`처럼 람다의 매개변수에, C++20부터는 보통 함수의 매개변수에도 `auto`를 적을 수 있습니다. 템플릿을 줄여 쓴 것이라 부른 타입마다 인스턴스가 생기는 것은 같습니다. 다만 `auto`는 매개변수마다 따로 타입이 정해집니다. `limit(auto value, auto low, auto high)`로 적으면 세 타입이 달라도 앞에서 본 오류 없이 컴파일되므로, 같은 타입이어야 한다면 `template <typename T>`로 적습니다.

## 정리

- 복사해서 타입이나 크기만 바꾸고 있다면 템플릿으로 만들 때입니다. 원본이 기대던 조건을 `static_assert`로 함께 옮깁니다.
- 부른 타입과 크기마다 함수가 따로 생깁니다. 실행 비용은 직접 쓴 것과 같고 플래시는 그만큼 듭니다.
- 정의는 헤더에 둡니다. `undefined reference`에 `<int>` 같은 타입이 보이면 정의가 `.cpp`에 있는지 확인합니다.
- 오류는 `required from here`가 가리키는 내 줄부터 읽습니다.

## 참고 자료

- C++17 표준 초안 N4659: [\[temp.inst\]](https://timsong-cpp.github.io/cppwp/n4659/temp.inst) — 인스턴스가 만들어지는 때, [\[temp.deduct.call\]](https://timsong-cpp.github.io/cppwp/n4659/temp.deduct.call) — 인자에서 `T`를 알아내는 규칙, [\[temp.mem\]](https://timsong-cpp.github.io/cppwp/n4659/temp.mem) — 멤버 템플릿은 가상 함수가 될 수 없음, [\[expr.prim.fold\]](https://timsong-cpp.github.io/cppwp/n4659/expr.prim.fold)
- [STMicroelectronics RM0090](https://www.st.com/resource/en/reference_manual/rm0090-stm32f407-advanced-armbased-32bit-mcus-stmicroelectronics.pdf) — GPIO의 `BSRR` 오프셋

## 관련 항목

- [Part 2-08: CRTP 패턴 분석](/blog/embedded/embedded-cpp/part2-08-static-polymorphism) — 기반 클래스를 템플릿으로 만들어 가상 함수 없이 구현을 나누는 방법
- [Part 2-09: Type Traits](/blog/embedded/embedded-cpp/part2-09-type-traits) — 받은 타입의 성질을 묻고 막는 방법
- [Part 2-10: C++20 Concepts](/blog/embedded/embedded-cpp/part2-10-concepts) — 받을 타입의 조건에 이름 붙이기

## 다음 글

[Part 2-07: Template 비용](/blog/embedded/embedded-cpp/part2-07-templates-cost) — 인스턴스가 늘어 플래시가 커질 때 무엇이 커졌는지 찾고 줄이는 방법을 봅니다.
