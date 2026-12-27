---
title: "인터럽트 누락·중복 진단 — Priority·Pending·Re-entry 추적"
slug: "embedded/modern-recipes/part10-07-interrupt-debugging"
date: 2026-04-19T09:06:00
description: "버튼을 열 번 눌렀는데 ISR 횟수가 0, 8, 13으로 나올 때 어디를 볼지 정리합니다. 카운터 두 개와 소프트웨어로 넣는 가짜 요청으로 핀·EXTI·NVIC·우선순위 가운데 끊긴 곳을 찾고, 두 번 실행되거나 합쳐지는 원인을 가립니다."
series: "Modern Embedded Recipes"
seriesOrder: 117
tags: [recipes, debugging, interrupt, nvic]
topics: ["embedded"]
---

## 한 줄 요약

> **"ISR에 들어온 횟수와 실제로 처리한 이벤트 수를 따로 셉니다."** 두 숫자를 실제 이벤트 수와 비교하면 못 들어온 것인지, 헛들어온 것인지, 하나로 합쳐진 것인지 갈립니다.

## 어떤 상황에서 쓰나

STM32F407 보드의 PA0에 버튼을 달고 누를 때마다 인터럽트로 횟수를 셉니다. 열 번 눌렀는데 카운터가 0입니다. 다른 날은 8이고, 또 다른 날은 13입니다. 세 증상은 원인이 서로 다른데, 코드만 읽어서는 모두 "인터럽트가 이상하다"로 보입니다.

이 글은 이 버튼 하나를 따라가며 **요청이 어디서 끊기고, 어디서 늘거나 줄어드는지**를 찾습니다. ISR을 처음 만드는 방법과 우선순위의 기본 규칙은 [4-05](/blog/embedded/modern-recipes/part4-05-interrupt-handling)에 있습니다. NVIC(Nested Vectored Interrupt Controller)의 동작은 QEMU에서 확인했고, 버튼과 EXTI 쪽 코드는 컴파일만 했습니다.

## 핵심 개념 — 요청은 관문을 차례로 지납니다

EXTI(External Interrupt/Event Controller)는 핀의 엣지를 인터럽트 요청으로 바꾸는 주변장치입니다. 버튼 신호가 ISR까지 가려면 다음 길을 모두 지나야 합니다. 어느 한 곳이 막혀도 오류 메시지는 나오지 않습니다.

![버튼 요청의 경로. EXTI에서 핀·엣지 선택, PR 기록, IMR을 지나 NVIC의 ISPR과 ISER, 코어의 우선순위 비교를 거쳐 ISR에 도착함. 시험 1은 ISPR, 시험 2는 PR, 시험 3은 핀에서 요청을 넣음](/images/blog/modern-recipes/diagrams/part10-07-irq-path.svg)

위쪽 상자에 적힌 이름은 그 관문을 들여다보는 레지스터입니다. `PR`과 `ISPR`은 요청이 왔다는 기록이고, `IMR`과 `ISER`은 통과시킬지 정하는 스위치입니다. 아래쪽 주황 상자는 잠시 뒤에 쓸 세 가지 시험입니다. 길 중간에 가짜 요청을 넣어 그 뒤가 살아 있는지 봅니다.

기록하는 자리가 **비트 하나**라는 점이 중요합니다. `PR`도 `ISPR`도 "왔다"만 적고 몇 번 왔는지는 적지 못합니다. 8이 나온 날에 의심할 곳 가운데 하나입니다.

## 카운터를 두 개 둡니다

ISR에 들어올 때마다 `n_entry`를, 내 요청이 맞을 때만 `n_edge`를 올립니다.

