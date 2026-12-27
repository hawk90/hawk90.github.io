---
title: "Cortex-M 인터럽트 핸들링 — NVIC·Priority·Vector·EXTI"
slug: "embedded/modern-recipes/part4-05-interrupt-handling"
date: 2026-04-13T09:39:00
description: "폴링하던 버튼을 STM32F407의 인터럽트로 옮깁니다. EXTI와 NVIC를 켜는 순서, ISR 이름이 벡터 테이블에 들어가는 방법, 그리고 버튼·타이머·UART의 우선순위 숫자를 마감 시간으로 정하고 계산으로 확인하는 방법을 다룹니다."
series: "Modern Embedded Recipes"
seriesOrder: 39
tags: [recipes, bare-metal, interrupt]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **"요청하는 쪽과 받는 쪽을 모두 켜고, 우선순위는 마감이 짧은 순서로 정합니다."** 주변장치, 인터럽트 컨트롤러(NVIC), 인터럽트가 부르는 함수(ISR)의 이름 가운데 하나라도 어긋나면 ISR은 실행되지 않습니다. 실행된 뒤에는 누가 누구를 기다리게 하는지가 문제가 됩니다.

## 어떤 상황에서 쓰나

`main()`의 루프가 한 바퀴 돌 때마다 버튼 핀을 읽는 펌웨어가 있습니다. 화면 갱신을 넣자 한 바퀴가 80 ms로 늘었고, 50 ms쯤 짧게 누른 버튼이 가끔 무시됩니다. 핀을 읽는 두 순간 사이에 눌렀다 뗐기 때문입니다.

폴링으로 충분한지는 두 시간을 비교하면 됩니다. **루프 한 바퀴의 최댓값이 신호가 남아 있는 가장 짧은 시간보다 짧으면** 놓치지 않습니다. 이 버튼은 80 ms와 50 ms라 놓칩니다. 115200 baud로 들어오는 UART(Universal Asynchronous Receiver/Transmitter) 바이트는 다음 바이트가 올 때까지 86.8 µs만 남아 있으므로 여유가 더 적습니다.

이 글은 이 버튼을 인터럽트로 옮깁니다. 그다음 1 ms 타이머와 UART 수신을 더해 세 인터럽트의 우선순위를 정합니다. 기준은 STM32F407(Cortex-M4)이고, 레지스터 이름은 ST의 CMSIS 헤더를 따릅니다. NVIC의 동작은 QEMU 11.1.3의 `netduinoplus2`(STM32F405)에서 확인했습니다. 핀과 주변장치 코드는 컴파일만 했습니다.

## 핵심 개념

### 요청이 지나는 세 곳

NVIC(Nested Vectored Interrupt Controller)는 코어에 붙어 있는 인터럽트 접수처입니다. 칩의 주변장치가 요청을 올리면 받을지, 언제 실행할지를 정합니다. 그래서 켜는 곳도 한 군데가 아닙니다.

| 곳 | 할 일 | 빠뜨렸을 때 |
| --- | --- | --- |
| 주변장치 | 어떤 사건을 요청으로 올릴지 고르고 허용 | 요청이 생기지 않음 |
| NVIC | 해당 IRQ 번호의 우선순위를 정하고 허용 | 요청이 기다리기만 함 |
| 벡터 테이블 | 정해진 이름으로 ISR(Interrupt Service Routine)을 작성 | 엉뚱한 무한 루프로 감 |

IRQ(Interrupt Request) 번호는 칩 제조사가 정합니다. 버튼이 PC13에 있으면 핀 번호 13을 맡는 EXTI13을 쓰고, EXTI10부터 EXTI15까지는 `EXTI15_10_IRQn`(40번) 하나를 함께 씁니다. EXTI(External Interrupt/Event Controller)는 핀의 엣지를 요청으로 바꾸는 주변장치입니다.

NVIC에는 IRQ마다 다음 상태가 있습니다.

| 상태 | 레지스터 | 뜻 |
| --- | --- | --- |
| 허용(enable) | `ISER`로 켜고 `ICER`로 끔 | 꺼져 있어도 요청은 기록됨 |
| 대기(pending) | `ISPR`, `ICPR` | 요청이 왔고 아직 실행 전 |
| 실행 중(active) | `IABR` | ISR이 시작했고 아직 끝나지 않음 |
| 우선순위 | `IPR` | 작을수록 급함 |

직접 쓸 때는 CMSIS 함수를 부릅니다.

