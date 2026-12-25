---
title: "HBM과 GDDR의 분기점 — 버스 폭과 패키징 비교"
slug: "embedded/hardware/hbm/chapter01-overview"
date: 2026-05-16T09:01:00
description: "같은 대역폭을 HBM과 GDDR로 만들 때 필요한 pin 수·chip 수·전력을 계산하고, 내 작업이 용량·대역폭·연산 중 어디에서 먼저 막히는지 판정합니다."
series: "HBM·GDDR 심화"
seriesOrder: 1
tags: [hbm, gddr, memory, bandwidth]
draft: false
topics: ["embedded", "embedded/hardware"]
---

## 한 줄 요약

> **GDDR은 적은 선을 빠르게 쓰고, HBM은 많은 선을 천천히 씁니다.** PCB에 깔 수 있는 데이터 선은 수백 개뿐입니다. 그 선으로 만들 수 있는 대역폭을 넘어서면, 선을 수천 개 깔 수 있는 패키지 안으로 메모리를 옮겨야 합니다.

## 어떤 문제를 푸는가

NVIDIA가 같은 해에 내놓은 GPU 둘을 놓고 봅시다. 게임용 RTX 4090에는 GDDR6X 24 GB가, 데이터센터용 H100 SXM에는 HBM3 80 GB가 붙어 있습니다. 대역폭은 각각 1,008 GB/s와 3,350 GB/s입니다. 한 회사가 왜 메모리를 두 종류로 나눠 쓸까요? 그리고 내 작업을 돌리려면 어느 쪽이 필요할까요?

이 글은 두 질문에 숫자로 답합니다. 앞부분에서는 같은 대역폭을 두 방식으로 만들 때 선과 chip이 몇 개 필요한지 계산합니다. 뒷부분에서는 작업의 크기와 초당 읽는 양을 넣어, 용량과 대역폭과 연산 중 무엇이 먼저 모자라는지 판정합니다.

시리즈 전체는 GPU나 NPU의 메모리를 고르거나 그 위에서 프로그램을 돌리는 사람을 위한 글입니다. DRAM이 전하로 bit를 저장한다는 것과, 대역폭이 초당 옮기는 byte 수라는 것만 알면 읽을 수 있습니다. HBM의 내부 구조와 신호 방식은 뒤 장에서 하나씩 다루므로 여기서는 이름과 역할만 소개합니다. 이 시리즈에서 GB와 TB는 십진 단위(1 GB = 10⁹ byte)입니다.

계산에 넣은 값은 제조사가 공개한 사양이고, GPU에서 잰 성능이 아닙니다.

## DRAM은 네 갈래로 나뉘었습니다

DRAM은 bit를 작은 capacitor의 전하로 저장합니다. 이 기본 원리는 모든 종류가 같습니다. 갈리는 곳은 셀의 바깥입니다. 데이터를 선 몇 개로, 얼마나 빠르게, 어떤 패키지로 내보내는지에 따라 표준이 따로 있습니다.

