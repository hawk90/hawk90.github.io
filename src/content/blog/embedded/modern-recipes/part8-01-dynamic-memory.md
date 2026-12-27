---
title: "임베디드 동적 메모리 — malloc 위험·결정성·대안 분석"
slug: "embedded/modern-recipes/part8-01-dynamic-memory"
date: 2026-04-17T09:00:00
description: "빈 공간이 3 KB 남았는데 1 KB 할당이 실패하는 heap을 PC에서 재현하고, 크기와 수명에 따라 정적 버퍼·pool·arena·heap_4·TLSF 가운데 무엇을 쓸지 고릅니다."
series: "Modern Embedded Recipes"
seriesOrder: 89
tags: [recipes, memory, allocator]
topics: ["embedded"]
---

## 한 줄 요약

> **"빈 메모리가 충분해도 할당은 실패할 수 있습니다. 크기와 수명이 정해진 데이터부터 heap에서 빼고, 남은 것에만 할당기를 씁니다."**

## 어떤 상황에서 쓰나

센서 게이트웨이가 메시지를 받아 기록으로 남기고, 가끔 1 KB짜리 보고서를 만들어 서버에 보낸다고 하겠습니다. 책상 위에서는 잘 됩니다. 현장에서 메시지가 몰린 뒤에는 보고서용 `malloc`이 `NULL`을 돌려줍니다. 로그의 남은 heap은 3 KB입니다. 메모리 누수도 아닙니다. 기록을 모두 보내고 나면 다시 정상으로 돌아옵니다.

이 글은 이 고장을 FreeRTOS의 `heap_4.c`로 PC에서 그대로 재현합니다. 그다음 데이터를 크기와 수명에 따라 나누어 같은 상황에서 실패하지 않게 바꿉니다. 마지막에는 heap을 계속 써야 할 때 무엇을 기록하고 어떤 할당기를 고를지 정리합니다.

## 핵심 개념

### 1) 합계가 아니라 이어진 공간이 필요합니다

할당기는 요청한 크기만큼 *이어진* 공간을 돌려줘야 합니다. 주차장에 빈 자리가 열두 칸 있어도 서로 떨어져 있으면 버스 한 대를 세울 수 없는 것과 같습니다. 이렇게 빈 공간이 조각난 상태를 외부 단편화(external fragmentation)라고 합니다.

조각은 수명이 다른 데이터를 번갈아 할당할 때 생깁니다. 게이트웨이는 메시지마다 수신 버퍼와 기록을 하나씩 만듭니다. 수신 버퍼는 해석이 끝나면 반납하지만 기록은 서버에 보낼 때까지 남습니다. 남아 있는 기록이 빈 칸 사이의 칸막이가 됩니다.

![heap 앞부분에 빈 칸 256바이트와 사용 중인 기록 80바이트가 번갈아 놓여 있다. 보고서에는 이어진 1040바이트가 필요하지만 가장 큰 빈 칸은 256바이트다. 빈 공간의 합계는 3120바이트다.](/images/blog/modern-recipes/diagrams/part8-01-fragmented-heap.svg)

그림의 숫자는 아래 실험에서 나온 값입니다. 주황색 막대가 어느 초록색 칸에도 들어가지 않는다는 점을 보면 됩니다.

### 2) PC에서 재현하기

`heap_4.c`는 칩에 의존하는 코드가 거의 없어서 PC에서 컴파일됩니다. 필요한 설정만 담은 작은 헤더 두 개를 만듭니다. 호출자가 하나뿐이므로 태스크 전환을 막는 함수는 비워 둡니다.

```c
// stub/FreeRTOS.h
/* just enough to build heap_4.c on a PC, one caller only */
#pragma once
#include <assert.h>
#include <stddef.h>
#include <stdint.h>
#define configSUPPORT_DYNAMIC_ALLOCATION 1
#define configAPPLICATION_ALLOCATED_HEAP 0
#define configUSE_MALLOC_FAILED_HOOK 0
#define configENABLE_HEAP_PROTECTOR 0
#define configTOTAL_HEAP_SIZE 4096
#define configASSERT(x) assert(x)
#define portBYTE_ALIGNMENT 8
#define portBYTE_ALIGNMENT_MASK 7
#define portPOINTER_SIZE_TYPE uintptr_t
#define portMAX_DELAY 0xffffffffu
#define PRIVILEGED_DATA
#define PRIVILEGED_FUNCTION
#define mtCOVERAGE_TEST_MARKER()
#define traceMALLOC(p, n)
#define traceFREE(p, n)
typedef struct {
    size_t xAvailableHeapSpaceInBytes, xSizeOfLargestFreeBlockInBytes,
           xSizeOfSmallestFreeBlockInBytes, xNumberOfFreeBlocks,
           xMinimumEverFreeBytesRemaining, xNumberOfSuccessfulAllocations,
           xNumberOfSuccessfulFrees;
} HeapStats_t;
void *pvPortMalloc(size_t n);
void vPortFree(void *p);
void vPortGetHeapStats(HeapStats_t *s);
size_t xPortGetFreeHeapSize(void);
```

