---
title: "PCIe BAR 매핑 분석 — Config Space·Enumeration·MMIO 접근"
slug: "embedded/modern-recipes/part11-03-pcie-bar"
date: 2026-04-20T09:02:00
description: "FPGA 카드에 첫 드라이버를 붙였더니 레지스터가 모두 0xffffffff이거나, DMA는 끝났다는데 버퍼가 그대로입니다. 두 증상을 COMMAND 레지스터의 두 비트로 나누고, 드라이버가 스스로 이유를 말하게 만듭니다."
series: "Modern Embedded Recipes"
seriesOrder: 125
tags: [recipes, pcie, bar, mmio, enumeration]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **CPU가 장치의 레지스터를 읽는 길과 장치가 메모리에 쓰는 길은 스위치가 따로 있습니다.** 레지스터가 모두 `0xffffffff`면 앞의 길을, DMA가 끝났는데 버퍼가 그대로면 뒤의 길을 봅니다. 두 스위치는 가장 먼저 볼 곳이고, 유일한 원인은 아닙니다.

## 어떤 상황에서 쓰나

FPGA로 만든 PCIe 카드를 꽂고 첫 드라이버를 올립니다. `lspci`에는 카드가 보입니다. 그런데 둘 중 하나를 만납니다.

- 레지스터를 읽으면 어느 오프셋이나 `0xffffffff`입니다.
- 레지스터는 잘 읽힙니다. DMA를 시키면 상태 레지스터도 완료라고 합니다. 그런데 받은 버퍼에 데이터가 없습니다.

두 경우 모두 커널 로그가 조용할 수 있습니다. 회로를 의심하기 전에 드라이버에서 볼 곳이 있습니다. 카드의 설정 공간(config space)에 있는 COMMAND 레지스터의 두 비트입니다.

![CPU의 드라이버가 장치 레지스터로 가는 길에는 COMMAND 비트 1 Memory Space가, 장치의 DMA 엔진이 호스트 메모리로 가는 길에는 비트 2 Bus Master가 있다. 앞이 꺼지면 0xffffffff가 읽히고 뒤가 꺼지면 버퍼가 그대로 남는다](/images/blog/modern-recipes/diagrams/part11-03-two-switches.svg)

이 글은 장치 하나로 두 증상을 모두 만들어 보고, 드라이버가 원인을 스스로 말하게 합니다.

### 실습 환경