| 계열 | 중시하는 것 | 대표 표준 | 제품 예 |
|------|-------------|-----------|---------|
| DDR(Double Data Rate) | 큰 용량, 모듈 교체 | [JESD79-5](https://www.jedec.org/standards-documents/docs/jesd79-5)(DDR5) | 서버·PC 메인 메모리 |
| LPDDR(Low Power DDR) | 낮은 전력 | [JESD209-5](https://www.jedec.org/standards-documents/docs/jesd209-5)(LPDDR5) | AMD Ryzen AI Max+ 395의 LPDDR5X([Ch 4](/blog/embedded/hardware/hbm/chapter04-gddr)) |
| GDDR(Graphics DDR) | 선 하나의 속도 | JESD250(GDDR6), JESD239(GDDR7) | RTX 4090·5090, L4, L40 |
| HBM(High Bandwidth Memory) | 선의 개수 | JESD235(HBM·HBM2), JESD238(HBM3), JESD270-4(HBM4) | H100, H200, MI300X |

이 글은 아래 두 줄을 비교합니다. 둘은 대역폭을 키운다는 목표가 같은데 방법이 반대입니다.

## 대역폭을 키우는 두 가지 길

메모리 대역폭은 곱셈 하나로 정해집니다. DQ는 데이터를 실어 나르는 pin이고, pin rate는 그 pin 하나가 초당 보내는 bit 수입니다. DQ 하나마다 배선이 하나씩 이어지므로, 이 글에서 DQ 수와 데이터 pin 수와 데이터 선 수는 같은 값입니다. GDDR7만은 실제 선이 사양표의 폭보다 많은데, 그 이유는 [Ch 4](/blog/embedded/hardware/hbm/chapter04-gddr)에 있습니다.

$$
\text{대역폭(GB/s)} = \text{DQ 수} \times \text{pin rate(Gbps)} \div 8
$$

도로로 치면 DQ 수는 차선 수, pin rate는 제한 속도입니다. 더 많은 차를 보내려면 차선을 늘리거나 속도를 올려야 합니다. 두 GPU에 대입하면 다음과 같습니다.

| 제품 | DQ 수 | pin rate | 대역폭 |
|------|-------|----------|--------|
| RTX 4090 | 384 | 21 Gbps | `384 × 21 ÷ 8 = 1,008 GB/s` |
| H100 SXM | 5,120 | 약 5.23 Gbps | 3,350 GB/s |

RTX 4090의 값은 [NVIDIA Ada 백서 V2.02](https://images.nvidia.cn/aem-dam/Solutions/geforce/ada/nvidia-ada-gpu-architecture.pdf)에 모두 나옵니다. H100은 [제품 페이지](https://www.nvidia.com/en-us/data-center/h100/)가 3.35 TB/s를, [Hopper 구조 설명](https://developer.nvidia.com/blog/nvidia-hopper-architecture-in-depth/)이 HBM3 stack 5개와 5,120-bit 폭을 밝힙니다. stack은 DRAM die(잘라 낸 반도체 조각)를 여러 장 쌓은 HBM 부품 하나를 부르는 말입니다. pin rate는 공개하지 않으므로 `3,350 × 8 ÷ 5,120 ≈ 5.23 Gbps`로 거꾸로 구했습니다. HBM3 규격의 6.4 Gbps로 돌리면 `5,120 × 6.4 ÷ 8 = 4,096 GB/s`가 나와야 하니, H100은 규격보다 낮은 속도로 메모리를 씁니다.

H100은 RTX 4090보다 pin 하나가 4분의 1 속도입니다. 그런데 pin이 13배라 대역폭은 3.3배입니다. 다른 제품까지 한 그림에 놓으면 두 무리가 뚜렷하게 갈립니다.

![데이터 pin 수와 pin rate의 로그 그래프. L40, RTX 4090, RTX 5090은 pin이 384~512개이고 18~28 Gbps인 왼쪽 위에, A100, H100, MI300X는 pin이 5,120~8,192개이고 2.4~5.2 Gbps인 오른쪽 아래에 모여 있음](/images/blog/hardware/hbm/diagrams/ch01-pins-rate.svg)

점선은 대역폭이 같은 지점을 이은 선입니다. RTX 4090은 1 TB/s 선 위에 있습니다. 여기서 오른쪽 위로 가야 대역폭이 커지는데, GDDR 제품은 위로, HBM 제품은 오른쪽으로 갔습니다. L40의 18 Gbps는 [공개 대역폭](https://www.nvidia.com/en-us/data-center/l40/) 864 GB/s를, RTX 4090과 같은 GPU die인 AD102의 384-bit로 나눠 구한 값입니다. RTX 5090은 [RTX Blackwell 백서 V1.1](https://images.nvidia.com/aem-dam/Solutions/geforce/blackwell/nvidia-rtx-blackwell-gpu-architecture.pdf), MI300X는 [AMD 제품 페이지](https://www.amd.com/en/products/accelerators/instinct/mi300/mi300x.html)의 사양이고, A100은 Hopper 구조 설명에 나란히 실린 값(5,120-bit, 1,215 MHz DDR)입니다. DDR은 clock 한 번에 두 번 보내므로 `1.215 × 2 = 2.43 Gbps`입니다.

GDDR은 위로 올라가려고 신호 방식까지 바꿨습니다. GDDR6의 NRZ는 전압 두 단계로 한 번에 1 bit를 보냅니다. GDDR6X의 PAM4는 네 단계로 2 bit를, GDDR7의 PAM3은 세 단계로 1.5 bit를 보냅니다. 단계가 늘면 전압 간격이 좁아져 구분하기 어려워지는데, 그 대가는 [Ch 4](/blog/embedded/hardware/hbm/chapter04-gddr)에서 계산합니다. HBM의 pin rate도 세대마다 올랐습니다. 다만 HBM3E 제품의 9.6 Gbps도 GDDR6X의 절반이 안 됩니다([Ch 3](/blog/embedded/hardware/hbm/chapter03-hbm-generations)).

## GDDR이 선을 더 늘리지 못하는 이유

GDDR도 chip을 더 붙이면 선이 늘어납니다. 그런데 GDDR 제품은 384개나 512개에서 멈춰 있습니다. 이유는 선이 지나는 자리에 있습니다.

![GDDR과 HBM의 단면 비교. GDDR chip은 PCB에 따로 붙고 chip마다 데이터 선 32개가 PCB를 지나 GPU로 감. HBM stack은 GPU와 같은 interposer 위에 놓이고 stack마다 데이터 선 1024개가 interposer를 지나감](/images/blog/hardware/hbm/diagrams/ch01-packaging.svg)

빨간 선이 데이터가 지나는 길입니다. GDDR chip은 BGA(바닥의 solder ball로 붙이는 패키지)로 PCB에 붙고, 데이터는 PCB 배선을 따라 GPU까지 갑니다. PCB에서는 배선을 놓을 자리가 제한되어 GPU 하나로 모을 수 있는 수가 한정됩니다. Micron은 2021년에 낸 [HBM2E 기술 자료](https://web.archive.org/web/20241108235358/https://www.micron.com/content/dam/micron/global/public/products/technical-marketing-brief/micron-hbm2e-memory-wp.pdf)에서 그 한계를 SoC 하나에 데이터 선 약 384개로 봤습니다. 선을 늘릴 수 없으니 대역폭을 올리는 길은 pin rate뿐이라는 설명입니다.

384개가 넘을 수 없는 벽은 아닙니다. 2025년에 나온 RTX 5090은 512개를 씁니다. 그런데 512개는 새로운 폭이 아닙니다. 2010년 1월에 보존된 [GeForce GTX 280 사양표](https://web.archive.org/web/20100114020246/http://www.nvidia.com/object/product_geforce_gtx_280_us.html)에도 512-bit가 적혀 있습니다. 두 카드의 선 수는 같고, pin rate만 2.2 Gbps에서 28 Gbps로 약 13배가 됐습니다.

HBM은 길을 바꿨습니다. GPU와 메모리를 interposer라는 얇은 판 위에 나란히 올리고, 데이터 선을 그 판 안에 깝니다. 실리콘으로 만든 interposer는 배선이 PCB보다 훨씬 가늘고, 거리도 짧습니다. 모든 HBM 패키지가 실리콘 interposer를 쓰는 것은 아니지만, 선을 PCB가 아니라 패키지 안에 촘촘히 깐다는 점은 같습니다. 그래서 stack 하나에 데이터 선 1,024개를 연결할 수 있습니다. 1,024는 HBM3의 64-bit channel([JESD238A](https://www.jedec.org/standards-documents/docs/jesd238a)) 16개([JEDEC의 HBM3 발표문](https://www.jedec.org/news/pressreleases/jedec-publishes-hbm3-update-high-bandwidth-memory-hbm-standard))를 곱한 값이고, 명령과 전원 선은 따로 있습니다. HBM4는 이 폭을 2,048로 늘립니다.

선이 많으면 하나하나는 느려도 됩니다. Micron 자료에 따르면 pin이 빠를수록 신호를 보정하는 회로에 전력이 많이 들고, HBM2E의 3.2 Gbps에서는 그런 회로가 필요 없습니다.

그림에서 DRAM die가 여러 장 쌓인 것도 이유가 있습니다. GPU 옆자리는 좁은데 그 안에 용량을 담아야 하기 때문입니다. die들은 TSV(Through-Silicon Via), 곧 die를 위아래로 뚫는 배선으로 이어집니다. 쌓는 구조는 [Ch 2](/blog/embedded/hardware/hbm/chapter02-hbm-stack)에서 봅니다. GPU와 HBM을 interposer 위에 묶는 대표적인 공정이 TSMC의 CoWoS입니다. [SK hynix의 발표문](https://news.skhynix.com/en/sk-hynix-partners-with-tsmc-to-strengthen-hbm-technological-leadership/)은 이를 2.5D 패키징이라고 부릅니다. die를 위로만 쌓는 3D와 달리, 판 하나에 나란히 놓고 옆으로 잇는 방식입니다.

대신 잃는 것도 있습니다. HBM은 패키지를 만드는 단계에서 용량을 정해야 하고, 구조가 복잡합니다. GDDR도 납땜하므로 사용자가 바꿀 수는 없지만, 카드 제조사가 같은 GPU에 chip을 더 붙여 용량을 늘릴 여지가 있습니다. Micron도 [2020년 자료](https://web.archive.org/web/20240908024513/https://www.micron.com/content/dam/micron/global/public/products/technical-marketing-brief/ultra-bandwidth-solutions-tech-brief.pdf)에서 HBM을 비용에 덜 민감한 용도의 비싼 해법으로, GDDR6를 비용까지 맞춘 해법으로 소개합니다.

## 같은 대역폭을 두 방식으로 만들어 봅니다

이제 목표 대역폭을 정하고 메모리를 직접 골라 봅니다. RTX 4090의 1,008 GB/s와 H100의 3,350 GB/s를 네 가지 메모리로 만들 때, 몇 개를 붙이고 선을 몇 개 깔아야 하는지 계산합니다. 넣은 값은 다음과 같습니다.

| 메모리 | DQ | pin rate의 근거 | 개당 용량 | DRAM 에너지 |
|--------|----|-----------------|-----------|-------------|
| GDDR6X | 32 | RTX 4090의 21 Gbps | 2 GB | 7.25 pJ/bit |
| GDDR7 | 32 | RTX 5090의 28 Gbps | 2 GB | 4.5 pJ/bit |
| HBM2E | 1,024 | Micron의 3.2 Gbps | 16 GB | 6.0 pJ/bit |
| HBM3 | 1,024 | JESD238의 6.4 Gbps | 16 GB | 3.92 pJ/bit |

pJ/bit는 bit 하나를 옮기는 데 드는 에너지이고, 1 pJ은 1조분의 1 J입니다. GDDR6X와 HBM2E의 값은 앞의 Micron 2020년 자료에 실린 같은 표에서, GDDR7은 [Micron의 2024년 GDDR7 자료](https://web.archive.org/web/20250405084126/https://www.micron.com/content/dam/micron/global/public/products/product-flyer/gddr7-product-brief.pdf)에서 가져왔습니다. GDDR7 값은 최대 32 Gbps 제품의 것입니다. HBM3은 두 자료에 없어 [HBM2를 모델로 분석한 논문](https://research.nvidia.com/publication/2017-10_fine-grained-dram-energy-efficient-dram-extreme-bandwidth-systems)의 3.92를 빌렸습니다. GPU 쪽 회로의 전력은 넣지 않았습니다.

다음 코드는 목표를 개당 대역폭으로 나눠 개수를 올림하고, pin 수와 용량과 전력을 곱셈으로 구합니다.

```js title="same-bandwidth.mjs"
// How many devices, data pins and watts does one bandwidth target need?
const MEMORIES = [
  // name, data pins per device, Gbps per pin, GB per device, DRAM energy in pJ/bit
  ["GDDR6X 21 Gbps",   32, 21.0,  2, 7.25],
  ["GDDR7  28 Gbps",   32, 28.0,  2, 4.5],
  ["HBM2E  3.2 Gbps", 1024, 3.2, 16, 6.0],
  ["HBM3   6.4 Gbps", 1024, 6.4, 16, 3.92],
];

export function build(target, [name, width, gbps, gb, pj]) {
  const perDevice = width * gbps / 8;                 // GB/s
  const devices = Math.ceil(target / perDevice);
  return { name, devices, pins: devices * width, gb: devices * gb,
           watts: target * 8 * pj / 1000 };           // Gbit/s * pJ/bit = mW
}

for (const target of [1008, 3350]) {
  console.log(`target ${target} GB/s`);
  for (const memory of MEMORIES) {
    const r = build(target, memory);
    console.log(`  ${r.name.padEnd(16)} ${String(r.devices).padStart(2)} devices` +
                ` ${String(r.pins).padStart(5)} pins ${String(r.gb).padStart(4)} GB` +
                ` ${r.watts.toFixed(0).padStart(4)} W`);
  }
}
for (const gbps of [21, 28, 48]) {
  console.log(`512 pins at ${gbps} Gbps: ${512 * gbps / 8} GB/s`);
}
```

Node.js v24.23.0에서 실행한 결과입니다.

```text
$ node same-bandwidth.mjs
target 1008 GB/s
  GDDR6X 21 Gbps   12 devices   384 pins   24 GB   58 W
  GDDR7  28 Gbps    9 devices   288 pins   18 GB   36 W
  HBM2E  3.2 Gbps   3 devices  3072 pins   48 GB   48 W
  HBM3   6.4 Gbps   2 devices  2048 pins   32 GB   32 W
target 3350 GB/s
  GDDR6X 21 Gbps   40 devices  1280 pins   80 GB  194 W
  GDDR7  28 Gbps   30 devices   960 pins   60 GB  121 W
  HBM2E  3.2 Gbps   9 devices  9216 pins  144 GB  161 W
  HBM3   6.4 Gbps   5 devices  5120 pins   80 GB  105 W
512 pins at 21 Gbps: 1344 GB/s
512 pins at 28 Gbps: 1792 GB/s
512 pins at 48 Gbps: 3072 GB/s
```

W 열은 출처가 다른 값을 섞어 계산했으므로 순위로 읽지 않습니다. 이유는 아래에서 설명합니다.

첫 번째 목표인 1 TB/s에서는 어느 쪽으로도 만들 수 있습니다. GDDR6X는 chip 12개에 선 384개이고, 실제 RTX 4090의 구성과 같습니다. PCB로 되는 일이라면 interposer를 쓸 이유가 약합니다.

두 번째 목표인 3.35 TB/s에서는 사정이 달라집니다. GDDR6X라면 chip 40개에 선 1,280개, 더 빠른 GDDR7이라도 30개에 960개가 필요합니다. 512개를 쓰는 RTX 5090의 거의 두 배입니다. HBM3은 stack 5개로 끝나고 용량까지 80 GB로 H100과 맞습니다.

마지막 세 줄은 반대로 선을 512개로 묶고 pin rate를 올려 본 것입니다. DRAM 표준을 정하는 단체 JEDEC이 밝힌 GDDR7의 최대치 48 Gbps([Ch 4](/blog/embedded/hardware/hbm/chapter04-gddr))까지 올려도 3,072 GB/s라 H100에 못 미칩니다. **HBM과 GDDR이 갈리는 지점은 PCB의 선 수에 pin rate를 곱한 값**입니다. pin rate가 오르면 이 경계도 올라가므로, 1 TB/s나 2 TB/s 같은 고정된 숫자로 외우면 안 됩니다.

자리도 차이가 큽니다. GDDR7 chip은 Micron 자료에서 12 × 14 mm이니 30개면 `30 × 168 = 5,040 mm²`입니다. HBM3은 SK hynix가 발표 슬라이드에서 밝힌 [11 × 11 mm](https://www.servethehome.com/sk-hynix-hbm-packaging-at-hot-chips-2026/)로 5개에 `5 × 121 = 605 mm²`입니다.

### 전력 값은 얼마나 믿을 수 있나

pin 수와 달리 전력 열은 출처에 따라 순위가 바뀝니다.

- 같은 Micron 표의 GDDR6X와 HBM2E를 비교하면 HBM이 17% 적습니다(7.25 대 6.0).
- 앞의 논문은 GDDR5를 14.0, HBM2를 3.9 pJ/bit로 놓아 차이가 3.6배입니다. 그런데 Micron 표에서 두 메모리는 9.0과 7.0입니다. 무엇까지 에너지에 넣었는지가 서로 다릅니다.
- 같은 Micron의 자료라도 해가 다르면 기준이 다릅니다. 2024년 자료의 GDDR7 4.5는 2020년 자료의 HBM2E 6.0보다 작습니다. 그런데 같은 GDDR6도 두 자료에서 7.5와 6.5로 다르므로, 차이 전부를 세대가 새로워진 효과로 볼 수는 없습니다.
- HBM3에 논문의 3.92 대신 Micron의 HBM2E 값 6.0을 넣으면 3,350 GB/s에서 105 W가 161 W로 늘어, GDDR7의 121 W보다 커집니다.

"HBM은 전력이 적게 든다"는 말은 비교한 세대와 측정 범위를 함께 봐야 뜻이 있습니다. 반면 GDDR 하나와 HBM 하나를 어떻게 짝지어도 HBM의 pin 수는 두 목표 모두에서 네 배 이상입니다. 개수의 올림을 빼고 pin rate만 비교해도 3.3배(`21 ÷ 6.4`)가 넘어서, 전력처럼 순위가 뒤집히지는 않습니다. 대역폭이 stack 안에서 열로 바뀌는 과정은 [Ch 6](/blog/embedded/hardware/hbm/chapter06-thermal-power)에서 이어집니다.

## 내 작업에 맞는 쪽을 판정합니다

메모리를 고르는 사람은 대개 chip이 아니라 카드를 고릅니다. 작업 하나를 카드에 올릴 때 모자랄 수 있는 것은 셋입니다.

1. **용량**: 작업이 쓰는 데이터가 카드의 메모리에 다 들어가는가
2. **대역폭**: 초당 읽고 써야 하는 byte를 감당하는가
3. **연산**: 초당 해야 하는 계산(FLOP, 부동소수점 연산 횟수)을 감당하는가

셋 다 `필요한 양 ÷ 카드가 가진 양`으로 비율을 냅니다. 1을 넘는 항목이 있으면 카드 한 장으로는 안 되고, 가장 큰 항목이 먼저 막히는 곳입니다. 비교할 카드는 다섯 장입니다.

| 카드 | 메모리 | 용량 | 대역폭 | FP16 | FP32 |
|------|--------|------|--------|------|------|
| L40 | GDDR6 | 48 GB | 864 GB/s | 181 | 90.5 |
| RTX 4090 | GDDR6X | 24 GB | 1,008 GB/s | 165.2 | 82.6 |
| RTX 5090 | GDDR7 | 32 GB | 1,792 GB/s | 209.5 | 104.8 |
| H100 SXM | HBM3 | 80 GB | 3,350 GB/s | 989.5 | 67 |
| MI300X | HBM3 | 192 GB | 5,300 GB/s | 1,307.4 | 163.4 |

FP32와 FP16은 실수를 32 bit와 16 bit로 저장하는 형식입니다. FP16은 자릿수가 적은 대신 크기가 절반이고 계산도 빠릅니다. 두 열의 단위는 TFLOPS(초당 1조 번)입니다. FP16은 행렬곱 전용 회로의 값이고 sparsity(0을 건너뛰어 두 배로 세는 기능)를 뺐습니다. H100은 제품 페이지의 1,979가 sparsity를 포함하므로 절반으로 적었습니다. RTX 두 장은 곱한 값을 더해 가는 변수까지 FP32로 둘 때(FP32 누적)의 값이며, 그 변수도 FP16으로 두면(FP16 누적) 두 배입니다. 나머지 세 장의 자료에는 누적 형식이 적혀 있지 않습니다. 출처는 앞에서 링크한 백서와 제품 페이지입니다.

작업은 성격이 다른 네 가지를 골랐습니다.

- **7B decode**: 언어 모델이 token(글자 조각)을 하나씩 만드는 단계입니다. weight는 학습으로 정해진 계수이고, 7B는 그 수가 70억 개라는 뜻입니다. 한 token마다 weight 전체를 한 번 읽는다고 둡니다. weight 70억 개를 2 byte로 저장하면 14 GB이고, weight마다 곱셈과 덧셈을 한 번씩 해 14 GFLOP입니다. 요청 하나를 처리할 때의 값이며, 여러 요청을 묶어 함께 처리하는 batch는 넣지 않았습니다.
- **70B decode**: 같은 계산에서 weight만 열 배입니다.
- **격자 갱신**: 20 GB 격자를 초당 150번 훑습니다. byte당 0.5 FLOP을 FP32로 계산한다고 가정했습니다.
- **큰 행렬곱**: 16,384 × 16,384 행렬을 초당 60번 곱합니다. 행렬 세 개가 1.61 GB이고 연산은 2N³, 곧 8,796 GFLOP입니다. 읽은 값을 이상적으로 재사용한다고 둡니다.

```js title="memory-fit.mjs"
// Which runs out first on each card: capacity, bandwidth or compute?
const CARDS = [
  // name, GB, GB/s, dense FP16 TFLOPS, FP32 TFLOPS
  ["L40 (GDDR6)",       48,  864,  181.0,  90.5],
  ["RTX 4090 (GDDR6X)", 24, 1008,  165.2,  82.6],
  ["RTX 5090 (GDDR7)",  32, 1792,  209.5, 104.8],
  ["H100 SXM (HBM3)",   80, 3350,  989.5,  67.0],
  ["MI300X (HBM3)",    192, 5300, 1307.4, 163.4],
];

export function fit([name, gb, gbPerSec, fp16, fp32], job, usableBandwidth = 1) {
  const need = {
    capacity: job.gb / gb,
    bandwidth: job.gbPerStep * job.stepsPerSec / (gbPerSec * usableBandwidth),
    compute: job.gflopPerStep * job.stepsPerSec / 1000 / (job.fp32 ? fp32 : fp16),
  };
  const [limit, most] = Object.entries(need).sort((a, b) => b[1] - a[1])[0];
  return { name, need, limit, cards: Math.ceil(most) };
}

const JOBS = {
  "7B decode, 2 B/weight, 30 token/s":
    { gb: 14, gbPerStep: 14, gflopPerStep: 14, stepsPerSec: 30 },
  "70B decode, 2 B/weight, 30 token/s":
    { gb: 140, gbPerStep: 140, gflopPerStep: 140, stepsPerSec: 30 },
  "20 GB grid, FP32, 150 sweep/s":
    { gb: 20, gbPerStep: 20, gflopPerStep: 10, stepsPerSec: 150, fp32: true },
  "FP16 matmul N=16384, 60/s":
    { gb: 1.61, gbPerStep: 1.61, gflopPerStep: 8796, stepsPerSec: 60 },
};

const usable = Number(process.argv[2] ?? 1);
if (!(usable > 0 && usable <= 1)) throw new RangeError("usable bandwidth must be in (0, 1]");
for (const [title, job] of Object.entries(JOBS)) {
  console.log(title);
  for (const card of CARDS) {
    const { name, need, limit, cards } = fit(card, job, usable);
    const cells = Object.values(need).map(x => x.toFixed(2).padStart(5)).join(" ");
    console.log(`  ${name.padEnd(18)} ${cells}  ${cards} card(s), ${limit}`);
  }
}
```

숫자 세 개는 차례로 용량, 대역폭, 연산의 비율입니다. 끝에는 필요한 카드 수와 가장 먼저 막히는 항목이 나옵니다.

```text
$ node memory-fit.mjs
7B decode, 2 B/weight, 30 token/s
  L40 (GDDR6)         0.29  0.49  0.00  1 card(s), bandwidth
  RTX 4090 (GDDR6X)   0.58  0.42  0.00  1 card(s), capacity
  RTX 5090 (GDDR7)    0.44  0.23  0.00  1 card(s), capacity
  H100 SXM (HBM3)     0.17  0.13  0.00  1 card(s), capacity
  MI300X (HBM3)       0.07  0.08  0.00  1 card(s), bandwidth
70B decode, 2 B/weight, 30 token/s
  L40 (GDDR6)         2.92  4.86  0.02  5 card(s), bandwidth
  RTX 4090 (GDDR6X)   5.83  4.17  0.03  6 card(s), capacity
  RTX 5090 (GDDR7)    4.38  2.34  0.02  5 card(s), capacity
  H100 SXM (HBM3)     1.75  1.25  0.00  2 card(s), capacity
  MI300X (HBM3)       0.73  0.79  0.00  1 card(s), bandwidth
20 GB grid, FP32, 150 sweep/s
  L40 (GDDR6)         0.42  3.47  0.02  4 card(s), bandwidth
  RTX 4090 (GDDR6X)   0.83  2.98  0.02  3 card(s), bandwidth
  RTX 5090 (GDDR7)    0.63  1.67  0.01  2 card(s), bandwidth
  H100 SXM (HBM3)     0.25  0.90  0.02  1 card(s), bandwidth
  MI300X (HBM3)       0.10  0.57  0.01  1 card(s), bandwidth
FP16 matmul N=16384, 60/s
  L40 (GDDR6)         0.03  0.11  2.92  3 card(s), compute
  RTX 4090 (GDDR6X)   0.07  0.10  3.19  4 card(s), compute
  RTX 5090 (GDDR7)    0.05  0.05  2.52  3 card(s), compute
  H100 SXM (HBM3)     0.02  0.03  0.53  1 card(s), compute
  MI300X (HBM3)       0.01  0.02  0.40  1 card(s), compute
```

작업마다 결론이 다릅니다.

- **7B decode는 GDDR 카드 한 장이면 됩니다.** RTX 4090에서 가장 큰 비율이 0.58입니다. H100은 이 속도를 내는 데 필요하지 않습니다. 다만 초당 72 token(`1,008 ÷ 14`)을 넘기려면 RTX 4090 한 장의 대역폭이 모자랍니다.
- **70B decode는 GDDR 카드로 여러 장이 듭니다.** RTX 4090과 5090은 용량이 먼저, L40은 대역폭이 먼저 막힙니다. 48 GB인 L40도 5장이 필요하다는 점이 중요합니다. 용량만 보고 3장을 샀다면 초당 30 token은 나오지 않습니다.
- **격자 갱신은 대역폭이 정합니다.** 데이터는 모든 카드에 들어가는데도 GDDR 카드는 2~4장이 필요하고 HBM 카드는 한 장입니다. HBM에 들인 비용이 가장 뚜렷하게 효과를 내는 작업입니다.
- **큰 행렬곱은 메모리 종류와 상관이 없습니다.** 대역폭 비율은 가장 큰 L40에서도 0.11입니다. H100이 한 장으로 끝나는 까닭은 HBM이 아니라 FP16 연산 성능이 높아서입니다. RTX와 L40의 FP16 값을 두 배로 잡아도 GDDR 카드는 두 장씩 필요합니다.

### 대역폭을 다 쓰지 못하면 달라지는 것

위 계산은 공칭 대역폭을 100% 쓴다고 봤습니다. 실제로는 그보다 적게 씁니다. 70%만 쓴다고 가정하고 다시 돌립니다. 출력에서 70B decode 부분만 옮기면 다음과 같습니다.

```text
$ node memory-fit.mjs 0.7
...
70B decode, 2 B/weight, 30 token/s
  L40 (GDDR6)         2.92  6.94  0.02  7 card(s), bandwidth
  RTX 4090 (GDDR6X)   5.83  5.95  0.03  6 card(s), bandwidth
  RTX 5090 (GDDR7)    4.38  3.35  0.02  5 card(s), capacity
  H100 SXM (HBM3)     1.75  1.79  0.00  2 card(s), bandwidth
  MI300X (HBM3)       0.73  1.13  0.00  2 card(s), bandwidth
...
```

MI300X는 한 장에서 두 장이 되고, RTX 4090과 H100은 먼저 막히는 항목이 용량에서 대역폭으로 바뀝니다. 옮기지 않은 격자 갱신에서도 H100이 0.90에서 1.28로 올라 두 장이 되고, 한 장으로 남는 것은 MI300X뿐입니다. 비율이 0.7에서 1 사이라면 카드 한 장으로 된다고 단정하지 말고 실제 대역폭을 재야 합니다. 70%는 민감도를 보려고 고른 값이며 잰 효율이 아닙니다. 무엇이 대역폭을 깎고 어떻게 재는지는 [Ch 5](/blog/embedded/hardware/hbm/chapter05-bandwidth-bottleneck)에서 다룹니다.

작업을 바꾸는 방법도 있습니다. 70B의 weight를 1 byte로 줄이면 용량도 읽는 양도 절반이라 `70 ÷ 80 = 0.88`로 H100 한 장에 들어갑니다. RTX 4090은 `70 ÷ 24 = 2.92`로 여전히 3장입니다.

이 모델은 카드 여러 장에 일을 고르게 나눈다고 가정하고, 카드 사이의 통신을 뺐습니다. 장수가 많을수록 실제와 차이가 커지므로 GDDR 쪽에 유리한 가정입니다.

고르게 나눈다는 것은 모든 카드가 *같은 token*의 계산을 동시에 나눠 한다는 뜻입니다. 모델의 layer(층)를 카드별로 나누면 token 하나가 카드를 차례로 지나므로, 장수를 늘려도 요청 하나의 속도는 빨라지지 않습니다. 그때 70B의 상한은 카드 한 장의 대역폭을 140 GB로 나눈 값입니다. H100도 `3,350 ÷ 140 ≈ 24 token/s`라, 몇 장을 써도 30 token/s에 닿지 못합니다. **카드 수를 정하기 전에 일을 어떻게 나누는지부터 확인해야 합니다.**

언어 모델이 앞서 읽은 token의 계산 결과를 저장하는 KV cache도 뺐습니다. 이것까지 넣은 용량은 [Ch 8](/blog/embedded/hardware/hbm/chapter08-npu-gpu-usage)에서 계산합니다.

### HBM 카드라고 메모리가 남아돌지는 않습니다

대역폭을 용량과 연산으로 나눠 보면 뜻밖의 결과가 나옵니다.

| 카드 | 메모리를 한 번 다 읽는 시간 | FP16 연산 1,000번당 byte | FP32 연산 1,000번당 byte |
|------|------|------|------|
| L40 | 56 ms | 4.8 | 9.5 |
| RTX 4090 | 24 ms | 6.1 | 12.2 |
| RTX 5090 | 18 ms | 8.6 | 17.1 |
| H100 SXM | 24 ms | 3.4 | 50.0 |
| MI300X | 36 ms | 4.1 | 32.4 |

메모리를 가득 채워 매번 다 읽는 작업이라면 RTX 4090과 H100은 한 바퀴에 똑같이 24 ms가 걸립니다. H100은 그 시간에 3.3배 큰 데이터를 읽을 뿐입니다. FP16 행렬 연산에서는 연산당 byte가 H100 쪽이 오히려 적습니다. RTX 4090을 FP16 누적 기준으로 바꿔도 3.1로 H100과 비슷합니다. H100의 FP16 연산 성능은 RTX 4090의 세 배(FP16 누적 기준)에서 여섯 배(FP32 누적 기준)이고, 대역폭은 3.3배입니다. 이 정밀도에서 HBM은 메모리를 남아돌게 한 것이 아니라, 연산이 빨라진 만큼 벌어질 차이를 메운 셈입니다. 반대로 FP32를 쓰는 과학 계산에서는 H100이 연산당 네 배쯤 넉넉합니다. 앞의 큰 행렬곱을 FP32로 계산하면 필요한 장수가 H100은 8장, RTX 4090은 7장으로 뒤집힙니다. **같은 카드라도 쓰는 정밀도에 따라 답이 달라집니다.**

## 고르는 순서

앞의 계산을 순서로 옮기면 다음과 같습니다.

1. 작업이 쓰는 데이터 크기와, 한 단계에 읽고 쓰는 byte와 연산 수를 적습니다.
2. 목표 속도를 곱해 초당 필요한 양으로 바꿉니다.
3. 후보 카드의 사양으로 나눠 세 비율을 냅니다. 대역폭은 100%와 70%로 두 번 계산합니다.

먼저 GDDR 카드로 계산하고, 아래에서 맞는 줄을 찾습니다. 두 줄에 함께 해당하면 비율이 큰 쪽부터 풉니다.

| GDDR 카드로 낸 결과 | 고를 것 |
|------|---------|
| 대역폭을 70%로 계산해도 세 비율이 모두 1 이하 | GDDR 카드 한 장. HBM을 사도 목표 속도에는 도움이 없음 |
| 100%로는 1 이하인데 70%로는 대역폭이 1을 넘음 | 정하기 전에 실제 대역폭을 잼 |
| 용량만 1을 넘음 | 용량이 더 큰 카드. GDDR이라도 L40처럼 용량을 늘린 제품이 있음 |
| 대역폭이 1을 넘음(용량도 함께 넘는 경우 포함) | HBM 카드로 비율을 다시 계산. 일을 나눠도 통신이 적다면 GDDR 카드 여러 장 |
| 연산이 1을 넘고 가장 큼 | 메모리가 아니라 연산 성능으로 고름 |

세 번째 줄의 L40은 GDDR이 용량만 늘리는 방법을 보여 줍니다. L40의 48 GB를 32-bit 묶음 12개로 나누면 묶음마다 4 GB인데, Micron 자료의 GDDR6 chip은 최대 2 GB입니다. chip 두 개가 같은 선을 나눠 쓰면(clamshell 구성) 용량은 두 배가 되고 대역폭은 그대로입니다. Micron도 384-bit에서 이 구성으로 chip 24개, 48 GB까지 된다고 적습니다. NVIDIA가 L40의 chip 배치를 밝히지는 않았지만, 용량이 RTX 4090의 두 배인데도 대역폭은 늘지 않은 것이 이 계산과 맞습니다.

### 어떤 제품이 무엇을 쓰나

실제 제품을 메모리 종류로 나누면 다음과 같습니다.

| 메모리 | 제품 |
|--------|------|
| HBM | NVIDIA H100 SXM(HBM3), [H200](https://www.nvidia.com/en-us/data-center/h200/)(HBM3E), [B200](https://www.nvidia.com/en-eu/data-center/dgx-b200/)(HBM3E), AMD MI300X(HBM3), [MI325X](https://www.amd.com/en/products/accelerators/instinct/mi300/mi325x.html)(HBM3E) |
| GDDR | RTX 4090(GDDR6X), RTX 5090(GDDR7), L4·L40(GDDR6) |

GDDR이 게임용만은 아닙니다. L4와 L40은 데이터센터용 추론·그래픽 카드입니다. HBM도 AI 전용은 아닙니다. Samsung은 2016년 1월 [8 Gb die 네 장을 쌓은 4 GB HBM2](https://news.samsung.com/global/samsung-begins-mass-producing-worlds-fastest-dram-based-on-newest-high-bandwidth-memory-hbm-interface)를 양산하기 시작하면서, 쓸 곳으로 고성능 컴퓨팅과 그래픽, 네트워크, 서버를 들었습니다. SK hynix는 2022년 6월 8일 [H100에 들어갈 HBM3](https://news.skhynix.com/sk-hynix-to-supply-industrys-first-hbm3-dram-to-nvidia/)의 양산을, Micron은 2024년 2월 [H200에 들어갈 24 GB HBM3E](https://micron.gcs-web.com/news-releases/news-release-details/micron-commences-volume-production-industry-leading-hbm3e)의 양산을 발표했습니다. 세대별 속도와 용량은 [Ch 3](/blog/embedded/hardware/hbm/chapter03-hbm-generations)에 있습니다.

## 자주 하는 실수

### stack 하나와 chip 하나를 비교합니다

HBM3 stack 하나는 819.2 GB/s이고 GDDR6X chip 하나는 84 GB/s라 약 10배 차이입니다. 그런데 RTX 4090은 chip을 12개 써서 1,008 GB/s를 냅니다. HBM3 stack 1.2개와 같습니다. 카드의 총 대역폭끼리 비교해야 합니다.

### HBM을 DDR5의 다음 세대로 봅니다

HBM은 DDR을 대체하는 새 버전이 아니라 패키지부터 다른 갈래입니다. CPU에 쓰는 예도 있습니다. [Intel Xeon CPU Max](https://cdrdv2-public.intel.com/787743/354227-intel-xeon-cpu-max-series-configuration-and-tuning-guide-rev3.pdf)는 소켓마다 패키지 안에 HBM2E 64 GB를 stack 네 개로 넣었고, 64 GB 안에 들어가는 작업은 DDR 없이 돌릴 수 있습니다. 소켓 하나의 작업이 64 GB를 넘으면 DDR이 필요합니다. 둘은 역할을 나눠 함께 쓰입니다.

### GDDR과 LPDDR을 같은 것으로 봅니다

이름이 비슷해도 표준이 다르고 목표도 반대입니다. GDDR6은 JESD250, LPDDR5는 JESD209-5입니다. 앞은 pin rate를, 뒤는 전력을 우선합니다.

## 시리즈 구성

앞의 여덟 장은 HBM과 GDDR을, 뒤의 네 장은 HBM에 다 담지 못하는 데이터를 두는 CXL 메모리를 다룹니다. CXL(Compute Express Link)은 PCIe 물리 계층 위에서 메모리를 확장하는 연결 규격입니다.

| 장 | 답하는 질문 |
|----|-------------|
| Ch 1 (이 글) | HBM과 GDDR은 왜 갈렸고, 내 작업에는 무엇이 맞는가 |
| [Ch 2](/blog/embedded/hardware/hbm/chapter02-hbm-stack) | 데이터 선 1,024개가 어떻게 stack 하나에 들어가는가 |
| [Ch 3](/blog/embedded/hardware/hbm/chapter03-hbm-generations) | HBM2에서 HBM4까지 무엇이 바뀌었는가 |
| [Ch 4](/blog/embedded/hardware/hbm/chapter04-gddr) | GDDR은 pin rate를 어떻게 올렸는가 |
| [Ch 5](/blog/embedded/hardware/hbm/chapter05-bandwidth-bottleneck) | 공칭 대역폭을 왜 다 쓰지 못하고, 어떻게 재는가 |
| [Ch 6](/blog/embedded/hardware/hbm/chapter06-thermal-power) | 대역폭이 만든 열이 어떻게 대역폭을 깎는가 |
| [Ch 7](/blog/embedded/hardware/hbm/chapter07-memory-controller) | 컨트롤러는 명령을 어떤 순서로 보내는가 |
| [Ch 8](/blog/embedded/hardware/hbm/chapter08-npu-gpu-usage) | 언어 모델은 HBM을 무엇으로 채우는가 |
| [Ch 9](/blog/embedded/hardware/hbm/chapter09-cxl-mem) | HBM 다음 계층으로 CXL 메모리를 어디에 두는가 |
| [Ch 10](/blog/embedded/hardware/hbm/chapter10-cxl-mem-protocol) | CXL.mem의 왕복 지연과 링크 대역폭은 얼마인가 |
| [Ch 11](/blog/embedded/hardware/hbm/chapter11-cxl-device-types) | CXL 장치 Type 1·2·3은 무엇이 다른가 |
| [Ch 12](/blog/embedded/hardware/hbm/chapter12-cxl-pooling-fabric) | 여러 서버가 메모리를 어떻게 나눠 쓰는가 |

## 정리

- 대역폭은 DQ 수와 pin rate의 곱입니다. GDDR은 수백 개를 18~28 Gbps로, HBM은 수천 개를 그보다 훨씬 느리게 씁니다.
- 갈림길을 만든 것은 PCB입니다. 선 512개로는 48 Gbps까지 올려도 H100의 3,350 GB/s에 닿지 않습니다.
- 카드를 고를 때는 용량, 대역폭, 연산의 비율을 따로 냅니다. GDDR 카드에서 대역폭 비율이 1을 넘을 때 HBM이 값을 합니다.
- 전력 비교는 세대와 측정 범위가 같을 때만 믿습니다.

## 다음 편

[Ch 2: HBM 3D 스택 구조 분해](/blog/embedded/hardware/hbm/chapter02-hbm-stack)에서는 이 글에서 상자로만 그린 stack을 열어 봅니다. DRAM die를 어떻게 쌓고, TSV가 신호를 어떻게 위아래로 보내며, 많이 쌓을수록 왜 만들기 어려워지는지 다룹니다.

## 참고 자료

- GPU 사양: [NVIDIA Ada 백서 V2.02(2023)](https://images.nvidia.cn/aem-dam/Solutions/geforce/ada/nvidia-ada-gpu-architecture.pdf) 부록 A·C·D, [NVIDIA RTX Blackwell 백서 V1.1](https://images.nvidia.com/aem-dam/Solutions/geforce/blackwell/nvidia-rtx-blackwell-gpu-architecture.pdf) 부록 A, [H100 제품 페이지](https://www.nvidia.com/en-us/data-center/h100/), [Hopper 구조 설명](https://developer.nvidia.com/blog/nvidia-hopper-architecture-in-depth/), [AMD MI300X 제품 페이지](https://www.amd.com/en/products/accelerators/instinct/mi300/mi300x.html)(제품 페이지는 2026-12 확인)
- PCB의 선 수와 HBM2E 비교: [Micron, Integrating and Operating HBM2E Memory, Rev. A(2021-04)](https://web.archive.org/web/20241108235358/https://www.micron.com/content/dam/micron/global/public/products/technical-marketing-brief/micron-hbm2e-memory-wp.pdf) 1~2쪽
- 512-bit GDDR 카드의 앞선 예: [NVIDIA GeForce GTX 280 사양(2010-01 보존본)](https://web.archive.org/web/20100114020246/http://www.nvidia.com/object/product_geforce_gtx_280_us.html) 512-bit, 1,107 MHz, 141.7 GB/s
- HBM3 stack의 크기: [ServeTheHome, SK hynix HBM Packaging at Hot Chips 2026](https://www.servethehome.com/sk-hynix-hbm-packaging-at-hot-chips-2026/)에 실린 SK hynix 발표 슬라이드
- 에너지: [Micron, The Demand for Ultra-Bandwidth Solutions, Rev. A(2020-08)](https://web.archive.org/web/20240908024513/https://www.micron.com/content/dam/micron/global/public/products/technical-marketing-brief/ultra-bandwidth-solutions-tech-brief.pdf) Table 1, [Micron GDDR7 product brief, Rev. A(2024-06)](https://web.archive.org/web/20250405084126/https://www.micron.com/content/dam/micron/global/public/products/product-flyer/gddr7-product-brief.pdf) Table 1, [O'Connor 외, Fine-Grained DRAM, MICRO 2017](https://research.nvidia.com/publication/2017-10_fine-grained-dram-energy-efficient-dram-extreme-bandwidth-systems) Figure 1과 2.1절

## 관련 항목

- [Ch 4: GDDR6·GDDR6X·GDDR7](/blog/embedded/hardware/hbm/chapter04-gddr) — 이 글에서 넘긴 NRZ·PAM4·PAM3의 전압 여유 계산
- [Ch 5: 메모리 대역폭 병목 분석](/blog/embedded/hardware/hbm/chapter05-bandwidth-bottleneck) — 대역폭과 연산 중 무엇이 막히는지 그래프로 보는 roofline
- [Embedded Performance Engineering: CXL.mem과 LLM inference KV cache](/blog/embedded/performance-engineering/part6-05-case-cxl-llm-kv-cache) — H100의 80 GB가 모자랄 때 데이터를 밖으로 옮기는 설계 계산
