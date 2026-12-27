---
title: "PCIe Streaming 분석 — BAR Type·MSI-X·Kernel Bypass"
slug: "embedded/modern-recipes/part11-09-pcie-streaming"
date: 2026-04-20T09:08:00
description: "PCIe 카드의 링크는 비어 있는데 처리량이 안 나올 때, 레코드 하나에 쓸 수 있는 시간을 계산해 레지스터 읽기, 인터럽트, doorbell 중 무엇을 먼저 줄일지 정합니다."
series: "Modern Embedded Recipes"
seriesOrder: 131
tags: [recipes, pcie, bar, msi-x, dpdk, spdk]
topics: ["embedded"]
---

## 한 줄 요약

> **PCIe 카드가 링크 속도만큼 못 낼 때는 레코드 하나에 쓸 수 있는 시간부터 계산합니다.** 레지스터 읽기를 없애고, 인터럽트 한 번에 링을 빌 때까지 비우면 대개 링크가 찹니다. 인터럽트를 묶으면 CPU가 남고, 레코드가 작아 그래도 모자라면 큐를 나눕니다.

## 링크는 비어 있는데 처리량이 안 나옵니다

FPGA 캡처 카드가 데이터를 4 KB 레코드로 잘라 호스트 메모리에 DMA로 씁니다. 링크는 PCIe Gen3 x4라 한 방향으로 3 GB/s가 넘습니다. 그런데 프로그램이 받는 양은 1 GB/s 남짓이고, CPU 하나가 100%입니다.

드라이버는 이렇게 동작합니다. 레코드가 하나 끝나면 카드가 인터럽트를 겁니다. 드라이버는 카드의 상태 레지스터와 길이 레지스터를 읽고, 데이터를 넘긴 뒤, 빈 버퍼를 돌려줬다고 카드에 쓰고 끝냅니다. 인터럽트 한 번에 레코드 하나만 처리합니다. 마지막 쓰기처럼 "새 일이 있다"고 장치에 알리는 레지스터 쓰기를 doorbell이라고 합니다.

동작은 맞습니다. 문제는 이 일을 레코드마다 한다는 점입니다.

## 레코드 하나에 1.2 µs가 있습니다

링크가 레코드 하나를 나르는 시간이 곧 CPU가 레코드 하나에 쓸 수 있는 시간입니다. CPU가 더 오래 걸리면 링크는 기다립니다.

- **링크의 속도** — Gen3는 lane마다 8 GT/s이고 130비트 중 128비트가 데이터입니다. 네 lane이면 3.94 GB/s입니다. 링크를 관리하는 짧은 패킷이 8%쯤을 더 씁니다.
- **레코드의 크기** — 데이터는 TLP(Transaction Layer Packet)라는 패킷에 나뉘어 실립니다. TLP 하나가 싣는 최대 크기가 `MaxPayload`이고, 쓰기 TLP마다 24바이트가 더 붙습니다. 256바이트씩이면 4096바이트 레코드는 링크에서 4480바이트입니다.

CPU 쪽 비용은 가정입니다. 처리 300 ns, 레지스터 읽기 600 ns, 인터럽트 2000 ns, doorbell 100 ns로 두었습니다. 자기 보드의 값으로 바꿔 넣는 자리입니다.

두 가지를 바꿔 가며 비교합니다.

- **완료를 아는 방법** — 지금처럼 상태 레지스터를 읽거나, 카드가 상태와 길이를 호스트 메모리의 링(완료 링)에 써 주게 합니다. 완료 링이면 레지스터를 읽지 않습니다.
- **인터럽트 한 번에 하는 일** — 하나만 처리하고 끝내거나, 그사이 도착한 것까지 빌 때까지 처리합니다. 뒤의 방식에서는 처리 중에 온 레코드가 새 인터럽트를 쓰지 않습니다. 여기에 카드가 16개를 모아 인터럽트를 거는 경우를 더했습니다.

![레코드 하나에 드는 CPU 시간. 상태 레지스터는 하나씩 3600 ns, 빌 때까지 1506 ns. 완료 링은 하나씩 2400 ns, 빌 때까지 1000 ns, 16개씩 모으면 396 ns. 링크의 1237 ns보다 짧은 것은 뒤의 둘이다](/images/blog/modern-recipes/diagrams/part11-09-record-budget.svg)

점선보다 짧아야 링크가 찹니다. 완료 링을 두고 빌 때까지 처리하면 들어옵니다. 레지스터를 읽는 방식은 빌 때까지 처리해도 넘칩니다. 읽기는 레코드마다 들지만 인터럽트는 여러 레코드가 나눠 내기 때문입니다. 16개씩 모으면 처리량은 그대로이고 CPU 사용이 줄어듭니다.

