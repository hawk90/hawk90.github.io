---
title: "리눅스 드라이버에서 SoC의 DMA 컨트롤러 쓰기 — dmaengine으로 맡기고 기다리고 멈추기"
slug: "embedded/modern-recipes/part7-18-dmaengine-client"
date: 2026-12-31T11:20:00
description: "SoC의 DMA 컨트롤러는 dmaengine API로 빌려 씁니다. 채널 요청부터 매핑, 제출, 시작, 완료, 시간 초과까지 한 번에 복사하는 모듈을 QEMU의 Versal 보드 모델에서 돌리고, 주변장치 전송에서 달라지는 곳을 정리합니다."
series: "Modern Embedded Recipes"
seriesOrder: 157
tags: [recipes, linux, dma, dmaengine, driver]
topics: ["embedded"]
draft: true
---

## 한 줄 요약

> **`dmaengine_submit()`은 전송을 시작하지 않습니다.** 줄에 넣을 뿐이고, 시작은 `dma_async_issue_pending()`이 합니다. 기다리다 포기할 때는 `dmaengine_terminate_sync()`로 멈춘 **다음에** 버퍼를 되찾습니다.

## 어떤 상황에서 쓰나

마이크로컨트롤러에서는 DMA 레지스터를 직접 썼습니다([4-10](/blog/embedded/modern-recipes/part4-10-dma-basics)). 리눅스에서 UART나 FPGA용 드라이버를 쓰면서 SoC의 DMA 컨트롤러를 쓰려고 하면 사정이 다릅니다. 그 컨트롤러에는 이미 드라이버가 있고, 몇 개뿐인 채널을 오디오와 SPI와 UART가 나눠 씁니다. 내 드라이버가 레지스터를 직접 건드리면 남의 전송을 망가뜨립니다.

그래서 커널은 컨트롤러 드라이버와 쓰는 쪽 사이에 dmaengine이라는 공통 API를 둡니다. 우리는 채널을 하나 빌려 "여기서 저기로 이만큼"을 맡깁니다. 장치가 자기 DMA를 갖고 있으면(PCIe 카드나 이더넷 MAC이 흔히 그렇습니다) dmaengine이 필요 없습니다. 그때는 버퍼만 매핑해서 장치 레지스터에 주소를 씁니다([8-04](/blog/embedded/modern-recipes/part8-04-dma-allocator)).

### 실습 환경

