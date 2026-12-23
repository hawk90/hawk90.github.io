---
title: "GPIO 추상화 패턴 — Template·Concept으로 보드 독립성"
slug: "embedded/embedded-cpp/part5-02-gpio-abstraction"
date: 2026-05-02T09:38:00
description: "GPIO 핀을 C++ 타입으로 만들어 잘못된 핀·AF 조합·중복 배정을 컴파일할 때 막고, STM32 보드 두 개용으로 빌드해 QEMU와 PC에서 레지스터 쓰기를 확인하며 플래시 비용을 잽니다."
series: "Embedded C++ for Real Systems"
seriesOrder: 38
tags: [cpp, embedded, gpio, template, type-safe, hal]
type: tech
topics: ["embedded"]
---

## 한 줄 요약

> **"핀을 타입으로 만들면 코드 안의 모순은 컴파일러가 잡지만, 코드와 회로의 불일치는 잡지 못합니다."** 핀을 한 목록에 모으면 초기화 비용도 줄어, 핀 7개짜리 보드에서 C 방식의 표와 함수로 312바이트이던 설정 코드가 140바이트가 됐습니다.

## 어떤 문제를 푸는가

STM32 HAL로 핀을 다루는 C 코드입니다. 두 함수에 실수가 하나씩 있습니다.

```c
#define LED_PORT    GPIOD
#define LED_PIN     GPIO_PIN_12
#define BUTTON_PORT GPIOA
#define BUTTON_PIN  GPIO_PIN_0

void led_on(void) { HAL_GPIO_WritePin(LED_PORT, BUTTON_PIN, GPIO_PIN_SET); }

void uart_pins(void) {
    GPIO_InitTypeDef pin = {0};
    pin.Pin = GPIO_PIN_5;               /* PA5 has no USART2 signal */
    pin.Mode = GPIO_MODE_AF_PP;
    pin.Alternate = GPIO_AF7_USART2;
    HAL_GPIO_Init(GPIOA, &pin);
}
```

`led_on()`은 LED의 포트에 버튼의 핀 번호를 넘깁니다. `uart_pins()`는 PA5를 USART2에 연결하려 하지만 STM32F407의 PA5에는 USART2 신호가 없습니다. GCC 14.2.1에서 `-Wall -Wextra`로 컴파일해도 경고가 없습니다. HAL의 실행 중 검사(`USE_FULL_ASSERT`)를 켜도 둘 다 지나갑니다. `IS_GPIO_PIN`은 핀 비트가 유효한지만 보고 어느 포트의 핀인지는 모릅니다. `IS_GPIO_AF`는 7이 쓸 수 있는 번호인지만 보고, 그 핀에 7번이 있는지는 보지 않습니다.

포트와 핀을 따로 적는 것은 비행편과 좌석을 종이 두 장에 나눠 적는 것과 같습니다. 종이가 섞이면 다른 비행기의 12번 좌석에 앉게 됩니다. 탑승권은 둘을 한 장에 인쇄해서 섞일 일을 없앱니다. C++에서는 포트와 핀을 한 타입에 넣어 같은 효과를 얻습니다. 물론 탑승권도 목적지를 잘못 골라 예약한 실수는 막지 못합니다. 핀 타입에도 그런 한계가 있습니다.

