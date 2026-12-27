---
title: "SMP Spinlock 구현 — LDREX/STREX·Ticket Lock·MCS·WFE/SEV"
slug: "embedded/rtos/practical-internals/part4-08-spinlock-smp"
date: 2026-05-07T09:40:00
description: "Cortex-M33 두 개가 쓸 spinlock을 LDREX/STREX로 만들면서 EXTEXCLALL, DMB, WFE/SEV가 각각 어떤 고장을 막는지 확인합니다. 부품을 하나씩 뺀 실행 결과와 ticket lock·MCS lock, 증상별 점검표를 함께 정리합니다."
series: "Practical RTOS Internals"
seriesOrder: 40
tags: [spinlock, smp, ldrex, strex, mcs, ticket-lock]
topics: ["embedded", "embedded/rtos"]
---

## 한 줄 요약

> **LDREX/STREX 반복문이 맞아도 두 core가 함께 들어갈 수 있습니다.** 두 core의 쓰기를 함께 보는 감시 장치가 켜져 있는지, 데이터와 lock의 순서를 barrier로 묶었는지, 잠든 core를 깨울 신호가 있는지까지 맞아야 lock이 됩니다.

## 어떤 문제를 푸는가

[4-07](/blog/embedded/rtos/practical-internals/part4-07-smp-rtos)에서는 Cortex-M33 두 개가 카운터 하나를 함께 올렸고, FreeRTOS의 critical section이 값을 지켰습니다. 그 안에서 다른 core를 막은 것이 spinlock입니다. lock을 얻을 때까지 자리를 비우지 않고 계속 확인하는 잠금입니다.

이 lock을 직접 만든다고 합시다. 0이면 비어 있고 1이면 누가 쓰는 중인 변수를 두고, 0을 확인한 뒤 1을 쓰면 될 것 같습니다. 하지만 두 core가 동시에 0을 읽으면 둘 다 들어갑니다. 읽기와 쓰기를 떼어 놓을 수 없게 묶는 명령이 LDREX와 STREX입니다.

그런데 FreeRTOS V11.3.3의 `ARM_CM33_NTZ` 포트를 열어 보면 이 둘 말고도 `dmb`, `wfe`, `sev`, `dsb`에 소유 core와 재귀 횟수까지 붙어 있습니다. 이 글은 가장 작은 lock에서 시작해 이 부품들을 하나씩 붙이고, **빼면 무엇이 고장 나는지**를 봅니다. 어떤 상황에서 spinlock을 고를지는 [Modern Recipes 9-07](/blog/embedded/modern-recipes/part9-07-spinlock-vs-mutex)에서, lock 종류별 처리량은 [Performance Engineering 4-04](/blog/embedded/performance-engineering/part4-04-spinlock)에서 다룹니다.

## 완성된 lock부터 보기

