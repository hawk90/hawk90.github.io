---
title: "DMA vs CPU Copy 성능 비교 — Break-even·Setup Overhead 측정법"
slug: "embedded/performance-engineering/part3-04-dma-vs-cpu"
date: 2026-04-25T09:03:00
description: "몇 바이트부터 복사를 DMA에 맡겨야 CPU가 이득인지, STM32F407용 드라이버의 명령을 세어 하한을 계산하고 보드에서 실제 손익분기점을 재는 코드를 만듭니다."
series: "Embedded Performance Engineering"
seriesOrder: 22
tags: [dma, memcpy, cpu, break-even]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **DMA는 복사를 빠르게 하는 장치라기보다 CPU를 복사에서 빼내는 장치입니다.** STM32F407에서는 빠르게 짠 CPU 루프가 DMA보다 먼저 끝날 수도 있습니다. 그래도 수백 바이트가 넘고 그동안 CPU가 할 일이 있다면 DMA가 이득입니다.

## 어떤 문제를 푸는가

1 ms마다 도는 제어 루프에서 센서 기록 1 KB를 전송 버퍼로 복사합니다. 루프가 빠듯해지자 누군가 "그 복사는 DMA로 돌리자"고 합니다. 그럴듯하지만 DMA도 공짜는 아닙니다. 주소와 개수를 레지스터에 쓰고, 끝나면 인터럽트를 처리해야 합니다. 옆자리에 복사를 부탁하는 일과 같습니다. 종이 한 장이라면 부탁하는 동안 직접 하는 편이 빠르고, 백 장이라면 부탁하고 다른 일을 하는 편이 낫습니다.

그렇다면 **몇 장부터 부탁해야 할까요?** 이 경계를 손익분기점(break-even)이라고 합니다. 이 글은 STM32F407(Cortex-M4, 168 MHz)의 메모리 간 복사로 이 크기를 구합니다. 먼저 컴파일된 명령을 세어 하한을 계산하고, 그다음 보드에서 진짜 값을 재는 코드를 만듭니다. 복사 크기의 KB는 1024 기준입니다.

보드에서 잰 값은 이 글에 없습니다. cycle은 모두 계산값이고, 코드는 컴파일까지 확인했습니다.

## CPU로 복사하면 몇 cycle인가

같은 복사도 어떻게 짜느냐에 따라 두세 배 차이 납니다. 가장 단순한 루프와, 레지스터 여덟 개를 한 번에 읽고 쓰는 `LDM`/`STM` 명령을 쓴 루프를 비교합니다.

```c title="copy.c"
#include <stddef.h>
#include <stdint.h>

void copy_words(uint32_t *dst, const uint32_t *src, size_t words)
{
    for (size_t i = 0; i < words; i++) dst[i] = src[i];
}

/* bytes must be a non-zero multiple of 32 */
void copy_ldm(void *dst, const void *src, size_t bytes)
{
    const uint8_t *end = (const uint8_t *)src + bytes;
    __asm__ volatile(
        "1: ldmia %1!, {r3-r6, r8-r10, r12} \n"
        "   stmia %0!, {r3-r6, r8-r10, r12} \n"
        "   cmp   %1, %2                    \n"
        "   bne   1b                        \n"
        : "+r"(dst), "+r"(src) : "r"(end)
        : "r3", "r4", "r5", "r6", "r8", "r9", "r10", "r12", "cc", "memory");
}
```

`arm-none-eabi-gcc` 16.2.0(`-mcpu=cortex-m4 -mthumb -O2 -ffreestanding`)은 첫 함수의 루프를 다음 네 명령으로 만들었습니다. 레지스터 여덟 개로 묶어 주지 않습니다. C에서 여덟 워드씩 풀어 써도 `ldr`와 `str`(일부는 `strd`)가 이어질 뿐 `LDM`/`STM`은 나오지 않았습니다. 둘째 함수를 어셈블리로 쓴 까닭입니다.

```asm
a:	ldr.w	r3, [r1, #4]!
e:	str.w	r3, [r0, #4]!
12:	cmp	r1, r2
14:	bne.n	a
```

Cortex-M4 TRM(Technical Reference Manual, DDI 0439C)의 표 3-1과 3.3.2절로 루프 한 바퀴를 셉니다. 뒤로 돌아가는 분기는 명령을 다시 채우는 데 1~3 cycle이 더 들어서 합계가 범위로 나옵니다.

