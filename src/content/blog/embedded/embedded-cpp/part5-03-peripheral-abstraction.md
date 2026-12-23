---
title: "Peripheral 추상화 — UART·SPI·I2C를 타입과 완료 계약으로 감싸기"
slug: "embedded/embedded-cpp/part5-03-peripheral-abstraction"
date: 2026-05-02T09:39:00
description: "STM32F407의 UART·SPI·I2C를 C++ 템플릿으로 감싸고, blocking·인터럽트·DMA 송신이 언제 끝났다고 말할 수 있는지 concept과 가짜 레지스터로 확인합니다."
series: "Embedded C++ for Real Systems"
seriesOrder: 39
tags: [cpp, embedded, peripheral, uart, spi, i2c, dma]
type: tech
topics: ["embedded"]
---

## 한 줄 요약

> **"주변장치 wrapper가 지켜야 할 약속은 '언제 끝났는가'입니다."** 레지스터 위치는 타입으로, 실패는 공통 `Error`로, 완료 시점은 모드마다 명시한 함수로 드러냅니다.

## 어떤 문제를 푸는가

UART(Universal Asynchronous Receiver-Transmitter), SPI(Serial Peripheral Interface), I2C(Inter-Integrated Circuit)는 MCU에서 가장 자주 쓰는 통신 주변장치입니다. 벤더 HAL(Hardware Abstraction Layer)은 이를 C 함수로 제공하고, 같은 송신도 동작 방식마다 함수가 다릅니다.

```c
HAL_UART_Transmit(&huart2, data, len, HAL_MAX_DELAY);   /* returns when done   */
HAL_UART_Transmit_IT(&huart2, data, len);              /* returns immediately */
HAL_UART_Transmit_DMA(&huart2, data, len);             /* returns immediately */
```

세 줄은 모양이 같지만 함수가 돌아온 뒤의 상황이 다릅니다. 첫 줄은 전송이 끝난 뒤 돌아오고, 나머지 두 줄은 시작만 하고 돌아옵니다. 뒤의 두 경우에는 주변장치가 마지막 바이트를 가져갈 때까지 `data`가 가리키는 버퍼를 살려 둬야 하고, 클록을 끄려면 그보다 더 기다려야 합니다. 이 차이를 호출하는 쪽이 기억하고 있어야 합니다.

C++로 감싸면 이 약속을 타입과 함수 이름에 담을 수 있습니다. 이 글은 STM32F407을 예로 세 가지를 차례로 만듭니다. UART는 송신만 다루고, 수신 링 버퍼는 [Modern Recipes 4-07](/blog/embedded/modern-recipes/part4-07-uart-driver)에 있습니다.

| 담을 것 | C++에서 쓰는 수단 | 얻는 것 |
|---|---|---|
| 레지스터 블록의 위치 | 템플릿 인자 `Bus` | UART2와 UART3가 다른 타입이 되고, 테스트에서는 RAM으로 바꿔 끼움 |
| 실패의 종류 | 공통 `enum class Error` | UART·SPI·I2C가 같은 방식으로 실패를 알림 |
| 완료 시점 | `write()` / `start()`+`done()` 과 concept | blocking과 비동기를 컴파일 타임에 구분 |

