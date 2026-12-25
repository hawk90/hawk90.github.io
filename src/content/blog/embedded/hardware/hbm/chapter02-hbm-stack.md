---
title: "HBM 3D 스택 구조 분해 — TSV·Microbump·Base Die의 역할"
slug: "embedded/hardware/hbm/chapter02-hbm-stack"
date: 2026-05-16T09:02:00
description: "HBM stack을 층수별로 뜯어보고 die와 틈의 두께, 여분 배선이 살리는 수율, 16-Hi가 12-Hi보다 싸지는 조건을 공개된 숫자로 계산합니다."
series: "HBM·GDDR 심화"
seriesOrder: 2
tags: [hbm, tsv, 3d-stack, base-die]
draft: false
topics: ["embedded", "embedded/hardware"]
---

## 한 줄 요약

> **HBM은 DRAM die를 쌓아 용량을 늘리고, die를 뚫는 배선 수천 개로 층을 위아래로 잇습니다.** 층을 더 쌓아도 대역폭은 그대로입니다. 대신 die는 얇아지고, 한 번에 성공해야 하는 연결은 늘어납니다. 여분 배선을 두고 잘 나눠 배치해야 그 부담을 견딥니다.

## 어떤 문제를 푸는가

HBM3E 36 GB 부품 하나에는 DRAM die가 12장 들어 있습니다. 이렇게 쌓은 die의 수를 12-Hi처럼 적습니다. 맨 위 die의 데이터는 아래 11장을 지나 밖으로 나와야 합니다. stack 전체의 데이터 선은 1,024개이고, 층마다 1,024개를 모두 잇는다고 보면 12층의 연결은 12,288개입니다. 하나라도 끊기면 어떻게 될까요? 그리고 12장이 된다면 왜 처음부터 16장을 쌓지 않았을까요?

[Ch 1](/blog/embedded/hardware/hbm/chapter01-overview)에서는 HBM을 상자 하나로 그렸습니다. 이 글은 그 상자를 엽니다. 먼저 데이터 한 bit가 지나는 길을 따라가며 부품의 이름과 역할을 익힙니다. 그다음 공개된 숫자로 세 가지를 계산합니다.

- **높이:** 정해진 패키지 두께에 16장을 넣으려면 die와 틈이 얼마나 얇아야 하는가
- **연결:** 여분 배선이 없다면, 또는 잘못 배치했다면 stack을 몇 개나 버리는가
- **비용:** 층당 수율이 얼마를 넘어야 16장이 12장보다 싼가

수율은 만든 것 가운데 정상인 것의 비율입니다. 계산은 모두 공개 자료의 값에 가정을 더한 모델이며, HBM을 잰 결과가 아닙니다. HBM 제조사는 수율과 배선 고장률을 공개하지 않습니다. 그래서 이 글의 숫자는 실제 수율이 아니라, 무엇이 결과를 좌우하는지를 읽는 데 씁니다.

## 데이터 한 bit가 지나는 길

![DRAM die 네 장과 base die를 쌓은 단면. 맨 위 die에서 나온 데이터가 아래 die들의 TSV와 microbump를 차례로 지나 base die의 TSV 영역에 닿고, 옆의 PHY로 옮겨 가 interposer를 거쳐 GPU로 나감](/images/blog/hardware/hbm/diagrams/ch02-path.svg)

그림의 붉은 선이 맨 위 die에서 GPU까지 가는 길입니다. 크기와 배선 수는 알아보기 쉽게 단순화했습니다. 지나는 부품은 넷입니다.

