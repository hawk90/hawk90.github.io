---
title: "FreeRTOS Semaphore 선택 — Binary·Counting·알림 포화"
slug: "embedded/modern-recipes/part6-04-semaphore-usage"
date: 2026-04-15T09:03:00
description: "인터럽트가 세 번 알렸는데 태스크는 한 번만 일합니다. binary·counting semaphore와 태스크 notification이 알림을 어디서 잃는지 QEMU로 비교하고, 무엇을 고를지 정한 뒤 보드 코드로 옮깁니다."
series: "Modern Embedded Recipes"
seriesOrder: 66
tags: [recipes, rtos, semaphore]
topics: ["embedded"]
---

## 한 줄 요약

> **이미 1인 binary semaphore에 또 알리면 그 알림은 사라집니다.** 몇 번 알렸는지가 필요하면 counting semaphore나 태스크 notification을 씁니다. 받는 태스크가 하나면 notification이면 되고, 받는 쪽이 여럿이거나 상한에 닿은 것을 알아야 하면 counting semaphore를 고릅니다.

## 어떤 상황에서 쓰나

무선 칩이 패킷을 받으면 인터럽트로 알리고, 태스크가 깨어나 패킷을 해석합니다. 하나씩 올 때는 잘 됩니다. 그런데 패킷 세 개가 몰려와 인터럽트 한 번에 셋을 꺼낸 날에는 태스크가 하나만 해석합니다. 나머지 둘은 버퍼에 남습니다. 다음 패킷이 와도 하나만 해석하므로 밀린 둘은 줄지 않고, 그 뒤로는 늘 두 패킷 전의 것을 해석합니다.

태스크를 깨우는 데 binary semaphore를 썼기 때문입니다. [6-03](/blog/embedded/modern-recipes/part6-03-scheduler-internals)의 `rx_sem`도 같은 구조입니다. 이 글은 알림이 사라지는 자리를 먼저 보고, 상황에 맞는 것을 고른 뒤, 각각을 보드 코드로 옮깁니다.

보드 코드는 STM32F407과 FreeRTOS-Kernel V11.2.0의 GCC `ARM_CM4F` port를 기준으로 하고, 보드에서 실행하지는 않았습니다. 출력이 있는 실험은 같은 커널을 QEMU 11.2.0의 `mps2-an385`(`ARM_CM3` port)에서 실행한 결과입니다. `process_sample()`이나 `radio_read()`처럼 정의를 보이지 않은 함수는 애플리케이션 쪽 함수입니다.

## 세 번 알렸는데 한 번만 받습니다

semaphore가 기억하는 것은 숫자(count) 하나입니다. give는 이 숫자를 1 올리고 기다리는 태스크를 깨웁니다. take는 숫자가 0보다 크면 1 내리고 지나가고, 0이면 정한 시간까지 기다립니다. binary semaphore는 0과 1만 가집니다. counting semaphore는 만들 때 정한 상한까지 셉니다.

태스크 notification은 semaphore를 따로 만들지 않고 받을 태스크에 바로 알립니다. 태스크마다 커널이 관리하는 정보(TCB, Task Control Block) 안에 32비트 숫자가 있고, 알릴 때마다 1 오릅니다.

인터럽트가 끝나야 태스크가 실행되므로, 인터럽트 하나가 세 번 알리는 동안에는 아무도 숫자를 내리지 못합니다.

![인터럽트 한 번이 세 번 give할 때 숫자의 변화. binary는 1에서 두 번 실패하고 take 한 번에 0이 되어 태스크가 다시 기다림. counting과 notification은 3까지 올라 take를 세 번 함](/images/blog/modern-recipes/diagrams/part6-04-count-timeline.svg)

정말 이렇게 되는지 QEMU에서 셌습니다. 타이머 인터럽트가 10 ms마다 한 번에 세 번씩, 모두 30번 알리고 태스크가 받은 횟수를 셉니다.

```text
binary  : events sent 30, give failed 20, taken 10
counting: events sent 30, give failed 0, taken 30
notify  : events sent 30, give failed 0, taken 30
```

