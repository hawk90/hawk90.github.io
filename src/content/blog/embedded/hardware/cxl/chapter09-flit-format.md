---
title: "Ch 9: Flit Format — 68B vs 256B vs Latency-Optimized"
slug: "embedded/hardware/cxl/chapter09-flit-format"
date: 2026-05-16T09:09:00
description: "64 B 하나를 읽을 때 CXL 링크에 실제로 몇 바이트가 흐르는지, 오류가 나면 누가 무엇을 다시 보내는지를 68B·Standard 256B·Latency-Optimized 256B flit으로 계산하고 비교합니다."
series: "CXL 4.0 Internals"
seriesOrder: 9
tags: [cxl, flit, 68b-flit, 256b-flit, fec]
draft: false
topics: ["embedded", "embedded/hardware"]
---

## 한 줄 요약

> **CXL은 메시지를 flit이라는 고정 크기 상자에 담아 보냅니다.** 상자를 꽉 채워 읽으면 데이터가 81~84%를 차지하지만, 한가한 링크에서 64 B 하나만 읽으면 12.5~31%로 떨어집니다. 상자가 커진 이유는 빨라진 링크의 오류를 그 자리에서 고치기 위해서이고, 그만큼 상자가 다 올 때까지 기다려야 합니다. Latency-Optimized 형식은 읽기 대역폭을 조금 내주고 이 기다림을 반으로 줄입니다.

## 어떤 문제를 푸는가

CPU가 CXL 메모리 카드에서 캐시 라인 하나, 곧 64 B를 읽습니다. [Ch 8](/blog/embedded/hardware/cxl/chapter08-cxl-mem)에서 이 일이 메시지 두 개로 끝난다는 것을 봤습니다. host가 M2S(Master to Subordinate) 방향으로 읽기 요청을 보내고, 장치가 S2M(Subordinate to Master) 방향으로 데이터를 돌려줍니다.

그런데 링크는 메시지를 그대로 보내지 않습니다. 택배 회사가 물건 크기와 상관없이 정해진 상자만 받는 것과 같습니다. 작은 물건 하나를 부쳐도 상자 하나가 움직이고, 상자에는 송장과 완충재가 들어갑니다. 이 상자가 flit(flow control unit)입니다.

그래서 링크를 두고 세 가지를 물을 수 있습니다.

1. 64 B를 읽을 때 링크에는 실제로 몇 바이트가 흐르고, 그중 데이터는 몇 %인가?
2. 상자가 다 도착할 때까지 얼마나 기다리는가?
3. 오는 길에 상자가 손상되면 누가 무엇을 다시 보내는가?

CXL의 상자는 세 종류입니다. 같은 질문을 세 상자에 차례로 던지면 왜 셋이나 되는지가 드러납니다. 계산과 실험은 Python 3.9 이상의 표준 라이브러리만으로 돌아가고, CXL 장비는 없어도 됩니다.

