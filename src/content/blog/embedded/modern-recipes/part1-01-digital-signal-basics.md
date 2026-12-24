---
title: "디지털 신호 기초 — Voltage Level·Edge·Noise Margin·반사 분석"
slug: "embedded/modern-recipes/part1-01-digital-signal-basics"
date: 2026-04-10T09:01:00
description: "코드는 그대로인데 배선을 30 cm로 늘리고 GPIO 속도를 올리자 SPI가 깨집니다. 상승 시간·배선 길이·직렬 저항을 하나씩 바꾸는 계산으로 클록이 두 번 세어지는 조건을 찾고, 먼저 바꿀 값을 고릅니다."
series: "Modern Embedded Recipes"
seriesOrder: 1
tags: [recipes, signal-integrity, hw-basics]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **핀이 내보내는 것은 0과 1이 아니라 시간이 걸려 변하는 전압입니다.** 그 변화가 배선 길이에 비해 너무 빠르면 전압이 출렁이고, 받는 쪽은 클록 한 번을 두 번으로 셀 수 있습니다. 이때는 통신 속도를 낮춰도 낫지 않습니다.

## 어떤 상황에서 쓰나

STM32F407 보드에 SPI flash W25Q32JV를 달았다고 합시다. SPI(Serial Peripheral Interface)는 클록 선 SCK(Serial Clock)에 맞춰 데이터를 한 비트씩 보내는 통신입니다. flash를 5 cm 배선으로 연결했을 때는 칩의 ID가 잘 읽혔습니다. 케이스에 넣으려고 배선을 30 cm 리본 케이블로 바꾸고, 빠른 통신에는 빠른 핀이 좋겠다 싶어 GPIO(General-Purpose Input/Output)의 속도 설정도 최고로 올렸습니다. 그러자 엉뚱한 값이 읽힙니다. 클록을 21 MHz에서 1 MHz로 낮춰도 똑같습니다.

통신 코드도 회로도 그대로입니다. 이 글의 질문은 **선 위에서 무슨 일이 일어났고, 무엇부터 바꿔야 하나**입니다.

1. 배선과 속도 설정을 하나씩 바꿔, 깨지는 조합을 찾습니다.
2. 전압이 출렁이는 이유를 손으로 계산합니다.
3. 출렁임이 클록 선과 데이터 선에서 어떻게 다른 고장이 되는지 봅니다.
4. 상승 시간, 배선 길이, 저항을 바꿔 가며 고칠 값을 고르고, 보드에서 확인합니다.

