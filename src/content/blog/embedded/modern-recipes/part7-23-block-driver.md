---
title: "블록 드라이버는 어떻게 동작할까 — queue_rq에서 복사하면 안 되는 이유"
slug: "embedded/modern-recipes/part7-23-block-driver"
date: 2026-12-31T14:40:00
description: "RAM에 저장하는 blk-mq 디스크 드라이버를 만들어 ext4를 올립니다. 느린 접근을 queue_rq 안에서 하면 요청한 프로그램이 멈추는 것을 재고, 완료를 뒤로 미루는 구조로 바꾼 뒤, 쓰기 캐시를 알리지 않으면 fsync한 파일도 전원 차단에 사라지는 것을 확인합니다."
series: "Modern Embedded Recipes"
seriesOrder: 166
tags: [recipes, linux, block-driver, blk-mq, flush]
topics: ["embedded"]
draft: true
---

## 한 줄 요약

> **`queue_rq()`는 요청을 접수하는 곳이고, 일은 다른 곳에서 끝냅니다.** 장치가 느리면 접수만 하고 돌아온 뒤 `blk_mq_end_request()`로 완료를 알립니다. 장치에 쓰기 캐시가 있다면 커널에 알려야 `fsync()`가 의미를 가집니다.

## 어떤 상황에서 쓰나

FPGA나 SPI 뒤에 저장 장치를 붙였습니다. 여기에 ext4를 올리려면 [7-07](/blog/embedded/modern-recipes/part7-07-char-driver)의 문자 장치로는 안 되고 블록 장치가 필요합니다. 예제를 찾아보면 RAM 디스크가 많고, 요청을 받는 함수 `queue_rq()`에서 바로 `memcpy()`를 합니다. 그 자리를 내 SPI 전송으로 바꾸면 될까요?

파일 시스템이 블록 장치에 주는 일은 세 종류입니다. "몇 번 섹터부터 읽어라", "써라", 그리고 "지금까지 쓴 것을 정말로 저장해라"입니다. 커널의 blk-mq가 이것을 `struct request`로 묶어 드라이버의 `queue_rq()`에 넘깁니다.

### 실습 환경

장치 대신 RAM 64 MB를 두 벌 씁니다. 하나는 전원이 꺼져도 남는 매체, 하나는 사라지는 쓰기 캐시입니다. 느린 장치는 요청마다 자는 것으로 흉내 냅니다. QEMU 11.2.0의 arm64 VM, Debian 13, 커널 `6.12.123+deb13-arm64`에서 돌렸고 소스 링크는 v6.12입니다. 실제 SPI나 FPGA 장치로는 돌리지 않았습니다.

## 요청 하나를 처리하는 코드

