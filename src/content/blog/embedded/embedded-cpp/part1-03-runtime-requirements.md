---
title: "임베디드 C++ 런타임 요구사항 — libstdc++·newlib·crt0 분석"
slug: "embedded/embedded-cpp/part1-03-runtime-requirements"
date: 2026-04-28T09:03:00
description: "베어메탈에서 C++ 기능을 하나씩 켜며 런타임이 무엇을 해 줘야 하는지, 빠지면 어떤 링크 오류와 증상이 나는지, 라이브러리 선택에 따라 ELF가 얼마나 커지는지 QEMU로 확인합니다."
series: "Embedded C++ for Real Systems"
seriesOrder: 3
tags: [cpp, embedded, runtime, libstdc++, newlib, libgcc, libsupc++]
type: tech
topics: ["embedded"]
---

## 한 줄 요약

> **C++ 런타임은 컴파일러가 "누군가 해 주겠지" 하고 남긴 함수들의 모음입니다.** 대부분은 빠지면 링크가 실패하지만, 전역 생성자나 순수 가상 함수처럼 링크가 성공한 채 실행 중에야 문제가 드러나는 것도 있습니다.

## 어떤 문제를 푸는가

C로 잘 돌던 펌웨어에 C++ 파일을 하나 넣으면 다음 셋 중 하나를 만나기 쉽습니다.

- `undefined reference to '__cxa_guard_acquire'`처럼 쓴 적 없는 함수를 찾는 링크 오류가 납니다.
- 링크는 됐는데 전역 객체의 값이 0이거나, 가상 함수를 부르다가 HardFault로 멈춥니다.
- 함수 안에 `static` 객체 하나를 넣었을 뿐인데 ELF가 76 KB 가까이로 커집니다.

셋의 원인은 같습니다. 컴파일러는 전역 객체 생성, `static` 초기화, `new`, `throw`를 기계어로 다 풀어 쓰지 않고 정해진 이름의 함수를 부르는 코드만 만듭니다. PC에서는 OS와 표준 라이브러리가 그 함수를 채워 주지만, 베어메탈(OS 없이 도는 환경)에서는 누가 채울지 직접 정해야 합니다.

이 글은 C++ 기능을 하나씩 켜면서 무엇이 필요한지, 빠지면 어떤 증상이 나는지, 어떻게 확인하는지를 차례로 봅니다. C로 펌웨어를 빌드해 봤고 [Part 1-02](/blog/embedded/embedded-cpp/part1-02-compiler-flags)의 `-fno-exceptions`·`-fno-rtti`를 아는 독자를 대상으로 합니다.

