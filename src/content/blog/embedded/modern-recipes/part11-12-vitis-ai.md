---
title: "Vitis AI 분석 — DPU·xmodel·VART"
slug: "embedded/modern-recipes/part11-12-vitis-ai"
date: 2026-04-20T09:11:00
description: "연산이 13분의 1인 모델로 바꿔도 DPU에서 13배 빨라지지 않는 두 까닭을 엔진 폭과 공개된 지연으로 나눠 보고, 보드를 사기 전에 FPS를 어림하는 법과 보드에서 답이나 속도가 틀릴 때 볼 순서를 정합니다."
series: "Modern Embedded Recipes"
seriesOrder: 134
tags: [recipes, fpga, vitis-ai, dpu, edge-ai]
topics: ["embedded"]
---

## 한 줄 요약

> **DPU에서 모델의 속도는 총 연산 수만으로 정해지지 않습니다.** MobileNet_v2는 ResNet50보다 연산이 13분의 1인데 공개된 처리율은 3.9배뿐입니다. 까닭은 둘입니다. 연산의 7%인 depthwise convolution이 느린 엔진에서 계산 시간의 약 65%를 쓰고(어림한 값), 메모리 대기와 전처리처럼 연산을 줄여도 그만큼 줄지 않는 시간이 남습니다.

## 연산을 13분의 1로 줄였는데 4배만 빨라집니다

카메라 네 대의 영상을 60 FPS(초당 프레임 수)로 분류하려고 합니다. 초당 240장입니다. 보드는 Zynq UltraScale+ 계열이고, FPGA 쪽에 DPU(Deep Learning Processor Unit)를 올립니다. DPU는 CNN(합성곱 신경망)을 계산하는 AMD의 회로입니다. 모델마다 회로를 새로 만드는 [HLS](/blog/embedded/modern-recipes/part11-10-hls)와 달리, 회로는 그대로 두고 명령만 바꿔 여러 모델을 돌립니다.

처음 고른 ResNet50은 한 장에 7.7 GOP, 곧 곱셈과 덧셈을 합쳐 77억 번을 계산합니다. AMD가 ZCU102 보드에서 잰 값은 194 FPS라 모자랍니다. 그래서 0.59 GOP짜리 MobileNet_v2로 바꾸기로 했습니다. 연산이 13분의 1이니 2,500 FPS쯤 나올 테고, 그렇다면 훨씬 작은 보드로도 될 것 같습니다.

