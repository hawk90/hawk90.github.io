---
title: "패킷마다 인터럽트를 받으면 — NAPI로 바꾸고 마지막 패킷까지 챙기기"
slug: "embedded/modern-recipes/part7-17-napi-driver"
date: 2026-12-31T11:10:00
description: "패킷마다 인터럽트를 받는 작은 네트워크 드라이버를 NAPI로 바꿉니다. poll과 budget, napi_complete_done의 역할을 QEMU에서 확인하고, 인터럽트를 다시 여는 순간 패킷을 잊는 버그와 인터럽트를 더 미루는 설정까지 다룹니다."
series: "Modern Embedded Recipes"
seriesOrder: 156
tags: [recipes, linux, network, napi, interrupt]
topics: ["embedded"]
draft: true
---

## 한 줄 요약

> **NAPI 드라이버는 인터럽트를 한 번 받으면 막아 두고, poll 함수에서 `budget`개씩 거둡니다.** 다 거뒀으면 인터럽트를 열고, 연 다음에 링을 한 번 더 봅니다. 이 마지막 확인이 없으면 패킷 하나가 링에 남은 채 아무도 오지 않습니다.

## 어떤 상황에서 쓰나

FPGA에 만든 MAC이나 새 이더넷 칩의 드라이버를 씁니다. 처음에는 패킷이 하나 올 때마다 인터럽트를 받아 커널에 넘기도록 짰고, `ping`은 잘 됩니다. 그런데 트래픽을 걸면 인터럽트 수가 패킷 수만큼 늘고, 드라이버는 다 받았다는데 프로그램에는 절반만 도착합니다.

폭주가 왜 생기고 얼마나 버티는지는 [PE 3-06](/blog/embedded/performance-engineering/part3-06-interrupt-storm)에서, poll 함수의 뼈대는 [11-08](/blog/embedded/modern-recipes/part11-08-dma-completion)에서 다뤘습니다. 이 글은 그 뼈대를 진짜 `net_device`에 붙여 돌립니다.

### 실습 환경

패킷이 들어오는 하드웨어는 드라이버 안에 흉내 냈습니다. 256칸짜리 수신 링과 인터럽트 허용 비트가 있고, **허용된 동안 패킷이 오면** 인터럽트를 겁니다. 막혀 있을 때 온 패킷은 링에만 쌓이고, 나중에 허용해도 인터럽트는 걸리지 않습니다. 인터럽트 자체는 QEMU의 edu 장치가 진짜로 올립니다.

환경은 QEMU 11.2.0의 arm64 `virt`(CPU 2개), Debian 13, 커널 `6.12.123+deb13-arm64`입니다. CPU 1이 패킷을 만들고 CPU 0이 받습니다. 드라이버 위의 프로토콜과 앱은 패킷마다 10 µs를 쓰는 함수로 대신했습니다. 진짜 MAC과 DMA는 없으므로 아래 횟수와 시간은 방식끼리 비교하는 데만 씁니다.

## 패킷마다 인터럽트를 받으면

첫 버전의 처리기는 인터럽트 한 번에 패킷 하나를 `netif_rx()`로 넘깁니다. 2만 개를 간격을 바꿔 가며 보냈습니다. `sent=` 앞의 시각과 장치 이름, 뒤의 대기 시간은 줄였습니다.

```text
gap 100  sent=20000 dropped=0 delivered=20000 irqs=20014
gap 5    sent=20000 dropped=0 delivered=11579 irqs=20002
```

`gap`은 패킷 간격(µs), `dropped`는 링이 가득 차 장치가 버린 수, `delivered`는 위쪽 함수까지 간 수입니다. 5 µs 간격에서 장치는 하나도 버리지 않았는데 8,421개가 사라졌습니다.

