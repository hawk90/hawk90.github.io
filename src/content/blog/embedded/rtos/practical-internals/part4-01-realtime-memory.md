---
title: "실시간 메모리 요구사항 — Determinism·Fragmentation·WCET"
slug: "embedded/rtos/practical-internals/part4-01-realtime-memory"
date: 2026-05-07T09:33:00
description: "FreeRTOS heap_4의 할당 비용이 free block 수에 따라 얼마나 늘어나는지 QEMU에서 명령어 수로 세고, 최악의 경우를 계산해 static·pool·TLSF·heap 가운데 고르는 기준을 정합니다."
series: "Practical RTOS Internals"
seriesOrder: 33
tags: [memory, determinism, fragmentation, wcet]
draft: false
topics: ["embedded", "embedded/rtos"]
---

## 한 줄 요약

> **실시간 코드에서는 평균 할당 시간이 아니라 최악의 할당 시간이 필요합니다.** FreeRTOS `heap_4`의 최악은 heap에 생길 수 있는 free block 수로 계산할 수 있고, 그 값이 deadline에 들어가지 않으면 다른 할당 방식을 씁니다.

## 어떤 문제를 푸는가

1 ms마다 도는 제어 task가 메시지를 만들 때마다 `pvPortMalloc()`을 부른다고 합시다. 시험할 때는 늘 빨리 끝났는데, 며칠 켜 둔 제품에서 가끔 주기를 놓칩니다. 코드도 입력도 같은데 heap의 상태만 달라진 것입니다.

식당 좌석 배정에 비유하면, 손님(요청)이 올 때마다 빈 자리를 처음부터 훑어보는 지배인은 손님이 적을 때는 빠르지만 빈 자리가 여기저기 흩어지면 오래 걸립니다. allocator도 같습니다. 같은 `malloc()`이라도 heap에 빈 조각이 몇 개 있느냐에 따라 걸리는 시간이 달라집니다.

실시간 시스템에서 말하는 WCET(Worst-Case Execution Time)는 어떤 상태에서도 넘지 않는 실행 시간의 상한입니다([1-10](/blog/embedded/rtos/practical-internals/part1-10-realtime-analysis)). heap 상태가 달라져도 할당 시간이 이 상한 안에서 예측되는 성질을 결정성(determinism)이라고 합니다. 이 글은 `heap_4`에서 그 상한을 정하는 값이 무엇인지 재고, 상한이 너무 클 때 쓸 수 있는 다른 방식을 비교합니다. C의 `malloc()`과 FreeRTOS task를 써 본 독자를 대상으로 합니다.

## heap_4의 최악은 free block 수가 정합니다

FreeRTOS V11.2.0의 [`heap_4.c`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/MemMang/heap_4.c)에서 `pvPortMalloc()`은 다음 순서로 움직입니다.

1. `vTaskSuspendAll()`로 scheduler를 멈춥니다. 그동안 다른 task로 바뀌지 않습니다.
2. free block을 주소 순서로 연결한 free list를 앞에서부터 훑어, 충분히 큰 첫 block을 찾습니다(first fit).
3. 남는 공간이 16 byte보다 크면 잘라서 free list에 돌려놓고 scheduler를 다시 켭니다.

2번에서 훑는 횟수는 최대 free block의 수입니다. 이 비용이 얼마나 커지는지 재려고 16 byte block을 연달아 잡은 뒤 하나 걸러 하나씩 반납했습니다. 반납한 자리는 모두 16 byte 구멍이라, 64 byte 요청은 구멍을 전부 지나쳐야 자리를 찾습니다.

