---
title: "임베디드 RAII 기초 — 리소스 안전성과 결정적 소멸 보장"
slug: "embedded/embedded-cpp/part2-01-raii-basics"
date: 2026-04-29T09:09:00
description: "오류 검사에서 return을 하나 추가했더니 mutex가 잠긴 채 남는 함수를 고치면서, 소멸자가 언제 정리해 주고 언제 못 해 주는지 확인하고 주변장치, 인터럽트, 풀 블록에 같은 방법을 씁니다."
series: "Embedded C++ for Real Systems"
seriesOrder: 9
tags: [cpp, embedded, raii, resource, destructor, exception-safety]
type: tech
topics: ["embedded"]
---

## 한 줄 요약

> **자원을 객체에 맡기면 블록을 벗어날 때 소멸자가 정리합니다.** `return`이 몇 개든 정리 코드는 한 번만 적습니다.

## 어떤 문제를 푸는가

센서 값을 배열에 기록하는 함수가 있습니다. 여러 태스크가 이 배열을 쓰므로 RTOS의 mutex로 보호합니다. 어느 날 센서가 오류를 음수로 알려 준다는 것을 알고, 음수면 바로 돌아가는 줄을 하나 넣었습니다. 며칠 뒤 이 배열을 읽는 다른 태스크가 mutex를 기다리다 영영 멈춥니다. **어느 `return`이 잠금을 쥔 채 나갔을까요?**

```cpp title="manual.cpp"
#include "try_paths.h"

bool add_sample(int raw) {
    osMutexAcquire(log_mutex, osWaitForever);
    if (raw < 0) return false;                   // added later: the sensor reported an error
    if (count == kCapacity) {
        osMutexRelease(log_mutex);
        return false;
    }
    samples[count++] = raw;
    osMutexRelease(log_mutex);
    return true;
}
int main() { try_paths(add_sample); }
```

RTOS 없이 PC에서 확인할 수 있도록 mutex를 잡고 놓을 때마다 화면에 적는 대역을 만들었습니다. 두 헤더를 같은 폴더에 두면 이 글의 잠금 예제를 그대로 돌려 볼 수 있습니다. 대역은 횟수만 세므로 태스크가 실제로 멈추는 모습까지 보여 주지는 않습니다.

<details>
<summary>대역 헤더 두 개: cmsis_os2.h, try_paths.h</summary>

```cpp title="cmsis_os2.h"
#pragma once
// Host stand-in for two CMSIS-RTOS2 calls. It keeps no tasks: it only counts and prints.
#include <cstdint>
#include <cstdio>
enum osStatus_t { osOK = 0, osErrorResource = -3, osErrorParameter = -4 };
using osMutexId_t = void*;                       // here: address of an int that counts holders
constexpr std::uint32_t osWaitForever = 0xFFFFFFFFu;

inline osStatus_t osMutexAcquire(osMutexId_t id, std::uint32_t) {
    if (!id) { std::printf(" lock-failed"); return osErrorParameter; }
    ++*static_cast<int*>(id);
    std::printf(" +lock");
    return osOK;
}
inline osStatus_t osMutexRelease(osMutexId_t id) {
    if (!id) { std::printf(" release-failed"); return osErrorParameter; }
    int& held = *static_cast<int*>(id);
    if (held == 0) { std::printf(" release-refused"); return osErrorResource; }
    --held;
    std::printf(" -lock");
    return osOK;
}
```

```cpp title="try_paths.h"
#pragma once
#include "cmsis_os2.h"
inline int held = 0;                             // 0 means the mutex is free
inline osMutexId_t log_mutex = &held;
constexpr int kCapacity = 1;                     // small, so the second sample finds it full
inline int samples[kCapacity];
inline int count = 0;

template <class F> void try_paths(F add_sample) {
    struct { const char* name; int raw; } cases[] = {{"stored", 21}, {"full", 22}, {"bad", -1}};
    for (auto c : cases) {
        held = 0;
        std::printf("%-7s:", c.name);
        add_sample(c.raw);
        std::printf("%s\n", held ? "   <- still locked" : "");
    }
}
```

</details>

`try_paths()`는 정상 값, 배열이 가득 찬 경우, 음수를 차례로 넣습니다. `+lock`은 잡은 것, `-lock`은 놓은 것입니다.

```text
$ clang++ -std=c++17 -Wall -Wextra manual.cpp -o manual && ./manual
stored : +lock -lock
full   : +lock -lock
bad    : +lock   <- still locked
```

