---
title: "Type Traits 임베디드 활용 — SFINAE·is_pod·컴파일 타임 검사"
slug: "embedded/embedded-cpp/part2-09-type-traits"
date: 2026-04-29T09:17:00
description: "아무 타입이나 받아 UART로 보내는 함수가 조용히 틀린 바이트를 내보내는 것을 Cortex-M4와 64비트 PC에서 비교하고, type traits로 컴파일러가 그 호출을 막게 만듭니다."
series: "Embedded C++ for Real Systems"
seriesOrder: 17
tags: [cpp, embedded, type-traits, sfinae, enable-if, compile-time]
type: tech
topics: ["embedded"]
---

## 한 줄 요약

> **type traits는 컴파일러에게 타입의 성질을 묻는 질문입니다.** 컴파일러는 물은 것에만 답하므로, "복사해도 되나"를 통과한 타입도 상대가 읽을 수 없는 바이트를 내보냅니다. 물어야 할 것은 "약속한 바이트를 만들 수 있나"입니다. 어느 함수를 부를지 가르는 질문은 시그니처에, 틀렸을 때 이유를 말할 질문은 본문의 `static_assert`에 둡니다.

## 어떤 문제를 푸는가

센서 보드가 측정값을 UART로 보내고, PC 프로그램이 받습니다. 두 프로그램은 같은 헤더를 씁니다. 값의 종류가 자꾸 늘어서, 아무 타입이나 받아 메모리에 있는 바이트를 그대로 내보내는 함수 템플릿을 만들었습니다.

```cpp title="first.cpp"
#include <string.h>
#include "uart.h"

template <typename T> void send(T value) {
    uint8_t bytes[sizeof(T)];
    memcpy(bytes, &value, sizeof(T));
    uart_write(bytes, sizeof(T));
}

enum Mode { Off, Slow, Fast };
struct Sample { uint8_t id; float temperature; };

int main() {
    const uint16_t period = 250;
    const long total = 70000;
    const Mode mode = Fast;
    Sample sample;
    sample.id = 7;
    sample.temperature = 21.5f;
    put("period:"); send(period);
    put("\ntotal:"); send(total);
    put("\nmode:"); send(mode);
    put("\nsample:"); send(sample);
    put("\nname:"); send("pump");
    put("\n");
    return 0;
}
```

`uart_write()`는 바이트를 16진수로 찍는 대역입니다. 이 파일을 보드용과 PC용으로 각각 컴파일해 돌렸습니다. `first.cpp`만 `-Wall -Wextra`로 컴파일해도 경고가 없습니다. 받는 쪽도 같은 타입으로 읽을 테니, 두 줄이 같아야 통신이 됩니다.

```text
$ ./both.sh first.cpp
period:
    M4  fa 00
    PC  fa 00
total:   <-- differs
    M4  70 11 01 00
    PC  70 11 01 00 00 00 00 00
mode:   <-- differs
    M4  02
    PC  02 00 00 00
sample:   <-- differs
    M4  07 11 01 00 00 00 ac 41
    PC  07 00 00 00 00 00 ac 41
name:   <-- differs
    M4  48 02 00 08
    PC  a7 08 d5 02 01 00 00 00
```

맞게 나간 것은 `period` 하나입니다.

- **`total`과 `mode`는 크기가 다릅니다.** `long`과 `enum`의 크기는 컴파일러와 ABI(바이너리 수준의 약속)가 정합니다. PC가 `long`만큼 8바이트를 읽으면 다음 값의 앞 네 바이트까지 `total`로 읽고, 그 뒤는 모두 밀립니다.
- **`sample`에는 보낸 적 없는 값이 섞였습니다.** `id`와 `temperature` 사이의 `11 01 00`은 패딩(padding), 곧 정렬을 맞추려고 비워 둔 세 바이트입니다. 채우지 않은 자리라, 앞서 같은 스택 자리를 쓴 `total`의 `11 01 00`이 그대로 나갔습니다. 최적화를 끈 디버그 빌드에서는 0으로 보일 수도 있습니다.
- **`name`은 글자가 아니라 주소입니다.** `"pump"`는 `const char*`로 넘어가고, `48 02 00 08`은 그 글자가 있는 플래시 주소 `0x08000248`입니다. PC에게는 뜻이 없는 숫자입니다.

![Cortex-M4와 64비트 PC에서 같은 값이 차지하는 바이트. long은 4바이트와 8바이트, enum은 1바이트와 4바이트다. Sample은 양쪽 8바이트지만 가운데 3바이트가 패딩이고, M4의 패딩에는 total의 11 01 00이 남아 있다](/images/blog/embedded-cpp/diagrams/part2-09-same-value-bytes.svg)

두 기계 모두 낮은 바이트부터 저장하므로 이 차이는 엔디안(endian) 때문이 아닙니다. 크기와 배치의 문제입니다.