그림의 값은 다음 모델에서 나왔습니다. 레코드가 일정한 간격으로 도착하고 CPU 하나가 처리한다고 놓았습니다.

<details>
<summary>record_budget.py — 레코드의 도착과 CPU의 처리를 따라가는 모델</summary>

```python title="record_budget.py"
from math import ceil

# Link: PCIe Gen3 x4, one direction
RAW = 8e9 * 128 / 130 * 4 / 8       # bytes/s after 128b/130b
LINK = RAW * 57.88 / 62.96          # after DLLP traffic (Neugebauer et al.)
HDR = 24                            # bytes added to each write TLP

# CPU costs in ns. ASSUMED: replace with numbers from your board.
HANDLE, READ, IRQ, DOORBELL = 300, 600, 2000, 100

def link_ns(size, mps=256):
    return (size + ceil(size / mps) * HDR) / LINK * 1e9

def run(size, reads, drain, wait, irq=IRQ, read=READ, handle=HANDLE, n=20000):
    """Record k reaches memory at k * gap. One CPU, records queue up."""
    gap = link_ns(size)
    t = busy = 0.0
    done = irqs = 0
    while done < n:
        # The card interrupts when `wait` records are ready.
        start = t = max(t, min(done + wait, n) * gap)
        t += irq
        irqs += 1
        unreported = 0              # buffers not yet returned to the card
        while done < n and (done + 1) * gap <= t:
            t += handle + reads * read
            done += 1
            unreported += 1
            if unreported == 16:
                t += DOORBELL
                unreported = 0
            if not drain:
                break
        if unreported:
            t += DOORBELL
        busy += t - start
    return n * size / t, busy / n, busy / t, n / irqs

designs = [                         # reads, drain, wait
    ("registers, one per IRQ", 2, False, 1),
    ("registers, drain", 2, True, 1),
    ("ring, one per IRQ", 0, False, 1),
    ("ring, drain", 0, True, 1),
    ("ring, drain, wait 16", 0, True, 16),
]
if __name__ == "__main__":
    for size in (4096, 512):
        gap = link_ns(size)
        print(f"{size}-byte records: one every {gap:.0f} ns, "
              f"limit {size / gap:.2f} GB/s")
        for name, *d in designs:
            rate, cpu, load, per = run(size, *d)
            print(f"  {name:23}{cpu:5.0f} ns/record {rate:5.2f} GB/s"
                  f"  CPU {load:4.0%}  {per:5.1f} records/IRQ")
```

</details>

```text
$ python3 record_budget.py
4096-byte records: one every 1237 ns, limit 3.31 GB/s
  registers, one per IRQ  3600 ns/record  1.14 GB/s  CPU 100%    1.0 records/IRQ
  registers, drain        1506 ns/record  2.72 GB/s  CPU 100%  20000.0 records/IRQ
  ring, one per IRQ       2400 ns/record  1.71 GB/s  CPU 100%    1.0 records/IRQ
  ring, drain             1000 ns/record  3.31 GB/s  CPU  81%    3.0 records/IRQ
  ring, drain, wait 16     396 ns/record  3.31 GB/s  CPU  32%   23.0 records/IRQ
512-byte records: one every 155 ns, limit 3.31 GB/s
  registers, one per IRQ  3600 ns/record  0.14 GB/s  CPU 100%    1.0 records/IRQ
  registers, drain        1506 ns/record  0.34 GB/s  CPU 100%  20000.0 records/IRQ
  ring, one per IRQ       2400 ns/record  0.21 GB/s  CPU 100%    1.0 records/IRQ
  ring, drain              306 ns/record  1.67 GB/s  CPU 100%  20000.0 records/IRQ
  ring, drain, wait 16     306 ns/record  1.67 GB/s  CPU 100%  20000.0 records/IRQ
```

`20000 records/IRQ`는 레코드가 밀려 CPU가 인터럽트에서 한 번도 빠져나오지 못했다는 뜻입니다. 모두 계산값이고, 가정에 따라 달라지는 곳이 있습니다.

- **완료 링을 빌 때까지 처리하는 방식**은 읽기와 인터럽트 비용을 절반이나 두 배로 바꿔도 링크를 채웁니다. 처리가 레코드당 약 1.2 µs를 넘으면 못 채웁니다.
- **완료 링을 하나씩 처리하는 방식**도 인터럽트가 837 ns 이하인 보드라면 채웁니다.
- **레지스터를 읽는 방식**은 빌 때까지 처리하고 읽기가 300 ns일 때 겨우 채웁니다. 그때 CPU는 99%를 씁니다.

