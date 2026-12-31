---
title: "드라이버의 값을 어떻게 내보낼까 — sysfs, debugfs, ioctl, netlink 고르기"
slug: "embedded/modern-recipes/part7-25-driver-user-interface"
date: 2026-12-31T17:10:00
description: "조도 센서 하나를 sysfs, debugfs, ioctl로 내보내 비교합니다. 파일 두 개로 나눈 값이 어쩌다 열 배로 틀리는 것을 재고, 계산한 값 하나나 한 번의 호출로 고칩니다. ioctl 구조체를 키웠을 때 생기는 일과 netlink를 쓸 때까지 표로 정리합니다."
series: "Modern Embedded Recipes"
seriesOrder: 174
tags: [recipes, linux, sysfs, debugfs, ioctl, netlink]
topics: ["embedded"]
draft: true
---

## 한 줄 요약

> **값 하나는 sysfs, 함께 읽어야 하는 값 여러 개는 ioctl, 개발자만 볼 것은 debugfs, 여러 프로그램이 기다리는 사건은 netlink입니다.** 서로 맞아야 하는 두 값을 sysfs 파일 둘로 나누면 가끔 틀린 값이 나옵니다.

## 어떤 상황에서 쓰나

조도 센서 드라이버를 만들었습니다. 이 센서는 밝기에 따라 측정 범위를 스스로 바꿉니다. 그래서 값이 둘입니다. 센서가 센 수 `raw`와 배율 `scale`이고, 조도는 `raw * scale`입니다.

이것을 앱에 넘기려고 보니 길이 넷입니다. sysfs, debugfs, ioctl, netlink. 검색하면 예제는 다 나오는데 어느 것을 써야 하는지는 잘 나오지 않습니다. 그래서 드라이버 하나에 앞의 셋을 모두 달고 같은 값을 읽어 봤습니다. 각각을 만드는 자세한 방법은 [7-07](/blog/embedded/modern-recipes/part7-07-char-driver)과 [7-12](/blog/embedded/modern-recipes/part7-12-sysfs)에 있고, 이 글은 고르는 문제만 다룹니다.

센서를 쓰는 드라이버라면 먼저 볼 것이 있습니다. 커널에는 센서(IIO), 온도와 전압(hwmon), 버튼(input), LED를 위한 틀이 이미 있고 그 안에서는 파일 이름과 형식이 정해져 있습니다. 틀에 맞는 장치라면 아래 고민을 할 필요가 없습니다.

### 실습 환경

QEMU 11.2.0의 arm64 VM(CPU 2개), Debian 13, 커널 `6.12.123+deb13-arm64`입니다. 진짜 센서 대신 커널 스레드가 1 ms쯤마다 범위를 바꿉니다. **빛은 늘 2000 lx이고 `(raw, scale)`만 `(2000, 1)`과 `(200, 10)`을 오갑니다.** 따라서 2000이 아닌 값은 모두 틀린 값입니다. 실제 센서는 이렇게 자주 바꾸지 않으므로 아래의 틀린 횟수는 실제 비율이 아닙니다. 소스 링크는 v6.12입니다.

## 파일 두 개로 나누면

`raw`와 `scale`을 sysfs 파일로 하나씩 만들었습니다. 파일 하나에 값 하나라는 규칙대로입니다. 셸에서 여덟 번 읽어 봅니다.

```bash
cd /sys/class/misc/lux0
for i in 1 2 3 4 5 6 7 8; do echo $(($(cat raw) * $(cat scale))); done | xargs
```

```text
2000 2000 2000 2000 20000 200 2000 2000
```

빛은 그대로인데 열 배와 10분의 1이 나왔습니다. `raw`를 읽고 `scale`을 읽는 사이에 범위가 바뀐 것입니다. 드라이버에는 잠금이 있습니다. 그런데 잠금은 파일 하나를 읽는 동안만 두 값을 지켜 줍니다. 파일 둘을 읽는 사이는 앱의 시간이라 드라이버가 막을 수 없습니다.

C 프로그램처럼 빨리 읽으면 드물어질 뿐 없어지지 않습니다. 세 가지 방법으로 10만 번씩 읽은 결과입니다.

```text
sysfs raw, then scale     38 of 100000 wrong, from 200 to 20000 lx
sysfs illuminance          0 of 100000 wrong, from 2000 to 2000 lx
ioctl LUX_GET              0 of 100000 wrong, from 2000 to 2000 lx
```

