---
title: "CRTP 패턴 분석 — vtable 없는 정적 다형성"
slug: "embedded/embedded-cpp/part2-08-static-polymorphism"
date: 2026-04-29T09:16:00
description: "UART와 SPI가 함께 쓰는 프레임 송신 코드를 CRTP로 만들어 가상 함수와 크기를 비교합니다. 포트가 하나면 작아지고 둘부터 커지는 이유, 기반 클래스 이름을 잘못 적었을 때의 메모리 손상을 막는 법을 봅니다."
series: "Embedded C++ for Real Systems"
seriesOrder: 16
tags: [cpp, embedded, crtp, polymorphism, virtual, zero-cost]
type: tech
topics: ["embedded"]
---

## 한 줄 요약

> **CRTP는 공통 코드를 타입마다 한 벌씩 만들어 가상 함수 호출을 없앱니다.** 쓰는 타입이 하나면 코드가 작아지고, 여럿이면 복사본 때문에 커질 수 있습니다.

## 어떤 문제를 푸는가

보드가 측정값을 프레임으로 묶어 UART로 보냅니다. 시작 표시를 보내고, 순번과 데이터를 보내고, 검사합을 붙이고, 끝 표시를 보냅니다. 이 순서는 어느 통신 포트를 쓰든 같고, 다른 것은 **바이트 하나를 내보내는 방법**뿐입니다.

그래서 공통 순서를 기반 클래스에 두고 `put()`만 가상 함수로 만들었습니다. 잘 동작합니다. 그런데 이 보드에는 UART 하나밖에 없습니다. 컴파일할 때 이미 정해진 `put()`을 실행 중에 표에서 찾아 부르고, 객체마다 표의 주소를 들고 있습니다. 이 비용을 없앨 수 있을까요? 그리고 나중에 SPI가 추가되어도 여전히 이득일까요?

CRTP(Curiously Recurring Template Pattern)는 기반 클래스가 자기를 상속할 클래스의 이름을 템플릿 인자로 받는 방법입니다. 기반 클래스가 상대를 미리 알고 있으니 가상 함수 없이 직접 부릅니다.

## CRTP의 구조

프레임을 보내는 기반 클래스입니다. `Port` 자리에 실제 포트 클래스가 들어옵니다.

```cpp title="frame.h"
#pragma once
#include <cstdint>

template <typename Port>
class FrameSender {
public:
    void send_frame(const std::uint8_t* data, std::uint8_t len) {
        std::uint8_t sum = seq_;
        self().put(0x7E);                         // start mark
        escaped(seq_++);
        for (std::uint8_t i = 0; i < len; ++i) { escaped(data[i]); sum += data[i]; }
        escaped(static_cast<std::uint8_t>(~sum));
        self().put(0x7E);                         // end mark
    }
private:
#ifndef OPEN
    friend Port;                                  // only Port can create this base
    FrameSender() = default;
    ~FrameSender() = default;
#endif
    Port& self() { return static_cast<Port&>(*this); }
    void escaped(std::uint8_t b) {                // the marks must not appear inside a frame
        if (b == 0x7E || b == 0x7D) { self().put(0x7D); b ^= 0x20; }
        self().put(b);
    }
    std::uint8_t seq_ = 0;
};
```

쓰는 쪽은 자기 이름을 넘기며 상속하고 `put()`만 만듭니다. PC에서 확인하려고 화면에 찍는 포트와 개수만 세는 포트를 만들었습니다. 두 `#ifdef` 부분은 뒤에서 일부러 틀려 볼 때 씁니다.

```cpp title="main.cpp"
#include <cstdio>
#include "frame.h"

struct ConsolePort : FrameSender<ConsolePort> {
    void put(std::uint8_t b) { std::printf(" %02x", b); }
};
struct CountPort : FrameSender<CountPort> {
    void put(std::uint8_t) { ++count; }
    int count = 0;
};
#ifdef WRONG_BASE                                 // copied from CountPort, one name left behind
struct DebugPort : FrameSender<CountPort> {
    void put(std::uint8_t b) { std::printf("<%02x>", b); }
};
DebugPort debug;
#endif

int main() {
    const std::uint8_t data[] = {0x10, 0x7E, 0x20};
    ConsolePort console;
    CountPort counter;
    console.send_frame(data, 3);
    std::printf("\n");
    counter.send_frame(data, 3);
    std::printf("%d bytes, sizeof %zu\n", counter.count, sizeof(ConsolePort));
#ifdef WRONG_BASE
    debug.send_frame(data, 3);
    std::printf("debug done\n");
#endif
#ifdef BY_BASE
    FrameSender<ConsolePort>* p = new ConsolePort;
    delete p;
#endif
}
```

