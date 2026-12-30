---
title: "Lock Contention 분석 — Wait·Hold·Convoy·측정 기법"
slug: "embedded/performance-engineering/part4-03-lock-contention"
date: 2026-04-26T09:02:00
description: "스레드를 8개로 늘렸는데 1개일 때보다 느려졌습니다. lock마다 쥔 비율과 기다린 비율을 재서 오래 쥐는지, 넘기느라 비는지(convoy), 쥔 채 멈추는지를 가려내고 그에 맞게 고칩니다."
series: "Embedded Performance Engineering"
seriesOrder: 32
tags: [lock, contention, wait-time, hold-time, convoy]
topics: ["embedded"]
---

## 한 줄 요약

> **기다린 시간만 보면 고칠 곳을 모릅니다. lock이 쥐어져 있던 시간의 비율을 함께 봅니다.** 그 비율이 높으면 lock 안의 일이 문제이고, 낮은데도 모두 기다리면 lock을 넘기는 일이 문제입니다.

## 스레드를 늘렸더니 더 느려졌다

일 하나에 약 21 µs가 걸리는 프로그램이 있습니다. 스레드를 8개로 늘렸는데 일을 lock 안에 얼마나 넣느냐에 따라 결과가 이렇게 달랐습니다.

| 스레드 | 일의 위치 | 초당 횟수 | 1개일 때 대비 | 평균 대기 | p99 대기 |
|---:|---|---:|---:|---:|---:|
| 1 | 어느 쪽이든 | 48,000 | 1.00배 | 약 20 ns | 42 ns |
| 8 | 모두 lock 안 | 36,000 | 0.75배 | 175 µs | 250 ns |
| 8 | 10%만 lock 안 | 117,000 | 2.44배 | 31.8 µs | 410 µs |

Apple M2 Pro에서 QEMU(HVF)로 돌린 Debian 13 arm64 가상 머신의 값이고, 5회 가운데 중앙값입니다. vCPU는 8개, 커널은 6.12.116, glibc는 2.41이며 lock은 기본 `pthread_mutex_t`입니다. 같은 Mac에서 다른 작업도 돌고 있었습니다. 이 글에서 이 가상 머신으로 잰 값은 모두 `lockbench`라는 프로그램으로 얻었는데, 그 소스가 남아 있지 않아 다시 잴 수 없습니다. 그래서 다른 보드에 옮겨 쓸 값이 아니라 읽는 법을 보이는 예로 씁니다.

