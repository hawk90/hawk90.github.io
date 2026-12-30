---
title: "EFI·UEFI에서 CXL 초기화 — CEDT 인계와 HDM Decoder 설정의 경계"
slug: "embedded/bootloader/chapter35-uefi-cxl-init"
date: 2026-06-19T09:02:00
description: "Linux에 CXL 카드는 보이는데 메모리가 늘지 않습니다. 펌웨어가 넘길 CEDT 표와 OS가 켤 수도 있는 decoder를 나누고, 표의 실수를 부팅 전에 찾는 스크립트로 어디까지가 펌웨어의 책임인지 가립니다."
series: "Bootloader Internals"
seriesOrder: 35
tags: [embedded, bootloader, uefi, edk2, cxl, cedt, acpi, hdm-decoder]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **CXL 메모리에서 펌웨어가 꼭 해야 하는 일은 주소 구간을 CEDT라는 표에 적어 넘기는 것입니다.** 그 주소를 카드까지 잇는 decoder는 OS가 켤 수도 있고 펌웨어가 미리 켤 수도 있습니다. 누가 켤지는 커널이 도는 CPU와 메모리를 쓰려는 때로 정합니다.

## 어떤 문제를 푸는가

CXL(Compute Express Link) 메모리 카드를 꽂은 보드의 UEFI 펌웨어를 맡았습니다. Linux로 부팅하니 `lspci`에 카드가 나오고 `/sys/bus/cxl/devices/`에 `mem0`도 있습니다. 그런데 `free`의 메모리는 1바이트도 늘지 않았습니다. 드라이버 담당자는 "펌웨어가 초기화를 안 했다"고 합니다.

**이것은 펌웨어의 버그일까요? 펌웨어는 어디까지 해 두어야 할까요?**

이 글은 QEMU의 가상 보드에서 이 상황을 그대로 만들어 답합니다. 펌웨어가 넘긴 표를 바이트 단위로 읽고, 표가 틀리면 커널이 어떻게 반응하는지 보고, 마지막에 decoder를 누가 켤지 정합니다. [Ch 34](/blog/embedded/bootloader/chapter34-pcie-enumeration)에서는 U-Boot가 같은 카드를 찾지 못해 레지스터를 손으로 읽었습니다. 이번에는 같은 구성을 EDK2(UEFI의 공개 구현)로 부팅합니다.

## 주소 하나가 카드에 닿기까지

CPU가 내보내는 물리 주소를 HPA(Host Physical Address), 카드 안의 주소를 DPA(Device Physical Address)라고 합니다. **decoder**는 "이 주소 범위가 오면 저쪽으로 보낸다"는 규칙 한 칸을 담은 레지스터입니다. 길의 모든 칸이 이어져야 CPU의 읽기가 카드의 DRAM에 닿습니다.

![CPU 주소가 카드에 닿는 네 칸. 맨 위 주소 구간은 펌웨어가 CEDT에 적고, 그 아래 host bridge와 카드의 decoder 두 단은 OS나 펌웨어 가운데 한쪽이 켠다. 카드의 decoder가 HPA를 DPA로 바꾼다](/images/blog/bootloader/diagrams/chapter35-who-fills.svg)

