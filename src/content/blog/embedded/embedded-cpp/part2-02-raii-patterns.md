---
title: "임베디드 RAII 실전 패턴 — Lock·Pin·DMA·Power 관리"
slug: "embedded/embedded-cpp/part2-02-raii-patterns"
date: 2026-04-29T09:10:00
description: "실패해도 자원이 모두 풀리는데 꺼진 센서의 핀을 건드리고 DMA가 쓰는 버퍼를 돌려주는 함수를, 실패 지점을 바꿔 가며 QEMU로 추적하고 정리 순서·잠금·버퍼·DMA를 하나씩 고칩니다."
series: "Embedded C++ for Real Systems"
seriesOrder: 10
tags: [cpp, embedded, raii, scoped-lock, unique-ptr, finally, lock-guard]
type: tech
topics: ["embedded"]
---

## 한 줄 요약

> **소멸자는 만든 순서의 반대로 정리할 뿐, 무엇이 무엇에 기대는지는 모릅니다.** 그래서 기댈 것을 먼저 만들고, DMA처럼 함수가 끝나도 계속 도는 일은 소멸자가 직접 멈추게 해야 합니다.

## 어떤 문제를 푸는가

센서를 한 번 읽는 함수가 있습니다. SPI 버스를 잠그고, 센서의 칩 선택(CS, Chip Select) 핀을 내리고, 전원을 켜고, 버퍼를 하나 얻어 DMA(Direct Memory Access)로 네 바이트를 받습니다. DMA는 시작할 때 주소를 받아 두고, CPU가 다른 코드를 실행하는 동안 그 주소에 직접 쓰는 하드웨어입니다. 중간에 실패할 곳이 여럿이라 자원마다 클래스를 하나씩 만들어 소멸자가 정리하게 했습니다. `return`이 몇 개든 정리 코드는 한 번만 적으면 됩니다.

```cpp title="first.cpp"
#include "bench.h"

struct BusLock    { BusLock() { bus_lock(); }   ~BusLock() { bus_unlock(); } };
struct ChipSelect { ChipSelect() { cs_low(); }  ~ChipSelect() { cs_high(); } };
struct Power {
    const bool ok = power_on();
    ~Power() { if (ok) power_off(); }
};
struct Buffer {
    char* const data = buffer_take();
    ~Buffer() { if (data) buffer_give(data); }
};

bool sample() {
    BusLock bus;
    ChipSelect cs;
    Power power;                                     // added later to save energy
    if (!power.ok) return false;
    Buffer buffer;
    if (!buffer.data) return false;
    dma_start(buffer.data);
    if (!dma_wait(10)) return false;
    return checksum_ok(buffer.data);
}
int main() {
    try_every_failure(sample);
    return 0;
}
```

`power.ok`는 전원이 켜졌는지, `buffer.data`는 버퍼를 얻었는지를 나타냅니다. 실패할 자리를 하나씩 바꿔 가며 돌렸습니다. `+`는 잡은 것, `-`는 놓은 것입니다.

```text
none    : +bus +cs +power +buf +dma -buf -power -cs(SENSOR IS OFF) -bus
power   : +bus +cs -cs(SENSOR IS OFF) -bus
buffer  : +bus +cs +power -power -cs(SENSOR IS OFF) -bus
timeout : +bus +cs +power +buf +dma -buf(DMA STILL WRITING) -power -cs(SENSOR IS OFF) -bus
  next user wrote "boot ok" and reads "bo34 ok"
checksum: +bus +cs +power +buf +dma -buf -power -cs(SENSOR IS OFF) -bus
exit=0
```

버스, 전원, 칩 선택, 버퍼는 어느 줄에서나 빠짐없이 풀렸습니다. 그런데 두 가지가 이상합니다.

- **전원을 끈 뒤에 칩 선택 핀을 올립니다.** 센서에 따라서는 고장 나는 순서입니다. Bosch BME280의 데이터시트는 인터페이스 전원 VDDIO가 꺼진 동안 CSB 같은 핀을 high로 두는 것을 금지합니다. 핀에서 보호 다이오드로 전류가 흘러 센서가 영구히 손상될 수 있기 때문입니다.
- **시간 초과로 돌아갈 때 DMA가 아직 쓰는 버퍼를 돌려줍니다.** 다음 사용자가 적은 `boot ok`에 센서 데이터 `34`가 섞였습니다. 이 실험에서는 다음 사용자가 같은 버퍼를 곧바로 받아 쓰게 했습니다. DMA가 먼저 끝나면 데이터는 멀쩡해 보이므로, 실물에서는 가끔만 깨집니다.

