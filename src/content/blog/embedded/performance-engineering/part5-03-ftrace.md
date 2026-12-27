---
title: "ftrace 활용 — function·function_graph·latency tracer"
slug: "embedded/performance-engineering/part5-03-ftrace"
date: 2026-04-27T09:02:00
description: "ftrace를 켜면 재려던 시스템이 느려지고, 버퍼가 넘치면 기록이 사라집니다. 시스템 호출 하나가 1.4배에서 12.5배까지 느려진 측정으로 켤 범위를 정하고, function_graph의 시간과 latency tracer를 읽는 법을 봅니다."
series: "Embedded Performance Engineering"
seriesOrder: 42
tags: [ftrace, function-tracer, latency-tracer, trace-cmd]
topics: ["embedded"]
---

## 한 줄 요약

> **"ftrace는 켠 만큼 느려지고, 넘친 만큼 잃어버립니다."** 그래서 범위를 먼저 좁히고, 잃은 기록이 없는지 확인한 뒤에 시간을 읽습니다.

## 어떤 문제를 푸는가

[5-02](/blog/embedded/performance-engineering/part5-02-perf-advanced)의 perf 표본은 일정한 간격으로 찍는 사진입니다. 몇 마이크로초짜리 호출은 사진 사이에 빠집니다. ftrace는 사진 대신 **출입 기록부**입니다. 켜 둔 커널 함수를 지나갈 때마다 한 줄씩 적으므로 짧은 호출도 남습니다.

대신 적는 데 시간이 듭니다. "이 함수가 느린가"를 물었는데 기록하느라 느려진 시간을 읽고 있을 수 있습니다. 이 글은 그 비용을 재고, 얼마나 켜도 되는지 정합니다.

파일에 값을 쓰는 기본 조작은 [Kernel Debugging의 ftrace 편](/blog/tools/debugging/kernel/chapter03-ftrace-tracepoints)에서 차근차근 다룹니다. 여기서는 필요한 것만 짚습니다.

- 모든 조작은 `/sys/kernel/tracing` 아래의 파일에 쓰는 일입니다.
- `current_tracer`에 기록 방식을 고릅니다. `function`은 함수에 들어간 사실을, `function_graph`는 나온 시각까지 적어 걸린 시간을 보여 줍니다.
- `set_ftrace_filter`에 함수 이름을 쓰면 그 함수만 기록합니다.
- `tracing_on`에 1을 쓰면 버퍼에 적고, 0을 쓰면 적기를 멈춥니다. 함수에 걸린 계측은 그대로라 **비용은 남습니다.** 비용까지 없애려면 `current_tracer`를 `nop`으로 돌립니다.

이 글의 측정은 Apple M2 Pro 위 QEMU 11.1.3 가상 머신(8 vCPU), Debian 13 arm64, 커널 `6.12.116+deb13-arm64`에서 했습니다. 보드에서는 값이 다르므로 배수와 재는 방법을 가져갑니다.

## 켠 만큼 느려진다

`perf bench syscall basic`은 `getppid`를 100만 번 부르는 프로그램입니다. `getppid`는 부모 프로세스 번호만 돌려주는, 하는 일이 거의 없는 시스템 호출입니다. 그래서 계측 비용이 잘 드러납니다. 상태마다 7번 돌린 중앙값입니다.

| ftrace 상태 | 호출 한 번 (µs) | 꺼짐 대비 | 늘어난 시간 (µs, 계산) |
|---|---:|---:|---:|
| 꺼짐 (`nop`) | 0.1156 | 1.0× | — |
| `function`, 지나지 않는 함수 하나(`vfs_read`) | 0.1145 | 1.0× | 0 |
| `function`, 지나는 함수 하나(`__arm64_sys_getppid`) | 0.1656 | 1.4× | 0.05 |
| 시스템 호출의 시작과 끝 이벤트(`raw_syscalls`) | 0.2210 | 1.9× | 0.11 |
| `function`, 필터 없음 | 0.4534 | 3.9× | 0.34 |
| `function_graph`, 필터 없음 | 1.4437 | 12.5× | 1.33 |

세 가지가 보입니다.

