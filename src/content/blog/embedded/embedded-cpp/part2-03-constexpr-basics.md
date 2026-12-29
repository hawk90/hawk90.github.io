---
title: "constexpr 기초와 임베디드 적용 — 컴파일 타임 계산 활용"
slug: "embedded/embedded-cpp/part2-03-constexpr-basics"
date: 2026-04-29T09:11:00
description: "constexpr로 만든 CRC 표가 부팅 때 다시 계산되고 있었습니다. 경고 없이 그렇게 되는 이유를 찾고, 컴파일러가 반드시 미리 계산하는 자리와 오브젝트 파일에서 확인하는 방법을 정리합니다."
series: "Embedded C++ for Real Systems"
seriesOrder: 11
tags: [cpp, embedded, constexpr, compile-time, optimization, zero-cost]
type: tech
topics: ["embedded"]
---

## 한 줄 요약

> **함수에 붙인 `constexpr`은 "컴파일할 때 계산할 수 있다"는 뜻이고, 변수에 붙인 `constexpr`은 "컴파일할 때 계산하라"는 요구입니다.** 표를 만들 때는 변수에도 붙입니다.

## 어떤 문제를 푸는가

통신과 저장 데이터를 검사하는 CRC(Cyclic Redundancy Check) 함수가 있습니다. 바이트마다 여덟 번 도는 계산을 줄이려고 256칸짜리 표를 씁니다. 표를 부팅 때 만들면 시간과 RAM이 들기 때문에, 만드는 함수에 `constexpr`을 붙여 컴파일러가 미리 계산하게 했습니다.

```cpp title="crc.h"
#pragma once
#include <cstddef>
#include <cstdint>
std::uint32_t crc32(const std::uint8_t* data, std::size_t len);
```

```cpp title="crc.cpp"
#include <array>
#include "crc.h"

#ifdef MISSED
std::uint32_t step(std::uint32_t c) {            // constexpr is missing
#else
constexpr std::uint32_t step(std::uint32_t c) {
#endif
    return (c & 1) ? (c >> 1) ^ 0xEDB88320u : c >> 1;
}

constexpr std::array<std::uint32_t, 256> make_table() {
    std::array<std::uint32_t, 256> table{};
    for (std::uint32_t i = 0; i < table.size(); ++i) {
        std::uint32_t c = i;
        for (int bit = 0; bit < 8; ++bit) c = step(c);
        table[i] = c;
    }
    return table;
}

const auto crc_table = make_table();

std::uint32_t crc32(const std::uint8_t* data, std::size_t len) {
    std::uint32_t c = 0xFFFFFFFFu;
    for (std::size_t i = 0; i < len; ++i)
        c = (c >> 8) ^ crc_table[(c ^ data[i]) & 0xFF];
    return ~c;
}
```

`-DMISSED`는 실수를 흉내 냅니다. 한 비트를 처리하는 `step()`을 따로 떼어 내면서 `constexpr`을 빠뜨린 상태입니다. `make_table()`에는 여전히 붙어 있습니다.

이 함수를 쓰는 쪽은 장치 이름의 CRC를 전역 변수로 미리 구해 둡니다. 이름은 이 CRC-32의 정답이 `cbf43926`으로 알려진 `123456789`로 했습니다.

```cpp title="main.cpp"
#include <cstdio>
#include "crc.h"

const std::uint8_t name[] = {'1', '2', '3', '4', '5', '6', '7', '8', '9'};
const std::uint32_t name_crc = crc32(name, sizeof name);   // before main()

int main() {
    std::printf("before main %08lx\n", (unsigned long)name_crc);
    std::printf("in main     %08lx\n", (unsigned long)crc32(name, sizeof name));
}
```

PC에서 두 가지로 빌드해 돌립니다. g++-16과 Clang 23.1.8의 결과가 같았습니다.

```text
$ g++-16 -std=c++17 -Wall -Wextra main.cpp crc.cpp -o app && ./app
before main cbf43926
in main     cbf43926
$ g++-16 -std=c++17 -Wall -Wextra -DMISSED main.cpp crc.cpp -o app && ./app
before main ffffffff
in main     cbf43926
```