사라진 곳은 드라이버와 프로토콜 사이입니다. `netif_rx()`는 패킷을 CPU마다 하나씩 있는 대기 줄에 넣기만 하고, 줄이 길면 버립니다([`enqueue_to_backlog()`](https://github.com/torvalds/linux/blob/v6.12/net/core/dev.c#L4875-L4905), 기본 길이 [1000](https://github.com/torvalds/linux/blob/v6.12/net/core/hotdata.c#L18)). 버린 수는 `/proc/net/softnet_stat`의 [둘째 열](https://github.com/torvalds/linux/blob/v6.12/net/core/net-procfs.c#L144-L153)에 16진수로 나옵니다.

```text
$ head -1 /proc/net/softnet_stat | cut -d' ' -f1-3
0001b3b8 000020e5 00000000
```

`0x20e5`가 8,421입니다. CPU는 이 패킷들을 받느라 인터럽트를 8,421번 처리하고 나서 버렸습니다. 드라이버의 `rx_packets`에는 받은 것으로 남습니다. `ip -s link`의 `dropped`는 늘지만, 거기에는 드라이버가 버린 것과 이 줄에서 버린 것이 함께 들어가므로 어디서 잃었는지는 `softnet_stat`으로 가립니다.

## NAPI로 바꾸기

NAPI에서는 처리기가 패킷을 만지지 않습니다. 장치의 인터럽트를 막고 poll을 예약하기만 합니다.

```c
	if (napi_schedule_prep(&t->napi)) {
		hw_irq_enable(t, false);
		__napi_schedule(&t->napi);
	}
```

이미 예약돼 있으면 `napi_schedule_prep()`이 거짓을 돌려주고 "한 번 더 돌 것"이라는 표시만 남깁니다([`dev.c`](https://github.com/torvalds/linux/blob/v6.12/net/core/dev.c#L6178-L6198)). 먼저 막고 나중에 예약하는 순서는 [`napi.rst`](https://github.com/torvalds/linux/blob/v6.12/Documentation/networking/napi.rst)가 정한 것입니다.

패킷은 커널이 부르는 poll 함수가 거둡니다.

```c
static int tiny_poll(struct napi_struct *napi, int budget)
{
	struct tiny *t = container_of(napi, struct tiny, napi);
	int done = 0;

	atomic_inc(&t->polls);
	while (done < budget && rx_pending(t)) {
		rx_one(t);
		done++;
	}
	if (done == budget)
		return budget;			/* maybe more: call me again */

	if (napi_complete_done(napi, done)) {
		hw_irq_enable(t, true);
		if (recheck && rx_pending(t) && napi_schedule_prep(napi)) {
			hw_irq_enable(t, false);
			__napi_schedule(napi);
		}
	}
	return done;
}
```

지킬 약속은 셋입니다.

- **`budget`보다 많이 거두지 않습니다.** `budget`을 다 썼으면 그 값을 그대로 돌려주고, 인터럽트는 열지 않습니다. 커널이 다른 일에 차례를 준 뒤 poll을 다시 부릅니다. 링이 마침 비었어도 똑같이 합니다.
- **덜 썼으면 `napi_complete_done()`을 부릅니다.** 이제 poll을 쉬겠다는 뜻입니다.
- **그 함수가 참을 돌려줄 때만 인터럽트를 엽니다.** 거짓이면 커널이 poll을 다시 부를 계획이 있다는 뜻입니다.

`budget`이 0으로 올 수도 있습니다. 송신 완료만 정리하라는 호출이고, 이때는 `napi_complete_done()`을 부르면 안 됩니다. 위 코드는 `done == budget`에 먼저 걸려 0을 돌려주므로 맞습니다. 비교를 `if (rx_pending(t))`로 바꾸면 이 경우가 깨집니다.

같은 부하를 다시 걸었습니다.

```text
gap 100  sent=20000 dropped=0    delivered=20000 irqs=19965 polls=19977
gap 20   sent=20000 dropped=0    delivered=20000 irqs=5267  polls=8746
gap 5    sent=20000 dropped=9779 delivered=10221 irqs=1     polls=161
```

한가하면 여전히 패킷마다 인터럽트가 옵니다. 바빠지면 저절로 줄어 5 µs 간격에서는 한 번뿐입니다. 전달한 수는 앞의 11,579개보다 늘지 않았습니다. 패킷마다 10 µs가 드는 일을 5 µs마다 시켰으니 절반쯤 잃는 것은 어느 쪽이나 같습니다. 달라진 것은 **버리는 자리**입니다. 이제 CPU가 손대기 전에 장치의 링에서 버려지고, 그 수를 장치의 카운터에서 볼 수 있습니다.

## 인터럽트를 여는 순간 잊는 패킷

poll의 마지막 확인을 빼면 어떻게 될까요? 링이 빈 것을 보고 나서 인터럽트를 열기까지는 짧은 틈이 있습니다. 그 사이에 온 패킷은 인터럽트를 걸지 못합니다. 아직 막혀 있었기 때문입니다.

패킷 두 개를 0~20 µs 간격으로 보내고 조용히 기다리기를 1만 번 되풀이했습니다. 50 ms를 더 기다려도 링에 남아 있으면 `stuck`으로 셉니다.

```text
recheck=0  pairs=10000 stuck=94
recheck=1  pairs=10000 stuck=0
```

`ping`이 가끔 다음 패킷이 올 때에야 한꺼번에 응답하거나, 요청 하나를 보내고 기다리는 프로토콜이 드물게 시간 초과로 끝난다면 이 틈을 의심합니다. 트래픽이 계속 있으면 다음 패킷이 깨워 주므로 부하 시험에서는 보이지 않습니다.

순서가 중요합니다. **먼저 열고, 그다음에 봅니다.** 두 동작 사이에는 메모리 배리어도 필요합니다. 예제에서는 `hw_irq_enable()` 안의 `smp_mb()`가 그 일을 하고, 링을 채우는 쪽에도 짝이 있습니다. 진짜 장치에서는 허용 레지스터의 쓰기가 장치에 닿았는지까지 봐야 하므로, 같은 레지스터를 한 번 읽는 방법이 흔히 쓰입니다.

장치가 막힌 동안의 사건을 상태 비트로 기억했다가 열 때 인터럽트를 걸어 준다면 이 확인은 없어도 됩니다. 데이터시트에서 "인터럽트를 허용할 때 이미 서 있는 상태 비트가 인터럽트를 만드는가"를 찾습니다. 모르겠으면 확인을 넣습니다. 남는 비용은 링 한 번 보기입니다.

## 인터럽트를 더 미루는 두 설정

100 µs 간격처럼 패킷이 띄엄띄엄 오면 NAPI도 매번 인터럽트를 받습니다. 드라이버를 고치지 않고 이것을 줄이는 설정이 있습니다. 예제 장치의 이름은 `enp0s4`였습니다.

```bash
echo 2      | sudo tee /sys/class/net/enp0s4/napi_defer_hard_irqs
echo 200000 | sudo tee /sys/class/net/enp0s4/gro_flush_timeout
```

`gro_flush_timeout`은 다음 poll까지 기다릴 시간(ns)이고, `napi_defer_hard_irqs`는 빈손으로 돌아온 poll을 몇 번까지 참을지입니다. 설정하면 `napi_complete_done()`이 거짓을 돌려주고 대신 타이머를 겁니다([`dev.c`](https://github.com/torvalds/linux/blob/v6.12/net/core/dev.c#L6235-L6288)). 앞의 셋째 약속을 지킨 드라이버라면 인터럽트는 막힌 채로 있고, 200 µs 뒤에 타이머가 poll을 부릅니다.

```text
defer=0 timeout=0       irqs=19959 polls=19978 wait avg=16us
defer=2 timeout=0       irqs=19731 polls=19763 wait avg=31us
defer=2 timeout=200000  irqs=1     polls=6857  wait avg=156us
```

인터럽트가 2만 번에서 한 번으로 줄고, 패킷이 링에서 기다린 평균 시간은 16 µs에서 156 µs로 늘었습니다. 둘째 줄처럼 시간을 0으로 두면 효과가 없습니다. **둘을 함께 정해야 하고, 지연을 내고 CPU를 버는 거래입니다.** 응답 시간이 중요한 제어용 링크에는 쓰지 않습니다. 장치가 `ethtool -C`의 `rx-usecs`를 지원하면 그쪽이 먼저입니다.

## 무엇을 볼까

| 증상 | 볼 곳 |
|---|---|
| 드라이버는 다 받았는데 앱에는 모자란다 | `/proc/net/softnet_stat` 둘째 열. `netif_rx()`를 쓰고 있지 않은지 봅니다 |
| 한 번 통신하고 영영 멈춘다 | `napi_complete_done()`이 참일 때 인터럽트를 여는 길이 빠졌는지 |
| 드물게 패킷 하나가 다음 패킷과 함께 온다 | 인터럽트를 연 뒤에 링을 다시 보는지 |
| `defer`를 켰는데 인터럽트가 그대로다 | `gro_flush_timeout`이 0인지, 드라이버가 반환값을 무시하고 여는지 |
| 바쁠 때 장치의 링에서 버려진다 | 정상적인 과부하입니다. 링 크기, 수신 큐 수, 패킷당 처리 시간을 봅니다 |

둘째와 넷째 줄의 드라이버 버그는 소스에서 이끌어 낸 것이고 따로 돌려 보지는 않았습니다.

## 전체 드라이버

아래 파일과 `obj-m += tinynic.o` 한 줄짜리 `Makefile`을 같은 폴더에 두고, QEMU 명령에 `-device edu`를 넣습니다. VM을 띄우는 예는 [PCIe Ch 1](/blog/embedded/hardware/pcie/chapter01-fundamentals#실험-환경)에 있습니다.

```bash
make -C /lib/modules/$(uname -r)/build M=$PWD modules
sudo insmod tinynic.ko work_us=10          # use_napi=0: the first version
D=$(dirname $(grep -l 0x11e8 /sys/bus/pci/devices/*/device))
sleep 1; IF=$(ls $D/net); sudo ip link set $IF up
IRQ=$(awk '/tinynic/ {sub(":", "", $1); print $1}' /proc/interrupts)
echo 1 | sudo tee /proc/irq/$IRQ/smp_affinity     # receive on CPU 0
sudo taskset -c 1 sh -c "echo 20000 5 > $D/wire"  # send from CPU 1
sudo taskset -c 1 sh -c "echo 10000 > $D/pairs"   # try recheck=0 too
sudo dmesg | tail -2
sudo rmmod tinynic
```

<details>
<summary>tinynic.c 전체</summary>

```c title="tinynic.c"
// SPDX-License-Identifier: GPL-2.0
/* tinynic.c - receive-only network driver: one interrupt per packet, or NAPI */
#include <linux/delay.h>
#include <linux/etherdevice.h>
#include <linux/interrupt.h>
#include <linux/module.h>
#include <linux/netdevice.h>
#include <linux/pci.h>

#define EDU_STATUS 0x24		/* read: is our interrupt active? */
#define EDU_RAISE  0x60		/* write: raise the interrupt */
#define EDU_ACK    0x64		/* write: clear the interrupt */
#define RING       256u		/* packets the device can hold, power of two */
#define PKT_LEN    60u

static bool use_napi = true;
module_param(use_napi, bool, 0444);
static bool recheck = true;	/* false: forget a packet that came too early */
module_param(recheck, bool, 0444);
static unsigned int work_us;	/* what the network stack spends on a packet */
module_param(work_us, uint, 0644);

struct tiny {
	void __iomem *regs;
	struct net_device *ndev;
	struct napi_struct napi;
	/* The part that a real chip has in hardware */
	unsigned int head;	/* written by the wire */
	unsigned int tail;	/* written by the driver */
	bool irq_on;
	unsigned int dropped;
	ktime_t when[RING];	/* arrival times, for the statistics */
	/* Statistics */
	atomic_t irqs, polls, delivered;
	s64 wait_ns, wait_max;
};

/* ---- the device ---- */

/* One packet arrives. The interrupt fires only while it is enabled. */
static void hw_packet(struct tiny *t)
{
	unsigned int head = t->head;

	if (head - smp_load_acquire(&t->tail) == RING) {
		t->dropped++;
		return;
	}
	t->when[head % RING] = ktime_get();
	smp_store_release(&t->head, head + 1);
	smp_mb();		/* store the packet, then look at the enable bit */
	if (READ_ONCE(t->irq_on))
		writel(1, t->regs + EDU_RAISE);
}

static void hw_irq_enable(struct tiny *t, bool on)
{
	WRITE_ONCE(t->irq_on, on);
	smp_mb();		/* set the enable bit, then look at the ring */
}

static bool rx_pending(struct tiny *t)
{
	return smp_load_acquire(&t->head) != READ_ONCE(t->tail);
}

/* ---- the driver ---- */

/* Take one packet out of the ring and hand it to the network stack. */
static void rx_one(struct tiny *t)
{
	struct sk_buff *skb = netdev_alloc_skb_ip_align(t->ndev, PKT_LEN);
	s64 wait = ktime_to_ns(ktime_sub(ktime_get(), t->when[t->tail % RING]));

	t->wait_ns += wait;
	t->wait_max = max(t->wait_max, wait);
	smp_store_release(&t->tail, t->tail + 1);	/* the slot is free again */
	if (!skb) {
		t->ndev->stats.rx_dropped++;
		return;
	}
	skb_put_zero(skb, PKT_LEN);
	eth_broadcast_addr(((struct ethhdr *)skb->data)->h_dest);
	((struct ethhdr *)skb->data)->h_proto = htons(ETH_P_802_EX1);
	skb->protocol = eth_type_trans(skb, t->ndev);
	t->ndev->stats.rx_packets++;
	t->ndev->stats.rx_bytes += PKT_LEN;
	if (use_napi)
		napi_gro_receive(&t->napi, skb);
	else
		netif_rx(skb);
}

static irqreturn_t tiny_irq(int irq, void *data)
{
	struct tiny *t = data;

	if (!readl(t->regs + EDU_STATUS))
		return IRQ_NONE;
	writel(1, t->regs + EDU_ACK);
	atomic_inc(&t->irqs);

	if (!use_napi) {			/* one packet per interrupt */
		if (rx_pending(t))
			rx_one(t);
		if (rx_pending(t))
			writel(1, t->regs + EDU_RAISE);
		return IRQ_HANDLED;
	}
	if (napi_schedule_prep(&t->napi)) {
		hw_irq_enable(t, false);
		__napi_schedule(&t->napi);
	}
	return IRQ_HANDLED;
}

static int tiny_poll(struct napi_struct *napi, int budget)
{
	struct tiny *t = container_of(napi, struct tiny, napi);
	int done = 0;

	atomic_inc(&t->polls);
	while (done < budget && rx_pending(t)) {
		rx_one(t);
		done++;
	}
	if (done == budget)
		return budget;			/* maybe more: call me again */

	if (napi_complete_done(napi, done)) {
		hw_irq_enable(t, true);
		if (recheck && rx_pending(t) && napi_schedule_prep(napi)) {
			hw_irq_enable(t, false);
			__napi_schedule(napi);
		}
	}
	return done;
}

static int tiny_open(struct net_device *ndev)
{
	struct tiny *t = netdev_priv(ndev);

	napi_enable(&t->napi);
	hw_irq_enable(t, true);
	return 0;
}

static int tiny_stop(struct net_device *ndev)
{
	struct tiny *t = netdev_priv(ndev);

	hw_irq_enable(t, false);
	napi_disable(&t->napi);
	return 0;
}

static netdev_tx_t tiny_xmit(struct sk_buff *skb, struct net_device *ndev)
{
	dev_kfree_skb_any(skb);			/* receive-only device */
	return NETDEV_TX_OK;
}

static const struct net_device_ops tiny_ops = {
	.ndo_open	= tiny_open,
	.ndo_stop	= tiny_stop,
	.ndo_start_xmit	= tiny_xmit,
};

/* ---- the experiment ---- */

/* Stands in for the protocol and the application above the driver. */
static int sink_rcv(struct sk_buff *skb, struct net_device *ndev,
		    struct packet_type *pt, struct net_device *orig)
{
	if (work_us)
		udelay(work_us);
	atomic_inc(&((struct tiny *)netdev_priv(ndev))->delivered);
	kfree_skb(skb);
	return NET_RX_SUCCESS;
}

static struct packet_type sink = {
	.type = htons(ETH_P_802_EX1),
	.func = sink_rcv,
};

static void stats_clear(struct tiny *t)
{
	atomic_set(&t->irqs, 0);
	atomic_set(&t->polls, 0);
	atomic_set(&t->delivered, 0);
	t->dropped = 0;
	t->wait_ns = t->wait_max = 0;
}

/* "echo N GAP > wire": N packets, GAP microseconds apart. */
static ssize_t wire_store(struct device *dev, struct device_attribute *attr,
			  const char *buf, size_t len)
{
	struct tiny *t = dev_get_drvdata(dev);
	unsigned int n, gap, i, at_end, taken;

	if (sscanf(buf, "%u %u", &n, &gap) != 2 || n > 100000 || gap > 1000)
		return -EINVAL;
	stats_clear(t);
	for (i = 0; i < n; i++) {
		hw_packet(t);
		udelay(gap);
	}
	at_end = atomic_read(&t->delivered);
	msleep(200);
	taken = max(n - t->dropped, 1u);
	dev_info(dev, "sent=%u dropped=%u delivered=%u (%u before the end) irqs=%d polls=%d wait avg=%lldus max=%lldus\n",
		 n, t->dropped, atomic_read(&t->delivered), at_end,
		 atomic_read(&t->irqs), atomic_read(&t->polls),
		 div_s64(t->wait_ns, taken * 1000), div_s64(t->wait_max, 1000));
	return len;
}
static DEVICE_ATTR_WO(wire);

/* "echo N > pairs": two packets close together, then silence. N times. */
static ssize_t pairs_store(struct device *dev, struct device_attribute *attr,
			   const char *buf, size_t len)
{
	struct tiny *t = dev_get_drvdata(dev);
	unsigned int n, i, stuck = 0;

	if (kstrtouint(buf, 0, &n) || n > 100000)
		return -EINVAL;
	stats_clear(t);
	for (i = 0; i < n; i++) {
		hw_packet(t);
		ndelay((i % 200) * 100);	/* 0 to 19.9 us */
		hw_packet(t);
		usleep_range(500, 600);
		if (rx_pending(t))
			msleep(50);		/* only slow, or forgotten? */
		if (rx_pending(t)) {		/* nobody is coming for it */
			stuck++;
			writel(1, t->regs + EDU_RAISE);
			usleep_range(500, 600);
		}
	}
	dev_info(dev, "pairs=%u stuck=%u\n", n, stuck);
	return len;
}
static DEVICE_ATTR_WO(pairs);
static struct attribute *tiny_attrs[] = {
	&dev_attr_wire.attr, &dev_attr_pairs.attr, NULL
};
ATTRIBUTE_GROUPS(tiny);

static int tiny_probe(struct pci_dev *pdev, const struct pci_device_id *id)
{
	struct net_device *ndev;
	struct tiny *t;
	int rc;

	ndev = devm_alloc_etherdev(&pdev->dev, sizeof(*t));
	if (!ndev)
		return -ENOMEM;
	SET_NETDEV_DEV(ndev, &pdev->dev);
	strscpy(ndev->name, "tiny%d", IFNAMSIZ);
	ndev->netdev_ops = &tiny_ops;
	eth_hw_addr_random(ndev);
	t = netdev_priv(ndev);
	t->ndev = ndev;
	pci_set_drvdata(pdev, t);

	rc = pcim_enable_device(pdev);
	if (rc)
		return rc;
	t->regs = pcim_iomap_region(pdev, 0, "tinynic");
	if (IS_ERR(t->regs))
		return PTR_ERR(t->regs);
	writel(~0u, t->regs + EDU_ACK);

	netif_napi_add(ndev, &t->napi, tiny_poll);
	rc = devm_request_irq(&pdev->dev, pdev->irq, tiny_irq, 0, "tinynic", t);
	if (rc)
		return rc;
	rc = devm_register_netdev(&pdev->dev, ndev);
	if (rc)
		return rc;
	dev_add_pack(&sink);
	return 0;
}

static void tiny_remove(struct pci_dev *pdev)
{
	dev_remove_pack(&sink);
}

static const struct pci_device_id tiny_ids[] = {
	{ PCI_DEVICE(0x1234, 0x11e8) },
	{ }
};
MODULE_DEVICE_TABLE(pci, tiny_ids);

static struct pci_driver tiny_driver = {
	.name       = "tinynic",
	.id_table   = tiny_ids,
	.probe      = tiny_probe,
	.remove     = tiny_remove,
	.dev_groups = tiny_groups,
};
module_pci_driver(tiny_driver);
MODULE_DESCRIPTION("Receive path with and without NAPI");
MODULE_LICENSE("GPL");
```

</details>

실제 드라이버에는 송신, 링크 상태, DMA 매핑, 링에 새 버퍼를 채워 넣는 일이 더 있습니다. 그쪽은 v6.12의 [`e1000e_poll()`](https://github.com/torvalds/linux/blob/v6.12/drivers/net/ethernet/intel/e1000e/netdev.c#L2658)처럼 이미 있는 드라이버를 옆에 두고 봅니다.

## 정리

- 처리기는 막고 예약만 합니다. 거두는 일은 poll이 `budget`개까지 합니다.
- `budget`을 다 썼으면 그대로 돌려주고, 덜 썼으면 `napi_complete_done()`이 참일 때만 인터럽트를 엽니다.
- 연 다음 링을 다시 봅니다. 부하 시험으로는 이 버그가 보이지 않으므로 패킷 두 개와 침묵으로 시험합니다.
- NAPI가 처리 능력을 늘려 주지는 않습니다. 넘치는 패킷을 CPU를 쓰기 전에 버리게 해 줍니다.

## 다음 편

7-18에서는 SoC의 DMA 컨트롤러에 복사를 맡깁니다.

## 관련 항목

- [PE 3-06: Interrupt Storm 처리](/blog/embedded/performance-engineering/part3-06-interrupt-storm) — 처리량이 0이 되는 이유와 한계 빈도 계산
- [11-08: DMA 완료 통지](/blog/embedded/modern-recipes/part11-08-dma-completion) — 인터럽트와 poll 사이에서 고르는 계산
- [7-13: IRQ affinity](/blog/embedded/modern-recipes/part7-13-irq-affinity) — 인터럽트를 받을 CPU 정하기
