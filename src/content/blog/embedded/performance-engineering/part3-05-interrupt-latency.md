---
title: "Interrupt Latency 분석 — 진입·Flash 대기·Tail-Chaining·최악값 세기"
slug: "embedded/performance-engineering/part3-05-interrupt-latency"
date: 2026-04-25T09:04:00
description: "Cortex-M 인터럽트 진입 12 cycle이 성립하는 조건과 STM32F407 flash 대기를 짚고, 마스킹 구간·높은 우선순위 ISR까지 더해 최악 지연 시간을 세는 방법을 Arm 문서·RM0090·CMSIS로 정리합니다."
series: "Embedded Performance Engineering"
seriesOrder: 23
tags: [interrupt, latency, tail-chaining, lazy-stacking]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **인터럽트 지연 시간(interrupt latency)은 IRQ가 들어온 순간부터 ISR의 첫 명령이 실행될 때까지의 시간입니다.** Cortex-M4의 진입 12 cycle은 그중 한 항일 뿐이고, 실제 최악값에는 인터럽트를 막아 둔 구간, 먼저 도는 ISR, flash 대기가 더해집니다.

## 어떤 문제를 푸는가

모터 제어 루프가 엔코더 펄스를 놓치거나 UART가 바이트를 잃는 일은 평균 지연 시간이 아니라 *가장 늦게* 응답한 한 번 때문에 생깁니다. 데이터시트의 "12 cycle"만 믿고 마감 시간을 잡으면, 그 숫자가 가정한 조건 밖에서 마감을 넘깁니다.

이 글은 Cortex-M 인터럽트 지연 시간을 이루는 항을 하나씩 나누고, 각 항을 어디서 얻는지 정리합니다. 수치는 Arm 문서와 STM32F407 reference manual(RM0090 Rev 23)에서 가져왔고, 보드에서 재지 않았습니다. QEMU는 cycle을 모델링하지 않으므로([1-03 성능 측정의 기본](/blog/embedded/performance-engineering/part1-03-measurement)) 인터럽트 지연 시간을 QEMU로 잴 수도 없습니다. 측정 코드는 `arm-none-eabi-gcc` 16.2.0으로 Cortex-M4용으로 컴파일해 어떤 명령이 측정 구간에 들어가는지까지만 확인했습니다. Linux 쪽 wake-up 지연은 [1-04](/blog/embedded/performance-engineering/part1-04-statistics)·[1-05](/blog/embedded/performance-engineering/part1-05-realtime)에서 cyclictest로 쟀습니다.

## 진입 지연 — 12 cycle이 성립하는 조건

| CPU | 진입 cycle | 출처 |
|---|---:|---|
| Cortex-M0 | 16 | Joseph Yiu, Arm Community 블로그(2016-04-01) 표 1 |
| Cortex-M0+ | 15 | 같은 표 |
| Cortex-M3 | 12 | 같은 표 |
| Cortex-M4 | 12 | 같은 표, Cortex-M4 TRM(Technical Reference Manual) r0p1 3.9.2 |