드라이버 전체는 [글 끝](#전체-드라이버)에 있습니다. 데이터를 옮기는 부분입니다.

```c
	rq_for_each_segment(bv, rq, iter) {
		void *p = bvec_kmap_local(&bv);
		unsigned int off;

		for (off = 0; off < bv.bv_len; off += SECTOR_SIZE)
			copy_sector(p + off, s++, req_op(rq) == REQ_OP_WRITE);
		...
		kunmap_local(p);
	}
```

- `blk_rq_pos(rq)`는 시작 위치입니다. 장치의 블록 크기와 관계없이 항상 512바이트 단위입니다.
- 요청 하나의 메모리는 이어져 있지 않습니다. 여러 페이지 조각(`bio_vec`)이므로 하나씩 돕니다. DMA가 되는 장치라면 복사하는 대신 이 조각들을 `blk_rq_map_sg()`로 목록을 만들어 넘깁니다.
- 실패는 반환값으로 알립니다. `BLK_STS_IOERR`는 I/O 오류, `BLK_STS_NOTSUPP`는 모르는 명령입니다. 모르는 명령을 성공으로 돌려주면 데이터가 조용히 망가집니다.

먼저 정말 디스크처럼 되는지 봅니다.

```text
# insmod memblk.ko && lsblk /dev/memblk0
NAME    MAJ:MIN RM SIZE RO TYPE MOUNTPOINTS
memblk0 259:0    0  64M  0 disk 
# mkfs.ext4 -q /dev/memblk0 && mount /dev/memblk0 /mnt2
# cp -r /usr/include/linux /mnt2; umount /mnt2; e2fsck -fn /dev/memblk0 | tail -1
/dev/memblk0: 829/16384 files (0.2% non-contiguous), 14989/65536 blocks
```

## `queue_rq()`에서 다 하면

`in_queue_rq=1`은 접수한 자리에서 일을 끝까지 합니다. `access_ms=5`로 요청마다 5 ms씩 자게 하고, 프로그램이 비동기 읽기 여덟 개를 한꺼번에 맡기는 데 걸리는 시간을 쟀습니다.

```c
	blk_mq_start_request(bd->rq);
	if (in_queue_rq) {
		blk_mq_end_request(bd->rq, do_request(bd->rq));	/* wrong when slow */
	} else {
		INIT_WORK(&cmd->work, memblk_work);
		queue_work(wq, &cmd->work);
	}
	return BLK_STS_OK;
```

```text
# insmod memblk.ko access_ms=5 in_queue_rq=1; ./submit8 /dev/memblk0
sent 8 in 96.1 ms, all 8 done after 96.1 ms
# insmod memblk.ko access_ms=5; ./submit8 /dev/memblk0
sent 8 in 0.1 ms, all 8 done after 99.0 ms
```

전체 시간은 같습니다. 장치가 한 번에 하나씩 처리하니 당연합니다. 다른 것은 **맡기는 시간**입니다. 비동기로 맡겼는데 프로그램이 96 ms 동안 붙잡혔습니다. `queue_rq()`는 I/O를 요청한 스레드 위에서 그대로 불릴 수 있기 때문입니다. 하나에 5 ms가 아니라 약 12 ms인 것은 `msleep(5)`가 이 커널(`HZ=250`)의 시간 단위로 올림된 결과입니다.

더 큰 문제는 규칙 위반입니다. blk-mq는 `queue_rq()`를 [`rcu_read_lock()` 안에서](https://github.com/torvalds/linux/blob/v6.12/block/blk-mq.h#L421-L436) 부릅니다. 여기서는 잠들면 안 됩니다. 그런데 실험에서는 경고가 하나도 없었습니다. Debian 커널에는 이런 실수를 찾는 `CONFIG_DEBUG_ATOMIC_SLEEP`과 `CONFIG_PROVE_RCU`가 꺼져 있습니다. **조용히 돌아간다고 맞는 코드는 아닙니다.** 드라이버를 만드는 동안에는 두 설정을 켠 커널에서 시험합니다. 켠 커널로는 이 글에서 돌리지 않았습니다.

RAM 디스크 예제가 `queue_rq()`에서 바로 복사해도 되는 이유도 여기 있습니다. `memcpy()`는 잠들지 않고 금방 끝납니다.

### 고치는 두 가지 길

**접수와 완료를 나눕니다.** 이 드라이버는 workqueue가 일을 하고 `blk_mq_end_request()`로 끝을 알립니다. DMA가 있는 장치라면 `queue_rq()`에서 명령을 걸고 돌아온 뒤 인터럽트 처리기에서 `blk_mq_complete_request()`를 부릅니다. 명령 번호를 어떻게 관리하는지는 [11-07](/blog/embedded/modern-recipes/part11-07-cq-sq)에 있습니다.

**잠들어도 되는 `queue_rq()`를 달라고 합니다.** tag set의 `flags`에 `BLK_MQ_F_BLOCKING`을 넣으면 blk-mq가 잠들 수 있는 방식으로 보호합니다. SD 카드 드라이버가 [이렇게 합니다](https://github.com/torvalds/linux/blob/v6.12/drivers/mmc/core/queue.c#L444). 가장 적게 고치는 방법이지만 맡긴 쪽은 여전히 기다릴 수 있습니다. `blocking=1`로 돌린 결과입니다.

```text
sent 8 in 94.7 ms, all 8 done after 94.7 ms
```

첫째 길에는 조건이 하나 있습니다. workqueue를 만들 때 `WQ_MEM_RECLAIM`을 줍니다. 메모리가 모자라면 커널은 이 디스크에 데이터를 써서 메모리를 비우려 합니다. 그때 일할 스레드를 새로 만들 메모리가 없으면 서로 기다립니다.

## `fsync()`가 성공했는데 파일이 없습니다

많은 저장 장치는 쓰기를 캐시에 받아 두고 바로 끝났다고 답합니다. 커널은 그것을 알아야 `fsync()` 때 "캐시를 비워라"는 명령(`REQ_OP_FLUSH`)을 보냅니다. 알리는 곳은 디스크를 만들 때 넘기는 `queue_limits`입니다.

```c
	struct queue_limits lim = {
		.logical_block_size = SECTOR_SIZE,
		.features = announce_cache ? BLK_FEAT_WRITE_CACHE : 0,
	};
```

알리지 않으면 커널은 캐시가 없다고 믿고, flush 요청을 드라이버에 보내지도 않은 채 [성공으로 끝냅니다](https://github.com/torvalds/linux/blob/v6.12/block/blk-core.c#L785-L791).

실험 순서는 이렇습니다. 설정 파일 `v1`을 쓰고 캐시까지 비웁니다. `v2`를 새 이름으로 쓰고 `fsync`한 뒤 이름을 바꾸고, 파일 시스템 전체를 다시 `sync`합니다. 그 순간 전원을 끊습니다. `power`에 0을 쓰면 캐시를 버리고 모든 I/O를 실패시킵니다.

```bash
P=/sys/module/memblk/parameters/power
insmod memblk.ko announce_cache=0           # then again with 1
mkfs.ext4 -q /dev/memblk0; mount /dev/memblk0 /mnt2
echo v1 > /mnt2/settings; sync; sleep 1; echo 1 > $P
echo v2 > /mnt2/settings.new; sync /mnt2/settings.new; echo "fsync exit $?"
mv /mnt2/settings.new /mnt2/settings; sync -f /mnt2; echo "syncfs exit $?"
echo 0 > $P; umount /mnt2; echo 1 > $P      # power cut, then power on
mount /dev/memblk0 /mnt2; cat /mnt2/settings
```

`announce_cache=0`일 때입니다. `mkfs`와 마운트 메시지는 뺐습니다.

```text
fsync exit 0
syncfs exit 0
memblk: power cut, 50 sectors lost, 1 flushes so far
v1
```

`announce_cache=1`일 때입니다.

```text
fsync exit 0
syncfs exit 0
memblk: power cut, 14 sectors lost, 14 flushes so far
v2
```

두 번 모두 프로그램은 성공했다고 들었습니다. 캐시를 알리지 않은 쪽은 옛 설정으로 돌아갔습니다. 그쪽의 flush 한 번은 실험용으로 제가 비운 것이고, 커널이 보낸 것은 없습니다. 알린 쪽도 14섹터를 잃었지만, 저장을 약속한 뒤에 쓴 것이라 파일은 온전합니다.

이 버그는 전원을 끊어 보기 전에는 보이지 않습니다. 내 장치가 어떻게 알려졌는지는 바로 볼 수 있습니다.

```text
# cat /sys/block/memblk0/queue/write_cache
write back
```

`write back`이면 flush가 옵니다. `write through`면 오지 않습니다. 캐시가 있는 장치에서 `write through`가 보이면 드라이버를 고칩니다. 반대로 드라이버가 flush 명령을 받고 아무것도 하지 않은 채 성공을 돌려주는 것도 같은 결과를 냅니다.

## 내릴 때의 순서

`del_gendisk()`를 가장 먼저 부릅니다. 새 I/O를 막고 돌던 I/O가 끝나기를 기다립니다. 그다음에 `put_disk()`, `blk_mq_free_tag_set()`, workqueue와 메모리 순서로 정리합니다. 메모리를 먼저 풀면 아직 돌던 요청이 풀린 메모리를 씁니다.

반대로 올릴 때는 `add_disk()`가 마지막입니다. 이 함수가 끝나기도 전에 커널이 파티션 표를 읽으려고 첫 요청을 보냅니다.

이 드라이버에 없는 것도 있습니다. 응답하지 않는 장치를 위한 `.timeout`이 없습니다. 이 콜백이 없으면 blk-mq는 [시간을 다시 잴 뿐](https://github.com/torvalds/linux/blob/v6.12/block/blk-mq.c#L1532-L1546) 요청을 끝내 주지 않습니다. 실제 장치에서는 명령을 취소하거나 장치를 리셋하는 코드가 필요합니다.

## 블록 드라이버가 정말 필요한가

| 상황 | 선택 |
|---|---|
| SPI NOR, raw NAND | 블록 드라이버가 아니라 MTD 드라이버. 마모와 불량 블록을 맡을 층이 필요함 |
| SD, eMMC, NVMe, USB 저장 장치 | 이미 있는 드라이버 |
| 저장 방식을 사용자 공간에서 정하고 싶음 | [`ublk`](https://github.com/torvalds/linux/blob/v6.12/Documentation/block/ublk.rst)이나 `nbd` |
| 섹터 단위로 다시 쓸 수 있는 새 하드웨어 | 이 글의 구조 |

## 전체 드라이버

> ⚠️ `power`에 0을 쓰는 시험은 이 RAM 디스크의 내용을 일부러 잃게 합니다. `mkfs.ext4`의 대상이 `/dev/memblk0`인지 확인하고, 버려도 되는 VM에서 돌립니다.

```bash
echo "obj-m += memblk.o" > Makefile
make -C /lib/modules/$(uname -r)/build M=$PWD modules
gcc -O2 -Wall -o submit8 submit8.c
sudo insmod memblk.ko access_ms=5 in_queue_rq=1
sudo ./submit8 /dev/memblk0; sudo rmmod memblk
```

<details>
<summary>memblk.c 전체</summary>

```c title="memblk.c"
// SPDX-License-Identifier: GPL-2.0
/* memblk.c - 64 MB disk in RAM, with a slow access and a write cache to lose */
#include <linux/bitmap.h>
#include <linux/blk-mq.h>
#include <linux/delay.h>
#include <linux/module.h>
#include <linux/vmalloc.h>

#define DISK_SECTORS (64 * 2048)	/* 512-byte sectors */

static bool in_queue_rq;	/* wrong when access_ms > 0: sleep in queue_rq */
module_param(in_queue_rq, bool, 0444);
static uint access_ms;		/* time one request takes, slept */
module_param(access_ms, uint, 0444);
static bool blocking;		/* ask blk-mq for a queue_rq that may sleep */
module_param(blocking, bool, 0444);
static bool announce_cache = true;	/* tell the block layer about the cache */
module_param(announce_cache, bool, 0444);

static u8 *media;		/* survives a power cut */
static u8 *cache;		/* does not */
static unsigned long *dirty;	/* sectors that are newer in the cache */
static bool powered = true;
static atomic_t flushes = ATOMIC_INIT(0);

static struct blk_mq_tag_set tags;
static struct gendisk *disk;
static struct workqueue_struct *wq;

struct memblk_cmd {		/* one per request, allocated by blk-mq */
	struct work_struct work;
};

static void copy_sector(void *buf, sector_t s, bool write)
{
	size_t off = s << SECTOR_SHIFT;

	if (write) {
		memcpy(cache + off, buf, SECTOR_SIZE);
		set_bit(s, dirty);
	} else {
		memcpy(buf, (test_bit(s, dirty) ? cache : media) + off, SECTOR_SIZE);
	}
}

static void flush_cache(void)
{
	unsigned long s;

	for_each_set_bit(s, dirty, DISK_SECTORS) {
		memcpy(media + (s << SECTOR_SHIFT), cache + (s << SECTOR_SHIFT), SECTOR_SIZE);
		clear_bit(s, dirty);
	}
	atomic_inc(&flushes);
}

static blk_status_t do_request(struct request *rq)
{
	sector_t s = blk_rq_pos(rq);
	struct req_iterator iter;
	struct bio_vec bv;

	if (access_ms)
		msleep(access_ms);	/* stands in for an SPI or USB transfer */
	if (!READ_ONCE(powered))
		return BLK_STS_IOERR;

	switch (req_op(rq)) {
	case REQ_OP_FLUSH:
		flush_cache();
		return BLK_STS_OK;
	case REQ_OP_READ:
	case REQ_OP_WRITE:
		break;
	default:
		return BLK_STS_NOTSUPP;
	}

	rq_for_each_segment(bv, rq, iter) {
		void *p = bvec_kmap_local(&bv);
		unsigned int off;

		for (off = 0; off < bv.bv_len; off += SECTOR_SIZE)
			copy_sector(p + off, s++, req_op(rq) == REQ_OP_WRITE);
		if (req_op(rq) == REQ_OP_READ)
			flush_dcache_page(bv.bv_page);
		kunmap_local(p);
	}
	return BLK_STS_OK;
}

static void memblk_work(struct work_struct *work)
{
	struct memblk_cmd *cmd = container_of(work, struct memblk_cmd, work);
	struct request *rq = blk_mq_rq_from_pdu(cmd);

	blk_mq_end_request(rq, do_request(rq));
}

static blk_status_t memblk_queue_rq(struct blk_mq_hw_ctx *hctx,
				    const struct blk_mq_queue_data *bd)
{
	struct memblk_cmd *cmd = blk_mq_rq_to_pdu(bd->rq);

	blk_mq_start_request(bd->rq);
	if (in_queue_rq) {
		blk_mq_end_request(bd->rq, do_request(bd->rq));
	} else {
		INIT_WORK(&cmd->work, memblk_work);
		queue_work(wq, &cmd->work);
	}
	return BLK_STS_OK;		/* accepted; the result comes later */
}

static const struct blk_mq_ops memblk_mq_ops = { .queue_rq = memblk_queue_rq };
static const struct block_device_operations memblk_fops = { .owner = THIS_MODULE };

/*
 * Test only. "0" cuts the power: the cache is gone and all I/O fails.
 * "1" turns it on again, and empties the cache as an idle disk would.
 */
static int power_set(const char *val, const struct kernel_param *kp)
{
	bool on;
	int rc = kstrtobool(val, &on);

	if (rc)
		return rc;
	WRITE_ONCE(powered, on);
	flush_workqueue(wq);
	if (on) {
		flush_cache();
	} else {
		pr_info("memblk: power cut, %u sectors lost, %d flushes so far\n",
			bitmap_weight(dirty, DISK_SECTORS), atomic_read(&flushes));
		bitmap_zero(dirty, DISK_SECTORS);
	}
	return 0;
}
static const struct kernel_param_ops power_ops = {
	.set = power_set, .get = param_get_bool,
};
module_param_cb(power, &power_ops, &powered, 0644);

static void memblk_free(void)
{
	if (wq)
		destroy_workqueue(wq);
	bitmap_free(dirty);
	vfree(cache);
	vfree(media);
}

static int __init memblk_init(void)
{
	struct queue_limits lim = {
		.logical_block_size = SECTOR_SIZE,
		.features = announce_cache ? BLK_FEAT_WRITE_CACHE : 0,
	};
	int rc = -ENOMEM;

	media = vzalloc(DISK_SECTORS * SECTOR_SIZE);
	cache = vzalloc(DISK_SECTORS * SECTOR_SIZE);
	dirty = bitmap_zalloc(DISK_SECTORS, GFP_KERNEL);
	wq = alloc_ordered_workqueue("memblk", WQ_MEM_RECLAIM);
	if (!media || !cache || !dirty || !wq)
		goto free;

	tags.ops = &memblk_mq_ops;
	tags.nr_hw_queues = 1;
	tags.queue_depth = 32;
	tags.numa_node = NUMA_NO_NODE;
	tags.flags = blocking ? BLK_MQ_F_BLOCKING : 0;
	tags.cmd_size = sizeof(struct memblk_cmd);
	rc = blk_mq_alloc_tag_set(&tags);
	if (rc)
		goto free;

	disk = blk_mq_alloc_disk(&tags, &lim, NULL);
	if (IS_ERR(disk)) {
		rc = PTR_ERR(disk);
		goto free_tags;
	}
	disk->fops = &memblk_fops;
	strscpy(disk->disk_name, "memblk0");
	set_capacity(disk, DISK_SECTORS);
	rc = add_disk(disk);		/* I/O may arrive before this returns */
	if (rc)
		goto put;
	return 0;
put:
	put_disk(disk);
free_tags:
	blk_mq_free_tag_set(&tags);
free:
	memblk_free();
	return rc;
}

static void __exit memblk_exit(void)
{
	del_gendisk(disk);		/* no new I/O, waits for running I/O */
	put_disk(disk);
	blk_mq_free_tag_set(&tags);
	memblk_free();
}

module_init(memblk_init);
module_exit(memblk_exit);
MODULE_DESCRIPTION("RAM-backed blk-mq example disk");
MODULE_LICENSE("GPL");
```

</details>

<details>
<summary>submit8.c: 읽기 여덟 개를 맡기는 시간 재기</summary>

```c title="submit8.c"
/* submit8.c - how long does it take to hand over eight reads, and to get them back? */
#define _GNU_SOURCE
#include <fcntl.h>
#include <linux/aio_abi.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/syscall.h>
#include <time.h>
#include <unistd.h>

static double ms(void)
{
	struct timespec t;

	clock_gettime(CLOCK_MONOTONIC, &t);
	return t.tv_sec * 1e3 + t.tv_nsec / 1e6;
}

int main(int argc, char **argv)
{
	int fd = open(argv[argc - 1], O_RDONLY | O_DIRECT);
	struct iocb cb[8] = {0}, *list[8];
	struct io_event ev[8];
	aio_context_t ctx = 0;
	void *buf;

	if (fd < 0 || posix_memalign(&buf, 4096, 8 * 4096) || syscall(SYS_io_setup, 8, &ctx))
		return perror("setup"), 1;
	for (int i = 0; i < 8; i++) {
		cb[i].aio_fildes = fd;
		cb[i].aio_lio_opcode = IOCB_CMD_PREAD;
		cb[i].aio_buf = (unsigned long)buf + i * 4096;
		cb[i].aio_nbytes = 4096;
		cb[i].aio_offset = i * 1048576L;
		list[i] = &cb[i];
	}
	double t0 = ms();
	long sent = syscall(SYS_io_submit, ctx, 8, list);
	double t1 = ms();
	long done = syscall(SYS_io_getevents, ctx, 8, 8, ev, NULL);
	double t2 = ms();

	printf("sent %ld in %.1f ms, all %ld done after %.1f ms\n", sent, t1 - t0, done, t2 - t0);
	return 0;
}
```

</details>

## 정리

- `queue_rq()`는 접수하는 곳입니다. 잠들거나 오래 걸리는 일은 workqueue나 DMA로 넘기고 완료를 따로 알립니다.
- `BLK_MQ_F_BLOCKING`을 쓰면 잠들 수는 있지만, 요청한 프로그램이 기다릴 수 있습니다.
- 쓰기 캐시가 있으면 `BLK_FEAT_WRITE_CACHE`로 알리고 `REQ_OP_FLUSH`에서 정말로 비웁니다. 아니면 `fsync()`는 거짓말이 됩니다.
- 출하 전에 `write_cache`를 읽고, `fsync` 직후에 전원을 끊어 봅니다.

## 다음 편

8부의 [8-01: 임베디드 동적 메모리](/blog/embedded/modern-recipes/part8-01-dynamic-memory)로 넘어갑니다.

## 관련 항목

- [7-07: 캐릭터 드라이버 작성](/blog/embedded/modern-recipes/part7-07-char-driver) — 파일 시스템이 필요 없는 장치라면
- [11-07: Submission Queue·Completion Queue](/blog/embedded/modern-recipes/part11-07-cq-sq) — 명령을 여러 개 걸어 두는 하드웨어 큐
- [7-06: 커널 모듈](/blog/embedded/modern-recipes/part7-06-kernel-module) — 모듈을 빌드하고 올리는 방법
