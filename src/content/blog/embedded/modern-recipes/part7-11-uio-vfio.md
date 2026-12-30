---
title: "UIO·VFIO 분석 — User-Space Driver와 IOMMU 격리"
slug: "embedded/modern-recipes/part7-11-uio-vfio"
date: 2026-04-16T09:10:00
description: "커널 드라이버를 쓰지 않고 사용자 프로그램으로 장치를 움직일 때 UIO로 충분한지, VFIO가 필요한지 가릅니다. UIO로 레지스터와 인터럽트를 다루는 프로그램을 만들고, 인터럽트가 멈추거나 끝없이 오는 실수를 찾습니다."
series: "Modern Embedded Recipes"
seriesOrder: 85
tags: [recipes, uio, vfio, iommu]
topics: ["embedded"]
---

## 한 줄 요약

> **장치가 DMA를 하지 않으면 UIO로 시작할 수 있고, DMA를 하면 IOMMU가 있는 곳에서 VFIO를 씁니다.** UIO는 레지스터와 인터럽트를 프로그램에 열어 줄 뿐, 장치가 메모리의 엉뚱한 곳에 쓰는 것을 막지 않습니다.

## 어떤 상황에서 쓰나

FPGA에 타이머 블록을 새로 넣었습니다. 레지스터 몇 개를 쓰고, 인터럽트가 오면 상태를 읽어야 합니다. 커널 드라이버를 쓰자니 고칠 때마다 모듈을 다시 올려야 하고, 실수 한 번에 커널이 멈춥니다. **사용자 프로그램에서 바로 움직일 수 없을까요?**

Linux에는 이 길이 둘 있습니다. UIO(Userspace I/O)와 VFIO(Virtual Function I/O)입니다. 무엇을 고를지는 장치가 스스로 메모리를 읽고 쓰는지, 즉 DMA(Direct Memory Access)를 하는지에 달렸습니다.

| 장치 | 고를 것 |
|---|---|
| DMA를 하지 않음. 레지스터와 인터럽트뿐 | UIO |
| DMA를 하고, 시스템에 IOMMU가 있음 | VFIO |
| DMA를 하는데 IOMMU가 없음 | 커널 드라이버. 주소는 [DMA API](/blog/embedded/modern-recipes/part8-04-dma-allocator)로 얻음 |
| GPIO, I2C, 네트워크 카드처럼 커널에 이미 틀이 있음 | 커널 드라이버. 다른 프로그램이 표준 방법으로 써야 하기 때문 |

IOMMU는 장치가 내는 메모리 주소를 검사하고 바꾸는 하드웨어입니다. CPU의 MMU가 프로그램마다 볼 수 있는 메모리를 나누듯, 장치마다 닿을 수 있는 메모리를 나눕니다.

![UIO에서는 장치가 DMA로 적은 주소가 그대로 메모리로 가므로 주소를 틀리면 커널이나 다른 프로그램의 메모리에 쓴다. VFIO에서는 IOMMU가 등록한 표를 보고 내 버퍼로 가는 주소만 통과시킨다](/images/blog/modern-recipes/diagrams/part7-11-dma-path.svg)

프로그램이 잘못된 가상 주소를 읽으면 그 프로그램만 죽습니다. 장치의 DMA는 다릅니다. 프로그램이 죽은 뒤에도 계속될 수 있고, 어느 메모리에 썼는지 아무도 알려 주지 않습니다. 그래서 DMA가 갈림길입니다.

## UIO로 레지스터와 인터럽트 다루기

SoC 안의 블록이나 FPGA 블록에는 커널에 이미 있는 `uio_pdrv_genirq`를 붙입니다. 이 드라이버는 노드의 `reg`를 메모리로, `interrupts`를 읽을 수 있는 이벤트로 바꿔 `/dev/uioN`에 냅니다. 어느 노드를 맡을지는 모듈을 올릴 때 `compatible`로 알려 줍니다.