```c
// button_irq.c: STM32F407, button on PA0 (high when pressed) -> EXTI0
#include "stm32f4xx.h"

volatile uint32_t n_entry, n_edge;

void EXTI0_IRQHandler(void)
{
    if (EXTI->PR & EXTI_PR_PR0) {
        EXTI->PR = EXTI_PR_PR0;                 /* write 1 to clear, before the work */
        n_edge++;
    }
    n_entry++;
}

void button_irq_init(void)
{
    RCC->AHB1ENR |= RCC_AHB1ENR_GPIOAEN;
    RCC->APB2ENR |= RCC_APB2ENR_SYSCFGEN;       /* EXTICR is inside SYSCFG */
    (void)RCC->APB2ENR;
    GPIOA->MODER &= ~GPIO_MODER_MODER0;         /* input */
    GPIOA->PUPDR = (GPIOA->PUPDR & ~GPIO_PUPDR_PUPD0) | GPIO_PUPDR_PUPD0_1;  /* pull-down: idle low */
    SYSCFG->EXTICR[0] = (SYSCFG->EXTICR[0] & ~SYSCFG_EXTICR1_EXTI0) | SYSCFG_EXTICR1_EXTI0_PA;
    EXTI->RTSR |= EXTI_RTSR_TR0;                /* rising edge only */
    EXTI->FTSR &= ~EXTI_FTSR_TR0;

    EXTI->PR = EXTI_PR_PR0;                     /* 1. drop an old request at the source */
    NVIC_ClearPendingIRQ(EXTI0_IRQn);           /* 2. then in the NVIC */
    NVIC_SetPriority(EXTI0_IRQn, 5);
    EXTI->IMR |= EXTI_IMR_MR0;                  /* 3. open EXTI, then the NVIC */
    NVIC_EnableIRQ(EXTI0_IRQn);
}
```

버튼은 누르면 PA0이 3.3 V에 닿는 것으로 가정했습니다. 풀다운이 없으면 누르지 않을 때 핀이 떠서 엣지가 저절로 생길 수 있습니다.

버튼을 열 번 누른 뒤 두 값을 봅니다. `n_edge`가 10이어도 안심하기는 이릅니다. 떨림으로 늘어난 만큼 다른 곳에서 빠져 우연히 맞았을 수 있으므로, 여러 번 되풀이해 봅니다.

