---
title: "5 ms 제어 루프가 밀리고 가끔 멈춥니다 — 절대 시각, SCHED_FIFO, mlockall"
slug: "embedded/modern-recipes/part7-26-control-loop"
date: 2026-12-31T17:20:00
description: "사용자 공간에서 5 ms마다 도는 루프를 usleep, clock_nanosleep, timerfd로 만들어 비교합니다. 주기가 밀리는 원인과 멈추는 원인을 나누고, 절대 시각과 SCHED_FIFO, mlockall로 고친 뒤 놓친 주기를 세는 방법과 폭주한 FIFO 스레드가 하는 일을 확인합니다."
series: "Modern Embedded Recipes"
seriesOrder: 175
tags: [recipes, linux, real-time, sched-fifo, timerfd]
topics: ["embedded"]
draft: true
---

## 한 줄 요약

> **밀리는 것과 멈추는 것은 다른 문제입니다.** 조금씩 밀리면 다음 시각을 절대 시각으로 정하고, 다른 프로그램이 바쁠 때 멈추면 `SCHED_FIFO`를 줍니다. `mlockall()`은 메모리 때문에 멈추는 일을 막습니다. 그리고 놓친 주기는 반드시 셉니다.

## 어떤 상황에서 쓰나

Linux 보드에서 모터를 제어합니다. 5 ms마다 센서를 읽고 계산해서 출력을 냅니다. 처음에는 이렇게 만들었습니다.

```c
while (1) {
	usleep(5000);
	job();
}
```

책상에서는 잘 돌았는데 두 가지가 이상합니다. 1분 동안 12,000번 돌아야 하는데 횟수가 모자랍니다. 그리고 로그를 압축하거나 화면을 그릴 때 모터가 툭 튑니다.

이 글은 앱 쪽에서 할 수 있는 일만 다룹니다. 커널이 스레드를 얼마나 늦게 깨우는지는 [PREEMPT_RT 글](/blog/embedded/rtos/practical-internals/part5-07-preempt-rt-linux)이, 그것을 재는 `cyclictest`는 [리눅스 실시간 산업 통신](/blog/embedded/protocols/industrial-ethernet/chapter11-linux-realtime)이 다룹니다.

### 실습 환경과 숫자의 한계

Debian 13, 커널 `6.12.123+deb13-arm64`(PREEMPT_RT 아님)를 QEMU 11.2.0에서 돌렸습니다. 처음에는 보통의 VM으로 쟀는데, 호스트가 바빠서 VM이 통째로 멈추는 시간이 결과를 덮었습니다. 아무 일도 없는 VM에서 가장 늦은 것이 26.9 ms였습니다. 이런 숫자로는 루프를 비교할 수 없습니다.

그래서 QEMU의 `-icount` 옵션을 썼습니다. 시계가 실제 시간이 아니라 **실행한 명령의 수**로 갑니다(명령 하나에 8 ns). 호스트가 바빠도 VM 안의 시간은 흔들리지 않습니다. 대신 캐시, 인터럽트 컨트롤러, 전원 관리의 지연은 없습니다. **아래 숫자는 스케줄러가 무엇을 하는지 보여 줄 뿐, 보드에서 얼마나 늦는지는 말해 주지 않습니다.** 보드의 값은 보드에서 잽니다.

## 같은 일을 세 가지로

