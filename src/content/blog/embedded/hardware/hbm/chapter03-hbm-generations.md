---
title: "HBM2·HBM2E·HBM3·HBM3E 세대 비교 — JEDEC 표준 진화 흐름"
slug: "embedded/hardware/hbm/chapter03-hbm-generations"
date: 2026-05-16T09:03:00
description: "GPU 12종의 공개 대역폭을 stack 수·선 수·pin rate로 나눠, 세대가 올라갈 때 무엇이 빨라졌고 사양표의 세대 이름이 무엇을 알려 주지 않는지 계산합니다."
series: "HBM·GDDR 심화"
seriesOrder: 3
tags: [hbm, hbm2, hbm3, hbm3e, hbm4]
draft: false
topics: ["embedded", "embedded/hardware"]
---

## 한 줄 요약

> **HBM의 세대 이름은 메모리가 어느 정도까지 빨라졌는지를 짐작하게 할 뿐, 카드가 실제로 쓰는 속도는 알려 주지 않습니다.** HBM3E를 단 H200의 pin은 HBM3 규격의 6.4 Gbps와 비슷한 속도로 돕니다. 카드의 대역폭은 stack 수, stack당 선 수, pin rate의 곱으로 나눠 봐야 어디에서 늘었는지 보입니다.

## 어떤 문제를 푸는가

H100에는 HBM3가, H200에는 HBM3E가 붙어 있습니다. 대역폭은 3,350 GB/s에서 4,800 GB/s로 43% 늘었습니다. HBM3E의 속도 등급은 9.6 Gbps로 HBM3의 6.4 Gbps보다 50% 높으니, 메모리 세대가 바뀐 만큼 빨라졌다고 읽기 쉽습니다.

계산해 보면 다릅니다. H200의 메모리는 pin마다 6.25 Gbps쯤으로 돕니다. HBM3의 등급과 비슷합니다. 늘어난 43%의 절반은 H100에서 비어 있던 여섯 번째 stack 자리를 채운 데서 왔습니다.

이 글은 사양표의 대역폭을 세 숫자로 나누는 방법을 다룹니다. 먼저 세대마다 규격이 무엇을 허용했는지 보고, 2015년부터 2026년까지 나온 GPU 12종을 같은 식으로 나눠 비교합니다. 그다음 대역폭 숫자에는 나타나지 않는 변화와, 새 카드의 사양표를 읽는 순서를 정리합니다.

[Ch 2](/blog/embedded/hardware/hbm/chapter02-hbm-stack)에서 본 stack, die, channel, interposer의 뜻과 12-Hi 같은 표기를 알고 있으면 충분합니다. 이 시리즈의 GB와 TB는 십진 단위입니다. 여기서 쓰는 대역폭은 모두 제조사가 밝힌 공칭값이고, 프로그램이 받는 값은 [Ch 5](/blog/embedded/hardware/hbm/chapter05-bandwidth-bottleneck)에서 다룹니다.

## 세대마다 무엇이 커졌나

stack 하나의 대역폭은 `데이터 선 수 × pin rate ÷ 8`입니다. pin rate는 선 하나가 초당 보내는 bit 수입니다. 세대마다 규격이나 제조사 발표에서 대표 등급을 골라 모으면 다음과 같습니다.

| 세대 | 나온 해 | 선 수 | pin rate | stack당 대역폭 | stack당 용량 |
|------|------|-----:|-----:|-----:|------|
| HBM | 2013 | 1,024 | 1.0 Gbps | 128 GB/s | 1 GB |
| HBM2 | 2016, 2018 | 1,024 | 2.0, 2.4 Gbps | 256, 307 GB/s | 최대 8, 24 GB |
| HBM2E | 2020 | 1,024 | 3.6 Gbps | 461 GB/s | 16 GB |
| HBM3 | 2022 | 1,024 | 6.4 Gbps | 819 GB/s | 최대 64 GB |
| HBM3E | 2024 | 1,024 | 9.6 Gbps | 1,229 GB/s | 24, 36 GB |
| HBM4 규격 | 2025 | 2,048 | 8 Gbps | 2,048 GB/s | 최대 64 GB |
| HBM4 제품 | 2026 | 2,048 | 11.7 Gbps | 2,995 GB/s | 24~36 GB |
| HBM4E | 2026 | 2,048 | 16 Gbps | 4,096 GB/s | 32 GB |

이 표에는 성격이 다른 두 가지 값이 섞여 있습니다. HBM2, HBM3, HBM4 규격은 표준을 정하는 단체 JEDEC이 발표한 값입니다. 용량의 "최대"는 규격이 허용하는 조합이지 살 수 있는 제품이 아닙니다. HBM, HBM2E, HBM3E, HBM4 제품, HBM4E는 제조사가 발표한 값입니다.

