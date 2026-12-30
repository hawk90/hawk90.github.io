---
title: "I2C 하드웨어 분석 — Open-Drain·Clock Stretching·Arbitration"
slug: "embedded/modern-recipes/part1-06-i2c-hardware"
date: 2026-04-10T09:06:00
description: "센서 하나일 때 되던 400 kHz I2C가 센서를 더 달자 틀린 값을 읽거나 멈추는 이유를 파형으로 가려냅니다. 풀업과 버스 용량 계산, ACK·clock stretching·arbitration, SDA 고착 복구 코드를 실행되는 모델과 QEMU로 확인합니다."
series: "Modern Embedded Recipes"
seriesOrder: 6
tags: [recipes, i2c, hw-basics]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **I2C의 장치는 선을 0으로 당기거나 놓을 뿐, 1을 내보내지 못합니다.** 1은 풀업 저항이 만들고, 그래서 시간이 걸립니다. 센서를 더 달았을 때 나는 고장도, 여러 장치가 두 선을 나눠 쓰는 방법도 이 성질에서 나옵니다.

## 어떤 상황에서 쓰나

I2C(Inter-Integrated Circuit)는 센서, EEPROM, I/O 확장 칩처럼 빠르지 않아도 되는 부품 여러 개를 핀 두 개로 묶는 버스입니다. STM32F407 보드에 가속도 센서 MPU-6050을 하나 달았다고 합시다. 400 kHz로 센서의 ID 레지스터 `WHO_AM_I`를 읽으면 기대한 값 `0x68`이 나옵니다. 두 선의 풀업 저항은 다른 보드에서 쓰던 4.7 kΩ을 그대로 가져왔습니다.

제품에는 온도 센서도 필요해서 케이블로 하나를 더 달았습니다. 그러자 `WHO_AM_I`가 엉뚱한 값으로 읽힙니다. 케이블을 더 긴 것으로 바꾸니 아예 통신 오류가 납니다. 어느 날은 워치독이 MCU를 리셋한 뒤로 센서가 전혀 응답하지 않았고, 전원을 뽑았다 꽂고서야 살아났습니다. 펌웨어는 그대로였습니다.

이 글의 질문은 **선 위의 파형에서 무엇을 보면 이런 고장의 원인을 가를 수 있나**입니다. 답을 찾는 순서는 이렇습니다.

1. 값이 달라지는 사건을 작은 모델로 재현하고, 두 선이 어떻게 비트를 나르는지 봅니다.
2. 상승 시간으로 원인을 찾고 풀업 저항을 다시 고릅니다.
3. 선이 low에 멈추는 두 경우를 구분하고, 버스를 되살리는 C 코드를 실행합니다.
4. 여러 controller와 같은 주소의 센서가 버스를 나눠 쓸 때를 봅니다.