[`loop5.c`](#전체-코드)는 5 ms마다 300 µs 동안 계산하고 로그 버퍼에 한 줄을 씁니다. 1000번이면 5,000 ms가 걸려야 합니다. CPU 한 개, 다른 일이 없을 때입니다.

```text
sleep   fifo=0  lock=0: 1000 runs took   5435 ms, worst  435.11 ms late, >1 ms late  997, missed 0, page faults 133
abs     fifo=0  lock=0: 1000 runs took   5000 ms, worst    0.13 ms late, >1 ms late    0, missed 0, page faults 132
timerfd fifo=0  lock=0: 1000 runs took   5000 ms, worst    0.10 ms late, >1 ms late    0, missed 0, page faults 133
```

`late`는 "시작부터 5 ms씩 세었을 때 이번 회가 시작할 시각"보다 얼마나 늦었는지입니다.

### 밀리는 이유

`usleep(5000)`은 **지금부터** 5 ms를 잡니다. 일을 한 300 µs와 깨어나는 데 걸린 시간이 매번 더해집니다. 1000번에 435 ms, 한 번에 0.435 ms입니다. 부하가 없어도 생기고, 우선순위를 높여도 없어지지 않습니다.

고치려면 다음 시각을 앞의 예정 시각에서 정합니다.

```c
due += PERIOD_NS;
t = to_ts(due);
while (clock_nanosleep(CLOCK_MONOTONIC, TIMER_ABSTIME, &t, NULL) == EINTR)
	;
```

`TIMER_ABSTIME`은 "이 시각까지 자라"는 뜻입니다. 이번에 늦었어도 다음 예정 시각은 그대로입니다. 시계는 `CLOCK_MONOTONIC`을 씁니다. `CLOCK_REALTIME`은 NTP나 사용자가 시각을 고치면 뛰기 때문입니다. 이 함수는 오류를 `errno`가 아니라 반환값으로 줍니다. 시그널로 깨면 `EINTR`이고, 절대 시각이므로 같은 값으로 다시 부르면 됩니다.

`timerfd`는 같은 일을 파일로 합니다. 한 번 설정하면 커널이 5 ms마다 센 횟수를 `read()`로 알려 줍니다. 소켓이나 GPIO 이벤트를 [epoll](/blog/embedded/modern-recipes/part7-10-epoll)로 함께 기다리는 프로그램이면 이쪽이 맞습니다. 루프만 도는 스레드라면 `clock_nanosleep()`이 단순합니다.

### 멈추는 이유

쉬지 않고 CPU를 쓰는 프로세스 여섯 개를 같이 돌렸습니다.

```text
sleep   fifo=0  lock=0: 1000 runs took   7591 ms, worst 2590.93 ms late, >1 ms late 1000, missed 0, page faults 133
abs     fifo=0  lock=0: 1000 runs took   5375 ms, worst   24.62 ms late, >1 ms late  491, missed 74, page faults 133
timerfd fifo=0  lock=0: 1000 runs took   6170 ms, worst    4.48 ms late, >1 ms late  402, missed 234, page faults 132
abs     fifo=80 lock=0: 1000 runs took   5000 ms, worst    0.07 ms late, >1 ms late    0, missed 0, page faults 133
timerfd fifo=80 lock=0: 1000 runs took   5000 ms, worst    0.08 ms late, >1 ms late    0, missed 0, page faults 133
```

절대 시각만으로는 모자랍니다. 두 번째 줄은 절반이 1 ms 넘게 늦었고 74번은 아예 건너뛰었습니다. 보통 스레드는 다른 프로세스와 CPU를 나눠 갖기 때문에, 시각이 되어 깨어나도 차례를 기다립니다.

`SCHED_FIFO` 스레드는 보통 스레드보다 언제나 먼저 돕니다.

```c
struct sched_param p = { .sched_priority = 80 };
int err = pthread_setschedparam(pthread_self(), SCHED_FIFO, &p);
if (err)
	die("SCHED_FIFO", err);
```

여섯 프로세스가 그대로 도는데 가장 늦은 것이 0.07 ms가 됐습니다. 부하가 없을 때와 비슷합니다. 반대로 `usleep()`에 FIFO만 주면 멈추지는 않아도 계속 밀립니다. 둘 다 필요합니다. 이 조합은 따로 돌리지 않았지만, 밀림은 부하가 없을 때 이미 나타났습니다.

> **반환값을 꼭 봅니다.** root가 아닌 사용자로 돌리니 `SCHED_FIFO: Operation not permitted`였습니다. 확인하지 않으면 보통 스레드로 조용히 돕니다. systemd 서비스라면 `LimitRTPRIO=80`과 `LimitMEMLOCK=infinity`로 권한을 줍니다.

80이라는 숫자에 특별한 뜻은 없습니다. 이 루프가 기다리는 인터럽트의 스레드가 있다면(커널이 만드는 threaded IRQ의 기본 우선순위는 50) 어느 쪽이 먼저여야 하는지를 정합니다. 99는 커널이 CPU마다 두는 [가장 급한 스레드](https://github.com/torvalds/linux/blob/v6.12/kernel/sched/core.c#L3553-L3556)(`migration/N`)에 붙는 값이므로 피합니다.

## 메모리 때문에 멈추지 않게

`malloc()`은 주소만 줍니다. 진짜 메모리는 처음 건드릴 때 커널이 붙입니다. 이것이 page fault입니다. 위 결과에서 `page faults 133`이 그 횟수이고, 모두 제어 루프가 도는 동안 일어났습니다. 시작하기 전에 잠그고 미리 건드리면 0이 됩니다.

```c
mlockall(MCL_CURRENT | MCL_FUTURE);	/* before malloc: also covers later memory */
char *log = malloc(LOG_SIZE);
memset(log, 0, LOG_SIZE);		/* touch every page now */
```

```text
abs     fifo=80 lock=1: 1000 runs took   5000 ms, worst    0.07 ms late, >1 ms late    0, missed 0, page faults 0
```

이 실험에서 늦은 정도는 달라지지 않았습니다. 새 페이지를 0으로 채우는 짧은 일뿐이었고, `late`는 일을 시작하기 전에 재므로 그 회의 일이 길어진 것은 보이지도 않습니다. `mlockall()`이 막는 진짜 문제는 **프로그램 코드가 메모리에서 밀려났다가 eMMC에서 다시 읽히는 경우**입니다. 파일에서 읽어야 하는 page fault는 저장장치만큼 기다립니다. 이 상황은 만들어 보지 않았습니다.

세 가지를 더 챙깁니다.

- **스택.** 깊은 호출에서 처음 쓰는 스택도 page fault를 냅니다. 루프 전에 큰 지역 배열을 써서 건드려 둡니다. 스레드를 만들 때는 스택 크기도 정합니다. `MCL_FUTURE` 아래에서는 스레드 스택도 통째로 잠기므로 기본 8 MB가 그대로 메모리에서 빠집니다.
- **한도.** 일반 사용자의 기본 한도는 이 VM에서 8 MB였고, 16 MB를 잡으려 하자 `malloc: Cannot allocate memory`로 끝났습니다. 역시 반환값을 봐야 압니다.
- **루프 안에서 하지 않을 일.** `malloc()`, 파일 쓰기, `printf()`는 커널이나 다른 스레드를 기다리게 할 수 있습니다. 로그는 미리 잡은 버퍼에 쓰고, 보통 우선순위의 스레드가 파일로 옮깁니다. 그 스레드와 mutex를 나눠 쓴다면 [우선순위 상속](/blog/embedded/rtos/practical-internals/part5-07-preempt-rt-linux)을 켭니다.

## 놓친 주기를 셉니다

늦는 일은 결국 생깁니다. 그때 무엇을 할지 정해 두지 않으면 코드가 마음대로 정합니다. 절대 시각으로 자는 루프가 23 ms 멈추면, 지난 시각까지 자라는 요청은 바로 돌아오므로 밀린 네 번을 연달아 실행합니다. 모터에는 옛 센서 값으로 만든 출력이 몰려 나갑니다. 그래서 `loop5.c`는 이미 지나간 주기를 버리고 셉니다.

```c
due += PERIOD_NS;
int64_t behind = (now_ns() - due) / PERIOD_NS;
if (behind > 0) {
	missed += behind;
	due += behind * PERIOD_NS;
}
```

`timerfd`는 이 일을 대신 해 줍니다. `read()`가 준 값이 1이면 정상, 3이면 두 번을 놓친 것입니다. 앞의 결과에서 `missed`가 74와 234로 다른 것은 세는 방법이 다르기 때문입니다. `clock_nanosleep()` 쪽 코드는 한 주기까지의 지각은 놓친 것으로 치지 않고 따라잡습니다. 두 줄을 놓고 어느 함수가 낫다고 말할 수는 없습니다.

세기만 하고 끝내지 않습니다. 가끔 한 번이면 기록하고, 연달아 놓치면 출력을 안전한 값으로 내립니다. 몇 번부터 위험한지는 제어 대상이 정합니다. 이 루프 자체가 멈추면 누가 알아채는지도 정해 둡니다. 보통은 하드웨어 워치독입니다.

## 폭주하면 어떻게 되나

`SCHED_FIFO` 스레드는 스스로 잠들지 않으면 자리를 내주지 않습니다. `while` 조건을 잘못 써서 자지 않는 루프가 되면 어떻게 될까요? VM의 CPU를 두 개로 늘리고, CPU 1에서 우선순위 50으로 무한 루프를 돌리고, 같은 CPU의 보통 프로세스가 4초 동안 CPU를 얼마나 받는지 쟀습니다.

| 상태 | 보통 프로세스가 받은 시간 |
|---|---|
| 폭주 없음 | 거의 전부 |
| FIFO 폭주 | 4초에 약 260 ms |
| `sched_rt_runtime_us`를 -1로 두고 폭주 | 4초에 약 270 ms |
| fair server를 끄고 폭주 | 0 ms |

보통 프로세스가 6~7%를 받습니다. 셸이 느리게나마 반응하므로 폭주한 프로세스를 찾아 죽일 수 있습니다. 오래된 글은 이것을 RT throttling이라 부르고 `sched_rt_runtime_us=950000`이 한다고 설명합니다. v6.12에서는 다릅니다. 이 VM의 커널처럼 `CONFIG_RT_GROUP_SCHED`가 꺼져 있으면 [RT 스레드를 막는 코드가 비어 있고](https://github.com/torvalds/linux/blob/v6.12/kernel/sched/rt.c#L950-L953), 굶는 보통 스레드에게 [1초에 50 ms를 주는 fair server](https://github.com/torvalds/linux/blob/v6.12/kernel/sched/deadline.c#L1636-L1645)가 그 일을 합니다. 그래서 -1을 써도 달라지지 않았습니다. 자세한 것은 [PREEMPT_RT 글](/blog/embedded/rtos/practical-internals/part5-07-preempt-rt-linux)에 있습니다. 더 오래된 커널을 쓰는 보드라면 옛 설명이 맞으므로 커널 버전을 먼저 봅니다.

이 장치는 사람이 고칠 틈을 줄 뿐입니다. 제어 루프도 1초에 50 ms까지 빼앗길 수 있으니, 매번 자는 구조를 지킵니다. 개발할 때는 `ssh`가 도는 CPU와 제어 루프의 CPU를 `taskset`으로 나눠 두면 폭주해도 들어갈 수 있습니다.

## 증상에서 원인으로

| 증상 | 먼저 볼 것 | 고칠 곳 |
|---|---|---|
| 부하가 없어도 횟수가 일정하게 모자람 | 상대 시각으로 자는가 | `TIMER_ABSTIME` 또는 `timerfd` |
| 다른 프로그램이 바쁠 때 늦음 | `chrt -p <tid>`가 `SCHED_FIFO`인가 | 우선순위와 권한 |
| FIFO인데 가끔 크게 늦음 | 루프 안의 파일 쓰기, `malloc`, mutex. page fault 횟수 | 루프 밖으로 빼기, `mlockall()` |
| 앱을 다 고쳐도 늦음 | `cyclictest`로 커널의 몫 | PREEMPT_RT, [IRQ affinity](/blog/embedded/modern-recipes/part7-13-irq-affinity) |
| 늦은 뒤에 여러 번 연달아 실행 | 지난 주기를 버리는 코드가 있는가 | `behind` 계산 |

고친 뒤에도 필요한 시간을 못 맞춘다면 루프를 MCU로 옮기는 것이 맞는 답일 수 있습니다. 놓치면 부서지는 제어는 Linux 앱에 혼자 맡기지 않습니다.

## 전체 코드

```bash
gcc -O2 -Wall -Wextra -o loop5 loop5.c
for i in 1 2 3 4 5 6; do (while :; do :; done) & done     # load; end it with: kill $(jobs -p)
sudo ./loop5 sleep; sudo ./loop5 abs; sudo ./loop5 abs -f 80 -m
```

폭주 실험은 버려도 되는 VM에서만 합니다. `timeout`이 다른 CPU에서 돌아야 6초 뒤에 끝낼 수 있습니다. FIFO 스레드 안쪽에 넣으면 `timeout`도 차례를 얻지 못합니다.

```bash
timeout 6 taskset -c 1 chrt -f 50 sh -c 'while :; do :; done'
```

<details>
<summary>loop5.c</summary>

```c title="loop5.c"
/* loop5.c - run a job every 5 ms, in three ways, and count what was missed
 * usage: loop5 sleep|abs|timerfd [-f prio] [-m]
 *   -f  run as SCHED_FIFO with this priority     -m  lock and prefault memory
 */
#define _GNU_SOURCE
#include <errno.h>
#include <pthread.h>
#include <sched.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/resource.h>
#include <sys/timerfd.h>
#include <time.h>
#include <unistd.h>

#define PERIOD_NS 5000000LL
#define RUNS      1000
#define LOG_SIZE  (16 << 20)

static int64_t now_ns(void)
{
	struct timespec t;

	clock_gettime(CLOCK_MONOTONIC, &t);
	return t.tv_sec * 1000000000LL + t.tv_nsec;
}

static struct timespec to_ts(int64_t ns)
{
	return (struct timespec){ ns / 1000000000LL, ns % 1000000000LL };
}

static void die(const char *what, int err)
{
	fprintf(stderr, "%s: %s\n", what, strerror(err));
	exit(1);
}

/* The job: 300 us of calculation, then one record into a large log buffer. */
static void job(char *log, int i)
{
	int64_t end = now_ns() + 300000;

	while (now_ns() < end)
		;
	memset(log + (size_t)i * (LOG_SIZE / RUNS), i, 64);
}

int main(int argc, char **argv)
{
	int prio = 0, lock = 0, opt, tfd = -1;

	if (argc < 2)
		return 2;
	const char *mode = argv[1];
	optind = 2;
	while ((opt = getopt(argc, argv, "f:m")) != -1) {
		if (opt == 'f')
			prio = atoi(optarg);
		else if (opt == 'm')
			lock = 1;
		else
			return 2;
	}

	if (lock && mlockall(MCL_CURRENT | MCL_FUTURE))
		die("mlockall", errno);
	char *log = malloc(LOG_SIZE);
	if (!log)
		die("malloc", ENOMEM);
	if (lock)
		memset(log, 0, LOG_SIZE);		/* touch every page now */
	if (prio) {
		struct sched_param p = { .sched_priority = prio };
		int err = pthread_setschedparam(pthread_self(), SCHED_FIFO, &p);

		if (err)
			die("SCHED_FIFO", err);
	}

	struct rusage r0, r1;
	int64_t start = now_ns(), due = start, worst = 0, late1ms = 0, missed = 0;

	if (!strcmp(mode, "timerfd")) {
		struct itimerspec it = { to_ts(PERIOD_NS), to_ts(start + PERIOD_NS) };

		tfd = timerfd_create(CLOCK_MONOTONIC, TFD_CLOEXEC);
		if (tfd < 0 || timerfd_settime(tfd, TFD_TIMER_ABSTIME, &it, NULL))
			die("timerfd", errno);
	}
	getrusage(RUSAGE_SELF, &r0);
	for (int i = 0; i < RUNS; i++) {
		if (!strcmp(mode, "sleep")) {
			usleep(PERIOD_NS / 1000);		/* wrong: from now */
			due += PERIOD_NS;
		} else if (!strcmp(mode, "abs")) {
			struct timespec t;

			due += PERIOD_NS;
			/* Already past the period after this one? Drop, do not burst. */
			int64_t behind = (now_ns() - due) / PERIOD_NS;
			if (behind > 0) {
				missed += behind;
				due += behind * PERIOD_NS;
			}
			t = to_ts(due);
			while (clock_nanosleep(CLOCK_MONOTONIC, TIMER_ABSTIME, &t, NULL) == EINTR)
				;
		} else {
			uint64_t n;

			if (read(tfd, &n, sizeof(n)) != sizeof(n))
				die("read", errno);
			missed += n - 1;
			due += n * PERIOD_NS;
		}
		int64_t late = now_ns() - due;

		if (late > worst)
			worst = late;
		late1ms += late > 1000000;
		job(log, i);
	}
	getrusage(RUSAGE_SELF, &r1);
	printf("%-7s fifo=%-2d lock=%d: %d runs took %6.0f ms, worst %7.2f ms late, >1 ms late %4lld, missed %lld, page faults %ld\n",
	       mode, prio, lock, RUNS, (now_ns() - start) / 1e6, worst / 1e6,
	       (long long)late1ms, (long long)missed, r1.ru_minflt - r0.ru_minflt);
	return 0;
}
```

</details>

## 정리

- 밀림은 상대 시각 때문입니다. 예정 시각에 주기를 더해 절대 시각으로 잡니다.
- 멈춤은 CPU 차례 때문입니다. `SCHED_FIFO`를 주고 반환값을 확인합니다.
- `mlockall()`과 미리 건드리기로 루프 안의 page fault를 0으로 만듭니다.
- 놓친 주기는 버리고 세고, 연달아 놓쳤을 때 할 일을 정합니다.
- 폭주한 FIFO 스레드를 v6.12에서 막아 주는 것은 fair server입니다.

## 다음 편

8부의 [8-01: 임베디드 동적 메모리](/blog/embedded/modern-recipes/part8-01-dynamic-memory)로 넘어갑니다.

## 관련 항목

- [7-10: epoll](/blog/embedded/modern-recipes/part7-10-epoll) — `timerfd`를 다른 이벤트와 함께 기다리기
- [PREEMPT_RT Linux](/blog/embedded/rtos/practical-internals/part5-07-preempt-rt-linux) — 커널이 스레드를 늦게 깨우는 구간
- [스케줄러 지연 측정](/blog/embedded/rtos/practical-internals/part2-10-scheduler-latency) — 신호부터 태스크까지 어디서 늦는지 나누어 재기
