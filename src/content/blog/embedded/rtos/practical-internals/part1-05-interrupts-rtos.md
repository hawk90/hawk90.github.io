---
title: "인터럽트와 RTOS — ISR Context·Deferred Processing·FromISR API"
slug: "embedded/rtos/practical-internals/part1-05-interrupts-rtos"
date: 2026-05-04T09:05:00
description: "UART로 받은 명령에서 가끔 글자가 빠집니다. ISR과 task가 일을 나누는 구조에서 바이트를 잃는 두 자리를 찾고, queue 길이를 계산해 실행으로 확인하고, 인터럽트 우선순위를 어디에 둘지 정합니다."
series: "Practical RTOS Internals"
seriesOrder: 5
tags: [rtos, isr, deferred, fromisr, bottom-half]
draft: false
topics: ["embedded", "embedded/rtos"]
---

## 한 줄 요약

> **ISR은 데이터를 옮기고 task를 깨우기만 합니다.** 그래도 두 곳에서 잃을 수 있습니다. ISR이 늦으면 수신 레지스터에서, task가 늦으면 queue에서 사라집니다. 어디인지 세어 보고 고칩니다.

## 어떤 문제를 푸는가

PC가 UART로 64바이트짜리 명령을 보냅니다. 속도는 115200 baud입니다. ISR(Interrupt Service Routine, 인터럽트 함수)이 한 바이트씩 받아 queue에 넣고, task가 꺼내 해석합니다. 책상에서는 잘 됩니다. 그런데 모터 제어 task를 추가한 뒤로 명령의 **중간 글자가 가끔 빠집니다**. UART 코드는 건드리지 않았습니다.

queue를 늘리면 될까요, 인터럽트 우선순위를 올려야 할까요? 두 처방은 서로 다른 고장을 고칩니다. 이 글은 ISR과 task가 일을 나누는 구조를 보고, 바이트가 사라지는 자리에 따라 무엇을 고칠지 정합니다.

## ISR과 task가 일을 나눕니다

ISR은 task가 아닙니다. 끼어든 순간 돌고 있던 task의 자리를 빌려 실행되므로, 커널이 ISR만 따로 재웠다가 깨울 방법이 없습니다. 그래서 **기다리는 함수를 부를 수 없습니다.** ISR이 도는 동안 task는 하나도 실행되지 않고, 우선순위가 같거나 낮은 인터럽트도 기다립니다.

그래서 일을 둘로 나눕니다. 지금 하지 않으면 잃는 일은 ISR이 하고, 나머지는 task가 합니다. 앞쪽을 top half, 뒤쪽을 bottom half라고도 부릅니다.

```c title="uart-handoff.c"
#include <stdbool.h>
#include <stdint.h>
#include "FreeRTOS.h"
#include "task.h"
#include "queue.h"
extern QueueHandle_t rxQueue;
extern bool read_uart_byte_from_isr(uint8_t *out);
extern void record_rx_drop_from_isr(void); /* never blocks */
extern void process_byte(uint8_t c);
void USART1_IRQHandler(void) {
    BaseType_t woken = pdFALSE;
    uint8_t c;
    if (read_uart_byte_from_isr(&c) &&
        xQueueSendFromISR(rxQueue, &c, &woken) != pdPASS) {
        record_rx_drop_from_isr();
    }
    portYIELD_FROM_ISR(woken);
}
void uart_rx_task(void *arg) {
    (void)arg;
    uint8_t c;
    for (;;) {
        if (xQueueReceive(rxQueue, &c, portMAX_DELAY) == pdPASS) process_byte(c);
    }
}
```

- **task가 하는 일**은 꺼내서 처리하는 것 전부입니다. queue가 비면 `xQueueReceive()`에서 잠듭니다. 오래 걸려도 더 급한 task와 인터럽트가 끼어들 수 있습니다.
- **ISR은 커널 함수 가운데 이름이 `FromISR`로 끝나는 것만** 부릅니다. 기다리지 않고, 자리가 없으면 바로 실패를 돌려줍니다. 그 반환값을 버리지 않고 `record_rx_drop_from_isr()`로 셉니다.
- **`woken`** 은 방금 깨운 task가 끊긴 task보다 급하면 `pdTRUE`가 됩니다. `portYIELD_FROM_ISR()`에 넘기면 ISR이 끝나자마자 그 task로 넘어갑니다. 빠뜨렸을 때의 차이는 [3-09](/blog/embedded/rtos/practical-internals/part3-09-isr-safe-api)에서 봅니다.