binary는 인터럽트마다 첫 번째 알림만 성공해 30번 가운데 10번만 받았습니다. 실패한 20번은 `xSemaphoreGiveFromISR()`이 `pdFALSE`를 돌려준 횟수와 같습니다. counting과 notification은 30번을 모두 받았습니다.

<details>
<summary>evcount.c와 실행 명령</summary>

```c
/* evcount.c: TIMER0 IRQ (10 ms) reports 3 events per interrupt to a task.
   -DKIND=0 binary semaphore, 1 counting semaphore (max 64), 2 task notification */
#include "FreeRTOS.h"
#include "task.h"
#include "semphr.h"
extern void pr(const char *, ...); extern void hosted_exit(int);
#ifndef KIND
#define KIND 1
#endif
#define TIMER0_CTRL   (*(volatile uint32_t *)0x40000000)
#define TIMER0_RELOAD (*(volatile uint32_t *)0x40000008)
#define TIMER0_INTCLR (*(volatile uint32_t *)0x4000000C)
#define NVIC_ISER0    (*(volatile uint32_t *)0xE000E100)
#define NVIC_IPR8     (*(volatile uint8_t  *)0xE000E408)

#if KIND != 2
static SemaphoreHandle_t sem;
#endif
static TaskHandle_t rx;
static volatile uint32_t sent, failed;

void TIMER0_IRQHandler(void) {
    BaseType_t hp = pdFALSE;
    TIMER0_INTCLR = 1;
    if (sent >= 30) return;                     /* 10 interrupts x 3 events */
    for (int i = 0; i < 3; i++) {
        sent++;
#if KIND == 2
        vTaskNotifyGiveFromISR(rx, &hp);
#else
        if (xSemaphoreGiveFromISR(sem, &hp) != pdTRUE) failed++;
#endif
    }
    portYIELD_FROM_ISR(hp);
}

static void receiver(void *arg) {
    (void)arg;
    uint32_t got = 0;
    NVIC_IPR8 = 6u << 5; NVIC_ISER0 = 1u << 8;
    TIMER0_RELOAD = 25000000u / 100u; TIMER0_CTRL = (1u << 3) | 1u;
    while (xTaskGetTickCount() < 150) {
#if KIND == 2
        got += ulTaskNotifyTake(pdFALSE, 1) ? 1 : 0;   /* decrement by one */
#else
        if (xSemaphoreTake(sem, 1) == pdTRUE) got++;
#endif
    }
    pr("%s: events sent %u, give failed %u, taken %u\n",
       KIND == 0 ? "binary  " : KIND == 1 ? "counting" : "notify  ",
       (unsigned)sent, (unsigned)failed, (unsigned)got);
    hosted_exit(0);
}

int main(void) {
#if KIND == 0
    sem = xSemaphoreCreateBinary();
#elif KIND == 1
    sem = xSemaphoreCreateCounting(64, 0);
#endif
#if KIND != 2
    configASSERT(sem != NULL);
#endif
    if (xTaskCreate(receiver, "rx", 256, NULL, 2, &rx) != pdPASS) hosted_exit(2);
    vTaskStartScheduler();
    hosted_exit(3);
    return 3;
}
```

