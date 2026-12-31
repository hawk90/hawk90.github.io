---
title: "ISR-Safe API 설계 — Reentrant·Atomic·Defer 패턴"
slug: "embedded/modern-recipes/part6-09-isr-api"
date: 2026-04-15T09:08:00
description: "ISR과 태스크가 함께 쓰는 카운터가 어긋나는 이유를 QEMU에서 재현하고, 쓰는 쪽 나누기와 critical section 가운데 무엇으로 고칠지, ISR에서 어떤 함수를 부를 수 있는지 정합니다."
series: "Modern Embedded Recipes"
seriesOrder: 71
tags: [recipes, isr, reentrant, atomic, defer]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **"ISR과 태스크(task)가 함께 고치는 변수는 `volatile`이어도 어긋납니다."** 변수마다 쓰는 쪽을 하나로 나누고, 나눌 수 없으면 태스크 쪽 접근을 critical section으로 감쌉니다. ISR에는 데이터를 옮기고 태스크를 깨우는 일만 남깁니다.

## 어떤 상황에서 쓰나

UART로 들어온 byte를 ISR이 버퍼에 넣고 태스크가 꺼내 처리하는 펌웨어를 봅니다. 아직 처리하지 않은 byte 수를 보려고 `pending`이라는 32-bit 변수를 두고, ISR은 넣을 때 `pending++`, 태스크는 꺼낼 때 `pending--`를 합니다. 마지막 수신 시각은 ISR이 64-bit 마이크로초 값 `last_rx_us`에 적습니다.

책상 위에서는 잘 돌다가, 통신이 몰린 뒤 콘솔에 이런 값이 찍힙니다. 버퍼는 비었는데 `pending`이 4294967295이고, 어쩌다 한 번 `last_rx_us`가 한 시간 넘게 튑니다. 두 변수 모두 `volatile`로 선언했습니다. 이 글은 두 값이 왜 틀리는지 확인하고, ISR과 태스크가 일을 어떻게 나눠야 하는지 정합니다.

코드는 FreeRTOS-Kernel V11.2.0의 `ARM_CM3` 포트를 기준으로 합니다. 인터럽트가 태스크를 끊고 들어오는 과정은 [4-05](/blog/embedded/modern-recipes/part4-05-interrupt-handling)를, 태스크의 우선순위와 전환은 [6-03](/blog/embedded/modern-recipes/part6-03-scheduler-internals)을 먼저 봅니다.

## `pending--`는 명령 세 개입니다

C에서는 한 줄이지만 Cortex-M은 메모리의 값을 바로 줄이지 못합니다. 값을 레지스터로 읽고(`ldr`), 1을 빼고, 다시 저장합니다(`str`). 읽은 뒤 저장하기 전에 인터럽트가 들어오면 다음 일이 생깁니다.

![처리 태스크가 pending 3을 읽은 직후 수신 인터럽트가 3을 읽어 4를 저장한다. 돌아온 태스크는 먼저 읽어 둔 3에서 1을 빼 2를 저장한다. 맞는 값은 3인데 메모리에는 2가 남는다.](/images/blog/modern-recipes/diagrams/part6-09-lost-update.svg)

맨 아래 줄을 보면 인터럽트가 저장한 4가 사라집니다. 태스크가 끊기기 전에 읽어 둔 3으로 계산했기 때문입니다. 반대 방향의 손실은 없습니다. ISR이 도는 동안에는 태스크가 끼어들지 못하므로, 사라지는 것은 항상 ISR이 더한 몫입니다. 그래서 `pending`은 실제보다 작아지고, 버퍼를 다 비웠을 때 0보다 아래로 내려가 부호 없는 32-bit의 가장 큰 값인 4294967295가 됩니다.

`volatile`은 컴파일러가 읽기와 쓰기를 생략하지 못하게 할 뿐, 셋을 하나로 묶지 않습니다.

### 얼마나 잃는지 재현하기

실제 통신에서는 이 틈에 인터럽트가 들어오는 일이 드물어 원인을 찾기 어렵습니다. 아래 `race.c`는 TIMER0 인터럽트를 200 클록마다 일으키고, 그동안 태스크가 같은 카운터를 백만 번 올립니다. 양쪽이 모두 더하기만 하므로 마지막 값이 두 횟수의 합보다 작으면 그 차이가 잃은 수입니다. 뒷부분은 다음 절에서 볼 64-bit 읽기입니다.

