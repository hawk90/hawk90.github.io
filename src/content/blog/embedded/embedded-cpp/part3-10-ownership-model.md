---
title: "임베디드 C++ 소유권 모델 — single·shared·borrow 패턴"
slug: "embedded/embedded-cpp/part3-10-ownership-model"
date: 2026-04-30T09:28:00
description: "센서 태스크가 로그 태스크에 넘긴 메시지를 큐가 꽉 찰 때와 멈출 때 누가 돌려주는지, 객체가 먼저 사라질 때 콜백 등록은 누가 푸는지를 타입에 적고, 남는 실수는 FreeRTOS 실험과 sanitizer로 찾습니다."
series: "Embedded C++ for Real Systems"
seriesOrder: 28
tags: [cpp, embedded, ownership, lifetime, reference, design]
type: tech
topics: ["embedded"]
---

## 한 줄 요약

> **돌려줄 사람을 타입에 적으면 전송에 실패한 버퍼도 저절로 돌아갑니다.** 다만 그 타입은 RTOS 큐 안까지 따라가지 못하고, 빌려준 참조가 언제까지 쓰이는지도 모릅니다. 그 두 곳은 코드 한 곳에 가두고 개수를 세어 확인합니다.

## 어떤 문제를 푸는가

센서 태스크가 64바이트짜리 메시지를 채워 로그 태스크에 넘깁니다. 메시지는 힙이 아니라 슬롯이 네 개인 풀에서 꺼냅니다. 큐에는 메시지의 주소만 넣고, 다 쓴 쪽이 슬롯을 풀에 돌려줍니다.

```cpp title="raw.cpp"
#include "scenario.h"

StaticQueue_t control;
uint8_t storage[2 * sizeof(Message*)];               // room for two pointers
QueueHandle_t queue = xQueueCreateStatic(2, sizeof(Message*), storage, &control);

void send_reading(uint32_t seq) {
    Message* m = pool_take();
    if (!m) { note(" noslot", seq); return; }
    read_sensor(*m, seq);
    if (xQueueSend(queue, &m, 0) == pdPASS) note(" sent", seq);
    else note(" full", seq);
#ifdef GIVE_ALWAYS
    pool_give(m);
#endif
}
void log_one() {
    Message* m;
    if (xQueueReceive(queue, &m, 5) != pdPASS) return;
    flash_write(*m);
    pool_give(m);
}
void shut_down() {
    note(" left", uxQueueMessagesWaiting(queue));
    vQueueDelete(queue);
}
```

