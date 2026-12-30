---
title: "ADC 동작 원리 — SAR·Sigma-Delta 비교"
slug: "embedded/modern-recipes/part1-07-adc-principles"
date: 2026-04-10T09:07:00
description: "만충한 배터리를 ADC로 읽었는데 4.2 V가 아니라 3.6 V로 나옵니다. SAR와 Σ-Δ가 값을 찾는 방법을 따라가며 원인을 계산하고, 샘플 시간과 핀의 커패시터를 고른 뒤 어느 쪽 ADC가 맞는지 정합니다."
series: "Modern Embedded Recipes"
seriesOrder: 7
tags: [recipes, adc, hw-basics]
draft: false
topics: ["embedded"]
lastVerified: 2026-10-11
---

## 한 줄 요약

> **ADC가 틀린 값을 낼 때는 비트 수보다 입력을 받아 두는 시간을 먼저 봅니다.** MCU 안의 ADC는 작은 커패시터에 입력 전압을 옮겨 담은 뒤에 잽니다. 다 담기 전에 재면 12비트가 모두 엉뚱한 전압을 정확하게 읽습니다.

## 어떤 상황에서 쓰나

리튬 배터리의 전압을 STM32F407의 핀으로 읽습니다. 최대 4.2 V는 핀에 바로 넣을 수 없어 100 kΩ 두 개로 반을 나눴습니다. 저항을 크게 한 것은 배터리에서 새는 전류를 줄이려는 것입니다. 만충한 배터리를 달고 테스터로 핀을 재니 2.1 V로 맞습니다. ADC가 입력을 받아 두는 시간은 ADC 클록 15개(15 cycle)로 두었습니다. 그런데 ADC의 값을 전압으로 바꾸면 배터리가 약 3.6 V로 나옵니다. 배터리만 읽을 때는 괜찮고, **다른 채널과 번갈아 읽을 때만** 틀립니다.

이 글은 ADC(Analog-to-Digital Converter)가 전압을 숫자로 바꾸는 과정을 따라가며 이 0.6 V가 어디로 갔는지 찾습니다. 같은 원리를 알면 외장 ADC를 고를 때 데이터시트의 무엇을 봐야 하는지도 정해집니다. 옴의 법칙, 그리고 저항과 커패시터를 이으면 전압이 천천히 따라간다는 것만 알면 됩니다.

