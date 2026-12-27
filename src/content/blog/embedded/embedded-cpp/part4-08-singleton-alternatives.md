---
title: "Singleton 대안 패턴 — Service Locator·Static Init·Phantom"
slug: "embedded/embedded-cpp/part4-08-singleton-alternatives"
date: 2026-05-01T09:36:00
description: "순서만 바꿨는데 깨지는 시험과 UART가 하나 더 달린 새 보드로 singleton의 문제를 재현하고, 생성자 주입·constinit 전역·역할 태그·service locator로 나눠 풉니다. 인터럽트 핸들러처럼 전역이 필요한 곳도 정합니다."
series: "Embedded C++ for Real Systems"
seriesOrder: 36
tags: [cpp, embedded, singleton, dependency-injection, static-di, service-locator]
type: tech
topics: ["embedded"]
---

## 한 줄 요약

> **하드웨어가 하나뿐이라는 것은 전역 함수로 어디서나 꺼내 쓸 이유가 되지 않습니다.** 객체는 보드 코드에 하나 두고, 쓰는 쪽에는 생성자로 넘깁니다. 그러면 시험마다 새 가짜를 넣을 수 있고, UART가 둘이 되어도 클래스를 고치지 않습니다. 인자를 받지 못하는 인터럽트 핸들러만 그 객체를 이름으로 부릅니다.

## 어떤 문제를 푸는가

온도가 80도를 넘으면 UART로 로그를 남기는 코드가 있습니다. 로그를 찍는 UART는 보드에 하나뿐이니, 어디서나 `Console::instance()`로 꺼내 쓰게 했습니다. 객체를 하나만 만들고 전역 함수로 접근하게 하는 이 방식을 singleton이라고 합니다. 호스트에서 돌리는 시험에서는 보낸 글자를 문자열에 모아 둡니다.

```cpp title="singleton_test.cpp"
#include <cassert>
#include <cstdio>
#include <string>

class Console {                                   // the UART that prints the log
public:
    static Console& instance() {
        static Console console;
        return console;
    }
    void write(const char* text) { sent += text; }
    std::string sent;                             // the test build keeps the bytes
private:
    Console() = default;
};
class Thermostat {
public:
    void update(int celsius) {
        if (celsius > 80) Console::instance().write("overheat\n");
    }
};

void test_overheat_is_logged() {
    Thermostat t;
    t.update(90);
    assert(Console::instance().sent == "overheat\n");
}
void test_normal_is_silent() {
    Thermostat t;
    t.update(25);
    assert(Console::instance().sent.empty());
}
int main() {
#ifdef REVERSED
    test_normal_is_silent(); test_overheat_is_logged();
#else
    test_overheat_is_logged(); test_normal_is_silent();
#endif
    std::puts("both tests passed");
}
```

```text
$ g++-16 -std=c++20 singleton_test.cpp -o t && ./t
Assertion failed: (Console::instance().sent.empty()), function test_normal_is_silent, file singleton_test.cpp, line 31.
$ g++-16 -std=c++20 -DREVERSED singleton_test.cpp -o t && ./t
both tests passed
```

두 시험은 각각 옳습니다. 순서만 바꾸면 통과합니다. 앞 시험이 남긴 `overheat`를 뒤 시험이 보기 때문입니다. `Console`은 프로그램이 끝날 때까지 하나이므로, 시험을 나눠도 객체는 나뉘지 않습니다.

몇 달 뒤 새 보드가 나옵니다. UART가 하나 더 달렸고 거기에 모뎀이 붙었습니다. `Console::instance()`는 하나만 돌려주도록 만든 함수라, 두 번째 UART를 쓰려면 `Modem` 클래스를 복사해 만들거나 `instance(1)`처럼 번호를 받도록 고치고 부르는 곳을 모두 찾아야 합니다.

두 문제의 뿌리는 같습니다. **singleton은 서로 다른 결정 네 가지를 한꺼번에 내립니다.** 따로 떼어 놓으면 대안도 따로 고를 수 있습니다.