- **지나지 않는 함수는 켜도 공짜입니다.** 커널은 함수 첫머리에 아무 일도 하지 않는 명령(nop)을 비워 두었다가, 켠 함수만 기록 코드로 이어지게 바꿉니다. 켜지 않은 함수에는 nop만 남습니다.
- **비용은 지나간 횟수에 붙습니다.** 필터가 없으면 `getppid` 하나가 지나는 여러 함수에 모두 붙습니다.
- **`function_graph`가 가장 비쌉니다.** 들어갈 때와 나올 때 모두 적습니다. 7번의 값도 1.23~2.24 µs로 넓게 흩어졌습니다.

### 내 경우에 얼마가 될지 어림하기

배수는 원래 짧은 호출일수록 커집니다. 12.5배에 겁먹기보다 **지나가는 횟수**로 어림합니다.

```text
늘어나는 CPU 시간 ≈ 초당 지나가는 횟수 × 한 번 기록하는 비용
```

`function`으로 함수 하나를 기록하는 데 위 측정처럼 0.05 µs가 든다고 하면 이렇게 됩니다. 계산한 값입니다. `function_graph`는 더 비쌉니다. 필터가 없을 때 늘어난 시간이 `function`의 약 4배(1.33 대 0.34 µs)였습니다. 함수 하나만 켠 `function_graph`는 재지 않았습니다.

| 켠 함수가 지나가는 횟수 | 초당 늘어나는 시간 | CPU 하나의 몫 |
|---|---:|---:|
| 초당 1,000번 (주기 1 ms 타이머) | 0.05 ms | 0.005% |
| 초당 10만 번 | 5 ms | 0.5% |
| 초당 100만 번 | 50 ms | 5% |

드라이버의 인터럽트 함수 하나는 부담 없이 켤 수 있고, 메모리 할당이나 잠금 함수처럼 어디서나 불리는 것은 하나만 켜도 표의 아래쪽 줄에 가까워집니다. 그런 함수는 초당 몇 번 불리는지부터 셉니다. 0.05 µs는 이 PC의 값입니다. 느린 보드에서는 더 크므로 같은 방법으로 먼저 재 봅니다.

```bash title="ftcost.sh"
# ftcost.sh - run as root: bash ftcost.sh
T=${T:-/sys/kernel/tracing}
die() { echo "$*" >&2; exit 1; }
off() { echo nop > $T/current_tracer; echo 0 > $T/events/raw_syscalls/enable; echo > $T/set_ftrace_filter; }
row() {                                        # median of 7 runs
  m=$(for i in 1 2 3 4 5 6 7; do perf bench syscall basic -l 1000000 2>&1; done |
    awk '/usecs\/op/ {print $1}' | sort -n | sed -n 4p)
  [ -n "$m" ] || die "perf bench gave no result"
  echo "$1: $m"
}

[ -w $T/current_tracer ] || die "cannot write to $T: run as root"
trap off EXIT; trap 'exit 130' INT TERM        # leave nothing on, even after Ctrl-C
off; echo 1 > $T/tracing_on
row off
for f in vfs_read __arm64_sys_getppid; do      # x86: __x64_sys_getppid
  echo $f > $T/set_ftrace_filter || die "no such function: $f"   # an empty filter means all
  echo function > $T/current_tracer || die "no function tracer"
  row "function $f"; off
done
echo 1 > $T/events/raw_syscalls/enable || die "no raw_syscalls events"
row raw_syscalls; off
for t in function function_graph; do
  echo $t > $T/current_tracer || die "no $t tracer"
  row "$t, no filter"; off
done
```

필터에 없는 함수 이름을 쓰면 쓰기가 실패하고 **필터는 빈 채로** 남습니다. 빈 필터는 "전부"라는 뜻이라, 확인하지 않으면 모든 함수를 켠 값을 함수 하나의 값으로 읽게 됩니다. 그래서 실패하면 바로 멈춥니다. 도중에 끊어도 추적은 꺼집니다.

위 표의 조건을 다시 만들 수 있게 정리한 스크립트입니다. 표를 얻은 뒤에 정리했고, 이 형태로는 흉내 낸 파일로만 시험했을 뿐 가상 머신에서 다시 돌리지 않았습니다.

## 자세히 볼수록 시간은 부풀려진다

