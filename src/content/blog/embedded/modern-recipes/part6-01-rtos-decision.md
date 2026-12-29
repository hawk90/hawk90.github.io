---
title: "RTOS 도입 결정 분석 — Super Loop vs RTOS 트레이드오프"
slug: "embedded/modern-recipes/part6-01-rtos-decision"
date: 2026-04-15T09:00:00
description: "센서 기록 보드에 통신 모듈을 더하며 super-loop, state machine, FreeRTOS를 비교합니다. 기다리는 절차의 수, flash·RAM 비용, 새로 생기는 고장으로 도입을 정합니다."
series: "Modern Embedded Recipes"
seriesOrder: 63
tags: [recipes, rtos, design]
topics: ["embedded"]
---

## 한 줄 요약

> **"일이 많다고 RTOS가 필요한 것은 아닙니다. 순서 중간에 기다려야 하는 절차가 여럿 겹칠 때 필요합니다."** 기다림을 상태 변수로 관리하는 수고가 task마다 드는 stack과 새로 생기는 고장보다 커졌는지 보고 정합니다.

## 어떤 상황에서 쓰나

가속도 센서를 10 ms마다 읽어 SPI로 연결한 외부 flash에 저장하는 보드가 있습니다. main loop 하나로 잘 돌고 있는데, 저장한 기록을 통신 모듈로 올리는 기능이 추가됐습니다. 통신 모듈은 명령을 보내고 응답을 받은 뒤에야 다음 명령을 보낼 수 있습니다. 이 시점에 RTOS를 넣어야 할까요?

이 글은 같은 보드를 세 가지 구조로 짜 보고, FreeRTOS를 넣을 때 flash와 RAM이 얼마나 더 드는지 빌드해서 셉니다. 걸리는 시간은 비교를 위해 가정한 값입니다.

| 일 | 시작 신호 | CPU가 하는 일 | 기다리는 시간 |
|---|---|---:|---:|
| 가속도 읽기 | 10 ms마다 | 0.2 ms | 없음 |
| flash sector 지우고 쓰기 | 버퍼가 찼을 때 | 1 ms | 50 ms |
| 통신 모듈에 올리기 | 1분마다 | 명령마다 1 ms | 응답마다 최대 1초 |

측정에는 FreeRTOS-Kernel V11.2.0의 `ARM_CM3` 포트와 `heap_4`, Arm GNU Toolchain 14.2.Rel1(GCC 14.2.1) `-O2`, QEMU 11.1.4 `mps2-an385`(Cortex-M3) `-icount shift=5`를 썼습니다. QEMU의 시간은 실제 보드의 시간이 아닙니다.

## 같은 보드를 세 가지로 짜 보기

발췌 코드의 `read_accel()`, `modem_send()` 같은 함수는 애플리케이션이 채울 자리입니다.

### 1. Super-loop

할 일이 있는지 차례로 확인하고, 있으면 처리합니다.

```c
int main(void) {
    hw_init();
    for (;;) {
        if (accel_due())         read_accel();       /* every 10 ms */
        if (buffer_full())       flash_write();      /* waits 50 ms */
        if (upload_requested())  upload_log();       /* waits up to 1 s per reply */
    }
}
```

한 함수가 돌아와야 다음 함수가 시작합니다. `flash_write()`가 지우기가 끝날 때까지 안에서 기다리면 그동안 제시간에 해야 할 가속도 읽기를 다섯 번 놓칩니다. `upload_log()`가 응답을 1초 기다리면 백 번입니다. CPU는 그 시간에 아무 계산도 하지 않습니다. 모자란 것은 CPU 성능이 아니라 기다리는 동안 다른 일을 할 방법입니다. 아래 그림의 위쪽이 이 상황이고, 아래쪽은 다음 두 구조가 만들려는 모습입니다.

![flash 함수가 지우기를 기다리면 10 ms부터 50 ms까지 가속도 읽기 다섯 번을 놓침. 시작만 시키고 돌아오면 외부 flash가 50 ms 동안 지우는 사이에도 10 ms마다 가속도를 읽음](/images/blog/modern-recipes/diagrams/part6-01-wait-timeline.svg)

