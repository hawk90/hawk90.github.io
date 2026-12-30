---
title: "Ch 1: CXL의 자리와 진화 — 1.1에서 4.0까지"
slug: "embedded/hardware/cxl/chapter01-cxl-position"
date: 2026-05-16T09:01:00
description: "CXL 2.0 서버에 CXL 3.2 메모리 카드를 꽂으면 무엇을 얻고 무엇을 잃을까요? 세대마다 넓어진 것과 버전 번호가 약속하지 않는 것을 나누고, 하려는 일에 맞는 세대를 고르는 기준을 정리합니다."
series: "CXL 4.0 Internals"
seriesOrder: 1
tags: [cxl, pcie, memory, interconnect]
draft: false
topics: ["embedded", "embedded/hardware"]
---

## 한 줄 요약

> CXL의 버전은 그 세대에서 **할 수 있게 된 일**을 알려 줄 뿐, 카드가 그 일을 한다거나 그 속도로 돈다고 약속하지 않습니다. 서버와 카드의 세대가 다르면 낮은 쪽에 맞춰집니다.

## 어떤 문제를 푸는가

분석 서버 한 대에 메모리가 200 GB쯤 모자랍니다. DIMM 슬롯은 꽉 찼고, 앞면에 PCIe로 연결된 E3.S 자리가 남아 있습니다. 서버 설명서에는 "CXL 2.0 지원"이라고 적혀 있습니다. 메모리 카드를 찾아보니 [삼성전자의 제품 페이지](https://semiconductor.samsung.com/cxl-memory/cmm-d/)에 256 GB 카드가 두 가지 있습니다. MD220은 CXL 2.0, MD310은 CXL 3.2와 PCIe 6.0을 지원하고 최대 72 GB/s라고 합니다(2026년 12월 확인).

3.2 카드를 사면 더 빠를까요? 2.0 서버에 꽂히기는 할까요? 내년에 이 메모리를 서버 두 대가 나눠 쓰려면 지금 무엇을 골라야 할까요? 이 글은 이 서버를 따라가며 세대 번호를 읽는 법을 설명합니다.

CXL(Compute Express Link)은 PCIe의 배선과 슬롯을 그대로 쓰면서 메모리와 캐시를 다루는 프로토콜을 더한 연결 규격입니다. 이 시리즈는 그 구조와 Linux에서의 모습을 15편으로 다룹니다. PCIe 장치가 어떻게 발견되는지, 캐시와 물리 주소가 무엇인지 아는 독자를 생각하고 썼습니다. 앞으로 "소개 논문"은 CXL 1.0부터 3.0까지를 설명한 [An Introduction to the Compute Express Link (CXL) Interconnect](https://arxiv.org/abs/2306.11227)를 가리킵니다.

## PCIe 카드의 메모리는 왜 서버의 메모리가 되지 못하나

PCIe 카드에 DRAM을 달아도 CPU는 그 공간을 BAR(Base Address Register)라는 창으로 봅니다. 레지스터를 읽고 쓰는 데 맞는 창이라서, 운영체제가 프로그램에 나눠 주는 일반 메모리로 쓰지 않습니다. 큰 데이터는 DMA(Direct Memory Access)로 복사합니다. DMA 버퍼의 캐시를 하드웨어가 맞춰 주는 플랫폼도 많지만, 그때도 카드는 **복사본**을 받습니다([Linux DMA HOWTO](https://docs.kernel.org/6.12/core-api/dma-api-howto.html)).

CXL은 두 가지를 더합니다. CPU가 카드의 메모리를 자기 메모리처럼 읽고 쓰는 길과, 카드가 서버 메모리의 일부를 자기 캐시에 담아 두는 길입니다. PCIe에서 하던 일까지 합쳐 프로토콜이 셋입니다(소개 논문 3.1절).

| 프로토콜 | 하는 일 | 누가 쓰는가 |
|---------|--------|----------|
| **CXL.io** | PCIe와 같은 일. 장치 발견, 설정, 상태 보고, DMA | 모든 CXL 장치. 빠질 수 없음 |
| **CXL.cache** | 장치가 서버 메모리를 자기 캐시에 담음 | Type 1, Type 2 |
| **CXL.mem** | CPU가 장치의 메모리를 load와 store로 읽고 씀 | Type 2, Type 3 |

Type은 장치의 종류입니다. 자기 메모리를 내놓지 않는 가속기가 Type 1, 메모리도 내놓는 가속기가 Type 2, 메모리만 늘려 주는 카드가 Type 3입니다. 앞의 두 카드는 모두 Type 3이므로 CXL.io와 CXL.mem만 씁니다. Type의 구분은 1.0부터 있었고 세대 번호와는 다른 정보입니다.

![CXL.io는 자기 transaction·link 계층을, CXL.cache와 CXL.mem은 link 계층을 함께 쓴다. 두 갈래가 ARB/MUX에서 만나 PCIe 물리 계층 하나로 나간다](/images/blog/cxl/diagrams/ch01-two-stacks.svg)

세 프로토콜은 링크 하나를 나눠 씁니다. CXL.io가 한 갈래, CXL.cache와 CXL.mem이 다른 한 갈래로 내려오고, ARB/MUX(arbiter/multiplexer)가 두 갈래를 번갈아 물리 계층으로 보냅니다(소개 논문 6.1절). 물리 계층은 PCIe의 것입니다. 그래서 **CXL의 최고 속도는 바탕이 된 PCIe 세대를 따라갑니다**. PCIe 5.0의 32 GT/s, 6.0의 64 GT/s, 7.0의 128 GT/s가 CXL에 그대로 나타납니다.

PCIe와 CXL을 겸하는 이 물리 계층을 Flex Bus라고 부릅니다. 포트는 언제나 PCIe처럼 2.5 GT/s에서 연결을 시작하고, 양쪽이 모두 CXL을 지원할 때만 CXL로 넘어갑니다(3절). 한쪽이라도 아니면 PCIe로 남습니다. 슬롯 모양이 맞아도 서버의 그 포트가 CXL을 지원하지 않으면 메모리는 늘지 않습니다.

## 세대마다 무엇이 넓어졌나

두 카드의 번호인 2.0과 3.2가 어디쯤인지 전체 표에서 봅니다.

| 세대 | 공개 | 최고 속도 | 새로 할 수 있게 된 일 |
|------|------|-----------|------------------------|
| **1.0** | 2019년 3월 | 32 GT/s | 서버 한 대에 메모리 카드나 가속기를 직접 연결 |
| **1.1** | 2019년 9월 | 32 GT/s | 규격 적합성 시험 방법 추가 |
| **2.0** | 2020년 11월 | 32 GT/s | switch 한 단으로 여러 서버가 장치를 **나눠 가짐**, 운영 중 교체(hot-plug), 링크 암호화(IDE) |
| **3.0** | 2022년 8월 | 64 GT/s | 여러 단의 switch, 여러 서버가 같은 데이터를 **함께 봄**, 데이터를 담는 상자(flit)가 68B에서 256B로 커짐 |
| **3.1** | 2023년 11월 | 64 GT/s | 큰 switch 망의 관리 방법, 가속기가 다른 장치의 메모리를 직접 읽음, 가상 머신을 위한 메모리 보호(TSP) |
| **3.2** | 2024년 12월 | 64 GT/s | 자주 쓰는 페이지를 장치가 세어 줌(CHMU), 운영 중 펌웨어 교체 |
| **4.0** | 2025년 11월 | 128 GT/s | 링크 여럿을 한 장치로 묶음(Bundled Port), 레인 2개짜리 장치, 부팅 때의 메모리 수리 |

공개 시기는 컨소시엄의 [4.0 웨비나 자료](https://computeexpresslink.org/wp-content/uploads/2025/12/CXL_4.0-Webinar_December-2025_FINAL.pdf) 3쪽 연표를 따랐습니다. 기능은 소개 논문 4절과 5절, [3.1 웨비나 자료](https://computeexpresslink.org/wp-content/uploads/2024/03/CXL_3.1-Webinar-Presentation_Feb_2024.pdf), [3.2 발표문](https://computeexpresslink.org/wp-content/uploads/2024/12/CXL_3.2-Spec-Announcement_FINAL-1.pdf), [4.0 발표문](https://computeexpresslink.org/wp-content/uploads/2025/11/CXL_4.0-Specification-Release_FINAL_Website-Copy.pdf)과 [4.0 백서](https://computeexpresslink.org/wp-content/uploads/2025/11/CXL_4.0-White-Paper_FINAL.pdf)에서 골랐습니다. 모든 기능을 적은 표는 아닙니다.

세 번의 큰 변화는 방향이 서로 다릅니다. 2.0과 3.0은 메모리에 닿는 서버의 수를 늘렸고, 3.0과 4.0은 링크의 속도를 올렸습니다. 1.x와 2.0 사이에는 속도 차이가 없습니다. 서버 한 대에 카드 한 장을 꽂는 우리에게 2.0의 switch와 3.0의 공유는 당장 쓸 일이 없는 기능입니다.

flit은 CXL이 데이터를 담아 보내는 고정 크기 상자입니다. 2.0까지는 68B 하나였고 3.0에서 256B가 더해졌습니다. 4.0은 256B flit을 그대로 이어받고, 3.x부터 1.0까지의 하위 호환도 유지합니다(4.0 발표문). 새 프로토콜로 갈아탄 것이 아니라 속도와 연결 방법을 넓힌 세대입니다. 발표문은 두 배의 대역폭을 "zero added latency"로 얻는다고 하지만, 컨소시엄의 설명이지 장치를 잰 값은 아닙니다. 4.0이 필요한지는 [Ch 5](/blog/embedded/hardware/cxl/chapter05-cxl-4-features)에서 계산으로 가립니다.

## 2.0 서버에 3.2 카드를 꽂으면

먼저 모양을 봅니다. 제품 페이지는 두 제품을 모두 E3.S 2T로 적습니다. SSD처럼 서버 앞면에 끼우는 모양이라 카드형 PCIe 슬롯에는 꽂을 수 없습니다. 카드형 슬롯만 남은 서버라면 버전을 따지기 전에 모양이 맞는 다른 제품을 찾습니다.

우리 서버에는 맞는 자리가 있으니 꽂히고, 메모리로 쓸 수 있어야 합니다. 3.2 발표문은 앞선 모든 규격과의 하위 호환을 밝힙니다. 다만 두 쪽이 모두 할 수 있는 수준으로 내려갑니다. 소개 논문 5절에 적힌 flit 선택 규칙은 이렇습니다.

- 68B flit은 모든 CXL 장치가 지원해야 합니다.
- 64 GT/s를 지원하는 장치는 256B flit도 지원해야 합니다.
- 양쪽 장치와 그 사이의 신호 중계 칩(retimer)까지 모두 256B를 지원하면 256B, 하나라도 아니면 68B를 씁니다.

속도와 레인 수도 양쪽이 함께 지원하는 값이 됩니다. 레인이 8개인 카드라고 가정하고 규칙을 적용하면 다음과 같습니다. 대역폭은 `속도 × 레인 수 ÷ 8`로 계산한 한 방향의 원시 값이고, 장치를 잰 결과가 아닙니다.

| 서버 | 카드 | 속도 | flit | 한 방향 원시 대역폭 |
|---|---|---|---|---|
| 2.0, 32 GT/s | 2.0, 32 GT/s | 32 GT/s | 68B | 32 GB/s |
| 2.0, 32 GT/s | 3.2, 64 GT/s | 32 GT/s | 68B | 32 GB/s |
| 3.x, 64 GT/s | 2.0, 32 GT/s | 32 GT/s | 68B | 32 GB/s |
| 3.x, 64 GT/s | 3.2, 64 GT/s | 64 GT/s | 256B | 64 GB/s |

둘째 줄이 우리 서버입니다. **3.2 카드를 사도 링크는 2.0 카드와 똑같이 움직입니다.** 카드의 72 GB/s는 서버까지 바꿔야 의미가 생깁니다. 이 값은 표의 64 GB/s보다도 큽니다. 제품 페이지에 레인 수와 읽기·쓰기 비율이 없어 표와 바로 비교할 수 없으니, 견적을 받을 때 두 가지를 묻습니다. 실제로 얻는 값은 원시 값보다 작고, 32 GT/s x8 링크로 잰 장치의 값은 [HBM Ch 9](/blog/embedded/hardware/hbm/chapter09-cxl-mem)에 있습니다.

속도만 내려가는 것이 아닙니다. 컨소시엄의 [3.x 웨비나 자료](https://computeexpresslink.org/wp-content/uploads/2025/02/CXL_Q1-2025-Webinar-Presentation_FINAL.pdf) 21쪽 비교표는 메모리 공유, 개선된 일관성, fabric(여러 switch로 이은 망) 기능에 "256-byte flit"이라는 조건을 붙입니다. 68B로 내려간 링크에서는 카드가 지원하더라도 이 기능들을 쓸 수 없습니다. 반대로 3.2의 CHMU나 펌웨어 교체는 이 표에 flit 조건이 없습니다. 이런 기능은 링크보다 운영체제의 드라이버가 지원하는지에 달려 있으므로 따로 묻습니다.

## 버전은 기능 목록이 아닙니다

"CXL 2.0 카드이니 두 서버가 나눠 쓸 수 있겠지"라는 추측도 틀릴 수 있습니다. 2.0에는 장치 하나를 최대 16조각으로 나누는 MLD(Multi-Logical Device)가 있습니다. 조각내지 않고 통째로 한 서버에 주는 SLD(Single-Logical Device)도 똑같이 2.0 장치입니다(소개 논문 4절). 어느 쪽인지는 버전이 아니라 장치의 능력 비트가 말합니다.

다음은 QEMU 11.1.3이 흉내 낸 Type 3 장치를 Debian 13 게스트에서 `lspci -vvv`로 읽은 결과의 일부입니다. DVSEC(Designated Vendor-Specific Extended Capability)은 CXL이 PCIe 설정 공간 안에 자기 정보를 두는 자리입니다. 그 가운데 ID 0007이 Flex Bus의 것입니다([Linux v6.12 `cxlpci.h`](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/cxlpci.h#L47-L48)).

```text
Capabilities: [17c v1] Designated Vendor-Specific: Vendor=1e98 ID=0007 Rev=2 Len=32: CXL
	PCIe DVSEC for Flex Bus Port
	FBCap:	Cache- IO+ Mem+ 68BFlit+ MltLogDev- 256BFlit- PBRFlit-
	FBCtl:	Cache- IO+ Mem- SynHdrByp- DrftBuf- 68BFlit- MltLogDev- RCD- Retimer1- Retimer2- 256BFlit- PBRFlit-
	FBSta:	Cache- IO+ Mem+ SynHdrByp- DrftBuf- 68BFlit+ MltLogDev- 256BFlit- PBRFlit-
```

| 줄 | 뜻 | 이 장치 |
|---|---|---|
| `FBCap` | 장치가 할 수 있는 것 | io와 mem 가능. `MltLogDev-`이므로 나눠 줄 수 없는 장치 |
| `FBCtl` | 켜 달라고 설정한 것 | io만 |
| `FBSta` | 연결된 뒤 실제로 켜진 것 | io와 mem, 68B flit |

카드가 도착하면 카드가 꽂힌 포트부터 봅니다. 포트의 주소는 `readlink -f /sys/bus/pci/devices/0000:0f:00.0`이 돌려주는 경로에서 카드 바로 앞의 이름입니다. 포트의 `DLActive`가 `+`인지 확인하고, 그 포트의 `FBSta`에 `Mem+`가 있는지로 CXL로 연결됐는지 판정합니다. 같은 명령을 포트와 카드의 주소로 한 번씩 실행해 속도도 비교합니다. 주소 `0f:00.0`은 자기 장치의 것으로 바꿉니다.

```bash
sudo lspci -vvv -s 0f:00.0 | grep -E 'LnkCap:|LnkSta:|DLActive|FBCap:|FBSta:'
```

`LnkCap`은 카드의 최고 속도, `LnkSta`는 지금 속도입니다. `LnkCap`이 64 GT/s인데 `LnkSta`가 32 GT/s라면 우리 서버에서는 정상입니다. 양쪽이 모두 64 GT/s를 지원하는데 이렇게 나오면 슬롯 배선, retimer, 펌웨어 설정을 의심합니다. `FBSta`가 `Cache-`이고 `Mem-`이거나 Flex Bus 항목이 없으면 PCIe로만 붙은 것입니다. 원인을 찾는 순서는 [Embedded Debugging Ch 8](/blog/tools/debugging/embedded/chapter08-cxl-link-debug)에 있습니다. CXL 1.1 방식으로 연결한 서버에서는 `LnkCap`과 `LnkSta`에 해당하는 레지스터가 설정 공간 밖에 숨기도 합니다. 그런 서버라면 `lspci`에 속도가 없다는 것만으로 실패라고 단정하지 않습니다([Linux v6.12 성숙도 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/driver-api/cxl/maturity-map.rst)).

위 출력에서 읽는 법만 가져가고 값은 믿지 않습니다. QEMU에는 연결 협상이 없고 이 값들은 소스에 적힌 상수입니다([`cxl_type3.c` 408~413행](https://github.com/qemu/qemu/blob/v11.1.3/hw/mem/cxl_type3.c#L408-L413)). `FBCtl`에서 꺼진 mem이 `FBSta`에서 켜져 있는 것도 그 때문입니다. `lspci`의 `256BFlit`은 256B flit 가운데 지연을 줄인 변형만 가리키므로, `256BFlit-`를 보고 256B가 아니라고 읽지도 않습니다. 정확히 가리는 방법은 [Ch 9](/blog/embedded/hardware/cxl/chapter09-flit-format#lspci의-256bflit은-lopt를-뜻합니다)에 있습니다.

## 카드가 할 수 있어도 Linux가 못 하는 일

규격과 카드가 모두 지원해도 마지막에 운영체제가 남습니다. Linux는 CXL 기능마다 0점부터 3점까지 스스로 점수를 매긴 문서를 커널 소스에 둡니다. 3점은 완성, 2점은 흔한 경우에 잘 동작함, 1점은 초기 단계, 0점은 아직 없음입니다. 다음은 [v6.12의 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/driver-api/cxl/maturity-map.rst)에서 옮긴 점수입니다.

| 하려는 일 | 규격에 들어온 세대 | v6.12의 점수 |
|---|---|---|
| 서버 한 대에 메모리를 늘림 | 1.0 | 2 (주소 구간 찾기, 주소 변환 설정) |
| switch 뒤의 장치를 찾음 | 2.0 | 2 |
| 나눠 받은 조각을 운영 중에 붙임 | 2.0 | 1 |
| 받은 용량을 운영 중에 늘리고 줄임(DCD) | 3.0 | 0 |
| 여러 서버가 같은 데이터를 함께 봄 | 3.0 | 0 |
| 가속기의 메모리를 표준 방식으로 등록(Type 2) | 1.0 | 0 |

규격이 나온 순서와 쓸 수 있게 된 순서가 다릅니다. 1.0부터 있던 Type 2가 0점이고, 2.0의 조각 붙이기는 1점입니다. 점수는 커널 버전마다 바뀌므로 자기가 쓸 커널의 문서를 엽니다. 0점이어도 제조사가 자기 드라이버로 지원할 수 있으니, 그때는 어떤 커널에서 시험했는지 묻습니다.

2점인 "메모리 늘리기"도 카드가 보인다고 끝나지 않습니다. 앞의 QEMU 게스트에서는 카드가 `cxl list -M`에 `mem0`으로 나왔지만, `numactl -H`가 보여 준 CXL 쪽 노드는 `size: 0 MB`였습니다. 카드의 메모리를 CPU 주소에 잇는 구간(region)을 만들어 켜야 하는데, 이 arm64 게스트에서는 커널이 CPU 캐시를 비울 방법이 없어 켜는 단계를 `-ENXIO`로 거절했습니다. v6.12에서 이 기능은 x86에만 있습니다. x86 서버에서 노드가 생기는 과정은 [HBM Ch 9](/blog/embedded/hardware/hbm/chapter09-cxl-mem)에 있습니다. 

서버의 펌웨어도 거들어야 합니다. Linux는 CXL에 쓸 주소 구간을 ACPI(Advanced Configuration and Power Interface)의 CEDT(CXL Early Discovery Table)라는 표에서 읽습니다([`acpi.c` 859행](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/acpi.c#L859)). 어디서 멈췄는지 찾는 순서는 [Ch 12](/blog/embedded/hardware/cxl/chapter12-qemu-emulation#어디서-멈췄는지-찾는-순서)에, 거절된 이유는 [Ch 11](/blog/embedded/hardware/cxl/chapter11-linux-driver#실제로-막힌-지점--cache-무효화)에 있습니다.

## 처음의 서버라면

2.0 카드로 충분합니다. 필요한 일은 "서버 한 대에 메모리를 늘림"이고, 3.2 카드를 꽂아도 링크가 32 GT/s와 68B flit으로 내려가기 때문입니다. 64 GT/s 서버로 바꿀 계획이 있고 그때 카드를 옮겨 쓸 생각이라면 3.2 카드가 맞습니다.

내년에 두 서버가 나눠 쓸 계획이라면 버전이 아니라 장치의 종류를 봐야 합니다. switch와 MLD를 쓰거나, 서버마다 따로 꽂는 포트를 가진 multi-headed 장치를 씁니다. 고르는 방법은 [Ch 2](/blog/embedded/hardware/cxl/chapter02-system-architecture)에서 계산합니다. 지금 살 보통의 SLD 카드는 switch를 거쳐도 한 번에 한 서버의 것입니다.

| 하려는 일 | 필요한 최소 세대 | 설명서와 제조사에서 확인할 것 | 읽을 장 |
|---|---|---|---|
| 서버 한 대의 용량을 늘림 | 1.0. 운영 중 교체까지 원하면 2.0 | 서버의 그 자리와 제품의 모양(카드형, E3.S 등)이 같은가, 그 자리가 CXL Type 3을 지원하는가, 속도와 레인 수 | [HBM Ch 9](/blog/embedded/hardware/hbm/chapter09-cxl-mem) |
| 여러 서버가 용량을 나눔 | switch를 쓰면 2.0, multi-headed 장치는 3.0에서 정의 | MLD인가 multi-headed인가, 나누는 관리 소프트웨어를 누가 주는가 | [Ch 2](/blog/embedded/hardware/cxl/chapter02-system-architecture), [Ch 13](/blog/embedded/hardware/cxl/chapter13-switching-fabric) |
| 여러 서버가 같은 데이터를 봄 | 하드웨어가 캐시를 맞춰 주려면 3.0 | 모든 구간이 256B flit인가, 커널이 지원하는가 | [Ch 4](/blog/embedded/hardware/cxl/chapter04-pooling-gfam) |
| 링크 대역폭이 모자람 | 64 GT/s는 3.0, 128 GT/s는 4.0 | 서버, 카드, retimer가 모두 그 속도인가 | [Ch 5](/blog/embedded/hardware/cxl/chapter05-cxl-4-features) |
| 가속기가 서버 메모리를 캐시함 | 1.0 | Type 1이나 2인가, 제조사 드라이버가 있는가 | [Ch 7](/blog/embedded/hardware/cxl/chapter07-cxl-cache) |

확인할 것의 답이 "모른다"이면 그 기능은 없는 것으로 보고 결정합니다. 이 표의 계산과 순서는 공개된 규칙에서 끌어낸 것이므로, 실제로 쓸 서버와 카드의 조합은 제조사의 호환 목록이나 시험용 장비로 확인합니다.

## 자주 하는 실수

### "PCIe 슬롯에 꽂히면 CXL로 동작한다"

슬롯은 같아도 CPU의 그 포트, 펌웨어 설정, 카드가 모두 CXL을 지원해야 합니다. 하나라도 빠지면 PCIe 장치로만 보이거나 메모리 구간이 만들어지지 않습니다.

### "숫자가 큰 카드가 더 빠르다"

지금 링크의 속도는 서버와 카드 가운데 낮은 쪽이 정합니다. 속도를 정하는 것도 CXL 버전이 아니라 지원하는 GT/s와 레인 수입니다. 견적서에는 버전, 속도, 레인 수를 따로 적어 달라고 합니다.

## 정리

- CXL은 PCIe의 물리 계층 위에서 CXL.io, CXL.cache, CXL.mem을 함께 보냅니다. 메모리 카드는 io와 mem만 씁니다.
- 2.0은 나누기, 3.0은 함께 보기와 64 GT/s, 4.0은 128 GT/s와 링크 묶기를 더했습니다.
- 세대가 다른 서버와 카드는 낮은 쪽의 속도와 flit으로 연결됩니다. 256B flit이 필요한 기능도 함께 사라집니다.
- 버전만으로는 나눠 쓸 수 있는지 알 수 없습니다. 능력 비트, 제조사의 답, 커널의 성숙도 문서를 차례로 봅니다.

## 이 시리즈의 구성

앞에서부터 읽지 않아도 됩니다. 지금 가진 질문에 가까운 장에서 시작하고, 모르는 말이 나오면 앞 장으로 돌아옵니다.

| 장 | 다루는 것 |
|----|------|
| Ch 1 | 어느 세대가 필요한가(이 글) |
| [Ch 2](/blog/embedded/hardware/cxl/chapter02-system-architecture) | Type 1, 2, 3과 여러 서버가 나누는 장치의 종류 |
| [Ch 3](/blog/embedded/hardware/cxl/chapter03-coherency-model) | CPU 캐시와 장치 메모리를 어떻게 맞추나 |
| [Ch 4](/blog/embedded/hardware/cxl/chapter04-pooling-gfam) | 나눠 쓰기와 함께 쓰기의 차이 |
| [Ch 5](/blog/embedded/hardware/cxl/chapter05-cxl-4-features) | 물리 계층의 속도와 폭, CXL 4.0이 필요한 경우 |
| [Ch 6](/blog/embedded/hardware/cxl/chapter06-cxl-io) | CXL.io, 장치가 자기를 소개하는 방법 |
| [Ch 7](/blog/embedded/hardware/cxl/chapter07-cxl-cache) | CXL.cache, 장치와 CPU가 값을 함께 고칠 때 |
| [Ch 8](/blog/embedded/hardware/cxl/chapter08-cxl-mem) | CXL.mem, 읽기 하나가 장치에 닿기까지 |
| [Ch 9](/blog/embedded/hardware/cxl/chapter09-flit-format) | flit의 형식, 오류가 났을 때의 재전송 |
| [Ch 10](/blog/embedded/hardware/cxl/chapter10-arb-mux) | ARB/MUX, 두 갈래가 링크를 나누는 방법 |
| [Ch 11](/blog/embedded/hardware/cxl/chapter11-linux-driver) | Linux 드라이버의 발견부터 메모리 노출까지 |
| [Ch 12](/blog/embedded/hardware/cxl/chapter12-qemu-emulation) | QEMU로 장치 없이 실습 |
| [Ch 13](/blog/embedded/hardware/cxl/chapter13-switching-fabric) | switch와 Fabric Manager로 메모리를 붙이고 떼기 |
| [Ch 14](/blog/embedded/hardware/cxl/chapter14-security) | 링크 암호화와 장치 인증 |
| [Ch 15](/blog/embedded/hardware/cxl/chapter15-ras-performance) | 오류 기록, 성능 판정 |

## 다음 편

[Ch 2: System Architecture](/blog/embedded/hardware/cxl/chapter02-system-architecture)에서는 서버 세 대가 메모리 장치 하나를 나눠 쓰려면 무엇을 사야 하는지 계산합니다.

## 관련 항목

- [HBM·GDDR 심화 Ch 9: CXL.mem 분석](/blog/embedded/hardware/hbm/chapter09-cxl-mem) — 카드 한 장을 살지, SSD와 비교해 결정합니다.
- [HBM·GDDR 심화 Ch 12: 메모리 풀링과 데이터센터 토폴로지](/blog/embedded/hardware/hbm/chapter12-cxl-pooling-fabric) — 여러 서버가 나누면 얼마나 아끼는지 봅니다.
- [Embedded Performance Engineering Ch 29: CXL Interconnect 분석](/blog/embedded/performance-engineering/part3-11-cxl-interconnect) — DMA로 복사하는 것과 CXL로 직접 읽는 것을 비교합니다.
- [Modern Embedded Recipes 11-15: PCIe에서 CXL로](/blog/embedded/modern-recipes/part11-15-pcie-to-cxl) — Flex Bus DVSEC을 바이트에서 직접 읽습니다.
- [Embedded Security Ch 11: PCIe·CXL IDE 분석](/blog/embedded/embedded-security/chapter11-pcie-cxl-ide) — 링크 암호화가 막는 것과 못 막는 것을 다룹니다.
- [Bootloader Internals Ch 35: UEFI의 CXL 초기화](/blog/embedded/bootloader/chapter35-uefi-cxl-init) — CEDT를 펌웨어 쪽에서 풉니다.

## 시리즈 자료 출처 안내

이 시리즈가 함께 쓰는 자료와 그 버전입니다. 장마다 더 쓴 자료는 그 장에 적습니다. CXL 규격 자체는 [컨소시엄 사이트](https://computeexpresslink.org/)에서 받을 수 있으며, 제품을 설계하거나 검증할 때는 해당 버전의 규격을 직접 확인합니다.

- [An Introduction to the Compute Express Link (CXL) Interconnect](https://arxiv.org/abs/2306.11227): CXL 1.0부터 3.0까지의 프로토콜, flit, 지연 설명의 기준입니다. 본문에서는 "소개 논문"이라고 부릅니다.
- 컨소시엄 발표 자료: [FMS 2023 튜토리얼](https://computeexpresslink.org/wp-content/uploads/2023/12/CXL_FMS-2023-Tutorial_FINAL.pdf), [Hot Chips 2022 Coherence Deep Dive](https://hc34.hotchips.org/assets/program/tutorials/CXL/Hot%20Chips%202022%20CXL3%20Coherence%20Deep%20Dive.pdf), [CXL 3.1 백서](https://computeexpresslink.org/wp-content/uploads/2023/12/CXL_3.1-White-Paper_FINAL.pdf)와 [3.1 웨비나 자료](https://computeexpresslink.org/wp-content/uploads/2024/03/CXL_3.1-Webinar-Presentation_Feb_2024.pdf).
- [CXL 3.2 발표문](https://computeexpresslink.org/wp-content/uploads/2024/12/CXL_3.2-Spec-Announcement_FINAL-1.pdf)(2024-12-03)과 [3.x 웨비나 자료](https://computeexpresslink.org/wp-content/uploads/2025/02/CXL_Q1-2025-Webinar-Presentation_FINAL.pdf): 3.2에서 추가된 기능의 기준입니다.
- [CXL 4.0 발표문](https://computeexpresslink.org/wp-content/uploads/2025/11/CXL_4.0-Specification-Release_FINAL_Website-Copy.pdf), [CXL 4.0 백서](https://computeexpresslink.org/wp-content/uploads/2025/11/CXL_4.0-White-Paper_FINAL.pdf), [공식 Q&A](https://computeexpresslink.org/blog/introducing-the-cxl-4-0-specification-webinar-qa-recap-4386/)(2026-01-15): 이 시리즈의 4.0 내용은 이 자료들에서 왔습니다.
- [Linux v6.12 `drivers/cxl`](https://github.com/torvalds/linux/tree/adc218676eef25575469234709c2d87185ca223a/drivers/cxl): 파일과 행을 인용하는 기준입니다. 게스트에서 실행한 커널은 Debian의 `6.12.116+deb13-arm64`나 `6.12.118+deb13-arm64`이므로 행 번호가 조금 다를 수 있습니다.
- [ndctl v81](https://github.com/pmem/ndctl/tree/v81)(Debian 패키지 `cxl 81-1`)와 QEMU 11.1.3(Homebrew, 소스는 `qemu-11.1.3.tar.xz`).
- 실행 환경: macOS arm64에서 `qemu-system-aarch64 -M virt,cxl=on -accel tcg`, Debian 13 nocloud arm64 이미지(SHA512SUMS로 검증). host bridge 아래에 root port 하나, switch 하나, Type 3 장치 두 대(휘발성 256 MB, 비휘발성 256 MB)를 달았습니다. 구성이 다른 장은 그 장에 적습니다.

> CXL® and Compute Express Link® are trademarks of the Compute Express Link Consortium, Inc.
