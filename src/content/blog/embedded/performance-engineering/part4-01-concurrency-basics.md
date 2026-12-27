---
title: "Concurrency 기초 — Concurrency vs Parallelism·Race·Memory Model"
slug: "embedded/performance-engineering/part4-01-concurrency-basics"
date: 2026-04-26T09:00:00
description: "일을 스레드 네 개로 나눴는데 결과는 틀리고, 고치니 하나일 때보다 열 배 넘게 느려집니다. 같은 카운터 프로그램을 네 가지로 고쳐 재면서 race condition, atomic의 비용, memory model이 필요한 순간을 구분합니다."
series: "Embedded Performance Engineering"
seriesOrder: 30
tags: [concurrency, parallel, race, memory-model]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **일을 나누는 것만으로는 빨라지지 않습니다. 나눈 일들이 같은 변수를 얼마나 자주 고치는지가 결과와 속도를 함께 정합니다.** 먼저 덜 공유하게 바꾸고, 남은 공유에만 atomic이나 lock을 씁니다.

## 어떤 문제를 푸는가

기록 2,000만 개를 검사해 잘못된 것의 수를 셉니다. 코어가 여럿이니 스레드(thread) 네 개로 나눴습니다. 기록 하나를 검사하는 일은 아주 짧습니다. 결과는 이렇습니다.

| 버전 | 기록당 시간 | 센 개수 |
|---|---:|---|
| 스레드 하나 | 1.22 ns | 맞음 |
| 넷이 `total`을 읽고, 더해서 쓰기 | 1.25 ns | **62.7~75.1%를 잃음** |
| 넷이 `atomic_fetch_add` | 14.03 ns | 맞음 |

두 번째 버전은 답이 틀렸습니다. 그것을 고친 세 번째 버전은 답은 맞는데 스레드 하나보다 열 배 넘게 느립니다. 코어를 네 배 썼는데 말입니다. **무엇을 잘못 나눴고, 어떻게 나누면 맞으면서 빨라질까요?**

시간은 Apple M2 Pro(macOS 27.2.1, Apple clang 21.0.0 `-O2`)에서 잰 중앙값입니다. 설정마다 아홉 번 쟀습니다. 다른 작업이 함께 도는 컴퓨터(1분 load average 4.4~7.9)라 흔들림이 크므로 뒤의 표에 범위를 함께 적습니다.

## 나누는 것과 동시에 하는 것