범인은 새로 넣은 줄입니다. 센서가 멀쩡한 동안에는 아무 문제도 보이지 않습니다. 증상은 잘못된 `return`이 아니라 그다음에 mutex를 잡으려는 곳에서 나타납니다. 다른 태스크일 수도 있고, 이 함수를 다시 부른 같은 태스크일 수도 있습니다. `osMutexRelease()` 한 줄을 더하면 지금은 고쳐집니다. C라면 정리 코드를 함수 끝의 레이블 하나에 모아 `goto`로 보내는 방법도 있습니다. 어느 쪽이든 다음에 `return`을 추가하는 사람이 그 약속을 기억해야 합니다.

C++에서는 이 약속을 타입에 적어 둘 수 있습니다. 생성자에서 자원을 잡고 소멸자에서 놓는 방법이며, **RAII**(Resource Acquisition Is Initialization)라고 부릅니다. 객체가 살아 있는 동안이 곧 자원을 쥔 동안입니다.

## RAII 패턴 1 — Mutex Lock

```cpp title="mutex_lock.h"
#pragma once
#include "cmsis_os2.h"
class MutexLock {
public:
    explicit MutexLock(osMutexId_t m)
        : mutex_(m), locked_(osMutexAcquire(m, osWaitForever) == osOK) {}
    ~MutexLock() {
        if (locked_) osMutexRelease(mutex_);
    }
    bool owns_lock() const noexcept { return locked_; }

    MutexLock(const MutexLock&) = delete;        // one lock, one owner
    MutexLock& operator=(const MutexLock&) = delete;

private:
    osMutexId_t mutex_;
    bool locked_;
};
```

함수에는 잡는 줄만 남습니다.

```cpp title="raii.cpp"
#include "try_paths.h"
#include "mutex_lock.h"

bool add_sample(int raw) {
    MutexLock lock(log_mutex);
    if (!lock.owns_lock()) return false;
    if (raw < 0) return false;
    if (count == kCapacity) return false;
    samples[count++] = raw;
    return true;
}
int main() {
    try_paths(add_sample);
    log_mutex = nullptr;                         // as if osMutexNew() had not run yet
    std::printf("no mutex:");
    add_sample(23);
    std::printf("\n");
}
```

```text
$ clang++ -std=c++17 -Wall -Wextra raii.cpp -o raii && ./raii
stored : +lock -lock
full   : +lock -lock
bad    : +lock -lock
no mutex: lock-failed
```

음수가 들어온 경로에서도 `-lock`이 나왔습니다. 함수에서 `osMutexRelease()`를 지웠는데도 세 경로가 모두 놓습니다. 앞으로 `return`을 더 넣어도 마찬가지입니다.