```c
// stub/task.h
#pragma once
static inline void vTaskSuspendAll(void) { }
static inline int xTaskResumeAll(void) { return 0; }
#define taskENTER_CRITICAL() ((void)0)
#define taskEXIT_CRITICAL() ((void)0)
```

실험은 메시지 12개를 한꺼번에 받고, 수신 버퍼만 반납한 다음 보고서를 할당합니다. 단계마다 `vPortGetHeapStats()`가 알려 주는 빈 공간 합계, 가장 큰 빈 칸, 빈 칸 수를 출력합니다.

```c
// frag.c
#include <stdio.h>
#include "FreeRTOS.h"

enum { MESSAGES = 12, RX_SZ = 240, RECORD_SZ = 60, REPORT_SZ = 1024 };

static void show(const char *when)
{
    HeapStats_t s;
    vPortGetHeapStats(&s);
    printf("%-22s free %4zu, largest %4zu, free blocks %2zu\n", when,
           s.xAvailableHeapSpaceInBytes, s.xSizeOfLargestFreeBlockInBytes,
           s.xNumberOfFreeBlocks);
}

int main(void)
{
    void *rx[MESSAGES], *record[MESSAGES];

    void *report = pvPortMalloc(REPORT_SZ);         /* first use: fine */
    printf("report at boot: %s\n", report ? "ok" : "NULL");
    vPortFree(report);
    show("after boot");

    for (int i = 0; i < MESSAGES; ++i) {            /* a burst of messages */
        rx[i] = pvPortMalloc(RX_SZ);                /* freed after parsing */
        record[i] = pvPortMalloc(RECORD_SZ);        /* kept until uploaded */
        if (!rx[i] || !record[i]) return 1;
    }
    show("burst received");
    for (int i = 0; i < MESSAGES; ++i) vPortFree(rx[i]);
    show("messages parsed");

    report = pvPortMalloc(REPORT_SZ);
    printf("report after burst: %s\n", report ? "ok" : "NULL");
    vPortFree(report);

    for (int i = 0; i < MESSAGES; ++i) vPortFree(record[i]);
    show("records uploaded");
    report = pvPortMalloc(REPORT_SZ);
    printf("report at the end: %s\n", report ? "ok" : "NULL");
    return 0;
}
```

```bash
git clone --depth 1 -b V11.2.0 https://github.com/FreeRTOS/FreeRTOS-Kernel.git
cc -std=c11 -Istub frag.c FreeRTOS-Kernel/portable/MemMang/heap_4.c -o frag
./frag
```

```text
report at boot: ok
after boot             free 4080, largest 4080, free blocks  1
burst received         free   48, largest   48, free blocks  1
messages parsed        free 3120, largest  256, free blocks 13
report after burst: NULL
records uploaded       free 4080, largest 4080, free blocks  1
report at the end: ok
```

셋째 상태가 현장의 고장입니다. 3120바이트가 비었는데 1024바이트를 못 줍니다. 기록까지 반납하면 `heap_4`가 이웃한 빈 칸을 합쳐 4080바이트 한 칸으로 돌아갑니다. 그래서 나중에 상태를 보면 아무 문제가 없어 보입니다.

64비트 PC에서는 할당마다 붙는 헤더가 16바이트입니다. 포인터가 4바이트인 Cortex-M에서 정렬이 8바이트면 헤더는 8바이트로 계산됩니다. 숫자는 달라지지만 같은 순서에서 조각이 생기는 까닭은 같습니다.

### 3) 걸리는 시간도 조각 수를 따라갑니다

