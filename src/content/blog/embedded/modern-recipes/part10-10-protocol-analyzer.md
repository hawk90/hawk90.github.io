---
title: "통신 프로토콜 분석 — Logic Analyzer와 Protocol Decoder"
slug: "embedded/modern-recipes/part10-10-protocol-analyzer"
date: 2026-04-19T09:09:00
description: "flash ID가 FF FF FF로 읽히는데 로직 분석기에는 명령 9F가 멀쩡히 보입니다. decoder 설정과 샘플 속도가 어떻게 틀린 펌웨어를 맞는 것처럼 보이게 하는지 파형으로 확인하고, 송신·선·수신 중 어디를 고칠지 가르는 순서를 정합니다."
series: "Modern Embedded Recipes"
seriesOrder: 120
tags: [recipes, debugging, logic-analyzer]
topics: ["embedded"]
---

## 한 줄 요약

> **"decoder는 상대 칩이 읽은 값이 아니라, 내가 알려 준 규칙으로 읽은 값을 보여 줍니다."** 그래서 decoder는 펌웨어의 설정이 아니라 상대 칩의 데이터시트에 맞춥니다.

## 어떤 상황에서 쓰나

SPI flash W25Q32JV를 붙이고 ID를 읽습니다. 명령 `9F`를 보내면 `EF 40 16`이 와야 하는데([1-05](/blog/embedded/modern-recipes/part1-05-spi-hardware)) 펌웨어 로그에는 `FF FF FF`가 찍힙니다. 로직 분석기를 걸고 decoder를 펌웨어와 같은 SPI 설정으로 맞췄더니 MOSI에 `9F`가 또렷합니다. 명령은 제대로 나갔으니 flash가 불량일까요?

이 글에서 재현하는 경우에는 flash가 정상이고 펌웨어의 설정이 틀렸습니다. decoder를 펌웨어에 맞췄기 때문에 같은 실수를 함께 한 것입니다. 로직 분석기(logic analyzer)는 선의 0과 1을 시간과 함께 기록하는 장비이고, protocol decoder는 그 기록을 정해 준 규칙대로 바이트로 묶는 소프트웨어입니다. 규칙이 틀려도 decoder는 불평하지 않습니다.

답을 찾는 순서는 셋입니다.

1. 기록이 믿을 만한지 봅니다. 샘플 속도와 연결이 문제입니다.
2. **받는 칩의 규칙으로** 풀어 받는 칩이 무엇을 읽었는지 봅니다.
3. 보낸 값, 선 위의 값, 받은 값을 비교해 고칠 쪽을 정합니다.

## 핵심 개념

### 같은 선을 두 칩이 다르게 읽습니다

SPI에서는 클록 SCK의 에지 하나에서 데이터를 바꾸고 반대 에지에서 읽습니다. W25Q32JV는 상승 에지에서 MOSI를 읽습니다(데이터시트 Revision G, 6.1절). 그래서 MCU는 하강 에지에서 값을 바꿔 둬야 합니다. SCK가 low에서 쉬는 경우 이것이 CPHA = 0입니다. CPHA = 1로 잘못 설정하면 MCU가 상승 에지에서, 곧 flash가 읽는 바로 그때 값을 바꿉니다. 틀린 것은 CPHA = 1 자체가 아니라 CPOL과의 짝입니다. SCK가 high에서 쉬는 CPOL = 1과 짝지으면 상승 에지에서 읽으므로 이 flash와 맞습니다([1-05](/blog/embedded/modern-recipes/part1-05-spi-hardware)).

![SPI SCK와 MOSI 파형. CPHA=0이면 MOSI가 하강 에지 뒤에 바뀌어 flash가 상승 에지에서 1001을 읽고, CPHA=1이면 상승 에지 직후에 바뀌어 한 칸 늦은 0100을 읽는다](/images/blog/modern-recipes/diagrams/part10-10-spi-capture.svg)

아래 파형도 펌웨어의 눈으로, 즉 하강 에지에서 읽으면 `1001`입니다. 상승 에지에서 읽는 flash에게만 `0100`입니다. 파형 하나에 답이 둘이고, 필요한 것은 받는 쪽의 답입니다.