```text
$ g++-16 -std=c++17 -Wall -Wextra main.cpp -o main && ./main
 7e 00 10 7d 5e 20 51 7e
8 bytes, sizeof 1
```

데이터 가운데의 `7E`는 끝 표시와 헷갈리지 않게 `7D 5E` 두 바이트로 바뀌었습니다. `sizeof`가 1인 것은 순번 `seq_` 하나만 들어 있기 때문입니다. 가상 함수 표(vtable)를 가리키는 포인터(vptr)가 없습니다. 멤버가 없는 기반 클래스라면 대개 크기를 늘리지 않습니다.

`self()`가 핵심입니다. `static_cast<Port&>(*this)`는 "나는 사실 `Port`의 일부다"라고 컴파일러에게 말합니다. 실행 중에 확인하지 않으므로, 이 말이 거짓이면 무슨 일이 생기는지는 뒤에서 봅니다.

## 무엇이 줄고 무엇이 늘어나나

이제 도입부의 질문에 답합니다. 같은 프레임 코드를 가상 함수로도 만들고, 포트를 하나씩 늘리며 Cortex-M4용 크기를 쟀습니다. 도구는 Arm GNU Toolchain 14.2.Rel1이고 옵션은 `-fno-exceptions -fno-rtti`입니다. 가상 함수 쪽은 `send_frame()`의 본문을 헤더에 둔 것과 `.cpp`에 둔 것을 따로 쟀습니다. 표의 값은 플래시에 들어가는 `text`(코드와 가상 함수 표)이고 단위는 바이트입니다.

`-Os`로 빌드한 결과입니다.

| 포트 수 | 가상 함수(헤더) | 가상 함수(`.cpp`) | CRTP |
| ---: | ---: | ---: | ---: |
| 1 | 148 | 164 | **124** |
| 2 | 216 | **208** | 248 |
| 3 | 272 | **260** | 396 |
| 4 | 320 | **304** | 536 |

`-O2`로 빌드한 결과입니다.

| 포트 수 | 가상 함수(헤더) | 가상 함수(`.cpp`) | CRTP |
| ---: | ---: | ---: | ---: |
| 1 | 208 | 216 | **180** |
| 2 | 416 | **260** | 360 |
| 3 | 636 | **312** | 544 |
| 4 | 864 | **360** | 740 |

전역 포트 객체가 쓰는 RAM은 `-Os`에서 포트 1개부터 4개까지 가상 함수가 8, 16, 24, 32바이트, CRTP가 1, 2, 3, 5바이트입니다.

포트가 하나면 CRTP가 작습니다. 가상 함수 표도, 표를 찾는 명령도 없기 때문입니다. **두 번째 포트부터는 본문을 `.cpp`에 둔 가상 함수가 가장 작습니다.** 그림이 이유를 보여 줍니다.

![왼쪽 가상 함수는 send_frame 하나가 UartPort와 SpiPort의 가상 함수 표를 거쳐 각자의 put을 부른다. 오른쪽 CRTP는 UartPort용 send_frame과 SpiPort용 send_frame이 따로 있고 각자의 put을 직접 부른다](/images/blog/embedded-cpp/diagrams/part2-08-crtp-vs-virtual.svg)

가상 함수에서는 `send_frame()`이 한 벌이고 포트마다 짧은 `put()`과 표만 늘어납니다. CRTP에서는 `FrameSender<UartPort>`와 `FrameSender<SpiPort>`가 서로 다른 타입이라 `send_frame()`까지 통째로 복사됩니다. 그래서 공통 코드가 길수록, 포트가 많을수록 CRTP가 불리합니다.