레지스터 비트 위치는 [ST CMSIS `stm32f407xx.h` v2.6.10](https://github.com/STMicroelectronics/cmsis-device-f4/blob/v2.6.10/Include/stm32f407xx.h)의 정의를 따랐습니다. 사용 예라고 밝힌 블록과 마지막 두 파일(`board.cpp`, `peripheral-check.cpp`)을 빼고 이 글의 C++ 코드 블록을 위에서부터 이어 붙이면 `peripheral.hpp` 한 파일이 되고, 마지막 절에서 그 파일을 가짜 레지스터로 시험합니다.

## 레지스터 블록을 타입으로 둡니다

[Part 5-01](/blog/embedded/embedded-cpp/part5-01-register-abstraction)에서는 레지스터마다 타입을 만들어 할 수 있는 일을 제한했습니다. 이 글은 완료 시점에 집중하려고 레지스터 블록을 벤더 헤더와 같은 `volatile` 구조체로 두고, *그 구조체가 어디에 있는지*만 타입으로 만듭니다. 그러면 실제 보드에서는 MMIO(Memory-Mapped I/O) 주소를, 호스트 테스트에서는 평범한 전역 변수를 같은 코드에 넘길 수 있습니다.

아래 블록은 공통 오류 타입, 두 레지스터 블록, 주소를 타입으로 바꾸는 `Mmio`를 정의합니다.

```cpp title="peripheral.hpp"
#pragma once
#include <atomic>
#include <concepts>
#include <cstddef>
#include <cstdint>
#include <span>

// ---- common result -------------------------------------------------------
enum class Error : std::uint8_t {
    None, Busy, Timeout, Nack, ArbitrationLost, BusError, Overrun, BadArgument
};

// ---- register blocks (STM32F407, CMSIS stm32f407xx.h v2.6.10) ------------
struct UsartRegs { volatile std::uint32_t SR, DR, BRR, CR1, CR2, CR3, GTPR; };
struct SpiRegs   { volatile std::uint32_t CR1, CR2, SR, DR, CRCPR, RXCRCR, TXCRCR, I2SCFGR, I2SPR; };
static_assert(offsetof(UsartRegs, CR3) == 0x14);
static_assert(offsetof(SpiRegs, DR) == 0x0C);

// Where the register block lives is a type, so tests can swap in RAM.
template<std::uintptr_t Address, typename Regs>
struct Mmio {
    static Regs& regs() { return *reinterpret_cast<Regs*>(Address); }
};
```

`static_assert` 두 줄은 구조체 필드 순서가 CMSIS의 오프셋(`CR3`는 0x14, SPI `DR`은 0x0C)과 같은지 컴파일할 때 확인합니다. 필드 하나를 빠뜨리면 빌드가 멈춥니다.

이후 모든 클래스는 `Bus::regs()`만 부릅니다. `Bus`가 `Mmio<0x40004400, UsartRegs>`면 USART2 레지스터를, 테스트용 구조체면 RAM을 읽고 씁니다. 이처럼 의존 대상을 템플릿 인자로 넘기는 방식은 [Part 2-08 정적 다형성](/blog/embedded/embedded-cpp/part2-08-static-polymorphism)에서 본 것과 같습니다.

## Blocking UART — TXE와 TC를 구분합니다

가장 단순한 송신은 바이트마다 레지스터 플래그를 확인하며 기다리는 폴링(polling) 방식입니다. 이때 기다리는 플래그가 둘이라는 점이 중요합니다.

- TXE(Transmit Data Register Empty)는 DR(데이터 레지스터)이 비어 다음 바이트를 쓸 수 있다는 뜻입니다. 방금 쓴 바이트는 아직 시프트 레지스터에서 핀으로 나가는 중입니다.
- TC(Transmission Complete)는 마지막 바이트의 정지 비트까지 핀으로 나갔다는 뜻입니다.

우체통에 비유하면 TXE는 "우체통이 비었으니 다음 편지를 넣어도 된다"이고, TC는 "마지막 편지를 실은 트럭까지 우체국을 떠났다"입니다. 받는 쪽이 받았는지는 UART가 알려 주지 않습니다. 송신 직후 UART 클록을 끄거나 RS-485 송신기를 끄려면 TC를 기다려야 합니다.

먼저 비트 상수와 보드레이트 계산을 둡니다.

```cpp
namespace usart {
inline constexpr std::uint32_t SR_ORE = 1u << 3, SR_RXNE = 1u << 5,
                               SR_TC = 1u << 6, SR_TXE = 1u << 7;
inline constexpr std::uint32_t CR1_RE = 1u << 2, CR1_TE = 1u << 3,
                               CR1_TCIE = 1u << 6, CR1_TXEIE = 1u << 7,
                               CR1_UE = 1u << 13;
inline constexpr std::uint32_t CR3_DMAT = 1u << 7;

// OVER8=0: BRR holds USARTDIV in 1/16 units, so BRR = pclk / baud (rounded).
constexpr bool brr_over16(std::uint32_t pclk, std::uint32_t baud, std::uint32_t& out) {
    if (baud == 0 || pclk == 0) return false;
    const std::uint64_t div = (std::uint64_t{pclk} + baud / 2u) / baud;
    if (div < 16 || div > 0xffffu) return false;
    out = static_cast<std::uint32_t>(div);
    return true;
}
}  // namespace usart
```

BRR(Baud Rate Register)은 16배 오버샘플링(`OVER8=0`)일 때 분주비를 1/16 단위로 담습니다. 그래서 `pclk / baud`를 반올림한 값이 그대로 BRR이 됩니다. APB1 클록(PCLK1) 42 MHz에서 115200 baud를 고르면 42 MHz / 115200 = 364.58이므로 반올림해 365(0x16D)를 씁니다. 실제 속도는 42 MHz / 365 = 115068.5 baud로 0.11% 느립니다. 버림한 364를 쓰면 115384.6 baud로 0.16% 빨라지므로 반올림하는 쪽이 오차가 작습니다.

이제 송신 클래스입니다. 기다리는 횟수에 상한(`spins`)을 둬서, 클록을 켜지 않아 플래그가 영영 서지 않을 때도 함수가 돌아오게 합니다.

```cpp
// ---- blocking UART -------------------------------------------------------
template<typename Bus>
class Uart {
    static bool wait(std::uint32_t mask, std::uint32_t spins) {
        while (!(Bus::regs().SR & mask))
            if (spins-- == 0) return false;
        return true;
    }

public:
    static bool init(std::uint32_t pclk, std::uint32_t baud) {
        std::uint32_t brr;
        if (!usart::brr_over16(pclk, baud, brr)) return false;
        auto& r = Bus::regs();
        r.CR1 = 0;  // UE off while changing BRR
        r.BRR = brr;
        r.CR1 = usart::CR1_UE | usart::CR1_TE | usart::CR1_RE;
        return true;
    }

    static Error write(std::span<const std::byte> data, std::uint32_t spins = 100'000) {
        for (std::byte b : data) {
            if (!wait(usart::SR_TXE, spins)) return Error::Timeout;
            Bus::regs().DR = std::to_integer<std::uint32_t>(b);
        }
        // TXE only says DR is free; TC says the last stop bit left the pin.
        if (!data.empty() && !wait(usart::SR_TC, spins)) return Error::Timeout;
        return Error::None;
    }
};
```

`write()`가 `Error::None`을 돌려주면 모든 바이트가 핀으로 나간 뒤입니다. 그래서 호출자는 돌아온 즉시 버퍼를 재사용해도 됩니다. 이 약속이 뒤에서 만들 concept의 기준이 됩니다.

`init()`은 BRR과 송수신 활성화만 다룹니다. RCC 클록 활성화와 핀의 alternate function 설정은 [Part 5-02](/blog/embedded/embedded-cpp/part5-02-gpio-abstraction)의 GPIO 타입과 보드 초기화 코드가 먼저 해 둬야 합니다.

## 인터럽트 송신 — 끝은 TC 인터럽트에서 알립니다

폴링은 바이트를 보내는 동안 CPU를 붙잡습니다. 115200 baud, 8N1(데이터 8비트, 패리티 없음, 정지 비트 1)이면 한 바이트가 10비트이므로 100바이트를 보내는 데 1000 / 115200 = 8.68 ms가 걸립니다. 그동안 다른 일을 하려면 인터럽트(interrupt)로 바꿉니다.

인터럽트 송신의 흐름은 ST HAL([stm32f4xx_hal_uart.c v1.8.5](https://github.com/STMicroelectronics/stm32f4xx-hal-driver/blob/v1.8.5/Src/stm32f4xx_hal_uart.c)의 `UART_Transmit_IT`·`UART_EndTransmit_IT`)과 같습니다. TXE 인터럽트마다 한 바이트를 DR에 쓰고, 마지막 바이트를 쓰면 TXE 인터럽트를 끄고 TC 인터럽트를 켭니다. TC 인터럽트가 오면 그때 송신이 끝났다고 알립니다.

![인터럽트 송신과 DMA 송신에서 TXE, 마지막 바이트 기록, DMA 완료, USART TC가 일어나는 시점](/images/blog/embedded-cpp/diagrams/part5-03-tx-completion.svg)

그림은 세 바이트를 보낼 때의 시간축입니다. 마지막 바이트 `'c'`를 DR에 쓴 시점에 핀에서는 아직 `'b'`가 나가는 중이고, `'c'`는 그 뒤에 나갑니다. 버퍼는 `'c'`를 DR에 쓴 뒤로 다시 읽히지 않으므로 이때부터 덮어써도 됩니다. 하지만 이 구간에 UART 클록을 끄거나 RS-485 송신기를 끄면 마지막 두 바이트가 깨집니다.

아래 클래스는 이 흐름을 그대로 옮깁니다. `start()`는 스레드에서, `on_irq()`는 USART 인터럽트 핸들러에서 부릅니다.

```cpp
// ---- interrupt-driven transmit ------------------------------------------
template<typename Bus>
class IrqUartTx {
    static inline const std::byte* next_ = nullptr;
    static inline std::size_t left_ = 0;
    static inline std::atomic<bool> busy_{false};

public:
    // Thread context. The buffer must stay alive until done() returns true.
    static Error start(std::span<const std::byte> data) {
        if (busy_.load(std::memory_order_acquire)) return Error::Busy;
        if (data.empty()) return Error::None;
        next_ = data.data();
        left_ = data.size();
        busy_.store(true, std::memory_order_relaxed);
        // Keep the compiler from moving next_/left_ stores past the enable.
        std::atomic_signal_fence(std::memory_order_seq_cst);
        Bus::regs().CR1 |= usart::CR1_TXEIE;  // ISR may run from here on
        return Error::None;
    }

    static bool done() { return !busy_.load(std::memory_order_acquire); }

    // Call from the USART interrupt handler.
    static void on_irq() {
        auto& r = Bus::regs();
        const std::uint32_t sr = r.SR, cr1 = r.CR1;
        if ((cr1 & usart::CR1_TXEIE) && (sr & usart::SR_TXE)) {
            r.DR = std::to_integer<std::uint32_t>(*next_++);
            if (--left_ == 0)  // last byte is in DR, not on the wire yet
                r.CR1 = (r.CR1 & ~usart::CR1_TXEIE) | usart::CR1_TCIE;
        } else if ((cr1 & usart::CR1_TCIE) && (sr & usart::SR_TC)) {
            r.CR1 = r.CR1 & ~usart::CR1_TCIE;
            busy_.store(false, std::memory_order_release);  // line is idle
        }
    }
};
```

순서에 의미가 있는 줄이 두 곳 있습니다.

- **`start()`의 순서.** 버퍼 포인터와 길이를 먼저 저장하고, `TXEIE`(TXE 인터럽트 허용 비트)는 마지막에 켭니다. 거꾸로 하면 인터럽트가 곧바로 들어와 아직 설정되지 않은 `next_`를 읽습니다. `next_`와 `left_`는 `volatile`이 아니므로 컴파일러가 이 저장을 레지스터 쓰기 뒤로 옮길 수 있습니다. `atomic_signal_fence`가 그 이동을 막습니다.
- **`busy_`를 내리는 곳.** `busy_`는 TC 인터럽트에서만 `false`가 됩니다. 마지막 바이트를 DR에 쓴 시점(TXE)에 내리면, 호출자가 `done()`을 보고 클록이나 RS-485 송신기를 끄거나 클록을 멈추는 저전력 Stop 모드로 들어가 그림의 빨간 구간에 있는 바이트를 깨뜨릴 수 있습니다. 그래서 `done()`의 뜻을 "버스가 쉬고 있다"로 정했습니다. 버퍼만 놓고 보면 더 일찍 풀어도 되지만, 약속을 하나로 두면 호출자가 헷갈리지 않습니다.

`atomic_signal_fence`는 표준이 시그널 핸들러 기준으로 정의한 함수입니다. GCC와 Clang은 이를 명령 없는 컴파일러 장벽으로 만들므로, 단일 코어에서 같은 코어의 인터럽트와 순서를 맞추는 데 쓸 수 있습니다. `busy_`에 붙인 acquire·release 순서는 [Part 4-03 Lock-free 기초](/blog/embedded/embedded-cpp/part4-03-lock-free-basics)에서 설명했습니다.

이 클래스는 CR1을 읽고 고쳐 쓰는(read-modify-write) 코드를 스레드와 인터럽트 양쪽에 둡니다. 송신 중에는 스레드가 CR1을 건드리지 않으므로 둘이 겹치지 않습니다. 같은 UART의 수신 인터럽트(`RXNEIE`)도 CR1을 고친다면, 그 코드와 함께 CR1 접근을 인터럽트 금지 구간으로 묶어야 합니다.

## DMA 송신 — DMA 완료와 송신 완료는 다른 사건입니다

인터럽트 송신도 바이트마다 CPU가 한 번씩 깨어납니다. 로그처럼 큰 버퍼를 보낼 때는 DMA(Direct Memory Access)가 메모리에서 DR로 바이트를 옮기게 하고 CPU는 시작과 끝만 처리합니다.

STM32F4의 DMA는 stream과 channel을 함께 골라야 요청이 연결됩니다. 이 연결은 칩이 정합니다. RM0090 Rev 23의 Table 43(DMA1 request mapping)에서 USART2_TX는 DMA1 Stream 6 / Channel 4에만 있고, [STM32CubeF4 v1.29.0의 `UART_TwoBoards_ComDMA` 예제](https://github.com/STMicroelectronics/STM32CubeF4/blob/v1.29.0/Projects/STM32F4-Discovery/Examples/UART/UART_TwoBoards_ComDMA/Inc/main.h)도 `DMA1_Stream6`·`DMA_CHANNEL_4`로 정의합니다. 다만 Stream 6은 I2C1_TX·TIM4_UP 같은 다른 요청과 나눠 쓰므로 보드 전체에서 겹치지 않게 배정해야 합니다. 그래서 아래 클래스는 DMA 쪽을 통째로 정책 타입 `Dma`로 받습니다.

```cpp
// ---- DMA transmit: the stream is a policy -------------------------------
// Dma must provide: bool busy(); void start(const void* src, std::size_t n,
// volatile std::uint32_t* dst); the board sets TCIE on DMA complete
// and calls on_tc() from the USART TC interrupt.
template<typename Bus, typename Dma>
class DmaUartTx {
    static inline std::atomic<bool> busy_{false};

public:
    static Error start(std::span<const std::byte> data) {
        if (busy_.load(std::memory_order_acquire) || Dma::busy()) return Error::Busy;
        if (data.empty()) return Error::None;
        busy_.store(true, std::memory_order_relaxed);
        Bus::regs().SR = ~usart::SR_TC;  // TC is rc_w0; clear stale TC first
        Bus::regs().CR3 |= usart::CR3_DMAT;
        Dma::start(data.data(), data.size(), &Bus::regs().DR);
        return Error::None;
    }
    static bool done() { return !busy_.load(std::memory_order_acquire); }
    // DMA "transfer complete" fires before the last byte leaves; wait for TC.
    static void on_tc() { busy_.store(false, std::memory_order_release); }
};
```

`DMAT`(DMA Enable Transmitter)를 켜면 UART가 TXE마다 DMA에 다음 바이트를 요청합니다. DMA의 "전송 완료"는 마지막 바이트를 DR로 *옮겼다*는 뜻이고, 그림의 아래 줄처럼 핀에서는 아직 전송이 이어집니다. RM0090 Rev 23의 USART DMA 송신 절차(§30.3.13)도 USART를 끄거나 Stop 모드에 들어가기 전에 TC=1을 기다리라고 합니다. 그래서 `busy_`는 DMA 완료가 아니라 USART TC에서 내립니다.

`start()`에서 TC를 먼저 지우는 줄도 빠뜨리면 안 됩니다. TC는 리셋 직후와 이전 전송 뒤에 1로 남아 있으므로, 지우지 않으면 낡은 TC가 곧바로 `on_tc()`를 불러 DMA가 아직 도는 중에 `done()`이 참이 됩니다. TC는 SR(상태 레지스터)에서 0을 써야 지워지고 1을 쓰면 그대로인(rc_w0) 비트라, `SR = ~SR_TC`는 TC만 지우고 다른 비트는 건드리지 않습니다. 같은 절차의 6단계가 "SR의 TC 비트에 0을 써서 지운다"이고, ST HAL의 `HAL_UART_Transmit_DMA`도 `DMAT`를 켜기 전에 TC 플래그를 지웁니다.

정리하면 보드 코드가 할 일은 둘입니다. TC 인터럽트(`TCIE`)는 HAL처럼 DMA 완료 인터럽트에서 켜고, USART 인터럽트 핸들러가 TC를 보면 `on_tc()`를 부르게 보드 코드에서 연결합니다.

Cortex-M7처럼 데이터 캐시를 둘 수 있는 코어로 바꾸면, `start()` 전에 버퍼의 캐시 라인을 메모리로 내보내야 DMA가 최신 값을 읽습니다. 그 일은 `Dma` 정책에서 처리합니다.

## 모드를 바꿔 끼우는 concept

세 클래스는 완료를 알리는 방식이 다릅니다. `Uart::write()`는 돌아오면 끝난 것이고, `IrqUartTx`와 `DmaUartTx`는 `start()` 뒤에 `done()`이 참이 될 때까지 기다려야 합니다. 이 둘을 같은 이름 `send()`로 뭉뚱그리면 호출자가 버퍼 수명을 착각합니다.

그래서 concept을 둘로 나눕니다([Part 2-10](/blog/embedded/embedded-cpp/part2-10-concepts)에서 본 `requires` 식을 씁니다). 둘을 잇는 adapter `Blocking`을 두면 비동기 송신기도 blocking 자리에 끼울 수 있습니다.

```cpp
// ---- one shape for every writer ------------------------------------------
template<typename T>
concept ByteWriter = requires(std::span<const std::byte> d) {
    { T::write(d) } -> std::same_as<Error>;
};

template<typename T>
concept AsyncByteWriter = requires(std::span<const std::byte> d) {
    { T::start(d) } -> std::same_as<Error>;
    { T::done() } -> std::same_as<bool>;
};

// Turns any async writer into a ByteWriter by waiting. Never call from an ISR.
template<AsyncByteWriter A>
struct Blocking {
    static Error write(std::span<const std::byte> d, std::uint32_t spins = 1'000'000) {
        if (Error e = A::start(d); e != Error::None) return e;
        while (!A::done())
            if (spins-- == 0) return Error::Timeout;  // still busy: keep buffer alive
        return Error::None;
    }
};
```

`Blocking<A>::write()`가 `Timeout`을 돌려줬다면 전송은 아직 진행 중일 수 있습니다. 이때는 버퍼를 계속 살려 두고, 송신을 취소할지 더 기다릴지를 호출자가 정합니다. 인터럽트 핸들러 안에서 이 함수를 부르면 TC 인터럽트가 들어올 수 없어 끝나지 않으므로, 주석으로 금지해 둡니다.

로그 출력처럼 "끝날 때까지 기다려도 되는" 코드는 `ByteWriter`만 요구하면 됩니다. 아래는 사용 예이며 `peripheral.hpp`에는 넣지 않습니다.

```cpp
template<ByteWriter Out>
struct Logger {
    static Error line(std::span<const std::byte> text) { return Out::write(text); }
};

using Usart2 = Mmio<0x40004400, UsartRegs>;
using LogPolling = Logger<Uart<Usart2>>;                 // OK
using LogIrq     = Logger<Blocking<IrqUartTx<Usart2>>>;  // OK: waits for TC
// using Bad     = Logger<IrqUartTx<Usart2>>;            // error: not a ByteWriter
```

마지막 줄의 주석을 풀면 컴파일 오류가 납니다. 비동기 송신기를 실수로 blocking 자리에 넣는 버그를 타입 검사가 막아 줍니다.

## SPI — Chip Select까지 한 타입으로 묶습니다

SPI는 클록 한 번에 한 비트를 보내면서 동시에 한 비트를 받는 전이중 버스입니다. 그래서 송신 함수가 곧 수신 함수이고, 보낸 바이트 수만큼 받은 바이트가 생깁니다. 상대 칩은 CS(Chip Select) 핀이 low일 때만 응답합니다.

먼저 비트 상수와 클록 극성·위상(SPI 모드 0~3)을 enum으로 둡니다. 모드 값은 CR1의 `CPOL`(bit 1)·`CPHA`(bit 0) 비트 그대로입니다.

```cpp
// ---- SPI master ----------------------------------------------------------
namespace spi {
inline constexpr std::uint32_t CR1_CPHA = 1u << 0, CR1_CPOL = 1u << 1,
                               CR1_MSTR = 1u << 2, CR1_SPE = 1u << 6,
                               CR1_SSI = 1u << 8, CR1_SSM = 1u << 9;
inline constexpr std::uint32_t SR_RXNE = 1u << 0, SR_TXE = 1u << 1,
                               SR_MODF = 1u << 5, SR_OVR = 1u << 6, SR_BSY = 1u << 7;
}  // namespace spi

enum class SpiMode : std::uint32_t {
    Mode0 = 0, Mode1 = spi::CR1_CPHA,
    Mode2 = spi::CR1_CPOL, Mode3 = spi::CR1_CPOL | spi::CR1_CPHA
};
```

마스터는 바이트마다 TXE를 기다려 DR에 쓰고, RXNE(Receive buffer Not Empty)를 기다려 DR을 읽습니다. 다 보낸 뒤에는 BSY(busy) 플래그가 내려갈 때까지 기다린 다음에 CS를 올립니다. UART의 TXE·TC처럼 SPI도 "데이터를 다뤘다"와 "버스가 멈췄다"가 다른 플래그입니다. ST HAL([stm32f4xx_hal_spi.c v1.8.5](https://github.com/STMicroelectronics/stm32f4xx-hal-driver/blob/v1.8.5/Src/stm32f4xx_hal_spi.c)의 `SPI_EndRxTxTransaction`)도 전송을 마칠 때 TXE 다음에 BSY 해제를 기다립니다.

```cpp
template<typename Bus>
class SpiMaster {
    static bool wait_set(std::uint32_t mask, std::uint32_t spins) {
        while (!(Bus::regs().SR & mask))
            if (spins-- == 0) return false;
        return true;
    }

public:
    // br: CR1.BR code 0..7 (0 = fPCLK/2, 7 = fPCLK/256). 8-bit frames.
    static bool init(SpiMode mode, std::uint8_t br) {
        if (br > 7) return false;
        auto& r = Bus::regs();
        r.CR1 = 0;
        r.CR1 = static_cast<std::uint32_t>(mode) | (std::uint32_t{br} << 3) |
                spi::CR1_MSTR | spi::CR1_SSM | spi::CR1_SSI;  // software NSS
        r.CR1 |= spi::CR1_SPE;
        return true;
    }

    static Error exchange(std::span<const std::byte> tx, std::span<std::byte> rx,
                          std::uint32_t spins = 100'000) {
        if (tx.size() != rx.size()) return Error::BadArgument;
        auto& r = Bus::regs();
        for (std::size_t i = 0; i < tx.size(); ++i) {
            if (!wait_set(spi::SR_TXE, spins)) return Error::Timeout;
            r.DR = std::to_integer<std::uint32_t>(tx[i]);
            if (!wait_set(spi::SR_RXNE, spins)) return Error::Timeout;
            rx[i] = static_cast<std::byte>(r.DR);
            const std::uint32_t sr = r.SR;
            if (sr & spi::SR_MODF) return Error::BusError;  // SPI left master mode
            if (sr & spi::SR_OVR) return Error::Overrun;
        }
        for (auto n = spins; r.SR & spi::SR_BSY;)  // bus idle before CS goes high
            if (n-- == 0) return Error::Timeout;
        return Error::None;
    }
};
```

`SSM`(Software Slave Management)과 `SSI`(Internal Slave Select)를 함께 켜는 이유는 NSS(SPI 주변장치에 붙은 하드웨어 CS 핀)를 쓰지 않고 GPIO로 CS를 직접 다루기 때문입니다. 이 둘이 꺼진 채 NSS 핀이 low로 떠 있으면 마스터가 MODF(Mode fault)를 내고 `MSTR`·`SPE`가 지워져 마스터 모드에서 빠집니다. 그래서 `exchange()`는 MODF를 데이터 유실인 OVR(overrun)과 구분해 `BusError`로 돌려줍니다.

기다림 상한 `spins`는 UART와 같이 기다림 하나마다 따로 적용됩니다. 분주 코드 0이 fPCLK/2, 7이 fPCLK/256이라는 대응은 ST HAL의 `SPI_BAUDRATEPRESCALER_2`(0)·`SPI_BAUDRATEPRESCALER_256`(`BR_2|BR_1|BR_0`) 정의와 같습니다.

CS는 [Part 5-02](/blog/embedded/embedded-cpp/part5-02-gpio-abstraction)의 `Gpio<Port, Pin>`을 그대로 받습니다. 어떤 경로로 함수를 빠져나가도 CS를 올리도록 소멸자에 맡깁니다.

```cpp
// Cs is a Gpio<Port, Pin> from Part 5-02 (set/clear).
template<typename Spi, typename Cs>
struct SpiDevice {
    static Error transfer(std::span<const std::byte> tx, std::span<std::byte> rx) {
        Cs::clear();  // active low
        struct Release { ~Release() { Cs::set(); } } release;
        return Spi::exchange(tx, rx);
    }
};
```

사용 예로, 보드 헤더에서는 SPI1과 PA4를 묶은 타입 하나를 정의합니다(`Gpio`는 Part 5-02에 있으므로 `peripheral.hpp`에는 넣지 않습니다).

```cpp
using Accel = SpiDevice<SpiMaster<Mmio<0x40013000, SpiRegs>>, Gpio<0x40020000, 4>>;
```

애플리케이션은 `Accel::transfer()`만 부르므로 CS 핀이 바뀌어도 이 한 줄만 고치면 됩니다.

## I2C — 버스를 잃었으면 STOP도 보내지 않습니다

I2C는 두 선(SDA 데이터, SCL 클록)을 여러 장치가 공유하는 버스입니다. 장치마다 주소가 있고, 컨트롤러(마스터)가 주소로 타깃(target, 슬레이브)을 골라 START 조건으로 전송을 시작하고 STOP 조건으로 버스를 놓습니다. STOP 없이 START를 다시 거는 것을 repeated START라고 하며, 버스를 놓지 않은 채 다른 타깃을 부르거나 방향을 바꿀 때 씁니다. 실패가 일어났을 때 무엇을 해야 하는지가 실패 종류마다 달라서, wrapper가 실패를 구분해 알려야 합니다.

[NXP UM10204 I2C-bus 규격 Rev. 7.0](https://www.nxp.com/docs/en/user-guide/UM10204.pdf)이 정한 두 경우를 봅니다.

- **NACK(Not Acknowledge).** §3.1.6에 따르면 NACK를 받은 컨트롤러는 STOP으로 전송을 끊거나, repeated START로 새 전송을 시작합니다. 어느 쪽이든 버스는 아직 이 컨트롤러 것이므로 정리할 책임도 이쪽에 있습니다.
- **중재(arbitration) 패배.** 두 컨트롤러가 동시에 시작하면 §3.1.8의 중재가 한쪽을 고릅니다. 진 컨트롤러는 그 바이트가 끝날 때까지만 클록을 낼 수 있고, 버스가 빈 뒤 전송을 처음부터 다시 해야 합니다. 이 컨트롤러가 타깃 기능도 갖고 있고 주소 단계에서 졌다면, 이긴 쪽이 자신을 부르는 중일 수 있으므로 즉시 타깃 모드로 바꿔야 합니다. 같은 절은 한 컨트롤러가 STOP을 보내는 동안 다른 컨트롤러가 데이터 비트를 보내는 상황을 정의되지 않은 조건으로 적습니다. 그래서 이 wrapper는 중재에서 지면 STOP을 보내지 않습니다.

레지스터 순서는 칩마다 크게 다르므로(STM32F4 I2C의 이벤트 순서는 [Modern Recipes 4-09](/blog/embedded/modern-recipes/part4-09-i2c-driver)에서 다룹니다) 하위 포트를 concept `I2cPort`로 정하고, 그 위에 한 트랜잭션의 흐름만 템플릿으로 씁니다.

```cpp
// ---- I2C: one transaction, generic over a low-level port -----------------
template<typename T>
concept I2cPort = requires(std::uint8_t a, bool rd, std::byte b, bool ack) {
    { T::start() } -> std::same_as<Error>;      // START or repeated START
    { T::address(a, rd) } -> std::same_as<Error>;
    { T::write(b) } -> std::same_as<Error>;
    { T::read(ack) } -> std::same_as<std::byte>;
    { T::owns_bus() } -> std::same_as<bool>;
    { T::stop() } -> std::same_as<void>;
};

template<I2cPort P>
struct I2cMaster {
    static Error write_read(std::uint8_t addr, std::span<const std::byte> tx,
                            std::span<std::byte> rx) {
        if (Error e = P::start(); e != Error::None) return e;
        // STOP only if we still own the bus; after lost arbitration we don't.
        struct StopIfOwned { ~StopIfOwned() { if (P::owns_bus()) P::stop(); } } guard;
        if (Error e = P::address(addr, false); e != Error::None) return e;
        for (std::byte b : tx)
            if (Error e = P::write(b); e != Error::None) return e;
        if (rx.empty()) return Error::None;
        if (Error e = P::start(); e != Error::None) return e;  // repeated START
        if (Error e = P::address(addr, true); e != Error::None) return e;
        for (std::size_t i = 0; i < rx.size(); ++i)
            rx[i] = P::read(i + 1 < rx.size());  // NACK the last byte
        return Error::None;
    }
};

template<typename T>
concept I2cBus = requires(std::uint8_t a, std::span<const std::byte> tx, std::span<std::byte> rx) {
    { T::write_read(a, tx, rx) } -> std::same_as<Error>;
};
```

`write_read()`는 센서 레지스터를 읽을 때 흔히 쓰는 "레지스터 번호를 쓰고, repeated START 뒤 값을 읽는" 순서를 구현합니다. 마지막으로 읽는 바이트에 NACK를 보내 상대에게 그만 보내라고 알립니다. 실패하면 `guard`가 버스를 소유한 경우에만 STOP을 보냅니다. 중재에서 진 포트는 `owns_bus()`가 거짓이므로 STOP 없이 `ArbitrationLost`만 돌려줍니다. 다시 시도할지는 호출자가 정합니다.

이 `I2cBus`는 타입의 static 함수를 요구합니다. 상태를 가진 객체나 가상 함수 인터페이스도 끼우려면 객체를 받는 concept이 필요하며, [Part 5-04](/blog/embedded/embedded-cpp/part5-04-hal-design-patterns)가 그렇게 바꿉니다. 여기서 만든 `I2cMaster<P>`도 객체로 만들어 넘기면 그 concept을 만족합니다.

## 실제 주소에 묶기

지금까지의 템플릿은 주소를 모릅니다. 보드 파일 하나에서 실제 주소를 정하면 됩니다. 주소는 CMSIS의 `USART2_BASE`(APB1 + 0x4400)와 `SPI1_BASE`(APB2 + 0x3000)입니다.

```cpp title="board.cpp"
// Cross-compile check: the same templates bound to STM32F407 addresses.
#include "peripheral.hpp"

using Usart2 = Mmio<0x40004400, UsartRegs>;  // USART2_BASE
using Spi1   = Mmio<0x40013000, SpiRegs>;    // SPI1_BASE
using Log    = Uart<Usart2>;
using LogTx  = IrqUartTx<Usart2>;
using Flash  = SpiMaster<Spi1>;

extern "C" void USART2_IRQHandler() { LogTx::on_irq(); }

Error log_hello() {
    static const std::byte hello[] = {std::byte{'h'}, std::byte{'i'}, std::byte{'\n'}};
    return Log::write(hello);
}

bool spi_setup() { return Flash::init(SpiMode::Mode0, 2); }
```

`USART2_IRQHandler`는 startup 코드의 벡터 테이블이 부르는 이름이라 `extern "C"`로 C++ 이름 변환을 막습니다. NVIC에서 USART2 인터럽트를 허용하는 코드는 보드 초기화 쪽에 둡니다.

## 자주 보는 함정

### 1. TXE나 DMA 완료에서 "끝났다"고 판단합니다

둘 다 마지막 바이트가 DR에 들어간 시점이라 핀에서는 아직 전송 중입니다. 이때 클록을 끄거나 RS-485 방향 핀을 수신으로 돌리면 마지막 1~2바이트가 깨집니다. 클록·전원·방향 전환은 USART TC 뒤에 합니다.

### 2. 비동기 송신에 지역 버퍼를 넘깁니다

`start()`가 돌아온 뒤 함수가 끝나 스택 버퍼가 사라지면 인터럽트가 엉뚱한 메모리를 보냅니다. 비동기 송신에는 `static` 버퍼나 `done()`까지 살아 있는 객체를 넘깁니다.

### 3. 플래그를 무한정 기다립니다

RCC 클록을 켜지 않았거나 핀 설정이 틀리면 TXE·RXNE가 서지 않습니다. 기다림마다 상한을 두고 `Timeout`을 돌려줘야 원인을 찾을 수 있습니다.

### 4. 여러 태스크가 같은 주변장치를 씁니다

이 글의 클래스는 동시 호출을 직렬화하지 않습니다. `IrqUartTx::start()`의 `Busy` 검사는 *한 호출자*가 이중 시작하는 실수를 잡을 뿐이고, 두 태스크가 동시에 검사를 통과하는 경쟁은 막지 못합니다. RTOS에서는 mutex로 감싸거나 송신 전담 태스크 하나에 큐로 요청을 모읍니다.

## 작은 예제 — 가짜 레지스터로 확인

보드 없이 확인할 수 있는 것은 상태 전이와 오류 경로입니다. 아래 테스트는 레지스터 구조체를 RAM에 두고 플래그를 직접 세우며, 인터럽트 핸들러는 손으로 부릅니다. 앞 절의 코드 블록을 이어 붙인 `peripheral.hpp`를 그대로 include합니다.

```cpp title="peripheral-check.cpp"
#include "peripheral.hpp"

#include <array>
#include <cassert>
#include <vector>

// RAM stands in for the register block.
struct FakeUsart { static inline UsartRegs r{}; static UsartRegs& regs() { return r; } };
struct FakeSpi   { static inline SpiRegs r{};   static SpiRegs& regs() { return r; } };

struct FakePin {
    static inline bool high = true;
    static inline int edges = 0;
    static void set() { high = true; ++edges; }
    static void clear() { high = false; ++edges; }
};

struct FakeDma {
    static inline bool running = false;
    static inline std::size_t n = 0;
    static bool busy() { return running; }
    static void start(const void*, std::size_t len, volatile std::uint32_t*) { running = true; n = len; }
};

// I2C port whose bus behaviour each test sets.
struct FakeI2c {
    static inline bool owned = false, nack_addr = false, lose = false;
    static inline int stops = 0, starts = 0;
    static inline std::vector<std::byte> sent;
    static void reset() { owned = nack_addr = lose = false; stops = starts = 0; sent.clear(); }
    static Error start() { owned = true; ++starts; return Error::None; }
    static Error address(std::uint8_t, bool) {
        if (lose) { owned = false; return Error::ArbitrationLost; }
        return nack_addr ? Error::Nack : Error::None;
    }
    static Error write(std::byte b) { sent.push_back(b); return Error::None; }
    static std::byte read(bool) { return std::byte{0x5a}; }
    static bool owns_bus() { return owned; }
    static void stop() { assert(owned); owned = false; ++stops; }
};

using U = Uart<FakeUsart>;
using Tx = IrqUartTx<FakeUsart>;
using DTx = DmaUartTx<FakeUsart, FakeDma>;
using I2c = I2cMaster<FakeI2c>;
static_assert(ByteWriter<U>);
static_assert(ByteWriter<Blocking<Tx>>);
static_assert(AsyncByteWriter<DTx>);
static_assert(!ByteWriter<Tx>);  // async alone is not a blocking writer
static_assert(I2cBus<I2c>);

int main() {
    // BRR for 42 MHz / 115200 rounds to 365 (0x16D).
    std::uint32_t brr = 0;
    assert(usart::brr_over16(42'000'000, 115'200, brr) && brr == 365);
    assert(!usart::brr_over16(42'000'000, 0, brr));
    assert(U::init(42'000'000, 115'200) && FakeUsart::r.BRR == 365);

    // Blocking write: timeout when TXE never sets, success when it does.
    const std::array<std::byte, 3> msg{std::byte{'a'}, std::byte{'b'}, std::byte{'c'}};
    FakeUsart::r.SR = 0;
    assert(U::write(msg, 10) == Error::Timeout);
    FakeUsart::r.SR = usart::SR_TXE | usart::SR_TC;
    assert(U::write(msg) == Error::None && FakeUsart::r.DR == 'c');

    // Interrupt TX: TXE irq per byte, then TC irq marks the line idle.
    FakeUsart::r.CR1 = usart::CR1_UE | usart::CR1_TE;
    FakeUsart::r.SR = usart::SR_TXE;
    assert(Tx::start(msg) == Error::None && !Tx::done());
    assert(Tx::start(msg) == Error::Busy);
    for (char c : {'a', 'b', 'c'}) { Tx::on_irq(); assert(FakeUsart::r.DR == std::uint32_t(c)); }
    assert(!(FakeUsart::r.CR1 & usart::CR1_TXEIE) && (FakeUsart::r.CR1 & usart::CR1_TCIE));
    Tx::on_irq();                       // TC not set yet: still busy
    assert(!Tx::done());
    FakeUsart::r.SR |= usart::SR_TC;
    Tx::on_irq();
    assert(Tx::done() && !(FakeUsart::r.CR1 & usart::CR1_TCIE));

    // Blocking adapter over the async writer: times out if no irq ever runs.
    assert(Blocking<Tx>::write(msg, 5) == Error::Timeout && !Tx::done());

    // DMA TX: busy until USART TC, not until DMA completes.
    assert(DTx::start(msg) == Error::None && FakeDma::n == 3);
    assert(DTx::start(msg) == Error::Busy);
    FakeDma::running = false;           // DMA transfer complete
    assert(!DTx::done());
    assert(!(FakeUsart::r.SR & usart::SR_TC));  // stale TC cleared by start()
    DTx::on_tc();
    assert(DTx::done() && (FakeUsart::r.CR3 & usart::CR3_DMAT));

    // SPI: mode bits, size check, OVR reported, CS released on every path.
    using Dev = SpiDevice<SpiMaster<FakeSpi>, FakePin>;
    assert(SpiMaster<FakeSpi>::init(SpiMode::Mode3, 2));
    assert((FakeSpi::r.CR1 & 0x3u) == 0x3u && ((FakeSpi::r.CR1 >> 3) & 7u) == 2u);
    assert(!SpiMaster<FakeSpi>::init(SpiMode::Mode0, 8));
    std::array<std::byte, 2> rx{};
    FakeSpi::r.SR = spi::SR_TXE | spi::SR_RXNE;
    assert(Dev::transfer(msg, rx) == Error::BadArgument && FakePin::high);
    assert(Dev::transfer(std::span(msg).first(2), rx) == Error::None && FakePin::high);
    FakeSpi::r.SR |= spi::SR_OVR;
    assert(Dev::transfer(std::span(msg).first(2), rx) == Error::Overrun && FakePin::high);
    FakeSpi::r.SR = spi::SR_TXE | spi::SR_RXNE | spi::SR_MODF;
    assert(Dev::transfer(std::span(msg).first(2), rx) == Error::BusError && FakePin::high);
    FakeSpi::r.SR = spi::SR_TXE | spi::SR_RXNE | spi::SR_BSY;
    assert(Dev::transfer(std::span(msg).first(2), rx) == Error::Timeout && FakePin::high);

    // I2C: STOP after success and NACK; no STOP after lost arbitration.
    std::array<std::byte, 2> in{};
    FakeI2c::reset();
    assert(I2c::write_read(0x48, std::span(msg).first(1), in) == Error::None);
    assert(FakeI2c::starts == 2 && FakeI2c::stops == 1 && in[1] == std::byte{0x5a});
    FakeI2c::reset(); FakeI2c::nack_addr = true;
    assert(I2c::write_read(0x48, msg, in) == Error::Nack && FakeI2c::stops == 1);
    FakeI2c::reset(); FakeI2c::lose = true;
    assert(I2c::write_read(0x48, msg, in) == Error::ArbitrationLost && FakeI2c::stops == 0);
}
```

맥(arm64 macOS)에서 Apple clang 21.0.0과 Homebrew GCC 16.2.0으로 각각 아래처럼 빌드해 실행했고, 둘 다 assert 실패나 sanitizer 보고 없이 종료 코드 0으로 끝났습니다.

```bash
clang++ -std=c++20 -Wall -Wextra -pedantic-errors \
  -fsanitize=address,undefined -fno-sanitize-recover=all \
  peripheral-check.cpp -o peripheral-check && ./peripheral-check
```

`board.cpp`는 Arm GNU Toolchain 14.2.Rel1(GCC 14.2.1)로 Cortex-M4용 오브젝트까지 경고 없이 컴파일했습니다. 디스어셈블한 `IrqUartTx::on_irq()`에서 `busy_`의 release 저장은 `dmb ish` 뒤의 `strb`로 나왔습니다.

```bash
arm-none-eabi-g++ -std=c++20 -mcpu=cortex-m4 -mthumb -Os -Wall -Wextra -Werror \
  -fno-exceptions -fno-rtti -c board.cpp -o board.o
```

이 확인은 코드가 컴파일되고 상태 전이가 의도대로 움직인다는 뜻입니다. 실제 STM32F407 보드에서 파형을 보거나 인터럽트 지연을 잰 결과는 아닙니다.

## 정리

- 레지스터 블록의 위치를 템플릿 인자로 두면 같은 코드가 실제 주소와 테스트용 RAM 양쪽에서 돕니다.
- UART 송신 완료는 TXE가 아니라 TC입니다. 버퍼는 마지막 바이트를 DR에 넣은 뒤 풀려도, 클록·전원은 TC 뒤에 내립니다. DMA 송신은 시작 전에 낡은 TC를 지워야 합니다.
- `ByteWriter`(돌아오면 끝)와 `AsyncByteWriter`(`start`+`done`)를 나누면 버퍼 수명을 착각하는 조합을 컴파일러가 거부합니다.
- SPI는 BSY가 내려간 뒤 CS를 올리고, CS 복원은 소멸자에 맡깁니다.
- I2C wrapper는 NACK와 중재 패배를 구분해야 합니다. 버스를 소유할 때만 STOP을 보냅니다.

## 다음 글

[Part 5-04: HAL 설계 패턴](/blog/embedded/embedded-cpp/part5-04-hal-design-patterns)에서는 이 글의 주변장치 타입들을 보드별로 묶어, 벤더 HAL과 애플리케이션 사이에 어떤 경계를 둘지 static·dynamic·hybrid 방식으로 비교합니다.

## 관련 항목

- [Part 5-01: Register 추상화](/blog/embedded/embedded-cpp/part5-01-register-abstraction) — 레지스터마다 할 수 있는 일을 타입으로 나누고, 남는 실수를 가려내는 방법
- [Part 5-02: GPIO 추상화](/blog/embedded/embedded-cpp/part5-02-gpio-abstraction) — 이 글의 CS로 쓴 `Gpio<Port, Pin>`
- [Part 2-10: Concepts](/blog/embedded/embedded-cpp/part2-10-concepts) — `requires` 식과 concept 문법
- [Modern Recipes 4-07: UART 드라이버](/blog/embedded/modern-recipes/part4-07-uart-driver) — 폴링·인터럽트·DMA를 C로 구현하고 측정한 글
- [Modern Recipes 4-09: I2C 드라이버](/blog/embedded/modern-recipes/part4-09-i2c-driver) — STM32F4 I2C 레지스터 시퀀스와 bus recovery