아래쪽은 외부 flash라서 가능합니다. STM32F405/407의 내부 flash에 기록한다면 지우는 동안 flash를 읽으려 할 때 버스가 멈춥니다. 코드도 flash에서 읽으므로 CPU가 통째로 서고, 어떤 구조로 짜도 그 시간에는 가속도를 읽지 못합니다([4-13](/blog/embedded/modern-recipes/part4-13-flash-programming)).

ISR과 이 loop가 flag나 카운터를 함께 고치면 신호를 잃을 수 있습니다. 나누는 방법은 [6-09](/blog/embedded/modern-recipes/part6-09-isr-api)에서 다룹니다. 할 일이 없을 때 `WFI`로 재우려면 확인과 잠들기 사이에 인터럽트가 들어오는 경우도 막아야 합니다([8-11](/blog/embedded/modern-recipes/part8-11-power-optimization)).

### 2. State machine

기다리지 않고, 어디까지 했는지만 적어 두고 바로 돌아옵니다. flash는 "지우는 중" 상태 하나면 됩니다. 통신 모듈은 응답이 없으면 처음 보낸 것까지 모두 세 번 시도해야 하므로 이렇게 됩니다.

```c
typedef enum { M_IDLE, M_WAIT_READY, M_WAIT_NETWORK } modem_state_t;
static modem_state_t state = M_IDLE;
static uint32_t sent_at;
static unsigned tries;

static void ask(const char *cmd, modem_state_t next) {
    (void)modem_replied();                    /* reads and clears: drop a late reply */
    modem_send(cmd);
    sent_at = now_ms();
    state = next;
}

void modem_poll(void) {                       /* called on every loop pass */
    bool late = now_ms() - sent_at >= 1000u;
    switch (state) {
    case M_IDLE:
        if (upload_requested()) { tries = 1; ask(CMD_READY, M_WAIT_READY); }
        break;
    case M_WAIT_READY:
        if (modem_replied())  { tries = 1; ask(CMD_NETWORK, M_WAIT_NETWORK); }
        else if (late)        { if (tries++ < 3) ask(CMD_READY, M_WAIT_READY); else state = M_IDLE; }
        break;
    case M_WAIT_NETWORK:
        if (modem_replied())  { start_upload(); state = M_IDLE; }
        else if (late)        { if (tries++ < 3) ask(CMD_NETWORK, M_WAIT_NETWORK); else state = M_IDLE; }
        break;
    }
}
```

이제 응답을 기다리는 동안에도 가속도를 읽습니다. 추가로 쓰는 RAM은 변수 셋뿐입니다. 대신 기다리는 곳마다 상태가 하나씩 생기고, 다음에 이어서 쓸 값은 모두 `static` 변수로 옮겨야 합니다. 명령이 두 개일 때는 읽을 만합니다. 명령이 열 개로 늘고 응답에 따라 순서가 갈리면, "준비 확인 다음에 망 확인"이라는 원래 순서를 코드에서 찾기 어려워집니다.

### 3. RTOS

같은 절차를 task로 쓰면 순서가 그대로 보입니다. `modem_wait()`는 응답 인터럽트가 주는 semaphore를 최대 1초 기다립니다.

```c
static bool ask(const char *cmd) {
    for (int i = 0; i < 3; i++) {                           /* three attempts in total */
        (void)modem_wait(0);                                /* drop a late reply */
        modem_send(cmd);
        if (modem_wait(pdMS_TO_TICKS(1000))) return true;   /* other tasks run meanwhile */
    }
    return false;
}

void task_modem(void *arg) {
    (void)arg;
    for (;;) {
        xSemaphoreTake(upload_req, portMAX_DELAY);
        if (ask(CMD_READY) && ask(CMD_NETWORK)) start_upload();
    }
}
```

