---
title: "프로파일링 기법 개요 — Sampling vs Instrumentation·PGO·LTO"
slug: "embedded/performance-engineering/part1-08-profiling-overview"
date: 2026-04-23T09:08:00
description: "같은 프로그램에서 두 프로파일러가 서로 다른 함수를 범인으로 지목합니다. sampling과 instrumentation을 직접 만들어 어느 쪽이 왜 틀리는지 확인하고, 상황에 맞는 도구를 고릅니다. PGO와 LTO가 프로파일과 어떻게 얽히는지도 봅니다."
series: "Embedded Performance Engineering"
seriesOrder: 8
tags: [profiling, sampling, instrumentation, gprof, perf, pgo, lto]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **어디서 시간을 쓰는지는 sampling으로, 몇 번 불렸는지는 instrumentation으로 봅니다.** 짧은 함수를 자주 부르는 프로그램에 계측을 넣으면 재는 비용이 결과를 뒤집습니다. 믿기 전에 표본 수와 느려진 정도를 확인합니다.

## 두 도구가 다른 범인을 지목합니다

프레임을 받아 두 가지 일을 하는 프로그램이 있습니다. 프레임의 바이트마다 짧은 함수 `add_byte()`를 불러 체크섬을 만들고, 프레임마다 한 번 `sort_samples()`로 표본 250개를 정렬합니다. 어느 쪽을 고쳐야 할까요?

두 가지 방법으로 쟀습니다.

| 방법 | `sort_samples` | `add_byte` | `main` | 실행 시간 |
|---|---:|---:|---:|---:|
| 주기적으로 멈춰 보기(sampling) | 52.3% | 21.5% | 25.2% | 5.57초(열 배 긴 실행) |
| 함수마다 시계 읽기(instrumentation) | 5.0% | 40.8% | 54.1% | 6.09초 |

첫째 줄을 믿으면 정렬을, 둘째 줄을 믿으면 체크섬을 고칩니다. 둘 다 맞을 수는 없습니다.

이 프로그램은 두 일을 하는 구간의 시간을 스스로도 잽니다. 아무 도구도 붙이지 않으면 0.57초가 걸리고 **체크섬 46%, 정렬 54%** 입니다. sampling이 맞았습니다. `add_byte`와, 그것을 부르는 `main`의 반복문을 더하면 46.7%입니다. instrumentation을 붙인 쪽은 정렬이 5%라고 했을 뿐 아니라 프로그램을 10배 넘게 느리게 만들었습니다.

