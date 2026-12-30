---
title: "DMA-Friendly Allocator — dma_alloc_coherent·IOMMU·Pool"
slug: "embedded/modern-recipes/part8-04-dma-allocator"
date: 2026-04-17T09:03:00
description: "DMA 버퍼를 어디서 얻고 누가 언제 만져도 되는지를 QEMU의 Linux v6.12 모듈과 Cortex-M7 버퍼 pool로 직접 실행해 확인하고, coherent·streaming·dma_pool·CMA·MPU 영역을 고르는 기준을 정리합니다."
series: "Modern Embedded Recipes"
seriesOrder: 92
tags: [recipes, dma, allocator, iommu, coherent]
topics: ["embedded"]
---

## 한 줄 요약

> **DMA 버퍼에는 정할 것이 두 가지 있습니다. 장치가 닿을 수 있는 메모리를 어디서 얻을지, 그리고 지금 CPU와 장치 중 누가 그 버퍼를 만져도 되는지입니다.** Linux에서는 DMA API가, MCU에서는 링커 영역과 소유권 상태가 이 두 가지를 맡습니다.

## 어떤 상황에서 쓰나

센서 데이터를 `kmalloc()`으로 받은 버퍼에 담아 장치로 보내는 드라이버를 만들었다고 합시다. 개발 보드에서는 잘 되는데, RAM이 더 큰 제품에 올리자 장치가 한 박자 늦은 데이터를 보냅니다. 코드는 그대로인데 결과가 달라진 것입니다. 이 글의 실험에서 이 증상을 그대로 만들고, 원인이 되는 한 줄을 찾습니다.

DMA(Direct Memory Access)는 CPU 대신 장치가 메모리를 직접 읽고 쓰는 방식입니다. 그래서 버퍼 하나를 두 주체가 만집니다. 공용 작업대를 두 사람이 교대로 쓰는 것과 같아서, 작업대가 두 사람 모두 갈 수 있는 곳에 있어야 하고, 한 사람이 일하는 동안 다른 사람은 손을 떼야 합니다. 앞의 조건이 할당이고 뒤의 조건이 소유권입니다.

글의 앞쪽은 Linux 드라이버, 뒤쪽은 Cortex-M7 펌웨어를 다룹니다. 드라이버 모듈을 만들어 본 적이 없다면 [7-06: Kernel Module](/blog/embedded/modern-recipes/part7-06-kernel-module)을, 가상 주소와 물리 주소가 낯설다면 [2-08: MMU](/blog/embedded/modern-recipes/part2-08-arm-mmu)를 먼저 읽으면 좋습니다. 같은 API로 데이터를 왕복시키고 IOMMU가 잘못된 주소를 막는 모습은 [PCIe Ch 11](/blog/embedded/hardware/pcie/chapter11-linux-dma)에 있습니다. 이 글은 주소가 어떻게 달라지는지, 소유권을 어기면 무엇이 깨지는지, 커널이 어떤 실수를 잡아 주는지에 집중합니다.

## 버퍼 하나에 주소가 세 개

