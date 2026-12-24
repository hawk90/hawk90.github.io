---
title: "HBM의 열과 냉각 — 온도 관측과 Clock 제한 사유 해석"
slug: "embedded/hardware/hbm/chapter06-thermal-power"
date: 2026-05-16T09:06:00
description: "HBM 대역폭이 전력과 stack 안 온도 차로 바뀌는 과정을 계산하고, 온도가 refresh와 clock 제한으로 대역폭을 줄이는지 판단하는 법을 정리합니다."
series: "HBM·GDDR 심화"
seriesOrder: 6
tags: [hbm, thermal, power, refresh]
draft: false
topics: ["embedded", "embedded/hardware"]
---

## 한 줄 요약

> **HBM은 대역폭을 쓸수록 뜨거워지고, 뜨거워질수록 쓸 수 있는 대역폭이 줄어듭니다.** 열이 주로 위로 빠져나가므로 많이 쌓을수록 아래쪽 die가 더 뜨겁습니다. 컨트롤러는 가장 뜨거운 die에 맞춰 refresh를 늘리고, 그래도 뜨거우면 요청이나 clock을 제한합니다.

## 어떤 문제를 푸는가

같은 서버에서 같은 추론 작업을 돌리는데, 시작할 때보다 한 시간 뒤의 처리량이 낮다고 합시다. 코드도 입력도 그대로입니다. [Ch 5](/blog/embedded/hardware/hbm/chapter05-bandwidth-bottleneck)에서는 대역폭을 깎는 요인으로 refresh, row activation, bank conflict를 봤습니다. 이 가운데 refresh는 온도에 따라 달라지고, 온도가 더 오르면 clock 제한도 끼어듭니다.

![대역폭을 쓰면 stack 전력이 늘고, 냉각이 정하는 위쪽 온도에 적층 온도 차가 더해져 가장 뜨거운 die의 온도가 되고, 컨트롤러가 refresh를 늘리거나 요청을 제한해 쓸 수 있는 대역폭이 줄어드는 순환](/images/blog/hardware/hbm/diagrams/ch06-heat-loop.svg)

이 글은 그림의 화살표를 차례로 따라갑니다. 앞의 세 절에서 대역폭이 몇 W가 되고, 그 전력이 stack 안에서 몇 도 차이를 만들고, 그 온도가 대역폭을 몇 % 깎는지 계산합니다. 뒤의 두 절에서는 냉각 방식과, 실제 장비에서 무엇을 읽어 원인을 가리는지 봅니다. 계산은 공개된 값에 가정을 더한 모델이며 HBM을 잰 결과가 아닙니다. 가정한 값은 그때마다 밝히고, 값을 바꾸면 결론이 어떻게 달라지는지도 함께 봅니다.

## 대역폭이 전력이 됩니다

