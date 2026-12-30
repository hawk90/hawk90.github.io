---
title: "consteval과 constinit 분석 — C++20 컴파일 타임 강제 메커니즘"
slug: "embedded/embedded-cpp/part2-05-consteval-constinit"
date: 2026-04-29T09:13:00
description: "클록을 42 MHz에서 16 MHz로 낮췄더니 UART 설정값이 0이 됐는데 빌드는 성공했습니다. consteval로 이런 호출을 컴파일 오류로 만들고, constinit으로 전역 설정이 부팅 중에 엉뚱한 클록으로 계산되는 일을 막습니다. 두 키워드가 막지 못하는 경우도 확인합니다."
series: "Embedded C++ for Real Systems"
seriesOrder: 13
tags: [cpp, embedded, cpp20, consteval, constinit, compile-time]
type: tech
topics: ["embedded"]
---

## 한 줄 요약

> **`constexpr` 함수는 컴파일할 때 계산해도 된다는 허락이고, 계산하라는 명령은 아닙니다.** 함수 호출을 반드시 컴파일할 때 끝내려면 `consteval`을, 전역 변수의 초깃값을 그렇게 하려면 `constinit`을 씁니다.

## 어떤 문제를 푸는가

UART의 속도는 클록을 나눠서 만듭니다. STM32F4에서 비트 하나를 16번 나눠 읽는 설정([16배 오버샘플링](/blog/embedded/modern-recipes/part1-04-uart-hardware))을 쓰면 `클록 / 속도`를 반올림한 값을 BRR(Baud Rate Register) 레지스터에 적습니다. 정확히 나눠떨어지지 않으므로 오차가 생기고, 너무 크면 통신이 깨집니다. 그래서 오차가 2%를 넘으면 0을 돌려주는 함수를 만들었습니다.

```cpp title="baud.h"
#pragma once
#include <cstdint>

// USART_BRR value for 16x oversampling, or 0 if no divider is within 2 % of the baud rate.
constexpr std::uint16_t find_divider(std::uint32_t clock_hz, std::uint32_t baud) {
    if (baud == 0) return 0;
    const std::uint64_t divider = (std::uint64_t{clock_hz} + baud / 2) / baud;   // rounded
    if (divider < 16 || divider > 0xffff) return 0;
    const std::uint64_t actual = clock_hz / divider;
    const std::uint64_t error = actual > baud ? actual - baud : baud - actual;
    return error * 50 > baud ? 0 : static_cast<std::uint16_t>(divider);
}
```

콘솔을 921600 baud로 엽니다. 클록과 속도가 모두 상수이니 컴파일러도 답을 압니다.

```cpp title="console.cpp"
#include <cstdio>
#include "baud.h"

#ifndef PCLK1_HZ
#define PCLK1_HZ 42'000'000
#endif
constexpr std::uint32_t kPclk1 = PCLK1_HZ;        // clock of the APB1 bus, feeds the UART

volatile std::uint32_t uart_brr;                  // stands in for the BRR register

int main() {
    uart_brr = find_divider(kPclk1, 921'600);
    std::printf("BRR %u\n", static_cast<unsigned>(uart_brr));
}
```

전력을 아끼려고 클록을 16 MHz로 낮춥니다.

```text
$ g++-16 -std=c++20 -Wall -Wextra console.cpp -o console && ./console
BRR 46
$ g++-16 -std=c++20 -Wall -Wextra -DPCLK1_HZ=16000000 console.cpp -o console && ./console
BRR 0
```

