---
title: "C++ 스타트업 코드 분석 — .init_array·전역 생성자 호출 순서"
slug: "embedded/embedded-cpp/part1-06-startup-code"
date: 2026-04-28T09:06:00
description: "소스를 라이브러리로 옮기거나 LTO를 켰더니 전역 객체 하나가 0으로 만들어졌습니다. startup이 .init_array의 생성자를 부르는 순서를 ELF에서 읽고, 순서에 기대지 않게 고칩니다."
series: "Embedded C++ for Real Systems"
seriesOrder: 6
tags: [cpp, embedded, startup, init-array, static-initialization, reset-handler]
type: tech
topics: ["embedded"]
---

## 한 줄 요약

> **전역 객체의 생성자는 startup이 `.init_array`에 적힌 순서대로 부릅니다.** 파일이 다르면 그 순서를 링크 방법이 정하므로, 다른 파일의 전역 객체를 쓰는 생성자는 언제든 깨질 수 있습니다.

## 어떤 문제를 푸는가

1 ms마다 센서 값을 UART로 내보내는 펌웨어입니다. 한 번에 몇 바이트를 보낼 수 있는지는 통신 속도에서 계산합니다. 115200 bps에서 한 바이트가 10비트를 쓰니 1 ms에 11바이트입니다.

```cpp title="uart.h"
#pragma once
#include <cstdint>

class Uart {
public:
    explicit Uart(std::uint32_t baud);
    std::uint32_t baud() const { return baud_; }
private:
    std::uint32_t baud_;
};
extern Uart g_uart;
```

```cpp title="uart.cpp"
#include "uart.h"

static volatile std::uint32_t uart_brr;           // stands in for the BRR register

Uart::Uart(std::uint32_t baud) : baud_(baud) { uart_brr = 16'000'000 / baud; }

Uart g_uart(115200);
```

```cpp title="telemetry.h"
#pragma once
#include "uart.h"

class Telemetry {
public:
    explicit Telemetry(const Uart& uart);
    int bytes_per_tick() const { return bytes_per_tick_; }
private:
    int bytes_per_tick_;
};
extern Telemetry g_telemetry;
```

```cpp title="telemetry.cpp"
#include "telemetry.h"

// 10 bits per byte on the wire, one tick every 1 ms
Telemetry::Telemetry(const Uart& uart) : bytes_per_tick_(uart.baud() / 10 / 1000) {}

Telemetry g_telemetry(g_uart);
```

`main()`은 계산된 값을 종료 코드로 돌려줍니다. 보드가 없어도 PC에서 바로 확인할 수 있습니다.

```cpp title="main.cpp"
#include "telemetry.h"

int main() { return g_telemetry.bytes_per_tick(); }
```

```text
$ g++-16 -std=c++20 -Wall -Wextra main.cpp uart.cpp telemetry.cpp -o app && ./app; echo $?
11
$ g++-16 -std=c++20 -Wall -Wextra main.cpp telemetry.cpp uart.cpp -o app && ./app; echo $?
0
```

파일을 적은 순서만 바꿨는데 11이 0이 됐습니다. 경고도 오류도 없습니다. 보드였다면 데이터가 한 바이트도 나가지 않는 것이 유일한 증상입니다. 그래서 다음 세 가지를 차례로 봅니다.

1. `main()`보다 먼저 이 생성자들을 부르는 것은 누구인가
2. 지금 빌드의 순서를 어디서 읽는가
3. 순서가 바뀌어도 깨지지 않으려면 어떻게 고치는가

## 생성자를 부르는 것은 startup이다

PC에서는 운영체제가 실행 파일을 올린 뒤 C++ 런타임이 생성자를 부릅니다. 보드에는 운영체제가 없으므로 리셋 직후에 도는 startup 코드가 맡습니다. 생성자만 따라갈 수 있게 줄인 startup입니다.

