---
title: "Type-safe Flags 패턴 — Enum Class·Strong Typedef·Tag"
slug: "embedded/embedded-cpp/part4-05-type-safe-flags"
date: 2026-05-01T09:33:00
description: "UART 플래그 하나를 DMA 설정에 섞어 전송 방향이 뒤집히는 실수를 재현하고, enum class와 Flags 타입으로 막습니다. 번호가 섞이는 실수는 tag로 막습니다. 타입으로도 못 막는 실수와 Cortex-M4 비용까지 컴파일해 확인합니다."
series: "Embedded C++ for Real Systems"
seriesOrder: 33
tags: [cpp, embedded, enum-class, bit-flags, type-safe]
type: tech
topics: ["embedded"]
---

## 한 줄 요약

> **플래그의 종류를 타입으로 나누면 다른 종류의 플래그나 정수를 섞은 실수는 컴파일 오류가 됩니다.** 어떤 비트가 플래그인지 목록까지 적으면 이름 없는 비트를 켜는 실수도 막힙니다. 같은 종류에서 다른 플래그를 고르거나, `|=` 대신 `=`를 쓰거나, 인터럽트와 겹치는 실수는 그대로 통과합니다. Cortex-M4 `-Os`에서 `enum class`의 비용은 C 매크로와 같았습니다. 이 글에서 만드는 `Flags<E>`는 비트를 끌 때 `&= ~x`를 쓰면 더 크고, 전용 함수 `remove(x)`를 쓰면 같았습니다.

## 어떤 문제를 푸는가

UART로 들어오는 바이트를 DMA가 버퍼에 옮기게 하려면 레지스터 두 곳을 건드립니다. UART의 `USART_CR3`에서는 "받은 바이트를 DMA에 넘겨라"를 뜻하는 `DMAR`을 켜고, DMA의 `DMA_SxCR`에는 옮기는 방법을 적습니다. 둘 다 수신용 설정이라 `DMAR`을 DMA 쪽에 넣기 쉽습니다. 그 실수와, C로 플래그를 다룰 때 나오는 실수 셋을 함께 돌려 봅니다.

```cpp title="first.cpp"
#include "dma.h"

// Names and positions from stm32f407xx.h
#define USART_CR3_DMAR (1u << 6)     // UART: ask the DMA to move received bytes
#define DMA_SxCR_EN    (1u << 0)     // DMA: start
#define DMA_SxCR_TCIE  (1u << 4)     // DMA: interrupt when the transfer is complete
#define DMA_SxCR_MINC  (1u << 10)    // DMA: move to the next memory address

void dma_start(uint32_t options, uint32_t count) {
    stream.ndtr = count;
    stream.cr = options | DMA_SxCR_EN;
}

int main() {
    dma_start(DMA_SxCR_MINC | DMA_SxCR_TCIE, 64);
    show("intended:     ");

    dma_start(DMA_SxCR_MINC | DMA_SxCR_TCIE | USART_CR3_DMAR, 64);
    show("wrong kind:   ");

    dma_start(64, DMA_SxCR_MINC | DMA_SxCR_TCIE);
    show("swapped:      ");
    put_num("              ndtr=", stream.ndtr);

    dma_start(DMA_SxCR_MINC | DMA_SxCR_TCIE, 64);
    stream.cr = stream.cr & !DMA_SxCR_TCIE;     // turn the interrupt off
    show("! for ~:      ");

    dma_start(DMA_SxCR_MINC, 64);
    stream.cr = DMA_SxCR_TCIE;                  // turn the interrupt on
    show("= for |=:     ");
    return 0;
}
```

레지스터는 RAM에 둔 대역이고, `show()`는 그 값에서 전송 방향을 풀어 찍습니다. GCC 14.2.1의 `-Wall -Wextra`에서 경고가 하나도 없습니다.

```text
$ ./run.sh none first.cpp -Wall -Wextra
intended:     peripheral -> memory  cr=0x411
wrong kind:   memory -> peripheral  cr=0x451
swapped:      memory -> peripheral  cr=0x41
              ndtr=1040
! for ~:      peripheral -> memory  cr=0x0
= for |=:     peripheral -> memory  cr=0x10
```

첫 줄만 의도한 값입니다.

- **`wrong kind`는 전송 방향이 뒤집혔습니다.** `DMAR`은 6번 비트인데, `DMA_SxCR`에서 6번은 방향을 정하는 두 비트 가운데 하나입니다. 버퍼를 채우는 대신 버퍼의 내용을 UART로 보내라는 설정이 됐습니다.
- **`swapped`는 인자의 순서가 바뀌었습니다.** 개수 64가 설정이 되고, 설정 `0x410`이 개수 1040이 됐습니다.
- **`! for ~`는 모두 꺼졌습니다.** `~`는 비트를 뒤집고 `!`는 참과 거짓을 뒤집습니다. 0이 아닌 값의 `!`는 0이라서, 비트 하나를 끄려던 줄이 레지스터를 0으로 만들었습니다.
- **`= for |=`는 나머지가 지워졌습니다.** 인터럽트를 더하려다 `MINC`와 `EN`을 잃었습니다.

![USART_CR3와 DMA_SxCR의 10번부터 0번 비트. USART_CR3의 6번 DMAR을 DMA_SxCR에 넣으면 7번과 6번으로 된 방향 필드 DIR이 01이 되어 메모리에서 주변장치로 바뀐다](/images/blog/embedded-cpp/diagrams/part4-05-same-bit.svg)

컴파일러가 조용한 것은 당연합니다. 매크로는 모두 부호 없는 정수이고, 컴파일러에게는 `1u << 6`에 "UART의 것"이라는 표시가 없습니다.

