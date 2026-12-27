---
title: "No-RTTI C++ 설계 — dynamic_cast 제거와 정적 타입 분기"
slug: "embedded/embedded-cpp/part3-08-no-rtti-design"
date: 2026-04-30T09:26:00
description: "-fno-rtti를 켜자 dynamic_cast가 컴파일되지 않습니다. 절전 전에 UART만 비우는 코드를 가상 함수, kind 번호, std::variant로 바꾸고, 새 드라이버가 늘었을 때 조용히 빠지는 방식과 빌드가 멈추는 방식을 가립니다."
series: "Embedded C++ for Real Systems"
seriesOrder: 26
tags: [cpp, embedded, no-rtti, variant, type-id, polymorphism]
type: tech
topics: ["embedded"]
---

## 한 줄 요약

> **`dynamic_cast`를 지울 때는 "이 객체가 UART인가?"를 다른 문법으로 다시 묻기 전에, 그 질문이 필요한지부터 봅니다.** 할 일을 가상 함수로 옮기면 대개 질문이 사라집니다. 꼭 물어야 해서 `kind == Kind::Uart`로 바꾸면 `Uart`를 상속한 클래스가 조용히 빠집니다. `dynamic_cast`는 파생 클래스도 찾아 주었기 때문입니다.

## 어떤 문제를 푸는가

배터리로 도는 기기가 잠들기 전에 할 일이 있습니다. UART에 아직 보내지 못한 바이트가 남아 있으면 다 나갈 때까지 기다려야 합니다. 클록이 먼저 멈추면 마지막 로그가 깨집니다. SPI 플래시는 기다릴 것이 없습니다. 드라이버를 한 배열로 관리하는 펌웨어라면 이런 코드가 나옵니다.

```cpp
static void finish(Driver* driver) {
    if (auto* uart = dynamic_cast<Uart*>(driver)) uart->drain();
}
```

`dynamic_cast`는 `driver`가 가리키는 객체가 `Uart`이면 그 주소를, 아니면 `nullptr`을 돌려줍니다. 실행 중에 객체의 타입을 알아내야 하므로 컴파일러가 클래스마다 남겨 둔 타입 정보가 필요합니다. 이 정보가 RTTI(Run-Time Type Information)입니다. 플래시를 줄이려고 `-fno-rtti`를 넣으면 빌드가 여기서 멈춥니다.

```text
sleep.cpp:20:22: error: 'dynamic_cast' not permitted with '-fno-rtti'
```

옵션을 도로 빼는 것도 답이 될 수 있습니다. 그래서 먼저 얼마를 내고 있었는지 보고, 이 한 줄을 바꾸는 방법을 비교합니다. 비교할 때는 지금 동작하는지만 보지 않습니다. **드라이버가 하나 늘었을 때도 맞는지**를 함께 봅니다.

## RTTI를 끄면 줄어드는 크기