예외는 `-O2`의 헤더 쪽입니다. 가상 함수인데도 CRTP보다 큽니다. 본문이 헤더에 있으면 컴파일러가 `send_frame()`을 **부르는 자리마다 펼쳐 넣을 수 있고**, 그러면 가상 함수도 한 벌이 아니게 됩니다. 본문을 `.cpp`로 옮기면 부르는 쪽에서 본문이 보이지 않아 다시 한 벌이 됩니다. 플래시를 아끼려고 가상 함수를 고른다면 공통 함수의 본문은 `.cpp`에 둡니다.

뒤집히는 자리는 코드와 옵션에 따라 움직입니다.

- **공통 코드가 짧을 때:** `send_frame()`을 `put()`만 되풀이하는 한 줄로 줄였더니 `-Os`에서 포트 넷까지 CRTP가 작았습니다. 복사할 것이 거의 없기 때문입니다.
- **RTTI를 켰을 때:** `-fno-rtti`를 빼면 가상 함수 쪽에 타입 정보가 붙습니다. `-Os`에서 포트가 둘일 때도 CRTP가 248바이트로 작고(가상 함수는 헤더 281, `.cpp` 273), 셋부터 뒤집힙니다.

표의 숫자를 옮겨 쓰지 말고 자기 코드로 같은 비교를 합니다.

<details>
<summary>측정에 쓴 파일과 스크립트</summary>

```cpp title="frame_virtual.h"
#pragma once
#include <cstdint>

class FrameSender {
public:
#if defined(SPLIT)
    void send_frame(const std::uint8_t* data, std::uint8_t len);   // the body is in frame.cpp
#else
    void send_frame(const std::uint8_t* data, std::uint8_t len) {
        std::uint8_t sum = seq_;
        put(0x7E);
        escaped(seq_++);
        for (std::uint8_t i = 0; i < len; ++i) { escaped(data[i]); sum += data[i]; }
        escaped(static_cast<std::uint8_t>(~sum));
        put(0x7E);
    }
#endif
protected:
    ~FrameSender() = default;
private:
    virtual void put(std::uint8_t b) = 0;
    void escaped(std::uint8_t b) {
        if (b == 0x7E || b == 0x7D) { put(0x7D); b ^= 0x20; }
        put(b);
    }
    std::uint8_t seq_ = 0;
};
```

```cpp title="frame.cpp"
#include "frame_virtual.h"                         // built with -DSPLIT only

void FrameSender::send_frame(const std::uint8_t* data, std::uint8_t len) {
    std::uint8_t sum = seq_;
    put(0x7E);
    escaped(seq_++);
    for (std::uint8_t i = 0; i < len; ++i) { escaped(data[i]); sum += data[i]; }
    escaped(static_cast<std::uint8_t>(~sum));
    put(0x7E);
}
```

```cpp title="ports.cpp"
#include <cstdint>
#if defined(VIRTUAL)
#include "frame_virtual.h"
#define SENDER(Port) FrameSender
#elif defined(THIS)
#include "frame_this.h"
#define SENDER(Port) FrameSender
#else
#include "frame.h"
#define SENDER(Port) FrameSender<Port>
#endif
struct Regs { volatile std::uint32_t SR, DR; };
extern Regs uart, spi;
extern volatile std::uint32_t usb_space, usb_fifo;
extern std::uint8_t log_bytes[256];

struct UartPort : SENDER(UartPort) {
    void put(std::uint8_t b) { while (!(uart.SR & (1u << 7))) {} uart.DR = b; }
};
struct SpiPort : SENDER(SpiPort) {
    void put(std::uint8_t b) { while (!(spi.SR & (1u << 1))) {} spi.DR = b; }
};
struct UsbPort : SENDER(UsbPort) {
    void put(std::uint8_t b) { while (usb_space == 0) {} usb_fifo = b; }
};
struct LogPort : SENDER(LogPort) {
    void put(std::uint8_t b) { log_bytes[next_++] = b; }
    std::uint8_t next_ = 0;
};

UartPort uart_port;
void to_uart(const std::uint8_t* d, std::uint8_t n) { uart_port.send_frame(d, n); }
#if PORTS > 1
SpiPort spi_port;
void to_spi(const std::uint8_t* d, std::uint8_t n) { spi_port.send_frame(d, n); }
#endif
#if PORTS > 2
UsbPort usb_port;
void to_usb(const std::uint8_t* d, std::uint8_t n) { usb_port.send_frame(d, n); }
#endif
#if PORTS > 3
LogPort log_port;
void to_log(const std::uint8_t* d, std::uint8_t n) { log_port.send_frame(d, n); }
#endif
```