```c
NVIC_SetPriority(EXTI15_10_IRQn, 12);   // smaller number = more urgent
NVIC_EnableIRQ(EXTI15_10_IRQn);         // start accepting
NVIC_DisableIRQ(EXTI15_10_IRQn);        // stop accepting, requests still become pending
```

### 이름이 벡터 테이블에 들어가는 방법

코어는 ISR의 이름을 모릅니다. 벡터 테이블에 적힌 주소로 갈 뿐입니다. IRQ n의 주소는 테이블의 `0x40 + 4n`에 있습니다. 앞의 16칸은 스택 시작값과 리셋, HardFault 같은 코어 예외가 씁니다([2-04](/blog/embedded/modern-recipes/part2-04-cortex-m-exceptions#1-vector-table)).

| IRQ | 번호 | 오프셋 | 테이블에 적힌 이름 |
| --- | ---: | --- | --- |
| 워치독 | 0 | `0x40` | `WWDG_IRQHandler` |
| EXTI0 | 6 | `0x58` | `EXTI0_IRQHandler` |
| TIM2 | 28 | `0xB0` | `TIM2_IRQHandler` |
| USART1 | 37 | `0xD4` | `USART1_IRQHandler` |
| EXTI10~15 | 40 | `0xE0` | `EXTI15_10_IRQHandler` |

이 이름은 ST의 startup 파일에 있습니다. 그리고 이름마다 다음 두 줄이 붙어 있습니다.

```text
   .weak      EXTI15_10_IRQHandler
   .thumb_set EXTI15_10_IRQHandler,Default_Handler
```

"같은 이름의 함수가 따로 없으면 `Default_Handler`를 쓴다"는 뜻입니다. `Default_Handler`는 제자리를 도는 무한 루프입니다. C로 같은 이름의 함수를 만들면 링커가 그 주소를 대신 넣습니다. **이름이 한 글자라도 다르면 링크는 성공하고 무한 루프가 남습니다.** 이름은 외워 쓰지 말고 startup 파일의 `.word` 목록에서 복사합니다.

C++ 파일에 ISR을 쓸 때도 같은 일이 생깁니다. C++ 컴파일러가 함수 이름을 바꾸므로 `extern "C"`를 붙입니다.

### 우선순위 숫자

숫자가 **작을수록** 급합니다. 실행 중인 ISR을 끊고 들어가는 것을 선점(preemption)이라고 하며, 더 작은 숫자만 할 수 있습니다. 숫자가 같으면 먼저 시작한 ISR이 끝날 때까지 기다립니다. 같은 숫자의 요청이 여럿 기다리면 IRQ 번호가 작은 쪽이 먼저입니다.

STM32F4는 우선순위에 4비트를 쓰므로 0부터 15까지 넣습니다. 리셋 직후에는 모두 0입니다. 곧 **아무것도 정하지 않으면 어느 ISR도 다른 ISR을 끊지 못합니다.**

4비트를 다시 둘로 나눠 앞쪽만 선점에 쓰는 설정(priority grouping)도 있습니다. 리셋값에서는 네 비트를 모두 선점에 쓰므로 이 글은 그대로 둡니다. FreeRTOS도 네 비트를 모두 선점에 쓰도록 요구합니다. `configASSERT`를 정의해 두면 ISR에서 FreeRTOS 함수를 부를 때 이 설정을 검사합니다([port.c](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM4F/port.c)). 비트를 나누는 표는 [2-04](/blog/embedded/modern-recipes/part2-04-cortex-m-exceptions#4-priority와-grouping)에 있습니다.

## 버튼을 인터럽트로 옮기기

### 1. 막아 둔 채 설정하고 마지막에 엽니다

버튼은 누르면 PC13이 GND에 닿는다고 가정합니다. 그래서 풀업을 켜고 하강 엣지를 받습니다. `gpio_init()`은 [4-03](/blog/embedded/modern-recipes/part4-03-gpio-driver)의 드라이버입니다.

```c
/* button.c: PC13, pressed = low */
#include "gpio.h"

volatile uint32_t button_count;

void EXTI15_10_IRQHandler(void) {
    if (EXTI->PR & EXTI_PR_PR13) {
        EXTI->PR = EXTI_PR_PR13;                 // write 1 to clear, before the work
        button_count++;
    }
}

void button_init(void) {
    RCC->AHB1ENR |= RCC_AHB1ENR_GPIOCEN;
    RCC->APB2ENR |= RCC_APB2ENR_SYSCFGEN;        // EXTICR is inside SYSCFG
    (void)RCC->APB2ENR;                          // read back: wait for the clock enable

    gpio_init(GPIOC, 13, &(gpio_config_t){ .mode = GPIO_MODE_INPUT, .pull = GPIO_PULL_UP });

    // EXTI13: port C, falling edge only
    SYSCFG->EXTICR[3] = (SYSCFG->EXTICR[3] & ~SYSCFG_EXTICR4_EXTI13) | SYSCFG_EXTICR4_EXTI13_PC;
    EXTI->RTSR &= ~EXTI_RTSR_TR13;
    EXTI->FTSR |=  EXTI_FTSR_TR13;

    EXTI->PR = EXTI_PR_PR13;                     // drop an edge seen during setup
    NVIC_ClearPendingIRQ(EXTI15_10_IRQn);

    NVIC_SetPriority(EXTI15_10_IRQn, 12);        // chosen below
    EXTI->IMR |= EXTI_IMR_MR13;                  // open EXTI, then the NVIC
    NVIC_EnableIRQ(EXTI15_10_IRQn);
}
```

순서에는 이유가 있습니다. `RTSR`을 쓰는 동안 상승 엣지가 오면 요청 기록이 남을 수 있습니다(RM0090 12.3.3절). `FTSR`로 하강 엣지를 고른 뒤 아직 열지 않은 사이에 온 하강 엣지도 `PR`에 기록됩니다. 그대로 허용하면 버튼을 누르지 않았는데 ISR이 한 번 실행됩니다. 그래서 기록을 지운 뒤 엽니다. 우선순위도 허용하기 전에 정합니다.

`EXTICR[3]`은 매뉴얼의 `EXTICR4`입니다. 배열은 0부터, 매뉴얼은 1부터 셉니다. 핀 13은 `13 / 4 = 3`번 배열에 있습니다.

### 2. 플래그는 주변장치에 맞게 지웁니다

`EXTI->PR`은 요청이 왔다는 기록입니다. 지우지 않으면 요청선이 켜진 채로 남아 ISR이 끝나자마자 다시 실행되고, `main()`은 거의 진행하지 못합니다. NVIC의 대기 표시는 ISR에 들어갈 때 저절로 지워지지만, 주변장치의 플래그는 직접 지웁니다.

지우는 방법은 주변장치마다 다릅니다. 1 ms마다 요청을 올리는 TIM2와 비교합니다. TIM2에는 [4-04](/blog/embedded/modern-recipes/part4-04-clock-setup)의 설정에서 84 MHz가 들어갑니다.

```c
/* tick.c: TIM2 at 84 MHz -> 1 kHz */
#include "stm32f4xx.h"

volatile uint32_t ms_count;

void TIM2_IRQHandler(void) {
    if (TIM2->SR & TIM_SR_UIF) {
        TIM2->SR = ~TIM_SR_UIF;                  // write 0 to clear, 1 = no change
        ms_count++;
    }
}

void tick_init(void) {
    RCC->APB1ENR |= RCC_APB1ENR_TIM2EN;
    (void)RCC->APB1ENR;
    TIM2->PSC = 84 - 1;                          // 1 MHz
    TIM2->ARR = 1000 - 1;                        // 1 ms
    TIM2->EGR = TIM_EGR_UG;                      // load PSC now, not at the first overflow
    TIM2->SR  = 0;                               // UG also set UIF
    TIM2->DIER = TIM_DIER_UIE;
    NVIC_SetPriority(TIM2_IRQn, 8);              // chosen below
    NVIC_EnableIRQ(TIM2_IRQn);
    TIM2->CR1 = TIM_CR1_CEN;
}
```

`UIF`(Update Interrupt Flag)는 카운터가 `ARR`까지 센 뒤 0으로 돌아갈 때 서는 플래그입니다. EXTI는 1을, TIM은 0을 써서 지웁니다. 둘 다 읽지 않고 **대입 한 번**으로 끝냅니다. `TIM2->SR &= ~TIM_SR_UIF`로 쓰면 읽고 쓰는 사이에 새로 선 다른 플래그까지 지울 수 있습니다. [4-02](/blog/embedded/modern-recipes/part4-02-mmio-access)에서 본 읽고-고치고-쓰기 문제와 같습니다.

`EGR` 줄이 없으면 첫 주기가 짧습니다. `PSC`에 쓴 값은 다음 갱신 때 적용되므로, 첫 1000번은 84 MHz로 세어 12 µs 만에 첫 인터럽트가 옵니다.

### 3. main()에 넘기고 잠듭니다

ISR은 횟수만 올리고, 오래 걸리는 일은 `main()`이 합니다. `on_button()`은 화면을 바꾸는 등의 응용 코드입니다.

```c
void button_init(void);
void tick_init(void);
void on_button(void);
void clock_init_168mhz(void);                    // 4-04
extern volatile uint32_t button_count;

int main(void) {
    uint32_t seen = 0;
    clock_init_168mhz();                         // first: tick_init() assumes 84 MHz
    button_init();
    tick_init();
    for (;;) {
        if (seen == button_count) {
            __WFE();                             // sleep until an event or interrupt
            continue;
        }
        seen++;
        on_button();
    }
}
```

`button_count`에는 `volatile`이 필요합니다. 없으면 컴파일러가 값을 한 번만 읽고 루프를 돌 수 있습니다. 쓰는 곳은 ISR 하나이고 `main()`은 읽기만 하므로 여기서는 이것으로 충분합니다. `main()`이 `button_count = 0`처럼 값을 고치기 시작하면 ISR이 올린 횟수를 지울 수 있습니다. 두 곳이 함께 고치는 변수는 [6-09](/blog/embedded/modern-recipes/part6-09-isr-api)에서 다룹니다.

비교한 직후, 잠들기 직전에 버튼이 눌리면 어떻게 될까요? 잠든 채 놓치지는 않습니다. ISR에서 돌아오는 동작이 코어의 이벤트 표시를 세우고, `__WFE()`(Wait For Event)는 그 표시가 있으면 지우기만 하고 바로 돌아옵니다. `__WFI()`(Wait For Interrupt)에는 이런 표시가 없으므로 같은 자리에 그대로 바꿔 넣으면 다음 인터럽트까지 잠들 수 있습니다.

## 우선순위 정하기

버튼에 12, TIM2에 8을 넣었습니다. 이 숫자는 어디서 왔을까요? 이제 USART1 수신을 더하고, TIM2의 ISR에서 100 µs짜리 필터 계산을 한다고 합시다. 실행 시간은 이 예에서 정한 값이고, 실제로는 자기 코드를 재서 넣습니다.

| ISR | 실행 시간 | 마감 | 마감의 근거 |
| --- | ---: | ---: | --- |
| `USART1` | 2 µs | 86.8 µs | 다음 바이트가 다 도착하기 전에 읽어야 함 |
| `TIM2` | 100 µs | 1000 µs | 다음 요청이 오기 전에 끝나야 함 |
| 버튼 | 1 µs | 50 ms | 이보다 늦으면 사람이 느낀다고 정함 |

### 모두 같은 숫자일 때

TIM2의 ISR이 막 시작했을 때 바이트 A가 도착하면 USART1은 기다립니다. 100 µs 뒤에야 A를 읽는데, 그 전에 바이트 B가 도착합니다. A가 아직 수신 레지스터에 있어 B는 들어갈 곳이 없고, 사라집니다.

![TIM2 ISR이 100 µs 실행되는 동안 USART1에 바이트가 도착한다. 같은 우선순위면 90 µs를 기다리다 다음 바이트를 잃고, USART1이 더 급하면 두 바이트를 바로 읽고 TIM2가 이어서 실행된다](/images/blog/modern-recipes/diagrams/part4-05-priority-wait.svg)

그림에서 A는 TIM2가 시작하고 10 µs 뒤에 도착합니다. USART1 ISR의 너비는 보이도록 늘렸습니다.

### 마감이 짧은 쪽에 작은 숫자를 줍니다

출발점은 간단합니다. 마감이 짧은 순서로 작은 숫자를 줍니다. USART1에 5, TIM2에 8, 버튼에 12입니다. 0부터 채우지 않고 사이를 띄운 것은 나중에 끼워 넣기 위해서입니다. FreeRTOS를 쓸 계획이라면 `...FromISR()` 함수를 부르는 ISR은 `configMAX_SYSCALL_INTERRUPT_PRIORITY`가 정한 숫자보다 급하면 안 된다는 조건도 있습니다([10-07](/blog/embedded/modern-recipes/part10-07-interrupt-debugging#급한-isr에서-freertos-함수를-부릅니다)).

숫자를 정했으면 마감에 들어오는지 더해 봅니다. 가장 나쁜 경우에 기다리는 것은 세 가지입니다.

1. 인터럽트를 막아 둔 구간 가운데 가장 긴 것
2. 숫자가 같은 다른 ISR
3. 숫자가 더 작은 ISR이 그동안 실행된 시간 전부

이 예에서 막아 둔 구간이 없다고 하고, 마감까지 걸리는 시간을 계산했습니다.

| ISR | 자기 시간 | 끼어드는 시간 | 끝날 때까지 | 마감 |
| --- | ---: | --- | ---: | ---: |
| `USART1` (5) | 2 µs | 없음 | 2 µs | 86.8 µs |
| `TIM2` (8) | 100 µs | USART1 두 번, 4 µs | 104 µs | 1000 µs |
| 버튼 (12) | 1 µs | TIM2 한 번 100 µs, USART1 두 번 4 µs | 105 µs | 50 ms |

셋 다 들어옵니다. 우선순위가 모두 같았다면 USART1은 자기 시간 2 µs에 TIM2의 100 µs와 버튼의 1 µs를 더해 103 µs로, 86.8 µs를 넘습니다. ISR에 들어가고 나오는 시간은 뺐습니다. Cortex-M4의 진입은 메모리 대기가 없을 때 최대 12클록이라([2-04](/blog/embedded/modern-recipes/part2-04-cortex-m-exceptions#3-tail-chaining과-late-arrival)) 168 MHz에서 0.1 µs가 안 되므로 이 예의 결론은 바뀌지 않습니다.

### 숫자로 풀리지 않는 경우

마감 순서는 출발점일 뿐입니다. 합이 마감을 넘으면 ISR을 줄이는 것이 먼저입니다. 숫자를 같게 두면 끼어드는 횟수가 줄어 맞는 경우도 있지만, 급한 ISR이 기다리는 시간은 늘어납니다. 그래서 숫자를 바꿀 때마다 모든 ISR을 다시 계산합니다. 다음은 숫자만으로 풀기 어려운 경우입니다.

- **막아 둔 구간이 길 때.** `main()`이 `__disable_irq()`로 100 µs를 막으면 USART1이 가장 급해도 바이트를 잃습니다. 막는 구간을 줄여야 합니다.
- **급한 ISR이 길 때.** USART1의 ISR이 30 µs로 늘면 TIM2의 100 µs를 끝내는 동안 두 번 끼어들어 160 µs가 됩니다. 마감이 150 µs였다면 어떤 숫자로도 셋을 모두 맞추지 못합니다. TIM2를 USART1과 같거나 더 급하게 두면 이번에는 USART1이 100 µs 넘게 기다립니다. 긴 일을 `main()`으로 옮깁니다.
- **요청이 잦을 때.** 여러 요청은 대기 표시 하나로 합쳐집니다. UART를 더 빠르게 받으려면 우선순위보다 DMA가 맞습니다([4-10](/blog/embedded/modern-recipes/part4-10-dma-basics)).

위의 예도 TIM2의 필터를 `main()`으로 옮기면 모두 같은 숫자로 두어도 됩니다. 세 ISR이 2 µs, 2 µs, 1 µs라면 더해도 5 µs이기 때문입니다. **ISR을 짧게 만드는 것이 먼저이고, 숫자 정하기는 그다음입니다.**

## 측정 / 동작 확인

### QEMU에서 선점 보기

숫자가 정말 이렇게 동작하는지 확인합니다. TIM2의 ISR(우선순위 10) 안에서 EXTI0를 소프트웨어로 요청하고, EXTI0의 ISR이 중간에 끼어드는지 끝난 뒤 실행되는지를 글자로 남깁니다. `[`와 `]`는 TIM2 ISR의 시작과 끝, `0`은 EXTI0 ISR입니다. 결과는 디버거 통로로 글자를 내보내는 semihosting으로 찍습니다.

<details>
<summary><code>int_test.c</code>와 빌드 방법</summary>

```c
/* int_test.c */
/* NVIC behaviour on QEMU netduinoplus2 (STM32F405), output via semihosting */
#include "stm32f4xx.h"

void __libc_init_array(void) { }     /* ST startup calls it; no C++ ctors here */

static void sh_write0(const char *s) {
    register uint32_t r0 __asm("r0") = 0x04; register const char *r1 __asm("r1") = s;
    __asm volatile ("bkpt 0xab" : "+r"(r0) : "r"(r1) : "memory");
}
static void sh_hex(uint32_t v) {
    char b[11] = "0x00000000"; for (int i = 0; i < 8; i++) b[9 - i] = "0123456789abcdef"[(v >> (4 * i)) & 0xf];
    sh_write0(b);
}
static void sh_exit(void) {
    register uint32_t r0 __asm("r0") = 0x18; register uint32_t r1 __asm("r1") = 0x20026;
    __asm volatile ("bkpt 0xab" : "+r"(r0) : "r"(r1) : "memory");
}

static char trace[64]; static volatile int ti;
static void mark(char c) { if (ti < 63) trace[ti++] = c; }

void EXTI0_IRQHandler(void)     { mark('0'); }
#ifdef TYPO
void Exti15_10_IRQHandler(void) { mark('E'); }   /* wrong case: never in the vector table */
#else
void EXTI15_10_IRQHandler(void) { mark('E'); }
#endif
static volatile int g_flag, wfe_mode, use_sev;
void TIM2_IRQHandler(void) {
    TIM2->SR = ~TIM_SR_UIF;                  /* clear only UIF (HAL __HAL_TIM_CLEAR_IT form) */
    if (wfe_mode) { g_flag = 1; if (use_sev) __SEV(); return; }
    mark('[');
    NVIC_SetPendingIRQ(EXTI0_IRQn);          /* higher or equal priority? */
    mark(']');
    TIM2->CR1 = 0;                           /* one shot for this test */
}

static void run_tim2_once(void) {
    ti = 0;
    TIM2->PSC = 84 - 1; TIM2->ARR = 1000 - 1; TIM2->CNT = 0;
    TIM2->DIER = TIM_DIER_UIE; TIM2->CR1 = TIM_CR1_CEN;
    while (TIM2->CR1 & TIM_CR1_CEN) { }
    for (volatile int i = 0; i < 1000; i++) { }
    trace[ti] = 0; sh_write0(trace); sh_write0("\n");
}

int main(void) {
    NVIC_SetPriorityGrouping(0);
    RCC->APB1ENR |= RCC_APB1ENR_TIM2EN;

    /* 1. pending while disabled */
    NVIC_SetPendingIRQ(EXTI15_10_IRQn);
    sh_write0("ISPR[1] while disabled = "); sh_hex(NVIC->ISPR[1]); sh_write0("\n");
    NVIC_SetPriority(EXTI15_10_IRQn, 8);
    NVIC_EnableIRQ(EXTI15_10_IRQn);
    trace[ti] = 0; sh_write0("after enable: "); sh_write0(trace); sh_write0("\n");

    /* 2. preemption: TIM2 prio 10 pends EXTI0 */
    NVIC_SetPriority(TIM2_IRQn, 10); NVIC_EnableIRQ(TIM2_IRQn); NVIC_EnableIRQ(EXTI0_IRQn);
    NVIC_SetPriority(EXTI0_IRQn, 4);  sh_write0("EXTI0 prio 4 : "); run_tim2_once();
    NVIC_SetPriority(EXTI0_IRQn, 10); sh_write0("EXTI0 prio 10: "); run_tim2_once();
    NVIC_SetPriority(EXTI0_IRQn, 12); sh_write0("EXTI0 prio 12: "); run_tim2_once();
    NVIC_SetPriority(EXTI0_IRQn, 9);  sh_write0("EXTI0 prio 9 : "); run_tim2_once();

    /* 3. PRIGROUP 6: group = bit 7 only. prio 9 (0x90) and 10 (0xA0) share group 1 */
    NVIC_SetPriorityGrouping(6);
    NVIC_SetPriority(EXTI0_IRQn, 9);  sh_write0("PRIGROUP 6, EXTI0 prio 9: "); run_tim2_once();

    /* 4. WFE loop woken by TIM2 (periodic) */
    NVIC_SetPriorityGrouping(0);
    for (use_sev = 1; use_sev >= 0; use_sev--) {
        int handled = 0; wfe_mode = 1;
        TIM2->CNT = 0; TIM2->CR1 = TIM_CR1_CEN;
        while (handled < 3) {
            if (!g_flag) { __WFE(); }
            else { g_flag = 0; handled++; }
        }
        TIM2->CR1 = 0; wfe_mode = 0;
        sh_write0(use_sev ? "WFE loop with __SEV(): 3 events handled\n"
                          : "WFE loop without __SEV(): 3 events handled\n");
    }

    sh_write0("__NVIC_PRIO_BITS = "); sh_hex(__NVIC_PRIO_BITS); sh_write0("\n");
    sh_exit();
    return 0;
}
```

`stm32f411.ld`는 [4-01](/blog/embedded/modern-recipes/part4-01-first-baremetal#3-linker-script-최소-골격)의 링커 스크립트이고, `cmsis-device-f4`와 `CMSIS_6`는 ST와 Arm의 공개 저장소를 받은 폴더입니다.

```bash
T=cmsis-device-f4/Source/Templates
arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -mfloat-abi=soft -ffreestanding -nostdlib -O2 -Wall \
    -DSTM32F405xx -ICMSIS_6/CMSIS/Core/Include -Icmsis-device-f4/Include \
    -T stm32f411.ld -o int_test.elf $T/gcc/startup_stm32f405xx.s $T/system_stm32f4xx.c int_test.c
qemu-system-arm -M netduinoplus2 -nographic -semihosting -kernel int_test.elf -serial null -monitor none
```

</details>

```text
ISPR[1] while disabled = 0x00000100
after enable: E
EXTI0 prio 4 : [0]
EXTI0 prio 10: []0
EXTI0 prio 12: []0
EXTI0 prio 9 : [0]
PRIGROUP 6, EXTI0 prio 9: []0
WFE loop with __SEV(): 3 events handled
WFE loop without __SEV(): 3 events handled
__NVIC_PRIO_BITS = 0x00000004
```

| 출력 | 뜻 |
| --- | --- |
| `ISPR[1] = 0x00000100` | 허용하지 않은 IRQ 40도 대기 표시는 섭니다. 40번은 `ISPR[1]`의 8번 비트입니다. 보드에서 ISR이 안 들어올 때도 디버거의 `p/x NVIC->ISPR[1]`로 이 비트부터 봅니다. 서 있으면 NVIC의 허용과 우선순위를, 0이면 주변장치의 설정을 봅니다 |
| `after enable: E` | 허용하는 순간 기다리던 요청이 실행됩니다. `button_init()`에서 먼저 지운 이유입니다 |
| 4와 9는 `[0]` | TIM2의 10보다 작으면 중간에 끼어듭니다 |
| 10과 12는 `[]0` | 같거나 크면 TIM2가 끝난 뒤 실행됩니다 |
| `PRIGROUP 6`에서 9는 `[]0` | 선점에 맨 위 비트 하나만 쓰면 9(`0x90`)와 10(`0xA0`)이 같은 묶음이 됩니다 |
| `WFE` 두 줄 | ISR에서 `__SEV()`로 이벤트를 따로 보내지 않아도 세 번 모두 처리했습니다 |

QEMU로 볼 수 있는 것은 순서까지입니다. 이 모델의 TIM2는 84 MHz가 아니라 1 GHz로 세므로 주기는 맞지 않고, `__WFE()`에서 정말 잠들었는지도 알 수 없습니다. 이 TIM 모델은 요청을 짧은 펄스로 내보내서, 플래그를 지우지 않아 ISR이 되풀이되는 증상도 나타나지 않습니다.

### 이름을 틀렸을 때의 모습

같은 파일을 `-DTYPO`로 빌드하면 핸들러 이름이 `Exti15_10_IRQHandler`가 됩니다. 경고 없이 링크되고, `arm-none-eabi-nm`에는 두 이름이 따로 보입니다. 주소는 컴파일러와 헤더의 버전에 따라 달라집니다.

```text
080001ec T Default_Handler
08000340 T Exti15_10_IRQHandler
080001ec W EXTI15_10_IRQHandler
```

테이블에 들어가는 `EXTI15_10_IRQHandler`가 `W`(weak)이고 `Default_Handler`와 주소가 같습니다. 직접 만든 함수가 들어갔다면 `T`로 나옵니다. **보드에 올리기 전에 이 한 글자로 확인할 수 있습니다.** 실행하면 첫 줄만 찍고 멈춥니다. 그때의 레지스터입니다.

```text
ISPR[1] while disabled = 0x00000100
R12=00000100 R14=fffffff9 R15=080001ec
XPSR=21000038 --C- T handler
```

`R15`(PC)가 `Default_Handler`에 있습니다. `XPSR`의 아래 9비트 `0x38`은 56이고, 16을 빼면 40입니다. 40번 IRQ를 처리하려다 갇혔다는 뜻입니다.

### 보드에서 실행 시간 재기

우선순위 표에 넣을 실행 시간은 핀으로 잴 수 있습니다. PA5를 출력으로 설정해 두고 ISR의 처음과 끝에서 바꿉니다.

```c
void EXTI15_10_IRQHandler(void) {
    GPIOA->BSRR = GPIO_BSRR_BS5;                 // PA5 high
    if (EXTI->PR & EXTI_PR_PR13) {
        EXTI->PR = EXTI_PR_PR13;
        button_count++;
    }
    GPIOA->BSRR = GPIO_BSRR_BR5;                 // PA5 low
}
```

스코프에 보이는 펄스의 폭이 ISR 본문의 실행 시간입니다. 더 급한 ISR이 끼어들면 그 시간까지 들어가고, 진입과 복귀는 들어가지 않습니다. 버튼 핀을 다른 채널에 걸면 엣지에서 펄스까지의 간격, 곧 기다린 시간도 보입니다. 표에는 평균이 아니라 여러 번 잰 최댓값을 넣습니다.

## 자주 보는 함정

> ⚠️ ISR 안에서 시간을 기다림

`HAL_Delay()`는 SysTick의 ISR이 올리는 값을 기다립니다. SysTick보다 급하거나 같은 숫자의 ISR에서 부르면 SysTick이 실행되지 못해 영원히 기다립니다. ISR에서는 표시만 남기고 `main()`에서 기다립니다.

> ⚠️ ISR 횟수를 누른 횟수로 믿음

버튼은 한 번 눌러도 접점이 떨려 엣지가 여러 번 생깁니다. 반대로 ISR이 늦으면 엣지 여러 번이 요청 하나로 합쳐집니다. `button_count`가 실제와 다를 때 가려내는 방법은 [10-07](/blog/embedded/modern-recipes/part10-07-interrupt-debugging)에 있습니다.

> ⚠️ 함께 쓰는 IRQ에서 한 라인만 확인함

EXTI10부터 EXTI15까지는 ISR이 하나입니다. 12번도 켰는데 13번만 확인하면 12번의 플래그가 지워지지 않아 ISR이 끝없이 되풀이됩니다. 켠 라인을 모두 확인하고 지웁니다.

> ⚠️ 부동소수점을 쓰면 스택이 더 필요함

부동소수점을 쓰던 코드가 끊기면 스택에 32바이트가 아니라 104바이트가 쌓입니다. 기준은 **끊긴 쪽**입니다. ISR이 `float`을 쓰지 않아도 `main()`이 쓰고 있었다면 104바이트입니다. 선점이 겹칠수록 이 크기가 더해지므로, 우선순위를 여러 단계로 나눴다면 단계 수만큼 메인 스택에 여유를 둡니다.

## 정리

- 루프 한 바퀴가 신호보다 길 때 인터럽트로 옮깁니다. 주변장치와 NVIC를 모두 켜고, 이름은 startup 파일에서 복사합니다.
- 설정하는 동안은 막아 두고, 남은 기록을 지운 뒤 엽니다. ISR에서는 주변장치의 플래그를 먼저 지웁니다.
- 마감이 짧은 ISR에 작은 숫자를 주고, 자기 시간과 끼어드는 시간을 더해 마감과 비교합니다.
- 합이 마감을 넘으면 ISR의 길이와 막아 둔 구간부터 줄이고, 숫자를 바꿨다면 모두 다시 계산합니다.

다음 편은 [4-06: SysTick 타이머](/blog/embedded/modern-recipes/part4-06-systick-timer)입니다. TIM2 대신 코어에 들어 있는 타이머로 1 ms를 세고 시간 제한을 만듭니다.

## 참고 자료

- [Armv7-M Architecture Reference Manual](https://developer.arm.com/documentation/ddi0403/latest/) DDI 0403E.b — B1.5.4는 우선순위와 선점, B1.5.18은 이벤트 표시와 `WFE`, B3.4.1은 요청이 다시 대기 상태가 되는 조건
- [RM0090](https://www.st.com/resource/en/reference_manual/rm0090-stm32f407-advanced-armbased-32bit-mcus-stmicroelectronics.pdf) Rev 23 — 12.3절은 EXTI 레지스터(12.3.3절의 주는 `RTSR`을 쓰는 동안의 엣지), 18.3.1절은 `PSC`가 적용되는 시점, 30.3.3절은 USART 수신 넘침
- [cmsis-device-f4](https://github.com/STMicroelectronics/cmsis-device-f4) — IRQ 번호(`stm32f407xx.h`)와 핸들러 이름(`startup_stm32f407xx.s`)

## 관련 항목

- [2-04: Cortex-M4 예외 처리](/blog/embedded/modern-recipes/part2-04-cortex-m-exceptions) — 코어가 예외에 들어가고 나올 때 하는 일
- [4-04: 클럭 설정](/blog/embedded/modern-recipes/part4-04-clock-setup) — TIM2에 84 MHz가 들어가는 이유
- [10-07: 인터럽트 진단](/blog/embedded/modern-recipes/part10-07-interrupt-debugging) — 안 들어오거나, 두 번 들어오거나, 가끔 빠질 때
- [Practical RTOS Internals 1-05: 인터럽트와 RTOS](/blog/embedded/rtos/practical-internals/part1-05-interrupts-rtos) — RTOS가 있을 때의 우선순위 경계