이 글의 질문은 이것입니다. **모두 풀리는데 왜 순서가 틀리고, 왜 풀린 뒤에도 쓰이나.** 이 함수를 고쳐 가면서 필요한 도구를 하나씩 꺼냅니다. 먼저 정리 순서를 바로잡고, 잠금과 버퍼와 DMA를 차례로 고칩니다. 그다음 손으로 정리한 코드와 크기를 비교하고, 소멸자가 아예 돌지 않는 경우를 봅니다. 소멸자가 자원을 정리한다는 것까지는 [Part 2-01](/blog/embedded/embedded-cpp/part2-01-raii-basics)에서 다뤘습니다. 도구를 고르는 기준만 필요하면 [표](#무엇을-고를까)로, 이미 있는 코드를 점검하려면 [확인 순서](#내-코드에서-찾는-순서)로 건너가도 됩니다.

## 실험 준비

준비물은 [Part 1-03의 실험 준비](/blog/embedded/embedded-cpp/part1-03-runtime-requirements#실험-준비)와 같습니다. Arm GNU Toolchain 14.2.Rel1(GCC 14.2.1)을 `PATH` 앞에 두고 QEMU 11.2.0의 Cortex-M4 보드 모델에서 실행합니다. 그 글의 `board.h`, `board.cpp`, `port.cpp`, `run.sh`와 [Part 1-07](/blog/embedded/embedded-cpp/part1-07-linker-scripts#링커-스크립트-예시--sram과-ccm을-분리하기)의 `memory.ld`를 새 폴더에 복사하고, 이 글의 파일도 같은 곳에 둡니다. 스크립트에는 `chmod +x *.sh`를 한 번 실행합니다.

QEMU의 이 보드에는 센서도 DMA도 없습니다. 그래서 `bench.h`가 하드웨어를 흉내 냅니다. 부를 때마다 이름을 찍고, 전원이 꺼진 채 칩 선택을 올리거나 DMA가 쓰는 중인 버퍼를 돌려받으면 괄호 안에 적습니다. 시간은 `tick()`을 부를 때만 흐르고, 한 번에 DMA가 한 바이트를 씁니다. 소멸자가 불리는 순서는 Cortex-M4용으로 컴파일한 진짜 결과이고, 센서와 DMA의 동작은 이 파일이 정한 규칙입니다.

```cpp title="bench.h"
#pragma once
#include <string.h>
#include "board.h"

// A software stand-in for the board. It prints each step and checks two rules.
enum class Fail : uint32_t { None, Power, Buffer, Timeout, Checksum };
inline Fail fail_at = Fail::None;

inline bool powered = false;
inline void bus_lock() { put(" +bus"); }
inline void bus_unlock() { put(" -bus"); }
inline bool power_on() {
    if (fail_at == Fail::Power) return false;
    put(" +power");
    return powered = true;
}
inline void power_off() { put(" -power"); powered = false; }  // pins low first
inline void cs_low() { put(" +cs"); }
inline void cs_high() { put(powered ? " -cs" : " -cs(SENSOR IS OFF)"); }   // rule 1

inline char* dma_to = nullptr;                       // next byte the DMA will write
inline uint32_t dma_left = 0;
inline void dma_start(char* to) { put(" +dma"); dma_to = to; dma_left = 4; }
inline void dma_stop() { put(dma_left ? " -dma(cut)" : " -dma"); dma_left = 0; }
inline void tick() {                                 // time passes: one byte arrives
    if (dma_left) { *dma_to++ = char('5' - dma_left); --dma_left; }
}
inline bool dma_wait(uint32_t limit) {
    if (fail_at == Fail::Timeout) limit = 2;
    while (dma_left && limit--) tick();
    return dma_left == 0;
}
inline bool checksum_ok(const char* data) { return fail_at != Fail::Checksum && data[3] == '4'; }

inline char slots[2][8];                             // two buffers, no heap
inline bool taken[2];
inline char* buffer_take() {
    for (int i = 0; i < 2; ++i)
        if (fail_at != Fail::Buffer && !taken[i]) { taken[i] = true; put(" +buf"); return slots[i]; }
    return nullptr;
}
inline void buffer_give(char* p) {
    const int i = p == slots[1];
    put(!taken[i] ? " -buf(TWICE)" : dma_left ? " -buf(DMA STILL WRITING)" : " -buf");   // rule 2
    taken[i] = false;
}

template <typename F> void try_every_failure(F sample) {
    const char* const names[] = {"none    ", "power   ", "buffer  ", "timeout ", "checksum"};
    for (uint32_t i = 0; i < 5; ++i) {
        fail_at = Fail(i);
        put(names[i]); put(":");
        sample();
        put("\n");
        if (dma_left) {                              // the freed buffer already has a new user
            strcpy(slots[0], "boot ok");
            tick(); tick();
            put("  next user wrote \"boot ok\" and reads \""); put(slots[0]); put("\"\n");
        }
    }
}
```

`power_off()`가 실물이라면 센서로 가는 핀을 모두 낮춘 다음 전원을 끊습니다. 칩 선택은 쉬는 동안 high이므로, 낮추지 않으면 순서가 맞아도 데이터시트가 금지한 상태로 남습니다. 이 금지는 SCK와 SDI에도 걸리고, 함수가 끝난 뒤에도 이어집니다. 같은 버스에 다른 장치가 있으면 그 장치와 통신하는 동안 두 선이 high로 올라갑니다. 그러므로 이 글처럼 VDDIO까지 끄는 방법은 **센서가 버스를 혼자 쓸 때만** 맞습니다. 버스를 나눠 쓴다면 VDDIO는 켜 두고 VDD만 끕니다. 데이터시트는 그 상태에서 인터페이스 핀이 high-Z(전기적으로 떨어진 상태)라 버스를 그대로 쓸 수 있다고 적습니다.

`./run.sh nano first.cpp`를 실행하면 앞의 출력이 나옵니다. 아래 출력에서도 크기 두 줄과 링커 경고는 생략합니다.

## 정리는 만든 순서의 반대로 일어납니다

C++ 표준은 블록을 벗어날 때 그 안에서 만들어진 지역 객체를 **만든 순서의 반대로** 소멸시킨다고 정합니다. `return`이든 `break`든 같습니다. 이 규칙은 대개 편리합니다. 나중에 만든 것이 먼저 만든 것에 기대는 경우가 많고, 기대는 쪽이 먼저 사라져야 안전하기 때문입니다.

`first.cpp`에서는 이 관계가 뒤집혔습니다. 전류를 아끼려고 나중에 넣은 `Power`를 `ChipSelect` 아래에 적었습니다. 그래서 전원이 먼저 꺼지고 칩 선택이 나중에 올라갔습니다. 컴파일러가 보기에는 서로 상관없는 두 객체라 경고도 없습니다.

![first.cpp와 order.cpp에서 버스 잠금, 칩 선택, 전원을 잡고 있는 구간. first.cpp는 전원 구간이 칩 선택 구간 안에 있어 전원이 꺼진 뒤 CS를 올린다. order.cpp는 칩 선택 구간이 전원 구간 안에 있어 전원이 있을 때 CS를 올린다](/images/blog/embedded-cpp/diagrams/part2-02-cleanup-order.svg)

막대는 자원을 잡고 있는 동안입니다. 칩 선택은 전원이 있어야 쓸 수 있으므로, 칩 선택의 막대가 전원의 막대 **안에** 들어 있어야 합니다. 위 그림은 칩 선택이 전원 밖으로 삐져나왔고, 아래 그림은 안에 들어 있습니다.

### 필요한 것을 생성자 인자로 받습니다

두 줄의 순서만 바꿔도 고쳐집니다. 하지만 석 달 뒤에 누군가 다시 바꿔도 컴파일러는 조용합니다. 칩 선택의 생성자가 `Power`를 받게 하면 규칙이 타입에 남습니다.

```cpp title="order.cpp"
#include "bench.h"

struct BusLock    { BusLock() { bus_lock(); }   ~BusLock() { bus_unlock(); } };
struct Power {
    const bool ok = power_on();
    ~Power() { if (ok) power_off(); }
};
struct ChipSelect {                                  // cannot be made before a Power
    explicit ChipSelect(const Power&) { cs_low(); }
    ~ChipSelect() { cs_high(); }
};
struct Buffer {
    char* const data = buffer_take();
    ~Buffer() { if (data) buffer_give(data); }
};

bool sample() {
    BusLock bus;
    Power power;
    if (!power.ok) return false;
    ChipSelect cs(power);
    Buffer buffer;
    if (!buffer.data) return false;
    dma_start(buffer.data);
    if (!dma_wait(10)) return false;
    return checksum_ok(buffer.data);
}
int main() {
    try_every_failure(sample);
    return 0;
}
```

```text
$ ./run.sh nano order.cpp
none    : +bus +power +cs +buf +dma -buf -cs -power -bus
power   : +bus -bus
buffer  : +bus +power +cs -cs -power -bus
timeout : +bus +power +cs +buf +dma -buf(DMA STILL WRITING) -cs -power -bus
  next user wrote "boot ok" and reads "bo34 ok"
checksum: +bus +power +cs +buf +dma -buf -cs -power -bus
exit=0
```

`SENSOR IS OFF`가 모두 사라졌습니다. 인자는 쓰지 않으므로 이름도 없습니다. 하는 일은 하나입니다. `ChipSelect`를 `Power`보다 위에 적으면 아직 없는 이름을 쓰게 되어 `'power' was not declared in this scope`로 컴파일이 멈춥니다. DMA 문제는 그대로 남았습니다. 버퍼를 맡길 도구를 정한 다음 고칩니다.

### 클래스 멤버는 선언한 순서가 정합니다

같은 자원을 클래스 멤버로 묶으면 방금 만든 방어가 통하지 않습니다. 멤버는 생성자의 초기화 목록이 아니라 **클래스에 선언한 순서**로 만들어지고 그 반대로 사라집니다. 클래스 안에서는 아래에 선언한 멤버의 이름도 쓸 수 있어 컴파일까지 됩니다.

```cpp title="member.cpp"
struct Power { Power(); ~Power(); };
struct ChipSelect { explicit ChipSelect(const Power&); ~ChipSelect(); };

struct Session {
    ChipSelect cs;                                   // Bad: destroyed after power
    Power power;
    Session() : power(), cs(power) {}
};
Session session;
```

```text
$ arm-none-eabi-g++ -std=c++17 -Wall -c member.cpp 2>&1 | grep warning
member.cpp:6:11: warning: 'Session::power' will be initialized after [-Wreorder]
member.cpp:5:16: warning:   'ChipSelect Session::cs' [-Wreorder]
member.cpp:7:5: warning:   when initialized here [-Wreorder]
```

초기화 목록에는 `power`가 먼저지만 실제로는 `cs`가 먼저 만들어집니다. `-Wall`에 든 `-Wreorder`가 이 어긋남을 알려 주므로 `-Werror=reorder`로 오류로 올립니다. 이 경고는 두 순서가 다를 때만 나옵니다. 초기화 목록까지 `cs(power), power()`로 맞춰 적으면 `-Wreorder`는 조용합니다. 멤버는 기댈 것을 위에 적습니다.

### 전원을 혼자 쓰지 않는다면

`Power`는 이 함수만 전원을 켜고 끈다고 가정합니다. 같은 전원에 다른 센서가 붙어 있거나 다른 코드가 이미 켜 두었다면, 소멸자가 남이 쓰는 전원을 끕니다. 그럴 때는 켜기 전 상태를 저장했다가 되돌리거나, 쓰는 사람 수를 세어 마지막 사람만 끕니다. 저장하고 되돌리는 방법은 바로 다음 절의 인터럽트에서 봅니다.

## 잠금이 생각보다 일찍 풀리는 경우

버스 잠금은 순서로는 문제가 없었습니다. 하지만 잠금에서도 도입의 둘째 질문, 풀린 뒤에도 쓰이는 일이 생깁니다. 잠금이 **너무 일찍** 풀려, 뒤에 오는 코드가 이미 풀린 버스를 쓰는 경우입니다. DMA보다 간단하므로 먼저 봅니다.

### 이름 없는 잠금

네 줄은 모두 "버스를 잠그고 전송한다"고 읽힙니다. `-DMARK`는 생성자에 `[[nodiscard]]`를 붙입니다.

```cpp title="temp.cpp"
#include "bench.h"
#ifdef MARK
#define NODISCARD [[nodiscard]]
#else
#define NODISCARD
#endif
struct BusLock {
    NODISCARD BusLock() { bus_lock(); }
    ~BusLock() { bus_unlock(); }
};
void transfer() { put(" transfer"); }

int main() {
    put("named:  "); { BusLock bus; transfer(); }
    put("\nunnamed:"); { BusLock(); transfer(); }
    put("\nbraces: "); { BusLock{}; transfer(); }
    put("\nparens: "); { BusLock bus(); transfer(); }
    put("\n");
    return 0;
}
```

```text
$ ./run.sh nano temp.cpp
named:   +bus transfer -bus
unnamed: +bus -bus transfer
braces:  +bus -bus transfer
parens:  transfer
exit=0
```

잠근 채로 전송한 것은 첫 줄뿐입니다. `BusLock()`과 `BusLock{}`은 이름이 없는 임시 객체라서 그 문장이 끝날 때, 곧 세미콜론에서 사라집니다. 전송은 이미 풀린 버스에서 합니다. 넷째 줄의 `BusLock bus();`는 객체가 아니라 `BusLock`을 반환하는 **함수의 선언**입니다. 그래서 잠그지도 않았습니다. GCC는 이 줄에 `-Wvexing-parse` 경고를 기본으로 냅니다.

이름 없는 두 줄은 `-Wall`에서도 조용합니다. `[[nodiscard]]`는 결과를 버리면 경고하라는 표시이고, 생성자에 붙이면 만들자마자 버린 객체를 잡습니다.

```text
$ ./run.sh nano temp.cpp -DMARK -Werror=unused-result 2>&1 | grep error:
temp.cpp:15:34: error: ignoring return value of 'BusLock::BusLock()', declared with attribute 'nodiscard' [-Werror=unused-result]
temp.cpp:16:34: error: ignoring return value of 'BusLock::BusLock()', declared with attribute 'nodiscard' [-Werror=unused-result]
```

이렇게 생성자에서 잡고 소멸자에서 놓는 객체를 이 글에서는 guard라고 부릅니다. 앞으로 만드는 guard의 생성자에는 모두 붙입니다. 생성자에 붙인 표시는 그 자리에서 만든 객체만 잡습니다. guard를 반환하는 함수가 있다면 그 함수에도 붙입니다. Clang 23.1.8은 같은 실수를 `-Wunused-value`로 경고하므로 `-Werror=unused-value`를 줍니다. 이름은 있는데 블록이 너무 짧아 정작 지켜야 할 줄이 밖에 있는 경우는 컴파일러가 모릅니다([Part 2-01의 함정 6](/blog/embedded/embedded-cpp/part2-01-raii-basics#6-raii-객체의-scope가-너무-작음)).

### 인터럽트를 다시 켜 버리는 잠금

읽은 온도와 습도를 인터럽트 핸들러와 나눠 쓴다면, 두 값을 쓰는 동안 인터럽트를 막아야 합니다. 이런 구간을 임계 구역(critical section)이라고 합니다. Cortex-M에서는 `PRIMASK` 레지스터를 1로 만들어(`cpsid i`) 막습니다. 문제는 소멸자가 무엇을 하느냐입니다. 아래에서 `IrqOff`는 [Part 2-01의 `InterruptGuard`](/blog/embedded/embedded-cpp/part2-01-raii-basics#raii-패턴-3--critical-section-interrupt-disable)와 같은 일을 하고, `-DALWAYS_ON`은 무조건 다시 켜는 판입니다. 두 값 사이에서 부르는 `count_sample()`도 스스로를 보호합니다.

```cpp title="nested.cpp"
#include "board.h"
#define SCB_ICSR (*reinterpret_cast<volatile uint32_t*>(0xE000ED04u))

struct IrqOff {
#ifdef ALWAYS_ON                                     // Bad: forgets who turned them off
    IrqOff() { __asm__ volatile("cpsid i" ::: "memory"); }
    ~IrqOff() { __asm__ volatile("cpsie i" ::: "memory"); }
#else                                                // Good: puts back what it found
    uint32_t before;
    IrqOff() {
        __asm__ volatile("mrs %0, primask" : "=r"(before));
        __asm__ volatile("cpsid i" ::: "memory");
    }
    ~IrqOff() { __asm__ volatile("msr primask, %0" :: "r"(before) : "memory"); }
#endif
    IrqOff(const IrqOff&) = delete;
};

volatile uint32_t temperature, humidity;             // the interrupt wants both or neither
extern "C" void PendSV_Handler() {
    put_num("  isr sees temperature=", temperature);
    put_num("           humidity=", humidity);
}
void count_sample() { IrqOff guard; }                // a small helper, also protected

int main() {
    {
        IrqOff guard;
        SCB_ICSR = 1u << 28;                         // an interrupt request arrives now
        temperature = 21;
        count_sample();
        __asm__ volatile("isb");
        humidity = 40;
        put("both written\n");
    }
    __asm__ volatile("isb");
    return 0;
}
```

```text
$ ./run.sh nano nested.cpp -DALWAYS_ON
  isr sees temperature=21
           humidity=0
both written
exit=0

$ ./run.sh nano nested.cpp
both written
  isr sees temperature=21
           humidity=40
exit=0
```

첫 실행에서 핸들러가 새 온도와 옛 습도를 함께 봤습니다. 안쪽 `guard`의 소멸자가 인터럽트를 켜는 바람에 바깥 구역이 절반만 지켜진 것입니다. 두 번째는 들어올 때의 `PRIMASK`를 저장했다가 그대로 돌려놓습니다. 안쪽 구역은 "이미 막혀 있었다"를 되돌리므로 인터럽트가 켜지지 않고, 바깥 구역이 끝날 때 켜집니다. CMSIS를 쓰는 프로젝트라면 `__get_PRIMASK()`, `__disable_irq()`, `__set_PRIMASK()`가 같은 명령입니다. `isb`는 켜진 인터럽트를 다음 줄로 가기 전에 받게 하려고 실험에만 넣었습니다. QEMU에서는 빼도 출력이 같습니다.

`"memory"`는 컴파일러에게 이 명령을 넘어 메모리 접근을 옮기지 말라고 알립니다. 이것을 빼고 `volatile`이 아닌 전역 변수 둘을 읽는 함수를 `-O2`로 컴파일하니, 읽는 명령이 인터럽트를 다시 켠 **뒤로** 나갔습니다. 위 CMSIS 함수 가운데 `__disable_irq()`와 `__set_PRIMASK()`에도 같은 표시가 있습니다.

`PRIMASK`는 이 코어에서 우선순위를 바꿀 수 있는 예외만 막습니다. NMI와 HardFault, 다른 코어, **DMA는 막지 못합니다.** FreeRTOS 태스크에서는 이 클래스 대신 `taskENTER_CRITICAL()`을 씁니다. Cortex-M4 포트에서 그 함수는 `PRIMASK`가 아니라 `BASEPRI`를 쓰고 중첩 횟수도 따로 세므로, 한 구역 안에서 둘을 섞지 않습니다([임계 구역 구현 비교](/blog/embedded/rtos/practical-internals/part3-01-critical-section#직접-바꾼-basepri는-잃어버립니다)).

### `std::mutex`가 없는 툴체인에서 RTOS 잠금 쓰기

태스크끼리 나누는 버스라면 인터럽트를 막는 대신 mutex를 씁니다. mutex는 한 번에 한 태스크만 쥘 수 있는 잠금입니다. 누가 쥐고 있으면 기다리는 태스크만 잠들고, 인터럽트와 다른 태스크는 계속 돕니다. PC의 C++이라면 `std::mutex`와 `std::lock_guard`를 떠올리겠지만, 이 툴체인은 스레드를 모르는 상태(`Thread model: single`)로 빌드됐습니다. 무엇이 남아 있는지 하나씩 컴파일해 봤습니다.

| 도구 | PC에서의 쓰임 | 이 툴체인 | 크기 (Cortex-M4) |
| --- | --- | --- | ---: |
| `std::mutex` | 잠금 그 자체 | **없음** | |
| `std::condition_variable` | 조건이 참이 될 때까지 기다리기 | **없음** | |
| `std::scoped_lock` | 잠금 여러 개를 교착 없이 잡기 | **없음** | |
| `std::lock_guard` | 잠금 하나를 블록 끝까지 | 있음 | 4바이트 |
| `std::unique_lock` | 시간 제한, 중간에 풀기, 다른 함수로 넘기기 | 있음 | 8바이트 |
| `std::lock()` | 잠금 여러 개를 교착 없이 잡기 | 있음, 아래 참고 | |

잠글 대상만 없고 **잠그는 도구는 남아 있습니다.** `lock_guard`는 `lock()`과 `unlock()`이 있는 타입이면 무엇이든 받습니다. 그러니 RTOS의 mutex에 그 두 이름만 붙여 주면 됩니다. FreeRTOS V11.2.0의 mutex를 감쌌습니다.

```cpp title="rtos_mutex.h"
#pragma once
#include <chrono>
#include <mutex>
#include "FreeRTOS.h"
#include "semphr.h"

class RtosMutex {                                    // tasks only, never from an interrupt
public:
    RtosMutex() : handle_(xSemaphoreCreateMutexStatic(&storage_)) {}
    RtosMutex(const RtosMutex&) = delete;
    RtosMutex& operator=(const RtosMutex&) = delete;

    void lock() { while (!take(portMAX_DELAY)) {} }  // must not return without the lock
    bool try_lock() { return take(0); }
    bool try_lock_for(std::chrono::milliseconds t) { // a negative time must not wrap around
        return take(t.count() > 0 ? pdMS_TO_TICKS(t.count()) : 0);
    }
    void unlock() { xSemaphoreGive(handle_); }
private:
    bool take(TickType_t ticks) { return xSemaphoreTake(handle_, ticks) == pdTRUE; }
    StaticSemaphore_t storage_;
    SemaphoreHandle_t handle_;
};
```

메모리는 객체 안의 `storage_`를 쓰므로 힙이 필요 없습니다. 쓰는 쪽은 두 가지입니다.

```cpp
std::lock_guard<RtosMutex> lock(bus);                 // waits as long as it takes

using namespace std::chrono_literals;                 // for 20ms
std::unique_lock<RtosMutex> lock(bus, 20ms);          // gives up after 20 ms
if (!lock) return false;                              // not ours: nothing to unlock
```

둘째 형태는 얻었는지를 객체가 기억합니다. 얻지 못했으면 소멸자도 풀지 않습니다. `unique_lock`이 4바이트 더 큰 까닭이 이 기억입니다. GCC 14.2의 두 클래스는 생성자에 `[[nodiscard]]`가 이미 붙어 있어, `std::lock_guard<RtosMutex>{bus};`처럼 이름을 빼면 경고가 나옵니다.

지킬 약속이 세 가지 있습니다.

- **`lock()`은 잠근 뒤에만 돌아옵니다.** `lock_guard`는 성공 여부를 묻지 않고 소멸자에서 풉니다. FreeRTOS의 `portMAX_DELAY`는 `INCLUDE_vTaskSuspend`가 1일 때만 무한 대기이고, 0이면 긴 유한 시간입니다. 그래서 `lock()`이 성공할 때까지 되풀이합니다.
- **인터럽트 핸들러에서는 쓰지 않습니다.** `semphr.h`가 mutex를 ISR(Interrupt Service Routine, 인터럽트 핸들러)에서 쓸 수 없다고 적습니다.
- **mutex는 그것을 잡는 객체보다 오래 살아야 합니다.** 위 클래스는 지우는 코드가 없으므로 전역이나 `static`으로 둡니다.

전역으로 두면 생성자가 `main()`보다 먼저 돌면서 FreeRTOS의 임계 구역을 지납니다. 스케줄러가 시작되기 전에는 그 임계 구역이 `BASEPRI`를 되돌리지 않습니다. 뒤에 나올 `rtos.cpp`도 `main()`에 들어왔을 때 `BASEPRI`가 이미 0x50이어서, 우선순위 값이 0x50 이상인 인터럽트는 막혀 있습니다. 스케줄러를 켜기 전에 인터럽트나 SysTick 지연이 필요하면 그 초기화를 먼저 하고, mutex는 그 뒤에 처음 실행되는 함수 안의 `static`으로 만듭니다.

`std::condition_variable`이 하던 일, 곧 "조건이 참이 될 때까지 잠금을 풀고 자기"는 RTOS의 semaphore나 태스크 알림으로 합니다([Modern Recipes 6-04](/blog/embedded/modern-recipes/part6-04-semaphore-usage#task-notification--받는-태스크가-하나일-때)).

### 잠금 두 개를 함께 잡을 때

센서 버스와 로그용 플래시를 함께 잠근다고 합시다. 한 태스크는 버스를 쥔 채 플래시를 기다리고 다른 태스크는 플래시를 쥔 채 버스를 기다리면, 둘 다 영원히 멈춥니다. 이것이 교착(deadlock)입니다. 펌웨어에서는 모든 코드가 **같은 순서로** 잠그는 규칙이 가장 간단합니다. `bus` 다음에 `flash`라고 정하고 `lock_guard`를 그 순서로 두 줄 적습니다.

순서를 정할 수 없을 때는 PC의 `std::scoped_lock` 대신 `std::lock()`을 씁니다. 하나를 기다려서 잡고 나머지는 시도만 해 보다가, 실패하면 모두 풀고 다시 시작하는 함수입니다.

```cpp
std::lock(bus, flash);                                // no deadlock whatever the order
std::lock_guard<RtosMutex> first(bus, std::adopt_lock);
std::lock_guard<RtosMutex> second(flash, std::adopt_lock);
```

`std::adopt_lock`은 "이미 잠갔으니 풀기만 맡으라"는 표시입니다. 대신 재시도 횟수에 상한이 없고, 실패하면 말없이 멈추는 라이브러리 함수 `std::__throw_system_error()`가 함께 링크됩니다([Part 3-05](/blog/embedded/embedded-cpp/part3-05-no-exception-design#예외를-끄면-실패는-어디로-가나)). 어느 쪽이든 같은 mutex를 두 번 잡으면 안 됩니다. 쥔 채 `lock()`을 다시 부르면 자기를 기다리고, `std::lock()`에 두 번 넘기면 잡았다 풀기를 끝없이 되풀이합니다.

## 버퍼는 `unique_ptr`에 맡깁니다

`first.cpp`의 `Buffer`는 복사를 막지 않았습니다. `Buffer copy = buffer;` 한 줄이면 같은 버퍼를 두 번 돌려줍니다. 막는 코드를 매번 적는 대신 표준의 `std::unique_ptr`을 씁니다. 힙을 쓰지 않는 펌웨어에서도 쓸 수 있습니다. `unique_ptr`은 메모리를 얻지 않고, 받은 포인터를 간직했다가 끝에 **deleter**라는 함수를 부를 뿐입니다. 쥔 포인터가 `nullptr`이면 부르지 않습니다. 기본 deleter가 `delete`라서 힙과 묶여 보이는 것입니다. deleter를 `buffer_give()`로 바꾸면 정적 배열에서 꺼낸 버퍼도 맡길 수 있습니다.

지금까지의 결정을 파일 하나에 모읍니다. `-DCOST`는 뒤에서 크기를 잴 때 씁니다.

```cpp title="guards.h"
#pragma once
#include <memory>
#ifdef COST
#include "driver.h"                                  // names only, for the size comparison
#else
#include "bench.h"
#endif

struct NoCopy {                                      // one owner each
    NoCopy() = default;
    NoCopy(const NoCopy&) = delete;
    NoCopy& operator=(const NoCopy&) = delete;
};
struct BusLock : NoCopy {
    [[nodiscard]] BusLock() { bus_lock(); }
    ~BusLock() { bus_unlock(); }
};
struct Power : NoCopy {
    const bool ok;
    [[nodiscard]] Power() : ok(power_on()) {}
    ~Power() { if (ok) power_off(); }
};
struct ChipSelect : NoCopy {                         // needs power
    [[nodiscard]] explicit ChipSelect(const Power&) { cs_low(); }
    ~ChipSelect() { cs_high(); }
};
struct GiveBack { void operator()(char* p) const { buffer_give(p); } };
using Buffer = std::unique_ptr<char[], GiveBack>;

struct Transfer : NoCopy {                           // needs the chip and the buffer
    [[nodiscard]] Transfer(const ChipSelect&, const Buffer& to) { dma_start(to.get()); }
    ~Transfer() { dma_stop(); }
    bool wait(unsigned limit) { return dma_wait(limit); }
};
```

`NoCopy`를 물려받은 클래스는 복사할 수 없습니다. `BusLock`은 태스크가 하나인 이 실험용이고, RTOS에서는 `std::lock_guard<RtosMutex>`가 그 자리에 옵니다. 맨 아래의 `Transfer`는 다음 절에서 봅니다.

### 함수 포인터 deleter — runtime 비용 발생

deleter를 어떻게 적느냐가 `unique_ptr`의 크기를 정합니다. 아래 파일은 `main()`이 없어 컴파일만 합니다. 조건이 하나라도 틀리면 컴파일이 멈춥니다.

```cpp title="sizes.cpp"
#include <memory>
#include <mutex>
void give(char*);
struct GiveBack { void operator()(char* p) const; };
struct Pool;
struct GiveTo { Pool* pool; void operator()(char* p) const; };
inline auto lambda = [](char* p) { give(p); };

constexpr size_t word = sizeof(char*);               // 4 on Cortex-M, 8 on a 64-bit PC
static_assert(sizeof(std::unique_ptr<char[], GiveBack>) == word);         // empty struct
static_assert(sizeof(std::unique_ptr<char[], decltype(lambda)>) == word); // no capture
static_assert(sizeof(std::unique_ptr<char[], void (*)(char*)>) == 2 * word);
static_assert(sizeof(std::unique_ptr<char[], GiveTo>) == 2 * word);       // holds a Pool*

struct Mutex { void lock(); bool try_lock(); void unlock(); };
static_assert(sizeof(std::lock_guard<Mutex>) == word);        // a reference
static_assert(sizeof(std::unique_lock<Mutex>) == 2 * word);   // a pointer and a flag
```

```bash
arm-none-eabi-g++ -mcpu=cortex-m4 -mthumb -std=c++17 -c sizes.cpp && echo ok
```

| deleter | Cortex-M4 | 64비트 PC |
| --- | ---: | ---: |
| 빈 구조체 (`GiveBack`) | **4** | 8 |
| 캡처 없는 람다 | 4 | 8 |
| 함수 포인터 (`void (*)(char*)`) | 8 | 16 |
| 포인터 멤버가 있는 구조체 (`GiveTo`) | 8 | 16 |

단위는 바이트이고, PC의 값은 GCC 16(libstdc++)과 Clang 23.1.8(libc++)에서 같았습니다. 함수 포인터는 어느 함수를 부를지 실행 중에 알아야 하므로 객체마다 주소를 들고 다닙니다. 빈 구조체는 부를 함수가 타입에 적혀 있어 저장할 것이 없습니다. 표준이 이 크기를 보장하지는 않지만 두 라이브러리 모두 빈 deleter의 자리를 없앴습니다. 버퍼 풀이 하나뿐이면 `GiveBack`처럼 빈 구조체를 쓰고, 풀이 여럿이라 어디로 돌려줄지 기억해야 할 때만 `GiveTo`처럼 포인터를 둡니다. 풀 자체를 만드는 법은 [Part 3-03](/blog/embedded/embedded-cpp/part3-03-pool-allocator#raii-wrapper--pool-unique_ptr)에 있습니다.

파일 번호나 DMA 채널 번호처럼 **포인터가 아닌 정수**에는 `unique_ptr`이 맞지 않습니다. 정수를 담으려고 `new int`를 쓰면 힙이 필요하고, 그 `new`가 실패하면 이미 연 파일도 닫아야 합니다. 그럴 때는 [뒤의 `Handle`](#버퍼를-호출한-쪽에-넘기기) 같은 작은 클래스를 만듭니다.

## DMA는 함수가 끝난 줄 모릅니다

남은 문제는 `timeout` 줄입니다. 함수가 두 바이트만 받고 포기했을 때 버퍼는 돌아갔지만 DMA는 멈추지 않았습니다. DMA는 시작할 때 받은 주소를 들고 있을 뿐, 그 주소의 주인이 바뀐 것을 모릅니다.

![버퍼의 주인과 DMA가 쓰는 바이트를 시간순으로 그린 두 그림. 위의 order.cpp에서는 sample()이 시간 초과로 버퍼를 반납한 뒤에도 DMA가 3과 4를 써서 다음 사용자의 boot ok가 bo34 ok가 된다. 아래의 sample.cpp에서는 DMA를 멈춘 뒤 버퍼를 반납해 더 쓰는 바이트가 없다](/images/blog/embedded-cpp/diagrams/part2-02-dma-buffer.svg)

위 그림에서는 버퍼의 주인이 바뀐 뒤에도 DMA의 막대가 이어지고, 아래 그림에서는 주인이 바뀌기 전에 끝납니다.

지금까지의 자원은 돌려주면 그것으로 끝이었습니다. DMA는 돌려주기 전에 **끝내야** 합니다. `first.cpp`는 `dma_start()`를 그냥 불렀으므로 끝내는 일을 맡은 객체가 없습니다. `guards.h`의 `Transfer`가 그 객체입니다. 생성자가 시작하고 소멸자가 멈춥니다. 버퍼와 칩 선택을 인자로 받으므로 둘보다 나중에 만들어지고 먼저 사라집니다.

```cpp title="sample.cpp"
#include "guards.h"

Buffer sample() {
    BusLock bus;
    Power power;
    if (!power.ok) return nullptr;
    ChipSelect cs(power);
    Buffer buffer(buffer_take());
    if (!buffer) return nullptr;
    {
        Transfer transfer(cs, buffer);
        if (!transfer.wait(10)) return nullptr;
    }                                                // the DMA has let go of the buffer
    if (!checksum_ok(buffer.get())) return nullptr;
    return buffer;                                   // the caller owns it now
}
#ifndef COST
int main() {
    try_every_failure([] {
        if (const Buffer data = sample()) { put(" | got "); put(data.get()); }
    });
    return 0;
}
#endif
```

```text
$ ./run.sh nano sample.cpp
none    : +bus +power +cs +buf +dma -dma -cs -power -bus | got 1234 -buf
power   : +bus -bus
buffer  : +bus +power +cs -cs -power -bus
timeout : +bus +power +cs +buf +dma -dma(cut) -buf -cs -power -bus
checksum: +bus +power +cs +buf +dma -dma -buf -cs -power -bus
exit=0
```

도입의 두 증상이 모두 사라졌습니다. `timeout`에서는 전송을 도중에 끊고(`cut`) 버퍼를 돌려줍니다. 안쪽 중괄호는 DMA가 버퍼에서 손을 뗀 뒤에 내용을 읽으려고 넣었습니다. **자원을 일찍 놓고 싶으면 블록을 하나 만듭니다.** `dma_stop()`을 직접 부르면 `Transfer`는 그것을 모르고 블록 끝에서 한 번 더 부릅니다. `unique_lock`의 `unlock()`이나 `unique_ptr`의 `reset()`처럼 놓았다는 것을 객체가 기억하는 함수는 불러도 됩니다.

실물 DMA의 `dma_stop()`은 끄는 비트를 쓰는 것만으로 끝나지 않습니다. STM32F4의 DMA는 `EN`에 0을 써도 진행 중인 전송이 끝나야 실제로 0이 되므로, 0으로 읽힐 때까지 기다립니다([Modern Recipes 4-10](/blog/embedded/modern-recipes/part4-10-dma-basics#시작하는-순서)). 도중에 멈춰도 완료 플래그가 서므로, 완료 인터럽트를 끄고 플래그를 지운 다음 버퍼를 돌려줍니다. 멈추기를 기다리는 데에는 상한을 둡니다. 상한이 지나도 멈추지 않으면 버퍼를 돌려주면 안 됩니다. 소멸자는 실패를 반환할 수 없으니, 그 자리에서 기록을 남기고 재시작하는 편이 다른 데이터를 조용히 깨뜨리는 것보다 낫습니다.

버퍼를 함수의 지역 배열로 두었다면 돌려줄 버퍼가 없어도 문제는 같습니다. 함수가 돌아간 뒤 그 스택을 다른 함수가 쓰고, DMA는 거기에 계속 씁니다.

## 버퍼를 호출한 쪽에 넘기기

`sample()`은 성공하면 버퍼를 복사하지 않고 통째로 넘깁니다. 출력의 `none` 줄에서 `-buf`가 맨 뒤, `got 1234` 다음에 온 것이 그 결과입니다. `return buffer;`에서 소유권이 반환값으로 옮겨 가고, 버퍼는 받은 쪽의 변수가 사라질 때 돌아갑니다. 옮겨 가는 것을 이동(move)이라고 합니다.

`unique_ptr`을 쓰면 신경 쓸 것이 없지만, 정수 번호를 감싸는 클래스는 이동을 직접 적어야 합니다. 가장 흔한 실수는 원본을 비우지 않는 것입니다. 앞의 결과와 비교하기 쉽게 같은 버퍼로 봅니다.

```cpp title="move.cpp"
#include <utility>
#include "bench.h"

class Handle {
public:
    explicit Handle(char* p) : p_(p) {}
#ifdef COPY_POINTER
    Handle(Handle&& other) noexcept : p_(other.p_) {}                          // Bad
#else
    Handle(Handle&& other) noexcept : p_(std::exchange(other.p_, nullptr)) {}  // Good
#endif
    ~Handle() { if (p_) buffer_give(p_); }
private:
    char* p_;
};
int main() {
    { Handle first(buffer_take()); Handle second(std::move(first)); }
    put("\n");
    return 0;
}
```

```text
$ ./run.sh nano move.cpp -DCOPY_POINTER
 +buf -buf -buf(TWICE)
exit=0

$ ./run.sh nano move.cpp
 +buf -buf
exit=0
```

이동한 뒤에도 원본 객체는 남아 있고 그 소멸자도 돕니다. 첫 판은 두 객체가 같은 버퍼를 쥐고 있어 두 번 돌려줬습니다. 그사이 버퍼를 새로 얻은 사람이 있었다면 남의 버퍼를 돌려준 셈입니다. `std::exchange(other.p_, nullptr)`는 값을 꺼내면서 그 자리에 `nullptr`을 넣습니다. 정수 번호라면 `-1`처럼 쓰지 않는 값을 넣고, 소멸자는 그 값일 때 아무것도 하지 않습니다.

이동 생성자를 적으면 복사는 저절로 막힙니다. `b = std::move(a);`처럼 이미 있는 객체에 옮기는 이동 대입까지 필요하면, 쥐고 있던 것을 먼저 돌려주고 자기 자신이 넘어온 경우도 걸러야 합니다. 그 모양은 [Part 2-01의 `PoolHandle`](/blog/embedded/embedded-cpp/part2-01-raii-basics#raii-패턴-4--pool-allocator-handle)에 있습니다.

## 성공했을 때만 정리를 취소하기

이제 요구가 하나 늘었습니다. 측정할 때마다 전원을 켰다 끄면 느리니, 처음에 한 번 켜서 설정하고 켜 둔 채로 쓰려고 합니다. 설정에 실패하면 꺼야 하고 **성공하면 끄지 않아야** 합니다. `Power`를 그대로 쓰면 성공해도 꺼집니다.

이럴 때 쓰는 것이 `ScopeGuard`입니다. 할 일을 람다로 받아 두었다가 소멸자에서 실행하고, `dismiss()`를 부르면 실행하지 않습니다. 표준 라이브러리에는 없어 직접 만듭니다.

```cpp title="open.cpp"
#include <utility>
#include "bench.h"

template <typename F> class ScopeGuard {
public:
    [[nodiscard]] explicit ScopeGuard(F undo) : undo_(std::move(undo)) {}
    ~ScopeGuard() { if (armed_) undo_(); }
    void dismiss() { armed_ = false; }
    ScopeGuard(const ScopeGuard&) = delete;
    ScopeGuard& operator=(const ScopeGuard&) = delete;
private:
    F undo_;
    bool armed_ = true;
};
bool write_config(bool answer) { put(answer ? " config" : " no answer"); return answer; }

bool open_sensor(bool answer) {                      // on success the sensor stays on
    if (!power_on()) return false;
    ScopeGuard off([] { power_off(); });
#ifdef TOO_EARLY
    off.dismiss();                                   // Bad: one step can still fail
#endif
    if (!write_config(answer)) return false;
    off.dismiss();                                   // Good: nothing below can fail
    return true;
}
int main() {
    put("works: "); open_sensor(true);
    put("\nfails: "); open_sensor(false);
    put("\n");
    return 0;
}
```

```text
$ ./run.sh nano open.cpp
works:  +power config
fails:  +power no answer -power
exit=0

$ ./run.sh nano open.cpp -DTOO_EARLY
works:  +power config
fails:  +power no answer
exit=0
```

`TOO_EARLY`는 `dismiss()`를 한 단계 먼저 불렀습니다. 성공할 때는 똑같아 보이지만 설정에 실패하면 전원이 켜진 채 남습니다. `dismiss()`는 **실패할 수 있는 마지막 단계 바로 뒤에** 둡니다. 여러 값을 함께 바꾸다 실패하면 되돌리는 코드도 같은 모양입니다. 하나를 바꿀 때마다 되돌리는 람다를 만들고, 끝까지 성공하면 모두 취소합니다.

람다가 지역 변수를 참조로 붙잡는다면(`[&]`) 그 변수를 guard보다 먼저 선언합니다. 여기에도 만든 순서의 반대라는 규칙이 그대로 적용됩니다. C++17은 생성자 인자에서 `F`를 알아내므로 `make_scope_guard()` 같은 도우미 함수가 필요 없습니다. `FINALLY(...)` 같은 매크로로 감싼 코드도 하는 일은 같습니다. C++ Core Guidelines의 `gsl::finally`는 취소 기능이 없는 같은 종류의 도구이고, [E.19](https://isocpp.github.io/CppCoreGuidelines/CppCoreGuidelines#e19-use-a-final_action-object-to-express-cleanup-if-no-suitable-resource-handle-is-available)는 알맞은 자원 클래스가 없을 때만 쓰라고 권합니다.

### 켜는 함수와 끄는 함수가 짝이면

한 번 쓰고 말 정리는 `ScopeGuard`가 맞고, 같은 짝을 여러 곳에서 쓰면 타입이 낫습니다. 인자 없는 두 함수가 짝이라면 클래스를 매번 적지 않아도 됩니다.

```cpp title="scoped.cpp"
#include "bench.h"

template <auto On, auto Off> struct Scoped {
    [[nodiscard]] Scoped() { On(); }
    ~Scoped() { Off(); }
    Scoped(const Scoped&) = delete;
    Scoped& operator=(const Scoped&) = delete;
};
using BusLock = Scoped<bus_lock, bus_unlock>;

int main() {
    { BusLock bus; put(" transfer"); }
    put("\n");
    return 0;
}
```

```text
$ ./run.sh nano scoped.cpp
 +bus transfer -bus
exit=0
```

`auto`로 받은 템플릿 인자는 C++17 기능입니다. 함수 이름이 타입에 들어가므로 주소를 저장하지 않습니다. `driver.h`의 선언만 두고 `-Os`로 컴파일하면 `bus_lock`과 `bus_unlock`으로 곧장 가는 명령만 남고, 주소를 읽어 부르는 명령은 없습니다. 켜는 함수가 실패할 수 있거나 다른 자원이 필요하면 `Power`나 `ChipSelect`처럼 클래스를 적습니다.

## RAII는 공짜인가

같은 일을 `goto`로 정리하는 C식 코드와 비교합니다. 선언만 있는 `driver.h`를 써서 드라이버 함수가 인라인되지 않게 했습니다.

```cpp title="driver.h"
#pragma once
extern "C" {                                         // the same names, compiled somewhere else
void bus_lock();         void bus_unlock();
bool power_on();         void power_off();
void cs_low();           void cs_high();
char* buffer_take();     void buffer_give(char*);
void dma_start(char*);   void dma_stop();
bool dma_wait(unsigned); bool checksum_ok(const char*);
}
```

```cpp title="by_hand.cpp"
#include "driver.h"

char* sample() {
    char* result = nullptr;
    char* buffer;
    bool arrived;
    bus_lock();
    if (!power_on()) goto unlock;
    cs_low();
    buffer = buffer_take();
    if (!buffer) goto deselect;
    dma_start(buffer);
    arrived = dma_wait(10);
    dma_stop();
    if (arrived && checksum_ok(buffer)) result = buffer;
    else buffer_give(buffer);
deselect:
    cs_high();
    power_off();
unlock:
    bus_unlock();
    return result;
}
```

반환 타입이 다르면 공정한 비교가 아닙니다. 그래서 `cost.sh`는 `sample.cpp`에서 반환 타입만 `char*`로 바꾼 `raw.cpp`도 만들어 셋을 잽니다. `release()`는 소유권을 내려놓고 포인터만 돌려주는 함수입니다.

```bash title="cost.sh"
#!/bin/bash
# usage: ./cost.sh      code bytes and stack bytes of sample(), for three versions
sed 's/^Buffer sample/char* sample/; s/return buffer;/return buffer.release();/' sample.cpp > raw.cpp
for source in by_hand.cpp raw.cpp sample.cpp; do
  for level in -Os -O2 -Og -O0; do
    arm-none-eabi-g++ -mcpu=cortex-m4 -mthumb -std=c++17 -fno-exceptions -fno-rtti -DCOST \
      $level -fstack-usage -c $source -o cost.o || exit 1
    code=$(arm-none-eabi-size -A cost.o | awk '/^\.text/ {n += $2} END {print n}')
    echo "$source $level: code $code, stack $(awk -F'\t' '/sample/ {print $2}' cost.su)"
  done
done
```

| 버전 | `-Os` | `-O2` | `-Og` | `-O0` | 스택 (`-Os`) |
| --- | ---: | ---: | ---: | ---: | ---: |
| `by_hand.cpp`: `goto`로 정리 | 80 | 84 | 78 | 136 | 16 |
| `raw.cpp`: guard, `char*` 반환 | 84 | 88 | 116 | **1,348** | 8 |
| `sample.cpp`: guard, `Buffer` 반환 | 92 | 96 | 132 | **1,620** | 16 |

단위는 바이트이고, `-O0`에는 함께 만들어진 소멸자와 `unique_ptr`의 함수까지 넣었습니다. `-Os`에서 차이가 어디서 오는지는 만들어진 `cost.o`를 `arm-none-eabi-objdump -dr`로 열어 보면 나옵니다.

- **`raw.cpp`의 4바이트는 소멸자가 아니라 코드 모양에서 나옵니다.** `raw.cpp`는 전송이 끝난 길과 시간이 초과된 길에 `dma_stop()` 호출을 하나씩 두고, 손으로 쓴 쪽은 결과를 변수에 담아 한 번만 부릅니다. `raw.cpp`의 안쪽 블록을 `const bool arrived = Transfer(cs, buffer).wait(10);`으로 바꾸고 다음 줄에서 `arrived`와 체크섬을 함께 검사하면, `-Os`에서 80바이트, `-O2`에서 84바이트로 손으로 쓴 쪽과 같아집니다. guard 객체는 메모리에 남지 않았고, 소멸자는 모두 드라이버 함수의 직접 호출이 됐습니다.
- **`Buffer`를 반환하면 `raw.cpp`보다 8바이트가 더 듭니다.** `unique_ptr`처럼 소멸자가 하는 일이 있는 클래스는 레지스터로 반환하지 못합니다. C++ ABI(Application Binary Interface)에 따라 호출한 쪽이 넘긴 주소에 써야 하므로 `str r0, [r4, #0]` 같은 명령이 붙습니다.
- **최적화를 끄면 열두 배 가까이 커집니다.** 손으로 쓴 쪽은 136바이트, `Buffer`를 반환하는 쪽은 1,620바이트입니다. 디버그 빌드가 플래시에 들어가지 않으면 `-O0` 대신 `-Og`를 씁니다. 같은 함수가 132바이트로 줄어듭니다.

그러니 이 함수를 `-Os`로 컴파일하면 정리를 소멸자에 맡긴 비용은 0바이트까지 줄고, `Buffer`를 반환하는 비용은 남습니다. 최적화를 끄거나 낮추면 이 결론은 맞지 않습니다. 여기서 잰 것은 코드와 스택의 크기입니다. 실행 시간은 재지 않았습니다. `PRIMASK`를 되돌리는 guard가 손으로 쓴 코드와 같은 명령이 되는 것은 [Part 2-01](/blog/embedded/embedded-cpp/part2-01-raii-basics#raii-패턴-3--critical-section-interrupt-disable)에서 확인했습니다. 예외를 켜면 소멸자가 있는 함수마다 되감기용 표가 붙어 결과가 달라집니다([Part 3-05](/blog/embedded/embedded-cpp/part3-05-no-exception-design#크기는-무엇이-만드나)).

## 소멸자가 돌지 않는 경우

여기까지의 보장은 모두 "블록을 벗어날 때"에 걸려 있습니다. 블록을 벗어나지 않고 사라지는 길이 있습니다.

```cpp title="leave.cpp"
#include <setjmp.h>
#include <stdlib.h>
#include "guards.h"
jmp_buf recovery;

__attribute__((noinline)) void work() {
    Power power;
#if defined(LONGJMP)
    longjmp(recovery, 1);                            // Bad: undefined with a live guard
#elif defined(ABORT)
    put("\n");
    abort();
#elif defined(EXIT)
    put("\n");
    exit(0);
#endif
}
int main() {
    if (setjmp(recovery) == 0) work();
    put(powered ? " | main goes on, sensor still ON\n" : " | main goes on, sensor off\n");
    return 0;
}
```

```text
$ ./run.sh nano leave.cpp
 +power -power | main goes on, sensor off
exit=0

$ ./run.sh nano leave.cpp -DLONGJMP
 +power | main goes on, sensor still ON
exit=0

$ ./run.sh nano leave.cpp -DABORT
 +power
exit=1

$ ./run.sh nano leave.cpp -DEXIT
 +power
exit=0
```

`longjmp()`가 가장 위험합니다. 프로그램이 멀쩡히 계속 도는데 전원은 켜져 있습니다. C++ 표준은 소멸자가 있는 지역 객체를 건너뛰는 `longjmp()`를 미정의 동작으로 정하므로, 이 출력도 이 툴체인에서 본 한 가지 결과일 뿐입니다.

RTOS의 `vTaskDelete()`도 같은 구멍입니다. 태스크를 목록에서 빼고 다시 실행하지 않을 뿐, 그 태스크의 블록을 벗어나게 하지 않습니다. 버스를 쥔 `worker`를 `boss`가 지우는 경우(`-DKILL`)와, 그만하라고 알리고 기다리는 경우를 비교합니다. `Trace`는 소멸자가 돌았는지 보여 주려고 넣었습니다.

```cpp title="rtos.cpp"
#include "board.h"
#include "rtos_mutex.h"
#include "task.h"
extern "C" { void SVC_Handler(); void PendSV_Handler(); void SysTick_Handler(); }

struct Trace {                                       // shows whether the scope was left
    Trace() { put("worker: locked\n"); }
    ~Trace() { put("worker: unlocking\n"); }
};
RtosMutex bus;
volatile bool stop = false;

void worker(void*) {
    {
        std::lock_guard<RtosMutex> lock(bus);
        Trace trace;
        while (!stop) vTaskDelay(1);
    }                                                // unlocked here, on every way out
    vTaskDelete(nullptr);                            // no guard is alive any more
}
void boss(void* worker_task) {
    using namespace std::chrono_literals;
    vTaskDelay(5);
#ifdef KILL
    vTaskDelete(static_cast<TaskHandle_t>(worker_task));   // Bad
#else
    stop = true;                                           // Good: ask, then let it leave
#endif
    {
        std::unique_lock<RtosMutex> lock(bus, 20ms);
        put(lock ? "boss: got the bus\n" : "boss: bus still locked after 20 ms\n");
    }
    _exit(0);
}
int main() {
    alignas(128) static const void* vectors[16];     // board.cpp has no SVC or SysTick entry
    auto& vtor = *reinterpret_cast<const void** volatile*>(0xE000ED08u);
    for (int i = 0; i < 16; ++i) vectors[i] = vtor[i];
    vectors[11] = reinterpret_cast<const void*>(SVC_Handler);
    vectors[15] = reinterpret_cast<const void*>(SysTick_Handler);
    vtor = vectors;

    static StackType_t stacks[2][256];
    static StaticTask_t tasks[2];
    TaskHandle_t w = xTaskCreateStatic(worker, "worker", 256, nullptr, 1, stacks[0], &tasks[0]);
    xTaskCreateStatic(boss, "boss", 256, w, 2, stacks[1], &tasks[1]);
    vTaskStartScheduler();
    return 1;
}
```

<details>
<summary>FreeRTOS 설정과 빌드 스크립트: FreeRTOSConfig.h, rtos.sh</summary>

직접 돌려 볼 때 필요한 파일입니다. `board.cpp`의 벡터 테이블에는 FreeRTOS가 첫 태스크를 시작할 때 쓰는 SVC 예외와 시간을 세는 SysTick의 칸이 비어 있어, `main()`이 테이블을 RAM으로 복사해 두 칸을 채웁니다. `run.sh`는 부동소수점 장치를 쓰지 않는 코드를 만듭니다. Cortex-M4용 `ARM_CM4F` 포트는 그런 빌드를 `#error`로 거절하므로 `ARM_CM3` 포트를 씁니다. 두 포트 모두 임계 구역에 `BASEPRI`를 씁니다.

```c title="FreeRTOSConfig.h"
#pragma once
#define configCPU_CLOCK_HZ 168000000u                /* the board model runs at 168 MHz */
#define configTICK_RATE_HZ 1000
#define configTICK_TYPE_WIDTH_IN_BITS TICK_TYPE_WIDTH_32_BITS
#define configMAX_PRIORITIES 4
#define configMINIMAL_STACK_SIZE 256
#define configUSE_PREEMPTION 1
#define configUSE_IDLE_HOOK 0
#define configUSE_TICK_HOOK 0
#define configUSE_MUTEXES 1
#define configSUPPORT_STATIC_ALLOCATION 1            /* no heap */
#define configSUPPORT_DYNAMIC_ALLOCATION 0
#define configKERNEL_PROVIDED_STATIC_MEMORY 1
#define configMAX_SYSCALL_INTERRUPT_PRIORITY 0x50
#define INCLUDE_vTaskSuspend 1                       /* makes portMAX_DELAY wait forever */
#define INCLUDE_vTaskDelete 1
#define INCLUDE_vTaskDelay 1
```

```bash title="rtos.sh"
#!/bin/bash
# usage: ./rtos.sh source.cpp [options]              links FreeRTOS V11.2.0
K=FreeRTOS-Kernel-11.2.0; P=$K/portable/GCC/ARM_CM3
I=(-I. -I$K/include -I$P)
N=(-DvPortSVCHandler=SVC_Handler -DxPortPendSVHandler=PendSV_Handler
   -DxPortSysTickHandler=SysTick_Handler)
arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -Os -ffunction-sections -fdata-sections \
  "${I[@]}" "${N[@]}" -c $K/tasks.c $K/list.c $K/queue.c $P/port.c || exit 1
./run.sh nano "$@" "${I[@]}" tasks.o list.o queue.o port.o
```

```bash
curl -fL https://github.com/FreeRTOS/FreeRTOS-Kernel/archive/refs/tags/V11.2.0.tar.gz | tar xz
```

</details>

```text
$ ./rtos.sh rtos.cpp -DKILL
worker: locked
boss: bus still locked after 20 ms
exit=0

$ ./rtos.sh rtos.cpp
worker: locked
worker: unlocking
boss: got the bus
exit=0
```

지워진 태스크가 쥔 버스는 다시 풀리지 않습니다. 게다가 FreeRTOS의 mutex는 기다리는 쪽의 우선순위를 쥔 쪽에 빌려주므로, `boss`가 기다리기 시작하면 커널이 이미 지워진 `worker`의 태스크 제어 블록을 고칩니다. 그 메모리를 다른 곳에 다시 썼다면 그 내용이 바뀝니다.

고친 쪽은 `stop`을 보고 스스로 블록을 벗어난 뒤, 살아 있는 guard가 없는 자리에서 자기를 지웁니다. FreeRTOS의 태스크 함수는 `return`으로 끝내면 안 되므로 마지막 `vTaskDelete(nullptr)`이 필요합니다. 태스크가 DMA를 돌리고 있었다면 지우기 전에 전송도 멈춰야 합니다. 여기서도 `Transfer`가 블록 안에 있으면 됩니다.

| 사라지는 길 | 지역 객체의 소멸자 | 대신 할 일 |
| --- | --- | --- |
| `return`, `break`, `continue`, `goto`로 블록을 벗어남 | 돕니다 | |
| 예외를 `catch`가 받음 | 돕니다. 지나가는 함수가 모두 `-fexceptions`일 때 | 경계에서 값으로 바꿉니다([Part 3-05](/blog/embedded/embedded-cpp/part3-05-no-exception-design#예외를-켠-라이브러리와-함께-링크하면)) |
| `longjmp()` | 미정의 동작 | 오류를 반환값으로 올립니다 |
| `abort()`, `exit()`, `quick_exit()`, `_Exit()` | 돌지 않습니다 | `abort()`를 가로채 출력을 안전하게 돌립니다([Part 3-05](/blog/embedded/embedded-cpp/part3-05-no-exception-design#abort에-마지막-말을-남깁니다)) |
| 다른 태스크가 부른 `vTaskDelete()` | 돌지 않습니다 | 멈추라고 알리고 스스로 끝내게 합니다 |
| `while (1)`로 끝나지 않는 함수 | 그때가 오지 않습니다 | 반복문 안쪽에 블록을 둡니다 |
| 리셋, 전원 차단, HardFault에서 멈춤 | 돌지 않습니다 | 부팅할 때 전원과 핀을 아는 상태로 되돌립니다 |

마지막 줄 때문에 **모터를 멈추거나 히터를 끄는 일을 소멸자에만 맡기면 안 됩니다.** 소멸자는 프로그램이 정상으로 도는 동안의 정리를 맡습니다.

## 무엇을 고를까

이 글에서 꺼낸 도구를 상황별로 모았습니다. 자원마다 한 번씩, 위에서부터 읽다가 처음 맞는 줄을 고릅니다.

| 상황 | 고르는 것 | 조심할 것 |
| --- | --- | --- |
| 함수가 끝나도 도는 것. DMA, 타이머 | 소멸자가 멈추고 기다리는 클래스 (`Transfer`) | 버퍼보다 나중에 만들어 먼저 사라지게 합니다 |
| 다른 자원이 있어야 쓸 수 있거나, 켜다가 실패할 수 있는 것 | 기댈 자원을 생성자 인자로 받고 성공 여부를 담는 클래스 (`ChipSelect`, `Power`) | 클래스 멤버로 둘 때는 선언 순서를 맞춥니다 |
| 잠금 두 개 이상 | `lock_guard`를 정해진 순서로. 순서를 못 정하면 `std::lock()` | `std::scoped_lock`은 이 툴체인에 없습니다 |
| 잠금을 정한 시간만 기다리거나 다른 함수로 넘김 | `std::unique_lock<RtosMutex>` | 얻었는지 확인하고 들어갑니다 |
| 태스크끼리 나누는 것을 블록 끝까지 잠금 | `std::lock_guard<RtosMutex>` | 이름을 붙입니다. ISR에서는 쓰지 않습니다 |
| 인터럽트 핸들러와 나누는 몇 바이트 | `IrqOff`처럼 이전 상태를 되돌리는 클래스 | DMA와 다른 코어는 막지 못합니다 |
| 포인터로 받은 것. 버퍼, 풀의 객체 | `std::unique_ptr`과 빈 구조체 deleter | 함수 포인터 deleter는 크기가 두 배입니다 |
| 정수로 받은 것. 파일 번호, 채널 번호 | 이동만 되는 작은 클래스 | 이동할 때 원본을 비웁니다 |
| 실패할 때만 되돌릴 것, 한 번뿐인 정리 | `ScopeGuard`와 `dismiss()` | 실패할 수 있는 마지막 단계 뒤에서 취소합니다 |
| 인자 없는 켜기와 끄기의 짝 | `Scoped<켜기, 끄기>` | 이미 켜져 있던 것까지 끕니다 |

## 내 코드에서 찾는 순서

이미 있는 펌웨어라면 다음 순서로 봅니다. 앞의 것일수록 싸게 끝납니다.

1. **컴파일러에게 맡깁니다.** guard의 생성자에 `[[nodiscard]]`를 붙이고 `-Wall -Werror=unused-result -Werror=reorder`로 빌드합니다. 이름 없는 잠금과 멤버 순서가 어긋난 곳이 나옵니다.
2. **무엇이 무엇에 기대는지 적습니다.** 이 함수라면 "칩 선택은 전원에", "DMA는 칩 선택에", "DMA는 버퍼에" 세 줄입니다. 칩 선택의 생성자가 전원을 받듯이, 앞의 것의 생성자가 뒤의 것을 인자로 받는지 봅니다.
3. **시작만 하고 끝내지 않는 호출을 찾습니다.** `dma_start()`, 타이머 시작, 콜백 등록처럼 주소를 넘기는 호출마다 멈추는 소멸자가 있는지 봅니다.
4. **블록을 벗어나지 않는 길을 찾습니다.** `grep -rnE 'longjmp|vTaskDelete|abort *\(|exit *\(' src/`의 결과마다 그때 살아 있는 guard가 있는지 확인합니다.
5. **실패를 일부러 만들어 순서를 확인합니다.** 앞의 넷은 읽어서 찾는 것이고, 이것은 돌려서 찾습니다.

다섯째에는 `bench.h`의 방식을 그대로 옮기면 됩니다. 드라이버 함수마다 `+이름`이나 `-이름`을 찍고, 실패할 자리를 하나씩 바꿔 돌립니다. 아래 스크립트는 그 출력을 읽어 빠진 정리, 두 번 한 정리, 2번에서 적은 관계를 어긴 순서를 찾습니다. `cs:power`는 "`cs`는 `power`에 기댄다"는 뜻입니다.

```bash title="check_trace.sh"
#!/bin/bash
# usage: ./run.sh ... | ./check_trace.sh cs:power dma:buf        "cs:power" means cs needs power
awk -v rules="$*" '
function complain(text) { bad = bad "\n    " text }
BEGIN { n = split(rules, rule, " ")
        for (k = 1; k <= n; k++) {
            if (split(rule[k], pair, ":") != 2) { print "bad rule: " rule[k]; broken = 1; exit }
            user[k] = pair[1]; need[k] = pair[2] } }
/^exit=/ && $0 != "exit=0" { print "the program stopped with " $0; failed = 1 }
/^[^:]*: *[+-][a-z]/ {
    split("", held); bad = ""; lines++
    label = $0; sub(/ *:.*/, "", label); sub(/^[^:]*:/, "")
    for (i = 1; i <= NF; i++) {
        name = substr($i, 2); sub(/\(.*/, "", name)
        if ($i ~ /^\+[a-z]/) {
            seen[name] = 1
            for (k = 1; k <= n; k++)
                if (user[k] == name && !held[need[k]]) complain(name " taken before " need[k])
            held[name]++
        } else if ($i ~ /^-[a-z]/) {
            if (!held[name]) { complain(name " released but not held"); continue }
            held[name]--
            for (k = 1; k <= n; k++)
                if (need[k] == name && !held[name] && held[user[k]])
                    complain(name " released while " user[k] " is held")
        }
    }
    for (name in held) if (held[name]) complain(name " never released")
    print label (bad ? bad : " ok"); if (bad) failed = 1
}
END { if (broken) exit 2
      if (!lines) { print "no trace lines"; exit 2 }
      for (k = 1; k <= n; k++) {
          if (!seen[user[k]]) { print "never taken: " user[k]; failed = 1 }
          if (!seen[need[k]]) { print "never taken: " need[k]; failed = 1 } }
      exit failed }'
```

```text
$ ./run.sh nano first.cpp 2>&1 | ./check_trace.sh cs:power dma:cs dma:buf
none
    cs taken before power
    buf released while dma is held
    power released while cs is held
    cs released while dma is held
    dma never released
power
    cs taken before power
...
$ ./run.sh nano sample.cpp 2>&1 | ./check_trace.sh cs:power dma:cs dma:buf
none ok
power ok
buffer ok
timeout ok
checksum ok
```

`...`은 비슷한 줄을 생략한 것입니다. `first.cpp`의 `none`은 데이터를 맞게 받은 실행인데도 다섯 가지가 걸렸습니다. DMA에 관한 세 줄은 데이터가 깨졌다는 뜻이 아닙니다. 전송은 이미 끝났지만 `-dma`가 한 번도 찍히지 않았으므로, 끝내는 일을 맡은 코드가 없다고 알려 줍니다. 그 빈자리가 `timeout`에서 실제 고장이 됩니다.

문제가 있으면 1, 읽을 줄이 하나도 없으면 2로 끝나므로 CI에 넣을 수 있습니다. `open.cpp`처럼 일부러 켜 둔 자원은 `never released`로 나오니 그런 함수는 따로 봅니다. 이 검사는 출력한 이름만 보고, 이름은 소문자로 시작해야 읽습니다. 경로가 몇 개 나와야 하는지도 모르므로 줄 수는 직접 셉니다. 기록을 넣지 않은 자원이나 돌려 보지 않은 실패 지점은 알려 주지 않습니다.

## 정리

- 정리가 빠지지 않는 것과 순서가 맞는 것은 다른 문제입니다. 순서는 선언한 자리가 정하므로, 기댈 것을 생성자 인자로 받아 컴파일러가 지키게 합니다.
- 잠금은 풀리는 때를 봅니다. 이름이 없으면 세미콜론에서 풀리고, 이전 상태를 저장하지 않으면 안쪽 구역이 바깥 구역을 풀어 버립니다.
- DMA처럼 함수보다 오래 도는 일은 버퍼를 놓기 전에 멈춰야 합니다. 시작한 줄마다 끝낼 객체를 정합니다.
- `std::mutex`가 없어도 `lock_guard`와 `unique_lock`은 RTOS의 mutex와 함께 쓸 수 있습니다.
- 태스크 삭제, `longjmp()`, `abort()`, 리셋에서는 소멸자가 돌지 않습니다. 안전 정지는 그 길에서도 동작하는 곳에 둡니다.

크기는 Cortex-M4용 GCC 14.2.1 빌드의 값이고, 순서는 QEMU에서 실행한 결과입니다. 실물 센서와 DMA로는 실행하지 않았습니다.

## 참고 자료

- C++23 초안 N4950: [\[stmt.dcl\]](https://timsong-cpp.github.io/cppwp/n4950/stmt.dcl) — 블록을 벗어날 때의 소멸 순서, [\[class.base.init\]](https://timsong-cpp.github.io/cppwp/n4950/class.base.init) — 멤버의 초기화 순서, [\[class.temporary\]](https://timsong-cpp.github.io/cppwp/n4950/class.temporary) — 임시 객체가 사라지는 때, [\[thread.req.lockable.basic\]](https://timsong-cpp.github.io/cppwp/n4950/thread.req.lockable.basic) — `lock()`의 약속, [\[thread.lock.algorithm\]](https://timsong-cpp.github.io/cppwp/n4950/thread.lock.algorithm) — `std::lock()`, [\[csetjmp.syn\]](https://timsong-cpp.github.io/cppwp/n4950/csetjmp.syn) — `longjmp()`와 소멸자, [\[support.start.term\]](https://timsong-cpp.github.io/cppwp/n4950/support.start.term) — `abort()`, `exit()`, `_Exit()`
- GCC 14.2.0 libstdc++: [`std_mutex.h`](https://github.com/gcc-mirror/gcc/blob/releases/gcc-14.2.0/libstdc%2B%2B-v3/include/bits/std_mutex.h#L55-L276) — 스레드 지원이 있을 때만 정의되는 `std::mutex`와 항상 있는 `lock_guard`, [`mutex`](https://github.com/gcc-mirror/gcc/blob/releases/gcc-14.2.0/libstdc%2B%2B-v3/include/std/mutex#L685-L803) — `std::lock()`과 `scoped_lock`
- [GCC 14.2 매뉴얼: C++ Dialect Options](https://gcc.gnu.org/onlinedocs/gcc-14.2.0/gcc/C_002b_002b-Dialect-Options.html) — `-Wreorder`
- [Itanium C++ ABI §3.1.3.1](https://itanium-cxx-abi.github.io/cxx-abi/abi.html#non-trivial-return-values) — 소멸자가 있는 클래스를 반환하는 방법
- [ARMv7-M Architecture Reference Manual](https://developer.arm.com/documentation/ddi0403/latest/)(DDI 0403E.b) B1.4.3 — `PRIMASK`와 `BASEPRI`
- FreeRTOS V11.2.0: [`tasks.c`의 `vTaskDelete()`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L2213), [`semphr.h`의 `xSemaphoreTake()`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/semphr.h#L236-L256), [ISR에서 mutex 금지](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/semphr.h#L703), [`port.c`의 `prvTaskExitError()`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM3/port.c#L202-L211) — 태스크 함수가 돌아오면 안 되는 이유, [`port.c`의 `uxCriticalNesting`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM3/port.c#L426-L453) — 스케줄러 시작 전의 임계 구역, [`tasks.c`의 `xTaskPriorityInherit()`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L6639) — 쥔 태스크에 우선순위를 빌려주는 곳
- [Bosch BME280 데이터시트](https://www.bosch-sensortec.com/media/boschsensortec/downloads/datasheets/bst-bme280-ds002.pdf) 1.24판 3.2절 — VDDIO나 VDD가 꺼졌을 때의 인터페이스 핀

## 관련 항목

- [Part 2-01: RAII 기초](/blog/embedded/embedded-cpp/part2-01-raii-basics) — 소멸자가 불리는 조건, 복사와 이동 규칙
- [Part 3-03: Pool Allocator 구현](/blog/embedded/embedded-cpp/part3-03-pool-allocator) — 이 글의 `slots`를 제대로 만든 버퍼 풀
- [Part 3-09: 스마트 포인터 선택](/blog/embedded/embedded-cpp/part3-09-smart-pointer-choice) — `unique_ptr`과 `shared_ptr` 가운데 고르기
- [Part 4-03: Lock-free 기초](/blog/embedded/embedded-cpp/part4-03-lock-free-basics) — 잠그지 않고 값을 나누는 방법
- [Practical RTOS 4-13: C++ in RTOS](/blog/embedded/rtos/practical-internals/part4-13-cpp-in-rtos) — 큐까지 C++로 감싸기

## 다음 글

[Part 2-03: constexpr 기초](/blog/embedded/embedded-cpp/part2-03-constexpr-basics) — 이번에는 실행 중에 하던 계산을 컴파일할 때로 옮깁니다. 상수식이 꼭 필요한 자리와 최적화에 맡기는 자리를 구분합니다.