<details>
<summary>race.c 전체와 빌드·실행 명령</summary>

```c
/* race.c: a fast TIMER0 IRQ and a task share counters.
   1) both do counter++ on a 32-bit word
   2) the IRQ alternates a 64-bit value between 0x00000000FFFFFFFF and
      0x0000000100000000; the task reads it and checks for torn values */
#include "FreeRTOS.h"
#include "task.h"
extern void pr(const char *, ...); extern void hosted_exit(int);

#define TIMER0_CTRL   (*(volatile uint32_t *)0x40000000)
#define TIMER0_RELOAD (*(volatile uint32_t *)0x40000008)
#define TIMER0_INTCLR (*(volatile uint32_t *)0x4000000C)
#define NVIC_ISER0    (*(volatile uint32_t *)0xE000E100)
#define NVIC_IPR8     (*(volatile uint8_t  *)0xE000E408)

static volatile uint32_t counter, isr_count;
static volatile uint64_t stamp = 0x00000000FFFFFFFFull;

void TIMER0_IRQHandler(void) {
    TIMER0_INTCLR = 1;
    counter++;                                   /* RMW in the ISR */
    isr_count++;
    stamp = (stamp == 0x00000000FFFFFFFFull) ? 0x0000000100000000ull
                                             : 0x00000000FFFFFFFFull;
}

static void t(void *a) {
    (void)a;
    NVIC_IPR8 = 6u << 5; NVIC_ISER0 = 1u << 8;
    TIMER0_RELOAD = 200;                         /* every 200 timer clocks */
    TIMER0_CTRL = (1u << 3) | 1u;

#ifdef FIXED
    for (uint32_t i = 0; i < 1000000u; i++) {
        taskENTER_CRITICAL();
        counter++;
        taskEXIT_CRITICAL();
    }
    taskENTER_CRITICAL();                        /* read both values together */
    uint32_t isr = isr_count, c = counter;
    taskEXIT_CRITICAL();
#else
    for (uint32_t i = 0; i < 1000000u; i++) counter++;   /* RMW in the task */
    uint32_t isr = isr_count, c = counter;
#endif
    pr("32-bit counter: task added 1000000, ISR added %u, counter = %u, lost %u\n",
       (unsigned)isr, (unsigned)c, (unsigned)(1000000u + isr - c));

    uint32_t torn = 0;
    for (uint32_t i = 0; i < 1000000u; i++) {
#ifdef SPLIT_READ
        volatile uint32_t *w = (volatile uint32_t *)&stamp;
        uint64_t v = w[0] | ((uint64_t)w[1] << 32);   /* two separate loads */
#else
        uint64_t v = stamp;                      /* GCC -O2 emits one LDRD */
#endif
        if (v != 0x00000000FFFFFFFFull && v != 0x0000000100000000ull) torn++;
    }
    TIMER0_CTRL = 0;
    pr("64-bit value: %u torn reads in 1000000\n", (unsigned)torn);
    hosted_exit(0);
}

int main(void) { xTaskCreate(t, "t", 256, NULL, 1, NULL); vTaskStartScheduler(); return 0; }
```