`heap_4`는 빈 칸 목록을 주소가 낮은 쪽부터 훑어 처음으로 맞는 칸을 고릅니다. 위의 실패한 요청은 빈 칸 13개를 모두 확인한 뒤에야 `NULL`을 돌려줍니다. 부팅 직후의 같은 요청은 첫 칸에서 끝났습니다. 반납할 때도 주소 순서에 맞는 자리를 찾아 목록을 훑습니다.

코드 한 줄의 실행 시간이 그전까지의 할당 이력에 달려 있습니다. 그래서 평소에 잰 시간은 상한의 근거가 되지 않습니다. 상한은 heap 크기와 가장 작은 블록 크기로 빈 칸의 최대 개수를 구해 계산합니다. 그 최악의 상태를 만들어 재는 방법은 [PRTOS 4-01](/blog/embedded/rtos/practical-internals/part4-01-realtime-memory)에 있습니다. 최악 실행 시간(WCET, Worst-Case Execution Time)을 재는 방법은 [8-12](/blog/embedded/modern-recipes/part8-12-wcet-analysis)에 있습니다.

### 4) 크기와 수명으로 고릅니다

할당기 이름을 고르기 전에 데이터마다 세 가지를 적습니다. 최대 크기, 동시에 살아 있는 최대 개수, 없어지는 시점입니다.

| 데이터의 성격 | 게이트웨이의 예 | 고를 것 | 대신 치르는 비용 |
|---|---|---|---|
| 하나뿐이거나 개수가 고정됨 | 기록 12개 | 정적 배열 | 쓰지 않을 때도 RAM을 차지함 |
| 크기 상한이 같고 하나씩 반납함 | 수신 버퍼 | 고정 크기 pool | 작은 데이터도 블록 하나를 다 씀 |
| 여러 개를 만들고 한꺼번에 버림 | 보고서를 만드는 작업 공간 | arena | 중간에 하나만 반납할 수 없음 |
| 크기도 수명도 미리 모름 | 외부 라이브러리의 할당 | `heap_4`, `heap_5`, TLSF | 단편화, 헤더, 잠금 |

앞의 세 줄은 단편화를 줄이는 것이 아니라 생길 자리를 없앱니다. 대신 최대 개수를 넘으면 실패합니다. 어느 쪽을 고르든 `NULL`을 받았을 때 새 데이터를 버릴지, 보내는 쪽을 기다리게 할지는 따로 정해야 합니다.

## 코드

### 1. 수신 버퍼: 고정 크기 pool

pool은 같은 크기의 사물함을 정해진 수만큼 두는 방식입니다. 어떤 칸이 비어도 다음 요청에 그대로 맞으므로 순서가 뒤섞여도 조각이 생기지 않습니다. 다음은 FreeRTOS 태스크에서 쓰는 256바이트 블록 16개짜리 pool입니다.

```c title="byte-pool.c"
#include <stddef.h>
#include <stdint.h>
#include <stdbool.h>
#include <stdalign.h>
#include "FreeRTOS.h"
#include "task.h"

enum { POOL_N = 16, BLOCK_SZ = 256 };
alignas(max_align_t) static unsigned char pool_buf[POOL_N][BLOCK_SZ];
static bool pool_used[POOL_N];
_Static_assert(BLOCK_SZ % alignof(max_align_t) == 0, "block stride alignment");

void *pool_alloc(void) {
    void *result = NULL;
    taskENTER_CRITICAL();
    for (size_t i = 0; i < POOL_N; ++i) {
        if (!pool_used[i]) {
            pool_used[i] = true;
            result = pool_buf[i];
            break;
        }
    }
    taskEXIT_CRITICAL();
    return result;
}

bool pool_free(void *p) {
    bool released = false;
    taskENTER_CRITICAL();
    for (size_t i = 0; i < POOL_N; ++i) {
        if (p == (void *)pool_buf[i]) {
            released = pool_used[i];
            pool_used[i] = false;
            break;
        }
    }
    taskEXIT_CRITICAL();
    return released;
}
```

`pool_alloc`은 빈 블록이 없으면 `NULL`을 돌려줍니다. `pool_free`는 블록의 시작 주소가 아니거나 이미 반납한 블록이면 `false`를 돌려줍니다. 두 함수 모두 최대 16칸을 확인하므로 걸리는 단계 수에 상한이 있습니다. 그동안 인터럽트가 막히는 시간은 지연 예산에 넣습니다. 칸이 수백 개라면 빈 칸을 목록으로 이어 바로 꺼내는 [O(1) pool](/blog/embedded/embedded-cpp/part3-03-pool-allocator)이 낫습니다.