```cpp title="startup.cpp"
#include <cstdint>
using std::uint32_t;

int main();

extern "C" {
extern uint32_t _estack, _sidata, _sdata, _edata, _sbss, _ebss;   // from memory.ld
extern void (*__init_array_start[])();
extern void (*__init_array_end[])();

void Reset_Handler() {
    for (uint32_t *src = &_sidata, *dst = &_sdata; dst < &_edata;) *dst++ = *src++;
    for (uint32_t *dst = &_sbss; dst < &_ebss;) *dst++ = 0;
    // the FPU must be on by now; the ST startup calls SystemInit() before the .data copy
    for (auto fn = __init_array_start; fn < __init_array_end; ++fn) (*fn)();
    main();
    for (;;) __asm volatile("wfi");
}

void Default_Handler() { for (;;) {} }

__attribute__((section(".isr_vector"), used))
const void* const vectors[16] = {
    &_estack, (const void*)Reset_Handler, (const void*)Default_Handler,   // NMI
    (const void*)Default_Handler,                                         // HardFault
};
}
```

CPU는 리셋되면 `vectors`의 첫 칸을 스택 포인터로, 둘째 칸을 실행할 주소로 읽습니다. 그다음 `Reset_Handler`가 네 가지 일을 합니다.

| 순서 | 하는 일 | 이 일이 끝나야 쓸 수 있는 것 |
|---:|---|---|
| 1 | 초깃값을 플래시에서 RAM으로 복사(`.data`) | `int limit = 42;` 같은 전역 변수 |
| 2 | 나머지 전역 변수의 자리를 0으로 채움(`.bss`) | 0에서 시작하는 전역 변수 |
| 3 | `.init_array`에 적힌 함수를 앞에서부터 부름 | 생성자를 실행해야 하는 전역 객체 |
| 4 | `main()`을 부름 | |