이 글은 두 방법이 각각 언제 틀리는지 보고, 무엇을 알고 싶을 때 어떤 도구를 쓸지 정합니다. 측정은 Apple M2 Pro, macOS 27.2.1, Apple clang 21.0.0 `-O2`에서 했습니다. 프로파일러 두 개는 각각 50줄이 안 되어 [글 끝](#코드)에 모두 실었습니다. 원리를 보려고 만든 것이고, 실제 일에는 뒤의 표에 있는 도구를 씁니다.

## Sampling Profiling

타이머를 켜 두고 주기적으로 프로그램을 멈춰, 그 순간 실행하던 주소를 적습니다. 끝나면 주소를 함수별로 모아 셉니다. 오래 걸리는 함수일수록 자주 걸립니다.

```c
static void on_timer(int signo, siginfo_t *info, void *context) {
    /* pc: the address the program was about to run */
    if (count < MOST) where[count++] = pc;
}
```

프로그램을 고치지 않고, 느려지는 정도도 표본 수에만 달려 있습니다. 함수가 몇 번 불리든 상관없습니다. 위에서 sampling을 붙인 실행 시간은 붙이지 않은 것과 구별되지 않았습니다.

### 표본 수가 정확도를 정합니다

대신 이것은 추정입니다. 같은 프로그램을 기본 길이(0.57초)로 열 번 돌리니 표본이 81~98개 모였고, `sort_samples`의 비율은 **46.2%에서 58.9%까지** 흔들렸습니다. 참값은 54%입니다. 한 번만 돌리고 "고쳤더니 54%에서 47%로 줄었다"고 하면 틀립니다.

얼마나 흔들릴지는 미리 계산할 수 있습니다. 표본이 $n$개이고 참 비율이 $p$이면 표준 오차는 $\sqrt{p(1-p)/n}$입니다. 백 번 가운데 95번쯤은 그 두 배 안에 듭니다.

| 표본 수 | 비율 54%인 함수 | 비율 5%인 함수 |
|---:|---:|---:|
| 50 | ±14%p | ±6%p |
| 84 | ±11%p | ±5%p |
| 850 | ±3%p | ±1.5%p |
| 5,000 | ±1.4%p | ±0.6%p |

표는 계산값입니다. 표본이 서로 영향을 주지 않는다고 본 것이라, 타이머와 박자가 맞는 주기적인 일이 있으면 더 틀릴 수 있습니다. `perf`에서 1000 대신 999 Hz를 쓰는 관습은 이런 박자를 피하려는 것입니다. 5%짜리 함수가 정말 줄었는지 보려면 표본이 수천 개는 있어야 합니다.

**받은 표본 수도 확인합니다.** 이 프로파일러는 초당 1,000개를 요청했지만 macOS는 160개쯤만 줬습니다. 요청한 값으로 계산했다면 정확도를 실제보다 두 배 넘게 좋게 봤을 것입니다. `perf report`는 첫 줄에 `Samples:`로 알려 줍니다.

### 보이지 않는 것

- **기다리는 시간이 빠집니다.** 여기서 쓴 `ITIMER_PROF`는 CPU를 쓰는 동안만 갑니다. 파일이나 lock을 기다리며 자는 시간에는 표본이 없습니다. 실행 시간은 긴데 CPU를 적게 쓴다면 [off-CPU 분석](/blog/embedded/performance-engineering/part5-05-flamegraph#off-cpu-flamegraph)으로 넘어갑니다.
- **몇 번 불렸는지 모릅니다.** 21.5%가 짧은 호출 1억 번인지 긴 호출 한 번인지 구별되지 않습니다.
- **드문 일은 놓칩니다.** 1초에 한 번 1 ms 걸리는 일은 전체의 0.1%입니다. 평균은 멀쩡한데 가끔 늦는 문제에는 [tracer](/blog/embedded/performance-engineering/part5-03-ftrace)를 씁니다.

## Instrumentation Profiling

컴파일러에게 함수의 시작과 끝마다 내 함수를 부르게 합니다. `-finstrument-functions`를 주면 GCC와 Clang이 `__cyg_profile_func_enter()`와 `__cyg_profile_func_exit()` 호출을 넣습니다. 이렇게 끼워 넣은 함수를 hook, 재는 코드를 넣는 일을 계측(instrumentation)이라고 합니다. 여기서는 hook이 시계를 읽어 함수마다 걸린 시간과 횟수를 모읍니다.

```text
$ ./app-hooked
   self       calls
   0.1%      120000  now
  40.8%   160000000  add_byte
   5.0%       40000  sort_samples
  54.1%           1  main
took 6.09 s: bytes 95%, sort 5%   (1277152392 88590)
```

**횟수는 정확합니다.** 프레임 4만 개에 4,000바이트씩이니 1억 6천만 번이 맞습니다. sampling은 알려 줄 수 없는 값입니다.

**시간은 틀렸습니다.** `add_byte()`는 명령 몇 개면 끝나는데, 부를 때마다 시계를 두 번 읽습니다. 늘어난 시간을 호출 수로 나누면 한 번에 약 34 ns입니다. 그 비용의 일부는 두 시계 사이에 끼어 `add_byte`의 것으로, 나머지는 부른 쪽인 `main`의 것으로 적힙니다. 40,000번밖에 안 불린 `sort_samples`에는 거의 붙지 않습니다. 그래서 **자주 불리는 짧은 함수가 실제보다 커 보입니다.**

내 프로그램에 써도 되는지는 횟수로 어림합니다. 한 번에 34 ns일 때의 계산값입니다.

| 초당 호출 수 | 늘어나는 시간 |
|---:|---:|
| 1만 | 0.03% |
| 10만 | 0.3% |
| 100만 | 3.4% |
| 1,000만 | 34% |

34 ns는 이 Mac에서 이 hook을 쓸 때의 값이므로, 쓸 장치에서 붙인 것과 뗀 것의 실행 시간을 재서 구합니다. 느려진 정도가 몇 % 안이면 시간도 믿을 만합니다. 그보다 크면 횟수만 쓰거나, 의심하는 함수 몇 개에만 붙입니다. 시계 대신 횟수만 세는 hook은 훨씬 싸지만, 그래도 공짜는 아닙니다.

hook 함수에는 `no_instrument_function` 속성을 붙입니다. 붙이지 않고 hook까지 같은 옵션으로 빌드하면 hook이 자기를 끝없이 부릅니다. 이 글의 `hooks.c`는 스레드 하나만 다룹니다.

## Self vs Children (Inclusive vs Exclusive)

프로파일러는 함수마다 숫자를 두 개 보여 줍니다.

- **self(exclusive)**: 그 함수 자신의 코드에서 쓴 시간. 앞의 표가 모두 이것입니다.
- **children(inclusive)**: 그 함수와, 그 함수가 부른 모든 것에서 쓴 시간.

앞의 예제에서 `sort_samples`와 `add_byte`는 다른 함수를 부르지 않으므로 self와 inclusive가 같습니다. `main`은 self가 25.2%지만 inclusive는 100%입니다. 모든 일이 `main` 아래에서 일어나기 때문입니다. inclusive가 크다고 그 함수를 고치면 안 됩니다. **고칠 코드는 self가 큰 곳**에서, **덜 불러도 되는 일은 inclusive가 큰 곳**에서 찾습니다.

inclusive를 알려면 멈춘 순간의 주소뿐 아니라 누가 불렀는지까지 적어야 합니다. `perf record -g`가 그 일을 하고, 결과를 한 장으로 펼친 그림이 [flamegraph](/blog/embedded/performance-engineering/part5-05-flamegraph)입니다. 이름이 비슷해 잘못 읽는 열도 있습니다. `gprof`의 `cumulative seconds`는 inclusive가 아니라, [표에서 그 줄까지의 self를 더한 값](https://sourceware.org/binutils/docs/gprof/Flat-Profile.html)입니다.

## 무엇을 알고 싶은지로 고릅니다

| 알고 싶은 것 | 도구 | 방식과 주의할 점 |
|---|---|---|
| Linux에서 어느 함수가 CPU를 쓰나 | [`perf record`](/blog/embedded/performance-engineering/part5-01-perf-basics) | sampling. 처음 쓸 도구 |
| 함수가 몇 번 불렸나 | `valgrind --tool=callgrind`, `gprof` | callgrind는 명령 수를 셈. 시간이 아님 |
| 시간이 흔들려 작은 차이가 안 보임 | callgrind의 명령 수 | 캐시와 분기의 영향은 빠짐 |
| 커널 안에서 무슨 일이 언제 일어났나 | [ftrace](/blog/embedded/performance-engineering/part5-03-ftrace) | 기록할 함수를 좁혀야 느려지지 않음 |
| 돌고 있는 시스템에서 조건을 걸어 세기 | [bpftrace, BCC](/blog/embedded/performance-engineering/part5-04-ebpf) | 커널이나 프로그램의 원하는 지점에 짧은 코드를 붙임 |
| RTOS에서 태스크가 언제 바뀌었나 | SystemView, Tracealyzer | 스케줄러의 hook에서 기록. 어느 함수가 느린지는 모름 |
| 보드에서 한 구간이 얼마나 걸리나 | [DWT 카운터, GPIO](/blog/embedded/performance-engineering/part5-07-baremetal-profiling) | 구간을 직접 정함 |

`gprof`는 두 방법을 섞은 도구입니다. `-pg`로 빌드하면 호출 횟수는 계측으로 정확히 세고, 시간은 [따로 뜬 표본](https://sourceware.org/binutils/docs/gprof/Implementation.html)으로 추정합니다. 그러니 `calls` 열과 시간 열의 믿을 만한 정도가 다릅니다.

Linux에서 앞의 예제를 직접 비교하려면 이렇게 합니다. 이 글의 숫자는 macOS에서 얻은 것입니다. 같은 컴퓨터의 Debian 13 가상 머신(커널 6.12, GCC 14.2)에서도 결론은 같았습니다. 프로그램이 직접 잰 `sort`는 45%이고, `perf`는 44.5%, 글의 sampling 프로파일러는 44.3%를 가리켰습니다. 계측을 붙이면 `sort`가 4%로 줄어 보였습니다. callgrind는 명령의 수를 세므로 72%로, 시간과 다릅니다.

```bash
cc -O2 -g app.c parts.c -o app
perf record -e cpu-clock -F 999 -g -- ./app 400000     # sampling
perf report --stdio --no-children -g none
valgrind --tool=callgrind ./app 400                    # counts instructions, very slow: fewer frames
```

위의 가상 머신에서 `perf report`가 보여 준 줄입니다. 첫째 칸이 이 글의 self이고, 큰 것부터 봅니다.

```text
    44.45%  app      app               [.] sort_samples
    28.18%  app      app               [.] add_byte
    26.76%  app      app               [.] main
```

보드에는 이런 도구가 없을 때가 많습니다. 원리는 같으므로 만들 수 있습니다. 타이머 인터럽트가 스택에 저장된 복귀 주소를 배열에 적으면 sampling입니다. 다만 그 타이머보다 우선순위가 같거나 높은 ISR 안은 멈출 수 없어 보이지 않습니다.

## 릴리스 빌드를 재면 이름이 사라집니다

`-O0`으로 빌드하면 함수가 모두 남아 보기 좋지만, 실제로 나갈 코드와 다른 것을 잽니다. 그래서 릴리스와 같은 최적화로 잽니다. 이때 함수가 다른 함수 안으로 합쳐지면(inline) 프로파일에서 이름이 없어집니다.

### Link-Time Optimization (LTO)

LTO는 링크할 때 여러 파일을 한꺼번에 다시 최적화해, 다른 파일의 함수까지 합칩니다. `-flto`를 붙이고 같은 프로파일러로 잰 결과입니다.

```text
$ cc -O2 -flto app.c parts.c sampler.c -o app-lto && ./app-lto 400000
853 samples
 99.5%  main
took 5.03 s: bytes 46%, sort 54%   (810021149 64172)
```

5.57초가 5.03초로 빨라졌고, `add_byte`와 `sort_samples`는 `main`에 합쳐져 사라졌습니다. 프로파일이 틀린 것은 아니지만 쓸모가 없습니다. 이럴 때는 두 가지를 합니다.

- **`-g`를 붙여 빌드합니다.** 디버그 정보에는 합쳐진 함수의 이름과 줄이 남습니다. `perf annotate`나 `addr2line -i`로 주소가 원래 어느 줄인지 봅니다. `-g`는 만들어지는 명령을 바꾸지 않습니다.
- **LTO를 끈 빌드로 후보를 찾고, 효과는 LTO를 켠 빌드로 잽니다.** 나갈 것은 뒤의 것이기 때문입니다.

> ⚠️ 펌웨어에 `-flto`를 켤 때는 벡터 테이블을 확인합니다. 코드에서 아무도 부르지 않는 변수라, 링커 스크립트에 `KEEP(*(.vectors))`가 있어도 **그 전에 컴파일러가 지울 수 있습니다.**

작은 Cortex-M4 이미지를 Arm GCC 14.2로 빌드해 확인했습니다. `vectors`에 `section(".vectors")` 속성만 있을 때 `-flto`를 켜자 테이블이 사라지고 그 자리인 `0x08000000`에 `reset()`의 코드가 왔습니다. 이 상태로는 부팅하지 못합니다. `__attribute__((used, section(".vectors")))`로 바꾸자 돌아왔습니다. `used`는 컴파일러에게, `KEEP`은 [링커에게](/blog/embedded/modern-recipes/part3-04-linker-script-basics#used는-링커를-막지-못합니다) 하는 말이라 둘 다 필요합니다. 용량이 얼마나 주는지는 [Modern Recipes 8-10](/blog/embedded/modern-recipes/part8-10-code-size-optimization)에 있습니다.

## Profile-Guided Optimization (PGO)

지금까지는 사람이 프로파일을 읽었습니다. PGO는 **컴파일러가 읽습니다.** 계측한 프로그램을 한 번 돌려 어느 분기가 자주 가는지 모으고, 그것을 보고 다시 컴파일합니다. 자주 가는 길을 곧게 펴고 드문 길은 옆으로 치웁니다.

메시지 종류를 `if`로 하나씩 비교하는 함수를 예로 씁니다. 메시지의 97%가 마지막 종류라 늘 다섯 번을 비교하고 나서야 맞습니다.

```bash
gcc -O2 decode.c -o decode-plain
gcc -O2 -fprofile-generate decode.c -o decode       # 1. build with counters
./decode 100                                        # 2. run it on typical input, which writes decode.gcda
gcc -O2 -fprofile-use -Werror=missing-profile decode.c -o decode     # 3. same output name as in step 1
```

GCC 16.2로 만들어 번갈아 일곱 번씩 잰 중앙값입니다. macOS의 `gcc`는 이름만 같은 clang이고 프로파일 형식이 다르므로, 따로 설치한 GCC를 `gcc-16` 같은 이름으로 부릅니다.

| 실제 입력 | 그냥 `-O2` | PGO | 차이 |
|---|---:|---:|---:|
| 마지막 종류가 97%(학습과 같음) | 0.209초 | 0.180초 | 14% 빨라짐 |
| 마지막 종류가 없음 | 0.930초 | 1.025초 | **10% 느려짐** |

둘째 줄이 중요합니다. 학습할 때 드물었던 길이 실제로는 자주 가는 길이면 PGO는 손해입니다. **학습에 쓴 입력이 실제와 닮아야 합니다.** 입력이 바뀔 수 있다면 두 경우를 모두 잽니다.

놓치기 쉬운 실수도 있습니다. 1번과 3번의 출력 이름이 다르면 GCC가 기록 파일을 찾지 못하는데, 기본으로는 `profile count data file not found` 경고만 내고 성공합니다. PGO를 했다고 믿지만 프로파일은 쓰이지 않은 것입니다. 위의 `-Werror=missing-profile`은 이것을 오류로 바꿉니다.

보드에서는 기록 파일을 쓸 곳이 없어 1번과 2번이 그대로는 되지 않습니다. PC에서 돌릴 수 있는 계산 코드라면 PC에서 분기 비율만 확인하고, 자주 가는 비교를 앞으로 옮기는 것으로도 같은 일을 할 수 있습니다.

## 프로파일을 믿기 전에

1. **표본이 몇 개인가.** 보려는 비율의 오차를 계산합니다. 두 번 재서 순위가 같은지도 봅니다.
2. **재느라 얼마나 느려졌나.** 도구를 뗀 실행 시간과 비교합니다. 몇 %를 넘으면 시간 비율을 믿지 않습니다.
3. **실제 시간과 CPU 시간이 비슷한가.** 다르면 기다리는 시간이 있고, CPU 프로파일에는 없습니다.
4. **릴리스와 같은 옵션인가.** 이름이 사라졌으면 `-g`를 더합니다.
5. **고친 뒤 도구 없이 다시 쟀나.** 프로파일은 어디를 고칠지를 알려 줍니다. 얼마나 빨라졌는지는 [1-06](/blog/embedded/performance-engineering/part1-06-benchmark)의 방법으로 잽니다.

처음의 표도 이 순서로 가려집니다. 둘째 줄은 2번에서 탈락합니다. 0.57초짜리가 6.09초가 됐습니다.

## 정리

- sampling은 표본 수만큼 정확하고, instrumentation은 호출 수만큼 느려집니다. 시간은 앞의 것으로, 횟수는 뒤의 것으로 봅니다.
- 도구를 붙인 실행 시간이 크게 늘었다면 그 시간 비율은 도구를 잰 것입니다.
- 고칠 코드는 self가 큰 곳에서 찾습니다.
- PGO는 학습한 입력에만 맞습니다. 다른 입력에서는 느려질 수 있습니다.

## 코드

### 예제 프로그램

`add_byte()`와 `sort_samples()`를 다른 파일에 둔 것은 LTO 없이는 합쳐지지 않게 하려는 것입니다.

```c title="parts.c"
#include <stdint.h>
#include <string.h>

uint32_t add_byte(uint32_t sum, uint8_t byte) {         /* short, called for every byte */
    sum = (sum << 5 | sum >> 27) ^ byte;
    return sum * 0x9e3779b1u;
}

void sort_samples(int *a, int n) {                      /* long, called once for each frame */
    for (int i = 1; i < n; i++) {
        int v = a[i], k = i;
        for (; k > 0 && a[k - 1] > v; k--) a[k] = a[k - 1];
        a[k] = v;
    }
}
```

```c title="app.c"
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <time.h>

uint32_t add_byte(uint32_t sum, uint8_t byte);
void sort_samples(int *a, int n);

enum { BYTES = 4000, SAMPLES = 250 };

static double now(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC_RAW, &t);
    return (double)t.tv_sec + (double)t.tv_nsec / 1e9;
}

int main(int argc, char **argv) {
    int frames = argc > 1 ? atoi(argv[1]) : 40000;
    static uint8_t frame[BYTES];
    static int samples[SAMPLES];
    uint32_t sum = 1;
    double bytes_time = 0, sort_time = 0;
    for (int i = 0; i < BYTES; i++) frame[i] = (uint8_t)(i * 7);
    for (int f = 0; f < frames; f++) {
        double a = now();
        for (int i = 0; i < BYTES; i++) sum = add_byte(sum, frame[i]);
        for (int i = 0; i < SAMPLES; i++) samples[i] = (int)((sum ^ (uint32_t)i * 2654435761u) >> 8);
        double b = now();
        sort_samples(samples, SAMPLES);
        double c = now();
        bytes_time += b - a;
        sort_time += c - b;
    }
    printf("took %.2f s: bytes %.0f%%, sort %.0f%%   (%u %d)\n", bytes_time + sort_time,
           100 * bytes_time / (bytes_time + sort_time), 100 * sort_time / (bytes_time + sort_time), sum, samples[0]);
}
```

### 프로파일러 두 개

프로그램과 함께 링크하면 `main()` 앞에서 시작하고 끝난 뒤에 보고합니다. 1% 안팎의 작은 항목은 시계 함수 같은 것입니다.

```c title="sampler.c"
#define _GNU_SOURCE
#define _DARWIN_C_SOURCE
#include <dlfcn.h>
#include <signal.h>
#include <stdio.h>
#include <sys/time.h>

/* Link this file with a program: it asks for 1000 samples per CPU second and writes down where the program is. */
enum { MOST = 100000, NAMES = 32 };
static void *where[MOST];
static volatile sig_atomic_t count;

static void on_timer(int signo, siginfo_t *info, void *context) {
    (void)signo; (void)info;
    ucontext_t *u = context;
#if defined(__APPLE__) && defined(__aarch64__)
    void *pc = (void *)u->uc_mcontext->__ss.__pc;
#elif defined(__aarch64__)
    void *pc = (void *)u->uc_mcontext.pc;
#elif defined(__x86_64__) && defined(__linux__)
    void *pc = (void *)u->uc_mcontext.gregs[REG_RIP];
#else
#error "add the program counter of this system"
#endif
    if (count < MOST) where[count++] = pc;
}

__attribute__((constructor)) static void start(void) {
    struct sigaction action = {.sa_sigaction = on_timer, .sa_flags = SA_SIGINFO | SA_RESTART};
    sigaction(SIGPROF, &action, NULL);
    setitimer(ITIMER_PROF, &(struct itimerval){{0, 1000}, {0, 1000}}, NULL);
}

__attribute__((destructor)) static void stop(void) {
    setitimer(ITIMER_PROF, &(struct itimerval){{0, 0}, {0, 0}}, NULL);
    const char *name[NAMES];
    int hits[NAMES] = {0}, names = 0, total = count;
    for (int i = 0; i < total; i++) {
        Dl_info d;
        const char *s = dladdr(where[i], &d) && d.dli_sname ? d.dli_sname : "?";
        int k = 0;
        while (k < names && name[k] != s) k++;
        if (k == names) { if (names == NAMES) continue; name[names++] = s; }
        hits[k]++;
    }
    fprintf(stderr, "%d samples\n", total);
    for (int k = 0; k < names; k++)
        if (hits[k] * 200 > total) fprintf(stderr, "%5.1f%%  %s\n", 100.0 * hits[k] / total, name[k]);
}
```

```c title="hooks.c"
#define _GNU_SOURCE
#include <dlfcn.h>
#include <stdint.h>
#include <stdio.h>
#include <time.h>

/* Link this file with code built with -finstrument-functions. One thread only. */
#define PLAIN __attribute__((no_instrument_function))
enum { DEPTH = 64, NAMES = 32 };
static struct { void *function; uint64_t start, inside; } stack[DEPTH];
static struct { void *function; uint64_t self; long calls; } table[NAMES];
static int depth;

PLAIN static uint64_t now(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC_RAW, &t);
    return (uint64_t)t.tv_sec * 1000000000u + (uint64_t)t.tv_nsec;
}

PLAIN void __cyg_profile_func_enter(void *function, void *caller) {
    (void)caller;
    if (depth < DEPTH) { stack[depth].function = function; stack[depth].inside = 0; stack[depth].start = now(); }
    depth++;
}

PLAIN void __cyg_profile_func_exit(void *function, void *caller) {
    (void)caller;
    uint64_t end = now();
    if (--depth >= DEPTH) return;
    uint64_t took = end - stack[depth].start;
    if (depth) stack[depth - 1].inside += took;             /* not the caller's own time */
    int k = 0;
    while (k < NAMES && table[k].function && table[k].function != function) k++;
    if (k == NAMES) return;
    table[k].function = function;
    table[k].self += took - stack[depth].inside;
    table[k].calls++;
}

PLAIN __attribute__((destructor)) static void report(void) {
    uint64_t all = 0;
    for (int k = 0; k < NAMES; k++) all += table[k].self;
    fprintf(stderr, "   self       calls\n");
    for (int k = 0; k < NAMES && table[k].function; k++) {
        Dl_info d;
        const char *s = dladdr(table[k].function, &d) && d.dli_sname ? d.dli_sname : "?";
        fprintf(stderr, "%6.1f%%  %10ld  %s\n", 100.0 * (double)table[k].self / (double)all, table[k].calls, s);
    }
}
```

```bash
cc -O2 app.c parts.c -o app && ./app
cc -O2 app.c parts.c sampler.c -o app-sampled && ./app-sampled 400000
cc -O2 -finstrument-functions app.c parts.c hooks.c -o app-hooked && ./app-hooked
```

macOS에서 확인했습니다. Linux에서는 프로파일러를 붙인 두 줄과 앞의 `-flto` 빌드에 `-rdynamic`을 더합니다. 그래야 `dladdr()`가 실행 파일 안의 함수 이름을 찾습니다. 빼면 이름이 `?`로 나옵니다. 넣어도 `static` 함수의 이름은 나오지 않습니다.

### PGO 예제

첫째 인자는 반복 횟수, 둘째는 마지막 종류의 비율(%)입니다. 표의 둘째 줄은 `./decode 2000 0`입니다.

```c title="decode.c"
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <time.h>

enum { COUNT = 100000 };
static uint8_t type[COUNT];
static uint32_t value[COUNT];

static uint32_t decode(uint32_t state, int t, uint32_t v) {
    if (t == 0) return state / (v | 1);                 /* start of a frame */
    if (t == 1) return state % (v | 1) + 7;             /* settings */
    if (t == 2) return (state ^ v) * 2654435761u >> 3;  /* time */
    if (t == 3) return (state << 7 | state >> 25) - v;  /* alarm */
    if (t == 4) return state * v + (state >> 16);       /* text */
    return state + (v ^ state >> 3);                    /* sample */
}

int main(int argc, char **argv) {
    int rounds = argc > 1 ? atoi(argv[1]) : 2000;
    int samples = argc > 2 ? atoi(argv[2]) : 97;        /* percent of messages of the last type */
    uint32_t x = 2463534242u, state = 1;
    for (int i = 0; i < COUNT; i++) {
        x ^= x << 13; x ^= x >> 17; x ^= x << 5;
        type[i] = (int)(x % 100) < samples ? 5 : (uint8_t)(x >> 8) % 5;
        value[i] = x;
    }
    struct timespec a, b;
    clock_gettime(CLOCK_MONOTONIC, &a);
    for (int r = 0; r < rounds; r++)
        for (int i = 0; i < COUNT; i++) state = decode(state, type[i], value[i]);
    clock_gettime(CLOCK_MONOTONIC, &b);
    printf("%.3f s (%u)\n", (double)(b.tv_sec - a.tv_sec) + (double)(b.tv_nsec - a.tv_nsec) / 1e9, state);
}
```

## 관련 항목

- [1-03: 측정 방법](/blog/embedded/performance-engineering/part1-03-measurement) — hook 안에서 읽는 시계의 눈금과 비용
- [1-07: 성능 모델링](/blog/embedded/performance-engineering/part1-07-modeling) — 프로파일의 비율로 고쳤을 때의 이득을 미리 계산하기
- [5-01: perf 기초](/blog/embedded/performance-engineering/part5-01-perf-basics) — 이 글의 sampling을 실제 도구로 하기
- [5-07: 베어메탈 프로파일링](/blog/embedded/performance-engineering/part5-07-baremetal-profiling) — 운영체제가 없는 보드에서 구간 재기

## 참고 자료

- GCC 14.2: [Instrumentation Options](https://gcc.gnu.org/onlinedocs/gcc-14.2.0/gcc/Instrumentation-Options.html), [Optimize Options](https://gcc.gnu.org/onlinedocs/gcc-14.2.0/gcc/Optimize-Options.html)
- GNU gprof: [Implementation of Profiling](https://sourceware.org/binutils/docs/gprof/Implementation.html), [The Flat Profile](https://sourceware.org/binutils/docs/gprof/Flat-Profile.html)
- POSIX: [`setitimer()`](https://pubs.opengroup.org/onlinepubs/9699919799/functions/getitimer.html)의 `ITIMER_PROF`

## 다음 글

Part 1이 끝났습니다. [2-01: 파이프라인](/blog/embedded/performance-engineering/part2-01-pipeline)부터는 프로파일이 가리킨 코드가 CPU 안에서 왜 느린지 봅니다.
