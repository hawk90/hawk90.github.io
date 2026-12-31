---
title: "드라이버가 10 ms마다 일해야 한다 — timer_list, hrtimer, delayed_work 고르기"
slug: "embedded/modern-recipes/part7-22-kernel-timers"
date: 2026-12-31T14:30:00
description: "커널에서 10 ms마다, 또는 200 ms 뒤에 일을 시키는 네 가지 도구를 비교합니다. 같은 일을 다섯 가지로 500번 돌려 주기가 어떻게 밀리는지 보고, 어디에서 잠들 수 있는지와 모듈을 내릴 때 타이머를 멈추는 순서를 정리합니다."
series: "Modern Embedded Recipes"
seriesOrder: 165
tags: [recipes, linux, timer, hrtimer, workqueue]
topics: ["embedded"]
draft: true
---

## 한 줄 요약

> **잠들어야 하면 `delayed_work`나 스레드, 주기가 정확해야 하면 `hrtimer`, "이때까지 안 오면 포기"에는 `timer_list`입니다.** 주기는 지금이 아니라 **지난 만료 시각**에 10 ms를 더해 정하고, 모듈을 내리기 전에 반드시 멈춥니다.

## 어떤 상황에서 쓰나

센서 드라이버가 10 ms마다 레지스터를 읽어야 합니다. 다른 드라이버는 명령을 보내고 200 ms 안에 답이 없으면 다시 보내야 합니다. 커널에는 시간을 재는 도구가 여럿이고, 이름만 봐서는 차이를 알기 어렵습니다.

물어볼 것은 두 가지입니다. **그 함수 안에서 잠들어야 하나?** I2C 전송과 mutex는 잠듭니다. **얼마나 늦어도 되나?** 몇 ms가 괜찮은 일과 그렇지 않은 일은 도구가 다릅니다.

### 실습 환경

QEMU 11.2.0의 arm64 VM(CPU 2개)에서 Debian 13, 커널 `6.12.123+deb13-arm64`로 돌렸습니다. 이 커널의 `CONFIG_HZ`는 250입니다. 소스 링크는 v6.12입니다.

VM은 호스트가 바쁘면 통째로 멈춥니다. 실험할 때 호스트에는 다른 일이 많았고, 세 번 돌린 값이 실행마다 달랐습니다. 여기 실은 것은 두 번째 실행이고, 더 바빴던 세 번째에서는 hrtimer도 주기를 15번 건너뛰었습니다. **이 글의 숫자는 도구 사이의 차이를 보여 줄 뿐, 보드에서 얼마나 늦는지는 말해 주지 않습니다.** 특히 "가장 긴 간격"은 보드에서 직접 재야 합니다.

## 같은 일을 다섯 가지로