시도 횟수는 지역 변수 `i`이고, 어디까지 했는지는 함수 안의 위치가 말해 줍니다. 이것이 가능한 이유는 task마다 stack이 따로 있어서, 기다리는 동안 지역 변수와 돌아갈 위치가 그대로 남기 때문입니다. RTOS가 받는 값도 여기서 나옵니다. **기다리는 절차 하나마다 stack 하나를 냅니다.**

두 코드 모두 보내기 전에 남아 있던 응답을 버립니다. 1초를 넘겨 도착한 응답이 다음 명령의 응답으로 처리되지 않게 하려는 것입니다. 다시 보낸 뒤에 도착한 옛 응답은 이 방법으로 거르지 못하므로, 실제 모듈에서는 응답의 내용도 확인합니다.

## 도입을 정하는 기준

이 보드라면 지금은 RTOS를 넣지 않습니다. 순서 중간에 기다리는 절차가 flash와 통신 둘뿐이고, 통신 명령도 두 개라 state machine으로 읽을 만합니다. 명령이 늘어 응답에 따라 순서가 갈리거나, 재시도가 있는 절차가 하나 더 생겨 통신과 동시에 진행되면 그때 옮깁니다. 다른 보드라면 다음을 차례로 봅니다.

| 질문 | 그렇다면 |
|---|---|
| 하드웨어가 대신할 수 있는가. 타이머와 DMA가 센서를 읽어 버퍼에 넣는 식 | 구조를 바꾸기 전에 그것부터 합니다 |
| 일이 대부분 짧고, 순서 중간에 기다리는 절차가 하나둘인가 | super-loop에 state machine을 더합니다 |
| 단계가 여럿이고 재시도와 시간 제한이 있는 절차가 동시에 둘 이상 진행되는가 | RTOS로 절차마다 task를 둡니다 |
| 나눌 수 없는 긴 계산 때문에 급한 일이 늦는가 | 급한 일이 인터럽트에서 끝날 만큼 짧으면 ISR로, 아니면 RTOS의 우선순위로 밀어냅니다 |
| 통신 라이브러리(BLE, USB 등)가 정해 둔 구조가 있는가 | 그 요구를 따릅니다 |

세 번째와 네 번째는 다른 문제입니다. 기다림은 state machine으로도 풀리지만, 계산이 긴 함수는 상태를 나눠도 그 조각이 끝날 때까지 CPU를 놓지 않습니다. 이때는 선점, 곧 실행 중인 일을 멈추고 급한 일을 먼저 돌리는 기능이 필요합니다. 최악 응답 시간으로 따지는 방법은 [PRTOS 1-01](/blog/embedded/rtos/practical-internals/part1-01-why-rtos)에 있습니다.

## 측정

### flash와 RAM 비용

구조를 정했으면 칩에 들어가는지 봅니다. task 넷(stack 128 word, 곧 512 B씩)과 queue 하나(4 B짜리 8칸)를 만든 FreeRTOS 프로그램과, 빈 작업 네 개를 한 번 도는 super-loop 프로그램을 빌드했습니다. 작업 내용은 비워 두었으므로 차이는 커널과 task가 차지하는 몫입니다.

```text
heap total 65536, free now 60424, min ever free 60424
   text	   data	    bss	    dec	    hex	filename
  16068	      4	  65952	  82024	  14068	rtos4.elf
    808	      0	      4	    812	    32c	superloop.elf
```

| 항목 | super-loop | FreeRTOS |
|------|-----------:|--------------------:|
| flash (text + data) | 808 B | 16,072 B |
| heap에서 실제로 쓴 양 | 0 | 65,536 − 60,424 = 5,112 B |
| heap 밖의 정적 변수 (data + bss − heap) | 4 B | 420 B |

heap 5,112 B가 모두 task 넷의 값은 아닙니다. 커널 구조체의 크기를 재서 나눠 보면 이렇습니다. TCB(Task Control Block)는 커널이 task의 stack 위치와 우선순위, 상태를 적어 두는 구조체이고, `heap_4`는 할당할 때마다 관리 정보 8 B를 더합니다.