`function_graph`는 함수마다 걸린 시간을 보여 줍니다. 파일을 여는 `do_sys_openat2`를 3단계 깊이까지 기록한 결과에서 몇 줄만 옮깁니다. 프로세스 이름(`cat-15175`)은 `funcgraph-proc` 옵션을 켜서 나온 것입니다.

```text
 3)   cat-15175    |               |  do_sys_openat2() {
...
 3)   cat-15175    |               |    do_filp_open() {
 3)   cat-15175    |   5.625 us    |      path_openat();
 3)   cat-15175    |   5.791 us    |    }
...
 3)   cat-15175    |   8.583 us    |  }
```

전체 8.583 µs 가운데 5.791 µs가 경로를 찾는 `do_filp_open`이었습니다. 그런데 시간은 "나온 시각 빼기 들어간 시각"입니다. 두 가지가 섞여 있습니다.

첫째, **잠들어 있던 시간**입니다. 디스크나 잠금을 기다리느라 CPU를 내준 동안도 그대로 셉니다. 기다린 시간을 계산이 느린 것으로 읽기 쉽습니다. CPU를 쓴 시간만 보려면 `echo 0 > options/sleep-time`을 합니다. 기본값은 1입니다. 두 값의 차이가 크면 느린 것이 아니라 기다린 것입니다.

둘째, **안쪽 함수를 기록한 시간**입니다. 안쪽을 자세히 켤수록 바깥 함수의 숫자가 커집니다. 앞의 표에서 필터 없는 `function_graph`가 0.12 µs짜리 호출을 1.44 µs로 만든 것이 그 예입니다.

그래서 두 번에 나눠 봅니다.

1. **시간은 그 함수 하나만 켜고 잽니다.** `set_ftrace_filter`에 이름을 넣으면 안쪽 함수는 nop으로 남아 비용이 없습니다.
2. **구조는 펼쳐서 봅니다.** 필터를 풀고 `set_graph_function`에 이름을 넣은 뒤 `max_graph_depth`로 깊이를 늘립니다. 이때의 숫자는 어느 쪽이 큰지 비교하는 데만 씁니다.

`max_graph_depth`를 1로 하는 것은 1번을 대신하지 못합니다. 안쪽 함수가 화면에서 사라질 뿐, 지나갈 때마다 적을지 말지를 검사하는 비용은 남습니다.

```bash
cd /sys/kernel/tracing
echo 0 > tracing_on
echo nop > current_tracer; echo > set_ftrace_filter
echo > set_graph_function; echo 0 > max_graph_depth

# step 1: the time of this function alone
echo do_sys_openat2 > set_ftrace_filter
echo function_graph > current_tracer
echo 1 > options/funcgraph-proc
echo 1 > tracing_on; cat /etc/hostname > /dev/null; echo 0 > tracing_on
cat trace

# step 2: what is inside
echo > set_ftrace_filter
echo do_sys_openat2 > set_graph_function
echo 3 > max_graph_depth
echo > trace
echo 1 > tracing_on; cat /etc/hostname > /dev/null; echo 0 > tracing_on
cat trace
```

위의 출력은 2단계 설정으로 얻은 것입니다. 1단계는 커널 문서와 소스를 보고 적은 것이고, 가상 머신에서 돌리지 않았습니다.

한 번만 보고 판단하지 않습니다. 깊이 1로 `cat` 한 번 동안 지나간 `do_sys_openat2`를 모아 보니 33번이 6.7 µs에서 77.6 µs까지 퍼져 있었습니다. 다른 프로세스가 연 파일도 섞인 값입니다.

시간 앞에 붙는 기호는 크기를 알려 줍니다. `+`는 10 µs, `!`는 100 µs, `#`는 1 ms, `*`는 10 ms, `@`는 100 ms, `$`는 1초를 넘었다는 뜻입니다. 긴 기록에서는 `grep -E '[)|] [!#*@$] ' trace`로 100 µs를 넘은 것부터 찾습니다.

## 기록은 조용히 사라진다

기록은 CPU마다 있는 고정 크기 버퍼에 쌓입니다. 가득 차면 **오래된 것부터 덮어씁니다.** 오류는 나지 않습니다.

두 프로세스가 파이프로 메시지를 2만 번 주고받는 `perf bench sched pipe -l 20000`을 필터 없는 `function`으로 기록해 봤습니다.

