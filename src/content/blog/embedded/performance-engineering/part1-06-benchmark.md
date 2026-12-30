---
title: "임베디드 벤치마킹 기초 — 재현성·Warmup·노이즈 제거"
slug: "embedded/performance-engineering/part1-06-benchmark"
date: 2026-04-23T09:06:00
description: "같은 프로그램을 자기 자신과 비교해도 3.3% 차이가 났습니다. 고친 코드가 정말 빨라졌는지 가려내려면 번갈아 재고, 바뀐 비율의 구간을 보고, 구분이 안 되면 모른다고 답해야 합니다. 그 도구와 반복 횟수를 정하는 법을 다룹니다."
series: "Embedded Performance Engineering"
seriesOrder: 6
tags: [benchmark, reproducibility, warmup, coremark, isolation]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **두 프로그램을 비교하기 전에 같은 프로그램끼리 비교해 봅니다.** 거기서 나온 차이보다 작은 개선은 아직 잰 것이 아닙니다. 번갈아 재고, 차이의 구간을 보고, 구분이 안 되면 더 잽니다.

## 3.3% 빨라졌는데 고친 것이 없다

M2 Pro에서 64 KB 배열을 더하는 시간을 쟀습니다. 실행 파일은 셋입니다. A는 `clang -O2`로 빌드한 것이고, A2는 **A를 그대로 복사한 파일**이고, B는 벡터화를 끈 것입니다. 셋을 번갈아 20번씩 실행했고 코어는 고정하지 않았습니다. 한 번 실행하면 2,000번을 재서 중앙값 하나를 냅니다. 잰 프로그램은 남아 있지 않아 싣지 못했습니다. 옮겨 쓸 값이 아니라 어떤 일이 생기는지 보이는 예입니다.

| 실행 파일 | 20개의 중앙값 | 최소 | 최대 |
|---|---:|---:|---:|
| A | 645.5 ns | 625 ns | 1,291 ns |
| A2 (A의 복사본) | 625 ns | 625 ns | 1,291 ns |
| B (벡터화 끔) | 5,083 ns | 5,042 ns | 8,958 ns |

B가 느린 것은 분명합니다. 문제는 A2입니다. 같은 파일인데 중앙값이 3.3% 낮습니다. A2가 복사본이 아니라 고친 코드였다면 "3% 빨라졌다"고 적었을 것입니다.

