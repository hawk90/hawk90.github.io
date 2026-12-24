---
title: "DAC 동작 원리 — R-2R Ladder·Sigma-Delta·Settling Time"
slug: "embedded/modern-recipes/part1-08-dac-principles"
date: 2026-04-10T09:08:00
description: "STM32F407의 PA4로 750 Hz 사인파를 내면 표에 적은 전압과 다른 파형이 나옵니다. 끝이 잘리는 범위, 계단과 필터, 부하, 저항 오차를 크기로 계산해 고칠 순서를 정하고, TIM6과 DMA로 돌리는 코드와 보드에서 확인할 값을 줍니다."
series: "Modern Embedded Recipes"
seriesOrder: 8
tags: [recipes, dac, hw-basics]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **DAC(Digital-to-Analog Converter)는 숫자를 전압으로 바꾸지만, 핀의 전압은 표에 적은 숫자 그대로가 아닙니다.** STM32F407에서는 먼저 표의 진폭을 출력 범위 안으로 줄이고, 그다음 필터로 계단을 지웁니다. 진폭을 그대로 두고 필터만 달면 파형이 찌그러진 채 남습니다.

## 어떤 상황에서 쓰나

[1-07](/blog/embedded/modern-recipes/part1-07-adc-principles)의 ADC는 전압을 숫자로 바꿨습니다. 이번에는 반대입니다. STM32F407 보드의 PA4 핀에서 750 Hz 사인파를 내려고 합니다. 센서 회로를 시험할 신호가 필요해서이고, 밸브나 모터 드라이버에 줄 기준 전압, 짧은 알림음, 보정용 전압도 만드는 방법은 같습니다.

12비트 DAC이니 코드는 0부터 4095까지입니다. 3.3 V를 다 쓰고 싶어 0과 4095를 꽉 채운 사인파 표를 만들고, 1초에 48,000번 하나씩 내보내려고 합니다. 이 DAC가 보장하는 범위 끝에서 출력이 멈춘다고 보고 계산하면, 핀의 파형은 사인파가 아니라 위아래가 납작한 계단입니다. 이 글의 질문은 **핀의 전압이 왜 표와 다르고, 무엇부터 고쳐야 가까워지나**입니다.

