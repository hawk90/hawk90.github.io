---
title: "NPU·GPU에서의 HBM 활용 — Weight·Activation·KV Cache 배치 분석"
slug: "embedded/hardware/hbm/chapter08-npu-gpu-usage"
date: 2026-05-16T09:08:00
description: "Llama 2 70B를 가속기 몇 장에 올려 몇 명을 동시에 받을 수 있는지 계산합니다. HBM의 용량과 대역폭 가운데 무엇이 먼저 모자라는지 가르고, 공개된 H100 측정값으로 계산의 한계를 확인합니다."
series: "HBM·GDDR 심화"
seriesOrder: 8
tags: [hbm, npu, gpu, llm-serving]
draft: false
topics: ["embedded", "embedded/hardware"]
---

## 한 줄 요약

> **모델이 HBM에 들어간다고 서비스할 수 있는 것은 아닙니다.** 언어 모델은 weight를 넣고 남은 HBM에 사용자마다 KV cache를 쌓습니다. Llama 2 70B는 H100 두 장에 들어가지만 긴 대화는 열 명밖에 못 받습니다. 네 장이면 125명이 들어갑니다. 그런데 이번에는 한 사람에게 글자를 보내는 속도가 먼저 모자랄 수 있습니다.

## 어떤 문제를 푸는가

Llama 2 70B로 챗봇을 만들려고 합니다. weight(학습으로 정해진 계수)는 700억 개이고 하나를 2 byte(FP16)로 저장하면 140 GB입니다. H100 한 장의 HBM은 "80 GB"이므로 두 장이면 모델이 들어갑니다. 두 장을 사면 될까요?

이 글은 두 가지를 계산합니다.

- **용량**: 몇 명의 대화를 HBM에 담을 수 있나
- **대역폭**: 그만큼 담았을 때 한 사람에게 token을 얼마나 빨리 보낼 수 있나

token은 모델이 읽고 쓰는 글자 조각입니다. 둘 중 작은 쪽이 받을 수 있는 사용자 수이고, 어느 쪽인지에 따라 살 것과 고칠 것이 달라집니다.

계산은 Node.js v24.23.0에서 했습니다. 가속기는 직접 돌리지 않았으므로 속도는 다른 곳이 공개한 H100 측정값과 비교합니다. 계산의 GB는 10⁹ byte입니다.

