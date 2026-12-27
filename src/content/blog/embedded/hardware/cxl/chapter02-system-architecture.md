---
title: "Ch 2: System Architecture — Type 1·2·3·MLD·MH-MLD"
slug: "embedded/hardware/cxl/chapter02-system-architecture"
date: 2026-05-16T09:02:00
description: "서버 세 대가 CXL 메모리 장치 하나를 나눠 쓰려면 무엇을 사야 할까요? 제품 설명서의 Type 1·2·3, MLD, MH-SLD, MH-MLD가 각각 무엇을 알려 주는지 풀고, 링크를 함께 쓸 때 서버마다 얼마를 받는지 계산해 고르는 기준을 정리합니다."
series: "CXL 4.0 Internals"
seriesOrder: 2
tags: [cxl, cxl-type, mld, mh-mld, bundled-port]
draft: false
topics: ["embedded", "embedded/hardware"]
---

## 한 줄 요약

> **Type 번호는 누가 누구의 메모리를 읽는지를 알려 주고, MLD와 multi-headed는 서버 몇 대가 어떤 길로 닿는지를 알려 줍니다.** Type 3라는 말만으로는 몇 대가 나눠 쓰는지 알 수 없습니다. 거꾸로 MLD와 multi-headed는 Type 3에만 있는 구성입니다. 여러 서버가 나눠 쓸 장치라면 둘째 답이 스위치가 필요한지를 정하고, 포트 수와 메모리 칩의 대역폭이 함께 서버마다 받을 몫을 정합니다.

## 어떤 문제를 푸는가

서버 A, B, C가 있습니다. 가끔 메모리가 모자라는데 모자라는 때가 서로 다릅니다. 그래서 512 GB짜리 CXL 메모리 장치 하나를 사서 셋이 나눠 쓰려고 합니다. 두 제품의 설명서에는 이렇게 적혀 있습니다.

- 제품 가: Type 3, MLD, x8 포트 1개
- 제품 나: Type 3, MH-SLD, x8 포트 4개