QEMU 11.2.0의 `xlnx-versal-virt` 보드에는 AMD의 DMA 컨트롤러(`xlnx,zynqmp-dma-1.0`) 모델이 여덟 개 있습니다. 여기에 Debian 13의 커널 `6.12.123+deb13-arm64`를 올렸습니다. 이 커널에는 해당 드라이버가 꺼져 있어서 v6.12의 [`zynqmp_dma.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/dma/xilinx/zynqmp_dma.c)를 모듈로 따로 빌드했습니다.

이 컨트롤러가 하는 일은 메모리에서 메모리로 복사하는 것입니다. 레지스터와 인터럽트는 모델이 흉내 내지만 캐시와 시간은 흉내 내지 않습니다. 그러니 매핑을 빼먹어도 여기서는 맞게 나올 수 있고, 속도도 말할 수 없습니다.

## 여섯 단계

복사 하나를 맡기는 함수 전체입니다. `forget_issue`는 틀린 경우를 보려고 넣은 모듈 인자입니다.

```c
static int dma_copy(struct dma_chan *chan, void *dst, void *src, size_t n)
{
	struct device *dev = dmaengine_get_dma_device(chan);
	struct dma_async_tx_descriptor *tx;
	DECLARE_COMPLETION_ONSTACK(done);
	dma_addr_t s, d;
	dma_cookie_t cookie;
	int rc = 0;

	/* 1. Hand both buffers to the device. */
	s = dma_map_single(dev, src, n, DMA_TO_DEVICE);
	if (dma_mapping_error(dev, s))
		return -ENOMEM;
	d = dma_map_single(dev, dst, n, DMA_FROM_DEVICE);
	if (dma_mapping_error(dev, d)) {
		rc = -ENOMEM;
		goto unmap_src;
	}

	/* 2. Describe the transfer. */
	tx = dmaengine_prep_dma_memcpy(chan, d, s, n,
				       DMA_PREP_INTERRUPT | DMA_CTRL_ACK);
	if (!tx) {
		rc = -EBUSY;
		goto unmap_dst;
	}
	tx->callback = copy_done;
	tx->callback_param = &done;

	/* 3. Put it in the queue, 4. start the queue. */
	cookie = dmaengine_submit(tx);
	rc = dma_submit_error(cookie);
	if (rc)
		goto unmap_dst;
	if (!forget_issue)
		dma_async_issue_pending(chan);

	/* 5. Wait, but not forever. */
	if (!wait_for_completion_timeout(&done, msecs_to_jiffies(1000))) {
		pr_err("dmacopy: timeout, status=%d\n",
		       dma_async_is_tx_complete(chan, cookie, NULL, NULL));
		dmaengine_terminate_sync(chan);	/* before unmap and return */
		rc = -ETIMEDOUT;
	}

	/* 6. Take the buffers back. Only now may the CPU read dst. */
unmap_dst:
	dma_unmap_single(dev, d, n, DMA_FROM_DEVICE);
unmap_src:
	dma_unmap_single(dev, s, n, DMA_TO_DEVICE);
	return rc;
}
```

헷갈리기 쉬운 곳만 짚습니다.

- **매핑에 쓰는 `dev`는 내 장치가 아니라 DMA 컨트롤러입니다.** 메모리를 읽고 쓰는 쪽이 컨트롤러이기 때문입니다. IOMMU가 있거나 닿는 주소 범위가 다르면 내 장치로 매핑한 주소는 틀립니다.
- **방향은 메모리 쪽에서 봅니다.** 장치가 읽어 갈 `src`는 `DMA_TO_DEVICE`, 장치가 채울 `dst`는 `DMA_FROM_DEVICE`입니다. 메모리끼리의 복사라서 둘 다 나옵니다.
- **버퍼는 `kmalloc()`으로 얻습니다.** 스택이나 `vmalloc()`으로 얻은 주소는 `dma_map_single()`에 넣을 수 없습니다.
- **제출한 뒤에는 `tx`를 만지지 않습니다.** 그때부터 디스크립터의 주인은 DMA 드라이버입니다. 나중에 상태를 물을 때는 `cookie`를 씁니다.

3번과 4번이 나뉜 이유는 여러 개를 먼저 줄 세우고 한꺼번에 출발시키기 위해서입니다([client.rst](https://github.com/torvalds/linux/blob/v6.12/Documentation/driver-api/dmaengine/client.rst)). 카메라나 오디오처럼 전송이 이어질 때는 다음 버퍼를 미리 줄에 넣어 빈틈을 없앱니다([PE 6-04](/blog/embedded/performance-engineering/part6-04-case-dma-tuning)).

## 시작을 잊으면

64 KiB를 복사하되 `dma_async_issue_pending()`을 빼고 돌렸습니다.

```text
$ insmod dmacopy.ko forget_issue=1
insmod: ERROR: could not insert module dmacopy.ko: Connection timed out
dmacopy: using dma0chan0 of ffaf0000.dma
dmacopy: timeout, status=1
dmacopy: rc=-110, buffers DIFFER
```

오류를 돌려준 함수는 하나도 없었습니다. `status=1`은 [`DMA_IN_PROGRESS`](https://github.com/torvalds/linux/blob/v6.12/include/linux/dmaengine.h#L37-L43)인데, 실제로는 시작도 하지 않은 전송입니다. 상태만으로는 "진행 중"과 "출발 전"을 가리지 못합니다. `/proc/interrupts`에서 `zynqmp-dma`의 횟수를 보면 0입니다. **시간 초과인데 DMA 인터럽트가 하나도 늘지 않았다면 시작했는지부터 봅니다.**

빠진 줄을 넣으면 맞게 복사되고, 인터럽트도 하나 늘어납니다. 시간 초과 뒤에 같은 채널을 다시 썼는데 정상이므로 정리도 제대로 됐습니다.

```text
$ insmod dmacopy.ko
dmacopy: using dma0chan0 of ffaf0000.dma
dmacopy: rc=0, buffers match
$ grep zynqmp-dma /proc/interrupts | head -1
 23:          1          0     GICv3  99 Level     zynqmp-dma
```

## 포기할 때의 순서

시간 초과는 CPU가 기다리기를 그만뒀다는 뜻이고, 장치는 아직 쓰고 있을지 모릅니다. 이때 버퍼를 풀고 `kfree()`까지 하면 그 메모리를 새로 받은 엉뚱한 곳이 덮어써집니다. 이 예제는 하나를 더 망가뜨립니다. `done`이 스택에 있어서, 늦게 온 콜백이 이미 돌아간 함수의 스택에 `complete()`를 부르게 됩니다.

`dmaengine_terminate_sync()`는 전송을 멈추고 돌고 있던 콜백이 끝나기까지 기다립니다. 그래서 그 뒤에는 버퍼와 `done`을 버려도 됩니다. 대신 잠들 수 있으므로 인터럽트 처리기나 콜백 안에서는 부르지 못합니다. 거기서 멈춰야 하면 `dmaengine_terminate_async()`를 부르고, 메모리를 풀기 전에 스레드에서 `dmaengine_synchronize()`를 부릅니다. 예전 코드에 많은 `dmaengine_terminate_all()`은 새 코드에 쓰지 않습니다.

늦게 온 콜백이 메모리를 망가뜨리는 모습은 재현하지 않았습니다. 위의 규칙은 client.rst의 Terminate APIs 절에 있습니다.

또 하나, `callback`은 끝났다는 것만 알려 줍니다. 읽기나 쓰기가 실패했는지 알려면 [`callback_result`](https://github.com/torvalds/linux/blob/v6.12/include/linux/dmaengine.h#L545-L558)를 씁니다. 컨트롤러 드라이버가 결과를 채워 주는지는 그 드라이버에서 확인합니다.

## 주변장치와 주고받을 때

UART나 SPI의 FIFO로 보내는 전송은 두 곳이 달라집니다. 나머지 매핑, 제출, 시작, 대기, 중단은 같습니다. 이 부분은 돌려 보지 않았고, v6.12의 PL011 UART 드라이버에서 옮겼습니다.

첫째, 채널을 아무거나 받지 않고 **이름으로 요청합니다.** 몇 번 요청 신호가 내 UART에 연결됐는지는 칩을 만들 때 정해지므로 디바이스 트리에 적습니다. 번호는 칩의 매뉴얼에 있습니다.

```dts
&uart1 {
	dmas = <&dmac 2>, <&dmac 3>;	/* request lines, from the SoC manual */
	dma-names = "tx", "rx";
};
```

둘째, FIFO의 주소와 폭을 `dmaengine_slave_config()`로 알려 줍니다. [`pl011_dma_probe()`](https://github.com/torvalds/linux/blob/v6.12/drivers/tty/serial/amba-pl011.c#L389-L431)에서 줄인 것입니다.

```c
	struct dma_slave_config tx_conf = {
		.dst_addr = uap->port.mapbase +
				 pl011_reg_to_offset(uap, REG_DR),
		.dst_addr_width = DMA_SLAVE_BUSWIDTH_1_BYTE,
		.direction = DMA_MEM_TO_DEV,
		.dst_maxburst = uap->fifosize >> 1,
	};

	chan = dma_request_chan(dev, "tx");
	/* ... -EPROBE_DEFER: try again later ... */
	dmaengine_slave_config(chan, &tx_conf);
```

`dst_addr`에는 `ioremap()`이 돌려준 포인터가 아니라 **물리 주소**가 들어갑니다. DMA 컨트롤러는 CPU의 가상 주소를 모릅니다. 이후 [`pl011_dma_tx_refill()`](https://github.com/torvalds/linux/blob/v6.12/drivers/tty/serial/amba-pl011.c#L586-L652)이 버퍼를 매핑하고 `dmaengine_prep_slave_single()`에 `DMA_MEM_TO_DEV`를 넘깁니다. 매핑의 방향(`DMA_TO_DEVICE`)과 이름이 비슷하지만 다른 열거형입니다.

## 채널을 못 받으면

컨트롤러 드라이버를 올리기 전에 모듈을 넣어 봤습니다.

```text
insmod: ERROR: could not insert module dmacopy.ko: Unknown error 517
dmacopy: no channel: -EPROBE_DEFER
```

`-EPROBE_DEFER`(517)는 "아직 없으니 나중에 다시 오라"는 뜻입니다. 실제 드라이버의 `probe()`가 이 값을 그대로 돌려주면 커널이 나중에 다시 부릅니다. 여기서 "DMA 없음"으로 단정하고 CPU 복사로 넘어가면, 부팅 순서에 따라 어떤 날은 DMA를 쓰고 어떤 날은 안 쓰는 드라이버가 됩니다.

| 증상 | 볼 곳 |
|---|---|
| `-EPROBE_DEFER`가 계속된다 | 컨트롤러 드라이버가 커널에 있고 올라왔는지. `ls /sys/class/dma` |
| `-ENODEV`(기능으로 요청할 때) | 컨트롤러는 있는데 그 기능의 채널이 없거나 모두 사용 중 |
| `prep`이 `NULL` | 길이, 정렬, 개수가 그 컨트롤러의 한계를 넘었거나 디스크립터가 모자람 |
| 시간 초과, 인터럽트 0 | `dma_async_issue_pending()`이 빠졌는지, 요청 신호 번호가 맞는지 |
| 끝났는데 데이터가 옛것 | 매핑의 방향, `unmap` 전에 읽지 않았는지 |

## 전체 모듈

```bash
make -C /lib/modules/$(uname -r)/build M=$PWD modules   # obj-m += dmacopy.o
ls /sys/class/dma                 # empty: no DMA controller driver yet
sudo insmod dmacopy.ko
sudo dmesg | tail -2
sudo rmmod dmacopy
```

QEMU에서는 `-M xlnx-versal-virt`로 띄우고 디스크를 `virtio-blk-device`로 붙입니다. PC의 VM 대부분에는 이 채널이 없습니다. 디스크 이미지를 만드는 방법은 [PCIe Ch 1](/blog/embedded/hardware/pcie/chapter01-fundamentals#실험-환경)과 같습니다.

<details>
<summary>dmacopy.c 전체</summary>

```c title="dmacopy.c"
// SPDX-License-Identifier: GPL-2.0
/* dmacopy.c - dmaengine client: copy a buffer with the SoC's DMA controller */
#include <linux/completion.h>
#include <linux/dma-mapping.h>
#include <linux/dmaengine.h>
#include <linux/module.h>
#include <linux/random.h>
#include <linux/slab.h>

static unsigned int len = 65536;
module_param(len, uint, 0444);
static bool forget_issue;	/* wrong: submit, but never start */
module_param(forget_issue, bool, 0444);

static void copy_done(void *arg)
{
	complete(arg);
}

static int dma_copy(struct dma_chan *chan, void *dst, void *src, size_t n)
{
	struct device *dev = dmaengine_get_dma_device(chan);
	struct dma_async_tx_descriptor *tx;
	DECLARE_COMPLETION_ONSTACK(done);
	dma_addr_t s, d;
	dma_cookie_t cookie;
	int rc = 0;

	/* 1. Hand both buffers to the device. */
	s = dma_map_single(dev, src, n, DMA_TO_DEVICE);
	if (dma_mapping_error(dev, s))
		return -ENOMEM;
	d = dma_map_single(dev, dst, n, DMA_FROM_DEVICE);
	if (dma_mapping_error(dev, d)) {
		rc = -ENOMEM;
		goto unmap_src;
	}

	/* 2. Describe the transfer. */
	tx = dmaengine_prep_dma_memcpy(chan, d, s, n,
				       DMA_PREP_INTERRUPT | DMA_CTRL_ACK);
	if (!tx) {
		rc = -EBUSY;
		goto unmap_dst;
	}
	tx->callback = copy_done;
	tx->callback_param = &done;

	/* 3. Put it in the queue, 4. start the queue. */
	cookie = dmaengine_submit(tx);
	rc = dma_submit_error(cookie);
	if (rc)
		goto unmap_dst;
	if (!forget_issue)
		dma_async_issue_pending(chan);

	/* 5. Wait, but not forever. */
	if (!wait_for_completion_timeout(&done, msecs_to_jiffies(1000))) {
		pr_err("dmacopy: timeout, status=%d\n",
		       dma_async_is_tx_complete(chan, cookie, NULL, NULL));
		dmaengine_terminate_sync(chan);	/* before unmap and return */
		rc = -ETIMEDOUT;
	}

	/* 6. Take the buffers back. Only now may the CPU read dst. */
unmap_dst:
	dma_unmap_single(dev, d, n, DMA_FROM_DEVICE);
unmap_src:
	dma_unmap_single(dev, s, n, DMA_TO_DEVICE);
	return rc;
}

static int __init dmacopy_init(void)
{
	struct dma_chan *chan;
	dma_cap_mask_t mask;
	void *src, *dst;
	int rc = -ENOMEM;

	dma_cap_zero(mask);
	dma_cap_set(DMA_MEMCPY, mask);
	chan = dma_request_chan_by_mask(&mask);
	if (IS_ERR(chan)) {
		pr_err("dmacopy: no channel: %pe\n", chan);
		return PTR_ERR(chan);
	}
	pr_info("dmacopy: using %s of %s\n", dma_chan_name(chan),
		dev_name(chan->device->dev));

	src = kmalloc(len, GFP_KERNEL);		/* not vmalloc, not the stack */
	dst = kzalloc(len, GFP_KERNEL);
	if (src && dst) {
		get_random_bytes(src, len);
		rc = dma_copy(chan, dst, src, len);
		pr_info("dmacopy: rc=%d, %s\n", rc,
			memcmp(src, dst, len) ? "buffers DIFFER" : "buffers match");
	}
	kfree(dst);
	kfree(src);
	dma_release_channel(chan);
	return rc;
}

static void __exit dmacopy_exit(void)
{
}

module_init(dmacopy_init);
module_exit(dmacopy_exit);
MODULE_DESCRIPTION("dmaengine memcpy client");
MODULE_LICENSE("GPL");
```

</details>

매핑과 인터럽트 처리에도 시간이 들므로 작은 복사를 맡겨서는 이득이 없을 수 있습니다. 이 모듈은 API를 익히는 용도이고, 드라이버에서는 주로 주변장치의 FIFO를 오래 채우고 비우는 일을 맡깁니다.

## 정리

- 채널을 빌리고, 컨트롤러의 `dev`로 매핑하고, `prep`, `submit`, `issue_pending` 순서로 맡깁니다.
- 기다릴 때는 시간 제한을 두고, 넘으면 `dmaengine_terminate_sync()` 다음에 버퍼를 풉니다.
- 주변장치 전송은 디바이스 트리의 `dmas`로 채널을 고르고 FIFO의 물리 주소를 설정합니다.
- 시간 초과가 나면 DMA 인터럽트의 횟수를 먼저 봅니다.

## 다음 편

7-19에서는 SocketCAN으로 CAN 프레임을 주고받습니다.

## 관련 항목

- [4-10: DMA 기초](/blog/embedded/modern-recipes/part4-10-dma-basics) — 레지스터로 직접 맡기는 경우와 버퍼의 주인
- [8-04: DMA allocator](/blog/embedded/modern-recipes/part8-04-dma-allocator) — 매핑이 하는 일과 `CONFIG_DMA_API_DEBUG`
- [PE 6-04: DMA 튜닝 사례](/blog/embedded/performance-engineering/part6-04-case-dma-tuning) — 버퍼를 몇 개 줄 세울까
