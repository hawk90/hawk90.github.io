---
title: "임베디드 HAL 설계 패턴 — Static·Dynamic·Hybrid 비교"
slug: "embedded/embedded-cpp/part5-04-hal-design-patterns"
date: 2026-05-02T09:40:00
description: "같은 온도 센서 드라이버를 템플릿·링크 시점 교체·함수 포인터 표·가상 함수로 HAL에 연결해 Cortex-M4 코드 크기와 명령어 수를 비교하고, 내 프로젝트에 맞는 경계를 고릅니다."
series: "Embedded C++ for Real Systems"
seriesOrder: 40
tags: [cpp, embedded, hal, abstraction, portability, board-support]
type: tech
topics: ["embedded"]
---

## 한 줄 요약

> **"HAL 설계는 '무엇으로 부를까'보다 '어디에 선을 그을까'가 먼저입니다."** I2C 트랜잭션처럼 굵은 단위에 선을 그으면 가상 함수를 써도 비용이 거의 없고, 핀 하나까지 가상 함수로 내리면, 지연 없이 핀을 움직일 때 실행 명령어가 두 배 가까이 늘었습니다.

## 어떤 문제를 푸는가

HAL(Hardware Abstraction Layer)은 애플리케이션이 특정 칩의 함수를 직접 부르지 않도록 사이에 두는 계층입니다. 왜 필요한지는 "5번 핀을 켠다"는 한 동작만 봐도 드러납니다.

| 벤더 라이브러리 | 5번 핀을 켜는 호출 | "5번 핀"을 넘기는 방식 |
| --- | --- | --- |
| STM32 HAL v1.8.5 | `HAL_GPIO_WritePin(GPIOA, GPIO_PIN_5, GPIO_PIN_SET)` | 비트 마스크(`GPIO_PIN_5`는 0x0020) |
| NXP MCUXpresso SDK 2.16 (i.MX RT) | `GPIO_PinWrite(GPIO1, 5u, 1u)` | 핀 번호 |
| Nordic nrfx v3.14 | `nrf_gpio_pin_set(NRF_GPIO_PIN_MAP(0, 5))` | 포트까지 합친 핀 번호 |

이름만 다른 것이 아니라 인자의 뜻이 다릅니다. 같은 NXP 라이브러리에서도 `GPIO_PinWrite()`는 번호를, `GPIO_PortToggle()`은 마스크를 받습니다. 이런 호출이 애플리케이션 곳곳에 있으면 칩을 바꿀 때 그 자리를 모두 찾아, 인자의 뜻까지 확인하며 고쳐야 합니다.

HAL은 해외여행용 전원 어댑터와 비슷합니다. 가전제품은 한 가지 플러그만 알고, 나라마다 다른 콘센트는 어댑터가 맡습니다. 다만 플러그 모양이 맞아도 전압이 다르면 제품이 망가집니다. HAL에서도 함수 모양을 맞추는 일과 인자·오류의 뜻을 맞추는 일은 따로 해야 합니다.

이 글은 I2C 온도 센서 TMP105를 읽는 드라이버 하나를 정해 놓고 다음 순서로 살펴봅니다.

1. HAL의 경계에 어떤 약속을 적는가
2. 그 경계에 보드 구현을 끼우는 방법 네 가지는 무엇인가
3. 방법과 경계 위치에 따라 코드 크기와 명령어 수가 얼마나 달라지는가
4. 내 프로젝트에서는 무엇을 고르는가

측정에 쓴 파일은 모두 글에 있어 그대로 빌드하고 실행할 수 있습니다. C++ 템플릿과 가상 함수의 문법을 읽을 수 있으면 충분합니다.

## HAL의 세 계층과 경계

소프트웨어는 세 계층입니다. 위에는 칩을 모르는 **애플리케이션**과 센서 드라이버가 있고, 아래에는 레지스터나 벤더 HAL을 만지는 **보드 구현**이 있습니다. 둘 사이의 **인터페이스**가 이 글에서 말하는 경계입니다. 맨 아래의 하드웨어는 소프트웨어 계층으로 세지 않습니다.

![TMP105 드라이버에서 레지스터까지의 호출 경로를 세 방식으로 비교한 그림. Static은 모두 직접 호출, Hybrid는 I2cBus 경계만 간접 호출, Dynamic은 I2cBus와 핀 경계 모두 간접 호출](/images/blog/embedded-cpp/diagrams/part5-04-hal-layers.svg)

`SoftI2c`는 핀 두 개를 움직여 I2C 신호를 만드는 클래스이고, `Mps2Pin`은 그 핀입니다. 세 열은 같은 코드이고, 빨간 점선 화살표의 위치만 다릅니다. 실선 화살표는 빌드할 때 상대가 정해지는 직접 호출이고, 빨간 점선 화살표는 실행 중에 주소를 읽어 와 부르는 간접 호출입니다. 가로로 그은 보라색 선은 인터페이스의 위치입니다.

- **Static**은 모든 호출이 빌드할 때 정해집니다.
- **Dynamic**은 버스와 핀을 모두 실행 중에 고를 수 있게 합니다.
- **Hybrid**는 애플리케이션과 맞닿은 버스 경계만 간접 호출로 두고, 그 아래는 직접 호출로 둡니다.

빨간 점선이 많을수록 실행 중에 바꿀 수 있는 것이 늘고, 부를 때마다 실행하는 명령어도 늘어납니다. 코드 크기는 사정이 달라서, 지원하는 보드 수에 따라 순서가 바뀝니다. 둘 다 뒤에서 잽니다.

## 경계에는 약속을 적습니다

경계를 어떤 문법으로 만들지 정하기 전에, 무엇을 약속할지부터 정합니다. 드라이버에 필요한 동작은 "바이트를 보내고, 이어서 바이트를 받는다" 하나입니다. [Part 5-03](/blog/embedded/embedded-cpp/part5-03-peripheral-abstraction)의 `write_read()`가 바로 그 모양입니다. 오류 타입은 그대로 쓰고, concept은 타입의 static 함수 대신 객체를 받도록 바꿨습니다. 가상 함수를 가진 객체도 끼울 수 있어야 하기 때문입니다. static 함수도 객체를 통해 부를 수 있으므로 5-03의 `I2cMaster`는 여기에도 그대로 끼울 수 있습니다. 두 concept은 이름이 같으니 한 프로그램에서는 하나만 씁니다.

```cpp title="i2c_bus.hpp"
#pragma once
#include <concepts>
#include <cstddef>
#include <cstdint>
#include <span>

enum class Error : std::uint8_t {
    None, Busy, Timeout, Nack, ArbitrationLost, BusError, Overrun, BadArgument
};
using Tx = std::span<const std::byte>;
using Rx = std::span<std::byte>;

// Contract for write_read():
//  - addr is the 7-bit address, not shifted.
//  - Sends tx, then reads rx.size() bytes after a repeated START. Empty rx: write only.
//  - Nack means the target did not acknowledge its address or a byte.
//  - After any return value the caller may start the next transfer.
template<typename T>
concept I2cBus = requires(T& bus, std::uint8_t addr, Tx tx, Rx rx) {
    { bus.write_read(addr, tx, rx) } -> std::same_as<Error>;
};
```

concept이 검사하는 것은 함수의 모양뿐입니다. 주소를 시프트하는지, 응답이 없을 때 무엇을 돌려주는지는 컴파일러가 모르므로 주석으로 적었습니다. 사소해 보이는 이 네 줄이 벤더마다 다릅니다.

| 약속 | STM32 HAL v1.8.5 | Zephyr v4.2.0 | CMSIS-Driver (CMSIS 6.1.0) |
| --- | --- | --- | --- |
| 7비트 주소 0x48 | 왼쪽으로 한 칸 민 0x90을 넘김 | 0x48 그대로 | 0x48 그대로 |
| 상대가 응답하지 않음(NACK) | `HAL_ERROR`를 받고 `HAL_I2C_GetError()`의 `HAL_I2C_ERROR_AF`를 확인 | STM32F4용 드라이버는 NACK도 타임아웃도 `-EIO` | `ARM_I2C_EVENT_ADDRESS_NACK` 이벤트 |
| 함수가 돌아온 때 | 전송이 끝난 뒤(`HAL_I2C_Mem_Read`) | 전송이 끝난 뒤(`i2c_write_read`) | 전송을 시작한 직후(`MasterTransmit`) |

벤더 함수를 이름만 바꿔 감싸면 이 차이가 애플리케이션으로 새어 나갑니다. 차이를 흡수하는 일은 보드 구현 쪽 어댑터의 몫입니다. 반대로 어댑터가 만들어 낼 수 없는 정보는 약속하지 않습니다. 위 Zephyr 드라이버를 감싼다면 `Nack`과 `Timeout`을 구분한다는 약속은 지킬 수 없습니다.

GPIO와 UART에도 같은 종류의 약속이 있습니다. GPIO의 `set()`이 LED를 켜는지 끄는지는 회로의 active level이 정합니다. 초기화 직후 핀이 어느 상태인지, 바꾼 값이 언제까지 핀에 나타나는지도 약속할 내용입니다. UART라면 타임아웃 단위와 완료 기준을 적어야 합니다. DMA가 끝난 시점과 마지막 비트가 핀으로 나간 시점은 다르기 때문입니다([Part 5-03](/blog/embedded/embedded-cpp/part5-03-peripheral-abstraction)).

## 드라이버는 한 번만 씁니다