이 검사가 잡지 못하는 실수가 하나 있습니다. 태스크 A가 반납한 블록을 B가 빌린 뒤 A가 옛 포인터로 다시 반납하면, 주소만 봐서는 B의 블록이 맞으므로 그대로 반납됩니다. 이런 일이 생길 수 있는 경계에서는 포인터 대신 블록 번호와 빌린 횟수를 함께 돌려주고, 반납할 때 횟수가 현재 값과 같은지 확인합니다.

이 두 함수는 태스크 전용입니다. FreeRTOS에서 ISR은 `taskENTER_CRITICAL_FROM_ISR()` 계열을 써야 하므로 같은 함수를 ISR에서 부르지 않습니다. DMA가 채우는 버퍼라면 장치가 쓰는 중인지까지 기록하는 [8-04의 pool](/blog/embedded/modern-recipes/part8-04-dma-allocator)을 씁니다.

### 2. 보고서 작업 공간: arena

보고서를 만드는 동안에는 문자열과 표를 여러 개 만들지만, 보내고 나면 전부 필요 없습니다. arena는 작업대에 앞에서부터 차례로 물건을 놓았다가 일이 끝나면 한 번에 치우는 방식입니다. 할당은 다음 빈 위치를 옮기는 덧셈입니다.

```c title="byte-arena.c"
#include <stddef.h>
#include <stdint.h>
#include <stdbool.h>
#include <stdalign.h>

typedef struct {
    unsigned char *base;
    size_t cap, off;
} arena_t;

bool arena_init(arena_t *a, void *mem, size_t cap) {
    if (!a || !mem || (uintptr_t)mem % alignof(max_align_t) != 0)
        return false;
    *a = (arena_t){ .base = mem, .cap = cap, .off = 0 };
    return true;
}

void *arena_alloc(arena_t *a, size_t n) {
    const size_t mask = alignof(max_align_t) - 1;
    if (!a || !a->base || n == 0 || a->off > a->cap ||
        a->off % alignof(max_align_t) != 0 || n > SIZE_MAX - mask)
        return NULL;
    const size_t rounded = (n + mask) & ~mask;
    if (rounded > a->cap - a->off) return NULL;
    void *result = a->base + a->off;
    a->off += rounded;
    return result;
}

void arena_reset(arena_t *a) { if (a) a->off = 0; }
```

저장소는 호출하는 쪽이 준비합니다. 배열 시작 주소도 정렬되어 있어야 합니다.

```c title="arena-storage.c"
alignas(max_align_t) static unsigned char scratch[1024];
static arena_t request_arena;

bool init_request_arena(void) {
    return arena_init(&request_arena, scratch, sizeof(scratch));
}
```

`arena_alloc`은 크기를 정렬 단위로 올린 값이 남은 공간보다 크면 `NULL`을 돌려주고 위치를 바꾸지 않습니다. `n > SIZE_MAX - mask` 검사는 아주 큰 값을 올림하다가 0 근처로 넘치는 것을 막습니다. 이 검사가 없으면 거대한 요청이 성공한 것처럼 보입니다.

`arena_reset`은 위치만 처음으로 돌립니다. 내용을 지우지 않고 C++ 소멸자도 부르지 않습니다. DMA나 다른 태스크가 아직 이 공간을 읽고 있다면 끝난 뒤에 reset해야 합니다. 한 태스크만 쓰는 구조이며, 정렬은 `max_align_t`까지입니다. 32바이트 캐시 라인 정렬이 필요하면 [8-02](/blog/embedded/modern-recipes/part8-02-memory-alignment)를 함께 봅니다.

### 3. 같은 상황을 다시 돌리기

기록은 정적 배열로, 수신 버퍼는 pool로, 보고서는 arena로 옮겼습니다. 앞과 같은 메시지 12개를 세 번 반복합니다. 이어서 pool을 비워 고갈과 이중 반납도 확인합니다.

