---
title: "ARM Memory Barrier 실전 — DMB·DSB·ISB·DMA·MMIO"
slug: "embedded/modern-recipes/part2-10-memory-barrier"
date: 2026-04-11T09:22:00
description: "DMA 시작 비트가 데이터보다 먼저 써지는 코드를 어셈블리로 확인하고, DMB·DSB·ISB를 언제 어디에 넣을지 고릅니다. 잠들기, CONTROL·FPU·VTOR 설정, 새 코드 실행까지 다룹니다."
series: "Modern Embedded Recipes"
seriesOrder: 22
tags: [recipes, memory-barrier, dmb, dsb, isb, dma]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **"다른 장치가 볼 메모리 순서는 DMB로, 다음 명령 전에 끝나야 할 쓰기는 DSB로, 다음 명령부터 적용할 설정은 ISB로 지킵니다."**

## 어떤 상황에서 쓰나

디버그 빌드에서는 잘 되던 DMA(Direct Memory Access) 전송이 릴리스 빌드에서 이전 데이터를 내보냅니다. 소스를 보면 메모리를 채운 다음 시작 비트를 켭니다. 시작 레지스터에는 `volatile`도 붙어 있습니다. 그런데 DMA가 읽은 메모리에는 아직 새 값이 없습니다.

CPU 혼자 쓰는 변수라면 이런 일을 알아챌 수 없습니다. 컴파일러와 CPU는 자기 프로그램의 계산 결과만 같으면 메모리 접근 순서를 바꿔도 되기 때문입니다. DMA나 다른 코어처럼 같은 메모리를 옆에서 보는 장치가 생기면 그 순서가 결과가 됩니다. 메모리 장벽(memory barrier)은 이 경계에서 순서를 고정하는 명령입니다.

이 글은 위 DMA 문제를 어셈블리에서 찾아 고칩니다. 그다음 잠들기, 권한 변경, FPU 켜기, 새 코드 실행처럼 순서가 문제되는 자리마다 어떤 장벽을 쓰는지 정합니다. 대상은 Cortex-M이고, 여러 코어를 쓰는 Cortex-A의 자세한 비교는 [성능 엔지니어링 4-08](/blog/embedded/performance-engineering/part4-08-memory-ordering)에 있습니다.

## 핵심 개념

### 1) 컴파일러가 순서를 바꿉니다

DMA가 읽을 작업 목록을 만들고 시작하는 코드입니다. 목록은 0에서 끝납니다. 첫 작업을 넣고 시작한 뒤, 이어서 할 작업을 하나 더 붙입니다. DMA 컨트롤러는 설명을 위해 정한 가상의 것이라 레지스터 주소에 의미는 없습니다.

```c
// list.c
#include <stdint.h>

#define DMA_CTRL (*(volatile uint32_t *)0x40026010u)

#ifndef BARRIERS
#define BARRIERS 0
#endif
#if BARRIERS
#define dmb() __asm__ volatile("dmb sy" ::: "memory")   /* same as CMSIS __DMB() */
#else
#define dmb() ((void)0)
#endif

struct channel {
    uint32_t stats[16];               /* used by the CPU only */
    uint32_t job[2];                  /* read by the DMA, 0 ends the list */
};
struct channel ch;

void dma_start(uint32_t first, uint32_t second)
{
    ch.job[0] = first;
    ch.job[1] = 0;                    /* the list ends here for now */
    dmb();                            /* A */
    DMA_CTRL = 1;                     /* start: the DMA reads job[0] */
#if BARRIERS == 2
    dmb();                            /* B */
#endif
    ch.job[1] = second;               /* append one more job */
    dmb();                            /* A */
    DMA_CTRL = 2;                     /* tell the DMA to read job[1] */
}
```

장벽 없이 Cortex-M4용으로 컴파일해 쓰기 명령의 순서를 봅니다.

```bash
arm-none-eabi-gcc -ffreestanding -O2 -mthumb -mcpu=cortex-m4 -c list.c -o list.o
arm-none-eabi-objdump -d --no-show-raw-insn list.o
```

