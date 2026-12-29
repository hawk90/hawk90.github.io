---
title: "Ch 11: DMA·IOMMU — Coherent·Streaming·ATS·PRI·PASID·IOMMUFD"
slug: "embedded/hardware/pcie/chapter11-linux-dma"
date: 2026-05-19T09:11:00
description: "Linux DMA API — coherent·streaming·scatter-gather·IOMMU mapping·ATS·PRI·PASID·SVM·IOMMUFD."
series: "PCIe Deep Dive"
seriesOrder: 11
tags: [pcie, dma, iommu, ats, pasid, iommufd, svm]
draft: false
topics: ["embedded", "embedded/hardware"]
---

## 주소와 소유권부터 구분하기

CPU가 쓰는 포인터와 장치에 넘기는 DMA 주소는 다른 값입니다. CPU virtual address, host physical address, 장치가 보는 `dma_addr_t`가 따로 있고, 변환 domain을 쓰면 셋째가 IOVA가 됩니다. IOMMU가 있어도 identity·bypass 경로를 쓸 수 있고, host bridge의 주소 변환도 있으므로 DMA 주소를 CPU 물리 주소와 같다고 가정하지 않습니다. 이 장은 [Ch 10](/blog/embedded/hardware/pcie/chapter10-linux-basics)의 `edu` 드라이버로 실제 DMA를 돌려 세 주소가 어떻게 다른지, IOMMU가 무엇을 바꾸고 막는지 시리즈 VM(QEMU 11.1.3 virt + SMMUv3, Debian 13, 커널 6.12.116)에서 확인합니다. 아래의 재검증은 같은 topology의 6.12.118 게스트와 전용 `dma_review` 드라이버로 수행했습니다.