10%만 lock 안에 두면 [Amdahl의 법칙](/blog/embedded/performance-engineering/part1-07-modeling#먼저-전체에서-차지하는-비율을-봅니다-amdahl의-법칙)으로는 4.7배까지 빨라져야 합니다. 절반밖에 못 갔습니다. 이 글은 두 가지를 다룹니다.

- 프로그램에 lock이 여럿일 때 어느 것이 문제인가
- 그 lock이 왜 막히고, 무엇을 고쳐야 하는가

lock의 종류를 고르는 것은 [4-04](/blog/embedded/performance-engineering/part4-04-spinlock)와 [4-05](/blog/embedded/performance-engineering/part4-05-mutex), lock을 없애도 같은 변수를 고치느라 느린 경우는 [6-03](/blog/embedded/performance-engineering/part6-03-case-lock-contention)에 있습니다.

## 네 숫자를 함께 봅니다

| 숫자 | 뜻 | 알려 주는 것 |
|---|---|---|
| 쥔 비율(held) | 전체 시간 가운데 누군가 lock을 쥐고 있던 비율 | 100%면 이 lock이 한계 |
| 기다린 비율(waited) | 잡으려 했을 때 이미 누가 쥐고 있던 비율. contention ratio라고도 함 | 얼마나 자주 부딪히나 |
| 대기 시간(wait) | 달라고 한 때부터 얻을 때까지 | 얼마나 손해 보나 |
| 쥔 시간(hold) | 얻은 때부터 풀 때까지. 평균과 최대 | lock 안의 일이 긴가, 가끔 긴가 |

lock 안에는 한 번에 하나만 들어갑니다. 그래서 **한 번 쥐는 시간의 역수가 처리량의 천장**입니다. 21 µs씩 쥐면 스레드가 몇 개든 초당 48,000번을 넘지 못합니다. 위 표의 둘째 줄이 1배를 못 넘는 까닭입니다.

셋째 줄은 다릅니다. 한 번에 약 2.1 µs만 쥐므로 천장은 초당 48만 번입니다. 실제는 117,000번이니 lock이 쥐어져 있던 시간은 24%뿐입니다(계산값). **시간의 4분의 3은 lock이 비어 있었는데도, 한 번 얻는 데 평균 31.8 µs를 기다렸다**는 뜻입니다. 이런 lock은 안의 일을 줄여도 생각만큼 빨라지지 않습니다. 이유를 알려면 lock이 막히는 모양을 구별해야 합니다.

## 막히는 모양은 네 가지입니다

lock 하나와 스레드 8개를 흉내 낸 모델로 모양을 만들어 봅니다. 스레드마다 CPU가 하나씩 있고, lock 안에서 `in`, 밖에서 `out`만큼 일합니다. 잠든 스레드는 lock을 받을 차례가 되고 나서 다시 실행되기까지 5 µs가 걸립니다. 시간은 모두 지어낸 값이라 크기가 아니라 모양을 봅니다. 코드는 [글 끝](#모델의-코드)에 있습니다.

```text
$ python3 locksim.py
8 threads                per ms  speedup  held  waited  avg us  p99 us  max us  open us
A  10 us in, 0 out          100     1.0x  100%      0%     0.0     0.0     0.0 200000.0
B  1 us in, 9 out           518     5.2x   52%     50%     5.4    27.1    61.1      0.0
C  B, in order              167     1.7x   17%    100%    38.0    43.0    44.7     35.3
D  0.1 us in, 9.9 out       771     7.7x    8%      7%     0.4     5.1    20.3      0.0
E  D, sometimes sleeps      439     4.8x   47%      7%     7.3     5.1  2022.7      0.0
```

`per ms`는 1 ms에 끝낸 횟수, `avg us`부터는 대기 시간입니다. `open us`는 끝날 때까지 lock을 얻지 못한 스레드가 기다린 시간입니다.

### A. 계속 쥐고 있다

`held`가 100%입니다. 천장에 닿았으므로 스레드를 늘려도 소용이 없습니다. lock 안의 일을 줄이거나 lock을 나눕니다.

**대기 시간은 0인데 `open`이 200,000 µs**, 곧 실험 시간 전부입니다. lock을 푼 스레드가 곧바로 다시 잡아서 나머지 일곱은 한 번도 들어가지 못했습니다. 대기 시간은 lock을 얻어야 기록되므로, 영영 못 얻은 스레드는 통계에 나타나지 않습니다. 처음 표의 둘째 줄에서 평균은 175 µs인데 p99가 250 ns였던 것도 비슷합니다. 그때 lock을 얻은 스레드의 99.3%가 방금 푼 그 스레드였습니다. 기다린 쪽은 1%도 안 되지만 한 번에 아주 오래 기다렸습니다.

### B. 가끔 부딪힌다

절반쯤 쥐고 있고 절반쯤 기다립니다. lock 안의 일을 줄이면 부딪히는 횟수까지 함께 줄어 이득이 큽니다. [아래](#모양에-맞게-고칩니다)에서 봅니다.

### C. 넘기느라 비어 있다 — lock convoy

B와 일의 양이 똑같고 **넘기는 규칙만** 바꿨습니다. B는 lock이 풀리면 줄과 상관없이 그 순간 먼저 잡는 쪽이 가져가고, C는 줄 선 순서대로 줍니다. 처리량이 3분의 1로 떨어지고, 쥔 비율은 17%인데 모두가 기다립니다.

![위는 순서대로 넘기는 lock. 1이 끝나면 2에게 넘기지만 2가 깨어나는 동안 lock은 잠긴 채 아무도 일하지 않고, 3과 4도 같다. 아래는 먼저 온 쪽이 가져가는 lock. 2가 깨는 동안 실행 중이던 5와 6이 lock을 쓴다](/images/blog/perf-eng/diagrams/part4-03-handoff.svg)

1 µs 일하고 5 µs 동안 다음 스레드를 깨웁니다. 그동안 lock은 이미 다음 스레드의 것이라 실행 중인 다른 스레드가 쓸 수 없습니다. 그래서 1 ms에 약 167번(1000 ÷ 6)이 한계입니다. 그 사이에 나머지가 모두 줄에 와서 서므로, 다음에도 또 잠든 스레드를 깨워야 합니다. 이렇게 스스로 풀리지 않는 줄을 **lock convoy**라고 합니다. IBM의 Blasgen, Gray 등이 1979년에 System R에서 보고한 현상입니다. 이들은 자주 쓰는 lock을 쥔 프로세스가 한 번 멈춘 것만으로도 줄이 생겨 오래간다고 적었고, 순서대로 주지 않는 것을 해결책으로 냈습니다.

내 lock은 어느 쪽일까요. glibc의 기본 mutex는 풀면서 값을 0으로 되돌리고 하나를 깨웁니다. 깨어나는 동안 누구든 가져갈 수 있으니 B입니다. 우선순위 상속을 켠 `PTHREAD_PRIO_INHERIT`은 다릅니다. 기다리는 스레드가 있으면 Linux 커널이 lock에 다음 주인의 번호를 적고 나서 깨웁니다(6.12 `kernel/futex/pi.c`의 `wake_futex_pi()`). 우선순위가 가장 높은 스레드에게 준다는 점만 빼면 C와 같습니다. 실시간 스레드에 필요한 약속이지만 자주 잡는 lock에서는 값이 비쌉니다.

순서를 지키면서 잠들지 않고 돌면 깨우는 시간이 없습니다. 같은 가상 머신에서 스레드 4개가 0.2 µs씩 짧게 쥘 때는 순서대로 주는 ticket lock이 초당 191만 번, mutex가 123만 번이었습니다. 대신 기다리는 동안 CPU를 쓰고, 다음 차례가 CPU를 잃으면 크게 무너집니다([4-04](/blog/embedded/performance-engineering/part4-04-spinlock#순서를-지키는-lock은-왜-무너지나)).

### D와 E. 쥔 채 멈춘다

D는 건강한 lock입니다. E는 D에서 2,000번에 한 번 lock을 쥔 채 2 ms를 멈춥니다. 디스크나 네트워크를 기다리거나 선점당한 경우입니다. 처리량이 40% 넘게 떨어졌는데 **p99는 5.1 µs로 똑같습니다.** 백분위수로는 안 보이고 최댓값 2,022.7 µs에만 나타납니다. 이런 lock은 쥔 시간의 평균과 최대를 비교해 찾습니다.

## 내 프로그램의 lock마다 셉니다

`pthread_mutex_t`를 감싸 네 숫자를 모으는 헤더입니다. 숫자는 lock을 쥔 동안에만 고치므로 따로 보호할 것이 없습니다.

```c title="lockstat.h"
#pragma once
#include <pthread.h>
#include <stdint.h>
#include <stdio.h>
#include <time.h>

typedef struct {
    pthread_mutex_t m;
    const char *name;                       /* everything below changes only while m is held */
    pthread_t last;                         /* who had it last */
    uint64_t taken, waited, again;
    uint64_t wait_sum, wait_max, hold_sum, hold_max, since;
} stat_mutex;

#define STAT_MUTEX(text) { .m = PTHREAD_MUTEX_INITIALIZER, .name = (text) }

static inline uint64_t lockstat_now(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return (uint64_t)t.tv_sec * 1000000000u + (uint64_t)t.tv_nsec;
}

static inline void stat_lock(stat_mutex *s) {
    uint64_t wait = 0;
    if (pthread_mutex_trylock(&s->m) != 0) {            /* somebody has it */
        uint64_t asked = lockstat_now();
        pthread_mutex_lock(&s->m);
        wait = lockstat_now() - asked;
        s->waited++;
    }
    s->since = lockstat_now();
    s->wait_sum += wait;
    if (wait > s->wait_max) s->wait_max = wait;
    if (s->taken++ && pthread_equal(s->last, pthread_self())) s->again++;
    s->last = pthread_self();
}

static inline void stat_unlock(stat_mutex *s) {
    uint64_t hold = lockstat_now() - s->since;
    s->hold_sum += hold;
    if (hold > s->hold_max) s->hold_max = hold;
    pthread_mutex_unlock(&s->m);
}

/* elapsed: ns since the program began to use the lock */
static inline void stat_print(stat_mutex *s, uint64_t elapsed) {
    pthread_mutex_lock(&s->m);
    stat_mutex c = *s;                                  /* the numbers only, never lock c.m */
    pthread_mutex_unlock(&s->m);
    double n = c.taken ? (double)c.taken : 1.0;
    printf("%-8s taken %llu, held %.0f%%, waited %.0f%%, same thread again %.0f%%\n"
           "         wait avg %.1f max %.1f us, hold avg %.2f max %.1f us\n",
           c.name, (unsigned long long)c.taken, 100.0 * (double)c.hold_sum / (double)elapsed,
           100.0 * (double)c.waited / n, 100.0 * (double)c.again / n,
           (double)c.wait_sum / n / 1e3, (double)c.wait_max / 1e3,
           (double)c.hold_sum / n / 1e3, (double)c.hold_max / 1e3);
}
```

이것으로 흔한 실수 하나를 찾아봅니다. 스레드 4개가 일하며 횟수를 세고, 열 번에 한 번 로그를 남깁니다. 로그 한 줄을 쓰는 데 2 ms가 걸립니다.

```c title="logger.c"
#include <stdbool.h>
#include <unistd.h>
#include "lockstat.h"

enum { WORKERS = 4, LOOPS = 200 };
static stat_mutex count_lock = STAT_MUTEX("count"), log_lock = STAT_MUTEX("log");
static long count, written;

static void slow_write(int lines) { usleep(2000); written += lines; }

#ifdef FIXED
static int pending;
static bool finished;

static void log_line(void) {
    stat_lock(&log_lock);
    pending++;                                          /* a real one copies the text here */
    stat_unlock(&log_lock);
}
static void *writer(void *arg) {                        /* the only thread that writes */
    for (bool stop = false; !stop; ) {
        stat_lock(&log_lock);
        int lines = pending;
        pending = 0;
        stop = finished;
        stat_unlock(&log_lock);
        if (lines) slow_write(lines);                   /* nobody waits for this */
        else usleep(1000);
    }
    return arg;
}
#else
static void log_line(void) {
    stat_lock(&log_lock);
    slow_write(1);                                      /* everybody waits for this */
    stat_unlock(&log_lock);
}
#endif

static void *worker(void *arg) {
    for (int i = 1; i <= LOOPS; i++) {
        usleep(500);                                    /* the real work */
        stat_lock(&count_lock);
        count++;
        stat_unlock(&count_lock);
        if (i % 10 == 0) log_line();
    }
    return arg;
}

int main(void) {
    pthread_t t[WORKERS];
    uint64_t start = lockstat_now();
#ifdef FIXED
    pthread_t w;
    if (pthread_create(&w, NULL, writer, NULL)) return 1;
#endif
    for (int i = 0; i < WORKERS; i++) if (pthread_create(&t[i], NULL, worker, NULL)) return 1;
    for (int i = 0; i < WORKERS; i++) pthread_join(t[i], NULL);
#ifdef FIXED
    stat_lock(&log_lock);
    finished = true;
    stat_unlock(&log_lock);
    pthread_join(w, NULL);
#endif
    uint64_t elapsed = lockstat_now() - start;
    stat_print(&count_lock, elapsed);
    stat_print(&log_lock, elapsed);
    printf("%ld counted, %ld lines written\n", count, written);
    return count == WORKERS * LOOPS && written == count / 10 ? 0 : 1;
}
```

```bash
cc -O2 -std=gnu11 logger.c -o logger -pthread && ./logger
cc -O2 -std=gnu11 -DFIXED logger.c -o logger -pthread && ./logger
```

세 번씩 실행했습니다. `count`는 800번이나 잡았지만 쥔 비율이 0%이고, 80번 잡은 `log`는 매번 절반을 넘었습니다. **자주 잡는 lock이 아니라 오래 쥐는 lock이 문제**였습니다. A와 같은 모양입니다. `-DFIXED`는 lock 안에서는 줄 수만 더하고, 쓰는 일은 스레드 하나가 lock 밖에서 합니다. `log`의 쥔 비율이 세 번 모두 0%가 됐고, 쓴 줄은 80줄로 같습니다.

읽을 때 조심할 것이 있습니다.

- **아직 기다리는 스레드는 안 보입니다.** A에서 본 것입니다. 프로그램이 멈춘 것 같다면 통계 대신 디버거로 스레드들이 서 있는 곳을 봅니다.
- **`pthread_cond_wait()`에는 쓰지 못합니다.** 기다리는 동안 mutex를 놓는데 이 헤더는 그것을 모르므로 쥔 시간이 부풀려집니다.
- **시계를 읽는 값이 붙습니다.** 잡을 때마다 두 번은 읽습니다. 수십 ns만 쥐는 lock은 재는 것만으로 느려지니, 찾을 때만 켭니다.

### `perf lock`은 다른 lock을 봅니다

이름만 보면 Linux의 `perf lock`이 이 일을 해 줄 것 같습니다. 그런데 이 도구는 **커널 안의 lock**이 남기는 이벤트를 읽습니다. mutex 하나를 스레드 8개가 160,000번 잡는 프로그램을 앞의 가상 머신에서 기록하면 이렇게 나옵니다.

```bash
perf lock record -o /tmp/pl.data -- ./lockbench mutex 8 1 1000 9000 20000    # put your program here
perf lock contention -i /tmp/pl.data
```

```text
 contended   total wait     max wait     avg wait         type   caller

       172     27.11 ms      3.06 ms    157.60 us     spinlock   do_futex+0xe8
        97     13.31 ms      3.06 ms    137.19 us     spinlock   futex_wait_setup+0x80
         1      4.92 us      4.92 us      4.92 us     spinlock   sched_balance_update_blocked_averages+0x58
```

나온 것은 내 mutex가 아니라 futex를 처리하는 커널 코드의 spinlock입니다. futex는 lock이 이미 잡혀 있을 때 스레드를 재우고 깨우는 시스템 콜입니다. 부딪히지 않으면 부를 일이 없어서, 스레드 1개가 20,000번 잡았다 푸는 동안에는 1번뿐이었습니다. 그래서 `perf lock`은 커널이나 드라이버의 lock을 볼 때 씁니다.

내 프로그램에서는 futex 횟수로 부딪히는지만 먼저 확인합니다.

```bash
perf stat -e syscalls:sys_enter_futex,context-switches ./app
```

같은 조건으로 실행하니 futex가 184,907번, 스레드 전환이 72,670번이었습니다. 한 번 잡는 데 futex를 한 번 넘게 부른 셈입니다. 처음 표의 셋째 줄이 lock을 비워 둔 채 기다린 것과 맞는 숫자입니다. 다만 넘기는 비용이 손해의 전부인지는 따로 떼어 재지 않았습니다. 가상 머신이라 호스트가 vCPU를 멈춘 시간도 섞여 있을 수 있습니다.

앞의 Debian 13 커널에는 경합이 시작되고 끝난 때를 알리는 `contention_begin`과 `contention_end`만 있었습니다. 잡고 푸는 것까지 모두 남기는 `lock_acquire`와 `lock_release`는 커널을 `CONFIG_LOCKDEP`로 빌드해야 생깁니다. 그래서 얼마나 오래 쥐었는지는 나오지 않습니다.

### FreeRTOS

FreeRTOS V11.1에서 `xSemaphoreTake()`는 상황마다 다른 매크로를 부릅니다. 기본값은 빈 매크로이므로 `configUSE_TRACE_FACILITY`만 켜서는 아무것도 쌓이지 않습니다. `FreeRTOSConfig.h`에서 정의해 셉니다. Tracealyzer나 SystemView 같은 기록 도구도 이 매크로를 채웁니다.

| 상황 | 매크로 |
|---|---|
| lock을 얻음 | `traceQUEUE_RECEIVE(pxQueue)` |
| 누가 쥐고 있어 기다리기 시작함 | `traceBLOCKING_ON_QUEUE_RECEIVE(pxQueue)` |
| 시간이 다 되어 포기함 | `traceQUEUE_RECEIVE_FAILED(pxQueue)` |

큐와 세마포어도 같은 매크로를 쓰므로, 인자로 받은 주소가 보려는 mutex인지 확인하고 셉니다. 앞의 둘을 나누면 기다린 비율이 나옵니다. 한 번 얻는 동안 두 번 이상 기다리기 시작할 수 있어 조금 크게 나올 수 있습니다. 소스를 읽고 적은 것이며 보드에서 실행하지는 않았습니다.

## 모양에 맞게 고칩니다

| 쥔 비율 | 기다린 비율 | 쥔 시간 | 모양 | 할 일 |
|---|---|---|---|---|
| 높음 | 높거나, 같은 스레드만 다시 잡음 | 평균이 김 | A | lock 안의 일을 밖으로 뺌. 안 되면 나눔 |
| 중간 | 중간 | 짧음 | B | 더 짧게 쥐거나 나눔 |
| 낮음 | 높음 | 짧음 | C | 잡는 횟수를 줄임. 순서를 지키는 lock인지 확인 |
| 무엇이든 | 낮음 | 최대가 평균보다 훨씬 김 | E | 쥔 채 기다리는 곳을 없앰 |
| 낮음 | 낮음 | 짧음 | D | 이 lock은 두고 다른 곳을 찾음 |

B를 두 가지로 고치면 모델에서는 이렇게 됩니다.

```text
8 threads                per ms  speedup  held  waited  avg us  p99 us  max us  open us
B                           518     5.2x   52%     50%     5.4    27.1    61.1      0.0
B, 0.2 us in, 9.8 out       742     7.4x   15%     13%     0.8    10.2    30.4      0.0
B, 8 locks                  760     7.6x   10%      8%     0.5     6.9    33.6      0.0
```

**1. 쥔 채 기다리지 않습니다.** 파일, 네트워크, `usleep()`, 다른 lock을 기다리는 일을 밖으로 뺍니다. 앞의 `-DFIXED`처럼 lock 안에서는 넘길 것만 적습니다. 로그가 쓰는 속도보다 빨리 쌓이면 어떻게 할지도 정해야 합니다. 버리고 세거나, 쌓는 쪽을 기다리게 합니다.

**2. 짧게 쥡니다.** 계산은 미리 하고 결과를 넣을 때만 잡습니다. 계산에 쓴 값이 그 사이 바뀌었을 수 있으므로, 넣기 전에 여전히 맞는지 확인합니다. `table.input`을 고치는 코드도 lock 안에서 `version`을 올려야 이 확인이 맞습니다.

```c
pthread_mutex_lock(&m);
unsigned version = table.version;
struct input in = table.input;                  /* copy */
pthread_mutex_unlock(&m);

struct output out = compute(&in);               /* the long part, no lock */

pthread_mutex_lock(&m);
bool ok = version == table.version;             /* nobody changed it meanwhile */
if (ok) { table.output = out; table.version++; }
pthread_mutex_unlock(&m);                       /* not ok: start again */
```

**3. 덜 자주 잡습니다.** C에서는 짧게 쥐어도 소용이 없습니다. 깨우는 시간은 그대로이기 때문입니다. 스레드마다 따로 모았다가 백 번에 한 번 합치면 넘기는 횟수가 100분의 1이 됩니다. 그동안 합계가 조금 늦게 반영되는 것을 받아들일 수 있어야 합니다.

**4. 나눕니다.** 서로 관계없는 데이터라면 lock도 따로 둡니다. 해시 표라면 lock을 여러 개 두고 키로 고릅니다(striped lock).

```c
pthread_mutex_t locks[16];                      /* initialize each one first */

void update(unsigned key) {
    pthread_mutex_t *m = &locks[key % 16];
    pthread_mutex_lock(m);
    /* change only entries whose key % 16 is the same */
    pthread_mutex_unlock(m);
}
```

처음의 가상 머신에서 lock 안팎의 일을 약 2 µs씩으로 두고 스레드 8개로 재니, lock 하나로는 초당 152,000번, 16개로는 605,000번이었습니다. 약 4배입니다. 키가 몰리면 나눈 효과가 없으니 **나눈 lock마다 따로 셉니다.** 전체 크기처럼 모든 칸을 봐야 하는 일은 lock을 모두 잡아야 합니다. 두 개 이상 잡을 때는 늘 번호가 작은 것부터 잡습니다. 두 스레드가 반대 순서로 잡으면 서로를 영원히 기다립니다. lock을 배열로 붙여 두면 이웃한 lock이 같은 캐시 라인에 들어가 [false sharing](/blog/embedded/performance-engineering/part4-02-false-sharing)이 생길 수도 있습니다.

읽기가 대부분이라면 [4-06](/blog/embedded/performance-engineering/part4-06-rw-lock)의 RW-lock과 seqlock을, 값 하나만 읽는다면 `atomic`([4-08](/blog/embedded/performance-engineering/part4-08-memory-ordering))을 봅니다. 읽는 쪽이 lock을 그냥 빼면 안 됩니다. 쓰는 스레드가 있는 한 data race입니다.

고친 뒤에는 **같은 숫자를 다시 봅니다.** 하나를 풀면 다음 lock이 드러납니다. 얼마나 빨라졌는지는 [1-06](/blog/embedded/performance-engineering/part1-06-benchmark)의 방법으로 비교합니다.

## 모델의 코드

```python title="locksim.py"
"""One lock, many threads, a CPU for each thread. All times are invented, in microseconds."""
import heapq, random

WAKE = 5.0                                  # from "the lock is yours" to running again

def run(threads, inside, outside, *, in_order=False, stall_every=0, stall=0.0,
        locks=1, end=200_000.0):
    rng = random.Random(1)
    around = lambda mean: mean * rng.uniform(0.5, 1.5)
    free = [True] * locks
    queue = [[] for _ in range(locks)]      # sleeping threads, first come first
    asked, waits, done, held = {}, [], 0, 0.0
    events, serial, count = [], 0, 0

    def at(t, what, who, which):
        nonlocal serial
        serial += 1
        heapq.heappush(events, (t, serial, what, who, which))

    def enter(t, who, which):               # runs with the lock from now on
        nonlocal held, count
        free[which] = False
        waits.append(t - asked[who])
        count += 1
        length = around(inside)
        if stall_every and count % stall_every == 0: length += stall
        held += length
        at(t + length, "release", who, which)

    for who in range(threads): at(around(outside), "ask", who, rng.randrange(locks))
    while events[0][0] < end:
        t, _, what, who, which = heapq.heappop(events)
        if what == "ask":
            asked[who] = t
            if free[which]: enter(t, who, which)
            else: queue[which].append(who)
        elif what == "release":
            done += 1
            at(t + around(outside), "ask", who, rng.randrange(locks))
            if queue[which] and in_order:   # keep it locked for the first in line
                at(t + WAKE, "granted", queue[which].pop(0), which)
            else:
                free[which] = True          # anyone who comes first may take it
                if queue[which]: at(t + WAKE, "awake", queue[which].pop(0), which)
        elif what == "granted": enter(t, who, which)
        elif free[which]: enter(t, who, which)              # awake, and still free
        else: queue[which].insert(0, who)                   # awake, but too late
    open_waits = [end - asked[who] for q in queue for who in q]
    waits.sort()
    return {"rate": done / end * 1000, "held": held / end / locks,
            "avg": sum(waits) / len(waits), "p99": waits[int(len(waits) * 0.99)], "max": waits[-1],
            "waited": sum(w > 0 for w in waits) / len(waits), "open": max(open_waits, default=0.0)}

def show(*rows):
    print(f"{'8 threads':24}{'per ms':>7}{'speedup':>9}{'held':>6}{'waited':>8}"
          f"{'avg us':>8}{'p99 us':>8}{'max us':>8}{'open us':>9}")
    for name, args, options in rows:
        one, r = run(1, *args, **options), run(8, *args, **options)
        print(f"{name:24}{r['rate']:7.0f}{r['rate'] / one['rate']:8.1f}x{r['held']:6.0%}{r['waited']:8.0%}"
              f"{r['avg']:8.1f}{r['p99']:8.1f}{r['max']:8.1f}{r['open']:9.1f}")
    print()

show(("A  10 us in, 0 out", (10, 0.01), {}),
     ("B  1 us in, 9 out", (1, 9), {}),
     ("C  B, in order", (1, 9), {"in_order": True}),
     ("D  0.1 us in, 9.9 out", (0.1, 9.9), {}),
     ("E  D, sometimes sleeps", (0.1, 9.9), {"stall_every": 2000, "stall": 2000}))
show(("B", (1, 9), {}),
     ("B, 0.2 us in, 9.8 out", (0.2, 9.8), {}),
     ("B, 8 locks", (1, 9), {"locks": 8}))
```

`WAKE`를 0.1로 바꾸면 C의 손해가 거의 사라집니다. 문제는 순서 자체가 아니라 깨우는 시간이라는 뜻입니다. `out`을 60으로 늘려도 사라집니다. 부딪히는 일이 드물면 어느 규칙이든 괜찮습니다.

## 정리

- 한 번 쥐는 시간의 역수가 처리량의 천장입니다. 쥔 비율이 100%에 가까우면 스레드를 늘려도 소용이 없습니다.
- 쥔 비율이 낮은데 모두 기다리면 넘기는 비용이 문제입니다. 짧게 쥐는 것보다 덜 자주 잡는 것이 낫습니다.
- 평균과 p99가 멀쩡해도 최댓값과 아직 기다리는 스레드를 봅니다.
- `perf lock`은 커널의 lock을 보여 줍니다. 내 mutex는 감싸서 셉니다.

## 관련 항목

- [1-07: 성능 모델링](/blog/embedded/performance-engineering/part1-07-modeling) — 스레드를 늘려 얻을 수 있는 한계 계산하기
- [4-02: False Sharing](/blog/embedded/performance-engineering/part4-02-false-sharing) — lock이 없는데도 서로 느려질 때
- [4-05: Mutex 성능](/blog/embedded/performance-engineering/part4-05-mutex) — 재우고 깨우는 비용과 우선순위 상속
- [6-03: Lock Contention 사례](/blog/embedded/performance-engineering/part6-03-case-lock-contention) — 통계 카운터를 스레드마다 나눠 푼 예

## 참고 자료

- M. Blasgen, J. Gray, M. Mitoma, T. Price, [The Convoy Phenomenon](https://jimgray.azurewebsites.net/papers/Convoy%20Phenomenon%20RJ%202516.pdf), IBM Research Report RJ2516, 1979
- Linux 6.12: [`kernel/futex/pi.c`](https://github.com/torvalds/linux/blob/v6.12/kernel/futex/pi.c), [`include/trace/events/lock.h`](https://github.com/torvalds/linux/blob/v6.12/include/trace/events/lock.h), [`tools/perf/builtin-lock.c`](https://github.com/torvalds/linux/blob/v6.12/tools/perf/builtin-lock.c)
- glibc 2.41: `sysdeps/nptl/lowlevellock.h`
- FreeRTOS-Kernel V11.1: `queue.c`의 `xQueueSemaphoreTake()`, `include/FreeRTOS.h`

## 다음 글

[4-04: Spinlock 성능](/blog/embedded/performance-engineering/part4-04-spinlock) — 잠들지 않고 돌면서 기다리는 lock은 언제 유리하고 언제 무너지는지 봅니다.
