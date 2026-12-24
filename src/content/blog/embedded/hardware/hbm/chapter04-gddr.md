---
title: "GDDR6·GDDR6X·GDDR7 — PAM 신호의 전송률과 전압 여유"
slug: "embedded/hardware/hbm/chapter04-gddr"
date: 2026-05-16T09:04:00
description: "메모리 속도를 올렸는데 게임이 느려진 사례에서 출발해, NRZ·PAM4·PAM3이 시간·전압·선 가운데 무엇을 내주는지 계산하고 오버클록을 멈출 지점을 정합니다."
series: "HBM·GDDR 심화"
seriesOrder: 4
tags: [gddr, gddr6, gddr7, pam3]
draft: false
topics: ["embedded", "embedded/hardware"]
---

## 한 줄 요약

> **GDDR의 pin을 더 빠르게 돌리려면 시간, 전압, 선 가운데 무언가를 내줘야 합니다.** PAM4는 이웃한 전압의 간격을 3분의 1로 줄여 시간을 벌었습니다. PAM3은 간격을 절반까지만 줄이고, 모자란 만큼 선을 더 깔았습니다. 여유가 모자라기 시작하면 GDDR6X와 GDDR7을 쓰는 NVIDIA 카드는 틀린 데이터를 다시 보냅니다. 그래서 클록을 올려도 속도가 떨어질 수 있습니다.

## 어떤 문제를 푸는가