**TSV**(Through-Silicon Via)는 die를 위아래로 뚫어 구리로 채운 배선입니다. 아래쪽 die는 자기 데이터만 내보내지 않고 위쪽 die의 데이터도 지나가게 해야 하므로, 같은 자리에 TSV가 뚫려 있습니다. 맨 위 die는 지나갈 데이터가 없어 끝까지 뚫을 필요가 없습니다. SK hynix가 [Hot Chips 2026](https://www.servethehome.com/sk-hynix-hbm-packaging-at-hot-chips-2026/)에서 보인 16-Hi 단면 사진에도 맨 위 die를 관통한 TSV는 보이지 않습니다. [Micron의 HBM2E 기술 자료](https://web.archive.org/web/20241108235358/https://www.micron.com/content/dam/micron/global/public/products/technical-marketing-brief/micron-hbm2e-memory-wp.pdf)(Rev. A, 2021년 4월)는 DRAM 층 하나에 TSV가 약 5,000개라고 적습니다. [Samsung의 8 Gb HBM2 die](https://news.samsung.com/global/samsung-begins-mass-producing-worlds-fastest-dram-based-on-newest-high-bandwidth-memory-hbm-interface)도 5,000개가 넘고, 이는 같은 용량의 TSV DDR4 die의 36배가 넘습니다.

**microbump**는 위 die의 TSV와 아래 die를 붙이는 작은 납땜 기둥입니다. SK hynix의 [2016년 Hot Chips 자료](https://old.hotchips.org/wp-content/uploads/hc_archives/hc28/HC28.21-Tutorial-Epub/HC28.21.1-Next-Gen-Memory-Epub/HC28.21.130-High-Bandwidth-KEVIN_TRAN-SKHYNIX-VERSION_FINAL-dcrp-t1-4_.pdf)에서 HBM2 바닥의 bump는 지름 25 µm, 간격 55 µm입니다. bump가 만든 틈은 보호 재료로 채웁니다. 이 재료를 underfill이라고 합니다. SK hynix는 die를 다 쌓은 뒤 액체 재료를 틈에 흘려 넣어 굳히고, 이 공정을 [MR-MUF(Mass Reflow Molded Underfill)](https://news.skhynix.com/en/sk-hynix-begins-volume-production-of-the-world-first-12-layer-hbm3e/)라고 부릅니다. Samsung은 12-Hi HBM3E에서 die 사이에 필름을 끼워 누르는 [TC NCF(Thermal Compression Non-Conductive Film)](https://news.samsung.com/global/samsung-develops-industry-first-36gb-hbm3e-12h-dram)를 썼습니다. 접합층이 열을 막는 정도는 [Ch 6](/blog/embedded/hardware/hbm/chapter06-thermal-power)에서 계산합니다.

**base die**는 맨 아래에서 DRAM die와 GPU를 이어 주는 회로 die입니다. 데이터를 저장하는 층이 아닙니다. buffer die나 logic die라고도 부릅니다. 하는 일은 SK hynix의 [2014년 Hot Chips 자료](https://old.hotchips.org/wp-content/uploads/hc_archives/hc26/HC26-11-day1-epub/HC26.11-3-Technology-epub/HC26.11.310-HBM-Bandwidth-Kim-Hynix-Hot%20Chips%20HBM%202014%20v7.pdf)에 실린 *HBM Base Die Architecture* 슬라이드의 구획으로 알 수 있습니다.

| 구획 | 하는 일 |
|------|---------|
| TSV 영역 | 위쪽 DRAM die들과 연결 |
| PHY(Physical Layer) | GPU 쪽 신호를 보내고 받는 회로 |
| test port | 다 쌓은 stack을 밖에서 직접 시험하는 단자 |
| IEEE 1500 | 시험 신호를 넣고 빼는 표준 접속 회로 |
| MBIST(Memory Built-In Self-Test) | 메모리 셀을 스스로 시험하는 회로 |

DRAM die는 셀을 빽빽하게 넣는 데 집중하고, 밖과 통신하거나 시험하는 일은 base die가 맡습니다. HBM4에서는 두 die를 만드는 공정까지 갈라집니다. SK hynix는 HBM3E까지 base die를 자체 기술로 만들었고, HBM4의 base die에는 [TSMC의 로직 공정](https://news.skhynix.com/en/sk-hynix-partners-with-tsmc-to-strengthen-hbm-technological-leadership/)을 쓰겠다고 2024년에 밝혔습니다. 정해진 면적에 기능을 더 넣기 위해서입니다.

**interposer**는 HBM과 GPU를 함께 올리는 얇은 배선판입니다. HBM은 여기에 납땜되어 GPU와 한 패키지가 됩니다. DIMM처럼 꽂고 빼는 부품이 아닙니다. 이 사실은 뒤에서 고장을 다룰 때 중요해집니다.

### 데이터 선은 전체의 일부입니다

TSV가 5,000개인데 데이터 선은 1,024개입니다. 나머지는 무엇일까요?

| 세는 대상 | 전체 | 데이터 선 | 비율 |
|-----------|-----:|----------:|-----:|
| HBM2E DRAM 층 하나의 TSV | 약 5,000 | 1,024 | 약 20% |
| HBM2E 바닥의 microbump | 6,303 | 1,024 | 16% |
| HBM4 바닥의 microbump | 16,148 | 2,048 | 13% |

HBM2E 값은 위 Micron 자료, HBM4 값은 SK hynix의 [Hot Chips 2026 발표](https://www.servethehome.com/sk-hynix-hbm-packaging-at-hot-chips-2026/) 슬라이드에서 가져왔고, 비율은 계산한 값입니다. TSV 줄은 데이터 bit마다 TSV 하나를 쓴다고 보았습니다. 나머지 자리는 명령, 주소, 타이밍 신호, 여분, 그리고 전원과 접지가 나눠 씁니다. Micron은 전원과 접지 bump를 신호 사이뿐 아니라 배열 전체에 퍼뜨렸다고 설명합니다. HBM4는 데이터 선이 두 배가 되었는데 전체 bump는 2.6배가 되었습니다. 제조사가 다른 두 제품이라 세대 차이로만 볼 수는 없지만, 데이터 선 수만 세면 연결의 양을 크게 낮춰 잡게 됩니다.

## 높이 쌓아도 대역폭은 그대로입니다

HBM의 데이터 선은 channel이라는 묶음으로 나뉩니다. channel마다 명령을 따로 받으므로 서로 다른 주소를 동시에 읽을 수 있습니다. 여기서 볼 것은 channel이 어느 die에 놓이는가입니다. SK hynix의 Hot Chips 2026 발표는 channel이 16개인 HBM의 구성을 다음처럼 보여 줍니다. HBM3와 HBM3E가 여기에 해당합니다.

- DRAM die 한 장이 channel 4개를 맡습니다.
- die 4장이 모이면 channel 16개, 곧 1,024-bit가 모두 채워집니다. 이 묶음이 rank 하나입니다.
- 16-Hi는 rank가 4개입니다.

![16장을 네 장씩 묶은 rank 4개. rank마다 channel 16개가 모두 있고, 네 rank가 같은 1,024개 데이터 선에 매달려 한 번에 하나씩 씀](/images/blog/hardware/hbm/diagrams/ch02-ranks.svg)

그림에서 channel 번호를 놓은 순서는 예입니다. 첫 네 장으로 데이터 선은 이미 다 찼습니다. 다섯 번째 장부터는 같은 선을 나눠 쓰는 자리에 놓입니다. 그래서 층을 늘리면 용량만 늘어납니다. 24 Gb(3 GB) die와 9.6 Gbps로 계산하면 다음과 같습니다.

| 적층 | rank | 용량 | 공칭 대역폭 |
|------|-----:|-----:|-----------:|
| 4-Hi | 1 | 12 GB | 1,228.8 GB/s |
| 8-Hi | 2 | 24 GB | 1,228.8 GB/s |
| 12-Hi | 3 | 36 GB | 1,228.8 GB/s |
| 16-Hi | 4 | 48 GB | 1,228.8 GB/s |

실제 제품도 그렇습니다. SK hynix의 2016년 자료에서 HBM2는 2·4·8-Hi가 각각 2·4·8 GB인데, 최고 대역폭은 셋 다 256 GB/s입니다. HBM2는 channel 구성이 달라 die 두 장이면 이미 최고 대역폭이 나옵니다. 몇 장에서 다 차는지는 세대마다 다르지만, 찬 뒤로 용량만 늘어나는 것은 같습니다. 오히려 한 선에 매달린 die가 많아지면 부담이 커집니다. NVIDIA와 텍사스대 연구진의 [Fine-Grained DRAM 논문(MICRO 2017)](https://research.nvidia.com/publication/2017-10_fine-grained-dram-energy-efficient-dram-extreme-bandwidth-systems)은 높은 stack에서 TSV의 전기적 부하가 늘어, TSV 수를 늘리고 속도를 낮추는 쪽으로 갈 수 있다고 봅니다.

대역폭을 올리려면 선을 늘리거나 선 하나를 빠르게 해야 합니다. 아래 표에서 데이터 폭이 늘어난 세대는 HBM4뿐입니다. HBM3는 폭을 그대로 두고 channel만 더 잘게 나눴습니다. channel 수만 늘려서는 공칭 대역폭이 커지지 않습니다. 대신 동시에 읽을 수 있는 주소가 많아집니다.

| 세대 | channel | 데이터 폭 |
|------|---------|-----------|
| HBM2 | 128-bit × 8 | 1,024-bit |
| HBM3 | 64-bit × 16 | 1,024-bit |
| HBM4 | 64-bit × 32 | 2,048-bit |

HBM2의 구성은 SK hynix의 2016년 자료에, HBM3와 HBM4의 channel 수는 JEDEC의 [HBM3 발표](https://www.jedec.org/news/pressreleases/jedec-publishes-hbm3-update-high-bandwidth-memory-hbm-standard)와 [HBM4 발표](https://www.storagenewsletter.com/2025/04/17/jedec-and-industry-leaders-collaborate-to-release-jesd270-4-hbm4-standard/)에 있습니다. 64-bit는 전체 폭을 channel 수로 나눈 값입니다.

channel은 다시 pseudo channel 두 개로 나뉩니다. 둘은 데이터 선을 반씩 갖고 따로 읽고 씁니다. 한 번에 옮기는 양이 절반이 되므로 작은 데이터만 필요할 때 버리는 전송이 줄어듭니다. JEDEC도 이 구조를 도입하면서 [유효 대역폭을 높인다](https://www.jedec.org/news/pressreleases/jedec-updates-groundbreaking-high-bandwidth-memory-hbm-standard)고 소개했습니다. 이 단위들에 요청을 흩는 방법은 [Ch 7](/blog/embedded/hardware/hbm/chapter07-memory-controller)에서 봅니다.

## 높이가 먼저 막습니다

HBM은 옆에 놓인 GPU와 높이가 맞아야 합니다. 그래야 평평한 냉각판 하나를 둘 위에 덮을 수 있습니다. Micron이 HBM2E의 4-Hi와 8-Hi를 같은 높이로 만든 이유입니다. Micron은 맨 위 die의 두께만 바꿔 두 제품의 높이를 맞췄습니다. 그렇게 쓸 여유가 없어지면 die와 틈을 모두 얇게 만들어야 합니다.

얼마나 얇아질까요? SK hynix의 발표 자료에는 die와 틈의 µm 값이 없고 비율만 있습니다. 그런데 비율과 전체 두께를 함께 놓으면 값을 거꾸로 구할 수 있습니다. SK hynix가 공개한 것은 다음과 같습니다.

| 바뀐 곳 | 패키지 두께 | die 두께 | 틈 높이 | 출처 |
|---------|-------------|----------|---------|------|
| 8-Hi → 12-Hi | 720 µm 그대로 | 0.6배 | 밝히지 않음 | 12-Hi HBM3E 발표(두께 같음, die 40% 얇게), Hot Chips 2026 |
| 12-Hi → 16-Hi | 720 → 775 µm | 0.9배 | 0.5배 | Hot Chips 2026 *Advanced MR-MUF for 16Hi* |

둘째 줄에서 12-Hi의 die 두께를 `t`, 틈을 `g`라고 하면 식이 둘 나옵니다. `fixed`는 base die처럼 층수와 상관없이 드는 두께입니다. 맨 위 die가 다른 die보다 두껍다면 그 차이도 여기에 들어갑니다. 이 계산은 `fixed`가 층수와 상관없이 같다고 **가정**합니다.

$$
12t + 12g + \text{fixed} = 720, \qquad 16(0.9t) + 16(0.5g) + \text{fixed} = 775
$$

`fixed`는 공개된 값이 없어 50·100·150 µm를 넣어 봅니다. 모르는 값을 하나로 정하지 않고 바꿔 보면, 결론이 그 값에 얼마나 기대는지도 보입니다.

```js title="hbm-stack-height.mjs"
// Unknowns: t and g are the die thickness and gap of the 12-high stack, in um.
//   12-high:  12 * t         + 12 * g         + fixed = 720
//   16-high:  16 * (0.9 * t) + 16 * (0.5 * g) + fixed = 775
export function solve(fixed, dieRatio = 0.9, gapRatio = 0.5) {
  const a = 16 * dieRatio, b = 16 * gapRatio;
  const det = 12 * b - 12 * a;
  const t = ((720 - fixed) * b - 12 * (775 - fixed)) / det;
  const g = (12 * (775 - fixed) - a * (720 - fixed)) / det;
  return { t, g, t16: t * dieRatio, g16: g * gapRatio };
}

console.log("fixed   8-Hi die/gap  12-Hi die/gap  16-Hi die/gap  16-Hi gap at 720");
for (const fixed of [50, 100, 150]) {
  const { t, g, t16, g16 } = solve(fixed);
  const old = t / 0.6;                              // 12-high die is 40% thinner
  const gap8 = (720 - fixed - 8 * old) / 8;         // what is left for 8 gaps
  const noRelief = (720 - fixed - 16 * t16) / 16;   // 16-high kept at 720 um
  const pair = (die, gap) => `${die.toFixed(1)} / ${gap.toFixed(1)}`.padStart(13);
  console.log(String(fixed).padStart(5), pair(old, gap8), pair(t, g), pair(t16, g16),
    noRelief.toFixed(1).padStart(16));
}
```

```text
$ node hbm-stack-height.mjs
fixed   8-Hi die/gap  12-Hi die/gap  16-Hi die/gap  16-Hi gap at 720
   50   72.5 / 11.3   43.5 / 12.3    39.1 / 6.2              2.7
  100    68.1 / 9.4   40.9 / 10.8    36.8 / 5.4              2.0
  150    63.8 / 7.4    38.3 / 9.2    34.5 / 4.6              1.2
```

이 글의 코드는 모두 Node.js v24.23.0에서 실행했습니다. `fixed`가 세 배로 달라져도 12-Hi die는 38~44 µm, 틈은 9~12 µm에 머뭅니다. 16-Hi는 die 35~39 µm에 틈 5~6 µm입니다. 가운데 줄을 실제 비율로 그리면 다음과 같습니다.

![fixed 100 µm일 때 계산한 단면을 같은 축척으로 그림. 8-Hi는 die 68 µm와 틈 9 µm, 12-Hi는 die 41 µm와 틈 11 µm로 둘 다 전체 720 µm, 16-Hi는 die 37 µm와 틈 5 µm로 전체 775 µm](/images/blog/hardware/hbm/diagrams/ch02-height.svg)

그림에서 두 단계의 방법이 다르다는 것이 보입니다. **8장에서 12장으로 갈 때는 die를 깎았고, 12장에서 16장으로 갈 때는 틈과 die를 함께 줄이고 패키지도 높였습니다.** `fixed`가 100 µm인 줄에서 16층이 아낀 높이는 틈에서 86 µm, die에서 65 µm이고, 패키지가 55 µm를 더 내줬습니다. SK hynix는 이 단계의 난점으로 die 휨과 틈 채우기를 꼽습니다. 틈이 절반이 되면 그 사이로 재료를 고르게 흘려 넣기가 그만큼 어렵습니다.

패키지 두께가 775 µm로 늘어난 이유도 출력의 마지막 칸에 있습니다. 16-Hi를 720 µm에 넣으려면 틈이 1~3 µm여야 합니다. 납땜 기둥이 설 자리가 거의 없습니다. 패키지가 55 µm 두꺼워지면 이 틈이 5~6 µm로 넓어집니다.

### 이 계산을 얼마나 믿을까

오차는 크게 두 곳에서 옵니다. 하나는 `fixed`가 층수와 상관없이 같다는 가정입니다. Micron의 HBM2E처럼 맨 위 die의 두께로 높이를 맞췄다면 이 값은 층수에 따라 달라집니다. 16-Hi의 `fixed`가 20 µm만 작아도 12-Hi의 틈은 11 µm에서 8 µm로 줄어듭니다.

다른 하나는 발표된 비율이 반올림한 값이라는 점입니다. 0.9배가 실제로 0.875~0.925 사이이고 0.5배가 0.45~0.55 사이라면, 12-Hi die는 34~48 µm, 틈은 6~17 µm까지 넓어집니다. 8-Hi의 틈이 12-Hi보다 조금 작게 나온 것도 반올림 탓으로 보입니다. 소수점 아래는 의미가 없고, die는 40 µm 안팎, 틈은 10 µm 안팎이라는 자릿수만 읽어야 합니다.

자릿수가 맞는지는 다른 발표로 확인할 수 있습니다. Samsung은 자사 12-Hi HBM3E의 die 사이 틈이 7 µm라고 밝혔습니다. 공정이 다른 회사의 값이지만 같은 자릿수입니다. SK hynix는 구리끼리 직접 붙여 틈을 없애는 hybrid bonding을 쓰면 20-Hi에서 die를 최대 24% 두껍게 할 수 있다고 했습니다. 틈이 사라진 만큼 die가 두꺼워진다면 그 틈은 die 두께의 24%입니다. 20-Hi의 패키지 두께는 발표에 없으므로 16-Hi와 같은 775 µm라고 **가정**하면 식은 `20 × (t + 0.24t) + fixed = 775`입니다. `fixed`에 50~150 µm를 넣으면 die는 25~29 µm, 틈은 6~7 µm입니다. 16-Hi에서 구한 5~6 µm와 자릿수가 같습니다.

맞지 않는 자료도 있습니다. [EE Times Japan](https://eetimes.itmedia.co.jp/ee/articles/2601/13/news098.html)은 SK hynix가 16-Hi HBM4의 DRAM wafer를 30 µm까지 얇게 했다고 보도했습니다. 위 계산의 35~39 µm보다 얇습니다. 같은 식에서 30 µm가 나오려면 `fixed`가 약 245 µm여야 합니다. HBM4와 HBM3E의 차이인지, `fixed`를 너무 작게 잡은 것인지는 공개된 자료만으로 가를 수 없습니다.

## 연결 하나가 끊기면

이제 처음 질문으로 갑니다. 이 모델은 층마다 데이터 선 1,024개를 모두 센다고 단순하게 봅니다. 12층이면 12,288번 성공해야 합니다. 하나가 실패할 확률이 `f`이면 stack이 멀쩡할 확률은 `(1 − f)^12288`입니다.

HBM의 `f`는 공개되지 않습니다. 대신 [DATE 2010 논문](https://past.date-conference.com/proceedings-archive/2010/DATE10/PDFFILES/03.3_4.PDF)은 당시 접합 기술로 미루어 TSV 하나의 실패율을 1만분의 1에서 10만분의 1로 잡았습니다. 잰 값이 아니라 추정입니다. 여분이 없는 stack은 실패율이 10만분의 1이면 88%, 1만분의 1이면 29%만 살아남습니다. 1만분의 1에서는 열에 일곱을 버리는 셈입니다. die 한 장은 256-bit만 내보내므로 맨 위 세 층에서 꼭 필요한 선은 1,024개보다 적습니다. 그것만 세면 연결은 10,752개이고, 29%가 34%로 바뀝니다. 결론은 같습니다.

그래서 여분 배선을 둡니다. 데이터 선 8개마다 여분 1개를 두면, 그 묶음에서 하나가 끊겨도 신호를 한 칸씩 옆으로 옮겨 살립니다. Micron의 HBM2E는 GPU와 만나는 바닥의 연결에 byte마다 여분 하나를 두고 이 방식으로 고칩니다. stack 안쪽 TSV의 여분 구성은 공개된 자료를 찾지 못했습니다. 아래 모델은 안쪽도 같은 비율이라고 **가정**합니다.

여분이 있어도 한 묶음에서 두 개가 끊기면 고치지 못합니다. 문제는 고장이 고르게 흩어지지 않는다는 점입니다. HBM의 TSV 수리를 다룬 [연세대 연구(IEEE Access, 2025)](https://doi.org/10.1109/ACCESS.2025.3541678)는 실제 고장이 한 수리 묶음 안에 몰리는 경향이 있다고 적습니다. 다음 그림의 위아래는 고장 난 자리가 같고 묶는 방법만 다릅니다. X 표시 두 개가 같은 색인지 보세요.

![선 여덟 개와 여분 하나를 묶는 두 방법. 위는 이웃한 선끼리 같은 묶음이라 나란한 두 고장이 한 묶음에 들어가 여분 하나로 고치지 못함. 아래는 이웃한 선이 서로 다른 묶음이라 같은 두 고장을 각 묶음의 여분으로 고침](/images/blog/hardware/hbm/diagrams/ch02-spares.svg)

다음 코드는 stack 20만 개에 고장을 무작위로 뿌리고 살아남는 비율을 셉니다. 고장이 하나씩 나는 경우와, 이웃한 두 개가 함께 나는 경우를 비교합니다. 끊기는 배선의 평균 개수는 두 경우가 같습니다. `adjacent`는 이웃끼리 여분을 나눠 쓰는 배치이고, `spread`는 이웃이 서로 다른 여분을 쓰는 배치입니다.

```js title="hbm-stack-lanes.mjs"
// Fraction of 12-high stacks whose 1,024 data wires all work.
// The spare layout and the fault shapes are assumptions, not a vendor design.
const DATA = 1024, LAYERS = 12, GROUP = 9;          // 8 data wires + 1 spare
const WIRES = (DATA / 8) * GROUP;                   // 1,152 wires per layer
const GROUPS = WIRES / GROUP;

let seed = 20261224;                                // mulberry32, repeatable
function random() {
  seed = (seed + 0x6D2B79F5) | 0;
  let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
  return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
}
function poisson(mean) {
  let n = 0;
  for (let p = random(); p > Math.exp(-mean); p *= random()) n++;
  return n;
}

const adjacent = wire => Math.floor(wire / GROUP);  // neighbours share a spare
const spread = wire => wire % GROUPS;               // neighbours use different spares

export function simulate({ rate, width, groupOf, stacks = 200_000 }) {
  let good = 0;
  for (let s = 0; s < stacks; s++) {
    const broken = new Set();
    const events = poisson(WIRES * LAYERS * rate / width);
    for (let e = 0; e < events; e++) {
      const layer = Math.floor(random() * LAYERS);
      const first = Math.floor(random() * WIRES);
      for (let i = 0; i < width; i++) broken.add(layer * WIRES + (first + i) % WIRES);
    }
    const used = new Set();
    let ok = true;
    for (const id of broken) {
      const key = Math.floor(id / WIRES) * GROUPS + groupOf(id % WIRES);
      if (used.has(key)) { ok = false; break; }     // second fault, no spare left
      used.add(key);
    }
    if (ok) good++;
  }
  return good / stacks;
}

const pct = x => (100 * x).toFixed(2).padStart(6) + "%";
console.log("fault rate   no spare   single faults   pairs, adjacent   pairs, spread");
for (const rate of [1e-5, 1e-4]) {
  console.log(rate.toExponential(0).padStart(10), "  ", pct((1 - rate) ** (DATA * LAYERS)),
    "       ", pct(simulate({ rate, width: 1, groupOf: adjacent })),
    "         ", pct(simulate({ rate, width: 2, groupOf: adjacent })),
    "       ", pct(simulate({ rate, width: 2, groupOf: spread })));
}
```

```text
$ node hbm-stack-lanes.mjs
fault rate   no spare   single faults   pairs, adjacent   pairs, spread
      1e-5     88.44%         100.00%            94.01%         100.00%
      1e-4     29.26%          99.94%            54.06%          99.97%
```

여분은 층마다 128개로, 데이터 선 1,024개의 12.5%입니다. 실패율 1만분의 1에서 한 줄을 왼쪽부터 읽어 봅시다. 여분이 없으면 29%, 여분이 있고 고장이 하나씩 나면 99.9%입니다. 그런데 같은 수의 고장이 둘씩 붙어서 나면 54%로 떨어집니다. 여분의 수는 그대로 두고 배치만 바꾸면 다시 99.9%대입니다.

**고장이 붙어서 날 때는 여분의 개수가 같아도 배치가 수율을 가릅니다.** 고장이 셋씩, 넷씩 붙어서 나더라도 이웃을 충분히 떨어뜨려 묶으면 같은 원리로 견딥니다. 다만 신호를 먼 여분으로 보내려면 배선이 길어지고 지연이 늘어나므로 공짜는 아닙니다.

이 모델은 데이터 선만 셌습니다. 명령과 주소를 나르는 선이 끊기면 피해가 더 큽니다. [조지아공대의 박사 논문(2017)](https://arxiv.org/abs/1704.03991)은 데이터 TSV 하나는 읽은 줄에서 대개 bit 하나를 망치지만, 주소 TSV 하나는 메모리의 절반을 읽지 못하게 할 수 있다고 분석합니다.

### 조립한 뒤에 끊기면

HBM은 interposer에 납땜하면 떼어 낼 수 없습니다. 앞의 Micron HBM2E 자료는 수리 기능이 없다면 납땜 하나가 잘못됐을 때 HBM만이 아니라 GPU와 다른 HBM까지 패키지 전체를 버려야 한다고 설명합니다. 그래서 base die의 시험 회로로 조립한 뒤에도 고칠 수 있게 했습니다. 순서는 다음과 같습니다.

1. **끊긴 선을 찾습니다.** boundary scan은 정해진 0과 1을 흘려 끊어진 선을 찾습니다. loopback 시험은 실제 속도로 돌려, 느릴 때는 멀쩡하고 빠를 때만 틀리는 선을 찾습니다.
2. **임시로 옮겨 봅니다.** soft lane repair는 끊긴 선의 신호를 이웃 선으로 한 칸씩 밀어 여분까지 씁니다. lane은 신호 선 하나를 말합니다. 전원을 끄면 사라지므로 맞게 고쳤는지 확인하는 단계입니다.
3. **영구히 굳힙니다.** hard lane repair는 퓨즈를 끊어 새 배치를 고정합니다. 되돌릴 수 없습니다.

실패하기 쉬운 곳은 두 군데입니다. 첫째, 옮긴 배치는 GPU와 HBM 양쪽에 똑같이 넣어야 합니다. 한쪽만 바꾸면 멀쩡하던 선까지 한 칸씩 어긋납니다. 둘째, 여분은 byte마다 하나뿐입니다. DBI(Data Bus Inversion, 바뀌는 신호 수를 줄이려고 byte를 뒤집어 보내는 기능)를 유지하려면 두 byte에 하나로 줄어듭니다. 같은 byte에서 두 번째 선이 끊기면 lane repair로는 고치지 못합니다.

## 16장이 12장보다 싸지는 지점

층을 늘리면 base die와 조립에 드는 고정 비용을 더 많은 용량이 나눠 냅니다. 대신 층을 붙일 때마다 실패할 기회가 생깁니다. 여기서는 다 쌓은 뒤에 시험하고, 한 층이라도 잘못됐으면 die를 모두 버린다고 **가정**합니다. 어느 쪽이 큰지는 층당 수율이 정합니다.

실제 공정에서는 die를 먼저 시험해 정상인 것만 쌓습니다. 이 선별이 없다면 결과가 어떨지는 간단히 계산됩니다. die의 95%가 정상이고 base die까지 모두 정상이어야 한다면, 12-Hi는 `0.95^13`으로 51%, 16-Hi는 42%만 살아남습니다. 95%는 계산을 위한 가정입니다. SK hynix의 [2016년 Hot Chips 자료](https://old.hotchips.org/wp-content/uploads/hc_archives/hc28/HC28.21-Tutorial-Epub/HC28.21.1-Next-Gen-Memory-Epub/HC28.21.130-High-Bandwidth-KEVIN_TRAN-SKHYNIX-VERSION_FINAL-dcrp-t1-4_.pdf)도 wafer(die를 잘라 내기 전의 원판) 상태에서 DRAM die와 base die를 각각 시험하고, 쌓은 뒤 stack을 다시 시험하는 순서를 보여 줍니다.

선별한 die를 쌓는다면 남는 변수는 층당 수율 `y`입니다. 비용의 단위는 선별을 통과한 DRAM die 한 장이고, `once`는 base die와 조립처럼 stack마다 한 번 드는 비용입니다. N층이 모두 성공할 확률은 `y^N`입니다. stack 하나를 시도할 때마다 `once + N`이 들고, 시도 하나에서 얻는 정상 die는 평균 `N × y^N`장입니다. 앞을 뒤로 나누면 정상 die 한 장당 비용이 됩니다.

$$
\text{die당 비용} = \frac{\text{once} + N}{N \cdot y^{N}}
$$

```js title="hbm-stack-cost.mjs"
// Cost unit: one DRAM die that already passed wafer test.
// once = base die plus everything paid once per stack, in the same unit.
export const costPerGoodDie = (n, layerYield, once) =>
  (once + n) / (n * layerYield ** n);
// Layer yield above which `tall` is cheaper per good die than `short`.
export const breakEven = (short, tall, once) =>
  (((once + tall) / tall) / ((once + short) / short)) ** (1 / (tall - short));

for (const [short, tall] of [[4, 8], [8, 12], [12, 16]]) {
  const row = [1, 2, 4].map(once => (100 * breakEven(short, tall, once)).toFixed(2) + "%");
  console.log(`${short}-Hi -> ${tall}-Hi  layer yield must exceed`, row.join("  "));
}
for (const y of [0.98, 0.99, 0.995, 0.999]) {
  const cost = [4, 8, 12, 16].map(n => costPerGoodDie(n, y, 2).toFixed(3));
  console.log(`layer yield ${(100 * y).toFixed(1)}%  stack ${(100 * y ** 16).toFixed(1)}% at 16-Hi  cost`, cost.join("  "));
}
console.log("untested 95% dies:", [4, 8, 12, 16].map(n => (100 * 0.95 ** (n + 1)).toFixed(1) + "%").join("  "));
```

```text
$ node hbm-stack-cost.mjs
4-Hi -> 8-Hi  layer yield must exceed 97.40%  95.54%  93.06%
8-Hi -> 12-Hi  layer yield must exceed 99.06%  98.29%  97.10%
12-Hi -> 16-Hi  layer yield must exceed 99.52%  99.09%  98.40%
layer yield 98.0%  stack 72.4% at 16-Hi  cost 1.626  1.469  1.487  1.554
layer yield 99.0%  stack 85.1% at 16-Hi  cost 1.562  1.355  1.316  1.321
layer yield 99.5%  stack 92.3% at 16-Hi  cost 1.530  1.301  1.239  1.219
layer yield 99.9%  stack 98.4% at 16-Hi  cost 1.506  1.260  1.181  1.143
untested 95% dies: 77.4%  63.0%  51.3%  41.8%
```

마지막 줄은 앞에서 말한 선별 없는 경우입니다. 앞의 세 줄은 더 높은 stack이 싸지기 시작하는 층당 수율입니다. 왼쪽부터 고정 비용이 DRAM die 1장, 2장, 4장어치일 때입니다. 고정 비용이 2장어치라면 8-Hi에서 12-Hi로 갈 때는 98.3%, 12-Hi에서 16-Hi로 갈 때는 99.1%를 넘어야 합니다. 두 가지를 읽을 수 있습니다.

- **높이 쌓을수록 문턱이 올라갑니다.** 나눠 낼 고정 비용은 이미 줄어들었는데, 실패했을 때 잃는 die는 늘기 때문입니다.
- **1%포인트가 순서를 뒤집습니다.** 가운데 네 줄에서 층당 수율이 99%면 12-Hi가 가장 싸고, 99.5%면 16-Hi가 가장 쌉니다. 98%면 8-Hi입니다.

이 모델은 층수가 달라도 `y`가 같다고 봅니다. 앞 절에서 본 대로 16-Hi는 die가 더 얇고 틈이 절반이라, 실제로는 같은 `y`를 지키기가 더 어렵습니다. 그러니 이 문턱은 넘어야 할 최소한입니다.

시험하는 때도 결과를 바꿉니다. 층마다 시험해서 실패한 층에서 멈출 수 있다면 버리는 die가 줄어 문턱이 내려갑니다. 고정 비용이 2장어치일 때 12-Hi에서 16-Hi로 가는 문턱은 99.1%에서 98.3%가 되고, 층당 수율 99%에서도 16-Hi가 가장 쌉니다.

패키지까지 가면 곱셈이 한 번 더 있습니다. stack 시험에서 걸러지지 않은 불량이 1%라면, HBM 8개를 쓰는 GPU는 `0.99^8`로 92.3%만 멀쩡합니다. 나머지 7.7%에서는 GPU와 정상인 HBM까지 위험해집니다. 조립하기 전 시험과 조립한 뒤 수리에 회로를 쓰는 이유입니다.

## 무엇을 보고 고를까

GPU를 고르거나 설계하는 쪽에서 적층 수를 볼 때는 막힌 것이 무엇인지부터 확인합니다. 판정하는 방법은 [Ch 1](/blog/embedded/hardware/hbm/chapter01-overview)에 있습니다.

| 막힌 것 | 도움이 되는 것 | 도움이 안 되는 것 |
|---------|----------------|-------------------|
| 용량, GPU 옆자리도 다 참 | 더 높은 stack. GB당 값이 올라도 자리를 늘릴 수 없으면 선택지가 이것뿐 | stack을 더 붙이는 계획 |
| 대역폭 | stack 수를 늘리거나 빠른 세대로 이동 | 같은 세대에서 12-Hi를 16-Hi로 바꾸기 |
| GB당 비용 | 층수별 견적을 GB당 값으로 나눠 비교. 층당 수율은 공개되지 않으므로, 위 문턱은 견적이 왜 갈리는지 물을 때 씀 | 층수가 많은 제품이 쌀 것이라는 짐작 |
| 온도 | 낮은 stack이나 열저항이 작은 접합([Ch 6](/blog/embedded/hardware/hbm/chapter06-thermal-power)) | 냉각을 그대로 두고 층만 늘리기 |

부품 공급사에 물어볼 것도 이 글의 계산에서 나옵니다. 여분 배선이 몇 개마다 하나인지, 이웃한 선이 같은 여분을 쓰는지, 조립한 뒤 lane repair를 몇 번 할 수 있는지, stack 시험에서 어떤 속도와 온도까지 확인하는지입니다.

## 자주 하는 실수

- **"12-Hi가 8-Hi보다 빠르다."** 같은 세대, 같은 pin rate라면 대역폭은 같습니다. 12-Hi 제품이 더 빠르게 나왔다면 pin rate가 올라간 것입니다.
- **"HBM4는 hybrid bonding이다."** 세대 이름이 접합 방식을 정하지 않습니다. SK hynix는 16-Hi를 MR-MUF로 쌓고, hybrid bonding은 20-Hi 이상을 위한 다음 기술로 소개합니다.
- **"base die는 원래 로직 공정이다."** SK hynix의 경우 HBM4부터입니다. 다른 제조사는 그 회사의 발표로 확인합니다.
- **"여분이 있으니 고장은 걱정 없다."** 위 모델에서 여분을 12.5% 두고도 고장이 붙어서 나면 절반 가까이를 잃었습니다.
- **HBM3 규격에 16-Hi가 있으니 HBM3 16-Hi 제품도 있다고 여깁니다.** JEDEC의 HBM3 발표는 4·8·12-Hi를 정의하고 16-Hi는 나중을 위한 확장으로 적었습니다. HBM4 발표는 4·8·12·16-Hi를 모두 정의합니다. 규격이 허용하는 것과 살 수 있는 것은 다릅니다.

## 정리

- 데이터는 DRAM die의 TSV와 microbump를 층마다 지나 base die로 내려오고, base die의 PHY가 interposer를 거쳐 GPU로 보냅니다.
- HBM3와 HBM3E에서는 die 4장이면 데이터 선이 모두 찹니다. 그 위로는 용량만 늘고 대역폭은 그대로입니다.
- 공개된 비율로 거꾸로 구한 12-Hi의 die는 40 µm 안팎, 틈은 10 µm 안팎입니다. 16-Hi로 갈 때는 틈을 절반으로 줄이고, die를 10% 더 깎고, 패키지를 55 µm 높였습니다.
- 이웃한 배선이 함께 고장 난다면, 여분의 개수가 같아도 배치가 수율을 가릅니다. 모델에서 이웃한 고장 두 개는 수율을 99.9%에서 54%로 떨어뜨렸고, 묶음을 흩자 99.9%대로 돌아왔습니다.
- 12-Hi보다 16-Hi가 싸려면 층당 수율이 약 99%를 넘어야 합니다. 이 값은 고정 비용의 가정에 따라 98.4~99.5%로 움직입니다.

## 다음 편

[Ch 3: HBM 세대 비교](/blog/embedded/hardware/hbm/chapter03-hbm-generations)에서는 같은 구조가 세대를 거치며 어떻게 빨라졌는지 봅니다. HBM4가 pin rate 대신 데이터 선을 2,048개로 늘린 방식도 다룹니다.

## 관련 항목

- [Ch 1: HBM과 GDDR의 분기점](/blog/embedded/hardware/hbm/chapter01-overview) — 데이터 선을 수천 개 쓰게 된 이유와 용량·대역폭 판정법
- [Ch 6: HBM의 열과 냉각](/blog/embedded/hardware/hbm/chapter06-thermal-power) — 층수와 접합층이 온도 차를 만드는 계산
- [Ch 7: HBM 컨트롤러 입문](/blog/embedded/hardware/hbm/chapter07-memory-controller) — channel과 bank에 요청을 흩는 방법
- [Ch 12: 메모리 풀링과 데이터센터 토폴로지](/blog/embedded/hardware/hbm/chapter12-cxl-pooling-fabric) — stack 수와 층수로 정해진 용량을 넘어야 할 때