```text
00000000 <dma_start>:
   0:	ldr	r3, [pc, #24]	@ (1c <dma_start+0x1c>)
   2:	ldr	r2, [pc, #28]	@ (20 <dma_start+0x20>)
   4:	mov.w	ip, #1
   8:	str.w	ip, [r3, #16]
   c:	mov.w	ip, #2
  10:	strd	r0, r1, [r2, #64]	@ 0x40
  14:	str.w	ip, [r3, #16]
  18:	bx	lr
  1a:	nop
  1c:	.word	0x40026000
  20:	.word	0x00000000
```

`8:`의 `str.w`가 시작 비트이고, `10:`의 `strd`가 `job[0]`과 `job[1]`을 한꺼번에 쓰는 명령입니다. **DMA를 시작한 뒤에 첫 작업을 씁니다.** 목록의 끝을 표시하는 `ch.job[1] = 0`은 사라졌습니다. CPU만 보면 마지막 값이 같으니 컴파일러에게는 올바른 최적화입니다. arm-none-eabi-gcc 16.2.0과 14.2.1에서 모두 이렇게 나옵니다. `-O1`과 `-Os`에서는 시작 비트가 `job[0]` 뒤에 있어 증상이 드러나지 않습니다. 옵션 하나를 바꿨을 때 나타나는 버그처럼 보이지만, 순서를 적지 않은 소스는 처음부터 틀렸습니다.

