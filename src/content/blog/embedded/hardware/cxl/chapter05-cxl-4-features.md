---
title: "Ch 5: CXL 4.0의 핵심 새 기능 — 128 GT/s·Bundled Port"
slug: "embedded/hardware/cxl/chapter05-cxl-4-features"
date: 2026-05-16T09:05:00
description: "가속기에 대역폭이 두 배 필요할 때 링크를 128 GT/s로 올릴지, Bundled Port로 더 달지, x2로 나눌지를 계산으로 비교하고, CXL 4.0이 각각에 요구하는 대가와 Linux에서 확인하는 방법을 다룹니다."
series: "CXL 4.0 Internals"
seriesOrder: 5
tags: [cxl-4, pcie-7, bundled-port, streamlined-port, ppr]
draft: false
topics: ["embedded", "embedded/hardware"]
---

## 한 줄 요약

> **CXL 4.0은 대역폭을 늘리는 길을 두 개 엽니다.** 레인이 모자라면 링크를 128 GT/s로 올리고, x16 하나로 모자라면 Bundled Port로 링크를 더 답니다. 앞의 길은 짧아지는 배선으로, 뒤의 길은 늘어난 레인과 전용 드라이버로 값을 치릅니다. 64 GT/s x16 하나로 충분한 시스템이라면 둘 다 필요하지 않습니다.

## 어떤 문제를 푸는가

가속기 카드 하나를 64 GT/s x16 링크로 서버에 연결해 쓰고 있습니다. host가 카드의 메모리에서 초당 80 GB를 읽고 30 GB를 씁니다. 다음 제품은 두 배, 곧 읽기 160 GB/s와 쓰기 60 GB/s가 필요합니다.

도로가 막힐 때와 선택지가 비슷합니다. 제한 속도를 올리거나, 도로를 하나 더 내거나, 넓은 도로를 여러 갈래로 나누어 목적지를 늘립니다. 링크에서는 다음과 같습니다.

![같은 가속기를 64 GT/s x16 하나로 잇는 지금 구성, 128 GT/s x16으로 빠르게 한 구성, 64 GT/s x16을 둘 단 구성, 128 GT/s 레인 16개를 x2 링크 여덟 개로 나누어 장치 여덟 개를 붙인 구성의 비교. 뒤의 세 구성은 한 방향 합계가 모두 256 GB/s다](/images/blog/cxl/diagrams/ch05-three-ways.svg)

x16은 신호 선 묶음인 레인이 16개라는 뜻이고, GT/s는 레인 하나가 한 방향으로 초당 옮기는 비트 수를 10억 단위로 적은 값입니다. 그래서 `레인 수 × GT/s ÷ 8`이 초당 바이트이고, 새 구성 셋은 모두 256 GB/s입니다. 숫자는 같아도 치르는 값이 다릅니다. 이 글은 한 질문을 따라갑니다. **대역폭이 모자랄 때 링크를 빠르게 할까, 폭을 바꿀까, 링크를 더 달까? CXL 4.0은 각각에 무엇을 새로 허용하고 무엇을 요구하는가?**

| 선택 | CXL 3.1까지 | CXL 4.0 | 대가 |
|---|---|---|---|
| 빠르게 | 64 GT/s | 128 GT/s | 같은 배선으로 갈 수 있는 거리가 줄어듦 |
| 배선 늘리기 | 신호 중계 칩(retimer). 개수는 TBD | 4개까지 | 부품이 늘어남 |
| 폭 바꾸기 | x16·x8·x4. x2는 축소 동작 | x2도 정식 폭 | 데이터 상자(flit) 하나를 모으는 시간이 길어짐 |
| 더 달기 | 메모리 확장 장치의 MH-SLD만 | Bundled Port | 레인, 새 드라이버, 고르지 않은 분배 |

4.0의 기능은 CXL 컨소시엄이 공개한 백서, 웨비나 자료, Q&A를 근거로 적고, 쪽과 질문 번호를 함께 밝힙니다. 128 GT/s 링크나 Bundled Port를 단 장비에서 잰 값은 이 글에 없습니다. 대역폭과 분산은 계산이고, 레지스터를 읽는 부분만 QEMU에서 실행했습니다. 계산은 Python 3.9 이상의 표준 라이브러리만 씁니다. GB/s는 초당 10⁹ byte입니다.

## 먼저 지금 링크가 정말 모자란지 계산합니다

x16 128 GT/s의 256 GB/s는 상자까지 포함한 바이트 수입니다. [Ch 9](/blog/embedded/hardware/cxl/chapter09-flit-format)에서 자세히 다루듯, CXL은 데이터를 flit이라는 고정 크기 상자에 담고 상자에는 헤더와 검사 값이 함께 들어갑니다. 그래서 필요한 데이터양을 링크 전송률과 바로 비교하면 안 되고, 상자 수로 바꿔 비교해야 합니다.

다음 프로그램이 그 일을 합니다. `flits()`가 방향마다 필요한 상자 수를 세고, `busy()`가 더 바쁜 방향이 전송률의 몇 %를 쓰는지 구합니다. 상자 하나에는 칸이 15개 있고 데이터는 14칸에만 담깁니다. 읽기 요청은 한 칸, 쓰기는 헤더 한 칸과 데이터 네 칸을 씁니다. 응답 헤더는 한 칸에 3개, 데이터를 싣지 못하는 첫 칸에는 2개가 들어간다고 놓았고, 그래서 첫 칸은 `2 / 3`칸 몫을 합니다. 3.375는 데이터가 84.4%일 때 상자 하나에 든 64 B의 수입니다.