```c
// fixed.c
#include <stdio.h>
#include "byte-pool.c"
#include "byte-arena.c"
#include "arena-storage.c"

enum { MESSAGES = 12, RECORD_SZ = 60, REPORT_SZ = 1024 };
static unsigned char record[MESSAGES][RECORD_SZ];   /* kept until uploaded */

int main(void)
{
    void *rx[POOL_N + 1];

    if (!init_request_arena()) return 1;
    for (int round = 1; round <= 3; ++round) {
        for (int i = 0; i < MESSAGES; ++i) {
            rx[i] = pool_alloc();
            if (!rx[i]) return 1;
            record[i][0] = (unsigned char)i;
        }
        for (int i = 0; i < MESSAGES; ++i) pool_free(rx[i]);

        void *report = arena_alloc(&request_arena, REPORT_SZ);
        printf("round %d: report %s\n", round, report ? "ok" : "NULL");
        arena_reset(&request_arena);
    }

    int got = 0;
    while (got <= POOL_N && (rx[got] = pool_alloc()) != NULL) ++got;
    printf("blocks before the pool is empty: %d\n", got);
    int first = pool_free(rx[0]);
    int second = pool_free(rx[0]);
    printf("free the same block twice: %d, %d\n", first, second);
    printf("RAM: pool %zu + flags %zu + records %zu + arena %zu\n",
           sizeof(pool_buf), sizeof(pool_used), sizeof(record), sizeof(scratch));
    return 0;
}
```

```bash
cc -std=c11 -fsanitize=address,undefined -Istub fixed.c -o fixed
./fixed
```

```text
round 1: report ok
round 2: report ok
round 3: report ok
blocks before the pool is empty: 16
free the same block twice: 1, 0
RAM: pool 4096 + flags 16 + records 720 + arena 1024
```

보고서는 더 이상 메시지의 도착 순서에 영향을 받지 않습니다. 대신 RAM은 heap의 4096바이트에서 5856바이트로 늘었습니다. 고정 배치는 메모리를 아끼는 방법이 아니라 *실패하는 조건을 미리 정하는* 방법입니다. 이 구성은 17번째 수신 버퍼에서 실패하고, 그 숫자는 코드에 적혀 있습니다.

5856바이트가 부담이라면 먼저 보고서 1024바이트만 정적 배열로 빼 봅니다. heap 4096바이트를 그대로 두므로 합계는 5120바이트입니다. heap을 함께 줄일 수는 없습니다. 메시지 12개가 heap에서 4032바이트를 쓰기 때문입니다. 실제로 heap을 3072바이트로 줄이면 `frag.c`는 보고서까지 가기도 전에 수신 중에 실패합니다.

### 4. RTOS 객체: 정적 생성

queue와 태스크도 기본 생성 함수는 heap에서 메모리를 얻습니다. FreeRTOS는 저장소를 직접 주는 `...Static` 함수를 함께 제공합니다. `configSUPPORT_STATIC_ALLOCATION`이 1이어야 합니다.

```c title="static-queue.c"
#include <stdint.h>
#include <stdbool.h>
#include "FreeRTOS.h"
#include "queue.h"

typedef struct { uint32_t sequence; uint16_t value; } item_t;
static StaticQueue_t q_control;
static uint8_t q_storage[64 * sizeof(item_t)];
static QueueHandle_t q;

bool init_queue(void) {
    q = xQueueCreateStatic(64, sizeof(item_t), q_storage, &q_control);
    return q != NULL;
}
```

저장소와 제어 블록은 queue를 쓰는 동안 살아 있어야 하므로 `static`으로 둡니다. queue는 원소를 바이트로 복사합니다. 포인터를 넣으면 가리키는 데이터의 수명은 따로 관리해야 합니다. 정적으로 바꾼 것은 이 queue 하나입니다. C 라이브러리나 통신 라이브러리가 heap을 쓰는지는 링크 결과의 `malloc`, `_malloc_r`, `pvPortMalloc` 호출로 따로 확인합니다. newlib의 `printf`는 `malloc`을 거치지 않고 `_malloc_r`을 부릅니다.

## heap을 써야 할 때

### FreeRTOS의 다섯 구현

크기와 수명을 정할 수 없는 데이터가 남으면 heap을 씁니다. FreeRTOS는 구현 파일 하나를 골라 링크합니다.

