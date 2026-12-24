---
title: "MMIO Register 추상화 — 타입 안전한 비트 필드 접근"
slug: "embedded/embedded-cpp/part5-01-register-abstraction"
date: 2026-05-02T09:37:00
description: "플래그 하나를 지우려던 |=가 다른 인터럽트까지 지우는 버그를 QEMU로 재현하고, 레지스터별 C++ 타입으로 이런 실수를 컴파일 오류로 바꿉니다. 막지 못하는 실수와 Cortex-M4 비용도 확인합니다."
series: "Embedded C++ for Real Systems"
seriesOrder: 37
tags: [cpp, embedded, register, mmio, volatile, type-safe, hardware]
type: tech
topics: ["embedded"]
---

## 한 줄 요약

> **"레지스터마다 할 수 있는 일을 타입에 적으면, 잘못된 곳에 쓰는 실수는 컴파일 오류가 됩니다. 잘못된 때에 쓰는 실수와 매뉴얼을 잘못 옮긴 실수는 그대로 남습니다."** Cortex-M4용으로 함수 네 개를 비교하니 `-Os`에서는 벤더 헤더를 쓴 코드와 명령이 같았고, GCC의 `-O0`에서는 실행하는 명령이 4~12배로 늘었습니다.

## 어떤 문제를 푸는가

B-L475E-IOT01A 보드에는 STM32L475와 버튼, 가속도와 각속도를 재는 센서 LSM6DSL이 있습니다. 이런 센서를 IMU(Inertial Measurement Unit)라고 하며, 코드와 출력에서는 `imu`로 적습니다. 버튼은 PC13에, 센서의 인터럽트 신호는 PD11에 연결되어 있습니다. 이 칩은 핀 번호가 10~15인 외부 인터럽트를 함수 하나로 처리하므로, 핸들러가 어느 신호인지 `EXTI->PR1`에서 확인하고 처리한 플래그를 지워야 합니다. EXTI(Extended Interrupts and Events Controller)는 핀의 변화를 인터럽트로 바꾸는 장치이고, `PR1`은 아직 처리하지 않은 인터럽트를 비트로 모아 둔 레지스터입니다.

다음은 ST의 헤더로 쓴 핸들러입니다. 비트 하나를 켤 때 쓰던 `|=`를 그대로 썼습니다.

```cpp title="handler_or.cpp"
#include "board.hpp"
#include "stm32l475xx.h"

extern "C" void EXTI15_10_IRQHandler() {
    if (EXTI->PR1 & EXTI_PR1_PIF13) {
        EXTI->PR1 |= EXTI_PR1_PIF13;  // clear the button flag
        button_events = button_events + 1;
    }
    if (EXTI->PR1 & EXTI_PR1_PIF11) {
        EXTI->PR1 |= EXTI_PR1_PIF11;  // clear the IMU flag
        imu_events = imu_events + 1;
    }
}
```

GCC 14.2.1의 `-Wall -Wextra`에서 경고가 없습니다. 버튼과 센서를 하나씩 시험하면 잘 동작합니다. 두 신호가 겹칠 때를 보려고 QEMU에서 이 핸들러를 돌렸습니다. 소프트웨어로 인터럽트를 만드는 `SWIER1` 레지스터로 13번과 11번을 따로 100번씩, 이어서 동시에 100번 일으킵니다.

```text
one at a time, 100 each
  button 100
  imu    100
both at once, 100 times
  button 100
  imu    0
```

동시에 온 센서 인터럽트 100개가 모두 사라졌습니다. 원인은 `PR1`을 지우는 방법에 있습니다. STM32L475의 레퍼런스 매뉴얼 RM0351은 이 비트를 `rc_w1`로 표시합니다. 읽을 수 있고, **1을 쓰면 지워지며** 0을 쓰면 아무 일도 없다는 뜻입니다. 이런 비트를 흔히 W1C(Write-1-to-Clear)라고 부릅니다. `|=`는 레지스터를 읽고, 비트를 더하고, 다시 쓰는 RMW(Read-Modify-Write)입니다. 읽은 값에 센서의 1이 들어 있으면 그 1도 함께 써서 지웁니다.

![버튼 13번과 센서 11번 플래그가 모두 1일 때, PR1 |= PIF13은 0x2800을 써서 둘 다 지우고, PR1::clear(PIF13)은 0x2000만 써서 11번 플래그를 남기는 비교 그림](/images/blog/embedded-cpp/diagrams/part5-01-w1c-clear.svg)

그림의 윗줄이 위 핸들러이고, 아랫줄은 이 글에서 만들 함수입니다. 문서를 읽은 사람은 `|=` 대신 `=`를 씁니다. ST HAL의 `__HAL_GPIO_EXTI_CLEAR_IT()`도 `EXTI->PR1 = …`입니다. 문제는 컴파일러가 둘을 구별하지 못한다는 점입니다. 헤더에서 `PR1`은 평범한 `volatile uint32_t`이고, 같은 구조체의 `IMR1`도 그렇습니다. `IMR1`(Interrupt Mask Register 1)은 어느 핀의 인터럽트를 받을지 정하는 설정이라, 다른 비트를 그대로 두고 하나만 켜는 `|=`가 맞습니다.

센서 쪽 피해는 이벤트 하나로 끝나지 않을 수도 있습니다. LSM6DSL의 data-ready 신호는 기본 설정에서 데이터를 읽을 때까지 high로 남습니다. 인터럽트를 놓쳐 데이터를 읽지 않으면 신호가 내려가지 않고, 상승 에지를 기다리는 EXTI에는 다음 인터럽트도 오지 않습니다.