`constexpr` 하나를 빠뜨렸더니 `main()` 전에 구한 CRC가 틀렸습니다. **두 컴파일러 모두 경고 한 줄 내지 않았습니다.** 파일 순서를 `crc.cpp main.cpp`로 바꾸면 둘 다 맞게 나오니, 어느 날 빌드 파일을 정리하다가 나타나는 버그입니다.

## 표가 부팅 때 만들어지고 있었다

전역 변수의 초깃값이 정해지는 길은 두 가지입니다.

- **상수 초기화**: 값을 컴파일할 때 구해 이미지에 그대로 넣습니다. 부팅 때 실행할 초기화 코드가 없습니다.
- **동적 초기화**: 처음에는 0이고, 부팅 때 초기화 함수를 실행해 채웁니다. 이 함수의 주소가 [`.init_array`](/blog/embedded/embedded-cpp/part1-06-startup-code)에 모입니다.

초기화식이 **상수식**(컴파일할 때 값을 끝까지 구할 수 있는 식)이면 [상수 초기화를 해야 합니다](https://timsong-cpp.github.io/cppwp/n4861/basic.start.static#2). 아니면 동적 초기화로 넘어갑니다. `-DMISSED`에서는 `make_table()`이 `constexpr`이 아닌 `step()`을 부르므로 상수식이 되지 못했습니다. `const` 변수는 동적으로 초기화해도 되는 변수라 오류가 아닙니다.

동적으로 초기화하는 전역 변수가 여러 파일에 있으면 [어느 파일이 먼저인지 언어가 정해 주지 않습니다](https://timsong-cpp.github.io/cppwp/n4861/basic.start.dynamic). `main.cpp`가 먼저였을 때는 `name_crc`가 아직 0뿐인 표를 읽었습니다.

![부팅 때 채우는 표는 .bss를 지운 뒤 crc.cpp의 초기화가 돌 때까지 모두 0이라, 먼저 실행된 name_crc 계산이 0을 읽는다. 컴파일할 때 만든 표는 처음부터 완성돼 있다](/images/blog/embedded-cpp/diagrams/part2-03-table-ready.svg)

값이 하필 `ffffffff`인 것도 설명됩니다. 표가 모두 0이면 계산은 `c >> 8`만 되풀이합니다. 네 바이트가 지나면 `c`는 0이고, 마지막에 뒤집으면 `ffffffff`입니다. 네 바이트 이상인 데이터의 CRC가 언제나 `ffffffff`라면 표가 비어 있는지 의심합니다.

### 오브젝트 파일에서 확인하기

보드에 올리지 않아도 표가 어디에 놓였는지 볼 수 있습니다. 보드용 컴파일러는 Arm GNU Toolchain 14.2.Rel1(GCC 14.2.1)입니다.

```bash
arm-none-eabi-g++ -std=c++17 -mcpu=cortex-m4 -mthumb -Os -Wall -Wextra -DMISSED -c crc.cpp -o crc.o
arm-none-eabi-size -A crc.o
arm-none-eabi-nm -S -C crc.o
```

`-DMISSED`를 붙인 것과 뺀 것에서 달라진 섹션만 모았습니다. 단위는 바이트입니다.

| 섹션 | `-DMISSED` | 정상 | 들어 있는 것 |
|---|---:|---:|---|
| `.rodata` | 없음 | 1,024 | 완성된 표 |
| `.bss` | 1,024 | 0 | 0으로 시작하는 RAM의 표 |
| `.text.startup` | 48 | 없음 | 표를 채우는 코드 |
| `.init_array` | 4 | 없음 | 그 코드의 주소 |
| `.text` | 60 | 40 | `crc32()`와, `-DMISSED`에서는 `step()`도 |

`-O0`, `-O2`, `-O3`에서도 표가 놓인 섹션은 같았습니다. 상수식이 아니어도 컴파일러가 미리 계산하는 것은 [허용되지만](https://timsong-cpp.github.io/cppwp/n4861/basic.start.static#3) 보장이 없고, 이 표에서는 최적화를 올려도 그렇게 되지 않았습니다. `nm`은 같은 사실을 글자 하나로 보여 줍니다. 두 번째 열은 크기이고 `0x400`이 1,024입니다.

```text
00000000 00000400 b crc_table      <- -DMISSED: .bss
00000000 00000400 r crc_table      <- correct: .rodata
```

최종 ELF에서는 글자보다 **주소**를 봅니다. 링커 스크립트가 `.rodata`를 코드 섹션 안에 합치면 `r`이 아니라 `t`로 나오기도 합니다. STM32F4라면 `0x08`로 시작하면 플래시, `0x20`으로 시작하면 RAM입니다. `constexpr`이 정하는 것은 초기화 시점이고, 플래시에 놓을지는 [링커 스크립트](/blog/embedded/embedded-cpp/part1-07-linker-scripts)가 정합니다. LTO(Link Time Optimization)를 켰다면 오브젝트에 최종 섹션이 없으므로 ELF에서만 확인합니다.

## 변수에도 `constexpr`을 붙인다

고칠 곳은 빠뜨린 `step()`이지만, 다음에 또 빠뜨리면 똑같이 조용히 지나갈 수 있습니다. GCC 14.2는 `return` 한 줄짜리 `constexpr` 함수가 그런 함수를 부르면 `-Winvalid-constexpr`로 경고하지만, `make_table()`처럼 반복문 안에서 부르면 경고하지 않았습니다. 그래서 표의 선언을 바꿉니다.

```cpp
constexpr auto crc_table = make_table();
```

이 상태에서 `-DMISSED`로 컴파일하면 이번에는 멈춥니다. 오류는 표가 아니라 빠뜨린 자리를 가리킵니다.

```text
crc.cpp:16:51: error: call to non-'constexpr' function 'uint32_t step(uint32_t)'
```

`constexpr` 변수는 초기화식이 상수식이어야만 하기 때문입니다. 이렇게 상수식을 **요구하는** 자리와 아닌 자리를 구분하면 언제 믿어도 되는지 알 수 있습니다.

| 쓰는 자리 | 언제 계산하나 | 상수식이 아니면 |
|---|---|---|
| `constexpr` 변수, `static_assert`, 템플릿 인자, `case` | 반드시 컴파일할 때 | 오류 |
| `constinit` 전역 변수(C++20) | 반드시 컴파일할 때 | 오류 |
| 전역 `const` 변수, 보통 전역 변수 | 상수식이면 컴파일할 때 | 경고 없이 부팅 때 실행. 컴파일러가 미리 계산해 줄 수도 있지만 보장은 없음 |
| 함수 안의 보통 식 | 컴파일러가 고름 | 실행 중에 계산 |

실행 중에 값을 바꿔야 하는 표라면 `constexpr`을 쓸 수 없습니다. C++20의 `constinit`을 붙이면 초기화 시점만 강제하고 값은 바꿀 수 있습니다. 이때 표는 `.data`에 놓여 플래시와 RAM을 1,024바이트씩 씁니다. 두 키워드와 `consteval`의 차이는 [Part 2-05](/blog/embedded/embedded-cpp/part2-05-consteval-constinit)에서 다룹니다.

### 함수 안의 식은 최적화에 달렸다

표의 마지막 줄을 확인합니다. `crc32()`에도 `constexpr`을 붙이고 표와 함께 헤더 `crc_ct.h`로 옮긴 뒤, 정해진 데이터의 CRC를 두 가지로 구합니다.

```cpp title="literal.cpp"
#include "crc_ct.h"   // crc.cpp above, with constexpr on crc_table and crc32()

constexpr std::uint8_t id[] = {'1', '2', '3', '4', '5', '6', '7', '8', '9'};
static_assert(crc32(id, sizeof id) == 0xCBF43926u);

std::uint32_t plain()  { return crc32(id, sizeof id); }
std::uint32_t forced() { constexpr std::uint32_t v = crc32(id, sizeof id); return v; }
```

| 옵션 | `plain()` | `forced()` |
|---|---|---|
| `-O0` | `crc32()`를 호출 | 상수 `0xcbf43926` |
| `-Os`, `-O2`, `-O3` | 상수 `0xcbf43926` | 상수 `0xcbf43926` |

`plain()`도 이 크기에서는 접혔지만 약속된 동작은 아닙니다. 디버그 빌드에서도 계산이 없어야 한다면 `forced()`처럼 `constexpr` 변수로 받습니다.

네 번째 줄의 `static_assert`는 표와 `crc32()`를 함께 시험합니다. 다항식을 잘못 적으면 테스트를 돌리기 전에 빌드가 멈춥니다. 상수식으로 계산할 때는 배열 밖을 건드리는 코드도 거절됩니다. `make_table()`의 조건을 `i <= table.size()`로 바꾸면 GCC는 `array subscript value '256' is outside the bounds`라는 오류를 냅니다. 실행 중이었다면 옆 메모리를 덮어쓰고 넘어갔을 코드입니다.

## 함수 안에 표를 두면 스택을 쓴다

표를 쓰는 함수가 하나뿐이면 함수 안으로 옮기고 싶어집니다. 이때 `constexpr`만 붙이면 표가 스택에 올라갑니다.

```cpp
// Bad: 1 KB on the stack at every call
std::uint32_t table_entry(std::uint8_t i) {
    constexpr auto table = make_table();
    return table[i];
}

// Good: one copy in .rodata
std::uint32_t table_entry(std::uint8_t i) {
    static constexpr auto table = make_table();
    return table[i];
}
```

`-fstack-usage`를 붙여 컴파일하면 함수마다 쓰는 스택이 `.su` 파일에 적힙니다.

| 선언 | `-O0` | `-Os`, `-O2`, `-O3` |
|---|---:|---:|
| `const auto` 또는 `constexpr auto` | 1,040 | 1,032 |
| `static constexpr auto` | 16 | 0 |

지역 변수는 호출할 때마다 새로 생기는 객체입니다. `constexpr`은 값이 미리 정해졌다는 뜻일 뿐 저장 기간을 바꾸지 않습니다. 이 GCC는 `-O3`에서도 `.rodata`의 원본을 `memcpy`로 스택에 옮긴 뒤 읽었습니다. RTOS 태스크의 스택이 1 KB라면 이 호출 하나로 넘칩니다. 값 하나짜리 상수에는 `static`이 필요 없고, **배열이나 표에는 붙입니다.**

## 상수식 안에서 못 하는 일

`constexpr` 함수라고 모든 코드를 컴파일할 때 돌릴 수는 없습니다. 표를 만들다 자주 걸리는 것들입니다. 반복문과 지역 변수는 C++14부터 쓸 수 있습니다. C++11에서는 `return` 하나로 써야 합니다.

| 하려는 일 | 결과 | 대신 |
|---|---|---|
| `constexpr`이 아닌 함수 호출 | 오류 | 그 함수에도 `constexpr`을 붙임 |
| 레지스터 주소를 포인터로 변환(`reinterpret_cast`) | 오류 | 주소는 정수로 계산하고, 변환은 접근할 때 |
| `throw`에 닿음 | C++23까지 오류 | 닿지 않으면 괜찮음 |
| `new`로 얻은 메모리를 결과로 남김 | 오류 | C++20부터 같은 계산 안에서 `delete`하면 됨 |

두 번째 줄은 레지스터를 다룰 때 바로 만납니다. 주소 계산까지는 컴파일할 때 끝낼 수 있습니다.

```cpp
constexpr std::uintptr_t gpio_base(int port) { return 0x40020000u + port * 0x400u; }  // STM32F4
constexpr std::uintptr_t kGpiodOdr = gpio_base(3) + 0x14;

void led_on() { *reinterpret_cast<volatile std::uint32_t*>(kGpiodOdr) |= 1u << 12; }
```

`kGpiodOdr`를 `constexpr` 포인터로 선언하면 GCC와 Clang 모두 거절합니다. 이 주소를 타입으로 감싸는 방법은 [Part 5-01](/blog/embedded/embedded-cpp/part5-01-register-abstraction)에서 다룹니다.

### `std::sin`은 C++23까지 상수식이 아니다

사인 표를 만들려고 `std::sin`을 부르면 컴파일러에 따라 결과가 갈립니다. `constexpr double s = std::sin(1.0);`을 GCC 14.2는 `-std=c++17 -pedantic`에서도 받아들였습니다. `sin`을 내장 함수로 알고 미리 계산해 주기 때문입니다. Clang 23.1.8은 `non-constexpr function 'sin' cannot be used in a constant expression`이라며 거절했습니다.

두 컴파일러를 모두 쓴다면 근사식을 직접 적습니다. 컴파일할 때만 도는 코드라서 느린 `double` 계산을 마음껏 써도 됩니다.

```cpp title="sine.cpp"
#include <array>
#include <cstdint>

constexpr double kPi = 3.14159265358979323846;

constexpr double sine(double x) {              // x in [0, 2*pi)
    if (x > kPi) x -= 2 * kPi;
    double sum = x, term = x;
    for (int n = 1; n < 10; ++n) {             // Taylor series
        term *= -x * x / ((2 * n) * (2 * n + 1));
        sum += term;
    }
    return sum;
}

constexpr std::array<std::int16_t, 256> make_sine_table() {
    std::array<std::int16_t, 256> table{};
    for (int i = 0; i < 256; ++i) {
        const double v = 32767 * sine(2 * kPi * i / 256);
        table[i] = static_cast<std::int16_t>(v < 0 ? v - 0.5 : v + 0.5);
    }
    return table;
}

constexpr auto sine_table = make_sine_table();
static_assert(sine_table[0] == 0 && sine_table[64] == 32767 && sine_table[192] == -32767);

std::int16_t sine_q15(std::uint8_t phase) { return sine_table[phase]; }
```

한 바퀴를 256으로 나눈 각도를 넣으면 32,767을 곱한 사인 값이 나옵니다. 부동소수점 장치가 없는 Cortex-M0용으로 컴파일해도 남는 것은 `.rodata` 512바이트와 `.text` 12바이트뿐이고, `double` 계산을 대신하는 라이브러리 함수는 필요하지 않습니다. PC에서 256칸을 `std::sin`으로 구해 반올림한 값과 비교하니 모두 같았습니다. `sine()`은 이 표를 만들 범위에서만 맞는 근사식이므로 일반 수학 함수로 쓰지 않습니다.

## `if constexpr` (C++17)

`constexpr`은 분기에도 붙습니다. 앞의 `crc32()`는 바이트 배열만 받는데, 버퍼와 정수를 모두 넘기고 싶다고 합시다. 정수는 낮은 바이트부터 풀어서 넘깁니다.

```cpp title="crc_of.h"
#include <type_traits>
#include "crc.h"

template <typename T>
std::uint32_t crc_of(const T& value) {
    if constexpr (std::is_unsigned_v<T>) {
        std::uint8_t bytes[sizeof(T)];
        for (std::size_t i = 0; i < sizeof(T); ++i) bytes[i] = std::uint8_t(value >> (8 * i));
        return crc32(bytes, sizeof(T));
    } else {
        return crc32(value.data(), value.size());   // std::array<std::uint8_t, N>
    }
}
```

`{'1', '2', '3', '4'}`를 담은 `std::array`와 `std::uint32_t{0x34333231}`을 넣으면 둘 다 `9be3e0a3`입니다. 여기서 `constexpr`을 빼고 보통 `if`로 쓰면 컴파일되지 않습니다. 정수를 넣었을 때도 `else` 가지를 검사하기 때문에 `request for member 'data' in 'value', which is of non-class type`이라는 오류가 납니다. `if constexpr`은 고르지 않은 가지를 그 타입으로 만들지 않습니다.

두 가지가 모든 타입에서 컴파일된다면 보통 `if`로도 충분합니다. 조건이 상수이면 GCC는 `-O0`에서도 실행되지 않을 가지를 지웁니다. 크기를 줄이려는 도구가 아니라 **컴파일되지 않는 가지를 치우는 도구**입니다. 템플릿이 아닌 함수에서는 버린 가지도 검사합니다. 타입을 가르는 조건은 [Part 2-09](/blog/embedded/embedded-cpp/part2-09-type-traits)에서 이어집니다.

## 자주 보는 함정과 안티패턴

### 1. `const`를 컴파일할 때의 상수로 여김

실행 중에 읽은 개수로 배열을 잡는 코드입니다. 변수에 `const`가 있어 안전해 보입니다.

```cpp
void collect() {
    const int n = read_count();   // const, but known only at run time
    int samples[n];               // variable length array: a compiler extension
}
```

`const`는 바꾸지 않겠다는 뜻이고 값이 언제 정해지는지는 말하지 않습니다. 위 배열은 표준 C++에 없는 가변 길이 배열이고, 스택을 얼마나 쓸지 미리 알 수 없습니다. GCC는 `-Wall -Wextra`로도 조용하고 `-pedantic`을 줘야 `ISO C++ forbids variable length array`라고 알립니다. 크기에 쓸 변수를 `constexpr int n`으로 선언하면 잘못된 초깃값이 그 줄에서 오류가 됩니다.

### 2. 표가 바뀌지 않는데 `const`를 뺌

`auto crc_table = make_table();`도 상수 초기화이므로 부팅 때 계산하지는 않습니다. 하지만 바꿀 수 있는 변수라서 `.data`에 놓이고, RAM 1,024바이트를 더 씁니다. `.init_array`만 확인하면 놓치므로 표의 심벌이 어느 섹션에 있는지도 봅니다.

### 3. 큰 constexpr LUT으로 컴파일 시간 폭증

LUT(Look-Up Table, 조회 표)를 크게 잡으면 컴파일러의 한도에 걸립니다. `int` 100만 개를 반복문으로 채우는 `constexpr auto huge = generate_table<1000000>();`을 두 컴파일러가 모두 거절했습니다.

```text
# Arm GNU Toolchain 14.2.Rel1 (GCC 14.2.1)
error: 'constexpr' loop iteration count exceeds limit of 262144 (use '-fconstexpr-loop-limit=' to increase the limit)

# Clang 23.1.8
error: constexpr variable 'huge' must be initialized by a constant expression
note: constexpr evaluation hit maximum step limit; possible infinite loop?
```

한도는 옵션으로 올릴 수 있지만 그만큼 컴파일이 오래 걸립니다. 더 조심할 것은 `const auto`로 선언했을 때입니다. 30만 개로 바꿔 `const`로 선언하니 GCC는 오류 없이 `.bss` 1,200,000바이트와 `.init_array`를 만들었습니다. 한도를 넘어도 `step()`을 빠뜨렸을 때처럼 조용히 부팅 때의 계산으로 넘어갑니다.

## 정리

표를 하나 만들 때 다음 순서로 정합니다.

1. 표를 만드는 함수와, 그 함수가 부르는 함수에 `constexpr`을 붙입니다.
2. 표의 선언에도 `constexpr`을 붙입니다. 함수 안에 둔다면 `static constexpr`입니다. 실행 중에 바꿀 표라면 `constinit`입니다.
3. 정답을 아는 입력 하나를 `static_assert`로 확인합니다.
4. `nm`으로 표가 `.rodata`에 있는지 봅니다. 남의 코드라서 선언을 바꿀 수 없을 때도 이 확인은 할 수 있습니다. 표의 이름은 없는데 `size -A`의 `.rodata`에 1,024바이트가 있다면, 함수 안의 표에 `static`을 빠뜨려 부를 때마다 스택에 복사하는 것입니다.

표도 공짜는 아닙니다. 컴파일할 때 만들면 플래시에서, 부팅 때 만들면 RAM에서 1,024바이트를 차지합니다. CRC를 가끔만 구한다면 표 없이 여덟 번 도는 쪽이 작습니다. 표를 써서 얼마나 빨라지는지는 [성능 분석 1-01](/blog/embedded/performance-engineering/part1-01-methodology)에서 같은 CRC로 쟀습니다.

## 관련 항목

- [Part 1-06: 스타트업 코드](/blog/embedded/embedded-cpp/part1-06-startup-code) — `.init_array`에 모인 함수를 누가 언제 부르는지
- [Part 2-05: consteval과 constinit](/blog/embedded/embedded-cpp/part2-05-consteval-constinit) — 컴파일할 때의 계산을 강제하는 C++20 키워드
- [C++20 초안 N4861: 상수식](https://timsong-cpp.github.io/cppwp/n4861/expr.const) — 상수식에서 할 수 없는 일의 전체 목록

## 다음 글

[Part 2-04: constexpr 고급](/blog/embedded/embedded-cpp/part2-04-constexpr-advanced)에서는 명령 번호 표를 컴파일할 때 정렬하고, 실행 중에 받은 번호를 그 표에서 찾습니다.