카드 대신 QEMU 11.2.0에 들어 있는 교육용 PCI 장치 **edu**를 씁니다. 1 MB짜리 레지스터 공간과 DMA 엔진이 있어 첫 드라이버를 연습하기 좋습니다. QEMU 명령에 `-device edu,dma_mask=0xffffffffff`가 있으면 생깁니다. Debian VM을 띄우는 명령의 예는 [PCIe Ch 1](/blog/embedded/hardware/pcie/chapter01-fundamentals#실험-환경)에 있습니다. 그 명령에는 `dma_mask`가 없는 edu가 이미 있으므로, 하나를 더하지 말고 `-device edu,id=edu0,bus=dp1` 뒤에 `,dma_mask=0xffffffffff`를 붙입니다. 둘이 되면 모듈이 양쪽에 붙어, 28비트까지만 내는 쪽이 엉뚱한 주소로 DMA를 합니다. 장치 구성이 달라 번호는 다르게 나옵니다. PCIe Ch 1의 VM에서 edu는 `06:00.0`이고, `00:03.0`은 NVMe 앞의 root port입니다. `lspci -d 1234:11e8`로 찾은 번호를 아래 명령과 `barmap`의 경로에 넣습니다. **번호를 바꾸지 않고 `setpci`를 치면 다른 장치가 꺼집니다.** VM은 `-M virt`, Debian 13 arm64, 커널 `6.12.123+deb13-arm64`, gcc 14.2.0입니다. 커널 소스 링크는 v6.12입니다.

셸 출력과 모듈의 로그는 모두 이런 VM에서 나온 것입니다. NVMe의 BAR와 부팅 로그, 끝의 sparse 출력은 같은 구성의 앞선 판(QEMU 11.1.3, 커널 6.12.116)에서 받았습니다. 실제 카드에서는 돌리지 않았습니다.

## 설정 공간에서 세 곳을 먼저 봅니다

설정 공간은 PCI 장치마다 있는 작은 레지스터 묶음입니다. 드라이버가 없어도 읽히므로 출발점으로 좋습니다. `00:03.0`은 버스 0, 장치 3, 기능 0이라는 뜻이고 BDF(Bus:Device.Function)라고 부릅니다.

```text
$ lspci -s 00:03.0 -xxx
00:03.0 Unclassified device [00ff]: Device 1234:11e8 (rev 10)
00: 34 12 e8 11 00 00 10 00 10 00 ff 00 00 00 00 00
10: 00 00 00 10 00 00 00 00 00 00 00 00 00 00 00 00
20: 00 00 00 00 00 00 00 00 00 00 00 00 f4 1a 00 11
30: 00 00 00 00 40 00 00 00 00 00 00 00 ff 01 00 00
```

낮은 바이트가 앞에 옵니다. 첫 드라이버에 필요한 것은 세 곳입니다.

| 오프셋 | 덤프의 값 | 뜻 |
|---|---|---|
| 0x00 | `0x1234`, `0x11e8` | Vendor ID와 Device ID. 드라이버의 `id_table`과 맞춰 봄 |
| 0x04 | `0x0000` | COMMAND. 비트 1은 Memory Space, 비트 2는 Bus Master. 지금은 둘 다 꺼짐 |
| 0x10 | `0x10000000` | BAR0. 장치의 레지스터가 놓인 주소 |

나머지 필드는 [PCIe Ch 3](/blog/embedded/hardware/pcie/chapter03-config-space)에 있습니다.

## BAR의 비트 구성

BAR(Base Address Register)는 장치가 필요한 주소 공간의 크기를 알리고, 소프트웨어가 시작 주소를 적는 레지스터입니다. 아래쪽 네 비트는 주소가 아니라 종류입니다([`include/uapi/linux/pci_regs.h`](https://github.com/torvalds/linux/blob/v6.12/include/uapi/linux/pci_regs.h#L102-L113)).

| 비트 | 뜻 |
|---|---|
| 0 | 0이면 메모리, 1이면 I/O 포트 |
| 2:1 | `00`이면 32비트, `10`이면 64비트 주소 |
| 3 | prefetchable. 읽어도 상태가 바뀌지 않는 영역 |

64비트 BAR는 다음 칸을 주소의 위쪽 절반으로 씁니다. 같은 VM의 NVMe가 그렇습니다.

```text
$ setpci -s 02:00.0 BASE_ADDRESS_0 BASE_ADDRESS_1
10300004
00000000
$ lspci -s 02:00.0 -v | grep "Memory at"
	Memory at 10300000 (64-bit, non-prefetchable) [size=16K]
```

끝의 `4`가 64비트라는 표시입니다. 그래서 드라이버는 BAR를 직접 읽지 않고 `pci_resource_start()`로 주소를 받습니다. 종류 비트를 지우고 두 칸을 합친 값이며, host bridge가 주소를 바꾸는 보드에서도 CPU가 쓸 수 있는 주소입니다.

크기는 어떻게 알까요? 장치는 크기보다 작은 자리의 주소 비트를 0으로 고정합니다. BAR에 모두 1을 쓰고 읽으면 edu는 `0xfff00000`을 돌려줍니다. 바꿀 수 있는 가장 낮은 비트가 `0x00100000`이므로 1 MB입니다. 부팅할 때 커널이 하는 일이고 드라이버가 할 일은 없습니다. 손으로 재는 절차와 되돌리는 방법은 [PCIe Ch 4](/blog/embedded/hardware/pcie/chapter04-bar-mmio#크기는-1을-써-보고-압니다)에 있습니다.

FPGA 카드라면 이 크기를 정하는 쪽은 회로입니다. PCIe IP에 설정한 BAR 크기와 `lspci`의 `[size=]`가 다르면 예상한 bitstream이 올라가지 않은 것입니다.

## 주소는 부팅할 때 정해집니다

시스템은 버스를 훑어 장치를 찾고, BAR의 크기를 재고, 겹치지 않게 주소를 나눠 줍니다. 이 과정이 enumeration입니다. VM의 부팅 로그에서 edu만 골랐습니다.

```text
[    0.358611] pci 0000:00:03.0: [1234:11e8] type 00 class 0x00ff00 conventional PCI endpoint
[    0.359597] pci 0000:00:03.0: BAR 0 [mem 0x10400000-0x104fffff]
[    0.387651] pci 0000:00:03.0: BAR 0 [mem 0x10000000-0x100fffff]: assigned
```

펌웨어는 BAR0를 `0x10400000`에 두었고 Linux가 `0x10000000`으로 옮겼습니다. **주소를 코드에 적어 두면 안 되는 이유입니다.**

주소를 받지 못하는 장치도 있습니다. 부팅이 끝난 뒤에 FPGA를 구우면 enumeration 때 카드가 없었으므로 `lspci`에도 나오지 않습니다. 이미 있던 카드를 다시 구우면 반대로 `lspci`에는 옛 주소가 남고 카드의 BAR만 지워질 수 있습니다. 뒤의 경우가 `0xffffffff`의 한 원인이고, 아래에서 드라이버가 찾아냅니다.

## Linux 드라이버 — BAR 매핑

아래 모듈은 BAR0를 매핑해 ID 레지스터를 읽습니다. 그다음 `0x04`에 값을 쓰고 비트가 뒤집혀 돌아오는지 봅니다. `pcim_`으로 시작하는 함수는 드라이버가 떨어질 때 자원을 알아서 돌려줍니다.

```c
#include <linux/module.h>
#include <linux/pci.h>

#define EDU_REG_ID        0x00   /* RO: 0xRRrr00ed */
#define EDU_REG_LIVENESS  0x04   /* RW: reads back ~(last write) */

// edu_bar.c — MMIO-only managed driver; no DMA bus mastering needed
static int edu_probe(struct pci_dev *pdev, const struct pci_device_id *id)
{
	void __iomem *mmio;
	int rc;

	rc = pcim_enable_device(pdev);
	if (rc)
		return rc;

	if (!(pci_resource_flags(pdev, 0) & IORESOURCE_MEM) ||
	    pci_resource_len(pdev, 0) < 8)
		return -ENODEV;

	mmio = pcim_iomap_region(pdev, 0, "edu_bar");
	if (IS_ERR(mmio))
		return PTR_ERR(mmio);

	dev_info(&pdev->dev, "BAR0 %pR\n", &pdev->resource[0]);
	dev_info(&pdev->dev, "id=0x%08x\n", readl(mmio + EDU_REG_ID));

	writel(0x12345678, mmio + EDU_REG_LIVENESS);
	dev_info(&pdev->dev, "liveness: wrote 0x12345678, read 0x%08x\n",
		 readl(mmio + EDU_REG_LIVENESS));

	if (readl(mmio + EDU_REG_LIVENESS) != (u32)~0x12345678u)
		return -EIO;
	return 0;
}

static const struct pci_device_id edu_ids[] = {
	{ PCI_DEVICE(0x1234, 0x11e8) },
	{ }
};
MODULE_DEVICE_TABLE(pci, edu_ids);

static struct pci_driver edu_driver = {
	.name     = "edu_bar",
	.id_table = edu_ids,
	.probe    = edu_probe,
};
module_pci_driver(edu_driver);
MODULE_DESCRIPTION("Managed EDU BAR liveness example");
MODULE_LICENSE("GPL");
```

`obj-m += edu_bar.o` 한 줄을 담은 `Makefile`을 옆에 두고 빌드해 올립니다. Debian에서는 `sudo apt install build-essential linux-headers-$(uname -r) pciutils`로 준비합니다.

```bash
make -C /lib/modules/$(uname -r)/build M=$PWD modules
sudo insmod edu_bar.ko
sudo dmesg | tail -4
sudo grep edu_bar /proc/iomem
```

```text
edu_bar 0000:00:03.0: enabling device (0000 -> 0002)
edu_bar 0000:00:03.0: BAR0 [mem 0x10000000-0x100fffff]
edu_bar 0000:00:03.0: id=0x010000ed
edu_bar 0000:00:03.0: liveness: wrote 0x12345678, read 0xedcba987
    10000000-100fffff : edu_bar
```

첫 줄이 이 글의 첫 스위치입니다. `pcim_enable_device()`가 COMMAND를 `0000`에서 `0002`로 바꿔 Memory Space를 켰습니다. 이미 켜져 있었다면 이 줄은 나오지 않습니다([`drivers/pci/setup-res.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/setup-res.c#L523-L526)).

직접 만드는 카드에도 이런 레지스터 두 개를 넣어 두면 좋습니다. 값이 정해진 ID는 "읽기가 되는가"를, 쓴 값을 뒤집어 돌려주는 레지스터는 "쓰기도 되는가"를 알려 줍니다. 쓴 값을 그대로 돌려주는 것보다 뒤집는 편이 낫습니다. 뒤집힌 값은 장치의 회로를 거쳐야만 나오기 때문입니다.

자주 보이는 옛 함수 `pcim_iomap_regions()`와 `pcim_iomap_table()`은 v6.12에서 쓰지 말라고 표시됐습니다([`pcim_iomap_regions()`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/devres.c#L789), [`pcim_iomap_table()`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/devres.c#L548-L563)). 위의 `pcim_iomap_region()`은 v6.12에서 쓸 수 있습니다. 더 오래된 커널이면 자신의 소스에서 먼저 찾아봅니다.

## User space에서 BAR 접근

드라이버를 짜기 전에 레지스터 몇 개만 읽어 보고 싶을 때가 있습니다. sysfs의 `resource0` 파일을 `mmap()`하면 됩니다([`Documentation/PCI/sysfs-pci.rst`](https://github.com/torvalds/linux/blob/v6.12/Documentation/PCI/sysfs-pci.rst)). `gcc -Wall -O2 barmap.c -o barmap`으로 빌드하고, 아래의 `setpci`와 함께 root로 실행합니다. 경로의 `0000:00:03.0`이 다르면 자신의 `resource0` 경로를 인자로 줍니다.

> ⚠️ 오프셋 `0x04`에 쓰는 줄은 edu 전용입니다. 다른 장치에서는 지웁니다. 드라이버가 쓰는 중인 장치도 건드리지 않습니다.

```c
// barmap.c — Linux little-endian edu demonstration, not a portable MMIO library
#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <sys/mman.h>
#include <unistd.h>

int main(int argc, char **argv)
{
	const char *path = argc > 1 ? argv[1]
		: "/sys/bus/pci/devices/0000:00:03.0/resource0";
	int fd = open(path, O_RDWR | O_SYNC);
	if (fd < 0) { perror("open"); return 1; }

	volatile uint32_t *bar = mmap(NULL, 4096, PROT_READ | PROT_WRITE,
				      MAP_SHARED, fd, 0);
	if (bar == MAP_FAILED) { perror("mmap"); close(fd); return 1; }

	printf("id       = 0x%08x\n", bar[0x00 / 4]);
	bar[0x04 / 4] = 0xcafef00d;
	printf("liveness = 0x%08x\n", bar[0x04 / 4]);

	munmap((void *)bar, 4096);
	close(fd);
	return 0;
}
```

`edu_bar`를 아직 올리지 않은 새 VM에서는 COMMAND가 0이고, 이때 돌리면 첫 증상이 나옵니다. 이미 올린 적이 있다면 모듈을 내려도 Memory Space는 켜져 있으므로, `setpci -s 00:03.0 COMMAND=0000:0002`로 끄고 돌립니다.

```text
$ setpci -s 00:03.0 COMMAND
0000
$ ./barmap
id       = 0xffffffff
liveness = 0xffffffff
$ setpci -s 00:03.0 COMMAND=0002:0002
$ ./barmap
id       = 0x010000ed
liveness = 0x35010ff2
```

`mmap()`은 두 번 다 성공했습니다. 주소를 잇는 것과 장치가 그 주소에 대답하는 것은 별개입니다. `COMMAND=0002:0002`는 비트 1만 1로 바꾸라는 뜻입니다. `0xcafef00d`를 뒤집으면 `0x35010ff2`이므로 쓰기도 됐습니다.

`0xffffffff`가 어디서나 나오는 것은 아닙니다. 대답 없는 읽기를 CPU 예외로 돌려주는 SoC도 있습니다. 32비트 커널의 i.MX6 PCIe 드라이버는 그 예외를 받아 읽은 값을 모두 1로 바꿔 줍니다([`drivers/pci/controller/dwc/pci-imx6.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/controller/dwc/pci-imx6.c#L520-L552)). 이런 처리가 없는 보드에서는 같은 원인이 `0xffffffff` 대신 예외로 나타납니다.

`volatile`은 컴파일러가 접근을 없애지 못하게 할 뿐, 메모리와 레지스터 사이의 순서는 지켜 주지 않습니다. DMA까지 하는 프로그램은 [7-11의 VFIO](/blog/embedded/modern-recipes/part7-11-uio-vfio)를 씁니다.

## `0xffffffff`의 이유를 드라이버가 말하게 합니다

`pcim_enable_device()`를 부른 드라이버에서도 `0xffffffff`가 나올 수 있습니다. 다행히 설정 공간은 다른 길로 읽으므로, 레지스터가 조용해도 대답하는 경우가 많습니다. 거기서 이유를 묻습니다. `edu_probe()` 위에 넣습니다.

```c
/* Config space still answers when MMIO does not, so ask it why. */
static const char *bar_silent_reason(struct pci_dev *pdev, int bar)
{
	int reg = PCI_BASE_ADDRESS_0 + 4 * bar;
	struct pci_bus_region want;
	u32 lo, hi = 0;
	u16 vendor, cmd, pm = 0;

	pci_read_config_word(pdev, PCI_VENDOR_ID, &vendor);
	if (PCI_POSSIBLE_ERROR(vendor))
		return "config space is silent too: link or device is gone";

	pcibios_resource_to_bus(pdev->bus, &want, &pdev->resource[bar]);
	pci_read_config_dword(pdev, reg, &lo);
	if (pci_resource_flags(pdev, bar) & IORESOURCE_MEM_64)
		pci_read_config_dword(pdev, reg + 4, &hi);
	if ((lo & (u32)PCI_BASE_ADDRESS_MEM_MASK) != lower_32_bits(want.start) ||
	    hi != upper_32_bits(want.start))
		return "BAR lost its address: device was reset behind the kernel";

	pci_read_config_word(pdev, PCI_COMMAND, &cmd);
	if (!(cmd & PCI_COMMAND_MEMORY))
		return "Memory Space bit is off";

	if (pdev->pm_cap)
		pci_read_config_word(pdev, pdev->pm_cap + PCI_PM_CTRL, &pm);
	if (pm & PCI_PM_CTRL_STATE_MASK)
		return "device is not in D0";

	return "config space is fine: check the bridge window, then the device";
}
```

매핑한 직후에 이렇게 부릅니다.

```c
	if (PCI_POSSIBLE_ERROR(readl(mmio + EDU_REG_ID))) {
		dev_err(&pdev->dev, "BAR0: %s\n", bar_silent_reason(pdev, 0));
		return -ENODEV;
	}
```

질문의 순서에 이유가 있습니다. 장치가 초기화되면 BAR와 COMMAND가 함께 지워집니다. COMMAND부터 보면 "비트가 꺼졌다"고만 나오고, 그 비트를 켜도 BAR에 주소가 없어 여전히 조용합니다. 그래서 BAR를 먼저 커널이 정한 주소와 비교합니다.

| 메시지 | 고칠 곳 |
|---|---|
| `link or device is gone` | 카드의 전원과 리셋, FPGA가 구워졌는지. suspend 뒤라면 전원까지 끊긴 D3cold일 수도 있음. 그다음 [PCIe Ch 16의 순서](/blog/embedded/hardware/pcie/chapter16-troubleshooting) |
| `device was reset behind the kernel` | 카드를 다시 굽거나 리셋한 뒤 그대로 썼음. 드라이버를 내리고 장치를 [remove, rescan](/blog/embedded/hardware/pcie/chapter10-linux-basics#remove와-rescan--장치-객체를-다시-만들기) |
| `Memory Space bit is off` | `pcim_enable_device()`를 부르지 않았거나 반환값을 보지 않음 |
| `device is not in D0` | 설정 공간은 대답하는 저전력 상태(D3hot 등). `probe()`보다는 suspend한 장치를 깨우기 전에 읽을 때 나옴 |
| `check the bridge window, then the device` | 카드의 설정은 정상. SoC 보드라면 먼저 위쪽 bridge의 window와 디바이스 트리의 `ranges`([PCIe Ch 4](/blog/embedded/hardware/pcie/chapter04-bar-mmio)). 맞다면 회로에서 이 오프셋을 맡은 블록이 있는지, 그 블록의 클록과 리셋이 살아 있는지([11-04](/blog/embedded/modern-recipes/part11-04-axi)) |

### 메시지를 일부러 만들어 봅니다

`edu_probe()`를 한 군데씩 틀리게 고쳐 올렸습니다. 셋은 각각 다음과 같습니다.

- `pcim_enable_device()`를 부르는 세 줄을 뺀 모듈
- 정상 모듈을 올리기 전에 `setpci -s 00:03.0 BASE_ADDRESS_0=0`으로 BAR를 지운 경우. 카드를 다시 구운 상황을 흉내 냅니다.
- `EDU_REG_ID`를 `0x00`이 아니라 아무 레지스터도 없는 `0x50`으로 적은 모듈

올리기 전마다 앞의 모듈을 내리고 두 비트를 껐습니다. 이 단계를 빼면 앞에서 켠 Memory Space가 남아 있어 첫 모듈도 정상으로 읽힙니다.

```bash
sudo rmmod edu_bar
sudo setpci -s 00:03.0 COMMAND=0000:0006   # Memory Space and Bus Master off
sudo insmod edu_bar.ko
```

시험할 때는 고친 곳마다 이름이 다른 모듈로 빌드했습니다. 아래와 다음 절의 로그에서는 드라이버 이름을 `edu_bar`로 통일하고 시각을 뺐습니다. 다음 절에서는 앞에 나오는 `enabling device`, `BAR0`, `id`, `liveness` 줄도 뺐습니다.

```text
edu_bar 0000:00:03.0: BAR0: Memory Space bit is off
```

```text
edu_bar 0000:00:03.0: enabling device (0000 -> 0002)
edu_bar 0000:00:03.0: BAR0: BAR lost its address: device was reset behind the kernel
```

```text
edu_bar 0000:00:03.0: enabling device (0000 -> 0002)
edu_bar 0000:00:03.0: BAR0: config space is fine: check the bridge window, then the device
```

가운데가 순서의 이유를 보여 줍니다. 커널은 BAR가 비었는데도 `enabling device`를 찍고 Memory Space를 켰습니다. COMMAND만 보면 정상인 장치입니다. BAR를 지우기 전에 `setpci -s 00:03.0 BASE_ADDRESS_0`으로 읽어 둔 값(이 VM은 `10000000`)으로 되돌리고 다시 올리면 정상으로 읽힙니다. edu에서는 이것으로 충분하지만, 실제 카드는 BAR 말고도 지워진 것이 많으므로 표처럼 remove, rescan을 합니다.

세 경우 모두 `insmod`는 성공(종료 코드 0)으로 끝납니다. 드라이버 등록은 됐고 장치 하나의 `probe()`만 실패했기 때문입니다. `-ENODEV`로 실패하면 커널이 따로 오류를 찍지도 않습니다. 그래서 이유를 `dev_err()`로 직접 남깁니다. 나머지 두 메시지(장치가 사라짐, D0가 아님)는 edu로 만들 수 없어 실행해 보지 못했습니다.

드라이버를 올리기 전에 셸에서 같은 값을 보는 방법은 [PCIe Ch 4](/blog/embedded/hardware/pcie/chapter04-bar-mmio#0xffffffff가-읽힐-때-보는-순서)에 있습니다.

64비트 BAR에서 위쪽 칸까지 비교하는 것도 필요합니다. `0x8000000000`에 놓인 BAR는 아래쪽 32비트가 원래 0이라, 한 칸만 보면 지워진 BAR와 구분되지 않습니다.

이 함수를 쓸 수 없는 경우도 있습니다. SR-IOV로 나눈 가상 장치(VF)는 정상일 때도 BAR와 Vendor ID가 비어 있습니다. 그리고 `0xffffffff`를 정말로 담고 있는 레지스터도 있으므로, 이 검사는 ID처럼 값이 정해진 레지스터에만 합니다.

## DMA는 끝났다는데 버퍼가 그대로일 때

레지스터가 읽히면 이제 반대 방향입니다. DMA(Direct Memory Access)는 장치가 CPU를 거치지 않고 메모리를 읽고 쓰는 것입니다. 이 길의 스위치가 Bus Master이고, `pci_set_master()`가 켭니다([`Documentation/PCI/pci.rst`](https://github.com/torvalds/linux/blob/v6.12/Documentation/PCI/pci.rst#L221-L224)).

이 한 줄을 빼면 어떻게 될까요? 4 KB를 `0xa5`로 채워 edu로 보냈다가 다른 버퍼로 되받는 함수 `edu_loopback()`을 만들고, `pci_set_master()`가 없는 모듈과 있는 모듈을 차례로 올렸습니다. 코드는 바로 다음 절에 있습니다.

```text
edu_bar 0000:00:03.0: loopback MISMATCH, b[0]=0x5a COMMAND=0x0002
edu_bar 0000:00:03.0: probe with driver edu_bar failed with error -5
```

```text
edu_bar 0000:00:03.0: loopback match, b[0]=0xa5 COMMAND=0x0006
```

`COMMAND`의 비트 2(`0x4`)가 빠진 쪽만 데이터가 없습니다. 이 함수는 완료가 오지 않으면 `loopback` 줄을 찍지 않고 `-ETIMEDOUT`으로 끝납니다. 줄이 찍혔으니 **장치는 두 번 모두 끝났다고 알렸습니다.** QEMU는 이 비트가 꺼지면 장치가 메모리로 가는 창을 닫고(`hw/pci/pci.c`의 `bus_master_enable_region`), edu는 접근이 성공했는지 보지 않고 완료로 표시합니다(`hw/misc/edu.c`의 `edu_dma_timer()`). 실제 카드는 다를 수 있습니다. 실패를 확인하는 DMA 엔진이면 오류 비트를 세우거나 멈춥니다. 어느 쪽인지는 IP의 문서에서 확인합니다.

MSI 인터럽트도 같은 창으로 나갑니다. MSI는 장치가 정해진 주소에 값을 쓰는 방식이기 때문입니다(QEMU `hw/pci/pci.c`의 `pci_msi_trigger()`). **데이터와 인터럽트가 함께 오지 않으면 이 비트부터 봅니다.**

### 0이 아닌 값으로 채우고 시작합니다

`b[0]=0x5a`는 받을 버퍼에 미리 채워 둔 값입니다. 이 값이 남았으니 장치는 아무것도 쓰지 않았습니다. 채워 두지 않았다면 `0x00`이 나왔을 것이고, 장치가 0을 쓴 것인지 쓰지 않은 것인지 알 수 없습니다. `dma_alloc_coherent()`가 준 버퍼는 원래 0이기 때문입니다. 그래서 보낼 값도 0도 아닌 값을 고릅니다.

```c
static int edu_copy(void __iomem *mmio, u64 src, u64 dst, u64 cmd)
{
	writeq(src, mmio + EDU_DMA_SRC);
	writeq(dst, mmio + EDU_DMA_DST);
	writeq(SZ_4K, mmio + EDU_DMA_CNT);
	writeq(cmd | EDU_DMA_RUN, mmio + EDU_DMA_CMD);
	return readq_poll_timeout(mmio + EDU_DMA_CMD, cmd,
				  !(cmd & EDU_DMA_RUN), 1000, 1000000);
}

static int edu_loopback(struct pci_dev *pdev, void __iomem *mmio)
{
	dma_addr_t a_dma, b_dma;
	u8 *a, *b;
	u16 cmd;
	int rc;

	rc = dma_set_mask_and_coherent(&pdev->dev, DMA_BIT_MASK(EDU_DMA_BITS));
	if (rc)
		return rc;
	pci_set_master(pdev);

	a = dmam_alloc_coherent(&pdev->dev, SZ_4K, &a_dma, GFP_KERNEL);
	b = dmam_alloc_coherent(&pdev->dev, SZ_4K, &b_dma, GFP_KERNEL);
	if (!a || !b)
		return -ENOMEM;
	memset(a, 0xa5, SZ_4K);
	memset(b, 0x5a, SZ_4K);          /* neither the data nor zero */

	rc = edu_copy(mmio, a_dma, EDU_BUF, 0);
	if (!rc)
		rc = edu_copy(mmio, EDU_BUF, b_dma, EDU_DMA_TO_RAM);
	if (rc) {
		pci_clear_master(pdev);  /* cut DMA before devres frees a and b */
		return rc;
	}

	pci_read_config_word(pdev, PCI_COMMAND, &cmd);
	dev_info(&pdev->dev, "loopback %s, b[0]=0x%02x COMMAND=0x%04x\n",
		 memcmp(a, b, SZ_4K) ? "MISMATCH" : "match", b[0], cmd);
	return memcmp(a, b, SZ_4K) ? -EIO : 0;
}
```

`EDU_REG_ID`를 정의한 곳에 다음을 더하고, `edu_probe()`의 마지막 `return 0;`을 `return edu_loopback(pdev, mmio);`로 바꿉니다.

> ⚠️ `EDU_DMA_BITS`의 40은 QEMU를 `-device edu,dma_mask=0xffffffffff`로 띄웠을 때만 맞습니다. 옵션 없이 띄운 edu는 28비트까지만 내므로, 이 값을 그대로 쓰면 위쪽이 잘린 엉뚱한 주소로 DMA가 나갑니다.

```c
#include <linux/dma-mapping.h>
#include <linux/iopoll.h>
#include <linux/sizes.h>

#define EDU_DMA_SRC    0x80
#define EDU_DMA_DST    0x88
#define EDU_DMA_CNT    0x90
#define EDU_DMA_CMD    0x98
#define EDU_DMA_RUN    BIT(0)
#define EDU_DMA_TO_RAM BIT(1)
#define EDU_BUF        0x40000   /* 4 KB buffer inside the device */
#define EDU_DMA_BITS   40        /* -device edu,dma_mask=0xffffffffff */
```

둘째 증상을 직접 보려면 `pci_set_master(pdev);` 줄을 지우고 다시 빌드한 뒤, 앞의 모듈을 `rmmod`로 내리고 올립니다. 실패했을 때 출력을 읽는 법입니다.

| 결과 | 뜻 | 볼 곳 |
|---|---|---|
| `b[0]=0x5a`, COMMAND 비트 2가 0 | 장치의 쓰기가 막힘 | `pci_set_master()` |
| `b[0]=0x5a`, 비트 2가 1 | 다른 주소에 썼거나 쓰지 않음 | DMA mask, 장치에 적은 주소, 전송 방향 비트. IOMMU가 있으면 `dmesg`의 fault 기록 |
| `b[0]`이 `0x00`이나 다른 값 | 쓰기는 왔고 내용이 틀림 | 앞의 전송(메모리에서 장치로), 장치 안의 버퍼 |
| `b[0]=0xa5`인데 `MISMATCH` | 앞부분만 옴 | 전송 길이, 바이트 단위인지 워드 단위인지 |
| `-ETIMEDOUT` | 완료가 오지 않음 | 먼저 `pci_set_master()`. 막힌 접근에서 멈추는 엔진도 있고, 이때는 COMMAND가 찍히지 않음. 그다음 시작 비트, 엔진의 클록과 리셋. `EDU_DMA_CMD`가 모두 1로 읽히면 앞 절의 `bar_silent_reason()` |

이 프로그램은 `dma_alloc_coherent()`로 얻은 버퍼를 씁니다. `dma_map_single()`로 넘긴 버퍼라면 unmap이나 sync를 빼먹어도 옛값이 보입니다([8-04](/blog/embedded/modern-recipes/part8-04-dma-allocator)).

COMMAND를 로그에 함께 찍는 이유가 있습니다. `pcim_enable_device()`로 켠 장치는 `probe()`가 실패하면 커널이 정리하면서 Bus Master를 끕니다([`drivers/pci/pci.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/pci.c#L2231-L2242)). 실패한 뒤에 `setpci`로 보면 원인과 상관없이 꺼져 있습니다.

timeout 뒤의 `pci_clear_master()`도 빠뜨리지 않습니다. 장치가 늦게라도 쓰기 시작하면 이미 돌려준 메모리를 덮어씁니다. 관리되는(managed) 자원은 나중에 얻은 것부터 풀리므로, 그냥 돌아가면 버퍼가 장치보다 먼저 풀립니다.

### 주소 폭이 좁은 엔진

앞 표에서 비트 2가 1인데 버퍼가 그대로일 때 첫 후보가 DMA mask입니다. 장치가 낼 수 있는 주소의 폭을 커널에 알리는 값입니다. FPGA의 DMA 엔진을 32비트 주소로 만들었다면 `DMA_BIT_MASK(32)`를 적습니다. 실제보다 넓게 적으면 커널은 엔진이 닿지 못하는 주소를 줍니다. edu는 넘친 위쪽 비트를 버리고 그 주소로 접근합니다(`hw/misc/edu.c`의 `edu_clamp_addr()`). 내 버퍼는 그대로이고 **다른 메모리가 덮어써집니다.** Bus Master를 뺀 것보다 위험한 실수입니다. 알린 폭으로 닿을 메모리가 없으면 `dma_set_mask_and_coherent()`가 오류를 돌려주므로 반환값을 꼭 봅니다. IOMMU가 있을 때와 없을 때의 차이는 [PCIe Ch 11](/blog/embedded/hardware/pcie/chapter11-linux-dma)에 있습니다.

## 시작 신호가 데이터를 앞지르지 않게

버퍼를 채우고 시작 레지스터를 치는 코드는 두 줄입니다.

```c
memcpy(dma_buf, data, len);          /* 1. fill the coherent buffer */
writel(DMA_START, mmio + REG_CMD);   /* 2. waits for the writes above */
```

CPU는 서로 다른 주소에 쓰는 순서를 바꿀 수 있습니다. 순서가 뒤집히면 장치가 채워지기 전의 버퍼를 읽습니다. 그런데 `writel()`은 앞선 메모리 쓰기를 기다린 뒤 나가도록 정해져 있습니다([`Documentation/memory-barriers.txt`](https://github.com/torvalds/linux/blob/v6.12/Documentation/memory-barriers.txt#L2578-L2583)). arm64에서는 `writel()` 안에 `dma_wmb()`가 들어 있습니다([`arch/arm64/include/asm/io.h`](https://github.com/torvalds/linux/blob/v6.12/arch/arm64/include/asm/io.h#L115)). `dma_alloc_coherent()`로 얻은 버퍼라면 barrier를 더 넣지 않아도 됩니다.

이 보장은 접근 함수가 주는 것입니다. `writel_relaxed()`나 포인터 대입에는 없습니다. `dma_map_single()`로 넘긴 버퍼는 캐시 처리도 필요하고, 메모리에 둔 descriptor의 유효 비트는 따로 순서를 지켜야 합니다. 두 경우는 [8-04](/blog/embedded/modern-recipes/part8-04-dma-allocator)와 [11-07](/blog/embedded/modern-recipes/part11-07-cq-sq)에서 다룹니다.

반대로 `writel()`이 돌아왔다고 장치에 도착한 것은 아닙니다. PCI의 메모리 쓰기는 대답을 기다리지 않고 보내는 쓰기(posted write)입니다. 리셋을 걸고 10 µs를 기다려야 한다면, 쓴 뒤에 같은 장치의 안전한 레지스터를 `readl()`로 한 번 읽고 나서 시간을 잽니다([`Documentation/PCI/pci.rst`](https://github.com/torvalds/linux/blob/v6.12/Documentation/PCI/pci.rst#L550-L566)).

### 포인터로 읽는 실수는 sparse가 잡습니다

`void __iomem *`는 레지스터를 가리키는 포인터라는 표시입니다. gcc는 이 표시를 검사하지 않아서 그냥 역참조해도 경고가 없습니다. 정적 분석기 sparse를 설치하고 `C=2`로 빌드하면 잡힙니다.

```c
// SPDX-License-Identifier: GPL-2.0
#include <linux/module.h>
#include <linux/io.h>

static u32 __maybe_unused bad_read(void __iomem *mmio)
{
	return *(u32 *)(mmio + 0x10);   /* direct dereference of an __iomem pointer */
}
MODULE_LICENSE("GPL");
```

```text
$ make -C /lib/modules/$(uname -r)/build M=$PWD C=2 modules
/root/p03s/bad_deref.c:7:18: warning: cast removes address space '__iomem' of expression
```

## 자주 하는 실수

- **prefetchable BAR라고 레지스터까지 write-combining으로 매핑합니다.** `ioremap_wc()`로 매핑하면 CPU가 시키지 않은 읽기를 하고 쓰기를 합칠 수 있습니다([`Documentation/driver-api/device-io.rst`](https://github.com/torvalds/linux/blob/v6.12/Documentation/driver-api/device-io.rst#L330-L350)). 읽으면 지워지는 상태 레지스터는 non-prefetchable BAR에 두고 `pcim_iomap_region()`으로 매핑합니다. prefetchable인지와 상관없이 `ioremap()`을 씁니다.
- **BAR 끝을 넘어 읽습니다.** 회로에서 레지스터를 늘리고 BAR 크기를 그대로 두면 호스트에는 BAR만큼만 보입니다. 쓸 마지막 오프셋을 `pci_resource_len()`과 비교합니다.
- **Linux가 도는 SoC를 카드 쪽으로 쓰면서 아무 크기나 BAR로 요청합니다.** PCI endpoint framework의 `pci_epf_alloc_space()`는 크기가 고정된 BAR보다 큰 요청을 거절하고, 따로 정해진 정렬이 없으면 2의 거듭제곱으로 올립니다([`drivers/pci/endpoint/pci-epf-core.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/pci/endpoint/pci-epf-core.c#L273-L288)).
- **에러 로그가 없으니 PCIe는 정상이라고 봅니다.** 장치의 오류 보고가 꺼져 있으면 오류가 나도 `dmesg`는 조용합니다. [PCIe Ch 16의 사례](/blog/embedded/hardware/pcie/chapter16-troubleshooting#사례-오류는-있는데-로그가-없습니다)에서 장치의 기록을 직접 봅니다.

## 정리

- 레지스터가 모두 `0xffffffff`면 설정 공간을 읽습니다. 장치가 있는지, BAR가 커널의 주소와 같은지, Memory Space가 켜졌는지를 이 순서로 봅니다.
- DMA가 끝났는데 버퍼가 그대로면 Bus Master, 그다음 DMA mask와 주소를 봅니다. 받을 버퍼는 0이 아닌 값으로 채워 둡니다.
- 완료 비트는 데이터가 왔다는 증거가 아닙니다. 첫 드라이버에서는 버퍼 전체를 비교합니다.
- COMMAND는 `probe()` 안에서 찍습니다. 실패한 뒤에는 커널이 이미 바꿔 놓았습니다.
- 카드를 설계한다면 값이 정해진 ID와 뒤집어 돌려주는 레지스터를 먼저 넣습니다.

## 다음 편

[11-04: AXI 인터페이스](/blog/embedded/modern-recipes/part11-04-axi)에서는 BAR의 반대편, FPGA 안에서 이 레지스터를 만드는 버스를 봅니다. `check the bridge window, then the device`가 나왔고 window가 맞을 때 볼 곳입니다.

## 관련 항목

- [11-02: Vivado 사용법](/blog/embedded/modern-recipes/part11-02-vivado-usage) — 앞 편. 카드에 올릴 bitstream을 만듭니다
- [11-08: DMA 완료 방식](/blog/embedded/modern-recipes/part11-08-dma-completion) — 완료를 들여다볼지 인터럽트로 받을지 고르는 계산
- [PCIe Ch 4: BAR와 MMIO](/blog/embedded/hardware/pcie/chapter04-bar-mmio) — BAR 값이 `lspci`와 다르게 보이는 경우와 주소 배정 규칙