이 글의 질문은 이것입니다. **어떤 실수를 타입이 막고, 어떤 실수는 타입으로도 못 막나.** 실수 하나를 막을 때마다 꼭 필요한 도구만 더하고, 끝에서 네 가지 방식에 같은 실수를 넣어 비교합니다. 결론부터 보려면 [네 방식에 같은 실수를 넣습니다](#네-방식에-같은-실수를-넣습니다)와 [무엇을 고를까](#무엇을-고를까)로 건너가도 됩니다.

여기서 다루는 것은 함수 사이를 오가는 **플래그 값**입니다. 레지스터마다 할 수 있는 일을 타입에 적는 방법은 [Part 5-01](/blog/embedded/embedded-cpp/part5-01-register-abstraction)이 맡습니다.

## 실험 준비

준비물은 [Part 1-03의 실험 준비](/blog/embedded/embedded-cpp/part1-03-runtime-requirements#실험-준비)와 같습니다. Arm GNU Toolchain 14.2.Rel1(GCC 14.2.1)을 `PATH` 앞에 두고 QEMU 11.2.0의 Cortex-M4 보드 모델에서 실행합니다. 그 글의 `board.h`, `board.cpp`, `port.cpp`, `run.sh`와 [Part 1-07](/blog/embedded/embedded-cpp/part1-07-linker-scripts#링커-스크립트-예시--sram과-ccm을-분리하기)의 `memory.ld`를 새 폴더에 복사하고, 이 글의 파일도 같은 곳에 둡니다. 스크립트에는 `chmod +x *.sh`를 한 번 실행합니다.

DMA 레지스터는 RAM 변수로 대신합니다. 이 글이 확인할 것은 **레지스터에 어떤 값이 써지는가**이고, 그 값은 대역으로도 정확히 보입니다. 그 값을 받은 DMA가 실제로 데이터를 옮기는 모습은 실물 보드에서만 볼 수 있습니다.

```cpp title="dma.h"
#pragma once
#include "board.h"

// RAM stand-ins for DMA_SxCR and DMA_SxNDTR of one STM32F407 stream.
struct DmaStream { volatile uint32_t cr, ndtr; };
inline DmaStream stream;

inline void show(const char* name) {                 // CR bits 7:6 are the direction
    static const char* const direction[] = {"peripheral -> memory", "memory -> peripheral",
                                            "memory -> memory    ", "reserved            "};
    put(name);
    put(direction[(stream.cr >> 6) & 3]);
    put_num("  cr=0x", stream.cr, 16);
}
```

비트의 위치와 방향 값은 STM32F407의 CMSIS 헤더와 ST HAL에서 확인했습니다. 아래에서 오류 메시지를 실을 때는 소스를 되풀이하는 줄과 `note:`를, 실행 결과를 실을 때는 `run.sh`가 찍는 크기 두 줄과 `exit=0`을 뺐습니다.

## 종류마다 타입을 하나씩 만듭니다

첫 실수를 막으려면 DMA의 플래그와 UART의 플래그가 다른 타입이어야 합니다. `enum class`가 그런 타입을 만듭니다. 옛 `enum`과 달리 정수로 저절로 바뀌지 않고, 이름도 `DmaOption::Tcie`처럼 소속을 붙여 부릅니다.

```cpp title="typed.cpp"
#include "dma.h"

enum class DmaOption : uint32_t {    // DMA_SxCR
    Dmeie = 1u << 1, Teie = 1u << 2, Htie = 1u << 3, Tcie = 1u << 4, Circ = 1u << 8, Minc = 1u << 10
};
enum class UartDma : uint32_t { Dmar = 1u << 6, Dmat = 1u << 7 };        // USART_CR3

constexpr DmaOption operator|(DmaOption a, DmaOption b) {
    return static_cast<DmaOption>(static_cast<uint32_t>(a) | static_cast<uint32_t>(b));
}

void dma_start(DmaOption options, uint32_t count) {
    stream.ndtr = count;
    stream.cr = static_cast<uint32_t>(options) | 1u;     // 1u: EN
}

int main() {
#if defined(WRONG_KIND)
    dma_start(DmaOption::Minc | DmaOption::Tcie | UartDma::Dmar, 64);
#elif defined(SWAPPED)
    dma_start(64, DmaOption::Minc | DmaOption::Tcie);
#else
    dma_start(DmaOption::Minc | DmaOption::Tcie, 64);
#endif
    show("typed:        ");
    return 0;
}
```

`enum class`에는 `|`가 없습니다. 그래서 `DmaOption`끼리 더하는 `operator|`를 직접 적었습니다. 안에서 정수로 바꿔 계산하고 다시 `DmaOption`으로 돌려줍니다. 두 실수를 하나씩 켜서 컴파일합니다.

```text
$ ./run.sh none typed.cpp -DWRONG_KIND
typed.cpp:19:49: error: no match for 'operator|' (operand types are 'DmaOption' and 'UartDma')
$ ./run.sh none typed.cpp -DSWAPPED
typed.cpp:21:15: error: cannot convert 'int' to 'DmaOption'
```

종류가 다른 플래그를 더하는 줄과 순서가 바뀐 줄에서 각각 멈췄습니다. 실수를 켜지 않으면 `cr=0x411`이 나옵니다. 아무 옵션도 켜지 않으려면 `dma_start({}, 64)`라고 적습니다. `0`은 정수라서 거절됩니다.

`enum class` 뒤의 `: uint32_t`는 기반 타입(underlying type), 곧 값을 담는 정수 타입입니다. 적지 않으면 `int`이고, 31번 비트를 넣는 순간 멈춥니다.

```text
error: enumerator value '2147483648' is outside the range of underlying type 'int'
```

레지스터의 플래그라면 언제나 부호 없는 타입을 적습니다. 옛 `enum`에서 기반 타입을 적지 않으면 더 조용한 문제가 있습니다. 그런 `enum`이 가질 수 있는 값은 적어 둔 이름을 모두 담는 데 필요한 비트 수까지이고, 그 밖의 정수를 `static_cast`로 바꾸면 미정의 동작입니다.

## 연산자를 한 벌 갖춥니다

`|` 하나로는 플래그를 끄거나 검사할 수 없습니다. `&`, `^`, `~`와 `|=`, `&=`, `^=`까지 한 벌이 필요하고, 모두 `operator|`와 모양이 같습니다. enum마다 손으로 적는 대신 매크로로 찍어 냅니다.

<details>
<summary><code>flag_ops.h</code> — 연산자 일곱 개를 찍어 내는 매크로와 검사 함수 둘</summary>

```cpp title="flag_ops.h"
#pragma once
#include <type_traits>

// Write this line right after the enum, in the same namespace.
#define DEFINE_FLAG_OPS(E)                                                        \
    constexpr E operator|(E a, E b) {                                             \
        using U = std::underlying_type_t<E>;                                      \
        return static_cast<E>(static_cast<U>(a) | static_cast<U>(b));             \
    }                                                                             \
    constexpr E operator&(E a, E b) {                                             \
        using U = std::underlying_type_t<E>;                                      \
        return static_cast<E>(static_cast<U>(a) & static_cast<U>(b));             \
    }                                                                             \
    constexpr E operator^(E a, E b) {                                             \
        using U = std::underlying_type_t<E>;                                      \
        return static_cast<E>(static_cast<U>(a) ^ static_cast<U>(b));             \
    }                                                                             \
    constexpr E operator~(E a) {                                                  \
        using U = std::underlying_type_t<E>;                                      \
        return static_cast<E>(~static_cast<U>(a));                                 \
    }                                                                             \
    constexpr E& operator|=(E& a, E b) { return a = a | b; }                      \
    constexpr E& operator&=(E& a, E b) { return a = a & b; }                      \
    constexpr E& operator^=(E& a, E b) { return a = a ^ b; }

template <typename E> constexpr bool has_all(E value, E wanted) {
    return (value & wanted) == wanted;
}
template <typename E> constexpr bool has_any(E value, E wanted) {
    return (value & wanted) != E{};
}
```

</details>

`DEFINE_FLAG_OPS(DmaOption)` 한 줄을 enum 바로 아래에 적으면 C와 같은 모양으로 쓸 수 있습니다. C++14부터 됩니다.

```cpp
DmaOption options = DmaOption::Minc | DmaOption::Tcie;
options |= DmaOption::Circ;                 // add
options &= ~DmaOption::Tcie;                // remove
options ^= DmaOption::Htie;                 // flip
if (has_all(options, DmaOption::Minc | DmaOption::Circ)) { /* both are set */ }
if (has_any(options, DmaOption::Htie | DmaOption::Tcie)) { /* at least one is set */ }
```

검사를 함수 둘로 나눈 데는 까닭이 있습니다. C에서 `if (status & (FE | ORE))`라고 쓰면 "하나라도"입니다. "둘 다"를 뜻했다면 틀린 코드인데 겉으로는 구별되지 않습니다. 이름으로 나누면 드러납니다. 빈 값을 물으면 `has_all`은 참, `has_any`는 거짓입니다.

연산자를 직접 정했기 때문에, 정하지 않은 것은 쓸 수 없습니다. 도입부의 `!`가 여기서 막힙니다. C에서 자주 나오는 우선순위 실수도 함께 막힙니다. `==`가 `&`보다 먼저 계산되므로 `options & Tcie == Tcie`는 `options & (Tcie == Tcie)`이고, 괄호 안은 `bool`입니다. 뒤에 나올 `matrix.cpp`를 컴파일한 메시지이고, 거기서는 플래그 enum의 이름이 `Option`입니다.

```text
error: no match for 'operator!' (operand type is 'const Option')
error: no match for 'operator&' (operand types are 'Set' {aka 'Option'} and 'bool')
```

### 작은 타입에서 `~`는 `int`가 됩니다

`uint8_t`에 `~`를 쓰면 먼저 `int`로 넓어진 다음 뒤집힙니다. `uint8_t mask = 0x0f`일 때 `~mask`는 `0xf0`이 아니라 `0xfffffff0`이라서, `uint8_t` 값과 비교하면 언제나 다릅니다. `operator~`는 결과를 다시 원래 enum으로 바꾸므로 `enum class`에서는 이 문제가 없습니다.

## 연산자만으로는 세 가지가 남습니다

여기까지면 도입부의 네 실수 가운데 셋이 막힙니다. 그런데 연산자를 열어 준 탓에 생기는 구멍이 있습니다.

**첫째, `~`가 이름 없는 비트까지 켭니다.** "완료 인터럽트만 빼고 다"를 `~DmaOption::Tcie`로 적어 봅니다.

```cpp title="tilde.cpp"
#include "dma.h"
#include "flag_ops.h"

enum class DmaOption : uint32_t {
    Dmeie = 1u << 1, Teie = 1u << 2, Htie = 1u << 3, Tcie = 1u << 4, Circ = 1u << 8, Minc = 1u << 10
};
DEFINE_FLAG_OPS(DmaOption)

int main() {
    const DmaOption quiet = ~DmaOption::Tcie;        // "everything but the interrupt"
    stream.cr = static_cast<uint32_t>(quiet);
    show("~Tcie:        ");
    return 0;
}
```

```text
$ ./run.sh none tilde.cpp
~Tcie:        reserved              cr=0xffffffef
```

방향은 정해지지 않은 값이 됐고, 이름을 붙인 적 없는 비트가 모두 켜졌습니다. `&= ~x`처럼 끌 때만 쓰면 괜찮지만, 타입은 둘을 구별하지 않습니다.

**둘째, 조합을 플래그 하나로 넘길 수 있습니다.** `DmaOption::Minc | DmaOption::Tcie`의 타입도 `DmaOption`입니다. 플래그 하나를 받아 이름을 찾는 함수에 조합을 넘겨도 컴파일되고, 맞는 이름이 없는 값이 들어갑니다.

**셋째, 모든 enum에 연산자를 열면 플래그가 아닌 것까지 더해집니다.** 매크로가 번거로워 템플릿 하나로 합치는 경우입니다.

```cpp title="open.cpp"
#include "dma.h"
#include <type_traits>
template <typename E, std::enable_if_t<std::is_enum_v<E>, int> = 0>      // every enum
constexpr E operator|(E a, E b) {
    return static_cast<E>(static_cast<uint32_t>(a) | static_cast<uint32_t>(b));
}
enum class Direction : uint32_t { PeripheralToMemory, MemoryToPeripheral, MemoryToMemory };
int main() {
    const auto both = Direction::MemoryToPeripheral | Direction::MemoryToMemory;
    stream.cr = static_cast<uint32_t>(both) << 6;
    show("two directions: ");
    return 0;
}
```

```text
$ ./run.sh none open.cpp
two directions: reserved              cr=0xc0
```

`Direction`은 셋 가운데 하나를 고르는 값입니다. 1과 2를 더한 3은 ST HAL이 정의한 세 방향 어디에도 없습니다. 연산자가 없었다면 막혔을 실수를 템플릿이 되살렸습니다.

첫째와 셋째는 컴파일러가 이 enum이 **플래그인지, 그렇다면 어떤 비트가 플래그인지** 몰라서 생깁니다. 둘째는 플래그 하나와 조합의 타입이 같아서 생깁니다.

## 플래그 목록을 타입에 적습니다

그래서 목록을 적게 합니다. 목록이 있는 enum에만 연산자를 열고, `~`는 목록에 있는 비트만 뒤집습니다. 조합은 enum이 아니라 `Flags<E>`라는 다른 타입으로 만듭니다.

![~Tcie의 결과를 비트로 비교한 그림. 32비트를 모두 뒤집으면 0xffffffef가 되어 이름 없는 비트까지 켜지고, 목록에 있는 여섯 비트만 뒤집으면 0x50e가 되어 7번과 6번의 방향 비트는 0으로 남는다](/images/blog/embedded-cpp/diagrams/part4-05-unnamed-bits.svg)

먼저 쓰는 쪽입니다. enum 아래에 목록을 한 번 적습니다.

```cpp title="uart_dma.h"
#pragma once
#include "dma.h"
#include "flags.h"

enum class DmaOption : uint32_t {                              // DMA_SxCR
    Dmeie = 1u << 1, Teie = 1u << 2, Htie = 1u << 3, Tcie = 1u << 4, Circ = 1u << 8, Minc = 1u << 10
};
template <> struct FlagsOf<DmaOption>
    : FlagList<DmaOption::Dmeie, DmaOption::Teie, DmaOption::Htie, DmaOption::Tcie,
               DmaOption::Circ, DmaOption::Minc> {};

enum class UartDma : uint32_t { Dmar = 1u << 6, Dmat = 1u << 7 };                  // USART_CR3
template <> struct FlagsOf<UartDma> : FlagList<UartDma::Dmar, UartDma::Dmat> {};

enum class Direction : uint32_t { PeripheralToMemory, MemoryToPeripheral, MemoryToMemory };

inline void dma_start(Direction direction, Flags<DmaOption> options, uint32_t count) {
    stream.ndtr = count;
    stream.cr = options.bits() | static_cast<uint32_t>(direction) << 6 | 1u;       // 1u: EN
}
```

`dma_start()`의 두 번째 매개변수가 `Flags<DmaOption>`으로 바뀌었습니다. `DmaOption` 하나, 여럿을 더한 값, `{}`를 모두 받습니다. 방향은 목록이 없는 다른 타입이라 이 자리에 들어오지 못합니다.

구현은 한 헤더입니다.

```cpp title="flags.h"
#pragma once
#include <stdint.h>
#include <type_traits>

// The flags of one enum: each is a single bit, and no two share a bit.
template <auto... Flag> struct FlagList {
    static_assert(((uint32_t(Flag) != 0 && (uint32_t(Flag) & (uint32_t(Flag) - 1)) == 0) && ...),
                  "a flag must be exactly one bit");
    static_assert((uint64_t{0} + ... + uint32_t(Flag)) == (uint32_t{0} | ... | uint32_t(Flag)),
                  "two flags share a bit");
    static constexpr uint32_t mask = (uint32_t{0} | ... | uint32_t(Flag));
    template <typename E> static constexpr bool all_are = (std::is_same_v<decltype(Flag), E> && ...);
};
template <typename E> struct FlagsOf : FlagList<> {};          // mask 0: E is not a flag enum
template <typename E> constexpr bool is_flag_v = std::is_enum_v<E> && FlagsOf<E>::mask != 0;

// One flag is an E. A combination, or none at all, is a Flags<E>.
template <typename E> class Flags {
    static_assert(is_flag_v<E>, "list the flags of this enum in FlagsOf<E>");
    static_assert(FlagsOf<E>::template all_are<E>, "FlagsOf<E> lists a flag of another type");
    using U = std::underlying_type_t<E>;
    static_assert(std::is_unsigned_v<U> && sizeof(U) <= 4, "use uint8_t, uint16_t or uint32_t");
    U bits_ = 0;
    static constexpr Flags make(uint32_t bits) {
        Flags f;
        f.bits_ = static_cast<U>(bits);
        return f;
    }

public:
    constexpr Flags() = default;                               // no flag is set
    constexpr Flags(E flag) : bits_(static_cast<U>(flag)) {}
    static constexpr Flags from_bits(uint32_t raw) { return make(raw & FlagsOf<E>::mask); }
    constexpr uint32_t bits() const { return bits_; }

    constexpr bool has_all(Flags wanted) const { return (bits_ & wanted.bits_) == wanted.bits_; }
    constexpr bool has_any(Flags wanted) const { return (bits_ & wanted.bits_) != 0; }
    constexpr void remove(Flags f) { bits_ = static_cast<U>(bits_ & ~f.bits_); }

    friend constexpr Flags operator|(Flags a, Flags b) { return make(a.bits() | b.bits()); }
    friend constexpr Flags operator&(Flags a, Flags b) { return make(a.bits() & b.bits()); }
    friend constexpr Flags operator^(Flags a, Flags b) { return make(a.bits() ^ b.bits()); }
    friend constexpr Flags operator~(Flags a) { return from_bits(~a.bits()); }
    friend constexpr bool operator==(Flags a, Flags b) { return a.bits_ == b.bits_; }
    friend constexpr bool operator!=(Flags a, Flags b) { return a.bits_ != b.bits_; }
    constexpr Flags& operator|=(Flags b) { return *this = *this | b; }
    constexpr Flags& operator&=(Flags b) { return *this = *this & b; }
    constexpr Flags& operator^=(Flags b) { return *this = *this ^ b; }
};

template <typename E, std::enable_if_t<is_flag_v<E>, int> = 0>
constexpr Flags<E> operator|(E a, E b) { return Flags<E>(a) | b; }
template <typename E, std::enable_if_t<is_flag_v<E>, int> = 0>
constexpr Flags<E> operator~(E a) { return ~Flags<E>(a); }
```

위에서부터 네 부분입니다.

- **`FlagList`는 목록을 검사합니다.** `template <auto... Flag>`는 값을 몇 개든 받는 템플릿이고, `...`은 받은 값 모두에 같은 식을 적용합니다(C++17). `x & (x - 1)`은 가장 낮은 1을 지우므로, 결과가 0이면 비트가 하나입니다. 4는 `4 & 3`이 0이라 통과하고, 3은 `3 & 2`가 2라서 걸립니다. 겹치는 비트가 없으면 모두 더한 값과 모두 OR한 값이 같습니다. 1을 두 번 적으면 합은 2인데 OR는 1이라 걸립니다.
- **`FlagsOf<E>`는 enum과 목록을 잇는 trait입니다.** 기본은 빈 목록이고, 특수화한 enum만 플래그가 됩니다. [Part 2-09](/blog/embedded/embedded-cpp/part2-09-type-traits)에서 만든 trait와 같은 구조입니다.
- **`Flags<E>`는 조합입니다.** 정수를 받는 생성자가 없으므로 정수를 그대로 넣을 수 없습니다. `from_bits()`로 넣으면 목록에 없는 비트는 버려집니다. 목록에 다른 enum의 플래그를 적으면 두 번째 `static_assert`에 걸립니다. 빈 값은 `{}`, 모두 켠 값은 `~Flags<DmaOption>{}`입니다.
- **마지막 두 템플릿은 enum에서 조합을 만듭니다.** `DmaOption::Minc | DmaOption::Tcie`에는 양쪽 다 `Flags`가 없어서 컴파일러가 클래스 안의 `operator|`를 찾지 않습니다. 그래서 enum 둘을 받는 연산자를 밖에 따로 둡니다. `enable_if_t`가 목록 없는 enum을 [후보에서 뺍니다](/blog/embedded/embedded-cpp/part2-09-type-traits#목록-맞지-않는-함수를-후보에서-뺍니다). C++20이라면 `template <typename E> concept FlagEnum = is_flag_v<E>;`를 적고 `template <FlagEnum E>`로 바꿉니다([Part 2-10](/blog/embedded/embedded-cpp/part2-10-concepts#concept-정의)).

목록이 있으니 enum을 잘못 적은 것도 드러납니다. `A = 1, B = 2, C = 3`처럼 번호를 매기면 `C`는 `A | B`와 같은 값이 됩니다.

```text
flags.h:7:84: error: static assertion failed: a flag must be exactly one bit
flags.h:9:56: error: static assertion failed: two flags share a bit
```

C++ 표준도 라이브러리의 비트마스크 타입에 비슷한 조건을 둡니다. 모든 원소는 0이 아니고, 서로 겹치지 않아야 합니다. `~`의 결과를 제한하는 방식도 쓰이고 있습니다. LLVM의 `BitmaskEnum.h`는 enum에 가장 큰 플래그를 적게 하고, `~`를 그 비트까지로 자릅니다. 목록이 아니라 범위라서 사이의 빈 비트는 켜집니다.

### 연산자는 enum의 네임스페이스에서 찾습니다

`flags.h`의 `operator|`는 전역에 있습니다. enum이 `uart` 네임스페이스에 있고, 쓰는 곳인 `net`에 다른 `operator|`가 있으면 찾지 못합니다.

```text
ns.cpp:13:39: error: no match for 'operator|' (operand types are 'uart::Dma' and 'uart::Dma')
```

컴파일러는 이름을 안쪽부터 찾다가 하나라도 나오면 바깥은 보지 않습니다. 대신 인자의 타입이 선언된 네임스페이스를 따로 살핍니다. 이 규칙이 ADL(Argument-Dependent Lookup)입니다. 그래서 enum 옆에 이름을 들여놓으면 어디서든 찾습니다.

```cpp title="ns.cpp"
#include "flags.h"
namespace uart {
enum class Dma : uint32_t { Dmar = 1u << 6, Dmat = 1u << 7 };
#ifdef FIXED
using ::operator|;
using ::operator~;
#endif
}
template <> struct FlagsOf<uart::Dma> : FlagList<uart::Dma::Dmar, uart::Dma::Dmat> {};
namespace net {
struct Address { uint32_t value; };
constexpr Address operator|(Address a, Address b) { return {a.value | b.value}; }
constexpr auto both = uart::Dma::Dmar | uart::Dma::Dmat;
}
```

`-DFIXED`를 켜면 컴파일됩니다. LLVM도 네임스페이스마다 이런 `using` 선언을 넣는 매크로를 둡니다. `DEFINE_FLAG_OPS`는 enum 바로 아래에 연산자를 만들므로 이 문제가 없습니다. `FlagsOf` 특수화는 `Flags`가 있는 전역에 적어야 합니다.

### 조합을 이름으로 찍습니다

로그에 `0x2a`보다 `FE|ORE|RXNE`가 찍히면 읽기 쉽습니다. enum의 이름은 실행 중에 남지 않으므로 표나 `switch`를 직접 적습니다. 하나의 이름을 찾는 함수는 `UartStatus`를 받고, 조합을 찍는 함수는 `Flags<UartStatus>`를 받습니다. 조합을 `name()`에 넘기면 멈춥니다. 반대로 플래그 하나를 `write_names()`에 넘기는 것은 됩니다. 하나짜리 조합이기 때문입니다.

<details>
<summary><code>names.cpp</code> — 플래그 하나의 이름과 조합의 이름</summary>

```cpp title="names.cpp"
#include <stdio.h>
#include "flags.h"
#include "board.h"

enum class UartStatus : uint32_t {                             // USART_SR
    ParityError = 1u << 0, FramingError = 1u << 1, NoiseDetected = 1u << 2, Overrun = 1u << 3,
    DataReady = 1u << 5
};
template <> struct FlagsOf<UartStatus>
    : FlagList<UartStatus::ParityError, UartStatus::FramingError, UartStatus::NoiseDetected,
               UartStatus::Overrun, UartStatus::DataReady> {};
constexpr auto any_error = UartStatus::ParityError | UartStatus::FramingError |
                           UartStatus::NoiseDetected | UartStatus::Overrun;

const char* name(UartStatus one) {
    switch (one) {
    case UartStatus::ParityError: return "PE";
    case UartStatus::FramingError: return "FE";
    case UartStatus::NoiseDetected: return "NE";
    case UartStatus::Overrun: return "ORE";
    case UartStatus::DataReady: return "RXNE";
    }
    return "?";
}

// Writes "FE|ORE". Returns false when size is too small; text is then cut but still ends with 0.
bool write_names(Flags<UartStatus> set, char* text, size_t size) {
    if (size == 0) return false;
    text[0] = 0;
    size_t used = 0;
    for (uint32_t bit = 1; bit != 0; bit <<= 1) {
        const auto one = static_cast<UartStatus>(bit);
        if ((set.bits() & bit) == 0) continue;
        const int n = snprintf(text + used, size - used, "%s%s", used ? "|" : "", name(one));
        if (n < 0 || static_cast<size_t>(n) >= size - used) return false;
        used += static_cast<size_t>(n);
    }
    return true;
}

int main() {
    const uint32_t raw = 0xea;                                 // one read of USART_SR
    const auto status = Flags<UartStatus>::from_bits(raw);
    char text[24], small[8];
    write_names(status, text, sizeof text);
    put("status: "); put(text); put("\n");
    put(status.has_any(any_error) ? "any error: yes\n" : "any error: no\n");
    put(status.has_all(any_error) ? "all errors: yes\n" : "all errors: no\n");
    put(write_names(status, small, sizeof small) ? "small: " : "small (cut): ");
    put(small); put("\n");
#ifdef SET_AS_ONE
    put(name(UartStatus::Overrun | UartStatus::FramingError));
#endif
    return 0;
}
```

</details>

```text
$ ./run.sh nano names.cpp
status: FE|ORE|RXNE
any error: yes
all errors: no
small (cut): FE|ORE|
$ ./run.sh nano names.cpp -DSET_AS_ONE
names.cpp:52:34: error: cannot convert 'Flags<UartStatus>' to 'UartStatus'
```

상태 레지스터는 **한 번만 읽어** 변수에 담고, 그 값으로 모든 검사를 합니다. 비트마다 다시 읽으면 그 사이에 값이 바뀔 수 있습니다. `0xea`에는 전송 완료처럼 목록에 없는 비트도 켜져 있지만 `from_bits()`가 버렸습니다.

`any_error`는 `enum` 안이 아니라 밖에 둔 조합입니다. 플래그 네 개를 묶은 값이라 "하나의 플래그"가 아닙니다. `UartStatus` 안에 넣고 목록에도 적으면 앞의 `static_assert`에 걸립니다. 목록에 안 적으면 걸리지 않고 플래그 하나인 것처럼 통과하므로, 조합은 enum 밖에 둡니다.

버퍼에 이어 쓸 때는 `snprintf`에 전체 크기가 아니라 **남은** 크기 `size - used`를 넘깁니다. 전체 크기를 넘기면 버퍼 끝을 넘어 씁니다. 반환값이 남은 크기 이상이면 잘렸다는 뜻입니다. 8바이트 버퍼로 부른 마지막 줄이 그 경우입니다.

## 플래그가 아닌 값은 다른 타입으로 둡니다

모든 비트가 플래그는 아닙니다. 드라이버가 다루는 값은 세 가지로 나뉘고, 알맞은 타입도 다릅니다.

| 값 | 예 | 타입 |
| --- | --- | --- |
| 여럿을 함께 켤 수 있음 | 인터럽트 허용, `MINC` | `Flags<E>` |
| 여럿 가운데 하나 | 전송 방향, 핀의 모드 | 연산자 없는 `enum class` |
| 이름 없는 숫자 | 스트림 번호, 개수 | tag를 붙인 숫자 |

### 필드에 `|=`를 쓰면 옛 값과 섞입니다

전송 방향은 2비트 필드입니다. 지금 값이 `MemoryToMemory`(2)일 때 `|=`로 `MemoryToPeripheral`(1)을 넣으면 3이 됩니다. 필드는 먼저 비우고 새 값을 넣습니다.

```cpp
constexpr uint32_t with_direction(uint32_t cr, Direction d) {
    return (cr & ~(3u << 6)) | static_cast<uint32_t>(d) << 6;
}
```

`Direction`에는 목록이 없어서 `|`로 섞는 실수가 컴파일되지 않습니다. 필드의 폭과 위치까지 타입에 담는 방법은 [Part 5-01의 필드](/blog/embedded/embedded-cpp/part5-01-register-abstraction#3단계-usart_cr1에-값의-뜻과-폭을-적습니다)에 있습니다.

### 숫자에는 tag를 붙입니다

STM32F407에서 USART1 수신은 DMA2의 스트림 2나 5, 채널 4입니다. 여기서는 5를 씁니다. 둘 다 작은 정수라 순서를 바꿔 적기 쉽고, 이름을 하나씩 붙일 수 없으니 enum으로 만들기도 어색합니다. 이럴 때 정수를 구조체로 감싸 새 타입을 만듭니다. 이런 타입을 strong typedef라고 합니다. `typedef`나 `using`은 별명만 만들어 서로 섞이지만, 이것은 섞이지 않습니다.

```cpp title="numbers.cpp"
#include "board.h"

// A number with a name. Two tags give two types that do not mix.
template <typename Tag> struct Number {
    uint32_t value;
    explicit constexpr Number(uint32_t v) : value(v) {}
};
using StreamId = Number<struct StreamTag>;
using ChannelId = Number<struct ChannelTag>;

uint32_t cr[8];                                      // stand-ins for DMA2_S0CR ... DMA2_S7CR

void select_raw(uint32_t stream, uint32_t channel) { cr[stream] = channel << 25; }
void select(StreamId stream, ChannelId channel) { cr[stream.value] = channel.value << 25; }

int main() {
    select_raw(4, 5);                                // USART1_RX is stream 5, channel 4
    put_num("raw    stream 4: 0x", cr[4], 16);
    put_num("       stream 5: 0x", cr[5], 16);
    cr[4] = 0;
    select(StreamId{5}, ChannelId{4});
    put_num("typed  stream 4: 0x", cr[4], 16);
    put_num("       stream 5: 0x", cr[5], 16);
#ifdef SWAPPED
    select(ChannelId{4}, StreamId{5});
#endif
    return 0;
}
```

```text
$ ./run.sh none numbers.cpp
raw    stream 4: 0xa000000
       stream 5: 0x0
typed  stream 4: 0x0
       stream 5: 0x8000000
$ ./run.sh none numbers.cpp -DSWAPPED
numbers.cpp:25:12: error: could not convert 'Number<ChannelTag>(4)' from 'Number<ChannelTag>' to 'Number<StreamTag>'
```

순서가 바뀐 `select_raw(4, 5)`는 엉뚱한 스트림 4를 채널 5로 설정했습니다. `StreamTag`와 `ChannelTag`가 tag입니다. 정의도 없고 메모리도 차지하지 않으며, 템플릿 인자를 다르게 만들어 두 타입을 가르는 일만 합니다. `explicit`은 `select(5, 4)`처럼 정수가 저절로 바뀌는 것을 막습니다.

값을 담기만 한다면 `enum class StreamId : uint8_t {};`도 됩니다. 이름이 하나도 없는 enum이고, C++17부터 `StreamId{5}`로 만듭니다. 표준 라이브러리의 `std::byte`가 이렇게 정의되어 있습니다. 범위 검사나 멤버 함수를 넣을 생각이면 구조체 쪽이 낫습니다.

어느 쪽이든 `StreamId{9}`처럼 없는 번호는 막지 못합니다. 섞임을 막는 것과 값이 맞는지 보는 것은 다른 일이고, 범위는 생성자나 호출하는 쪽에서 검사합니다.

## 네 방식에 같은 실수를 넣습니다

이제 네 가지 방식을 나란히 놓습니다. C 매크로, 옛 `enum`, `enum class`와 `flag_ops.h`, 그리고 `Flags<E>`입니다. 옛 `enum`에도 같은 연산자를 줬습니다. 실수 열한 가지를 하나씩 넣어 컴파일했습니다.

| 실수 | 매크로 | `enum` | `enum class` + 연산자 | `Flags<E>` |
| --- | --- | --- | --- | --- |
| 다른 종류를 더해 함수에 넘김 | 통과 | 막음 | 막음 | 막음 |
| 다른 종류를 더해 레지스터에 바로 씀 | 통과 | **통과** | 막음 | 막음 |
| 정수 `64`를 그대로 넘김 | 통과 | 막음 | 막음 | 막음 |
| 끌 때 `~` 대신 `!` | 통과 | 막음 | 막음 | 막음 |
| `o & Tcie == Tcie` | 통과 | **통과** | 막음 | 막음 |
| 하나만 고르는 값을 `\|`로 더함 | 통과 | **통과** | 막음 | 막음 |
| `~`가 이름 없는 비트를 켬 | 통과 | 통과 | **통과** | 막음 |
| 조합을 플래그 하나로 넘김 | 통과 | 통과 | **통과** | 막음 |
| 플래그의 값이 비트 하나가 아님 | 통과 | 통과 | **통과** | 막음 |
| `static_cast<Option>(1u << 6)` | 통과 | 통과 | 통과 | **통과** |
| `\|=` 대신 `=` | 통과 | 통과 | 통과 | **통과** |

옛 `enum`은 함수의 매개변수에서는 버티지만, 정수를 받는 곳에서는 저절로 정수가 되어 뚫립니다. 레지스터가 바로 그런 곳입니다. `enum class`는 이 통로를 닫습니다. `Flags<E>`는 플래그 목록과, 조합을 따로 둔 타입으로 셋을 더 막습니다. 다만 `~` 줄의 "막음"은 컴파일 오류가 아닙니다. `~Tcie`는 그대로 컴파일되고, 이름 없는 비트가 켜지지 않을 뿐입니다. 마지막 두 줄은 네 방식 모두 통과시킵니다.

경고가 조금 돕기는 합니다. 우선순위 실수는 GCC와 Clang 모두 `-Wall`에서 경고합니다. 매크로에 쓴 `!`는 Clang만 경고합니다. 서로 다른 옛 `enum`을 더한 것은 `-std=c++20`부터 기본으로 경고하고, C++17에서는 `-Wenum-conversion`을 켜야 합니다. C++26은 이 연산을 금지합니다. Clang 23은 오류로 막고 GCC 16은 아직 경고만 합니다. 다만 경고는 오류로 올리지 않으면 지나가고, 옵션이 다른 프로젝트에서는 사라집니다.

`matrix.sh`가 이 표를 만듭니다. [Part 2-09의 `reject.sh`](/blog/embedded/embedded-cpp/part2-09-type-traits#거절도-시험합니다)처럼, 실패했다는 것만 보지 않고 `error:` 줄에 정해 둔 말이 있는지까지 봅니다. 오타로 멈춘 것을 성공으로 세지 않기 위해서입니다. 맞는 코드(`CORRECT`)가 네 방식에서 모두 통과하는지도 봅니다.

<details>
<summary><code>matrix.cpp</code>, <code>matrix.sh</code> — 실수 열한 가지와 네 방식</summary>

```cpp title="matrix.cpp"
#include "flag_ops.h"
#include "flags.h"
#if defined(MACRO)
#define Tcie (1u << 4)
#define Minc (1u << 10)
#define Dmar (1u << 6)
#define ToPeripheral 1u
#define ToMemory 2u
using Option = uint32_t;
using Set = uint32_t;
#elif defined(PLAIN)
enum Option : uint32_t { Tcie = 1u << 4, Minc = 1u << 10 };
enum UartDma : uint32_t { Dmar = 1u << 6 };
enum Direction : uint32_t { ToPeripheral = 1, ToMemory = 2 };
DEFINE_FLAG_OPS(Option)
DEFINE_FLAG_OPS(UartDma)
using Set = Option;
#else
enum class Option : uint32_t { Tcie = 1u << 4, Minc = 1u << 10 };
enum class UartDma : uint32_t { Dmar = 1u << 6 };
enum class Direction : uint32_t { ToPeripheral = 1, ToMemory = 2 };
constexpr auto Tcie = Option::Tcie, Minc = Option::Minc;
[[maybe_unused]] constexpr auto Dmar = UartDma::Dmar;
[[maybe_unused]] constexpr auto ToPeripheral = Direction::ToPeripheral;
[[maybe_unused]] constexpr auto ToMemory = Direction::ToMemory;
#if defined(SCOPED)
DEFINE_FLAG_OPS(Option)
DEFINE_FLAG_OPS(UartDma)
using Set = Option;
#else
template <> struct FlagsOf<Option> : FlagList<Option::Tcie, Option::Minc> {};
template <> struct FlagsOf<UartDma> : FlagList<UartDma::Dmar> {};
using Set = Flags<Option>;
#endif
#endif
template <typename T> constexpr uint32_t raw(T value) { return static_cast<uint32_t>(value); }
template <typename E> constexpr uint32_t raw(Flags<E> value) { return value.bits(); }

void start(Set options);
const char* name(Option one);
extern volatile uint32_t cr;

void f([[maybe_unused]] Set o) {
#if defined(KIND_ARGUMENT)
    start(Minc | Tcie | Dmar);
#elif defined(KIND_REGISTER)
    cr = raw(Minc | Dmar);
#elif defined(NUMBER)
    start(64);
#elif defined(NOT)
    o &= !Tcie;
#elif defined(PRECEDENCE)
    if (o & Tcie == Tcie) start(o);
#elif defined(FIELD)
    cr = raw(ToPeripheral | ToMemory) << 6;
#elif defined(UNKNOWN_BITS)
    static_assert(raw(~Tcie) != raw(Minc), "~ sets named bits only");    // the mistake is absent
#elif defined(SET_AS_ONE)
    name(Minc | Tcie);
#elif defined(TWO_BITS)
    enum class Bad : uint32_t { A = 1, B = 2, C = 3 };
#if defined(FLAGS)
    cr = FlagList<Bad::A, Bad::B, Bad::C>::mask;
#else
    cr = raw(Bad::C);
#endif
#elif defined(CAST)
    start(static_cast<Option>(1u << 6));
#elif defined(ASSIGN)
    o = Tcie;
    start(o);
#elif defined(CORRECT)
    start(Minc | Tcie);
    o |= Minc;
    o &= ~Tcie;
    cr = raw(o);
    name(Tcie);
#else
#error unknown case
#endif
}
```

```bash title="matrix.sh"
#!/bin/bash
# Four ways to write flags, eleven mistakes. "stopped" needs an error with the expected words.
# Second column of CASES: the expected result of each way, p = passes, s = stopped.
cxx="${CXX:-g++}"
printf '%-14s %-8s %-8s %-8s %-8s\n' mistake MACRO PLAIN SCOPED FLAGS
bad=0
while IFS='|' read -r mistake expected reason; do
    i=0
    printf '%-14s' "$mistake"
    for way in MACRO PLAIN SCOPED FLAGS; do
        if out=$(LC_ALL=C $cxx -std=c++17 -fsyntax-only -D$way -D$mistake matrix.cpp 2>&1)
        then result=passes
        elif grep 'error:' <<<"$out" | grep -qE "$reason"; then result=stopped
        else result='???'; bad=1; fi
        printf ' %-8s' "$result"
        [ "${result:0:1}" = "${expected:i++:1}" ] || bad=1
    done
    echo
done <<'CASES'
CORRECT|pppp|must never fail
KIND_ARGUMENT|psss|no match for 'operator\|'|invalid conversion|invalid operands|no matching function
KIND_REGISTER|ppss|no match for 'operator\|'|invalid operands
NUMBER|psss|invalid conversion|cannot convert|could not convert|no matching function
NOT|psss|no match for 'operator|invalid conversion|invalid argument type|assigning to|no viable overloaded
PRECEDENCE|ppss|no match for 'operator&'|invalid operands
FIELD|ppss|no match for 'operator\|'|invalid operands
UNKNOWN_BITS|ppps|~ sets named bits only
SET_AS_ONE|ppps|cannot convert|no matching function
TWO_BITS|ppps|a flag must be exactly one bit
CAST|pppp|must never fail
ASSIGN|pppp|must never fail
CASES
exit $bad
```

</details>

```text
$ CXX=arm-none-eabi-g++ ./matrix.sh
mistake        MACRO    PLAIN    SCOPED   FLAGS
CORRECT        passes   passes   passes   passes
KIND_ARGUMENT  passes   stopped  stopped  stopped
KIND_REGISTER  passes   passes   stopped  stopped
NUMBER         passes   stopped  stopped  stopped
NOT            passes   stopped  stopped  stopped
PRECEDENCE     passes   passes   stopped  stopped
FIELD          passes   passes   stopped  stopped
UNKNOWN_BITS   passes   passes   passes   stopped
SET_AS_ONE     passes   passes   passes   stopped
TWO_BITS       passes   passes   passes   stopped
CAST           passes   passes   passes   passes
ASSIGN         passes   passes   passes   passes
```

C++17, 20, 23에서 GCC 14.2.1, GCC 16.2.0, Clang 23.1.8의 결과가 모두 같습니다. `???`가 나오면 다른 이유로 멈춘 것입니다. 결과가 `CASES`에 적은 기대값과 하나라도 다르면 종료 코드가 1입니다. `flags.h`를 고칠 때마다 이 스크립트를 돌립니다.

막는지만 보면 계산이 맞는지는 알 수 없습니다. 값은 PC에서 시험합니다. 기반 타입이 `uint8_t`인 enum으로 `~`의 승격까지 봅니다.

<details>
<summary><code>flags-check.cpp</code> — 더하기, 빼기, 검사, 필드, tag의 값 시험</summary>

```cpp title="flags-check.cpp"
#include <cassert>
#include <cstdio>
#include "flags.h"

enum class Permission : uint8_t { Read = 1u << 0, Write = 1u << 1, Execute = 1u << 7 };
template <> struct FlagsOf<Permission>
    : FlagList<Permission::Read, Permission::Write, Permission::Execute> {};
enum class Other : uint8_t { Read = 1u << 0 };
template <> struct FlagsOf<Other> : FlagList<Other::Read> {};
enum class Speed : uint32_t { Low, Medium, High, VeryHigh };     // a 2-bit field, not flags
constexpr uint32_t with_speed(uint32_t reg, Speed s) {
    return (reg & ~(3u << 4)) | static_cast<uint32_t>(s) << 4;
}
template <typename Tag> struct Number {
    uint32_t value;
    explicit constexpr Number(uint32_t v) : value(v) {}
};
using Pin = Number<struct PinTag>;
using Channel = Number<struct ChannelTag>;

int main() {
    const auto both = Permission::Read | Permission::Write;
    Flags<Permission> p;
    assert(p == Flags<Permission>{} && !p.has_any(both));
    p |= Permission::Read;
    assert(p.has_any(both) && !p.has_all(both));
    p |= Permission::Write;
    assert(p == both && p.has_all(both));
    p.remove(Permission::Read);
    assert(p == Permission::Write);
    p ^= both;                                                 // flips the two
    assert(p == Permission::Read);
    assert(p.has_all({}) && !p.has_any({}));                   // an empty question
    assert((~Permission::Read).bits() == 0x82);                // only the listed bits
    assert(Flags<Permission>::from_bits(0xff).bits() == 0x83);
    static_assert(sizeof(Flags<Permission>) == 1);
    static_assert(with_speed(0xffffffff, Speed::Medium) == 0xffffffdf);     // neighbors stay
#ifdef BAD_ENUM_MIX
    p |= Other::Read;
#endif
    Pin pin{5};
    const Channel channel{2};
#ifdef BAD_TAG_MIX
    pin = channel;
#endif
    assert(pin.value != channel.value);
    std::printf("flags compound/any/all/field/tag checks passed\n");
}
```

</details>

```bash
clang++ -std=c++17 -Wall -Wextra -Werror -fsanitize=address,undefined flags-check.cpp -o check && ./check
```

`flags compound/any/all/field/tag checks passed`가 나오면 통과입니다. `-DBAD_ENUM_MIX`나 `-DBAD_TAG_MIX`를 더하면 다른 enum의 플래그와 다른 tag의 번호를 섞은 줄에서 컴파일이 멈춥니다.

## 타입이 막지 못하는 실수

`Flags<E>`까지 갖추고도 통과하는 실수를 모아 돌렸습니다. GCC 14.2.1의 `-Wall -Wextra`에서 경고가 없습니다.

```cpp title="passes.cpp"
#include "uart_dma.h"

int main() {
    const auto receive = Direction::PeripheralToMemory;
    auto options = DmaOption::Minc | DmaOption::Tcie;
    dma_start(receive, options, 64);
    show("intended:       ");

    options = DmaOption::Tcie;                                 // meant |=
    dma_start(receive, options, 64);
    show("= for |=:       ");

    dma_start(receive, DmaOption::Minc | DmaOption::Htie, 64); // meant Tcie
    show("other flag:     ");

    dma_start(receive, DmaOption::Minc | static_cast<DmaOption>(1u << 6), 64);
    show("static_cast:    ");

    dma_start(receive, DmaOption::Minc | DmaOption{1u << 6}, 64);
    show("braces:         ");

    dma_start(receive, DmaOption::Minc | DmaOption::Tcie, 64);
    stream.cr = stream.cr | 4u << 25;                          // CHSEL: channel 4
    show("channel 4:      ");
    auto now = Flags<DmaOption>::from_bits(stream.cr);
    now.remove(DmaOption::Tcie);
    stream.cr = now.bits();                                    // writes the whole register
    show("written back:   ");
    return 0;
}
```

```text
$ ./run.sh none passes.cpp -Wall -Wextra
intended:       peripheral -> memory  cr=0x411
= for |=:       peripheral -> memory  cr=0x11
other flag:     peripheral -> memory  cr=0x409
static_cast:    memory -> peripheral  cr=0x441
braces:         memory -> peripheral  cr=0x441
channel 4:      peripheral -> memory  cr=0x8000411
written back:   peripheral -> memory  cr=0x400
```

`=`와 `|=`는 둘 다 올바른 연산이고, `Htie`와 `Tcie`는 같은 종류입니다. 무엇을 하려 했는지는 코드에 없으므로 컴파일러가 알 수 없습니다. `static_cast`와 `DmaOption{…}`은 "내가 책임진다"는 표시라 통과합니다. 대신 눈에 띄므로 리뷰에서 찾을 수 있습니다. `static_cast<DmaOption>`뿐 아니라 `DmaOption{`, `DmaOption(`, `(DmaOption)`도 함께 찾습니다.

마지막 두 줄은 `Flags<E>`를 쓸 때 새로 생기는 실수입니다. `DMA_SxCR`에는 플래그 말고도 채널 번호 같은 필드가 함께 있습니다. 레지스터를 `from_bits()`로 읽으면 그런 비트가 버려지고, 그대로 되돌려 쓰면 채널이 0이 되고 `EN`까지 꺼집니다. 여기서는 써지는 값만 보려고 순서를 줄였고, 실물에서는 `EN`을 켜기 전에 채널을 적습니다([Modern Recipes 4-10](/blog/embedded/modern-recipes/part4-10-dma-basics)). **`Flags<E>`는 플래그의 집합이지 레지스터의 값이 아닙니다.** 일부만 바꿀 때는 레지스터의 정수에 직접 적용합니다.

```cpp
stream.cr = stream.cr & ~Flags<DmaOption>(DmaOption::Tcie).bits();   // other bits stay
```

### 읽고 고쳐 쓰는 사이에 인터럽트가 들어옵니다

이 한 줄도 읽기, 고치기, 쓰기의 세 단계입니다. 레지스터만의 문제가 아닙니다. 인터럽트 핸들러와 `main`이 이벤트 플래그를 나눠 쓰는 RAM 변수에서도 같은 일이 생깁니다. `main`이 `Received`를 끄는 도중에 핸들러가 `Error`를 켜는 상황을, 세 단계를 벌려 놓고 그 사이에 인터럽트를 일으켜 만들었습니다. 인터럽트로는 소프트웨어가 `SCB_ICSR`의 28번 비트를 써서 일으키는 Cortex-M의 PendSV를 썼습니다.

```cpp title="events.cpp"
#include <atomic>
#include "board.h"
#include "flags.h"
#define SCB_ICSR (*reinterpret_cast<volatile uint32_t*>(0xE000ED04u))

enum class Event : uint32_t { Received = 1u << 0, Error = 1u << 1 };
template <> struct FlagsOf<Event> : FlagList<Event::Received, Event::Error> {};
constexpr Flags<Event> received = Event::Received, error = Event::Error;

static void interrupt() { SCB_ICSR = 1u << 28; __asm__ volatile("dsb\n isb"); }  // PendSV runs

#ifdef ATOMIC
std::atomic<uint32_t> pending{received.bits()};
extern "C" void PendSV_Handler() { pending.fetch_or(error.bits()); }
static void clear_received() {                       // what fetch_and() compiles to, spread out
    auto* word = reinterpret_cast<volatile uint32_t*>(&pending);
    uint32_t copy, failed, tries = 0;
    do {
        __asm__ volatile("ldrex %0, %1" : "=r"(copy) : "Q"(*word));
        if (++tries == 1) interrupt();               // the same place: after the load
        copy &= ~received.bits();
        __asm__ volatile("strex %0, %2, %1" : "=&r"(failed), "=Q"(*word) : "r"(copy));
    } while (failed);
    put_num("tries: ", tries);
}
#else
volatile uint32_t pending = received.bits();
extern "C" void PendSV_Handler() { pending = pending | error.bits(); }
static void clear_received() {                       // pending = pending & ~received, spread out
    const uint32_t copy = pending;
    interrupt();                                     // lands between the load and the store
    pending = copy & ~received.bits();
}
#endif

int main() {
    clear_received();
    const auto left = Flags<Event>::from_bits(pending);
    put(left.has_any(error) ? "error event: kept\n" : "error event: LOST\n");
    return 0;
}
```

```text
$ ./run.sh none events.cpp
error event: LOST
$ ./run.sh none events.cpp -DATOMIC
tries: 2
error event: kept
```

핸들러가 켠 `Error`를 `main`이 옛 값으로 덮었습니다. 플래그의 타입은 맞았고, `volatile`도 있었습니다.

`-DATOMIC`은 `fetch_and()`가 컴파일되는 `ldrex`와 `strex`를 손으로 벌려 적고 같은 자리에 인터럽트를 넣은 것입니다. 사이에 인터럽트가 끼면 `strex`가 실패하므로, 두 번째 시도에서 `Error`가 켜진 새 값을 읽었습니다. 실제 코드에서는 `pending.fetch_and(~received.bits())` 한 줄이면 됩니다([Part 4-03](/blog/embedded/embedded-cpp/part4-03-lock-free-basics#임베디드--isr-safe-counter)).

`Flags<E>`에는 `fetch_and()`가 없으므로, 나눠 쓰는 변수는 `std::atomic<uint32_t>`로 두고 `bits()`와 `from_bits()`로 드나듭니다. 장치 레지스터를 인터럽트와 나눠 쓴다면 읽고 쓰는 동안 인터럽트를 잠깐 막습니다([Modern Recipes 4-02](/blog/embedded/modern-recipes/part4-02-mmio-access#3-read-modify-write의-함정)).

### 남는 실수와 할 일

| 통과하는 실수 | 왜 못 막나 | 대신 할 일 |
| --- | --- | --- |
| `\|=` 대신 `=`, 같은 종류의 다른 플래그 | 둘 다 올바른 코드 | 설정을 한 식에서 한 번에 만들고 `const`로 둠. 레지스터 값을 시험 |
| `static_cast`, `DmaOption{…}` | 직접 바꾸겠다는 표시 | 레지스터를 읽는 함수 한 곳에만 둠 |
| enum에 비트 위치를 잘못 옮김 | 컴파일러는 매뉴얼을 모름 | 벤더 헤더와 `static_assert`로 대조 (아래) |
| 새 플래그를 `FlagsOf`에 안 적음 | 목록은 사람이 적음 | enum 바로 아래에 둠. `~`와 `from_bits()`에서 빠짐 |
| 플래그만 담은 값을 레지스터에 통째로 씀 | `bits()`는 평범한 정수 | 레지스터의 정수에 `& ~`, `\|`를 적용 |
| 다른 종류의 `bits()`를 더하거나 다른 레지스터에 씀 | `bits()`에서 종류가 사라짐 | `bits()`는 레지스터에 쓰는 함수 안에서만 부름. 레지스터 타입으로 막음 (Part 5-01) |
| 1을 쓰면 지워지는 레지스터에 `\|=` | 레지스터의 동작은 값의 타입에 없음 | 지울 비트만 `=`로 씀. 레지스터 타입으로 막음 ([Part 5-01](/blog/embedded/embedded-cpp/part5-01-register-abstraction#2단계-할-수-있는-일만-함수로-둡니다)) |
| 읽고 고쳐 쓰는 사이의 인터럽트 | 시점은 타입에 없음 | `std::atomic`이나 인터럽트 차단 |

비트 위치는 벤더 헤더가 있으면 컴파일러가 대조해 줍니다. `Tcie`를 5번으로 잘못 적으면 GCC가 `(32 == 16)`이라고 두 값을 보여 줍니다. 파일로 만드는 방법은 [Part 5-01의 4단계](/blog/embedded/embedded-cpp/part5-01-register-abstraction#4단계-주소와-위치를-벤더-헤더와-대조합니다)에 있습니다.

```cpp
static_assert(static_cast<uint32_t>(DmaOption::Tcie) == DMA_SxCR_TCIE);
```

1을 쓰면 지워지는 레지스터에서 `|=`가 왜 위험한지도 Part 5-01이 실험으로 보입니다. 레지스터의 타입이 `uint32_t`인 한 `reg |= flags.bits()`는 언제나 컴파일됩니다.

## 비용은 `~`에서 갈립니다

`Circ`를 켜고 `Tcie`를 끄는 함수(`edit`)와, 둘 가운데 하나라도 켜졌는지 보는 함수(`test`)를 여러 방식으로 적어 GCC 14.2.1로 비교했습니다. 비교할 만한 `std::bitset`과 bit-field도 넣었습니다. bit-field는 `uint32_t tcie : 1;`처럼 폭을 적은 멤버입니다.

| `edit` | `-Os` 바이트 | 실행한 명령 `-Os` | `-Og` | `-O0` |
| --- | ---: | ---: | ---: | ---: |
| 매크로 | 14 | 5 | 7 | 19 |
| `enum class` + 연산자 | 14 | 5 | 7 | 90 |
| `Flags<E>`, `&= ~x` | **22** | **8** | 16 | 267 |
| `Flags<E>`, `remove(x)` | 14 | 5 | 12 | 141 |
| `std::bitset` | 14 | 5 | 7 | 197 |
| bit-field | 14 | 5 | 7 | 17 |

`test`는 다섯 방식 모두 `-Os`에서 14바이트, 6명령입니다. `edit`에서 `Flags<E>`의 `&= ~x`만 커진 까닭은 디스어셈블리에 있습니다.

```text
<edit_macro>:                    <edit_flags>:
    ldr    r3, [r0, #0]              ldr    r3, [r0, #0]
    bic.w  r3, r3, #16               bic.w  r3, r3, #752
    orr.w  r3, r3, #256              bic.w  r3, r3, #1
    str    r3, [r0, #0]              lsls   r3, r3, #21
    bx     lr                        lsrs   r3, r3, #21
                                     orr.w  r3, r3, #256
                                     str    r3, [r0, #0]
                                     bx     lr
```

매크로의 `~`는 4번만 빼고 모두 1이라 `bic` 하나로 4번을 끕니다. 목록으로 자른 `~Tcie`는 `0x50e`입니다. 컴파일러는 `bits_`에 목록 밖의 비트가 없다는 것을 모르므로, 이름 없는 비트까지 지우는 명령을 만듭니다. `remove(x)`는 자르지 않은 `~`를 안에서 바로 `&`하므로 매크로와 명령이 같습니다. **끌 때는 `remove(x)`를 쓰고, `~x`는 "이것만 빼고 전부"를 만들 때만 씁니다.** 그러면 `-Os`에서는 비용이 매크로와 같고 뜻도 분명합니다. `-O2`에서는 마스크를 레지스터에 담아 `and` 하나로 끝내므로 `&= ~x`가 16바이트, 6명령으로 차이가 줄어듭니다. `-Og`에서는 `remove(x)`도 12명령으로 매크로의 7명령보다 많습니다.

최적화를 끄면 연산자 하나하나가 함수 호출로 남습니다. `-O0`에서 `remove()`를 쓴 쪽은 매크로의 7배가 넘는 명령을 실행했습니다. 인터럽트 핸들러에서 쓴다면 디버그 빌드에는 `-O0` 대신 `-Og`를 씁니다. 명령 수는 QEMU에서 센 것이고 실제 칩의 사이클 수가 아닙니다.

<details>
<summary><code>cost.cpp</code>, <code>cost_main.cpp</code>, <code>count.py</code>, <code>cost.sh</code> — 크기와 명령 수</summary>

```cpp title="cost.cpp"
#include <bitset>
#include "flag_ops.h"
#include "uart_dma.h"
#define DMA_SxCR_TCIE (1u << 4)
#define DMA_SxCR_CIRC (1u << 8)
#define DMA_SxCR_MINC (1u << 10)
enum class Plain : uint32_t { Tcie = 1u << 4, Circ = 1u << 8, Minc = 1u << 10 };
DEFINE_FLAG_OPS(Plain)
struct Fields { uint32_t en : 1, dmeie : 1, teie : 1, htie : 1, tcie : 1, pfctrl : 1, dir : 2,
                         circ : 1, pinc : 1, minc : 1; };

extern "C" {
void edit_macro(uint32_t& o) { o |= DMA_SxCR_CIRC; o &= ~DMA_SxCR_TCIE; }
void edit_enum(Plain& o) { o |= Plain::Circ; o &= ~Plain::Tcie; }
void edit_flags(Flags<DmaOption>& o) { o |= DmaOption::Circ; o &= ~DmaOption::Tcie; }
void edit_remove(Flags<DmaOption>& o) { o |= DmaOption::Circ; o.remove(DmaOption::Tcie); }
void edit_bitset(std::bitset<11>& o) { o.set(8); o.reset(4); }
void edit_fields(Fields& o) { o.circ = 1; o.tcie = 0; }
bool test_macro(uint32_t& o) { return (o & (DMA_SxCR_MINC | DMA_SxCR_CIRC)) != 0; }
bool test_enum(Plain& o) { return has_any(o, Plain::Minc | Plain::Circ); }
bool test_flags(Flags<DmaOption>& o) { return o.has_any(DmaOption::Minc | DmaOption::Circ); }
bool test_bitset(std::bitset<11>& o) { return o[10] || o[8]; }
bool test_fields(Fields& o) { return o.minc || o.circ; }
}
```

```cpp title="cost_main.cpp"
#include "board.h"
extern "C" {
#define EACH(X)                                                                        \
    X(edit_macro) X(edit_enum) X(edit_flags) X(edit_remove) X(edit_bitset) X(edit_fields) \
    X(test_macro) X(test_enum) X(test_flags) X(test_bitset) X(test_fields)
#define DECLARE(name) int name(uint32_t&);
EACH(DECLARE)
}
int main() {
    uint32_t options = 1u << 4;                      // every way starts from the same value
#define RUN(name) options = 1u << 4; name(options);
    EACH(RUN)
    return 0;
}
```

```python title="count.py"
import re, sys
count, name = {}, None    # instructions inside each measured function and what it calls
for line in open(sys.argv[1], errors="replace"):
    m = re.match(r"Trace .*\] ?(\S*)$", line)
    if not m: continue
    if re.fullmatch(r"(edit|test)_\w+", m[1]): name = m[1]
    elif m[1] == "main": name = None
    if name: count[name] = count.get(name, 0) + 1
print(" ".join(f"{k}={v}" for k, v in count.items()))
```

```bash title="cost.sh"
#!/bin/bash
# usage: ./cost.sh -Os      bytes of each function, then instructions executed by one call
F=(-mcpu=cortex-m4 -mthumb -std=c++17 -fno-exceptions -fno-rtti)
L=(-T memory.ld -nostartfiles --specs=nano.specs --specs=nosys.specs
   -Wl,--gc-sections,--defsym=end=_end,--no-warn-rwx-segments,--no-warnings)
arm-none-eabi-g++ "${F[@]}" "$1" -c cost.cpp -o cost.o || exit 1
echo "bytes:" $(arm-none-eabi-nm -S --radix=d cost.o | awk '/ (edit|test)_/ {print $4 "=" $2 + 0}')
arm-none-eabi-g++ "${F[@]}" -Os board.cpp port.cpp cost_main.cpp cost.o "${L[@]}" \
  -o cost.elf > link.log 2>&1 || { cat link.log; exit 1; }
rm -f exec.log
qemu-system-arm -M netduinoplus2 -nographic -semihosting-config enable=on,target=native \
  -accel tcg,one-insn-per-tb=on -d exec,nochain -D exec.log -kernel cost.elf || exit 1
echo "executed:" $(python3 count.py exec.log)
```

</details>

`./cost.sh -Os`처럼 최적화 옵션을 넘겨 돌립니다. Python 3가 필요합니다.

## 무엇을 고를까

막는 실수가 많은 방식이 언제나 답은 아닙니다. 목록을 적고 헤더를 들여오는 수고가 있으니, 플래그가 얼마나 멀리 오가는지로 고릅니다.

| 상황 | 선택 | 알아 둘 것 |
| --- | --- | --- |
| C 파일과 함께 쓰는 헤더 | 매크로나 기반 타입을 적은 `enum` | C++ 쪽 경계에서 `enum class`로 바꿔 씀 |
| 플래그를 만드는 곳과 쓰는 곳이 가까움. C++14 | `enum class` + `flag_ops.h` | `~`는 `&= ~x`에만 씀 |
| 여러 종류의 플래그가 함수 사이를 오감. C++17 | **`Flags<E>`** | 목록을 빠뜨리지 않음. 끌 때는 `remove()` |
| 핀 32개처럼 번호로 다루는 같은 종류의 비트 | `std::bitset<N>` | 종류를 구별하지 못함 |
| RAM 구조체의 켜짐·꺼짐 몇 개 | bit-field | 레지스터에는 쓰지 않음 |
| 여럿 가운데 하나를 고르는 값 | 연산자 없는 `enum class` | `\|`를 열지 않음 |
| 스트림 번호처럼 이름 없는 숫자 | tag를 붙인 숫자 | 섞임만 막음. 범위는 따로 검사 |
| 레지스터의 접근 방식과 필드까지 막아야 함 | [Part 5-01](/blog/embedded/embedded-cpp/part5-01-register-abstraction)의 레지스터 타입 | 플래그 값이 아니라 레지스터를 타입으로 만듦 |

새 C++ 코드라면 **`enum class`에서 시작해, 플래그가 함수 경계를 넘기 시작하면 `Flags<E>`로 옮깁니다.** `DEFINE_FLAG_OPS` 한 줄을 목록으로 바꾸고, 조합을 받는 매개변수의 타입을 고친 다음, 컴파일러가 멈추는 곳을 따라가면 됩니다.

`std::bitset`의 `set()`, `reset()`, `test()`는 마스크가 아니라 번호를 받습니다. DMA의 10번과 UART의 6번을 켠 두 `std::bitset<11>`은 같은 타입이라, 더하면 도입부와 같은 6번 비트 실수가 그대로 컴파일됩니다. 이 함수들은 범위를 검사하지만 `b[50]`은 검사하지 않고 미정의 동작입니다. `set(50)`은 예외를 던지는데, 이 글의 `-fno-exceptions` 빌드에서는 프로그램이 중단됐습니다. 여덟 비트만 담아도 이 툴체인에서는 4바이트입니다.

bit-field는 멤버 이름으로 접근하니 종류가 섞이지 않습니다. 대신 `|`로 묶어 만들거나 한 번에 검사할 수 없고, 비트의 배치를 구현이 정합니다. 레지스터에 쓰면 접근 폭까지 달라질 수 있습니다([Modern Recipes 4-02](/blog/embedded/modern-recipes/part4-02-mmio-access#access-width와-bit-field)).

## 정리

- 타입이 막는 것은 코드에 답이 있는 실수입니다. 종류, 정수와 플래그의 구별, 하나와 조합의 구별은 적어 두면 컴파일러가 봅니다. 의도, 시점, 매뉴얼과의 일치는 코드에 없으므로 통과합니다.
- 연산자를 넓게 열수록 막는 힘이 줄어듭니다. 플래그 목록을 적은 enum에만 엽니다.
- 여럿을 켜는 값은 `Flags<E>`, 하나를 고르는 값은 연산자 없는 `enum class`, 숫자는 tag를 붙인 타입으로 나눕니다.
- 비용을 `-Os`에서 한 번 확인합니다. `Flags<E>`에서는 같은 뜻으로 보이는 `&= ~x`와 `remove(x)`가 22바이트와 14바이트였습니다. `enum class`의 `&= ~x`는 매크로와 같은 14바이트였습니다.

## 참고 자료

- C++23 초안 N4950: [\[dcl.enum\]](https://timsong-cpp.github.io/cppwp/n4950/dcl.enum#5) — 기반 타입과 [enum이 가질 수 있는 값](https://timsong-cpp.github.io/cppwp/n4950/dcl.enum#8), [\[expr.static.cast\]](https://timsong-cpp.github.io/cppwp/n4950/expr.static.cast#10) — 정수에서 enum으로 바꾸기, [\[expr.arith.conv\]](https://timsong-cpp.github.io/cppwp/n4950/expr.arith.conv) — `enum class`에 산술 변환이 없음, [\[expr.unary.op\]](https://timsong-cpp.github.io/cppwp/n4950/expr.unary.op#9) — `!`와 `~`, [\[dcl.init.list\]](https://timsong-cpp.github.io/cppwp/n4950/dcl.init.list#3) — `DmaOption{…}`, [\[basic.lookup.argdep\]](https://timsong-cpp.github.io/cppwp/n4950/basic.lookup.argdep) — ADL, [\[bitmask.types\]](https://timsong-cpp.github.io/cppwp/n4950/bitmask.types) — 표준 라이브러리의 비트마스크 타입, [\[class.bit\]](https://timsong-cpp.github.io/cppwp/n4950/class.bit#1) — bit-field의 배치, [\[bitset.members\]](https://timsong-cpp.github.io/cppwp/n4950/bitset.members) — 범위를 검사하는 `set()`과 검사하지 않는 `operator[]`, [\[cstddef.syn\]](https://timsong-cpp.github.io/cppwp/n4950/cstddef.syn) — `std::byte`, [\[depr.arith.conv.enum\]](https://timsong-cpp.github.io/cppwp/n4950/depr.arith.conv.enum) — 서로 다른 옛 `enum`의 연산
- LLVM 21.1.0 [`BitmaskEnum.h`](https://github.com/llvm/llvm-project/blob/llvmorg-21.1.0/llvm/include/llvm/ADT/BitmaskEnum.h) — 범위를 제한한 `operator~`와 네임스페이스용 매크로
- ST [`stm32f407xx.h` v2.6.10](https://github.com/STMicroelectronics/cmsis-device-f4/blob/v2.6.10/Include/stm32f407xx.h) — `USART_CR3`, `USART_SR`, `DMA_SxCR`의 비트, [`stm32f4xx_hal_dma.h` v1.8.5](https://github.com/STMicroelectronics/stm32f4xx-hal-driver/blob/v1.8.5/Inc/stm32f4xx_hal_dma.h#L227-L229) — 전송 방향의 세 값
- STM32CubeF4 v1.28.3 [`UART_TwoBoards_ComDMA`](https://github.com/STMicroelectronics/STM32CubeF4/blob/v1.28.3/Projects/STM32F429I-Discovery/Examples/UART/UART_TwoBoards_ComDMA/Inc/main.h#L49-L53) — USART1 수신의 스트림과 채널

## 관련 항목

- [Part 4-04: Lock-free Container](/blog/embedded/embedded-cpp/part4-04-lock-free-container) — 플래그 한 워드로 모자라, 인터럽트가 데이터까지 넘겨야 할 때
- [Part 5-02: GPIO 추상화 패턴](/blog/embedded/embedded-cpp/part5-02-gpio-abstraction) — 모드와 속도처럼 하나만 고르는 값을 `enum class`로 나눈 실제 드라이버
- [Modern Recipes 4-10: DMA 기초](/blog/embedded/modern-recipes/part4-10-dma-basics) — 이 글에서 대역으로 둔 `DMA_SxCR`을 설정하고 시작하는 순서

## 다음 글

[Part 4-06: State Machine](/blog/embedded/embedded-cpp/part4-06-state-machine) — 플래그는 여럿이 함께 켜지지만 상태는 한 번에 하나입니다. 하나만 고르는 값이 시간에 따라 바뀔 때, 허용한 전이만 일어나게 만듭니다.