| 할당한 것 | 계산 | 합 |
|---|---|---:|
| 만든 task 넷 | (stack 520 B + TCB 104 B) × 4 | 2,496 B |
| 만든 queue 하나 | 구조체 80 B + 데이터 32 B + 8 B | 120 B |
| idle task | stack 1,032 B + TCB 104 B | 1,136 B |
| timer task와 그 queue | 1,136 B + 208 B | 1,344 B |
| heap 끝 표시와 8 B 정렬 | 8 B + 8 B | 16 B |

아무것도 만들지 않아도 드는 값은 idle task, timer task와 그 queue, 끝 표시와 정렬을 더한 2,496 B입니다. 표 첫 줄의 task 넷과 값이 같은 것은 우연입니다. 512 B stack의 task를 하나 더할 때마다 624 B가 더 듭니다. software timer를 쓰지 않으면 `configUSE_TIMERS`를 0으로 두어 1,344 B를 돌려받습니다. 앞의 보드처럼 task가 셋이라면 stack 크기가 전체를 좌우합니다. 실제로 필요한 stack은 재서 정합니다([8-09](/blog/embedded/modern-recipes/part8-09-stack-analysis)).

이제 flash 64 KB, RAM 20 KB인 칩에 넣어 봅니다. flash는 16,072 B로 약 25%, RAM은 `5,112 + 420 = 5,532 B`로 약 27%입니다. 인터럽트가 쓰는 main stack은 따로 더합니다. 들어가기는 하지만, 이 설정 그대로는 링크되지 않습니다. `configTOTAL_HEAP_SIZE` 64 KB가 사용량과 관계없이 통째로 RAM에 잡히기 때문입니다. 가장 바쁜 경로를 돌린 뒤 `xPortGetMinimumEverFreeHeapSize()`를 읽고, 여유를 더한 값으로 줄입니다.

flash 숫자는 링크 옵션만 바꿔도 크게 달라집니다. 위 빌드는 쓰지 않는 커널 함수까지 모두 넣은 것입니다. 같은 소스와 같은 컴파일러로 옵션만 바꿔 비교했습니다. 첫 줄을 뺀 세 빌드는 크기만 재고 실행하지 않았습니다.

| 빌드 | text |
|---|---:|
| 위와 같은 옵션 | 16,068 B |
| `-ffunction-sections -fdata-sections`와 `-Wl,--gc-sections` 추가 | 7,248 B |
| 여기에 `-O2` 대신 `-Os` | 6,464 B |
| 여기에 `configUSE_TIMERS`와 `configUSE_TRACE_FACILITY`를 0으로 | 4,756 B |

쓰는 API가 늘면 커지므로 자기 프로젝트의 옵션으로 직접 비교합니다. 이 예에서는 쓰지 않는 함수를 빼는 것만으로 절반 넘게 줄었습니다. flash가 모자라 RTOS를 포기하기 전에 이 옵션을 켰는지 먼저 봅니다. 소스가 놓인 경로도 크기를 바꿉니다. `configASSERT`가 `__FILE__`로 파일 경로를 문자열로 넣기 때문입니다. 검증 스크립트는 `-fmacro-prefix-map`으로 이 경로를 고정해 어디서 빌드해도 같은 크기가 나오게 합니다. 이 옵션 없이 경로 길이만 바꿔 보면 첫 줄의 빌드가 15,868 B에서 16,256 B까지 달라졌습니다.

CPU 시간도 듭니다. 이 설정에서는 tick 인터럽트가 1초에 1,000번 실행됩니다. task를 바꿀 때는 레지스터 16개를 저장하고 다음 task의 것을 꺼냅니다. 이 글에서는 그 시간을 재지 않았습니다. 전환할 때 저장하는 것과 1초에 바꾸는 횟수로 부담을 계산하는 법은 [PRTOS 2-04](/blog/embedded/rtos/practical-internals/part2-04-context-switch)에 있습니다.