드라이버가 쓰는 포인터를 장치 레지스터에 그대로 적으면 DMA는 엉뚱한 곳으로 갑니다. 한 버퍼를 가리키는 주소가 세 종류이기 때문입니다([DMA API HOWTO 15~37행](https://github.com/torvalds/linux/blob/v6.12/Documentation/core-api/dma-api-howto.rst?plain=1#L15-L37)).

- **CPU 가상 주소**는 드라이버의 포인터입니다. CPU의 MMU가 물리 주소로 바꿉니다.
- **물리 주소**는 데이터가 실제로 있는 RAM의 위치입니다.
- **DMA 주소**는 장치에 알려 주는 주소이고, 타입은 `dma_addr_t`입니다. 장치 쪽 MMU인 IOMMU(Input-Output Memory Management Unit)가 있으면 IOMMU가 이 주소를 물리 주소로 바꿉니다. 이렇게 변환되는 DMA 주소를 IOVA(I/O Virtual Address)라고도 부릅니다. IOMMU가 없어도 버스 브리지가 주소를 옮기는 SoC에서는 DMA 주소가 물리 주소와 다를 수 있습니다.

다음 그림은 흩어진 page 네 개로 만든 16 KB 버퍼를 세 주소로 나란히 놓은 것입니다. 숫자는 아래 실험에서 나온 값입니다.

![16 KB 버퍼의 page 네 개가 CPU 가상 주소와 DMA 주소에서는 연속이고, 물리 RAM에서는 한 칸씩 떨어진 순서 섞인 page 네 개로 흩어져 있는 그림](/images/blog/modern-recipes/diagrams/part8-04-three-addresses.svg)

물리 page는 떨어져 있어도 CPU와 장치는 각자의 변환표 덕분에 연속된 버퍼로 봅니다. IOMMU가 없으면 오른쪽 변환이 사라지므로, 장치는 흩어진 page를 네 번에 나눠 접근해야 합니다.

### 실험: IOMMU를 빼고 다시 보기

DMA 버퍼는 얻는 방법에 따라 둘로 나뉩니다. **coherent** 버퍼는 CPU와 장치가 함께 볼 수 있도록 커널이 처음부터 만들어 주는 메모리이고, 한 번 받아 오래 씁니다. **streaming** 버퍼는 이미 있는 메모리를 전송하는 동안만 장치에 빌려주는 것입니다. 빌려주는 일을 map, 돌려받는 일을 unmap이라고 하고, 빌려준 채로 CPU가 잠깐 만질 때 부르는 함수가 sync입니다.

아래 코드는 같은 장치로 버퍼 세 개를 만들고 주소를 출력합니다. `coherent`는 `dma_alloc_coherent()`로 새로 받은 버퍼, `streaming`은 `kmalloc()`으로 받아 둔 버퍼를 `dma_map_single()`로 map한 것, 나머지는 흩어진 page 네 개를 scatter-gather 목록으로 묶은 것입니다. scatter-gather는 떨어진 메모리 조각들을 목록 하나로 장치에 넘기는 방식입니다.

```c title="dmalab/addr.c"
#include <linux/scatterlist.h>
#include <linux/slab.h>
#include "dmalab.h"

static void show(struct lab *lab, const char *what, void *cpu, dma_addr_t dma)
{
	dev_info(lab->dev, "%-10s cpu %px  phys %09llx  dma %09llx\n",
		 what, cpu, (u64)phys_of(cpu), (u64)dma);
}

static void lab_scattered(struct lab *lab)
{
	static const int pick[4] = { 6, 0, 4, 2 };	/* never adjacent */
	struct page *block = alloc_pages(GFP_KERNEL, 3), *pages[4];
	struct scatterlist *sg;
	struct sg_table sgt;
	void *cpu = NULL;
	int i;

	if (!block)
		return;
	for (i = 0; i < 4; i++)
		pages[i] = block + pick[i];
	if (sg_alloc_table(&sgt, 4, GFP_KERNEL))
		goto free_block;
	for_each_sgtable_sg(&sgt, sg, i)
		sg_set_page(sg, pages[i], PAGE_SIZE, 0);
	cpu = vmap(pages, 4, VM_MAP, PAGE_KERNEL);
	if (!cpu || dma_map_sgtable(lab->dev, &sgt, DMA_TO_DEVICE, 0))
		goto free_table;

	for (i = 0; i < 4; i++)
		dev_info(lab->dev, "page %d     cpu %px  phys %09llx\n", i,
			cpu + i * PAGE_SIZE, (u64)page_to_phys(pages[i]));
	for_each_sgtable_dma_sg(&sgt, sg, i)
		dev_info(lab->dev, "segment %d  dma %09llx  len %u\n", i,
			(u64)sg_dma_address(sg), sg_dma_len(sg));
	dev_info(lab->dev, "orig_nents %u  nents %u\n", sgt.orig_nents, sgt.nents);
	dma_unmap_sgtable(lab->dev, &sgt, DMA_TO_DEVICE, 0);
free_table:
	vunmap(cpu);
	sg_free_table(&sgt);
free_block:
	__free_pages(block, 3);
}

void lab_addr(struct lab *lab)
{
	void *ring, *data = kmalloc(PAGE_SIZE, GFP_KERNEL);
	dma_addr_t ring_dma, data_dma;

	ring = dma_alloc_coherent(lab->dev, PAGE_SIZE, &ring_dma, GFP_KERNEL);
	if (ring) {
		show(lab, "coherent", ring, ring_dma);
		dma_free_coherent(lab->dev, PAGE_SIZE, ring, ring_dma);
	}
	if (data) {
		data_dma = dma_map_single(lab->dev, data, PAGE_SIZE, DMA_TO_DEVICE);
		if (!dma_mapping_error(lab->dev, data_dma)) {
			show(lab, "streaming", data, data_dma);
			dma_unmap_single(lab->dev, data_dma, PAGE_SIZE, DMA_TO_DEVICE);
		}
		kfree(data);
	}
	lab_scattered(lab);
}
```

장치는 QEMU의 교육용 PCI 장치 `edu`이고, 주소를 32비트까지만 낼 수 있게 설정했습니다. RAM은 4 GB인데 QEMU `virt` 보드의 RAM은 1 GB 위치에서 시작하므로, 마지막 1 GB는 32비트 주소로 닿을 수 없습니다. 커널 빌드와 `run` 함수는 [글 뒤의 실험 환경](#실험-환경-만들기)에 있습니다.

```bash
run addr virt 4G                  # no IOMMU
run addr virt,iommu=smmuv3 4G     # with an Arm SMMUv3
```

IOMMU가 없을 때의 출력입니다.

```text
coherent   cpu ffff000002800000  phys 042800000  dma 042800000
streaming  cpu ffff0000c002e000  phys 10002e000  dma 0fa000000
page 0     cpu ffff800082ae5000  phys 10188e000
page 1     cpu ffff800082ae6000  phys 101888000
page 2     cpu ffff800082ae7000  phys 10188c000
page 3     cpu ffff800082ae8000  phys 10188a000
segment 0  dma 0fa001000  len 4096
segment 1  dma 0fa002000  len 4096
segment 2  dma 0fa003000  len 4096
segment 3  dma 0fa004000  len 4096
orig_nents 4  nents 4
```

Arm의 IOMMU인 SMMUv3를 붙였을 때의 출력입니다.

```text
coherent   cpu ffff8000825b5000  phys 10140f000  dma 0fffff000
streaming  cpu ffff0000c1857000  phys 101857000  dma 0fffff000
page 0     cpu ffff800082add000  phys 10196e000
page 1     cpu ffff800082ade000  phys 101968000
page 2     cpu ffff800082adf000  phys 10196c000
page 3     cpu ffff800082ae0000  phys 10196a000
segment 0  dma 0ffff8000  len 16384
orig_nents 4  nents 1
```

주소는 실행할 때마다 달라지지만 관계는 같습니다. 세 가지를 봅니다.

- **`coherent`의 DMA 주소는 두 경우 모두 4 GB 아래입니다.** IOMMU가 없을 때는 커널이 4 GB 아래의 page를 골랐고, 있을 때는 4 GB 위의 page(`10140f000`)를 받아 낮은 DMA 주소로 map했습니다.
- **`streaming`은 IOMMU가 없는데도 물리 주소와 DMA 주소가 다릅니다.** 버퍼는 `10002e000`에 있는데 장치에는 `0fa000000`을 줍니다. 장치가 버퍼에 닿을 수 없어서 커널이 낮은 곳의 임시 버퍼를 대신 쓴 것입니다. 이 임시 버퍼가 다음 절의 주인공입니다.
- **흩어진 page는 IOMMU가 있으면 segment 하나, 없으면 넷입니다.** segment는 장치가 한 번에 이어서 접근할 수 있는 조각입니다. 많은 장치는 조각마다 주소와 길이를 적은 작은 구조체를 메모리에서 읽어 가는데, 이것을 descriptor라고 합니다(2-08의 page table descriptor와는 다릅니다). descriptor는 `nents`개를 채우고, 해제할 때는 `orig_nents`를 씁니다. `dma_unmap_sgtable()`은 이 구분을 대신 해 줍니다.

조각 목록을 다룰 때 지킬 것이 두 가지 더 있습니다. 목록은 여러 덩어리를 이어 붙인 것일 수 있으므로([scatterlist.h 67행](https://github.com/torvalds/linux/blob/v6.12/include/linux/scatterlist.h#L67)) `sgt.sgl[i]`로 접근하지 않고, 코드처럼 `for_each_sgtable_dma_sg()`로 돕니다. 조각을 합쳐도 장치가 한 번에 받는 descriptor 개수에는 한계가 있으므로, `nents`가 그보다 크면 전송을 나눕니다.

IOMMU가 없을 때 `coherent` 줄은 물리 주소와 DMA 주소가 같습니다. 그래서 `virt_to_phys()`로 구한 물리 주소를 장치에 주는 코드는 어떤 버퍼에서는 맞게 동작하다가, `streaming` 버퍼나 IOMMU가 있는 보드에서 깨집니다. 장치에는 DMA API가 돌려준 `dma_addr_t`만 줍니다.

커널이 이런 선택을 하려면 장치가 몇 비트 주소를 내는지 알아야 합니다. `probe()`에서 `dma_set_mask_and_coherent(dev, DMA_BIT_MASK(32))`를 부르고 반환값을 검사하는 코드가 그 신고입니다. mapping 실패는 반드시 `dma_mapping_error()`로 확인합니다. DMA 주소 0은 정상 값일 수 있어서 `if (!dma)`로는 실패를 가려낼 수 없습니다.

## 누가 언제 만져도 되는가

앞의 출력에서 본 임시 버퍼를 bounce 버퍼라고 하고, 커널에서 이 일을 맡는 코드가 swiotlb입니다. `dma_map_single()`은 장치가 닿을 수 없는 버퍼를 만나면 낮은 주소의 bounce 버퍼로 내용을 복사하고 그 주소를 돌려줍니다([direct.h 96~101행](https://github.com/torvalds/linux/blob/v6.12/kernel/dma/direct.h#L96-L101), [swiotlb.c 917~921행](https://github.com/torvalds/linux/blob/v6.12/kernel/dma/swiotlb.c#L917-L921)). 복사 시점이 정해져 있으므로, 복사한 뒤에 원본을 고치면 장치는 그 변경을 보지 못합니다.

bounce 버퍼로는 한 번에 256 KB까지만 map할 수 있습니다([swiotlb.h 26~32행](https://github.com/torvalds/linux/blob/v6.12/include/linux/swiotlb.h#L26-L32)). IOMMU 없는 4 GB 구성에서 262,144바이트는 성공했고, 266,240바이트는 `swiotlb buffer is full`과 함께 실패했습니다. 더 큰 전송은 `dma_max_mapping_size()`로 한계를 확인해 나눕니다.

아래 코드는 규칙을 일부러 어기고 결과를 봅니다. 송신에서는 `A`로 채워 map한 다음 `B`로 고쳐서 보냅니다. 수신에서는 장치가 `D`를 쓴 직후, sync 전과 후에 각각 읽습니다. bounce 버퍼를 쓰는 구성에서는 다음 순서로 일이 벌어집니다.

![송신은 map할 때 A가 bounce 버퍼로 복사된 뒤 드라이버가 원본을 B로 고쳐 장치가 옛 값 A를 받고, 수신은 장치가 bounce 버퍼에 D를 썼지만 sync가 복사하기 전까지 CPU는 옛 값 x를 읽는 순서](/images/blog/modern-recipes/diagrams/part8-04-bounce-timeline.svg)

실험을 짧게 하려고 `edu_copy()`의 시간 초과는 확인하지 않습니다. 실제 드라이버는 시간이 초과되면 장치를 멈춘 뒤에 unmap합니다.

```c title="dmalab/owner.c"
#include <linux/slab.h>
#include "dmalab.h"

#define LEN 4096

/* Map 'A', change it to 'B', transmit. What did the device receive? */
static char tx_after_change(struct lab *lab, char *buf, char *probe,
			    dma_addr_t probe_dma, bool sync)
{
	dma_addr_t dma;

	memset(buf, 'A', LEN);
	dma = dma_map_single(lab->dev, buf, LEN, DMA_TO_DEVICE);
	if (dma_mapping_error(lab->dev, dma))
		return '?';
	if (sync)
		dma_sync_single_for_cpu(lab->dev, dma, LEN, DMA_TO_DEVICE);
	memset(buf, 'B', LEN);
	if (sync)
		dma_sync_single_for_device(lab->dev, dma, LEN, DMA_TO_DEVICE);
	edu_copy(lab, dma, LEN, false);
	dma_unmap_single(lab->dev, dma, LEN, DMA_TO_DEVICE);

	edu_copy(lab, probe_dma, LEN, true);	/* read the device buffer back */
	return probe[0];
}

/* The device writes 'D' over 'x'. What does the CPU read, and when? */
static void rx_before_sync(struct lab *lab, char *buf, char *probe,
			   dma_addr_t probe_dma)
{
	dma_addr_t dma;
	char early, late;

	memset(probe, 'D', LEN);
	edu_copy(lab, probe_dma, LEN, false);	/* put 'D' into the device */
	memset(buf, 'x', LEN);
	dma = dma_map_single(lab->dev, buf, LEN, DMA_FROM_DEVICE);
	if (dma_mapping_error(lab->dev, dma))
		return;
	edu_copy(lab, dma, LEN, true);
	early = READ_ONCE(buf[0]);
	dma_sync_single_for_cpu(lab->dev, dma, LEN, DMA_FROM_DEVICE);
	late = READ_ONCE(buf[0]);
	dma_unmap_single(lab->dev, dma, LEN, DMA_FROM_DEVICE);
	dev_info(lab->dev, "rx: before sync '%c', after sync '%c'\n", early, late);
}

void lab_owner(struct lab *lab)
{
	char *buf = kmalloc(LEN, GFP_KERNEL), *probe;
	dma_addr_t probe_dma;

	probe = dma_alloc_coherent(lab->dev, LEN, &probe_dma, GFP_KERNEL);
	if (buf && probe) {
		dev_info(lab->dev, "tx: no sync '%c', with sync '%c'\n",
			tx_after_change(lab, buf, probe, probe_dma, false),
			tx_after_change(lab, buf, probe, probe_dma, true));
		rx_before_sync(lab, buf, probe, probe_dma);
	}
	if (probe)
		dma_free_coherent(lab->dev, LEN, probe, probe_dma);
	kfree(buf);
}
```

네 가지 구성으로 돌립니다.

```bash
run owner virt 4G                          # bounce buffer
run owner virt,iommu=smmuv3 4G             # IOMMU
run owner virt 1G                          # all RAM within 32 bits
extra=swiotlb=force run owner virt 1G      # force bounce buffers
```

| 구성 | 송신, sync 없음 | 송신, sync 있음 | 수신, sync 전 | 수신, sync 후 |
|---|---|---|---|---|
| RAM 4 GB, IOMMU 없음 | **`A`** | `B` | **`x`** | `D` |
| RAM 4 GB, SMMUv3 | `B` | `B` | `D` | `D` |
| RAM 1 GB, IOMMU 없음 | `B` | `B` | `D` | `D` |
| RAM 1 GB, `swiotlb=force` | **`A`** | `B` | **`x`** | `D` |

첫 두 구성은 여섯 번씩 돌려 모두 같은 결과였습니다. sync를 빠뜨린 드라이버가 IOMMU 없는 RAM 1 GB 보드에서는 맞게 동작하고 4 GB 보드에서는 옛 데이터 `A`를 보냅니다. 도입에서 말한 증상이 바로 이것입니다. sync를 넣은 쪽은 네 구성에서 모두 맞습니다. IOMMU가 있어도 부팅 옵션 `iommu.passthrough=1`을 주면 주소를 변환하지 않으므로, 결과가 IOMMU 없는 4 GB와 같았습니다.

`swiotlb=force`는 필요하지 않아도 bounce 버퍼를 쓰게 하는 커널 부팅 옵션입니다([kernel-parameters.txt 6627행](https://github.com/torvalds/linux/blob/v6.12/Documentation/admin-guide/kernel-parameters.txt#L6627)). IOMMU가 없는 작은 보드에서도 sync 누락을 드러내므로, 새 드라이버를 시험할 때 한 번 켜 볼 만합니다.

캐시도 같은 자리에서 문제를 일으킵니다. 장치가 CPU 캐시를 들여다보지 못하는 SoC에서는 map과 sync가 캐시 내용을 메모리로 밀어내거나 버리는 일을 맡습니다([direct.h 56~81행](https://github.com/torvalds/linux/blob/v6.12/kernel/dma/direct.h#L56-L81)). QEMU는 캐시를 흉내 내지 않으므로 위 결과는 bounce 버퍼만으로 생긴 것이고, 원인이 달라도 지켜야 할 규칙은 같습니다.

### 소유권을 넘기는 규칙

`dma_map_single()`부터 `dma_unmap_single()`까지 버퍼의 주인은 장치입니다. 그 사이에 CPU가 만지려면 sync로 소유권을 받아 오고 다시 넘깁니다. 아래 표는 [HOWTO 627~727행](https://github.com/torvalds/linux/blob/v6.12/Documentation/core-api/dma-api-howto.rst?plain=1#L627-L727)의 규칙을 방향별로 옮긴 것입니다. 방향은 데이터가 움직이는 쪽을 뜻합니다.

| 방향 | CPU가 만지기 전 | 장치에 다시 넘기기 전 |
|---|---|---|
| `DMA_TO_DEVICE` (송신) | 장치가 다 읽은 뒤 `dma_sync_single_for_cpu()` | 고친 뒤 `dma_sync_single_for_device()` |
| `DMA_FROM_DEVICE` (수신) | 장치가 다 쓴 뒤 `dma_sync_single_for_cpu()` | `dma_map_single()` 버퍼는 생략 가능. CPU는 이 방향의 버퍼에 쓰지 않습니다. |
| `DMA_BIDIRECTIONAL` | 장치가 끝난 뒤 `dma_sync_single_for_cpu()` | 고친 뒤 `dma_sync_single_for_device()` |

`dma_alloc_noncoherent()`로 받은 버퍼는 방향과 관계없이 장치에 넘기기 전에 `dma_sync_single_for_device()`를 부릅니다([dma-api.rst](https://github.com/torvalds/linux/blob/v6.12/Documentation/core-api/dma-api.rst)).

한 번 보내고 끝나는 버퍼라면 map 전에 다 쓰고 unmap 뒤에 다시 만지는 것으로 충분하고, sync는 필요 없습니다. 옮겨 쓸 기본형은 다음과 같습니다.

```c
dma = dma_map_single(dev, buf, len, DMA_TO_DEVICE);
if (dma_mapping_error(dev, dma))
	return -EIO;		/* nothing to unmap */
/* give dma to the device, then wait until it has stopped */
dma_unmap_single(dev, dma, len, DMA_TO_DEVICE);
```

unmap에는 map할 때와 같은 장치, 크기, 방향을 넘깁니다. map이 실패했다면 unmap하지 않습니다.

sync와 unmap은 장치를 멈추지 않습니다. 전송이 끝났다는 사실은 완료 인터럽트나 장치의 상태 레지스터로 먼저 확인합니다([11-08](/blog/embedded/modern-recipes/part11-08-dma-completion)). 타이머가 만료됐을 때도 마찬가지입니다. 기다리기를 포기한 쪽은 CPU일 뿐이고 장치는 여전히 쓰고 있을 수 있으므로, 장치를 정지시키고 확인한 뒤에 버퍼를 풉니다.

`dma_alloc_coherent()`로 받은 메모리에서는 sync가 필요 없습니다. 대신 쓰는 순서를 지켜야 합니다. CPU가 descriptor를 채우는 도중에 장치가 "준비됨" 비트를 먼저 보면 반쯤 쓴 descriptor를 읽어 갑니다. 그래서 내용을 쓴 다음 `dma_wmb()`를 두고 소유권 비트를 씁니다. 장치가 돌려준 비트를 확인한 뒤 내용을 읽을 때는 `dma_rmb()`를 둡니다([memory-barriers.txt 1914~1952행](https://github.com/torvalds/linux/blob/v6.12/Documentation/memory-barriers.txt#L1914-L1952)).

그다음 장치에 일이 생겼다고 알리는 레지스터(doorbell)는 `writel()`로 씁니다. `writel()`은 앞선 메모리 쓰기가 끝나기를 기다린 뒤 장치로 나가므로, 그 사이에 barrier를 더 두지 않아도 됩니다. `dma_wmb()`는 레지스터 쓰기와의 순서를 보장하지 않으므로, 이 자리에 순서 보장이 약한 `writel_relaxed()`를 쓰면 안 됩니다([같은 문서 2578~2583행](https://github.com/torvalds/linux/blob/v6.12/Documentation/memory-barriers.txt#L2578-L2583)). 쓰기가 장치에 도착했는지까지 확인하는 방법은 [11-03](/blog/embedded/modern-recipes/part11-03-pcie-bar#시작-신호가-데이터를-앞지르지-않게)에 있습니다.

## 작은 descriptor는 dma_pool에서

descriptor는 보통 수십 바이트인데 `dma_alloc_coherent()`는 최소 한 page를 쓸 수 있습니다([dma-api.rst 51~54행](https://github.com/torvalds/linux/blob/v6.12/Documentation/core-api/dma-api.rst?plain=1#L51-L54)). 여러 개를 따로 받고 돌려줘야 한다면 page를 잘라서 나눠 주는 `dma_pool`을 씁니다. 다음 코드는 48바이트 descriptor를 세 개 받고, 일부러 하나를 돌려주지 않은 채 pool을 없앱니다.

```c title="dmalab/pool.c"
#include <linux/dmapool.h>
#include "dmalab.h"

void lab_pool(struct lab *lab)
{
	/* 48-byte descriptors, 64-byte alignment, never across a 4 KB line */
	struct dma_pool *pool = dma_pool_create("desc", lab->dev, 48, 64, 4096);
	void *desc[3];
	dma_addr_t dma[3];
	int i;

	if (!pool)
		return;
	for (i = 0; i < 3; i++) {
		desc[i] = dma_pool_zalloc(pool, GFP_KERNEL, &dma[i]);
		if (desc[i])
			dev_info(lab->dev, "desc %d  cpu %px  dma %09llx\n", i, desc[i], (u64)dma[i]);
	}
	for (i = 0; i < 2; i++)		/* bug on purpose: desc[2] is forgotten */
		if (desc[i])
			dma_pool_free(pool, desc[i], dma[i]);
	dma_pool_destroy(pool);
}
```

`run pool virt 4G`의 출력입니다.

```text
desc 0  cpu ffff000002800000  dma 042800000
desc 1  cpu ffff000002800040  dma 042800040
desc 2  cpu ffff000002800080  dma 042800080
dma_pool_destroy desc busy
DMA-API: pci 0000:00:02.0: device driver has pending DMA allocations while released from device [count=1]
```

48바이트를 요청했지만 간격은 `0x40`, 즉 64바이트입니다. 크기를 정렬 단위로 올림하기 때문입니다([dmapool.c 244행](https://github.com/torvalds/linux/blob/v6.12/mm/dmapool.c#L244)). 넷째 인자 64가 정렬, 다섯째 인자 4096이 "이 경계를 넘지 말 것"이라는 조건입니다.

`desc busy`는 돌려받지 못한 block이 있다는 경고입니다. 이때 커널은 장치가 아직 쓸지도 모르는 page를 해제하지 않고 남겨 둡니다([dmapool.c 377~388행](https://github.com/torvalds/linux/blob/v6.12/mm/dmapool.c#L377-L388)). 마지막 줄은 그렇게 남은 page를 다음 절의 검사기가 다시 찾아낸 것입니다. 같은 block을 두 번 반납하는 실수는 `CONFIG_SLUB_DEBUG_ON`을 켠 커널에서만 검사합니다([dmapool.c 39~40행](https://github.com/torvalds/linux/blob/v6.12/mm/dmapool.c#L39-L40)).

## CONFIG_DMA_API_DEBUG가 잡아 주는 실수

DMA API의 실수는 개발 보드에서 조용히 넘어가는 경우가 많습니다. 커널 설정 `CONFIG_DMA_API_DEBUG`를 켜면 커널이 모든 mapping을 장부에 적어 두고 해제할 때 대조합니다. 다음 코드는 흔한 실수 여섯 가지를 차례로 저지릅니다.

```c title="dmalab/misuse.c"
#include <linux/slab.h>
#include "dmalab.h"

#define LEN 4096

static dma_addr_t map(struct lab *lab, void *buf)
{
	dma_addr_t dma = dma_map_single(lab->dev, buf, LEN, DMA_TO_DEVICE);

	return dma_mapping_error(lab->dev, dma) ? DMA_MAPPING_ERROR : dma;
}

void lab_misuse(struct lab *lab)
{
	void *buf = kmalloc(LEN, GFP_KERNEL);
	char on_stack[64];
	dma_addr_t dma;

	if (!buf)
		return;
	dma = map(lab, buf);					/* 1: wrong size */
	dma_unmap_single(lab->dev, dma, LEN / 2, DMA_TO_DEVICE);

	dma = map(lab, buf);					/* 2: wrong direction */
	dma_unmap_single(lab->dev, dma, LEN, DMA_FROM_DEVICE);

	dma = map(lab, buf);					/* 3: unmap twice */
	dma_unmap_single(lab->dev, dma, LEN, DMA_TO_DEVICE);
	dma_unmap_single(lab->dev, dma, LEN, DMA_TO_DEVICE);

	dma = dma_map_single(lab->dev, buf, LEN, DMA_TO_DEVICE); /* 4: result not checked */
	dma_unmap_single(lab->dev, dma, LEN, DMA_TO_DEVICE);

	dma = dma_map_single(lab->dev, on_stack, 64, DMA_TO_DEVICE); /* 5: stack buffer */
	dev_info(lab->dev, "stack buffer: mapping error %d\n", dma_mapping_error(lab->dev, dma));

	map(lab, buf);						/* 6: never unmapped */
	kfree(buf);
}
```

`run misuse virt 1G`의 출력입니다.

```text
DMA-API: device driver frees DMA memory with different size [device address=0x000000004394d000] [map size=4096 bytes] [unmap size=2048 bytes]
DMA-API: device driver frees DMA memory with different direction [device address=0x000000004394d000] [size=4096 bytes] [mapped with DMA_TO_DEVICE] [unmapped with DMA_FROM_DEVICE]
DMA-API: device driver tries to free DMA memory it has not allocated [device address=0x000000004394d000] [size=4096 bytes]
DMA-API: device driver failed to check map error[device address=0x000000004394d000] [size=4096 bytes] [mapped as single]
rejecting DMA map of vmalloc memory
stack buffer: mapping error -12
DMA-API: pci 0000:00:02.0: device driver has pending DMA allocations while released from device [count=1]
```

| 실수 | 로그의 핵심 | 고치는 방법 |
|---|---|---|
| 1. 다른 크기로 unmap | `different size` | map한 크기를 버퍼와 함께 저장합니다. |
| 2. 다른 방향으로 unmap | `different direction` | 방향도 함께 저장합니다. |
| 3. 두 번 unmap | `it has not allocated` | unmap한 뒤 "연결 안 됨" 상태로 바꿉니다. |
| 4. 결과를 확인하지 않음 | `failed to check map error` | `dma_mapping_error()`를 부릅니다. |
| 5. 스택 버퍼를 map | `rejecting DMA map of vmalloc memory` | `kmalloc()` 버퍼를 씁니다. |
| 6. unmap을 잊음 | `pending DMA allocations` | 드라이버를 떼기 전에 모두 해제합니다. |

5번은 이 옵션이 없어도 `dma_map_single()`이 거절합니다([dma-mapping.h 383~386행](https://github.com/torvalds/linux/blob/v6.12/include/linux/dma-mapping.h#L383-L386)). 이 커널은 스택을 `vmalloc()` 영역에 두기 때문이고, `vmalloc()`으로 받은 버퍼도 같은 이유로 거절됩니다.

> ⚠️ 검사기는 기본값에서 첫 번째 오류만 로그에 남기고 나머지는 개수만 셉니다([dma-api.rst 760~764행](https://github.com/torvalds/linux/blob/v6.12/Documentation/core-api/dma-api.rst?plain=1#L760-L764)). 실험의 `/init`처럼 `/sys/kernel/debug/dma-api/all_errors`에 1을 써야 전부 보입니다. 성능 비용이 있으므로 제품 커널에서는 끕니다.

## 수 MB짜리 연속 버퍼와 CMA

카메라 프레임처럼 큰 버퍼를 주려는데 IOMMU가 없고 장치가 조각 목록(scatter-gather)도 받지 못하면, 물리적으로 연속된 메모리가 필요합니다. 커널의 기본 page 할당기는 4 KB page 구성에서 한 번에 4 MB(2¹⁰ page)까지만 연속으로 줍니다([arm64 Kconfig 1612~1623행](https://github.com/torvalds/linux/blob/v6.12/arch/arm64/Kconfig#L1612-L1623)). 그보다 큰 요청을 위해 부팅할 때 미리 떼어 두는 영역이 CMA(Contiguous Memory Allocator)입니다. 떼어 둔 영역은 평소에 놀지 않습니다. 옮길 수 있는 데이터를 담아 두다가 요청이 오면 비워 줍니다.

아래 코드는 네 가지 크기를 차례로 요청합니다.

```c title="dmalab/big.c"
#include <linux/sizes.h>
#include "dmalab.h"

void lab_big(struct lab *lab)
{
	static const size_t sizes[] = { SZ_4M, SZ_8M, SZ_32M, SZ_128M };
	int i;

	for (i = 0; i < ARRAY_SIZE(sizes); i++) {
		dma_addr_t dma;
		void *cpu = dma_alloc_coherent(lab->dev, sizes[i], &dma,
					       GFP_KERNEL | __GFP_NOWARN);

		if (!cpu) {
			dev_info(lab->dev, "%3zu MB: failed\n", sizes[i] / SZ_1M);
			continue;
		}
		dev_info(lab->dev, "%3zu MB: phys %09llx  dma %09llx\n",
			 sizes[i] / SZ_1M, (u64)phys_of(cpu), (u64)dma);
		dma_free_coherent(lab->dev, sizes[i], cpu, dma);
	}
}
```

`run big virt 4G`의 출력입니다. arm64 기본 설정은 CMA를 32 MB 떼어 둡니다.

```text
cma: Reserved 32 MiB at 0x00000000fe000000 on node -1
  4 MB: phys 0fe200000  dma 0fe200000
  8 MB: phys 0fe200000  dma 0fe200000
 32 MB: failed
128 MB: failed
```

8 MB까지는 CMA 영역(`fe000000`부터 32 MB) 안의 주소가 나왔습니다. 32 MB는 영역 크기와 같지만 이미 일부가 쓰이고 있어 실패했습니다. 필요한 크기보다 넉넉히 예약해야 하는 이유입니다.

예약 크기는 Device Tree로 정합니다. 다음 조각은 64 MB를 예약합니다.

```dts title="cma.dtsi"
/ {
	reserved-memory {
		#address-cells = <2>;
		#size-cells = <2>;
		ranges;

		linux,cma {
			compatible = "shared-dma-pool";
			reusable;
			size = <0x0 0x04000000>;		/* 64 MB */
			alloc-ranges = <0x0 0x40000000 0x0 0xc0000000>;	/* below 4 GB */
			linux,cma-default;
		};
	};
};
```

QEMU가 만든 Device Tree를 꺼내 이 조각을 덧붙이고, 그것으로 부팅합니다.

```bash
run big virt,dumpdtb=virt.dtb 4G
(dtc -q -I dtb -O dts virt.dtb; cat cma.dtsi) | dtc -q -I dts -O dtb -o virt-cma.dtb
run big virt 4G -dtb virt-cma.dtb
```

```text
Reserved memory: created CMA memory pool at 0x00000000fc000000, size 64 MiB
  4 MB: phys 0fc200000  dma 0fc200000
  8 MB: phys 0fc200000  dma 0fc200000
 32 MB: phys 0fc200000  dma 0fc200000
128 MB: failed
```

32 MB도 성공합니다. 여기서 `alloc-ranges` 한 줄을 지우고 다시 만들면 결과가 크게 나빠집니다.

```text
Reserved memory: created CMA memory pool at 0x000000013c000000, size 64 MiB
  4 MB: phys 042800000  dma 042800000
  8 MB: failed
 32 MB: failed
128 MB: failed
```

위치를 지정하지 않자 커널이 RAM의 맨 위인 `13c000000`에 영역을 만들었습니다. 32비트 장치는 그곳에 닿을 수 없으므로 64 MB를 예약하고도 이 장치의 DMA에는 한 바이트도 쓰지 못합니다. 4 MB는 기본 page 할당기가 준 것입니다. **CMA는 크기와 함께 장치가 닿는 위치까지 정해야 합니다.**

SMMUv3를 붙이면 이야기가 달라집니다. 128 MB까지 모두 성공하고, 첫 page의 물리 주소도 CMA 영역 밖입니다.

```text
cma: Reserved 32 MiB at 0x00000000fe000000 on node -1
  4 MB: phys 102200000  dma 0ffc00000
  8 MB: phys 102a00000  dma 0ff800000
 32 MB: phys 103200000  dma 0fe000000
128 MB: phys 103000000  dma 0f8000000
```

IOMMU가 흩어진 page를 이어 붙여 주므로, `GFP_KERNEL`처럼 기다릴 수 있는 요청이라면 커널이 물리적으로 연속된 메모리를 찾지 않습니다([dma-iommu.c 1645~1648행](https://github.com/torvalds/linux/blob/v6.12/drivers/iommu/dma-iommu.c#L1645-L1648)). 장치가 IOMMU 뒤에 있다면 CMA를 크게 잡을 필요가 줄어듭니다.

## Cortex-M7: 버퍼 pool을 직접 만들기

MCU에는 DMA API가 없습니다. 장치가 닿는 메모리를 고르는 일, 캐시를 끄는 일, 소유권을 지키는 일을 펌웨어가 직접 합니다. 여기서는 STM32H743을 기준으로 256바이트 버퍼 네 개짜리 pool을 만듭니다. [8-01의 byte pool](/blog/embedded/modern-recipes/part8-01-dynamic-memory)이 "사용 중인가"만 기록했다면, 이 pool은 "CPU와 장치 중 어느 쪽이 쓰는 중인가"까지 기록합니다.

### 상태 세 개로 실수를 막기

버퍼는 `FREE`, `CPU`, `DEVICE` 중 하나의 상태를 가집니다. DMA를 시작하기 전에 `CPU`에서 `DEVICE`로, 멈춘 것을 확인한 뒤 `DEVICE`에서 `CPU`로 옮깁니다. 반납은 `CPU` 상태에서만 됩니다.

```c title="dbuf.h"
#ifndef DBUF_H
#define DBUF_H

enum { DBUF_COUNT = 4, DBUF_SIZE = 256 };
enum dbuf_result { DBUF_OK, DBUF_NOT_MINE, DBUF_WRONG_STATE };

void *dbuf_get(void);                       /* FREE   -> CPU, NULL when empty */
enum dbuf_result dbuf_to_device(void *p);   /* CPU    -> DEVICE, before start */
enum dbuf_result dbuf_to_cpu(void *p);      /* DEVICE -> CPU, after DMA stops */
enum dbuf_result dbuf_put(void *p);         /* CPU    -> FREE */

#endif
```

상태를 바꾸는 코드는 `move()` 하나뿐입니다. 이전 상태가 예상과 같을 때만 새 상태로 바꾸는 compare-and-swap이라서, 태스크와 인터럽트 핸들러가 동시에 불러도 한쪽만 성공합니다.

```c title="dbuf.c"
#include "dbuf.h"
#include <stdalign.h>
#include <stdatomic.h>
#include <stddef.h>

#ifdef __arm__
#define IN_DMA_RAM __attribute__((section(".dma")))
#else
#define IN_DMA_RAM
#endif

enum { LINE = 32, FREE = 0, CPU, DEVICE };
_Static_assert(DBUF_SIZE % LINE == 0, "a buffer must own whole cache lines");

alignas(LINE) static unsigned char bufs[DBUF_COUNT][DBUF_SIZE] IN_DMA_RAM;
static atomic_uint state[DBUF_COUNT];       /* stays in .bss, starts as FREE */

/* The compare-and-swap checks the old owner and hands over in one step. */
static enum dbuf_result move(void *p, unsigned from, unsigned to)
{
    for (size_t i = 0; i < DBUF_COUNT; i++)
        if (p == (void *)bufs[i])
            return atomic_compare_exchange_strong(&state[i], &from, to)
                       ? DBUF_OK : DBUF_WRONG_STATE;
    return DBUF_NOT_MINE;
}

void *dbuf_get(void)
{
    for (size_t i = 0; i < DBUF_COUNT; i++)
        if (move(bufs[i], FREE, CPU) == DBUF_OK)
            return bufs[i];
    return NULL;
}

enum dbuf_result dbuf_to_device(void *p) { return move(p, CPU, DEVICE); }
enum dbuf_result dbuf_to_cpu(void *p)    { return move(p, DEVICE, CPU); }
enum dbuf_result dbuf_put(void *p)       { return move(p, CPU, FREE); }
```

버퍼 크기를 32의 배수로 강제한 것은 Cortex-M7의 캐시 line이 32바이트이기 때문입니다. 버퍼가 line 하나를 다른 변수와 나눠 쓰면 [8-03에서 본 문제](/blog/embedded/modern-recipes/part8-03-cache-alignment#dma에서는-line-전체의-소유권-관리하기)가 생깁니다. `state` 배열은 `.dma` 섹션에 넣지 않았습니다. 뒤에서 볼 `.dma` 섹션은 시작할 때 0으로 지워지지 않아서, 거기에 두면 처음부터 상태가 엉망입니다.

DMA를 시작시키는 레지스터 쓰기가 버퍼 쓰기를 앞지르면 장치가 옛 내용을 읽습니다. `DMB`(Data Memory Barrier)는 앞의 메모리 접근과 뒤의 메모리 접근의 순서를 지키게 하는 명령이고, 그 사이에 하나가 필요합니다([Arm AN321 4.18절](https://documentation-service.arm.com/static/5efefb97dbdee951c1cd5aaf)). 이 코드에서는 C11 atomic이 그 역할을 겸합니다. `arm-none-eabi-objdump`로 `dbuf_to_device()`를 보면 `ldrex`/`strex` 앞뒤에 `dmb`가 하나씩 있습니다.

다음 시험 코드는 올바른 순서와 잘못된 순서를 섞어 부릅니다.

```c title="main.c"
#include "dbuf.h"
#include <stdio.h>

#ifdef __arm__
int dma_ram_init(void);
#endif

static int bad;

static void expect(const char *what, enum dbuf_result got, enum dbuf_result want)
{
    static const char *name[] = { "OK", "NOT_MINE", "WRONG_STATE" };
    printf("%-26s %s%s\n", what, name[got], got == want ? "" : "  <- unexpected");
    bad += got != want;
}

int main(void)
{
    unsigned char *b[DBUF_COUNT];

#ifdef __arm__
    if (!dma_ram_init())
        return 1;
#endif
    for (int i = 0; i < DBUF_COUNT; i++)
        b[i] = dbuf_get();
    printf("distance %d, fifth get: %s\n", (int)(b[1] - b[0]),
           dbuf_get() ? "buffer" : "NULL");

    expect("start DMA", dbuf_to_device(b[0]), DBUF_OK);
    expect("put while DMA runs", dbuf_put(b[0]), DBUF_WRONG_STATE);
    expect("start same buffer again", dbuf_to_device(b[0]), DBUF_WRONG_STATE);
    expect("DMA stopped", dbuf_to_cpu(b[0]), DBUF_OK);
    expect("put", dbuf_put(b[0]), DBUF_OK);
    expect("put twice", dbuf_put(b[0]), DBUF_WRONG_STATE);
    expect("put inner pointer", dbuf_put(b[1] + 4), DBUF_NOT_MINE);
    printf("reused: %s\n", dbuf_get() == b[0] ? "yes" : "no");
    printf("%s\n", bad ? "FAIL" : "PASS");
    return bad != 0;
}
```

먼저 PC에서 메모리 오류 검사기를 켜고 돌립니다.

```bash
cc -std=c11 -Wall -Wextra -fsanitize=address,undefined dbuf.c main.c -o host && ./host
```

```text
distance 256, fifth get: NULL
start DMA                  OK
put while DMA runs         WRONG_STATE
start same buffer again    WRONG_STATE
DMA stopped                OK
put                        OK
put twice                  WRONG_STATE
put inner pointer          NOT_MINE
reused: yes
PASS
```

장치가 쓰는 중인 반납, 같은 버퍼로 DMA를 두 번 시작하기, 두 번 반납, 버퍼 중간 주소의 반납을 모두 거절했습니다. 실제 드라이버에서는 `WRONG_STATE`가 나오면 로그를 남기고 멈추게 해 두면, 메모리가 깨진 뒤가 아니라 깨지기 직전에 원인을 볼 수 있습니다.

이 pool은 반납된 버퍼의 옛 포인터를 가려내지 못합니다. A가 반납한 버퍼를 B가 다시 받았을 때 A가 옛 포인터로 `dbuf_put()`을 부르면 성공합니다. 반납한 쪽이 포인터를 `NULL`로 지우는 습관이 필요합니다.

### 장치가 닿는 RAM 고르기

STM32H743에서 링커 스크립트의 기본 RAM이 DTCM(`0x20000000`)인 프로젝트가 있습니다. DTCM은 CPU에 직접 붙은 빠른 RAM이고, DMA1과 DMA2는 여기에 닿지 못합니다([RM0433 Rev 9](https://www.st.com/resource/en/reference_manual/dm00314099.pdf) 2.1절 Table 3, 104쪽). 버퍼를 평범한 전역 변수로 두면 DMA가 실패하는 이유입니다. 같은 문서는 SRAM1(`0x30000000`)을 DMA 버퍼 용도로 소개합니다(136쪽).

| STM32H743 메모리 | 시작 주소 | DMA1·DMA2 | BDMA |
|---|---|---|---|
| DTCM | `0x20000000` | 닿지 못함 | 닿지 못함 |
| AXI SRAM | `0x24000000` | 가능 | 닿지 못함 |
| SRAM1 | `0x30000000` | 가능 | 닿지 못함 |
| SRAM4 | `0x38000000` | 가능 | 가능 |

링커 스크립트에 DMA 전용 영역 32 KB를 따로 만듭니다. 시작 주소는 링크할 때 `DMA_ORIGIN`으로 넘깁니다.

```ld title="board.ld"
MEMORY
{
    CODE    (rx) : ORIGIN = 0x00000000, LENGTH = 1M
    RAM     (rw) : ORIGIN = 0x20000000, LENGTH = 1M
    DMA_RAM (rw) : ORIGIN = DMA_ORIGIN, LENGTH = 32K
}
SECTIONS
{
    .vectors : { LONG(ORIGIN(RAM) + LENGTH(RAM)) LONG(_start | 1) } > CODE
    .text    : { *(.text*) KEEP(*(.init)) KEEP(*(.fini)) *(.rodata*) } > CODE
    .ARM.exidx : { *(.ARM.exidx*) } > CODE
    .data    : { *(.data*) } > RAM
    .bss     : { __bss_start__ = .; *(.bss*) *(COMMON) __bss_end__ = .; } > RAM
    end = .; __end__ = .;

    .dma (NOLOAD) : { *(.dma) } > DMA_RAM
    __dma_start = ORIGIN(DMA_RAM);
    __dma_size  = LENGTH(DMA_RAM);
}
```

`NOLOAD`는 이 섹션의 내용을 펌웨어 이미지에 넣지 말라는 뜻입니다. 캐시 속성은 바꾸지 않습니다. 영역이 넘치면 링커가 막아 줍니다. `DBUF_COUNT`를 200으로 늘리자 `` region `DMA_RAM' overflowed by 18432 bytes ``라는 오류로 링크가 멈췄습니다.

### MPU로 그 영역의 캐시 끄기

MPU(Memory Protection Unit)는 주소 범위마다 접근 권한과 캐시 사용 여부를 정하는 장치입니다. DMA 영역을 캐시하지 않게 해 두면 전송마다 캐시를 비우거나 버릴 필요가 없습니다. 레지스터 값은 세 가지를 계산해서 만듭니다.

- **크기.** 영역은 2^(SIZE+1)바이트입니다. 32 KB는 2¹⁵이므로 SIZE는 14(`0x0E`)입니다.
- **정렬.** 시작 주소는 크기의 배수여야 합니다. `0x30000000`은 `0x8000`으로 나누어떨어지지만, 예를 들어 `0x30004000`은 32 KB 영역의 시작이 될 수 없습니다.
- **속성.** TEX=1, C=0, B=0이 "캐시하지 않는 일반 메모리"입니다. TEX를 0으로 두면 Strongly-ordered라는 다른 종류가 됩니다.

근거는 [ARMv7-M Architecture Reference Manual](https://documentation-service.arm.com/static/606dc36485368c4c2b1bf62f)(DDI 0403E.e) B3.5.8~B3.5.9절과 Table B3-13입니다. 아래 코드는 링커가 정한 주소와 크기를 받아 조건을 검사한 뒤 설정합니다.

```c title="dma_ram.c"
#include <stdint.h>
#include <stdio.h>

typedef enum { MemoryManagement_IRQn = -12, SysTick_IRQn = -1 } IRQn_Type;
#define __MPU_PRESENT    1U
#define __NVIC_PRIO_BITS 4U
#include "core_cm7.h"

extern unsigned char __dma_start[], __dma_size[];   /* from the linker script */

/* Call this before SCB_EnableDCache(). */
int dma_ram_init(void)
{
    uint32_t base = (uint32_t)__dma_start, size = (uint32_t)__dma_size;

    if (size < 32U || (size & (size - 1U)) != 0U || (base & (size - 1U)) != 0U) {
        printf("bad region: base 0x%08lx size 0x%lx\n",
               (unsigned long)base, (unsigned long)size);
        return 0;
    }
    uint32_t size_field = 30U - __CLZ(size);        /* size = 2^(field + 1) */

    ARM_MPU_Disable();
    ARM_MPU_SetRegion(
        ARM_MPU_RBAR(0U, base),
        ARM_MPU_RASR(1U,                /* XN: never execute */
                     ARM_MPU_AP_FULL,
                     1U, 0U, 0U, 0U,    /* TEX=1 S=0 C=0 B=0: Normal non-cacheable */
                     0U,                /* all eight subregions on */
                     size_field));
    ARM_MPU_Enable(MPU_CTRL_PRIVDEFENA_Msk);

    MPU->RNR = 0U;
    printf("RBAR 0x%08lx RASR 0x%08lx\n",
           (unsigned long)MPU->RBAR, (unsigned long)MPU->RASR);
    return 1;
}
```

`ARM_MPU_Enable()`에 넘긴 `PRIVDEFENA`는 특권 모드의 코드가 MPU 영역 밖의 주소에 접근할 때 원래의 기본 지도를 쓰게 합니다. 빠뜨리면 그런 접근이 모두 fault가 됩니다. 비특권 태스크에는 적용되지 않으므로, 그런 태스크를 쓰는 RTOS에서는 코드·스택·데이터 영역을 따로 지정합니다. 이 코드는 영역 번호 0을 씁니다. 이미 MPU를 쓰는 프로젝트라면 겹치지 않는 번호로 바꿉니다. 영역이 겹치면 번호가 큰 쪽의 속성이 적용됩니다.

QEMU의 Cortex-M7 보드 `mps2-an500`에서 돌립니다. 이 보드에는 `0x30000000`에 RAM이 없어서 `0x21000000`의 RAM을 씁니다. CMSIS 헤더는 v6.1.0을 받았습니다. 컴파일러는 newlib이 들어 있는 Arm GNU Toolchain 14.2.Rel1입니다. newlib이 없는 패키지로는 `cannot read spec file 'rdimon.specs'`라는 오류로 멈춥니다.

```bash
git clone -q --depth 1 -b v6.1.0 https://github.com/ARM-software/CMSIS_6.git
build() {   # build <DMA_ORIGIN> <name>
  arm-none-eabi-gcc -std=c11 -mcpu=cortex-m7 -mthumb -O2 -Wall -Wextra \
    -I CMSIS_6/CMSIS/Core/Include dbuf.c main.c dma_ram.c \
    --specs=rdimon.specs -T board.ld -Wl,--defsym=DMA_ORIGIN=$1 -o $2.elf
}
build 0x21000000 an500
qemu-system-arm -M mps2-an500 -nographic -semihosting -kernel an500.elf
```

```text
RBAR 0x21000000 RASR 0x1308001d
distance 256, fifth get: NULL
start DMA                  OK
```

그 뒤는 PC의 출력과 같고 `PASS`로 끝납니다. `RASR`의 `0x1308001d`를 풀면 bit 28이 실행 금지, bit 26~24의 3이 읽기·쓰기 허용, bit 19가 TEX=1, bit 5~1의 `0x0E`가 32 KB, bit 0이 영역 켜기입니다. `build 0x21004000 bad`로 만든 펌웨어는 정렬이 어긋난 것을 알리고 끝납니다.

```text
bad region: base 0x21004000 size 0x8000
```

마지막으로 STM32H743의 주소로 링크해 배치를 확인합니다.

```bash
build 0x30000000 h743
arm-none-eabi-nm -n h743.elf | grep -E ' bufs$| state$|__dma'
```

```text
00008000 A __dma_size
20000934 b state
30000000 B __dma_start
30000000 b bufs
```

버퍼는 SRAM1에, 상태는 일반 RAM에 놓였습니다. 이 `h743.elf`는 배치 확인용이고, 보드에 올릴 수 있는 이미지가 아닙니다. `.data`의 초기값을 Flash에서 복사하는 코드와 인터럽트 벡터가 없고, 출력도 디버거에 의존합니다. 실제 프로젝트에서는 벤더가 준 링커 스크립트와 시작 코드에 `DMA_RAM` 영역과 `.dma` 섹션만 옮기고 다음을 더합니다.

- SRAM1은 리셋 직후 클록이 꺼져 있습니다. `RCC_AHB2ENR`의 `SRAM1EN`을 먼저 켭니다(RM0433 456쪽).
- 클록을 켠 뒤, 버퍼를 쓰기 전에 `.dma` 영역 전체를 32비트 단위로 0으로 채웁니다. 이 SRAM은 32비트마다 오류 검사 코드(ECC)를 두고, 그 일부만 쓸 때도 기존 값을 검사합니다(RM0433 140쪽). 전원을 켠 직후의 SRAM은 값이 정해져 있지 않아 첫 바이트 쓰기가 ECC 오류로 이어질 수 있습니다. 문서에서 이끌어 낸 내용이고 보드로 확인하지는 않았습니다.
- `dma_ram_init()`은 `SCB_EnableDCache()`보다 먼저 부릅니다. 캐시를 켠 뒤에 속성을 바꾸면 그 영역의 옛 데이터가 캐시에 남을 수 있습니다. 부트로더가 캐시를 이미 켜 두었다면 속성을 바꾸기 전에 `SCB_CleanInvalidateDCache()`를 부릅니다.

QEMU에서 확인한 것은 소유권 검사, MPU 레지스터 값, 링커 배치입니다. 캐시 때문에 데이터가 어긋나는지는 실제 보드에서 DMA를 돌려 확인합니다.

## 무엇을 고를까

| 상황 | 고를 것 | 이 글에서 본 근거 |
|---|---|---|
| CPU와 장치가 계속 함께 보는 descriptor ring | `dma_alloc_coherent()` | sync 없이 쓰고, 순서만 `dma_wmb()`로 지킵니다. |
| 수십 바이트 descriptor를 하나씩 받고 반납 | `dma_pool` | 48바이트가 64바이트 간격으로 배치됐습니다. |
| 이미 있는 버퍼를 한 번 보내거나 받음 | `dma_map_single()` | 장치가 못 닿으면 커널이 bounce 버퍼를 씁니다. |
| 흩어진 page를 한 번에 전송 | `dma_map_sgtable()` | segment가 IOMMU 있으면 1개, 없으면 4개였습니다. |
| IOMMU도 scatter-gather도 없는 장치에 4 MB를 넘는 버퍼 | CMA 예약 + `dma_alloc_coherent()` | 위치를 정하지 않자 8 MB부터 실패했습니다. |
| 캐시가 있는 MCU의 작은 버퍼 여러 개 | 전용 RAM 영역 + MPU + 상태 pool | 링커와 MPU 값, 잘못된 반납을 확인했습니다. |

앞의 두 줄과 셋째 줄의 구분은 HOWTO가 드는 용도와도 같습니다. 문서는 네트워크 카드의 descriptor ring을 coherent의 예로, 송수신 데이터 버퍼를 streaming의 예로 듭니다([310~356행](https://github.com/torvalds/linux/blob/v6.12/Documentation/core-api/dma-api-howto.rst?plain=1#L310-L356)). 고르기 어려우면 드라이버가 살아 있는 내내 쓰는 작은 메모리는 coherent, 매번 내용과 버퍼가 바뀌는 데이터는 streaming으로 시작합니다.

호출할 수 있는 문맥도 다릅니다. `dma_map_single()`은 인터럽트 핸들러에서 부를 수 있습니다. `dma_alloc_coherent()`는 핸들러에서 부르려면 `GFP_ATOMIC`을 넘겨야 하는데 그러면 CMA를 쓰지 못하고, `dma_free_coherent()`는 핸들러에서 부르지 못합니다([HOWTO 378~412행](https://github.com/torvalds/linux/blob/v6.12/Documentation/core-api/dma-api-howto.rst?plain=1#L378-L412), [516~517행](https://github.com/torvalds/linux/blob/v6.12/Documentation/core-api/dma-api-howto.rst?plain=1#L516-L517)).

## 실험 환경 만들기

Linux 실험은 Debian 13 arm64에서 Linux v6.12를 빌드하고(gcc 14.2.0) QEMU 11.2.0으로 부팅했습니다. 커널은 arm64 기본 설정에서 모듈을 빼고 DMA 검사 옵션을 켠 것입니다. 빌드는 4개 코어에서 약 9분 걸렸습니다.

```bash
sudo apt-get install build-essential flex bison bc libssl-dev libelf-dev \
  busybox-static cpio wget xz-utils device-tree-compiler
wget https://cdn.kernel.org/pub/linux/kernel/v6.x/linux-6.12.tar.xz
tar xf linux-6.12.tar.xz
cd linux-6.12
make defconfig mod2noconfig
scripts/config -e DMA_API_DEBUG -e DMA_API_DEBUG_SG
make olddefconfig
make -j4 Image
make modules_prepare
cp vmlinux.symvers Module.symvers     # exported symbols for the external module
cd ..
```

모듈은 파일 여덟 개입니다. 앞에서 본 다섯 개에 아래 세 개를 더해 `dmalab/`에 둡니다.

```makefile title="dmalab/Kbuild"
obj-m := dmalab.o
dmalab-y := core.o addr.o owner.o pool.o misuse.o big.o
```

```c title="dmalab/dmalab.h"
#include <linux/dma-mapping.h>
#include <linux/pci.h>
#include <linux/vmalloc.h>

struct lab {
	struct device *dev;
	void __iomem *regs;
};

/* For printing only. A driver never converts addresses like this. */
static inline phys_addr_t phys_of(void *p)
{
	if (is_vmalloc_addr(p))
		return page_to_phys(vmalloc_to_page(p));
	return virt_to_phys(p);
}

/* One edu DMA between RAM and the 4 KB buffer inside the device. */
int edu_copy(struct lab *lab, dma_addr_t ram, size_t len, bool to_ram);

void lab_addr(struct lab *lab);
void lab_owner(struct lab *lab);
void lab_pool(struct lab *lab);
void lab_misuse(struct lab *lab);
void lab_big(struct lab *lab);
```

`core.c`는 `edu` 장치를 찾아 32비트 주소만 쓴다고 신고하고, 모듈 인자 `test`가 고른 실험을 부릅니다. `edu`의 레지스터 정의는 [QEMU 문서](https://gitlab.com/qemu-project/qemu/-/blob/v11.2.0/docs/specs/edu.rst)에 있습니다.

```c title="dmalab/core.c"
#include <linux/iopoll.h>
#include <linux/module.h>
#include "dmalab.h"

#define EDU_SRC   0x80
#define EDU_DST   0x88
#define EDU_COUNT 0x90
#define EDU_CMD   0x98
#define EDU_BUF   0x40000	/* address of the buffer inside the device */

static char *test = "addr";
module_param(test, charp, 0444);

int edu_copy(struct lab *lab, dma_addr_t ram, size_t len, bool to_ram)
{
	u64 cmd;

	writeq(to_ram ? EDU_BUF : ram, lab->regs + EDU_SRC);
	writeq(to_ram ? ram : EDU_BUF, lab->regs + EDU_DST);
	writeq(len, lab->regs + EDU_COUNT);
	writeq(to_ram ? 3 : 1, lab->regs + EDU_CMD);	/* bit 0: start, bit 1: to RAM */
	return readq_poll_timeout(lab->regs + EDU_CMD, cmd, !(cmd & 1),
				  1000, 2000000);
}

static int lab_probe(struct pci_dev *pdev, const struct pci_device_id *id)
{
	struct lab lab = { .dev = &pdev->dev };
	int ret = pcim_enable_device(pdev);

	if (ret)
		return ret;
	lab.regs = pcim_iomap(pdev, 0, 0);
	if (!lab.regs)
		return -ENOMEM;
	ret = dma_set_mask_and_coherent(lab.dev, DMA_BIT_MASK(32));
	if (ret)
		return ret;
	pci_set_master(pdev);

	if (!strcmp(test, "addr"))
		lab_addr(&lab);
	else if (!strcmp(test, "owner"))
		lab_owner(&lab);
	else if (!strcmp(test, "pool"))
		lab_pool(&lab);
	else if (!strcmp(test, "misuse"))
		lab_misuse(&lab);
	else if (!strcmp(test, "big"))
		lab_big(&lab);
	return 0;
}

static const struct pci_device_id lab_ids[] = { { PCI_DEVICE(0x1234, 0x11e8) }, { } };
static struct pci_driver lab_driver = {
	.name = "dmalab", .id_table = lab_ids, .probe = lab_probe,
};
module_pci_driver(lab_driver);
MODULE_DESCRIPTION("Where DMA buffers live and who owns them");
MODULE_LICENSE("GPL");
```

부팅하면 바로 실험을 돌리고 전원을 끄는 `/init`입니다.

```bash title="init"
#!/bin/busybox sh
# The kernel hands "test=..." from its command line to init as a variable.
b=/bin/busybox
$b mount -t proc proc /proc
$b mount -t sysfs sysfs /sys
$b mount -t debugfs debugfs /sys/kernel/debug
echo 1 > /sys/kernel/debug/dma-api/all_errors
$b insmod /dmalab.ko test=$test
$b rmmod dmalab
[ "$test" = big ] && $b dmesg | $b grep -E 'cma: Reserved|CMA memory pool'
$b dmesg | $b grep -E 'dmalab 0000|DMA-API: pci' |
	$b grep -vE 'enabling device|iommu group' | $b sed 's/dmalab 0000:00:02.0: //'
$b poweroff -f
```

모듈을 빌드하고 정적 busybox와 함께 initramfs로 묶습니다. 라이브러리가 없는 initramfs에서는 동적 링크된 busybox가 실행되지 않으므로 `busybox-static` 패키지의 것을 씁니다.

```bash
make -C linux-6.12 M=$PWD/dmalab modules
mkdir -p root/bin root/proc root/sys
cp /bin/busybox root/bin/
cp dmalab/dmalab.ko root/
cp init root/init && chmod +x root/init
(cd root && find . | cpio -o -H newc --quiet) | gzip > initramfs.cpio.gz
cp linux-6.12/arch/arm64/boot/Image .
```

본문에서 쓴 `run` 함수입니다.

```bash
run() {   # run <test> <machine> <RAM> [more QEMU options]
  local t=$1 m=$2 ram=$3; shift 3
  qemu-system-aarch64 -M $m -cpu cortex-a57 -smp 2 -m $ram -nographic -no-reboot \
    -kernel Image -initrd initramfs.cpio.gz \
    -append "console=ttyAMA0 loglevel=0 nokaslr printk.time=0 test=$t $extra" \
    -device edu,dma_mask=0xffffffff "$@"
}
```

Cortex-M7 쪽도 같은 QEMU로 돌렸습니다.

## 자주 보는 함정

> ⚠️ 포인터를 장치 레지스터에 그대로 씀

`writel((u32)(uintptr_t)buf, ...)`나 `virt_to_phys(buf)`가 여기에 해당합니다. 첫 실험의 `streaming` 줄처럼 물리 주소와 DMA 주소가 다른 구성에서 깨집니다. DMA API의 반환값을 씁니다.

> ⚠️ 시작 주소만 정렬하고 크기는 그대로 둠

버퍼가 64바이트 경계에서 시작해도 길이가 100바이트면 마지막 line을 뒤의 변수와 나눠 씁니다. 크기도 line의 배수로 올립니다. `dbuf.c`의 `_Static_assert`가 이것을 검사합니다.

> ⚠️ 전송 중인 지역 변수나 해제한 버퍼

함수가 끝나면 스택 버퍼는 사라지지만 DMA는 계속됩니다. 완료를 확인할 때까지 살아 있는 버퍼를 쓰고, 해제는 소유권을 돌려받은 뒤에 합니다.

> ⚠️ 캐시를 껐으니 완료 확인이 필요 없다고 여김

캐시하지 않는 메모리에서도 장치가 아직 다 쓰지 않은 버퍼를 읽으면 앞부분은 새 데이터, 뒷부분은 옛 데이터입니다. 완료 확인과 `DEVICE`에서 `CPU`로의 전환은 그대로 필요합니다.

## 정리

- 같은 버퍼라도 CPU 가상 주소, 물리 주소, DMA 주소가 다릅니다. 장치에는 `dma_addr_t`만 줍니다.
- sync를 빠뜨린 드라이버는 IOMMU 없는 RAM 1 GB에서 맞고 4 GB에서 틀렸습니다. `swiotlb=force`로 작은 보드에서도 드러낼 수 있습니다.
- `CONFIG_DMA_API_DEBUG`와 `all_errors`를 켜면 크기·방향·이중 해제·unmap 누락을 로그로 볼 수 있습니다. sync 누락은 잡지 못하므로 `swiotlb=force`를 함께 씁니다.
- CMA는 크기뿐 아니라 장치가 닿는 위치까지 정합니다. IOMMU가 있으면 필요가 줄어듭니다.
- MCU에서는 링커가 위치를, MPU가 캐시 속성을, 상태 pool이 소유권을 맡습니다.

다음 편은 **Zero-Copy Pipeline**입니다. 이 글의 버퍼 하나를 카메라·인코더·네트워크처럼 여러 주체가 이어서 쓸 때의 소유권을 다룹니다.

## 관련 항목

- [8-03: Cache Alignment](/blog/embedded/modern-recipes/part8-03-cache-alignment) — 캐시를 켠 채로 DMA 버퍼를 쓸 때의 line 단위 관리
- [8-05: Zero-Copy Pipeline](/blog/embedded/modern-recipes/part8-05-zero-copy) — 원본을 다시 써도 되는 때를 `sendfile`, `io_uring`, DMA-BUF에서 확인하기
- [11-08: DMA Completion](/blog/embedded/modern-recipes/part11-08-dma-completion) — 전송이 끝났음을 확인하는 방법
- [7-11: UIO·VFIO](/blog/embedded/modern-recipes/part7-11-uio-vfio) — 사용자 공간에서 DMA 주소를 등록하기
- [PCIe Ch 11: DMA·IOMMU](/blog/embedded/hardware/pcie/chapter11-linux-dma) — 같은 API로 데이터를 왕복시키고 IOMMU fault를 추적한 실험
- [12-10: Zero-Copy Camera](/blog/embedded/modern-recipes/part12-10-zero-copy-camera) — 큰 프레임 버퍼를 실제로 넘기는 구성
- [PE 3-03: DMA Performance](/blog/embedded/performance-engineering/part3-03-dma-performance) — MCU DMA의 연결 목록으로 조각을 모으고, 버퍼를 다시 넘길 시한을 계산하는 실험
- [RTOS 4-02: FreeRTOS Heap](/blog/embedded/rtos/practical-internals/part4-02-freertos-heap) — 여러 RAM 영역을 heap으로 쓰는 `heap_5`

## 1차 자료

- [Linux v6.12 DMA API HOWTO](https://github.com/torvalds/linux/blob/v6.12/Documentation/core-api/dma-api-howto.rst?plain=1), [DMA API](https://github.com/torvalds/linux/blob/v6.12/Documentation/core-api/dma-api.rst?plain=1): 주소 종류, mapping과 sync 규칙, `dma_pool`, 검사기의 설명입니다.
- [dt-schema v2024.11 shared-dma-pool](https://github.com/devicetree-org/dt-schema/blob/v2024.11/dtschema/schemas/reserved-memory/shared-dma-pool.yaml), [reserved-memory](https://github.com/devicetree-org/dt-schema/blob/v2024.11/dtschema/schemas/reserved-memory/reserved-memory.yaml): CMA 노드의 `reusable`·`alloc-ranges`·`linux,cma-default` 정의입니다.
- [ARMv7-M Architecture Reference Manual, DDI 0403E.e](https://documentation-service.arm.com/static/606dc36485368c4c2b1bf62f): MPU 레지스터와 메모리 속성 표입니다.
- [CMSIS 6.1.0 armv7m_mpu.h](https://github.com/ARM-software/CMSIS_6/blob/v6.1.0/CMSIS/Core/Include/m-profile/armv7m_mpu.h): `ARM_MPU_RASR` 인자의 순서입니다.
- [ST RM0433 Rev 9](https://www.st.com/resource/en/reference_manual/dm00314099.pdf): STM32H743의 메모리 지도, DMA가 닿는 범위, SRAM 클록입니다.