네 번 돌렸을 때 첫 줄은 38, 18, 17, 13이었습니다. 만 번에 몇 번 틀리는 버그는 시험에서 나오지 않고 현장에서 "가끔 화면이 번쩍인다"로 돌아옵니다.

### 고치는 방법 두 가지

**계산해서 하나로 내보냅니다.** 앱이 원하는 것은 조도이지 배율이 아닙니다. 드라이버가 잠금 안에서 두 값을 함께 복사한 뒤 곱해서 `illuminance` 파일 하나로 줍니다. 파일은 하나, 읽기도 한 번이라 섞일 틈이 없습니다. 대부분은 이것으로 끝납니다.

**꼭 둘 다 필요하면 한 번의 호출로 줍니다.** ioctl은 구조체를 통째로 복사하므로 두 값이 같은 순간의 것입니다.

```c
	s = get_sample();		/* copies both numbers under the lock */
	return copy_to_user((void __user *)arg, &s, sizeof(s)) ? -EFAULT : 0;
```

파일 하나에 `2000 1`처럼 둘을 적는 방법도 있습니다. 커널 문서는 파일 하나에 값 하나를 권하고, 같은 종류의 값 배열까지는 [허용합니다](https://github.com/torvalds/linux/blob/v6.12/Documentation/filesystems/sysfs.rst). 종류가 다른 값을 한 줄에 넣으면 나중에 하나를 더할 때 앱의 파싱이 깨집니다.

쓰는 쪽도 같습니다. `width`와 `height`를 따로 쓰면 그 사이의 장치는 반만 바뀐 상태입니다. 설정 여러 개가 한꺼번에 바뀌어야 하면 ioctl로 받거나, 값을 모아 두었다가 `apply` 파일에 쓸 때 적용합니다.

## ioctl은 약속이 굳습니다

ioctl의 약점은 구조체의 모양이 곧 약속이라는 것입니다. 다음 버전에 온도를 더하기로 했다고 해 봅시다.

```c
struct lux_sample {
	__u32 raw;
	__u32 scale;
	__u32 temp;	/* added later */
};
#define LUX_GET _IOR('L', 1, struct lux_sample)
```

새 헤더로 빌드한 앱을 옛 드라이버에서 돌렸습니다.

```text
LUX_GET: Inappropriate ioctl for device
```

`_IOR`는 구조체의 크기를 번호 안에 넣습니다. 구조체가 커지면 이름은 같아도 다른 명령이 됩니다. 옛 앱과 새 드라이버의 조합도 마찬가지입니다. 조용히 엉뚱한 메모리를 읽는 것보다는 낫지만, 앱과 커널을 따로 업데이트하는 제품이라면 한쪽이 멈춥니다.

[커널 문서의 권고](https://github.com/torvalds/linux/blob/v6.12/Documentation/driver-api/ioctl.rst)를 줄이면 이렇습니다.

- 있는 명령은 바꾸지 않습니다. `LUX_GET2`를 새 번호로 만들고 옛 명령도 남깁니다.
- `long`과 포인터를 구조체에 넣지 않습니다. 32비트 앱과 64비트 커널에서 크기가 다릅니다. `__u32`, `__u64`를 씁니다.
- 중간에 빈자리가 생기지 않게 맞춥니다. 빈자리는 이름 붙은 `reserved` 필드로 채우고 0으로 지웁니다. 지우지 않으면 커널 메모리가 앱으로 샙니다.
- 모르는 명령에는 `-ENOTTY`를 돌려줍니다.
- 32비트 앱을 위해 `.compat_ioctl`도 채웁니다. 위 규칙을 지켰다면 `compat_ptr_ioctl` 한 줄이면 됩니다.

셸에서 바로 쓸 수 없다는 점도 있습니다. 현장에서 `cat`으로 확인하고 싶은 값이라면 sysfs에도 하나 둡니다. 그리고 `/dev/lux0`은 기본 권한이 `crw-------`라 root만 엽니다. 일반 사용자로 도는 앱이 쓰려면 udev 규칙으로 그룹을 줍니다.

## debugfs는 약속이 아닙니다

범위가 몇 번 바뀌었는지, 스레드 이름이 무엇인지는 개발할 때만 궁금합니다. 이런 것은 debugfs에 형식 없이 적습니다.

```text
# cat /sys/kernel/debug/lux/state
raw=2000 scale=1 switches=908 thread=lux-range
```

한 줄에 다 보여서 편하고, 두 값이 같은 순간의 것이기도 합니다. 그래서 앱이 이 파일을 읽게 만들고 싶어집니다. 하지 말아야 할 이유는 세 가지입니다.

첫째, 일반 사용자는 읽지 못합니다. 파일이 `0444`여도 위쪽 디렉터리가 `drwx------ root`입니다.

```text
$ cat /sys/class/misc/lux0/illuminance /sys/kernel/debug/lux/state      (as nobody)
2000
cat: /sys/kernel/debug/lux/state: Permission denied
```

둘째, 제품에는 없을 수 있습니다. 출고 이미지에서는 보안을 위해 debugfs를 마운트하지 않거나 `CONFIG_DEBUG_FS`를 끄는 일이 흔합니다. 마운트를 풀고 모듈을 다시 올려 보니 모듈과 sysfs, ioctl은 그대로 동작했고 debugfs 파일만 보이지 않았습니다. 드라이버도 debugfs가 있는지에 기대면 안 되므로, `debugfs_create_*()`의 실패는 확인하지 않고 넘어갑니다.

셋째, 문서가 [안정된 ABI로 만든 것이 아니라고](https://github.com/torvalds/linux/blob/v6.12/Documentation/filesystems/debugfs.rst) 밝힙니다. 다음 커널에서 형식이 바뀌어도 할 말이 없습니다. 같은 문서는 그래도 쓰는 사람이 생기면 유지해야 할 수 있다고 경고하므로, 앱이 읽기 시작하기 전에 sysfs나 ioctl로 옮깁니다.

## 값이 바뀌었을 때 알리기

지금까지는 앱이 물어보는 방식이었습니다. "너무 밝아졌다"처럼 드라이버가 먼저 알려야 하는 일은 누가 듣는지로 나눕니다.

| 듣는 쪽 | 방법 |
|---|---|
| 프로그램 하나, 값 하나 | sysfs 파일에 `poll()`, 드라이버는 `sysfs_notify()` ([7-12](/blog/embedded/modern-recipes/part7-12-sysfs)) |
| 프로그램 하나, 놓치면 안 되는 사건의 흐름 | 문자 장치의 `read()`와 `poll()`, 드라이버 안에 큐 |
| 여러 프로그램이 같은 사건을 | generic netlink의 멀티캐스트 |

`sysfs_notify()`는 "바뀌었다"만 알립니다. 앱이 깨어나 읽기 전에 두 번 바뀌면 마지막 값만 봅니다. 버튼 횟수처럼 하나하나가 중요한 일에는 쓰지 않습니다.

netlink는 소켓입니다. 메시지는 정해진 구조체가 아니라 [종류, 길이, 값이 붙은 속성의 나열](https://github.com/torvalds/linux/blob/v6.12/Documentation/userspace-api/netlink/intro.rst)이라, 속성을 더해도 옛 앱은 모르는 것을 건너뛰면 됩니다. ioctl의 구조체 문제가 없는 대신 드라이버와 앱 모두 코드가 길어지고 셸에서 보기 어렵습니다. 네트워크 설정, CAN, Wi-Fi가 이것을 씁니다. **받는 쪽이 느려 소켓 버퍼가 차면 메시지가 사라지고 앱은 `ENOBUFS`를 받습니다.** 그래서 받는 쪽은 놓쳤을 때 현재 상태를 다시 묻는 길을 함께 갖춰야 합니다. netlink는 이 글에서 돌려 보지 않았습니다.

## 고르는 표

위에서부터 읽다가 맞는 줄에서 멈춥니다.

| 내보낼 것 | 선택 |
|---|---|
| 센서, 버튼, LED처럼 커널에 틀이 있는 것 | IIO, hwmon, input, LED 클래스 |
| 개발할 때만 볼 내부 상태 | debugfs |
| 가끔 읽거나 쓰는 값 하나 | sysfs |
| 같은 순간의 값이어야 하는 여러 개, 한꺼번에 바꿀 설정 | ioctl |
| 여러 프로그램에 알릴 사건, 항목이 계속 늘어날 정보 | generic netlink |
| 초당 수천 번 이상의 데이터 | 문자 장치의 `read()`, 더 크면 [`mmap()`](/blog/embedded/modern-recipes/part7-09-mmap) |

하나만 고를 필요는 없습니다. 흔한 조합은 설정과 데이터는 `/dev`로, 현장에서 볼 값 두세 개는 sysfs로, 나머지는 debugfs로 보내는 것입니다. debugfs 말고는 앱이 쓰기 시작한 뒤에 없애기 어렵습니다. 확신이 없으면 debugfs에 먼저 두었다가 필요가 분명해지면 옮깁니다.

## 전체 코드

`lux.h`, `lux.c`, `readlux.c`를 한 디렉터리에 두고 빌드합니다.

```bash
echo "obj-m += lux.o" > Makefile
make -C /lib/modules/$(uname -r)/build M=$PWD modules
gcc -O2 -Wall -Wextra -o readlux readlux.c
gcc -O2 -Wall -Wextra -DLUX_V2 -o readlux2 readlux.c     # the app with the larger struct
sudo insmod lux.ko; sudo ./readlux; sudo ./readlux2; sudo rmmod lux
```

<details>
<summary>lux.h</summary>

```c title="lux.h"
/* lux.h - shared by the driver and the programs that use it */
#include <linux/ioctl.h>
#include <linux/types.h>

struct lux_sample {
	__u32 raw;	/* what the sensor counted */
	__u32 scale;	/* illuminance = raw * scale */
#ifdef LUX_V2
	__u32 temp;	/* added later: this changes the ioctl number */
#endif
};

#define LUX_GET _IOR('L', 1, struct lux_sample)
```

</details>

<details>
<summary>lux.c</summary>

```c title="lux.c"
// SPDX-License-Identifier: GPL-2.0
/* lux.c - a pretended light sensor that switches its range by itself.
 * The light never changes: 2000 lx. Only (raw, scale) changes.
 */
#include <linux/debugfs.h>
#include <linux/delay.h>
#include <linux/kthread.h>
#include <linux/miscdevice.h>
#include <linux/module.h>
#include <linux/mutex.h>
#include <linux/seq_file.h>
#include <linux/uaccess.h>
#include "lux.h"

static DEFINE_MUTEX(lock);
static struct lux_sample now = { .raw = 2000, .scale = 1 };
static unsigned long switches;
static struct task_struct *task;
static struct dentry *dir;

static struct lux_sample get_sample(void)
{
	struct lux_sample s;

	mutex_lock(&lock);
	s = now;
	mutex_unlock(&lock);
	return s;
}

static int range_thread(void *unused)
{
	while (!kthread_should_stop()) {
		mutex_lock(&lock);
		if (now.scale == 1)
			now = (struct lux_sample){ .raw = 200, .scale = 10 };
		else
			now = (struct lux_sample){ .raw = 2000, .scale = 1 };
		switches++;
		mutex_unlock(&lock);
		usleep_range(900, 1100);
	}
	return 0;
}

/* sysfs: /sys/class/misc/lux0/{raw,scale,illuminance} */
static ssize_t raw_show(struct device *d, struct device_attribute *a, char *buf)
{
	return sysfs_emit(buf, "%u\n", get_sample().raw);
}
static DEVICE_ATTR_RO(raw);

static ssize_t scale_show(struct device *d, struct device_attribute *a, char *buf)
{
	return sysfs_emit(buf, "%u\n", get_sample().scale);
}
static DEVICE_ATTR_RO(scale);

static ssize_t illuminance_show(struct device *d, struct device_attribute *a, char *buf)
{
	struct lux_sample s = get_sample();

	return sysfs_emit(buf, "%u\n", s.raw * s.scale);
}
static DEVICE_ATTR_RO(illuminance);

static struct attribute *lux_attrs[] = {
	&dev_attr_raw.attr, &dev_attr_scale.attr, &dev_attr_illuminance.attr, NULL
};
ATTRIBUTE_GROUPS(lux);

/* ioctl on /dev/lux0: both numbers in one call */
static long lux_ioctl(struct file *f, unsigned int cmd, unsigned long arg)
{
	struct lux_sample s;

	if (cmd != LUX_GET)
		return -ENOTTY;
	s = get_sample();
	return copy_to_user((void __user *)arg, &s, sizeof(s)) ? -EFAULT : 0;
}

static const struct file_operations lux_fops = {
	.owner = THIS_MODULE,
	.unlocked_ioctl = lux_ioctl,
	.compat_ioctl = compat_ptr_ioctl,
};

static struct miscdevice lux_misc = {
	.minor = MISC_DYNAMIC_MINOR,
	.name = "lux0",
	.fops = &lux_fops,
	.groups = lux_groups,
};

/* debugfs: whatever helps the developer today */
static int state_show(struct seq_file *m, void *unused)
{
	struct lux_sample s = get_sample();

	seq_printf(m, "raw=%u scale=%u switches=%lu thread=%s\n",
		   s.raw, s.scale, switches, task->comm);
	return 0;
}
DEFINE_SHOW_ATTRIBUTE(state);

static int __init lux_init(void)
{
	int ret = misc_register(&lux_misc);

	if (ret)
		return ret;
	task = kthread_run(range_thread, NULL, "lux-range");
	if (IS_ERR(task)) {
		misc_deregister(&lux_misc);
		return PTR_ERR(task);
	}
	dir = debugfs_create_dir("lux", NULL);		/* no error check: see text */
	debugfs_create_file("state", 0444, dir, NULL, &state_fops);
	return 0;
}

static void __exit lux_exit(void)
{
	debugfs_remove(dir);
	kthread_stop(task);
	misc_deregister(&lux_misc);
}

module_init(lux_init);
module_exit(lux_exit);
MODULE_DESCRIPTION("One light sensor behind sysfs, debugfs and ioctl");
MODULE_LICENSE("GPL");
```

</details>

<details>
<summary>readlux.c</summary>

```c title="readlux.c"
/* readlux.c - read the same sensor in three ways, 100000 times each */
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/ioctl.h>
#include <unistd.h>
#include "lux.h"

#define N 100000

static int open_or_die(const char *path)
{
	int fd = open(path, O_RDONLY);

	if (fd < 0) {
		perror(path);
		exit(1);
	}
	return fd;
}

static unsigned int number(int fd)
{
	char buf[32];
	ssize_t n = pread(fd, buf, sizeof(buf) - 1, 0);

	if (n <= 0) {
		perror("pread");
		exit(1);
	}
	buf[n] = 0;
	return strtoul(buf, NULL, 10);
}

static void report(const char *how, const unsigned int *lx)
{
	int wrong = 0;
	unsigned int min = ~0u, max = 0;

	for (int i = 0; i < N; i++) {
		wrong += lx[i] != 2000;
		min = lx[i] < min ? lx[i] : min;
		max = lx[i] > max ? lx[i] : max;
	}
	printf("%-22s %5d of %d wrong, from %u to %u lx\n", how, wrong, N, min, max);
}

int main(void)
{
	static unsigned int lx[N];
	int raw = open_or_die("/sys/class/misc/lux0/raw");
	int scale = open_or_die("/sys/class/misc/lux0/scale");
	int one = open_or_die("/sys/class/misc/lux0/illuminance");
	int dev = open_or_die("/dev/lux0");
	struct lux_sample s;

	for (int i = 0; i < N; i++) {
		unsigned int r = number(raw);

		lx[i] = r * number(scale);
	}
	report("sysfs raw, then scale", lx);

	for (int i = 0; i < N; i++)
		lx[i] = number(one);
	report("sysfs illuminance", lx);

	for (int i = 0; i < N; i++) {
		if (ioctl(dev, LUX_GET, &s)) {
			perror("LUX_GET");
			return 1;
		}
		lx[i] = s.raw * s.scale;
	}
	report("ioctl LUX_GET", lx);
	return 0;
}
```

</details>

## 정리

- 서로 맞아야 하는 두 값을 sysfs 파일 둘로 나누면 그 사이에 값이 바뀔 수 있습니다. 드라이버의 잠금으로는 막지 못합니다.
- 계산한 값 하나로 줄이는 것이 먼저이고, 안 되면 ioctl로 한 번에 넘깁니다.
- ioctl의 구조체는 바꾸지 않습니다. 새 번호를 만듭니다.
- debugfs는 개발자용입니다. 제품의 앱이 읽게 하지 않습니다.
- 알림은 듣는 프로그램이 몇인지, 놓쳐도 되는지로 고릅니다.

## 다음 편

다음은 7-26, 사용자 공간에서 5 ms마다 도는 제어 루프입니다.

## 관련 항목

- [7-07: 캐릭터 드라이버](/blog/embedded/modern-recipes/part7-07-char-driver) — `ioctl`, `read`, `poll`을 만드는 방법
- [7-12: sysfs·configfs 활용](/blog/embedded/modern-recipes/part7-12-sysfs) — 속성 파일과 `sysfs_notify()`
- [7-10: epoll](/blog/embedded/modern-recipes/part7-10-epoll) — 여러 곳의 사건을 한 자리에서 기다리기