마지막 줄은 **잡지 못한 경우**입니다. 실제 [`osMutexAcquire()`](https://arm-software.github.io/CMSIS_6/latest/RTOS2/group__CMSIS__RTOS__MutexMgmt.html)도 mutex를 만들기 전이라 ID가 `NULL`이면 `osErrorParameter`를 돌려줍니다. 그래서 `MutexLock`은 두 가지를 지킵니다.

- **성공했을 때만 놓습니다.** `locked_`가 거짓이면 소멸자는 아무 일도 하지 않습니다.
- **실패를 부른 쪽에 알립니다.** `owns_lock()`을 확인하지 않으면 보호받지 못한 채 배열을 고치게 됩니다. RAII는 놓는 일을 맡아 줄 뿐, 잡는 데 성공했는지는 대신 확인해 주지 않습니다.

놓는 일도 실패할 수 있습니다. 이 클래스는 `osMutexRelease()`의 반환값을 버리므로, 제품에서는 소멸자 안에서 오류를 기록해 둡니다. 또 `osMutexAcquire()`와 `osMutexRelease()`는 인터럽트 핸들러에서 부를 수 없습니다. 부르면 `osErrorISR`이 돌아옵니다.

표준 라이브러리에는 블록 끝에서 잠금을 놓는 `std::lock_guard`와 C++17의 `std::scoped_lock`이 있습니다. 둘은 `owns_lock()`이 없고, `lock()`이 돌아왔으면 잠근 것으로 봅니다. Arm GNU Toolchain 14.2.Rel1의 베어메탈용 라이브러리에는 `std::scoped_lock`이 없어 `std::lock_guard`를 씁니다. RTOS mutex에 연결하는 방법은 [Part 2-02](/blog/embedded/embedded-cpp/part2-02-raii-patterns#stdmutex가-없는-툴체인에서-rtos-잠금-쓰기)에 있습니다.

### 소멸자가 불리는 때와 불리지 않는 때

제목의 "보장"에는 범위가 있습니다. [표준 초안](https://eel.is/c++draft/stmt.jump.general)은 블록을 어떻게 벗어나든 그 안에서 만든 지역 객체를 만든 순서의 반대로 소멸시킨다고 정합니다. 블록을 벗어나지 않고 프로그램이 끝나면 이 규칙이 적용되지 않습니다.

| 벗어나는 방법 | 지역 객체 | `static` 객체 |
| --- | --- | --- |
| `return`, `break`, 블록의 끝 | 소멸합니다 | 남아 있습니다 |
| 바깥에서 `catch`하는 예외 | 소멸합니다 | 남아 있습니다 |
| 아무도 `catch`하지 않는 예외 | [구현에 따라 다릅니다](https://eel.is/c++draft/except.terminate) | 소멸하지 않습니다 |
| `main`의 `return` | 소멸합니다 | PC에서는 소멸합니다. 펌웨어는 아래를 봅니다 |
| `exit()` | [소멸하지 않습니다](https://eel.is/c++draft/support.start.term) | PC에서는 소멸합니다. 펌웨어는 아래를 봅니다 |
| `abort()`, `_Exit()` | 소멸하지 않습니다 | 소멸하지 않습니다 |
| 리셋, 전원 차단, 끝나지 않는 `main` | 소멸하지 않습니다 | 소멸하지 않습니다 |

펌웨어에서 `static` 객체의 소멸자가 도는지는 스타트업과 라이브러리에 달려 있습니다. ST의 STM32F407용 스타트업은 `main`이 돌아와도 `exit()`를 부르지 않고, newlib-nano는 `exit()`를 불러도 전역 객체의 소멸자를 부르지 않을 수 있습니다([Part 1-03](/blog/embedded/embedded-cpp/part1-03-runtime-requirements#부트-시퀀스--무엇이-언제-실행되는가)).

펌웨어에서는 마지막 줄이 중요합니다. 모터를 멈추거나 히터를 끄는 일을 `main`의 지역 객체나 전역 객체의 소멸자에만 맡기면, 워치독 리셋이 걸렸을 때 그 코드는 실행되지 않습니다. 이런 정지 동작은 하드웨어의 안전 상태나 오류 핸들러에 따로 둡니다. `longjmp()`나 태스크 강제 종료처럼 실행 중에 소멸자를 건너뛰는 경우는 [Part 2-02](/blog/embedded/embedded-cpp/part2-02-raii-patterns#소멸자가-돌지-않는-경우)에서 실험합니다.

생성자가 끝까지 가지 못한 객체도 소멸자가 불리지 않습니다. 생성자에서 자원을 둘 잡다가 두 번째에서 예외가 나면 첫 번째는 남습니다. 자원마다 클래스를 하나씩 두고 멤버로 넣으면 이 문제를 피할 수 있습니다. 바깥 객체의 생성자가 실패해도 이미 만들어진 멤버의 소멸자는 불리기 때문입니다.

이제 같은 모양을 다른 자원에 씁니다. 자원마다 **소멸자가 알아야 할 것이 하나씩 늘어납니다.**

## RAII 패턴 2 — Peripheral

UART를 쓸 때만 켜서 전력을 아끼는 경우입니다. STM32F407의 레지스터 이름을 썼습니다.

```cpp
class UartGuard {
public:
    UartGuard() {
        RCC->APB1ENR |= RCC_APB1ENR_USART2EN;            // clock first
        (void)RCC->APB1ENR;                              // let the clock enable take effect
        USART2->CR1 |= USART_CR1_UE | USART_CR1_TE;      // USART and its transmitter
    }
    ~UartGuard() {
        while (!(USART2->SR & USART_SR_TC)) {}           // the last bit must leave before power-off
        USART2->CR1 &= ~(USART_CR1_UE | USART_CR1_TE);
        RCC->APB1ENR &= ~RCC_APB1ENR_USART2EN;
    }
    UartGuard(const UartGuard&) = delete;
    UartGuard& operator=(const UartGuard&) = delete;
};

void send(char c) {
    while (!(USART2->SR & USART_SR_TXE)) {}
    USART2->DR = c;
}
void log_data() {
    UartGuard uart;
    send('A');
    send('B');
}
```

`TE`(Transmitter Enable)까지 켜야 문자가 나갑니다. 핀과 baud 설정, 제한 시간은 뺐으므로 그대로 쓰는 드라이버는 아닙니다.

여기서 소멸자가 알아야 할 것은 **마지막 글자가 아직 나가는 중일 수 있다**는 사실입니다. `DR`에 쓰고 곧바로 UART를 끄면 그 글자가 깨질 수 있습니다. 그래서 소멸자가 전송 완료를 뜻하는 `TC`를 기다린 뒤 끕니다. STM32F407의 참조 매뉴얼(RM0090)도 UART를 끄기 전에 이 비트를 기다리라고 합니다. 이 기다림을 `log_data()`의 끝에 적으면 중간에 넣은 `return`이 건너뜁니다. 처음의 mutex와 같은 버그입니다.

이 클래스는 USART2를 혼자 쓴다고 가정합니다. 다른 코드가 이미 켜 둔 장치라면 소멸자가 남의 것을 끕니다. 여럿이 나눠 쓰는 방법은 [Part 2-02](/blog/embedded/embedded-cpp/part2-02-raii-patterns#전원을-혼자-쓰지-않는다면)에서 다룹니다.

## RAII 패턴 3 — Critical Section (Interrupt Disable)

인터럽트 핸들러와 변수를 나눠 쓸 때는 mutex를 쓸 수 없으므로 잠깐 인터럽트를 막습니다. 이 구간을 임계 구역(critical section)이라고 합니다. Cortex-M의 `PRIMASK`가 1이면 우선순위를 바꿀 수 있는 인터럽트가 모두 막힙니다.

```cpp
class InterruptGuard {
public:
    InterruptGuard() : prev_(__get_PRIMASK()) { __disable_irq(); }
    ~InterruptGuard() { __set_PRIMASK(prev_); }  // back to what it was, not simply "on"

    InterruptGuard(const InterruptGuard&) = delete;
    InterruptGuard& operator=(const InterruptGuard&) = delete;

private:
    std::uint32_t prev_;
};

void shared_raii() {
    InterruptGuard guard;
    counter = counter + 1;
    if (counter > kLimit) return;
}
```

여기서 소멸자가 알아야 할 것은 **들어오기 전 상태**입니다. 이미 막혀 있는 곳에서 `shared_raii()`를 불렀는데 소멸자가 무조건 인터럽트를 켜면, 바깥 임계 구역이 끝나기도 전에 핸들러가 끼어듭니다. 그래서 `PRIMASK`를 저장했다가 그 값으로 되돌립니다.

막는 범위도 확인합니다. `PRIMASK`는 지금 코어의 인터럽트만 막습니다. NMI와 HardFault, 다른 코어, DMA는 계속 움직입니다. FreeRTOS의 Cortex-M4 포트는 임계 구역에 `PRIMASK` 대신 `BASEPRI`를 써서 정해 둔 우선순위까지만 막습니다. FreeRTOS 태스크에서는 이 클래스 대신 `taskENTER_CRITICAL()`과 `taskEXIT_CRITICAL()`을 짝지어 씁니다.

### 손으로 쓴 코드보다 비싼가

`return`마다 `PRIMASK`를 손으로 되돌리는 `shared_manual()`을 만들어 컴파일 결과를 비교했습니다.

<details>
<summary>전체 파일: guard.cpp</summary>

```cpp title="guard.cpp"
#include <cstdint>
// Same instructions as the CMSIS functions of these names; use the device header in firmware.
static inline std::uint32_t __get_PRIMASK() {
    std::uint32_t v; __asm volatile("mrs %0, primask" : "=r"(v)); return v;
}
static inline void __set_PRIMASK(std::uint32_t v) {
    __asm volatile("msr primask, %0" :: "r"(v) : "memory");
}
static inline void __disable_irq() { __asm volatile("cpsid i" ::: "memory"); }

constexpr std::uint32_t kLimit = 100;
volatile std::uint32_t counter;                  // also written by an interrupt handler

void shared_manual() {
    std::uint32_t prev = __get_PRIMASK();
    __disable_irq();
    counter = counter + 1;
    if (counter > kLimit) {
        __set_PRIMASK(prev);
        return;
    }
    __set_PRIMASK(prev);
}

class InterruptGuard {
public:
    InterruptGuard() : prev_(__get_PRIMASK()) { __disable_irq(); }
    ~InterruptGuard() { __set_PRIMASK(prev_); }  // back to what it was, not simply "on"

    InterruptGuard(const InterruptGuard&) = delete;
    InterruptGuard& operator=(const InterruptGuard&) = delete;

private:
    std::uint32_t prev_;
};

void shared_raii() {
    InterruptGuard guard;
    counter = counter + 1;
    if (counter > kLimit) return;
}
```

</details>

```text
$ arm-none-eabi-g++ -std=c++17 -mcpu=cortex-m4 -mthumb -Os -fno-exceptions -c guard.cpp
$ arm-none-eabi-objdump -d --no-show-raw-insn guard.o
...
0000001c <_Z11shared_raiiv>:
  1c:	mrs	r1, PRIMASK
  20:	cpsid	i
  22:	ldr	r3, [pc, #16]	@ (34 <_Z11shared_raiiv+0x18>)
  24:	ldr	r2, [r3, #0]
  26:	adds	r2, #1
  28:	str	r2, [r3, #0]
  2a:	ldr	r3, [r3, #0]
  2c:	msr	PRIMASK, r1
  30:	bx	lr
...
```

Arm GNU Toolchain 14.2.Rel1에서 두 함수는 명령이 모두 같고 크기도 28바이트로 같았습니다. 소멸자는 함수 호출이 아니라 `msr PRIMASK, r1` 한 명령이 됐습니다. `if`의 두 경로가 똑같이 끝나므로 컴파일러가 분기도 없앴습니다. 최적화를 끄면 이렇게 되지 않으므로, 크기가 중요한 함수는 실제 빌드 옵션으로 같은 비교를 합니다.

## RAII 패턴 4 — Pool Allocator Handle

메모리 풀은 같은 크기의 블록을 미리 만들어 두고 빌려주는 창고입니다. 풀에서 꺼낸 블록은 함수 밖으로 넘길 때가 많습니다. 복사하면 주인이 둘이 되므로, 새 핸들에 넘기고 원래 핸들은 비웁니다. 이것을 이동(move)이라고 합니다. 여기서 소멸자가 알아야 할 것은 **아직 내가 주인인지**입니다.

아래에서 `PoolHandle&&`를 받는 두 함수가 이동을 맡습니다. `std::exchange(other.block_, nullptr)`은 원래 값을 꺼내면서 그 자리에 `nullptr`을 넣습니다. `noexcept`를 붙이는 이유는 [뒤에서](#이동에는-noexcept를-붙입니다) 봅니다.

```cpp
class PoolHandle {
public:
    PoolHandle(Pool* p, void* block) : pool_(p), block_(block) {}
    ~PoolHandle() {
        if (block_) pool_->free(block_);
    }

    PoolHandle(PoolHandle&& other) noexcept
        : pool_(other.pool_), block_(std::exchange(other.block_, nullptr)) {}
    PoolHandle& operator=(PoolHandle&& other) noexcept {
        if (this != &other) {
            if (block_) pool_->free(block_);     // give back what this handle held
            pool_ = other.pool_;
            block_ = std::exchange(other.block_, nullptr);
        }
        return *this;
    }
    PoolHandle(const PoolHandle&) = delete;
    PoolHandle& operator=(const PoolHandle&) = delete;

    void* get() const { return block_; }

private:
    Pool* pool_;
    void* block_;
};
```

다른 핸들로 옮기면(`std::move`) 원본의 `block_`은 `nullptr`이 됩니다. 원본의 소멸자도 나중에 불리지만 `if (block_)`에서 걸러져 블록을 두 번 돌려주지 않습니다. 이미 블록을 쥔 핸들에 대입하면 쥐고 있던 것부터 돌려줍니다. `Pool`은 `free(void*)`를 가진 풀이라고 가정했습니다. [Part 3-03](/blog/embedded/embedded-cpp/part3-03-pool-allocator)에서 만드는 풀은 해제 함수가 `deallocate(T*)`이므로 그 이름과 타입에 맞춰 고칩니다.

## RAII 패턴 5 — DMA Channel

DMA(Direct Memory Access) 채널도 수가 정해진 자원이라 같은 모양으로 묶고 싶어집니다. 그런데 DMA는 함수가 끝나도 계속 메모리에 씁니다. 채널 번호만 돌려주는 소멸자로는 부족하고, 아래 조건을 모두 지켜야 합니다.

- 소멸자가 전송을 멈추고, 정말 멈췄는지 확인한 다음 채널을 놓습니다.
- 버퍼는 그때까지 살아 있어야 합니다. 버퍼를 채널보다 먼저 만들면 소멸 순서가 맞습니다.
- 멈추기를 기다리는 시간에 상한을 둡니다. 상한을 넘겼을 때 버퍼를 돌려줄지도 정해 둡니다.

멈추는 순서는 MCU마다 다릅니다. 동작하는 예제는 [다음 글의 DMA 절](/blog/embedded/embedded-cpp/part2-02-raii-patterns#dma는-함수가-끝난-줄-모릅니다)에 있습니다.

## 복사와 이동을 정하는 규칙 — Rule of Three/Five/Zero

자원 번호나 포인터를 멤버로 둔 클래스를 복사하면 기본 동작은 그 값만 복사합니다. 두 객체가 같은 자원을 가리키므로 해제도 두 번 일어납니다. 그래서 소멸자에서 자원을 직접 놓는 클래스는 복사와 이동을 어떻게 할지 적어야 합니다.

| 규칙 | 뜻 | 이 글의 예 |
| --- | --- | --- |
| Rule of Three | 소멸자, 복사 생성자, 복사 대입 가운데 하나를 적었다면 나머지도 정합니다. | `MutexLock`은 복사 두 가지를 `= delete`합니다. |
| Rule of Five | 이동 생성자와 이동 대입까지 함께 정합니다. | `PoolHandle`은 복사를 막고 이동을 구현합니다. |
| [Rule of Zero](https://isocpp.github.io/CppCoreGuidelines/CppCoreGuidelines#rc-zero) | 자원을 `std::unique_ptr`이나 `PoolHandle` 같은 멤버에 맡기고 다섯 가지를 아무것도 적지 않습니다. | `PoolHandle`을 멤버로 둔 클래스 |

다섯을 모두 구현하라는 뜻은 아닙니다. 막는 것도 정하는 것입니다. 새 클래스는 Rule of Zero로 시작하고, 자원을 직접 쥐는 작은 클래스에만 나머지 규칙을 씁니다.

### 이동에는 `noexcept`를 붙입니다

[C++ Core Guidelines C.66](https://isocpp.github.io/CppCoreGuidelines/CppCoreGuidelines#rc-move-noexcept)은 이동 연산에 `noexcept`를 붙이라고 권합니다. `std::vector`가 공간을 늘릴 때 차이가 드러납니다. 복사와 이동 횟수를 세는 원소를 다섯 개 넣었습니다.

<details>
<summary>전체 파일: vector-move.cpp</summary>

```cpp title="vector-move.cpp"
#include <cstdio>
#include <vector>
template <bool NoThrow> struct Item {
    static inline int copies = 0, moves = 0;
    Item() = default;
    Item(const Item&) { ++copies; }
    Item(Item&&) noexcept(NoThrow) { ++moves; }
};
template <bool NoThrow> void fill(const char* name) {
    std::vector<Item<NoThrow>> v;
    for (int i = 0; i < 5; ++i) v.emplace_back();
    std::printf("%-18s copies=%d moves=%d\n", name, Item<NoThrow>::copies, Item<NoThrow>::moves);
}
int main() { fill<true>("move noexcept"); fill<false>("move may throw"); }
```

</details>

```text
$ g++-16 -std=c++17 vector-move.cpp -o vector-move && ./vector-move
move noexcept      copies=0 moves=7
move may throw     copies=7 moves=0
```

공간이 1, 2, 4, 8로 늘면서 기존 원소를 1 + 2 + 4 = 7번 옮겼습니다. 이동 중에 예외가 날 수 있으면 원래 상태로 되돌릴 수 없으므로, `vector`는 복사할 수 있는 원소라면 복사를 고릅니다. `PoolHandle`처럼 복사를 막은 타입은 그래도 이동하지만, 이동에서 예외가 나면 `vector`의 내용이 보존된다는 보장이 없습니다.

## 자주 보는 함정과 안티패턴

### 1. 소멸자에서 예외

소멸자는 따로 적지 않으면 대개 `noexcept`입니다. 여기서 던진 예외는 바깥 `catch`에 닿지 못하고 `std::terminate`로 끝납니다. 예외를 던질 수 있다고 적은 소멸자를 가진 멤버나 기반 클래스가 있을 때만 달라집니다.

```cpp
struct Closer { ~Closer() { throw 1; } };      // Bad
int main() { try { Closer c; } catch (int) {} }
```

g++-16은 `'throw' will always call 'terminate'`라고 경고했고, 실행하면 종료 코드 134로 끝났습니다. 정리에 실패하면 소멸자 안에서 기록하고, 부른 쪽이 결과를 알아야 하면 `bool close()` 같은 함수를 따로 둡니다. `-fno-exceptions`로 빌드하면 `throw` 자체가 컴파일되지 않습니다([Part 1-01](/blog/embedded/embedded-cpp/part1-01-cpp-vs-c#1-예외-처리)).

### 2. Copy 허용

`MutexLock`에서 `= delete` 두 줄을 빼면 어떻게 될까요?

```cpp title="copy.cpp"
#include "cmsis_os2.h"
struct CopyableLock {                            // Bad: the compiler writes a copy constructor
    osMutexId_t mutex;
    explicit CopyableLock(osMutexId_t m) : mutex(m) { osMutexAcquire(m, osWaitForever); }
    ~CopyableLock() { osMutexRelease(mutex); }
};
int held = 0;
void check(CopyableLock) {}                      // takes a copy by value
int main() {
    CopyableLock lock(&held);
    check(lock);
    std::printf(" [still in the protected code, held=%d]", held);
}
```

```text
$ clang++ -std=c++17 -Wall -Wextra copy.cpp -o copy && ./copy
 +lock -lock [still in the protected code, held=0] release-refused
```

경고도 없이 컴파일됩니다. `check()`가 받은 복사본이 먼저 소멸하면서 mutex를 놓았고, **원본은 자기가 잠근 줄 아는 채로 보호 없이 계속 실행됩니다.** 마지막의 `release-refused`는 원본이 두 번째로 놓으려다 거절된 것입니다. CMSIS-RTOS2에서도 태스크(문서의 표현은 thread)가 쥐지 않은 mutex를 놓으면 `osErrorResource`가 돌아옵니다. mutex의 주인은 객체가 아니라 잡은 태스크이므로, 다른 태스크가 대신 놓아도 같은 오류가 납니다. 두 줄을 넣어 두면 `check(lock)`에서 컴파일이 멈춥니다.

### 3. 전역 RAII로 long-lived 자원

```cpp
static MutexLock g_lock(some_mutex);   // Bad: tries to lock before main, never releases
```

`main`이 끝나지 않는 펌웨어에서는 이 잠금을 놓을 시점이 없습니다. 잡는 것부터 문제입니다. GNU/newlib 스타트업에서는 이 생성자가 `main`보다 먼저 돕니다. CMSIS-RTOS2는 [`osKernelInitialize()`가 성공하기 전에](https://arm-software.github.io/CMSIS_6/latest/RTOS2/group__CMSIS__RTOS__KernelCtrl.html) `osMutexAcquire()`를 부르는 것을 허용하지 않습니다. `some_mutex`를 `main`에서 만든다면 아직 유효한 ID도 없어, 잠기지 않은 채 지나갈 수 있습니다. 전역 생성자가 불리는 순서는 [스타트업 코드](/blog/embedded/embedded-cpp/part1-06-startup-code)에서 확인합니다.

### 4. Constructor에서 실패

생성자는 값을 반환할 수 없습니다. `-fno-exceptions`라면 예외로 알릴 수도 없습니다. `MutexLock`처럼 상태를 멤버에 남기면 부른 쪽이 확인을 잊을 수 있습니다. 생성자를 감추고 **성공했을 때만 객체를 돌려주는 함수**를 두면 실패한 객체가 아예 생기지 않습니다.

```cpp title="uart_open.cpp"
#include <cstdio>
#include <optional>
#include <utility>
int init_uart(int baud) { std::printf(" init"); return baud > 0 ? 0 : -1; }
void stop_uart() { std::printf(" stop"); }

class Uart {
public:
    static std::optional<Uart> open(int baud) {
        if (init_uart(baud) < 0) return std::nullopt;
        return Uart{};
    }
    Uart(Uart&& other) noexcept : owns_(std::exchange(other.owns_, false)) {}
    Uart& operator=(Uart&&) = delete;
    ~Uart() { if (owns_) stop_uart(); }

private:
    Uart() = default;                            // only open() can make one
    bool owns_ = true;
};

void report(int baud) {
    auto uart = Uart::open(baud);
    std::printf(uart ? " use" : " skip");
}
int main() {
    std::printf("115200:"); report(115200);
    std::printf("\n0     :"); report(0);
    std::printf("\n");
}
```

```text
$ clang++ -std=c++17 -Wall -Wextra -fno-exceptions uart_open.cpp -o uart_open && ./uart_open
115200: init use stop
0     : init skip
```

성공한 쪽은 한 번 켜고 한 번 껐고, 실패한 쪽은 끄지 않았습니다. `optional`에 담으면서 객체가 한 번 이동하므로, 이동한 원본이 장치를 끄지 않도록 `owns_`를 넘깁니다.

### 5. Move 후 사용

```cpp
PoolHandle a(&pool, block);
PoolHandle b = std::move(a);
use(a.get());                          // Bad: a.get() is nullptr now
```

옮긴 뒤에도 `a`는 사라지지 않습니다. `PoolHandle`은 이때 `get()`이 `nullptr`을 돌려준다고 정해 두었습니다. 직접 만드는 클래스에도 옮긴 뒤 무엇을 해도 되는지 정하고, 소멸과 다시 대입하는 일은 늘 안전하게 만듭니다.

### 6. RAII 객체의 scope가 너무 작음

```cpp
{
    MutexLock lock(log_mutex);
    count = 0;
}                                      // released here
samples[0] = 0;                        // Bad: not protected
```

소멸자는 가장 가까운 닫는 중괄호에서 불립니다. 함께 바뀌어야 하는 `count`와 `samples`를 같은 블록에 둡니다. 반대로 블록이 너무 크면 출력이나 통신처럼 오래 걸리는 일을 하는 동안에도 잠금을 쥐고 있습니다. 중괄호를 하나 더 써서 필요한 줄만 감쌉니다.

## RAII vs `defer` — 다른 언어와의 비교

Go의 `defer f.Close()`와 Java의 `try (var f = ...)`도 함수나 블록을 벗어날 때 정리해 줍니다. 다만 쓰는 쪽이 매번 적어야 하므로, 빠뜨리면 앞의 `return`과 같은 문제가 생깁니다. C++에서는 정리하는 방법을 타입에 한 번 적고, `std::ifstream f("data.bin");`처럼 객체를 만들기만 하면 됩니다. 대신 코드만 봐서는 정리가 일어나는 줄이 보이지 않으므로, 블록의 끝이 어디인지 의식하고 읽어야 합니다.

## 내 코드에 적용하는 순서

1. `Acquire`, `lock`, `disable`, `alloc`, `Enable`을 검색하고, 짝이 되는 해제가 `return`마다 있는지 셉니다. 빠진 `return`이 있으면 그 함수가 이미 버그이므로 먼저 고칩니다. 그다음 해제가 여러 번 적힌 함수를 바꿉니다.
2. 잡는 데 실패할 수 있으면 부른 쪽이 알 방법을 정합니다. 잠금은 `owns_lock()`을, 장치는 `open()`을 씁니다.
3. 소멸자가 되돌릴 것이 "끄기"인지 "들어오기 전 상태"인지 구분합니다. 여럿이 쓰거나 겹쳐 부를 수 있으면 이전 상태를 저장합니다.
4. 복사를 막습니다. 함수 밖으로 넘겨야 할 때만 이동을 구현합니다.
5. 함수가 끝나도 계속되는 하드웨어 동작이 있으면, 소멸자가 그것을 멈추고 확인하게 합니다.
6. 리셋이나 멈춘 `main`에서도 꼭 일어나야 하는 정리는 소멸자 말고 다른 곳에도 둡니다.

## 정리

- 처음의 버그는 나중에 추가한 `return` 하나였습니다. 정리를 소멸자로 옮기면 어느 `return`으로 나가도 잠금을 놓습니다.
- 소멸자는 블록을 벗어날 때 불립니다. `exit()`, `abort()`, 리셋에서는 지역 객체의 소멸자가 불리지 않습니다.
- 잡는 데 성공했는지는 직접 확인합니다. 성공했을 때만 놓게 만듭니다.
- 자원을 쥔 클래스는 복사를 막고, 넘겨야 할 때만 `noexcept` 이동을 둡니다.
- `InterruptGuard`는 `-Os`에서 손으로 쓴 코드와 같은 명령이 됐습니다.

여기까지는 자원이 하나일 때의 이야기입니다. 자원이 여럿이면 모두 풀리는데도 순서가 틀릴 수 있습니다.

## 관련 항목

- [Part 3-05: No-Exception 설계](/blog/embedded/embedded-cpp/part3-05-no-exception-design) — `open()`처럼 실패를 값으로 돌려주는 설계를 더 자세히 다룹니다.
- [Part 3-09: 스마트 포인터 선택](/blog/embedded/embedded-cpp/part3-09-smart-pointer-choice) — 버퍼의 주인이 하나인지 여럿인지에 따라 `unique_ptr`과 `shared_ptr`을 고릅니다.

## 다음 글

[Part 2-02: RAII 실전 패턴](/blog/embedded/embedded-cpp/part2-02-raii-patterns) — 자원이 모두 풀리는데도 순서가 틀리는 함수를 고치면서 `std::lock_guard`, `std::unique_ptr` 커스텀 deleter, `ScopeGuard`를 씁니다.