`volatile`은 이 문제를 막지 못합니다. GCC 매뉴얼은 [volatile 접근과 그렇지 않은 접근 사이에는 순서가 없으며](https://gcc.gnu.org/onlinedocs/gcc-14.2.0/gcc/Volatiles.html), `volatile` 객체를 메모리 장벽으로 쓸 수 없다고 설명합니다. `DMA_CTRL`에 쓰는 두 번의 순서는 지켜지지만, 일반 변수인 `ch.job`은 그 사이를 넘어 다닙니다.

### 2) CPU도 순서를 바꿀 수 있습니다

명령이 맞는 순서로 나와도, 다른 장치에 보이는 순서는 다를 수 있습니다. CPU는 쓰기를 작은 버퍼에 넣어 두고 다음 명령으로 넘어갑니다. 버퍼에서 메모리로 나가는 시점은 접근하는 곳마다 다릅니다.

Armv7-M은 주소 영역의 종류로 이 규칙을 정합니다. SRAM과 flash는 Normal, 주변장치는 Device 메모리입니다. 접근 두 개가 이 순서로 있을 때 다른 장치에도 같은 순서로 보인다는 보장은 다음과 같습니다(ARMv7-M Architecture Reference Manual, DDI 0403E.e, Figure A3-8).

| 앞의 접근 → 뒤의 접근 | 순서 보장 | 예 |
|---|---|---|
| Normal → Normal | 없음 | 데이터를 쓰고 SRAM의 플래그를 씀 |
| Normal → Device | 없음 | 버퍼를 채우고 DMA를 시작함 |
| Device → Normal | 없음 | 완료 비트를 읽고 버퍼를 읽음 |
| Device → Device, 공유 속성이 같음 | 있음 | 한 주변장치의 레지스터를 차례로 설정함 |

공유 속성은 그 영역을 여러 버스 마스터가 함께 보는지를 나타내는 메모리 설정입니다. 한 주변장치의 레지스터끼리는 같은 설정이므로 장벽이 필요 없습니다. 앞에서 읽은 값으로 뒤 접근의 주소를 계산할 때도 예외입니다. 이런 주소 의존성이 있는 두 접근은 표와 관계없이 순서가 지켜집니다. 읽은 값을 `if`로 검사하기만 한 경우는 여기에 들지 않습니다.

DMA 전송은 둘째와 셋째 줄에 걸립니다. 시작 전과 완료 후 양쪽에 장벽이 필요한 이유입니다.

코어마다 실제로 바꾸는 정도는 다릅니다. Arm은 [Application Note 321](https://documentation-service.arm.com/static/5efefb97dbdee951c1cd5aaf)(2012, 이하 AN321)에서 당시의 Cortex-M 코어는 데이터 전송 순서를 바꾸지 않는다고 설명합니다. 그래서 M0, M0+, M3, M4에서는 DMA 시작 전의 `DMB`를 빼도 코어 때문에 틀리지는 않습니다(4.18절). 이 말은 코어까지만 해당합니다. 칩 제조사가 코어 밖에 쓰기 버퍼나 캐시를 붙였다면 그 동작은 칩의 레퍼런스 매뉴얼에서 확인합니다.

이 설명을 그 뒤에 나온 Cortex-M7로 넓히면 안 됩니다. M7의 저장 버퍼(store buffer)는 Normal 메모리 쓰기를 합치고, 주소 의존성이 없으면 순서를 바꿔 내보낼 수 있습니다(Cortex-M7 TRM, DDI 0489F 5.5.7). 주변장치 전용 버스인 AHBP(AHB-Lite Peripheral)로 가는 쓰기는 이 버퍼를 거치지 않습니다(5.9.2). 버퍼에 남은 데이터보다 시작 비트가 먼저 나갈 길이 있다는 뜻입니다. `DMB`와 `DSB`는 이 버퍼를 비웁니다.

### 3) DMB, DSB, ISB는 기다리게 하는 대상이 다릅니다

세 명령을 "강도"로 외우면 ISB가 필요한 자리에 DSB를 쓰게 됩니다. 무엇이 무엇을 기다리는지로 나누면 고르기 쉽습니다.

![DMB는 뒤의 메모리 쓰기만 앞의 쓰기를 기다리게 하고 덧셈은 먼저 실행돼도 된다. DSB는 WFI와 덧셈을 포함한 뒤의 모든 명령이 쓰기 완료를 기다린다. ISB는 미리 가져온 명령을 버리고 바뀐 설정으로 다시 가져온다.](/images/blog/modern-recipes/diagrams/part2-10-what-each-waits.svg)

그림에서 빨간 점선 오른쪽에 있는 것만 장벽을 기다립니다. DMB에서는 덧셈이 점선 왼쪽에 있습니다.

| 장벽 | 풀 이름 | 보장하는 것 | 보장하지 않는 것 |
|---|---|---|---|
| DMB | Data Memory Barrier | 앞의 메모리 접근이 뒤의 메모리 접근보다 먼저 보임 | 메모리에 접근하지 않는 명령의 순서 |
| DSB | Data Synchronization Barrier | 앞의 접근이 끝난 뒤에야 다음 명령을 실행함 | 이미 가져온 명령을 다시 가져오는 것 |
| ISB | Instruction Synchronization Barrier | 뒤의 명령을 바뀐 설정으로 다시 가져옴 | 앞의 메모리 쓰기가 끝나는 것 |

DSB는 DMB가 하는 일을 모두 합니다. 그래서 DMB 자리에 DSB를 써도 결과는 맞고, 불필요하게 더 기다릴 수 있을 뿐입니다. [2-06](/blog/embedded/modern-recipes/part2-06-arm-cache)과 [4-10](/blog/embedded/modern-recipes/part4-10-dma-basics)의 코드가 DMA를 시작하기 전에 `__DSB()`를 두는 것도 맞습니다. 이 글은 순서만 필요한 자리임을 드러내려고 `__DMB()`를 씁니다. 반대로 DSB 자리에 DMB를 쓰면 틀립니다.

여기서 "끝난다"는 것은 코어가 보는 버스 접근의 완료입니다. 코어 밖에 버퍼가 더 있거나 주변장치가 값을 받아 동작하는 데 시간이 걸리면, 그 뒤의 일은 장벽이 알지 못합니다.

## 코드

### 1. DMA 시작과 완료

처음 코드에 돌아가 시작하기 *전*에 `dmb()`를 넣습니다. `list.c`에서 `BARRIERS=1`이 그 상태입니다. 이번에는 Cortex-M3로 컴파일합니다.

```bash
arm-none-eabi-gcc -ffreestanding -O2 -mthumb -mcpu=cortex-m3 -DBARRIERS=1 -c list.c -o list.o
arm-none-eabi-objdump -d --no-show-raw-insn list.o
```

```text
   4:	strd	r0, r2, [r3, #64]	@ 0x40
   8:	dmb	sy
   c:	movs	r0, #1
   e:	ldr	r2, [pc, #20]	@ (24 <dma_start+0x24>)
  10:	str	r1, [r3, #68]	@ 0x44
  12:	str	r0, [r2, #16]
  14:	dmb	sy
```

위는 쓰기가 있는 부분만 옮긴 것입니다. `job[0]`과 끝 표시 0은 이제 시작 전에 써집니다. 그런데 `10:`에서 `job[1] = second`가 `12:`의 시작 비트보다 앞에 있습니다. DMA는 시작하자마자 작업 두 개를 볼 수 있고, 그 뒤에 "하나 더 있다"는 신호를 또 받습니다. 장벽은 자기 앞뒤만 나눕니다. **시작 뒤에 다시 쓰는 메모리가 있으면 시작 다음에도 장벽이 필요합니다.**

`BARRIERS=2`는 그 자리(`B`)에도 `dmb()`를 넣습니다. GCC 16.2.0, 14.2.1, Apple Clang 21.0.0으로 Cortex-M0+, M3, M4, M7, M33을 `-O1`, `-O2`, `-O3`, `-Os`로 컴파일한 60가지에서 장벽을 넘어간 쓰기는 없었습니다. 장벽과 장벽 *사이*의 순서는 여전히 컴파일러가 정합니다. Clang은 M0+에서 `job[1] = 0`을 `job[0]`보다 먼저 썼습니다. 둘 다 시작 전에 끝나므로 이 코드에서는 문제가 없습니다. 둘의 순서까지 중요하다면 그 사이에도 장벽을 둡니다.

실제 드라이버에서는 시작한 뒤 완료를 기다렸다가 버퍼를 다시 씁니다. 필요한 자리는 다음 세 곳입니다.

```c
fill_buffer(tx_buf, len);
SCB_CleanDCache_by_Addr(tx_buf, len);   /* only on cores with a data cache */
__DMB();                                /* buffer before start */
dma_start_tx(tx_buf, len);

while (!dma_done()) { }                 /* volatile status register */
__DMB();                                /* status before buffer */
fill_buffer(tx_buf, len);               /* reuse the buffer */
```

받는 쪽에서는 완료를 확인한 뒤의 `__DMB()`가 버퍼 읽기를 막아 줍니다. Cortex-M7처럼 데이터 캐시가 있으면 장벽만으로는 부족합니다. 장벽은 캐시에 있는 값을 메모리로 옮기지 않습니다. 보낼 때의 clean과 받을 때의 invalidate는 [2-06의 DMA 방향별 순서](/blog/embedded/modern-recipes/part2-06-arm-cache#dma-방향별-순서)를 따릅니다. CMSIS의 `SCB_CleanDCache_by_Addr()`는 끝에서 `__DSB()`와 `__ISB()`를 실행하므로, 그 바로 뒤의 `__DMB()`는 캐시를 끈 빌드에서도 순서를 지키려는 것입니다.

### 2. 인터럽트나 다른 코어에 값 넘기기

데이터를 쓰고 "준비됨" 플래그를 켜는 코드도 같은 구조입니다. DMA 대신 다른 코드가 메모리를 볼 뿐입니다. 이 경우에는 장벽을 손으로 놓지 않고 C11 atomic에 순서를 적습니다. 먼저 코어가 둘일 때입니다.

```c
#include <stdatomic.h>
#include <stdbool.h>
#include <stdint.h>

static uint32_t sample;
static _Atomic uint32_t sample_ready;

bool publish(uint32_t v)                /* core 0 */
{
    if (atomic_load_explicit(&sample_ready, memory_order_acquire) != 0u) return false;
    sample = v;                         /* the reader is done with the old one */
    atomic_store_explicit(&sample_ready, 1u, memory_order_release);
    return true;
}

bool take(uint32_t *out)                /* core 1 */
{
    if (atomic_load_explicit(&sample_ready, memory_order_acquire) == 0u) return false;
    *out = sample;
    atomic_store_explicit(&sample_ready, 0u, memory_order_release);
    return true;
}
```

`release`는 앞의 쓰기가 이 저장보다 뒤로 밀리지 않게 하고, `acquire`는 뒤의 읽기가 이 읽기보다 앞서지 않게 합니다. GCC는 Cortex-M4에서 release 저장을 `dmb ish`와 `str`로, acquire 읽기를 `ldr`과 `dmb ish`로 만듭니다. AArch64에서는 `stlr`과 `ldar` 한 명령씩이 됩니다. 소스는 그대로이고 장벽은 컴파일러가 고릅니다.

`publish()`가 플래그를 확인할 때도 `acquire`를 씁니다. 상대가 이전 값을 다 읽었다는 사실을 확인한 뒤에 새 값을 써야 하기 때문입니다. 아직 읽지 않았으면 `false`를 돌려주므로 부르는 쪽이 버릴지 기다릴지 정합니다. 여러 개를 쌓아 두려면 [링 버퍼](/blog/embedded/modern-recipes/part9-01-lock-free-ring)를 씁니다.

Cortex-M0+에서는 컴파일러를 확인합니다. GCC 16.2.0은 M4와 같은 `dmb ish`를 넣지만, Apple Clang 21.0.0은 `__atomic_load_4`와 `__atomic_store_4`라는 라이브러리 함수를 부르고 경고를 냅니다. 이 함수가 없으면 링크가 실패합니다. M0+ 두 개가 든 칩에서 쓸 방법은 [성능 엔지니어링 4-08](/blog/embedded/performance-engineering/part4-08-memory-ordering#dual-core-cortex-m)에 있습니다.

**한 코어 안의 ISR과 메인 루프라면 장벽 명령은 필요 없습니다.** ISR은 같은 코어에서 실행되므로 앞에서 쓴 값을 그대로 봅니다. AN321 4.1절도 일반 메모리 접근 사이에는 장벽이 필요 없다고 설명합니다. 막아야 할 것은 컴파일러의 재배치뿐입니다. 위 코드를 그대로 써도 맞고, `dmb`까지 아끼려면 컴파일러만 막는 `atomic_signal_fence()`를 씁니다.

```c
void adc_isr_publish(uint32_t v)        /* ISR, same core as the main loop */
{
    sample = v;
    atomic_signal_fence(memory_order_release);     /* compiler only, no dmb */
    atomic_store_explicit(&sample_ready, 1u, memory_order_relaxed);
}
```

읽는 쪽은 플래그를 `relaxed`로 읽은 다음 `atomic_signal_fence(memory_order_acquire)`를 둡니다. 이 ISR은 메인 루프가 다음 신호 전에 값을 가져간다는 조건에서만 맞습니다. 이 변수를 나중에 DMA나 다른 코어와 나누게 되면 위의 release/acquire로 되돌립니다.

장벽은 순서만 정하며, 여러 곳에서 같은 변수를 읽고 고쳐 쓰는 일을 하나로 묶어 주지도 않습니다.

코어를 깨우는 이벤트로 알릴 때는 DSB가 필요합니다. `SEV`는 다른 코어에 이벤트를 보내는 명령이고 메모리 접근이 아니므로 DMB의 대상이 아닙니다.

```c
core1_entry = (uint32_t)core1_main;     /* shared, volatile */
__DSB();                                /* SEV is not a memory access */
__SEV();
```

AN321 4.18절은 Cortex-M3와 M4의 구현에서도 이 DSB가 필요하다고 밝힙니다. 깨어난 코어는 값을 확인한 뒤 `__DMB()`를 두고 나머지 공유 데이터를 읽습니다.

```c
while (core1_entry == 0u) { __WFE(); }  /* core 1, volatile */
__DMB();                                /* entry before other shared data */
((void (*)(void))core1_entry)();
```

`WFE`는 이벤트가 올 때까지 기다리는 명령입니다. 다른 이유로도 깨어날 수 있으므로 `while`로 값을 다시 확인합니다.

### 3. 잠들기 전

`WFI`는 인터럽트가 올 때까지 코어를 멈추는 명령입니다. 이것도 메모리 접근이 아니어서, 잠들기 전에 쓰기를 끝내려면 DSB를 씁니다.

```c
__disable_irq();
while (!work_ready) {                   /* volatile, set by an ISR */
    __DSB();                            /* finish the writes before sleep */
    __WFI();                            /* a pending IRQ still wakes the core */
    __enable_irq();
    __ISB();                            /* let the pending handler run here */
    __disable_irq();
}
work_ready = false;
__enable_irq();
```

인터럽트를 막고 `work_ready`를 확인하는 이유는 확인과 `WFI` 사이에 온 신호를 놓치지 않기 위해서입니다. 막혀 있어도 대기 중인 인터럽트는 `WFI`를 끝냅니다. `__enable_irq()` 뒤의 `__ISB()`는 곧바로 다시 막기 전에 대기 중인 핸들러가 실행되도록 합니다.

AN321 4.14절에 따르면 시스템 버퍼가 없는 단순한 칩에서는 M3 r2p0 이후와 M4, M0, M0+가 이 DSB 없이도 동작합니다. 반대로 코어 밖에 버퍼가 있으면 DSB로도 모자랄 수 있습니다. 그때는 방금 쓴 주변장치 레지스터를 한 번 읽어 쓰기를 밀어낸 뒤 DSB와 WFI를 실행합니다.

### 4. 코어 설정을 바꾼 뒤

권한, FPU, 벡터 테이블을 바꾸는 코드는 데이터가 아니라 *다음 명령이 실행되는 조건*을 바꿉니다. 여기서 ISB가 등장합니다. FPU를 켜는 코드가 가장 흔합니다.

```c
SCB->CPACR |= (0xFu << 20);             /* full access to CP10 and CP11 */
__DSB();                                /* the write is complete */
__ISB();                                /* fetch the next instructions with the FPU on */
```

Cortex-M4 Devices Generic User Guide(DUI 0553A) 4.6.6절의 예제와 같은 순서입니다. 다른 설정은 다음 표로 고릅니다. "예외 진입이 뒤따름"은 `SVC`를 바로 실행하는 것처럼 새 벡터를 곧장 쓰는 경우입니다.

| 바꾼 것 | 뒤에 둘 것 | 까닭 | AN321 |
|---|---|---|---|
| `CONTROL` | ISB | 다음 명령을 새 권한과 스택으로 실행 | 4.16 |
| `VTOR`, 예외 진입이 뒤따름 | DSB | 새 주소가 적용된 뒤 예외를 받음 | 4.11 |
| SRAM의 벡터 항목, 예외 진입이 뒤따름 | DSB | 새 핸들러 주소가 메모리에 있어야 함 | 4.12 |
| MPU 영역 | DSB, 실행할 코드에 영향이 있으면 ISB도 | 새 영역 규칙으로 접근하고 명령을 가져옴 | 4.17 |
| NVIC에서 인터럽트를 끔, 이후 절대 들어오면 안 됨 | DSB, ISB | 끄는 순간 이미 진입 중이던 핸들러를 먼저 처리 | 4.6 |

MPU는 설정하기 전에 DMB도 둡니다. 앞에서 한 일반 메모리 접근은 옛 규칙으로 끝나야 하기 때문입니다. MPU 설정 코드 전체는 [2-07](/blog/embedded/modern-recipes/part2-07-arm-mpu)에 있습니다. 그 코드는 Cortex-M4용이라 앞의 DMB가 없습니다. AN321 4.17절은 M0+, M3, M4에서 이 DMB를 빼도 문제가 없다고 밝힙니다. M7이나 M33으로 옮길 때는 `MPU->CTRL = 0` 앞에 넣습니다.

M3와 M4에서는 이 가운데 일부를 빼도 동작한다고 AN321이 함께 적어 두었습니다. 설정은 자주 실행되지 않으므로 아낄 이유가 적습니다. 그대로 두면 M7이나 M33으로 옮길 때 다시 확인할 자리가 줄어듭니다.

### 5. 새로 쓴 코드 실행하기

RAM에 함수를 복사하거나 flash를 다시 쓴 뒤 그 코드로 뛸 때는 두 문제가 겹칩니다. 새 명령이 메모리에 도착해야 하고, 코어가 미리 가져온 옛 명령은 버려야 합니다. 그래서 DSB 다음에 ISB를 둡니다.

```c
typedef void (*entry_t)(void);

void run_new_code(uint32_t addr, int32_t len)
{
#if defined(__DCACHE_PRESENT) && (__DCACHE_PRESENT == 1U)
    SCB_CleanInvalidateDCache_by_Addr((uint32_t *)addr, len);  /* write back, then drop */
#endif
#if defined(__ICACHE_PRESENT) && (__ICACHE_PRESENT == 1U)
    SCB_InvalidateICache_by_Addr((void *)addr, len);    /* drop old code */
#endif
    (void)len;                          /* unused on cores without caches */
    __DSB();                            /* the writes are complete */
    __ISB();                            /* drop prefetched instructions */
    ((entry_t)(addr | 1u))();           /* bit 0 set: Thumb state */
}
```

데이터 캐시에는 clean과 invalidate가 모두 필요합니다. RAM에 복사한 코드는 캐시에만 있을 수 있으므로 메모리로 내보내야(clean) 합니다. flash를 다시 쓴 경우는 반대입니다. 캐시에 *옛* flash 내용이 남아 있을 수 있고, clean만 하면 그대로 남습니다. 함수 안의 상수는 명령이 아니라 데이터로 읽히므로, 새 코드가 옛 상수를 읽게 됩니다. 그래서 버리는 일(invalidate)까지 합니다. 캐시의 동작 규칙에서 끌어낸 설명이며, 보드에서 실행한 결과는 아닙니다. [4-13](/blog/embedded/modern-recipes/part4-13-flash-programming)이 flash를 지운 뒤 명령과 데이터 캐시를 함께 비우는 것도 같은 까닭입니다.

AN321 4.20절은 M3와 M4가 명령을 여섯 개까지 미리 가져올 수 있다고 설명합니다. 고친 코드를 한참 뒤에 실행하면 장벽이 없어도 우연히 맞을 수 있다는 말도 덧붙입니다. 칩 제조사가 flash 앞에 따로 붙인 캐시는 이 함수가 비우지 못하므로 레퍼런스 매뉴얼의 절차를 더해야 합니다.

> ⚠️ flash를 지우고 쓰는 도중 전원이 끊기면 새 코드도 옛 코드도 남지 않습니다. 실행 중인 부트로더 영역은 쓰기 보호를 걸고, 새 이미지는 다른 영역에 쓴 뒤 검증하고 나서 뜁니다. 절차는 [4-13](/blog/embedded/modern-recipes/part4-13-flash-programming)에 있습니다.

## 측정

순서 문제는 테스트가 통과했다는 사실로 닫을 수 없습니다. 이전 데이터가 우연히 같거나 DMA가 늦게 읽으면 틀린 코드도 통과합니다. [성능 엔지니어링 4-08의 시험](/blog/embedded/performance-engineering/part4-08-memory-ordering#seq-cst--sequential-consistency)에서도 순서 보장이 없는 코드가 수백만 번 동안 틀린 결과를 내지 않은 경우가 있습니다.

대신 두 단계로 확인합니다.

1. **릴리스 옵션으로 만든 목적 파일을 봅니다.** `objdump -d`에서 데이터의 `str`, `dmb`나 `dsb`, 시작 레지스터의 `str`이 이 순서로 있는지 봅니다. 순서가 다르거나 장벽이 없으면 소스 문제입니다.
2. **명령 순서가 맞는데도 틀리면 코어 밖을 봅니다.** 데이터 캐시의 clean과 invalidate, 버스 버퍼, DMA가 접근할 수 없는 메모리인지를 차례로 확인합니다.

시험 삼아 장벽을 넣었더니 증상이 사라졌다면 위치가 맞는지 다시 봅니다. 장벽은 시간도 조금 늦추므로 원인을 고치지 않고 가렸을 수 있습니다.

## 자주 보는 함정

> ⚠️ 플래그를 켠 뒤에 장벽을 둡니다.

```c
sample = read_adc();
flag = 1;
__DMB();                                /* too late: flag may be visible first */
```

장벽은 데이터와 플래그 *사이*에 있어야 합니다. 플래그 뒤의 장벽은 그 둘의 순서에 관여하지 않습니다.

> ⚠️ `volatile`을 데이터에도 붙여 장벽을 대신합니다.

`list.c`의 `ch`를 `volatile`로 바꾸면 컴파일러는 순서를 지킵니다. 하지만 CPU에 내리는 명령은 생기지 않으므로 M7의 저장 버퍼나 다른 코어 앞에서는 여전히 보장이 없습니다.

> ⚠️ `CONTROL`을 바꾼 뒤 DMB나 DSB만 둡니다.

둘 다 이미 가져온 명령을 버리지 않습니다. 필요한 것은 `ISB`입니다.

```c
__set_CONTROL(__get_CONTROL() | 1u);    /* thread mode becomes unprivileged */
__ISB();                                /* needed with CMSIS 5.7.0 and older */
```

CMSIS 5의 `cmsis_gcc.h`에서 `__set_CONTROL()`이 `__ISB()`를 안에 넣은 것은 5.8.0부터입니다. 5.4.0부터 5.7.0까지는 `MSR` 한 명령뿐입니다. 프로젝트의 버전이 바뀌어도 맞도록 직접 적습니다. `ISB`가 두 번 실행돼도 결과는 같습니다.

> ⚠️ DSB가 주변장치의 동작까지 기다린다고 생각합니다.

클록을 켠 직후의 주변장치 접근이나 인터럽트 플래그 지우기가 여기에 걸립니다. DSB는 코어 밖 버스 버퍼와 주변장치 내부의 지연을 모릅니다. 클록은 켠 레지스터를 한 번 되읽은 뒤에 씁니다. ST HAL도 이렇게 하며, 자세한 내용은 [4-02](/blog/embedded/modern-recipes/part4-02-mmio-access#memory-barrier)에 있습니다.

```c
RCC->APB1ENR |= RCC_APB1ENR_TIM2EN;
(void)RCC->APB1ENR;                     /* read back before touching TIM2 */
TIM2->CR1 = TIM_CR1_CEN;
```

AN321 4.9절은 주변장치의 인터럽트를 끌 때 제어 레지스터를 다시 읽어 확인하라고 안내합니다. 플래그를 지웠는데 ISR이 한 번 더 도는 증상은 [10-07](/blog/embedded/modern-recipes/part10-07-interrupt-debugging)에서 따로 다룹니다.

> ⚠️ Linux에서 본 `dmb ish`를 옮기려고 `__DMB_ISH()`를 찾습니다.

CMSIS에는 그런 함수가 없습니다. Armv7-M이 정의한 범위는 시스템 전체를 뜻하는 `SY` 하나입니다. GCC가 atomic에서 만드는 `dmb ish`도 Armv7-M에서는 `SY`로 실행됩니다. 직접 쓸 때는 `__DMB()`를 씁니다.

## 정리

| 뒤에 오는 것 | 지킬 것 | 고를 것 |
|---|---|---|
| DMA 시작, 공유 메모리의 플래그 | 앞의 데이터가 먼저 보임 | `__DMB()` 또는 C11 release/acquire |
| `WFI`, `SEV`, 곧 일어날 예외 | 앞의 쓰기가 끝남 | `__DSB()` |
| 새 권한, 새 FPU·MPU 설정으로 실행할 명령 | 명령을 다시 가져옴 | `__ISB()`, 설정이 메모리 쓰기면 앞에 `__DSB()` |
| 방금 쓴 코드 | 쓰기가 끝나고 명령을 다시 가져옴 | 캐시 정리, `__DSB()`, `__ISB()` |
| 주변장치 내부의 반응 | 장벽으로 알 수 없음 | 상태 비트나 레지스터를 다시 읽음 |

장벽을 어디에 둘지 모르겠으면 "누가 이 메모리를 옆에서 보는가"를 먼저 적습니다. 볼 장치가 없으면 메모리 순서를 위한 장벽은 필요 없습니다. 있다면 그 장치에 *알리는 접근*의 바로 앞이 첫 자리입니다.

## 다음 편

이 글의 순서 문제는 컴파일러와 `-mcpu`, `-O2`가 만든 명령에서 드러났습니다. [3-01: 임베디드 크로스 컴파일러 분석](/blog/embedded/modern-recipes/part3-01-cross-compiler)에서는 그 컴파일러가 어떤 부품으로 이루어지고 옵션이 무엇을 고르는지 봅니다.

## 관련 항목

- [2-06: Cortex-M7 캐시와 DMA](/blog/embedded/modern-recipes/part2-06-arm-cache) — 장벽을 넣어도 DMA 데이터가 틀릴 때 확인할 clean과 invalidate 순서
- [4-10: DMA 기초](/blog/embedded/modern-recipes/part4-10-dma-basics) — STM32F407용 DMA 드라이버에서 장벽이 놓이는 자리
- [9-01: Lock-Free Ring Buffer](/blog/embedded/modern-recipes/part9-01-lock-free-ring) — release와 acquire로 값을 여러 개 넘기는 전체 코드와 시험
- [성능 엔지니어링 4-08: Memory Ordering 분석](/blog/embedded/performance-engineering/part4-08-memory-ordering) — 여러 코어에서 순서가 뒤바뀌는 것을 관찰하고 AArch64 명령과 비교
