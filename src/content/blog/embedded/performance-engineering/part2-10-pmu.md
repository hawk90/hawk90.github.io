---
title: "PMU·HPM 하드웨어 카운터 분석 — 정밀 성능 진단"
slug: "embedded/performance-engineering/part2-10-pmu"
date: 2026-04-24T09:09:00
description: "PMU가 무엇을 세는지, 어떤 이벤트로 어떤 질문에 답하는지, 그 숫자를 언제 믿으면 안 되는지를 답을 아는 코드로 확인하고 Cortex-M DWT와 RISC-V HPM까지 정리합니다."
series: "Embedded Performance Engineering"
seriesOrder: 18
tags: [pmu, hardware-counter, arm, risc-v, perf]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **시간은 얼마나 느린지를 알려 주고, PMU는 왜 느린지를 좁혀 줍니다.** 다만 카운터 값을 믿기 전에, 답을 아는 코드로 그 카운터가 제대로 세는지부터 확인합니다.

어떤 함수가 1 ms 걸린다는 사실만으로는 무엇을 고쳐야 할지 모릅니다. 명령이 많아서일 수도 있고, 캐시에 없는 데이터를 기다려서일 수도 있고, 분기 예측이 자주 틀려서일 수도 있습니다. 코어 안에는 이런 사건이 몇 번 일어났는지 세는 하드웨어가 있습니다. 이것이 **PMU**(Performance Monitoring Unit)입니다.

앞의 글들에서 본 stall, 분기 예측 실패, 캐시 miss는 모두 PMU로 셀 수 있습니다. 이 글은 그 카운터를 직접 켜 보고, 질문에 맞는 이벤트를 고르고, 숫자가 틀어지는 경우를 하나씩 만들어 봅니다.

**실행 환경.** 레지스터 실험은 OS 없이 QEMU 11.2.0의 Cortex-A53 가상 보드에서 돌립니다. QEMU는 캐시와 파이프라인을 흉내 내지 않으므로, 이 실험은 *레지스터가 어떻게 동작하는지*만 보여 줍니다. 성능 숫자가 필요한 절은 Apple M2 Pro에서 쟀고, 그 값은 그 칩의 것입니다. Cortex-A53 보드에서는 재지 않았습니다.