```dts
timer@43c00040 {
    compatible = "myco,timer";
    reg = <0x43c00040 0x40>;
    interrupt-parent = <&intc>;
    interrupts = <0 29 4>;              /* SPI 29, level high; from your design */
};
```

주소와 인터럽트 번호는 예입니다. 자기 회로의 값으로 바꿉니다. 모듈은 이 `compatible`을 그대로 받습니다.

```bash
modprobe uio_pdrv_genirq of_id=myco,timer
cat /sys/class/uio/uio0/name /sys/class/uio/uio0/maps/map0/{addr,size,offset}
```

`/dev/uio0`이 생기지 않으면 노드가 장치가 되었는지부터 [7-03의 순서](/blog/embedded/modern-recipes/part7-03-device-tree-basics#정리)로 봅니다. 드라이버가 커널에 들어 있다면(`=y`) 부팅 옵션에 `uio_pdrv_genirq.of_id=myco,timer`로 줍니다.

프로그램이 하는 일은 셋입니다. 장치를 이름으로 찾고, 레지스터를 매핑하고, 인터럽트를 기다립니다. `/dev/uioN`은 기본으로 root만 열 수 있으므로 root로 실행합니다.

```c title="uio_block.c"
/* uio_block.c - drive one register block and its interrupt from user space
 * usage: uio_block NAME        NAME is what /sys/class/uio/uioN/name shows */
#include <fcntl.h>
#include <poll.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/mman.h>
#include <unistd.h>

#define REG_STATUS 0x08              /* write 1 to clear: change to your block */

struct block {
    int fd;
    volatile uint32_t *regs;
};

static int read_line(int n, const char *file, char *buf, int size)
{
    char path[96];
    snprintf(path, sizeof path, "/sys/class/uio/uio%d/%s", n, file);
    FILE *f = fopen(path, "r");
    if (!f) return -1;
    char *ok = fgets(buf, size, f);
    fclose(f);
    if (!ok) return -1;
    buf[strcspn(buf, "\n")] = 0;
    return 0;
}

static int block_open(struct block *b, const char *name)
{
    char text[64], dev[32];
    unsigned long size, offset;
    int n = 0;

    /* uio0 today may be uio1 tomorrow: find it by name */
    for (; n < 64; n++)
        if (read_line(n, "name", text, sizeof text) == 0 && strcmp(text, name) == 0) break;
    if (n == 64) { fprintf(stderr, "no uio device named %s\n", name); return -1; }

    if (read_line(n, "maps/map0/size", text, sizeof text) || sscanf(text, "%lx", &size) != 1 ||
        read_line(n, "maps/map0/offset", text, sizeof text) || sscanf(text, "%lx", &offset) != 1) {
        fprintf(stderr, "uio%d has no memory map\n", n);
        return -1;
    }
    snprintf(dev, sizeof dev, "/dev/uio%d", n);
    b->fd = open(dev, O_RDWR);
    if (b->fd < 0) { perror(dev); return -1; }
    char *page = mmap(NULL, size, PROT_READ | PROT_WRITE, MAP_SHARED, b->fd, 0);
    if (page == MAP_FAILED) { perror("mmap"); close(b->fd); return -1; }
    b->regs = (volatile uint32_t *)(page + offset);   /* mmap gives the page, not the block */
    return 0;
}

static int irq_enable(struct block *b)
{
    int32_t on = 1;
    return write(b->fd, &on, sizeof on) == sizeof on ? 0 : -1;
}

static uint32_t take_status(struct block *b)
{
    uint32_t st = b->regs[REG_STATUS / 4];
    b->regs[REG_STATUS / 4] = st;            /* the device lets go of the line */
    (void)b->regs[REG_STATUS / 4];           /* wait until that write arrived */
    return st;
}

/* the cause bits, 0 for a wakeup without a cause, or -1 */
static int64_t wait_event(struct block *b, int timeout_ms)
{
    struct pollfd p = { .fd = b->fd, .events = POLLIN };
    int32_t count;

    int ready = poll(&p, 1, timeout_ms);
    if (ready < 0) { perror("poll"); return -1; }
    if (ready == 0) {
        fprintf(stderr, "timeout, status 0x%x: %s\n", (unsigned)b->regs[REG_STATUS / 4],
                b->regs[REG_STATUS / 4] ? "the block raised it, the interrupt did not come"
                                        : "the block raised nothing");
        return -1;
    }
    if (read(b->fd, &count, sizeof count) != sizeof count) { perror("read"); return -1; }
    uint32_t st = take_status(b);            /* first clear the cause */
    if (irq_enable(b)) { perror("irq enable"); return -1; }   /* then open the line */
    return st;
}

int main(int argc, char **argv)
{
    struct block b;

    if (argc != 2 || block_open(&b, argv[1])) return 1;
    take_status(&b);                         /* left over from an earlier run */
    if (irq_enable(&b)) { perror("irq enable"); return 1; }
    /* start the block here */
    for (;;) {
        int64_t st = wait_event(&b, 1000);
        if (st < 0) return 1;
        printf("status 0x%x\n", (unsigned)st);
    }
}
```

보드에서 빌드하고, 노드의 이름을 주어 실행합니다.

```bash
gcc -O2 -Wall -o uio_block uio_block.c
sudo ./uio_block timer@43c00040
```

이름은 기본으로 `timer@43c00040`처럼 주소까지 붙은 노드 이름입니다. 노드에 `linux,uio-name = "timer0";`을 적으면 그 이름을 씁니다.

### `mmap`이 돌려주는 것은 블록이 아니라 페이지입니다

매핑은 페이지 단위입니다. 블록의 주소가 `0x43c00040`이면 `mmap`은 `0x43c00000`이 있는 페이지를 돌려줍니다. `maps/map0/offset`의 `0x40`을 더해야 내 레지스터입니다. 이것을 빼먹으면 오류 없이 **옆 블록의 레지스터**를 읽고 씁니다. 값이 이상한데 `mmap`은 성공했다면 `offset`부터 봅니다. FPGA라면 블록마다 4 KB 이상 떨어진 주소를 주는 편이 안전합니다. 한 페이지에 블록이 둘 있으면 프로그램 하나에 둘 다 열어 주는 셈이기 때문입니다.

### 인터럽트는 원인을 지우고 나서 다시 엽니다

`read()`가 돌아온 순간 인터럽트 선은 **꺼져 있습니다.** 장치마다 원인을 지우는 방법이 달라 `uio_pdrv_genirq`는 그 방법을 모릅니다. 그래서 선을 꺼 두고 프로그램을 깨웁니다([`uio_pdrv_genirq.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/uio/uio_pdrv_genirq.c#L60-L75)). 나머지 두 단계는 프로그램 몫입니다.

1. 장치의 상태 비트를 지워 선을 내리게 합니다.
2. `/dev/uioN`에 32비트 값 1을 써서 선을 다시 엽니다.

순서를 바꾸거나 하나를 빼면 어떻게 될까요? 높은 전압인 동안 계속 인터럽트로 치는(level) 장치와 이 드라이버를 흉내 낸 PC 모델에서, 이벤트 다섯 개를 하나씩 띄엄띄엄 냈습니다. 모델의 코드는 싣지 않았습니다. 횟수보다 증상의 차이를 봅니다.

| 프로그램이 한 일 | 깨어난 횟수 | 보이는 증상 |
|---|---:|---|
| 지우고, 연다 | 5 | 정상 |
| 열고, 지운다 | 10 | 깨어났는데 상태가 0인 일이 매번 한 번 더 |
| 지우기만 한다 | 1 | 첫 인터럽트 뒤로 조용함 |
| 열기만 한다 | 끝나지 않음 | 같은 상태로 계속 깨어나 CPU 하나가 바쁨 |

`take_status()`에서 쓴 레지스터를 다시 읽는 줄도 같은 이유입니다. 버스에 따라 쓰기는 CPU가 다음 줄로 간 뒤에 도착할 수 있습니다. 도착하기 전에 선을 열면 둘째 줄과 같은 일이 생깁니다.

`read()`가 돌려주는 수는 이벤트의 개수가 아니라 커널이 받은 인터럽트의 개수입니다. 선이 꺼진 동안 장치에 일이 세 번 생겨도 1만 늘 수 있습니다. 잃어버리면 안 되는 횟수는 장치의 레지스터에서 셉니다.

프로그램이 `kill -9`로 죽으면 선은 꺼진 채, 장치는 돌던 채 남을 수 있습니다. 그래서 `main()`은 기다리기 전에 남은 상태를 지우고 선을 한 번 엽니다. UIO 드라이버를 직접 쓴다면 이 일이 커널 쪽으로 옮겨 옵니다. 핸들러가 장치의 원인을 지우고 `IRQ_HANDLED`를, 내 장치의 인터럽트가 아니면 `IRQ_NONE`을 돌려줘야 합니다.

이 프로그램은 PC에서 가짜 sysfs로 장치를 찾고 매핑하는 데까지 시험했고, 실제 블록에서는 돌리지 않았습니다.

## 커널에서 확인하기 — QEMU

앞의 설명 가운데 커널이 맡은 부분은 QEMU `virt` 보드와 Linux v6.12로 확인했습니다. [7-03](/blog/embedded/modern-recipes/part7-03-device-tree-basics)처럼 DTB를 덤프해 노드를 더했습니다. 진짜 레지스터가 없으므로 커널이 쓰지 않도록 떼어 둔 RAM 4 KB를 장치 메모리로 씁니다.

```dts
	reserved-memory {
		#address-cells = <2>;
		#size-cells = <2>;
		ranges;

		uio_regs: uio-regs@7f000000 {
			reg = <0x0 0x7f000000 0x0 0x1000>;
			no-map;
		};
	};

	uio-demo@7f000000 {
		compatible = "myco,uio-demo";
		reg = <0x0 0x7f000000 0x0 0x1000>;
		interrupts = <0x0 0x64 0x4>;
	};
```

인터럽트를 낼 하드웨어도 없습니다. 그래서 시험 프로그램이 `/dev/mem`으로 인터럽트 컨트롤러에 "이 번호가 들어왔다"고 직접 적습니다. 노드에 적은 `0x64`는 100이고, 컨트롤러 안의 번호는 여기에 32를 더한 132입니다.

```text
/sys/class/uio/uio0/name: uio-demo@7f000000
/sys/class/uio/uio0/maps/map0/addr: 0x000000007f000000
/sys/class/uio/uio0/maps/map0/size: 0x0000000000001000
regs[0] after write: 0xcafef00d
poll before any interrupt: 0
interrupt 0: event count=1
second pend without re-enable, poll: 0
after write(1), poll: 1
interrupt 1: event count=2
 22:          2 GIC-0 132 Level     uio-demo@7f000000
```

가운데 세 줄이 요점입니다. 첫 인터럽트 뒤에 하나를 더 냈지만 `poll`은 0이었습니다. 선이 꺼져 있기 때문입니다. 1을 쓰자 기다리던 인터럽트가 바로 들어왔습니다. 마지막 줄은 `/proc/interrupts`이고, 프로그램이 받은 수와 같은 2입니다.

<details>
<summary>모듈 빌드, 시험 프로그램, 부팅 스크립트</summary>

`defconfig`에는 UIO가 꺼져 있어 두 파일만 모듈로 빌드했습니다.

```bash
mkdir uio && cp linux-6.12/drivers/uio/uio.c linux-6.12/drivers/uio/uio_pdrv_genirq.c uio/
echo "obj-m += uio.o uio_pdrv_genirq.o" > uio/Kbuild
make -C linux-6.12 M=$PWD/uio modules
```

시험 프로그램은 짧게 하려고 실패 검사를 뺐습니다. 장치를 다룰 때는 위의 `uio_block.c`에서 시작합니다.

```c title="uiotest.c"
#include <fcntl.h>
#include <poll.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/mman.h>
#include <unistd.h>

#define GICD_BASE    0x08000000UL   /* QEMU virt GIC distributor (GICv2 by default) */
#define GICD_ISPENDR 0x200          /* set-pending registers, one bit per INTID */
#define INTID        (32 + 100)     /* SPI 100 from the DT node */

static void cat(const char *path)
{
	char buf[64] = "";
	FILE *f = fopen(path, "r");
	if (f) { fgets(buf, sizeof buf, f); fclose(f); }
	printf("%s: %s", path, buf);
}

static void pend_irq(void)            /* stand-in for the device raising its line */
{
	int fd = open("/dev/mem", O_RDWR | O_SYNC);
	volatile uint32_t *gicd = mmap(NULL, 0x1000, PROT_READ | PROT_WRITE, MAP_SHARED, fd, GICD_BASE);
	gicd[(GICD_ISPENDR + 4 * (INTID / 32)) / 4] = 1u << (INTID % 32);
	munmap((void *)gicd, 0x1000);
	close(fd);
}

int main(void)
{
	cat("/sys/class/uio/uio0/name");
	cat("/sys/class/uio/uio0/maps/map0/addr");
	cat("/sys/class/uio/uio0/maps/map0/size");

	int fd = open("/dev/uio0", O_RDWR);
	volatile uint32_t *regs = mmap(NULL, 4096, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0 * getpagesize());
	regs[0] = 0xcafef00d;
	printf("regs[0] after write: 0x%08x\n", regs[0]);

	struct pollfd p = { .fd = fd, .events = POLLIN };
	printf("poll before any interrupt: %d\n", poll(&p, 1, 200));

	uint32_t count, on = 1;
	for (int i = 0; i < 2; i++) {
		pend_irq();
		read(fd, &count, sizeof count);   /* blocks until the interrupt */
		printf("interrupt %d: event count=%u\n", i, count);
		if (i == 0) {
			pend_irq();                   /* line is disabled now: nothing arrives */
			printf("second pend without re-enable, poll: %d\n", poll(&p, 1, 200));
			write(fd, &on, sizeof on);    /* irqcontrol: enable_irq() */
			printf("after write(1), poll: %d\n", poll(&p, 1, 200));
		}
	}
	return 0;
}
```

```bash
#!/bin/busybox sh
B=/bin/busybox
$B mount -t proc proc /proc
$B mount -t sysfs sysfs /sys
$B mount -t devtmpfs devtmpfs /dev
$B insmod /uio.ko
$B insmod /uio_pdrv_genirq.ko of_id=myco,uio-demo
$B ls -l /dev/uio0
/uiotest
$B grep -i uio /proc/interrupts
$B poweroff -f
```

</details>

## PCI 장치라면 — `uio_pci_generic`

PCI와 PCIe 카드에는 `uio_pci_generic`을 씁니다. 선을 끄는 곳이 달라서 **다시 여는 방법도 다릅니다.** 이 드라이버는 카드의 Command 레지스터에서 Interrupt Disable 비트(10번)를 켭니다. `/dev/uioN`에 1을 쓰면 `ENOSYS`로 실패하고, 프로그램이 config space에서 그 비트를 직접 꺼야 합니다([`uio-howto`](https://docs.kernel.org/6.12/driver-api/uio-howto.html)).

```c
pread(cfg, &cmd_hi, 1, 5);        /* cfg: /sys/class/uio/uio0/device/config */
cmd_hi &= ~0x4;                   /* bit 10 of Command is bit 2 of byte 5 */
pwrite(cfg, &cmd_hi, 1, 5);
```

QEMU의 연습용 PCI 장치 `edu`(PCI ID `1234:11e8`)로 다섯 번 받은 결과입니다. QEMU 11.1.3, Debian 13 arm64, 커널 6.12.116입니다.

```text
$ modprobe uio_pci_generic
$ echo "1234 11e8" > /sys/bus/pci/drivers/uio_pci_generic/new_id
$ ./uio_irq
irq count=2 status=0x101 raise->wakeup 5.0 us
irq count=3 status=0x101 raise->wakeup 9.4 us
irq count=4 status=0x102 raise->wakeup 6.6 us
irq count=5 status=0x103 raise->wakeup 6.7 us
irq count=6 status=0x104 raise->wakeup 6.3 us
```

첫 줄의 상태는 `0x100`이어야 하는데 `0x101`입니다. 앞서 돌린 프로그램이 지우지 않은 비트가 섞였습니다. `uio_block.c`가 시작할 때 상태를 지우는 이유가 이것입니다. 시간은 VM에서 잰 값이라 실제 카드의 지연으로 읽지 않습니다.

이 드라이버는 핀 방식의 인터럽트(INTx)만 받습니다. 인터럽트를 메모리 쓰기로 보내는 MSI를 쓰려면 VFIO나 커널 드라이버로 갑니다.

<details>
<summary>uio_irq.c — 위 출력을 만든 프로그램</summary>

```c title="uio_irq.c"
#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <sys/mman.h>
#include <time.h>
#include <unistd.h>

#define EDU_IRQ_STATUS 0x24
#define EDU_IRQ_RAISE  0x60
#define EDU_IRQ_ACK    0x64

static double now_us(void)
{
	struct timespec ts;
	clock_gettime(CLOCK_MONOTONIC, &ts);
	return ts.tv_sec * 1e6 + ts.tv_nsec / 1e3;
}

int main(void)
{
	int uio = open("/dev/uio0", O_RDWR);
	int cfg = open("/sys/class/uio/uio0/device/config", O_RDWR);
	if (uio < 0 || cfg < 0) { perror("open"); return 1; }
	volatile uint32_t *r = mmap(NULL, 4096, PROT_READ | PROT_WRITE, MAP_SHARED, uio, 0);
	if (r == MAP_FAILED) { perror("mmap"); return 1; }

	unsigned char cmd_hi;                       /* high byte of the Command register */
	pread(cfg, &cmd_hi, 1, 5);
	cmd_hi &= ~0x4;                             /* clear bit 10, Interrupt Disable */

	for (int i = 0; i < 5; i++) {
		uint32_t count;
		pwrite(cfg, &cmd_hi, 1, 5);             /* re-enable INTx before waiting */
		double t0 = now_us();
		r[EDU_IRQ_RAISE / 4] = 0x100 + i;       /* ask the device to raise its interrupt */
		if (read(uio, &count, 4) != 4) { perror("read"); return 1; }
		double t1 = now_us();
		uint32_t st = r[EDU_IRQ_STATUS / 4];
		r[EDU_IRQ_ACK / 4] = st;                /* clear the cause in the device */
		printf("irq count=%u status=0x%x raise->wakeup %.1f us\n", count, st, t1 - t0);
	}
	return 0;
}
```

</details>

## DMA가 있으면 VFIO

UIO로 DMA를 하려면 프로그램이 물리 주소를 알아내 장치에 적어야 합니다. `buf`의 주소를 그대로 적으면 그것은 프로그램 안에서만 통하는 가상 주소입니다. 장치는 같은 숫자의 물리 메모리에 쓰고, 거기에 무엇이 있었는지는 아무도 모릅니다. IOMMU가 주소를 검사하는 시스템이면 메모리가 깨지는 대신 fault가 나고 DMA가 실패합니다.

platform 장치용 [`uio_dmem_genirq`](https://github.com/torvalds/linux/blob/v6.12/drivers/uio/uio_dmem_genirq.c#L61-L62)는 DMA 버퍼를 할당해 주소까지 알려 줍니다. 하지만 장치가 그 밖의 주소에 쓰는 것은 막지 않습니다.

VFIO는 이 두 문제를 함께 풉니다. 프로그램이 버퍼와 **장치가 쓸 주소**(IOVA)를 짝지어 등록하면, IOMMU가 그 주소만 버퍼로 바꿔 줍니다. 등록하지 않은 주소는 막습니다.

### IOMMU가 있는지부터 봅니다

```bash
ls /sys/kernel/iommu_groups/
```

번호가 하나도 없으면 IOMMU가 없거나 꺼진 것입니다. 이때 `vfio-pci`를 붙이면 이렇게 실패합니다. IOMMU 없는 VM에서 `edu`를 붙여 본 로그입니다.

```text
vfio-pci 0000:00:03.0: probe with driver vfio-pci failed with error -22
```

`-22`는 `EINVAL`입니다. 장치에 IOMMU group이 없으면 커널이 [이 값으로 거절합니다](https://github.com/torvalds/linux/blob/v6.12/drivers/vfio/group.c#L689-L690). 명령 옵션을 고쳐서 풀리는 문제가 아니므로 하드웨어와 설정을 봅니다. PC라면 BIOS의 VT-d나 AMD-Vi, Arm SoC라면 디바이스 트리의 SMMU 노드와 그 드라이버입니다.

`CONFIG_VFIO_NOIOMMU`로 빌드한 커널에는 IOMMU 없이 쓰는 `enable_unsafe_noiommu_mode`가 있습니다. 이름 그대로 막아 주는 것이 없습니다. 켜서 장치를 붙이면 커널은 자신에게 taint 표시를 남깁니다. 이후의 커널 오류가 사용자 프로그램 때문일 수 있다는 뜻입니다. 시험용 보드에서만 씁니다.

SoC 안의 블록은 `vfio-pci`가 아니라 `vfio-platform`이 맡습니다. 기본 설정에서는 IOMMU group 말고도 [장치를 reset하는 방법](https://github.com/torvalds/linux/blob/v6.12/drivers/vfio/platform/vfio_platform_common.c#L645-L655)까지 있어야 붙습니다. 직접 만든 FPGA 블록이라면 그 준비가 커널 드라이버를 쓰는 일과 비슷해지므로 둘을 견줘 봅니다.

### VFIO 사용 순서 (커널 문서의 예)

장치를 커널 드라이버에서 떼어 `vfio-pci`에 넘깁니다.

> ⚠️ 떼는 순간 그 장치를 쓰던 것이 모두 끊깁니다. SSH가 지나는 네트워크 카드나 루트 디스크가 달린 컨트롤러라면 접속과 파일 시스템을 잃습니다. `lspci -k`로 어떤 장치인지 먼저 확인합니다.

```bash
D=0000:06:0d.0
readlink /sys/bus/pci/devices/$D/iommu_group        # .../iommu_groups/26
ls /sys/bus/pci/devices/$D/iommu_group/devices      # who comes along
modprobe vfio-pci
echo vfio-pci > /sys/bus/pci/devices/$D/driver_override
echo $D > /sys/bus/pci/devices/$D/driver/unbind     # skip if it has no driver
echo $D > /sys/bus/pci/drivers_probe
ls /dev/vfio                                        # 26 vfio
```

장치 하나가 아니라 **IOMMU group**이 넘어갑니다. 서로의 DMA를 떼어 놓을 수 없는 장치들의 묶음입니다. 같은 묶음의 다른 장치를 커널 드라이버가 쓰고 있으면 넘길 수 없습니다. 일반 사용자로 돌리려면 `chown user:user /dev/vfio/26`으로 이 group을 넘깁니다. 프로그램은 셋을 차례로 엽니다. container는 주소 표 하나를 나눠 쓰는 묶음입니다.

```c
container = open("/dev/vfio/vfio", O_RDWR);
group = open("/dev/vfio/26", O_RDWR);

ioctl(group, VFIO_GROUP_GET_STATUS, &group_status);
if (!(group_status.flags & VFIO_GROUP_FLAGS_VIABLE))
	return -1;          /* a neighbour in the group still has a host driver */

ioctl(group, VFIO_GROUP_SET_CONTAINER, &container);
ioctl(container, VFIO_SET_IOMMU, VFIO_TYPE1_IOMMU);

dma_map.vaddr = (uintptr_t)buf;
dma_map.size = 1024 * 1024;
dma_map.iova = 0x100000;    /* the number the device gets, not buf */
dma_map.flags = VFIO_DMA_MAP_FLAG_READ | VFIO_DMA_MAP_FLAG_WRITE;
ioctl(container, VFIO_IOMMU_MAP_DMA, &dma_map);

device = ioctl(group, VFIO_GROUP_GET_DEVICE_FD, "0000:06:0d.0");
```

[커널 문서의 예](https://docs.kernel.org/6.12/driver-api/vfio.html)를 줄인 것으로, 구조체의 `argsz`를 채우고 `ioctl`마다 결과를 검사하는 코드는 뺐습니다. 장치에는 `iova`의 `0x100000`을 DMA 주소로 적습니다. 이 순서를 실제로 돌려 `edu`의 DMA를 왕복시킨 결과와, `VFIO_SET_IOMMU`가 `Operation not permitted`로 막히는 경우는 [PCIe Ch 12](/blog/embedded/hardware/pcie/chapter12-virtualization-1#vfio에-넘기는-순서)에 있습니다. 네트워크와 저장 장치를 사용자 공간에서 움직이는 DPDK와 SPDK도 이 위에서 돕니다.

## 막혔을 때 볼 곳

| 증상 | 먼저 볼 것 |
|---|---|
| `/dev/uioN`이 없음 | `of_id`의 문자열, 노드가 장치가 되었는지 |
| `mmap`은 됐는데 값이 엉뚱함 | `maps/map0/offset` |
| 인터럽트가 한 번 오고 멈춤 | 1을 쓰는 줄. PCI라면 Interrupt Disable 비트 |
| 상태가 0인데 자꾸 깨어남 | 지우기와 열기의 순서, 지운 뒤의 되읽기 |
| 같은 상태로 끝없이 깨어남 | 상태를 지우는 방법. 1을 써서 지우는지, 원인 자체를 없애야 하는지 |
| `/dev/uioN`에 쓰면 `ENOSYS` | `uio_pci_generic`이므로 config space로 다시 엶 |
| `vfio-pci`가 `-22`로 실패 | `/sys/kernel/iommu_groups/`가 비었는지 |
| `/proc/interrupts`의 수가 그대로 | 장치가 인터럽트를 내지 않음. 장치의 허용 비트와 노드의 `interrupts` |

## 정리

- 레지스터와 인터럽트뿐이면 UIO, DMA가 있으면 VFIO입니다. IOMMU가 없으면 커널 드라이버로 갑니다.
- UIO에서는 `offset`을 더하고, 원인을 지운 다음 선을 엽니다. 시작할 때 남은 상태부터 지웁니다.
- UIO로 확인한 레지스터 순서는 버려지지 않습니다. 제품에서 커널 드라이버로 옮길 때 [7-08](/blog/embedded/modern-recipes/part7-08-platform-driver)의 틀에 그대로 넣습니다.

## 다음 편

[7-12: sysfs](/blog/embedded/modern-recipes/part7-12-sysfs)에서는 이 글에서 읽은 `/sys/class/uio/` 같은 파일을 드라이버가 어떻게 만드는지 봅니다.

## 관련 항목

- [7-09: mmap](/blog/embedded/modern-recipes/part7-09-mmap) — 파일과 메모리를 매핑하는 네 모드와 `SIGBUS`
- [11-03: PCIe BAR](/blog/embedded/modern-recipes/part11-03-pcie-bar) — 읽은 레지스터가 모두 `0xffffffff`일 때
- [PCIe Ch 12: Virtualization I](/blog/embedded/hardware/pcie/chapter12-virtualization-1) — 장치를 넘기기 전에 group과 reset을 확인하는 스크립트