글의 전압과 오차는 데이터시트의 값으로 **계산한 것**이고 보드에서 잰 것이 아닙니다. 계산 코드는 [글 끝](#계산-코드)에 있습니다. Python 3만 있으면 숫자를 바꿔 볼 수 있습니다.

## 핵심 개념

### 숫자 하나는 전압의 한 칸입니다

12비트 ADC는 0 V부터 기준 전압(V_REF+)까지를 2^12 = 4096칸으로 나누고, 입력이 몇째 칸인지 답합니다. 기준이 3.3 V이면 한 칸은 약 0.8 mV이고 이것을 1 LSB(Least Significant Bit)라고 부릅니다. 2.1 V는 2606번 칸입니다.

칸보다 작은 차이는 보이지 않으므로 이상적인 ADC에도 오차가 있습니다. 이것을 신호와 잡음의 비(SNR, Signal-to-Noise Ratio)로 쓰면 다음과 같습니다. N은 비트 수이고, 입력 범위를 꽉 채운 사인파를 넣었을 때의 값입니다.

SNR (dB) = 6.02 × N + 1.76

12비트는 74.0 dB, 16비트는 98.1 dB, 24비트는 146.2 dB입니다. **이것은 넘을 수 없는 위쪽 끝이고, 실제 ADC는 자기 잡음 때문에 이보다 낮습니다.** 실제로 잰 값을 같은 식에 넣어 거꾸로 구한 비트 수가 ENOB(Effective Number Of Bits, 유효 비트 수)입니다. 24비트 ADC의 ENOB가 20이면 아래 네 비트는 잡음입니다.

### SAR vs Sigma-Delta

숫자를 찾는 방법이 둘입니다.

**SAR**(Successive Approximation Register, 축차 비교형)는 저울에 추를 큰 것부터 올려 보는 방법입니다. 전체의 절반과 비교해 입력이 크면 그 비트를 남기고 작으면 버립니다. 그다음 4분의 1, 8분의 1로 내려갑니다. 1.85 V를 찾는 과정입니다.

```text
clock  1  try 2048 = 1.6500 V  keep
clock  2  try 3072 = 2.4750 V  drop
clock  3  try 2560 = 2.0625 V  drop
clock  4  try 2304 = 1.8562 V  drop
...
clock 12  try 2297 = 1.8506 V  drop
code 2296 = 1.8498 V
```

비트 하나에 비교 한 번이라 12비트는 12클록이면 끝납니다. STM32F407의 변환 시간에 늘 12 cycle이 붙는 까닭입니다. 대신 열두 번을 비교하는 동안 입력이 움직이면 안 되므로, 먼저 입력을 커패시터에 옮겨 담고 회로에서 떼어 냅니다. 우리의 0.6 V는 이 단계에서 사라졌습니다.

**Σ-Δ**(Sigma-Delta)는 비교기 하나로 "기준보다 큰가"만 아주 자주 묻고, 틀린 만큼을 쌓아 두었다가 다음 질문에 보탭니다. 답은 0과 1뿐이지만 평균을 내면 입력에 가까워집니다. 같은 1.85 V를 가장 단순한 1차 구조로 계산했습니다.

```text
average of   16 bits  1.8562 V  error +6.2 mV
average of  256 bits  1.8434 V  error -6.6 mV
average of 4096 bits  1.8498 V  error -0.2 mV
```

오차는 들쭉날쭉하지만 많이 모을수록 한계가 좁아집니다. **시간을 주고 정밀도를 얻는 셈입니다.** 실제 칩은 더 나은 구조와 필터로 같은 정밀도를 훨씬 빨리 얻습니다. ADS1256은 4차 구조입니다. 그래도 성질은 남습니다. 입력 채널을 바꾸면 필터 안에 앞 채널의 값이 섞여 있어, 새 값으로 채워질 때까지 기다려야 합니다.

두 방법의 차이는 채널을 돌려 가며 읽을 때 가장 크게 드러납니다.

| 부품 | 한 채널만 | 8채널을 돌 때 채널마다 | ENOB |
|---|---:|---:|---:|
| STM32F407 내장(SAR, 12비트) | 초당 200만 | 138,900 | 문서에 없음 |
| ADS8326(SAR, 16비트) | 250,000 | 입력이 하나 | 14.69 |
| ADS1256(Σ-Δ, 24비트) | 30,000 | **547** | 19.8 |

- F407의 8채널 값은 채널마다 15 cycle을 받아 두고 12 cycle에 변환할 때를 계산한 것입니다. 30 MHz ÷ (27 × 8)입니다.
- ADS1256은 한 채널만 읽으면 초당 30,000개지만, 채널을 바꿔 가며 읽으면 모두 합해 4,374개로 줄고(데이터시트 Table 14) 이것을 8로 나눕니다.
- ENOB 둘은 **재는 방법이 달라 바로 견줄 수 없습니다.** ADS8326은 2 kHz 사인파로 잡음과 왜곡을 함께 잰 값이고, ADS1256은 입력을 묶어 두고 잡음만 잰 값입니다. 데이터시트의 ENOB를 볼 때는 숫자보다 조건을 먼저 읽습니다.

### 너무 드물게 읽으면 없는 신호가 보입니다

어느 쪽이든 읽는 횟수의 절반보다 빠른 신호는 느린 가짜 신호로 보입니다. 1 kHz 사인파를 초당 1,500번 읽으면 500 Hz가 나옵니다. 읽은 뒤에는 진짜와 구별할 수 없으므로 읽기 전에 저항과 커패시터로 줄여야 합니다. 이 필터의 요구가 두 구조에서 다릅니다.

- SAR는 읽는 횟수의 절반 위를 필터로 막아야 합니다. 위의 F407이라면 채널마다 69.4 kHz입니다.
- Σ-Δ는 안의 디지털 필터가 대부분을 막습니다. ADS1256에서 바깥 필터가 막을 것은 1.92 MHz의 배수 근처뿐이라 간단한 RC로 됩니다.

### Source impedance와 sampling time

이제 사라진 0.6 V를 찾습니다. ADC가 입력을 받아 두는 부분은 이렇게 생겼습니다.

![센서나 분압 회로의 전압이 저항 R_AIN을 지나 핀에 온다. MCU 안에서 sampling 동안만 닫히는 스위치와 저항 R_ADC를 거쳐 커패시터 C_ADC를 채운다. 핀에는 배선과 부품의 용량이 붙어 있고, C_ADC에는 앞 채널의 전압이 남아 있다](/images/blog/modern-recipes/diagrams/part1-07-sampling-path.svg)

스위치가 닫혀 있는 동안 C_ADC는 핀의 전압을 따라갑니다. 처음 전압은 0이 아니라 **바로 앞에 읽은 채널의 전압**입니다. 그래서 배터리만 읽을 때는 이미 2.1 V가 담겨 있어 티가 안 나고, 0 V인 채널 다음에 읽으면 끌려 내려갑니다.

채우는 길에 있는 저항이 문제입니다. 100 kΩ 두 개로 나눈 분압은 핀에서 보면 50 kΩ짜리 전원과 같습니다(두 저항의 병렬). 받아 두는 시간을 바꿔 가며, 앞 채널이 0 V일 때 배터리 핀을 몇 칸 틀리게 읽는지 계산했습니다. 핀 쪽 용량도 세 가지로 두었습니다.

```text
error in LSB  pin 0.1 pF   pin 10 pF  pin 100 nF
  3 cycles       -1774.4      -708.5       -81.5
 15 cycles        -308.2      -394.8        -0.6
 56 cycles          -0.8       -57.1        -0.6
 84 cycles          -0.0       -15.3        -0.6
144 cycles          -0.0        -0.9        -0.6
480 cycles          -0.0        -0.0        -0.6
```

핀 쪽 용량 10 pF는 배선과 패드로 있을 법한 값을 가정한 것입니다. 이때 15 cycle이면 395칸, 0.32 V가 모자랍니다. 분압을 되돌려 두 배를 하면 배터리가 **4.2 V가 아니라 3.56 V**입니다. 찾던 0.6 V입니다. 핀 쪽 용량을 0.1 pF로 거의 없애도 15 cycle에서는 308칸이 모자라 3.70 V로 읽힙니다. 용량을 정확히 몰라도 원인이 받아 두는 시간이라는 결론은 같습니다.

고치는 방법이 표에 함께 있습니다.

1. **받아 두는 시간을 늘립니다.** 핀 쪽이 10 pF라면 144 cycle로 한 칸 안에 들어옵니다. 20 pF라면 같은 시간에도 8칸이 모자라므로, 용량을 모르면 480 cycle부터 시작합니다. 144 cycle일 때 변환까지 156 cycle, 30 MHz에서 5.2 µs면 한 번을 읽습니다. 배터리처럼 가끔 읽는 값은 이것으로 끝입니다. 채널마다 따로 정할 수 있으므로 저항이 큰 채널만 늘립니다.
2. **핀에 커패시터를 답니다.** 100 nF는 C_ADC의 25,000배라, 잠깐 나눠 줘도 전압이 거의 안 변합니다. 15 cycle로도 0.6칸입니다. 대신 두 가지를 내줍니다. 신호가 느려지고(50 kΩ과 100 nF면 약 32 Hz까지), 자주 읽으면 저항이 커패시터를 다시 채우지 못합니다.
3. **op-amp를 사이에 둡니다.** 빠른 신호를 자주 읽는데 전원의 저항이 크다면 이 방법입니다. 이득 1의 op-amp는 출력 저항이 작아 R_AIN을 거의 없앱니다.

2번에서 자주 읽을 때의 오차입니다.

```text
pin 100 nF, 480 cycles, read every
    1 ms            -0.6
  100 us            -5.3
   20 us           -25.9
```

읽을 때마다 전하를 조금씩 가져가니 저항에 전류가 흐르는 것과 같습니다. 이때는 받아 두는 시간을 늘려도 줄지 않습니다. **읽는 간격을 늘려야** 합니다.

### 데이터시트의 식은 핀 쪽 용량을 뺀 값입니다

ST는 허용되는 저항을 식으로 줍니다(DS8626 Equation 1). 오차 1/4 LSB를 기준으로, k는 받아 두는 cycle 수입니다.

R_AIN = (k − 0.5) / (f_ADC × C_ADC × ln(2^14)) − R_ADC

| 받아 두는 시간 | R_AIN + R_ADC의 상한 (30 MHz) | R_AIN의 상한 (V_DD 1.8 V, 18 MHz) | 한 번 읽는 시간 (30 MHz) |
|---:|---:|---:|---:|
| 3 cycle | 2.1 kΩ | 만족하지 못함 | 0.5 µs |
| 15 | 12.5 kΩ | 14.8 kΩ | 0.9 µs |
| 28 | 23.6 kΩ | 33.4 kΩ | 1.33 µs |
| 56 | 47.7 kΩ | 50 kΩ | 2.27 µs |
| 84 | 71.7 kΩ | 50 kΩ | 3.2 µs |
| 480 | 411.8 kΩ | 50 kΩ | 16.4 µs |

C_ADC는 대표값 4 pF입니다. R_ADC는 최대 6 kΩ인데 V_DD가 1.8 V일 때의 값뿐이고 3.3 V의 값은 문서에 없습니다. 그래서 30 MHz 열은 둘의 합으로 적었습니다. 식의 결과가 커도 R_AIN은 50 kΩ을 넘기지 않습니다(Table 67).

이 표로는 우리 회로에 84 cycle이면 충분합니다. 50 + 6 = 56 kΩ이니까요. 앞의 계산에서도 핀 쪽 용량이 0.1 pF일 때는 맞습니다. 하지만 10 pF가 붙자 15칸이 틀렸습니다. **식에는 핀 쪽 용량이 없기 때문입니다.** 표는 아래쪽 끝으로 보고, 저항이 수십 kΩ이라면 한두 단계 길게 잡거나 커패시터를 답니다.

1.8 V에서 18 MHz로 돌리면 3 cycle을 쓸 수 없습니다. 안쪽 저항만으로도 시간이 모자라, 앞에 op-amp를 달아도 나아지지 않습니다. cycle을 늘리거나 ADC 클록을 낮춥니다.

## 코드 / 실제 사용 예

STM32F407에서 PA0을 ADC1로 한 번 읽는 코드입니다. 다른 곳에서 CPU 클록(HCLK)을 120 MHz, ADC가 붙은 버스의 클록(PCLK2)을 60 MHz로 맞춰 두었고 V_DDA는 2.4~3.6 V라고 가정합니다. ADC2와 ADC3, DMA, 인터럽트는 쓰지 않습니다. 레지스터 이름은 [`stm32f407xx.h`](https://github.com/STMicroelectronics/cmsis-device-f4/blob/v2.6.9/Include/stm32f407xx.h)를 따릅니다.

```c
#include "stm32f407xx.h"

#define HCLK_HZ       120000000u   /* assumed core clock */
#define ADC_TSTAB_US  3u           /* DS8626 Table 67: tSTAB max */

void adc_init(void) {
    RCC->AHB1ENR |= RCC_AHB1ENR_GPIOAEN;
    (void)RCC->AHB1ENR;
    GPIOA->MODER |= GPIO_MODER_MODER0;              // PA0 = analog mode (0b11)

    RCC->APB2ENR |= RCC_APB2ENR_ADC1EN;
    (void)RCC->APB2ENR;
    ADC1->CR2 = 0;                                  // stop before configuration
    ADC1->CR1 = 0;                                  // RES=00: 12-bit, no scan/IRQ

    ADC123_COMMON->CCR = 0;                       // independent, DMA off; ADCPRE=00 -> 30 MHz
    ADC1->SQR1  = 0;                                // L = 0: 1 conversion
    ADC1->SQR3  = 0;                                // 1st conversion = channel 0
    ADC1->SMPR2 = (0b111 << ADC_SMPR2_SMP0_Pos);    // 480 cycles

    ADC1->CR2 |= ADC_CR2_ADON;
    // each iteration takes at least one HCLK cycle: 360 cycles = 3 us at 120 MHz
    for (volatile uint32_t i = 0; i < ADC_TSTAB_US * (HCLK_HZ / 1000000u); i++) { }
}

uint16_t adc_read(void) {
    ADC1->CR2 |= ADC_CR2_SWSTART;
    while (!(ADC1->SR & ADC_SR_EOC)) { }
    return (uint16_t)ADC1->DR;                      // reading DR clears EOC
}

float adc_to_volt(uint16_t code, float vref) {
    return code * vref / 4096.0f;                   // 1 LSB = VREF+ / 2^12
}
```

다른 보드로 옮길 때 바꿀 곳입니다.

- **ADC 클록.** `ADCPRE`가 00이면 PCLK2의 절반, 여기서는 30 MHz입니다. 최대는 36 MHz입니다. PCLK2가 84 MHz라면 절반인 42 MHz는 넘치므로 4로 나눠 21 MHz로 씁니다.
- **받아 두는 시간.** `SMP0`의 `0b111`은 가장 긴 480 cycle입니다. 먼저 이 값으로 맞는지 보고, 여러 채널을 빨리 읽어야 할 때 줄입니다.
- **핀.** analog 모드로 두면 디지털 입력과 pull-up, pull-down이 끊깁니다. 이 줄을 빠뜨리면 디지털 입력 회로가 붙은 채로 남고, 앞에서 pull 저항을 켜 둔 핀이라면 그 저항이 분압에 끼어듭니다.
- **켠 뒤의 기다림.** `ADON` 뒤에는 최대 3 µs를 기다립니다.
- **4096으로 나누기.** 한 칸이 V_REF+ / 4096이므로 4095가 아닙니다.

`EOC`(End Of Conversion)를 기다리는 반복문에는 제품에서 시간제한을 둡니다. `arm-none-eabi-gcc` 16.2.0으로 경고 없이 빌드되며, 보드에서 돌리지는 않았습니다. QEMU의 F4 보드 모델은 `EOC`를 세우지 않아 이 반복문에서 멈춥니다.

```bash
arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -mfloat-abi=hard -mfpu=fpv4-sp-d16 -O2 \
  -ffreestanding -DSTM32F407xx -I cmsis_device_f4/Include \
  -I CMSIS_5/CMSIS/Core/Include -Wall -Wextra -c adc.c
```

이 코드는 채널 0만 읽습니다. 채널을 바꿔 읽으려면 변환할 채널 번호를 먼저 넣습니다.

```c
uint16_t adc_read_channel(uint32_t ch) {            // ch = 0..9
    ADC1->SQR3 = ch;                                // next conversion uses this channel
    return adc_read();
}
```

새 채널의 핀도 analog 모드로 두고 `SMPR2`에 그 채널의 시간을 넣어야 합니다. 위의 초기화는 채널 0만 480 cycle로 정했으므로 나머지는 가장 짧은 3 cycle로 남아 있습니다.

여러 번 읽은 값을 DMA로 메모리에 쌓는 코드는 [4-10](/blog/embedded/modern-recipes/part4-10-dma-basics)에 있습니다.

## 값이 틀릴 때 찾는 순서

| 보이는 것 | 의심할 것 | 확인하는 법 |
|---|---|---|
| 채널을 돌리면 틀리고 하나만 읽으면 맞음 | 받아 두는 시간 | 같은 채널을 **연달아 두 번** 읽음. 둘째 값이 더 가까우면 이것 |
| 옆 채널의 전압을 바꾸면 따라 움직임 | 같음 | 480 cycle로 바꿔 줄어드는지 봄 |
| 하나만 읽어도 늘 조금 낮고, 천천히 읽으면 나아짐 | 읽는 간격이 짧아 저항이 못 채움 | 간격을 10배로 |
| 모든 채널이 같은 비율로 틀림 | V_REF+의 실제 전압 | 테스터로 재서 `vref`에 넣음 |
| 값이 떨림 | 전원과 접지의 잡음 | V_REF+의 커패시터, 접지 배선 |
| 느린 파도 모양이 보임 | 드물게 읽어 생긴 가짜 신호 | 읽는 횟수를 바꿔 파도의 주기도 바뀌는지 봄 |

첫 줄의 시험은 배터리 채널을 읽는 줄을 한 번 더 쓰면 됩니다. `adc_read_channel(0); code = adc_read_channel(0);`처럼 앞의 값은 버립니다. 두 번 읽고 앞의 것을 버리는 방법은 급할 때의 해결책도 됩니다. 앞에 읽은 전압에서 이어서 채우므로 시간을 두 배쯤 준 것과 비슷합니다. 다만 원인이 저항이라는 것을 알았다면 시간을 늘리는 편이 분명합니다.

## 자주 보는 함정

> ⚠️ V_REF+의 커패시터를 빠뜨림

결과는 기준 전압에 대한 비율이라 V_REF+가 흔들리면 모든 값이 같이 흔들립니다. ST의 AN2834는 별도의 기준 전압을 넣을 때 이 핀에 10 nF와 1 µF를 함께 달고, 전압은 2.4 V와 V_DDA 사이에 두라고 합니다(4.2.1절). 다른 칩이라면 그 데이터시트의 전원 그림에서 값을 확인합니다.

> ⚠️ 아날로그 접지와 디지털 접지를 여러 곳에서 이음

AN2834는 두 접지를 **한 점에서만** 이으라고 권합니다(4.2.13절). 여러 곳에서 이으면 디지털 회로의 전류가 아날로그 접지를 지나갑니다.

> ⚠️ 비트 수로 ADC를 고름

16비트 ADC로 바꿔도 앞의 0.6 V는 그대로입니다. 받아 둔 전압이 틀렸기 때문입니다. 외장 SAR도 입력 커패시터가 있으므로 데이터시트에서 입력 용량과 받아 두는 시간을 찾습니다.

## 정리

- 배터리가 약 3.6 V로 보인 것은 50 kΩ을 통해 C_ADC를 채우기에 15 cycle이 짧았기 때문입니다. 핀 쪽을 10 pF로 보고 계산하면 3.56 V입니다. 144 cycle로 늘리거나(핀 쪽 용량을 모르면 480) 핀에 100 nF를 답니다.
- 데이터시트의 저항 표에는 핀 쪽 용량이 빠져 있습니다. 저항이 수십 kΩ이면 여유를 둡니다.
- 채널마다 초당 수만 번 이상이 필요하면 SAR, 수백 번으로 충분하고 작은 차이를 봐야 하면 Σ-Δ를 고릅니다. 배터리 감시는 내장 SAR로 충분합니다.
- ENOB는 재는 조건이 같을 때만 견줍니다.

다음 편 [1-08](/blog/embedded/modern-recipes/part1-08-dac-principles)은 반대로 숫자를 전압으로 바꾸는 DAC(Digital-to-Analog Converter)입니다. 거기서도 핀의 전압이 표와 다른 까닭을 찾습니다.

## 계산 코드

```bash
python3 adc.py sar
python3 adc.py sd
python3 adc.py scan
```

`scan()` 안의 `v`, `r`, 용량을 내 회로의 값으로 바꾸면 필요한 cycle 수가 나옵니다. R_ADC는 1.8 V의 최대값 6 kΩ을 넣었으므로 3.3 V에서는 조금 넉넉한 쪽일 것으로 봅니다. 문서에 값이 없어 확인하지는 못했습니다. 앞 채널은 0 V로 두었습니다. 앞 채널의 전압이 가까울수록 오차는 작아집니다.

<details>
<summary>adc.py</summary>

```python title="adc.py"
# adc.py - three small models of an ADC. Everything printed is calculated.
#   python3 adc.py sar     how a 12-bit SAR finds a voltage
#   python3 adc.py sd      how a sigma-delta gets a fine value from one bit
#   python3 adc.py scan    a battery divider read right after another channel
import math, sys

VREF = 3.3
LSB = VREF / 4096
R_ADC, C_ADC, F_ADC = 6e3, 4e-12, 30e6      # switch, sampling capacitor, ADC clock

def sar(v, bits=12):
    code = 0
    for i in range(bits):
        trial = code | 1 << (bits - 1 - i)
        level = trial * VREF / 2 ** bits
        keep = v >= level
        if keep:
            code = trial
        if i < 4 or i == bits - 1:
            print(f"clock {i + 1:2}  try {trial:4} = {level:.4f} V  {'keep' if keep else 'drop'}")
        elif i == 4:
            print("...")
    print(f"code {code} = {code * LSB:.4f} V")

def sigma_delta(v):
    store, ones = 0.0, 0
    for n in range(1, 4097):
        bit = store >= 0                    # the comparator: one bit per clock
        store += v - (VREF if bit else 0)   # keep what that bit got wrong
        ones += bit
        if n in (16, 256, 4096):
            got = ones / n * VREF
            print(f"average of {n:4} bits  {got:.4f} V  error {(got - v) * 1000:+.1f} mV")

def on_time(cycles):
    return (cycles - 0.5) / F_ADC           # same half cycle as Equation 1

def small_pin(v, r_source, c_pin, cycles, steps=20000):
    """Error when C_ADC starts at 0 V and the pin has only stray capacitance."""
    pin, cap, dt = v, 0.0, on_time(cycles) / steps
    a, b, c = dt / (R_ADC * C_ADC), dt / (R_ADC * c_pin), dt / (r_source * c_pin)
    for _ in range(steps):                  # implicit Euler, two capacitors
        pin = (pin + c * v + b * cap / (1 + a)) / (1 + b + c - a * b / (1 + a))
        cap = (cap + a * pin) / (1 + a)
    return (cap - v) / LSB

def large_pin(v, r_source, c_pin, cycles, period):
    """Error after many reads when a large capacitor sits at the pin."""
    fill = 1 - math.exp(-on_time(cycles) / (R_ADC * C_ADC))
    keep = math.exp(-period / (r_source * c_pin))
    pin = v
    for _ in range(int(20 * r_source * c_pin / period) + 1):
        pin *= 1 - C_ADC / (C_ADC + c_pin)  # C_ADC takes its charge from the pin
        seen = pin * fill
        pin = v + (pin - v) * keep          # the source refills it slowly
    return (seen - v) / LSB

def scan():
    v, r = 2.1, 50e3                        # 4.2 V battery, 100 k over 100 k
    print("error in LSB  pin 0.1 pF   pin 10 pF  pin 100 nF")
    for cycles in (3, 15, 56, 84, 144, 480):
        print(f"{cycles:3} cycles    {small_pin(v, r, 0.1e-12, cycles):10.1f}  "
              f"{small_pin(v, r, 10e-12, cycles):10.1f}  "
              f"{large_pin(v, r, 100e-9, cycles, 1e-3):10.1f}")
    print("pin 100 nF, 480 cycles, read every")
    for period, name in ((1e-3, "1 ms"), (100e-6, "100 us"), (20e-6, "20 us")):
        print(f"{name:>8}      {large_pin(v, r, 100e-9, 480, period):10.1f}")

if __name__ == "__main__":
    what = sys.argv[1] if len(sys.argv) > 1 else "scan"
    {"sar": lambda: sar(1.85), "sd": lambda: sigma_delta(1.85), "scan": scan}[what]()
```

</details>

## 참고 자료

TI 링크(`/lit/ds/symlink/`)는 항상 최신판을 열고, ST 링크도 판이 고정되지 않습니다. 이 글은 아래 판을 기준으로 2026-10-11에 확인했습니다.

- STMicroelectronics, [DS8626 STM32F405xx/STM32F407xx 데이터시트](https://www.st.com/resource/en/datasheet/stm32f407vg.pdf), Rev 12(2026-03). Table 67, Equation 1, Table 68, Figure 49, 3.14절.
- STMicroelectronics, [RM0090 참조 매뉴얼](https://www.st.com/resource/en/reference_manual/rm0090-stm32f405415-stm32f407417-stm32f427437-and-stm32f429439-advanced-armbased-32bit-mcus-stmicroelectronics.pdf), Rev 22(2026-05). 8.3.12, 13.3.8, 13.5, 13.13.5, 13.13.16절.
- STMicroelectronics, [AN2834 How to optimize the ADC accuracy in the STM32 MCUs](https://www.st.com/content/ccc/resource/technical/document/application_note/group0/3f/4c/a4/82/bd/63/4e/92/CD00211314/files/CD00211314.pdf/jcr%3Acontent/translations/en.CD00211314.pdf), Rev 10(2024-10). 공식 보관 PDF 링크입니다. 4.2.1·4.2.2·4.2.13·4.4.2·4.4.3절, Figure 20.
- Texas Instruments, [ADS8326 데이터시트](https://www.ti.com/lit/ds/symlink/ads8326.pdf), SBAS343C(2009-09 개정). 전기적 특성 표, serial interface timing 그림 주석, ENOB 정의, Layout 절.
- Texas Instruments, [ADS1255/ADS1256 데이터시트](https://www.ti.com/lit/ds/symlink/ads1256.pdf), SBAS288K(2013-09 개정). Noise Performance 절, Table 2, Table 12, Table 14, Figure 25.
- STMicroelectronics, [cmsis-device-f4 v2.6.9 `stm32f407xx.h`](https://github.com/STMicroelectronics/cmsis-device-f4/blob/v2.6.9/Include/stm32f407xx.h). 레지스터 매크로.

## 관련 항목

- [1-08: DAC 동작 원리](/blog/embedded/modern-recipes/part1-08-dac-principles) — 다음 편. 숫자를 전압으로 바꿀 때 생기는 차이
- [4-10: 임베디드 DMA 기초](/blog/embedded/modern-recipes/part4-10-dma-basics) — ADC의 값을 CPU 없이 계속 받는 법
- [ESP32-C3 ADC](/blog/embedded/riscv/esp32-c3-mastering/chapter06-adc-touch) — 같은 배터리 분압을 다른 칩에서 읽고 보정하는 법
- [1-06: I2C 하드웨어 분석](/blog/embedded/modern-recipes/part1-06-i2c-hardware) — 외장 ADC와 센서를 잇는 버스