읽기 600 ns는 어림입니다. 한 [측정 논문](https://www.cl.cam.ac.uk/research/srg/netos/projects/pcie-bench/neugebauer2018understanding.pdf)에서 카드가 Xeon E5 호스트의 메모리 64바이트를 읽는 데 걸린 시간의 중앙값이 547 ns였습니다. CPU가 카드를 읽는 방향은 이와 다르므로 직접 재야 합니다.

## 레지스터 읽기를 없앱니다

PCIe의 메모리 쓰기는 보내고 끝입니다. CPU는 도착을 기다리지 않습니다. 이런 쓰기를 posted write라고 합니다. 읽기는 다릅니다. 카드의 답이 돌아올 때까지 그 명령이 끝나지 않으므로, CPU는 왕복 시간을 그대로 기다립니다.

그래서 방향을 뒤집습니다. CPU가 카드에 가서 묻는 대신, 카드가 상태와 길이를 호스트 메모리의 완료 링에 써 줍니다. CPU는 자기 메모리만 읽습니다. 링의 모양과 새 항목을 알아보는 법은 [11-08](/blog/embedded/modern-recipes/part11-08-dma-completion)에 있습니다.

카드 설계를 바꾸기 전에 읽기가 정말 비싼지 재 봅니다. 읽어도 상태가 바뀌지 않는 레지스터를 고릅니다.

```c
/* Kernel driver, during probe. VERSION has no read side effect. */
u64 t0 = ktime_get_ns();

for (int i = 0; i < 1000; i++)
	readl(bar0 + VERSION);
dev_info(&pdev->dev, "readl: %llu ns\n", div_u64(ktime_get_ns() - t0, 1000));
```

나온 값을 `record_budget.py`의 `READ`에 넣고 다시 돌립니다. 레코드마다 읽는 횟수를 곱하고 처리 시간을 더한 값이 1237 ns를 넘으면, 다른 것을 아무리 줄여도 링크가 차지 않습니다. 이 코드는 Linux v6.12 헤더로 컴파일만 했고 실제 보드에서 돌려 보지 않았습니다. VM에서 잰 값은 에뮬레이터의 비용이라 쓸 수 없습니다.

> **함정: 상태 레지스터를 읽으면 데이터도 도착했을까.** 보통은 그렇습니다. 읽기의 답은 카드가 앞서 보낸 DMA 쓰기를 앞지르지 못합니다. 카드가 쓰기에 Relaxed Ordering 속성을 켜면 이 보장이 없어집니다. `lspci -vv`의 `DevCtl`에 `RlxdOrd+`가 있으면 카드가 이 속성을 쓸 수 있다는 뜻입니다. 이때는 완료 링의 항목처럼 카드 문서가 정한 방법으로 완료를 확인합니다.

## doorbell은 묶고, 순서는 writel에 맡깁니다

버퍼를 16개 돌려줄 때 doorbell을 16번 칠 필요는 없습니다. 링에 16개를 쓰고 마지막 위치를 한 번만 알립니다. Linux의 NVMe 드라이버도 명령 묶음의 마지막에만 doorbell을 씁니다.

```c
for (i = 0; i < n; i++) {
	ring[tail] = desc[i];                /* dma_alloc_coherent() memory */
	tail = (tail + 1) % DEPTH;
}
writel(tail, bar0 + RX_TAIL);                /* one doorbell for n buffers */
```

doorbell이 링의 내용보다 먼저 보이면 카드는 빈 항목을 읽습니다. `writel()`을 쓰면 따로 할 일이 없습니다. 커널 문서는 `writel()`이 같은 스레드의 앞선 메모리 쓰기가 끝나기를 기다린 뒤 나간다고 정합니다. `pci_iomap()`이나 `ioremap()`으로 매핑한 BAR에서만 그렇습니다. 쓰기를 합치려고 `ioremap_wc()`로 매핑한 BAR에는 이 보장이 없으므로 doorbell을 그쪽에 두지 않습니다.

`writel_relaxed()`는 기다리지 않습니다. 이것으로 바꿨다면 앞에 `wmb()`를 넣습니다. `dma_wmb()`는 메모리 쓰기끼리의 순서만 맞추므로 doorbell 앞에서는 모자랍니다. 다른 CPU가 채운 버퍼나 `dma_map_single()`로 넘긴 버퍼라면 `writel()`이 있어도 잠금과 DMA 동기화가 따로 필요합니다.

> **함정: 확인하려고 doorbell을 다시 읽기.** `writel()` 뒤에 `readl()`을 붙이면 쓰기는 확실히 도착하지만, 없앤 왕복 시간이 되살아납니다. 리셋처럼 도착한 시점이 중요한 곳에만 씁니다.

## 링을 비우고, 인터럽트를 묶고, 큐를 나눕니다

먼저 드라이버만 고쳐도 되는 일부터 합니다. 인터럽트를 받으면 카드의 인터럽트를 꺼 두고, 완료 링이 빌 때까지 처리한 뒤 다시 켭니다. 모델에서는 이것만으로 레코드 셋이 인터럽트 하나를 나눠 냈습니다. 다시 켜기 직전에 도착한 레코드를 놓치지 않도록, 켠 다음 링을 한 번 더 봅니다. 한 번에 처리할 개수도 정해 둡니다. 그러지 않으면 레코드가 밀릴 때 CPU가 다른 일을 못 합니다. Linux 네트워크 드라이버는 이 과정을 [NAPI](/blog/embedded/modern-recipes/part11-08-dma-completion#바쁠-때는-poll-한가할-때는-irq)에 맡깁니다.

그래도 CPU를 81%나 쓴다면 카드가 인터럽트를 모으게 합니다. 16개마다 걸면 32%로 줄어듭니다. 대신 늦어집니다. 링크가 가득 찼을 때 16개가 모이는 데 약 20 µs가 걸립니다. 데이터가 뜸할 때는 16개가 영영 안 찰 수도 있으므로, "16개 또는 50 µs"처럼 시간 제한을 함께 둡니다.

인터럽트의 실제 비용은 모으는 개수를 바꿔 역산할 수 있습니다. 두 설정에서 레코드당 CPU 시간과, `/proc/interrupts`로 센 인터럽트당 레코드 수를 잽니다. CPU 시간의 차이를 `1/n1 - 1/n2`로 나누면 인터럽트와 doorbell을 합친 값입니다. 모델의 1000 ns(3개)와 396 ns(23개)를 넣으면 약 2080 ns로, 넣은 값 2100 ns와 비슷합니다.

레코드가 작으면 묶어도 모자랍니다. 계산 출력의 512바이트 줄을 보면 레코드당 155 ns밖에 없는데 CPU는 306 ns를 씁니다. 인터럽트는 이미 거의 사라졌고 처리 시간만 남은 상태입니다. 이때는 CPU 둘이 나눠야 합니다. 그러려면 카드가 큐를 여러 개 두고, 큐마다 다른 CPU로 인터럽트를 보내야 합니다.

MSI-X가 그 일을 합니다. MSI-X에서는 인터럽트 번호(vector)마다 목적지 CPU를 따로 정할 수 있습니다. NVMe 드라이버가 큐를 나눈 모습입니다. QEMU 11.1.3의 NVMe 장치, CPU 4개, 커널 6.12.116에서 본 `/proc/interrupts`입니다.

```text
 54:         16          0          0          0  GICv2m-PCI-MSIX-0000:00:03.0   0 Edge      nvme0q0
 60:         35          0          0          0  GICv2m-PCI-MSIX-0000:00:03.0   1 Edge      nvme0q1
 61:          0         22          0          0  GICv2m-PCI-MSIX-0000:00:03.0   2 Edge      nvme0q2
 62:          0          0         54          0  GICv2m-PCI-MSIX-0000:00:03.0   3 Edge      nvme0q3
 63:          0          0          0          0  GICv2m-PCI-MSIX-0000:00:03.0   4 Edge      nvme0q4
```

가운데 네 열이 CPU 0~3입니다. `nvme0q1`은 CPU 0에서만, `nvme0q2`는 CPU 1에서만 처리됐습니다. 드라이버가 CPU를 직접 고른 것이 아니라 vector를 요청할 때 `PCI_IRQ_AFFINITY`를 준 결과입니다.

```c
nvec = pci_alloc_irq_vectors(pdev, 1, nr_queues,
			     PCI_IRQ_MSIX | PCI_IRQ_MSI | PCI_IRQ_AFFINITY);
if (nvec < 0)
	return nvec;
nr_queues = nvec;        /* we may get fewer than we asked for */
```

최소와 최대를 함께 주면 커널은 줄 수 있는 만큼 줍니다. 받은 수에 맞춰 큐를 줄입니다. MSI-X가 없는 카드는 MSI로 내려가는데, MSI는 최대 32개이고 플랫폼에 따라 모두 같은 CPU로 갑니다. 이 경우 큐를 늘려도 CPU는 나뉘지 않습니다.

<details>
<summary>probe에서 BAR, DMA, 인터럽트를 준비하는 순서</summary>

장치 켜기, BAR 매핑, DMA 주소 폭, bus master, vector 순서입니다. QEMU의 교육용 장치 edu(1234:11e8)에 붙여 실행했습니다. 아래 조각이 든 `stream_probe.c`와 `obj-m += stream_probe.o` 한 줄짜리 Makefile을 두고 `make -C /lib/modules/$(uname -r)/build M=$PWD modules && insmod stream_probe.ko`로 올립니다. DMA 주소 폭 40비트는 이 장치의 설정에 맞춘 값입니다.

```c
rc = pcim_enable_device(pdev);            /* managed: undone on unbind */
if (rc)
	return rc;
bar0 = pcim_iomap_region(pdev, 0, DRV_NAME);   /* request + map BAR0 */
if (IS_ERR(bar0))
	return PTR_ERR(bar0);
rc = dma_set_mask_and_coherent(&pdev->dev, DMA_BIT_MASK(40)); /* match EDU dma_mask property */
if (rc)
	return rc;
pci_set_master(pdev);                     /* allow the device to DMA */

nvec = pci_alloc_irq_vectors(pdev, 1, MAX_Q,     /* MAX_Q = 32 */
			     PCI_IRQ_MSIX | PCI_IRQ_MSI | PCI_IRQ_AFFINITY);
if (nvec < 0)
	return nvec;
for (i = 0; i < nvec; i++) {
	rc = devm_request_irq(&pdev->dev, pci_irq_vector(pdev, i),
			      queue_isr, 0, DRV_NAME, &queues[i]);
	if (rc)
		return rc;
}
```

```text
[  953.351290] stream_probe 0000:00:04.0: id=010000ed nvec=1 msix=0 msi=1 irq0=64
	Control: I/O- Mem+ BusMaster+ SpecCycle- MemWINV- VGASnoop- ParErr- Stepping- SERR- FastB2B- DisINTx+
	Capabilities: [40] MSI: Enable+ Count=1/1 Maskable- 64bit+
```

edu에는 MSI-X가 없고 MSI vector가 하나뿐이라, 32개를 요청했지만 `nvec=1 msi=1`을 받았습니다. `BusMaster+`는 장치가 DMA를 해도 된다는 표시입니다.

`queues[]`는 인터럽트를 등록하기 전에 초기화해 둡니다. 등록하는 순간부터 핸들러가 불릴 수 있습니다. 드라이버를 내릴 때는 카드의 DMA를 먼저 멈춘 뒤 버퍼를 돌려줍니다. `devm_`과 `pcim_` 함수가 인터럽트와 BAR는 정리해 주지만, 진행 중인 DMA를 멈춰 주지는 않습니다.

핸들러는 자기 큐의 인터럽트를 끄고 처리를 예약하기만 합니다.

```c
static irqreturn_t queue_isr(int irq, void *data)
{
	struct my_queue *q = data;

	if (napi_schedule_prep(&q->napi)) {
		my_mask_queue_irq(q);          /* device-side mask */
		__napi_schedule_irqoff(&q->napi);
	}
	return IRQ_HANDLED;
}
```

</details>

## doorbell이 놓일 BAR를 봅니다

카드를 직접 설계한다면 레지스터를 BAR에 어떻게 놓을지도 정해야 합니다. BAR(Base Address Register)는 카드가 CPU에 보여 주는 주소 창입니다. NVMe가 좋은 예입니다.

![QEMU NVMe 장치의 BAR0 16 KB. 0x0000부터 컨트롤러 레지스터, 0x1000부터 doorbell, 0x2000부터 MSI-X 테이블, 0x3000부터 PBA가 있다. 명령을 낼 때마다 쓰는 곳은 doorbell뿐이다](/images/blog/modern-recipes/diagrams/part11-09-nvme-bar0.svg)

자주 쓰는 곳은 doorbell뿐이고, 자주 읽는 곳은 없습니다. PBA(Pending Bit Array)는 막아 둔 동안 밀린 인터럽트를 표시합니다. 같은 배치를 `lspci`에서 읽을 수 있습니다.

```text
00:03.0 Non-Volatile memory controller: Red Hat, Inc. QEMU NVM Express Controller (rev 02) (prog-if 02 [NVM Express])
	Region 0: Memory at 8000008000 (64-bit, non-prefetchable) [size=16K]
	Capabilities: [40] MSI-X: Enable+ Count=65 Masked-
		Vector table: BAR=0 offset=00002000
		PBA: BAR=0 offset=00003000
	Capabilities: [80] Express (v2) Root Complex Integrated Endpoint, IntMsgNum 0
		DevCtl:	CorrErr- NonFatalErr- FatalErr- UnsupReq-
			RlxdOrd- ExtTag- PhantFunc- AuxPwr- NoSnoop- FLReset-
			MaxPayload 128 bytes, MaxReadReq 128 bytes
	Kernel driver in use: nvme
```

- **`non-prefetchable`** — 읽으면 값이 바뀌는 레지스터가 있을 수 있으니 미리 읽거나 쓰기를 합치지 말라는 표시입니다. 레지스터와 doorbell은 여기에 둡니다. 미리 읽어도 되는 데이터 메모리만 prefetchable BAR에 둡니다.
- **`Count=65`** — vector가 65개입니다. 하나는 관리용 큐가 쓰므로 데이터 큐는 64개까지 따로 받을 수 있습니다.
- **`MaxPayload 128`** — 256이 아니라 128이면 앞의 계산에서 상한이 3.31 GB/s에서 3.05 GB/s로 내려갑니다.

주소가 `8000008000`처럼 4 GB를 넘으면 BAR 두 칸을 이어 씁니다. 한 칸만 읽으면 주소가 잘립니다. 드라이버에서는 `pci_resource_start()`를 쓰면 됩니다. 자세한 것은 [11-03](/blog/embedded/modern-recipes/part11-03-pcie-bar#bar의-비트-구성)에 있습니다.

<details>
<summary>NVMe doorbell의 주소 계산</summary>

doorbell은 `0x1000`부터 큐마다 두 개씩 놓입니다. 명령 큐(SQ)의 끝과 완료 큐(CQ)의 처음을 알리는 칸입니다. 칸의 간격은 카드마다 다를 수 있어 CAP(Controller Capabilities) 레지스터의 DSTRD(Doorbell Stride) 필드에 적혀 있습니다. 간격은 `4 << DSTRD`바이트입니다.

```c
// doorbell_offset.c — calculate offsets; never form a pointer from a null base
#include <stdint.h>
#include <stdbool.h>
static bool doorbell_offset(uint64_t cap, uint32_t qid, bool cq,
                            uint64_t bar_bytes, uint64_t *offset) {
    if (!offset || qid > 65535u) return false;
    uint64_t stride = UINT64_C(4) << ((cap >> 32) & 15u);
    uint64_t at = UINT64_C(0x1000) + (2u * (uint64_t)qid + (cq ? 1u : 0u)) * stride;
    if (at > bar_bytes || bar_bytes - at < 4) return false;
    *offset = at;
    return true;
}
```

QEMU 장치에서 드라이버를 떼고 CAP를 읽어 계산한 값입니다. [11-03의 `barmap.c`](/blog/embedded/modern-recipes/part11-03-pcie-bar#user-space에서-bar-접근)처럼 `resource0`을 매핑하고 오프셋 0과 4를 32비트씩 읽으면 CAP의 아래쪽과 위쪽 절반이 됩니다. 그 예제에서 오프셋 0x04에 쓰는 줄은 edu 전용이므로 반드시 지웁니다.

```text
CAP=0x004008200f0107ff MQES=2047 DSTRD=0 stride=4 bytes
SQ0TDBL=0x1000 CQ0HDBL=0x1004
SQ1TDBL=0x1008 CQ1HDBL=0x100c
SQ2TDBL=0x1010 CQ2HDBL=0x1014
```

DSTRD가 2인 카드라면 큐 1의 SQ doorbell은 `0x1020`으로 옮겨 갑니다. 그래서 상수로 적지 않고 CAP에서 읽습니다.

> ⚠️ CAP를 직접 읽으려고 NVMe 드라이버를 unbind하면 그 디스크가 사라집니다. 루트 파일 시스템이나 마운트한 디스크에는 하지 않습니다.

</details>

## 커널 우회는 마지막에 봅니다

VFIO는 카드를 사용자 프로그램에 통째로 넘기는 커널 기능입니다. SPDK와 DPDK는 VFIO나 UIO 위에서 인터럽트 없이 링을 계속 들여다봅니다. 인터럽트와 시스템 콜이 사라지는 대신 CPU 하나가 항상 100%입니다.

앞의 순서를 마친 뒤에 고려합니다. 레코드마다 레지스터를 읽는 카드는 커널을 우회해도 왕복 시간을 그대로 기다립니다. 묶은 뒤에도 시간이 커널의 네트워크나 블록 계층에서 나간다고 `perf top`이 보여 줄 때가 우회할 때입니다.

카드를 넘길 때는 IOMMU group 단위로 넘깁니다. 같은 group의 다른 장치가 커널 드라이버에 묶여 있으면 쓸 수 없습니다. 준비 과정은 [7-11](/blog/embedded/modern-recipes/part7-11-uio-vfio)에 있습니다.

<details>
<summary>VFIO로 BAR를 매핑하는 코드</summary>

`dev_fd`는 [7-11의 순서](/blog/embedded/modern-recipes/part7-11-uio-vfio#vfio-사용-순서-커널-문서의-예)로 얻은 장치 파일입니다. IOMMU가 없는 VM이라 실행하지는 않았습니다.

```c
struct vfio_region_info reg = {
	.argsz = sizeof(reg),
	.index = VFIO_PCI_BAR0_REGION_INDEX,
};
if (ioctl(dev_fd, VFIO_DEVICE_GET_REGION_INFO, &reg) < 0) return -1;
if (!(reg.flags & VFIO_REGION_INFO_FLAG_MMAP) || !reg.size) return -1;

void *bar0 = mmap(NULL, reg.size, PROT_READ | PROT_WRITE,
		  MAP_SHARED, dev_fd, reg.offset);
if (bar0 == MAP_FAILED) return -1;
/* ... access only allowed mmap subregions; then munmap(bar0, reg.size) ... */
```

MSI-X 테이블이 든 BAR처럼 일부만 매핑할 수 있는 경우가 있습니다. 이때 커널은 허용한 구간을 sparse mmap capability로 알려 주므로, `argsz`를 늘려 다시 묻고 그 구간만 매핑합니다.

</details>

<details>
<summary>SPDK로 NVMe를 열고 완료를 거두는 코드</summary>

SPDK v26.09 기준입니다. QEMU의 NVMe 장치에서 열기, 큐 만들기, 완료 확인, 닫기까지 실행했고 성능은 재지 않았습니다. 이 VM에는 IOMMU가 없어 VFIO 대신 UIO(`uio_pci_generic`)로 장치를 붙였습니다. 먼저 `struct spdk_env_opts`의 `opts_size`를 채우고 `spdk_env_opts_init()`과 `spdk_env_init()`을 부릅니다. 모두 닫은 뒤에는 `spdk_env_fini()`를 부릅니다.

```c
// spdk_owner.c — after spdk_env_init; one thread owns this controller/qpair
#include <spdk/nvme.h>
#include <errno.h>
#include <string.h>
struct demo {
    const char *traddr;                   // caller keeps this selected address alive
    struct spdk_nvme_ctrlr *ctrlr;
    struct spdk_nvme_qpair *qpair;
};
static bool probe_cb(void *ctx, const struct spdk_nvme_transport_id *trid,
                     struct spdk_nvme_ctrlr_opts *opts) {
    struct demo *d = ctx;
    (void)opts;
    return strcmp(trid->traddr, d->traddr) == 0;
}
static void attach_cb(void *ctx, const struct spdk_nvme_transport_id *trid,
                      struct spdk_nvme_ctrlr *ctrlr, const struct spdk_nvme_ctrlr_opts *opts) {
    struct demo *d = ctx;
    (void)trid; (void)opts;
    d->ctrlr = ctrlr;
    d->qpair = spdk_nvme_ctrlr_alloc_io_qpair(ctrlr, NULL, 0);
}
/* Stop submissions and drain/abort outstanding requests before calling close. */
static int demo_close(struct demo *d) {
    if (d->qpair) {
        int rc = spdk_nvme_ctrlr_free_io_qpair(d->qpair);
        if (rc) return rc;
        d->qpair = NULL;
    }
    if (d->ctrlr) {
        int rc = spdk_nvme_detach(d->ctrlr);
        if (rc) return rc;
        d->ctrlr = NULL;
    }
    return 0;
}
static int demo_open(struct demo *d, const struct spdk_nvme_transport_id *trid) {
    if (!d->traddr || d->ctrlr || d->qpair) return -EINVAL;
    int rc = spdk_nvme_probe(trid, d, probe_cb, attach_cb, NULL);
    if (!rc && (!d->ctrlr || !d->qpair)) rc = -ENODEV;
    if (rc) {
        int cleanup = demo_close(d);
        return cleanup ? cleanup : rc;
    }
    return 0;
}
static int demo_poll_once(struct demo *d) {
    if (!d->qpair) return -ENODEV;
    return spdk_nvme_qpair_process_completions(d->qpair, 0);
}
```

`demo_poll_once()`는 준비된 완료만 처리하고 바로 돌아옵니다. 음수를 돌려주면 반복을 멈추고 복구합니다. 큐 하나는 한 스레드만 써야 합니다.

</details>

## 무엇부터 볼까

위에서부터 확인합니다. 링크가 느리면 상한부터 낮아집니다. 예를 들어 x4가 x2로 연결되면 약 1.65 GB/s입니다. 지금 받는 양이 그보다도 낮다면 아래 줄도 함께 봅니다.

| 보이는 것 | 뜻 | 할 일 |
|---|---|---|
| `lspci -vv`의 `LnkSta`가 `LnkCap`보다 낮음 | 링크가 느리게 연결됨 | 슬롯과 배선. 낮아진 상한을 다시 계산 |
| CPU 하나가 100%, `perf annotate`에서 레지스터를 읽는 명령 부근에 시간이 몰림 | 레지스터 읽기. `readl()`은 드라이버 함수 안에 인라인되므로 `perf` 목록에 이름이 없음 | 완료 링으로 옮김 |
| `/proc/interrupts`가 레코드 수만큼 늘어남 | 하나씩 처리함 | 링이 빌 때까지 처리하고, 그래도 많으면 개수와 시간으로 묶음 |
| 인터럽트가 한 CPU에만 몰림 | vector가 하나이거나 MSI | MSI-X로 큐를 나눔 |
| CPU는 노는데 처리량이 낮음 | CPU가 원인이 아님 | 카드의 DMA 엔진, `MaxPayload`, 동시에 낸 요청 수([PCIe Ch 17](/blog/embedded/hardware/pcie/chapter17-performance#outstanding-요청과-bandwidth-delay-product)) |
| 가끔 내용이 빈 레코드 | 순서 | doorbell과 완료 확인의 순서 |

고친 뒤에는 같은 조건에서 다시 잽니다.

| 잴 것 | 도구 | 함께 적을 것 |
|---|---|---|
| 카드의 처리량 | 드라이버가 센 바이트와 시간 | 레코드 크기, 큐 수, CPU 사용률, `LnkSta` |
| NVMe의 처리량과 지연 | `fio --ioengine=io_uring`, SPDK의 `spdk_nvme_perf` | 큐 깊이, 블록 크기, p50과 p99 |
| 레지스터 읽기 | 위의 `readl()` 측정 | 보드, 링크 속도 |

## 정리

- 레코드 크기를 링크 속도로 나눈 값이 CPU가 레코드 하나에 쓸 수 있는 시간입니다. Gen3 x4에서 4 KB는 약 1.2 µs, 512바이트는 약 0.16 µs입니다.
- 상태는 카드가 호스트 메모리에 쓰게 하고, 레지스터는 데이터가 흐르는 동안 읽지 않습니다.
- 인터럽트 한 번에 링이 빌 때까지 처리합니다. 그래도 CPU가 바쁘면 인터럽트를 모으고, 늦어지는 만큼 시간 제한을 함께 둡니다.
- 그래도 모자라면 MSI-X로 큐와 CPU를 나누고, 커널 우회는 그 뒤에 봅니다.

다음 편은 [11-10 HLS](/blog/embedded/modern-recipes/part11-10-hls)입니다. 카드 안의 회로를 C++로 만드는 쪽으로 넘어갑니다.

## 참고 자료

- [Neugebauer 외, Understanding PCIe performance for end host networking](https://www.cl.cam.ac.uk/research/srg/netos/projects/pcie-bench/neugebauer2018understanding.pdf) — 3장의 링크 속도와 TLP 24바이트, 6장의 읽기 지연
- [Linux v6.12 memory-barriers.txt](https://github.com/torvalds/linux/blob/v6.12/Documentation/memory-barriers.txt#L2578-L2583) — `writel()`이 지키는 순서
- [Linux v6.12 device-io.rst](https://github.com/torvalds/linux/blob/v6.12/Documentation/driver-api/device-io.rst) — posted write와 상태 레지스터 읽기
- [Linux v6.12 msi-howto.rst](https://github.com/torvalds/linux/blob/v6.12/Documentation/PCI/msi-howto.rst) — MSI와 MSI-X의 개수와 CPU 배치
- [Linux v6.12 NVMe 드라이버](https://github.com/torvalds/linux/blob/v6.12/drivers/nvme/host/pci.c#L471) — 묶음의 마지막에만 쓰는 doorbell
- [AMD PG213](https://docs.amd.com/r/en-US/pg213-pcie4-ultrascale-plus) — "PF BARs Tab"의 prefetchable 조건, "Receive Transaction Ordering"의 Relaxed Ordering 예외
- [SPDK v26.09 nvme.h](https://github.com/spdk/spdk/blob/v26.09/include/spdk/nvme.h) — 큐와 스레드의 규칙

VM 출력은 Apple M2 Pro 위의 QEMU 11.1.3(`-M virt -accel hvf`), Debian 13 arm64, 커널 6.12.116에서 얻었습니다. 장치 옵션은 `-device nvme`와 `-device edu,dma_mask=0xffffffffff`입니다.

## 관련 항목

- [11-03: PCIe BAR](/blog/embedded/modern-recipes/part11-03-pcie-bar) — BAR의 크기와 주소를 읽는 법
- [11-07: CQ·SQ](/blog/embedded/modern-recipes/part11-07-cq-sq) — 명령 링과 doorbell 횟수
- [11-08: DMA Completion](/blog/embedded/modern-recipes/part11-08-dma-completion) — 완료 링과 인터럽트를 섞는 법
- [PCIe Ch 5: Interrupts](/blog/embedded/hardware/pcie/chapter05-interrupts) — MSI-X 테이블과 CPU 배치
- [PE 3-03: DMA Performance](/blog/embedded/performance-engineering/part3-03-dma-performance) — DMA 쪽에서 시간을 재는 법