| singleton이 정하는 것 | 따로 정하면 |
| --- | --- |
| 객체가 하나뿐이다 | 보드 코드에서 하나만 만든다 |
| 어디서나 꺼내 쓴다 | 필요한 쪽에 생성자로 넘긴다 |
| 처음 부를 때 만들어진다 | 빌드할 때 값을 정하고, 하드웨어 설정은 `main()`에서 부른다 |
| 프로그램이 끝날 때까지 산다 | 보드 코드의 전역 객체로 두고, 쓰는 쪽은 참조만 갖는다 |

## 필요한 것을 생성자로 받습니다

`Thermostat`이 스스로 `Console`을 찾지 않고 생성자에서 받게 합니다. 이것을 의존성 주입(DI, Dependency Injection)이라고 합니다. 이름은 거창하지만 하는 일은 참조 하나를 멤버에 저장하는 것입니다.

```cpp title="thermostat.h"
#pragma once
#include "board.h"

class Thermostat {
public:
    explicit Thermostat(Writer& log) : log_(log) {}
    void update(int celsius) {
        if (celsius > 80) log_.write("overheat\n");
    }
private:
    Writer& log_;
};
```

`Writer`는 이 클래스가 필요한 것만 적은 인터페이스이고, 순수 가상 함수 `write()` 하나만 있습니다. UART인지, 보드가 무엇인지는 나오지 않습니다. 정의는 [뒤에 나올](#만드는-때와-설정하는-때를-나눕니다) `board.h`에 있으니, 아래 시험을 돌리려면 그 파일도 같은 폴더에 둡니다. 이제 시험마다 가짜를 새로 만듭니다.

```cpp title="injected_test.cpp"
#include <cassert>
#include <cstdio>
#include <string>
#include "thermostat.h"

struct FakeConsole final : Writer {
    std::string sent;
    void write(const char* text) override { sent += text; }
};

void test_overheat_is_logged() {
    FakeConsole console;
    Thermostat t{console};
    t.update(90);
    assert(console.sent == "overheat\n");
}
void test_normal_is_silent() {
    FakeConsole console;
    Thermostat t{console};
    t.update(25);
    assert(console.sent.empty());
}
int main() {
    test_overheat_is_logged(); test_normal_is_silent();
    std::puts("both tests passed");
}
```

두 시험은 순서와 상관없이 통과합니다. `console`이 시험 함수의 지역 변수라, 함수가 끝나면 남긴 글자도 함께 사라집니다.

펌웨어에서는 `main()`이 실제 UART를 넘깁니다. 클록과 핀을 켜는 `board_init()`은 드라이버의 `init()`보다 먼저 부릅니다.

```cpp title="main.cpp"
#include "thermostat.h"

constinit Uart console{0x40004400};               // USART2, ready before any code runs
void board_init();                                // clocks and pins
int read_celsius();

int main() {
    board_init();                                 // before any driver touches a register
    console.init(139);                            // 115200 baud from a 16 MHz clock
    Thermostat thermostat{console};               // the only place that knows both
    for (;;) thermostat.update(read_celsius());
}
```

![왼쪽은 Thermostat과 Gateway의 본문에서 각각 Console로 빨간 점선 화살표가 가는 그림. 오른쪽은 main()이 usart2, usart3을 Thermostat과 Gateway에 이어 주고, 두 클래스는 UART를 직접 가리키지 않는 그림](/images/blog/embedded-cpp/diagrams/part4-08-who-knows-uart.svg)

`Gateway`는 뒤에서 만들 모뎀 담당 클래스이고, `usart2`는 위 코드의 `console`과 같은 UART입니다. 왼쪽에서는 누가 UART를 쓰는지 알려면 함수 본문을 모두 읽어야 합니다. 오른쪽에서는 `main()`만 읽으면 됩니다. 보드가 바뀌어도 고칠 곳은 `main()`과 보드 코드입니다.

주입이 해결하지 않는 것도 있습니다. **두 태스크에 같은 UART를 넘기면 여전히 함께 쓰는 자원입니다.** 두 로그가 섞이지 않게 하는 잠금이나 큐는 `Uart` 쪽에 따로 있어야 합니다.

### 가상 함수의 비용이 걱정되면

인터페이스를 쓰면 호출할 때 함수 주소를 두 번에 걸쳐 읽습니다. 구현이 빌드할 때 정해진다면 `Writer&` 대신 타입을 템플릿 인자로 받을 수도 있습니다.

```cpp
template <typename Log>
class Thermostat {
public:
    explicit Thermostat(Log& log) : log_(log) {}
    void update(int celsius) {
        if (celsius > 80) log_.write("overheat\n");
    }
private:
    Log& log_;
};
```

부르는 쪽은 `Thermostat thermostat{console};` 그대로입니다. `Log`가 `Uart`인 것은 컴파일러가 알아냅니다. `update()`를 따로 컴파일해 `write()`를 부르는 명령을 비교했습니다. 툴체인은 Arm GNU Toolchain 14.2.Rel1, 옵션은 `-mcpu=cortex-m4 -mthumb -std=c++20 -Os -fno-exceptions -fno-rtti`이고, 아래의 다른 값도 같습니다.

| `Thermostat`이 받는 것 | `write()`를 부르는 명령 |
| --- | --- |
| `Writer&` | 주소를 읽는 `ldr` 두 개와 `bx r3` |
| 템플릿 인자, 가상 함수가 있고 `final`이 아닌 클래스 | 위와 같음 |
| 템플릿 인자, `final` 클래스 | `b.w`로 바로 분기 |
| 템플릿 인자, 가상 함수가 없는 클래스 | `b.w`로 바로 분기 |

두 번째 줄이 흔한 오해입니다. 템플릿으로 바꿔도, 받은 타입을 누군가 더 상속할 수 있으면 컴파일러는 호출할 함수를 확정하지 못합니다. 직접 호출을 원하면 구현 클래스에 `final`을 붙입니다.

반대로 인터페이스를 써도 간접 호출이 사라지는 때가 있습니다. 위 `main.cpp`에서는 `console`과 `Thermostat`이 한 파일에 보이므로, 컴파일러가 `Uart::write()`를 직접 부르는 `bl`을 냈습니다. UART로 한 글자를 보내는 시간은 115200 bps에서 약 87 µs(계산값)입니다. 로그처럼 느린 출력이라면 `ldr` 두 개를 아끼려고 템플릿을 쓸 이유가 없습니다. 어느 경계에서 비용이 커지는지는 [Part 5-04](/blog/embedded/embedded-cpp/part5-04-hal-design-patterns)에서 잽니다.

## 만드는 때와 설정하는 때를 나눕니다

singleton의 `static Console console;`은 함수를 처음 부를 때 생성자를 실행합니다. 이 방법을 Construct-On-First-Use라고 하며, [Part 1-06](/blog/embedded/embedded-cpp/part1-06-startup-code#static-초기화-순서--다른-tu-사이)에서는 전역 객체의 순서 문제를 푸는 데 썼습니다. 순서는 풀리지만 다른 문제가 남습니다. 생성자가 하드웨어를 설정하면, **설정하는 때를 처음 부른 코드가 정하게 됩니다.** 평소에는 `main()`이 먼저 부르다가, 어느 날 오류 로그가 인터럽트에서 처음 나가면 UART 설정이 핸들러 안에서 돕니다.

그렇다고 전역 객체로 옮기면 생성자가 `main()`보다 먼저 돕니다. `main()`에서 켜는 클록과 핀은 아직 준비되지 않았고, 다른 파일의 전역 객체와는 순서도 정해지지 않습니다. 이 순서 문제를 Static Initialization Order Fiasco라고 하며, Part 1-06의 같은 절에서 링크 순서만 바꿔 재현합니다.

두 문제를 함께 피하려면 생성자가 하는 일을 줄입니다. 주소만 저장하는 생성자를 `constexpr`로 만들고, 레지스터를 만지는 일은 `init()`으로 뺍니다.

```cpp title="board.h"
#pragma once
#include <cstdint>

struct Writer {                                   // what the application needs: a place to write
    virtual void write(const char* text) = 0;
protected:
    ~Writer() = default;
};

struct UartRegs { volatile std::uint32_t SR, DR, BRR, CR1; };     // STM32F4 USART, first four

class Uart final : public Writer {
public:
    constexpr explicit Uart(std::uintptr_t base) : base_(base) {}      // stores the address only
    Uart(const Uart&) = delete;
    Uart& operator=(const Uart&) = delete;
    void init(std::uint32_t divider) {            // clocks and pins are ready before this
        regs().BRR = divider;
        regs().CR1 = 1u << 13 | 1u << 3;          // UE, TE
    }
    void write(const char* text) override {
        for (; *text; ++text) {
            while (!(regs().SR & 1u << 7)) {}     // TXE
            regs().DR = static_cast<std::uint8_t>(*text);
        }
    }
private:
    UartRegs& regs() const { return *reinterpret_cast<UartRegs*>(base_); }
    std::uintptr_t base_;
};
```

`constinit Uart console{0x40004400};`은 객체의 값을 빌드할 때 정하라는 뜻이고, 그럴 수 없으면 컴파일 오류가 납니다([Part 2-05](/blog/embedded/embedded-cpp/part2-05-consteval-constinit)). 실행할 생성자가 없으니 순서 문제도 없습니다. C++20이 아니라면 `constinit`만 빼도 결과는 같습니다. 어겨도 알려 주지 않을 뿐입니다.

세 방법이 남기는 것을 비교하는 파일입니다.

```cpp title="once.cpp"
#include "board.h"

struct ReadyUart {                                // the constructor programs the hardware
    Uart uart{0x40004400};
    ReadyUart() { uart.init(139); }
};

#if defined(LAZY)                                 // runs at the first call
Uart& console() { static ReadyUart ready; return ready.uart; }
#elif defined(GLOBAL)                             // runs before main()
static ReadyUart ready;
Uart& console() { return ready.uart; }
#else                                             // nothing to run, main() calls init()
static constinit Uart uart{0x40004400};
Uart& console() { return uart; }
#endif
```

| 방법 | 설정하는 때 | `console()`과 초기화 코드 | 그 밖에 필요한 것 |
| --- | --- | ---: | --- |
| `-DLAZY`, 함수 안 `static` | 처음 부를 때 | 68 B | `__cxa_guard_acquire`, `__cxa_guard_release`, `.bss` 12 B |
| `-DGLOBAL`, 생성자가 설정 | `main()` 전 | 44 B | `.init_array` 4 B, `.bss` 8 B |
| `constinit`과 `init()` | `main()`에서 부를 때 | 8 B | `init()`을 부르는 코드, `.data` 8 B |

68바이트에는 두 번 만들지 않으려는 검사가 들어 있습니다. 이 검사는 부를 때마다 지나갑니다. 마지막 줄의 8바이트에는 `init()`이 빠져 있으므로 코드 크기만 보고 고를 표는 아닙니다. 볼 것은 두 번째 열입니다. `constinit` 쪽만 설정하는 때를 내가 정합니다.

동시에 처음 부르면 한쪽이 기다려 주리라는 기대도 이 툴체인에서는 맞지 않습니다. 베어메탈용 라이브러리의 검사 함수는 기다리지 않고 오류로 처리합니다([Part 1-03](/blog/embedded/embedded-cpp/part1-03-runtime-requirements#베어메탈의-guard는-잠그지-않습니다)). 생성자가 `constexpr`이고 값이 빌드할 때 정해지는 `static`이라면 검사도 붙지 않습니다.

## UART가 둘이면 바꿔 넘길 수 있습니다

새 보드에는 UART가 둘입니다. 모뎀을 다루는 `Gateway`는 로그용과 모뎀용을 모두 받습니다.

```cpp
Gateway(Writer& log, Writer& modem);

Gateway gateway{usart3, usart2};                  // swapped: usart2 is the log connector
```

두 인자의 타입이 같으니 순서를 바꿔도 컴파일됩니다. GCC와 Clang 모두 `-Wall -Wextra`에서 경고가 없습니다. 모뎀은 로그를 명령으로 받고, 로그 단자에는 `ATD12345`가 나옵니다.

값이 아니라 **역할**을 타입에 적으면 이 실수가 빌드에서 걸립니다.

```cpp title="ports.h"
#pragma once
#include "board.h"

template<typename Role>
struct Port { Writer& uart; };                    // a reference plus a name, nothing else
using LogPort = Port<struct LogRole>;
using ModemPort = Port<struct ModemRole>;
```

`LogRole`과 `ModemRole`은 선언만 있고 정의가 없는 타입입니다. 객체를 만들지 않고 이름만 빌려 씁니다. 이런 타입 인자를 phantom type이라고 합니다. `Gateway`가 두 역할을 받게 하고, 순서를 바꿔 넘겼습니다.

```cpp
Gateway(LogPort log, ModemPort modem) : log_(log.uart), modem_(modem.uart) {}

Gateway gateway{ModemPort{usart3}, LogPort{usart2}};      // swapped, rejected
```

```text
gateway.cpp:23:67: error: no matching function for call to 'Gateway::Gateway(<brace-enclosed initializer list>)'
```

바르게 넘긴 코드와 태그를 쓰지 않은 코드는 `.text`가 똑같이 56바이트였습니다. 대신 막는 범위는 정확히 여기까지입니다. `LogPort{usart3}`처럼 이름표를 잘못 붙이면 그대로 컴파일됩니다. 그래서 이름표는 보드 코드에서 한 번만 붙이고, 다른 곳에서는 만들지 않습니다.

<details>
<summary><code>gateway.cpp</code> 전체 — <code>-DPLAIN</code>은 태그 없이 바꿔 넘김, <code>-DSWAPPED</code>는 태그를 붙이고 바꿔 넘김</summary>

```cpp title="gateway.cpp"
#include "ports.h"

class Gateway {
public:
#ifdef PLAIN
    Gateway(Writer& log, Writer& modem) : log_(log), modem_(modem) {}
#else
    Gateway(LogPort log, ModemPort modem) : log_(log.uart), modem_(modem.uart) {}
#endif
    void connect() {
        log_.write("dialing\n");
        modem_.write("ATD12345\r");
    }
private:
    Writer& log_;
    Writer& modem_;
};

extern constinit Uart usart2, usart3;             // console connector, modem
#ifdef PLAIN
Gateway make() { return Gateway{usart3, usart2}; }                       // swapped, compiles
#elif defined(SWAPPED)
Gateway make() { return Gateway{ModemPort{usart3}, LogPort{usart2}}; }   // swapped, rejected
#else
Gateway make() { return Gateway{LogPort{usart2}, ModemPort{usart3}}; }
#endif
void dial(Gateway& gateway) { gateway.connect(); }
```

</details>

## 인터럽트 핸들러는 이름으로 부릅니다

벡터 테이블이 부르는 핸들러는 인자를 받지 못합니다. 생성자로 넘길 자리가 없으니, 여기서는 전역 객체가 필요합니다. 대신 그 이름이 보이는 범위를 파일 하나로 좁힙니다.

```cpp title="receiver.h"
#pragma once
#include "board.h"

class Receiver {
public:
    constexpr explicit Receiver(std::uintptr_t base) : base_(base) {}
    void on_interrupt() {                         // runs in the handler
        const auto& regs = *reinterpret_cast<const UartRegs*>(base_);
        last_ = static_cast<std::uint8_t>(regs.DR);
        ready_ = true;
    }
    bool take(std::uint8_t& byte);                // called from the main loop
private:
    std::uintptr_t base_;
    volatile std::uint8_t last_ = 0;
    volatile bool ready_ = false;
};
```

```cpp title="irq.cpp"
#include "receiver.h"

static constinit Receiver modem_rx{0x40004800};   // visible in this file only
extern "C" void USART3_IRQHandler() { modem_rx.on_interrupt(); }

void app_run(Receiver& rx);                       // the application gets a reference
int main() {
    app_run(modem_rx);
}
```

`static`을 붙인 `modem_rx`는 이 파일에서만 보입니다. 핸들러는 이름으로 부르고, 애플리케이션은 참조로 받습니다. 여기서는 `main()`이 같은 파일에 있어 바로 넘깁니다. `main()`이 다른 파일에 있다면 이 파일에 `Receiver& modem_receiver() { return modem_rx; }`를 두고 `main()`에서만 부릅니다. `app_run()`은 자기가 받은 것이 전역 객체인지 모르고 `Receiver`는 헤더에 있으므로, 시험에서는 가짜 레지스터의 주소로 만든 다른 `Receiver`를 넘깁니다.

`constinit`이 여기서 한 번 더 쓸모가 있습니다. 객체의 값이 시작 코드가 `.data`를 복사할 때 채워지므로, 그 뒤에 켜는 인터럽트는 덜 만들어진 객체를 볼 일이 없습니다. 이 예제는 받은 바이트를 하나만 담습니다. 여러 바이트를 넘기려면 [Part 4-04](/blog/embedded/embedded-cpp/part4-04-lock-free-container)의 큐를 씁니다.

## 로그처럼 어디서나 쓰는 것은

오류를 만날 수 있는 모든 클래스에 `Writer& log`를 넘기다 보면 생성자마다 인자가 하나씩 붙습니다. 이럴 때 전역 자리에 객체를 등록해 두고 필요한 곳에서 꺼내 쓰는 방법이 service locator입니다.

```cpp title="log.h"
#pragma once
#include "board.h"

class Log {                                       // diagnostics only: the program works without it
public:
    static void write(const char* text) {
        if (sink_) sink_->write(text); else ++dropped_;
    }
    static void set(Writer* sink) { sink_ = sink; }           // main(), before interrupts start
    static unsigned dropped() { return dropped_; }
private:
    static inline Writer* sink_ = nullptr;
    static inline unsigned dropped_ = 0;
};
```

singleton과 다른 점은 무엇을 쓸지 밖에서 정한다는 것입니다. 시험에서는 가짜를 등록하고, 끝나면 `Log::set(nullptr)`로 되돌립니다. 되돌리는 일을 잊으면 도입부처럼 앞 시험의 객체가 남고, 그 객체가 지역 변수였다면 사라진 객체를 부르게 됩니다. `Log::write()`를 쓴다는 사실이 생성자에 나타나지 않는 것도 singleton과 같습니다.

그래서 범위를 좁혀 씁니다. **없어도 프로그램이 똑같이 동작하는 진단 출력에만 씁니다.** 위 코드가 등록 전에 멈추지 않고 버린 개수를 세는 것도 그래서입니다. 모뎀이나 저장소처럼 없으면 일을 못 하는 것은 생성자로 받아, 빠뜨리면 컴파일되지 않게 합니다. 등록은 인터럽트와 스케줄러를 켜기 전에 한 번만 합니다. 도는 중에 바꾸면 다른 태스크가 옛 객체를 쓰고 있을 수 있습니다.

## 무엇을 고를까

| 상황 | 선택 |
| --- | --- |
| 없으면 일을 못 하는 드라이버나 저장소 | 생성자로 받는다 |
| 하드웨어 객체를 둘 곳 | 보드 코드의 `constinit` 전역, 설정은 `main()`에서 `init()` |
| 타입이 같은 인자를 둘 이상 받음 | 역할 태그 |
| 인터럽트 핸들러가 써야 함 | 보드 파일 안의 `static` 객체, 밖에는 참조로 |
| 로그, 통계처럼 없어도 되는 진단 | service locator |
| 자주 부르는 짧은 함수이고 구현이 빌드할 때 정해짐 | 템플릿 인자, 구현은 `final` |

이미 `instance()`가 퍼져 있는 코드라면 한 번에 바꾸지 않아도 됩니다. 시험하고 싶은 클래스 하나를 골라 생성자에서 참조를 받게 하고, 그 클래스를 만드는 곳에서 `Console::instance()`를 넘깁니다. `Console`은 `Writer`를 상속하도록만 고칩니다. 이렇게 한 클래스씩 옮기면 `instance()`를 부르는 곳이 점점 `main()` 쪽으로 모입니다. 한 곳만 남으면 전역 객체로 바꿉니다.

받은 참조를 멤버에 저장하면 객체가 사라진 뒤에도 쓸 위험이 생깁니다. 빌려준 객체가 더 오래 살아야 한다는 규칙은 [Part 3-10](/blog/embedded/embedded-cpp/part3-10-ownership-model)에서 다룹니다.

## 자주 하는 실수

### `instance()`에 설정값을 넘깁니다

`Console::instance(115200)`처럼 인자를 받게 만들면 처음 부를 때의 값만 쓰입니다. 두 번째로 `instance(9600)`을 불러도 `static` 객체는 이미 있으므로 9600은 조용히 버려집니다. 설정이 다른 객체가 필요하다는 신호이니 객체를 둘로 나눕니다.

### 소멸자에 정리를 맡깁니다

`main()`이 끝나지 않는 펌웨어에서는 전역 객체의 소멸자가 불리지 않습니다. 전원이 끊길 때도 마찬가지입니다. 플래시에 남은 데이터를 쓰는 일은 종료 절차에서 직접 부르는 함수로 만듭니다. 반대로 호스트 시험은 정상 종료하므로 소멸자가 만들어진 순서의 역순으로 불립니다. 먼저 사라진 singleton을 다른 소멸자가 쓰면 시험이 끝날 때만 죽습니다.

### 검사를 옵션으로 끕니다

`-fno-threadsafe-statics`는 함수 안 `static`의 검사를 가볍게 만듭니다. 크기를 줄이는 옵션처럼 보이지만, 두 실행 흐름이 동시에 처음 들어오면 생성자가 두 번 돌 수 있습니다([Part 1-02](/blog/embedded/embedded-cpp/part1-02-compiler-flags#-fno-threadsafe-statics--magic-static-끄기)). 검사가 아까우면 `constinit`으로 검사할 일을 없앱니다.

## 정리

- singleton은 개수, 접근 범위, 만드는 때, 수명을 한꺼번에 정합니다. 필요한 것은 대개 "하나만 만든다"뿐입니다.
- 순서를 바꾸면 깨지는 시험은 남아 있는 전역 상태를 의심합니다.
- 생성자는 값만 저장하고, 하드웨어 설정은 `main()`에서 부르는 `init()`에 둡니다.
- 전역 이름은 보드 코드와 `main()`에서만 씁니다. 인터럽트 핸들러가 쓰는 객체는 그 파일 안에서만 보이게 둡니다.

## 참고 자료

- C++20 표준 초안 N4861: [\[stmt.dcl\]](https://timsong-cpp.github.io/cppwp/n4861/stmt.dcl#4) — 함수 안 `static`의 초기화, [\[basic.start.dynamic\]](https://timsong-cpp.github.io/cppwp/n4861/basic.start.dynamic) — 전역 객체의 초기화 순서, [\[basic.start.term\]](https://timsong-cpp.github.io/cppwp/n4861/basic.start.term) — 소멸 순서, [\[dcl.constinit\]](https://timsong-cpp.github.io/cppwp/n4861/dcl.constinit)
- GCC 14.2 매뉴얼, [`-fno-threadsafe-statics`](https://gcc.gnu.org/onlinedocs/gcc-14.2.0/gcc/C_002b_002b-Dialect-Options.html#index-fno-threadsafe-statics)
- [STMicroelectronics RM0090](https://www.st.com/resource/en/reference_manual/rm0090-stm32f407-advanced-armbased-32bit-mcus-stmicroelectronics.pdf) — USART2, USART3의 주소와 `SR`, `DR`, `BRR`, `CR1`

## 관련 항목

- [Part 1-06: 스타트업 코드](/blog/embedded/embedded-cpp/part1-06-startup-code) — `main()` 전에 전역 객체가 만들어지는 순서
- [Part 4-05: Type-safe Flags](/blog/embedded/embedded-cpp/part4-05-type-safe-flags) — 숫자에 태그를 붙여 종류를 나누는 방법
- [Part 5-04: HAL 설계 패턴](/blog/embedded/embedded-cpp/part5-04-hal-design-patterns) — 주입할 인터페이스의 경계를 어디에 둘지

## 다음 글

[Part 5-01: Register 추상화](/blog/embedded/embedded-cpp/part5-01-register-abstraction) — 여기서 `UartRegs`로 묶어 둔 레지스터에 타입을 붙여, 잘못된 레지스터에 쓰는 실수를 컴파일 오류로 바꿉니다.