두 낱말을 구분하면 이야기가 쉬워집니다. **concurrency**(동시성)는 일을 독립적으로 진행할 수 있는 조각으로 *나누는 구조*입니다. **parallelism**(병렬성)은 그 조각들이 여러 코어에서 *실제로 동시에 도는 것*입니다. Go 블로그가 소개한 Rob Pike의 발표도 이렇게 나눕니다([Concurrency is not parallelism](https://go.dev/blog/waza-talk)).

코어가 하나인 MCU에서 task 셋을 번갈아 돌리면 concurrency만 있습니다. 코어를 늘리면 parallelism이 생길 *기회*가 옵니다. 기회가 속도가 되려면 조각들이 서로 기다리지 않아야 합니다. 세 번째 버전은 나누기는 했지만 매번 서로를 기다립니다.

## 왜 개수가 틀리나

두 번째 버전은 `total`을 읽고 쓰는 일을 따로 합니다.

```c
uint32_t old = atomic_load_explicit(&total, memory_order_relaxed);
atomic_store_explicit(&total, old + bad, memory_order_relaxed);
```

두 스레드가 같은 값을 읽으면 증가 하나가 사라집니다.

| 순서 | 스레드 1 | 스레드 2 | `total` |
|---|---|---|---:|
| 1 | 읽음 → 10 | | 10 |
| 2 | | 읽음 → 10 | 10 |
| 3 | 11을 씀 | | 11 |
| 4 | | 11을 씀 | 11 (12여야 함) |

실행 순서에 따라 결과가 달라지는 이런 잘못을 **race condition**이라고 합니다. 읽기와 쓰기가 각각 atomic이어도 막지 못합니다. 둘 사이에 틈이 있기 때문입니다.

비슷한 이름의 **data race**는 C 표준의 용어입니다([C11 초안 N1570](https://www.open-std.org/jtc1/sc22/wg14/www/docs/n1570.pdf) 5.1.2.4). 평범한 변수를 두 스레드가 동시에 건드리고 하나라도 쓰면 data race이고, 그 프로그램의 동작은 정의되지 않습니다. `total`을 `int`로 두고 `total++`를 하면 둘 다 해당합니다. 위 코드는 data race는 아니지만 여전히 틀립니다. 도구가 data race를 찾지 못했다고 안심할 수 없는 이유입니다.

**드물다고 넘길 수도 없습니다.** 기록 하나를 검사하는 데 약 1.7 µs가 걸리게 바꿔도 스레드 넷에서 2.7~10.7%를 잃었습니다. 읽기와 쓰기 사이의 틈은 그대로이고, 스레드들이 그 틈에서 겹치는 때가 드물어졌을 뿐입니다.

## 고쳤더니 왜 느려지나

`atomic_fetch_add`는 읽고 더하고 쓰기를 한 덩어리로 만듭니다. 개수는 언제나 맞습니다. 대신 한 순간에 한 코어만 그 값을 고칠 수 있습니다. 값이 든 캐시 라인이 코어 사이를 옮겨 다니고, 나머지는 차례를 기다립니다.

![코어 네 개의 시간 순서. 위: 기록 하나를 검사할 때마다 카운터를 고쳐서 서로 차례를 기다림. 아래: 각자 끝까지 세고 마지막에 한 번씩만 카운터를 고침](/images/blog/perf-eng/diagrams/part4-01-concurrency.svg)

그림의 두 쪽은 끝나는 시각이 비슷하지만 한 일의 양이 다릅니다. 위에서는 코어마다 기록을 두 개, 아래에서는 일곱 개를 검사했습니다. 고칠 것은 명령이 아니라 **공유하는 횟수**입니다. 세는 동안은 각자 자기 변수에 더하고, 끝에 한 번만 합칩니다.

```c
uint32_t mine = 0;
for (uint32_t i = first; i < last; i++)
    mine += is_bad(i);                    /* nobody else sees this variable */
atomic_fetch_add_explicit(&total, mine, memory_order_relaxed);
```

중간에 진행 상황을 보여 줘야 한다면 1,024개마다 한 번씩 더하는 절충도 있습니다. 네 가지를 모두 잰 결과입니다. 단위는 기록당 ns이고 괄호는 아홉 번의 최소와 최대입니다.

| 버전 | 스레드 1 | 스레드 2 | 스레드 4 | 개수 |
|---|---:|---:|---:|---|
| 읽고 쓰기를 따로 | 1.11 (1.08~1.35) | 1.13 (0.96~1.29) | 1.25 (0.69~1.31) | 틀림 |
| 매번 `atomic_fetch_add` | 2.06 (1.94~2.35) | 5.83 (4.87~7.01) | 14.03 (8.06~15.32) | 맞음 |
| 1,024개마다 | 1.54 (1.48~1.56) | 0.78 (0.76~0.87) | 0.44 (0.40~0.57) | 맞음 |
| 끝에 한 번 | 1.22 (1.19~1.27) | 0.62 (0.60~0.84) | 0.32 (0.31~0.55) | 맞음 |

아래 두 줄만 스레드를 늘릴수록 빨라집니다. 1,024개마다 합치는 쪽은 끝에 한 번보다 중앙값이 조금 느립니다. 스레드가 하나여서 기다릴 상대가 없을 때도 느리니, 서로 기다려서만 생긴 차이는 아닙니다. 그래도 스레드 넷에서 매번 atomic을 쓰는 것보다 서른 배쯤 빠릅니다. 공유를 완전히 없애지 않아도 된다는 뜻입니다.

각자의 합을 배열 `sum[thread]`에 두면 다시 느려질 수 있습니다. 변수는 달라도 같은 캐시 라인에 있으면 그 라인이 옮겨 다닙니다. 이것이 다음 편의 false sharing입니다. 위 코드처럼 지역 변수에 세면 피할 수 있습니다.

## 매번 atomic을 써도 될 때

"공유 카운터는 느리다"도 언제나 맞지는 않습니다. 기록 하나를 검사하는 시간만 늘려 다시 쟀습니다.

| 기록 하나의 일 | 매번 atomic: 스레드 1 → 4 | 끝에 한 번: 스레드 1 → 4 |
|---|---:|---:|
| 약 1 ns | 2.06 → 14.03 ns (6.8배 **느려짐**) | 1.22 → 0.32 ns |
| 약 130 ns | 127.23 → 71.10 ns (1.8배 빨라짐) | 130.39 → 33.27 ns |
| 약 1.7 µs | 1,748 → 458 ns (3.8배 빨라짐) | 1,732 → 455 ns |

일이 1.7 µs이면 두 방식의 차이가 측정의 흔들림에 묻힙니다. 스레드 넷에서 중앙값은 458과 455 ns로 1% 차이인데, 아홉 번의 범위는 454~512와 449~522 ns로 겹칩니다. 이때는 간단한 쪽을 씁니다. 경계가 몇 ns인지는 코어 수와 CPU에 따라 다릅니다. 숫자를 옮겨 쓰지 말고, **공유 변수를 한 번 고치고 다음에 고칠 때까지의 일이 얼마나 긴지** 먼저 봅니다.

## 순서까지 약속해야 할 때

지금까지 쓴 `memory_order_relaxed`는 그 변수 하나를 쪼개지지 않게 고친다는 것만 약속합니다. 카운터에는 충분합니다. 합계는 `pthread_join()` 뒤에 읽고, join이 그 전의 쓰기를 모두 보이게 해 주기 때문입니다.

join 없이 변수로 "다 됐다"를 알리면 이야기가 달라집니다. 먼저 평범한 `int`로 쓴 코드입니다.

```c
int ready, data;
int wait_plain(void) { while (!ready) {} return data; }
```

Apple clang 21.0.0 `-O2`가 만든 명령에는 **기다리는 반복이 없습니다.** `ready`를 읽지도 않고 `data`를 돌려줍니다. arm-none-eabi-gcc 16.2.0 `-O2 -mcpu=cortex-m4`는 `ready`를 한 번만 읽고, 0이면 영원히 돕니다. 둘 다 다른 스레드가 `ready`를 바꾼다고 볼 까닭이 없습니다. clang이 반복을 지운 데는 규칙이 하나 더 있습니다. C11은 조건이 상수가 아니고 입출력도 `volatile`도 atomic도 없는 반복이 언젠가 끝난다고 가정해도 된다고 정합니다(6.8.5 6항). 끝난다면 결과에 영향이 없는 반복이니 없애도 됩니다. 이 가정을 끄는 `-fno-finite-loops`를 주면 clang도 반복을 남기고, 거꾸로 GCC에 `-ffinite-loops`를 주면 반복이 사라집니다. data race가 있는 프로그램이라 어느 쪽도 컴파일러의 잘못이 아닙니다.

`ready`를 atomic으로 바꾸면 반복은 돌아옵니다. 하지만 relaxed라면 `ready`를 봤어도 `data`가 아직 안 보일 수 있습니다. 어떤 순서로 보일 수 있는지를 정한 약속이 **memory model**이고, 필요한 만큼 골라 씁니다.

| 하려는 일 | 고를 것 |
|---|---|
| 수만 셈 | `relaxed` |
| "앞의 데이터를 다 썼다"를 알림 | 쓰는 쪽 `release`, 읽는 쪽 `acquire` |
| 서로 자기 것을 쓰고 상대 것을 확인함 | 둘 다 `seq_cst` |

```c
/* producer */
data = 42;
atomic_store_explicit(&ready, 1, memory_order_release);
/* consumer */
while (!atomic_load_explicit(&ready, memory_order_acquire)) {}
use(data);                                /* sees 42 */
```

마지막 줄이 왜 따로 있는지는 재 보면 보입니다. 스레드 둘이 각자 자기 변수에 1을 쓰고 상대 변수를 읽습니다. 차례대로 실행된다면 적어도 한쪽은 1을 봐야 합니다. 100만 번씩 다섯 번 돌려 **둘 다 0을 본** 횟수입니다.

| 쓰기 / 읽기 | 둘 다 0 (다섯 번의 범위) |
|---|---:|
| `relaxed` / `relaxed` | 198,952~238,933 |
| `release` / `acquire` | 246,809~309,205 |
| `seq_cst` / `seq_cst` | 0 |

범위는 이 다섯 번의 것일 뿐이고, 다시 돌리면 벗어날 수 있습니다. 볼 것은 0인지 아닌지입니다.

코어는 쓴 값을 잠깐 쌓아 두고 다음 읽기를 먼저 끝낼 수 있습니다. `release`와 `acquire`는 데이터를 넘기는 약속이지 이 경우를 막는 약속이 아닙니다. "내 깃발을 세웠고 상대 깃발은 내려가 있으니 들어가도 된다"는 코드를 직접 짜면 둘이 함께 들어갑니다. 이런 코드는 직접 짜지 말고 lock을 씁니다.

`seq_cst`에서는 왜 0일까요? `seq_cst` 연산은 모두가 동의하는 한 줄의 순서에 놓이고, 각 스레드 안의 순서도 그 줄에서 지켜집니다. 네 연산을 한 줄로 세우면 맨 앞은 반드시 어느 한쪽의 쓰기입니다. 읽기는 자기 쓰기 뒤에만 올 수 있기 때문입니다. 그러면 상대의 읽기는 그 쓰기보다 뒤에 있으므로 1을 봅니다.

결과가 나오지 않았다고 안전한 것도 아닙니다. 컴파일러가 acquire 읽기에 `ldapr`을 골라서 이렇게 나왔고, `ldar`을 고르면 0번일 수도 있습니다. 명령마다의 차이와 x86, Cortex-M, `DMB`는 [4-08](/blog/embedded/performance-engineering/part4-08-memory-ordering)에서 다룹니다.

## 자주 하는 실수

> ⚠️ `volatile`로 해결하려 함

`volatile`은 컴파일러가 읽기와 쓰기를 없애지 못하게 할 뿐입니다. `volatile int total; total++;`는 여전히 읽기와 쓰기가 따로이고, 다른 데이터의 순서도 약속하지 않습니다.

> ⚠️ 틀린 버전의 속도를 목표로 삼음

두 번째 버전은 atomic보다 빨라 보입니다. 하지만 답의 절반 이상을 잃은 속도입니다. 병렬로 바꿀 때는 스레드 하나의 결과를 정답으로 두고 **개수를 먼저, 시간을 나중에** 비교합니다.

> ⚠️ 스레드가 많으면 빠르다고 보고 한 가지 수에서만 잼

스레드 1, 2, 4를 나란히 잽니다. 1에서 2로 갈 때 이미 느려졌다면 공유가 원인일 가능성이 큽니다. 일이 고르게 나뉘지 않았거나 메모리 대역폭이 먼저 찬 경우([2-08](/blog/embedded/performance-engineering/part2-08-memory-bandwidth))도 늘지 않으니, 공유를 빼 본 버전과 비교해 확인합니다.

## 정리

1. 스레드 하나의 결과를 정답으로 두고, 나눈 버전의 답이 맞는지 봅니다.
2. 스레드 1, 2, 4의 시간을 잽니다. 늘지 않으면 함께 고치는 변수를 찾습니다.
3. 각자 모아서 가끔 합칠 수 있으면 그렇게 합니다. 수를 세거나 더하는 일은 대부분 됩니다.
4. 합칠 수 없으면 공유를 남깁니다. 변수 하나면 atomic, 여러 변수가 함께 맞아야 하면 lock입니다. lock의 대기는 [4-03](/blog/embedded/performance-engineering/part4-03-lock-contention)에서 잽니다.
5. 값으로 다른 데이터의 완성을 알린다면 release와 acquire를 씁니다.

다음 편은 **False Sharing**입니다. 변수를 나눴는데도 캐시 라인을 함께 써서 느려지는 경우를 재고 떼어 놓습니다.

## 직접 돌려 보기

Linux에서도 같은 명령으로 빌드됩니다. 이 글의 숫자는 macOS에서만 쟀습니다. `count`의 인자는 방식, 스레드 수, 일의 양, 기록 수입니다.

```bash
cc -std=gnu11 -O2 -pthread count.c -o count
./count split 4 1 20000000
./count atomic 4 1 20000000
./count local 4 1 20000000
sh sweep.sh                               # about two minutes
```

<details>
<summary>count.c: 같은 일을 네 가지로 세기</summary>

```c title="count.c"
#include <pthread.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#ifdef __APPLE__
#include <pthread/qos.h>
#endif

enum mode { SPLIT, ATOMIC, BATCH, LOCAL };
static const char *const names[] = { "split", "atomic", "batch", "local" };
static enum mode mode;
static uint32_t items;
static int nthreads, work;
static _Atomic uint32_t total;            /* the one shared counter */

/* Stands for checking one record: `work` sets how long it takes. */
__attribute__((noinline)) static uint32_t is_bad(uint32_t id)
{
    uint32_t x = id * 2654435761u + 1;
    for (int i = 0; i < work; i++) { x ^= x << 13; x ^= x >> 17; x ^= x << 5; }
    return x >> 31;
}

static void *worker(void *arg)
{
#ifdef __APPLE__
    pthread_set_qos_class_self_np(QOS_CLASS_USER_INTERACTIVE, 0);   /* ask for fast cores */
#endif
    uint32_t t = (uint32_t)(uintptr_t)arg, n = items / nthreads, mine = 0;
    for (uint32_t i = t * n; i < (t + 1) * n; i++) {
        uint32_t bad = is_bad(i);
        switch (mode) {
        case SPLIT: {                     /* read, then write: two separate steps */
            uint32_t old = atomic_load_explicit(&total, memory_order_relaxed);
            atomic_store_explicit(&total, old + bad, memory_order_relaxed);
            break;
        }
        case ATOMIC:                      /* one step */
            atomic_fetch_add_explicit(&total, bad, memory_order_relaxed);
            break;
        case BATCH:                       /* own sum, shared once per 1024 items */
            mine += bad;
            if ((i & 1023) == 1023) {
                atomic_fetch_add_explicit(&total, mine, memory_order_relaxed);
                mine = 0;
            }
            break;
        case LOCAL:                       /* own sum, shared once at the end */
            mine += bad;
            break;
        }
    }
    atomic_fetch_add_explicit(&total, mine, memory_order_relaxed);
    return NULL;
}

int main(int argc, char **argv)
{
    if (argc != 5) { fprintf(stderr, "usage: count MODE THREADS WORK ITEMS\n"); return 2; }
    for (int m = 0; m < 4; m++) if (!strcmp(argv[1], names[m])) mode = m;
    nthreads = atoi(argv[2]); work = atoi(argv[3]); items = strtoul(argv[4], NULL, 0);
    items -= items % (nthreads * 1024);

    uint32_t expected = 0;
    for (uint32_t i = 0; i < items; i++) expected += is_bad(i);

    pthread_t th[64];
    struct timespec a, b;
    clock_gettime(CLOCK_MONOTONIC, &a);
    for (int t = 0; t < nthreads; t++) pthread_create(&th[t], NULL, worker, (void *)(uintptr_t)t);
    for (int t = 0; t < nthreads; t++) pthread_join(th[t], NULL);
    clock_gettime(CLOCK_MONOTONIC, &b);

    double ns = (b.tv_sec - a.tv_sec) * 1e9 + (b.tv_nsec - a.tv_nsec);
    printf("%-6s threads %d work %3d  %6.2f ns/item  counted %9u of %9u\n",
           names[mode], nthreads, work, ns / items, total, expected);
}
```

</details>

<details>
<summary>sweep.sh: 모든 설정을 아홉 번씩 재고 중앙값 내기</summary>

```bash title="sweep.sh"
# nine rounds, every setting once per round, so that other load hits all of them alike
for round in 1 2 3 4 5 6 7 8 9; do
  for mode in split atomic batch local; do
    for threads in 1 2 4; do
      ./count $mode $threads 1    20000000
      ./count $mode $threads 100   2000000
      ./count $mode $threads 1000   200000
    done
  done
done > sweep.txt
sort -k1,1 -k5,5n -k3,3n -k6,6n sweep.txt | awk '
  { v[++n] = $6 } n == 9 { printf "%-6s work %4d threads %d  median %8.2f  (%.2f to %.2f) ns/item\n",
                           $1, $5, $3, v[5], v[1], v[9]; n = 0 }'
```

</details>

순서 실험은 쓰기와 읽기의 order를 바꿔 세 번 빌드합니다.

```bash
cc -std=gnu11 -O2 -pthread -DST=memory_order_relaxed -DLD=memory_order_relaxed sb.c -o sb && ./sb
cc -std=gnu11 -O2 -pthread -DST=memory_order_release -DLD=memory_order_acquire sb.c -o sb && ./sb
cc -std=gnu11 -O2 -pthread -DST=memory_order_seq_cst -DLD=memory_order_seq_cst sb.c -o sb && ./sb
```

<details>
<summary>sb.c: 둘 다 0을 보는 횟수 세기</summary>

```c title="sb.c"
#include <pthread.h>
#include <stdatomic.h>
#include <stdio.h>
#ifdef __APPLE__
#include <pthread/qos.h>
#endif
enum { N = 1000000 };
static _Alignas(256) atomic_int x, y;     /* far apart: no shared cache line */
static _Alignas(256) atomic_int go[2];
static int seen[2];                       /* written by one thread, read after the meeting */

static void meet(int me, int n)           /* both threads leave together */
{
    atomic_store(&go[me], n);
    while (atomic_load(&go[!me]) < n) {}
}
static void *side(void *arg)
{
#ifdef __APPLE__
    pthread_set_qos_class_self_np(QOS_CLASS_USER_INTERACTIVE, 0);
#endif
    int me = arg != NULL;
    atomic_int *mine = me ? &y : &x, *other = me ? &x : &y;
    static int both_zero;                 /* used by side 0 only */
    for (int i = 0; i < N; i++) {
        atomic_store_explicit(mine, 0, memory_order_relaxed);
        meet(me, 3 * i + 1);
        atomic_store_explicit(mine, 1, ST);
        seen[me] = atomic_load_explicit(other, LD);
        meet(me, 3 * i + 2);
        if (!me && seen[0] == 0 && seen[1] == 0) both_zero++;
        meet(me, 3 * i + 3);
    }
    if (!me) printf("both saw 0: %d of %d\n", both_zero, N);
    return NULL;
}
int main(void)
{
    pthread_t a, b;
    pthread_create(&a, NULL, side, NULL);
    pthread_create(&b, NULL, side, &b);
    pthread_join(a, NULL); pthread_join(b, NULL);
}
```

</details>

macOS는 스레드를 특정 코어에 묶는 방법을 주지 않아, 빠른 코어를 써 달라고 요청만 했습니다.

## 근거 자료

- [Concurrency is not parallelism](https://go.dev/blog/waza-talk) (Go 블로그): 두 낱말의 구분
- [C11 초안 N1570](https://www.open-std.org/jtc1/sc22/wg14/www/docs/n1570.pdf): 5.1.2.4(data race), 6.8.5 6항(끝난다고 가정하는 반복), 7.17.3(`seq_cst`의 한 줄 순서)
- C++ working draft [atomics.order](https://eel.is/c++draft/atomics.order): release와 acquire의 짝, `seq_cst`의 전체 순서
- [Enabling the LDAPR instructions for C/C++ compilers](https://developer.arm.com/community/arm-community-blogs/b/tools-software-ides-blog/posts/enabling-rcpc-in-gcc-and-llvm) (Arm, 2023): `ldapr`이 앞의 `stlr`을 앞지를 수 있다는 설명

## 관련 항목

- [4-02: False Sharing](/blog/embedded/performance-engineering/part4-02-false-sharing) — 다음 편. 변수는 나눴는데 라인은 함께 쓰는 경우
- [4-07: Lock-Free](/blog/embedded/performance-engineering/part4-07-lock-free) — atomic으로 큐와 스택을 만들 때의 조건과 ABA 문제
- [RTOS 1-06: 동기화 기초](/blog/embedded/rtos/practical-internals/part1-06-sync-basics) — 코어가 하나인 MCU에서 같은 틈을 막는 방법