16 MHz로 만들 수 있는 가장 가까운 속도는 941176 baud이고 오차가 2.12%입니다. ST의 [참조 매뉴얼](https://www.st.com/resource/en/reference_manual/rm0090-stm32f405415-stm32f407417-stm32f427437-and-stm32f429439-advanced-armbased-32bit-mcus-stmicroelectronics.pdf) RM0090 Rev 23의 표 137에도 같은 값이 있습니다. 함수는 할 일을 했습니다. 0을 돌려줬는데 부르는 쪽이 확인하지 않았습니다. 경고가 없으니 보드에서 콘솔이 침묵한 뒤에야 압니다.

빌드할 때 이미 틀린 답을 알 수 있었으니, 빌드가 멈추는 쪽이 낫습니다. 이 일을 `consteval`이 합니다. 그다음에는 전역 변수에서 같은 계산이 엉뚱한 시점에 일어나는 문제를 `constinit`으로 막습니다.

## `consteval`: 틀린 호출은 컴파일되지 않는다

계산은 `find_divider()`에 그대로 두고, 상수로 부르는 창구를 하나 더 만듭니다.

```cpp title="baud_checked.h"
#pragma once
#include "baud.h"

void baud_rate_not_reachable();                   // declared only: calling it stops the build

consteval std::uint16_t baud_divider(std::uint32_t clock_hz, std::uint32_t baud) {
    const std::uint16_t divider = find_divider(clock_hz, baud);
    if (divider == 0) baud_rate_not_reachable();
    return divider;
}
```

`consteval` 함수를 부르면 그 자리에서 값이 정해져야 합니다. 정해지지 않으면 오류입니다. 표준은 이런 함수를 즉시 함수(immediate function)라고 부릅니다. `console.cpp`에서 헤더와 함수 이름만 바꾸면 42 MHz는 전처럼 46이 나오고, 16 MHz는 빌드가 멈춥니다. Arm GNU Toolchain의 메시지입니다.

```text
console.cpp:12:28: error: call to consteval function 'baud_divider(16000000, 921600)' is not a constant expression
baud_checked.h:8:46: error: call to non-'constexpr' function 'void baud_rate_not_reachable()'
```

첫 줄에 문제가 된 숫자가, 둘째 줄에 이유가 나옵니다. 컴파일러가 함수를 직접 따라가다가 실행할 수 없는 함수를 만난 것입니다. 그래서 `baud_rate_not_reachable()`은 `constexpr`이 아니어야 하고, 정의는 필요 없습니다. 이름이 그대로 오류 메시지가 되니 이유를 이름으로 적습니다.

이 자리에 `throw`를 쓰는 예제가 많습니다. 이 시리즈는 `-fno-exceptions`로 빌드하므로 `throw`는 잘못된 인자가 없어도 컴파일 오류가 됩니다. 앞의 방법은 두 경우에 모두 통합니다.

### 실행 중에만 아는 값은 받지 못한다

사용자가 메뉴에서 속도를 고른다면 값은 실행 중에 정해집니다. `consteval` 함수에는 넘길 수 없습니다.

```cpp
std::uint16_t from_menu(std::uint32_t baud) { return baud_divider(kPclk1, baud); }
// error: 'baud' is not a constant expression
```

그래서 창구를 둘로 나눴습니다. 상수라면 `baud_divider()`를, 실행 중의 값이라면 `find_divider()`를 부르고 0인지 확인합니다. 검사하는 코드는 하나뿐이라 두 결과가 갈라지지 않습니다.

```cpp title="uart.h"
#pragma once
#include "baud_checked.h"

constexpr std::uint32_t kPclk1 = 42'000'000;

struct Uart {
    std::uint32_t baud;
    std::uint16_t brr;
};

inline bool set_baud(Uart& uart, std::uint32_t baud) {
    const std::uint16_t brr = find_divider(kPclk1, baud);
    if (brr == 0) return false;                   // keep the old setting
    uart = {baud, brr};
    return true;
}
```

### `static_assert`로 충분할 때

부르는 곳이 하나뿐이면 C++17로도 됩니다.

```cpp
constexpr std::uint16_t kConsoleBrr = find_divider(kPclk1, 921'600);
static_assert(kConsoleBrr != 0, "921600 baud is not reachable");
```

다른 점은 누가 기억하느냐입니다. `static_assert`는 부르는 사람이 매번 적어야 하고, `consteval`은 함수를 만든 사람이 한 번 적습니다. 상수끼리 비교하는 조건, 예를 들어 "작업 수는 64 이하" 같은 것은 `static_assert` 한 줄이면 됩니다.

### 빠르게 하려고 쓰는 것은 아니다

`console.cpp`를 두 방법으로 만들어 오브젝트의 코드와 상수 크기를 쟀습니다. `main()`과 출력 문자열까지 더한 값이고, 클록은 42 MHz입니다.

| 최적화 | `find_divider()` (`constexpr`) | `baud_divider()` (`consteval`) |
| --- | ---: | ---: |
| `-O0` | 410바이트, 함수가 남음 | 48바이트 |
| `-Og` | 36바이트 | 36바이트 |
| `-Os` | 36바이트 | 36바이트 |

최적화를 켜면 `constexpr` 호출도 컴파일러가 미리 계산해 결과가 같습니다. 이것은 약속이 아니라 최적화이므로 함수가 복잡해지면 달라질 수 있습니다. `consteval`은 어느 옵션에서도 함수를 남기지 않습니다. 대신 디버거로 그 함수 안에 멈출 수도 없습니다. 값을 따라가 보려면 실행 중에도 부를 수 있는 `find_divider()`를 시험합니다.

## `constinit`: 부팅 중에 계산되지 않게 한다

이번에는 콘솔의 설정을 전역 변수에 담습니다. ST의 코드에는 지금 클록을 담은 변수 `SystemCoreClock`이 있으니 그것을 씁니다. 이 보드는 APB1 버스가 그 4분의 1로 돕니다.

```cpp title="global.cpp"
#include <cstdio>
#include "baud_checked.h"

#ifndef INIT
#define INIT
#endif

std::uint32_t SystemCoreClock = 16'000'000;       // the value ST's startup code begins with
void clock_init() { SystemCoreClock = 168'000'000; }   // the HAL updates it like this

struct Uart {
    std::uint32_t baud;
    std::uint16_t brr;
};
INIT Uart g_console{115'200, find_divider(SystemCoreClock / 4, 115'200)};

int main() {
    clock_init();
    std::printf("stored BRR %u, needed %u\n", static_cast<unsigned>(g_console.brr),
                static_cast<unsigned>(find_divider(SystemCoreClock / 4, 115'200)));
}
```

```text
$ g++-16 -std=c++20 -Wall -Wextra global.cpp -o global && ./global
stored BRR 35, needed 365
```

`g_console`은 `main()`보다 먼저 만들어집니다. 그때 `SystemCoreClock`은 아직 초깃값인 [16 MHz](https://github.com/STMicroelectronics/cmsis-device-f4/blob/v2.6.10/Source/Templates/system_stm32f4xx.c#L137)입니다. 168 MHz로 올리는 [`HAL_RCC_ClockConfig()`](https://github.com/STMicroelectronics/stm32f4xx-hal-driver/blob/v1.8.6/Src/stm32f4xx_hal_rcc.c#L719)는 `main()` 안에서 불립니다. [Part 1-06](/blog/embedded/embedded-cpp/part1-06-startup-code#생성자가-불릴-때-준비되지-않은-것)의 생성자와 같은 함정인데, 여기서는 생성자 없이 함수 호출 하나로 생겼습니다. 그래서 4 MHz로 계산한 35가 남았고, 이 값을 레지스터에 그대로 쓰면 42 MHz에서는 1.2 Mbaud가 됩니다. 문법이 맞고 함수가 `constexpr`이어도, 인자가 상수가 아니면 계산은 이렇게 실행 중으로 밀립니다. 이것을 동적 초기화라고 합니다.

변수 앞에 `constinit`을 붙이면 컴파일러가 이 상황을 거절합니다. `-DINIT=constinit`을 줘서 컴파일한 결과입니다.

```text
global.cpp:15:11: error: 'constinit' variable 'g_console' does not have a constant initializer
global.cpp:15:43: error: the value of 'SystemCoreClock' is not usable in a constant expression
```

둘째 줄이 원인을 가리킵니다. 고칠 방법은 둘입니다. 클록이 정해져 있다면 상수로 계산하고, 실행 중에 바뀐다면 `clock_init()` 뒤에 `set_baud()`로 설정합니다. 여기서는 정해진 쪽입니다.

```cpp title="uart.cpp"
#include <cstdio>
#include "uart.h"

constinit Uart g_console{115'200, baud_divider(kPclk1, 115'200)};

int main() {
    std::printf("start: %u\n", static_cast<unsigned>(g_console.brr));
    const bool ok = set_baud(g_console, 921'600);
    std::printf("921600: %s, %u\n", ok ? "ok" : "refused", static_cast<unsigned>(g_console.brr));
    const bool too_fast = set_baud(g_console, 4'000'000);
    std::printf("4000000: %s, %u\n", too_fast ? "ok" : "refused", static_cast<unsigned>(g_console.brr));
}
```

```text
start: 365
921600: ok, 46
4000000: refused, 46
```

`constinit`은 시작값만 묶습니다. 변수는 그 뒤에 바꿀 수 있어서 `set_baud()`가 동작합니다. 이 점이 `constexpr` 변수와 다릅니다. 이 예제의 `Uart`는 설정값만 들고 있습니다. 보드에서는 `brr`을 BRR 레지스터에 쓰는 코드가 더 필요합니다([Part 5-03](/blog/embedded/embedded-cpp/part5-03-peripheral-abstraction)). 두 키워드가 하는 일이 다르므로 한 변수에 `constinit`과 `constexpr`을 함께 쓰면 오류입니다.

### 네 가지 선언이 놓이는 곳

같은 값으로 초기화한 전역 변수를 Cortex-M4용 `-Os`로 만들어 위치를 봤습니다.

| 선언 | 놓인 곳 | 실행 중에 바꾸기 | 초깃값이 상수가 아니면 |
| --- | --- | --- | --- |
| `Uart g{…}` | `.data` (RAM과 플래시) | 됨 | 부팅 중에 계산. 알려 주지 않음 |
| `constinit Uart g{…}` | `.data` (RAM과 플래시) | 됨 | 컴파일 오류 |
| `constinit const Uart g{…}` | `.rodata` (플래시) | 안 됨 | 컴파일 오류 |
| `constexpr Uart g{…}` | `.rodata` (플래시) | 안 됨 | 컴파일 오류 |

첫 줄과 둘째 줄은 만들어진 결과가 같습니다. `constinit`은 코드를 바꾸는 것이 아니라 지금의 좋은 상태가 깨질 때 알려 주는 표시입니다. 초깃값이 0이면 둘 다 `.bss`로 가서 플래시를 쓰지 않습니다. 바꾸지 않을 값이라면 `constexpr`을 씁니다. RAM을 쓰지 않고, 배열 크기나 `static_assert`에도 쓸 수 있습니다.

`.data`의 초깃값은 부팅할 때 startup 코드가 플래시에서 RAM으로 복사합니다. 부팅 중에 함수를 불러 계산하는 것과는 다릅니다. 이 과정은 [Part 1-06](/blog/embedded/embedded-cpp/part1-06-startup-code)에 있습니다.

### `constinit`이 막지 못하는 것

- **설정과 실제 하드웨어가 다른 것.** `kPclk1`이 42 MHz라고 적혀 있어도 클록 설정이 실패하면 실제 값은 다릅니다. `clock_init()` 뒤에 `HAL_RCC_GetPCLK1Freq()`가 `kPclk1`과 같은지 한 번 확인합니다.
- **다른 전역 변수의 순서.** 이 변수는 안전해지지만, `constinit`이 없는 전역 객체끼리의 [초기화 순서 문제](/blog/embedded/embedded-cpp/part1-06-startup-code#순서에-기대지-않게-고치기)는 그대로입니다.
- **소멸자.** 소멸자가 하는 일이 있으면 `constinit`을 붙여도 부팅 때 도는 코드가 남습니다. 소멸자를 등록하는 `__aeabi_atexit` 호출이 `.init_array`에 들어갑니다. 본문이 빈 소멸자도 GCC 14.2에서는 남았고, 16.2의 `-Os`에서는 사라졌습니다. 등록하는 두 방식은 [Part 1-02](/blog/embedded/embedded-cpp/part1-02-compiler-flags#-fno-use-cxa-atexit--등록-방식-변경)에 있습니다.
- **지역 변수.** 함수 안의 보통 변수에는 붙일 수 없습니다. 함수 안의 `static` 변수에는 됩니다.

## 함수로 감싸면 상수가 아니게 된다

`baud_divider()`를 부르는 줄이 길어서 함수로 감싸면 상수를 넘겨도 오류가 납니다.

```cpp
constexpr std::uint16_t console_brr(std::uint32_t baud) { return baud_divider(kPclk1, baud); }
// error: 'baud' is not a constant expression
```

`constexpr` 함수는 실행 중에도 부를 수 있으므로, 컴파일러는 그 경우의 `baud`를 상수로 보지 않습니다. C++23에서도 같습니다. 푸는 방법은 셋입니다.

| 방법 | 결과 |
| --- | --- |
| 감싸는 함수도 `consteval`로 | 상수로만 부를 수 있음. 가장 단순함 |
| 값을 템플릿 인자로 `console_brr<115'200>()` | 됨. 템플릿 인자는 늘 상수 |
| C++23의 `if consteval` | 상수일 때와 실행 중일 때를 나눠 처리. 아래의 주의가 필요 |

인자 타입이 템플릿인 함수 `template <class T> constexpr … console_brr(T baud)`는 뜻밖에 통과합니다. C++20에 나중에 더해진 규칙([P2564R3](https://wg21.link/p2564r3), [GCC 14부터](https://gcc.gnu.org/projects/cxx-status.html))에 따라 컴파일러가 이런 함수를 `consteval`처럼 다루기 때문입니다. 실행 중의 값을 넘기면 역시 오류입니다. 예전 GCC에서는 되지 않으니 직접 `consteval`이라고 적는 편이 분명합니다.

### `if consteval`은 검사를 강제하지 않는다

```cpp title="either.cpp"
#include <cstdio>
#include "uart.h"

constexpr std::uint16_t any_brr(std::uint32_t baud) {
    if consteval { return baud_divider(kPclk1, baud); }     // checked
    else         { return find_divider(kPclk1, baud); }     // 0 if not reachable
}

int main() {
    const std::uint32_t speed = 4'000'000;
    std::uint16_t brr = any_brr(speed);                     // compiles
#ifdef STRICT
    constexpr std::uint16_t strict = any_brr(speed);        // does not compile
    brr = strict;
#endif
    std::printf("BRR %u\n", static_cast<unsigned>(brr));
}
```

4 Mbaud는 42 MHz로 만들 수 없는 속도입니다. 그런데 보통 변수에 받은 줄은 컴파일되고 0이 나옵니다. 인자가 상수여도 **결과를 상수로 요구하지 않으면** 실행 중에 부른 것으로 처리되기 때문입니다. `constexpr` 변수에 받은 줄은 오류가 납니다. 처음에 본 문제가 그대로 돌아온 셈이니, 검사가 목적이면 함수를 둘로 나눈 방법을 씁니다. `if consteval`은 두 경우의 **구현**이 달라야 할 때 씁니다. 실행 중에는 CPU의 명령을 쓰고 컴파일할 때는 같은 값을 내는 C++ 코드를 쓰는 식입니다. C++20의 `std::is_constant_evaluated()`도 같은 구분을 하지만, 그 분기 안에서는 인자를 `consteval` 함수로 넘길 수 없습니다.

### 주소는 꺼낼 수 없다

`auto p = &baud_divider;`는 `taking address of an immediate function` 오류입니다. 실행 중에 부를 함수가 없으니 주소도 없습니다. 콜백 표에 넣을 함수라면 `constexpr`로 둡니다.

## 상황별로 고르기

| 상황 | 쓸 것 |
| --- | --- |
| 상수로도, 실행 중의 값으로도 부르는 함수 | `constexpr`. 실패를 반환값으로 알림 |
| 상수로만 불러야 하고 틀리면 빌드를 멈출 함수 | `consteval` |
| 바꾸지 않을 전역 값 | `constexpr` |
| 시작값은 상수, 그 뒤에 바뀌는 전역 변수 | `constinit` |
| 상수끼리의 조건 하나 | `static_assert` |
| 실행 중에만 정해지는 시작값 | 아무것도 붙이지 않고 `main()`에서 순서대로 설정 |

`consteval`과 `constinit`은 C++20입니다. 처음 나온 C++20의 두 기능은 [GCC 11부터](https://gcc.gnu.org/projects/cxx-status.html) 모두 쓸 수 있고, 나중에 더해진 템플릿 규칙은 앞에서 본 대로 GCC 14부터입니다. C++17로 빌드하면 `'constinit' does not name a type` 같은 오류가 납니다. C++17에 머물러야 한다면 전역 변수가 `.init_array`에 들어갔는지 [오브젝트 파일에서 확인](/blog/embedded/embedded-cpp/part2-03-constexpr-basics#오브젝트-파일에서-확인하기)합니다. 표준을 올리는 판단은 [Part 1-08](/blog/embedded/embedded-cpp/part1-08-cpp-standard-choice)에 있습니다.

이 글의 실행 결과는 Apple Silicon Mac의 g++-16(16.2.0)에서 얻었고, 오류 메시지와 크기는 Arm GNU Toolchain 14.2.Rel1(GCC 14.2.1)에 `-std=c++20 -mcpu=cortex-m4 -mthumb -fno-exceptions -fno-rtti`를 줘서 얻었습니다. `if consteval` 예제만 `-std=c++23`입니다. 레지스터는 변수로 대신했으므로 실제 UART의 파형은 확인하지 않았습니다. Clang 23.1.8도 같은 줄에서 멈추고 문장만 다릅니다.

## 정리

- `constexpr` 함수에 상수를 넘겨도 검사 결과를 무시할 수 있습니다. 틀린 상수를 빌드에서 막으려면 `consteval` 창구를 둡니다.
- 실패할 때 `constexpr`이 아닌 함수를 부르면 그 이름이 오류 메시지에 나옵니다. `-fno-exceptions`에서도 됩니다.
- 전역 변수의 초깃값이 다른 변수를 읽으면 `main()` 전의 값으로 계산됩니다. `constinit`이 이것을 오류로 바꿉니다.
- `constinit` 변수는 바꿀 수 있습니다. 바꾸지 않을 값은 `constexpr`로 둬서 RAM을 아낍니다.
- 두 키워드는 계산한 시점만 보장합니다. 상수로 적은 클록이 실제와 같은지는 부팅한 뒤에 확인합니다.

## 관련 항목

- [Part 2-03: constexpr 기초](/blog/embedded/embedded-cpp/part2-03-constexpr-basics) — 표가 부팅 때 만들어지는지 확인하는 방법
- [Part 2-04: constexpr 고급](/blog/embedded/embedded-cpp/part2-04-constexpr-advanced) — 컴파일할 때 정렬하고 중복을 검사하기
- [Part 5-02: GPIO 추상화](/blog/embedded/embedded-cpp/part5-02-gpio-abstraction) — `consteval`로 핀과 기능의 조합을 검사하는 예
- [Part 5-03: Peripheral 추상화](/blog/embedded/embedded-cpp/part5-03-peripheral-abstraction) — BRR을 계산해 실제 UART 클래스에 쓰기
- [C++20의 상수식 규칙](https://timsong-cpp.github.io/cppwp/n4868/expr.const), [`constinit` 규칙](https://timsong-cpp.github.io/cppwp/n4868/dcl.constinit), [`if consteval` 제안 P1938R3](https://www.open-std.org/jtc1/sc22/wg21/docs/papers/2021/p1938r3.html)

## 다음 글

[Part 2-06: Templates 기초](/blog/embedded/embedded-cpp/part2-06-templates-basics) — 링 버퍼를 복사해 크기만 바꿨다가 생긴 버그에서 시작해, 타입과 크기를 인자로 받는 원본 하나로 합칩니다.
