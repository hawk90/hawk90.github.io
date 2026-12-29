---
title: "Ch 6: CXL.io — PCIe와의 차이·DOE·DVSEC"
slug: "embedded/hardware/cxl/chapter06-cxl-io"
date: 2026-05-16T09:06:00
description: "lspci에 CXL 장치가 보이는데 메모리는 왜 늘지 않을까요. 장치가 자기를 소개하는 두 통로인 DVSEC와 DOE를 작은 Python 프로그램으로 직접 읽고, 어느 단계까지 통과했는지 판정하는 순서를 정리합니다."
series: "CXL 4.0 Internals"
seriesOrder: 6
tags: [cxl-io, pcie, dvsec, doe, uio]
draft: false
topics: ["embedded", "embedded/hardware"]
---

## 한 줄 요약

> **CXL.io는 PCIe의 방식 그대로 장치를 찾고, CXL에만 있는 정보는 두 통로로 읽습니다.** 짧은 정보는 설정 공간의 DVSEC에 적혀 있고, 긴 표는 DOE(Data Object Exchange)라는 메일박스로 물어봐야 나옵니다. 둘 다 장치의 자기소개입니다. 자기소개를 끝까지 읽었다고 그 메모리를 CPU가 쓸 수 있는 것은 아닙니다.

## 장치는 보이는데 메모리는 그대로입니다

CXL 메모리 장치를 꽂고 부팅했습니다. `lspci`에는 이렇게 나옵니다.

```text
0f:00.0 CXL [0502]: Intel Corporation Device [8086:0d93] (rev 01)
```

자세히 보면 `Mem+`라는 표시도 있습니다. 그런데 `free`로 본 메모리는 조금도 늘지 않았습니다. 장치가 고장일까요, 드라이버가 안 붙은 걸까요, 아니면 아직 할 일이 남은 걸까요?

답하려면 장치가 자기를 어떻게 소개하는지, Linux가 그 가운데 무엇을 읽는지 알아야 합니다. 이 글의 질문은 이것입니다. **장치가 스스로 알려 주는 정보를 직접 읽어서, 어느 단계까지 통과했고 어디서 멈췄는지 어떻게 알아낼까요?**

사례는 [Ch 12](/blog/embedded/hardware/cxl/chapter12-qemu-emulation)의 QEMU 11.1.3 게스트에 단 256 MB짜리 Type 3 장치, 곧 메모리 장치입니다. 게스트는 Debian 13 arm64, 커널 6.12.118입니다. 커널 소스의 행 번호는 v6.12 태그 기준이라 게스트의 커널과 몇 줄 다를 수 있습니다. 두 프로그램은 PC의 Python만으로 돌아갑니다.

## PCIe가 해 주는 일과 CXL이 더하는 일

