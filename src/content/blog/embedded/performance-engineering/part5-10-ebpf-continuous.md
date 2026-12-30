---
title: "연속 프로파일링 — Parca·Pixie·Pyroscope·Tetragon"
slug: "embedded/performance-engineering/part5-10-ebpf-continuous"
date: 2026-04-27T09:09:00
description: "어젯밤 3시에 잠깐 느려진 보드를 아침에 조사합니다. 19 Hz로 늘 켜 둔 프로파일에서 무엇이 보이고 무엇이 안 보이는지 계산하고, perf만으로 기록을 남기는 법과 Parca·Pyroscope·Pixie를 고르는 기준, 내보내기 전에 볼 것을 다룹니다."
series: "Embedded Performance Engineering"
seriesOrder: 49
tags: [profiling, ebpf, parca, pixie, pyroscope, tetragon, continuous-profiling]
topics: ["embedded"]
---

## 한 줄 요약

> **연속 프로파일링은 느린 주기로 늘 기록해 두고, 문제가 난 시간대를 나중에 평소와 비교하는 방법입니다.** 몇 초 넘게 이어진 CPU 사용은 찾지만, 한 번 튄 수십 ms나 기다리느라 늦은 시간은 못 찾습니다.

## 아침에 도착한 "새벽 3시에 느렸다"

현장의 로봇이 새벽 3시쯤 10분 동안 느렸다고 합니다. 지금은 멀쩡합니다. [5-01](/blog/embedded/performance-engineering/part5-01-perf-basics)의 `perf record`를 지금 돌려도 정상인 모습만 나옵니다. 재현하려면 무엇이 문제였는지 알아야 하는데, 그것을 모릅니다.

늘 기록하고 있었다면 이야기가 다릅니다. 그런데 자세히 기록하면 그 때문에 느려지고 저장 공간도 찹니다. 그래서 **아주 드물게** 봅니다. 이 분야의 도구인 Parca의 agent는 CPU마다 1초에 19번만 지금 무엇을 실행하는지 봅니다. 1초에 19번으로 무엇을 알 수 있는지부터 계산합니다.

## 1초에 19번으로 보이는 것

