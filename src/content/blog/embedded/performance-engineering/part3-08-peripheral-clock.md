---
title: "주변장치 클록 — 소스 선택이 통신 속도와 전류를 바꾸는 과정"
slug: "embedded/performance-engineering/part3-08-peripheral-clock"
date: 2026-04-25T09:07:00
description: "STM32H743의 USART1과 SPI1을 예로 버스 클록과 커널 클록을 구분하고, 클록 소스에 따라 baud 오차·전송 시간·전류가 어떻게 달라지는지 계산합니다."
series: "Embedded Performance Engineering"
seriesOrder: 26
tags: [clock, peripheral, dvfs, rcc, pll]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **주변장치의 통신 속도를 정하는 클록과 레지스터를 움직이는 클록은 따로 고를 수 있습니다.** 전력을 아끼려고 버스 클록을 낮추기 전에, 그 버스 클록으로 통신 속도를 만드는 주변장치가 있는지부터 확인합니다.

[MMIO 편](/blog/embedded/performance-engineering/part3-07-mmio)에서는 레지스터를 읽고 쓰는 방법을 봤습니다. 그런데 주변장치에 클록이 들어오지 않으면 올바르게 쓴 값도 소용이 없고, 클록 주파수가 바뀌면 같은 레지스터 값이 다른 통신 속도를 만듭니다.

예를 들어 115200 baud로 잘 통신하던 보드에서 전류를 줄이려고 버스 클록을 100 MHz에서 50 MHz로 낮췄더니 UART 글자가 모두 깨졌다고 합시다. 이 글은 그 이유를 계산으로 확인하고, UART와 SPI의 클록 소스를 고르는 기준을 정합니다. C와 UART·SPI의 기본 동작을 아는 독자를 대상으로 합니다.