제품 이름의 GB는 그보다 큽니다. "80 GB"인 H100을 `nvidia-smi`로 보면 [81,559 MiB](https://docs.nvidia.com/dgx/dgx-el9-user-guide/installing_dgx_software.html)이고, 1 MiB는 2²⁰ byte이므로 85.5 GB입니다. 용량을 1024로 세고 대역폭을 1000으로 세기 때문입니다. 그대로 80을 넣으면 두 장의 답이 열 명에서 두 명으로 줄어듭니다.

## HBM에는 세 가지가 들어갑니다

언어 모델은 두 단계로 일합니다. 질문 전체를 한꺼번에 읽는 단계가 prefill이고, 답을 token 하나씩 만드는 단계가 decode입니다. 이때 HBM에 놓이는 것은 세 가지입니다.

| 데이터 | 크기를 정하는 것 | 언제 읽나 |
|---|---|---|
| weight | 모델 | decode에서 token을 만들 때마다 전부 |
| KV cache | 동시 사용자 수 × 대화 길이 | decode에서 token을 만들 때마다 그 사용자의 것 전부 |
| activation | 한꺼번에 처리하는 token 수 | 층을 지날 때 잠깐 |

**KV cache**가 이 글의 주인공입니다. 모델은 다음 token을 정할 때 앞의 모든 token을 참고합니다. 앞의 token마다 key와 value라는 벡터가 필요한데, 매번 다시 계산하지 않으려고 저장해 둡니다. token 하나의 크기는 모델 구조로 정해집니다. [Llama 2 70B](https://facebookresearch.github.io/fairseq2/stable/_modules/fairseq2/models/llama/config.html)는 층이 80개, 층마다 key와 value가 8벌, 한 벌은 숫자 128개, 숫자 하나는 2 byte입니다.

$$
2 \times 80 \times 8 \times 128 \times 2 = 327{,}680\ \text{byte}
$$

맨 앞의 2는 key와 value입니다. 이 모델이 학습한 최대 길이인 4,096 token까지 대화가 차면 한 사람이 **1.34 GB**를 씁니다. 128명이면 172 GB로 weight보다 큽니다.

이것도 줄인 값입니다. 모델은 앞의 token을 참고하는 일을 head 64개로 나눠 하는데, key와 value는 8벌만 만들어 head 8개가 한 벌을 함께 씁니다. GQA(Grouped-Query Attention)라는 방법입니다. 64벌을 모두 만들었다면 한 사람이 10.7 GB를 썼을 것입니다.

**activation**은 층과 층 사이를 지나가는 중간 결과입니다. decode에서는 사용자마다 token 하나 분량뿐이어서 128명이어도 층의 출력 하나가 `8,192 × 128 × 2 B ≈ 2 MB`입니다. prefill에서는 질문의 길이만큼 커져서, 2,048 token짜리 질문 128개를 한꺼번에 읽으면 4.3 GB입니다. 계산 도중에 쓰는 임시 공간은 이보다 더 필요합니다. 그래서 실행 프로그램은 HBM을 끝까지 쓰지 않고 여유를 둡니다. 대표적인 서빙 프로그램인 vLLM(v0.13.0)은 [기본으로 90%까지만](https://github.com/vllm-project/vllm/blob/v0.13.0/vllm/config/cache.py#L49-L56) 씁니다. 이 글도 90%로 계산합니다.

## 용량: 두 장과 네 장은 두 배 차이가 아닙니다

담을 수 있는 사용자 수는 뺄셈과 나눗셈 한 번으로 나옵니다.

$$
\text{사용자 수} = \frac{\text{HBM} \times 0.9 - \text{weight}}{\text{한 사람의 KV cache}}
$$

![네 구성의 HBM을 weight, KV cache 자리, 여유로 나눈 막대. H100 2장은 KV 자리가 14 GB라 10명, H100 4장은 168 GB라 125명, H200 2장은 133 GB라 98명, MI325X 1장은 107 GB라 80명](/images/blog/hardware/hbm/diagrams/ch08-kv-room.svg)

H100 두 장은 `171 × 0.9 − 140 = 14 GB`가 남아 열 명입니다. 네 장은 `342 × 0.9 − 140 = 168 GB`가 남아 125명입니다. **카드를 두 배로 늘렸는데 사용자는 열두 배가 됐습니다.** weight를 한 번만 넣으면 되기 때문입니다. 새로 산 두 장은 거의 전부 KV cache에 쓰입니다.

그래서 "모델이 들어가는 최소 장수"는 사용자 한 명당 가장 비싼 구성이기 쉽습니다. 간신히 들어가는 구성에서는 여유를 조금만 다르게 잡아도 답이 크게 흔들립니다. H100 두 장에서 HBM을 100% 쓴다고 하면 23명이고, 80%만 쓴다면 weight도 들어가지 않습니다. 네 장이라면 같은 변화에 150명과 99명입니다.

대화가 늘 4,096 token을 채우지는 않습니다. 평균이 1,024 token이면 네 배가 들어갑니다. 다만 사용자마다 최대 길이만큼 자리를 미리 떼어 두면 짧은 대화도 1.34 GB를 차지합니다. [PagedAttention 논문](https://arxiv.org/abs/2309.06180)은 KV cache를 작은 블록으로 나눠 쓴 만큼만 주는 방법으로 이 낭비를 거의 없앴고, vLLM이 이 방법을 씁니다.

## 대역폭: 꽉 채우면 느려집니다

용량만 보면 카드를 늘릴수록 사용자가 끝없이 늘어납니다. 이제 속도를 봅니다. decode는 token을 하나 만들 때마다 weight 전부와 처리 중인 사용자의 KV cache를 모두 읽습니다. 여러 사용자를 묶어(batch) 한 번에 처리하면 weight는 함께 쓰고, KV cache는 저마다 읽습니다.

$$
\text{token 하나의 시간} \ge \frac{\text{weight} + \text{사용자 수} \times \text{한 사람의 KV cache}}{\text{대역폭} \times \text{카드 수}}
$$

H100 두 장에서 한 명만 받으면 `140 ÷ 6,700 GB/s ≈ 21 ms`입니다. 이것은 공칭 대역폭을 다 쓴 하한입니다. 실제로는 얼마나 걸릴까요? Databricks가 [같은 모델, 같은 FP16을 H100에서 잰 값](https://www.databricks.com/blog/llm-inference-performance-engineering-best-practices)이 있습니다. 질문은 512 token입니다.

| H100 | 계산한 하한, 1명 | 잰 값, 1명 | 잰 값, 16명 | 대역폭 이용률, 1명 / 16명 |
|---:|---:|---:|---:|---:|
| 2장 | 20.9 ms | 35 ms | 40 ms | 60% / 52% |
| 4장 | 10.4 ms | 26 ms | 27 ms | 40% / 38% |
| 8장 | 5.2 ms | 21 ms | 22 ms | 25% / 24% |

대역폭 이용률은 [Ch 5](/blog/embedded/hardware/hbm/chapter05-bandwidth-bottleneck)에서 본 MBU(Memory Bandwidth Utilization)로, 읽어야 할 byte를 걸린 시간과 공칭 대역폭으로 나눈 값입니다. 잰 값과 이용률은 원문의 그래프에 적힌 숫자입니다. 이 표에서 두 가지를 읽을 수 있습니다.

**사용자를 묶는 것은 거의 공짜입니다.** 두 장에서 한 명을 16명으로 늘려도 한 사람이 기다리는 시간은 35 ms에서 40 ms로 늘 뿐입니다. 전체로는 초당 29 token에서 400 token이 됩니다. 어차피 읽을 weight를 16명이 나눠 쓰기 때문입니다.

**카드를 늘려도 그만큼 빨라지지 않습니다.** 두 장에서 여덟 장으로 대역폭을 네 배로 늘렸는데 35 ms가 21 ms가 됐습니다. 모델을 나눠 가진 카드는 층마다 중간 결과를 맞춰 봐야 하고, 카드 한 장이 읽을 양은 줄어드는데 이 시간은 그대로 남습니다. 그래서 공칭 대역폭을 카드 수만큼 곱한 계산은 믿을 수 없고, 잰 이용률을 곱해야 합니다.

## 둘 중 무엇이 먼저 모자라나

두 식을 한 프로그램에 넣습니다. Node.js 24.2 이상에서 실행합니다. 더 낮은 버전에는 `import.meta.main`이 없어 오류 없이 아무것도 출력하지 않습니다. `fit`은 HBM에 담기는 사용자 수이고, `fast`는 한 사람에게 50 ms마다 token을 보낼 수 있는 사용자 수입니다. 50 ms는 초당 20 token으로, 이 글이 정한 목표입니다. 대역폭 이용률인 `mbu`에는 위 표의 16명 값을 넣었습니다.

```js title="hbm-serving.mjs"
// GB = 1e9 bytes, GB/s = 1e9 bytes per second.
export const llama70b = {
  weight: 70e9 * 2 / 1e9,                 // FP16
  kvPerToken: 2 * 80 * 8 * 128 * 2 / 1e9, // K and V, layers, KV heads, head size, FP16
};
export const H100 = { gb: 81559 * 2 ** 20 / 1e9, gbs: 3350 }; // 81,559 MiB

export function plan(model, card, { cards, context = 4096, usable = 0.9, mbu, target = 0.05 }) {
  const perUser = model.kvPerToken * context;
  const room = card.gb * cards * usable - model.weight;
  const readable = card.gbs * cards * mbu * target;      // GB that fit in one token time
  const users = (gb) => Math.max(0, Math.floor(gb / perUser));
  return { room, fit: users(room), fast: users(readable - model.weight) };
}

if (import.meta.main) {
  for (const context of [4096, 1024]) {
    console.log(`context ${context}`);
    for (const [cards, mbu] of [[2, 0.52], [4, 0.38], [8, 0.24]]) {
      const { room, fit, fast } = plan(llama70b, H100, { cards, mbu, context });
      console.log(`  ${cards} x H100 | room ${room.toFixed(0).padStart(3)} GB`,
        `| fit ${String(fit).padStart(4)} | fast ${String(fast).padStart(4)}`,
        `| ${fit < fast ? 'capacity' : 'bandwidth'}`);
    }
  }
}
```

```text
$ node hbm-serving.mjs
context 4096
  2 x H100 | room  14 GB | fit   10 | fast   25 | capacity
  4 x H100 | room 168 GB | fit  125 | fast   85 | bandwidth
  8 x H100 | room 476 GB | fit  354 | fast  135 | bandwidth
context 1024
  2 x H100 | room  14 GB | fit   41 | fast  101 | capacity
  4 x H100 | room 168 GB | fit  500 | fast  341 | bandwidth
  8 x H100 | room 476 GB | fit 1417 | fast  541 | bandwidth
```

처음 질문에 답할 수 있습니다. H100 두 장은 모델이 들어가도 긴 대화를 받는 서비스에는 맞지 않습니다. 네 장부터는 사정이 바뀌어 HBM을 다 채우기 전에 속도가 먼저 모자랍니다. 여덟 장이면 담을 자리는 354명인데 속도를 지키는 것은 135명까지입니다.

그렇다면 여덟 장을 한 묶음으로 쓸지, 네 장씩 두 묶음으로 나눌지도 정해야 합니다. 이 가정에서는 두 묶음이 `85 × 2 = 170명`으로 앞섭니다. 하지만 이 순서는 쉽게 뒤집힙니다.

| 여덟 장의 조건 | 한 묶음 | 네 장씩 두 묶음 |
|---|---:|---:|
| 그대로 (이용률 24%, 50 ms) | 135명 | 170명 |
| 여덟 장의 이용률이 28% | 175명 | 170명 |
| 목표 100 ms | 354명 | 250명 |

느려도 되는 서비스라면 weight를 한 번만 넣는 한 묶음이 유리합니다. 50 ms에서는 이용률 4%포인트 차이로 답이 바뀌므로 계산으로 정하지 않고 두 구성을 모두 잽니다.

### 이 답은 어디까지 맞나

두 장이 용량에서 막힌다는 결론은 목표 시간을 늘리거나 이용률이 좋아져도 그대로입니다. 둘 다 담을 자리를 늘리지 않기 때문입니다. 대신 모델이나 대화가 작아지면 바뀝니다. 대화를 2,048 token으로 제한하면 20명, weight를 1 byte(INT8)로 줄이면 62명이 들어갑니다. 네 장의 결론은 속도 쪽 가정에도 흔들립니다.

| 네 장에서 바꾼 가정 | `fit` | `fast` | 먼저 모자라는 것 |
|---|---:|---:|---|
| 그대로 (이용률 38%, 50 ms) | 125 | 85 | 대역폭 |
| 이용률 30% | 125 | 45 | 대역폭 |
| 이용률 50% | 125 | 145 | 용량 |
| 목표 100 ms | 125 | 275 | 용량 |

이용률은 16명, 질문 512 token에서 잰 값인데 여기서는 100명 안팎의 긴 대화에 썼습니다. 그 조건에서 잰 값은 찾지 못했고, 오차는 어느 쪽으로도 날 수 있습니다. Databricks는 batch가 커지면 이용률이 떨어진다고 적습니다. 두 장에서 1명을 16명으로 늘렸을 때 5 ms가 늘었는데, 더 읽은 KV cache로 설명되는 것은 0.4 ms뿐입니다. 나머지가 사용자 수를 따라 계속 늘면 `fast`는 더 작아집니다. 반대로 카드끼리 맞추는 시간처럼 거의 고정된 비용이라면 사용자가 많을수록 이용률이 올라 더 커집니다.

측정에 쓴 소프트웨어도 2023년의 것입니다. prefill이 GPU를 쓰는 시간도 넣지 않았습니다. 새 질문이 자주 들어오면 그만큼 decode가 밀립니다. 그러니 `fast`는 구매를 결정할 숫자가 아니라 **무엇을 먼저 재야 할지** 알려 주는 숫자입니다. 두 값이 비슷하면 실제 대화 길이로 이용률부터 잽니다.

## 다른 가속기에도 같은 계산을 합니다

이 계산에 들어간 하드웨어의 값은 용량과 대역폭뿐이어서 GPU든 NPU든 같은 식을 씁니다. 장수는 weight를 넣고도 KV cache 자리가 남는 가장 적은 수로 잡았습니다.

| 가속기 | HBM 한 장 | 장수 | 담는 사용자, 4,096 token | HBM을 한 번 다 읽는 시간 |
|---|---|---:|---:|---:|
| [NVIDIA H100 SXM](https://www.nvidia.com/en-us/data-center/h100/) | 80 GB, 3.35 TB/s | 2 | 10명 | 23 ms |
| [NVIDIA H200](https://www.nvidia.com/en-us/data-center/h200/) | 141 GB, 4.8 TB/s | 2 | 98명 | 28 ms |
| [NVIDIA B200](https://www.nvidia.com/en-eu/data-center/dgx-b200/) | 180 GB, 8 TB/s | 1 | 25명 | 22 ms |
| [AMD MI300X](https://ir.amd.com/news-events/press-releases/detail/1173/amd-delivers-leadership-portfolio-of-data-center-ai) | 192 GB, 5.3 TB/s | 1 | 33명 | 35 ms |
| [AMD MI325X](https://rocm.blogs.amd.com/artificial-intelligence/mi325x-accelerates-mlperf-inference/README.html) | 256 GB, 6 TB/s | 1 | 80명 | 41 ms |
| [Rebellions Rebel100](https://rebellions.ai/rebellions-product/rebel100/) (NPU) | 144 GB, 4.8 TB/s | 2 | 103명 | 29 ms |
| [Google TPU v5p](https://cloud.google.com/tpu/docs/v5p) | 95 GB, 2.77 TB/s | 2 | 32명 | 33 ms |

모두 계산값이고, B200은 DGX B200의 합계를 8로 나눴습니다. 용량 칸은 1024로 센 GB이고, 계산할 때 10⁹ byte로 바꿨습니다. AMD는 [사양표](https://rocm.docs.amd.com/en/latest/reference/gpu-arch-specs.html)에, Google은 문서에 GiB라고 적습니다. H200, B200, Rebel100의 자료는 단위를 밝히지 않아 H100처럼 읽었습니다. 10⁹ byte로 읽으면 차례로 84명, 16명, 88명입니다. TPU의 95 GB는 물리 용량 96 GB에서 시스템이 쓰는 몫을 이미 뺀 값이라, 다시 90%를 곱한 이 표는 조금 박합니다. H200은 10⁹ byte로 151 GB여서 한 장에 들어갈 것 같지만, 90%만 쓰면 136 GB라 들어가지 않습니다.

마지막 열이 카드를 비교하는 데 쓸모가 있습니다. 쓸 수 있는 용량(전체의 90%)을 대역폭으로 나눈 값이며, HBM을 꽉 채웠을 때 token 하나를 만드는 가장 짧은 시간입니다. 장수를 늘려도 용량과 대역폭이 같이 늘어 그대로입니다. 실제 시간은 이 값을 이용률로 나눠 어림합니다. 이용률이 40%라면 H100은 57 ms, MI325X는 103 ms입니다. 목표가 50 ms라면 둘 다 HBM을 다 채우지 못하고, 채우지 못하는 몫은 MI325X가 더 큽니다. 용량이 큰 카드가 늘 더 많은 사용자를 받는 것은 아닙니다. 이용률은 카드와 소프트웨어마다 다르므로 40%를 다른 카드의 성능으로 읽으면 안 됩니다.

## 무엇을 HBM에 두어야 하나

HBM이 모자라면 일부를 다른 곳으로 내리고 싶어집니다. 내려도 되는지는 **token을 만들 때마다 읽는가**로 정합니다. weight의 10%인 14 GB를 내렸다고 해 봅시다.

![14 GB를 읽는 시간을 데이터가 있는 곳에 따라 비교. 자기 HBM 4 ms, NVLink로 연결된 옆 GPU의 HBM 31 ms, PCIe 5.0 x16을 거치는 호스트 DRAM이나 CXL 메모리 219 ms, PCIe 4.0 x4의 NVMe SSD 1,750 ms](/images/blog/hardware/hbm/diagrams/ch08-tiering.svg)

아래로 갈수록 자리는 넓고 느립니다. 대역폭은 링크의 원시값을 한 방향으로 센 것이고, 시간은 그 값으로 계산했습니다. NVLink는 NVIDIA GPU끼리 직접 잇는 링크입니다. 그림의 450 GB/s는 [H100의 양방향 합계 900 GB/s](https://developer.nvidia.com/blog/nvidia-hopper-architecture-in-depth/)의 절반입니다.

호스트 메모리에 둔 weight 10%를 token마다 가져오면 그것만 219 ms입니다. 목표인 50 ms의 네 배가 넘습니다. 크기는 10%인데 시간은 전체를 HBM에서 읽는 것보다 깁니다. 데이터마다 답은 이렇습니다.

| 데이터 | 둘 곳 | 이유 |
|---|---|---|
| weight | HBM | token마다 전부 읽음 |
| 지금 답하는 사용자의 KV cache | HBM | token마다 전부 읽음 |
| 다음 질문을 기다리는 사용자의 KV cache | 호스트 DRAM, CXL 메모리, SSD | 돌아왔을 때 한 번만 옮김 |
| activation | HBM의 여유분 | 층마다 새로 쓰고 버림 |

셋째 줄이 HBM을 아끼는 자리입니다. 한 사람의 1.34 GB를 PCIe로 한 번 가져오는 데는 21 ms입니다. 답변 전체에 한 번이면 부담이 작습니다. 이 KV를 버리고 다시 계산하는 것과 비교하는 방법, CXL 메모리를 살 만한지는 [CXL.mem과 KV cache 설계](/blog/embedded/performance-engineering/part6-05-case-cxl-llm-kv-cache)에서 따로 계산합니다.

옆 GPU의 HBM은 weight를 두고 매번 끌어오는 곳이 아닙니다. 각 카드가 자기 몫의 weight로 계산하고 중간 결과만 주고받습니다. 중간 결과는 앞에서 본 대로 128명이어도 층마다 2 MB쯤이라, 14 GB를 옮기는 것과는 비교가 되지 않습니다. 가속기끼리 잇는 공개 표준으로는 [UALink 200G 1.0](https://ualinkconsortium.org/blog/ualink-200g-1-0-specification-overview-802/)이 있습니다.

## 모자란 쪽에 따라 고칠 것이 다릅니다

`fit`과 `fast` 가운데 작은 쪽을 고쳐야 사용자가 늘어납니다. 큰 쪽을 더 키우는 데 쓴 돈은 효과가 없습니다.

| 먼저 모자라는 것 | 듣는 방법 | 듣지 않는 방법 |
|---|---|---|
| 용량 (`fit`이 작음) | 카드 추가, weight나 KV를 INT8로, 최대 대화 길이 제한, 기다리는 사용자의 KV를 내림 | 대역폭만 큰 카드 |
| 대역폭 (`fast`가 작음) | 카드 추가, weight나 KV를 INT8로, 최대 대화 길이 제한, 동시 처리 수 제한 | 용량만 큰 카드 |

양쪽에 모두 듣는 방법이 셋입니다. 담을 byte와 읽을 byte를 함께 줄이는 INT8 양자화(quantization)와 대화 길이 제한, 그리고 카드 추가입니다. 카드 추가는 이용률이 떨어지는 만큼 대역폭 쪽 효과가 작습니다. 앞의 계산에서 네 장을 여덟 장으로 늘렸을 때 `fit`은 2.8배, `fast`는 1.6배가 됐습니다.

효과의 크기도 다릅니다. weight만 INT8로 바꿔 70 GB로 만들면 H100 두 장이 담는 사용자가 10명에서 62명으로 늘어납니다. 그 대신 답의 품질이 달라질 수 있으므로 내 데이터로 확인해야 합니다.

대화 길이는 사용자가 많을 때 듣습니다. decode 한 번에 읽는 KV cache가 weight보다 많아지는 지점은 모든 사용자의 token을 합쳐 약 43만 개(`140 GB ÷ 327,680 byte`)입니다. 4,096 token씩이면 105명부터이고, 네 장을 꽉 채운 125명은 KV cache만 168 GB를 읽습니다. 32,768 token까지 받는 같은 구조의 모델이라면 14명만 되어도 넘습니다. 이때는 weight보다 KV cache를 줄이는 쪽이 먼저입니다.

연산이 빠른 카드는 두 줄 어디에도 없습니다. decode는 weight 하나마다 곱셈과 덧셈을 한 번씩 하므로 한 사람의 token 하나에 연산이 `700억 × 2 = 1,400억` 번 듭니다. 125명을 묶으면 `125 × 1,400억 ≈ 17.5조` 번입니다. FP16 연산을 초당 990조 번(990 TFLOPS) 하는 H100 네 장이면 공칭으로 4 ms입니다. 읽는 데 드는 시간보다 훨씬 짧습니다. prefill은 반대입니다. token 수천 개가 weight를 함께 쓰므로 연산이 먼저 막히기 쉽습니다. 질문이 길고 답이 짧은 서비스라면 이 글의 계산보다 prefill을 먼저 봅니다. 이 단계에서는 데이터를 칩 안의 메모리에 들어갈 조각으로 나눠 HBM을 오가는 횟수를 줄이는 [FlashAttention](https://arxiv.org/abs/2205.14135) 같은 방법이 효과를 냅니다.

실제 서버에서는 vLLM이 시작할 때 찍는 `Maximum concurrency for 4,096 tokens per request` 줄로 `fit`을 확인합니다. 이 글의 식과 크게 다르면 여유분이나 모델이 쓰는 숫자 형식을 잘못 넣은 것입니다. 이어서 동시 사용자를 늘려 가며 token 간격을 잽니다. 목표를 넘기 시작하는 수가 `fast`입니다.

## 정리

- 모델이 간신히 들어가는 장수는 KV cache 자리가 없어 가장 비효율적입니다. 카드를 더하면 늘어난 HBM이 거의 전부 사용자에게 갑니다.
- 자리가 넉넉해지면 이번에는 대역폭이 막을 수 있습니다. 네 장에서 어느 쪽이 먼저인지, 여덟 장을 한 묶음으로 쓸지 나눌지는 이용률과 목표 시간에 따라 바뀌므로 재서 정합니다.
- 제품의 "80 GB"와 계산의 10⁹ byte를 섞지 않습니다. 간신히 들어가는 구성에서는 이 차이만으로 답이 다섯 배 달라집니다.
- 카드의 대역폭을 장수만큼 곱해 속도를 구하지 않습니다. H100의 측정에서 이용률은 두 장 60%, 여덟 장 25%였습니다.
- token마다 읽는 것은 HBM에 두고, 기다리는 사용자의 KV cache만 아래로 내립니다.

HBM과 GDDR을 다루는 부분은 여기까지입니다. [Ch 1](/blog/embedded/hardware/hbm/chapter01-overview)에서 용량, 대역폭, 연산 중 무엇이 모자라는지 물었고, 이 글에서 실제 모델로 답했습니다.

## 다음 편

[Ch 9: CXL.mem 분석](/blog/embedded/hardware/hbm/chapter09-cxl-mem)에서는 GPU가 꽂힌 서버로 눈을 돌립니다. CPU가 쓰는 메모리가 모자랄 때 CXL 카드를 더하면 어떤 데이터가 그쪽으로 가는지 봅니다.

## 관련 항목

- [Ch 5: 메모리 대역폭 병목 분석](/blog/embedded/hardware/hbm/chapter05-bandwidth-bottleneck) — decode가 연산보다 메모리에 막히는 이유와 이용률을 재는 방법
- [Ch 7: HBM 컨트롤러 입문](/blog/embedded/hardware/hbm/chapter07-memory-controller) — 여러 배열을 함께 읽을 때 대역폭이 줄어드는 이유
- [설계 시나리오: CXL.mem과 LLM inference KV cache](/blog/embedded/performance-engineering/part6-05-case-cxl-llm-kv-cache) — KV cache를 내렸다가 다시 불러오는 것과 다시 계산하는 것의 비교