바이트 배치와 수치는 CXL [해설 논문](https://arxiv.org/abs/2306.11227)과 CXL 컨소시엄이 공개한 [4.0 웨비나 자료](https://computeexpresslink.org/wp-content/uploads/2025/12/CXL_4.0-Webinar_December-2025_FINAL.pdf)를 따릅니다.

## 세 가지 상자

먼저 이름과 쓰는 곳부터 정리합니다. 속도가 다르고, 오류를 다루는 방법이 다릅니다.

| 형식 | 크기 | 쓰는 곳 |
|------|------|---------|
| 68B flit | 68 B | CXL 1.0부터. 32 GT/s까지 |
| Standard 256B flit | 256 B | CXL 3.0부터. 64 GT/s와 128 GT/s에서는 256B 형식만 사용 |
| Latency-Optimized 256B flit | 256 B | CXL 3.0부터. 256B를 지원하는 장치의 선택 기능 |

GT/s는 레인 하나가 초당 옮기는 비트 수입니다. 32 GT/s면 초당 320억 비트입니다. 셋째 형식은 이제부터 LOpt라고 줄여 부릅니다. 해설 논문은 LO라고 씁니다.

PCIe의 전통적인 전송 단위인 TLP(Transaction Layer Packet)는 내용에 따라 길이가 달라집니다. flit은 언제나 같은 길이입니다. 길이가 같으면 받는 쪽은 어느 바이트가 데이터이고 어느 바이트가 검사 값인지 위치만으로 압니다. 뒤에서 볼 오류 정정 부호도 정해진 길이의 묶음에 대해 계산합니다.

상자를 크게 바꾼 계기는 속도입니다. 64 GT/s부터는 신호의 전압을 두 단계가 아니라 네 단계로 나누는 PAM4 방식을 씁니다. 한 번에 2비트를 보내는 대신 단계 사이가 좁아져 오류가 훨씬 자주 납니다. 얼마나 자주 나는지는 오류를 다루는 절에서 계산합니다.

## 바이트는 어디에 놓이나

세 상자를 16 B 폭으로 접어 그리면 다음과 같습니다. 괄호와 이름 옆의 숫자는 바이트 수이고, 작은 칸의 폭은 글자를 넣으려고 넓혔습니다. `S8 2`는 slot 8의 나머지 2 B입니다.

![68B flit은 구분 표시 2 B, 16 B slot 4개, CRC 2 B로 이루어지고, Standard 256B flit은 HDR 2 B, slot 15개, CRD 2 B, CRC 8 B, FEC 6 B로 이루어지며, Latency-Optimized flit은 앞뒤 128 B마다 CRC 6 B가 있고 slot 7과 slot 8이 나뉘어 놓인 바이트 배치 그림](/images/blog/cxl/diagrams/ch09-flit-layout.svg)

파란 칸과 노란 칸이 메시지를 담는 slot입니다. 빨간 칸은 종류 표시와 오류 검사 값이고, 초록 칸은 credit을 돌려주는 자리입니다.

- **ID와 HDR**(Header)은 상자의 내용물이 무엇인지 알려 줍니다. 68B에서는 Protocol ID라고 부릅니다.
- **CRC**(Cyclic Redundancy Check)는 손상됐는지 알아내는 값입니다. 고치지는 못합니다.
- **FEC**(Forward Error Correction)는 손상된 바이트를 받는 쪽에서 고치게 해 주는 값입니다. 256B 형식에만 있습니다.
- **CRD**는 받는 쪽에 메시지를 더 받을 자리가 몇 개 생겼는지 알려 주는 칸입니다. 이 자리의 수를 credit이라고 부르며, [뒤에서](#받을-자리가-있을-때만-보냅니다) 따로 봅니다.

검사 값을 만드는 계층도 다릅니다. 68B의 CRC는 cachemem 링크 계층이 만들고, 256B의 HDR·CRC·FEC는 그 아래 물리 계층이 만듭니다. 이 차이가 오류가 났을 때 누가 다시 보내는지를 정합니다.

이 그림은 CXL.cache와 CXL.mem을 담는 상자입니다. 두 프로토콜은 링크 계층을 함께 쓰므로 묶어서 CXL.cachemem이라고 부르고, 한 상자의 slot에 섞여 들어갈 수 있습니다. CXL.io는 다른 상자에 따로 담기며 안쪽에 TLP를 싣습니다. 그 배치는 [PCIe Ch 8](/blog/embedded/hardware/pcie/chapter08-dllp)에 있습니다.

### slot마다 들어가는 양이 다릅니다

메시지에는 두 부분이 있습니다. 주소나 번호를 적은 헤더와, 그 뒤를 따르는 64 B 데이터입니다. 읽기 요청과 쓰기 완료는 헤더만 있습니다. 256B 형식의 slot은 크기에 따라 세 가지입니다. G-slot(Generic)은 헤더와 데이터를 모두 싣고, H-slot(Header)과 그보다 작은 HS-slot은 헤더만 싣습니다. 첫 slot은 HDR에 2 B를 내주어 14 B이고, LOpt의 slot 8은 CRC와 자리를 나누어 12 B입니다.

| slot | 크기 | 데이터 | 쓰는 곳 |
|------|-----:|:---:|---|
| G-slot | 16 B | 실음 | 헤더나 데이터 |
| H-slot (slot 0) | 14 B | 못 실음 | 헤더 |
| HS-slot (LOpt의 slot 8) | 12 B | 못 실음 | 읽기 응답 헤더 2개나 쓰기 완료 2개처럼 작은 헤더 |

읽기 요청은 M2S Req, 읽기 응답 헤더는 S2M DRS(Data Response) 헤더, 쓰기 완료는 S2M NDR(No Data Response)입니다. 쓰기 요청은 M2S RwD(Request with Data)로, 헤더 뒤에 데이터가 따라옵니다. slot 하나에 헤더가 몇 개 들어가는지는 메시지의 조합에 따라 다릅니다. 뒤의 계산에서는 요청과 쓰기 헤더를 slot마다 1개, 응답 헤더와 쓰기 완료를 G-slot에 3개, H-slot과 HS-slot에 2개로 놓습니다. HS-slot의 2개는 해설 논문 5.1절에 나오는 값이고, 나머지는 가정입니다. 가정이 맞는지는 [논문의 대역폭 표와 맞춰](#공개된-값과-맞춰-보기) 확인합니다.

64 B 데이터는 G-slot 4개를 채웁니다. Standard 상자에는 데이터를 실을 slot이 14개이므로 캐시 라인 3.5개가 들어가고, 넷째 라인의 나머지는 다음 상자로 이어집니다.

68B 형식도 H-slot과 G-slot을 구분하지만 다른 점이 하나 있습니다. 실을 데이터가 64 B 이상이면 헤더 없이 네 칸을 모두 데이터로 채운 상자를 보낼 수 있습니다. 이때는 그림에서 노란색인 slot 0도 데이터를 싣습니다. 그래서 다음 절의 프로그램은 68B의 네 칸을 모두 데이터 칸으로 셉니다.

## 64 B를 읽을 때 몇 바이트가 흐르나

이제 첫 질문에 답할 수 있습니다. 읽기 하나의 응답은 헤더 slot 1개와 데이터 slot 4개, 쓰기 하나의 요청도 헤더 1개와 데이터 4개입니다. 헤더 slot은 가능하면 여러 개를 모아 담습니다.

다음 프로그램은 상자 수를 이 규칙으로 셉니다. `share()`는 두 방향에 필요한 상자 수를 구한 뒤 더 바쁜 쪽에 맞춥니다. 빈 slot이 하나도 없다고 놓았습니다. 68B의 응답 헤더는 뒤에서 비교할 해설 논문처럼 slot 하나에 2개씩 담습니다.

```python title="flit_budget.py"
# flit_budget.py - how many bytes cross the link per 64-byte line (CXL.mem, Type 3)
from math import ceil

# name: flit bytes, header-only slots (H, HS), slots that may carry data,
#       S2M messages per header-only slot, S2M messages per data-capable slot
FORMATS = {
    "68B":      (68,  0,  4, 0, 2),
    "Standard": (256, 1, 14, 2, 3),
    "LOpt":     (256, 2, 13, 2, 3),
}

def flits_needed(fmt, reads, writes):
    """Fewest flits per direction for this mix, if every slot is filled."""
    _, h, g, per_h, per_g = FORMATS[fmt]
    # host -> device: each MemRd takes a slot, each MemWr takes a slot + 4 data slots
    m2s = max((reads + 5 * writes) / (h + g), 4 * writes / g)
    # device -> host: headers are packed together, each read brings 4 data slots
    s2m = max((4 * reads + (reads + writes) / per_g) / (g + h * per_h / per_g),
              4 * reads / g)
    return m2s, s2m

def share(fmt, reads, writes):
    """Data bytes / link bytes per direction. The busier direction sets the pace."""
    m2s, s2m = flits_needed(fmt, reads, writes)
    link = max(m2s, s2m) * FORMATS[fmt][0]
    return 64 * writes / link, 64 * reads / link

def fill_ns(size, lanes, gts):
    """Time for `size` bytes to arrive. One transfer carries one bit per lane."""
    return size * 8 / (lanes * gts)

print("one lonely 64-byte read")
for fmt, (size, h, g, _, _) in FORMATS.items():
    up = ceil(5 / (h + g))                     # 1 header slot + 4 data slots
    print(f"  {fmt:8}  request {size:3} B, reply {up * size:3} B, "
          f"data {64 / (size + up * size):5.1%}")

print("\nbusy link, data share with every slot filled")
print(f"  {'':8}  {'reads only':>10}  {'writes only':>11}  {'1:1 per dir':>11}  {'2:1 M2S/S2M':>13}")
for fmt in FORMATS:
    two = share(fmt, 2, 1)
    print(f"  {fmt:8}  {share(fmt, 1, 0)[1]:10.1%}  {share(fmt, 0, 1)[0]:11.1%}  "
          f"{share(fmt, 1, 1)[1]:11.1%}  {two[0]:5.1%} / {two[1]:.1%}")

print("\ntime to collect the bytes before the check can finish, ns")
print(f"  {'':16}  {'x16':>5}  {'x8':>5}  {'x4':>5}")
for label, size, gts in (("68 B at 32 GT/s", 68, 32), ("256 B at 32", 256, 32),
                         ("256 B at 64", 256, 64), ("128 B at 64", 128, 64),
                         ("256 B at 128", 256, 128), ("128 B at 128", 128, 128)):
    print(f"  {label:16}  " + "  ".join(f"{fill_ns(size, n, gts):5.2f}" for n in (16, 8, 4)))

print("\ncheck against a published table, GB/s on a 64 GB/s link")
for fmt in FORMATS:
    r, one, two = share(fmt, 1, 0), share(fmt, 1, 1), share(fmt, 2, 1)
    print(f"  {fmt:8}  {64 * r[1]:.1f}  {64 * one[1]:.1f}  {64 * two[0]:.1f} / {64 * two[1]:.1f}")
```

```bash
python3 flit_budget.py
```

### 한가한 링크에서는 대부분 빈칸입니다

출력의 첫 부분은 링크가 비어 있을 때 읽기 하나만 보낸 경우입니다.

```text
one lonely 64-byte read
  68B       request  68 B, reply 136 B, data 31.4%
  Standard  request 256 B, reply 256 B, data 12.5%
  LOpt      request 256 B, reply 256 B, data 12.5%
```

읽기를 하나만 보내면 요청 하나가 상자 하나를 차지합니다. 응답은 slot 5개가 필요한데, 68B 상자는 네 칸이라 두 상자가 되고 256B 상자는 하나로 끝납니다. 256B 형식에서는 64 B를 얻으려고 512 B가 움직입니다.

그렇다고 256B가 낭비인 것은 아닙니다. 링크가 한가하면 물리 계층이 어차피 빈 flit을 보내므로, 빈칸이 다른 일을 밀어내지 않습니다. 빈칸이 손해가 되는 때는 링크가 바쁠 때이고, 그때는 옆 요청의 메시지가 칸을 채웁니다.

### 바쁜 링크에서는 읽기가 가장 알찹니다

둘째 부분은 요청이 끊이지 않아 모든 칸이 찰 때 데이터가 차지하는 비율입니다. 읽기는 S2M 방향, 쓰기는 M2S 방향에서 셉니다. 1:1과 2:1은 읽기 대 쓰기의 비율입니다. 2:1에서는 읽기가 쓰기의 두 배이므로 S2M 쪽 값도 두 배입니다.

```text
busy link, data share with every slot filled
            reads only  writes only  1:1 per dir    2:1 M2S/S2M
  68B            83.7%        75.3%        62.7%  39.6% / 79.3%
  Standard       84.6%        75.0%        62.5%  40.7% / 81.5%
  LOpt           81.2%        75.0%        62.5%  39.8% / 79.6%
```

읽기만 이어질 때 Standard는 한 상자에 데이터 slot이 13.5개꼴로 들어갑니다. H-slot이 응답 헤더 2개를 공짜로 실어 주고, 모자란 헤더만 G-slot 하나에 3개씩 담기 때문입니다. LOpt는 데이터를 싣지 못하는 칸이 둘이라 13개가 한계입니다. 그래서 84.6%와 81.2%로 갈립니다.

이 값은 빈칸이 하나도 없다고 놓은 상한입니다. 뒤에서 비교할 논문의 Standard 읽기는 84.4%로 이보다 조금 낮습니다. 차이가 작아도 상한은 낮은 쪽으로 잡는 편이 안전하므로, 정리와 [Ch 5](/blog/embedded/hardware/cxl/chapter05-cxl-4-features)의 계산에는 84.4%를 씁니다.

쓰기만 이어지면 두 256B 형식이 75.0%로 같습니다. 쓰기는 헤더를 모아 담을 수 없어 하나에 slot 5개가 들고, 15칸에 정확히 3개가 들어갑니다. LOpt의 HS-slot에도 쓰기 헤더가 하나 들어간다고 놓았으므로 노는 칸이 없습니다.

읽기와 쓰기가 반씩이면 방향마다 62.5%입니다. 낮아 보이지만 양쪽 방향이 함께 일하므로 합치면 한 방향 용량의 125%입니다. 읽기만 할 때는 요청 방향에 데이터가 없어 85%를 넘지 못합니다. **읽기와 쓰기가 비슷하게 섞이면 읽기 전용보다 링크를 더 많이 씁니다.** 섞는다고 언제나 느는 것은 아닙니다. 같은 프로그램으로 비율을 바꿔 보면 Standard의 합은 읽기가 58%쯤일 때 139%로 가장 크고, 읽기가 14% 아래로 줄면 M2S 방향이 먼저 차서 읽기 전용보다 낮아집니다.

### 공개된 값과 맞춰 보기

계산이 맞는지는 Intel과 Microsoft의 저자들이 쓴 CXL [해설 논문](https://arxiv.org/abs/2306.11227)의 Table 4로 확인할 수 있습니다. 논문은 x16 32 GT/s처럼 방향마다 64 GB/s인 링크에서 Type 3 장치가 낼 수 있는 대역폭을 적었습니다. GB/s는 10⁹ byte 기준입니다. 표의 계산 줄은 프로그램의 마지막 출력이고, 1:1은 한 방향의 값이고, 2:1은 읽기 둘에 쓰기 하나입니다.

| 형식 | 읽기만 | 1:1, 방향마다 | 2:1, M2S / S2M |
|------|---:|---:|---:|
| 68B 계산 | 53.5 | 40.2 | 25.4 / 50.7 |
| 68B 논문 | 53.5 | 40.1 | 25.3 / 50.7 |
| Standard 계산 | 54.2 | 40.0 | 26.1 / 52.1 |
| Standard 논문 | 54.0 | 39.9 | 26.0 / 52.1 |
| LOpt 계산 | 52.0 | 40.0 | 25.5 / 51.0 |
| LOpt 논문 | 51.9 | 39.9 | 25.4 / 50.9 |

모든 칸이 0.2 GB/s 안에서 맞습니다. 헤더 개수를 놓은 가정이 논문의 계산과 어긋나지 않는다는 뜻입니다. 가장 큰 차이는 Standard 읽기의 0.2이고, 논문의 54.0 GB/s는 비율로 84.4%입니다. 두 값 모두 계산이고 측정이 아니라는 점은 같습니다. 측정과 비교하려면 [3-12](/blog/embedded/performance-engineering/part3-12-cxl-mem-latency)의 표를 보면 됩니다. 그 표의 x16 장치 CXL-D는 읽기에서 52 GB/s를 냈습니다. 링크가 32 GT/s의 68B 형식이라면 상한 53.5 GB/s의 97%이므로, 더 빠른 DRAM을 달아도 읽기 대역폭은 거의 늘지 않습니다.

실제 값을 상한보다 낮추는 요인은 프로그램에 넣지 않았습니다. credit이 모자라 쉬는 시간, 사이에 끼는 CXL.io flit, 링크 암호화, 재전송이 그런 요인입니다. 32 GT/s 이하에서는 128비트마다 2비트를 더 보내는 부호화 때문에 1.5%가 더 줄어듭니다. 이 2비트는 링크의 모든 부품이 지원하면 생략할 수 있습니다. 사이에 신호 중계 칩(retimer)이 있으면 그 칩도 지원해야 합니다(논문 3.2절).

## 상자를 모으는 시간

둘째 질문은 기다림입니다. 받는 쪽은 검사할 범위가 다 도착해야 검사를 끝낼 수 있습니다. 이 시간을 flit accumulation latency라고 부릅니다. 레인마다 한 번에 1비트씩 오므로 `바이트 × 8 ÷ (레인 수 × GT/s)`로 바로 나옵니다. 프로그램의 셋째 출력입니다.

```text
time to collect the bytes before the check can finish, ns
                      x16     x8     x4
  68 B at 32 GT/s    1.06   2.12   4.25
  256 B at 32        4.00   8.00  16.00
  256 B at 64        2.00   4.00   8.00
  128 B at 64        1.00   2.00   4.00
  256 B at 128       1.00   2.00   4.00
  128 B at 128       0.50   1.00   2.00
```

x4 장치를 64 GT/s로 쓰면 Standard는 한 상자를 모으는 데 8 ns가 걸립니다. LOpt는 앞 128 B만 모아도 검사할 수 있어 4 ns입니다. x16이라면 2 ns와 1 ns라 차이가 작습니다. 컨소시엄의 웨비나 자료(15쪽)는 LOpt가 줄이는 지연 시간을 폭에 따라 2~5 ns(x16~x4)로 적습니다.

여기서 눈여겨볼 줄이 하나 더 있습니다. LOpt의 128 B를 64 GT/s로 모으는 시간 1.00 ns는 68B를 32 GT/s로 모으는 1.06 ns와 거의 같습니다. 속도를 두 배로 올리면서 상자를 네 배로 키우면 기다림이 두 배가 되는데, 상자를 반으로 나누어 검사해 예전 수준으로 되돌린 것이 LOpt입니다.

이 차이는 전체 지연 시간과 견주어 봅니다. [3-12](/blog/embedded/performance-engineering/part3-12-cxl-mem-latency)에서 본, 서버에 바로 꽂은 장치의 지연 시간은 200~300 ns였습니다. 이 값을 기준으로 x4에서 왕복 8 ns를 아끼면 3~4%이고, x16에서 2 ns를 아끼면 1% 안팎입니다. 대신 읽기 대역폭의 상한은 4% 낮아집니다. **LOpt의 이득은 레인이 적은 장치에서 크고, x16에서 읽기 대역폭이 급한 작업이라면 Standard가 유리합니다.** 두 형식을 작업마다 바꿔 쓸 수는 없습니다. 링크가 올라올 때 한 번 정해지므로, 이 비교는 장치와 서버를 고를 때 LOpt 지원 여부를 보는 데 씁니다. 다만 모으는 시간만 비교한 결과입니다. CRC를 먼저 보아 FEC 계산을 건너뛰는 효과는 빠져 있으며, 해설 논문은 이것을 x16에서 2 ns로 적습니다.

## 오류가 나면 누가 무엇을 다시 보내나

### 다시 보내기만으로는 버틸 수 없습니다

32 GT/s까지의 링크는 1조 비트에 한 번보다 드물게 틀려야 합니다. x16 링크는 초당 5,120억 비트를 보내므로, 이 한계에서도 오류는 약 2초에 한 번입니다. 그때마다 다시 보내면 됩니다.

PAM4를 쓰는 64 GT/s에서 PCIe 6.0은 오류가 새로 시작되는 비율(first burst error rate)을 100만 비트에 한 번으로 잡았습니다. x16이 초당 1조 240억 비트를 보내므로 오류가 약 1 µs에 한 번씩 납니다. 상자로 따지면 약 490개에 하나가 손상됩니다. 매번 왕복을 기다려 다시 받는 대신, 받는 쪽이 작은 오류를 고치게 하려고 FEC를 넣었습니다. 두 오류율은 해설 논문 3.2절과 5.1절의 값입니다.

### 형식마다 순서가 다릅니다

아래 그림은 x4, 64 GT/s에서 상자를 받는 순서입니다. 상자를 받는 파란 칸은 계산한 시간이고, 나머지 칸의 폭은 실제 시간이 아니라 순서만 보여 줍니다.

![Standard는 256 B를 모두 받은 뒤 FEC, CRC, 전달 순서로 처리하고, Latency-Optimized는 4 ns에 앞 128 B를 CRC만 보고 먼저 전달하며, 뒤 128 B에 오류가 있을 때만 FEC와 두 번째 CRC를 거치고 또 실패하면 256 B를 다시 받는 시간 순서 그림](/images/blog/cxl/diagrams/ch09-receive-timeline.svg)

Standard의 CRC는 256 B 전체에 하나뿐이라 상자를 다 받아야 확인할 수 있습니다. 그림은 FEC로 고친 뒤 CRC로 확인하는 기본 순서입니다. Standard의 CRC와 FEC는 PCIe 6.0과 같고(논문 5.1절), PCIe 6.0의 수신 쪽은 정정한 뒤 CRC로 받아들일지 정합니다([Synopsys 해설](https://www.synopsys.com/blogs/chip-design/pcie-6-verifaction-fec-crc.html)). LOpt는 CRC부터 봅니다. 앞 128 B의 CRC가 맞으면 뒤가 오기 전에 바로 쓰고, 틀렸을 때만 256 B 전체에 FEC를 적용합니다. FEC는 앞뒤를 나누지 않고 상자 전체를 보호하고, 뒤쪽 CRC는 FEC 6 B를 뺀 나머지를 검사합니다. 두 형식의 확실한 차이는 CRC를 확인할 수 있는 때가 256 B 뒤인가 128 B 뒤인가입니다. 해설 논문에 따르면 CRC는 논리 게이트 약 10단, FEC는 약 50단을 지나므로, FEC를 건너뛰면 훨씬 짧은 길로 가는 셈입니다.

세 형식을 한 표에 놓으면 셋째 질문의 답이 됩니다.

| | 68B | Standard 256B | LOpt 256B |
|---|---|---|---|
| 받는 쪽이 하는 일 | CRC | FEC → CRC | CRC → (실패하면) FEC → CRC |
| 스스로 고침 | 못 함 | 함 | 함 |
| 다시 보내는 계층 | cachemem 링크 계층 | 물리 계층 | 물리 계층 |
| 다시 보내는 단위 | 68 B 상자 | 256 B 상자 | 256 B 상자, 반쪽만은 안 됨 |

68B의 방식을 LLR(Link Layer Retry)이라고 합니다. 256B는 확인 응답과 재전송 요청, 순서 번호를 HDR에 적고, 재전송도 물리 계층이 맡습니다. 그래서 CXL.io와 CXL.cachemem이 같은 재전송 회로를 함께 씁니다(논문 6.1절).

### 손상된 바이트를 직접 넣어 보기

다음 프로그램은 세 형식의 상자를 만들고 일부 바이트를 망가뜨린 뒤 수신 순서를 출력합니다. 검사 값을 만드는 식은 모두 모형입니다. 공개 자료에서 가져온 것과 이 글이 정한 것을 먼저 구분합니다.

| 부분 | 공개 자료에서 가져온 것 | 이 글이 정한 것 |
|------|------|------|
| 68B의 2 B CRC | 64 B를 보호하는 2 B(논문 3.2절) | 널리 쓰이는 CRC-CCITT 다항식 |
| Standard의 8 B CRC | GF(2⁸)의 Reed-Solomon 부호(5.1절) | 유한체의 다항식과 생성 다항식 |
| LOpt의 6 B CRC | 반쪽마다 6 B(5.1절) | 같은 방식으로 검사 바이트를 6개로 줄임 |
| 6 B FEC | 세 묶음으로 번갈아 나누고, 묶음마다 2 B로 심볼 하나를 고침(5.1절) | 검사 바이트를 구하는 식 |

GF(2⁸)은 바이트 하나를 수 하나로 보고 더하고 곱하는 계산법이고, 심볼은 여기서 1바이트입니다. 실제 장치가 보내는 검사 바이트와는 값이 다르므로 처리 순서를 보는 데만 씁니다.

코드가 길지만 볼 곳은 `receive_standard()`와 `receive_lopt()` 두 함수입니다. 나머지는 검사 바이트를 만들고 확인하는 계산입니다.

```python title="flit_rx.py"
# flit_rx.py - what each receiver does when bytes of a flit arrive damaged
import random

# GF(256) with x^8 + x^4 + x^3 + x^2 + 1, a common choice for Reed-Solomon codes
EXP, LOG = [0] * 510, [0] * 256
x = 1
for i in range(255):
    EXP[i] = EXP[i + 255] = x
    LOG[x] = i
    x = x << 1 ^ (0x11D if x & 0x80 else 0)

def mul(a, b):
    return EXP[LOG[a] + LOG[b]] if a and b else 0

def generator(n):                              # (x + a)(x + a^2)...(x + a^n)
    g = [1]
    for r in range(1, n + 1):
        g = [p ^ mul(q, EXP[r]) for p, q in zip(g + [0], [0] + g)]
    return g

G6 = generator(6)                              # model of the 6-byte CRC
G8 = generator(8)                              # model of the 8-byte CRC

def crc(data, g):
    rem = list(data) + [0] * (len(g) - 1)
    for i in range(len(data)):
        for j in range(1, len(g)):
            rem[i + j] ^= mul(g[j], rem[i])
    return bytes(rem[len(data):])

def crc6(half):
    return crc(half, G6)

def crc16(body):                               # 68B flit, model: CRC-CCITT polynomial
    v = int.from_bytes(body, "little") << 16
    for bit in range(v.bit_length() - 1, 15, -1):
        if v >> bit & 1:
            v ^= 0x11021 << (bit - 16)
    return v

# FEC model. Bytes 0, 3, 6... form group 0, bytes 1, 4, 7... group 1, and so on.
# Each group can find and repair one bad byte.
def syndromes(flit, k):
    total = weighted = 0
    for i in range(k, 256, 3):
        total ^= flit[i]
        weighted ^= mul(flit[i], EXP[i // 3])
    return total, weighted

def add_fec(flit, at):                         # make both sums zero in every group
    for p in range(at, at + 3):
        s0, s1 = syndromes(flit, p % 3)
        rest, gap = s1 ^ mul(s0, EXP[p // 3]), EXP[p // 3] ^ EXP[p // 3 + 1]
        flit[p + 3] = EXP[(LOG[rest] - LOG[gap]) % 255] if rest else 0
        flit[p] = s0 ^ flit[p + 3]
    return flit

def fec(flit):                                 # repairs in place
    changed, stuck = [], False
    for k in range(3):
        s0, s1 = syndromes(flit, k)
        if s0 or s1:
            at = 3 * ((LOG[s1] - LOG[s0]) % 255) + k if s0 and s1 else 256
            if at < 256:
                flit[at] ^= s0
                changed.append(at)
            stuck |= at >= 256
    return "FEC gives up" if stuck else f"FEC fixes {sorted(changed)}"

def build_standard(data):                      # 242 data + 8 CRC + 6 FEC
    return add_fec(bytearray(data + crc(data, G8) + bytes(6)), 250)

def build_lopt(data):                          # 122 + 6 CRC, 116 + 6 FEC + 6 CRC
    a, b = data[:122], data[122:238]
    return add_fec(bytearray(a + crc6(a) + b + bytes(6) + crc6(b)), 244)

def check_lopt(f):
    even, odd = crc6(f[:122]) == f[122:128], crc6(f[128:244]) == f[250:]
    return even, odd, f"CRC {'ok' if even else 'BAD'}/{'ok' if odd else 'BAD'}"

def receive_standard(f):
    log = [fec(f)]
    if crc(f[:242], G8) == f[242:250]:
        return log + ["CRC ok", "use 256 B"]
    return log + ["CRC BAD", "resend 256 B", "use 256 B"]

def receive_lopt(f):
    even, odd, text = check_lopt(f)
    log, used = [text], even                   # used: 1st half already handed over
    if even:
        log.append("use 1st")
    if not (even and odd):
        log.append(fec(f))
        even, odd, text = check_lopt(f)
        log.append(text)
        if even and not used:
            log.append("use 1st")
            used = True
        if not (even and odd):
            log.append("resend 256 B")
            log.append("drop 1st" if used else "use 1st")
    return log + ["use 2nd"]

def damage(flit, errors):
    f = bytearray(flit)
    for at, bits in errors:
        f[at] ^= bits
    return f

random.seed(9)
data = random.randbytes(242)
standard, lopt = build_standard(data), build_lopt(data[:238])
CASES = [
    ("no error", []),
    ("1 byte, 2nd half", [(200, 0x10)]),
    ("1 byte, 1st half", [(40, 0x10)]),
    ("3 bytes in a row, 2nd half", [(200, 0x5A), (201, 0xFF), (202, 0x01)]),
    ("2 bytes of one group, 2nd half", [(130, 0x04), (217, 0x9E)]),
]
body = data[:64]
if crc16(damage(body, [(20, 0x10)])) != crc16(body):
    print("68B, 1 bad byte: CRC BAD > link layer resends")
for name, errors in CASES:
    print(name)
    print("  Standard\n    " + " > ".join(receive_standard(damage(standard, errors))))
    print("  LOpt\n    " + " > ".join(receive_lopt(damage(lopt, errors))))
```

```bash
python3 flit_rx.py
```

```text
68B, 1 bad byte: CRC BAD > link layer resends
no error
  Standard
    FEC fixes [] > CRC ok > use 256 B
  LOpt
    CRC ok/ok > use 1st > use 2nd
1 byte, 2nd half
  Standard
    FEC fixes [200] > CRC ok > use 256 B
  LOpt
    CRC ok/BAD > use 1st > FEC fixes [200] > CRC ok/ok > use 2nd
1 byte, 1st half
  Standard
    FEC fixes [40] > CRC ok > use 256 B
  LOpt
    CRC BAD/ok > FEC fixes [40] > CRC ok/ok > use 1st > use 2nd
3 bytes in a row, 2nd half
  Standard
    FEC fixes [200, 201, 202] > CRC ok > use 256 B
  LOpt
    CRC ok/BAD > use 1st > FEC fixes [200, 201, 202] > CRC ok/ok > use 2nd
2 bytes of one group, 2nd half
  Standard
    FEC fixes [52] > CRC BAD > resend 256 B > use 256 B
  LOpt
    CRC ok/BAD > use 1st > FEC fixes [52] > CRC BAD/BAD > resend 256 B > drop 1st > use 2nd
```

대괄호 안의 숫자는 FEC가 값을 바꾼 바이트의 위치이고, `ok/BAD`는 앞 128 B와 뒤 128 B의 CRC 결과입니다. 출력은 두 결과를 한 번에 적었지만, 실제 장치는 앞쪽 CRC가 맞으면 뒤쪽이 오기 전에 `use 1st`를 합니다. `resend` 뒤에 받은 상자는 손상되지 않았다고 놓았습니다.

첫 줄의 68B는 한 바이트만 손상돼도 다시 보냅니다. 같은 오류를 256B 형식은 그 자리에서 고칩니다. 연속한 3바이트도 고치는데, 이웃한 바이트가 서로 다른 묶음에 들어가 묶음마다 하나씩만 손상되기 때문입니다. 오류가 한곳에 몰려도 세 묶음이 나누어 맡게 하는 배치입니다.

마지막 경우가 가장 중요합니다. 같은 묶음에서 2바이트가 손상되자 FEC는 멀쩡한 52번 바이트를 오류로 보고 바꿔 버렸습니다. 이 입력은 정정이 앞쪽의 엉뚱한 바이트에 떨어지도록 골랐습니다. 같은 묶음에서 2바이트가 손상되면 이 모형의 FEC는 셋 중 둘꼴로 고칠 수 없다는 것을 알아채고 포기합니다(`FEC gives up`). 나머지는 틀린 곳을 고치고도 성공했다고 여깁니다. 그래서 FEC 뒤에 반드시 CRC를 다시 봅니다. 앞쪽이 통과해 이미 썼는데 FEC 뒤에 앞쪽 CRC가 틀렸다면, FEC가 멀쩡하던 곳을 건드렸다는 뜻입니다. 이 정정은 믿을 수 없으므로 모형은 256 B를 다시 받습니다.

이때 앞 128 B는 이미 CPU나 메모리 쪽으로 넘어갔습니다. 다시 받은 상자에서 앞쪽을 또 쓰면 같은 쓰기가 두 번 일어납니다. 그래서 앞쪽을 썼는지 기억해 두었다가, 다시 온 상자에서는 앞쪽을 버리고 뒤쪽만 써야 합니다. 출력의 `drop 1st`가 그 단계입니다.

### slot 7은 뒤쪽까지 기다립니다

LOpt라고 앞 128 B를 언제나 끝까지 바로 쓸 수 있는 것은 아닙니다. slot 7은 10 B가 앞쪽에, 6 B가 뒤쪽에 있습니다. 뒤쪽 6 B에 걸친 메시지는 뒤쪽 CRC까지 기다립니다.

## 상자의 종류

받는 쪽은 HDR에 적힌 종류를 보고 내용물을 어느 프로토콜로 넘길지 정합니다. HDR이 상자 맨 앞에 있는 이유도 이것입니다. 상자가 다 오기 전에 어디로 갈지 알 수 있습니다(논문 5.1절).

| 종류 | 내용 |
|---|---|
| CXL.io | TLP와 DLLP |
| CXL.cache+mem | CXL.cachemem 메시지 |
| ALMP | ARB/MUX끼리 주고받는 제어 메시지 |
| Idle | 보낼 것이 없을 때의 빈 상자 |

ALMP(ARB/MUX Link Management Packet)는 링크의 전원 상태를 맞추는 제어 메시지로, [Ch 10](/blog/embedded/hardware/cxl/chapter10-arb-mux)에서 다룹니다.

## 받을 자리가 있을 때만 보냅니다

오류가 없어도 받는 쪽 버퍼가 가득 차면 메시지를 잃습니다. 그래서 CXL.cachemem은 credit을 씁니다. 받는 쪽이 미리 나눠 준 식권과 같습니다. 보내는 쪽은 메시지 하나에 식권 하나를 내고, 받는 쪽은 버퍼를 비우면 식권을 돌려줍니다. 해설 논문은 switch 사이를 잇는 PBR 링크를 설명하면서 채널마다 credit을 따로 둔다고 적습니다(6절 바로 앞).

256B 형식은 상자마다 CRD 2 B를 두어 이 식권을 돌려줍니다(논문 Fig 14). 데이터가 가득 찬 상자에도 자리가 있으므로 credit을 돌려주려고 상자를 따로 보낼 필요가 없습니다. CXL.io는 이 credit이 아니라 PCIe의 흐름 제어를 씁니다.

## 내 링크는 어느 형식인가

형식은 트래픽을 보고 고르는 것이 아니라 링크가 올라올 때 정해집니다. PCIe의 링크 트레이닝에서 CXL을 쓸지 협상할 때 상자도 함께 고르고, 256B를 고르면 PCIe Flit mode가 켜집니다. Linux도 PCIe Flit mode 비트를 보고 256B인지 68B인지 가립니다([`cxlpci.h`](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/cxlpci.h#L111-L122)). 8~32 GT/s에서 256B를 쓸 수 있다는 점은 웨비나 자료 15쪽에 있습니다.

| 속도 | PCIe Flit mode 꺼짐 | PCIe Flit mode 켜짐 |
|---|---|---|
| 8, 16, 32 GT/s | 68B | 256B |
| 64, 128 GT/s | — | 256B |

켜졌다면 LOpt를 쓸지도 그때 한 번 협상합니다. 해설 논문은 두 장치와 중간의 신호 중계 칩(retimer)이 모두 LOpt를 지원하면 LOpt가, 아니면 Standard가 선택된다고 설명합니다. 한번 정하면 트래픽에 따라 오가지 않고, 나중에 속도를 32 GT/s로 낮춰도 형식은 그대로입니다. 한쪽이 PCIe Flit mode를 모르는 구형 장치라면 32 GT/s 이하의 68B로 맞춥니다. switch 여럿을 거쳐 목적지 번호로 길을 찾는 PBR(Port Based Routing) 링크도 256B 형식에서만 동작합니다([컨소시엄의 2023년 튜토리얼](https://computeexpresslink.org/wp-content/uploads/2023/12/CXL_FMS-2023-Tutorial_FINAL.pdf) 73쪽).

### lspci의 256BFlit은 LOpt를 뜻합니다

결과는 두 레지스터에 나뉘어 남습니다. PCIe Flit mode가 켜졌는지는 PCI Express capability의 Link Status 2 bit 10에 있습니다. 68B와 LOpt는 CXL이 따로 둔 Flex Bus Port Status의 bit 5와 13입니다. bit 5는 68B flit과 VH(Virtual Hierarchy, CXL 2.0에서 들어온 연결 방식)가 켜졌다는 뜻입니다([pciutils `header.h`](https://github.com/pciutils/pciutils/blob/v3.14.0/lib/header.h#L1237)).

여기에 함정이 있습니다. `lspci`는 bit 13을 `256BFlit`이라고 표시하지만, 이 비트가 뜻하는 것은 LOpt입니다. pciutils의 헤더도 주석에 "CXL Latency Optimized 256B Flit Enabled"라고 적어 두었습니다. 그래서 Standard 256B로 올라온 링크에서도 `256BFlit-`로 보입니다.

다음 프로그램은 두 레지스터를 함께 읽어 형식의 이름을 냅니다. CXL.cache나 CXL.mem이 켜졌는지부터 봅니다. Flit mode 비트는 PCIe의 것이라 일반 PCIe 카드에서도 켜질 수 있기 때문입니다. 읽기만 하므로 장치의 상태를 바꾸지 않습니다. 확장 설정 공간을 읽으려면 root 권한이 필요합니다.

```python title="flit_mode.py"
# flit_mode.py - read which CXL flit format a link reports (run as root on Linux)
import glob
import struct
import sys

def u16(cfg, at):
    return struct.unpack_from("<H", cfg, at)[0]

def u32(cfg, at):
    return struct.unpack_from("<I", cfg, at)[0]

def pcie_cap(cfg):
    at = cfg[0x34]
    while at:
        if cfg[at] == 0x10:                    # PCI Express capability
            return at
        at = cfg[at + 1]
    return 0

def flex_bus(cfg):
    at = 0x100
    while 0x100 <= at <= 0xFF0:                # stops on 0 and on all-ones data
        head = u32(cfg, at)
        if (head & 0xFFFF == 0x23 and u16(cfg, at + 4) == 0x1E98   # DVSEC, CXL vendor ID
                and u16(cfg, at + 8) == 7):                        # Flex Bus Port
            return at
        at = head >> 20
    return 0

for path in sorted(glob.glob("/sys/bus/pci/devices/*/config")):
    with open(path, "rb") as f:
        cfg = f.read()
    if len(cfg) == 64:
        sys.exit("run as root to read the full config space")
    if len(cfg) < 4096 or not (fb := flex_bus(cfg)):
        continue
    status = u16(cfg, fb + 0x0E)
    pcie_flit = u16(cfg, pcie_cap(cfg) + 0x32) >> 10 & 1           # Link Status 2
    if not status & 0b101:                                         # Cache_Enabled, Mem_Enabled
        name = "CXL.cache/mem off (plain PCIe or no link)"
    elif pcie_flit:
        name = "Latency-Optimized 256B" if status >> 13 & 1 else "Standard 256B"
    else:
        name = "68B" if status >> 5 & 1 else "256B off, 68B/VH bit clear"
    print(f"{path.split('/')[-2]}  FBSta={status:#06x}  PCIe flit mode={pcie_flit}  -> {name}")
```

```bash
sudo python3 flit_mode.py
```

CXL 장비가 없어 QEMU 11.2.0의 게스트(Debian 13, 커널 6.12.122)에서 실행했습니다. root port 아래에 Type 3 장치 하나를 두고, 장치의 `x-256b-flit` 속성을 끈 경우와 켠 경우를 비교했습니다. QEMU로 CXL 게스트를 띄우는 방법은 [Ch 12](/blog/embedded/hardware/cxl/chapter12-qemu-emulation)에 있습니다. root port가 `0c:00.0`, 장치가 `0d:00.0`입니다. 먼저 끈 경우입니다.

```text
0000:0c:00.0  FBSta=0x0006  PCIe flit mode=0  -> 256B off, 68B/VH bit clear
0000:0d:00.0  FBSta=0x0026  PCIe flit mode=0  -> 68B
```

속성을 켜면 두 줄 모두 Standard 256B로 바뀝니다.

```text
0000:0c:00.0  FBSta=0x0006  PCIe flit mode=1  -> Standard 256B
0000:0d:00.0  FBSta=0x0006  PCIe flit mode=1  -> Standard 256B
```

켠 상태에서 같은 장치를 `lspci -vvv`로 보면 예고한 함정이 그대로 나타납니다.

```text
FBCap:	Cache- IO+ Mem+ 68BFlit+ MltLogDev- 256BFlit- PBRFlit-
FBSta:	Cache- IO+ Mem+ SynHdrByp- DrftBuf- 68BFlit- MltLogDev- 256BFlit- PBRFlit-
```

`68BFlit-`와 `256BFlit-`가 함께 나와 아무 형식도 아닌 것처럼 보입니다. Debian 13의 pciutils 3.13은 Link Status 2의 Flit mode를 출력하지 않습니다. 3.14부터는 `FltMode`로 출력합니다.

다만 QEMU의 값은 협상한 결과가 아닙니다. QEMU에는 링크 트레이닝이 없어, 장치 모델이 속성을 보고 상태 레지스터에 `0x26`이나 `0x06`을 상수로 써 넣습니다(`hw/mem/cxl_type3.c:411`). 꺼진 경우 root port에서 bit 5가 0으로 나온 것도 협상의 결과가 아닙니다. root port에는 같은 이름의 속성이 따로 있고 기본값이 켜짐이라, 아래 장치와 달리 bit 5가 빠진 `0x06`을 보고합니다. 실제 장비라면 양쪽이 같은 협상의 결과를 보고해야 합니다.

아무 줄도 나오지 않는다고 CXL이 없다고 단정하지는 않습니다. CXL 1.1로 붙은 장치는 이 레지스터를 설정 공간이 아니라 RCRB(Root Complex Register Block)라는 메모리 영역에 두므로, 이 프로그램으로는 보이지 않습니다. Linux도 이런 장치의 레지스터를 찾을 때는 [RCRB를 따로 매핑해 읽습니다](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/regs.c#L509-L530).

## 자주 하는 실수

### "256B flit은 68B보다 빠르다"

256B는 빠른 링크에서 쓰는 상자이지, 상자 자체가 빠른 것은 아닙니다. 같은 32 GT/s x16이라면 읽기 대역폭의 상한이 53.5 GB/s와 54.0 GB/s로 거의 같고, 상자를 모으는 시간은 1.06 ns에서 4.00 ns로 늘어납니다.

### "FEC가 있으니 재전송은 없다"

FEC는 묶음마다 1바이트까지만 고칩니다. 그보다 많이 손상되면 고치지 못하거나 엉뚱한 바이트를 바꿉니다. 그것을 잡아내는 것이 CRC이고, 마지막에 데이터를 살리는 것은 재전송입니다.

### "68B flit은 CXL 4.0에서 사라졌다"

남아 있습니다. 웨비나 자료의 세대별 기능표(22쪽)에는 4.0에도 68B flit이 32 GT/s까지 있습니다. 4.0이 새로 정의한 Streamlined Port는 68B를 지원하지 않지만, 이 포트는 여러 포트를 하나로 묶은 Bundled Port 안에서만 씁니다. 묶음에는 68B까지 지원하는 온전한 포트가 하나 이상 있어야 합니다([4.0 백서](https://computeexpresslink.org/wp-content/uploads/2025/11/CXL_4.0-White-Paper_FINAL.pdf)). 자세한 구성은 [Ch 5](/blog/embedded/hardware/cxl/chapter05-cxl-4-features)에 있습니다.

## 정리

- 64 B 하나만 읽으면 68B 형식은 204 B, 256B 형식은 512 B가 움직입니다. 바쁠 때 읽기의 데이터 비율은 많아야 68B 83.7%, Standard 84.4%, LOpt 81.2%입니다.
- 읽기와 쓰기가 비슷하게 섞이면 양방향을 함께 써 읽기만 할 때보다 많은 데이터를 옮깁니다. 쓰기가 대부분이면 그렇지 않습니다. 메모리 확장 카드의 대역폭을 볼 때 읽기 전용 숫자만 보지 않습니다.
- 상자를 모으는 시간은 레인이 적을수록 깁니다. x4, 64 GT/s에서 Standard는 8 ns, LOpt는 4 ns입니다.
- 68B는 손상되면 링크 계층이 다시 보내고, 256B는 받는 쪽이 FEC로 먼저 고친 뒤 안 되면 물리 계층이 256 B를 다시 보냅니다.
- `lspci`의 `256BFlit`은 LOpt 표시입니다. Standard 256B인지는 PCIe Flit mode와 함께 봐야 압니다.

## 다음 편

[Ch 10: ARB/MUX — 세 프로토콜의 PHY 다중화](/blog/embedded/hardware/cxl/chapter10-arb-mux)에서는 CXL.io의 상자와 CXL.cachemem의 상자가 링크 하나를 어떤 순서로 나누어 쓰는지를 봅니다. 이 글의 상한 계산에서 뺀 CXL.io flit이 끼어드는 자리입니다.

## 관련 항목

- [Ch 8: CXL.mem](/blog/embedded/hardware/cxl/chapter08-cxl-mem) — slot에 담기는 M2S·S2M 메시지의 뜻
- [Ch 5: CXL 4.0의 핵심 새 기능](/blog/embedded/hardware/cxl/chapter05-cxl-4-features) — 128 GT/s와 Bundled Port
- [PCIe Ch 8: Data Link Layer](/blog/embedded/hardware/pcie/chapter08-dllp) — CXL.io 256B flit의 배치와 재전송 번호
- [3-12: CXL.mem 지연·대역폭 실측](/blog/embedded/performance-engineering/part3-12-cxl-mem-latency) — flit을 포함한 전체 경로의 측정값
- [3-11: CXL Interconnect 분석](/blog/embedded/performance-engineering/part3-11-cxl-interconnect) — 오버헤드를 빼기 전과 뺀 뒤의 링크 대역폭, 복사와 CXL.cache 가운데 고르기
- [HBM·GDDR 심화 Ch 4: GDDR6·GDDR6X·GDDR7](/blog/embedded/hardware/hbm/chapter04-gddr) — PAM4가 오류에 약한 이유

## 시리즈 자료 출처 안내

- [An Introduction to the Compute Express Link (CXL) Interconnect](https://arxiv.org/abs/2306.11227) — 3.2절(68B 형식), 5.1절과 Fig 13·14(256B 배치, 오류율, 형식 협상, CRC와 FEC의 비용), 6.1절(재전송 계층), 6.3절과 Table 4(대역폭)
- [CXL 4.0 웨비나 자료](https://computeexpresslink.org/wp-content/uploads/2025/12/CXL_4.0-Webinar_December-2025_FINAL.pdf)(2025-12-04) — 15쪽(속도, FEC·CRC, LOpt가 아끼는 시간), 17쪽(Streamlined Port), 22쪽(세대별 기능표)
- [QEMU v11.2.0 `cxl_type3.c`](https://github.com/qemu/qemu/blob/v11.2.0/hw/mem/cxl_type3.c), [pciutils v3.14.0 `header.h`](https://github.com/pciutils/pciutils/blob/v3.14.0/lib/header.h) — 상태 레지스터의 상수, `256BFlit`과 Link Status 2의 비트 정의