DRAM에서 bit 하나를 꺼내려면 row를 열고, 데이터를 die 가장자리까지 옮기고, TSV(die를 위아래로 뚫어 잇는 배선)와 base die(stack 맨 아래의 회로 die)를 거쳐 GPU로 보내야 합니다. 두 부품의 구조는 [Ch 2](/blog/embedded/hardware/hbm/chapter02-hbm-stack)에 있습니다. 단계마다 배선의 전하를 채우고 비우므로 bit마다 에너지가 듭니다. 단위는 pJ/bit입니다. 1 pJ(피코줄)은 1조분의 1 J입니다. NVIDIA와 텍사스대 연구진의 [Fine-Grained DRAM 논문(MICRO 2017)](https://research.nvidia.com/publication/2017-10_fine-grained-dram-energy-efficient-dram-extreme-bandwidth-systems)은 HBM2의 접근 에너지를 다음처럼 나눕니다.

| 항목 | 에너지 |
|------|--------|
| row activation | 1.21 pJ/bit |
| stack 안의 데이터 이동 | 2.24 pJ/bit |
| interposer를 건너는 I/O | 0.3 pJ/bit |
| 합계(ECC 몫 포함) | 3.92 pJ/bit |

에너지의 대부분이 GPU로 나가는 배선이 아니라 stack 안에서 쓰입니다. 열도 그만큼 stack 안에서 생깁니다. 전력은 초당 bit 수에 bit당 에너지를 곱한 값입니다. HBM3 stack 하나의 공칭 대역폭 819.2 GB/s에 이 값을 넣으면 `819.2 × 8 × 3.92 ÷ 1000 ≈ 25.7 W`입니다. 3.92는 논문이 모델로 구한 *접근* 에너지라 대기 전력은 따로 더하지 않았습니다. 실제보다 작게 잡은 값으로 봅니다.

HBM2의 에너지를 HBM3에 그대로 쓴 것은 가정입니다. HBM3의 bit당 에너지가 이보다 20% 작다면 전력과 뒤에서 구할 온도 차도 20% 작아집니다. 출처에 따른 차이는 더 큽니다. Micron의 [2020년 자료](https://web.archive.org/web/20240908024513/https://www.micron.com/content/dam/micron/global/public/products/technical-marketing-brief/ultra-bandwidth-solutions-tech-brief.pdf)는 HBM2의 평균 소자 전력을 7.0 pJ/bit로 적습니다. 이 값을 넣으면 stack 하나가 `819.2 × 8 × 7.0 ÷ 1000 ≈ 45.9 W`로 1.8배가 되고, 온도 차도 같은 비율로 커집니다.

대역폭을 쓰지 않는다고 전력이 0이 되지도 않습니다. [HBM2 stack 두 개가 달린 VCU128 보드에서 전력을 잰 논문](https://arxiv.org/abs/2101.00969)에 따르면, 요청이 없을 때도 최대 부하의 약 3분의 1을 씁니다. 나머지 3분의 2가 대역폭에 비례한다고 보면, 대역폭을 절반으로 줄여도 전력은 `1/3 + 2/3 × 0.5 ≈ 67%`까지만 내려간다는 뜻입니다.

### 전압을 낮추는 이유

전하를 채우고 비우는 전력은 전압의 제곱에 비례합니다. 같은 논문은 HBM2의 전원을 1.2 V에서 0.98 V로 낮췄을 때 전력이 약 3분의 2(1.5분의 1)로 줄었다고 측정했고, 이는 `(1.2 ÷ 0.98)² ≈ 1.5`와 맞습니다. 다만 0.98 V보다 더 낮추자 bit 오류가 나타났습니다. 전압은 사용자가 마음대로 내리는 값이 아니라 규격과 제조사가 정하는 값입니다.

| 규격 | core 전원 | I/O |
|------|-----------|-----|
| HBM3 (JESD238) | 동작 전압 1.1 V | 신호 진폭 0.4 V |
| HBM4 (JESD270-4) | VDDC 1.0 V 또는 1.05 V | VDDQ 0.7·0.75·0.8·0.9 V 중 벤더 선택 |

VDDC는 DRAM 내부 회로의 전원이고 VDDQ는 I/O 회로의 전원입니다. 값의 출처는 JEDEC의 [HBM3 발표](https://www.jedec.org/news/pressreleases/jedec-publishes-hbm3-update-high-bandwidth-memory-hbm-standard)와 [HBM4 발표](https://www.storagenewsletter.com/2025/04/17/jedec-and-industry-leaders-collaborate-to-release-jesd270-4-hbm4-standard/)입니다. HBM3의 0.4 V는 신호가 흔들리는 폭이고 HBM4의 VDDQ는 전원 전압이라, 두 숫자를 나란히 놓고 비교하면 안 됩니다. 전원 전압만 보면 1.1 V에서 1.05 V로 내려갈 때 제곱 항은 `(1.05 ÷ 1.1)² ≈ 0.91`로 약 9% 줄어듭니다. 대역폭은 stack당 819.2 GB/s에서 2,048 GB/s로 2.5배가 되므로, 전압만으로는 전력 증가를 막지 못합니다.

## 전력이 온도 차가 됩니다

사람이 여러 겹으로 이불을 덮으면 안쪽이 가장 따뜻합니다. HBM stack에서는 die 사이의 접합층이 이불에 해당합니다. 접합층은 작은 금속 기둥인 microbump와, 그 사이를 채우는 수지인 underfill로 이뤄집니다. 열이 접합층 하나를 지날 때마다 아래위에 온도 차가 생기고, 그 차이가 층수만큼 쌓입니다.

![HBM stack 단면. base die와 DRAM die의 열이 접합층을 지나 위로 올라가며, 위로 갈수록 화살표가 굵어져 지나는 열이 많음을 나타냄](/images/blog/hardware/hbm/diagrams/ch06-heat-flow.svg)

화살표의 굵기는 그 층을 지나는 열의 양입니다. 맨 아래 접합층은 base die의 열만 지나지만, 위로 갈수록 아래 die들의 열이 합쳐집니다. 그래서 가장 뜨거운 곳은 냉각에서 가장 먼 아래쪽입니다. IBM이 chip 네 장을 쌓고 맨 아래 chip을 가열한 [실험](https://www.electronics-cooling.com/2013/03/measured-thermal-resistance-of-microbumps-in-3d-chip-stacks/)에서도 heat sink에서 먼 chip일수록 뜨거웠습니다.

### 1차원 모델로 계산하기

층 하나의 온도 차는 `지나는 열(W) × 단위 열저항(mm²·K/W) ÷ 면적(mm²)`입니다. 열저항은 전기의 저항처럼 열이 지나가기 어려운 정도입니다. 모델에 넣은 값은 다음과 같습니다.

| 입력 | 값 | 근거 |
|------|----|------|
| 접합층 열저항 | 8.0 mm²·K/W | 위 IBM 실험, 50 µm 간격 microbump와 underfill. HBM을 잰 값은 아님 |
| 면적 | 121 mm² | SK hynix가 Hot Chips 2026에서 밝힌 HBM3·HBM3E 패키지 크기 [11 × 11 mm](https://www.servethehome.com/sk-hynix-hbm-packaging-at-hot-chips-2026/). die는 이보다 작으므로 실제 온도 차는 더 커짐 |
| bit당 에너지 | 3.92 pJ/bit | 앞 절의 HBM2 값 |
| base die의 전력 비율 | 30% | 가정. 나머지는 DRAM die에 고르게 나눔 |

다음 코드는 맨 아래 접합층부터 올라가며 지나는 열을 더하고 온도 차를 쌓습니다. `rise`는 base die가 맨 위 DRAM die보다 몇 K 뜨거운지입니다. `top <=`는 base die를 85°C 이하로 두려면 맨 위 die가 몇 도 이하여야 하는지입니다. 85°C를 고른 이유는 다음 절에서 나옵니다.

```js title="hbm-stack-heat.mjs"
// 1-D model: all heat leaves through the top; every joint has the same resistance.
export function stackHeat({ gbPerSec, dies, joint = 8.0, baseShare = 0.3,
                            pjPerBit = 3.92, areaMm2 = 121 }) {
  const watts = gbPerSec * 8 * pjPerBit / 1000;   // Gbit/s * pJ/bit = mW
  const perDie = watts * (1 - baseShare) / dies;
  let crossing = watts * baseShare;               // heat entering joint 1
  let rise = 0;                                   // base die minus top die, in K
  for (let i = 0; i < dies; i++) {
    rise += crossing * joint / areaMm2;
    crossing += perDie;
  }
  return { watts, rise };
}

const show = (label, input) => {
  const { watts, rise } = stackHeat(input);
  console.log(`${label.padEnd(24)} ${watts.toFixed(1)} W  rise ${rise.toFixed(1)} K` +
              `  top <= ${(85 - rise).toFixed(1)} C`);
};
const hbm3 = { gbPerSec: 819.2, dies: 8 };
show("8-Hi", hbm3);
show("12-Hi", { ...hbm3, dies: 12 });
show("16-Hi", { ...hbm3, dies: 16 });
show("12-Hi, 1228.8 GB/s", { gbPerSec: 1228.8, dies: 12 });
for (const joint of [1.2, 13.5, 19.0]) show(`12-Hi, joint ${joint}`, { ...hbm3, dies: 12, joint });
for (const baseShare of [0, 0.6]) show(`12-Hi, base ${baseShare}`, { ...hbm3, dies: 12, baseShare });
```

Node.js v24.23.0에서 실행한 결과입니다.

```text
$ node hbm-stack-heat.mjs
8-Hi                     25.7 W  rise 8.2 K  top <= 76.8 C
12-Hi                    25.7 W  rise 12.7 K  top <= 72.3 C
16-Hi                    25.7 W  rise 17.1 K  top <= 67.9 C
12-Hi, 1228.8 GB/s       38.5 W  rise 19.0 K  top <= 66.0 C
12-Hi, joint 1.2         25.7 W  rise 1.9 K  top <= 83.1 C
12-Hi, joint 13.5        25.7 W  rise 21.4 K  top <= 63.6 C
12-Hi, joint 19          25.7 W  rise 30.1 K  top <= 54.9 C
12-Hi, base 0            25.7 W  rise 9.3 K  top <= 75.7 C
12-Hi, base 0.6          25.7 W  rise 16.0 K  top <= 69.0 C
```

앞의 세 줄을 보면 전력이 같은데도 8-Hi에서 16-Hi로 갈 때 온도 차가 8.2 K에서 17.1 K로 약 두 배가 됩니다. 열이 지나야 할 접합층이 두 배이기 때문입니다. 네 번째 줄처럼 대역폭까지 HBM3E의 1,228.8 GB/s로 올리면 12-Hi에서 19.0 K가 됩니다. 이때는 stack 위쪽을 66°C로 식혀야 아래쪽이 85°C에 머뭅니다.

### 어느 가정이 결론을 바꾸나

나머지 다섯 줄은 가정을 하나씩 바꾼 결과입니다.

- **접합층 열저항**이 결과를 가장 크게 움직입니다. 구리끼리 직접 붙이는 hybrid bonding의 측정값 [1.2 mm²·K/W](https://www.mdpi.com/2079-9292/14/13/2682)를 넣으면 1.9 K로 줄고, 같은 IBM 실험의 100 µm 간격 값 19.0을 넣으면 30.1 K로 늘어납니다. 기본 모델은 die 자체의 열저항을 뺐습니다. 같은 실험에서 chip 한 장을 지나는 열저항 약 5.5를 접합층 8.0에 더한 13.5를 넣으면 21.4 K입니다.
- **hybrid bonding의 1.2**는 wafer끼리 붙인 시험 chip의 값이고 HBM을 잰 것이 아닙니다. 같은 리뷰에 실린 HBM 연구들은 stack 전체의 열저항이 8-Hi에서 22.8%, 16-Hi에서 약 47% 줄었다고 보고합니다. die의 열저항을 뺀 이 모델은 접합층을 바꾼 효과를 실제보다 크게 보여 줍니다.
- **base die의 전력 비율**은 0%에서 60%까지 바꿔도 9.3~16.0 K입니다. 비율이 크면 전체 층을 다 지나는 열이 많아져 온도 차가 커집니다.

그래서 이 모델에서 믿을 것은 "12.7 K"라는 숫자가 아닙니다. 층수와 대역폭이 늘면 온도 차가 비례해 늘고, 그 기울기를 접합층이 정한다는 관계입니다. 제조사가 접합 공정을 내세우는 이유도 여기에 있습니다. SK hynix는 [12-Hi HBM3E 발표](https://news.skhynix.com/en/sk-hynix-begins-volume-production-of-the-world-first-12-layer-hbm3e/)에서 die 사이를 채우는 Advanced MR-MUF 공정([Ch 2](/blog/embedded/hardware/hbm/chapter02-hbm-stack))으로 이전 세대보다 열 방출 성능을 10% 높였다고 밝혔습니다.

모델은 옆으로 퍼지는 열, 아래 interposer로 빠지는 열, die 안의 특히 뜨거운 지점을 뺐습니다. 옆 GPU에서 넘어오는 열도 없습니다. 실제 제품의 온도를 이 값으로 예측하지 말고, 아래의 센서 값을 읽어야 합니다.

## 온도가 대역폭을 깎습니다

### 뜨거우면 refresh를 더 자주 합니다

DRAM 셀은 작은 capacitor에 담긴 전하로 0과 1을 구분합니다. 이 전하는 가만히 두어도 새어 나가므로, 다 새기 전에 읽어서 다시 채우는 refresh가 필요합니다. 온도가 오르면 더 빨리 샙니다. [DDR3 chip으로 잰 연구(ISCA 2013)](https://doi.org/10.1145/2485922.2485928)에서는 10°C 오를 때마다 데이터가 버티는 시간이 나쁜 경우 46.5% 줄었습니다. 버티는 시간이 거의 반으로 줄면 refresh도 약 두 배 자주 해야 합니다.

HBM에서는 이 조절이 자동으로 일어납니다. HBM2E stack은 `TEMP[2:0]` 신호로 필요한 refresh 간격을 알리고, 컨트롤러가 그 간격에 맞춥니다. [Altera의 Agilex 7 M-Series HBM2E 가이드](https://docs.altera.com/r/docs/773264/26.1.1/high-bandwidth-memory-hbm2e-interface-agilex-7-m-series-fpga-ip-user-guide/agilex-7-m-series-hbm2e-controller-details)에 실린 코드는 다음과 같습니다. tREFI는 refresh 명령 사이의 기준 간격입니다.

| `TEMP[2:0]` | refresh 간격 | 읽는 법 |
|---|---|---|
| `000` | 4 × tREFI | 차가움. 가장 드물게 refresh |
| `001` | 2 × tREFI | |
| `011` | 1 × tREFI | 기준 |
| `010` | 0.5 × tREFI | 두 배 자주 |
| `110` | 0.25 × tREFI | 네 배 자주 |

코드마다 몇 °C인지는 DRAM 제조사가 정합니다. 예를 들어 AMD FPGA의 HBM2는 0~85°C에서 기준 간격인 3.9 µs를, 85~95°C에서 절반인 1.95 µs를 씁니다([PG276](https://docs.amd.com/r/en-US/pg276-axi-hbm/Raw-Throughput-Evaluation)). 중요한 것은 이 코드가 stack의 평균이 아니라 **가장 뜨거운 die**를 기준으로 한다는 점입니다. 앞 절에서 구한 온도 차가 여기서 효과를 냅니다. 위쪽 die가 충분히 차가워도 아래쪽 die 하나가 뜨거우면 stack 전체의 refresh가 늘어납니다. Ch 5에서 본 AMD PG276의 temperature controlled refresh rate도 같은 역할을 하는 기능입니다.

### refresh가 가져가는 몫 계산하기

refresh 명령 하나가 도는 시간을 tRFC라고 합니다. 모든 bank를 한꺼번에 refresh하면 그동안 해당 pseudo channel은 읽고 쓰지 못하므로, 잃는 비율은 `tRFC ÷ refresh 간격`입니다.

HBM3의 tREFI는 최대 3.9 µs이고, 16 Gb die의 tRFC는 8-Hi 350 ns, 12-Hi 410 ns, 16-Hi 450 ns입니다. JESD238의 Table 93을 옮긴 [Ramulator 2의 HBM3 모델](https://github.com/CMU-SAFARI/ramulator2/blob/main/python/ramulator/dram/hbm3.py)에서 가져온 값입니다(2026-12 확인). 간격의 배수는 위 HBM2E 표에서 빌렸습니다.

```js title="hbm-refresh-loss.mjs"
// All-bank refresh: the pseudo channel is blocked for tRFC once every interval.
export function refreshLoss(tRfcNs, multiple, tRefiNs = 3900) {
  const loss = tRfcNs / (tRefiNs * multiple);
  if (!(loss > 0 && loss < 1)) throw new RangeError("tRFC must fit in the interval");
  return loss;
}

const peak = 819.2; // GB/s, HBM3 stack at 6.4 Gb/s
for (const [stack, tRfc] of [["8-Hi", 350], ["12-Hi", 410], ["16-Hi", 450]]) {
  for (const multiple of [1, 0.5, 0.25]) {
    const loss = refreshLoss(tRfc, multiple);
    console.log(`${stack.padEnd(5)} ${multiple} x tREFI  loss ${(loss * 100).toFixed(1)}%` +
                `  left ${(peak * (1 - loss)).toFixed(0)} GB/s`);
  }
}
```

```text
$ node hbm-refresh-loss.mjs
8-Hi  1 x tREFI  loss 9.0%  left 746 GB/s
8-Hi  0.5 x tREFI  loss 17.9%  left 672 GB/s
8-Hi  0.25 x tREFI  loss 35.9%  left 525 GB/s
12-Hi 1 x tREFI  loss 10.5%  left 733 GB/s
12-Hi 0.5 x tREFI  loss 21.0%  left 647 GB/s
12-Hi 0.25 x tREFI  loss 42.1%  left 475 GB/s
16-Hi 1 x tREFI  loss 11.5%  left 725 GB/s
16-Hi 0.5 x tREFI  loss 23.1%  left 630 GB/s
16-Hi 0.25 x tREFI  loss 46.2%  left 441 GB/s
```

첫 줄은 PG276의 값과도 맞습니다. PG276은 tRFC가 350 ns인 8-Hi HBM2가 최대 효율의 약 9%를 refresh로 잃는다고 적습니다.

기준 간격에서 9.0%이던 8-Hi의 손실이 두 배 자주 하면 17.9%, 네 배 자주 하면 35.9%가 됩니다. 많이 쌓은 stack은 tRFC도 길어서 같은 간격에서 더 많이 잃습니다. 적층은 온도를 올리고, 오른 온도의 대가도 키우는 셈입니다.

이 표는 **all-bank refresh만 쓰고 tRFC만 센 어림값**입니다. refresh 앞뒤로 row를 닫고 다시 여는 시간은 빠져 있습니다. 반대로 bank를 하나씩 refresh하는 per-bank refresh를 쓰면 한 bank가 쉬는 동안 다른 bank가 데이터를 보낼 수 있어 실제 손실이 줄어듭니다. PG276이 [Single Bank Refresh](https://docs.amd.com/r/en-US/pg276-axi-hbm/Reorder-Refresh-and-Power-Savings-Options-Tab) 옵션을 따로 두는 것도 이 때문입니다. per-bank refresh는 [Ch 7](/blog/embedded/hardware/hbm/chapter07-memory-controller)에서 이어집니다.

### 더 뜨거우면 요청을 막습니다

refresh를 늘려도 온도가 계속 오르면 열의 원인인 접근 자체를 줄여야 합니다. 같은 Agilex 가이드의 컨트롤러는 구간별로 다음처럼 움직입니다.

| DRAM 온도 | 컨트롤러 동작 |
|---|---|
| 85°C 미만 | 제한 없음 |
| 85~94°C | 설계자가 정한 비율만큼 AXI(칩 안의 회로가 컨트롤러에 읽기·쓰기를 요청하는 버스) 요청을 막음 |
| 95~105°C | 앞 구간 이상의 비율로 막음 |
| 105°C 초과 | 100% 막음 |

앞 절의 모델에서 85°C를 기준으로 삼은 이유가 이 표와 PG276의 refresh 전환 온도입니다. 마지막 안전장치는 CATTRIP(Catastrophic Trip) 신호입니다. die 하나라도 제조사가 정한 한계를 넘으면 stack이 이 신호를 올리고, 컨트롤러는 모든 접근을 멈춥니다. 되돌리려면 전원을 끄고 식혀야 합니다. AMD의 HBM IP에서는 이 한계가 [120°C](https://docs.amd.com/r/en-US/pg276-axi-hbm/Port-Descriptions)이며, 신호가 올라오면 곧바로 메모리 접근을 중단하라고 요구합니다. DRAM이 과열을 컨트롤러에 알리는 기능은 2016년 [JESD235A](https://www.jedec.org/news/pressreleases/jedec-updates-groundbreaking-high-bandwidth-memory-hbm-standard)에서 HBM 규격에 들어왔습니다.

## 냉각 방식

stack 안의 온도 차는 패키지를 산 뒤에 바꿀 수 없습니다. 시스템을 만드는 쪽이 정할 수 있는 것은 stack 위쪽의 온도입니다. HBM은 interposer 위, GPU 바로 옆에 붙어 있어 냉각이 두 가지를 함께 처리해야 합니다.

![lid가 있는 GPU 패키지 단면의 예. GPU die와 양옆 HBM stack의 열이 TIM1, lid, TIM2를 지나 cold plate 또는 heat sink로 나감](/images/blog/hardware/hbm/diagrams/ch06-cooling-stack.svg)

열은 아래에서 위로 읽습니다. GPU die와 HBM의 열은 TIM1을 지나 lid(금속 덮개)로 퍼지고, TIM2를 지나 cold plate나 heat sink로 나갑니다. TIM(Thermal Interface Material)은 면 사이의 빈틈을 메워 열을 전하는 재료입니다. 아래쪽의 microbump, underfill, interposer, 기판은 주로 신호와 전원이 지나는 길입니다. GPU와 HBM이 같은 lid를 나눠 쓰므로, GPU가 뜨거워지면 HBM 위쪽의 온도도 함께 올라갑니다.

H100의 공칭 대역폭 3.35 TB/s에 HBM2의 bit당 에너지를 넣으면 `3,350 × 8 × 3.92 ÷ 1000 ≈ 105 W`로, 최대 700 W의 15%입니다. 앞의 7.0 pJ/bit를 넣어도 약 188 W, 27%입니다. 이 어림대로면 냉각이 다루는 열의 대부분은 HBM이 아니라 GPU에서 옵니다.

제품이 밝힌 전력과 냉각 방식은 다음과 같습니다. TDP(Thermal Design Power)는 냉각 장치가 감당해야 하는 전력이고, SXM은 PCIe 카드가 아니라 서버 기판에 직접 붙이는 NVIDIA의 GPU 모듈 형식입니다.

| 제품 | 전력 | 냉각 |
|------|------|------|
| [A100 SXM4](https://images.nvidia.com/aem-dam/en-zz/Solutions/data-center/nvidia-ampere-architecture-whitepaper.pdf) | TDP 400 W | — |
| [H100 SXM](https://www.nvidia.com/en-us/data-center/h100/) | 최대 700 W | — |
| [H100 NVL](https://www.nvidia.com/en-us/data-center/h100/) (PCIe) | 350~400 W | 공랭, 슬롯 두 칸 |
| [DGX B200](https://www.nvidia.com/en-us/data-center/dgx-b200/) (B200 8개) | 시스템 최대 약 14.3 kW | 공랭(제품 페이지의 성능 각주) |
| [GB200 NVL72](https://www.nvidia.com/en-us/data-center/gb200-nvl72/) (GPU 72개) | — | 수랭 |

`—`는 링크한 자료에 없는 값입니다. 아래 두 줄은 같은 Blackwell 세대인데 냉각이 다릅니다. GPU 이름만 보고 냉각 방식을 정할 수 없고, 한 rack에 몇 개를 모으는지까지 봐야 합니다.

GPU 옆이 아니라 위에 HBM을 올리면 이 문제가 훨씬 어려워집니다. [imec가 2025년 반도체 학회 IEDM에서 발표한 시뮬레이션](https://www.imec-int.com/en/press/imec-mitigates-thermal-bottleneck-3d-hbm-gpu-architectures-using-system-technology-co)에서 12단 HBM 네 개를 GPU 위에 쌓은 구조는 GPU 최고 온도가 141.7°C였습니다. 같은 냉각 조건에서 지금처럼 옆에 둔 구조는 69.1°C였습니다. imec은 구조와 냉각을 함께 바꿔 70.8°C까지 낮췄습니다. 그 과정에서 GPU clock을 절반으로 낮췄고, 그 대가로 학습 단계가 28% 느려졌습니다.

## 무엇을 읽어 판단하는가

이제 처음의 문제로 돌아옵니다. 처리량이 떨어졌을 때 원인이 HBM의 열인지 가리려면 온도, clock, 제한 사유를 **같은 시각에** 기록해야 합니다. 장비마다 읽을 수 있는 값이 다릅니다.

| 장비 | HBM 온도 | 한계와 제한 신호 |
|------|----------|------------------|
| NVIDIA GPU | `nvidia-smi`의 Memory Current Temp | Memory Max Operating T.Limit Temp, Clocks Event Reasons |
| AMD GPU(Linux) | hwmon(Linux가 센서 값을 파일로 보여 주는 인터페이스)에서 label이 `mem`인 `temp3_input` | `temp3_crit`, `gpu_metrics`의 `hbm_thm_residency_acc` |
| AMD FPGA | `DRAM_y_STAT_TEMP[6:0]`(°C) | `DRAM_y_STAT_CATTRIP` |
| Altera Agilex 7 M | Thermal Status 레지스터의 `TEMPRD`(°C) | 같은 레지스터의 `TEMP`(refresh 간격), CATTRIP 핀 |

`hbm_thm_residency_acc`는 HBM 온도 때문에 제한된 정도를 누적하는 값이라 HBM을 원인으로 지목할 수 있습니다. Linux v6.18에서는 `gpu_metrics_v1_6`부터 v1_8까지의 구조체에 있으므로, 이 형식을 내보내는 GPU에서만 읽힙니다.

### NVIDIA GPU에서 읽기

이 글을 쓴 환경에는 NVIDIA GPU가 없어 아래 명령의 출력은 싣지 않습니다. 온도, clock, 전력, 제한 사유를 한 번에 봅니다.

```bash
nvidia-smi -q -d TEMPERATURE,CLOCK,POWER,PERFORMANCE
```

출력에서는 다섯 가지를 조심해서 읽습니다.

- **T.Limit은 온도가 아니라 남은 여유입니다.** 0에 가까울수록 한계에 가깝고, 0 이하이면 clock이 조정될 수 있습니다. [H100 PCIe 제품 설명서](https://openzeka.com/wp-content/uploads/2023/12/PB-11133-001_v01.pdf)에서는 GPU와 HBM을 함께 본 여유이며, -2°C에서 하드웨어가 clock을 절반으로 낮추고 -5°C에서 꺼집니다. 열 검증 기준은 HBM 95°C입니다.
- **메모리에는 한계가 따로 있습니다.** Memory Max Operating T.Limit Temp는 소프트웨어가 메모리 clock을 조정하기 시작하는 기준입니다. GPU의 한계와 섞지 않습니다.
- **제한 사유가 모두 `Not Active`이면** clock은 가능한 최고로 돌고 있습니다. 이때도 처리량이 낮다면 clock 제한이 아닌 원인을 찾습니다.
- **`N/A`는 0이 아닙니다.** Memory Current Temp는 지원하는 장치에서만 나옵니다. `N/A`를 온도 0이나 "제한 없음"으로 집계하면 뜨거운 장비를 정상으로 판단하게 됩니다.
- **제한은 잠깐씩 걸립니다.** 1초마다 한 번 읽으면 사이에 일어난 제한을 놓칩니다. Clocks Event Reasons Counters가 나오는 장치라면 제한된 시간이 µs로 누적되므로, 작업 전후의 차이를 봅니다.

### 제한 사유 비트 해석하기

제한 사유를 프로그램에서 읽을 때는 `nvidia-smi`의 바탕이 되는 C 라이브러리 NVML(NVIDIA Management Library)을 씁니다. `nvmlDeviceGetCurrentClocksEventReasons()`가 여러 사유를 비트마스크 하나로 돌려줍니다. 열과 전력에 관한 비트는 다섯 개입니다.

헤더의 상수 이름은 앞에 `nvmlClocksEventReason`이나 옛 접두사 `nvmlClocksThrottleReason`이 붙습니다. 예를 들어 `0x04`는 `nvmlClocksEventReasonSwPowerCap`, `0x40`은 `nvmlClocksThrottleReasonHwThermalSlowdown`입니다.

| 비트 | NVML 이름의 끝부분 | 뜻 |
|------|------|------|
| `0x04` | `SwPowerCap` | 전력을 많이 써서 소프트웨어가 clock을 낮춤 |
| `0x08` | `HwSlowdown` | 하드웨어가 clock을 절반 이하로 낮춤. 온도, 전력, 외부 신호가 원인이며 clock이 바뀌는 순간에도 켜질 수 있음 |
| `0x20` | `SwThermalSlowdown` | GPU나 메모리 온도가 한계를 넘지 않게 clock을 조정 |
| `0x40` | `HwThermalSlowdown` | 온도가 너무 높아 core clock을 절반 이하로 낮춤 |
| `0x80` | `HwPowerBrakeSlowdown` | 전원 장치 같은 외부 신호로 core clock을 절반 이하로 낮춤 |

다음 코드는 mask를 이름과 종류로 풀고, 표에 없는 비트는 버리지 않고 따로 보여 줍니다.

```js title="hbm-clock-mask.mjs"
const REASONS = [
  [0x04n, "power", "SwPowerCap"],
  [0x08n, "group", "HwSlowdown"],
  [0x20n, "thermal", "SwThermalSlowdown"],
  [0x40n, "thermal", "HwThermalSlowdown"],
  [0x80n, "power", "HwPowerBrakeSlowdown"],
];
export function clockMask(text) {
  if (typeof text !== "string" || !/^0x[0-9a-f]{1,16}$/i.test(text)) {
    throw new RangeError("64-bit hexadecimal mask required");
  }
  let rest = BigInt(text);
  const reasons = [];
  for (const [bit, kind, name] of REASONS) {
    if ((rest & bit) === 0n) continue;
    reasons.push(`${name}(${kind})`);
    rest &= ~bit;
  }
  return { reasons, otherBits: `0x${rest.toString(16)}` };
}

const samples = ["0x0000000000000004", "0x0000000000000024",
                 "0x0000000000000048", "0x0000000000000088",
                 "0x0000000000000001"];
for (const mask of samples) {
  const { reasons, otherBits } = clockMask(mask);
  console.log(mask, reasons.join(" + ") || "none", "other", otherBits);
}
```

```text
$ node hbm-clock-mask.mjs
0x0000000000000004 SwPowerCap(power) other 0x0
0x0000000000000024 SwPowerCap(power) + SwThermalSlowdown(thermal) other 0x0
0x0000000000000048 HwSlowdown(group) + HwThermalSlowdown(thermal) other 0x0
0x0000000000000088 HwSlowdown(group) + HwPowerBrakeSlowdown(power) other 0x0
0x0000000000000001 none other 0x1
```

두 번째 줄처럼 전력과 열 제한은 동시에 걸릴 수 있습니다. 세 번째와 네 번째 줄은 `HwSlowdown`만 보면 구분되지 않는 두 상황을 `0x40`과 `0x80`이 갈라 주는 예입니다. 마지막 `0x1`은 GPU가 쉬고 있다는 비트라 성능 문제가 아닙니다.

**`0x20`만으로는 HBM이 원인이라고 말할 수 없습니다.** NVML 헤더의 정의가 GPU 온도와 메모리 온도 두 조건을 함께 묶기 때문입니다. 어느 쪽인지는 두 온도를 각자의 한계와 비교해야 나옵니다.

### 읽은 값으로 판단하기

| 함께 관측한 것 | 먼저 의심할 것 | 확인 방법 |
|---|---|---|
| `0x20`이 켜지고 메모리 온도가 한계 근처, 메모리 clock 하락 | HBM의 열 | 풍량을 올리거나 냉각수 온도를 낮춰 같은 작업을 반복 |
| `0x20`이 켜지고 GPU 온도만 한계 근처 | GPU die의 열 | 전력 한도를 낮춰 clock과 온도 변화를 비교 |
| `0x04`만 켜짐 | 전력 한도 | 온도가 아니라 전력 한도 설정과 작업의 소비 전력 확인 |
| 비트도 clock도 그대로인데 뜨거울 때만 대역폭이 낮음 | refresh 증가 | FPGA라면 `TEMP` 코드를 기록. GPU라면 식힌 상태와 뜨거운 상태에서 같은 대역폭 시험을 비교 |
| 온도와 무관하게 대역폭이 낮음 | 접근 패턴 | Ch 5의 row hit와 bank conflict부터 확인 |

네 번째 줄이 놓치기 쉬운 경우입니다. refresh 증가는 clock 제한이 아니므로 제한 사유 비트에 나타나지 않습니다. 앞의 계산에서 all-bank refresh만 쓰는 8-Hi는 간격이 절반이 될 때 남는 대역폭이 746 GB/s에서 672 GB/s로 약 10% 줄어듭니다. per-bank refresh를 쓰면 이보다 덜 줄어듭니다. 원인을 모르는 10% 안팎의 하락이 온도를 따라 움직인다면 확인해 볼 값입니다.

## 자주 하는 실수

- **GPU 온도만 기록합니다.** GPU 온도에 여유가 있어도 HBM은 한계에 가까울 수 있습니다. 메모리 온도를 따로 남깁니다.
- **clock 제한이 있으면 모두 열 문제로 봅니다.** `0x04`와 `0x80`은 전력 쪽 사유입니다. 냉각을 강화해도 전력 한도는 그대로입니다.
- **시작 직후의 대역폭을 용량 계획에 씁니다.** 온도가 오르기 전의 값입니다. 온도가 더 변하지 않을 때까지 돌린 뒤 잽니다.
- **GDDR 카드의 냉각 경험을 그대로 옮깁니다.** RTX 4090의 GDDR6X는 기판 위에 흩어진 개별 chip이라([Ch 4](/blog/embedded/hardware/hbm/chapter04-gddr)) chip마다 열을 바로 뺄 수 있습니다. H100 SXM의 HBM3는 stack 5개([Ch 1](/blog/embedded/hardware/hbm/chapter01-overview))이고 각각 die를 쌓은 형태([Ch 2](/blog/embedded/hardware/hbm/chapter02-hbm-stack))라 아래 die의 열이 위 die를 지나야 합니다. 표면이 차가워도 안쪽이 뜨거울 수 있으므로 표면 온도 대신 내부 센서를 봅니다.

## 정리

- 대역폭은 bit당 에너지를 거쳐 열이 됩니다. HBM2의 3.92 pJ/bit로 어림하면 819.2 GB/s는 약 26 W입니다.
- 같은 전력이라도 적층이 두 배면 stack 안의 온도 차도 약 두 배입니다. 그 크기는 접합층의 열저항이 좌우합니다.
- refresh 간격은 가장 뜨거운 die가 정합니다. 간격이 절반이 되면 all-bank refresh의 손실은 두 배가 됩니다.
- 메모리 온도, GPU 온도, clock, 제한 사유를 같은 시각에 읽어야 원인을 가릴 수 있습니다.

## 다음 편

[Ch 7: HBM 컨트롤러 입문](/blog/embedded/hardware/hbm/chapter07-memory-controller)에서는 refresh를 포함해 컨트롤러가 bank와 row에 명령을 어떤 순서로 보내는지 봅니다. 이 글에서 all-bank refresh로만 계산한 손실을 컨트롤러가 어떻게 줄이는지로 이어집니다.

## 참고 자료

- 에너지와 전압: [O'Connor 외, Fine-Grained DRAM, MICRO 2017](https://research.nvidia.com/publication/2017-10_fine-grained-dram-energy-efficient-dram-extreme-bandwidth-systems) 2.1절, [Larimi 외, HBM Voltage Underscaling, arXiv 2101.00969](https://arxiv.org/abs/2101.00969)
- 열저항: [Colgan 외, 3D chip stack microbump 측정, Electronics Cooling 2013](https://www.electronics-cooling.com/2013/03/measured-thermal-resistance-of-microbumps-in-3d-chip-stacks/), [HBM hybrid bonding 리뷰, Electronics 14(13), 2682](https://www.mdpi.com/2079-9292/14/13/2682)
- refresh: [Liu 외, DRAM Data Retention, ISCA 2013](https://doi.org/10.1145/2485922.2485928) 4절, [Ramulator 2 HBM3 모델](https://github.com/CMU-SAFARI/ramulator2/blob/main/python/ramulator/dram/hbm3.py)
- 컨트롤러: [Altera HBM2E IP 가이드 26.1.1(2026-08-10)](https://docs.altera.com/r/docs/773264/26.1.1/high-bandwidth-memory-hbm2e-interface-agilex-7-m-series-fpga-ip-user-guide/agilex-7-m-series-hbm2e-controller-details), [AMD PG276(2025-12-17)](https://docs.amd.com/r/en-US/pg276-axi-hbm/Port-Descriptions)
- GPU 관측: [nvidia-smi 문서](https://docs.nvidia.com/deploy/nvidia-smi/index.html)(2026-12 확인), [NVML 헤더 620.70.06](https://github.com/NVIDIA/nvidia-settings/blob/620.70.06/src/nvml.h), [NVIDIA PB-11133-001_v02(2022-11, H100 PCIe)](https://openzeka.com/wp-content/uploads/2023/12/PB-11133-001_v01.pdf)(판매사가 올린 사본), [Linux amdgpu 온도 문서](https://docs.kernel.org/gpu/amdgpu/thermal.html), [`kgd_pp_interface.h` v6.18](https://github.com/torvalds/linux/blob/v6.18/drivers/gpu/drm/amd/include/kgd_pp_interface.h)

## 관련 항목

- [Ch 2: HBM 3D 스택 구조 분해](/blog/embedded/hardware/hbm/chapter02-hbm-stack) — 열이 지나는 microbump와 underfill 공정
- [Ch 5: 메모리 대역폭 병목 분석](/blog/embedded/hardware/hbm/chapter05-bandwidth-bottleneck) — 온도와 관계없는 손실 요인과 대역폭을 재는 방법
- [Embedded Performance Engineering: Thermal Throttling 분석](/blog/embedded/performance-engineering/part3-10-thermal) — CPU·SoC의 온도 제한을 Linux thermal zone으로 확인하는 방법