```c title="heap-cost.c (측정 부분)"
#define INSNS(t0, t1) ((((t0) - (t1)) & 0xFFFFFFu) * 10u / 256u) /* 25.6 ticks each */

/* Instructions for one failed or successful pvPortMalloc(64). */
static uint32_t malloc_cost(int *ok) {
    uint32_t t0 = SYST_CVR;
    void *p = pvPortMalloc(64);
    uint32_t t1 = SYST_CVR;
    *ok = p != NULL;
    vPortFree(p);
    return INSNS(t0, t1);
}

static uint32_t free_cost(void *p) {
    uint32_t t0 = SYST_CVR;
    vPortFree(p);
    return INSNS(t0, SYST_CVR);
}

/* Fill 2n blocks of 16 bytes, free every other one, and measure. */
static void run_holes(unsigned n) {
    int ok;
    for (unsigned i = 0; i < 2u * n; i++) block[i] = pvPortMalloc(8);
    for (unsigned i = 0; i < 2u * n; i += 2) vPortFree(block[i]);
    vPortGetHeapStats(&st);
    uint32_t cost = malloc_cost(&ok);
    put("free blocks "); num(st.xNumberOfFreeBlocks);
    put("  malloc "); num(cost); put(ok ? " ok" : " NULL");
    put("  free "); num(free_cost(block[2u * n - 1u])); put("\n");
    for (unsigned i = 1; i < 2u * n - 1u; i += 2) vPortFree(block[i]);
}
```

