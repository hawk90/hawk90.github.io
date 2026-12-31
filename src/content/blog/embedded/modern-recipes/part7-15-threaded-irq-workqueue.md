---
title: "인터럽트에서 I2C를 읽어야 할 때 — threaded IRQ와 workqueue"
slug: "embedded/modern-recipes/part7-15-threaded-irq-workqueue"
date: 2026-12-31T10:00:00
description: "인터럽트 처리에 I2C 읽기나 mutex가 필요하면 커널은 멈추거나 이벤트를 잃습니다. QEMU의 PCI 장치로 틀린 처리기를 돌려 보고, threaded IRQ와 workqueue로 고친 뒤 해제 순서까지 확인합니다."
series: "Modern Embedded Recipes"
seriesOrder: 154
tags: [recipes, linux, interrupt, threaded-irq, workqueue]
topics: ["embedded"]
draft: true
---

## 한 줄 요약

> **잠들어야 하는 일은 하드 IRQ 처리기에서 하지 않습니다.** 인터럽트를 끄는 일까지 느린 버스로 해야 하면 `IRQF_ONESHOT`을 붙인 threaded IRQ를 쓰고, 레지스터 한 번으로 끌 수 있고 나머지를 미뤄도 되면 workqueue를 씁니다.

## 어떤 상황에서 쓰나

터치 칩이나 전원 칩은 인터럽트 선을 당겨 "읽을 것이 있다"고 알립니다. 무엇이 생겼는지는 I2C로 물어봐야 하고, 그 읽기가 끝나야 칩이 선을 놓습니다. 그래서 인터럽트 처리기에 I2C 읽기를 넣고 싶어집니다.

I2C 전송은 끝날 때까지 스레드를 재우고 버스를 잠금으로 보호합니다. 인터럽트를 직접 받는 함수, 곧 하드 IRQ 처리기에서는 잠들 수 없습니다. 잠들면 스케줄러가 다른 스레드를 골라야 하는데, 처리기는 스레드가 아니라 우연히 돌고 있던 스레드 위에 얹혀 있기 때문입니다.

이 글은 드라이버 하나로 틀린 처리기와 맞는 처리기를 차례로 돌립니다.

### 실습 환경

실제 터치 칩 대신 QEMU의 교육용 PCI 장치 edu를 씁니다. 레지스터에 비트를 쓰면 인터럽트가 걸리고, 같은 비트를 지울 때까지 신호가 유지됩니다. I2C 읽기는 mutex를 잡고 5 ms 동안 자는 함수로 흉내 냅니다.

환경은 QEMU 11.2.0의 arm64 `virt`(CPU 2개), Debian 13, 커널 `6.12.123+deb13-arm64`입니다. 커널 소스 링크는 v6.12입니다. 진짜 I2C 컨트롤러와 칩은 없으므로 여기서 나온 횟수는 실제 보드의 값이 아닙니다.