`m`을 누가 돌려주는지는 이 코드 어디에도 적혀 있지 않습니다. 받은 쪽이 돌려준다는 것은 `log_one()`을 읽어야 알 수 있고, 큐가 꽉 차서 보내지 못한 메시지는 어떻게 되는지 아무도 말하지 않습니다. QEMU의 Cortex-M4 보드에서 FreeRTOS V11.2.0으로 돌린 결과입니다. 숫자를 붙인 단어는 메시지 번호이고, 읽는 법은 [실험 준비](#실험-준비)에 있습니다.

```text
$ ./tasks.sh raw.cpp
 sent1 sent2 sent3 log1 sent4 full5 noslot6 noslot7 log2 sent8 noslot9 log3 left2
taken=6
refused returns=0
read after return=0
never returned=3
exit=1
```

메시지 5는 큐가 꽉 차서 보내지 못했고(`full5`), 그 슬롯은 영영 돌아오지 않았습니다. 슬롯이 넷에서 셋으로 줄자 곧바로 6, 7, 9번은 꺼낼 슬롯이 없었습니다(`noslot`). 끝날 때 큐에 남은 두 개(`left2`)까지 합쳐 세 개를 잃었습니다. 이 작은 프로그램은 슬롯이 셋으로 줄면 큐가 다시 꽉 차지 못해 누수가 여기서 멈추지만, 측정값은 계속 빠집니다. 여러 곳이 한 풀을 나눠 쓰는 펌웨어라면 전송에 실패할 때마다 하나씩 사라져 풀이 바닥날 수 있습니다. 컴파일러는 `-Wall -Wextra`로도 `raw.cpp`에 아무 말도 하지 않습니다.

이 글의 질문은 이것입니다. **큐가 꽉 찼을 때와 받는 쪽이 멈출 때 이 슬롯은 누가 돌려주고, 콜백을 등록한 객체가 먼저 사라질 때 등록은 누가 푸는가. 그 답을 어떻게 적어야 컴파일러가 틀린 코드를 막는가.**

어떤 스마트 포인터를 쓸지는 [Part 3-09](/blog/embedded/embedded-cpp/part3-09-smart-pointer-choice)에서, 풀을 빠르게 만드는 방법은 [Part 3-03](/blog/embedded/embedded-cpp/part3-03-pool-allocator)에서 다뤘습니다. 여기서는 꺼낸 슬롯을 넘기고 빌려주는 약속을 봅니다. 이미 있는 코드를 고치러 왔다면 [적용하는 순서](#내-코드에-적용하는-순서)로 건너가도 됩니다.

## 실험 준비

보드 실험의 준비물은 [Part 1-03의 실험 준비](/blog/embedded/embedded-cpp/part1-03-runtime-requirements#실험-준비)와 같습니다. Arm GNU Toolchain 14.2.Rel1(GCC 14.2.1)을 `PATH` 앞에 두고 QEMU 11.2.0의 Cortex-M4 보드에서 실행합니다. 새 폴더에 다음을 모읍니다.

- Part 1-03의 `board.h`, `board.cpp`, `port.cpp`, `run.sh`
- [Part 1-07](/blog/embedded/embedded-cpp/part1-07-linker-scripts#링커-스크립트-예시--sram과-ccm을-분리하기)의 `memory.ld`
- [Part 2-02](/blog/embedded/embedded-cpp/part2-02-raii-patterns#소멸자가-돌지-않는-경우)의 `FreeRTOSConfig.h`, `rtos.sh`와 그 글의 `curl` 명령으로 받는 FreeRTOS V11.2.0
- 이 글의 파일. `chmod +x *.sh`를 한 번 실행합니다.

`tasks.sh`는 빌드한 뒤, 실행한 명령 수로 시간을 세는 QEMU에서 돌립니다. `-icount`가 없으면 PC가 바쁠 때 태스크의 순서가 조금씩 달라집니다.

```bash title="tasks.sh"
#!/bin/bash
# usage: ./tasks.sh source.cpp [options]             rtos.sh, then a run with a repeatable clock
./rtos.sh "$@" > build.log 2>&1 || { cat build.log; exit 1; }
qemu-system-arm -M netduinoplus2 -nographic -icount shift=3 \
  -semihosting-config enable=on,target=native -kernel out.elf
echo "exit=$?"
```

PC에서 하는 실험은 Clang을 씁니다. 출력은 Homebrew Clang 23.1.8의 것입니다. `pool.h`는 두 곳에서 같이 쓰도록 `HOST`가 정의되면 FreeRTOS의 임계 구역 대신 `std::mutex`로 잠급니다.

<details>
<summary>풀과 태스크 세 개: pool.h, scenario.h</summary>

`pool.h`는 이 실험을 위한 작은 풀입니다. 슬롯마다 사용 중 표시를 두고, 돌려받은 슬롯을 `0xDD`로 채우며, 말이 안 되는 반납을 거절하고 셉니다. `POISON`은 [도구를 다루는 절](#타입이-못-막는-것은-도구로-찾습니다)에서 설명합니다.

```cpp title="pool.h"
#pragma once
#include <stdint.h>
#include <string.h>
#ifdef HOST                                          // PC experiments with the sanitizers
#include <mutex>
inline std::mutex pool_mutex;
struct PoolLock { std::lock_guard<std::mutex> guard{pool_mutex}; };
#else                                                // tasks only, never from an interrupt
#include "FreeRTOS.h"
#include "task.h"
struct PoolLock { PoolLock() { taskENTER_CRITICAL(); } ~PoolLock() { taskEXIT_CRITICAL(); } };
#endif
#ifdef POISON
#include <sanitizer/asan_interface.h>
#else
#define ASAN_POISON_MEMORY_REGION(p, n) ((void)0)
#define ASAN_UNPOISON_MEMORY_REGION(p, n) ((void)0)
#endif

struct Message { uint32_t seq; int16_t samples[30]; };   // 64 bytes
constexpr uint32_t kReturned = 0xDDDDDDDD;               // what a returned slot is filled with

struct Pool {
    alignas(8) Message slots[4];
    bool used[4];
    uint32_t taken, refused;                             // refused: returns that made no sense
};
inline Pool pool;

inline Message* pool_take() {                            // nullptr when all four are out
    PoolLock lock;
    for (int i = 0; i < 4; ++i)
        if (!pool.used[i]) {
            pool.used[i] = true;
            ++pool.taken;
            ASAN_UNPOISON_MEMORY_REGION(&pool.slots[i], sizeof(Message));
            return &pool.slots[i];
        }
    return nullptr;
}
inline void pool_give(Message* m) {
    PoolLock lock;
    for (int i = 0; i < 4; ++i)
        if (&pool.slots[i] == m) {
            if (!pool.used[i]) break;                    // it is back already
            memset(m, 0xDD, sizeof *m);
            ASAN_POISON_MEMORY_REGION(m, sizeof *m);
            pool.used[i] = false;
            return;
        }
    ++pool.refused;
}
inline uint32_t pool_missing() {                         // slots that nobody has returned
    PoolLock lock;
    uint32_t n = 0;
    for (bool out : pool.used) n += out;
    return n;
}
```

`scenario.h`에는 태스크 셋이 있습니다. 센서는 아홉 번 재는데, 슬롯이 있으면 한 번에 두 틱이 걸립니다. 로그는 하나를 쓰는 데 다섯 틱이 걸립니다. 보내는 쪽이 빠르므로 큐는 반드시 꽉 찹니다. `boss`는 14틱 뒤에 로그 태스크를 멈추고, 두 태스크가 모두 끝나면 `shut_down()`을 부른 다음 개수를 출력합니다. `send_reading()`, `log_one()`, `shut_down()`은 판마다 다르게 적습니다.

```cpp title="scenario.h"
#pragma once
#include <atomic>
#include "board.h"
#include "pool.h"
#include "queue.h"
extern "C" { void SVC_Handler(); void PendSV_Handler(); void SysTick_Handler(); }

void send_reading(uint32_t seq);                     // each version writes these three
void log_one();
void shut_down();

inline uint32_t stale = 0;                           // reads of a slot that was returned
inline void note(const char* what, uint32_t digit) { // one put(), so tasks do not mix
    char text[16];
    const size_t n = strlen(what);
    memcpy(text, what, n);
    text[n] = char('0' + digit % 10);
    text[n + 1] = 0;
    put(text);
}
inline void read_sensor(Message& m, uint32_t seq) {  // borrows m for one tick
    m.seq = seq;
    vTaskDelay(1);
}
inline void flash_write(const Message& m) {          // borrows m for five ticks
    vTaskDelay(5);
    if (m.seq == kReturned) { ++stale; put(" log?"); }
    else note(" log", m.seq);
}

inline std::atomic<bool> stop{false};
inline TaskHandle_t boss_task;
inline void sensor(void*) {
    for (uint32_t seq = 1; seq <= 9; ++seq) { send_reading(seq); vTaskDelay(1); }
    xTaskNotifyGive(boss_task);
    vTaskDelete(nullptr);
}
inline void logger(void*) {
    while (!stop) log_one();
    xTaskNotifyGive(boss_task);
    vTaskDelete(nullptr);
}
inline void boss(void*) {
    vTaskDelay(14);
    stop = true;                                     // the logger leaves after this message
    for (int left = 2; left > 0;) left -= ulTaskNotifyTake(pdFALSE, portMAX_DELAY);
    shut_down();                                     // both tasks are gone
    put_num("\ntaken=", pool.taken);
    put_num("refused returns=", pool.refused);
    put_num("read after return=", stale);
    put_num("never returned=", pool_missing());
    _exit(pool.refused || stale || pool_missing() ? 1 : 0);
}
int main() {
    alignas(128) static const void* vectors[16];     // same as Part 2-02's rtos.cpp
    auto& vtor = *reinterpret_cast<const void** volatile*>(0xE000ED08u);
    for (int i = 0; i < 16; ++i) vectors[i] = vtor[i];
    vectors[11] = reinterpret_cast<const void*>(SVC_Handler);
    vectors[15] = reinterpret_cast<const void*>(SysTick_Handler);
    vtor = vectors;

    static StackType_t stacks[3][256];
    static StaticTask_t tasks[3];
    xTaskCreateStatic(logger, "logger", 256, nullptr, 1, stacks[0], &tasks[0]);
    xTaskCreateStatic(sensor, "sensor", 256, nullptr, 2, stacks[1], &tasks[1]);
    boss_task = xTaskCreateStatic(boss, "boss", 256, nullptr, 3, stacks[2], &tasks[2]);
    vTaskStartScheduler();
    return 1;
}
```

</details>

출력의 `sent3`은 3번을 보냈다는 뜻이고, `full5`는 5번을 보내려 했지만 큐가 꽉 찼다는 뜻입니다. `log1`은 로그 태스크가 1번을 다 쓴 때입니다. `log?`는 쓰고 보니 이미 돌려준 슬롯이었던 경우입니다. 아래 네 줄은 차례로 풀이 내준 횟수, 풀이 거절한 반납, 반납한 뒤에 읽은 횟수, 끝까지 돌아오지 않은 슬롯 수입니다. 뒤의 셋이 모두 0이면 종료 코드도 0입니다.

## raw 포인터로는 한 줄을 고치면 다른 곳이 깨집니다

`full5`에서 새는 것을 본 사람은 함수 끝에 `pool_give(m)`을 넣고 싶어집니다. 꺼낸 함수가 돌려주면 짝이 맞아 보입니다. `-DGIVE_ALWAYS`가 그 판입니다.

```text
$ ./tasks.sh raw.cpp -DGIVE_ALWAYS
 sent1 sent2 sent3 log4 sent4 full5 full6 log? sent7 full8 log9 full9 left2
taken=9
refused returns=3
read after return=1
never returned=0
exit=1
```

새는 슬롯은 0이 됐습니다. 대신 로그가 망가졌습니다. 보낸 것은 1, 2, 3, 4, 7인데 로그에는 4, `?`, 9가 남았습니다. 센서가 보내자마자 슬롯을 돌려주니, 로그 태스크가 읽는 동안 같은 슬롯에 다음 측정값이 들어온 것입니다. 로그 태스크도 다 쓰고 나서 돌려주므로 반납도 두 번씩 일어났고, 풀이 세 번을 거절했습니다.

이 출력에서 하나를 더 봐야 합니다. 1번 자리에 찍힌 `log4`는 틀린 값인데 `read after return`에 들어가지 않았습니다. 슬롯이 이미 새 주인에게 갔으므로 `0xDD`가 보이지 않았기 때문입니다. **반납한 뒤에 쓰는 버그는 누가 먼저 슬롯을 다시 받아 가면 멀쩡한 데이터처럼 보입니다.**

raw 포인터로도 맞는 코드를 쓸 수 있습니다. 큐가 꽉 찬 갈래에서만 `pool_give(m)`을 부르고, `shut_down()`에서 큐를 비우며 돌려주면 됩니다. 문제는 맞는 판과 틀린 판이 `pool_give(m)`의 자리만 다르고, 어느 자리가 맞는지 `Message*`에는 적혀 있지 않다는 점입니다. C++ Core Guidelines의 I.11은 그래서 raw 포인터로 소유권을 넘기지 말라고 합니다.

## 돌려줄 사람을 타입에 적습니다

이 글에서는 말을 둘로 나눕니다. 소유자(owner)는 슬롯을 돌려줄 책임이 있는 쪽이고, 빌리는 쪽(borrower)은 쓰기만 하고 돌려주지 않습니다. 소유자는 언제나 한 명입니다.

소유자를 나타내는 타입은 두 줄이면 됩니다. [Part 2-02](/blog/embedded/embedded-cpp/part2-02-raii-patterns#버퍼는-unique_ptr에-맡깁니다)에서 본 대로, `std::unique_ptr`은 힙과 상관없이 끝날 때 부를 함수(deleter)를 바꿀 수 있습니다.

```cpp title="message.h"
#pragma once
#include <memory>
#include "pool.h"

struct GiveBack { void operator()(Message* m) const { pool_give(m); } };
using MessagePtr = std::unique_ptr<Message, GiveBack>;   // whoever holds this returns the slot

[[nodiscard]] inline MessagePtr take_message() { return MessagePtr(pool_take()); }
```

`MessagePtr`을 쥔 변수가 사라지면 슬롯이 돌아갑니다. 비어 있으면 아무 일도 하지 않습니다. 이제 누가 돌려주는지를 함수 모양에 적을 수 있습니다. `bool send(MessagePtr m)`은 "넘겨받아서 책임진다"이고, `void flash_write(const Message& m)`은 "부르는 동안만 빌린다"입니다.

### 컴파일러가 막는 코드

약속을 어긴 코드가 정말 막히는지 하나씩 넣어 봅니다. 아래 파일은 PC에서 돌고, `-D` 옵션마다 틀린 줄이 하나씩 켜집니다.

```cpp title="ownership.cpp"
#define HOST                                         // runs on a PC
#include <cassert>
#include <type_traits>
#include "message.h"

bool queue_full = false;
bool send(MessagePtr m) {                            // a stand-in for Mailbox::send
    if (queue_full) return false;                    // ~m returns the slot
    pool_give(m.release());                          // plays the receiver
    return true;
}
struct Uart { int port; };
struct Logger { Uart& uart; };                       // borrows the UART and keeps the reference
struct Node { Uart uart; Logger logger{uart}; };     // owns both

static_assert(!std::is_trivially_copyable_v<MessagePtr>);
static_assert(std::is_move_constructible_v<MessagePtr>);
static_assert(std::is_copy_constructible_v<Logger> && !std::is_copy_assignable_v<Logger>);

int main() {
    MessagePtr m = take_message();
    MessagePtr other = take_message();
    assert(m && other && pool_missing() == 2);
#if defined(COPY)
    MessagePtr second = m;                           // two owners
#elif defined(NO_MOVE)
    send(m);                                         // gives it away without saying so
#elif defined(RAW_IN)
    send(pool_take());                               // was this pointer an owner?
#elif defined(WRONG_DELETER)
    std::unique_ptr<Message> plain = take_message(); // would call delete on a pool slot
#elif defined(DROPPED)
    take_message();                                  // taken and returned on the same line
#endif
    const bool first = send(std::move(m));
    queue_full = true;
    const bool second_try = send(std::move(other));
    assert(first && !second_try && !m && !other);
    assert(pool_missing() == 0 && pool.refused == 0);

    Node a{{1}};
    Node b = a;                                      // copies the reference, not what it means
    assert(&b.logger.uart == &a.uart);
#ifdef ASSIGN_OBSERVER
    b.logger = a.logger;
#endif
}
```

```bash
clang++ -std=c++17 -Wall -Wextra ownership.cpp -o ownership && ./ownership && echo ok
for wrong in COPY NO_MOVE RAW_IN WRONG_DELETER DROPPED ASSIGN_OBSERVER; do
  clang++ -std=c++17 -Wall -Wextra -Werror -fsyntax-only -D$wrong ownership.cpp 2>&1 | grep error:
done
```

```text
ownership.cpp:25:16: error: call to implicitly-deleted copy constructor of 'MessagePtr' (aka 'std::unique_ptr<Message, GiveBack>')
ownership.cpp:27:10: error: call to implicitly-deleted copy constructor of 'MessagePtr' (aka 'std::unique_ptr<Message, GiveBack>')
ownership.cpp:29:5: error: no matching function for call to 'send'
ownership.cpp:31:30: error: no viable conversion from 'unique_ptr<[...], GiveBack>' to 'unique_ptr<[...], (default) std::default_delete<Message>>'
ownership.cpp:33:5: error: ignoring return value of function declared with 'nodiscard' attribute [-Werror,-Wunused-result]
ownership.cpp:45:14: error: object of type 'Logger' cannot be assigned because its copy assignment operator is implicitly deleted
```

| 옵션 | 막힌 실수 | raw 포인터였다면 |
| --- | --- | --- |
| `COPY` | 소유자가 둘이 됨 | 두 번 반납 |
| `NO_MOVE` | 넘긴다는 표시 없이 넘김 | 부른 쪽이 계속 자기 것으로 앎 |
| `RAW_IN` | 소유자인지 모르는 포인터를 넘김 | 빌린 것을 반납 |
| `WRONG_DELETER` | 풀의 슬롯에 `delete`를 부르는 소유자를 만듦 | 힙이 아닌 주소를 해제 |
| `DROPPED` | 꺼낸 것을 받지 않음. `[[nodiscard]]`가 경고하고 `-Werror`가 막음 | 누수 |
| `ASSIGN_OBSERVER` | 참조 멤버가 있는 객체에 대입 | [아래](#오래-빌리는-멤버)에서 설명 |

`NO_MOVE`가 막히므로 변수에 든 소유권을 값으로 넘기는 곳에는 `std::move`가 보입니다. 코드를 읽는 사람은 이 단어 뒤로 `m`을 쓰지 않는지 보면 됩니다. `MessagePtr&`로 받아 비우는 함수는 예외이고, [도구를 다루는 절](#타입이-못-막는-것은-도구로-찾습니다)에서 다시 봅니다.

### 함수와 멤버에 적는 법

같은 원칙으로 매개변수와 멤버의 타입을 정합니다. 위에서부터 읽다가 처음 맞는 줄을 고릅니다. 맨 오른쪽은 C++ Core Guidelines의 규칙 번호입니다.

| 하려는 말 | 매개변수 | 멤버 | 규칙 |
| --- | --- | --- | --- |
| 작고 포인터가 없으니 복사해서 줌 | `T` | `T` | CP.31 |
| 넘겨받아 내가 돌려줌 | `MessagePtr` | `MessagePtr` | R.32 |
| 성공했을 때만 넘겨받음 | `MessagePtr&` | 두지 않음 | R.33 |
| 부르는 동안만 읽거나 고침 | `const T&`, `T&` | 두지 않음 | F.7, R.4 |
| 위와 같지만 없을 수도 있음 | `const T*`, `T*` | 두지 않음 | F.60, R.3 |
| 부르는 동안만 여러 칸이나 글자를 봄 | `std::span<const T>`(C++20), `std::string_view` | 두지 않음 | F.24 |
| 나보다 오래 사는 것을 계속 씀 | 생성자에서 `T&` | `T*`. 복사와 이동을 막은 클래스면 `T&`도 됨 | C.12 |

함수가 새로 만든 것을 줄 때는 값이나 `MessagePtr`을 반환합니다(F.26). `take_message()`가 그 모양이고, 반환한 임시 객체는 받는 변수 자리에 바로 만들어지므로 이동도 일어나지 않습니다. `MessagePtr`을 매개변수로 받는 것은 소유권을 다룰 때뿐입니다. 읽기만 하는 함수가 `const MessagePtr&`을 받으면, 스택에 만든 `Message`를 넘길 수 없게 될 뿐 얻는 것이 없습니다.

여러 태스크가 같은 메시지를 쓰고 누가 마지막인지 실행 전에 알 수 없다면 소유자가 한 명이라는 전제가 깨집니다. 먼저 받는 쪽마다 하나씩 복사해 주는 방법을 보고, 그럴 수 없을 때 `std::shared_ptr`을 검토합니다. 카운터를 둘 메모리, 마지막에 놓는 태스크에서 도는 소멸자, 서로 가리켜 영원히 풀리지 않는 순환은 [Part 3-09](/blog/embedded/embedded-cpp/part3-09-smart-pointer-choice#전송과-기록이-서로-기다리지-않을-때)에 있습니다.

### 오래 빌리는 멤버

표의 마지막 줄은 조심해야 합니다. 버스를 가진 객체가 화면 드라이버에 버스를 빌려주는 구성처럼, 하나가 다른 하나를 계속 가리키는 경우입니다. `ownership.cpp`의 `Node`가 그렇습니다. `Node`가 `Uart`와 `Logger`를 모두 갖고, `Logger`는 `Uart`를 빌립니다. `Logger`처럼 빌린 주소를 멤버로 오래 간직하는 쪽을 관찰자(observer)라고도 부릅니다.

`Node b = a;`는 컴파일됩니다. 그런데 `b.logger`는 `b`의 UART가 아니라 `a`의 UART를 가리킵니다. 파일의 마지막 `assert`가 확인하는 것이 이것입니다. `a`가 먼저 사라지면 `b`는 없는 UART로 로그를 보냅니다. 참조는 한 번 묶이면 바꿀 수 없으므로 대입은 아예 지워지고(`ASSIGN_OBSERVER`), 복사만 조용히 틀립니다. 이런 클래스는 복사와 이동을 `= delete`로 막습니다. 빌려주는 `uart`를 빌리는 `logger`보다 먼저 선언하는 이유는 [Part 2-02](/blog/embedded/embedded-cpp/part2-02-raii-patterns#클래스-멤버는-선언한-순서가-정합니다)에 있습니다.

## 큐를 건너는 동안에는 소유자가 없습니다

`MessagePtr`을 그대로 큐에 넣으면 좋겠지만 그럴 수 없습니다. FreeRTOS의 큐는 만들 때 정한 크기만큼 바이트를 `memcpy()`로 옮깁니다. C++의 이동도 소멸자도 모릅니다. 게다가 `xQueueSend()`는 `const void*`를 받으므로 컴파일러도 말리지 않습니다. 소유자를 통째로 복사해 봅니다.

```cpp title="bytes.cpp"
#include "scenario.h"
#include "message.h"
StaticQueue_t control;
uint8_t storage[2 * sizeof(MessagePtr)];
QueueHandle_t queue = xQueueCreateStatic(2, sizeof(MessagePtr), storage, &control);

void send_reading(uint32_t seq) {
    MessagePtr m = take_message();
    if (!m) { note(" noslot", seq); return; }
    read_sensor(*m, seq);
    if (xQueueSend(queue, &m, 0) == pdPASS) note(" sent", seq);   // Bad: copies the owner
    else note(" full", seq);
}
void log_one() {
    MessagePtr m;
    if (xQueueReceive(queue, &m, 5) == pdPASS) flash_write(*m);
}
void shut_down() { vQueueDelete(queue); }
```

```text
$ ./tasks.sh bytes.cpp
 sent1 sent2 sent3 log4 sent4 full5 full6 log? sent7 full8 log9 full9
taken=9
refused returns=3
read after return=1
never returned=0
exit=1
```

`-DGIVE_ALWAYS`와 똑같이 망가졌습니다. 바이트가 복사돼도 원래의 `m`은 비지 않으므로, 보낸 쪽과 받은 쪽의 소멸자가 한 번씩 돌려줍니다. 표준이 바이트 복사를 보장하는 것은 trivially copyable 타입, 곧 복사와 소멸에 할 일이 없는 타입뿐이고 `MessagePtr`은 아닙니다(`ownership.cpp`의 `static_assert`).

그래서 큐에는 raw 포인터만 넣고, 넣기 직전에 소유권을 내려놓았다가 꺼낸 직후에 다시 얻습니다. 이 두 번의 전환을 클래스 하나에 가둡니다.

```cpp title="mailbox.h"
#pragma once
#include "message.h"
#include "queue.h"

template <UBaseType_t N> class Mailbox {             // carries owners between tasks
    static_assert(N > 0, "a queue needs at least one place");
public:
    Mailbox() : queue_(xQueueCreateStatic(N, sizeof(Message*), storage_, &control_)) {}
    Mailbox(const Mailbox&) = delete;
    Mailbox& operator=(const Mailbox&) = delete;

    [[nodiscard]] bool send(MessagePtr m, TickType_t wait) { return try_send(m, wait); }

    [[nodiscard]] bool try_send(MessagePtr& m, TickType_t wait) {   // empties m only on success
        Message* raw = m.release();                  // from here no destructor knows the slot
        if (raw && xQueueSend(queue_, &raw, wait) == pdPASS) return true;
        m.reset(raw);                                // not sent: it is ours again
        return false;
    }
    [[nodiscard]] MessagePtr receive(TickType_t wait) {
        Message* raw = nullptr;
        xQueueReceive(queue_, &raw, wait);           // raw stays null when nothing came
        return MessagePtr(raw);                      // an owner again
    }
    uint32_t drain() {                               // after every sender has stopped
        uint32_t n = 0;
        while (receive(0)) ++n;                      // each message goes back to the pool
        return n;
    }
private:
    StaticQueue_t control_;
    uint8_t storage_[N * sizeof(Message*)];
    QueueHandle_t queue_;
};
```

![센서 태스크의 MessagePtr이 release()와 xQueueSend()를 거쳐 큐의 Message*가 되고 로그 태스크에서 다시 MessagePtr이 되는 그림. 풀로 돌아가는 길은 셋이다. 전송 실패와 다 쓴 뒤는 소멸자가, 큐에 남은 것은 drain()이 반납한다](/images/blog/embedded-cpp/diagrams/part3-10-return-paths.svg)

초록 실선은 타입이 지키는 길이고 빨간 점선은 코드가 지키는 길입니다. `release()`는 포인터를 돌려주면서 `MessagePtr`을 비웁니다. 그때부터 슬롯을 아는 것은 `raw`와 큐에 든 네 바이트뿐이라, 어떤 소멸자도 이 슬롯을 돌려주지 않습니다.

- **보내지 못했을 때**는 `m.reset(raw)`가 소유권을 되찾습니다. `send()`로 불렀다면 매개변수 `m`이 사라지면서 슬롯이 돌아갑니다. 다시 시도하거나 다른 큐로 보내려면 `try_send()`를 씁니다. 실패해도 부른 쪽의 `m`이 그대로 남아 있습니다.
- **받았을 때**는 `MessagePtr(raw)`가 새 소유자입니다. 시간이 초과되면 `raw`가 `nullptr`이라 빈 소유자가 됩니다.
- **멈출 때**는 `drain()`이 남은 것을 꺼내 돌려줍니다. 보내는 태스크가 모두 끝난 뒤에 불러야 합니다. 먼저 비우면 그 뒤에 들어온 메시지가 남습니다.

멈추는 순서는 기다리는 시간에 달려 있습니다. 이 글은 기다리는 시간이 0이라 로그 태스크를 먼저 멈춰도 됐습니다. 보내는 쪽이 `portMAX_DELAY`로 기다린다면 받는 쪽을 먼저 멈추면 안 됩니다. 큐가 꽉 찬 채로 보내던 태스크가 영원히 깨어나지 못하고, `drain()`을 부를 때도 오지 않습니다. 보내는 쪽을 먼저 멈추거나, 기다리는 시간에 상한을 두고 깨어날 때마다 멈추라는 표시를 확인합니다.

`Mailbox`에는 소멸자가 없습니다. 지역 변수로 만들면 안에 남은 슬롯과 기다리는 태스크를 함께 잃으므로 전역이나 `static`으로 둡니다. 풀도 모든 `MessagePtr`보다 오래 살아야 합니다. 전역으로 두면 생성자가 `main()`보다 먼저 FreeRTOS를 부르므로, 스케줄러를 켜기 전에 인터럽트가 필요한 펌웨어라면 [Part 2-02의 주의](/blog/embedded/embedded-cpp/part2-02-raii-patterns#stdmutex가-없는-툴체인에서-rtos-잠금-쓰기)를 먼저 봅니다.

이 클래스를 쓰는 쪽에는 `pool_give()`를 부르는 줄이 없습니다.

```cpp title="owned.cpp"
#include "scenario.h"
#include "mailbox.h"
Mailbox<2> mailbox;

void send_reading(uint32_t seq) {
    MessagePtr m = take_message();
    if (!m) { note(" noslot", seq); return; }
    read_sensor(*m, seq);
#ifdef USE_AFTER_SEND
    const bool sent = mailbox.send(std::move(m), 0);
    if (seq == 1) put_num("\nm->seq=0x", m->seq, 16);
    if (sent) note(" sent", seq);
#else
    if (mailbox.send(std::move(m), 0)) note(" sent", seq);
#endif
    else note(" full", seq);                         // the slot is already back in the pool
}
void log_one() {
    if (MessagePtr m = mailbox.receive(5)) flash_write(*m);
}
void shut_down() {
#ifndef NO_DRAIN
    note(" drained", mailbox.drain());
#endif
}
```

```text
$ ./tasks.sh owned.cpp
 sent1 sent2 sent3 log1 sent4 full5 full6 log2 sent7 full8 log3 full9 drained2
taken=9
refused returns=0
read after return=0
never returned=0
exit=0
```

같은 시나리오에서 네 숫자가 모두 맞습니다. 큐는 네 번 꽉 찼고 그 메시지는 버려졌습니다. 소유권을 고쳤다고 느린 로그가 빨라지지는 않습니다. `raw.cpp`와 달리 버린 슬롯이 돌아와 `noslot`이 사라졌고, `-DGIVE_ALWAYS`와 달리 로그에 1, 2, 3이 바르게 남았습니다.

`drain()`을 빼면(`-DNO_DRAIN`) 컴파일은 되고 `never returned=2`가 나옵니다. 큐 안은 타입 바깥이므로 비우는 일은 사람이 기억해야 합니다. `vQueueDelete()`와 `xQueueReset()`도 큐에 든 바이트를 들여다보지 않고, 길이 1인 큐에 쓰는 `xQueueOverwrite()`는 안에 있던 포인터를 덮어씁니다. `xQueuePeek()`은 포인터를 큐에 남긴 채 복사하므로, 그것으로 `MessagePtr`을 만들면 소유자가 둘이 됩니다. 포인터를 담은 큐는 `drain()`으로 비운 다음에만 지우거나 초기화하고, `xQueueOverwrite()`와 `xQueuePeek()`은 쓰지 않습니다. 태스크를 밖에서 `vTaskDelete()`로 지워도 그 태스크가 쥔 `MessagePtr`의 소멸자는 돌지 않습니다([Part 2-02](/blog/embedded/embedded-cpp/part2-02-raii-patterns#소멸자가-돌지-않는-경우)). `boss`가 `stop`을 켜고 기다린 이유입니다.

### 넘기지 않아도 되면 넘기지 않습니다

이 모든 장치는 메시지를 복사하지 않으려고 넣었습니다. 메시지가 몇 바이트라면 큐가 값을 통째로 복사하게 두는 편이 낫습니다. 보낸 쪽과 받은 쪽이 각자의 복사본을 가지므로 돌려줄 것이 없습니다. 이때는 바이트로 복사해도 되는 타입인지 `static_assert`로 확인합니다. 그 검사를 넣은 큐가 [Practical RTOS 4-13의 `StaticQueue`](/blog/embedded/rtos/practical-internals/part4-13-cpp-in-rtos#데이터는-복사해서-넘긴다)입니다. 구조체 안에 포인터가 있으면 검사는 통과하지만 주소만 복사되므로 이 글의 문제로 돌아옵니다.

설정값이나 최근 상태처럼 여러 태스크가 계속 함께 보는 것도 넘길 필요가 없습니다. 전역 객체가 계속 소유하고, 태스크는 mutex를 쥔 동안만 빌려 읽거나 복사해 갑니다. 그 잠금은 [Part 2-02의 `RtosMutex`](/blog/embedded/embedded-cpp/part2-02-raii-patterns#stdmutex가-없는-툴체인에서-rtos-잠금-쓰기)에 있습니다.

## 콜백은 끝나지 않는 빌림입니다

매개변수로 빌린 참조는 함수가 끝나면 돌려준 것과 같습니다. 콜백을 등록할 때는 다릅니다. 객체의 주소를 다른 곳에 저장해 두고 언제 부를지는 상대가 정합니다. 객체가 먼저 사라지면 콜백은 없는 객체를 부릅니다. 람다가 지역 변수를 참조로 붙잡은(`[&]`) 경우도 같습니다. Core Guidelines의 F.53은 나중에 쓰일 람다에 참조를 붙잡지 말라고 합니다.

복사본을 붙잡으면(`[count]`) 그 변수의 수명 문제는 없습니다. 다만 붙잡은 값이 포인터나 `std::span`, `std::string_view`, 멤버 함수 안의 `this`라면 주소만 복사되므로 문제가 그대로 남습니다. 또 원래 객체의 상태를 바꿔야 하거나 복사할 수 없는 객체라면 주소를 넘길 수밖에 없습니다. 그럴 때는 빌리는 기간을 객체로 만듭니다. 등록하면 `Subscription`을 돌려주고, 그것이 사라질 때 등록을 푸는 것입니다.

```cpp title="topic.h"
#pragma once
#include <mutex>
#include "message.h"

template <typename Mutex> class Topic {              // one listener; put it in static storage
public:
    class Subscription {                             // the listener is removed with this object
    public:
        Subscription(const Subscription&) = delete;
        Subscription& operator=(const Subscription&) = delete;
        ~Subscription() {
            std::lock_guard<Mutex> lock(topic_.mutex_);        // waits for a call in progress
            if (topic_.listener_ == listener_) topic_.call_ = nullptr;   // still ours
        }
    private:
        friend class Topic;
        Subscription(Topic& topic, void* listener) : topic_(topic), listener_(listener) {}
        Topic& topic_;
        void* listener_;
    };
    template <auto Method, typename T> [[nodiscard]] Subscription subscribe(T& listener) {
        std::lock_guard<Mutex> lock(mutex_);
        listener_ = &listener;
        call_ = [](void* p, const Message& m) { (static_cast<T*>(p)->*Method)(m); };
        return Subscription(*this, &listener);
    }
    void publish(const Message& m) {                 // lends m for the length of the call
        std::lock_guard<Mutex> lock(mutex_);
        if (call_) call_(listener_, m);
    }
private:
    Mutex mutex_;
    void* listener_ = nullptr;
    void (*call_)(void*, const Message&) = nullptr;
};
```

듣는 객체는 `Subscription`을 멤버로 갖습니다. `Topic` 하나에 구독자가 한 명인 가장 작은 모양입니다. 두 번째 객체가 등록하면 앞의 등록은 오류 없이 밀려나고, 두 번째가 사라져도 되돌아오지 않습니다. 듣는 객체를 교체할 때는 새것이 먼저 만들어지고 옛것이 나중에 사라지므로, 소멸자는 아직 자기 등록일 때만 지웁니다. 잠금 타입을 인자로 받으므로 PC에서는 `std::mutex`, FreeRTOS에서는 `RtosMutex`를 넣습니다. mutex를 잡으므로 `publish()`는 ISR(Interrupt Service Routine)에서 부르지 않습니다. C 콜백에 흔한 `void*`는 `subscribe()` 안에서만 쓰입니다. 넣은 타입과 꺼내는 타입을 같은 함수가 정하므로 다른 타입으로 되돌릴 틈이 없습니다. `std::function`에 람다를 담는 방법도 있지만, 붙잡은 것이 크면 힙을 씁니다([Part 3-01](/blog/embedded/embedded-cpp/part3-01-no-dynamic-alloc)).

객체가 사라지는 순간에 마침 콜백이 도는 경우가 남습니다. 로그 스레드가 계속 부르는 동안 듣는 객체 2,000개를 만들었다 없애 봅니다.

```cpp title="topic.cpp"
#define HOST                                         // runs on a PC, under the sanitizers
#include <atomic>
#include <cstdio>
#include <thread>
#include "topic.h"

#ifdef NO_LOCK                                       // Bad: removal does not wait for a call
struct NoLock { void lock() {} void unlock() {} };
using Readings = Topic<NoLock>;
#else
using Readings = Topic<std::mutex>;
#endif
Readings readings;

class Counter final {
public:
    Counter() : subscription_(readings.subscribe<&Counter::on_message>(*this)) {}
private:
    void on_message(const Message& m) { total_ += m.seq; }
    uint32_t total_ = 0;
    Readings::Subscription subscription_;            // last member: first to go
};

int main() {
    std::atomic<bool> stop{false};
    std::thread logger([&] {
        const Message m{1, {}};
        while (!stop) readings.publish(m);
    });
    for (int i = 0; i < 2000; ++i) { Counter counter; std::this_thread::yield(); }
    stop = true;
    logger.join();
    std::puts("2000 listeners came and went");
}
```

```text
$ clang++ -std=c++17 -g -O1 -fsanitize=thread topic.cpp -o topic && ./topic
2000 listeners came and went

$ clang++ -std=c++17 -g -O1 -fsanitize=thread -DNO_LOCK topic.cpp -o topic && ./topic 2>&1 | grep -m1 SUMMARY
SUMMARY: ThreadSanitizer: data race topic.h:29 in Topic<NoLock>::publish(Message const&)
```

TSan(ThreadSanitizer)은 두 스레드가 순서 없이 같은 메모리를 건드리면 알려 주는 검사입니다. 어느 줄이 먼저 걸리는지는 실행마다 다를 수 있습니다. 등록을 푸는 것만으로는 부족하고, **도는 중인 콜백이 끝날 때까지 기다려야** 합니다. 잠금이 그 일을 합니다. 지킬 약속은 세 가지입니다.

- `Subscription`은 마지막 멤버로 둡니다. 멤버는 선언한 순서의 반대로 사라지므로, 등록이 풀린 다음에 `total_`이 사라집니다. 이 클래스를 상속하면 파생 클래스의 멤버가 `Subscription`보다 먼저 사라지므로 `final`로 막습니다. 생성자가 끝나기 전에 콜백이 올 수도 있으니, 콜백이 쓰는 것은 모두 그 앞의 멤버에서 초기화합니다.
- 콜백 안에서 같은 `Topic`을 다시 부르거나 자기 `Subscription`을 없애지 않습니다. 자기가 쥔 잠금을 기다리다 멈춥니다. Core Guidelines의 CP.22는 잠금을 쥔 채 모르는 코드를 부르지 말라고 합니다. 여기서는 끝나기를 기다리려고 일부러 어긴 것이므로, 콜백은 짧고 잠금을 더 잡지 않는 함수여야 합니다.
- `Topic`은 모든 구독자보다 오래 살아야 합니다. 전역이나 `static`으로 둡니다.

덤이 하나 있습니다. `Subscription`을 복사할 수 없으므로 `Counter`도 복사할 수 없습니다. 등록한 주소와 다른 곳에 복사본이 생기는 실수를 컴파일러가 막습니다.

## 타입이 못 막는 것은 도구로 찾습니다

`MessagePtr`은 소유자를 지키지만, 거기서 빌려 간 참조는 지키지 못합니다. 남는 실수 여덟 가지를 파일 하나에 모아 여러 도구에 넣어 봤습니다.

<details>
<summary>여덟 가지 실수: misuse.cpp</summary>

```cpp title="misuse.cpp"
#define HOST                                         // runs on a PC, under the sanitizers
#include <cstdio>
#include <functional>
#include <string_view>
#include <thread>
#include "message.h"

const Message* last_shown = nullptr;
void show(const Message& m) { last_shown = &m; }     // keeps what it only borrowed
void send(MessagePtr) {}                             // the receiver is done at once
bool try_send(MessagePtr& m) { m.reset(); return true; }
std::function<void(const Message&)> on_message;

void kept() {
    { MessagePtr m = take_message(); m->seq = 7; show(*m); }
    std::printf("kept: seq=%x\n", unsigned(last_shown->seq));
}
void temporary() {
    const Message& m = *take_message();              // the owner is gone at the semicolon
    std::printf("temporary: seq=%x\n", unsigned(m.seq));
}
void subscribe_counter() {
    uint32_t count = 0;
    on_message = [&count](const Message& m) { count += m.seq; std::printf("count=%u\n", count); };
}
void callback() {
    subscribe_counter();
    Message m{};
    on_message(m);
}
void released() {
    MessagePtr m = take_message();
    m.release();                                     // lets go of the pointer, not of the slot
}
void forgotten() {
    MessagePtr m = take_message();
    Message* raw = m.release();                      // meant for a queue, but never sent
    raw->seq = 7;
}
void moved() {
    MessagePtr m = take_message();
    send(std::move(m));
    std::printf("moved: seq=%x\n", unsigned(m->seq));
}
void emptied() {
    MessagePtr m = take_message();
    if (try_send(m)) std::printf("emptied: seq=%x\n", unsigned(m->seq));
}
void race() {
    MessagePtr m = take_message();
    Message* mine = m.get();                         // a borrow that outlives the hand-over
    std::thread logger([m = std::move(m)] { std::printf("race: seq=%u\n", m->seq); });
    mine->seq = 8;
    logger.join();
}
int main(int, char** argv) {
    const std::string_view name = argv[1];
    if (name == "kept") kept();
    if (name == "temporary") temporary();
    if (name == "callback") callback();
    if (name == "released") released();
    if (name == "forgotten") forgotten();
    if (name == "moved") moved();
    if (name == "emptied") emptied();
    if (name == "race") race();
    std::printf("never returned=%u\n", unsigned(pool_missing()));
}
```

</details>

정적 검사는 두 가지입니다. Clang의 경고와 clang-tidy입니다.

```text
$ clang++ -std=c++17 -Wall -Wextra -Wlifetime-safety -fsyntax-only misuse.cpp 2>&1 | grep warning:
misuse.cpp:19:25: warning: object backing the pointer will be destroyed at the end of the full-expression [-Wdangling-gsl]
misuse.cpp:19:25: warning: temporary object does not live long enough [-Wlifetime-safety-use-after-scope]
misuse.cpp:24:20: warning: stack memory associated with local variable 'count' escapes to the global variable 'on_message' which will dangle [-Wlifetime-safety-dangling-global]

$ clang-tidy --quiet -checks='-*,bugprone-use-after-move,bugprone-unused-return-value' misuse.cpp -- -std=c++17
misuse.cpp:33:5: warning: the value returned by this function should not be disregarded; neglecting it may lead to errors [bugprone-unused-return-value]
   33 |     m.release();                                     // lets go of the pointer, not of the slot
      |     ^~~~~~~~~~~
misuse.cpp:43:45: warning: 'm' used after it was moved [bugprone-use-after-move]
   43 |     std::printf("moved: seq=%x\n", unsigned(m->seq));
      |                                             ^
misuse.cpp:42:10: note: move occurred here
   42 |     send(std::move(m));
      |          ^
```

경로는 줄였습니다. `-Wlifetime-safety`는 새로 들어온 분석이라 다른 버전에는 없을 수 있습니다. GCC 16.2는 `-Wall -Wextra -O2`에서 이 파일에 아무 경고도 하지 않았습니다.

실행하면서 보는 검사는 아래 스크립트가 세 가지로 빌드해 돌립니다. ASan(AddressSanitizer)은 쓰면 안 되는 메모리에 접근하는 순간을, UBSan(UndefinedBehaviorSanitizer)은 null 역참조 같은 미정의 동작을 잡습니다.

```bash title="check.sh"
#!/bin/bash
# usage: CXX=clang++ ./check.sh       what each sanitizer build says about each mistake
CXX=${CXX:-clang++}
build() {
  "$CXX" -std=c++17 -w -g -O1 -fno-sanitize-recover=all "${@:2}" misuse.cpp -o "misuse_$1" || exit 1
}
build asan   -fsanitize=address,undefined
build poison -fsanitize=address,undefined -DPOISON
build tsan   -fsanitize=thread
words='use-after-poison|stack-use-after-[a-z]+|null pointer|data race|SEGV|never returned=[1-9]'
printf '%-10s %-24s %-24s %s\n' mistake asan asan+poison tsan
for name in kept temporary callback released forgotten moved emptied race; do
  printf '%-10s' "$name"
  for tool in asan poison tsan; do
    found=$("./misuse_$tool" "$name" 2>&1 | grep -oE "$words" | head -1)
    printf ' %-24s' "${found:--}"
  done
  echo
done
```

```text
$ CXX=clang++ ./check.sh 2>/dev/null
mistake    asan                     asan+poison              tsan
kept       -                        use-after-poison         -
temporary  -                        use-after-poison         -
callback   stack-use-after-scope    stack-use-after-scope    -
released   never returned=1         never returned=1         never returned=1
forgotten  never returned=1         never returned=1         never returned=1
moved      null pointer             null pointer             -
emptied    null pointer             null pointer             -
race       -                        -                        data race
```

`-`는 찾는 문구가 출력에 없었다는 뜻이지 문제없이 끝났다는 뜻이 아닙니다. `moved`와 `emptied`의 TSan 빌드는 아무 설명 없이 비정상 종료했습니다. 두 결과를 합치면 다음과 같습니다.

| 이름 | 실수 | 실행 전에 찾은 도구 | 실행해서 찾은 도구 |
| --- | --- | --- | --- |
| `kept` | 빌린 참조를 저장해 두고 나중에 읽음 | 없음 | 풀을 표시한 ASan |
| `temporary` | `*take_message()`의 참조만 받아 둠 | Clang 기본 경고 | 풀을 표시한 ASan |
| `callback` | `[&]` 람다를 등록하고 함수가 끝남 | `-Wlifetime-safety` | ASan |
| `released` | 반납하려고 `release()`를 부름 | clang-tidy | 남은 개수 |
| `forgotten` | `release()`로 꺼낸 포인터를 잊음 | 없음 | 남은 개수 |
| `moved` | `std::move`한 뒤에 씀 | clang-tidy | UBSan |
| `emptied` | `try_send(m)`이 성공한 뒤에 씀 | 함수 이름을 알려 준 clang-tidy | UBSan |
| `race` | 넘긴 뒤에도 빌린 포인터로 씀 | 없음 | TSan |

혼자서 다 찾는 도구는 없습니다. 세 가지를 눈여겨봅니다.

**ASan은 풀을 모릅니다.** `kept`와 `temporary`에서 기본 ASan은 조용했습니다. 풀의 슬롯은 전역 배열의 일부라, 돌려준 뒤에도 ASan에게는 살아 있는 메모리입니다. 그래서 `pool.h`는 `-DPOISON`일 때 돌려받은 슬롯을 `ASAN_POISON_MEMORY_REGION`으로 막고, 다시 내줄 때 풉니다. 두 줄을 넣으면 ASan이 `use-after-poison`을 냅니다. 직접 만든 풀을 쓴다면 PC 시험 빌드에 이 두 줄을 넣습니다. 빈 슬롯 안에 다음 슬롯의 주소를 적어 두는 풀([Part 3-03](/blog/embedded/embedded-cpp/part3-03-pool-allocator)의 `PlainPool`)은 그 주소를 읽기 전에 표시를 먼저 풀어야 합니다. 그러지 않으면 풀 자신이 걸립니다. 번호를 슬롯 밖에 두는 같은 글의 `ObjectPool`은 그럴 필요가 없습니다. 이것도 다른 사람이 슬롯을 다시 받아 간 뒤라면 표시가 풀려 있어 놓칩니다.

**함수 안에서 비운 것은 이름을 알려 줘야 clang-tidy가 압니다.** `moved`에는 `std::move`라는 글자가 있지만 `emptied`에는 없습니다. 기본 설정은 `try_send(m)`처럼 참조로 받아 비우는 함수를 지나치고, `InvalidationFunctions` 옵션에 그 이름을 적으면 잡습니다. 다시 보낼 이유가 없으면 처음부터 `send(std::move(m))`을 씁니다.

```text
$ clang-tidy --quiet -checks='-*,bugprone-use-after-move' \
    -config='{CheckOptions: {bugprone-use-after-move.InvalidationFunctions: "^::try_send$"}}' \
    misuse.cpp -- -std=c++17 2>/dev/null | grep -A1 'by .try_send'
misuse.cpp:47:64: warning: 'm' used after it was invalidated by 'try_send' [bugprone-use-after-move]
   47 |     if (try_send(m)) std::printf("emptied: seq=%x\n", unsigned(m->seq));
```

**실행 검사는 실행한 길만 봅니다.** `race`는 시험이 그 순서로 돌아야 나옵니다. 그리고 TSan은 32비트를 지원하지 않으므로 Cortex-M에서는 쓸 수 없습니다. PC에서 `std::thread`로 비슷한 구조를 만들어 돌린 결과가 보드의 순서를 모두 보여 주지는 않습니다.

### 아직 raw 포인터를 쓰는 C 경계

C API와 닿는 곳처럼 `unique_ptr`로 바꿀 수 없는 코드에는 이름표라도 답니다. `gsl::owner<T*>`는 `T*`의 다른 이름일 뿐이라 만들어지는 코드는 같고, clang-tidy가 읽습니다. 검사 옵션에 풀의 함수 이름을 알려 주면 `new`와 `delete`가 없는 코드도 봅니다.

```cpp title="legacy.cpp"
#define HOST
#include "pool.h"
namespace gsl { template <typename T> using owner = T; }   // all that the marker is

bool c_send(Message* m);                             // a C API that keeps the pointer

void unmarked(uint32_t seq) {
    Message* m = pool_take();
    if (!m) return;
    m->seq = seq;
    if (!c_send(m)) pool_give(m);
}
void marked(uint32_t seq) {
    gsl::owner<Message*> m = pool_take();
    if (!m) return;
    m->seq = seq;
    c_send(m);                                       // Bad: a refused slot is lost here
}
```

```text
$ clang-tidy --quiet legacy.cpp \
    -checks='-*,cppcoreguidelines-owning-memory' \
    -config='{CheckOptions: {cppcoreguidelines-owning-memory.LegacyResourceProducers: "::pool_take", cppcoreguidelines-owning-memory.LegacyResourceConsumers: "::pool_give"}}' \
    -- -std=c++17
legacy.cpp:8:5: warning: initializing non-owner 'Message *' with a newly created 'gsl::owner<>' [cppcoreguidelines-owning-memory]
    8 |     Message* m = pool_take();
      |     ^~~~~~~~~~~~~~~~~~~~~~~~
legacy.cpp:11:21: warning: calling legacy resource function without passing a 'gsl::owner<>' [cppcoreguidelines-owning-memory]
   11 |     if (!c_send(m)) pool_give(m);
      |                     ^~~~~~~~~~~~
```

`unmarked()`는 하는 일이 맞는데도 소유자라는 표시가 없어 두 번 지적받았습니다. 거꾸로 `marked()`는 표시를 달았지만 보내지 못한 슬롯을 잃는데 조용합니다. 이 검사는 타입만 보고 흐름은 따라가지 않습니다. 주석보다 나은 표시이지 반납을 보장하는 장치는 아닙니다.

## 보드에서는 풀이 직접 셉니다

앞의 sanitizer 빌드에는 FreeRTOS 커널도 인터럽트도 없으므로, 보드에서 그것들이 끼어드는 순서는 보지 못했습니다. 게다가 Cortex-M에서는 실수가 조용합니다. 넘긴 뒤에 `m->seq`를 읽는 판(`-DUSE_AFTER_SEND`)을 두 가지 최적화로 돌렸습니다.

```text
$ ./tasks.sh owned.cpp -DUSE_AFTER_SEND -Og

m->seq=0x20020000
 sent1 sent2 sent3 log1 sent4 full5 full6 log2 sent7 full8 log3 full9 drained2
taken=9
refused returns=0
read after return=0
never returned=0
exit=0

$ ./tasks.sh owned.cpp -DUSE_AFTER_SEND
HardFault pc=0x8001454
exit=3
```

비워진 `m`은 `nullptr`이지만 이 보드의 0번지에는 벡터 테이블이 보입니다. `-Og`에서는 스택의 시작 주소인 `0x20020000`을 측정 번호로 읽고 태연히 끝났습니다. 둘째 실행은 `run.sh`의 기본값인 `-Os`입니다. 여기서는 GCC가 null임을 알아채고 그 자리에 정의되지 않은 명령 `udf`를 넣어 멈췄습니다. 어느 쪽이 될지는 최적화가 정하므로 믿을 수 없습니다. 출력된 `pc`는 이 자리가 아닙니다. `board.cpp`의 핸들러는 메인 스택을 읽는데 태스크는 다른 스택을 쓰기 때문입니다.

그래서 풀에 세 가지 검사를 넣어 두고 제품에도 남깁니다. 공짜는 아닙니다. `pool_give()`는 인터럽트를 막은 채로 슬롯을 차례로 찾고 64바이트를 채우므로, 슬롯이 크거나 많으면 그만큼 인터럽트가 늦어집니다. 큰 버퍼라면 제품에서는 검사에 쓰는 첫 워드만 채웁니다.

| 검사 | 잡는 것 | 놓치는 것 |
| --- | --- | --- |
| 슬롯마다 사용 중 표시. 아니면 거절하고 셈 | 두 번 반납, 풀 밖의 주소 | 그사이 다른 태스크가 받아 간 슬롯의 반납. 새 주인의 것을 빼앗음 |
| 돌려받은 슬롯을 `0xDD`로 채움 | 반납한 뒤에 읽음 | 다시 나간 슬롯. 앞의 `log4` |
| 태스크가 모두 멈춘 뒤 나가 있는 슬롯 수 | 누수. `release()` 뒤 분실, 비우지 않은 큐 | 어느 코드가 잃었는지 |

표시가 없는 풀은 두 번 반납을 그대로 받아들여 한 슬롯을 두 명에게 내줍니다. 빈 슬롯의 주소를 FreeRTOS 큐에 담아 만든 풀에서 그 일이 실제로 나는 것을 [Practical RTOS 4-05](/blog/embedded/rtos/practical-internals/part4-05-memory-pool#rtos-api로-pool을-구성할-때)에서 볼 수 있습니다.

끝나지 않는 펌웨어에는 마지막 줄을 셀 때가 없어 보이지만, 저전력 모드로 들어가거나 펌웨어를 업데이트하기 전처럼 태스크를 멈추는 때가 있습니다. 그때 `drain()`한 다음 `pool_missing()`이 0인지 봅니다. 0이 아니면 숫자를 기록에 남깁니다.

### 인터럽트에서는 소유자를 만들지 않습니다

deleter는 소유자가 사라지는 바로 그 자리에서 돕니다. ISR에서 `MessagePtr`이 사라지면 태스크 전용인 `taskENTER_CRITICAL()`이 ISR에서 불립니다. FreeRTOS의 ARM_CM3 포트는 `configASSERT`를 정의했을 때만 이것을 잡으므로 개발 빌드에는 꼭 정의합니다. 이 글의 `FreeRTOSConfig.h`에는 없습니다. 정의해도 임계 구역 밖에서 들어온 인터럽트만 잡습니다. `configMAX_SYSCALL_INTERRUPT_PRIORITY`보다 급한 인터럽트가 임계 구역 도중에 부르면 조용히 지나갑니다.

간단한 방법은 ISR이 빌리기만 하는 것입니다. 태스크가 메시지를 꺼내 쥔 채로 주소만 ISR에 알려 주고, ISR은 채운 다음 태스크를 깨웁니다. 넘기고 돌려주는 일은 모두 태스크가 합니다. 이때도 인터럽트를 끈 뒤에 슬롯을 돌려줘야 합니다. DMA에 빌려준 버퍼도 같은 규칙을 따릅니다([Part 2-02](/blog/embedded/embedded-cpp/part2-02-raii-patterns#dma는-함수가-끝난-줄-모릅니다)).

## 비용은 얼마인가

`send_reading()`과 같은 일을 하는 함수를 네 가지로 적어 Cortex-M4용으로 컴파일했습니다. `BY_HAND`는 큐가 꽉 찬 갈래에서만 `pool_give()`를 부르는 올바른 raw 판입니다. 풀과 큐는 선언만 두어 인라인되지 않습니다.

<details>
<summary>비교한 코드와 스크립트: cost.cpp, cost.sh</summary>

```cpp title="cost.cpp"
#include <memory>
#include <stdint.h>
struct Message; struct Pool;
extern "C" {                                         // names only, so nothing is inlined
Message* pool_take();              void pool_give(Message*);
Message* pool_take_from(Pool*);    void pool_give_to(Pool*, Message*);
void read_sensor(Message*, uint32_t);
bool queue_send(Message* const* item);
}
struct GiveBack { void operator()(Message* m) const { pool_give(m); } };
struct GiveTo { Pool* pool; void operator()(Message* m) const { pool_give_to(pool, m); } };
using Plain = std::unique_ptr<Message, GiveBack>;
using WithPool = std::unique_ptr<Message, GiveTo>;
static_assert(sizeof(Plain) == sizeof(Message*) && sizeof(WithPool) == 2 * sizeof(Message*));

template <typename Owner> inline bool send(Owner m) {     // Mailbox::send in one function
    Message* raw = m.release();
    if (queue_send(&raw)) return true;
    m.reset(raw);
    return false;
}
bool send_far(Plain m);                              // the same, compiled in another file

#if defined(BY_HAND)
void send_reading(uint32_t seq) {
    Message* m = pool_take();
    if (!m) return;
    read_sensor(m, seq);
    if (!queue_send(&m)) pool_give(m);
}
#elif defined(PLAIN)
void send_reading(uint32_t seq) {
    Plain m(pool_take());
    if (!m) return;
    read_sensor(m.get(), seq);
    send(std::move(m));
}
#elif defined(WITH_POOL)
void send_reading(Pool* pool, uint32_t seq) {
    WithPool m(pool_take_from(pool), {pool});
    if (!m) return;
    read_sensor(m.get(), seq);
    send(std::move(m));
}
#elif defined(FAR)
void send_reading(uint32_t seq) {
    Plain m(pool_take());
    if (!m) return;
    read_sensor(m.get(), seq);
    send_far(std::move(m));
}
#endif
```

```bash title="cost.sh"
#!/bin/bash
# usage: ./cost.sh          code and stack bytes of send_reading(), for four versions
for version in BY_HAND PLAIN WITH_POOL FAR; do
  for level in -Os -O2 -Og -O0; do
    arm-none-eabi-g++ -mcpu=cortex-m4 -mthumb -std=c++17 -fno-exceptions -fno-rtti \
      -D$version $level -fstack-usage -c cost.cpp -o cost.o || exit 1
    code=$(arm-none-eabi-size -A cost.o | awk '/^\.text/ {n += $2} END {print n}')
    echo "$version $level: code $code, stack $(awk -F'\t' '/send_reading/ {print $2}' cost.su)"
  done
done
```

</details>

| 판 | 핸들 크기 | `-Os` | `-O2` | `-Og` | `-O0` | 스택 (`-Os`) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `BY_HAND` | 4 | 36 | 44 | 40 | 92 | 16 |
| `PLAIN` | 4 | 46 | 48 | 100 | 1,424 | 24 |
| `WITH_POOL` | 8 | 86 | 56 | 148 | 1,626 | 32 |
| `FAR` | 4 | 38 | 40 | 58 | 1,194 | 24 |

단위는 바이트이고, 코드에는 함께 만들어진 `unique_ptr`의 함수까지 넣었습니다. `PLAIN`은 풀이 하나뿐인 `GiveBack`, `WITH_POOL`은 풀의 주소를 들고 다니는 deleter, `FAR`는 `send()`가 다른 파일에 있어 인라인되지 않은 경우입니다. `FAR`의 숫자에는 그 파일에 있는 `send()`의 크기가 빠져 있습니다.

`-Os`에서 `PLAIN`은 손으로 쓴 쪽보다 10바이트 큽니다. 반납 앞에 비었는지 묻는 명령이 하나 붙고, `pool_give()`로 곧장 넘어가느라 함수의 끝 정리가 두 벌이 됐기 때문입니다. 소유권을 다루는 별도의 데이터나 함수는 없습니다.

<details>
<summary>명령으로 본 10바이트와 FAR의 차이</summary>

`arm-none-eabi-objdump -dr`로 큐에 넣은 다음을 나란히 놓았습니다.

```text
; BY_HAND, after queue_send        ; PLAIN, after queue_send
cbnz  r0, 20                       cbnz  r0, 2a
ldr   r0, [sp, #4]                 ldr   r0, [sp, #4]
bl    pool_give                    cbz   r0, 2a        ; is it empty?
                                   add   sp, #12
                                   ldmia.w sp!, {r4, r5, lr}
                                   b.w   pool_give
```

`FAR`에서는 `m`이 레지스터에 있을 수 없습니다. 소멸자가 하는 일이 있는 타입은 메모리에 두고 주소로 넘기는 것이 C++ ABI(Application Binary Interface)의 규칙이기 때문입니다. 부르는 쪽이 매개변수의 소멸자도 맡으므로, 넘긴 뒤에 비었는지 확인하는 코드가 여기 남습니다.

</details>

`-O0`에서는 `unique_ptr`의 작은 함수들이 그대로 남아 1 KB를 넘습니다. 디버그 빌드가 플래시에 들어가지 않으면 `-Og`를 씁니다.

`WITH_POOL`은 핸들이 두 배입니다. 더 큰 문제는 큐입니다. `release()`가 돌려주는 것은 `Message*`뿐이라 풀의 주소는 큐를 건너지 못합니다. 받는 쪽이 어느 풀인지 따로 알아야 합니다. 풀이 여럿이면 메시지마다 타입을 다르게 하고 큐도 나누거나, 풀 번호를 메시지 안에 적습니다.

## 내 코드에 적용하는 순서

포인터를 넘기는 코드를 찾는 것부터 시작합니다. `grep -rnE 'xQueue(Send|Receive|Overwrite|Reset)|\.release\(\)|\.get\(\)|register_.*callback' src/`의 결과마다 네 가지를 차례로 묻습니다.

1. **누가 돌려주나.** 한 문장으로 적습니다. "보내기에 성공하면 로그 태스크가, 실패하면 센서 태스크가 돌려준다." 문장에 "아마"나 "둘 다"가 들어가면 설계를 먼저 고칩니다. 작은 값이면 복사로 바꿔 질문을 없앱니다.
2. **어떤 타입으로 적나.** 넘기면 `MessagePtr`, 빌리면 `const Message&`입니다. `release()`와 `MessagePtr(raw)`는 `Mailbox` 같은 클래스 하나에만 둡니다. 다른 파일에서 `.release()`가 나오면 그 이유를 묻습니다. 저장되는 주소에는 `Subscription`처럼 끝을 정하는 객체를 둡니다.
3. **실패하면 어떻게 되나.** 풀이 비었을 때, 큐가 꽉 찼을 때, 받는 태스크가 멈췄을 때, 등록한 객체가 먼저 사라질 때를 하나씩 따라가 반납하는 줄을 짚어 봅니다. 큐에 남은 것을 누가 비우는지 정합니다. 보내는 쪽이 `portMAX_DELAY`로 기다린다면 보내는 쪽을 먼저 멈춥니다.
4. **무엇으로 확인하나.** 컴파일은 `-Wall -Werror`와 `[[nodiscard]]`로, PC 시험은 풀에 표시를 넣은 ASan과 TSan, clang-tidy로, 보드는 거절한 반납 수와 남은 슬롯 수로 확인합니다. 큐를 일부러 짧게 하고 받는 쪽을 느리게 해서 3번의 길을 모두 지나게 합니다.

## 정리

- 큐가 꽉 차면 보내려던 쪽의 `MessagePtr`이 돌려줍니다. 받는 쪽이 멈추면 두 태스크가 끝난 뒤 멈추는 코드가 `drain()`으로 돌려줍니다. 콜백을 등록한 객체가 먼저 사라지면 그 객체의 `Subscription`이 등록을 풉니다.
- raw 포인터는 이 길에서 누가 돌려주는지 말하지 않으므로, 누수를 고친 한 줄이 두 번 반납이 됩니다.
- `unique_ptr`과 풀로 돌려주는 deleter면 복사, 표시 없는 이전, 다른 deleter로 옮기는 실수가 컴파일 오류가 됩니다. 힙은 필요 없습니다.
- 바이트로 복사하는 큐 안에는 소유자가 없습니다. `release()`와 재획득을 한 클래스에 가두고, 멈출 때 비웁니다.
- 빌린 참조의 끝은 타입이 모릅니다. 저장하지 않는 것이 기본이고, 저장해야 하면 등록을 푸는 객체를 함께 두고, 도는 중인 콜백이 끝나기를 기다립니다.
- 도구마다 놓치는 것이 다릅니다. 풀에는 ASan 표시를, 보드에는 개수 검사를 넣습니다.

태스크 실험과 크기는 QEMU의 Cortex-M4 모델과 GCC 14.2.1의 결과이고, 실물 보드의 실행 시간은 재지 않았습니다. sanitizer 결과는 macOS arm64에서 얻었습니다.

## 참고 자료

- [C++ Core Guidelines](https://isocpp.github.io/CppCoreGuidelines/CppCoreGuidelines): [I.11](https://isocpp.github.io/CppCoreGuidelines/CppCoreGuidelines#ri-raw), [F.7](https://isocpp.github.io/CppCoreGuidelines/CppCoreGuidelines#rf-smart), [F.24](https://isocpp.github.io/CppCoreGuidelines/CppCoreGuidelines#rf-range), [F.26](https://isocpp.github.io/CppCoreGuidelines/CppCoreGuidelines#rf-unique_ptr), [F.53](https://isocpp.github.io/CppCoreGuidelines/CppCoreGuidelines#rf-value-capture), [F.60](https://isocpp.github.io/CppCoreGuidelines/CppCoreGuidelines#rf-ptr-ref), [C.12](https://isocpp.github.io/CppCoreGuidelines/CppCoreGuidelines#rc-constref), [R.3](https://isocpp.github.io/CppCoreGuidelines/CppCoreGuidelines#rr-ptr), [R.4](https://isocpp.github.io/CppCoreGuidelines/CppCoreGuidelines#rr-ref), [R.32](https://isocpp.github.io/CppCoreGuidelines/CppCoreGuidelines#rr-uniqueptrparam), [R.33](https://isocpp.github.io/CppCoreGuidelines/CppCoreGuidelines#rr-reseat), [CP.22](https://isocpp.github.io/CppCoreGuidelines/CppCoreGuidelines#rconc-unknown), [CP.31](https://isocpp.github.io/CppCoreGuidelines/CppCoreGuidelines#rconc-data-by-value)
- C++23 초안 N4950: [\[unique.ptr.single.modifiers\]](https://timsong-cpp.github.io/cppwp/n4950/unique.ptr.single.modifiers) — `release()`는 비우기만 하고 `reset()`은 deleter를 부름, [\[unique.ptr.single.dtor\]](https://timsong-cpp.github.io/cppwp/n4950/unique.ptr.single.dtor) — 비어 있으면 부르지 않음, [\[basic.types.general\]](https://timsong-cpp.github.io/cppwp/n4950/basic.types.general) — 바이트 복사가 보장되는 타입, [\[class.copy.assign\]](https://timsong-cpp.github.io/cppwp/n4950/class.copy.assign) — 참조 멤버와 지워진 대입, [\[class.dtor\]](https://timsong-cpp.github.io/cppwp/n4950/class.dtor) — 멤버가 사라지는 순서, [\[expr.prim.lambda.capture\]](https://timsong-cpp.github.io/cppwp/n4950/expr.prim.lambda.capture) — 수명이 끝난 것을 참조로 붙잡은 람다
- FreeRTOS V11.2.0: [`queue.h`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/queue.h#L106-L109) — 항목은 바이트 복사로 들어감, `queue.c`의 [보내기](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/queue.c#L2421-L2424)와 [받기](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/queue.c#L2492), [`xQueueGenericReset()`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/queue.c#L318-L325)과 [`vQueueDelete()`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/queue.c#L2257-L2300), [`port.c`의 `vPortEnterCritical()`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM3/port.c#L426-L440) — ISR에서 부르면 걸리는 `configASSERT`
- LLVM 23.1.0 문서: [AddressSanitizer](https://releases.llvm.org/23.1.0/tools/clang/docs/AddressSanitizer.html), [ThreadSanitizer](https://releases.llvm.org/23.1.0/tools/clang/docs/ThreadSanitizer.html) — 32비트 플랫폼을 지원하지 않음, [Lifetime Safety](https://releases.llvm.org/23.1.0/tools/clang/docs/LifetimeSafety.html), [`asan_interface.h`](https://github.com/llvm/llvm-project/blob/llvmorg-23.1.0/compiler-rt/include/sanitizer/asan_interface.h#L61-L84) — 직접 만든 풀에 표시하는 매크로
- clang-tidy 23.1.0: [`bugprone-use-after-move`](https://releases.llvm.org/23.1.0/tools/clang/tools/extra/docs/clang-tidy/checks/bugprone/use-after-move.html), [`bugprone-unused-return-value`](https://releases.llvm.org/23.1.0/tools/clang/tools/extra/docs/clang-tidy/checks/bugprone/unused-return-value.html), [`cppcoreguidelines-owning-memory`](https://releases.llvm.org/23.1.0/tools/clang/tools/extra/docs/clang-tidy/checks/cppcoreguidelines/owning-memory.html) — 풀 함수를 알려 주는 옵션과 흐름을 보지 않는다는 한계
- [Itanium C++ ABI §3.1.2.3](https://itanium-cxx-abi.github.io/cxx-abi/abi.html#non-trivial-parameters) — 소멸자가 있는 타입을 매개변수로 넘기는 방법

## 관련 항목

- [Part 3-09: 스마트 포인터 선택](/blog/embedded/embedded-cpp/part3-09-smart-pointer-choice) — 소유자가 한 명이 아닐 때의 `shared_ptr`과 `weak_ptr`
- [Part 3-03: Pool Allocator 구현](/blog/embedded/embedded-cpp/part3-03-pool-allocator) — 이 글의 풀을 빈 칸을 찾지 않는 구조로 바꾸고, 생성자가 있는 객체를 담는 방법
- [Part 2-02: RAII 실전 패턴](/blog/embedded/embedded-cpp/part2-02-raii-patterns) — 한 함수 안에서 버퍼, DMA, 잠금을 놓는 순서
- [Practical RTOS 4-13: C++ in RTOS](/blog/embedded/rtos/practical-internals/part4-13-cpp-in-rtos) — 값을 복사하는 큐와 mutex를 C++로 감싸기

## 다음 글

[Part 4-01: Intrusive Containers](/blog/embedded/embedded-cpp/part4-01-intrusive-containers) — Part 4에서는 컨테이너를 봅니다. 객체가 다음 객체의 주소를 직접 들고 있어, 할당 없이 목록에 넣고 뺍니다. 목록은 객체를 소유하지 않으므로 이 글의 빌림 규칙이 그대로 이어집니다.