일은 시각을 적고 200 µs 동안 장치를 만지는 흉내를 내는 것입니다. 전체 코드는 [글 끝](#전체-모듈)에 있습니다. 500번 돌린 결과입니다.

```text
every10: timer       in softirq: mean 16587 us, longest gap 26778 us, 500 runs took 8293 ms, skipped 0
every10: dwork       in thread: mean 16156 us, longest gap 60028 us, 500 runs took 8078 ms, skipped 0
every10: sleep       in thread: mean 11694 us, longest gap 12888 us, 500 runs took 5847 ms, skipped 0
every10: hrtimer_now in hardirq: mean 12448 us, longest gap 17832 us, 500 runs took 6224 ms, skipped 0
every10: hrtimer     in hardirq: mean 10028 us, longest gap 18089 us, 500 runs took 5014 ms, skipped 1
```

모두 10 ms를 요청했습니다. 5초에 끝나야 할 일이 `timer_list`에서는 8.3초 걸렸습니다.

### `timer_list`가 16 ms인 이유

```c
static void timer_fn(struct timer_list *t)
{
	job();
	mod_timer(t, jiffies + msecs_to_jiffies(PERIOD_MS));
}
```

`timer_list`는 jiffy 단위로만 셉니다. `HZ=250`이면 1 jiffy가 4 ms이고, 10 ms는 올림해서 3 jiffy입니다. 거기에 커널이 하나를 더합니다. 타이머가 **일찍** 울리는 일이 없게 하려는 것입니다([`calc_index()`](https://github.com/torvalds/linux/blob/v6.12/kernel/time/timer.c#L567-L583)). 그래서 4 jiffy, 16 ms가 됩니다. `delayed_work`도 안에서 `timer_list`를 쓰므로 같습니다.

같은 코드가 `HZ=1000`인 커널에서는 계산으로 11 ms입니다. 개발 PC에서는 그럴듯하다가 보드에서 느려지는 이유입니다. `grep CONFIG_HZ= /boot/config-$(uname -r)`로 확인합니다.

타임아웃에는 이 오차가 문제가 되지 않습니다. 200 ms가 204 ms가 되어도 답이 없는 것은 마찬가지입니다. 커널은 타이머를 싸게 걸고 지우는 쪽을 골랐습니다. 자료구조는 [6-11](/blog/embedded/modern-recipes/part6-11-timer-services)에 있습니다.

### 매번 조금씩 밀리는 이유

`hrtimer`는 ns 단위로 세고 jiffy에 묶이지 않습니다. 그런데 `hrtimer_now`는 12.4 ms였습니다. 다음 시각을 이렇게 정했기 때문입니다.

```c
	job();
	hrtimer_set_expires(t, ktime_add_ms(ktime_get(), PERIOD_MS));	/* wrong */
```

"지금부터 10 ms 뒤"의 지금은 이미 늦은 시각입니다. 일을 한 200 µs와 늦게 불린 만큼이 매번 더해지고, 다시 줄어들지 않습니다. `usleep_range()`로 자는 스레드도 같은 이유로 11.7 ms였습니다.

고친 것은 한 줄입니다.

```c
	job();
	hrtimer_forward_now(t, ms_to_ktime(PERIOD_MS));			/* right */
```

`hrtimer_forward_now()`는 **지난 만료 시각**에 10 ms를 더합니다. 한 번 늦게 불려도 다음 것은 원래 자리로 돌아옵니다. 500번에 5,014 ms였습니다. 5,000 ms에서 넘친 14 ms 가운데 10 ms는 `skipped 1`입니다. 한 번은 너무 늦어서 다음 시각까지 지나 버렸고, 이 함수가 그 한 번을 건너뛴 것입니다. 반환값이 1보다 크면 건너뛴 것이 있다는 뜻이므로, 세어 두면 주기를 놓쳤는지 알 수 있습니다.

## 어디에서 불리는가

결과의 `in ...`이 두 번째 질문의 답입니다.

| 도구 | 불리는 곳 | 잠들 수 있나 |
|---|---|---|
| `timer_list` | softirq | 아니요 |
| `hrtimer` | 하드 IRQ. PREEMPT_RT 커널에서는 [softirq](https://github.com/torvalds/linux/blob/v6.12/kernel/time/hrtimer.c#L1554-L1561)가 기본 | 아니요 |
| `delayed_work` | 커널 스레드 | 예 |
| 스레드와 `usleep_range()` | 그 스레드 | 예 |

"정확한 10 ms마다 I2C를 읽는다"처럼 둘 다 필요하면 나눕니다. `hrtimer`에서 시각을 정하고 스레드를 깨운 뒤, 읽기는 스레드가 합니다. 깨어난 스레드가 CPU를 받기까지의 시간은 또 다른 문제입니다. [PREEMPT_RT 글](/blog/embedded/rtos/practical-internals/part5-07-preempt-rt-linux)이 이 부분을 다룹니다. 커널 스레드 안에서 주기를 맞추고 싶을 때는 `usleep_range()` 대신 만료 시각을 기억해 `schedule_hrtimeout()`에 절대 시각으로 넘깁니다. 이 두 방법은 여기서 돌려 보지 않았습니다.

센서가 "값이 준비됐다"는 인터럽트를 낼 수 있다면 타이머보다 그쪽이 낫습니다. 센서와 드라이버의 시계가 서로 밀리는 문제가 없어집니다.

## 모듈을 내렸는데 커널이 죽습니다

`forget_stop=1`은 `exit`에서 타이머를 멈추지 않는 잘못된 순서입니다.

> ⚠️ 아래 두 줄은 커널을 죽입니다. 버려도 되는 VM에서만 돌립니다.

```bash
sudo insmod every10.ko kind=timer forget_stop=1
sudo rmmod every10
```

```text
Unable to handle kernel paging request at virtual address ffff80007a8fb5b8
Internal error: Oops: 0000000096000047 [#1] SMP
CPU: 0 UID: 0 PID: 0 Comm: swapper/0 Tainted: G           OE      6.12.123+deb13-arm64 #1  Debian 6.12.123-1
pc : __run_timer_base.part.0+0x1a8/0x390
Call trace:
 __run_timer_base.part.0+0x1a8/0x390
 run_timer_softirq+0x74/0xc8
...
Kernel panic - not syncing: Oops: Fatal exception in interrupt
```

내 모듈의 이름이 어디에도 없습니다. 타이머 구조체가 모듈과 함께 사라졌고, 커널은 목록을 따라가다 죽었습니다. **`__run_timer_base`에서 죽었다면 멈추지 않은 타이머나 해제된 구조체 안의 타이머를 의심합니다.**

멈추는 함수는 모두 "취소하고, 지금 도는 중이면 끝날 때까지 기다린다"는 뜻입니다.

| 도구 | 멈추기 |
|---|---|
| `timer_list` | `timer_shutdown_sync()` |
| `hrtimer` | `hrtimer_cancel()` |
| `delayed_work` | `cancel_delayed_work_sync()` |
| 스레드 | `kthread_stop()` |

기다리는 함수이므로 콜백 자신 안에서 부르거나, 콜백이 잡으려는 잠금을 쥔 채 부르면 끝나지 않습니다.

`timer_shutdown_sync()`는 옛 `del_timer_sync()`보다 한 가지를 더 합니다. 그 뒤에 누가 타이머를 다시 걸어도 [조용히 무시합니다](https://github.com/torvalds/linux/blob/v6.12/kernel/time/timer.c#L1726-L1766). 타이머가 work를 부르고 work가 다시 타이머를 거는 드라이버에서는 이것이 꼭 필요합니다. 지우기만 하면 돌고 있던 work가 다시 걸어 버립니다. 순서는 `timer_shutdown_sync()`, 그다음 `cancel_work_sync()`입니다.

인터럽트 처리기가 타이머를 거는 드라이버라면 장치의 인터럽트를 먼저 끕니다.

### 커널 버전마다 이름이 다릅니다

헤더를 버전별로 비교한 것입니다. 옛 예제가 컴파일되지 않을 때 봅니다.

| 이름 | 바뀐 버전 |
|---|---|
| `timer_shutdown_sync()`, `timer_delete_sync()` | v6.2부터 |
| `del_timer_sync()` | v6.15에서 없어짐. `timer_delete_sync()`로 |
| `hrtimer_init()` | v6.15에서 없어짐. v6.13부터 있는 `hrtimer_setup()`으로 |
| `from_timer()` | v6.16에서 `timer_container_of()`로 |

이 글의 모듈은 `hrtimer_init()`을 쓰므로 v6.2부터 v6.14까지의 커널을 대상으로 합니다. 빌드해 본 것은 6.12뿐입니다.

## 무엇을 고를까

| 하려는 일 | 선택 |
|---|---|
| 200 ms 안에 답이 없으면 포기 | `timer_list`. 뒤처리가 잠들어야 하면 `delayed_work` |
| 1초마다 상태를 I2C로 확인 | `delayed_work` |
| 10 ms마다 레지스터 한두 개, 주기가 중요 | `hrtimer`와 `hrtimer_forward_now()` |
| 주기도 중요하고 잠들기도 해야 함 | `hrtimer`가 스레드를 깨움 |
| 레지스터를 쓰고 50 µs 기다림 | 잠들 수 있으면 `usleep_range(50, 100)`, 없으면 `udelay(50)` |

마지막 줄의 기준은 [커널 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/timers/timers-howto.rst)를 따랐습니다. `msleep(10)`은 `timer_list`를 쓰므로 앞에서 본 것처럼 길어집니다.

## 전체 모듈

```bash
echo "obj-m += every10.o" > Makefile
make -C /lib/modules/$(uname -r)/build M=$PWD modules
for k in timer dwork sleep hrtimer_now hrtimer; do
    sudo insmod every10.ko kind=$k; sleep 9; sudo dmesg | tail -1; sudo rmmod every10
done
```

<details>
<summary>every10.c 전체</summary>

```c title="every10.c"
// SPDX-License-Identifier: GPL-2.0
/* every10.c - do something every 10 ms, in five ways, and measure when it ran */
#include <linux/delay.h>
#include <linux/hrtimer.h>
#include <linux/kthread.h>
#include <linux/module.h>
#include <linux/timer.h>
#include <linux/workqueue.h>

#define PERIOD_MS 10
#define SAMPLES   500

static char *kind = "hrtimer";	/* timer, dwork, sleep, hrtimer_now, hrtimer */
module_param(kind, charp, 0444);
static bool forget_stop;	/* wrong: leave the timer armed in exit */
module_param(forget_stop, bool, 0444);

static struct timer_list tl;
static struct hrtimer hrt;
static struct delayed_work dw;
static struct task_struct *task;

static ktime_t first, last;
static s64 max_gap;
static int runs;
static u64 skipped;

/* The job itself: note the time, then 200 us of pretended device access. */
static void job(void)
{
	ktime_t now = ktime_get();

	if (runs == 0)
		first = now;
	else if (runs <= SAMPLES)
		max_gap = max(max_gap, ktime_us_delta(now, last));
	last = now;
	if (runs == SAMPLES)
		pr_info("every10: %-11s in %s: mean %lld us, longest gap %lld us, %d runs took %lld ms, skipped %llu\n",
			kind, in_hardirq() ? "hardirq" : in_serving_softirq() ? "softirq" : "thread",
			div_s64(ktime_us_delta(now, first), SAMPLES), max_gap,
			SAMPLES, ktime_ms_delta(now, first), skipped);
	runs++;
	udelay(200);
}

static void timer_fn(struct timer_list *t)
{
	job();
	mod_timer(t, jiffies + msecs_to_jiffies(PERIOD_MS));
}

static void work_fn(struct work_struct *work)
{
	job();
	schedule_delayed_work(&dw, msecs_to_jiffies(PERIOD_MS));
}

static int thread_fn(void *unused)
{
	while (!kthread_should_stop()) {
		job();
		usleep_range(PERIOD_MS * 1000, PERIOD_MS * 1000 + 100);
	}
	return 0;
}

/* Wrong for a fixed rate: the next 10 ms start when this run is over. */
static enum hrtimer_restart hrt_now_fn(struct hrtimer *t)
{
	job();
	hrtimer_set_expires(t, ktime_add_ms(ktime_get(), PERIOD_MS));
	return HRTIMER_RESTART;
}

/* Right: the next expiry is the previous expiry plus 10 ms. */
static enum hrtimer_restart hrt_fn(struct hrtimer *t)
{
	job();
	skipped += hrtimer_forward_now(t, ms_to_ktime(PERIOD_MS)) - 1;
	return HRTIMER_RESTART;
}

static int __init every10_init(void)
{
	timer_setup(&tl, timer_fn, 0);
	INIT_DELAYED_WORK(&dw, work_fn);
	hrtimer_init(&hrt, CLOCK_MONOTONIC, HRTIMER_MODE_REL);
	hrt.function = strcmp(kind, "hrtimer") ? hrt_now_fn : hrt_fn;

	if (!strcmp(kind, "timer"))
		mod_timer(&tl, jiffies + msecs_to_jiffies(PERIOD_MS));
	else if (!strcmp(kind, "dwork"))
		schedule_delayed_work(&dw, msecs_to_jiffies(PERIOD_MS));
	else if (!strcmp(kind, "sleep"))
		task = kthread_run(thread_fn, NULL, "every10");
	else if (!strncmp(kind, "hrtimer", 7))
		hrtimer_start(&hrt, ms_to_ktime(PERIOD_MS), HRTIMER_MODE_REL);
	else
		return -EINVAL;
	return PTR_ERR_OR_ZERO(task);
}

static void __exit every10_exit(void)
{
	if (forget_stop)
		return;
	timer_shutdown_sync(&tl);		/* v6.2+, cannot be armed again */
	hrtimer_cancel(&hrt);
	cancel_delayed_work_sync(&dw);
	if (task)
		kthread_stop(task);
}

module_init(every10_init);
module_exit(every10_exit);
MODULE_DESCRIPTION("Five ways to run a job every 10 ms");
MODULE_LICENSE("GPL");
```

</details>

## 정리

- `timer_list`와 `delayed_work`는 jiffy 단위로 올림하고 하나를 더합니다. `HZ=250`에서 10 ms는 16 ms가 됩니다.
- 주기는 지난 만료 시각에 더해 정합니다. "지금부터 10 ms"는 매번 밀립니다.
- 타이머 콜백에서는 잠들 수 없습니다. 잠들어야 할 일은 work나 스레드로 넘깁니다.
- 내리기 전에 `_sync`가 붙은 함수로 멈춥니다. 서로를 다시 거는 구조라면 `timer_shutdown_sync()`를 먼저 부릅니다.

## 다음 편

다음은 7-23, RAM에 저장하는 블록 장치 드라이버입니다.

## 관련 항목

- [6-11: Timer Wheel 분석](/blog/embedded/modern-recipes/part6-11-timer-services) — `timer_list`의 자료구조
- [6-08: 소프트웨어 타이머](/blog/embedded/modern-recipes/part6-08-software-timer) — RTOS에서 같은 일을 할 때
- [PREEMPT_RT Linux](/blog/embedded/rtos/practical-internals/part5-07-preempt-rt-linux) — 깨운 스레드가 제때 CPU를 받게 하기