`put()`과 `num()`은 문자열과 숫자를 UART로 내보내는 함수입니다. `SYST_CVR`은 SysTick 현재값 레지스터이고, `block`과 `st`는 할당한 포인터 배열과 heap 통계를 담는 전역 변수입니다. `configASSERT`를 켠 Cortex-M3 포트를 `arm-none-eabi-gcc` 16.2.0 `-O2`로 빌드하고, heap 크기 65536으로 QEMU 11.2.0의 `mps2-an385` 보드에서 돌렸습니다. 전체 파일은 [글 끝](#직접-돌려-보기)에 있습니다. QEMU를 `-icount shift=10`으로 실행하면 명령어 하나가 가상 시간 1024 ns(2¹⁰ ns)로 고정됩니다. 25 MHz SysTick은 40 ns마다 1 tick이므로 명령어 하나가 1024 ÷ 40 = 25.6 tick입니다. 그래서 tick을 25.6으로 나누면 **실행한 명령어 수**가 됩니다.

```text
free blocks 2  malloc 133 ok  free 120
free blocks 11  malloc 233 ok  free 156
free blocks 101  malloc 1223 ok  free 516
free blocks 501  malloc 5623 ok  free 2116
free blocks 1001  malloc 11123 ok  free 4115
free blocks 2001  malloc 22123 ok  free 8116
worst: free blocks 2048  malloc 22615 NULL  free bytes 32776
```

free block이 1개 늘 때마다 할당은 11개, 해제는 4개의 명령어가 늘었습니다. 할당 쪽은 역어셈블한 탐색 반복문의 길이와 같습니다. 11개 가운데 4개는 포인터가 heap 안에 있는지 보는 `configASSERT` 검사입니다. `vPortFree()`도 반납할 자리를 주소 순서로 찾느라 list를 훑기 때문에 함께 늘어납니다.

마지막 줄은 이 heap에서 free block이 가장 많은 상태입니다. 1 byte 요청도 16 byte를 쓰므로, 16 byte block을 쓰는 중과 빈 것으로 번갈아 놓으면 32 byte마다 구멍이 하나씩 생깁니다. 끝 표시 8 byte를 뺀 65528 byte를 32 byte로 나누면 2047개이고, 맨 끝에 남는 24 byte가 하나를 더해 2048개입니다. 이때 한 번의 할당이 22,615개 명령어를 실행하고도 실패했습니다.

### 숫자를 deadline과 비교하기

O(N)은 "상한이 없다"는 뜻이 아니라 "상한이 heap 상태에 달렸다"는 뜻입니다. heap 크기와 가장 작은 block 크기를 알면 위처럼 최대 N이 나오고, 이 빌드의 할당 비용은 대략 `11 × N + 110`개 명령어입니다.

100 MHz Cortex-M3에서 명령어 하나를 1 cycle로 낙관적으로 잡아도 22,615개는 약 226 µs입니다. 1 ms 주기의 약 23%이고, 그동안 scheduler가 멈춰 있으므로 우선순위가 더 높은 task도 기다립니다. free block이 10개쯤인 평소 상태의 약 2.3 µs만 재고 넘어가면 이 차이를 볼 수 없습니다.

명령어 수는 실제 시간이 아닙니다. flash 대기, 분기, 인터럽트 때문에 실물에서는 더 걸립니다. 빌드 설정에도 좌우됩니다. 같은 코드를 `-Os`로 빌드하면 free block당 13개로 늘었고, `-O2`에서 `configASSERT`를 끄면 7개로 줄어 최악이 약 14,400개가 됐습니다. 제품에서는 최대 free block 상태를 같은 방법으로 만들고, 보드의 cycle counter(`DWT->CYCCNT`, [2-10](/blog/embedded/rtos/practical-internals/part2-10-scheduler-latency#짧은-구간은-cycle-counter로))로 다시 잽니다. 평소 상태에서 한 번 잰 평균이나 최댓값은 상한이 아닙니다.

이 측정은 scheduler를 시작하기 전에 했습니다. 실제 시스템에서는 `xTaskResumeAll()`이 밀린 tick과 깨어난 task를 처리하는 시간도 더해집니다.

## Fragmentation

free block이 많아지면 느려지기만 하는 것이 아니라 요청이 실패하기도 합니다. 외부 단편화(external fragmentation)는 총 free 공간은 충분해도 한 요청을 담는 연속 block이 없는 상태입니다. 주차장에 빈 칸이 50개 있어도 버스 한 대가 설 연속 다섯 칸이 없으면 버스는 못 들어갑니다.

같은 heap에 1000 byte와 96 byte를 번갈아 가득 할당한 뒤, 1000 byte 쪽만 모두 반납했습니다.

![1000 byte와 96 byte를 번갈아 할당한 heap에서 1000 byte만 반납한 모습. 1008 byte 구멍이 96 byte block 사이에 갇혀 2000 byte 요청이 들어갈 자리가 없음](/images/blog/rtos/diagrams/part4-01-fragmentation.svg)

```text
empty avail=65520 largest=65520 freeblocks=1
allocated 117 blocks
after freeing every 1000 avail=59488 largest=1024 freeblocks=59
malloc(2000) NULL
after freeing all avail=65520 largest=65520 freeblocks=1
```

처음의 빈 공간이 앞의 65528이 아니라 65520 byte인 것은 heap 배열이 놓인 주소 때문입니다. 시작 주소가 8의 배수가 아니면 heap_4가 앞뒤를 맞추느라 8 byte를 더 버립니다.

free 공간은 59488 byte인데 가장 큰 block은 1024 byte라 2000 byte 요청이 실패했습니다. 구멍은 대부분 1008 byte이고, 맨 끝 구멍만 1024 byte입니다. 마지막 1000 byte 요청 때 남은 자리가 1024 byte였는데, 1008 byte를 떼면 16 byte만 남으므로 heap_4가 자르지 않고 통째로 내줬기 때문입니다. 구멍 사이마다 96 byte block이 살아 있어 이웃끼리 합칠(coalesce) 수 없습니다. 96 byte block까지 모두 반납하자 다시 65520 byte block 하나가 됐습니다. 4-02에는 task와 큐가 heap을 먼저 쓴 상태의 결과가 있습니다. 그때는 54,320 byte가 54조각으로 비어 있었고 역시 2000 byte를 받지 못했습니다. 그래서 총량만 보면 fragmentation이 보이지 않고, 가장 큰 free block을 같이 봐야 합니다.

internal fragmentation은 헤더·정렬·최소 크기 때문에 요청보다 더 쓰는 공간입니다.

| 요청 | heap_1 소비 | heap_4 소비 | 이유 |
| --- | --- | --- | --- |
| 100 byte | 104 | 112 | 8 byte 정렬, heap_4는 8 byte `BlockLink_t` 헤더 추가 |
| 1 byte | 8 | 16 | heap_4는 헤더를 더한 9 byte를 8 byte 단위로 올림 |

1 byte 요청이 16 byte를 쓰므로 작은 객체를 많이 할당하는 코드에서는 낭비 비율이 커집니다. 앞에서 본 것처럼 최대 free block 수도 이 최소 크기가 정합니다.

## RT 시스템의 메모리 전략

| 전략 | 할당 시간의 상한 | 대가 |
|---|---|---|
| **Static allocation** | 실행 중 할당이 없음 | 최대 사용량만큼 메모리를 미리 잡음 |
| **Memory pool** | free list의 머리 하나를 꺼내는 일정한 작업 | 크기별 낭비, 고갈 처리, lock |
| **TLSF** | 두 단계 bitmap으로 탐색 횟수가 고정 | 구현이 복잡하고 size class 낭비 |
| **heap_4 (FreeRTOS)** | 최대 free block 수에 비례 | 위에서 잰 탐색 비용, fragmentation |
| **heap_5 (FreeRTOS)** | heap_4와 같음 | 떨어진 region을 함께 쓰지만 region 사이는 합치지 않음 |

고르는 순서는 위에서 아래입니다.

1. 부팅 때 만들고 끝까지 쓰는 객체는 **static**으로 둡니다. task, queue, 고정 버퍼가 대부분 여기에 해당합니다.
2. 실행 중에 생겼다 사라지지만 크기가 몇 가지로 정해져 있으면 **pool**을 씁니다. 앞의 제어 task의 메시지가 이 경우입니다.
3. 크기가 다양한데 실시간 task에서 할당해야 하면 **TLSF**를 검토합니다.
4. **heap_4**는 부팅 때만 할당하거나, 최악 비용을 계산해 deadline에 들어가는 것을 확인한 경우에 씁니다.

어느 쪽이든 최대 동시 객체 수와 최대 크기를 먼저 적습니다. 이 두 값이 없으면 pool의 칸 수도, heap_4의 최대 free block 수도 정할 수 없습니다. task stack 크기와 DMA·캐시 요구도 같은 표에 적어 둡니다. 메모리가 모자랄 때 무엇을 할지(버리기, 재시도, 안전 정지)도 함께 정합니다.

## Static Allocation 패턴

FreeRTOS V11.2.0의 task stack 크기는 `StackType_t` 원소 수로 지정합니다. `uint8_t` 배열을 그대로 `StackType_t *` 포인터 인자에 넘기지 않습니다. 아래 함수는 scheduler를 시작하기 전에 한 번만 호출하며, storage는 task보다 오래 살아 있어야 합니다.

```c title="static-task-storage.c"
#include "FreeRTOS.h"
#include "task.h"
static StackType_t sample_stack[256];
static StaticTask_t sample_tcb;
extern void sample_task(void *arg);
TaskHandle_t create_sample_task(void) {
    return xTaskCreateStatic(sample_task, "sample", 256,
                              NULL, 2, sample_stack, &sample_tcb);
}
```

이 코드는 `configSUPPORT_STATIC_ALLOCATION 1`이 필요하고, `configKERNEL_PROVIDED_STATIC_MEMORY`가 0(기본값)이면 application이 `vApplicationGetIdleTaskMemory()`와(timer를 쓰면) `vApplicationGetTimerTaskMemory()`도 제공해야 합니다. 같은 QEMU 환경에서 돌린 결과입니다.

```text
xTaskCreateStatic -> handle, free heap before scheduler=0
sample_task running, stack high water mark 244 words
```

free heap이 0으로 찍힌 것은 heap이 비어서가 아니라, heap_4가 첫 `pvPortMalloc()` 때 초기화되기 때문입니다. 이 시점까지 아무도 heap을 쓰지 않았다는 뜻입니다. 다만 `configSUPPORT_DYNAMIC_ALLOCATION`이 1이면 scheduler 시작 뒤 다른 코드가 heap을 쓸 수 있으니, heap을 아예 쓰지 않으려면 그 설정을 0으로 두고 heap 파일을 링크하지 않습니다.

## Memory Pool

고정 크기 block을 재사용하면 같은 pool 안에서는 위의 1000/96 실행 같은 external fragmentation이 생기지 않습니다. 모든 칸이 같은 크기라 어느 칸이 비어도 다음 요청을 담을 수 있기 때문입니다. 할당은 free list의 첫 칸을 꺼내는 일이라 빈 칸이 몇 개든 비용이 같습니다.

반면 요청보다 큰 block을 쓰는 낭비, 크기별로 따로 잡아 둔 용량, 고갈은 남습니다. [4-05](/blog/embedded/rtos/practical-internals/part4-05-memory-pool)에서 반납을 빠뜨리거나 두 번 한 곳을 찾고 block 수를 정합니다.

## Bounded Allocator — TLSF와 Buddy

TLSF(Two-Level Segregated Fit)는 두 단계 크기 분류와 bitmap으로 free list 전체 탐색을 피합니다. 요청 크기에 해당하는 2단계 bitmap을 먼저 보고, 비어 있으면 1단계 bitmap에서 더 큰 분류를 찾아 그 분류의 2단계 bitmap을 한 번 더 봅니다. bitmap을 많아야 세 번 보고 list의 머리를 꺼내므로, heap_4와 달리 탐색 횟수가 free block 수에 묶이지 않습니다. 캐시 미스나 lock 대기 같은 시스템 쪽 시간은 여전히 남습니다. [4-03](/blog/embedded/rtos/practical-internals/part4-03-tlsf)에서 구현과 예제를 확인합니다.

buddy allocator는 2의 거듭제곱 크기로 block을 쪼개고, 반납할 때 짝(buddy)이 비어 있으면 다시 합칩니다. 쪼개고 합치는 횟수는 크기 단계의 수로 제한됩니다. 대신 요청을 2의 거듭제곱으로 올리므로 internal fragmentation이 큽니다. 예를 들어 1025 byte 요청은 2048 byte를 씁니다.

## 측정: Heap 상태

```c
size_t free_now = xPortGetFreeHeapSize();
size_t min_ever = xPortGetMinimumEverFreeHeapSize();
HeapStats_t stats;
vPortGetHeapStats(&stats);
/* stats.xSizeOfLargestFreeBlockInBytes, stats.xNumberOfFreeBlocks */
```

제품을 오래 돌리는 시험에서는 `xNumberOfFreeBlocks`와 `xSizeOfLargestFreeBlockInBytes`를 주기적으로 기록합니다. `xNumberOfFreeBlocks`가 계속 늘면 할당이 느려지는 중이고, `xSizeOfLargestFreeBlockInBytes`가 줄면 큰 요청이 곧 실패합니다. 요청이 성공할지는 요청 크기에 헤더 8 byte를 더해 8 byte 단위로 올린 값이 가장 큰 free block보다 작거나 같은지로 봅니다.

`vPortGetHeapStats()`는 heap_4와 heap_5에만 있어 heap_1·2·3에서는 링크 오류가 납니다. 이 함수도 scheduler를 멈춘 채 list 전체를 훑습니다. 감시용 task에서 불러도 그동안 우선순위가 높은 task가 기다리므로, 시험 빌드에서 쓰거나 호출 주기를 길게 잡습니다.

## 잘못된 free — MEM34-C와 heap_4의 검사

CERT C의 [MEM34-C](https://cmu-sei.github.io/secure-coding-standards/sei-cert-c-coding-standard/rules/memory-management-mem/mem34-c)는 "Only free memory allocated dynamically", 곧 동적으로 할당한 메모리만 반납하라는 규칙입니다. 동적으로 할당하지 않은 포인터를 `free()`나 `realloc()`에 넘기면 undefined behavior입니다. static 배열과 heap을 섞어 쓰는 코드에서 생기기 쉬운 실수입니다.

FreeRTOS heap_4의 `vPortFree()`는 `configASSERT`로 세 가지를 확인합니다. 포인터가 heap 범위 안인지, 헤더에 할당됨 표시가 있는지, 다음 block 포인터가 NULL인지입니다. static 배열 주소를 넘기면 첫 검사에서 멈춥니다.

```text
vPortFree(&not_heap[2])
ASSERT line 368: ( ( uint8_t * ) ( pxLink ) >= &( ucHeap[ 0 ] ) ) && ( ( uint8_t * ) ( pxLink ) <= &( ucHeap[ configTOTAL_HEAP_SIZE - 1 ] ) )
```

assert를 끈 빌드에서는 범위 검사가 사라집니다. 할당됨 표시가 없으면 아무 일도 하지 않고 돌아가므로 실수가 드러나지 않습니다. 포인터 앞의 값이 우연히 할당된 헤더처럼 보이면 엉뚱한 메모리가 free list에 들어갑니다. 개발 중에는 `configASSERT`를 켜 둡니다.

## Embedded에서 DRAM과 SRAM 분리

메모리 종류에 따라 접근 시간도 달라집니다. TCM(Tightly Coupled Memory)은 캐시를 거치지 않아 접근 시간이 일정하고, 외부 SDRAM은 크지만 느립니다. 그래서 시간에 민감한 버퍼와 큰 버퍼를 다른 영역에 둡니다.

```c
__attribute__((section(".dtcm"))) uint8_t fast_buf[8192];      /* TCM */
__attribute__((section(".sram"))) uint8_t medium_buf[16384];   /* internal SRAM */
__attribute__((section(".sdram"))) uint8_t big_buf[256 * 1024]; /* external SDRAM */
```

section 이름은 예시이고, 실제 이름과 주소는 그 보드의 linker script에 정의돼 있어야 합니다. 빌드한 뒤 map 파일에서 각 변수가 의도한 주소 범위에 놓였는지 확인합니다. DMA(Direct Memory Access)가 접근하지 못하는 영역도 있으므로, DMA 버퍼라면 칩의 reference manual에서 접근 가능 여부를 먼저 봅니다.

## 자주 하는 실수

- **평균 할당 시간만 보고 deadline을 판단합니다.** free block이 최대인 상태를 일부러 만들어 잽니다.
- **총 free 크기만 봅니다.** 큰 요청의 성공 여부는 가장 큰 free block으로 판단합니다.
- **할당만 재고 해제는 재지 않습니다.** heap_4는 해제할 때도 list를 훑습니다.
- **static이면 끝났다고 생각합니다.** 배열 범위·수명·task stack 크기·동시 접근 문제는 static이어도 그대로입니다.
- **ISR에서 `pvPortMalloc()`을 호출합니다.** heap_4는 scheduler만 멈추므로 task 사이의 경쟁만 막고 ISR은 막지 않습니다. FreeRTOS에는 FromISR allocator가 없습니다. ISR에서 쓸 버퍼는 task가 미리 잡아 둡니다.

## 정리

- heap_4의 탐색 횟수는 free block 수가 상한입니다. 이 실험의 빌드에서는 block 하나마다 할당 11개, 해제 4개의 명령어가 늘었습니다.
- 64 KB heap에서 free block은 최대 2048개이고, 그때 할당 한 번이 약 22,600개 명령어입니다. 그동안 scheduler가 멈춥니다.
- free 공간이 59488 byte여도 가장 큰 block이 1024 byte면 2000 byte 요청은 실패합니다.
- static → pool → TLSF → heap_4 순서로 검토하고, heap_4를 쓰면 최대 free block 수로 최악 비용을 계산합니다.

다음 [4-02](/blog/embedded/rtos/practical-internals/part4-02-freertos-heap)에서 FreeRTOS의 heap_1부터 heap_5까지를 소스 수준에서 비교합니다.

## 직접 돌려 보기

새 폴더에 아래 네 파일을 두고 실행합니다. `heap-cost.c`의 `@@` 줄은 [본문의 측정 부분](#heap_4의-최악은-free-block-수가-정합니다)으로 바꿉니다.

```bash
git clone --depth 1 -b V11.2.0 https://github.com/FreeRTOS/FreeRTOS-Kernel k
sh run.sh                  # -O2
sh run.sh -Os
sh run.sh -DNO_ASSERT
```

`stdlib.h`가 없다는 오류가 나면 C 라이브러리가 빠진 컴파일러입니다. Homebrew의 `arm-none-eabi-gcc`가 그렇습니다. 이 프로그램에 필요한 `memset()`은 `heap-cost.c`에 있으므로 짧은 헤더 두 개로 대신할 수 있습니다.

```bash
mkdir nolibc
echo '#include <stddef.h>' > nolibc/stdlib.h
echo '#include <stddef.h>
void *memset(void *, int, size_t);' > nolibc/string.h
sh run.sh -isystem nolibc
```

<details>
<summary>heap-cost.c, FreeRTOSConfig.h, board.ld, run.sh</summary>

```c title="heap-cost.c"
#include <stdint.h>
#include "FreeRTOS.h"
#include "task.h"

#define REG(a)    (*(volatile uint32_t *)(a))
#define SYST_CSR  REG(0xE000E010)
#define SYST_RVR  REG(0xE000E014)
#define SYST_CVR  REG(0xE000E018)
#define UART(o)   REG(0x40004000 + (o))         /* UART0 of the MPS2 boards */

static void put(const char *s) { while (*s) UART(0) = (uint8_t)*s++; }
static void num(uint32_t v)
{
    char b[11], *p = b + 10;
    *p = 0;
    do *--p = (char)('0' + v % 10); while (v /= 10);
    put(p);
}
static void quit(void)                          /* QEMU semihosting: SYS_EXIT */
{
    register int r0 __asm("r0") = 0x18;
    register int r1 __asm("r1") = 0x20026;
    __asm volatile("bkpt 0xab" : : "r"(r0), "r"(r1));
    for (;;) { }
}

static void *block[4100];
static HeapStats_t st;

@@

/* As many 16-byte holes as the heap can hold. */
static void run_worst(void) {
    int ok;
    unsigned count = 0;
    while (count < 4100u && (block[count] = pvPortMalloc(8)) != NULL) count++;
    for (unsigned i = 0; i < count; i += 2) vPortFree(block[i]);
    vPortGetHeapStats(&st);
    uint32_t cost = malloc_cost(&ok);
    put("worst: free blocks "); num(st.xNumberOfFreeBlocks);
    put("  malloc "); num(cost); put(ok ? " ok" : " NULL");
    put("  free bytes "); num(st.xAvailableHeapSpaceInBytes); put("\n");
}

int main(void)
{
    static const unsigned holes[] = { 1, 10, 100, 500, 1000, 2000 };
    UART(8) = 1;                                /* enable TX */
    SYST_RVR = 0xFFFFFF;
    SYST_CVR = 0;
    SYST_CSR = 5;                               /* core clock, no interrupt */
    for (unsigned i = 0; i < sizeof holes / sizeof holes[0]; i++) run_holes(holes[i]);
    run_worst();
    quit();
}

void *memset(void *d, int c, size_t n) { char *p = d; while (n--) *p++ = (char)c; return d; }

extern uint32_t _stack[], _bss[], _ebss[];
void reset(void)
{
    for (uint32_t *p = _bss; p < _ebss; p++) *p = 0;
    main();
}
static void fault(void) { put("fault\n"); quit(); }
__attribute__((section(".vectors"), used))
static void *const vectors[] = { _stack, reset, fault, fault, fault, fault, fault };
```

```c title="FreeRTOSConfig.h"
#ifndef FREERTOS_CONFIG_H
#define FREERTOS_CONFIG_H
#include <stdint.h>
#define configCPU_CLOCK_HZ                    25000000
#define configTICK_RATE_HZ                    1000
#define configTICK_TYPE_WIDTH_IN_BITS         TICK_TYPE_WIDTH_32_BITS
#define configMAX_PRIORITIES                  4
#define configMINIMAL_STACK_SIZE              128
#define configUSE_PREEMPTION                  1
#define configUSE_IDLE_HOOK                   0
#define configUSE_TICK_HOOK                   0
#define configTOTAL_HEAP_SIZE                 65536
#define configPRIO_BITS                       3
#define configKERNEL_INTERRUPT_PRIORITY       (7 << (8 - configPRIO_BITS))
#define configMAX_SYSCALL_INTERRUPT_PRIORITY  (2 << (8 - configPRIO_BITS))
#ifndef NO_ASSERT
#define configASSERT(x) if ((x) == 0) for (;;) { }
#endif
#endif
```

```text title="board.ld"
ENTRY(reset)
MEMORY
{
    FLASH (rx)  : ORIGIN = 0x00000000, LENGTH = 4M
    RAM   (rwx) : ORIGIN = 0x20000000, LENGTH = 4M
}
SECTIONS
{
    .text : { KEEP(*(.vectors)) *(.text*) *(.rodata*) } > FLASH
    .data : { *(.data*) } > RAM                  /* QEMU loads it straight into RAM */
    .bss (NOLOAD) : { _bss = .; *(.bss*) *(COMMON) . = ALIGN(4); _ebss = .; } > RAM
    _stack = ORIGIN(RAM) + LENGTH(RAM);
}
```

```bash title="run.sh"
P=k/portable/GCC/ARM_CM3
arm-none-eabi-gcc -mcpu=cortex-m3 -mthumb -O2 -Wall -ffreestanding -nostdlib \
  "$@" -I. -Ik/include -I$P -T board.ld heap-cost.c \
  k/tasks.c k/list.c k/portable/MemMang/heap_4.c $P/port.c -lgcc -o heap-cost.elf &&
qemu-system-arm -M mps2-an385 -display none -serial stdio -monitor none \
  -semihosting -icount shift=10 -kernel heap-cost.elf
```

</details>

## 근거 자료

- [FreeRTOS V11.2.0 MemMang](https://github.com/FreeRTOS/FreeRTOS-Kernel/tree/V11.2.0/portable/MemMang), [portable.h](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/portable.h)
- [QEMU TCG 명령어 카운팅](https://www.qemu.org/docs/master/devel/tcg-icount.html) — `-icount`가 명령어 수로 가상 시간을 정하는 방식
- [CERT C MEM34-C](https://cmu-sei.github.io/secure-coding-standards/sei-cert-c-coding-standard/rules/memory-management-mem/mem34-c)

## 관련 항목

- [4-02: FreeRTOS Heap](/blog/embedded/rtos/practical-internals/part4-02-freertos-heap) — heap_4의 분할·병합을 다른 네 구현과 비교
- [4-03: TLSF](/blog/embedded/rtos/practical-internals/part4-03-tlsf) — 탐색 횟수를 고정하는 bitmap 구조
- [4-04: Static Allocation](/blog/embedded/rtos/practical-internals/part4-04-static-allocation) — idle·timer task까지 정적으로 두는 방법
- [Modern Recipes 8-01: 임베디드 동적 메모리](/blog/embedded/modern-recipes/part8-01-dynamic-memory) — pool과 arena를 직접 구현하는 예제