CXL.io는 CXL의 세 프로토콜 가운데 하나이고 모든 CXL 장치가 갖춥니다. [소개 논문](https://arxiv.org/abs/2306.11227) 3.1절은 CXL.io가 PCIe를 바탕으로 장치 발견, 설정, 상태 보고, 주소 변환, DMA를 맡는다고 설명합니다. 그래서 운영체제의 PCIe 코드는 CXL을 몰라도 장치를 찾고 BAR(Base Address Register, 장치 레지스터가 놓일 주소)를 정해 줍니다.

| 일 | 누가 하나 | CXL이라서 다른 점 |
|---|---|---|
| 장치 찾기, BAR 배정 | PCIe 코드 | 없음 |
| 인터럽트, DMA | PCIe 코드와 드라이버 | 없음. CPU가 load로 읽는 메모리와는 별개의 경로 |
| 오류 보고 | PCIe의 AER(Advanced Error Reporting) | CXL의 프로토콜 오류도 이 경로로 알림([튜토리얼](https://computeexpresslink.org/wp-content/uploads/2023/12/CXL_FMS-2023-Tutorial_FINAL.pdf) 66쪽) |
| 어떤 CXL 기능이 있나 | `cxl_pci`가 **DVSEC**에서 읽음 | CXL이 더한 정보 |
| 메모리의 지연과 대역폭 | 커널이 **DOE**로 물어봄 | CXL이 더한 정보 |

위의 세 줄이 되면 `lspci`에 장치가 나옵니다. 메모리로 쓰려면 아래 두 줄부터 시작해 할 일이 더 있습니다.

![설정 공간의 capability 사슬. class 0502/10은 cxl_pci 드라이버, DVSEC 0000은 메모리 기능과 크기, DVSEC 0008은 BAR 안의 레지스터 위치로 이어진다. 끝의 DOE 메일박스만 요청과 응답을 주고받아 CDAT를 얻는다](/images/blog/cxl/diagrams/ch06-two-channels.svg)

그림의 왼쪽은 장치의 설정 공간입니다. 위의 상자들은 읽기만 하면 값이 나오지만, 빨간 상자 DOE는 물어보고 답을 받는 곳이라 화살표가 양쪽입니다.

## DVSEC — 읽기만 하면 되는 소개

**DVSEC**(Designated Vendor-Specific Extended Capability)는 PCIe가 정한 빈 양식입니다. 누구의 양식인지 Vendor ID로 적고, 몇 번째 종류인지 DVSEC ID로 적습니다. CXL은 Vendor ID로 `1e98`을 씁니다. 장치를 만든 회사의 ID(`8086`)와는 다른 칸이므로 헷갈리지 않습니다.

설정 공간의 0x100부터 capability가 사슬처럼 이어지고, 각 항목에 다음 항목의 위치가 있습니다. [글 끝의 `cxl_config.py`](#전체-코드)는 이 사슬을 따라가며 CXL 항목을 풀고, `cxl_pci` 드라이버가 필요로 하는 것이 있는지 확인합니다. 실제 장치에서는 설정 공간 파일을 줍니다.

```bash
sudo python3 cxl_config.py /sys/bus/pci/devices/0000:0f:00.0/config
```

`sudo`가 없으면 커널이 [앞의 64바이트만](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/pci-sysfs.c#L674-L683) 주므로 DVSEC가 하나도 보이지 않습니다. 장치가 없는 PC에서는 파일 이름을 빼고 실행합니다. 그러면 게스트의 `lspci -vvv`에 나온 값으로 만든 설정 공간을 풉니다.

```bash
python3 cxl_config.py
```

```text
device 8086:0d93 class 050210
0x10c DVSEC 0000 rev 3 CXL Device: Mem capable 1, Mem enabled 1, range 1 256 MB valid 1 active 1
0x148 DVSEC 0008 rev 0 Register Locator: component BAR0+0x0, device BAR2+0x0
0x16c DVSEC 0005 rev 0 GPF Device
0x17c DVSEC 0007 rev 2 Flex Bus Port
0x19c DOE mailbox: busy 0 error 0 ready 0
check  driver match by class : ok
check  Device DVSEC          : ok
check  Mem capable           : ok
check  range 1 active        : ok
check  device register block : ok
check  component block       : ok
check  DOE mailbox           : ok
```

네 개의 DVSEC가 하는 말은 이렇습니다.

| ID | 이름 | 알려 주는 것 |
|---|---|---|
| 0000 | CXL Device | 메모리 기능이 있나, 켜졌나, 크기는 얼마인가 |
| 0008 | Register Locator | 나머지 레지스터가 어느 BAR의 어디에 있나 |
| 0005 | GPF Device | Global Persistent Flush 절차에 쓰는 시간과 전력. 메모리 사용 여부와는 무관 |
| 0007 | Flex Bus Port | 링크가 CXL로 연결됐나([Ch 5](/blog/embedded/hardware/cxl/chapter05-cxl-4-features#내-시스템에서-어디까지-볼-수-있나)) |

ID의 이름은 [`cxlpci.h` 17~51행](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/cxlpci.h#L17-L51)에 있습니다. root port와 switch의 포트에는 0000 대신 0003(Extensions for Ports)이 있어, 같은 프로그램으로 포트를 읽으면 `Device DVSEC`가 NO로 나옵니다. 고장이 아니라 장치가 아닌 포트이기 때문입니다.

### `Mem+`는 드라이버가 켠 것입니다

`sudo lspci -vvv`에서는 0000번 DVSEC가 이렇게 나옵니다. 같은 게스트의 출력에서 볼 줄만 남겼습니다.

```text
Capabilities: [10c v1] Designated Vendor-Specific: Vendor=1e98 ID=0000 Rev=3 Len=60: CXL
	PCIe DVSEC for CXL Devices
	CXLCap:	Cache- IO+ Mem+ MemHWInit+ HDMCount 1 Viral-
	CXLCtl:	Cache- IO+ Mem+ CacheSFCov 0 CacheSFGran 0 CacheClean- Viral-
	Range1: 0000000000000000-000000000fffffff [size=0x10000000]
```

`CXLCap: Mem+`는 "메모리 기능이 있다", `CXLCtl: Mem+`는 "그 기능을 켰다"입니다. 뒤의 것은 장치가 처음부터 켜 두는 값이 아닐 수 있습니다. QEMU의 장치는 [꺼진 상태로 시작합니다](https://github.com/qemu/qemu/blob/v11.1.3/hw/mem/cxl_type3.c#L374-L387)(`.ctrl = 0x2`는 IO만 켠 값). 게스트에서 `Mem+`로 보인 것은 Linux가 endpoint를 등록하면서 [이 비트를 썼기 때문입니다](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/pci.c#L399-L434).

그러니 `CXLCtl: Mem+`는 드라이버가 여기까지 왔다는 흔적이거나 펌웨어가 켜 둔 것입니다. CPU의 주소를 이 장치로 보내 주는 HDM decoder가 설정됐다는 뜻은 아닙니다. 처음의 게스트가 바로 이 상태였습니다. `Mem+`인데 decoder는 모두 꺼져 있었습니다.

`range 1`의 크기 256 MB도 같습니다. 장치가 가진 용량이지 운영체제가 쓰는 용량이 아닙니다. `valid`와 `active`가 0이면 장치가 아직 준비 중입니다. Linux는 active를 [기본 60초까지 기다립니다](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/pci.c#L156-L172).

### 무엇이 빠지면 어떻게 되나

`check` 줄은 커널이 장치를 받아들이며 보는 것입니다. 순서와 자세한 코드는 [`cxl_pci_probe()`](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/pci.c#L837-L869)에 있습니다.

| 빠진 것 | 드라이버가 하는 일 | dmesg에 남는 말 |
|---|---|---|
| class `0502`/`10` | 스스로 붙지 않음([956행](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/pci.c#L954-L958)). Type 1·2 가속기라면 정상이고 전용 드라이버가 맡음 | 없음 |
| DVSEC 0000 | 경고하고 계속하지만 `endpointN`은 등록되지 않음 | `Device DVSEC not present, skip CXL.mem init` |
| `CXLCap`의 Mem | `memN`은 생기지만 endpoint의 등록이 [실패함](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/pci.c#L312-L315) | `endpointN failed probe`. 이유인 `Not MEM Capable`은 디버그 메시지 |
| DVSEC 0008의 device 블록 | 실패하고 멈춤. `memN`이 생기지 않음 | 없음. 이유는 `bind`를 다시 할 때 `ENODEV`로 나옴([Kernel Debugging Ch 8](/blog/tools/debugging/kernel/chapter08-cxl-driver-debug)) |
| DVSEC 0008의 component 블록 | 경고하고 계속 | `No component registers` |
| range의 active | 관리 기능만 살리고 메모리는 0으로 둠 | `timeout awaiting memory active`, `Media not active` |

## DOE — 물어봐야 나오는 소개

메모리의 지연과 대역폭처럼 긴 표는 설정 공간에 다 적지 않습니다. 대신 **DOE**(Data Object Exchange)라는 메일박스를 둡니다. 레지스터 네 개로 편지를 주고받는 방식입니다. 드라이버가 용량이나 이벤트를 물어보는 **명령용 메일박스와는 다릅니다.** 그것은 BAR 안에 따로 있고 [Ch 11](/blog/embedded/hardware/cxl/chapter11-linux-driver)에서 다룹니다. 이름과 위치는 [`pci_regs.h` 1162~1176행](https://github.com/torvalds/linux/blob/v6.12/include/uapi/linux/pci_regs.h#L1162-L1176)에 있습니다.

1. Status의 Busy와 Error가 0인지 봅니다.
2. Write 레지스터에 요청을 4바이트씩 씁니다. 첫 값은 누구의 어떤 요청인지(`1e98`, 종류 2), 둘째 값은 길이입니다.
3. Control의 Go를 켭니다.
4. Status의 Ready가 켜지길 기다립니다. Linux는 1초까지 기다립니다.
5. Read 레지스터를 읽고, **같은 레지스터에 아무 값이나 써서** 다음 4바이트를 달라고 합니다. Ready가 꺼질 때까지 되풀이합니다.

5번이 낯섭니다. 읽기만 되풀이하면 같은 값이 계속 나옵니다. 설정 공간의 읽기에는 "다음으로 넘기기"라는 부작용이 없고, 쓰는 것이 신호입니다.

종류 2는 Table Access이고, 이것으로 읽는 표가 **CDAT**(Coherent Device Attribute Table)입니다. 표는 한 번에 오지 않습니다. 한 번 물으면 한 항목이 오고, 그 답에 다음에 물을 번호(entry handle)가 들어 있습니다. `0xffff`가 오면 끝입니다.

`doe_cdat.py`는 이 레지스터를 가진 장치와, Linux의 [`cxl_cdat_read_table()`](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/pci.c#L509-L563)처럼 읽는 호스트를 흉내 냅니다. 장치가 주는 표는 QEMU의 [`cxl_type3.c`](https://github.com/qemu/qemu/blob/v11.1.3/hw/mem/cxl_type3.c#L53-L150)에 있는 값으로 만들었습니다.

```bash
python3 doe_cdat.py
```

```text
handle   0: 16 bytes, next 1
handle   1: 24 bytes, next 2
handle   2: 24 bytes, next 3
handle   3: 24 bytes, next 4
handle   4: 24 bytes, next 5
handle   5: 24 bytes, next 6
handle   6: 24 bytes, next none
length 160, revision 2, checksum byte 0x0d, sum 0x00
   16 DSMAS  memory 0: DPA 0x0, 256 MB
   40 DSLBIS memory 0: read latency 15 x 10000 ps = 150 ns
   64 DSLBIS memory 0: write latency 25 x 10000 ps = 250 ns
   88 DSLBIS memory 0: read bandwidth 16 x 1000 = 16000 MB/s
  112 DSLBIS memory 0: write bandwidth 16 x 1000 = 16000 MB/s
  136 type 4, 24 bytes
```

`DSMAS`(Device Scoped Memory Affinity Structure)는 장치 안의 메모리 영역 하나이고, DPA(Device Physical Address)는 장치 안에서 센 주소입니다. `DSLBIS`(Device Scoped Latency and Bandwidth Information Structure)는 그 영역의 지연이나 대역폭 한 가지입니다. 지연은 값에 단위를 곱한 ps이고, 커널은 [1000으로 나누고 올림해](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/cdat.c#L22-L50) ns로 바꿉니다. 마지막의 `type 4`는 운영체제에 메모리의 쓰임을 권하는 항목인데 이 프로그램은 풀지 않습니다.

### 모델이 실제와 맞는지 대조합니다

게스트에서 커널이 읽어 온 CDAT는 sysfs 파일로 볼 수 있습니다. 앞의 64바이트입니다.

```bash
sudo od -A d -t x1 /sys/bus/cxl/devices/endpoint3/CDAT
```

```text
0000000 a0 00 00 00 02 0d 00 00 00 00 00 00 00 00 00 00
0000016 00 00 18 00 00 00 00 00 00 00 00 00 00 00 00 00
0000032 00 00 00 10 00 00 00 00 01 00 18 00 00 00 01 00
0000048 10 27 00 00 00 00 00 00 0f 00 00 00 00 00 00 00
```

모델이 만든 표의 앞 64바이트와 모두 같습니다. 여섯째 바이트 `0d`는 160바이트를 전부 더해 끝자리가 0이 되게 맞춘 checksum입니다. 이 값까지 같으므로 뒤의 96바이트도 같다고 볼 강한 근거가 됩니다. 다만 checksum은 1바이트라 증명은 아닙니다. 파일을 직접 풀려면 이렇게 합니다. `endpoint3`의 번호는 부팅마다 달라질 수 있습니다.

```bash
sudo python3 doe_cdat.py file /sys/bus/cxl/devices/endpoint3/CDAT
```

이 파일을 읽을 때마다 장치에 다시 묻는 것은 아닙니다. 커널이 endpoint를 등록할 때 읽어 둔 사본입니다. 장치를 뗐다 다시 붙이며 함수 호출을 추적했을 때 `pci_doe()`는 8번 불렸습니다. 표의 전체 길이를 묻는 한 번과 위 출력의 일곱 번입니다.

### 번호를 직접 세면 어떤 장치에서는 멈춥니다

펌웨어나 시험 도구에서 이 순환을 직접 짜면 "0, 1, 2로 물어보면 되겠네"라고 생각하기 쉽습니다. QEMU에서는 됩니다. QEMU가 실제로 [1씩 늘려 주기](https://github.com/qemu/qemu/blob/v11.1.3/hw/mem/cxl_type3.c#L296-L297) 때문입니다. 번호를 16씩 늘리는 장치라면 어떻게 될까요?

```bash
python3 doe_cdat.py count step=16
```

```text
handle   0: 16 bytes, next 16
handle   1: no answer, abort
```

모르는 번호를 받은 장치가 답하지 않아 기다리다 끝났습니다. 같은 장치를 `python3 doe_cdat.py step=16`으로 읽으면, 곧 응답이 준 번호를 따라가면 표가 끝까지 나옵니다. **다음 번호는 세지 말고 받은 것을 씁니다.** 이런 버그는 QEMU로 아무리 시험해도 나오지 않습니다.

### 한 바이트만 틀려도 표를 버립니다

이번에는 표의 56번째 바이트, 읽기 지연의 값에서 비트 하나를 뒤집습니다.

```bash
python3 doe_cdat.py flip=56 | tail -2
```

```text
length 160, revision 2, checksum byte 0x0d, sum 0xff
checksum wrong: Linux drops the whole table
```

모든 항목이 제 길이로 도착했지만 합이 0이 아닙니다. 커널은 이때 [표를 통째로 버립니다](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/pci.c#L633-L650). 지연 하나가 틀렸을 뿐인데 크기와 영역 정보도 함께 사라집니다. 어느 바이트가 틀렸는지 알 수 없으므로 맞는 판단입니다.

버렸다는 사실은 sysfs에서 보입니다. 메일박스를 찾으면 `CDAT` 파일이 생기고, 표가 없으면 [길이가 0입니다](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/port.c#L155-L184). 그래서 파일이 **없는 것과 비어 있는 것은 다른 고장입니다.**

| `endpointN/CDAT` | 뜻 | 다음에 볼 것 |
|---|---|---|
| `memN`도 `endpointN`도 없음 | 드라이버의 초기화가 실패 | `cxl_pci`가 붙었나, 앞 절의 `check` |
| `memN`만 있고 `endpointN`이 없음 | 장치까지 이어지는 port가 만들어지지 않았거나, 만든 endpoint의 초기화가 실패해 [지워짐](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/mem.c#L77-L81) | `root0`이 있나(없으면 `cxl_acpi`), dmesg의 `Media not active`, `endpointN failed probe` |
| 파일이 없음 | Table Access를 하는 메일박스가 없거나 못 찾음 | dmesg의 `DOE:`로 시작하는 줄. 없으면 [평소에 숨겨진](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/pci.c#L609-L613) `No CDAT mailbox`를 `module cxl_core +p`로 켜서 확인 |
| 파일이 비어 있음 | 찾았지만 길이를 묻는 단계, 읽기, checksum 가운데 하나에서 실패 | `DOE failed`, `Failed to read/validate CDAT.`. 길이에서 실패했다면 디버그 메시지 `No CDAT length`뿐 |
| 내용이 있음 | 표를 받음. 값이 맞다는 뜻은 아님 | `doe_cdat.py file`로 풀어 값 확인 |

### 표에 적힌 값은 잰 값이 아닙니다

CDAT의 150 ns와 16 GB/s는 장치가 **스스로 적어 낸** 값입니다. QEMU에서는 소스에 적힌 상수이고, 실제 장치에서는 제조사가 넣은 값입니다. 장치 안쪽만의 값이라 CPU에서 재면 링크와 switch를 지나는 시간이 더 붙습니다. Linux는 이 값에 [경로의 값을 합쳐](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/core/cdat.c#L211-L223) 메모리의 성능을 추정합니다.

그래도 틀리면 영향이 있습니다. 운영체제가 어느 메모리를 빠른 쪽으로 볼지 정하는 재료이기 때문입니다. 값이 `0`이나 `0xffff`이면 커널은 모르는 값으로 보고 0으로 바꿉니다. 실제 성능은 [Embedded Performance Engineering 3-12](/blog/embedded/performance-engineering/part3-12-cxl-mem-latency)의 방법으로 직접 잽니다.

## 메일박스가 답하지 않을 때

DOE는 요청이 하나씩만 오가므로 누군가 쓰다 만 상태로 두면 다음 사람이 막힙니다. [`doe.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/doe.c#L317-L379)는 문제가 생기면 Abort를 써서 메일박스를 비웁니다. 그것도 1초 안에 안 되면 그 메일박스를 다시 쓰지 않습니다.

| dmesg | 무슨 일인가 | 확인할 것 |
|---|---|---|
| `busy detected; another entity is sending conflicting requests` | 펌웨어나 다른 프로그램이 같은 메일박스를 쓰는 중 | 설정 공간에 직접 쓰는 시험 도구를 껐나 |
| `expected [VID, Protocol] = ..., got ...` | 다른 요청의 답이 나옴 | 위와 같음. 앞사람의 응답이 남았을 수 있음 |
| `failed to cache protocols` | 부팅 때 무엇을 할 줄 아는지 묻는 단계에서 실패. CDAT 파일도 생기지 않음 | 장치 펌웨어가 준비되기 전이었나 |
| `ABORT timed out` | 비우기도 실패. 이 메일박스는 포기 | 장치를 리셋한 뒤 다시 찾게 함 |

> ⚠️ `setpci`로 DOE를 직접 써 보는 실험은 드라이버가 붙은 장치에서 하지 않습니다. 커널이 읽는 중이면 두 요청이 섞입니다. 이 글의 두 프로그램은 실제 장치에는 읽기만 합니다.

DOE로는 다른 대화도 합니다. 장치를 인증하는 SPDM(Security Protocol and Data Model)과 링크 암호화의 키를 나누는 절차가 여기를 지나고([Ch 14](/blog/embedded/hardware/cxl/chapter14-security)), 적합성 시험용 [Compliance](https://computeexpresslink.org/wp-content/uploads/2023/12/0c1418_1079cd961c56462aa6c5579cf425af28.pdf) 객체도 있습니다. 메일박스가 여러 개일 수 있으므로 Linux는 먼저 각각 무엇을 할 줄 아는지 묻고, `1e98`의 종류 2를 하는 것을 고릅니다.

## 처음의 질문으로 돌아가면

위에서 아래로 확인하고, 처음 막힌 곳부터 봅니다.

| 순서 | 확인 | 통과했다면 아는 것 |
|---|---|---|
| 1 | `lspci -nn`에 `[0502]` | PCIe가 장치를 찾음 |
| 2 | `cxl_config.py`의 `check`가 모두 ok | 드라이버에 필요한 소개가 있고, 장치의 메모리가 준비됨 |
| 3 | `lspci -k`에 `cxl_pci`, `/sys/bus/cxl/devices`에 `memN`과 `endpointN` | 드라이버 초기화와 endpoint 등록 성공 |
| 4 | `endpointN/CDAT`에 내용이 있음 | 장치의 표까지 읽음 |
| 5 | `cxl list -Di`에서 endpoint의 decoder(`decoderN.0` 등, N은 `endpointN`의 번호)의 크기와 상태 | CPU 주소가 장치로 이어졌나 |
| 6 | `cxl list -R`, `free` | 운영체제가 메모리로 쓰나 |

5번의 `-i`는 크기가 0인 decoder도 보여 달라는 옵션입니다. 빼면 켜지지 않은 decoder가 [목록에서 빠집니다](https://github.com/pmem/ndctl/blob/v81/Documentation/cxl/cxl-list.txt#L166-L167). `decoder0.0`은 host의 주소 창이라 장치를 연결하기 전에도 크기가 있으므로 이것만 보고 통과로 여기지 않습니다.

게스트의 장치는 4번까지 통과하고 5번에서 멈췄습니다. 그러니 장치도 드라이버도 고장이 아니고, **region을 만들어 decoder를 켜는 일이 남은 것**입니다. region은 CPU 주소의 한 범위를 어느 장치의 메모리로 채울지 정한 묶음입니다. 그 절차는 [Ch 8](/blog/embedded/hardware/cxl/chapter08-cxl-mem), 이 게스트에서 막힌 이유는 [Ch 12](/blog/embedded/hardware/cxl/chapter12-qemu-emulation#5단계-region-commit에서-멈춥니다)에 있습니다.

이 순서에는 예외가 있습니다. 펌웨어가 부팅 전에 decoder를 켜고 메모리를 일반 RAM으로 넘긴 서버라면, 드라이버가 없어도 `free`에 이미 잡혀 있습니다. 4번도 필수가 아닙니다. CDAT를 못 읽어도 endpoint 등록은 계속되고 성능 정보만 빠집니다.

## 장치끼리 메모리를 읽는 두 경로

처음 질문의 답은 여기까지입니다. 이 절은 CXL.io가 장치의 소개 말고도 맡는 일을 하나 덧붙입니다. 장치끼리 데이터를 주고받을 때 필요한 내용입니다.

CXL.io에는 PCIe의 평범한 DMA와 다른 요청이 하나 더 있습니다. **UIO**(Unordered I/O)입니다. PCIe의 쓰기는 순서를 지켜야 해서 경로가 하나여야 안전합니다. UIO는 순서 규칙을 없애는 대신 쓰기에도 완료 응답을 돌려줍니다. 순서가 필요하면 보낸 쪽이 응답을 기다립니다(소개 논문 5.2절). 그래서 경로가 여럿인 연결에서도 쓸 수 있고, CXL 3.0에서는 장치가 CPU를 거치지 않고 다른 장치의 메모리에 접근하는 데 씁니다.

3.1에서 경로가 하나 더 생겼습니다. 이유는 캐시입니다.

| 경로 | 나온 때 | 되는 것 | 조건 |
|---|---|---|---|
| UIO | 3.0 | 상대 장치의 메모리를 읽고 씀. 가속기가 그 데이터를 캐시할 수는 없음 | 상대 메모리가 HDM-DB(일관성을 장치가 관리하는 영역). 충돌이 있으면 상대 장치가 host의 사본을 거둬들임 |
| Direct P2P CXL.mem | 3.1 | 가속기가 상대 메모리를 캐시까지 함 | 가속기와 메모리 장치가 각각 PBR switch의 가장자리 포트에 직접 연결 |

UIO는 [튜토리얼](https://computeexpresslink.org/wp-content/uploads/2023/12/CXL_FMS-2023-Tutorial_FINAL.pdf) 16쪽과 소개 논문 5.3절, Direct P2P는 [3.1 발표 자료](https://computeexpresslink.org/wp-content/uploads/2024/03/CXL_3.1-Webinar-Presentation_Feb_2024.pdf) 13쪽과 16쪽에 있습니다. PBR은 목적지 번호로 경로를 찾는 방식으로 [Ch 4](/blog/embedded/hardware/cxl/chapter04-pooling-gfam#pbr--port-based-routing)에서 봤습니다. 주소만 보고 경로를 찾는 2.0 방식의 switch라면 둘째 경로는 쓸 수 없습니다. 이 글의 게스트에서는 두 경로를 시험하지 않았습니다.

## 자주 하는 실수

자기소개를 읽은 것과 쓸 수 있는 것을 섞을 때 생기는 실수들입니다.

| 생각 | 실제로는 |
|---|---|
| "`Mem+`이니 메모리가 켜졌다" | 장치의 기능을 켠 것. decoder는 따로 |
| "`lspci`에 DVSEC가 없으니 CXL이 아니다" | root가 아니면 앞 64바이트만 보임. `sudo`로 다시 |
| "Vendor가 `8086`이니 CXL DVSEC가 아니다" | 제조사 ID와 DVSEC의 Vendor ID는 다른 칸 |
| "QEMU에서 CDAT를 읽었으니 내 DOE 코드는 맞다" | 번호를 세는 버그는 QEMU에서 드러나지 않음 |
| "CDAT가 150 ns라고 하니 150 ns다" | 장치가 적어 낸 값. CPU에서 직접 잰 값과 다름 |

## 정리

- CXL 장치도 PCIe 방식으로 찾습니다. CXL에만 있는 정보는 DVSEC와 DOE로 읽습니다.
- DVSEC는 읽기만 하면 됩니다. Vendor ID `1e98`을 찾고, ID 0000에서 기능을, 0008에서 레지스터의 위치를 봅니다.
- DOE는 요청과 응답입니다. 다음 번호는 받은 것을 쓰고, 다 받은 뒤 합이 0인지 확인합니다.
- `CDAT` 파일이 없는 것과 비어 있는 것은 원인이 다릅니다.
- 두 통로를 모두 읽어도 메모리는 늘지 않습니다. decoder와 region이 그다음입니다.

## 다음 편

[Ch 7: CXL.cache — D2H·H2D 흐름과 coherency state](/blog/embedded/hardware/cxl/chapter07-cxl-cache)에서는 장치가 host의 메모리를 캐시할 때 어떤 메시지가 오가는지 카운터 하나를 따라가며 봅니다.

## 관련 항목

- [Ch 11: Linux drivers/cxl/ 분석](/blog/embedded/hardware/cxl/chapter11-linux-driver): `cxl_pci`가 소개를 읽은 다음에 하는 일
- [PCIe Ch 3: Configuration Space](/blog/embedded/hardware/pcie/chapter03-config-space): capability 사슬의 구조
- [Embedded Security Ch 12: SPDM과 CMA](/blog/embedded/embedded-security/chapter12-spdm-cma): 같은 DOE로 장치를 인증하는 절차
- [Modern Embedded Recipes: PCIe에서 CXL로](/blog/embedded/modern-recipes/part11-15-pcie-to-cxl): 같은 장치로 보는 짧은 개관

## 시리즈 자료 출처 안내

- Linux v6.12: `drivers/cxl/pci.c`, `core/pci.c`, `core/cdat.c`, `core/port.c`, `mem.c`, `port.c`, `drivers/pci/doe.c`
- QEMU 11.1.3: `hw/mem/cxl_type3.c`, `hw/pci/pcie_doe.c`
- 공개 자료: 소개 논문(arXiv 2306.11227), CXL 컨소시엄의 FMS 2023 튜토리얼과 3.1 발표 자료

시리즈 전체의 자료 정책은 [Ch 1](/blog/embedded/hardware/cxl/chapter01-cxl-position#시리즈-자료-출처-안내)에 있습니다.

## 전체 코드

<details>
<summary>cxl_config.py — 설정 공간에서 CXL 항목을 풀고 확인하기</summary>

```python title="cxl_config.py"
#!/usr/bin/env python3
"""List the CXL parts of a PCI config space and check what Linux cxl_pci needs.

usage: python3 cxl_config.py [FILE]
  FILE  e.g. /sys/bus/pci/devices/0000:0f:00.0/config (read as root).
        Without it, a config space made from the lspci output in this post.
"""
import struct
import sys

CXL_VENDOR = 0x1E98
NAME = {0: "CXL Device", 2: "Non-CXL Function Map", 3: "Extensions for Ports", 4: "GPF Port",
        5: "GPF Device", 7: "Flex Bus Port", 8: "Register Locator"}
BLOCK = {1: "component", 3: "device", 4: "PMU"}

def u16(cfg, at):
    return struct.unpack_from("<H", cfg, at)[0]

def u32(cfg, at):
    return struct.unpack_from("<I", cfg, at)[0]

def ext_caps(cfg):
    """Yield (offset, capability id) by following the next pointers."""
    at, seen = 0x100, set()
    while 0x100 <= at <= 0xFFC and at not in seen and u32(cfg, at) not in (0, 0xFFFFFFFF):
        seen.add(at)
        yield at, u16(cfg, at)
        at = u32(cfg, at) >> 20 & 0xFFC

def cut(cfg, at, cap):
    """True if the registers of this capability run past the end of config space."""
    need = 0x18                                            # DOE: up to the Read register
    if cap == 0x23:
        need = 10 if at + 10 > len(cfg) else max(10, u16(cfg, at + 6) >> 4)
        if at + 10 <= len(cfg) and u16(cfg, at + 8) == 0:
            need = max(need, 0x20)                         # CXL Device: up to range 1
    return cap in (0x23, 0x2E) and at + need > len(cfg)

def device_dvsec(cfg, at):
    cap, ctl, low = u16(cfg, at + 0x0A), u16(cfg, at + 0x0C), u32(cfg, at + 0x1C)
    size = u32(cfg, at + 0x18) << 32 | low & 0xF0000000
    return (f"Mem capable {cap >> 2 & 1}, Mem enabled {ctl >> 2 & 1}, "
            f"range 1 {size >> 20} MB valid {low & 1} active {low >> 1 & 1}")

def locator(cfg, at, length):
    found = {}
    for p in range(at + 0x0C, at + length - 7, 8):
        low, high = u32(cfg, p), u32(cfg, p + 4)
        if low >> 8 & 0xFF:
            found[low >> 8 & 0xFF] = f"BAR{low & 7}+{high << 32 | low & 0xFFFF0000:#x}"
    return found

def main():
    cfg = open(sys.argv[1], "rb").read() if len(sys.argv) > 1 else example()
    if len(cfg) < 4096:
        sys.exit(f"only {len(cfg)} bytes: run as root, or this device has no extended config space")
    cls = cfg[0x0B] << 16 | cfg[0x0A] << 8 | cfg[0x09]
    print(f"device {u16(cfg, 0):04x}:{u16(cfg, 2):04x} class {cls:06x}")
    ids, blocks, doe, capable, active = set(), {}, 0, 0, 0
    for at, cap in ext_caps(cfg):
        if cut(cfg, at, cap):
            print(f"{at:#05x} broken entry: it runs past the end of config space")
        elif cap == 0x2E:
            status, doe = u32(cfg, at + 0x0C), doe + 1
            print(f"{at:#05x} DOE mailbox: busy {status & 1} error {status >> 2 & 1} ready {status >> 31}")
        elif cap == 0x23 and u16(cfg, at + 4) == CXL_VENDOR:
            which, length = u16(cfg, at + 8), u16(cfg, at + 6) >> 4
            ids.add(which)
            text = f"{at:#05x} DVSEC {which:04x} rev {u16(cfg, at + 6) & 15} {NAME.get(which, '?')}"
            if which == 0:
                text += ": " + device_dvsec(cfg, at)
                capable, active = u16(cfg, at + 0x0A) >> 2 & 1, u32(cfg, at + 0x1C) >> 1 & 1
            elif which == 8:
                blocks = locator(cfg, at, length)
                text += ": " + ", ".join(f"{BLOCK.get(k, k)} {v}" for k, v in blocks.items())
            print(text)
    print("check  driver match by class :", "ok" if cls == 0x050210 else "NO, cxl_pci will not bind by class")
    print("check  Device DVSEC          :", "ok" if 0 in ids else "NO, warning and no CXL.mem init")
    print("check  Mem capable           :", "ok" if capable else "NO, the endpoint will not be registered")
    print("check  range 1 active        :", "ok" if active else "NO, media not ready: memory size 0")
    print("check  device register block :", "ok" if 3 in blocks else "NO, probe fails")
    print("check  component block       :", "ok" if 1 in blocks else "NO, probe goes on without HDM decoder registers")
    print("check  DOE mailbox           :", "ok" if doe else "NO, no CDAT from this function")

def example():
    cfg = bytearray(4096)
    struct.pack_into("<HH", cfg, 0, 0x8086, 0x0D93)
    cfg[0x09:0x0C] = b"\x10\x02\x05"
    for at, nxt, which, rev, length in ((0x10C, 0x148, 0, 3, 60), (0x148, 0x16C, 8, 0, 36),
                                        (0x16C, 0x17C, 5, 0, 16), (0x17C, 0x19C, 7, 2, 32)):
        struct.pack_into("<IIH", cfg, at, nxt << 20 | 1 << 16 | 0x23,
                         length << 20 | rev << 16 | CXL_VENDOR, which)
    struct.pack_into("<I", cfg, 0x19C, 1 << 16 | 0x2E)
    struct.pack_into("<I", cfg, 0x100, 0x10C << 20 | 1 << 16 | 0x03)       # serial number
    struct.pack_into("<HH", cfg, 0x10C + 0x0A, 0x1E, 0x06)                # CXLCap, CXLCtl
    struct.pack_into("<I", cfg, 0x10C + 0x1C, 0x10000000 | 3)             # 256 MB, valid, active
    struct.pack_into("<IIII", cfg, 0x148 + 0x0C, 1 << 8 | 0, 0, 3 << 8 | 2, 0)
    return cfg

if __name__ == "__main__":
    main()
```

</details>

<details>
<summary>doe_cdat.py — DOE 메일박스 모델과 CDAT 해석</summary>

모델은 Busy, 인터럽트, 최대 길이를 다루지 않습니다. 기다림도 1초 대신 128번 확인으로 줄였습니다. 실제 장치에는 요청을 보내지 않고, `file`을 주면 커널이 읽어 둔 표만 풉니다.

```python title="doe_cdat.py"
#!/usr/bin/env python3
"""A device with a DOE mailbox, and a host that reads its CDAT the way Linux does.

usage: python3 doe_cdat.py [follow|count] [step=N] [flip=OFFSET] [stuck]
       python3 doe_cdat.py file /sys/bus/cxl/devices/endpoint3/CDAT
  follow  use the entry handle that each response gives (default)
  count   ask for handle 0, 1, 2, ... instead
  step=N  the device numbers its entries 0, N, 2N, ...
  flip=O  the device has one wrong bit in byte O of the table
  stuck   the device never answers
"""
import struct
import sys

WRITE, READ, CTRL, STATUS = 0x10, 0x14, 0x08, 0x0C        # offsets inside the DOE capability
GO, ABORT, READY = 1 << 31, 1, 1 << 31
CXL, TABLE_ACCESS, LAST = 0x1E98, 2, 0xFFFF
KIND = {1: "read latency", 2: "write latency", 4: "read bandwidth", 5: "write bandwidth"}

def cdat():
    """The table of a 256 MB volatile QEMU 11.1.3 Type 3 device (hw/mem/cxl_type3.c:53-150)."""
    size = 256 << 20
    entries = [struct.pack("<BBHBBHQQ", 0, 0, 24, 0, 0, 0, 0, size)]                      # DSMAS
    for kind, unit, value in ((1, 10000, 15), (2, 10000, 25), (4, 1000, 16), (5, 1000, 16)):
        entries.append(struct.pack("<BBHBBBBQHHHH", 1, 0, 24, 0, 0, kind, 0, unit, value, 0, 0, 0))
    entries.append(struct.pack("<BBHBBHQQ", 4, 0, 24, 0, 1, 0, 0, size))                  # DSEMTS
    body = b"".join(entries)
    head = struct.pack("<IBB6xI", 16 + len(body), 2, 0, 0)
    check = -sum(head + body) & 0xFF
    return [head[:5] + bytes([check]) + head[6:]] + entries

class Device:
    def __init__(self, entries, step, stuck):
        self.entries, self.step, self.stuck = entries, step, stuck
        self.inbox, self.outbox = [], []

    def write(self, reg, value):
        if reg == WRITE:
            self.inbox.append(value)
        elif reg == READ:                                  # a write here means "give me the next one"
            self.outbox.pop(0)
        elif reg == CTRL and value & ABORT:
            self.inbox, self.outbox = [], []
        elif reg == CTRL and value & GO:
            request, self.inbox = self.inbox, []
            if not self.stuck:
                self.answer(request)

    def read(self, reg):
        if reg == STATUS:
            return READY if self.outbox else 0
        return self.outbox[0] if self.outbox else 0

    def answer(self, request):
        n, wrong = divmod(request[2] >> 16, self.step)
        if request[0] != TABLE_ACCESS << 16 | CXL or wrong or n >= len(self.entries):
            return                                         # silently dropped, like QEMU
        after = (n + 1) * self.step if n + 1 < len(self.entries) else LAST
        data = struct.unpack(f"<{len(self.entries[n]) // 4}I", self.entries[n])
        self.outbox = [request[0], 3 + len(data), after << 16, *data]

def exchange(dev, handle):
    """One request and one response. Returns (next handle, bytes) or None after a timeout."""
    for word in (TABLE_ACCESS << 16 | CXL, 3, handle << 16):    # header, length in dwords, payload
        dev.write(WRITE, word)
    dev.write(CTRL, GO)
    if not any(dev.read(STATUS) & READY for _ in range(128)):   # Linux polls for one second
        dev.write(CTRL, ABORT)
        return None
    words = []
    while dev.read(STATUS) & READY:
        words.append(dev.read(READ))
        dev.write(READ, 0)
    return words[2] >> 16, struct.pack(f"<{len(words) - 3}I", *words[3:])

def read_table(dev, follow):
    table, handle = b"", 0
    while True:
        reply = exchange(dev, handle)
        if reply is None:
            print(f"handle {handle:3}: no answer, abort")
            return None
        after, data = reply
        print(f"handle {handle:3}: {len(data)} bytes, next {after if after != LAST else 'none'}")
        table += data
        if after == LAST:
            return table
        handle = after if follow else handle + 1

def decode(table):
    if 0 < len(table) < 16:
        sys.exit(f"only {len(table)} bytes: the header alone is 16")
    if not table:
        sys.exit("empty table: the kernel found a mailbox but rejected what it read")
    length, revision, check = struct.unpack_from("<IBB", table)
    total = sum(table) & 0xFF
    print(f"length {length}, revision {revision}, checksum byte {check:#04x}, sum {total:#04x}")
    if length > len(table):
        return print(f"only {len(table)} of {length} bytes: the table is cut short")
    if length < len(table):
        print(f"{len(table) - length} bytes after the table are ignored")
        table = table[:length]
        total = sum(table) & 0xFF
    if total:
        return print("checksum wrong: Linux drops the whole table")
    at = 16
    while at < len(table):
        if at + 4 > len(table):
            return print(f"  {at:3} broken entry: only {len(table) - at} bytes left")
        kind, size = struct.unpack_from("<BxH", table, at)
        if size < (24 if kind in (0, 1) else 4) or at + size > len(table):
            return print(f"  {at:3} broken entry length {size}")
        if kind == 0:
            handle, flags, base, span = struct.unpack_from("<BBxxQQ", table, at + 4)
            print(f"  {at:3} DSMAS  memory {handle}: DPA {base:#x}, {span >> 20} MB")
        elif kind == 1:
            handle, _, what, unit, value = struct.unpack_from("<BBBxQH", table, at + 4)
            raw = f"{value} x {unit}"
            text = f"{raw} ps = {-(-value * unit // 1000)} ns" if what in (1, 2) else f"{raw} = {value * unit} MB/s"
            print(f"  {at:3} DSLBIS memory {handle}: {KIND.get(what, what)} {text}")
        else:
            print(f"  {at:3} type {kind}, {size} bytes")
        at += size

def main(args):
    if args[:1] == ["file"]:
        return decode(open(args[1], "rb").read())
    options = dict(a.partition("=")[::2] for a in args)
    entries = cdat()
    if "flip" in options:
        at, n = int(options["flip"]) % 160, 0
        while at >= len(entries[n]):
            at, n = at - len(entries[n]), n + 1
        entries[n] = entries[n][:at] + bytes([entries[n][at] ^ 1]) + entries[n][at + 1:]
    dev = Device(entries, int(options.get("step", 1)), "stuck" in options)
    table = read_table(dev, "count" not in options)
    if table:
        decode(table)

if __name__ == "__main__":
    main(sys.argv[1:])
```

</details>
