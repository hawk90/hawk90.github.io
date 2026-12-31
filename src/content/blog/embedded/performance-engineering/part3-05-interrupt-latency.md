---
title: "Interrupt Latency 분석 — 진입·Flash 대기·Tail-Chaining·최악값 세기"
slug: "embedded/performance-engineering/part3-05-interrupt-latency"
date: 2026-04-25T09:04:00
description: "UART와 엔코더 ISR이 함께 있는 STM32F407에서 최악 인터럽트 지연을 셉니다. 진입 12 cycle의 조건, 가장 긴 마스킹 구간을 재는 코드, 더 높은 우선순위와 같은 우선순위 ISR까지 더하는 법을 다룹니다."
series: "Embedded Performance Engineering"
seriesOrder: 23
tags: [interrupt, latency, tail-chaining, lazy-stacking]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **인터럽트 지연 시간(interrupt latency)은 IRQ가 들어온 순간부터 ISR의 첫 명령이 실행될 때까지의 시간입니다.** Cortex-M4의 진입 12 cycle은 그중 한 항일 뿐이고, 실제 최악값에는 인터럽트를 막아 둔 구간, 먼저 도는 ISR, flash 대기가 더해집니다. 먼저 도는 ISR에는 우선순위가 같은 ISR도 들어갑니다.

## 어떤 문제를 푸는가

모터 제어 루프가 엔코더 펄스를 놓치거나 UART가 바이트를 잃는 일은 평균 지연 시간이 아니라 *가장 늦게* 응답한 한 번 때문에 생깁니다. 데이터시트의 "12 cycle"만 믿고 마감 시간을 잡으면, 그 숫자가 가정한 조건 밖에서 마감을 넘깁니다.

IRQ가 들어온 뒤 ISR의 첫 명령까지 끼어들 수 있는 것은 네 가지입니다.

![최악 인터럽트 지연 시간을 네 항의 합으로 나타낸 막대. 가장 긴 마스킹 구간, 먼저 도는 ISR(더 높거나 같은 우선순위), 진입 12 cycle(wait state 0), flash 대기를 지나 ISR 첫 명령에 이름](/images/blog/perf-eng/diagrams/part3-05-irq-latency.svg)

오른쪽의 진입과 flash 대기는 칩이 정하고, 왼쪽의 마스킹과 먼저 도는 ISR은 코드가 정합니다. 이 글은 칩이 정하는 쪽부터 보고, 코드가 정하는 쪽을 재는 방법과 네 항을 더하는 예로 끝냅니다.

수치는 Arm 문서와 STM32F407 reference manual(RM0090 Rev 23)에서 가져왔고, 보드에서 재지 않았습니다. QEMU는 cycle을 모델링하지 않으므로([1-03 성능 측정의 기본](/blog/embedded/performance-engineering/part1-03-measurement)) 진입 12 cycle이나 flash 대기를 QEMU로 잴 수는 없습니다. QEMU에서는 어떤 ISR이 먼저 도는지와 그 때문에 기다리는 시간만 확인했습니다. 보드용 코드는 `arm-none-eabi-gcc` 16.2.0으로 컴파일까지 했습니다. Linux 쪽 wake-up 지연은 [1-04](/blog/embedded/performance-engineering/part1-04-statistics)·[1-05](/blog/embedded/performance-engineering/part1-05-realtime)에서 cyclictest로 쟀습니다.

## 진입 지연 — 12 cycle이 성립하는 조건

| CPU | 진입 cycle | 출처 |
|---|---:|---|
| Cortex-M0 | 16 | Joseph Yiu, Arm Community 블로그(2016-04-01) 표 1 |
| Cortex-M0+ | 15 | 같은 표 |
| Cortex-M3 | 12 | 같은 표 |
| Cortex-M4 | 12 | 같은 표, Cortex-M4 TRM(Technical Reference Manual) r0p1 3.9.2 |