```bash title="sizes.sh"
#!/bin/bash
# usage: ./sizes.sh -Os        text/RAM of each design with one to four ports
CXX="arm-none-eabi-g++ -std=c++23 -mcpu=cortex-m4 -mthumb -fno-exceptions -fno-rtti $1"
for design in VIRTUAL SPLIT CRTP THIS; do          # SPLIT: virtual, send_frame() in frame.cpp
    printf '%-8s' $design
    for ports in 1 2 3 4; do
        flags="-D$design -DPORTS=$ports"; files=ports.o
        [ $design = SPLIT ] && flags="$flags -DVIRTUAL" && files="ports.o frame.o"
        for file in $files; do $CXX $flags -c ${file%.o}.cpp -o $file || exit 1; done
        printf ' %s' "$(arm-none-eabi-size $files | awk 'NR > 1 { t += $1; r += $2 + $3 } END { print t "/" r }')"
    done
    echo
done
```

```text
$ chmod +x sizes.sh && ./sizes.sh -Os && ./sizes.sh -O2
VIRTUAL  148/8 216/16 272/24 320/32
SPLIT    164/8 208/16 260/24 304/32
CRTP     124/1 248/2 396/3 536/5
THIS     124/1 248/2 396/3 536/5
VIRTUAL  208/8 416/16 636/24 864/32
SPLIT    216/8 260/16 312/24 360/32
CRTP     180/1 360/5 544/9 740/14
THIS     180/1 360/5 544/9 740/14
```

`uart`, `spi` 같은 레지스터는 선언만 있어 링크되지 않습니다. 오브젝트 파일의 크기만 비교합니다. `SPLIT`은 본문을 `.cpp`에 둔 가상 함수이고 두 오브젝트를 더한 값입니다. `THIS`는 뒤에서 볼 C++23 방식입니다. `-O2`에서 RAM이 5, 9로 커지는 것은 1바이트 객체 사이에 들어간 정렬용 빈칸까지 센 값입니다.

</details>

### 빨라지는가

`-Os`의 가상 함수(헤더) 쪽에서 바이트 하나를 보내는 끝부분에서 호출과 관계있는 세 줄만 옮겼습니다. 객체에서 표의 주소를, 표에서 `put()`의 주소를 읽은 다음 그 주소로 갑니다.

```text
  1a:	ldr	r3, [r5, #0]       # the vptr
  20:	ldr	r3, [r3, #0]       # the address of put()
  26:	bx	r3
```