그림의 주황색 칸만 펌웨어의 고정된 몫입니다. 시스템의 어느 주소를 CXL에 내줄지는 OS가 알아낼 수 없기 때문입니다. 파란 칸 둘은 맡는 쪽이 정해져 있지 않습니다. [Linux의 문서](https://docs.kernel.org/driver-api/cxl/platform/bios-and-efi.html)는 decoder를 켜는 일이 펌웨어에 꼭 필요하지는 않다("Programming of HDM decoders and switch ports is not required")고 적습니다. HDM(Host-managed Device Memory)은 CPU가 자기 메모리처럼 쓰는 장치 메모리를 말합니다.

그러니 처음의 증상만으로는 펌웨어의 버그라고 할 수 없습니다. 카드는 보이고 메모리는 0인 것이 **아직 아무도 파란 칸을 켜지 않은 정상 상태**일 수 있습니다. 주황색 칸이 맞는지부터 확인합니다.

## 펌웨어가 넘긴 것을 봅니다

QEMU 11.1.3의 `virt` 보드에 CXL 카드 한 장(휘발성 256 MB)을 꽂고, QEMU에 들어 있는 `edk2-aarch64-code.fd`로 Debian 13 arm64(커널 6.12.116)를 부팅했습니다. 용량은 모두 1024 기준입니다.

```text
[    0.491581] acpi ACPI0016:00: ECAM at [mem 0x4010c00000-0x4010dfffff] for [bus 0c-0d]
[    0.505817] pci 0000:0d:00.0: [8086:0d93] type 00 class 0x050210 PCIe Endpoint
...
[   13.926929]  pci0000:0c: host supports CXL
[   14.022995] cxl_pci 0000:0d:00.0: enabling device (0000 -> 0002)
```

첫 줄의 `ACPI0016`은 ACPI가 정한 CXL host bridge의 이름입니다. U-Boot는 이 다리 아래를 훑지 않았지만, 여기서는 ACPI가 버스 번호와 주소를 알려 주어 커널이 카드를 찾았습니다. `host supports CXL`까지 나왔으면 커널이 CEDT를 읽어 host bridge를 등록한 것입니다.

```text
# ls /sys/firmware/acpi/tables/
APIC  CEDT  DBG2  DSDT	FACP  GTDT  IORT  MCFG	PPTT  SPCR  SRAT  data	dynamic
```

CEDT(CXL Early Discovery Table)가 있습니다. 가상 보드에서는 이 표를 [QEMU가 만들고](https://github.com/qemu/qemu/blob/v11.1.3/hw/acpi/cxl.c) EDK2는 받아서 설치만 합니다. **실제 보드에서는 표를 만드는 일이 펌웨어의 몫입니다.** 그래서 내용을 읽을 줄 알아야 합니다. 나머지 표 가운데 메모리의 위치와 속도를 알리는 SRAT와 HMAT(이 게스트에는 없음)는 [Ch 36](/blog/embedded/bootloader/chapter36-boot-memory-topology)에서 다룹니다.

## CEDT 108바이트 읽기

표를 그대로 떠서 `cedt.hex`로 저장했습니다. 숫자는 모두 낮은 바이트가 앞에 옵니다(little-endian).

```text title="cedt.hex"
000000 43 45 44 54 6c 00 00 00 01 30 42 4f 43 48 53 20
000010 42 58 50 43 20 20 20 20 01 00 00 00 42 58 50 43
000020 01 00 00 00 00 00 20 00 0c 00 00 00 01 00 00 00
000030 00 00 00 00 00 00 00 04 40 00 00 00 00 00 01 00
000040 00 00 00 00 01 00 28 00 00 00 00 00 00 00 00 00
000050 00 01 00 00 00 00 00 00 01 00 00 00 00 00 00 00
000060 00 00 00 00 2f 00 00 00 0c 00 00 00
00006c
```

자기 보드에서는 `od -A x -t x1 -v /sys/firmware/acpi/tables/CEDT > cedt.hex`로 같은 모양을 얻습니다. 읽으려면 root 권한이 필요합니다.

처음 36바이트는 모든 ACPI 표에 있는 머리말입니다. 이름 `CEDT`, 길이 `0x6c`(108), 버전 1이 보입니다. 그 뒤에 구조가 두 개 이어집니다. 필드의 위치는 Linux의 [`actbl1.h`](https://github.com/torvalds/linux/blob/v6.12/include/acpi/actbl1.h#L518-L541)를 따랐습니다.

**CHBS**(CXL Host Bridge Structure)는 "이 host bridge의 CXL 레지스터는 여기 있다"를 알립니다.

| 위치 | 필드 | 값 | 뜻 |
|---|---|---|---|
| 0x28 | UID | 12 | host bridge의 번호. ACPI의 `_UID`와 같아야 함 |
| 0x2c | Version | 1 | CXL 2.0 이후 방식 |
| 0x34 | Base | 0x4004000000 | 레지스터의 시작 주소 |
| 0x3c | Length | 0x10000 | 64 KB |

**CFMWS**(CXL Fixed Memory Window Structure)가 그림의 주황색 칸입니다. "이 주소 구간은 저 host bridge로 간다"를 알립니다.

| 위치 | 필드 | 값 | 뜻 |
|---|---|---|---|
| 0x4c | Base HPA | 0x10000000000 | 1 TB 지점 |
| 0x54 | Window Size | 0x100000000 | 4 GB |
| 0x5c | Interleave Ways | 코드 0 | 1-way. interleave(주소를 잘게 잘라 여러 host bridge에 번갈아 보내는 것)를 하지 않고 하나로만 보냄. way는 나누는 갈래의 수 |
| 0x60 | Granularity | 코드 0 | 256바이트. 1-way에서는 쓰이지 않음 |
| 0x64 | Restrictions | 0x2f | 이 구간의 용도. 아래에서 설명 |
| 0x66 | QTG ID | 0 | 대역폭을 나눠 관리할 묶음의 번호 |
| 0x68 | Target | 12 | 위 CHBS의 UID |

Restrictions는 비트마다 용도 하나를 허락합니다. bit 0은 Type 2 장치, bit 1은 Type 3(메모리 카드), bit 2는 휘발성, bit 3은 비휘발성입니다. bit 4가 켜지면 구간의 설정이 고정돼 있어 주소를 다른 용도로 돌려 쓸 수 없습니다. `0x2f`는 0, 1, 2, 3과 5가 켜진 값입니다. bit 5는 v6.12에 정의가 없고, [v6.19의 헤더](https://github.com/torvalds/linux/blob/v6.19/include/acpi/actbl1.h#L563-L568)에 `RESTRICT_BI`로 들어왔습니다. QEMU는 이 값을 상수로 적어 둡니다.

주목할 것은 표에 **없는** 정보입니다. 4 GB는 내줄 수 있는 주소의 크기이지 메모리의 크기가 아닙니다. 카드가 몇 장이고 용량이 얼마인지는 CEDT에 자리가 없습니다. 커널은 용량을 [카드에 직접 물어](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/mbox.c#L1109-L1158) `/sys/bus/cxl/devices/mem0/ram/size`에 `0x10000000`(256 MB)으로 보여 줍니다.

커널이 표를 제대로 받았는지는 root decoder에서 확인합니다. CFMWS 하나가 `decoder0.0` 하나가 됩니다.

```text
== /sys/bus/cxl/devices/decoder0.0
start=0x10000000000
size=0x100000000
target_list=12
locked=0
cap_type3=1
cap_ram=1
```

`cap_type2`와 `cap_pmem`도 1이지만 줄였습니다. 표의 값과 모두 맞으니 이 펌웨어는 주황색 칸을 제대로 채운 것입니다.

## 틀린 표를 부팅 전에 찾기

실제 펌웨어를 만들 때는 이 표를 직접 채웁니다. 틀리면 커널의 반응이 세 가지로 갈립니다. 이유를 알리는 것, 엉뚱하게 들리는 말로 알리는 것, 아무 말도 하지 않는 것입니다. 마지막 경우는 로그를 기다려도 소용이 없습니다. `cedtcheck.py`는 v6.12의 [`cxl/acpi.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/acpi.c#L143-L190)가 보는 것과 보지 않는 것을 PC에서 미리 검사합니다. 코드는 [글 끝](#스크립트)에 있습니다. DRAM의 범위를 뒤에 붙여 실행합니다. 이 가상 보드의 DRAM은 `0x40000000`부터 4 GB입니다.

```bash
python3 cedtcheck.py cedt.hex 40000000-13fffffff
```

```text
CHBS  uid 12  version 1  registers 0x4004000000 +0x10000
CFMWS 0  0x10000000000-0x100ffffffff  1-way  use 0x2f  to [12]
  ok
```

검사기가 정말 틀린 것을 잡는지도 봐야 합니다. `breakcedt.py`로 좋은 표에서 한 군데씩 바꾼 파일 여섯 개를 만들어 넣습니다.

```bash
python3 breakcedt.py cedt.hex
for t in target nochbs align ways pmem ram; do
  echo "== $t"
  python3 cedtcheck.py $t.cedt 40000000-13fffffff | grep '!!'
done
```

```text
== target
  !! window 0: no usable CHBS for target [13]: Failed to add decode range (-6 or -22)
== nochbs
  !! CHBS 12 is skipped: No CHBS found for Host Bridge
  !! window 0: no usable CHBS for target [12]: Failed to add decode range (-6 or -22)
== align
  !! window 0: CFMWS Base HPA not 256MB aligned
== ways
  !! window 0: CFMWS length 40 less than expected 44
== pmem
  !! window 0: no ram region possible: needs Type 3 (bit 1) and volatile (bit 2)
== ram
  !! window 0: overlaps RAM 0x40000000-0x13fffffff: fine only if that RAM is CXL memory
```

| 실수 | 커널 로그(v6.12) | 부팅한 뒤의 모습 |
|---|---|---|
| `target` | `Failed to populate active decoder targets`, `Failed to add decode range` | `decoder0.0`이 없음 |
| `nochbs` | `No CHBS found for Host Bridge (UID 12)`와 위의 두 줄 | `port1`도 없음 |
| `align` | `CFMWS Base HPA not 256MB aligned` | `decoder0.0`이 없음 |
| `ways` | `CFMWS length 40 less than expected 44` | `decoder0.0`이 없음 |
| `pmem` | 없음 | `decoder0.0`은 있으나 `create_ram_region` 파일이 없음 |
| `ram` | `Expanded resource CXL Window 0 due to conflict with System RAM`. 오류는 아님 | `decoder0.0`도 `create_ram_region`도 있음. 아래에서 설명 |

여섯 표를 하나씩 넣어 실제로 부팅한 결과입니다. QEMU 11.2.0의 같은 구성에서 커널 6.12.123의 initrd 앞에 바꾼 CEDT를 붙여, 펌웨어의 표 대신 읽게 했습니다([ACPI 표 바꾸기](https://github.com/torvalds/linux/blob/v6.12/Documentation/admin-guide/acpi/initrd_table_override.rst)). 창 두 개가 일부만 겹치는 표도 넣어 보았는데, 둘째 창이 `Failed to add decode range`(-16)로 버려졌습니다. 눈여겨볼 줄이 셋입니다.

- **`nochbs`는 CHBS가 있는데 없다고 합니다.** 레지스터 주소가 0인 CHBS를 [조용히 건너뛰기](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/acpi.c#L484-L485) 때문입니다. 표를 만드는 코드가 빠졌다고 생각해 헤매기 쉽습니다. UID가 `_UID`와 다를 때도 같은 말이 나옵니다. 이 스크립트는 DSDT의 `_UID`까지 읽지 못하므로 그것은 따로 견줍니다.
- **`pmem`은 아무 말이 없습니다.** 표는 올바르고, 다만 휘발성 메모리에 내준 구간이 아닐 뿐입니다. 나중에 이 구간을 카드에 잇는 명령인 `cxl create-region -t ram`에서야 막힙니다.
- **`ram`은 틀린 것일 수도, 맞는 것일 수도 있습니다.** 펌웨어가 켜 둔 CXL 메모리를 DRAM처럼 넘겼다면 겹치는 것이 정상입니다. 보통의 DRAM과 겹쳤다면 잘못입니다. 이때 커널은 겹친 구간을 [DRAM의 NUMA(Non-Uniform Memory Access) 노드에 합치므로](https://github.com/torvalds/linux/blob/v6.12/drivers/acpi/numa/srat.c#L350-L358), 느린 CXL 메모리가 DRAM과 같은 노드로 들어갑니다. 펌웨어가 그 메모리를 CXL로 켜 두지 않았는데 겹친다고 나오면 표를 고칩니다. 커널의 로그는 정보 한 줄뿐입니다. 커널은 창을 DRAM까지 넓혀 등록했고, `/proc/iomem`의 `CXL Window 0`이 표에 적은 `100000000`이 아니라 `47ff0000`부터 시작했습니다. 창이 DRAM을 통째로 품으면 이 줄도 없습니다.

`ok`는 표의 형식과 연결이 맞는다는 뜻입니다. 그 주소가 실제로 비어 있는지, SoC가 그 구간을 CXL로 보내는지는 하드웨어 문서로 확인합니다.

### EDK2로 만들 때

표를 손으로 쓰지 않아도 됩니다. EDK2에는 DynamicTablesPkg의 [CEDT generator](https://github.com/tianocore/edk2/blob/edk2-stable202611/DynamicTablesPkg/Library/Acpi/Common/AcpiCedtLib/CedtGenerator.c)가 있습니다. 플랫폼 코드는 host bridge와 주소 구간을 구조체로 주고, 구간의 target은 번호 대신 host bridge의 토큰으로 가리킵니다. 그래서 `target` 같은 실수가 나기 어렵습니다. `edk2-stable202611`에서 generator와 커널은 검사하는 것이 조금 다릅니다.

| 항목 | EDK2 generator | Linux v6.12 |
|---|---|---|
| 구간의 시작 | 256 MB의 배수 | 같음 |
| 구간의 크기 | 256 MB × way 수의 배수 | 256 MB의 배수 |
| Restrictions | bit 4까지만 받음 | 모르는 비트는 무시 |
| CHBS의 주소가 0 | 검사하지 않음 | 그 CHBS를 건너뜀 |
| XOR interleave | 받지만 CXIMS는 만들지 않음 | 2-way 이상이면 CXIMS가 없을 때 거절. 3-way는 예외 |
| DRAM과 겹침 | 검사하지 않음 | 검사하지 않음 |

CXIMS(CXL XOR Interleave Math Structure)는 XOR 방식에서 주소를 섞는 규칙을 담는 구조입니다. QEMU를 흉내 내어 Restrictions에 `0x2f`를 주면 이 generator는 표를 만들지 않습니다. 256 MB는 받아 주는 최소 단위이고, Linux 문서는 시작 주소와 크기를 **2 GB의 배수**로 두라고 권합니다. Linux가 메모리를 붙이는 단위가 기계에 따라 2 GB까지 커지고, 맞지 않는 조각은 쓰지 못하기 때문입니다.

## 표는 맞는데 메모리가 0입니다

우리 보드로 돌아옵니다. 표가 맞으니 파란 칸을 봅니다.

```text
# ls /sys/bus/cxl/devices/
decoder0.0  decoder1.0	decoder2.0  decoder2.1	decoder2.2  decoder2.3	endpoint2  mem0  nvdimm-bridge0  port1	root0
```

| 이름 | 그림의 칸 | 부팅 직후 |
|---|---|---|
| `decoder0.0` | 주소 구간 | 1 TB부터 4 GB |
| `decoder1.0` | host bridge(`port1`) | size 0 |
| `decoder2.0`~`2.3` | 카드(`endpoint2`) | size 0, `mode=none` |

`endpoint2/decoders_committed`는 0입니다. commit은 decoder에 적은 값을 하드웨어가 쓰기 시작하게 하는 일이고, 켜진 카드의 decoder가 하나도 없다는 뜻입니다. **이 펌웨어는 OS가 켤 몫으로 남겨 두었습니다.** `decoder1.0`은 조금 특별합니다. 이 host bridge는 root port가 하나뿐이라 고를 것이 없고 decoder 레지스터도 없습니다. 커널이 [통과용 decoder를 소프트웨어로 만들어](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/port.c#L83-L86) 자리를 채운 것입니다.

EDK2의 공개 소스가 하는 일도 여기까지입니다. `edk2-stable202608`에 들어온 [`CxlDxe`](https://github.com/tianocore/edk2/blob/edk2-stable202611/MdeModulePkg/Bus/Pci/CxlDxe/CxlDxe.c)는 CXL 카드의 레지스터를 읽고 쓰는 통로와 카드의 성능 정보(CDAT)를 읽는 기능을 주지만, decoder의 값을 계산해 켜지는 않습니다. 부팅 때 켜려면 플랫폼 코드를 따로 써야 합니다.

### OS가 켜면

이 게스트에서 커널에 region을 만들게 했습니다. region은 주소 구간의 한 조각을 카드에 이은 것입니다. 크기와 카드를 정하는 데까지는 됐고, 마지막 commit에서 거절당했습니다.

```text
[   28.765188] cxl region0: Failed to synchronize CPU cache state
...
-bash: echo: write error: No such device or address
```

같은 주소의 옛 내용이 CPU 캐시에 남아 있으면 틀린 값을 읽으므로, 커널은 캐시를 비울 방법이 없으면 켜지 않습니다. v6.12에서 그 방법은 x86에만 있습니다. **표를 아무리 고쳐도 이 오류는 사라지지 않습니다.** 원인과 x86 가상 머신에서 같은 오류가 나는 이유는 [CXL Ch 11](/blog/embedded/hardware/cxl/chapter11-linux-driver#실제로-막힌-지점--cache-무효화)에, region을 만드는 명령은 [CXL Ch 8](/blog/embedded/hardware/cxl/chapter08-cxl-mem#linux에서-decoder가-채워지는-순서)에 있습니다. x86 게스트에서 같은 절차로 256 MB를 얻은 과정은 [Modern Embedded Recipes 11-16](/blog/embedded/modern-recipes/part11-16-qemu-cxl-emulation)에 있습니다.

### 펌웨어가 켜면

펌웨어가 부팅 때 두 단을 모두 commit해 두면 커널은 새로 켜지 않고 [켜진 값을 읽어 region을 조립](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/region.c#L3303-L3368)합니다. 캐시를 비우는 단계도 거치지 않습니다. 그래서 arm64의 v6.12에서도 메모리가 됩니다. 이 게스트와 비슷한 구성에서 부트로더 대신 스크립트로 decoder를 켜 두고 노드 1에 256 MB가 생긴 기록이 [Kernel Debugging Ch 9](/blog/tools/debugging/kernel/chapter09-drivers-cxl-walkthrough#region이-생기는-두-번째-길--펌웨어가-채운-decoder)에 있습니다. 주의할 것은 host bridge입니다. 카드의 decoder만 켜고 host bridge 쪽이 비어 있으면 v6.12는 region을 만들다 말고 멈춥니다. 우리 구성처럼 root port가 하나뿐이고 decoder 레지스터가 없는 host bridge가 여기에 걸립니다. 그 기록에서도 QEMU의 `hdm_for_passthrough=true`로 host bridge에 decoder를 둔 뒤에야 성공했습니다.

펌웨어가 켠다면 정할 것이 하나 더 있습니다. UEFI의 메모리 지도에 이 구간을 어떻게 적는가입니다. OS가 보통 메모리로 바로 쓰게 할 수도 있고, `EFI_MEMORY_SP`(Specific Purpose) 속성을 붙여 드라이버가 맡을 때까지 비워 두게 할 수도 있습니다. 속성이 있으면 커널은 이 구간을 할당에 쓰지 않고 `/proc/iomem`에 [`Soft Reserved`로](https://github.com/torvalds/linux/blob/v6.12/drivers/firmware/efi/arm-runtime.c#L106-L128) 남깁니다. `CONFIG_EFI_SOFT_RESERVE`가 꺼진 커널에서는 속성이 있어도 보통 메모리가 됩니다.

## 누가 켤지 정합니다

지금까지 본 두 길과, 메모리 지도에 적는 방법까지 합치면 선택지는 셋입니다.

| 방식 | 펌웨어가 할 일 | 메모리를 쓰는 때 | 잃는 것 |
|---|---|---|---|
| **OS가 켬** | CEDT만. decoder는 비움 | 관리자나 udev가 region을 만든 뒤 | 부팅 초기에는 못 씀 |
| **펌웨어가 켜고 `EFI_MEMORY_SP`** | CEDT, 두 단의 commit, 메모리 지도에 속성 | CXL 드라이버가 region을 조립한 뒤 | 장치 교체 같은 기능에 제약 |
| **펌웨어가 켜고 보통 메모리** | CEDT, 두 단의 commit, 메모리 지도에 보통 메모리 | 부팅하자마자. 드라이버도 필요 없음 | 커널이 자기 자료를 여기에 둘 수 있어 떼어 내기 어려움 |

고르는 순서는 이렇습니다.

1. **x86 서버에 v6.12 이후의 Linux를 바로 설치한다면 OS에 맡깁니다.** Linux 문서가 기본으로 보는 길이고, 펌웨어 코드도 가장 적습니다.
2. **arm64에서 v6.12를 쓴다면 펌웨어가 켜야 합니다.** OS가 새로 켜는 길이 막혀 있습니다. 더 새로운 커널이라면 그 버전과 SoC가 캐시 비우기를 지원하는지 확인하고 1번으로 돌아갑니다.
3. **CXL을 모르는 OS도 부팅해야 하거나 커널이 뜨는 순간부터 용량이 필요하다면** 보통 메모리로 넘깁니다. 그 밖에는 `EFI_MEMORY_SP`를 붙입니다. 다만 host bridge에 decoder 레지스터가 없는 구성에서는 v6.12의 드라이버가 region을 조립하지 못하므로, 이때도 보통 메모리로 넘깁니다.

SRAT에도 같은 구간을 적습니다. v6.12는 SRAT에 없는 주소 구간마다 [NUMA 노드를 하나 만들어 주지만](https://github.com/torvalds/linux/blob/v6.12/drivers/acpi/numa/srat.c#L358-L359), Linux 문서는 이 동작을 보장하지 않으니 기대지 말라고 합니다. QEMU의 표가 바로 이 경우입니다. arm64 게스트의 노드 1은 SRAT에 없는 1 TB 구간 때문에 생겼고, 용량은 0이었습니다. **노드가 있다는 것은 표가 읽혔다는 뜻이지 메모리가 있다는 뜻이 아닙니다.** x86 게스트에서는 region을 만들고 1초쯤 뒤에야 노드가 보였습니다.

## 어디서 멈췄는지 찾기

위에서부터 확인하고, 처음 걸리는 줄에서 멈춥니다.

| 보이는 것 | 맡은 쪽 | 할 일 |
|---|---|---|
| `/sys/firmware/acpi/tables/CEDT`가 없음 | 펌웨어 | 표를 만들고 설치했는지, 펌웨어 설정에서 CXL이 켜졌는지 확인 |
| CEDT는 있는데 `root0`이 없음 | OS 또는 펌웨어 | `modprobe cxl_acpi`. 그래도 없으면 DSDT에 `ACPI0017` 장치가 있는지 확인 |
| `root0`은 있는데 `decoder0.0`이 없음 | 펌웨어 | `dmesg \| grep -E 'CFMWS\|CHBS\|decode range'`, `cedtcheck.py` |
| `decoder0.0`은 있는데 `create_ram_region`이 없음 | 펌웨어 | Restrictions의 bit 1과 2. 커널의 `CONFIG_CXL_REGION`도 확인 |
| `decoders_committed`가 0이고 region이 없음 | 정한 방식에 따름 | OS가 켤 차례라면 정상. 펌웨어가 켜기로 했다면 버그 |
| `no CXL window for range` | 펌웨어 | 펌웨어가 켠 decoder의 범위가 CFMWS 밖에 있음. 두 값을 맞춤 |
| commit에서 `Failed to synchronize CPU cache state` | OS | 표의 문제가 아님. 위의 2번 |

처음의 보드는 다섯째 줄입니다. 표는 맞고 decoder는 아무도 켜지 않았습니다. x86이었다면 "region을 만드세요"가 답이고, 이 arm64 보드에서는 펌웨어가 켜야 합니다. 다만 host bridge에 decoder 레지스터가 없어, 카드의 decoder만 켜서는 v6.12의 드라이버가 region을 조립하지 못합니다. host bridge에 decoder가 있는 구성으로 바꾸거나, 카드의 decoder를 켠 뒤 이 구간을 보통 메모리로 넘깁니다. 버그 하나를 찾는 일이 아니라 맡을 쪽을 정하는 일이었던 셈입니다.

## 정리

- 펌웨어가 반드시 넘길 것은 CEDT입니다. CHBS는 host bridge 레지스터의 위치를, CFMWS는 CXL에 내줄 주소 구간을 적습니다.
- 표의 실수 가운데 일부는 커널이 오류로 알리지 않습니다. 용도 비트와 DRAM과의 겹침은 부팅 전에 직접 검사합니다.
- 카드는 보이고 메모리가 0이면 `decoder0.0`과 `decoders_committed`를 봅니다. `root0`은 있는데 `decoder0.0`이 없으면 표의 문제이고, `decoders_committed`가 0이면 아직 아무도 켜지 않은 것입니다. `root0`도 없으면 `cxl_acpi` 드라이버부터 봅니다.
- arm64의 v6.12에서는 펌웨어가 decoder를 켜야 CXL 메모리를 쓸 수 있습니다.

## 다음 편

[Ch 36: 부트 시 메모리 토폴로지](/blog/embedded/bootloader/chapter36-boot-memory-topology)에서는 이렇게 생긴 노드가 얼마나 느린지 커널에 알리는 표와, 커널이 그것으로 정하는 것을 봅니다.

## 스크립트

앞의 `cedt.hex`와 같은 폴더에 두고 실행합니다. Python 3의 기본 라이브러리만 씁니다.

<details>
<summary>cedtcheck.py와 breakcedt.py</summary>

```python title="cedtcheck.py"
#!/usr/bin/env python3
"""Check an ACPI CEDT the way Linux v6.12 will read it.
usage: python3 cedtcheck.py CEDT [RAM_START-RAM_END ...]
CEDT is the binary table, or the text that od -A x -t x1 -v prints."""
import struct
import sys

MB = 1 << 20
WAYS = {0: 1, 1: 2, 2: 4, 3: 8, 4: 16, 8: 3, 9: 6, 10: 12}


def load(path):
    data = open(path, "rb").read()
    if data[:4] != b"CEDT":                     # od text: drop the offset column
        rows = [line.split()[1:] for line in data.decode("ascii").splitlines()]
        data = bytes(int(b, 16) for row in rows for b in row)
    return data


def subtables(data):
    at = 36                                     # size of the common ACPI header
    while at < len(data):
        if at + 4 > len(data):
            sys.exit(f"broken structure at 0x{at:x}")
        kind, _, size = struct.unpack_from("<BBH", data, at)
        if size < 4 or at + size > len(data):
            sys.exit(f"broken structure at 0x{at:x}")
        yield kind, data[at:at + size]
        at += size


def check(data, ram):
    bad = []
    if data[:4] != b"CEDT" or len(data) < 36:
        sys.exit("not a CEDT")
    if struct.unpack_from("<I", data, 4)[0] != len(data):
        bad.append("table length does not match the file")
    if sum(data) & 0xff:
        bad.append("checksum is wrong")

    bridges, windows, xormaps = set(), [], {}
    for kind, s in subtables(data):
        if kind == 0 and len(s) >= 32:
            uid, version = struct.unpack_from("<II", s, 4)
            base, size = struct.unpack_from("<QQ", s, 16)
            print(f"CHBS  uid {uid}  version {version}  registers 0x{base:x} +0x{size:x}")
            if base == 0 or (version == 0 and size != 0x2000):
                bad.append(f"CHBS {uid} is skipped: No CHBS found for Host Bridge")
            else:
                bridges.add(uid)
        elif kind == 1 and len(s) >= 36:
            windows.append(s)
        elif kind == 2 and len(s) >= 8:
            xormaps[s[6]] = s[7]                # granularity code -> number of maps

    for i, s in enumerate(windows):
        base, size, eiw, xor = struct.unpack_from("<QQBB", s, 8)
        eig, use = struct.unpack_from("<IH", s, 28)
        ways = WAYS.get(eiw, 0)
        n = min(ways, (len(s) - 36) // 4)
        targets = struct.unpack_from(f"<{n}I", s, 36)
        print(f"CFMWS {i}  0x{base:x}-0x{base + size - 1:x}  {ways}-way  use 0x{use:x}  to {list(targets)}")

        def no(text):
            bad.append(f"window {i}: {text}")

        if xor > 1:
            no(f"CFMWS Unknown Interleave Arithmetic: {xor}")
        if base % (256 * MB):
            no("CFMWS Base HPA not 256MB aligned")
        if size % (256 * MB) or size == 0:
            no("CFMWS Window Size not 256MB aligned (or 0)")
        if not ways:
            no(f"CFMWS Interleave Ways ({eiw}) invalid")
        elif len(s) < 36 + 4 * ways:
            no(f"CFMWS length {len(s)} less than expected {36 + 4 * ways}")
        if eig > 6:
            no(f"granularity code {eig} is above 6")
        lost = [t for t in targets if t not in bridges]
        if lost:
            no(f"no usable CHBS for target {lost}: Failed to add decode range (-6 or -22)")
        if xor == 1 and ways not in (0, 1, 3):
            need = (ways if ways % 3 else ways // 3).bit_length() - 1
            if xormaps.get(eig, 0) < need:
                no("XOR interleave without a matching CXIMS")
        if use & 0b110 != 0b110:
            no("no ram region possible: needs Type 3 (bit 1) and volatile (bit 2)")
        for j, other in enumerate(windows[:i]):
            b, z = struct.unpack_from("<QQ", other, 8)
            inside = base <= b and b + z <= base + size or b <= base and base + size <= b + z
            if b < base + size and base < b + z and not inside:
                no(f"partly overlaps window {j}: Failed to add decode range (-16)")
        for start, end in ram:
            if base <= end and start < base + size:
                no(f"overlaps RAM 0x{start:x}-0x{end:x}: fine only if that RAM is CXL memory")
    if not windows:
        bad.append("no CFMWS: no address space for CXL memory")
    return bad


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    ram = [tuple(int(x, 16) for x in a.split("-")) for a in sys.argv[2:]]
    bad = check(load(sys.argv[1]), ram)
    for line in bad:
        print("  !!", line)
    print("  ok" if not bad else f"  {len(bad)} to fix or explain")
    sys.exit(1 if bad else 0)


main()
```

```python title="breakcedt.py"
#!/usr/bin/env python3
"""Write broken copies of a good CEDT. usage: python3 breakcedt.py GOOD"""
import struct
import sys

good = open(sys.argv[1], "rb").read()
if good[:4] != b"CEDT":
    good = bytes(int(b, 16) for row in good.decode("ascii").splitlines()
                 for b in row.split()[1:])

cases = {                                       # name: (offset, format, new value)
    "target": (0x68, "<I", 13),                 # window points at a bridge that is not there
    "nochbs": (0x34, "<Q", 0),                  # register address left empty
    "align": (0x4c, "<Q", 0x10008000000),       # base moved by 128 MiB
    "ways": (0x5c, "<B", 1),                    # says 2-way, lists one target
    "pmem": (0x64, "<H", 0x0a),                 # Type 3, persistent only
    "ram": (0x4c, "<Q", 0x100000000),           # window placed at 4 GiB
}
for name, (at, fmt, value) in cases.items():
    t = bytearray(good)
    struct.pack_into(fmt, t, at, value)
    t[9] = 0
    t[9] = -sum(t) & 0xff                       # ACPI checksum: all bytes add up to 0
    open(name + ".cedt", "wb").write(t)
```

</details>

## 근거 자료

- Linux v6.12 [`drivers/cxl/acpi.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/acpi.c), [`core/port.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/port.c#L1711-L1734), [`core/region.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/region.c): CEDT의 검사와 오류 문구, region의 조립
- [Linux CXL BIOS/EFI Configuration](https://docs.kernel.org/driver-api/cxl/platform/bios-and-efi.html)과 [CEDT](https://docs.kernel.org/driver-api/cxl/platform/acpi/cedt.html): 펌웨어에 기대하는 것, 2 GB 정렬, Restrictions의 비트. v6.12보다 뒤에 쓰인 문서입니다.
- Linux v6.12 [`EFI_SOFT_RESERVE`](https://github.com/torvalds/linux/blob/v6.12/drivers/firmware/efi/Kconfig#L29-L48)의 도움말: `EFI_MEMORY_SP`(UEFI 2.8에서 추가)의 뜻과 커널의 처리
- EDK2 `edk2-stable202611`, QEMU v11.1.3 소스

실행 구성은 `-M virt,gic-version=3,cxl=on -m 4g,maxmem=8g,slots=4 -cpu max -smp 4`에 [QEMU 문서](https://www.qemu.org/docs/master/system/devices/cxl.html)의 arm/virt 예제(버스 12의 `pxb-cxl`, `cxl-rp`, `cxl-type3`, 4 GB 구간)를 더한 것입니다. 속도, 링크 연결, 실제 카드의 동작은 이 구성으로 알 수 없습니다.

## 관련 항목

- [Ch 18: U-Boot의 EFI 호환](/blog/embedded/bootloader/chapter18-efi-in-uboot) — U-Boot가 UEFI 노릇을 할 때 메모리 지도를 넘기는 방법
- [Ch 34: U-Boot PCIe Enumeration](/blog/embedded/bootloader/chapter34-pcie-enumeration) — ACPI 없이 같은 카드를 레지스터로 찾기
- [CXL Ch 12: QEMU CXL 에뮬레이션](/blog/embedded/hardware/cxl/chapter12-qemu-emulation) — 스위치와 카드 두 대로 넓힌 구성
- [Modern Embedded Recipes 11-17: Linux CXL 드라이버](/blog/embedded/modern-recipes/part11-17-linux-cxl-driver) — OS 쪽에서 층마다 확인하는 스크립트