| 항목 | 개수 |
|---|---:|
| 버퍼에 남은 기록 | 163,385 |
| 덮어써서 사라진 기록 | 12,728,245 |

약 99%가 사라졌습니다. 남은 것은 마지막 순간뿐이므로, 여기서 "이 함수는 몇 번 불렸나"를 세면 틀립니다. 반대로 거의 쉬는 시스템에서 0.1초 켰을 때는 27,999개가 쌓이고 하나도 사라지지 않았습니다. 같은 설정이라도 **얼마나 바쁜지**가 정합니다.

기록을 읽기 전에 사라진 것이 있는지 봅니다. 0이 아니면 횟수를 세지 않습니다.

```bash
grep -H overrun /sys/kernel/tracing/per_cpu/cpu*/stats
```

버퍼 크기는 `buffer_size_kb`로 정하고, **CPU 하나당** 값입니다. 이 커널의 기본값은 1,408 KB이고 8개 CPU를 합치면 11 MB쯤입니다. 처음에는 `7 (expanded: 1408)`처럼 보이는데, 추적을 처음 켤 때 버퍼를 늘린다는 뜻입니다.

```bash
echo 4096 > /sys/kernel/tracing/buffer_size_kb     # 4 MB per CPU, 32 MB on 8 CPUs
```

위의 기록을 다 담으려면 버퍼가 지금의 80배 가까이 필요합니다. **먼저 범위를 좁히고, 그래도 넘치면 늘립니다.** 메모리가 작은 보드에서는 더욱 그렇습니다.

읽을 때는 `tracing_on`에 0을 쓴 뒤 `trace`를 읽습니다. 켜 둔 채 읽으면 읽는 동안에도 덮어써서 앞뒤가 맞지 않을 수 있습니다. 계속 흘려보내며 읽으려면 `trace_pipe`를 씁니다. 이쪽은 읽은 기록을 버퍼에서 지웁니다.

## 범위를 좁히는 방법

좁히는 방법은 여럿이지만 **비용까지 줄이는 것은 함수 이름뿐**입니다. 나머지는 계측이 불린 뒤에 적을지 말지를 정하므로 기록의 양만 줄입니다.

| 좁히는 기준 | 쓰는 파일 | 줄어드는 것 | 예 |
|---|---|---|---|
| 함수 이름 | `set_ftrace_filter`, 빼려면 `set_ftrace_notrace` | 비용과 기록 | `tcp_*`는 394개. `!tcp_v4_*`를 덧붙여 빼면 367개 |
| 어떤 함수의 안쪽 | `set_graph_function`, `max_graph_depth` | 기록 | `do_sys_openat2`, 깊이 3 |
| 프로세스 | `set_ftrace_pid` | 기록 | 내 프로그램의 PID |
| 이벤트의 내용 | 이벤트마다 있는 `filter` | 기록 | `prev_comm == "cat"` |

이름을 쓰기 전에 `available_filter_functions`에 있는지 확인합니다. 인라인으로 합쳐졌거나 커널 버전이 달라 이름이 바뀐 함수는 없습니다.

프로세스로 좁히는 것을 잊으면 남의 기록이 섞입니다. `trace-cmd`로 `cat` 한 번을 기록했더니 1.5 MB(1,598,896바이트)짜리 파일이 생겼습니다.

```bash
trace-cmd record -q -p function_graph -l 'vfs_*' -o tc.dat cat /etc/hostname
```

그 사이 `vfs_*` 함수를 지나간 모든 프로세스가 들어갔기 때문입니다. `-F`를 넣으면 뒤에 적은 명령만 기록합니다. 만든 파일은 이렇게 읽습니다.

```bash
trace-cmd report -i tc.dat | grep -w cat | head
```

### 내 프로그램의 함수

커널이 아니라 내 프로그램의 함수를 기록부에 넣을 수도 있습니다. `uprobe_events`에 실행 파일과 **파일 안에서의 위치**를 씁니다. `nm`이 보여 주는 것은 메모리 주소라서 그대로 쓰면 안 되는 파일이 있습니다. 코드가 든 구역이 파일의 어디에서 메모리의 어디로 올라가는지 보고 바꿉니다.

