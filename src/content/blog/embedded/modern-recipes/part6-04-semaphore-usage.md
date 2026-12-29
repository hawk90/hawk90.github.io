---
title: "FreeRTOS Semaphore 선택 — Binary·Counting·알림 포화"
slug: "embedded/modern-recipes/part6-04-semaphore-usage"
date: 2026-04-15T09:03:00
description: "Binary semaphore signaling, counting semaphore resource pool, ISR-to-task wake-up 패턴과 task notification과의 선택 기준을 FreeRTOS V11.2.0 소스로 정리합니다."
series: "Modern Embedded Recipes"
seriesOrder: 66
tags: [recipes, rtos, semaphore]
topics: ["embedded"]
---

## 한 줄 요약

> **"Semaphore는 count를 가진 신호입니다."** Binary는 0과 1, counting은 0부터 max까지 셉니다. 인터럽트에서 태스크로 알릴 때는 `xSemaphoreGiveFromISR()`를 쓰고, 받는 태스크가 하나로 정해져 있으면 태스크 notification이 더 가볍습니다.

## 어떤 상황에서 쓰나

ADC 변환 완료나 무선 패킷 수신을 ISR에서 태스크로 넘기는 코드, 그리고 DMA 채널 4개처럼 개수가 정해진 자원을 여러 태스크가 나눠 쓰는 코드를 FreeRTOS로 짤 때 읽는 글입니다. 이 글이 답하는 질문은 셋입니다. Binary·counting semaphore·태스크 notification 중 무엇을 고르는가, 각각 어디서 event를 잃는가, ISR 쪽 실수가 어떻게 드러나는가입니다.

태스크와 스케줄러의 동작은 [6-03](/blog/embedded/modern-recipes/part6-03-scheduler-internals)을 전제로 합니다. ISR에서 호출할 함수의 설계 원칙은 [6-09](/blog/embedded/modern-recipes/part6-09-isr-api)에서 이어집니다. 코드는 STM32F407(CMSIS device header)과 FreeRTOS-Kernel V11.2.0의 GCC `ARM_CM4F` port를 기준으로 하고, API 이름과 동작은 V11.2.0의 [`semphr.h`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/semphr.h)와 [`tasks.c`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c)를 따릅니다. `process_sample()`·`pending_packets()`처럼 정의를 보이지 않은 함수는 애플리케이션 쪽 함수입니다.

## 핵심 개념

Take는 카운터가 0보다 크면 하나 줄이고, 0이면 timeout까지 block 합니다. Give는 카운터를 하나 늘리고 기다리는 태스크를 깨웁니다. 기다리는 태스크는 event list에 우선순위 순서로 들어가고 give는 그 맨 앞을 깨우므로, 여러 태스크가 같은 semaphore를 기다리면 우선순위가 가장 높은 대기 태스크를 먼저 깨웁니다. 깨운 태스크가 실제로 실행돼 take하는 시점은 스케줄링에 따릅니다([tasks.c L5306-5317](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L5306-L5317), [L5417](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L5417)).