답부터 숫자로 봅니다. 아래 명령은 표의 숫자가 핀과 필터를 지난 뒤의 전압을 계산합니다. `sine`은 750 Hz 성분의 진폭이고, `everything else`는 960 kHz까지의 원하지 않은 성분을 모두 합쳐 750 Hz 성분과 비교한 크기입니다. 전체 코드는 [글 뒤](#전체-코드와-모델의-범위)에 있습니다.

```bash
python3 dacpath.py summary
```

```text
full-scale table, no filter  sine 1.568 V  everything else  5.942 %
full-scale table, 1st order  sine 1.516 V  everything else  3.886 %
1.35 V table,     no filter  sine 1.349 V  everything else  2.791 %
1.35 V table,     1st order  sine 1.305 V  everything else  0.141 %
1.35 V table,     2nd order  sine 1.337 V  everything else  0.071 %
```

진폭을 그대로 두고 필터만 달면 5.9 %가 3.9 %로 줄어들 뿐입니다. 진폭을 1.35 V로 줄이고 같은 필터를 달면 0.14 %가 됩니다. 이 차이가 왜 생기는지 신호가 지나는 순서대로 따라갑니다.

지금 보드에서 파형이 안 나와 찾아왔다면 [보드에서 확인하기](#보드에서-확인하기)부터 봐도 됩니다. 계산에는 Python 3만 있으면 됩니다. 이 글의 파형과 비율은 모두 **계산한 값**이고, 계산에 넣은 DAC의 성질은 데이터시트에서 가져왔습니다.

## 숫자가 전압이 되기까지

그림의 빨간 글씨가 이 글에서 다룰 차이들입니다. 왼쪽의 파란 상자는 숫자, 오른쪽의 초록 상자는 전압입니다.

![사인파 표의 값이 DMA로 DHR1에, TIM6의 48 kHz 트리거로 DOR1에 옮겨지고, 변환기와 출력 버퍼를 거쳐 PA4와 RC 필터로 나간다. DOR1에서 계단, 변환기에서 기준 전압과 저항 오차, 버퍼에서 잘림, 필터에서 다음 단의 부하가 생긴다](/images/blog/modern-recipes/diagrams/part1-08-dac-path.svg)

DAC 채널 하나에는 값을 담는 자리가 둘 있습니다. **DHR**(Data Holding Register)은 다음에 낼 값이 기다리는 곳이고(코드에서는 12비트 값을 오른쪽에 맞춰 쓰는 주소인 `DHR12R1`로 씁니다), **DOR**(Data Output Register)은 지금 핀으로 나가고 있는 값입니다. 코드는 DHR에만 쓸 수 있습니다. 트리거를 켜 두면 타이머가 신호를 줄 때마다 DHR이 DOR로 넘어가므로, 값이 바뀌는 시각을 코드의 실행 속도가 아니라 타이머가 정합니다.

DOR의 코드는 기준 전압 V_REF+의 비율로 바뀝니다.

```text
V = VREF+ x code / 4096        1 LSB = 3.3 V / 4096 = 0.81 mV
```

LSB(Least Significant Bit)는 가장 낮은 비트, 곧 코드 1만큼의 전압입니다. ST 참조 매뉴얼(RM0090)의 옛 판에는 4095로 나눈 식이 있지만, 이 절은 2017년의 Rev 14에서 고쳐졌고 Rev 22는 4096으로 나눕니다. 두 식의 차이는 가장 큰 코드에서도 0.8 mV라, 뒤에서 볼 이 DAC의 오차보다 훨씬 작습니다.

### 비트마다 두 배인 전압

12개의 비트가 어떻게 전압 하나로 합쳐질까요. 가장 많이 쓰이는 설명 모델이 **R-2R 저항망**(R-2R ladder)입니다. 저항값이 R과 2R 두 가지뿐이고, 비트마다 스위치가 2R의 끝을 V_REF+나 GND에 연결합니다.

![R-2R 저항망 DAC. D0부터 D11까지 비트마다 2R이 하나씩 달리고, 이웃한 마디는 R로 이어지며, D0 쪽 끝은 2R로 GND에 종단된다. 출력은 가장 높은 비트 D11 쪽에서 나온다](/images/blog/modern-recipes/diagrams/part1-08-r2r-ladder.svg)

맨 왼쪽 마디에서 보면 종단 저항 2R과 D0의 2R이 나란히 있어 합치면 R입니다. 옆 마디로 가며 R을 하나 지나면 다시 2R이 됩니다. 어느 마디에서 보든 왼쪽이 2R이고 그 마디의 비트도 2R이라, 왼쪽에서 온 전압과 비트의 전압이 반씩 섞입니다. 낮은 비트의 몫은 마디를 하나 지날 때마다 절반이 되므로, 거꾸로 비트가 하나 올라갈 때마다 몫이 두 배입니다. D11만 켜면 V_REF+의 절반, D10만 켜면 4분의 1입니다.

"두 배"는 저항이 정확할 때의 이야기입니다. 저항이 조금씩 틀리면 어떻게 되는지는 [뒤에서](#숫자-자체가-빗나간다) 봅니다. DS8626과 RM0090에는 F407의 DAC 안이 어떤 회로인지 나오지 않으므로, 이 저항망은 원리를 이해하는 모델로만 씁니다.

## 끝이 잘린다

변환기 뒤에는 바깥 회로에 전류를 내주는 **출력 버퍼**가 있습니다. STM32F405/407 데이터시트(DS8626 Table 74)는 버퍼를 켰을 때 0.2 V부터 V_DDA − 0.2 V까지만 보장합니다. V_DDA는 아날로그 회로의 전원이고, 3.3 V라면 3.1 V가 위쪽 끝입니다. V_REF+도 3.3 V이면 코드로는 249부터 3847까지입니다. 데이터시트는 V_REF+가 3.6 V일 때 이 범위를 `0x0E0`~`0xF1C`(224~3868)로 적습니다. 기준 전압이 다르면 코드도 달라지므로 다시 계산합니다.

이 범위 끝에서 정확히 잘린다고 가정하고, 표의 진폭을 줄여 가며 계산합니다. `cut`은 64개의 값 중 잘린 개수입니다. THD(Total Harmonic Distortion)는 750 Hz의 정수배인 1500, 2250 Hz 등에 생긴 성분을 모두 합쳐 750 Hz 성분과 비교한 값으로, 파형이 찌그러진 정도를 나타냅니다.

```bash
python3 dacpath.py clip
```

```text
asked 1.65 V  codes    0..4095  pin 0.20..3.10 V  cut 22/64 steps  THD 5.24 %  (2250 Hz 4.26 %)
asked 1.55 V  codes  124..3972  pin 0.20..3.10 V  cut 14/64 steps  THD 2.57 %  (2250 Hz 1.79 %)
asked 1.45 V  codes  248..3848  pin 0.20..3.10 V  cut  2/64 steps  THD 0.02 %  (2250 Hz 0.00 %)
asked 1.35 V  codes  372..3724  pin 0.30..3.00 V  cut  0/64 steps  THD 0.02 %  (2250 Hz 0.00 %)
```

진폭 1.65 V로 표를 만들면 64개 중 22개가 잘리고 5.24 %가 찌그러집니다. 가장 큰 찌꺼기는 750 Hz의 세 배인 2250 Hz에 4.26 %로 생깁니다. 이 주파수는 원하는 신호와 가까워서, RC 필터로 줄이려면 신호도 함께 깎입니다. 48 kHz 근처의 계단을 지우려고 만든 필터는 2250 Hz를 거의 그대로 통과시킵니다. 처음의 표에서 필터만 달았을 때 3.9 %가 남은 이유입니다.

진폭을 먼저 줄이는 순서는 샘플 수가 달라져도 같습니다. 한 주기의 샘플이 34개보다 적으면(48 kHz에서 약 1.4 kHz부터) 계단이 잘림보다 커집니다. 그래도 계단은 신호에서 멀리 있어 필터나 더 높은 갱신 주파수로 줄일 수 있지만, 잘림은 표를 고치기 전에는 남습니다.

아래 그림에서 왼쪽의 납작한 부분이 잘린 곳입니다. 오른쪽은 진폭을 줄인 뒤에 남는 계단이고, 필터로 지웁니다.

![계산한 두 파형. 왼쪽은 0~3.3 V로 만든 표가 핀에서 0.2 V와 3.1 V에 잘려 위아래가 납작한 모양. 오른쪽은 진폭 1.35 V 표의 계단과, 1차 RC 필터를 지나 조금 늦고 매끈해진 곡선](/images/blog/modern-recipes/diagrams/part1-08-clip-steps.svg)

### 범위 안의 표 만들기

1.45 V는 계산으로는 거의 잘리지 않지만 여유가 없습니다. 이 DAC는 출력 전체가 최대 10 mV 밀릴 수 있고 기울기도 최대 0.5 % 틀릴 수 있습니다. 그래서 **양쪽에 0.1 V씩 남긴 1.35 V**를 고릅니다. 아래 스크립트는 진폭과 중심을 전압으로 받아 표를 만들고, 범위를 벗어나면 만들지 않습니다.

```python title="mktable.py"
#!/usr/bin/env python3
"""Make a sine table that stays inside the DAC's output range.

python3 mktable.py [--amp V] [--mid V] [--vref V] [--vdda V] [--n N] [--no-buffer]
"""
import argparse
import math

p = argparse.ArgumentParser()
p.add_argument("--amp", type=float, default=1.35, help="peak, V")
p.add_argument("--mid", type=float, default=1.65, help="centre, V")
p.add_argument("--vref", type=float, default=3.3)
p.add_argument("--vdda", type=float, default=3.3)
p.add_argument("--n", type=int, default=64)
p.add_argument("--no-buffer", action="store_true")
a = p.parse_args()

lsb = a.vref / 4096
top = a.vref - lsb                      # code 4095
lo, hi = (0.0005, top) if a.no_buffer else (0.2, min(a.vdda - 0.2, top))
code = [round((a.mid + a.amp * math.sin(2 * math.pi * i / a.n)) / lsb)
        for i in range(a.n)]
if min(code) * lsb < lo or max(code) * lsb > hi:
    raise SystemExit(f"{min(code) * lsb:.3f}..{max(code) * lsb:.3f} V does not fit "
                     f"{lo:.3f}..{hi:.3f} V: lower --amp or move --mid")

print(f"/* mktable.py: {a.mid} V +/- {a.amp} V, VREF+ {a.vref} V, "
      f"codes {min(code)}..{max(code)} */")
print(f"#define SINE_N {a.n}u")
print("static const uint16_t sine_table[SINE_N] = {")
for i in range(0, a.n, 8):
    print("    " + " ".join(f"{c:4d}," for c in code[i:i + 8]))
print("};")
```

```bash
python3 mktable.py --amp 1.65        # refused
python3 mktable.py > sine_table.h
```

```text
0.000..3.300 V does not fit 0.200..3.100 V: lower --amp or move --mid
```

```c title="sine_table.h"
/* mktable.py: 1.65 V +/- 1.35 V, VREF+ 3.3 V, codes 372..3724 */
#define SINE_N 64u
static const uint16_t sine_table[SINE_N] = {
    2048, 2212, 2375, 2534, 2689, 2838, 2979, 3111,
    3233, 3343, 3441, 3526, 3596, 3651, 3691, 3716,
    3724, 3716, 3691, 3651, 3596, 3526, 3441, 3343,
    3233, 3111, 2979, 2838, 2689, 2534, 2375, 2212,
    2048, 1884, 1721, 1562, 1407, 1258, 1117,  985,
     863,  753,  655,  570,  500,  445,  405,  380,
     372,  380,  405,  445,  500,  570,  655,  753,
     863,  985, 1117, 1258, 1407, 1562, 1721, 1884,
};
```

기준 전압이나 전원이 다른 보드라면 `--vref`와 `--vdda`를 바꿉니다. V_REF+가 3.0 V인 보드에서는 1.65 ± 1.35 V가 들어가지 않는다고 거절하므로, `--mid 1.5 --amp 1.2`처럼 가운데를 옮깁니다.

버퍼를 끄는 방법도 있습니다. `DAC_CR`의 `BOFF1`을 1로 쓰면 전형값 0.5 mV부터 최대 V_REF+ − 1 LSB까지 낼 수 있습니다. 대신 다음 문제가 커집니다.

### 버퍼가 없으면 전류도 없다

버퍼를 끄면 핀은 최대 15 kΩ 저항을 거쳐 전압을 냅니다. 다음 회로의 입력 저항과 이 15 kΩ이 전압을 나눠 갖습니다. 1.65 V에 해당하는 코드를 넣었을 때 부하에 걸리는 전압입니다.

```bash
python3 dacpath.py load
```

```text
load   1500000 ohm: 1.6337 V
load    100000 ohm: 1.4348 V
load     10000 ohm: 0.6600 V
load         8 ohm: 0.0009 V
8 ohm at 3.1 V would take 388 mA
```

데이터시트가 1 % 정확도의 조건으로 적은 1.5 MΩ에서는 1.63 V로 거의 그대로이고, 10 kΩ만 달아도 0.66 V로 떨어집니다. **버퍼는 켜 두고 범위를 지키는 것**이 기본이고, 0 V 근처가 꼭 필요하면 버퍼를 끄고 입력 저항이 매우 큰 연산 증폭기(op-amp)를 바로 뒤에 둡니다.

버퍼를 켜도 아무것이나 달 수 있는 것은 아닙니다. 조건은 저항 5 kΩ 이상, 커패시터 50 pF 이하입니다.

> ⚠️ 스피커나 모터를 PA4에 바로 연결하지 않습니다. 8 Ω 스피커에 3.1 V를 걸려면 388 mA가 필요한데, 이 칩의 핀은 절대 최대 정격이 25 mA입니다. 스피커에는 오디오 앰프, 모터에는 모터 드라이버를 사이에 둡니다. 신호가 1.65 V를 중심으로 움직이므로, 앰프 입력에는 직류를 막는 커패시터를 직렬로 넣거나 앰프의 데이터시트가 정한 방법으로 연결합니다.

> ⚠️ 리셋 직후와 DAC가 꺼져 있는 동안 PA4는 전압을 정하지 않습니다. 이때 핀은 어디에도 연결되지 않은 입력과 같습니다(RM0090 8.3.1절). 밸브나 모터 드라이버에 연결한다면 100 kΩ쯤의 저항을 PA4와 GND 사이에 달아 0 V로 두고, 드라이버의 enable은 DAC가 켜진 뒤에 올립니다.

> ⚠️ PA4를 5 V에 끌어 올리지 않습니다. STM32F4의 많은 핀은 5 V를 견디지만 PA4와 PA5는 그렇지 않은 핀입니다. 정상 동작에서는 V_DDA + 0.3 V, 곧 3.6 V를 넘기지 않아야 하고, 4.0 V는 칩이 상할 수 있는 절대 최대 정격입니다. 0~5 V나 0~10 V를 받는 장치에는 더 높은 전원으로 동작하는 op-amp로 키워서 보냅니다. 이때 op-amp의 출력이 STM32의 핀으로 되돌아오지 않게 합니다.

## 계단으로 나온다

DAC는 다음 트리거가 올 때까지 같은 전압을 유지합니다. 이렇게 값을 붙들어 두는 방식을 **영차 홀드**(zero-order hold)라고 합니다. 1초에 48,000번 바꾸면 한 칸은 20.8 µs이고, 1.35 V 표에서 가장 큰 칸은 약 0.13 V입니다.

### 계단은 높은 주파수의 신호다

계단은 원하는 사인파에 다른 사인파들이 더해진 것으로 볼 수 있습니다. 더해진 성분은 갱신 주파수 f_s의 정수배 양옆에 신호 주파수만큼 떨어져 생깁니다. 48 kHz로 750 Hz를 내면 47.25 kHz와 48.75 kHz, 그다음은 95.25 kHz와 96.75 kHz입니다. 이것을 **이미지(image) 성분**이라고 합니다. ADC에서 높은 주파수가 낮은 주파수로 둔갑하던 일의 반대 방향입니다.

이미지 성분의 크기는 계단의 모양이 정합니다. 가장 큰 이미지 성분은 신호의 f / (f_s − f)배입니다. 여기서는 750 / 47250이니 약 1.6 %, 데시벨로 −36 dB입니다. dB는 전압의 비를 로그로 적은 것으로, −20 dB가 10분의 1, −60 dB가 1000분의 1입니다. 비율을 곱하는 일이 dB에서는 더하기가 되므로, −20 dB로 줄인 것을 다시 −40 dB 줄이면 −60 dB입니다. **신호가 f_s에 비해 느릴수록 이미지 성분은 작고 멀리 있습니다.**

필터는 이 성분을 받을 회로가 있을 때 필요합니다. 천천히 움직이는 밸브의 드라이버처럼 48 kHz에 반응하지 않는 부하라면 계단 그대로도 됩니다. 앰프나 ADC처럼 그 주파수를 통과시키는 회로가 뒤에 있으면 필터를 답니다. ADC로 다시 읽는다면 이미지 성분이 낮은 주파수로 접혀 들어올 수도 있습니다.

### 필터의 R과 C 고르기

낮은 주파수만 통과시키는 회로를 저역 통과 필터라 하고, 가장 간단한 것이 저항 하나와 커패시터 하나로 만드는 1차 RC 필터입니다. 신호가 0.707배(−3 dB)로 줄어드는 주파수를 차단 주파수 f_c라 하고, 1 / (2πRC)로 구합니다. 부품은 네 단계로 고릅니다.

1. **목표를 정합니다.** 여기서는 이미지 성분을 신호의 1000분의 1, −60 dB로 둡니다.
2. **필터가 줄일 양을 구합니다.** 이미 −36 dB이니 신호보다 24 dB 더 줄이면 됩니다. 필터는 신호도 조금 깎으므로, 이미지 성분은 그만큼 더 줄여야 합니다.
3. **차수와 f_c를 정합니다.** 아래 명령이 1단과 2단 RC에 필요한 f_c와, 그때 신호가 잃는 양을 계산합니다.
4. **R부터 고르고 C를 구합니다.** R은 버퍼의 부하 조건인 5 kΩ보다 커야 합니다. 그러면 핀에서 본 부하는 어느 주파수에서나 R보다 작아지지 않고, 필터의 커패시터가 핀에 직접 달리지도 않습니다.

```bash
python3 dacpath.py filter 750
```

```text
image at 47250 Hz is -36.0 dB, filter must add 24.0 dB
1 RC stage(s): fc   2886 Hz each, RC  55.14 us, signal loses  0.28 dB
2 RC stage(s): fc  12227 Hz each, RC  13.02 us, signal loses  0.03 dB
Butterworth, 1 dB loss at 750 Hz: order 1
```

1단이면 f_c가 2886 Hz 이하여야 합니다. R이 클수록 다음 회로의 입력 저항에 전압을 많이 빼앗기므로, 5 kΩ을 막 넘는 5.6 kΩ으로 둡니다. 그러면 C = 1 / (2πRf_c)는 9.85 nF 이상이고, 구하기 쉬운 10 nF를 고릅니다.

```bash
python3 dacpath.py parts
```

```text
R      C       fc       750 Hz    47250 Hz image
 5600  10.0 nF   2842 Hz  -0.29 dB   -60.1 dB
10000   4.7 nF   3386 Hz  -0.21 dB   -58.7 dB
10000   5.6 nF   2842 Hz  -0.29 dB   -60.1 dB
56000   1.0 nF   2842 Hz  -0.29 dB   -60.1 dB
```

5.6 kΩ과 10 nF는 이미지 성분을 −60.1 dB로 줄이고 신호를 0.29 dB 깎습니다. 10 kΩ과 4.7 nF는 −58.7 dB로 조금 모자랍니다. 기준인 −60.1 dB는 부품이 정확할 때의 값이라, 오차가 10 %인 커패시터가 작은 쪽으로 틀리면 −59 dB 남짓이 됩니다. 목표를 꼭 지켜야 하면 C를 12 nF로 올립니다. 필터를 하나 더 달면 어떻게 되는지도 봅니다.

```bash
python3 dacpath.py image
```

```text
      Hz     staircase       1st order       2nd order
     750  1349.40 mV   0.0  1304.73 mV   0.0  1337.19 mV   0.0
   47250    21.42 mV -36.0     1.29 mV -60.1     0.68 mV -65.8
   48750    20.76 mV -36.3     1.21 mV -60.7     0.62 mV -66.6
   95250    10.63 mV -42.1     0.32 mV -72.3     0.09 mV -83.8
   96750    10.46 mV -42.2     0.31 mV -72.6     0.08 mV -84.2
```

2차는 5.6 kΩ·3.3 nF 뒤에 56 kΩ·330 pF를 이은 것입니다. 뒤 단의 저항을 열 배로 잡아 앞 단에 부담을 덜 줬습니다. 신호는 0.08 dB만 줄고 이미지 성분은 −65.8 dB까지 내려갑니다. 대신 출력에 직렬로 남는 저항이 61.6 kΩ으로 1차의 열한 배라, [다음 단의 부담](#다음-단이-필터를-끌어내린다)이 커집니다. 이 필터 뒤에는 이득 1의 op-amp를 두고, STM32F407의 ADC에 바로 연결하지 않습니다. 그림에서 막대가 줄어드는 양은 그 주파수에서 곡선이 내려온 만큼입니다.

![주파수별 크기를 계산한 그림. 750 Hz 신호는 0 dB, 48 kHz 양옆의 이미지 성분은 −36 dB, 96 kHz 근처는 −42 dB다. 1차와 2차 RC 필터의 이득은 750 Hz에서 거의 0 dB이고 48 kHz에서 각각 −24, −30 dB쯤으로 내려간다](/images/blog/modern-recipes/diagrams/part1-08-image-filter.svg)

750 Hz에서는 1차로 충분합니다. 신호가 깎인 0.29 dB는 `mktable.py --amp 1.396`으로 표를 미리 키워 되돌릴 수 있습니다. 신호 주파수가 올라가면 사정이 달라집니다. 같은 48 kHz에서 5 kHz를 내면 어떻게 되는지, 갱신 주파수를 192 kHz로 올리면 나아지는지 봅니다. 마지막 줄의 Butterworth는 통과시킬 구간이 평평하도록 설계한 필터의 이름이고, order가 차수입니다.

```bash
python3 dacpath.py filter 5000
python3 dacpath.py filter 5000 192000
```

```text
image at 43000 Hz is -18.7 dB, filter must add 41.3 dB
1 RC stage(s): cannot reach it, -37.4 dB at best
2 RC stage(s): cannot reach it, -56.1 dB at best
Butterworth, 1 dB loss at 5000 Hz: order 3
image at 187000 Hz is -31.5 dB, filter must add 28.5 dB
1 RC stage(s): fc   4894 Hz each, RC  32.52 us, signal loses  3.10 dB
2 RC stage(s): fc  36506 Hz each, RC   4.36 us, signal loses  0.16 dB
Butterworth, 1 dB loss at 5000 Hz: order 2
```

48 kHz에서는 RC를 두 단 달아도 −60 dB에 닿지 못합니다. f_c를 낮추면 이미지 성분과 함께 신호도 깎여서, 둘의 비율이 1단은 −37.4 dB, 2단은 −56.1 dB에서 멈춥니다. 갱신 주파수를 네 배로 올리면 1단으로도 목표에 닿지만 신호를 3.10 dB 잃고, 2단이면 0.16 dB만 잃습니다. **RC 두 단으로 안 되면 필터를 키우기 전에 f_s부터 올립니다.** 큰 폭으로 뛰는 파형에서 올릴 수 있는 한계는 정착 시간이 정합니다.

### 다음 단이 필터를 끌어내린다

RC 필터의 출력에는 5.6 kΩ이 직렬로 있습니다. 다음 회로의 입력 저항이 이 값에 비해 충분히 크지 않으면 버퍼를 껐을 때와 같은 일이 생깁니다.

```bash
python3 dacpath.py next
```

```text
input  1000000 ohm: DC 1.650 -> 1.641 V, gain -0.05 dB, corner  2858 Hz, pin sees 1005600 ohm at DC
input   100000 ohm: DC 1.650 -> 1.562 V, gain -0.47 dB, corner  3001 Hz, pin sees 105600 ohm at DC
input    10000 ohm: DC 1.650 -> 1.058 V, gain -3.86 dB, corner  4434 Hz, pin sees 15600 ohm at DC
```

입력 저항이 1 MΩ이면 무시할 수 있고, 100 kΩ이면 5 % 작아지며, 10 kΩ이면 64 %만 남습니다. f_c도 2.8 kHz에서 4.4 kHz로 올라가 필터가 약해집니다. 오차를 1 % 안으로 묶고 싶은데 **입력 저항이 R의 100배에 못 미치면** 필터 뒤에 이득 1의 op-amp를 둡니다. STM32F407의 ADC로 받는다면 5.6 kΩ이 [1-07에서 계산한 허용 범위](/blog/embedded/modern-recipes/part1-07-adc-principles#source-impedance와-sampling-time) 안에 드는 샘플 시간, 곧 15 사이클 이상을 고릅니다.

### 정착 시간과 글리치

코드가 바뀐 뒤 출력이 목표값 근처의 정해진 오차 안에 들어와 머물 때까지 걸리는 시간이 **정착 시간**(settling time)입니다. DS8626은 가장 낮은 코드에서 가장 높은 코드로 뛸 때 최종값의 ±4 LSB(10비트 기준이라 3.3 V에서 약 ±13 mV)에 들어오기까지 전형 3 µs, 최대 6 µs로 적습니다.

이 글의 표는 20.8 µs마다 최대 0.13 V만 움직이므로 정착 시간은 문제가 되지 않습니다. 문제가 되는 것은 f_s를 올릴 때입니다. 한 칸이 6 µs보다 짧아지는 약 167 kHz부터는 큰 폭으로 뛰는 파형이 목표에 닿기 전에 다음 값으로 넘어갈 수 있습니다. 앞의 192 kHz는 한 칸이 5.2 µs라 이미 최대값보다 짧습니다. 한 칸의 폭이 작은 사인파라면 시도할 만하지만, 스코프로 계단의 끝이 평평해지는지 확인합니다.

> ⚠️ 데이터시트의 갱신 속도 "최대 1 MS/s"는 코드가 **1 LSB만 바뀔 때**의 값입니다. 전체 폭의 파형을 1초에 100만 번 낼 수 있다는 뜻이 아닙니다.

코드가 바뀌는 순간에는 짧게 튀는 전압도 나올 수 있습니다. 이것이 **글리치**(glitch)입니다. 비트마다 스위치가 조금씩 다른 때에 바뀌어서 생기고, 16비트 DAC가 `0x7FFF`에서 `0x8000`으로 갈 때처럼 많은 비트가 한꺼번에 뒤집히는 곳에서 두드러집니다. 그림에서 튀는 부분의 면적이 글리치의 크기이고, 다시 평평해지기까지가 정착 과정입니다.

![코드가 0x7FFF에서 0x8000으로 바뀔 때 출력이 위아래로 짧게 튄 뒤 1 LSB 높은 값에 정착하는 개념도](/images/blog/modern-recipes/diagrams/part1-08-dac-glitch.svg)

크기의 단위가 전압 × 시간인 nV·s인 이유는 필터 뒤의 결과가 면적으로 정해지기 때문입니다. TI의 외장 DAC인 DAC8552는 이 지점에서 1 LSB를 움직일 때 0.15 nV·s로 적습니다. 이 글리치가 5.6 kΩ·10 nF 필터를 지나면 높이는 면적을 RC 56 µs로 나눈 약 2.7 µV입니다. F407의 데이터시트에는 글리치 항목이 없습니다. 필터 없이 제어 회로에 직접 쓴다면 자주 지나는 코드 근처의 파형을 스코프로 보고, 문제가 되면 동작점을 `0x7FF`/`0x800` 경계에서 옮기거나 글리치 값이 적힌 DAC를 고릅니다.

### 신호도 조금 깎인다

영차 홀드는 원하는 신호도 줄입니다. 신호가 빠를수록 많이 줄고, 비율은 x = πf / f_s라 할 때 sin(x) / x입니다.

```bash
python3 dacpath.py droop
```

```text
   750 Hz: -0.003 dB
  1000 Hz: -0.006 dB
 10000 Hz: -0.629 dB
 20000 Hz: -2.640 dB
 24000 Hz: -3.922 dB
```

48 kHz로 갱신하면 750 Hz에서는 무시해도 되고 20 kHz에서는 2.6 dB, 약 26 %가 줄어듭니다. 20 kHz까지 고르게 내야 한다면 줄어들 만큼 표를 미리 키우거나 f_s를 올립니다.

## 숫자 자체가 빗나간다

지금까지는 DAC가 코드대로 정확한 전압을 낸다고 봤습니다. 사인파의 모양에는 이 가정이 큰 문제가 아니지만, 보정용 전압처럼 **전압값 자체**가 중요할 때는 여기가 핵심입니다.

### 멀티미터로 볼 오차

DS8626 Table 74가 12비트에서 적은 최대 오차는 셋입니다. 한가운데 코드 `0x800`에서 잰 오프셋 ±10 mV, 기울기가 틀리는 이득 오차 ±0.5 %, 곧은 선에서 벗어나는 INL(Integral Non-Linearity) ±4 LSB입니다. 오프셋을 가운데에서 재므로, 이득 오차는 가운데에서 멀어질수록 커진다고 봅니다. INL은 가운데와 재는 곳이 서로 반대로 틀릴 수 있어 8 LSB까지 더합니다. 이 가정으로 세 값이 모두 나쁜 쪽일 때의 범위를 계산합니다.

```bash
python3 dacpath.py board
```

```text
code    0: 0.000 V asked, outside the guaranteed range
code  249: 0.201 V +/- 23.7 mV  (0.061 x VREF+)
code 1024: 0.825 V +/- 20.6 mV  (0.250 x VREF+)
code 2048: 1.650 V +/- 10.0 mV  (0.500 x VREF+)
code 3072: 2.475 V +/- 20.6 mV  (0.750 x VREF+)
code 3847: 3.099 V +/- 23.7 mV  (0.939 x VREF+)
code 4095: 3.299 V asked, outside the guaranteed range
```

12비트의 한 칸은 0.8 mV인데 1.65 V에서도 10 mV, 범위의 끝에서는 24 mV 가까이 틀릴 수 있습니다. **눈금이 촘촘하다고 정확한 것은 아닙니다.** 이보다 정확해야 하면 코드 두 개의 전압을 재서 오프셋과 기울기를 소프트웨어로 보정합니다.

여기에 기준 전압의 오차가 그대로 더해집니다. 출력은 V_REF+의 비율이라, V_REF+가 3.3 V가 아니라 3.2 V이면 모든 전압이 3 % 낮아집니다. F405의 64핀과 90핀 패키지처럼 V_REF+ 핀이 따로 없으면 이 전압이 칩 안에서 V_DDA에 연결되어 있어, 전원의 흔들림이 곧 출력의 흔들림이 됩니다.

V_REF+를 따로 공급할 때는 1.8 V 이상, V_DDA 이하로 두고 전류도 봅니다. ADC도 함께 쓴다면 1-07의 2.4 V 이상 조건을 따릅니다. V_REF+가 3.6 V이고 부하가 없을 때도 코드 `0x800`에서 V_REF+로 최대 240 µA가 들어가고, 이 값은 코드에 따라 변합니다. 잡음을 줄이겠다고 V_REF+ 앞에 100 Ω을 직렬로 넣으면 240 µA × 100 Ω = 24 mV가 떨어집니다. 이 핀은 ADC와 함께 쓰므로 커패시터를 다는 조건은 [1-07](/blog/embedded/modern-recipes/part1-07-adc-principles#자주-보는-함정)을 따릅니다.

### 코드를 올렸는데 전압이 내려갈 수 있나

온도 제어처럼 "모자라면 코드를 1 올린다"는 제어를 예로 듭니다. 코드를 올렸는데 전압이 내려가는 자리가 하나라도 있으면 제어는 그 자리에서 헤맵니다. 코드가 커질 때 출력이 절대 줄지 않는 성질을 **단조성**(monotonicity)이라고 합니다.

이웃한 두 코드 사이의 실제 폭이 1 LSB에서 얼마나 벗어났는지가 DNL(Differential Non-Linearity)입니다. 실제 폭은 (1 + DNL) LSB이므로, **DNL이 −1 LSB보다 크면 단조**입니다. −1.5 LSB라면 코드를 올릴 때 전압이 0.5 LSB 내려갑니다. 반대로 +2 LSB는 한 칸이 넓을 뿐 단조성과 상관없습니다.

앞의 R-2R 저항망으로 이런 일이 언제 생기는지 봅니다. 저항마다 표준편차 `sigma`의 오차를 무작위로 주고, 그런 저항망을 2만 개씩 만들어 DNL을 구했습니다. 4095개의 칸을 다 볼 필요는 없습니다. 비트의 몫은 서로 더해지기만 하므로, 어떤 비트가 켜지고 그 아래가 모두 꺼지는 칸은 어디서나 폭이 같습니다. 그래서 칸의 종류는 비트 수와 같은 12가지입니다.

```bash
python3 dacpath.py dnl
```

```text
12 kinds of step reproduce all 4095 steps within 1e-12 LSB
20000 ladders per row, max |DNL| in LSB
sigma    median     95 %   |DNL|>2   not monotonic   worst step is 0x7FF->0x800
0.01 %     0.18     0.47     0.0 %          0.0 %                  66.8 %
0.02 %     0.37     0.93     0.0 %          1.8 %                  67.2 %
0.05 %     0.93     2.33     9.1 %         24.0 %                  66.6 %
0.10 %     1.85     4.65    45.4 %         50.8 %                  67.1 %
1.00 %    18.48    46.24    99.9 %         95.2 %                  66.5 %
```

첫 줄은 12가지로 줄인 계산이 4095칸을 모두 계산한 것과 같다는 확인입니다. 표에서 `median`은 저항망 2만 개를 가장 큰 DNL 순서로 세웠을 때 가운데 값이고, `95 %`는 20개 가운데 19개가 들어오는 한계입니다. `|DNL|>2`는 F407의 데이터시트가 허용하는 2 LSB를 넘은 비율입니다. 저항의 오차가 0.01 %면 2만 개 가운데 단조성이 깨진 비율이 0.0 %이고, 0.02 %면 1.8 %, 0.1 %면 절반이 깨집니다. 가장 많이 틀리는 칸은 세 번에 두 번꼴로 한가운데인 `0x7FF` → `0x800`입니다. 여기서는 D11 하나가 켜지고 나머지 11개가 모두 꺼지므로, 가장 큰 비트의 오차가 그대로 드러납니다. 나머지 3분의 1은 다른 칸이므로 한가운데만 검사해서는 안 됩니다.

이 결과가 주는 교훈은 둘입니다. 1 %나 0.1 % 저항을 사서 12비트 R-2R DAC를 직접 만들 수는 없습니다. 그리고 데이터시트에서 비트 수와 단조성은 따로 확인합니다. DS8626은 F407의 DNL을 12비트에서 최대 ±2 LSB로 적으므로 이 숫자만으로는 단조가 보장되지 않습니다. 대신 Rev 8의 2.2.37절에 "8-bit or 12-bit monotonic output"이라는 문구가 따로 있고, 단조성은 이 문구에 기댑니다. 한계가 숫자로 필요하면 12비트 코드를 4씩 움직여 10비트로 씁니다. 10비트의 DNL은 최대 ±0.5 LSB라 가장 좁은 칸도 0.5 LSB는 남습니다.

## 표를 핀까지 보내는 코드

이제 `sine_table.h`를 PA4로 보냅니다. CPU가 20.8 µs마다 값을 쓰면 인터럽트 하나만 겹쳐도 시각이 흔들립니다. 그래서 TIM6이 48 kHz로 트리거를 내고, DMA(Direct Memory Access)가 다음 값을 DHR에 채웁니다. 한 번 시작하면 CPU는 할 일이 없습니다.

레지스터에 넣을 값은 다음과 같이 정했습니다. 클록은 [4-04](/blog/embedded/modern-recipes/part4-04-clock-setup)의 설정(HCLK 168 MHz, TIM6 84 MHz)을 가정합니다.

| 정할 것 | 값 | 근거 |
|---|---|---|
| 갱신 주파수 | `ARR` = 84 MHz / 48 kHz − 1 = 1749 | 48000 / 64개 = 750 Hz |
| 트리거 | `TSEL1` = `000` | TIM6의 TRGO (RM0090 Table 75) |
| TIM6이 낼 신호 | `MMS` = `010` | 업데이트 이벤트마다 TRGO |
| DMA | DMA1 스트림 5, 채널 7 | DAC1의 요청 (RM0090 Rev 7은 Table 42, Rev 22는 Table 43) |
| 출력 버퍼 | `BOFF1` = 0 | 켜 둠 |

HAL을 쓴다면 트리거로 `DAC_TRIGGER_T6_TRGO`를 고릅니다. HAL v1.8.5의 헤더는 이 이름 옆에 software trigger라고 적어 두었지만 값은 TIM6입니다.

출력 주파수는 84 MHz / (`ARR` + 1) / 표의 길이입니다. `ARR`과 길이가 모두 정수라 아무 주파수나 정확히 나오지는 않습니다. 440 Hz라면 64개 표에 `ARR` = 2982로 439.99 Hz가 됩니다. 한 주기가 정수 칸으로 나뉘지 않으면 여러 주기를 한 표에 담습니다. 48 kHz에서 5 kHz는 다섯 주기를 48칸에 담으면 이어지므로, `mktable.py`의 `i / a.n`을 `5 * i / a.n`으로 바꾸고 `--n 48`로 만듭니다.

```c title="dac_sine.c"
#include <stdbool.h>
#include "stm32f4xx.h"
#include "sine_table.h"

#define TIM6CLK_HZ 84000000u            /* PCLK1 42 MHz x 2, see 4-04 */
#define HCLK_HZ    168000000u
#define FS_HZ      48000u               /* 48000 / 64 samples = 750 Hz */
#define S5_FLAGS   (DMA_HIFCR_CTCIF5 | DMA_HIFCR_CHTIF5 | DMA_HIFCR_CTEIF5 | \
                    DMA_HIFCR_CDMEIF5 | DMA_HIFCR_CFEIF5)

/* Bring PA4, DAC1, TIM6 and DMA1 stream 5 to a known, silent state. */
static void dac_quiet(void)
{
    RCC->AHB1ENR |= RCC_AHB1ENR_GPIOAEN | RCC_AHB1ENR_DMA1EN;
    RCC->APB1ENR |= RCC_APB1ENR_DACEN | RCC_APB1ENR_TIM6EN;
    (void)RCC->APB1ENR;                 /* let the enables take effect */

    TIM6->CR1 = 0;                      /* no more triggers */
    DAC->CR = 0;                        /* channel and its DMA request off */
    DAC->SR = DAC_SR_DMAUDR1;           /* write 1 to clear */
    DMA1_Stream5->CR = 0;
    while (DMA1_Stream5->CR & DMA_SxCR_EN) { }
    DMA1->HIFCR = S5_FLAGS;

    RCC->APB1ENR &= ~RCC_APB1ENR_DACEN; /* ES0182 2.5.1: restart sequence */
    (void)RCC->APB1ENR;
    RCC->APB1ENR |= RCC_APB1ENR_DACEN;
    (void)RCC->APB1ENR;

    GPIOA->MODER |= GPIO_MODER_MODER4;  /* PA4 analog, before EN1 */
}

static void dac_wakeup(void)            /* tWAKEUP: 10 us maximum */
{
    for (volatile uint32_t i = 0; i < 10u * (HCLK_HZ / 1000000u); i++) { }
}

/* Hold one code, for the multimeter. */
void dac_hold(uint16_t code)
{
    dac_quiet();
    DAC->DHR12R1 = code & 0xFFFu;       /* no trigger: goes straight to DOR1 */
    DAC->CR = DAC_CR_EN1;
    dac_wakeup();
}

/* Play sine_table forever without the CPU. */
void dac_sine_start(void)
{
    dac_quiet();

    DMA1_Stream5->PAR  = (uint32_t)&DAC->DHR12R1;
    DMA1_Stream5->M0AR = (uint32_t)sine_table;
    DMA1_Stream5->NDTR = SINE_N;
    DMA1_Stream5->FCR  = 0;             /* direct mode */
    const uint32_t cfg = (7u << DMA_SxCR_CHSEL_Pos)          /* channel 7: DAC1 */
                       | DMA_SxCR_MSIZE_0 | DMA_SxCR_PSIZE_0 /* 16-bit both sides */
                       | DMA_SxCR_MINC | DMA_SxCR_CIRC
                       | DMA_SxCR_DIR_0;                     /* memory to peripheral */
    DMA1_Stream5->CR   = cfg;
    DMA1_Stream5->CR   = cfg | DMA_SxCR_EN;

    TIM6->CR2 = 0;                      /* the UG below raises TRGO; TEN1 is still 0 */
    TIM6->PSC = 0;
    TIM6->ARR = TIM6CLK_HZ / FS_HZ - 1u;                     /* 1749 */
    TIM6->EGR = TIM_EGR_UG;             /* load PSC and ARR, clear CNT */
    TIM6->SR  = 0;
    TIM6->CR2 = TIM_CR2_MMS_1;          /* update event -> TRGO */

    DAC->DHR12R1 = sine_table[SINE_N - 1u];  /* the first trigger plays this one */
    DAC->CR = DAC_CR_EN1 | DAC_CR_TEN1 | DAC_CR_DMAEN1;      /* TSEL1 000: TIM6 */
    dac_wakeup();
    TIM6->CR1 = TIM_CR1_CEN;
}

/* false: the pin repeats an old value. Call dac_sine_start() again. */
bool dac_sine_ok(void)
{
    return !(DAC->SR & DAC_SR_DMAUDR1) && (DMA1_Stream5->CR & DMA_SxCR_EN);
}
```

순서에 이유가 있는 곳은 다음과 같습니다.

- **지우고 시작합니다.** `dac_quiet()`가 트리거, DAC, DMA를 차례로 멈춥니다. 중간에 DAC의 클록을 껐다 켜는 것은 칩의 오류 목록(ES0182 2.5.1절)이 권하는 재시작 순서입니다. DAC를 멈추거나 클록을 꺼도 이미 낸 DMA 요청은 남을 수 있습니다.
- **PA4를 먼저 아날로그로 바꿉니다.** DAC를 켜면 핀이 자동으로 연결되지만, 참조 매뉴얼은 불필요한 전류를 막으려면 그 전에 아날로그로 두라고 적습니다.
- **TIM6의 설정은 `TEN1`을 켜기 전에 끝냅니다.** `UG`로 레지스터를 새로 읽게 하면 TRGO도 한 번 나갑니다. 이때 DAC가 트리거를 받지 않는 상태라 표가 한 칸 밀리지 않습니다.
- **DHR에 표의 마지막 값을 넣어 둡니다.** 트리거가 오면 기다리던 값이 먼저 나가고, 그 뒤에 DMA가 다음 값을 가져옵니다. 그래서 첫 트리거에는 여기 넣은 값이 나갑니다. 마지막 값을 넣으면 그다음이 0번이라 한 바퀴가 매끄럽게 이어집니다.
- **10 µs를 기다린 뒤 타이머를 켭니다.** DAC가 켜지는 데 최대 10 µs가 걸립니다.

RCC 레지스터를 읽고 고쳐 쓰므로 다른 코드가 같은 레지스터를 만지지 않는 초기화 구간에서 부릅니다. TIM6과 DMA1 스트림 5, DAC의 두 채널은 이 코드가 혼자 쓴다고 가정합니다. `dac_quiet()`가 `DAC->CR` 전체를 지우므로 PA5로 내던 채널 2도 함께 꺼집니다. [스트림을 고르는 법](/blog/embedded/modern-recipes/part4-10-dma-basics#스트림과-채널)과 [원형으로 도는 DMA의 동작](/blog/embedded/modern-recipes/part4-10-dma-basics#버퍼-절반의-주인)은 4-10에 있습니다.

### 멈춘 것을 알아차리기

DMA가 다음 트리거까지 값을 채우지 못하면 **언더런**(underrun)이 납니다. `DAC_SR`의 `DMAUDR1`이 서고 DMA 요청이 끊기며, 핀은 이전 값을 계속 냅니다. 750 Hz가 나오다가 어느 순간 직류로 바뀌는 고장입니다. `dac_sine_ok()`를 주기적으로 불러 `false`이면 기록을 남기고 `dac_sine_start()`를 다시 부릅니다. 그냥 다시 시작만 하면 원인이 숨으므로 횟수를 셉니다. 자주 난다면 f_s를 낮추거나 같은 DMA를 쓰는 다른 전송을 줄입니다.

ES0182 2.5.2절은 소프트웨어 트리거와 하드웨어 트리거를 함께 쓰면 언더런이 나도 `DMAUDR1`이 서지 않을 수 있다고 적습니다. TIM6 하나만 쓰는 이 코드에는 해당하지 않지만, `SWTRIG`를 섞을 계획이라면 이 플래그만 믿지 않습니다.

### 보드 없이 확인할 수 있는 것

DAC의 전압은 보드에서만 볼 수 있지만, 레지스터를 옳은 순서로 썼는지는 PC에서 볼 수 있습니다. QEMU의 `netduinoplus2`는 F407과 같은 계열인 F405 보드를 흉내 냅니다. DAC와 TIM6, DMA1은 구현하지 않고 쓰기를 기록만 합니다. 이 기록을 참조 매뉴얼의 규칙대로 재생하는 것이 `dactrace.py`입니다. 파일은 [글 뒤](#레지스터-기록을-재생하는-파일)에 있습니다.

```bash
sh trace.sh
```

```text
rate 48000 Hz, 64 samples, sine 750.0 Hz
while waiting: 1884  first triggers: 1884 2048 2212 2375 2534
order: ok
problems: none
```

기다리는 동안 1884가 나가고, 첫 트리거에 한 번 더 나간 뒤 0번 값 2048부터 표가 순서대로 이어집니다. 갱신 주파수는 정확히 48 kHz입니다. 이 확인은 레지스터의 값과 순서까지이고, DMA가 제때 도착하는지와 실제 전압은 보드에서 봅니다.

## 보드에서 확인하기

이 글의 코드는 보드에서 돌리지 않았으므로, 아래의 숫자는 데이터시트와 계산에서 나온 예상값입니다. 움직이는 파형부터 보지 말고, 멈춘 전압부터 맞춥니다.

### 1. 멀티미터로 멈춘 전압

보드의 회로도에서 PA4가 다른 부품에 이어져 있지 않은지 먼저 봅니다. 그다음 PA4에 아무것도 연결하지 않고 `dac_hold()`에 코드를 하나씩 넣습니다. 시작하기 전에 V_REF+(없으면 V_DDA)의 전압을 재서, 앞의 `board` 출력 마지막 칸의 비율을 곱해 예상값을 구합니다.

| 부른 것 | V_REF+가 3.3 V일 때 | 다르면 |
|---|---|---|
| `dac_hold(2048)` | 1.650 V ± 10.0 mV | 0 V면 `EN1`과 `DACEN`, PA4의 `MODER` 확인 |
| `dac_hold(1024)` | 0.825 V ± 20.6 mV | 2048과의 차이가 0.825 V에서 11 mV 넘게 벗어나면 V_REF+를 다시 측정 |
| `dac_hold(3072)` | 2.475 V ± 20.6 mV | 여기만 낮으면 부하나 V_DDA 확인 |
| `dac_hold(4095)` | 3.1 V 이상은 보장 없음 | 3.3 V가 안 나와도 정상 |

그다음 보드의 전원을 끄고 필터와 다음 회로를 연결한 뒤, 다시 켜서 `dac_hold(2048)`을 잽니다. 연결했을 때 떨어지면 [부하](#다음-단이-필터를-끌어내린다)가 원인입니다.

`dac_hold()`는 부를 때마다 DAC를 껐다 켜므로 측정용입니다. 밸브처럼 제어 전압을 바꿀 때는 한 번 켠 뒤 `DAC->DHR12R1`만 새로 씁니다.

### 2. 오실로스코프로 움직이는 파형

`dac_sine_start()`를 부르고 PA4와 필터 뒤를 두 채널로 봅니다. 프로브는 [10X로 두고](/blog/embedded/modern-recipes/part1-01-digital-signal-basics#스코프가-느리면-문제가-안-보인다), 트리거는 1.65 V의 상승 엣지로 맞춥니다. 버퍼의 커패시터 한계 50 pF에는 프로브와 케이블도 들어갑니다.

| 볼 곳 | 예상 | 맞추는 화면 |
|---|---|---|
| PA4의 주기 | 1.333 ms (750 Hz) | 한 칸 200 µs |
| PA4의 꼭대기와 바닥 | 3.0 V와 0.3 V, 납작하지 않음 | 한 칸 0.5 V |
| PA4의 계단 | 20.8 µs마다 한 칸, 가운데에서 약 0.13 V | 한 칸 20 µs |
| 필터 뒤의 크기 | 위아래 폭 2.61 V, 계단이 거의 안 보임 | 한 칸 0.5 V |

파형을 주파수별 크기로 나눠 보여 주는 FFT(Fast Fourier Transform) 기능이 스코프에 있으면 750 Hz와 48 kHz 근처의 차이를 봅니다. 계산으로는 PA4에서 36 dB, 필터 뒤에서 60 dB입니다. 스코프의 잡음이 더 크면 60 dB는 보이지 않을 수 있습니다.

### 3. 증상으로 원인 찾기

디버거로 멈춘 뒤 레지스터를 읽습니다.

| 증상 | 먼저 볼 것 |
|---|---|
| 1.52 V에 멈춰 있음 | 표의 첫 값도 못 나간 상태입니다. `TIM6->CR1`의 `CEN`, `TIM6->CR2`의 `MMS`, `DAC->CR`의 `TEN1`·`TSEL1`·`DMAEN1`. 다 맞으면 아래 전송 오류를 확인 |
| 나오다가 직류로 멈춤 | `DAC->SR`의 `DMAUDR1`, `DMA1_Stream5->CR`의 `EN` |
| 1.52 V에 멈추고 `EN`이 0 | `DMA1->HISR`의 `TEIF5`. RAM에 만든 표라면 DMA가 닿지 못하는 [CCM에 있는지](/blog/embedded/modern-recipes/part4-10-dma-basics#데이터와-신호가-가는-길) |
| 750 Hz가 아님 | TIM6의 클록. 약 143 Hz면 4-04의 설정이 빠져 리셋 상태의 16 MHz로 도는 중. 절반이면 APB1 분주가 1이라 타이머 클록이 두 배가 되지 않는지 |
| 위아래가 납작함 | 표의 진폭과 V_DDA |
| 무언가를 연결하면 작아짐 | 다음 단의 입력 저항, `BOFF1`이 1인지 |
| 필터 뒤에도 계단이 보임 | R과 C의 값, C의 GND 연결 |

1.52 V는 DHR에 미리 넣은 1884의 전압입니다. 시작 값을 알고 있으면 멈춘 전압만 재도 어디까지 진행했는지 알 수 있습니다.

## 다른 DAC를 골라야 할 때

750 Hz는 내장 DAC와 RC 하나로 끝났습니다. 음악처럼 20 kHz까지 내야 한다면 같은 방법을 쓸 수 있을까요.

```bash
python3 dacpath.py filter 20000
```

```text
image at 28000 Hz is -2.9 dB, filter must add 57.1 dB
1 RC stage(s): cannot reach it, -5.8 dB at best
2 RC stage(s): cannot reach it, -8.8 dB at best
Butterworth, 1 dB loss at 20000 Hz: order 22
```

가장 가까운 이미지 성분이 28 kHz입니다. RC로는 두 단을 써도 −8.8 dB가 끝입니다. 20 kHz는 남기고 28 kHz는 1000분의 1로 줄이려면 22차 필터가 필요합니다. 저항과 커패시터로 만들 수 있는 것이 아닙니다.

### Σ-Δ는 빠르기로 해상도를 만든다

오디오용 DAC는 앞에서 쓴 방법을 끝까지 밀어붙입니다. 디지털 필터가 샘플 사이를 채워 갱신 주파수를 몇 배로 올리면 이미지 성분이 멀리 밀려납니다. 384 kHz라면 같은 계산(`filter 20000 384000`)에서 2차로 충분합니다. 여기서 더 빠르게 돌리면 출력의 단계 수도 줄일 수 있는데, 이것이 **Σ-Δ**(sigma-delta) 방식입니다. 원래 샘플링 주파수의 몇 배로 돌리는지를 OSR(OverSampling Ratio)이라고 합니다.

![Σ-Δ DAC의 신호 흐름. 입력 코드가 보간 필터에서 OSR배로 촘촘해지고, Σ-Δ 변조기에서 0과 1의 열이 된 뒤 아날로그 저역 통과 필터를 지나 연속 전압이 된다](/images/blog/modern-recipes/diagrams/part1-08-sigma-delta-chain.svg)

0과 1만으로 중간값을 내는 원리는 단순합니다. 이번에 틀린 만큼을 적어 두었다가 다음에 갚습니다.

```python
integ += x - y                      # integrate the error
y = 1.0 if integ >= 0 else -1.0
```

가장 간단한 1차 변조기를 돌린 결과입니다. 뒤쪽은 진폭 0.3~0.7에서 위상도 바꾼 사인파 20개를 넣고, 필요한 대역 안에 남은 잡음을 잰 것입니다. 가운데 값과 최소, 최대를 적었습니다.

```bash
python3 dacpath.py sd
```

```text
input +0.0: 1010101010101010  mean of 4096 = +0.0000
input +0.3: 1011011011010110  mean of 4096 = +0.2998
input -0.7: 0001000001000000  mean of 4096 = -0.7002
OSR  16: noise left in band  0.978 % of full scale (0.743..1.357)
OSR  32: noise left in band  0.356 % of full scale (0.230..0.500)
OSR  64: noise left in band  0.122 % of full scale (0.067..0.194)
OSR 128: noise left in band  0.043 % of full scale (0.023..0.080)
OSR 256: noise left in band  0.016 % of full scale (0.009..0.025)
```

+0.3을 넣으면 1이 0보다 자주 나오고, 4096개를 평균하면 +0.2998입니다. 값이 펄스의 **밀도**에 담겨 있습니다. 이 1차 변조기에서는 두 배 빠르게 돌릴 때마다 대역 안의 잡음은 3분의 1 가까이로 줄어듭니다. 느린 쪽의 오차를 필터로 지울 수 있는 빠른 쪽으로 밀어내기 때문입니다. 출력 단계가 둘뿐이면 R-2R처럼 비트 사이의 비율이 틀릴 일도 없습니다. 제품은 이보다 높은 차수의 변조기나 여러 단계의 출력을 섞어 씁니다. 예를 들어 TI의 PCM5102A는 8배 보간 필터와 Σ-Δ 변조기, 그리고 여러 조각으로 나뉜 전류 출력을 함께 씁니다.

### 고르는 기준

세 부품의 데이터시트에서 선택에 쓰이는 값만 모았습니다.

| | F407 내장 DAC | DAC8552 (외장, 16비트 2채널) | PCM5102A (오디오) |
|---|---|---|---|
| 출력 | 0.2 V ~ V_DDA − 0.2 V | 0 V ~ V_REF | 2.1 V RMS, 0 V 중심 |
| 절대 오차 | 오프셋 10 mV, 이득 0.5 % | 0 V 근처 12 mV, 이득 0.2 % | 이득 6 % |
| 단조성 | 12비트 (DNL 최대 ±2 LSB, 단조성은 문구로) | 16비트 (DNL 최대 ±1 LSB) | 항목 없음 |
| 정착 시간 | 최대 6 µs | 최대 10 µs | 항목 없음 |
| 글리치 | 항목 없음 | 0.15 nV·s | 항목 없음 |
| 이미지 성분 | 바깥 필터로 | 바깥 필터로 | 안에서 −60 dB (기본 필터, 0.55 f_s 위) |
| 부하 | 5 kΩ 이상 | 2 kΩ 조건에서 규정 | 1 kΩ 이상 |

오차는 모두 최대값, 글리치는 전형값입니다. 정착 시간은 두 부품의 기준이 달라(±4 LSB(10비트)와 ±0.003 %) 숫자만으로 비교하지 않습니다.

부품 없이 타이머와 RC 필터로 전압을 만드는 PWM(Pulse Width Modulation)도 있습니다. 다만 지워야 할 것이 훨씬 큽니다. 12비트 PWM은 168 MHz 타이머에서 약 41 kHz가 한계이고([1-09](/blog/embedded/modern-recipes/part1-09-pwm-signal#주파수와-duty-해상도)), `python3 dacpath.py pwm`으로 계산하면 듀티 50 %에서 그 주파수의 성분은 진폭이 2.10 V입니다. 앞의 사인파를 기준으로 −60 dB까지 내리려면 63.8 dB를 줄여야 해서, DAC의 24 dB와 차이가 큽니다. 천천히 변하는 전압에는 f_c를 한참 낮추면 되므로 충분히 쓸 만합니다.

이렇게 고릅니다.

1. **천천히 변하는 전압이고 DAC 핀이 없거나 모자라면** PWM과 RC 필터를 씁니다.
2. **수 kHz까지의 파형이나 제어 전압이고 20 mV 남짓의 오차를 받아들이거나 보정할 수 있으면** 내장 DAC를 씁니다. 이 글의 사인파가 여기에 듭니다.
3. **0 V부터 기준 전압까지 다 써야 하거나, 16비트의 단조성이나 글리치 값이 필요하면** 외장 DAC를 씁니다. 0 V 근처의 절대 오차는 데이터시트에서 따로 확인합니다.
4. **20 kHz까지의 소리라면** Σ-Δ 방식의 오디오 DAC나 코덱을 씁니다. 데이터는 I2S로 보냅니다. 전압값은 6 %까지 틀릴 수 있으니 제어 전압에는 쓰지 않습니다. 스피커에는 이 경우에도 앰프가 필요합니다.

## 자주 보는 함정

> ⚠️ 샘플의 속도와 갱신 주파수가 다름

44.1 kHz로 녹음한 샘플을 48 kHz로 내보내면 1.088배 빨라져 440 Hz가 479 Hz로 들립니다. TIM6을 44.1 kHz에 맞추려면 84 MHz / 44.1 kHz = 1904.76이 정수가 아니므로 `ARR`을 1904로 둡니다. 실제로는 44,094.5 Hz이고 0.013 % 느립니다. 알림음에는 충분합니다. 다른 장치의 클록에 정확히 맞춰야 한다면 샘플을 새 주파수로 다시 계산합니다.

> ⚠️ 필터의 커패시터를 핀에 바로 달기

저항을 빼고 PA4에 10 nF만 달면 버퍼의 한계인 50 pF의 200배입니다. 데이터시트의 정착 시간은 이 조건에서 보장되지 않습니다. 커패시터는 항상 저항 뒤에 둡니다.

> ⚠️ 돌아가는 중에 표를 고치기

진폭을 바꾸려고 표를 RAM에 두고 덮어쓰면, DMA가 읽는 중인 곳에서 새 값과 옛 값이 섞여 파형이 튑니다. 표를 두 벌 두고 DMA가 읽지 않는 쪽을 고칩니다. 버퍼 절반의 주인을 정하는 규칙은 [4-10](/blog/embedded/modern-recipes/part4-10-dma-basics#버퍼-절반의-주인)에 있습니다.

## 전체 코드와 모델의 범위

`dacpath.py`는 표준 라이브러리만 씁니다. 자기 보드의 필터는 `python3 dacpath.py filter 신호주파수 갱신주파수`로 정합니다. 이 명령은 파일을 고치지 않아도 됩니다. 나머지 명령은 이 글의 조건(3.3 V, 48 kHz, 750 Hz, 5.6 kΩ·10 nF)에 맞춰 두었습니다. 다른 조건으로 돌리려면 맨 위의 값뿐 아니라 `table()`의 가운데 전압, `ONE`과 `TWO`의 부품값, `image()`와 `parts()`의 주파수, `nextstage()`와 `check()`의 5600과 10e-9도 함께 바꿉니다.

<details>
<summary>dacpath.py 전체 보기</summary>

```python title="dacpath.py"
#!/usr/bin/env python3
"""From a table of codes to the voltage after the filter. Units: V, Hz, ohm, F."""
import cmath
import math
import random
import sys

VREF = VDDA = 3.3
LSB = VREF / 4096
LOW, HIGH = 0.2, VDDA - 0.2         # DS8626 Table 74, output buffer on
FS, N = 48000, 64                   # update rate, samples per period
F0 = FS / N


def db(x):
    return 20 * math.log10(x)


def table(amp, mid=1.65):
    top = 4095
    return [min(top, max(0, round((mid + amp * math.sin(2 * math.pi * i / N)) / LSB)))
            for i in range(N)]


def pin(codes):
    """Voltage of each step, cut at the guaranteed ends of the buffer."""
    return [min(HIGH, max(LOW, c * LSB)) for c in codes]


def harmonic(v, k):
    """Amplitude of the k-th harmonic of one period of samples."""
    s = sum(x * cmath.exp(-2j * math.pi * k * i / len(v)) for i, x in enumerate(v))
    return 2 * abs(s) / len(v)


def hold(f):
    """Gain of a staircase that keeps each value for 1/FS."""
    x = math.pi * f / FS
    return abs(math.sin(x) / x) if f else 1.0


def spectrum(v, top=20):
    """(frequency, amplitude) of the staircase, up to top * FS."""
    return [(k * F0, harmonic(v, k) * hold(k * F0)) for k in range(1, top * N)]


def rc(f, r, c):
    return 1 / math.sqrt(1 + (2 * math.pi * f * r * c) ** 2)


def rc2(f, r1, c1, r2, c2):
    """Two RC stages in a row, including the load of the second on the first."""
    w = 2 * math.pi * f
    return 1 / abs(1 - w * w * r1 * c1 * r2 * c2
                   + 1j * w * (r1 * c1 + r2 * c2 + r1 * c2))


ONE = lambda f: rc(f, 5600, 10e-9)
TWO = lambda f: rc2(f, 5600, 3.3e-9, 56000, 330e-12)


def rest(spec, gain=lambda f: 1.0):
    """Everything that is not the 750 Hz sine, relative to it."""
    first = spec[0][1] * gain(spec[0][0])
    return math.sqrt(sum((a * gain(f)) ** 2 for f, a in spec[1:])) / first


def summary():
    full, fit = pin(table(1.65)), pin(table(1.35))
    for label, v, gain in (("full-scale table, no filter ", full, lambda f: 1.0),
                           ("full-scale table, 1st order ", full, ONE),
                           ("1.35 V table,     no filter ", fit, lambda f: 1.0),
                           ("1.35 V table,     1st order ", fit, ONE),
                           ("1.35 V table,     2nd order ", fit, TWO)):
        s = spectrum(v)
        print(f"{label} sine {s[0][1] * gain(F0):5.3f} V  "
              f"everything else {100 * rest(s, gain):6.3f} %")


def clip():
    for amp in (1.65, 1.55, 1.45, 1.35):
        codes = table(amp)
        v = pin(codes)
        cut = sum(1 for c in codes if not LOW <= c * LSB <= HIGH)
        thd = math.sqrt(sum(harmonic(v, k) ** 2 for k in range(2, N // 2))) / harmonic(v, 1)
        print(f"asked {amp:4.2f} V  codes {min(codes):4d}..{max(codes):4d}  "
              f"pin {min(v):4.2f}..{max(v):4.2f} V  cut {cut:2d}/64 steps  "
              f"THD {100 * thd:4.2f} %  (2250 Hz {100 * harmonic(v, 3) / harmonic(v, 1):4.2f} %)")


def load():
    """Buffer off: 15 kohm (maximum R_O) in series with the load, 1.65 V asked."""
    for r in (1.5e6, 100e3, 10e3, 8):
        print(f"load {r:9.0f} ohm: {1.65 * r / (r + 15e3):6.4f} V")
    print(f"8 ohm at 3.1 V would take {3.1 / 8 * 1000:.0f} mA")


def image():
    s = dict((round(f), a) for f, a in spectrum(pin(table(1.35))))
    print("      Hz     staircase       1st order       2nd order")
    for f in (750, 47250, 48750, 95250, 96750):
        row = [s[f] * g(f) for g in (lambda f: 1.0, ONE, TWO)]
        base = [s[750] * g(750) for g in (lambda f: 1.0, ONE, TWO)]
        print(f"{f:8d}" + "".join(f"  {1000 * a:7.2f} mV {db(a / b):5.1f}"
                                  for a, b in zip(row, base)))


def filt(f0="750", fs="48000", target="60"):
    """Corner frequency that brings the first image to -target dB of the signal."""
    f0, fs, target = float(f0), float(fs), float(target)
    img = fs - f0
    need = target + db(f0 / img)
    print(f"image at {img:.0f} Hz is {db(f0 / img):.1f} dB, filter must add {need:.1f} dB")
    r = img / f0
    for order in (1, 2):
        t = 10 ** (need / 10 / order)       # image over signal, after the filter
        if t >= r * r:                      # both are cut: this is as good as it gets
            best = db(f0 / img) - order * db(r)
            print(f"{order} RC stage(s): cannot reach it, {best:.1f} dB at best")
            continue
        fc = math.sqrt((img ** 2 - t * f0 ** 2) / (t - 1))
        loss = order * 10 * math.log10(1 + (f0 / fc) ** 2)
        print(f"{order} RC stage(s): fc {fc:6.0f} Hz each, RC {1e6 / (2 * math.pi * fc):6.2f} us, "
              f"signal loses {loss:5.2f} dB")
    n = 1
    e = 10 ** 0.1 - 1                       # 1 dB at f0
    while 10 * math.log10((1 + e * r ** (2 * n)) / (1 + e)) < need:
        n += 1
    print(f"Butterworth, 1 dB loss at {f0:.0f} Hz: order {n}")


def parts():
    print("R      C       fc       750 Hz    47250 Hz image")
    for r, c in ((5600, 10e-9), (10000, 4.7e-9), (10000, 5.6e-9), (56000, 1e-9)):
        rel = db(F0 / 47250) + db(rc(47250, r, c)) - db(rc(750, r, c))
        print(f"{r:5d}  {c * 1e9:4.1f} nF  {1 / (2 * math.pi * r * c):5.0f} Hz  "
              f"{db(rc(750, r, c)):5.2f} dB  {rel:6.1f} dB")


def nextstage():
    for rin in (1e6, 100e3, 10e3):
        k = rin / (rin + 5600)
        print(f"input {rin:8.0f} ohm: DC 1.650 -> {1.65 * k:5.3f} V, gain {db(k):5.2f} dB, "
              f"corner {1 / (2 * math.pi * 5600 * k * 10e-9):5.0f} Hz, "
              f"pin sees {5600 + rin:.0f} ohm at DC")


def droop():
    for f in (750, 1000, 10000, 20000, 24000):
        print(f"{f:6d} Hz: {db(hold(f)):6.3f} dB")


def ladder(code, r, r2, end):
    """Output of a 12-bit R-2R ladder, VREF = 1. r2[0] is the LSB leg."""
    v, rth = 0.0, end
    for i in range(12):
        bit = (code >> i) & 1
        g = 1 / rth + 1 / r2[i]
        v, rth = (v / rth + bit / r2[i]) / g, 1 / g
        if i < 11:
            rth += r[i]
    return v


def dnl_steps(r, r2, end):
    """DNL (LSB) of the 12 kinds of step: bit j on, all lower bits off."""
    w = [ladder(1 << j, r, r2, end) for j in range(12)]
    return [(w[j] - sum(w[:j])) * 4096 - 1 for j in range(12)]


def resistors(sigma, rng):
    g = lambda nominal: nominal * (1 + rng.gauss(0, sigma))
    return [g(1) for _ in range(11)], [g(2) for _ in range(12)], g(2)


def dnl(trials="20000"):
    trials = int(trials)
    rng = random.Random(1)
    net = resistors(0.001, rng)             # the 12 steps against all 4095
    v = [ladder(c, *net) for c in range(4096)]
    every = [(b - a) * 4096 - 1 for a, b in zip(v, v[1:])]
    short = dnl_steps(*net)
    gap = max(abs(d - short[((c + 1) & -(c + 1)).bit_length() - 1])
              for c, d in enumerate(every))
    print(f"12 kinds of step reproduce all 4095 steps within {gap:.0e} LSB")
    print(f"{trials} ladders per row, max |DNL| in LSB")
    print("sigma    median     95 %   |DNL|>2   not monotonic   worst step is 0x7FF->0x800")
    for sigma in (0.0001, 0.0002, 0.0005, 0.001, 0.01):
        worst, bad, mid = [], 0, 0
        for _ in range(trials):
            d = dnl_steps(*resistors(sigma, rng))
            m = max(d, key=abs)
            worst.append(abs(m))
            bad += min(d) < -1
            mid += m == d[11]
        over = sum(w > 2 for w in worst)
        worst.sort()
        print(f"{100 * sigma:4.2f} %  {worst[trials // 2]:7.2f}  {worst[trials * 95 // 100]:7.2f}"
              f"  {100 * over / trials:6.1f} %  {100 * bad / trials:11.1f} %"
              f"  {100 * mid / trials:20.1f} %")


def board():
    """What a multimeter should read, and how far the datasheet lets it be off."""
    for code in (0, 249, 1024, 2048, 3072, 3847, 4095):
        v = code * LSB
        if not LOW <= v <= HIGH:
            print(f"code {code:4d}: {v:5.3f} V asked, outside the guaranteed range")
            continue
        # DS8626 defines the offset at code 0x800: gain and INL count from there
        off = 0.010 + 0.005 * abs(v - VREF / 2) + (8 * LSB if code != 2048 else 0)
        print(f"code {code:4d}: {v:5.3f} V +/- {1000 * off:4.1f} mV  ({v / VREF:5.3f} x VREF+)")


def modulate(xs):
    """First-order sigma-delta: one +1 or -1 per clock."""
    integ, y, out = 0.0, 0.0, []
    for x in xs:
        integ += x - y                      # integrate the error
        y = 1.0 if integ >= 0 else -1.0
        out.append(y)
    return out


def fft(x):
    if len(x) == 1:
        return x
    a, b = fft(x[::2]), fft(x[1::2])
    n = len(x)
    t = [cmath.exp(-2j * math.pi * k / n) * b[k] for k in range(n // 2)]
    return [p + q for p, q in zip(a, t)] + [p - q for p, q in zip(a, t)]


def sd():
    for dc in (0.0, 0.3, -0.7):
        out = modulate([dc] * 4096)
        bits = "".join("1" if y > 0 else "0" for y in out[:16])
        print(f"input {dc:+.1f}: {bits}  mean of 4096 = {sum(out) / 4096:+.4f}")
    n = 1 << 14
    rng = random.Random(1)
    sums = {osr: [] for osr in (16, 32, 64, 128, 256)}
    window = [0.5 - 0.5 * math.cos(2 * math.pi * i / n) for i in range(n)]
    for _ in range(20):                     # sine amplitude and phase vary
        amp, ph = rng.uniform(0.3, 0.7), rng.uniform(0, 2 * math.pi)
        x = [amp * math.sin(2 * math.pi * 11 * i / n + ph) for i in range(n)]
        y = modulate(x)
        e = fft([complex((b - a) * w) for a, b, w in zip(x, y, window)])
        for osr in sums:
            p = sum(abs(e[k]) ** 2 for k in range(1, n // 2 // osr + 1))
            sums[osr].append(math.sqrt(2 * p / (0.375 * n * n)))
    for osr, r in sums.items():
        r.sort()
        print(f"OSR {osr:3d}: noise left in band {100 * r[10]:6.3f} % of full scale "
              f"({100 * r[0]:.3f}..{100 * r[-1]:.3f})")


def pwm():
    """12-bit PWM from a 168 MHz timer against the DAC, first unwanted tone."""
    f = 168e6 / 4096
    ripple = 2 * VREF / math.pi             # 50 % duty
    need = db(ripple / 1.35) + 60
    print(f"PWM {f:.0f} Hz: first tone {ripple:.2f} V, needs {need:.1f} dB")
    print(f"DAC 47250 Hz: first tone {1.35 * 750 / 47250:.3f} V, "
          f"needs {60 + db(750 / 47250):.1f} dB")


def check():
    """Solve the RC filter step by step and compare with the formulas."""
    v = pin(table(1.35))
    m = 256                                 # points per step
    tau = 5600 * 10e-9
    k = 1 - math.exp(-1 / FS / m / tau)     # exact for a constant input
    y, out = 1.65, []
    for turn in range(3):
        out = []
        for x in v:
            for _ in range(m):
                y += k * (x - y)
                out.append(y)
    for h in (1, 63, 65):
        s = sum(p * cmath.exp(-2j * math.pi * h * i / len(out)) for i, p in enumerate(out))
        a = 2 * abs(s) / len(out)
        b = harmonic(v, h) * hold(h * F0) * ONE(h * F0)
        print(f"{h * F0:6.0f} Hz: stepped {1000 * a:8.3f} mV, formula {1000 * b:8.3f} mV")


if __name__ == "__main__":
    {"filter": filt, "next": nextstage}.get(sys.argv[1], globals().get(sys.argv[1]))(*sys.argv[2:])
```

</details>

필터 계산은 다른 방법으로도 확인했습니다. 계단 하나를 256조각으로 나눠 RC 회로를 순서대로 풀고, 그 파형에서 성분을 뽑아 공식과 비교합니다.

```bash
python3 dacpath.py check
```

```text
   750 Hz: stepped 1304.730 mV, formula 1304.730 mV
 47250 Hz: stepped    1.286 mV, formula    1.286 mV
 48750 Hz: stepped    1.208 mV, formula    1.208 mV
```

모델이 다루지 않는 것은 다음과 같습니다. 그래서 0.14 % 같은 숫자는 보드의 예측값이 아니라 **무엇부터 고칠지 정하는 비교값**입니다.

| 항목 | 이 글의 계산 | 실제 보드에서는 |
|---|---|---|
| 출력 범위의 끝 | 0.2 V와 3.1 V에서 정확히 잘림 | 보장 범위 밖의 모양은 칩마다 다름 |
| 사인파의 왜곡 | 잘림과 12비트 반올림만 | INL과 버퍼의 왜곡이 더해짐. 데이터시트의 THD 칸은 비어 있음 |
| 정착과 글리치 | 파형 계산에 넣지 않음 | 계단의 앞부분이 둥글거나 튐 |
| 기준 전압 | 변하지 않음 | 전원의 잡음이 출력에 실림 |
| 저항망 | 오차가 서로 무관한 정규분포 | 한 칩 안의 저항은 함께 틀리는 성분이 있고, F407의 회로는 두 문서에 없음 |

### 레지스터 기록을 재생하는 파일

앞의 `mktable.py`, `dac_sine.c`와 아래 네 파일을 한 폴더에 두고 `sh trace.sh`를 실행합니다. Arm GNU Toolchain 14.2와 QEMU 11.2에서 돌렸습니다. `trace.sh`가 부르는 헤더는 먼저 받습니다.

```bash
git clone -q --depth 1 -b v2.6.10 https://github.com/STMicroelectronics/cmsis_device_f4.git
git clone -q --depth 1 -b 5.9.0 --filter=blob:none --sparse https://github.com/ARM-software/CMSIS_5.git
git -C CMSIS_5 sparse-checkout set CMSIS/Core/Include
python3 mktable.py > sine_table.h
sh trace.sh
```

<details>
<summary>trace.sh, trace_main.c, trace.ld, dactrace.py 보기</summary>

```bash title="trace.sh"
set -e
arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -O2 -ffreestanding -nostdlib -Wall -Wextra \
  -DSTM32F407xx -I cmsis_device_f4/Include -I CMSIS_5/CMSIS/Core/Include \
  -T trace.ld dac_sine.c trace_main.c -o trace.elf
arm-none-eabi-objcopy -O binary trace.elf trace.bin
qemu-system-arm -M netduinoplus2 -display none -serial none -monitor none \
  -semihosting -d unimp -trace stm32_rcc_write -D regs.log -kernel trace.elf
python3 dactrace.py regs.log trace.bin
```

```c title="trace_main.c"
#include <stdint.h>

void dac_sine_start(void);

void reset(void)
{
    dac_sine_start();
    register uint32_t op __asm("r0") = 0x18;        /* semihosting SYS_EXIT */
    register uint32_t why __asm("r1") = 0x20026;    /* normal end */
    __asm volatile("bkpt 0xAB" : : "r"(op), "r"(why));
    for (;;) { }
}

__attribute__((section(".vectors"), used))
static void (*const vectors[])(void) = { (void (*)(void))0x20020000, reset };
```

```text title="trace.ld"
MEMORY { FLASH (rx) : ORIGIN = 0x08000000, LENGTH = 1024K }
SECTIONS { .text : { KEEP(*(.vectors)) *(.text*) *(.rodata*) } > FLASH }
```

```python title="dactrace.py"
"""Replay the register writes of dac_sine_start() on RM0090's description of
TIM6, DMA1 stream 5 and DAC channel 1.  python3 dactrace.py regs.log trace.bin"""
import re
import struct
import sys

FLASH = 0x08000000
TIM, DAC, DMA = "timer[6]", "DAC", "DMA1"
image = open(sys.argv[2], "rb").read()
reg = {}
dhr = dor = 0
problems = []

for line in open(sys.argv[1]):
    m = re.search(r"(\S+): unimplemented device write .*offset (0x\w+), value (0x\w+)", line)
    if not m:
        continue
    dev, off, val = m[1], int(m[2], 16), int(m[3], 16)
    on = reg.get((DMA, 0x88), 0) & 1
    if dev == DMA and on and off in (0x8C, 0x90, 0x94, 0x9C):
        problems.append("DMA stream configured while enabled")
    if dev == TIM and off == 0x14 and reg.get((DAC, 0x00), 0) & 4:
        problems.append("UG triggers the DAC")
    if dev == TIM and off == 0x00 and val & 1 and not reg.get((DAC, 0x00), 0) & 1:
        problems.append("TIM6 runs before the DAC is on")
    reg[dev, off] = val
    if dev == DAC and off == 0x08:
        dhr = val & 0xFFF
        if not reg.get((DAC, 0x00), 0) & 4:     # TEN1 = 0: no trigger needed
            dor = dhr

cr, s5 = reg[DAC, 0x00], reg[DMA, 0x88]
rate = 84e6 / (reg[TIM, 0x28] + 1) / (reg[TIM, 0x2C] + 1)
if not (cr & 1 and cr & 4 and cr & 0x1000) or (cr >> 3) & 7:
    problems.append("DAC_CR is not EN1 | TEN1 | DMAEN1 with TSEL1 = 000")
if (s5 >> 25) & 7 != 7 or (s5 >> 6) & 3 != 1:
    problems.append("stream 5 is not channel 7, memory to peripheral")
if reg[DMA, 0x90] != 0x40007408:
    problems.append("PAR is not DAC_DHR12R1")
if not reg[TIM, 0x00] & 1 or (reg[TIM, 0x04] >> 4) & 7 != 2:
    problems.append("TIM6 update does not reach the DAC")

n, src = reg[DMA, 0x8C], reg[DMA, 0x94] - FLASH
table = struct.unpack_from(f"<{n}H", image, src)
played = []
for k in range(2 * n + 1):                      # one trigger each
    dor = dhr
    dhr = table[k % n]                          # the DMA answers before the next one
    played.append(dor)

print(f"rate {rate:.0f} Hz, {n} samples, sine {rate / n:.1f} Hz")
print("while waiting:", reg[DAC, 0x08], " first triggers:", *played[:5])
print("order:", "ok" if played == [table[-1]] + list(table) * 2 else "WRONG")
print("problems:", "; ".join(problems) or "none")
```

</details>

보드에 올릴 때는 `dac_sine.c`와 `sine_table.h`만 쓰던 프로젝트에 넣습니다. 나머지는 PC에서 확인할 때만 씁니다.

다른 STM32로 옮기면 트리거 번호, DMA 연결, 버퍼를 켜는 비트가 달라집니다. 예를 들어 G4에서는 TIM6의 `TSEL1`이 `000`이 아니라 `0111`이고, 버퍼는 `BOFF1`이 아니라 `DAC_MCR`의 `MODE1`로 정합니다. 출력 범위와 부하 조건도 그 칩의 데이터시트에서 다시 찾습니다. STM32F4DISCOVERY는 같은 F407이지만 전원이 3 V이고 PA4가 보드의 오디오 코덱에도 연결되어 있습니다. 표는 `--vref 3.0 --vdda 3.0 --mid 1.5 --amp 1.2`로 만들고, 측정하기 전에 회로도를 확인합니다.

## 정리

- 핀에 5 kΩ보다 작은 부하가 직접 달려 있거나 버퍼를 껐다면 부하부터 고칩니다. 이때는 0.2~3.1 V의 보장도 성립하지 않습니다.
- 그다음 표의 진폭을 출력 범위 안으로 줄입니다. 잘려서 생긴 왜곡은 신호와 가까워, 신호를 깎지 않고 RC 필터로 지울 수 없습니다. 계단은 그 뒤에 필터로 줄입니다.
- 필터는 목표 감쇠에서 시작해 차수, f_c, R, C 순서로 정합니다. RC 두 단으로 모자라면 갱신 주파수를 올리는 편이 쉽습니다.
- 비트 수, 정확도, 단조성은 서로 다른 약속입니다. 전압값이 중요하면 오프셋과 이득과 V_REF+를, 제어에 쓰면 단조성 문구를 데이터시트에서 찾습니다.
- 보드에서는 멈춘 전압, 계단, 필터 뒤의 순서로 확인합니다.

다음 편에서는 **PWM 신호 생성**을 다룹니다. DAC 없이 평균 전압을 만드는 방법이고, 이 글에서 미뤄 둔 주파수와 해상도의 관계를 계산합니다.

## 관련 항목

- [1-07: ADC 동작 원리](/blog/embedded/modern-recipes/part1-07-adc-principles) — 이전 편. 반대 방향의 변환과 V_REF+에 다는 커패시터
- [1-09: PWM 신호 생성](/blog/embedded/modern-recipes/part1-09-pwm-signal) — 다음 편. 주파수를 올리면 듀티 단계가 줄어드는 이유
- [4-04: 클록 설정](/blog/embedded/modern-recipes/part4-04-clock-setup) — TIM6의 84 MHz가 나오는 설정
- [4-10: 임베디드 DMA 기초](/blog/embedded/modern-recipes/part4-10-dma-basics) — 원형 모드, 스트림과 채널, 전송 오류를 찾는 순서
- [ESP32-C3 5장: UART·SPI·I2C·I2S](/blog/embedded/riscv/esp32-c3-mastering/chapter05-uart-spi-i2c-i2s) — 외장 오디오 DAC로 샘플을 보내는 I2S 코드

## 1차 자료

- [ST DS8626](https://cdn.sparkfun.com/assets/4/c/b/0/2/stm32f405rg-1851084.pdf) Rev 8(배포처 사본): Table 74의 DAC 특성, 2.2.37절의 단조성 문구, Table 6·7의 핀 종류(PA4와 PA5는 TTa), Table 11·12의 절대 최대 정격, Table 14의 동작 조건, Figure 51의 V_REF+ 주석입니다.
- [ST RM0090](https://www.cse.chalmers.se/edu/resources/mop/documents/STM32F407-ReferenceManual.pdf) Rev 7(대학 사본): 14.3절의 DHR·DOR, 트리거, DMA 요청과 언더런, Table 42의 DMA 채널입니다. 출력 전압의 식은 [Rev 22 본문 사본](https://stm32.dirba.io/rm0090-stm32f405-415-407-417-427-437-429-439/14-digital-to-analog-converter-dac/) 14.3.5절을 따랐습니다.
- [ST ES0182](https://yic-electronics.cz/datasheet/30/STM32F405OEY6TR.pdf) Rev 14(배포처 사본): 2.5.1절의 남은 DMA 요청과 다시 시작하는 순서, 2.5.2절의 언더런 플래그입니다.
- [cmsis_device_f4 v2.6.10](https://github.com/STMicroelectronics/cmsis_device_f4/blob/v2.6.10/Include/stm32f407xx.h)과 [stm32f4xx_hal_driver v1.8.5](https://github.com/STMicroelectronics/stm32f4xx-hal-driver/blob/v1.8.5/Inc/stm32f4xx_hal_dac.h): 레지스터 이름, `DAC_TRIGGER_T6_TRGO`와 `TIM_TRGO_UPDATE`의 값입니다. DMA 채널은 [STM32CubeF4 v1.28.3의 `DAC_SignalsGeneration`](https://github.com/STMicroelectronics/STM32CubeF4/blob/v1.28.3/Projects/STM324xG_EVAL/Examples/DAC/DAC_SignalsGeneration/Inc/main.h)과도 같습니다.
- [TI DAC8552](https://www.ti.com/lit/ds/symlink/dac8552.pdf) SLAS430A: 전기적 특성 표의 정착 시간, 글리치, 단조성, 오차입니다.
- [TI PCM510xA](https://www.ti.com/lit/ds/symlink/pcm5102a.pdf) SLAS859C: 전기적 특성 표의 출력, 부하, 필터 감쇠와 9.2절의 블록 그림입니다.