[실험 준비](#실험-준비)부터 [라이브러리 고르기](#라이브러리-고르기--none-nano-full)까지가 본론이고 순서대로 이어집니다. 그 뒤의 libgcc, 부트 시퀀스, 보드 포트는 필요할 때 찾아 읽어도 됩니다. 이미 오류를 만났다면 [증상으로 찾기](#증상으로-찾기)부터 봅니다.

## 한눈에 보는 구조 — 누가 무엇을 채우나

GCC 계열 툴체인에서 C++ 코드가 기대는 것은 라이브러리 셋과 직접 준비하는 코드 둘입니다. 화살표 옆의 이름은 화살표가 출발한 쪽이 부르는 함수입니다. `.init_array`만 함수가 아니라 startup이 차례로 부를 생성자의 목록입니다.

![내 코드의 오브젝트가 libstdc++와 libgcc를 부르고, libstdc++가 libc와 libgcc를, libc가 보드 포트 함수를 부르는 구조. startup과 링커 스크립트는 .init_array로 전역 생성자를 부름](/images/blog/embedded-cpp/diagrams/part1-03-runtime-layers.svg)

| 제공자 | 맡은 일 | 이 글에서 볼 심볼 |
| --- | --- | --- |
| startup + 링커 스크립트 | RAM 준비, 전역 생성자 호출 | `__init_array_start` |
| libsupc++ (`libstdc++.a`에도 포함) | C++ 언어 기능 지원 | `__cxa_guard_*`, `__cxa_pure_virtual`, `operator new`, `__cxa_throw` |
| libstdc++ | `std::string`, `std::vector` 같은 표준 라이브러리 | `std::` 이름 |
| libgcc | CPU 명령 하나로 못 하는 연산, 예외 때 스택 되감기(unwind) | `__aeabi_uldivmod`, `_Unwind_*` |
| libc(여기서는 newlib) | `malloc`, `printf`, `abort` | `__cxa_atexit` |
| 보드 포트 | libc가 OS에 부탁하던 일 | `_sbrk`, `_write`, `_exit` |

그림에서 주황색 둘이 보드마다 준비할 부분입니다. 파란색은 툴체인에 들어 있지만, 넣을지 말지와 어떤 판을 넣을지는 링크 옵션이 정합니다.

## 실험 준비

앞 글까지 쓰던 Homebrew `arm-none-eabi-g++`에는 newlib과 libstdc++가 없습니다. 그래서 이 글은 둘 다 들어 있는 [Arm GNU Toolchain 14.2.Rel1](https://developer.arm.com/downloads/-/arm-gnu-toolchain-downloads)(GCC 14.2.1, newlib 4.4.0)을 쓰고, QEMU 11.2.0의 `netduinoplus2`(Cortex-M4) 보드에서 실행합니다. Flash와 RAM 주소가 아래 `memory.ld`와 맞는 보드입니다. 링커 스크립트는 [Part 1-07](/blog/embedded/embedded-cpp/part1-07-linker-scripts#링커-스크립트-예시--sram과-ccm을-분리하기)의 `memory.ld`를 그대로 저장해 씁니다.

명령 이름이 Homebrew 것과 같으므로 새 툴체인을 `PATH` 앞에 두고 버전을 확인합니다. Homebrew 컴파일러가 먼저 잡히면 첫 빌드부터 `stdint.h`가 없다며 멈춥니다.

```bash
export PATH="/path/to/arm-gnu-toolchain-14.2.rel1/bin:$PATH"   # the unpacked toolchain
arm-none-eabi-g++ --version                                    # must print 14.2.1
```

나머지 파일도 같은 디렉터리에 둡니다. 먼저 출력 함수의 선언입니다. `read_baud()`는 컴파일러가 값을 미리 계산해 버리지 못하게 하려고 둔 함수입니다.

```cpp title="board.h"
#pragma once
#include <stdint.h>
extern "C" {
void put(const char* s);
void put_num(const char* tag, uint32_t value, uint32_t base = 10);
[[noreturn]] void _exit(int code);
}
inline uint32_t read_baud() {                        // a value the compiler cannot fold
    static volatile uint32_t setting = 115200;
    return setting;
}
```

`board.cpp`는 C++ 펌웨어가 돌기 위한 최소 startup입니다. `Reset_Handler`가 `.data`를 복사하고 `.bss`를 지운 다음 `.init_array`를 돌고 `main`으로 갑니다. 출력은 UART 대신 semihosting으로 합니다. `bkpt 0xab` 명령을 만나면 QEMU나 디버거가 대신 글자를 찍어 주는 방식이라, 디버거를 붙이지 않은 실제 보드에서는 `put()`과 `_exit()`를 UART 출력과 정지 코드로 바꿔야 합니다.

```cpp title="board.cpp"
#include "board.h"
extern "C" {
extern uint32_t _sidata, _sdata, _edata, _sbss, _ebss, _estack;   // from memory.ld
extern void (*__init_array_start[])(), (*__init_array_end[])();
int main();
void* __dso_handle = nullptr;                        // crtbegin.o defines this normally

static int semihost(int op, const void* arg) {       // answered by QEMU or a debugger
    register int r0 __asm__("r0") = op;
    register const void* r1 __asm__("r1") = arg;
    __asm__ volatile("bkpt 0xab" : "+r"(r0) : "r"(r1) : "memory");
    return r0;
}
void put(const char* s) { semihost(0x04, s); }       // SYS_WRITE0
void put_num(const char* tag, uint32_t value, uint32_t base) {
    char text[11];
    int i = 10;
    text[i] = 0;
    do { text[--i] = "0123456789abcdef"[value % base]; value /= base; } while (value);
    put(tag); put(&text[i]); put("\n");
}
void _exit(int code) {
    const uint32_t block[2] = {0x20026u, uint32_t(code)};
    semihost(0x20, block);                           // SYS_EXIT_EXTENDED
    for (;;) {}
}
__attribute__((used)) void report_fault(const uint32_t* frame) {
    put_num("HardFault pc=0x", frame[6], 16);        // stacked program counter
    _exit(3);
}
__attribute__((naked)) void HardFault_Handler() { __asm__("mrs r0, msp\n b report_fault"); }
__attribute__((weak)) void PendSV_Handler() {}

void Reset_Handler() {
    for (uint32_t *s = &_sidata, *d = &_sdata; d < &_edata;) *d++ = *s++;
    for (uint32_t* d = &_sbss; d < &_ebss;) *d++ = 0;
#ifndef SKIP_INIT_ARRAY
    for (auto f = __init_array_start; f < __init_array_end; ++f) (*f)();
#endif
    _exit(main());
}
__attribute__((section(".isr_vector"), used)) const void* const vectors[16] = {
    &_estack, (const void*)Reset_Handler, nullptr, (const void*)HardFault_Handler,
    nullptr, nullptr, nullptr, nullptr, nullptr, nullptr, nullptr, nullptr,
    nullptr, nullptr, (const void*)PendSV_Handler, nullptr};
}
```

`run.sh`는 빌드하고 크기를 출력한 뒤 QEMU로 실행합니다. 첫 인자로 어떤 라이브러리를 링크할지 고릅니다. `none`은 libgcc만, `nano`와 `full`은 newlib과 libstdc++를 넣습니다. `--specs`는 링크할 라이브러리 묶음을 적은 파일을 고르는 옵션입니다. `nano.specs`는 작게 빌드한 newlib과 libstdc++로 바꾸고, `nosys.specs`는 OS가 없을 때 쓰는 임시 시스템 호출 함수를 넣습니다. 둘의 차이는 [라이브러리 고르기](#라이브러리-고르기--none-nano-full)에서 다룹니다.

```bash title="run.sh"
#!/bin/bash
# usage: ./run.sh none|nano|full source.cpp [extra sources or options]
libs=$1; src=$2; shift 2
F=(-mcpu=cortex-m4 -mthumb -std=c++17 -Os -ffunction-sections -fdata-sections
   -fno-exceptions -fno-rtti)
L=(-T memory.ld -nostartfiles
   -Wl,--gc-sections,-Map=out.map,--defsym=end=_end,--no-warn-rwx-segments)
case $libs in
  none) R=(-nostdlib -lgcc) ;;
  nano) R=(port.cpp --specs=nano.specs --specs=nosys.specs) ;;
  full) R=(port.cpp --specs=nosys.specs) ;;
esac
rm -f out.elf
arm-none-eabi-g++ "${F[@]}" board.cpp "$src" "$@" "${L[@]}" "${R[@]}" -o out.elf || exit 1
arm-none-eabi-size out.elf
qemu-system-arm -M netduinoplus2 -nographic \
  -semihosting-config enable=on,target=native -kernel out.elf
echo "exit=$?"
```

`nano`와 `full`이 쓰는 `port.cpp`는 newlib이 요구하는 보드 포트입니다. `_write`는 글자를 내보내고, `_sbrk`는 힙(heap)으로 쓸 RAM을 내줍니다.

```cpp title="port.cpp"
#include <errno.h>
#include <stddef.h>
#include "board.h"
extern "C" {
extern char _end, _estack;                           // from memory.ld
void _fini() {}                                      // crti.o defines this normally

int _write(int, const char* buf, int len) {          // printf and terminate messages
    char text[2] = {0, 0};
    for (int i = 0; i < len; ++i) { text[0] = buf[i]; put(text); }
    return len;
}
void* _sbrk(ptrdiff_t n) {                           // heap stops 1 KB below the stack top
    static char* brk = &_end;
    if (n > &_estack - 0x400 - brk || n < &_end - brk) {
        errno = ENOMEM;
        return reinterpret_cast<void*>(-1);
    }
    char* previous = brk;
    brk += n;
    return previous;
}
}
```

비교 기준은 클래스 템플릿과 `constexpr`만 쓴 프로그램입니다.

```cpp title="base.cpp"
#include "board.h"
template <typename T> struct Scale {
    T factor;
    constexpr T operator()(T value) const { return value * factor; }
};
constexpr Scale<uint32_t> twice{2};

int main() {
    put_num("value=", twice(read_baud()));
    return 0;
}
```

```bash
chmod +x run.sh
./run.sh none base.cpp
```

```text
   text	   data	    bss	    dec	    hex	filename
    358	      4	      0	    362	    16a	out.elf
value=230400
exit=0
```

libgcc 말고는 아무 라이브러리도 없이 링크되고 실행됩니다. 템플릿과 `constexpr`는 컴파일 중에 끝나는 일이라 런타임이 할 일이 없기 때문입니다. 이제 기능을 하나씩 더합니다. 앞으로 싣는 출력에서는 크기 두 줄과 링커의 반복 경고를 생략합니다.

## 전역 객체 — 생성자는 startup이 부릅니다

전역 객체의 생성자는 `main`보다 먼저 돌아야 하는데, `main` 앞에서 도는 코드는 startup뿐입니다. 컴파일러는 생성자를 부르는 함수를 만들어 그 주소를 `.init_array` 섹션에 넣고, startup이 이 목록을 순서대로 부르기를 기대합니다.

```cpp title="global.cpp"
#include "board.h"
struct Uart {
    uint32_t baud;
    Uart() : baud(read_baud()) {}
#ifdef WITH_DTOR
    ~Uart() { put("~Uart\n"); }
#endif
};
Uart uart;

int main() {
    put_num("baud=", uart.baud);
    return 0;
}
```

`board.cpp`에는 이 목록을 도는 반복문이 있습니다. `-DSKIP_INIT_ARRAY`로 그 줄만 빼 봅니다.

```text
$ ./run.sh none global.cpp
baud=115200
exit=0

$ ./run.sh none global.cpp -DSKIP_INIT_ARRAY
baud=0
exit=0
```

링크 오류도 경고도 없이 `baud`가 0이 됐습니다. 객체의 메모리는 `.bss`에 있어 0으로 지워졌지만 생성자가 돌지 않은 것입니다. C 프로젝트의 startup을 그대로 가져왔을 때 이 증상이 나오면, `Reset_Handler`가 `.init_array`를 돌거나 newlib의 `__libc_init_array()`를 부르는지 봅니다. 링커 스크립트에서 `KEEP`이 빠져도 증상이 같습니다([Part 1-06](/blog/embedded/embedded-cpp/part1-06-startup-code)).

### 소멸자가 있으면 등록 함수가 필요합니다

같은 객체에 소멸자를 붙이면 이번에는 링크가 실패합니다.

```text
$ ./run.sh none global.cpp -DWITH_DTOR
global.cpp:(.text.startup._GLOBAL__sub_I_uart+0xc): undefined reference to `__aeabi_atexit'
```

생성자가 끝난 직후 "프로그램이 끝날 때 이 소멸자를 불러 달라"고 등록하는 함수입니다. Itanium C++ ABI의 `__cxa_atexit`를 Arm C++ ABI가 `__aeabi_atexit`라는 이름으로 감쌌습니다. libsupc++의 `__aeabi_atexit`가 newlib의 `__cxa_atexit`를 부르는 식으로 연결됩니다.

등록할 때 어느 실행 파일의 객체인지 나타내는 `__dso_handle`의 주소도 함께 넘깁니다. 보통은 GCC의 `crtbegin.o`가 정의하지만 `-nostartfiles`로 링크하면 빠지므로 `board.cpp`에 직접 두었습니다.

`main`에서 돌아오지 않는 펌웨어라면 등록된 소멸자가 불릴 일이 없습니다. 이 글의 `board.cpp`도 `exit()`가 아니라 `_exit()`로 끝나므로 `nano`로 링크해 실행해도 `~Uart`는 찍히지 않습니다. 그런 펌웨어에서는 등록을 버리는 함수를 직접 둘 수 있습니다([최소 C++ 런타임](#최소-c-런타임--직접-제공)).

## 함수 안 static — guard 함수가 필요합니다

함수 안의 `static` 객체는 그 함수가 처음 불릴 때 한 번만 생성돼야 합니다. "이미 만들었는가"를 기록하는 변수를 guard라고 하고, 컴파일러는 guard를 다루는 일을 `__cxa_guard_acquire`와 `__cxa_guard_release`에 맡깁니다.

```cpp title="static.cpp"
#include "board.h"
#define SCB_ICSR (*reinterpret_cast<volatile uint32_t*>(0xE000ED04u))

struct Uart {
    uint32_t baud = 0;
    Uart() {
        put("ctor begin\n");
#ifdef IRQ_IN_CTOR
        SCB_ICSR = 1u << 28;                         // pend PendSV: the interrupt runs now
        __asm__ volatile("dsb\n isb");
#endif
        baud = read_baud();
        put("ctor end\n");
    }
};
Uart& uart() {
    static Uart instance;
    return instance;
}
extern "C" void PendSV_Handler() { put_num("isr baud=", uart().baud); }

int main() {
#ifdef INIT_FIRST
    __asm__ volatile("cpsid i");
    uart();                                          // finish the first call here
    __asm__ volatile("cpsie i");
#endif
    put_num("main baud=", uart().baud);
    return 0;
}
```

```text
$ ./run.sh none static.cpp
static.cpp:(.text._Z4uartv+0x12): undefined reference to `__cxa_guard_acquire'
static.cpp:(.text._Z4uartv+0x30): undefined reference to `__cxa_guard_release'
```

두 함수는 짝으로 움직입니다. `acquire`가 1을 돌려주면 생성자를 실행한 뒤 `release`를 부르고, 0을 돌려주면 이미 끝난 것이라 건너뜁니다. Arm에서 guard는 32비트 한 워드이고, 최하위 비트가 1이면 초기화가 끝났다는 뜻입니다.

### 베어메탈의 guard는 잠그지 않습니다

C++11부터 다른 스레드가 초기화 중인 `static`에 들어오면 끝날 때까지 기다려야 합니다. 그런데 이 툴체인의 `arm-none-eabi-g++ -v`는 `Thread model: single`을 출력합니다. libstdc++가 스레드를 모르는 상태로 빌드됐다는 뜻이고, [Part 1-02](/blog/embedded/embedded-cpp/part1-02-compiler-flags#-fno-threadsafe-statics--magic-static-끄기)에서 본 `__cxa_guard_acquire`는 이때 기다리지 않습니다. "초기화 중" 표시가 이미 있으면 오류로 처리합니다.

생성자가 도는 중에 인터럽트가 들어와 같은 `uart()`를 부르는 상황을 만들었습니다. `-DIRQ_IN_CTOR`는 생성자 안에서 PendSV 인터럽트를 발생시킵니다.

```text
$ ./run.sh full static.cpp -DIRQ_IN_CTOR
ctor begin
terminate called after throwing an instance of '__gnu_cxx::recursive_init_error'
  what():  std::exception
exit=1

$ ./run.sh nano static.cpp -DIRQ_IN_CTOR
ctor begin
HardFault pc=0x80001ba
exit=3

$ ./run.sh nano static.cpp -DIRQ_IN_CTOR -fno-threadsafe-statics
ctor begin
ctor begin
ctor end
isr baud=115200
isr baud=115200
ctor end
main baud=115200
exit=0
```

`full`은 예외를 던지고 끝났고, `nano`는 `__cxa_guard_acquire` 안의 `udf`(일부러 fault를 내는 명령)에서 멈췄습니다. fault 주소가 어느 함수인지는 `addr2line`으로 찾습니다.

```text
$ arm-none-eabi-addr2line -f -e out.elf 0x80001ba
__cxa_guard_acquire
??:?
```

guard 함수 호출을 없애는 `-fno-threadsafe-statics`에서는 멈추지 않는 대신 `ctor begin`이 두 번 찍혔습니다. `isr baud`도 두 번인 것은 인터럽트 안에서 다시 돈 생성자가 PendSV를 한 번 더 요청했기 때문입니다. 생성자가 두 번 돈 것이라, 하드웨어를 설정하는 생성자였다면 설정이 중간에 덮어써집니다.

RTOS 태스크 두 개가 `uart()`를 처음 부르는 시점이 겹쳐도 대개 같은 분기를 탑니다. `acquire`는 상대가 인터럽트인지 태스크인지 구별하지 않고 표시만 보기 때문입니다. 다만 표시를 읽고 쓰는 동작이 나뉘어 있어, 그 사이에 태스크가 바뀌면 둘 다 1을 받아 생성자가 두 번 돌 수도 있습니다. 해결책은 인터럽트나 스케줄러를 켜기 전에 한 번 불러 초기화를 끝내는 것입니다. `-DINIT_FIRST`가 그렇게 합니다.

```text
$ ./run.sh nano static.cpp -DIRQ_IN_CTOR -DINIT_FIRST
ctor begin
ctor end
isr baud=115200
main baud=115200
exit=0
```

## 순수 가상 함수 — 링크는 되고 실행 중에 멈춥니다

기반 클래스의 생성자가 도는 동안 파생 클래스 부분은 아직 없습니다. 이때 순수 가상 함수를 부르면 실행할 본체가 없습니다. C++ 표준은 이런 호출을 미정의 동작으로 정하고, 컴파일러는 가상 함수 테이블(vtable)의 그 칸에 `__cxa_pure_virtual`의 주소를 넣어 둡니다.

아래 `Driver`의 생성자는 `start()`를 거쳐 `open()`을 부릅니다. 생성자에서 `open()`을 직접 부르면 컴파일러가 경고하고, vtable을 거치지 않으므로 `Driver::open()`의 본체가 없다는 링크 오류가 납니다. 이렇게 한 단계 거치면 `-Wall`에서도 조용합니다.

```cpp title="pure.cpp"
#include "board.h"
struct Driver {
    Driver() { start(); }                            // Uart part does not exist yet
    void start();
    virtual void open() = 0;
};
void Driver::start() { open(); }

struct Uart : Driver {
    void open() override { put("open\n"); }
};

int main() {
    Uart uart;
    put("done\n");
    return 0;
}
```

```text
$ ./run.sh none pure.cpp
HardFault pc=0x0
exit=3

$ ./run.sh full pure.cpp
HardFault pc=0x0
exit=3
```

`none`에서도 링크가 성공했고, libstdc++를 넣은 `full`에서도 똑같이 멈췄습니다. 오브젝트의 심볼을 보면 이유가 나옵니다.

```text
$ arm-none-eabi-g++ -mcpu=cortex-m4 -mthumb -Os -fno-exceptions -fno-rtti -c pure.cpp
$ arm-none-eabi-nm -u pure.o
         w __cxa_pure_virtual
         U put
```

`U`는 반드시 찾아야 하는 심볼이고, `w`는 없어도 되는 약한(weak) 심볼입니다. ELF 규격에 따르면 링커는 약한 심볼을 채우려고 아카이브(`.a` 파일)를 뒤지지 않으며, 끝까지 없으면 값을 0으로 둡니다. 그래서 vtable 칸에 0이 들어갔고 CPU가 0번지를 실행하려다 멈췄습니다.

libsupc++의 기본 구현은 `pure virtual method called`를 출력하고 `std::terminate()`를 부르지만, 이렇게 해서는 링크되지 않습니다. 방법은 두 가지입니다.

- `-Wl,-u,__cxa_pure_virtual`로 라이브러리 구현을 강제로 가져옵니다. `nano`에서는 위 메시지가 나왔고 text가 424바이트에서 784바이트가 됐습니다.
- `__cxa_pure_virtual`을 직접 정의합니다. 메시지를 남기고 멈추거나 리셋하는 등 보드 정책대로 만들 수 있고, 40바이트 안팎이면 됩니다.

직접 정의해도 잘못된 호출이 정상 동작이 되지는 않습니다. 원인을 바로 알 수 있는 곳에서 멈추게 해 줄 뿐입니다. 고칠 곳은 생성자나 소멸자에서 가상 함수를 부르는 코드입니다. HardFault 때 저장된 PC가 0이면 함께 저장된 LR(Link Register, 돌아갈 주소를 담는 레지스터)을 따라가 호출한 쪽을 찾습니다([HardFault 분석](/blog/embedded/modern-recipes/part10-04-hardfault-analysis)).

## new와 delete — null을 돌려주면 안 됩니다

`new Frame`은 메모리를 얻는 `operator new`와 생성자 호출로 나뉩니다. `operator new`는 libsupc++에 있고 newlib의 `malloc`을, `malloc`은 다시 보드의 `_sbrk`를 부릅니다. 셋 중 하나만 빠져도 링크가 멈춥니다.

```text
$ ./run.sh none heap.cpp
heap.cpp:(.text._Z10make_framev+0x6): undefined reference to `operator new(unsigned int)'
```

동적 할당을 금지한 프로젝트라면 이 오류가 오히려 검사 도구가 됩니다. 누군가 `new`를 쓰면 빌드가 실패하기 때문입니다. 가상 소멸자가 있는 클래스는 `new`를 쓰지 않아도 `operator delete`를 요구하므로, 그때는 소멸자를 `protected`이고 가상이 아니게 두거나([Part 1-04](/blog/embedded/embedded-cpp/part1-04-code-size-analysis#워크플로-4--vtable-크기-추적)), 멈추는 `operator delete`를 정의합니다([아래](#최소-c-런타임--직접-제공)).

힙을 쓴다면 메모리가 모자랄 때가 문제입니다. 아래 프로그램은 RAM이 128 KB인 보드에서 1 KB짜리 `Frame`을 200개 요청합니다.

```cpp title="heap.cpp"
#include <stdlib.h>
#include "board.h"
struct Frame {
    uint32_t id;
    uint8_t data[1020];
    Frame() : id(7) {}
};

#if defined(NEW_IS_MALLOC)                           // Bad: may return null
void* operator new(size_t n) { return malloc(n); }
#elif defined(NEW_STOPS)                             // Good: never returns null
void* operator new(size_t n) {
    if (void* p = malloc(n)) return p;
    put("out of memory\n");
    _exit(2);
}
#endif

__attribute__((noinline)) Frame* make_frame() { return new Frame; }

int main() {
    for (uint32_t i = 1; i <= 200; ++i) {            // asks for 200 KB, RAM is 128 KB
        Frame* f = make_frame();
        if (f == nullptr) { put_num("null at ", i); return 0; }
        if (reinterpret_cast<uintptr_t>(f) < 0x20000000u) {
            put_num("not a RAM address at ", i);
            return 1;
        }
    }
    return 0;
}
```

```text
$ ./run.sh full heap.cpp
terminate called after throwing an instance of 'std::bad_alloc'
  what():  std::bad_alloc
exit=1

$ ./run.sh nano heap.cpp
exit=1

$ ./run.sh nano heap.cpp -DNEW_IS_MALLOC
not a RAM address at 126
exit=1

$ ./run.sh nano heap.cpp -DNEW_STOPS
out of memory
exit=2
```

기본 `operator new`는 실패하면 `std::bad_alloc`을 던집니다. 내 코드를 `-fno-exceptions`로 컴파일해도 이미 빌드된 라이브러리는 바뀌지 않으므로 `full`에서는 예외가 던져지고, 받을 곳이 없어 프로그램이 끝납니다. `nano`의 라이브러리는 예외 없이 빌드돼 있어 아무 메시지 없이 `abort()`로 끝납니다. 보드의 `_exit()`가 무한 루프라면 그냥 멈춘 것처럼 보입니다.

세 번째가 가장 위험합니다. `return malloc(n);`으로 만든 `operator new`가 126번째에 null을 돌려줬는데, 바로 아래의 `f == nullptr` 검사에 걸리지 않았습니다. C++ 표준에서 `noexcept`가 아닌 `operator new`는 null을 돌려주지 않기로 약속돼 있어, GCC가 null 검사를 지우고 곧바로 생성자를 실행하기 때문입니다. `-DNEW_IS_MALLOC`로 다시 빌드한 `out.elf`에서 `make_frame()`의 가운데 세 줄을 보면 이렇습니다.

```text
$ arm-none-eabi-objdump -d --disassemble=_Z10make_framev out.elf
 8000126:	f000 f837 	bl	8000198 <malloc>
 800012a:	2307      	movs	r3, #7
 800012c:	6003      	str	r3, [r0, #0]
```

`malloc`의 결과를 보지 않고 `id`에 7을 씁니다. null이면 0번지에 쓰는 셈입니다. 그래서 직접 만드는 `operator new`는 `NEW_STOPS`처럼 실패할 때 돌아오지 않아야 합니다. `-fcheck-new`를 주면 검사가 남아 `null at 126`이 나오지만, 약속을 어긴 `operator new`를 고치는 편이 낫습니다.

실패를 값으로 받고 싶으면 `new (std::nothrow) Frame`을 쓰되, 아래 형태의 `operator new`도 직접 정의합니다. 라이브러리의 기본 구현은 일반 `operator new`를 부르고 예외를 잡아 null로 바꾸는 방식입니다. 그래서 `nano`에서는 `abort()`로 끝나고, `NEW_STOPS`를 함께 쓰면 거기서 멈춥니다. 이 함수를 넣은 `nano` 빌드는 `null at 126`을 출력하고 정상으로 끝났습니다.

```cpp
#include <new>
void* operator new(size_t n, const std::nothrow_t&) noexcept { return malloc(n); }
```

힙을 쓰지 않는 설계는 [Part 3-01](/blog/embedded/embedded-cpp/part3-01-no-dynamic-alloc)에서 다룹니다.

## 예외와 RTTI — 라이브러리와 테이블이 모두 필요합니다

예외를 켜면 컴파일러가 남기는 참조가 크게 늘어납니다. `throw`는 예외 객체를 할당하고, 스택을 되감으며 소멸자를 부르고, 타입이 맞는 `catch`를 찾아야 하기 때문입니다.

```cpp title="throw.cpp"
#include "board.h"
void check(uint32_t length) {
    if (length > 64) throw length;
}
int main() {
    try {
        check(read_baud());
    } catch (uint32_t length) {
        put_num("caught ", length);
    }
    return 0;
}
```

`none`으로 링크하면 `__cxa_allocate_exception`, `__cxa_throw`, `__cxa_begin_catch`, `__gxx_personality_v0`, `typeinfo for unsigned long` 등이 없다고 나옵니다. 이 함수들은 직접 만들 만한 크기가 아니므로 라이브러리를 링크합니다.

```text
$ ./run.sh full throw.cpp -fexceptions
caught 115200
exit=0

$ ./run.sh nano throw.cpp -fexceptions
exit=1
```

`nano`는 링크도 됐고 `catch`도 있는데 예외를 잡지 못했습니다. 스택을 되감으려면 지나가는 함수마다 `.ARM.exidx` 섹션에 되감는 방법이 적혀 있어야 합니다. 두 라이브러리에서 `__cxa_throw`의 항목을 찾아봤습니다.

```bash
for lib in libsupc++.a libsupc++_nano.a; do
  archive=$(arm-none-eabi-g++ -mcpu=cortex-m4 -mthumb -print-file-name=$lib)
  echo "$lib $(arm-none-eabi-readelf -SW "$archive" | grep -c 'ARM.exidx.text.__cxa_throw')"
done
```

```text
libsupc++.a 2
libsupc++_nano.a 0
```

`full`의 2는 섹션과 그 재배치 섹션입니다. `nano`의 libsupc++에는 `.ARM.exidx`가 하나도 없습니다. 그래서 최종 ELF의 `__cxa_throw`는 "되감을 수 없음" 구간에 들어가고, 첫 단계에서 되감기가 멈춰 `std::terminate()`로 갑니다. 이 툴체인에서 예외를 쓰려면 `--specs=nano.specs`를 빼야 합니다. 링커 스크립트가 `.ARM.exidx`를 버리는 경우에도 `catch`까지 가지 못합니다([Part 1-07](/blog/embedded/embedded-cpp/part1-07-linker-scripts#eh_frame--예외-unwind-table)).

`dynamic_cast`는 실행 중에 객체의 타입을 찾아봐야 하므로 `__dynamic_cast`와 타입 정보 테이블이 필요합니다. 이쪽은 `nano`에서도 동작합니다.

```cpp title="cast.cpp"
#include "board.h"
struct Driver { virtual void open() = 0; };
struct Uart : Driver { void open() override {} };
struct Spi : Driver { void open() override {} };

__attribute__((noinline)) bool is_uart(Driver* d) { return dynamic_cast<Uart*>(d) != nullptr; }

int main() {
    Uart uart;
    Spi spi;
    put_num("uart ", is_uart(&uart));
    put_num("spi ", is_uart(&spi));
    return 0;
}
```

```text
$ ./run.sh nano cast.cpp -frtti
uart 1
spi 0
exit=0
```

예외 없이 오류를 전달하는 방법은 [Part 3-05](/blog/embedded/embedded-cpp/part3-05-no-exception-design), RTTI 없이 타입을 구분하는 방법은 [Part 3-08](/blog/embedded/embedded-cpp/part3-08-no-rtti-design)에 있습니다.

## 최소 C++ 런타임 — 직접 제공

직접 정의해도 되는 것은 동작이 단순하고 보드 정책에 가까운 함수입니다. 앞에서 링크 오류가 난 함수들을 모으면 이 정도입니다.

```cpp title="cxxrt.cpp"
#include <stddef.h>
#include "board.h"
[[noreturn]] static void stop(const char* why) { put(why); _exit(2); }

extern "C" {
// Destructors of global objects never run: this firmware never leaves main.
int __aeabi_atexit(void*, void (*)(void*), void*) { return 0; }

// Arm C++ ABI: the guard is one 32-bit word and bit 0 means "initialized".
int __cxa_guard_acquire(int* guard) {
    if (*guard & 1) return 0;
    if (*guard & 0x100) stop("static init re-entered\n");
    *guard |= 0x100;                                 // our own "in progress" mark
    return 1;
}
void __cxa_guard_release(int* guard) { *guard = 1; }

[[noreturn]] void __cxa_pure_virtual() { stop("pure virtual call\n"); }
}
void operator delete(void*, size_t) noexcept { stop("delete called\n"); }
```

```text
$ ./run.sh none static.cpp cxxrt.cpp
ctor begin
ctor end
main baud=115200
exit=0

$ ./run.sh none static.cpp cxxrt.cpp -DIRQ_IN_CTOR
ctor begin
static init re-entered
exit=2

$ ./run.sh none pure.cpp cxxrt.cpp
pure virtual call
exit=2
```

HardFault로 끝나던 두 경우가 이유를 알려 주며 멈추게 됐습니다. 이 파일을 쓸 때 지킬 조건은 다음과 같습니다.

- `__aeabi_atexit`는 성공(0)을 돌려주면서 소멸자를 버립니다. `main`에서 돌아오거나 `exit()`를 부르는 프로그램, 호스트에서 도는 단위 테스트에는 넣지 않습니다.
- 힙을 쓰면 마지막 줄의 `operator delete`를 뺍니다. 그대로 두고 `nano`나 `full`에 더하면 정상적인 `delete`도 `delete called`를 찍고 멈춥니다. 힙이 없는 펌웨어에서 가상 소멸자가 요구하는 심볼을 채우려고 둔 것입니다.
- guard 함수는 잠그지 않습니다. 겹친 호출을 대부분 알아채고 멈추지만, 표시를 읽고 쓰는 사이에 태스크가 바뀌면 놓칩니다. 그래서 `static` 초기화는 인터럽트와 스케줄러를 켜기 전에 끝냅니다. 생성자가 예외를 던질 수 있으면 `__cxa_guard_abort`도 필요합니다.
- `operator new`는 일부러 뺐습니다. 필요하면 `heap.cpp`의 `NEW_STOPS`처럼 만듭니다. 정렬 요구가 큰 타입은 `std::align_val_t`를 받는 `operator new`를 따로 부르므로 그 형태도 정의합니다.
- `__cxa_throw`와 `__dynamic_cast`는 흉내 내지 않습니다. 필요하면 라이브러리를 링크합니다.

## 라이브러리 고르기 — none, nano, full

같은 기능이라도 어떤 라이브러리가 채우느냐에 따라 크기가 백 배 넘게 달라집니다. 지금까지 만든 ELF의 text(코드와 읽기 전용 데이터, 바이트)입니다. `none` 열은 앞 절의 `cxxrt.cpp`를 함께 링크한 값입니다.

| 켠 기능 | none + `cxxrt.cpp` | nano | full |
| --- | ---: | ---: | ---: |
| 기준 `base.cpp` | 358 | 360 | 360 |
| 전역 객체, 소멸자 있음 | 418 | 454 | 658 |
| 함수 안 `static` | 558 | 516 | **77,708** |
| `new` (`heap.cpp`) | 링크 실패 | 1,113 | **77,612** |
| `throw`/`catch` | 링크 실패 | 10,405 (잡지 못함) | 77,724 |
| `dynamic_cast` | 링크 실패 | 1,704 | 7,772 |

기준 프로그램은 셋이 거의 같습니다. 정적 라이브러리는 참조한 심볼이 든 조각만 링크되므로, 라이브러리를 옵션에 넣는 것만으로는 커지지 않습니다. 그런데 `full`에서는 `static` 하나가 약 76 KB를 끌고 왔습니다. 링크 맵 `out.map`의 첫 절이 이유를 보여 줍니다(관련 줄만 골라 부르는 순서로 놓고, 경로와 임시 파일 이름을 줄였습니다).

```text
Archive member included to satisfy reference by file (symbol)

libstdc++.a(guard.o)          static.o (__cxa_guard_acquire)
libstdc++.a(eh_alloc.o)       libstdc++.a(guard.o) (__cxa_allocate_exception)
libstdc++.a(eh_throw.o)       libstdc++.a(guard.o) (__cxa_throw)
libstdc++.a(eh_terminate.o)   libstdc++.a(eh_alloc.o) (std::terminate())
libstdc++.a(vterminate.o)     libstdc++.a(eh_terminate.o) (__gnu_cxx::__verbose_terminate_handler())
libstdc++.a(cp-demangle.o)    libstdc++.a(vterminate.o) (__cxa_demangle)
libc.a(libc_a-sprintf.o)      libstdc++.a(cp-demangle.o) (sprintf)
```

`guard.o`는 앞에서 본 `recursive_init_error`를 던지려고 예외 처리 코드를 부릅니다. 예외 처리 코드는 종료 메시지에 타입 이름을 예쁘게 찍으려고 이름 해석기(demangler)를, 이름 해석기는 `sprintf`를 부릅니다. `-fno-exceptions`는 내 코드에만 적용되므로 이 사슬을 끊지 못합니다. RAM에도 영향이 있습니다. 이 프로그램은 `new`를 쓰지 않는데도 `main` 전에 `malloc(1088)`이 불립니다. 예외용 비상 메모리를 미리 잡는 코드가 함께 링크됐기 때문입니다.

사슬을 끊는 방법과 결과는 다음과 같습니다. 모두 `static.cpp`를 링크한 값이고, 마지막 줄은 `full`과 `nano`가 같습니다.

| 방법 | text (바이트) | 대가 |
| --- | ---: | --- |
| `full` 그대로 | 77,708 | 없음 |
| `full` + `verbose.cpp` | 14,829 | 종료 메시지에서 예외 타입과 `what()`이 사라짐, 예외는 그대로 동작 |
| `full` + `cxxrt.cpp` | 560 | guard를 직접 관리, `delete`가 멈추고 전역 소멸자가 불리지 않음 |
| `nano` | 516 | 예외를 잡지 못함 |
| `-fno-threadsafe-statics` | 474 | 겹쳐 들어오면 생성자가 두 번 돎 |

`verbose.cpp`는 종료 메시지를 찍는 함수를 짧은 것으로 바꿉니다. libstdc++를 직접 빌드할 때 쓰는 `--disable-libstdcxx-verbose`와 같은 목적입니다. libstdc++의 내부 함수를 바꾸는 방법이므로 툴체인을 바꾸면 링크 맵으로 다시 확인합니다.

```cpp title="verbose.cpp"
#include "board.h"
namespace __gnu_cxx {
void __verbose_terminate_handler() {
    put("terminate\n");
    _exit(2);
}
}
```

고르는 순서는 이렇습니다.

1. 예외를 쓰지 않으면 **`nano`에서** 시작합니다. `__cxa_pure_virtual`과 `operator new`만 직접 정의해 실패를 눈에 보이게 만듭니다.
2. 예외가 필요하면 **`full`을** 쓰고, 크기가 문제면 `verbose.cpp`를 더합니다.
3. libc도 넣지 않는 부트로더 같은 작은 이미지면 **`none`에** `cxxrt.cpp`를 더합니다. 쓰지 않기로 한 기능이 들어오면 링크가 실패해 알려 줍니다.

`nano`는 newlib을 작게 빌드한 판입니다. `printf` 계열을 C89 범위로 줄이고 `malloc`을 메모리가 적은 시스템용(`nano-mallocr.c`)으로 바꿉니다. 부동소수점 출력은 기본으로 빠져 있어 `-u _printf_float`로 넣어야 하고, 입력은 `-u _scanf_float`입니다. 넣지 않고 `%f`를 쓰면 빈칸이 나오기 쉬운데, newlib README는 미정의 동작이 될 수 있다고 적습니다. 정수로 충분하면 넣지 않습니다. `printf`까지 넣은 크기 비교는 [Modern Recipes 3-07](/blog/embedded/modern-recipes/part3-07-c-runtime)에 있습니다.

### 다른 C 라이브러리

libc가 꼭 newlib일 필요는 없습니다. 어느 것이 기본인지는 툴체인 배포판이 정합니다.

| 라이브러리 | 언제 고르나 |
| --- | --- |
| newlib-nano | 툴체인이 `nano.specs`를 함께 줄 때. Arm GNU Toolchain이 여기에 해당합니다 |
| newlib | 예외나 C99 이후의 `printf` 형식이 필요할 때 |
| [picolibc](https://github.com/picolibc/picolibc) | RAM이 작은 시스템용. newlib과 AVR Libc의 코드를 합쳐 만들었고, Arm GNU Toolchain에는 없어 따로 설치합니다 |
| glibc, musl | 임베디드 Linux처럼 OS가 있을 때 |

newlib과 picolibc로 링크한 크기는 [Modern Recipes 3-01](/blog/embedded/modern-recipes/part3-01-cross-compiler)에서 비교했습니다. `std::vector`처럼 힙을 쓰는 표준 컨테이너 대신 고정 용량 컨테이너가 필요하면 ETL(Embedded Template Library)을 씁니다([Part 4-02](/blog/embedded/embedded-cpp/part4-02-etl-library)). [EASTL](https://github.com/electronicarts/EASTL)은 Electronic Arts가 공개한 STL 대체 구현입니다.

## libgcc — CPU에 없는 연산

`none`에서도 `-lgcc`는 남겨 뒀습니다. GCC 문서도 `-nostdlib`를 쓸 때 `-lgcc`를 함께 주라고 합니다. C++와 상관없는 산술 하나가 libgcc를 부를 수 있기 때문입니다.

```cpp title="widths.cpp"
unsigned long divide32(unsigned long a, unsigned long b) { return a / b; }
unsigned long long divide64(unsigned long long a, unsigned long long b) { return a / b; }
float multiply(float a, float b) { return a * b; }
```

```bash
for cpu in cortex-m0 cortex-m3; do
  arm-none-eabi-g++ -mcpu=$cpu -mthumb -Os -c widths.cpp -o widths.o
  arm-none-eabi-g++ -mcpu=$cpu -mthumb -nostdlib -Wl,-e,0 widths.o -lgcc -o widths.elf
  arm-none-eabi-nm -u widths.o
  arm-none-eabi-size widths.elf
  arm-none-eabi-nm -S --size-sort widths.elf
done
```

크기만 보려고 startup 없이 링크했으므로 이 ELF는 실행하지 않습니다.

| 소스의 연산 | 부르는 함수 | Cortex-M0 (바이트) | Cortex-M3 (바이트) |
| --- | --- | ---: | ---: |
| 32비트 나눗셈 | `__aeabi_uidiv` (본체 `__udivsi3`) | 266 | 없음 |
| 64비트 나눗셈 | `__aeabi_uldivmod` → `__udivmoddi4` | 408 | 754 |
| `float` 곱셈 | `__aeabi_fmul` | 676 | 360 |
| ELF text 전체 | | 1,544 | 1,200 |

함수별 크기는 본체 함수만의 값이라(64비트 나눗셈은 `__udivmoddi4`) 더해도 전체와 같지 않습니다. Cortex-M3에는 나눗셈 명령 `udiv`가 있어 32비트 나눗셈 함수가 필요 없습니다. 64비트 나눗셈과 `float` 곱셈은 두 코어 모두 함수를 부릅니다. 단정밀도 FPU가 있는 Cortex-M4F를 `-mfloat-abi=hard -mfpu=fpv4-sp-d16`으로 컴파일하면 `__aeabi_fmul`이 사라지고 `__aeabi_uldivmod`만 남습니다. 옵션만 바꾼다고 FPU가 생기지는 않으므로, FPU 없는 코어에서 이 크기를 줄이려면 정수나 고정소수점으로 계산합니다.

이름에 `si`나 `di`가 붙은 함수도 보입니다. GCC가 32비트 정수를 `si`, 64비트 정수를 `di`라고 부르기 때문입니다. `__udivmoddi4`는 부호 없는(`u`) 64비트(`di`) 나눗셈과 나머지(`divmod`)를 한 번에 구합니다.

## 부트 시퀀스 — 무엇이 언제 실행되는가

`board.cpp`는 직접 만든 startup입니다. 툴체인에도 같은 일을 하는 startup이 들어 있는데, 이것을 crt0(C runtime 0)라고 부릅니다. newlib의 Arm용 crt0(`libgloss/arm/crt0.S`)와 `init.c`·`fini.c`를 따라가면 순서는 이렇습니다.

1. 스택을 정하고 `.bss`를 0으로 지웁니다.
2. `atexit(__libc_fini_array)`로 종료 처리를 등록합니다. 이 툴체인의 crt0는 두 함수를 모두 약한 심볼로 참조합니다. `full`에서는 `exit()`가 둘을 함께 끌어오므로 등록됩니다. `nano`는 종료 처리를 줄인 판(lite exit)이라 `__libc_fini_array`가 링크되지 않아 등록되지 않습니다.
3. `__libc_init_array()`를 부릅니다. `.preinit_array`, `_init()`, `.init_array` 순서로 실행하며, 전역 객체의 생성자가 여기서 돕니다.
4. `main()`을 부릅니다.
5. `main()`이 돌아오면 `exit()`를 부릅니다. `full`에서는 등록된 함수를 역순으로 불러 전역 객체의 소멸자가 돌고, 마지막에 `__libc_fini_array()`가 `.fini_array`를 끝에서부터 부른 뒤 `_fini()`를 부릅니다. `nano`에서는 프로그램이 `atexit()`를 직접 쓰지 않으면 전역 객체의 소멸자도 불리지 않습니다.

Flash에서 부팅하는 MCU에는 `.data` 복사가 더 필요합니다. 그래서 칩 회사의 startup은 crt0 대신 자체 `Reset_Handler`에서 `.data` 복사와 `.bss` 정리를 하고 `__libc_init_array()`와 `main()`을 부릅니다. 예를 들어 [Modern Recipes 3-06](/blog/embedded/modern-recipes/part3-06-startup-code)에서 본 ST의 startup은 `__libc_init_array()`와 `main()`만 부르므로 2번과 5번이 없습니다.

순서에서 지킬 점은 하나입니다. `.data` 복사와 `.bss` 정리 전에는 전역 변수를 읽지 않습니다. 3번 전에 막히는 것은 전역 객체뿐이고, 함수 안의 지역 객체는 선언한 줄에서 생성됩니다. 따라서 생성자가 기대는 메모리와 하드웨어가 준비됐다면 startup 안에서도 지역 객체를 쓸 수 있습니다. startup을 줄 단위로 읽는 일은 [Modern Recipes 3-06](/blog/embedded/modern-recipes/part3-06-startup-code)에서, 여러 파일의 생성자가 불리는 순서는 [Part 1-06](/blog/embedded/embedded-cpp/part1-06-startup-code)에서 다룹니다.

## 보드 포트 함수 — 실패도 약속대로 알립니다

newlib은 파일 쓰기, 메모리 늘리기처럼 OS가 하던 일을 이름이 `_`로 시작하는 함수로 떼어 놓았습니다. 하나도 없으면 `_sbrk` 같은 이름으로 링크가 실패합니다. `--specs=nosys.specs`를 주면 대신 채워 주지만, 대부분 실패(`-1`, `errno`는 `ENOSYS`)만 돌려주는 임시 함수입니다. `printf`가 링크되는데 아무것도 나오지 않으면 `_write`가 이 임시 함수인지 봅니다.

`full`이나 힙을 쓰는 예제를 빌드할 때 `_kill is not implemented and will always fail` 같은 경고가 나오는 것도 이 때문입니다. 이 글의 실험은 `_write`와 `_sbrk`, `_exit`만 있으면 되므로 나머지는 그대로 뒀습니다.

| 함수 | 지킬 약속 |
| --- | --- |
| `_write`, `_read` | 실제로 옮긴 바이트 수를 돌려줍니다. UART가 켜지기 전에 불릴 수 있는지도 확인합니다 |
| `_fstat` | 성공을 돌려주려면 `st_mode` 같은 필드를 채웁니다 |
| `_lseek`, `_close` | 지원하지 않으면 `-1`과 `errno`를 돌려줍니다 |
| `_sbrk` | 늘리기 전의 주소를 돌려줍니다. 실패하면 `(void*)-1`과 `ENOMEM`입니다 |

가장 자주 틀리는 것은 `_sbrk`입니다. `nosys.specs`의 `_sbrk`는 상한을 보지 않아, 힙이 스택을 덮어도 성공을 돌려줍니다. `port.cpp`의 `_sbrk`는 스택 꼭대기에서 1 KB를 남기고 멈춥니다. 스택을 더 쓰는 펌웨어라면 이 값을 키우고, 태스크 여러 개가 `malloc`을 부르면 잠금도 필요합니다.

경계 계산은 보드 없이 PC에서 시험할 수 있습니다. 같은 비교식을 64바이트 배열에 적용한 프로그램입니다. 증가량이 음수이거나 `ptrdiff_t`의 최솟값일 때도 범위를 벗어나지 않는지 봅니다.

```cpp title="heap-window.cpp"
#include <cassert>
#include <cstddef>
#include <cstdio>
#include <limits>

alignas(std::max_align_t) static char storage[64];
static char* const heap_start = storage;
static char* const heap_limit = storage + sizeof(storage);
static char* brk_now = heap_start;
static void* const failed = reinterpret_cast<void*>(-1);

void* grow(std::ptrdiff_t n) {                       // same test as _sbrk in port.cpp
    if (n > heap_limit - brk_now || n < heap_start - brk_now) return failed;
    char* previous = brk_now;
    brk_now += n;
    return previous;
}
int main() {
    using Limits = std::numeric_limits<std::ptrdiff_t>;
    assert(grow(16) == storage);
    assert(grow(0) == storage + 16);
    assert(grow(49) == failed);                      // one byte past the limit
    assert(grow(-17) == failed);                     // below the start
    assert(grow(Limits::max()) == failed && grow(Limits::min()) == failed);
    assert(brk_now == storage + 16);                 // failures must not move it
    assert(grow(-8) == storage + 16);
    assert(grow(56) == storage + 8 && grow(1) == failed);
    std::puts("heap bounds and signed-minimum checks passed");
}
```

```bash
c++ -std=c++17 -Wall -Wextra -Werror -fsanitize=undefined heap-window.cpp -o heap-window
./heap-window
```

```text
heap bounds and signed-minimum checks passed
```

## 증상으로 찾기

| 증상 | 원인 | 확인 |
| --- | --- | --- |
| `__cxa_guard_acquire`, `__aeabi_atexit`, `operator new`가 없다는 링크 오류 | libsupc++를 링크하지 않음 | `gcc`가 아니라 `g++`로 링크했는지, `-nostdlib`가 있는지 봅니다 |
| `_sbrk`, `_write`가 없다는 링크 오류 | 보드 포트가 없음 | `port.cpp` 같은 파일이나 `nosys.specs`가 있는지 봅니다 |
| 전역 객체의 멤버가 0 | 생성자가 돌지 않음 | startup의 `__libc_init_array` 호출, 링커 스크립트의 `KEEP` |
| 가상 함수 호출 뒤 PC가 0인 HardFault | vtable의 순수 가상 함수 칸이 0 | `arm-none-eabi-nm out.elf`에 `__cxa_pure_virtual`이 없는지 |
| 첫 `uart()` 호출이 겹칠 때 멈춤 | guard가 겹친 초기화를 오류로 처리 | fault 주소를 `addr2line -f`로 풀어 `__cxa_guard_acquire`인지 |
| `catch`가 있는데 종료됨 | `nano` 라이브러리, 버려진 `.ARM.exidx` | 링크 명령의 `nano.specs`, 링커 스크립트 |
| `%f`가 빈칸으로 나옴 | `nano`의 `printf`에 부동소수점 지원이 없음 | 링크 명령에 `-u _printf_float`가 있는지 보고 실제 출력까지 확인 |
| text가 갑자기 수십 KB 증가 | 예외 처리와 이름 해석기가 링크됨 | `out.map` 첫 절에서 `vterminate.o`를 거꾸로 따라갑니다 |

금지한 기능이 들어왔는지는 빌드에서 자동으로 검사할 수 있습니다. 예를 들어 `new`와 `throw`를 금지했다면 최종 ELF에 다음 이름이 없어야 합니다. `_Znwj`와 `_Znaj`는 `operator new`와 `operator new[]`의 컴파일된 이름입니다.

```bash
if arm-none-eabi-nm out.elf | grep -E ' (_Znwj|_Znaj|__cxa_throw)$'; then
  echo "forbidden runtime symbol" && exit 1
fi
```

`full`로 링크했다면 `new`를 쓰지 않아도 guard 때문에 `__cxa_throw`가 걸립니다. 그럴 때는 최종 ELF 대신 내 오브젝트 파일에 `nm -u`를 돌립니다. `main`에서 돌아오지 않는 펌웨어라면 같은 방법으로 `__cxa_atexit`와 `__aeabi_atexit`도 찾아, 불리지 않을 소멸자를 등록하는 객체가 없는지 봅니다.

## 자주 보는 함정과 안티패턴

### 1. 베어메탈에서 `std::thread`와 `std::mutex` 사용

`Thread model: single`인 툴체인에서는 `<mutex>`를 넣어도 `std::mutex`가 없습니다.

```text
error: 'mutex' in namespace 'std' does not name a type
```

`std::thread`도 함수를 받는 생성자가 없어 컴파일되지 않습니다. 둘 다 표준이 OS 없는 환경에 요구하는 헤더 목록에도 없습니다([Part 1-01](/blog/embedded/embedded-cpp/part1-01-cpp-vs-c#6-c-표준-라이브러리-전부-사용-가능하다고-가정)). RTOS의 API를 직접 쓰거나 C++로 감싸 씁니다([C++ in RTOS](/blog/embedded/rtos/practical-internals/part4-13-cpp-in-rtos)).

### 2. `std::filesystem`이 링크되니 된다고 생각

이 툴체인의 `full`에서 `std::filesystem::exists("/log")`는 링크까지 됩니다. 그러나 text가 91,012바이트가 됐고, 실행하면 파일이 있는지 물어볼 OS가 없어 `filesystem_error`로 끝났습니다. FatFs나 LittleFS 같은 파일 시스템 라이브러리를 C++로 감싸 씁니다.

### 3. 전역 객체의 소멸자에 안전 정지를 맡김

펌웨어는 보통 `main`에서 돌아오지 않고, 리셋이나 전원 차단은 소멸자를 부르지 않습니다. 모터를 멈추는 코드는 fault 핸들러나 정지 절차에 둡니다. 함수나 블록이 끝날 때 도는 지역 객체의 소멸자는 이와 상관없이 정상으로 돕니다([Part 2-01](/blog/embedded/embedded-cpp/part2-01-raii-basics)).

## 정리

- 컴파일러가 남긴 참조는 startup, libsupc++, libgcc, libc, 보드 포트가 나눠 채웁니다. 빠지면 대부분 링크 오류로 드러납니다.
- 링크가 되고도 실패하는 것은 따로 기억합니다. `.init_array`를 돌지 않으면 전역 객체가 조용히 0이 되고, `__cxa_pure_virtual`이 없으면 PC가 0인 HardFault가 나며, `nano`에서는 `catch`가 예외를 잡지 못합니다.
- `Thread model: single`의 guard는 기다려 주지 않습니다. 함수 안 `static`은 인터럽트와 스케줄러를 켜기 전에 한 번 부릅니다.
- `operator new`는 null을 돌려주면 안 됩니다. 실패하면 멈추게 만듭니다.
- 예외를 쓰지 않으면 `nano`, 쓰면 `full`에서 시작하고, 커졌을 때는 링크 맵으로 사슬을 따라갑니다.

이 글의 크기는 모두 Cortex-M4용으로 `-Os`에서 링크한 값이고, 실행 결과는 QEMU에서 나왔습니다. 툴체인 버전이 다르면 크기와 라이브러리 구성이 달라지므로 같은 명령으로 다시 재야 합니다.

## 참고 자료

- [Itanium C++ ABI](https://itanium-cxx-abi.github.io/cxx-abi/abi.html) — §3.2.6 순수 가상 함수, §3.3.3 guard, §3.3.6 `__cxa_atexit`와 `__dso_handle`
- [C++ ABI for the Arm Architecture](https://github.com/ARM-software/abi-aa/blob/main/cppabi32/cppabi32.rst) — 32비트 guard와 `__aeabi_atexit`
- [ELF gABI: Symbol Table](https://www.sco.com/developers/gabi/latest/ch4.symtab.html) — 약한 심볼과 아카이브
- GCC 14.2.0 libsupc++: [`guard.cc`](https://github.com/gcc-mirror/gcc/blob/releases/gcc-14.2.0/libstdc%2B%2B-v3/libsupc%2B%2B/guard.cc), [`pure.cc`](https://github.com/gcc-mirror/gcc/blob/releases/gcc-14.2.0/libstdc%2B%2B-v3/libsupc%2B%2B/pure.cc), [`new_op.cc`](https://github.com/gcc-mirror/gcc/blob/releases/gcc-14.2.0/libstdc%2B%2B-v3/libsupc%2B%2B/new_op.cc), [`new_opnt.cc`](https://github.com/gcc-mirror/gcc/blob/releases/gcc-14.2.0/libstdc%2B%2B-v3/libsupc%2B%2B/new_opnt.cc), [`vterminate.cc`](https://github.com/gcc-mirror/gcc/blob/releases/gcc-14.2.0/libstdc%2B%2B-v3/libsupc%2B%2B/vterminate.cc)
- GCC 14.2 문서: [Link Options](https://gcc.gnu.org/onlinedocs/gcc-14.2.0/gcc/Link-Options.html)의 `-nostdlib`, [C++ Dialect Options](https://gcc.gnu.org/onlinedocs/gcc-14.2.0/gcc/C_002b_002b-Dialect-Options.html)의 `-fcheck-new`
- [libstdc++ 매뉴얼: Configure](https://gcc.gnu.org/onlinedocs/libstdc++/manual/configure.html) — `--disable-libstdcxx-verbose`
- C++ 표준 초안: [할당 함수](https://eel.is/c++draft/basic.stc.dynamic.allocation), [블록 범위 static 초기화](https://eel.is/c++draft/stmt.dcl), [추상 클래스](https://eel.is/c++draft/class.abstract)
- newlib 4.4.0: [`crt0.S`](https://github.com/mirror/newlib-cygwin/blob/newlib-4.4.0/libgloss/arm/crt0.S), [`init.c`](https://github.com/mirror/newlib-cygwin/blob/newlib-4.4.0/newlib/libc/misc/init.c), [`__atexit.c`](https://github.com/mirror/newlib-cygwin/blob/newlib-4.4.0/newlib/libc/stdlib/__atexit.c)(lite exit), [`README`의 nano 옵션](https://github.com/mirror/newlib-cygwin/blob/newlib-4.4.0/newlib/README), [포트 함수 목록](https://sourceware.org/newlib/libc.html#Syscalls)

## 관련 항목

- [Part 1-02: 컴파일러 플래그](/blog/embedded/embedded-cpp/part1-02-compiler-flags) — guard와 소멸자 등록 옵션이 만드는 기계어
- [Part 1-06: 스타트업 코드](/blog/embedded/embedded-cpp/part1-06-startup-code) — `.init_array`가 불리는 순서와 파일 사이의 초기화 순서
- [Part 1-07: 링커 스크립트와 C++](/blog/embedded/embedded-cpp/part1-07-linker-scripts) — 이 글에서 쓴 `memory.ld`의 해설
- [Modern Recipes 3-07: C 런타임](/blog/embedded/modern-recipes/part3-07-c-runtime) — crt0의 링크 순서와 `printf` 크기 비교

## 다음 글

[Part 1-04: 코드 크기 분석](/blog/embedded/embedded-cpp/part1-04-code-size-analysis) — 이 글에서 76 KB의 원인을 찾을 때 쓴 `size`, `nm`, 링크 맵을 본격적으로 다룹니다. `objdump`와 `bloaty`로 함수 단위까지 내려갑니다.
