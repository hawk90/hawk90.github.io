---
title: "부트 시 메모리 토폴로지 — Firmware 정보와 Linux NUMA·Tier·Zone의 경계"
slug: "embedded/bootloader/chapter36-boot-memory-topology"
date: 2026-06-19T09:03:00
description: "느린 메모리를 단 서버에서 커널이 두 노드를 똑같이 취급하는 이유를 SRAT·SLIT·HMAT에서 찾습니다. HMAT 값으로 memory tier 번호를 계산하고, HMAT가 있어도 층이 나뉘지 않는 네 가지 경우를 스크립트로 재현합니다."
series: "Bootloader Internals"
seriesOrder: 36
tags: [embedded, bootloader, memory-topology, srat, hmat, numa, cxl-mem, tiered-memory]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **메모리가 느리다는 사실은 펌웨어가 HMAT라는 표로 알려 줘야 커널이 압니다.** 거리만 적은 SLIT로는 부족합니다. HMAT가 없거나 값이 어긋나면 커널은 느린 메모리를 DRAM과 같은 층에 두고, 안 쓰는 페이지를 내려보내지 않습니다.

## 어떤 문제를 푸는가

DRAM 2 GB와 느린 확장 메모리 2 GB를 단 보드가 있습니다. 자주 쓰는 데이터는 DRAM에 두고, 안 쓰는 페이지는 느린 쪽으로 내려보내고 싶습니다. 리눅스에는 그런 기능(demotion)이 있어서 켰습니다. 그런데 DRAM이 모자라도 느린 쪽으로 내려가는 페이지가 없습니다. 부팅 로그에는 내려보낼 곳이 없다고 나옵니다.

```text
[    1.478049] Demotion targets for Node 0: null
[    1.478178] Demotion targets for Node 1: null
```

펌웨어는 두 노드의 거리를 40으로 제대로 적었습니다. 자기 자신이 10이므로 네 배 멀다는 뜻입니다. 그런데도 커널은 두 노드를 같은 층(`memory_tier4`)에 넣었습니다. **펌웨어의 어느 표가 빠졌고, 그 표를 넣은 뒤에도 안 되면 무엇을 봐야 할까요?**

기준은 Linux v6.12입니다. 부팅 결과는 QEMU 11.1.3의 arm64 게스트(Debian 13, 커널 6.12.116)에서 얻었습니다. QEMU에서는 메모리가 실제로 느려지지 않습니다. 여기서 보는 것은 속도가 아니라 **커널이 표를 읽고 내린 결정**입니다.

## 표마다 정하는 것이 다릅니다

CPU마다 가까운 메모리와 먼 메모리가 있는 구조를 NUMA(Non-Uniform Memory Access)라고 합니다. 커널은 메모리를 노드라는 묶음으로 나누는데, 어느 주소가 어느 묶음인지, 얼마나 먼지를 직접 재지 않습니다. 펌웨어가 ACPI 표로 넘긴 것을 믿습니다.

![펌웨어가 적은 SRAT는 노드 번호로, SLIT는 노드의 순서와 다음에 빌릴 노드로, HMAT는 memory tier와 페이지를 내려보낼 노드로 이어진다. SLIT는 내려보낼 후보가 여럿일 때만 쓰이고, demotion_enabled를 켜야 실제로 이동한다](/images/blog/bootloader/diagrams/chapter36-tables-to-decisions.svg)

| 표 | 적힌 것 | 이 보드의 값 |
|---|---|---|
| SRAT(System Resource Affinity Table) | 주소 범위와 CPU가 속한 노드 | 노드 0: CPU 4개와 2 GB. 노드 1: 메모리 2 GB만 |
| SLIT(System Locality Information Table) | 노드 사이의 상대 거리 | 10과 40 |
| HMAT(Heterogeneous Memory Attribute Table) | 지연(ns)과 대역폭 | 노드 0: 100 ns, 20 GB/s. 노드 1: 300 ns, 5 GB/s |

