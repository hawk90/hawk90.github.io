---
title: "CXL Type 1·2·3 디바이스 분류 — 이 중 무엇이 나에게 메모리인가"
slug: "embedded/hardware/hbm/chapter11-cxl-device-types"
date: 2026-06-15T09:03:00
description: "메모리가 달린 CXL 카드를 꽂아도 서버의 사용 가능한 메모리가 늘지 않을 수 있습니다. Type 1·2·3이 무엇을 할 수 있는지와, 펌웨어·드라이버·커널 가운데 누가 그 메모리를 일반 RAM으로 만드는지를 따라갑니다."
series: "HBM·GDDR 심화"
seriesOrder: 11
tags: [cxl, cxl-type, accelerator, memory-expander]
draft: false
topics: ["embedded", "embedded/hardware"]
---

## 한 줄 요약

> **CPU가 카드의 메모리를 읽을 수 있다고 해서 그 용량이 서버의 RAM이 되지는 않습니다.** 카드의 유형은 무엇이 가능한지를 알려 줍니다. 일반 RAM으로 쓸지는 펌웨어와 드라이버가 정합니다. 그래서 메모리를 늘리려는 것이라면 Type 3를 고르고, Type 2는 가속기로 보고 삽니다.

## 어떤 문제를 푸는가

DDR이 256 GB인 서버에 64 GB 메모리가 달린 CXL 카드를 꽂는다고 합시다. `free`에 나오는 용량은 320 GB가 될까요?

카드가 메모리 확장 카드라면 [Ch 9](/blog/embedded/hardware/hbm/chapter09-cxl-mem)에서 본 것처럼 그렇게 만들 수 있습니다. 같은 64 GB라도 가속기에 달려 있다면 256 GB 그대로일 수 있습니다. 두 카드 모두 CXL.mem을 쓰고 CPU가 카드의 메모리를 load와 store로 읽고 쓸 수 있는데도 그렇습니다.

이 글은 그 차이가 어디서 생기는지 따라갑니다. 카드를 사기 전에 물어볼 것과, 꽂았는데 용량이 늘지 않을 때 볼 순서가 끝에 있습니다.

## 세 유형은 누가 누구의 메모리를 읽느냐로 갈립니다