perf만 쓴다면 [이벤트 고르기](#질문에-맞는-이벤트-고르기)와 [Linux perf](#linux-perf에서-쓰기) 절부터, Cortex-M을 쓴다면 [PMUv3가 없는 코어](#pmuv3가-없는-코어) 절부터 읽어도 됩니다.

## PMU가 세는 것

코어는 명령을 끝낼 때, 캐시에 없는 line을 아래 단계에서 가져와 채울 때(refill), 분기 예측이 틀릴 때마다 내부에 신호를 냅니다. 이런 사건 하나하나를 **이벤트**(event)라고 부르고 번호를 붙여 둡니다. PMU는 그중 고른 번호의 신호가 올 때마다 카운터를 올립니다.

![PMU의 구조 — 이벤트 신호 중 하나를 PMEVTYPER로 골라 32 bit 이벤트 카운터가 세고, clock은 전용 64 bit 카운터가 세며, 넘치면 PMOVSCLR에 표시되고 인터럽트를 낼 수 있다](/images/blog/perf-eng/diagrams/part2-10-pmu-structure.svg)

왼쪽에서 오른쪽으로 읽습니다. 그림은 Cortex-A53의 구성이고, 레지스터 이름 끝의 `_EL0`는 생략했습니다. 볼 곳은 두 가지입니다.

- **이벤트 카운터는 몇 개뿐입니다.** A53이 셀 수 있는 이벤트는 수십 가지지만 카운터는 여섯 개입니다. 개수는 구현마다 다르고 `PMCR_EL0.N`(bit 15:11)이 알려 줍니다.
- **cycle은 따로 셉니다.** `PMCCNTR_EL0`가 전용 cycle 카운터라서, 이벤트 여섯 개를 세면서 cycle도 함께 셀 수 있습니다.

쓰는 순서는 늘 같습니다. `PMEVTYPER<n>`에 이벤트 번호를 쓰고, `PMCNTENSET`에서 그 카운터를 켜고, `PMCR.E`로 전체를 켭니다. 셋 중 하나라도 빠뜨리면 오류 없이 엉뚱한 값이나 0이 나옵니다. 그래서 첫 실험은 결과를 미리 아는 코드로 합니다.

## 답을 아는 코드로 확인하기

`subs`와 `b.ne` 두 명령으로 된 루프를 n번 돌리면 끝난 명령 수는 2n입니다. 카운터가 이 값을 내지 않으면 설정이 틀린 것입니다. 필요한 도구는 `brew install qemu aarch64-elf-gcc`로 설치합니다. 아래 결과는 GCC 16.2.0으로 빌드한 것입니다.

먼저 레지스터를 다루는 매크로와 출력 함수입니다. 뒤의 실험이 모두 이 파일을 씁니다.

```c title="pmu.h"
#pragma once
#include <stdint.h>

#define RD(reg) ({ uint64_t v_; __asm__ volatile("mrs %0, " #reg : "=r"(v_)); v_; })
#define WR(reg, val) __asm__ volatile("msr " #reg ", %0" :: "r"((uint64_t)(val)))
#define ISB() __asm__ volatile("isb")

enum { SW_INCR = 0x00, L1D_CACHE_REFILL = 0x03, INST_RETIRED = 0x08, CPU_CYCLES = 0x11 };
#define PMCR_E  (1u << 0)        /* enable all counters        */
#define PMCR_P  (1u << 1)        /* reset event counters to 0  */
#define PMCR_C  (1u << 2)        /* reset cycle counter to 0   */
#define PMCR_LC (1u << 6)        /* cycle counter overflows at 64 bits */
#define CYCLE   (1u << 31)       /* cycle counter bit in the enable masks */

static inline void putch(char c) { *(volatile uint32_t *)0x09000000 = c; }
static void print(const char *s) { while (*s) putch(*s++); }
static void dec(uint64_t v) {
    char b[21]; int i = 20; b[20] = 0;
    do b[--i] = '0' + v % 10; while (v /= 10);
    print(b + i);
}

/* A loop with a known answer: exactly 2 instructions per iteration. */
static inline void spin(uint64_t n) {
    __asm__ volatile("1: subs %0, %0, #1\n b.ne 1b" : "+r"(n) :: "cc");
}

/* Interrupt controller (GICv2) of the QEMU virt board. */
#define REG(a) (*(volatile uint32_t *)(uintptr_t)(a))
static inline void irq_enable(uint32_t id) {
    REG(0x08000000) = 1; REG(0x08010000) = 1; REG(0x08010004) = 0xff;
    REG(0x08000100) = 1u << id;
}
static inline uint32_t irq_ack(void) { return REG(0x0801000c); }
static inline void irq_done(uint32_t id) { REG(0x08010010) = id; }
#define IRQ_ON()  __asm__ volatile("msr daifclr, #2")
#define IRQ_OFF() __asm__ volatile("msr daifset, #2")
```

나머지는 부팅 코드, 링커 스크립트, 실행 함수입니다. PMU와는 관계가 없으므로 접어 둡니다.

<details>
<summary>start.S, link.ld, build.sh 전체</summary>

```asm title="start.S"
    .global _start, vectors
    .section .text.boot, "ax"
_start:                          // QEMU virt starts here at EL1
    ldr  x0, =stack_top
    mov  sp, x0
    ldr  x0, =vectors
    msr  vbar_el1, x0
    mov  x0, #(3 << 20)          // CPACR_EL1.FPEN: allow FP/SIMD
    msr  cpacr_el1, x0
    isb
    bl   main
    ldr  x0, =0x84000008         // PSCI SYSTEM_OFF
    hvc  #0
    b    .

    .macro ENTRY handler         // save caller-saved registers, call C
    sub  sp, sp, #176
    stp  x0, x1, [sp]
    stp  x2, x3, [sp, #16]
    stp  x4, x5, [sp, #32]
    stp  x6, x7, [sp, #48]
    stp  x8, x9, [sp, #64]
    stp  x10, x11, [sp, #80]
    stp  x12, x13, [sp, #96]
    stp  x14, x15, [sp, #112]
    stp  x16, x17, [sp, #128]
    stp  x18, x30, [sp, #144]
    bl   \handler
    ldp  x0, x1, [sp]
    ldp  x2, x3, [sp, #16]
    ldp  x4, x5, [sp, #32]
    ldp  x6, x7, [sp, #48]
    ldp  x8, x9, [sp, #64]
    ldp  x10, x11, [sp, #80]
    ldp  x12, x13, [sp, #96]
    ldp  x14, x15, [sp, #112]
    ldp  x16, x17, [sp, #128]
    ldp  x18, x30, [sp, #144]
    add  sp, sp, #176
    eret
    .endm

    .balign 2048
vectors:
    .org vectors + 0x280         // IRQ from EL1
    b    irq_entry
    .org vectors + 0x400         // synchronous exception from EL0
    b    sync_entry
    .org vectors + 0x800
irq_entry:  ENTRY on_irq
sync_entry: ENTRY on_sync
```

```text title="link.ld"
ENTRY(_start)
SECTIONS {
  . = 0x40080000;
  .text : { *(.text.boot) *(.text*) }
  .rodata : { *(.rodata*) }
  .data : { *(.data*) }
  .bss : { *(.bss*) *(COMMON) }
  . = ALIGN(16); . += 0x4000; stack_top = .;
}
```

```bash title="build.sh"
run() {   # run <name>: build <name>.c and boot it
  aarch64-elf-gcc -O2 -Wall -ffreestanding -nostdlib -mcpu=cortex-a53 \
    -Wl,--no-warn-rwx-segments -T link.ld start.S $1.c -o $1.elf &&
  qemu-system-aarch64 -M virt -cpu cortex-a53 -icount shift=0 \
    -nographic -kernel $1.elf
}
```

</details>

`count_spin()`이 카운터를 켜고 끄는 부분입니다.

```c title="count.c"
#include "pmu.h"

void on_irq(void) {}
void on_sync(void) {}

static uint64_t count_spin(uint32_t event, uint64_t n) {
    WR(pmcr_el0, PMCR_P | PMCR_C | PMCR_LC);   /* stop and clear */
    WR(pmevtyper0_el0, event);                 /* what counter 0 counts */
    WR(pmcntenset_el0, 1);                     /* let counter 0 run */
    WR(pmcr_el0, PMCR_E | PMCR_LC);
    ISB();                                     /* counting starts before the loop */
    spin(n);
    ISB();                                     /* the loop is finished before the stop */
    WR(pmcr_el0, PMCR_LC);
    ISB();
    return RD(pmevcntr0_el0);
}

static void supported(const char *name, unsigned ev) {
    print(name); print(RD(pmceid0_el0) >> ev & 1 ? "yes\n" : "no\n");
}

int main(void) {
    print("event counters    "); dec(RD(pmcr_el0) >> 11 & 31); print("\n");
    supported("INST_RETIRED      ", INST_RETIRED);
    supported("L1D_CACHE_REFILL  ", L1D_CACHE_REFILL);
    for (uint64_t n = 1000; n <= 1000000; n *= 10) {
        print("spin "); dec(n); print(" -> "); dec(count_spin(INST_RETIRED, n)); print("\n");
    }
    print("event 0x03 -> "); dec(count_spin(L1D_CACHE_REFILL, 1000000)); print("\n");
}
```

```bash
. ./build.sh
run count
```

```text
event counters    6
INST_RETIRED      yes
L1D_CACHE_REFILL  no
spin 1000 -> 2004
spin 10000 -> 20004
spin 100000 -> 200004
spin 1000000 -> 2000004
event 0x03 -> 0
```

n이 열 배가 될 때마다 정확히 2n이 늘고, 늘 4가 더해집니다. 4는 루프 밖에 있지만 카운터가 켜진 동안 실행된 `isb` 두 개와 `mov`, 카운터를 끄는 `msr`입니다. 측정 코드 자체의 비용은 이렇게 **입력을 바꿔 가며 재면 늘지 않는 부분**으로 드러납니다. 짧은 구간을 잴 때는 빈 구간을 먼저 재서 뺍니다.

`isb`가 필요한 이유도 여기에 있습니다. 코어는 명령을 겹쳐 실행하므로 `isb`가 없으면 카운터가 켜지기 전에 루프가 시작되거나, 루프가 끝나기 전에 값을 읽을 수 있습니다. Linux도 arm64의 타이머 카운터를 읽기 전에 `isb`를 둡니다([1-03](/blog/embedded/performance-engineering/part1-03-measurement)).

마지막 줄이 함정입니다. 이벤트 0x03(L1 데이터 캐시 refill)은 이 QEMU에 없는데도, 카운터는 오류 없이 0을 돌려줬습니다. **0은 "miss가 없다"가 아니라 "세지 않는다"일 수 있습니다.** 이벤트가 있는지는 `PMCEID0_EL0`와 `PMCEID1_EL0`에서 확인합니다. 두 번째와 세 번째 줄이 그 비트를 읽은 결과입니다. 이 레지스터는 0x00~0x3F 같은 공통 이벤트만 알려 줍니다. 0xE0처럼 코어가 따로 정한 번호는 그 코어의 TRM(Technical Reference Manual)에서 확인합니다.

`-icount shift=0`을 뺀 QEMU에서는 `INST_RETIRED`도 `no`로 나옵니다. QEMU는 명령 수를 정확히 세는 이 모드에서만 0x08을 제공합니다.

## 질문에 맞는 이벤트 고르기

카운터가 몇 개뿐이므로 다 켜 놓고 보는 방법은 통하지 않습니다. 질문을 먼저 정하고, 그 답이 되는 이벤트 두 개를 골라 나눕니다. 다음은 Armv8-A 공통 이벤트로 답할 수 있는 질문입니다.

| 질문 | 계산 |
|---|---|
| cycle마다 명령을 몇 개 끝내나 (IPC) | `INST_RETIRED` / `CPU_CYCLES` |
| L1 데이터 접근 중 몇 %가 밖에서 가져오나 | `L1D_CACHE_REFILL` / `L1D_CACHE` |
| 명령 1,000개마다 refill이 몇 번인가 (MPKI) | `L1D_CACHE_REFILL` × 1000 / `INST_RETIRED` |
| L2에서도 못 찾는 비율은 | `L2D_CACHE_REFILL` / `L2D_CACHE` |
| 분기 예측이 얼마나 틀리나 | `BR_MIS_PRED` / `BR_PRED` |
| 앞단과 뒷단 중 어디서 멈추나 | `STALL_FRONTEND`, `STALL_BACKEND` / `CPU_CYCLES` |

위에서부터 내려갑니다. IPC가 낮으면 무엇인가를 기다리고 있다는 뜻이므로 refill과 stall을 봅니다. IPC가 높은데 느리면 명령 수 자체를 줄일 곳을 찾습니다. 각 원인이 실제로 어떤 모습인지는 [2-02 stall](/blog/embedded/performance-engineering/part2-02-pipeline-stall), [2-03 분기 예측](/blog/embedded/performance-engineering/part2-03-branch-prediction), [2-06 캐시 miss](/blog/embedded/performance-engineering/part2-06-cache-miss)에서 다뤘습니다.

이벤트 번호와, Cortex-A53에 그 이벤트가 있는지는 다음과 같습니다.

| 번호 | 이름 | 세는 것 | A53 |
|---|---|---|---|
| 0x00 | SW_INCR | 소프트웨어가 `PMSWINC`에 쓴 횟수 | 있음 |
| 0x01 | L1I_CACHE_REFILL | L1 명령 캐시 refill | 있음 |
| 0x03 | L1D_CACHE_REFILL | L1 데이터 캐시 refill | 있음 |
| 0x04 | L1D_CACHE | L1 데이터 캐시 접근 | 있음 |
| 0x08 | INST_RETIRED | 끝난 명령 | 있음 |
| 0x10 | BR_MIS_PRED | 예측이 틀렸거나 예측하지 못한 분기 | 있음 |
| 0x11 | CPU_CYCLES | cycle | 있음 |
| 0x12 | BR_PRED | 예측할 수 있는 분기 | 있음 |
| 0x13 | MEM_ACCESS | 데이터 메모리 접근(A53 TRM은 L1 데이터 캐시 접근으로 설명) | 있음 |
| 0x16 | L2D_CACHE | L2 접근 | L2가 있으면 있음 |
| 0x17 | L2D_CACHE_REFILL | L2 refill | L2가 있으면 있음 |
| 0x18 | L2D_CACHE_WB | L2 write-back | L2가 있으면 있음 |
| 0x23 | STALL_FRONTEND | 앞단이 명령을 못 준 cycle | 없음 |
| 0x24 | STALL_BACKEND | 뒷단이 명령을 못 받은 cycle | 없음 |

L2 접근은 0x18이 아니라 0x16입니다. 0x18은 L2에서 밀려난 데이터를 아래로 쓰는 횟수입니다. A53에서 stall을 보려면 0x23과 0x24 대신 A53만의 이벤트 0xE0~0xE8을 씁니다(2-02).

### 같은 번호도 코어마다 다르게 센다

번호와 이름이 같아도 세는 범위는 코어마다 다릅니다. Arm이 공개한 코어별 이벤트 목록에서 0x03의 설명을 비교했습니다.

| 코어 | `L1D_CACHE_REFILL`이 세는 것 |
|---|---|
| Cortex-A75 | L1에 채운 모든 line. 읽기, 쓰기, **prefetch 포함** |
| Cortex-A76 | L1 밖에서 데이터를 가져온 load, store, page table walk. **prefetch 제외** |

배열을 순서대로 읽으면 prefetcher가 line을 미리 가져옵니다. A75는 이것도 refill로 세고 A76은 세지 않습니다. 그래서 두 코어의 refill 비율을 나란히 놓고 "A76의 캐시가 더 좋다"고 말할 수 없습니다. 같은 코어에서 코드의 변경 전과 후를 비교하는 데 씁니다.

`RETIRED`가 붙은 이벤트와 그렇지 않은 이벤트도 구분합니다. `INST_RETIRED`는 끝까지 실행된 명령만 셉니다. `BR_MIS_PRED`와 `BR_PRED`는 *투기 실행한* 분기를 세므로, 나중에 버려진 분기도 들어갑니다. 분기 예측 실패율의 분모로 `BR_PRED`를 쓰는 것은 둘이 같은 기준으로 세기 때문입니다.

### IPC가 높은 쪽이 더 느릴 수 있다

가장 먼저 보는 지표인 IPC에도 함정이 있습니다. 같은 배열을 더하는 함수 셋을 Apple M2 Pro에서 쟀습니다. macOS는 프로세스가 끝낸 명령 수와 cycle을 관리자 권한 없이 `proc_pid_rusage()`로 알려 줍니다. 커널이 이 프로세스를 위해 실행한 명령과, 성능 코어와 효율 코어의 cycle이 모두 합쳐진 값입니다.

```c title="ipc.c"
#include <libproc.h>
#include <pthread/qos.h>
#include <stdint.h>
#include <stdio.h>
#include <sys/resource.h>
#include <unistd.h>

enum { N = 4096, REPS = 200000 };
static uint32_t data[N];

__attribute__((noinline)) static uint32_t scalar(const uint32_t *a) {
    uint32_t s = 0;
#pragma clang loop vectorize(disable) interleave(disable) unroll(disable)
    for (int i = 0; i < N; i++) s += a[i];
    return s;
}
__attribute__((noinline)) static uint32_t neon1(const uint32_t *a) {
    uint32_t s = 0;
#pragma clang loop vectorize(enable) interleave(disable) unroll(disable)
    for (int i = 0; i < N; i++) s += a[i];
    return s;
}
__attribute__((noinline)) static uint32_t neon4(const uint32_t *a) {
    uint32_t s = 0;                  /* clang picks 4 vector accumulators */
    for (int i = 0; i < N; i++) s += a[i];
    return s;
}

static void measure(const char *name, uint32_t (*sum)(const uint32_t *)) {
    struct rusage_info_v6 a, b;
    uint32_t r = 0;
    proc_pid_rusage(getpid(), RUSAGE_INFO_V6, (rusage_info_t *)&a);
    for (int i = 0; i < REPS; i++) {
        r += sum(data);
        __asm__ volatile("" ::: "memory");   /* keep every call */
    }
    proc_pid_rusage(getpid(), RUSAGE_INFO_V6, (rusage_info_t *)&b);
    double inst = b.ri_instructions - a.ri_instructions;
    double cycles = b.ri_cycles - a.ri_cycles;
    double pcore = b.ri_pcycles - a.ri_pcycles, n = (double)N * REPS;
    printf("%-6s sum %u  inst/elem %.2f  cycle/elem %.3f  IPC %.2f  P-core %3.0f%%\n",
           name, r, inst / n, cycles / n, inst / cycles, 100 * pcore / cycles);
}

int main(void) {
    pthread_set_qos_class_self_np(QOS_CLASS_USER_INTERACTIVE, 0);
    for (int i = 0; i < N; i++) data[i] = i;
    for (int k = 0; k < 3; k++) {
        measure("scalar", scalar);
        measure("neon1", neon1);
        measure("neon4", neon4);
    }
}
```

```bash
clang -O2 -Wall -o ipc ipc.c && ./ipc
```

Apple clang 21.0.0으로 빌드해 세 번 반복한 결과 중 첫 번째입니다. 이 Mac은 다른 작업과 함께 쓰고 있어, 여러 번 돌리면 cycle이 10% 넘게 달라지거나 일부가 효율 코어에서 돌기도 했습니다. 세 함수의 순서는 매번 같았습니다.

```text
scalar sum 2274754560  inst/elem 5.00  cycle/elem 1.027  IPC 4.87  P-core  99%
neon1  sum 2274754560  inst/elem 1.25  cycle/elem 0.477  IPC 2.63  P-core  97%
neon4  sum 2274754560  inst/elem 0.50  cycle/elem 0.120  IPC 4.20  P-core 100%
```

`neon1`은 벡터 누산기를 하나, `neon4`는 네 개 쓰는 버전입니다. `P-core`는 전체 cycle 중 성능 코어에서 쓴 비율입니다. IPC만 보면 `scalar`가 가장 좋습니다. 실제로는 cycle을 가장 많이 씁니다. `neon1`은 IPC가 절반 가까이 낮지만 cycle은 절반도 쓰지 않습니다. 명령 하나가 원소 네 개를 처리해 명령 수가 4분의 1로 줄었기 때문입니다.

$$\text{cycle} = \frac{\text{명령 수}}{\text{IPC}}$$

IPC는 이 식의 한쪽일 뿐입니다. **서로 다른 코드를 비교할 때는 cycle이나 시간으로 결론을 내고**, IPC는 그 이유를 설명하는 데 씁니다. MPKI도 분모가 명령 수라서 같은 문제가 있습니다. refill 횟수가 그대로여도 명령이 4분의 1로 줄면 MPKI는 네 배가 됩니다.

"좋은 IPC"의 기준값도 없습니다. 같은 M2 Pro에서도 무작위 포인터를 따라가면 0.11, 독립된 덧셈은 5.4였습니다([1-02](/blog/embedded/performance-engineering/part1-02-metrics), [2-01](/blog/embedded/performance-engineering/part2-01-pipeline)).

### slot으로 나누기: Top-Down

IPC가 낮을 때 원인을 하나씩 찍어 보는 대신, 낭비된 자리를 네 갈래로 나누는 방법이 **Top-Down**입니다. **slot**은 코어가 한 cycle에 명령(정확히는 명령을 나눈 operation)을 내보낼 수 있는 자리입니다. 폭이 4인 코어는 cycle마다 slot이 네 개 있습니다. slot 하나는 끝까지 실행된 명령이 쓰거나, 잘못된 예측으로 버려지거나, 비어 있습니다. 그림은 이해를 돕는 가상의 다섯 cycle입니다.

![폭이 4인 코어의 slot 20개를 완료 9개, 버림 2개, 앞단 때문에 빔 3개, 뒷단 때문에 빔 6개로 나눈 Top-Down 예시](/images/blog/perf-eng/diagrams/part2-10-topdown.svg)

이 예라면 완료된 45%를 뺀 나머지 중 Backend Bound가 30%로 가장 크므로, 연산이나 메모리를 기다리는 곳부터 봅니다. Frontend Bound가 크면 명령 캐시와 코드 배치를, Bad Speculation이 크면 분기를 봅니다.

Linux perf는 이 네 비율을 metric으로 계산해 줍니다. v6.12의 `sbsa.json`에 있는 식을 옮기면 다음과 같습니다. S는 전체 slot 수(`slots × cpu_cycles`), U는 막히지 않은 비율(`1 − stall_slot / S`)입니다.

| metric | 식 (× 100) |
|---|---|
| `frontend_bound` | `stall_slot_frontend / S` |
| `backend_bound` | `stall_slot_backend / S` |
| `bad_speculation` | `(1 − op_retired / op_spec) × U` |
| `retiring` | `(op_retired / op_spec) × U` |

`CPU_CYCLES` 말고도 0x3A, 0x3B, 0x3D, 0x3E, 0x3F 다섯 이벤트가 필요합니다. A53에는 이 이벤트가 없어 **Top-Down을 계산할 수 없습니다.** 0xE0~0xE8로 앞단과 뒷단을 나누는 데까지만 합니다. Backend Bound를 다시 연산(Core Bound)과 메모리(Memory Bound), 어느 단계(L1, L2, L3, DRAM)에서 기다리는지로 쪼개는 하위 분류는 `sbsa.json`에 없고 코어별 metric 파일이 따로 정의합니다.

## 숫자가 틀어지는 세 가지 경우

이벤트를 제대로 골라도 값이 틀릴 수 있습니다. 세 경우 모두 오류 메시지 없이 그럴듯한 숫자가 나옵니다.

### 32 bit 카운터가 넘친다

A53의 이벤트 카운터는 32 bit입니다. 1.2 GHz에서 cycle마다 명령을 하나씩 끝내면 2³² / 1.2×10⁹, 약 3.6초마다 한 바퀴 돕니다. 카운터를 끝에서 256 앞에 놓고 명령 1,004개를 세어 보겠습니다.

```c title="overflow.c"
#include "pmu.h"

void on_irq(void) {}
void on_sync(void) {}

/* Start both counters 256 below 2^32, then run about 1000 instructions. */
static void across_wrap(uint64_t lc) {
    WR(pmcr_el0, lc);
    WR(pmevtyper0_el0, INST_RETIRED);
    WR(pmevcntr0_el0, 0xffffff00u);
    WR(pmccntr_el0, 0xffffff00u);
    WR(pmovsclr_el0, CYCLE | 1);               /* clear old overflow flags */
    WR(pmcntenset_el0, CYCLE | 1);
    WR(pmcr_el0, PMCR_E | lc);
    ISB();
    spin(500);
    ISB();
    WR(pmcr_el0, lc);
    ISB();
    uint64_t flags = RD(pmovsclr_el0);
    print("LC="); dec(lc != 0);
    print("  event counter "); dec(RD(pmevcntr0_el0));
    print(" (overflow "); dec(flags & 1);
    print(")  cycle counter "); dec(RD(pmccntr_el0));
    print(" (overflow "); dec(flags >> 31 & 1); print(")\n");
}

int main(void) {
    across_wrap(0);
    across_wrap(PMCR_LC);
}
```

```bash
run overflow
```

```text
LC=0  event counter 748 (overflow 1)  cycle counter 4294968044 (overflow 1)
LC=1  event counter 748 (overflow 1)  cycle counter 4294968044 (overflow 0)
```

이벤트 카운터는 1,004 − 256 = 748로 돌아왔습니다. 끝 값에서 시작 값을 그냥 빼면 틀린 답이 나옵니다. 넘쳤다는 사실은 `PMOVSCLR_EL0`의 비트에만 남습니다. cycle 카운터는 64 bit라 두 번 모두 2³²을 지나 계속 올라갑니다. `PMCR.LC`는 그 카운터가 *넘쳤다고 알리는* 위치를 정합니다. 0이면 bit 31을, 1이면 bit 63을 지날 때입니다.

긴 구간을 재는 방법은 넘칠 때마다 인터럽트를 받아 64 bit 변수에 더하는 것입니다. Linux perf가 그렇게 하므로 perf에서는 신경 쓸 필요가 없습니다. 직접 읽는 코드라면 구간을 짧게 잡거나 unsigned 32 bit 뺄셈을 씁니다. 뺄셈은 한 바퀴 미만일 때만 맞습니다.

### 커널과 사용자 코드가 섞인다

카운터는 어떤 프로그램이 실행 중인지 모릅니다. 측정 구간에 시스템 콜이나 인터럽트가 끼면 그 명령도 함께 셉니다. `PMEVTYPER`의 필터 비트로 특정 EL(Exception Level, 권한 단계)을 뺄 수 있습니다. 사용자 코드(EL0)가 명령 10,000개, 커널(EL1)이 2,000개를 실행하는 프로그램을 세 카운터로 동시에 셉니다. 볼 곳은 `main()`에서 `PMEVTYPER`를 쓰는 세 줄입니다. 같은 이벤트에 필터만 다르게 걸었습니다. `svc`는 사용자 코드가 커널을 부르는 명령이고, `eret`은 커널에서 사용자 코드로 돌아가는 명령입니다.

```c title="el0.c"
#include "pmu.h"

#define EXCLUDE_EL1 (1u << 31)   /* PMEVTYPER.P */
#define EXCLUDE_EL0 (1u << 30)   /* PMEVTYPER.U */

static uint8_t user_stack[4096] __attribute__((aligned(16)));

void on_irq(void) {}

static void report(void) {
    WR(pmcr_el0, 0); ISB();
    print("all "); dec(RD(pmevcntr0_el0));
    print("  user only "); dec(RD(pmevcntr1_el0));
    print("  kernel only "); dec(RD(pmevcntr2_el0)); print("\n");
    register uint64_t x0 __asm__("x0") = 0x84000008;   /* PSCI SYSTEM_OFF */
    __asm__ volatile("hvc #0" :: "r"(x0));
}

/* Traps from EL0: a refused register read (EC 0x18) or svc (EC 0x15). */
void on_sync(uint64_t arg) {
    if ((RD(esr_el1) >> 26 & 63) == 0x18) {
        print("EL0 read PMCCNTR_EL0 -> trapped to EL1\n");
        WR(pmuserenr_el0, 1);        /* EN: allow it, then retry the read */
        WR(pmcr_el0, PMCR_E | PMCR_P);
    } else if (arg == 0) {
        spin(1000);                  /* 2,000 instructions of kernel work */
    } else {
        report();
    }
}

static void user(void) {
    RD(pmccntr_el0);
    spin(5000);                      /* 10,000 instructions of user work */
    __asm__ volatile("mov x0, #0\n svc #0" ::: "x0");
    __asm__ volatile("mov x0, #1\n svc #0" ::: "x0");
}

int main(void) {
    WR(pmuserenr_el0, 0);
    WR(pmevtyper0_el0, INST_RETIRED);
    WR(pmevtyper1_el0, INST_RETIRED | EXCLUDE_EL1);
    WR(pmevtyper2_el0, INST_RETIRED | EXCLUDE_EL0);
    WR(pmcntenset_el0, 7);
    WR(sp_el0, user_stack + sizeof user_stack);
    WR(elr_el1, user);
    WR(spsr_el1, 0);                 /* return to EL0 */
    ISB();
    __asm__ volatile("eret");
    __builtin_unreachable();
}
```

```bash
run el0
```

```text
EL0 read PMCCNTR_EL0 -> trapped to EL1
all 12074  user only 10006  kernel only 2068
```

필터를 건 두 카운터의 합 10,006 + 2,068이 거르지 않은 12,074와 같습니다. 예고한 10,000과 2,000에서 남는 6개와 68개는 루프 밖의 명령입니다. 사용자 쪽은 카운터 읽기 한 번과 `mov` 세 번, `svc` 두 번이고, 커널 쪽은 레지스터를 저장하고 되돌리는 진입·복귀 코드가 대부분입니다. 시스템 콜 하나의 비용에는 이런 명령도 들어갑니다. perf의 `cycles:u`와 `cycles:k`가 이 필터를 씁니다. 내 함수만 보고 싶다면 `:u`를, 시스템 콜이 많은 프로그램이라면 둘 다 봅니다.

첫 줄은 권한 이야기입니다. EL0에서 `PMCCNTR_EL0`를 읽자 바로 EL1로 trap이 걸렸습니다. 이름이 `_EL0`로 끝나도 `PMUSERENR_EL0`가 허용해야 사용자 코드가 읽을 수 있습니다. 이 예제는 trap 핸들러가 `EN`을 켜고 다시 실행하게 했습니다. 실제 시스템에서 EN을 켜면 EL0가 카운터를 *바꿀* 수도 있으므로, 읽기만 필요하면 `CR`(cycle 카운터 읽기)과 `ER`(이벤트 카운터 읽기)만 켭니다.

### 이벤트가 카운터보다 많다

이벤트를 카운터 수보다 많이 요청하면 perf는 이벤트를 번갈아 카운터에 올립니다(multiplexing). 그리고 센 값에 `전체 시간 / 실제로 센 시간`을 곱해 전체 값을 추정합니다. 이 추정은 세지 않은 동안에도 같은 속도로 일어났다고 가정합니다.

가정이 깨지는 경우를 만듭니다. 이벤트는 `SW_INCR`(0x00)를 씁니다. 소프트웨어가 `PMSWINC_EL0`에 쓸 때만 오르므로 정답을 압니다. 접근과 refill의 비율은 언제나 10%입니다. 다만 바쁜 구간에는 둘 다 많고 한가한 구간에는 둘 다 적습니다.

코드에서 볼 곳은 두 군데입니다. `on_irq()`가 1 ms마다 켤 카운터를 바꾸고, `measure()` 끝의 `* enabled / running`이 perf와 같은 추정 계산입니다.

```c title="mux.c"
#include "pmu.h"

#define TIMER_IRQ 27                 /* virtual timer interrupt */
#define TICK 62500u                  /* 1 ms at 62.5 MHz */
#define ACCESS 1u                    /* counter 0 */
#define REFILL 2u                    /* counter 1 */

static uint32_t on[2];               /* counters that run in even and odd slices */
static volatile uint32_t slice;
static uint64_t running[2], enabled, last;

static void account(void) {          /* add the time since the last switch */
    uint64_t now = RD(cntvct_el0), dt = now - last;
    for (int c = 0; c < 2; c++) if (on[slice & 1] >> c & 1) running[c] += dt;
    enabled += dt; last = now;
}

void on_sync(void) {}
void on_irq(void) {                  /* rotate the events */
    uint32_t id = irq_ack();
    account();
    slice++;
    WR(pmcntenclr_el0, ACCESS | REFILL);
    WR(pmcntenset_el0, on[slice & 1]);
    WR(cntv_tval_el0, TICK);
    ISB();
    irq_done(id);
}

/* Even phases are busy, odd phases are quiet. Both refill 10% of their accesses. */
static void work(uint32_t phases) {
    for (uint32_t p = 0; p < phases; p++)
        for (uint32_t u = 0; u < 250; u++) {
            uint32_t n = p & 1 ? 1 : 10;
            for (uint32_t i = 0; i < 10 * n; i++) WR(pmswinc_el0, ACCESS);
            for (uint32_t i = 0; i < n; i++) WR(pmswinc_el0, REFILL);
            spin(p & 1 ? 2300 : 2000);
        }
}

static void measure(const char *name, uint32_t even, uint32_t odd, uint32_t phases) {
    on[0] = even; on[1] = odd; slice = 0;
    running[0] = running[1] = enabled = 0;
    WR(pmcr_el0, PMCR_E | PMCR_P);
    WR(pmcntenclr_el0, ACCESS | REFILL); WR(pmcntenset_el0, even);
    WR(cntv_tval_el0, TICK); WR(cntv_ctl_el0, 1);
    last = RD(cntvct_el0);
    IRQ_ON(); work(phases); IRQ_OFF();
    account(); WR(cntv_ctl_el0, 0); ISB();
    uint64_t a = RD(pmevcntr0_el0) * enabled / running[0];   /* scaled count */
    uint64_t r = RD(pmevcntr1_el0) * enabled / running[1];
    uint64_t permille = (r * 1000 + a / 2) / a;
    print(name);
    print("  access "); dec(a); print(" ("); dec(running[0] * 100 / enabled); print("%)");
    print("  refill "); dec(r); print(" ("); dec(running[1] * 100 / enabled); print("%)");
    print("  ratio "); dec(permille / 10); print("."); dec(permille % 10); print("%\n");
}

int main(void) {
    irq_enable(TIMER_IRQ);
    WR(pmevtyper0_el0, SW_INCR);
    WR(pmevtyper1_el0, SW_INCR);
    for (uint32_t phases = 2; phases <= 200; phases *= 100) {
        measure("always on", 3, 3, phases);
        print("run time "); dec(enabled * 2 / 125000); print(" ms\n");
        measure("rotated  ", ACCESS, REFILL, phases);
        measure("group    ", ACCESS | REFILL, 0, phases);
    }
}
```

```bash
run mux
```

```text
always on  access 27500 (100%)  refill 2750 (100%)  ratio 10.0%
run time 2 ms
rotated    access 41206 (56%)  refill 1003 (43%)  ratio 2.4%
group      access 41206 (56%)  refill 4120 (56%)  ratio 10.0%
always on  access 2750000 (100%)  refill 275000 (100%)  ratio 10.0%
run time 227 ms
rotated    access 2733721 (50%)  refill 276628 (49%)  ratio 10.1%
group      access 2733733 (50%)  refill 273379 (50%)  ratio 10.0%
```

교대 시점이 조금씩 달라져 추정값의 끝자리는 실행마다 다를 수 있습니다.

`rotated`는 두 이벤트를 1 ms씩 번갈아 셉니다. 실행이 약 2.3 ms로 짧을 때(출력은 소수를 버려 2 ms) refill 비율이 10%가 아니라 **2.4%로** 나왔습니다. 그 이유가 그림에 있습니다.

![2.3 ms 실행의 타임라인 — access 카운터는 바쁜 구간의 대부분을, refill 카운터는 한가한 구간의 대부분을 세어 두 값이 서로 다른 구간을 나타낸다](/images/blog/perf-eng/diagrams/part2-10-multiplex.svg)

access는 주로 바쁜 구간에서, refill은 주로 한가한 구간에서 셌습니다. 서로 다른 구간에서 센 값을 나눴으니 비율에 뜻이 없습니다.

`group`은 두 이벤트를 함께 올리고 함께 내립니다. 비율은 10.0%로 맞습니다. 그런데 access 추정값은 41,206으로 정답 27,500보다 여전히 50% 큽니다. **group은 비율을 지켜 주지만 횟수까지 맞춰 주지는 않습니다.** 횟수는 실행이 길어져 두 구간이 고루 섞이자(227 ms) 0.6% 안으로 들어왔습니다.

perf에서는 이렇게 합니다.

- 출력 끝에 `(56.00%)` 같은 비율이 있으면 추정값입니다. 이벤트를 줄여 여러 번 실행합니다.
- 나눌 두 이벤트는 `{ }`로 묶습니다.
- 짧은 프로그램은 반복해서 길게 만듭니다. Linux v6.12의 교대 간격은 기본 1000/HZ ms라, HZ가 250이면 4 ms입니다.

A53에서 cycle이 아닌 이벤트 일곱 개를 요청하면 카운터 여섯 개를 넘습니다. 나눌 짝끼리 묶으면 다음과 같습니다. cycle은 전용 카운터에 올라가므로 여섯 개 계산에 넣지 않습니다.

```bash
perf stat -e '{r03,r04},{r10,r12},{r17,r16},r13' ./prog
```

실제 perf가 비율을 표시하는 출력은 [5-01](/blog/embedded/performance-engineering/part5-01-perf-basics)에 있습니다.

## 넘침으로 위치 찾기: sampling

지금까지는 합계만 셌습니다. "어느 함수에서" 일어났는지는 넘침 인터럽트로 알아냅니다. 카운터를 −N으로 놓으면 N번 뒤에 넘치고, 그때 인터럽트가 걸린 명령의 주소를 적습니다. 이것을 반복하면 이벤트가 많이 나는 함수에 표본이 많이 쌓입니다. `perf record`가 하는 일이 이것입니다.

`parse()`와 `checksum()`이 3 대 1로 cycle을 쓰는 프로그램에서, 10,007 cycle마다 표본을 하나씩 모읍니다.

```c title="sample.c"
#include "pmu.h"

#define PERIOD 10007ull              /* one sample every 10,007 cycles */
#define PMU_IRQ 23                   /* PMU overflow interrupt on QEMU virt */

__attribute__((noinline, aligned(64))) void parse(void)    { spin(30000); }
__attribute__((noinline, aligned(64))) void checksum(void) { spin(10000); }

static volatile uint32_t in_parse, in_checksum, elsewhere;

void on_sync(void) {}
void on_irq(void) {
    uint32_t id = irq_ack();
    uint64_t pc = RD(elr_el1);       /* the instruction that was interrupted */
    if (pc - (uintptr_t)parse < 64) in_parse++;
    else if (pc - (uintptr_t)checksum < 64) in_checksum++;
    else elsewhere++;
    WR(pmccntr_el0, -PERIOD);        /* overflow again after PERIOD cycles */
    WR(pmovsclr_el0, CYCLE);         /* drop the interrupt request */
    ISB();
    irq_done(id);
}

int main(void) {
    irq_enable(PMU_IRQ);
    WR(pmccntr_el0, -PERIOD);
    WR(pmovsclr_el0, CYCLE);
    WR(pmintenset_el1, CYCLE);       /* interrupt when the cycle counter overflows */
    WR(pmcntenset_el0, CYCLE);
    WR(pmcr_el0, PMCR_E | PMCR_LC);
    IRQ_ON();
    for (int i = 0; i < 1000; i++) { parse(); checksum(); }
    IRQ_OFF();
    WR(pmcr_el0, 0);
    print("parse "); dec(in_parse);
    print("  checksum "); dec(in_checksum);
    print("  elsewhere "); dec(elsewhere); print("\n");
}
```

```bash
run sample
```

```text
parse 6010  checksum 2000  elsewhere 0
```

표본 8,010개 중 6,010개, 75.0%가 `parse()`에 떨어져 3 대 1과 맞습니다. QEMU의 이 설정에서는 명령 하나가 1 cycle이라 정답을 계산할 수 있습니다. 주기를 10,000이 아닌 소수 10,007로 둔 것은 프로그램의 반복 주기와 박자가 맞아 늘 같은 위치만 찍히는 일을 피하려는 것입니다.

이벤트 카운터가 아니라 cycle 카운터를 쓴 데에는 이유가 있습니다. QEMU 11.2.0의 이 설정에서는 이벤트 카운터가 넘쳐도 인터럽트가 걸리지 않습니다. 같은 코드를 `PMEVCNTR0`와 `INST_RETIRED`로 바꾸면 오류 없이 표본만 0개가 됩니다. 실제 코어의 제약이 아니라 QEMU의 동작입니다.

실제 코어에서는 넘친 순간과 인터럽트가 걸리는 순간 사이에 명령이 더 실행됩니다. 이 차이를 **skid**라고 합니다. 그래서 표본이 가리키는 명령 한 줄보다 그 주변의 루프나 함수를 봅니다. perf로 함수를 찾는 과정은 5-01, 결과를 그림으로 보는 방법은 [5-05 Flamegraph](/blog/embedded/performance-engineering/part5-05-flamegraph)에서 다룹니다.

## Linux perf에서 쓰기

Linux에서는 레지스터를 직접 건드리지 않고 perf를 씁니다. 커널도 PMU를 쓰므로 직접 바꾸면 서로 망가뜨립니다. 다음은 전체 합계, 이벤트 이름 지정, 번호 지정, 이름 목록, sampling 순서입니다. `prog`를 측정할 프로그램으로 바꿉니다.

```bash
perf stat ./prog
perf stat -e cycles:u,instructions:u,branches:u,branch-misses:u ./prog
perf stat -e '{r03,r04}' ./prog      # L1D_CACHE_REFILL, L1D_CACHE
perf list                            # event names this kernel exposes
perf record -F 1000 -g ./prog        # ask for about 1,000 samples per second
perf report --stdio
```

perf의 일반 이름은 Armv8 이벤트로 다음과 같이 바뀝니다(Linux v6.12 `drivers/perf/arm_pmuv3.c`).

| perf 이름 | Armv8 이벤트 |
|---|---|
| `cycles` | `CPU_CYCLES` |
| `instructions` | `INST_RETIRED` |
| `cache-references` | `L1D_CACHE` |
| `cache-misses` | `L1D_CACHE_REFILL` |
| `branches` | `BR_RETIRED`(0x21), 없으면 `PC_WRITE_RETIRED`(0x0C) |
| `branch-misses` | `BR_MIS_PRED` |

`cache-misses`는 이름과 달리 마지막 단계 캐시가 아니라 L1 데이터 캐시입니다. `branch-misses`를 `branches`로 나눈 비율은 투기 실행까지 센 값을 끝난 분기로 나눈 것이므로, 앞의 `r10`과 `r12`로 낸 비율과 다릅니다. A53에는 0x21이 없어 `PC_WRITE_RETIRED`가 대신 쓰입니다. 이 이벤트는 PC를 실제로 바꾼 명령만 세므로 뛰지 않고 지나간 분기가 분모에서 빠지고, 비율은 더 크게 나옵니다.

실행 전에 두 가지를 확인합니다.

**카운터가 있는가.** 가상 머신은 PMU를 일부만 보여 주기도 합니다. 이 시리즈의 Debian 게스트(QEMU HVF)는 부팅 로그에 `1 (0,80000000) counters available`를 남겼습니다. 0x80000000은 bit 31, 곧 cycle 카운터만 있다는 뜻이고 이벤트는 `<not supported>`가 됩니다([1-01](/blog/embedded/performance-engineering/part1-01-methodology)). 번호로 지정하면 없는 이벤트도 0으로 나올 수 있습니다([5-02](/blog/embedded/performance-engineering/part5-02-perf-advanced)).

**권한이 있는가.** `kernel.perf_event_paranoid`가 일반 사용자에게 허용할 범위를 정합니다. 기본값 2에서는 자기 프로그램의 사용자 공간만 셀 수 있습니다. Debian은 3이라 그것도 막습니다. 자기 프로그램의 `:u` 측정에는 2면 충분하고, `:k`까지 봐야 할 때만 1로 낮춥니다. 끝나면 처음 값으로 되돌립니다.

```bash
sysctl kernel.perf_event_paranoid             # note the current value, e.g. 3
sudo sysctl kernel.perf_event_paranoid=2      # your own programs, user space only; until reboot
sudo sysctl kernel.perf_event_paranoid=3      # restore the value noted above
```

> ⚠️ 1로 낮추면 그 장비의 모든 사용자에게 커널 측정이 열립니다. 여럿이 쓰는 장비라면 값을 2로 두고 perf 실행 파일에만 `CAP_PERFMON` 권한을 줍니다. Debian의 기본값 3에서는 이 권한이 있어도 막힙니다. 방법은 5-01에서 봅니다.

EL0에서 `mrs`로 카운터를 직접 읽는 것은 다른 설정인 `kernel.perf_user_access`가 정합니다. `perf_event_open()`으로 이벤트를 먼저 열어야 하며, 순서는 1-03에 있습니다.

## PMUv3가 없는 코어

### Cortex-M: DWT의 8 bit 카운터

Cortex-M3, M4, M7에는 PMUv3가 없습니다. 대신 DWT(Data Watchpoint and Trace) 블록에 32 bit cycle 카운터 `CYCCNT`와 8 bit profiling 카운터 다섯 개가 있습니다. 둘 다 선택 사항이라 `DWT_CTRL`의 `NOCYCCNT`와 `NOPRFCNT`가 0인지 확인합니다(ARMv7-M ARM C1.8). `CYCCNT`를 켜는 방법은 [5-07](/blog/embedded/performance-engineering/part5-07-baremetal-profiling)에 있고, 여기서는 profiling 카운터를 봅니다.

| 카운터 | 세는 것 | 크면 의심할 것 |
|---|---|---|
| `DWT_CPICNT` | 여러 cycle 명령의 *추가* cycle(load/store 제외)과 명령 fetch 대기 | Flash wait state, 나눗셈 |
| `DWT_LSUCNT` | load/store의 *추가* cycle | 느린 메모리, 주변장치 접근 |
| `DWT_EXCCNT` | 예외 진입과 복귀에 쓴 cycle(레지스터를 stack에 넣고 빼는 시간 포함) | 너무 잦은 인터럽트 |
| `DWT_SLEEPCNT` | WFI, WFE, sleep-on-exit로 잠든 cycle | (잠든 시간 확인용) |
| `DWT_FOLDCNT` | 0 cycle에 실행된 명령 수 | (추가 cycle에서 뺄 값) |

8 bit라서 256마다 0으로 돌아갑니다. `DWT_CTRL`의 bit 17~21(`CPIEVTENA`, `EXCEVTENA`, `SLEEPEVTENA`, `LSUEVTENA`, `FOLDEVTENA`)은 카운터가 넘칠 때마다 trace로 Event counter packet을 내보내게 합니다. 이 비트를 0에서 1로 바꾸면 해당 카운터도 0이 됩니다. 긴 구간은 이 패킷을 trace 장비로 받아 256씩 더하고, 짧은 구간은 다음처럼 직접 읽습니다.

```c title="dwt.c"
#include "stm32f4xx.h"   /* your chip's CMSIS device header; it includes core_cm4.h */

struct dwt_sample { uint32_t cycles; uint8_t lsu_extra; };

int dwt_start(void) {                /* returns -1 if the counters are missing */
    CoreDebug->DEMCR |= CoreDebug_DEMCR_TRCENA_Msk;                /* turn on DWT and ITM */
    if (DWT->CTRL & (DWT_CTRL_NOCYCCNT_Msk | DWT_CTRL_NOPRFCNT_Msk)) return -1;
    DWT->CTRL |= DWT_CTRL_CYCCNTENA_Msk | DWT_CTRL_LSUEVTENA_Msk;  /* LSUCNT restarts at 0 */
    return 0;
}

struct dwt_sample dwt_measure(void (*section)(void)) {
    uint32_t c0 = DWT->CYCCNT;
    uint8_t  l0 = (uint8_t)DWT->LSUCNT;
    section();
    uint8_t  l1 = (uint8_t)DWT->LSUCNT;
    uint32_t c1 = DWT->CYCCNT;
    return (struct dwt_sample){ c1 - c0, (uint8_t)(l1 - l0) };
}
```

`lsu_extra`를 `cycles`로 나누면 그 구간에서 load/store를 기다린 비율입니다. `lsu_extra`가 한 바퀴 돌았는지는 알 수 없으므로, 결과를 믿으려면 `cycles`가 256보다 작아야 합니다. 아키텍처는 이 카운터에 작은 오차를 허용하므로, 몇 cycle 차이는 결론으로 쓰지 않습니다. 이 코드는 STM32F411의 device header(cmsis-device-f4 v2.6.10)로 컴파일만 확인했고 보드에서 실행하지 않았습니다. QEMU 11.1.3의 Cortex-M4 보드는 DWT를 0으로만 돌려주므로 실행 확인에 쓸 수 없습니다(5-07).

Armv8.1-M의 Cortex-M55와 M85는 다릅니다. 코어에 PMU를 선택해 넣을 수 있고, CMSIS의 `ARM_PMU_*` 함수로 `INST_RETIRED`나 `L1D_CACHE_REFILL` 같은 이벤트를 셉니다. 칩이 PMU를 포함했는지는 `__PMU_PRESENT`로 확인합니다.

### RISC-V: HPM

RISC-V에서 같은 일을 하는 것이 **HPM**(Hardware Performance Monitor)입니다. 구조는 PMUv3와 닮았습니다.

| 역할 | Armv8-A PMUv3 | RISC-V |
|---|---|---|
| cycle | `PMCCNTR_EL0` | `mcycle` |
| 끝난 명령 | 이벤트 0x08을 고름 | `minstret` (전용) |
| 이벤트 카운터 | `PMEVCNTR<n>_EL0` | `mhpmcounter3`~`mhpmcounter31` |
| 이벤트 선택 | `PMEVTYPER<n>_EL0` | `mhpmevent3`~`mhpmevent31` |
| 아래 권한에 허용 | `PMUSERENR_EL0` | `mcounteren`, `scounteren` |

`mcycle`과 `minstret`은 RV32에서도 64 bit입니다. 그래서 두 카운터를 표준대로 갖춘 코어라면 이벤트를 고르지 않고 IPC를 계산할 수 있습니다. ESP32-C3처럼 표준 `mcycle`과 `minstret` 대신 전용 CSR을 둔 칩도 있습니다([ESP32-C3 2장](/blog/embedded/riscv/esp32-c3-mastering/chapter02-riscv-core)). 또 다른 차이는 이벤트 번호에 있습니다. Arm은 0x03 같은 공통 번호를 정해 두었지만, RISC-V 사양은 이벤트 0이 "없음"이라는 것만 정하고 나머지는 플랫폼에 맡깁니다. `mhpmcounter`를 전부 읽기 전용 0으로 두는 구현도 사양에 맞습니다. 그래서 칩 매뉴얼에서 구현된 카운터와 이벤트 번호부터 찾습니다.

`mcounteren`의 비트 0~2는 CY, TM, IR이고 각각 `cycle`, `time`, `instret` 읽기를 바로 아래 권한 모드에 허용합니다. bit 3부터는 `hpmcounter3`~`hpmcounter31`입니다. S-mode가 있는 코어에서 사용자 프로그램까지 읽게 하려면 `scounteren`의 같은 비트도 켭니다. 꺼진 카운터를 읽으면 illegal instruction 예외가 납니다.

## 자주 하는 실수

> ⚠️ 0을 "일어나지 않았다"로 읽기

공통 이벤트는 `PMCEID`나 `perf list`로, 코어가 따로 정한 이벤트는 TRM으로 있는지 확인합니다. 공통 범위 밖의 없는 번호는 무엇이 세어질지도 정해져 있지 않습니다. 그다음 반드시 일어나는 코드(캐시보다 훨씬 큰 배열 읽기)로 0이 아닌지 봅니다.

> ⚠️ 카운터 하나로 원인을 단정하기

refill이 많아도 그것이 느린 이유가 아닐 수 있습니다. 비순차 실행 코어는 기다리는 동안 다른 명령을 실행합니다. 코드를 고쳐 refill을 줄였을 때 cycle도 줄어야 원인입니다.

> ⚠️ 다른 코어의 이벤트 번호를 그대로 쓰기

0xE7 같은 구현 정의 번호는 코어마다 뜻이 다르고, 공통 번호도 세는 범위가 다릅니다. 그 코어의 TRM에서 PMU 이벤트 표를 봅니다.

## 정리

숫자를 받았을 때 다음 순서로 확인합니다.

1. 이벤트가 있는 코어인가. 공통 이벤트는 `PMCEID`에서, 나머지는 TRM에서 확인합니다.
2. 답을 아는 코드에서 맞는 값이 나오는가.
3. 카운터 폭을 넘지 않았는가. A53의 이벤트 카운터는 32 bit, Cortex-M의 profiling 카운터는 8 bit입니다.
4. 커널이 섞이지 않았는가. 섞였다면 `:u`로 나눕니다.
5. 추정값은 아닌가. 비율을 낼 두 이벤트는 group으로 묶고, 횟수는 충분히 길게 잽니다.
6. 결론을 cycle이나 시간으로 냈는가. IPC와 MPKI는 이유를 설명하는 값입니다.

다음 편부터 Part 3 **System Level Performance**입니다. 코어 안에서 refill이 많다는 것을 알았다면, 그 요청이 코어 밖에서 얼마나 기다리는지가 다음 질문입니다. 첫 글은 **Bus Architecture**입니다.

## 관련 항목

- [3-01: Bus Architecture](/blog/embedded/performance-engineering/part3-01-bus-architecture) — refill 요청이 나가는 길과 동시 요청 수의 한계
- [2-09: SIMD NEON](/blog/embedded/performance-engineering/part2-09-simd-neon) — `neon1`과 `neon4`의 차이를 만드는 누산기 나누기
- [1-03: 측정의 기본](/blog/embedded/performance-engineering/part1-03-measurement) — 타이머 읽기와 `perf_user_access`
- [5-01: perf 기초](/blog/embedded/performance-engineering/part5-01-perf-basics) — perf 명령의 실제 출력과 권한 설정

## 참고 자료

- [Arm Cortex-A53 MPCore TRM (DDI 0500E)](https://developer.arm.com/documentation/ddi0500/e) 12.1, 12.2.3, 12.4.1 표 12-4, 12-6, 12-8, 12.9 표 12-28
- [ARM-software/data `pmu/`](https://github.com/ARM-software/data/tree/0806afb1f3479432c30a9488872bd7040a1fe874/pmu): `cortex-a75.json`, `cortex-a76.json`의 0x03, 0x10, 0x12
- [Arm Neoverse V2 PMU Guide, Issue 2.0](https://documentation-service.arm.com/static/66aced79882fec713ef481ab) 4.7 (slot 이벤트)
- [ARMv7-M Architecture Reference Manual (DDI 0403E.b)](https://developer.arm.com/documentation/ddi0403/latest/) C1.8.4, C1.8.7
- [CMSIS_6 `armv8m_pmu.h`](https://github.com/ARM-software/CMSIS_6/blob/v6.4.0/CMSIS/Core/Include/m-profile/armv8m_pmu.h) (Armv8.1-M PMU API)
- [RISC-V Privileged Architecture, Version 20211203](https://github.com/riscv/riscv-isa-manual/releases/tag/Priv-v1.12) 3.1.10, 3.1.11, 4.1.5
- [`perf_event_open(2)`](https://man7.org/linux/man-pages/man2/perf_event_open.2.html): event group, `time_enabled`와 `time_running`, `precise_ip`(skid)
- Linux v6.12: [`arm_pmuv3.h`](https://github.com/torvalds/linux/blob/v6.12/include/linux/perf/arm_pmuv3.h)(이벤트 번호, 레지스터 비트), [`arm_pmuv3.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/perf/arm_pmuv3.c)(perf 이름 대응), [`sbsa.json`](https://github.com/torvalds/linux/blob/v6.12/tools/perf/pmu-events/arch/arm64/sbsa.json)(Top-Down), `drivers/perf/arm_pmu.c`(overflow 누적), `tools/lib/perf/evsel.c`(추정 계산), `kernel/events/core.c`(교대 간격), `Documentation/admin-guide/sysctl/kernel.rst`(권한)
- QEMU v11.2.0 [`target/arm/cpregs-pmu.c`](https://github.com/qemu/qemu/blob/v11.2.0/target/arm/cpregs-pmu.c) (지원하는 이벤트)