STM32F407의 코어는 r0p1이고, 이 판의 M4 TRM 3.9.2는 메모리가 기다림 없이(wait state 0) 응답할 때 인터럽트 신호부터 ISR 첫 명령까지 *최대* 12 cycle, ISR에서 돌아오는 데 10 cycle이 든다고 적습니다. 이 12 cycle 동안 프로세서는 레지스터 8개를 스택에 넣으면서(push), 동시에 ISR의 첫 명령을 읽어 옵니다(fetch). [Yiu의 글](https://developer.arm.com/community/arm-community-blogs/b/architectures-and-processors-blog/posts/beginner-guide-on-interrupt-latency-and-interrupt-latency-of-the-arm-cortex-m-processors)은 이 값이 성립하는 가정을 이렇게 적습니다.

- 메모리 wait state가 0입니다.
- DMA처럼 버스를 쓰는 다른 장치가 같은 메모리를 쓰고 있지 않습니다.
- 다른 예외가 처리 중이지 않습니다.
- Cortex-M4에서 FPU를 켰다면 lazy stacking이 켜져 있습니다(리셋 기본값).
- 지금 실행 중인 명령이 주소가 정렬되지 않은(unaligned) 전송이나 비트 하나를 주소로 다루는 bit-band 전송이 아닙니다.
- 칩의 시스템 설계가 인터럽트 신호 경로에 지연을 더하지 않습니다.

이 글은 이 가정 가운데 자주 깨지는 둘을 봅니다. 첫 번째는 바로 다음 절에서, 세 번째는 아래 "최악 지연 시간 세기"에서 봅니다.

## Flash 대기가 진입을 늘리는 경우 — STM32F407

STM32F407을 168 MHz로 돌리면 flash를 바로 읽을 수 없습니다. RM0090 Rev 23 Table 11에 따르면 전원 2.7~3.6 V에서 CPU 클록(HCLK)이 150 MHz를 넘고 168 MHz 이하일 때 flash에는 5 wait state(읽기 한 번에 6 CPU cycle)가 필요합니다. 12 cycle의 첫 가정이 이 칩에서는 그대로 성립하지 않습니다.

ST는 이 대기를 ART accelerator로 감춥니다. RM0090 §3.5.2에 따르면 ART는 순차 코드에서는 다음 128 bit line을 미리 읽고(prefetch), 64 line짜리 명령 캐시로 분기 목적지를 보관합니다. 그러나 분기한 곳의 명령이 지금 line에도, 미리 읽은 line에도, 캐시에도 없으면 적어도 wait state 수만큼의 cycle을 더 기다린다고 적습니다. ISR의 첫 명령도 갑자기 뛰어간 곳에 있습니다. 그 ISR이 한동안 돌지 않아 캐시에서 밀려났다면 168 MHz에서 첫 명령을 읽는 데 적어도 5 cycle이 더 듭니다. 다만 첫 명령 읽기는 스택에 넣는 일과 동시에 일어나므로, 이 가운데 몇 cycle이 진입 시간에 실제로 더해지는지는 문서에 없습니다.

그러니 STM32F407에서 "12 cycle"은 0 wait state를 가정한 값이고, ART miss가 섞이면 얼마나 늘어나는지는 칩에서 재야 압니다. 자주 쓰지 않지만 늦으면 안 되는 ISR일수록 캐시 miss 쪽을 가정해야 합니다.

## Tail-chaining과 late arrival — 연달아 오는 인터럽트

ISR A가 끝날 때 다른 인터럽트 B가 pending이면, 프로세서는 레지스터를 스택에서 꺼냈다가 다시 넣는 대신 바로 B로 넘어갑니다. ARMv7-M ARM(DDI 0403E) B1.5.12는 이 최적화를 tail-chaining이라 부르고, M4 TRM 3.9.2는 wait state 없는 메모리에서 tail-chaining이 6 cycle이며 스택에 넣고 꺼내는 일 없이 다음 ISR의 명령만 읽는다고 적습니다.

그림 위 줄은 tail-chaining이 없을 때 A의 복귀 10 cycle과 B의 진입 12 cycle을 차례로 치르는 경우이고, 아래 줄은 그 22 cycle이 6 cycle로 줄어드는 경우입니다.

![Tail-chaining 비교: 위 줄은 ISR A 뒤 복귀 10 cycle과 진입 12 cycle을 거쳐 ISR B까지 22 cycle, 아래 줄은 tail-chaining으로 6 cycle 만에 ISR B로 넘어감](/images/blog/perf-eng/diagrams/part3-05-tail-chaining.svg)

연달아 오는 인터럽트를 ISR 여러 개로 나눌지 하나로 합칠지 비교할 때도 이 숫자로 셉니다. 각자 ISR로 두면 사이마다 6 cycle이 들고, 처음 진입 12 cycle과 마지막 복귀 10 cycle만 따로 듭니다. STM32F407처럼 flash에 wait state가 있는 칩에서는 다음 ISR의 첫 명령을 읽을 때 앞 절의 flash 대기가 더해질 수 있습니다.

Late arrival은 반대 방향의 최적화입니다. ARMv7-M ARM B1.5.11에 따르면 예외에 진입하는 도중에 더 높은 우선순위 인터럽트가 도착하면, 처음부터 다시 진입하지 않고 그 인터럽트가 진행 중이던 과정을 이어받습니다. 원래 예외는 나중에 도착한 예외에서 돌아온 뒤 처리됩니다. 아키텍처는 진입 도중 어느 시점까지 이것을 인식하는지는 정하지 않습니다. 그림에서 B는 A를 위한 push 도중에 도착해 그 push를 그대로 쓰고, A는 B가 끝난 뒤에 실행됩니다.

![Late arrival: main 코드 실행 중 A를 위한 push가 진행되는 동안 더 높은 우선순위 B가 도착하면 push를 그대로 쓰고 ISR B를 먼저 실행한 뒤 ISR A를 실행](/images/blog/perf-eng/diagrams/part3-05-late-arrival.svg)

두 동작이 레지스터 수준에서 어떻게 보이는지는 [Modern Recipes 2-04 Cortex-M4 예외 처리](/blog/embedded/modern-recipes/part2-04-cortex-m-exceptions)에 있습니다. 이 글에서는 지연 시간에 미치는 효과만 씁니다. 낮은 우선순위 인터럽트 A는 late arrival 때문에 B의 실행 시간만큼 늦어지고, 이것이 아래에서 세는 "먼저 도는 ISR" 항입니다.

## Lazy stacking — FPU가 있는 M4·M7

FPU 레지스터까지 스택에 넣으면 진입이 길어집니다. lazy stacking은 스택에 FP 레지스터 자리만 잡아 두고, ISR이 실제로 FP 명령을 쓸 때 저장합니다. ARMv7-M ARM B3.2.21에 따르면 `FPCCR.ASPEN`(bit 31, 리셋값 1)은 FP context의 자동 보존을, `FPCCR.LSPEN`(bit 30, 리셋값 1)은 lazy context save를 켭니다. 같은 절은 `LSPACT`가 lazy 보존이 미뤄진 상태인지를 나타낸다고 적습니다.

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

`measure_irq_entry()`는 `0x6a`에서 `CYCCNT`를 읽은 뒤 `0x6c`의 store로 NVIC의 pending 비트(ISPR)를 세웁니다. ISR 쪽에서는 `CYCCNT`를 읽는 `0x6`의 `ldr` 앞에, 코드 바로 뒤 flash에 둔 상수 묶음(literal pool)에서 주소를 가져오는 `ldr` 세 개가 먼저 실행됩니다. 이 상수 읽기도 flash 읽기라, RM0090 §3.5.2의 설명대로 데이터용 D-Code 버스로 읽히고 ART의 데이터 캐시에 없으면 값이 올 때까지 pipeline이 멈춥니다. 그래서 측정값은 표의 12 cycle보다 크게 나옵니다. `measure_empty()`로 읽기 두 번의 비용을 먼저 재서 뺍니다.

그래도 남은 값에는 진입 12 cycle 말고 `0x6c`의 store와 ISR 앞의 `ldr` 세 개가 들어 있습니다. 12와의 차이를 모두 flash 대기로 읽으면 안 됩니다. flash 몫만 보려면 두 번 잽니다. 연달아 여러 번 불러 ISR 코드가 캐시에 있을 때의 값과, 긴 코드를 돌린 직후 캐시에 없을 때의 값입니다. 뺀 값이 캐시 miss 때문에 늘어난 몫입니다. 다만 여기에는 첫 명령뿐 아니라 `ldr` 세 개가 읽는 상수가 데이터 캐시에 없어서 기다린 시간도 들어갈 수 있습니다. 그래서 진입에 더해진 flash 대기만은 이 값보다 작을 수 있습니다.

## 최악 지연 시간 세기

평균이 아니라 최악값을 알려면 처음 그림의 네 항을 모두 더합니다. 진입 12 cycle과 flash 대기는 앞에서 봤습니다. 나머지 두 항은 코드가 정하므로 직접 재야 합니다.

### 인터럽트를 막는 구간 — PRIMASK와 BASEPRI

`__disable_irq()`는 PRIMASK 레지스터를 세웁니다. PRIMASK가 서 있는 동안에는 우선순위를 설정할 수 있는 모든 인터럽트가 기다립니다.

```c
__disable_irq();      /* set PRIMASK */
/* critical section */
__enable_irq();
```

그래서 시스템의 최악 지연 시간에는 가장 긴 critical section의 길이가 그대로 더해집니다. 이 길이는 [1-05 실시간 성능 분석](/blog/embedded/performance-engineering/part1-05-realtime)의 응답 시간 분석(RTA, Response Time Analysis) 식에서 blocking 항 $B_i$에 들어갑니다.

문제는 가장 긴 구간이 어디인지 모른다는 것입니다. 소스를 읽어서 찾기보다 들어가고 나올 때 `CYCCNT`를 읽어 최댓값을 남깁니다. 앞의 `irq_entry_init()`처럼 counter를 먼저 켜 둡니다.

```c title="mask-time.c"
#include "stm32f407xx.h"

uint32_t mask_max;                       /* longest masked section, in cycles */
const char *mask_max_in;                 /* function that ended it */
static uint32_t mask_start;

uint32_t mask_enter(void)
{
    uint32_t old = __get_PRIMASK();
    __disable_irq();
    if (old == 0) mask_start = DWT->CYCCNT;      /* outermost section only */
    return old;
}

void mask_exit(uint32_t old, const char *func)
{
    if (old == 0) {
        uint32_t cycles = DWT->CYCCNT - mask_start;
        if (cycles > mask_max) {
            mask_max = cycles;
            mask_max_in = func;
        }
    }
    __set_PRIMASK(old);                          /* an inner exit keeps the mask */
}
```

`__disable_irq()`와 `__enable_irq()` 쌍을 이 함수로 바꿉니다.

```c
uint32_t old = mask_enter();
/* critical section */
mask_exit(old, __func__);
```

가장 바쁜 상황으로 한참 돌린 뒤 디버거로 `mask_max`와 `mask_max_in`을 읽습니다. 겹쳐 부르면 바깥 구간만 잽니다. 안쪽 구간이 끝나도 인터럽트는 계속 막혀 있기 때문입니다. 읽을 때 두 가지를 기억합니다.

- **바꾼 곳만 잡힙니다.** HAL과 라이브러리에서 `__disable_irq()`, `cpsid`, `BASEPRI`를 찾아 따로 확인합니다.
- **이번에 본 최댓값입니다.** 반복 횟수가 입력에 따라 달라지는 구간이라면 가장 긴 입력을 넣고 잽니다.

FreeRTOS의 critical section은 `vPortEnterCritical()`을 거칩니다. 링커의 `--wrap`으로 커널 소스를 고치지 않고 감쌀 수 있습니다.

```c title="crit-time.c"
#include "stm32f407xx.h"

uint32_t crit_max;                       /* longest FreeRTOS critical section */
static uint32_t crit_start, crit_nest;
void __real_vPortEnterCritical(void);
void __real_vPortExitCritical(void);

void __wrap_vPortEnterCritical(void)
{
    __real_vPortEnterCritical();
    if (crit_nest++ == 0) crit_start = DWT->CYCCNT;
}

void __wrap_vPortExitCritical(void)
{
    if (--crit_nest == 0) {
        uint32_t cycles = DWT->CYCCNT - crit_start;
        if (cycles > crit_max) crit_max = cycles;
    }
    __real_vPortExitCritical();
}
```

GCC로 링크할 때 `-Wl,--wrap=vPortEnterCritical,--wrap=vPortExitCritical`을 더합니다. 커널의 다른 파일에서 부른 것도 함께 잡힙니다. 다만 `FromISR` 함수 안의 짧은 구간과 tick·PendSV 처리 중의 구간은 이 함수를 거치지 않아 빠집니다. V11.2.0의 `ARM_CM4F` 포트에서 확인한 구조입니다. `crit_max`는 이 구간에 막히는 인터럽트를 셀 때만 마스킹 구간 항에 넣습니다. 막히지 않는 더 급한 ISR이 구간 도중에 끼어들었다면 그 시간도 잰 값에 들어 있으므로, 합은 실제보다 크게 나올 수 있습니다.

모든 인터럽트를 막을 필요가 없으면 BASEPRI로 일부만 막습니다.

```c
__set_BASEPRI(0x40);   /* 4-bit chip: block priority 4..15, let 0..3 through */
/* critical section, high-priority IRQs still run */
__set_BASEPRI(0);
```

ARMv7-M ARM B1.5.4에 따르면 BASEPRI는 0이면 효과가 없고, 0이 아닌 값은 AIRCR.PRIGROUP에 따라 우선순위 마스크로 작용해 그 값보다 높은 우선순위만 실행되게 합니다. 위 예에서 우선순위 0~3 인터럽트에게는 이 critical section이 마스킹 구간 항에 들어가지 않습니다.

FreeRTOS의 critical section이 이 방식입니다. *Mastering the FreeRTOS Real Time Kernel* 7.8절은 `configMAX_SYSCALL_INTERRUPT_PRIORITY`(새 이름 `configMAX_API_CALL_INTERRUPT_PRIORITY`)를 "interrupt-safe API를 부를 수 있는 가장 높은 인터럽트 우선순위"로 정의합니다. 같은 절 그림 7.14의 예에서 그보다 높은 우선순위의 인터럽트는 critical section에 막히지 않지만, FreeRTOS API를 전혀 쓸 수 없습니다. 지연 시간이 가장 중요한 인터럽트는 이 경계 위에 두고, 커널과는 큐 대신 공유 변수로만 주고받는 설계가 여기서 나옵니다.

### 먼저 도는 ISR — 더 높거나 같은 우선순위

IRQ가 들어왔을 때 더 높은 우선순위 ISR이 돌고 있거나 late arrival로 먼저 들어오면 그 ISR의 실행 시간만큼 기다립니다. **우선순위가 같은 ISR도 넣어야 합니다.** 이미 돌고 있는 같은 우선순위 ISR은 선점할 수 없어서 끝날 때까지 기다립니다. 자기 ISR이 앞 요청을 처리하는 동안 새 요청이 왔을 때도 마찬가지입니다.

무엇이 "더 높은"지는 NVIC 우선순위 grouping이 정합니다.

```c
NVIC_SetPriorityGrouping(3);
NVIC_SetPriority(EXTI0_IRQn, NVIC_EncodePriority(3, 1, 0));   /* group, preempt, sub */
```

`NVIC_SetPriorityGrouping(3)`의 뜻은 칩이 구현한 우선순위 bit 수(`__NVIC_PRIO_BITS`)에 따라 달라집니다. STM32F407처럼 `__NVIC_PRIO_BITS`가 4인 칩에서는 PriorityGroup 3이 preempt 4 bit(16단계), sub 0 bit입니다. 다른 칩에서 bit를 나누는 식은 CMSIS 5.9.0 `core_cm4.h`의 `NVIC_EncodePriority()`에 있습니다. Arm 문서와 [Modern Recipes 2-04](/blog/embedded/modern-recipes/part2-04-cortex-m-exceptions)는 preempt priority를 group priority, sub priority를 subpriority라고 부릅니다.

- **Preempt priority**가 더 높은(숫자가 작은) 인터럽트만 실행 중인 ISR을 선점합니다. 내 ISR보다 높은 것은 모두 이 항에 들어갑니다. 기다리는 동안 여러 번 올 수 있으면 횟수를 곱합니다.
- **Sub priority**는 preempt priority가 같은 인터럽트가 동시에 pending일 때 고르는 순서입니다. 선점하지는 못하지만, 먼저 뽑힌 ISR이 끝날 때까지 기다리게 합니다. sub priority까지 같으면 예외 번호가 작은 쪽이 먼저입니다(ARMv7-M ARM B1.5.4). 그래서 나보다 먼저 뽑히는 같은 우선순위 ISR은 기다리는 동안 다시 오면 또 먼저 돕니다. 이런 ISR은 모두 더하고, 여러 번 올 수 있으면 횟수도 곱합니다. 나보다 뒤에 뽑히는 ISR은 이미 돌고 있던 하나만 더합니다.

### 계산 예

168 MHz STM32F407에서 엔코더 인터럽트(EXTI9_5, IRQ 23)의 최악 지연 시간을 센다고 합시다. 우선순위는 1이고, UART 수신 DMA 인터럽트(DMA1_Stream5, IRQ 16)도 우선순위가 1입니다. 아래 입력값은 계산을 보여 주기 위한 *가정*이고, 실제 값은 각 항을 재서 넣습니다. ISR의 시간에는 그 ISR의 진입과 복귀까지 넣습니다.

| 항 | 가정 | cycle |
|---|---|---:|
| 가장 긴 마스킹 구간 | `__disable_irq()` 구간 하나 | 300 |
| 더 높은 우선순위 ISR | 우선순위 0인 ISR 하나, 한 번 | 200 |
| 같은 우선순위 ISR | UART 수신 DMA, 한 번 | 150 |
| 진입 | M4 TRM r0p1 3.9.2 | 12 |
| flash 대기 | 첫 명령 캐시 miss 한 번, 5 wait state가 그대로 더해진다고 가정 | 5 |
| 합 | | 667 |

667 cycle은 168 MHz에서 667 / 168 = 3.97 µs입니다. 진입 12 cycle(0.07 µs)은 이 합의 1.8%이고, 650 cycle이 코드가 만든 항입니다. 같은 우선순위 ISR을 빠뜨렸다면 517 cycle, 3.08 µs로 세어 0.89 µs를 놓칩니다.

이 합은 표의 ISR이 기다리는 동안 한 번씩만 오고, 엔코더의 앞 요청은 이미 처리가 끝났을 때의 상한입니다. 셋이 정말 이어질 수 있는지는 도착 순서에 달려 있습니다. 마스킹 구간에 UART와 엔코더가 함께 들어오면 풀리는 순간 번호가 작은 UART가 먼저 돌므로 셋을 모두 기다립니다. 엔코더의 번호가 더 작았다면 UART보다 먼저 뽑혀, UART가 이미 돌고 있을 때만 기다립니다.

### 마감에 맞추려면 어느 항을 지울까

이 엔코더의 ISR이 2 µs 안에 시작해야 한다고 합시다. ISR이 값을 읽을 때까지가 마감이라면 그때까지의 본문 시간도 더합니다. 진입 12 cycle을 줄여서는 닿을 수 없습니다. 고칠 수 있는 것은 둘입니다. 마스킹을 BASEPRI로 바꿔 엔코더를 통과시키거나, UART의 우선순위를 2로 낮춰 엔코더가 선점하게 합니다. 표의 17은 진입 12와 flash 대기 5입니다.

| 바꾼 것 | 남는 항 | cycle | 시간 |
|---|---|---:|---:|
| 그대로 | 300 + 200 + 150 + 17 | 667 | 3.97 µs |
| UART를 2로 | 300 + 200 + 17 | 517 | 3.08 µs |
| 마스킹을 `BASEPRI` `0x20`으로 | 200 + 150 + 17 | 367 | 2.18 µs |
| 둘 다 | 200 + 17 | 217 | 1.29 µs |

둘 다 해야 2 µs에 들어옵니다. 같은 우선순위 항을 빠뜨리고 세면 BASEPRI만으로 1.29 µs가 되어 충분하다고 잘못 판단합니다.

정말 이렇게 기다리는지 QEMU에서 같은 배치를 만들어 봤습니다. 인터럽트를 300 µs 막은 채 UART, 더 급한 ISR, 엔코더를 한꺼번에 요청합니다. 하나씩 요청하면 BASEPRI를 통과한 ISR이 먼저 끝나 버려, 엔코더가 기다린 시간을 잴 수 없습니다. 더 급한 ISR은 200 µs, UART ISR은 150 µs를 씁니다. cycle이 아니라 µs로 늘렸으므로 숫자의 크기가 아니라 무엇이 더해지는지를 봅니다.

```text
mask all, UART same priority  : 651 us
mask all, UART less urgent    : 500 us
BASEPRI,  UART same priority  : 350 us
BASEPRI,  UART less urgent    : 200 us
```

300 + 200 + 150, 300 + 200, 200 + 150, 200이 차례로 나왔습니다. 첫 줄에 붙은 1 µs는 ISR을 드나들고 시각을 읽는 명령의 몫입니다.

고치는 데는 값이 있습니다. BASEPRI로 통과시킨 엔코더 ISR은 그 critical section이 지키던 데이터를 만지면 안 되고, FreeRTOS라면 커널 함수도 부르지 못합니다. UART는 이제 엔코더 ISR을 기다리므로 UART의 마감도 다시 셉니다. ISR 여러 개의 우선순위를 마감에 맞춰 정하는 순서는 [Modern Recipes 4-05](/blog/embedded/modern-recipes/part4-05-interrupt-handling#우선순위-정하기)에 있습니다. 더 높은 우선순위 ISR이나 나보다 먼저 뽑히는 같은 우선순위 ISR이 기다리는 동안 다시 올 수 있다면 RTA 식처럼 횟수를 곱해 더합니다.

<details>
<summary>worst.c와 실행 명령</summary>

새 폴더에 [Modern Recipes 6-03](/blog/embedded/modern-recipes/part6-03-scheduler-internals#직접-돌려-보기)의 `board.ld`와 아래 두 파일을 두고 `sh run.sh`로 실행합니다. 6-03의 `run.sh`와 이름이 같으므로 폴더를 나눕니다. arm-none-eabi-gcc 16.2.0과 QEMU 11.2.0에서 얻은 결과입니다. RTOS와 C 라이브러리는 쓰지 않습니다.

```c title="worst.c"
/* worst.c: how long does the encoder interrupt wait in one forced worst case?
   IRQ 8 = UART ISR (150 us), IRQ 9 = urgent ISR (200 us), IRQ 10 = encoder.
   The main loop masks interrupts for 300 us and all three arrive meanwhile. */
#include <stdint.h>
#define REG(a)      (*(volatile uint32_t *)(a))
#define NOW()       (~REG(0x40001004))           /* TIMER1 counts down at 25 MHz */
#define US          25u
#define UART(o)     REG(0x40004000 + (o))
#define PRIO(n, p)  (((volatile uint8_t *)0xE000E400)[n] = (uint8_t)((p) << 5))
#define ISB()       __asm volatile("dsb\n isb" : : : "memory")

static volatile uint32_t arrived, waited;

static void hold(uint32_t us) { uint32_t t = NOW(); while (NOW() - t < us * US) { } }
static void encoder(void)  { waited = NOW() - arrived; }
static void urgent(void)   { hold(200); }
static void uart_rx(void)  { hold(150); }

static void put(const char *s) { while (*s) UART(0) = (uint8_t)*s++; }
static void num(uint32_t v) {
    char b[11], *p = b + 10;
    *p = 0;
    do *--p = (char)('0' + v % 10); while (v /= 10);
    put(p);
}
static void quit(void) {                         /* QEMU semihosting: SYS_EXIT */
    register uint32_t r0 __asm("r0") = 0x18, r1 __asm("r1") = 0x20026;
    __asm volatile("bkpt 0xab" : : "r"(r0), "r"(r1));
    for (;;) { }
}

/* basepri 0: mask with PRIMASK, else with this BASEPRI value */
static void run(const char *name, unsigned uart_prio, uint32_t basepri) {
    PRIO(8, uart_prio); PRIO(9, 1); PRIO(10, 2); ISB();
    if (basepri) __asm volatile("msr basepri, %0" : : "r"(basepri));
    else __asm volatile("cpsid i");
    arrived = NOW();
    REG(0xE000E200) = 7u << 8; ISB();            /* all three in one store */
    hold(300);
    __asm volatile("msr basepri, %0\n cpsie i\n isb" : : "r"(0));
    put(name); num(waited / US); put(" us\n");
}

int main(void) {
    UART(8) = 1;
    REG(0x40001008) = 0xFFFFFFFF; REG(0x40001000) = 1;
    REG(0xE000E100) = 7u << 8;                   /* enable IRQ 8, 9, 10 */
    run("mask all, UART same priority  : ", 2, 0);
    run("mask all, UART less urgent    : ", 3, 0);
    run("BASEPRI,  UART same priority  : ", 2, 3 << 5);
    run("BASEPRI,  UART less urgent    : ", 3, 3 << 5);
    quit();
}

extern uint32_t _stack[], _bss[], _ebss[];
void reset(void) { for (uint32_t *p = _bss; p < _ebss; p++) *p = 0; main(); }
static void fault(void) { put("fault\n"); quit(); }
__attribute__((section(".vectors"), used)) static void *const vectors[] = {
    _stack, reset, fault, fault, fault, fault, fault,
    [24] = uart_rx, [25] = urgent, [26] = encoder
};
```

```bash title="run.sh"
arm-none-eabi-gcc -mcpu=cortex-m3 -mthumb -O2 -Wall -ffreestanding -nostdlib \
  "$@" -T board.ld worst.c -lgcc -o worst.elf &&
qemu-system-arm -M mps2-an385 -display none -serial stdio -monitor none \
  -semihosting -icount shift=5 -kernel worst.elf
```

</details>

## ISR을 짧게 — 다른 인터럽트의 지연을 줄이는 쪽

내 ISR의 실행 시간은 우선순위가 낮거나 같은 다른 인터럽트에게는 "먼저 도는 ISR" 항입니다. 그래서 ISR에서는 꼭 필요한 일만 하고, 나머지는 태스크나 메인 루프로 미룹니다. 아래 두 예제의 `ring_buffer_put()`·`process_packet()`·`rx_queue`·`rx_drops`는 설명용 이름입니다.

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

FreeRTOS에서는 ISR에서 큐나 notification으로 태스크를 깨웁니다. *Mastering the FreeRTOS Real Time Kernel* 7.2.1은 ISR에서 쓰는 API는 이름이 `FromISR`로 끝나며, "Never call a FreeRTOS API function that does not have "FromISR" in its name from an ISR"이라고 적습니다. 아래 ISR은 받은 바이트를 큐에 넣고, 그 때문에 더 높은 우선순위 태스크가 깨어났으면 ISR이 끝나자마자 그 태스크로 전환합니다.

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

이때 쓰는 방법은 여러 이벤트를 모아 한 번에 처리하기(coalescing), 이벤트가 아주 잦을 때 폴링으로 전환하기, 데이터 이동이라면 [3-03](/blog/embedded/performance-engineering/part3-03-dma-performance)의 DMA로 인터럽트 자체를 줄이기입니다. 자세한 대처는 다음 편에서 다룹니다.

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

- **우선순위가 같으면 서로 영향이 없다고 봅니다.** 선점하지 않을 뿐 기다리게는 합니다. STM32에서 우선순위를 정하지 않은 인터럽트는 모두 0으로 같으므로, 가장 긴 ISR이 나머지 전부의 지연 시간에 들어갑니다.

## 정리

- 데이터시트의 12 cycle은 wait state 0, 다른 예외 없음 같은 가정 아래의 진입 시간입니다. STM32F407을 168 MHz로 돌리면 flash 대기가 더해질 수 있고, 얼마인지는 재야 압니다.
- 최악 지연 시간은 가장 긴 마스킹 구간, 먼저 도는 ISR, 진입, flash 대기의 합이고, 대부분은 코드가 만든 항입니다.
- 먼저 도는 ISR에는 더 높은 우선순위뿐 아니라 같은 우선순위도 셉니다.
- 가장 긴 마스킹 구간은 들어가고 나올 때 `CYCCNT`를 읽어 찾습니다. BASEPRI로 바꾸면 그보다 높은 우선순위 인터럽트에서는 이 항이 사라집니다.
- Tail-chaining은 wait state 없는 메모리에서 연속 인터럽트 사이를 최대 22 cycle에서 6 cycle로 줄이고, late arrival은 낮은 우선순위 인터럽트를 높은 쪽 ISR만큼 늦춥니다.

## 다음 편

[3-06 Interrupt Storm 처리](/blog/embedded/performance-engineering/part3-06-interrupt-storm)는 인터럽트의 고정 비용이 CPU를 다 먹는 상황을 coalescing·폴링 전환으로 다룹니다.

## 관련 항목

- [1-03: 성능 측정의 기본](/blog/embedded/performance-engineering/part1-03-measurement) — `CYCCNT`로 구간을 재는 방법과 측정 경계 비용
- [1-05: 실시간 성능 분석](/blog/embedded/performance-engineering/part1-05-realtime) — 응답 시간 식과 blocking 항
- [3-04: DMA vs CPU](/blog/embedded/performance-engineering/part3-04-dma-vs-cpu) — 앞 편, 인터럽트 대신 DMA로 옮길 때의 판단
- [Modern Recipes 2-04: Cortex-M4 예외 처리](/blog/embedded/modern-recipes/part2-04-cortex-m-exceptions) — vector table·tail-chaining·late arrival을 레지스터 수준에서
- [Practical RTOS Internals 1-05: 인터럽트와 RTOS](/blog/embedded/rtos/practical-internals/part1-05-interrupts-rtos) — ISR과 태스크의 역할 나누기, FromISR API

## 참고 자료

- [Joseph Yiu, A Beginner's Guide on Interrupt Latency - and Interrupt Latency of the Arm Cortex-M processors (2016)](https://developer.arm.com/community/arm-community-blogs/b/architectures-and-processors-blog/posts/beginner-guide-on-interrupt-latency-and-interrupt-latency-of-the-arm-cortex-m-processors)
- [Arm Cortex-M4 Processor Technical Reference Manual r0p1 (100166_0001_04_en)](https://developer.arm.com/documentation/100166/0001/) 3.9.2 Interrupt latency
- ARMv7-M Architecture Reference Manual (DDI 0403E) B1.5.4, B1.5.11, B1.5.12, B3.2.21
- STMicroelectronics RM0090 Rev 23: §3.5.2 ART accelerator, Table 11 flash wait states
- [CMSIS 5.9.0 `core_cm4.h`](https://github.com/ARM-software/CMSIS_5/blob/5.9.0/CMSIS/Core/Include/core_cm4.h) `NVIC_EncodePriority()`
- [FreeRTOS V11.2.0 `ARM_CM4F/port.c`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM4F/port.c#L475-L506) `vPortEnterCritical()`, `vPortExitCritical()`
- [*Mastering the FreeRTOS Real Time Kernel*](https://github.com/FreeRTOS/FreeRTOS-Kernel-Book) 7.2.1, 7.8