그래서 이 글의 질문은 이것입니다. **컴파일은 되는데 하드웨어가 잘못 동작하는 레지스터 실수 가운데, 무엇을 컴파일러가 막게 할 수 있고 무엇은 남는가.** 타입을 네 단계로 만들며 답을 찾습니다. 결과부터 보려면 [무엇을 막고 무엇을 못 막는가](#무엇을-막고-무엇을-못-막는가)로 건너가도 됩니다.

실행 결과는 모두 QEMU에서 얻었고 보드에서는 돌리지 않았습니다. `PR1`에 1을 쓰면 지워지는 동작은 RM0351에 정의되어 있고 QEMU도 똑같이 구현하므로 보드에도 해당합니다. 컴파일 오류와 코드 크기도 보드와 상관없습니다. 반대로 클록, 전송 속도, 걸리는 시간은 QEMU로 확인할 수 없습니다.

시리즈의 다른 글이 자주 쓰는 STM32F407 대신 이 보드를 고른 것도 QEMU 때문입니다. QEMU 11.2.0의 F4 모델은 `SWIER`에 쓴 값을 저장만 하고 인터럽트를 일으키지 않습니다. 같은 타입을 F407에 쓰려면 이름과 위치를 바꿉니다. `PR1`은 `PR`, `USART_ISR`과 `TDR`은 `SR`과 `DR`입니다.

템플릿 문법은 [Part 2-06](/blog/embedded/embedded-cpp/part2-06-templates-basics)을, `volatile`과 CMSIS 구조체는 [Modern Recipes 4-02](/blog/embedded/modern-recipes/part4-02-mmio-access)를 읽었다고 가정합니다. 코드는 C++17로 썼고 C++20에서도 결과가 같습니다. 전체 파일과 명령은 [따라 하기](#따라-하기)에 있습니다.

## 레지스터마다 할 수 있는 일이 다릅니다

타입을 만들기 전에 무엇을 구별할지 정합니다. RM0351 1.2절은 비트의 접근 방식을 약어로 정의합니다. 이 글에 나오는 것만 옮기면 다음과 같습니다.

| 매뉴얼 표기 | 예 | `\|=`를 쓰면 | 타입에 둘 함수 |
| --- | --- | --- | --- |
| `rw` 읽고 쓰기 | `EXTI_IMR1`, `USART_CR1` | 의도대로 동작 | `read`, `write`, `modify` |
| `r` 읽기만 | `USART_ISR` | 쓸 수 없는 곳에 씀 | `read` |
| `w` 쓰기만 | `GPIOx_BSRR` | 늘 0인 값을 쓸데없이 읽음 | `write` |
| `rc_w1` 1을 쓰면 지움 | `EXTI_PR1` | 다른 플래그까지 지움 | `read`, `clear` |

`USART_ISR`은 인터럽트 서비스 루틴이 아니라 UART의 상태를 모은 레지스터(Interrupt and Status Register)입니다. `GPIOx_BSRR`은 1을 쓴 자리의 핀만 켜거나 끄는 레지스터입니다.

`USART_ICR`은 매뉴얼에 `rc_w1`로 적혀 있지만 플래그를 직접 담지 않습니다. 여기에 1을 쓰면 `ISR`의 플래그가 지워집니다. 읽을 이유가 없으므로 이 글에서는 쓰기 전용으로 둡니다.

ST의 헤더는 이 차이를 담지 않습니다. `stm32l475xx.h`에서 `USART_ISR`과 `EXTI_PR1`은 모두 읽고 쓸 수 있는 `__IO uint32_t`입니다. CMSIS에 읽기 전용을 뜻하는 `__I`가 있지만, 이 헤더의 두 레지스터에는 쓰이지 않았습니다. 그러니 매뉴얼의 표기를 코드로 옮기는 일은 직접 해야 합니다.

## 1단계: 필드에 소속 레지스터를 적습니다

레지스터 안에서 뜻이 하나인 비트 묶음이 비트 필드(bit field)입니다. 벤더 헤더에서 `EXTI_PR1_PIF13`과 `USART_CR1_MME`는 둘 다 정수 `0x2000`입니다. 서로 바꿔 써도 컴파일러가 알 길이 없습니다.

필드 타입에는 소속 레지스터, 시작 비트, 폭, 값의 타입을 넣습니다. C++의 비트 필드 문법(`: 2`)은 쓰지 않습니다. 접근 폭이 컴파일러에 따라 달라지기 때문입니다([Modern Recipes 4-02의 MMIO 측정](/blog/embedded/modern-recipes/part4-02-mmio-access#access-width와-bit-field)). 이제부터 `(excerpt)`가 붙은 블록은 필요한 부분만 옮긴 것이고, 전체는 [따라 하기](#따라-하기)의 같은 이름 파일에 있습니다.

```cpp
// reg.hpp (excerpt)
template<class Field>
struct Bits { std::uint32_t value; };

template<class Reg, unsigned Pos, unsigned Width = 1, class T = bool>
struct Field {
    static_assert(Width >= 1 && Width <= 32 && Pos <= 32 - Width,
                  "field does not fit in a 32-bit register");
    using reg = Reg;
    static constexpr std::uint32_t mask = (~std::uint32_t{0} >> (32 - Width)) << Pos;

    constexpr Bits<Field> operator()(T value) const {
        return {(static_cast<std::uint32_t>(value) << Pos) & mask};
    }
    // ...
};
```

`Field<CR1, 9, 2, Parity>`는 `CR1`의 9번부터 두 비트이고 값은 `Parity`라는 뜻입니다. 필드에 값을 넣어 부르면 제자리로 옮긴 `Bits<Field>`가 나옵니다. 마스크는 타입에 있으므로 실행 중에 들고 다니는 것은 정수 하나입니다.

맨 앞의 `static_assert`는 필드가 레지스터 안에 있는지 봅니다. 컴파일러의 시프트 오류에 맡기면 부족합니다. 40번 비트에서 시작하는 필드는 GCC가 오류로 막지만 `-fpermissive`를 켜면 경고로 낮아집니다. 31번 비트부터 폭 2인 필드는 시프트 양이 31이라 언어 규칙에 맞고, 이 검사를 빼면 GCC와 Clang 모두 위쪽 비트가 사라진 마스크를 만들며 통과합니다.

소속 검사는 함수 하나에 모읍니다. 레지스터를 읽고 쓰는 모든 함수가 이것을 거칩니다.

```cpp
// reg.hpp (excerpt)
// Every field must belong to Reg, and no field may appear twice.
template<class Reg, class... F>
constexpr std::uint32_t mask_of() {
    static_assert((std::is_same_v<typename F::reg, Reg> && ...),
                  "this field belongs to another register");
    static_assert((std::uint64_t{0} + ... + F::mask) == (std::uint32_t{0} | ... | F::mask),
                  "two arguments set the same bits");
    return (std::uint32_t{0} | ... | F::mask);
}
```

첫 `static_assert`는 모든 필드의 소속이 `Reg`인지 봅니다. 둘째는 같은 비트를 두 번 적었는지 봅니다. 겹치는 비트가 없으면 마스크의 합과 OR가 같고, 겹치면 합이 더 커집니다. `...`은 넘겨받은 필드 전부에 같은 식을 적용하는 C++17의 fold expression입니다. `PIF13`과 `PIF11`을 함께 넘기면 합도 OR도 `0x2800`입니다. `PIF13`을 두 번 넘기면 OR는 `0x2000`인데 합은 `0x4000`이 되어 컴파일이 멈춥니다. `typename F::reg`는 앞의 `Field`가 `using reg`로 적어 둔 소속 레지스터입니다.

## 2단계: 할 수 있는 일만 함수로 둡니다

이제 앞의 표를 타입으로 옮깁니다. 접근 방식마다 클래스를 하나씩 두고, 허용한 함수만 넣습니다.

```cpp
// reg.hpp (excerpt)
template<class Reg, std::uintptr_t Base, unsigned Offset>
struct ReadWrite : ReadOnly<Reg, Base, Offset>, WriteOnly<Reg, Base, Offset> {
    template<class... F>
    static void modify(Bits<F>... bits) {  // one load, one store
        constexpr std::uint32_t mask = mask_of<Reg, F...>();
        store(Base, Offset, (load(Base, Offset) & ~mask) | (bits.value | ...));
    }
};

template<class Reg, std::uintptr_t Base, unsigned Offset>
struct WriteOneToClear : ReadOnly<Reg, Base, Offset> {
    template<class... F>
    static void clear(F...) { store(Base, Offset, mask_of<Reg, F...>()); }
};
```

`modify()`는 여러 필드를 받아도 한 번 읽고 한 번 씁니다. 필드마다 따로 부르면 느릴 뿐 아니라, 장치가 일부만 바뀐 중간 설정을 보게 됩니다. `clear()`는 레지스터를 읽지 않고 지울 비트만 씁니다. `WriteOneToClear`에는 `modify()`도 `write()`도 없습니다. `ReadOnly`와 `WriteOnly`도 같은 모양이고 `read()`와 `write()`만 하나씩 있습니다.

`PR1`과 `IMR1`은 이 클래스에 주소와 필드를 채운 것입니다. `PR1`이 자기 이름을 부모의 첫 인자로 넘기는 것은, 부모의 `clear()`가 넘어온 필드의 소속을 `PR1`과 비교해야 하기 때문입니다. 레지스터를 복사해 새로 만들면서 이 이름을 고치지 않으면 엉뚱한 레지스터의 필드를 받아들이므로 주의합니다. 이런 모양을 CRTP(Curiously Recurring Template Pattern)라고 합니다([Part 2-08](/blog/embedded/embedded-cpp/part2-08-static-polymorphism)).

```cpp
// stm32l475_regs.hpp (excerpt)
struct Exti {
    static constexpr std::uintptr_t base = 0x40010400;
    struct IMR1 : mmio::ReadWrite<IMR1, base, 0x00> {
        static constexpr Field<IMR1, 11> IM11{};
        static constexpr Field<IMR1, 13> IM13{};
    };
    struct PR1 : mmio::WriteOneToClear<PR1, base, 0x14> {
        static constexpr Field<PR1, 11> PIF11{};
        static constexpr Field<PR1, 13> PIF13{};
    };
};
```

핸들러는 다음처럼 바뀝니다. `read()`가 돌려주는 값은 레지스터를 한 번 읽은 사본이고, `[ ]`로 필드를 꺼냅니다.

```cpp title="handler_typed.cpp"
#include "board.hpp"
#include "stm32l475_regs.hpp"

extern "C" void EXTI15_10_IRQHandler() {
    using PR1 = l475::Exti::PR1;
    if (PR1::read()[PR1::PIF13]) {
        PR1::clear(PR1::PIF13);
        button_events = button_events + 1;
    }
    if (PR1::read()[PR1::PIF11]) {
        PR1::clear(PR1::PIF11);
        imu_events = imu_events + 1;
    }
}
```

같은 시험을 돌리면 동시에 온 100개가 남습니다.

```text
both at once, 100 times
  button 100
  imu    100
```

버그를 다시 넣어 보면 이번에는 빌드가 멈춥니다. `PR1::modify(PR1::PIF13(true))`를 컴파일한 GCC의 출력입니다.

```text
error: 'modify' is not a member of 'PR1' {aka 'l475::Exti::PR1'}
```

두 신호가 겹쳐야 드러나던 버그가 이제 빌드할 때마다 드러납니다.

### 실제 읽고 쓰기는 함수 두 개에 모읍니다

위 클래스들이 부르는 `load()`와 `store()`는 `bus.hpp`에 있습니다. 실제 주소를 만지는 코드는 이 파일뿐입니다.

```cpp title="target/bus.hpp"
#pragma once
#include <cstdint>

namespace mmio {
struct Block { volatile std::uint32_t word[256]; };  // the registers of one peripheral

inline std::uint32_t load(std::uintptr_t base, unsigned offset) {
    return reinterpret_cast<Block*>(base)->word[offset / 4];
}
inline void store(std::uintptr_t base, unsigned offset, std::uint32_t value) {
    reinterpret_cast<Block*>(base)->word[offset / 4] = value;
}
}
```

`volatile`은 여기 한 번만 나옵니다. C++ 표준은 `volatile` 읽기와 쓰기를 코드에 적힌 그대로 수행하라고 요구하므로([intro.abstract], C++17에서는 [intro.execution]), 컴파일러가 지우거나 합치지 못합니다. 다른 코드가 `load()`와 `store()`만 쓰면 `volatile`을 빠뜨릴 자리도 없어집니다.

`volatile`이 해 주는 일은 여기까지입니다. `modify()`의 읽기와 쓰기를 하나로 묶지 않고, 인터럽트나 다른 스레드와 일반 변수를 안전하게 주고받게 해 주지도 않습니다. 그런 변수에는 `std::atomic`을 씁니다([Part 4-03](/blog/embedded/embedded-cpp/part4-03-lock-free-basics)).

주소를 포인터가 아니라 정수로 넘기는 것은 언어의 규칙 때문입니다. C++17과 C++20은 정수를 포인터로 바꾸는 `reinterpret_cast`를 상수식에서 허용하지 않습니다([expr.const]). 그래서 CMSIS의 `EXTI` 매크로는 템플릿 인자나 `static_assert`에 쓸 수 없고, 정수 `0x40010400`은 쓸 수 있습니다.

주소를 정수 하나로 합치지 않고, 시작 주소와 오프셋을 나눠 받아 `Block`의 배열로 접근하는 데는 이유가 있습니다. [대가는 얼마인가](#대가는-얼마인가)에서 숫자로 확인합니다.

## 3단계: `USART_CR1`에 값의 뜻과 폭을 적습니다

플래그만 있는 레지스터는 여기까지로 충분합니다. 설정 레지스터에는 여러 비트가 한 값을 이루는 필드가 있습니다. UART의 데이터 비트, 패리티, 송수신 활성화를 모은 `USART_CR1`이 그렇습니다.

![STM32L475 USART_CR1의 32비트에 이 글이 쓰는 필드를 표시한 그림. UE 0, RE 2, TE 3, RXNEIE 5, TXEIE 7은 bool, PARITY 10~9와 M0 12는 enum class, DEAT 25~21은 정수이고 바로 위 26번은 RTOIE](/images/blog/embedded-cpp/diagrams/part5-01-mmio-bitfield.svg)

색은 값의 종류입니다. 켜고 끄는 비트는 `bool`, 값마다 이름이 있는 필드는 `enum class`, 시간처럼 숫자인 필드는 정수로 둡니다.

```cpp
// stm32l475_regs.hpp (excerpt)
enum class DataBits : std::uint32_t { Eight = 0, Nine = 1 };              // M0, with M1 = 0
enum class Parity : std::uint32_t { None = 0b00, Even = 0b10, Odd = 0b11 };  // PCE, PS

template<std::uintptr_t Base>
struct Usart {
    struct CR1 : mmio::ReadWrite<CR1, Base, 0x00> {
        static constexpr Field<CR1, 0> UE{};
        static constexpr Field<CR1, 2> RE{};
        static constexpr Field<CR1, 3> TE{};
        static constexpr Field<CR1, 5> RXNEIE{};
        static constexpr Field<CR1, 7> TXEIE{};
        static constexpr Field<CR1, 9, 2, Parity> PARITY{};
        static constexpr Field<CR1, 12, 1, DataBits> M0{};
        static constexpr Field<CR1, 21, 5, std::uint32_t> DEAT{};
    };
    // BRR, ISR, ICR, TDR ...
};
using Usart1 = Usart<0x40013800>;
using Usart2 = Usart<0x40004400>;
```

매뉴얼에는 10번 `PCE`(패리티 사용)와 9번 `PS`(홀수·짝수)가 따로 있습니다. 둘을 한 필드로 묶으면 쓰는 쪽은 `None`, `Even`, `Odd` 가운데 하나만 고르면 됩니다. `Usart`는 주소를 받는 템플릿이라 UART마다 `CR1`이 다른 타입입니다.

이 필드로 UART를 8E1(데이터 8비트, 짝수 패리티, 정지 비트 1)로 켭니다.

```cpp
// uart.cpp (excerpt)
template<class U>  // Usart1, Usart2, ...
void start_8e1() {
    using CR1 = typename U::CR1;
    U::BRR::write(U::BRR::DIV(35));  // 4 MHz / 35 = 114286 baud
    CR1::modify(CR1::M0(DataBits::Nine), CR1::PARITY(Parity::Even));
    CR1::modify(CR1::UE(true), CR1::TE(true), CR1::RE(true));
}
```

데이터가 8비트인데 `DataBits::Nine`인 것은 STM32가 패리티를 데이터 길이에 포함해 세기 때문입니다. RM0351은 `M=1`일 때 패리티가 9번째 비트에 들어간다고 적습니다. `UE`를 켜는 줄이 따로 있는 것도 매뉴얼 때문입니다. `M0`, `PCE`, `PS`는 `UE=0`일 때만 쓸 수 있고, `BRR`과 뒤에 나올 `DEAT`도 같습니다. 두 규칙 모두 타입에 담지 않았으므로 여전히 사람이 지켜야 합니다.

4 MHz는 이 칩이 리셋 뒤에 쓰는 클록이고, 115200 baud에 가장 가까운 분주값이 35입니다. QEMU의 추적 로그는 `CR1`과 `BRR`이 바뀔 때마다 UART 설정을 해석해 보여 줍니다. 마지막 줄과 UART로 나온 글자입니다. 114285는 QEMU가 나눗셈의 나머지를 버린 값입니다.

```text
stm32l4x5_usart_update_params USART: speed: 114285, parity: E, data bits: 9, stop bits: 1
8E1 ready
```

### 폭을 넘는 값은 이웃 필드를 바꿉니다

`DEAT`는 RS-485 송신기를 켜고 나서 시작 비트를 보낼 때까지의 시간이고, 폭이 5비트라 31까지 들어갑니다. 벤더 헤더의 상수로 `CR1 |= 40 << 21`이라고 쓰면 넘친 비트가 그림의 26번 `RTOIE`에 떨어집니다. 필드가 0이었다면 시간은 8이 되고 수신 타임아웃 인터럽트가 켜집니다.

값을 언제 아는지에 따라 막는 방법이 다릅니다.

- **상수라면** `CR1::DEAT.constant<40>()`처럼 템플릿 인자로 넘깁니다. `value is too large for this field`라는 컴파일 오류가 납니다. `start_8e1()`처럼 UART를 템플릿 인자로 받는 함수 안에서는 `CR1::DEAT.template constant<3>()`으로 적습니다. `CR1`이 아직 정해지지 않아 `<`가 비교 연산자로 읽히기 때문입니다.
- **실행 중에 정해지는 값이라면** `CR1::DEAT(t)`로 넘깁니다. 마스크를 씌우므로 이웃 필드는 안전합니다. 다만 40은 조용히 8이 됩니다. 값이 맞는지는 호출하는 쪽이 `if`로 검사해야 합니다. 상수를 `CR1::DEAT(40)`처럼 괄호로 넘겨도 이쪽으로 처리되어 오류가 나지 않습니다.

## 4단계: 주소와 위치를 벤더 헤더와 대조합니다

여기까지의 타입은 `stm32l475_regs.hpp`의 숫자가 맞다고 믿습니다. 숫자가 틀리면 타입 검사를 모두 통과한 채 엉뚱한 비트를 씁니다. 이런 실수는 쉽게 납니다. `USART_CR1`의 `UE`는 STM32L475에서 0번이지만 STM32F407에서는 13번입니다. 다른 칩의 코드를 옮겨 오면 이름은 같고 위치만 다릅니다. `RE`, `TE`, `RXNEIE`, `TXEIE`, `PS`, `PCE`와 12번의 데이터 길이 비트는 두 칩에서 위치가 같습니다. 하나만 다르니 눈으로 훑어서는 놓치기 쉽습니다.

벤더 헤더가 있다면 컴파일러에게 대조를 맡길 수 있습니다. 다음 파일은 실행 코드 없이 검사만 합니다.

```cpp title="layout.cpp"
#include <cstddef>
#include "stm32l475_regs.hpp"
#include "stm32l475xx.h"
using namespace l475;
using PR1 = Exti::PR1;
using CR1 = Usart1::CR1;

static_assert(PR1::address == EXTI_BASE + offsetof(EXTI_TypeDef, PR1));
static_assert(PR1::PIF13.mask == EXTI_PR1_PIF13);
static_assert(PR1::PIF11.mask == EXTI_PR1_PIF11);
static_assert(CR1::address == USART1_BASE + offsetof(USART_TypeDef, CR1));
static_assert(CR1::UE.mask == USART_CR1_UE);
static_assert(CR1::PARITY.mask == (USART_CR1_PCE | USART_CR1_PS));
static_assert(CR1::DEAT.mask == USART_CR1_DEAT);
static_assert(Usart2::CR1::address == USART2_BASE + offsetof(USART_TypeDef, CR1));
```

`UE`를 F407의 위치인 13으로 바꾸면 GCC가 두 값을 함께 보여 줍니다.

```text
layout.cpp:12:28: error: static assertion failed
layout.cpp:12:28: note: the comparison reduces to '(8192 == 1)'
```

접근 방식은 벤더 헤더에도 없으므로 이 방법으로 대조할 수 없습니다. `WriteOneToClear`로 적을 레지스터를 `ReadWrite`로 적으면 처음의 버그가 돌아옵니다. 새 레지스터를 추가할 때 매뉴얼의 비트 표에서 `rw`, `rc_w1`을 보는 일은 사람 몫입니다.

## 무엇을 막고 무엇을 못 막는가

틀린 코드를 하나씩 컴파일했습니다. GCC 14.2.1의 첫 오류이고, Clang 23.1.8도 문구만 다를 뿐 모두 거절했습니다.

| 실수 | 컴파일러의 첫 오류 |
| --- | --- |
| W1C 레지스터를 읽고 고쳐 쓰기 | `'modify' is not a member of 'PR1'` |
| `PR1`에 `IMR1`의 비트를 씀 | `this field belongs to another register` |
| USART2에 USART1의 필드를 씀 | `this field belongs to another register` |
| `enum class` 필드인 패리티에 숫자 1 | `no match for call to '(…, l475::Parity>) (int)'` |
| `constant<>`로 넘긴 폭을 넘는 상수 | `value is too large for this field` |
| 한 호출에서 `UE`를 켜고 끔 | `two arguments set the same bits` |
| 읽기 전용 `ISR`에 쓰기 | `'write' is not a member of …` |
| 쓰기 전용 `ICR` 읽기 | `'read' is not a member of …` |
| 4의 배수가 아닌 오프셋 | `a 32-bit register starts at a multiple of 4` |
| 레지스터 밖으로 나간 필드 | `field does not fit in a 32-bit register` |

`bool`과 정수 필드는 C++의 암시적 변환을 막지 않으므로 `UE(2)`나 `DEAT(-1)`은 통과합니다. 뜻이 있는 값은 `enum class`로 두는 편이 안전합니다.

표의 실수는 모두 **어디에 무엇을** 쓰는가에 관한 실수입니다. 답이 코드 안에 있어서 컴파일러가 볼 수 있습니다. **언제** 쓰는가, **지금 장치가 어떤 상태인가**, **옮겨 적은 숫자가 매뉴얼과 같은가**는 코드의 타입에 없습니다. 다음 실수는 모두 컴파일을 통과합니다.

| 컴파일을 통과하는 실수 | 왜 못 막는가 | 대신 할 일 |
| --- | --- | --- |
| `modify()` 자리에 `write()`를 씀 | `rw` 레지스터에는 둘 다 있는 함수. `write()`는 적지 않은 비트를 0으로 만듦 | 처음부터 모든 비트를 정할 때만 `write()`, 일부만 바꿀 때는 `modify()` |
| 8E1인데 `DataBits::Eight`를 고르거나 `UE=1`일 때 형식을 바꿈 | 필드 하나씩은 맞는 값. 조합과 순서는 타입에 없음 | `start_8e1()`처럼 설정 전체를 함수 하나에 둠 |
| 데이터를 읽은 뒤에 플래그를 지움 | 순서는 타입에 없음 | 먼저 지우고 읽음 (아래 실험) |
| 클록을 켜기 전에 레지스터에 접근 | 다른 장치의 상태에 달림 | 초기화 함수 한 곳에서 켬 (아래 실험) |
| `modify()` 도중에 인터럽트가 같은 레지스터를 바꿈 | 읽기와 쓰기는 여전히 두 명령 | 인터럽트를 잠깐 막았다가 막기 전 상태로 되돌리거나([Part 2-01](/blog/embedded/embedded-cpp/part2-01-raii-basics#raii-패턴-3--critical-section-interrupt-disable)) `BSRR` 같은 쓰기 전용 레지스터를 씀 ([Modern Recipes 4-02](/blog/embedded/modern-recipes/part4-02-mmio-access#3-read-modify-write의-함정)) |
| 읽으면 플래그가 지워지는 데이터 레지스터를 무심코 읽음 | `read()`는 부작용이 있어도 `read()` | `take()`처럼 이름으로 드러내고 한 곳에서만 읽음 |
| DMA 버퍼를 채우고 시작 비트를 씀 | `volatile`은 일반 메모리와의 순서를 보장하지 않음 | 장벽을 둠 ([Modern Recipes 2-10](/blog/embedded/modern-recipes/part2-10-memory-barrier)) |
| 전송이 끝나기 전에 `UE`나 클록을 끔 | 완료 시점은 장치가 앎 | `TC`를 제한 시간을 두고 기다림 ([Part 5-03](/blog/embedded/embedded-cpp/part5-03-peripheral-abstraction)). 다른 코드가 함께 쓰는 클록은 끄지 않음 |
| 헤더의 주소·접근 방식이 매뉴얼과 다름 | 컴파일러는 매뉴얼을 모름 | 주소와 위치는 `layout.cpp`, 접근 방식은 매뉴얼로 확인 |

읽기만 해도 플래그가 지워지는 레지스터의 예는 UART의 `RDR`입니다. `RDR`을 읽으면 `ISR`의 `RXNE`가 지워집니다. 로그를 찍으려고 `RDR`을 먼저 읽으면, 뒤이은 수신 코드는 `RXNE`가 0인 것을 보고 그 글자를 놓칩니다.

### 순서가 틀리면 타입이 맞아도 이벤트를 잃습니다

플래그를 늦게 지우는 실수를 실행해 보았습니다. 센서 핸들러가 할 일은 플래그 지우기와 데이터 읽기 둘입니다. 읽은 직후, 핸들러가 끝나기 전에 새 데이터가 도착하게 만들었습니다. 두 순서 모두 `clear()`를 바르게 썼고 컴파일됩니다.

```cpp
// order.cpp (excerpt)
extern "C" void EXTI15_10_IRQHandler() {
#ifdef CLEAR_LAST
    read_sample();
    PR1::clear(PR1::PIF11);
#else
    PR1::clear(PR1::PIF11);
    read_sample();
#endif
}
```

먼저 지운 쪽과 나중에 지운 쪽의 결과입니다. `produced`는 센서가 만든 마지막 데이터의 번호, `consumed`는 핸들러가 마지막으로 읽은 번호입니다.

```text
produced 2
consumed 2
```

```text
produced 2
consumed 1
```

데이터를 먼저 읽으면 2번 데이터가 온 순간 플래그는 아직 1입니다. 새 신호는 이미 1인 비트를 다시 1로 만들 뿐이고, 이어진 `clear()`가 그것까지 지웁니다. 먼저 지우면 2번 데이터가 플래그를 다시 세우고, 핸들러가 한 번 더 불립니다. 그래서 EXTI 핸들러에서는 **지우고 나서 처리합니다.**

이 실험은 핀의 에지 대신 `SWIER1`을 썼습니다. 플래그를 지우기 전에는 `SWIER1`의 비트도 1로 남아 두 번째 쓰기가 무시되므로, 결과는 같습니다.

### 클록이 꺼져 있어도 시뮬레이터는 통과합니다

클록을 켜지 않는 것은 QEMU가 숨기는 실수입니다. RM0351 6.2.19절은 클록이 꺼진 주변장치의 레지스터 읽기와 쓰기를 지원하지 않는다고 적습니다. `uart.cpp`에서 클록을 켜는 두 줄을 빼고 돌려 보았습니다.

```text
stm32l4x5_usart_update_params USART: speed: 0, parity: E, data bits: 9, stop bits: 1
8E1 ready
```

속도가 0인데 글자는 나왔습니다. QEMU 모델은 레지스터를 받아 주고 전송 속도를 흉내 내지 않습니다. 타입 검사도 시뮬레이터도 통과한 코드가 보드에서 침묵한다면 클록부터 확인합니다.

## 대가는 얼마인가

같은 일을 벤더 헤더와 타입으로 각각 쓰고 비교했습니다. Cortex-M4용이고 GCC는 Arm GNU Toolchain 14.2.Rel1입니다. 크기에는 주소 상수가 포함됩니다.

- **형식 설정**: `CR1`에서 `M0`과 `PARITY`를 상수로 바꿉니다.
- **실행 중 값**: 인자로 받은 값을 `DEAT`에 넣습니다.
- **플래그 지우기**: `PR1`의 13번을 지웁니다.
- **시작**: `BRR`을 쓰고 `CR1`에서 비트 셋을 켭니다.

| `-Os` | GCC 헤더 / 타입 | Clang 헤더 / 타입 | 실행한 명령(GCC) 헤더 / 타입 |
| --- | ---: | ---: | ---: |
| 형식 설정 | 20 B / 20 B | 22 B / 22 B | 6 / 6 |
| 실행 중 값 | 16 B / 16 B | 18 B / 18 B | 5 / 5 |
| 플래그 지우기 | 16 B / 16 B | 16 B / 16 B | 4 / 4 |
| 시작 | 20 B / 20 B | 22 B / 22 B | 7 / 7 |

네 함수 모두 크기뿐 아니라 명령까지 같았습니다. 형식 설정의 코드입니다.

```text
<frame_typed>:
	ldr	r2, [pc, #12]
	ldr	r3, [r2, #0]
	bic.w	r3, r3, #5632	@ 0x1600
	orr.w	r3, r3, #5120	@ 0x1400
	str	r3, [r2, #0]
	bx	lr
	.word	0x40013800
```

필드 둘을 바꿨지만 읽기와 쓰기는 한 번씩입니다. 값이 실행 중에 정해져도 마스크는 타입에 있으므로, 시프트와 마스크가 비트 필드 삽입 명령 `bfi` 하나로 줄었습니다. 동시에 `ldr`과 `str`이 떨어져 있는 것도 보입니다. 앞 표에서 말한 인터럽트가 끼어드는 틈입니다.

### 주소를 정수 하나로 쓰면 GCC에서 커질 수 있습니다

흔히 쓰는 `#define USART1_CR1 (*(volatile uint32_t*)0x40013800)` 매크로는 형식 설정이 GCC에서 24바이트였습니다. 실행하는 명령 수는 6으로 같습니다. GCC가 `0x40013800`을 `0x40013000`과 오프셋 `0x800`으로 나누는 바람에, 2바이트로 끝날 `ldr`과 `str`이 4바이트짜리가 됩니다. 타입에서도 `load(address)`처럼 정수 하나를 넘기면 매크로와 똑같이 커졌습니다. 다만 플래그 지우기는 정렬 여백 덕분에 16바이트 그대로였습니다. 시작 주소와 오프셋을 따로 받아 구조체의 배열로 접근하자 벤더 헤더와 같아졌습니다. Clang에서는 이 차이가 없었습니다.

### `-O0`에서는 비쌉니다

최적화를 끄면 `modify()`, `load()`, `store()`가 모두 실제 함수 호출이 됩니다.

| 실행한 명령(GCC) | `-O0` 헤더 | `-O0` 타입 | `-Og` 헤더 / 타입 |
| --- | ---: | ---: | ---: |
| 형식 설정 | 12 | 95 | 6 / 6 |
| 실행 중 값 | 18 | 78 | 8 / 8 |
| 플래그 지우기 | 9 | 43 | 4 / 4 |
| 시작 | 14 | 172 | 7 / 7 |

디버그 빌드를 `-O0`으로 하면 빠듯하던 인터럽트 핸들러가 제시간에 끝나지 못할 수 있습니다. `-Og`를 쓰면 디버깅에 맞춘 최적화만 켜면서도 차이가 사라집니다. 명령 수는 QEMU에서 센 값이고 실제 칩의 사이클 수가 아닙니다.

## 보드 없이 시험합니다

레지스터 접근이 `load()`와 `store()`를 지나므로, `bus.hpp`를 바꾸면 같은 타입을 PC에서 시험할 수 있습니다. 가짜는 레지스터를 RAM에 두고 읽기와 쓰기 횟수를 셉니다. `PR1`에 1을 쓰면 비트가 지워지는 동작도 흉내 냅니다.

```cpp title="host/bus.hpp"
#pragma once
#include <cstdint>
#include <map>

// Registers in RAM. Writing 1 to EXTI_PR1 clears the bit, as on the chip.
namespace mmio {
inline std::map<std::uintptr_t, std::uint32_t> memory;
inline int loads, stores;

inline std::uint32_t load(std::uintptr_t base, unsigned offset) {
    ++loads;
    return memory[base + offset];
}
inline void store(std::uintptr_t base, unsigned offset, std::uint32_t value) {
    ++stores;
    std::uint32_t& reg = memory[base + offset];
    reg = base + offset == 0x40010414 ? reg & ~value : value;
}
}
```

시험은 세 가지를 확인합니다. `clear()`가 읽지 않고 한 번만 쓰는지, `modify()`가 한 번씩 읽고 쓰며 다른 비트를 지키는지, 폭을 넘는 실행 중 값이 이웃 필드로 새지 않는지입니다.

```bash
clang++ -std=c++17 -Wall -Wextra -pedantic-errors -fsanitize=address,undefined \
  -fno-sanitize-recover=all -I. -Ihost host_test.cpp -o host_test && ./host_test
```

```text
0 failure(s)
```

이 시험이 확인하는 것은 타입이 계산한 값과 횟수입니다. `PR1`이 정말 W1C인지는 가짜를 만든 사람이 매뉴얼에서 읽은 내용이므로, 매뉴얼을 잘못 읽으면 가짜도 함께 틀립니다.

## 언제 타입을 두고 언제 벤더 헤더를 그대로 쓰는가

레지스터 타입은 공짜가 아닙니다. 벤더 헤더에는 모든 레지스터가 있지만 타입은 쓰는 만큼 직접 옮겨야 하고, 팀이 배울 문법이 하나 늘며, 오류 메시지에 `Usart<1073821696>` 같은 긴 이름이 나옵니다. 1073821696은 `0x40013800`의 10진수입니다. 레지스터 타입에는 들여다볼 객체가 없으므로 디버거에서 구조체를 펼치듯 볼 수도 없습니다. 이름으로 보려면 레지스터 배치를 적은 SVD(System View Description) 파일을 씁니다([Modern Recipes 10-03](/blog/embedded/modern-recipes/part10-03-gdb-remote-debug)).

| 상황 | 선택 |
| --- | --- |
| 벤더 HAL로 충분하고 레지스터는 거의 만지지 않음 | 벤더 HAL과 헤더 그대로 |
| 초기화 때 한 번 쓰는 설정 레지스터 몇 개 | 벤더 헤더 그대로. `CR1`처럼 여러 번 바꾸는 것만 타입으로 |
| 인터럽트 플래그를 직접 지우는 핸들러 | **W1C 레지스터부터 타입으로.** 드물게 나타나고 시험으로 잡기 어려운 버그를 막음 |
| 같은 드라이버를 UART 여러 개나 여러 칩에 씀 | 타입으로. 인스턴스와 칩의 차이가 컴파일할 때 드러남 |
| C 파일과 레지스터 코드를 함께 씀 | 벤더 헤더와 이름 붙인 `static inline` 함수 |

전부 바꿀 필요는 없습니다. 이 글의 `reg.hpp`는 CMSIS와 한 파일에서 함께 쓸 수 있습니다. 실제로 `uart.cpp`의 클록 레지스터는 CMSIS로, `CR1`은 타입으로 썼습니다. 다만 한 레지스터를 두 방법으로 쓰지는 않습니다. `EXTI->PR1 |= …` 한 줄이 남아 있으면 버그도 남습니다.

GPIO 핀은 레지스터보다 핀 단위로 묶는 편이 낫습니다. 핀 하나를 설정하는 데 레지스터 대여섯 개가 필요하고 실수도 핀 번호에서 나기 때문입니다. [다음 글](/blog/embedded/embedded-cpp/part5-02-gpio-abstraction)이 그 방법을 다룹니다.

## 자주 보는 함정

### 1. `|=`에 경고가 나올 것으로 기대합니다

C++20이 `volatile` 변수의 `++`를 deprecated로 정해서, `-std=c++20`에서는 `PR1++`에 경고가 나옵니다. `|=`는 다릅니다. C++20은 `|=` 같은 복합 대입도 함께 deprecated로 정했지만, 임베디드 코드에서 널리 쓰인다는 이유로 C++23에서 되돌렸습니다(P2327R1). GCC 14.2.1과 Clang 23.1.8은 C++17, 20, 23 어디에서도 `|=`에 경고하지 않았습니다.

### 2. 0을 써서 지우는 플래그에 `clear()`를 씁니다

STM32의 타이머 `TIMx_SR`은 `rc_w0`입니다. 0을 쓴 비트가 지워지고 1을 쓴 비트는 그대로입니다. `WriteOneToClear`로 선언하면 지우려던 플래그만 남기고 나머지를 지웁니다. `TIM2->SR &= ~TIM_SR_UIF`도 안전하지 않습니다. 읽은 뒤에 새로 선 플래그 자리에 0을 쓰게 됩니다. 정책을 하나 더 두고 `store()`에 뒤집은 마스크를 넘깁니다.

```cpp
template<class Reg, std::uintptr_t Base, unsigned Offset>
struct WriteZeroToClear : ReadOnly<Reg, Base, Offset> {
    template<class... F>
    static void clear(F...) { store(Base, Offset, ~mask_of<Reg, F...>()); }
};
```

ST HAL의 `__HAL_TIM_CLEAR_FLAG()`도 `SR = ~(플래그)`입니다.

### 3. 한 레지스터의 비트는 모두 접근 방식이 같다고 생각합니다

STM32L475의 `RTC_ISR`에는 `rc_w0`, `r`, `rw` 비트가 섞여 있습니다. 레지스터 단위로 정책을 붙이는 이 글의 타입으로는 이런 레지스터를 표현할 수 없습니다. 억지로 `ReadWrite`를 고르지 말고, `enter_init_mode()`처럼 할 일마다 이름 붙인 함수를 만들고 그 안에서만 레지스터를 만집니다.

### 4. 64비트 값을 두 레지스터에서 아무 순서로나 읽습니다

64비트 카운터를 32비트 레지스터 둘로 내주는 장치가 있습니다. RP2040의 타이머는 `TIMELR`을 먼저 읽고 `TIMEHR`을 읽으라고 정해 두었습니다. 레지스터를 따로 타입으로 만들면 이 순서가 드러나지 않습니다. 두 번의 `read()`를 `now()` 같은 함수 하나에 넣고 밖에서는 그 함수만 쓰게 합니다.

## 따라 하기

필요한 것은 Arm GNU Toolchain 14.2.Rel1, QEMU 11.2.0, git, bash이고, 비용을 재는 `cost.sh`에는 Python 3와 LLVM Clang도 필요합니다. 벤더 헤더는 태그를 고정해 받습니다.

```bash
mkdir -p target host
git clone --depth 1 --branch v1.7.4 https://github.com/STMicroelectronics/cmsis-device-l4 st
git clone --depth 1 --branch v6.1.0 https://github.com/ARM-software/CMSIS_6 arm
```

앞에서 파일 이름이 붙은 블록과 아래 파일을 그 이름으로 저장합니다. 앞의 `(excerpt)` 블록은 아래 파일의 일부라서 따로 저장하지 않습니다. 그다음 차례로 돌립니다.

```bash
chmod +x run.sh bad.sh cost.sh
./run.sh or events.cpp handler_or.cpp         # imu 0
./run.sh typed events.cpp handler_typed.cpp   # imu 100
./run.sh first order.cpp                      # consumed 2
./run.sh last order.cpp -DCLEAR_LAST          # consumed 1

export QEMU_ARGS="-serial stdio -monitor none -trace stm32l4x5_usart_update_params"
./run.sh uart uart.cpp
./run.sh noclock uart.cpp -DNO_CLOCK
unset QEMU_ARGS

arm-none-eabi-g++ -std=c++17 -mcpu=cortex-m4 -mthumb -ffreestanding -I. -Itarget \
  -isystem st/Include -isystem arm/CMSIS/Core/Include -c layout.cpp -o /dev/null
./bad.sh                                      # case 0 compiles, 1 to 11 do not
CXX=clang++ ./bad.sh
./cost.sh -Os
./cost.sh -O0
./cost.sh -Og
```

`cost.sh`는 Arm을 지원하는 LLVM Clang이 필요합니다. 기본 `clang++`가 다른 것이면 `CLANG=/path/to/clang++ ./cost.sh -Os`로 지정합니다.

<details>
<summary>reg.hpp, stm32l475_regs.hpp — 레지스터 타입 전체</summary>

```cpp title="reg.hpp"
#pragma once
#include <type_traits>
#include "bus.hpp"  // load(base, offset), store(base, offset, value)

namespace mmio {

// A new value for one field, already shifted into place.
template<class Field>
struct Bits { std::uint32_t value; };

template<class Reg, unsigned Pos, unsigned Width = 1, class T = bool>
struct Field {
    static_assert(Width >= 1 && Width <= 32 && Pos <= 32 - Width,
                  "field does not fit in a 32-bit register");
    using reg = Reg;
    static constexpr std::uint32_t mask = (~std::uint32_t{0} >> (32 - Width)) << Pos;

    constexpr Bits<Field> operator()(T value) const {
        return {(static_cast<std::uint32_t>(value) << Pos) & mask};
    }
    template<std::uint32_t Value>
    static constexpr Bits<Field> constant() {
        static_assert(Value <= (mask >> Pos), "value is too large for this field");
        return {Value << Pos};
    }
    static constexpr T decode(std::uint32_t raw) { return static_cast<T>((raw & mask) >> Pos); }
};

// Every field must belong to Reg, and no field may appear twice.
template<class Reg, class... F>
constexpr std::uint32_t mask_of() {
    static_assert((std::is_same_v<typename F::reg, Reg> && ...),
                  "this field belongs to another register");
    static_assert((std::uint64_t{0} + ... + F::mask) == (std::uint32_t{0} | ... | F::mask),
                  "two arguments set the same bits");
    return (std::uint32_t{0} | ... | F::mask);
}

// One read of a register. Several fields can be taken from the same read.
template<class Reg>
struct Snapshot {
    std::uint32_t raw;
    template<class F>
    constexpr auto operator[](F) const {
        mask_of<Reg, F>();
        return F::decode(raw);
    }
};

template<std::uintptr_t Base, unsigned Offset>
struct At {
    static_assert(Base % 4 == 0 && Offset % 4 == 0, "a 32-bit register starts at a multiple of 4");
    static_assert(Offset < 0x400, "one peripheral block is 1 KB");
    static constexpr std::uintptr_t address = Base + Offset;
};

template<class Reg, std::uintptr_t Base, unsigned Offset>
struct ReadOnly : At<Base, Offset> {
    static Snapshot<Reg> read() { return {load(Base, Offset)}; }
};

template<class Reg, std::uintptr_t Base, unsigned Offset>
struct WriteOnly : At<Base, Offset> {
    template<class... F>
    static void write(Bits<F>... bits) {  // every bit not named becomes 0
        mask_of<Reg, F...>();
        store(Base, Offset, (bits.value | ...));
    }
};

template<class Reg, std::uintptr_t Base, unsigned Offset>
struct ReadWrite : ReadOnly<Reg, Base, Offset>, WriteOnly<Reg, Base, Offset> {
    template<class... F>
    static void modify(Bits<F>... bits) {  // one load, one store
        constexpr std::uint32_t mask = mask_of<Reg, F...>();
        store(Base, Offset, (load(Base, Offset) & ~mask) | (bits.value | ...));
    }
};

template<class Reg, std::uintptr_t Base, unsigned Offset>
struct WriteOneToClear : ReadOnly<Reg, Base, Offset> {
    template<class... F>
    static void clear(F...) { store(Base, Offset, mask_of<Reg, F...>()); }
};

}  // namespace mmio
```

```cpp title="stm32l475_regs.hpp"
#pragma once
#include "reg.hpp"

namespace l475 {  // STM32L475, RM0351 Rev 11
using mmio::Field;

struct Exti {
    static constexpr std::uintptr_t base = 0x40010400;
    struct IMR1 : mmio::ReadWrite<IMR1, base, 0x00> {
        static constexpr Field<IMR1, 11> IM11{};
        static constexpr Field<IMR1, 13> IM13{};
    };
    struct PR1 : mmio::WriteOneToClear<PR1, base, 0x14> {
        static constexpr Field<PR1, 11> PIF11{};
        static constexpr Field<PR1, 13> PIF13{};
    };
};

enum class DataBits : std::uint32_t { Eight = 0, Nine = 1 };              // M0, with M1 = 0
enum class Parity : std::uint32_t { None = 0b00, Even = 0b10, Odd = 0b11 };  // PCE, PS

template<std::uintptr_t Base>
struct Usart {
    struct CR1 : mmio::ReadWrite<CR1, Base, 0x00> {
        static constexpr Field<CR1, 0> UE{};
        static constexpr Field<CR1, 2> RE{};
        static constexpr Field<CR1, 3> TE{};
        static constexpr Field<CR1, 5> RXNEIE{};
        static constexpr Field<CR1, 7> TXEIE{};
        static constexpr Field<CR1, 9, 2, Parity> PARITY{};
        static constexpr Field<CR1, 12, 1, DataBits> M0{};
        static constexpr Field<CR1, 21, 5, std::uint32_t> DEAT{};
    };
    struct BRR : mmio::ReadWrite<BRR, Base, 0x0C> {
        static constexpr Field<BRR, 0, 16, std::uint32_t> DIV{};
    };
    struct ISR : mmio::ReadOnly<ISR, Base, 0x1C> {
        static constexpr Field<ISR, 3> ORE{};
        static constexpr Field<ISR, 7> TXE{};
    };
    struct ICR : mmio::WriteOnly<ICR, Base, 0x20> {
        static constexpr Field<ICR, 3> ORECF{};
    };
    struct TDR : mmio::ReadWrite<TDR, Base, 0x28> {
        static constexpr Field<TDR, 0, 9, std::uint32_t> DATA{};
    };
};
using Usart1 = Usart<0x40013800>;
using Usart2 = Usart<0x40004400>;
}
```

</details>

<details>
<summary>events.cpp, order.cpp, uart.cpp — QEMU에서 돌리는 프로그램</summary>

```cpp title="events.cpp"
#include "board.hpp"
#include "stm32l475xx.h"

volatile unsigned button_events, imu_events;

static void trigger(std::uint32_t lines) {  // sets the same pending bits as edges
    for (int i = 0; i < 100; ++i) {
        EXTI->SWIER1 = lines;
        while (EXTI->SWIER1 & lines) {}  // clearing PR1 clears these bits too
    }
}
static void report(const char* what) {
    print_text(what);
    print("  button ", button_events);
    print("  imu    ", imu_events);
    button_events = 0;
    imu_events = 0;
}
int main() {
    EXTI->IMR1 = EXTI->IMR1 | EXTI_IMR1_IM11 | EXTI_IMR1_IM13;
    NVIC_EnableIRQ(EXTI15_10_IRQn);

    trigger(EXTI_SWIER1_SWI13);
    trigger(EXTI_SWIER1_SWI11);
    report("one at a time, 100 each\n");
    trigger(EXTI_SWIER1_SWI13 | EXTI_SWIER1_SWI11);
    report("both at once, 100 times\n");
}
```

```cpp title="order.cpp"
#include "board.hpp"
#include "stm32l475_regs.hpp"
#include "stm32l475xx.h"
using PR1 = l475::Exti::PR1;
using IMR1 = l475::Exti::IMR1;

static volatile unsigned produced, consumed;  // newest sample, last sample read
static volatile bool late = false;            // one more sample right after the read

static void new_sample() {
    produced = produced + 1;
    EXTI->SWIER1 = EXTI_SWIER1_SWI11;  // the sensor raises its interrupt line
    __ISB();
}
static void read_sample() {
    consumed = produced;
    if (late) {
        late = false;
        new_sample();
    }
}
extern "C" void EXTI15_10_IRQHandler() {
#ifdef CLEAR_LAST
    read_sample();
    PR1::clear(PR1::PIF11);
#else
    PR1::clear(PR1::PIF11);
    read_sample();
#endif
}
int main() {
    IMR1::modify(IMR1::IM11(true));
    NVIC_EnableIRQ(EXTI15_10_IRQn);
    late = true;
    new_sample();
    print("produced ", produced);
    print("consumed ", consumed);
}
```

```cpp title="uart.cpp"
#include "stm32l475_regs.hpp"
#include "stm32l475xx.h"
using l475::DataBits;
using l475::Parity;

extern "C" void EXTI15_10_IRQHandler() {}

template<class U>  // Usart1, Usart2, ...
void start_8e1() {
    using CR1 = typename U::CR1;
    U::BRR::write(U::BRR::DIV(35));  // 4 MHz / 35 = 114286 baud
    CR1::modify(CR1::M0(DataBits::Nine), CR1::PARITY(Parity::Even));
    CR1::modify(CR1::UE(true), CR1::TE(true), CR1::RE(true));
}
template<class U>
void send(const char* text) {
    for (; *text != '\0'; ++text) {
        while (!U::ISR::read()[U::ISR::TXE]) {}
        U::TDR::write(U::TDR::DATA(static_cast<unsigned char>(*text)));
    }
}
int main() {
#ifndef NO_CLOCK
    RCC->APB2ENR = RCC->APB2ENR | RCC_APB2ENR_USART1EN;
    (void)RCC->APB2ENR;  // wait for the clock
#endif
    start_8e1<l475::Usart1>();
    send<l475::Usart1>("8E1 ready\n");
}
```

</details>

<details>
<summary>startup.cpp, board.hpp, stm32l475.ld, run.sh — 시작 코드와 빌드</summary>

출력과 종료에 semihosting을 씁니다. QEMU나 디버거가 받아 주는 `bkpt` 명령이므로, 디버거 없이 보드에 올릴 때는 `print()`를 UART 출력으로 바꿉니다. 초기화 값이 있는 전역 변수를 추가하면 링커 스크립트의 `ASSERT`가 빌드를 멈춥니다. 그때는 [Part 1-06](/blog/embedded/embedded-cpp/part1-06-startup-code)의 시작 코드를 씁니다.

```cpp title="startup.cpp"
#include "board.hpp"
extern std::uint32_t _estack, _sbss, _ebss;
int main();
extern "C" void EXTI15_10_IRQHandler();

static void semihost(int operation, const void* argument) {
    register int op asm("r0") = operation;
    register const void* arg asm("r1") = argument;
    asm volatile("bkpt 0xab" : "+r"(op) : "r"(arg) : "memory");
}
void print_text(const char* text) { semihost(0x04, text); }  // SYS_WRITE0
void print(const char* text, unsigned value) {
    char digits[12];
    char* p = digits + sizeof digits;
    *--p = '\0';
    *--p = '\n';
    do { *--p = char('0' + value % 10); value /= 10; } while (value != 0);
    print_text(text);
    print_text(p);
}

extern "C" [[noreturn]] void Reset_Handler() {  // no .data and no constructors here
    for (volatile std::uint32_t* p = &_sbss; p != &_ebss; ++p) *p = 0;
    main();
    semihost(0x18, reinterpret_cast<const void*>(0x20026));  // SYS_EXIT: leave QEMU
    for (;;) {}
}
extern "C" void Fault_Handler() { print_text("fault\n"); for (;;) {} }

using Vector = void (*)();
struct Table { Vector stack, reset, system[14], irq[40], exti15_10; };
#define F4 Fault_Handler, Fault_Handler, Fault_Handler, Fault_Handler
#define F20 F4, F4, F4, F4, F4
[[gnu::section(".vectors"), gnu::used]] static const Table vectors = {
    reinterpret_cast<Vector>(&_estack), Reset_Handler,
    {F4, F4, F4, Fault_Handler, Fault_Handler}, {F20, F20}, EXTI15_10_IRQHandler,
};
```

```cpp title="board.hpp"
#pragma once
#include <cstdint>
extern volatile unsigned button_events, imu_events;
void print(const char* text, unsigned value);  // to the QEMU console
void print_text(const char* text);
```

```ld title="stm32l475.ld"
ENTRY(Reset_Handler)
MEMORY {
  FLASH (rx)  : ORIGIN = 0x08000000, LENGTH = 1024K
  RAM   (rwx) : ORIGIN = 0x20000000, LENGTH = 96K
}
_estack = ORIGIN(RAM) + LENGTH(RAM);
SECTIONS {
  .text : { KEEP(*(.vectors)) *(.text .text.*) *(.rodata .rodata.*) *(.ARM.exidx*) } > FLASH
  .data : { *(.data .data.*) } > RAM
  .bss (NOLOAD) : { . = ALIGN(4); _sbss = .; *(.bss .bss.*) . = ALIGN(4); _ebss = .; } > RAM
  ASSERT(SIZEOF(.data) == 0, "startup.cpp does not copy .data")
}
```

```bash title="run.sh"
#!/usr/bin/env bash
# ./run.sh NAME files... : build NAME.elf and run it. QEMU_ARGS adds QEMU options.
set -eu
name=$1; shift
arm-none-eabi-g++ -std=c++17 -mcpu=cortex-m4 -mthumb -Os -Wall -Wextra \
  -fno-exceptions -fno-rtti -ffreestanding -nostdlib -I. -Itarget \
  -isystem st/Include -isystem arm/CMSIS/Core/Include \
  -T stm32l475.ld startup.cpp "$@" -lgcc -o "$name.elf"
qemu-system-arm -M b-l475e-iot01a -display none -semihosting ${QEMU_ARGS:-} \
  -kernel "$name.elf" < /dev/null
```

</details>

<details>
<summary>bad.cpp, bad.sh, host_test.cpp — 컴파일 오류와 PC 시험</summary>

```cpp title="bad.cpp"
#include "stm32l475_regs.hpp"
using namespace l475;
using PR1 = Exti::PR1;
using CR1 = Usart1::CR1;

void wrong() {
#if CASE == 1
    PR1::modify(PR1::PIF13(true));
#elif CASE == 2
    PR1::clear(Exti::IMR1::IM13);
#elif CASE == 3
    CR1::modify(CR1::PARITY(1));
#elif CASE == 4
    CR1::modify(CR1::DEAT.constant<40>());
#elif CASE == 5
    CR1::modify(CR1::UE(true), CR1::UE(false));
#elif CASE == 6
    Usart1::ISR::write(Usart1::ISR::ORE(false));
#elif CASE == 7
    (void)Usart1::ICR::read();
#elif CASE == 8
    Usart2::CR1::modify(Usart1::CR1::UE(true));
#elif CASE == 9
    struct Bad : mmio::ReadWrite<Bad, 0x40013800, 0x02> {};
    Bad::write(mmio::Field<Bad, 0>{}(true));
#elif CASE == 10
    (void)mmio::Field<CR1, 31, 2>::mask;
#elif CASE == 11
    constexpr auto* exti = reinterpret_cast<volatile std::uint32_t*>(Exti::base);
    (void)exti;
#endif
}
```

```bash title="bad.sh"
#!/usr/bin/env bash
# Every case must fail to compile, and case 0 (no mistake) must compile.
cxx=${CXX:-arm-none-eabi-g++}
for c in 0 1 2 3 4 5 6 7 8 9 10 11; do
  if out=$($cxx -std=${STD:-c++17} -ffreestanding -fsyntax-only -I. -Itarget -DCASE=$c bad.cpp 2>&1)
  then echo "$c compiled"
  else echo "$c $(grep -m1 'error:' <<< "$out" | sed 's/.*error: //')"; fi
done
```

```cpp title="host_test.cpp"
#include <cstdio>
#include "stm32l475_regs.hpp"
using namespace l475;
using mmio::memory;
using PR1 = Exti::PR1;
using CR1 = Usart1::CR1;

static int failures = 0;
static void check(bool ok, const char* what) {
    if (!ok) { ++failures; std::printf("FAIL %s\n", what); }
}
static void counts(int loads, int stores, const char* what) {
    check(mmio::loads == loads && mmio::stores == stores, what);
    mmio::loads = mmio::stores = 0;
}

int main() {
    memory[PR1::address] = 1u << 13 | 1u << 11;
    PR1::clear(PR1::PIF13);
    check(memory[PR1::address] == 1u << 11, "clear() keeps the other flag");
    counts(0, 1, "clear() is one store");

    memory[CR1::address] = 0xFFFFFFFF;
    CR1::modify(CR1::PARITY(Parity::Even), CR1::DEAT(3));
    check(memory[CR1::address] == 0xFC7FFDFF, "modify() keeps the other bits");
    counts(1, 1, "modify() is one load and one store");

    memory[CR1::address] = 0;
    CR1::modify(CR1::DEAT(40));  // too large, only known at run time
    check(memory[CR1::address] == 8u << 21, "a large value stays inside its field");

    const auto cr1 = CR1::read();
    check(cr1[CR1::DEAT] == 8 && cr1[CR1::PARITY] == Parity::None, "read() decodes");
    std::printf("%d failure(s)\n", failures);
    return failures != 0;
}
```

</details>

<details>
<summary>cost.cpp, cost_main.cpp, cost.sh, count.py — 크기와 명령 수</summary>

```cpp title="cost.cpp"
#include "stm32l475_regs.hpp"
#include "stm32l475xx.h"
using namespace l475;
using CR1 = Usart1::CR1;
#define USART1_CR1_REG (*(volatile std::uint32_t*)0x40013800u)

extern "C" {
void frame_macro() {
    USART1_CR1_REG = (USART1_CR1_REG & ~(1u << 12 | 3u << 9)) | 1u << 12 | 2u << 9;
}
void frame_cmsis() {
    USART1->CR1 = (USART1->CR1 & ~(USART_CR1_M0 | USART_CR1_PCE | USART_CR1_PS)) |
                  USART_CR1_M0 | USART_CR1_PCE;
}
void frame_typed() { CR1::modify(CR1::M0(DataBits::Nine), CR1::PARITY(Parity::Even)); }

void deat_cmsis(std::uint32_t t) {
    USART1->CR1 = (USART1->CR1 & ~USART_CR1_DEAT) |
                  ((t << USART_CR1_DEAT_Pos) & USART_CR1_DEAT);
}
void deat_typed(std::uint32_t t) { CR1::modify(CR1::DEAT(t)); }

void clear_cmsis() { EXTI->PR1 = EXTI_PR1_PIF13; }
void clear_typed() { Exti::PR1::clear(Exti::PR1::PIF13); }

void start_cmsis() {
    USART1->BRR = 35;
    USART1->CR1 = USART1->CR1 | USART_CR1_UE | USART_CR1_TE | USART_CR1_RE;
}
void start_typed() {
    Usart1::BRR::write(Usart1::BRR::DIV(35));
    CR1::modify(CR1::UE(true), CR1::TE(true), CR1::RE(true));
}
}
```

```cpp title="cost_main.cpp"
#include <cstdint>
extern "C" {
void frame_macro(); void frame_cmsis(); void frame_typed();
void deat_cmsis(std::uint32_t); void deat_typed(std::uint32_t);
void clear_cmsis(); void clear_typed();
void start_cmsis(); void start_typed();
void EXTI15_10_IRQHandler() {}
}
int main() {
    frame_macro(); frame_cmsis(); frame_typed();
    deat_cmsis(3); deat_typed(3);
    clear_cmsis(); clear_typed();
    start_cmsis(); start_typed();
}
```

```bash title="cost.sh"
#!/usr/bin/env bash
# Bytes per function, then instructions run per call. Usage: ./cost.sh -Os
set -eu
opt=$1
flags="-std=c++17 -mcpu=cortex-m4 -mthumb -Wall -Wextra -fno-exceptions -fno-rtti
  -ffreestanding -I. -Itarget -isystem st/Include -isystem arm/CMSIS/Core/Include"
arm-none-eabi-g++ $flags $opt -c cost.cpp -o gcc.o
inc=$(arm-none-eabi-g++ -print-sysroot)/include
cxx=$(arm-none-eabi-g++ -dumpversion)
${CLANG:-clang++} --target=armv7em-none-eabi $flags $opt -isystem "$inc/c++/$cxx" \
  -isystem "$inc/c++/$cxx/arm-none-eabi/thumb/v7e-m/nofp" -isystem "$inc" -c cost.cpp -o clang.o
for o in gcc clang; do
  echo "$o:" $(arm-none-eabi-nm -S --radix=d $o.o |
    awk '/ (frame|deat|clear|start)_/ {print $4, $2 + 0 ","}')
done
arm-none-eabi-g++ $flags -Os -nostdlib -T stm32l475.ld startup.cpp cost_main.cpp gcc.o -lgcc -o cost.elf
qemu-system-arm -M b-l475e-iot01a -display none -semihosting -accel tcg,one-insn-per-tb=on \
  -d exec,nochain -D exec.log -kernel cost.elf < /dev/null
echo "instructions:" $(python3 count.py exec.log)
```

```python title="count.py"
import re, sys
count, name = {}, None  # instructions run inside each measured function and its callees
for line in open(sys.argv[1], errors="replace"):
    m = re.match(r"Trace .*\] ?(\S*)$", line)
    if not m:
        continue
    if re.fullmatch(r"(frame|deat|clear|start)_\w+", m[1]):
        name = m[1]
    elif m[1] == "main":
        name = None
    if name:
        count[name] = count.get(name, 0) + 1
print(*(f"{k} {v}" for k, v in count.items()), sep="\n")
```

</details>

## 정리

- W1C 레지스터에 `|=`를 쓰면 대기 중인 다른 플래그까지 지웁니다. 신호가 겹칠 때만 나타나므로 하나씩 시험해서는 보이지 않습니다.
- 필드에 소속 레지스터를, 레지스터에 접근 방식을 적으면 이 실수가 "그런 함수가 없다"는 컴파일 오류가 됩니다.
- 순서, 클록, 인터럽트와의 경합, 매뉴얼과 다른 헤더는 타입을 통과합니다. 플래그는 지우고 나서 처리합니다.
- 레지스터를 한두 번 만지는 함수 넷은 `-Os`에서 벤더 헤더와 명령이 같았고, GCC `-Og`에서도 실행하는 명령 수가 같았습니다. 디버그 빌드에는 `-O0` 대신 `-Og`를 씁니다. 자기 코드는 `cost.sh`로 확인합니다.
- 하나만 바꾼다면 인터럽트 플래그를 지우는 레지스터부터 바꿉니다.

## 다음 글

[Part 5-02: GPIO 추상화 패턴](/blog/embedded/embedded-cpp/part5-02-gpio-abstraction)은 같은 생각을 핀에 적용합니다. 핀 하나에는 여러 레지스터의 비트가 흩어져 있으므로, 레지스터가 아니라 핀을 타입으로 만들고 보드의 핀 목록에서 중복과 잘못된 연결을 찾습니다.

## 참고 자료

- ST [RM0351 Rev 11](https://www.st.com/resource/en/reference_manual/rm0351-stm32l47xxx-stm32l48xxx-stm32l49xxx-and-stm32l4axxx-advanced-armbased-32bit-mcus-stmicroelectronics.pdf) — 접근 방식 약어(1.2), 주변장치 클록(6.2.19), `EXTI_SWIER1`과 `EXTI_PR1`(14.5.5, 14.5.6), `RTC_ISR`(38.6.4), `USART_CR1`과 `USART_ICR`(40.8.1, 40.8.9)
- ST [UM2153 Rev 5](https://www.st.com/resource/en/user_manual/um2153-discovery-kit-for-iot-node-multichannel-communication-with-stm32l4-stmicroelectronics.pdf) — 버튼 PC13과 LSM6DSL INT1 PD11, [LSM6DSL 데이터시트 Rev 7](https://www.st.com/resource/en/datasheet/lsm6dsl.pdf) 9.9절 — data-ready의 latched 방식
- CMSIS: [`stm32l475xx.h` v1.7.4](https://github.com/STMicroelectronics/cmsis-device-l4/blob/v1.7.4/Include/stm32l475xx.h), [`stm32f407xx.h` v2.6.10](https://github.com/STMicroelectronics/cmsis-device-f4/blob/v2.6.10/Include/stm32f407xx.h) — 두 칩의 `USART_CR1_UE_Pos`
- ST HAL v1.13.5: [`stm32l4xx_hal_gpio.h`](https://github.com/STMicroelectronics/stm32l4xx-hal-driver/blob/v1.13.5/Inc/stm32l4xx_hal_gpio.h) — `__HAL_GPIO_EXTI_CLEAR_IT`, [`stm32l4xx_hal_tim.h`](https://github.com/STMicroelectronics/stm32l4xx-hal-driver/blob/v1.13.5/Inc/stm32l4xx_hal_tim.h) — `__HAL_TIM_CLEAR_FLAG`
- QEMU v11.2.0: [`stm32l4x5_exti.c`](https://github.com/qemu/qemu/blob/v11.2.0/hw/misc/stm32l4x5_exti.c) — `SWIER1`과 1을 써서 지우는 `PR1`, [`stm32l4x5_usart.c`](https://github.com/qemu/qemu/blob/v11.2.0/hw/char/stm32l4x5_usart.c) — `RDR`을 읽으면 지워지는 `RXNE`, [`stm32f4xx_exti.c`](https://github.com/qemu/qemu/blob/v11.2.0/hw/misc/stm32f4xx_exti.c) — 저장만 하는 `SWIER`
- C++ 초안: volatile 접근은 C++17 [\[intro.execution\]](https://timsong-cpp.github.io/cppwp/n4659/intro.execution)과 C++20 [\[intro.abstract\]](https://timsong-cpp.github.io/cppwp/n4861/intro.abstract), `reinterpret_cast`는 C++17 [\[expr.const\]](https://timsong-cpp.github.io/cppwp/n4659/expr.const)와 C++20 [\[expr.const\]](https://timsong-cpp.github.io/cppwp/n4861/expr.const), 템플릿 인자는 [\[temp.arg.nontype\]](https://timsong-cpp.github.io/cppwp/n4861/temp.arg.nontype)
- [P2327R1](https://www.open-std.org/jtc1/sc22/wg21/docs/papers/2021/p2327r1.pdf) — `volatile`의 비트 연산 대입을 deprecated에서 되돌린 제안
- Raspberry Pi pico-sdk 2.1.1: [`timer.h`](https://github.com/raspberrypi/pico-sdk/blob/2.1.1/src/rp2040/hardware_regs/include/hardware/regs/timer.h) — `TIMELR`과 `TIMEHR`의 읽는 순서

## 관련 항목

- [Part 5-03: Peripheral 추상화](/blog/embedded/embedded-cpp/part5-03-peripheral-abstraction) — 레지스터 위에서 전송이 언제 끝났는지를 타입에 담는 방법
- [Part 4-05: Type-safe Flags](/blog/embedded/embedded-cpp/part4-05-type-safe-flags) — 레지스터가 아니라 함수 사이를 오가는 플래그 값을 `enum class`와 `Flags<E>`로 나누는 방법
- [Part 2-07: Template 비용](/blog/embedded/embedded-cpp/part2-07-templates-cost) — 템플릿이 코드 크기를 늘리는 경우
- [Modern Recipes 4-02: MMIO 레지스터 직접 접근](/blog/embedded/modern-recipes/part4-02-mmio-access) — `volatile`이 막는 최적화, CMSIS 구조체, 인터럽트와의 경합 실험
- [Performance Engineering 3-07: MMIO 접근 검증](/blog/embedded/performance-engineering/part3-07-mmio) — 같은 W1C 사고를 NVIC에서 재현하고, 읽기 횟수와 접근 폭이 최적화에 따라 달라지는 것을 확인하는 방법
- [Modern Recipes 4-05: 인터럽트 처리](/blog/embedded/modern-recipes/part4-05-interrupt-handling) — EXTI와 NVIC 설정부터 핸들러까지