예제 칩은 STM32H743이고, 근거는 [RM0433 Rev 9](https://www.st.com/resource/en/reference_manual/dm00314099.pdf)(reference manual)와 [DS12110 Rev 11](https://www.st.com/resource/en/datasheet/stm32h743vi.pdf)(datasheet)입니다. 계산 프로그램은 PC에서 실행했고 초기화 코드는 ARM용으로 빌드했습니다. 보드에서 전류나 파형을 재지는 않았습니다.

## 클록은 두 갈래로 들어옵니다

클록의 출발점은 발진기입니다. HSE(High-Speed External)는 보드에 붙인 외부 크리스털이나 클록 신호이고, HSI(High-Speed Internal)는 칩 안에 있는 64 MHz 발진기입니다. PLL(Phase-Locked Loop)은 입력 주파수를 나누고 곱해 더 높은 주파수를 만듭니다.

STM32H7의 USART(동기 통신도 할 수 있는 UART)나 SPI는 여기서 두 가지 클록을 받습니다.

- **버스 클록:** CPU가 레지스터를 읽고 쓸 때 쓰입니다. USART1과 SPI1은 APB2 버스에 있으므로 PCLK2를 받습니다.
- **커널 클록:** baud나 SCK처럼 바깥으로 나가는 속도를 만듭니다. 운영체제의 커널과는 관계없는 ST의 용어입니다.

![HSE 25 MHz가 PLL1에서 800 MHz가 된 뒤 CPU 400 MHz, HCLK 200 MHz, PCLK2 100 MHz로 나뉘고, USART1 baud 생성은 PCLK2나 HSI 중 하나를, SPI1은 PLL1의 Q 출력을 받는 클록 경로](/images/blog/perf-eng/diagrams/part3-08-clock-tree.svg)

그림의 주파수는 이 글의 예제 설정입니다. HSE 25 MHz를 5로 나눠 5 MHz를 만들고 160을 곱하면 PLL 내부 주파수는 800 MHz입니다. PLL1에는 이 800 MHz를 저마다 다른 값으로 나누는 출력 P·Q·R이 있습니다. P는 2로 나눠 CPU에 400 MHz를 주고, Q는 SPI1 같은 주변장치에 따로 클록을 줍니다. CPU 클록을 2로 나눈 것이 버스와 메모리가 쓰는 HCLK 200 MHz이고, 이것을 다시 2로 나눈 것이 APB2 버스의 PCLK2 100 MHz입니다.

리셋 뒤 USART1의 커널 클록 기본값은 PCLK2입니다. 그림에서 두 갈래가 같은 곳에서 나오는 상태이므로, PCLK2를 바꾸면 레지스터 쪽만이 아니라 baud도 함께 바뀝니다. SPI1의 기본값은 PLL1의 Q 출력이라 PCLK2를 바꿔도 SCK는 그대로입니다. `USART16SEL`과 `SPI123SEL`이라는 레지스터 필드가 이 선택을 맡습니다.

## 버스 클록을 낮추면 UART가 깨지는 이유

USART는 커널 클록을 `BRR` 레지스터의 값으로 나눠 baud를 만듭니다. 16배 oversampling이고 추가 분주가 없다면 식은 다음과 같습니다.

$$
\text{BRR} = \text{round}\left(\frac{f_{ker}}{\text{baud}}\right), \qquad \text{실제 baud} = \frac{f_{ker}}{\text{BRR}}
$$

`BRR`은 정수라서 나누어떨어지지 않으면 오차가 생깁니다. 다음 프로그램은 클록 설정별 실제 baud를 계산합니다. SPI 부분은 뒤에서 씁니다.

```c title="clock_calc.c"
#include <stdint.h>
#include <stdio.h>

static uint32_t uart_brr(uint32_t ker_hz, uint32_t baud)
{
    return (ker_hz + baud / 2u) / baud; /* same rounding as the HAL macro */
}

static void show_uart(const char *name, uint32_t ker_hz, uint32_t brr)
{
    double actual = (double)ker_hz / brr;
    printf("%-26s BRR %4u  %8.0f baud  %+8.3f%%\n", name, (unsigned)brr,
           actual, (actual / 115200.0 - 1.0) * 100.0);
}

static void show_spi(uint32_t ker_hz, uint32_t max_hz)
{
    for (uint32_t div = 2; div <= 256; div *= 2) {
        if (ker_hz / div <= max_hz) {
            double sck = (double)ker_hz / div;
            printf("SPI kernel %3u MHz: /%-3u SCK %5.2f MHz, 4096 bytes %.2f ms\n",
                   (unsigned)(ker_hz / 1000000u), (unsigned)div, sck / 1e6,
                   4096.0 * 8.0 / sck * 1e3);
            return;
        }
    }
    printf("SPI kernel %u Hz: no divider is slow enough\n", (unsigned)ker_hz);
}

int main(void)
{
    const uint32_t hse = 25000000u, vco = hse / 5u * 160u; /* M=5, N=160 */
    const uint32_t cpu = vco / 2u, hclk = cpu / 2u;        /* P=2 */
    const uint32_t pclk2 = hclk / 2u, hsi = 64000000u;
    const uint32_t old_brr = uart_brr(pclk2, 115200u);

    printf("VCO %u, CPU %u, HCLK %u, PCLK2 %u MHz\n", (unsigned)(vco / 1000000u),
           (unsigned)(cpu / 1000000u), (unsigned)(hclk / 1000000u),
           (unsigned)(pclk2 / 1000000u));
    show_uart("PCLK2 100 MHz", pclk2, old_brr);
    show_uart("PCLK2 50 MHz, old BRR", pclk2 / 2u, old_brr);
    show_uart("PCLK2 50 MHz, new BRR", pclk2 / 2u, uart_brr(pclk2 / 2u, 115200u));
    show_uart("HSI 64 MHz", hsi, uart_brr(hsi, 115200u));
    show_uart("HSI at its low limit", 62351000u, uart_brr(hsi, 115200u));
    show_spi(vco / 8u, 20000000u);  /* pll1_q, Q=8 */
    show_spi(vco / 10u, 20000000u); /* pll1_q, Q=10 */
    return 0;
}
```

```bash
cc -std=c11 -Wall -Wextra -O2 clock_calc.c -o clock_calc
./clock_calc
```

```text
VCO 800, CPU 400, HCLK 200, PCLK2 100 MHz
PCLK2 100 MHz              BRR  868    115207 baud    +0.006%
PCLK2 50 MHz, old BRR      BRR  868     57604 baud   -49.997%
PCLK2 50 MHz, new BRR      BRR  434    115207 baud    +0.006%
HSI 64 MHz                 BRR  556    115108 baud    -0.080%
HSI at its low limit       BRR  556    112142 baud    -2.654%
SPI kernel 100 MHz: /8   SCK 12.50 MHz, 4096 bytes 2.62 ms
SPI kernel  80 MHz: /4   SCK 20.00 MHz, 4096 bytes 1.64 ms
```

두 번째 UART 줄이 처음에 본 고장입니다. PCLK2를 절반으로 낮추고 `BRR`을 868로 그대로 두면 baud도 절반인 57,604가 됩니다. 세 번째 줄처럼 `BRR`을 434로 다시 계산하면 오차는 원래대로 0.006%입니다. 값을 바꾸는 동안에는 통신을 할 수 없으므로, 송신이 끝나기를 기다린 뒤 USART를 끄고 클록과 `BRR`을 바꿔야 합니다. APB2의 분주를 2에서 4로 바꿀 때는 이 순서입니다.

```c
while ((USART1->ISR & USART_ISR_TC) == 0u) { }          /* last frame is out */
USART1->CR1 &= ~USART_CR1_UE;                           /* BRR is read-only while UE = 1 */
RCC->D2CFGR = (RCC->D2CFGR & ~RCC_D2CFGR_D2PPRE2) | RCC_D2CFGR_D2PPRE2_DIV4;  /* PCLK2 = 50 MHz */
(void)RCC->D2CFGR;                                      /* read back: the write has arrived */
USART1->BRR = 434u;
USART1->CR1 |= USART_CR1_UE;
```

뒤의 [빌드 옵션](#클록을-켠-직후에는-기다립니다)으로 컴파일했고 보드에서 실행하지는 않았습니다. PCLK2로 속도를 만드는 APB2의 다른 주변장치도 함께 절반으로 느려지므로 그쪽 분주도 다시 계산합니다. SPI1처럼 커널 클록을 PLL1의 Q 출력에서 받는 장치는 그대로입니다.

네 번째 줄은 커널 클록을 HSI로 돌린 경우입니다. PCLK2가 얼마든 결과가 같습니다. 대신 HSI는 외부 크리스털보다 부정확합니다. datasheet의 하한을 모두 겹치면(출하 시 63.7 MHz, 온도 −2%, 전원 전압 −0.12%) 약 62.35 MHz이고, 이때 오차는 −2.65%입니다.

이 오차를 써도 되는지는 수신기의 허용치와 비교합니다. RM0433의 Table 407은 데이터 8비트, 16배 oversampling, 3회 샘플링에 `BRR`의 아래 4비트가 0이 아닌 조건에서 허용치를 3.33%로 적습니다. 이 3.33%는 **송신기와 수신기의 오차, 선로에서 생기는 비대칭을 모두 더한 한도**입니다. HSI가 최악일 때 2.65%를 쓰면 상대 장치와 선로에는 0.68%만 남습니다. 상대도 내부 발진기를 쓴다면 HSI는 고르지 않는 편이 안전합니다.

## SPI는 커널 클록이 빠르다고 더 빠르지 않습니다

SPI의 분주비는 2, 4, 8처럼 2의 거듭제곱뿐입니다. 상대 장치가 허용하는 SCK가 최대 20 MHz라고 가정하면, 커널 클록이 100 MHz일 때 /4는 25 MHz라 쓸 수 없고 /8의 12.5 MHz로 내려가야 합니다.

PLL1의 Q 분주를 8에서 10으로 바꿔 커널 클록을 80 MHz로 **낮추면** /4로 정확히 20 MHz가 나옵니다. 위 출력에서 4096바이트 전송은 2.62 ms에서 1.64 ms로 줄어듭니다. SCK만으로 계산한 시간이며, 명령 전송이나 바이트 사이의 빈틈은 넣지 않았습니다.

그래서 SPI에서는 최대 SCK에 2, 4, 8을 곱한 값 가운데 PLL로 만들 수 있는 주파수를 먼저 찾습니다. 단, PLL1의 Q 출력을 쓰는 다른 주변장치도 함께 느려지므로 누가 같이 쓰는지 확인합니다. SPI1·2·3은 커널 클록 선택을 공유하기 때문에 셋 중 하나만 다른 소스로 옮길 수도 없습니다.

## 클록 소스마다 드는 전류가 다릅니다

DS12110의 Table 127은 주변장치 하나를 켰을 때 늘어나는 전류를 1 MHz당 값으로 줍니다(revision V 칩, 25 °C, 3.3 V). 코어 전압 단계(VOS, Voltage Output Scaling)마다 값이 다른데, CPU 400 MHz에 맞는 VOS1 열에서 USART1은 레지스터 쪽이 2.5 µA/MHz, 커널 쪽이 0.1 µA/MHz입니다. HSI 발진기 자체는 Table 134에서 보통 300 µA를 씁니다. 두 표로 계산하면 다음과 같습니다.

| USART1 설정 | 레지스터 쪽 | 커널 쪽 | HSI 발진기 | 합계 |
| --- | ---: | ---: | ---: | ---: |
| PCLK2 100 MHz, 커널도 PCLK2 | 250 µA | 10 µA | — | 260 µA |
| PCLK2 50 MHz, 커널도 PCLK2 | 125 µA | 5 µA | — | 130 µA |
| PCLK2 100 MHz, 커널은 HSI | 250 µA | 6.4 µA | 300 µA | 556.4 µA |
| PCLK2 50 MHz, 커널은 HSI | 125 µA | 6.4 µA | 300 µA | 431.4 µA |

1 MHz당 값에 주파수를 곱한 추정치이며 실측이 아닙니다. datasheet는 어느 클록의 1 MHz인지 적지 않아, 레지스터 쪽에는 PCLK2를, 커널 쪽에는 커널 클록을 곱했습니다. 50 MHz 행은 전류가 주파수에 비례한다고 가정했습니다.

USART1 하나만 보면 PCLK2를 절반으로 낮춰 125 µA를 아끼더라도, 그 때문에 HSI를 새로 켜면 300 µA를 더 써서 손해입니다. 전류만 놓고 보면 HSI로 옮겨 이득이 나는 것은 두 경우입니다. HSI가 이미 켜져 있거나, APB2의 주변장치가 많아 버스 클록을 낮춰 아끼는 전류의 합이 300 µA를 넘을 때입니다. HSI는 리셋 뒤 켜져 있으므로, 펌웨어가 `HSION`을 지우지 않았다면 이미 이 전류를 쓰고 있습니다.

이 표는 USART1에만 맞습니다. 같은 VOS1 열에서 USART2의 커널 쪽은 3.9 µA/MHz라, 100 MHz면 390 µA로 커널 쪽이 더 큽니다. 다른 포트는 그 행의 값으로 다시 계산합니다.

쓰지 않는 주변장치라면 주파수를 고민할 것 없이 클록을 끕니다. 예제 조건에서 USART1의 클록을 끄면 약 260 µA가 줄어듭니다.

## PCLK2가 바뀌는지에 따라 소스를 고릅니다

| 상황 | USART1 커널 클록 | 이유 |
| --- | --- | --- |
| PCLK2가 바뀌지 않음 | PCLK2 | 추가 발진기가 필요 없고 HSE의 정확도를 그대로 씁니다. |
| PCLK2를 가끔 바꾸고 통신을 잠깐 멈출 수 있음 | PCLK2 | 바꿀 때마다 `BRR`을 다시 계산합니다. |
| 통신 중에도 PCLK2가 바뀜, 상대의 클록이 정확함 | HSI | PCLK2와 분리됩니다. HSI 오차가 허용치 안에 드는지 계산합니다. |
| 통신 중에도 PCLK2가 바뀜, 상대도 부정확함 | PLL2나 PLL3의 Q 출력 | HSE의 정확도를 유지하면서 분리됩니다. PLL을 하나 더 켜는 전류가 듭니다. Table 137에서 PLL 내부 주파수 192 MHz일 때 보통 460 µA(VDDA 180 + VCORE 280)입니다. |

## 클록을 켠 직후에는 기다립니다

클록을 켜는 비트를 쓴 직후에 주변장치를 바로 건드리면 안 됩니다. 버스 클록이 없는 동안에는 레지스터에 쓴 값이 무시되고 읽은 값도 올바르지 않은데, 버스 오류는 나지 않습니다. 그래서 분명히 설정한 레지스터가 이유 없이 비어 있는 것처럼 보입니다. RM0433의 'Clock enabling delays'는 켜는 명령과 첫 클록 사이에 **켜려는 클록으로 최대 두 주기**가 걸릴 수 있다고 적고, 다음 순서를 제시합니다.

1. `RCC`의 enable 비트를 씁니다.
2. 같은 레지스터를 다시 읽습니다. 쓴 값이 쓰기 버퍼(write buffer)에 남아 있지 않게 하기 위해서입니다.
3. 주변장치가 CPU와 다른 전원 도메인에 있으면 그 도메인의 클록이 준비될 때까지 기다립니다.
4. 주변장치의 레지스터를 한 번 읽고 값은 버립니다. 이 읽기에 두 주기 이상이 걸립니다.

3번이 필요한 이유는 STM32H743의 CPU가 D1 도메인에, USART1과 SPI1이 D2 도메인에 있기 때문입니다. D2가 쉬는 중이었다면 전원과 클록이 돌아올 때까지 두 주기보다 훨씬 오래 걸릴 수 있습니다.

다음 함수는 USART1의 커널 클록을 HSI로 고르고 이 순서대로 켭니다. HSI와 GPIO 핀은 호출하는 쪽에서 미리 설정하고, USART1은 아직 꺼져 있어야 합니다.

```c title="usart1_clock.c"
#include "stm32h7xx.h"

/* The caller has started HSI and set the GPIO pins. USART1 is still off. */
int usart1_clock_init(void)
{
    if ((RCC->CR & RCC_CR_HSIRDY) == 0u) {
        return -1; /* the kernel clock source is not running */
    }

    MODIFY_REG(RCC->D2CCIP2R, RCC_D2CCIP2R_USART16SEL,
               RCC_D2CCIP2R_USART16SEL_0 | RCC_D2CCIP2R_USART16SEL_1); /* hsi_ker_ck */

    RCC->APB2ENR |= RCC_APB2ENR_USART1EN;
    (void)RCC->APB2ENR; /* push the write out of the write buffer */

    uint32_t tries = 100000u;
    while ((RCC->CR & RCC_CR_D2CKRDY) == 0u) {
        if (--tries == 0u) {
            return -2; /* D2 domain clocks did not start */
        }
    }
    (void)USART1->CR1; /* dummy read: covers the two-cycle enable delay */

    USART1->BRR = (64000000u + 115200u / 2u) / 115200u; /* 556, HSIDIV = /1 */
    USART1->CR1 = USART_CR1_TE | USART_CR1_RE | USART_CR1_UE;
    return 0;
}
```

클록 소스를 바꿀 때는 **이전 소스와 새 소스가 모두 동작 중이어야** 합니다. 한쪽이라도 멈춰 있으면 전환이 끝나지 않아 주변장치에 클록이 들어가지 않습니다. 함수가 처음에 `HSIRDY`를 확인하는 이유입니다. HAL의 `__HAL_RCC_USART1_CLK_ENABLE()`은 1번과 2번까지만 하므로, D2가 멈췄다가 돌아오는 상황이라면 3번을 직접 넣습니다. D2가 전원이 꺼지는 Standby에서 돌아올 때는 `D2CKRDY` 외에 `SBF_D2` 플래그도 확인해야 하며, 이 예제에는 넣지 않았습니다.

빌드에는 [STM32H7 장치 헤더 v1.10.8](https://github.com/STMicroelectronics/cmsis-device-h7)와 [CMSIS 6.1.0](https://github.com/ARM-software/CMSIS_6/tree/v6.1.0)을 썼습니다. 두 헤더를 `include/`에 모았다면 명령은 다음과 같고, `arm-none-eabi-gcc` 16.2.0에서 경고가 없었습니다.

```bash
arm-none-eabi-gcc -DSTM32H743xx -std=c11 -ffreestanding \
  -mcpu=cortex-m7 -mthumb -mfloat-abi=hard -mfpu=fpv5-d16 \
  -Wall -Wextra -O2 -isystem include -c usart1_clock.c
```

## CPU 클록까지 바꿀 때는 전압과 순서가 있습니다

지금까지는 PLL1의 800 MHz를 그대로 두고 뒤쪽 분주만 바꿨습니다. CPU 주파수를 바꾸면 코어 전압도 함께 정해야 합니다. 높은 주파수에는 높은 전압이 필요하기 때문에 순서가 정해집니다.

- **올릴 때:** 전압을 먼저 올리고, 준비된 것을 확인한 뒤 주파수를 올립니다.
- **내릴 때:** 주파수를 먼저 내리고 전압을 내립니다.

순서를 바꾸면 낮은 전압에서 높은 주파수로 도는 구간이 생겨 오동작할 수 있습니다. STM32H7에서는 앞에서 본 VOS 단계가 이 전압이고, Linux에서는 [OPP(Operating Performance Point) 코드](https://github.com/torvalds/linux/blob/v6.12/drivers/opp/core.c)가 같은 순서를 지킵니다.

전압까지 낮추면 이득이 커집니다. 회로가 스위칭할 때 쓰는 동적 전력은 대략 $C V^2 f$에 비례하므로, 같은 주파수에서 전압을 10% 낮추면 0.9² = 0.81배가 됩니다. 멈춰 있어도 새는 누설 전력은 이 식에 들어 있지 않습니다. Linux에서 CPU 주파수를 고르는 조절기(governor)는 [전력과 성능 선택](/blog/embedded/performance-engineering/part3-09-power-vs-performance)에서 다룹니다.

PLL의 정수 곱셈값(N)이나 P·Q 분주값을 바꾸려면 PLL을 껐다가 다시 켜야 합니다. 앞에서 SPI1을 위해 Q를 8에서 10으로 바꾼 것도 여기에 해당하므로, 동작 중에 바꾸지 말고 처음 클록을 설정할 때 정합니다. PLL을 켜고 준비를 기다려 시스템 클록으로 바꾸는 코드는 STM32F407을 예로 든 [클록 설정](/blog/embedded/modern-recipes/part4-04-clock-setup)에 있습니다.

 DS12110의 Table 137에서 PLL이 안정되는 시간은 보통 50 µs, 최대 150 µs(정수 모드)입니다. 그동안 시스템은 HSI 같은 다른 클록으로 돌아야 하고, PLL1에서 클록을 받던 SPI1은 멈춥니다. PCLK2 분주만 바꾸는 방법에는 이 대기가 없습니다.

Stop 모드도 같은 문제를 만듭니다. Stop에 들어가면 PLL과 HSE가 꺼지고, 깨어난 직후의 시스템 클록은 `STOPWUCK` 설정에 따라 HSI나 CSI(칩 안의 4 MHz 저전력 발진기)입니다. PCLK2로 baud를 만들던 USART는 PLL을 복구할 때까지 틀린 속도로 동작하므로, 클록을 되돌린 뒤에 통신을 다시 시작합니다. Sleep·Stop·Standby에 들어가고 나오는 기본 코드는 STM32F407을 예로 든 [저전력 모드](/blog/embedded/modern-recipes/part4-11-low-power-modes)에 있습니다. STM32H743에서는 도메인마다 모드를 정하므로 HAL의 `HAL_PWREx_EnterSTOPMode()`가 도메인을 인자로 더 받습니다.

## 외부 크리스털이 멈추는 경우도 대비합니다

HSE는 보드의 부품이라 납땜 불량이나 충격으로 멈출 수 있습니다. CSS(Clock Security System)를 켜 두면 하드웨어가 이 고장을 감지합니다. RM0433에 따르면 그때 다음 일이 일어납니다.

- 시스템 클록이 HSI로 자동 전환되고 HSE가 꺼집니다. `STOPWUCK`을 1로 두었다면 HSI 대신 CSI로 전환됩니다.
- HSE를 입력으로 쓰던 PLL도 꺼집니다.
- NMI(마스크할 수 없는 인터럽트)가 발생합니다. 플래그를 지울 때까지 NMI 핸들러가 반복해서 실행됩니다.

HAL에서는 HSE와 클록 설정을 마친 뒤 `HAL_RCC_EnableCSS()`를 부르고, NMI 핸들러에서 플래그를 처리하는 함수를 부릅니다.

```c
void NMI_Handler(void)
{
    HAL_RCC_NMI_IRQHandler(); /* calls HAL_RCC_CSSCallback(), then clears the flag */
}
```

CSS는 칩을 계속 돌게 할 뿐 통신 속도까지 고쳐 주지는 않습니다. PCLK2가 달라지므로 `HAL_RCC_CSSCallback()`에서 고장을 기록하고, 통신은 새 주파수로 `BRR`을 다시 계산한 뒤 시작합니다. PLL1의 Q 출력을 쓰던 SPI1은 클록이 끊깁니다. 앞에서 본 것처럼 이전 소스가 멈춰 있으면 전환이 끝나지 않으므로, `SPI123SEL`만 바꿔서는 살아나지 않습니다. 모든 PLL이 꺼진 것을 확인하고 PLL의 입력을 HSI로 바꾼 뒤, 64 MHz에 맞게 나누고 곱하는 값을 다시 정해 PLL1을 켭니다.

## 보드에서 확인하는 순서

1. **PCLK2를 바꾸기 전에** 그 클록을 커널 클록으로 쓰는 주변장치를 모두 적습니다. USART1과 6은 `USART16SEL`이 0이면 해당합니다. APB2의 타이머도 PCLK2 설정의 영향을 받습니다.
2. **실제 주파수를 잽니다.** UART로 `0x55`를 연속해서 보내면 비트마다 신호가 바뀝니다. 오실로스코프에서 한 비트의 폭이 115200 baud라면 약 8.68 µs입니다. 절반의 baud로 잘못 돌고 있으면 약 17.4 µs입니다.
3. **전류를 비교합니다.** 같은 동작을 하는 상태에서 바꾸기 전과 후의 전류를 잽니다. 위 표의 차이는 100 µA 단위이므로, 그보다 작은 변화를 구분할 수 있는 측정기가 필요합니다.

Linux 보드라면 `/sys/kernel/debug/clk/clk_summary`에서 각 클록의 주파수와 사용자 수를 볼 수 있습니다. Linux는 부팅이 끝날 무렵 어떤 드라이버도 켜지 않은 클록을 끕니다. 부트로더가 켜 둔 장치가 이 시점에 멈춘다면 커널 인자 `clk_ignore_unused`를 넣어 봅니다. 증상이 사라지면 클록을 요청하지 않은 드라이버를 찾아 고칩니다. Linux에서 클록의 경로와 게이트를 확인하는 방법은 [핀과 클록 설정](/blog/embedded/bsp/chapter04-pinmux-clock)에 있습니다.

## 정리

- 버스 클록은 레지스터 접근에, 커널 클록은 baud와 SCK에 쓰입니다. USART1은 기본값에서 둘이 같은 PCLK2라 함께 바뀝니다.
- PCLK2를 100 MHz에서 50 MHz로 낮추고 `BRR`을 그대로 두면 baud가 절반이 됩니다.
- SPI는 커널 클록을 100 MHz에서 80 MHz로 낮춰 더 빨라질 수 있습니다. 상대의 최대 SCK에 맞는 주파수를 고릅니다.
- HSI로 분리하면 버스 클록이 바뀌어도 baud가 그대로지만, HSI를 새로 켜야 한다면 약 300 µA를 더 쓰고 baud 오차가 최대 2.65%까지 커집니다.
- 클록을 켠 뒤에는 다시 읽기, 도메인 준비 확인, 주변장치 읽기를 거쳐 사용합니다.

클록을 낮춰 순간 전류를 줄여도 작업이 오래 걸리면 총 에너지는 늘 수 있습니다. 다음 [전력과 성능 선택](/blog/embedded/performance-engineering/part3-09-power-vs-performance)에서는 완료 기한을 지키면서 한 주기의 에너지가 가장 작은 설정을 고릅니다.

## 관련 항목

- [3-07: MMIO](/blog/embedded/performance-engineering/part3-07-mmio) — 레지스터를 읽고 쓸 때 `volatile`이 필요한 이유
- [3-09: 전력과 성능 선택](/blog/embedded/performance-engineering/part3-09-power-vs-performance) — 전류가 아니라 에너지로 설정을 비교하는 방법

## 참고 자료

- [RM0433 Rev 9](https://www.st.com/resource/en/reference_manual/dm00314099.pdf) — 8장(클록 선택, 'Clock switches and gating', Stop 복귀), 48장(`BRR`, 수신 허용 오차)
- [DS12110 Rev 11](https://www.st.com/resource/en/datasheet/stm32h743vi.pdf) — 7장의 Table 127(주변장치 전류), Table 134(HSI), Table 137(PLL)
- [STM32H7 HAL 드라이버 v1.11.7](https://github.com/STMicroelectronics/stm32h7xx-hal-driver/tree/v1.11.7) — `BRR` 반올림, 클록 켜기 매크로, CSS 처리 함수
- [Linux v6.12 clk.c](https://github.com/torvalds/linux/blob/v6.12/drivers/clk/clk.c) — 사용하지 않는 클록을 끄는 코드
