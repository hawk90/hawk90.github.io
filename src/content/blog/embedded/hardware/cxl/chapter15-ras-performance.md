---
title: "Ch 15: RAS·Performance·Compliance — 운용·검증의 마지막 단계"
slug: "embedded/hardware/cxl/chapter15-ras-performance"
date: 2026-05-16T09:15:00
description: "CXL RAS(event log·poison·CVME·viral), 공개된 성능 목표, compliance 시험과 ndctl 운용 명령."
series: "CXL 4.0 Internals"
seriesOrder: 15
tags: [cxl, ras, compliance, performance, cvme]
draft: false
topics: ["embedded", "embedded/hardware"]
---

## 한 줄 요약

> **"CXL 운용의 마지막 단계는 *RAS*(event log·poison·CVME·viral), *성능 목표*, *compliance*입니다."** — RAS는 PCIe 위에 coherency·메모리용 기능을 더한 구조이고, CXL은 2.0·3.0 시기 자료에서 메모리 접근의 지연 목표를 제시했으며, 컨소시엄은 시험 행사에서 상호운용성을 확인합니다. 시리즈의 마무리 장입니다.

[Ch 14](/blog/embedded/hardware/cxl/chapter14-security)에서 *보안*을 봤습니다. 마지막 장은 *RAS·Performance·Compliance*입니다.