비용은 두 군데서 생깁니다. 하나는 클래스마다 붙는 데이터입니다. 가상 함수가 있는 클래스마다 타입 정보와 이름 문자열이 플래시에 들어갑니다. [Part 1-01](/blog/embedded/embedded-cpp/part1-01-cpp-vs-c#2-rtti)의 클래스 세 개짜리 예제에서는 읽기 전용 데이터가 53바이트 늘었습니다. 클래스가 늘수록, 이름이 길수록 커집니다.

다른 하나는 라이브러리입니다. 뒤에서 비교할 드라이버 세 개짜리 프로그램을 Cortex-M4용으로 링크했습니다.

| 빌드 | 플래시 |
| --- | ---: |
| RTTI 켬, `dynamic_cast` 사용 | 1,544 B |
| RTTI 켬, `dynamic_cast`를 지우고 가상 함수 사용 | 1,340 B |
| RTTI 끔, 가상 함수 사용 | 196 B |

`dynamic_cast`를 지운 것만으로는 204바이트가 줄었습니다. 나머지는 `-fno-rtti`를 켜야 줄어듭니다. 타입 정보는 GCC의 C++ 표준 라이브러리인 libstdc++가 정의한 클래스의 객체입니다. 이 클래스에도 가상 함수가 있어서, 객체는 가상 함수 표를 가리키고 표는 다시 함수들을 가리킵니다. 그래서 `dynamic_cast`를 부르지 않아도 타입 정보가 남아 있으면 그 함수들까지 링크됩니다. 이 프로그램에서는 소멸자를 거쳐 `free()`까지 들어왔으므로 이미 힙을 쓰는 펌웨어라면 차이가 이보다 작습니다. 라이브러리 몫은 한 번만 들어오고, 클래스가 늘어도 더 커지는 것은 데이터 쪽입니다.

플래시가 넉넉하고 이미 `dynamic_cast`를 쓰고 있다면 켜 두어도 됩니다. 끄기로 했다면 다음 질문으로 넘어갑니다.

## 할 일을 드라이버에게 맡깁니다

`finish()`가 알고 싶은 것은 객체의 타입이 아니라 "잠들기 전에 할 일이 있는가"입니다. 그 답을 가장 잘 아는 것은 드라이버 자신입니다. `Driver`에 가상 함수를 하나 더하면 타입을 물을 필요가 없습니다.

```cpp
struct Driver {
    virtual void stop() = 0;
    virtual void prepare_sleep() {}               // most drivers have nothing to finish
};
struct Uart : Driver {
    void prepare_sleep() override { drain(); }
};

static void finish(Driver* driver) { driver->prepare_sleep(); }
```

1년 뒤 저전력 UART가 추가되어 `LowPowerUart`가 `Uart`를 상속한다고 합시다. `prepare_sleep()`도 함께 물려받으므로 고칠 곳이 없습니다.

약한 곳은 기본 구현입니다. 송신 큐가 있는 `Can` 드라이버를 만들면서 `prepare_sleep()`을 잊으면, 빈 기본 구현이 불리고 큐에 남은 메시지는 사라집니다. 빠뜨리면 안 되는 일이라면 기본 구현을 없애고 `= 0`으로 둡니다. 그러면 답하지 않은 드라이버가 빌드에서 걸립니다.

```text
sleep.cpp:31:5: error: cannot declare variable 'can' to be of abstract type 'Can'
```

대신 할 일이 없는 `Spi`에도 빈 함수를 적어야 합니다. 이 몇 줄은 "할 일이 없다고 정했다"는 기록이기도 합니다.

## 타입을 꼭 물어야 할 때

할 일을 `Driver`로 옮기기 어려운 때도 있습니다. 통신 속도를 바꾸는 설정 화면은 UART만 골라야 하는데, `set_baud()`를 모든 드라이버에 두는 것은 어색합니다. 이럴 때 고를 수 있는 방법이 세 가지입니다.

### 처음부터 `Uart`로 들고 있습니다

펌웨어의 드라이버는 대개 보드 파일에 이름이 있는 전역 객체입니다. 만든 곳에서는 `console`이 `Uart`라는 것을 압니다. 그렇다면 `Driver*` 배열에 넣어 타입을 잊은 뒤 되찾지 말고, `Uart*` 배열을 하나 더 둡니다.

```cpp
Uart* const uarts[] = {&console, &modem};
```

타입 검사도 캐스트도 없습니다. 드라이버를 추가할 때 배열 두 곳을 고쳐야 한다는 점만 주의합니다.

### 가상 함수로 묻습니다

기반 클래스가 `nullptr`을 돌려주고 `Uart`만 자기 자신을 돌려주게 합니다.

```cpp
struct Driver {
    virtual Uart* as_uart() { return nullptr; }
};
struct Uart : Driver {
    Uart* as_uart() override { return this; }
};

if (Uart* uart = driver->as_uart()) uart->drain();
```

`dynamic_cast`를 쓰던 자리에 그대로 들어가고, 상속한 `LowPowerUart`도 `Uart`로 답합니다. 묻고 싶은 타입마다 함수가 하나씩 늘어나므로 한두 가지를 물을 때 알맞습니다.

### 객체에 번호를 적습니다

클래스마다 번호를 정하고 생성자에서 적어 두는 방법입니다. 종류가 많거나, 같은 번호를 C 코드와 함께 써야 할 때 고릅니다.

```cpp
enum class Kind : std::uint8_t { Uart, LowPowerUart, LastUart = LowPowerUart, Spi };

if (driver->kind == Kind::Uart) static_cast<Uart*>(driver)->drain();      // Bad
```

`static_cast`는 검사하지 않습니다. 실제 객체가 `Uart`가 아니면 미정의 동작이므로, 안전은 앞의 비교에 달려 있습니다. 그런데 이 비교는 `dynamic_cast`와 뜻이 다릅니다. 콘솔 UART와 저전력 UART에 3바이트씩 남겨 두고 돌렸습니다.

```text
$ g++-16 -std=c++17 -fno-rtti -DTAG sleep.cpp -o sleep && ./sleep
console 0, modem 3 bytes unsent
```

`modem`은 `Uart`를 상속했지만 번호는 `LowPowerUart`입니다. `==`는 정확히 그 클래스만 찾으므로 3바이트를 남긴 채 잠듭니다. 경고도 오류도 없습니다.

![왼쪽은 Driver를 Uart와 Spi가 상속하고 Uart를 LowPowerUart가 상속하는 그림. 오른쪽은 kind 번호 0 Uart, 1 LowPowerUart, 2 Spi. ==는 0번 하나만 고르고, <= LastUart는 0번과 1번을 함께 고른다](/images/blog/embedded-cpp/diagrams/part3-08-kind-range.svg)

그래서 한 클래스와 그 자손의 번호를 붙여 두고 범위로 비교합니다.

```cpp
if (driver->kind <= Kind::LastUart) static_cast<Uart*>(driver)->drain();  // Good
```

RTTI를 쓰지 않는 LLVM도 이렇게 합니다. [LLVM 문서](https://llvm.org/docs/HowToSetUpLLVMStyleRTTI.html)는 번호를 상속 순서대로 놓고, 자식이 있는 클래스는 같은지가 아니라 범위로 검사하라고 적습니다. `LastUart`처럼 끝을 가리키는 이름을 두라는 조언도 여기에 있습니다. `Uart`가 0번이 아니라면 아래쪽 경계도 비교합니다.

범위도 **새 번호를 넣는 자리**를 틀리면 조용히 빠집니다. USB로 연결되는 `CdcUart`를 만들어 `Uart`를 상속하고, 번호는 습관대로 맨 뒤인 `Spi` 다음에 붙였습니다.

```cpp
enum class Kind : std::uint8_t { Uart, LowPowerUart, LastUart = LowPowerUart, Spi, CdcUart };
```

```text
console 0, modem 0, cdc 3 bytes unsent
```

`-Wall -Wextra`에서도 경고가 없습니다. 번호는 `LowPowerUart` 바로 뒤에 넣고 `LastUart`도 `CdcUart`로 옮깁니다. LLVM 문서도 자손의 번호를 범위 밖에 붙이는 버그를 예로 들어 주의를 줍니다. 번호를 로그나 통신에 쓰고 있어서 중간에 끼울 수 없다면 범위 비교는 맞지 않습니다. 이때는 `as_uart()`를 씁니다.

번호는 사람이 적으므로 다른 실수도 생깁니다. `Spi`의 생성자가 `Kind::Uart`를 넘겨도 컴파일됩니다. 이런 실수는 **호스트 시험을 RTTI를 켠 채로 빌드하면** 잡힙니다. 번호로 낸 답을 `dynamic_cast`의 답과 비교하면 됩니다.

```cpp title="check.cpp"
#include <cassert>
#include "drivers.h"

Uart* as_uart(Driver* driver) {
#ifdef EQUAL
    const bool yes = driver->kind == Kind::Uart;
#else
    const bool yes = driver->kind <= Kind::LastUart;
#endif
#ifdef __cpp_rtti                                 // host tests keep RTTI on
    assert(yes == (dynamic_cast<Uart*>(driver) != nullptr));
#endif
    return yes ? static_cast<Uart*>(driver) : nullptr;
}
int main() {
    Uart console;
    LowPowerUart modem;
    Spi flash;
    Driver* const each[] = {&console, &modem, &flash};    // one object of every class
    for (Driver* driver : each) as_uart(driver);
}
```

`__cpp_rtti`는 RTTI가 켜진 빌드에서만 정의되는 매크로입니다. 펌웨어는 `-fno-rtti`로 빌드하므로 `assert` 줄이 통째로 빠집니다. 범위 비교는 통과하고, `-DEQUAL`로 `==`를 고르면 `modem`에서 멈춥니다.

```text
$ g++-16 -std=c++17 -DRANGE check.cpp -o check && ./check
$ g++-16 -std=c++17 -DRANGE -DEQUAL check.cpp -o check && ./check
Assertion failed: (yes == (dynamic_cast<Uart*>(driver) != nullptr)), function as_uart, file check.cpp, line 11.
```

클래스를 새로 만들면 `each`에 객체를 하나 더 넣습니다. 앞의 `CdcUart`를 넣어 보니 같은 자리에서 멈췄습니다. 비교는 `as_uart()` 한 곳에만 두고 다른 코드는 이 함수를 부르게 합니다. 골라낼 타입이 여럿이면 타입마다 이런 함수를 하나씩 두고, 저마다 자기 번호의 범위를 검사합니다.

`enum`을 고칠 수 없는 라이브러리라면, 타입마다 변수나 함수를 하나 만들고 그 주소를 번호로 쓰기도 합니다. 주소도 정확히 그 타입일 때만 같으므로 `==`와 똑같이 파생 클래스를 놓칩니다.

`typeid(*driver) == typeid(Uart)`로 비교하던 코드도 `-fno-rtti`에서는 `cannot use 'typeid' with '-fno-rtti'`로 멈춥니다. 이 비교는 원래 정확히 그 클래스만 찾으므로 `kind ==`로 바꿔도 뜻이 같습니다.

## 종류가 정해져 있으면 `std::variant`

지금까지는 상속 계층을 그대로 두었습니다. 다룰 타입을 모두 적을 수 있다면 `std::variant`로 목록을 만들 수도 있습니다. 여러 타입 가운데 하나를 담고, 무엇이 들었는지 기억하는 상자입니다.

```cpp
using AnyDriver = std::variant<Uart*, LowPowerUart*, Spi*>;

static void finish(Uart& uart) { uart.drain(); }
static void finish(Spi&) {}                       // decided: nothing to finish
static void finish(AnyDriver driver) {
    std::visit([](auto* d) { finish(*d); }, driver);
}
```

`std::visit`은 지금 든 타입에 맞는 `finish()`를 부릅니다. `LowPowerUart`는 `Uart`를 상속했으니 `finish(Uart&)`가 받습니다. 좋은 점은 `Can`을 넣을 때 드러납니다. 목록에 없으면 배열에 넣는 줄에서, 목록에만 넣고 `finish(Can&)`을 만들지 않으면 `std::visit`에서 빌드가 멈춥니다.

```text
sleep.cpp:7:71: error: no matching function for call to 'finish(Can&)'
```

이 이점은 `finish(Driver&)`나 아무 타입이나 받는 템플릿을 두지 않을 때만 있습니다. 나머지를 받아 주는 함수가 있으면 `Can`도 조용히 지나갑니다. 왜 그런지는 [Part 4-06](/blog/embedded/embedded-cpp/part4-06-state-machine)에서 전이를 하나씩 지우며 확인합니다.

`variant`가 더 잘 맞는 자리는 드라이버보다 **이벤트처럼 값으로 주고받는 데이터**입니다. 상속으로 만들면 큐에 포인터를 넣어야 하고, 그 객체를 누가 언제 지울지 정해야 합니다. `variant`는 값을 안에 담으므로 큐에 그대로 복사합니다.

```cpp
struct Received { std::uint8_t byte; };
struct Button { std::uint8_t pin; bool pressed; };
struct Tick { std::uint32_t ms; };
using Event = std::variant<Received, Button, Tick>;

void on(const Received&);
void on(const Button&);
void on(const Tick&);
void dispatch(const Event& event) {
    std::visit([](const auto& e) { on(e); }, event);
}
```

Cortex-M4에서 `Event`는 8바이트입니다. 가장 큰 `Tick`이 4바이트이고, 번호 1바이트에 정렬이 더해집니다. 뒤집어 보면 가장 큰 타입이 모든 칸의 크기를 정합니다. 512바이트짜리 이벤트가 하나 끼면 큐의 모든 칸이 그만큼 커지므로, 그런 데이터는 버퍼에 두고 이벤트에는 포인터나 번호를 넣습니다.

## 새 드라이버가 늘었을 때

방법마다 드라이버를 두 가지로 늘려 보았습니다. 하나는 `Uart`를 상속한 `LowPowerUart`이고, 다른 하나는 자기 송신 큐가 있는데 잠들기 전 처리를 잊은 `Can`입니다.

| 방법 | `Uart`를 상속한 클래스 | 처리를 잊은 새 드라이버 | 플래시 | RAM |
| --- | --- | --- | ---: | ---: |
| `dynamic_cast` (RTTI 켬) | 맞음 | 조용함 | 1,544 B | 112 B |
| 가상 함수, 빈 기본 구현 | 맞음 | 조용함 | 196 B | 24 B |
| **가상 함수, `= 0`** | 맞음 | **빌드 오류** | — | — |
| `as_uart()` | 맞음 | 조용함 | 200 B | 24 B |
| `kind ==` | **조용히 빠짐** | 조용함 | 184 B | 36 B |
| `kind` 범위 | 번호를 범위 안에 넣으면 맞음, 맨 뒤에 붙이면 **조용히 빠짐** | 조용함 | 188 B | 36 B |
| **`std::variant`** | 맞음 | **빌드 오류** | 196 B | 24 B |

크기는 드라이버 객체 세 개를 포함한 작은 프로그램 전체의 값입니다. `= 0`은 크기를 따로 재지 않았습니다.

RTTI를 끈 방법끼리는 플래시가 16바이트 안에서 비슷합니다. **크기로 고를 일이 아니라, 빠뜨렸을 때 알려 주는지로 고릅니다.** RAM에서는 번호를 적는 쪽이 12바이트 더 씁니다. 번호는 1바이트지만 정렬 때문에 객체마다 4바이트가 늘었습니다.

<details>
<summary><code>drivers.h</code>, <code>sleep.cpp</code>, <code>cost.sh</code> — 위 표를 다시 만드는 코드</summary>

```cpp title="drivers.h"
#pragma once
#include <cstddef>
#include <cstdint>

enum class Kind : std::uint8_t { Uart, LowPowerUart, LastUart = LowPowerUart, Spi };

struct Uart;
struct Driver {
    virtual void stop() = 0;
#if defined(HOOK)
    virtual void prepare_sleep() {}               // most drivers have nothing to finish
#elif defined(AS_UART)
    virtual Uart* as_uart() { return nullptr; }
#endif
#if defined(TAG) || defined(RANGE)
    const Kind kind;
    explicit Driver(Kind k) : kind(k) {}
#else
    explicit Driver(Kind) {}
#endif
protected:
    ~Driver() = default;                          // nobody deletes through Driver*
};

struct Uart : Driver {
    explicit Uart(Kind k = Kind::Uart) : Driver(k) {}
    void stop() override {}
    void drain() { pending = 0; }                 // real code waits for the TC flag
    int pending = 3;                              // bytes still being sent
#if defined(HOOK)
    void prepare_sleep() override { drain(); }
#elif defined(AS_UART)
    Uart* as_uart() override { return this; }
#endif
};
struct LowPowerUart : Uart {                      // added a year later
    LowPowerUart() : Uart(Kind::LowPowerUart) {}
    void stop() override {}
};
struct Spi : Driver {
    Spi() : Driver(Kind::Spi) {}
    void stop() override {}
};
```

```cpp title="sleep.cpp"
#include "drivers.h"
#if defined(VARIANT)
#include <variant>
using AnyDriver = std::variant<Uart*, LowPowerUart*, Spi*>;
static void finish(Uart& uart) { uart.drain(); }
static void finish(Spi&) {}                       // decided: nothing to finish
static void finish(AnyDriver driver) { std::visit([](auto* d) { finish(*d); }, driver); }
#else
using AnyDriver = Driver*;
static void finish(Driver* driver) {
#if defined(HOOK)
    driver->prepare_sleep();
#elif defined(AS_UART)
    if (Uart* uart = driver->as_uart()) uart->drain();
#elif defined(TAG)
    if (driver->kind == Kind::Uart) static_cast<Uart*>(driver)->drain();
#elif defined(RANGE)
    if (driver->kind <= Kind::LastUart) static_cast<Uart*>(driver)->drain();
#else
    if (auto* uart = dynamic_cast<Uart*>(driver)) uart->drain();
#endif
}
#endif
void before_sleep(const AnyDriver* list, std::size_t n) {
    for (std::size_t i = 0; i < n; ++i) finish(list[i]);
}

Uart console;
LowPowerUart modem;
Spi flash;
extern "C" int run() {
    static const AnyDriver drivers[] = {&console, &modem, &flash};
    before_sleep(drivers, 3);
    return console.pending + modem.pending;
}
#ifndef __arm__
#include <cstdio>
int main() {
    run();
    std::printf("console %d, modem %d bytes unsent\n", console.pending, modem.pending);
}
#endif
```

```bash title="cost.sh"
#!/bin/bash
# flash and RAM of each way, linked for Cortex-M4
for way in CAST HOOK AS_UART TAG RANGE VARIANT; do
  rtti=-fno-rtti; [ $way = CAST ] && rtti=-frtti
  arm-none-eabi-g++ -mcpu=cortex-m4 -mthumb -std=c++17 -Os -fno-exceptions $rtti -D$way \
    -ffunction-sections -fdata-sections sleep.cpp -nostartfiles --specs=nano.specs --specs=nosys.specs \
    -Wl,--gc-sections,-e,run,-u,run -o $way.elf || exit 1
  echo "$way $(arm-none-eabi-size $way.elf | tail -1)"
done
```

Arm GNU Toolchain 14.2.Rel1에서 나온 결과입니다. 플래시는 `text + data`, RAM은 `data + bss`입니다. 스타트업 코드와 벡터 테이블은 들어 있지 않습니다. 앞 절의 1,340바이트는 `HOOK`을 `-frtti`로 빌드한 값(`text` 1,256, `data` 84)입니다.

```text
$ ./cost.sh
CAST    1460	     84	     28	   1572	    624	CAST.elf
HOOK     192	      4	     20	    216	     d8	HOOK.elf
AS_UART     196	      4	     20	    220	     dc	AS_UART.elf
TAG     180	      4	     32	    216	     d8	TAG.elf
RANGE     184	      4	     32	    220	     dc	RANGE.elf
VARIANT     192	      4	     20	    216	     d8	VARIANT.elf
```

`Can`을 넣은 시험은 다음 클래스를 `drivers.h` 끝에 두고, `Kind`의 맨 뒤에 `Can`을, `Spi flash;` 아래에 `Can can;`을, 배열 끝에 `&can`을 더한 것입니다. `before_sleep()`에 넘기는 개수도 4로 고칩니다.

```cpp
struct Can : Driver {                             // its transmit queue is forgotten
    Can() : Driver(Kind::Can) {}
    void stop() override {}
};
```

</details>

## 내 코드에 `dynamic_cast`가 없어도 걸리는 곳

### 링크에서 `undefined reference to 'typeinfo for …'`가 납니다

`-fno-rtti`로 빌드한 클래스를 다른 옵션으로 빌드한 코드가 상속하면 날 수 있습니다. 기반 클래스의 가상 함수 가운데 `.cpp` 파일에 정의한 것이 있을 때입니다. GCC는 그런 함수가 있는 파일에만 가상 함수 표와 타입 정보를 만들고, 다른 파일은 그것을 가져다 씁니다. 이 글의 `Driver`처럼 가상 함수가 모두 헤더에 있거나 `= 0`이면 쓰는 파일마다 만들므로 이 오류가 나지 않습니다.

RTTI는 기본으로 켜져 있으므로, 옵션을 빠뜨린 파일 하나나 따로 빌드한 라이브러리가 그런 코드가 됩니다. `stop()`을 `driver.cpp`에 정의한 `Driver`를 `-fno-rtti`로, 그것을 상속한 `Can`을 `-frtti`로 빌드해 링크했습니다.

```text
ld: app.o:(.rodata._ZTI3Can[_ZTI3Can]+0x8): undefined reference to `typeinfo for Driver'
```

`Can`의 타입 정보에는 기반 클래스의 타입 정보를 가리키는 칸이 있는데, `Driver` 쪽에서 그것을 만들지 않았습니다. [GCC 14.2 매뉴얼](https://gcc.gnu.org/onlinedocs/gcc-14.2.0/gcc/C_002b_002b-Dialect-Options.html#index-fno-rtti)도 `-fno-rtti` 클래스를 `-frtti` 클래스의 기반으로 쓰면 링크가 실패할 수 있다고 적습니다. 두 옵션을 바꿔 빌드했을 때는 링크됐습니다. 그래도 매뉴얼은 섞은 빌드가 동작하지 않을 수 있다고 하므로, **상속 관계가 걸친 코드는 한쪽 옵션으로 맞춥니다.**

모든 파일이 `-frtti`인데도 같은 메시지가 나온다면 원인이 다릅니다. `stop()`을 선언만 하고 어느 `.cpp`에도 정의하지 않은 경우입니다. `Can`이 `stop()`을 재정의했다면 빠진 함수의 이름은 나오지 않고, 위와 똑같은 한 줄만 나옵니다. 둘은 기반 클래스의 오브젝트 파일로 가릅니다.

```bash
arm-none-eabi-nm -C driver.o | grep Driver
```

`vtable for Driver`가 있는데 `typeinfo for Driver`가 없으면 그 파일이 `-fno-rtti`로 빌드된 것입니다. 둘 다 없으면 정의가 빠진 것이니, 기반 클래스에서 본문도 `= 0`도 없는 가상 함수를 찾습니다.

### `-fno-rtti`를 켰는데 크기가 줄지 않습니다

`-frtti`로 빌드한 클래스가 하나라도 최종 펌웨어에 남으면 앞에서 본 라이브러리 몫이 다시 들어옵니다. 따로 빌드해 둔 라이브러리에 가상 함수가 있는 클래스가 있으면 그럴 수 있습니다. 링크한 ELF에 타입 정보가 남았는지 봅니다.

```bash
arm-none-eabi-nm -C firmware.elf | grep typeinfo
```

`-fno-rtti`로 빌드한 `HOOK.elf`(위 `cost.sh`의 결과)에서는 한 줄도 나오지 않습니다. 이름이 보이면 그 클래스가 들어 있는 라이브러리부터 다시 빌드할 수 있는지 알아봅니다.

### 표준 라이브러리의 일부가 달라집니다

`std::any`와 `std::function`은 RTTI가 있어야만 쓸 수 있는 것이 아닙니다. libstdc++의 `any_cast`는 타입마다 따로 만들어지는 함수의 주소를 비교해 답합니다. 문제는 일부 멤버입니다. 호스트에서 `-std=c++17 -fno-rtti`로 돌려 본 결과입니다. GCC는 16.2.0, Clang은 23.1.8입니다.

| 쓰는 것 | GCC (libstdc++) | Clang (libc++) |
| --- | --- | --- |
| `std::any_cast<T>` | 됨 | 됨 |
| `std::any::type()` | 컴파일 오류 | 컴파일 오류 |
| `std::function` 호출 | 됨 | 됨 |
| `std::function::target<T>()` | 됨 | 컴파일 오류 |
| `std::function::target_type()` | 컴파일 오류 | 컴파일 오류 |
| `std::get_deleter<D>(shared_ptr)` | **늘 `nullptr`** | 컴파일 오류 |

마지막 줄을 조심합니다. libstdc++에서는 삭제자가 맞아도 `nullptr`이 나옵니다. 소스가 `#if __cpp_rtti`의 반대쪽에서 `return nullptr;`만 하기 때문입니다. 삭제자에 풀의 주소를 넣어 두고 `get_deleter`로 꺼내던 코드는 옵션 하나에 조용히 다른 길로 갑니다. RTTI를 끄기 전에 `get_deleter`를 검색해 봅니다. `any`와 `function`이 힙을 쓰는지는 RTTI와 별개이고, 담는 객체의 크기에 달렸습니다([Part 3-01](/blog/embedded/embedded-cpp/part3-01-no-dynamic-alloc#stdfunction-대신)).

예외도 별개입니다. `-fno-rtti`에서도 `throw`와 `catch`는 동작하고, 던지는 타입의 정보는 GCC가 필요한 만큼 만듭니다([Part 1-02](/blog/embedded/embedded-cpp/part1-02-compiler-flags#-fno-rtti--rtti-끄기)).

## 무엇을 고를까

`dynamic_cast`를 쓰던 자리마다 위에서부터 물어 처음 맞는 줄을 고릅니다.

| 상황 | 선택 |
| --- | --- |
| 타입마다 할 일이 다를 뿐이다 | 가상 함수. 잊으면 안 되는 일은 `= 0` |
| 객체를 만든 곳에서 타입을 안다 | `Uart*`로 따로 들고 있기 |
| 다룰 타입을 모두 적을 수 있고, 값으로 주고받는다 | `std::variant` |
| 한두 타입만 골라내면 된다 | `as_uart()` 같은 가상 함수 |
| 종류가 많거나 번호를 C 코드와 함께 쓴다 | `kind` 번호와 범위 비교. 새 번호는 범위 안에 넣고, 호스트에서 `dynamic_cast`로 검사 |
| 기반 클래스를 고칠 수 없고 타입도 모른다 | 그 부분에는 RTTI를 켜 둔다 |

구현이 빌드할 때 하나로 정해진다면 실행 중에 물을 일도, 가상 함수도 필요 없습니다. 이때는 [Part 2-08의 정적 다형성](/blog/embedded/embedded-cpp/part2-08-static-polymorphism)을 봅니다.

바꾼 뒤에는 **상속한 클래스를 하나 넣어 시험합니다.** `dynamic_cast`를 지우다가 생기는 실수는 기존 클래스로만 시험하면 나타나지 않습니다.

## 정리

- `dynamic_cast`는 파생 클래스도 찾습니다. `kind ==`와 주소 비교는 정확히 그 클래스만 찾고, 범위 비교는 새 번호를 범위 안에 넣었을 때만 맞습니다.
- 처리를 잊은 새 드라이버를 빌드에서 알려 준 것은 순수 가상 함수와 `std::variant`뿐이었습니다.
- 비용의 대부분은 타입 정보에 딸려 오는 라이브러리 코드였습니다. `dynamic_cast`를 지우는 것으로는 부족하고, 링크되는 클래스가 모두 `-fno-rtti`여야 사라집니다.
- `-fno-rtti`를 켜기 전에 라이브러리의 빌드 옵션과 `get_deleter`를 확인합니다.

## 참고 자료

- GCC 14.2 매뉴얼, [`-fno-rtti`](https://gcc.gnu.org/onlinedocs/gcc-14.2.0/gcc/C_002b_002b-Dialect-Options.html#index-fno-rtti) — 남는 `dynamic_cast`, 예외와의 관계, 섞은 빌드
- LLVM, [How to set up LLVM-style RTTI](https://llvm.org/docs/HowToSetUpLLVMStyleRTTI.html) — 번호의 순서와 범위 비교
- GCC 14.2.0 libstdc++ 소스: [`any`](https://github.com/gcc-mirror/gcc/blob/releases/gcc-14.2.0/libstdc%2B%2B-v3/include/std/any) — 함수 주소 비교, [`shared_ptr_base.h`](https://github.com/gcc-mirror/gcc/blob/releases/gcc-14.2.0/libstdc%2B%2B-v3/include/bits/shared_ptr_base.h) — RTTI가 없을 때의 `_M_get_deleter`

## 관련 항목

- [Part 1-03: 런타임 요구사항](/blog/embedded/embedded-cpp/part1-03-runtime-requirements#예외와-rtti--라이브러리와-테이블이-모두-필요합니다) — `dynamic_cast`가 어떤 라이브러리 함수를 링크하는지
- [Part 2-08: CRTP 패턴 분석](/blog/embedded/embedded-cpp/part2-08-static-polymorphism) — 타입이 빌드할 때 정해지는 경우
- [Part 4-06: State Machine](/blog/embedded/embedded-cpp/part4-06-state-machine) — 객체의 종류가 아니라 상태를 `std::variant`로 나누는 방법

## 다음 글

[Part 3-09: 스마트 포인터 선택](/blog/embedded/embedded-cpp/part3-09-smart-pointer-choice) — 객체가 무엇인지 정했으니, 누가 언제까지 살려 둘지를 정합니다.
