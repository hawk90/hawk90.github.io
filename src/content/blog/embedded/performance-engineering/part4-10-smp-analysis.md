---
title: "SMP 성능 분석 — Per-Core·Affinity·Load Balance·Scalability"
slug: "embedded/performance-engineering/part4-10-smp-analysis"
date: 2026-04-26T09:09:00
description: "코어를 늘렸는데 처리량이 그만큼 늘지 않을 때, 스레드가 잠든 것인지, CPU를 못 받은 것인지, 바쁘지만 느려진 것인지를 바쁜 코어 수와 schedstat으로 가르고 affinity와 코어 격리를 쓸지 정합니다."
series: "Embedded Performance Engineering"
seriesOrder: 39
tags: [smp, affinity, load-balancing, migration, scalability]
topics: ["embedded"]
---

## 한 줄 요약

> **처리량과 함께 바쁜 코어 수를 봅니다.** 바쁜 코어가 스레드 수보다 적으면 스레드가 잠들었거나 CPU를 못 받은 것이고, 모두 바쁜데 처리량이 안 늘면 일 하나하나가 느려진 것입니다. 고칠 곳이 셋 다 다릅니다.

## 어떤 문제를 푸는가

코어들이 메모리를 함께 쓰는 SMP(Symmetric Multiprocessing) 칩에서, 계산 프로그램의 스레드를 하나에서 여덟 개로 늘렸습니다. 여덟 배를 기대했는데 결과는 코드에 따라 이렇게 갈렸습니다.

| 프로그램 | 스레드 1개 | 8개 | 배율 |
|---|---:|---:|---:|
| `free`: 서로 나누는 것이 없음 | 554 | 3,951 | 7.13 |
| `lock`: 일의 30%를 mutex 하나를 쥐고 함 | 556 | 1,545 | 2.78 |
| `share`: 한 단계마다 공유 atomic 변수를 하나 올림 | 512 | 31 | 0.06 |