| 결과 | 뜻 | 볼 곳 |
| --- | --- | --- |
| `n_entry` = 0 | ISR에 한 번도 못 들어옴 | [길이 끊긴 곳](#한-번도-안-들어올-때) |
| `n_entry`가 끝없이 늘어남 | 요청이 지워지지 않음 | [플래그와 오류 플래그](#isr이-끝없이-다시-들어올-때) |
| `n_entry` > `n_edge` | 내 플래그가 없는데 들어옴 | [늦게 도착한 지우기, 공유 IRQ](#내-플래그가-없는데-들어올-때) |
| `n_edge` > 10 | 엣지가 실제로 더 많았음 | [버튼의 떨림](#엣지가-실제로-더-많을-때) |
| `n_edge` < 10 | 여러 엣지가 하나로 합쳐졌거나 일부가 오지 않음 | [합쳐지는 곳](#가끔-빠질-때) |

## 한 번도 안 들어올 때

### 먼저 레지스터를 한 번에 읽습니다

`main()`이 돌고 있다면 버튼을 누른 뒤 아래 함수를 부릅니다.

```c
void irq_dump(IRQn_Type irqn)
{
    printf("IRQ%d en=%lu pend=%lu active=%lu IPR=0x%02x\n", (int)irqn,
           (unsigned long)NVIC_GetEnableIRQ(irqn), (unsigned long)NVIC_GetPendingIRQ(irqn),
           (unsigned long)NVIC_GetActive(irqn), NVIC->IP[irqn]);
    printf("PRIMASK=%lu BASEPRI=0x%02lx IPSR=%lu\n", (unsigned long)__get_PRIMASK(),
           (unsigned long)__get_BASEPRI(), (unsigned long)__get_IPSR());
    printf("EXTI IMR=0x%06lx PR=0x%06lx entry=%lu edge=%lu\n", (unsigned long)EXTI->IMR,
           (unsigned long)EXTI->PR, (unsigned long)n_entry, (unsigned long)n_edge);
}
```

`main()`까지 멈췄다면 디버거로 세우고 같은 곳을 읽습니다. IRQ 6은 각 레지스터의 6번 비트입니다.

```text
(gdb) x/1wx 0xE000E100        # NVIC_ISER0: enabled
(gdb) x/1wx 0xE000E200        # NVIC_ISPR0: pending
(gdb) x/1wx 0xE000E300        # NVIC_IABR0: active
(gdb) x/1bx 0xE000E406        # priority byte of IRQ 6
(gdb) info registers primask basepri xpsr
(gdb) x/6wx 0x40013C00        # EXTI: IMR EMR RTSR FTSR SWIER PR
```

레지스터 이름은 디버그 서버가 알려 주는 대로 써야 합니다. OpenOCD 0.12.0이라면 `xpsr` 대신 `xPSR`입니다. 연결 방법은 [10-03](/blog/embedded/modern-recipes/part10-03-gdb-remote-debug)에 있습니다. `xpsr`의 아래 9비트가 IPSR이고, 지금 실행 중인 예외의 번호입니다. 0이면 평소 코드, 16 이상이면 IRQ 번호에 16을 더한 값입니다.

`pend`가 1이면 요청은 NVIC까지 왔습니다. 막은 것은 그 뒤에 있습니다.

| `pend` = 1일 때 읽은 값 | 막은 것 |
| --- | --- |
| `en` = 0 | NVIC에서 켜지 않음 |
| `PRIMASK` = 1 | `__disable_irq()` 뒤에 풀지 않음 |
| `BASEPRI`가 0이 아니고 `IPR` ≥ `BASEPRI` | 이 우선순위까지 막아 둠. RTOS의 임계 구역에서 흔함 |
| `IPSR`이 0이 아님 | 다른 핸들러가 실행 중이고 내 우선순위가 그보다 급하지 않음 |

### QEMU에서 확인한 관문

위 표의 처음 세 줄이 정말 ISR을 막는지 확인합니다. QEMU의 STM32F405 머신에서 소프트웨어로 요청을 넣는 실험입니다. `dump()`는 `irq_dump()`의 첫 줄처럼 NVIC 상태를 찍고, 두 ISR은 자기 횟수만 셉니다.

```c title="irq.c"
#include "stm32f4xx.h"
void pr(const char *, ...);

static volatile uint32_t n_exti0, n_exti1;
void EXTI0_IRQHandler(void) { n_exti0++; }
void EXTI1_IRQHandler(void) { n_exti1++; }

static void dump(IRQn_Type n)
{
    pr("  IRQ%d en=%u pend=%u active=%u IPR=0x%02x prio=%u\n", n, NVIC_GetEnableIRQ(n),
       NVIC_GetPendingIRQ(n), NVIC_GetActive(n), NVIC->IP[n], NVIC_GetPriority(n));
}

int main(void) {
    pr("__NVIC_PRIO_BITS = %d\n", __NVIC_PRIO_BITS);

    pr("1) pending but not enabled\n");
    NVIC_SetPriority(EXTI0_IRQn, 5);
    NVIC_SetPendingIRQ(EXTI0_IRQn);
    dump(EXTI0_IRQn); pr("  n_exti0=%u\n", n_exti0);
    NVIC_EnableIRQ(EXTI0_IRQn);
    pr("  after enable: n_exti0=%u\n", n_exti0); dump(EXTI0_IRQn);

    pr("2) two triggers while masked -> one entry\n");
    __disable_irq();
    NVIC_SetPendingIRQ(EXTI0_IRQn);
    NVIC_SetPendingIRQ(EXTI0_IRQn);
    __enable_irq();
    pr("  n_exti0=%u (expected +1)\n", n_exti0);

    pr("3) BASEPRI=0x50 masks priority 5, not priority 3\n");
    NVIC_SetPriority(EXTI1_IRQn, 3);
    NVIC_EnableIRQ(EXTI1_IRQn);
    __set_BASEPRI(5 << (8 - __NVIC_PRIO_BITS));
    NVIC_SetPendingIRQ(EXTI0_IRQn);
    NVIC_SetPendingIRQ(EXTI1_IRQn);
    pr("  n_exti0=%u n_exti1=%u\n", n_exti0, n_exti1); dump(EXTI0_IRQn);
    __set_BASEPRI(0);
    pr("  BASEPRI=0 -> n_exti0=%u\n", n_exti0);

    return 0;
}
```

`startup.c`, `sh.c`, `link.ld`는 [10-03의 실험 파일](/blog/embedded/modern-recipes/part10-03-gdb-remote-debug#실험에-쓸-파일)로 빌드할 수 있습니다. QEMU는 11.1.3입니다.

```bash
arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -O1 -g -ffreestanding -nostdlib -DSTM32F407xx \
  -I cmsis_device_f4/Include -I CMSIS_5/CMSIS/Core/Include -Wall \
  -T link.ld startup.c sh.c irq.c -lgcc -o irq.elf
qemu-system-arm -M netduinoplus2 -nographic -monitor none -serial none \
  -semihosting-config enable=on,target=native -kernel irq.elf
```

```text
__NVIC_PRIO_BITS = 4
1) pending but not enabled
  IRQ6 en=0 pend=1 active=0 IPR=0x50 prio=5
  n_exti0=0
  after enable: n_exti0=1
  IRQ6 en=1 pend=0 active=0 IPR=0x50 prio=5
2) two triggers while masked -> one entry
  n_exti0=2 (expected +1)
3) BASEPRI=0x50 masks priority 5, not priority 3
  n_exti0=2 n_exti1=1
  IRQ6 en=1 pend=1 active=0 IPR=0x50 prio=5
  BASEPRI=0 -> n_exti0=3
```

**실험 1**은 켜지 않은 IRQ입니다. [4-05](/blog/embedded/modern-recipes/part4-05-interrupt-handling)에서 IRQ 40으로 본 것과 같은 결과입니다. `pend=1`인데 ISR은 0번이고, 켜는 순간 한 번 실행되며 `pend`가 0이 됩니다. 켜기 전에 쌓인 요청이 그대로 튀어나온다는 뜻이기도 합니다.

**실험 2**는 막아 둔 동안 요청을 두 번 넣은 경우입니다. 풀었을 때 ISR은 한 번만 실행됩니다. [뒤에서](#가끔-빠질-때) 이 결과를 다시 씁니다.

**실험 3**은 `BASEPRI`를 0x50으로 두었을 때입니다. 우선순위 5인 EXTI0는 `en=1 pend=1`로 기다리고, 3인 EXTI1은 실행됩니다. STM32F4는 우선순위를 상위 4비트에 넣으므로 5는 레지스터에 0x50으로 보입니다. 숫자가 작을수록 급하고, `BASEPRI`는 **자기와 같은 값부터** 막습니다.

### pend가 0이면 가짜 요청을 넣어 봅니다

`pend`가 0이라는 것만으로 "버튼 쪽 문제"라고 할 수는 없습니다. ISR이 이미 실행되고 끝난 뒤에도 0입니다. 핸들러 이름이 틀려 `Default_Handler`에 갇혀도 `pend`는 0이고, 이때는 `active`가 1입니다. 그래서 길의 뒤쪽부터 요청을 직접 넣어 봅니다.

> ⚠️ 이 시험은 ISR을 실제로 실행합니다. ISR이 모터나 밸브를 움직인다면 출력을 끄거나 카운터만 남긴 빌드로 합니다.

```c
NVIC_SetPendingIRQ(EXTI0_IRQn);        /* test 1: enter at the NVIC */
EXTI->SWIER = EXTI_SWIER_SWIER0;       /* test 2: enter at EXTI */
```

| 시험 | 정상일 때 | 정상이 아니면 |
| --- | --- | --- |
| 1. NVIC에 넣기 | `n_entry`만 1 증가 | NVIC 설정, 우선순위 마스크, 핸들러 이름 |
| 2. EXTI에 넣기 | 두 카운터가 모두 1 증가 | `EXTI->IMR`, 엉뚱한 IRQ 번호 |
| 3. 버튼 누르기 | 두 카운터가 모두 증가 | `SYSCFG` 클록, `EXTICR`의 포트, `RTSR`·`FTSR`, 배선 |

시험 1에서 `n_edge`가 그대로인 것은 정상입니다. NVIC에만 요청을 넣어 `EXTI->PR`은 0이기 때문입니다. ISR 안에서 플래그를 확인한 뒤에만 센다면 이 시험이 실패한 것처럼 보입니다. `n_entry`를 `if` 밖에 둔 이유입니다.

시험 1과 2가 통과하고 3만 실패하면 볼 곳은 핀 쪽만 남습니다. 흔히 빠뜨리는 것은 `SYSCFG` 클록입니다. `EXTICR`은 어느 포트의 0번 핀을 EXTI0에 연결할지 고르는 레지스터인데, 리셋 값은 PA입니다. 버튼이 PB0에 있는데 이 설정이 먹지 않으면 EXTI는 PA0을 보고 있습니다. HAL을 쓰면 `HAL_GPIO_Init()`이 클록과 `EXTICR`, `IMR`, 엣지 선택까지 해 줍니다. NVIC를 켜는 일은 해 주지 않습니다.

시험 2는 보드에서 합니다. QEMU 11.1.0의 이 모델은 `SWIER`에 쓴 값을 저장만 하고 인터럽트를 내지 않습니다([소스](https://github.com/qemu/qemu/blob/v11.1.0/hw/misc/stm32f4xx_exti.c#L116-L118)).

EXTI가 아닌 주변장치도 순서는 같습니다. 주변장치의 허용 비트와 플래그를 먼저 보고 NVIC로 넘어갑니다.

| 주변장치 | 허용 비트 | 플래그 | 지우는 방법 |
| --- | --- | --- | --- |
| EXTI | `IMR` | `PR` | 1을 씀 |
| TIM | `DIER`의 `UIE`, `CCxIE` | `SR`의 `UIF`, `CCxIF` | 0을 씀 |
| USART 수신 | `CR1`의 `RXNEIE` | `SR`의 `RXNE`, `ORE` | `SR` 다음 `DR` 읽기 |
| ADC | `CR1`의 `EOCIE` | `SR`의 `EOC` | `DR` 읽기 또는 0을 씀 |
| DMA | `SxCR`의 `TCIE`, `HTIE`, `TEIE` | `LISR`, `HISR` | `LIFCR`, `HIFCR`에 1을 씀 |
| I2C | `CR2`의 `ITEVTEN`, `ITBUFEN`, `ITERREN` | `SR1` | 이벤트마다 다름 |

### ISR 안에서 기다리다 멈춘 경우

버튼을 누르자 시스템 전체가 멈췄다면 `IPSR`을 봅니다. 22(=16+6)라면 EXTI0의 ISR에서 못 나오고 있습니다. 자주 나오는 원인은 ISR 안의 `HAL_Delay()`입니다.

`HAL_Delay()`는 SysTick 인터럽트가 올리는 값을 기다립니다. HAL 설정 템플릿의 SysTick 우선순위는 15로 가장 낮습니다. 우선순위 5인 ISR이 도는 동안 SysTick은 들어올 수 없으니 시간은 멈춰 있고, 기다림은 끝나지 않습니다. SysTick을 더 급하게 올리는 것보다 ISR에서 기다리지 않는 쪽으로 고칩니다. 플래그만 세우고 `main()`이나 태스크에서 기다리면 됩니다.

## ISR이 끝없이 다시 들어올 때

주변장치의 요청선은 플래그가 서 있는 동안 계속 켜져 있습니다. ISR에서 돌아갈 때도 켜져 있으면 NVIC는 다시 pending으로 만듭니다. 플래그를 지우지 않은 ISR은 끝나자마자 다시 들어오고 `main()`은 거의 진행하지 못합니다.

### 지우는 방법이 레지스터마다 다릅니다

```c
EXTI->PR = EXTI_PR_PR0;        /* write 1 to clear this bit */
TIM2->SR = ~TIM_SR_UIF;        /* write 0 to clear this bit, 1 leaves others alone */
```

`TIM2->SR &= ~TIM_SR_UIF`로 쓰면 안 됩니다. 읽고 다시 쓰는 사이에 다른 플래그가 새로 서면, 읽을 때의 0을 그대로 써서 그 플래그까지 지웁니다. `EXTI->PR |= EXTI_PR_PR0`도 안 됩니다. 이미 1인 다른 라인을 읽어서 1로 다시 쓰므로 모두 지워집니다. HAL의 매크로도 위처럼 대입 한 번입니다([TIM](https://github.com/STMicroelectronics/stm32f4xx-hal-driver/blob/v1.8.6/Inc/stm32f4xx_hal_tim.h#L1224), [EXTI](https://github.com/STMicroelectronics/stm32f4xx-hal-driver/blob/v1.8.6/Inc/stm32f4xx_hal_gpio.h#L199)).

### UART는 오류 플래그도 같은 IRQ로 옵니다

아래 수신 ISR은 평소에는 잘 돕니다.

```c
// Bad: ORE alone keeps the request asserted
void USART1_IRQHandler(void)
{
    if (USART1->SR & USART_SR_RXNE)
        ring_push((uint8_t)USART1->DR);
}
```

`RXNEIE`를 켜면 수신 완료(`RXNE`)뿐 아니라 **수신 넘침(`ORE`)도** 인터럽트를 냅니다. STM32F4 매뉴얼은 `RXNE`가 0인데 `ORE`만 1인 경우가 있다고 적습니다. 앞 바이트를 읽는 바로 그때 새 바이트가 도착하면 그렇게 됩니다. 위 ISR은 `RXNE`가 0이라 아무것도 하지 않고 돌아갑니다. `ORE`는 `SR`과 `DR`을 차례로 읽어야 지워지므로 요청이 그대로 남고, ISR이 반복됩니다.

```c
// Good: SR then DR clears both flags
void USART1_IRQHandler(void)
{
    uint32_t sr = USART1->SR;
    if (sr & (USART_SR_RXNE | USART_SR_ORE)) {
        uint8_t b = (uint8_t)USART1->DR;
        if (sr & USART_SR_ORE)  n_overrun++;
        if (sr & USART_SR_RXNE) ring_push(b);
    }
}
```

송신이나 IDLE 인터럽트까지 켰다면 그 플래그도 같은 `sr`에서 확인합니다. USART1의 요청은 모두 IRQ 하나로 들어옵니다.

## 내 플래그가 없는데 들어올 때

`n_entry`가 `n_edge`보다 크면 ISR에 들어왔을 때 `PR`이 이미 0이었다는 뜻입니다. 시험 1을 했다면 그 횟수는 빼고 봅니다.

### 지우기가 늦게 도착한 경우

플래그를 ISR의 마지막 줄에서 지우면 생길 수 있습니다. `n_edge++; EXTI->PR = EXTI_PR_PR0;` 두 줄뿐인 ISR을 `-O2`로 컴파일하면, 지우는 쓰기 바로 다음이 복귀입니다.

```text
   a:	str	r3, [r2, #0]      # n_edge++
   c:	str	r0, [r1, #20]     # EXTI->PR = 1
   e:	bx	lr
```

Arm은 코어 밖에 쓰기 버퍼를 둔 칩에서 이 순서가 문제가 된다고 설명합니다. 지우는 값이 아직 버퍼에 있는데 ISR이 끝나면, 주변장치의 요청선은 여전히 켜져 있습니다. NVIC는 그것을 새 요청으로 받아 ISR을 한 번 더 실행합니다. 그때는 `PR`이 0입니다. `DSB` 명령은 코어 안의 버퍼만 기다리므로 확실한 해결책이 아닙니다. Arm이 권하는 방법은 **지운 뒤에 쓰기를 하나 더 하는 것**입니다([Cortex-M3/M4 Interrupts Happening Twice?](https://www.keil.com/support/docs/3928.htm)).

STM32F407에 이런 버퍼가 있는지는 RM0090에서 찾지 못했습니다. 그러니 이 칩에서는 원인으로 단정하지 말고, 지우는 줄을 앞으로 옮겼을 때 차이가 없어지는지로 확인합니다.

`button_irq.c`는 플래그를 먼저 지우고 카운터를 나중에 올리므로 이 조건을 이미 만족합니다. 플래그를 확인하지 않고 바로 일을 하는 ISR이라면 헛들어온 한 번이 그대로 중복 처리가 됩니다.

### 다른 라인의 요청인 경우

EXTI5부터 EXTI9까지는 `EXTI9_5_IRQHandler()` 하나를 함께 씁니다. 5번만 확인하는 ISR에 6번 요청이 오면 아무도 6번을 지우지 않아 끝없이 다시 들어옵니다. 켜 둔 라인을 모두 처리합니다.

```c
void EXTI9_5_IRQHandler(void)
{
    uint32_t pr = EXTI->PR & EXTI->IMR & (EXTI_PR_PR5 | EXTI_PR_PR6);
    EXTI->PR = pr;                              /* clear exactly what is handled below */
    if (pr & EXTI_PR_PR5) handle_line5();
    if (pr & EXTI_PR_PR6) handle_line6();
}
```

`else if`로 쓰지 않는 것도 중요합니다. 두 라인이 함께 왔을 때 하나를 지우고 버리게 됩니다.

## 엣지가 실제로 더 많을 때

`n_entry`와 `n_edge`가 똑같이 13이면 인터럽트는 제대로 동작했습니다. 엣지가 실제로 **적어도** 열세 번 온 것입니다. 버튼은 누를 때도 뗄 때도 접점이 떨리고, 아주 가까운 엣지는 합쳐져 한 번으로 세어집니다. 그래서 핀에서는 13보다 많을 수 있습니다. NVIC 설정을 고쳐도 줄지 않습니다. 로직 분석기로 핀이 정말 떨리는지 확인하고, RC 필터나 소프트웨어 디바운스를 둡니다. FreeRTOS 타이머로 만든 코드는 [6-08](/blog/embedded/modern-recipes/part6-08-software-timer)에 있습니다. 떨림이 멎는 시간은 버튼마다 다르므로 재서 정합니다.

## 가끔 빠질 때

### 먼저 핀에 엣지가 몇 번 왔는지 셉니다

로직 분석기로 PA0의 상승 엣지를 셉니다. 핀에서도 여덟 번뿐이면 인터럽트가 놓친 것이 아닙니다. 버튼의 접점과 배선을 봅니다.

핀에는 열 번 이상 왔는데 `n_edge`가 8이면 여러 엣지가 하나로 합쳐진 것입니다. 손으로 누르는 간격은 보통 ISR보다 훨씬 깁니다. 누름 두 번이 합쳐졌다면 그 간격만큼 오래 막고 있는 코드가 있다는 뜻입니다.

### ISR이 도는 동안 두 번째 엣지가 왔습니다

지우는 순서가 여기서도 결과를 바꿉니다. 첫 엣지를 처리하는 중에 둘째 엣지가 온 경우를 비교합니다.

![플래그를 지우는 순서 비교. ISR의 마지막에 PR을 지우면 처리 중에 온 엣지 2의 기록도 함께 사라져 ISR이 한 번만 실행됨. 먼저 지우면 엣지 2가 PR을 다시 세워 ISR이 두 번 실행됨](/images/blog/modern-recipes/diagrams/part10-07-clear-order.svg)

마지막에 지우면 둘째 엣지가 왔을 때 `PR`은 이미 1이라 달라지는 것이 없습니다. 그 뒤의 지우기가 두 엣지를 함께 없앱니다. 먼저 지우면 둘째 엣지가 `PR`을 다시 세우고, ISR은 끝난 뒤 한 번 더 실행됩니다. HAL의 `HAL_GPIO_EXTI_IRQHandler()`도 플래그를 지운 다음 콜백을 부릅니다.

먼저 지워도 구할 수 있는 것은 **한 번**입니다. 처리하는 동안 엣지가 두 번 더 오면 비트 하나로 합쳐집니다.

### 더 급한 일이 오래 막고 있었습니다

앞의 실험 2가 이 경우입니다. 막혀 있는 동안 요청이 두 번 왔고 ISR은 한 번 실행됐습니다. 실험에서는 `PRIMASK`로 막았지만, 우선순위가 더 급한 ISR이 오래 돌아도 결과는 같습니다.

그래서 **ISR이 실행된 횟수를 이벤트의 횟수로 쓰면 안 됩니다.** 고치는 방법은 무엇을 놓치면 안 되는지에 따라 다릅니다.

| 필요한 것 | 방법 |
| --- | --- |
| 정확한 개수 | 타이머의 외부 클록 입력처럼 하드웨어가 세게 함 |
| 모든 데이터 | DMA나 FIFO에 받고, ISR은 쌓인 만큼 모두 꺼냄 |
| 마지막 상태 | 합쳐져도 됨. ISR에서 현재 값을 다시 읽음 |
| 짧은 반응 시간 | 막는 쪽을 짧게 하거나, `BASEPRI`로 덜 급한 것만 막음 |

UART라면 여유를 계산할 수 있습니다. 115200 baud 8N1은 한 글자가 86.8 µs입니다([10-05](/blog/embedded/modern-recipes/part10-05-uart-not-printing)). 수신 레지스터에는 한 바이트만 들어가므로, ISR이 다음 글자가 다 도착할 때까지 앞 글자를 읽지 못하면 새 글자를 잃고 `ORE`가 섭니다. 이벤트가 이보다 훨씬 잦아 ISR만 돌게 되는 경우는 [Interrupt Storm 처리](/blog/embedded/performance-engineering/part3-06-interrupt-storm)에서 다룹니다.

### 누가 얼마나 막는지 잽니다

의심하는 ISR의 실행 시간을 재서 최댓값을 남깁니다. DWT(Data Watchpoint and Trace)는 Cortex-M4에 있는 디버그 장치이고, `CYCCNT`는 그 안의 클록 카운터입니다.

```c
volatile uint32_t max_isr_cyc;

void cyc_init(void)                             /* call once from main() */
{
    CoreDebug->DEMCR |= CoreDebug_DEMCR_TRCENA_Msk;
    DWT->CYCCNT = 0;
    DWT->CTRL |= DWT_CTRL_CYCCNTENA_Msk;
}

void TIM2_IRQHandler(void)
{
    uint32_t start = DWT->CYCCNT;
    if (TIM2->SR & TIM_SR_UIF) {
        TIM2->SR = ~TIM_SR_UIF;
        /* ... work ... */
    }
    uint32_t used = DWT->CYCCNT - start;
    if (used > max_isr_cyc) max_isr_cyc = used;
}
```

이 값은 ISR의 실행 시간이지, 이벤트가 온 때부터 ISR이 시작할 때까지의 지연이 아닙니다. 더 급한 ISR이 중간에 끼어들면 그 시간도 들어갑니다. 168 MHz에서 86.8 µs는 약 14,600클록(계산값)이므로, UART보다 급한 ISR의 `max_isr_cyc`가 이 값에 가까우면 바이트를 잃을 수 있습니다.

지연까지 보려면 로직 분석기에 핀 두 개를 연결합니다. 하나는 버튼이나 UART 신호, 다른 하나는 ISR이 시작할 때 올리고 끝날 때 내리는 GPIO입니다. 두 신호의 간격이 지연이고 펄스의 폭이 실행 시간입니다. 측정 오차는 [성능 측정의 기본](/blog/embedded/performance-engineering/part1-03-measurement)에서 다룹니다.

## 자주 보는 함정

### 켜자마자 한 번 들어옵니다

설정하는 동안 생긴 요청이 남아 있던 것입니다. STM32F4 매뉴얼은 `RTSR`에 쓰는 동안 상승 엣지가 오면 pending 비트가 선다고 적습니다. 지우는 순서도 중요합니다. `EXTI->PR`이 1이고 `IMR`이 열려 있으면 요청선이 켜져 있어, NVIC의 pending을 지워도 그대로 남습니다. `button_irq_init()`처럼 **주변장치를 먼저, NVIC를 나중에** 지웁니다.

### 급한 ISR에서 FreeRTOS 함수를 부릅니다

우선순위를 급하게 올려 누락을 고쳤더니 이번에는 큐가 깨지기도 합니다. `configMAX_SYSCALL_INTERRUPT_PRIORITY`가 0x50이라면 FreeRTOS는 자기 자료를 고치는 동안 숫자가 5 이상인, 곧 덜 급한 인터럽트만 막습니다. 우선순위 3인 ISR은 그 사이에도 들어오므로, 거기서 `xQueueSendFromISR()`을 부르면 고치던 자료를 건드립니다. `configASSERT()`를 정의해 두면 [`port.c`의 검사](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM4F/port.c#L888)가 잡아 줍니다.

```c
configASSERT( ucCurrentPriority >= ucMaxSysCallPriority );
```

우선순위 숫자를 5 이상으로 두어 덜 급하게 하거나, 급한 ISR에서는 데이터만 옮기고 덜 급한 인터럽트를 pending시켜 그쪽에서 FreeRTOS 함수를 부릅니다. 자세한 규칙은 [RTOS 3-09](/blog/embedded/rtos/practical-internals/part3-09-isr-safe-api)에 있습니다.

## 정리

- 이벤트 수, `n_entry`, `n_edge` 세 숫자를 비교하면 다음에 볼 곳이 정해집니다.
- 한 번도 안 들어오면 `pend`를 봅니다. 1이면 NVIC와 우선순위, 0이면 NVIC와 EXTI에 차례로 요청을 넣어 끊긴 곳을 찾습니다.
- 플래그는 ISR 앞쪽에서 지웁니다. 처리 중에 온 다음 엣지를 살릴 수 있습니다. 쓰기 버퍼가 있는 칩에서는 두 번 실행되는 것도 줄여 줍니다.
- 기록은 비트 하나라 요청은 합쳐집니다. ISR 횟수로 이벤트를 세지 않습니다.

다음 편은 [메모리 오염 진단](/blog/embedded/modern-recipes/part10-08-memory-corruption)입니다. 인터럽트는 제대로 들어오는데 카운터 값이 엉뚱하게 바뀐다면 그쪽을 봅니다.

## 참고 자료

- [Armv7-M Architecture Reference Manual](https://developer.arm.com/documentation/ddi0403/latest/) DDI 0403E.b — B3.4.1은 pending이 서고 지워지는 조건, B1.4.3과 B1.5.4는 `PRIMASK`·`BASEPRI`와 실행 우선순위
- [RM0090](https://www.st.com/resource/en/reference_manual/rm0090-stm32f407-advanced-armbased-32bit-mcus-stmicroelectronics.pdf) Rev 23 — 12.2.4절과 12.3절은 EXTI, 9.2.3절은 `EXTICR`, 30.3.3절과 표 148은 USART 수신 넘침과 인터럽트

## 관련 항목

- [4-05: 인터럽트 핸들링](/blog/embedded/modern-recipes/part4-05-interrupt-handling) — 핸들러 이름이 틀렸을 때의 증상과 선점 규칙
- [10-06: 부팅 실패](/blog/embedded/modern-recipes/part10-06-boot-failure) — `main()`에 도달하지 못해 인터럽트도 안 되는 경우
- [10-09: 타이밍과 race 진단](/blog/embedded/modern-recipes/part10-09-timing-race-diag) — ISR과 `main()`이 같은 변수를 고칠 때 잃는 값
