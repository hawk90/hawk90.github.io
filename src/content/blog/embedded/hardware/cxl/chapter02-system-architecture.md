---
title: "Ch 2: System Architecture — Type 1·2·3·MLD·MH-MLD"
slug: "embedded/hardware/cxl/chapter02-system-architecture"
date: 2026-05-16T09:02:00
description: "CXL 디바이스 분류와 multi-LD·multi-head 구조."
series: "CXL 4.0 Internals"
seriesOrder: 2
tags: [cxl, cxl-type, mld, mh-mld, bundled-port]
draft: false
topics: ["embedded", "embedded/hardware"]
---

## 한 줄 요약

> **Type 1·2·3는 프로토콜 조합의 분류이고, SLD·MLD·multi-headed는 논리 분할과 연결 구조의 분류입니다. 이들을 서로 배타적인 다섯 타입으로 세지 않습니다.**

[Ch 1](/blog/embedded/hardware/cxl/chapter01-cxl-position)에서 *세 프로토콜과 backward-compatible한 세대 진화*를 봤습니다. 이 장은 *디바이스 측 분류*입니다. 프로토콜 type과 논리 분할·head·영역 공유를 별도 축으로 읽습니다. 자동차로 치면 Type은 "엔진 종류(가솔린·하이브리드·전기)"이고, MLD·multi-headed는 "좌석 배치(1인승·카풀·버스)"입니다. 유형의 정의는 [CXL 소개 논문](https://arxiv.org/abs/2306.11227) 3.1절을, 논리 분할과 multi-headed 구조는 컨소시엄의 [FMS 2023 튜토리얼](https://computeexpresslink.org/wp-content/uploads/2023/12/CXL_FMS-2023-Tutorial_FINAL.pdf)을 기준으로 합니다.

## 세 가지 기본 유형

CXL은 *지원하는 프로토콜 조합*으로 *디바이스를 3가지 type*으로 분류합니다.

| Type | 프로토콜 | 장치 쪽 메모리 | 핵심 능력 |
|------|---------|------------|----------|
| **Type 1** | CXL.io + CXL.cache | CXL.mem으로 host에 노출하지 않음 | host 메모리를 *coherent 캐시* |
| **Type 2** | CXL.io + CXL.cache + CXL.mem | 일부를 host의 캐시 가능한 메모리로 매핑 | host와 *양방향 cache-coherent 공유* |
| **Type 3** | CXL.io + CXL.mem | 메모리 기술에 독립적 | *host에 메모리 노출* |

CXL.io는 *모든 유형 필수*입니다. 다른 두 프로토콜은 *디바이스 사용 모델에 따라 선택*입니다. 자세한 동작은 [Ch 6 CXL.io](/blog/embedded/hardware/cxl/chapter06-cxl-io)·[Ch 7 CXL.cache](/blog/embedded/hardware/cxl/chapter07-cxl-cache)·[Ch 8 CXL.mem](/blog/embedded/hardware/cxl/chapter08-cxl-mem)에서 봅니다.

### Type 1 — 캐시를 가진 디바이스

host에 CXL.mem HDM을 제공하지 않고 CXL.cache를 사용하는 디바이스입니다. 튜토리얼 8쪽은 용도로 PGAS NIC와 NIC atomic을 듭니다. 소개 논문 3.3절은 PGAS NIC처럼 PCIe의 ordering 규칙만으로는 원하는 순서를 강제할 수 없는 동기화 패턴이 있고, 이 한계를 CXL.cache로 넘는다고 설명합니다. 장치가 캐시할 수 있는 양에는 한계가 있습니다. host가 장치 캐시에 있는 line을 snoop filter로 추적하므로, 그 filter의 크기가 상한이 됩니다(5.4절).

### Type 2 — Accelerator with Memory

*자체 메모리를 가진 가속기*입니다. 소개 논문 3.1절은 예로 GPGPU와 FPGA를 듭니다. PCIe만 쓰면 장치는 시스템 메모리를 일관성 있게 캐시할 수 없고, host도 장치 메모리를 캐시 가능한 메모리로 매핑할 수 없습니다(1절). Type 2는 CXL.cache로 시스템 메모리를 캐시하고, 자기 메모리의 일부를 CXL.mem으로 host의 캐시 가능한 메모리에 매핑해 두 방향을 모두 풉니다.

Type 2의 HDM 일관성은 두 방법으로 풉니다([Hot Chips 2022 Coherence Deep Dive](https://hc34.hotchips.org/assets/program/tutorials/CXL/Hot%20Chips%202022%20CXL3%20Coherence%20Deep%20Dive.pdf) 31·39쪽). CXL.cache를 쓰는 *HDM-D*와 CXL.mem의 Back-Invalidate Snoop 채널을 쓰는 *HDM-DB*입니다. [Ch 3 메모리 일관성](/blog/embedded/hardware/cxl/chapter03-coherency-model)에서 본격 분해합니다.

### Type 3 — Memory Expander

CXL.io와 CXL.mem을 지원하는 디바이스입니다. CXL.cache를 구현하지 않으므로 *CXL.cache로 요청하지 않습니다*. 대표 예는 *HDM-H 메모리 expander*입니다.

Type 3도 HDM-DB 영역을 둘 수 있습니다(소개 논문 5.2절). HDM-DB에서는 장치가 어느 host가 line을 가졌는지 추적하고, 필요하면 Back-Invalidate로 거둬들입니다. 덕분에 peer 장치가 host CPU를 거치지 않고 CXL.io의 UIO로 이 메모리에 직접 접근할 수 있습니다(5.3절).

### root port 하나 아래 CXL.cache 장치는 16개까지

CXL.cache를 쓰는 장치는 Type 1과 Type 2입니다. 소개 논문 5.4절에 따르면 3.0 전에는 이런 장치를 virtual hierarchy마다 *하나만* 둘 수 있었습니다. 3.0은 4 bit CacheID로 장치를 구분해 root port마다 *최대 16개*까지 늘렸습니다.

## MLD — Multi Logical Device

MLD는 *하나의 Type 3 디바이스를 최대 16개의 격리된 Logical Device로 분할*해, 하나의 공유 링크로 여러 host에 제공하는 구조입니다. 한 건물 안을 여러 회사에 임대하는 공유 오피스와 비슷합니다. 출입구(링크)는 하나지만 각 회사(host)는 자기 사무실(LD)만 봅니다.

| 요소 | 내용(튜토리얼 29쪽) |
|------|------|
| Logical Device (LD) | host에는 Type 3 SLD로 보임. MLD 하나에 LD *최대 16개* + FM 전용 LD(FMLD) 1개 |
| LD-ID | LD를 구분하는 식별자. switch와 장치 사이 링크에서만 쓰며, switch가 host의 CXL.io·CXL.mem 트랜잭션에 붙임(소개 논문 4.1절) |
| FMLD | LD-ID FFFFh. FM만 접근하며 링크와 장치를 관리 |
| 대상 Type | *Type 3만* 가능 |

LD에 자원을 나누는 일은 FM이 명령으로 구성합니다(소개 논문 4.2절). 아래는 그 배분을 설명하기 위한 수치 예입니다.

1. Memory expander가 2 TB를 가짐
2. Fabric Manager가 512 GB × 4 LD로 분할
3. Host A·B·C에 각각 LD0·LD1·LD2 할당
4. LD3은 *미할당*으로 유지

한 LD의 데이터를 다른 host로부터 지키는 데에도 LD-ID를 씁니다. 컨소시엄의 [2.0 웨비나 Q&A](https://computeexpresslink.org/blog/questions-from-the-webinar-introducing-the-compute-express-link-2-0-specification-2378/)는 동작 중에 LD-ID가 어느 host인지 알려 주고, 장치가 이 정보로 다른 host의 접근에서 데이터를 보호한다고 답합니다.

LD를 다른 host로 옮기는 흐름은 [Ch 13](/blog/embedded/hardware/cxl/chapter13-switching-fabric)의 bind/unbind에서 다룹니다.

## Shared FAM — 같은 영역을 다중 host 공유

여러 host를 지원하는 장치가 노출하는 HDM을 *FAM(Fabric-Attached Memory)*이라 부르고, 나눠 주는 방식에 따라 둘로 나눕니다(튜토리얼 27쪽). HDM 영역 하나를 *host 하나에 전용*으로 주면 *pooled memory*, *여러 host가 한 영역에 동시 접근*하면 *Shared FAM*입니다. 식당으로 치면 pooled는 테이블을 손님마다 따로 주는 것이고, Shared FAM은 뷔페 테이블을 여럿이 함께 쓰는 것입니다.

| 모드 | 특성 |
|------|------|
| **Pooled memory** | 영역마다 host 하나가 *전용* |
| **Shared FAM** | 여러 host가 *한 영역에 동시 접근* |

Shared FAM의 일관성은 FM이 두 모델 중 하나로 정합니다(튜토리얼 28쪽).

- *multi-host hardware coherency* — 장치가 host별 캐시 상태를 snoop filter나 directory로 추적합니다. 영역은 HDM-DB로 매핑해야 하고, 장치가 BI(Back-Invalidate) 채널을 지원해야 합니다. 한 host가 어떤 line의 배타적 사본을 요청하면, 장치는 그 line을 가진 다른 host들에 Back-Invalidate를 보내고 모두의 응답을 기다린 뒤에 data와 소유권을 넘깁니다(소개 논문 5.3절).
- *software-managed coherency* — 하드웨어가 추적하지 않고, 각 host의 소프트웨어가 cache line 소유권을 맞춥니다. 그 방법은 CXL 규격의 범위 밖입니다. HDM-H로 노출한 Shared FAM은 hardware 모델의 조건을 채우지 못하므로 이 모델만 쓸 수 있습니다.

software 모델에는 함정이 있습니다. 어떤 host가 고치지 않은 clean line을 캐시에서 내보내며 메모리에 다시 쓰면, 그 사이 다른 host가 쓴 값을 덮어쓸 수 있습니다. Linux CXL 메일링 리스트의 [공유 메모리 논의](https://lkml.iu.edu/hypermail/linux/kernel/2405.1/00833.html)(2024-05-08)에서 커널 개발자 Jonathan Cameron은 이런 write back이 생기는지는 CPU 구현마다 다르다고 설명합니다. cache flush도 그 시스템의 point of coherency(시스템 안에서 모두가 같은 값을 보는 지점)까지만 닿으므로, 값이 CXL 장치까지 나갔다는 뜻은 아닙니다. 이 메일은 한 번에 한 host만 접근하는 공유와 읽기 전용 공유는 문제 삼지 않지만, 그 밖의 software 방식은 아키텍처별 설명이 나와야 동작을 보장할 수 있다고 봅니다. [이어진 답장](https://lkml.iu.edu/hypermail/linux/kernel/2405.2/05372.html)에는 clean write back을 하지 않는다고 알리는 capability bit가 나오지만, 그 bit가 있어도 한 host에서 비운 값이 다른 host에 보인다는 보장은 없다는 지적이 함께 있습니다.

그래서 software 모델을 쓰려면 CPU가 clean line을 되쓰지 않는지, 비운 값이 장치까지 나가는지를 제조사 문서에서 먼저 확인합니다. 두 조건이 맞고 한 host가 쓰고 나머지가 읽는 구조라면 software 모델로 충분하며, 비우는 순서는 [Ch 4](/blog/embedded/hardware/cxl/chapter04-pooling-gfam)에서 다룹니다. 여러 host가 같은 line을 고친다면 hardware 모델을 먼저 검토합니다.

## Multi-Headed Device: MH-SLD와 MH-MLD

*포트(head)를 여러 개 가진 Type 3 디바이스*입니다(튜토리얼 30쪽). 두 종류가 있습니다.

| 종류 | 각 head가 보이는 모습(32·33쪽) |
|------|---------------------|
| MH-SLD | 모든 head가 SLD. head와 LD가 1:1. host에 직접 연결할 수 있음 |
| MH-MLD | head마다 MLD. head 하나에 LD 최대 16개. MLD 기능에는 switch가 필요 |

| 차이 | MLD | MH-MLD |
|------|-----|--------|
| 링크 | 하나의 공유 링크 | 여러 링크(head) |
| LD 수 | 장치에 최대 16개 | head마다 최대 16개 |

디바이스 안의 모든 LD는 *LD Pool CCI*라는 관리 인터페이스로 관리합니다(31·34쪽). 관리 방식은 2.0의 MLD 관리 틀을 다시 씁니다.

## Bundled Port — 4.0의 새 layer

CXL 4.0의 *Bundled Port*는 여러 물리 device port를 하나의 논리 entity로 묶는 기능입니다. 아래는 [CXL 4.0 백서](https://computeexpresslink.org/wp-content/uploads/2025/11/CXL_4.0-White-Paper_FINAL.pdf), [발표문](https://computeexpresslink.org/wp-content/uploads/2025/11/CXL_4.0-Specification-Release_FINAL_Website-Copy.pdf), [공식 Q&A](https://computeexpresslink.org/blog/introducing-the-cxl-4-0-specification-webinar-qa-recap-4386/)와 [웨비나 자료](https://computeexpresslink.org/wp-content/uploads/2025/12/CXL_4.0-Webinar_December-2025_FINAL.pdf)에 적힌 내용입니다. 언제 쓰고 무엇을 치르는지는 [Ch 5](/blog/embedded/hardware/cxl/chapter05-cxl-4-features)에서 다룹니다.

| 항목 | 내용 | 출처 |
|------|------|------|
| 대상 | Host와 CXL 가속기(Type 1/2) 사이의 device port | 발표문 |
| 구성 | 묶음마다 full-capability port 하나 이상 + 데이터 이동에 최적화한 Streamlined Port | 백서 |
| SLD-B | 묶음의 device port마다 하나씩 보이는 SLD | 웨비나 16쪽 |
| enumeration | bus enumeration 소프트웨어에는 SLD-B 여러 개가 보이고, device driver가 이들을 한 가속기로 관리 | Q&A Q6 |
| 트래픽 | 장치가 모든 port에 트래픽을 분산. flit 하나를 여러 port로 쪼개지 않음 | Q&A Q6·Q10 |
| multi-headed | MH-SLD·MH-MLD로 확장할 계획은 현재 없음 | Q&A Q7 |

[Ch 5 CXL 4.0의 핵심 새 기능](/blog/embedded/hardware/cxl/chapter05-cxl-4-features)에서 *Bundled Port의 동작*을 더 봅니다.

## Linux 측 인식 — 유형별 path

분류가 실제 커널 객체로 어떻게 보이는지 QEMU 게스트(Debian 13 arm64, 커널 6.12.116)에서 확인했습니다. 토폴로지는 host bridge → root port → switch → Type 3 두 대(volatile 256 MiB, persistent 256 MiB)입니다. 먼저 CXL bus의 장치 목록입니다.

```bash
ls /sys/bus/cxl/devices/
cxl list -M -u
```

```text
decoder0.0  decoder1.0  decoder2.0  decoder2.1  decoder2.2  decoder2.3
decoder3.0  decoder3.1  decoder3.2  decoder3.3  decoder4.0  decoder4.1
decoder4.2  decoder4.3  endpoint3   endpoint4   mem0        mem1
nvdimm-bridge0  pmem1   port1       port2       root0
```

```json
[
  { "memdev":"mem1", "pmem_size":"256.00 MiB (268.44 MB)", "serial":"0x11",
    "host":"0000:10:00.0", "firmware_version":"BWFW VERSION 00" },
  { "memdev":"mem0", "ram_size":"256.00 MiB (268.44 MB)", "serial":"0x10",
    "host":"0000:0f:00.0", "firmware_version":"BWFW VERSION 00" }
]
```

`root0`는 ACPI CEDT에서 온 CXL root, `port1`은 host bridge, `port2`는 switch upstream port입니다. 두 Type 3는 `mem0`·`mem1` memdev와 `endpoint3`·`endpoint4`로 나타납니다(`cxl list` 출력은 줄바꿈만 줄였습니다). root decoder `decoder0.0`을 뺀 switch·endpoint decoder 13개(`decoder1.0`~`decoder4.3`)의 `target_type`은 모두 `expander`였습니다.

이 `target_type` 값은 v6.12 `drivers/cxl/core/port.c:132-144`의 `target_type_show()`가 `CXL_DECODER_DEVMEM`이면 `accelerator`, `CXL_DECODER_HOSTONLYMEM`이면 `expander`로 출력한 것입니다(enum은 `cxl.h:327-328`). 장치 쪽 분류에는 `cxlmem.h:392-395`의 `enum cxl_devtype`가 있어 `CXL_DEVTYPE_DEVMEM`(Type 2)과 `CXL_DEVTYPE_CLASSMEM`(Type 3)을 나눕니다. 다만 v6.12 `drivers/cxl/`에서 `cxlds.type`을 설정하는 곳은 `core/mbox.c:1452`의 `cxl_memdev_state_create()` 하나뿐이고, 값은 `CXL_DEVTYPE_CLASSMEM`입니다. 이 커널 판에는 Type 2를 등록하는 경로가 없습니다(6.12.116에서도 1456행 한 곳). 위 decoder들은 아직 commit되지 않아 `expander`가 드라이버의 기본값입니다. commit된 decoder에서는 장치 유형이 아니라 레지스터의 한 비트를 옮기므로 Type 3도 `accelerator`로 보일 수 있습니다. 실험은 [Ch 3](/blog/embedded/hardware/cxl/chapter03-coherency-model)에 있습니다.

[Ch 11](/blog/embedded/hardware/cxl/chapter11-linux-driver)에서 이 객체들이 만들어지는 probe 순서를 따라갑니다.

## 자주 하는 실수

### "Type 3는 항상 수동 메모리다"

대표 예가 HDM-H expander일 뿐입니다. HDM-DB로 노출하는 Type 3는 line의 소유자를 추적하고 host에 Back-Invalidate를 보내며, peer 장치의 직접 접근도 받습니다. 다만 어느 경우든 Type 3는 CXL.cache 요청을 내지 않습니다.

### "MLD와 Shared FAM은 같은 거다"

*다릅니다*. MLD는 *디바이스 형태*(한 링크로 여러 LD)이고, pooled memory와 Shared FAM은 *영역을 어떻게 나눠 주느냐*입니다. pooled는 영역마다 host 하나, Shared FAM은 여러 host가 한 영역에 동시 접근합니다.

### "Bundled Port가 Multi-LD를 대체한다"

*다른 개념*입니다. Bundled Port는 *가속기의 port를 묶어 대역폭을 늘리는* 것이고, 묶음 안의 port는 각각 *SLD-B*를 노출합니다. MLD는 *한 링크로 여러 LD를 노출해 용량을 나누는* Type 3 구조입니다. Q&A Q9 답변도 Type 3 SLD 메모리 expander는 이미 interleave로 비슷한 이득을 얻는다고 설명합니다.

### "포트가 여러 개면 모두 Multi-Headed Device다"

*어디에 연결하느냐가 다릅니다*. Multi-Headed Device는 Type 3 메모리 장치이고, head마다 *서로 다른 host*에 직접 연결할 수 있습니다(튜토리얼 30·32쪽). Bundled Port도 물리 포트가 여럿이지만, 가속기의 포트들을 *하나의 논리 entity로 묶어* host와의 대역폭을 늘리려고 씁니다(4.0 백서). 포트 수만 세지 말고, 여러 host가 메모리를 나누려는 것인지 한 연결을 넓히려는 것인지를 봅니다.

## 정리

- CXL 디바이스는 *프로토콜 조합*으로 *Type 1·2·3*로 나뉩니다. 캐시를 가진 디바이스, 메모리를 가진 가속기, memory expander입니다.
- CXL.cache를 쓰는 Type 1·2는 3.0부터 root port마다 최대 16개까지 둘 수 있습니다.
- *MLD*는 Type 3 전용으로, 한 링크에 *FMLD + 최대 16 LD*를 노출합니다. LD-ID는 switch와 장치 사이에서만 쓰고 host에는 보이지 않습니다.
- FAM은 *pooled memory*와 *Shared FAM*으로 나뉩니다. Shared FAM은 FM이 hardware 또는 software 일관성 모델을 정하며, hardware 모델은 HDM-DB가 필요합니다.
- *Multi-Headed Device*는 *head가 여러 개인 Type 3*이고, LD는 LD Pool CCI로 관리합니다.
- CXL 4.0의 *Bundled Port*는 가속기의 port를 묶어 *대역폭을 늘립니다*.
- Linux v6.12는 Type 3만 memdev로 등록하고, QEMU 게스트의 switch·endpoint decoder `target_type`은 모두 `expander`였습니다.

## 다음 편

[Ch 3: 메모리 일관성 모델 — HDM-DB·HDM-D·Bias·BISnp](/blog/embedded/hardware/cxl/chapter03-coherency-model)에서는 장치가 자기 메모리의 값을 고칠 때 host 캐시에 남은 사본을 어떻게 기억하고 거두는지 봅니다. Type 2뿐 아니라 HDM-DB를 쓰는 Type 3도 다룹니다.

## 관련 항목

- [Ch 1: CXL의 자리와 진화](/blog/embedded/hardware/cxl/chapter01-cxl-position)
- [Ch 4: Pooling·GFAM·Fabric](/blog/embedded/hardware/cxl/chapter04-pooling-gfam)
- [Ch 5: CXL 4.0의 핵심 새 기능](/blog/embedded/hardware/cxl/chapter05-cxl-4-features)
- [HBM·GDDR 심화 Ch 11: CXL Type 1·2·3 디바이스 분류](/blog/embedded/hardware/hbm/chapter11-cxl-device-types) — 같은 분류를 *메모리 산업 관점*에서

## 시리즈 자료 출처 안내

이 글은 CXL 소개 논문(arXiv 2306.11227), FMS 2023 튜토리얼, Hot Chips 2022 Coherence Deep Dive, CXL 2.0 웨비나 Q&A, CXL 4.0 백서·발표문·공식 Q&A, Linux CXL 메일링 리스트, Linux v6.12 `drivers/cxl/` 소스와 QEMU 11.1.3 게스트의 `cxl list` 출력을 근거로 합니다. 시리즈 전체의 자료 정책은 [Ch 1](/blog/embedded/hardware/cxl/chapter01-cxl-position#시리즈-자료-출처-안내)에 있습니다.