RAS 기능은 컨소시엄의 [CXL 3.1 RAS 백서](https://computeexpresslink.org/wp-content/uploads/2024/08/An-Overview-of-RAS-for-Compute-Express-Link-3.1-Whitepaper.pdf), 목표 수치는 [CXL 소개 논문](https://arxiv.org/abs/2306.11227), 구현은 Linux v6.12와 ndctl v81을 기준으로 설명합니다. RAS 쪽은 QEMU 11.1.3의 QMP 오류 주입으로 Debian 13 arm64 게스트(최초 커널 6.12.116·재검증 6.12.118)에서 실제로 돌렸고, 지연·대역폭과 compliance 시험은 하드웨어가 없어 돌리지 않았습니다. 자동차 정비로 치면 이 장은 경고등(event), 부품 결함 기록(poison), 주행 성능 기준(지연 목표), 차량 검사(compliance)를 차례로 봅니다.

## RAS 기능 목록

CXL은 PCIe의 오류 처리에 coherency·메모리용 기능을 더합니다. 공개 자료에서 확인한 기능을 막으려는 문제별로 정리하면 다음과 같습니다.

| 기능 | 막으려는 문제 | 적용 범위 | 근거 |
|------|------|------|------|
| Link CRC·Retry | 링크에서 깨진 flit | 모든 프로토콜. 단, 68B flit에서 CXL.io는 flit CRC를 무시하고 TLP·DLLP 자체의 CRC를 씀 | 소개 논문 3.2·6.1절 |
| 프로토콜 오류 보고 | 오류를 host가 모르는 것 | CXL.io 메시지로 전달해 AER의 internal error로 기록 | [FMS 2023 튜토리얼](https://computeexpresslink.org/wp-content/uploads/2023/12/CXL_FMS-2023-Tutorial_FINAL.pdf) 66쪽 |
| Data Poisoning | 손상된 줄을 정상 data로 쓰는 것 | 손상됐거나 의심되는 data에 표시 | RAS 백서 5.6절 |
| Viral | 손상된 data가 영구 저장소까지 퍼지는 것 | CXL.cache·CXL.mem만. 모든 장치가 지원하고, 켤지는 시스템 정책 | RAS 백서 5.5절 |
| CXL Isolation | 예고 없이 빠진 장치를 기다리는 것 | root port 지원과 소프트웨어 변경이 필요 | FMS 2023 튜토리얼 60쪽 |

대부분의 오류는 poison으로 충분합니다. Viral은 virtual hierarchy 전체가 reset을 거치므로, 플랫폼의 장치가 poison을 모두 올바르게 다룬다고 보장할 수 없을 때 켭니다(RAS 백서 5.5절).

QEMU 게스트에서 `cxl-inject-uncorrectable-errors`로 CXL.mem 데이터 ECC 오류를 넣었을 때, 기본 AER mask 상태에서는 장치 status는 설정되지만 host AER 경로로 전달되지 않았고, internal error mask를 `setpci`로 푼 뒤에는 `frozen state error detected, disable CXL.mem` → link reset → `restart CXL.mem after slot reset` → `device recovery successful` 순서로 복구됐습니다. 이 경우에는 사용 중인 DAX/System RAM region이 없었으므로 callback·reset·driver 재등록 성공을 실제 메모리 data 보존과 구분합니다. 소스 경로와 로그는 [Ch 11](/blog/embedded/hardware/cxl/chapter11-linux-driver)의 `cxl_error_detected()` 절에 있습니다.

## Event Log

메모리 디바이스는 이벤트를 심각도별 log에 쌓고, host는 *Get Event Records*(opcode 0100h)로 읽습니다. Linux의 구분(`drivers/cxl/cxlmem.h`):

| Log | 커널 상수 |
|------|------|
| Informational | `CXL_EVENT_TYPE_INFO` |
| Warning | `CXL_EVENT_TYPE_WARN` |
| Failure | `CXL_EVENT_TYPE_FAIL` |
| Fatal | `CXL_EVENT_TYPE_FATAL` |

Linux v6.12는 레코드를 trace event로 내보냅니다. 이 판의 [`drivers/cxl/core/trace.h`](https://github.com/torvalds/linux/blob/adc218676eef25575469234709c2d87185ca223a/drivers/cxl/core/trace.h)에 `cxl_aer_uncorrectable_error`(51행), `cxl_aer_correctable_error`(99행), `cxl_overflow`, `cxl_generic_event`, `cxl_general_media`(316행), `cxl_dram`(424행), `cxl_memory_module`, `cxl_poison`(682행)이 있습니다. 심각도 상수는 `cxlmem.h:651`부터입니다. Get Event Records로 가져온 media/DRAM 이벤트, AER status를 처리하는 이벤트, 명시적으로 poison 목록을 조회하거나 주입·삭제해서 생긴 이벤트는 수집 경로가 다릅니다. `cxl_poison` 기록 모두를 새로운 자발적 media 오류로 세지 않습니다.

6.12.118 재검증에서는 `cxl-inject-general-media-event`(Informational log)와 `cxl-inject-dram-event`(Warning log)를 `mem0`에 넣고 명시적 파일 로그의 `cxl monitor`로 수집했습니다. 아래는 이 실행의 JSON 발췌입니다. General Media의 transaction-type은 1(Host Read), DRAM은 2(Host Write)로 주입했습니다.

```json
{"system":"cxl","event":"cxl_general_media","memdev":"mem0","host":"0000:0f:00.0","log":0,"hdr_flags":0,"dpa":4096,"descriptor":0,"type":0,"transaction_type":1,"channel":1,"device":5,"hpa":18446744073709551615,"validity_flags":7,"rank":0,"region_name":""}
{"system":"cxl","event":"cxl_dram","memdev":"mem0","host":"0000:0f:00.0","log":1,"hdr_flags":0,"dpa":8192,"descriptor":1,"type":0,"transaction_type":2,"channel":2,"column":4,"row":3,"validity_flags":123,"rank":1,"bank_group":1,"bank":2,"region_name":""}
```

`log`는 0이 Informational, 1이 Warning이고, QMP로 넣은 DPA·channel·rank·bank 값이 그대로 돌아왔습니다. `hpa`가 `18446744073709551615`(모든 비트 1)이고 `region_name`이 비어 있는 것은 이 DPA를 HPA로 바꿔 줄 commit된 region이 없기 때문입니다([Ch 8](/blog/embedded/hardware/cxl/chapter08-cxl-mem)). [Postmortem Ch 5](/blog/tools/debugging/postmortem/chapter05-cxl-device-postmortem)의 관찰과 같습니다.

위치 필드는 `validity_flags`와 함께 읽습니다. Channel만 지정한 세 번째 General Media event는 `validity_flags=1`이면서 JSON에 `rank=0, device=0`도 있었지만, 이 두 0은 유효한 위치 정보가 아니었습니다. 반면 첫 record의 rank0은 해당 validity bit가 설정돼 있습니다. Linux는 장치 event record를 읽어 trace로 내보낸 뒤 처리한 handle을 clear하므로 monitor를 주입 전에 준비해야 합니다. 수집이 비었다는 이유만으로 이벤트가 없었다고 판단하지 않습니다.

## Poison

### Poison List

*Get Poison List*(opcode 4300h)는 디바이스가 아는 poison 주소 목록을 돌려줍니다. 커널 정의(`drivers/cxl/cxlmem.h`)로 본 레코드:

| 항목 | 내용 |
|------|------|
| 길이 단위 | 64 B |
| Source | Unknown, External, Internal, Injected, Vendor Specific |
| 커널 요청 단위 상한 | v6.12의 한 번 조회에서 최대 1024개 (`CXL_POISON_LIST_MAX`). 디바이스 전체 poison 주소 수의 상한은 아님 |

`cxl list -m mem0 -L`의 `offset`은 해당 memdev의 DPA입니다. Region 기준 조회의 offset은 region resource에 상대적인 값이므로 두 숫자를 같은 주소 공간으로 합치지 않습니다([ndctl v81 문서](https://github.com/pmem/ndctl/blob/v81/Documentation/cxl/cxl-list.txt)).

poison 목록은 두 경로로 채워 봤습니다. 하나는 QEMU가 장치 내부 오류를 흉내 내는 QMP `cxl-inject-poison`(DPA `0x1000`, 128 B)이고, 다른 하나는 커널 debugfs의 `inject_poison`입니다. 후자는 v6.12 `drivers/cxl/mem.c:86-94`가 `cxl_inject_poison()`(`core/memdev.c:279`)을 불러 장치에 Inject Poison 명령을 보내는 경로입니다.

```bash title="cxl-poison-example.sh"
echo 0x2000 > /sys/kernel/debug/cxl/mem0/inject_poison
cxl list -m mem0 -L -u
```

출력의 `media_errors` 항목은 줄바꿈만 정리했습니다.

```json
{
  "memdev":"mem0",
  "ram_size":"256.00 MiB (268.44 MB)",
  "serial":"0x10",
  "host":"0000:0f:00.0",
  "firmware_version":"BWFW VERSION 00",
  "media_errors":[
    { "offset":"0x2000", "length":64, "source":"Injected" },
    { "offset":"0x1000", "length":128, "source":"Internal" }
  ]
}
```

같은 동작이 `cxl_poison` trace event로도 남았습니다. `trace_type`은 `core/core.h:99-103`의 enum에서 0이 List, 1이 Inject이고, `source`는 `cxlmem.h:740-744`에서 2가 Internal, 3이 Injected입니다. debugfs 주입 직후에는 `trace_type 1`·DPA 8192 event가, 이어진 목록 조회에서는 `trace_type 0` event 두 개가 기록됐습니다. 재검증의 주입 trace에서는 `trace_type=1, source=0`이었고, 뒤의 목록 조회 trace에서는 같은 DPA가 `trace_type=0, source=3`이었습니다. 주입 함수가 만드는 임시 trace record와 장치가 반환하는 poison list record는 다르므로, Inject 동작의 source를 목록의 Injected 값으로 덮어 해석하지 않습니다.

### Poison 삭제와 data 복구를 구분하기

전용 guest에서는 `clear_poison`을 64 B 단위로 실행해 목록에서 지워지는 범위를 확인합니다. Linux v6.12의 이 debugfs 경로는 Clear Poison payload에 64 B의 0을 담아 보냅니다. 따라서 실제 데이터를 보존한 채 진단 기록만 지우는 관리 명령으로 취급하지 않으며, 목록이 비었다는 결과만으로 손상 전 application data가 복구됐다고 판단하지 않습니다.

이번 guest에서는 Injected DPA `0x2000`을 지운 뒤 Internal `0x1000`/128 B가 남았고, `0x1000`을 지우자 `0x1040`/64 B만 남았습니다. 마지막 `0x1040` 삭제 뒤 목록이 비었습니다. 잘못 정렬된 `0x2001`과 장치 용량 밖 `0x10000000`의 debugfs 주입은 각각 `EINVAL`로 거절됐습니다. 이 검증은 사용 중인 region이 없는 전용 guest에서 수행했습니다.

### Poison이 있는데 event가 없을 수 있다

RAS 백서 5.6절은 poison을 *처음 발견했을 때나 소비할 때만* 기록하고, 전달할 때는 기록하지 않는다고 설명합니다. 이미 poison으로 표시된 줄을 읽으면 장치는 data와 함께 poison 표시를 보내지만 event를 새로 남기지는 않습니다. host가 poison이 붙은 data를 write한 경우에도 원인이 장치에 있지 않으므로 media·DRAM event가 생기지 않고, 장치가 poison list를 지원하면 목록에만 올라갑니다(5.6.1.1절). 줄의 일부만 새로 쓰는 partial write로는 poison이 지워지지 않습니다. 장치는 그 write가 깨진 비트를 고쳤는지 알 수 없어 줄 전체를 poison으로 남겨 둡니다(같은 절). 그래서 event log가 조용해도 poison list를 따로 확인합니다.

## CVME — Corrected Volatile Memory Error

*CVME*는 *휘발성 메모리에서 정정된 오류*입니다. RAS 백서 3.2절에 따르면 3.1 전에는 Set Alert Configuration 명령으로 HDM 전체에 임계값 하나만 둘 수 있었습니다. 3.1은 선택 기능으로 *Advanced Programmable CVME Threshold*를 더했습니다. 카운터가 임계값을 넘으면 디바이스가 이벤트 레코드를 만들며, 심각도를 Informational·Warning·Failure로 나눠 임계값을 둘 수 있습니다.

| 카운터 단위 (3.1) | 내용 |
|------|------|
| Full HDM Range | 디바이스 HDM 전체에 카운터 하나 |
| Per Memory Media FRU | DIMM 등 memory media FRU(field replaceable unit)마다 카운터. 장치가 FRU로 나뉜 경우에만 |
| Per Rank | rank마다 카운터 |

단위를 나누면 어느 DIMM에서 오류가 느는지 바로 보입니다. 다만 DIMM이나 rank마다 *서로 다른* 임계값을 둘 수는 없습니다. 이 기능을 켜면 Set Alert Configuration으로 정한 임계값과 장치에 미리 들어 있던 임계값은 자동으로 꺼집니다. 기존 경고에 기대던 감시 도구가 있다면 새 임계값도 함께 설정합니다.

[CXL 4.0 백서](https://computeexpresslink.org/wp-content/uploads/2025/11/CXL_4.0-White-Paper_FINAL.pdf)는 4.0의 메모리 RAS 개선으로 고급 CVME 보고, patrol scrub 주기의 세분화된 오류 검출과 event 생성을 꼽습니다. PPR 쪽 변화는 [Ch 5](/blog/embedded/hardware/cxl/chapter05-cxl-4-features)에서 다뤘습니다.

ndctl v81 `cxl-list` 문서의 `--health` 예에는 `ext_corrected_volatile`(예: `"warning"`)과 `volatile_errors` 같은 health 필드가 있습니다.

## Performance Considerations

성능을 볼 때는 링크가 낼 수 있는 대역폭과 장치가 지켜야 할 지연 목표를 나눠 봅니다. x16 링크의 한 방향 raw 대역폭은 `64 GT/s × 16 ÷ 8 = 128 GB/s`처럼 계산합니다. 소개 논문 6.3절도 32 GT/s에 64 GB/s, 64 GT/s에 128 GB/s를 씁니다.

실제로 data가 쓰는 몫은 이보다 작습니다. 같은 절의 계산을 32 GT/s·68B flit에 적용하면 다음과 같습니다.

| 단계 | 계산 | 결과 |
|------|------|------|
| raw 대역폭 | 32 GT/s × 16 ÷ 8 | 64 GB/s |
| 링크 효율(sync header 끔) | × 0.939 | 60.1 GB/s |
| 100% read에서 header slot을 뺀 몫 | × 8/9 | 53.4 GB/s |

논문은 마지막 값을 53.5 GB/s로 적습니다. 256B flit에서는 링크 효율이 15/16입니다. 이 값은 프로토콜 효율에서 나온 상한이며 제품의 최소 보장치가 아닙니다.

지연은 논문 6.1절이 CXL의 목표값을 인용합니다. DRAM·HBM을 대상으로 한 CXL.mem 접근은 80 ns, snoop 응답은 50 ns입니다. 논문이 근거로 든 자료는 2020~2022년에 나온 CXL 2.0·3.0 것이므로, 3.1 이후에도 같은 목표라고 볼 수는 없습니다. 둘 다 pin-to-pin, 곧 요청이 장치 핀에 들어가서 응답이 나올 때까지의 시간입니다. CPU의 load-to-use 지연, 부하가 있을 때의 p99, switch를 포함한 전체 왕복 지연을 이 수치와 직접 비교하면 안 됩니다. 컨소시엄도 [CXL 4.0 웨비나 Q&A](https://computeexpresslink.org/blog/introducing-the-cxl-4-0-specification-webinar-qa-recap-4386/)의 Q4에서 실제 성능은 설계·구성·traffic에 달려 있다고 답합니다. 실제 디바이스의 측정값은 [Ch 8](/blog/embedded/hardware/cxl/chapter08-cxl-mem)의 MICRO 2023 결과와, direct·switch·pool의 공개 측정값을 모은 [Embedded Performance Engineering 3-12](/blog/embedded/performance-engineering/part3-12-cxl-mem-latency)를 보세요.

운용 중에 쓰는 정보는 두 가지입니다. 디바이스는 CDAT로 자기 지연·대역폭을 보고하고(소개 논문 4.3절), CXL.mem 응답의 DevLoad 필드로 현재 부하를 알립니다. host는 DevLoad를 보고 요청 속도를 조절합니다(4.1절).

## CHMU — Hot-Page Monitoring Unit (CXL 3.2)

CXL 3.2 발표문은 *메모리 tiering을 위한 CXL Hot-Page Monitoring Unit(CHMU)*을 새 기능으로 꼽습니다. [컨소시엄의 3.x 웨비나 자료](https://computeexpresslink.org/wp-content/uploads/2025/02/CXL_Q1-2025-Webinar-Presentation_FINAL.pdf) 16·17쪽에 따르면 CHMU는 메모리 장치 안에서 DPA 단위로 접근을 세고, 정해진 기간 동안 임계값을 넘긴 단위를 hotlist로 소프트웨어에 알립니다. CPU cache에서 끝난 접근은 세지 않으므로 실제로 장치까지 온 접근만 보입니다.

레지스터 구조는 이 글에서 다루지 않습니다. 이 시리즈의 환경에서는 CHMU를 구성하거나 사용하지 않았습니다. 고정한 Linux v6.12 `drivers/cxl/`에서 `chmu`를 대소문자 구분 없이 검색하면 0건이고, 이번 QEMU Type3의 QOM property에도 CHMU 이름의 항목은 없습니다. 이 이름 검색을 모든 kernel·vendor 구현의 기능 지원 여부로 일반화하지 않습니다. 티어별 배치의 배경은 [HBM Ch 8](/blog/embedded/hardware/hbm/chapter08-npu-gpu-usage)을 참고하세요.

## Compliance Testing

컨소시엄은 회원사 장치를 모아 시험하는 행사를 엽니다. [Compliance 프로그램 소개 글](https://computeexpresslink.org/blog/developing-a-robust-cxl-compliance-program-3614/)(2025년 3월)은 행사가 네 단계로 이어진다고 설명합니다.

| 단계 | 확인하는 것 | 방법 |
|------|------|------|
| 1 | 전기 특성 | 신호가 제대로 전달되는지 보는 시험 |
| 2 | 프로토콜 준수 | exerciser·analyzer로 지정된 시험을 실행 |
| 3 | 기능 | 통제된 환경에서 전용 시험 소프트웨어를 실행 |
| 4 | 상호운용성 | 행사에 온 다른 회사 장치와 연결 |

모두 통과한 장치는 심사를 거쳐 CXL Integrators List에 오를 수 있습니다. CXL 2.0 장치의 공식 시험은 2024년 12월에 시작됐습니다. 제품을 고를 때 이 목록에서 어느 버전으로 통과했는지 확인할 수 있습니다.

시험용 DOE 객체로 *Compliance*가 있습니다([Ch 6](/blog/embedded/hardware/cxl/chapter06-cxl-io)). 이 시리즈의 환경에서는 compliance 시험을 돌리지 않았습니다. QEMU 11.1.3 Type 3 endpoint의 DOE가 처리하는 프로토콜은 Table Access(CDAT) 하나뿐이고(`hw/mem/cxl_type3.c:864-865`), 이 모델로는 compliance 시험을 흉내 낼 수 없습니다.

## 실 운용 — ndctl 명령

아래 명령은 [ndctl v81의 `cxl-list`](https://github.com/pmem/ndctl/blob/v81/Documentation/cxl/cxl-list.txt)와 [`cxl-monitor`](https://github.com/pmem/ndctl/blob/v81/Documentation/cxl/cxl-monitor.txt) 문서에 있는 형식이고, 게스트의 `mem0`에서 모두 실행했습니다.

```bash
# health 정보
cxl list -m mem0 -H

# poison 목록 (media error)
cxl list -m mem0 -L

# 커널 CXL trace event를 JSON으로
cxl monitor
```

`cxl monitor`는 foreground에서 계속 기다리는 명령입니다. 재검증에서는 출력 파일을 지정하고 전용 trace instance의 watermark를 조절한 뒤 원래 service·설정을 복원했습니다. 기본 service가 active인 것만으로 journal에 JSON이 즉시 나타난다고 보장하지 않습니다([Ch 11의 수집 조건](/blog/embedded/hardware/cxl/chapter11-linux-driver)).

`-L`(`--media-errors`)과 `cxl monitor`는 위에서 본 결과를 냈습니다. `-H`는 health 필드 없이 memdev 기본 정보만 출력했습니다. libcxl debug 로그를 보면 Get Health Info 요청이 커널에서 `-ENOTTY`(-25)로 거부됐는데, QEMU 11.1.3이 이 명령을 구현하지 않아 Command Effects Log에 없기 때문입니다([Ch 11](/blog/embedded/hardware/cxl/chapter11-linux-driver)). 문서의 health 예에 있는 필드는 `life_used_percent`, `temperature`, `dirty_shutdowns`, `volatile_errors`, `pmem_errors`, `ext_life_used`, `ext_temperature`, `ext_corrected_volatile` 등입니다.

## 오류가 생긴 층부터 나누기

같은 “CXL 실패”라도 모델 구성, OS 초기화, 메모리 media와 link 오류는 증거가 다릅니다. [Ch 12의 guest 실험](/blog/embedded/hardware/cxl/chapter12-qemu-emulation#guest-linux에서-확인한-것)은 region commit이 cache 무효화 단계에서 거절된 사례이며, poison이나 PHY 오류를 주입한 결과가 아닙니다.

| 관찰 | 먼저 조사할 범위 | 확대 해석하면 안 되는 것 |
|------|------|------|
| QEMU가 잘못된 FMW 크기로 시작 실패 | 모델의 속성·정렬·topology 입력 | 실제 장치의 media 오류 |
| memdev는 있지만 commit이 실패 | sysfs 반환·kernel log·cache 무효화·decoder 구성 단계 | 즉시 불량 DRAM이나 link 장애로 확정 |
| event·poison 기록 발생 | 실제 record의 source·주소·범위·수명과 영향받는 사용자 | 로그 삭제나 reset만으로 data 복구 완료 |
| 지연·대역폭 저하 | 측정 경계·배치·traffic·queue·link와 media | 공개된 지연 목표를 제품의 보장값으로 적용 |

구성 오류를 고쳐 region이 생겼다는 사실과, 손상된 메모리에서 애플리케이션 data를 복구했다는 사실은 별도로 검증합니다. 이 구분을 유지해야 일반적인 설정 실패를 RAS 복구 실적으로 세지 않을 수 있습니다.

## 오래 지켜볼 지표

| 지표 | 출처 |
|------|------|
| poison 개수 추이 | `cxl list -L` |
| `life_used_percent` | `cxl list -H` |
| `dirty_shutdowns` | `cxl list -H` |
| `temperature` | `cxl list -H` |
| CVME 경고 상태·`volatile_errors` | `cxl list -H`, DRAM·General Media event |

QEMU 게스트의 `-H`처럼 필드가 아예 없는 경우를 오류 0개로 채우면 안 됩니다. 누적 counter는 재부팅·reset 여부와 관찰 기간을 같이 기록하고, 여러 log에서 같은 이벤트를 수집하면 중복을 구분해야 합니다. event log·trace buffer overflow가 있으면 관찰하지 못한 오류도 있으므로, “로그가 비었다”를 정상 판정으로 사용하지 않습니다. 추세를 비교할 때는 같은 디바이스 식별자·firmware·부하와 시간 구간을 유지합니다.

## 자주 하는 실수

### "CVME는 CXL Virtual Memory Errors"

*Corrected Volatile Memory Error*입니다.

### "`cxl health`로 상태를 본다"

ndctl에 `cxl health` 명령은 없습니다. `cxl list -H`입니다.

### "지연 목표 80 ns = 실제 디바이스 지연"

80 ns는 CXL 2.0·3.0 시기 자료에 나온, 장치 핀 기준의 *목표값*입니다. CPU 쪽 처리와 링크 왕복은 들어 있지 않습니다. 실 디바이스는 측정으로 확인합니다.

## 정리

- 대부분의 오류는 poison으로 가두고, Viral은 모든 장치가 지원하되 시스템 정책으로 켭니다. Isolation에는 root port 지원이 필요합니다.
- 이벤트는 Informational·Warning·Failure·Fatal log에 쌓이고, Linux는 trace event로 내보냅니다.
- *Poison List*는 64 B 단위, source 다섯 종. 이미 표시된 poison을 읽을 때는 event가 새로 남지 않음.
- *CVME*(Corrected Volatile Memory Error) 임계값은 3.1에서 HDM 전체·FRU·rank 단위.
- x16 64 GT/s의 raw 대역폭은 한 방향 128 GB/s, CXL.mem 접근의 pin-to-pin 목표 80 ns는 CXL 2.0·3.0 시기의 값.
- *CHMU*(3.2)는 hot page 측정용이며, 실제 tiering에는 디바이스·OS·정책의 연동을 확인해야 합니다.
- 운용 명령은 `cxl list -H`·`cxl list -L`·`cxl monitor`.

## 시리즈 마무리 — 15편 회고

본 시리즈는 CXL 3.1의 프로토콜, 4.0의 공개된 변경 사항, Linux v6.12와 QEMU 11.1.3의 구현을 15편에서 구분해 살폈습니다. 실행은 QEMU arm64 게스트까지였고, CXL 4.0 하드웨어는 쓰지 않았습니다.

| Part | Ch | 주제 |
|------|-----|------|
| 개념·아키텍처 | 1-5 | CXL의 자리·진화, Type 분류, 일관성, fabric, 4.0 새 기능 |
| 프로토콜 | 6-10 | CXL.io·CXL.cache·CXL.mem·Flit·ARB/MUX |
| 구현·운용 | 11-15 | Linux 드라이버·QEMU·Switch·Security·RAS/Performance |

*공개 자료 (CXL Consortium 발표문·백서·웨비나·공식 Q&A, 논문, Linux GPL 소스, QEMU GPL 소스, 측정 논문)*와 QEMU 게스트 실행 결과를 1차 자료로 사용했습니다.

다음 단계의 *CXL 깊이 학습*은 *기존 다른 시리즈*에 *분산 추가*된 챕터들이 받습니다:

- [HBM·GDDR 심화 Ch 9~12](/blog/embedded/hardware/hbm/chapter09-cxl-mem) — CXL 메모리의 배치와 손익, 지연과 대역폭, 장치 유형, 풀링
- [Embedded Performance Engineering Ch 54~56](/blog/embedded/performance-engineering/part3-12-cxl-mem-latency) — 성능 측정·튜닝
- [Embedded Security Ch 11~13](/blog/embedded/embedded-security/chapter11-pcie-cxl-ide) — 보안 깊이
- [Modern Embedded Recipes: PCIe에서 CXL로](/blog/embedded/modern-recipes/part11-15-pcie-to-cxl) — 임베디드·implementation
- [Bootloader Internals Ch 34~36](/blog/embedded/bootloader/chapter34-pcie-enumeration) — 부팅·UEFI
- 4개 디버깅 시리즈의 CXL 추가 챕터들

## 관련 항목

- [Ch 1: CXL의 자리와 진화](/blog/embedded/hardware/cxl/chapter01-cxl-position) — 시리즈 시작
- [Embedded Performance Engineering Ch 54: CXL.mem 지연·대역폭 실측](/blog/embedded/performance-engineering/part3-12-cxl-mem-latency)
- [Memory Diagnostics Ch 6: CXL 메모리 진단](/blog/tools/debugging/memory/chapter06-cxl-memory-diagnostics)
- [Embedded Debugging Ch 9: CXL 디바이스 트러블슈팅](/blog/tools/debugging/embedded/chapter09-cxl-device-troubleshoot)
- [Postmortem Debugging Ch 5: CXL 디바이스 Core Dump 분석](/blog/tools/debugging/postmortem/chapter05-cxl-device-postmortem)

## 시리즈 자료 출처 안내

이 글은 CXL 3.1 RAS 백서, CXL 소개 논문, FMS 2023 튜토리얼, 컨소시엄의 3.x 웨비나 자료와 Compliance 소개 글, CXL 4.0 백서와 공식 Q&A, CXL 3.2 발표문, ndctl v81 문서, Linux v6.12 [`cxlmem.h`](https://github.com/torvalds/linux/blob/adc218676eef25575469234709c2d87185ca223a/drivers/cxl/cxlmem.h)·위 `trace.h`를 대조했습니다. CHMU의 발표 출처는 [Ch 1](/blog/embedded/hardware/cxl/chapter01-cxl-position#시리즈-자료-출처-안내), 실제 디바이스 논문의 조건은 Ch 8을 참고하세요. 최초 RAS 출력은 QEMU 11.1.3 게스트의 service journal·`cxl list -L`·dmesg에서 얻었으며, 이번 재검증의 event JSON은 명시적 monitor 파일 로그로 수집했습니다.

> CXL® and Compute Express Link® are trademarks of the Compute Express Link Consortium, Inc.