| 구현 | 할당과 반납 | 고를 때 |
|---|---|---|
| `heap_1` | 할당만 있고 반납 없음 | 부팅 때 만들고 끝까지 쓰는 객체 |
| `heap_2` | 반납은 되지만 이웃한 빈 칸을 합치지 않음 | 새 설계에서는 `heap_4`를 먼저 검토 |
| `heap_3` | C 라이브러리의 `malloc`에 맡김 | 라이브러리와 heap을 하나로 써야 할 때 |
| `heap_4` | 주소순으로 찾고 이웃한 빈 칸을 합침 | 일반적인 기본 선택 |
| `heap_5` | `heap_4` 방식을 떨어진 RAM 여러 곳에 적용 | SRAM이 여러 영역으로 나뉜 칩 |

`heap_5`가 DMA에 맞는 영역을 골라 주지는 않습니다. 구현별 소스와 측정은 [Practical RTOS Internals 4-02](/blog/embedded/rtos/practical-internals/part4-02-freertos-heap)에서 비교합니다.

### 탐색 시간에 상한이 필요하면 TLSF

TLSF(Two-Level Segregated Fit)는 빈 칸을 크기별 목록으로 나누고 비트맵으로 맞는 목록을 바로 찾습니다. 빈 칸이 몇 개든 찾는 단계 수가 일정합니다. 비슷하게 slab은 자주 쓰는 타입마다 같은 크기의 칸을 모아 두는 방식이고, Linux 커널이 씁니다. MCU에서는 앞의 pool이 그 단순한 형태에 해당합니다.