2번이 끝나고 3번이 도는 동안, **아직 차례가 오지 않은 객체의 자리는 0입니다.** 앞에서 본 0이 여기서 나왔습니다. `Telemetry`의 생성자가 먼저 불려 아직 0인 `baud_`를 읽었습니다. 생성자가 시작되지 않은 객체의 멤버를 읽는 것은 [미정의 동작](https://eel.is/c++draft/class.cdtor#1)이므로, 늘 0이 읽힌다고 믿고 코드를 짜면 안 됩니다.

칩 회사가 주는 startup은 3번 자리에서 직접 도는 대신 C 라이브러리 newlib의 `__libc_init_array()`를 부릅니다. 이 함수도 [`.init_array`를 앞에서부터 부릅니다](https://sourceware.org/git/?p=newlib-cygwin.git;a=blob;f=newlib/libc/misc/init.c). ST의 startup을 한 줄씩 읽고 한 단계씩 빼 보는 일은 [Modern Recipes 3-06](/blog/embedded/modern-recipes/part3-06-startup-code)에서 합니다. 링크할 때 필요한 런타임 함수는 [Part 1-03](/blog/embedded/embedded-cpp/part1-03-runtime-requirements)에서 다뤘습니다.

모든 전역 변수가 3번을 거치지는 않습니다. 값을 컴파일할 때 정할 수 있으면 1번이나 2번에서 준비가 끝납니다. 함수 안의 `static` 객체는 그 함수를 처음 부를 때 만들어집니다. 이 차이가 뒤에서 고치는 방법이 됩니다.

## 지금 빌드의 순서를 ELF에서 읽기

`.init_array`는 함수 주소가 늘어선 표입니다. 보드에 올리지 않아도 ELF 파일에서 읽을 수 있습니다. 다음 스크립트는 표의 주소를 하나씩 꺼내 함수 이름으로 바꿉니다.

```bash title="init_order.sh"
#!/bin/bash
# usage: ./init_order.sh firmware.elf     functions in .init_array, in calling order
arm-none-eabi-objcopy -O binary -j .init_array "$1" init.bin || exit 1
[ -s init.bin ] || { echo "$1: .init_array is empty or missing"; exit 1; }
for entry in $(od -An -v -tx4 init.bin); do
    address=$(printf '%08x' $((0x$entry & ~1)))              # clear the Thumb bit
    arm-none-eabi-nm -C "$1" | grep -i "^$address [tw] " || echo "$address ?"
done
```

앞의 파일들을 Arm GNU Toolchain 14.2.Rel1로 링크합니다. 링커 스크립트는 [Part 1-07의 `memory.ld`](/blog/embedded/embedded-cpp/part1-07-linker-scripts#링커-스크립트-예시--sram과-ccm을-분리하기)를 같은 폴더에 저장해 씁니다. bash와 zsh에서 모두 되도록 긴 옵션은 `build.sh`에 둡니다.

```bash title="build.sh"
#!/bin/bash
# usage: ./build.sh out.elf [options] files...
out=$1; shift
arm-none-eabi-g++ -std=c++20 -mcpu=cortex-m4 -mthumb -Os -Wall -Wextra \
    -ffreestanding -fno-exceptions -fno-rtti -fno-threadsafe-statics \
    -ffunction-sections -fdata-sections -nostartfiles -T memory.ld \
    -Wl,--gc-sections,--no-warn-rwx-segments startup.cpp main.cpp "$@" -o "$out"
```

```text
$ chmod +x build.sh init_order.sh
$ ./build.sh good.elf uart.cpp telemetry.cpp && ./init_order.sh good.elf
080000ac t _GLOBAL__sub_I__ZN4UartC2Em
080000c4 t _GLOBAL__sub_I__ZN9TelemetryC2ERK4Uart
```

`_GLOBAL__sub_I_`로 시작하는 것은 컴파일러가 만든 초기화 함수이고, 뒤에는 그 파일에 정의된 이름이 붙습니다. `4Uart`, `9Telemetry`를 보면 어느 파일인지 알 수 있습니다. 위에서 아래로 불리므로 이 빌드는 `Uart`가 먼저입니다.

표의 한 칸은 객체 하나가 아니라 **파일 하나**입니다. 전역 객체가 둘인 파일을 컴파일해 봅니다.

```cpp title="dynamic-init.cpp"
extern int read_boot_value();
struct BootValue { int value; BootValue() : value(read_boot_value()) {} };
BootValue first, second;
```

이 파일의 오브젝트에서 `.init_array`는 4바이트, 곧 한 칸이고 `_GLOBAL__sub_I_first` 하나가 두 객체를 차례로 만듭니다. 그러므로 칸 수로 객체 수나 부팅 시간을 셀 수는 없습니다.

## Static 초기화 순서 — 같은 TU 안

TU(Translation Unit, 번역 단위)는 `.cpp` 파일 하나와 그것이 포함한 헤더를 합친 것입니다. 한 TU 안에서는 [정의한 순서대로](https://eel.is/c++draft/basic.start.dynamic#3) 만들어집니다. 언어가 보장하는 순서입니다.

```cpp
// one.cpp
Uart g_uart(115200);
Telemetry g_telemetry(g_uart);    // g_uart is ready here
```

두 줄이 한 파일에 있으면 링크 순서도 LTO도 이 순서를 바꾸지 못합니다. 여러 파일이 함께 쓰는 헤더의 `inline` 변수와 템플릿의 `static` 멤버에는 이 보장이 그대로 적용되지 않으니, 서로 기대는 객체는 보통의 전역 변수로 둡니다.

## Static 초기화 순서 — 다른 TU 사이

다른 파일의 전역 객체끼리는 어느 쪽이 먼저인지 정해져 있지 않습니다. 이 순서에 기대다가 생기는 버그를 [Static Initialization Order Fiasco](https://isocpp.org/wiki/faq/ctors#static-init-order)라고 부릅니다. 실제로는 링커가 표를 채운 순서가 곧 호출 순서이므로, 빌드 파일을 손댈 때 바뀝니다. 같은 소스를 세 가지로 링크했습니다.

![처음에는 uart.o, telemetry.o 순서로 링크해 Uart, Telemetry 순서로 불리고 결과는 11이다. uart.cpp를 라이브러리로 옮기거나 처음 순서에 -flto만 더하면 Telemetry가 먼저 불려 결과가 0이 된다](/images/blog/embedded-cpp/diagrams/part1-06-call-order.svg)

두 번째는 흔한 정리 작업입니다. 드라이버를 라이브러리로 묶으면 링크 명령에서 라이브러리가 뒤로 갑니다.

```text
$ arm-none-eabi-g++ -std=c++20 -mcpu=cortex-m4 -mthumb -Os -ffreestanding -fno-exceptions -fno-rtti -c uart.cpp
$ arm-none-eabi-ar rcs libdrivers.a uart.o
$ ./build.sh lib.elf telemetry.cpp -L. -ldrivers && ./init_order.sh lib.elf
080000ac t _GLOBAL__sub_I__ZN9TelemetryC2ERK4Uart
080000c8 t _GLOBAL__sub_I__ZN4UartC2Em
```

세 번째가 더 뜻밖입니다. 잘 되던 순서 그대로 LTO(Link Time Optimization, 링크할 때 파일 경계를 넘어 최적화)만 켰습니다.

```text
$ ./build.sh lto.elf -flto uart.cpp telemetry.cpp && ./init_order.sh lto.elf
0800009c t _sub_I_65535_0.0
```

LTO는 파일마다 하나씩 있던 초기화 함수를 한 함수로 합쳤습니다. 이제 표에는 한 칸뿐이라 순서를 알 수 없고, 그 함수를 역어셈블해야 합니다. 최적화를 끈 빌드가 읽기 쉽습니다.

```text
$ ./build.sh lto0.elf -flto -O0 uart.cpp telemetry.cpp
$ arm-none-eabi-objdump -d lto0.elf | grep -A6 '<_sub_I_65535_0.0>:' | grep bl
 80001b6:	f7ff fff7 	bl	80001a8 <_GLOBAL__sub_I__ZN9TelemetryC2ERK4Uart>
 80001ba:	f7ff ffc1 	bl	8000140 <_GLOBAL__sub_I__ZN4UartC2Em>
```

적은 순서와 반대로 불립니다. `-Os`에서도 `baud_`를 읽어 나누는 명령이 115200을 저장하는 명령보다 앞에 있었습니다. 우연이 아닙니다. GCC 14.2.0의 [`compare_ctor()`](https://github.com/gcc-mirror/gcc/blob/releases/gcc-14.2.0/gcc/ipa.cc#L1150-L1170)는 우선순위가 같은 초기화 함수를 일부러 뒤에서부터 늘어놓습니다. 라이브러리를 먼저 초기화하려는 것이라고 주석에 적혀 있습니다. 그렇다고 이 순서에 기대면 안 됩니다. 표준의 약속이 아니라 이 컴파일러의 구현입니다. **LTO를 켜면 소스 목록의 순서를 맞춰 둔 것이 거꾸로 작용할 수 있습니다.** 앞의 두 결과는 PC에서도 실행해 11과 0을 확인했고, LTO의 0은 역어셈블한 순서에서 나온 값입니다.

## 순서에 기대지 않게 고치기

파일 순서를 되돌리면 지금은 고쳐지지만 다음 정리 때 다시 깨집니다. 순서와 상관없게 만드는 방법은 넷입니다.

| 방법 | 순서를 정하는 것 | 고를 때 |
|---|---|---|
| `constexpr` 생성자와 `begin()` | 실행할 생성자가 없음 | 주소나 설정만 담는 드라이버. 먼저 고려 |
| 한 파일에 모으거나 `main()`에서 만들기 | 코드에 적은 순서 | 서로 물린 객체가 몇 개뿐일 때 |
| 함수 안의 `static` | 처음 부르는 때 | 생성자를 미리 계산할 수 없고 여러 파일이 쓸 때 |
| `init_priority` | 직접 적은 번호 | 남의 코드라 구조를 못 바꿀 때 |

### 생성자는 값만 담고, 하드웨어는 `begin()`에서

`Uart`의 생성자는 두 가지 일을 했습니다. 속도를 기억하고, 레지스터를 설정했습니다. 앞의 일은 컴파일할 때 끝낼 수 있습니다.

```cpp title="uart.h"
#pragma once
#include <cstdint>

class Uart {
public:
    constexpr explicit Uart(std::uint32_t baud) : baud_(baud) {}   // stores the setting only
    void begin(std::uint32_t clock_hz);                            // touches the hardware
    std::uint32_t baud() const { return baud_; }
private:
    std::uint32_t baud_;
};
extern Uart g_uart;
```

```cpp title="uart.cpp"
#include "uart.h"

static volatile std::uint32_t uart_brr;           // stands in for the BRR register

void Uart::begin(std::uint32_t clock_hz) { uart_brr = clock_hz / baud_; }

constinit Uart g_uart(115200);
```

`g_uart`는 이제 표에 없습니다. 값 115200은 `.data`에 들어 있어 startup의 첫 단계에서 준비됩니다. 파일을 어느 순서로 적어도, `-flto`를 켜도 남는 칸은 `Telemetry` 하나이고, PC에서 두 순서로 실행한 결과는 모두 11입니다.

C++20의 `constinit`은 이 상태를 지키는 표시입니다. 누군가 생성자에서 `constexpr`을 떼면 `'constinit' variable 'g_uart' does not have a constant initializer`라는 오류로 빌드가 멈춥니다. C++17이라면 빼도 동작은 같지만 어겼을 때 알려 주지 않습니다. 이 차이는 [Part 2-03](/blog/embedded/embedded-cpp/part2-03-constexpr-basics)에서 CRC 표로 자세히 봅니다.

`main()`에서 `begin()`을 부르는 일은 이제 직접 챙겨야 합니다. 빠뜨리면 이번에는 UART가 설정되지 않습니다. 대신 `main()`을 읽으면 설정하는 순서가 보입니다.

### 함수 안의 `static`

생성자가 실행 중에만 알 수 있는 값을 쓴다면 전역 객체를 함수로 감쌉니다. 처음 부른 순간에 만들어지므로 쓰는 쪽보다 늦을 수 없습니다.

```cpp
Uart& uart() {
    static Uart instance(115200);     // constructed at the first call
    return instance;
}

Telemetry g_telemetry(uart());        // constructs the Uart first
```

이 방법도 두 링크 순서에서 모두 11이 나왔습니다. 대가는 둘입니다. 부를 때마다 "이미 만들었나"를 검사하고, 하드웨어를 설정하는 때를 처음 부른 코드가 정합니다. 인터럽트에서 처음 불릴 수도 있습니다. 이 문제는 [Part 4-08](/blog/embedded/embedded-cpp/part4-08-singleton-alternatives)에서 다룹니다. `build.sh`의 `-fno-threadsafe-statics`를 빼면 `_sbrk`, `_write` 같은 이름이 없다며 링크가 실패합니다. 검사에 더해지는 잠금 함수가 예외 코드까지 끌고 오기 때문입니다. [Part 1-04](/blog/embedded/embedded-cpp/part1-04-code-size-analysis)의 `crt.cpp`와 `nosys.specs`로 이름을 채우면 링크되지만, 기본 newlib에서는 플래시가 248바이트에서 79,204바이트로 늘었습니다. newlib-nano에서는 298바이트입니다. 그런데 이 잠금 함수도 베어메탈에서는 [실제로 잠그지 않습니다](/blog/embedded/embedded-cpp/part1-03-runtime-requirements#베어메탈의-guard는-잠그지-않습니다).

### `init_priority`는 링커 스크립트까지 확인한다

GCC와 Clang에서는 객체에 번호를 붙일 수 있습니다. 번호가 작을수록 먼저이고, 번호가 없는 객체보다도 먼저입니다. [100까지는 구현이 쓰므로](https://gcc.gnu.org/onlinedocs/gcc/C_002b_002b-Attributes.html) 101부터 씁니다.

```cpp
__attribute__((init_priority(200))) Uart g_uart(115200);
```

이렇게 하면 `telemetry.cpp uart.cpp` 순서로 링크해도 `Uart`가 먼저 불리고, `-flto`에서도 같았습니다. 다만 순서를 맞추는 것은 컴파일러가 아니라 **링커 스크립트의 `SORT_BY_INIT_PRIORITY`** 입니다. 이 줄을 `KEEP(*(.init_array .init_array.*))`로 바꿔 링크하니 번호를 붙였는데도 `Telemetry`가 다시 앞으로 왔습니다. macOS용 g++-16은 `'init_priority' attribute ignored`라고 경고하고 무시했으니, PC에서 돌린 테스트로는 확인되지 않습니다. 붙인 뒤에는 `init_order.sh`로 봅니다.

## 생성자가 불릴 때 준비되지 않은 것

순서를 고쳐도 생성자가 하드웨어를 만진다면 문제가 하나 더 있습니다. `main()`에서 준비하는 것은 아직 하나도 준비되지 않았습니다.

**클록.** 처음의 `Uart` 생성자는 클록을 16 MHz로 보고 나눗수 138을 썼습니다. STM32F407은 리셋 뒤 내부 16 MHz로 돌므로 그 순간에는 맞습니다. 그런데 클록을 올리는 함수는 보통 `main()`에 있습니다. USART1의 클록이 84 MHz로 바뀌면 같은 나눗수로 나오는 속도는 84,000,000 ÷ 138 ≈ 608,696 bps(계산값)입니다. 통신이 깨지지만 생성자의 코드만 봐서는 틀린 곳이 없습니다. 클록이 바뀐 뒤에 `begin(84'000'000)`을 부르면 이 문제도 함께 사라집니다. 어느 클록이 몇 MHz인지는 [Modern Recipes 1-02](/blog/embedded/modern-recipes/part1-02-clock-timing)에서 확인합니다.

**RTOS.** FreeRTOS에서 전역 객체의 생성자가 큐를 만들면 큐는 만들어지지만 인터럽트가 막힌 채로 남습니다. Cortex-M4F용 [`port.c`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.1.0/portable/GCC/ARM_CM4F/port.c)는 크리티컬 섹션의 중첩 수를 `0xaaaaaaaa`에서 시작합니다. `xQueueCreate()`가 안에서 들어갔다 나와도 이 값이 0이 되지 않아 인터럽트를 다시 열지 않습니다. 스케줄러가 시작할 때 비로소 0으로 바꿉니다. 그 사이에 `main()`이 SysTick 인터럽트를 기다리는 `HAL_Delay()`를 부르면 돌아오지 않을 수 있습니다. FreeRTOS가 막는 우선순위에 SysTick이 들어 있으면 그렇습니다. RTOS 객체는 `main()`에서 하드웨어 초기화가 끝난 뒤, 스케줄러를 시작하기 전에 만듭니다.

## `.init_array` 섹션이 Flash에 있는지

순서가 아니라 표 자체가 사라지는 경우도 있습니다. 링커 스크립트에서 이 표를 담는 부분입니다.

```ld
.init_array : {
    __init_array_start = .;
    KEEP(*(SORT_BY_INIT_PRIORITY(.init_array.*))) KEEP(*(.init_array))
    __init_array_end = .;
} >FLASH
```

코드 어디에서도 표의 칸을 이름으로 부르지 않으므로, 쓰지 않는 섹션을 버리는 `--gc-sections`에게는 필요 없는 데이터로 보입니다. `KEEP`은 버리지 말라는 표시입니다. 두 `KEEP`을 지우고 링크하니 경고 없이 성공했고, `init_order.sh`는 이렇게 답했습니다.

```text
nokeep.elf: .init_array is empty or missing
```

`g_uart`와 두 생성자도 함께 버려졌습니다. 이때도 `bytes_per_tick()`은 0이라 순서가 틀린 때와 증상이 같습니다. 둘을 가르는 방법은 다음 표에 있습니다.

## 증상으로 찾기

전역 객체가 0으로만 채워져 있을 때 `init_order.sh`부터 돌립니다.

| `init_order.sh`의 출력 | 원인 | 고칠 곳 |
|---|---|---|
| `.init_array is empty or missing` | `KEEP`이 빠졌거나 링커 스크립트에 이 섹션이 없음 | 링커 스크립트 |
| 쓰는 쪽이 만드는 쪽보다 위에 있음 | 파일 사이의 순서 | 앞의 네 방법 |
| `_sub_I_65535_0.0` 한 줄 | LTO가 합침. 순서는 아직 모름 | `objdump -d`로 그 함수를 읽음 |
| 순서는 맞음 | startup이 표를 돌지 않거나, 생성자가 끝난 뒤에 다른 코드가 값을 덮어씀 | 그 초기화 함수에 중단점을 걸어 멈추는지 확인 |

마지막 줄에서 중단점에 멈추지 않으면 C 프로젝트에서 가져온 startup에 3번 단계가 없는 것입니다. 멈춘다면 생성자는 정상이고 그 뒤의 코드를 찾습니다.

목록에는 파일마다 이름이 하나만 나옵니다. 찾는 객체가 없으면 같은 파일의 다른 이름이 있는지 먼저 봅니다. 그것도 없다면 컴파일할 때 값이 정해진 객체이거나, 아무도 쓰지 않아 그 파일이 라이브러리에서 링크되지 않은 것입니다. `arm-none-eabi-nm -C firmware.elf | grep g_uart`로 객체가 있는지 봅니다.

## 정리

- 생성자가 다른 파일의 전역 객체를 쓰는지 찾습니다. 없다면 순서는 문제가 되지 않습니다.
- 있다면 `init_order.sh`로 지금 순서를 확인하되, 맞게 나와도 고칩니다. 라이브러리로 옮기거나 LTO를 켜는 순간 바뀝니다.
- 생성자는 값만 담게 하고 하드웨어와 RTOS를 만지는 일은 `main()`에서 부릅니다. 순서, 클록, RTOS 문제가 한 번에 사라집니다.
- `main()`이 끝나지 않는 펌웨어라면 전역 객체의 소멸자는 불리지 않습니다. 소멸자가 있으면 등록하는 코드만 남습니다([Part 1-02](/blog/embedded/embedded-cpp/part1-02-compiler-flags#-fno-use-cxa-atexit--등록-방식-변경)).

이 글의 순서는 PC에서의 실행과 보드용 ELF를 읽은 결과입니다. 보드에서 실행하지는 않았습니다.

## 관련 항목

- [Part 1-03: 런타임 요구사항](/blog/embedded/embedded-cpp/part1-03-runtime-requirements) — 생성자를 부르지 않는 startup에서 나오는 증상을 실행해 봅니다
- [Part 4-08: Singleton 대안](/blog/embedded/embedded-cpp/part4-08-singleton-alternatives) — 만드는 때와 설정하는 때를 나누는 설계
- [Modern Recipes 3-06: 스타트업 코드](/blog/embedded/modern-recipes/part3-06-startup-code) — ST의 startup과 `SystemInit()`, FPU 설정

## 다음 글

[Part 1-07: 링커 스크립트와 C++](/blog/embedded/embedded-cpp/part1-07-linker-scripts) — 여기서 쓴 `memory.ld`를 읽고, `.data`와 C++ 객체가 플래시와 RAM의 어디에 놓이는지 봅니다.
