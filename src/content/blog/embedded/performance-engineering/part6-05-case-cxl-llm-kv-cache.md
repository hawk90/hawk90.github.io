---
title: "설계 시나리오 — CXL.mem과 LLM inference KV cache"
slug: "embedded/performance-engineering/part6-05-case-cxl-llm-kv-cache"
date: 2026-06-16T09:03:00
description: "LLM 서버의 KV cache가 호스트 DRAM까지 넘칠 때 CXL 메모리를 더하면 나아지는지, 공개된 H100·CXL 측정값으로 계산합니다. 버리고 다시 계산하는 편이 나은 경계와 메모리가 CXL에 안 올라가는 설정도 다룹니다."
series: "Embedded Performance Engineering"
seriesOrder: 56
tags: [cxl, llm-inference, kv-cache, hbm, tiered-memory, case-study]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **CXL 메모리는 KV cache를 빠르게 읽게 해 주는 장치가 아니라, 버릴 KV를 덜 버리게 해 주는 장치입니다.** 그래서 호스트 DRAM이 모자라 다시 쓸 KV를 버리고 있을 때만 효과가 있습니다. 이 글의 예에서는 불러오는 속도가 GPU당 5.5 GB/s를 넘으면 다시 계산하는 것보다 확실히 낫습니다.

## 어떤 문제를 푸는가

H100 한 장으로 챗봇을 돌리는 서버가 있습니다. 사용자는 한 번 묻고 몇 분 뒤에 돌아와 이어서 묻습니다. 대화가 많아지자 첫 글자가 나올 때까지의 시간이 길어졌습니다. 오류는 없고 GPU만 바쁩니다. 메인보드의 메모리 슬롯은 다 찼습니다. 이때 **CXL 메모리 카드를 사면 나아질까요?**

답하려면 GPU가 무엇을 하느라 바쁜지부터 알아야 합니다. LLM(Large Language Model)은 글을 토큰(token)이라는 조각으로 나눠 읽습니다. 토큰마다 key와 value라는 벡터를 만들어 두고, 다음 토큰을 만들 때 앞의 것을 모두 참조합니다. 이 벡터를 모아 둔 것이 **KV cache**입니다. 대화의 KV가 남아 있으면 새로 들어온 질문만 읽으면 되고, 지워졌으면 앞의 대화를 처음부터 다시 읽어 KV를 만들어야 합니다.

GPU 메모리가 차면 서버는 KV를 호스트 DRAM으로 내려 둡니다. DRAM도 차면 오래된 것부터 버립니다. 그러니 선택지는 둘입니다. 버리고 **다시 계산**하거나, 더 넓은 곳에 두었다가 **다시 불러옵니다**. CXL 카드는 뒤의 방법에 쓰는 창고입니다.

이 글은 설계 시나리오입니다. GPU와 CXL 장치는 직접 돌리지 않았습니다. 숫자는 공개된 측정값이거나 그것으로 계산한 값이고, 어느 쪽인지 그때마다 밝힙니다. 용량의 KB·GB는 1024 기준, 대역폭의 GB/s는 10⁹ byte 기준입니다.

## 다시 계산하는 속도를 GB/s로 바꿉니다

두 방법을 비교하려면 단위를 맞춰야 합니다. 모델은 Llama 3.1 8B를 씁니다. 토큰 하나의 KV 크기는 모델 구조로 정해집니다. 모델은 같은 모양의 계산을 여러 층(layer)으로 쌓고, 층마다 key와 value를 몇 벌씩 만듭니다. 그 한 벌을 KV head라고 합니다. 이 모델은 층이 32개, KV head가 8개이고, 한 벌은 숫자 128개, 숫자 하나는 2 byte입니다.

$$
2 \times 32 \times 8 \times 128 \times 2 = 131{,}072\ \text{byte} = 128\ \text{KB}
$$

맨 앞의 2는 key와 value입니다. 토큰 8,192개짜리 대화라면 KV가 1 GB입니다. H100의 메모리 80 GB에서 모델의 가중치(weight) 약 16 GB를 빼면 64 GB가 남으니, 다른 데 쓰는 메모리를 무시해도 GPU에는 대화 64개까지만 들어갑니다.