<details>
<summary>rtos4.c, superloop.c와 빌드·실행 방법</summary>

```c
/* rtos4.c: four tasks with 512-byte stacks and one queue, then report heap use */
#include "FreeRTOS.h"
#include "task.h"
#include "queue.h"
extern void pr(const char *, ...); extern void hosted_exit(int);

static QueueHandle_t q;
static void worker(void *arg) { (void)arg; for (;;) vTaskDelay(10); }
static void reporter(void *arg) {
    (void)arg;
    vTaskDelay(5);
    pr("heap total %u, free now %u, min ever free %u\n", (unsigned)configTOTAL_HEAP_SIZE,
       (unsigned)xPortGetFreeHeapSize(), (unsigned)xPortGetMinimumEverFreeHeapSize());
    hosted_exit(0);
}
int main(void) {
    q = xQueueCreate(8, sizeof(uint32_t));
    configASSERT(q != NULL);
    for (int i = 0; i < 3; i++) {
        if (xTaskCreate(worker, "w", 128, NULL, 1, NULL) != pdPASS) hosted_exit(2);
    }                                   /* 128 StackType_t entries = 512 B on ARM_CM3 */
    if (xTaskCreate(reporter, "r", 128, NULL, 2, NULL) != pdPASS) hosted_exit(2);
    vTaskStartScheduler();
    hosted_exit(3);                 /* scheduler start failed */
    return 3;
}
```

```c
/* superloop.c: four empty job slots, polled once; not an application benchmark */
#include <stdint.h>
extern void pr(const char *, ...); extern void hosted_exit(int);
static volatile uint32_t flags;
static void job(int i) { (void)i; }
int main(void) {
    flags = 0xF;
    for (int n = 0; n < 1; n++)
        for (int i = 0; i < 4; i++) if (flags & (1u << i)) { flags &= ~(1u << i); job(i); }
    pr("superloop done\n");
    hosted_exit(0);
    return 0;
}
```