아래가 이 글에서 만들 Cortex-M33용 lock입니다. 컴파일해 명령 배치만 확인했고, 두 core 보드에서 돌려 본 코드는 아닙니다. 실행 결과는 같은 구조를 AArch64로 옮긴 [뒤의 실험](#하나씩-빼서-확인하기)에서 봅니다.

지금은 주석만 훑고, 다음 절부터 한 줄씩 이유를 확인합니다. asm 안의 `%0`, `%1`, `%2`는 아래 콜론 뒤에 적은 `tmp`, lock 주소, 값 1이 차례로 들어갈 레지스터입니다.

```c title="spin-m33.h"
#pragma once
#include <stdint.h>

typedef struct { volatile uint32_t held; } spin_t;

/* Once per core, before that core takes its first lock. */
static inline void spin_init_this_core(void)
{
    *(volatile uint32_t *)0xE000E008 |= 1u << 29;     /* ACTLR.EXTEXCLALL */
    __asm volatile ("dsb \n isb" ::: "memory");
}
static inline void spin_lock(spin_t *l)
{
    uint32_t tmp;
    __asm volatile (
        "1: ldrex  %0, [%1]     \n"     /* read, and watch this address   */
        "   cbz    %0, 2f       \n"
        "   wfe                 \n"     /* held: sleep until an event     */
        "   b      1b           \n"
        "2: strex  %0, %2, [%1] \n"     /* write 1 if nobody else wrote   */
        "   cmp    %0, #0       \n"
        "   bne    1b           \n"     /* lost the race: start over      */
        "   dmb                 \n"     /* lock first, then the data      */
        : "=&l" (tmp) : "r" (&l->held), "r" (1) : "cc", "memory");
}
static inline void spin_unlock(spin_t *l)
{
    __asm volatile (
        "   dmb                 \n"     /* the data first, then unlock    */
        "   str    %1, [%0]     \n"
        "   dsb                 \n"     /* finish the store, then signal  */
        "   sev                 \n"
        : : "r" (&l->held), "r" (0) : "memory");
}
```

LDREX는 값을 읽으면서 "이 주소를 지켜보겠다"고 표시합니다. STREX는 그 표시가 남아 있을 때만 쓰고, 썼으면 0, 못 썼으면 1을 결과 레지스터에 남깁니다. 못 썼다고 예외가 나지는 않습니다. **결과를 검사하지 않으면 lock을 놓친 core가 얻은 줄 알고 들어갑니다.** 그래서 `cmp`와 `bne`로 처음부터 다시 합니다. lock이 1인 동안에는 쓰지 않고 읽기만 하므로, 다른 글의 비교표에서는 TTAS(Test-and-Test-and-Set)에 해당합니다.

LDREX부터 STREX까지는 asm 블록 하나에 넣었습니다. Armv8-M 매뉴얼은 두 명령 사이에 다른 메모리 접근이 없을 때만 반복문이 언젠가 성공한다고 보장합니다. 두 명령을 따로 쓰면 컴파일러가 그 사이에 접근을 끼울 수 있습니다. LDREX와 STREX를 asm 문 두 개로 나눠 `arm-none-eabi-gcc` 16.2.0 `-O0`으로 컴파일하니 실제로 스택 접근이 들어갔습니다.

```text
ldrex  r3, [r3]
str    r3, [r7, #12]
ldr    r3, [r7, #12]
```

Cortex-M0와 M0+에는 LDREX가 없어 assembler가 `selected processor does not support`로 거절합니다. Cortex-M0+ 두 개를 쓰는 RP2040은 대신 칩에 든 하드웨어 spinlock을 씁니다.

## 두 core가 같은 감시 장치를 보는가

LDREX가 남기는 표시는 감시 장치(exclusive monitor)에 기록되고, 감시 장치는 두 곳에 있을 수 있습니다. core 안의 local monitor는 자기 core의 접근만 압니다. 메모리 쪽의 global monitor는 모든 core의 접근을 봅니다. 두 core 사이의 lock에는 global monitor가 필요합니다.

문제는 어느 쪽을 쓸지가 명령이 아니라 **메모리의 속성**으로 정해진다는 점입니다. Cortex-M33은 shareable, 즉 여러 core가 함께 쓴다고 표시된 주소일 때만 LDREX/STREX를 core 밖에 배타적 접근으로 알립니다. 그런데 MPU(Memory Protection Unit)를 설정하지 않았을 때의 기본 메모리 맵에서 SRAM은 non-shareable입니다. 이 상태로 두 core가 동시에 STREX를 하면 각자의 local monitor만 보고 둘 다 성공할 수 있습니다.

![왼쪽은 EXTEXCLALL이 0이라 core마다 자기 감시 장치만 보고 두 STREX가 모두 성공하는 경우, 오른쪽은 EXTEXCLALL이 1이라 공용 감시 장치가 core 0만 성공시키는 경우](/images/blog/rtos/diagrams/part4-08-exclusive-monitors.svg)

고치는 방법은 둘입니다.

- **ACTLR의 EXTEXCLALL(bit 29)을 켭니다.** 주소 속성과 관계없이 모든 LDREX/STREX를 밖으로 알립니다. `spin_init_this_core()`가 이 방법입니다. ACTLR은 core마다 따로 있으므로 **두 core가 각각** 특권 모드에서 실행해야 합니다. TrustZone을 쓰면 Secure와 Non-secure의 ACTLR도 따로이므로, lock을 쓰는 쪽에서 켭니다.
- **MPU로 lock이 있는 영역을 shareable로 표시합니다.** 이것도 core마다 설정합니다. FreeRTOS V11.3.3 포트의 MPU 기능을 켜면 포트가 커널 데이터를 non-shareable로 설정하므로, 이때는 EXTEXCLALL을 켜는 편이 낫습니다.

칩에 global monitor가 있어야 하고, lock도 그 monitor가 지키는 메모리에 있어야 합니다. 예를 들어 Cortex-M33 두 개가 든 RP2350의 global monitor는 SRAM만 지킵니다. 그 밖의 주소에서는 STREX가 항상 실패로 보고되는데, **값은 그대로 써집니다.** 그래서 lock을 이런 곳에 두면 첫 시도가 1을 쓰고도 실패로 끝나고, 다시 읽은 lock은 1입니다. 아무도 쥐지 않은 lock을 모두가 기다리게 됩니다. 앞의 코드와 datasheet의 설명으로 따라간 결과이고, 보드에서 실행한 것은 아닙니다. Pico SDK 2.1.1은 RP2350의 기본 설정에서 core마다 EXTEXCLALL을 켭니다.

FreeRTOS V11.3.3의 `ARM_CM33_NTZ` 포트에는 이 비트나 shareable 영역을 설정하는 코드가 없습니다. 4-07에서 보드마다 직접 채운 항목에 하나를 더해, **보드의 시작 코드가 이 설정을 맡는지** 확인해야 합니다.

> ⚠️ QEMU에서 잘 돌아도 이 설정은 검증되지 않습니다. QEMU 11.2.0은 local monitor와 global monitor를 구현하지 않고 STREX를 PC의 compare-and-swap으로 처리하므로, EXTEXCLALL이 꺼져 있어도 lock이 동작합니다.

## 데이터가 lock보다 늦게 보이지 않는가

한 core만 들어가도 값이 깨질 수 있습니다. core와 컴파일러는 서로 다른 주소의 접근 순서를 바꿀 수 있기 때문입니다. lock을 푸는 쓰기가 데이터 쓰기보다 먼저 보이면, 다음 core는 비어 있는 lock을 얻고도 예전 데이터를 읽습니다.

`spin_lock()`은 lock을 얻은 **뒤에** DMB(Data Memory Barrier)를 두어 데이터 접근이 앞으로 넘어가지 못하게 합니다. 이런 순서를 acquire라고 합니다. `spin_unlock()`은 0을 쓰기 **전에** DMB를 두어 데이터 쓰기가 뒤로 밀리지 못하게 합니다. 이쪽은 release입니다. asm의 `"memory"`는 컴파일러가 순서를 바꾸는 일을 막습니다.

Armv8에는 순서까지 포함한 명령도 있습니다. C11 `atomic_exchange_explicit(l, 1, memory_order_acquire)`와 release store를 `-mcpu=cortex-m33 -O2`로 컴파일하면 DMB 없이 `ldaex`와 `stl`이 나옵니다. AArch64에서는 `ldaxr`와 `stlr`입니다. 순서가 바뀌는 이유는 [1-06](/blog/embedded/rtos/practical-internals/part1-06-sync-basics)에서 예제로 다룹니다.

## 하나씩 빼서 확인하기

부품을 정말 빼면 어떻게 될까요. 같은 구조의 lock을 AArch64로 옮겨 Apple M2 Pro(macOS 27.2.1, Apple clang 21.0.0 `-O2`)에서 돌렸습니다. 스레드 4개가 lock을 잡고 일반 변수를 200만 번씩 올리므로 끝값은 800만이어야 합니다. 표의 앞 열은 사라진 증가 수이고, 뒤 열은 한 스레드가 lock을 약 10 ms 쥐고 있는 동안 기다리는 스레드가 lock을 읽은 횟수입니다. 각각 5번 실행한 최솟값과 최댓값을 적었습니다.

| 빌드 | 사라진 증가 | 기다리며 읽은 횟수 |
|---|---|---|
| 모두 있음, 계속 읽으며 대기 | 0 | 3,153,313~4,901,700 |
| `-DUSE_WFE` WFE로 대기 | 0 | 15,491~23,363 |
| `-DNO_CHECK` STXR 결과 무시 | 219,851~516,071 | — |
| `-DNO_ACQUIRE` acquire 제거 | 32~790 | — |
| `-DNO_RELEASE` release 제거 | 1,080~7,946 | — |

결과 검사를 빼면 크게 틀리니 금방 보입니다. 순서를 빼면 800만 번 중 수십 번만 틀린 실행도 있었습니다. 짧은 시험은 통과하고 나중에 드물게 깨지는 버그가 이런 모습입니다.

이 결과는 Cortex-M33의 고장 빈도가 아닙니다. core의 구조가 달라 M33에서는 다른 빈도로 나타나거나 보이지 않을 수 있고, EXTEXCLALL 문제는 이 실험에 없습니다. 코드에서 무엇을 확인할지를 알려 주는 용도로만 봅니다.

<details>
<summary>실험 코드와 실행 명령</summary>

AArch64의 `ldaxr`·`stxr`·`stlr`는 각각 M33의 `ldaex`·`strex`·`stl`에 해당합니다. macOS와 AArch64 Linux에서 컴파일할 수 있는 코드입니다.

```c title="break-lock.c"
#include <pthread.h>
#include <stdint.h>
#include <stdio.h>
#include <time.h>

#ifdef NO_CHECK
#define CHECK  ""                       /* ignore the STXR result */
#else
#define CHECK  "   cbnz   %w0, 2b       \n"
#endif
#ifdef NO_ACQUIRE
#define LOAD   "ldxr "
#else
#define LOAD   "ldaxr"
#endif
#ifdef NO_RELEASE
#define STORE  "str "
#else
#define STORE  "stlr"
#endif
#ifdef USE_WFE
#define WAIT   "   sevl \n 1: wfe       \n"
#else
#define WAIT   "1:                      \n"
#endif

enum { THREADS = 4, LOOPS = 2000000 };
static _Alignas(128) uint32_t lock;
static _Alignas(128) long counter;
static volatile int go;

static uint32_t take(void)              /* returns how often it read the lock */
{
    uint32_t tmp, reads = 0;
    __asm volatile (
        WAIT
        "2: add    %w1, %w1, #1       \n"
        LOAD "     %w0, [%2]          \n"
        "   cbnz   %w0, 1b            \n"
        "   stxr   %w0, %w3, [%2]     \n"
        CHECK
        : "=&r" (tmp), "+r" (reads) : "r" (&lock), "r" (1) : "memory");
    return reads;
}
static void drop(void)
{
    __asm volatile (STORE " wzr, [%0]" : : "r" (&lock) : "memory");
}
static void *adder(void *arg)
{
    while (!go) {}
    for (int i = 0; i < LOOPS; i++) { take(); counter++; drop(); }
    return arg;
}
static void *holder(void *arg)          /* keeps the lock for 10 ms */
{
    take();
    go = 1;
    nanosleep(&(struct timespec){ .tv_nsec = 10000000 }, NULL);
    drop();
    return arg;
}
int main(void)
{
    pthread_t t[THREADS];
    for (int i = 0; i < THREADS; i++) pthread_create(&t[i], NULL, adder, NULL);
    go = 1;
    for (int i = 0; i < THREADS; i++) pthread_join(t[i], NULL);
    long missing = (long)THREADS * LOOPS - counter;

    go = 0;
    pthread_create(&t[0], NULL, holder, NULL);
    while (!go) {}
    uint32_t reads = take();
    pthread_join(t[0], NULL);
    printf("missing %7ld   reads in 10 ms %8u\n", missing, reads);
}
```

다섯 빌드를 5번씩 실행합니다.

```bash title="break.sh"
for flags in "" -DUSE_WFE -DNO_CHECK -DNO_ACQUIRE -DNO_RELEASE; do
  cc -O2 -Wall -pthread $flags break-lock.c -o break-lock
  for run in 1 2 3 4 5; do printf '%-13s' "$flags"; ./break-lock; done
done
```

</details>

## 기다리는 core를 재우고 깨우기

lock이 잡혀 있을 때 계속 읽으면 core도 메모리 통로도 쉬지 못합니다. WFE(Wait For Event)는 신호가 올 때까지 core를 쉬게 하고, SEV(Send Event)는 모든 core에 신호를 보냅니다. 앞의 표에서 읽은 횟수가 200분의 1 안팎으로 줄어든 이유입니다. 그래도 1만 5천 번 넘게 읽었다는 것은 아무도 lock을 풀지 않았는데 WFE가 그만큼 자주 깼다는 뜻입니다. 무엇이 깨웠는지는 재지 않았습니다.

### lock을 확인한 직후에 신호가 오면

lock이 1인 것을 읽고 WFE를 실행하기 직전에 상대가 lock을 풀고 SEV를 보내면, 신호를 놓치고 영원히 잠들 것 같습니다. 그렇지 않습니다. core마다 신호가 왔다는 사실을 기억하는 1비트짜리 event register가 있습니다. 이미 1이면 WFE는 자지 않고 0으로 지운 뒤 바로 지나갑니다.

1비트라서 몇 번 왔는지, 어느 lock의 신호인지는 모릅니다. 인터럽트처럼 다른 이유로 깰 수도 있습니다. 그래서 **WFE에서 깨면 반드시 lock을 다시 읽습니다.** `spin_lock()`의 `b 1b`가 그 일을 합니다.

### SEV보다 DSB가 먼저인 이유

신호를 기억해도 순서가 틀리면 잠든 채 남을 수 있습니다. SEV는 앞선 메모리 쓰기가 끝나기를 기다리지 않습니다. 신호가 먼저 도착하면 깨어난 core가 아직 1인 lock을 보고 다시 잠듭니다.

![왼쪽은 SEV가 lock 쓰기보다 먼저 도착해 기다리는 core가 1을 읽고 다시 잠드는 순서, 오른쪽은 DSB로 쓰기를 끝낸 뒤 SEV를 보내 0을 읽고 lock을 잡는 순서](/images/blog/rtos/diagrams/part4-08-lost-wakeup.svg)

Armv7-A/R 매뉴얼은 그래서 SEV 앞에 DSB(Data Synchronization Barrier)를 두라고 권합니다. DSB는 앞선 쓰기가 끝날 때까지 뒤 명령을 멈춥니다. FreeRTOS V11.3.3의 `prvSpinUnlock()`은 `str`, `sev`, `dsb` 순서로 이 권고와 다릅니다. 직접 만드는 lock에서는 `str`, `dsb`, `sev` 순서로 씁니다.

### SEV 없는 unlock도 맞을 수 있다

AArch64 실험 코드의 `drop()`에는 SEV가 없습니다. LDXR(AArch64의 LDREX)로 지켜보던 주소에 다른 core가 쓰면 global monitor의 표시가 풀리고, 그 자체가 기다리는 core에 신호가 되기 때문입니다. Armv8-M의 global monitor에도 같은 규칙이 있습니다.

이 방법은 **기다리는 쪽이 LDREX로 표시를 남긴 채 WFE에 들어갈 때만** 통합니다. 일반 읽기로 확인했거나, 잠들기 전에 CLREX(Clear Exclusive)로 표시를 지웠다면 SEV가 필요합니다. FreeRTOS 포트의 `prvSpinTrylock()`은 lock이 잡혀 있으면 `clrex`를 실행하므로 unlock의 SEV를 지우면 안 됩니다. 이 글의 M33 lock은 표시를 남기지만, monitor가 지키는 범위가 칩마다 다르므로 SEV도 보냅니다.

## 같은 core가 lock을 또 잡으면

여기까지는 다른 core만 생각했습니다. task가 lock을 쥔 채 같은 core에서 인터럽트가 들어오고, ISR(Interrupt Service Routine)이 같은 lock을 기다리면 끝나지 않습니다. ISR이 끝나야 task가 돌아와 lock을 풀 수 있기 때문입니다.

ISR과 함께 쓰는 lock은 **인터럽트를 먼저 막고 lock을 잡습니다.** 풀 때는 반대로 합니다. 인터럽트 상태를 저장하고 되돌리는 방법은 [3-01](/blog/embedded/rtos/practical-internals/part3-01-critical-section)에 있습니다. task끼리만 쓰더라도 같은 순서가 필요합니다. lock을 쥔 task가 선점되면 다른 core는 그 task가 다시 돌 때까지 헛돌기 때문입니다.

함수가 lock을 쥔 채 같은 lock을 잡는 다른 함수를 부르는 경우는 인터럽트를 막아도 멈춥니다. FreeRTOS의 `vPortRecursiveLock()`은 lock마다 소유 core와 횟수를 기록해 이를 허용합니다.

| 상황 | `vPortRecursiveLock()`의 처리 |
|---|---|
| 비어 있음 | 소유 core를 적고 횟수를 1로 둡니다. |
| 이 core가 이미 소유 | 기다리지 않고 횟수만 올립니다. |
| 다른 core가 소유 | WFE로 기다렸다가 다시 시도합니다. |
| 풀기 | 횟수를 내리고, 0이 되면 소유 표시를 지운 뒤 lock을 풉니다. |

ESP-IDF v5.4도 같은 부품을 `portMUX_TYPE` 하나에 넣었습니다. `taskENTER_CRITICAL(&mux)`가 인터럽트를 막고, 소유 core와 중첩 횟수가 든 spinlock을 잡습니다. 이미 이런 API가 있는 RTOS라면 직접 만든 lock보다 API를 씁니다. 공유 데이터마다 lock을 하나 두고 짧게 감쌉니다.

```c
static portMUX_TYPE mux = portMUX_INITIALIZER_UNLOCKED;

void update_shared(void)
{
    taskENTER_CRITICAL(&mux);      /* in an ISR: taskENTER_CRITICAL_ISR(&mux) */
    shared_count++;
    taskEXIT_CRITICAL(&mux);       /* in an ISR: taskEXIT_CRITICAL_ISR(&mux) */
}
```

ESP-IDF 문서는 이 구간 안에서 FreeRTOS API나 기다리는 함수를 부르지 말라고 합니다. 이 코드는 ESP32에서 실행하지 않았습니다.

## 기다린 순서를 지키는 Ticket Lock

지금까지의 lock에는 줄이 없습니다. 풀리는 순간 STREX에 먼저 성공한 core가 가져가므로, 운이 나쁜 core는 여러 번 밀릴 수 있습니다. [Performance Engineering 4-04](/blog/embedded/performance-engineering/part4-04-spinlock)가 가상 머신에서 스레드 4개로 lock을 약 100 µs씩 쥐며 쟀을 때, 느린 쪽 1%의 경계(p99)가 되는 대기 시간은 순서 없는 TTAS가 3,089 µs, ticket lock이 245 µs였습니다. core가 둘이고 lock을 드물게 잡는다면 대개 이것으로 충분합니다. 여러 core가 계속 다투고 최대 대기 시간을 따져야 한다면 순서가 필요합니다.

ticket lock은 은행 번호표와 같습니다. `next`에서 번호를 뽑고 `serving`이 내 번호가 될 때까지 기다립니다. 먼저 뽑은 core가 먼저 들어가므로, 기다리는 시간은 앞에 선 core들이 lock을 쥐는 시간으로 정해집니다. 앞에 선 core가 도중에 선점되거나 인터럽트로 멈추지 않을 때의 이야기입니다.

먼저 두 lock이 함께 쓸 대기 함수를 만듭니다. `wait_change()`는 LDREX로 표시를 남기고 값이 그대로일 때만 WFE에 들어갑니다. C11 atomic은 target에 맞는 명령으로 컴파일됩니다.

```c title="queue-locks.h (1/3)"
#pragma once
#include <stdatomic.h>
#include <stddef.h>
#include <stdint.h>

/* Sleep while *p still holds `seen`. May return early, so always recheck. */
static inline void wait_change(_Atomic uint32_t *p, uint32_t seen)
{
    uint32_t now;
#ifdef __aarch64__
    __asm volatile ("ldxr %w0, [%1] \n cmp %w0, %w2 \n b.ne 1f \n wfe \n 1:"
                    : "=&r" (now) : "r" (p), "r" (seen) : "cc", "memory");
#else
    __asm volatile ("ldrex %0, [%1] \n cmp %0, %2 \n bne 1f \n wfe \n 1:"
                    : "=&r" (now) : "r" (p), "r" (seen) : "cc", "memory");
#endif
}
static inline void wake_waiters(void)
{
#ifndef __aarch64__
    __asm volatile ("dsb \n sev" ::: "memory");
#endif
}
```

ticket lock은 이 함수로 `serving`이 바뀌기를 기다립니다.

```c title="queue-locks.h (2/3)"
typedef struct { _Atomic uint32_t next, serving; } ticket_t;

static inline void ticket_lock(ticket_t *l)
{
    uint32_t mine = atomic_fetch_add_explicit(&l->next, 1, memory_order_relaxed);
    uint32_t now;
    while ((now = atomic_load_explicit(&l->serving, memory_order_acquire)) != mine)
        wait_change(&l->serving, now);
}
static inline void ticket_unlock(ticket_t *l)
{
    uint32_t now = atomic_load_explicit(&l->serving, memory_order_relaxed);
    atomic_store_explicit(&l->serving, now + 1, memory_order_release);
    wake_waiters();
}
```

번호는 2^32에서 0으로 돌아가지만, 같은지만 비교하므로 동시에 기다리는 수가 2^32보다 적으면 문제가 없습니다. 대신 줄을 건너뛸 수 없습니다. 앞 번호를 뽑은 core가 멈추면 뒤가 모두 멈춥니다. 그래서 **번호를 뽑기 전에** 인터럽트를 막습니다. Linux v6.12의 32비트 Arm용 spinlock이 WFE로 기다리는 ticket lock입니다.

## 다음 core만 깨우는 MCS Lock

ticket lock을 풀면 모두가 보던 `serving`이 바뀝니다. 기다리던 core가 전부 깨어나 읽고, 한 core만 빼고 다시 잠듭니다. core가 많을수록 헛일이 늘어납니다.

MCS lock(고안한 Mellor-Crummey와 Scott의 이름)은 core마다 자기 node를 만들어 줄 끝에 붙이고 **자기 node만** 봅니다. 푸는 core는 바로 다음 node의 `waiting`만 0으로 바꿉니다.

![왼쪽 ticket lock은 B와 C가 serving 하나를 함께 보고, 오른쪽 MCS lock은 B와 C가 각자 자기 node의 waiting을 보며 A가 B의 값만 바꾸는 구조](/images/blog/rtos/diagrams/part4-08-ticket-mcs.svg)

아래에서 `tail`은 줄의 마지막 node입니다. 새로 온 core는 `tail`을 자기 node로 바꾸면서 앞사람을 알아냅니다.

```c title="queue-locks.h (3/3)"
typedef struct mcs_node {
    _Atomic(struct mcs_node *) next;
    _Atomic uint32_t waiting;
} mcs_node_t;
typedef struct { _Atomic(mcs_node_t *) tail; } mcs_t;

static inline void mcs_lock(mcs_t *l, mcs_node_t *me)
{
    atomic_store_explicit(&me->next, NULL, memory_order_relaxed);
    atomic_store_explicit(&me->waiting, 1, memory_order_relaxed);
    mcs_node_t *prev = atomic_exchange_explicit(&l->tail, me, memory_order_acq_rel);
    if (prev == NULL) return;                   /* nobody ahead of us */
    atomic_store_explicit(&prev->next, me, memory_order_release);
    while (atomic_load_explicit(&me->waiting, memory_order_acquire))
        wait_change(&me->waiting, 1);
}
static inline void mcs_unlock(mcs_t *l, mcs_node_t *me)
{
    mcs_node_t *next = atomic_load_explicit(&me->next, memory_order_acquire);
    if (next == NULL) {
        mcs_node_t *expected = me;
        if (atomic_compare_exchange_strong_explicit(&l->tail, &expected, NULL,
                memory_order_release, memory_order_relaxed)) return;
        while ((next = atomic_load_explicit(&me->next, memory_order_acquire)) == NULL) {}
    }
    atomic_store_explicit(&next->waiting, 0, memory_order_release);
    wake_waiters();
}
```

`mcs_unlock()`의 마지막 `while`은 새 core가 `tail`은 바꿨지만 앞 node의 `next`에는 아직 자신을 적지 못한 짧은 틈을 기다립니다. node는 unlock이 끝날 때까지 살아 있어야 합니다. 스택에 둔 node라면 lock을 쥔 함수가 먼저 반환하면 안 되고, 한 node로 lock 두 개를 동시에 잡아도 안 됩니다.

다음 core만 깨는 효과에는 조건이 있습니다. SEV는 모든 core를 깨우므로 SEV를 쓰는 M33 코드에서는 이 이점이 사라집니다. AArch64처럼 monitor의 신호만 쓸 때 효과가 있고, 그때도 node들이 감시 단위 하나에 함께 들어가지 않게 떨어뜨려야 합니다. core 두 개짜리 MCU라면 기다리는 core가 많아야 하나이니 MCS를 쓸 이유가 거의 없습니다.

두 lock은 스레드 4개가 각각 10만 번씩 증가시키는 시험에서 값을 지켰습니다. 순서나 속도를 잰 결과는 아닙니다.

```text
ticket 400000  mcs 400000  expected 400000
```

<details>
<summary>ticket·MCS 시험 코드</summary>

`queue-locks.h`의 세 조각을 한 파일로 이어 붙인 뒤 `cc -O2 -Wall -pthread queue-test.c -o queue-test`로 빌드합니다.

```c title="queue-test.c"
#include <pthread.h>
#include <stdio.h>
#include "queue-locks.h"

enum { THREADS = 4, LOOPS = 100000 };
static _Alignas(128) ticket_t ticket;
static _Alignas(128) mcs_t mcs;
static _Alignas(128) long counter[2];

static void *worker(void *arg)
{
    _Alignas(128) mcs_node_t node;      /* one node per waiter */
    for (int i = 0; i < LOOPS; i++) {
        ticket_lock(&ticket);
        counter[0]++;
        ticket_unlock(&ticket);
        mcs_lock(&mcs, &node);
        counter[1]++;
        mcs_unlock(&mcs, &node);
    }
    return arg;
}
int main(void)
{
    pthread_t t[THREADS];
    for (int i = 0; i < THREADS; i++) pthread_create(&t[i], NULL, worker, NULL);
    for (int i = 0; i < THREADS; i++) pthread_join(t[i], NULL);
    printf("ticket %ld  mcs %ld  expected %d\n",
           counter[0], counter[1], THREADS * LOOPS);
}
```

</details>

## AArch64에서는 반복문이 없을 수도 있다

Cortex-A로 옮기면 같은 C 코드가 다른 명령이 됩니다. Armv8.1의 LSE(Large System Extensions)는 읽고 바꾸고 쓰는 일을 명령 하나로 합니다. `atomic_exchange_explicit(l, 1, memory_order_acquire)`를 `aarch64-elf-gcc` 16.2.0 `-O2`로 컴파일한 결과입니다.

| 추가 옵션 | 나온 코드 |
|---|---|
| 없음 | `__aarch64_swp4_acq` 함수 호출. LSE가 있다고 표시되어 있으면 `swpa`를, 아니면 `ldaxr`·`stxr`를 씁니다. |
| `-march=armv8.1-a` | `swpa` 명령 하나. LSE가 없는 core에서는 쓸 수 없습니다. |
| `-mno-outline-atomics` | `ldaxr`·`stxr` 반복문 |

bare-metal에서 `undefined reference to '__aarch64_swp4_acq'`가 나오면 `libgcc`를 링크하지 않은 것입니다. Linux에서는 프로그램이 시작할 때 CPU를 확인해 LSE 표시를 켭니다. 이 bare-metal 툴체인의 `libgcc`에는 표시를 켜는 코드가 없어 항상 `ldaxr`·`stxr` 쪽으로 갑니다. LSE를 쓰려면 `-march`로 지정합니다. LSE로 lock을 잡더라도 WFE로 기다리려면 LDXR로 표시를 남기거나 unlock에서 SEV를 보내야 합니다.

## 자주 보는 함정

> ⚠️ core 1에서 EXTEXCLALL을 빠뜨림

core 0의 `main()`에서 한 번만 설정하면 core 1의 STREX는 여전히 자기 local monitor만 봅니다. core마다 거치는 시작 코드에 넣습니다.

> ⚠️ lock을 쥔 채 block하는 함수를 부름

`vTaskDelay()`나 queue 대기로 task가 물러나면 다른 core는 lock이 풀릴 때까지 돕니다. lock 안에서는 값만 복사하고, 오래 걸리는 일은 푼 뒤에 합니다.

> ⚠️ lock 두 개를 서로 다른 순서로 잡음

core 0이 A 다음 B를, core 1이 B 다음 A를 기다리면 둘 다 멈춥니다. 모든 코드가 같은 순서로 잡도록 정합니다. FreeRTOS SMP도 task lock 다음 ISR lock으로 순서를 고정합니다.

## 증상으로 원인 좁히기

lock이 의심될 때는 디버거로 두 core를 함께 멈추고, 각 PC와 lock 변수부터 봅니다.

| 증상 | 먼저 볼 곳 |
|---|---|
| 두 core가 critical section 안에 함께 있음 | 두 core의 ACTLR bit 29나 MPU의 shareable 설정, STREX 결과 검사 |
| QEMU에서는 되고 보드에서만 값이 깨짐 | 위 설정과 lock 앞뒤의 DMB |
| lock이 1인데 쥔 core가 없음 | lock 주소를 global monitor가 지키는지(RP2350이면 SRAM인지), lock을 쥔 채 지워진 task가 있는지 |
| lock이 0인데 STREX가 계속 실패 | LDREX와 STREX 사이에 메모리 접근이 있는지, 칩에 global monitor가 있는지 |
| lock이 0인데 한 core가 WFE에서 멈춤 | unlock의 DSB와 SEV 순서, CLREX를 쓰면서 SEV를 뺐는지. QEMU라면 11.0이나 11.1인지 |
| lock이 1이고 그 lock을 쥔 core가 ISR에서 기다림 | 인터럽트를 막기 전에 lock을 잡았는지 |
| 여러 core가 기다리고 lock을 쥔 task는 실행 중이 아님 | lock을 쥔 채 선점되거나 block했는지 |

QEMU 항목은 SEV를 받을 core가 막 WFE에 들어갈 때 신호를 잃던 버그입니다. 11.2.0 소스에는 이를 막는 잠금이 들어 있습니다.

## 정리

- STREX는 실패해도 조용합니다. 결과를 검사하고 처음부터 다시 합니다.
- 두 core의 lock은 global monitor를 거쳐야 합니다. MPU를 쓰지 않는 Cortex-M33에서는 core마다 EXTEXCLALL을 켭니다.
- lock을 얻은 뒤와 풀기 전에 순서를 묶습니다. 이 순서가 빠진 lock은 짧은 시험을 통과할 수 있습니다.
- WFE에서 깨면 lock을 다시 읽고, 풀 때는 쓰기, DSB, SEV 순서로 합니다.
- ISR과 함께 쓰면 인터럽트를 먼저 막습니다. 여러 core가 계속 다툴 때 ticket lock을, core가 많을 때 MCS lock을 검토합니다.

다음 [4-09](/blog/embedded/rtos/practical-internals/part4-09-software-timer)에서는 task 하나로 여러 소프트웨어 타이머를 처리하는 구조를 봅니다.

## 근거 자료

- Arm: [Armv8-M Architecture Reference Manual(DDI 0553B.z)](https://developer.arm.com/documentation/ddi0553/latest/) B2.1.1(WFE와 event register), B8.1(기본 메모리 맵), B9.2~B9.5(monitor와 LDREX/STREX 제약)
- Arm: [Cortex-M33 TRM r1p0](https://developer.arm.com/documentation/100230/0100/)의 ACTLR.EXTEXCLALL, [Armv7-A/R Architecture Reference Manual(DDI 0406C.d)](https://developer.arm.com/documentation/ddi0406/cd/) B1.8.13(SEV 앞의 DSB), [A-profile Architecture Reference Manual(DDI 0487N.a)](https://developer.arm.com/documentation/ddi0487/latest/) B2.12(monitor가 풀릴 때의 신호)
- FreeRTOS-Kernel V11.3.3: [ARM_CM33_NTZ port.c](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.3.3/portable/GCC/ARM_CM33_NTZ/non_secure/port.c#L2415-L2575)의 `prvSpinTrylock()`, `prvSpinUnlock()`, `vPortRecursiveLock()`
- Raspberry Pi: [RP2350 datasheet](https://datasheets.raspberrypi.com/rp2350/rp2350-datasheet.pdf) 2.1.6(Global Exclusive Monitor), [Pico SDK 2.1.1 sync_spin_lock.c](https://github.com/raspberrypi/pico-sdk/blob/2.1.1/src/rp2_common/hardware_sync_spin_lock/sync_spin_lock.c), [RP2040 datasheet](https://datasheets.raspberrypi.com/rp2040/rp2040-datasheet.pdf) 2.3.1.3(Hardware Spinlocks)
- QEMU v11.2.0: [translate.c](https://gitlab.com/qemu-project/qemu/-/blob/v11.2.0/target/arm/tcg/translate.c#L2082-L2155)의 STREX 처리, [이슈 4670](https://gitlab.com/qemu-project/qemu/-/issues/4670)(SEV 신호를 잃는 버그)
- Linux v6.12: [32비트 Arm spinlock.h](https://github.com/torvalds/linux/blob/v6.12/arch/arm/include/asm/spinlock.h)(WFE를 쓰는 ticket lock). Trusted Firmware-A v2.15.0: [AArch64 spinlock.c](https://github.com/ARM-software/arm-trusted-firmware/blob/v2.15.0/lib/locks/exclusive/aarch64/spinlock.c)(LSE에서 SEV가 필요한 이유)
- [Mellor-Crummey·Scott의 의사 코드](https://www.cs.rochester.edu/research/synchronization/pseudocode/ss.html): ticket lock과 MCS lock의 원형
- ESP-IDF: [v5.4 FreeRTOS 문서](https://docs.espressif.com/projects/esp-idf/en/v5.4/esp32/api-reference/system/freertos_idf.html)(critical section), [v5.4.2 spinlock.h](https://github.com/espressif/esp-idf/blob/v5.4.2/components/esp_hw_support/include/spinlock.h)(소유 core와 중첩 횟수)
- GCC: [AArch64 Options](https://gcc.gnu.org/onlinedocs/gcc/AArch64-Options.html)의 `-moutline-atomics`

## 관련 항목

- [1-06: 동기화 기초](/blog/embedded/rtos/practical-internals/part1-06-sync-basics) — LDREX/STREX와 memory ordering을 처음 만나는 글
- [3-01: Critical Section](/blog/embedded/rtos/practical-internals/part3-01-critical-section) — lock을 잡기 전에 인터럽트를 막고 되돌리는 방법
- [4-07: SMP RTOS 설계](/blog/embedded/rtos/practical-internals/part4-07-smp-rtos) — 이 lock을 쓰는 커널과 두 core 실험 보드
- [Modern Recipes 9-07: Spinlock vs Mutex](/blog/embedded/modern-recipes/part9-07-spinlock-vs-mutex) — 어떤 잠금을 고를지 정하는 기준
- [Performance Engineering 4-04: Spinlock](/blog/embedded/performance-engineering/part4-04-spinlock) — lock 종류별 처리량과 cache 비용