Binary semaphore는 take 한 쪽이 돌려줄 필요가 없어서 한 태스크·ISR이 계속 give 하고 다른 태스크가 계속 take 하는 구조를 전제로 하며, 그래서 우선순위 상속을 쓰지 않습니다([semphr.h L136-141](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/semphr.h#L136-L141)). 공유 자원 보호에는 우선순위 상속을 쓰는 mutex를 쓰고, mutex는 ISR에서 쓸 수 없습니다([L699-703](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/semphr.h#L699-L703)).

## 코드 / 실제 사용 예

### Binary semaphore — ISR signaling

ADC의 최신 값만 필요하면 샘플 한 칸과 binary semaphore로 시작할 수 있습니다. 아래 코드는 폴링을 없애는 대신 중간 샘플을 합치는 선택을 보여 줍니다.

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

이 예제는 **최신 샘플 하나만 처리하는 구조**입니다. binary semaphore는 이미 1이면 추가 give를 합치고, `adc_sample`도 다음 변환이 덮어씁니다. take 뒤에 읽은 값은 가장 최근 값이지 각 변환과 일대일로 대응하는 값이 아닙니다. 모든 샘플을 보존하려면 값이나 버퍼 인덱스를 큐로 보내야 합니다.

태스크는 ISR이 give할 때까지 block하므로 폴링 루프가 없습니다. 100 ms 안에 give가 없으면 `xSemaphoreTake()`가 `pdFALSE`를 돌려주어 timeout 분기로 가므로, ADC 변환을 시작하지 않은 채 돌리면 이 분기가 100 ms마다 찍힙니다. `xSemaphoreGiveFromISR()`이 더 높은 우선순위의 태스크를 깨웠으면 `hp`가 `pdTRUE`가 되고, ISR을 나가기 전에 `portYIELD_FROM_ISR(hp)`로 context switch를 요청합니다([semphr.h L570-574](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/semphr.h#L570-L574)).

`init_failed()`는 초기화 실패를 처리하는 애플리케이션 함수입니다. 객체와 태스크를 만든 뒤 스케줄러가 실행된 태스크 안에서 IRQ를 켭니다. 인터럽트를 먼저 켜면 유효한 대상 없이 ISR용 API가 호출될 수 있습니다.

ISR은 `ADC_SR`를 건드리지 않고 `ADC_DR`를 읽어 EOC(End Of Conversion, 변환 완료) 플래그를 지웁니다. `ADC_SR`의 플래그는 0을 써서 지우는 `rc_w0` 속성이므로 `ADC1->SR &= ~ADC_SR_EOC`처럼 read-modify-write로 지우면 읽은 뒤에 새로 설정된 다른 변환 상태 플래그까지 0으로 써서 지웁니다([RM0090 Rev 22 13.13.1](https://www.st.com/resource/en/reference_manual/rm0090-stm32f405415-stm32f407417-stm32f427437-and-stm32f429439-advanced-armbased-32bit-mcus-stmicroelectronics.pdf)).

`NVIC_SetPriority()` 줄을 빼면 ADC 인터럽트가 리셋 기본값인 우선순위 0으로 남습니다. `configASSERT()`를 정의해 두었으면 `ARM_CM4F` port는 `*FromISR` API가 `configMAX_SYSCALL_INTERRUPT_PRIORITY`보다 높은 우선순위의 ISR에서 불릴 때 멈추고, 주석은 우선순위 0이 언제나 이 조건에 걸린다고 적습니다([port.c L864-888](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM4F/port.c#L864-L888)). `NVIC_SetPriority()`는 넘긴 값을 `8 - __NVIC_PRIO_BITS`만큼 왼쪽으로 밀어 넣으므로, shift 된 형태로 정의하는 `configMAX_SYSCALL_INTERRUPT_PRIORITY`를 같은 만큼 오른쪽으로 밀어 넘깁니다.

### Counting semaphore — 자원 풀

채널 네 개를 공유할 때는 남은 개수와 빈 채널의 번호가 모두 필요합니다. semaphore는 개수를, 비트맵은 번호를 관리합니다.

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

자원이 모두 사용 중이면 take에서 block 합니다. Semaphore는 남은 개수만 셀 뿐 어느 채널이 비었는지는 모르므로, 어느 채널인지는 `dma_busy` 비트맵이 정하고 그 갱신은 critical section 안에서 합니다. semaphore와 비트맵을 이 코드만 관리하고, 전송 실패 경로도 채널과 permit을 정확히 한 번 반환한다는 조건에서 `alloc_dma_channel()`은 빈 채널을 찾습니다. semaphore는 비트맵 자체의 동시 접근을 보호하지 않으므로 critical section도 필요합니다. Channel을 돌려준 뒤에 give 하는 순서도 지켜야 합니다. 거꾸로 하면 give로 깨어난 태스크가 비트맵에서 아직 빈 채널을 찾지 못할 수 있습니다.

### Counting semaphore — event 카운터

수신 건수를 하나씩 소비하려면 초기값을 0으로 둡니다. 아래 알림 카운터는 패킷의 실제 저장소와 별개입니다.

```c
static SemaphoreHandle_t pkt_count;
static volatile uint32_t pkt_signal_full;

void RADIO_IRQHandler(void) {
    BaseType_t hp = pdFALSE;
    for (int n = pending_packets(); n > 0; n--) {
        if (xSemaphoreGiveFromISR(pkt_count, &hp) != pdTRUE)
            pkt_signal_full++;
    }
    portYIELD_FROM_ISR(hp);
}

static void task_parser(void *arg) {
    for (;;) {
        xSemaphoreTake(pkt_count, portMAX_DELAY);   /* one packet */
        parse_one();
    }
}

/* in main(), before vTaskStartScheduler() */
pkt_count = xSemaphoreCreateCounting(64, 0);       /* max = 64, initial = 0 */
```

`semphr.h`는 event 카운터 용도에서 카운터가 "일어난 event 수와 처리한 수의 차이"라고 적습니다([L970-990](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/semphr.h#L970-L990)). 그래서 max는 parser 태스크가 밀린 동안 쌓일 수 있는 최대 패킷 수 이상이어야 합니다. Count가 이미 max인 64일 때의 `xSemaphoreGiveFromISR()`은 `errQUEUE_FULL`을 돌려주고 그 알림은 셈에서 빠지므로([semphr.h L576](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/semphr.h#L576)), 위 코드는 실패 횟수를 `pkt_signal_full`에 기록합니다.

이 값은 알림 카운터의 포화 횟수이며 실제 패킷 손실량과 같지는 않습니다. 패킷 데이터는 별도 수신 FIFO나 버퍼가 보관해야 하고, 포화 뒤 남은 데이터를 누가 다시 알릴지도 정해야 합니다. 카운터만 늘려서는 데이터 저장 공간이 늘어나지 않습니다.

현재 알림 카운터는 `uxSemaphoreGetCount()`로 읽을 수 있습니다([L1165-1177](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/semphr.h#L1165-L1177)).

Binary semaphore로 같은 일을 하면 이미 1일 때의 give가 실패해 카운터가 1에 머무르므로, 두 번 들어온 event가 한 번으로 줄어듭니다.

### Task notification — 받는 태스크가 하나일 때

받는 태스크가 정해져 있으면 별도 semaphore 대신 그 태스크에 직접 알릴 수 있습니다. 버튼 처리를 한 번만 예약하는 예제입니다.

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
        handle_button();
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

`ulTaskNotifyTake()`의 첫 인자가 `pdTRUE`면 깨어날 때 값을 0으로 지워 binary semaphore처럼, `pdFALSE`면 하나씩 줄여 counting semaphore처럼 동작합니다([task.h L3172-3177](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/task.h#L3172-L3177)). `pdTRUE`는 누적 값을 반환한 뒤 0으로 지웁니다. 위 코드는 반환된 횟수를 버리고 버튼 처리를 한 번 하므로 연속 입력을 합치는 정책입니다. 횟수를 모두 처리하려면 반환값만큼 처리하거나 `pdFALSE`로 하나씩 소비합니다. `btn_task`는 `xTaskCreate()`가 채우며 IRQ는 태스크가 시작된 뒤 켭니다. `btn_task`가 NULL인 채로 ISR이 돌면 `vTaskNotifyGiveFromISR()` 안의 `configASSERT( xTaskToNotify )`에 걸립니다([tasks.c L8219](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L8219)).

태스크 notification은 값을 받는 태스크의 TCB(Task Control Block, 태스크 제어 정보)에 있는 카운터와 상태를 이용합니다. 별도 semaphore 객체를 만들지 않으므로 그 객체의 메모리는 절약되지만, notification 배열의 값과 상태도 TCB 공간을 차지합니다([tasks.c](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c)). 과거 버전의 속도 비교율을 V11.2.0의 보드 성능으로 옮기지는 않습니다.

대신 notification이 하지 못하는 일이 있고, 이것이 semaphore를 남겨 두는 이유입니다.

- **받는 태스크가 여럿.** 같은 문서가 드는 제약입니다. 위 DMA 풀처럼 여러 태스크가 같은 자원을 기다리는 구조는 semaphore의 event list가 맡습니다.
- **보내는 쪽이 받는 태스크를 모름.** `vTaskNotifyGiveFromISR()`은 태스크 handle을, `xSemaphoreGiveFromISR()`은 semaphore handle을 받습니다. Semaphore를 쓰면 드라이버는 어느 태스크가 처리하는지 몰라도 되고, 처리 태스크를 바꿔도 ISR 코드는 그대로입니다.
- **ISR이 받는 쪽.** Notification을 받는 함수는 태스크용뿐이고 `FromISR` 변종이 없습니다. `xSemaphoreTakeFromISR()`은 있지만 block time 인자가 없어 카운터가 0이면 바로 `pdFALSE`를 돌려주고, `semphr.h`는 이것이 ISR이 자원 풀에서 하나를 가져갈 때 정도에만 쓸모 있다고 적습니다([L656-675](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/semphr.h#L656-L675)).
- **넘침 감지.** `vTaskNotifyGiveFromISR()`은 notification 값을 상한 검사 없이 하나 올립니다([tasks.c L8252](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L8252)). 32비트 카운터가 넘치면 0으로 돌아가므로 무제한 횟수 저장소는 아닙니다. Counting semaphore는 max에서 `errQUEUE_FULL`을 돌려주므로 위 `pkt_signal_full`처럼 실패한 알림 수를 셀 수 있습니다.

## 측정 — 한 번에 여러 event가 들어올 때

한 인터럽트에서 알림 세 개가 연달아 오면, 카운터가 이 횟수를 보존하는지 비교합니다. [실행 스크립트](https://github.com/hawk90/hawk90.github.io/blob/main/scripts/verify-modern-recipes-rtos-ipc.mjs)는 아래 application 코드를 추출하고 공통 설정·시작 코드·UART 보조 코드를 함께 생성합니다. STM32 레지스터 예제는 보드 구성의 발췌이며, 아래 결과는 CMSDK TIMER0으로 실행한 알림 동작의 결과입니다. 실행 환경은 [6-01](/blog/embedded/modern-recipes/part6-01-rtos-decision)과 같습니다(FreeRTOS V11.2.0 `ARM_CM3` port, QEMU 11.1.4 `mps2-an385` `-icount shift=5`). 위 코드의 STM32F407 `ADC_IRQHandler`·`EXTI0_IRQHandler` 대신 `mps2-an385`의 CMSDK TIMER0(10 ms 주기, IRQ 8)을 쓰고, 인터럽트 한 번에 event 3개를 give하는 일을 10번 합니다. 받는 태스크는 1 tick씩 기다리며 150 tick 동안 받습니다.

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

static SemaphoreHandle_t sem;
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

```bash
ARM_TOOLCHAIN_BIN=/path/to/arm-gnu-toolchain/bin \
FREERTOS_KERNEL_DIR=/path/to/FreeRTOS-Kernel-11.2.0 \
MODERN_IPC_WORK=/tmp/modern-ipc \
node scripts/verify-modern-recipes-rtos-ipc.mjs
```

```text
binary  : events sent 30, give failed 20, taken 10
counting: events sent 30, give failed 0, taken 30
notify  : events sent 30, give failed 0, taken 30
```

binary semaphore는 한 인터럽트의 세 give 가운데 첫 번째만 성공해 30개 중 10개만 받았고, 나머지 20번의 give는 `pdFALSE`였습니다. counting semaphore(max 64)와 `ulTaskNotifyTake(pdFALSE, …)`로 하나씩 줄이는 notification은 30개를 모두 받았습니다.

### 포화와 wrap은 실패 방식이 다릅니다

카운터에 상한이 있다는 것과 넘칠 때 실패를 알려 준다는 것은 다릅니다. 아래 예제는 counting semaphore의 상한을 2로 두고 세 번 give합니다. notification은 32비트 최댓값으로 설정한 뒤 한 번 증가시킵니다. 실제 ADC나 무선 장치 없이 V11.2.0의 카운터 동작을 비교하는 태스크 문맥 시험입니다.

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

같은 실행 명령에서 이 파일도 빌드하며 결과는 다음과 같습니다.

```text
counting max=2: give=1,1,0 count=2
notify max+1: take=0
```

counting semaphore는 세 번째 give를 거절하고 기존 두 알림을 유지합니다. notification 증가 연산은 이 경계에서 0으로 돌아갑니다([tasks.c의 notification 구현](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c)). 따라서 상한 도달을 감지해야 하면 counting semaphore의 실패 반환이 유용합니다. notification을 선택할 때는 소비자가 최대 몇 건까지 밀릴 수 있는지와 한 번에 카운터를 지울지, 하나씩 소비할지를 함께 정합니다. 이 결과는 데이터 버퍼의 손실 여부를 측정한 것이 아닙니다.

## 자주 보는 함정

> `*FromISR` 변종을 빼먹음

```c
void EXTI1_IRQHandler(void) {
    xSemaphoreGive(sem);    /* task-only macro called from an ISR */
}
```

`xSemaphoreGive()`는 ISR에서 쓰면 안 된다고 명시되어 있지만([semphr.h L407-408](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/semphr.h#L407-L408)), 컴파일은 그대로 됩니다. GCC `ARM_CM4F` port에서는 이 macro가 거치는 `vPortEnterCritical()`이 interrupt 문맥에서 불리면 `configASSERT`에 걸리게 되어 있으므로([port.c L480-488](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM4F/port.c#L480-L488)), `configASSERT()`를 정의해 두어야 이 실수가 실행 중에 드러납니다.

> Event 카운터의 초기값을 max로

```c
pkt_count = xSemaphoreCreateCounting(64, 64);   /* starts with 64 phantom events */
```

`semphr.h`는 event 카운터 용도면 initial을 0, 자원 풀 용도면 max와 같게 두는 것이 바람직하다고 적습니다([L970-990](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/semphr.h#L970-L990)). 위처럼 만들면 태스크가 아무 패킷도 오지 않았는데 `parse_one()`을 64번 부릅니다. 거꾸로 DMA 풀을 initial 0으로 만들면 처음 give 하는 쪽이 없으므로 take가 한 번도 성공하지 못합니다.

## 정리 — 무엇을 고르나

| 상황 | 고를 것 | 근거 |
|------|---------|------|
| ISR → 태스크 하나, 횟수는 상관없음 | Task notification, `ulTaskNotifyTake(pdTRUE, …)` | 따로 만드는 객체가 없음 |
| ISR → 태스크 하나, 횟수를 셈 | Counting semaphore, initial 0 | max에서 `errQUEUE_FULL`로 실패한 알림을 셀 수 있음 |
| 받는 태스크가 여럿이거나 보내는 쪽이 받는 태스크를 모름 | Binary·counting semaphore | Notification은 태스크 handle을 지정함 |
| N개 자원을 여러 태스크가 나눠 씀 | Counting semaphore, initial = max + 자원 비트맵 | Semaphore는 남은 개수만 세고, 어느 자원인지는 비트맵이 정함 |
| 공유 자원을 한 번에 한 태스크만 씀 | Mutex ([6-05](/blog/embedded/modern-recipes/part6-05-mutex-usage)) | Binary semaphore에는 우선순위 상속이 없음([6-10](/blog/embedded/modern-recipes/part6-10-priority-inversion)) |

다음 편은 **Mutex 활용**입니다. 우선순위 상속과 재귀 잠금의 사용 조건을 다룹니다.

## 관련 항목

- [PRTOS 1-07: Semaphore 개념 분해](/blog/embedded/rtos/practical-internals/part1-07-semaphore) — binary·counting의 기본 계약을 구분합니다.
- [PRTOS 3-02: Semaphore 내부 구현 추적](/blog/embedded/rtos/practical-internals/part3-02-semaphore-impl) — 확인하고 잠드는 사이에 온 신호를 커널이 지키는 순서를 실행으로 확인합니다.
- [6-05: Mutex 활용](/blog/embedded/modern-recipes/part6-05-mutex-usage) — 자원 보호에 필요한 소유권과 우선순위 상속을 다룹니다.
- [6-06: Queue 활용](/blog/embedded/modern-recipes/part6-06-queue-usage) — 알림과 함께 데이터를 전달하는 방법을 다룹니다.
- [6-07: Event Group 활용](/blog/embedded/modern-recipes/part6-07-event-group) — 여러 조건을 비트로 기다리는 방법을 다룹니다.
- [6-09: ISR-Safe API 설계](/blog/embedded/modern-recipes/part6-09-isr-api) — ISR과 태스크가 함께 쓰는 변수를 나누거나 보호하고, ISR에서 부를 수 있는 함수를 고릅니다.