약속이 정해지면 드라이버는 `I2cBus`만 보고 쓸 수 있습니다. 아래 `Tmp105`에는 칩 이름도 레지스터 주소도 없습니다.

```cpp title="tmp105.hpp"
#pragma once
#include "i2c_bus.hpp"

template<I2cBus Bus>
class Tmp105 {
    Bus& bus_;
    std::uint8_t addr_;
    static constexpr std::byte kTemp{0x00}, kConfig{0x01}, k12Bit{0x60};

public:
    Tmp105(Bus& bus, std::uint8_t addr) : bus_(bus), addr_(addr) {}

    // Select 12-bit resolution and read it back.
    Error init() {
        const std::byte cmd[] = {kConfig, k12Bit};
        if (Error e = bus_.write_read(addr_, cmd, {}); e != Error::None) return e;
        std::byte got[1];
        if (Error e = bus_.write_read(addr_, Tx(cmd, 1), got); e != Error::None) return e;
        return (got[0] & k12Bit) == k12Bit ? Error::None : Error::BusError;
    }

    Error read_milli_c(int& out) {
        const std::byte reg[] = {kTemp};
        std::byte raw[2];
        if (Error e = bus_.write_read(addr_, reg, raw); e != Error::None) return e;
        const auto hi = std::to_integer<unsigned>(raw[0]);
        const auto lo = std::to_integer<unsigned>(raw[1]);
        const auto fixed = static_cast<std::int16_t>(hi << 8 | lo);  // 1/256 degC
        out = fixed * 1000 / 256;
        return Error::None;
    }
};
```

`init()`은 해상도를 12비트로 바꾸고 다시 읽어 봅니다. 해상도 비트가 없는 칩이 같은 주소에 있으면 여기서 `BusError`가 됩니다. 다만 TMP75처럼 레지스터 구성이 같은 칩은 이 검사로 가려내지 못합니다. `read_milli_c()`는 1/256도 단위인 16비트 값을 1/1000도 정수로 바꿉니다.

실물 TMP105의 12비트 변환은 보통 220 ms, 최대 300 ms가 걸립니다. 해상도를 바꾼 뒤 첫 값은 최댓값인 300 ms를 기다렸다가 읽습니다. 전원을 켠 뒤 첫 변환이 끝나기 전에는 온도 레지스터가 0도로 읽힙니다.

이제 `Bus` 자리에 무엇을 넣느냐만 바꿔 가며 네 가지 방법을 비교합니다. 드라이버 소스가 똑같으므로 결과의 차이는 연결 방법에서만 생깁니다.

## 구현을 끼우는 네 가지 방법

네 방법의 가장 큰 차이는 **구현이 언제 정해지는가**입니다. 템플릿은 컴파일할 때, 링크 시점 교체는 링크할 때, 함수 포인터 표와 가상 함수는 실행 중에 정해집니다. 템플릿을 뺀 세 방법의 코드를 차례로 이어 붙이면 `seams.hpp` 한 파일이 됩니다.

### 1. 템플릿 — 컴파일할 때

별도 코드가 필요 없습니다. 보드의 버스 객체를 드라이버에 그대로 넘기면, 컴파일러가 그 타입 전용 `Tmp105`를 만듭니다.

```cpp
SoftI2c bus(scl, sda);       // concrete board type
Tmp105 sensor(bus, 0x48);    // Tmp105<SoftI2c<...>>
```

- **얻는 것**: 호출이 직접 호출이라 인라인될 수 있고, 모양이 맞지 않는 버스는 컴파일 오류가 됩니다. `write_read()`가 `bool`을 돌려주는 타입을 넣으면 GCC 14.2.1은 `'bus.write_read(addr, tx, rx)' does not satisfy return-type-requirement`를 냅니다.
- **치르는 것**: 버스 타입이 애플리케이션 타입에 드러납니다. `Tmp105`를 받는 함수도 템플릿이 되어 구현을 헤더에 두게 되고, 버스 타입이 둘이면 코드도 두 벌 생깁니다([Part 2-07](/blog/embedded/embedded-cpp/part2-07-templates-cost)).