앞에서 본 증상은 HMAT가 빠진 경우입니다. SLIT의 40은 메모리가 모자랄 때 어느 노드에서 먼저 빌릴지에 쓰입니다. 부팅 로그의 `Fallback order for Node 0: 0 1`이 그 순서입니다. 층(memory tier)을 나누는 코드는 SLIT를 보지 않습니다. 다만 층이 이미 나뉜 뒤 내려보낼 노드가 여럿이면 그중 가까운 쪽을 고를 때 거리를 씁니다([`establish_demotion_targets()`](https://github.com/torvalds/linux/blob/v6.12/mm/memory-tiers.c#L414)).

SRAT가 적는 번호는 proximity domain이라고 부르며, 커널이 이것을 노드 번호로 바꿉니다. 이 글의 예에서는 두 번호가 같지만 늘 그렇지는 않습니다. [Ch 35](/blog/embedded/bootloader/chapter35-uefi-cxl-init)에서는 SRAT에 없는 CXL 주소 범위에 커널이 새 번호를 붙였습니다.

## HMAT를 넣고 다시 부팅하면

같은 게스트에 HMAT만 더했습니다. 부팅 로그에서 커널이 읽은 값을 먼저 봅니다.

```text
[    0.825589] acpi/hmat: Locality: Flags:00 Type:Access Latency Initiator Domains:1 Target Domains:2 Base:100000
[    0.826041] acpi/hmat:   Initiator-Target[0-0]:100 nsec
[    0.826319] acpi/hmat:   Initiator-Target[0-1]:300 nsec
[    0.826570] acpi/hmat: Locality: Flags:00 Type:Access Bandwidth Initiator Domains:1 Target Domains:2 Base:1024
[    0.826955] acpi/hmat:   Initiator-Target[0-0]:20480 MB/s
[    0.827094] acpi/hmat:   Initiator-Target[0-1]:5120 MB/s
...
[    2.497729] Demotion targets for Node 0: preferred: 1, fallback: 1
[    2.497901] Demotion targets for Node 1: null
```

`Initiator`는 메모리를 읽는 쪽(CPU가 있는 노드), `Target`은 읽히는 메모리입니다. 층은 이렇게 바뀌었습니다.

| | HMAT 없음 | HMAT 있음 |
|---|---|---|
| 거리 | 10, 40 | 10, 40 |
| 노드 0의 층 | `memory_tier4` | `memory_tier4` |
| 노드 1의 층 | `memory_tier4` | `memory_tier54` |
| 노드 0에서 내려보낼 곳 | 없음 | 노드 1 |

숫자가 작을수록 빠른 층입니다. 이제 내려보낼 곳이 정해졌습니다. 그래도 아직 페이지가 움직이지는 않습니다. `/sys/kernel/mm/numa/demotion_enabled`의 기본값이 `false`이기 때문입니다. 켠 뒤에 실제로 옮겨졌는지 세는 방법은 [Tiered Memory 진단](/blog/tools/debugging/memory/chapter07-tiered-memory-diagnostics)에서 다룹니다.

커널이 해석한 값은 노드마다 `/sys/devices/system/node/node1/access0/initiators/` 아래의 `read_latency`와 `read_bandwidth`에도 나옵니다. 이 값은 측정값이 아니라 [플랫폼의 정격값](https://github.com/torvalds/linux/blob/v6.12/Documentation/admin-guide/mm/numaperf.rst)입니다. 펌웨어가 잘못 적으면 커널은 틀린 값을 그대로 믿습니다.

### 54는 어디서 나온 숫자인가

커널은 CPU와 메모리를 함께 가진 노드를 DRAM으로 보고 거리 576을 줍니다. 다른 노드는 [DRAM보다 몇 배 느린지](https://github.com/torvalds/linux/blob/v6.12/mm/memory-tiers.c#L785-L811)를 곱합니다. 지연에는 비례하고 대역폭에는 반비례합니다.

| 노드 | 계산 | 추상 거리(abstract distance) | 128로 나눈 층 번호 |
|---|---|---|---|
| 0 | 기준 | 576 | 4 |
| 1 | 576 × (300 / 100) × (20480 / 5120) | 6912 | 54 |

계산이 부팅 결과와 맞습니다. 층 하나의 폭이 128이므로 DRAM의 층은 512부터 639까지입니다. **DRAM보다 11%쯤(640 ÷ 576) 넘게 느려야 다른 층이 됩니다.** 4나 54는 정해진 이름이 아니라 계산 결과라서, 값이 달라지면 번호도 달라집니다. 스크립트에서 "tier 1은 CXL"처럼 고정해 두지 않습니다.

## HMAT가 있는데도 나뉘지 않을 때

표를 넣었는데 증상이 그대로인 경우가 더 어렵습니다. 표를 읽어 커널과 같은 계산을 하는 `hmattier.py`를 만들고, 일부러 어긋난 표를 넣어 보았습니다. 스크립트는 글 끝에 있습니다. 먼저 방금 부팅한 게스트와 같은 값의 표입니다.

```bash
python3 mktables.py                      # make the sample tables
python3 hmattier.py guest/srat.bin guest/hmat.bin
```

```text
node 0: 100 ns, 20480 MB/s, distance 576, memory_tier4
node 1: 300 ns, 5120 MB/s, distance 6912, memory_tier54, no CPU
demotion: [0] -> [1]
```

실제 부팅에서 본 4와 54, 노드 0에서 1로 내려가는 방향이 그대로 나옵니다. 이제 어긋난 표 네 개를 봅니다.

**1. 차이가 작습니다.** 지연이 110 ns이고 대역폭은 DRAM과 같습니다.

```text
node 0: 100 ns, 20480 MB/s, distance 576, memory_tier4
node 1: 110 ns, 20480 MB/s, distance 633, memory_tier4, no CPU
demotion: no target
```

633은 639보다 작아 같은 층입니다. 표도 커널도 정상입니다. 이 정도 차이라면 페이지를 옮기는 비용이 더 클 수 있으므로, 층을 억지로 나누기 전에 실제 지연을 잽니다.

**2. 값 하나가 비었습니다.** 대역폭 칸에 `0xFFFF`가 들어 있습니다. v6.12는 `0`과 `0xFFFF`를 모두 쓸 수 없는 값으로 봅니다.

```text
node 0: 100 ns, 20480 MB/s, distance 576, memory_tier4
node 1: 300 ns, 0 MB/s, distance 576, memory_tier4, no CPU  <- incomplete values, treated as DRAM
demotion: no target
```

지연이 300 ns로 제대로 적혀 있어도, 대역폭이 없으면 커널은 계산하지 않고 DRAM의 값을 씁니다. 경고도 남기지 않습니다. `dmesg`의 `Initiator-Target` 줄에 `0 MB/s`가 보이면 이 경우입니다.

**3. 단위를 틀렸습니다.** HMAT 개정 2의 지연 단위는 피코초(ps)인데 펌웨어가 나노초의 숫자 100과 300을 그대로 적었습니다.

```text
node 0: 1 ns, 20480 MB/s, distance 576, memory_tier4
node 1: 1 ns, 20480 MB/s, distance 576, memory_tier4, no CPU
demotion: no target
```

100 ps와 300 ps가 모두 1 ns로 올림되어 지연의 차이가 사라졌습니다. 이 표본은 대역폭도 두 노드가 같아서 층이 하나가 됐습니다. 노드 1의 대역폭이 처음의 보드처럼 5 GB/s라면 층은 나뉘지만 번호가 54가 아니라 18(576 × 4 ÷ 128)입니다. 층이 나뉘었다고 단위가 맞는 것은 아닙니다. 부팅 로그에 `1 nsec`가 나오면 단위를 의심합니다. 단위는 표의 `Base` 값(ps)과 곱해집니다. 앞의 정상 로그에서는 `Base`가 100000이고 칸의 값이 1과 3이었습니다.

**4. DRAM끼리 다릅니다.** CPU 소켓이 둘이고 느린 메모리가 노드 2인 서버입니다. 소켓 0의 DRAM은 100 ns, 소켓 1은 115 ns로 적혔습니다.

```text
HMAT is not used for tiers: DRAM node 1 differs from the first one by more than 10 %
node 0: 100 ns, 20480 MB/s, distance 576, memory_tier4
node 1: 115 ns, 20480 MB/s, distance 576, memory_tier4
node 2: 300 ns, 5120 MB/s, distance 576, memory_tier4, no CPU
demotion: no target
```

**노드 2의 값은 멀쩡한데 노드 1 때문에 전체가 꺼졌습니다.** 커널은 CPU가 있는 노드의 DRAM이 모두 같은 성능(차이 10% 이내)이라고 가정합니다. 하나라도 벗어나면 [이 계산을 아예 쓰지 않습니다](https://github.com/torvalds/linux/blob/v6.12/mm/memory-tiers.c#L752-L779). 이때는 로그를 남깁니다. `dmesg | grep 'performance of DRAM node'`로 찾습니다. 소켓 1을 100 ns로 고친 `two-sockets`에서는 층이 다시 나뉩니다.

```text
node 0: 100 ns, 20480 MB/s, distance 576, memory_tier4
node 1: 100 ns, 20480 MB/s, distance 576, memory_tier4
node 2: 300 ns, 5120 MB/s, distance 6912, memory_tier54, no CPU
demotion: [0, 1] -> [2]
```

`mt_set_default_dram_perf()`와 `mt_perf_to_adistance()`, 값을 변환하는 `hmat_normalize()`를 v6.12 소스에서 그대로 떼어 PC에서 컴파일해도 여섯 경우의 거리와 층 번호가 모두 같았습니다. 4번은 실제 커널로도 확인했습니다. QEMU 11.2.0의 arm64 게스트(커널 6.12.123)에 같은 값의 표를 넣어 부팅하니, 소켓 1이 115 ns일 때는 `the performance of DRAM node 1 mismatches`가 찍히고 세 노드가 한 층에 들어갔습니다. 100 ns로 고치자 노드 0과 1은 `memory_tier4`, 노드 2는 `memory_tier54`로 갈렸습니다. 1~3번의 표로는 부팅해 보지 않았습니다.

### 내 서버의 표를 읽으려면

ACPI로 부팅한 리눅스라면 표를 복사해 같은 스크립트에 넣습니다. HMAT 파일이 없으면 그것이 답입니다.

```bash
sudo cat /sys/firmware/acpi/tables/SRAT > srat.bin
sudo cat /sys/firmware/acpi/tables/HMAT > hmat.bin
python3 hmattier.py srat.bin hmat.bin
```

스크립트는 부팅할 때의 표만 봅니다. 출력의 번호는 proximity domain이라 커널의 노드 번호와 다를 수 있고, 켜져 있지 않은 노드도 나옵니다. 결과가 sysfs와 다르면 sysfs가 맞습니다.

## CXL 메모리는 길이 하나 더 있습니다

CXL 카드의 메모리는 부팅이 끝난 뒤 드라이버가 붙이기도 합니다. 이런 노드는 펌웨어가 HMAT에 적어 두지 못했을 수 있습니다. v6.12에서는 다음 순서로 정해집니다.

1. CXL 드라이버가 카드가 알려 준 성능으로 [같은 식을 계산합니다](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/region.c#L2421-L2444). 기준이 되는 DRAM의 값은 여전히 HMAT에서 옵니다.
2. 계산할 수 없으면 이 메모리를 등록하는 `kmem` 드라이버가 [DRAM의 다섯 배](https://github.com/torvalds/linux/blob/v6.12/drivers/dax/kmem.c#L19-L24)인 2880을 씁니다. 층 번호는 2880 ÷ 128 = 22입니다.

그래서 `memory_tier22`가 보이면 성능을 읽어서가 아니라 기본값으로 나뉜 것입니다. DRAM과 다른 층이 되므로 내려보낼 곳은 정해집니다. 다만 느린 메모리가 두 종류라면 서로 구별되지 않습니다. 펌웨어가 CXL 메모리를 부팅 때부터 일반 메모리로 넘긴 경우는 이 길이 아니라 앞에서 본 SRAT와 HMAT의 길을 따릅니다. 어느 쪽인지는 [Ch 35](/blog/embedded/bootloader/chapter35-uefi-cxl-init)의 방법으로 구별합니다.

## 이 표들이 정하지 않는 것

**zone은 속도와 관계가 없습니다.** zone은 주소에 따라 메모리를 나눈 것으로, 주소를 32비트까지만 다루는 장치에 줄 메모리를 따로 챙기려고 있습니다. 같은 게스트의 경계는 4 GB였습니다.

| 노드 | 주소 | zone |
|---|---|---|
| 0 | `0x40000000`부터 2 GB | 모두 DMA |
| 1 | `0xc0000000`부터 1 GB | DMA |
| 1 | `0x100000000`부터 1 GB | Normal |

느린 노드 1의 절반이 DMA zone에 있습니다. 페이지가 DMA zone에 있다고 빠르거나 특별한 메모리로 보지 않습니다. 경계는 `dmesg`의 `Zone ranges`에 나옵니다.

**SRAT의 hotplug 표시는 약속일 뿐입니다.** SRAT에는 나중에 메모리를 꽂을 주소 범위도 적을 수 있습니다. 게스트의 SRAT에도 8 GB가 적혀 있었습니다. 그런데 QEMU에서 1 GB DIMM(메모리 모듈)을 꽂고 5초를 기다려도 `free`의 값이 바뀌지 않았습니다. Debian 13의 arm64 커널에 알림을 받을 드라이버가 없기 때문입니다.

```text
# CONFIG_ACPI_HOTPLUG_MEMORY is not set
```

꽂은 메모리가 보이지 않으면 펌웨어보다 먼저 `/boot/config-$(uname -r)`에서 이 줄을 봅니다. 다른 배포판이나 x86 커널은 설정이 다를 수 있습니다.

## 느린 메모리가 DRAM처럼 쓰일 때 보는 순서

위에서부터 보고, 처음으로 "아니요"가 나온 줄에서 멈춥니다.

| 확인 | 명령 | 아니라면 |
|---|---|---|
| 노드가 있고 용량이 0이 아닌가 | `numactl -H` | 노드가 없으면 SRAT. 용량이 0이면 CXL region을 만들었는지([Ch 35](/blog/embedded/bootloader/chapter35-uefi-cxl-init)) |
| 층이 둘 이상인가 | `grep . /sys/devices/virtual/memory_tiering/*/nodelist` | 아래의 HMAT 확인으로 |
| HMAT가 있는가 | `ls /sys/firmware/acpi/tables/HMAT` | 펌웨어에 HMAT를 요청. 거리(SLIT)를 키워도 소용없음 |
| 값이 0이나 1이 아닌가 | `dmesg \| grep Initiator-Target` | 빈칸 또는 단위 오류 |
| DRAM끼리 10% 안에서 같은가 | `dmesg \| grep 'performance of DRAM node'` | 줄이 나오면 다른 것. 펌웨어의 값을 맞춤 |
| DRAM보다 11% 넘게 느린가 | `hmattier.py`의 `distance` | 정상. 나눌 만큼 느리지 않음 |
| demotion을 켰는가 | `cat /sys/kernel/mm/numa/demotion_enabled` | `echo 1`로 켬 |

층이 이미 둘 이상이면 가운데의 HMAT 네 줄은 건너뛰고 마지막 줄을 봅니다.

## 정리

- SRAT는 소속, SLIT는 거리, HMAT는 성능을 적습니다. memory tier는 HMAT의 성능으로 나뉩니다.
- 거리가 40이어도 HMAT가 없으면 두 노드가 같은 층이었습니다. HMAT를 넣자 `memory_tier54`로 갈라졌습니다.
- HMAT가 있어도 값이 비거나 DRAM끼리 10% 넘게 다르면 층이 나뉘지 않습니다. 지연의 단위가 틀리면 대역폭의 차이만 남아, 층이 나뉘지 않거나 엉뚱한 번호가 됩니다. 마지막 경우는 다른 노드의 값이 원인입니다.
- 표는 내려보낼 곳까지만 정합니다. 실제로 옮기는 것은 `demotion_enabled`를 켠 다음입니다.

## 다음 편

[Ch 37: UEFI Secure Boot 인증서 만료](/blog/embedded/bootloader/chapter37-secureboot-cert-rollover)에서는 펌웨어가 넘기는 또 다른 정보인 서명 키를 다룹니다. 키가 만료되기 전에 무엇을 바꿔야 하는지 봅니다.

## 부록: 스크립트와 QEMU 옵션

`mktables.py`는 여섯 경우의 SRAT와 HMAT를 디렉터리마다 만듭니다. `hmattier.py`는 표를 읽기만 하고 시스템을 바꾸지 않습니다.

<details>
<summary>mktables.py와 hmattier.py</summary>

```python title="mktables.py"
#!/usr/bin/env python3
"""Write srat.bin and hmat.bin for six small machines, one directory each."""
import os
import struct

GB = 1 << 30
NONE = 0xFFFF                           # Linux v6.12 treats this entry as no value


def table(sig, rev, body):
    n = 36 + len(body)
    head = struct.pack("<4sIBB6s8sI4sI", sig, n, rev, 0, b"DEMO", b"DEMO", 1, b"DEMO", 1)
    t = bytearray(head + body)
    t[9] = -sum(t) & 0xFF
    return bytes(t)


def srat(cpus, nodes):
    b = struct.pack("<IQ", 1, 0)
    for uid, node in enumerate(cpus):   # GICC affinity: CPU -> node
        b += struct.pack("<BBIIII", 3, 18, node, uid, 1, 0)
    for node in range(nodes):           # memory affinity: 2 GB per node
        b += struct.pack("<BBIHQQIIQ", 1, 40, node, 0, GB + node * 2 * GB, 2 * GB, 0, 1, 0)
    return table(b"SRAT", 3, b)


def matrix(kind, base, rows):           # one row per node with CPUs
    ni, nt = len(rows), len(rows[0])
    b = b"".join(struct.pack("<I", i) for i in list(range(ni)) + list(range(nt)))
    b += b"".join(struct.pack("<H", v) for row in rows for v in row)
    return struct.pack("<HHIBBBBIIIQ", 1, 0, 32 + len(b), 0, kind, 0, 0, ni, nt, 0, base) + b


def hmat(latency, bandwidth, lat_base):
    b = struct.pack("<I", 0)
    for node in range(len(latency[0])):
        near = min(range(len(latency)), key=lambda i: latency[i][node])
        b += struct.pack("<HHIHHIIIQQ", 0, 0, 40, 1, 0, near, node, 0, 0, 0)
    return table(b"HMAT", 2, b + matrix(0, lat_base, latency) + matrix(3, 1024, bandwidth))


# name: cpus, latency rows, bandwidth rows (GB/s), latency base in picoseconds
CASES = {
    "guest": ([0] * 4, [[1, 3]], [[20, 5]], 100000),
    "nearly-same": ([0] * 4, [[100, 110]], [[20, 20]], 1000),
    "no-bandwidth": ([0] * 4, [[100, 300]], [[20, NONE]], 1000),
    "ns-as-ps": ([0] * 4, [[100, 300]], [[20, 20]], 1),
    "two-sockets": ([0, 0, 1, 1], [[100, 180, 300], [180, 100, 380]],
                    [[20, 10, 5], [10, 20, 5]], 1000),
    "uneven-sockets": ([0, 0, 1, 1], [[100, 180, 300], [180, 115, 380]],
                       [[20, 10, 5], [10, 20, 5]], 1000),
}
for name, (cpus, lat, bw, base) in CASES.items():
    os.makedirs(name, exist_ok=True)
    with open(f"{name}/srat.bin", "wb") as f:
        f.write(srat(cpus, len(lat[0])))
    with open(f"{name}/hmat.bin", "wb") as f:
        f.write(hmat(lat, bw, base))
```

```python title="hmattier.py"
#!/usr/bin/env python3
"""Read SRAT and HMAT and say which memory tier Linux v6.12 gives each node.
usage: python3 hmattier.py SRAT HMAT"""
import struct
import sys

DRAM = 576                               # MEMTIER_ADISTANCE_DRAM
LAT, BW = ("rl", "wl"), ("rb", "wb")
KINDS = {0: LAT, 1: LAT[:1], 2: LAT[1:], 3: BW, 4: BW[:1], 5: BW[1:]}

srat, hmat = (open(p, "rb").read() for p in sys.argv[1:3])
if srat[:4] != b"SRAT" or hmat[:4] != b"HMAT" or hmat[8] not in (1, 2):
    sys.exit("need a SRAT file and an HMAT file (revision 1 or 2)")


def entries(t, start, head):
    while start < len(t):
        kind, size = head(t, start)
        yield kind, t[start:start + size]
        start += size


cpu, mem = set(), set()
for kind, e in entries(srat, 48, lambda t, o: (t[o], t[o + 1])):
    if kind == 0 and e[4] & 1:           # x86 local APIC
        cpu.add(e[2] | e[9] << 8 | e[10] << 16 | e[11] << 24)
    elif kind in (2, 7) and e[12] & 1:   # x86 x2APIC, RISC-V RINTC
        cpu.add(struct.unpack_from("<I", e, 4)[0])
    elif kind == 3 and e[10] & 1:        # Arm GICC
        cpu.add(struct.unpack_from("<I", e, 2)[0])
    elif kind == 1 and e[28] & 1:        # memory range
        mem.add(struct.unpack_from("<I", e, 2)[0])


def scale(entry, base, latency):         # hmat_normalize()
    value = entry * base
    if entry in (0, 0xFFFF) or value > 0xFFFFFFFF:
        return 0
    if hmat[8] == 1:
        return 0 if value < 10 else -(-value // 10)
    return -(-value // 1000) if latency else value


near, perf = {}, {}                      # perf[(cpu node, memory node)]
for kind, e in entries(hmat, 40, lambda t, o: (struct.unpack_from("<H", t, o)[0],
                                               struct.unpack_from("<I", t, o + 4)[0])):
    if kind == 0 and e[8] & 1:
        cpu_node, mem_node = struct.unpack_from("<II", e, 12)
        near[mem_node] = cpu_node
    elif kind == 1 and e[8] & 15 == 0:
        ni, nt, _, base = struct.unpack_from("<IIIQ", e, 12)
        ids = struct.unpack_from(f"<{ni + nt}I", e, 32)
        cells = struct.unpack_from(f"<{ni * nt}H", e, 32 + 4 * (ni + nt))
        for n, cell in enumerate(cells):
            where = perf.setdefault((ids[n // nt], ids[ni + n % nt]), {})
            for key in KINDS[e[9]]:
                where[key] = scale(cell, base, e[9] < 3)


def seen_from_cpu(node):
    start = near.get(node)
    if start not in cpu:                 # no usable hint: take the fastest CPU node
        def rank(c):
            v = perf.get((c, node), {})
            return v.get("rl") or 1 << 32, -v.get("rb", 0)
        start = min(sorted(cpu), key=rank)
    v = perf.get((start, node), {})
    return [v.get(k, 0) for k in LAT + BW]


ok = lambda v: v[0] + v[1] > 0 and v[2] + v[3] > 0
ref, why = None, ""
for node in sorted(cpu & mem):           # every DRAM node must agree within 10 %
    v = seen_from_cpu(node)
    if not ok(v):
        why = f"node {node} has CPUs but no usable latency or bandwidth"
    elif ref is None:
        ref = v
    elif any(abs(a - b) * 10 > b for a, b in zip(v, ref)):
        why = f"DRAM node {node} differs from the first one by more than 10 %"
    if why:
        break
if why:
    print("HMAT is not used for tiers:", why)

tiers = {}
for node in sorted(mem):
    v, dist, note = seen_from_cpu(node), DRAM, ""
    if ref and not why:
        if ok(v):
            dist = DRAM * (v[0] + v[1]) // (ref[0] + ref[1])
            dist = (dist * (ref[2] + ref[3]) & 0xFFFFFFFF) // (v[2] + v[3])   # u32 in the kernel
        else:
            note = "  <- incomplete values, treated as DRAM"
    tiers.setdefault(dist >> 7, []).append(node)
    print(f"node {node}: {v[0]} ns, {v[2]} MB/s, distance {dist}, "
          f"memory_tier{dist >> 7}{'' if node in cpu else ', no CPU'}{note}")
order = sorted(tiers)
print("demotion:", " -> ".join(str(tiers[t]) for t in order) if order[1:] else "no target")
```

</details>

게스트를 직접 부팅한다면 arm64 게스트를 띄우는 `qemu-system-aarch64` 명령에 다음 옵션을 더합니다. 디스크와 UEFI 펌웨어 옵션은 쓰던 것을 그대로 둡니다. HMAT 없이 비교할 때는 `hmat=on`과 `initiator=0`, `hmat-lb` 줄을 뺍니다.

```bash
-machine virt,gic-version=3,hmat=on -smp 4 -m 4g,maxmem=8g,slots=4 \
-object memory-backend-ram,id=mem0,size=2G \
-object memory-backend-ram,id=mem1,size=2G \
-numa node,nodeid=0,cpus=0-3,memdev=mem0 \
-numa node,nodeid=1,memdev=mem1,initiator=0 \
-numa dist,src=0,dst=1,val=40 \
-numa hmat-lb,initiator=0,target=0,hierarchy=memory,data-type=access-latency,latency=100 \
-numa hmat-lb,initiator=0,target=0,hierarchy=memory,data-type=access-bandwidth,bandwidth=20G \
-numa hmat-lb,initiator=0,target=1,hierarchy=memory,data-type=access-latency,latency=300 \
-numa hmat-lb,initiator=0,target=1,hierarchy=memory,data-type=access-bandwidth,bandwidth=5G
```

## 근거 자료

- Linux v6.12 [`mm/memory-tiers.c`](https://github.com/torvalds/linux/blob/v6.12/mm/memory-tiers.c), [`drivers/acpi/numa/hmat.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/acpi/numa/hmat.c): 층의 계산과 HMAT 값의 변환
- Linux v6.12 [`include/acpi/actbl1.h`](https://github.com/torvalds/linux/blob/v6.12/include/acpi/actbl1.h), [`actbl3.h`](https://github.com/torvalds/linux/blob/v6.12/include/acpi/actbl3.h): 스크립트가 읽는 표의 구조
- [ACPI 6.5 5장](https://uefi.org/specs/ACPI/6.5/05_ACPI_Software_Programming_Model.html): SRAT, SLIT, HMAT의 정의
- Linux v6.12 [`drivers/acpi/Kconfig`](https://github.com/torvalds/linux/blob/v6.12/drivers/acpi/Kconfig): `ACPI_HOTPLUG_MEMORY`

## 관련 항목

- [Ch 35: UEFI와 CXL 초기화](/blog/embedded/bootloader/chapter35-uefi-cxl-init) — 노드는 있는데 메모리가 0일 때
- [Tiered Memory 진단](/blog/tools/debugging/memory/chapter07-tiered-memory-diagnostics) — demotion을 켠 뒤 페이지가 실제로 옮겨졌는지 세는 방법
- [Performance Engineering 3-12: CXL.mem 지연·대역폭](/blog/embedded/performance-engineering/part3-12-cxl-mem-latency) — HMAT의 정격값과 비교할 지연을 재는 방법