[6-03의 직접 돌려 보기](/blog/embedded/modern-recipes/part6-03-scheduler-internals#직접-돌려-보기)에 있는 네 파일(`board.c`, `FreeRTOSConfig.h`, `board.ld`, `run.sh`)과 커널 폴더 `k`를 같은 폴더에 두고 실행합니다. Homebrew 컴파일러라면 그 절의 `nolibc`를 만들고 각 명령 끝에 `-isystem nolibc`를 붙입니다.

```bash
for kind in 0 1 2; do sh run.sh evcount.c -DKIND=$kind; done
```

6-04부터 6-06까지의 실험을 한꺼번에 검사하려면 이 블로그 저장소의 [스크립트](https://github.com/hawk90/hawk90.github.io/blob/main/scripts/verify-modern-recipes-rtos-ipc.mjs)를 씁니다. Node.js, QEMU와, C·C++ 라이브러리가 들어 있는 Arm GNU 컴파일러가 필요합니다.

```bash
git clone --depth 1 https://github.com/hawk90/hawk90.github.io
cd hawk90.github.io
ARM_TOOLCHAIN_BIN=/path/to/arm-gnu-toolchain/bin \
FREERTOS_KERNEL_DIR=/path/to/FreeRTOS-Kernel-11.2.0 \
MODERN_IPC_WORK=/tmp/modern-ipc \
node scripts/verify-modern-recipes-rtos-ipc.mjs
```

</details>

## 무엇을 고르나

모든 알림을 세어야 하는 것은 아닙니다. 데이터가 버퍼에 남아 있다면 "한 번 이상 알렸다"만 알아도 충분합니다. 깨어난 태스크가 버퍼가 빌 때까지 처리하면 되기 때문입니다. 처음의 무선 장치도 이렇게 고칠 수 있고, 이때 지킬 조건은 [PRTOS 1-07](/blog/embedded/rtos/practical-internals/part1-07-semaphore#고치는-방법-두-가지)에 있습니다. 먼저 횟수가 필요한지 정하고, 그다음 받는 쪽이 하나인지 봅니다.

| 상황 | 고를 것 | 이유 |
|------|---------|------|
| 횟수는 필요 없음, 받는 태스크가 하나 | notification, `ulTaskNotifyTake(pdTRUE, …)` | 따로 만들 객체가 없음 |
| 횟수가 필요함, 받는 태스크가 하나, 알림의 종류도 하나 | notification, `ulTaskNotifyTake(pdFALSE, …)` | 위 실험에서 30번을 모두 받음 |
| 횟수가 필요하고 상한에 닿은 것도 알아야 함 | counting semaphore, 처음 값 0 | 상한에서 give가 실패를 돌려줌 |
| 받는 태스크가 여럿이거나, 알리는 코드가 받는 태스크를 모름 | binary 또는 counting semaphore | notification은 태스크를 지정해야 함 |
| 자원 N개를 여러 태스크가 나눠 씀 | counting semaphore, 처음 값 N, 그리고 사용 중 표시 | semaphore는 남은 개수만 앎 |
| 알림마다 데이터를 함께 넘김 | 큐([6-06](/blog/embedded/modern-recipes/part6-06-queue-usage)) | 저장과 알림을 한 번에 함 |
| 공유 데이터를 한 번에 한 태스크만 씀 | mutex([6-05](/blog/embedded/modern-recipes/part6-05-mutex-usage)) | semaphore에는 우선순위 상속이 없음([6-10](/blog/embedded/modern-recipes/part6-10-priority-inversion)). mutex는 인터럽트에서 못 씀 |

여러 태스크가 한 semaphore를 기다리면 우선순위가 가장 높은 태스크가 먼저 깨어납니다. 커널이 기다리는 태스크를 우선순위 순서로 줄 세우고 맨 앞을 깨우기 때문입니다([`tasks.c` 5406행](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L5406-L5417)).

## 최신 값만 필요할 때: binary semaphore

ADC로 온도를 재는데 지금 값만 알면 된다고 합시다. 중간 샘플이 합쳐져도 괜찮으므로 샘플을 담을 변수 하나와 binary semaphore면 됩니다.

```c
#include "stm32f4xx.h"
#include "FreeRTOS.h"
#include "task.h"
#include "semphr.h"

static SemaphoreHandle_t adc_done;
static volatile uint16_t adc_sample;

void ADC_IRQHandler(void) {
    BaseType_t hp = pdFALSE;
    adc_sample = (uint16_t)ADC1->DR;     /* DR read clears EOC */
    xSemaphoreGiveFromISR(adc_done, &hp);
    portYIELD_FROM_ISR(hp);
}

static void task_processor(void *arg) {
    (void)arg;
    NVIC_EnableIRQ(ADC_IRQn);     /* scheduler is already running */
    for (;;) {
        if (xSemaphoreTake(adc_done, pdMS_TO_TICKS(100)) == pdTRUE) {
            uint16_t latest = adc_sample;
            process_sample(latest);
        } else {
            log_warn("ADC timeout");
        }
    }
}

int main(void) {
    /* clock and ADC1 (EOCIE = 1) setup omitted */
    adc_done = xSemaphoreCreateBinary();
    configASSERT(adc_done != NULL);
    if (xTaskCreate(task_processor, "adc", configMINIMAL_STACK_SIZE * 2, NULL,
                    tskIDLE_PRIORITY + 2, NULL) != pdPASS) init_failed();
    NVIC_SetPriority(ADC_IRQn,
                     configMAX_SYSCALL_INTERRUPT_PRIORITY >> (8 - __NVIC_PRIO_BITS));
    NVIC_ClearPendingIRQ(ADC_IRQn);
    vTaskStartScheduler();
    for (;;) { }
}
```

태스크는 변환이 끝날 때까지 기다리므로 CPU를 쓰며 확인하는 반복문이 없습니다. `xSemaphoreGiveFromISR()`이 더 높은 우선순위의 태스크를 깨웠으면 `hp`가 `pdTRUE`가 되고, `portYIELD_FROM_ISR(hp)`가 전환을 요청합니다. 이 줄을 빼면 생기는 일은 [6-03](/blog/embedded/modern-recipes/part6-03-scheduler-internals#첫-번째로-볼-것-전환-요청)에 있습니다. 100 ms 안에 알림이 없으면 timeout 분기로 갑니다. ADC 변환을 시작하지 않은 채 돌리면 이 분기가 100 ms마다 실행됩니다.

이 구조가 남기는 것은 최신 샘플 하나입니다. 태스크가 늦으면 `adc_sample`도 다음 변환이 덮어씁니다. 모든 샘플이 필요하면 값을 큐로 보냅니다.

초기화에는 지킬 것이 셋 있습니다.

- **인터럽트는 태스크 안에서 켭니다.** semaphore를 만들기 전에 인터럽트가 오면 `adc_done`이 비어 있는 채로 give하게 됩니다. `init_failed()`는 만들지 못했을 때 멈추는 애플리케이션 함수입니다.
- **인터럽트 우선순위를 정합니다.** 정하지 않으면 리셋 값인 0, 곧 가장 급한 우선순위로 남습니다. FreeRTOS 함수를 부르는 인터럽트는 `configMAX_SYSCALL_INTERRUPT_PRIORITY`보다 급하면 안 됩니다. `configASSERT()`를 정의해 두었다면 커널이 여기서 멈춰 알려 줍니다([`port.c` 864행](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM4F/port.c#L864-L888)).
- **우선순위 값을 옮겨서 넘깁니다.** STM32F407은 8비트 가운데 위쪽 4비트만 쓰고, 이 설정값은 그 자리에 맞춰 적습니다. 예를 들어 `0x50`은 우선순위 5입니다. `NVIC_SetPriority()`는 5를 받아 스스로 자리를 옮기므로 오른쪽으로 4비트 밀어서 넘깁니다.

변환 완료 플래그(EOC, End Of Conversion)는 `ADC_DR`를 읽으면 지워집니다. `ADC1->SR &= ~ADC_SR_EOC`로 지우면 안 됩니다. 이 레지스터의 플래그는 0을 쓰면 지워지므로, 읽고 나서 쓰기 전에 새로 켜진 다른 플래그까지 함께 지웁니다([RM0090 Rev 22 13.13.1](https://www.st.com/resource/en/reference_manual/rm0090-stm32f405415-stm32f407417-stm32f427437-and-stm32f429439-advanced-armbased-32bit-mcus-stmicroelectronics.pdf)).

## 하나씩 세어야 할 때: counting semaphore

처음의 무선 장치에서 알림 한 번에 패킷 하나씩 처리하게 만들어 봅니다. 숫자가 버퍼에 든 패킷 수와 맞아야 합니다. 그래서 인터럽트는 무선 칩에서 패킷을 꺼내 링 버퍼에 **넣은 다음, 넣은 개수만큼만** 알립니다.

```c
#define RING_SLOTS 64u                        /* power of two */

static packet_t ring[RING_SLOTS];
static volatile uint32_t head, tail;          /* ISR writes head, task writes tail */
static volatile uint32_t ring_full, signal_lost;
static SemaphoreHandle_t pkt_count;

void RADIO_IRQHandler(void) {
    BaseType_t hp = pdFALSE;
    while (radio_has_packet()) {
        if (head - tail == RING_SLOTS) {      /* no room: drop it, no signal */
            radio_drop();
            ring_full++;
            continue;
        }
        radio_read(&ring[head % RING_SLOTS]); /* takes it out of the radio */
        head++;
        if (xSemaphoreGiveFromISR(pkt_count, &hp) != pdTRUE) signal_lost++;
    }
    portYIELD_FROM_ISR(hp);
}

static void task_parser(void *arg) {
    (void)arg;
    for (;;) {
        if (xSemaphoreTake(pkt_count, portMAX_DELAY) != pdTRUE) continue;
        parse_one(&ring[tail % RING_SLOTS]);  /* one packet per take */
        tail++;                               /* now the slot may be reused */
    }
}

/* in main(), before vTaskStartScheduler() */
pkt_count = xSemaphoreCreateCounting(RING_SLOTS, 0);   /* max = slots, initial = 0 */
```

상한은 링 버퍼의 칸 수와 같게 둡니다. 넣지 못한 패킷은 알리지 않으므로 숫자가 칸 수를 넘을 일이 없고, `signal_lost`는 0으로 남아야 합니다. 0이 아니면 상한이 칸 수보다 작거나 다른 코드도 give하고 있는 것입니다. 실제로 잃은 패킷은 `ring_full`이 셉니다. 이 값이 오르면 semaphore의 상한이 아니라 버퍼나 태스크의 속도를 봅니다.

> ⚠️ 무선 칩에 **쌓여 있는** 패킷 수만큼 give하면 같은 패킷을 두 번 셉니다. 세 개가 쌓여 3번 알렸는데, 태스크가 꺼내기 전에 하나가 더 와서 다시 인터럽트가 걸렸다고 합시다. 이번에 읽은 수는 4이므로 4번 더 알립니다. 패킷은 4개인데 알림은 7번이고, 태스크는 없는 패킷을 세 번 해석합니다. 위 코드는 셀 때마다 패킷을 꺼내므로 한 번만 셉니다.

무선 인터럽트의 우선순위를 정하고 켜는 코드는 생략했습니다. ADC 예제처럼 `task_parser()` 안에서 `for` 문 앞에 켭니다. 코어가 하나이고 넣는 쪽과 꺼내는 쪽이 하나씩일 때의 코드입니다. 새로 만든다면 저장과 알림을 함께 해 주는 큐가 더 간단합니다. 밀린 알림 수는 `uxSemaphoreGetCount()`로 읽습니다.

## 자원을 나눠 쓸 때: counting semaphore와 비트맵

DMA 채널 네 개를 여러 태스크가 나눠 쓴다면 숫자의 뜻이 바뀝니다. 일어난 일이 아니라 **남은 채널**을 셉니다. 그래서 4에서 시작하고, take가 빌리기, give가 돌려주기입니다. 다만 semaphore는 몇 개가 남았는지만 알고 어느 채널이 비었는지는 모릅니다. 채널 번호는 비트맵 `dma_busy`로 따로 관리합니다.

```c
#define DMA_CHANNELS 4

static SemaphoreHandle_t dma_slots;
static uint8_t dma_busy;                  /* bit n set: channel n in use */

static int alloc_dma_channel(void) {
    int ch = -1;
    taskENTER_CRITICAL();
    for (int i = 0; i < DMA_CHANNELS; i++) {
        if ((dma_busy & (1u << i)) == 0) {
            dma_busy |= (uint8_t)(1u << i);
            ch = i;
            break;
        }
    }
    taskEXIT_CRITICAL();
    return ch;
}

static void free_dma_channel(int ch) {
    taskENTER_CRITICAL();
    dma_busy &= (uint8_t)~(1u << ch);
    taskEXIT_CRITICAL();
}

static void task_xfer(void *arg) {
    for (;;) {
        if (xSemaphoreTake(dma_slots, portMAX_DELAY) != pdTRUE) continue;
        int ch = alloc_dma_channel();
        configASSERT(ch >= 0);
        start_transfer(ch);
        wait_complete(ch);
        free_dma_channel(ch);
        xSemaphoreGive(dma_slots);
    }
}

/* in main(), before vTaskStartScheduler() */
dma_slots = xSemaphoreCreateCounting(DMA_CHANNELS, DMA_CHANNELS);
```

네 채널이 모두 나가 있으면 다섯 번째 태스크는 take에서 기다립니다. 다음 세 가지를 지켜야 숫자와 비트맵이 어긋나지 않습니다.

- **채널을 비트맵에 돌려놓은 뒤 give합니다.** 거꾸로 하면 give로 깨어난 태스크가 아직 빈 채널을 찾지 못할 수 있습니다.
- **비트맵은 critical section 안에서 고칩니다.** 그동안에는 다른 태스크로 넘어가지 않습니다([6-03](/blog/embedded/modern-recipes/part6-03-scheduler-internals#critical-section은-인터럽트부터-늦춥니다)). semaphore는 네 태스크까지 동시에 들여보내므로 비트맵을 지켜 주지 않습니다.
- **전송이 실패해도 정확히 한 번 돌려줍니다.** 빠뜨리면 채널이 하나씩 줄고, 두 번 돌려주면 다른 태스크가 쓰는 채널이 비었다고 표시됩니다.

## Task notification — 받는 태스크가 하나일 때

받는 태스크가 정해져 있으면 semaphore 없이 그 태스크에 직접 알립니다. 버튼을 누르면 화면을 한 번 다시 그리는 예입니다.

```c
static TaskHandle_t btn_task;

void EXTI0_IRQHandler(void) {
    BaseType_t hp = pdFALSE;
    EXTI->PR = EXTI_PR_PR0;               /* rc_w1: write 1 to clear */
    vTaskNotifyGiveFromISR(btn_task, &hp);
    portYIELD_FROM_ISR(hp);
}

static void task_btn(void *arg) {
    (void)arg;
    NVIC_EnableIRQ(EXTI0_IRQn);    /* handle exists and scheduler is running */
    for (;;) {
        ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
        redraw_screen();
    }
}

int main(void) {
    /* clock, GPIO and EXTI0 line setup omitted */
    if (xTaskCreate(task_btn, "btn", configMINIMAL_STACK_SIZE, NULL,
                    tskIDLE_PRIORITY + 2, &btn_task) != pdPASS) init_failed();
    NVIC_SetPriority(EXTI0_IRQn,
                     configMAX_SYSCALL_INTERRUPT_PRIORITY >> (8 - __NVIC_PRIO_BITS));
    NVIC_ClearPendingIRQ(EXTI0_IRQn);
    vTaskStartScheduler();
    for (;;) { }
}
```

`ulTaskNotifyTake()`의 첫 인자가 횟수를 다루는 방법을 정합니다([`task.h` 3172행](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/task.h#L3172-L3177)).

| 첫 인자 | 받은 뒤의 숫자 | 비슷한 것 | 쓰는 곳 |
|---|---|---|---|
| `pdTRUE` | 0으로 지움 | binary semaphore | 여러 번을 한 번으로 합쳐도 될 때 |
| `pdFALSE` | 1 줄임 | counting semaphore | 한 번에 하나씩 처리할 때 |

위 코드는 `pdTRUE`라서 빠르게 세 번 눌러도 태스크가 아직 실행되지 못했다면 한 번만 그립니다. 반환값은 지우기 전의 숫자입니다. 횟수가 필요하면 그만큼 되풀이해도 됩니다.

`btn_task`가 비어 있을 때 인터럽트가 오면 `vTaskNotifyGiveFromISR()`의 `configASSERT()`에 걸립니다([`tasks.c` 8219행](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L8219)). 그래서 여기서도 인터럽트는 태스크 안에서 켭니다.

semaphore 객체만큼 메모리를 아끼지만 notification으로는 못 하는 일이 있습니다.

- **여러 태스크가 함께 기다리기.** 숫자가 태스크 하나의 TCB에 있으므로 DMA 채널 같은 자원 풀에는 쓸 수 없습니다.
- **받는 태스크를 모른 채 알리기.** 알리는 함수가 태스크 핸들을 요구합니다. semaphore를 쓰면 처리하는 태스크를 바꿔도 드라이버 코드는 그대로입니다.
- **인터럽트에서 받기.** notification을 받는 함수는 태스크용뿐입니다. semaphore에는 기다리지 않는 `xSemaphoreTakeFromISR()`이 있어, 인터럽트가 자원 풀에서 하나를 가져갈 때 쓸 수 있습니다([`semphr.h` 656행](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/semphr.h#L656-L675)).
- **종류가 다른 알림을 따로 세기.** 기본 설정에서는 태스크마다 숫자가 하나라 섞입니다. `configTASK_NOTIFICATION_ARRAY_ENTRIES`를 늘려 index를 나누거나 semaphore를 따로 만듭니다. stream buffer도 기본으로 같은 숫자의 자리를 쓰므로, 한 태스크에서 함께 쓸 때도 index를 나눕니다.
- **상한을 넘었는지 알기.** 바로 다음 절에서 봅니다.

## 상한에 닿으면

숫자를 세는 두 방법도 끝이 있고, 끝에서 하는 일이 다릅니다. 상한이 2인 counting semaphore에 세 번 give하고, notification은 32비트 최댓값으로 맞춘 뒤 한 번 더 알렸습니다.

```text
counting max=2: give=1,1,0 count=2
notify max+1: take=0
```

counting semaphore는 세 번째 give를 거절하고 앞의 둘을 지킵니다. 거절했다는 것은 반환값으로 알 수 있습니다. notification은 상한을 검사하지 않고 1을 더하므로([`tasks.c` 8252행](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L8252)) 조용히 0으로 돌아갑니다. 쌓인 알림이 한꺼번에 사라지는데 아무 표시가 없습니다.

32비트가 넘칠 만큼 밀리는 일은 드뭅니다. 더 흔한 문제는 태스크가 따라가지 못해 계속 밀리는데 아무도 모르는 것입니다. 버퍼 없이 횟수만 셀 때 counting semaphore라면, 상한을 "여기까지 밀리면 이상하다"는 수로 잡고 실패한 give를 세어 둡니다. notification을 골랐다면 `ulTaskNotifyTake()`의 반환값을 봅니다. 반환값은 줄이거나 지우기 전의 숫자라 그때까지 밀린 횟수입니다.

<details>
<summary>counter_boundary.c</summary>

`evcount.c`와 같은 폴더에서 `sh run.sh counter_boundary.c`로 실행합니다. 카운터의 동작만 보면 되므로 인터럽트 없이 태스크에서 알립니다.

```c
/* counter_boundary.c: compare saturation and notification wrap. */
#include "FreeRTOS.h"
#include "task.h"
#include "semphr.h"
extern void pr(const char *, ...);
extern void hosted_exit(int);

static void check(void *arg) {
    (void)arg;
    SemaphoreHandle_t s = xSemaphoreCreateCounting(2, 0);
    if (!s) hosted_exit(2);
    BaseType_t a = xSemaphoreGive(s);
    BaseType_t b = xSemaphoreGive(s);
    BaseType_t c = xSemaphoreGive(s);
    pr("counting max=2: give=%u,%u,%u count=%u\n",
       (unsigned)a, (unsigned)b, (unsigned)c,
       (unsigned)uxSemaphoreGetCount(s));
    TaskHandle_t self = xTaskGetCurrentTaskHandle();
    (void)xTaskNotify(self, UINT32_MAX, eSetValueWithOverwrite);
    (void)xTaskNotifyGive(self);
    pr("notify max+1: take=%u\n", (unsigned)ulTaskNotifyTake(pdFALSE, 0));
    hosted_exit(0);
}

int main(void) {
    if (xTaskCreate(check, "limit", 256, NULL, 2, NULL) != pdPASS) hosted_exit(2);
    vTaskStartScheduler();
    hosted_exit(3);
    return 3;
}
```

</details>

## 자주 보는 함정

> ⚠️ 인터럽트에서 `FromISR`이 없는 함수를 부름

```c
void EXTI1_IRQHandler(void) {
    xSemaphoreGive(sem);    /* task-only macro called from an ISR */
}
```

컴파일은 되지만 인터럽트에서 쓰면 안 되는 함수입니다([`semphr.h` 407행](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/semphr.h#L407-L408)). GCC `ARM_CM4F` port에서는 `configASSERT()`를 정의해 두었다면 이 함수가 거치는 `vPortEnterCritical()`에서 멈춥니다([`port.c` 480행](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM4F/port.c#L480-L488)). 정의하지 않으면 아무 표시 없이 지나갈 수 있으므로 개발 중에는 꼭 켜 둡니다.

> ⚠️ 처음 값을 거꾸로 넣음

```c
pkt_count = xSemaphoreCreateCounting(64, 64);   /* starts with 64 phantom packets */
```

일어난 일을 셀 때는 0에서, 남은 자원을 셀 때는 상한에서 시작합니다([`semphr.h` 970행](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/semphr.h#L970-L990)). 위처럼 만들면 패킷이 하나도 오지 않았는데 태스크가 `parse_one()`을 64번 부릅니다. 반대로 DMA 채널을 0에서 시작하면 처음 돌려줄 태스크가 없어 모두 영원히 기다립니다.

## 정리

알림이 사라진 것 같을 때는 버퍼에 남은 개수와 semaphore의 숫자를 나란히 봅니다.

- **버퍼에는 있는데 숫자가 0이고 태스크가 자고 있으면** 알림이 합쳐졌습니다. 버퍼가 빌 때까지 처리하거나, 숫자를 세는 것으로 바꿉니다.
- **버퍼는 비었는데 숫자가 남아 있으면** 너무 많이 알렸습니다. 쌓인 수를 다시 세고 있지 않은지, 처음 값이 0인지 봅니다.
- **give가 실패하고 있으면** 횟수를 셀 때는 알림을 잃었다는 뜻입니다. binary에서는 이미 알렸다는 뜻이라, 깨어난 태스크가 버퍼가 빌 때까지 처리한다면 괜찮습니다. 한 번에 하나만 처리한다면 처음의 무선 장치처럼 밀립니다.

다음 편은 [6-05 Mutex 활용](/blog/embedded/modern-recipes/part6-05-mutex-usage)입니다. 알리는 것이 아니라 공유 데이터를 지킬 때 쓰는 도구이고, 우선순위 상속과 재귀 잠금의 조건을 다룹니다.

## 관련 항목

- [PRTOS 1-07: Semaphore 개념 분해](/blog/embedded/rtos/practical-internals/part1-07-semaphore) — 밀린 데이터가 다음 알림이 와야 처리되는 증상을 줄 단위로 따라갑니다.
- [PRTOS 3-02: Semaphore 내부 구현 추적](/blog/embedded/rtos/practical-internals/part3-02-semaphore-impl) — 확인하고 잠드는 사이에 온 알림을 커널이 지키는 순서를 봅니다.
- [6-06: Queue 활용](/blog/embedded/modern-recipes/part6-06-queue-usage) — 알림과 함께 데이터를 전달합니다.
- [6-07: Event Group 활용](/blog/embedded/modern-recipes/part6-07-event-group) — 여러 조건을 비트로 기다립니다.
- [6-09: ISR-Safe API 설계](/blog/embedded/modern-recipes/part6-09-isr-api) — ISR과 태스크가 함께 쓰는 변수를 나누거나 보호합니다.