이 어긋남은 아주 짧은 시간에 달려 있습니다. STM32F407의 SPI1은 에지 뒤 0~2.5 ns에 MOSI를 바꾸고(DS8626, 2.7 V 이상), flash는 상승 에지 뒤 2 ns 동안 값이 그대로 있어야 합니다. 두 범위가 겹치므로 실제 보드에서는 앞 비트를 읽을 수도, 새 비트를 읽을 수도 있습니다. 어떤 보드에서는 되고 어떤 보드에서는 안 되는 이유입니다.

## 파형으로 재현하기

보드 대신 Icarus Verilog로 파형을 만듭니다. MCU와 flash를 흉내 낸 테스트벤치가 UART로 `Hello\r\n`을 보내고, 10 MHz SPI로 ID를 읽고, 신호를 VCD(Value Change Dump) 파일에 남깁니다. VCD는 신호마다 값이 바뀐 시각을 적은 텍스트 파일입니다. MOSI는 에지 2.5 ns 뒤에, flash의 출력은 하강 에지 6 ns 뒤에 바뀌게 했습니다. 두 데이터시트의 최대값입니다. flash가 답하지 않으면 MISO는 풀업 때문에 1로 읽힌다고 가정했습니다.

두 파일의 전체 코드는 [뒤에](#실험에-쓴-파일) 있습니다. 먼저 CPHA를 1로 잘못 둔 펌웨어입니다.

```bash
iverilog -g2012 -o tb tb.v
vvp -n tb +cpha=1 +vcd=bad.vcd | grep firmware
python3 decode.py bad.vcd --cpha 1 --cpha 0
```

```text
firmware log: JEDEC ID ff ff ff
SCK is 0 when CS falls, MOSI changes after SCK edges: {'rising': 4, 'falling': 0}
SPI CPHA=1: MOSI 9F 00 00 00 | MISO FF FF FF FF | 32 bits
SPI CPHA=0: MOSI 4F 80 00 00 | MISO FF FF FF FF | 32 bits
```

도입의 상황입니다. 펌웨어와 같은 CPHA=1로 풀면 `9F`가 보입니다. flash의 규칙인 CPHA=0으로 풀면 `4F`입니다. flash는 `4F`를 받았고, 이 명령은 데이터시트의 명령 표에 없습니다. 대답이 없었던 것은 당연합니다.

펌웨어를 CPHA=0으로 고치면 이렇게 됩니다.

```bash
vvp -n tb +cpha=0 +vcd=good.vcd | grep firmware
python3 decode.py good.vcd --cpha 0
```

```text
firmware log: JEDEC ID ef 40 16
SCK is 0 when CS falls, MOSI changes after SCK edges: {'rising': 0, 'falling': 3}
SPI CPHA=0: MOSI 9F 00 00 00 | MISO FF EF 40 16 | 32 bits
```

첫 줄의 `MOSI changes after SCK edges`가 두 경우를 가릅니다. 틀린 펌웨어는 MOSI가 매번 상승 에지 뒤에, 고친 펌웨어는 매번 하강 에지 뒤에 바뀝니다. **바이트보다 값이 바뀌는 자리를 먼저 봅니다.** 이유는 다음 실험에서 나옵니다. MISO의 첫 바이트 `FF`는 명령을 보내는 동안이라 의미가 없는 값입니다.

### 샘플 속도가 낮으면 틀린 값이 맞게 보입니다

위의 decoder는 VCD의 정확한 시각을 썼습니다. 실제 장비는 정해진 간격으로만 봅니다. 같은 파형을 그 간격으로 다시 샘플해 봅니다. 첫 샘플의 위치가 결과를 바꿀 수 있어, 한 간격 안에서 위치를 20가지로 옮겼습니다. `x17`은 20가지 중 17가지라는 뜻이고, `->` 앞이 MOSI의 명령, 뒤가 MISO입니다.

```bash
python3 decode.py bad.vcd --cpha 0 --rate 24 --rate 100 --rate 500
python3 decode.py good.vcd --cpha 0 --rate 12 --rate 24
python3 decode.py good.vcd --cpha 1 --rate 24
```

```text
   24 MS/s CPHA=0: 9F -> FF FF FF x17 / 1F -> FF FF FF x1 / 8F -> FF FF FF x1 / 1 more | MOSI changes after: rising
  100 MS/s CPHA=0: 9F -> FF FF FF x15 / 4F -> FF FF FF x5 | MOSI changes after: rising
  500 MS/s CPHA=0: 4F -> FF FF FF x20 | MOSI changes after: rising
   12 MS/s CPHA=0: 7 bits x16 / 6 bits x4 | MOSI changes after: falling, rising
   24 MS/s CPHA=0: 9F -> EF 40 16 x20 | MOSI changes after: falling
   24 MS/s CPHA=1: 3E -> DE 80 2C x12 / 3E -> DE 80 24 x2 / 3E -> CE 00 0C x2 / 4 more | MOSI changes after: falling
```

처음 세 줄은 모두 틀린 펌웨어를 **올바른** 규칙으로 푼 것입니다. 24 MS/s(초당 2,400만 번)에서는 20가지 중 17가지가 `9F`로 나와 정상처럼 보입니다. 샘플 간격이 42 ns라 SCK의 상승과 2.5 ns 뒤의 MOSI 변화가 같은 샘플에 들어가고, decoder가 바뀐 뒤의 값을 집었기 때문입니다. 500 MS/s가 되어야 늘 `4F`가 나옵니다.

그런데 줄 끝의 `MOSI changes after`는 24 MS/s에서도 맞습니다. 상승 에지와 같은 샘플이나 다음 샘플에서 바뀐 것은 2.5 ns를 재지 못해도 알 수 있기 때문입니다. 느린 장비를 쓴다면 풀린 바이트 대신 이 자리를 봅니다.

여기에도 한계가 둘 있습니다.

- **샘플 간격**: MOSI가 바뀐 샘플과 다음 SCK 에지의 샘플이 달라야 합니다. 간격이 반주기에서 MOSI의 지연을 뺀 것보다 짧아야 하므로, 이 파형에서는 50 − 2.5 = 47.5 ns, 약 21 MS/s입니다. 20 MS/s로 풀면 32비트를 다 잡고도 `falling, rising`이 섞여 나옵니다.
- **채널 사이의 시간 차이**: MOSI가 SCK보다 3 ns만 이르게 기록되어도 상승 에지 직후의 변화가 상승 에지 앞으로 넘어가고, 이 스크립트는 그것을 앞의 하강 에지 것으로 셉니다. 샘플을 빨리 뜰수록 오히려 잘 드러나므로 속도로는 해결되지 않습니다. 실제 장비에서는 어느 에지 **뒤**인지보다 어느 에지에 **가까운지**를 눈으로 봅니다.

넷째 줄은 더 느린 12 MS/s입니다. SCK의 반주기 50 ns보다 샘플 간격 83 ns가 길어서 클록 자체를 놓쳤고, 32비트가 6~7비트로 줄었습니다. 이때는 `MOSI changes after`도 믿을 수 없습니다. CS가 low인 동안의 비트 수가 8의 배수가 아니면 바이트를 읽지 말고 샘플 속도부터 올립니다. 다만 8의 배수라고 빠짐없이 잡았다는 뜻은 아니므로, 보낸 바이트 수와도 맞춰 봅니다.

마지막 줄은 정상 펌웨어를 **틀린** 규칙으로 푼 것입니다. 많은 경우 `DE 80 2C`가 나왔습니다. `EF 40 16`을 한 비트 왼쪽으로 민 값입니다. 아는 값이 밀려 보이면 decoder의 CPHA를 의심합니다.

## 어느 쪽을 고칠지 정하기

SPI라면 세 값을 나란히 적습니다. 펌웨어가 보내려던 값, 받는 칩의 규칙으로 푼 선 위의 값, 펌웨어 로그의 값입니다. 위에서부터 보고 처음 맞는 줄에서 멈춥니다.

| 선에서 보이는 것 | 뜻 | 볼 곳 |
|---|---|---|
| SCK나 CS가 움직이지 않음 | 전송이 시작되지 않음 | MCU의 클록, 핀 설정, 연결한 채널 |
| 비트 수가 보낸 바이트와 맞지 않음 | 샘플을 놓쳤거나 SCK에 잡음 | 샘플 속도, GND 연결, 그다음 오실로스코프 |
| MOSI가 받는 칩이 읽는 에지에서 바뀜 | MCU의 모드가 틀림 | `CPOL`과 `CPHA` |
| MOSI의 값이 보내려던 값과 다름 | MCU가 다른 값을 보냄 | 비트 순서, 버퍼, DMA |
| MOSI는 맞는데 MISO가 모두 1이나 0 | 칩이 대답하지 않음 | 칩의 전원, CS 배선, 아래의 BUSY |
| MISO도 맞는데 로그만 다름 | MCU가 잘못 받음 | 명령을 보내는 동안 받은 첫 바이트를 버렸는지, 받는 버퍼 |

### 대답이 없는 이유가 BUSY일 때

flash가 지우거나 쓰는 동안에는 상태 읽기(`05h`)와 일시 중지 말고는 명령을 무시합니다. ID 읽기도 무시되므로 고장과 똑같이 보입니다. `05h`를 보내고 돌아온 바이트를 봅니다. `03`이면 비트 0(`BUSY`)과 비트 1(`WEL`, 쓰기 허용)이 모두 1이라, 아직 일하는 중입니다.

얼마나 기다릴지는 데이터시트의 최대값으로 정합니다. Revision G의 값입니다.

| 작업 | 보통 | 최대 |
|---|---:|---:|
| 페이지 쓰기 | 0.4 ms | 3 ms |
| 4 KB 지우기 | 45 ms | 400 ms |
| 64 KB 지우기 | 150 ms | 2,000 ms |

timeout을 보통 값 근처인 50 ms로 두면 칩이 정상이어도 가끔 실패합니다. 최대값을 넘어서도 `BUSY`가 1일 때 고장을 의심합니다.

## UART — 틀린 baud도 오류 없이 풀립니다

SPI에서는 에지를 잘못 고르면 틀렸고, UART에서는 시간을 잘못 고르면 틀립니다. UART에는 클록 선이 없어 decoder에 baud를 알려 줘야 합니다. 같은 파형을 네 가지로 풀었습니다. framing error는 1이어야 할 stop 비트 자리가 0이었던 횟수입니다.

```bash
python3 decode.py good.vcd --baud 115200 --baud 57600 --baud 19200 --baud 9600
```

```text
shortest pulse 8.68 us = 115200 baud
UART 115200: 48 65 6C 6C 6F 0D 0A | framing errors 0
UART  57600: 82 C6 47 F3 | framing errors 3
UART  19200: 48 FE | framing errors 1
UART   9600: EF | framing errors 0
```

57600과 19200은 오류가 나서 틀린 줄 알 수 있습니다. 9600은 바이트가 틀렸는데도 **오류가 0**입니다. 보낸 시간이 9600의 한 프레임보다 짧아 stop 자리에 쉬는 선이 왔기 때문입니다. 길게 보내면 9600에서도 오류가 나올 수 있습니다. framing error가 없다는 것은 baud가 맞다는 증거가 아닙니다.

baud를 모를 때는 첫 줄처럼 가장 짧은 펄스를 잽니다. 8.68 µs면 115200입니다. 보낸 글자에 1비트짜리 펄스가 있어야 하므로, `U`(`0x55`)처럼 0과 1이 번갈아 나오는 글자를 보내면 확실합니다. 샘플 간격만큼 오차가 있습니다. 1 MS/s라면 8 µs나 9 µs로 보이므로, 폭을 정확히 재려면 여러 비트를 묶어 재고 나눕니다. 폭이 계산과 다를 때의 원인은 [10-05](/blog/embedded/modern-recipes/part10-05-uart-not-printing#글자는-나오는데-깨진다면)에 있습니다.

## I2C와 CAN에서 볼 것

I2C는 SDA와 SCL을, CAN은 transceiver의 MCU 쪽 핀을 잡습니다. CAN_H와 CAN_L은 두 선의 전압 차이로 값을 나타내므로 보통의 디지털 입력에 바로 연결하지 않습니다.

| 보이는 것 | 뜻 | 다음에 볼 것 |
|---|---|---|
| I2C 주소 뒤 NACK | 그 주소로 답한 칩이 없음 | 7비트 주소인지, 한 칸 민 값인지. MPU-6050의 `0x68`은 쓰기일 때 선 위에서 `0xD0` |
| I2C 쓰기 데이터 뒤 NACK | 칩이 그 바이트를 받지 않음 | 레지스터 번호, 칩이 바쁜지 |
| I2C 읽기의 마지막 바이트 뒤 NACK | 정상. controller가 그만 받겠다고 알림 | 없음 |
| decoder는 맞는데 MCU만 다르게 읽음 | 0과 1 사이의 전압을 서로 다르게 판정 | 상승 시간([1-06](/blog/embedded/modern-recipes/part1-06-i2c-hardware#3-느린-상승이-비트를-바꾼다)) |
| CAN_RX에서 ACK 슬롯이 1 | 제대로 받았다고 답한 노드가 없음 | 상대의 전원과 bit timing([5-10](/blog/embedded/modern-recipes/part5-10-can-communication)) |

CAN의 ACK은 **CAN_RX**에서 봅니다. 보내는 노드는 ACK 슬롯에서 항상 1을 내므로, CAN_TX만 잡으면 상대가 답했어도 ACK이 없는 것처럼 보입니다. CAN의 비트 시간 계산은 [1-10](/blog/embedded/modern-recipes/part1-10-can-electrical)에 있습니다.

## 보드에 연결하기

1. 장비 입력의 최대 전압과 판정 전압을 사양에서 확인합니다. 3.3 V 전용 입력에 5 V를 넣지 않습니다.
2. GND를 먼저, 재려는 신호 가까이에 연결합니다.
3. 샘플 속도를 정합니다. 가장 짧은 반주기에 샘플이 하나는 들어가야 클록을 놓치지 않습니다. 10 MHz SCK라면 반주기가 50 ns이므로 20 MS/s입니다. 이것은 최소 조건입니다. 데이터가 어느 에지에서 바뀌는지 보려면 더 빨라야 하고, 앞의 24 MS/s처럼 비트 수가 맞아도 바이트는 틀릴 수 있습니다. 그 실험에서는 500 MS/s가 되어야 바이트까지 늘 맞았습니다. 속도를 못 올리면 SCK를 낮춰 봅니다. 단, 낮춰서 증상이 사라지면 원인도 타이밍 쪽입니다.
4. 가끔 나는 문제는 trigger를 겁니다. trigger는 기록을 남길 순간의 조건입니다. `CS`의 하강처럼 단순한 조건은 모든 전송에 걸리므로, 펌웨어가 오류를 알아챈 순간 여분의 GPIO를 올리고 그 핀을 trigger로 쓰는 방법이 간단합니다.
5. 원인은 trigger보다 앞에 있으므로 pre-trigger, 즉 조건 이전의 기록을 남기게 합니다. 오류를 알아채는 데 걸리는 시간보다 길게 둡니다.

## 오실로스코프로 넘어갈 때

logic analyzer는 전압을 0과 1로 줄여 기록합니다. 다음은 그 과정에서 사라지므로 오실로스코프로 봅니다.

- 에지 뒤의 출렁임(ringing). SCK에서 심하면 에지가 하나 더 생겨 비트가 밀립니다. 반사의 계산은 [1-01](/blog/embedded/modern-recipes/part1-01-digital-signal-basics)에 있습니다.
- 느린 상승. 풀업, 용량, 핀의 구동 세기가 원인입니다([1-03](/blog/embedded/modern-recipes/part1-03-gpio-internals)).
- 0과 1의 전압이 상대 칩의 기준 안에 드는지. 3.3 V와 5 V를 섞은 보드에서 봅니다.

출렁임이 보이면 회로의 것인지 프로브의 것인지부터 가립니다. 프로브의 GND 선이 길수록 인덕턴스가 커져 빠른 에지에서 출렁임이 보이기 쉽습니다(Tektronix *ABCs of Probes*). GND를 짧게 바꿔 달았을 때 줄어들면 프로브의 몫입니다.

> ⚠️ 프로브를 걸면 증상이 사라짐

프로브의 용량과 GND 연결이 회로의 일부가 된 것입니다. 고쳐진 것이 아닙니다. 프로브를 떼면 다시 나는지, GND만 연결해도 사라지는지를 나눠 봅니다. GND만으로 사라지면 두 보드의 GND 연결을 봅니다.

## 실험에 쓴 파일

Icarus Verilog 13.0과 Python 3으로 실행했습니다. 두 파일을 같은 폴더에 두고 본문의 명령을 차례로 실행합니다. 실제 보드와 장비로는 확인하지 않았습니다. 이 모델에는 잡음과 느린 에지가 없고, 채널 사이의 시간 차이도 없습니다. 실제 장비라면 채널 사이의 시간 차이도 사양에서 확인합니다.

<details>
<summary>tb.v — 파형을 만드는 테스트벤치</summary>

```verilog
// tb.v: an MCU sends "Hello\r\n" on a UART, then reads the JEDEC ID of a flash over SPI.
// +cpha=0 is the mode the flash wants. +cpha=1 is a wrong setting in the firmware.
`timescale 1ns/1ps
module tb;
  reg tx = 1, sck = 0, mosi = 0, cs_n = 1;
  wire miso;
  pullup (miso);                      // the line reads 1 when the flash is not driving

  // Flash: takes DI on the rising edge, moves DO 6 ns after the falling edge.
  reg [7:0]  cmd = 0;
  reg [23:0] id = 24'hEF4016;
  reg        out = 1'bz;
  integer    n = 0;
  assign miso = cs_n ? 1'bz : out;
  always @(posedge sck) if (!cs_n) begin
    if (n < 8) cmd = {cmd[6:0], mosi};
    n = n + 1;
  end
  always @(negedge sck) if (!cs_n && n >= 8 && n < 32 && cmd == 8'h9F)
    out <= #6 id[31 - n];
  always @(posedge cs_n) begin n = 0; out = 1'bz; end

  // MCU
  integer cpha, i, k;
  reg [8*7-1:0] text = {"Hello", 8'h0D, 8'h0A};
  reg [31:0] send = 32'h9F000000, got = 0;
  reg [8*32-1:0] file;
  task uart_byte(input [7:0] b); begin
    tx = 0; #8680.556;
    for (k = 0; k < 8; k = k + 1) begin tx = b[k]; #8680.556; end
    tx = 1; #8680.556;
  end endtask

  initial begin
    if (!$value$plusargs("cpha=%d", cpha)) cpha = 0;
    if (!$value$plusargs("vcd=%s", file)) file = "cap.vcd";
    $dumpfile(file); $dumpvars(1, tx, sck, mosi, miso, cs_n);
    #20000;
    for (i = 6; i >= 0; i = i - 1) uart_byte(text[8*i +: 8]);
    #20000 cs_n = 0; if (cpha == 0) mosi = send[31];
    #50;
    for (i = 31; i >= 0; i = i - 1) begin            // 10 MHz
      sck = 1;
      if (cpha == 0) got[i] = miso; else mosi <= #2.5 send[i];
      #50 sck = 0;
      if (cpha == 1) got[i] = miso; else if (i > 0) mosi <= #2.5 send[i-1];
      #50;
    end
    cs_n = 1; #1000;
    $display("firmware log: JEDEC ID %h %h %h", got[23:16], got[15:8], got[7:0]);
    $finish;
  end
endmodule
```

</details>

<details>
<summary>decode.py — UART와 SPI decoder</summary>

```python
"""decode.py: read a VCD file and decode a UART line or an SPI bus."""
import argparse


def load(path):
    """Return {signal: [(time_ps, level), ...]}."""
    names, waves, now, header = {}, {}, 0, True
    lines = open(path).read()
    if '1ps' not in lines.split('$timescale')[1].split('$end')[0].replace(' ', ''):
        raise SystemExit('this script expects a 1ps timescale')
    for line in lines.splitlines():
        word = line.split()
        if not word:
            continue
        if header:
            if word[0] == '$var':
                names[word[3]] = word[4]
                waves[word[4]] = []
            header = word[0] != '$enddefinitions'
        elif word[0][0] == '#':
            now = int(word[0][1:])
        elif word[0][0] in '01xz' and word[0][1:] in names:
            waves[names[word[0][1:]]].append((now, int(word[0][0] == '1')))
    return waves


def resample(waves, rate_mhz, phase_ps):
    """Keep only what an analyzer sampling at this rate would have seen."""
    step = 1_000_000 / rate_mhz
    end = max(w[-1][0] for w in waves.values())
    start = waves['cs_n'][1][0] - 1_000_000 if len(waves['cs_n']) > 1 else 0
    seen = {}
    for name, wave in waves.items():
        k, level, out, t = 0, wave[0][1], [], start + phase_ps
        while t <= end:
            while k < len(wave) and wave[k][0] <= t:
                level = wave[k][1]
                k += 1
            if not out or out[-1][1] != level:
                out.append((t, level))
            t += step
        seen[name] = out
    return seen


def level_at(wave, t):
    level = wave[0][1]
    for when, value in wave:
        if when > t:
            break
        level = value
    return level


def uart(wave, baud):
    bit = 1e12 / baud
    out, bad, busy_until = [], 0, -1
    for (_, before), (t, now) in zip(wave, wave[1:]):
        if before == 1 and now == 0 and t >= busy_until:
            out.append(sum(level_at(wave, t + bit * (1.5 + k)) << k for k in range(8)))
            bad += level_at(wave, t + bit * 9.5) == 0      # stop bit must be 1
            busy_until = t + bit * 9.5
    return out, bad


def spi(waves, cpha, line):
    """CPOL = 0. CPHA = 0 reads on the rising edge, CPHA = 1 on the falling edge."""
    want = 1 if cpha == 0 else 0
    bits = [level_at(waves[line], t)
            for (_, before), (t, now) in zip(waves['sck'], waves['sck'][1:])
            if before != now and now == want and level_at(waves['cs_n'], t) == 0]
    whole = len(bits) // 8 * 8
    return [sum(b << (7 - i) for i, b in enumerate(bits[j:j + 8]))
            for j in range(0, whole, 8)], len(bits)


def moves(waves):
    """Count MOSI changes by the direction of the SCK edge just before them."""
    count = {'rising': 0, 'falling': 0}
    for t, _ in waves['mosi'][1:]:
        before = [now for when, now in waves['sck'][1:] if when <= t]
        if before and level_at(waves['cs_n'], t) == 0:
            count['rising' if before[-1] else 'falling'] += 1
    return count


def text(data):
    return ' '.join(f'{b:02X}' for b in data)


p = argparse.ArgumentParser()
p.add_argument('file')
p.add_argument('--baud', type=int, action='append', default=[])
p.add_argument('--cpha', type=int, action='append', default=[])
p.add_argument('--rate', type=float, action='append', default=[], help='MS/s')
a = p.parse_args()
w = load(a.file)

if a.baud:
    edges = [t for t, _ in w['tx']]
    shortest = min(y - x for x, y in zip(edges[1:], edges[2:]))
    print(f'shortest pulse {shortest / 1e6:.2f} us = {1e12 / shortest:.0f} baud')
for baud in a.baud:
    data, bad = uart(w['tx'], baud)
    print(f'UART {baud:6}: {text(data)} | framing errors {bad}')
if a.cpha and not a.rate:
    start = w['cs_n'][1][0]
    print(f"SCK is {level_at(w['sck'], start)} when CS falls, MOSI changes after SCK edges: {moves(w)}")
for cpha in a.cpha:
    if not a.rate:
        mosi, n = spi(w, cpha, 'mosi')
        miso, _ = spi(w, cpha, 'miso')
        print(f'SPI CPHA={cpha}: MOSI {text(mosi)} | MISO {text(miso)} | {n} bits')
    for rate in a.rate:
        count, side = {}, set()
        for i in range(20):                      # 20 start times within one sample period
            s = resample(w, rate, i * 1_000_000 / rate / 20)
            side |= {k for k, v in moves(s).items() if v}
            mosi, n = spi(s, cpha, 'mosi')
            miso, _ = spi(s, cpha, 'miso')
            key = f'{text(mosi[:1])} -> {text(miso[1:])}' if n == 32 else f'{n} bits'
            count[key] = count.get(key, 0) + 1
        best = sorted(count.items(), key=lambda kv: -kv[1])
        print(f'{rate:5.0f} MS/s CPHA={cpha}: ' + ' / '.join(f'{k} x{v}' for k, v in best[:3])
              + (f' / {len(best) - 3} more' if len(best) > 3 else '')
              + f" | MOSI changes after: {', '.join(sorted(side))}")
```

</details>

이 SPI decoder는 SCK가 low에서 쉬는 모드만 풉니다. 첫 줄의 `SCK is 0 when CS falls`가 1이면 결과를 쓰지 않습니다. 장비에 딸린 decoder라면 CPOL도 함께 맞춥니다.

## 정리

- decoder는 펌웨어가 아니라 **받는 칩의 데이터시트**에 맞춥니다. 펌웨어에 맞추면 펌웨어의 실수가 보이지 않습니다.
- 바이트보다 데이터가 바뀌는 에지를 먼저 봅니다. 바이트가 틀릴 만큼 느린 속도에서도 이것은 보일 때가 있습니다. 샘플 간격이 반주기보다 넉넉히 짧고 채널 사이의 시간 차이가 작아야 합니다.
- 오류 표시가 없다고 설정이 맞는 것은 아닙니다. 아는 값을 보내 확인합니다.
- 보낸 값, 선 위의 값, 받은 값이 처음 갈라지는 곳을 고칩니다.
- 전압이 의심되면 오실로스코프로 넘어갑니다.

다음 편은 [10-11: 로깅 시스템 설계](/blog/embedded/modern-recipes/part10-11-logging-system)입니다. 선 위의 신호 대신 펌웨어 안의 일을 기록합니다.

## 참고 자료

- [Winbond W25Q32JV 데이터시트, Revision G](https://www.winbond.com/resource-files/w25q32jv%20revg%2003272018%20plus.pdf): 6.1절 모드, 7.1절 `BUSY`, AC 특성 표
- [STM32F405/407 데이터시트 DS8626](https://www.st.com/resource/en/datasheet/stm32f407vg.pdf): SPI 특성 표의 `tv(MO)`와 `th(MO)`
- [NXP UM10204, Rev. 7.0](https://www.nxp.com/docs/en/user-guide/UM10204.pdf): 3.1.6절 ACK과 NACK
- [Tektronix ABCs of Probes, 60W-6053-17](https://download.tek.com/document/02_ABCs-of-Probes-Primer.pdf): 프로브 GND 선의 영향

## 관련 항목

- [10-09: 타이밍·Race 진단](/blog/embedded/modern-recipes/part10-09-timing-race-diag) — 관찰이 증상을 바꾸는 버그를 칩 안에서 볼 때
- [5-06: SPI OLED](/blog/embedded/modern-recipes/part5-06-spi-oled) — 명령과 데이터를 가르는 선까지 함께 볼 SPI 장치
- [1-11: RS-485와 RS-422](/blog/embedded/modern-recipes/part1-11-rs485-rs422) — UART 신호를 차동 버스로 보낼 때