RTX 3080의 GDDR6X는 pin마다 19 Gbps로 돕니다. [The FPS Review](https://www.thefpsreview.com/2020/10/15/nvidia-geforce-rtx-3080-fe-overclocking/2)가 이 속도를 올려 봤습니다. 21 Gbps까지는 문제가 없어 보였습니다. 더 올려 22 Gbps가 되자 게임이 58 FPS에서 52 FPS로 떨어졌습니다. 리뷰는 메모리가 틀린 데이터를 바로잡느라 느려졌다고 봤습니다. 이 설명이 맞는지는 뒤에서 계산해 봅니다.

사양표만 보면 이런 일이 생길 수 없습니다. 대역폭은 `데이터 선 수 × pin rate ÷ 8`이므로 pin rate가 오르면 함께 올라야 합니다. 이 글은 **pin을 더 빠르게 돌리면 무엇이 먼저 모자라는지**를 다룹니다. 답을 알면 두 가지가 풀립니다. GDDR의 신호가 2단계에서 4단계로 갔다가 왜 3단계로 돌아왔는지, 그리고 내 카드의 메모리 속도를 어디까지 올려야 이득인지입니다.

GDDR(Graphics DDR)은 선 하나의 속도를 높인 그래픽용 DRAM입니다. [Ch 1](/blog/embedded/hardware/hbm/chapter01-overview)에서 본 것처럼 chip은 GPU 둘레의 PCB에 하나씩 따로 붙고, chip 하나의 폭은 32-bit입니다. 사양표에 192-bit라고 적힌 카드라면 32-bit 묶음 6개를 쓴다는 뜻입니다. PCB에 깔 수 있는 선은 수백 개로 묶여 있어서, 대역폭을 키우려면 선 하나의 속도를 올려야 합니다. GDDR과 HBM 가운데 무엇을 고를지는 Ch 1에서 정합니다. 여기서는 선에서 일어나는 일만 봅니다.

코드는 Node.js v24.23.0에서 실행했습니다. GDDR 장치에서 직접 잰 값은 없습니다. 제품의 값은 제조사 자료에서, 측정값은 링크한 리뷰에서 가져왔고 나머지는 계산입니다.

## 더 많이 보내는 방법

선에 전압을 한 번 걸어 두는 시간을 UI(Unit Interval)라고 하고, 그동안 보내는 전압 하나를 symbol이라고 합니다. 받는 쪽은 UI마다 전압을 한 번 재서 어느 단계인지 고릅니다. 더 많이 보내려면 UI를 줄이거나, 전압의 단계를 늘려 symbol 하나에 bit를 더 담거나, 선을 더 깝니다.

| 신호 방식 | 전압 단계 | symbol당 bit | 이웃한 단계의 간격 | 쓰는 메모리 |
|---|---:|---:|---:|---|
| NRZ(Non-Return to Zero) | 2 | 1 | 100% | GDDR6 |
| PAM3 | 3 | 1.5 | 50% | GDDR7 |
| PAM4 | 4 | 2 | 33% | GDDR6X |

PAM은 펄스 진폭 변조(Pulse Amplitude Modulation)이고 뒤의 숫자가 단계 수입니다. 간격은 가장 낮은 전압부터 가장 높은 전압까지를 100%로 두고 고르게 나눈 값입니다. 단계가 넷이면 그 사이가 셋이므로 3분의 1입니다.

![NRZ·PAM4·PAM3의 파형을 같은 symbol 폭과 같은 전압 폭으로 그린 개념도. NRZ는 두 단계, PAM4는 네 단계, PAM3은 세 단계의 전압을 오감](/images/blog/hardware/hbm/diagrams/ch04-signaling.svg)

파형의 모양만 비교하는 그림이라 세 줄의 시간 폭은 실제와 다릅니다. PAM3의 1.5 bit는 symbol 두 개로 3 bit를 보낸다는 뜻입니다([JEDEC의 GDDR7 발표](https://www.jedec.org/news/pressreleases/jedec-publishes-gddr7-graphics-memory-standard)).

### PAM3은 선을 더 씁니다

GDDR7의 속도를 1.5로 나누면 초당 symbol 수가 나올 것 같습니다. 그런데 그렇게 하면 틀립니다. 사양표의 Gbps는 8-bit 묶음에 선이 8개라고 치고 나눈 값인데, 실제로 데이터를 나르는 선은 더 많기 때문입니다.

메모리는 한 번에 32 B, 곧 256 bit를 옮깁니다. 8-bit 묶음 하나가 이것을 보내는 방법은 다음과 같습니다.

| 메모리 | 데이터 선 | 보조 선 | 선마다 보내는 symbol | 자료 |
|---|---:|---:|---:|---|
| GDDR6 (NRZ) | 8 | 2 | 32 | [Micron GDDR6X 자료](https://web.archive.org/web/2021/https://media-www.micron.com/-/media/client/global/documents/products/technical-marketing-brief/gddr6x_pam4_2x_speed_tech_brief.pdf) |
| GDDR6X (PAM4) | 8 | 2 | 16 | 같은 자료 |
| GDDR7 (PAM3) | 10 | 1 | 16 | [Cadence의 GDDR7 설명](https://web.archive.org/web/20261013224615/https://community.cadence.com/cadence_blogs_8/b/fv/posts/gddr7-feature-highlights-of-memory-of-choice-for-graphics-high-bandwidth-apps) |

보조 선은 오류 검사 값과, 신호를 다루기 쉽게 바꾼 정보를 나릅니다. PAM4는 선 8개에 symbol 16개씩이면 `8 × 16 × 2 = 256` bit가 됩니다. PAM3으로 같은 일을 하면 `8 × 16 × 1.5 = 192` bit뿐입니다. 그래서 GDDR7은 데이터 선을 10개로 늘리고 보조 선에도 남는 데이터를 싣습니다. NVIDIA가 낸 [부호화 특허](https://patents.google.com/patent/US12135607B2/en)도 PAM3은 symbol에 담는 양이 PAM4보다 적어서, 같은 주파수로 같은 양을 보내려면 pin이 더 필요하다고 설명합니다.

Micron의 [GDDR7 자료](https://web.archive.org/web/20250405084126/https://www.micron.com/content/dam/micron/global/public/products/product-flyer/gddr7-product-brief.pdf)로도 확인할 수 있습니다. 32 Gbps 제품은 128 GB/s를 channel 네 개로 나누므로 channel마다 32 GB/s이고, 32 B를 보내는 데 1 ns가 걸립니다. 그동안 symbol 16개가 지나가니 하나에 62.5 ps입니다.

### 같은 등급의 카드 세 장을 비교합니다

이 계산을 실제 카드에 적용해 봅시다. [NVIDIA의 Blackwell 백서](https://images.nvidia.com/aem-dam/Solutions/geforce/blackwell/nvidia-rtx-blackwell-gpu-architecture.pdf)는 RTX 3070, 4070, 5070의 사양을 표 하나에 나란히 싣습니다. 세 장이 쓰는 메모리가 차례로 GDDR6, GDDR6X, GDDR7입니다.

```js title="gddr-eye.mjs"
// Time per symbol and voltage step for one byte lane (8 data bits wide on paper) moving 32 bytes.
const ENCODINGS = {
  NRZ:  { levels: 2, symbols: 32, wires: 10 },   // GDDR6:  8 data + 2 helper wires
  PAM4: { levels: 4, symbols: 16, wires: 10 },   // GDDR6X: 8 data + 2 helper wires
  PAM3: { levels: 3, symbols: 16, wires: 11 },   // GDDR7: 10 data + 1 helper wire
};

export function eye(gbps, name) {
  const { levels, symbols, wires } = ENCODINGS[name];
  const burstNs = 32 / gbps;                     // 256 bits / (8 lanes * gbps)
  const ps = burstNs / symbols * 1000;
  return { ps, gbaud: 1000 / ps, step: 1 / (levels - 1), wires };
}

const CARDS = [
  // name, encoding, Gbps per pin, data width in bits
  ["RTX 3070, GDDR6",  "NRZ",  14, 256],
  ["RTX 4070, GDDR6X", "PAM4", 21, 192],
  ["RTX 5070, GDDR7",  "PAM3", 28, 192],
];

function show(label, gbps, name, tail = "") {
  const { ps, gbaud, step, wires } = eye(gbps, name);
  console.log(label.padEnd(16), name.padEnd(4), `${gbps} Gbps`,
    `${gbaud.toFixed(1).padStart(4)} Gbaud ${ps.toFixed(1)} ps`,
    `step ${(step * 100).toFixed(0).padStart(3)}% ${wires} wires`, tail);
}

if (import.meta.main) {
  for (const [label, name, gbps, width] of CARDS)
    show(label, gbps, name, `${gbps * width / 8} GB/s`);
  console.log("\nthe same 28 Gbps, three ways");
  for (const name of ["NRZ", "PAM4", "PAM3"]) show("", 28, name);
  console.log("\nfastest rate if one symbol needs 62.5 ps");
  for (const [name, { symbols }] of Object.entries(ENCODINGS))
    console.log(name.padEnd(4), 32 / (62.5 / 1000 * symbols), "Gbps");
}
```

```text
$ node gddr-eye.mjs
RTX 3070, GDDR6  NRZ  14 Gbps 14.0 Gbaud 71.4 ps step 100% 10 wires 448 GB/s
RTX 4070, GDDR6X PAM4 21 Gbps 10.5 Gbaud 95.2 ps step  33% 10 wires 504 GB/s
RTX 5070, GDDR7  PAM3 28 Gbps 14.0 Gbaud 71.4 ps step  50% 11 wires 672 GB/s

the same 28 Gbps, three ways
                 NRZ  28 Gbps 28.0 Gbaud 35.7 ps step 100% 10 wires
                 PAM4 28 Gbps 14.0 Gbaud 71.4 ps step  33% 10 wires
                 PAM3 28 Gbps 14.0 Gbaud 71.4 ps step  50% 11 wires

fastest rate if one symbol needs 62.5 ps
NRZ  16 Gbps
PAM4 32 Gbps
PAM3 32 Gbps
```

Gbaud는 선 하나가 초당 보내는 symbol 수를 10억 개 단위로 센 값이고, ps(picosecond)는 1조분의 1초입니다. `step`은 이웃한 단계의 간격, `wires`는 8-bit 묶음 하나가 쓰는 선의 수입니다. 첫 세 줄을 그림으로 옮기면 다음과 같습니다.

![카드 세 장에서 받는 쪽이 구분해야 하는 창의 크기를 같은 축척으로 그린 그림. RTX 3070은 71.4 ps에 전압 100%인 창 하나, RTX 4070은 95.2 ps에 33%인 창 셋, RTX 5070은 71.4 ps에 50%인 창 둘. 8-bit 묶음의 선은 차례로 10개, 10개, 11개](/images/blog/hardware/hbm/diagrams/ch04-eye-size.svg)

색칠한 창을 눈(eye)이라고 부릅니다. 받는 쪽은 이 창 안에서 전압을 재야 옳은 단계를 고릅니다. 가로가 시간 여유, 세로가 전압 여유입니다. 신호가 완벽할 때의 최대 크기이고, 실제로는 배선의 손실과 잡음 때문에 더 작습니다.

- **3070 → 4070:** 전송률이 1.5배가 됐는데 시간 여유는 오히려 71 ps에서 95 ps로 늘었습니다. 대신 창의 높이가 3분의 1이 됐습니다.
- **4070 → 5070:** 전송률이 다시 1.33배가 됐습니다. 시간은 그만큼 줄어 3070과 같은 71 ps로 돌아왔고, 창의 높이는 33%에서 50%로 회복했습니다. 그 높이의 값은 선 10%입니다.

세 장의 대역폭은 448, 504, 672 GB/s로 늘었습니다. 같은 동안 사양표의 메모리 폭은 256-bit에서 192-bit로 줄었습니다. 4070의 pin이 50% 빨라졌는데도 대역폭이 12.5%만 늘어난 까닭입니다. **새 카드를 볼 때는 GDDR 세대나 Gbps만 보지 말고 메모리 폭을 곱해야 합니다.** 이때 넣는 폭은 실제 선 수가 아니라 사양표의 값입니다.

## 왜 4단계로 갔다가 3단계로 돌아왔나

NRZ의 창이 가장 높다면 계속 NRZ를 쓰면 됩니다. 그러지 못한 이유는 시간입니다. Micron은 앞의 2020년 GDDR6X 자료에서 16 Gbps의 GDDR6는 UI가 62.5 ps밖에 안 되고, 이보다 빠르게 만드는 일은 매우 어려우며 시스템의 여유를 깎는다고 설명합니다. PAM4를 쓰면 같은 전송률에서 회로가 절반의 속도로 돌아도 됩니다.

그런데 시간만 문제였다면 PAM4로 훨씬 멀리 갈 수 있었습니다. 앞 출력의 마지막 부분이 그 계산입니다. UI를 62.5 ps로 묶어 두면 PAM4는 32 Gbps까지 됩니다. 실제 제품은 거기에 못 미쳤습니다. [NVIDIA Ada 백서](https://images.nvidia.cn/aem-dam/Solutions/geforce/ada/nvidia-ada-gpu-architecture.pdf)에서 가장 빠른 RTX 4080이 22.4 Gbps이고, Micron이 [제품 페이지](https://www.micron.com/products/memory/graphics-memory/gddr6x)에 적은 최대도 24 Gbps입니다. 시간이 남는데 멈췄으니 다른 것이 먼저 모자랐다고 볼 수 있습니다. 제조사가 이유를 밝힌 것은 아니고, 이 계산에서 끌어낸 추론입니다.

모자란 쪽이 전압이라는 단서는 자료에 있습니다. [Ampere 백서](https://www.nvidia.com/content/PDF/nvidia-ampere-ga-102-gpu-architecture-whitepaper-v2.pdf)에 따르면 GDDR6X는 신호 대 잡음비(SNR, Signal-to-Noise Ratio)를 지키려고 가장 높은 전압과 가장 낮은 전압 사이를 바로 오가지 않는 부호화(MTA, Maximum Transition Avoidance)까지 넣었습니다.

GDDR7은 전압 여유를 선으로 샀습니다. 출력의 가운데 부분에서 28 Gbps를 세 방식으로 보내는 경우를 비교합니다. PAM4와 PAM3은 UI가 71.4 ps로 같습니다. PAM3은 8-bit 묶음마다 선을 10개에서 11개로 늘려 간격을 50% 넓혔습니다. Micron의 GDDR7 자료도 PAM3의 전압 여유가 PAM4보다 50% 크고 부호화 회로가 덜 복잡하다고 적습니다. Blackwell 백서는 PAM4에서 PAM3으로 바꾸고 새 부호화를 더해 신호 대 잡음비가 크게 좋아졌다고 설명합니다.

50%는 전체 전압 폭이 같을 때의 비율입니다. 실제로는 폭도 줄었습니다. Ampere 백서가 적은 GDDR6X의 간격은 250 mV입니다. Cadence의 설명에서 GDDR7은 1.2 V의 100%, 75%, 50%를 쓰므로 간격이 300 mV입니다. **mV로 재면 1.5배가 아니라 1.2배입니다.** 전체 폭은 750 mV에서 600 mV로 줄었습니다.

시간의 한계는 지금도 비슷한 자리에 있습니다. Micron의 첫 GDDR7이 내는 32 Gbps는 UI로 62.5 ps라, 2020년에 GDDR6에서 어렵다고 한 값과 같습니다. 다만 넘을 수 없는 벽은 아닙니다. Samsung은 2022년에 24 Gbps GDDR6를 개발했는데([Samsung의 GDDR7 발표](https://news.samsung.com/global/samsung-develops-industrys-first-gddr7-dram-to-unlock-the-next-generation-of-graphics-performance)), NRZ이므로 UI가 41.7 ps입니다. 규격의 최대치인 48 Gbps의 GDDR7도 41.7 ps입니다.

<details>
<summary>배선의 손실까지 넣으면 어느 방식이 유리한가</summary>

배선은 주파수가 높을수록 신호를 더 깎습니다. NRZ는 창이 높지만 두 배 빠르게 바뀌므로 더 많이 깎입니다. [NRZ와 PAM4를 비교한 회로 논문](http://cc.ee.ntu.edu.tw/~jrilee/publications/56G_NRZPAM4_J.pdf)은 간단한 판정법을 씁니다. 두 방식이 쓰는 최고 주파수(symbol rate의 절반, Nyquist 주파수)에서 배선의 손실을 비교해, 차이가 9.5 dB보다 크면 PAM4가 낫다고 봅니다. 9.5 dB는 간격이 3분의 1로 줄어 생기는 손해 `20·log₁₀(3)`입니다.

GDDR7의 PAM3에도 같은 방법을 써서 28 Gbps를 계산하면 다음과 같습니다. PAM3의 두 줄은 논문에 없고 같은 식으로 넓힌 것이며, 전체 전압 폭은 같다고 두었습니다.

| 비교 | 최고 주파수 | 뒤쪽이 유리해지는 손실 차이 |
|---|---|---:|
| NRZ와 PAM4 | 14, 7 GHz | 9.5 dB보다 클 때 |
| NRZ와 PAM3 | 14, 7 GHz | 6.0 dB보다 클 때 |
| PAM4와 PAM3 | 7, 7 GHz | 항상(주파수가 같고 간격은 넓음) |

선을 늘린 효과가 여기에 보입니다. PAM3은 PAM4와 같은 주파수를 쓰므로 배선에서 잃는 양이 같고, 손실 차이가 6.0~9.5 dB인 배선에서는 PAM4가 NRZ에 지는데 PAM3은 이깁니다. 선이 늘어 서로 간섭하는 몫은 넣지 않았습니다.

GDDR 카드의 배선 손실은 공개된 자료에서 찾지 못했습니다. 이 방법은 어림이기도 합니다. [IEEE 802.3ap에 제출된 비교](https://www.ieee802.org/3/ap/public/jul04/liu_01_0704.pdf)에서는 손실 차이가 11 dB쯤인데도 받는 회로에 따라 NRZ가 나은 경우가 있었습니다.

</details>

## 여유가 모자라면 카드는 느려집니다

RTX 3080으로 돌아갑니다. GDDR6X부터 NVIDIA의 GPU에는 EDR(Error Detection and Replay)이라는 기능이 있습니다. 데이터를 주고받을 때 CRC(Cyclic Redundancy Check)로 검사해서 틀렸으면 맞을 때까지 다시 보냅니다. Ampere 백서는 오버클록으로 오류가 늘면 재전송이 쓸모 있는 대역폭을 깎아 성능이 더 오르지 않게 되고, 그 지점이 한계라고 설명합니다. Blackwell 백서에 따르면 GDDR7을 쓰는 RTX 50 시리즈도 EDR을 지원합니다.

재전송이 얼마나 많아야 눈에 띌까요? 작은 모델로 계산해 봅니다. 선에는 늘 불규칙한 잡음이 섞이고, 잡음이 이웃한 단계와의 중간을 넘으면 symbol 하나가 틀립니다. 32 B를 보내는 동안 symbol이 하나라도 틀리면 그 32 B를 통째로 다시 보냅니다.

계산에는 네 가지 가정이 들어갑니다.

- 잡음은 정규분포를 따르고, 크기(표준편차)는 전체 전압 폭에 대한 비율로 넣습니다. 세 방식의 전압 폭과 잡음은 같다고 둡니다.
- 32 B에 딸린 symbol은 앞 절의 표에서 보조 선까지 모두 셉니다. PAM4는 `10 × 16 = 160`개, PAM3은 `11 × 16 = 176`개입니다.
- 재전송 한 번에 32 B를 보내는 시간의 10배를 더 잃습니다. 실제 값은 공개된 자료에서 찾지 못해 **임의로 고른 값**이고, 아래에서 바꿔 봅니다.
- 카드는 오류가 없을 때 1,000 GB/s를 냅니다.

```js title="gddr-replay.mjs"
// Noise -> wrong symbols -> failed 32-byte bursts -> bandwidth left after replays.
const REPLAY_COST = 10;      // assumed: burst times lost per replay, on top of the resend
const RAW_GBS = 1000;        // a 1 TB/s card
const NRZ = [2, 320], PAM3 = [3, 176], PAM4 = [4, 160];   // levels, symbols on all wires

// Probability that Gaussian noise exceeds x standard deviations (Numerical Recipes erfc fit).
function tail(x) {
  const z = x / Math.SQRT2, t = 1 / (1 + z / 2);
  const c = [-1.26551223, 1.00002368, 0.37409196, 0.09678418, -0.18628806,
             0.27886807, -1.13520398, 1.48851587, -0.82215223, 0.17087277];
  return t * Math.exp(-z * z + c.reduceRight((sum, k) => sum * t + k, 0)) / 2;
}

export function link([levels, symbols], noise, cost = REPLAY_COST) {
  // noise: standard deviation as a fraction of the full voltage swing
  const margin = 1 / (levels - 1) / 2 / noise;     // level to threshold, in deviations
  const symbolError = 2 * (1 - 1 / levels) * tail(margin);
  return useful(-Math.expm1(symbols * Math.log1p(-symbolError)), cost);
}

export function useful(burstError, cost = REPLAY_COST) {
  const share = (1 - burstError) / (1 + cost * burstError);
  const replays = RAW_GBS * share / 32 * 1e9 * burstError / (1 - burstError);
  return { burstError, share, replays };
}

// Failed-burst share at which a clock raised by `gain` delivers no more than before.
export const breakEven = (gain, cost) => gain / (1 + gain + cost);

// Bandwidth change from 21 to 22 Gbps if the eye shrinks in proportion to the clock.
export const step21to22 = noise =>
  22 * link(PAM4, noise * 22 / 21).share / (21 * link(PAM4, noise).share) - 1;

if (import.meta.main) {
  console.log("noise    replays per second            useful GB/s");
  console.log("             NRZ     PAM3     PAM4     NRZ PAM3 PAM4");
  for (const noise of [0.02, 0.025, 0.03, 0.035, 0.04, 0.045, 0.05, 0.06]) {
    const rows = [NRZ, PAM3, PAM4].map(encoding => link(encoding, noise));
    console.log(`${(noise * 100).toFixed(1)}%  `,
      ...rows.map(r => r.replays.toExponential(1).padStart(8)), "  ",
      ...rows.map(r => (r.share * RAW_GBS).toFixed(0).padStart(4)));
  }
  console.log("\nclock +5%: failed bursts that cancel the gain");
  for (const cost of [0, 10, 100]) {
    const p = breakEven(0.05, cost);
    console.log(`cost ${String(cost).padStart(3)}: 1 in ${(1 / p).toFixed(0).padStart(4)},`,
      `${useful(p, cost).replays.toExponential(1)} replays/s`);
  }
  console.log("\nPAM4, 21 -> 22 Gbps");
  for (const noise of [0.037, 0.04, 0.0425, 0.045]) {
    const lost = (1 - link(PAM4, noise).share) * 100, change = step21to22(noise) * 100;
    console.log(`already losing ${lost.toFixed(1).padStart(4)}% at 21:`,
      `${change > 0 ? "+" : ""}${change.toFixed(1)}%`);
  }
}
```

```text
$ node gddr-replay.mjs
noise    replays per second            useful GB/s
             NRZ     PAM3     PAM4     NRZ PAM3 PAM4
2.0%   3.1e-125  2.7e-23   2.9e-4    1000 1000 1000
2.5%    2.8e-76  5.6e-11   9.8e+1    1000 1000 1000
3.0%    1.1e-49   2.9e-4   1.0e+5    1000 1000 1000
3.5%    1.3e-33   3.4e+0   7.2e+6    1000 1000  997
4.0%    3.7e-23   1.5e+3   1.1e+8    1000 1000  961
4.5%    5.5e-16   1.0e+5   6.3e+8    1000 1000  779
5.0%    7.6e-11   2.1e+6   1.5e+9    1000  999  456
6.0%     3.9e-4   1.1e+8   2.6e+9    1000  962   89

clock +5%: failed bursts that cancel the gain
cost   0: 1 in   21, 1.5e+9 replays/s
cost  10: 1 in  221, 1.4e+8 replays/s
cost 100: 1 in 2021, 1.5e+7 replays/s

PAM4, 21 -> 22 Gbps
already losing  0.9% at 21: +3.3%
already losing  3.9% at 21: -0.2%
already losing 10.5% at 21: -5.8%
already losing 22.1% at 21: -13.3%
```

위쪽 표의 앞 세 열은 초당 재전송 횟수, 뒤 세 열은 남는 대역폭입니다. PAM4와 PAM3을 그래프로 그리면 절벽이 보입니다.

![잡음의 크기에 따른 유효 대역폭. PAM4는 약 2.3%에서 초당 한 번 다시 보내기 시작하고 4%를 넘으면 급격히 떨어져 5%에서 절반 아래가 됨. PAM3은 같은 모양이 1.5배 오른쪽에 있어 6% 근처에서 떨어지기 시작함](/images/blog/hardware/hbm/diagrams/ch04-replay-cliff.svg)

- **오류는 성능보다 훨씬 먼저 나타납니다.** PAM4에서 잡음이 3.5%이면 초당 720만 번을 다시 보내는데 대역폭은 0.3%만 줄어듭니다. 벤치마크로는 보이지 않습니다. 처음 초당 한 번 다시 보내는 지점(2.3%)에서 대역폭이 5% 깎이는 지점(4.1%)까지 잡음이 1.8배 커져야 합니다. 뒤의 값은 재전송 비용에 따라 달라져, 비용이 0이면 4.7%, 100배면 3.6%입니다.
- **떨어지기 시작하면 빠릅니다.** 잡음이 4.0%에서 5.0%로 커지는 동안 남는 대역폭은 961에서 456 GB/s로 내려갑니다. 잡음이 그대로이고 창이 그만큼 작아져도 결과는 같습니다.
- **PAM3은 더 버팁니다.** PAM3의 절벽은 PAM4보다 1.5배 큰 잡음에서 시작합니다. 잡음이 4.5%라면 PAM4는 대역폭의 22%를 잃고 PAM3은 거의 잃지 않습니다. 1.5배는 전체 전압 폭이 같을 때의 값입니다. 앞에서 본 250 mV와 300 mV를 넣고 잡음을 mV로 비교하면 1.2배로 줄어듭니다.

### 5% 올린 이득은 언제 사라지나

출력의 가운데 세 줄은 잡음이 얼마인지 몰라도 쓸 수 있는 계산입니다. 클록을 5% 올렸을 때 32 B 묶음 가운데 몇 개가 틀려야 이득이 0이 되는지 구합니다.

재전송 비용이 0이면 21개에 하나, 10배면 221개에 하나, 100배면 2,021개에 하나입니다. 비용을 100배로 잡아도 초당 1,500만 번은 다시 보내야 이득이 사라집니다. **그래서 "오류가 있다"와 "손해다"는 다른 말입니다.** 오류가 늘어도 대역폭이 오르는 구간이 있습니다. 다만 그 구간은 여유를 거의 다 쓴 상태라, 조건이 조금만 나빠져도 절벽으로 넘어갈 수 있습니다.

### 3080이 느려진 것은 재전송 때문인가

처음의 사례를 이 모델에 넣어 봅시다. 모델에는 클록이 없으므로 가정이 하나 더 필요합니다. 21에서 22 Gbps로 올리면 UI가 `21 ÷ 22`로 줄어드니, 창의 높이도 같은 비율로 줄어든다고 둡니다. 출력의 마지막 네 줄이 그 결과입니다.

21 Gbps에서 0.9%를 잃던 카드는 22 Gbps에서 오히려 3.3% 빨라집니다. 10% 넘게 느려지려면 21 Gbps에서 이미 10~22%를 잃고 있어야 합니다. 리뷰는 21 Gbps가 괜찮아 보였다고 적었으니 **이 모델만으로는 3080의 결과가 설명되지 않습니다.** 남는 설명은 둘입니다.

- **실제 창은 더 빨리 닫힙니다.** 배선의 손실과 클록의 흔들림은 속도가 오를수록 커지는데 모델에는 없습니다. 리뷰의 해석처럼 재전송이 원인이라면 이쪽입니다.
- **전력 한도에 걸렸을 수 있습니다.** 같은 리뷰는 21 Gbps에서 전력 수요가 크게 뛰었고, 최종 설정이 카드의 전력 한도에 닿았다고 적습니다. 메모리가 전력을 더 쓰면 GPU 클록이 내려가 게임이 느려질 수 있습니다.

리뷰에는 게임의 이름과 58 FPS가 나온 메모리 클록이 분명히 적혀 있지 않아 둘을 가를 수 없습니다. 가르려면 게임의 FPS가 아니라 메모리 대역폭을 재야 합니다.

## 메모리 속도를 어디까지 올릴 것인가

클록 숫자와 화면만 봐서는 한계를 알 수 없습니다. 대역폭을 직접 재면서 올립니다. 먼저 알아 둘 것이 있습니다. Ampere 백서는 EDR이 있어도 계속 올리면 충돌이 나고, 성능이 꺾이기 전에 충돌이 날 수도 있다고 적습니다. 결과가 정확해야 하는 계산이라면 기본 속도를 씁니다.

1. **기본 속도에서 대역폭을 먼저 잽니다.** 예를 들어 [memtest_vulkan](https://github.com/GpuZelenograd/memtest_vulkan)은 메모리를 쓰고 읽으며 오류와 함께 GB/sec를 출력합니다. 도구마다 재는 방법이 다르므로 같은 도구의 값끼리만 비교합니다.
2. **속도를 조금씩 올리며 다시 잽니다.** 조정 도구의 숫자는 Gbps와 다를 수 있습니다. 앞의 리뷰가 쓴 MSI Afterburner에서는 +1000이 21 Gbps, +1500이 22 Gbps였습니다. 온도에 따라 결과가 달라질 수 있으므로 몇 분 돌린 뒤의 값을 씁니다.
3. **대역폭이 클록만큼 오르는지 봅니다.** 아래 표로 판정합니다. GPU 클록도 함께 봅니다. GPU 클록이 내려갔다면 전력이나 온도의 한도에 걸린 것일 수 있습니다.
4. **꺾이기 전으로 내립니다.** 앞의 리뷰는 21 Gbps가 되는 것을 보고도 20.8 Gbps를 골랐습니다. 느려질 위험을 피하고, 메모리가 쓰던 전력을 GPU 클록에 돌리려는 선택이었습니다.

| 보이는 것 | 뜻 | 할 일 |
|---|---|---|
| 대역폭이 클록과 같은 비율로 오름 | 재전송이 거의 없음 | 필요하면 더 올림 |
| 대역폭이 클록보다 덜 오름 | 재전송이 이득을 깎고 있을 수 있음 | 한 단계 내림 |
| 대역폭이 그대로이거나 내려감 | 절벽을 넘었을 수 있음 | 두세 단계 내림 |
| 대역폭은 오르는데 프로그램은 그대로 | 메모리가 병목이 아님 | 기본 속도로 되돌림([Ch 5](/blog/embedded/hardware/hbm/chapter05-bandwidth-bottleneck)) |
| 도구가 오류를 보고하거나 프로그램이 죽음 | EDR이 막지 못한 오류일 수 있음 | 크게 내림 |

EDR이 고치는 것은 선에서 생긴 오류입니다. DRAM 셀에 저장된 bit가 바뀌는 오류는 다른 기능이 맡습니다.

| 오류가 나는 곳 | GDDR6X | GDDR7 |
|---|---|---|
| GPU와 메모리 사이의 선 | CRC로 찾아 다시 보냄 | 강화된 CRC로 찾아 다시 보냄 |
| DRAM 셀 | 메모리 안에서 고치는 기능이 자료에 없음 | on-die ECC가 1 bit 오류를 고침. RTX 50 시리즈에서는 늘 켜져 있음 |
| 명령과 주소 | 자료에 없음 | parity로 검사하고 틀린 명령을 막음 |

GDDR7 열은 JEDEC 발표와 Blackwell 백서, GDDR6X 열은 Ampere 백서와 Micron의 GDDR6X 자료를 따랐습니다. JEDEC 발표에는 GDDR7이 더한 기능이 세 가지 더 나옵니다. on-die ECC의 결과를 바로 알리는 보고, 셀을 훑어 고칠 수 있는 오류를 고쳐 쓰는 error check and scrub, 이미 망가진 데이터에 표시를 남기는 data poison입니다. 뒤의 두 기능이 하는 일은 Cadence의 설명을 따랐습니다.

## 세대별 최대 속도와 실제 속도

메모리의 최대 속도와 카드가 쓰는 속도는 다릅니다.

| 세대 | 신호 | 자료에 적힌 속도 | chip당 대역폭 | 카드의 예 |
|---|---|---|---:|---|
| GDDR6 | NRZ | 16 Gbps(Micron, 2020), 24 Gbps(Samsung, 2022) | 64, 96 GB/s | RTX 3070 14 Gbps |
| GDDR6X | PAM4 | 최대 24 Gbps(Micron) | 96 GB/s | RTX 4090 21 Gbps |
| GDDR7 | PAM3 | 최대 48 Gbps(JEDEC) | 192 GB/s | RTX 5090 28 Gbps, RTX 5080 30 Gbps |

chip당 대역폭은 32-bit를 곱한 값입니다. JEDEC 발표에는 192 GB/s만 있고 48 Gbps는 거꾸로 구한 값입니다. RTX 5090의 28 Gbps는 그 58%입니다. 메모리 폭 512-bit를 곱하면 `28 × 512 ÷ 8 = 1,792 GB/s`로 백서의 값과 맞습니다.

JEDEC은 GDDR7이 GDDR6의 두 배라고 발표했는데 비교 기준은 밝히지 않았습니다. 거꾸로 계산하면 24 Gbps(96 GB/s)입니다. 16 Gbps와 비교하면 세 배입니다. 배수를 볼 때는 어느 속도와 비교했는지부터 확인합니다.

<details>
<summary>chip 하나의 구성: 선, channel, 한 번에 읽는 양</summary>

| 항목 | GDDR6 | GDDR6X | GDDR7 |
|---|---|---|---|
| 사양표의 폭 | 32-bit | 32-bit | 32-bit |
| 데이터 선과 보조 선 | 40 | 40 | 44 |
| 독립 channel | 2 | 2 | 4 |
| channel이 한 번에 옮기는 양 | 32 B | 32 B | 32 B |
| 동작 전압 | 1.35 V(저전압 1.25 V) | 1.35 V(저전압 1.25 V) | 1.2 V |
| 용량 | 8, 16 Gb | 8, 16 Gb | 16 Gb(규격 발표는 16~32 Gb) |
| 패키지 | 180 ball, 12 × 14 mm | 180 ball, 12 × 14 mm | 266 ball, 12 × 14 mm |

Micron의 GDDR6X 자료와 GDDR7 자료에 실린 자사 제품의 값입니다. GDDR7의 선 44개는 앞 절의 `11 × 4`이고, 규격의 용량은 JEDEC 발표의 값입니다. channel은 명령을 따로 받는 묶음입니다. GDDR7은 폭을 그대로 두고 channel을 네 개로 나눠 서로 다른 주소를 더 많이 동시에 읽습니다. HBM3는 stack 하나에 channel이 16개입니다([Ch 3](/blog/embedded/hardware/hbm/chapter03-hbm-generations)).

GDDR6와 GDDR6X는 32-bit를 16-bit channel 둘로 나누고, channel을 x8로 설정해 쓸 수도 있습니다. GDDR7에도 channel을 두 개만 쓰는 2-channel mode가 있습니다. 이렇게 하면 chip 두 개가 같은 32-bit를 나눠 쓰므로, 메모리 폭만 보고 chip 개수를 단정할 수 없습니다.

</details>

## 자주 하는 실수

- **"GDDR7 28 Gbps는 1.5로 나눠 18.7 Gbaud다."** 데이터 선이 8개가 아니라 10개이고 보조 선도 데이터를 나릅니다. 실제는 14 Gbaud로, 같은 속도의 PAM4와 같습니다.
- **"PAM4 21 Gbps는 NRZ 42 Gbps와 같다."** 21 Gbps는 이미 bit로 센 전송률입니다. PAM4는 이것을 10.5 Gbaud로 보낼 뿐이고, 받는 데이터의 양은 NRZ 21 Gbps와 같습니다.
- **"단계가 많을수록 빠르다."** GDDR7은 GDDR6X보다 단계가 적은데 더 빠릅니다. 단계를 늘리면 symbol당 bit는 늘지만 전압 여유가 줄어듭니다.
- **"화면이 깨지지 않으니 오버클록에 성공했다."** EDR이 있는 카드에서는 재전송이 오류를 가립니다. 대역폭을 재야 압니다.
- **"데이터센터용 추론 카드는 GDDR6X를 쓴다."** Ada 백서의 NVIDIA L4는 24 GB GDDR6에 300 GB/s, [L40](https://www.nvidia.com/en-us/data-center/l40/)은 48 GB GDDR6에 864 GB/s입니다. 둘 다 ECC를 지원합니다.
- **"GPU가 들어 있으면 GDDR을 쓴다."** CPU와 GPU를 한 칩에 넣은 APU는 다른 선택을 하기도 합니다. [AMD Ryzen AI Max+ 395](https://www.amd.com/en/products/processors/laptop/ryzen/ai-300-series/amd-ryzen-ai-max-plus-395.html)는 256-bit LPDDR5X-8000을 최대 128 GB까지 씁니다. 대역폭은 `256 × 8 ÷ 8 = 256 GB/s`로 RTX 4070의 절반이지만, 용량은 4070의 12 GB보다 10배 넘게 큽니다.

## 이 계산이 다루지 않는 것

- **실제 창의 크기.** 배선의 손실, 옆 선의 간섭, 클록의 흔들림이 창을 줄입니다. 손실을 되돌리는 회로는 창을 다시 넓힙니다. 모델은 이것들을 모두 잡음 하나로 뭉쳤으므로, 잡음 4%라는 값을 실제 카드에 대응시킬 수 없습니다.
- **세대 사이의 실제 우열.** 전압 폭과 잡음을 같다고 두었습니다. 실제로는 전압 폭부터 다르고, 잡음은 공개된 값을 찾지 못했습니다.
- **오류 검사의 세부.** 보조 선은 데이터 선과 똑같이 셌습니다. CRC가 놓치는 오류도 넣지 않았습니다.

옮겨 쓸 수 있는 것은 모양입니다. 오류는 일찍 시작하고, 대역폭은 한참 버티다가 갑자기 떨어집니다.

## 정리

- 더 많이 보내려면 시간, 전압, 선 가운데 무언가를 내줍니다. NRZ, PAM3, PAM4의 전압 간격은 100%, 50%, 33%입니다.
- GDDR6X는 전압을 내주고 시간을 벌었습니다. GDDR7은 같은 속도의 PAM4와 UI가 같고, 8-bit 묶음마다 선을 10개에서 11개로 늘려 간격을 넓혔습니다. 비율로는 1.5배, mV로는 1.2배입니다.
- GDDR6X와 GDDR7을 쓰는 NVIDIA 카드는 틀린 데이터를 다시 보냅니다. 오류가 한참 늘어도 대역폭은 버티다가 갑자기 떨어집니다.
- 오버클록의 한계는 클록이나 FPS가 아니라 대역폭을 재서 찾고, 꺾이기 전으로 내립니다.
- 카드의 대역폭은 pin rate에 사양표의 메모리 폭을 곱한 값입니다. RTX 4070은 3070보다 pin이 50% 빠르지만 대역폭은 12.5%만 큽니다.

## 다음 편

[Ch 5: 메모리 대역폭 병목 분석](/blog/embedded/hardware/hbm/chapter05-bandwidth-bottleneck)에서는 선이 데이터를 틀리지 않고 보내더라도 공칭 대역폭을 다 받지 못하는 이유를 봅니다. 읽는 순서와 작업의 성격이 대역폭을 얼마나 깎는지 계산하고, 무엇부터 바꿀지 고릅니다.

## 참고 자료

- **카드의 전송률과 선 수:** [NVIDIA RTX Blackwell 백서 V1.1](https://images.nvidia.com/aem-dam/Solutions/geforce/blackwell/nvidia-rtx-blackwell-gpu-architecture.pdf)(RTX 3070·4070·5070·5080·5090, EDR과 on-die ECC), [NVIDIA Ada 백서](https://images.nvidia.cn/aem-dam/Solutions/geforce/ada/nvidia-ada-gpu-architecture.pdf)(RTX 4080·4090, L4)
- **EDR과 MTA, 250 mV:** [NVIDIA Ampere GA102 백서](https://www.nvidia.com/content/PDF/nvidia-ampere-ga-102-gpu-architecture-whitepaper-v2.pdf) 부록 B와 GDDR6X 절
- **GDDR6의 62.5 ps, GDDR6·GDDR6X의 구성:** [Micron, Doubling I/O Performance with PAM4, Rev. A(2020-09)](https://web.archive.org/web/2021/https://media-www.micron.com/-/media/client/global/documents/products/technical-marketing-brief/gddr6x_pam4_2x_speed_tech_brief.pdf)
- **GDDR7의 선 수와 symbol 수, 전압 단계:** [Cadence, GDDR7: Highlights of Memory of Choice for Graphics and High Bandwidth Apps](https://web.archive.org/web/20261013224615/https://community.cadence.com/cadence_blogs_8/b/fv/posts/gddr7-feature-highlights-of-memory-of-choice-for-graphics-high-bandwidth-apps), [NVIDIA 특허 US12135607B2](https://patents.google.com/patent/US12135607B2/en)
- **PAM3의 전압 여유, GDDR7의 구성:** [Micron GDDR7 product brief, Rev. A(2024-06)](https://web.archive.org/web/20250405084126/https://www.micron.com/content/dam/micron/global/public/products/product-flyer/gddr7-product-brief.pdf)
- **192 GB/s, 1.5 bit, channel 수, 오류 검사:** [JEDEC의 2024년 3월 5일 GDDR7 발표](https://www.jedec.org/news/pressreleases/jedec-publishes-gddr7-graphics-memory-standard)([전문을 옮긴 기사](https://www.design-reuse.com/news/55819/jedec-gddr7-graphics-memory-standard.html))
- **24 Gbps GDDR6:** [Samsung의 GDDR7 발표](https://news.samsung.com/global/samsung-develops-industrys-first-gddr7-dram-to-unlock-the-next-generation-of-graphics-performance)
- **RTX 3080의 22 Gbps 결과:** [The FPS Review(2020-10-15)](https://www.thefpsreview.com/2020/10/15/nvidia-geforce-rtx-3080-fe-overclocking/2). 카드 한 장, 이름을 밝히지 않은 게임 하나의 값입니다.

## 관련 항목

- [Ch 1: HBM과 GDDR의 분기점](/blog/embedded/hardware/hbm/chapter01-overview) — 선 수가 묶인 이유와, 내 작업에 GDDR과 HBM 가운데 무엇이 맞는지
- [Ch 3: HBM 세대 비교](/blog/embedded/hardware/hbm/chapter03-hbm-generations) — 선을 늘린 쪽의 pin rate와 대역폭
- [Ch 6: HBM의 열과 냉각](/blog/embedded/hardware/hbm/chapter06-thermal-power) — 열이 대역폭을 깎는 과정