| 부분 | 성격 |
|---|---|
| flit 크기 256 B, 데이터 칸의 수, 128 GT/s도 같은 형식을 쓴다는 점 | 공개 자료([해설 논문](https://arxiv.org/abs/2306.11227) 5.1절, CXL 4.0 백서) |
| 헤더가 한 칸에 3개, 첫 칸에 2개 | 가정. 해설 논문 Table 4의 읽기 대역폭과 맞음([Ch 9](/blog/embedded/hardware/cxl/chapter09-flit-format)) |
| 읽기 하나에 답이 하나일 때의 데이터 비율. 읽기만 84.4%, 쓰기만 75.0%, 반반 62.5% | [Ch 9](/blog/embedded/hardware/cxl/chapter09-flit-format)의 계산. 프로그램이 시작할 때 맞는지 검사 |
| 빈칸, 재전송, CXL.io 트래픽, 장치가 사본을 거두는 `BISnp`·`BIRsp`가 없음 | 가정. 실제 값은 더 나쁨 |
| host가 장치 메모리를 읽고 쓰는 CXL.mem 트래픽 | 가정. 장치가 host 메모리에 접근하는 트래픽은 메시지가 달라 이 계산에 넣지 않음 |
| 링크가 여럿이면 요청이 똑같이 나뉨 | 가정. 몰리는 경우는 [뒤에서](#트래픽은-고르게-나뉘는가) 계산 |
| 90%를 넘으면 `no margin` | 이 글이 정한 선 |

```python title="link_plan.py"
# link_plan.py - which CXL links carry the reads and writes an accelerator needs
FLIT, LINE = 256, 64                          # Standard 256B flit, one cache line

def flits(reads, writes, replies=2):
    """Flits per direction for this many 64-byte reads and writes, no empty slot."""
    m2s = max((reads + 5 * writes) / 15, 4 * writes / 14)     # host -> device
    headers = replies * reads + writes
    s2m = max((4 * reads + headers / 3) / (14 + 2 / 3),       # device -> host
              reads / 3.375)                                  # at most 84.4% data
    return m2s, s2m

def busy(read, write, links, width, gts, replies=2):
    """Share of the raw rate used in the busier direction. read, write in GB/s."""
    raw = links * width * gts / 8                             # GB/s, one direction
    return max(flits(read, write, replies)) * FLIT / LINE / raw

def verdict(share):
    return "too small" if share > 1 else "no margin" if share > 0.9 else "fits"

def show(read, write, *config):
    links, width, gts = config
    share = busy(read, write, *config)
    print(f"  {links} link x{width:<2} {gts:3} GT/s  {links * width:2} lanes  "
          f"raw {links * width * gts // 8:3} GB/s  busy {share:4.0%}  {verdict(share)}")

if __name__ == "__main__":
    # Chapter 9, one reply per read: 84.4% data for reads only, 75.0% for writes only,
    # 62.5% each at 1:1
    for r, w, want in ((1, 0, .84375), (0, 1, .75), (1, 1, .625)):
        assert abs(max(r, w) * LINE / (max(flits(r, w, replies=1)) * FLIT) - want) < 1e-9

    print("today: read 80 + write 30 GB/s")
    show(80, 30, 1, 16, 64)

    print("next: read 160 + write 60 GB/s")
    for config in ((1, 16, 64), (1, 16, 128), (2, 16, 64), (2, 8, 128),
                   (3, 16, 64), (2, 16, 128)):
        show(160, 60, *config)

    print("same 220 GB/s in total, one x16 128 GT/s link")
    for read, write in ((220, 0), (160, 60), (110, 110), (60, 160), (0, 220)):
        share = busy(read, write, 1, 16, 128)
        print(f"  read {read:3} + write {write:3}  busy {share:4.0%}  {verdict(share)}")
    share = busy(160, 60, 1, 16, 128, replies=1)
    print(f"  read 160 + write  60  busy {share:4.0%}  {verdict(share)}, one reply per read")

    print("16 lanes split into eight x2 links")
    for gts in (64, 128):
        print(f"  {gts:3} GT/s  read {2 * gts / 8 * .84375:4.1f} GB/s each, "
              f"{FLIT * 8 / (2 * gts):4.1f} ns to collect a flit")
```

```bash
python3 link_plan.py
```

출력의 앞부분은 지금 구성과 다음 제품의 후보입니다.

```text
today: read 80 + write 30 GB/s
  1 link x16  64 GT/s  16 lanes  raw 128 GB/s  busy  82%  fits
next: read 160 + write 60 GB/s
  1 link x16  64 GT/s  16 lanes  raw 128 GB/s  busy 163%  too small
  1 link x16 128 GT/s  16 lanes  raw 256 GB/s  busy  82%  fits
  2 link x16  64 GT/s  32 lanes  raw 256 GB/s  busy  82%  fits
  2 link x8  128 GT/s  16 lanes  raw 256 GB/s  busy  82%  fits
  3 link x16  64 GT/s  48 lanes  raw 384 GB/s  busy  54%  fits
  2 link x16 128 GT/s  32 lanes  raw 512 GB/s  busy  41%  fits
```

지금 링크는 이미 82%를 쓰고 있어 두 배를 실을 수 없습니다. 256 GB/s인 세 후보는 모두 82%로 같습니다. 이 계산에서 중요한 것은 레인 수와 속도의 곱뿐이기 때문입니다. **레인 16개로 끝내려면 128 GT/s가 필요하고, 레인을 32개 쓸 수 있다면 64 GT/s로도 됩니다.** 다만 링크 둘을 가속기 하나로 다루는 일반적인 규칙은 4.0의 Bundled Port입니다. 공개 자료의 묶음 예는 128 GT/s뿐이므로, 64 GT/s 링크 둘을 묶는 뒤쪽 길은 이 글의 가정입니다. 장치와 host가 지원하는지 제조사에 확인합니다.

### 읽기와 쓰기의 비율이 바뀌면 답도 바뀝니다

요구를 "합쳐서 220 GB/s"로만 적으면 판단을 그르칩니다. 같은 링크에 비율만 바꿔 넣은 결과입니다.

```text
same 220 GB/s in total, one x16 128 GT/s link
  read 220 + write   0  busy 109%  too small
  read 160 + write  60  busy  82%  fits
  read 110 + write 110  busy  69%  fits
  read  60 + write 160  busy  90%  fits
  read   0 + write 220  busy 115%  too small
  read 160 + write  60  busy  76%  fits, one reply per read
```

읽기와 쓰기는 데이터가 흐르는 방향이 반대입니다. 한쪽으로 몰리면 반대 방향이 놀기 때문에 같은 220 GB/s도 x16 하나에 들어가지 않습니다. 비율을 1%씩 바꿔 보면 `fits`가 나오는 구간은 읽기가 전체의 27~80%일 때입니다. 필요한 대역폭은 읽기와 쓰기로 나누어 적어야 합니다.

마지막 줄은 가속기가 아니라 메모리 확장 카드일 때입니다. 장치가 일관성을 맡는 가속기의 메모리는 읽기 하나에 데이터 말고 `Cmp-E`라는 답이 하나 더 옵니다([Ch 3](/blog/embedded/hardware/cxl/chapter03-coherency-model)). 앞의 계산은 모두 이 답까지 센 것이고, 답이 하나뿐인 확장 카드라면 82%가 76%로 내려갑니다. 64 B보다 훨씬 작은 답 하나도 읽기가 많으면 무시할 수 없습니다.

`fits`는 계산으로 가능하다는 뜻이지 보장이 아닙니다. 공식 Q&A도 정확한 성능은 설계와 구성, 트래픽에 달려 있다고 답합니다(Q4). 읽기 160 GB/s는 256 GB/s의 62.5%이므로, 장치가 실제로 내는 효율이 그보다 낮으면 모자랍니다. 실제로 재는 방법은 [3-12](/blog/embedded/performance-engineering/part3-12-cxl-mem-latency)를 참고합니다.

## 빠르게 한다: 128 GT/s

레인을 늘릴 수 없다면 속도를 올립니다. 4.0은 PCIe 7.0을 바탕으로 최고 속도를 64 GT/s에서 128 GT/s로 올렸습니다. 상자는 바꾸지 않았습니다. 오류를 고치는 FEC(Forward Error Correction)와 손상을 찾는 CRC(Cyclic Redundancy Check)까지 3.0의 256B flit과 배치가 같습니다(백서, 웨비나 15쪽). 신호도 전압을 네 단계로 나누어 한 번에 2비트를 보내는 PAM4 그대로이고, 신호가 바뀌는 빠르기만 두 배입니다.

발표문은 이것을 "zero added latency"라고 표현합니다. 처리 단계를 새로 넣지 않았다는 뜻으로 읽어야지, 메모리를 읽는 시간이 반이 된다는 뜻은 아닙니다. 확실히 줄어드는 것은 상자 하나를 모으는 시간이고, x16에서 2 ns가 1 ns로 바뀝니다. 서버에 바로 꽂은 CXL 메모리의 지연 시간은 [3-12](/blog/embedded/performance-engineering/part3-12-cxl-mem-latency)의 측정에서 200~300 ns였으므로 1 ns는 눈에 띄지 않습니다. **128 GT/s는 대역폭을 사는 선택이지 지연 시간을 사는 선택이 아닙니다.**

### 대가는 배선의 길이입니다

기판의 배선은 신호가 빨리 바뀔수록 더 많이 깎습니다. 그 이유는 [PCIe Ch 9](/blog/embedded/hardware/pcie/chapter09-physical-layer)에서 계산해 봤습니다. 공식 Q&A에 따르면 허용하는 손실은 64 GT/s와 128 GT/s가 모두 -36 dB입니다. 깎이는 정도는 커졌는데 허용치는 그대로이므로, 같은 기판 재료라면 갈 수 있는 거리가 짧아집니다. 64 GT/s에서 여유 없이 동작하던 보드라면 128 GT/s 카드로 바꿔 꽂아도 그 속도로 올라오지 않을 수 있습니다.

모자란 거리는 retimer로 잇습니다. retimer는 약해진 신호를 받아 새로 만들어 보내는 중계 칩입니다. 양쪽 구간이 각각 독립된 배선처럼 동작하므로 손실도 구간마다 새로 셉니다. 광케이블 연결도 retimer를 거쳐 만듭니다(Q&A Q1). 4.0은 CXL 3.0보다 멀리 갈 수 있도록 retimer를 네 개까지 지원합니다(백서).

### FBER와 FIT은 다른 숫자입니다

자료를 읽다 보면 신뢰성 수치 두 개가 나옵니다. FBER(First Bit Error Rate)는 배선에서 오류가 새로 시작되는 비율이고([Ch 9](/blog/embedded/hardware/cxl/chapter09-flit-format)은 해설 논문을 따라 first burst error rate로 풉니다), 두 속도 모두 10⁻⁶ 미만입니다(Q&A Q1). FIT(Failure in Time)은 10억 시간 동안의 고장 횟수입니다. 백서는 128 GT/s 링크에서 10⁻³보다 낮다고 적지만, 이 값은 flit 형식에 따라 다릅니다. 컨소시엄의 웨비나 자료는 Standard 256B를 5×10⁻⁸, 지연 시간을 줄인 Latency-Optimized를 0.026으로 적습니다.

둘은 재는 자리가 다릅니다. FBER는 고치기 전의 오류이고, FIT은 FEC와 CRC, 재전송을 다 거치고도 남은 고장입니다. 비율이 같아도 128 GT/s는 비트를 두 배로 보내므로, 고쳐야 할 오류는 초당 두 배로 생깁니다. x16이라면 한계값에서 약 0.5 µs에 한 번입니다. 그래서 정정 오류가 자주 난다는 것만으로 고장이 가깝다고 볼 수 없습니다. 고친 뒤에 남는 양은 FEC와 재전송이 정하므로 FBER만으로 FIT을 계산할 수도 없습니다.

## 폭을 바꾼다: x2는 늘리는 길이 아니라 나누는 길

폭을 늘려서 풀 수는 없습니다. CXL 링크의 가장 넓은 폭은 여전히 x16입니다. 4.0이 바꾼 것은 반대쪽 끝입니다. CXL 3.0에서 x2는 정식 폭이 아니라 축소 동작(degraded mode)으로만 허용됐는데([해설 논문](https://arxiv.org/abs/2306.11227) 3절), 4.0은 x2를 정식 폭(native x2 width)으로 받아들였습니다. 백서는 플랫폼 하나에 더 많은 장치를 붙이려는 것이라고 이유를 답니다.

프로그램의 마지막 출력은 레인 16개를 여덟 장치에 나눈 경우입니다.

```text
16 lanes split into eight x2 links
   64 GT/s  read 13.5 GB/s each, 16.0 ns to collect a flit
  128 GT/s  read 27.0 GB/s each,  8.0 ns to collect a flit
```

폭과 속도로 정해지는 전송률은 다음과 같습니다.

| 한 방향 전송률 | x2 | x4 | x8 | x16 |
|---|---|---|---|---|
| 32 GT/s (CXL 1.1·2.0) | 축소 동작 | 16 GB/s | 32 GB/s | 64 GB/s |
| 64 GT/s (3.x) | 축소 동작 | 32 GB/s | 64 GB/s | 128 GB/s |
| 128 GT/s (4.0) | 32 GB/s | 64 GB/s | 128 GB/s | 256 GB/s |

32 GT/s 줄은 부호화로 줄어드는 1.5%를 빼지 않은 값입니다. 세대별 날짜와 기능은 [Ch 1](/blog/embedded/hardware/cxl/chapter01-cxl-position)에 있습니다. 128 GT/s x2는 32 GB/s로, 64 GT/s x4나 32 GT/s x8과 같습니다. 예전에 레인 8개를 쓰던 장치가 2개로 들어가므로, 같은 레인 수로 장치를 네 배 붙입니다. 메모리 확장 카드를 여러 장 꽂는 서버에 맞는 선택입니다.

대신 레인이 적어 상자 하나를 모으는 데 8 ns가 걸립니다. x16의 1 ns보다 길고, 64 GT/s x4와는 같습니다. 가속기 하나를 빠르게 하려는 처음의 문제에는 도움이 되지 않습니다.

## 링크를 더 단다: Bundled Port

128 GT/s x16으로도 모자라거나 128 GT/s를 쓸 수 없다면 링크를 더 답니다. 그러려면 "이 링크들이 한 가속기의 것이니 함께 다루라"는 약속이 필요합니다. 메모리 확장 장치에는 앞서 MH-SLD(Multi-Headed SLD)가 있었지만 가속기에는 쓸 수 없었습니다(웨비나 16쪽). Bundled Port가 그 자리를 채웁니다. 먼저 이름 셋만 정합니다. root port는 host 쪽 포트이고, endpoint는 링크 끝에 있는 장치입니다. 묶음 안의 포트는 각각 endpoint 하나로 보이는데, 이것을 SLD-B라고 부릅니다.

아래는 백서 Figure 1의 구성으로, 128 GT/s x16 셋을 묶어 한 방향 768 GB/s, 양방향 1.536 TB/s를 만듭니다. 같은 가속기를 오른쪽 두 상자가 다르게 보는 점을 봅니다.

![host의 root port 셋과 가속기의 포트 셋이 각각 256 GB/s 링크로 이어진 그림. 가속기 쪽은 온전한 SLD-B 하나와 Streamlined SLD-B 둘이고, 열거 소프트웨어는 endpoint 셋을, 전용 드라이버는 가속기 하나를 본다](/images/blog/cxl/diagrams/ch05-bundle.svg)

SLD(Single Logical Device)는 [Ch 2](/blog/embedded/hardware/cxl/chapter02-system-architecture)에서 본, 포트 하나에 논리 장치 하나가 보이는 보통 장치이고, SLD-B는 묶음에 속한 SLD입니다. 이런 장치 전체를 BPD(Bundled Port Device)라고 합니다.

포트가 하나의 넓은 링크로 합쳐지는 것은 아닙니다. 포트마다 독립된 링크이고, flit 하나를 여러 포트로 쪼개지 않습니다(Q&A Q10). 전력 관리와 reset도 포트마다 따로 합니다(웨비나 20쪽). 백서는 이 방식의 이점을 칩 설계에서 찾습니다. 내부 데이터 경로를 넓히거나 클록을 올리는 대신, 이미 만든 포트 회로를 한 벌 더 놓으면 대역폭이 두 배가 됩니다.

### 누가 쓸 수 있나

대상은 가속기입니다. 웨비나 자료는 Type 1, Type 2와 함께 Type 3 가속기를 듭니다(16쪽). 메모리 확장 카드에는 이 기능이 없어도 됩니다. 카드 여러 장에 주소를 번갈아 배치하면 비슷한 이득을 얻기 때문입니다(Q&A Q9). root port에 바로 꽂는 대신 switch를 거쳐 연결할 수도 있고(웨비나 18~19쪽), 장치 하나가 묶음을 여러 개 가질 수도 있습니다(17쪽).

백서에는 포트를 묶으면 "multi-host 환경"의 처리량이 좋아진다는 문장이 있습니다. 하지만 한 장치를 여러 host에 나눠 주는 Multi-Headed Device까지 묶음을 넓힐 계획은, Q&A가 나온 2026년 1월에는 없었습니다(Q7).

### Streamlined Port는 무엇을 덜어 냈나

포트를 세 벌 넣으면 회로도 세 벌이 듭니다. 그런데 옛 방식과의 호환은 한 벌이면 충분합니다. 그래서 나머지 포트에서 옛 기능을 덜어 낸 것이 Streamlined Port입니다. 두 가지를 덜어 냅니다.

- **옛 형식.** 256B flit만 쓰고 68B flit은 지원하지 않습니다(웨비나 17쪽).
- **CXL.io의 일부 대역폭.** Streamlined Port는 순서를 덜 따지는 UIO(Unordered I/O)에 맞춰 만듭니다. 기본 채널인 VC0(Virtual Channel 0)로 가는 나머지 트래픽은 최고 성능이 나오지 않을 수 있습니다(웨비나 17쪽). 평범한 DMA(Direct Memory Access) 읽기와 쓰기가 여기에 해당합니다.

묶음에는 온전한 포트가 하나 이상 있어야 합니다. 68B flit만 쓰는 구형 host에 꽂아도 그 포트로 동작하게 하려는 규칙입니다(백서). Streamlined Port는 몇 개든 더할 수 있습니다(웨비나 17쪽). 메모리 정보를 담은 CDAT는 포트마다 따로 내놓고, 장치의 HDM 용량은 SLD-B들의 용량을 더한 값입니다. 보안 기능인 TSP와 IDE의 제어는 포트 하나로 모읍니다(웨비나 20쪽).

### 소프트웨어와 장치가 떠맡는 일

백서는 묶음을 "시스템이 장치 하나로 본다"고 소개하지만, 꽂는 것만으로 그렇게 되지는 않습니다. 버스를 훑어 장치를 찾는 열거(enumeration) 소프트웨어에는 endpoint 여러 개가 따로 보이고, 이들을 가속기 하나로 다루는 것은 전용 드라이버입니다(Q&A Q6). 묶음을 모르는 드라이버가 포트 하나만 잡는 일을 막으려고, 이런 장치는 대개 다른 Device ID를 씁니다(웨비나 17쪽).

| 떠맡는 쪽 | 할 일 | 근거 |
|---|---|---|
| 드라이버 | endpoint 여러 개를 가속기 하나로 관리 | Q&A Q6 |
| 드라이버 | 주소를 포트마다 번갈아 맡기는 등 묶음을 활용하도록 설정 | 웨비나 17쪽 |
| 시스템 소프트웨어 | 포트마다 다른 IOMMU(장치가 쓰는 주소를 실제 메모리 주소로 바꾸는 회로)를 거치면, 모두 같은 변환을 보게 설정 | 웨비나 17쪽 |
| 장치 | 자기가 시작하는 트래픽을 모든 포트에 나누어 보냄 | Q&A Q6 |

셋째 줄은 틀리면 증상이 고약합니다. 장치는 한 포트로 주소 변환을 요청해 받은 실제 주소를 다른 포트에서 쓸 수 있습니다. 두 포트의 IOMMU가 서로 다른 변환을 갖고 있으면 한쪽에서 옳은 주소가 다른 쪽에서는 틀린 주소가 됩니다.

## 트래픽은 고르게 나뉘는가

링크가 네 개라고 네 배 빨라지는 것은 아닙니다. 계산대 네 개를 열어도 손님이 한 줄로 몰리면 계산대 하나와 같습니다. 누가 줄을 정하는지는 방향에 따라 다릅니다.

- **장치가 host 메모리에 접근할 때**는 장치가 포트를 고릅니다. 장치는 트래픽을 모든 포트에 뿌리고, 드라이버가 힌트를 줄 수 있습니다(Q&A Q6).
- **host가 장치 메모리에 접근할 때**는 주소가 포트를 정합니다. 연속한 주소를 일정한 크기로 잘라 포트에 번갈아 배정하는 interleave입니다. 웨비나 자료는 BPD의 포트들 사이에서 하는 interleave를 새 소프트웨어가 필요한 예로 듭니다(17쪽). 자르는 크기는 256 B부터 16 KB까지 2의 거듭제곱입니다([Linux `cxl.h`](https://github.com/torvalds/linux/blob/v7.4-rc7/drivers/cxl/cxl.h)).

뒤의 경우에는 같은 간격으로 건너뛰는 접근이 문제가 됩니다. 행렬의 한 열을 읽거나 구조체 배열에서 필드 하나만 읽으면 이런 접근이 나옵니다. 포트 넷을 256 B씩 돌리면 1024 B 간격의 접근은 매번 같은 포트에 떨어집니다.

![256 B 조각을 포트 0부터 3까지 번갈아 맡긴 주소 띠. 1024 B 간격의 접근은 모두 포트 0에 떨어지고, 768 B 간격의 접근은 0, 3, 2, 1 순서로 네 포트에 고르게 나뉜다](/images/blog/cxl/diagrams/ch05-stride.svg)

다음 프로그램은 접근 간격을 바꾸며 묶음이 포트 하나의 몇 배로 빨라지는지 셉니다. 가장 바쁜 포트가 끝나야 일이 끝난다고 보고, `전체 요청 수 ÷ 가장 바쁜 포트의 요청 수`를 냅니다. 주소를 포트로 바꾸는 `modulo()`는 차례대로 돌리는 기본 계산이고, `xor()`는 주소의 여러 비트를 섞는 방식의 모형입니다. Linux는 펌웨어가 주소 창마다 적은 값에서 둘 가운데 하나를 고르며, XOR라면 어느 비트를 섞을지도 펌웨어의 표에서 읽습니다([`acpi.c`](https://github.com/torvalds/linux/blob/v7.4-rc7/drivers/cxl/acpi.c#L164-L167)). 요청은 얼마든지 동시에 보낼 수 있다고 놓았습니다.

```python title="bundle_spread.py"
# bundle_spread.py - do addresses spread evenly over the ports of a bundle?
from collections import Counter
from math import gcd

def modulo(addr, chunk, ports):
    """Standard modulo arithmetic: the ports take turns, one chunk each."""
    return addr // chunk % ports

def xor(addr, chunk, ports=4):
    """Model of an XOR map for 4 ports: each result bit mixes many address bits."""
    n = addr // chunk
    return sum(bin(n & mask).count("1") % 2 << bit
               for bit, mask in enumerate((0x155555, 0x2AAAAA)))

def gain(addrs, chunk, ports, pick=modulo):
    """Speed-up over one port. The port with the most requests finishes last."""
    count = Counter(pick(a, chunk, ports) for a in addrs)
    return sum(count.values()) / max(count.values())

def walk(stride, n=3072):
    return range(0, n * stride, stride)

if __name__ == "__main__":
    print(f"{'stride':>8}  {'4 ports':>7}  {'4 ports':>7}  {'4 ports':>7}  {'3 ports':>7}")
    print(f"{'':8}  {'256 B':>7}  {'4 KB':>7}  {'XOR':>7}  {'256 B':>7}")
    for stride in (64, 512, 768, 1024, 1280, 4096, 16384):
        a = walk(stride)
        print(f"{stride:6} B  {gain(a, 256, 4):7.1f}  {gain(a, 4096, 4):7.1f}  "
              f"{gain(a, 256, 4, xor):7.1f}  {gain(a, 256, 3):7.1f}")

    # Rule: a stride of k chunks reaches ports / gcd(k, ports) ports.
    for ports in (2, 3, 4, 6, 8, 12, 16):
        for k in range(1, 65):
            assert gain(walk(256 * k), 256, ports) == ports // gcd(k, ports)

    print("one 4 KB block over 4 ports")
    for chunk in (256, 1024, 4096):
        print(f"  {chunk:4} B chunks: ports used = {gain(range(0, 4096, 64), chunk, 4):.0f}")

    print("4 ports, trouble on one         equal split  split by speed")
    for name, speed in (("all at full speed", (1, 1, 1, 1)),
                        ("one at half speed", (1, 1, 1, .5)),
                        ("one at quarter speed", (1, 1, 1, .25))):
        equal, by_speed = len(speed) * min(speed), sum(speed)
        assert equal <= by_speed
        print(f"  {name:28}  {equal:11.2f}  {by_speed:14.2f}")
    a = walk(64)
    lost = sum(modulo(x, 256, 4) == 3 for x in a) / len(a)
    print(f"  one link down: {lost:.0%} of the addresses had only that path")
```

```bash
python3 bundle_spread.py
```

```text
  stride  4 ports  4 ports  4 ports  3 ports
            256 B     4 KB      XOR    256 B
    64 B      4.0      4.0      4.0      3.0
   512 B      2.0      4.0      4.0      3.0
   768 B      4.0      4.0      3.1      1.0
  1024 B      1.0      4.0      4.0      3.0
  1280 B      4.0      4.0      2.7      3.0
  4096 B      1.0      4.0      4.0      3.0
 16384 B      1.0      1.0      4.0      3.0
one 4 KB block over 4 ports
   256 B chunks: ports used = 4
  1024 B chunks: ports used = 4
  4096 B chunks: ports used = 1
```

값은 포트 하나보다 몇 배 빠른지이고, 열은 포트 수와 조각 크기입니다. `XOR` 열도 조각은 256 B입니다. 64 B 간격은 연속으로 읽는 경우라 모두 고릅니다. 둘째 줄의 512 B 간격은 네 포트 가운데 둘만 쓰고, 1024 B와 4096 B 간격은 하나만 씁니다. 묶음을 네 배로 달고도 한 배입니다. 간격이 조각 `k`개이고 포트가 `N`개일 때 쓰이는 포트는 `N ÷ gcd(k, N)`개입니다. `gcd`는 최대공약수입니다. 프로그램은 포트 2~16개와 간격 64가지에서 이 식을 검사합니다. 배열의 한 행이나 구조체가 2의 거듭제곱 크기이면 걸리기 쉽습니다.

피하는 방법은 셋이고, 저마다 약한 곳이 있습니다.

- **조각을 키웁니다.** 4 KB 조각이면 4096 B 간격까지 고르게 나뉩니다. 대신 4 KB 한 덩어리를 읽을 때는 포트 하나만 씁니다. 순서대로 읽는 빠르기도 동시 요청 수에 기댑니다. 64 B 요청을 32개씩만 띄우는 장치라면 32개가 모두 한 조각에 들어가 4배가 아니라 한 배입니다. 장치가 4 KB 조각을 지원하는지도 봅니다. 장치의 레지스터에는 주소 비트 11:8과 14:12를 지원하는지가 따로 적혀 있어, Linux는 지원하지 않는 비트가 필요한 조각 크기를 거절합니다([`hdm.c`](https://github.com/torvalds/linux/blob/v7.4-rc7/drivers/cxl/core/hdm.c#L84-L87), [`region.c`](https://github.com/torvalds/linux/blob/v7.4-rc7/drivers/cxl/core/region.c#L1396-L1437)).
- **XOR로 섞습니다.** 2의 거듭제곱 간격이 모두 풀립니다. 이 모형에서는 768 B와 1280 B 간격이 3.1배와 2.7배로 내려갔습니다. 약한 간격은 자리를 옮겼을 뿐이지만 덜 나쁩니다. 256 B부터 64 KB까지 256 B씩 늘린 간격 256가지로 3,072번씩 접근하게 하면, `modulo()`는 한 배까지 떨어지고 이 모형은 가장 나쁠 때 2.1배입니다. 실제 host가 섞는 비트는 다르므로 이 숫자를 장비에 적용하지는 않습니다. 쓸 수 있는 자리도 정해져 있습니다. Linux에서 XOR는 host bridge를 고르는 주소 창에만 적용되고, host bridge가 하나뿐인 창에는 섞을 비트가 없습니다([`acpi.c`](https://github.com/torvalds/linux/blob/v7.4-rc7/drivers/cxl/acpi.c#L76-L88)). 포트 넷이 host bridge 하나 아래에 있으면 이 방법을 쓸 수 없습니다.
- **포트를 셋으로 합니다.** 2의 거듭제곱 간격에 강하고 768 B 간격에 약합니다.

포트 셋에는 배치 조건이 있습니다. host bridge는 CPU 안에서 root port 몇 개를 거느리는 상위 연결점입니다. Linux 드라이버에서 3등분은 host bridge들 사이에서만 할 수 있어, 세 포트가 서로 다른 host bridge 아래에 있어야 합니다. host bridge 하나 아래의 root port 수가 2의 거듭제곱이 아니면 드라이버가 구성을 거절합니다([`region.c`](https://github.com/torvalds/linux/blob/v7.4-rc7/drivers/cxl/core/region.c#L1461-L1465)). 백서 그림의 포트 셋은 장치가 시작하는 트래픽에는 문제없지만, host가 장치 메모리를 고르게 읽게 하려면 보드의 연결부터 확인해야 합니다.

### 포트 하나가 느려지거나 끊기면

포트마다 독립된 링크이므로, 하나만 느리게 올라왔을 때 묶음 전체가 얼마나 느려지는지도 계산해 둡니다. 128 GT/s 묶음에서 한 포트만 64 GT/s로 잡혔다고 놓은 것이 출력의 셋째 부분에서 `one at half speed`입니다.

```text
4 ports, trouble on one         equal split  split by speed
  all at full speed                    4.00            4.00
  one at half speed                    2.00            3.50
  one at quarter speed                 1.00            3.25
  one link down: 25% of the addresses had only that path
```

주소로 똑같이 나누면(`equal split`) 가장 느린 포트가 전체를 정합니다. 넷 중 하나가 반속이면 3.5배가 아니라 2배입니다. 반속 포트 하나가 정상 포트 두 개만큼을 없앤 셈입니다. 장치가 빠르기에 맞춰 나눌 수 있는 트래픽이라면(`split by speed`) 3.5배에 가까워집니다.

링크가 아예 끊기면 성능이 아니라 정확성의 문제가 됩니다. 주소의 25%는 갈 길이 그 포트뿐입니다. 공개된 백서, 웨비나 자료, Q&A에는 남은 포트로 길을 자동으로 바꾼다는 설명이 없습니다. 확인되는 것은 다음과 같습니다.

- 링크가 끊겨 장치가 답하지 않을 때는 CXL Isolation이 맡습니다. 닿을 수 없는 주소의 읽기에 '이 데이터는 믿지 말라'는 표시(poison)를 붙여 답하도록 설정할 수 있습니다([CXL 프로그래밍 모델 논문](https://arxiv.org/abs/2407.16300) 3.5절). root port의 지원과 소프트웨어 변경이 필요하고, 복구가 보장되지도 않습니다([컨소시엄의 2023년 튜토리얼](https://computeexpresslink.org/wp-content/uploads/2023/12/CXL_FMS-2023-Tutorial_FINAL.pdf) 60쪽).
- hot reset은 링크마다 따로 받습니다(웨비나 20쪽).
- CXL Reset과 캐시 끄기는 묶음 전체에 걸립니다. 제어 비트는 묶음에서 SLD-B 하나에만 있습니다(웨비나 20쪽).

따라서 묶음을 이중화로 계산하지 않습니다. 링크가 하나 끊겨도 버텨야 한다면, 드라이버가 장치를 멈추고 남은 포트로 주소를 다시 배치하는 절차를 따로 만들어야 합니다. 그 뒤의 대역폭은 `link_plan.py`에 링크 수를 하나 줄여 넣으면 나옵니다. 64 GT/s 묶음을 쓸 수 있다고 놓고, 64 GT/s 묶음을 쓸 수 있다고 놓고, 앞의 요구를 64 GT/s x16 셋으로 채웠다면 54%이고, 둘만 남아도 82%라 고르게 나뉘기만 하면 버팁니다. 둘로 채웠다면 하나가 끊기는 순간 모자랍니다.

## 내 시스템에 4.0이 필요한가

지금까지의 판단을 순서대로 모았습니다. 위에서부터 읽고 처음 맞는 줄에서 멈춥니다. `busy`는 `link_plan.py`에 자기 숫자를 넣어 구한 값입니다. 프로그램은 256B flit만 계산하므로 64 GT/s와 128 GT/s 링크에만 씁니다.

| 상황 | 고를 것 | 4.0이 필요한가 |
|---|---|---|
| 지금 링크의 `busy`가 낮은데 느림 | 링크가 원인이 아님. 지연 시간과 동시 요청 수부터 확인 | 아니요 |
| 64 GT/s x16 하나로 `fits` | 64 GT/s | 아니요 |
| 메모리 확장이 목적이고 레인이 남음 | 카드를 더 꽂고 interleave | 아니요 |
| 작은 장치를 많이 붙여야 하는데 레인이 모자람 | 128 GT/s x2 | 예 |
| 가속기 하나, 배선이 길어 128 GT/s가 어렵고 레인 32개를 쓸 수 있음 | 64 GT/s x16 둘을 Bundled Port로 묶음. 64 GT/s 묶음을 지원하는지 제조사에 확인 | 예 |
| 가속기 하나, 128 GT/s x16 하나로 `fits` | 128 GT/s. 배선이 길면 retimer 비용을 더함 | 예 |
| 가속기 하나, 128 GT/s x16이 `no margin` | 실제 읽기·쓰기 비율로 다시 계산하고 장치의 측정값을 확인. 효율이 모자라면 Bundled Port | 예 |
| 가속기 하나, 128 GT/s x16도 `too small` | Bundled Port. 전용 드라이버와 접근 간격을 함께 확인 | 예 |

가속기 세 줄의 경계는 읽기와 쓰기의 비율에 따라 움직입니다. 처음의 가속기는 82%로 128 GT/s x16 하나에 들어가지만, 같은 220 GB/s가 모두 읽기라면 `too small`입니다. 대역폭과 별개로 4.0을 고를 이유가 하나 더 있습니다.

## 속도와 따로 고른다: 부팅 때의 메모리 정비

DRAM의 한 행이 약해졌다는 것을 운영 중에 알았다고 합시다. PPR(Post Package Repair)은 불량 행을 예비 행으로 바꾸는 수리이고, 두 종류가 있습니다.

- **sPPR**(soft PPR)은 빠르지만 전원을 껐다 켜면 풀립니다. 수리하는 동안 데이터를 지키고 요청에도 답하는 장치라면 운영 중에도 합니다.
- **hPPR**(hard PPR)은 영구적입니다. 대신 장치를 reset해야 수리가 반영됩니다.

두 설명은 [컨소시엄의 RAS 백서](https://computeexpresslink.org/wp-content/uploads/2024/08/An-Overview-of-RAS-for-Compute-Express-Link-3.1-Whitepaper.pdf)와 [Linux 문서](https://github.com/torvalds/linux/blob/v7.4-rc7/Documentation/edac/memory_repair.rst)를 따랐습니다. Linux 문서는 데이터를 지키지 못하는 수리라면 운영 중에 하지 말라고 적습니다.

PPR 자체는 CXL 3.0부터 있었습니다. 4.0이 더한 것은 시점입니다. host가 부팅 때의 PPR을 요청할 수 있고, 그 설정은 reset을 거쳐도 남는 비트에 저장됩니다(웨비나 21쪽). 운영 중에 불량을 발견한 host가 이 비트를 켜 두면, 장치가 다음 부팅에서 스스로 수리합니다. 백서의 표현대로 고객의 작업을 올리기 전에 정비를 끝내는 셈입니다.

memory sparing도 같은 방향으로 바뀌었습니다. sparing은 캐시 라인, 행, bank, rank 단위로 예비 영역을 끼워 넣는 수리로, CXL 3.1에서 들어왔습니다(RAS 백서). 4.0에서는 부팅 때 할 수 있고, 다음 부팅으로 미룰 수도 있습니다(웨비나 21쪽).

오류를 찾는 쪽도 촘촘해졌습니다. patrol scrub은 장치가 메모리 전체를 천천히 훑으며 오류를 고치는 순찰입니다. 이때 찾은 정정 오류, 곧 CVME(Corrected Volatile Memory Error)를 따로 세는 기능은 3.1에도 있었습니다(RAS 백서). 4.0에서는 세는 단위를 조절할 수 있고, 순찰 주기에 맞춰 기록을 남길 수 있습니다(웨비나 21쪽). 오류 기록과 카운터를 읽는 방법은 [Ch 15](/blog/embedded/hardware/cxl/chapter15-ras-performance)에서 다룹니다.

이 기능들은 링크 속도와 묶이지 않습니다. 필요하다면 128 GT/s인지가 아니라 부팅 때의 PPR과 sparing을 host가 요청할 수 있는지를 구매 조건에 적습니다. Linux v7.4-rc7의 드라이버는 PPR 명령의 플래그를 언제나 0으로 채웁니다([`edac.c`](https://github.com/torvalds/linux/blob/v7.4-rc7/drivers/cxl/core/edac.c#L1822)).

## 내 시스템에서 어디까지 볼 수 있나

장비를 받았다면 링크가 정말 그 속도와 폭으로 올라왔는지 확인합니다. 평소 쓰던 sysfs 파일은 128 GT/s에서 믿을 수 없습니다.

| 알고 싶은 것 | 보는 곳 | 128 GT/s 링크라면 나올 값(소스로 확인) |
|---|---|---|
| 지금 속도 | `current_link_speed` | `Unknown` |
| 최고 속도 | `max_link_speed` | `64.0 GT/s PCIe` |
| 폭 | `current_link_width`, `max_link_width` | `2`처럼 그대로 |
| 속도, `lspci -vv` | `LnkCap`, `LnkSta` | pciutils 3.13은 `unknown`, 3.15부터 `128GT/s` |

표의 값은 장비에서 본 것이 아니라 Linux와 pciutils 소스를 따라가 얻은 것입니다. 커널의 속도 표는 64 GT/s에서 끝나고 128 GT/s의 번호 8은 [`PCI_SPEED_UNKNOWN`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/probe.c#L686-L704)입니다. 최고 속도는 지원 목록에서 커널이 아는 가장 빠른 것을 고르므로 [64 GT/s로 보입니다](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/pci.h#L334-L342). v6.12와 v7.4-rc7이 같습니다. **최고 속도가 64 GT/s인데 지금 속도가 `Unknown`이면 고장이 아니라 128 GT/s일 수 있습니다.**

폭은 양쪽을 함께 봅니다. 장치의 `max_link_width`가 2이면 처음부터 x2로 만든 장치입니다. 양쪽의 최대 폭이 모두 2보다 넓은데 지금만 2이면 레인이 빠진 축소 동작이나 배선을 의심합니다.

묶음은 표준 도구로 알아볼 수 없습니다. Linux v7.4-rc7의 [capability 목록](https://github.com/torvalds/linux/blob/v7.4-rc7/include/uapi/linux/pci_regs.h#L726-L766)과 pciutils 3.15.0에는 Bundled Port나 Streamlined Port를 나타내는 항목이 없습니다. 어느 포트들이 한 묶음인지는 장치의 문서와 드라이버에서 확인합니다.

드라이버가 포트를 모두 잡았는지는 따로 봅니다. 포트마다 `lspci -k -s <BDF>`의 `Kernel driver in use`가 같은 전용 드라이버인지 확인합니다. 같은 이름이어도 한 가속기로 묶었는지는 그 드라이버의 로그와 문서로 확인해야 합니다.

다음 프로그램은 속도, 폭, flit mode, retimer 수를 설정 공간에서 직접 읽습니다. 읽기만 하므로 장치 상태를 바꾸지 않습니다. Linux에서 root로 실행해야 합니다. DVSEC(Designated Vendor-Specific Extended Capability)는 CXL이 PCIe 설정 공간에 자기 레지스터를 두는 자리입니다. 그 가운데 Flex Bus Port DVSEC이 보이는 포트만 출력하므로, 줄이 있다는 것은 CXL을 지원한다는 뜻이지 CXL로 연결됐다는 뜻이 아닙니다. 연결 여부는 [Embedded Debugging Ch 8](/blog/tools/debugging/embedded/chapter08-cxl-link-debug)의 `FBSta`로 봅니다. `made up` 줄만 나온다면 CXL 포트가 없거나, 확장 설정 공간 4096 B를 읽을 수 없거나, 이 레지스터를 설정 공간 밖(RCRB)에 두는 CXL 1.1 방식 연결입니다. 첫 줄에는 pciutils와 같은 비트 자리에 맞춰 만든 가상의 128 GT/s x2 포트를 해석해 보여 줍니다. CXL이나 Linux가 없어도 이 줄은 나옵니다.

```python title="link_report.py"
# link_report.py - speed, width and retimers of one end of a CXL link
import glob
import struct
import sys

SPEED = {1: 2.5, 2: 5, 3: 8, 4: 16, 5: 32, 6: 64, 8: 128}       # 7 is not used

def u16(cfg, at):
    return struct.unpack_from("<H", cfg, at)[0]

def u32(cfg, at):
    return struct.unpack_from("<I", cfg, at)[0]

def pcie_cap(cfg):
    at = cfg[0x34] & 0xFC
    for _ in range(48):                                         # a broken list may loop
        if at < 0x40 or cfg[at] == 0x10:                        # PCI Express capability
            break
        at = cfg[at + 1] & 0xFC
    return at if at >= 0x40 and cfg[at] == 0x10 else 0

def flex_bus(cfg):
    at = 0x100
    for _ in range(960):
        if not 0x100 <= at <= 0xFF0:
            break
        if (u16(cfg, at) == 0x23 and u16(cfg, at + 4) == 0x1E98
                and u16(cfg, at + 8) == 7):                     # DVSEC: CXL, Flex Bus Port
            return at
        at = u32(cfg, at) >> 20
    return 0

def report(cfg):
    pcie, fb = pcie_cap(cfg), flex_bus(cfg)
    cap, now, sta2 = u32(cfg, pcie + 0x0C), u16(cfg, pcie + 0x12), u16(cfg, pcie + 0x32)
    rev = u16(cfg, fb + 6) & 0xF
    return (f"port {cap >> 24}  "
            f"max {SPEED.get(cap & 0xF, '?')} GT/s x{cap >> 4 & 0x3F}  "
            f"now {SPEED.get(now & 0xF, '?')} GT/s x{now >> 4 & 0x3F}  "
            f"flit mode {sta2 >> 10 & 1}  "
            f"retimers {'2+' if sta2 & 0x80 else '1' if sta2 & 0x40 else '0'}  "
            f"Flex Bus rev {rev}")

def made_up_port():
    """Registers of an imaginary x2 128 GT/s port, number 1."""
    cfg = bytearray(4096)
    cfg[0x34], cfg[0x40] = 0x40, 0x10
    struct.pack_into("<I", cfg, 0x4C, 1 << 24 | 2 << 4 | 8)     # Link Capabilities
    struct.pack_into("<H", cfg, 0x52, 2 << 4 | 8)               # Link Status
    struct.pack_into("<H", cfg, 0x72, 1 << 10)                  # Link Status 2
    struct.pack_into("<IIH", cfg, 0x100, 0x10023, 0x20 << 20 | 2 << 16 | 0x1E98, 7)
    return cfg

if __name__ == "__main__":
    print("made up      ", report(made_up_port()))
    for path in sorted(glob.glob("/sys/bus/pci/devices/*/config")):
        with open(path, "rb") as f:
            cfg = f.read()
        if len(cfg) == 64:
            sys.exit("run as root to read the full config space")
        if len(cfg) == 4096 and pcie_cap(cfg) and flex_bus(cfg):
            print(path.split("/")[-2], "", report(cfg))
```

```bash
sudo python3 link_report.py
```

QEMU 11.2.0의 게스트(Debian 13, 커널 6.12.122)에서 실행했습니다. [Ch 12](/blog/embedded/hardware/cxl/chapter12-qemu-emulation)의 스크립트에서 `cxl-upstream`, `cxl-downstream`, `cxl-type3` 줄을 모두 빼고 다음 한 줄을 넣으면 됩니다. switch가 빠지므로 장치가 root port `0c:00.0` 바로 아래 `0d:00.0`에 나옵니다.

```bash
  -device cxl-type3,bus=rp0,volatile-memdev=vmem0,id=cxl-vmem0,sn=0x10,x-speed=64,x-width=2,x-256b-flit=on \
```


```text
made up       port 1  max 128 GT/s x2  now 128 GT/s x2  flit mode 1  retimers 0  Flex Bus rev 2
0000:0c:00.0  port 0  max 64 GT/s x32  now 64 GT/s x2  flit mode 1  retimers 0  Flex Bus rev 2
0000:0d:00.0  port 0  max 64 GT/s x2  now 64 GT/s x2  flit mode 1  retimers 0  Flex Bus rev 2
```

같은 게스트의 sysfs도 이 값과 맞습니다.

```bash
cd /sys/bus/pci/devices
grep . 0000:0[cd]:00.0/{max,current}_link_{speed,width}
```

```text
0000:0c:00.0/max_link_speed:64.0 GT/s PCIe
0000:0d:00.0/max_link_speed:64.0 GT/s PCIe
0000:0c:00.0/max_link_width:32
0000:0d:00.0/max_link_width:2
0000:0c:00.0/current_link_speed:64.0 GT/s PCIe
0000:0d:00.0/current_link_speed:64.0 GT/s PCIe
0000:0c:00.0/current_link_width:2
0000:0d:00.0/current_link_width:2
```

root port의 최대 폭은 32인데 장치가 2라서 링크가 x2로 잡혔습니다. 이런 모양이면 장치가 원래 x2입니다. `retimers`의 `2+`는 둘 이상이라는 뜻입니다. 이 레지스터로는 셋과 넷을 구분하지 못합니다.

이 게스트가 보여 주는 것은 여기까지입니다. QEMU에는 링크 트레이닝이 없고, 값은 옵션으로 준 숫자를 레지스터에 옮긴 것입니다. 속도 옵션도 11.1.3과 마찬가지로 64에서 끝나 `x-speed=128`은 거절됩니다([`qapi/common.json`](https://github.com/qemu/qemu/blob/v11.2.0/qapi/common.json#L112-L113)). 11.2.0에서는 일반 `pcie-root-port`의 옵션 이름이 `x-speed`와 `x-width`에서 `speed`와 `width`로 바뀌었습니다. `cxl-type3`과 `cxl-rp`는 `x-`가 붙은 이름 그대로이므로 예전 명령을 옮길 때 구분합니다. Bundled Port를 흉내 내는 옵션은 없습니다.

## 자주 하는 실수

### "포트 넷을 묶었으니 네 배가 나온다"

접근 간격이 `조각 크기 × 포트 수`의 배수이면 한 배입니다. 네 배가 나오지 않으면 링크 상태보다 먼저 접근 간격과 interleave 조각 크기를 곱해 봅니다. 그다음 네 포트의 속도와 폭을 하나씩 확인합니다. 주소로 똑같이 나눈 트래픽은 가장 느린 포트에 맞춰집니다.

### "Streamlined Port는 Bundled Port의 간소화 모드다"

모드가 아니라 묶음 안에 들어가는 포트의 종류입니다. 온전한 포트만으로도 묶음을 만들 수 있지만, Streamlined Port만으로는 만들 수 없습니다.

### "128 GT/s 장치여야 4.0 장치다"

속도는 4.0이 허용하는 것 가운데 하나입니다. 부팅 때의 정비는 링크 속도와 다른 기능입니다. 제품 설명에서 "CXL 4.0"만 보지 않고, 필요한 기능의 이름을 하나씩 확인합니다.

## 정리

- 대역폭 요구는 읽기와 쓰기로 나누어 적고 flit으로 환산합니다. 합계가 같은 220 GB/s도 비율에 따라 128 GT/s x16 하나에 들어가거나 들어가지 않습니다.
- 128 GT/s는 레인을 늘리지 않는 대신 배선 거리를 줄입니다. 모자란 거리는 네 개까지 쓸 수 있는 retimer로 잇습니다.
- x2는 가속기를 빠르게 하는 길이 아니라 장치를 많이 붙이는 길입니다. 128 GT/s x2는 64 GT/s x4와 전송률이 같습니다.
- Bundled Port는 독립된 링크 여럿을 드라이버가 한 가속기로 다루게 하는 약속입니다. 링크 하나가 끊겼을 때의 우회까지 해 준다고 기대하지 않습니다.
- Linux v6.12의 sysfs에서 128 GT/s 링크는 최고 `64.0 GT/s PCIe`, 현재 `Unknown`으로 보입니다.

## 다음 편

[Ch 6: CXL.io — PCIe와의 차이·DOE·DVSEC](/blog/embedded/hardware/cxl/chapter06-cxl-io)에서는 방금 읽은 DVSEC으로 들어갑니다. CXL 장치가 PCIe의 설정 공간에 자기 기능을 어떻게 적어 두는지, 큰 표는 DOE(Data Object Exchange)로 어떻게 주고받는지 봅니다.

## 관련 항목

- [Ch 2: System Architecture](/blog/embedded/hardware/cxl/chapter02-system-architecture) — SLD, MLD, Multi-Headed Device의 구분
- [Ch 9: Flit Format](/blog/embedded/hardware/cxl/chapter09-flit-format) — 데이터 비율과 상자를 모으는 시간의 계산 과정
- [Ch 8: CXL.mem](/blog/embedded/hardware/cxl/chapter08-cxl-mem) — 주소를 장치에 나누어 주는 HDM decoder
- [HBM·GDDR 심화 Ch 10: CXL.mem 프로토콜 분해](/blog/embedded/hardware/hbm/chapter10-cxl-mem-protocol) — 링크가 비어 있는데 느릴 때 볼 동시 요청 수
- [PCIe Ch 9: Physical Layer](/blog/embedded/hardware/pcie/chapter09-physical-layer) — 빨라진 신호가 배선에서 뭉개지는 이유와 느린 링크를 좁히는 스크립트
- [PCIe Ch 17: Performance](/blog/embedded/hardware/pcie/chapter17-performance) — 장치가 시작하는 DMA의 대역폭 계산

## 시리즈 자료 출처 안내

- [An Introduction to the Compute Express Link (CXL) Interconnect](https://arxiv.org/abs/2306.11227) — 3절(폭과 속도), 5.1절(256B flit), 6.3절 Table 4(대역폭)
- [CXL 3.1 RAS 백서](https://computeexpresslink.org/wp-content/uploads/2024/08/An-Overview-of-RAS-for-Compute-Express-Link-3.1-Whitepaper.pdf) — PPR, sparing, CVME 카운터
- [CXL 4.0 발표문](https://computeexpresslink.org/wp-content/uploads/2025/11/CXL_4.0-Specification-Release_FINAL_Website-Copy.pdf)(2025-11-18), [CXL 4.0 백서](https://computeexpresslink.org/wp-content/uploads/2025/11/CXL_4.0-White-Paper_FINAL.pdf), [웨비나 자료](https://computeexpresslink.org/wp-content/uploads/2025/12/CXL_4.0-Webinar_December-2025_FINAL.pdf)(2025-12-04), [공식 Q&A](https://computeexpresslink.org/blog/introducing-the-cxl-4-0-specification-webinar-qa-recap-4386/)(2026-01-15) — x2와 retimer, 신호 손실과 FBER·FIT, Bundled Port의 구성과 드라이버, 부팅 때의 정비
- Linux [v6.12 `probe.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/probe.c#L686-L742)·[v7.4-rc7 `probe.c`](https://github.com/torvalds/linux/blob/v7.4-rc7/drivers/pci/probe.c#L760-L831), [pciutils v3.15.0 `ls-caps.c`](https://github.com/pciutils/pciutils/blob/v3.15.0/ls-caps.c#L755-L776), [QEMU v11.2.0 `cxl_type3.c`](https://github.com/qemu/qemu/blob/v11.2.0/hw/mem/cxl_type3.c#L1414-L1418), [Linux v7.4-rc7 `drivers/cxl`](https://github.com/torvalds/linux/tree/v7.4-rc7/drivers/cxl) — 속도 번호, 옵션 이름, interleave가 받아들이는 구성