`pr()`은 UART0 출력, `hosted_exit()`은 종료 함수입니다. 설정 파일, 시작 코드, 링커 스크립트는 [검증 스크립트](https://github.com/hawk90/hawk90.github.io/blob/main/scripts/verify-modern-recipes-rtos-foundations.mjs)가 만듭니다. [FreeRTOS-Kernel V11.2.0](https://github.com/FreeRTOS/FreeRTOS-Kernel/tree/V11.2.0) 소스와 C 헤더가 포함된 Arm toolchain, QEMU를 준비하고 저장소 루트에서 실행합니다.

```bash
ARM_TOOLCHAIN_BIN=/path/to/arm-gnu-toolchain/bin \
FREERTOS_KERNEL_DIR=/path/to/FreeRTOS-Kernel-11.2.0 \
MODERN_RTOS_WORK=/tmp/modern-rtos-check \
node scripts/verify-modern-recipes-rtos-foundations.mjs
```

스크립트는 이 글과 6-02, 6-03의 C 코드를 꺼내 빌드하고 실행합니다. 생성한 파일과 출력은 `MODERN_RTOS_WORK` 폴더에 남습니다. 주요 설정은 heap 64 KB, idle과 timer task의 stack 각 256 word, timer queue 10칸, `configUSE_TRACE_FACILITY` 1, tick 1 kHz입니다.

</details>

### 새로 생기는 고장

RTOS를 넣으면 super-loop에는 없던 고장이 생깁니다. 그 가운데 처음 만나기 쉬운 것이 ISR에서 일반 API를 부르는 실수입니다. TIMER0 인터럽트에서 queue에 값을 넣는 프로그램을 두 가지로 빌드했습니다. `xQueueSend()`를 부르면 첫 인터럽트에서 `portable/GCC/ARM_CM3/port.c` 438행의 `configASSERT`에 걸려 멈춥니다. `xQueueSendFromISR()`로 바꾸면 10 ms마다 값이 전달됩니다.

```text
got 1 at tick 10
got 2 at tick 20
got 3 at tick 30
```

`xQueueSend()`는 안에서 `taskENTER_CRITICAL()`을 쓰고, 438행은 그때 인터럽트 안인지 검사합니다. `configASSERT`를 정의하지 않으면 이 검사도 사라져 증상이 엉뚱한 곳에서 나타납니다. 그래서 개발 빌드에서는 꼭 켜 둡니다. `FromISR` 함수도 아무 인터럽트에서나 부를 수 있는 것은 아닙니다. 인터럽트의 우선순위 숫자가 `configMAX_SYSCALL_INTERRUPT_PRIORITY` 이상이어야 합니다. Cortex-M은 숫자가 작을수록 급한 인터럽트이므로, 가장 급한 인터럽트에서는 커널 함수를 부르지 못합니다.

<details>
<summary>isr_misuse.c 전체 코드</summary>

검증 스크립트가 일반 API와 `-DUSE_FROM_ISR` 두 가지로 빌드합니다. 앞의 것은 종료 코드 70, 뒤의 것은 0으로 끝나야 통과입니다. `FromISR` 함수를 쓰되 인터럽트 우선순위를 0으로 올린 빌드도 돌려, 이때도 assertion에서 멈추는지 확인합니다.

```c
/* isr_misuse.c: TIMER0 IRQ sends to a queue with xQueueSend (wrong) or
   xQueueSendFromISR (right), selected by -DUSE_FROM_ISR */
#include "FreeRTOS.h"
#include "task.h"
#include "queue.h"
extern void pr(const char *, ...); extern void hosted_exit(int);

#define TIMER0_CTRL     (*(volatile uint32_t *)0x40000000)   /* CMSDK timer 0 */
#define TIMER0_RELOAD   (*(volatile uint32_t *)0x40000008)
#define TIMER0_INTCLR   (*(volatile uint32_t *)0x4000000C)
#define NVIC_ISER0      (*(volatile uint32_t *)0xE000E100)
#define NVIC_IPR8       (*(volatile uint8_t  *)0xE000E408)   /* IRQ 8 = TIMER0 */

static QueueHandle_t q;
static uint32_t n;

void TIMER0_IRQHandler(void) {
    TIMER0_INTCLR = 1;
    n++;
#ifdef USE_FROM_ISR
    BaseType_t woken = pdFALSE;
    BaseType_t sent = xQueueSendFromISR(q, &n, &woken);
    configASSERT(sent == pdPASS);                 /* fail this test if queue fills */
    portYIELD_FROM_ISR(woken);
#else
    xQueueSend(q, &n, 0);                         /* not an ISR API */
#endif
}

static void consumer(void *arg) {
    (void)arg;
    uint32_t v;
    for (int i = 0; i < 3; i++) {
        xQueueReceive(q, &v, portMAX_DELAY);
        pr("got %u at tick %u\n", (unsigned)v, (unsigned)xTaskGetTickCount());
    }
    hosted_exit(0);
}

static void start_timer(void *arg) {
    (void)arg;
    NVIC_IPR8 = 6u << 5;                          /* below configMAX_SYSCALL_INTERRUPT_PRIORITY (5<<5) */
    NVIC_ISER0 = 1u << 8;
    TIMER0_RELOAD = 25000000u / 100u;             /* 10 ms at the 25 MHz CMSDK clock */
    TIMER0_CTRL = (1u << 3) | 1u;                 /* IRQ enable, timer enable */
    vTaskDelete(NULL);
}

int main(void) {
    q = xQueueCreate(4, sizeof(uint32_t));
    configASSERT(q != NULL);
    if (xTaskCreate(consumer, "c", 256, NULL, 2, NULL) != pdPASS) hosted_exit(2);
    if (xTaskCreate(start_timer, "s", 256, NULL, 1, NULL) != pdPASS) hosted_exit(2);
    vTaskStartScheduler();
    hosted_exit(3);                 /* scheduler start failed */
    return 3;
}
```

</details>

나머지 고장과 확인하는 방법은 이렇습니다. 도입을 정할 때 이 표를 살펴볼 시간도 비용에 넣습니다.

| 고장 | 처음 보이는 모습 | 확인하는 글 |
|---|---|---|
| stack 넘침 | 관계없는 변수가 바뀌거나 HardFault | [6-12](/blog/embedded/modern-recipes/part6-12-rtos-debugging) |
| task와 ISR의 공유 변수 | 카운터가 가끔 어긋남 | [6-09](/blog/embedded/modern-recipes/part6-09-isr-api) |
| 전환 요청 누락 | 급한 task가 다음 tick까지 늦음 | [6-03](/blog/embedded/modern-recipes/part6-03-scheduler-internals) |
| 우선순위 역전 | 높은 우선순위 task가 낮은 task를 기다림 | [6-10](/blog/embedded/modern-recipes/part6-10-priority-inversion) |

## 도입할 때 자주 하는 실수

> ⚠️ 기능마다 task를 만듦

LED 두 개를 깜빡이려고 `blink_red`와 `blink_green` task를 두면 stack을 따로 잡아 1,248 B를 씁니다. 둘 다 정해진 시간에 핀만 바꾸므로 함께 처리해도 됩니다. task 수는 기능 수가 아니라 동시에 기다려야 하는 절차의 수로 정합니다.

> ⚠️ 메모리가 모자란 것을 실행한 뒤에 앎

`xTaskCreate()`와 `xQueueCreate()`는 heap에서 메모리를 얻으므로 모자라면 실행 중에 실패합니다. 반환값을 확인하거나, 배열을 미리 잡아 넘기는 `xTaskCreateStatic()`과 `xQueueCreateStatic()`을 씁니다. 뒤의 방법은 RAM이 모자라면 링크할 때 압니다. 모든 객체를 이렇게 만들고 `configSUPPORT_DYNAMIC_ALLOCATION`을 0으로 두면 커널의 heap이 필요 없습니다. 이때 idle task와 timer task의 메모리도 애플리케이션이 주거나 `configKERNEL_PROVIDED_STATIC_MEMORY`를 1로 둡니다. stack과 TCB가 차지하는 RAM은 그대로입니다.

## 정리

- 기다리는 절차가 하나둘이면 super-loop와 state machine으로 시작합니다. 단계와 재시도가 있는 절차가 겹치면 RTOS로 옮깁니다.
- 이 설정에서 커널은 기본으로 heap 2,496 B를 쓰고, 512 B stack의 task마다 624 B를 더 씁니다. 큰 몫은 대개 stack입니다.
- flash는 쓰지 않는 함수를 빼는 링크 옵션을 켠 뒤에 비교합니다.
- 넣기로 했다면 `configASSERT`부터 켭니다. 새로 생기는 고장 가운데 ISR의 잘못된 호출을 바로 잡아 줍니다.

다음 편은 [6-02 Task 설계 패턴](/blog/embedded/modern-recipes/part6-02-task-design)입니다. RTOS를 넣은 뒤 일을 task로 어떻게 나눌지, 마감이 다른 일이 한 보드에 모인 예로 정합니다.

## 관련 항목

- [PRTOS 1-01: RTOS가 필요한 이유](/blog/embedded/rtos/practical-internals/part1-01-why-rtos) — super-loop의 최악 응답 시간을 계산해 한계를 보입니다.
- [PRTOS 1-02: Task와 Thread 개념](/blog/embedded/rtos/practical-internals/part1-02-task-thread) — TCB와 stack이 task의 상태를 어떻게 보관하는지 봅니다.
- [PRTOS 5-05: RTOS 선택 가이드](/blog/embedded/rtos/practical-internals/part5-05-selection-guide) — 쓰기로 정한 뒤 어떤 RTOS를 고를지 비교합니다.
- [8-09: Cortex-M3 스택 분석](/blog/embedded/modern-recipes/part8-09-stack-analysis) — task마다 줄 stack의 크기를 재서 정합니다.