지금 고장을 찾는 중이라면 [증상에서 원인 찾기](#증상에서-원인-찾기) 표부터 봐도 됩니다. 실험에는 PC의 Python과 C 컴파일러만 있으면 되고, 맨 뒤의 한 절에서만 QEMU를 씁니다.

I2C를 이루는 역할은 둘입니다. 클록을 만들고 전송을 시작하는 쪽이 **controller**, 주소로 불려서 응답하는 쪽이 **target**입니다. 규격인 [UM10204](https://www.nxp.com/docs/en/user-guide/UM10204.pdf)가 Rev. 7.0(2021)에서 바꾼 이름이고, 그 전 문서와 많은 데이터시트에는 master와 slave로 나옵니다.

## 사건 재현: 같은 코드가 다른 값을 읽는다

실험에 쓰는 `i2c_model.py`는 두 선의 전압을 저항과 커패시터로 계산하고, 그 위에 controller와 target을 올린 모델입니다. 전체 코드는 [글 뒤의 실험 환경](#실험-환경-만들기)에 있습니다. 먼저 사건의 세 장면을 돌립니다.

```bash
python3 i2c_lab.py incident
```

```text
4700 ohm, 100 pF, tr  398 ns: 0x68
    S 11010000 A 01110101 A Sr 11010001 A 01101000 N P
4700 ohm, 250 pF, tr  996 ns: 0x3F
    S 11010000 A 01110101 A Sr 11010001 A 01111111 N P
4700 ohm, 300 pF, tr 1195 ns: lost arbitration at bit 7 of 0xD0
    S
```

첫 줄은 풀업 저항, 버스 용량, 상승 시간, 그리고 **controller가 읽은 값**입니다. 둘째 줄은 선에 물린 로직 애널라이저가 본 비트입니다. `S`는 전송의 시작(START), `P`는 끝(STOP), `A`와 `N`은 바이트를 받았다는 응답(ACK)과 그 반대(NACK), `Sr`는 끝내지 않고 다시 시작했다는 표시(repeated START)입니다.

도입의 이야기가 그대로 나왔습니다. 100 pF에서는 맞는 값을, 250 pF에서는 `0x3F`를 읽었고, 300 pF에서는 첫 비트에서 포기했습니다. 바뀐 것은 버스 용량뿐입니다. 100, 250, 300 pF는 이 실험을 위해 고른 값이고, 실제 용량은 보드와 케이블마다 다릅니다. 모델의 START, STOP, ACK과 전압 기준은 규격을 따랐고, 배선은 저항 하나와 용량 하나로, 입력은 규격이 허용하는 가장 나쁜 경우로 단순하게 두었습니다. 그래서 `0x3F`라는 값이나 실패하는 용량은 보드마다 달라집니다. 전체 구분은 [실험 환경](#실험-환경-만들기)의 표에 있습니다.

눈여겨볼 곳은 가운데 줄입니다. 모든 바이트에 `A`가 붙어 있어 통신은 성공한 것처럼 보이는데 값만 틀렸습니다. **ACK은 바이트를 받았다는 뜻이지, 값이 맞다는 뜻이 아닙니다.** 이제 비트가 어떻게 전달되는지부터 봅니다.

### 1) 1은 풀업이 만든다: open-drain

두 선의 이름은 데이터를 나르는 SDA(Serial Data)와 클록을 나르는 SCL(Serial Clock)입니다. controller는 두 선에 스위치 하나씩으로 연결됩니다. target은 모두 SDA에 스위치가 있고, SCL에는 뒤에서 볼 clock stretching을 하는 target만 있습니다. 스위치를 닫으면 선이 GND로 내려가고, 열면 손을 뗍니다. 이런 출력을 open-drain이라고 합니다. GPIO 안의 회로는 [1-03](/blog/embedded/modern-recipes/part1-03-gpio-internals)에서 봤습니다.

![VDD에서 풀업 저항 두 개가 SDA와 SCL로 내려오고, controller와 두 target이 각각 두 선에 GND로 가는 스위치로 연결된 회로. 선과 GND 사이에는 버스 용량 Cb가 점선으로 그려져 있다](/images/blog/modern-recipes/diagrams/part1-06-i2c-circuit.svg)

그림에는 두 target의 SCL 스위치까지 그렸습니다. VDD로 가는 스위치는 어디에도 없습니다. 1을 만드는 것은 풀업 저항 Rp입니다. 모두가 손을 떼면 선이 1로 올라가고, 하나라도 당기면 0입니다. 단추가 여러 개 달린 초인종과 같습니다. 하나라도 누르고 있으면 울리고(0), 모두 손을 떼야 조용해집니다(1). 논리로 쓰면 모든 출력의 AND라서 wired-AND라고 부릅니다.

두 장치가 동시에 다른 값을 내도 전류가 충돌하지 않는 것이 이 구조의 장점입니다. 대신 0에서 1로 가는 길이 느립니다. 점선으로 그린 Cb는 부품이 아니라 배선, 커넥터, 핀에 저절로 생기는 용량입니다. 선을 놓으면 저항을 거쳐 이 용량이 충전될 때까지 기다려야 합니다. 장치를 더 달수록 Cb가 커집니다.

### 2) 한 바이트의 모양: START, ACK, STOP

아래 그림은 주소 `0x68`에 쓰기를 알리는 첫 바이트입니다. 위쪽 SDA가 어느 때 바뀌는지를 SCL과 견주어 봅니다.

![START 뒤에 주소 1101000과 쓰기 비트 0이 SDA에 차례로 나가고, 아홉째 클록에서 target이 SDA를 0으로 당겨 ACK을 보낸 뒤 STOP으로 끝나는 파형. SDA는 SCL이 low일 때만 바뀐다](/images/blog/modern-recipes/diagrams/part1-06-i2c-frame.svg)

- **데이터 비트**: SDA는 SCL이 low인 동안에만 바뀌고, SCL이 high인 동안에는 가만히 있습니다. 받는 쪽은 SCL이 high일 때 읽습니다.
- **START**: SCL이 high인데 SDA가 1에서 0으로 떨어집니다. 규칙을 일부러 어긴 모양이라 데이터와 헷갈리지 않습니다.
- **STOP**: SCL이 high인데 SDA가 0에서 1로 올라갑니다.
- **ACK**: 보내는 쪽이 아홉째 클록에서 SDA를 놓고, 받는 쪽이 0으로 당깁니다. 아무도 당기지 않아 1로 남으면 NACK입니다.

주소는 7비트이고, 여덟째 비트가 방향입니다. 쓰기는 0, 읽기는 1입니다. 그래서 `0x68`을 왼쪽으로 한 칸 밀고 방향을 붙이면 선 위의 바이트는 쓰기 `0xD0`(`11010000`), 읽기 `0xD1`(`11010001`)이 됩니다. 애널라이저 출력의 첫 바이트가 `0x68`이 아니라 `11010000`인 이유입니다.

이제 100 pF의 출력을 읽을 수 있습니다. `0xD0`으로 센서를 부르고, `01110101`(`0x75`, `WHO_AM_I`의 번호)을 쓰고, STOP 없이 다시 시작해 `0xD1`로 읽기를 요청합니다. 센서가 `01101000`, 곧 `0x68`을 보냅니다. 마지막 `N`은 오류가 아닙니다. 읽을 때는 controller가 받는 쪽이고, 더 필요 없으면 마지막 바이트에 NACK을 냅니다. 그래야 target이 SDA를 놓아 STOP을 만들 수 있습니다.

NACK이 나오는 까닭은 그래서 자리에 따라 다릅니다(UM10204 3.1.6절).

| NACK이 나온 자리 | 뜻 |
|---|---|
| 주소 바이트 뒤 | 그 주소의 장치가 없거나, 있어도 바빠서 응답하지 못함 |
| 쓴 데이터 바이트 뒤 | target이 모르는 명령이거나 더 받을 수 없음 |
| 읽은 마지막 바이트 뒤 | controller가 전송을 끝내겠다고 알림. 정상 |

여기서 주의할 점이 있습니다. MPU-6050의 `WHO_AM_I`는 7비트 주소의 위 6비트만 담습니다. 주소 핀 AD0를 high로 묶어 주소가 `0x69`가 되어도 값은 `0x68`입니다([레지스터 맵](https://invensense.tdk.com/wp-content/uploads/2015/02/MPU-6000-Register-Map1.pdf) Rev. 4.2, 4.32절). 주소 확인용으로 쓰면 틀립니다.

### 3) 느린 상승이 비트를 바꾼다

틀린 값 `0x3F`가 나온 순간을 확대해 봅니다. 센서가 `01101000`을 보내는 중이고, 첫 비트 0 다음의 1이 나갈 차례입니다. 파란 SDA가 얼마나 올라왔을 때 빨간 선을 만나는지 봅니다.

![100 pF에서는 SCL이 30 %를 넘을 때 SDA가 88 %까지 올라 있어 1로 읽히고, 250 pF에서는 64 %라 70 % 기준에 못 미쳐 0으로 읽히는 두 파형](/images/blog/modern-recipes/diagrams/part1-06-i2c-rise.svg)

I2C 입력은 전원 전압의 30 % 이하를 0, 70 % 이상을 1로 읽기로 약속했습니다. 그 사이는 어느 쪽으로 읽어도 규격 위반이 아닙니다. 모델은 가장 까다로운 경우를 가정합니다. SCL은 30 %만 넘어도 high로 보고, SDA는 70 %가 되어야 1로 보는 입력입니다. 250 pF에서는 SCL이 먼저 움직여서, 아직 64 %인 SDA를 0으로 읽었습니다.

그 뒤의 비트까지 틀린 이유는 STOP의 정의에 있습니다. SCL이 high로 보이는 동안 SDA가 뒤늦게 70 %를 넘었으니, 이 센서에게는 STOP으로 보입니다. 모델의 센서는 전송을 끝내고 SDA를 놓았고, controller는 남은 비트를 모두 1로 읽어 `00111111`이 되었습니다. 로직 애널라이저는 50 %에서 판정하므로 첫 1을 제대로 읽어 `01111111`을 보였습니다. **MCU와 애널라이저가 다른 값을 읽으면 0과 1 사이의 전압을 의심합니다.** 전압은 오실로스코프로 봅니다([10-10](/blog/embedded/modern-recipes/part10-10-protocol-analyzer)).

300 pF에서는 더 일찍 실패합니다. controller가 주소의 첫 비트 1을 내려고 SDA를 놓았는데, 읽어 보니 0이었습니다. 여러 controller가 버스를 다툴 때 1을 냈는데 0이 보이면 진 것으로 보고 물러나는데, 이것을 arbitration에서 졌다(lost arbitration)고 합니다([뒤에서](#arbitration-0을-낸-쪽이-이긴다) 다룹니다). 다른 controller가 당긴 것과 느린 상승을 구별할 수 없으니 같은 오류로 끝났습니다. STM32F407에서 이 오류는 상태 레지스터 `SR1`의 `ARLO` 비트입니다. controller가 하나뿐인 보드에서 이 오류가 나면 상승 시간을 먼저 봅니다.

언제 실패하는지는 식 하나로 정리됩니다. SDA와 SCL은 같은 모양으로 올라가므로, SDA가 먼저 출발한 만큼의 여유 안에 30 %에서 70 %까지 가는 시간이 들어가야 합니다. 이 시간이 **상승 시간(rise time)** t_r입니다. 모델의 SCL low는 규격 최소인 1.3 µs이고 센서는 SCL이 떨어진 지 0.47 µs 뒤에 SDA를 놓으므로, t_r이 약 1.3 − 0.47 = 0.83 µs를 넘으면 읽기가 깨집니다. controller는 0.3 µs 뒤에 놓아 여유가 1.0 µs이므로, 주소는 더 느린 300 pF에서야 깨졌습니다.

풀업과 용량을 바꿔 가며 확인합니다. `*`는 규격의 상한 300 ns를 넘은 조합입니다. `strict`는 앞에서 가정한 가장 까다로운 입력, `middle`은 두 선을 모두 50 %에서 판정하는 입력, `no-wait`는 `middle`과 같은 입력이지만 SCL이 올라왔는지 보지 않고 정해진 시간대로만 움직이는 controller입니다.

```bash
python3 i2c_lab.py sweep
```

```text
Rp     Cb      tr       strict   middle   no-wait
4700    50 pF   199 ns   0x68     0x68     0x68
4700   100 pF   398 ns*  0x68     0x68     0x68
4700   200 pF   796 ns*  0x68     0x68     error
4700   250 pF   996 ns*  0x3F     0x68     error
4700   300 pF  1195 ns*  error    0x68     error
4700   400 pF  1593 ns*  error    0x68     error
2200    50 pF    93 ns   0x68     0x68     0x68
2200   100 pF   186 ns   0x68     0x68     0x68
2200   200 pF   373 ns*  0x68     0x68     0x68
2200   250 pF   466 ns*  0x68     0x68     0x68
2200   300 pF   559 ns*  0x68     0x68     0x68
2200   400 pF   746 ns*  0x68     0x68     0x68
1000    50 pF    42 ns   0x68     0x68     0x68
1000   100 pF    85 ns   0x68     0x68     0x68
1000   200 pF   169 ns   0x68     0x68     0x68
1000   250 pF   212 ns   0x68     0x68     0x68
1000   300 pF   254 ns   0x68     0x68     0x68
1000   400 pF   339 ns*  0x68     0x68     0x68
```

세 열은 같은 버스를 다르게 읽은 결과입니다.

- `strict`는 996 ns부터 틀립니다.
- `middle`은 모든 조합에서 맞게 읽습니다.
- `no-wait`는 입력이 관대해도 796 ns부터 오류가 납니다. 풀업이 약하면 SCL이 high에 닿기 전에 다음 동작으로 넘어가서, START나 클록이 센서에게 보이지 않습니다.

그래서 **규격을 벗어난 버스도 칩에 따라 잘 돌 수 있습니다.** 도입의 첫 보드가 그랬습니다. 4.7 kΩ과 100 pF의 상승 시간은 398 ns로, 센서가 하나일 때 이미 상한을 넘어 있었습니다. 센서를 더 달면서 남은 여유가 사라졌을 뿐입니다. 어느 칩이 `middle`이고 어느 칩이 `strict`인지 데이터시트는 알려 주지 않습니다. 약속된 것은 30 %와 70 %뿐이니, 상승 시간을 규격 안에 넣는 것이 답입니다.

### 4) 풀업 저항 계산

풀업에는 양쪽에 한계가 있습니다. 크면 상승이 느리고, 작으면 장치가 선을 충분히 끌어내리지 못합니다. UM10204 7.1절의 두 식이 이 범위를 정합니다. 0.8473은 30 %에서 70 %까지 충전하는 데 걸리는 시간 상수의 배수 ln(0.7 / 0.3)입니다. V_OL은 장치가 0을 낼 때의 최대 전압, I_OL은 그때 끌 수 있는 전류입니다.

```text
Rp(min) = (VDD - V_OL) / I_OL  = (3.3 V - 0.4 V) / 3 mA      =  967 ohm
Rp(max) = t_r / (0.8473 x Cb)  = 300 ns / (0.8473 x 250 pF)  = 1416 ohm
```

최솟값은 VDD가 정합니다. 장치가 3 mA를 끌면서 low를 0.4 V 이하로 지키면 되기 때문입니다. 최댓값은 Cb와 속도가 정합니다. 케이블을 단 250 pF 버스라면 0.97~1.42 kΩ이고, 1.2 kΩ을 고를 수 있습니다. 300 pF에서는 최댓값이 1.18 kΩ으로 내려와 1.0 kΩ이 들어갑니다. 바꿔 달고 사건을 다시 돌립니다.

```bash
python3 i2c_lab.py fixed
```

```text
1200 ohm, 250 pF, tr  254 ns: 0x68
    S 11010000 A 01110101 A Sr 11010001 A 01101000 N P
1000 ohm, 300 pF, tr  254 ns: 0x68
    S 11010000 A 01110101 A Sr 11010001 A 01101000 N P
```

자주 쓰는 값을 두 용량에서 비교하면 다음과 같습니다. 마지막 열은 0을 보내는 동안 저항에 흐르는 전류이고, 배터리 제품에서는 이 값도 봅니다.

| 풀업 | t_r, 100 pF | t_r, 250 pF | 400 kHz에 쓸 수 있는 곳 | low일 때 전류 |
|---:|---:|---:|---|---:|
| 1 kΩ | 85 ns | 212 ns | 둘 다 | 2.9 mA |
| 2.2 kΩ | 186 ns | 466 ns | 100 pF만 | 1.3 mA |
| 4.7 kΩ | 398 ns | 996 ns | 없음. 100 kHz에는 둘 다 가능하지만 250 pF는 여유가 없음 | 0.62 mA |
| 10 kΩ | 847 ns | 2118 ns | 없음. 100 kHz에는 100 pF만 | 0.29 mA |

Cb는 설계 때는 어림하고 보드에서 확인합니다. 핀 하나의 용량이 최대 10 pF이므로 장치 열 개면 핀만으로 100 pF까지 갈 수 있고, 배선과 케이블이 더해집니다. 조립한 보드에서는 오실로스코프로 t_r을 재는 쪽이 확실합니다. 프로브의 용량도 버스에 더해진다는 점만 기억합니다. Cb별 전체 범위는 [1-03의 계산표](/blog/embedded/modern-recipes/part1-03-gpio-internals#측정--비교)에 있습니다.

> ⚠️ 내부 풀업으로 대신하지 않습니다. STM32F407의 내부 풀업은 30~50 kΩ이라(PA10과 PB12 제외, DS8626 Rev 12 Table 48), 가장 작은 30 kΩ에 50 pF만 걸려도 t_r이 1271 ns입니다. 100 kHz의 상한 1000 ns도 넘습니다. 풀업을 아예 빠뜨린 보드에서 내부 풀업을 켜면 가끔 되는 것처럼 보여 원인을 더 찾기 어렵습니다.

속도를 낮추는 것도 방법입니다. 상한이 속도마다 다르기 때문입니다.

| 모드 | 최대 속도 | t_r 최대 | Cb 최대 | 끌어야 하는 전류 (V_OL 0.4 V) |
|---|---:|---:|---:|---:|
| Standard-mode (Sm) | 100 kbit/s | 1000 ns | 400 pF | 3 mA |
| Fast-mode (Fm) | 400 kbit/s | 300 ns | 400 pF | 3 mA |
| Fast-mode Plus (Fm+) | 1 Mbit/s | 120 ns | 550 pF | 20 mA |

t_r과 Cb는 UM10204 Table 11, 전류는 Table 10의 값입니다. 3.4 Mbit/s의 High-speed mode는 controller가 정해진 코드를 먼저 보내야 들어가고, 5 Mbit/s 단방향인 Ultra Fast-mode는 풀업 대신 push-pull로 구동합니다. 둘 다 위 계산을 그대로 쓸 수 없습니다.

Fm에서 Cb가 400 pF에 가까워지면 Rp의 최댓값이 최솟값보다 작아져, 0.4 V에서 3 mA를 끄는 장치로는 맞는 저항이 없습니다. 그때는 속도를 낮추거나, 더 큰 전류를 끌 수 있는 Fm+ 장치를 쓰거나, PCA9517 같은 버퍼로 버스를 나눕니다(UM10204 7.2절).

## 선이 low에 멈췄을 때

상승 시간을 고치면 값은 맞습니다. 남은 것은 버스가 멈추는 고장입니다. 파형에서 먼저 볼 것은 하나입니다. **SCL이 low인가, SDA가 low인가.** SCL이 low면 누군가 기다려 달라는 중이거나 고장 난 것이고, SCL은 high인데 SDA만 low면 target이 전송 도중에 버려졌을 가능성이 큽니다.

### SCL이 low: clock stretching

측정이 끝나야 값을 줄 수 있는 센서가 있습니다. 아직 준비가 안 됐는데 controller가 클록을 재촉하면 어떻게 할까요. target은 SCL을 직접 당겨 시간을 벌 수 있습니다. 이것이 clock stretching입니다.

![controller가 SCL을 놓은 뒤에도 target이 SCL을 low로 잡고 있어 선 위의 SCL은 low에 머물고, target이 놓은 뒤에야 high가 되어 controller가 그때부터 high 시간을 세는 타이밍 그림](/images/blog/modern-recipes/diagrams/part1-06-i2c-stretch.svg)

wired-AND이므로 controller가 손을 떼도 target이 당기면 SCL은 low입니다. 그래서 controller는 **SCL을 놓은 뒤에 선을 다시 읽어야** 합니다. 놓은 시각이 아니라 올라온 시각부터 high 시간을 셉니다. 센서가 읽기 직전에 50 µs를 붙잡게 하고, 세 가지 controller로 읽어 봅니다.

```bash
python3 i2c_lab.py stretch
```

```text
waits for SCL      0x68           SDA left high
fixed timing       0x00           SDA left low
gives up at 20 us  SCL stuck low  SDA left low
```

기다린 controller만 맞는 값을 읽었습니다. 정해진 시간대로 움직인 controller는 클록 여덟 개를 냈다고 믿지만, 선 위의 SCL은 계속 low였습니다. 센서는 클록을 하나도 보지 못했고, controller는 0만 여덟 번 읽었습니다. 오류도 없이 `0x00`이 나와서 더 위험합니다.

셋째 줄은 20 µs만 기다리고 포기한 경우입니다. 무한정 기다리지 않는 것은 옳지만, 뒤처리가 없으면 다음 문제가 생깁니다. 센서는 준비를 마치고 첫 비트 0을 내보낸 채 다음 클록을 기다립니다. 그래서 **실패한 두 경우 모두 SDA가 low로 남았습니다.** 제한 시간을 넘기면 오류만 돌려주지 말고 버스까지 풀어야 합니다.

I2C 규격은 얼마나 오래 붙잡아도 되는지 정하지 않습니다. I2C 하드웨어를 바탕으로 하는 SMBus(System Management Bus)는 35 ms로 제한합니다(UM10204 4.2.2절). 제한 시간은 버스에 달린 센서의 데이터시트에서 가장 긴 변환 시간을 찾아 그보다 길게 잡습니다. 모든 target이 이 기능을 쓰지는 않고, SCL을 당길 회로가 없는 것이 더 많습니다(3.1.9절).

### SDA가 low: 버려진 target

워치독이 MCU를 리셋한 사건으로 돌아갑니다. 리셋은 MCU에만 걸리고 센서는 전원이 그대로입니다. 센서가 비트 0을 내보내던 중이었다면, 다음 클록이 올 때까지 SDA를 계속 당기고 있습니다. 신호를 받을 때마다 카드를 한 장씩 넘겨 보여 주던 사람이, 신호가 끊기자 카드 한 장을 든 채 서 있는 셈입니다.

다시 켜진 MCU는 START를 만들 수 없습니다. START는 SDA가 1에서 0으로 떨어지는 것인데 이미 0이기 때문입니다. STOP도 SDA를 올려야 하니 만들 수 없습니다. 전원을 뽑아야 살아난 이유입니다.

UM10204 3.1.16절의 처방은 클록입니다. SDA가 low로 묶이면 controller가 클록 아홉 개를 보내고, 그 안에 target이 SDA를 놓아야 합니다. 센서에게 남은 비트를 마저 내보내게 하면, 1을 보낼 차례나 ACK 자리에서 SDA를 놓게 됩니다. 이때 STOP을 끼워 넣습니다.

### 버스를 되살리는 코드

복구는 I2C 주변장치가 아니라 GPIO로 합니다. 주변장치는 정해진 순서의 전송만 만들 뿐 클록만 따로 내지 못하기 때문입니다. 핀을 만지는 일은 함수 포인터로 떼어 냈습니다. 그러면 같은 파일을 보드, PC의 모델, QEMU에서 그대로 쓸 수 있습니다.

```c title="i2c_recover.h"
#include <stdbool.h>

/* level true = let go of the line (the pull-up raises it), false = pull low */
struct i2c_pins {
    void (*set_scl)(bool level);
    void (*set_sda)(bool level);
    bool (*get_scl)(void);
    bool (*get_sda)(void);
    void (*delay_us)(unsigned us);
};

enum i2c_bus_state { I2C_BUS_FREE, I2C_SCL_STUCK, I2C_SDA_STUCK };

bool i2c_raise_scl(const struct i2c_pins *p);
enum i2c_bus_state i2c_recover(const struct i2c_pins *p);
```

`i2c_recover()`에서 볼 것은 세 가지입니다. SCL을 놓을 때마다 실제로 올라왔는지 확인하고, SDA가 low일 때만 클록을 내고, 클록마다 한 번씩 STOP을 시도합니다.

```c title="i2c_recover.c"
#include "i2c_recover.h"

#define SCL_LIMIT_US 1000       /* our policy; UM10204 sets no limit */
#define HALF_US      5          /* Standard-mode tLOW, tHIGH, tSU;STO */
#define MAX_CLOCKS   9          /* UM10204 3.1.16 */

bool i2c_raise_scl(const struct i2c_pins *p)
{
    p->set_scl(true);
    for (unsigned us = 0; us < SCL_LIMIT_US; us++) {
        if (p->get_scl())
            return true;
        p->delay_us(1);
    }
    return false;
}

enum i2c_bus_state i2c_recover(const struct i2c_pins *p)
{
    p->set_sda(true);
    if (!i2c_raise_scl(p))
        return I2C_SCL_STUCK;
    p->delay_us(HALF_US);
    if (p->get_sda())
        return I2C_BUS_FREE;        /* no clock: it could complete a half-sent byte */

    for (int i = 0; i < MAX_CLOCKS; i++) {
        p->set_scl(false);
        p->delay_us(HALF_US);
        p->set_sda(false);          /* SCL is low, so this is not a START */
        p->delay_us(HALF_US);
        if (!i2c_raise_scl(p)) {
            p->set_sda(true);
            return I2C_SCL_STUCK;
        }
        p->delay_us(HALF_US);
        p->set_sda(true);           /* a STOP, if the target lets go */
        p->delay_us(HALF_US);
        if (p->get_sda())
            return I2C_BUS_FREE;
    }
    return I2C_SDA_STUCK;
}
```

순서에는 이유가 있습니다. SDA는 SCL이 low일 때 내립니다. SCL이 high일 때 내리면 STOP을 만들려다 START를 만들게 됩니다. 그런 다음 SCL을 올리고 SDA를 놓으면, target이 당기고 있지 않을 때만 SDA가 올라가 STOP이 됩니다. 올라가지 않았으면 target에 보낼 0이 더 남은 것이므로 다음 클록으로 갑니다.

이 함수를 부르기 전에 지킬 조건은 세 가지입니다.

- **핀은 open-drain입니다.** push-pull로 1을 내보내면, target이 0으로 당기는 순간 두 출력이 맞붙어 큰 전류가 흐릅니다.
- **외부 풀업이 있습니다.** `set_scl(true)`는 손을 떼는 것이라, 풀업이 없으면 선이 올라가지 않습니다.
- **controller가 하나입니다.** 다른 controller가 쓰는 버스에 이 클록을 넣으면 그쪽 전송이 깨집니다.

부르는 때는 두 번입니다. 부팅할 때 I2C를 초기화하기 전, 그리고 전송이 제한 시간을 넘겼을 때입니다. STM32F407에서는 이 순서를 지킵니다.

1. `CR1`의 `PE`를 0으로 만들어 I2C 주변장치를 끕니다.
2. 두 핀의 `ODR`을 1로 씁니다. 초기값 0인 채로 출력으로 바꾸면 MCU가 선을 low로 잡습니다.
3. 핀을 open-drain 출력으로 바꾸고 `i2c_recover()`를 부릅니다.
4. `I2C_BUS_FREE`일 때만 핀을 I2C 기능(AF4)으로 되돌리고, `SWRST`로 주변장치를 초기화한 뒤 전송을 처음부터 다시 합니다.

Python의 `ctypes`로 이 C 코드를 모델에 연결해, 읽기와 쓰기 도중에 리셋을 걸어 봅니다. 마지막 두 줄은 고장 난 칩이 선을 영영 놓지 않는 경우입니다.

```bash
cc -std=c11 -O2 -Wall -Wextra -shared -fPIC -o i2c_recover.so i2c_recover.c
python3 i2c_lab.py reset
```

```text
reset during a read : SCL 1 SDA 0
  read again        : SDA stuck low, cannot send START
  i2c_recover       : I2C_BUS_FREE
  read again        : 0x68
reset during a write: nine blind clocks: SDA high, reg 0x6B <- 0xFF
reset during a write: i2c_recover: I2C_BUS_FREE, nothing written
SDA shorted to GND : I2C_SDA_STUCK after 194 us
SCL shorted to GND : I2C_SCL_STUCK after 1000 us
```

읽기 도중의 리셋은 사건 그대로입니다. SCL은 high, SDA는 low이고 다시 읽으려 해도 START를 만들지 못합니다. 복구한 뒤에는 `0x68`이 나왔습니다.

선이 GND에 붙은 두 경우는 각각 다른 값으로 끝납니다. 소프트웨어로 풀 수 없으니 센서의 리셋 핀을 쓰거나 전원을 껐다 켭니다. SCL 쪽은 규격도 클록이 아니라 하드웨어 리셋을 먼저 권합니다. 1000 µs는 이 코드가 정한 값입니다. clock stretching을 더 오래 하는 센서라면 정상인데도 `I2C_SCL_STUCK`이 나오므로, 데이터시트의 최대 시간보다 길게 늘립니다.

같은 C 파일을 QEMU의 온도 센서 TMP105에도 돌렸습니다. 읽기 도중에 버려져 SDA를 잡고 있던 센서가 풀렸고, 다시 읽은 값도 맞았습니다([실행 방법](#같은-c-코드를-qemu의-센서에-돌려-보기)).

### 클록 아홉 개만 보내면 안 되는 이유

위 출력의 `nine blind clocks` 줄을 봅니다. SDA를 놓은 채 클록 아홉 개를 보내고 끝에 STOP을 한 번 내는 방식으로, 규격의 문장을 글자 그대로 옮긴 것입니다. SDA는 풀렸지만 센서의 `0x6B` 레지스터에 `0xFF`가 써졌습니다.

리셋 순간에 센서는 레지스터 번호 `0x6B`를 받고 ACK을 보내던 중이었습니다. 첫 클록이 ACK을 끝내고, 이어진 클록들은 SDA가 놓여 있으니 1, 1, 1로 읽힙니다. 센서에게는 평범한 데이터 바이트 `0xFF`입니다. MPU-6050의 `0x6B`는 전원 관리 레지스터이고 bit 7은 모든 설정을 초기값으로 되돌리는 비트입니다. 버스는 살렸는데 센서 설정이 사라집니다.

클록마다 STOP을 시도하면 바이트가 완성되기 전에 전송이 끝나 아무것도 써지지 않습니다. Linux의 [`i2c_generic_scl_recovery()`](https://github.com/torvalds/linux/blob/v6.12/drivers/i2c/i2c-core-base.c#L223)도 SDA를 움직일 수 있는 드라이버라면 같은 이유로 클록마다 STOP을 만듭니다.

함수 앞쪽에서 SDA가 high이면 클록 없이 끝내는 것도 같은 이유입니다. 센서가 데이터 비트 일곱 개를 받고 SCL이 low인 순간에 리셋됐다고 합시다. 핀이 풀리면 SCL이 저절로 올라가 마지막 비트가 1로 들어가고, 여기에 클록을 하나만 더 내면 바이트가 완성되어 레지스터에 써집니다. SDA가 high라면 클록이 필요 없습니다. 모든 장치는 START를 받으면 하던 일을 버리고 처음으로 돌아가야 하기 때문입니다(3.1.10절 주 4).

리셋은 언제든 걸릴 수 있으니, 모든 클록의 SCL high와 low에서 한 번씩 리셋해 봅니다. `0xFE`를 쓰는 전송을 넣은 것은 마지막 비트가 1로 바뀌면 `0xFF`가 되어 눈에 띄기 때문입니다.

```bash
python3 i2c_lab.py everywhere
```

```text
reading 0x68: 75 reset points, all recovered, at most 3 clocks
reading 0x00: 75 reset points, all recovered, at most 9 clocks
writing 0xFE: 55 reset points, all recovered, at most 1 clocks
writing 0x00: 55 reset points, all recovered, at most 1 clocks
```

모든 자리에서 버스가 풀렸고, 의도하지 않은 값은 하나도 써지지 않았습니다. 가장 오래 걸린 것은 `0x00`을 읽던 경우입니다. 센서가 0을 여덟 번 내보내는 동안에는 SDA가 올라오지 않아, ACK 자리인 아홉째 클록에서야 STOP이 만들어졌습니다. 규격이 클록을 아홉 개로 정한 까닭이 여기서 보입니다.

## 버스를 나눠 쓸 때

지금까지는 controller가 하나였습니다. MCU 두 개가 같은 센서를 읽거나, 같은 센서를 두 개 달면 새 문제가 생깁니다. 여기서도 답은 wired-AND에서 나옵니다.

### Arbitration: 0을 낸 쪽이 이긴다

두 controller가 빈 버스를 보고 거의 동시에 START를 냈습니다. 심판은 없습니다. 대신 각자 비트를 내보낸 뒤 선을 읽어, **1을 냈는데 0이 보이면 물러납니다.** A는 `0x68`의 센서를 읽고, B는 `0x48`의 온도 센서에 쓰려는 참입니다.

```bash
python3 i2c_lab.py arbiter
```

```text
bus: S 10010000 A 00000001 A 01100000 A P
A  : lost arbitration at bit 6 of 0xD0
B  : done, reg 0x01 <- 0x60
A retries: 0x68
```

A의 첫 바이트는 `11010000`, B는 `10010000`입니다. bit 7은 둘 다 1이라 서로를 모릅니다. bit 6에서 A는 1, B는 0을 냈고 선은 0이 되었습니다. A는 자기가 낸 값과 달라 물러났고, B는 누가 있었는지도 모른 채 끝까지 갔습니다. 선에 남은 기록이 B의 전송 그대로이니 잃어버린 정보가 없습니다. 두 controller가 끝까지 같은 비트를 내면 지는 쪽이 없고, 둘 다 전송을 정상으로 마칩니다(3.1.8절).

두 controller의 속도가 달라도 됩니다. 이 실험에서 B의 SCL low는 A보다 0.2 µs 깁니다. 먼저 손을 뗀 쪽이 SCL이 올라올 때까지 기다리므로 클록이 느린 쪽에 맞춰집니다. clock stretching과 같은 원리입니다.

진 쪽은 버스가 빌 때까지 기다렸다가 처음부터 다시 보내야 합니다. 드라이버가 이 오류를 재시도하지 않으면 드물게 통신이 하나씩 빠집니다. controller가 하나인 버스에는 arbitration이 필요 없습니다(UM10204 3.1.8절).

### Repeated START: 버스를 놓지 않고 방향을 바꾼다

레지스터를 읽을 때는 번호를 쓰고 방향을 바꿔 읽습니다. 그 사이에 STOP을 넣으면 버스가 비어, 다른 controller가 끼어들 수 있습니다. 그 controller가 같은 센서의 다른 레지스터를 고르면 엉뚱한 값을 읽게 됩니다. STOP 없이 START를 다시 내면 버스는 계속 바쁜 상태로 남습니다(3.1.4절). 앞의 출력에서 `Sr`가 이 자리입니다. controller가 하나여도 이 방식을 쓰면 나중에 하나가 늘어도 코드를 고치지 않습니다.

### 같은 주소의 센서 둘

같은 주소의 센서를 두 개 달면 둘 다 자기를 부른 줄 알고 응답합니다. ACK은 둘이 함께 당겨도 0이라 정상으로 보입니다. 읽는 값에서 문제가 드러납니다.

```bash
python3 i2c_lab.py clash
```

```text
sensors send 0x6C and 0x59, controller reads 0x48
```

두 값의 비트 AND가 읽혔습니다. 오류는 없고 값만 이상합니다. 하나를 떼어 값이 돌아왔다는 것만으로는 이 경우라고 할 수 없습니다. 용량도 함께 줄기 때문입니다. 상승 시간이 규격 안인데도 값이 섞이고 두 센서의 7비트 주소가 같다면 주소 충돌입니다. MPU-6050은 AD0 핀을 하나는 low, 하나는 high로 묶어 `0x68`과 `0x69`로 나눕니다. 주소 핀이 없는 센서라면 다른 I2C 버스로 옮기거나 PCA9546A 같은 스위치로 한 번에 하나씩 연결합니다.

## STM32F407의 레지스터로 옮기면

실제 제품에서는 비트를 하나씩 흔들지 않고 I2C 주변장치에 맡깁니다. 앞에서 본 개념이 어느 레지스터로 가는지만 짚고, 제한 시간과 오류 처리를 갖춘 드라이버는 [4-09](/blog/embedded/modern-recipes/part4-09-i2c-driver)에서 만듭니다.

아래 파일의 앞부분은 복구 코드를 PB8과 PB9에 연결하고, 뒷부분은 클록을 설정합니다. 핀 설정과 I2C1·GPIOB의 클록 켜기는 4-09에, `delay_us_dwt()`는 [4-06](/blog/embedded/modern-recipes/part4-06-systick-timer)에 있습니다. `delay_us_dwt()`를 쓰기 전에 `dwt_init()`을 한 번 불러야 합니다. 부르지 않으면 cycle 카운터가 멈춰 있어 첫 지연에서 빠져나오지 못합니다.

```c title="stm32-i2c1.c"
#include <stdbool.h>
#include "stm32f407xx.h"
#include "i2c_recover.h"

/* PB8 = SCL, PB9 = SDA, already open-drain outputs with ODR = 1 */
static void set_scl(bool v) { GPIOB->BSRR = v ? 1u << 8 : 1u << (8 + 16); }
static void set_sda(bool v) { GPIOB->BSRR = v ? 1u << 9 : 1u << (9 + 16); }
static bool get_scl(void)   { return GPIOB->IDR >> 8 & 1; }
static bool get_sda(void)   { return GPIOB->IDR >> 9 & 1; }

extern void delay_us_dwt(uint32_t us, uint32_t cpu_hz);
static void delay_us(unsigned us) { delay_us_dwt(us, 168000000u); }

const struct i2c_pins i2c1_pins = { set_scl, set_sda, get_scl, get_sda, delay_us };

void i2c1_timing(void)                  /* PCLK1 = 42 MHz, aiming at 400 kHz */
{
    I2C1->CR1   = I2C_CR1_SWRST;        /* also clears a stuck BUSY flag */
    I2C1->CR1   = 0;                    /* CCR and TRISE need PE = 0 */
    I2C1->OAR1  = 1u << 14;             /* RM0090: keep bit 14 at 1 */
    I2C1->CR2   = 42;                   /* FREQ: PCLK1 in MHz */
    I2C1->CCR   = I2C_CCR_FS | 35;      /* SCL low 2 x 35, high 35 PCLK1 cycles */
    I2C1->TRISE = 13;                   /* floor(300 ns / 23.8 ns) + 1 */
    I2C1->CR1   = I2C_CR1_PE;
}
```

`CCR`은 SCL의 low와 high 길이입니다. PCLK1 42 MHz에서 한 클록은 23.8 ns이므로 35는 high 0.83 µs, low 1.67 µs이고 합이 2.5 µs, 곧 400 kHz입니다. 다만 이것은 계산상의 목표입니다. [RM0090](https://www.st.com/resource/en/reference_manual/rm0090-stm32f405415-stm32f407417-stm32f427437-and-stm32f429439-advanced-armbased-32bit-mcus-stmicroelectronics.pdf) Rev 23의 27.6.8절은 400 kHz에 도달하려면 PCLK1이 10 MHz의 배수여야 한다고 적습니다. 42는 배수가 아니니 실제 SCL은 파형으로 확인합니다.

`TRISE`에는 앞에서 구한 상승 시간의 규격 상한이 들어갑니다. 주변장치는 SCL을 놓고 이 시간이 지났을 때 선을 읽어, 아직 low면 target이 붙잡은 것으로 보고 기다립니다. STM32F407이 앞 실험의 "기다리는 controller"에 해당한다는 뜻입니다. `TRISE`를 키운다고 느린 상승이 고쳐지지는 않습니다. 고칠 것은 저항입니다.

바이트 하나만 읽을 때는 순서가 까다롭습니다. target이 주소에 ACK을 보내면 상태 레지스터의 `ADDR`이 1이 되고, 이것을 지울 때까지 주변장치가 SCL을 잡아 둡니다. 그 사이에 `ACK`를 0으로 만들고, `ADDR`을 지운 뒤 바로 `STOP`을 예약합니다(27.3.3절). `ACK`를 늦게 끄면 바이트에 ACK이 나가 센서가 다음 바이트를 준비하고, 그 첫 비트가 0이면 SDA가 low로 남습니다. 코드는 4-09의 `receive()`에 있습니다.

## 증상에서 원인 찾기

앞의 실험을 고장을 찾는 순서로 다시 모았습니다. 원인의 링크는 그것을 설명한 절로 갑니다. 로직 애널라이저로 순서를 보고, 전압이 의심되면 오실로스코프로 바꿉니다.

| 증상 | 파형에서 볼 것 | 원인 | 고치는 법 |
|---|---|---|---|
| 주소 뒤 NACK | 첫 바이트의 위 7비트, 파형은 깨끗함 | 주소가 다르거나 센서 전원이 없음 | 데이터시트의 7비트 주소, 주소 핀, 전원 확인. 주소를 두 번 밀지 않았는지도 봄. 파형이 느리면 아래의 상승 시간 초과 |
| 주소 뒤 NACK이 가끔만 남 | 명령을 보낸 뒤 읽기까지의 시간 | 센서가 아직 바쁨 | 데이터시트의 변환 시간만큼 기다린 뒤 다시 시도 |
| ACK은 정상인데 값이 틀림 | 0 다음에 오는 1이 SCL보다 늦게 70 %에 도달 | [상승 시간 초과](#4-풀업-저항-계산) | 풀업을 줄이거나 속도를 낮춤. 안 되면 버퍼로 나눔 |
| controller가 하나인데 arbitration 오류 | 위와 같음. 첫 바이트부터 느림 | 상승 시간 초과 | 위와 같음 |
| low가 0.4 V보다 높음 | low의 바닥 전압 | 풀업이 너무 작음 | Rp를 최솟값 이상으로 |
| 쉬는 동안에도 선이 high가 아님 | 두 선의 전압 | 풀업이 없거나 단선 | 외부 풀업 확인 |
| SCL이 한동안 low였다가 이어짐 | 멈춘 시간과 자리 | [clock stretching](#scl이-low-clock-stretching). 정상 | 제한 시간을 센서의 최대 시간보다 길게 |
| `0x00`이 오류 없이 읽힘 | 데이터 자리에 클록이 없음 | SCL을 읽지 않는 controller | SCL이 올라온 뒤에 진행 |
| SCL이 계속 low | 센서를 모두 떼어도 low인지 | 떼면 풀림: 멈춘 센서. 그대로임: MCU 핀 설정이나 단락 | 센서 리셋이나 전원 재투입. 그대로면 핀의 `ODR`과 배선 확인 |
| SCL은 high, SDA가 계속 low | 리셋 직전의 전송이 STOP 없이 끊김 | [버려진 target](#sda가-low-버려진-target) | [`i2c_recover()`](#버스를-되살리는-코드) |
| 센서를 하나 떼면 값이 맞음 | 상승 시간은 규격 안이고, 두 센서의 주소가 같음 | [주소 충돌](#같은-주소의-센서-둘) | 주소 핀이나 버스를 나눔 |

표에 없는 고장이라면 센서를 하나씩 떼어 가며 어느 순간 좋아지는지 봅니다. 장치를 떼면 용량, 주소, 고착 원인이 함께 줄어들기 때문입니다.

## 실험 환경 만들기

실험을 직접 돌리지 않는다면 [정리](#정리)로 건너뛰어도 됩니다. 돌린다면 아래 [전체 코드](#전체-코드)의 파일과 앞의 `i2c_recover` 두 파일을 한 디렉터리에 둡니다. `i2c_model.py`와 `i2c_lab.py`는 Python 표준 라이브러리만 쓰고, `reset`과 `everywhere`는 앞에서 만든 `i2c_recover.so`가 필요합니다. 출력은 Python 3.15로 냈습니다. QEMU 절에는 QEMU 11.2.0과 [Arm GNU Toolchain](https://developer.arm.com/downloads/-/arm-gnu-toolchain-downloads) 14.2.Rel1을 썼습니다.

모델에서 규격을 따른 부분과 단순하게 바꾼 부분은 이렇게 나뉩니다. 결론을 보드에 옮길 때는 오른쪽 열을 염두에 둡니다.

| 규격을 따른 부분 | 단순하게 바꾼 부분 |
|---|---|
| wired-AND, START와 STOP, MSB부터 8비트와 ACK | 배선을 저항 하나와 용량 하나로 봄. 반사, 잡음, 두 선의 간섭은 없음 |
| 입력 기준 30 %와 70 %, 3 mA에서 0.4 V인 출력 | 30 %와 70 % 사이의 판정을 `strict`와 `middle` 두 가지로만 가정 |
| SCL low 1.3 µs 이상, 전체 주기 2.5 µs 이상 | 센서가 SDA를 놓는 시각을 SCL이 떨어진 지 0.47 µs로 고정. SDA가 70 %에 닿는 시각의 규격 최대 0.9 µs를 t_r 300 ns인 버스에서 거꾸로 계산한 값 |
| controller가 SCL이 올라온 뒤에 SDA를 읽음 | 올라온 순간 바로 읽음. 실제 칩에는 입력 필터와 조금 늦은 샘플이 있어, 같은 느린 상승이 arbitration 오류 대신 NACK으로 보일 수 있음 |
| controller끼리의 클록 맞춤과 arbitration | 센서가 STOP으로 오해한 뒤의 동작, 쓴 값이 ACK에서 바로 반영되는 것은 실제 센서마다 다름 |

그래서 `0x3F`라는 값이나 0.83 µs라는 경계는 이 모델의 숫자입니다. 보드에 가져갈 수 있는 것은 두 가지입니다. 상승 시간이 여유를 넘으면 입력에 따라 비트가 뒤집힐 수 있고, 규격의 상한 300 ns 안에서는 `strict` 입력도 맞게 읽었습니다.

### 같은 C 코드를 QEMU의 센서에 돌려 보기

Python 모델의 센서는 이 글을 위해 만든 것입니다. 만든 사람의 착각이 모델과 코드에 함께 들어갈 수 있으니, 남이 만든 센서에도 대어 봅니다. QEMU의 Cortex-M4 보드 `mps2-an386`에는 두 선을 비트로 움직이는 레지스터가 있고, 여기에 TI의 온도 센서 [TMP105](https://www.ti.com/lit/ds/symlink/tmp105.pdf) 모델을 달 수 있습니다.

아래는 `i2c_qemu.c`에서 비트 하나를 주고받는 함수입니다. 쓰기든 읽기든 ACK이든 모두 이 함수로 합니다. 읽을 때는 1을 내보내, 곧 손을 떼고 선을 봅니다.

```c
/* from i2c_qemu.c */
static bool clock_bit(bool out)         /* SCL is low before and after */
{
    set_sda(out);
    delay_us(5);
    i2c_raise_scl(&pins);               /* waits for a stretching target */
    bool in = get_sda();
    delay_us(5);
    set_scl(false);
    return in;
}
```

프로그램은 있는 주소와 없는 주소를 차례로 읽고, 읽는 도중에 손을 떼어 리셋을 흉내 낸 뒤 `i2c_recover()`를 부릅니다. 읽는 레지스터는 전원을 켠 직후 값이 80 °C(`50 00`)로 정해진 상한 온도 레지스터입니다.

```bash
arm-none-eabi-gcc -std=c11 -O2 -mcpu=cortex-m4 -mthumb -Wall -Wextra \
  i2c_qemu.c i2c_recover.c vectors.c --specs=rdimon.specs -T mps2.ld -o i2c.elf
qemu-system-arm -M mps2-an386 -nographic -semihosting \
  -device tmp105,address=0x48 -kernel i2c.elf
```

```text
0x48: ACK, T_HIGH = 50 00
0x49: NACK
after reset: SCL 1, SDA 0
i2c_recover: 0, SDA 1
0x48: ACK, T_HIGH = 50 00
```

QEMU의 센서도 읽기 도중에 버려지자 SDA를 low로 잡았고, 같은 복구 코드로 풀렸습니다. `i2c_recover: 0`은 `I2C_BUS_FREE`입니다. 없는 주소 `0x49`는 주소 뒤에서 NACK이 났습니다.

이 실험이 보여 주는 것은 0과 1의 순서뿐입니다. 풀업, 상승 시간, clock stretching은 여기서 확인할 수 없습니다. target이 SDA를 당기고 있으면 STOP이 만들어지지 않는다는 점도 흉내 내지 않습니다([v11.2.0 소스](https://github.com/qemu/qemu/blob/v11.2.0/hw/i2c/bitbang_i2c.c#L102)). 그래서 클록이 여러 개 필요한 복구는 Python 모델로만 확인했습니다. 실제 TMP105는 SCL이나 SDA가 54 ms쯤(대푯값) low에 머물면 스스로 버스를 놓는 기능도 있습니다. 모든 센서가 그렇지는 않으니 복구 코드를 빼는 근거로 삼지는 않습니다.

### 전체 코드

<details>
<summary>모델, 실험, QEMU 코드</summary>

```python title="i2c_model.py"
"""Two I2C lines as RC circuits, with controllers and targets that only pull low."""
import math

VDD = 3.3
DT = 0.01                   # simulation step, us
R_ON = 0.4 / 0.003          # weakest legal driver: 0.4 V at 3 mA
T_HOLD, T_LOW, T_HIGH = 0.3, 1.3, 1.2       # controller timing, us (2.5 us = 400 kHz)
STRICT = (0.3, 0.7)         # worst legal input: SCL high at 30 %, SDA high at 70 %
MIDDLE = (0.5, 0.5)         # an input that switches both lines at 50 %


class Bus:
    def __init__(self, r_pull, c_bus):          # ohm, pF
        self.t, self.parts, self.wave = 0.0, [], None
        self.volt = {"scl": VDD, "sda": VDD}
        self.pull = {"scl": set(), "sda": set()}
        r_low = r_pull * R_ON / (r_pull + R_ON)
        self.up = 1 - math.exp(-DT / (r_pull * c_bus * 1e-6))
        self.down = 1 - math.exp(-DT / (r_low * c_bus * 1e-6))
        self.v_low = VDD * R_ON / (r_pull + R_ON)

    def step(self):
        for line, v in self.volt.items():
            low = self.pull[line]
            goal, rate = (self.v_low, self.down) if low else (VDD, self.up)
            self.volt[line] = v + (goal - v) * rate
        self.t += DT
        for part in self.parts:
            part.step()
        if self.wave is not None:
            self.wave.append((self.t, self.volt["scl"], self.volt["sda"]))

    def wait(self, us):
        for _ in range(round(us / DT)):
            self.step()

    def run(self, *jobs):
        """Advance every controller job by one step at a time until all finish."""
        jobs = list(jobs)
        while jobs:
            jobs = [j for j in jobs if next(j, "done") != "done"]
            self.step()


class Part:
    """Anything on the bus: it can pull a line low or let go, never drive high."""
    def __init__(self, bus, levels=STRICT):
        self.bus, self.levels = bus, levels
        self.scl = self.sda = True
        bus.parts.append(self)

    def set(self, line, level):
        (self.bus.pull[line].discard if level else self.bus.pull[line].add)(self)

    def see(self, line):
        return self.bus.volt[line] >= self.levels[line == "sda"] * VDD

    def step(self):
        old_scl, old_sda = self.scl, self.sda
        self.scl, self.sda = self.see("scl"), self.see("sda")
        if old_scl and self.scl and old_sda != self.sda:
            self.stop() if self.sda else self.start()
        elif self.scl and not old_scl:
            self.rise(int(self.sda))
        elif old_scl and not self.scl:
            self.fall()

    def start(self): pass
    def stop(self): pass
    def rise(self, bit): pass
    def fall(self): pass


class Target(Part):
    def __init__(self, bus, addr, regs, levels=STRICT, delay=0.47, stretch=0):
        super().__init__(bus, levels)
        self.addr, self.regs, self.delay = addr, dict(regs), delay
        self.stretch, self.later, self.log = stretch, [], []
        self.state, self.n, self.byte, self.ptr = "idle", 0, 0, None

    def step(self):
        super().step()
        for when, line, level in [x for x in self.later if x[0] <= self.bus.t]:
            self.set(line, level)
        self.later = [x for x in self.later if x[0] > self.bus.t]

    def sda_after(self, level):
        self.later.append((self.bus.t + self.delay, "sda", level))

    def start(self):
        self.state, self.n, self.byte = "addr", 0, 0
        self.set("sda", 1)

    def stop(self):
        self.state, self.later = "idle", []
        self.set("sda", 1)

    def rise(self, bit):
        if self.state in ("addr", "write") and self.n < 8:
            self.byte = self.byte << 1 | bit
        if self.state == "read" and self.n == 8 and bit:
            self.state = "idle"                 # NACK: the controller has enough
        self.n += 1

    def fall(self):
        if self.state in ("addr", "write"):
            if self.n == 8:
                self.accept()
            elif self.n == 9:                   # end of our ACK
                if self.state == "addr" and self.byte & 1:
                    self.state = "read"
                else:
                    self.state, self.n, self.byte = "write", 0, 0
                    self.sda_after(1)
        if self.state == "read":
            self.send()

    def accept(self):
        if self.state == "addr" and self.byte >> 1 != self.addr:
            self.state = "idle"
            return
        if self.state == "write":
            if self.ptr is None:
                self.ptr = self.byte
            else:
                self.regs[self.ptr] = self.byte
                self.log.append(f"reg 0x{self.ptr:02X} <- 0x{self.byte:02X}")
        elif not self.byte & 1:
            self.ptr = None                     # next byte is a register number
        self.sda_after(0)                       # ACK

    def send(self):
        if self.n == 9:                         # address ACK or data ACK is over
            self.n = 0
            self.byte = self.regs.get(self.ptr, 0xFF)
            self.ptr = (self.ptr or 0) + 1
            if self.stretch:
                self.set("scl", 0)
                self.later.append((self.bus.t + self.stretch, "scl", 1))
        self.sda_after(1 if self.n == 8 else self.byte >> (7 - self.n) & 1)


class Analyzer(Part):
    """A passive logic analyzer that switches at 50 %."""
    def __init__(self, bus):
        super().__init__(bus, MIDDLE)
        self.text, self.bits, self.rises = "", "", []

    def start(self):
        self.bits = ""                          # drop the half clock before Sr
        self.text += " Sr" if "S" in self.text and self.text[-1] != "P" else " S"

    def stop(self):
        self.text += f" {self.bits[:-1]}.." if len(self.bits) > 1 else ""
        self.text, self.bits = self.text + " P", ""

    def rise(self, bit):
        self.rises.append(self.bus.t)
        self.bits += str(bit)
        if len(self.bits) == 9:
            self.text += f" {self.bits[:8]} {'AN'[bit]}"
            self.bits = ""


class I2cError(Exception):
    pass


class Controller(Part):
    def __init__(self, bus, levels=STRICT, wait_scl=True, t_low=T_LOW, limit=1000):
        super().__init__(bus, levels)
        self.wait_scl, self.t_low, self.limit = wait_scl, t_low, limit
        self.result = None

    def pause(self, us):
        for _ in range(round(us / DT)):
            yield

    def scl_up(self):
        self.set("scl", 1)
        if self.wait_scl:
            waited = 0
            while not self.see("scl"):
                waited += DT
                if waited > self.limit:
                    raise I2cError("SCL stuck low")
                yield

    def bit(self, out):
        """One clock pulse. SCL is low on entry and on exit."""
        yield from self.pause(T_HOLD)
        self.set("sda", out)
        yield from self.pause(self.t_low - T_HOLD)
        yield from self.scl_up()
        seen = self.see("sda")
        left = T_HIGH
        while left > 0 and (self.see("scl") or not self.wait_scl):
            left -= DT                          # another controller may end it early
            yield
        if not self.wait_scl:
            seen = self.see("sda")              # fixed schedule: read at the end
        self.set("scl", 0)
        return int(seen)

    def send_start(self):
        self.set("sda", 1)
        yield from self.pause(T_LOW)
        yield from self.scl_up()
        yield from self.pause(0.6)
        if not self.see("sda"):
            raise I2cError("SDA stuck low, cannot send START")
        self.set("sda", 0)
        yield from self.pause(0.6)
        self.set("scl", 0)

    def send_stop(self):
        yield from self.pause(T_HOLD)
        self.set("sda", 0)
        yield from self.pause(self.t_low - T_HOLD)
        yield from self.scl_up()
        yield from self.pause(0.6)
        self.set("sda", 1)
        yield from self.pause(1.3)

    def write(self, byte):
        for i in range(7, -1, -1):
            out = byte >> i & 1
            if (yield from self.bit(out)) != out:
                self.set("sda", 1), self.set("scl", 1)
                raise I2cError(f"lost arbitration at bit {i} of 0x{byte:02X}")
        return (yield from self.bit(1)) == 0    # 0 on the ninth clock is ACK

    def read(self, last):
        byte = 0
        for _ in range(8):
            byte = byte << 1 | (yield from self.bit(1))
        yield from self.bit(int(last))          # NACK the last byte
        return byte

    def read_reg(self, addr, reg):
        yield from self.send_start()
        for byte in (addr << 1, reg):
            if not (yield from self.write(byte)):
                yield from self.send_stop()
                raise I2cError(f"NACK on 0x{byte:02X}")
        yield from self.send_start()            # repeated START
        if not (yield from self.write(addr << 1 | 1)):
            yield from self.send_stop()
            raise I2cError("NACK on read address")
        value = yield from self.read(last=True)
        yield from self.send_stop()
        return value

    def job(self, work):
        """Run work and keep its return value or its error in self.result."""
        try:
            self.result = yield from work
        except I2cError as err:
            self.result = str(err)
```

실험마다 `assert`로 결과를 검사합니다. 모델을 고치다가 결론이 달라지면 출력 대신 오류가 납니다. 인수 없이 실행하면 모든 실험을 차례로 돌립니다.

```python title="i2c_lab.py"
import ctypes
import sys
from i2c_model import (Analyzer, Bus, Controller, I2cError, Target,
                       MIDDLE, STRICT)

MPU, TEMP = 0x68, 0x48
WHO_AM_I, PWR_MGMT_1 = 0x75, 0x6B


def read_once(r_pull, c_bus, levels=STRICT, **options):
    """Read WHO_AM_I once, then leave the bus alone for 100 us."""
    bus = Bus(r_pull, c_bus)
    Target(bus, MPU, {WHO_AM_I: 0x68}, levels, stretch=options.pop("stretch", 0))
    probe, ctl = Analyzer(bus), Controller(bus, levels, **options)
    bus.run(ctl.job(ctl.read_reg(MPU, WHO_AM_I)))
    bus.wait(100)
    return show(ctl.result), probe


def show(result):
    return result if isinstance(result, str) else f"0x{result:02X}"


def rise_ns(r_pull, c_bus):
    return 0.8473 * r_pull * c_bus * 1e-3


def report(r_pull, c_bus):
    got, probe = read_once(r_pull, c_bus)
    tr = rise_ns(r_pull, c_bus)
    print(f"{r_pull} ohm, {c_bus} pF, tr {tr:4.0f} ns: {got}")
    print(f"   {probe.text}")
    return got


def incident():
    assert report(4700, 100) == "0x68"          # one sensor
    assert report(4700, 250) != "0x68"          # a second one on a cable
    assert report(4700, 300) != "0x68"          # a longer cable


def fixed():
    assert report(1200, 250) == report(1000, 300) == "0x68"


def sweep():
    print("Rp     Cb      tr       strict   middle   no-wait")
    for r_pull in (4700, 2200, 1000):
        for c_bus in (50, 100, 200, 250, 300, 400):
            tr = rise_ns(r_pull, c_bus)
            got = [read_once(r_pull, c_bus)[0],
                   read_once(r_pull, c_bus, MIDDLE)[0],
                   read_once(r_pull, c_bus, MIDDLE, wait_scl=False)[0]]
            assert tr > 300 or got == ["0x68"] * 3
            cells = "".join(f"{g if g[:2] == '0x' else 'error':9}" for g in got)
            mark = " " if tr <= 300 else "*"
            print(f"{r_pull:<5} {c_bus:4} pF {tr:5.0f} ns{mark}  {cells}".rstrip())


def stretch():
    for name, options in (("waits for SCL", {}),
                          ("fixed timing", {"wait_scl": False}),
                          ("gives up at 20 us", {"limit": 20})):
        got, probe = read_once(2200, 100, stretch=50, **options)
        print(f"{name:18} {got:14} SDA left {'high' if probe.sda else 'low'}")
        assert (got == "0x68") == probe.sda == (name == "waits for SCL")


# --- the C recovery code, compiled into i2c_recover.so -----------------------
VOID_BOOL = ctypes.CFUNCTYPE(None, ctypes.c_bool)
BOOL_VOID = ctypes.CFUNCTYPE(ctypes.c_bool)
VOID_UINT = ctypes.CFUNCTYPE(None, ctypes.c_uint)
STATE = ("I2C_BUS_FREE", "I2C_SCL_STUCK", "I2C_SDA_STUCK")


class Pins(ctypes.Structure):
    _fields_ = [("set_scl", VOID_BOOL), ("set_sda", VOID_BOOL),
                ("get_scl", BOOL_VOID), ("get_sda", BOOL_VOID),
                ("delay_us", VOID_UINT)]


def recover_in_c(bus, ctl):
    lib = ctypes.CDLL("./i2c_recover.so")
    pins = Pins(VOID_BOOL(lambda v: ctl.set("scl", v)),
                VOID_BOOL(lambda v: ctl.set("sda", v)),
                BOOL_VOID(lambda: ctl.see("scl")),
                BOOL_VOID(lambda: ctl.see("sda")), VOID_UINT(bus.wait))
    return STATE[lib.i2c_recover(ctypes.byref(pins))]


def nine_clocks(bus, ctl):
    """Nine blind clocks and one STOP."""
    for _ in range(9):
        ctl.set("scl", 0), bus.wait(5), ctl.set("scl", 1), bus.wait(5)
    ctl.set("scl", 0), bus.wait(5), ctl.set("sda", 0), bus.wait(5)
    ctl.set("scl", 1), bus.wait(5), ctl.set("sda", 1), bus.wait(5)
    return "SDA high" if ctl.see("sda") else "SDA low"


def write_reg(ctl, addr, reg, value):
    yield from ctl.send_start()
    for byte in (addr << 1, reg, value):
        yield from ctl.write(byte)
    yield from ctl.send_stop()


def reading(ctl):
    return ctl.read_reg(MPU, WHO_AM_I)


def writing(value):
    return lambda ctl: write_reg(ctl, MPU, PWR_MGMT_1, value)


def reset_at(work, clocks, value=0x68, low=False):
    """Start a transaction and reset the controller at one SCL pulse, high or low."""
    bus = Bus(2200, 100)
    mpu = Target(bus, MPU, {WHO_AM_I: value})
    probe, ctl = Analyzer(bus), Controller(bus)
    job = ctl.job(work(ctl))
    while len(probe.rises) < clocks:
        next(job)
        bus.step()
    while low and probe.scl:
        next(job)
        bus.step()
    ctl.set("scl", 1), ctl.set("sda", 1)        # reset: the pins float
    bus.wait(20)
    return bus, mpu, probe, ctl


def reset():
    bus, mpu, probe, ctl = reset_at(reading, 29)
    print("reset during a read : SCL", int(ctl.see("scl")), "SDA", int(ctl.see("sda")))
    bus.run(ctl.job(reading(ctl)))
    print("  read again        :", ctl.result)
    print("  i2c_recover       :", recover_in_c(bus, ctl))
    bus.run(ctl.job(reading(ctl)))
    print("  read again        :", show(ctl.result))
    assert ctl.result == 0x68

    for name, recover in (("nine blind clocks", nine_clocks),
                          ("i2c_recover", recover_in_c)):
        bus, mpu, probe, ctl = reset_at(writing(0x01), 18)
        state = recover(bus, ctl)
        print(f"reset during a write: {name}: {state}, "
              f"{', '.join(mpu.log) or 'nothing written'}")
    assert mpu.log == []

    for line in ("sda", "scl"):
        bus, mpu, probe, ctl = reset_at(reading, 29)
        mpu.set = lambda *_: None               # a dead chip never lets go
        bus.pull[line].add("dead chip")
        bus.wait(20)
        start = bus.t
        state = recover_in_c(bus, ctl)
        print(f"{line.upper()} shorted to GND : {state} after {bus.t - start:.0f} us")
        assert state == f"I2C_{line.upper()}_STUCK"


def everywhere():
    """Reset at every SCL pulse, high and low, of reads and writes; then recover."""
    for name, work, value, who_am_i, pulses in (
            ("reading 0x68", reading, None, 0x68, 38),
            ("reading 0x00", reading, None, 0x00, 38),
            ("writing 0xFE", writing(0xFE), 0xFE, 0x68, 28),
            ("writing 0x00", writing(0x00), 0x00, 0x68, 28)):
        worst = 0
        points = [(n, low) for n in range(1, pulses + 1) for low in (False, True)]
        for clocks, low in points[:-1]:         # SCL stays high after the last pulse
            bus, mpu, probe, ctl = reset_at(work, clocks, who_am_i, low)
            before = len(probe.rises)
            assert recover_in_c(bus, ctl) == "I2C_BUS_FREE"
            worst = max(worst, len(probe.rises) - before)
            bus.run(ctl.job(reading(ctl)))
            assert ctl.result == who_am_i
            assert mpu.log == [] or mpu.log == [f"reg 0x6B <- 0x{value:02X}"]
        print(f"{name}: {len(points) - 1} reset points, all recovered, "
              f"at most {worst} clocks")


def arbiter():
    bus = Bus(2200, 100)
    Target(bus, MPU, {WHO_AM_I: 0x68})
    temp = Target(bus, TEMP, {})
    probe = Analyzer(bus)
    a, b = Controller(bus), Controller(bus, t_low=1.5)
    bus.run(a.job(a.read_reg(MPU, WHO_AM_I)), b.job(write_reg(b, TEMP, 0x01, 0x60)))
    print("bus:", probe.text.strip())
    print("A  :", show(a.result))
    print("B  :", b.result or "done,", ", ".join(temp.log))
    bus.run(a.job(a.read_reg(MPU, WHO_AM_I)))
    print("A retries:", show(a.result))
    assert temp.log == ["reg 0x01 <- 0x60"] and a.result == 0x68


def clash():
    """Two sensors answer to the same address with different data."""
    bus = Bus(2200, 100)
    Target(bus, MPU, {0x41: 0x6C}), Target(bus, MPU, {0x41: 0x59})
    ctl = Controller(bus)
    bus.run(ctl.job(ctl.read_reg(MPU, 0x41)))
    print(f"sensors send 0x6C and 0x59, controller reads {show(ctl.result)}")
    assert ctl.result == 0x6C & 0x59


if __name__ == "__main__":
    everything = ("incident", "sweep", "fixed", "stretch", "reset", "everywhere",
                  "arbiter", "clash")
    for name in sys.argv[1:] or everything:
        globals()[name]()
```

QEMU 프로그램입니다. `SBCON` 레지스터는 1을 쓴 비트의 선을 놓거나 당깁니다. MPS2 보드에는 이런 버스가 넷 있고, 위 명령의 센서는 주소 `0x4002A000`의 버스에 연결됩니다.

```c title="i2c_qemu.c"
#include <stdint.h>
#include <stdio.h>
#include "i2c_recover.h"

/* SBCon two-wire interface on the MPS2 Shield1 header */
#define SBCON_GET (*(volatile uint32_t *)0x4002A000)    /* write 1s: release */
#define SBCON_SET SBCON_GET
#define SBCON_CLR (*(volatile uint32_t *)0x4002A004)    /* write 1s: pull low */
enum { SCL = 1u << 0, SDA = 1u << 1 };

static void set_scl(bool v) { if (v) SBCON_SET = SCL; else SBCON_CLR = SCL; }
static void set_sda(bool v) { if (v) SBCON_SET = SDA; else SBCON_CLR = SDA; }
static bool get_scl(void)   { return SBCON_GET & SCL; }
static bool get_sda(void)   { return SBCON_GET & SDA; }
static void delay_us(unsigned us) { for (volatile unsigned n = us * 8; n; n--) { } }

static const struct i2c_pins pins = { set_scl, set_sda, get_scl, get_sda, delay_us };

static bool clock_bit(bool out)         /* SCL is low before and after */
{
    set_sda(out);
    delay_us(5);
    i2c_raise_scl(&pins);               /* waits for a stretching target */
    bool in = get_sda();
    delay_us(5);
    set_scl(false);
    return in;
}

static void start(void)                 /* also a repeated START */
{
    set_sda(true);
    delay_us(5);
    i2c_raise_scl(&pins);
    delay_us(5);
    set_sda(false);                     /* SDA falls while SCL is high */
    delay_us(5);
    set_scl(false);
}

static void stop(void)
{
    set_sda(false);
    delay_us(5);
    i2c_raise_scl(&pins);
    delay_us(5);
    set_sda(true);                      /* SDA rises while SCL is high */
    delay_us(5);
}

static bool write_byte(uint8_t byte)    /* true = ACK */
{
    for (int i = 7; i >= 0; i--)
        clock_bit(byte >> i & 1);
    return !clock_bit(true);            /* release SDA, read the ninth bit */
}

static uint8_t read_byte(bool last)
{
    uint8_t byte = 0;
    for (int i = 0; i < 8; i++)
        byte = (uint8_t)(byte << 1 | clock_bit(true));
    clock_bit(last);                    /* NACK the last byte */
    return byte;
}

static bool read_reg16(uint8_t addr, uint8_t reg, uint8_t out[2])
{
    start();
    bool ok = write_byte((uint8_t)(addr << 1)) && write_byte(reg);
    if (ok) {
        start();                        /* repeated START: no STOP in between */
        ok = write_byte((uint8_t)(addr << 1 | 1));
    }
    if (ok) {
        out[0] = read_byte(false);
        out[1] = read_byte(true);
    }
    stop();
    return ok;
}

enum { TMP105 = 0x48, T_HIGH = 0x03 };  /* T_HIGH powers up as 80 C = 50 00 */

static void try_read(uint8_t addr)
{
    uint8_t v[2];

    if (read_reg16(addr, T_HIGH, v))
        printf("0x%02x: ACK, T_HIGH = %02x %02x\n", addr, v[0], v[1]);
    else
        printf("0x%02x: NACK\n", addr);
}

int main(void)
{
    try_read(TMP105);
    try_read(0x49);                     /* nobody lives here */

    /* Give up in the middle of a read, as a reset would. */
    start();
    write_byte(TMP105 << 1);
    write_byte(T_HIGH);
    start();
    write_byte(TMP105 << 1 | 1);
    set_sda(true);
    i2c_raise_scl(&pins);               /* the first data bit of 0x50 is 0 */
    printf("after reset: SCL %d, SDA %d\n", get_scl(), get_sda());

    int state = i2c_recover(&pins);
    printf("i2c_recover: %d, SDA %d\n", state, get_sda());
    try_read(TMP105);
    return 0;
}
```

`vectors.c`는 리셋 뒤에 newlib의 시작 코드로 가는 벡터 테이블이고, `mps2.ld`는 코드와 RAM의 주소를 정합니다.

```c title="vectors.c"
#include <stdint.h>

extern uint32_t stack_top[];
extern void _start(void);       /* newlib startup code, calls main() */

__attribute__((section(".vectors"), used))
static void (*const vectors[])(void) = { (void (*)(void))stack_top, _start };
```

```ld title="mps2.ld"
MEMORY
{
    CODE (rx) : ORIGIN = 0x00000000, LENGTH = 256K
    RAM  (rw) : ORIGIN = 0x20000000, LENGTH = 16K
}
SECTIONS
{
    .vectors   : { KEEP(*(.vectors)) } > CODE
    .text      : { *(.text*) KEEP(*(.init)) KEEP(*(.fini)) *(.rodata*) } > CODE
    .ARM.exidx : { *(.ARM.exidx*) } > CODE
    .data      : { *(.data*) } > RAM
    .bss       : { __bss_start__ = .; *(.bss*) *(COMMON) __bss_end__ = .; } > RAM
    end = .; __end__ = .;
    stack_top = ORIGIN(RAM) + LENGTH(RAM);
}
```

</details>

## 정리

- 센서를 더 단 뒤에 오류가 생겼다면 새 센서를 의심하기 전에 t_r부터 잽니다. 장치와 케이블은 모두 Cb를 키웁니다.
- 100 pF에서 되던 4.7 kΩ은 400 kHz 규격을 처음부터 벗어나 있었습니다. 동작한다는 사실은 여유가 있다는 증거가 아닙니다.
- ACK이 모두 정상이어도 값은 틀릴 수 있습니다. 느린 상승과 주소 충돌이 그렇습니다.
- 멈춘 버스에서는 SCL과 SDA 중 누가 low인지로 길이 갈립니다. SCL은 기다리거나 전원을 다시 넣고, SDA는 클록으로 풉니다.
- 복구 클록에는 매번 STOP을 붙입니다. 클록만 보내면 센서에 `0xFF`를 쓸 수 있습니다.

다음 편에서는 **ADC 동작 원리**를 다룹니다. 이 글에서는 전압을 30 %와 70 %로만 나눴지만, ADC는 그 사이를 수천 단계로 나눕니다. 핀의 용량을 저항으로 충전하는 문제도 다시 나옵니다.

## 관련 항목

- [1-05: SPI 하드웨어](/blog/embedded/modern-recipes/part1-05-spi-hardware) — 이전 편. 풀업 없이 양쪽으로 구동해 더 빠르지만 선이 더 필요한 버스
- [1-07: ADC 동작 원리](/blog/embedded/modern-recipes/part1-07-adc-principles) — 다음 편
- [1-03: GPIO 내부 구조](/blog/embedded/modern-recipes/part1-03-gpio-internals) — open-drain 출력 회로와 Cb별 풀업 범위 전체
- [4-09: I2C 드라이버 구현](/blog/embedded/modern-recipes/part4-09-i2c-driver) — 제한 시간과 여러 바이트 읽기를 갖춘 STM32F407 드라이버
- [5-09: IMU 센서](/blog/embedded/modern-recipes/part5-09-imu-sensor) — 이 글의 MPU-6050을 실제로 설정하고 자세를 계산하는 방법
- [10-10: 통신 프로토콜 분석](/blog/embedded/modern-recipes/part10-10-protocol-analyzer) — 로직 애널라이저의 설정과 오실로스코프로 넘어갈 때
- [ESP32-C3 5장: 시리얼 통신 4종](/blog/embedded/riscv/esp32-c3-mastering/chapter05-uart-spi-i2c-i2s) — 풀업이 I2C의 최고 속도를 정하는 다른 칩의 예와 ESP-IDF 드라이버

## 1차 자료

- [NXP UM10204 Rev. 7.0](https://www.nxp.com/docs/en/user-guide/UM10204.pdf): 3.1절의 프로토콜, 3.1.16절의 bus clear, Table 10과 11의 전기·타이밍 값, 7.1절의 풀업 식입니다.
- [TI SLVA689A](https://www.ti.com/lit/an/slva689/slva689.pdf): 같은 풀업 식을 유도 과정과 함께 설명합니다.
- [MPU-6000/6050 Product Specification](https://invensense.tdk.com/wp-content/uploads/2015/02/MPU-6000-Datasheet1.pdf) Rev. 3.4와 [Register Map](https://invensense.tdk.com/wp-content/uploads/2015/02/MPU-6000-Register-Map1.pdf) Rev. 4.2: 주소와 AD0(9.2절), 타이밍(6.7절), `WHO_AM_I`(4.32절), `0x6B`(4.28절)입니다.
- [ST RM0090](https://www.st.com/resource/en/reference_manual/rm0090-stm32f405415-stm32f407417-stm32f427437-and-stm32f429439-advanced-armbased-32bit-mcus-stmicroelectronics.pdf) Rev 23: 27.3.3절의 전송 순서와 SCL 확인, 27.6.3절 `OAR1`, 27.6.8절 `CCR`, 27.6.9절 `TRISE`입니다.
- [ST DS8626](https://www.st.com/resource/en/datasheet/stm32f407vg.pdf) Rev 12: Table 14의 PCLK1 상한 42 MHz와 Table 48의 내부 풀업입니다.
- [TI TMP105](https://www.ti.com/lit/ds/symlink/tmp105.pdf) SLLS648D: 상한 온도의 초기값과 버스 제한 시간입니다.
- QEMU 11.2.0의 [`bitbang_i2c.c`](https://gitlab.com/qemu-project/qemu/-/blob/v11.2.0/hw/i2c/bitbang_i2c.c)와 [`mps2.c`](https://gitlab.com/qemu-project/qemu/-/blob/v11.2.0/hw/arm/mps2.c): 두 선의 상태와 버스 주소입니다.