```bash
nm prog_v1 | grep hot_function           # address
readelf -lW prog_v1 | grep 'LOAD.*R E'   # columns: LOAD Offset VirtAddr ...
```

```text
파일 안의 위치 = nm의 주소 - VirtAddr + Offset
```

`Offset`과 `VirtAddr`가 같으면 `nm`의 값을 그대로 써도 됩니다. [5-01](/blog/embedded/performance-engineering/part5-01-perf-basics)의 `prog_v1`에서 `hot_function`의 값은 `0xac0`이었고, 그대로 썼을 때 세 번 부른 함수가 세 번 잡혔습니다.

```text
$ echo "p:hot /root/w/f4/prog_v1:0x0000000000000ac0" > uprobe_events
$ echo 1 > events/uprobes/hot/enable; echo 1 > tracing_on; ./prog_v1 3; echo 0 > tracing_on
$ grep -c 'hot:' trace
3
$ grep 'hot:' trace | head -2
         prog_v1-9898    [004] .....  1700.280362: hot: (0xaaaab78f0ac0)
         prog_v1-9898    [004] .....  1700.346325: hot: (0xaaaab78f0ac0)
```

두 줄의 간격 66 ms가 함수가 한 번 도는 시간입니다. 지나갈 때마다 커널에 들어갔다 나오므로 커널 함수보다 비쌉니다. 얼마인지는 재지 않았습니다. 이렇게 드물게 불리는 함수에 씁니다. 커널 함수의 인자까지 보는 kprobe는 [Kernel Debugging의 ftrace 편](/blog/tools/debugging/kernel/chapter03-ftrace-tracepoints)에 있습니다.

## 최악의 한 번을 잡는 latency tracer

실시간 시스템에서는 평균보다 가장 늦은 한 번이 문제입니다. latency tracer는 **가장 길었던 구간만** 남깁니다. 더 긴 것이 나올 때만 기록을 갈아 치웁니다.

| tracer | 재는 구간 | 필요한 커널 설정 |
|---|---|---|
| `irqsoff` | 인터럽트를 꺼 둔 시간 | `CONFIG_IRQSOFF_TRACER` |
| `preemptoff` | 다른 태스크로 바꾸지 못하게 막은(선점 금지) 시간 | `CONFIG_PREEMPT_TRACER`. 선점형 커널에서만 고를 수 있음 |
| `wakeup_rt` | 실시간 태스크가 깨어나서 실제로 돌기까지 | `CONFIG_SCHED_TRACER` |

먼저 쓸 수 있는지 봅니다.

```text
$ cat available_tracers
blk function_graph function nop
```

이 Debian 커널에는 하나도 없습니다. `current_tracer`에 `irqsoff`를 쓰면 쓰기 오류가 납니다. 커널이 돌려주는 값은 `EINVAL`인데, 문구는 셸마다 다릅니다. bash는 `Invalid argument`, 이 환경의 `sh`는 `I/O error`라고 했습니다. 배포판 커널은 이렇게 빠져 있을 수 있어서, 쓰려면 위 설정을 켜고 커널을 다시 빌드해야 합니다. 이 글에서는 빌드하지 않았으므로 결과를 읽는 법은 커널 문서의 예로 봅니다.

```text
# latency: 16 us, #4/4, CPU#0 | (M:preempt VP:0, KP:0, SP:0 HP:0 #P:4)
#    | task: swapper/0-0 (uid:0 nice:0 policy:0 rt_prio:0)
#  => started at: run_timer_softirq
#  => ended at:   run_timer_softirq
```

`latency`가 가장 길었던 시간이고, `started at`과 `ended at`이 인터럽트를 끈 함수와 다시 켠 함수입니다. 고칠 곳은 이 두 줄 사이입니다.

여기서도 같은 함정이 있습니다. `options/function-trace`가 1이면 그 구간에서 지나간 함수를 모두 적느라 구간 자체가 길어집니다. 커널 문서도 이 비용이 지연을 늘릴 수 있다고 적습니다. 그러니 **시간은 0으로 놓고 재고**, 어디서 길어지는지 볼 때만 1로 켭니다.

```bash
echo 0 > options/function-trace
echo irqsoff > current_tracer
echo 0 > tracing_max_latency      # forget the old maximum, or shorter ones are not kept
echo 1 > tracing_on
```