| 루프 | 읽기 | 쓰기 | 비교 | 분기 | 한 바퀴 | 1 KB |
|---|---:|---:|---:|---:|---:|---:|
| `copy_words`, 4 B씩 | 2 | 1 | 1 | 2~4 | 6~8 | 1,536~2,048 |
| `copy_ldm`, 32 B씩 | 9 | 9 | 1 | 2~4 | 21~23 | 672~736 |

`LDM`은 레지스터 N개를 1 + N cycle에 읽습니다. 하나씩 읽는 것보다 값이 싸고, 비교와 분기도 여덟 배 드물어집니다. 그러니 **DMA를 붙이기 전에 복사 루프부터 봅니다.** 툴체인의 `memcpy()`가 어느 쪽에 가까운지는 디스어셈블해서 확인합니다.

## DMA에 맡기면 CPU는 몇 cycle을 쓰나

DMA2의 스트림 1로 메모리를 복사하는 드라이버입니다. CPU가 하는 일은 시작 함수와 완료 인터럽트 둘뿐입니다. 레지스터의 뜻은 [Modern Recipes 4-10](/blog/embedded/modern-recipes/part4-10-dma-basics#메모리에서-메모리로)에 있으므로, 여기서는 이 두 함수가 얼마나 짧은지를 봅니다.

```c title="dma_copy.c"
#include "stm32f4xx.h"

volatile uint32_t dma_copy_busy;

void dma_copy_init(void)
{
    RCC->AHB1ENR |= RCC_AHB1ENR_DMA2EN;
    (void)RCC->AHB1ENR;                      /* let the clock enable take effect */
    DMA2_Stream1->FCR = DMA_SxFCR_DMDIS | DMA_SxFCR_FTH;      /* FIFO, full */
    NVIC_EnableIRQ(DMA2_Stream1_IRQn);
}

/* words: multiple of 4, at most 65532; both buffers 16-byte aligned, not in CCM */
void dma_copy_start(uint32_t *dst, const uint32_t *src, uint32_t words)
{
    dma_copy_busy = 1;
    DMA2->LIFCR = DMA_LIFCR_CTCIF1 | DMA_LIFCR_CHTIF1 | DMA_LIFCR_CTEIF1
                | DMA_LIFCR_CDMEIF1 | DMA_LIFCR_CFEIF1;
    DMA2_Stream1->PAR  = (uint32_t)src;      /* PAR is the source here */
    DMA2_Stream1->M0AR = (uint32_t)dst;
    DMA2_Stream1->NDTR = words;
    __DSB();                                 /* src must be in memory first */
    DMA2_Stream1->CR = DMA_SxCR_DIR_1 | DMA_SxCR_PINC | DMA_SxCR_MINC
                     | DMA_SxCR_PSIZE_1 | DMA_SxCR_MSIZE_1    /* words */
                     | DMA_SxCR_PBURST_0 | DMA_SxCR_MBURST_0  /* 4-beat bursts */
                     | DMA_SxCR_TCIE | DMA_SxCR_TEIE | DMA_SxCR_EN;
}

void DMA2_Stream1_IRQHandler(void)
{
    uint32_t flags = DMA2->LISR & (DMA_LISR_TCIF1 | DMA_LISR_TEIF1);
    DMA2->LIFCR = flags;                     /* same bit positions in LIFCR */
    if (flags & DMA_LISR_TEIF1) dma_copy_busy = 2;            /* bus error */
    else if (flags & DMA_LISR_TCIF1) dma_copy_busy = 0;
    __DSB();                                 /* flag is cleared before the ISR returns */
}
```

ST의 HAL을 쓰면 `HAL_DMA_Start_IT()`와 `HAL_DMA_IRQHandler()`가 같은 일을 합니다. 두 함수는 상태 잠금, 오류별 검사, 콜백 호출까지 하므로 더 깁니다. 정상적으로 끝날 때 지나는 명령을 디스어셈블리에서 따라가며 같은 방법으로 셌습니다.

| CPU가 하는 일 | 직접 만든 드라이버 | [HAL v1.8.3](https://github.com/STMicroelectronics/stm32f4xx-hal-driver/blob/v1.8.3/Src/stm32f4xx_hal_dma.c) |
|---|---:|---:|
| 시작 함수 | 17~24 | 58~76 |
| 인터럽트 진입 | 12 | 12 |
| 인터럽트 함수 | 17~23 | 90~112 |
| 인터럽트 복귀 | 10 | 10 |
| 합계 | 56~69 | 170~210 |

진입 12와 복귀 10 cycle은 [TRM r0p1(100166_0001_04_en)](https://developer.arm.com/documentation/100166/0001/) 3.9.2절의 값입니다. HAL 쪽에는 콜백 함수의 본문과 `HAL_DMA_IRQHandler()`를 부르는 몇 cycle이 빠져 있습니다.

두 열 모두 **하한**입니다. TRM의 cycle은 메모리가 기다리게 하지 않는다고 가정합니다. 168 MHz의 STM32F407에서는 flash 읽기에 대기가 붙을 수 있고, 주변장치 레지스터 접근에도 버스를 건너는 시간이 듭니다. 이 때문에 실제 보드의 값은 더 큽니다.

## Break-even — 식으로 보기

이제 두 비용을 같다고 놓습니다. CPU가 직접 복사하는 시간이 DMA에 맡기는 비용과 같아지는 크기가 손익분기점입니다.

$$
N = T_{\text{맡기는 비용}} \times BW_{\text{CPU}}
$$

직접 만든 드라이버의 56~69 cycle에 단순 루프의 cycle당 0.5~0.67 B를 곱하면 28~46 B입니다. 네 조합을 모두 계산하면 다음과 같습니다.

| 맡기는 비용 | 단순 루프와 비교 | `LDM`/`STM` 루프와 비교 |
|---|---:|---:|
| 직접 만든 드라이버 | 28~46 B | 78~105 B |
| HAL | 85~140 B | 237~320 B |

**같은 칩인데 답이 열 배 넘게 벌어집니다.** 인터넷에서 본 "몇 바이트부터 DMA"라는 숫자를 그대로 쓸 수 없는 이유입니다. CPU 복사가 빠를수록, 드라이버가 두꺼울수록 경계는 커집니다.

우리의 1 KB는 네 칸 모두를 넘습니다. 계산값의 큰 쪽끼리 비교하면, HAL로 맡기는 데 210 cycle을 쓰고 단순 루프의 2,048 cycle이나 `LDM`/`STM` 루프의 736 cycle을 아낍니다. 맡기는 비용을 뺀 이득은 약 1,840 cycle과 530 cycle입니다. 맡기는 비용이 하한이므로 실제 이득은 이보다 작을 수 있습니다.

![1 KB 복사에서 워드 루프는 CPU를 2,048 cycle, LDM/STM 루프는 736 cycle 붙잡고, HAL로 DMA에 맡기면 시작과 완료 인터럽트에 210 cycle만 쓰지만 끝나는 시각은 워드 루프보다 빠르고 LDM/STM보다 늦은 비교. DMA의 읽기와 쓰기가 겹치지 않는다고 본 계산](/images/blog/perf-eng/diagrams/part3-04-cpu-time.svg)

빨간 칸은 CPU가 붙잡힌 시간입니다. 초록 칸은 돌려받은 시간이고, 각 줄의 **오른쪽 끝**은 복사가 끝나는 시각입니다. DMA는 워드 루프보다 먼저 끝납니다. `LDM`/`STM` 루프보다는 늦게 그려졌는데, 이 순서가 확실한지는 바로 아래에서 따집니다.

### 끝나기를 기다려야 한다면 복사 루프부터 고칩니다

ST의 [AN4031](https://www.st.com/resource/en/application_note/an4031-using-the-stm32f2-stm32f4-and-stm32f7-series-dma-controller-stmicroelectronics.pdf) Rev 3은 DMA의 접근 하나를 단계로 나눠 적습니다(표 4·5). 순서를 정하고 주소를 계산하고 버스를 얻는 데 3 cycle, 데이터 네 개짜리 버스트를 옮기는 데 4 cycle입니다. 표 4는 AHB 주변장치를, 표 5는 SRAM을 읽고 쓰는 값이고, 메모리 간 복사의 예는 문서에 없습니다. 여기서는 표 4의 값을 원본 SRAM에 빗대어 씁니다. 그러면 16 B를 읽고 쓰는 데 (3 + 4) × 2 = 14 cycle입니다. 같은 SRAM에 이어서 접근할 때는 버스를 얻는 1 cycle이 빠져 13 cycle까지 줄어듭니다(표 5의 주 2). 1 KB라면 832~896 cycle이고, 여기에 맡기는 비용을 더한 것이 끝나는 시각입니다.

| 1 KB 복사 | 끝날 때까지(cycle) |
|---|---:|
| 단순 루프 | 1,536~2,048 |
| DMA와 HAL | 1,002~1,106 |
| DMA와 직접 만든 드라이버 | 888~965 |
| `LDM`/`STM` 루프 | 672~736 |

지금 코드가 단순 루프라면 DMA로 바꾸기만 해도 먼저 끝납니다. 하지만 그 루프를 `LDM`/`STM`으로 고쳐도 절반 이하로 줄고, 이쪽은 인터럽트도 필요 없습니다.

DMA와 `LDM`/`STM` 가운데 어느 쪽이 먼저인지는 이 계산으로 정할 수 없습니다. DMA의 읽기와 쓰기가 겹치지 않는다고 보았는데, AN4031의 그림 16처럼 한쪽 포트가 옮기는 동안 다른 포트가 다음 접근을 준비할 수 있기 때문입니다. SRAM 하나에서 256워드를 읽고 256워드를 쓰려면 겹치더라도 512 cycle은 듭니다. 실제 값은 보드에서 재야 압니다.

**복사가 끝나기를 기다려야 다음 일을 할 수 있다면 DMA보다 복사 루프를 먼저 고칩니다.** 복사 자체를 없앨 수 있는지도 봅니다.

### 기다리는 방법이 이득을 정합니다

| 복사하는 동안 CPU는 | 돌려받는 것 |
|---|---|
| `while (dma_copy_busy) {}`로 기다림 | 없음. 끝날 때까지 CPU가 붙잡힘 |
| `__WFI()`로 잠듦 | 시간은 그대로이고 전력을 아낌 |
| 다음 계산을 이어서 함 | 복사 시간에서 맡기는 비용을 뺀 만큼 |
| RTOS에서 세마포어를 기다리고 다른 태스크가 실행됨 | 위와 같지만, 태스크 전환 두 번과 세마포어 처리가 더 듦 |

마지막 줄에서는 맡기는 비용에 전환 두 번을 더해 다시 계산합니다. 경계가 그만큼 커집니다.

돌려받은 시간이 온전히 내 것은 아닙니다. DMA가 SRAM을 쓰는 동안 CPU도 같은 SRAM을 읽으면 순서를 기다립니다([3-02](/blog/embedded/performance-engineering/part3-02-bus-contention)). 다음 측정은 이 손해까지 함께 잽니다.

## 보드에서 재기

맡기는 비용을 조각마다 따로 재면 인터럽트 진입이나 버스 대기를 빠뜨리기 쉽습니다. 대신 **같은 일을 두 번 시키고 차이를 봅니다.** 한 번은 그 일만 하고, 한 번은 DMA 복사를 걸어 놓고 합니다. 늘어난 시간이 DMA 때문에 CPU가 잃은 시간 전부입니다.

```c title="bench.c"
#include <stddef.h>
#include "stm32f4xx.h"

extern volatile uint32_t dma_copy_busy;
void dma_copy_start(uint32_t *dst, const uint32_t *src, uint32_t words);
void copy_words(uint32_t *dst, const uint32_t *src, size_t words);

static uint32_t src[1024] __attribute__((aligned(16)));
static uint32_t dst[1024] __attribute__((aligned(16)));

/* Stands for the code that runs while the DMA copies. Use your own code here. */
static __attribute__((noinline)) void work(const volatile uint32_t *p, uint32_t n)
{
    while (n--) (void)p[n & 255u];
}

struct cost { uint32_t cpu, dma; };          /* CPU cycles taken by one copy */

/* Call dma_copy_init() and enable DWT->CYCCNT first. bytes: 16 to 4096, x16. */
struct cost copy_cost(uint32_t bytes)
{
    static uint32_t data[256];
    uint32_t cpu = UINT32_MAX, alone = UINT32_MAX, shared = UINT32_MAX;
    uint32_t steps = bytes + 64;             /* long enough to outlast the DMA */

    for (int i = 0; i < 20; i++) {
        uint32_t t0 = DWT->CYCCNT;
        copy_words(dst, src, bytes / 4);
        uint32_t t1 = DWT->CYCCNT;
        work(data, steps);
        uint32_t t2 = DWT->CYCCNT;
        dma_copy_start(dst, src, bytes / 4);
        work(data, steps);
        uint32_t t3 = DWT->CYCCNT;
        if (dma_copy_busy) return (struct cost){ 0, 0 };   /* invalid run */
        if (t1 - t0 < cpu) cpu = t1 - t0;
        if (t2 - t1 < alone) alone = t2 - t1;
        if (t3 - t2 < shared) shared = t3 - t2;
    }
    return (struct cost){ cpu, shared - alone };
}
```

`alone`과 `shared`는 최솟값을 따로 구한 뒤 마지막에 뺍니다. 회차마다 빼면, `work()`만 돌 때 다른 인터럽트가 끼어든 회차가 가장 작은 차이로 뽑혀 DMA가 실제보다 싸 보입니다.

16 B부터 4096 B까지 크기를 두 배씩 늘리며 부릅니다. `cpu`가 `dma`보다 커지는 첫 크기가 손익분기점입니다. `CYCCNT`를 켜는 법은 [3-05](/blog/embedded/performance-engineering/part3-05-interrupt-latency)의 초기화 코드와 같습니다. 이 코드는 보드에서 실행하지 않았습니다.

결과는 이렇게 읽습니다.

- **둘 다 0**이면 DMA가 `work()`보다 늦게 끝났거나 버스 오류가 났습니다. `steps`를 늘려도 그대로면 버퍼가 CCM(Core Coupled Memory, `0x10000000`부터 64 KB)에 있는지 봅니다. STM32F407에서 이 RAM은 CPU만 접근할 수 있습니다.
- **`dma`가 크기와 상관없이 일정**하면 맡기는 비용만 든 것입니다. 이 값을 앞의 표와 비교합니다.
- **`dma`가 크기와 함께 늘어나면** 버스에서 부딪치고 있습니다. `work()`의 데이터를 다른 SRAM이나 CCM으로 옮겨 다시 잽니다.

`work()`는 자리를 채운 함수입니다. 복사하는 동안 실제로 돌릴 코드로 바꿔야 내 프로그램의 답이 나옵니다. `copy_words()`도 지금 쓰는 복사 함수로 바꿉니다.

## 주변장치 전송은 셈이 다릅니다

UART나 ADC에서는 CPU의 대안이 복사 루프가 아니라 **바이트마다 오는 인터럽트**입니다. 115200 baud(8N1)라면 1초에 11,520 B가 옵니다. 진입과 복귀 22 cycle에 인터럽트 함수를 20 cycle로 잡으면 초당 약 48만 cycle이고, 168 MHz의 0.3%입니다.

부담은 작습니다. 그래도 DMA를 쓰는 이유는 마감 때문입니다. 바이트는 86.8 µs마다 오고, 그 안에 읽지 않으면 다음 바이트에 밀려 사라집니다. DMA로 받으면 이 마감이 버퍼 절반이 차는 시간으로 늘어납니다. 버퍼가 256 B라면 11 ms입니다. 받는 코드는 [Modern Recipes 4-10](/blog/embedded/modern-recipes/part4-10-dma-basics)에 있습니다.

데이터가 많으면 CPU로는 아예 따라가지 못합니다. 1920×1080, 픽셀당 2 B, 30 fps 영상은 1초에 124.4 MB(10⁶ byte 기준)입니다. 168 MHz에서 단순 루프로 이만큼 복사하면 계산으로 1.1~1.5초가 걸려 1초 안에 끝나지 않습니다. `LDM`/`STM` 루프로도 약 0.5초, 곧 CPU의 절반을 씁니다. 카메라 데이터의 전송 경로를 정하는 순서는 [6-04](/blog/embedded/performance-engineering/part6-04-case-dma-tuning)에서 봅니다.

## 캐시가 있는 칩과 빠른 CPU

Cortex-M7처럼 데이터 캐시가 있으면 맡기는 비용에 캐시 정리가 더해집니다. 이 시간은 버퍼 크기를 따라 늘어나므로 식의 고정 비용으로 넣을 수 없습니다. `bench.c`를 이런 칩으로 옮긴다면 다음을 함께 넣고 잽니다.

1. `src`와 `dst`를 `aligned(32)`로 바꾸고, 크기도 32 B의 배수로만 잽니다.
2. `dma_copy_start()` 앞에서 `src`는 `SCB_CleanDCache_by_Addr()`로 메모리에 내려쓰고, `dst`는 `SCB_CleanInvalidateDCache_by_Addr()`로 비웁니다.
3. 전송이 끝난 뒤 `dst`에 `SCB_InvalidateDCache_by_Addr()`를 한 번 더 부릅니다.

> ⚠️ 시작하기 전에 `dst`를 비우지 않으면 복사한 데이터가 망가질 수 있습니다.

바로 앞에서 `copy_words()`가 `dst`에 쓴 값이 캐시에 남아 있기 때문입니다. DMA가 메모리에 새 값을 쓴 뒤 캐시가 그 라인을 내보내면 옛 값이 새 값을 덮습니다. 받는 쪽을 두 번 비우는 순서는 [2-07](/blog/embedded/performance-engineering/part2-07-cache-line)에 있습니다.

대신 얻는 것도 있습니다. CPU로 큰 버퍼를 복사하면 그 데이터가 캐시에 들어오면서 쓰던 데이터를 밀어냅니다. DMA 복사에는 이 손해가 없습니다.

CPU가 아주 빠르면 경계가 훨씬 커집니다. M2 Pro의 `memcpy()`를 같은 버퍼로 되풀이해 쟀습니다(`clang -O2`, 7묶음의 중앙값). 속도의 GB/s는 10⁹ byte 기준입니다.

| 크기 | 한 번에 걸린 시간 | 복사 속도 |
|---:|---:|---:|
| 64 B | 3.0 ns | 21.1 GB/s |
| 1 KB | 12.8 ns | 80.2 GB/s |
| 64 KB | 1,034 ns | 63.4 GB/s |
| 1 MB | 16.6 µs | 63.3 GB/s |
| 64 MB | 1.32 ms | 50.9 GB/s |

이런 CPU에서 드라이버 호출과 인터럽트에 모두 5 µs가 든다고 가정하면 5 µs × 63 GB/s = 315,000 B, 약 308 KB가 경계입니다. MCU의 수백 바이트와 천 배 차이입니다. 식은 같고 두 입력만 바뀌었습니다.

## 자주 하는 실수

> ⚠️ 작은 조각마다 DMA를 새로 시작합니다.

16 B 조각 100개를 따로 맡기면 맡기는 비용도 100번 듭니다. 연결 목록을 지원하는 컨트롤러라면 한 번에 묶고([3-03](/blog/embedded/performance-engineering/part3-03-dma-performance)), STM32F407의 DMA처럼 지원하지 않으면 CPU로 복사합니다.

> ⚠️ 복사가 끝나기 전에 원본을 고칩니다.

`dma_copy_start()`는 복사를 마치고 돌아오는 함수가 아닙니다. `memcpy()`를 이 함수로 바꾸기만 하면 뒤따르는 코드가 아직 복사되지 않은 원본을 덮어쓸 수 있습니다. `dma_copy_busy`가 0이 될 때까지 원본도 목적지도 건드리지 않습니다.

## 정리

복사를 DMA로 옮기기 전에 다음 순서로 정합니다.

1. 복사가 끝나야 다음 일을 할 수 있다면 복사 루프를 먼저 고칩니다. 그래도 느리면 DMA와 보드에서 비교합니다.
2. 그동안 할 일이 있다면 맡기는 비용에 CPU 복사 속도를 곱해 경계를 어림합니다. STM32F407에서는 하한이 수십에서 수백 바이트였습니다.
3. 경계의 몇 배 안쪽이면 `bench.c`로 재고 정합니다. 그보다 훨씬 크면 바로 맡겨도 됩니다.

다음 [3-05: Interrupt Latency 분석](/blog/embedded/performance-engineering/part3-05-interrupt-latency)에서는 여기서 12 cycle로 둔 인터럽트 진입이 실제로는 얼마나 늘어날 수 있는지 셉니다.

## 관련 항목

- [3-03: DMA 전송 설계](/blog/embedded/performance-engineering/part3-03-dma-performance) — 맡긴 전송이 빠짐없이 끝났는지 확인하는 방법
- [Modern Recipes 4-10: DMA 기초](/blog/embedded/modern-recipes/part4-10-dma-basics) — 스트림을 고르고 버퍼의 주인을 정하는 방법

## 참고 자료

- Cortex-M4 TRM r0p1, DDI 0439C — 표 3-1, 3.3.2절(명령 cycle)
- Cortex-M4 TRM r0p1, [100166_0001_04_en](https://developer.arm.com/documentation/100166/0001/) — 3.9.2절(인터럽트 진입과 복귀)
- ST [AN4031](https://www.st.com/resource/en/application_note/an4031-using-the-stm32f2-stm32f4-and-stm32f7-series-dma-controller-stmicroelectronics.pdf) Rev 3 — 표 4·5(DMA 접근 시간)
- STM32F407 RM0090 Rev 23 — 2.1절(버스와 CCM), 10.3.6절(메모리 간 전송), 10.3.11절(버스트)
- [stm32f4xx-hal-driver v1.8.3](https://github.com/STMicroelectronics/stm32f4xx-hal-driver/blob/v1.8.3/Src/stm32f4xx_hal_dma.c)