다음은 [mattconte/tlsf 3.1](https://github.com/mattconte/tlsf/tree/deff9ab509341f264addbd3c8ada533678591905)을 64 KB 저장소 위에 올리는 예입니다.

```c title="tlsf-storage.c"
#include <stddef.h>
#include <stdint.h>
#include <stdbool.h>
#include <stdalign.h>
#include "tlsf.h"

alignas(max_align_t) static unsigned char tlsf_mem[64 * 1024];
static tlsf_t allocator;

bool init_allocator(void) {
    if ((uintptr_t)tlsf_mem % tlsf_align_size() != 0) return false;
    allocator = tlsf_create_with_pool(tlsf_mem, sizeof(tlsf_mem));
    return allocator != NULL;
}

void *my_malloc(size_t n) {
    return allocator && n != 0 ? tlsf_malloc(allocator, n) : NULL;
}
void my_free(void *p) { if (allocator && p) tlsf_free(allocator, p); }
```

제어 구조가 저장소 안에 들어가므로 64 KB를 모두 쓸 수는 없습니다. README는 관리 구조가 약 3 KB, 할당마다 4바이트라고 적습니다. 여러 태스크가 쓰면 잠금도 직접 둘러야 합니다. 탐색 단계가 일정하다는 말이 전체 시간이 일정하다는 뜻은 아닙니다. 잠금을 기다린 시간과 그 사이의 인터럽트가 더해집니다. 단편화도 남습니다. 살아 있는 데이터가 빈 칸 사이를 막는 문제는 어느 가변 크기 할당기에서나 생깁니다.

### 실패를 구분할 수 있게 기록하기

`NULL` 하나로는 원인을 알 수 없습니다. 실패한 순간의 빈 공간 합계, 가장 큰 빈 칸, 요청한 크기를 남깁니다. 앞의 두 값은 `heap_4`와 `heap_5`의 `vPortGetHeapStats()`가 주고, 요청한 크기는 할당을 부른 쪽에서 적습니다. 실패할 때마다 불리는 hook은 [6-12](/blog/embedded/modern-recipes/part6-12-rtos-debugging)에 있습니다. 여기에 부하가 끝난 뒤의 상태를 더해야 원인이 갈립니다.

| 실패한 순간 | 부하가 끝난 뒤 | 가까운 원인 | 할 일 |
|---|---|---|---|
| 합계가 요청보다 작음 | 합계가 돌아옴 | 동시에 필요한 양이 heap보다 큼 | 최대 개수를 제한하거나 heap을 키움 |
| 합계가 요청보다 작음 | 합계가 돌아오지 않음 | 반납하지 않은 블록 | 부하를 반복해 누수인지 확인 |
| 합계는 충분, 가장 큰 빈 칸이 작음 | 빈 칸이 다시 합쳐짐 | 함께 살아 있던 데이터가 만든 단편화 | 수명이 긴 것과 큰 것을 heap에서 뺌 |
| 합계는 충분, 가장 큰 빈 칸이 작음 | 조각난 채로 남음 | 반납하지 않은 작은 블록이 칸막이가 됨 | 부하를 반복해 누수인지 확인 |

셋째와 넷째 줄은 실패한 순간의 숫자만으로 나눌 수 없습니다. `frag.c`에서 기록을 끝내 반납하지 않아도 그 순간의 값은 똑같이 합계 3120, 가장 큰 빈 칸 256입니다. 차이는 부하가 끝난 뒤에 드러납니다. 정상이라면 4080바이트 한 칸으로 합쳐지고, 반납하지 않았다면 13조각 그대로입니다.

반납하지 않은 블록이 모두 누수인 것도 아닙니다. 처음 한 번만 할당해 계속 쓰는 버퍼도 합계를 줄입니다. 그래서 같은 부하를 여러 번 반복하고 매번 끝난 뒤의 합계를 비교합니다. 다음은 `frag.c`의 메시지를 8개로 줄이고 보고서를 뺀 부하를 네 번 반복해 얻은 값입니다.

| 경우 | 1회 뒤 합계 | 2회 뒤 | 3회 뒤 | 4회 뒤 |
|---|---:|---:|---:|---:|
| 모두 반납 | 4080 | 4080 | 4080 | 4080 |
| 처음에 60바이트 버퍼 하나를 할당하고 계속 씀 | 4000 | 4000 | 4000 | 4000 |
| 매번 기록 하나를 반납하지 않음 | 4000 | 3920 | 3840 | 3760 |

한 번 줄고 멈추면 계속 쓰는 버퍼입니다. 반복할 때마다 줄면 누수이므로 할당과 반납 횟수의 차이를 호출 위치별로 셉니다.

가장 큰 빈 칸에는 헤더와 정렬 여유도 포함됩니다. 그 값과 똑같은 크기를 요청하면 실패할 수 있습니다.

`heap_4`가 아닌 `malloc`을 쓴다면 현재 사용량을 직접 셉니다. 할당할 때 더하기만 하면 누적 요청량이 되므로, 크기를 블록 앞에 적어 두었다가 반납할 때 뺍니다.

```c title="tracked-allocation.c"
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>

typedef union {
    struct { size_t requested; } info;
    max_align_t alignment;
} tracked_header;
typedef struct { size_t used, peak, fail; } heap_stats_t;
static heap_stats_t g_heap;

static void record_failure(void) {
    if (g_heap.fail != SIZE_MAX) ++g_heap.fail;
}
void *tracked_malloc(size_t n) {
    if (n == 0 || n > SIZE_MAX - sizeof(tracked_header) ||
        n > SIZE_MAX - g_heap.used) {
        record_failure();
        return NULL;
    }
    tracked_header *h = malloc(sizeof(*h) + n);
    if (!h) { record_failure(); return NULL; }
    h->info.requested = n;
    g_heap.used += n;
    if (g_heap.used > g_heap.peak) g_heap.peak = g_heap.used;
    return h + 1;
}
void tracked_free(void *p) {
    if (!p) return;
    tracked_header *h = (tracked_header *)p - 1;
    g_heap.used -= h->info.requested;
    free(h);
}
```

이 값은 요청한 크기의 합이라 `malloc` 자신의 헤더와 정렬 여유는 들어 있지 않습니다. 단일 태스크용이므로 공유하려면 할당과 숫자 갱신을 함께 보호합니다. `tracked_malloc`으로 받은 것은 반드시 `tracked_free`로 반납합니다.

## 측정

앞의 두 프로그램은 PC의 Apple Clang 21.0.0에서 실행했습니다. 조각이 생기는 순서와 거부 동작을 확인한 것이고, 시간은 재지 않았습니다. 태스크가 동시에 부를 때의 동작도 이 실험에는 없습니다. 제품에서는 다음을 더 확인합니다.

- **최대 동시 개수**: 정상 부하가 아니라 통신이 끊겼다가 한꺼번에 밀려오는 상황에서 pool의 최대 사용 수를 셉니다.
- **실패한 다음의 동작**: 빈 블록을 일부러 1개로 줄여 `NULL` 경로를 실행합니다. 버린 메시지 수가 기록되고 다음 메시지부터 회복되는지 봅니다.
- **지연**: 보드에서 인터럽트가 막히는 시간을 잽니다. `heap_4`를 쓴다면 빈 칸이 가장 많은 상태에서 잽니다.

## 자주 보는 함정

> ⚠️ ISR에서 `pvPortMalloc`을 부릅니다.

`heap_4`는 `vTaskSuspendAll()`로 태스크 전환만 막고 빈 칸 목록을 고칩니다. 인터럽트는 그대로 들어오므로 ISR이 같은 목록을 건드리면 목록이 깨집니다. ISR이 쓸 버퍼는 태스크가 미리 빌려 둡니다. ISR에서 불러도 되는 함수를 가리는 방법은 [6-09](/blog/embedded/modern-recipes/part6-09-isr-api)에 있습니다.

> ⚠️ 남은 heap의 합계만 감시합니다.

이 글의 고장은 합계가 3120바이트일 때 났습니다. 가장 큰 빈 칸과 빈 칸 수를 함께 기록해야 보입니다.

> ⚠️ 재시작하면 나으니 누수라고 판단합니다.

재시작은 누수와 단편화를 모두 지웁니다. 같은 부하를 반복하면서 끝난 뒤의 상태를 봅니다. 합계가 매번 줄면 누수이고, 한 칸으로 다시 합쳐지면 부하 중의 단편화입니다.

> ⚠️ `count * size`를 검사 없이 할당 크기로 씁니다.

곱셈이 넘치면 작은 블록을 받고 큰 범위를 씁니다. `count > SIZE_MAX / size`를 먼저 확인합니다. 부호 있는 길이는 음수를 먼저 거부합니다. `size_t`로 바꾸면 아주 큰 양수가 되기 때문입니다.

> ⚠️ 반납한 pool 블록에 계속 씁니다.

블록 안에 목록의 링크를 저장하는 pool이라면 링크가 깨져 다음 할당이 엉뚱한 주소를 돌려줍니다. 이 글의 pool은 상태를 따로 두므로 링크는 깨지지 않지만, 그 블록을 새로 빌린 쪽의 데이터가 바뀝니다.

## 정리

1. 데이터마다 최대 크기, 동시 개수, 없어지는 시점을 적습니다.
2. 정할 수 있는 것은 정적 배열, pool, arena로 옮깁니다. 가장 큰 요청과 가장 오래 사는 데이터가 먼저입니다.
3. 남은 것에만 heap을 쓰고, 실패한 순간의 합계, 가장 큰 빈 칸, 요청한 크기를 기록합니다.
4. 부하가 끝난 뒤 빈 칸이 다시 합쳐지는지 봅니다. 부하를 반복할 때마다 합계가 줄면 누수로 판단합니다.
5. 어느 방식이든 실패했을 때 무엇을 버리고 어떻게 회복할지 정하고 시험합니다.

## 다음 편

[8-02: 메모리 정렬과 패딩](/blog/embedded/modern-recipes/part8-02-memory-alignment)에서는 이 글에서 `max_align_t`로 맞춘 정렬이 왜 필요한지, 구조체에 빈 바이트가 왜 생기는지 다룹니다.

## 관련 항목

- [Practical RTOS Internals 4-02: FreeRTOS Heap_1~5](/blog/embedded/rtos/practical-internals/part4-02-freertos-heap) — 다섯 구현의 소스와 병합 과정을 비교할 때
- [Practical RTOS Internals 4-03: TLSF](/blog/embedded/rtos/practical-internals/part4-03-tlsf) — 두 단계 비트맵으로 빈 칸을 찾는 원리
- [Practical RTOS Internals 4-05: Memory Pool](/blog/embedded/rtos/practical-internals/part4-05-memory-pool) — ISR과 태스크가 함께 쓰는 pool이 필요할 때
- [동적 할당 없는 임베디드 C++](/blog/embedded/embedded-cpp/part3-01-no-dynamic-alloc) — 생성자와 소멸자가 있는 객체를 정적 저장소에 둘 때

## 1차 자료

- [FreeRTOS V11.2.0 heap_4.c](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/MemMang/heap_4.c), [heap_5.c](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/MemMang/heap_5.c) — 헤더 크기, 탐색, 병합, 통계
- [FreeRTOS V11.2.0 queue.h](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/queue.h) — 정적 queue의 저장소와 바이트 복사
- [mattconte/tlsf 3.1](https://github.com/mattconte/tlsf/tree/deff9ab509341f264addbd3c8ada533678591905) — API, 관리 구조 크기, 스레드 안전 범위
- [C11 초안 N1570](https://www.open-std.org/jtc1/sc22/wg14/www/docs/n1570.pdf) 6.2.8, 7.22.3 — 정렬과 할당 함수의 규칙