그래서 이 글의 질문은 셋입니다. **핀을 타입으로 만들면 무엇을 컴파일할 때 막을 수 있고, 무엇은 못 막으며, 그 대가는 얼마인가.** 답을 확인하려고 핀 설정 전체를 다루는 작은 라이브러리를 만들고, 같은 애플리케이션을 두 보드용으로 빌드합니다. 결론부터 보려면 [무엇을 막고 무엇을 못 막는가](#무엇을-막고-무엇을-못-막는가)와 [대가는 얼마인가](#대가는-얼마인가)로 건너가도 됩니다.

| | STM32F4DISCOVERY | B-L475E-IOT01A |
| --- | --- | --- |
| MCU | STM32F407VG | STM32L475VG |
| LED | PD12~PD15, high면 켜짐 | PA5, PB14, high면 켜짐 |
| 사용자 버튼 | PA0, 누르면 high | PC13, 누르면 low |
| GPIO 포트 A의 주소 | `0x40020000` | `0x48000000` |
| 포트 클록을 켜는 레지스터 | `AHB1ENR` | `AHB2ENR` |

템플릿 문법은 [Part 2-06](/blog/embedded/embedded-cpp/part2-06-templates-basics)을, `MODER`나 `PUPDR` 같은 레지스터의 필드는 [Modern Recipes 4-03](/blog/embedded/modern-recipes/part4-03-gpio-driver)을 읽었다고 가정합니다. 핀 변화를 인터럽트로 받는 방법은 [Modern Recipes 4-05](/blog/embedded/modern-recipes/part4-05-interrupt-handling)에서 다루므로 여기서는 뺐습니다.

## 포트와 핀을 한 타입으로 묶습니다

첫 단계는 [Part 2-06의 `Gpio`](/blog/embedded/embedded-cpp/part2-06-templates-basics#임베디드--gpio-추상화)와 같은 모양입니다. 포트 주소와 핀 번호가 템플릿 인자라서 둘은 늘 함께 다닙니다. 여기에 두 가지를 더합니다. 그 주소가 정말 이 칩의 GPIO 포트인지 검사하고, 나중에 클록과 초기화에 쓸 포트 번호를 계산해 둡니다.

```cpp title="gpio.hpp"
#pragma once
#include <cstdint>
#include "chip.hpp"
#include "mmio.hpp"

namespace gpio_reg {  // offsets, same on both chips
inline constexpr std::uintptr_t MODER = 0x00, OTYPER = 0x04, OSPEEDR = 0x08, PUPDR = 0x0C,
                                IDR = 0x10, ODR = 0x14, BSRR = 0x18, AFRL = 0x20, AFRH = 0x24;
}

template<std::uintptr_t Port, unsigned Pin>
struct Gpio {
    static_assert(Pin < 16, "pin must be 0..15");
    static_assert((Port - chip::gpio_base) % 0x400 == 0 &&
                  (Port - chip::gpio_base) / 0x400 < chip::gpio_ports,
                  "this address is not a GPIO port of this chip");

    static constexpr std::uintptr_t port = Port;
    static constexpr unsigned pin = Pin;
    static constexpr unsigned port_index = (Port - chip::gpio_base) / 0x400;  // A = 0
    static constexpr std::uint32_t mask = 1u << Pin;

    static void set() { reg(Port + gpio_reg::BSRR) = mask; }
    static void clear() { reg(Port + gpio_reg::BSRR) = mask << 16; }
    static void toggle() {
        const std::uint32_t odr = reg(Port + gpio_reg::ODR);
        reg(Port + gpio_reg::BSRR) = (odr & mask) << 16 | (~odr & mask);
    }
    static bool read() { return (reg(Port + gpio_reg::IDR) & mask) != 0; }
};
```

사용하는 쪽은 이름을 하나 붙이고 그 이름으로만 부릅니다. LED 포트에 버튼 핀을 넘길 자리가 아예 없습니다.

```cpp
using Led = Gpio<chip::PortD, 12>;
Led::set();
```

`set()`과 `clear()`가 쓰는 `BSRR`은 하위 16비트가 핀을 1로, 상위 16비트가 0으로 만드는 명령 레지스터입니다. 0을 쓴 비트는 아무 일도 하지 않으므로 다른 핀을 건드리지 않습니다. `toggle()`은 `ODR`을 한 번 읽고 `BSRR`에 한 번 씁니다. `ODR`에 직접 `^=`를 하면 읽기와 쓰기 사이에 인터럽트가 바꾼 *다른 핀*까지 옛 값으로 되돌릴 수 있습니다. 같은 핀을 두 곳에서 바꾸는 경합은 이 방법으로도 남습니다([Modern Recipes 4-03의 Toggle](/blog/embedded/modern-recipes/part4-03-gpio-driver#4-toggle)).

칩마다 다른 숫자는 `chip.hpp`에 모읍니다. `gpio.hpp`가 `chip.hpp`를 include하고, 어느 칩의 파일인지는 컴파일러의 `-I` 경로가 정합니다.

```cpp title="chips/stm32f407/chip.hpp"
#pragma once
#include "gpio_types.hpp"

namespace chip {
inline constexpr std::uintptr_t gpio_base = 0x40020000;   // port A, then every 0x400
inline constexpr unsigned gpio_ports = 9;                 // A..I
inline constexpr std::uintptr_t gpio_clock = 0x40023830;  // RCC->AHB1ENR, bit n = port n

inline constexpr std::uintptr_t PortA = gpio_base, PortB = gpio_base + 0x400,
                                PortC = gpio_base + 0x800, PortD = gpio_base + 0xC00;

inline constexpr AfRow af_table[] = {  // DS8626 Rev 12, Table 9
    {PortA, 2, Signal::Usart2Tx, 7}, {PortA, 3, Signal::Usart2Rx, 7},
    {PortA, 5, Signal::Spi1Sck, 5},  {PortA, 9, Signal::Usart1Tx, 7},
    {PortB, 6, Signal::I2c1Scl, 4},  {PortB, 7, Signal::I2c1Sda, 4},
    {PortB, 6, Signal::Usart1Tx, 7}, {PortB, 7, Signal::Usart1Rx, 7},
};
}
```

포트 A부터 주소가 `0x400` 간격이고 클록 비트도 A부터 차례대로라서, 주소에서 포트 번호를 계산하면 클록 비트까지 정해집니다. `af_table`은 다음 절에서 씁니다. 레지스터를 읽고 쓰는 함수 `reg()`는 `mmio.hpp`에 따로 두었습니다. [Part 5-01](/blog/embedded/embedded-cpp/part5-01-register-abstraction)의 `bus.hpp`처럼 시험할 때 이 파일만 가짜로 바꿉니다. 레지스터마다 타입을 두지는 않았습니다. 여기서 막을 실수는 레지스터가 아니라 핀 번호에서 나기 때문입니다.

표의 한 줄인 `AfRow`와 신호 이름 `Signal`, 뒤에 나올 `Pull`·`Drive`·`Speed`·`Level`은 `gpio_types.hpp`에 있습니다. 파일 전체는 [따라 하기](#따라-하기)에 있습니다.

## 핀이 할 일을 타입으로 나눕니다

`Gpio`만 쓰면 버튼에도 `set()`을 부를 수 있습니다. 핀 번호는 맞아도 하는 일이 틀린 코드입니다. 그래서 핀이 맡은 일마다 타입을 따로 두고, 그 일에 필요한 함수와 설정만 넣습니다. 버튼 타입에 `set()`이 없으면 잘못 부를 수도 없습니다.

설정도 타입의 일부로 만듭니다. C++20부터는 구조체 값을 템플릿 인자로 넘길 수 있습니다. 타입이 아닌 값을 받는 이런 인자를 NTTP(Non-Type Template Parameter)라고 합니다. 아래의 `OutputConfig`가 그 구조체입니다.

```cpp title="roles.hpp"
#pragma once
#include "gpio.hpp"

enum class Mode : std::uint32_t { Input, Output, Alternate, Analog };
struct PinSettings {  // everything init() has to know about one pin
    Mode mode;
    Pull pull = Pull::None;
    Drive drive = Drive::PushPull;
    Speed speed = Speed::Low;
    std::uint32_t af = 0;
    std::uint32_t start = 0;  // BSRR value written before the mode changes
};

struct OutputConfig {
    Level active = Level::High;  // the level that turns the load on
    Drive drive = Drive::PushPull;
    Pull pull = Pull::None;
    Speed speed = Speed::Low;
};
template<typename Pin, OutputConfig Cfg = OutputConfig{}>
struct Output {
    using gpio = Pin;
    static constexpr bool high_is_on = Cfg.active == Level::High;
    static constexpr std::uint32_t on_bits = high_is_on ? Pin::mask : Pin::mask << 16;
    static constexpr std::uint32_t off_bits = high_is_on ? Pin::mask << 16 : Pin::mask;
    static constexpr PinSettings settings{
        .mode = Mode::Output, .pull = Cfg.pull, .drive = Cfg.drive,
        .speed = Cfg.speed, .start = off_bits};

    static void on() { reg(Pin::port + gpio_reg::BSRR) = on_bits; }
    static void off() { reg(Pin::port + gpio_reg::BSRR) = off_bits; }
    static void set() { Pin::set(); }      // drive high, whatever that means outside
    static void clear() { Pin::clear(); }  // drive low
    static void toggle() { Pin::toggle(); }
};

struct InputConfig {
    Level active = Level::High;  // the level that means "pressed"
    Pull pull = Pull::None;
};
template<typename Pin, InputConfig Cfg = InputConfig{}>
struct Input {
    using gpio = Pin;
    static constexpr PinSettings settings{.mode = Mode::Input, .pull = Cfg.pull};
    static bool active() { return Pin::read() == (Cfg.active == Level::High); }
};

template<typename Pin>
struct Analog {  // no pull parameter: RM0090 Table 36 reserves analog with a pull
    using gpio = Pin;
    static constexpr PinSettings settings{.mode = Mode::Analog};
};
```

각 타입의 설정에서 눈여겨볼 곳은 세 군데입니다.

**켜짐의 뜻을 설정에 넣었습니다.** LED를 핀과 GND 사이에 달면 high에서 켜지고, 전원과 핀 사이에 달면 low에서 켜집니다. 이 회로 정보를 `active`에 한 번 적으면 애플리케이션은 `on()`과 `off()`만 부릅니다. 초기 상태도 여기서 나옵니다. `start`는 언제나 *꺼짐*에 해당하는 `BSRR` 값입니다. SPI의 칩 선택처럼 low가 "선택됨"인 핀은 `active`를 `Level::Low`로 적으면 high로 시작합니다. `set()`과 `clear()`는 전압을 직접 정하는 함수로 남겨 두었습니다. [Part 5-03의 `SpiDevice`](/blog/embedded/embedded-cpp/part5-03-peripheral-abstraction)가 이 두 함수를 씁니다. 그 글의 `Gpio<0x40020000, 4>` 자리에는 `Output<Gpio<chip::PortA, 4>, {.active = Level::Low}>`를 넘기면 됩니다.

**있을 수 없는 조합은 적을 자리가 없습니다.** 아날로그 핀에 풀업이나 풀다운을 켜는 조합은 STM32F407의 레퍼런스 매뉴얼 RM0090 Table 36에서 Reserved입니다. `Analog`에는 pull 설정이 없으므로 그 조합을 쓸 수 없습니다. 반대로 출력에 풀업을 켜는 조합은 허용합니다. 오픈드레인 출력에 내부 풀업을 쓰는 것처럼 정상적인 쓰임이 있어서, 막으면 올바른 회로까지 거부하게 됩니다.

**속도의 기본값은 가장 느린 단계입니다.** `speed`는 통신 속도가 아니라 출력 신호의 에지가 얼마나 가파른지를 정합니다. 데이터시트 DS8626 Table 50에 따르면 STM32F407은 전원이 2.7 V를 넘고 부하가 50 pF일 때 가장 느린 단계로도 4 MHz까지 낼 수 있습니다. LED나 115200 baud UART에는 충분합니다. ST의 AN4899는 에지가 가파를수록 전자파 간섭(EMI)과 잡음에 영향을 주므로 신호에 필요한 최소 속도로 맞추라고 권합니다. 빠른 SPI처럼 부족한 신호에만 단계를 올리고 파형을 확인합니다.

### AF는 번호 대신 신호 이름으로 고릅니다

핀을 UART나 SPI 같은 주변장치에 연결하려면 AF(Alternate Function) 번호를 `AFR` 레지스터에 씁니다. 번호의 뜻은 핀마다 다르고 데이터시트의 표에만 있습니다. 사람이 번호를 적으면 도입부의 `uart_pins()` 같은 실수가 납니다.

그래서 번호를 적지 않고 신호 이름을 적게 합니다. 번호는 컴파일러가 `af_table`에서 찾고, 표에 없으면 컴파일을 멈춥니다.

```cpp title="alternate.hpp"
#pragma once
#include "roles.hpp"

consteval int find_af(std::uintptr_t port, unsigned pin, Signal signal) {
    for (const AfRow& row : chip::af_table)
        if (row.port == port && row.pin == pin && row.signal == signal) return int(row.af);
    return -1;
}

struct AlternateConfig {
    Drive drive = Drive::PushPull;
    Pull pull = Pull::None;
    Speed speed = Speed::Low;
};
template<typename Pin, Signal S, AlternateConfig Cfg = AlternateConfig{}>
struct Alternate {
    using gpio = Pin;
    static constexpr int af = find_af(Pin::port, Pin::pin, S);
    static_assert(af >= 0, "no such signal on this pin: check the datasheet AF table");
    static constexpr PinSettings settings{
        .mode = Mode::Alternate, .pull = Cfg.pull, .drive = Cfg.drive,
        .speed = Cfg.speed, .af = std::uint32_t(af)};
};
```

`consteval` 함수는 컴파일할 때만 실행됩니다([Part 2-05](/blog/embedded/embedded-cpp/part2-05-consteval-constinit)). 그래서 `af_table`을 뒤지는 코드도, 표 자체도 플래시에 남지 않습니다. 표에는 보드에서 쓰는 줄만 옮기면 됩니다. 옮겨 적는 순간의 실수는 막지 못하므로 데이터시트의 판과 표 번호를 주석으로 남깁니다.

### Concept으로 드라이버가 받을 핀을 정합니다

핀 타입을 받는 함수는 템플릿이 됩니다. 아무 타입이나 받지 않도록 필요한 함수를 concept으로 적습니다([Part 2-10](/blog/embedded/embedded-cpp/part2-10-concepts)).

```cpp title="pin_concepts.hpp"
#pragma once
#include <concepts>

template<typename T>
concept OutputPin = requires {
    { T::on() } -> std::same_as<void>;
    { T::off() } -> std::same_as<void>;
    { T::toggle() } -> std::same_as<void>;
};
template<typename T>
concept InputPin = requires {
    { T::active() } -> std::same_as<bool>;
};
// An output of this chip: one BSRR write turns it on or off.
template<typename T>
concept BsrrPin = OutputPin<T> && requires { typename T::gpio; T::on_bits; T::off_bits; };
```

`OutputPin`을 요구하는 함수에 버튼을 넘기면 호출한 줄에서 오류가 나고, `the required expression 'T::on()' is invalid`라고 빠진 함수를 알려 줍니다. concept은 특정 클래스를 요구하지 않으므로, I2C로 연결된 IO 확장 칩의 핀도 `on()`, `off()`, `toggle()`만 갖추면 같은 함수에 넘길 수 있습니다. `BsrrPin`은 여기에 `BSRR` 값까지 요구하는 더 좁은 조건이고, 뒤에 나올 `PinGroup`과 `AnyOutput`이 씁니다.

## 보드 설정 헤더

이제 핀 번호를 한 파일에 모읍니다. 보드 헤더는 회로도를 C++로 옮긴 파일입니다. 애플리케이션은 `board::Status`처럼 역할 이름만 쓰고, 그것이 몇 번 핀인지 모릅니다.

```cpp title="boards/f4disco/board.hpp"
#pragma once
#include "alternate.hpp"
#include "any_output.hpp"
#include "pin_group.hpp"
#include "pinset.hpp"

namespace board {  // STM32F4DISCOVERY
using LedGreen  = Output<Gpio<chip::PortD, 12>>;
using LedOrange = Output<Gpio<chip::PortD, 13>>;
using LedRed    = Output<Gpio<chip::PortD, 14>>;
using LedBlue   = Output<Gpio<chip::PortD, 15>>;

using Status = LedGreen;
using Alarm  = LedRed;
using Button = Input<Gpio<chip::PortA, 0>>;  // high when pressed
using UartTx = Alternate<Gpio<chip::PortA, 2>, Signal::Usart2Tx>;
using UartRx = Alternate<Gpio<chip::PortA, 3>, Signal::Usart2Rx, {.pull = Pull::Up}>;

using Leds = PinGroup<LedGreen, LedOrange, LedRed, LedBlue>;
inline constexpr AnyOutput led_table[] = {
    AnyOutput::of<LedGreen>(), AnyOutput::of<LedOrange>(),
    AnyOutput::of<LedRed>(), AnyOutput::of<LedBlue>(),
};

using Pins = PinSet<LedGreen, LedOrange, LedRed, LedBlue, Button, UartTx, UartRx>;
static_assert(sizeof(Pins) > 0);  // instantiate PinSet here so that its checks run
}
```

```cpp title="boards/l475iot/board.hpp"
#pragma once
#include "alternate.hpp"
#include "pinset.hpp"

namespace board {  // B-L475E-IOT01A
using Status = Output<Gpio<chip::PortA, 5>>;   // LED1 (LD1 on the board)
using Alarm  = Output<Gpio<chip::PortB, 14>>;  // LED2 (LD2 on the board)
using Button = Input<Gpio<chip::PortC, 13>, {.active = Level::Low, .pull = Pull::Up}>;
using UartTx = Alternate<Gpio<chip::PortB, 6>, Signal::Usart1Tx>;
using UartRx = Alternate<Gpio<chip::PortB, 7>, Signal::Usart1Rx, {.pull = Pull::Up}>;

using Pins = PinSet<Status, Alarm, Button, UartTx, UartRx>;
static_assert(sizeof(Pins) > 0);  // instantiate PinSet here so that its checks run
}
```

두 보드는 버튼의 극성이 반대입니다. 이 차이가 `active` 한 곳에만 나타나고 애플리케이션에는 보이지 않습니다. `Leds`, `led_table`, `Pins`는 뒤에서 차례로 설명합니다.

아래 애플리케이션은 두 보드에서 한 글자도 다르지 않습니다.

```cpp title="app.cpp"
#include "board.hpp"
#include "pin_concepts.hpp"

template<InputPin Button, OutputPin Led>
void follow() {
    if (Button::active()) Led::on();
    else Led::off();
}

int main() {
    board::Pins::init();
    board::Status::on();
    follow<board::Button, board::Alarm>();
    board::Status::toggle();
}
```

보드는 `-Iboards/f4disco`와 `-Iboards/l475iot` 중 하나로 고릅니다. 한 헤더에 `#if defined(BOARD_A)`를 쌓는 방법도 있지만, 보드가 늘 때마다 모두가 쓰는 파일을 고치게 됩니다. 디렉터리로 나누면 새 보드는 새 파일로 끝납니다. 빌드 시스템에서 이 경로를 바꾸는 방법은 [Part 5-04의 디렉터리 구조](/blog/embedded/embedded-cpp/part5-04-hal-design-patterns#디렉터리-구조와-빌드)에 있습니다.

## 초기화는 핀 목록 하나로 합니다

핀마다 `init()`을 부르게 하면 두 가지를 놓치기 쉽습니다. 하나는 포트 클록입니다. STM32는 GPIO 포트의 클록이 꺼진 채로 시작합니다. STM32L475의 레퍼런스 매뉴얼 RM0351은 클록이 꺼진 주변장치의 레지스터 읽기와 쓰기를 지원하지 않는다고 적습니다. 다른 하나는 중복입니다. B-L475E-IOT01A의 PA5는 LED1이면서 아두이노 커넥터의 SPI 클록이기도 합니다. LED 코드와 SPI 코드가 따로 있으면 둘이 같은 핀을 설정해도 알 길이 없습니다.

핀을 한 목록에 모으면 둘 다 풀립니다. `PinSet`은 목록에서 필요한 포트를 뽑아 클록을 켜고, 같은 핀이 두 번 나오면 컴파일을 멈춥니다. 디버거가 쓰는 PA13과 PA14도 거절합니다. 이 두 핀을 GPIO로 바꾸면 SWD(Serial Wire Debug) 연결이 끊기기 때문입니다.

### 필드를 컴파일할 때 합칩니다

목록이 있으면 얻는 것이 하나 더 있습니다. 모든 설정을 컴파일할 때 알고 있으므로, 핀마다 레지스터를 읽고 고쳐 쓰는 대신 포트마다 한 번만 쓸 수 있습니다. STM32F4DISCOVERY의 포트 A에는 버튼과 UART 핀 둘이 있습니다.

![버튼 PA0, UartTx PA2, UartRx PA3의 모드 필드가 GPIOA MODER의 하위 8비트에 모여 마스크 0xF3, 값 0xA0인 Field 하나가 되고, 실행할 때는 읽기 한 번과 쓰기 한 번만 남는 그림](/images/blog/embedded-cpp/diagrams/part5-02-merge-fields.svg)

세 핀은 `MODER`에서 서로 다른 두 비트씩을 차지합니다. 바꿀 비트를 모은 마스크 `0xF3`과 새 값 `0xA0`은 컴파일러가 계산하고, 실행할 때는 그 두 숫자로 한 번만 고쳐 씁니다. 목록에 없는 PA1의 비트는 마스크에서 빠져 그대로 남습니다. `add_pin()`이 핀 하나의 설정을 이 계획에 더하는 함수입니다.

```cpp title="port_plan.hpp"
#pragma once
#include "roles.hpp"

struct Field { std::uint32_t mask = 0, value = 0; };  // bits to replace, new bits
struct PortPlan {
    std::uint32_t start = 0;
    Field speed, drive, pull, afrl, afrh, mode;
};

consteval void add_pin(PortPlan& plan, unsigned pin, const PinSettings& s) {
    auto put = [pin](Field& f, unsigned width, std::uint32_t value) {
        const unsigned shift = pin * width % 32;
        f.mask |= ((1u << width) - 1u) << shift;
        f.value |= value << shift;
    };
    plan.start |= s.start;
    if (s.mode == Mode::Output || s.mode == Mode::Alternate) {
        put(plan.speed, 2, std::uint32_t(s.speed));
        put(plan.drive, 1, std::uint32_t(s.drive));
    }
    put(plan.pull, 2, std::uint32_t(s.pull));
    if (s.mode == Mode::Alternate) put(pin < 8 ? plan.afrl : plan.afrh, 4, s.af);
    put(plan.mode, 2, std::uint32_t(s.mode));
}
```

`PinSet`은 포트마다 계획을 만들고 레지스터에 씁니다. 코드에 여러 번 나오는 `(… | ...)`, `(… && ...)`, `(…, ...)`은 목록의 모든 핀에 같은 식을 적용해 이어 붙이는 fold expression입니다. [Part 2-04](/blog/embedded/embedded-cpp/part2-04-constexpr-advanced)의 `pins_mask()`도 같은 문법으로 핀 마스크를 만듭니다.

`ports`는 핀이 하나라도 있는 포트의 비트를 모은 값입니다. `make_plan()`은 그 포트의 핀만 골라 `add_pin()`에 넘깁니다. `configure()`의 람다는 포트 번호를 템플릿 인자로 하나씩 넣어 `configure_port()`를 부르고, 핀이 없는 포트에서는 코드가 생기지 않습니다.

```cpp title="pinset.hpp"
#pragma once
#include <utility>
#include "port_plan.hpp"

template<typename... Roles>
consteval bool all_distinct() {
    const unsigned id[] = {(Roles::gpio::port_index * 16 + Roles::gpio::pin)...};
    for (unsigned i = 0; i < sizeof...(Roles); ++i)
        for (unsigned j = i + 1; j < sizeof...(Roles); ++j)
            if (id[i] == id[j]) return false;
    return true;
}
template<typename Pin>
inline constexpr bool is_swd = Pin::port_index == 0 && (Pin::pin == 13 || Pin::pin == 14);

template<typename... Roles>
class PinSet {
    static_assert(all_distinct<Roles...>(), "one pin has two jobs");
    static_assert((!is_swd<typename Roles::gpio> && ...), "PA13 and PA14 belong to the debugger");
    static constexpr std::uint32_t ports = ((1u << Roles::gpio::port_index) | ...);

    static consteval PortPlan make_plan(unsigned port) {
        PortPlan plan;
        ((Roles::gpio::port_index == port ? add_pin(plan, Roles::gpio::pin, Roles::settings)
                                          : void()), ...);
        return plan;
    }
    template<Field F>
    static void apply(std::uintptr_t address) {
        if constexpr (F.mask != 0) reg(address) = (reg(address) & ~F.mask) | F.value;
    }
    template<unsigned Port>
    static void configure_port() {
        if constexpr ((ports >> Port & 1u) != 0) {
            constexpr PortPlan plan = make_plan(Port);
            constexpr std::uintptr_t base = chip::gpio_base + Port * 0x400;
            if constexpr (plan.start != 0) reg(base + gpio_reg::BSRR) = plan.start;
            apply<plan.speed>(base + gpio_reg::OSPEEDR);
            apply<plan.drive>(base + gpio_reg::OTYPER);
            apply<plan.pull>(base + gpio_reg::PUPDR);
            apply<plan.afrl>(base + gpio_reg::AFRL);
            apply<plan.afrh>(base + gpio_reg::AFRH);
            apply<plan.mode>(base + gpio_reg::MODER);  // last: the pin switches here
        }
    }

public:
    static void enable_clocks() {
        reg(chip::gpio_clock) = reg(chip::gpio_clock) | ports;
        [[maybe_unused]] const std::uint32_t wait = reg(chip::gpio_clock);  // see the text
    }
    static void configure() {
        []<unsigned... Port>(std::integer_sequence<unsigned, Port...>) {
            (configure_port<Port>(), ...);
        }(std::make_integer_sequence<unsigned, chip::gpio_ports>{});
    }
    static void init() { enable_clocks(); configure(); }
};
```

쓰는 순서에는 이유가 있습니다.

1. **클록을 켜고 같은 레지스터를 다시 읽습니다.** 비트를 쓴 직후에는 클록이 아직 도착하지 않았을 수 있습니다. STM32F407의 결함 목록(errata) ES0182 2.2.13절은 AHB 주변장치에서 AHB 두 사이클이 걸릴 수 있다고 적고, 대책 가운데 하나로 이 읽기를 듭니다. STM32L475의 RM0351 6.2.19절도 클록을 켠 뒤 두 사이클의 지연이 있으니 기다리라고 적습니다.
2. **`BSRR`로 꺼짐 상태를 먼저 정합니다.** 리셋 뒤의 `ODR`은 0입니다. 출력 모드로 먼저 바꾸면 low에서 켜지는 부하가 잠깐 켜집니다. 리셋부터 `MODER`를 쓸 때까지는 핀이 떠 있으므로, 그동안에도 꺼져 있어야 하는 부하에는 외부 풀업이나 풀다운을 답니다.
3. **`MODER`는 마지막에 씁니다.** 이 순간 핀이 새 역할로 바뀌므로 AF 번호와 pull은 그 전에 준비되어 있어야 합니다. HAL의 `HAL_GPIO_Init()`도 핀마다 GPIO 레지스터 가운데 `MODER`를 마지막에 씁니다.

`enable_clocks()`와 `configure()`는 레지스터를 읽고 고쳐 쓰므로 인터럽트와 태스크가 시작되기 전에 한 번 부릅니다. 동작 중에 핀의 역할을 바꿔야 한다면 그 핀을 쓰는 주변장치부터 멈춥니다. 전송 도중에 `MODER`가 바뀌면 신호가 중간에 끊깁니다.

### 실제로 무엇을 쓰는지 확인합니다

보드 없이도 쓰기 순서는 볼 수 있습니다. QEMU 11.2.0의 `b-l475e-iot01a`는 GPIO 레지스터를 모델링하고, 쓰기마다 추적 로그를 남깁니다. 다음은 `app.cpp`를 돌린 로그에서 버튼과 LED2가 나오는 부분입니다.

```text
stm32l4x5_gpio_write GPIOB addr: 0x18 val: 0x40000000
stm32l4x5_gpio_write GPIOB addr: 0x8 val: 0x0
stm32l4x5_gpio_write GPIOB addr: 0x4 val: 0x0
stm32l4x5_gpio_write GPIOB addr: 0xc val: 0x4100
stm32l4x5_gpio_write GPIOB addr: 0x20 val: 0x77000000
stm32l4x5_gpio_write GPIOB addr: 0x0 val: 0xdfffaebf
stm32l4x5_gpio_write GPIOC addr: 0xc val: 0x4000000
stm32l4x5_gpio_write GPIOC addr: 0x0 val: 0xf3ffffff
stm32l4x5_gpio_write GPIOA addr: 0x18 val: 0x20
stm32l4x5_gpio_write GPIOB addr: 0x18 val: 0x40000000
stm32l4x5_gpio_write GPIOA addr: 0x18 val: 0x200000
```

첫 줄이 PB14를 low, 곧 꺼짐으로 정하고, 여섯째 줄에서 `MODER`가 바뀝니다. 그 사이의 `0x77000000`은 PB6과 PB7에 AF7을 고른 값입니다. 넷째 줄의 `PUPDR` 값 `0x4100` 가운데 `0x4000`이 PB7의 풀업이고, `0x100`은 목록에 없는 PB4의 리셋 값이 보존된 것입니다. 마지막 세 줄은 `Status::on()`, 버튼을 따라간 `Alarm::off()`, `Status::toggle()`입니다.

버튼을 누른 상태로 돌리면 뒤에서 둘째 줄이 바뀝니다. PC13을 밖에서 low로 당겼더니 `Alarm::on()`이 불렸습니다.

```text
stm32l4x5_gpio_write GPIOB addr: 0x18 val: 0x4000
```

STM32F407 쪽은 사정이 다릅니다. QEMU에는 이 칩이 없어서 GPIO 주소가 같은 STM32F405 보드(`olimex-stm32-h405`)로 돌렸습니다. 이 모델의 GPIO 자리에는 접근을 기록만 하는 빈 장치가 놓여 있습니다. 그래서 핀의 상태는 볼 수 없지만 쓰기 로그로 순서와 값은 확인됩니다. 포트 A의 `MODER`에 그림과 같은 `0xa0`이 쓰였습니다. 빈 장치는 읽으면 0이 나오기 때문입니다. 실제 칩에서는 PA13~PA15의 리셋 값이 보존되어 `0xa80000a0`이 됩니다.

```text
GPIOA: unimplemented device write (size 4, offset 0x020, value 0x00007700)
GPIOA: unimplemented device write (size 4, offset 0x000, value 0x000000a0)
```

## 핀 여러 개를 한 번에 씁니다

LED 네 개에 숫자를 표시하거나 병렬 버스에 데이터를 올릴 때는 핀들이 *동시에* 바뀌어야 합니다. `on()`을 네 번 부르면 쓰기도 네 번이라, 그 사이에 중간 상태가 핀에 나옵니다. `volatile` 쓰기는 컴파일러가 합칠 수 없으므로 최적화를 켜도 마찬가지입니다.

`BSRR` 하나에 set과 reset이 함께 들어 있다는 점을 이용하면 한 번에 끝납니다. 켤 핀과 끌 핀의 비트를 모두 모아 한 번 씁니다.

![Leds::write(0b0101)이 BSRR의 하위 절반 12번과 14번에 1을, 상위 절반 29번과 31번에 1을 넣어 초록과 빨강은 켜고 주황과 파랑은 끄며, 나머지 ODR 비트는 그대로 두는 그림](/images/blog/embedded-cpp/diagrams/part5-02-bsrr-write.svg)

그림의 초록 칸이 켤 핀, 빨간 칸이 끌 핀입니다. 1을 쓰지 않은 0~11번 핀은 그대로입니다.

```cpp title="pin_group.hpp"
#pragma once
#include "pin_concepts.hpp"
#include "pinset.hpp"

// Several outputs changed by one BSRR write.
template<BsrrPin First, BsrrPin... Rest>
struct PinGroup {
    static_assert(((Rest::gpio::port == First::gpio::port) && ...),
                  "one BSRR write reaches one port only");
    static_assert(all_distinct<First, Rest...>(), "one pin is listed twice");
    static constexpr std::uintptr_t bsrr = First::gpio::port + gpio_reg::BSRR;

    static void on() { reg(bsrr) = (First::on_bits | ... | Rest::on_bits); }
    static void off() { reg(bsrr) = (First::off_bits | ... | Rest::off_bits); }
    // Bit 0 of value is First, bit 1 the next pin, and so on. 1 turns the pin on.
    static void write(std::uint32_t value) {
        std::uint32_t bits = value & 1u ? First::on_bits : First::off_bits;
        ((value >>= 1, bits |= value & 1u ? Rest::on_bits : Rest::off_bits), ...);
        reg(bsrr) = bits;
    }
};
```

`BSRR`은 포트마다 하나이므로 포트가 다른 핀은 한 번에 바꿀 수 없습니다. `static_assert`가 이 하드웨어 한계를 컴파일 오류로 드러냅니다. 실제로 B-L475E-IOT01A의 두 LED는 PA5와 PB14라서 그룹으로 묶을 수 없고, 그래서 그 보드 헤더에는 `Leds`가 없습니다. 병렬 버스를 쓸 보드라면 회로를 그릴 때부터 핀을 한 포트에 모아야 합니다.

## 실행 중에 핀을 골라야 할 때

"2번 LED를 켜라"는 명령을 UART로 받으면 핀이 실행 중에 정해집니다. 템플릿 인자는 컴파일할 때 정해져야 하므로 `Output<…>`만으로는 받을 수 없습니다. 이때는 타입에 있던 정보를 값으로 꺼냅니다.

```cpp title="any_output.hpp"
#pragma once
#include "pin_concepts.hpp"
#include "roles.hpp"

// An output chosen while the program runs.
class AnyOutput {
    std::uintptr_t bsrr_;
    std::uint32_t on_, off_;
    constexpr AnyOutput(std::uintptr_t bsrr, std::uint32_t on, std::uint32_t off)
        : bsrr_(bsrr), on_(on), off_(off) {}

public:
    template<BsrrPin T>
    static constexpr AnyOutput of() {
        return {T::gpio::port + gpio_reg::BSRR, T::on_bits, T::off_bits};
    }
    void on() const { reg(bsrr_) = on_; }
    void off() const { reg(bsrr_) = off_; }
};
```

`AnyOutput`은 `BSRR` 주소와 켤 때, 끌 때 쓸 값을 담은 12바이트 객체입니다. 켜짐의 극성은 이미 값에 반영되어 있어서 실행 중에 따지지 않습니다. 생성자가 `private`이라 아무 숫자로나 만들 수는 없고, 검사를 통과한 핀 타입에서만 만들 수 있습니다. F4 보드 헤더의 `led_table`이 이것을 모은 배열입니다.

```cpp
bool led_on(unsigned index) {
    if (index >= std::size(board::led_table)) return false;
    board::led_table[index].on();
    return true;
}
```

범위 검사는 이제 실행 중에 해야 하고 빠뜨려도 컴파일러가 알려 주지 않습니다. 실행 중에 고르는 만큼 컴파일할 때의 보호를 내준 것입니다. 그러니 핀 대부분은 타입으로 두고, 정말 골라야 하는 자리만 `AnyOutput`으로 바꿉니다. 핀이 IO 확장 칩에 있어 켜는 방법 자체가 다르다면 주소와 값만으로는 부족하고, [Part 5-04](/blog/embedded/embedded-cpp/part5-04-hal-design-patterns)의 함수 포인터 표나 가상 함수가 필요합니다.

## 무엇을 막고 무엇을 못 막는가

지금까지 넣은 검사가 정말 동작하는지 틀린 코드를 하나씩 컴파일했습니다. 첫 오류의 핵심 부분을 옮겼습니다(GCC 14.2.1, STM32F407 설정).

| 실수 | 컴파일러의 첫 오류 |
| --- | --- |
| 없는 핀 번호 `Gpio<PortD, 16>` | `pin must be 0..15` |
| 다른 칩의 포트 주소 `0x48000000` | `this address is not a GPIO port of this chip` |
| PA5를 USART2 TX로 | `no such signal on this pin: check the datasheet AF table` |
| PA5를 LED와 SPI 클록에 함께 배정 | `one pin has two jobs` |
| PA13을 출력으로 | `PA13 and PA14 belong to the debugger` |
| pull 자리에 `Speed::Low` | `could not convert '{Speed::Low}' from '<brace-enclosed initializer list>' to 'InputConfig'` |
| 버튼을 켜는 `board::Button::on()` | `'on' is not a member of 'board::Button'` |
| `OutputPin` 자리에 버튼 | `no matching function for call to 'blink<board::Button>()'` |
| 포트가 다른 핀의 그룹 | `one BSRR write reaches one port only` |

도입부의 두 실수도 여기에 걸립니다. 하나는 쓸 자리가 없어졌고, 다른 하나는 셋째 줄의 오류가 됩니다.

막지 못하는 실수는 대부분 컴파일러가 볼 수 없는 곳에 답이 있습니다. 회로도, 데이터시트, 실행 순서가 그런 곳입니다. 핀 타입 자체를 우회하는 코드도 막지 못합니다.

| 컴파일을 통과하는 실수 | 대신 할 일 |
| --- | --- |
| 보드 헤더의 핀 번호나 `active`가 회로와 다름 | 회로도와 대조하고, 새 보드에서 핀을 하나씩 켜 봄 |
| `af_table`을 잘못 옮김 | 주석에 적은 데이터시트의 판과 표로 다시 확인 |
| `board::Pins::init()`을 부르지 않음 | `main()`의 첫 줄에 두고, 다른 곳에서는 핀을 설정하지 않음. 더 강하게 막으려면 `init()`만 만들 수 있는 타입의 값을 돌려주게 하고, 핀을 쓰는 함수가 그 값을 인자로 받게 함 |
| 다른 `PinSet`이나 C 라이브러리가 같은 핀을 다시 설정 | 보드마다 `PinSet`을 하나만 둠. 더 강하게 막으려면 `LCKR`로 설정을 잠금 |
| 역할을 거치지 않고 `Gpio<chip::PortA, 0>::set()`을 직접 부름 | `Gpio`는 보드 헤더에서만 쓰고, 애플리케이션은 `board::`의 이름만 씀 |
| `Usart1Tx`처럼 같은 신호를 두 핀에 배정함 | 회로도와 대조. 핀이 겹치지 않으므로 중복 검사에 걸리지 않음 |
| 패키지에 없는 핀을 씀 | 데이터시트의 핀 표 확인. 100핀 STM32F407에는 포트 F와 G가 없음 |
| 속도 단계가 부하에 비해 느리거나 빠름 | 보드에서 파형을 측정 |

`LCKR`은 `MODER`, `PUPDR`, `AFR` 같은 설정 레지스터를 다음 리셋까지 고정하는 레지스터입니다(RM0090 8.3.6절).

## 대가는 얼마인가

핀 하나를 켜는 비용은 [Part 2-06에서 본 것처럼](/blog/embedded/embedded-cpp/part2-06-templates-basics#임베디드--gpio-추상화) 직접 레지스터에 쓰는 매크로와 같은 쓰기 한 번입니다. 차이는 초기화에서 납니다. 같은 핀을 세 방법으로 설정하고 플래시 크기를 쟀습니다.

- **합치기**: 이 글의 `PinSet`입니다. 포트마다 레지스터를 한 번씩 고쳐 씁니다.
- **핀마다**: 같은 템플릿을 핀 하나씩 따로 적용합니다. 핀마다 코드가 인라인됩니다.
- **표와 함수**: C 드라이버처럼 핀마다 12바이트 설정을 표에 두고, 함수 하나가 표를 읽으며 설정합니다.

Arm GNU Toolchain 14.2.Rel1, `-mcpu=cortex-m4 -mthumb -Os`, STM32F407 설정입니다. 벡터 표와 시작 코드 44바이트는 뺐습니다. 세 방법 모두 클록을 켜는 코드를 포함하고, RAM은 쓰지 않습니다.

| 설정한 핀 | 합치기 | 핀마다 | 표와 함수 |
| --- | ---: | ---: | ---: |
| STM32F4DISCOVERY 보드 헤더의 7개 | 140 B | 384 B | 312 B |
| 출력 1개 | 88 B | 88 B | 228 B |
| 출력 4개, 한 포트 | 88 B | 268 B | 276 B |
| 출력 8개, 한 포트 | 92 B | 508 B | 324 B |
| 출력 16개, 한 포트 | 76 B | 996 B | 420 B |
| 출력 16개, 네 포트에 나눔 | 232 B | 876 B | 420 B |

"템플릿은 공짜"라는 말은 **핀마다** 열에서 깨집니다. 핀이 하나 늘 때마다 약 60바이트가 붙어, 보드의 핀 7개에서 이미 표와 함수 방식보다 큽니다. 템플릿이 만든 코드를 나눠 쓰지 못하기 때문입니다([Part 2-07](/blog/embedded/embedded-cpp/part2-07-templates-cost)). **합치기**는 핀 수가 아니라 포트 수를 따라 커집니다. 16개일 때 오히려 줄어든 것은 레지스터의 모든 비트를 새로 정해서 마스크를 씌울 필요가 없어졌기 때문입니다.

레지스터에 쓰는 횟수도 같은 방향으로 줄었습니다. 보드의 핀 7개를 설정하는 데 합치기는 11번, 핀마다는 33번입니다. L475 보드를 세 방법으로 초기화하고 QEMU에서 세 포트의 레지스터를 읽어 보니 최종 값은 모두 같았습니다.

실행 중에 부르는 함수의 크기입니다. 주소 상수를 포함한 값입니다.

| 함수 | 크기 | 레지스터 쓰기 |
| --- | ---: | ---: |
| `LedGreen::on()` | 16 B | 1번 |
| LED 네 개를 `on()` 네 번으로 | 40 B | 4번 |
| `Leds::on()` | 16 B | 1번 |
| `Leds::write(value)` | 80 B | 1번 |
| `led_on(index)` (`AnyOutput`) | 32 B + 표 48 B | 1번 |

`Leds::write()`가 큰 것은 값의 비트마다 set과 reset 중 하나를 고르기 때문입니다. 핀이 임의로 흩어져 있어도 되는 대신 치르는 비용입니다. 지금처럼 12~15번이 연속이라면 `value << 12`로 더 짧게 쓸 수도 있지만, 회로가 바뀌면 그 코드도 고쳐야 합니다.

플래시 말고도 두 가지를 치릅니다. 핀 타입을 받는 함수는 템플릿이 되어 헤더로 올라가고, 오류 메시지와 심벌 이름에 `Gpio<1073872896, 0>` 같은 긴 타입이 나옵니다. 1073872896은 포트 A 주소 `0x40020000`의 10진수입니다.

위 두 표의 값은 플래시 크기이지 실행 시간이 아닙니다. 실제 보드에서는 돌리지 않았으므로 핀의 파형도 확인하지 못했습니다.

## 보드 없이 시험합니다

레지스터 접근이 `reg()` 하나를 지나므로, `mmio.hpp`만 바꾸면 같은 코드를 PC에서 돌릴 수 있습니다. 아래 가짜는 레지스터를 RAM에 두고 모든 쓰기를 순서대로 기록합니다. `BSRR`에 쓰면 `ODR`이 바뀌는 동작까지 흉내 냅니다.

```cpp title="host/mmio.hpp"
#pragma once
#include <cstdint>
#include <map>
#include <vector>

// Registers in RAM. A write to BSRR changes ODR, as on the chip.
struct Write { std::uintptr_t address; std::uint32_t value; };
inline std::map<std::uintptr_t, std::uint32_t> memory;
inline std::vector<Write> writes;

struct FakeReg {
    std::uintptr_t address;
    operator std::uint32_t() const { return memory[address]; }
    void operator=(std::uint32_t v) const {
        writes.push_back({address, v});
        if (address % 0x400 == 0x18) {
            auto& odr = memory[address - 4];
            odr = (odr & ~(v >> 16)) | (v & 0xFFFFu);  // set wins over reset
        } else {
            memory[address] = v;
        }
    }
};
inline FakeReg reg(std::uintptr_t address) { return {address}; }
```

시험은 핀 0부터 15까지, 레지스터가 모두 0일 때와 모두 1일 때를 돌며 네 가지를 확인합니다. 설정한 필드가 맞는지, 이웃 핀의 비트가 그대로인지, 꺼짐 상태를 먼저 쓰고 `MODER`를 마지막에 쓰는지, 합친 결과가 핀마다 설정한 결과와 같은지입니다. 전체 코드는 [따라 하기](#따라-하기)에 있습니다.

```bash
clang++ -std=c++20 -Wall -Wextra -pedantic-errors \
  -fsanitize=address,undefined -fno-sanitize-recover=all \
  -I. -Ihost -Ichips/stm32f407 -Iboards/f4disco \
  host_test.cpp -o host_test && ./host_test
```

```text
board pins: 11 writes merged, 33 one pin at a time
board pins: 11 writes merged, 33 one pin at a time
0 failure(s)
```

Apple clang 21.0.0과 GCC 16.2.0에서 두 보드 모두 통과했습니다. `-I` 경로를 `stm32l475`와 `l475iot`로 바꾸면 쓰기가 14번과 23번으로 나옵니다. 시험이 실수를 잡는지 보려고 `pinset.hpp`에서 `BSRR` 쓰기를 `MODER` 뒤로 옮겼더니 `mode comes last`를 포함해 64건이 실패했습니다.

이 시험은 레지스터에 쓰는 값과 순서를 확인합니다. 클록 지연이나 전기 신호는 가짜 레지스터에 없으므로 확인하지 못합니다.

## 따라 하기

앞에서 제목이 붙은 파일과 아래 파일을 제목의 경로대로 한 디렉터리에 저장합니다. 파일마다 블록이 하나라 이어 붙일 것은 없습니다. 하위 디렉터리는 다음 명령으로 만듭니다.

```bash
mkdir -p target host chips/stm32f407 chips/stm32l475 boards/f4disco boards/l475iot
```

<details>
<summary>gpio_types.hpp, target/mmio.hpp, chips/stm32l475/chip.hpp — 공통 타입과 칩 정보</summary>

```cpp title="gpio_types.hpp"
#pragma once
#include <cstdint>

// Enumerators are listed in register order: the value is the bit pattern.
enum class Pull  : std::uint32_t { None, Up, Down };
enum class Drive : std::uint32_t { PushPull, OpenDrain };
enum class Speed : std::uint32_t { Low, Medium, High, VeryHigh };
enum class Level : std::uint32_t { Low, High };

enum class Signal { Usart1Tx, Usart1Rx, Usart2Tx, Usart2Rx, Spi1Sck, I2c1Scl, I2c1Sda };
struct AfRow {  // one cell of the datasheet's alternate function table
    std::uintptr_t port;
    unsigned pin;
    Signal signal;
    unsigned af;
};
```

```cpp title="target/mmio.hpp"
#pragma once
#include <cstdint>

inline volatile std::uint32_t& reg(std::uintptr_t address) {
    return *reinterpret_cast<volatile std::uint32_t*>(address);
}
```

```cpp title="chips/stm32l475/chip.hpp"
#pragma once
#include "gpio_types.hpp"

namespace chip {
inline constexpr std::uintptr_t gpio_base = 0x48000000;
inline constexpr unsigned gpio_ports = 8;                 // A..H
inline constexpr std::uintptr_t gpio_clock = 0x4002104C;  // RCC->AHB2ENR

inline constexpr std::uintptr_t PortA = gpio_base, PortB = gpio_base + 0x400,
                                PortC = gpio_base + 0x800, PortD = gpio_base + 0xC00;

inline constexpr AfRow af_table[] = {  // DS10969 Rev 5, Table 17
    {PortA, 2, Signal::Usart2Tx, 7}, {PortA, 3, Signal::Usart2Rx, 7},
    {PortA, 5, Signal::Spi1Sck, 5},
    {PortB, 6, Signal::Usart1Tx, 7}, {PortB, 7, Signal::Usart1Rx, 7},
};
}
```

</details>

<details>
<summary>startup.cpp, stm32.ld — 두 칩에 함께 쓰는 시작 코드와 링커 스크립트</summary>

이 예제에는 초기화할 전역 변수가 없어서 `.data` 복사와 `.bss` 지우기를 뺐습니다. 전역 변수를 추가하면 링커 스크립트의 `ASSERT`가 빌드를 멈춥니다. 그때는 [Part 1-06](/blog/embedded/embedded-cpp/part1-06-startup-code)의 시작 코드를 씁니다. 마지막의 `bkpt`는 QEMU를 끝내는 명령이라 보드에 올릴 때는 지웁니다.

```cpp title="startup.cpp"
#include <cstdint>
extern std::uint32_t _estack;
int main();

extern "C" [[noreturn]] void Reset_Handler() {  // no .data, .bss or constructors here
    main();
    register int op asm("r0") = 0x18;           // semihosting: leave QEMU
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

```ld title="stm32.ld"
ENTRY(Reset_Handler)
MEMORY {
  FLASH (rx)  : ORIGIN = 0x08000000, LENGTH = 1024K
  RAM   (rwx) : ORIGIN = 0x20000000, LENGTH = 96K
}
_estack = ORIGIN(RAM) + LENGTH(RAM);
SECTIONS {
  .text : { KEEP(*(.vectors)) *(.text .text.*) *(.rodata .rodata.*) *(.ARM.exidx*) } > FLASH
  .data : { *(.data .data.*) *(.bss .bss.*) } > RAM
  ASSERT(SIZEOF(.data) == 0, "startup.cpp does not initialize .data or .bss")
}
```

</details>

<details>
<summary>host_test.cpp — PC에서 돌리는 시험</summary>

```cpp title="host_test.cpp"
#include <cstdio>
#include "any_output.hpp"
#include "board.hpp"
#include "pin_group.hpp"

static int failures = 0;
static void check(bool ok, const char* what, unsigned pin = 99) {
    if (!ok) { ++failures; std::printf("FAIL %s (pin %u)\n", what, pin); }
}
static void fill(std::uint32_t value) {  // every register of every port
    memory.clear();
    writes.clear();
    for (unsigned port = 0; port < chip::gpio_ports; ++port)
        for (unsigned offset = 0; offset <= 0x24; offset += 4)
            memory[chip::gpio_base + port * 0x400 + offset] = value;
}

// Every field of one pin gets its value, and no other bit moves.
template<unsigned I>
void one_pin(std::uint32_t background) {
    using Pin = Gpio<chip::PortC, I>;
    using Out = Output<Pin, OutputConfig{.active = Level::Low, .drive = Drive::OpenDrain,
                                         .pull = Pull::Up, .speed = Speed::High}>;
    fill(background);
    PinSet<Out>::init();
    auto field = [&](std::uintptr_t offset, unsigned width, std::uint32_t want) {
        const unsigned shift = I * width;
        const std::uint32_t mask = ((1u << width) - 1u) << shift;
        const std::uint32_t got = memory[chip::PortC + offset];
        check((got & mask) >> shift == want, "field value", I);
        check((got & ~mask) == (background & ~mask), "neighbour pin changed", I);
    };
    field(gpio_reg::MODER, 2, 1);
    field(gpio_reg::OTYPER, 1, 1);
    field(gpio_reg::OSPEEDR, 2, 2);
    field(gpio_reg::PUPDR, 2, 1);
    check(writes[1].address == Pin::port + gpio_reg::BSRR && writes[1].value == Pin::mask,
          "inactive level comes first", I);
    check(writes.back().address == Pin::port + gpio_reg::MODER, "mode comes last", I);

    memory[Pin::port + gpio_reg::ODR] = 0;
    writes.clear();
    Out::toggle();
    Out::toggle();
    check(writes.size() == 2 && writes[0].value == Pin::mask && writes[1].value == Pin::mask << 16,
          "toggle", I);
}

// The merged plan leaves the same registers as one pin at a time.
template<typename... Roles>
void merged_equals_single(PinSet<Roles...>*, std::uint32_t background) {
    fill(background);
    PinSet<Roles...>::init();
    const auto merged = memory;
    const auto count = writes.size();
    fill(background);
    PinSet<Roles...>::enable_clocks();
    (PinSet<Roles>::configure(), ...);
    check(merged == memory, "merged plan differs");
    std::printf("board pins: %zu writes merged, %zu one pin at a time\n", count, writes.size());
}

int main() {
    for (std::uint32_t background : {0u, 0xFFFFFFFFu}) {
        [&]<unsigned... I>(std::integer_sequence<unsigned, I...>) {
            (one_pin<I>(background), ...);
        }(std::make_integer_sequence<unsigned, 16>{});
        merged_equals_single(static_cast<board::Pins*>(nullptr), background);
    }

    using A = Output<Gpio<chip::PortC, 1>>;
    using B = Output<Gpio<chip::PortC, 4>, OutputConfig{.active = Level::Low}>;
    using Pair = PinGroup<A, B>;
    fill(0);
    Pair::write(0b01);  // A on (high), B off (high)
    Pair::write(0b10);  // A off (low), B on (low)
    check(writes.size() == 2 && writes[0].value == 0x12 && writes[1].value == 0x120000, "group");

    constexpr AnyOutput table[] = {AnyOutput::of<A>(), AnyOutput::of<B>()};
    writes.clear();
    for (const AnyOutput& out : table) out.on();
    check(writes[0].value == A::on_bits && writes[1].value == B::on_bits, "runtime table");

    std::printf("%d failure(s)\n", failures);
    return failures != 0;
}
```

</details>

<details>
<summary>bad.cpp, ops.cpp, size.cpp — 컴파일 오류와 크기를 재는 코드</summary>

```cpp title="bad.cpp"
#include "board.hpp"
using namespace chip;

template<OutputPin Led>
void blink() { Led::toggle(); }

int main() {
#if CASE == 1
    Gpio<PortD, 16>::set();
#elif CASE == 2
    Gpio<0x48000000, 5>::set();  // an STM32L475 address
#elif CASE == 3
    PinSet<Alternate<Gpio<PortA, 5>, Signal::Usart2Tx>>::init();
#elif CASE == 4
    PinSet<Output<Gpio<PortA, 5>>, Alternate<Gpio<PortA, 5>, Signal::Spi1Sck>>::init();
#elif CASE == 5
    PinSet<Output<Gpio<PortA, 13>>>::init();
#elif CASE == 6
    PinSet<Input<Gpio<PortA, 0>, {.pull = Speed::Low}>>::init();
#elif CASE == 7
    board::Button::on();
#elif CASE == 8
    blink<board::Button>();
#elif CASE == 9
    PinGroup<Output<Gpio<PortA, 5>>, Output<Gpio<PortB, 14>>>::on();
#endif
}
```

```cpp title="ops.cpp"
#include <iterator>
#include "board.hpp"
extern "C" {
void typed_on() { board::LedGreen::on(); }
void four_leds() {
    board::LedGreen::on(); board::LedOrange::on(); board::LedRed::on(); board::LedBlue::on();
}
void group_on() { board::Leds::on(); }
void group_write(unsigned value) { board::Leds::write(value); }
bool led_on(unsigned index) {
    if (index >= std::size(board::led_table)) return false;
    board::led_table[index].on();
    return true;
}
}
```

```cpp title="size.cpp"
// Three ways to configure the same pins. METHOD: 1 merged, 2 one pin at a time, 3 table.
#include "board.hpp"
#ifdef SPREAD
#define PORT(i) (chip::gpio_base + (i) % 4 * 0x400)
#define PIN(i) ((i) / 4)
#else
#define PORT(i) (chip::PortD)
#define PIN(i) (i)
#endif
struct Row {  // 12 bytes per pin, like the C driver's config struct
    std::uintptr_t port;
    std::uint32_t pin : 4, mode : 2, pull : 2, drive : 1, speed : 2, af : 4;
    std::uint32_t start;
};
void gpio_init(const Row& r) {
    const unsigned pin = r.pin;
    auto put = [&](std::uintptr_t offset, unsigned mask, unsigned shift, std::uint32_t v) {
        reg(r.port + offset) = (reg(r.port + offset) & ~(mask << shift)) | v << shift;
    };
    if (r.start != 0) reg(r.port + gpio_reg::BSRR) = r.start;
    if (r.mode == 1 || r.mode == 2) {
        put(gpio_reg::OSPEEDR, 3, pin * 2, r.speed);
        put(gpio_reg::OTYPER, 1, pin, r.drive);
    }
    put(gpio_reg::PUPDR, 3, pin * 2, r.pull);
    if (r.mode == 2) put(gpio_reg::AFRL + pin / 8 * 4, 15, pin % 8 * 4, r.af);
    put(gpio_reg::MODER, 3, pin * 2, r.mode);
}
template<typename R>
constexpr Row row_of() {
    constexpr PinSettings s = R::settings;
    return {R::gpio::port, R::gpio::pin, unsigned(s.mode), unsigned(s.pull),
            unsigned(s.drive), unsigned(s.speed), s.af, s.start};
}
template<typename... R>
struct Ways {
    static constexpr Row rows[] = {row_of<R>()...};
    static void init() {
#if METHOD == 1
        PinSet<R...>::init();
#elif METHOD == 2
        PinSet<R...>::enable_clocks();
        (PinSet<R>::configure(), ...);
#else
        PinSet<R...>::enable_clocks();
        for (const Row& r : rows) gpio_init(r);
#endif
    }
};
#ifdef PINS
int main() {
    []<unsigned... I>(std::integer_sequence<unsigned, I...>) {
        Ways<Output<Gpio<PORT(I), PIN(I)>>...>::init();
    }(std::make_integer_sequence<unsigned, PINS>{});
}
#else
template<typename... R> Ways<R...> ways(PinSet<R...>*);
int main() { decltype(ways((board::Pins*)nullptr))::init(); }
#endif
```

</details>

`build.sh`는 두 보드의 이미지를 만들고, 틀린 코드 아홉 개의 오류와 초기화 크기 표를 출력합니다. Arm GNU Toolchain의 `arm-none-eabi-g++`가 PATH 앞쪽에 있어야 합니다.

```bash title="build.sh"
#!/bin/bash
# usage: build.sh   needs arm-none-eabi-g++ in PATH
set -e
FLAGS=(-std=c++20 -mcpu=cortex-m4 -mthumb -Os -fno-exceptions -fno-rtti
       -ffunction-sections -Wall -Wextra -Werror -I. -Itarget)
LINK=(-nostartfiles --specs=nano.specs --specs=nosys.specs -T stm32.ld -Wl,--gc-sections)
F4=(-Ichips/stm32f407 -Iboards/f4disco)
L4=(-Ichips/stm32l475 -Iboards/l475iot)

arm-none-eabi-g++ "${FLAGS[@]}" "${F4[@]}" app.cpp startup.cpp "${LINK[@]}" -o f4disco.elf
arm-none-eabi-g++ "${FLAGS[@]}" "${L4[@]}" app.cpp startup.cpp "${LINK[@]}" -o l475iot.elf
arm-none-eabi-g++ "${FLAGS[@]}" "${F4[@]}" -c ops.cpp -o ops.o

echo "== rejected at compile time"
for n in 1 2 3 4 5 6 7 8 9; do
  echo "$n: $(arm-none-eabi-g++ "${FLAGS[@]}" "${F4[@]}" -DCASE=$n -fsyntax-only bad.cpp 2>&1 |
    grep -m1 -o 'error: .*')"
done

echo "== flash bytes for init: merged, one pin at a time, table"
echo 'int main() {}' > empty.cpp
size_of() { arm-none-eabi-g++ "${FLAGS[@]}" "${F4[@]}" "$@" startup.cpp "${LINK[@]}" -o size.elf
            arm-none-eabi-size size.elf | awk 'NR==2 { print $1 }'; }
base=$(size_of empty.cpp)
for pins in "" -DPINS=1 -DPINS=4 -DPINS=8 -DPINS=16 "-DPINS=16 -DSPREAD"; do
  for method in 1 2 3; do
    printf '%5d' $(($(size_of $pins -DMETHOD=$method size.cpp) - base))
  done
  echo "  ${pins:-board pins}"
done
```

`run.sh`는 QEMU에서 이미지를 돌리고 GPIO 쓰기를 출력합니다.

```bash title="run.sh"
#!/bin/bash
# usage: run.sh f4 | l475 | l475-pressed   print every GPIO write the image makes
case $1 in
f4)   qemu-system-arm -M olimex-stm32-h405 -display none -semihosting -kernel f4disco.elf \
        -d unimp 2>&1 | grep 'GPIO.*write' ;;
l475) qemu-system-arm -M b-l475e-iot01a -display none -semihosting -kernel l475iot.elf \
        -trace stm32l4x5_gpio_write 2>&1 ;;
l475-pressed)  # start frozen, pull PC13 low from outside, then let it run
  { sleep 1
    echo 'set_irq_in /machine/soc/gpioc unnamed-gpio-in 13 0' | nc -U -w 1 button.sock >/dev/null
    echo cont; sleep 1; } |
  qemu-system-arm -M b-l475e-iot01a -display none -S -semihosting -kernel l475iot.elf \
    -monitor stdio -qtest unix:button.sock,server=on,wait=off -qtest-log /dev/null \
    -trace stm32l4x5_gpio_write 2>&1 | grep -o 'stm32l4x5_gpio_write.*'
  rm -f button.sock ;;
esac
```

```bash
bash build.sh
bash run.sh l475
bash run.sh l475-pressed
bash run.sh f4
arm-none-eabi-nm -S ops.o
```

`nm`의 둘째 열이 함수 크기 표의 값(16진수)입니다. 버튼을 누른 상태는 QEMU의 시험용 통로(qtest)로 PC13에 0을 넣어 만들며, 이때 `nc`가 필요합니다.

## 자주 보는 함정

### 1. 별칭만 적고 검사가 끝났다고 생각합니다

`using`은 이름만 붙입니다. 템플릿 안의 `static_assert`는 그 타입을 실제로 쓸 때 검사됩니다. 그래서 한 핀을 두 번 배정한 아래 파일은 오류 없이 컴파일됩니다.

```cpp title="alias.cpp"
#include "board.hpp"
using Clash = PinSet<Output<Gpio<chip::PortA, 5>>,
                     Alternate<Gpio<chip::PortA, 5>, Signal::Spi1Sck>>;
int main() {}
```

보드 헤더 끝에 둔 `static_assert(sizeof(Pins) > 0);`이 이 구멍을 막습니다. 크기를 물으면 컴파일러가 클래스를 완성해야 하므로, `init()`을 부르지 않아도 목록의 검사가 모두 돌아갑니다. `Leds` 같은 `PinGroup` 별칭도 마찬가지라서, 그룹의 검사는 `Leds::on()`처럼 처음 쓰는 곳에서 돌아갑니다.

### 2. QEMU에서 되니까 클록도 맞다고 믿습니다

`app.cpp`의 `init()`을 `configure()`로 바꿔 클록 켜기를 빼도 QEMU에서는 레지스터가 똑같이 써집니다. QEMU의 GPIO 모델은 클록이 켜졌는지 확인하지 않습니다. 실제 칩에서는 지원하지 않는 접근입니다. 대신 QEMU에 포트의 클록 주파수를 물어보면 켰는지 알 수 있습니다.

```bash
{ sleep 1; echo 'qom-get /machine/soc/gpioa clock-freq-hz'; sleep 1; echo quit; } |
  qemu-system-arm -M b-l475e-iot01a -display none -monitor stdio -kernel l475iot.elf
```

`init()`을 부른 이미지에서는 4000000, 클록을 뺀 이미지에서는 0이 나왔습니다.

### 3. 버튼은 입력이니 설정하지 않아도 된다고 생각합니다

STM32F407의 핀은 리셋 뒤 대부분 입력이라, 같은 포트의 다른 핀이 클록을 켜 주면 설정을 잊은 버튼도 읽힙니다. 그래서 실수가 드러나지 않습니다. STM32L475는 다릅니다. 대부분의 핀이 아날로그 모드로 시작하고, 이 모드에서 `IDR`은 0으로 읽힙니다. 누르면 low인 버튼이라면 아무도 누르지 않았는데 눌린 것으로 보입니다. 입력도 `Pins` 목록에 넣습니다.

### 4. `Analog`만으로 ADC 핀 설정이 끝났다고 생각합니다

STM32F407은 `MODER`를 아날로그로 바꾸면 됩니다. STM32L47x와 L48x는 ADC로 변환하기 전에 `ASCR` 레지스터로 아날로그 스위치도 켜야 합니다(RM0351 8.5.12절). 레지스터 배치가 같아 보여도 칩마다 추가 단계가 있는지 레퍼런스 매뉴얼에서 확인합니다.

### 5. `GPIOD`를 템플릿 인자로 넘깁니다

CMSIS의 `GPIOD`는 정수를 포인터로 바꾼 식이라 템플릿 인자가 될 수 없습니다. 이 글처럼 정수 주소를 넘깁니다. 오류 메시지는 [Part 5-04의 함정 3](/blog/embedded/embedded-cpp/part5-04-hal-design-patterns#3-벤더의-포인터-매크로를-템플릿-인자로-넘깁니다)에 있습니다.

## 정리

- 포트와 핀, 역할, 설정을 타입에 넣으면 코드 안에서 서로 어긋나는 조합이 컴파일 오류가 됩니다.
- 회로와 어긋난 보드 헤더, 부르지 않은 `init()`은 여전히 통과합니다. 컴파일을 통과한 뒤에도 회로도 대조와 보드 확인은 남습니다.
- 핀 목록을 하나로 모으면 클록과 중복 검사가 따라오고, 설정을 포트마다 합칠 수 있습니다. 핀 7개짜리 보드에서는 표와 함수 방식의 절반 아래였습니다. 핀마다 템플릿을 풀어 놓으면 반대로 커집니다.
- 동시에 바뀌어야 하는 핀은 한 포트에 모아 `BSRR` 한 번으로 씁니다.
- 실행 중에 골라야 하는 핀만 값으로 꺼내고, 나머지는 타입으로 둡니다.

## 다음 글

[Part 5-03: Peripheral 추상화](/blog/embedded/embedded-cpp/part5-03-peripheral-abstraction)는 핀 뒤에 있는 UART·SPI·I2C 주변장치를 다룹니다. 핀은 켜는 순간 끝나지만 통신은 시간이 걸리므로, "언제 끝났는가"를 타입과 함수에 담는 방법이 중심입니다.

## 참고 자료

- ST [RM0090 Rev 23](https://www.st.com/resource/en/reference_manual/rm0090-stm32f405415-stm32f407417-stm32f427437-and-stm32f429439-advanced-armbased-32bit-mcus-stmicroelectronics.pdf) — 리셋 상태(8.3.1), `BSRR`(8.3.5, 8.4.7), `LCKR`(8.3.6), Table 36 포트 비트 구성
- ST [RM0351 Rev 11](https://www.st.com/resource/en/reference_manual/rm0351-stm32l47xxx-stm32l48xxx-stm32l49xxx-and-stm32l4axxx-advanced-armbased-32bit-mcus-stmicroelectronics.pdf) — 주변장치 클록(6.2.19), 아날로그 모드의 `IDR`(8.4.12), `MODER` 리셋 값(8.5.1), `ASCR`(8.5.12)
- ST [DS8626 Rev 12](https://www.st.com/resource/en/datasheet/stm32f407vg.pdf) — Table 9 AF 배치, Table 50 출력 속도, [DS10969 Rev 5](https://www.st.com/resource/en/datasheet/stm32l475vg.pdf) — Table 17 AF 배치
- ST [AN4899 Rev 4](https://www.st.com/resource/en/application_note/an4899-stm32-microcontroller-gpio-hardware-settings-and-lowpower-consumption-stmicroelectronics.pdf) — 출력 속도와 EMI
- ST [ES0182 Rev 19](https://www.st.com/resource/en/errata_sheet/es0182-stm32f405407xx-and-stm32f415417xx-device-errata-stmicroelectronics.pdf) — 2.2.13 클록을 켠 뒤의 지연
- 보드: [UM1472 Rev 9](https://www.st.com/resource/en/user_manual/um1472-discovery-kit-with-stm32f407vg-mcu-stmicroelectronics.pdf) 7.5~7.6절, [UM2153 Rev 5](https://www.st.com/resource/en/user_manual/um2153-discovery-kit-for-iot-node-multichannel-communication-with-stm32l4-stmicroelectronics.pdf) 7.14절, LED와 버튼의 극성은 [stm32f4discovery-bsp v2.1.6](https://github.com/STMicroelectronics/stm32f4discovery-bsp/blob/v2.1.6/stm32f4_discovery.c)
- ST HAL v1.8.5: [`stm32f4xx_hal_gpio.c`](https://github.com/STMicroelectronics/stm32f4xx-hal-driver/blob/v1.8.5/Src/stm32f4xx_hal_gpio.c) — `HAL_GPIO_Init()`의 순서와 toggle, [`stm32f4xx_hal_gpio_ex.h`](https://github.com/STMicroelectronics/stm32f4xx-hal-driver/blob/v1.8.5/Inc/stm32f4xx_hal_gpio_ex.h) — `IS_GPIO_AF`
- CMSIS: [`stm32f407xx.h` v2.6.10](https://github.com/STMicroelectronics/cmsis-device-f4/blob/v2.6.10/Include/stm32f407xx.h), [`stm32l475xx.h` v1.7.4](https://github.com/STMicroelectronics/cmsis-device-l4/blob/v1.7.4/Include/stm32l475xx.h) — 포트 주소와 클록 비트
- QEMU v11.2.0: [`stm32l4x5_gpio.c`](https://github.com/qemu/qemu/blob/v11.2.0/hw/gpio/stm32l4x5_gpio.c), [`stm32f405_soc.c`](https://github.com/qemu/qemu/blob/v11.2.0/hw/arm/stm32f405_soc.c) — GPIO 모델이 있는 칩과 없는 칩
- C++20 초안 N4861: [\[temp.param\]](https://timsong-cpp.github.io/cppwp/n4861/temp.param) — 구조체를 템플릿 인자로 쓰는 조건, [\[temp.inst\]](https://timsong-cpp.github.io/cppwp/n4861/temp.inst) — 클래스 템플릿이 인스턴스화되는 때

## 관련 항목

- [Part 5-01: MMIO Register 추상화](/blog/embedded/embedded-cpp/part5-01-register-abstraction) — `reg()` 아래의 레지스터 접근과 `volatile`
- [Part 5-04: HAL 설계 패턴](/blog/embedded/embedded-cpp/part5-04-hal-design-patterns) — 핀 경계를 가상 함수로 만들었을 때의 비용
- [Part 4-05: Type-safe Flags](/blog/embedded/embedded-cpp/part4-05-type-safe-flags) — `Speed`처럼 하나만 고르는 값과 여럿을 켜는 플래그를 다른 타입으로 나누는 방법
- [Modern Recipes 4-03: GPIO 드라이버](/blog/embedded/modern-recipes/part4-03-gpio-driver) — 같은 레지스터를 C 드라이버로 쓰고 값으로 확인하는 방법
- [Modern Recipes 1-03: GPIO 내부 구조](/blog/embedded/modern-recipes/part1-03-gpio-internals) — push-pull, 오픈드레인, 풀업의 회로