[6-01](/blog/embedded/modern-recipes/part6-01-rtos-decision#측정)의 검증 스크립트를 한 번 돌리면 작업 폴더에 `FreeRTOSConfig.h`, `link.ld`, `startup.c`, `io.c`가 생깁니다. 그 폴더에 `race.c`를 저장하고 `K`를 커널 경로로 바꿔 실행합니다. `io.c`의 `pr()`은 UART0에 씁니다.

```bash
K=/path/to/FreeRTOS-Kernel-11.2.0
build() {
  arm-none-eabi-gcc -mcpu=cortex-m3 -mthumb -O2 -std=c11 -ffreestanding -fno-builtin -nostdlib "$@" \
    -I. -I$K/include -I$K/portable/GCC/ARM_CM3 \
    -DvPortSVCHandler=SVC_Handler -DxPortPendSVHandler=PendSV_Handler -DxPortSysTickHandler=SysTick_Handler \
    -T link.ld startup.c io.c race.c \
    $K/tasks.c $K/queue.c $K/list.c $K/timers.c $K/event_groups.c \
    $K/portable/GCC/ARM_CM3/port.c $K/portable/MemMang/heap_4.c -lgcc -o race.elf
}
run() {
  qemu-system-arm -M mps2-an385 -display none -monitor none -serial stdio \
    -semihosting-config enable=on,target=native -icount shift=5 -kernel race.elf
}
build && run
build -DSPLIT_READ && run      # compare the second line only
build -DFIXED && run           # the task's counter++ inside a critical section
```

</details>

QEMU 11.1.3의 `mps2-an385`에서 나온 결과입니다. 마지막 줄은 `-DSPLIT_READ`로 다시 빌드한 실행의 둘째 줄입니다.

```text
32-bit counter: task added 1000000, ISR added 21839, counter = 1008737, lost 13102
64-bit value: 0 torn reads in 1000000
64-bit value: 4362 torn reads in 1000000
```

ISR이 더한 21,839번 가운데 13,102번이 사라졌습니다. 태스크가 쉬지 않고 카운터만 올리게 만든 실험이라 비율은 실제 펌웨어보다 훨씬 높습니다. 여기서 볼 것은 비율이 아니라, `volatile` 변수에서도 손실이 난다는 사실입니다.

`-DFIXED`로 빌드하면 태스크의 `counter++`를 뒤에서 볼 critical section으로 감쌉니다. TIMER0의 우선순위 6은 이 구간에서 막히므로, ISR은 태스크가 저장을 마친 뒤에 들어옵니다. QEMU 11.2.0에서 같은 명령으로 실행한 첫 줄입니다.

```text
32-bit counter: task added 1000000, ISR added 139771, counter = 1139771, lost 0
```

하나도 잃지 않았습니다. ISR이 더한 횟수가 앞보다 여섯 배쯤 많은 것은 critical section에 드나드는 명령 때문에 태스크의 반복문이 길어졌고, 그동안 타이머가 더 여러 번 울렸기 때문입니다. **정확한 값의 대가가 이 시간입니다.** 그래서 다음 절들에서는 critical section 없이 끝나는 방법을 먼저 찾습니다.

## 64-bit 값은 읽는 명령에 따라 섞입니다

`last_rx_us`는 ISR만 쓰고 태스크는 읽기만 하므로 앞의 손실은 없습니다. 대신 32-bit 두 조각을 읽는 사이에 값이 바뀌면, 옛 값의 절반과 새 값의 절반을 합친 시각이 됩니다. 아래쪽 32 bit는 약 71.6분(2^32 µs)마다 넘치므로, 그 순간에 걸리면 시각이 그만큼 어긋납니다.

중간 상태가 다른 쪽에 보이지 않고 한 번에 끝나는 접근을 원자적(atomic)이라고 합니다. Armv7-M이 이를 보장하는 접근은 byte, 정렬된 halfword, 정렬된 word입니다(DDI 0403E.e A3.5.3). 64 bit를 옮기는 `ldrd`·`strd`는 word 접근 두 번으로 실행되고, 그 사이에 인터럽트가 들어올 수 있습니다. 이때 명령은 버려졌다가 인터럽트가 끝난 뒤 처음부터 다시 실행됩니다. 그래서 방향에 따라 결과가 다릅니다.

| 접근 | 인터럽트가 사이에 들어오면 |
|---|---|
| 태스크가 `ldrd` 하나로 읽음 | 두 word를 다시 읽으므로 새 값이 온전히 나옴 |
| 태스크가 `ldr` 두 개로 읽음 | 한 word는 옛 값, 다른 word는 새 값이 나와 섞임 |
| 태스크가 `strd`로 쓰고 ISR이 읽음 | ISR이 반만 바뀐 값을 볼 수 있음 |

둘째 행은 위 출력의 셋째 줄에서 실제로 섞였습니다. 첫 행의 근거는 A3.5.3의 재실행 규칙입니다. 출력의 둘째 줄이 0이라는 것은 근거가 되지 못합니다. QEMU는 명령 하나를 실행하는 도중에 인터럽트를 넣지 않기 때문입니다.

그러니 처음에 본 `last_rx_us`의 증상은 두 번에 나눠 읽는 빌드에서 나타나고, `ldrd` 하나로 읽는 이 글의 Cortex-M3 빌드에서는 나타나지 않습니다. 어느 명령이 나올지는 C 코드에 드러나지 않습니다. `volatile uint64_t` 전역 변수를 돌려주는 함수를 `-O2`로 컴파일해 비교했습니다.

| 컴파일러 | Cortex-M3 | Cortex-M0+ |
|---|---|---|
| GCC 14.2.1 | `ldrd` 하나 | `ldr` 두 개 |
| GCC 16.2.0 | `ldrd` 하나 | `ldmia` 하나 |

칩이나 컴파일러를 바꾸면 멀쩡하던 코드가 틀릴 수 있습니다. 그래서 64-bit 공유 변수는 어떤 명령이 나왔는지에 기대지 않고 아래 critical section으로 읽습니다. Cortex-M3에서 시각이 튄다면 읽는 함수를 `arm-none-eabi-objdump -d`로 풀어 `ldr` 두 개로 나뉘었는지 먼저 봅니다.

## 먼저 할 일: 쓰는 쪽을 하나로 나누기

`pending`이 틀린 까닭은 두 곳에서 고쳤기 때문입니다. 그렇다면 변수를 둘로 나눠 각자 자기 것만 올리면 됩니다. ISR은 넣은 개수 `head`를, 태스크는 꺼낸 개수 `tail`을 올리고, 남은 개수는 필요할 때 뺄셈으로 구합니다.

```c
#define RB_SIZE 64u                       /* power of two */
static volatile uint8_t buf[RB_SIZE];
static volatile uint32_t head, tail;      /* ISR writes head, task writes tail */
static volatile uint32_t dropped;         /* only the ISR writes this */

static void rb_put_from_isr(uint8_t byte) {
    uint32_t h = head;
    if (h - tail < RB_SIZE) {             /* not full */
        buf[h % RB_SIZE] = byte;
        head = h + 1;                     /* publish last: one aligned word store */
    } else {
        dropped++;
    }
}

int rb_get(uint8_t *out) {                /* task side */
    uint32_t t = tail;
    if (t == head) return 0;              /* empty */
    *out = buf[t % RB_SIZE];
    tail = t + 1;
    return 1;
}

uint32_t rb_pending(void) {               /* task side */
    uint32_t t = tail;                    /* tail first: head never falls behind it */
    return head - t;
}
```

`head = h + 1`도 읽고 더하고 저장하지만, `head`를 쓰는 곳이 ISR뿐이라 그 사이에 남의 값을 덮을 일이 없습니다. 상대의 변수는 읽기만 하고, 정렬된 word 읽기는 한 번에 끝납니다. `dropped++`가 안전한 이유도 같습니다. byte를 버퍼에 먼저 넣고 `head`를 나중에 올리는 순서는 지켜야 합니다. 거꾸로 하면 태스크가 아직 쓰지 않은 칸을 꺼냅니다.

`rb_pending()`이 `tail`을 먼저 읽는 데도 이유가 있습니다. 로그 태스크처럼 꺼내는 태스크가 아닌 곳에서 부르면, 두 변수를 읽는 사이에 꺼내는 태스크가 끼어들 수 있습니다. `head`를 10으로 먼저 읽은 뒤 `tail`이 11까지 나아가면 `10 − 11`이 되어 4294967295가 다시 나옵니다. `tail`을 먼저 읽으면 나중에 읽은 `head`가 그보다 작을 수 없습니다. 그사이 받은 byte만큼 실제보다 크게 보일 수는 있으므로 화면이나 로그에 쓰고, 정확한 값이 필요하면 두 변수를 다음 절의 critical section 안에서 읽습니다.

쓰는 쪽과 읽는 쪽이 하나씩인 이런 버퍼를 SPSC(Single Producer Single Consumer) ring이라고 합니다. 인터럽트를 막지 않으므로 수신이 늦어지지 않습니다. ISR 두 개가 같은 ring에 넣거나 태스크 두 개가 꺼내면 전제가 깨집니다. 위 코드는 코어 하나를 전제로 하며, 코어가 둘 이상이면 필요한 메모리 순서는 [9-01](/blog/embedded/modern-recipes/part9-01-lock-free-ring)에서 다룹니다.

## 나눌 수 없으면: critical section

64-bit 시각처럼 한 번에 읽히지 않는 값이나, 서로 맞아야 하는 변수 여러 개는 쓰는 쪽을 나눠도 섞입니다. 이때는 읽는 동안 ISR이 들어오지 못하게 합니다. FreeRTOS 태스크에서는 `taskENTER_CRITICAL()`을 쓰고, 안에서는 복사만 합니다.

```c
static volatile uint64_t last_rx_us;      /* written by the ISR */

uint64_t last_rx_get(void) {              /* task side */
    taskENTER_CRITICAL();
    uint64_t t = last_rx_us;
    taskEXIT_CRITICAL();
    return t;
}
```

이 매크로가 모든 인터럽트를 막지는 않는다는 점을 확인해야 합니다. Cortex-M3 포트는 BASEPRI라는 레지스터에 `configMAX_SYSCALL_INTERRUPT_PRIORITY`를 써서, 우선순위 숫자가 거기에 정한 경계 이상인 인터럽트만 미룹니다. 이 글의 설정에서 경계는 5입니다. UART 인터럽트가 6이면 보호되지만 4로 올리면 critical section 한가운데에도 들어와 앞의 문제가 그대로 남습니다. 이 범위 밖의 ISR에서는 FreeRTOS API도 부르지 못합니다.

> ⚠️ `configMAX_SYSCALL_INTERRUPT_PRIORITY`에는 경계 숫자를 레지스터의 상위 bit 자리로 옮겨 넣습니다. 옮기는 자리 수는 `8 − 우선순위 bit 수`입니다. 이 글은 MPS2 보드의 CMSIS 헤더를 따라 우선순위 bit를 3개로 보고 `5<<5`로 두었습니다(QEMU의 `mps2-an385`는 8개를 모두 구현합니다). 4개인 STM32F4라면 `5<<4`입니다. `5<<5`를 STM32F4에 그대로 옮기면 경계가 10이 되어 5–9번 인터럽트가 critical section에 들어옵니다. BASEPRI에 직접 쓸 때는 이미 옮긴 값이므로 다시 shift하지 않습니다.

RTOS가 없거나 그 범위 밖의 인터럽트까지 막아야 하면 PRIMASK로 우선순위를 바꿀 수 있는 인터럽트를 모두 막습니다. 아래 함수는 이전 상태를 저장했다가 되돌립니다. 이미 막힌 상태에서 불렸을 때 나가면서 풀어 버리지 않기 위해서입니다. `last_rx_get_bare()`는 앞의 `last_rx_get()`을 이 함수로 바꿔 쓴 것입니다.

```c
static inline uint32_t irq_save(void) {
    uint32_t primask = __get_PRIMASK();
    __disable_irq();
    return primask;
}

static inline void irq_restore(uint32_t primask) {
    __set_PRIMASK(primask);
}

uint64_t last_rx_get_bare(void) {
    uint32_t saved = irq_save();
    uint64_t t = last_rx_us;
    irq_restore(saved);
    return t;
}
```

우선순위가 다른 ISR 둘이 변수를 함께 쓰면 낮은 쪽 ISR도 같은 위험에 놓입니다. ISR 안에서는 `x = taskENTER_CRITICAL_FROM_ISR()`과 `taskEXIT_CRITICAL_FROM_ISR(x)`를 씁니다. 두 레지스터의 차이는 [2-03](/blog/embedded/modern-recipes/part2-03-arm-registers)에 있습니다.

## ISR에서 부를 수 있는 함수

변수를 안전하게 나눴어도, ISR이 부르는 함수 안에 같은 문제가 숨어 있을 수 있습니다. 함수를 부르기 전에 네 가지를 확인합니다.

| 확인할 것 | 어기는 예 | 생기는 일 | 대신 |
|---|---|---|---|
| 기다리지 않는가 | mutex take, `vTaskDelay()` | ISR은 태스크가 아니어서 재우고 다른 태스크로 넘어갈 수 없음 | 실패를 바로 돌려받아 버린 수를 셈 |
| 짧은가 | `printf()`, 패킷 해석 | 우선순위가 같거나 낮은 인터럽트와 모든 태스크가 기다림 | 값만 넘기고 태스크에서 처리 |
| 재진입할 수 있는가 | `strtok()`, `rand()` | 끊긴 태스크가 쓰던 내부 상태를 덮음 | `strtok_r()`, 인자와 지역 변수만 쓰는 함수 |
| ISR용으로 만든 API인가 | `xQueueSend()`, `pvPortMalloc()` | 커널이 고치던 목록을 망가뜨리거나 assert에 걸림 | `FromISR` 함수, 미리 잡은 버퍼 |

재진입(reentrant)할 수 있다는 말은, 함수가 끝나기 전에 끊기고 다른 곳에서 같은 함수를 다시 불러도 양쪽 결과가 맞다는 뜻입니다. 직접 만든 함수에서는 `static` 변수가 있는지 봅니다. 아래 `scale_mv()`는 저장과 `return` 사이에서 끊기고 ISR이 같은 함수를 부르면 태스크가 ISR의 결과를 돌려받습니다.

```c
// 회피
static int last_mv;
int scale_mv(int raw) { last_mv = raw * 3300 / 4095; return last_mv; }

// Good
int scale_mv(int raw) { return raw * 3300 / 4095; }
```

회피 코드는 최적화 수준에 따라 결과가 달라집니다. GCC 16.2.0 `-O0`은 저장한 `last_mv`를 다시 읽어 돌려주므로 위 문제가 나고, `-O2`는 레지스터의 값을 바로 돌려줘 문제가 드러나지 않습니다. 릴리스 빌드에서 맞게 나왔다고 안심하지 않고 공유 변수를 없앱니다.

`pvPortMalloc()`은 `heap_4.c`에서 `vTaskSuspendAll()`로 다른 태스크만 멈추고 빈 블록 목록을 고칩니다. 인터럽트는 그대로 들어오므로 ISR에서 부르면 고치던 목록을 다시 건드립니다. `xQueueSend()`를 ISR에서 부르면 이 포트의 `configASSERT`에 걸립니다. 멈추는 줄과 시험 코드, `xQueueSendFromISR()`로 고친 뒤의 출력은 [6-01](/blog/embedded/modern-recipes/part6-01-rtos-decision)에 있습니다. API별 `FromISR` 짝은 [PRTOS 3-09](/blog/embedded/rtos/practical-internals/part3-09-isr-safe-api)가 정리합니다.

## 처리는 태스크로 넘기기

이제 ISR에 남길 일은 레지스터에서 byte를 꺼내 ring에 넣고, 시각을 적고, 태스크를 깨우는 것뿐입니다. 이렇게 처리를 뒤로 미루는 방식을 deferred work라고 합니다. 아래 코드에서 `now_us()`는 기다리지 않는 시각 읽기, `read_rx_byte()`는 수신 레지스터 읽기입니다.

```c
static TaskHandle_t rx_task;

void UART_IRQHandler(void) {
    BaseType_t woken = pdFALSE;
    last_rx_us = now_us();
    rb_put_from_isr(read_rx_byte());
    vTaskNotifyGiveFromISR(rx_task, &woken);
    portYIELD_FROM_ISR(woken);
}

void rx_task_fn(void *arg) {
    uint8_t b;
    (void)arg;
    for (;;) {
        ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
        while (rb_get(&b)) process(b);
    }
}
```

`rx_task`를 만든 뒤에 UART 인터럽트를 켭니다. 순서가 바뀌면 ISR이 비어 있는 핸들로 알림을 보냅니다. `woken`은 깨운 태스크의 우선순위가 지금 끊긴 태스크보다 높을 때 `pdTRUE`가 됩니다. 이 값을 `portYIELD_FROM_ISR()`에 넘겨야 ISR이 끝나자마자 그 태스크로 넘어가고, 빠뜨리면 [6-03](/blog/embedded/modern-recipes/part6-03-scheduler-internals)에서 본 것처럼 다음 tick까지 늦어질 수 있습니다.

태스크가 처리하는 동안 byte가 여러 개 들어와도 알림은 다음 `ulTaskNotifyTake()` 한 번에 합쳐집니다. 그래도 `while`이 ring이 빌 때까지 꺼내므로 남는 byte가 없습니다. 이것을 `if`로 쓰면 알림이 합쳐진 만큼 byte가 ring에 쌓입니다. CAN 수신에서 ISR이 프레임을 큐에 넣고 메인 루프가 꺼내는 예는 [5-10](/blog/embedded/modern-recipes/part5-10-can-communication)에 있습니다.

이 절과 앞 절들의 조각은 V11.2.0 헤더로 컴파일만 확인했고 UART 보드에서 돌리지는 않았습니다.

## 증상에서 원인 찾기

| 증상 | 먼저 볼 곳 | 고치는 법 |
|---|---|---|
| 카운터가 실제보다 작거나 0 아래로 내려가 큰 수가 됨 | ISR과 태스크가 모두 `++`·`--`·`\|=`를 하는 변수, 두 카운터를 빼는 순서 | 쓰는 쪽을 하나로 나누고, 뺄 때는 `tail`부터 읽음 |
| 64-bit 시각이 어쩌다 크게 튐 | 태스크 쪽 읽기가 critical section 안에 있는지, `ldr` 두 개로 나뉘었는지 | 복사만 critical section 안에서 |
| critical section을 넣어도 계속 어긋남 | 그 인터럽트의 우선순위 숫자가 `configMAX_SYSCALL_INTERRUPT_PRIORITY`보다 작은지 | 숫자를 그 값 이상으로 두거나 PRIMASK 사용 |
| ISR에서 커널 함수를 부른 뒤 `configASSERT`에서 멈춤 | 이름이 `FromISR`로 끝나는지, 우선순위가 허용 범위인지 | `FromISR` 함수와 우선순위 수정 |
| 로그를 넣으면 byte를 놓침 | ISR 안의 `printf()` | ring에 넣고 태스크에서 출력 |

재현이 잘 안 되면 `race.c`처럼 ISR만 올리는 정답 카운터를 하나 더 두고 비교합니다. 어긋나는 순간을 핀과 cycle counter로 찾는 방법은 [10-09](/blog/embedded/modern-recipes/part10-09-timing-race-diag)에서 다룹니다.

## 정리

공유 변수를 하나 만들 때마다 다음 순서로 정합니다.

1. 쓰는 쪽이 하나인가를 봅니다. 둘이면 변수를 나눕니다.
2. 정렬된 32 bit 이하인가를 봅니다. 그렇고 쓰는 쪽도 하나면 `volatile`만으로 충분합니다.
3. 64 bit이거나 여러 값이 서로 맞아야 하면, 태스크 쪽 복사를 critical section으로 감싸고 인터럽트 우선순위가 막히는 범위인지 확인합니다.
4. 처리 시간이 드는 일은 값만 넘기고 태스크를 깨웁니다.

다음 편은 태스크끼리 데이터를 나눌 때 생기는 문제를 봅니다. 낮은 우선순위 태스크가 쥔 잠금 때문에 높은 우선순위 태스크가 늦어지는 [우선순위 역전](/blog/embedded/modern-recipes/part6-10-priority-inversion)입니다.

## 관련 항목

- [6-10: Priority Inversion 진단·예방](/blog/embedded/modern-recipes/part6-10-priority-inversion) — mutex를 ISR에서 쓸 수 없는 이유인 우선순위 상속을 실제 사고와 함께 봅니다.
- [9-01: Lock-Free Ring Buffer 구현](/blog/embedded/modern-recipes/part9-01-lock-free-ring) — 이 글의 ring을 멀티코어로 옮기거나 여러 byte를 한 번에 넣을 때 필요합니다.
- [PRTOS 1-05: 인터럽트와 RTOS](/blog/embedded/rtos/practical-internals/part1-05-interrupts-rtos) — byte를 ISR과 큐 가운데 어디서 잃는지 가르고, 큐 길이와 인터럽트 우선순위를 정합니다.
- [Arm DDI 0403E.e: Armv7-M Architecture Reference Manual](https://developer.arm.com/documentation/ddi0403/ee) — A3.5.3이 한 번에 끝나는 접근과 `ldrd`·`strd`의 예외 처리를 정합니다.