CRTP에서는 이 세 줄이 없어지고 그 자리에 상태 레지스터를 기다리는 `put()`의 본문이 들어왔습니다. 명령 몇 개의 차이입니다. 115,200 bps UART에서 한 바이트(10비트)를 보내는 데 약 86.8 µs가 걸리니(계산값), 168 MHz CPU라면 그동안 14,000 사이클 넘게 기다립니다. **느린 선로를 폴링하는 코드라면 간접 호출을 없애도 전송이 빨라지지 않습니다.** 차이가 의미를 갖는 곳은 기다림 없이 메모리나 FIFO에 쓰는 짧은 함수를 아주 자주 부를 때입니다. 이때도 [디스어셈블](/blog/embedded/embedded-cpp/part1-01-cpp-vs-c#핀을-켜는-명령이-달라질까)로 호출이 정말 사라졌는지 확인합니다.

## 컴파일러가 알려 주지 않는 실수

### 기반 클래스의 이름을 잘못 적기

`CountPort`를 복사해 `DebugPort`를 만들면서 상속 줄의 이름을 고치지 않았습니다. `struct DebugPort : FrameSender<CountPort>`입니다. `-DOPEN`은 `frame.h`의 `private` 생성자와 `friend`를 빼는 옵션입니다.

```text
$ g++-16 -std=c++17 -Wall -Wextra -DWRONG_BASE -DOPEN main.cpp -o wrong && ./wrong
 7e 00 10 7d 5e 20 51 7e
8 bytes, sizeof 1
debug done
```

경고도 없이 끝났는데, `debug`가 찍어야 할 `<7e>`가 하나도 없습니다. `FrameSender<CountPort>`는 자기가 `CountPort`의 일부라고 믿고 `CountPort::put()`을 불렀습니다. `DebugPort`에는 `count`가 없으니, **이 함수는 객체 바로 뒤에 있는 남의 메모리를 8번 고쳤습니다.** 주소 검사기(AddressSanitizer)를 켜면 드러납니다. 출력에서 앞의 세 줄만 줄여 옮겼습니다.

```text
$ g++-16 -std=c++17 -g -fsanitize=address -DWRONG_BASE -DOPEN main.cpp -o wrong && ./wrong
==20635==ERROR: AddressSanitizer: global-buffer-overflow on address 0x00010217c164
READ of size 4 at 0x00010217c164 thread T0
    #0 0x00010217489c in CountPort::put(unsigned char) main.cpp:8
```

`-DOPEN`을 빼면 이 실수는 빌드에서 멈춥니다. 생성자가 `private`이고 `friend Port`만 부를 수 있어서, `DebugPort`는 `FrameSender<CountPort>`를 만들 자격이 없습니다.

```text
main.cpp:15:11: error: use of deleted function 'DebugPort::DebugPort()'
main.cpp:12:8: error: 'constexpr FrameSender<Port>::FrameSender() [with Port = CountPort]' is private within this context
```

CRTP 기반 클래스를 만들 때는 이 세 줄을 늘 함께 적습니다. 소멸자도 `private`이므로 `FrameSender<ConsolePort>*`로 `delete`하는 코드(`-DBY_BASE`)도 막힙니다. 가상 소멸자가 없는 기반 클래스의 포인터로 파생 객체를 지우는 것은 [미정의 동작](https://eel.is/c++draft/expr.delete)입니다.

### 기반 클래스의 생성자에서 파생 클래스를 부르기

초기화를 자동으로 해 주려고 기반 클래스의 생성자에서 `init()`을 불렀습니다.

```cpp title="early.cpp"
#include <cstdio>
template <typename Port> struct Driver {
#ifdef EARLY
    Driver() { static_cast<Port&>(*this).init(); }          // Bad: Port's members do not exist yet
#endif
    void start() { static_cast<Port&>(*this).init(); }      // Good: called on a finished object
};
struct Uart : Driver<Uart> {
    int baud = 115200;
    void init() { std::printf("init at %d baud\n", baud); }
};
Uart uart;
int main() { uart.start(); }
```

```text
$ g++-16 -std=c++17 -Wall -Wextra -DEARLY early.cpp -o early && ./early
init at 0 baud
init at 115200 baud
```

기반 클래스가 먼저 만들어지므로 그 시점에는 `baud = 115200`이 아직 실행되지 않았습니다. 여기서는 전역 객체라 0이 보였지만 정해진 값이 아니고, 미정의 동작입니다. 이 경우에도 경고는 없습니다. 객체를 다 만든 뒤 `start()`를 부릅니다. 소멸자도 순서만 반대일 뿐 같습니다. 기반 클래스의 소멸자가 돌 때 파생 클래스의 멤버는 이미 없습니다.

## C++20 concepts + CRTP

`put()`을 빠뜨리면 어떻게 될까요? 템플릿의 멤버 함수는 부를 때 만들어지므로, 클래스를 정의하고 객체를 만드는 것까지는 오류가 없습니다. `send_frame()`을 처음 부른 곳에서야 `'struct EmptyPort' has no member named 'put'`이 `frame.h` 안을 가리키며 나옵니다.

더 일찍 확인하려고 기반 클래스의 템플릿 인자에 concept을 걸고 싶어집니다. 그런데 그러면 **올바른 포트도 거부됩니다.** `struct UartPort : FrameSender<UartPort>`에서 콜론 뒤를 읽는 순간 `UartPort`는 이름만 있고 내용이 없습니다. `put()`이 있느냐고 물으면 답은 늘 "없다"입니다. 검사는 클래스 정의가 끝난 다음 줄에 둡니다.

```cpp title="concept.cpp"
#include <concepts>
#include <cstdint>
template <typename P>
concept BytePort = requires(P& port, std::uint8_t b) { { port.put(b) } -> std::same_as<void>; };

#ifdef ON_BASE
template <BytePort Port> class FrameSender {};    // Bad: rejects every port
#else
template <typename Port> class FrameSender {};
#endif
struct UartPort : FrameSender<UartPort> { void put(std::uint8_t) {} };
static_assert(BytePort<UartPort>);                // Good: UartPort is complete here
#ifdef MISSING
struct EmptyPort : FrameSender<EmptyPort> {};
static_assert(BytePort<EmptyPort>);
#endif
```

`clang++ -std=c++20 -fsyntax-only concept.cpp`(Clang 23.1.8)에 매크로를 하나씩 준 결과입니다. 각각 첫 오류와 이유만 옮겼습니다.

```text
-DON_BASE
concept.cpp:11:19: error: constraints not satisfied for class template 'FrameSender' [with Port = UartPort]
-DMISSING
concept.cpp:15:15: error: static assertion failed
concept.cpp:4:63: note: because 'port.put(b)' would be invalid: no member named 'put' in 'EmptyPort'
```

기반 클래스 안의 멤버 함수에 `requires`를 거는 방법도 있습니다. 조건은 그 함수를 부를 때 검사하고, 그때는 포트 클래스가 완성되어 있습니다.

```cpp title="member.cpp"
#include <concepts>
#include <cstdint>
template <typename P>
concept BytePort = requires(P& port, std::uint8_t b) { { port.put(b) } -> std::same_as<void>; };

template <typename Port> class FrameSender {
public:
    void send_byte(std::uint8_t b) requires BytePort<Port> { static_cast<Port&>(*this).put(b); }
};
struct UartPort : FrameSender<UartPort> { void put(std::uint8_t) {} };
struct EmptyPort : FrameSender<EmptyPort> {};

int main() {
    UartPort uart;
    uart.send_byte(1);
#ifdef MISSING
    EmptyPort empty;
    empty.send_byte(1);                           // error: constraints not satisfied
#endif
}
```

오류가 `frame.h` 안이 아니라 **부른 줄**을 가리키고 `put`이 없다는 이유도 함께 나옵니다. 다만 부르는 코드가 없으면 검사도 하지 않습니다. 클래스를 만든 자리에서 바로 알고 싶다면 `static_assert`를 씁니다. 조건을 적는 자리와 엄격함은 [Part 2-10](/blog/embedded/embedded-cpp/part2-10-concepts#조건을-적는-자리)에서 다룹니다.

## C++23에서는 템플릿 인자가 필요 없습니다

C++23에서는 멤버 함수의 첫 인자로 자기 객체를 명시할 수 있습니다. `this auto& self`라고 적으면 `self`는 함수를 부른 **실제 타입**이 됩니다. 기반 클래스는 템플릿이 아니어도 됩니다.

```cpp title="frame_this.h"
#pragma once
#include <cstdint>

class FrameSender {
public:
    void send_frame(this auto& self, const std::uint8_t* data, std::uint8_t len) {
        std::uint8_t sum = self.seq_;
        self.put(0x7E);
        self.escaped(self.seq_++);
        for (std::uint8_t i = 0; i < len; ++i) { self.escaped(data[i]); sum += data[i]; }
        self.escaped(static_cast<std::uint8_t>(~sum));
        self.put(0x7E);
    }
protected:
    ~FrameSender() = default;
    void escaped(this auto& self, std::uint8_t b) {
        if (b == 0x7E || b == 0x7D) { self.put(0x7D); b ^= 0x20; }
        self.put(b);
    }
    std::uint8_t seq_ = 0;
};
```

포트는 `struct UartPort : FrameSender`로 상속합니다. 넘길 이름이 없으니 잘못 적을 수도 없고 `static_cast`도 사라집니다. 앞의 크기 비교에서는 CRTP와 바이트 수가 모두 같았습니다. 타입마다 복사본이 생기는 것도 같습니다. 이 기능은 [GCC 14](https://gcc.gnu.org/projects/cxx-status.html)와 [Clang 18](https://clang.llvm.org/cxx_status.html)부터 있습니다. 프로젝트가 C++23을 켤 수 있다면([Part 1-08](/blog/embedded/embedded-cpp/part1-08-cpp-standard-choice)) 새 코드는 이쪽이 쓰기 쉽습니다.

## 실행 중에 포트를 골라야 한다면

"CRTP로는 실행 중에 고를 수 없다"는 말은 반만 맞습니다. 후보가 두셋이고 고르는 자리가 한 곳이면 `if`로 충분합니다.

```cpp
void send_log(const std::uint8_t* data, std::uint8_t len) {
    if (usb_connected()) usb_port.send_frame(data, len);
    else                 uart_port.send_frame(data, len);
}
```

어려워지는 것은 **고른 결과를 저장해 두고 여러 곳에서 써야 할 때**입니다. `FrameSender<UartPort>`와 `FrameSender<UsbPort>`는 관계없는 두 타입이라 한 포인터로 가리킬 수 없고, 한 배열에 담을 수도 없습니다.

타입이 컴파일할 때 정해지는 자리라면 받는 함수도 템플릿으로 만듭니다. 그러면 CRTP로 만든 어느 포트든 넘길 수 있습니다.

```cpp title="report.h"
#include "frame.h"

template <typename Port>
void report(FrameSender<Port>& out, std::uint8_t temperature) {
    const std::uint8_t data[] = {0x01, temperature};
    out.send_frame(data, 2);
}
```

`report(uart_port, 25)`처럼 부르면 `Port`는 컴파일러가 알아냅니다. 이 함수도 타입마다 복사됩니다. 실행 중에 고른 포트를 받는 함수마다 `if`를 되풀이하게 되면 가상 함수로 돌아갑니다. 종류를 모두 적을 수 있고 값으로 다루고 싶다면 `std::variant`도 후보입니다([Part 2-07](/blog/embedded/embedded-cpp/part2-07-templates-cost#패턴-2--닫힌-타입-집합의-stdvariant)).

## 무엇을 고를까

| 상황 | 고를 것 |
| --- | --- |
| 제품마다 포트가 하나로 정해짐 | CRTP. C++23이면 `this auto&` |
| 포트 여러 개가 함께 들어가고 플래시가 빠듯함 | 가상 함수. 공통 함수의 본문은 `.cpp`에 두고, 두 방식을 재 보고 결정 |
| 포트를 실행 중에 골라 저장하거나 넘김 | 가상 함수 |
| 공통 코드가 함수 하나이고 간직할 값이 없음 | 상속 없는 함수 템플릿 `send_frame(port, …)` |
| 하드웨어를 갈아 끼우기만 하고 물려줄 공통 코드가 없음 | 템플릿 인자나 concept([Part 5-04](/blog/embedded/embedded-cpp/part5-04-hal-design-patterns)) |
| 프레임을 버퍼에 만들어 DMA로 보냄 | 버퍼를 채우는 보통 함수. 포트를 부르지 않으니 다형성이 필요 없음 |

CRTP가 맞는 자리는 **공통 코드가 파생 클래스를 불러야 하고, 그 타입이 컴파일할 때 정해질 때**입니다. 둘 중 하나가 아니면 더 단순한 방법이 있습니다.

비교 연산자처럼 정해진 함수 묶음을 만들어 주는 데도 CRTP를 많이 썼습니다. `==`와 `<`만 정의하면 나머지를 기반 클래스가 채우는 식입니다. C++20부터는 멤버를 순서대로 비교하는 클래스라면 `auto operator<=>(const Version&) const = default;` 한 줄이면 됩니다. C++17 이하에서만 CRTP를 고려합니다.

## 자주 보는 함정

### 1. 같은 종류의 포트를 타입으로 나누기

UART가 세 개라고 `Uart<1>`, `Uart<2>`, `Uart<3>`으로 만들면 공통 코드가 세 벌 생깁니다. 레지스터 주소를 멤버로 들고 있는 `Uart` 클래스 하나로 객체 세 개를 만들면 한 벌입니다. 복사본의 수는 객체가 아니라 **타입의 수**를 따릅니다. 대신 주소를 객체에 담으므로 객체가 그만큼 커집니다.

### 2. 두 기반 클래스에 같은 이름의 함수

`struct Port : Stats<Port>, Retry<Port>`에서 둘 다 `reset()`을 가지면 `port.reset()`은 `error: request for member 'reset' is ambiguous`로 멈춥니다. `port.Stats<Port>::reset()`처럼 어느 쪽인지 적거나 이름을 다르게 짓습니다.

### 3. `put()`을 `private`으로 두기

기반 클래스가 부를 수 없어 `is private within this context`가 납니다. 밖에서 직접 부르지 못하게 하고 싶다면 `put()`을 `private`으로 두고 포트 클래스에 `friend FrameSender<UartPort>;`를 더합니다.

### 4. 공통 코드 안의 긴 계산까지 복사하기

`send_frame()` 안에서 CRC를 구하는 긴 반복문은 `Port`와 상관이 없습니다. 템플릿 밖의 보통 함수로 빼면 한 벌만 남습니다. 자세한 방법은 [Part 2-07의 패턴 1](/blog/embedded/embedded-cpp/part2-07-templates-cost#패턴-1--비-템플릿-helper로-공통-부분-분리)에 있습니다.

## 정리

- CRTP는 vptr과 간접 호출을 없애고 공통 코드를 타입 수만큼 복사합니다. 이 글의 예에서는 포트가 하나면 CRTP가, 둘부터는 본문을 `.cpp`에 둔 가상 함수가 가장 작았습니다.
- 기반 클래스에는 `friend Port`와 `private` 생성자·소멸자를 넣습니다. 이름을 잘못 적은 상속이 메모리 손상 대신 빌드 오류가 됩니다.
- 기반 클래스의 생성자와 소멸자에서는 파생 클래스를 부르지 않습니다.
- `put()`이 있는지는 클래스 정의 바로 뒤의 `static_assert`로 확인합니다.
- 출력이 비거나 이웃 변수가 바뀌면 상속 줄의 이름부터 보고, PC 빌드를 `-fsanitize=address`로 돌립니다.

## 참고 자료

- C++ 초안: [expr.static.cast](https://eel.is/c++draft/expr.static.cast) — 기반 클래스를 파생 클래스로 바꿀 때의 조건, [class.cdtor](https://eel.is/c++draft/class.cdtor) — 생성 중인 객체에서 할 수 있는 일
- [P0847R7, Deducing this](https://www.open-std.org/jtc1/sc22/wg21/docs/papers/2021/p0847r7.html) — `this auto& self` 제안서. CRTP를 바꾸는 예가 들어 있습니다

## 관련 항목

- [Part 2-06: Templates 기초](/blog/embedded/embedded-cpp/part2-06-templates-basics) — 템플릿 인자가 다르면 다른 타입이 되는 이유
- [Part 2-07: Templates 비용 분석](/blog/embedded/embedded-cpp/part2-07-templates-cost) — 이전 글. 복사본을 줄이는 방법
- [Part 1-04: 코드 크기 분석](/blog/embedded/embedded-cpp/part1-04-code-size-analysis#워크플로-4--vtable-크기-추적) — 가상 함수 표의 크기를 세는 방법
- [C++ in RTOS](/blog/embedded/rtos/practical-internals/part4-13-cpp-in-rtos) — 태스크를 품은 클래스의 소멸자가 만드는 문제

## 다음 글

[Part 2-09: Type Traits 활용](/blog/embedded/embedded-cpp/part2-09-type-traits) — 아무 타입이나 받는 함수가 틀린 바이트를 보내는 것을 보고, trait와 SFINAE로 컴파일러가 그 호출을 막게 합니다.