단위는 초당 백만 단계이고, Apple M2 Pro(성능 코어 8개, 효율 코어 4개), macOS 27.2.1에서 다섯 번 잰 중앙값입니다. 뒤에 나오는 출력은 한 번 실행한 것이라 값이 조금 다릅니다. 코드는 [글 끝](#smplossc)에 있습니다. 보드의 값이 아니라 세 모양을 구별하는 예로 씁니다.

`lock`과 `share`는 둘 다 "코어를 늘려도 안 빨라지는" 프로그램이지만 고치는 방법은 다릅니다. **처리량만 보고는 둘을 구별할 수 없습니다. 무엇을 더 봐야 할까요?**

이 글은 원인을 가르는 데까지 다룹니다. 원인이 lock이면 [4-03](/blog/embedded/performance-engineering/part4-03-lock-contention)에서, 공유 cache line이면 [4-09](/blog/embedded/performance-engineering/part4-09-cache-coherency)에서 이어 봅니다. 스레드를 잘못 놓은 경우는 이 글에서 끝까지 다룹니다.

## 바쁜 코어를 셉니다

프로세스가 쓴 CPU 시간을 경과 시간으로 나누면 평균적으로 바빴던 코어 수가 나옵니다. `time`의 `(user + sys) / real`이 같은 값입니다.

```text
$ for m in free lock share; do ./smploss $m 1; ./smploss $m 8; done
free  threads=1      574 Msteps/s  busy  1.0 of 1
free  threads=8     3887 Msteps/s  busy  7.4 of 8
lock  threads=1      568 Msteps/s  busy  1.0 of 1
lock  threads=8     1529 Msteps/s  busy  3.0 of 8
share threads=1      500 Msteps/s  busy  1.0 of 1
share threads=8       30 Msteps/s  busy  7.9 of 8
```

![스레드를 1개에서 8개로 늘릴 때의 배율. free는 7.13배까지 오르고 7.5개가 바쁘다. lock은 3개부터 2.8배 근처에 머물고 3.0개만 바쁘다. share는 0.06배까지 떨어지는데 7.9개가 바쁘다](/images/blog/perf-eng/diagrams/part4-10-speedup-curves.svg)

`lock`은 여덟 스레드 가운데 평균 다섯이 쉬고 있습니다. 일의 30%를 한 번에 하나만 할 수 있으므로 아무리 늘려도 1 ÷ 0.3 = 3.3배가 천장입니다. `share`는 반대로 여덟 개가 쉬지 않고 도는데 처리량은 16분의 1이 됐습니다. 전체 CPU 사용률이 100%라는 말이 일을 잘 하고 있다는 뜻은 아닙니다.

바쁜 코어가 적은 데에는 이유가 하나 더 있습니다. `free`를 스레드 24개로 돌리면 9.5개만 바쁩니다. lock이 없으니 잠들 일은 없습니다. 코어는 12개이고 다른 프로그램도 쓰므로 **실행할 준비가 됐는데 CPU를 못 받은** 것입니다. 그래서 갈래는 셋입니다.

| 바쁜 코어 | 처리량 | 스레드의 상태 | 볼 곳 |
|---|---|---|---|
| 스레드 수보다 적음 | 덜 늘어남 | 잠들어 있음(lock, I/O) | [4-03](/blog/embedded/performance-engineering/part4-03-lock-contention) |
| 스레드 수보다 적음 | 덜 늘어남 | CPU를 기다림(대기열) | 스레드 배치, 아래 [CPU Affinity](#cpu-affinity) |
| 스레드 수만큼 | 덜 늘거나 줄어듦 | 실행 중이지만 느림 | 공유 line [4-09](/blog/embedded/performance-engineering/part4-09-cache-coherency), 메모리 대역폭 [1-07](/blog/embedded/performance-engineering/part1-07-modeling), [코어 이동](#migration-cost) |

잴 때는 다른 프로그램을 끕니다. 같은 Mac에서 다른 작업이 많을 때는 `share` 여덟 개의 바쁜 코어가 7.9개에서 4.3개로 내려가, 첫 줄이나 둘째 줄로 잘못 읽을 뻔했습니다.

## 잠든 것과 기다리는 것을 구분합니다

앞의 두 줄은 바쁜 코어 수만으로는 갈라지지 않습니다. Linux는 스레드마다 `/proc/<pid>/task/<tid>/schedstat`에 숫자 셋을 둡니다. 실행한 시간, 대기열(runqueue)에서 CPU를 기다린 시간, 실행된 횟수이고, 시간의 단위는 ns입니다([v6.12 sched-stats](https://github.com/torvalds/linux/blob/v6.12/Documentation/scheduler/sched-stats.rst)). 두 번 읽어 빼면 그 사이에 무엇을 했는지 나옵니다. 남은 시간은 잠들어 있던 시간입니다.

`sh threadstate.sh 1234 5`처럼 PID와 초를 줍니다.

```sh
#!/bin/sh
# threadstate.sh PID [SECONDS] -- where each thread spent the interval, in percent
proc=${PROC:-/proc}; pid=$1; sec=${2:-5}
[ -d "$proc/$pid/task" ] || { echo "no such process: $pid" >&2; exit 1; }
snap() {
    for t in "$proc/$pid"/task/*; do
        read -r run wait _ 2>/dev/null < "$t/schedstat" && echo "${t##*/} $run $wait $(cat "$t/comm")"
    done
}
before=$(snap); sleep "$sec"; after=$(snap)
{ echo "$before"; echo "---"; echo "$after"; } | awk -v ns="$sec" '
    BEGIN { ns *= 1e9; printf "%-8s %-15s %5s %5s %5s\n", "tid", "name", "run", "wait", "sleep" }
    $1 == "---" { second = 1; next }
    !second { run[$1] = $2; wait[$1] = $3; next }
    $1 in run {
        r = 100 * ($2 - run[$1]) / ns; w = 100 * ($3 - wait[$1]) / ns; s = 100 - r - w
        printf "%-8s %-15s %4.0f%% %4.0f%% %4.0f%%\n", $1, $4, r, w, (s < 0 ? 0 : s)
    }'
```

QEMU 위의 Debian 13(커널 6.12, 가상 CPU 4개)에서 세 상황을 만들어 쟀습니다. `smploss`의 셋째 인자는 반복 횟수입니다. 기본값으로는 1초도 안 되어 끝나므로 늘렸습니다.

```text
$ ./smploss pile 3 10000 & sleep 0.5; sh threadstate.sh $! 2
tid      name              run  wait sleep
1227     smploss            0%    0%  100%
1229     smploss           34%   67%    0%
1230     smploss           33%   67%    0%
1231     smploss           33%   67%    0%
$ ./smploss share 4 1000 & sleep 0.5; sh threadstate.sh $! 2
tid      name              run  wait sleep
1247     smploss            0%    0%  100%
1249     smploss          101%    0%    0%
...
$ ./smploss lock 4 20000 & sleep 0.5; sh threadstate.sh $! 2
tid      name              run  wait sleep
1270     smploss            0%    0%  100%
1272     smploss           77%    0%   23%
1273     smploss           76%    0%   24%
1274     smploss           73%    0%   27%
1275     smploss           76%    0%   24%
```

첫 줄은 나머지가 끝나기를 기다리는 `main` 스레드라 늘 잠들어 있습니다. 101%는 스크립트가 숫자를 읽는 시간만큼 간격이 길어져 생긴 오차입니다.

- `pile`은 세 스레드가 한 CPU를 나눠 쓰는 경우입니다. `wait`가 크면 CPU를 못 받는 것입니다.
- `share`는 계속 실행 중입니다. 느린 이유는 스케줄러가 아니라 코드 안에 있습니다.
- `lock`은 `sleep`이 있고 `wait`는 0입니다. CPU가 모자라는 것이 아니므로 코어를 더 줘도 소용이 없습니다.

`sleep`이 100%인데 `run`도 0%라면 한 번 더 확인합니다. 커널은 기다린 시간을 스레드가 CPU를 받거나 대기열에서 빠질 때 더합니다([v6.12 `stats.h`](https://github.com/torvalds/linux/blob/v6.12/kernel/sched/stats.h#L237)). 그래서 재는 동안 한 번도 실행되지 못한 스레드는 `wait`가 0이고 `sleep`이 100%로 나옵니다. 같은 가상 머신에서 우선순위가 높은 `SCHED_FIFO` 스레드와 한 CPU에 두고 0.3초씩 재자, 네 번 가운데 세 번이 그랬습니다. 2초로 재면 `run` 5%, `wait` 95%로 바르게 나왔습니다. `/proc/<pid>/task/<tid>/status`의 `State`가 `S`나 `D`면 정말 잠든 것이고, `R`이면 CPU를 기다리는 중입니다. 간격은 5초쯤으로 길게 잡습니다.

세 숫자가 늘 0이거나 제목 줄만 나오면 커널에 이 통계가 빠진 것입니다. lock이 잠들지 않고 도는 spinlock이면 기다리는 스레드도 `run` 100%로 나옵니다. 그때는 `share`와 같은 줄에 놓이므로 `perf record`로 어느 함수에서 도는지 봅니다([5-01](/blog/embedded/performance-engineering/part5-01-perf-basics)).

### 코어별로도 봅니다

반대쪽인 CPU에서 보면 `mpstat -P ALL`입니다. 계산 스레드 세 개를 `taskset -c 0`으로 CPU 0에 몰아 넣고 2초를 잰 결과입니다.

```text
Average:     CPU    %usr   %nice    %sys %iowait    %irq   %soft  %steal  %guest  %gnice   %idle
Average:     all   24.37    0.00    0.13    0.00    0.00    0.00    0.00    0.00    0.00   75.50
Average:       0  100.00    0.00    0.00    0.00    0.00    0.00    0.00    0.00    0.00    0.00
Average:       1    0.00    0.00    0.00    0.00    0.00    0.00    0.00    0.00    0.00  100.00
Average:       2    0.00    0.00    0.50    0.00    0.00    0.00    0.00    0.00    0.00   99.50
Average:       3    0.00    0.00    0.00    0.00    0.00    0.00    0.00    0.00    0.00  100.00
```

`all`만 보면 24%라 여유가 있는 것 같지만, CPU 0은 꽉 찼고 나머지는 놉니다. **한 코어만 100%이고 `wait`가 큰 스레드가 있으면 배치 문제**입니다. 한 코어만 바쁜데 `wait`가 작으면 lock 하나를 돌아가며 쥐거나 일이 처음부터 하나뿐인 경우입니다.

여기부터 나오는 Linux 측정은 모두 M2 Pro 위 QEMU(HVF)의 Debian 13 arm64 가상 머신에서 얻었습니다. vCPU 4개, 커널 6.12.116, gcc 14.2.0이고 표의 값은 5회 중앙값입니다. 호스트에 다른 작업이 많았고(load average 약 20) 측정 프로그램의 소스가 남아 있지 않아 다시 잴 수 없습니다. 크기를 다른 보드에 옮기지 말고 방향만 읽습니다.

## CPU Affinity

affinity는 스레드가 실행될 수 있는 CPU의 집합입니다. 기본값은 모든 CPU입니다. 명령으로는 `taskset`을 씁니다.

```bash
taskset -c 0,1 ./prog        # run only on CPU 0 and 1
taskset -p 1234              # show the mask of PID 1234
taskset -p 0xF 1234          # allow CPU 0-3
```

프로그램 안에서는 `sched_setaffinity()`로 같은 일을 합니다.

```c
#define _GNU_SOURCE
#include <sched.h>
#include <stdio.h>

int pin_to_cpu0(void)
{
    cpu_set_t set;
    CPU_ZERO(&set);
    CPU_SET(0, &set);
    if (sched_setaffinity(0, sizeof set, &set) < 0) {   /* 0: the calling thread */
        perror("sched_setaffinity");
        return -1;
    }
    return 0;
}
```

고정은 양쪽으로 작용합니다. 다른 CPU로 옮겨 다니지 않아 cache를 다시 채우는 일이 없어집니다. 대신 **그 CPU가 바쁘면 다른 CPU가 놀아도 기다립니다.** 앞의 `mpstat`이 그 모습입니다. 그래서 `wait`가 큰 스레드를 보면 먼저 `taskset -p`로 mask가 좁게 걸려 있지 않은지 확인합니다. 부모 프로세스에서 물려받은 경우도 있습니다.

### 커널이 스레드를 옮기는 기준

고정하지 않은 스레드는 커널이 옮깁니다. 바쁜 CPU의 대기열에 있는 스레드를 한가한 CPU가 끌어오는 일을 load balancing이라고 합니다. 커널은 CPU를 묶음(sched domain)으로 나누고, 묶음 안에서 가장 바쁜 그룹의 가장 바쁜 대기열을 찾습니다. v6.12에서 이 일을 하는 함수는 `sched_balance_rq()`입니다([sched-domains](https://github.com/torvalds/linux/blob/v6.12/Documentation/scheduler/sched-domains.rst)). 보통 스레드의 스케줄러는 6.6부터 CFS(Completely Fair Scheduler)에서 EEVDF(Earliest Eligible Virtual Deadline First)로 바뀌기 시작했습니다. 둘 다 **한 CPU 안에서** 누가 다음인지를 정하고, 어느 CPU인지는 load balancing이 정합니다.

방금까지 돌던 스레드는 cache에 자기 데이터가 있으므로 잘 옮기지 않습니다. v6.12의 [`task_hot()`](https://github.com/torvalds/linux/blob/v6.12/kernel/sched/fair.c#L9260)은 CPU에서 내려온 지 0.5 ms(`sysctl_sched_migration_cost`의 기본값)가 안 된 스레드를 그렇게 봅니다. 시스템의 값은 `/sys/kernel/debug/sched/migration_cost_ns`에 있습니다.

### RT 스레드가 CPU를 쥐고 있을 때

affinity가 넓은데도 `wait`가 크면 같은 CPU에서 누가 먼저 실행되는지 봅니다. 순서는 scheduling class가 정합니다([`sched(7)`](https://man7.org/linux/man-pages/man7/sched.7.html)).

| class | 실행되는 방식 |
|---|---|
| `SCHED_DEADLINE` | 정해 준 주기와 실행 시간에 맞춰 가장 먼저 |
| `SCHED_FIFO` | 잠들거나, 스스로 양보하거나, 더 높은 우선순위가 올 때까지 계속 |
| `SCHED_RR` | FIFO와 같지만 같은 우선순위끼리는 시간을 나눔 |
| `SCHED_OTHER` | 보통 스레드. 위 셋이 쉬는 동안 |
| `SCHED_IDLE` | 가장 나중 |

`SCHED_FIFO` 스레드가 무한 loop에 빠지면 같은 CPU의 보통 스레드는 어떻게 될까요? CPU 1에 보통 스레드와 FIFO 스레드를 하나씩 두고 3초 동안 돌려, 보통 스레드가 받은 시간을 쟀습니다. 세 번의 중앙값과 범위입니다.

| `sched_rt_runtime_us` | 보통 스레드가 3초 동안 받은 시간 |
|---|---:|
| 950000(기본) | 165.91 ms (161.89~182.50) |
| -1(제한 없음) | 161.91 ms (161.89~165.89) |

`sched(7)`은 기본 설정이 5%를 남긴다고 적지만, 제한을 꺼도 결과가 같았습니다. v6.12에는 CPU마다 보통 스레드를 위해 1초에 50 ms를 떼어 두는 장치(fair server)가 따로 있기 때문입니다([`dl_server_start()`](https://github.com/torvalds/linux/blob/v6.12/kernel/sched/deadline.c#L1627)). 굶지는 않지만 1초에 50 ms 남짓뿐입니다. 이 정도면 그 CPU에 묶인 로그나 통신 스레드는 사실상 멈춘 것처럼 보입니다. RT 스레드에는 반드시 잠드는 곳을 둡니다.

> ⚠️ 코어가 하나인 보드나 원격으로만 접속한 보드에서는 이 실험을 하지 않습니다. 셸과 네트워크까지 CPU를 거의 받지 못해 끝낼 방법이 없을 수 있습니다.

이런 실험을 할 때는 `timeout`을 맨 앞에 둡니다. `timeout`까지 FIFO로 만들어 같은 CPU에 넣었더니, 시간이 지나도 무한 loop를 끝내지 못했습니다.

```bash
# Good: timeout stays an ordinary process and can run on another CPU
# timeout 3 chrt -f 50 taskset -c 1 ./spin
# 회피: timeout inherits FIFO 50 and CPU 1, so it may never get to run
# chrt -f 50 taskset -c 1 timeout 3 ./spin
```

## Migration Cost

스레드가 CPU를 옮기면 새 CPU의 cache에는 그 스레드의 데이터가 없습니다. 얼마나 손해인지 스레드 하나로 쟀습니다. 정해진 크기의 배열을 한 번 읽는 일을 2,000번 반복하면서, 한쪽은 CPU 1에 머물고 다른 쪽은 매번 CPU 1과 2를 오갔습니다. 옮기는 호출의 시간은 뺐습니다.

| 배열 크기 | 머무름(ns) | 옮겨 다님(ns) | 차이(ns) | 비율 |
|---:|---:|---:|---:|---:|
| 64 KB | 358 | 1,054 | 696 | 2.94 |
| 512 KB | 5,139 | 8,479 | 3,340 | 1.65 |
| 2 MB | 22,265 | 37,455 | 15,190 | 1.68 |
| 8 MB | 102,868 | 149,599 | 46,731 | 1.45 |

옮길 때 드는 비용은 정해진 값이 아니라 **cache에 쌓아 둔 데이터가 많을수록 큽니다.** 64 KB에서는 약 0.7 µs, 8 MB에서는 약 47 µs였습니다. 문제가 되는지는 횟수를 곱해 봅니다. 2 MB를 쓰는 스레드가 초당 100번 옮기면 15 µs × 100 = 1.5 ms, 곧 0.15%라 고칠 이유가 없습니다. 초당 10,000번이면 15%입니다(계산값).

횟수는 `/proc/<pid>/sched`의 `se.nr_migrations`를 두 번 읽어 뺍니다. 함께 나오는 `wait_sum`까지 보려면 통계를 켭니다. 약간의 부담이 있으므로 다 보면 끕니다.

```bash
echo 1 | sudo tee /proc/sys/kernel/sched_schedstats
grep -E 'nr_migrations|wait_sum|nr_involuntary' /proc/1234/sched
echo 0 | sudo tee /proc/sys/kernel/sched_schedstats
```

위 프로그램의 512 KB 판을 1초 돌린 뒤의 값입니다.

| 항목 | 머무름 | 옮겨 다님 |
|---|---:|---:|
| `se.nr_migrations` | 1 | 19,807 |
| `nr_involuntary_switches` | 5 | 19,807 |
| `wait_sum`(ms) | 0.18 | 96.30 |

옮겨 다닌 쪽은 대기열에서도 96 ms를 기다렸습니다. 이렇게 횟수가 크게 나오고 위 계산으로도 비용이 크면 그 스레드만 고정합니다.

### 다른 CPU의 스레드를 깨우는 비용

두 스레드가 데이터를 주고받으면 옮기지 않아도 비용이 듭니다. 다른 CPU에서 잠든 스레드를 깨우려면 그 CPU에 인터럽트를 보냅니다. 이것이 IPI(Inter-Processor Interrupt)입니다. 두 프로세스가 pipe로 1바이트를 10만 번 주고받은 왕복 시간입니다.

| 배치 | 왕복 1회 |
|---|---:|
| 같은 CPU | 1.86 µs |
| 다른 CPU | 66.38 µs |

66 µs는 가상 CPU가 잠들었다 깨는 시간까지 들어 있으므로 실제 칩의 IPI 비용으로 읽지 않습니다. 보드에서 확인할 것은 두 배치의 차이와 IPI 횟수입니다. 횟수는 `/proc/interrupts`에 있습니다. 다른 CPU 왕복 10만 번 전후의 값입니다.

```text
IPI0:      1957      22050      22033       1934       Rescheduling interrupts
IPI1:   1966323    1963379    1490428    1839900       Function call interrupts
...
IPI0:      1958      22051      22035       1935       Rescheduling interrupts
IPI1:   2065071    2063398    1490725    1839919       Function call interrupts
```

깨우기는 이름과 달리 `Rescheduling`이 아니라 `Function call` 줄에 잡혔습니다. CPU 0과 1에서 각각 98,748번, 100,019번 늘었습니다. v6.12는 두 CPU가 cache를 나눠 쓰지 않거나 상대 CPU가 놀고 있으면 깨울 스레드를 상대 CPU의 목록에 넣고([`__ttwu_queue_wakelist()`](https://github.com/torvalds/linux/blob/v6.12/kernel/sched/core.c#L3821)) arm64에서는 `IPI_CALL_FUNC`를 보내기 때문입니다. 작은 메시지를 자주 주고받는 두 스레드는 같은 CPU에 두거나, 여러 개를 모아 한 번에 깨우는 쪽을 먼저 봅니다.

## 어느 코어에 둘까

고정하기로 했다면 코어가 모두 같은지부터 확인합니다. `lscpu --extended`가 CPU마다 `NODE`, `CORE`, 공유하는 cache 번호를 보여 줍니다.

- **`CORE` 번호가 같은 CPU 둘**은 한 코어의 하드웨어 스레드(SMT, Simultaneous Multithreading)입니다. 계산이 무거운 두 스레드를 나란히 두지 않습니다.
- **L2 번호가 같은 CPU들**은 cache를 나눠 씁니다. 데이터를 주고받는 스레드는 여기에, 서로 cache를 밀어내는 스레드는 떨어뜨려 둡니다.
- **코어의 성능이 다르면**(big.LITTLE) 고정하지 않는 편이 나을 때가 많습니다. EAS(Energy Aware Scheduling)가 스레드마다 에너지를 덜 쓰는 CPU를 고르는데, 고정하면 고를 수 없습니다. 모든 코어가 같은 시스템에서는 EAS가 동작하지 않습니다([sched-energy](https://github.com/torvalds/linux/blob/v6.12/Documentation/scheduler/sched-energy.rst)).
- **`NODE`가 둘 이상이면**(NUMA, Non-Uniform Memory Access) 메모리도 함께 정합니다. 기본 정책은 메모리를 할당하는 CPU의 node에 놓는 것이라, 초기화 스레드 하나가 큰 버퍼를 먼저 채우면 전부 그쪽에 놓입니다([정책 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/admin-guide/mm/numa_memory_policy.rst)). `numactl --cpunodebind=0 --membind=0 ./prog`로 함께 묶습니다. `mbind()`와 놓인 자리를 확인하는 법은 [Modern Recipes 8-06](/blog/embedded/modern-recipes/part8-06-numa)에 있습니다.

가상 머신의 `lscpu`는 QEMU가 만들어 준 구성입니다. 앞의 가상 머신은 네 CPU의 L2 번호가 모두 0이었습니다. 배치는 실제 보드에서 확인하고 정합니다.

### 코어를 비워 두기

RT 스레드를 CPU 2에 고정해도 **다른 스레드가 CPU 2에 오는 것은 막지 못합니다.** 고정은 그 스레드의 mask일 뿐입니다. 비워 두려면 격리가 필요합니다. 예전에는 커널 명령행의 `isolcpus=2,3`을 썼는데, v6.12 문서는 이것을 deprecated로 적고 cpuset을 권합니다([kernel-parameters](https://github.com/torvalds/linux/blob/v6.12/Documentation/admin-guide/kernel-parameters.txt)). `isolcpus`는 부팅 뒤에 되돌릴 수 없고, cpuset은 실행 중에 바꿀 수 있습니다.

아래는 [cgroup v2 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/admin-guide/cgroup-v2.rst)의 규칙에 따라 쓴 순서이고, 같은 가상 머신에서 실행해 `isolated`가 나오는 것을 확인했습니다. root로 실행합니다.

```bash
cd /sys/fs/cgroup
echo +cpuset > cgroup.subtree_control
mkdir rt
echo 2-3 > rt/cpuset.cpus
echo isolated > rt/cpuset.cpus.partition
cat rt/cpuset.cpus.partition       # must print "isolated", not "isolated invalid (...)"
echo 1234 > rt/cgroup.procs        # move the RT process in
```

마지막 줄까지 하고 나서도 두 가지가 남습니다. `isolated`에서는 load balancing이 꺼지므로 CPU 2와 3 가운데 어디서 돌지 스레드마다 고정해야 합니다. 인터럽트도 따로 옮겨야 합니다([Modern Recipes 7-13](/blog/embedded/modern-recipes/part7-13-irq-affinity)). 되돌릴 때는 `echo 1234 > cgroup.procs`로 프로세스를 밖으로 옮긴 뒤 `echo member > rt/cpuset.cpus.partition`을 실행합니다.

## 코어를 더 늘릴까

배치와 lock을 고친 뒤에도 더 큰 칩이 필요한지는 곡선으로 정합니다. [1-07](/blog/embedded/performance-engineering/part1-07-modeling#코어를-늘릴수록-느려질-때-usl)의 두 식을 씁니다.

$$\text{Amdahl:} \quad S(N) = \frac{1}{s + \frac{1 - s}{N}}$$

$$\text{USL:} \quad S(N) = \frac{N}{1 + \alpha(N - 1) + \beta N(N - 1)}$$

$s$는 한 번에 하나만 할 수 있는 일의 비율입니다. USL(Universal Scalability Law)의 $\alpha$는 기다리는 비용, $\beta$는 코어끼리 데이터를 맞추는 비용입니다. $\alpha=0.1$, $\beta=0.01$이면 $S(4)=2.82$, $S(8)=3.54$, $S(16)=3.27$, $S(32)=2.28$입니다(식에 값을 대입한 계산). 약 9.5개에서 가장 빠르고 그 뒤로는 코어를 더할수록 느려집니다.

**적은 점으로 맞춘 식을 멀리까지 믿지 않습니다.** 앞의 `lock`을 스레드 4개까지만 재고 USL에 맞춰 보겠습니다.

```text
$ python3 usl.py 2:1.98 3:2.88 4:2.81
alpha = -0.219, beta = 0.0886
peak near 3.7 cores
   1 cores: 1.00x
   2 cores: 2.09x
   4 cores: 2.84x
   8 cores: 1.81x
  12 cores: 1.17x
  16 cores: 0.84x
```

8개에서 1.81배로 떨어진다고 하지만 실제로는 2.78배였습니다. 잠들며 기다리는 lock은 평평해질 뿐 떨어지지 않았는데, 식이 그 모양을 $\beta$로 흉내 낸 것입니다. 기다리는 비용인 $\alpha$가 음수로 나온 것이 틀렸다는 신호입니다. 순서는 이렇습니다.

1. 지금 있는 코어 수까지 모두 재서 곡선을 그립니다.
2. 바쁜 코어 수로 원인을 정합니다. 원인을 모르는 채 맞춘 식은 고칠 곳을 알려 주지 않습니다.
3. lock이면 쥔 비율로 천장을 계산합니다. 30%면 3.3배이므로 이미 2.8배인 프로그램에 코어를 더할 이유가 없습니다.
4. 곡선이 내려가면 코어를 더하지 말고 공유하는 변수를 나눕니다.

## RTOS에서는

MCU의 SMP 커널에는 `mpstat`이 없지만 물음은 같습니다. 태스크(RTOS의 스레드)마다 실행 시간을 재고, 고정한 코어가 바쁜데 다른 코어가 노는지 봅니다.

| | FreeRTOS V11 | Zephyr v3.7.0 |
|---|---|---|
| 고정 | `configUSE_CORE_AFFINITY`를 켜고 `xTaskCreateAffinitySet()` | `CONFIG_SCHED_CPU_MASK`를 켜고 `k_thread_cpu_pin()` |
| 조심할 점 | 만든 뒤 `vTaskCoreAffinitySet()`을 부르면 그 사이 다른 core가 먼저 실행할 수 있음 | 실행 가능한 스레드에 부르면 `-EINVAL`. `K_FOREVER`로 만들어 고정한 뒤 시작 |
| 조건 | SMP를 지원하는 포트 | `CONFIG_SCHED_DUMB` |

고정하면 빈 코어가 도와주지 못하는 것도 같습니다. 두 core에서 돌린 결과와 지원하는 포트 목록은 [Practical RTOS 4-07](/blog/embedded/rtos/practical-internals/part4-07-smp-rtos)에 있습니다.

## 고르는 순서

위에서부터 확인하고, 하나를 고칠 때마다 1번으로 돌아갑니다.

| 순서 | 확인 | 결과에 따라 |
|---:|---|---|
| 1 | 스레드 수를 바꿔 가며 처리량과 바쁜 코어 수 | 둘 다 스레드 수만큼 늘면 끝 |
| 2 | 모두 바쁜데 처리량이 안 늘어남 | spinlock, 공유 line, 메모리 대역폭, 코어 이동 횟수 |
| 3 | 바쁜 코어가 적고 `sleep`이 큼 | `State`가 `R`이면 4번으로. 아니면 lock과 I/O이고, 코어를 더해도 소용없음 |
| 4 | 바쁜 코어가 적고 `wait`가 큼 | `taskset -p`로 mask, 같은 CPU의 RT 스레드, 스레드 수가 코어 수보다 많은지 |
| 5 | 옮긴 횟수 × 한 번의 비용이 1%를 넘음 | 그 스레드만 고정 |
| 6 | RT 스레드의 지연이 가끔 튐 | 격리한 코어에 두고 인터럽트도 옮김 |

5번의 1%는 정해진 기준이 아니라 예로 든 값입니다. 마감 시간이 있으면 평균 대신 한 번의 최대 비용으로 정합니다.

모든 스레드를 고정하는 것으로 시작하지 않습니다. 고정은 커널이 빈 코어로 옮겨 줄 기회를 없애므로, 재 보고 이득이 있는 스레드에만 겁니다.

## smploss.c

처음 표를 만든 프로그램입니다. Linux에서는 모든 스레드를 CPU 0에 묶는 `pile`도 쓸 수 있습니다. 처음의 표는 macOS에서, `pile`과 스레드별 시간은 Linux 가상 머신에서 쟀습니다.

<details>
<summary>전체 코드와 실행 방법</summary>

```c
/* smploss.c -- the same work, made to scale badly in three different ways.
 * usage: smploss free|lock|share|pile threads [rounds]
 *   free   threads share nothing
 *   lock   30 % of each round is done while holding one mutex
 *   share  every step also adds to one shared atomic counter
 *   pile   like free, but every thread is pinned to CPU 0 (Linux only) */
#define _GNU_SOURCE
#include <pthread.h>
#include <sched.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/resource.h>
#include <time.h>

enum { STEPS = 100000 };
static int rounds = 500;                         /* per thread: 50 million steps */

static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
static atomic_long shared;
static atomic_int go;
static const char *mode;

static double seconds(clockid_t clock)
{
    struct timespec t;
    clock_gettime(clock, &t);
    return t.tv_sec + t.tv_nsec / 1e9;
}

static unsigned long work(unsigned long x, int steps, int count_each)
{
    for (int i = 0; i < steps; i++) {
        x ^= x << 13; x ^= x >> 7; x ^= x << 17;  /* xorshift: CPU only, no memory */
        if (count_each) atomic_fetch_add_explicit(&shared, 1, memory_order_relaxed);
    }
    return x;
}

static void *run(void *arg)
{
    unsigned long x = (unsigned long)(size_t)arg + 1;
#ifdef __linux__
    if (!strcmp(mode, "pile")) {
        cpu_set_t set;
        CPU_ZERO(&set);
        CPU_SET(0, &set);
        if (pthread_setaffinity_np(pthread_self(), sizeof set, &set)) exit(1);
    }
#endif
    while (!atomic_load(&go)) sched_yield();
    for (int r = 0; r < rounds; r++) {
        if (!strcmp(mode, "lock")) {
            pthread_mutex_lock(&lock);
            x = work(x, STEPS * 3 / 10, 0);
            pthread_mutex_unlock(&lock);
            x = work(x, STEPS * 7 / 10, 0);
        } else {
            x = work(x, STEPS, !strcmp(mode, "share"));
        }
    }
    return (void *)(size_t)x;                    /* keep the result alive */
}

int main(int argc, char **argv)
{
    int n = argc >= 3 ? atoi(argv[2]) : 0;
    if (argc >= 4) rounds = atoi(argv[3]);
    if (n < 1 || n > 64 || rounds < 1) return 1;
    mode = argv[1];
    if (strcmp(mode, "free") && strcmp(mode, "lock") && strcmp(mode, "share")
#ifdef __linux__
        && strcmp(mode, "pile")
#endif
    ) return 1;

    pthread_t t[64];
    for (int i = 0; i < n; i++)
        if (pthread_create(&t[i], NULL, run, (void *)(size_t)i)) return 1;
    double wall = seconds(CLOCK_MONOTONIC), cpu = seconds(CLOCK_PROCESS_CPUTIME_ID);
    atomic_store(&go, 1);
    for (int i = 0; i < n; i++) pthread_join(t[i], NULL);
    wall = seconds(CLOCK_MONOTONIC) - wall;
    cpu = seconds(CLOCK_PROCESS_CPUTIME_ID) - cpu;

    printf("%-5s threads=%-2d %7.0f Msteps/s  busy %4.1f of %d\n", mode, n,
           (double)n * rounds * STEPS / wall / 1e6, cpu / wall, n);
    return 0;
}
```

```bash
cc -O2 -Wall -Wextra -pthread smploss.c -o smploss
for m in free lock share; do
    for n in 1 2 3 4 6 8; do ./smploss "$m" "$n"; done
done
```

</details>

USL의 두 값을 구하는 스크립트입니다. `코어 수:배율`을 인자로 줍니다.

<details>
<summary>usl.py</summary>

```python
# usl.py -- fit the USL to measured speedups, then ask it where more cores stop helping
import math
import sys

points = [tuple(map(float, arg.split(":"))) for arg in sys.argv[1:]]     # cores:speedup

# n / speedup - 1 = alpha * (n - 1) + beta * n * (n - 1): linear, so solve least squares
rows = [(n - 1, n * (n - 1), n / s - 1) for n, s in points if n > 1]
aa = sum(a * a for a, b, y in rows)
ab = sum(a * b for a, b, y in rows)
bb = sum(b * b for a, b, y in rows)
ay = sum(a * y for a, b, y in rows)
by = sum(b * y for a, b, y in rows)
det = aa * bb - ab * ab
alpha, beta = (ay * bb - by * ab) / det, (aa * by - ab * ay) / det
print(f"alpha = {alpha:.3f}, beta = {beta:.4f}")
if alpha < 1 and beta > 0:
    print(f"peak near {math.sqrt((1 - alpha) / beta):.1f} cores")
for n in (1, 2, 4, 8, 12, 16):
    print(f"  {n:2d} cores: {n / (1 + alpha * (n - 1) + beta * n * (n - 1)):.2f}x")
```

</details>

## 정리

- 처리량이 안 늘면 바쁜 코어 수부터 셉니다. `lock`은 여덟 가운데 3.0개, `share`는 7.9개가 바빴습니다.
- Linux에서는 `schedstat`의 대기 시간으로 잠든 스레드와 CPU를 못 받은 스레드를 가릅니다.
- `mpstat`의 `all`은 믿지 않습니다. 24%인데 한 코어는 100%일 수 있습니다.
- 옮기는 비용은 cache에 둔 데이터와 함께 커집니다. 횟수를 곱해 보고 고정할지 정합니다.
- 고정은 다른 스레드를 막아 주지 않습니다. 비워 두려면 cpuset으로 격리하고 인터럽트도 옮깁니다.
- 몇 점으로 맞춘 USL은 천장을 틀리게 알려 줄 수 있습니다. 있는 코어까지는 직접 잽니다.

## 다음 글

다음 파트는 **Tooling and Profiling**입니다. 바쁜 코어가 어느 함수에서 시간을 쓰는지 perf로 찾는 [5-01](/blog/embedded/performance-engineering/part5-01-perf-basics)부터 시작합니다.

## 관련 항목

- [4-03: Lock Contention 분석](/blog/embedded/performance-engineering/part4-03-lock-contention) — 바쁜 코어가 적고 스레드가 잠들어 있을 때
- [4-09: Cache Coherency](/blog/embedded/performance-engineering/part4-09-cache-coherency) — 모두 바쁜데 느려질 때 어떤 접근이 line을 옮기는지
- [4-02: False Sharing 진단](/blog/embedded/performance-engineering/part4-02-false-sharing) — 다른 변수인데도 서로 느려지게 할 때
- [Practical RTOS Internals 4-07: SMP RTOS](/blog/embedded/rtos/practical-internals/part4-07-smp-rtos) — FreeRTOS와 Zephyr가 task를 core에 나누는 방법