가장 빠른 값만 모은 표도 아닙니다. Samsung은 HBM3E에서 [최대 1,280 GB/s](https://news.samsung.com/global/samsung-develops-industry-first-36gb-hbm3e-12h-dram)(계산하면 10 Gbps), HBM4에서 최대 13 Gbps까지 된다고 발표했습니다.

- **HBM:** 2013년에 처음 나왔고, 표의 값은 SK hynix의 [2014년 Hot Chips 자료](https://old.hotchips.org/wp-content/uploads/hc_archives/hc26/HC26-11-day1-epub/HC26.11-3-Technology-epub/HC26.11.310-HBM-Bandwidth-Kim-Hynix-Hot%20Chips%20HBM%202014%20v7.pdf)에서 가져왔습니다. 2 Gb die 네 장을 쌓아 1 GB이고, 전압은 1.2 V입니다.
- **HBM2:** JEDEC의 [2016년 발표](https://www.jedec.org/news/pressreleases/jedec-updates-groundbreaking-high-bandwidth-memory-hbm-standard)가 256 GB/s를, [2018년 개정(JESD235B) 발표](https://www.design-reuse.com/news/45324/jedec-high-bandwidth-memory-hbm-standard.html)가 2.4 Gbps와 12-Hi를 넣었습니다. 2.0 Gbps는 256 GB/s에서 계산한 값입니다.
- **HBM2E:** [SK hynix의 2020년 양산 발표](https://news.skhynix.com/sk-hynix-starts-mass-production-of-high-speed-dram-hbm2e/)입니다. 같은 해 [Samsung 제품](https://news.samsung.com/global/samsung-to-advance-high-performance-computing-systems-with-launch-of-industrys-first-3rd-generation-16gb-hbm2e)은 3.2 Gbps였습니다.
- **HBM3:** [JEDEC의 2022년 발표](https://www.jedec.org/news/pressreleases/jedec-publishes-hbm3-update-high-bandwidth-memory-hbm-standard)입니다.
- **HBM3E:** [SK hynix의 2024년 12-Hi 발표](https://news.skhynix.com/en/sk-hynix-begins-volume-production-of-the-world-first-12-layer-hbm3e/)입니다. 24 Gb(3 GB) die 8장이면 24 GB, 12장이면 36 GB입니다.
- **HBM4:** 규격은 [JEDEC의 2025년 발표](https://www.storagenewsletter.com/2025/04/17/jedec-and-industry-leaders-collaborate-to-release-jesd270-4-hbm4-standard/), 제품은 [Samsung의 2026년 2월 양산 발표](https://news.samsung.com/global/samsung-ships-industry-first-commercial-hbm4-with-ultimate-performance-for-ai-computing)입니다. [Micron](https://micron.gcs-web.com/node/50236)도 2026년 1분기에 11 Gbps가 넘는 36 GB 제품의 양산 출하를 시작했습니다.
- **HBM4E:** [SK hynix의 2026년 12월 양산 발표](https://www.prnewswire.com/news-releases/sk-hynix-completes-development-and-begins-mass-production-of-hbm4e-302975041.html)입니다. 32 Gb die 8층에 pin당 16 Gbps가 넘는다고 적었습니다. 선 수는 발표에 없습니다. Samsung이 [같은 16 Gbps로 4.0 TB/s](https://www.techpowerup.com/347431/samsung-unveils-hbm4e-solutions-at-nvidia-gtc-2026)라고 했으므로 거꾸로 계산하면 약 2,000개이고, HBM4와 같은 2,048개로 봤습니다. 아래에서 비교하는 카드에는 아직 쓰이지 않았습니다.

13년 동안 선 수는 한 번 늘었습니다. HBM부터 HBM3E까지 1,024개를 그대로 두고 pin rate만 9.6배로 올렸고, HBM4에서 처음으로 선을 두 배로 늘렸습니다. HBM4 규격의 8 Gbps는 HBM3E 제품보다 오히려 느립니다. 선이 두 배이므로 느리게 돌려도 stack당 대역폭은 1.7배입니다. 제품은 여기서 그치지 않고 pin rate까지 HBM3E 위로 올렸습니다.

## 카드의 대역폭을 세 숫자로 나누기

이제 카드를 봅니다. 카드의 대역폭은 stack의 대역폭에 stack 수를 곱한 값입니다.

$$
\text{카드 대역폭} = \text{stack 수} \times \text{stack당 선 수} \times \text{pin rate} \div 8
$$

사양표에는 보통 왼쪽 값과 용량만 나옵니다. stack 수를 찾으면 pin rate는 거꾸로 구할 수 있습니다. 다음 코드는 12종을 그렇게 나누고, 카드 두 장 사이에서 세 숫자가 각각 몇 배가 됐는지 계산합니다. 마지막 열의 ms는 메모리 전체를 한 번 읽는 데 걸리는 시간으로, 뒤에서 씁니다.

```js title="hbm-card-split.mjs"
// Split each card's published bandwidth into stacks x width x pin rate.
export const CARDS = [
  // name, HBM, stacks, data pins per stack, GB/s, usable GB
  ["R9 Fury X",   "HBM",    4, 1024,   512,   4],
  ["V100 16GB",   "HBM2",   4, 1024,   900,  16],
  ["A100 40GB",   "HBM2",   5, 1024,  1555,  40],
  ["A100 80GB",   "HBM2E",  5, 1024,  2039,  80],
  ["H100 SXM",    "HBM3",   5, 1024,  3350,  80],
  ["MI300X",      "HBM3",   8, 1024,  5300, 192],
  ["H200",        "HBM3E",  6, 1024,  4800, 141],
  ["MI325X",      "HBM3E",  8, 1024,  6000, 256],
  ["B200",        "HBM3E",  8, 1024,  8000, 180],
  ["MI355X",      "HBM3E",  8, 1024,  8000, 288],
  ["MI455X",      "HBM4",  12, 2048, 23300, 432],
  ["Rubin",       "HBM4",   8, 2048, 19200, 288],
].map(([name, hbm, stacks, width, gbs, gb]) => ({
  name, hbm, stacks, width, gbs, gb,
  pin: gbs * 8 / (stacks * width),            // Gbps per data pin
  sweepMs: gb / gbs * 1000,                   // read all of it once
}));

const card = name => CARDS.find(c => c.name === name);
export function growth(from, to) {
  const [a, b] = [card(from), card(to)];
  return { total: b.gbs / a.gbs, stacks: b.stacks / a.stacks,
           width: b.width / a.width, pin: b.pin / a.pin };
}

if (import.meta.main) {
  for (const c of CARDS)
    console.log(c.name.padEnd(10), c.hbm.padEnd(6), `${String(c.stacks).padStart(2)} x ${c.width}`,
      `${c.pin.toFixed(2).padStart(6)} Gbps`, `${c.sweepMs.toFixed(1).padStart(6)} ms`);
  console.log("\nfrom -> to                total = stacks x width x  pin");
  for (const [a, b] of [["V100 16GB", "A100 40GB"], ["A100 40GB", "A100 80GB"], ["A100 80GB", "H100 SXM"],
                        ["H100 SXM", "H200"], ["H200", "B200"], ["B200", "Rubin"],
                        ["MI355X", "MI455X"], ["V100 16GB", "Rubin"]]) {
    const g = growth(a, b);
    console.log(`${a} -> ${b}`.padEnd(25), [g.total, g.stacks, g.width, g.pin]
      .map(x => x.toFixed(2).padStart(5)).join("   "));
  }
}
```

```text
$ node hbm-card-split.mjs
R9 Fury X  HBM     4 x 1024   1.00 Gbps    7.8 ms
V100 16GB  HBM2    4 x 1024   1.76 Gbps   17.8 ms
A100 40GB  HBM2    5 x 1024   2.43 Gbps   25.7 ms
A100 80GB  HBM2E   5 x 1024   3.19 Gbps   39.2 ms
H100 SXM   HBM3    5 x 1024   5.23 Gbps   23.9 ms
MI300X     HBM3    8 x 1024   5.18 Gbps   36.2 ms
H200       HBM3E   6 x 1024   6.25 Gbps   29.4 ms
MI325X     HBM3E   8 x 1024   5.86 Gbps   42.7 ms
B200       HBM3E   8 x 1024   7.81 Gbps   22.5 ms
MI355X     HBM3E   8 x 1024   7.81 Gbps   36.0 ms
MI455X     HBM4   12 x 2048   7.58 Gbps   18.5 ms
Rubin      HBM4    8 x 2048   9.38 Gbps   15.0 ms

from -> to                total = stacks x width x  pin
V100 16GB -> A100 40GB     1.73    1.25    1.00    1.38
A100 40GB -> A100 80GB     1.31    1.00    1.00    1.31
A100 80GB -> H100 SXM      1.64    1.00    1.00    1.64
H100 SXM -> H200           1.43    1.20    1.00    1.19
H200 -> B200               1.67    1.33    1.00    1.25
B200 -> Rubin              2.40    1.00    2.00    1.20
MI355X -> MI455X           2.91    1.50    2.00    0.97
V100 16GB -> Rubin        21.33    2.00    2.00    5.33
```

Node.js v24.23.0에서 실행했습니다. [`import.meta.main`은 v24.2.0에서 생겼으므로](https://nodejs.org/docs/latest-v24.x/api/esm.html#importmetamain) 그보다 낮은 버전에서는 오류 없이 아무것도 찍히지 않습니다. 넣은 값의 출처는 [글 끝](#참고-자료)에 있습니다. 이렇게 거꾸로 구한 pin rate에는 두 가지 오차가 있습니다.

- **반올림.** 6 TB/s나 8 TB/s처럼 한 자리로 적힌 값에서 구하면 소수 첫째 자리도 달라집니다. MI325X는 5.86으로 나왔지만 제품 페이지의 값은 6이고, B200은 7.81로 나왔지만 AnandTech의 표에는 8 Gbps로 적혀 있습니다.
- **쓰지 않는 용량.** H200은 달린 144 GB 가운데 141 GB만 씁니다. 용량을 막은 만큼 선도 덜 쓴다면 실제 pin rate는 `6.25 × 144 ÷ 141 ≈ 6.4 Gbps`입니다. AnandTech는 약 6.5 Gbps로 봤습니다.

어느 값을 넣어도 아래의 결론은 바뀌지 않습니다.

### 새 세대를 달고 앞 세대의 속도로 돌기도 합니다

구한 pin rate를 그 세대의 대표 등급과 함께 그리면 다음과 같습니다.

![GPU 12종이 쓰는 pin rate를 점으로, 그 세대의 대표 등급을 막대로 그린 그림. H200과 MI325X는 HBM3E 등급 9.6 Gbps보다 훨씬 낮은 6.25와 5.86 Gbps로 HBM3 등급 6.4 근처에 있고, Rubin은 9.38 Gbps로 HBM3E 등급보다 낮음](/images/blog/hardware/hbm/diagrams/ch03-pin-rate-used.svg)

막대의 끝이 앞 표에 적은 그 세대의 등급이고, 점이 계산한 카드의 속도입니다. HBM4의 막대는 규격의 8 Gbps가 아니라 제품의 11.7 Gbps로 그렸습니다. 점선은 바로 앞 세대의 등급입니다. A100 40GB의 점이 막대를 조금 넘는 것은 2.4 등급보다 1%쯤 빠른 2.43 Gbps로 쓰기 때문입니다. HBM3부터는 점이 모두 막대 끝보다 뚜렷하게 왼쪽에 있습니다. 세 가지를 읽을 수 있습니다.

- **새 세대를 달았어도 pin은 앞 세대의 등급에 머물 수 있습니다.** H200과 MI325X는 HBM3E를 달고도 HBM3의 6.4 Gbps 근처로 돕니다. Rubin도 HBM4를 쓰지만 HBM3E의 9.6 Gbps보다 조금 느립니다.
- **같은 HBM3E인데도 카드마다 다릅니다.** 약 6 Gbps(MI325X)부터 약 8 Gbps(B200, MI355X)까지 33% 차이가 납니다.
- **HBM4끼리는 순서가 뒤집힙니다.** pin은 Rubin이 24% 빠른데 대역폭은 MI455X가 21% 큽니다. MI455X가 stack을 12개 달았기 때문입니다.

메모리가 9.6 Gbps를 낼 수 있어도 GPU 쪽 회로가 그 속도로 주고받지 못하면 소용이 없습니다. pin rate는 둘 중 느린 쪽에 맞춥니다. H200은 H100과 같은 GPU 설계에 메모리만 바꾼 제품이라, [AnandTech](https://web.archive.org/web/2023/https://www.anandtech.com/show/21136/nvidia-at-sc23-h200-accelerator-with-hbm3e-and-jupiter-supercomputer-for-2024)는 GPU의 메모리 컨트롤러가 HBM3E의 속도 범위를 따라가지 못한다고 봤습니다. NVIDIA가 밝힌 이유는 아닙니다.

그래도 HBM3E를 달 이유는 있습니다. 용량입니다. H200은 stack 하나가 16 GB에서 24 GB로 커졌습니다. MI325X도 MI300X와 pin rate는 15%밖에 차이가 나지 않지만(제품 페이지의 5.2와 6 Gbps) 용량은 192 GB에서 256 GB로 늘었습니다.

### 늘어난 대역폭은 어디에서 왔나

출력의 아래쪽 표가 이 질문의 답입니다. 세 숫자를 곱하면 `total`이 되고, 1.00은 바뀌지 않았다는 뜻입니다.

H100에서 H200으로 갈 때 stack이 늘어난 몫과 pin이 빨라진 몫은 거의 같습니다. H100의 GPU인 GH100에는 원래 stack 자리가 [여섯 개](https://developer.nvidia.com/blog/nvidia-hopper-architecture-in-depth/) 있었고, H100은 그 가운데 다섯 개만 썼습니다. H200은 여섯 개를 모두 씁니다.

HBM4로 넘어가는 두 줄에서는 선 수가 가장 큰 몫입니다. AMD는 pin rate를 조금 낮추고도 선 2배와 stack 1.5배로 2.91배를 만들었습니다. NVIDIA는 stack 수를 그대로 두고 선 2배와 pin rate 1.2배로 2.40배를 만들었습니다. **같은 HBM4라도 대역폭을 늘리는 길이 둘**이라는 뜻입니다.

처음부터 끝까지 보면, V100에서 Rubin까지 21배는 stack 2배, 선 2배, pin rate 5.3배를 곱한 값입니다. 9년 동안 가장 많이 자란 것은 pin rate입니다.

## 대역폭이 늘어도 메모리를 한 번 읽는 시간은 그만큼 줄지 않습니다

출력의 ms 열은 용량을 대역폭으로 나눈 값입니다. 메모리를 가득 채우고 전부 한 번 읽는 데 걸리는 최소 시간입니다. [Ch 1](/blog/embedded/hardware/hbm/chapter01-overview)에서는 GDDR 카드와 비교하려고 이 값을 썼습니다. 여기서는 세대가 바뀌며 어떻게 달라졌는지 봅니다.

| 카드 | 용량 | 대역폭 | 전체를 한 번 읽는 시간 |
|------|-----:|-----:|-----:|
| V100 16GB | 16 GB | 900 GB/s | 17.8 ms |
| A100 80GB | 80 GB | 2,039 GB/s | 39.2 ms |
| H100 SXM | 80 GB | 3,350 GB/s | 23.9 ms |
| H200 | 141 GB | 4,800 GB/s | 29.4 ms |
| B200 | 180 GB | 8,000 GB/s | 22.5 ms |
| MI355X | 288 GB | 8,000 GB/s | 36.0 ms |
| Rubin | 288 GB | 19,200 GB/s | 15.0 ms |

V100 16GB와 비교하면, 그 뒤에 나온 HBM2E, HBM3, HBM3E 카드는 대역폭이 두 배에서 아홉 배인데도 모두 더 오래 걸립니다. 용량이 더 많이 늘었기 때문입니다.

다만 V100에는 대역폭이 같은 [32 GB 제품](https://images.nvidia.com/content/technologies/volta/pdf/volta-v100-datasheet-update-us-1165301-r5.pdf)도 있고, 그 카드는 35.6 ms라 H100, H200, B200보다 깁니다. 대역폭이 같은 B200과 MI355X도 22.5 ms와 36.0 ms로 갈립니다. **이 시간은 세대가 아니라 용량과 대역폭의 비로 정해집니다.**

die를 더 큰 것으로 바꾸고 더 높이 쌓으면 용량은 커지지만, [Ch 2](/blog/embedded/hardware/hbm/chapter02-hbm-stack)에서 본 것처럼 선 수는 그대로라 대역폭은 따라오지 않습니다.

이 시간이 중요한 까닭은 메모리 전체를 되풀이해 읽는 작업이 많아서입니다. 언어 모델이 token(글자 조각)을 하나 만들 때 weight(학습된 계수)를 모두 한 번 읽는다고 하면, 카드를 weight로 가득 채웠을 때의 속도는 이 시간의 역수를 넘지 못합니다. 요청이 하나일 때 H100은 초당 `1000 ÷ 23.9 ≈ 42` token, H200은 34 token입니다. **더 큰 카드로 바꾸고 그만큼 더 큰 모델을 올리면, 대역폭이 늘었는데도 답은 더 느리게 나올 수 있습니다.** 같은 모델을 그대로 올린다면 H200이 1.43배 빠릅니다.

HBM4 카드에서 이 시간이 15.0 ms와 18.5 ms로 줄어든 것은 stack당 용량이 HBM3E와 같은 36 GB인데 선이 두 배가 됐기 때문입니다. [Micron이 고객에게 표본을 보낸 16-Hi 48 GB](https://micron.gcs-web.com/node/50236) 같은 stack이 쓰이기 시작하면 다시 늘어납니다. pin rate가 같다면 `15.0 × 48 ÷ 36 = 20 ms`입니다.

## 대역폭 숫자에 나타나지 않는 변화

세대가 바뀔 때 규격은 속도 말고도 바뀝니다. 아래 항목은 사양표의 GB/s에는 보이지 않지만, 실제로 받는 대역폭이나 고장 처리에 영향을 줍니다.

| 세대 | 바뀐 것 | 쓰는 쪽에 생기는 일 |
|------|---------|--------------------|
| HBM2 | 128-bit channel을 64-bit pseudo channel 둘로 나눔 | 작은 데이터를 읽을 때 버리는 전송이 줄어듦 |
| HBM2 | DRAM이 뜨거워지면 컨트롤러에 알림 | 온도에 따라 refresh를 늘리거나 속도를 낮춤([Ch 6](/blog/embedded/hardware/hbm/chapter06-thermal-power)) |
| HBM3 | channel 8개 → 16개(pseudo channel 32개) | 서로 다른 주소를 더 많이 동시에 읽음 |
| HBM3 | DRAM die 안에서 오류를 고치는 on-die ECC(Error-Correcting Code), 오류 보고 | bit 오류 일부가 밖으로 나오기 전에 고쳐짐 |
| HBM3 | 쓰지 않을 byte를 가리는 DM(Data Mask) 신호를 없앰 | 32 B보다 작은 쓰기는 읽고, 고치고, 다시 써야 해서 느려짐 |
| HBM3 | 동작 전압 1.1 V, 신호 진폭 0.4 V | bit당 전력이 줄어듦 |
| HBM4 | channel 16개 → 32개 | 선이 두 배가 된 만큼 channel도 두 배. channel 하나의 폭은 64-bit 그대로 |
| HBM4 | DRFM(Directed Refresh Management) | DRAM 셀의 한 줄(row)을 반복해서 열면 이웃한 줄의 값이 바뀌는 row hammer 현상을 막기 쉬워짐 |

이 가운데 작은 쓰기가 많은 코드에 바로 영향을 주는 것은 DM이 없어진 것입니다. HBM3의 pseudo channel은 폭이 4 B이고 한 번에 여덟 번 이어 보내므로, 한 번에 옮기는 양이 `4 × 8 = 32 B`입니다.

HBM2E까지는 4 B만 고쳐 쓸 때 나머지를 DM으로 가리고 보낼 수 있었습니다. HBM3에서는 컨트롤러가 32 B를 읽어 4 B를 바꾸고 다시 씁니다. ECC를 켠 HBM2 컨트롤러도 같은 일을 하는 경우가 있습니다([Ch 7](/blog/embedded/hardware/hbm/chapter07-memory-controller)). 흩어진 작은 쓰기가 많은 코드라면, 공칭 대역폭이 오른 만큼 빨라지지 않을 수 있습니다. 쓰기를 캐시에서 모아 32 B를 채워 보내면 이 비용은 사라집니다.

clock의 뜻도 HBM3에서 갈라졌습니다. HBM2E까지는 명령을 맞추는 clock과 데이터를 맞추는 strobe가 같은 속도였습니다. [Synopsys의 설명](https://www.synopsys.com/articles/hbm3-ip-dwtb.html)에 따르면 HBM3에서 6.4 Gbps를 낼 때 데이터 strobe는 3.2 GHz, 명령 clock은 최대 1.6 GHz입니다. strobe 한 번에 데이터를 두 번 보내므로 `3.2 × 2 = 6.4 Gbps`입니다. 6.4에 이미 두 배가 들어 있으니 DDR(Double Data Rate)이라고 다시 두 배로 세면 안 됩니다.

pseudo channel과 온도 알림, on-die ECC, 전압, DRFM은 앞에서 링크한 JEDEC 발표에, DM과 32 B 쓰기는 Synopsys의 설명에 나옵니다. channel과 pseudo channel의 구조는 [Ch 2](/blog/embedded/hardware/hbm/chapter02-hbm-stack)에, 컨트롤러가 이것을 쓰는 방법은 [Ch 7](/blog/embedded/hardware/hbm/chapter07-memory-controller)에 있습니다.

## 새 카드의 사양표를 읽는 순서

1. **카드 한 장의 값인지 확인합니다.** 시스템 사양은 여러 장을 더해 적습니다. [DGX B200](https://www.nvidia.com/en-us/data-center/dgx-b200/)의 64 TB/s와 1,440 GB는 GPU 8장의 합이라, 한 장은 8 TB/s와 180 GB입니다.
2. **stack 수를 찾습니다.** 백서의 블록도나 메모리 폭에 나옵니다. 폭이 8,192-bit이고 HBM3E라면 `8,192 ÷ 1,024 = 8`개입니다. 일부를 막아 둔 카드에서는 나누어떨어지지 않을 수 있으므로 올림합니다.
3. **pin rate를 거꾸로 구합니다.** `GB/s × 8 ÷ 전체 선 수`입니다. 앞 카드와 비교해 stack, 선, pin 가운데 무엇이 늘었는지 봅니다.
4. **용량을 대역폭으로 나눕니다.** 지금 쓰는 카드보다 이 시간이 길어졌다면, 메모리를 채워 쓰는 작업은 대역폭이 늘어도 한 번 도는 시간이 길어집니다.
5. **값이 확정된 것인지 봅니다.** 출시 전 값은 바뀝니다. Rubin은 [NVIDIA의 구조 설명 글](https://developer.nvidia.com/blog/inside-the-nvidia-rubin-platform-six-new-chips-one-ai-supercomputer/)에 최대 22 TB/s로 나왔는데, 2026년 12월에 확인한 [제품 페이지](https://www.nvidia.com/en-us/data-center/vera-rubin-nvl72/)에는 19.2 TB/s로 적혀 있습니다. 앞의 계산은 제품 페이지의 값입니다. pin rate로는 약 10.7 Gbps에서 9.4 Gbps로 내려갔습니다.

   NVIDIA는 [Wccftech에](https://wccftech.com/nvidia-official-statement-on-vera-rubin-spec-change/) 앞의 값은 개발 중의 목표였고, 새 값은 양산 시스템이 유지하는 값이라고 밝혔습니다. 같은 회사의 [HGX 페이지](https://www.nvidia.com/en-us/data-center/hgx/)에는 아직 22 TB/s가 남아 있습니다. 페이지 하나만 보고 정하면 안 됩니다.

용량도 그대로 믿지 않습니다. 24 GB stack 6개면 144 GB인데 H200은 141 GB로, 24 GB stack 8개면 192 GB인데 DGX B200의 GPU는 180 GB로 적혀 있습니다. 달린 용량의 일부를 쓰지 않는 것입니다. 용량으로 stack 수를 짐작할 때 `141 ÷ 24 = 5.9`라면 올림한 6개를 후보로만 두고, 블록도나 메모리 폭이 나온 자료로 확인합니다.

작은 쓰기가 많은 작업이라면 HBM3부터 DM이 없다는 점도 봅니다. 쓰기를 모으도록 코드를 바꾼 뒤 재 봅니다. 용량과 대역폭 가운데 무엇이 먼저 모자라는지 정하는 방법은 [Ch 1](/blog/embedded/hardware/hbm/chapter01-overview)에 있습니다.

## 자주 하는 실수

- **"HBM3E 카드니까 HBM3 카드보다 빠르다."** MI300X(HBM3)는 5.3 TB/s이고 H200(HBM3E)은 4.8 TB/s입니다. stack이 8개와 6개로 다릅니다.
- **"HBM3E를 HBM3 자리에 꽂으면 된다."** HBM은 꽂는 부품이 아닙니다. GPU와 한 패키지에 납땜하므로 세대는 패키지를 설계할 때 정해집니다. 같은 GH100 GPU로 만든 H100도 SXM 제품은 HBM3, 2022년에 나온 PCIe 80 GB 제품은 [HBM2E](https://developer.nvidia.com/blog/nvidia-hopper-architecture-in-depth/)를 달아 따로 만들었습니다. 뒤에 나온 PCIe 카드 H100 NVL은 HBM3입니다.
- **"HBM3E는 모두 9.6 Gbps다."** SK hynix는 9.6 Gbps, [Micron](https://micron.gcs-web.com/node/50236)은 자사 HBM3E의 비교 기준으로 9.2 Gbps를 적습니다. 카드에 달리면 더 느리게 씁니다.
- **"HBM4는 clock을 올린 HBM3E다."** 선 수가 두 배입니다. JEDEC은 컨트롤러 하나로 HBM3와 HBM4를 함께 지원할 수 있게 했다고 하지만, 배선까지 그대로 쓸 수 있다는 뜻은 아닙니다. interposer에 깔 선이 1,024개에서 2,048개로 늘어납니다.

## 정리

- HBM부터 HBM3E까지는 선 1,024개를 그대로 두고 pin rate를 1.0에서 9.6 Gbps로 올렸습니다. HBM4는 선을 2,048개로 늘렸습니다.
- 카드의 대역폭은 stack 수 × 선 수 × pin rate입니다. 셋으로 나누면 세대 이름으로는 보이지 않는 것이 보입니다.
- H200은 HBM3E를 달고 HBM3 등급과 비슷한 6.25~6.5 Gbps로 돕니다. H100보다 늘어난 43%는 여섯 번째 stack과 pin rate가 거의 반씩 만들었습니다.
- 메모리를 한 번 읽는 시간은 용량 ÷ 대역폭입니다. HBM2E부터 HBM3E까지의 카드는 V100 16GB보다 길고, HBM4의 Rubin은 짧습니다.
- HBM3부터는 32 B보다 작은 쓰기가 비쌉니다. 이런 변화는 GB/s에 나타나지 않습니다.

## 다음 편

[Ch 4: GDDR6·GDDR6X·GDDR7](/blog/embedded/hardware/hbm/chapter04-gddr)에서는 반대편으로 갑니다. HBM이 선을 2,048개로 늘리는 동안 GDDR은 chip당 폭을 32-bit로 두고 신호 방식을 바꿔 pin rate를 올렸습니다. 그 대가로 전압 여유가 얼마나 줄어드는지 계산합니다.

## 참고 자료

계산에 넣은 카드의 값은 다음 자료에서 가져왔습니다. 표의 pin rate는 따로 적은 것을 빼면 모두 계산한 값입니다.

- **R9 Fury X:** [AMD의 Hot Chips 2015 자료](https://old.hotchips.org/wp-content/uploads/hc_archives/hc27/HC27.25-Tuesday-Epub/HC27.25.50-GPU-Epub/HC27.25.520-Fury-Macri-AMD-GPU2.pdf). 4 GB, 4,096-bit, 512 GB/s
- **V100:** [NVIDIA Volta 백서](https://images.nvidia.com/content/volta-architecture/pdf/volta-architecture-whitepaper.pdf). stack 4개, 900 GB/s
- **A100:** 40 GB는 [Ampere 백서](https://images.nvidia.com/aem-dam/en-zz/Solutions/data-center/nvidia-ampere-architecture-whitepaper.pdf)로, 1,215 MHz DDR이라고 적혀 있어 계산한 2.43 Gbps와 맞습니다. 80 GB(SXM)는 [제품 페이지](https://www.nvidia.com/en-us/data-center/a100/)의 값이고, stack 5개는 [AnandTech](https://web.archive.org/web/2023/https://www.anandtech.com/show/16250/nvidia-announces-a100-80gb-ampere-gets-hbm2e-memory-upgrade)가 적은 값입니다.
- **H100 SXM:** [Hopper 구조 설명](https://developer.nvidia.com/blog/nvidia-hopper-architecture-in-depth/)(stack 5개), [제품 페이지](https://www.nvidia.com/en-us/data-center/h100/)(3.35 TB/s)
- **H200:** [제품 페이지](https://www.nvidia.com/en-us/data-center/h200/)(141 GB, 4.8 TB/s). stack 6개는 앞에서 링크한 AnandTech 기사
- **B200:** DGX B200 제품 페이지(8로 나눔). stack 8개는 [AnandTech의 Blackwell 기사](https://web.archive.org/web/2024/https://www.anandtech.com/show/21310/nvidia-blackwell-architecture-and-b200b100-accelerators-announced-going-bigger-with-smaller-data)로, 출시 때 용량은 최대 192 GB로 발표됐습니다. NVIDIA의 [HGX B200 자료](https://images.nvidia.com/aem-dam/Solutions/documents/HGX-B200-PCF-Summary.pdf)에는 8장 합계가 최대 62 TB/s, 한 장에 약 7.75 TB/s로 적혀 있습니다.
- **Rubin:** 앞에서 링크한 제품 페이지. stack 8개(8 × 36 GB)와 낮아진 19.2 TB/s는 [ServeTheHome 기사](https://www.servethehome.com/nvidia-updates-rubin-gpu-specs-as-first-production-hardware-arrives/)
- **MI300X, MI325X:** [MI300X](https://www.amd.com/en/products/accelerators/instinct/mi300/mi300x.html)와 [MI325X](https://www.amd.com/en/products/accelerators/instinct/mi300/mi325x.html) 제품 페이지. 둘 다 8,192-bit이고, 페이지에는 memory clock이 5.2 GHz와 6 GHz로 적혀 있습니다. `8,192 × 5.2 ÷ 8 = 5,325 GB/s`로 대역폭과 맞으므로 이 값은 이미 pin rate이고, 두 배로 세면 안 됩니다. 위에서 구한 5.18과 5.86 Gbps가 이보다 조금 낮은 것은 대역폭을 5.3과 6 TB/s로 반올림했기 때문입니다.
- **MI355X, MI455X:** [MI355X 제품 페이지](https://www.amd.com/en/products/accelerators/instinct/mi350/mi355x.html), [AMD CDNA 5 백서](https://www.amd.com/content/dam/amd/en/documents/products/technologies/cdna/amd-cdna5-whitepaper.pdf). 백서에 stack이 8개에서 12개로, stack당 1,024-bit에서 2,048-bit로 늘었다고 적혀 있습니다.

## 관련 항목

- [Ch 1: HBM과 GDDR의 분기점](/blog/embedded/hardware/hbm/chapter01-overview) — 선 수와 pin rate 가운데 무엇을 늘릴지 갈린 이유
- [Ch 2: HBM 스택 구조와 TSV](/blog/embedded/hardware/hbm/chapter02-hbm-stack) — 층을 쌓아도 대역폭이 그대로인 이유와 16-Hi의 비용
- [Ch 5: 메모리 대역폭 병목 분석](/blog/embedded/hardware/hbm/chapter05-bandwidth-bottleneck) — 공칭 대역폭 가운데 실제로 받는 몫
- [Ch 8: NPU·GPU에서의 활용](/blog/embedded/hardware/hbm/chapter08-npu-gpu-usage) — 용량을 weight와 KV cache로 나눠 쓰는 계산