CXL 카드는 설정과 장치 발견에 CXL.io를 씁니다. 여기에 두 프로토콜 가운데 무엇을 더하느냐로 유형이 나뉩니다. [CXL 해설 논문](https://arxiv.org/abs/2306.11227) 3.1절의 분류입니다.

![서버와 세 카드 사이의 화살표. Type 1 스마트 NIC는 CXL.cache로 서버의 DDR을 읽고 쓴다. Type 2 가속기는 CXL.cache로 DDR을, CPU는 CXL.mem으로 카드의 메모리를 읽고 쓴다. Type 3 확장 카드는 CPU가 CXL.mem으로 카드의 메모리를 읽고 쓰기만 한다](/images/blog/hardware/hbm/diagrams/ch11-who-reads-what.svg)

화살표가 향하는 쪽이 메모리입니다. 카드로 향하는 화살표, 곧 CXL.mem이 있어야 CPU가 그 카드의 메모리를 읽을 수 있습니다.

| 유형 | 논문이 드는 예 | 더하는 프로토콜 | CPU가 읽을 카드 메모리 |
|---|---|---|---|
| Type 1 | 스마트 NIC | CXL.cache | 없음 |
| Type 2 | GPU, FPGA 가속기 | CXL.cache, CXL.mem | 있음. 카드 메모리의 일부만일 수 있음 |
| Type 3 | 메모리 확장 카드 | CXL.mem | 있음 |

Type 1을 꽂아도 서버의 용량은 늘지 않습니다. 카드가 서버의 DDR을 자기 캐시에 담아 두고 쓸 뿐입니다. 서버는 카드가 어떤 주소를 담고 있는지 추적해야 하고, 추적할 수 있는 양에 한계가 있습니다. 그래서 카드가 캐시할 수 있는 양도 서버가 정합니다(같은 논문 5.4절).

CXL.mem으로 CPU에 열어 준 카드의 메모리를 HDM(Host-managed Device Memory)이라고 부릅니다. Type 2와 Type 3 모두 HDM이 있습니다. 여기까지만 보면 둘 다 서버의 용량을 늘릴 수 있어 보입니다.

## 읽을 수 있는 것과 나눠 줄 수 있는 것은 다릅니다

프로그램이 `malloc()`으로 받는 메모리는 커널이 페이지 단위로 나눠 줍니다. 커널은 자기가 관리하기로 한 메모리만 나눠 줍니다. CPU가 어떤 주소를 읽을 수 있어도 커널이 관리하지 않으면 `free`에 나오지 않고 `malloc()`으로도 받을 수 없습니다.

실제 카드 셋을 보면 갈리는 지점이 드러납니다.

### 네트워크 카드의 256 MB

Linux v7.3의 AMD 네트워크 카드 드라이버는 CXL을 지원하는 카드를 Type 2로 등록하고, 카드의 256 MB를 CXL.mem으로 엽니다. 용도는 패킷을 낮은 지연으로 내보내는 버퍼입니다. 드라이버는 이 범위를 자기 주소 공간에 직접 매핑해서 혼자 씁니다. 아래에서 볼 곳은 마지막 호출입니다.

```c
/* drivers/net/ethernet/sfc/efx_cxl.c, Linux v7.3, error handling omitted */
cxl = devm_cxl_dev_state_create(&pci_dev->dev, CXL_DEVTYPE_DEVMEM, ...);
cxl_set_capacity(&cxl->cxlds, EFX_CTPIO_BUFFER_SIZE);          /* SZ_256M */
cxl->cxlmd = devm_cxl_probe_mem(&cxl->cxlds, &cxl_pio_range);
cxl->ctpio_cxl = ioremap_wc(cxl_pio_range.start, range_len(&cxl_pio_range));
```

커널의 CXL 코드도 이렇게 드라이버가 가져간 영역은 일반 RAM으로 만드는 단계로 넘기지 않습니다([`region.c:4207-4208`](https://github.com/torvalds/linux/blob/v7.3/drivers/cxl/core/region.c#L4207-L4208)). 그래서 이 256 MB는 `free`에 들어가지 않습니다. 이곳은 송신 버퍼라서 다른 프로그램의 데이터가 들어오면 안 되는 곳입니다([`efx_cxl.c`](https://github.com/torvalds/linux/blob/v7.3/drivers/net/ethernet/sfc/efx_cxl.c#L38-L89)).

### 같은 GPU 메모리를 두 가지로 쓰는 서버

NVIDIA GH200은 CXL이 아니라 NVLink-C2C로 CPU와 GPU를 잇지만, CPU가 GPU의 메모리를 직접 읽을 수 있다는 점은 같습니다. 이 서버는 드라이버 설정 하나로 두 방식을 오갑니다([NVIDIA 백서](https://dam-cdn.nvd.orangelogic.com/AssetLink/77dn7clj03ib0kiritw143238xspfu4b.pdf), 2025년 10월).

| 설정 | GPU 메모리를 관리하는 쪽 | 운영체제에 보이는 모습 |
|---|---|---|
| NUMA 모드 | 커널 | 메모리가 있는 NUMA 노드. `malloc()`이 GPU 메모리를 받을 수 있음 |
| CDMM 모드 | NVIDIA 드라이버 | 노드는 남지만 크기가 0. CUDA API로만 할당 |

CDMM(Coherent Driver-based Memory Management)을 만든 이유가 흥미롭습니다. 백서에 따르면 NUMA 모드에서는 커널이 GPU 메모리를 파일 캐시로 쓰거나, 메모리가 모자랄 때 일반 데이터를 거기에 넣을 수 있습니다. Kubernetes는 GPU 메모리까지 서버의 메모리로 세어서, 실제보다 많은 메모리를 컨테이너에 약속합니다. 용량이 늘어 보이는 것이 오히려 문제가 된 경우입니다.

### NUMA 노드로 나온 FPGA 카드

반대 사례도 있습니다. [여러 CXL 서버를 비교한 논문](https://arxiv.org/abs/2411.02814) 2.1절은 자신들의 시스템에서 Type 2와 Type 3의 메모리가 모두 NUMA 노드로 나타났다고 적습니다. 결과는 서버마다 달랐습니다. 한 Intel 서버는 운영체제가 뜨기 전에 BIOS가 Intel FPGA로 만든 CXL 장치를 알아보고 설정을 마쳤지만, AMD 서버는 그 장치를 알아보지 못했습니다. 다만 논문의 표 1은 이 Intel 서버의 FPGA 장치를 메모리 확장용으로 적습니다. 그래서 가속기도 똑같이 된다는 증거로 보지는 않습니다.

세 사례를 합치면 답이 나옵니다. **Type 2의 메모리가 RAM이 되는 것이 금지돼 있지는 않습니다. 다만 유형만으로는 알 수 없고, 펌웨어와 드라이버가 정합니다.** Type 3는 메모리로 쓰려고 만든 카드라서 커널에 그 길이 준비돼 있다는 점이 다릅니다.

| 유형 | 서버에 보이는 모습 | 정하는 쪽 |
|---|---|---|
| Type 1 | 메모리로 보이지 않음 | 해당 없음 |
| Type 2 | 드라이버만 쓰는 범위이거나 NUMA 노드 | 제조사 드라이버, 펌웨어 |
| Type 3, `system-ram` | 크기가 있는 NUMA 노드. `malloc()`이 받을 수 있음 | 커널 |
| Type 3, `devdax` | `/dev/daxX.Y`. 프로그램이 직접 열어 씀 | 프로그램 |

## 커널이 메모리로 받아들이는 길

Linux에서 카드의 메모리가 RAM이 되는 길은 둘입니다.

첫째는 펌웨어가 미리 만들어 두는 길입니다. BIOS가 부팅 전에 카드의 주소를 정하고 메모리 목록에 올립니다. 목록에 일반 메모리로 적으면 커널은 DDR과 똑같이 받아들입니다. 특수 용도라는 표시(`EFI_MEMORY_SP`)를 붙이면 x86 커널은 이 범위를 따로 떼어 `Soft Reserved`로 남겨 둡니다([`efi.c:133-146`](https://github.com/torvalds/linux/blob/v6.12/arch/x86/platform/efi/efi.c#L133-L146)). 커널을 `CONFIG_EFI_SOFT_RESERVE` 없이 빌드했거나 부팅 인자에 `efi=nosoftreserve`가 있으면 표시를 무시하고 일반 메모리로 받아들입니다([`Kconfig:29-48`](https://github.com/torvalds/linux/blob/v6.12/drivers/firmware/efi/Kconfig#L29-L48)). 커널은 이 목록만 보므로 카드가 어떤 유형인지는 따지지 않습니다. 그래서 Type 2의 메모리도 이 길로는 RAM이 될 수 있습니다.

둘째는 커널의 CXL 드라이버가 부팅 뒤에 만드는 길입니다. 단계마다 확인할 명령이 있습니다.

| 단계 | 하는 일 | 확인 |
|---|---|---|
| 1. 카드를 알아봄 | `cxl_pci` 드라이버가 붙음 | `cxl list -M` |
| 2. 주소를 정함 | 카드의 메모리에 CPU가 쓸 주소 범위를 준 region을 만듦 | `cxl list -R` |
| 3. 장치로 내놓음 | 프로그램이 직접 열거나 커널에 넘길 수 있는 장치 `/dev/daxX.Y`가 생김 | `daxctl list` |
| 4. 커널이 받음 | `system-ram`으로 바꾸고 online | `numactl --hardware` |

v6.12에서 Type 2가 이 길로 오지 못하는 이유는 첫 단계에 있습니다. `cxl_pci`는 PCI 클래스 코드가 `0x0502`인 카드에만 붙습니다. 코드의 주석대로 Type 3 메모리 장치의 클래스입니다([`pci.c:954-958`](https://github.com/torvalds/linux/blob/v6.12/drivers/cxl/pci.c#L954-L958)). 다른 클래스를 쓰는 가속기나 네트워크 카드는 제조사의 드라이버가 맡습니다. v6.12의 [기능 성숙도 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/driver-api/cxl/maturity-map.rst)는 Type 2 메모리를 찾아 등록하는 기능을 0점, 곧 그 버전에 없는 기능으로 표시합니다. v7.3에서는 앞의 네트워크 카드처럼 제조사 드라이버가 등록을 직접 요청하고 region까지 갈 수 있습니다. 대신 3단계에서 멈춥니다. 드라이버가 가져간 region으로는 dax 장치를 만들지 않습니다.

Type 3라도 네 단계를 다 지나야 합니다. [Ch 9](/blog/embedded/hardware/hbm/chapter09-cxl-mem)의 Arm 게스트에서는 Type 3 카드가 1단계를 지났지만 2단계에서 멈췄습니다. 그때 `numactl`은 이렇게 나왔습니다.

```text
# numactl --hardware
available: 2 nodes (0-1)
...
node 1 cpus:
node 1 size: 0 MB
node 1 free: 0 MB
```

노드 1이 보이지만 크기가 0입니다. 앞에서 본 GH200의 CDMM 모드도 크기가 0인 노드를 남깁니다. 하나는 설정이 중간에 멈춘 것이고 다른 하나는 의도한 것인데, 겉모습은 같습니다. **노드가 있는지가 아니라 크기를 보고, 0이면 누가 그 메모리를 맡았는지 확인합니다.**

## Type 2의 메모리는 CPU에게 얼마나 먼가

RAM으로 만들 수 있다고 해도 남는 질문이 있습니다. 가속기의 HBM은 빠르니까 서버 메모리로도 빠를까요?

HBM3 스택 하나의 대역폭은 819 GB/s입니다([Ch 3](/blog/embedded/hardware/hbm/chapter03-hbm-generations)). 이것은 가속기가 자기 메모리를 읽을 때의 값입니다. CPU는 링크를 건너야 하고, 32 GT/s x16 링크의 원시 전송률은 한 방향 64 GB/s입니다. 가속기가 만든 결과 4 GB를 읽는 시간을 두 경로로 계산하면 이렇습니다.

| 읽는 쪽 | 상한 | 4 GB를 읽는 최소 시간(계산) |
|---|---:|---:|
| 가속기 | 819 GB/s | 4.9 ms |
| 링크 건너의 CPU | 64 GB/s | 62.5 ms |

`819 ÷ 64 ≈ 13`배입니다. 스택이 여러 개면 차이는 더 벌어집니다. CPU에게 이 메모리는 HBM이 아니라 링크 너머의 메모리입니다.

일관성을 맞추는 비용도 있습니다. Type 2에서는 CPU와 가속기가 같은 메모리를 캐시할 수 있어서 둘을 맞춰야 합니다. [Ch 10](/blog/embedded/hardware/hbm/chapter10-cxl-mem-protocol)에서 본 Device Bias는 가속기가 서버에 묻지 않고 자기 메모리를 읽는 상태입니다. [Synopsys의 해설](https://www.synopsys.com/articles/compute-express-link-standard.html)에 따르면 이때 CPU도 접근할 수 있지만 성능이 떨어지고, 가속기가 계산하는 동안 주로 이 상태를 씁니다. 상태를 언제 바꾸는 편이 이득인지는 [CXL 일관성 모델](/blog/embedded/hardware/cxl/chapter03-coherency-model)에서 메시지 수를 세어 비교합니다.

그러니 가속기의 메모리에 일반 프로그램의 데이터가 섞이면 양쪽이 손해를 봅니다. CPU는 링크 너머를 읽어야 하고, 가속기는 자기가 쓸 용량과 대역폭을 빼앗깁니다. Type 2에서 CXL.mem이 쓸모 있는 곳은 따로 있습니다. 가속기에 입력을 넣고 결과를 꺼낼 때, 통째로 복사하지 않고 필요한 부분만 load와 store로 읽고 쓰는 것입니다([커널 문서](https://github.com/torvalds/linux/blob/v7.3/Documentation/driver-api/cxl/devices/device-types.rst)의 Type-2 절).

## 무엇을 사고, 무엇을 물어볼까

모자란 것이 무엇인지부터 정합니다.

| 상황 | 볼 카드 | 사기 전에 물어볼 것 |
|---|---|---|
| 서버 메모리가 모자람 | Type 3 | 용량, 링크 폭, 지연 측정값, 서버 BIOS와 커널의 지원 여부 |
| CPU와 가속기가 작은 데이터를 자주 주고받음 | Type 2 | CXL.mem으로 여는 용량, 드라이버가 그 메모리를 내놓는 방식 |
| 카드가 서버 메모리의 같은 곳을 되풀이해 읽고 씀 | Type 1 | 카드의 캐시 크기, 서버가 추적할 수 있는 양 |
| GPU의 HBM이 모자람 | 유형으로 풀리지 않음 | [Ch 8](/blog/embedded/hardware/hbm/chapter08-npu-gpu-usage)의 계산부터. Type 3가 늘리는 것은 서버 메모리 |

둘째 줄에서 여는 용량을 묻는 이유는 카드에 적힌 용량과 다를 수 있기 때문입니다. 앞의 네트워크 카드 드라이버가 여는 양은 256 MB로 고정돼 있습니다.

Type 3를 샀더라도 DIMM을 더한 것과 같지는 않습니다. 지연이 길고 대역폭도 링크에 묶입니다. 어떤 데이터를 보낼지는 [Ch 9](/blog/embedded/hardware/hbm/chapter09-cxl-mem)의 먼 읽기 비율로 정합니다.

## 꽂았는데 메모리가 늘지 않을 때

먼저 `free -h`의 전체 용량이 DDR의 합보다 카드 용량만큼 큰지 봅니다. 크다면 BIOS가 부팅할 때 일반 메모리로 올린 것이므로 아래 순서는 필요 없습니다. 늘지 않았다면 위에서부터 차례로 보고, 처음 걸리는 줄에서 원인을 찾습니다.

```bash
lspci -nn -d ::0502              # CXL memory devices only
sudo grep -i "soft reserved" /proc/iomem
cxl list -M -R                   # memdevs and regions
daxctl list                      # devdax or system-ram
numactl --hardware               # look at the size, not the node
```

| 보이는 것 | 뜻 | 다음에 할 일 |
|---|---|---|
| `lspci`에 카드가 없음 | 메모리 장치 클래스가 아니거나 카드를 찾지 못함 | `-d` 없이 다시 봄. 카드가 있으면 제조사 드라이버 문서에서 메모리를 내놓는 방식을 찾음 |
| `cxl list -M`이 비어 있음 | CXL 드라이버가 붙지 않음 | `dmesg`와 BIOS의 CXL 설정 확인 |
| `Soft Reserved`는 있고 region이 없음 | 펌웨어가 메모리를 떼어 두었는데 CXL 드라이버가 이어받지 못한 것으로 추정 | region을 새로 만들기 전에 `dmesg`의 CXL 오류와 BIOS 설정부터 확인 |
| memdev는 있고 `Soft Reserved`도 region도 없음 | 주소가 정해지지 않음 | [Ch 9](/blog/embedded/hardware/hbm/chapter09-cxl-mem)의 `cxl create-region` |
| region은 있고 dax 장치가 없음 | 제조사 드라이버가 region을 가져감 | 그 드라이버의 문서에서 메모리의 용도를 확인 |
| `daxctl`의 mode가 `devdax` | 프로그램이 직접 열어 쓰는 방식 | 일반 RAM으로 쓰려면 `daxctl reconfigure-device --mode=system-ram dax0.0`. `dax0.0`은 `daxctl list`에 나온 이름으로 바꿈 |
| 노드 크기가 0 | online 되지 않았거나 드라이버가 맡음 | 위 단계로 돌아가 누가 맡았는지 확인 |

> ⚠️ `daxctl reconfigure-device`는 그 장치에 있던 데이터를 지웁니다. `/dev/daxX.Y`를 쓰는 프로그램이 없는지 확인한 뒤에 실행합니다.

## 정리

- CXL.mem이 있으면 CPU가 카드의 메모리를 읽을 수 있습니다. 그 메모리를 `malloc()`이 나눠 주는지는 별개입니다.
- Type 1은 카드가 서버의 메모리를 캐시하는 유형이라 용량이 늘지 않습니다.
- Type 2의 메모리는 드라이버가 혼자 쓸 수도, 펌웨어가 RAM으로 올릴 수도 있습니다. 카드 용량을 서버 용량에 미리 더하지 않습니다.
- Type 3는 커널에 RAM이 되는 길이 있지만, region과 online까지 끝나야 용량이 늡니다.
- 가속기의 HBM도 CPU에게는 링크 너머의 메모리입니다.

## 다음 편

[Ch 12: 메모리 풀링과 데이터센터 토폴로지](/blog/embedded/hardware/hbm/chapter12-cxl-pooling-fabric)에서는 카드를 서버 한 대에 꽂지 않고 여러 서버가 나눠 쓸 때, 메모리를 얼마나 덜 사도 되는지 계산합니다.

## 관련 항목

- [Ch 9: CXL.mem 분석](/blog/embedded/hardware/hbm/chapter09-cxl-mem) — Type 3 카드가 NUMA 노드가 되는 과정을 QEMU에서 실행
- [Ch 10: CXL.mem 프로토콜 분해](/blog/embedded/hardware/hbm/chapter10-cxl-mem-protocol) — 링크 너머를 읽을 때 걸리는 시간
- [CXL 4.0 Internals Ch 2: System Architecture](/blog/embedded/hardware/cxl/chapter02-system-architecture) — 여러 서버가 나눠 쓰는 카드의 분류와 커널의 `target_type`
- [CXL 4.0 Internals Ch 11: Linux 드라이버](/blog/embedded/hardware/cxl/chapter11-linux-driver) — 카드를 찾아 region을 만드는 코드의 순서