이 글의 질문은 이것입니다. **넘기면 안 되는 타입을 넘겼을 때, 컴파일러가 언제 어떻게 막게 할까.** 먼저 흔히 쓰는 검사 하나를 붙여 보고 왜 이 네 값을 다 통과시키는지 봅니다. 그다음 숫자, 구조체, 목록 순서로 보내는 함수를 다시 만들면서 필요한 도구를 하나씩 꺼냅니다. trait의 이름만 찾으러 왔다면 [표](#trait-찾아보기)로 건너가도 됩니다. 함수 템플릿이 낯설면 [Part 2-06](/blog/embedded/embedded-cpp/part2-06-templates-basics#함수-템플릿)을 먼저 봅니다.

## 실험 준비

준비물은 [Part 1-03의 실험 준비](/blog/embedded/embedded-cpp/part1-03-runtime-requirements#실험-준비)와 같습니다. Arm GNU Toolchain 14.2.Rel1(GCC 14.2.1)을 `PATH` 앞에 두고 QEMU 11.2.0의 Cortex-M4 보드 모델에서 실행합니다. 그 글의 `board.h`, `board.cpp`, `port.cpp`, `run.sh`와 [Part 1-07](/blog/embedded/embedded-cpp/part1-07-linker-scripts#링커-스크립트-예시--sram과-ccm을-분리하기)의 `memory.ld`를 새 폴더에 복사하고, 이 글의 파일도 같은 곳에 둡니다. 스크립트에는 `chmod +x *.sh`를 한 번 실행합니다.

```cpp title="uart.h"
#pragma once
#include <stddef.h>
#include <stdint.h>
#include "board.h"

// Stand-in for a UART or flash driver: prints each byte in hex.
inline void uart_write(const uint8_t* bytes, size_t count) {
    const char* const digits = "0123456789abcdef";
    for (size_t i = 0; i < count; ++i) {
        const char text[] = {' ', digits[bytes[i] >> 4], digits[bytes[i] & 15], 0};
        put(text);
    }
}
```

PC에서는 `board.cpp` 대신 다음 파일이 글자를 찍습니다.

```cpp title="host.cpp"
#include <stdio.h>
#include "board.h"
void put(const char* s) { fputs(s, stdout); }
void put_num(const char* tag, uint32_t value, uint32_t base) {
    printf(base == 16 ? "%s%x\n" : "%s%u\n", tag, unsigned(value));
}
```

`both.sh`는 같은 소스를 양쪽에서 돌리고, 콜론이 있는 줄을 차례대로 짝지어 비교합니다. PC 컴파일러는 `CXX`로 바꿀 수 있습니다.

```bash title="both.sh"
#!/bin/bash
# usage: ./both.sh source.cpp [options]     run on the Cortex-M4 model and on this PC, then compare
./run.sh nano "$@" > m4.log 2>&1 || { cat m4.log; exit 1; }
grep -a ':' m4.log > m4.txt
"${CXX:-g++}" -std=c++17 -Os host.cpp "$@" -o pc.out && ./pc.out > pc.txt || exit 1
paste -d '|' m4.txt pc.txt | awk -F '|' '
  { name = $1; sub(/:.*/, "", name); sub(/^[^:]*: */, "", $1); sub(/^[^:]*: */, "", $2)
    print name ":" ($1 == $2 ? "" : "   <-- differs"); print "    M4  " $1; print "    PC  " $2 }'
```

이 글의 PC는 arm64 macOS와 Clang 23.1.8입니다. 주소와 패딩은 돌릴 때마다 다를 수 있지만 크기는 같습니다. 같은 64비트라도 Windows의 `long`은 4바이트입니다. 아래에서 오류 메시지를 실을 때는 소스를 되풀이하는 줄을, 실행 결과를 실을 때는 `run.sh`가 찍는 크기 두 줄과 `exit=0`을 뺐습니다.

## 첫 검사가 다 통과시킵니다

`memcpy`로 복사하는 함수에 붙일 검사로는 `std::is_trivially_copyable`이 먼저 떠오릅니다. 바이트로 복사해도 되는 타입인지 묻는 trait입니다. 뒤에 `_v`를 붙이면 답이 `bool` 상수로 나오고, `static_assert`는 그 상수가 `false`일 때 컴파일을 멈춥니다. `std::string`을 넘겨 봅니다.

```cpp title="gate.cpp"
#include <string.h>
#include <string>
#include <type_traits>
#include "uart.h"

template <typename T> void send(T value) {
    static_assert(std::is_trivially_copyable_v<T>, "send() copies raw bytes");
    uint8_t bytes[sizeof(T)];
    memcpy(bytes, &value, sizeof(T));
    uart_write(bytes, sizeof(T));
}
int main() {
    put("name:  "); send(std::string("pump"));
    return 0;
}
```

```text
$ ./run.sh nano gate.cpp
gate.cpp: In instantiation of 'void send(T) [with T = std::__cxx11::basic_string<char>]':
gate.cpp:13:25:   required from here
gate.cpp:7:24: error: static assertion failed: send() copies raw bytes
gate.cpp:7:24: note: 'std::is_trivially_copyable_v<std::__cxx11::basic_string<char> >' evaluates to false
```

읽을 곳은 셋입니다. `[with T = ...]`가 어떤 타입이었는지, `required from here`가 **내가 고칠 줄**이 어디인지, `error:`가 어느 약속을 어겼는지 알려 줍니다. 검사를 지우면 경고 없이 빌드되고, 글자만이 아니라 RAM 주소까지 든 24바이트, 곧 `std::string` 객체의 속이 그대로 나갑니다.

이 검사는 컴파일러가 `send<std::string>`의 본문을 만들 때 돕니다. 템플릿은 부른 타입마다 본문이 따로 만들어집니다. [Part 2-06](/blog/embedded/embedded-cpp/part2-06-templates-basics#함수-템플릿)에서 본 인스턴스화(instantiation)이고, 오류 첫 줄의 `In instantiation of`가 이것입니다. 그래서 부르지 않은 타입은 검사하지 않습니다.

그런데 이 `static_assert`를 `first.cpp`에 넣어도 **다섯 값이 모두 통과합니다.** 표준이 이 성질로 약속하는 것은 하나뿐입니다. 바이트를 꺼냈다가 **같은 타입의 객체에** 되돌려 넣으면 값이 그대로라는 것입니다. 같은 프로그램 안에서의 복사만 말하고, 그 바이트를 다른 기계가 어떻게 읽을지는 말하지 않습니다.

비슷해 보이는 `std::has_unique_object_representations`(C++17)도 물어봅니다. 값이 같으면 바이트도 언제나 같은지 묻는 trait라, 패딩이 있으면 `false`입니다. 아래 파일은 `main()`이 없고, 한 줄이라도 틀리면 컴파일이 멈춥니다.

```cpp title="promises.cpp"
#include <stdint.h>
#include <type_traits>

enum Mode { Off, Slow, Fast };
struct Sample { uint8_t id; float temperature; };    // three bytes of padding
struct Label { const char* text; };                  // an address
struct Range { float low, high; };                   // no padding, no address

template <typename T> constexpr bool copyable = std::is_trivially_copyable_v<T>;
template <typename T> constexpr bool unique = std::has_unique_object_representations_v<T>;
constexpr bool m4 = sizeof(void*) == 4;              // false on the 64-bit PC

static_assert(copyable<Sample> && copyable<Label> && copyable<Mode> && copyable<long>);
static_assert(!unique<Sample>);                      // caught: padding
static_assert(!unique<Range>);                       // rejected too, yet it has no padding
static_assert(unique<Label> && unique<Mode> && unique<long>);     // not caught
static_assert(sizeof(Mode) == (m4 ? 1 : 4) && sizeof(long) == (m4 ? 4 : 8));
static_assert(std::is_same_v<int32_t, long> == m4);
```

```bash
arm-none-eabi-g++ -mcpu=cortex-m4 -mthumb -std=c++17 -c promises.cpp && echo ok
clang++ -std=c++17 -c promises.cpp && echo ok
```

| 틀린 바이트의 원인 | `is_trivially_copyable` | `has_unique_object_representations` |
| --- | --- | --- |
| 패딩 (`Sample`) | 통과 | **막음** |
| 포인터 (`Label`) | 통과 | 통과 |
| 기계마다 다른 크기 (`long`, `Mode`) | 통과 | 통과 |
| 문제없음 (`Range`) | 통과 | **막음** |

마지막 줄이 이상해 보이지만 trait는 맞게 답했습니다. `-0.0`과 `0.0`은 값이 같은데 바이트가 달라서, GCC와 Clang은 `float`이 든 타입에 모두 `false`를 줍니다. 패딩이 있는지 묻는 trait가 아닌 것입니다.

크기는 어떤 trait로도 잡히지 않습니다. 컴파일러는 지금 만드는 기계만 알고 상대 기계의 `long`은 모릅니다. `long`이라는 이름을 막는 것도 답이 아닙니다. 마지막 `static_assert`처럼 이 툴체인에서는 `int32_t`가 곧 `long`이라, 멀쩡한 `int32_t`까지 막힙니다.

`enum`이 M4에서 1바이트인 것도 ABI의 선택입니다. Arm의 규약 AAPCS32는 `enum`을 한 워드로 두는 방식과 값이 들어갈 가장 작은 정수로 두는 방식을 모두 허용하고, `arm-none-eabi` GCC는 뒤의 것을 씁니다. `enum Mode : uint8_t`처럼 기반 타입을 적으면 어디서나 1바이트입니다.

### `is_pod`는 두 질문을 섞은 이름입니다

옛 코드에는 이 자리에 `std::is_pod`가 있습니다. C++20부터 deprecated, 곧 쓰지 말라고 표시된 trait라서 `-std=c++20`으로 빌드하면 경고가 나옵니다.

```cpp title="pod.cpp"
#include <type_traits>
struct Settings { int a = 1; };
bool old_check = std::is_pod_v<Settings>;
```

```text
$ arm-none-eabi-g++ -std=c++20 -c pod.cpp
pod.cpp:3:23: warning: 'std::is_pod_v<Settings>' is deprecated: use 'is_standard_layout_v && is_trivial_v' instead [-Wdeprecated-declarations]
```

POD(Plain Old Data)는 trivial과 standard-layout이라는 두 조건을 묶은 말이었습니다. trivial은 생성과 복사에 따로 할 일이 없다는 뜻이고, standard-layout은 C 구조체처럼 배치된다는 뜻입니다. standard-layout이 되려면 가상 함수가 없고 멤버의 접근 권한이 모두 같아야 하는 등 조건이 몇 가지 있습니다. 표준에서 POD를 뺀 제안서 P0767R1은 POD라고 적던 자리를 지우거나 trivial로 바꿨습니다. 묶은 이름은 우리 질문에도 양쪽으로 틀립니다. 이 `Settings`는 멤버에 초기값을 적었을 뿐인데 `false`이고, 주소가 든 `Label`은 `true`입니다. 경고가 권하는 `is_trivial`도 C++26에서 deprecated이므로 그대로 따라 바꾸지 말고, 필요한 것을 골라 묻습니다.

| 하려는 일 | 물을 것 |
| --- | --- |
| `memcpy`로 복사 | `is_trivially_copyable` |
| `offsetof`로 멤버 위치 확인, C와 구조체 공유 | `is_standard_layout` |
| `memcmp`나 CRC로 같은지 비교 | `has_unique_object_representations` |
| 바이트 배치가 약속과 같은지 | `sizeof`와 `offsetof` |

### 구조체를 통째로 복사해도 되는 때

설정을 플래시에 저장했다가 같은 보드의 펌웨어가 다시 읽는 경우라면 통째로 복사하는 편이 간단합니다. 대신 위의 네 가지를 구조체 바로 아래에 적습니다.

```cpp title="layout.cpp"
#include <stddef.h>
#include <stdint.h>
#include <type_traits>

struct Settings {                                    // stored in flash as it is
    uint32_t magic;
    uint16_t period_ms;
    uint8_t sensor;
    uint8_t mode;
};
static_assert(std::is_trivially_copyable_v<Settings>, "memcpy must be allowed");
static_assert(std::is_standard_layout_v<Settings>, "offsetof must be allowed");
static_assert(std::has_unique_object_representations_v<Settings>, "no padding");
static_assert(sizeof(Settings) == 8 && offsetof(Settings, period_ms) == 4 &&
              offsetof(Settings, sensor) == 6 && offsetof(Settings, mode) == 7);
```

펌웨어를 새 컴파일러로 빌드하거나 누가 멤버를 끼워 넣어 배치가 바뀌면 여기서 멈춥니다. 포인터는 여전히 통과하니 멤버로 두지 않습니다. 이런 구조체를 상대 기계의 헤더와 함께 쓰는 패턴과 `packed`의 위험은 [Part 1-05](/blog/embedded/embedded-cpp/part1-05-abi-compatibility#공유-구조체를-검사하는-패턴)에 있습니다.

## 숫자: 보낼 바이트 수를 호출하는 쪽이 적습니다

메모리를 그대로 내보내는 대신, 약속한 바이트를 만들어 보냅니다. 크기는 trait가 알 수 없으니 호출하는 쪽이 `send<4>(total)`처럼 적고, 컴파일러에게는 대조만 맡깁니다. 정수, `enum`, 실수는 바이트를 만드는 방법이 다르므로 타입에 따라 갈라야 합니다.

### 평범한 `if`로는 갈라지지 않습니다

`enum`을 기반 타입의 정수로 바꿔 보내는 가지를 만들었습니다. `std::underlying_type_t<T>`는 `enum`의 기반 타입을 알려 줍니다. trait 가운데 `_t`로 끝나는 것은 `bool`이 아니라 타입을 돌려줍니다.

```cpp title="plain_if.cpp"
#include <type_traits>
#include "uart.h"
#ifdef RUNTIME_IF
#define IF if
#else
#define IF if constexpr
#endif
template <typename T> void send(T value) {
    IF (std::is_enum_v<T>) {
        send(static_cast<std::underlying_type_t<T>>(value));
    } else {
        uart_write(reinterpret_cast<const uint8_t*>(&value), sizeof(T));
    }
}
int main() {
    put("total:"); send(int32_t{70000});
    put("\n");
    return 0;
}
```

```text
$ ./run.sh nano plain_if.cpp -DRUNTIME_IF
.../type_traits: In substitution of '... std::underlying_type_t = ... [with _Tp = long int]':
plain_if.cpp:10:14:   required from 'void send(T) [with T = long int]'
plain_if.cpp:16:24:   required from here
.../type_traits:2723:11: error: no type named 'type' in 'struct std::underlying_type<long int>'
```

`int32_t`를 보낼 때 조건은 `false`이고 그 가지는 절대 실행되지 않습니다. 그래도 컴파일러는 `if`의 두 가지를 모두 `int32_t`로 채워 말이 되는지 검사하므로, 정수의 "기반 타입"을 찾다가 멈춥니다. 이런 오류는 라이브러리 줄에서 나므로 `required from`을 따라 내 파일의 줄을 찾습니다.

[Part 2-03](/blog/embedded/embedded-cpp/part2-03-constexpr-basics#if-constexpr-c17)에서 본 `if constexpr`(C++17)은 조건을 컴파일할 때 정하고, 버린 가지는 그 타입으로 만들지 않습니다. `RUNTIME_IF`를 빼면 `70 11 01 00`이 나옵니다. 주의할 점이 둘 있습니다.

- 템플릿 안에서만 이렇게 동작합니다. 보통 함수에서는 버린 가지에도 오류가 납니다.
- 버린 가지라도 문법은 맞아야 하고, `T`와 상관없는 이름은 있어야 합니다. 선언한 적 없는 `missing();`을 적으면 멈춥니다.

`typeid(T) == typeid(int)`로 비교하는 방법은 C++20까지 컴파일할 때의 조건으로 쓸 수 없고, `-fno-rtti`에서는 `cannot use 'typeid' with '-fno-rtti'`로 아예 컴파일되지 않습니다.

### 약속한 바이트를 만드는 `send<N>`

`if constexpr`로 정수, `enum`, 실수를 가르고, 남는 타입은 모두 거절하는 함수입니다. 앞으로의 예제가 이 헤더를 씁니다.

```cpp title="number.h"
#pragma once
#include <limits>
#include <string.h>
#include <type_traits>
#include "uart.h"

template <typename> constexpr bool always_false = false;

// Send a number as exactly N bytes, lowest byte first.
template <size_t N, typename T> void send(T value) {
    static_assert(sizeof(T) == N, "this type is not N bytes on this machine");
    if constexpr (std::is_same_v<std::remove_cv_t<T>, bool>) {
        static_assert(always_false<T>, "bool: send uint8_t{0} or uint8_t{1} instead");
    } else if constexpr (std::is_enum_v<T>) {
        send<N>(static_cast<std::underlying_type_t<T>>(value));
    } else if constexpr (std::is_integral_v<T>) {
        const auto bits = static_cast<std::make_unsigned_t<T>>(value);
        uint8_t bytes[N];
        for (size_t i = 0; i < N; ++i) bytes[i] = uint8_t(bits >> (8 * i));
        uart_write(bytes, N);
    } else if constexpr (std::is_floating_point_v<T> && (N == 4 || N == 8)) {
        static_assert(std::numeric_limits<T>::is_iec559, "not an IEEE 754 format");
        std::conditional_t<N == 4, uint32_t, uint64_t> bits;
        memcpy(&bits, &value, N);
        send<N>(bits);
    } else {
        static_assert(always_false<T>, "no wire format for this type");
    }
}
```

위에서부터 읽습니다. 첫 `static_assert`는 적은 크기와 실제 크기를 대조합니다. `enum`은 기반 타입의 정수로 바꿔 자기를 다시 부릅니다. 정수는 부호 없는 타입으로 바꾼 뒤 낮은 바이트부터 꺼냅니다. 메모리를 읽지 않고 값을 밀어서 만들므로, 기계의 엔디안과 상관없이 같은 순서로 나갑니다. 높은 바이트부터 보내기로 약속했다면 꺼내는 순서만 뒤집습니다. 실수는 IEEE 754 형식인지 확인하고, 비트를 같은 크기의 정수로 옮겨 보냅니다. `std::conditional_t`는 조건에 따라 두 타입 가운데 하나를 고릅니다.

나머지는 모두 마지막 `else`에서 막힙니다. 여기에 `static_assert(false, ...)`라고 적지 않은 까닭이 있습니다. C++20까지의 표준에서는 어떤 `T`로도 성공할 수 없는 가지를 컴파일러가 부르기도 전에 거절할 수 있습니다. `always_false<T>`는 `T`를 알아야 답이 나오므로 정말 이 가지에 왔을 때만 실패합니다. C++23에서 이 규칙이 바뀌어 `static_assert(false)`도 그 가지가 만들어질 때만 실패합니다. 이 글의 두 컴파일러는 `-std=c++17`에서도 그렇게 동작하지만, 옛 컴파일러까지 생각하면 `always_false<T>`가 안전합니다.

이제 도입의 값을 다시 보냅니다.

```cpp title="numbers.cpp"
#include "number.h"

enum Mode { Off, Slow, Fast };
int main() {
    const uint16_t period = 250;
    const long total = 70000;
    const Mode mode = Fast;
    put("period:"); send<2>(period);
    put("\ntemp:"); send<4>(21.5f);
    put("\ntotal:"); send<4>(total);
    put("\nmode:"); send<1>(mode);
#ifdef BAD_BOOL
    put("\nready:"); send<1>(true);
#endif
#ifdef BAD_NAME
    put("\nname:"); send<4>("pump");
#endif
    put("\n");
    return 0;
}
```

`./run.sh nano numbers.cpp`는 빌드되고 맞는 바이트를 냅니다. **멈추는 것은 PC 쪽입니다.**

```text
$ clang++ -std=c++17 host.cpp numbers.cpp
./number.h:11:19: error: static assertion failed due to requirement 'sizeof(long) == 4UL': this type is not N bytes on this machine
numbers.cpp:10:22: note: in instantiation of function template specialization 'send<4UL, long>' requested here
./number.h:11:29: note: expression evaluates to '8 == 4'
./number.h:11:19: error: static assertion failed due to requirement 'sizeof(Mode) == 1UL': this type is not N bytes on this machine
numbers.cpp:11:21: note: in instantiation of function template specialization 'send<1UL, Mode>' requested here
./number.h:11:29: note: expression evaluates to '4 == 1'
...
```

Clang은 `requested here`가 내 줄이고, 양쪽 값도 `8 == 4`로 보여 줍니다. 크기 차이는 한쪽 컴파일러만 보아서는 알 수 없지만, **같은 코드를 양쪽에서 컴파일하면** 어긋난 쪽이 멈춥니다. `number.h`만 함께 쓰는 것으로는 부족합니다. `send<4>(total)`이 보드용 `.cpp`에만 있으면 PC 컴파일러는 그 줄을 보지 못합니다. 그래서 크기를 적은 호출은 두 프로그램이 함께 쓰는 헤더에 두거나, 그 `.cpp`를 PC에서도 컴파일합니다. `long`을 `int32_t`로, `enum Mode`를 `enum Mode : uint8_t`로 고치면 양쪽이 같아집니다.

### `bool`은 왜 막았나

`bool`도 `is_integral`이 `true`라서, 따로 막지 않으면 정수 가지로 들어가 `make_unsigned_t<bool>`에서 알아보기 힘든 오류가 납니다. 막은 더 큰 이유는 받는 쪽에 있습니다. 상대가 "준비됨"을 1이 아닌 2로 보냈다고 합시다.

```cpp title="flag.cpp"
#include <string.h>
#include "board.h"

int main() {
    static volatile uint8_t received = 2;            // from a device that means "ready"
    const uint8_t byte = received;
    bool ready;
    memcpy(&ready, &byte, 1);
    put(ready ? "ready: yes\n" : "ready: no\n");
    put(!ready ? "not ready: yes\n" : "not ready: no\n");
    return 0;
}
```

```text
$ ./both.sh flag.cpp
ready:   <-- differs
    M4  yes
    PC  no
not ready:   <-- differs
    M4  no
    PC  yes
```

같은 바이트를 두 컴파일러가 반대로 읽었습니다. `bool`의 값은 `true`와 `false`뿐이고, M4가 따르는 AAPCS32는 그것을 1과 0으로 정합니다. 그래서 컴파일러는 2가 들어 있을 경우를 생각하지 않고 코드를 만듭니다. `uint8_t`로 주고받고 `byte != 0`으로 바꾸면 이 문제가 없습니다. `send<1>(true)`를 부르면 정한 문장이 나옵니다(`-DBAD_BOOL`).

```text
numbers.cpp:13:29:   required from here
number.h:13:23: error: static assertion failed: bool: send uint8_t{0} or uint8_t{1} instead
```

`send<4>("pump")`도 M4에서 포인터의 크기가 4바이트라 첫 검사는 통과하지만, 마지막 `else`의 `no wire format for this type`에서 막힙니다(`-DBAD_NAME`).

받는 쪽 검사는 trait로 끝나지 않습니다. trait는 타입만 보므로, 받은 `mode`가 0에서 2 사이인지는 실행 중에 확인합니다.

## 구조체: 스스로 바이트를 만들 줄 아는지 묻습니다

`Sample`은 멤버를 하나씩 보내면 패딩이 끼지 않습니다. 순서는 구조체를 만든 사람이 알므로 `encode()`라는 멤버 함수에 적기로 합니다. 이렇게 스스로 바이트를 만드는 구조체를 이 글에서는 레코드(record)라고 부릅니다. 그러면 `send()`는 받은 타입에 `encode()`가 있는지 알아야 합니다. 표준에 그런 trait는 없으니 만듭니다.

재료는 셋입니다.

- `decltype(식)`은 식을 실행하지 않고 그 타입만 알아냅니다. `sizeof`의 괄호 안처럼 계산하지 않는 자리입니다.
- `std::declval<const T&>()`는 그런 자리에서만 쓰는 함수로, "`const T` 객체가 하나 있다고 치면"이라는 뜻입니다. 생성자가 무엇인지 몰라도 되고, 실제로 부르면 오류입니다.
- `std::void_t<...>`(C++17)는 안에 적은 타입이 모두 말이 되면 `void`가 됩니다.

```cpp
template <typename T, typename = void> struct is_record : std::false_type {};
template <typename T>
struct is_record<T, std::void_t<decltype(std::declval<const T&>().encode())>>
    : std::true_type {};
```

첫 줄은 기본 답인 `false`이고, 아래는 특수화(specialization), 곧 조건이 맞을 때 대신 쓰는 정의입니다. `is_record<Sample>`이라고만 적으면 둘째 인자는 첫 줄의 기본값인 `void`로 채워집니다. `encode()`를 부르는 식이 말이 되면 특수화의 둘째 자리도 `void`가 되어 둘이 맞고, 특수화가 뽑힙니다. 말이 되지 않으면 그 특수화만 조용히 빠져 첫 줄의 `false`가 남습니다. 기본값을 `int`로 적으면 `void`와 영영 맞지 않아 언제나 `false`입니다.

### 잘못 만든 trait는 조용히 `false`가 됩니다

여기에 함정이 있습니다. "`encode()`가 없다"와 "내가 식을 틀리게 적었다"의 답이 같습니다. 구조체 여섯 개를 네 가지 검출식에 넣어 봤습니다. `DETECTOR`는 위의 네 줄을 찍어 내는 매크로입니다.

<details>
<summary><code>detect.cpp</code> — 여섯 구조체와 네 검출식</summary>

```cpp title="detect.cpp"
#include <type_traits>
#include <utility>
#include "board.h"

struct Good     { void encode() const; };
struct NoConst  { void encode(); };
struct Private  { private: void encode() const; };
struct NeedsArg { void encode(int channel) const; };
struct Returns  { bool encode() const; };
struct Rvalue   { void encode() &&; };

#define DETECTOR(name, second, expression)                                      \
    template <typename T, typename = second> struct name : std::false_type {}; \
    template <typename T> struct name<T, std::void_t<decltype(expression)>> : std::true_type {};
DETECTOR(as_called, void, std::declval<const T&>().encode())
DETECTOR(rvalue, void, std::declval<T>().encode())
DETECTOR(typo, void, std::declval<const T&>().encoed())
DETECTOR(wrong_default, int, std::declval<const T&>().encode())

template <template <typename...> class Has> void row(const char* name) {
    put(name);
    const bool found[] = {Has<Good>::value, Has<NoConst>::value, Has<Private>::value,
                          Has<NeedsArg>::value, Has<Returns>::value, Has<Rvalue>::value};
    for (bool f : found) put(f ? "  yes" : "  -  ");
    put("\n");
}
int main() {
    row<as_called>("as_called    "); row<rvalue>("rvalue       ");
    row<typo>("typo         "); row<wrong_default>("wrong_default");
    return 0;
}
```

</details>

`./run.sh nano detect.cpp`의 출력을 표로 옮겼습니다.

| 검출식 | `Good` | `NoConst` | `Private` | `NeedsArg` | `Returns` | `Rvalue` |
| --- | --- | --- | --- | --- | --- | --- |
| `as_called`: `const T&`로 부름 | 예 | 아니요 | 아니요 | 아니요 | 예 | 아니요 |
| `rvalue`: `T`로 부름 | 예 | **예** | 아니요 | 아니요 | 예 | **예** |
| `typo`: 이름을 `encoed()`로 적음 | **아니요** | 아니요 | 아니요 | 아니요 | **아니요** | 아니요 |
| `wrong_default`: 기본값이 `void`가 아님 | **아니요** | 아니요 | 아니요 | 아니요 | **아니요** | 아니요 |

아래 두 줄은 모든 타입에 `false`인데 컴파일러는 아무 말도 하지 않습니다. 둘째 줄은 반대로 너무 너그럽습니다. `declval<T>()`는 곧 사라질 임시 객체를 뜻해서, `const Sample&`로는 부를 수 없는 함수까지 있다고 답합니다. **검출식은 나중에 실제로 부를 식과 똑같이 적어야 합니다.** 반환 타입도 지켜야 할 약속이라면 `std::true_type` 대신 `std::is_void<decltype(...)>`를 물려받게 해서 `Returns`를 거릅니다. 뒤의 `wire.h`가 그렇게 합니다.

`false`가 특히 위험한 것은 다른 길이 있을 때입니다. "`encode()`가 없으면 통째로 복사한다"는 편의를 넣고, `const`를 빠뜨린 구조체를 보냈습니다.

```cpp title="fallback.cpp"
#include <utility>
#include "number.h"

template <typename T, typename = void> struct has_encode : std::false_type {};
template <typename T>
struct has_encode<T, std::void_t<decltype(std::declval<const T&>().encode())>> : std::true_type {};

template <typename T> void send(const T& record) {
    if constexpr (has_encode<T>::value) {
        record.encode();
    } else {
        static_assert(std::is_trivially_copyable_v<T>);
        uart_write(reinterpret_cast<const uint8_t*>(&record), sizeof(T));
    }
}
struct Sample {
    uint8_t id; float temperature;
    void encode() const { send<1>(id); send<4>(temperature); }
};
struct Forgot {
    uint8_t id; float temperature;
    void encode() { send<1>(id); send<4>(temperature); }
};
int main() {
    Sample a; a.id = 7; a.temperature = 21.5f;
    Forgot b; b.id = 7; b.temperature = 21.5f;
    put("Sample:"); send(a);
    put("\nForgot:"); send(b);
    put("\n");
    return 0;
}
```

```text
$ ./run.sh nano fallback.cpp
Sample: 07 00 00 ac 41
Forgot: 07 00 00 20 00 00 ac 41
```

`Forgot`은 `encode()`가 있는데도 패딩째 나갔고, 경고도 없습니다. 도입의 버그가 trait 뒤에 숨어 돌아온 것입니다. 막는 방법은 둘입니다. **틀릴 수 있는 답 뒤에 조용한 대안을 두지 않고, trait 옆에 맞는 예와 틀린 예를 함께 `static_assert`로 적습니다.** 둘째는 [시험](#거절도-시험합니다)에서 합니다.

## 목록: 맞지 않는 함수를 후보에서 뺍니다

이번에는 `std::array<Sample, 2>`도 보내고 싶습니다. 개수를 먼저 보내고 하나씩 보내면 됩니다. 그런데 "레코드 하나"와 "레코드 목록"은 둘 다 `template <typename T> void send(const T&)`입니다.

```text
error: redefinition of 'template<class T> void send(const T&)'
```

함수 템플릿의 시그니처(signature)는 이름과 매개변수, 반환 타입, 템플릿 매개변수처럼 본문을 뺀 나머지입니다. 본문이 달라도 시그니처가 같으면 같은 함수입니다. 컴파일러는 호출을 만나면 이름이 같은 함수들을 후보로 모으고, 시그니처만 보고 하나를 고릅니다. 그러니 조건이 본문이 아니라 **시그니처에** 있어야 합니다. `std::enable_if_t<조건, int>`는 조건이 참이면 `int`이고, 거짓이면 타입이 없습니다. 타입이 없는 시그니처는 만들 수 없으니 그 함수는 후보에서 빠집니다.

```cpp title="wire.h"
#pragma once
#include <utility>
#include "number.h"

// A record: a const T can be asked to encode itself, and returns nothing.
template <typename T, typename = void> struct is_record : std::false_type {};
template <typename T>
struct is_record<T, std::void_t<decltype(std::declval<const T&>().encode())>>
    : std::is_void<decltype(std::declval<const T&>().encode())> {};

// A list: it can be counted and walked, and each element is a record.
template <typename T, typename = void> struct is_record_list : std::false_type {};
template <typename T>
struct is_record_list<T, std::void_t<decltype(std::declval<const T&>().size()),
                                     decltype(std::declval<const T&>().end()),
                                     decltype(*std::declval<const T&>().begin())>>
    : is_record<std::decay_t<decltype(*std::declval<const T&>().begin())>> {};

template <typename T, std::enable_if_t<is_record<T>::value, int> = 0>
void send(const T& record) {
    record.encode();
}
template <typename T, std::enable_if_t<is_record_list<T>::value, int> = 0>
void send(const T& list) {
    send<2>(static_cast<uint16_t>(list.size()));     // the count, then each record
    for (const auto& record : list) send(record);
}

// Can send(value) be called at all?
template <typename T, typename = void> struct can_send : std::false_type {};
template <typename T>
struct can_send<T, std::void_t<decltype(send(std::declval<const T&>()))>> : std::true_type {};
```

`enable_if_t<..., int> = 0`은 "조건이 맞을 때만 존재하는, 기본값 0짜리 템플릿 매개변수"입니다. `number.h`의 `send<N>`과 이름은 같지만, `send(x)`처럼 부르면 `N`을 알 수 없어 그쪽은 후보에서 빠집니다. 그래서 숫자를 크기 없이 보내는 호출도 막힙니다.

`is_record_list`는 본문이 쓸 `size()`, `begin()`, `end()`가 있는지 보고, 있으면 원소 타입에 대한 `is_record`의 답을 물려받습니다. `std::string`도 셋을 다 갖지만 `char`는 레코드가 아니므로 `false`입니다. `value_type`이 있는지만 물으면 `std::optional<Sample>`도 목록이라고 답하고, 본문의 `size()`에서 멈춥니다.

보낼 구조체는 두 프로그램이 함께 쓰는 헤더에 둡니다.

```cpp title="report.h"
#pragma once
#include "wire.h"

enum class Mode : uint8_t { Off, Slow, Fast };
struct Sample {
    uint8_t id;
    float temperature;
    void encode() const { send<1>(id); send<4>(temperature); }
};
struct Label {                                       // a length, then the characters
    const char* text;
    void encode() const {
        const uint8_t length = uint8_t(strlen(text));
        send<1>(length);
        for (size_t i = 0; i < length; ++i) send<1>(text[i]);
    }
};
```

`Label`은 주소 대신 길이와 글자를 보냅니다. `text`는 `nullptr`이 아니어야 하고, 길이가 1바이트라 255자까지만 맞게 나갑니다. 목록의 개수는 2바이트라 65,535개까지입니다. `Sample`을 상속해 멤버를 더하면 물려받은 `encode()`가 불려 새 멤버가 빠집니다. trait는 이것을 모르므로 `encode()`를 다시 적습니다.

```cpp title="report.cpp"
#include <array>
#include "report.h"

int main() {
    const int32_t total = 70000;                     // was: long
    std::array<Sample, 2> samples;
    samples[0].id = 7; samples[0].temperature = 21.5f;
    samples[1].id = 8; samples[1].temperature = -3.0f;
    put("total:"); send<4>(total);
    put("\nmode:"); send<1>(Mode::Fast);
    put("\nname:"); send(Label{"pump"});
    put("\nsamples:"); send(samples);
    put("\n");
    return 0;
}
```

```text
$ ./both.sh report.cpp
total:
    M4  70 11 01 00
    PC  70 11 01 00
mode:
    M4  02
    PC  02
name:
    M4  04 70 75 6d 70
    PC  04 70 75 6d 70
samples:
    M4  02 00 07 00 00 ac 41 08 00 00 40 c0
    PC  02 00 07 00 00 ac 41 08 00 00 40 c0
```

`differs`가 사라졌습니다. 새 레코드에 `long`을 넣고 `encode()`에 `send<4>`라고 적으면, PC 프로그램은 그 헤더를 include하기만 해도 멈춥니다. `encode()`는 템플릿이 아니라서 부르지 않아도 컴파일되기 때문입니다.

## 검사를 두는 자리가 오류를 정합니다

지금까지 검사를 두 자리에 뒀습니다. 바이트 수는 함수 본문에서, 레코드인지는 시그니처에서 봅니다. 두 자리는 막는 때도, 나오는 오류도 다릅니다.

### 어디까지가 "조용히 빠지는" 실패인가

시그니처의 `T` 자리에 실제 타입을 넣는 일을 치환(substitution)이라고 합니다. 치환하다가 실패하면 오류가 아니라 후보에서 빠진다는 이 규칙을 SFINAE(Substitution Failure Is Not An Error)라고 부릅니다. 앞의 `void_t`도 같은 규칙을 씁니다. 다만 아무 실패나 되는 것은 아닙니다. 표준은 치환이 일어나는 **바로 그 자리**(immediate context)의 실패만 인정합니다. `encode()`가 없는 `float`을 네 함수에 넣어 "부를 수 있나"를 물었습니다. 뒤의 둘은 컴파일을 멈추므로 `-DDEDUCED`와 `-DLIBRARY`로 하나씩 켭니다.

<details>
<summary><code>context.cpp</code> — 네 함수와 "부를 수 있나" 검사</summary>

```cpp title="context.cpp"
#include <type_traits>
#include <utility>

template <typename T> auto in_signature(T value) -> decltype(value.encode());
template <typename T> void in_body(T value) { value.encode(); }
template <typename T> auto in_deduced(T value) { return value.encode(); }
template <typename T> std::make_unsigned_t<T> in_library(T value);

#define CAN_CALL(function)                                                         \
    template <typename T, typename = void> struct can_##function : std::false_type {}; \
    template <typename T>                                                          \
    struct can_##function<T, std::void_t<decltype(function(std::declval<T>()))>>   \
        : std::true_type {};
CAN_CALL(in_signature)
CAN_CALL(in_body)
CAN_CALL(in_deduced)
CAN_CALL(in_library)

static_assert(!can_in_signature<float>::value);      // a clean "no"
static_assert(can_in_body<float>::value);            // "yes", and the call would not compile
#ifdef DEDUCED
static_assert(!can_in_deduced<float>::value);
#endif
#ifdef LIBRARY
static_assert(!can_in_library<float>::value);
#endif
```

</details>

| 실패한 곳 | GCC 14.2.1의 답 |
| --- | --- |
| 시그니처의 식 (`in_signature`) | `false`. 바라던 답 |
| 함수 본문 (`in_body`) | **`true`**. 본문을 보지 않으므로 부를 수 있다고 답함 |
| `auto` 반환 타입 (`in_deduced`) | **컴파일 오류**. 타입을 알려고 본문을 만들다가 멈춤 |
| 라이브러리 템플릿의 안쪽 (`in_library`) | **컴파일 오류**. `make_unsigned`의 내부에서 멈춤 |

둘째 줄이 `static_assert`와 이어집니다. 조건을 본문의 `static_assert`에 두면 밖에서는 언제나 부를 수 있는 함수로 보입니다. 넷째 줄은 라이브러리에 달려 있습니다. C++20부터 표준은 `make_unsigned_t`에 정수와 `enum`이 아닌 타입이나 `bool`을 넣은 프로그램을 잘못된 프로그램으로 정했지만, 후보에서 조용히 빠진다고는 약속하지 않습니다. 실제로 libstdc++는 컴파일을 멈췄고, Clang의 libc++에서는 오류 없이 `false`가 나왔습니다. 이런 trait는 `is_integral`로 먼저 거른 다음 씁니다.

### 같은 실수, 세 가지 오류

`encode()`가 없는 `Plain`을 보내는 실수를, 조건을 두는 자리만 바꿔 가며 컴파일했습니다. `-DCONCEPT`은 C++20의 concept으로, 조건에 이름을 붙여 시그니처에 적는 문법입니다.

```cpp title="errors.cpp"
#include "report.h"
struct Plain { uint8_t id; float temperature; };
#if defined(BODY)
template <typename T> void emit(const T& record) {
    static_assert(is_record<T>::value, "emit() needs a T with void encode() const");
    record.encode();
}
#elif defined(SIGNATURE)
template <typename T, std::enable_if_t<is_record<T>::value, int> = 0>
void emit(const T& record) { record.encode(); }
#elif defined(CONCEPT)
template <typename T> concept Record = requires(const T& record) { record.encode(); };
template <Record T> void emit(const T& record) { record.encode(); }
#else
template <typename T> void emit(const T& record) { record.encode(); }
#endif
int main() {
    emit(Plain{7, 21.5f});
    return 0;
}
```

GCC 14.2.1의 메시지에서 위치와 이유를 적은 줄만 옮겼습니다.

```text
-DBODY
errors.cpp:18:9:   required from here
errors.cpp:5:33: error: static assertion failed: emit() needs a T with void encode() const
errors.cpp:6:12: error: 'const struct Plain' has no member named 'encode'

-DSIGNATURE
errors.cpp:18:9: error: no matching function for call to 'emit(Plain)'
errors.cpp:9:68: error: no type named 'type' in 'struct std::enable_if<false, int>'

-DCONCEPT -std=c++20
errors.cpp:18:9: error: no matching function for call to 'emit(Plain)'
errors.cpp:12:81: note: the required expression 'record.encode()' is invalid
```

세 오류가 다른 까닭은 검사가 걸린 단계가 다르기 때문입니다. 그림에서 `-DSIGNATURE`와 `-DCONCEPT`은 1단계에서 후보가 빠지고 2단계에서 멈췄습니다. 그래서 부른 줄을 가리킵니다. `-DBODY`는 함수를 고른 뒤 3단계에서 멈춰 함수 안을 가리킵니다.

![send를 부를 때 컴파일러가 거치는 네 단계. 시그니처에 T를 넣다가 실패하면 그 후보만 빠지고, 남은 후보가 없으면 부른 줄에서 no matching function 오류가 난다. 본문을 만들다가 실패하면 함수 안의 줄에서 오류가 난다. 기계어에는 검사가 남지 않는다](/images/blog/embedded-cpp/diagrams/part2-09-where-checked.svg)

| 조건을 두는 곳 | 첫 오류의 위치 | 이유로 나오는 말 | 다른 후보로 넘어가나 |
| --- | --- | --- | --- |
| 없음 | 함수 안 | 없는 멤버의 이름 | 아니요 |
| 본문의 `static_assert` | 함수 안 | **내가 적은 문장** | 아니요 |
| 시그니처의 `enable_if` | 부른 줄 | `enable_if<false, int>`에 `type`이 없음 | **예** |
| 시그니처의 concept | 부른 줄 | 만족하지 못한 식 | **예** |

`static_assert`가 실패해도 GCC는 본문의 나머지를 계속 봅니다. 그래서 둘째 오류가 따라오는데, 첫 번째만 고치면 됩니다. `enable_if`의 말은 가장 불친절합니다. Clang은 같은 자리에서 `requirement 'is_record<Plain, void>::value' was not satisfied`라고 조건을 알려 줍니다.

고르는 기준은 간단합니다. **어느 함수를 부를지 정하는 조건은 시그니처에, 고른 뒤에 지켜야 할 약속은 본문의 `static_assert`에 둡니다.** `wire.h`에서 레코드인지 목록인지는 `enable_if`가 가르고, 바이트 수는 `send<N>` 안의 `static_assert`가 설명합니다. C++20을 쓸 수 있다면 `enable_if` 자리를 concept으로 바꿉니다. 쓰는 법은 [Part 2-10](/blog/embedded/embedded-cpp/part2-10-concepts#concept-정의)에서 이어집니다.

### C++17을 못 쓴다면 tag dispatch

`if constexpr`이 없는 C++11·14 프로젝트에서는 trait의 답을 **인자로** 넘겨 오버로드를 고릅니다. `std::is_integral<T>{}`는 `true_type`이나 `false_type`을 물려받은 빈 객체라, 그 타입에 맞는 함수만 불리고 만들어집니다.

<details>
<summary><code>tags.cpp</code> — 정수와 실수를 가르는 두 함수</summary>

```cpp title="tags.cpp"
#include <string.h>
#include <type_traits>
#include "uart.h"

template <typename T> void send_as(T value, std::true_type) {       // integers
    const auto bits = static_cast<std::make_unsigned_t<T>>(value);
    for (size_t i = 0; i < sizeof(T); ++i) {
        const uint8_t byte = uint8_t(bits >> (8 * i));
        uart_write(&byte, 1);
    }
}
template <typename T> void send_as(T value, std::false_type) {      // the rest: float
    static_assert(std::is_same<T, float>::value, "integers and float only");
    uint32_t bits;
    memcpy(&bits, &value, sizeof bits);
    send_as(bits, std::true_type{});
}
template <typename T> void send(T value) { send_as(value, std::is_integral<T>{}); }

int main() {
    put("period:"); send(uint16_t{250});
    put("\ntemp:"); send(21.5f);
    put("\n");
    return 0;
}
```

</details>

`./run.sh nano tags.cpp -std=c++14`는 `fa 00`과 `00 00 ac 41`을 냅니다. `float`일 때 정수 함수의 본문은 만들어지지 않으므로 `make_unsigned_t<float>`를 만나지 않습니다. 직접 만든 빈 구조체를 tag로 쓰면 다른 헤더에서 오버로드를 더할 수도 있습니다. 구현을 한 함수에 모아 닫아 두려면 `if constexpr`, 밖에서 늘리게 하려면 오버로드가 맞습니다. C++11에서는 `std::make_unsigned_t<T>`를 `typename std::make_unsigned<T>::type`으로 적습니다.

## 거절도 시험합니다

trait가 조용히 틀릴 수 있으니 답을 시험해야 합니다. `wire.h`의 `can_send`는 "이 타입으로 `send()`를 부를 수 있나"를 묻습니다. 조건이 시그니처에 있어서 `false`라는 답을 받을 수 있습니다.

```cpp title="wire_test.cpp"
#include <array>
#include <optional>
#include <string>
#include "report.h"

struct NoConst { void encode(); };
struct Plain { uint8_t id; float temperature; };
struct Json { std::string encode() const; };         // returns the bytes instead
static_assert(can_send<Sample>::value);
static_assert(can_send<std::array<Sample, 2>>::value);
static_assert(!can_send<NoConst>::value);
static_assert(!can_send<Plain>::value);
static_assert(!can_send<const char*>::value);
static_assert(!can_send<std::string>::value);
static_assert(!can_send<Json>::value);
static_assert(!can_send<std::optional<Sample>>::value);
```

보드 없이 `arm-none-eabi-g++ -mcpu=cortex-m4 -mthumb -std=c++17 -Os -c wire_test.cpp`로 컴파일만 하면 시험이 끝나고, `arm-none-eabi-size`로 잰 오브젝트의 크기는 0바이트입니다. 맞는 예가 있어야 `typo`처럼 언제나 `false`인 trait가 걸리고, 틀린 예가 있어야 너무 너그러운 trait가 걸립니다.

본문의 `static_assert`는 이렇게 물을 수 없습니다. 실패하면 시험 파일도 컴파일되지 않기 때문입니다. 대신 **컴파일이 실패하는지**를 시험합니다.

```cpp title="rejects.cpp"
#include "report.h"
const char* const name = "pump";
void f() {
#ifdef BOOL
    send<1>(true);
#elif defined(POINTER)
    send<sizeof(name)>(name);
#elif defined(TOO_WIDE)
    send<2>(uint32_t{250});
#elif defined(NO_ENCODE)
    struct Plain { uint8_t id; float temperature; } plain{7, 21.5f};
    send(plain);
#endif
}
```

`reject.sh`는 이름을 하나씩 켜서 컴파일합니다. 실패해야 하고, `error:` 줄에 그 이름 옆에 적은 문구가 있어야 통과입니다.

```bash title="reject.sh"
#!/bin/bash
# Each case must fail to compile, and for the reason written next to it.
build() { LC_ALL=C "${CXX:-g++}" -std=c++17 -fsyntax-only "$@" rejects.cpp 2>&1; }
build || { echo "rejects.cpp does not compile by itself"; exit 1; }
bad=0
while read -r name reason; do
    if out=$(build -D"$name"); then echo "$name: COMPILED"; bad=1
    elif grep -F 'error:' <<<"$out" | grep -qF "$reason"; then echo "$name: rejected"
    else echo "$name: failed for another reason"; echo "$out" | head -5; bad=1; fi
done <<'CASES'
BOOL bool: send uint8_t{0} or uint8_t{1} instead
POINTER no wire format for this type
TOO_WIDE this type is not N bytes on this machine
NO_ENCODE no matching function for call to 'send
CASES
exit $bad
```

```text
$ CXX=arm-none-eabi-g++ ./reject.sh
BOOL: rejected
POINTER: rejected
TOO_WIDE: rejected
NO_ENCODE: rejected
```

실패했다는 것만 보면 오타로 멈춘 것도 성공으로 셉니다. 그래서 먼저 아무 경우도 켜지 않은 파일이 빌드되는지 보고, `error:` 줄에 정해 둔 문장이 있는지까지 확인합니다. PC의 Clang과 GCC로 돌려도 결과가 같습니다. 두 컴파일러에서 모두 돌리도록 CI에 넣습니다.

## 같은 방법으로 레지스터 쓰기를 지킵니다

레지스터에 쓰는 함수도 아무 타입이나 받으면 같은 일이 생깁니다. 이번에는 바이트가 아니라 **쓰는 폭**이 틀립니다. `volatile T*`로 쓰면 `T`의 크기가 곧 명령이 됩니다. GCC 14.2.1의 `-Os` 결과입니다.

| 넘긴 타입 | 명령 | 바뀌는 메모리 |
| --- | --- | --- |
| `uint8_t`, `bool` | `strb` | 1바이트 |
| `uint16_t` | `strh` | 2바이트 |
| `uint32_t` | `str` | 4바이트 |
| `uint64_t` | `strd` | 8바이트, **옆 레지스터까지** |

`1ull << 3`처럼 접미사 하나를 잘못 붙이면 마지막 줄이 됩니다. 조건이 여럿이면 이름을 붙여 모아 둡니다. 아래 예제의 `block`은 나란히 있는 레지스터 두 개를 대신하는 배열입니다.

```cpp title="register.cpp"
#include <type_traits>
#include "board.h"

// A value that fits a 1-, 2- or 4-byte register: unsigned, and not bool.
template <typename T> constexpr bool is_register_value_v =
    std::is_unsigned_v<T> && !std::is_same_v<std::remove_cv_t<T>, bool> &&
    (sizeof(T) == 1 || sizeof(T) == 2 || sizeof(T) == 4);

template <typename T> void write_register(uintptr_t address, T value) {
#ifndef UNCHECKED
    static_assert(is_register_value_v<T>, "use uint8_t, uint16_t or uint32_t");
#endif
    *reinterpret_cast<volatile T*>(address) = value;
}
static_assert(is_register_value_v<uint32_t> && is_register_value_v<const uint8_t>);
static_assert(!is_register_value_v<int32_t> && !is_register_value_v<uint64_t>);
static_assert(!is_register_value_v<bool> && !is_register_value_v<const bool>);
static_assert(!is_register_value_v<float> && !is_register_value_v<void*>);

alignas(8) uint32_t block[2] = {0, 0x1234};          // stands in for two registers

int main() {
    const auto address = reinterpret_cast<uintptr_t>(&block[0]);
#ifdef UNCHECKED
    write_register(address, 1ull << 3);
#else
    write_register(address, uint32_t{1} << 3);
#endif
    put_num("control: 0x", *const_cast<volatile uint32_t*>(&block[0]), 16);
    put_num("next:    0x", *const_cast<volatile uint32_t*>(&block[1]), 16);
    return 0;
}
```

```text
$ ./run.sh nano register.cpp -DUNCHECKED
control: 0x8
next:    0x0
$ ./run.sh nano register.cpp
control: 0x8
next:    0x1234
```

검사가 없으면 옆의 `0x1234`가 지워집니다. 검사를 켜고 `1ull << 3`을 넘기면 `use uint8_t, uint16_t or uint32_t`로 멈춥니다. `is_same`은 `const bool`과 `bool`을 다른 타입으로 보므로 `remove_cv_t`로 `const`와 `volatile`을 떼고 비교했습니다. 이것을 빠뜨리면 trait에 `const bool`을 직접 물었을 때 `true`가 나옵니다.

이 trait가 확인하는 것은 값의 타입뿐입니다. 주소가 맞는지, 그 레지스터가 1바이트 쓰기를 허용하는지는 모릅니다. 주소와 폭과 비트의 뜻까지 타입에 담는 방법은 [Part 5-01](/blog/embedded/embedded-cpp/part5-01-register-abstraction)에서 만듭니다.

## 검사는 코드 크기를 늘리지 않습니다

`static_assert`와 trait는 컴파일할 때 끝나는 일입니다. 정말 남는 것이 없는지, 같은 일을 템플릿 없이 손으로 적은 함수와 비교했습니다.

<details>
<summary><code>cost.cpp</code> — 크기를 잰 두 함수</summary>

```cpp title="cost.cpp"
#include "uart.h"
void uart_out(const uint8_t* bytes, size_t count);   // defined elsewhere
#define uart_write uart_out
#if defined(BY_HAND)
void send_total(int32_t value) {
    const uint32_t bits = uint32_t(value);
    uint8_t bytes[4];
    for (size_t i = 0; i < 4; ++i) bytes[i] = uint8_t(bits >> (8 * i));
    uart_out(bytes, 4);
}
void send_temperature(float value) {
    uint32_t bits;
    __builtin_memcpy(&bits, &value, 4);
    uint8_t bytes[4];
    for (size_t i = 0; i < 4; ++i) bytes[i] = uint8_t(bits >> (8 * i));
    uart_out(bytes, 4);
}
#else
#include "number.h"
void send_total(int32_t value) { send<4>(value); }
void send_temperature(float value) { send<4>(value); }
#endif
```

</details>

```bash
F="-mcpu=cortex-m4 -mthumb -std=c++17 -Os -fno-exceptions -fno-rtti"
arm-none-eabi-g++ $F -c cost.cpp -o traits.o
arm-none-eabi-g++ $F -DBY_HAND -c cost.cpp -o hand.o
arm-none-eabi-size traits.o hand.o
```

| `cost.o`의 text (바이트) | 손으로 적음 | `send<4>` |
| --- | ---: | ---: |
| `-Os` | 40 | 40 |
| `-O2` | 48 | 48 |
| `-Og` | 92 | 116 |

`-Os`와 `-O2`에서는 디스어셈블리까지 똑같습니다. `-Og`에서 늘어난 24바이트도 검사 때문이 아닙니다. 디버깅하기 쉽게 작은 함수를 펼치지 않아 `send<4, long>`, `send<4, unsigned long>`, `send<4, float>`이 따로 남은 것입니다. `number.h`에서 `static_assert`만 모두 지워도 `-Os`와 `-Og`의 기계어가 그대로였습니다. 타입마다 함수가 늘어나는 비용은 trait가 아니라 템플릿의 것이고, 줄이는 방법은 [Part 2-07](/blog/embedded/embedded-cpp/part2-07-templates-cost#패턴-1--비-템플릿-helper로-공통-부분-분리)에 있습니다.

## trait 찾아보기

모두 `<type_traits>`에 있습니다. 다른 헤더가 대신 include해 줄 때가 많지만 그것에 기대지 말고 직접 적습니다. 빠지면 `'is_integral_v' is not a member of 'std'`가 나옵니다. 전처리하면 2,056줄이라 `<string>`(16,385줄)보다 훨씬 가볍습니다.

답이 `bool`이면 `_v`(C++17), 타입이면 `_t`(C++14)를 붙입니다. 더 낮은 표준에서는 `std::is_integral<T>::value`, `typename std::decay<T>::type`으로 적습니다.

| 묻는 것 | trait | 틀리기 쉬운 곳 |
| --- | --- | --- |
| 기본 종류 | `is_void`, `is_integral`, `is_floating_point`, `is_enum`, `is_pointer`, `is_reference`, `is_array`, `is_function`, `is_class`, `is_union` | `is_integral`은 `bool`과 `char`도 `true`. `enum`은 `is_integral`이 `false`이고, `union`은 `is_class`가 `false` |
| 묶은 종류 | `is_arithmetic`(정수와 실수), `is_fundamental`(여기에 `void`와 `nullptr_t`), `is_scalar`(산술 타입, `enum`, 포인터, 멤버 포인터, `nullptr_t`), `is_object`(함수, 참조, `void`가 아닌 것) | `is_arithmetic`에 `enum`은 없음 |
| 부호와 한정 | `is_signed`, `is_unsigned`, `is_const`, `is_volatile` | `float`은 `is_signed`. `char`는 이 M4 툴체인에서 부호가 없고 이 글의 PC에서는 있음. `const int*`는 `is_const`가 아님 |
| 복사와 배치 | `is_trivially_copyable`, `is_standard_layout`, `has_unique_object_representations`, `is_empty` | [약속하는 범위](#첫-검사가-다-통과시킵니다)가 저마다 다름 |
| 클래스의 성질 | `is_abstract`, `is_final` | 정의가 끝난 클래스에만 물을 수 있음 |
| 두 타입의 관계 | `is_same`, `is_base_of`, `is_convertible` | `is_same`은 `const`까지 비교. `is_base_of<T, T>`도 union이 아닌 클래스면 `true` |
| 떼고 붙이기 | `remove_const`, `remove_cv`, `remove_reference`, `remove_pointer`, `add_const`, `decay` | `remove_const`는 `const int*`를 바꾸지 않음. `decay`는 배열과 함수를 포인터로 바꿈 |
| 다른 타입으로 | `underlying_type`, `make_signed`, `make_unsigned`, `conditional` | `underlying_type`은 `enum`에만, `make_unsigned`는 `bool`이 아닌 정수와 `enum`에만 |
| 조건과 검출 | `enable_if`, `void_t`, `bool_constant`, `true_type`, `false_type` | `void_t`에는 `_v`나 `_t`를 더 붙이지 않음 |

## 정리

- trait의 `true`는 물은 것에 대한 답일 뿐입니다. `is_trivially_copyable`은 같은 프로그램 안의 복사만 약속하고, 패딩과 주소와 크기는 말하지 않습니다.
- 크기의 약속은 코드에 숫자로 적고 양쪽 기계의 컴파일러가 각자 대조하게 합니다. 한쪽만 컴파일해서는 드러나지 않습니다.
- 어느 함수를 부를지는 시그니처의 조건이, 왜 안 되는지는 본문의 `static_assert`가 맡습니다.
- 만든 trait는 실제로 부를 식을 그대로 적고, 맞는 예와 틀린 예로 시험합니다. 틀린 `false` 뒤에 조용한 대안이 있으면 처음의 버그가 돌아옵니다.

바이트와 크기는 QEMU의 Cortex-M4 모델과 arm64 macOS에서 얻은 결과입니다. 실물 UART와 플래시로는 실행하지 않았습니다.

## 참고 자료

- C++23 초안 N4950: [\[basic.types.general\]](https://timsong-cpp.github.io/cppwp/n4950/basic.types.general#2)과 [다음 문단](https://timsong-cpp.github.io/cppwp/n4950/basic.types.general#3) — trivially copyable 타입의 복사 약속, [\[basic.fundamental\]](https://timsong-cpp.github.io/cppwp/n4950/basic.fundamental#10) — `bool`의 값, [\[dcl.enum\]](https://timsong-cpp.github.io/cppwp/n4950/dcl.enum#7) — `enum`의 기반 타입, [\[meta.unary.prop\]](https://timsong-cpp.github.io/cppwp/n4950/meta.unary.prop#10) — `has_unique_object_representations`, [\[meta.trans.sign\]](https://timsong-cpp.github.io/cppwp/n4950/meta.trans.sign) — `make_unsigned`가 받는 타입, [\[declval\]](https://timsong-cpp.github.io/cppwp/n4950/declval), [\[stmt.if\]](https://timsong-cpp.github.io/cppwp/n4950/stmt.if#2) — 버린 가지, [\[temp.deduct.general\]](https://timsong-cpp.github.io/cppwp/n4950/temp.deduct.general#8) — immediate context, [\[depr.meta.types\]](https://timsong-cpp.github.io/cppwp/n4950/depr.meta.types) — `is_pod`
- C++20 초안 N4861: [\[temp.res\]](https://timsong-cpp.github.io/cppwp/n4861/temp.res#8) — 어떤 타입으로도 성공할 수 없는 템플릿
- [P0767R1: Deprecate POD](https://www.open-std.org/jtc1/sc22/wg21/docs/papers/2017/p0767r1.html)
- libstdc++의 `type_traits`: GCC 14.2.0의 [`make_unsigned`](https://github.com/gcc-mirror/gcc/blob/releases/gcc-14.2.0/libstdc%2B%2B-v3/include/std/type_traits#L1822-L1914), GCC 16.2.0의 [`is_trivial_v`](https://github.com/gcc-mirror/gcc/blob/releases/gcc-16.2.0/libstdc%2B%2B-v3/include/std/type_traits#L3660) — C++26 deprecated 표시
- [AAPCS32 2025Q4](https://github.com/ARM-software/abi-aa/blob/2025Q4/aapcs32/aapcs32.rst#enumerated-types) — `enum`의 두 방식, `bool`과 `char`의 표현
- GCC 14.2.0의 [`arm.h`](https://github.com/gcc-mirror/gcc/blob/releases/gcc-14.2.0/gcc/config/arm/arm.h#L423-L426)와 [`-fshort-enums`](https://gcc.gnu.org/onlinedocs/gcc-14.2.0/gcc/Code-Gen-Options.html) — `arm-none-eabi`의 짧은 `enum`
- [Microsoft C++: Data Type Ranges](https://learn.microsoft.com/en-us/cpp/cpp/data-type-ranges?view=msvc-170) — Windows의 `long`

## 관련 항목

- [Part 1-05: C++ ABI 호환성](/blog/embedded/embedded-cpp/part1-05-abi-compatibility#padding과-alignment) — 패딩이 생기는 규칙과 `packed`
- [Part 2-08: CRTP 패턴 분석](/blog/embedded/embedded-cpp/part2-08-static-polymorphism) — `encode()`처럼 약속한 멤버를 기반 클래스가 부르는 구조
- [Part 3-08: No-RTTI C++ 설계](/blog/embedded/embedded-cpp/part3-08-no-rtti-design) — 타입을 실행 중에야 알 때 `typeid` 없이 가르는 방법
- [Modern Recipes 8-02: 메모리 정렬과 패딩 분석](/blog/embedded/modern-recipes/part8-02-memory-alignment#고치는-방법-바이트로-읽는다) — 받은 바이트를 안전하게 읽는 쪽

## 다음 글

[Part 2-10: C++20 Concepts](/blog/embedded/embedded-cpp/part2-10-concepts) — `enable_if`에 적던 조건에 이름을 붙이고, 어떤 식을 만족하지 못했는지 컴파일러가 말하게 합니다.