20개를 펼쳐 보니 값이 두 무리였습니다. 대부분 625~667 ns인데 A는 8번, A2는 5번이 1.2~1.3 µs였습니다. 왜 두 배가 되는지는 확인하지 못했습니다. 느린 쪽에 몇 번 걸렸는지가 우연히 달랐고, 그것이 중앙값을 옮겼습니다. 옮겨 간 폭은 시계가 정했습니다. 이 Mac의 시계는 약 41.7 ns마다 한 번 바뀌므로([1-03](/blog/embedded/performance-engineering/part1-03-measurement#시계의-눈금이-답을-정합니다)) 625 ns 다음 값은 667 ns입니다. 645.5 ns는 그 가운데이고, 3.3%는 눈금 반 칸입니다. 이렇게 짧은 일은 여러 번을 묶어서 재야 2%를 말할 수 있습니다.

이 글은 **내가 고친 코드가 정말 빨라졌는지** 판단하는 방법을 다룹니다. 시계를 고르는 것은 [1-03](/blog/embedded/performance-engineering/part1-03-measurement), 한 프로그램의 드문 지연을 보는 것은 [1-04](/blog/embedded/performance-engineering/part1-04-statistics)의 일입니다.

## 비교하는 방법을 먼저 시험합니다

방법이 맞는지는 답을 아는 문제로 확인합니다. 시간을 난수로 지어내면 "사실은 같다" 또는 "사실은 5% 빠르다"를 미리 정할 수 있습니다. 같은 비교를 2,000번 되풀이해 얼마나 자주 맞히는지 셌습니다. 흔들리는 모습은 셋입니다.

- **steady**: 1% 안팎으로만 흔들립니다.
- **drift**: 재는 동안 컴퓨터가 5%까지 서서히 느려집니다. 뜨거워져 클록이 내려가는 경우입니다.
- **two speeds**: 열 번에 세 번꼴로 두 배가 됩니다. 위의 A와 A2가 이랬습니다.

2% 안쪽의 차이는 신경 쓰지 않기로 하고 세 방법을 비교했습니다.

```text
$ python3 simulate.py
old and new are the same program
                                         faster  within  slower  cannot tell
steady      old x20, new x20, medians      0.0%  100.0%    0.0%    0.0%
steady      old new old new, medians       0.0%  100.0%    0.0%    0.0%
steady      old new old new, interval      0.0%   99.3%    0.0%    0.7%
drift       old x20, new x20, medians      0.0%   13.3%   86.7%    0.0%
drift       old new old new, medians       0.0%  100.0%    0.0%    0.0%
drift       old new old new, interval      0.0%   99.0%    0.0%    1.0%
two speeds  old x20, new x20, medians      4.3%   90.8%    5.0%    0.0%
two speeds  old new old new, medians       5.0%   89.4%    5.5%    0.0%
two speeds  old new old new, interval      0.0%   28.4%    0.0%   71.5%

two speeds, old new old new, interval
                                         faster  within  slower  cannot tell
10 rounds, new is the same                 0.0%    3.2%    0.0%   96.8%
20 rounds, new is the same                 0.1%   30.2%    0.0%   69.8%
40 rounds, new is the same                 0.0%   74.3%    0.0%   25.6%
80 rounds, new is the same                 0.0%   99.3%    0.0%    0.7%
10 rounds, new is 5% faster               30.4%    0.0%    0.0%   69.5%
20 rounds, new is 5% faster               74.7%    0.0%    0.0%   25.4%
40 rounds, new is 5% faster               96.3%    0.0%    0.0%    3.6%
80 rounds, new is 5% faster              100.0%    0.0%    0.0%    0.0%
```

첫 표는 같은 프로그램끼리의 비교이므로 `within`이 정답입니다.

몰아서 재면 순서를 재게 됩니다. `old`를 20번 다 재고 `new`를 20번 재면(`old x20, new x20`), 서서히 느려지는 컴퓨터에서 87%가 "느려졌다"고 나옵니다. 나중에 잰 쪽이 손해를 보기 때문입니다. 번갈아 재면 둘이 똑같이 느려져 사라집니다.

![막대의 높이가 시간. 컴퓨터가 서서히 느려질 때 old를 다 재고 new를 재면 new의 막대가 모두 더 높다. old와 new를 번갈아 재면 이웃한 두 막대의 높이가 비슷하다](/images/blog/perf-eng/diagrams/part1-06-order.svg)

번갈아 재도 중앙값끼리만 비교하면 틀립니다. 가끔 두 배가 되는 컴퓨터에서는 열 번에 한 번꼴로 없는 차이를 봤습니다. 빨라졌다가 5.0%, 느려졌다가 5.5%입니다. 앞의 A와 A2가 바로 이 경우입니다.

**구간을 보면 틀리는 대신 모른다고 합니다.** 같은 자료에서 없는 차이를 봤다고 한 것은 0.0%이고, 71.5%는 "구분할 수 없다"였습니다. 답답해 보이지만 이 대답이 있어야 더 재야 한다는 것을 압니다.

## 번갈아 재고 구간으로 판정하는 도구

구간은 이렇게 구합니다. `old`와 `new`를 한 번씩 잰 것이 한 회이고, 회마다 `new ÷ old` 비율을 냅니다. 20회면 비율이 20개입니다. 크기순으로 세워 **6번째와 15번째 사이**를 봅니다. 진짜 중앙값이 이 사이에 있을 확률이 95%가 넘습니다. 진짜 중앙값보다 작게 나올 확률은 회마다 반반이므로, 이 구간을 벗어나려면 동전을 20번 던져 앞면이 5번 이하이거나 15번 이상이어야 합니다. 그 확률이 약 4.1%입니다. 분포가 어떤 모양이든 성립하므로 값이 두 무리로 갈라져도 쓸 수 있습니다.

```python title="compare.py"
"""compare.py [--rounds 20] [--limit 2] ./old ./new     each program prints one time
compare.py [--limit 2] --file runs.txt                 each line: old new

Exit code 0: faster or within the limit, 1: slower, 2: cannot tell or failed."""
import argparse, math, random, subprocess, sys
from statistics import median

def fail(message):
    print(message, file=sys.stderr)
    sys.exit(2)

def interval(ratios):
    """An interval that holds the true median ratio at least 95% of the time."""
    n, tail, k = len(ratios), 0.0, 0
    while True:
        tail += math.comb(n, k) / 2 ** n
        if 2 * tail > 0.05: break
        k += 1
    if k == 0: fail("need at least 6 rounds")
    s = sorted(ratios)
    return s[k - 1], s[n - k]

def judge(ratios, limit):
    low, high = interval(ratios)
    if high < 1 - limit: return "faster"
    if low > 1 + limit: return "slower"
    if low >= 1 - limit and high <= 1 + limit: return "within the limit"
    return "cannot tell"

def run(program):
    try:
        return float(subprocess.run([program], check=True, capture_output=True, text=True).stdout)
    except (OSError, ValueError, subprocess.CalledProcessError) as e:
        fail(f"{program}: {e}")

def main():
    p = argparse.ArgumentParser()
    p.add_argument("--rounds", type=int, default=20)
    p.add_argument("--limit", type=float, default=2.0, help="percent that does not matter to you")
    p.add_argument("--file")
    p.add_argument("programs", nargs="*")
    a = p.parse_args()
    pairs = []
    if a.file:
        try:
            for line in open(a.file):
                if line.strip():
                    old, new = map(float, line.split())
                    pairs.append((old, new))
        except (OSError, ValueError) as e:
            fail(f"{a.file}: {e}")
    elif len(a.programs) == 2:
        for program in a.programs: run(program)             # not recorded
        for _ in range(a.rounds):
            order = [0, 1]
            random.shuffle(order)                           # neither side always goes first
            pair = [0.0, 0.0]
            for i in order: pair[i] = run(a.programs[i])
            pairs.append(tuple(pair))
    else:
        p.error("give two programs or --file")
    if not all(0 < t < math.inf for pair in pairs for t in pair):
        fail("a time is zero, negative or not a number: was the work removed?")
    ratios = [new / old for old, new in pairs]
    low, high = interval(ratios)
    verdict = judge(ratios, a.limit / 100)
    print(f"{len(pairs)} rounds, median {100 * (median(ratios) - 1):+.1f}%, "
          f"interval {100 * (low - 1):+.1f}% to {100 * (high - 1):+.1f}%: {verdict}")
    sys.exit({"slower": 1, "cannot tell": 2}.get(verdict, 0))

if __name__ == "__main__":
    main()
```

실행할 때마다 시간 하나를 출력하는 프로그램 둘을 넘깁니다. 판정은 네 가지이고, `--limit`은 내가 신경 쓰지 않을 차이입니다.

| 판정 | 뜻 | 할 일 |
|---|---|---|
| `faster` | 구간 전체가 -2%보다 아래 | 고친 것을 남김 |
| `slower` | 구간 전체가 +2%보다 위 | 되돌리거나 원인을 찾음 |
| `within the limit` | 구간 전체가 ±2% 안 | 같다고 봄. 코드가 복잡해졌다면 되돌림 |
| `cannot tell` | 구간이 경계에 걸침 | 흔들림을 줄이거나 더 잼 |

`cannot tell`은 "차이가 없다"가 아닙니다. 둘을 섞으면 5% 느려진 변경을 "차이 없음"으로 통과시킵니다.

### 처음에는 자기 자신과 비교합니다

```bash
python3 compare.py ./old ./old
```

여기서 `within the limit`이 나와야 그 환경에서 2%를 말할 수 있습니다. `cannot tell`이면 `--limit`을 키우거나 아래의 방법으로 흔들림을 줄입니다. `faster`나 `slower`가 나오면 우연일 수 있으니 한 번 더 돌리고, 또 나오면 재는 방법이 한쪽에 유리한 것입니다.

### 몇 번 재야 하나

앞의 출력에서 두 번째 표가 답입니다. 가끔 두 배가 되는 환경에서 5% 빨라진 것을 10회로는 30%만 알아봤고, 20회는 75%, 40회는 96%였습니다. 조용한 환경(`steady`)에서는 같은 5%를 20회로 100.0% 알아봤습니다. 같은 `simulate.py`로 따로 돌린 값입니다. 정해진 횟수가 있는 것이 아니라 **내 환경의 흔들림과 알아보고 싶은 차이**가 횟수를 정합니다.

횟수는 재기 전에 정합니다. `faster`가 나올 때까지 조금씩 더 재면 우연히 나온 순간에 멈추게 됩니다. `cannot tell`이면 횟수를 두 배로 정하고 처음부터 다시 잽니다.

이 도구가 못 보는 것도 있습니다. 백업처럼 여러 회에 걸친 방해는 회마다 독립이라는 가정을 깹니다. 그럴 때는 시간을 두고 다시 돌려 같은 답이 나오는지 봅니다.

## 재는 일이 정말 실행됐는가

판정이 아무리 정확해도 재려던 코드가 사라졌다면 소용이 없습니다. 64바이트의 CRC를 재는 두 함수입니다.

```c title="removed.c"
#include <stdint.h>
#include "stm32f407xx.h"

static uint8_t in[64];
static volatile uint32_t sink;

static uint32_t crc32(const uint8_t *p, uint32_t n) {
    uint32_t c = ~0u;
    while (n--) {
        c ^= *p++;
        for (int b = 0; b < 8; b++) c = (c >> 1) ^ (0xEDB88320u & -(c & 1u));
    }
    return ~c;
}

uint32_t crc_wrong(void) {
    uint32_t start = DWT->CYCCNT;
    crc32(in, sizeof in);                              /* nobody uses the result */
    return DWT->CYCCNT - start;
}
uint32_t crc_kept(void) {
    uint32_t start = DWT->CYCCNT;
    sink = crc32(in, sizeof in);
    return DWT->CYCCNT - start;
}
```

`crc_wrong`을 Cortex-M4용 GCC 14.2 `-O2`로 컴파일하면 이것이 전부입니다.

```asm
ldr   r3, [pc, #8]      // address of the DWT
ldr   r2, [r3, #4]      // start = CYCCNT
ldr   r0, [r3, #4]      // CYCCNT again
subs  r0, r0, r2
bx    lr
```

CRC 계산이 없습니다. 결과를 아무도 쓰지 않으니 컴파일러가 지웠습니다. 몇 cycle이라는 그럴듯한 숫자는 나옵니다. `crc_kept`처럼 결과를 `volatile` 변수에 넣으면 계산이 남습니다.

메모리에 쓰는 것이 일이라면 그것만으로 모자랍니다. 아무도 읽지 않는 `static` 배열을 채우는 루프도 통째로 사라졌습니다. 이때는 배열의 주소를 빈 어셈블리에 넘겨 "여기서 누가 읽을 수 있다"고 알립니다. 명령은 늘지 않고 쓰는 루프가 남았습니다.

```c
__asm__ volatile("" : : "r"(out) : "memory");
```

**시간이 말이 안 되게 짧으면 어셈블리부터 봅니다.** 계산이 두 시계 읽기 밖으로 옮겨지는 경우는 [5-07](/blog/embedded/performance-engineering/part5-07-baremetal-profiling#재려는-일이-두-읽기-사이에-있는가)에 있습니다.

## Warmup: 첫 번째는 다른 일을 합니다

같은 일을 되풀이해도 첫 번째는 하는 일이 더 많을 때가 있습니다. 4 MB 버퍼를 채우고 더하는 일을 12번 하면서 페이지 fault를 셌습니다. 운영체제가 메모리를 처음 건드릴 때 페이지를 붙여 주는 일입니다.

```c title="warmup.c"
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/resource.h>
#include <time.h>

enum { WORDS = 512 * 1024, ROUNDS = 12 };              /* 512 Ki * 8 bytes = 4 MB */
static volatile uint64_t sink;

static void work(uint64_t *buf, uint64_t seed) {
    uint64_t sum = 0;
    for (uint64_t k = 0; k < WORDS; k++) buf[k] = k + seed;
    for (uint64_t k = 0; k < WORDS; k++) sum += buf[k];
    sink = sum;
}

static long faults(void) {
    struct rusage u;
    getrusage(RUSAGE_SELF, &u);
    return u.ru_minflt;
}

int main(void) {
    sink = 0;                                          /* touch its page before counting */
    static double us[ROUNDS];
    static long pf[ROUNDS];
    uint64_t *buf = malloc(WORDS * sizeof *buf);
    if (!buf) return 1;
    for (int i = 0; i < ROUNDS; i++) {
        struct timespec a, b;
        long before = faults();
        clock_gettime(CLOCK_MONOTONIC, &a);
        work(buf, (uint64_t)i);
        clock_gettime(CLOCK_MONOTONIC, &b);
        pf[i] = faults() - before;
        us[i] = (b.tv_sec - a.tv_sec) * 1e6 + (b.tv_nsec - a.tv_nsec) / 1e3;
    }
    for (int i = 0; i < ROUNDS; i++) printf("%2d  %4ld faults  %6.0f us\n", i, pf[i], us[i]);
    free(buf);
}
```

M2 Pro에서 첫 번째는 256번, 나머지 열한 번은 0번이었습니다. 4 MB를 이 Mac의 페이지 크기 16 KB로 나누면 256이니 모든 페이지를 한 번씩 새로 붙인 것입니다. 같은 일을 fault를 세지 않고 다섯 번 잰 기록에서는 첫 번째가 326~399 µs, 세 번째부터는 62~69 µs였습니다. 다섯 배쯤 차이 납니다. 두 번째는 네 번이 63 µs 안팎, 한 번이 118 µs였습니다.

그래서 처음 몇 번은 버리되, 몇 번을 버릴지는 이렇게 하나씩 찍어 보고 정합니다. 반대로 부팅 직후 한 번만 도는 초기화라면 첫 번째가 바로 재려는 값입니다. 이때는 되풀이하지 말고 프로그램을 매번 새로 실행합니다. `compare.py`는 회마다 프로그램을 새로 띄우므로, 프로그램 안에서 버릴 것은 프로그램이 버려야 합니다.

## 흔들림을 줄입니다

`cannot tell`이 나왔을 때 횟수를 늘리기 전에 할 일입니다.

### Linux

지금 값을 적어 두고, 바꾸고, 끝나면 되돌립니다. Linux 6.12 문서를 따라 적은 명령이고 이 글에서 실행하지는 않았습니다.

```bash
# before: write these down
cat /sys/devices/system/cpu/cpu3/cpufreq/scaling_governor

# ask for the highest frequency, then run on CPU 3 only
echo performance | sudo tee /sys/devices/system/cpu/cpu3/cpufreq/scaling_governor
taskset -c 3 python3 compare.py ./old ./new

# after: put back the value you wrote down, for example
echo schedutil | sudo tee /sys/devices/system/cpu/cpu3/cpufreq/scaling_governor
```

`performance`는 `scaling_max_freq` 안에서 가장 높은 주파수를 요청합니다. 온도 때문에 내려가는 것까지 막지는 못합니다. `taskset`은 내 프로그램을 CPU 3에 묶을 뿐, 다른 프로그램과 인터럽트가 CPU 3에 오는 것은 그대로입니다.

- **CPU를 비우려면** cpuset을 씁니다. 예전 글에 자주 나오는 커널 부팅 옵션 `isolcpus=`는 6.12 문서가 쓰지 말라고(deprecated) 적었습니다.
- **인터럽트가 옮겨 다니면** `irqbalance`를 멈추고(`sudo systemctl stop irqbalance`), 끝나면 `start`로 되돌립니다.
- **실행할 때마다 주소가 바뀌는 것이 원인인지 보려면** 그 프로그램만 `setarch -R ./old`로 실행합니다. 시스템 전체의 `randomize_va_space`를 0으로 바꾸면 다른 프로그램의 보안까지 약해집니다.

가상 머신에는 이런 설정이 아예 없을 수 있습니다. 이 시리즈의 Debian 가상 머신에는 `cpufreq` 디렉터리도 `irqbalance`도 없습니다. 흔들림도 큽니다. 1 KB `memcpy`를 Google Benchmark 1.9.1로 5회씩 세 차례 쟀더니([아래](#이미-있는-도구)의 `gbench.cc`) 중앙값이 14.4, 32.2, 12.8 ns였습니다. 한 차례 안에서도 표준편차를 평균으로 나눈 값(cv)이 10%, 58%, 19%였습니다. 두 번째만 봤다면 두 배 넘게 틀린 값을 적었을 것입니다.

### 보드

운영체제가 없으면 흔들릴 이유가 적습니다. 남는 것은 인터럽트, DMA와의 버스 경쟁, 캐시의 상태입니다. 인터럽트를 막고 재면 코드만의 차이가 보이고, 열고 재면 실제로 쓸 때의 값이 보입니다. 어느 쪽인지 결과 옆에 적습니다. 캐시가 있는 Cortex-M7이라면 채워진 상태인지 비운 상태인지도 적습니다.

두 함수를 한 펌웨어에 넣고 번갈아 재서 한 줄에 한 회씩 출력합니다. `cycles.h`는 [1-03](/blog/embedded/performance-engineering/part1-03-measurement#bare-metal--dwt_cyccnt)의 것입니다.

```c title="ab_board.c"
#include <inttypes.h>
#include <stdio.h>
#include "cycles.h"

enum { ROUNDS = 20 };
static uint32_t used[ROUNDS][2];

static uint32_t cycles_of(void (*fn)(void)) {
    uint32_t start = DWT->CYCCNT;
    fn();
    return DWT->CYCCNT - start;                        /* right up to 2^32 - 1 cycles */
}

bool compare_on_board(void (*old_fn)(void), void (*new_fn)(void)) {
    void (*const fn[2])(void) = { old_fn, new_fn };
    if (!cycles_init()) return false;
    fn[0]();                                           /* not recorded */
    fn[1]();
    for (unsigned r = 0; r < ROUNDS; r++)
        for (unsigned k = 0; k < 2; k++) {
            unsigned i = (r + k) & 1;                  /* old new, new old, old new ... */
            used[r][i] = cycles_of(fn[i]);
        }
    for (unsigned r = 0; r < ROUNDS; r++)              /* print after the last measurement */
        printf("%" PRIu32 " %" PRIu32 "\n", used[r][0], used[r][1]);
    return true;
}
```

```bash
python3 compare.py --file runs.txt      # the lines the board printed
```

함수를 부르고 시계를 읽는 비용이 양쪽에 똑같이 들어가므로, 아주 짧은 함수는 차이가 실제보다 작게 보입니다. 그런 함수는 안에서 여러 번 되풀이하게 만듭니다. 32비트 카운터라 한 번에 재는 구간은 한 바퀴를 넘지 않아야 합니다. 168 MHz에서 약 25초입니다. 가짜 시계를 넣어 PC에서 순서와 출력을 확인했고, Cortex-M4용으로 컴파일했습니다. 보드에서 재지는 않았습니다.

## 빨라진 이유가 내가 고친 것이 아닐 때

구간이 분명히 `faster`여도 이유는 다를 수 있습니다. Mytkowicz 등이 2009년에 낸 논문은 오브젝트 파일을 링크하는 순서나 환경 변수의 길이만 바꿔도 결과가 달라지고, 결론이 뒤집힐 만큼 클 때도 있음을 보였습니다. 코드와 스택이 놓이는 주소가 달라지기 때문입니다. 코드를 한 줄 고쳐도 뒤에 오는 함수의 주소는 모두 바뀝니다. 아무리 여러 번 재도 이 차이는 사라지지 않습니다. 두 실행 파일의 주소는 늘 그대로이기 때문입니다.

확인하는 방법은 둘입니다. 고치지 않은 함수까지 함께 빨라졌는지 보고, 링크 순서를 바꿔 빌드해도 같은 판정이 나오는지 봅니다. 그리고 [1-01](/blog/embedded/performance-engineering/part1-01-methodology#최적화-하나를-고치고-다시-잽니다)처럼 두 프로그램의 **답이 같은지**도 확인합니다.

## 이미 있는 도구

C++ 함수 하나를 잴 때는 [Google Benchmark](https://github.com/google/benchmark)가 편합니다. 앞의 `memcpy`를 잰 코드입니다. 몇 번 되풀이할지는 라이브러리가 정하고, `DoNotOptimize`와 `ClobberMemory`가 앞에서 본 사라짐을 막습니다.

```cpp title="gbench.cc"
#include <benchmark/benchmark.h>
#include <cstring>
#include <cstdint>

static void BM_memcpy_1k(benchmark::State& state) {
    static uint8_t src[1024], dst[1024];
    for (auto _ : state) {
        std::memcpy(dst, src, sizeof(src));
        benchmark::DoNotOptimize(dst);
        benchmark::ClobberMemory();
    }
    state.SetBytesProcessed(int64_t(state.iterations()) * sizeof(src));
}
BENCHMARK(BM_memcpy_1k);
BENCHMARK_MAIN();
```

```bash
g++ -O2 gbench.cc -o gbench -lbenchmark -lpthread
./gbench --benchmark_repetitions=20 --benchmark_enable_random_interleaving=true
```

두 번째 옵션은 한 파일 안의 여러 벤치마크를 섞어서 잽니다. 두 구현을 함께 등록하면 몰아서 재는 문제를 피합니다.

이 라이브러리에도 두 결과를 비교하는 `compare.py`가 있습니다. Mann-Whitney U 검정으로 p값을 냅니다. **p값은 둘이 사실 같을 때 이만큼이거나 더 큰 차이가 우연히 나올 확률**입니다. 앞의 A와 A2는 0.12, A와 B는 4.3×10⁻⁸이었습니다. 0.12는 "같다"는 증명이 아니라 다르다고 할 근거가 모자란다는 뜻입니다. 반대로 p가 아주 작아도 차이가 크다는 뜻은 아닙니다. 많이 재면 0.1% 차이도 p가 작아집니다. 그래서 이 글의 도구는 p값 대신 차이의 구간을 보여 줍니다.

공개된 벤치마크는 하는 일이 다릅니다. 내 코드가 아니라 칩이나 컴파일러를 비교합니다.

| 이름 | 쓸 때 | 조심할 것 |
|---|---|---|
| CoreMark | MCU 후보를 좁힘 | 성능 실행과 검증 실행을 둘 다 함. 규칙과 보고 형식은 [1-02](/blog/embedded/performance-engineering/part1-02-metrics#coremark와-dmips) |
| Dhrystone (DMIPS) | 옛 데이터시트를 읽음 | 소스의 주석부터 컴파일러가 일부 문장을 지울 수 있으니 어셈블리를 확인하라고 적음 |
| SPEC CPU | 서버와 PC의 CPU를 비교 | CPU 2017은 2026년 11월에 은퇴했고 후속은 CPU 2026 |

## CI에서 돌릴 때

CI(Continuous Integration, 변경할 때마다 자동으로 빌드하고 시험하는 것)에서는 지난번에 저장한 숫자와 비교하지 않습니다. 그 사이 서버도 부하도 달라졌으니 몰아서 재는 것과 같습니다. **고치기 전 커밋과 고친 커밋을 같은 서버에서 둘 다 빌드해** 번갈아 잽니다.

```bash
python3 compare.py --rounds 40 --limit 5 ./bench-main ./bench-branch
```

끝날 때의 값은 `faster`와 `within the limit`이 0, `slower`가 1, `cannot tell`과 실행 실패가 2입니다. 1은 막고, 2는 막지 않되 눈에 띄게 남깁니다. 2에는 두 가지가 섞여 있으니 출력으로 구별합니다. `cannot tell`이면 판정 줄이 나오고, 실행에 실패하면 표준 오류에 이유만 나옵니다. 판정 줄이 없는 2는 막습니다. 그러지 않으면 벤치마크가 고장 난 채로 계속 통과합니다.

## 결과가 이상할 때

| 보이는 것 | 먼저 의심할 것 | 확인 |
|---|---|---|
| 시간이 0이거나 너무 짧음 | 컴파일러가 일을 지움 | 두 시계 읽기 사이의 어셈블리 |
| 자기 자신과 비교해도 차이가 남 | 환경의 흔들림, 한쪽만 먼저 재는 순서 | `compare.py ./old ./old` |
| 값이 두 무리로 나뉨 | 코어 이동, 클록 변화, 주기적인 인터럽트 | CPU를 고정하고 다시 봄 |
| 첫 번째만 느림 | 페이지 fault, 빈 캐시 | 회마다 찍어 봄 |
| 고치지 않은 함수도 빨라짐 | 코드의 위치 | 링크 순서를 바꿔 다시 잼 |
| 벤치마크는 빨라졌는데 제품은 그대로 | 그 함수가 차지하는 비율이 작음, 입력이 다름 | [1-07의 Amdahl 계산](/blog/embedded/performance-engineering/part1-07-modeling#먼저-전체에서-차지하는-비율을-봅니다-amdahl의-법칙) |

결과를 남길 때는 숫자 옆에 하드웨어와 클록, 컴파일러와 플래그, 입력, 잰 횟수, 구간을 적습니다. 하나라도 빠지면 다음 사람이 다른 값을 얻었을 때 무엇이 달라졌는지 알 수 없습니다.

## 전체 코드

`compare.py`와 같은 폴더에 두고 실행합니다. 난수의 시작값을 고정했으므로 앞의 출력이 그대로 나옵니다.

```python title="simulate.py"
"""Invented run times with a known answer: how often is each way of comparing right?"""
import random
from statistics import median
from compare import judge

def runs(change, noise, one_by_one, n=20):
    order = [i % 2 for i in range(2 * n)] if one_by_one else [0] * n + [1] * n
    out = ([], [])
    for step, which in enumerate(order):
        t = 100 * (1 + change * which) * random.gauss(1, 0.01)
        if noise == "drift": t *= 1 + 0.05 * step / (2 * n)     # the machine gets 5% slower
        if noise == "two speeds" and random.random() < 0.3: t *= 2
        out[which].append(t)
    return out

def by_median(old, new):
    r = median(new) / median(old) - 1
    return "faster" if r < -0.02 else "slower" if r > 0.02 else "within the limit"

def by_rounds(old, new):
    return judge([b / a for a, b in zip(old, new)], 0.02)

def table(rows):
    print(f"{'':39}  faster  within  slower  cannot tell")
    for name, method, args in rows:
        count = {}
        for _ in range(2000):
            verdict = method(*runs(*args))
            count[verdict] = count.get(verdict, 0) + 1
        print(f"{name:39}" + "".join(f"{count.get(v, 0) / 20:7.1f}%" for v in
              ("faster", "within the limit", "slower", "cannot tell")))

random.seed(1)
print("old and new are the same program")
table([(f"{noise:11} {name}", method, (0.0, noise, order))
       for noise in ("steady", "drift", "two speeds")
       for name, order, method in (("old x20, new x20, medians", False, by_median),
                                   ("old new old new, medians", True, by_median),
                                   ("old new old new, interval", True, by_rounds))])
print("\ntwo speeds, old new old new, interval")
table([(f"{n} rounds, new is {'the same' if change == 0 else '5% faster'}", by_rounds, (change, "two speeds", True, n))
       for change in (0.0, -0.05) for n in (10, 20, 40, 80)])
```

## 정리

- 같은 프로그램끼리 먼저 비교해 내 환경에서 구분할 수 있는 차이를 압니다.
- 몰아서 재지 않고 번갈아 잽니다. 몰아서 재면 순서를 재게 됩니다.
- 중앙값 두 개가 아니라 비율의 구간으로 판정하고, 경계에 걸치면 모른다고 적습니다.
- 재려던 코드가 남아 있는지, 첫 번째 값을 버려도 되는지 확인합니다.
- 구간이 분명해도 코드의 위치 때문일 수 있습니다. 링크 순서를 바꿔도 같은지 봅니다.

## 관련 항목

- [1-01: 성능 분석 방법론](/blog/embedded/performance-engineering/part1-01-methodology) — 무엇을 고칠지 정하기
- [1-03: 측정 도구](/blog/embedded/performance-engineering/part1-03-measurement) — 시계의 눈금과 재는 비용
- [1-05: 실시간 성능 분석](/blog/embedded/performance-engineering/part1-05-realtime) — 평균이 아니라 최악이 문제일 때

## 참고 자료

- T. Mytkowicz 외, "Producing Wrong Data Without Doing Anything Obviously Wrong!", ASPLOS 2009
- Google Benchmark v1.9.1: [`docs/tools.md`](https://github.com/google/benchmark/blob/v1.9.1/docs/tools.md), [`docs/random_interleaving.md`](https://github.com/google/benchmark/blob/v1.9.1/docs/random_interleaving.md)
- Linux 6.12: `Documentation/admin-guide/pm/cpufreq.rst`, `kernel-parameters.txt`의 `isolcpus`, `sysctl/kernel.rst`의 `randomize_va_space`
- [EEMBC CoreMark의 실행 규칙](https://github.com/eembc/coremark/blob/main/README.md)
- [Dhrystone C 2.2 헤더](https://github.com/riscv-software-src/riscv-tests/blob/master/benchmarks/dhrystone/dhrystone.h) (riscv-tests)
- [SPEC CPU 2017](https://www.spec.org/cpu2017/)

## 다음 글

[1-07: 성능 모델링](/blog/embedded/performance-engineering/part1-07-modeling) — 고치기 전에 얼마나 빨라질 수 있는지 계산합니다.