[PG338 v4.1](https://docs.amd.com/r/en-US/pg338-dpu)의 "Xilinx Model Zoo Performance" 표는 다르게 말합니다. PG338은 이 DPU(DPUCZDX8G)의 제품 설명서입니다. ZCU102에 B4096 코어 세 개를 넣고 287 MHz, 스레드 6개로 돌린 값입니다. 마지막 열은 그 표로 계산했습니다.

| 모델 | 한 장의 연산 (GOP) | FPS | 최고 성능 대비 |
|---|---:|---:|---:|
| YOLO-V3-VOC | 65.42 | 34.7 | 64% |
| ResNet50 | 7.7 | 194.1 | 42% |
| Inception-v1 | 3.16 | 472.5 | 42% |
| SSD_MobileNet_v2 | 6.57 | 113.3 | 21% |
| MobileNet_v2 | 0.59 | 747.3 | 12.5% |

최고 성능은 코어 하나가 한 클록에 4,096번 계산하므로 3 × 4,096 × 287 MHz = 3,527 GOPS(초당 10억 번)입니다. MobileNet_v2는 그중 12.5%만 씁니다. 이름에 MobileNet이 붙은 두 모델만 유난히 낮습니다. 이 까닭을 알면 보드를 고르기 전에 FPS를 어림할 수 있습니다.

읽는 데는 C나 Python과, CNN이 여러 층으로 이루어진다는 정도면 됩니다. 실수로 학습한 모델을 8비트 정수로 바꾸는 양자화는 [12-04](/blog/embedded/modern-recipes/part12-04-quantization)에서 다루고, 여기서는 DPU에 올리는 데 필요한 만큼만 씁니다.

### 새 제품이라면 지원 여부부터 확인합니다

먼저 확인할 것이 있습니다. *Vitis AI User Guide*(UG1414)의 최신판 6.2(2026-08-26)는 첫 쪽에서 스스로를 obsolete로 표시합니다. DPU를 쓰는 흐름은 더 이상 지원하지 않으니 NPU용 새 문서를 보라는 안내입니다. 새 제품이라면 DPU를 고르기 전에 지원 여부부터 AMD에 확인합니다.

이 글은 이미 DPU가 올라간 보드를 맡은 경우를 다룹니다. 기준은 UG1414 v3.5, PG338 v4.1, GitHub [`Xilinx/Vitis-AI`](https://github.com/Xilinx/Vitis-AI/tree/v3.5)의 `v3.5` 태그입니다. FPS와 지연은 모두 AMD가 공개한 값이고 직접 잰 것이 아닙니다. Python 두 개는 PC에서 돌린 출력을 실었고, Vitis AI 도구와 보드가 필요한 명령은 돌리지 않았습니다.

## DPU 안에는 폭이 다른 엔진이 있습니다

DPUCZDX8G의 이름 뒤에 붙는 B4096 같은 숫자는 convolution을 맡는 **conv 엔진**이 한 클록에 하는 연산 수입니다. 픽셀 8개, 입력 채널 16개, 출력 채널 16개를 한꺼번에 곱하고 더하므로 8 × 16 × 16 × 2 = 4,096입니다.

depthwise convolution은 사정이 다릅니다. 보통의 convolution은 출력 채널 하나를 만들 때 입력 채널을 모두 읽습니다. depthwise는 채널마다 따로 계산해서 출력 채널 하나에 입력 채널 하나만 씁니다. 연산이 크게 줄지만, 입력 16개 × 출력 16개로 짠 곱셈기 배열에는 채울 것이 없습니다. 그래서 DPU는 이 계산을 pooling을 맡는 **ALU 엔진**으로 보냅니다.

ALU 엔진의 폭은 v3.5 소스의 [`DPUCZDX8G_ISA1_B4096.prototxt`](https://github.com/Xilinx/Vitis-AI/blob/v3.5/src/vai_runtime/target_factory/targets/DPUCZDX8G_ISA1_B4096.prototxt)에 있습니다. 픽셀 4개 × 채널 16개, 한 클록에 곱셈 64개입니다. conv 엔진은 2,048개이므로 32배 차이입니다.

| 구성 | conv 엔진 (픽셀 × 입력 × 출력) | 곱셈/클록 | ALU 엔진 (픽셀 × 채널) | 곱셈/클록 |
|---|---|---:|---|---:|
| B4096 | 8 × 16 × 16 | 2,048 | 4 × 16 | 64 |
| B1600 | 8 × 10 × 10 | 800 | 4 × 10 | 40 |
| B1152 | 4 × 12 × 12 | 576 | 2 × 12 | 24 |

구성은 B512, B800, B1024, B1152, B1600, B2304, B3136, B4096 여덟 가지이고, 코어는 IP 하나에 네 개까지 넣습니다. ALU의 픽셀 폭은 만들 때 고를 수 있습니다. 표에는 PG338이 권하는 값, 곧 conv 엔진 픽셀 폭의 절반을 적었습니다.

칩의 크기가 넣을 수 있는 구성을 정합니다. PG338의 "DPUCZDX8G Peak Performance" 표에 있는 예입니다.

| 디바이스 | 구성 × 코어 수 | 클록 (MHz) | 최고 성능 (GOPS) |
|---|---|---:|---:|
| ZU2 | B1152 × 1 | 370 | 426 |
| ZU3 | B2304 × 1 | 370 | 852 |
| ZU5 | B4096 × 1 | 350 | 1,400 |
| ZU7EV | B4096 × 2 | 330 | 2,700 |
| ZU9 | B4096 × 3 | 333 | 4,100 |

ZCU102에는 ZU9가 있습니다. 이 표의 클록은 이론상 최고 성능을 내는 조건이므로, 보드의 값은 그 보드의 표에서 봅니다.

## 엔진 폭으로 계산 시간을 어림합니다

층마다 필요한 클록을 더하면 됩니다. 곱셈기 배열이 다 차지 않아도 한 클록은 한 클록이므로, 픽셀과 채널을 엔진 폭으로 나눈 뒤 올림합니다. 아래 스크립트에는 두 모델의 층 구성이 들어 있습니다. 다른 모델은 `resnet50()` 같은 함수를 하나 더 만들어 넣습니다.

```python title="dpu_cycles.py"
"""Rough compute-only time of two CNNs on one DPUCZDX8G core."""
MHZ = 287
# size: pixels and channels per clock on the conv engine, pixels on the ALU engine
CONFIG = {"B4096": (8, 16, 4), "B1600": (8, 10, 4), "B1152": (4, 12, 2)}


def blocks(n, size):
    return -(-n // size)            # round up


def conv(h, w, cin, cout, k):
    """Conv engine: pixels x input channels x output channels every clock."""
    ops = 2 * h * w * cin * cout * k * k
    return ops, blocks(h * w, PP) * blocks(cin, CH) * blocks(cout, CH) * k * k


def depthwise(h, w, ch, k):
    """ALU engine: pixels x channels every clock, no second channel dimension."""
    return 2 * h * w * ch * k * k, blocks(h * w, ALU_PP) * blocks(ch, CH) * k * k


def resnet50():
    yield "conv", conv(112, 112, 3, 64, 7)
    cin, size = 64, 56
    for mid, repeat in ((64, 3), (128, 4), (256, 6), (512, 3)):
        for i in range(repeat):
            if i == 0:
                yield "conv", conv(size, size, cin, mid * 4, 1)     # shortcut
            yield "conv", conv(size, size, cin, mid, 1)
            yield "conv", conv(size, size, mid, mid, 3)
            yield "conv", conv(size, size, mid, mid * 4, 1)
            cin = mid * 4
        size //= 2
    yield "conv", conv(1, 1, 2048, 1000, 1)


def mobilenet_v2():
    yield "conv", conv(112, 112, 3, 32, 3)
    cin, size = 32, 112
    for expand, cout, repeat, stride in (
            (1, 16, 1, 1), (6, 24, 2, 2), (6, 32, 3, 2), (6, 64, 4, 2),
            (6, 96, 3, 1), (6, 160, 3, 2), (6, 320, 1, 1)):
        for i in range(repeat):
            mid = cin * expand
            if expand > 1:
                yield "conv", conv(size, size, cin, mid, 1)
            if i == 0:
                size //= stride
            yield "depthwise", depthwise(size, size, mid, 3)
            yield "conv", conv(size, size, mid, cout, 1)
            cin = cout
    yield "conv", conv(7, 7, 320, 1280, 1)
    yield "conv", conv(1, 1, 1280, 1000, 1)


for config, (PP, CH, ALU_PP) in CONFIG.items():
    print(f"{config} at {MHZ} MHz")
    for name, layers in (("ResNet50", resnet50()), ("MobileNet_v2", mobilenet_v2())):
        ops = {"conv": 0, "depthwise": 0}
        ms = {"conv": 0, "depthwise": 0}
        for kind, (o, c) in layers:
            ops[kind] += o
            ms[kind] += c / (MHZ * 1000)
        total = sum(ops.values())
        print(f"  {name:<12} {total / 1e9:.2f} GOP, {sum(ms.values()):5.2f} ms"
              f"   depthwise: {100 * ops['depthwise'] / total:.1f}% of GOP,"
              f" {ms['depthwise']:.2f} ms")
```

```text
$ python3 dpu_cycles.py
B4096 at 287 MHz
  ResNet50     7.72 GOP,  7.68 ms   depthwise: 0.0% of GOP, 0.00 ms
  MobileNet_v2 0.60 GOP,  1.75 ms   depthwise: 6.9% of GOP, 1.13 ms
B1600 at 287 MHz
  ResNet50     7.72 GOP, 19.64 ms   depthwise: 0.0% of GOP, 0.00 ms
  MobileNet_v2 0.60 GOP,  3.56 ms   depthwise: 6.9% of GOP, 1.94 ms
B1152 at 287 MHz
  ResNet50     7.72 GOP, 27.80 ms   depthwise: 0.0% of GOP, 0.00 ms
  MobileNet_v2 0.60 GOP,  5.20 ms   depthwise: 6.9% of GOP, 3.08 ms
```

![ResNet50과 MobileNet_v2의 막대 비교. 연산은 7.72 GOP 대 0.60 GOP. B4096 코어의 계산 시간 어림은 7.68 ms 대 1.75 ms이고 depthwise가 1.13 ms다. 공개된 지연은 12.85 ms 대 4.09 ms이고 계산에 없는 시간이 5.17 ms와 2.34 ms다](/images/blog/modern-recipes/diagrams/part11-12-ops-vs-time.svg)

ResNet50에는 depthwise가 없습니다. MobileNet_v2에서는 연산의 6.9%뿐인 depthwise가 1.75 ms 가운데 1.13 ms를 씁니다. 그래서 연산은 12.8분의 1인데 계산 시간은 4.4분의 1에 그칩니다. 그림의 아래쪽은 뒤에서 볼 공개된 지연입니다. 회색은 이 계산에 들어 있지 않은 시간입니다.

계산 시간에서 줄일 곳은 depthwise입니다. 보통의 convolution을 아무리 줄여도 0.62 ms 안에서만 빨라집니다. 다만 계산 시간이 전부는 아닙니다.

### 실제는 어림한 값의 두 배쯤 걸립니다

이 계산에는 DDR에서 데이터를 기다리는 시간, 층을 바꾸는 시간, 전처리가 없습니다. 두 엔진이 차례로 돈다고 보았는데, 겹쳐 도는 구간이 있다면 실제는 이보다 짧아질 수도 있습니다. 그래서 공개된 값과 견줘 봅니다. Vitis AI v2.5 저장소의 [Model Zoo 성능 표](https://github.com/Xilinx/Vitis-AI/blob/v2.5/model_zoo/README.md)에는 구성이 다른 두 보드를 같은 287 MHz로 잰 값이 있습니다. 스레드 하나로 전처리까지 포함해 잰 지연입니다. v2.5 문서에 실려 있지만, 두 표는 이전의 AI SDK v2.0.4와 DPU V1.4.0으로 잰 것입니다.

| 보드 (구성) | 모델 | 계산 (ms) | 공개된 지연 (ms) | 비 |
|---|---|---:|---:|---:|
| ZCU102 (B4096) | ResNet50 | 7.68 | 12.85 | 1.7 |
| ZCU102 (B4096) | MobileNet_v2 | 1.75 | 4.09 | 2.3 |
| Ultra96 (B1600) | ResNet50 | 19.64 | 30.8 | 1.6 |
| Ultra96 (B1600) | MobileNet_v2 | 3.56 | 7.34 | 2.1 |

네 경우 모두 실제가 계산보다 1.6~2.3배 깁니다. ZCU102의 MobileNet_v2를 풀어 보면 두 번째 까닭이 보입니다.

| 4.09 ms의 내역 | 시간 (ms) | 출처 |
|---|---:|---|
| depthwise 계산 | 1.13 | 어림 |
| 나머지 convolution 계산 | 0.62 | 어림 |
| 계산에 없는 시간: 메모리 대기, 층 전환, 전처리 | 2.34 | 공개된 지연에서 뺀 값 |

depthwise가 한순간에 끝난다고 해도 2.96 ms가 남습니다. 12.85 ms인 ResNet50보다 4.3배 빠를 뿐입니다. 그래서 모델을 바꾸는 일만으로는 13배에 다가갈 수 없고, 데이터를 옮기고 준비하는 시간도 함께 줄여야 합니다.

배수가 이만큼 흔들리니 FPS를 정확히 맞히지는 못합니다. 안 되는 구성을 걸러 내는 데는 쓸 수 있습니다.

초당 240장으로 돌아갑니다. 한 장에 4.17 ms입니다.

| 구성 (코어 1개, 287 MHz) | 총 연산으로 나눈 FPS | 계산 시간 | 계산 시간의 1.6~2.3배로 본 FPS (스레드 1개) | 판단 |
|---|---:|---:|---:|---|
| B1152 (ALU 폭 2) | 550 | 5.20 ms | 84~120 | 계산만으로 이미 초과 |
| B1600 | 763 | 3.56 ms | 122~176 | 모자람 |
| B4096 | 1,954 | 1.75 ms | 248~357 | 후보. 여유가 작아 보드에서 확인 |

총 연산으로만 나누면 표에서 가장 작은 B1152도 두 배 넘게 남아 보입니다. 엔진 폭을 넣으면 답이 뒤집힙니다. B1152의 ALU를 4로 넓히면 계산은 3.67 ms로 줄어 4.17 ms 안에 들어오지만, 1.6배만 곱해도 5.9 ms라 여전히 모자랍니다.

이 FPS는 스레드 하나의 지연에서 나왔습니다. 스레드를 늘리면 전처리와 DPU 계산이 겹쳐 더 나올 수 있습니다. 마지막 줄은 같은 v2.5 표의 KV260 값으로 확인할 수 있습니다. B4096F라고 적힌 코어 하나를 300 MHz로 돌린 MobileNet_v2가 스레드 하나로 291 FPS, 여러 스레드로 337 FPS(1.16배)입니다.

구성을 고를 때 하나 더 봅니다. 작은 구성에서는 아예 돌지 않는 모델이 있습니다. PG338의 "Unsupported Models" 표를 보면 EfficientNet-B0는 B1152에서, VGG-16은 B4096을 뺀 모든 구성에서 지원하지 않습니다.

## 코어를 늘려도 그만큼 빨라지지 않습니다

같은 v2.5 표에서 코어가 하나인 KV260과 셋인 ZCU102를 비교했습니다. 두 보드는 클록이 다르므로 마지막 열은 같은 클록으로 환산해 계산했습니다. 두 표는 Vitis AI 2.5로 잰 것입니다. 여기의 ZCU102 값을 앞의 지연 표와 바로 비교하지는 않습니다. 앞 표는 이전 보드 판(0432055-04)의 7.7 GOP짜리 ResNet50이고, 여기는 새 보드 판(0432055-05)의 6.97 GOP짜리입니다.

| 모델 | KV260, 코어 1개, 300 MHz: 스레드 1개 / 여러 개 | ZCU102, 코어 3개, 281 MHz: 스레드 1개 / 여러 개 | 코어 3개의 효과 |
|---|---:|---:|---:|
| VGG-16 | 21.5 / 21.7 | 20.2 / 40.9 | 2.0배 |
| ResNet50 | 94.2 / 99.0 | 88.0 / 191.1 | 2.1배 |
| MobileNet_v2 | 290.6 / 336.8 | 268.1 / 707.0 | 2.2배 |
| MobileNet_v1 0.25 (128 × 128) | 1,470 / 2,429 | 1,333 / 4,754 | 2.1배 |

여기서 두 가지를 읽습니다.

**스레드 하나로는 코어 하나도 못 채울 때가 있습니다.** 맨 아래의 작은 모델은 코어가 하나인데도 스레드를 늘리자 1.7배가 됐습니다. 스레드 하나가 전처리를 하는 동안 DPU가 놀기 때문입니다. 큰 VGG-16은 거의 그대로입니다.

**코어 셋은 셋만큼 일하지 못합니다.** VGG-16은 전처리 몫이 작은데도 2.0배에 그칩니다. PG338은 코어 여럿이 함께 돌면 I/O 대역이 모자라 저마다 최고 성능을 내지 못할 수 있다고 설명합니다. 같은 문서에서 B4096 코어 하나가 ResNet50에 쓰는 대역은 평균 3,132 MB/s, 최고 5,298 MB/s입니다. 셋이면 평균만 합쳐도 9.4 GB/s입니다. 카메라 DMA(Direct Memory Access)가 같은 DDR을 쓰면 남는 몫은 더 줄어듭니다.

그러니 보드에서 처음 잴 때는 스레드를 1개부터 코어 수의 두 배까지 늘려 봅니다. 어디서 멈추는지가 다음에 볼 곳을 알려 줍니다.

## 모델을 보드에 올립니다

어림이 끝났으면 실제로 올립니다. 순서는 다섯 단계입니다.

1. **DPU가 든 bitstream을 보드에 올립니다.** 이미 있는 보드라면 `xdputil query`로 구성과 fingerprint를 확인합니다.
2. **inspect:** 어느 층이 DPU에서, 어느 층이 CPU에서 돌지 미리 봅니다.
3. **양자화:** 실수 모델을 8비트 정수로 바꿉니다.
4. **컴파일:** 보드의 DPU 구성에 맞는 명령을 만들어 xmodel 파일에 담습니다.
5. **실행:** 보드에서 VART(Vitis AI Runtime)로 xmodel을 부릅니다.

### 학습하기 전에 inspect부터 합니다

DPU가 못 하는 층은 CPU로 갑니다. 그런 층이 그래프 한가운데 있으면 DPU가 맡는 부분이 둘로 쪼개지고, 데이터가 DPU와 CPU 사이를 오가야 합니다. inspector는 층마다 어디서 도는지와 CPU로 가는 까닭을 적어 줍니다. weight가 정해지지 않은 모델도 검사할 수 있으니 긴 학습을 시작하기 전에 돌립니다.

```python
import torch
from pytorch_nndct.apis import Inspector

inspector = Inspector("0x101000016010407")         # fingerprint of the target DPU
inspector.inspect(model, torch.randn([1, 3, 224, 224]), device=torch.device("cpu"))
```

이름 대신 fingerprint를 넘긴 까닭은 컴파일에서 설명합니다. 아직 보드가 없다면 사려는 보드의 예제 `arch.json`에 적힌 값으로 먼저 검사하고, 보드가 오면 읽은 값으로 다시 돌립니다. 위의 값은 ZCU102 예제의 것입니다. `device`의 기본값은 `cuda`이므로 GPU가 없으면 반드시 적습니다.

### 양자화는 같은 코드를 두 번 돌립니다

첫 번째는 `calib` 모드입니다. 대표 이미지를 흘려 층마다 값의 범위를 재고 `Quant_info.json`에 적습니다. UG1414는 100~1,000장이면 대개 충분하고 정답은 없어도 된다고 합니다. 두 번째는 `test` 모드입니다. 정수로 바꾼 모델의 정확도를 확인하고 xmodel을 내보냅니다.

```python
import torch
from pytorch_nndct.apis import torch_quantizer

dummy = torch.randn(1, 3, 224, 224)

# run 1: measure ranges
quantizer = torch_quantizer("calib", model, (dummy,), device=torch.device("cpu"))
for img in calib_loader:                 # 100-1000 images, no labels
    quantizer.quant_model(img)
quantizer.export_quant_config()          # writes quantize_result/Quant_info.json

# run 2: check accuracy, then export with batch size 1
quantizer = torch_quantizer("test", model, (dummy,), device=torch.device("cpu"))
evaluate(quantizer.quant_model, val_loader)
quantizer.export_xmodel(output_dir="quantize_result", deploy_check=False)
```

대표 이미지는 배포할 카메라에서 얻고, 전처리도 추론할 때와 같게 합니다. 이것이 어긋나면 얼마나 틀리는지는 [12-04](/blog/embedded/modern-recipes/part12-04-quantization)에 실험이 있습니다. MobileNet 계열은 양자화 뒤에 정확도가 더 떨어질 수 있습니다. UG1414는 이때 fast finetune을 먼저 해 보라고 합니다.

`torch_quantizer`에는 `quant_config_file`이라는 인자가 있습니다. 이름이 비슷하지만 `Quant_info.json`을 넣는 자리가 아닙니다. 비트 폭이나 반올림 방식을 정한 설정 파일용입니다. `test` 모드는 `calib` 결과를 `quantize_result/`에서 알아서 읽습니다.

### 컴파일할 때는 보드의 fingerprint에 맞춥니다

컴파일러에는 xmodel과 함께 보드의 DPU가 어떤 것인지 적은 `arch.json`을 넘깁니다.

```bash
vai_c_xir -x quantize_result/ResNet_int.xmodel -a arch.json -o compiled -n resnet50
```

`arch.json`에 적는 fingerprint는 DPU의 종류와 구성을 담은 64비트 값입니다. B4096이라는 이름만 같아서는 모자랍니다. v3.5 저장소 안에서도 두 값이 나옵니다.

| 어디에 있나 | fingerprint |
|---|---|
| ZCU102 예제의 [`arch.json`](https://github.com/Xilinx/Vitis-AI/blob/v3.5/examples/waa/apps/resnet50/pre_built_flow/DPUCZDX8G_zcu102/config_file/arch.json) | `0x101000016010407` |
| `DPUCZDX8G_ISA1_B4096`이라는 이름으로 등록된 구성 | `0x101000056010407` |

다른 것은 30번 비트 하나입니다. [`create_target_DPUCZDX8G_ISA1.cpp`](https://github.com/Xilinx/Vitis-AI/blob/v3.5/src/vai_runtime/target_factory/src/create_target_DPUCZDX8G_ISA1.cpp)를 보면 이 비트는 argmax 회로가 있는지를 뜻합니다. 엔진 폭이 같은 B4096이라도 선택 기능 하나가 다르면 다른 DPU입니다. VART는 실행할 때 두 값을 비교하고, 다르면 `CHECK fingerprint fail!`과 함께 보드의 값으로 다시 컴파일하라고 알리고 멈춥니다. 다만 Vivado 흐름으로 만든 DPU는 보드 쪽 값이 0으로 읽혀 [검사를 건너뜁니다](https://github.com/Xilinx/Vitis-AI/blob/v3.5/src/vai_runtime/vart/dpu-runner/src/dpu_runner_base_imp.cpp#L717-L742). 이때는 틀린 xmodel도 경고 없이 실행될 수 있으니 설계한 쪽에 구성을 확인합니다.

inspect와 컴파일에는 모두 이름이 아니라 보드에서 읽은 값을 씁니다. `arch.json`에는 이렇게 적습니다.

```json title="arch.json"
{"fingerprint":"0x101000016010407"}
```

### 스레드마다 runner를 하나씩 만듭니다

DPU를 부르는 객체가 runner입니다. UG1414는 스레드를 여럿 쓰려면 runner도 스레드마다 만들라고 합니다. 볼 곳은 두 군데입니다. `make_runner()`는 xmodel에서 DPU가 맡는 부분을 골라내는데, 둘 이상이면 멈춰서 중간에 CPU 층이 끼었다고 알립니다. `infer()`는 정수로 바꾼 입력을 넣고 끝나기를 기다립니다.

```python title="run_dpu.py"
import numpy as np
import vart
import xir


def make_runner(path):
    graph = xir.Graph.deserialize(path)
    parts = [s for s in graph.get_root_subgraph().toposort_child_subgraph()
             if s.has_attr("device") and s.get_attr("device").upper() == "DPU"]
    if len(parts) != 1:
        raise SystemExit(f"{len(parts)} DPU parts: some layers run on the CPU")
    return graph, vart.Runner.create_runner(parts[0], "run")   # one per thread


def infer(runner, image):
    """image: normalised float array in the layout of the input tensor."""
    it, ot = runner.get_input_tensors()[0], runner.get_output_tensors()[0]
    scaled = image * 2.0 ** it.get_attr("fix_point")
    data = np.empty(tuple(it.dims), dtype=np.int8, order="C")
    data[0] = np.clip(np.rint(scaled), -128, 127)              # limit, then convert
    out = np.empty(tuple(ot.dims), dtype=np.int8, order="C")
    job = runner.execute_async([data], [out])
    runner.wait(job)
    return out[0] * 2.0 ** -ot.get_attr("fix_point")
```

`graph`를 함께 돌려주는 것은 runner가 도는 동안 버려지지 않게 하려는 것입니다. C++에서는 `execute_async()`가 작업 번호와 상태를 쌍으로 돌려줍니다. `runner->wait((int)job.first, -1)`처럼 번호를 꺼내 넘기고, 제한 시간이 음수면 끝날 때까지 기다립니다.

<details>
<summary>C++에서 스레드마다 runner 하나씩</summary>

`queue_pop()`과 `result_push()`는 응용의 프레임 큐입니다. `frame.in`과 `frame.out`에는 입력과 출력 `TensorBuffer` 포인터를 담습니다. v3.5의 [`runner.hpp`](https://github.com/Xilinx/Vitis-AI/blob/v3.5/src/vai_runtime/vart/runner/include/vart/runner.hpp)에 맞춰 썼고, 컴파일하거나 보드에서 돌리지는 않았습니다.

```cpp
auto graph = xir::Graph::deserialize("compiled/resnet50.xmodel");
const xir::Subgraph *dpu = nullptr;
for (auto *s : graph->get_root_subgraph()->children_topological_sort())
    if (s->has_attr("device") && s->get_attr<std::string>("device") == "DPU")
        dpu = s;                                  // expects exactly one DPU part

std::vector<std::unique_ptr<vart::Runner>> runners;
for (int i = 0; i < n_threads; i++)
    runners.emplace_back(vart::Runner::create_runner(dpu, "run"));

std::vector<std::thread> workers;
for (int i = 0; i < n_threads; i++)
    workers.emplace_back([&, i] {
        while (running) {                         // std::atomic<bool>
            auto frame = queue_pop();
            auto job = runners[i]->execute_async(frame.in, frame.out);
            runners[i]->wait((int)job.first, -1);
            result_push(frame);
        }
    });
for (auto &w : workers) w.join();
```

</details>

## 밝은 픽셀이 음수가 될 때

위 코드에서 `np.clip`이 중요합니다. DPU의 입력은 `int8`이고, 실수에 2의 `fix_point`제곱을 곱해 정수로 만듭니다. v3.5의 [`resnet50.py`](https://github.com/Xilinx/Vitis-AI/blob/v3.5/examples/vai_runtime/resnet50_mt_py/resnet50.py) 예제는 평균을 빼고 이 배율을 곱한 뒤, 범위를 확인하지 않고 바로 `astype(np.int8)`로 바꿉니다. 이 예제가 빼는 파란색 평균 104로 계산해 봤습니다.

```python title="int8_input.py"
import numpy as np

MEAN_B = 104.0                               # blue-channel mean in the example
pixels = np.array([0, 104, 230, 232, 255], dtype=np.uint8)

for fix_point in (0, -1):
    scaled = (pixels - MEAN_B) * 2.0 ** fix_point
    as_example = scaled.astype(np.int8)
    limited = np.clip(np.rint(scaled), -128, 127).astype(np.int8)
    print(f"fix_point {fix_point:2d}  scaled {scaled}")
    print(f"              astype {as_example}  clip first {limited}")
```

```text
$ python3 int8_input.py        # NumPy 2.5.5 on arm64
fix_point  0  scaled [-104.    0.  126.  128.  151.]
              astype [-104    0  126 -128 -105]  clip first [-104    0  126  127  127]
fix_point -1  scaled [-52.    0.   63.   64.   75.5]
              astype [-52   0  63  64  75]  clip first [-52   0  63  64  76]
```

`fix_point`가 0이면 픽셀 232부터 부호가 뒤집힙니다. 가장 밝은 255는 -105가 되어, DPU에게는 검은색에 가까운 값으로 보입니다. 어두운 사진에서는 멀쩡하고 하늘이나 조명이 들어온 사진에서만 틀리므로 모델 탓으로 보이기 쉽습니다. `fix_point`가 -1이면 255도 범위에 들어와 드러나지 않습니다. 모델을 다시 양자화해 `fix_point`가 바뀌면 그때 나타날 수도 있으니, 값과 상관없이 자르고 바꿉니다.

## 보드에서 느리거나 답이 틀릴 때

속도는 DPU만 따로 재는 것부터 시작합니다. `xdputil benchmark`의 마지막 인자는 스레드 수입니다. `-i`는 xmodel의 몇 번째 부분을 잴지 고릅니다. CPU 부분까지 세는 번호이므로 `xdputil xmodel -l`로 DPU 부분을 먼저 찾습니다.

```bash
xdputil query                                   # configuration and fingerprint
xdputil xmodel -l compiled/resnet50.xmodel      # list the parts and where they run
xdputil benchmark compiled/resnet50.xmodel -i 1 1   # part 1 is the DPU here
xdputil benchmark compiled/resnet50.xmodel -i 1 6
```

`benchmark`는 전처리 없이 DPU에 맡긴 시간만 잽니다. 앞의 1.6~2.3배는 전처리까지 넣은 지연에서 나온 배수이므로, 여기서는 그보다 작아야 합니다.

예제 `resnet50.py`가 출력하는 FPS를 제품의 FPS로 읽으면 안 됩니다. 이미지는 시간을 재기 전에 모두 읽어 바꿔 놓고, softmax와 순위 계산은 주석으로 막혀 있습니다. 카메라에서 결과까지의 FPS는 따로 재야 합니다.

| 보이는 것 | 뜻 | 다음에 할 일 |
|---|---|---|
| 스레드 1개로 잰 `benchmark`가 목표보다 느리고, 한 장의 시간이 계산 시간에 가까움 | DPU는 제 속도로 돌고 있음 | 모델의 depthwise를 줄이거나 더 큰 구성 |
| 스레드 1개로 잰 `benchmark`의 한 장 시간이 계산 시간보다 크게 김 | 메모리 대기나 CPU로 간 층 | DPU 부분의 개수, 같은 DDR을 쓰는 DMA |
| 스레드를 늘려도 그대로 | 코어가 이미 다 참 | 코어 수, 메모리 대역 |
| `benchmark`는 빠른데 전체가 느림 | 전처리나 후처리가 병목 | 프레임마다 단계별 시간을 재서 CPU 쪽을 고침 |
| 실행하자마자 `CHECK fingerprint fail!` | 다른 DPU용 xmodel | `xdputil query`의 값으로 다시 컴파일 |
| 밝은 장면에서만 답이 틀림 | 입력이 `int8` 범위를 넘음 | 자른 뒤 변환 |
| `test` 모드에서도 답이 틀림 | 양자화 문제 | [12-04](/blog/embedded/modern-recipes/part12-04-quantization)의 순서로 원인 가르기 |
| `test` 모드는 맞는데 보드만 틀림 | 전처리 차이나 실행 문제 | UG1414 "DPU Debug with VART"로 같은 입력의 결과 비교 |

DPU를 직접 Vivado 설계에 넣는다면 포트 연결도 속도에 영향을 줍니다. 코어마다 128비트 데이터 포트가 둘, 32비트 명령 포트가 하나 있습니다. PG338은 데이터 포트를 PS(프로세서 쪽)의 포트에 되도록 하나씩 직접 잇고, 명령 포트들은 interconnect 하나로 모아 `S_AXI_LPD`에 이으라고 합니다. PS 포트의 종류는 [11-04](/blog/embedded/modern-recipes/part11-04-axi)에 있습니다.

## 정리

- DPU의 최고 성능은 conv 엔진의 값입니다. depthwise convolution은 B4096에서 32배 좁은 ALU 엔진이 맡습니다.
- 층마다 픽셀과 채널을 엔진 폭으로 나눠 올림하고 더하면 계산 시간이 나옵니다. 공개된 네 지연은 그 1.6~2.3배였습니다. MobileNet_v2에서는 계산에 없는 시간이 절반을 넘습니다.
- 계산 시간만으로 목표를 넘는 구성은 버립니다. 통과한 구성은 보드에서 잽니다.
- 코어 셋은 공개된 네 모델에서 하나의 2.0~2.2배였습니다. 전처리와 메모리 대역도 함께 나눠 쓰기 때문입니다.
- xmodel은 이름이 아니라 보드에서 읽은 fingerprint로 컴파일합니다.
- 입력은 `int8` 범위로 자른 뒤 바꿉니다.
- DPU 흐름은 AMD가 지원을 끝낸 상태입니다. 새 제품이라면 지원 여부부터 확인합니다.

다음 편은 **OpenCL on FPGA**입니다.

## 참고 자료

- [PG338 v4.1: DPUCZDX8G for Zynq UltraScale+ MPSoCs](https://docs.amd.com/r/en-US/pg338-dpu) — 구성, depthwise(ALU), 성능 표, 대역 표, 지원하지 않는 모델
- [UG1414 v3.5: Vitis AI User Guide](https://docs.amd.com/r/3.5-English/ug1414-vitis-ai) — inspector, 양자화, 컴파일, VART
- [Vitis AI v2.5 Model Zoo](https://github.com/Xilinx/Vitis-AI/blob/v2.5/model_zoo/README.md) — 보드별 스레드 1개와 여러 개의 FPS
- [MobileNetV2 논문](https://arxiv.org/abs/1801.04381) — 스크립트에 넣은 층 구성(Table 2)

## 관련 항목

- [11-10: Vitis HLS](/blog/embedded/modern-recipes/part11-10-hls) — DPU로 안 되는 전처리나 층을 직접 회로로 만들 때
- [11-13: OpenCL on FPGA](/blog/embedded/modern-recipes/part11-13-opencl-fpga) — 호스트 프로그램이 직접 만든 커널을 부르는 방법
- [12-01: Edge Inference](/blog/embedded/modern-recipes/part12-01-edge-inference) — FPGA 말고 GPU나 NPU를 고를지 정할 때
- [12-02: Edge 추론 Pipeline 측정](/blog/embedded/modern-recipes/part12-02-edge-pipeline-measurement) — 카메라부터 결과까지 단계별로 시간을 재는 법
- [12-04: Quantization](/blog/embedded/modern-recipes/part12-04-quantization) — INT8로 바꾼 뒤 답이 틀릴 때 원인을 가르는 순서