커널을 다시 빌드할 수 없다면 돌아가는 길이 있습니다. 깨어나서 돌기까지의 시간은 [5-02의 `perf sched`](/blog/embedded/performance-engineering/part5-02-perf-advanced)로 볼 수 있습니다. 인터럽트가 한 CPU에 몰린 지연을 `irqsoff` 없이 좁혀 간 과정은 [6-01](/blog/embedded/performance-engineering/part6-01-case-isr-latency)에 있습니다.

## 무엇을 켤지 정하는 순서

| 궁금한 것 | 켤 것 | 읽기 전에 확인할 것 |
|---|---|---|
| 이 함수가 불리기는 하나, 얼마나 자주 | `function`과 함수 이름 하나 | `overrun`이 0인지 |
| 이 함수가 얼마나 걸리나 | `function_graph`와 `set_ftrace_filter`에 그 함수 하나 | 지나가는 횟수가 너무 많지 않은지 |
| 안에서 어디가 오래 걸리나 | 필터를 풀고 `set_graph_function`과 깊이 2, 3 | 시간은 비교용으로만 |
| 가장 길게 막힌 한 번은 | latency tracer | `available_tracers`에 있는지, `function-trace`가 0인지 |
| 횟수나 분포만 필요함 | 기록하지 말고 [5-04의 bpftrace](/blog/embedded/performance-engineering/part5-04-ebpf)로 커널 안에서 셈 | — |

켠 상태가 결과를 바꾸는지 의심되면 간단한 확인법이 있습니다. ftrace를 **끄고** 프로그램의 전체 시간을 재고, 켜고 다시 잽니다. 두 값이 비슷하면 기록한 시간도 믿을 만합니다. 많이 다르면 범위를 더 좁힙니다.

끝나면 되돌립니다. 켜 둔 채 잊으면 다음 측정이 느려집니다.

```bash
cd /sys/kernel/tracing
echo nop > current_tracer                    # this is what removes the cost
echo > set_ftrace_filter; echo > set_graph_function; echo > set_ftrace_pid
echo 0 > max_graph_depth
echo 1 > options/sleep-time; echo 0 > options/funcgraph-proc
echo 1 > options/function-trace
echo 0 > events/uprobes/hot/enable           # only if you added the uprobe
echo > uprobe_events
echo 1408 > buffer_size_kb                   # only if you changed it
echo 1 > tracing_on                          # the default
```

## 정리

- 켜지 않은 함수는 공짜이고, 켠 함수는 지나갈 때마다 비용이 붙습니다. 이 환경에서 `function`으로 함수 하나가 약 0.05 µs였습니다.
- `function_graph`의 시간에는 잠든 시간과 안쪽 함수를 기록한 비용이 들어 있습니다. 시간은 그 함수 하나만 켜고 잽니다.
- 버퍼가 넘치면 오래된 기록이 말없이 사라집니다. 횟수를 세기 전에 `overrun`을 봅니다.
- latency tracer는 커널 설정이 있어야 하고, 이것도 `function-trace`를 끄고 잽니다.

다음 편 [5-04](/blog/embedded/performance-engineering/part5-04-ebpf)에서는 하나하나 적는 대신 커널 안에서 세고 결과만 가져오는 **eBPF**를 봅니다.

## 관련 항목

- [Kernel Debugging: ftrace와 tracepoints](/blog/tools/debugging/kernel/chapter03-ftrace-tracepoints) — tracefs 파일을 하나씩 조작하는 법, 이벤트와 kprobe
- [Practical RTOS Internals 2-11: Tracing·Observability](/blog/embedded/rtos/practical-internals/part2-11-tracing-observability) — 리눅스가 없는 MCU에서 기록기를 직접 만들 때
- [ftrace 문서 (v6.12)](https://github.com/torvalds/linux/blob/v6.12/Documentation/trace/ftrace.rst) — `irqsoff` 예제, `per_cpu/cpu0/stats`, dynamic ftrace
- [uprobe 문서 (v6.12)](https://github.com/torvalds/linux/blob/v6.12/Documentation/trace/uprobetracer.rst) — 함수 위치와 인자를 적는 문법