드라이버 전체는 [글 끝](#전체-드라이버)에 있습니다. `mode`로 처리 방법을 고르고, `burst` 파일에 20을 쓰면 서로 다른 비트 20개를 약 1 ms 간격으로 올립니다. 마지막에 처리된 비트를 세어 잃은 것이 있는지 봅니다.

## 처리기에서 바로 읽으면

첫 시도는 하드 IRQ 처리기에서 다 하는 것입니다.

```c
static irqreturn_t evt_hard_all(int irq, void *data)
{
	struct evt *e = data;
	u32 bits = readl(e->regs + EDU_STATUS);

	if (!bits)
		return IRQ_NONE;
	atomic_inc(&e->hard_calls);
	writel(bits, e->regs + EDU_ACK);
	slow_read(e, bits);		/* mutex_lock() and msleep() */
	return IRQ_HANDLED;
}
```

`insmod edu_evt.ko mode=1` 뒤에 이벤트를 올리자 첫 이벤트에서 이렇게 됐습니다. 긴 줄과 가운데 호출은 줄였습니다.

```text
BUG: scheduling while atomic: bash/503/0x00010000
Call trace:
 ...
 __schedule_bug+0x5c/0x78
 __schedule+0x9f8/0xf10
 schedule+0x30/0xf8
 schedule_timeout+0x9c/0x180
 msleep+0x30/0x50
 evt_hard_all+0xc8/0xf0 [edu_evt]
 __handle_irq_event_percpu+0x60/0x1d8
 ...
rcu: INFO: rcu_sched detected stalls on CPUs/tasks:
```

`bash`는 잘못이 없습니다. 인터럽트가 왔을 때 돌고 있었을 뿐입니다. 고칠 곳은 `msleep` 바로 아래의 `evt_hard_all`입니다. 메시지만 나오고 끝나지도 않습니다. CPU 하나가 돌아오지 않아 21초 뒤 RCU가 멈춤을 알렸습니다.

더 곤란한 것은 **조용히 통과하는 경우**입니다. 같은 처리기를 `read_ms=0`으로 올려 mutex만 잡게 하면 경고 없이 다 처리합니다.

```text
edu_evt 0000:00:04.0: mode=1 raised=20 serviced=20 hard_calls=20
```

mutex가 비어 있어서 잠들 일이 없었습니다. 다른 스레드가 그 잠금을 쥔 순간에 인터럽트가 오면 위의 로그가 나옵니다. 이 실수를 겹치기 전에 잡으려면 개발용 커널에 `CONFIG_DEBUG_ATOMIC_SLEEP`을 켭니다. 이 Debian 커널에는 꺼져 있습니다. 켰을 때의 로그는 [9-07](/blog/embedded/modern-recipes/part9-07-spinlock-vs-mutex#잘못-골랐을-때-커널이-알려-주는-말)에 있습니다.

## 스레드로 옮겼는데 인터럽트가 쏟아지면

`request_threaded_irq()`는 함수를 두 개 받습니다. 첫째는 하드 IRQ에서 돌고, 둘째는 커널이 만든 전용 스레드에서 돕니다. 스레드 안에서는 잠들어도 됩니다.

첫 함수가 스레드만 깨우고 돌아가면 어떨까요? `mode=2`가 그렇습니다.

```c
static irqreturn_t evt_hard_wake(int irq, void *data)
{
	struct evt *e = data;

	atomic_inc(&e->hard_calls);
	return IRQ_WAKE_THREAD;
}
```

```text
edu_evt 0000:00:04.0: mode=2 raised=20 serviced=20 hard_calls=40888
```

이벤트는 20개인데 처리기는 4만 번 불렸습니다. 레벨 트리거 인터럽트는 장치가 신호를 내리지 않는 한 계속 걸려 있습니다. 처리기가 돌아가자마자 다시 들어오고, 스레드가 읽기를 마칠 때까지 이것이 되풀이됩니다. 데이터는 맞게 나와서 CPU 사용률을 보지 않으면 모릅니다.

읽기가 길면 데이터도 잃습니다. `read_ms=300`으로 네 개씩 두 번 올렸습니다.

```text
irq 45: nobody cared (try booting with the "irqpoll" option)
handlers:
[<00000000c4d5009a>] evt_hard_wake [edu_evt] threaded [<000000002898b245>] evt_thread [edu_evt]
Disabling IRQ #45
edu_evt 0000:00:04.0: mode=2 raised=4 serviced=4 hard_calls=100001
edu_evt 0000:00:04.0: mode=2 raised=4 serviced=0 hard_calls=0
```

인터럽트 10만 번 가운데 99,900번 넘게 처리된 흔적이 없으면 커널은 그 선을 끕니다([`note_interrupt()`](https://github.com/torvalds/linux/blob/v6.12/kernel/irq/spurious.c#L409-L430)). 그 뒤의 이벤트는 하나도 오지 않았습니다. **"처음에는 되다가 어느 순간부터 인터럽트가 안 온다"면 `dmesg`에서 `Disabling IRQ`를 찾습니다.**

## 고친 것: 스레드가 끝날 때까지 선을 막습니다

`IRQF_ONESHOT`은 스레드 함수가 끝날 때까지 그 인터럽트를 다시 열지 말라는 뜻입니다([`interrupt.h`](https://github.com/torvalds/linux/blob/v6.12/include/linux/interrupt.h#L52-L54)). 첫 함수에서 할 일이 없으면 `NULL`을 넘깁니다. 아래가 `mode=3`입니다.

```c
	return devm_request_threaded_irq(dev, irq, NULL, evt_thread,
					 IRQF_ONESHOT, "edu_evt", e);
```

```c
static irqreturn_t evt_thread(int irq, void *data)
{
	struct evt *e = data;
	u32 bits = readl(e->regs + EDU_STATUS);

	if (!bits)
		return IRQ_NONE;
	slow_read(e, bits);
	writel(bits, e->regs + EDU_ACK);	/* only the bits we have read */
	return IRQ_HANDLED;
}
```

```text
edu_evt 0000:00:04.0: mode=3 raised=20 serviced=20 hard_calls=0
```

300 ms짜리 읽기로 네 개씩 두 번 올렸을 때도 `serviced=4`가 두 번 나왔습니다.

지우는 비트에 주의합니다. 여기서 `~0`을 써서 모두 지우면 읽는 동안 새로 온 이벤트까지 사라집니다. 읽어서 확인한 비트만 지우면, 새 비트가 남아 신호가 유지되고 선이 열리는 순간 스레드가 다시 깨어납니다.

`NULL`을 넘기면서 `IRQF_ONESHOT`을 잊으면 등록이 `-EINVAL`로 실패합니다. 앞의 폭주가 뻔히 생기기 때문에 커널이 막아 둔 것입니다([`__setup_irq()`](https://github.com/torvalds/linux/blob/v6.12/kernel/irq/manage.c#L1711-L1732)). 첫 함수를 직접 넘기면 이 검사를 받지 않으므로, `mode=2`처럼 쓸 때는 첫 함수가 장치의 인터럽트를 반드시 꺼야 합니다.

## workqueue로 미룰 때

장치의 인터럽트를 레지스터 쓰기 한 번으로 지울 수 있다면 하드 IRQ에서 지우고, 느린 일만 workqueue에 맡길 수 있습니다. 이때는 무엇이 왔는지를 드라이버가 기억해야 합니다. `mode=4`와 `mode=5`는 한 줄이 다릅니다.

```c
	writel(bits, e->regs + EDU_ACK);
	if (mode == WORK_LAST)
		atomic_set(&e->pending, bits);	/* wrong: drops older bits */
	else
		atomic_or(bits, &e->pending);
	schedule_work(&e->work);
```

```text
edu_evt 0000:00:04.0: mode=4 raised=20 serviced=4 hard_calls=20
edu_evt 0000:00:04.0: mode=5 raised=20 serviced=20 hard_calls=20
```

처리기는 둘 다 20번 불렸습니다. 하지만 이미 줄 서 있는 work를 다시 넣으면 `schedule_work()`는 아무것도 더하지 않습니다([`queue_work_on()`](https://github.com/torvalds/linux/blob/v6.12/kernel/workqueue.c#L2380-L2397)). **work는 인터럽트 횟수만큼 돌지 않습니다.** 5 ms 동안 온 비트를 덮어쓴 쪽은 16개를 잃었고, 모아 둔 쪽은 다 처리했습니다.

비트가 아니라 샘플처럼 하나하나가 중요한 데이터라면 비트를 모으는 것으로는 모자랍니다. 장치의 FIFO를 빌 때까지 읽거나 `kfifo`에 넣어 둡니다.

## 드라이버를 내릴 때 죽는다면

`devm_request_irq()`로 등록한 인터럽트는 `remove()`가 끝난 **뒤에** 풀립니다. 그래서 `remove()`에서 `cancel_work_sync()`를 부르는 자연스러운 코드에 틈이 있습니다. 취소한 뒤, 인터럽트가 풀리기 전에 이벤트가 하나 더 오면 work가 다시 줄을 섭니다.

그 순간을 만들려고 `late_event=1`이면 `remove()` 안에서 이벤트를 하나 올리게 했습니다. `cancel_in_remove=1`이 틀린 순서입니다.

```bash
sudo insmod edu_evt.ko mode=5 read_ms=300 late_event=1 cancel_in_remove=1
sudo rmmod edu_evt
```

`rmmod`는 성공했고, 잠시 뒤 커널이 oops를 냈습니다.

```text
Unable to handle kernel paging request at virtual address ffff80007a79d618
Internal error: Oops: 0000000086000007 [#1] SMP
Workqueue: events cdrom_init [cdrom]
pc : cdrom_init+0x610/0xff8 [cdrom]
Call trace:
 cdrom_init+0x610/0xff8 [cdrom]
 process_one_work+0x184/0x3e0
```

범인은 `cdrom`이 아닙니다. work가 자는 사이 우리 모듈의 코드가 사라졌고, 커널은 그 주소에서 가장 가까운 이름을 찍었습니다. 엉뚱한 모듈의 work가 죽었다면 `Modules linked in` 줄 끝의 `last unloaded`도 봅니다.

고치는 방법은 순서를 뒤집는 것입니다. **인터럽트를 먼저 풀고, work를 나중에 취소합니다.** `devm` 자원은 등록한 반대 순서로 풀리므로, work를 인터럽트보다 먼저 등록하면 됩니다.

```c
	rc = devm_work_autocancel(dev, &e->work, evt_work);
	if (rc)
		return rc;

	rc = devm_request_irq(dev, irq, evt_hard_queue, 0, "edu_evt", e);
```

같은 이벤트를 올려도 `rmmod`가 0.38초 동안 work를 기다렸다가 끝났고, 로그는 깨끗했습니다. `devm`을 쓰지 않는 드라이버라면 `remove()`에서 장치의 인터럽트 끄기, `free_irq()`, `cancel_work_sync()` 순서로 부릅니다.

## 무엇을 고를까

| 상황 | 선택 |
|---|---|
| I2C나 SPI로 읽어야 장치가 인터럽트를 내린다 | `request_threaded_irq(irq, NULL, thread_fn, IRQF_ONESHOT, ...)` |
| 레지스터로 끌 수 있고, 이어지는 일이 잠들어야 한다 | 첫 함수에서 끄고 `IRQ_WAKE_THREAD`, 또는 workqueue |
| 여러 곳에서 같은 일을 시키거나, 늦어도 되는 일이다 | workqueue |
| 레지스터 몇 개로 끝나고 잠들지 않는다 | 하드 IRQ 처리기 하나 |

둘째 줄에서 갈리는 것은 우선순위입니다. IRQ 스레드는 실시간 정책 `SCHED_FIFO`로 돌아(시험에서 우선순위 50) 보통 스레드보다 먼저 CPU를 받습니다([`irq_thread()`](https://github.com/torvalds/linux/blob/v6.12/kernel/irq/manage.c#L1310)). 기본 workqueue의 작업은 보통 스레드와 순서를 다툽니다. 반응이 늦으면 안 되는 쪽이 threaded IRQ입니다.

이 예제는 선을 혼자 쓴다고 보고 `IRQF_SHARED`를 뺐습니다. PCI INTx처럼 선을 나눠 쓰는 드라이버에는 필요하고, 이때 `IRQF_ONESHOT`은 나눠 쓰는 드라이버끼리 맞아야 등록됩니다.

## 전체 드라이버

아래 파일과 `obj-m += edu_evt.o` 한 줄짜리 `Makefile`을 같은 폴더에 둡니다. QEMU 명령에는 `-device edu`를 넣습니다. VM을 띄우는 예는 [PCIe Ch 1](/blog/embedded/hardware/pcie/chapter01-fundamentals#실험-환경)에 있습니다.

> ⚠️ `mode=1`과 `cancel_in_remove=1`은 커널을 멈추거나 망가뜨립니다. 버려도 되는 VM에서만 돌리고, 그 뒤에는 VM을 다시 부팅합니다.

```bash
sudo apt install build-essential linux-headers-$(uname -r)
make -C /lib/modules/$(uname -r)/build M=$PWD modules
sudo insmod edu_evt.ko mode=3
D=$(dirname $(grep -l 0x11e8 /sys/bus/pci/devices/*/device))
echo 20 | sudo tee $D/burst
sudo dmesg | tail -1
sudo rmmod edu_evt
```

<details>
<summary>edu_evt.c 전체</summary>

```c title="edu_evt.c"
// SPDX-License-Identifier: GPL-2.0
/* edu_evt.c - one interrupt source, serviced in five ways (QEMU "edu" PCI device) */
#include <linux/atomic.h>
#include <linux/delay.h>
#include <linux/devm-helpers.h>
#include <linux/interrupt.h>
#include <linux/module.h>
#include <linux/mutex.h>
#include <linux/pci.h>

#define EDU_STATUS 0x24		/* read: pending event bits */
#define EDU_RAISE  0x60		/* write: set event bits, test only */
#define EDU_ACK    0x64		/* write: clear event bits */

enum { HARD = 1, STORM, THREAD, WORK_LAST, WORK };
static int mode = THREAD;
module_param(mode, int, 0444);
static int read_ms = 5;		/* how long the slow read sleeps, 0: lock only */
module_param(read_ms, int, 0444);
static bool late_event;		/* test: raise one more event in remove() */
module_param(late_event, bool, 0444);
static bool cancel_in_remove;	/* wrong teardown order */
module_param(cancel_in_remove, bool, 0444);

struct evt {
	void __iomem *regs;
	struct mutex bus_lock;
	struct work_struct work;
	atomic_t pending;	/* bits handed from the hard handler to the work */
	u32 seen;		/* bits that were serviced */
	atomic_t hard_calls;
};

/* Stands in for an I2C read: takes the bus lock and sleeps until it is done. */
static void slow_read(struct evt *e, u32 bits)
{
	mutex_lock(&e->bus_lock);
	if (read_ms)
		msleep(read_ms);
	e->seen |= bits;
	mutex_unlock(&e->bus_lock);
}

/* HARD. Wrong: slow_read() may sleep. */
static irqreturn_t evt_hard_all(int irq, void *data)
{
	struct evt *e = data;
	u32 bits = readl(e->regs + EDU_STATUS);

	if (!bits)
		return IRQ_NONE;
	atomic_inc(&e->hard_calls);
	writel(bits, e->regs + EDU_ACK);
	slow_read(e, bits);
	return IRQ_HANDLED;
}

/* STORM. Wakes the thread while the source is still active. */
static irqreturn_t evt_hard_wake(int irq, void *data)
{
	struct evt *e = data;

	atomic_inc(&e->hard_calls);
	return IRQ_WAKE_THREAD;
}

/* STORM and THREAD. Clears exactly the bits it has read. */
static irqreturn_t evt_thread(int irq, void *data)
{
	struct evt *e = data;
	u32 bits = readl(e->regs + EDU_STATUS);

	if (!bits)
		return IRQ_NONE;
	slow_read(e, bits);
	writel(bits, e->regs + EDU_ACK);
	return IRQ_HANDLED;
}

/* WORK_LAST and WORK. Clears the source, leaves the slow part for later. */
static irqreturn_t evt_hard_queue(int irq, void *data)
{
	struct evt *e = data;
	u32 bits = readl(e->regs + EDU_STATUS);

	if (!bits)
		return IRQ_NONE;
	atomic_inc(&e->hard_calls);
	writel(bits, e->regs + EDU_ACK);
	if (mode == WORK_LAST)
		atomic_set(&e->pending, bits);	/* wrong: drops older bits */
	else
		atomic_or(bits, &e->pending);
	schedule_work(&e->work);
	return IRQ_HANDLED;
}

static void evt_work(struct work_struct *work)
{
	struct evt *e = container_of(work, struct evt, work);

	slow_read(e, atomic_xchg(&e->pending, 0));
}

static int evt_request(struct device *dev, struct evt *e, int irq)
{
	switch (mode) {
	case HARD:
		return devm_request_irq(dev, irq, evt_hard_all, 0, "edu_evt", e);
	case STORM:
		return devm_request_threaded_irq(dev, irq, evt_hard_wake,
						 evt_thread, 0, "edu_evt", e);
	case THREAD:
		return devm_request_threaded_irq(dev, irq, NULL, evt_thread,
						 IRQF_ONESHOT, "edu_evt", e);
	case WORK_LAST:
	case WORK:
		return devm_request_irq(dev, irq, evt_hard_queue, 0, "edu_evt", e);
	}
	return -EINVAL;
}

/* Test only: "echo N > burst" raises N events, one bit each, 1 ms apart. */
static ssize_t burst_store(struct device *dev, struct device_attribute *attr,
			   const char *buf, size_t len)
{
	struct evt *e = dev_get_drvdata(dev);
	unsigned int n, i;

	if (kstrtouint(buf, 0, &n) || n < 1 || n > 32)
		return -EINVAL;
	e->seen = 0;
	atomic_set(&e->hard_calls, 0);
	for (i = 0; i < n; i++) {
		writel(BIT(i), e->regs + EDU_RAISE);
		usleep_range(1000, 1100);
	}
	msleep(200 + 3 * read_ms);	/* let the last read finish */
	dev_info(dev, "mode=%d raised=%u serviced=%u hard_calls=%d\n", mode, n,
		 hweight32(e->seen), atomic_read(&e->hard_calls));
	return len;
}
static DEVICE_ATTR_WO(burst);
static struct attribute *evt_attrs[] = { &dev_attr_burst.attr, NULL };
ATTRIBUTE_GROUPS(evt);

static int evt_probe(struct pci_dev *pdev, const struct pci_device_id *id)
{
	struct device *dev = &pdev->dev;
	struct evt *e;
	int rc;

	e = devm_kzalloc(dev, sizeof(*e), GFP_KERNEL);
	if (!e)
		return -ENOMEM;
	mutex_init(&e->bus_lock);
	pci_set_drvdata(pdev, e);

	rc = pcim_enable_device(pdev);
	if (rc)
		return rc;
	e->regs = pcim_iomap_region(pdev, 0, "edu_evt");
	if (IS_ERR(e->regs))
		return PTR_ERR(e->regs);
	writel(~0u, e->regs + EDU_ACK);		/* drop events from before us */

	/* Registered before the IRQ, so it is undone after the IRQ is gone. */
	if (cancel_in_remove)
		INIT_WORK(&e->work, evt_work);
	else
		rc = devm_work_autocancel(dev, &e->work, evt_work);
	if (rc)
		return rc;

	rc = evt_request(dev, e, pdev->irq);
	if (rc)
		return dev_err_probe(dev, rc, "cannot get irq %d\n", pdev->irq);
	return 0;
}

static void evt_remove(struct pci_dev *pdev)
{
	struct evt *e = pci_get_drvdata(pdev);

	if (cancel_in_remove)
		cancel_work_sync(&e->work);	/* wrong: the IRQ is still live */
	if (late_event) {
		writel(BIT(0), e->regs + EDU_RAISE);
		usleep_range(1000, 2000);	/* time for the IRQ to arrive */
	}
}

static const struct pci_device_id evt_ids[] = {
	{ PCI_DEVICE(0x1234, 0x11e8) },
	{ }
};
MODULE_DEVICE_TABLE(pci, evt_ids);

static struct pci_driver evt_driver = {
	.name       = "edu_evt",
	.id_table   = evt_ids,
	.probe      = evt_probe,
	.remove     = evt_remove,
	.dev_groups = evt_groups,
};
module_pci_driver(evt_driver);
MODULE_DESCRIPTION("Interrupt whose service has to sleep");
MODULE_LICENSE("GPL");
```

</details>

## 정리

- `scheduling while atomic`이 나오면 호출 경로에서 `schedule` 아래에 있는 내 함수를 찾아 스레드나 work로 옮깁니다.
- 스레드로 옮길 때는 `IRQF_ONESHOT`을 붙이거나 첫 함수에서 장치의 인터럽트를 끕니다. 둘 다 없으면 폭주합니다.
- 지울 때는 읽은 비트만 지웁니다. 미룰 때는 온 것을 모아 둡니다.
- 내릴 때는 인터럽트가 먼저, work가 나중입니다.

## 다음 편

7-16에서는 I2C 센서 드라이버를 처음부터 써서 표준 인터페이스로 내보냅니다.

## 관련 항목

- [7-08: Platform 드라이버 작성](/blog/embedded/modern-recipes/part7-08-platform-driver) — `devm` 자원이 풀리는 순서
- [9-07: Spinlock vs Mutex](/blog/embedded/modern-recipes/part9-07-spinlock-vs-mutex) — 처리기와 스레드가 같은 데이터를 쓸 때의 잠금
- [11-03: PCIe BAR 매핑](/blog/embedded/modern-recipes/part11-03-pcie-bar) — 이 글이 쓴 edu 장치의 첫 드라이버
- [Interrupt Storm 처리](/blog/embedded/performance-engineering/part3-06-interrupt-storm) — 신호를 제대로 지우는데도 인터럽트가 너무 많을 때