제품 가는 포트가 하나뿐인데 세 대를 연결할 수 있을까요? 제품 나는 포트가 넷이니 네 배 빠를까요? 이 글은 이 낱말들을 하나씩 풀어 세 서버의 답을 고릅니다. 두 제품은 설명을 위해 만든 것이고, 용어의 뜻은 CXL 컨소시엄의 [FMS 2023 튜토리얼](https://computeexpresslink.org/wp-content/uploads/2023/12/CXL_FMS-2023-Tutorial_FINAL.pdf)과 [CXL 소개 논문](https://arxiv.org/abs/2306.11227)을 따릅니다. 이 글에서 host는 장치에 연결된 서버를 가리킵니다.

## Type: 누가 누구의 메모리를 읽는가

CXL에는 프로토콜이 셋 있습니다([Ch 1](/blog/embedded/hardware/cxl/chapter01-cxl-position)). 설정에 쓰는 CXL.io는 모든 장치에 있고, 나머지 둘 가운데 무엇을 더하느냐가 Type입니다(소개 논문 3.1절).

| Type | 더하는 프로토콜 | 할 수 있는 일 | 예 |
|---|---|---|---|
| 1 | CXL.cache | 장치가 host의 메모리를 캐시에 담아 씀 | 스마트 NIC |
| 2 | CXL.cache, CXL.mem | 위의 일에 더해, host도 장치의 메모리를 읽고 씀 | GPU, FPGA 가속기 |
| 3 | CXL.mem | host가 장치의 메모리를 읽고 씀 | 메모리 확장 장치 |

host가 읽고 쓰도록 열어 준 장치의 메모리를 HDM(Host-managed Device Memory)이라고 합니다. HDM에도 종류가 있고, 캐시에 남은 사본을 누가 챙기느냐로 갈립니다. [Ch 3](/blog/embedded/hardware/cxl/chapter03-coherency-model)에서 다룹니다.

세 서버에 필요한 것은 메모리이므로 Type 3입니다. 그런데 Type 3라는 말에는 **몇 대가 나눠 쓸 수 있는지가 들어 있지 않습니다.** 서버 한 대에 꽂는 카드도, 여러 대가 나눠 쓰는 장치도 똑같이 Type 3입니다. Type을 고르는 기준은 [HBM·GDDR 심화 Ch 11](/blog/embedded/hardware/hbm/chapter11-cxl-device-types)에 자세히 있으니 여기서는 다음 질문으로 갑니다.

Type 1과 2를 고를 때는 다른 한도가 있습니다. host는 CXL.cache를 쓰는 장치를 구분해야 하는데, CXL 3.0 전에는 서버의 연결 구조 하나에 한 개만 둘 수 있었습니다. 3.0은 장치에 번호(CacheID)를 붙여 root port마다 16개까지로 늘렸습니다(소개 논문 5.4절).

## MLD와 multi-headed: 몇 대가 어떤 길로 닿는가

장치를 나눈 조각 하나를 LD(Logical Device)라고 합니다. 나누지 않은 보통 장치는 LD가 하나이므로 SLD(Single Logical Device)입니다. 여러 대가 쓰는 길은 둘이고, 둘 다 Type 3에만 있습니다(튜토리얼 29~30쪽).

![세 서버가 메모리 장치 하나를 나눠 쓰는 두 방법. 왼쪽 MLD는 세 서버가 CXL 스위치에 연결되고 스위치와 장치 사이의 링크 하나를 함께 쓴다. 오른쪽 MH-SLD는 서버마다 장치의 head 하나에 직접 연결된다. 두 장치 모두 안에 LD0, LD1, LD2가 있다](/images/blog/cxl/diagrams/ch02-two-ways.svg)

**MLD**(Multi-Logical Device)는 왼쪽입니다. 장치 하나를 LD 최대 16개로 나누고, 포트는 하나입니다. 서버 셋을 포트 하나에 꽂을 수는 없으므로 앞에 스위치가 있어야 합니다. 그것도 MLD를 지원하는 스위치여야 합니다(튜토리얼 26쪽). 스위치는 서버의 요청마다 LD 번호(LD-ID)를 붙여 장치로 보내고, 장치는 번호를 보고 어느 조각인지 압니다. 이 번호는 스위치와 장치 사이에서만 쓰입니다(소개 논문 4.1절).

어느 LD를 어느 서버에 줄지는 FM(Fabric Manager)이라는 관리 소프트웨어가 정합니다. 서버에 주는 16개와 별도로 FM만 접근하는 LD가 하나 있습니다. 링크와 장치를 관리하는 용도라 메모리는 배정되지 않습니다(튜토리얼 29쪽). MLD로 메모리를 나누는 방식은 CXL 2.0에서 나왔습니다(26쪽).

**multi-headed**는 오른쪽입니다. 장치에 포트가 여럿이고, 포트 하나를 head라고 부릅니다. 서버마다 head 하나에 직접 꽂습니다. CXL 3.0에서 새로 나온 구성이므로(30쪽), 설명서에서 지원 버전을 확인합니다. head 하나가 무엇으로 보이느냐에 따라 둘로 나뉩니다(튜토리얼 30~33쪽).

| 이름 | 포트 | 포트 하나의 모습 | 닿을 수 있는 서버 | 스위치 |
|---|---|---|---|---|
| SLD | 1 | LD 1개 | 한 번에 한 대 | 없어도 됨 |
| MLD | 1 | LD 최대 16개 | 최대 16대 | 필요 |
| MH-SLD | 여럿 | LD 1개 | head의 수까지 | 없어도 됨 |
| MH-MLD | 여럿 | LD 최대 16개 | head마다 최대 16대 | LD를 여럿 쓰려면 필요 |

이제 첫 질문에 답할 수 있습니다. 제품 가는 세 대를 연결할 수 있지만 **스위치와 FM을 함께 사야 합니다.** 설명서의 MLD는 장치가 나뉠 수 있다는 뜻일 뿐, 여러 대를 바로 꽂을 수 있다는 뜻이 아닙니다. 제품 나는 세 대를 바로 꽂고 head 하나가 남습니다. 제품 나도 서버 사이에서 용량을 옮기려면 관리 소프트웨어가 필요한데, [끝에서](#세-서버의-답) 다시 봅니다.

head 수보다 서버가 많으면 장치를 여러 개 엇갈려 연결하는 방법도 있습니다. [Octopus 논문](https://arxiv.org/abs/2501.09020v3)의 실험 장비가 그렇습니다. 포트가 둘인 장치 세 개로 서버 세 대를 이어, 어느 두 서버든 장치 하나를 함께 쓰게 했습니다(6.1절). 스위치는 필요 없지만 서버마다 장치 셋 가운데 둘에만 닿습니다. 남는 메모리가 닿지 않는 장치에 있으면 쓸 수 없습니다.

## 포트가 넷이면 네 배 빠를까

두 구성에서 서버마다 받는 대역폭을 계산합니다. 규칙은 단순합니다. 지나는 길마다 한도가 있고, 모자라면 똑같이 나눕니다. 덜 필요한 서버가 남긴 몫은 더 필요한 서버가 가져갑니다.

```python title="share.py"
# share.py - bandwidth each server gets from one memory device, in GB/s
def fair(wants, limit):
    """Split limit evenly, but never give more than what was asked."""
    got, left = {}, limit
    for i in sorted(range(len(wants)), key=lambda i: wants[i]):
        got[i] = min(wants[i], left / (len(wants) - len(got)))
        left -= got[i]
    return [round(got[i], 1) for i in range(len(wants))]


PORT = 30                                     # one x8 link
DRAM = 60                                     # all memory chips in the device together


def mld(wants, link=PORT, dram=DRAM):         # every server goes through one link
    return fair([min(w, PORT) for w in wants], min(link, dram))


def heads(wants, dram=DRAM):                  # one link per server
    return fair([min(w, PORT) for w in wants], dram)


row = "{:12}  {:12}  {:12}  {}".format
print(row("A, B, C want", "MLD, x8", "MLD, x16", "MH-SLD, x8 each"))
for wants in ([5, 5, 5], [5, 5, 30], [20, 20, 20], [30, 30, 30]):
    print(row(*(", ".join(f"{g:g}" for g in r)
                for r in (wants, mld(wants), mld(wants, 2 * PORT), heads(wants)))))

print("\nfour busy servers, total")
print(row("chips give", "MLD, x8", "MLD, x16", "MH-SLD, x8 each"))
busy = [30] * 4
for dram in (30, 60, 120):
    print(row(str(dram), *(f"{sum(r):g}" for r in
                      (mld(busy, PORT, dram), mld(busy, 2 * PORT, dram), heads(busy, dram)))))
```

`PORT`의 30은 x8 포트 하나의 읽기 대역폭입니다. Octopus 논문은 25~30 GiB/s로 적습니다(2절). 10억 바이트를 1 GB로 세면 약 27~32 GB/s이고, 여기서는 30으로 놓았습니다. `DRAM`의 60은 메모리 칩 쪽이 포트 두 개 몫만큼 나온다고 놓은 가정입니다.

```text
A, B, C want  MLD, x8       MLD, x16      MH-SLD, x8 each
5, 5, 5       5, 5, 5       5, 5, 5       5, 5, 5
5, 5, 30      5, 5, 20      5, 5, 30      5, 5, 30
20, 20, 20    10, 10, 10    20, 20, 20    20, 20, 20
30, 30, 30    10, 10, 10    20, 20, 20    20, 20, 20

four busy servers, total
chips give    MLD, x8       MLD, x16      MH-SLD, x8 each
30            30            30            30
60            30            60            60
120           30            60            120
```

위쪽 표부터 읽습니다.

- **모두 조금씩 쓰면 차이가 없습니다.** 합이 15 GB/s라 링크 하나로 충분합니다. 용량만 모자라는 서버들이라면 이 줄에 가깝습니다.
- **한 서버만 바쁘면 MLD의 x8이 먼저 모자랍니다.** C는 30을 원하지만 A와 B가 쓰고 남은 20을 받습니다. C의 성능이 다른 서버의 일에 따라 달라집니다.
- **셋이 20씩 원하면 MLD x8은 절반만 줍니다.** head를 나눈 쪽은 모두 20을 받습니다.
- **셋이 30씩 원하면 MH-SLD도 20만 줍니다.** head마다 30까지 보낼 수 있지만 뒤의 메모리 칩이 60밖에 못 내기 때문입니다. 스위치와 장치 사이를 x16으로 넓힌 MLD와 같아집니다.

둘째 질문의 답은 아래쪽 표에 있습니다. 서버 네 대가 모두 30씩 원할 때의 합입니다. 메모리 칩이 120을 낼 수 있으면 제품 나는 링크가 하나인 제품 가의 네 배를 보냅니다. 60이면 두 배이고, 30이면 똑같습니다. **포트가 넷이라 네 배가 되는 것이 아니라, 포트 뒤의 메모리 칩이 네 배를 낼 수 있을 때만 네 배가 됩니다.** 포트를 나누면 링크를 기다리지 않게 되지만 메모리 칩은 여전히 함께 씁니다. 설명서에서 포트 수와 메모리 채널 수를 같이 봐야 합니다.

이 계산에는 빠진 것이 있습니다. 실제 장치가 똑같이 나눠 준다는 보장은 없습니다. CXL 2.0은 장치가 응답에 자기 부하를 적어 보내면(DevLoad) host가 요청을 줄이도록 했고, FM이 LD마다 대역폭을 배정하는 명령도 있습니다(소개 논문 4.1, 4.2절). 살 장치와 서버가 이를 지원하는지 물어봅니다.

지연도 다릅니다. Octopus의 저자들은 포트가 둘인 장치에서 267 ns를 쟀고, 스위치를 거치면 220 ns 이상이 더해진다고 다른 자료를 인용해 적었습니다. [Ch 4](/blog/embedded/hardware/cxl/chapter04-pooling-gfam#서버가-늘면-연결-방식이-바뀝니다)의 표에서는 직접 연결과 스위치 한 단의 차이가 약 80 ns입니다. 그 표는 CXL을 소개한 논문이 부품마다 걸릴 시간을 더한 추정값입니다. 어느 쪽도 이 글에서 살 스위치를 잰 값이 아니므로, 스위치가 지연을 더한다는 것까지만 쓰고 크기는 제조사의 측정값으로 비교합니다. 다른 측정값은 [CXL.mem 지연·대역폭 실측](/blog/embedded/performance-engineering/part3-12-cxl-mem-latency#공개된-측정값을-한자리에-놓기)에 모아 두었습니다.

### 무엇이 함께 멈추는가

고장도 길을 따라갑니다. 그림에서 선 하나를 지워 보면 됩니다.

| 끊긴 곳 | MLD | MH-SLD |
|---|---|---|
| 서버 A의 케이블 | A만 | A만 |
| 장치의 링크(왼쪽 그림의 굵은 선) | 셋 모두 | 해당 없음 |
| 스위치 | 셋 모두 | 해당 없음 |
| 장치 자체 | 셋 모두 | 셋 모두 |

A만 끊겼을 때도 A에는 작은 일이 아닙니다. 쓰던 메모리가 갑자기 사라지면 서버에 오류가 나고 재부팅될 수 있습니다(Octopus 6.3.3절의 각주). 세 서버가 서로의 예비 서버라면 메모리 장치 하나에 모두 묶는 것 자체를 다시 생각해야 합니다.

## 서버에서는 무엇이 보일까

연결한 뒤에 서버 A에서 확인할 수 있는 것은 생각보다 적습니다.

| 알고 싶은 것 | A에서 볼 곳 |
|---|---|
| Type | `sudo lspci -vvv`의 `CXLCap:` 줄. `Cache+ IO+ Mem-`는 1, `Cache+ IO+ Mem+`는 2, `Cache- IO+ Mem+`는 3([Ch 6](/blog/embedded/hardware/cxl/chapter06-cxl-io)) |
| A에게 온 용량 | `cxl list -M -u`의 `ram_size`, `pmem_size` |
| 장치 전체 용량, 다른 서버의 몫, SLD인지 LD인지 | FM이나 제조사의 관리 도구 |

실제 출력은 이렇습니다. QEMU 게스트(Debian 13 arm64, 커널 6.12.116)에 256 MB짜리 Type 3를 두 대 붙이고 `cxl list -M -u`를 실행했습니다. 하나는 휘발성이고 하나는 전원이 꺼져도 남는 메모리입니다. 줄바꿈만 줄였습니다.

```json
[
  { "memdev":"mem1", "pmem_size":"256.00 MiB (268.44 MB)", "serial":"0x11",
    "host":"0000:10:00.0", "firmware_version":"BWFW VERSION 00" },
  { "memdev":"mem0", "ram_size":"256.00 MiB (268.44 MB)", "serial":"0x10",
    "host":"0000:0f:00.0", "firmware_version":"BWFW VERSION 00" }
]
```

`host`는 서버가 아니라 이 장치의 PCI 주소입니다. 몇 대가 나눠 쓰는 장치인지 알려 주는 항목은 없습니다. 일부러 그렇게 만들었기 때문입니다. LD는 host에게 보통의 Type 3 SLD로 보입니다(튜토리얼 29쪽). 덕분에 운영체제는 나뉜 장치인지 몰라도 되고, 대신 알 수도 없습니다. 512 GB 장치를 샀는데 `cxl list`에 128 GB만 나온다면 고장이 아니라 A의 LD가 128 GB인 것일 수 있습니다. FM의 배정부터 확인합니다.

Linux v6.12의 `cxl_pci` 드라이버는 메모리 장치의 표준 class code를 가진 것만 잡습니다([`pci.c:954-958`](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/pci.c#L954-L958)). 그래서 `cxl list`에 나오는 것은 Type 3이고, Type 1과 2는 제조사 드라이버가 맡습니다. Type 3가 등록되는 과정은 [Ch 11](/blog/embedded/hardware/cxl/chapter11-linux-driver)에 있습니다.

## Shared FAM — 같은 영역을 다중 host 공유

지금까지는 조각마다 주인이 하나였습니다. 한 조각을 여러 서버가 동시에 읽고 쓰는 구성도 있습니다. 앞의 것을 pooled FAM, 뒤의 것을 shared FAM이라고 부릅니다. FAM(Fabric-Attached Memory)은 여러 host가 닿을 수 있는 장치의 메모리입니다(튜토리얼 27쪽).

MLD나 multi-headed라는 이름은 이것도 알려 주지 않습니다. multi-headed 장치는 둘 다 할 수 있다고 소개되고(튜토리얼 30쪽), 어느 쪽으로 쓸지는 설정입니다. 세 서버는 용량만 필요하므로 pooled로 충분합니다. 데이터를 주고받으려고 shared를 쓰면 다른 서버의 캐시에 남은 예전 값을 누군가 치워야 합니다. 장치가 치우는 방식과 프로그램이 치우는 방식의 차이, 비우는 순서는 [Ch 4](/blog/embedded/hardware/cxl/chapter04-pooling-gfam)에서 코드로 봅니다.

용량만 나누려는 독자는 [세 서버의 답](#세-서버의-답)으로 건너뛰어도 됩니다. shared를 프로그램이 치우는 방식으로 쓰려면 두 가지를 먼저 확인합니다. 비우는 순서를 정확히 지켜도 CPU가 이 조건을 어기면 틀린 값을 읽습니다.

1. **CPU가 고치지 않은 줄을 되쓰지 않는가.** 읽기만 한 줄을 캐시에서 내보내며 메모리에 다시 쓰는 CPU라면, 그 사이 다른 서버가 쓴 값을 예전 값으로 덮습니다.
2. **비운 값이 장치까지 나가는가.** 캐시를 비우는 명령은 그 서버 안에서 모두가 같은 값을 보게 되는 지점까지만 보장합니다. 다른 서버에도 보인다는 뜻은 아닙니다.

둘 다 CPU마다 다릅니다. 커널 개발자 Jonathan Cameron은 Linux CXL 메일링 리스트에서 [이 문제를 설명하며](https://lkml.iu.edu/hypermail/linux/kernel/2405.1/00833.html)(2024-05-08), 한 번에 한 host만 접근하는 공유와 읽기 전용 공유를 넘어서는 방식은 아키텍처별 설명이 나와야 보장할 수 있다고 봤습니다. [이어진 답장](https://lkml.iu.edu/hypermail/linux/kernel/2405.2/05372.html)에는 1번을 하지 않는다고 알리는 기능 비트가 나오지만, 그 비트가 2번까지 보장하지는 않는다는 지적이 함께 있습니다. CPU 제조사의 문서에서 두 가지를 따로 확인합니다.

## 세 서버의 답

| 상황 | 고를 것 | 이유 |
|---|---|---|
| 서버가 head 수 이하이고 한 랙 안에 있음 | MH-SLD | 스위치가 더하는 지연이 없고, 링크를 서로 기다리지 않음 |
| 서버가 더 많거나 앞으로 늘어남 | 스위치 + MLD | 장치 하나를 16대까지 나눔. 장치 쪽 링크 폭을 서버들의 합에 맞춤 |
| 서버도 많고 링크도 모자람 | 스위치 + MH-MLD, 또는 스위치 뒤에 장치 여러 개 | 장치로 가는 길이 여럿 |
| 한 서버가 장치 하나를 늘 다 씀 | SLD | 나눌 것이 없음. 가장 단순함 |

A, B, C는 셋뿐이고 head가 넷이므로 제품 나, MH-SLD를 고릅니다. 네 번째 서버까지는 그대로 늘릴 수 있습니다. 다섯 번째가 예정돼 있다면 답이 바뀝니다.

**꽂는다고 몫이 저절로 옮겨 가지는 않습니다.** 세 서버는 모자라는 때가 서로 달라서 장치를 나누려 했습니다. A가 남긴 용량을 B로 옮기려면 스위치가 없어도 관리 소프트웨어가 필요합니다. multi-headed 장치에는 안의 LD를 모두 관리하는 창구인 LD Pool CCI가 있고, 관리 방식은 2.0의 MLD에서 쓰던 틀을 다시 씁니다(튜토리얼 31, 34쪽). MH-SLD 안에서 메모리를 다시 나누는 일도 FM의 역할입니다(38쪽). 제품 나가 이 기능을 지원하는지, FM을 누가 만들어 주는지가 아래 2번과 4번 질문입니다. 둘 다 답이 없다면 처음 정한 몫에 묶인 장치로 보고 삽니다.

케이블도 봅니다. Octopus 논문은 신호를 되살리는 부품 없이 쓸 수 있는 길이를 1.5 m 이하로 잡습니다(2절).

사기 전에 제조사에 물을 것은 다섯 가지입니다.

1. 몇 대가 **동시에** 연결되고, 그러려면 스위치가 필요한가
2. 조각의 최소 크기는 얼마이고, 서버를 켠 채로 바꿀 수 있는가
3. 포트의 합과 메모리 채널의 합 가운데 어느 쪽이 작은가
4. 배정을 바꾸는 FM은 누가 제공하는가
5. 한 서버가 재부팅하거나 케이블이 빠질 때 다른 서버에 영향이 있는가

둘째 질문의 "켠 채로 바꾸기"가 실제로 어떻게 끝나는지는 [Ch 13](/blog/embedded/hardware/cxl/chapter13-switching-fabric)에서 따라갑니다.

## 자주 하는 실수

### "포트가 여러 개면 여러 서버가 나눠 쓰는 장치다"

한 서버와의 연결을 넓히려고 포트를 여럿 두기도 합니다. CXL 4.0의 Bundled Port가 그렇습니다. 가속기의 포트 여럿을 묶어 host 하나와의 대역폭을 늘리는 기능이고, 메모리를 여러 서버에 나눠 주는 기능이 아닙니다. 컨소시엄은 2026년 1월의 [Q&A](https://computeexpresslink.org/blog/introducing-the-cxl-4-0-specification-webinar-qa-recap-4386/)(Q7)에서 이 묶음을 multi-headed 장치로 넓힐 계획이 없다고 답했습니다. 자세한 동작은 [Ch 5](/blog/embedded/hardware/cxl/chapter05-cxl-4-features)에 있습니다.

### "MLD는 여러 서버가 같은 데이터를 보는 장치다"

MLD는 장치를 나누는 방법이고, 같은 데이터를 함께 보는 것은 shared FAM입니다. LD마다 다른 구역을 준 보통의 구성이라면, A가 자기 LD에 쓴 값을 B가 읽을 길은 없습니다. 같은 구역을 여러 LD에 보여 주려면 shared로 따로 설정해야 합니다.

### "Type 3는 host의 요청에 답하기만 한다"

메모리 확장 장치는 대개 그렇습니다. HDM-DB라는 종류의 메모리를 가진 Type 3는 host에게 사본을 돌려 달라고 먼저 요청할 수 있습니다. 이때도 CXL.cache는 쓰지 않습니다. [Ch 3](/blog/embedded/hardware/cxl/chapter03-coherency-model)에서 봅니다.

## 정리

- Type은 프로토콜의 조합입니다. 나눠 쓸 수 있는지는 SLD, MLD, MH-SLD, MH-MLD를 봅니다.
- MLD는 포트가 하나라 여러 서버가 쓰려면 스위치가 필요합니다. MH-SLD는 head 수만큼 직접 꽂습니다. 서버 사이에서 용량을 옮기려면 어느 쪽이든 FM이 필요합니다.
- 링크가 하나면 바쁜 서버가 이웃의 몫에 영향을 줍니다. head를 나누면 링크는 따로 쓰지만 메모리 칩은 함께 씁니다. 포트 수만큼 빨라지는지는 메모리 칩의 대역폭에 달렸습니다.
- 서버에서는 자기 몫만 보입니다. 용량이 작게 보이면 FM의 배정부터 확인합니다.

## 다음 편

[Ch 3: 메모리 일관성 모델 — HDM-DB·HDM-D·Bias·BISnp](/blog/embedded/hardware/cxl/chapter03-coherency-model)에서는 장치가 자기 메모리의 값을 고칠 때 host의 캐시에 남은 사본을 어떻게 기억하고 거두는지 봅니다.

## 관련 항목

- [Ch 4: Pooling·GFAM·Fabric](/blog/embedded/hardware/cxl/chapter04-pooling-gfam) — 나눠 쓰기에서 함께 쓰기로 갈 때 달라지는 코드와, 16대를 넘는 구성
- [Ch 13: Switching·Fabric Manager](/blog/embedded/hardware/cxl/chapter13-switching-fabric) — FM이 LD를 붙이고 거두는 명령의 순서
- [HBM·GDDR 심화 Ch 12](/blog/embedded/hardware/hbm/chapter12-cxl-pooling-fabric) — 나눠 쓰면 메모리를 얼마나 덜 사도 되는지 계산

## 시리즈 자료 출처 안내

용어와 한도는 CXL 컨소시엄의 FMS 2023 튜토리얼과 소개 논문(arXiv 2306.11227), 장치의 측정값과 연결 사례는 Octopus 논문(arXiv 2501.09020v3), 서버에서 보이는 것은 Linux v6.12와 pciutils 3.13.0의 소스를 근거로 합니다. 대역폭 표는 측정값이 아니라 계산입니다. 시리즈 전체의 자료 정책은 [Ch 1](/blog/embedded/hardware/cxl/chapter01-cxl-position#시리즈-자료-출처-안내)에 있습니다.