지어낸 장치를 두고 세기만 하는 모델입니다. 코드는 [글 끝](#모델의-코드)에 있습니다.

```text
$ python3 sampling.py
a task that runs 1 ms out of every 10 ms, one minute
 100 Hz: 100%    0%    0%    0%
  20 Hz: 100%    0%    0%    0%
  19 Hz:  11%   11%   11%   11%

how many samples does a stall leave at 19 Hz
    10 ms: 0-1 samples, none at all in  81%
    50 ms: 0-1 samples, none at all in   5%
   200 ms: 3-4 samples, none at all in   0%
  1000 ms: 19-19 samples, none at all in   0%
 10000 ms: 190-190 samples, none at all in   0%

old firmware uses 5% of a CPU here, new one 6%: how often is new clearly higher
   1 devices,   1 min:      57 and      68 samples,  17%
   1 devices,  10 min:     570 and     684 samples,  88%
   1 devices,  60 min:    3420 and    4104 samples, 100%
 100 devices,  10 min:   57000 and   68400 samples, 100%
```

### 왜 하필 19인가

첫 표는 10 ms마다 1 ms씩 일하는 태스크입니다. CPU를 10% 씁니다. 네 칸은 프로파일러를 켠 순간만 다릅니다.

100 Hz로 보면 태스크와 박자가 맞아떨어집니다. 켠 순간에 따라 늘 일하는 때만 보거나 늘 쉬는 때만 보므로 100% 아니면 0%입니다. 20 Hz도 태스크의 다섯 주기마다 한 번이라 똑같습니다. 19 Hz는 볼 때마다 조금씩 어긋나서 11%가 나옵니다. [Parca의 설계 문서](https://www.parca.dev/docs/parca-agent-design)도 같은 이유로 100이 아니라 소수인 19를 골랐다고 적습니다. 주기 태스크가 많은 임베디드에서는 더 중요합니다. **태스크가 1초에 도는 횟수와 1 말고는 공약수가 없는 값**을 씁니다. 10 ms 주기는 1초에 100번이고, 100과 19의 공약수는 1뿐입니다. 이때 한 주기 안의 19군데를 돌아가며 봅니다. 한 번 일하는 시간이 주기의 1/19(약 5%)보다 짧으면 두 시계가 정확히 맞을 때는 그래도 늘 놓치거나 더 많이 셀 수 있습니다.

### 짧게 한 번 튄 것은 안 보인다

둘째 표는 CPU 하나를 통째로 잡아먹은 시간입니다. 10 ms 튄 것은 열에 여덟은 흔적조차 없습니다. 200 ms도 표본 3~4개뿐이라 10분을 합치면 묻힙니다. 10초쯤 되어야 190개로 뚜렷해집니다.

다만 **되풀이되면 보입니다.** 10 ms짜리라도 1초에 다섯 번씩 온다면 CPU의 5%이고, 10분이면 표본이 약 570개입니다. 한 번 튀는 지연을 잡으려면 [ftrace의 latency tracer](/blog/embedded/performance-engineering/part5-03-ftrace#최악의-한-번을-잡는-latency-tracer)처럼 넘은 순간에 멈추는 도구를 씁니다.

### 작은 차이는 오래, 여러 대로

셋째 표는 CPU의 5%를 쓰던 함수가 새 펌웨어에서 6%가 된 경우입니다. 표본의 개수는 우연히도 흔들립니다. 570개라면 대략 ±48개(제곱근의 두 배)입니다. 그래서 한 대를 1분만 보면 열에 두 번도 못 알아보고, 10분이면 88%, 한 시간이면 거의 늘 알아봅니다. 100대를 10분씩 보면 더 확실합니다. 같은 장치가 여러 대라면 한 대를 자세히 보는 것보다 모두 조금씩 보는 편이 낫습니다.

### 기다린 시간은 아예 없다

이 방식은 CPU에서 **실행 중인 것**만 봅니다. 로봇이 lock이나 플래시를 기다리느라 늦었다면 그 시간에는 표본이 없습니다. CPU 사용량이 평소와 같거나 줄었는데 느렸다면 이쪽을 의심하고, [5-05의 off-CPU 분석](/blog/embedded/performance-engineering/part5-05-flamegraph#off-cpu-flamegraph)으로 넘어갑니다.

## 느렸던 때와 평소를 비교합니다

프로파일 하나만 보면 `decode`가 가장 크다는 것밖에 모릅니다. 카메라를 쓰는 로봇이라면 늘 그렇습니다. 알고 싶은 것은 **평소와 달라진 것**입니다.

![보드 안에 10분마다 파일이 하나씩 쌓인다. 평소인 02:50 파일과 느렸던 03:00 파일을 꺼내 같은 함수끼리 빼면 deflate만 CPU 0.92개만큼 늘고 나머지는 그대로다](/images/blog/perf-eng/diagrams/part5-10-two-windows.svg)

두 구간을 folded 형식([5-05](/blog/embedded/performance-engineering/part5-05-flamegraph#collapsed-format-이해))으로 바꿉니다. 한 줄이 호출 경로 하나이고, 여기서는 끝의 숫자가 표본 수입니다. 아래는 CPU가 4개인 로봇의 10분을 지어낸 것입니다.

```text title="usual.txt"
robot;control_loop;solve 5472
robot;camera;decode 12540
robot;network;send 2280
logd;main;flush 570
logd;main;compress;deflate 342
```

```text title="slow.txt"
robot;control_loop;solve 5410
robot;camera;decode 12602
robot;network;send 2231
logd;main;flush 588
logd;main;compress;deflate 10830
```

```python title="diffprof.py"
"""diffprof.py [--hz 19] [--seconds 600] before.txt after.txt    files in folded format"""
import argparse
from collections import Counter

p = argparse.ArgumentParser()
p.add_argument("--hz", type=float, default=19)
p.add_argument("--seconds", type=float, default=600, help="length of each window")
p.add_argument("before")
p.add_argument("after")
a = p.parse_args()

def load(path):
    total, names = 0, Counter()
    for line in open(path):
        if not line.strip(): continue
        stack, count = line.rsplit(None, 1)
        total += int(count)
        for name in set(stack.split(";")): names[name] += int(count)    # once per stack
    if not total: raise SystemExit(f"{path}: no samples, was the profiler running?")
    return total, names

(total_a, before), (total_b, after) = load(a.before), load(a.after)
one_cpu = a.hz * a.seconds                          # samples of one CPU that is always busy
print(f"{'':14}{'CPUs before':>12}{'after':>8}{'change':>9}    {'share before':>12}{'after':>7}")
print(f"{'all':14}{total_a / one_cpu:12.2f}{total_b / one_cpu:8.2f}{(total_b - total_a) / one_cpu:+9.2f}")
for name in sorted(before | after, key=lambda n: (-abs(after[n] - before[n]), n)):
    change = after[name] - before[name]
    clear = abs(change) > 2 * (after[name] + before[name]) ** 0.5
    print(f"{name:14}{before[name] / one_cpu:12.2f}{after[name] / one_cpu:8.2f}{change / one_cpu:+9.2f}"
          f"{'  * ' if clear else '    '}{before[name] / total_a:12.0%}{after[name] / total_b:7.0%}")
```

```text
$ python3 diffprof.py usual.txt slow.txt
               CPUs before   after   change    share before  after
all                   1.86    2.78    +0.92
logd                  0.08    1.00    +0.92  *           4%    36%
main                  0.08    1.00    +0.92  *           4%    36%
compress              0.03    0.95    +0.92  *           2%    34%
deflate               0.03    0.95    +0.92  *           2%    34%
camera                1.10    1.11    +0.01             59%    40%
control_loop          0.48    0.47    -0.01             26%    17%
decode                1.10    1.11    +0.01             59%    40%
solve                 0.48    0.47    -0.01             26%    17%
network               0.20    0.20    -0.00             11%     7%
robot                 1.78    1.78    -0.00             96%    64%
send                  0.20    0.20    -0.00             11%     7%
flush                 0.05    0.05    +0.00              3%     2%
```

`CPUs`는 표본 수를 CPU 하나가 쉬지 않을 때의 표본 수(19 × 600 = 11,400)로 나눈 값입니다. 0.95면 CPU 하나를 거의 다 썼다는 뜻입니다. `*`는 우연한 흔들림보다 큰 변화입니다.

답은 `logd`의 압축입니다. 새벽 3시에 로그를 모아 압축하느라 CPU 하나를 다 썼습니다. 여기서 `share`만 봤다면 헷갈렸을 것입니다. `decode`는 59%에서 40%로 줄었지만 **일은 그대로입니다.** 압축이 늘어 전체가 커졌을 뿐입니다. 비율은 남이 늘거나 줄어도 바뀝니다. 그래서 비율이 아니라 CPU 양으로 비교합니다. 시간 구간의 길이가 다르거나 중간에 프로파일러가 죽어 있었다면 이 계산도 틀리므로 길이를 확인합니다.

여기까지가 프로파일이 알려 주는 것입니다. CPU가 4개이고 합계가 2.78개이니 남는 CPU가 있었습니다. 압축이 제어 루프를 **왜** 늦췄는지는 따로 봐야 합니다. 같은 CPU에 놓였는지, 플래시 쓰기를 함께 기다렸는지, 메모리 대역폭을 나눠 썼는지가 후보입니다. 무엇을 재현할지 알았으니 압축을 손으로 켜고 [`perf sched`](/blog/embedded/performance-engineering/part5-02-perf-advanced#perf-sched--스케줄러-분석)로 이어 갑니다.

`*`에도 우연이 섞입니다. 함수가 수백 개면 그중 몇 개는 아무 일 없이도 표시됩니다. 크기가 작은 `*`는 다음 날 같은 시각과도 비교해 봅니다. 새벽 3시의 평소는 낮이 아니라 **어제 새벽 3시**이기도 합니다.

## perf만으로 기록을 남기기

서버가 없는 보드라면 perf가 파일을 돌려 쓰게 합니다. Linux 6.12의 `perf-record` 문서에 있는 옵션이고, 이 글에서 실행하지는 않았습니다.

```bash
mkdir -p /run/prof && cd /run/prof
perf record -F 19 -a -g -e cpu-clock:I --switch-output=10m --switch-max-files=6 -o perf.data
```

10분마다 이름에 시각이 붙은 새 파일로 넘어가고 여섯 개, 곧 한 시간치만 남깁니다. `-a`로 모든 CPU를 보므로 root로 실행합니다. `cpu-clock`은 하드웨어 카운터가 없는 보드나 가상 머신에서도 되는 이벤트이고, `:I`는 CPU가 쉴 때는 기록하지 말라는 뜻입니다. 문제가 난 뒤에는 파일이 지워지기 전에 옮기고, 같은 컴퓨터에서 folded 형식으로 바꿉니다. `stackcollapse-perf.pl`은 [5-05](/blog/embedded/performance-engineering/part5-05-flamegraph)에서 쓴 FlameGraph 저장소의 스크립트입니다.

```bash
perf script -i perf.data.<timestamp> | ./stackcollapse-perf.pl |
    awk -v p=52631578 '{ $NF = int($NF / p + 0.5) } 1' > slow.txt      # ns -> samples
```

가운데 `awk`가 필요합니다. `cpu-clock`으로 기록하면 `stackcollapse-perf.pl`이 적는 숫자는 표본 수가 아니라 나노초의 합입니다([5-05](/blog/embedded/performance-engineering/part5-05-flamegraph#collapsed-format-이해)). 19 Hz에서는 표본 하나가 1,000,000,000 ÷ 19 = 52,631,578 ns이므로, 이 값으로 나눠 표본 수로 되돌립니다. 주기를 바꿨다면 `p`도 바꿉니다. `diffprof.py`의 `all`이 보드의 CPU 수보다 크게 나오면 단위를 바꾸지 않은 것입니다.

저장 공간은 이렇게 계산합니다. 이 시리즈가 쓰는 Debian 13 가상 머신([5-01](/blog/embedded/performance-engineering/part5-01-perf-basics))에서 vCPU 8개를 가득 채우고 `perf record -F 19 -a -g`로 30초를 기록하니 표본이 4,560개(19 × 8 × 30), 데이터가 857,376바이트였습니다. 표본 하나에 약 188바이트입니다. 바쁜 CPU가 4개라면 **한 시간에 51 MB, 하루에 1.23 GB**입니다(계산값, 1 MB를 100만 바이트로 셈). 호출이 깊으면 더 커집니다.

- **플래시에 계속 쓰지 않습니다.** 하루 1 GB씩 쓰면 수명을 깎습니다. 위의 `/run`처럼 RAM에 있는 파일 시스템에 둡니다.
- **아침에 알게 된다면 한 시간치로는 모자랍니다.** 새벽 3시의 파일은 이미 지워졌습니다. 파일이 새로 바뀔 때마다 앞의 것을 folded로 바꿔 플래시에 남깁니다. 같은 호출 경로가 숫자 하나로 합쳐지므로 훨씬 작습니다. 바꾸는 일도 CPU를 쓰니 우선순위를 낮춥니다.
- **쉬는 CPU도 깨웁니다.** `:I`는 기록만 하지 않을 뿐입니다. 6.12의 커널은 쉬는지를 타이머가 울린 뒤에 확인합니다. 배터리로 도는 장치라면 켜기 전과 후의 전류를 잽니다.
- **펌웨어 파일을 함께 보관합니다.** 이 방식은 실행 파일을 구별하는 build ID를 따로 모으지 않습니다. 업데이트한 뒤에 옛 기록을 풀면 함수 이름이 틀릴 수 있습니다. 심볼이 든 빌드 결과를 버전별로 남깁니다.
- **부담을 직접 잽니다.** 켜고 끈 상태를 [1-06](/blog/embedded/performance-engineering/part1-06-benchmark)의 방법으로 비교합니다.

## 여러 대라면 어떤 도구를 쓸까

장치가 수십 대를 넘으면 파일을 옮기는 일이 문제가 됩니다. 이때 쓰는 도구들은 eBPF([5-04](/blog/embedded/performance-engineering/part5-04-ebpf))로 커널 안에서 호출 경로를 세고, 센 결과만 서버로 보냅니다. 서버는 시간과 label(펌웨어 버전처럼 프로파일에 붙이는 이름표)로 골라 비교하는 화면을 줍니다. 아래는 각 프로젝트의 문서와 배포 파일에서 확인한 것이고, 실행해 보지는 않았습니다.

| 도구 | 하는 일 | 장치에 필요한 것 | 맞는 곳 |
|---|---|---|---|
| [Parca](https://www.parca.dev/docs/parca-agent-design) | CPU 프로파일을 19 Hz로 모음 | Linux 5.3 이상과 BTF, root. agent v0.51.5의 arm64 파일이 107 MB | 저장 공간이 넉넉한 Linux 장치 |
| [Pyroscope](https://grafana.com/docs/pyroscope/latest/configure-client/) | 수집기 Alloy나 언어별 SDK가 보냄. Grafana에서 봄 | Alloy의 eBPF 수집기, 또는 코드에 SDK | 이미 Grafana를 쓰는 곳 |
| [Pixie](https://docs.px.dev/installing-pixie/requirements/) | Kubernetes의 요청과 CPU 프로파일을 함께 모음 | Kubernetes, 노드마다 메모리 1~2 GB. 문서 본문은 x86-64를 요구하므로 ARM 노드라면 배포 파일부터 확인 | 장치가 아니라 장치를 묶는 서버 |
| [Tetragon](https://tetragon.io/docs/concepts/tracing-policy/hooks/) | 정해 둔 커널 함수가 불릴 때 보안 이벤트를 남김 | Linux, 정책 파일 | 성능이 아니라 보안. 프로파일러가 아님 |

BTF(BPF Type Format)는 커널 자료구조의 모양을 적어 둔 정보입니다. 미리 컴파일한 eBPF 프로그램이 커널마다 다른 위치를 찾는 데 씁니다. 보드에 `/sys/kernel/btf/vmlinux`가 없으면 커널을 `CONFIG_DEBUG_INFO_BTF=y`로 다시 빌드해야 합니다. 보드 회사가 준 커널에서 자주 확인해야 하는 곳입니다. libc가 glibc가 아니라면 파일도 확인합니다. Parca agent의 기본 파일은 glibc를 찾는 동적 링크이고, `parca-agent-static`이 따로 있습니다.

Tetragon을 함께 적은 것은 같은 eBPF 도구로 묶여 소개되기 때문입니다. 시스템 콜에 정책을 걸 때는 검사한 뒤에 프로그램이 인자를 바꿔치기할 수 있다고 문서가 경고합니다. 막는 용도라면 LSM(Linux Security Modules) hook에 겁니다. 인자가 커널로 복사된 뒤에 검사하므로 바꿔치기할 틈이 없습니다.

label은 펌웨어 버전과 하드웨어 리비전처럼 **비교할 단위**로 정합니다. 둘이 섞이면 새 펌웨어가 느려졌는지 가릴 수 없습니다. 반대로 장치 번호나 요청 번호처럼 값이 끝없이 늘어나는 것을 label로 쓰면 서버가 묶을 것이 없어집니다.

### 호출 경로가 끊기지 않는가

어느 도구든 "누가 불렀나"를 따라갈 수 있어야 합니다. 두 방법이 있습니다.

- **frame pointer를 따라간다.** perf의 `-g`가 이 방식입니다. arm64 커널은 x29에서 시작해 저장된 값을 따라갑니다. 이 값을 남기지 않는 함수에서 끊깁니다. `-fno-omit-frame-pointer`로 빌드합니다.
- **`.eh_frame`의 표를 읽는다.** Pyroscope의 eBPF 수집기가 이 방식이라 frame pointer가 필요 없습니다. 대신 실행 파일에서 이 섹션을 지우면 안 됩니다.

표를 더 단순하게 만든 SFrame이라는 형식도 있습니다. Debian 13의 binutils 2.44로 만들 수는 있었지만, 그 배포판의 libc에는 들어 있지 않았고 Linux 6.12에도 읽는 코드가 없었습니다. 지금 이것에 기대어 계획을 세우지는 않습니다.

확인은 간단합니다. 프로파일에서 `main`까지 이어지지 않는 표본이 얼마나 되는지 봅니다. 그 비율이 높으면 앞의 비교에서 부모 함수의 값을 믿을 수 없습니다.

## 내보내기 전에 무엇이 들었는지 봅니다

현장 장치의 프로파일은 회사 밖을 지나 서버로 갑니다. perf 파일에는 표본만 있는 것이 아닙니다. 가상 머신에서 만든 파일의 앞부분에는 호스트 이름, 커널 버전, 메모리 크기, 실행한 명령줄이 그대로 있었습니다. 프로세스 이름과 파일 경로도 들어갑니다.

`--call-graph dwarf`로 기록했다면 훨씬 심각합니다. 이 방식은 나중에 경로를 풀려고 **표본마다 스택 메모리를 8 KB씩 복사합니다.** 지역 변수에 둔 비밀번호나 키도 함께 갑니다. 스택에 `TOKEN-7f3a9c2e`라는 글자를 둔 프로그램을 두 방식으로 기록해 봤습니다. 그 프로그램은 싣지 않았으니 크기는 예로만 봅니다.

| 방식 | 파일 크기 | 글자가 나온 줄 |
|---|---:|---:|
| `--call-graph fp` (`-g`) | 28,336바이트 | 0 |
| `--call-graph dwarf` | 333,960바이트 | 36 |

내 장치에서는 이렇게 확인합니다. 시험용으로 넣은 값을 실제 프로그램이 쓰게 하고, 기록한 파일에서 찾습니다.

```bash
perf report --header-only -i perf.data              # host name, command line, ...
perf evlist -v -i perf.data | grep -c STACK_USER    # not 0: stack memory is inside
grep -a -c 'TEST-SECRET-1234' perf.data
```

마지막 명령이 0이라고 안전이 증명되지는 않습니다. 그 순간의 스택에 없었거나 압축된 파일일 수 있습니다. 둘째 명령까지 함께 보고, 현장 장치에서는 `dwarf`를 쓰지 않습니다. 둘 다 0이어도 함수 이름과 파일 경로는 나가므로 전송은 암호화하고, 누가 볼 수 있고 언제 지울지 정합니다.

## 모델의 코드

```python title="sampling.py"
"""What a slow profiler sees. The device is invented, the counting is not."""
import random

random.seed(1)

print("a task that runs 1 ms out of every 10 ms, one minute")
for hz in 100, 20, 19:
    seen = []
    for start in (0.0, 2.5, 5.0, 9.5):                          # when the profiler was started, ms
        hits = sum((start + k * 1000 / hz) % 10 < 1 for k in range(60 * hz))
        seen.append(hits / (60 * hz))
    print(f"{hz:4} Hz: " + "  ".join(f"{s:4.0%}" for s in seen))

def samples(cpu, seconds, hz=19):
    """Samples of a function that keeps this many CPUs busy."""
    return sum(random.random() < cpu for _ in range(round(hz * seconds)))

print("\nhow many samples does a stall leave at 19 Hz")
for ms in 10, 50, 200, 1000, 10_000:
    found = [samples(1.0, ms / 1000) if ms >= 1000 else
             sum(1 for k in range(20) if 0 <= k * 1000 / 19 - phase < ms)
             for phase in [random.uniform(0, 1000 / 19) for _ in range(10_000)]]
    print(f"{ms:6} ms: {min(found)}-{max(found)} samples, none at all in {sum(f == 0 for f in found) / len(found):4.0%}")

print("\nold firmware uses 5% of a CPU here, new one 6%: how often is new clearly higher")
for devices, minutes in (1, 1), (1, 10), (1, 60), (100, 10):
    clear = 0
    for _ in range(300):
        n = 19 * 60 * minutes * devices
        old, new = (random.gauss(n * p, (n * p * (1 - p)) ** 0.5) for p in (0.05, 0.06))
        clear += new - old > 2 * (new + old) ** 0.5
    print(f"{devices:4} devices, {minutes:3} min: {n * 0.05:7.0f} and {n * 0.06:7.0f} samples, {clear / 300:4.0%}")
```

## 정리

- 늘 켜 두는 프로파일은 드물게 봅니다. 주기는 내 태스크의 주기와 나누어떨어지지 않게 고릅니다.
- 몇 초 넘게 이어지거나 자주 되풀이되는 CPU 사용을 찾습니다. 한 번 튄 지연과 기다린 시간은 다른 도구로 찾습니다.
- 느렸던 때를 평소와 비교하고, 비율이 아니라 CPU 양으로 봅니다.
- 한두 대라면 perf가 파일을 돌려 쓰게 하는 것으로 시작합니다. 여러 대라면 커널의 BTF와 저장 공간부터 확인하고 도구를 고릅니다.
- 내보내기 전에 파일을 열어 봅니다. `dwarf` 방식은 스택 메모리까지 담습니다.

## 관련 항목

- [5-02: perf 고급](/blog/embedded/performance-engineering/part5-02-perf-advanced) — 스케줄러가 누구를 언제 실행했는지 보기
- [5-04: eBPF와 bpftrace](/blog/embedded/performance-engineering/part5-04-ebpf) — 커널 안에서 세는 프로그램의 구조와 제한
- [5-05: Flamegraph](/blog/embedded/performance-engineering/part5-05-flamegraph) — 두 구간의 차이를 그림으로 보기

## 참고 자료

- Linux 6.12: [`perf-record.txt`](https://github.com/torvalds/linux/blob/v6.12/tools/perf/Documentation/perf-record.txt), [`perf-security.rst`](https://github.com/torvalds/linux/blob/v6.12/Documentation/admin-guide/perf-security.rst), `kernel/events/core.c`의 `perf_swevent_hrtimer()`, `arch/arm64/kernel/stacktrace.c`
- [Parca agent v0.51.5 README](https://github.com/parca-dev/parca-agent/blob/v0.51.5/README.md)와 [설계 문서](https://www.parca.dev/docs/parca-agent-design)
- [Pyroscope: 수집 방법 고르기](https://grafana.com/docs/pyroscope/latest/configure-client/)
- [Pixie: 요구 사항](https://docs.px.dev/installing-pixie/requirements/)
- [Tetragon: Hook points](https://tetragon.io/docs/concepts/tracing-policy/hooks/)

## 다음 글

[6-01: ISR 지연 사례](/blog/embedded/performance-engineering/part6-01-case-isr-latency) — 인터럽트가 늦게 처리된 원인을 순서대로 좁혀 갑니다. 다음 Part 6부터는 지금까지의 도구를 사례에 씁니다.