STM32F407의 코어는 r0p1이고, 이 판의 M4 TRM 3.9.2는 wait state 없는 메모리에서 인터럽트가 assert된 때부터 ISR 첫 명령까지 *최대* 12 cycle, ISR에서 돌아오는 데 10 cycle이 든다고 적습니다. 같은 절에 따르면 이때 ISR 첫 명령의 fetch는 stack push와 병렬로 일어납니다. [Yiu의 글](https://developer.arm.com/community/arm-community-blogs/b/architectures-and-processors-blog/posts/beginner-guide-on-interrupt-latency-and-interrupt-latency-of-the-arm-cortex-m-processors)은 이 값이 성립하는 가정을 이렇게 적습니다.

- 메모리 wait state가 0입니다.
- 다른 bus master가 같은 자원을 쓰고 있지 않습니다.
- 다른 예외가 처리 중이지 않습니다.
- Cortex-M4에서 FPU를 켰다면 lazy stacking이 켜져 있습니다(리셋 기본값).
- 지금 실행 중인 명령이 unaligned 전송이나 bit-band 전송이 아닙니다.
- 칩의 시스템 설계가 인터럽트 신호 경로에 지연을 더하지 않습니다.

이 글은 이 가정 가운데 첫 번째와 세 번째를 봅니다. 세 번째는 아래 "최악 지연 시간 세기"에서, 첫 번째는 바로 다음 절에서 봅니다.

## Flash 대기가 진입을 늘리는 경우 — STM32F407

STM32F407을 168 MHz로 돌리면 flash를 바로 읽을 수 없습니다. RM0090 Rev 23 Table 11에 따르면 전원 2.7~3.6 V에서 CPU 클록(HCLK)이 150 MHz를 넘고 168 MHz 이하일 때 flash에는 5 wait state(읽기 한 번에 6 CPU cycle)가 필요합니다. 12 cycle의 첫 가정이 이 칩에서는 그대로 성립하지 않습니다.

ST는 이 대기를 ART accelerator로 감춥니다. RM0090 §3.5.2에 따르면 ART는 순차 코드에서는 다음 128 bit line을 미리 읽고(prefetch), 64 line짜리 명령 캐시로 분기 목적지를 보관합니다. 그러나 분기한 곳의 명령이 지금 line에도, 미리 읽은 line에도, 캐시에도 없으면 "the penalty in terms of number of cycles is at least equal to the number of wait states"라고 적습니다. ISR 첫 명령의 fetch도 순차 fetch가 아니므로, 그 ISR이 한동안 돌지 않아 캐시에서 밀려났다면 168 MHz에서 그 fetch에 적어도 5 cycle의 penalty가 붙습니다. 다만 이 fetch는 stack push와 병렬로 일어나므로, penalty 중 몇 cycle이 진입 시간에 실제로 더해지는지는 문서에 없습니다.

그러니 STM32F407에서 "12 cycle"은 0 wait state를 가정한 값이고, ART miss가 섞이면 얼마나 늘어나는지는 칩에서 재야 압니다. 자주 쓰지 않지만 늦으면 안 되는 ISR일수록 캐시 miss 쪽을 가정해야 합니다.

## Tail-chaining과 late arrival — 연달아 오는 인터럽트

ISR A가 끝날 때 다른 인터럽트 B가 pending이면, 프로세서는 레지스터를 stack에서 꺼냈다가 다시 넣는 대신 바로 B로 넘어갑니다. ARMv7-M ARM(DDI 0403E) B1.5.12는 이 최적화를 tail-chaining이라 부르고, M4 TRM 3.9.2는 wait state 없는 메모리에서 tail-chaining이 6 cycle이며 stack push·pop 없이 다음 ISR의 명령만 fetch한다고 적습니다.

그림 위 줄은 tail-chaining이 없을 때 A의 복귀 10 cycle과 B의 진입 12 cycle을 차례로 치르는 경우이고, 아래 줄은 그 22 cycle이 6 cycle로 줄어드는 경우입니다.

![Tail-chaining 비교: 위 줄은 ISR A 뒤 복귀 10 cycle과 진입 12 cycle을 거쳐 ISR B까지 22 cycle, 아래 줄은 tail-chaining으로 6 cycle 만에 ISR B로 넘어감](/images/blog/perf-eng/diagrams/part3-05-tail-chaining.svg)

연달아 오는 인터럽트를 ISR 여러 개로 나눌지 하나로 합칠지 비교할 때도 이 숫자로 셉니다. 각자 ISR로 두면 사이마다 6 cycle이 들고, 처음 진입 12 cycle과 마지막 복귀 10 cycle만 따로 듭니다. STM32F407처럼 flash에 wait state가 있는 칩에서는 다음 ISR의 첫 명령을 가져오는 fetch에 앞 절의 flash 대기가 더해질 수 있습니다.

Late arrival은 반대 방향의 최적화입니다. ARMv7-M ARM B1.5.11에 따르면 예외 진입 sequence 도중에 더 높은 우선순위 인터럽트가 도착하면, 진입 sequence를 다시 하지 않고 그 인터럽트가 이 sequence를 이어받습니다. 원래 예외는 나중에 도착한 예외에서 돌아온 뒤 처리됩니다. 아키텍처는 진입 도중 어느 시점까지 이것을 인식하는지는 정하지 않습니다. 그림에서 B는 A를 위한 push 도중에 도착해 그 push를 그대로 쓰고, A는 B가 끝난 뒤에 실행됩니다.

![Late arrival: main 코드 실행 중 A를 위한 push가 진행되는 동안 더 높은 우선순위 B가 도착하면 push를 그대로 쓰고 ISR B를 먼저 실행한 뒤 ISR A를 실행](/images/blog/perf-eng/diagrams/part3-05-late-arrival.svg)

두 동작이 레지스터 수준에서 어떻게 보이는지는 [Modern Recipes 2-04 Cortex-M4 예외 처리](/blog/embedded/modern-recipes/part2-04-cortex-m-exceptions)에 있습니다. 이 글에서는 지연 시간에 미치는 효과만 씁니다. 낮은 우선순위 인터럽트 A는 late arrival 때문에 B의 실행 시간만큼 늦어지고, 이것이 아래에서 세는 "더 높은 우선순위 ISR" 항입니다.

## Lazy stacking — FPU가 있는 M4·M7

FPU 레지스터까지 stack에 넣으면 진입이 길어집니다. lazy stacking은 stack에 FP 레지스터 자리만 잡아 두고, ISR이 실제로 FP 명령을 쓸 때 저장합니다. ARMv7-M ARM B3.2.21에 따르면 `FPCCR.ASPEN`(bit 31, 리셋값 1)은 FP context의 자동 보존을, `FPCCR.LSPEN`(bit 30, 리셋값 1)은 lazy context save를 켭니다. 같은 절은 `LSPACT`가 lazy 보존이 미뤄진 상태인지를 나타낸다고 적습니다.

아래는 이 비트를 바꾸는 CMSIS 코드입니다. 리셋값이 이미 켜짐이므로 보통은 손대지 않습니다. 바꿔야 한다면 B3.2.21의 제약대로, CPACR(Coprocessor Access Control Register)로 FPU(CP10·CP11) 접근을 허용하기 전이면서 `CONTROL` 레지스터의 `FPCA` 비트가 0일 때 바꿉니다.

```c
FPU->FPCCR |= FPU_FPCCR_LSPEN_Msk;    /* lazy stacking on (reset value) */
FPU->FPCCR &= ~FPU_FPCCR_LSPEN_Msk;   /* off: save FP context at entry */
```

Yiu의 표에서 Cortex-M4의 12 cycle도 lazy stacking이 켜진 상태의 값입니다. 그래서 ISR이 FP 명령을 처음 쓰는 순간에 저장 비용이 생기고, 그 비용은 진입 12 cycle이 아니라 ISR 본문 시간에 들어갑니다. 짧아야 하는 ISR이라면 FP 연산을 태스크로 옮겨 저장 자체를 피합니다.

## 진입 시간 재기 — CYCCNT

보드가 있다면 DWT의 cycle counter `CYCCNT`로 진입 시간을 직접 잴 수 있습니다. 소프트웨어로 인터럽트를 pending시키기 직전의 cycle 값과, ISR 첫머리에서 읽은 cycle 값의 차이를 봅니다. [1-03](/blog/embedded/performance-engineering/part1-03-measurement)에서 본 대로 `CYCCNT`는 켜야 셉니다. 아래 코드는 counter를 켜고 인터럽트를 허용하는 초기화까지 담았습니다.

```c title="irq-entry.c"
#include "stm32f407xx.h"

static volatile uint32_t isr_entry_cycle;

void EXTI0_IRQHandler(void)
{
    isr_entry_cycle = DWT->CYCCNT;               /* first statement of the ISR */
    NVIC_ClearPendingIRQ(EXTI0_IRQn);
}

void irq_entry_init(void)
{
    CoreDebug->DEMCR |= CoreDebug_DEMCR_TRCENA_Msk;  /* turn on the DWT block */
    DWT->CYCCNT = 0;
    DWT->CTRL |= DWT_CTRL_CYCCNTENA_Msk;             /* start the cycle counter */
    NVIC_SetPriority(EXTI0_IRQn, 0);
    NVIC_EnableIRQ(EXTI0_IRQn);
}

uint32_t measure_empty(void)
{
    uint32_t t0 = DWT->CYCCNT;
    uint32_t t1 = DWT->CYCCNT;
    return t1 - t0;                              /* cost of the two reads */
}

uint32_t measure_irq_entry(void)
{
    uint32_t t = DWT->CYCCNT;
    NVIC_SetPendingIRQ(EXTI0_IRQn);              /* store to NVIC ISPR */
    __DSB(); __ISB();
    return isr_entry_cycle - t;
}
```

EXTI0 핀은 쓰지 않습니다. 인터럽트 컨트롤러인 NVIC(Nested Vectored Interrupt Controller)에서 직접 pending 비트를 세우므로 외부 신호 없이 ISR이 불립니다. CMSIS 5.9.0 헤더와 함께 `arm-none-eabi-gcc` 16.2.0(`-mcpu=cortex-m4 -mthumb -mfloat-abi=hard -mfpu=fpv4-sp-d16 -O2 -ffreestanding`)으로 컴파일하면 측정 구간의 양 끝은 이렇게 됩니다.

```text
$ arm-none-eabi-objdump -d --no-show-raw-insn irq-entry.o
00000000 <EXTI0_IRQHandler>:
   0:	ldr	r2, [pc, #16]	@ (14 <EXTI0_IRQHandler+0x14>)
   2:	ldr	r1, [pc, #20]	@ (18 <EXTI0_IRQHandler+0x18>)
   4:	ldr	r3, [pc, #20]	@ (1c <EXTI0_IRQHandler+0x1c>)
   6:	ldr	r0, [r2, #4]
   8:	str	r0, [r1, #0]
...
00000064 <measure_irq_entry>:
  64:	ldr	r2, [pc, #24]	@ (80 <measure_irq_entry+0x1c>)
  66:	ldr	r3, [pc, #28]	@ (84 <measure_irq_entry+0x20>)
  68:	movs	r1, #64	@ 0x40
  6a:	ldr	r3, [r3, #4]
  6c:	str.w	r1, [r2, #256]	@ 0x100
  70:	dsb	sy
  74:	isb	sy
```

`measure_irq_entry()`는 `0x6a`에서 `CYCCNT`를 읽은 뒤 `0x6c`의 store로 NVIC의 pending 비트(ISPR)를 세웁니다. ISR 쪽에서는 `CYCCNT`를 읽는 `0x6`의 `ldr` 앞에, 코드 바로 뒤 flash에 둔 상수 묶음(literal pool)에서 주소를 가져오는 `ldr` 세 개가 먼저 실행됩니다. 이 상수 읽기도 flash 읽기라, RM0090 §3.5.2의 설명대로 데이터용 D-Code 버스로 읽히고 ART의 데이터 캐시에 없으면 값이 올 때까지 pipeline이 멈춥니다. 그래서 측정값은 표의 12 cycle보다 크게 나옵니다. `measure_empty()`로 읽기 두 번의 비용을 먼저 재서 빼고, 남은 값이 12와 얼마나 다른지가 이 칩의 flash 대기와 버스 상태를 보여 줍니다. 같은 측정을 ISR 코드가 캐시에 있을 때(연달아 여러 번)와 없을 때(긴 코드를 돌린 직후) 나눠 재면 앞 절의 ART miss 비용이 드러납니다.

## 최악 지연 시간 세기

평균이 아니라 최악값을 알려면 IRQ가 들어온 뒤 ISR 첫 명령까지 끼어들 수 있는 것을 모두 더합니다. 그림의 네 항이 그것입니다.

![최악 인터럽트 지연 시간을 네 항의 합으로 나타낸 막대: 가장 긴 마스킹 구간(PRIMASK·BASEPRI), 더 높은 우선순위 ISR, 진입 12 cycle(M4 TRM, wait state 0), flash 대기(F407 168 MHz에서 ART miss 때 fetch penalty 5 wait state 이상, 진입에 더해지는 양은 재서 넣음)를 지나 ISR 첫 명령](/images/blog/perf-eng/diagrams/part3-05-irq-latency.svg)

진입 12 cycle과 flash 대기는 앞에서 봤습니다. 나머지 두 항은 코드가 정합니다.

### 인터럽트를 막는 구간 — PRIMASK와 BASEPRI

`__disable_irq()`는 PRIMASK 레지스터를 세웁니다. PRIMASK가 서 있는 동안에는 우선순위를 설정할 수 있는 모든 인터럽트가 기다립니다.

```c
__disable_irq();      /* set PRIMASK */
/* critical section */
__enable_irq();
```

그래서 시스템의 최악 지연 시간에는 가장 긴 critical section의 길이가 그대로 더해집니다. 이 길이는 [1-05 실시간 성능 분석](/blog/embedded/performance-engineering/part1-05-realtime)의 응답 시간 분석(RTA, Response Time Analysis) 식에서 blocking 항 $B_i$에 들어갑니다.

모든 인터럽트를 막을 필요가 없으면 BASEPRI로 일부만 막습니다.

```c
__set_BASEPRI(0x40);   /* 4-bit chip: block priority 4..15, let 0..3 through */
/* critical section, high-priority IRQs still run */
__set_BASEPRI(0);
```

ARMv7-M ARM B1.5.4에 따르면 BASEPRI는 0이면 효과가 없고, 0이 아닌 값은 AIRCR.PRIGROUP에 따라 우선순위 마스크로 작용해 그 값보다 높은 우선순위만 실행되게 합니다. 위 예에서 우선순위 0~3 인터럽트에게는 이 critical section이 마스킹 구간 항에 들어가지 않습니다.

FreeRTOS의 critical section이 이 방식입니다. *Mastering the FreeRTOS Real Time Kernel* 7.8절은 `configMAX_SYSCALL_INTERRUPT_PRIORITY`(새 이름 `configMAX_API_CALL_INTERRUPT_PRIORITY`)를 "interrupt-safe API를 부를 수 있는 가장 높은 인터럽트 우선순위"로 정의합니다. 같은 절 그림 7.14의 예에서 그보다 높은 우선순위의 인터럽트는 critical section에 막히지 않지만, FreeRTOS API를 전혀 쓸 수 없습니다. 지연 시간이 가장 중요한 인터럽트는 이 경계 위에 두고, 커널과는 queue 대신 공유 변수로만 주고받는 설계가 여기서 나옵니다.

### 더 높은 우선순위 ISR — preempt priority와 grouping

IRQ가 들어왔을 때 이미 더 높은 우선순위 ISR이 돌고 있거나, late arrival로 먼저 들어오면 그 ISR의 실행 시간만큼 기다립니다. 무엇이 "더 높은"지는 NVIC 우선순위 grouping이 정합니다.

```c
NVIC_SetPriorityGrouping(3);
NVIC_SetPriority(EXTI0_IRQn, NVIC_EncodePriority(3, 1, 0));   /* group, preempt, sub */
```

`NVIC_SetPriorityGrouping(3)`의 뜻은 칩이 구현한 우선순위 bit 수(`__NVIC_PRIO_BITS`)에 따라 달라집니다. STM32F407처럼 `__NVIC_PRIO_BITS`가 4인 칩에서는 PriorityGroup 3이 preempt 4 bit(16단계), sub 0 bit입니다. 다른 칩에서 bit를 나누는 식은 CMSIS 5.9.0 `core_cm4.h`의 `NVIC_EncodePriority()`에 있습니다. Arm 문서와 [Modern Recipes 2-04](/blog/embedded/modern-recipes/part2-04-cortex-m-exceptions)는 preempt priority를 group priority, sub priority를 subpriority라고 부릅니다.

- **Preempt priority**가 더 높은(숫자가 작은) 인터럽트만 실행 중인 ISR을 선점합니다. 선점할 수 있는 ISR의 실행 시간이 이 항에 들어갑니다.
- **Sub priority**는 preempt priority가 같은 인터럽트가 동시에 pending일 때 고르는 순서입니다. 선점하지는 못하지만, 같은 preempt 단계 안에서 먼저 뽑힌 ISR이 끝날 때까지 기다리게 합니다.

### 계산 예

168 MHz STM32F407에서 우선순위 1인 엔코더 인터럽트의 최악 지연 시간을 센다고 합시다. 아래 입력값은 계산을 보여 주기 위한 *가정*이고, 실제 값은 각 항을 재서 넣습니다.

| 항 | 가정 | cycle |
|---|---|---:|
| 가장 긴 마스킹 구간 | `__disable_irq()` 구간 하나가 300 cycle | 300 |
| 더 높은 우선순위 ISR | 우선순위 0인 ISR 하나가 200 cycle, 한 번 선점 | 200 |
| 진입 | M4 TRM r0p1 3.9.2 | 12 |
| flash 대기 | ISR 첫 명령 캐시 miss 한 번, 5 wait state가 진입에 그대로 더해진다고 가정 | 5 |
| 합 | | 517 |

517 cycle은 168 MHz에서 517 / 168 = 3.08 µs입니다. 진입 12 cycle(0.07 µs)은 이 합의 2.3%이고, 나머지 505 cycle 가운데 500 cycle이 코드가 만든 항입니다. 이 인터럽트의 마감이 2 µs라면 진입 12 cycle을 줄여서는 닿을 수 없고, 마스킹 구간을 BASEPRI로 바꿔 이 인터럽트를 통과시키거나 우선순위 0 ISR을 짧게 만드는 쪽이 답입니다. 우선순위 0 ISR이 마감 안에 두 번 이상 올 수 있다면 RTA 식처럼 횟수를 곱해 더합니다.

## ISR을 짧게 — 다른 인터럽트의 지연을 줄이는 쪽

내 ISR의 실행 시간은 더 낮은 우선순위 인터럽트에게는 "더 높은 우선순위 ISR" 항입니다. 그래서 ISR에서는 꼭 필요한 일만 하고, 나머지는 태스크나 메인 루프로 미룹니다. 아래 두 예제의 `ring_buffer_put()`·`process_packet()`·`rx_queue`·`rx_drops`는 설명용 이름입니다.

```c
volatile uint32_t flag;

void USART2_IRQHandler(void) {
    uint8_t byte = USART2->DR;   /* top half: only what must happen now */
    ring_buffer_put(byte);
    flag = 1;
}

void main_loop(void) {
    if (flag) {
        flag = 0;
        process_packet();       /* bottom half: task context */
    }
}
```

FreeRTOS에서는 ISR에서 queue나 notification으로 태스크를 깨웁니다. *Mastering the FreeRTOS Real Time Kernel* 7.2.1은 ISR에서 쓰는 API는 이름이 `FromISR`로 끝나며, "Never call a FreeRTOS API function that does not have "FromISR" in its name from an ISR"이라고 적습니다. 아래 ISR은 받은 바이트를 queue에 넣고, 그 때문에 더 높은 우선순위 태스크가 깨어났으면 ISR이 끝나자마자 그 태스크로 전환합니다.

```c
void USART2_IRQHandler(void) {
    BaseType_t hp = pdFALSE;
    uint8_t byte = USART2->DR;
    if (xQueueSendFromISR(rx_queue, &byte, &hp) != pdPASS) {
        rx_drops++;             /* queue full: count the drop */
    }
    portYIELD_FROM_ISR(hp);
}
```

ISR과 태스크 사이의 역할 나누기는 [Practical RTOS Internals 1-05](/blog/embedded/rtos/practical-internals/part1-05-interrupts-rtos)가 더 깊게 다룹니다.

## 인터럽트 하나의 고정 비용

인터럽트가 아주 잦으면 지연 시간보다 고정 비용이 문제가 됩니다. 진입 12 + 복귀 10 cycle(wait state 없는 메모리에서의 값)만 쳐도, 168 MHz Cortex-M4에서 1 µs(168 cycle)마다 오는 인터럽트는 ISR 본문이 비어 있어도 CPU의 22 / 168 = 13%를 씁니다. flash 대기가 더해지면 이 비율은 더 커집니다.

이때 쓰는 방법은 여러 이벤트를 모아 한 번에 처리하기(coalescing), 이벤트가 아주 잦을 때 polling으로 전환하기, 데이터 이동이라면 [3-03](/blog/embedded/performance-engineering/part3-03-dma-performance)의 DMA로 인터럽트 자체를 줄이기입니다. 자세한 대처는 다음 편에서 다룹니다.

## 자주 보는 함정

- **ISR 안에서 긴 계산을 합니다.** 아래 ISR이 FFT를 도는 동안 같거나 낮은 우선순위 인터럽트는 모두 기다리고, 그 시간이 그들의 지연 시간 항이 됩니다. FFT는 태스크로 미룹니다.

```c
void ADC_IRQHandler(void) {
    process_sample();
    calculate_fft();        /* long computation inside the ISR */
}
```

- **인터럽트를 끈 채 기다립니다.** 아래 코드는 다른 태스크나 인터럽트가 줘야 할 semaphore를 PRIMASK를 세운 채 기다립니다. 줄 쪽이 실행되지 못하므로 영원히 기다릴 수 있습니다.

```c
__disable_irq();
xSemaphoreTake(sem, portMAX_DELAY);
```

- **12 cycle만 마감 계산에 넣습니다.** 계산 예처럼 네 항을 다 더해야 최악값이 됩니다.

## 정리

- Cortex-M0 16, M0+ 15, M3·M4 12 cycle은 wait state 0, 다른 예외 없음 같은 가정 아래의 진입 시간입니다(Yiu 2016, M4 TRM r0p1 3.9.2).
- STM32F407 168 MHz는 flash 5 wait state이고, ART에 없는 ISR 첫 명령 fetch에는 적어도 그만큼의 penalty가 붙습니다. 진입 시간에 얼마가 더해지는지는 재야 압니다(RM0090 §3.5.2, Table 11).
- 최악 지연 시간은 가장 긴 마스킹 구간, 더 높은 우선순위 ISR, 진입, flash 대기의 합이고, 대부분은 코드가 만든 항입니다.
- BASEPRI는 일부 인터럽트만 막아, 그보다 높은 우선순위 인터럽트의 마스킹 항을 없앱니다. FreeRTOS의 `configMAX_SYSCALL_INTERRUPT_PRIORITY`가 그 경계입니다.
- Tail-chaining은 wait state 없는 메모리에서 연속 인터럽트 사이를 최대 22 cycle에서 6 cycle로 줄이고, late arrival은 낮은 우선순위 인터럽트를 높은 쪽 ISR만큼 늦춥니다.

## 다음 편

[3-06 Interrupt Storm 처리](/blog/embedded/performance-engineering/part3-06-interrupt-storm)는 인터럽트의 고정 비용이 CPU를 다 먹는 상황을 coalescing·polling 전환으로 다룹니다.

## 관련 항목

- [1-03: 성능 측정의 기본](/blog/embedded/performance-engineering/part1-03-measurement) — `CYCCNT`로 구간을 재는 방법과 측정 경계 비용
- [1-05: 실시간 성능 분석](/blog/embedded/performance-engineering/part1-05-realtime) — 마스킹 구간이 들어가는 RTA blocking 항
- [3-04: DMA vs CPU](/blog/embedded/performance-engineering/part3-04-dma-vs-cpu) — 앞 편, 인터럽트 대신 DMA로 옮길 때의 판단
- [Modern Recipes 2-04: Cortex-M4 예외 처리](/blog/embedded/modern-recipes/part2-04-cortex-m-exceptions) — vector table·tail-chaining·late arrival을 레지스터 수준에서
- [Practical RTOS Internals 1-05: 인터럽트와 RTOS](/blog/embedded/rtos/practical-internals/part1-05-interrupts-rtos) — ISR과 태스크의 역할 나누기, FromISR API

## 참고 자료

- [Joseph Yiu, A Beginner's Guide on Interrupt Latency - and Interrupt Latency of the Arm Cortex-M processors (2016)](https://developer.arm.com/community/arm-community-blogs/b/architectures-and-processors-blog/posts/beginner-guide-on-interrupt-latency-and-interrupt-latency-of-the-arm-cortex-m-processors)
- [Arm Cortex-M4 Processor Technical Reference Manual r0p1 (100166_0001_04_en)](https://developer.arm.com/documentation/100166/0001/) 3.9.2 Interrupt latency
- ARMv7-M Architecture Reference Manual (DDI 0403E) B1.5.4, B1.5.11, B1.5.12, B3.2.21
- STMicroelectronics RM0090 Rev 23: §3.5.2 ART accelerator, Table 11 flash wait states
- [CMSIS 5.9.0 `core_cm4.h`](https://github.com/ARM-software/CMSIS_5/blob/5.9.0/CMSIS/Core/Include/core_cm4.h) `NVIC_EncodePriority()`
- [*Mastering the FreeRTOS Real Time Kernel*](https://github.com/FreeRTOS/FreeRTOS-Kernel-Book) 7.2.1, 7.8