지금 고장을 찾는 중이라면 [확인하는 순서](#확인하는-순서)부터 봐도 됩니다. 계산을 따라 하는 데는 Python 3만 있으면 됩니다. 뒤쪽의 보드 확인에는 STM32F407 보드와 오실로스코프, Arm용 GCC가 필요합니다. 이 글의 파형과 전압은 모두 **계산한 값**이고 보드에서 잰 값이 아닙니다. 부품의 값은 데이터시트에서 가져왔고, 가정한 값은 가정이라고 적었습니다.

## 하나만 바꾸면 되고, 둘 다 바꾸면 깨진다

아래 명령은 MCU(Microcontroller Unit) 핀, 배선, flash 핀을 잇는 작은 모델에서 0이 1로 바뀌는 순간을 계산합니다. 전체 코드는 [글 뒤](#전체-코드와-모델의-범위)에 있습니다.

```bash
python3 line.py change
```

```text
5 cm, tr 6 ns        peak 3.43  dip 3.23  V_IH at   5.4 ns  ok
5 cm, tr 2.5 ns      peak 3.60  dip 3.14  V_IH at   2.2 ns  ok
30 cm, tr 6 ns       peak 3.68  dip 3.06  V_IH at   5.1 ns  ok
30 cm, tr 2.5 ns     peak 5.35  dip 1.99  V_IH at   3.3 ns  DOUBLE 1.99-2.31 V
```

`tr`은 MCU가 전압을 올리는 데 걸리는 시간이고, 나머지는 flash 핀의 전압입니다. `peak`는 가장 높이 올라간 값, `dip`은 그 뒤에 다시 내려온 값입니다. 길이만 늘리거나 속도만 올린 조합은 `ok`입니다. 둘을 함께 바꾼 마지막 줄만 5.35 V까지 튀었다가 1.99 V로 떨어졌고, `DOUBLE`이 붙었습니다. 이 판정을 이해하려면 두 가지가 필요합니다. 받는 쪽이 몇 V부터 1로 읽는지, 그리고 전압이 얼마나 빨리 변하는지입니다.

### 1로 읽히는 전압

보내는 칩과 받는 칩은 데이터시트에서 각자 다른 약속을 합니다. 그림의 왼쪽은 STM32F407이 지키는 출력 전압, 오른쪽은 W25Q32JV가 요구하는 입력 전압입니다. 두 약속 사이의 틈을 봅니다.

![STM32F407은 1을 2.9 V 이상, 0을 0.4 V 이하로 내보내고, W25Q32JV는 2.31 V 이상을 1, 0.99 V 이하를 0으로 읽는다. 위아래의 잡음 여유는 각각 0.59 V이고 0.99~2.31 V는 약속이 없는 구간이다](/images/blog/modern-recipes/diagrams/part1-01-cmos-levels.svg)

| 기호 | 뜻 | 이 조합의 값 (전원 3.3 V) |
|---|---|---|
| V_OH | 1을 낼 때 지키는 최소 전압 | 2.9 V (8 mA를 낼 때) |
| V_OL | 0을 낼 때 지키는 최대 전압 | 0.4 V (8 mA를 끌 때) |
| V_IH | 이 이상이면 1로 읽는다고 약속한 전압 | 0.7 × 3.3 = 2.31 V |
| V_IL | 이 이하면 0으로 읽는다고 약속한 전압 | 0.3 × 3.3 = 0.99 V |

출력과 입력의 차이가 **잡음 여유**(noise margin)입니다. 여기서는 1 쪽이 2.9 − 2.31 = 0.59 V, 0 쪽이 0.99 − 0.4 = 0.59 V입니다. 잡음이 이보다 작으면 받는 쪽 전압은 약속한 범위 안에 남습니다.

0.99 V와 2.31 V 사이에는 약속이 없습니다. 칩은 실제로 그 사이 어딘가의 한 전압에서 0과 1을 가르는데, 그 자리는 칩마다 다르고 데이터시트에도 나오지 않습니다. 그래서 한 번 V_IH를 넘은 신호가 이 구간으로 다시 내려오면, 어떤 칩은 여전히 1로 보고 어떤 칩은 0으로 내려갔다고 봅니다. `DOUBLE 1.99-2.31 V`는 경계가 이 범위에 있는 칩이라면 한 번의 상승을 두 번으로 셀 수 있다는 뜻입니다. 이 판정은 올라가는 엣지만 본 것이고, 내려가는 엣지는 뒤에서 봅니다.

잡음 여유는 부하에 따라 달라집니다. TI(Texas Instruments)의 인버터 SN74LVC04A는 0을 낼 때 0.1 mA에서는 0.1 V 이하를 지키지만, 24 mA에서는 0.55 V 이하만 지킵니다. 출력 전압이 부하 전류만큼 밀리기 때문이고, 0 쪽 여유는 0.7 V에서 0.25 V로 줍니다. **데이터시트에서 전압만 옮기지 말고 조건 칸의 전류를 함께 봅니다.**

<details>
<summary>다른 부품의 잡음 여유 비교</summary>

같은 부품끼리 연결할 때의 값입니다.

| 부품과 조건 | V_OH / V_OL | V_IH / V_IL | 1 쪽 여유 | 0 쪽 여유 |
|---|---|---|---:|---:|
| SN74LVC04A, 3.3 V, 0.1 mA | 3.1 / 0.1 V | 2 / 0.8 V | 1.1 V | 0.7 V |
| SN74LVC04A, 3.0 V, 24 mA | 2.3 / 0.55 V | 2 / 0.8 V | 0.3 V | 0.25 V |
| SN7404, 4.75 V, 0.4 mA / 16 mA | 2.4 / 0.4 V | 2 / 0.8 V | 0.4 V | 0.4 V |

SN74LVC04A는 요즘 MCU처럼 CMOS(Complementary Metal-Oxide-Semiconductor) 공정으로 만든 부품이고, SN7404는 5 V를 쓰던 TTL(Transistor-Transistor Logic) 부품입니다. SN74LVC04A 값은 25 °C 기준이고, 전원이 1.65~1.95 V면 경계도 V_IH 0.65 × V_CC, V_IL 0.35 × V_CC로 바뀝니다.

</details>

### 전압이 변하는 빠르기

전압은 한순간에 바뀌지 않습니다. 전체 변화의 10 %에서 90 %까지 가는 데 걸리는 시간을 **상승 시간**(rise time)이라 하고 t_r로 씁니다. 앞의 출력에 나온 `tr`이 이 값입니다. 내려갈 때는 하강 시간입니다. 어디서 어디까지를 재는지는 문서마다 달라서, I2C 규격은 30 %에서 70 %까지를 씁니다([1-06](/blog/embedded/modern-recipes/part1-06-i2c-hardware#3-느린-상승이-비트를-바꾼다)). 이렇게 전압이 변하는 부분을 엣지(edge)라고 부릅니다.

STM32F407에서는 핀마다 `OSPEEDR` 레지스터의 2비트로 엣지의 빠르기를 고릅니다. 통신 속도를 바꾸는 설정이 아닙니다. 다음은 데이터시트가 전원 2.7 V 이상에서 적은 값이고, HAL(Hardware Abstraction Layer)은 ST가 제공하는 드라이버 라이브러리입니다.

| `OSPEEDR` | HAL 상수 | 최대 주파수, 10 pF | t_r 최대, 10 pF | t_r 최대, 큰 부하 |
|---|---|---:|---:|---|
| `00` | `GPIO_SPEED_FREQ_LOW` | 8 MHz | 값 없음 | 100 ns (50 pF) |
| `01` | `GPIO_SPEED_FREQ_MEDIUM` | 50 MHz | 6 ns | 10 ns (50 pF) |
| `10` | `GPIO_SPEED_FREQ_HIGH` | 100 MHz | 4 ns | 6 ns (40 pF) |
| `11` | `GPIO_SPEED_FREQ_VERY_HIGH` | 180 MHz | 2.5 ns | 4 ns (30 pF) |

첫 실험의 6 ns와 2.5 ns는 `01`과 `11`의 10 pF 값입니다. 이 값은 **최대**라서 실제 칩의 엣지는 더 빠를 수 있습니다. HAL 헤더의 주석에 적힌 2, 12.5~50, 25~100, 50~200 MHz는 STM32F4 전체에 공통인 설명이므로 설계에는 위 표를 씁니다. 부하별 주파수와 50 MHz가 넘을 때의 조건은 [1-03](/blog/embedded/modern-recipes/part1-03-gpio-internals#3-drive-strength)에 있습니다.

## 선 위에서 일어난 일

이제 5.35 V가 어디서 왔는지 봅니다. 전원이 3.3 V인데 더 높은 전압이 나왔으니, 전선을 "양 끝의 전압이 늘 같은 것"으로 보면 설명할 수 없습니다.

### 전압은 배선을 따라 이동한다

긴 줄의 한쪽 끝을 잡고 위로 한 번 튕기면, 솟은 모양이 줄을 따라 이동합니다. 반대쪽 끝이 자유롭게 움직일 수 있으면 그 끝은 두 배 높이로 튀어 오르고, 모양이 그대로 되돌아옵니다. 줄을 단단히 쥔 손에 닿으면 이번에는 뒤집혀서 다시 나아갑니다.

배선의 전압도 이렇게 움직입니다. 이동에 걸리는 시간이 엣지보다 충분히 짧으면 무시해도 되지만, 그렇지 않으면 파동으로 봐야 합니다. 이런 배선을 **전송선**(transmission line)이라고 합니다. 알아야 할 값은 둘입니다.

- **이동 시간**: 이 글이 고른 3M 3365 리본 케이블은 1피트에 1.47 ns, 곧 10 cm에 0.48 ns입니다. 30 cm면 1.45 ns입니다.
- **특성 임피던스**(characteristic impedance) Z0: 배선을 나아가는 파동의 전압과 전류의 비입니다. 이 케이블은 신호선 양옆이 GND(Ground)일 때 102 Ω입니다. 테스터로 재는 구리의 저항이 아니고, 길이를 늘려도 바뀌지 않습니다.

출발하는 순간 MCU는 배선 끝에 무엇이 있는지 알 수 없습니다. 눈앞의 배선이 102 Ω 저항처럼 보일 뿐입니다. 그래서 첫 파동의 크기는 MCU 핀의 출력 저항과 102 Ω이 3.3 V를 나눈 값이 됩니다. 출력 저항은 20 Ω으로 **가정**했습니다. 데이터시트에서 알 수 있는 것은 정해진 전류에서의 상한뿐입니다. 핀이 0을 내며 8 mA를 끌 때 핀 전압이 0.4 V를 넘지 않으니, 그때의 출력 저항은 0.4 V ÷ 8 mA = 50 Ω 이하입니다. 첫 파동의 전류는 3.3 V ÷ 122 Ω, 약 27 mA라 이 상한이 그대로 맞지는 않습니다.

```text
first wave = 3.3 V x 102 / (20 + 102) = 2.76 V
```

### 끝에 닿은 파동은 되돌아온다

되돌아오는 비율은 끝에 달린 저항 R과 Z0의 차이가 정합니다. 이 비율을 **반사 계수**(reflection coefficient)라고 합니다.

$$
\Gamma = \frac{R - Z_0}{R + Z_0}
$$

R이 Z0와 같으면 0이라 아무것도 되돌아오지 않습니다. 양 끝에 값을 넣으면 줄의 비유가 그대로 나옵니다.

- **flash 쪽**: flash처럼 CMOS 공정으로 만든 칩의 입력은 전류를 거의 받지 않아 R이 매우 큽니다. Γ는 +1이고, 도착한 2.76 V가 같은 크기로 되돌아갑니다. 핀에는 둘이 겹쳐 두 배가 나타납니다.
- **MCU 쪽**: (20 − 102) / (20 + 102) = −0.67입니다. 되돌아온 2.76 V가 −1.85 V로 뒤집혀 다시 flash로 갑니다.

그림은 파동의 왕복을 위에서 아래로 시간 순서대로 그린 것입니다. 오른쪽 끝의 전압이 어떻게 더해지는지 봅니다.

![MCU를 떠난 +2.76 V가 1.45 ns에 flash에 닿아 두 배인 5.52 V가 되고, 되돌아간 파동이 MCU에서 −1.85 V로 뒤집혀 4.35 ns에 flash에 닿아 전압이 1.81 V로 떨어지는 왕복 그림](/images/blog/modern-recipes/diagrams/part1-01-wave-trip.svg)

이 덧셈을 여섯 번 되풀이하는 코드입니다. 둘째와 셋째 조건은 출력 저항에 22 Ω과 82 Ω을 더한 경우입니다.

```python title="bounce.py"
def bounce(Vs, Rs, Z0, n=6):
    gs = (Rs - Z0) / (Rs + Z0)      # reflection at the driver
    gl = 1.0                        # reflection at an open end
    v = Vs * Z0 / (Rs + Z0)         # first wave: divider of Rs and Z0
    vload = 0.0
    out = []
    for k in range(n):
        vload += v * (1 + gl)       # arrives and reflects
        out.append((2 * k + 1, vload))
        v = v * gl * gs             # goes back, reflects at the driver
    return gs, out

for Rs in (20, 42, 102):
    gs, out = bounce(3.3, Rs, 102)
    print(f"Rs {Rs:3d} ohm:", "  ".join(f"{v:4.2f}" for _, v in out))
```

```bash
python3 bounce.py
```

```text
Rs  20 ohm: 5.52  1.81  4.30  2.63  3.75  3.00
Rs  42 ohm: 4.67  2.73  3.54  3.20  3.34  3.28
Rs 102 ohm: 3.30  3.30  3.30  3.30  3.30  3.30
```

20 Ω에서는 5.52 V와 1.81 V를 오가며 천천히 3.3 V로 모입니다. 합이 102 Ω이 되면 처음부터 3.30 V입니다. 첫 파동은 절반인 1.65 V로 출발하고, flash에서 두 배가 되어 3.3 V가 됩니다. 되돌아온 파동은 MCU 쪽에서 Γ가 0이라 사라집니다. 뒤에서 볼 직렬 저항이 이 원리입니다.

### 실제 엣지는 비스듬하다

`bounce.py`는 전압이 순식간에 바뀐다고 가정했습니다. 실제로는 2.5 ns에 걸쳐 오르고, flash 핀에는 최대 6 pF의 용량이 있습니다. 둘을 넣은 것이 `line.py`이고, 5.52 V는 5.35 V로, 1.81 V는 1.99 V로 조금 무뎌졌습니다. 세 조건의 파형에서 빨간 실선이 노란 구간으로 다시 들어가는 곳을 봅니다.

![30 cm 배선의 flash 핀 전압을 계산한 세 파형. 상승 시간 2.5 ns는 5.35 V까지 튀었다가 9.6 ns에 1.99 V로 내려와 V_IH 2.31 V 아래로 들어가고, 상승 시간 6 ns와 82 Ω 직렬 저항은 V_IH를 넘은 뒤 다시 내려오지 않는다](/images/blog/modern-recipes/diagrams/part1-01-ringing-waveform.svg)

목표보다 높이 튀는 것을 **오버슈트**(overshoot), 그 뒤에 출렁이는 것을 **링잉**(ringing)이라고 합니다. 엣지가 느리면 왜 잦아들까요. 되돌아온 파동이 도착할 때 첫 파동이 아직 오르는 중이라, 오르는 힘과 내리는 힘이 겹쳐 서로 지우기 때문입니다. 그래서 5 cm에서는 2.5 ns도 문제가 없었습니다. 왕복이 0.5 ns로 끝나 엣지 안에 묻힙니다.

내려가는 엣지는 이 그림을 위아래로 뒤집은 모양입니다. 0 V를 지나 −2.05 V까지 내려갔다가 1.31 V로 튀어 오릅니다. GND 아래로 내려가는 쪽은 언더슈트(undershoot)라고 부릅니다. 1.31 V는 V_IL 0.99 V보다 높습니다. 그래서 0과 1의 경계가 0.99~1.31 V에 있는 칩은 클록이 **내려갈 때** 한 번을 더 셀 수 있습니다. 경계가 낮다고 안전한 것은 아닙니다.

> ⚠️ 5.35 V는 잘못 읽는 문제로 끝나지 않습니다. W25Q32JV의 절대 최대 정격은 V_CC + 0.4 V이고, 20 ns보다 짧은 순간에만 −2.0 V에서 V_CC + 2.0 V까지, 곧 3.3 V 전원에서 5.3 V까지입니다. 출력 저항을 20 Ω으로 둔 이 계산은 그 선도 넘습니다. 정격은 정상 동작 범위가 아니라 넘으면 부품이 상할 수 있는 한계입니다. 정격은 부품마다 다르고, SN74LVC04A의 입력은 −0.5~6.5 V입니다.

## 받는 쪽이 잘못 읽는 두 경우

파형이 출렁인다고 모두 고장은 아닙니다. 그 선에서 **엣지를 세는지, 정해진 순간의 값을 읽는지**에 따라 결과가 갈립니다.

### 클록 선은 가짜 엣지를 센다

칩의 ID를 읽는 명령 `0x9F`를 보내 봅니다. flash는 SCK가 올라갈 때마다 데이터 선 MOSI(Master Out, Slave In)를 한 비트씩 읽습니다. 아래는 두 선을 같은 30 cm, 2.5 ns 조건으로 계산하고, flash가 0과 1을 가르는 전압(`threshold`)을 바꿔 가며 받은 결과입니다.

```bash
python3 line.py spi
```

```text
21 MHz, series  0 ohm, threshold 1.65 V:  8 clocks, first byte 0x9F
21 MHz, series  0 ohm, threshold 2.20 V: 16 clocks, first byte 0xC3
 1 MHz, series  0 ohm, threshold 2.20 V: 16 clocks, first byte 0xC3
21 MHz, series 82 ohm, threshold 2.20 V:  8 clocks, first byte 0x9F
21 MHz, series  0 ohm, threshold 1.20 V: 16 clocks, first byte 0xC7
42 MHz, series  0 ohm, threshold 1.65 V: 23 clocks, first byte 0x81
```

경계가 1.65 V인 flash는 제대로 받습니다. 2.20 V인 flash는 클록 여덟 번을 열여섯 번으로 셌고, `0x9F` 대신 `0xC3`을 받았습니다. `10011111`의 각 비트를 두 번씩 읽어 앞의 여덟 개가 `11000011`이 된 것입니다. 다섯째 줄처럼 경계가 1.20 V로 낮아도 내려가는 엣지 때문에 열여섯 번이 됩니다. 이 경계들은 모두 데이터시트가 허용하는 범위 안에 있으므로, **같은 부품을 바꿔 달기만 해도 되다가 안 되다가** 할 수 있습니다. 모델은 문턱을 넘으면 폭과 상관없이 셉니다. 2.20 V에서 가짜로 내려간 구간은 1.5 ns쯤이고, 이렇게 짧은 펄스를 실제 칩이 셀지는 데이터시트에 나오지 않습니다.

셋째 줄이 도입의 수수께끼를 풉니다. 1 MHz로 낮춰도 클록은 여전히 열여섯 번입니다. 가짜 엣지는 클록이 올라간 지 약 7 ns 뒤에 생기고, 다음 클록이 언제 오는지와는 상관이 없습니다. 통신 속도를 낮춰도 엣지의 빠르기는 그대로이기 때문입니다. 넷째 줄처럼 직렬 저항을 넣자 여덟 번으로 돌아왔습니다.

다만 출렁임이 반 주기 안에 가라앉을 때의 이야기입니다. 마지막 줄의 42 MHz에서는 앞 엣지의 출렁임이 다음 엣지와 겹쳐, 21 MHz에서 멀쩡하던 1.65 V 경계도 잘못 셉니다. 이런 고장은 속도를 낮추면 사라집니다.

엣지를 세는 선은 SCK만이 아닙니다. 인터럽트 입력과 타이머의 외부 클록 입력도 같은 고장을 냅니다. 입력에 따라서는 한 번 1로 본 뒤 더 많이 내려와야 0으로 보는 히스테리시스(hysteresis)가 있어 작은 출렁임을 걸러 냅니다. STM32F407의 입력이 그렇습니다([1-03](/blog/embedded/modern-recipes/part1-03-gpio-internals#4-schmitt-trigger-입력)). W25Q32JV의 데이터시트는 입력의 히스테리시스를 적지 않으므로 기대할 수 없습니다.

### 데이터 선은 늦으면 틀린다

MOSI도 똑같이 출렁였지만 괜찮았습니다. 위 실험에서 MOSI는 클록이 내려갈 때 바뀌고, flash는 다음 클록이 올라갈 때 읽습니다. 21 MHz라면 그사이가 23.8 ns이고 출렁임은 그 전에 V_IH 위에서 잦아듭니다. 데이터 선에서 중요한 것은 **읽는 순간보다 먼저 V_IH를 넘어 머무는가**입니다.

그래서 데이터 선에서는 반대쪽 고장을 조심합니다. 엣지가 너무 느리면 1이 되기 전에 읽힙니다. 얼마나 일찍 와 있어야 하는지는 setup time이라는 값으로 정해지고 [1-02](/blog/embedded/modern-recipes/part1-02-clock-timing#4-setup-time--hold-time)에서 다룹니다. SPI의 시간 예산은 [1-05](/blog/embedded/modern-recipes/part1-05-spi-hardware#sck-상한--네-제약-중-가장-낮은-값)에 있습니다. 두 고장을 나란히 놓으면 이렇습니다.

| | 가짜 엣지 | 늦은 엣지 |
|---|---|---|
| 파형 | V_IH를 넘은 뒤 다시 내려옴 | 출렁이지 않고 천천히 오름 |
| 걸리는 선 | 클록, 인터럽트처럼 엣지를 세는 선 | 데이터처럼 정해진 순간에 읽는 선 |
| 통신 속도를 낮추면 | 출렁임이 반 주기 안에 끝난다면 그대로 | 나아짐 |
| 고치는 방향 | 엣지를 늦추거나 반사를 없앰 | 엣지를 빠르게, 부하를 작게 |

통신이 깨졌을 때 **속도부터 낮춰 보는 것**이 좋은 첫 시험인 이유입니다. 나아지면 시간이 모자랐거나 출렁임이 다음 엣지까지 남은 것입니다. 그대로라면 배선 접촉과 [SPI 모드](/blog/embedded/modern-recipes/part1-05-spi-hardware#cpolcpha와-모드-번호)를 먼저 확인하고, 둘 다 맞으면 엣지의 모양을 의심합니다. 이 글의 보드는 5 cm 배선에서 잘 됐으니 모드 문제는 아닙니다.

## 바꿀 값과 순서

30 cm와 2.5 ns를 출발점으로 두고 한 번에 하나씩 바꿉니다.

### 상승 시간: 코드 한 줄로 바꾼다

납땜 없이 바꿀 수 있는 것은 `OSPEEDR`입니다. 표의 6, 4, 2.5 ns에 더 느린 값과 더 빠른 값을 섞었습니다.

```bash
python3 line.py rise
```

```text
tr 100 ns            peak 3.33  dip 3.28  V_IH at  87.9 ns  TOO SLOW
tr 10 ns             peak 3.73  dip 3.02  V_IH at   9.6 ns  ok
tr 6 ns              peak 3.68  dip 3.06  V_IH at   5.1 ns  ok
tr 4 ns              peak 4.59  dip 2.46  V_IH at   4.1 ns  ok
tr 2.5 ns            peak 5.35  dip 1.99  V_IH at   3.3 ns  DOUBLE 1.99-2.31 V
tr 1.5 ns            peak 5.64  dip 1.71  V_IH at   2.8 ns  DOUBLE 1.71-2.31 V
```

출력 저항을 20 Ω으로 둔 계산에서는 `11`을 한 단계 낮춘 4 ns에서 이미 가짜 엣지가 사라졌습니다. 다만 `dip`이 2.46 V로 V_IH까지 0.15 V밖에 남지 않았습니다. 표의 t_r은 최대값이라 실제 엣지는 더 빠를 수 있으니, 이것만으로 끝내기에는 여유가 작습니다.

`00`은 반대쪽에서 걸립니다. W25Q32JV는 클록이 1 ns에 0.1 V 이상 변할 것을 요구하는데, 데이터시트 최대인 100 ns로는 그보다 느립니다. 그래서 "무조건 가장 느리게"가 답은 아닙니다. **필요한 주파수, 받는 칩의 최소 기울기, 데이터시트가 시간 값을 정한 조건을 모두 만족하는 것 중 가장 느린 설정**을 고릅니다.

이 SPI에서 앞의 두 조건만 보면 `01`(6 ns)도 됩니다. 하지만 STM32F407의 SPI 시간 값은 `OSPEEDR` = `10`에서 정해졌으므로(DS8626 Table 55), `01`에서는 그 값으로 시간 예산을 계산할 수 없습니다. 그래서 `10`을 고르고, 모자란 여유는 직렬 저항으로 채웁니다.

### 배선 길이: 상승 시간과 함께 본다

엣지는 2.5 ns로 두고 배선만 5 cm에서 50 cm까지 늘려 봅니다.

```bash
python3 line.py length
```

```text
5 cm                 peak 3.60  dip 3.14  V_IH at   2.2 ns  ok
10 cm                peak 3.86  dip 2.96  V_IH at   2.3 ns  ok
15 cm                peak 4.45  dip 2.61  V_IH at   2.6 ns  ok
20 cm                peak 4.82  dip 2.33  V_IH at   2.9 ns  ok
25 cm                peak 5.13  dip 2.15  V_IH at   3.1 ns  DOUBLE 2.16-2.31 V
30 cm                peak 5.35  dip 1.99  V_IH at   3.3 ns  DOUBLE 1.99-2.31 V
50 cm                peak 5.63  dip 1.72  V_IH at   4.3 ns  DOUBLE 1.72-2.31 V
```

2.5 ns 엣지로 계산하면 20 cm는 아슬아슬하게 버티고 25 cm에서 깨집니다. 그런데 "20 cm까지는 괜찮다"고 외우면 안 됩니다. 한계는 상승 시간에 비례합니다. TI의 AN-807은 **엣지가 0 %에서 100 %까지 가는 시간을 편도 이동 시간의 3배에서 4배 사이**로 고르는 것이 보통이라고 설명합니다. 3배를 길이로 바꾼 값과, 모델에서 1 cm씩 늘리다 처음 깨진 길이를 비교합니다. 0 %에서 100 %까지의 시간은 t_r을 0.8로 나눠 구합니다.

```bash
python3 line.py limit
```

```text
tr 1.5 ns: rule 13.0 cm, first double edge at 12 cm
tr 2.5 ns: rule 21.6 cm, first double edge at 21 cm
tr   4 ns: rule 34.6 cm, first double edge at 35 cm
tr   6 ns: rule 51.8 cm, first double edge at 54 cm
```

네 경우 모두 약 2 cm 안에서 맞지만, 이 일치는 출력 저항 20 Ω이라는 가정에 달려 있습니다. 같은 비교를 10 Ω으로 해 봅니다.

```bash
python3 line.py limit 10
```

```text
tr 1.5 ns: rule 13.0 cm, first double edge at 7 cm
tr 2.5 ns: rule 21.6 cm, first double edge at 14 cm
tr   4 ns: rule 34.6 cm, first double edge at 26 cm
tr   6 ns: rule 51.8 cm, first double edge at 44 cm
```

2.5 ns 엣지는 14 cm에서 깨졌습니다. 3배(21.6 cm)는 물론 4배(16 cm)보다도 짧습니다. 그래서 4배는 합격선이 아니라, **저항을 넣을지 따져 보기 시작하는 길이**로 씁니다. 이 케이블에서 4배는 간단한 식이 됩니다.

```text
max length (cm) = 6.5 x tr (ns)      ribbon cable, 0.048 ns/cm
max length (cm) = 4.4 x tr (ns)      inner PCB trace, 0.072 ns/cm
```

둘째 줄은 기판 안쪽 층의 배선입니다. TI SCAA082A의 예에서 10 cm에 0.715 ns로 케이블보다 느리게 가므로, 같은 길이라도 먼저 걸립니다. 2.5 ns라면 케이블은 16 cm, 기판은 11 cm입니다. **클록 선이 이 길이에 가깝거나 더 길면 다음의 저항을 넣고, 훨씬 짧을 때만 저항 없이 갑니다.** 짧더라도 받는 핀의 파형은 확인합니다.

### 직렬 저항: 새 보드라면 자리를 만들어 둔다

`bounce.py`에서 출력 저항과 더해 102 Ω이 되자 출렁임이 사라졌습니다. 저항을 MCU 출력 핀 바로 옆에 한 줄로 끼우는 이 방법을 직렬 종단(series termination)이라고 합니다. 값은 **Z0에서 출력 저항을 뺀 것**이고, 여기서는 102 − 20 = 82 Ω입니다.

```bash
python3 line.py series
```

```text
series 0 ohm         peak 5.35  dip 1.99  V_IH at   3.3 ns  DOUBLE 1.99-2.31 V
series 22 ohm        peak 4.52  dip 2.82  V_IH at   3.6 ns  ok
series 47 ohm        peak 3.87  dip 3.19  V_IH at   3.9 ns  ok
series 82 ohm        peak 3.30  dip 3.30  V_IH at   4.2 ns  ok
series 150 ohm       peak 3.30  dip 3.30  V_IH at   5.3 ns  ok
series 1000 ohm      peak 3.15  dip 3.15  V_IH at  26.5 ns  TOO SLOW
82 ohm at flash      peak 4.71  dip 2.63  V_IH at   3.7 ns  ok
33 ohm, tr 4 ns      peak 3.89  dip 3.13  V_IH at   4.7 ns  ok
```

- 22 Ω만 넣어도 가짜 엣지는 사라집니다. 47 Ω이면 튀는 높이가 3.87 V로 줄고, 82 Ω이면 튀지 않습니다.
- 150 Ω도 깨끗하지만 V_IH에 닿는 시각이 약 2 ns 늦어집니다. 1 kΩ이면 26.5 ns가 되어 21 MHz의 반 주기보다 늦고, 클록의 최소 기울기도 지키지 못합니다. 이 줄의 3.15 V는 계산이 끝난 65 ns에 아직 오르던 전압입니다.
- 같은 82 Ω을 flash 쪽에 달면 4.71 V까지 튑니다. 뒤집히는 파동은 MCU에서 생기는데 그곳의 저항이 그대로이기 때문입니다.

실제 출력 저항은 모르므로 정확한 값에 매달릴 필요는 없습니다. 계산에서는 22 Ω에서 150 Ω까지 모두 `ok`였습니다. 새 보드라면 클록 출력 옆에 저항 자리를 만들고 33 Ω이나 47 Ω으로 시작합니다. 마지막 줄이 앞에서 고른 `10`(4 ns)에 33 Ω을 더한 결과입니다. `dip`이 3.13 V로, 저항이 없을 때의 2.46 V보다 여유가 0.67 V 늘었습니다. 그다음은 파형을 보며 바꿉니다. 아주 짧은 배선이면 0 Ω을 답니다. 반대로 flash가 내보내는 데이터 선 MISO(Master In, Slave Out)는 flash 핀 옆이 출발점이므로 저항도 그쪽에 둡니다.

단점도 있습니다. 배선 중간에서는 되돌아오는 파동이 지나갈 때까지 전압이 절반에 머뭅니다. 1.65 V는 약속이 없는 구간의 한가운데입니다. 그래서 이 방법은 **받는 칩이 배선 끝에 하나일 때**만 씁니다. 클록 하나를 여러 칩에 늘어놓아야 하면 칩마다 출력을 나누거나 엣지를 늦춥니다.

커패시터를 달아 엣지를 무디게 하는 방법은 권하지 않습니다. 계산해 보면(`python3 line.py load`) 50 pF를 달아야 가짜 엣지가 사라지는데, 그래도 4.96 V까지 튀고 V_IH에는 82 Ω보다 1.4 ns 늦게 닿습니다. 반사를 없애지 않고 뭉개기만 하기 때문입니다.

## 내 보드에서 확인하기

계산은 어디를 볼지 알려 줄 뿐입니다. 출력 저항은 가정이었고, 10 Ω이나 30 Ω으로 바꾸면 결론도 바뀝니다.

```bash
python3 line.py driver
```

```text
driver 10 ohm        peak 5.84  dip 1.30  V_IH at   3.2 ns  DOUBLE 1.30-2.31 V
driver 20 ohm        peak 5.35  dip 1.99  V_IH at   3.3 ns  DOUBLE 1.99-2.31 V
driver 30 ohm        peak 4.94  dip 2.46  V_IH at   3.5 ns  ok
driver 50 ohm        peak 4.29  dip 2.99  V_IH at   3.7 ns  ok
```

출력 저항이 30 Ω이면 계산에서 같은 30 cm가 버티고, 10 Ω이면 훨씬 깊이 떨어집니다. 그래서 마지막 판정은 보드의 파형으로 합니다.

### 스코프가 느리면 문제가 안 보인다

오실로스코프(이하 스코프)는 전압이 시간에 따라 변하는 모양을 화면에 그리는 장비입니다. 아무리 빠른 신호나 그대로 보여 주지는 못합니다. 제대로 보여 줄 수 있는 주파수의 한계를 **대역폭**(bandwidth)이라 하고, 제품 사양에 100 MHz처럼 적혀 있습니다. 한계가 있으니 스코프에도 상승 시간이 있습니다. 100 MHz라면 약 0.35 / 100 MHz = 3.5 ns이고, 이보다 빠른 변화는 화면에서 뭉개집니다. 같은 파형을 대역폭이 다른 스코프로 보면 어떻게 되는지 계산합니다.

```bash
python3 line.py scope
```

```text
at the pin   peak 5.35  dip 1.99
500 MHz      peak 5.30  dip 2.02
200 MHz      peak 5.05  dip 2.15
100 MHz      peak 4.43  dip 2.55
 50 MHz      peak 3.45  dip 3.16
```

계산대로라면 100 MHz 스코프는 1.99 V까지 떨어진 신호를 2.55 V로 보여 줍니다. V_IH보다 높으니 화면만 보면 정상입니다. 스코프의 응답을 이상적인 곡선으로 가정한 값이라 실제 숫자는 장비마다 다릅니다. **스코프에서 깨끗한데 통신이 깨진다면 대역폭부터 확인합니다.**

상승 시간도 느리게 읽힙니다. 2.5 ns 엣지는 100 MHz에서 약 4.3 ns, 200 MHz에서 약 3.05 ns, 500 MHz에서 약 2.6 ns로 보입니다. 신호와 스코프의 상승 시간을 제곱해 더하고 제곱근을 씌운 값입니다. 이때 대역폭은 스코프만의 값이 아니라, 회로에 대는 탐침인 프로브(probe)와 함께 썼을 때 프로브 끝에서 나온다고 제조사가 적은 값을 씁니다.

화면은 이렇게 맞춥니다.

1. 프로브에 1X/10X 스위치가 있으면 **10X**로 두고, 스코프의 프로브 배율도 10X로 맞춥니다. Tektronix 안내서의 예에서는 4.63 ns 엣지가 10 MHz짜리 1X 프로브에서 27 ns로 보였습니다.
2. 세로축은 한 칸 1 V로 둡니다. 0 V 아래와 5 V 위가 함께 보이게 합니다.
3. 가로축은 한 칸 5 ns로 둡니다. 계산에서 전압이 다시 내려온 시각은 9.6 ns였습니다.
4. 트리거(trigger, 화면을 멈춰 세울 기준)는 상승 엣지, 1.65 V로 둡니다. 그다음 하강 엣지로 바꿔 한 번 더 봅니다.

재는 방법도 파형을 바꿉니다. 프로브를 대면 flash의 6 pF에 프로브의 11 pF가 더해져 17 pF가 됩니다. 계산에서 30 cm, 2.5 ns의 `dip`은 1.99 V에서 2.07 V로 올라가고, 4 ns(`python3 line.py load 4`)에서는 2.46 V에서 2.31 V로 내려갑니다. 좋아질 수도 나빠질 수도 있으니, 프로브를 댈 때와 뗄 때 통신 결과가 달라지는 보드라면 엣지를 의심합니다.

- **받는 칩의 핀에서 잽니다.** 직렬 저항을 단 선은 MCU 쪽이나 중간에서 보면 계단 모양이 정상입니다.
- **프로브의 GND를 짧게 연결합니다.** 악어 클립이 달린 긴 GND 선에는 전류의 변화를 막으려는 성질인 인덕턴스(inductance)가 있습니다. 이것이 프로브의 용량과 어울리면 회로에는 없는 링잉이 화면에 생깁니다. 프로브 끝에 끼우는 짧은 용수철 모양 접지(ground spring)로 핀 옆의 GND에 댑니다. 그렇게 해서 링잉이 줄면 줄어든 만큼은 회로가 아니라 프로브가 만든 것입니다.

### 엣지를 계속 내는 코드

SPI를 돌리지 않고 엣지만 보려면 클록 핀을 계속 토글합니다. PA5는 [1-05](/blog/embedded/modern-recipes/part1-05-spi-hardware)에서 SPI1의 SCK로 쓰는 핀입니다. 인자로 `OSPEEDR` 값 0~3을 줘 네 설정을 비교합니다. flash를 연결한 채 잴 때는 칩 선택 핀 /CS(Chip Select)를 high로 묶어, flash가 이 토글을 명령으로 받지 않게 합니다.

> ⚠️ 0부터 하나씩 올리고, 튀는 전압이 flash의 정격에 가까워지면 거기서 멈춥니다. 앞의 계산에서 30 cm 배선과 `11`은 정격을 넘었습니다. `11`까지 보려면 직렬 저항을 먼저 답니다.

```c title="pin_toggle.c"
#include "stm32f4xx.h"

static void hold(void)
{
    for (volatile uint32_t n = 0; n < 100u; n++) { }   /* let the edge settle */
}

/* PA5 (SPI1_SCK in recipe 1-05): toggle forever. speed: 0 low ... 3 very high */
void gpio_speed_test(uint32_t speed)
{
    RCC->AHB1ENR |= RCC_AHB1ENR_GPIOAEN;        /* clock first */
    (void)RCC->AHB1ENR;                         /* let the enable take effect */
    GPIOA->OTYPER  &= ~(1u << 5);               /* push-pull */
    GPIOA->OSPEEDR  = (GPIOA->OSPEEDR & ~(3u << 10)) | ((speed & 3u) << 10);
    GPIOA->MODER    = (GPIOA->MODER & ~(3u << 10)) | (1u << 10);  /* output */
    while (1) {
        GPIOA->BSRR = 1u << 5;
        hold();
        GPIOA->BSRR = 1u << (5 + 16);
        hold();
    }
}
```

`hold()`는 다음 엣지를 늦춥니다. 두 쓰기를 붙여 놓으면 168 MHz에서 핀이 몇 ns 만에 다시 뒤집힙니다. 출렁임이 가라앉기 전에 다음 엣지가 겹치고, 상승에 최대 100 ns가 걸리는 `00`은 1에 닿지도 못합니다. 지연의 길이는 정확하지 않으므로 이 파형으로 주파수를 재지는 않습니다.

설정 순서에도 이유가 있습니다. ST HAL의 GPIO 사용법이 포트의 클록부터 켜라고 하므로 `AHB1ENR`이 맨 앞입니다. `MODER`는 핀을 출력으로 바꾸는 레지스터라 맨 뒤에 둡니다. 먼저 바꾸면 속도와 출력 방식이 정해지기 전의 상태로 핀이 움직입니다. 세 설정 레지스터는 PA5의 비트만 고치지만 읽고 고쳐 쓰는 방식이라, 다른 코드가 같은 포트를 설정하지 않는 초기화 구간에서 부릅니다. 이 함수는 돌아오지 않으므로 시험용 펌웨어에서만 부릅니다.

ST와 Arm의 헤더를 받아 Arm GNU Toolchain 14.2로 컴파일합니다. 경고 없이 끝나면 됩니다. 전체 펌웨어로 만들려면 startup 코드와 링커 스크립트가 더 필요하므로, 보드에서는 쓰던 프로젝트에 이 파일을 넣습니다.

```bash
git clone -q --depth 1 -b v2.6.10 https://github.com/STMicroelectronics/cmsis_device_f4.git
git clone -q --depth 1 -b 5.9.0 --filter=blob:none --sparse https://github.com/ARM-software/CMSIS_5.git
git -C CMSIS_5 sparse-checkout set CMSIS/Core/Include
arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -O2 -ffreestanding -Wall -Wextra \
  -DSTM32F407xx -I cmsis_device_f4/Include -I CMSIS_5/CMSIS/Core/Include \
  -c pin_toggle.c
```

### 확인하는 순서

1. **통신 속도를 1/10로 낮춥니다.** 나아지면 늦은 엣지나 setup time 문제일 가능성이 크니 [1-05의 시간 예산](/blog/embedded/modern-recipes/part1-05-spi-hardware#sck-상한--네-제약-중-가장-낮은-값)으로 갑니다. 그대로면 배선 접촉과 SPI 모드를 확인하고 다음으로 갑니다.
2. **`OSPEEDR`를 한 단계 낮춥니다.** 증상이 바뀌면 엣지가 원인일 가능성이 큽니다.
3. **배선 길이를 6.5 × t_r(cm)와 비교합니다.** t_r은 표의 최대값이 아니라 가능하면 잰 값을 씁니다.
4. **받는 핀의 클록을 스코프로 봅니다.** 아래 표로 판정합니다.
5. **고친 뒤 여유를 봅니다.** 통신이 된다는 사실만으로 끝내지 않고, `dip`에 해당하는 전압이 V_IH보다 충분히 높은지 확인합니다.

| 받는 핀에서 보이는 것 | 뜻 | 먼저 할 일 |
|---|---|---|
| V_IH를 넘은 뒤 V_IH 아래로 다시 내려옴 | 가짜 엣지 | `OSPEEDR` 한 단계 낮추기, 출력 옆에 33~47 Ω |
| 내려오지는 않지만 정격 가까이 튐 | 반사가 큼 | 직렬 저항 키우기 |
| V_IH에 늦게 닿음 | 부하가 크거나 저항이 큼 | 저항 줄이기, 배선 줄이기 |
| 평평한 부분이 V_IH에 못 미침 | 부하 전류가 크거나 전원 전압이 다름 | V_OH의 조건과 두 칩의 전원 확인 |
| 1로 올라가지 않고 떠 있음 | open-drain 출력에 풀업이 없음 | 풀업 저항 달기 |

마지막 줄은 반사와 상관없지만 처음 보는 보드에서 자주 만납니다. I2C나 알림(alert) 핀에 쓰는 open-drain 출력은 0만 낼 수 있고, 1은 풀업 저항이 만듭니다. 저항이 없으면 0은 잘 나오는데 1을 내야 할 때 선이 떠서 받는 쪽 값이 흔들립니다. 회로와 저항값은 [1-03](/blog/embedded/modern-recipes/part1-03-gpio-internals#1-출력-단--push-pull-vs-open-drain)과 [1-06](/blog/embedded/modern-recipes/part1-06-i2c-hardware#4-풀업-저항-계산)에 있습니다.

## 자주 보는 함정

> ⚠️ 모든 핀을 가장 빠른 속도로 설정하기

예제 코드의 `GPIO_SPEED_FREQ_VERY_HIGH`를 그대로 복사하면 짧은 배선에서는 아무 일도 없다가, 하네스를 늘리거나 확장 보드를 끼운 날 문제가 됩니다. LED나 리셋처럼 드물게 바뀌는 핀은 `00`으로 충분합니다. 배선이 짧아도 빠른 설정은 공짜가 아닙니다. DS8626 3.34절은 속도를 고를 수 있게 한 이유로 내부 잡음, 소비 전력, 전자파 방출을 듭니다. 핀마다 속도를 정하는 코드는 [Embedded C++ 5-02](/blog/embedded/embedded-cpp/part5-02-gpio-abstraction)에 있습니다.

> ⚠️ GND 한 가닥으로 여러 신호를 보내기

이 글의 102 Ω은 신호선 양옆이 GND일 때의 값입니다. 신호가 나가면 같은 크기의 전류가 GND로 돌아옵니다. 리본 케이블에서는 클록 **양옆** 가닥을 GND로 두고, 점퍼선을 쓴다면 신호선과 GND선을 붙여서 갑니다. 두 가닥을 벌리면 인덕턴스는 커지고 용량은 작아져 Z0가 커지고, 출력 저항과의 차이도 벌어집니다.

> ⚠️ 1로 읽히니 충분하다고 보기

받는 핀의 1이 2.4 V라면 V_IH 2.31 V를 넘으니 규격은 지킨 것입니다. 하지만 남은 잡음 여유는 0.09 V입니다. 앞의 그림에서 본 0.59 V의 6분의 1도 되지 않습니다. 규격을 만족하는지와 함께 얼마나 남았는지를 적어 둡니다.

## 전체 코드와 모델의 범위

`line.py`는 표준 라이브러리만 씁니다. 배선 양 끝의 전압을 0.01 ns마다 계산하고, 파동이 이동하는 시간만큼 늦춰 반대쪽에 더합니다. 맨 위의 값을 자기 부품의 데이터시트 값으로 바꾸면 다른 조합에도 쓸 수 있습니다.

<details>
<summary>line.py 전체 보기</summary>

```python title="line.py"
#!/usr/bin/env python3
"""One wire from a CMOS output to a CMOS input. Units: V, ohm, ns, pF, cm."""
import math
import sys

VDD = 3.3
V_IL, V_IH = 0.3 * VDD, 0.7 * VDD   # W25Q32JV rev G, 9.4
Z0 = 102.0                          # 3M 3365 ribbon cable, unbalanced
NS_PER_CM = 1.47 / 30.48            # 3M 3365: 1.47 ns/ft
DRIVER = 20.0                       # assumed output resistance of the MCU pin
C_IN = 6.0                          # W25Q32JV maximum input capacitance
MIN_SLEW = 0.1                      # W25Q32JV tCLCH, V/ns
DT = 0.01


def edge(tr, start=0.0, rising=True):
    """Straight ramp whose 10-90 % time is tr."""
    ramp = tr / 0.8
    def v(t):
        x = min(1.0, max(0.0, (t - start) / ramp))
        return VDD * (x if rising else 1 - x)
    return v


def simulate(source, length, series=0.0, c=C_IN, t_end=60.0,
             driver=DRIVER, z0=Z0, at_input=0.0):
    """Voltage at the receiver pin, one sample every DT."""
    delay = max(1, round(length * NS_PER_CM / DT))
    rs = driver + series
    going = [0.0] * delay           # waves travelling to the receiver
    coming = [0.0] * delay          # waves travelling back to the driver
    g = 2 * c / 1000 / DT           # capacitor, trapezoidal rule
    r = z0 + at_input
    pin = i = 0.0
    out = []
    for k in range(int(t_end / DT)):
        slot = k % delay
        arrive, back = going[slot], coming[slot]
        v_out = (source(k * DT) * z0 + 2 * back * rs) / (rs + z0)
        going[slot] = v_out - back
        if c:
            old = g * pin + i
            pin = (2 * arrive / r + old) / (1 / r + g)
            i = g * pin - old
        else:
            pin, i = 2 * arrive, 0.0
        coming[slot] = pin + i * at_input - arrive
        out.append(pin)
    return out


def rises(v, threshold):
    """Times at which v crosses threshold upwards."""
    return [(k - 1 + (threshold - v[k - 1]) / (v[k] - v[k - 1])) * DT
            for k in range(1, len(v)) if v[k - 1] < threshold <= v[k]]


def judge(v):
    """Does any threshold between V_IL and V_IH see more than one rising edge?"""
    steps = [V_IL + n * 0.01 for n in range(round((V_IH - V_IL) / 0.01) + 1)]
    bad = [t for t in steps if len(rises(v, t)) > 1]
    if bad:
        return f"DOUBLE {min(bad):.2f}-{max(bad):.2f} V"
    band = rises(v, V_IH)[0] - rises(v, V_IL)[0]
    return "TOO SLOW" if (V_IH - V_IL) / band < MIN_SLEW else "ok"


def row(label, tr, **kw):
    v = simulate(edge(tr), t_end=60 + 2 * tr, **kw)
    top = v.index(max(v))
    print(f"{label:20s} peak {v[top]:4.2f}  dip {min(v[top:]):4.2f}  "
          f"V_IH at {rises(v, V_IH)[0]:5.1f} ns  {judge(v)}")


def change():
    for length in (5, 30):
        for tr in (6, 2.5):
            row(f"{length} cm, tr {tr} ns", length=length, tr=tr)


def rise():
    for tr in (100, 10, 6, 4, 2.5, 1.5):
        row(f"tr {tr} ns", length=30, tr=tr)


def length():
    for cm in (5, 10, 15, 20, 25, 30, 50):
        row(f"{cm} cm", length=cm, tr=2.5)


def limit(ohm=DRIVER):
    """AN-807 rule (0-100 % ramp >= 3 one-way delays) against the model."""
    for tr in (1.5, 2.5, 4, 6):
        rule = tr / 0.8 / 3 / NS_PER_CM
        cm = 5
        while judge(simulate(edge(tr), length=cm, driver=float(ohm))) == "ok":
            cm += 1
        print(f"tr {tr:3} ns: rule {rule:4.1f} cm, first double edge at {cm} cm")


def series():
    for r in (0, 22, 47, 82, 150, 1000):
        row(f"series {r} ohm", length=30, tr=2.5, series=r)
    row("82 ohm at flash", length=30, tr=2.5, at_input=82)
    row("33 ohm, tr 4 ns", length=30, tr=4, series=33)


def load(tr=2.5):
    for c in (0, 6, 17, 50, 100):
        row(f"{c} pF", length=30, tr=float(tr), c=c)


def driver():
    for r in (10, 20, 30, 50):
        row(f"driver {r} ohm", length=30, tr=2.5, driver=r)


def spi_line(bits, half, tr, first):
    """Sum of ramps: bits[k] is the level from first + k * half onwards."""
    ramp, level, steps = tr / 0.8, 0, []
    for k, b in enumerate(bits):
        if b != level:
            steps.append((first + k * half, b - level))
            level = b
    def v(t):
        return VDD * sum(d * min(1.0, max(0.0, (t - t0) / ramp))
                         for t0, d in steps if t > t0)
    return v


def spi():
    """SPI mode 0, MSB first: what does the flash receive for 0x9F?"""
    byte = [int(b) for b in f"{0x9F:08b}"]
    sck = [0] + [1, 0] * 8
    mosi = [b for b in byte for _ in (0, 1)] + [0]
    for mhz, series_r, threshold in ((21, 0, 1.65), (21, 0, 2.2), (1, 0, 2.2),
                                     (21, 82, 2.2), (21, 0, 1.2), (42, 0, 1.65)):
        half = 500 / mhz
        kw = dict(length=30, series=series_r, t_end=17 * half + 20)
        clock = simulate(spi_line(sck, half, 2.5, 5), **kw)
        data = simulate(spi_line(mosi, half, 2.5, 5), **kw)
        edges = rises(clock, threshold)
        got = [int(data[round(t / DT)] >= threshold) for t in edges]
        first = int("".join(map(str, got[:8])), 2)
        print(f"{mhz:2d} MHz, series {series_r:2d} ohm, threshold {threshold:4.2f} V:"
              f" {len(edges):2d} clocks, first byte 0x{first:02X}")


def scope():
    """The same waveform after a Gaussian low-pass, tr = 0.35 / BW."""
    v = simulate(edge(2.5), length=30)
    print(f"{'at the pin':12s} peak {max(v):4.2f}  dip "
          f"{min(v[v.index(max(v)):]):4.2f}")
    v = [0.0] * round(12 / DT) + v      # quiet line before the edge
    for mhz in (500, 200, 100, 50):
        sigma = 350 / mhz / 2.563 / DT
        reach = int(4 * sigma)
        w = [math.exp(-0.5 * (n / sigma) ** 2) for n in range(-reach, reach + 1)]
        s = [sum(a * b for a, b in zip(w, v[k - reach:k + reach + 1])) / sum(w)
             for k in range(reach, len(v) - reach, 10)]
        top = s.index(max(s))
        print(f"{mhz:3d} MHz      peak {max(s):4.2f}  dip {min(s[top:]):4.2f}")


def wave(cm, tr, series_r):
    """t and V every 0.2 ns, for plotting."""
    v = simulate(edge(float(tr)), length=float(cm), series=float(series_r))
    for k in range(0, round(40 / DT), 20):
        print(f"{k * DT:.1f} {v[k]:.3f}")


if __name__ == "__main__":
    globals()[sys.argv[1]](*sys.argv[2:])
```

</details>

같은 회로를 회로 시뮬레이터 ngspice 44.2로도 풀어, 다섯 조건에서 `line.py`와 전압이 0.01 V 안으로 같았습니다. 식을 제대로 풀었다는 뜻이지, 보드와 같다는 뜻은 아닙니다.

<details>
<summary>ngspice 회로 파일과 비교표</summary>

```text title="line.cir"
* 20 ohm driver, 30 cm of 102 ohm ribbon cable, 6 pF input
.param series=0 c=6p tr=2.5n
Vs  src 0  PWL(0 0 {tr/0.8} 3.3)
Rs  src out {20+series}
T1  out 0 pin 0 Z0=102 TD=1.45n
Cin pin 0 {c}
.tran 10p 60n 0 10p
.control
run
meas tran peak MAX v(pin)
meas tran t_peak MAX_AT v(pin)
meas tran dip MIN v(pin) FROM=$&t_peak TO=60n
meas tran t_vih WHEN v(pin)=2.31 RISE=1
.endc
.end
```

```bash
ngspice -b line.cir 2>&1 | grep -E '^(peak|dip|t_vih) '
```

ngspice 44.2의 결과를 `line.py`와 나란히 놓으면 이렇습니다. 첫 줄이 위 파일 그대로이고, 나머지는 `.param`과 `TD`의 값을 바꾼 것입니다.

| 조건 | peak (ngspice / `line.py`) | dip | V_IH에 닿는 시각 |
|---|---|---|---|
| 30 cm, 2.5 ns | 5.347 / 5.35 V | 1.987 / 1.99 V | 3.34 / 3.3 ns |
| 30 cm, 6 ns | 3.678 / 3.68 V | 3.060 / 3.06 V | 5.13 / 5.1 ns |
| 5 cm, 2.5 ns | 3.600 / 3.60 V | 3.137 / 3.14 V | 2.20 / 2.2 ns |
| 30 cm, 2.5 ns, 82 Ω | 3.300 / 3.30 V | 3.300 / 3.30 V | 4.24 / 4.2 ns |
| 30 cm, 2.5 ns, 50 pF | 4.964 / 4.96 V | 2.459 / 2.46 V | 5.63 / 5.6 ns |

</details>

모델에 넣은 것과 뺀 것은 다음과 같습니다.

| 항목 | 이 글의 값 | 실제 보드에서는 |
|---|---|---|
| MCU 출력 | 20 Ω 저항과 직선 엣지 (가정) | 전류와 전압에 따라 저항이 달라짐 |
| 상승 시간 | DS8626의 10 pF 최대값 | 더 빠를 수 있음 |
| 배선 | 손실 없는 102 Ω 한 줄 | 커넥터와 기판에서 Z0가 바뀌고 손실이 있음 |
| flash 입력 | 6 pF 커패시터 | 정격을 넘으면 보호 다이오드가 전류를 흘려 덜 튈 수 있음 |
| 입력 회로 | 문턱을 넘으면 폭과 상관없이 셈 | 히스테리시스가 있거나 짧은 펄스에 둔하면 걸러 낼 수 있음 |
| 옆 신호 | 없음 | 함께 움직이는 선에서 잡음이 넘어옴 |

그래서 5.35 V나 21 cm 같은 숫자를 보드의 예측값으로 쓰지 않습니다. 믿을 것은 어느 값을 어느 쪽으로 바꾸면 나아지는지입니다.

## 정리

- 배선과 엣지는 따로 판단할 수 없습니다. 이 글의 계산에서 30 cm도, 2.5 ns도 혼자서는 괜찮았고 만났을 때 깨졌습니다.
- 통신 속도를 낮춰도 그대로인 고장은 배선 접촉과 SPI 모드를 확인한 뒤 엣지의 모양을 봅니다. 클록 선의 가짜 엣지는 1 MHz에서도 똑같이 생깁니다.
- 고치는 순서는 코드 한 줄(`OSPEEDR`), 배선 줄이기, 출력 옆의 직렬 저항입니다. 새 보드라면 클록에 저항 자리를 미리 둡니다.
- 느린 스코프와 긴 GND 선은 문제를 감추거나 만들어 냅니다. 파형을 믿기 전에 측정계의 상승 시간부터 계산합니다.

다음 편에서는 **클럭과 타이밍**을 다룹니다. 이 글은 클록이 한 번에 한 번으로 세어지는지를 봤고, 다음 글은 그 클록이 정확한 때에 오는지를 봅니다.

## 관련 항목

- [1-02: 클럭과 타이밍](/blog/embedded/modern-recipes/part1-02-clock-timing) — 다음 편. 배선 길이 차이로 생기는 skew와 setup/hold
- [1-03: GPIO 내부 구조](/blog/embedded/modern-recipes/part1-03-gpio-internals) — 출력 트랜지스터, 부하별 최대 주파수, 히스테리시스
- [1-05: SPI 하드웨어](/blog/embedded/modern-recipes/part1-05-spi-hardware) — 이 글의 MCU와 flash로 ID를 읽는 코드와 시간 예산
- [1-12: LVDS 차동 신호](/blog/embedded/modern-recipes/part1-12-lvds-differential) — 두 선의 차이로 보내고 받는 쪽에서 종단하는 더 빠른 방식
- [Performance Engineering 5-07: Bare-metal 프로파일링](/blog/embedded/performance-engineering/part5-07-baremetal-profiling) — 핀 토글을 실행 시간을 재는 데 쓰는 방법
- [10-10: 통신 프로토콜 분석](/blog/embedded/modern-recipes/part10-10-protocol-analyzer) — 로직 애널라이저로 볼 것과 스코프로 볼 것

## 1차 자료

- [ST DS8626](https://www.st.com/resource/en/datasheet/stm32f407vg.pdf) Rev 12: Table 49의 출력 전압, Table 50의 `OSPEEDR`별 주파수와 상승 시간, Table 55의 SPI 조건, 3.34절의 속도 설정입니다. HAL 상수와 주석은 [`stm32f4xx_hal_gpio.h`](https://github.com/STMicroelectronics/stm32f4xx-hal-driver/blob/v1.8.5/Inc/stm32f4xx_hal_gpio.h)에 있습니다.
- [Winbond W25Q32JV](https://www.winbond.com/resource-files/w25q32jv%20revg%2003272018%20plus.pdf) Rev G: 9.1절의 정격, 9.4절의 V_IL·V_IH와 입력 용량, 9.6절의 클록 기울기 tCLCH입니다.
- [TI SN74LVC04A](https://www.ti.com/lit/ds/symlink/sn74lvc04a.pdf) SCAS281T 6.1·6.3·6.7절과 [SN7404](https://www.ti.com/lit/ds/symlink/sn7404.pdf) SDLS029C: 잡음 여유 표의 값입니다.
- [3M 3365 리본 케이블](https://www.100y.com.tw/pdf_file/3365S.pdf) TS-0080-14(배포처 사본): GND-신호-GND 조건의 102 Ω과 1.47 ns/ft입니다.
- [TI AN-807](https://www.ti.com/lit/pdf/snla027) SNLA027B: 반사 계산, 직렬 종단의 장단점, 13절의 상승 시간과 이동 시간의 비 3:1~4:1입니다.
- [TI High-Speed Layout Guidelines](https://www.ti.com/lit/an/scaa082a/scaa082a.pdf) SCAA082A 1.3절: 기판 배선의 이동 시간과 반사 계수입니다.
- [Tektronix ABCs of Probes](https://xdevs.com/doc/Tektronix/abc_Probes.pdf) 60W-6053-8(사본): 상승 시간 식과 그 한계, 프로브 용량, 긴 GND 선의 링잉입니다.