API 계약의 기준은 [Linux v6.12 DMA API HOWTO](https://github.com/torvalds/linux/blob/adc218676eef25575469234709c2d87185ca223a/Documentation/core-api/dma-api-howto.rst)입니다.

## 실험 — edu로 4 KiB를 왕복시키기

QEMU `edu` 장치는 내부에 4 KiB buffer(장치 주소 0x40000)를 두고, DMA source·destination·count 레지스터와 command 레지스터로 RAM과 이 buffer 사이를 복사합니다(QEMU 11.1.3 `docs/specs/edu.rst`). 기본 DMA 주소 폭은 28비트(256 MiB)입니다. 실험 드라이버는 `dma_alloc_coherent()`로 4 KiB 두 개를 받아, 하나에 0x00~0xff 패턴을 채우고 RAM → EDU → RAM으로 보낸 뒤 비교합니다.

```c
	src = dma_alloc_coherent(&pdev->dev, 4096, &a, GFP_KERNEL);
	dst = dma_alloc_coherent(&pdev->dev, 4096, &b, GFP_KERNEL);
	for (i = 0; i < 4096; i++)
		src[i] = i & 0xff;
	edu_dma(pdev, edu, a, EDU_BUF, 4096, 0);              /* RAM -> EDU */
	edu_dma(pdev, edu, EDU_BUF, b, 4096, EDU_DMA_TO_RAM); /* EDU -> RAM */
```

(`edu_demo.c` 발췌. `edu_dma()`는 레지스터 넷을 쓰고 START 비트가 내려갈 때까지 기다립니다.)

```text
edu_demo 0000:06:00.0: step 3 dma mask 28 bits ok
edu_demo 0000:06:00.0: RAM->EDU done, irq status 0x100
edu_demo 0000:06:00.0: EDU->RAM done, irq status 0x100
edu_demo 0000:06:00.0: compare: 0 of 4096 bytes differ
```

장치에 넘긴 DMA 주소는 0xffff000으로 256 MiB 아래였고, 왕복한 4096바이트가 하나도 다르지 않았습니다. 이 VM의 RAM은 1 GiB부터 시작하지만 변환 domain이 장치의 28비트 mask 아래에 IOVA를 배치했습니다. CPU 포인터를 숫자로 변환하는 대신 DMA API의 반환값과 SMMU trace로 주소 경로를 확인합니다. irq status 0x100은 `edu.rst`의 "raise interrupt 0x100 after finishing the DMA" 값입니다.

## Identity domain에서는 같은 장치가 probe부터 실패

같은 장치의 IOMMU group을 identity domain으로 바꾸면 이 VM에서는 IOVA 재배치 없이 RAM의 높은 주소에 접근해야 합니다. IOMMU 하드웨어를 제거한 실험은 아닙니다. 드라이버를 떼고 sysfs로 group type을 바꾼 뒤 다시 올렸습니다. 아래 group 6은 이 실행의 관측값이며, 재실행할 때는 해당 장치의 `iommu_group` symlink에서 번호를 구합니다.

```bash
rmmod edu_demo
echo identity > /sys/kernel/iommu_groups/6/type
insmod /root/edu/edu_demo.ko dma_test=1
```

```text
rc=0 type=identity
insmod rc=0
edu_demo 0000:06:00.0: probe: matched 1234:11e8
edu_demo 0000:06:00.0: probe with driver edu_demo failed with error -5
40000000-13c65ffff : System RAM
```

probe가 -5(`-EIO`)로 실패했습니다. Linux v6.12 `dma_set_mask()`(`kernel/dma/mapping.c:865-881`)는 `dma_supported()`가 거짓이면 `-EIO`를 돌려줍니다. 이 VM의 RAM은 0x40000000(1 GiB)부터 시작하므로 28비트 mask로는 RAM의 어느 바이트에도 직접 닿을 수 없습니다. 변환 domain에서는 같은 mask 아래에 IOVA를 배치할 수 있었지만, 이 VM의 identity domain에서는 지원 가능한 DMA 주소 범위를 만들지 못했습니다. 실험 뒤 group type을 `DMA`로 되돌리고 드라이버가 다시 붙는 것을 확인했습니다.

실험에 사용한 Debian 커널은 `CONFIG_SWIOTLB=y`이지만, 이 경우처럼 mask가 RAM 전체보다 아래를 가리키면 bounce buffer로도 해결되지 않았습니다.

## IOMMU가 막는 모습 — 매핑하지 않은 IOVA

이번 실행에서 매핑되지 않은 IOVA 0x0abc0000을 DMA source로 넣었습니다. 주소 상수 자체가 미매핑을 보장하지는 않으므로, 해당 주소의 translation fault와 변환 성공 기록 부재를 trace로 확인했습니다. 게스트 쪽 결과입니다.

```text
edu_demo 0000:06:00.0: bad DMA: source IOVA 0x0abc0000 was never mapped
edu_demo 0000:06:00.0: bad DMA finished, irq status 0x0
```

RUN 비트가 내려간 것만으로 요청한 데이터의 전송 성공을 판단할 수 없습니다. EDU는 DMA 명령의 IRQ 요청 비트가 켜져 있을 때 완료 IRQ를 올리므로, 앞 실험의 status 0x100과 이 실험의 0도 요청 모드와 함께 해석해야 합니다. 무슨 일이 있었는지는 QEMU monitor에서 `trace-event smmuv3_* on`, `trace-event smmu_* on`으로 켠 trace에 남았습니다.

```text
smmu_iotlb_lookup_miss IOTLB cache MISS asid=7 vmid=0 addr=0xabc0000 hit=8 miss=2052 hit rate=0
smmu_ptw_level stage=1 level=0 iova=0xabc0000 subpage_sz=0x8000000000 baseaddr=0x100c8a000 offset=0 => pte=0x100c8c003
smmu_ptw_level stage=1 level=1 iova=0xabc0000 subpage_sz=0x40000000 baseaddr=0x100c8c000 offset=0 => pte=0x106388003
smmu_ptw_level stage=1 level=2 iova=0xabc0000 subpage_sz=0x200000 baseaddr=0x106388000 offset=85 => pte=0x0
smmuv3_propagate_event SMMU_EVT_F_TRANSLATION sid=0x600
```

SMMU가 stage 1 page table을 level 0→1→2로 내려가다 level 2 entry가 0인 것을 보고 translation fault를 냈습니다. 이 VM에서 SID 0x600은 BDF 06:00.0입니다. 최초 6.12.116 실험에서는 이 fault가 1024번 반복됐고, 같은 trace에서 0x0abc0000대 주소의 `smmuv3_translate_success`는 한 번도 없었습니다. IOMMU가 매핑하지 않은 주소로의 DMA를 막은 것입니다.

같은 trace에는 정상 변환의 예도 있습니다. `smmuv3_translate_success ... sid=0x300 iova=0xfffff040 translated=0x8020040`는 igb(03:00.0)의 MSI 쓰기가 IOVA 0xfffff040에서 GICv2m doorbell 0x08020040으로 바뀐 기록입니다. [Ch 5](/blog/embedded/hardware/pcie/chapter05-interrupts)에서 MSI-X table에 IOVA가 들어 있던 이유가 여기서 직접 보입니다.

한 가지는 설명하지 못했습니다. QEMU trace에는 event queue 인터럽트 발생(`smmuv3_trigger_irq irq=0`)이 1024번 찍혔지만, 게스트의 `/proc/interrupts`에서 `arm-smmu-v3-evtq` 카운트는 실험 전후 344로 같았고 `arm-smmu-v3 ... event 0x10 received` 로그도 없었습니다. Linux v6.12 `arm_smmu_evtq_thread()`(`drivers/iommu/arm/arm-smmu-v3/arm-smmu-v3.c:1820-`)는 stall이 아닌 translation fault를 rate limit 안에서 로그로 남기게 되어 있으므로, 이 VM에서 event가 커널까지 전달되지 않은 원인은 확인하지 못했습니다. QEMU 11.2.0과 커널 6.12.122로 같은 구성을 부팅하면 SMMU event가 `dmesg`에 기록됩니다([Ch 13](/blog/embedded/hardware/pcie/chapter13-virtualization-2)). 앞의 결과는 QEMU 11.1.3에서 본 것입니다. 실제 시스템에서 IOMMU fault를 찾을 때 게스트 로그가 비어 있다는 사실만으로 fault가 없었다고 판단하면 안 된다는 예로 남깁니다.

## BAR 매핑과 DMA 매핑은 반대쪽 접근을 준비한다

[Ch 4](/blog/embedded/hardware/pcie/chapter04-bar-mmio)의 BAR 매핑은 **CPU가 장치 register에 접근할 경로**이고, 이 장의 DMA 매핑은 **장치가 host buffer에 접근할 경로**입니다. 둘 다 주소를 다루지만 반환값을 서로 바꿔 쓸 수 없습니다. 앞에서 연결한 같은 장치를 기준으로 다음 세 값을 구분합니다.

| 값 | 누가 사용하는가 | 용도 |
|------|------|------|
| `pci_iomap()`이 반환한 `__iomem` 포인터 | CPU의 MMIO accessor | 장치가 정의한 register·doorbell 접근 |
| host buffer의 CPU 포인터 | CPU | 전송 data 준비·완료 data 처리 |
| DMA API가 반환한 `dma_addr_t` | 장치 | descriptor 등 장치 protocol에 따라 host buffer 주소 전달 |

Streaming 전송에서 CPU가 data를 준비하고 mapping에 성공하면, driver는 반환된 DMA 주소를 장치가 정한 방식으로 전달합니다. Descriptor·doorbell을 알리는 순서는 장치 protocol과 ordering 계약을 따릅니다. 그 뒤 완료 IRQ나 polling 결과를 확인하고, CPU가 buffer를 다시 사용하기 전에 unmap 또는 해당 sync를 수행합니다. [Ch 5](/blog/embedded/hardware/pcie/chapter05-interrupts)의 IRQ 할당 성공은 이 전송 완료 자체를 증명하지 않습니다.

이 주소 구분은 [DMA HOWTO의 CPU virtual·physical·bus address 설명](https://github.com/torvalds/linux/blob/adc218676eef25575469234709c2d87185ca223a/Documentation/core-api/dma-api-howto.rst)을 따릅니다. 특정 장치의 register offset이나 descriptor 형식을 가정하지 않으므로, 이 순서를 그대로 복사해 동작하는 driver로 사용하지 않습니다.

## Coherent와 Streaming DMA

위 실험은 coherent DMA입니다. DMA API HOWTO의 두 모델과 실패 확인 방법을 정리합니다.

| 모델 | 성공·실패 확인 | 수명과 해제 |
|------|------|------|
| `dma_alloc_coherent()` | CPU 포인터 NULL 검사. 받은 `dma_addr_t`를 장치에 전달 | DMA가 끝난 뒤 같은 장치·크기·주소로 `dma_free_coherent()` |
| `dma_map_single()` | `dma_mapping_error()` 검사 (HOWTO 529-542행) | 완료 확인 뒤 같은 크기·방향으로 unmap |
| `dma_map_sg()` | 반환 count가 0이면 실패 (HOWTO 600-604행) | 아래 SG 규칙 참고 |

Coherent는 cache 가시성의 계약이며 CPU store 순서까지 보장하지 않습니다. DMA HOWTO의 descriptor 예는 주소 store와 valid store 사이에 `wmb()`를 둡니다. 실제 장치에서는 descriptor 소유권·barrier·MMIO doorbell의 계약을 함께 따라야 합니다. EDU 실험의 `writeq()` 순서와 마지막 START 쓰기는 EDU register protocol을 시험한 것이며, host 메모리의 descriptor ordering을 검증한 것은 아닙니다.

### Streaming 방향은 장치 기준

streaming DMA의 방향은 장치가 메모리를 읽는지 쓰는지로 정합니다. 화물 인도장에 비유하면, 장치가 짐을 싣는 동안 CPU가 같은 짐을 바꾸면 안 되고, 다 실은 뒤에 소유권을 넘겨받아야 합니다.

| 방향 | 장치 접근 | CPU가 다시 접근할 때 |
|------|------|------|
| `DMA_TO_DEVICE` | 메모리를 읽음 | 장치 사용이 끝난 뒤 |
| `DMA_FROM_DEVICE` | 메모리에 씀 | 완료 확인 뒤 unmap 또는 `dma_sync_single_for_cpu()` |
| `DMA_BIDIRECTIONAL` | 읽고 씀 | 같은 mapping에서 CPU·device sync를 번갈아 |

### Scatter-gather의 두 개수

DMA API HOWTO(600-621행)는 `dma_map_sg()`가 연속된 entry를 합칠 수 있어 반환 count가 `nents`보다 작을 수 있다고 적습니다. 장치에는 count개의 segment를 `sg_dma_address()`·`sg_dma_len()`으로 알리고, unmap에는 처음 넘긴 `nents`를 그대로 넘겨야 합니다. 문서는 이 부분을 "should _NOT_ be the 'count' value"라고 강조합니다. sync 함수도 같은 규칙입니다(657행).

mapping이 성공했다는 것은 DMA가 끝났다는 뜻이 아닙니다. HOWTO도 unmap 앞에 "make sure DMA activity has already finished"를 반복합니다. 장치가 아직 쓰고 있는 메모리를 풀면, 위 bad DMA 실험과 반대로 IOMMU 매핑이 이미 다른 용도로 바뀐 주소에 장치가 쓰게 됩니다.

### EDU의 세 mapping 경로를 다시 실행하기

6.12.118 게스트에서 전용 드라이버를 빌드하고 coherent·streaming은 각각 4096바이트, SG는 8192바이트를 왕복시켜 전체 내용을 비교했습니다. 입력 패턴은 `i % 251`이고, streaming은 map 오류를 검사한 뒤 완료 후 unmap하고 CPU가 비교했습니다. SG 입력은 source·destination 각각 4096바이트 두 항목이었고, 둘 다 반환 segment 하나로 합쳐졌습니다. 장치에는 반환 길이를 따라 두 번 전송하고, unmap에는 원래 `nents=2`를 넘겼습니다.

```text
PCIE_DMA_PASS mode=0 bytes=4096
PCIE_DMA_PASS mode=1 bytes=4096
PCIE_DMA_PASS mode=2 bytes=8192 input_nents=2 src_mapped=1 dst_mapped=1
PCIE_DMA_UNMAPPED_RUN_DONE address=0abc0000
PCIE_DMA_PASS mode=3 bytes=4096
PCIE_DMA_MASK_FAIL rc=-5
```

로그는 주소 필드를 생략한 발췌입니다. Mode 3은 미매핑 주소를 EDU 내부 buffer로 읽은 뒤 정상 전송을 다시 수행해 데이터를 복원·비교했습니다. QEMU SMMU trace에서 EDU의 SID 0x600 translation fault와 정상 주소의 변환 성공을 따로 확인했습니다. 이 driver는 IRQ를 요청하지 않고 RUN을 polling하므로, 이 결과를 ISR 검증으로 세지 않습니다. Identity 전환 때는 `insmod`가 0이어도 probe가 실패해 driver symlink가 없었고, 원래 domain을 복원한 뒤에는 다시 붙고 전송이 성공했습니다.

이 왕복 시험은 이 장치·domain의 mapping과 데이터 경로를 확인합니다. 다른 장치로부터의 모든 접근 격리나 실제 비일관 cache 환경의 유지보수까지 검증한 것은 아닙니다. `dma_alloc_coherent()`의 CPU 포인터에 임의로 `virt_to_phys()`를 적용하는 방식도 일반적인 DMA 주소 확인법이 아닙니다. 장치에는 API가 돌려준 `dma_addr_t`를 전달합니다.

### 완료와 data를 함께 확인한 예

[Ch 10의 QEMU NVMe 실험](/blog/embedded/hardware/pcie/chapter10-linux-basics#dma-해제와-명령-완료를-trace로-대조하기)에서는 16 KiB를 전용 가상 namespace에 쓰고 direct I/O로 다시 읽어 `cmp`가 성공했습니다. 같은 구간에서 `nvme_unmap_data` 호출과 `nvme_complete_rq status=0`도 관찰했습니다. API 계약 설명만으로 끝내지 않고, driver의 완료·해제 경로와 실제 buffer 내용이 일치하는지를 따로 확인한 것입니다.

이 trace는 DMA 주소 값·IOMMU page table이나 cache 유지보수 자체를 관찰한 결과는 아닙니다. 또한 이 실험의 NVMe PCI transport 경로를 모든 장치가 같은 mapping 함수·완료 순서로 구현한다는 예로 쓰지 않습니다. 장치별 descriptor protocol과 DMA API 계약을 기준으로 시험 범위를 정합니다.

## DMA mask와 bounce buffer

드라이버는 장치가 실제로 지원하는 주소 폭을 `dma_set_mask_and_coherent()`로 선언하고 반환값을 검사합니다. sysfs `dma_mask_bits`가 그 결과입니다. 시리즈 VM에서 `edu`는 28, NVMe는 64였습니다. 64-bit CPU나 64-bit BAR가 있다고 장치의 DMA 엔진도 64비트인 것은 아닙니다. `edu`가 그 예입니다.

## IOMMU와 Group

[Linux v6.12 VFIO 문서](https://github.com/torvalds/linux/blob/adc218676eef25575469234709c2d87185ca223a/Documentation/driver-api/vfio.rst)(55-71행)는 IOMMU group을 "a set of devices which is isolatable from all other devices in the system"이라고 정의하고, ACS가 없는 bridge나 PCIe-to-PCI bridge 때문에 격리 단위가 커질 수 있다고 설명합니다. 시리즈 VM의 group이 그 예입니다.

```text
group 6 type=DMA devs=0000:05:00.0 0000:06:00.0 
group 7 type=DMA devs=0000:05:01.0 0000:07:00.0 
group 10 type=DMA devs=0000:01:00.0 
group 12 type=DMA devs=0000:03:00.0 
```

root port 아래의 NVMe(group 10)와 igb(group 12)는 혼자 group을 가집니다. QEMU root port에는 ACS Capability가 있습니다([Ch 1](/blog/embedded/hardware/pcie/chapter01-fundamentals)의 `[148 v1] Access Control Services`). 반면 XIO3130 switch의 downstream port에는 ACS가 없어서, 그 아래 장치는 downstream port와 같은 group에 묶였습니다. 그래서 `edu`를 VFIO로 넘길 때는 group 6의 다른 구성원도 확인합니다. 여기서는 `pcieport`뿐이고, 이 드라이버는 그대로 두어도 막지 않습니다. NIC나 디스크 드라이버가 붙은 장치였다면 그것도 host에서 떼야 합니다. [Ch 12](/blog/embedded/hardware/pcie/chapter12-virtualization-1)에서 다룹니다.

Group 번호와 구성은 열거 결과이므로 고정 식별자로 쓰지 않습니다. Linux v6.12의 `iommu_group_store_type()`은 `identity`·`DMA`·`DMA-FQ`·`auto` 요청을 처리합니다. 일반적인 domain 교체는 `CAP_SYS_ADMIN`·`CAP_SYS_RAWIO`와 group 전체의 owner 조건을 검사합니다. 대상 endpoint만 unbind했다고 다른 구성원의 DMA ownership까지 해제된 것은 아닙니다. 이번 group의 pcieport는 `driver_managed_dma` 드라이버였고, EDU를 뗀 상태에서 전환한 뒤 원래 type을 복원했습니다. DMA→DMA-FQ의 특수 처리와도 구분합니다.

## ATS·PRI·PASID와 SVA

세 Extended Capability의 ID는 Linux v6.12 `pci_regs.h`에서 ATS 0x0F, PRI 0x13, PASID 0x1B입니다. PASID 폭은 PASID Capability 레지스터의 `PCI_PASID_CAP_WIDTH`(0x1f00, 5비트 필드, 940행)에 있습니다.

| 기능 | 이름이 말하는 역할 | 시리즈 VM |
|------|------|------|
| ATS | 장치가 주소 변환 결과를 요청·보관 | virtio-net(07:00.0) `ATSCap` 있음, `ATSCtl: Enable-` |
| PRI | 장치가 page를 요청 | 장치 없음 |
| PASID | 요청마다 address space를 구분 | 장치 없음 |

장치가 process 주소 공간을 그대로 쓰는 SVA는 IOMMU 드라이버 지원이 필요합니다. 사용한 Debian 13 arm64 커널(6.12.118)은 `# CONFIG_ARM_SMMU_V3_SVA is not set`이라서, 이 커널에서는 SMMUv3로 SVA를 쓸 수 없습니다. virtio-net의 ATS가 꺼져 있는 것도 capability가 있다는 사실과 OS가 그 기능을 켰다는 사실이 다르다는 예입니다.

## IOMMUFD와 userspace

IOMMUFD는 `/dev/iommu`로 I/O 주소 공간(IOAS)과 hardware page table(HWPT) 객체를 userspace에 주는 인터페이스입니다([Linux v6.12 IOMMUFD 문서](https://github.com/torvalds/linux/blob/adc218676eef25575469234709c2d87185ca223a/Documentation/userspace-api/iommufd.rst)). 사용한 Debian 13 arm64 커널(6.12.118)은 `# CONFIG_IOMMUFD is not set`이고, 실제로 `/dev/iommu`가 없습니다(`ls: cannot access '/dev/iommu'`). VFIO는 group 방식의 `/dev/vfio/vfio`만 있습니다. 이 VM에서 IOMMUFD는 실행하지 않았습니다. 배포판 커널이라도 이 기능이 켜져 있는지부터 확인해야 하는 이유입니다.

## 정리

- 변환 domain에서 EDU의 28비트 DMA 주소로 coherent·streaming 4 KiB와 SG 8 KiB 왕복의 전체 데이터가 일치했습니다.
- IOMMU를 identity로 바꾸자 28비트 DMA mask가 RAM(0x40000000부터)에 닿지 못해 `dma_set_mask()`가 `-EIO`를 냈습니다.
- 매핑하지 않은 IOVA로의 DMA는 SMMU translation fault 1024번으로 막혔지만, QEMU 11.1.3에서는 게스트 로그에 SMMU event가 나오지 않았습니다.
- SG는 장치에 반환 count개, unmap·sync에는 원래 `nents`를 씁니다.
- ACS가 없는 switch port 아래 장치는 port와 같은 IOMMU group에 묶였습니다.
- 사용한 6.12.118 커널은 SMMUv3 SVA와 IOMMUFD가 꺼져 있습니다. 배포판 전체의 기본값으로 일반화하지 않습니다.

## 다음 편

[Ch 12: Virtualization I — Pass-through·SR-IOV·VFIO](/blog/embedded/hardware/pcie/chapter12-virtualization-1)에서 IOMMU group 단위로 장치를 VFIO에 넘기고 SR-IOV VF를 다룹니다.

## 관련 항목

- [Ch 4: BAR & MMIO](/blog/embedded/hardware/pcie/chapter04-bar-mmio) — SR-IOV VF BAR
- [Ch 5: Interrupts](/blog/embedded/hardware/pcie/chapter05-interrupts) — MSI doorbell도 IOVA로 매핑되는 모습
- [Ch 10: Linux PCI Basics](/blog/embedded/hardware/pcie/chapter10-linux-basics) — `edu_demo` 드라이버
- [Ch 12: Virtualization I](/blog/embedded/hardware/pcie/chapter12-virtualization-1)
- [Ch 13: Virtualization II](/blog/embedded/hardware/pcie/chapter13-virtualization-2) — vIOMMU·S-IOV·IDE/TDISP
- [Driver + RTL Co-simulation](/blog/tools/emulation/driver-cosim/chapter08-end-to-end) — DMA descriptor ring을 silicon 전에 RTL과 돌려 보는 흐름

## 시리즈 자료 출처 안내

이 글의 소스 인용은 Linux v6.12와 QEMU 11.1.3 기준이고, 실험은 Ch 1의 시리즈 VM에서 [Ch 10](/blog/embedded/hardware/pcie/chapter10-linux-basics)의 실험 드라이버로 했습니다. 자료 정책은 [Ch 1 footer](/blog/embedded/hardware/pcie/chapter01-fundamentals#시리즈-자료-출처-안내)에 있습니다.