다음은 속도입니다. [vLLM 개발팀이 2026년 1월에 공개한 측정](https://vllm.ai/blog/2026-01-08-kv-offloading-connector)이 같은 모델과 H100을 썼습니다. 토큰 512개짜리 요청 10,000개를 넣고, 그중 몇 %의 KV가 호스트 DRAM에 남아 있는지를 바꿔 가며 처리량을 쟀습니다. 양 끝은 다음과 같습니다. 그래프에서 읽은 값이라 ±1,000 토큰쯤 틀릴 수 있어 천 단위로 반올림했습니다.

| 조건 | 처리량 | KV로 환산(계산) |
|---|---:|---:|
| 전부 다시 계산 | 초당 42,000 토큰 | 5.5 GB/s |
| 전부 DRAM에서 불러오기 | 초당 388,000 토큰 | 50.9 GB/s |

오른쪽 열은 처리량에 131,072 byte를 곱한 값입니다. 이 GPU는 KV를 초당 5.5 GB씩 새로 만들어 내는 셈입니다. **KV를 5.5 GB/s보다 빨리 가져올 수 있으면 불러오는 편이 낫고, 그보다 느리면 버리고 다시 계산하는 편이 낫습니다.** 이 글에서는 이 값을 기준선이라고 부릅니다.

이 비교는 불러오기와 계산을 **차례로** 한다고 본 것입니다. vLLM은 KV를 불러오는 동안 GPU가 다른 요청을 계산하게 할 수 있습니다. 둘이 완전히 겹치면 불러오기가 계산보다 먼저 끝나기만 하면 되므로 기준선이 내려갑니다. 토큰의 36%를 불러오는 경우라면 5.5의 36%인 2.0 GB/s입니다. 그래서 5.5 GB/s는 안전한 쪽의 기준입니다. 넘으면 불러오는 편이 낫고, 2.0과 5.5 사이라면 직접 재야 압니다.

기준선은 모델과 요청마다 다릅니다. 두 방향으로 움직입니다.

- **프롬프트가 길면 내려갑니다.** 같은 자료에서 요청 하나를 따로 처리할 때 첫 토큰까지 걸린 시간은 1만 토큰이 약 270 ms, 10만 토큰이 약 6,850 ms였습니다. 기준선으로 바꾸면 4.9 GB/s와 1.9 GB/s입니다. 긴 대화일수록 다시 계산하기가 비쌉니다.
- **토큰당 KV가 크면 올라갑니다.** 2023년의 [PagedAttention 논문](https://arxiv.org/abs/2309.06180)이 쓴 OPT-13B는 토큰당 800 KB입니다. 계산 속도가 같다고 치면 기준선은 34.4 GB/s로, 레인 8개짜리 CXL 카드 한 장으로는 넘지 못합니다. Llama 3.1은 KV head를 줄인 구조여서 이 값이 작습니다.

그래서 '불러오기가 빠르다'나 '다시 계산하는 편이 싸다'는 말은 모델과 길이를 함께 적지 않으면 쓸 수 없습니다.

## CXL 카드에서 GPU까지는 얼마나 빠른가

GPU는 KV를 자기 메모리인 HBM으로 복사한 뒤에 계산합니다. HBM은 3.35 TB/s이고([NVIDIA H100](https://www.nvidia.com/en-us/data-center/h100/)) 호스트에서 오는 길은 51 GB/s이니, 계산하면서 호스트 메모리를 직접 읽는 방식은 생각하지 않아도 됩니다. 볼 것은 복사하는 길의 속도입니다.

![호스트 DRAM과 CXL 카드의 KV가 CPU의 PCIe 포트를 거쳐 GPU의 HBM으로 가는 그림. 포트에서 GPU까지는 측정한 처리량에서 환산한 50.9 GB/s, CXL x8 카드는 24 GB/s. 버린 KV를 다시 계산하는 것은 5.5 GB/s로 읽는 것과 같은 속도](/images/blog/perf-eng/diagrams/part6-05-reload-path.svg)

DRAM에서 오든 CXL에서 오든 마지막에는 GPU의 PCIe 링크를 지납니다. 그래서 속도는 **카드와 GPU 링크 가운데 느린 쪽**이 정합니다. 공개된 측정 세 건을 보면 이 말이 맞는지 확인할 수 있습니다.

| 측정 | DRAM → GPU | CXL → GPU | 막힌 곳 |
|---|---:|---:|---|
| [ByteDance 등, 2024](https://mlforsystems.org/assets/papers/neurips2024/paper17.pdf), 서버에 꽂은 카드 | 약 27 GB/s | 약 27 GB/s | 두 경로가 같이 지나는 곳(추정) |
| [Wang 등, 2024](https://arxiv.org/abs/2405.14209), 서버에 꽂은 카드 | 기준 | 최고 대역폭 차이 3% 미만 | GPU의 PCIe 링크 |
| [Beluga, 2025](https://arxiv.org/abs/2511.20172), switch 뒤의 pool | 55.4 GB/s(링크) | 26 GB/s | CPU의 PCIe 포트 쪽(root complex) |

27 GB/s는 논문의 그래프에서 읽은 값입니다. 앞의 두 논문만 보면 CXL이 DRAM만큼 빠르다고 읽기 쉽습니다. 그러나 두 경로가 같이 지나는 곳이 먼저 막히면 카드의 차이는 드러나지 않습니다. Wang 등은 GPU의 PCIe 링크가 그런 곳이었다고 적습니다. 링크가 55.4 GB/s인 Beluga의 서버에서는 CXL이 절반 이하로 떨어집니다. 게다가 이 서버에서 CPU가 CXL을 읽을 때는 46.2 GB/s가 나왔는데 GPU가 읽을 때만 26 GB/s였습니다. **CPU로 잰 CXL 대역폭을 GPU의 속도로 옮겨 쓰면 안 됩니다.**

이 글의 계산에는 24 GB/s를 씁니다. [3-12](/blog/embedded/performance-engineering/part3-12-cxl-mem-latency)의 표에서 레인 8개짜리 카드(CXL-A)를 CPU로 읽은 값이고, Beluga가 GPU로 잰 26 GB/s와도 가깝습니다. **GPU가 이 카드에서 정말 24 GB/s로 읽는지는 가정입니다.** 절반인 12 GB/s여도 기준선은 넘지만 효과는 크게 줄어듭니다. 얼마나 줄어드는지는 다음 절의 계산에 넣었습니다.

3-12에서 중요했던 지연 시간은 여기서 거의 영향이 없습니다. KV는 블록 하나가 2 MB라 옮기는 데 87 µs쯤 걸리고(2 MB ÷ 24 GB/s), Wang 등이 GPU에서 잰 CXL의 추가 지연은 평균 0.5 µs입니다.

## 카드를 더하면 처리량이 얼마나 오르나

속도가 충분하다는 것과 효과가 있다는 것은 다릅니다. 카드를 더해서 **버리던 KV를 얼마나 살리는지**까지 넣어야 답이 나옵니다. 다음 프로그램은 토큰을 세 무리로 나눕니다. DRAM에서 찾은 것, CXL에서 찾은 것, 어디에도 없어 다시 계산하는 것입니다. 무리마다 걸리는 시간을 더하면 처리량이 됩니다.

```python title="kvtier.py"
# kvtier.py - is a second, slower host tier worth it for a KV cache?
KV = 2 * 32 * 8 * 128 * 2          # bytes per token: K and V, layers, KV heads, head size, FP16
RECOMPUTE = 42_000                 # tokens/s at 0% hits, read off vLLM's Figure 2 (+-1,000)
RELOAD = 388_000                   # tokens/s at 100% hits, same figure (DRAM)

def rate(dram, cxl=0.0, cxl_gbs=24):
    """Prompt tokens/s when these shares of the tokens hit each tier."""
    from_cxl = min(RELOAD, cxl_gbs * 1e9 / KV)
    return 1 / ((1 - dram - cxl) / RECOMPUTE + dram / RELOAD + cxl / from_cxl)

def k(tokens): return f"{tokens / 1e3:.0f}k"

print("hit rate  model  measured")
for hit, measured in ((0.2, 52_000), (0.5, 74_000), (0.8, 159_000), (0.9, 219_000)):
    print(f"{hit:8.0%} {k(rate(hit)):>6} {k(measured):>9}")

print(f"\nreload must beat {RECOMPUTE * KV / 1e9:.1f} GB/s, DRAM gives {RELOAD * KV / 1e9:.1f}")

print("\nchats  256 GB DRAM  +256 GB CXL  +256 GB DRAM  CXL gain")
for chats in (200, 300, 400, 800, 1600):       # 8,192 tokens each, so 1 GB each
    near = min(1, 256 / chats)
    more = min(1, 512 / chats) - near
    base, cxl, dram = rate(near), rate(near, more), rate(near + more)
    print(f"{chats:5} {k(base):>12} {k(cxl):>12} {k(dram):>13} {cxl / base - 1:9.0%}")

print("\nchange one assumption        DRAM only  with CXL    gain")
for name, base, cxl in (
    ("200 chats, half on the card", rate(1), rate(0.5, 0.5)),
    ("200 chats, all on the card", rate(1), rate(0, 1)),
    ("400 chats, fixed order", rate(0), rate(0.64, 0.36)),
    ("400 chats, card at 12 GB/s", rate(0.64), rate(0.64, 0.36, 12)),
    ("400 chats, card at 3 GB/s", rate(0.64), rate(0.64, 0.36, 3)),
):
    print(f"{name:28} {k(base):>9} {k(cxl):>9} {cxl / base - 1:7.0%}")
```

앞의 네 줄은 이 계산이 맞는지 확인합니다. 양 끝의 두 값만 넣고 중간을 계산해, vLLM이 잰 값과 비교합니다.

```text
$ python3 kvtier.py
hit rate  model  measured
     20%    51k       52k
     50%    76k       74k
     80%   147k      159k
     90%   213k      219k
```

`hit rate`는 KV를 찾아낸 비율이고, `k`는 1,000 토큰입니다. 가장 많이 어긋난 80%에서도 차이는 8% 안입니다. 이 측정에서는 차례로 한다고 본 계산이 크게 틀리지 않았으니, 이 정도면 카드를 살지 정하는 데는 충분합니다.

나머지 출력은 시나리오입니다. 토큰 8,192개짜리 대화가 `chats`개 있고, 아무 대화나 같은 확률로 돌아온다고 가정합니다. KV를 둘 DRAM은 256 GB이고, 자주 쓰는 KV가 DRAM을 먼저 채우고 넘친 것만 카드로 간다고 봅니다.

```text
reload must beat 5.5 GB/s, DRAM gives 50.9

chats  256 GB DRAM  +256 GB CXL  +256 GB DRAM  CXL gain
  200         388k         388k          388k        0%
  300         176k         333k          388k       90%
  400          98k         277k          388k      183%
  800          59k          90k           98k       53%
 1600          49k          57k           59k       17%
```

표에서 세 가지를 읽습니다.

**대화가 200개면 효과가 없습니다.** DRAM에 다 들어가므로 카드가 할 일이 없습니다.

**효과는 전체가 새 용량에 막 들어갈 때 가장 큽니다.** 400개면 DRAM만으로는 36%를 다시 계산해야 하는데, 카드를 더하면 0%가 됩니다. 1,600개면 카드를 더해도 68%를 여전히 버리니 17%에 그칩니다. 처리량은 찾아낸 비율이 100%에 가까워질 때 급하게 오르기 때문입니다.

**같은 용량이면 DRAM이 낫지만, 많이 버릴 때는 차이가 작습니다.** 800개와 1,600개에서 CXL은 DRAM을 더했을 때의 92%와 97%입니다. 시간의 대부분이 다시 계산하는 데 들어가므로 불러오는 속도는 덜 중요합니다. 슬롯이 남아 있다면 DRAM부터 채웁니다.

### 가정을 바꾸면 결론도 바뀝니다

같은 프로그램이 마지막에 가정을 하나씩 바꿔 봅니다.

```text
change one assumption        DRAM only  with CXL    gain
200 chats, half on the card       388k      249k    -36%
200 chats, all on the card        388k      183k    -53%
400 chats, fixed order             42k      277k    559%
400 chats, card at 12 GB/s         98k      179k     83%
400 chats, card at 3 GB/s          98k       58k    -41%
```

**KV가 카드에 섞여 놓이면 손해입니다.** 200개의 대화가 DRAM에 다 들어갈 수 있는데도 절반이 카드에 놓이면 36% 느려집니다. 실제로 일어날 수 있는 일입니다. vLLM v0.35.0은 [빈 자리를 번호 순서대로 쓰고, 다 차면 가장 오래 안 쓴 것이 비운 자리를 다시 씁니다](https://github.com/vllm-project/vllm/blob/v0.35.0/vllm/v1/kv_offload/cpu/manager.py#L115-L132). 그 자리가 DRAM인지 카드인지는 보지 않습니다. 오래 켜 둔 서버에서 예전 대화들로 자리가 한 번 다 차면, 지금 쓰는 대화의 KV도 카드에 놓일 수 있습니다. 그러니 DRAM으로 충분한 서버라면 카드를 KV에 쓰지 않습니다.

**대화가 돌아오는 순서도 중요합니다.** 400개가 정해진 순서로 차례차례 돌아오면, 오래된 것부터 버리는 방식은 곧 필요한 것을 버립니다. DRAM만으로는 하나도 찾지 못하고, 카드를 더하면 모두 찾아 6.6배가 됩니다. 반대로 방금 묻던 사람이 자주 돌아오면 DRAM만으로도 잘 버티므로 이득이 표보다 작을 수 있습니다.

**카드가 12 GB/s라면** 183%가 83%로 줄어듭니다.

마지막으로 이 처리량은 프롬프트를 읽는 부분만 센 값입니다. 답을 한 토큰씩 만드는 시간을 넣으면 이득은 줄어듭니다. 프롬프트 처리가 GPU 시간의 절반이라면 183%는 48%가 됩니다. 결국 내 서버의 답은 사용자의 실제 요청 기록으로 확인해야 합니다.

### GPU가 여럿이면 카드를 나눠 씁니다

카드 한 장의 24 GB/s는 서버 전체의 몫입니다. 위에서 대화가 400개일 때 GPU 하나가 카드에서 읽는 양은 평균 13 GB/s입니다(초당 277,000 토큰 × 36% × 131,072 byte). 같은 일을 하는 GPU가 둘이면 26 GB/s라 카드 한 장으로 모자랍니다. GPU 8개가 한꺼번에 읽으면 몫이 3 GB/s로 기준선보다 낮습니다. 불러오기와 계산을 차례로 한다면 버리고 다시 계산하는 편이 빠릅니다(위 표의 마지막 줄). 완전히 겹친다면 2.0 GB/s만 넘으면 되니 아직 이득일 수도 있습니다. 장수를 정할 때는 용량과 함께 **GPU 하나당 GB/s**를 봅니다.

## 카드를 꽂았는데 KV가 거기에 없을 수 있습니다

CXL 메모리는 Linux에서 CPU 없는 NUMA 노드로 보입니다([HBM Ch 9](/blog/embedded/hardware/hbm/chapter09-cxl-mem)). 노드는 메모리와 그 옆의 CPU를 묶은 단위입니다. vLLM은 CXL을 따로 알지 못하고 호스트 메모리 한 덩어리를 잡습니다. 그 메모리가 CXL 노드에 놓일지는 아래 두 설정이 정합니다. v0.35.0과 Linux v6.12의 문서·소스로 확인한 내용이고, 실제 서버에서 돌려 보지는 않았습니다.

### NUMA를 강하게 묶으면 CXL을 못 씁니다

vLLM은 조건이 맞으면 `--preferred=<노드>`로 프로세스를 실행합니다. GPU 옆의 DRAM을 먼저 쓰고, 모자라면 다른 노드로 넘어갑니다. CXL을 더할 때 원하는 동작입니다. 그런데 `--numa-bind`를 직접 주면 `--membind`로 바뀌어 지정한 노드에서만 할당합니다. DRAM이 차도 CXL로 넘어가지 않습니다. vLLM 문서도 [호스트 메모리를 많이 쓰는 구성에서는 강한 묶기를 피하라고](https://docs.vllm.ai/en/v0.35.0/configuration/optimization/) 적습니다.

### movable로 올린 메모리에는 고정할 수 없습니다

vLLM은 `/dev/shm`에 파일을 만들어 KV를 두고, GPU가 바로 읽도록 `cudaHostRegister()`로 고정(pin)합니다([`host_register.py`](https://github.com/vllm-project/vllm/blob/v0.35.0/vllm/v1/kv_offload/cpu/host_register.py)). 고정한 페이지는 커널이 옮길 수 없습니다. 한편 `daxctl`로 올린 CXL 메모리는 기본이 `movable`입니다. 나중에 카드를 떼어 낼 수 있도록 옮길 수 있는 페이지만 받는 상태입니다. 둘은 함께 쓸 수 없습니다.

커널이 스스로 올린 메모리라면 다를 수 있습니다. [HBM Ch 9](/blog/embedded/hardware/hbm/chapter09-cxl-mem)의 실험에서는 `movable`이 `false`였습니다. 내 카드가 어느 쪽인지는 `daxctl list -u`의 `movable` 값으로 확인합니다.

커널 문서는 이때 [고정하는 동안 페이지를 그 영역 밖으로 옮겨야 하고, 고정이 실패할 수도 있다고](https://github.com/torvalds/linux/blob/v6.12/Documentation/admin-guide/mm/memory-hotplug.rst) 적습니다. 결과는 두 가지입니다.

- 옮기기에 성공하면 KV가 DRAM으로 돌아갑니다. 카드는 비어 있고 DRAM은 더 빨리 찹니다.
- 실패하면 vLLM은 `cudaHostRegister failed` 경고를 남기고 고정하지 않은 메모리로 계속 돕니다. 멈추지 않으므로 느려진 것만 보입니다.

NVIDIA의 공개 드라이버는 x86에서 [오래 고정한다는 표시(`FOLL_LONGTERM`)를 붙이므로](https://github.com/NVIDIA/open-gpu-kernel-modules/blob/570.86.15/kernel-open/nvidia/os-mlock.c#L197) 이 규칙에 걸립니다. KV를 둘 카드라면 `daxctl`에 `--no-movable`을 주어 올립니다. 대신 재부팅하지 않고 카드를 떼어 내기는 어려워집니다.

같은 이유로, 덜 쓰는 페이지를 커널이 CXL로 내려 주는 기능(`demotion_enabled`)도 이 메모리에는 기대할 수 없습니다. 고정한 페이지는 내려가지 않습니다.

### 어디에 놓였는지 확인합니다

vLLM이 뜬 뒤에 프로세스의 메모리 지도를 봅니다. `N0=`, `N1=` 뒤의 수가 노드마다 놓인 페이지 수입니다. `<pid>`는 vLLM worker의 번호입니다.

```bash
grep vllm_offload /proc/<pid>/numa_maps
```

DRAM보다 큰 용량을 주었는데 CXL 노드의 `N` 항목이 없으면 위의 두 설정부터 봅니다.

## 사기 전과 산 뒤에 볼 것

사기 전에는 지금 서버에서 KV가 정말 버려지는지 확인합니다. vLLM v0.35.0은 `vllm:kv_offload_cpu_chunk_evictions_total`이라는 지표로 DRAM에서 밀려난 KV 묶음의 수를 셉니다. `ever_used` 라벨은 밀려나기 전에 한 번이라도 쓰였는지를 나눕니다([KV Offloading 문서](https://docs.vllm.ai/en/v0.35.0/features/kv_offloading_usage/)).

| 지금 보이는 것 | 뜻 | 할 일 |
|---|---|---|
| 호스트로 내리는 기능을 쓰지 않음 | GPU 메모리만 쓰는 중 | 남는 DRAM으로 먼저 켭니다. KV를 둘 DRAM은 GPU의 KV 용량보다 커야 합니다 |
| 밀려난 것이 거의 없음 | DRAM으로 충분함 | CXL을 사지 않습니다 |
| 대부분 한 번도 안 쓰이고 밀려남 | 다시 쓸 KV가 적거나, 돌아오기 전에 버림 | 같은 대화가 돌아오는 간격과 KV가 머문 시간을 비교합니다 |
| 쓰이던 것이 밀려남 | 용량이 모자랄 가능성이 큼 | 빈 슬롯에 DRAM을 채우고, 없으면 CXL을 계산합니다 |

KV가 머문 시간은 같은 문서의 `vllm:kv_offload_cpu_chunk_lifetime_seconds`로 봅니다. 사용자는 5분 뒤에 돌아오는데 KV가 2분 만에 버려진다면, 머무는 시간이 5분을 넘을 만큼 용량을 늘려야 효과가 납니다.

[5-11](/blog/embedded/performance-engineering/part5-11-cxl-profiling-tools)의 DAMON으로는 이 판단을 하기 어렵습니다. DAMON은 CPU의 페이지 테이블에 남는 접근 표시를 보는데, GPU가 DMA로 읽은 것은 거기에 남지 않습니다.

산 뒤에는 두 가지를 잽니다. 먼저 카드에 둔 버퍼를 GPU로 복사해 GB/s를 재고, 기준선과 비교합니다. 그다음 같은 요청 기록을 카드 없이 한 번, 카드를 더해 한 번 돌려 첫 토큰까지의 시간과 처리량을 비교합니다. 첫 숫자는 좋은데 둘째가 그대로라면 살릴 KV가 없었거나 앞 절의 설정에 걸린 것입니다.

## 자주 하는 실수

> ⚠️ DRAM이 남는데 KV를 CXL 노드에 묶기

전부 DRAM에서 찾던 서버의 KV를 CXL로 옮기면, 같은 계산으로 초당 388,000 토큰이 183,000 토큰으로 줄어듭니다. CXL은 DRAM이 찬 다음에 쓰는 자리입니다.

> ⚠️ 블록 크기를 확인하지 않기

작은 조각을 많이 복사하면 링크의 속도가 나오지 않습니다. vLLM의 측정에서 DMA로 옮길 때 32 KB 조각은 7~8 GB/s, 2 MB는 48 GB/s쯤이었습니다(Figure 4를 읽은 값). 0.11.0은 이 모델의 KV를 32 KB 조각으로 나눠 두었고, 0.12.0부터 2 MB로 모았습니다. 오래된 버전이라면 카드를 사기 전에 vLLM부터 올립니다. PagedAttention 논문에서도 블록이 작으면 다시 계산하는 편이, 크면 불러오는 편이 나았습니다.

## 정리

- 불러오기와 다시 계산하기는 GB/s로 바꿔 비교합니다. 기준선은 **토큰당 KV 크기 × 초당 다시 계산하는 토큰 수**입니다.
- 카드의 속도는 기준선을 넘기만 하면 되고, 효과의 크기는 버리던 KV를 얼마나 살리는지가 정합니다.
- 가장 이득이 큰 것은 카드를 더했을 때 다시 쓸 KV가 모두 들어가는 경우입니다. 이미 다 들어가면 0이고, 더해도 한참 모자라면 작습니다.
- 카드를 꽂은 뒤에는 `numa_maps`로 KV가 CXL 노드에 있는지부터 확인합니다.

이 글이 시리즈의 마지막 사례입니다. 측정에서 시작해 계산으로 후보를 줄이고 다시 측정으로 확인하는 순서는 [1-01: 성능 분석 방법론](/blog/embedded/performance-engineering/part1-01-methodology)에서 정한 그대로입니다. 내 시스템에 적용할 때는 그 글의 순서를 따라가면 됩니다.

## 관련 항목

- [6-04: 카메라 payload와 DMA 전송 경로](/blog/embedded/performance-engineering/part6-04-case-dma-tuning) — 옮길 양을 먼저 계산하는 앞 사례
- [3-12: CXL.mem 지연·대역폭 실측](/blog/embedded/performance-engineering/part3-12-cxl-mem-latency) — CPU가 CXL 메모리를 직접 읽는 작업이라면 이쪽 계산을 씁니다
- [HBM·GDDR 심화 Ch 8: NPU·GPU에서의 HBM 활용](/blog/embedded/hardware/hbm/chapter08-npu-gpu-usage) — GPU 안에서 weight와 KV cache가 자리를 나누는 방식
- [HBM·GDDR 심화 Ch 9: CXL.mem 분석](/blog/embedded/hardware/hbm/chapter09-cxl-mem) — CXL 카드를 노드로 올리고 데이터의 위치를 바꾸는 명령
- [CXL 메모리 진단](/blog/tools/debugging/memory/chapter06-cxl-memory-diagnostics) — 카드가 노드로 올라오지 않을 때

## 참고 자료

- [Inside vLLM's New KV Offloading Connector](https://vllm.ai/blog/2026-01-08-kv-offloading-connector), 2026-01-08 — Figure 1(요청 하나), Figure 2(처리량), Figure 4(블록 크기)
- [Exploring CXL-based KV Cache Storage for LLM Serving](https://mlforsystems.org/assets/papers/neurips2024/paper17.pdf), NeurIPS 2024 Machine Learning for Systems Workshop — Figure 1(a)
- [Exploring and Evaluating Real-world CXL](https://arxiv.org/abs/2405.14209) — LLM basic observation 1
- [Beluga](https://arxiv.org/abs/2511.20172) — 5.3절, Figure 6
- [PagedAttention](https://arxiv.org/abs/2309.06180), SOSP 2023 — 3절(OPT-13B의 KV 크기), 7.3절(다시 계산과 불러오기)
- [The Llama 3 Herd of Models](https://arxiv.org/abs/2407.21783) — 모델 구조
- [ndctl v81 `daxctl-reconfigure-device`](https://github.com/pmem/ndctl/blob/v81/Documentation/daxctl/daxctl-reconfigure-device.txt) — `movable` 기본값