## 바이트는 두 곳에서 사라집니다

![UART 바이트가 지나는 길. 선로, 한 칸짜리 수신 레지스터, ISR, 칸 수를 정한 queue, task 순서다. ISR이 한 바이트 시간 안에 들어오지 못하면 레지스터에서, task가 꺼내지 못하는 동안 다 차면 queue에서 잃는다](/images/blog/rtos/diagrams/part1-05-where-bytes-vanish.svg)

**① 수신 레지스터.** 115200 baud, 8N1에서 한 바이트는 10비트라 86.8 µs마다 하나씩 옵니다. STM32F4의 UART처럼 받는 칸이 하나뿐이면, 다음 바이트가 다 오기 전에 ISR이 꺼내야 합니다. 못 꺼내면 하드웨어가 overrun flag를 세웁니다.

**② queue.** ISR은 제때 들어왔지만 task가 꺼내지 못하는 동안 queue가 다 찬 경우입니다. 모터 task를 추가한 뒤에 생겼다면 이쪽을 먼저 의심합니다. 모터 task가 CPU를 쓰는 동안 수신 task는 돌지 못합니다.

queue를 늘리면 ②만 고쳐지고, 인터럽트 우선순위를 올리면 ①만 고쳐집니다.

### queue가 넘치는 모습

극단적인 예를 QEMU에서 만들었습니다. `mps2-an385` 보드의 UART0로 10바이트를 한꺼번에 보내고 queue는 4칸으로 두었습니다. 보드에 맞춘 읽기 함수는 이렇습니다.

```c title="uart-handoff.c (보드 의존 부분)"
static bool read_uart_byte_from_isr(uint8_t *out)
{
    UART0_INTCLR = 2;                     /* clear the RX interrupt before reading DATA */
    if (!(UART0_STATE & 2)) return false;
    *out = (uint8_t)UART0_DATA;
    return true;
}
```

```text
rx[0]='A' at +0 ticks
rx[1]='B' at +0 ticks
rx[2]='C' at +0 ticks
rx[3]='D' at +0 ticks
received=4 isr_count=10 drops=6
isr 0: 'A' queued  at +0 ticks
isr 1: 'B' queued  at +0 ticks
isr 2: 'C' queued  at +0 ticks
isr 3: 'D' queued  at +0 ticks
isr 4: 'E' dropped at +0 ticks
isr 5: 'F' dropped at +0 ticks
isr 6: 'G' dropped at +0 ticks
isr 7: 'H' dropped at +0 ticks
isr 8: 'I' dropped at +0 ticks
isr 9: 'J' dropped at +0 ticks
```

ISR은 열 번 다 돌았고 앞의 넷만 들어갔습니다. QEMU의 UART에는 86.8 µs라는 간격이 없습니다. 한 바이트를 읽는 즉시 다음 것이 와서 task가 한 번도 돌지 못했습니다. 실제 UART에서 이만큼 몰리지는 않지만, task가 오래 못 돌면 결과는 같습니다. **`drops`를 세지 않았다면 여섯 바이트는 흔적도 없이 사라졌을 것입니다.**