보드마다 타입 이름을 통일하는 방법은 [Part 5-02 GPIO 추상화 패턴의 보드 설정 헤더](/blog/embedded/embedded-cpp/part5-02-gpio-abstraction#보드-설정-헤더)와 같습니다. 보드 헤더마다 `using MainI2c = …;`를 두고 애플리케이션은 `MainI2c`만 씁니다. CRTP(Curiously Recurring Template Pattern)로도 같은 직접 호출을 얻습니다. 다만 CRTP는 구현 클래스가 정해진 기반 클래스를 상속해야 하는 반면, concept은 이미 있는 타입에 그대로 적용됩니다. 여러 드라이버가 공통 코드를 물려받아야 할 때는 [Part 2-08의 CRTP](/blog/embedded/embedded-cpp/part2-08-static-polymorphism)가 맞습니다.

### 2. 링크 시점 교체 — 링크할 때

함수를 한 번 선언하고, 보드마다 다른 `.cpp`에서 정의합니다. 빌드할 때 그중 하나만 링크합니다.

```cpp title="seams.hpp"
#pragma once
#include "i2c_bus.hpp"

// Chosen at link time: declared once, defined once per board.
namespace board {
Error i2c_write_read(std::uint8_t addr, Tx tx, Rx rx);
}
struct LinkedI2c {
    static Error write_read(std::uint8_t addr, Tx tx, Rx rx) {
        return board::i2c_write_read(addr, tx, rx);
    }
};
```

- **얻는 것**: 애플리케이션을 템플릿으로 만들지 않아도 직접 호출이 되고, 벤더 헤더가 보드의 `.cpp` 밖으로 나오지 않습니다. 인자와 반환값을 C 타입으로 바꾸고 `extern "C"`로 선언하면 C 코드에서도 쓸 수 있습니다.
- **치르는 것**: 이미지 하나에 구현을 하나만 넣을 수 있습니다. 정의를 빠뜨리면 컴파일은 통과하고 링크 단계에서 `undefined reference`가 납니다.

STM32 HAL도 이 방법을 씁니다. `HAL_I2C_MspInit()`은 빈 `__weak` 함수이고, 사용자가 같은 이름의 함수를 정의하면 링커가 그쪽을 고릅니다. 핀과 클록 설정을 보드 쪽에 맡기는 자리입니다.

### 3. 함수 포인터 표 — 실행 중에, C 방식으로

구현 함수의 주소를 `const` 구조체에 담고, 그 표의 주소와 객체 포인터를 함께 넘깁니다.

```cpp
// Chosen at run time, C style: a const table of functions plus a context pointer.
struct I2cOps {
    Error (*write_read)(void* ctx, std::uint8_t addr, Tx tx, Rx rx);
};
struct TableI2c {
    const I2cOps* ops;
    void* ctx;
    Error write_read(std::uint8_t addr, Tx tx, Rx rx) {
        return ops->write_read(ctx, addr, tx, rx);
    }
};
template<I2cBus Bus>
inline constexpr I2cOps ops_for{[](void* ctx, std::uint8_t addr, Tx tx, Rx rx) {
    return static_cast<Bus*>(ctx)->write_read(addr, tx, rx);
}};
```

`ops_for<Bus>`는 버스 타입마다 표를 하나씩 만드는 변수 템플릿입니다. 표에 넣은 람다는 캡처가 없어서 함수 포인터로 바뀌고, 안에서 `ctx`를 원래 타입으로 되돌려 부릅니다.

- **얻는 것**: 실행 중에 구현을 고를 수 있습니다. 인자와 반환값을 C 타입으로 바꾸면 C 모듈과도 공유할 수 있습니다.
- **치르는 것**: `ctx`가 `void*`라서 엉뚱한 객체를 넘겨도 컴파일러가 잡지 못합니다. 표의 칸을 비워 두면 호출하는 쪽이 `NULL`을 검사해야 합니다.

Zephyr와 CMSIS-Driver가 이 구조입니다. Zephyr의 `i2c_transfer()`는 `dev->api`가 가리키는 `struct i2c_driver_api`에서 `transfer`를 꺼내 부릅니다. CMSIS-Driver의 `ARM_DRIVER_I2C`는 구조체 자체가 함수 포인터 표입니다.

### 4. 가상 함수 — 실행 중에, C++ 방식으로

앞의 표를 컴파일러가 대신 만들어 주는 방법입니다. 표는 vtable, 표의 주소는 객체 안의 vptr, `ctx`는 `this`가 됩니다.

```cpp
// Chosen at run time, C++: an abstract class and an adapter for any I2cBus.
struct II2c {
    virtual Error write_read(std::uint8_t addr, Tx tx, Rx rx) = 0;
protected:
    ~II2c() = default;  // never deleted through the interface
};
template<I2cBus Bus>
class VirtualI2c final : public II2c {
    Bus& bus_;
public:
    constexpr explicit VirtualI2c(Bus& bus) : bus_(bus) {}
    Error write_read(std::uint8_t addr, Tx tx, Rx rx) override {
        return bus_.write_read(addr, tx, rx);
    }
};
```

- **얻는 것**: 실행 중에 고를 수 있으면서 타입 검사도 받습니다. 구현을 빠뜨리면 객체를 만들 때 컴파일 오류가 납니다.
- **치르는 것**: 구현 클래스마다 vtable이, 객체마다 vptr이 하나씩 생깁니다. RTTI는 필요 없고, 이 글의 빌드도 `-fno-rtti`입니다.

추상 클래스 `II2c`도 `write_read()`를 가지므로 `I2cBus` concept을 만족합니다. 그래서 `Tmp105<II2c>`를 만들면 드라이버를 고치지 않고 가상 함수 방식이 됩니다. **드라이버를 concept으로 써 두면, 직접 호출로 할지 간접 호출로 할지를 나중에 보드 쪽에서 정할 수 있습니다.**

소멸자는 `protected`이고 가상이 아닙니다. 공개 가상 소멸자는 인터페이스 포인터로 `delete`할 때 필요합니다. 그럴 일이 없다면 이렇게 막아 두는 편이 낫습니다([Core Guidelines C.35](https://isocpp.github.io/CppCoreGuidelines/CppCoreGuidelines#rc-dtor-virtual)). 가상 소멸자를 두면 힙을 쓰지 않는 펌웨어에도 `operator delete`가 필요해집니다([Part 1-04](/blog/embedded/embedded-cpp/part1-04-code-size-analysis#워크플로-4--vtable-크기-추적)).

## 경계를 핀까지 내리면

지금까지는 경계가 I2C 트랜잭션 단위였습니다. 비교를 위해 더 낮은 경계도 만듭니다. 측정 대상으로 쓸 Arm MPS2 보드의 I2C 포트는 SCL과 SDA를 소프트웨어가 직접 올리고 내리는 방식이라, 버스 구현이 핀 두 개로 만들어집니다.

```cpp title="soft_i2c.hpp"
#pragma once
#include "i2c_bus.hpp"

template<typename T>
concept OpenDrainPin = requires(T& pin) {
    { pin.set() } -> std::same_as<void>;    // release: the pull-up makes it high
    { pin.clear() } -> std::same_as<void>;  // drive low
    { pin.read() } -> std::same_as<bool>;
};

#ifndef HALF_BIT_SPINS
#define HALF_BIT_SPINS 20  // tune for the bus speed of the real board
#endif

// I2C controller in software. Single controller only: no arbitration.
template<OpenDrainPin Scl, OpenDrainPin Sda>
class SoftI2c {
    Scl& scl_;
    Sda& sda_;

    static void delay() { for (volatile int i = 0; i < HALF_BIT_SPINS;) { i = i + 1; } }
    void scl(bool v) { v ? scl_.set() : scl_.clear(); delay(); }
    void sda(bool v) { v ? sda_.set() : sda_.clear(); delay(); }

    void start() { sda(true); scl(true); sda(false); scl(false); }
    void stop() { sda(false); scl(true); sda(true); }
    bool bit(bool out) {
        sda(out);
        scl(true);
        const bool in = sda_.read();
        scl(false);
        return in;
    }
    bool send(unsigned v) {  // true when the target acknowledged
        for (int i = 7; i >= 0; --i) bit(v >> i & 1u);
        return !bit(true);
    }
    std::byte receive(bool last) {
        unsigned v = 0;
        for (int i = 0; i < 8; ++i) v = v << 1 | unsigned(bit(true));
        bit(last);  // NACK the last byte
        return static_cast<std::byte>(v);
    }

public:
    constexpr SoftI2c(Scl& scl, Sda& sda) : scl_(scl), sda_(sda) {}

    Error write_read(std::uint8_t addr, Tx tx, Rx rx) {
        struct Stop { SoftI2c& bus; ~Stop() { bus.stop(); } } on_exit{*this};
        start();
        if (!send(addr << 1)) return Error::Nack;
        for (std::byte b : tx)
            if (!send(std::to_integer<unsigned>(b))) return Error::Nack;
        if (rx.empty()) return Error::None;
        start();  // repeated START
        if (!send(addr << 1 | 1u)) return Error::Nack;
        for (std::size_t i = 0; i < rx.size(); ++i) rx[i] = receive(i + 1 == rx.size());
        return Error::None;
    }
};
```

I2C 선은 풀업 저항이 high로 끌어올리므로, 핀은 low로 당기거나 놓기만 합니다. 그래서 `set()`은 "high를 출력"이 아니라 "선을 놓음"입니다. 이것도 핀 경계의 약속이라 concept에 주석으로 적었습니다. STOP은 `on_exit`의 소멸자가 보내므로, NACK로 일찍 돌아가도 버스가 풀립니다.

`SoftI2c`도 핀의 종류를 concept으로만 압니다. 직접 호출하는 `Mps2Pin`을 넣으면 Static이나 Hybrid가 되고, 가상 함수를 가진 `IGpio`를 넣으면 Dynamic이 됩니다.

```cpp title="pins.hpp"
#pragma once
#include <cstdint>

// SBCon two-wire port of the Arm MPS2 board: write +0 to set, +4 to clear, read +0.
template<std::uintptr_t Base, unsigned Bit>
struct Mps2Pin {
    static volatile std::uint32_t& reg(std::uintptr_t off) {
        return *reinterpret_cast<volatile std::uint32_t*>(Base + off);
    }
    static void set() { reg(0) = 1u << Bit; }
    static void clear() { reg(4) = 1u << Bit; }
    static bool read() { return reg(0) >> Bit & 1u; }
};

// The same three operations behind virtual functions.
struct IGpio {
    virtual void set() = 0;
    virtual void clear() = 0;
    virtual bool read() = 0;
protected:
    ~IGpio() = default;
};
template<typename Pin>
struct VirtualPin final : IGpio {
    void set() override { Pin::set(); }
    void clear() override { Pin::clear(); }
    bool read() override { return Pin::read(); }
};
```

이 `SoftI2c`는 비교용 최소 구현입니다. 센서가 SCL을 붙잡아 전송을 늦추는 동작(clock stretching)을 기다리지 않고, 다른 컨트롤러와의 중재(arbitration)도 하지 않습니다.

## 측정 — 코드 크기와 명령어 수

네 방법에 "핀까지 가상 함수"를 더해 다섯 이미지를 만들고, 두 상황을 비교합니다.

- **보드 하나**: 이미지가 한 보드만 지원합니다.
- **보드 리비전 둘**: 센서가 rev A에서는 `0x4002a000`, rev B에서는 `0x40029000` 버스에 있습니다. 이미지 하나가 부팅할 때 양쪽을 찾아봅니다.

`report()`가 센서를 초기화하고 온도를 출력하는 애플리케이션입니다. 보드별 객체를 엮는 `boards.hpp`와 시작 코드, 빌드 스크립트는 [따라 하기](#따라-하기)에 있습니다.

```cpp title="main.cpp"
#include "boards.hpp"
#include "tmp105.hpp"

void print(const char* s);
void print(int v);

template<I2cBus Bus>
Error report(const char* name, Bus& bus) {
    Tmp105 sensor(bus, 0x48);
    int mc = 0;
    Error e = sensor.init();
    if (e == Error::None) e = sensor.read_milli_c(mc);
    print(name);
    if (e == Error::None) { print(": milli-degC "); print(mc); }
    else { print(": error "); print(int(e)); }
    print("\n");
    return e;
}

int main() {
#if SEAM == LINKED
    LinkedI2c bus;
    report("rev A", bus);
#elif BOARDS == 1
    report("rev A", RevA::bus);
#else  // one image, two board revisions: try B, then A
    if (report("rev B", RevB::bus) != Error::None) report("rev A", RevA::bus);
#endif
}
```

QEMU 11.2.0의 `mps2-an386`(Cortex-M4)에 TMP105 모델을 붙이고 온도를 각각 23.5도와 -7.25도로 정해 실행했습니다. 다섯 이미지의 출력이 모두 같았고, 두 리비전용 이미지는 rev B 버스에서 `Nack`(3)을 받은 뒤 rev A에서 센서를 찾았습니다.

```text
$ bash run.sh HYBRID-1.elf 23500
rev A: milli-degC 23500
$ bash run.sh HYBRID-2.elf -7250
rev B: error 3
rev A: milli-degC -7250
```

### 코드 크기

Arm GNU Toolchain 14.2.Rel1(GCC 14.2.1), `-mcpu=cortex-m4 -mthumb -Os`로 만든 이미지 전체의 크기입니다. 플래시는 `.text`와 `.data`, RAM은 `.data`와 `.bss`의 합이며 스택은 빠져 있습니다.

| 방법 | 보드 하나: 플래시 / RAM | 리비전 둘: 플래시 / RAM |
| --- | ---: | ---: |
| 템플릿 (Static) | 828 / 12 B | 1416 / 20 B |
| 링크 시점 교체 (Static) | 808 / 0 B | 불가 |
| 함수 포인터 표 | 864 / 20 B | 1220 / 36 B |
| 버스만 가상 함수 (Hybrid) | 876 / 20 B | 1240 / 36 B |
| 버스와 핀 모두 가상 함수 (Dynamic) | 1056 / 24 B | 1220 / 48 B |

**보드가 하나면 버스 경계의 네 방법은 68바이트 안에 모입니다.** 가상 함수를 쓴다고 이미지가 크게 늘지 않았습니다. 핀까지 가상 함수로 내린 Dynamic만 Hybrid보다 180바이트 큽니다.

링크 시점 교체의 RAM이 0인 것은 이 예제의 특성입니다. 핀 함수가 모두 static이라 버스 객체에 실행 중에 읽을 상태가 없고, 컴파일러가 객체를 없앴습니다. 핸들이나 버퍼를 가진 버스라면 그만큼 RAM을 씁니다.

**리비전이 둘이면 순서가 뒤집힙니다.** 템플릿 이미지에는 252바이트짜리 `report()`(인라인된 `Tmp105` 포함)가 버스 타입마다 하나씩, 두 벌 들어갑니다. Hybrid에는 272바이트짜리 `report<II2c>()` 하나뿐입니다. 이 예제의 차이는 176바이트이지만, 버스를 쓰는 드라이버와 애플리케이션 코드가 늘수록 두 벌이 되는 양도 늘어납니다. Dynamic은 `SoftI2c`까지 한 벌을 나눠 써서 작아졌습니다.

두 리비전의 버스가 주소만 다른 같은 칩이라면 다른 길도 있습니다. 주소를 템플릿 인자가 아니라 생성자 인자로 받으면 타입이 하나가 되어 템플릿도 한 벌만 생깁니다.

vtable은 `nm`으로 찾습니다. Hybrid 이미지에서는 `0x350`번지의 읽기 전용 영역에 12바이트로 있고, vptr을 담은 어댑터 객체 8바이트가 RAM `0x20000000`에 있습니다. 함수 포인터 표는 같은 영역에 4바이트입니다. vtable 쪽이 8바이트 큰 것은 함수 주소 앞에 offset-to-top과 typeinfo 두 칸이 더 있기 때문입니다([Part 1-04의 vtable 항목](/blog/embedded/embedded-cpp/part1-04-code-size-analysis#워크플로-4--vtable-크기-추적)).

```bash
arm-none-eabi-nm -S -C HYBRID-1.elf | grep -E 'vtable|adapter'
```

링크 시점 최적화(LTO, Link-Time Optimization)를 `-flto`로 켜면 보드 하나 기준으로 템플릿 780, 링크 시점 교체 756, 함수 포인터 표 824, Hybrid 816, Dynamic 1004바이트입니다. 리비전 둘이면 템플릿 1316, 함수 포인터 표 1180, Hybrid 1200, Dynamic 1212바이트입니다. 모두 줄었지만 결론은 같습니다.

### 호출 명령과 실행한 명령어 수

경계에서 만들어진 명령은 이렇게 다릅니다. 인자를 준비하는 명령은 생략하고 상대를 찾아 부르는 부분만 옮겼습니다.

| 방법 | `write_read()`를 부르는 명령 |
| --- | --- |
| 템플릿, 링크 시점 교체 | `bl` 하나 |
| 함수 포인터 표 | `ldr r3, [r1, #0]` → `ldr.w r9, [r3]` → `blx r9`, `ctx`를 읽는 `ldr` 하나 더 |
| 가상 함수 | `ldr r3, [r1, #0]` → `ldr.w r9, [r3]` → `blx r9` |

이 차이가 실제 동작에서 얼마나 큰지 보려고, 온도를 한 번 읽는 동안 실행한 명령어를 셌습니다. QEMU를 `-icount shift=10`으로 돌리면 명령어 하나가 가상 시간 1024 ns로 고정되므로, Cortex-M의 내장 타이머 SysTick이 센 값을 명령어 수로 바꿀 수 있습니다. 반 비트마다 도는 지연 루프를 뺀 경우와 넣은 경우를 나눴습니다.

| 방법 | 지연 루프 없음 | 지연 루프 20회 |
| --- | ---: | ---: |
| 템플릿 | 2177 | 22617 |
| 링크 시점 교체 | 2177 | 22617 |
| 함수 포인터 표 | 2184 | 22624 |
| Hybrid | 2176 | 22616 |
| Dynamic | 4205 | 24645 |

온도를 한 번 읽을 때 버스 경계는 **한 번** 건넙니다. 그래서 버스 경계의 네 방법은 차이가 8개 이내입니다. Hybrid가 템플릿보다 하나 적은 것은 가상 함수가 더 빠르다는 뜻이 아닙니다. 부르는 쪽에서는 명령어를 두 개 더 썼지만 컴파일러가 `write_read()` 본체를 세 개 짧게 만들었습니다. 이 정도 차이는 호출 방법보다 컴파일 결과에 좌우됩니다.

핀 경계는 같은 동안 **191번** 건넙니다. 5바이트를 바이트마다 붙는 응답 비트(ACK)까지 45비트로 주고받으면서 비트마다 핀을 네 번 만지고, START 두 번과 STOP 한 번에 11번을 더 만지기 때문입니다. 늘어난 2029개를 191로 나누면 핀 호출 하나에 명령어 약 11개씩 더 든 셈입니다. vtable을 읽는 명령만 늘어난 것이 아닙니다. 핀 함수가 인라인되지 못해 레지스터 주소를 읽고 돌아오는 명령이 호출마다 붙습니다.

지연 루프를 넣으면 비율은 1.9배에서 1.09배로 줄어듭니다. 정해진 속도로 핀을 흔들며 기다리는 드라이버라면 핀까지 가상 함수로 두어도 견딜 만합니다. 반대로 최대한 빨리 흔들어야 하는 핀이라면 그 경계를 직접 호출로 둬야 합니다.

이 숫자는 명령어 수이지 시간이 아닙니다. 실제 보드에서는 플래시 대기와 분기 비용이 더해지므로 제품의 시간은 그 보드에서 잽니다.

## 내 프로젝트에는 어느 것을 고를까

측정 결과를 따라 먼저 경계의 위치를, 그다음 방법을 고릅니다.

**경계의 위치**는 한 번 건널 때 하는 일의 양으로 정합니다. "센서에서 2바이트 읽기"나 "버퍼 하나 보내기"는 좋은 경계이고, "비트 하나 쓰기"는 너무 낮은 경계입니다. 애플리케이션이 쓰는 말과 가까운 높이에 두면 대체로 충분히 굵습니다.

**방법**은 아래 표를 위에서부터 읽어 처음 맞는 줄로 정합니다.

| 상황 | 고를 방법 | 이유 |
| --- | --- | --- |
| 실행 중에 바꾸면서 그 구현을 C 모듈과도 공유합니다 | 함수 포인터 표 | C에서 만들고 부를 수 있음 |
| 이미지 하나로 여러 보드를 지원하거나 실행 중에 구현을 바꿉니다 | 버스 경계에 가상 함수 (Hybrid) | 애플리케이션 코드가 한 벌로 끝남 |
| 보드마다 이미지를 따로 만들고, 애플리케이션은 템플릿이 아니어야 합니다 | 링크 시점 교체 | 이 측정에서 가장 작았고, 벤더 헤더가 보드 디렉터리 안에 머묾 |
| 핀처럼 자주 건너는 경계이거나, 핀·버스 조합을 컴파일할 때 검사합니다 | 템플릿과 concept | 인라인되고, 잘못된 조합이 컴파일되지 않음 |

처음 만드는 HAL이고 판단이 서지 않으면 **드라이버는 concept 템플릿으로 쓰고 애플리케이션 경계만 가상 함수로 두는 Hybrid**에서 시작합니다. 보드가 하나일 때 템플릿보다 48바이트 더 썼을 뿐이고, 보드 리비전이 늘어도 애플리케이션을 고치지 않습니다. 플래시가 그 정도도 아까운 제품이라면 드라이버는 그대로 두고 보드 쪽만 링크 시점 교체로 바꾸면 됩니다.

## 보드 없이 시험하고, 펌웨어에서도 같은 검사를 돌립니다

HAL을 두면 하드웨어 없이 드라이버를 시험할 수 있습니다. 네 방법 모두 가짜 구현을 끼울 수 있고, 끼우는 자리만 다릅니다. 템플릿은 가짜 타입을 넘기고, 링크 시점 교체는 가짜 `.cpp`를 링크하며, 나머지 둘은 가짜 객체를 주입합니다. 객체를 `main`에서 만들어 넘기는 의존성 주입(dependency injection)은 [Part 4-08](/blog/embedded/embedded-cpp/part4-08-singleton-alternatives)에서 자세히 다뤘습니다.

가짜 버스는 TMP105의 레지스터 네 개를 RAM에 흉내 냅니다.

```cpp title="fake_i2c.hpp"
#pragma once
#include "i2c_bus.hpp"

// A TMP105 in RAM: four 16-bit registers behind a pointer register.
struct FakeI2c {
    std::uint8_t addr = 0x48;
    unsigned reg[4] = {0, 0, 0x4B00, 0x5000};  // temp, config, T_LOW, T_HIGH
    unsigned config_mask = 0x7F00;             // clear it to imitate another chip

    Error write_read(std::uint8_t a, Tx tx, Rx rx) {
        if (a != addr) return Error::Nack;
        const unsigned p = std::to_integer<unsigned>(tx[0]) & 3u;
        if (tx.size() > 1 && p != 0) {
            unsigned v = std::to_integer<unsigned>(tx[1]) << 8;
            if (tx.size() > 2) v |= std::to_integer<unsigned>(tx[2]);
            reg[p] = p == 1 ? v & config_mask : v;
        }
        for (std::size_t i = 0; i < rx.size(); ++i)
            rx[i] = static_cast<std::byte>(i == 0 ? reg[p] >> 8 : reg[p] & 0xFFu);
        return Error::None;
    }
};
```

가짜로 통과한 시험이 실물에서도 맞으려면, 가짜와 실물이 같은 약속을 지켜야 합니다. 그래서 앞에서 주석으로 적은 약속을 실행할 수 있는 검사로 옮깁니다. 이 검사는 버스의 종류를 모르므로 호스트의 가짜 버스와 보드의 실제 버스 양쪽에서 돌릴 수 있습니다.

```cpp title="contract.hpp"
#pragma once
#include "i2c_bus.hpp"

// Runs against a TMP105 at `present`; nothing may answer at `absent`.
// Returns nullptr on success, otherwise the broken rule.
template<I2cBus Bus>
const char* check_contract(Bus& bus, std::uint8_t present, std::uint8_t absent) {
    const std::byte limit[] = {std::byte{2}, std::byte{0x12}, std::byte{0x30}};  // T_LOW
    std::byte got[2]{};
    if (bus.write_read(absent, limit, {}) != Error::Nack) return "absent target must give Nack";
    if (bus.write_read(present, limit, {}) != Error::None) return "target must answer after a Nack";
    if (bus.write_read(present, Tx(limit, 1), got) != Error::None) return "write then read failed";
    if (got[0] != limit[1] || got[1] != limit[2]) return "bytes lost or swapped";
    return nullptr;
}
```

검사할 때 TMP105의 하한 경보 레지스터(`T_LOW`)를 덮어씁니다. 경보를 쓰는 제품이라면 검사 뒤에 원래 값을 다시 설정합니다.

### 벤더 HAL을 감싼 어댑터도 같은 검사를 받습니다

이제 STM32 HAL을 약속에 맞추는 어댑터를 만듭니다. 주소를 시프트하고, `HAL_ERROR`를 HAL이 남긴 오류 코드에 따라 `Error`로 풀어 줍니다.

```cpp title="stm32_i2c.hpp"
#pragma once
#include "i2c_bus.hpp"
#include "stm32f4xx_hal.h"

// I2cBus on top of ST HAL. Blocking; call from thread context only.
class Stm32I2c {
    I2C_HandleTypeDef* h_;
    static constexpr std::uint32_t kTimeoutMs = 10;

    Error translate(HAL_StatusTypeDef s) const {
        if (s == HAL_OK) return Error::None;
        if (s == HAL_BUSY) return Error::Busy;
        const std::uint32_t e = HAL_I2C_GetError(h_);
        if (e & HAL_I2C_ERROR_AF) return Error::Nack;
        // WRONG_START overwrites TIMEOUT when no START went out in time.
        if (e & (HAL_I2C_ERROR_TIMEOUT | HAL_I2C_WRONG_START)) return Error::Timeout;
        return Error::BusError;
    }

public:
    explicit Stm32I2c(I2C_HandleTypeDef& h) : h_(&h) {}

    Error write_read(std::uint8_t addr, Tx tx, Rx rx) {
        const auto dev = static_cast<std::uint16_t>(addr << 1);  // HAL wants it shifted
        if (rx.empty()) {
            auto* p = const_cast<std::uint8_t*>(reinterpret_cast<const std::uint8_t*>(tx.data()));
            return translate(HAL_I2C_Master_Transmit(h_, dev, p, std::uint16_t(tx.size()), kTimeoutMs));
        }
        if (tx.size() != 1) return Error::BadArgument;  // Mem_Read: 1-byte register number
        return translate(HAL_I2C_Mem_Read(h_, dev, std::to_integer<std::uint16_t>(tx[0]),
                                          I2C_MEMADD_SIZE_8BIT, reinterpret_cast<std::uint8_t*>(rx.data()),
                                          std::uint16_t(rx.size()), kTimeoutMs));
    }
};
```

`HAL_I2C_Mem_Read()`가 레지스터 번호를 1바이트나 2바이트로만 받기 때문에, 이 어댑터는 읽기 앞의 쓰기를 1바이트로 제한하고 나머지는 `BadArgument`로 거절합니다. 지원하지 못하는 경우를 조용히 다르게 처리하지 않는 것도 약속의 일부입니다.

이 어댑터는 `ArbitrationLost`를 돌려주지 않습니다. v1.8.5에서 중재 패배를 기록하는 곳은 오류 인터럽트 핸들러뿐이고, 여기서 쓰는 폴링 함수는 그 플래그를 보지 않습니다. 컨트롤러가 둘 이상인 버스라면 인터럽트 방식 API로 어댑터를 만듭니다.

호스트에는 STM32 HAL이 없으므로, 같은 이름과 인자 단위를 가진 짧은 대역 헤더 `fake/stm32f4xx_hal.h`([따라 하기](#따라-하기))를 끼웁니다. 아래 시험은 다섯 버스에 같은 검사와 드라이버 시험을 돌립니다.

```cpp title="host_test.cpp"
#include "contract.hpp"
#include "fake_i2c.hpp"
#include "seams.hpp"
#include "stm32_i2c.hpp"
#include "tmp105.hpp"

#include <cstdio>

static FakeI2c wire;  // the "hardware" every bus below ends up at
Error board::i2c_write_read(std::uint8_t a, Tx tx, Rx rx) { return wire.write_read(a, tx, rx); }

static int failures = 0;
static void check(bool ok, const char* what) {
    if (!ok) { ++failures; std::printf("  FAIL %s\n", what); }
}

template<I2cBus Bus>
void test(const char* name, Bus& bus) {
    wire = FakeI2c{};
    const char* broken = check_contract(bus, 0x48, 0x49);
    std::printf("%-9s contract: %s\n", name, broken ? broken : "ok");
    if (broken) { ++failures; return; }

    Tmp105 sensor(bus, 0x48);
    int mc = 0;
    check(sensor.init() == Error::None && wire.reg[1] == 0x6000, "12-bit mode");
    wire.reg[0] = 0x1780;  // 23.5 degC
    check(sensor.read_milli_c(mc) == Error::None && mc == 23500, "positive");
    wire.reg[0] = 0xF8C0;  // -7.25 degC
    check(sensor.read_milli_c(mc) == Error::None && mc == -7250, "negative");
    wire.config_mask = 0;  // a chip without resolution bits
    check(sensor.init() == Error::BusError, "wrong chip");
    wire.addr = 0x49;      // sensor unplugged
    check(sensor.read_milli_c(mc) == Error::Nack && mc == -7250, "missing sensor");
}

int main() {
    VirtualI2c virt(wire);
    II2c& iface = virt;
    TableI2c table{&ops_for<FakeI2c>, &wire};
    LinkedI2c linked;
    I2C_HandleTypeDef hi2c1{&wire};
    Stm32I2c stm32(hi2c1);

    test("template", wire);
    test("linked", linked);
    test("table", table);
    test("virtual", iface);
    test("stm32 hal", stm32);
    std::printf("%d failure(s)\n", failures);
    return failures != 0;
}
```

```bash
clang++ -std=c++20 -Wall -Wextra -pedantic-errors \
  -fsanitize=address,undefined -fno-sanitize-recover=all \
  -I. -Ifake host_test.cpp -o host_test && ./host_test
```

Apple clang 21.0.0과 GCC 16.2.0 모두 경고 없이 빌드됐고 결과가 같았습니다.

```text
template  contract: ok
linked    contract: ok
table     contract: ok
virtual   contract: ok
stm32 hal contract: ok
0 failure(s)
```

검사가 실수를 정말 잡는지 보려고 어댑터의 `addr << 1`을 `addr`로 바꿔 봅니다. 데이터시트의 7비트 주소를 HAL에 그대로 넘기는 실수입니다.

```text
stm32 hal contract: target must answer after a Nack
1 failure(s)
```

이 실수는 보드에서 `Nack`으로만 나타나므로, 센서가 빠졌거나 배선이 틀렸다고 오해하기 쉽습니다. 호스트의 가짜 센서는 빠질 수도 없고 배선도 없으므로, 여기서 "있는 주소가 응답하지 않는다"면 남는 원인은 어댑터뿐입니다. 납땜과 프로브를 의심하기 전에 코드에서 원인을 찾게 됩니다.

어댑터는 실제 STM32F4 HAL v1.8.5 헤더로도 Cortex-M4용 컴파일을 확인했습니다. STM32 보드에서 실행하지는 않았습니다.

### 같은 검사를 펌웨어에서

`contract.hpp`는 표준 라이브러리의 입출력을 쓰지 않으므로 펌웨어에 그대로 넣을 수 있습니다. 앞의 명령어 수를 센 `target_test.cpp`가 먼저 이 검사를 돌립니다. QEMU의 TMP105 모델에서 다섯 방법 모두 통과했고, 아래는 Hybrid의 출력입니다.

```text
contract: ok
read: error 0, milli-degC 23500, instructions 2176
```

새 보드가 오면 애플리케이션보다 이 검사를 먼저 올립니다. 여기서 실패하면 원인은 드라이버가 아니라 보드 구현이나 배선에 있습니다.

## 디렉터리 구조와 빌드

파일은 "누가 누구를 알아도 되는가"로 나눕니다. `app`과 `drivers`는 `hal`만 include하고, 벤더 헤더는 `boards` 아래에서만 보입니다.

```text
project/
├── CMakeLists.txt
├── app/
│   └── main.cpp            # application
├── drivers/
│   ├── tmp105.hpp
│   └── soft_i2c.hpp
├── hal/
│   ├── i2c_bus.hpp         # contract
│   └── seams.hpp
├── boards/
│   ├── mps2/
│   │   ├── board.cmake     # sources and flags of this board
│   │   ├── i2c.cpp         # defines board::i2c_write_read()
│   │   └── ...
│   └── host/
│       ├── board.cmake
│       └── i2c.cpp         # fake bus
└── tests/
    ├── contract.hpp
    └── host_test.cpp
```

보드 선택은 CMake 변수 하나로 합니다. 보드가 늘어도 최상위 파일은 그대로이고 디렉터리만 추가됩니다.

```cmake title="CMakeLists.txt"
cmake_minimum_required(VERSION 3.20)
project(sensor_node CXX)

set(BOARD "" CACHE STRING "directory name under boards/")
set(BOARD_DIR "${CMAKE_SOURCE_DIR}/boards/${BOARD}")
if(NOT BOARD OR NOT EXISTS "${BOARD_DIR}/board.cmake")
    message(FATAL_ERROR "Unsupported BOARD: '${BOARD}'")
endif()

add_executable(app app/main.cpp)
target_compile_features(app PRIVATE cxx_std_20)
target_include_directories(app PRIVATE hal drivers)
include("${BOARD_DIR}/board.cmake")
```

```cmake title="boards/host/board.cmake"
target_sources(app PRIVATE "${BOARD_DIR}/i2c.cpp")
```

링크 시점 교체로 엮은 짧은 `app/main.cpp`를 이 구조에 넣어 `-DBOARD=host`와 `-DBOARD=mps2`로 각각 빌드했더니, 호스트와 QEMU에서 같은 온도를 출력했습니다. 없는 보드 이름을 주면 `Unsupported BOARD: 'nrf_dk'`에서 멈춥니다. 앞의 `main.cpp`는 방법 다섯 가지를 비교하려고 `boards.hpp`에 기대므로 여기에는 쓰지 않습니다. 교차 컴파일러를 지정하는 toolchain 파일은 [Modern Recipes 3-11](/blog/embedded/modern-recipes/part3-11-make-cmake-cross)에서 다룹니다.

## 따라 하기

앞에서 제목이 붙은 파일과 아래 파일을 한 디렉터리에 저장합니다. `seams.hpp`에는 링크 시점 교체, 함수 포인터 표, 가상 함수 절의 코드 세 조각을 차례로 이어 붙입니다. `fake/stm32f4xx_hal.h`만 `fake` 하위 디렉터리에 두고, CMake 파일은 필요 없습니다.

Arm GNU Toolchain의 `arm-none-eabi-g++`가 PATH 앞쪽에 있어야 하고, `qemu-system-arm`도 필요합니다. 표준 라이브러리가 들어 있지 않은 `arm-none-eabi-g++`가 먼저 잡히면 `nano.specs`나 `concepts`를 찾지 못한다는 오류가 납니다.

<details>
<summary>boards.hpp, board_mps2.cpp — 방법별로 객체를 엮는 코드</summary>

```cpp title="boards.hpp"
#pragma once
#include "pins.hpp"
#include "seams.hpp"
#include "soft_i2c.hpp"

#define TEMPLATE 1  // static, compile time
#define LINKED   2  // static, link time
#define TABLE    3  // run time, function pointers at the bus
#define HYBRID   4  // run time, virtual at the bus, templates below
#define DYNAMIC  5  // run time, virtual at the bus and at every pin

template<std::uintptr_t Base>
struct Board {
#if SEAM == DYNAMIC
    static constinit inline VirtualPin<Mps2Pin<Base, 0>> scl;
    static constinit inline VirtualPin<Mps2Pin<Base, 1>> sda;
    static constinit inline SoftI2c<IGpio, IGpio> raw{scl, sda};
#else
    static constinit inline Mps2Pin<Base, 0> scl;
    static constinit inline Mps2Pin<Base, 1> sda;
    static constinit inline SoftI2c<Mps2Pin<Base, 0>, Mps2Pin<Base, 1>> raw{scl, sda};
#endif

#if SEAM == TEMPLATE
    static constexpr auto& bus = raw;
#elif SEAM == TABLE
    static constinit inline TableI2c bus{&ops_for<decltype(raw)>, &raw};
#elif SEAM == HYBRID || SEAM == DYNAMIC
    static constinit inline VirtualI2c<decltype(raw)> adapter{raw};
    static constexpr II2c& bus = adapter;
#endif
};
using RevA = Board<0x4002a000>;  // sensor on shield 1
using RevB = Board<0x40029000>;  // sensor on shield 0
```

```cpp title="board_mps2.cpp"
#include "pins.hpp"
#include "seams.hpp"
#include "soft_i2c.hpp"

static Mps2Pin<0x4002a000, 0> scl;
static Mps2Pin<0x4002a000, 1> sda;
static constinit SoftI2c bus(scl, sda);

Error board::i2c_write_read(std::uint8_t addr, Tx tx, Rx rx) {
    return bus.write_read(addr, tx, rx);
}
```

</details>

<details>
<summary>startup.cpp, mps2.ld — MPS2용 시작 코드와 링커 스크립트</summary>

모든 전역 객체가 `constinit`이라 실행할 생성자가 없습니다. 그래서 `.init_array` 호출을 뺐습니다. 생성자가 필요한 전역 객체를 추가한다면 [Part 1-06](/blog/embedded/embedded-cpp/part1-06-startup-code)의 시작 코드를 씁니다.

```cpp title="startup.cpp"
#include <cstdint>
extern std::uint32_t _estack, _sidata, _sdata, _edata, _sbss, _ebss;
int main();

static volatile std::uint32_t& uart(unsigned off) {  // CMSDK UART0
    return *reinterpret_cast<volatile std::uint32_t*>(0x40004000u + off);
}
static void put(char c) { while (uart(4) & 1u) {} uart(0) = std::uint8_t(c); }
void print(const char* s) { while (*s) put(*s++); }
void print(int v) {
    char buf[10];
    int n = 0;
    unsigned u = v < 0 ? 0u - unsigned(v) : unsigned(v);
    if (v < 0) put('-');
    do buf[n++] = char('0' + u % 10u); while (u /= 10u);
    while (n) put(buf[--n]);
}

extern "C" [[noreturn]] void Reset_Handler() {
    for (auto *s = &_sidata, *d = &_sdata; d < &_edata;) *d++ = *s++;
    for (auto* d = &_sbss; d < &_ebss;) *d++ = 0;
    uart(16) = 16; uart(8) = 1;  // baud divider, TX enable
    main();
    register int op asm("r0") = 0x18;  // semihosting: leave QEMU
    register int why asm("r1") = 0x20026;
    asm volatile("bkpt 0xab" : : "r"(op), "r"(why) : "memory");
    for (;;) {}
}
extern "C" void Fault_Handler() { for (;;) {} }

using Vector = void (*)();
[[gnu::section(".vectors"), gnu::used]] static const Vector vectors[] = {
    reinterpret_cast<Vector>(&_estack), Reset_Handler, Fault_Handler, Fault_Handler,
};
```

```ld title="mps2.ld"
ENTRY(Reset_Handler)
MEMORY {
  CODE (rx)  : ORIGIN = 0x00000000, LENGTH = 256K
  RAM  (rwx) : ORIGIN = 0x20000000, LENGTH = 64K
}
_estack = ORIGIN(RAM) + LENGTH(RAM);
SECTIONS {
  .text : {
    KEEP(*(.vectors)) *(.text .text.*) *(.rodata .rodata.*) *(.ARM.exidx*)
    . = ALIGN(4);
  } > CODE
  _sidata = LOADADDR(.data);
  .data : { _sdata = .; *(.data .data.*) . = ALIGN(4); _edata = .; } > RAM AT > CODE
  .bss (NOLOAD) : { _sbss = .; *(.bss .bss.* COMMON) . = ALIGN(4); _ebss = .; } > RAM
}
```

</details>

<details>
<summary>target_test.cpp — 약속 검사와 명령어 수 측정</summary>

```cpp title="target_test.cpp"
#include "boards.hpp"
#include "contract.hpp"
#include "tmp105.hpp"

void print(const char* s);
void print(int v);

static volatile std::uint32_t& systick(unsigned off) {
    return *reinterpret_cast<volatile std::uint32_t*>(0xE000E010u + off);
}
template<typename F>
int insns(F f) {  // QEMU -icount shift=10, 25 MHz: one instruction is 25.6 ticks
    const std::uint32_t t0 = systick(8);
    f();
    return int((((t0 - systick(8)) & 0xFFFFFFu) * 10u + 128u) / 256u);
}

template<I2cBus Bus>
void run(Bus& bus) {
    const char* broken = check_contract(bus, 0x48, 0x49);
    print("contract: "); print(broken ? broken : "ok"); print("\n");
    Tmp105 sensor(bus, 0x48);
    int mc = 0;
    Error e = sensor.init();
    const int n = insns([&] { e = sensor.read_milli_c(mc); }) - insns([] {});
    print("read: error "); print(int(e)); print(", milli-degC "); print(mc);
    print(", instructions "); print(n); print("\n");
}

int main() {
    systick(4) = 0xFFFFFF; systick(8) = 0; systick(0) = 5;  // CPU clock, no interrupt
#if SEAM == LINKED
    LinkedI2c bus;
    run(bus);
#else
    run(RevA::bus);
#endif
}
```

</details>

<details>
<summary>fake/stm32f4xx_hal.h — 호스트 시험용 STM32 HAL 대역</summary>

```cpp title="fake/stm32f4xx_hal.h"
#pragma once
// Host stand-in: same names and argument units as ST HAL v1.8.5, backed by FakeI2c.
#include "fake_i2c.hpp"
enum HAL_StatusTypeDef { HAL_OK, HAL_ERROR, HAL_BUSY, HAL_TIMEOUT };
constexpr std::uint32_t HAL_I2C_ERROR_AF = 4, HAL_I2C_ERROR_TIMEOUT = 0x20, HAL_I2C_WRONG_START = 0x200;
constexpr std::uint16_t I2C_MEMADD_SIZE_8BIT = 1;
struct I2C_HandleTypeDef { FakeI2c* wire; std::uint32_t ErrorCode = 0; };

inline HAL_StatusTypeDef fake_xfer(I2C_HandleTypeDef* h, std::uint16_t dev, Tx tx, Rx rx) {
    const Error e = h->wire->write_read(std::uint8_t(dev >> 1), tx, rx);
    h->ErrorCode = e == Error::None ? 0 : HAL_I2C_ERROR_AF;
    return e == Error::None ? HAL_OK : HAL_ERROR;
}
inline HAL_StatusTypeDef HAL_I2C_Master_Transmit(I2C_HandleTypeDef* h, std::uint16_t dev,
        std::uint8_t* p, std::uint16_t n, std::uint32_t) {
    return fake_xfer(h, dev, std::as_bytes(std::span(p, n)), {});
}
inline HAL_StatusTypeDef HAL_I2C_Mem_Read(I2C_HandleTypeDef* h, std::uint16_t dev, std::uint16_t reg,
        std::uint16_t, std::uint8_t* p, std::uint16_t n, std::uint32_t) {
    const std::byte r[] = {static_cast<std::byte>(reg)};
    return fake_xfer(h, dev, r, std::as_writable_bytes(std::span(p, n)));
}
inline std::uint32_t HAL_I2C_GetError(const I2C_HandleTypeDef* h) { return h->ErrorCode; }
```

</details>

<details>
<summary>CMake 구조에 넣는 파일 — app/main.cpp, boards/ 아래 파일</summary>

```cpp title="app/main.cpp"
#include "seams.hpp"
#include "tmp105.hpp"
void print(const char* s);
void print(int v);
int main() {
    LinkedI2c bus;
    Tmp105 sensor(bus, 0x48);
    int mc = 0;
    Error e = sensor.init();
    if (e == Error::None) e = sensor.read_milli_c(mc);
    print("error "); print(int(e)); print(", milli-degC "); print(mc); print("\n");
}
```

```cpp title="boards/host/i2c.cpp"
#include "fake_i2c.hpp"
#include "seams.hpp"
#include <cstdio>
static FakeI2c wire{.reg = {0x1780, 0, 0x4B00, 0x5000}};
Error board::i2c_write_read(std::uint8_t a, Tx tx, Rx rx) { return wire.write_read(a, tx, rx); }
void print(const char* s) { std::fputs(s, stdout); }
void print(int v) { std::printf("%d", v); }
```

```cmake title="boards/mps2/board.cmake"
target_sources(app PRIVATE "${BOARD_DIR}/i2c.cpp" "${BOARD_DIR}/startup.cpp")
target_compile_options(app PRIVATE -mcpu=cortex-m4 -mthumb -Os -fno-exceptions -fno-rtti
                                   -ffunction-sections -fdata-sections)
target_link_options(app PRIVATE -mcpu=cortex-m4 -mthumb -nostartfiles --specs=nano.specs
    --specs=nosys.specs -T "${BOARD_DIR}/mps2.ld" -Wl,--gc-sections)
```

`boards/mps2/i2c.cpp`는 위의 `board_mps2.cpp`와 같은 내용입니다. 같은 디렉터리에 `pins.hpp`, `startup.cpp`, `mps2.ld`를 함께 두고, `boards/host`에는 `fake_i2c.hpp`를 둡니다.

</details>

이미지를 모두 만들고 크기를 출력하는 스크립트입니다.

```bash title="build.sh"
#!/bin/bash
# usage: build.sh [extra flags]   needs arm-none-eabi-g++ in PATH
set -e
FLAGS=(-std=c++20 -mcpu=cortex-m4 -mthumb -Os -ffunction-sections -fdata-sections
       -fno-exceptions -fno-rtti -Wall -Wextra -Werror "$@")
LINK=(-nostartfiles --specs=nano.specs --specs=nosys.specs -T mps2.ld -Wl,--gc-sections)
for boards in 1 2; do
  for seam in TEMPLATE LINKED TABLE HYBRID DYNAMIC; do
    src=(main.cpp startup.cpp)
    if [ $seam = LINKED ]; then
      [ $boards = 2 ] && continue
      src+=(board_mps2.cpp)
    fi
    arm-none-eabi-g++ "${FLAGS[@]}" -DSEAM=$seam -DBOARDS=$boards "${src[@]}" "${LINK[@]}" -o $seam-$boards.elf
    arm-none-eabi-size $seam-$boards.elf | awk -v n="$seam-$boards" \
      'NR==2 { printf "%-11s flash %4d  ram %2d\n", n, $1+$2, $2+$3 }'
  done
done
```

QEMU는 멈춘 상태(`-S`)로 시작합니다. 모니터 명령으로 센서 온도를 정한 뒤 실행을 이어 갑니다.

```bash title="run.sh"
#!/bin/bash
# usage: run.sh image.elf milli-degC [extra qemu options]
elf=$1; temp=$2; shift 2
{ echo "qom-set /machine/peripheral/t0 temperature $temp"; echo cont; sleep 2; } |
  qemu-system-arm -M mps2-an386 -display none -S -monitor stdio -serial file:uart.txt \
    -semihosting -device tmp105,id=t0,address=0x48 -kernel "$elf" "$@" > monitor.txt
cat uart.txt
```

크기 표는 `bash build.sh`, LTO 값은 `bash build.sh -flto`로 얻습니다. 명령어 수는 아래처럼 잽니다. `SEAM`을 바꾸고, `LINKED`일 때만 `board_mps2.cpp`를 추가합니다. 지연 루프 20회 열은 `-DHALF_BIT_SPINS=0`을 빼고 빌드합니다.

```bash
bash build.sh
bash run.sh HYBRID-1.elf 23500

arm-none-eabi-g++ -std=c++20 -mcpu=cortex-m4 -mthumb -Os \
  -ffunction-sections -fdata-sections -fno-exceptions -fno-rtti \
  -DSEAM=HYBRID -DHALF_BIT_SPINS=0 target_test.cpp startup.cpp \
  -nostartfiles --specs=nano.specs --specs=nosys.specs \
  -T mps2.ld -Wl,--gc-sections -o test.elf
bash run.sh test.elf 23500 -icount shift=10
```

## 자주 보는 함정

### 1. 링크 시점 교체에서 선언과 정의가 어긋납니다

보드 파일이 `seams.hpp`를 include하지 않고 반환 타입을 다르게 정의하면 컴파일러가 두 선언을 비교할 기회가 없습니다.

```cpp title="board_bad.cpp"
#include "i2c_bus.hpp"
namespace board { int i2c_write_read(std::uint8_t, Tx, Rx) { return -5; } }
```

경고 없이 링크되고, 실행하면 `Error`에 없는 값이 나옵니다.

```text
rev A: error -5
```

템플릿이 아닌 함수의 반환 타입은 심벌 이름에 들어가지 않으므로 링커가 구별하지 못합니다. 정의하는 파일에서도 선언이 있는 헤더를 include하면 `ambiguating new declaration` 컴파일 오류로 바뀝니다. `-flto`로 빌드해도 GCC가 `-Wodr` 경고로 알려 줍니다.

### 2. 애플리케이션에 벤더 타입이 새어 나옵니다

`GPIO_TypeDef*`나 `HAL_StatusTypeDef`가 인터페이스 헤더에 보이면 경계가 뚫린 것입니다. 그 헤더를 include하는 모든 파일이 벤더 HAL을 따라 include하고, 벤더를 바꿀 때 함께 고쳐야 합니다. `app`과 `drivers`의 include 경로에서 벤더 디렉터리를 빼 두면 실수로 쓴 자리에서 컴파일이 멈춥니다.

### 3. 벤더의 포인터 매크로를 템플릿 인자로 넘깁니다

`GPIOA`는 정수를 포인터로 바꾼 식이라 템플릿 인자가 될 수 없습니다. `template<GPIO_TypeDef* Port, unsigned Pin>`에 `GPIOA`를 넘기면 GCC 14.2.1은 `is not a valid template argument for 'GPIO_TypeDef*'`로 거절합니다. nRF52840의 `NRF_P0`도 같은 모양의 매크로입니다. `GPIOA_BASE`나 `NRF_P0_BASE` 같은 정수 주소를 넘기고 클래스 안에서 포인터로 바꿉니다.

### 4. 별칭을 쓰면 static 함수가 된다고 생각합니다

`using MainI2c = SoftI2c<…>;`는 이름만 바꿉니다. `write_read()`가 인스턴스 멤버 함수면 `MainI2c::write_read(…)`는 `cannot call member function … without object` 오류입니다. [Part 5-02](/blog/embedded/embedded-cpp/part5-02-gpio-abstraction)의 `Led::set()`은 클래스가 함수를 `static`으로 선언했기 때문에 객체 없이 부를 수 있습니다.

### 5. 벤더 HAL의 모든 기능을 인터페이스에 넣습니다

인터페이스에 함수가 늘면 모든 보드 구현과 가짜 구현이 그 함수를 채워야 합니다. 드라이버가 실제로 부르는 것만 둡니다. 이 글의 드라이버에는 `write_read()` 하나로 충분했습니다. 한 보드에만 있는 기능은 그 보드의 코드에 남깁니다.

### 6. 여러 태스크가 같은 버스를 동시에 씁니다

여기 나온 구현은 모두 호출을 직렬화하지 않습니다. RTOS에서는 잠금을 어댑터 한 곳에 둡니다. 센서 드라이버마다 따로 잠그면 같은 버스를 쓰는 다른 드라이버를 막지 못합니다.

## 정리

- 먼저 약속을 정합니다. 주소 단위, NACK, 완료 시점은 벤더마다 다르고 컴파일러가 검사해 주지 않습니다.
- 경계는 굵게 긋습니다. 버스 경계에서는 호출 방법이 실행 명령어에 거의 영향을 주지 않았고, 핀 경계에서는 지연 루프가 없을 때 1.9배, 있을 때 1.09배가 됐습니다.
- 이미지 하나에 보드가 하나면 링크 시점 교체나 템플릿이, 버스 타입이 여럿이면 가상 함수나 함수 포인터 표가 작았습니다.
- 드라이버를 concept으로 쓰면 이 선택을 나중에 바꿀 수 있습니다.
- 약속 검사를 하나 만들어 가짜 버스, 벤더 어댑터, 실제 보드에서 똑같이 돌립니다.

## 시리즈 마무리

40편의 마지막 글입니다. 이 글의 예제에는 앞 Part마다 하나 이상의 도구가 들어 있으므로, 어디에 쓰였는지로 시리즈를 정리합니다. 전체 목차는 [시리즈 소개](/blog/embedded/embedded-cpp/00-preface)에 있습니다.

| Part | 다룬 것 | 이 글에서 쓰인 곳 |
| --- | --- | --- |
| 1. 빌드와 런타임 (8편) | C와의 비용 비교, 컴파일러 플래그, 런타임, 코드 크기, ABI, 시작 코드, 링커 스크립트, 표준 선택 | `-fno-exceptions -fno-rtti -Os`, `nm`으로 찾은 vtable, `startup.cpp`와 `mps2.ld` |
| 2. 추상화와 자원 수명 (10편) | RAII, `constexpr`·`consteval`·`constinit`, 템플릿과 비용, CRTP, type traits, concepts | 소멸자가 보내는 STOP, `constinit` 객체, `I2cBus` concept |
| 3. 메모리와 오류 처리 (10편) | 동적 할당 없는 설계, allocator, pool, `std::pmr`, 예외·RTTI 없는 설계, `std::expected`, 스마트 포인터, 소유권 | 힙 없이 참조로 빌려 쓰는 버스, `Error` 반환 |
| 4. 자료구조와 상태 (8편) | intrusive container, ETL, lock-free, 타입 안전 플래그, 상태 머신, 컴파일 타임 FSM, singleton 대안 | 보드 객체를 만들어 넘기는 의존성 주입 |
| 5. 하드웨어 추상화 (4편) | 레지스터, GPIO, 주변장치, HAL | 글 전체 |

시리즈에서 가져갈 판단 기준은 다음과 같습니다.

1. **비용은 추측하지 않고 잽니다.** 이 글에서도 "가상 함수는 비싸다"는 말은 핀 경계에서만 맞았습니다.
2. **런타임 기능은 요구에 맞춰 끕니다.** 예외·RTTI·지역 static 동기화는 라이브러리의 전제까지 확인한 뒤 결정합니다.
3. **정적 할당을 먼저 검토합니다.** `std::array`, ETL, pool, placement new로 충분한지 봅니다.
4. **컴파일할 때 할 수 있는 일은 그때 합니다.** `constexpr`, 템플릿, concept이 그 도구입니다.
5. **소유권을 타입으로 드러냅니다.** `unique_ptr`을 기본으로 하고, 참조와 원시 포인터는 빌려 쓸 때만 씁니다.
6. **의존성은 `main`에서 넘깁니다.** 하나뿐인 하드웨어도 인터페이스로 받습니다.
7. **벤더 코드는 한 디렉터리에 가둡니다.** 이 글의 `boards/`가 그 자리입니다.

기능마다 무엇을 보장하고 무엇을 직접 재야 하는지 나누는 것이 이 시리즈의 목표였습니다. C++ 도입을 망설이는 팀에는 판단할 근거가, 임베디드를 처음 만나는 C++ 개발자에게는 낯선 영역의 지도가 되기를 바랍니다. 읽어 주셔서 감사합니다.

이어서 읽을 만한 시리즈입니다.

- **[Embedded Performance Engineering](/blog/embedded/performance-engineering/00-preface)** — 이 글에서 명령어 수로 본 비용을 실제 보드의 시간으로 재고 줄이는 방법
- **[Practical RTOS Internals](/blog/embedded/rtos/practical-internals/00-preface)** — HAL과 나란히 애플리케이션을 떠받치는 FreeRTOS·Zephyr·RT-Thread의 소스 분석
- **[Modern Embedded Recipes](/blog/embedded/modern-recipes/00-preface)** — 주변장치와 센서를 하나씩 붙여 보는 실습 모음

## 참고 자료

- STM32F4 HAL v1.8.5: [`stm32f4xx_hal_i2c.c`](https://github.com/STMicroelectronics/stm32f4xx-hal-driver/blob/v1.8.5/Src/stm32f4xx_hal_i2c.c) — 주소 시프트, `HAL_I2C_ERROR_AF`와 `HAL_I2C_WRONG_START`, `__weak` 함수, [`stm32f4xx_hal_gpio.h`](https://github.com/STMicroelectronics/stm32f4xx-hal-driver/blob/v1.8.5/Inc/stm32f4xx_hal_gpio.h) — `GPIO_PIN_5` 마스크
- Zephyr v4.2.0: [`i2c.h`](https://github.com/zephyrproject-rtos/zephyr/blob/v4.2.0/include/zephyr/drivers/i2c.h) — `struct i2c_driver_api`, [`i2c_ll_stm32_v1.c`](https://github.com/zephyrproject-rtos/zephyr/blob/v4.2.0/drivers/i2c/i2c_ll_stm32_v1.c) — NACK와 타임아웃의 `-EIO`, [Device Driver Model](https://docs.zephyrproject.org/4.2.0/kernel/drivers/index.html)
- CMSIS 6.1.0: [`Driver_I2C.h`](https://github.com/ARM-software/CMSIS_6/blob/v6.1.0/CMSIS/Driver/Include/Driver_I2C.h) — `ARM_DRIVER_I2C`와 NACK 이벤트
- NXP MCUXpresso SDK 2.16: [`fsl_gpio.h`](https://github.com/nxp-mcuxpresso/mcux-sdk/blob/MCUX_2.16.000/drivers/igpio/fsl_gpio.h), Nordic nrfx v3.14.0: [`nrf_gpio.h`](https://github.com/NordicSemiconductor/nrfx/blob/v3.14.0/hal/nrf_gpio.h), [`nrf52840.h`](https://github.com/NordicSemiconductor/nrfx/blob/v3.14.0/mdk/nrf52840.h)
- [TI TMP105 데이터시트 SLLS648D](https://www.ti.com/lit/ds/symlink/tmp105.pdf) — 레지스터, 해상도와 변환 시간
- QEMU v11.2.0: [`mps2.c`](https://github.com/qemu/qemu/blob/v11.2.0/hw/arm/mps2.c), [`arm_sbcon_i2c.c`](https://github.com/qemu/qemu/blob/v11.2.0/hw/i2c/arm_sbcon_i2c.c), [`tmp105.c`](https://github.com/qemu/qemu/blob/v11.2.0/hw/sensor/tmp105.c) — 실험에 쓴 보드와 센서 모델
- [Itanium C++ ABI: Mangling](https://itanium-cxx-abi.github.io/cxx-abi/abi.html#mangling-type) — 템플릿이 아닌 함수의 반환 타입은 이름에 넣지 않음
- [GCC 14.2 Warning Options](https://gcc.gnu.org/onlinedocs/gcc-14.2.0/gcc/Warning-Options.html) — `-Wodr`
- C++ Core Guidelines: [I.25](https://isocpp.github.io/CppCoreGuidelines/CppCoreGuidelines#ri-abstract) — 상태 없는 추상 클래스를 인터페이스로, [C.35](https://isocpp.github.io/CppCoreGuidelines/CppCoreGuidelines#rc-dtor-virtual) — 기반 클래스의 소멸자

## 관련 항목

- [Part 5-03: Peripheral 추상화](/blog/embedded/embedded-cpp/part5-03-peripheral-abstraction) — `I2cBus`와 `Error`가 처음 나온 글, 하드웨어 I2C의 STOP 규칙
- [Part 5-02: GPIO 추상화 패턴](/blog/embedded/embedded-cpp/part5-02-gpio-abstraction) — 핀을 타입으로 만들고 보드 헤더에서 이름을 붙이는 방법
- [Part 5-01: MMIO Register 추상화](/blog/embedded/embedded-cpp/part5-01-register-abstraction) — `Mps2Pin` 안의 레지스터 접근을 더 안전하게 쓰는 방법
- [Part 2-08: CRTP 패턴 분석](/blog/embedded/embedded-cpp/part2-08-static-polymorphism) — 상속으로 공통 코드를 나누는 정적 다형성
- [Part 4-08: Singleton 대안 패턴](/blog/embedded/embedded-cpp/part4-08-singleton-alternatives) — 하나뿐인 하드웨어 객체를 주입하는 방법
