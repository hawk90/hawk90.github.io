---
title: "Ch 15: RAS·Performance·Compliance — 운용·검증의 마지막 단계"
slug: "embedded/hardware/cxl/chapter15-ras-performance"
date: 2026-05-16T09:15:00
description: "CXL 메모리의 오류 기록을 받았을 때 어느 줄이 데이터를 잃은 것인지 짧은 Python 프로그램으로 가려냅니다. 로그가 비어도 안심할 수 없는 이유, 문제가 난 페이지를 빼는 방법, 느린 장치의 대역폭을 판정하는 계산도 정리합니다."
series: "CXL 4.0 Internals"
seriesOrder: 15
tags: [cxl, ras, compliance, performance, cvme]
draft: false
topics: ["embedded", "embedded/hardware"]
---

## 한 줄 요약

> **CXL 메모리의 오류는 로그의 등급이 아니라 기록 안의 비트로 판단합니다.** `Warning` 로그에 있어도 데이터를 잃은 기록일 수 있습니다. 로그가 비어 있다고 건강한 것도 아닙니다. 커널은 기록을 읽자마자 장치에서 지우므로, 그때 듣는 프로그램이 없었다면 남지 않습니다.

## 로그 여섯 줄을 받았습니다

CXL 메모리를 쓰는 서버에서 `cxl monitor`의 로그를 받았습니다. 판정에 필요한 항목만 남기면 이렇습니다.

```json title="events.jsonl"
{"event":"cxl_general_media","memdev":"mem0","log":0,"hdr_flags":0,"dpa":4096,"descriptor":0,"type":0,"transaction_type":1,"channel":1,"device":5,"rank":0,"validity_flags":7,"hpa":18446744073709551615}
{"event":"cxl_dram","memdev":"mem0","log":1,"hdr_flags":0,"dpa":8192,"descriptor":1,"type":0,"transaction_type":2,"channel":2,"rank":1,"bank_group":1,"bank":2,"row":3,"column":4,"validity_flags":123,"hpa":18446744073709551615}
{"event":"cxl_poison","memdev":"mem0","trace_type":0,"dpa":4096,"dpa_length":128,"source":2,"flags":0,"hpa":19595792384}
{"event":"cxl_dram","memdev":"mem0","log":2,"hdr_flags":0,"dpa":1048576,"descriptor":1,"type":1,"transaction_type":5,"channel":0,"rank":0,"bank_group":0,"bank":0,"row":0,"column":0,"validity_flags":3,"hpa":19596836864}
{"event":"cxl_general_media","memdev":"mem0","log":1,"hdr_flags":8,"dpa":2097152,"descriptor":2,"type":0,"transaction_type":1,"channel":1,"device":0,"rank":0,"validity_flags":1,"hpa":19597885440}
{"event":"cxl_overflow","memdev":"mem0","log":1,"count":12,"first_ts":1,"last_ts":2}
```

어느 줄이 급할까요? 데이터를 잃은 줄은 무엇이고, 그냥 적어 두면 되는 줄은 무엇일까요? 이 글은 이 여섯 줄을 끝까지 판정하면서 세 가지 질문에 답합니다. **지금 무엇을 해야 하는가**, **로그가 비어 있으면 건강한가**, **오류는 없는데 느리면 고장인가**입니다. 이런 일을 RAS(Reliability, Availability, Serviceability), 곧 오류를 견디고 찾고 고치는 기능이라고 부릅니다.

여섯 줄의 출처는 이렇습니다. 앞의 두 줄은 QEMU 11.1.3의 가상 장치에 오류를 넣고 Debian 13 arm64 게스트(커널 6.12.118)에서 받은 기록이고, 셋째 줄은 [메모리 진단 Ch 6](/blog/tools/debugging/memory/chapter06-cxl-memory-diagnostics)의 x86 게스트에서 받은 것입니다. 나머지 세 줄은 판정을 보려고 만들었습니다. QEMU에서 보는 것은 커널과 도구가 기록을 다루는 방법까지입니다. 실제 장치가 언제 어떤 기록을 내는지는 알 수 없습니다.