flag를 지우는 순서도 중요합니다. `DATA`를 읽은 **뒤에** `INTCLR`을 쓴 첫 버전은 한 바이트만 받고 멈췄습니다. [QEMU의 이 UART](https://github.com/qemu/qemu/blob/v11.1.3/hw/char/cmsdk-apb-uart.c#L141-L168)는 읽는 순간 다음 바이트를 받아 인터럽트를 다시 세우는데, 그것을 바로 지워 버렸기 때문입니다. 순서는 주변장치마다 다르므로 그 칩의 매뉴얼을 따릅니다.

## queue 길이는 계산합니다

queue에는 task가 꺼내지 못하는 동안 온 바이트가 모두 들어가야 합니다.

$$\text{길이} \ge \left\lceil \frac{\text{task가 꺼내지 못하는 가장 긴 시간}}{\text{한 바이트 시간}} \right\rceil + 1$$

꺼내지 못하는 시간에는 더 급한 task와 인터럽트가 쓰는 시간, 그리고 **자기가 명령 하나를 처리하는 시간**이 들어갑니다. 합해서 5 ms라면 5,000 ÷ 86.8 = 57.6이므로 59칸, 넉넉히 64칸입니다. 1을 더하는 것은 막히기 직전에 온 바이트가 아직 queue에 있을 수 있어서입니다. 하드웨어 FIFO가 있어 ISR이 한 번에 여러 바이트를 꺼낸다면 1 대신 **그 바이트 수**를 더합니다. 8바이트씩 꺼내면 58 + 8 = 66칸입니다.

식을 PC의 FreeRTOS에서 확인했습니다. tick 인터럽트를 수신 인터럽트로 삼아 tick마다 한 바이트씩 64바이트를 넣습니다. `busy`는 더 급한 task가 쉬지 않고 도는 tick 수, `work`는 수신 task가 한 바이트에 쓰는 tick 수입니다.

```text
length  4  busy  0  work 0   got 64  dropped  0  most waiting  2
length  4  busy 12  work 0   got 55  dropped  9  most waiting  4
length  8  busy 12  work 0   got 59  dropped  5  most waiting  8
length 12  busy 12  work 0   got 63  dropped  1  most waiting 12
length 16  busy 12  work 0   got 64  dropped  0  most waiting 13
length 16  busy  0  work 2   got 48  dropped 16  most waiting 16
length 32  busy  0  work 2   got 64  dropped  0  most waiting 32
length 40  busy  0  work 2   got 64  dropped  0  most waiting 32
```

첫 줄이 책상에서 잘 되던 때이고 둘째 줄이 모터 task를 추가한 때입니다. 12 tick을 막으면 12칸으로는 하나를 잃고 13칸이 필요합니다. 식과 같습니다.

아래 세 줄은 식이 통하지 않는 경우입니다. 한 바이트를 처리하는 데 2 tick이 걸리면 오는 속도를 따라가지 못합니다. 64바이트가 다 오는 동안 절반만 처리하므로 32칸이 필요하고, 명령이 128바이트로 늘면 64칸이 필요합니다. **끝없이 이어지는 데이터라면 어떤 길이로도 모자랍니다.** 이때는 처리를 줄이거나, 보내는 쪽을 멈추게 하는 흐름 제어를 넣습니다. 밀린 것을 다 비우기 전에 다시 막히는 경우에도 두 번의 양이 쌓이므로, 막히는 간격까지 봅니다.

제품에서는 `most waiting`처럼 가장 많이 쌓인 수를 남겨 둡니다. 길이에 가까우면 잃기 전에 알 수 있습니다.

## 인터럽트 우선순위는 두 조건으로 정합니다

①을 막으려면 수신 ISR이 86.8 µs 안에 들어와야 합니다. 늦추는 것은 critical section과, 우선순위가 같거나 높은 다른 ISR입니다. 그 시간의 합이 한 바이트 시간보다 길면 우선순위를 올립니다. Cortex-M에서는 task와 반대로 **숫자가 작을수록 급합니다.**

하지만 끝까지 올릴 수는 없습니다. `FromISR` 함수를 부르는 인터럽트는 `configMAX_SYSCALL_INTERRUPT_PRIORITY`와 같거나 **덜 급해야** 합니다. QEMU에서 경계를 0xa0으로 두고 타이머 인터럽트의 우선순위를 바꿔 가며 `xSemaphoreGiveFromISR()`을 불렀습니다.

```text
IRQ8 priority 0xe0 -> ok
IRQ8 priority 0xa0 -> ok
IRQ8 priority 0x80 -> ASSERT failed: portable/GCC/ARM_CM3/port.c line 803
```

0x80은 경계보다 급합니다. 커널은 자기 list를 고칠 때 경계까지만 막으므로, 이런 인터럽트는 **고치는 도중에** 들어옵니다. 거기서 커널 함수를 부르면 list가 망가질 수 있어 [803행의 검사](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM3/port.c#L803)가 멈춰 세웁니다. `configASSERT`를 정의하지 않은 빌드에서는 검사도 사라져, 나중에 엉뚱한 곳에서 죽습니다. 우선순위를 **정하지 않은** 인터럽트도 여기에 걸립니다. 기본값이 가장 급한 0이기 때문입니다.

그래서 인터럽트를 둘로 나눕니다. 우선순위 비트가 4개인 칩에서 경계를 5로 둔 예입니다. `NVIC_SetPriority()`에는 5나 6처럼 옮기기 전의 숫자를 넣고, 설정 파일에는 위쪽 비트로 옮긴 값을 적습니다. 실험의 0xa0도 옮긴 값입니다.

```c
/* FreeRTOSConfig.h */
#define configMAX_SYSCALL_INTERRUPT_PRIORITY  (5 << (8 - __NVIC_PRIO_BITS))
/* board.c */
NVIC_SetPriority(USART1_IRQn, 6);         /* may call FromISR functions */
NVIC_SetPriority(TIM1_UP_TIM10_IRQn, 2);  /* must not call any kernel function */
```

| 우선순위 | 커널 함수 | critical section에 | 둘 것 |
|---|---|---|---|
| 0–4 | 부를 수 없음 | 막히지 않음 | 몇 µs도 늦으면 안 되는 일. task를 직접 깨울 수는 없음 |
| 5–15 | `FromISR`만 | 막힘 | 나머지 전부 |

수신 ISR을 5까지 올려도 ①이 남는다면 길은 둘입니다.

- **바이트마다 들어올 필요를 없앱니다.** DMA(Direct Memory Access)나, 받은 바이트를 여러 칸 쌓아 두는 FIFO(First In, First Out)가 있는 UART로 받습니다. 먼저 이쪽을 봅니다. 방법은 [Recipe 4-07](/blog/embedded/modern-recipes/part4-07-uart-driver)에 있습니다.
- **ISR을 둘로 나눕니다.** 수신 ISR을 경계보다 급하게 올리고, 바이트를 ring buffer로 옮기기만 합니다. 그 ISR이 경계 안쪽의 다른 인터럽트를 일으키면 그쪽에서 `FromISR` 함수로 task를 깨웁니다([3-09](/blog/embedded/rtos/practical-internals/part3-09-isr-safe-api#우선순위가-맞아야-부를-수-있습니다)). 커널이 critical section에 있어도 바이트를 잃지 않지만, task가 깨어나는 때가 빨라지지는 않습니다.

첫 명령까지 걸리는 cycle을 세어 보려면 [Performance Engineering 3-05](/blog/embedded/performance-engineering/part3-05-interrupt-latency)를 봅니다.

## ISR Storm 방지

ISR이 짧아도 **너무 자주** 오면 task가 돌지 못합니다. 위의 QEMU 실험이 그런 예입니다. UART는 baud가 간격을 정해 주지만, 버튼이나 외부 신호선처럼 간격이 보장되지 않는 것은 한계가 없습니다. 접점이 떨리면 한 번 눌러도 여러 번 옵니다.

이럴 때는 ISR이 그 인터럽트를 끄고 task를 깨웁니다. task는 쌓인 것을 정한 개수까지 처리한 뒤 다시 켭니다. 켠 직후에는 그사이 온 것이 없는지 한 번 더 봅니다. Linux 네트워크 드라이버가 쓰는 NAPI라는 틀이 이 방식입니다. 처리할 개수를 정하는 법과 다시 켤 때 하나를 놓치는 틈은 [Performance Engineering 3-06](/blog/embedded/performance-engineering/part3-06-interrupt-storm)에서 재현합니다.

## ISR과 Task 통신 메커니즘 비교

queue가 늘 답은 아닙니다. 무엇을 넘기는지에 따라 고릅니다.

| 방법 | 넘기는 것 | 받기 전에 또 오면 |
|---|---|---|
| queue | 값과 순서 | 칸이 남으면 쌓이고, 없으면 실패를 돌려줌 |
| task notification | 정해진 task 하나에게 32비트 값이나 횟수 | 횟수로 쓰면 더해지고, 비트로 쓰면 합쳐짐 |
| counting semaphore | 횟수 | 최댓값까지 쌓임 |
| binary semaphore | "일이 있다"는 사실 | 하나로 합쳐짐 |
| `volatile` 변수 | 마지막 값 | 앞의 값을 덮음. 잠든 task를 깨우지 못함 |

- 바이트나 측정값처럼 **하나하나가 필요하면** queue입니다.
- DMA가 채운 버퍼처럼 데이터가 다른 곳에 있고 **알리기만 하면 되고 받는 task가 하나면** task notification입니다. 별도 객체가 필요 없습니다. 깨어난 task는 한 건이 아니라 남은 것이 없을 때까지 처리합니다. 알림 여러 번이 하나로 합쳐졌을 수 있기 때문입니다.
- 받는 task가 여럿일 수 있으면 semaphore입니다.

바이트마다 queue에 넣는 구조는 단순하지만 바이트마다 커널 함수를 부릅니다. 115200 baud에서 연달아 오면 1초에 11,520번입니다. 이 시간이 부담되면 버퍼에 모으고 줄이 끝날 때 한 번만 알립니다.

## 어디서 잃었는지 가르기

ISR에서 네 가지를 셉니다. ISR이 꺼낸 바이트 수, overrun 횟수, queue에 넣지 못한 수, 가장 많이 쌓인 수입니다. task는 꺼낸 수를 셉니다. 켜진 뒤로 계속 쌓이는 값이므로 **명령을 보내기 전과 뒤의 차이**를 봅니다.

| 늘어난 것 | 잃은 곳 | 고칠 것 |
|---|---|---|
| overrun | ① 수신 레지스터 | 긴 critical section과 다른 ISR을 줄임. 경계 안에서 우선순위를 올림. DMA나 FIFO |
| 넣지 못한 수. 한꺼번에 몇 개씩 | ② queue. task가 잠깐 막힘 | 막히는 시간을 재서 길이를 다시 계산 |
| 넣지 못한 수. 데이터가 오는 내내 | ② queue. 처리가 느림 | 처리를 줄이거나 흐름 제어 |
| 둘 다 0인데 ISR이 꺼낸 바이트가 보낸 것보다 적음 | ISR까지 오지 않음 | flag를 지우는 순서, 받기 전에 인터럽트를 켰는지, 배선과 baud |
| 둘 다 0이고 바이트 수도 맞는데 값이 다름 | 선로. 수는 맞고 값만 상함 | framing error와 noise flag도 셈. baud와 배선 |
| 둘 다 0이고 바이트 수와 값도 맞음 | 잃지 않음 | 해석하는 코드 |

overrun은 ISR에서 데이터보다 **상태 레지스터를 먼저** 읽어서 셉니다. STM32F4라면 이렇게 합니다. 송신까지 갖춘 드라이버는 [Recipe 4-07](/blog/embedded/modern-recipes/part4-07-uart-driver#2-interrupt--ring-buffer)의 `uart_irq.c`에 있습니다.

```c
uint32_t sr = USART1->SR;                     /* status first */
if (sr & (USART_SR_RXNE | USART_SR_ORE)) {
    uint8_t c = (uint8_t)USART1->DR;          /* SR then DR: clears both flags */
    if (sr & USART_SR_ORE)  overruns++;
    if (sr & USART_SR_RXNE) { taken++; /* send c to the queue */ }
}
```

조건에 `ORE`가 함께 있는 까닭이 있습니다. 수신 인터럽트를 켜면 overrun도 같은 인터럽트를 일으키는데, `RXNE`는 0이고 `ORE`만 1일 때가 있습니다. `RXNE`만 보는 ISR은 `DR`을 읽지 않고 나가므로 flag가 지워지지 않아 **끝없이 다시 들어옵니다**([Recipe 10-07](/blog/embedded/modern-recipes/part10-07-interrupt-debugging#uart는-오류-플래그도-같은-irq로-옵니다)). 상태를 나중에 보면 이미 지워져 0입니다. 또 flag는 하나라서 여러 바이트를 잃어도 한 번만 셉니다. 0인지 아닌지만 믿습니다.

## 자주 하는 실수

> ⚠️ ISR과 task가 같은 변수를 `++`함

`volatile`이어도 증가분을 잃습니다. `counter++`는 세 명령이기 때문입니다. arm-none-eabi-gcc 16.2.0 `-mcpu=cortex-m3 -O2`의 결과입니다.

```text
00000000 <bump>:
   0:	ldr	r2, [pc, #8]	@ (c <bump+0xc>)
   2:	ldr	r3, [r2, #0]
   4:	adds	r3, #1
   6:	str	r3, [r2, #0]
   8:	bx	lr
```

task가 `ldr r3`와 `str r3` 사이에 있을 때 ISR이 같은 변수를 올리면, task의 `str`이 그 값을 덮습니다. 위의 카운터들은 한쪽만 쓰므로 괜찮습니다. 양쪽이 써야 하면 task 쪽을 critical section으로 감쌉니다([3-01](/blog/embedded/rtos/practical-internals/part3-01-critical-section)).

> ⚠️ ISR에서 `printf()`를 부름

115200 baud로 40자를 기다리며 내보내면 3 ms가 넘습니다. 그동안 바이트가 40개 가까이 옵니다. 원인을 찾으려고 넣은 출력이 ①을 만듭니다. 값만 세고 task에서 출력합니다.

> ⚠️ 이름에 `FromISR`이 없는 함수를 부름

Cortex-M3 포트에서는 `xQueueSend()`가 critical section에 들어가다 [438행의 `configASSERT`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM3/port.c#L438)에 걸립니다. 재현하는 코드는 [Recipe 6-01](/blog/embedded/modern-recipes/part6-01-rtos-decision#새로-생기는-고장)에 있습니다.

## 정리

- ISR은 잃기 전에 옮기고, 센 뒤, task를 깨웁니다. 기다리는 일과 긴 일은 task가 합니다.
- 수신 레지스터에서 잃으면 ISR이 늦은 것이고, queue에서 잃으면 task가 늦은 것입니다. 처방이 다릅니다.
- queue 길이는 task가 못 꺼내는 가장 긴 시간으로 계산합니다. 처리가 오는 속도보다 느리면 길이로는 풀리지 않습니다.
- 커널 함수를 부르는 인터럽트는 경계와 같거나 덜 급하게 둡니다. `configASSERT`를 켜 두면 어겼을 때 바로 압니다.

다음 편 [1-06](/blog/embedded/rtos/practical-internals/part1-06-sync-basics)에서는 task끼리 함께 쓰는 값이 어긋나는 문제를 다룹니다.

## 직접 돌려 보기

[1-06의 `build.sh`](/blog/embedded/rtos/practical-internals/part1-06-sync-basics#직접-돌려-보기)와 커널 소스, [3-07의 `FreeRTOSConfig.h`](/blog/embedded/rtos/practical-internals/part3-07-queue-impl#직접-돌려-보기)를 같은 폴더에 두고, 설정에서 `configUSE_TICK_HOOK`을 1로 바꿉니다. `sh run.sh`로 실행합니다.

```bash title="run.sh"
sh build.sh rx-length.c -o rx-length
for a in "4 0 0" "4 12 0" "8 12 0" "12 12 0" "16 12 0" "16 0 2" "32 0 2" "40 0 2"; do ./rx-length $a; done
```

<details>
<summary>rx-length.c 전체</summary>

```c title="rx-length.c"
/* One byte arrives per tick. How long must the queue be? */
#include <stdio.h>
#include <stdlib.h>
#include "FreeRTOS.h"
#include "task.h"
#include "queue.h"

enum { BYTES = 64 };
static UBaseType_t length;                /* argument 1: queue length */
static TickType_t busy, work;             /* 2: other task's work, 3: work per byte */
static QueueHandle_t rx;
static volatile unsigned sent, dropped;
static UBaseType_t most;                  /* most bytes ever waiting */

void vApplicationTickHook(void)           /* the receive interrupt */
{
    BaseType_t woken = pdFALSE;
    TickType_t now = xTaskGetTickCountFromISR();
    if (now < 10 || sent == BYTES) return;
    uint8_t byte = (uint8_t)sent++;
    if (xQueueSendFromISR(rx, &byte, &woken) != pdPASS) dropped++;
    UBaseType_t waiting = uxQueueMessagesWaitingFromISR(rx);
    if (waiting > most) most = waiting;
    portYIELD_FROM_ISR(woken);
}
static void use_cpu(TickType_t ticks)
{
    TickType_t from = xTaskGetTickCount();
    while (xTaskGetTickCount() - from < ticks) {}
}
static void rx_task(void *arg)            /* priority 2 */
{
    (void)arg;
    uint8_t byte;
    unsigned got = 0;
    while (xQueueReceive(rx, &byte, 100) == pdPASS) { got++; use_cpu(work); }
    printf("length %2u  busy %2u  work %u   got %2u  dropped %2u  most waiting %2u\n",
           (unsigned)length, (unsigned)busy, (unsigned)work, got, dropped, (unsigned)most);
    exit(0);
}
static void other_task(void *arg)         /* priority 3 */
{
    (void)arg;
    vTaskDelay(20);
    use_cpu(busy);
    vTaskSuspend(NULL);
}
int main(int argc, char **argv)
{
    if (argc != 4) return 2;
    length = (UBaseType_t)atoi(argv[1]);
    busy = (TickType_t)atoi(argv[2]);
    work = (TickType_t)atoi(argv[3]);
    rx = xQueueCreate(length, 1);
    xTaskCreate(rx_task, "rx", configMINIMAL_STACK_SIZE, NULL, 2, NULL);
    xTaskCreate(other_task, "other", configMINIMAL_STACK_SIZE, NULL, 3, NULL);
    vTaskStartScheduler();
    return 1;
}
```

</details>

macOS, Apple clang 21.0.0에서 세 번 돌렸습니다. PC가 바쁘면 `dropped`와 `most waiting`이 1에서 2쯤 달라집니다. tick을 한 바이트 시간으로 삼은 것이라 UART나 레지스터 넘침(①)은 보여 주지 않습니다. QEMU 실험은 FreeRTOS V11.2.0 `ARM_CM3`, arm-none-eabi-gcc 16.2.0 `-O2`, QEMU 11.1.3 `mps2-an385 -icount shift=5`에서 얻었고 전체 코드는 싣지 않았습니다. 보드에서는 돌리지 않았고, overrun을 세는 조각은 ST의 헤더로 컴파일만 했습니다.

## 근거 자료

- FreeRTOS V11.2.0 [`queue.h`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/queue.h), [`task.h` L2589-L2610](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/task.h#L2589-L2610): `FromISR` 함수의 반환값, 알림이 합쳐지는 방식
- 같은 버전 [`ARM_CM3/port.c`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM3/port.c#L426-L440): ISR인지, 우선순위가 경계 안인지 확인하는 두 검사
- Arm DDI 0403E.b(Armv7-M Architecture Reference Manual) B1.5.4: 예외 우선순위와 선점
- Linux v6.12 [`napi.rst`](https://github.com/torvalds/linux/blob/v6.12/Documentation/networking/napi.rst): 인터럽트를 끄고 정한 개수만큼 처리하는 방식

## 관련 항목

- [1-04: Preemption과 Cooperation](/blog/embedded/rtos/practical-internals/part1-04-preemption) — ISR의 요청으로 task가 바뀌는 자리
- [3-09: ISR-safe API 설계](/blog/embedded/rtos/practical-internals/part3-09-isr-safe-api) — `FromISR` 함수가 커널 안에서 하는 일
- [Recipe 6-09: ISR-Safe API 설계](/blog/embedded/modern-recipes/part6-09-isr-api) — queue 대신 ring buffer로 ISR과 task를 잇기