커널 소스는 v6.12, `cxl` 명령은 ndctl v81이 기준입니다. RAS 기능의 설명은 컨소시엄의 [CXL 3.1 RAS 백서](https://computeexpresslink.org/wp-content/uploads/2024/08/An-Overview-of-RAS-for-Compute-Express-Link-3.1-Whitepaper.pdf)를 따릅니다.

## 오류 하나가 남기는 흔적

장치가 깨진 데이터를 찾으면 흔적이 한 곳에만 남지 않습니다. 장치와 CPU 사이의 전송에서 난 오류는 또 다른 길로 옵니다.

![장치 안의 깨진 데이터는 Event Log와 커널 trace를 거쳐 cxl monitor로, Poison List를 거쳐 cxl list -L로, CPU가 읽으면 CPU의 오류 보고로 나온다. 링크의 전송 오류는 PCIe AER를 거쳐 dmesg로 온다. Event Log는 읽은 뒤 지워진다](/images/blog/cxl/diagrams/ch15-four-traces.svg)

오른쪽의 네 곳을 보는 도구가 다르고, 빨간 글씨가 있는 첫 길에서는 기록이 사라질 수 있습니다. 그래서 한 곳이 조용하다고 끝내지 않습니다.

| 기능 | 막으려는 문제 | 켜지는 조건 |
|------|------|------|
| Link CRC와 Retry | 링크에서 깨진 전송 단위(flit). 다시 보내므로 사용자는 모름 | 기본 |
| 프로토콜 오류 보고 | 다시 보내도 안 되는 오류를 CPU가 모르는 것 | PCIe AER(Advanced Error Reporting)로 전달([튜토리얼](https://computeexpresslink.org/wp-content/uploads/2023/12/CXL_FMS-2023-Tutorial_FINAL.pdf) 66쪽) |
| Data Poisoning | 깨진 줄을 정상 데이터로 쓰는 것 | 깨졌거나 의심되는 데이터에 표시를 붙여 보냄(백서 5.6절) |
| Viral | 깨진 데이터가 영구 저장소까지 가는 것 | 모든 장치가 지원하지만 기본은 꺼짐. CXL.cache와 CXL.mem에만 적용(백서 5.5절) |
| CXL Isolation | 갑자기 빠진 장치를 끝없이 기다리는 것 | root port의 지원과 소프트웨어 변경이 필요(튜토리얼 60쪽) |

대부분의 오류는 poison으로 충분합니다. 백서는 Viral을 큰 망치라고 부릅니다. 장치 하나의 오류로 그 장치가 속한 계층 전체가 reset을 거치기 때문입니다. 플랫폼의 어떤 장치가 poison 표시를 제대로 다룬다고 보장할 수 없을 때 켭니다.

## Event Log

장치는 이벤트를 심각도에 따라 네 로그에 나누어 쌓고, 커널은 *Get Event Records*(명령 번호 0100h)로 읽습니다. 백서 5.1절의 권고를 옮기면 등급의 뜻은 이렇습니다.

| `log` | 이름 | 백서가 권하는 쓰임 |
|---|------|------|
| 0 | Informational | 알려 줄 뿐 조치가 필요 없는 것. 온도가 정상으로 돌아옴 |
| 1 | Warning | 조치가 필요할 수 있지만 급하지 않은 것. 정정된 오류 |
| 2 | Failure | host가 바로 살펴야 하는 것 |
| 3 | Fatal | 뒤에 reset이 따라올 만한 오류의 원인 기록 |

권고일 뿐입니다. 같은 절은 **어느 로그에 넣을지는 제조사가 정한다**고 적습니다. 그래서 등급으로 조치를 정하지 않고 기록 안을 봅니다.

v6.12의 커널은 기록을 trace event로 바꿔 내보냅니다. 종류는 [`trace.h`](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/trace.h)에 여덟 가지가 있습니다.

| 이벤트 | 어디서 온 것인가 |
|---|---|
| `cxl_general_media`, `cxl_dram` | 장치의 Event Log. 메모리의 한 위치에서 난 일 |
| `cxl_memory_module` | 장치의 Event Log. 온도, 수명처럼 장치 전체의 상태 |
| `cxl_generic_event` | 장치의 Event Log. 커널이 모르는 종류 |
| `cxl_overflow` | Event Log가 넘쳐 장치가 기록을 버림 |
| `cxl_poison` | poison 목록을 조회하거나, 손으로 넣고 지울 때 |
| `cxl_aer_uncorrectable_error`, `cxl_aer_correctable_error` | 링크의 프로토콜 오류 |

`cxl_poison`은 새 오류가 아닐 수 있다는 점을 기억합니다. 목록을 조회할 때마다 다시 나옵니다. 감시 도구가 이 줄을 셀 때마다 오류가 하나씩 는다고 보면 틀립니다.

### 여섯 줄을 판정합니다

[글 끝의 `cxl_triage.py`](#전체-코드)는 한 줄에서 아래 순서로 봅니다.

1. `type`이 잘못된 주소를 뜻하면 데이터 문제가 아닙니다. 접근한 주소가 틀렸습니다.
2. `descriptor`의 bit 0이 켜졌으면 정정하지 못한 오류입니다. 그 자리의 데이터를 잃었습니다.
3. bit 1만 켜졌으면 정정된 오류가 정해 둔 횟수를 넘은 것입니다. 데이터는 아직 맞습니다.
4. `hdr_flags`는 장치가 스스로 요청하는 조치입니다. 정비, 성능 저하, 교체가 있습니다.

```bash
python3 cxl_triage.py events.jsonl
```

```text
  1 mem0 info    dpa 0x1000 corrected or informational, keep the record
      at channel 1, rank 0, device 5
  2 mem0 warning dpa 0x2000 BAD DATA  no CPU address found
      at channel 2, rank 1, bank_group 1, bank 2, row 3, column 4
  3 mem0 -       dpa 0x1000 +128 B  list entry, not a new error  hpa 0x490001000
  4 mem0 failure dpa 0x100000 BAD DATA  hpa 0x490100000
      at channel 0, rank 0
  5 mem0 warning dpa 0x200000 RISING   corrected errors passed the threshold  hpa 0x490200000
      at channel 1
      device asks: maintenance needed
  6 mem0 warning LOST     12 records, read the poison list
```

DPA(Device Physical Address)는 장치 안에서 센 주소이고, HPA(Host Physical Address)는 CPU가 쓰는 물리 주소입니다.

- **둘째 줄은 `warning`인데 데이터를 잃었습니다.** 이 값은 QEMU에 넣어 준 것이라 실제 장치가 이렇게 낸다는 뜻은 아닙니다. 다만 등급만 거르는 감시 도구라면 이 줄을 놓칩니다.
- **둘째 줄의 `hpa`는 모든 비트가 1입니다.** 커널이 이 DPA의 CPU 주소를 찾지 못했다는 표시이고, 주소가 아닙니다. region이 없을 때도, [주소를 바꾸는 계산이 실패했을 때도](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/region.c#L2920-L2931) 같은 값이 나옵니다. 펌웨어가 처음부터 일반 메모리로 넘긴 CXL 메모리는 [region이 보이지 않아도 쓰이고 있을 수 있으므로](/blog/embedded/hardware/cxl/chapter08-cxl-mem) "아무도 쓰지 않는다"로 읽지 않습니다. 먼저 `cxl list -R`로 이 장치를 쓰는 region이 있는지 봅니다.
- **셋째 줄은 새 오류가 아니지만 끝난 일도 아닙니다.** 전에 표시한 128 B를 다시 알려 준 것이고, 그 데이터는 지금도 믿을 수 없습니다. CPU 주소가 있으므로 그 페이지를 아직 빼지 않았다면 넷째 줄과 같이 다룹니다.
- **넷째 줄이 가장 급합니다.** 데이터를 잃었고 CPU 주소도 있으니 누군가 쓰고 있을 수 있습니다. `transaction_type` 5는 장치가 메모리를 순찰하다(scrub) 찾았다는 뜻입니다. 1이라면 CPU가 읽다가 나온 것이므로 이미 프로그램에 닿았을 수 있습니다.
- **다섯째 줄의 `rank 0`, `device 0`은 출력에 없습니다.** `validity_flags`가 1이라 channel만 맞는 값이고, 나머지 0은 빈칸입니다. JSON에는 0으로 적혀 있어 0번 rank의 고장으로 읽기 쉽습니다.
- **여섯째 줄은 기록 12개를 잃었다는 뜻입니다.** 무엇을 잃었는지는 알 수 없습니다. poison 목록을 따로 읽어 채웁니다.

프로그램이 판정하지 못한 줄에는 `UNCLEAR`가 붙고, 끝에 사람이 읽을 줄 번호가 나오며 종료 코드가 1이 됩니다. 모르는 종류의 기록, 잘린 줄, 그리고 오류 비트는 없는데 장치가 Failure나 Fatal로 적은 기록이 여기에 들어갑니다.

### 로그가 비어 있어도 건강하다는 뜻은 아닙니다

빈 파일을 넣으면 프로그램은 이렇게 답합니다.

```text
no records. This does not show that the device is healthy
```

커널이 기록을 가져오는 코드를 보면 이유가 나옵니다. [`cxl_mem_get_records_log()`](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/mbox.c#L987-L1040)는 기록을 읽어 trace event로 내보내고, **곧바로 장치에서 지웁니다.** trace를 켜 둔 프로그램이 있는지는 확인하지 않습니다. 아무도 듣지 않았다면 기록은 어디에도 남지 않습니다.

부팅 때도 같습니다. 드라이버는 장치를 붙이면서 [네 로그를 모두 읽고 비웁니다](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/pci.c#L784-L788). `cxl monitor` 서비스가 뜨기 전이라면 지난번에 쌓인 기록은 그때 사라집니다. 놓치지 않으려면 커널 명령줄에 `trace_event=cxl:*`를 넣어 부팅 초기부터 trace buffer에 남기고, `/sys/kernel/tracing/trace`에서 읽습니다. CXL 코어가 커널에 내장된 경우(`CONFIG_CXL_BUS=y`)의 방법이고, 이 글에서는 실행하지 않았습니다.

펌웨어가 기록을 먼저 가져가는 서버도 있습니다. 로그가 왜 비었는지 길목마다 확인하는 방법은 [Embedded Debugging Ch 9](/blog/tools/debugging/embedded/chapter09-cxl-device-troubleshoot)에서 다룹니다.

## 데이터를 잃은 페이지를 빼냅니다

넷째 줄로 돌아갑니다. v6.12의 CXL 드라이버는 이 기록을 **알리기만 합니다.** 문제가 난 페이지를 쓰지 못하게 막는 코드는 `drivers/cxl/`에 없습니다. 이미 poison 표시가 붙었으므로 CPU가 읽으면 오류로 드러나지만, 언제 읽을지는 모릅니다. 먼저 빼내려면 커널의 [페이지 offline](https://github.com/torvalds/linux/blob/v6.12/Documentation/ABI/testing/sysfs-memory-page-offline) 기능을 씁니다.

| 상태 | 쓰는 파일 | 하는 일 |
|---|---|---|
| 정정된 오류가 늘고 있음(`RISING`) | `soft_offline_page` | 내용을 다른 페이지로 옮기고 그 자리를 다시 쓰지 않음. 프로세스를 죽이지 않고, 옮길 수 없으면 실패함 |
| 데이터를 잃음(`BAD DATA`) | `hard_offline_page` | 페이지를 버림. **그 페이지를 쓰던 프로세스를 죽일 수 있음** |

> ⚠️ 아래의 `0x490100000`은 이 글의 예입니다. 자기 로그의 `hpa`로 바꿉니다. 주소를 틀리면 멀쩡한 페이지를 버리고 엉뚱한 프로세스를 죽입니다. `/proc/sys/vm/memory_failure_recovery`가 0인 서버에서는 [커널이 panic으로 멈추므로](https://github.com/torvalds/linux/blob/v6.12/mm/memory-failure.c#L2225-L2226) 먼저 1인지 봅니다. 이 명령은 ABI 문서와 소스로 확인했고, 이 글에서 실행하지는 않았습니다.

```bash
cat /proc/sys/vm/memory_failure_recovery      # has to be 1
echo 0x490100000 > /sys/devices/system/memory/hard_offline_page
dmesg | grep 'recovery action for' | tail -1
```

여기에는 주소를 옮겨 적다 틀리기 쉬운 곳이 있습니다. 이 파일은 `0x`가 붙으면 16진수로, 없으면 [10진수로 읽습니다](https://github.com/torvalds/linux/blob/v6.12/drivers/base/memory.c#L607-L622). 그런데 `cxl_general_media`와 `cxl_dram`을 trace 파일에서 글자로 보면 [`hpa=490100000`처럼 `0x` 없는 16진수입니다](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/trace.h#L370-L385). 그대로 복사하면 오류 없이 전혀 다른 주소가 됩니다. JSON의 `hpa`는 10진수라 그대로 써도 맞습니다.

결과는 `echo`의 오류와 dmesg의 마지막 단어로 판단합니다. 커널은 `recovery action for`로 시작하는 줄에 [처리 결과를 적습니다](https://github.com/torvalds/linux/blob/v6.12/mm/memory-failure.c#L1326-L1340).

| dmesg의 결과 | 뜻 | `echo` |
|---|---|---|
| `Recovered` | 페이지를 뺌 | 성공 |
| `Delayed` | 처리를 나중으로 미룸. 페이지가 아직 어딘가에 남아 있을 수 있음 | 성공 |
| `Failed`, `Ignored` | 빼지 못함. 커널이 쓰는 페이지 등 | 오류 |

`/proc/meminfo`의 `HardwareCorrupted`가 늘었는지로는 알 수 없습니다. 같은 함수가 결과를 보기 전에 이 값을 먼저 올리므로 **실패해도 늘어납니다.** 결과 줄 대신 `memory outside kernel control`이 나왔다면 커널이 관리하는 메모리의 주소가 아닌 것이니 숫자부터 다시 봅니다.

커널은 뺀 페이지의 목록을 메모리에만 두므로 재부팅하면 잊습니다. 장치를 바꾸기 전까지의 임시 조치입니다.

`BAD DATA`에 CPU 주소가 없으면 어느 페이지를 뺄지 알 수 없습니다. region의 시작 주소에 DPA를 더해 직접 만들지 않습니다. 장치 여러 개를 묶은 region에서는 그 덧셈이 틀립니다([Ch 8](/blog/embedded/hardware/cxl/chapter08-cxl-mem)).

## Poison

poison은 장치가 "이 줄은 믿을 수 없다"고 붙인 표시이고, 단위는 64 B입니다. 장치는 표시한 주소의 목록을 갖고 있다가 *Get Poison List*(4300h)로 알려 줍니다. 장치가 지원할 때만 있는 기능입니다.

### Poison List

> ⚠️ `inject_poison`은 지정한 자리의 데이터를 읽지 못하게 만듭니다. 쓰고 있는 메모리에 넣지 말고, 버려도 되는 시험용 장치에서만 씁니다.

목록이 어떻게 보이는지 두 경로로 채워 봤습니다. 하나는 장치 내부의 오류를 흉내 내는 QEMU 명령 `cxl-inject-poison`(DPA `0x1000`, 128 B)이고, 다른 하나는 커널의 debugfs 파일입니다.

```bash title="cxl-poison-example.sh"
echo 0x2000 > /sys/kernel/debug/cxl/mem0/inject_poison
cxl list -m mem0 -L -u
```

출력의 줄바꿈만 정리했습니다.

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

`source`는 poison이 어디서 왔는지입니다. 장치가 스스로 찾으면 Internal, 밖에서 이미 깨진 채로 들어오면 External, 시험으로 넣으면 Injected이고, Unknown과 Vendor Specific이 더 있습니다. External이 많다면 이 장치가 아니라 데이터를 보낸 쪽을 먼저 의심합니다.

`offset`은 `-m`으로 보면 장치 안의 DPA이고, `-r`로 region을 보면 region의 시작부터 센 값입니다([ndctl v81 문서](https://github.com/pmem/ndctl/blob/v81/Documentation/cxl/cxl-list.txt)). 두 숫자를 섞어 비교하지 않습니다. 목록이 전부가 아닐 수도 있습니다. 커널은 한 번 조회에 [많아야 1024개에서 멈추고](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/mbox.c#L1375-L1382) 그 사실은 디버그 메시지로만 남깁니다. 장치가 목록을 다 담지 못했다면 trace의 `flags`에 Overflow가 붙습니다.

### Poison이 있는데 event가 없을 수 있습니다

event와 poison 목록은 서로 다른 것을 셉니다. 백서 5.6절에 따르면 poison은 **처음 찾았을 때나 소비할 때만** 기록하고, 이미 표시된 줄을 다시 보낼 때는 기록하지 않습니다.

- 이미 표시된 줄을 CPU가 또 읽으면, 장치는 표시와 함께 데이터를 보내고 event는 남기지 않습니다.
- CPU가 깨진 데이터를 써 넣으면, 원인이 장치가 아니므로 media event가 없습니다. 목록에만 올라갑니다.
- 줄의 일부만 새로 쓰면 표시가 지워지지 않습니다. 그 쓰기가 깨진 부분을 고쳤는지 장치가 알 수 없기 때문입니다.

그래서 이벤트가 조용해도 `cxl list -L`을 따로 봅니다.

### 목록에서 지우는 것은 복구가 아닙니다

debugfs의 `clear_poison`에 주소를 쓰면 항목이 사라집니다. 앞의 게스트에서 `0x1000`을 지우자 128 B 항목이 `0x1040`의 64 B로 줄었고, 그것까지 지우자 목록이 비었습니다. 64로 나누어지지 않는 `0x2001`은 `EINVAL`로 거절됐습니다.

사라진 것은 표시뿐입니다. 커널은 지우면서 그 자리에 [0을 64 B 씁니다](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/memdev.c#L359-L376). 원래 데이터는 돌아오지 않고, 읽는 프로그램은 이제 오류 대신 0을 받습니다. 쓰고 있는 메모리에서 이렇게 하면 **드러나던 오류가 조용한 오류로 바뀝니다.** 데이터를 백업이나 상위 계층에서 되살린 뒤에 지웁니다.

## CVME — Corrected Volatile Memory Error

CVME는 휘발성 메모리에서 나서 **고쳐진** 오류입니다. 데이터는 맞지만 늘어나는 속도가 고장을 예고할 수 있습니다. 장치는 오류마다 알리는 대신 횟수가 임계값을 넘으면 알립니다. 앞의 다섯째 줄이 그 기록입니다.

여기에 침묵의 함정이 하나 더 있습니다. 백서 3.2절에 따르면 3.1 전의 방식은 이렇습니다.

- 임계값은 장치 전체에 하나입니다. 어느 DIMM에서 늘었는지 나누어 세지 않습니다.
- 넘으면 Warning 기록을 **한 번** 만들고, 다시 설정하기 전에는 더 만들지 않습니다.

임계값 기록이 한 번 온 뒤 조용해진 것은 오류가 멈춰서가 아닐 수 있습니다. `ndctl` 문서의 `cxl list -H` 예에 있는 `volatile_errors`처럼 횟수를 직접 읽어 확인합니다.

3.1은 선택 기능으로 *Advanced Programmable CVME Threshold*를 더했습니다. 임계값을 세 등급(Informational, Warning, Failure)에 따로 두고, 세는 단위를 고를 수 있습니다.

| 카운터 단위 | 세는 방법 |
|------|------|
| Full HDM Range | 장치 전체에 카운터 하나 |
| Per Memory Media FRU | DIMM처럼 갈아 끼우는 부품(FRU, Field Replaceable Unit)마다. 장치가 나뉘어 있을 때만 |
| Per Rank | rank마다 |

카운터는 나뉘지만 임계값까지 DIMM마다 다르게 줄 수는 없습니다. 기간을 정해 카운터를 되돌리는 것도 됩니다. 이 기능을 켜면 기존 방식의 임계값은 자동으로 꺼집니다. 예전 경고에 기대던 감시 도구가 있다면 새 임계값도 함께 설정합니다.

[CXL 4.0 백서](https://computeexpresslink.org/wp-content/uploads/2025/11/CXL_4.0-White-Paper_FINAL.pdf)는 CVME 보고와 순찰 주기별 오류 기록을 더 개선했다고 적습니다. 고장 난 행을 예비 행으로 바꾸는 PPR(Post Package Repair)의 변화와 함께 [Ch 5](/blog/embedded/hardware/cxl/chapter05-cxl-4-features)에서 다뤘습니다.

## 링크의 오류는 다른 길로 옵니다

전송 중에 난 오류는 Event Log가 아니라 PCIe의 AER로 옵니다. QEMU로 CXL.mem 데이터 ECC 오류를 넣었을 때 처음에는 아무 로그도 없었습니다. 장치의 상태 비트는 켜졌지만 AER의 internal error가 **기본으로 가려져**(mask) 있었기 때문입니다. `setpci`로 가린 것을 풀고 다시 넣자 이렇게 진행했습니다.

| 순서 | 로그 |
|---|---|
| 1 | `frozen state error detected, disable CXL.mem` |
| 2 | 링크 reset |
| 3 | `restart CXL.mem after slot reset` |
| 4 | `device recovery successful` |

`recovery successful`은 **장치를 다시 붙였다**는 말입니다. 이 실험에는 쓰고 있는 region이 없었으므로 데이터가 남는지는 확인하지 못했습니다. 쓰던 중이라면 드라이버를 떼는 1번에서 그 메모리에 닿을 수 없게 됩니다. mask를 푸는 명령과 전체 로그는 [Ch 11](/blog/embedded/hardware/cxl/chapter11-linux-driver)에, 쓰던 장치가 빠진 뒤 커널에 남는 것은 [Postmortem Ch 5](/blog/tools/debugging/postmortem/chapter05-cxl-device-postmortem)에 있습니다.

## Performance Considerations

이번에는 오류가 하나도 없는데 느린 경우입니다. 먼저 물을 것은 **링크가 낼 수 있는 최대에 가까운가**입니다. 가깝다면 고장이 아니라 한계이고, 멀다면 이유를 찾습니다.

[CXL 소개 논문](https://arxiv.org/abs/2306.11227) 6.3절의 계산을 32 GT/s, x16, 68B flit에서 읽기만 할 때에 적용합니다.

| 단계 | 계산 | 결과 |
|------|------|------|
| 한 방향의 원래 대역폭 | 32 GT/s × 16 ÷ 8 | 64 GB/s |
| 링크가 스스로 쓰는 몫을 뺌 | × 0.939 | 60.1 GB/s |
| 메시지 머리를 뺌 | × 8/9 | 53.4 GB/s |

논문은 마지막 값을 53.5 GB/s로 적습니다. x8이면 절반인 26.7 GB/s입니다. 이 한계를 실제 장치의 측정값과 비교하면 이렇습니다. 측정값은 [Melody 논문](https://arxiv.org/abs/2409.14317) Table 1의 읽기 대역폭이고, 비율은 계산했습니다.

| 장치 | 폭 | 측정 | 한계 대비 |
|---|---|---:|---:|
| CXL-A | x8 | 24 GB/s | 90% |
| CXL-B | x8 | 22 GB/s | 82% |
| CXL-C(FPGA) | x8 | 18 GB/s | 67% |
| CXL-D | x16 | 52 GB/s | 97% |

x16 장치를 샀는데 24 GB/s가 나온다면 장치가 느린 것이 아니라 **x8로 연결된 것**일 수 있습니다. `lspci -vv`의 `LnkCap`(가능한 값)과 `LnkSta`(지금 값)를 비교합니다. 폭과 속도가 모두 맞는데 한계의 절반쯤이면 메모리를 읽는 스레드 수와 장치 안의 DRAM 채널을 봅니다.

이 계산은 읽기만 할 때의 것입니다. CXL은 두 방향을 따로 쓰므로 읽기와 쓰기를 섞으면 합이 53.4 GB/s를 넘을 수 있습니다. 64 GT/s의 256B flit에서는 원래 대역폭이 128 GB/s이고 링크 효율이 15/16입니다.

### 80 ns는 재는 곳이 다릅니다

같은 논문의 6.1절은 CXL.mem으로 DRAM을 읽는 시간의 목표를 80 ns, snoop 응답을 50 ns로 옮깁니다. CXL 2.0과 3.0 때의 자료입니다. 둘 다 요청이 **장치의 핀에** 들어가서 응답이 나올 때까지이고, CPU 안과 링크를 지나는 시간은 빠져 있습니다. CPU에서 잰 값이 200 ns를 넘는다고 목표를 어긴 장치라고 할 수 없습니다.

내 서버의 지연 시간을 재는 프로그램과 공개된 측정값은 [Embedded Performance Engineering 3-12](/blog/embedded/performance-engineering/part3-12-cxl-mem-latency)에 있습니다. 컨소시엄도 [4.0 웨비나 Q&A](https://computeexpresslink.org/blog/introducing-the-cxl-4-0-specification-webinar-qa-recap-4386/)의 Q4에서 실제 성능은 설계와 구성, 트래픽에 달려 있다고 답합니다.

장치가 바쁜지는 장치도 알려 줍니다. CXL.mem의 응답에는 현재 부하를 적는 DevLoad 필드가 있고, host는 그것을 보고 요청 속도를 조절합니다(4.1절).

### CHMU는 자주 쓰는 페이지를 셉니다

느린 이유가 배치일 수도 있습니다. 자주 읽는 데이터가 CXL 쪽에 있으면 느립니다. CXL 3.2가 더한 CHMU(CXL Hot-Page Monitoring Unit)는 장치 안에서 구역마다 접근을 세고, 정한 기간에 임계값을 넘긴 구역을 알려 줍니다([3.x 웨비나 자료](https://computeexpresslink.org/wp-content/uploads/2025/02/CXL_Q1-2025-Webinar-Presentation_FINAL.pdf) 16~17쪽). CPU 캐시에서 끝난 접근은 장치까지 오지 않으므로 세지 않습니다.

v6.12의 `drivers/cxl/`에는 CHMU를 다루는 코드가 없고, 이 시리즈에서도 써 보지 않았습니다. 지금 쓸 수 있는 방법은 [메모리 진단 Ch 7](/blog/tools/debugging/memory/chapter07-tiered-memory-diagnostics)에 있습니다.

## Compliance Testing

장치를 고를 때 "CXL 지원"이라는 말만으로는 다른 회사 장치와 붙는지 알 수 없습니다. 컨소시엄은 회원사의 장치를 모아 일주일 동안 네 단계로 시험합니다([프로그램 소개](https://computeexpresslink.org/blog/developing-a-robust-cxl-compliance-program-3614/)).

| 단계 | 확인하는 것 | 방법 |
|------|------|------|
| 1 | 전기 특성 | 신호가 제대로 전달되는지 시험 |
| 2 | 프로토콜 | 정해진 순서를 보내는 exerciser와 analyzer로 시험 |
| 3 | 기능 | 통제된 환경에서 전용 소프트웨어를 실행 |
| 4 | 상호운용성 | 그 자리에 온 다른 회사 장치와 연결 |

모두 통과하고 심사를 거치면 [CXL Integrators List](https://computeexpresslink.org/integrators-list/)에 오릅니다. CXL 2.0 장치의 공식 시험은 2024년 12월에 시작했습니다. 목록에서 볼 것은 이름이 있는지와 **어느 버전으로 통과했는지**입니다. 4단계는 그 자리에 있던 장치와의 결과이므로, 내 CPU와 내 펌웨어의 조합까지 보증하지는 않습니다. 오래 돌렸을 때의 오류율도 이 시험이 말해 주는 것이 아닙니다.

QEMU로는 이 시험을 흉내 낼 수 없습니다. 시험용 창구인 Compliance DOE([Ch 6](/blog/embedded/hardware/cxl/chapter06-cxl-io))를 QEMU 11.1.3의 장치가 [갖추지 않았습니다](https://github.com/qemu/qemu/blob/v11.1.3/hw/mem/cxl_type3.c#L864-L865).

## 운용할 때 보는 순서

평소에는 세 명령을 돌립니다.

```bash
cxl list -m mem0 -H                          # health counters
cxl list -m mem0 -L                          # poison list
cxl monitor --log=/var/log/cxl-events.jsonl  # keeps running, start it before trouble
```

앞의 두 명령은 게스트에서 실행했고, `cxl monitor`는 파일 이름만 바꿔 같은 방식으로 받았습니다. 배포판의 `cxl-monitor` 서비스가 이미 돌고 있을 수 있으니 `systemctl status cxl-monitor`부터 봅니다. 기록이 몇 건뿐일 때 파일에 늦게 나타나는 이유는 [Embedded Debugging Ch 9](/blog/tools/debugging/embedded/chapter09-cxl-device-troubleshoot#넷째--다른-곳에-적히고-있는가)에 있습니다. `-H`가 보여 줄 수 있는 항목 가운데 추이를 볼 것은 `life_used_percent`(수명), `temperature`, `dirty_shutdowns`(정상적으로 끄지 못한 횟수), `volatile_errors`(CVME 횟수), `pmem_errors`입니다. QEMU의 장치는 이 명령을 구현하지 않아 항목이 아예 없습니다([Ch 11](/blog/embedded/hardware/cxl/chapter11-linux-driver)). **항목이 없는 것을 0으로 적지 않습니다.** 횟수는 재부팅과 reset 시각을 함께 적어야 비교할 수 있습니다.

문제가 생기면 이 표에서 시작합니다.

| 본 것 | 먼저 할 일 | 하지 않을 일 |
|---|---|---|
| `BAD DATA`, `hpa` 있음 | 그 페이지를 쓰는 서비스를 옮기고 페이지를 뺌 | poison만 지우기 |
| `BAD DATA`, `no CPU address found` | 그 장치의 메모리를 누가 쓰는지 `cxl list -R`과 부팅 로그로 확인. 쓰는 곳이 없으면 region을 만들기 전에 poison 목록을 확인 | DPA로 주소를 계산해 만들기 |
| `list entry`, `hpa` 있음 | 전에 처리한 주소인지 확인하고, 아니면 `BAD DATA`와 같이 다룸 | 새 오류로 세거나 무시하기 |
| `ADDRESS` | decoder와 region 설정 확인([Ch 8](/blog/embedded/hardware/cxl/chapter08-cxl-mem)) | DRAM 불량으로 판정하기 |
| `RISING` | 횟수의 추이를 재고 교체 계획. 같은 주소가 되풀이되면 soft offline | 한 번 온 뒤 조용하다고 닫기 |
| `replace the hardware` | 데이터를 옮기고 장치 교체 | 재부팅해서 지켜보기 |
| `PROTOCOL` | dmesg에서 복구가 끝났는지, 링크의 폭과 속도가 그대로인지 확인 | `recovery successful`을 데이터가 무사하다는 뜻으로 읽기 |
| `LINK` | 얼마나 자주 오는지 셈 | 한 번 왔다고 장치 교체 |
| `HEALTH`, `UNCLEAR` | 원본 줄을 열어 `media_status`와 등급을 확인. `all data lost`면 백업부터 확인 | 판정이 없으니 괜찮다고 넘기기 |
| `LOST` | `cxl list -L`로 채움 | 나머지 기록만으로 결론 내기 |
| 아무 기록이 없음 | 듣고 있었는지부터 확인 | 정상으로 판정하기 |
| 오류 없이 느림 | 한계 대비 비율, `LnkSta` | 80 ns와 비교하기 |

`mem0`은 있는데 메모리가 늘지 않는 것은 RAS 문제가 아닙니다. region을 만드는 단계에서 막힌 것이므로 [Ch 12의 순서](/blog/embedded/hardware/cxl/chapter12-qemu-emulation#어디서-멈췄는지-찾는-순서)로 찾습니다.

## 자주 하는 실수

| 생각 | 실제로는 |
|---|---|
| "Warning이니 급하지 않다" | 어느 로그에 넣을지는 제조사가 정함. `descriptor`의 bit 0을 봄 |
| "`cxl_poison`이 열 줄이니 오류가 열 번 났다" | 목록을 조회할 때마다 다시 나옴. `trace_type`이 0이면 조회 |
| "상태를 보는 명령이 따로 있다" | `cxl list`에 `-H`를 붙임 |
| "CVME가 늘면 데이터가 깨지고 있다" | 고쳐진 오류. 데이터는 맞지만 추이를 봐야 함 |
| "목표가 80 ns이니 80 ns가 나온다" | 장치 핀에서 잰 목표. CPU와 링크가 빠짐 |

## 정리

- 기록의 등급보다 `descriptor`를 봅니다. bit 0은 데이터를 잃은 것이고, bit 1은 고쳐진 오류가 늘어난 것입니다.
- 위치는 `validity_flags`가 켜진 것만 믿고, `hpa`가 모두 1이면 커널이 CPU 주소를 찾지 못했다는 표시입니다.
- 커널은 기록을 읽고 바로 지웁니다. 문제가 생기기 전에 `cxl monitor`를 켜 둡니다.
- 데이터를 잃은 페이지를 빼는 일은 운영자의 몫입니다. poison을 지우는 것은 복구가 아닙니다.
- 느리면 먼저 링크의 한계와 비교합니다. 32 GT/s에서 읽기만 할 때 x16은 53.4 GB/s, x8은 26.7 GB/s입니다.

## 시리즈 마무리

이 시리즈는 CXL 3.1의 프로토콜과 4.0의 공개된 변경 사항, Linux v6.12와 QEMU 11.1.3의 구현을 15편으로 나누어 봤습니다. 실행은 QEMU 게스트까지였고 CXL 하드웨어는 쓰지 않았습니다.

| 부분 | 장 | 주제 |
|------|-----|------|
| 개념과 구조 | 1~5 | CXL의 자리와 진화, 장치 유형, 일관성, fabric, 4.0의 새 기능 |
| 프로토콜 | 6~10 | CXL.io, CXL.cache, CXL.mem, flit, ARB/MUX |
| 구현과 운용 | 11~15 | Linux 드라이버, QEMU, switch, 보안, RAS와 성능 |

여기서 더 나아가려면 하려는 일에 따라 고릅니다.

- 어떤 데이터를 CXL 메모리에 둘지 정하려면 [HBM·GDDR 심화 Ch 9](/blog/embedded/hardware/hbm/chapter09-cxl-mem)
- 부팅 때 펌웨어가 하는 일은 [Bootloader Internals Ch 34](/blog/embedded/bootloader/chapter34-pcie-enumeration)부터
- 링크 암호화와 장치 인증은 [Embedded Security Ch 11](/blog/embedded/embedded-security/chapter11-pcie-cxl-ide)부터
- 짧은 실습으로 다시 훑으려면 [Modern Embedded Recipes: PCIe에서 CXL로](/blog/embedded/modern-recipes/part11-15-pcie-to-cxl)

## 전체 코드

이 글의 커널과 도구에서 나오는 JSON을 읽습니다. 다른 버전에서는 항목의 이름과 비트를 그 버전의 `trace.h`와 맞춰 봅니다.

```python title="cxl_triage.py"
# cxl_triage.py - sort the lines of a `cxl monitor` log by what to do next
# exit code: 0 every line was judged, 1 a person has to read some of them
import json
import sys

LOG = ["info", "warning", "failure", "fatal"]
NO_HPA = 2**64 - 1                       # the kernel could not find a CPU address
FLAGS = [(4, "permanent"), (8, "maintenance needed"),
         (16, "slower than before"), (32, "replace the hardware")]
HEALTH = [(1, "maintenance needed"), (2, "slower than before"), (4, "replace the hardware")]
MEDIA = ["normal", "not ready", "write persistency lost", "all data lost",
         "write persistency lost at power loss", "write persistency lost at shutdown",
         "write persistency loss imminent", "all data lost at power loss",
         "all data lost at shutdown", "all data loss imminent"]
WHERE = {                                # location field -> its validity bit
    "cxl_general_media": {"channel": 1, "rank": 2, "device": 4},
    "cxl_dram": {"channel": 1, "rank": 2, "bank_group": 8, "bank": 16,
                 "row": 32, "column": 64},
}
BAD_ADDRESS = {"cxl_general_media": 1, "cxl_dram": 2}   # type: invalid address
unclear = []                             # numbers of the lines a person has to read

def ask_person(number, text):
    unclear.append(number)
    return f"UNCLEAR  {text}"

def address(e):
    return "no CPU address found" if e["hpa"] == NO_HPA else f"hpa {e['hpa']:#x}"

def media(number, e, seen):
    name, bits = e["event"], e["descriptor"]
    if e["type"] == BAD_ADDRESS[name]:
        verdict = "ADDRESS  the device refused this address, check the decoders"
        if bits & 1:
            verdict += "; uncorrected"
    elif bits & 1:
        verdict = f"BAD DATA  {address(e)}"
    elif bits & 2:
        verdict = f"RISING   corrected errors passed the threshold  {address(e)}"
    elif e["log"] >= 2:
        verdict = ask_person(number, "no error bit is set, but the device logged it as serious")
    else:
        verdict = "corrected or informational, keep the record"
    if bits & 4:
        verdict += "; poison list is full"
    place = [f"{k} {e[k]}" for k, bit in WHERE[name].items() if e["validity_flags"] & bit]
    key = (e["memdev"], e["dpa"])
    seen[key] = seen.get(key, 0) + 1
    if seen[key] > 1:
        verdict += f" (seen {seen[key]} times)"
    return f"dpa {e['dpa']:#x} {verdict}\n      at {', '.join(place) or 'no valid location'}"

def module(number, e):
    state, asks = e["media_status"], [text for bit, text in HEALTH if e["health_status"] & bit]
    text = f"HEALTH   media {MEDIA[state] if state < len(MEDIA) else state}"
    text += f"; {', '.join(asks)}" if asks else ""
    if state or e["log"] >= 2 or e["health_status"] & ~7:
        text = ask_person(number, text)
    return text

def poison(e):
    kind = ["list entry, not a new error", "injected by hand", "cleared by hand"][e["trace_type"]]
    where = "" if e["trace_type"] == 2 else f"  {address(e)}"
    more = "; the list overflowed, some are missing" if e["flags"] & 2 else ""
    return f"dpa {e['dpa']:#x} +{e['dpa_length']} B  {kind}{where}{more}"

def judge(number, e, seen):
    name = e["event"]
    if name == "cxl_overflow":
        return f"LOST     {e['count']} records, read the poison list"
    if name == "cxl_poison":
        return poison(e)
    if name in WHERE:
        return media(number, e, seen)
    if name == "cxl_memory_module":
        return module(number, e)
    if name == "cxl_aer_correctable_error":
        return f"LINK     corrected, status {e['status']:#x}, watch how often it comes"
    if name == "cxl_aer_uncorrectable_error":
        return f"PROTOCOL status {e['status']:#x}, look for the recovery in dmesg"
    return ask_person(number, f"this program does not know {name}")

records, seen = 0, {}
for number, line in enumerate(open(sys.argv[1]), 1):
    if not line.strip():
        continue
    try:
        event = json.loads(line)
        level = LOG[event["log"]] if "log" in event else "-"
        asks = [text for bit, text in FLAGS if event.get("hdr_flags", 0) & bit]
        text = f"{number:3} {event['memdev']} {level:7} {judge(number, event, seen)}"
    except (ValueError, KeyError, IndexError, TypeError) as error:
        unclear.append(number)
        print(f"{number:3} UNCLEAR  cannot read this line ({type(error).__name__}: {error})")
        print(f"      {line.strip()[:70]}")
        continue
    records += 1
    print(text + (f"\n      device asks: {', '.join(asks)}" if asks else ""))
if not records:
    print("no records. This does not show that the device is healthy")
if unclear:
    print(f"a person has to read line {', '.join(map(str, sorted(set(unclear))))}")
sys.exit(1 if unclear or not records else 0)
```

## 관련 항목

- [Embedded Debugging Ch 9: CXL 디바이스 트러블슈팅](/blog/tools/debugging/embedded/chapter09-cxl-device-troubleshoot) — 오류가 났다는데 로그가 비었을 때 막힌 곳을 찾는 방법
- [메모리 진단 Ch 6: CXL 메모리 진단](/blog/tools/debugging/memory/chapter06-cxl-memory-diagnostics) — region이 있는 게스트에서 `hpa`까지 채워진 기록
- [Ch 11: Linux drivers/cxl/ 분석](/blog/embedded/hardware/cxl/chapter11-linux-driver) — AER mask와 복구 과정의 코드
- [Ch 1: CXL의 자리와 진화](/blog/embedded/hardware/cxl/chapter01-cxl-position) — 시리즈의 시작

## 시리즈 자료 출처 안내

이 글은 CXL 3.1 RAS 백서, CXL 소개 논문(arXiv 2306.11227), FMS 2023 튜토리얼, 컨소시엄의 3.x 웨비나 자료와 적합성 시험 소개 글, CXL 4.0 백서와 Q&A, Melody 논문(arXiv 2409.14317), Linux v6.12의 `drivers/cxl/`과 ABI 문서, ndctl v81의 문서와 소스를 근거로 합니다. 게스트의 출력은 커널 6.12.116과 6.12.118에서 얻었습니다. 전체 자료 정책은 [Ch 1](/blog/embedded/hardware/cxl/chapter01-cxl-position#시리즈-자료-출처-안내)에 있습니다.

> CXL® and Compute Express Link® are trademarks of the Compute Express Link Consortium, Inc.
