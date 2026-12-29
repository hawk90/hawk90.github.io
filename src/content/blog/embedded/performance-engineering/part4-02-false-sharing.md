---
title: "False Sharing 진단 — Cache Line Ping-Pong·Padding·측정"
slug: "embedded/performance-engineering/part4-02-false-sharing"
date: 2026-04-26T09:01:00
description: "스레드를 늘렸더니 느려졌을 때 false sharing인지, 어느 변수가 서로 방해하는지, 몇 바이트를 떨어뜨릴지 정하는 순서를 작업 스레드 풀 하나로 따라가고 perf c2c 보고서를 읽습니다."
series: "Embedded Performance Engineering"
seriesOrder: 31
tags: [false-sharing, cacheline, padding, coherence]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **다른 변수를 써도 같은 cache line에 있으면 스레드끼리 방해합니다.** 떨어뜨려서 빨라지면 false sharing입니다. 모두가 정말로 같은 변수를 쓰는 경우는 떨어뜨려도 낫지 않으므로, 누가 어느 변수를 읽고 쓰는지부터 나눕니다.

## 어떤 문제를 푸는가

패킷을 처리하는 작업 스레드가 넷 있습니다. 스레드마다 처리한 개수를 `done[i]`에 따로 세므로 서로 기다릴 일이 없어 보입니다. 그런데 스레드를 늘려도 처리량이 늘지 않습니다.

```c
struct pool {
    atomic_int  stop;           /* main writes it once, workers read it for every packet */
    int         batch;          /* set before the workers start */
    atomic_long next;           /* number of the next packet, shared by all workers */
    atomic_long done[WORKERS];  /* worker i writes done[i] only */
};
```

캐시는 변수 하나가 아니라 cache line(줄여서 line)이라는 묶음을 옮깁니다. 한 코어가 line의 어디든 쓰려면 다른 코어가 가진 사본을 먼저 버리게 합니다([4-09](/blog/embedded/performance-engineering/part4-09-cache-coherency#규칙은-네-가지-상태입니다)). 그래서 스레드 0이 `done[0]`을 쓰면 스레드 1은 `done[1]`이 든 line을 다시 받아 와야 합니다. 이것이 false sharing이고, line이 코어 사이를 오가는 모습 때문에 ping-pong이라고도 부릅니다.

`done`을 떨어뜨리면 될 것 같지만 이 구조체에서는 절반만 해결됩니다. 이 글은 세 가지를 차례로 정합니다.

1. 정말 false sharing인가
2. 어느 변수가 누구를 방해하는가
3. 몇 바이트를 떨어뜨려야 하는가

카운터를 스레드별로 어디에 둘지는 [Modern Recipes 9-09](/blog/embedded/modern-recipes/part9-09-false-sharing)에서, 구조체 하나를 나누는 규칙은 [8-03](/blog/embedded/modern-recipes/part8-03-cache-alignment)에서 다룹니다. 여기서는 찾는 방법에 집중합니다.

## 1단계 — 떨어뜨려 보고 나눈다

증상만으로는 원인을 알 수 없습니다. 스레드를 늘려 느려지는 까닭은 lock, 메모리 대역폭, 스케줄링에도 있습니다. 같은 부하에서 배치만 바꾼 실험 두 개로 나눕니다.

| 실험 | 빨라지면 | 그대로면 |
|---|---|---|
| A. 의심하는 변수들을 256바이트씩 떨어뜨림 | false sharing | B로 |
| B. 스레드마다 자기 사본을 쓰게 하고, 사본끼리도 256바이트씩 떨어뜨림. 답이 틀려도 됨 | 같은 변수를 함께 쓰는 것이 원인(true sharing) | 공유 문제가 아님. lock과 메모리 대역폭을 봄 |

B의 사본을 붙여 두면 사본끼리 새로 false sharing을 일으킵니다. 그러면 빨라지지 않아 원인이 아니라고 잘못 판정합니다.

둘 다 스레드 하나로도 잽니다. 스레드 하나에서도 똑같이 빨라졌다면 공유가 아니라 배치나 계산이 달라진 효과입니다. A에서 조금만 빨라졌다면 두 원인이 섞여 있을 수 있으니 B도 해 봅니다.

A가 얼마나 뚜렷하게 나오는지는 스레드마다 카운터 하나씩을 올리는 작은 프로그램으로 쟀습니다. 카운터의 간격만 8, 64, 128, 256바이트로 바꿉니다.

| 카운터를 올리는 방법 | 스레드 | 8 B | 64 B | 128 B | 256 B |
|---|---:|---:|---:|---:|---:|
| atomic 덧셈 | 2 | 0.919 | 0.302 | 0.216 | 0.217 |
| atomic 덧셈 | 4 | 2.434 | 0.511 | 0.267 | 0.237 |
| 읽고 더해서 쓰기(`volatile`) | 2 | 0.239 | 0.222 | 0.211 | 0.211 |
| 읽고 더해서 쓰기(`volatile`) | 4 | 0.277 | 0.273 | 0.235 | 0.236 |

각 스레드가 1억 번 올리는 데 걸린 시간(초)이고, 5회의 중앙값입니다. Apple M2 Pro, macOS, Apple clang 21.0.0 `-O2`에서 쟀습니다. macOS에서는 스레드를 코어에 고정할 수 없어 빠른 코어에 배치해 달라고 요청만 했습니다. 이 요청은 아래 프로그램에 들어 있지 않습니다. 측정하는 동안 다른 작업도 돌고 있었습니다. 스레드 하나의 값은 재지 않았으므로, 간격에 따른 차이가 모두 공유 때문이라는 것까지는 이 표로 보이지 못합니다.

- **같은 배치도 쓰는 방법에 따라 손해가 다릅니다.** 네 스레드의 atomic 덧셈은 8바이트 간격이 256바이트보다 약 10배 느렸지만, `volatile` 쓰기는 약 1.2배였습니다. 그러니 "10배 느려져야 false sharing"처럼 배수로 판정하지 않습니다.
- **64바이트로는 부족했습니다.** atomic 두 줄 모두 128바이트에서 더 빨라졌습니다. 3단계에서 까닭을 봅니다.
- **이 차이는 가장 크게 나오는 조건입니다.** 반복문이 카운터만 올립니다. 패킷 하나를 처리하는 데 몇 µs가 든다면 전체에서 보이는 차이는 훨씬 작습니다. 그래서 A와 B는 실제 프로그램으로 합니다.

값은 잴 때마다 흔들립니다. 두 스레드의 atomic 덧셈에서 64바이트 간격은 0.279초에서 0.607초 사이였습니다. 한 번씩만 재면 간격의 효과인지 흔들림인지 알 수 없으므로, 두 배치를 번갈아 다섯 번 넘게 재고 범위가 겹치는지 봅니다.

<details>
<summary>spacing.c와 실행 방법</summary>

`worker()`는 위의 표를 잴 때 쓴 것이고, 인자를 확인하고 시간을 재는 `main()`은 이 글을 위해 다시 썼습니다.

```c title="spacing.c"
#include <pthread.h>
#include <stdalign.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

static alignas(4096) char buf[4096];
static atomic_int ready;
static int atomic_mode, nthr;
static long stride, iters;

static void *worker(void *arg) {
    long id = (long)arg;
    char *p = buf + id * stride;                /* one counter per thread */
    atomic_fetch_add(&ready, 1);
    while (atomic_load(&ready) < nthr) {}       /* start together */
    if (atomic_mode) {
        _Atomic uint64_t *c = (_Atomic uint64_t *)p;
        for (long i = 0; i < iters; i++) atomic_fetch_add_explicit(c, 1, memory_order_relaxed);
    } else {
        volatile uint64_t *c = (volatile uint64_t *)p;
        for (long i = 0; i < iters; i++) (*c)++;
    }
    return NULL;
}

int main(int argc, char **argv) {
    if (argc != 5) { fprintf(stderr, "usage: spacing plain|atomic THREADS STRIDE ITERATIONS\n"); return 2; }
    atomic_mode = !strcmp(argv[1], "atomic");
    nthr = atoi(argv[2]); stride = atol(argv[3]); iters = atol(argv[4]);
    if (nthr < 1 || nthr > 16 || stride < 8 || stride % 8 || nthr * stride > (long)sizeof buf || iters < 1) {
        fprintf(stderr, "bad arguments\n");
        return 2;
    }
    struct timespec a, b;
    pthread_t t[16];
    clock_gettime(CLOCK_MONOTONIC, &a);
    for (long i = 0; i < nthr; i++)
        if (pthread_create(&t[i], NULL, worker, (void *)i)) { perror("pthread_create"); return 1; }
    for (int i = 0; i < nthr; i++) pthread_join(t[i], NULL);
    clock_gettime(CLOCK_MONOTONIC, &b);
    for (int i = 0; i < nthr; i++)
        if (*(uint64_t *)(buf + i * stride) != (uint64_t)iters) { fprintf(stderr, "wrong count\n"); return 1; }
    printf("%.3f s\n", (b.tv_sec - a.tv_sec) + (b.tv_nsec - a.tv_nsec) / 1e9);
}
```

```bash
cc -std=c11 -O2 -pthread spacing.c -o spacing
for round in 1 2 3 4 5; do
    for stride in 8 64 128 256; do
        echo "stride $stride: $(./spacing atomic 4 $stride 100000000)"
    done
done
```

`4`를 `1`로 바꿔 스레드 하나의 값도 잽니다. 이때는 간격에 따른 차이가 없어야 합니다.

</details>

## 2단계 — 누가 어느 변수를 건드리나

실험 A에서 모든 변수를 256바이트씩 띄운 채 끝낼 수는 없습니다. 메모리를 많이 쓰고, 함께 읽는 변수까지 흩어집니다. 떨어뜨릴 곳만 찾습니다.

필요한 정보는 변수마다 **읽는 스레드**와 **쓰는 스레드**입니다. 코드를 보고 표로 적어도 되고, 접근하는 곳에 기록을 넣어 모아도 됩니다. 아래 `pool.c`는 뒤의 방법을 씁니다. 기록할 때마다 스레드, 읽기(R)와 쓰기(W), 구조체 안의 위치, 이름을 한 줄로 냅니다.

<details>
<summary>pool.c: 배치 세 가지를 고를 수 있는 작업 스레드 풀</summary>

```c title="pool.c"
#include <pthread.h>
#include <stdalign.h>
#include <stdatomic.h>
#include <stdio.h>

#define WORKERS 4
#define PACKETS 1000            /* per worker */
#ifndef SPACE
#define SPACE 64                /* distance used by LAYOUT 1 and 2 */
#endif

#if LAYOUT == 0                 /* as written first */
struct pool {
    atomic_int  stop;           /* main writes it once, workers read it for every packet */
    int         batch;          /* set before the workers start */
    atomic_long next;           /* number of the next packet, shared by all workers */
    atomic_long done[WORKERS];  /* worker i writes done[i] only */
};
#define DONE(p, i) (p)->done[i]
#elif LAYOUT == 1               /* counters spaced out, the rest left alone */
struct slot { alignas(SPACE) atomic_long n; };
struct pool {
    atomic_int  stop;
    int         batch;
    atomic_long next;
    struct slot done[WORKERS];
};
#define DONE(p, i) (p)->done[i].n
#else                           /* one group per writer */
struct slot { alignas(SPACE) atomic_long n; };
struct pool {
    alignas(SPACE) atomic_int  stop;        /* read-mostly fields stay together */
    int                        batch;
    alignas(SPACE) atomic_long next;
    struct slot                done[WORKERS];
};
#define DONE(p, i) (p)->done[i].n
#endif

static alignas(256) struct pool pool = {.batch = 1};
static pthread_mutex_t out = PTHREAD_MUTEX_INITIALIZER;

/* one line per access: thread, R or W, offset in the struct, field */
static void note(long who, char op, void *at, const char *field) {
    pthread_mutex_lock(&out);
    printf("%ld %c %ld %s\n", who, op, (long)((char *)at - (char *)&pool), field);
    pthread_mutex_unlock(&out);
}

static void *worker(void *arg) {
    long me = (long)arg;
    char name[16];
    snprintf(name, sizeof name, "done[%ld]", me);
    for (int i = 0; i < PACKETS; i++) {
        if (atomic_load(&pool.stop)) break;
        atomic_fetch_add(&pool.next, pool.batch);
        /* handle the packet here */
        atomic_fetch_add_explicit(&DONE(&pool, me), 1, memory_order_relaxed);
        if (i == 0) {
            note(me, 'R', &pool.stop, "stop");
            note(me, 'R', &pool.batch, "batch");
            note(me, 'W', &pool.next, "next");
            note(me, 'W', &DONE(&pool, me), name);
        }
    }
    return NULL;
}

int main(void) {
    pthread_t t[WORKERS];
    for (long i = 0; i < WORKERS; i++) pthread_create(&t[i], NULL, worker, (void *)i);
    long total = 0;
    for (int i = 0; i < WORKERS; i++) {
        pthread_join(t[i], NULL);
        total += atomic_load(&DONE(&pool, i));
    }
    fprintf(stderr, "done %ld, struct %zu bytes\n", total, sizeof pool);
    return total != WORKERS * PACKETS;
}
```

</details>

기록을 line 크기로 나눠 묶는 스크립트입니다.

```python title="lines.py"
#!/usr/bin/env python3
# usage: ./pool | python3 lines.py LINE_SIZE      who touches which field of each cache line
import collections, sys

size = int(sys.argv[1])
lines = collections.defaultdict(dict)                 # line -> field -> [offset, readers, writers]
for row in sys.stdin:
    who, op, offset, field = row.split()
    entry = lines[int(offset) // size].setdefault(field, [int(offset), set(), set()])
    entry[2 if op == 'W' else 1].add(who)
if not lines:
    sys.exit('no accesses on standard input')

for number, fields in sorted(lines.items()):
    print(f'line {number}')
    for field, (offset, readers, writers) in sorted(fields.items(), key=lambda f: f[1][0]):
        users = readers | writers
        notes = []
        if writers and len(users) > 1:
            notes.append('TRUE sharing')
        # other fields of this line, written by a thread that is not the only user of this one
        rivals = [f for f, (_, _, w) in fields.items() if f != field and any(users - {x} for x in w)]
        if rivals:
            notes.append('FALSE sharing, disturbed by ' + ' '.join(sorted(rivals)))
        names = lambda s: ''.join(sorted(s)) or '-'
        print(f'  +{offset:<4} {field:8} read {names(readers):5} write {names(writers):5} {"; ".join(notes)}'.rstrip())
```

```bash title="run.sh"
#!/bin/bash
# usage: ./run.sh LAYOUT SPACE LINE_SIZE
set -euo pipefail
cc -std=c11 -O2 -Wall -Wextra -pthread -DLAYOUT=$1 -DSPACE=$2 pool.c -o pool
./pool | python3 lines.py $3
```

처음 배치를 64바이트 line으로 보면 이렇습니다.

```text
$ chmod +x run.sh && ./run.sh 0 64 64
line 0
  +0    stop     read 0123  write -     FALSE sharing, disturbed by done[0] done[1] done[2] done[3] next
  +4    batch    read 0123  write -     FALSE sharing, disturbed by done[0] done[1] done[2] done[3] next
  +8    next     read -     write 0123  TRUE sharing; FALSE sharing, disturbed by done[0] done[1] done[2] done[3]
  +16   done[0]  read -     write 0     FALSE sharing, disturbed by done[1] done[2] done[3] next
  +24   done[1]  read -     write 1     FALSE sharing, disturbed by done[0] done[2] done[3] next
  +32   done[2]  read -     write 2     FALSE sharing, disturbed by done[0] done[1] done[3] next
  +40   done[3]  read -     write 3     FALSE sharing, disturbed by done[0] done[1] done[2] next
```

`read 0123`은 스레드 0, 1, 2, 3이 읽는다는 뜻입니다. 합계와 구조체 크기를 알리는 `done 4000, …` 줄은 뺐습니다. 일곱 변수가 모두 한 line에 있고, 문제가 두 종류입니다.

- **FALSE sharing:** 같은 line에 있는 다른 변수를 다른 스레드가 씁니다. `disturbed by` 뒤가 그 변수들입니다. 떨어뜨리면 없어집니다.
- **TRUE sharing:** `next`는 네 스레드가 모두 씁니다. 떨어뜨려도 없어지지 않습니다.

`stop`과 `batch`를 눈여겨봅니다. 패킷을 처리하는 동안에는 아무도 쓰지 않는데 다른 다섯 변수 때문에 느려질 수 있습니다. 읽기만 하는 변수는 의심하지 않기 쉽지만, 옆의 변수를 누가 쓰면 읽을 때마다 line을 다시 받아 옵니다.

### 카운터만 띄우면

가장 먼저 떠오르는 수정은 `done`의 원소를 띄우는 것입니다. `LAYOUT` 1이 그렇게 합니다.

```text
$ ./run.sh 1 64 64
line 0
  +0    stop     read 0123  write -     FALSE sharing, disturbed by next
  +4    batch    read 0123  write -     FALSE sharing, disturbed by next
  +8    next     read -     write 0123  TRUE sharing
line 1
  +64   done[0]  read -     write 0
line 2
  +128  done[1]  read -     write 1
line 3
  +192  done[2]  read -     write 2
line 4
  +256  done[3]  read -     write 3
```

`done`은 깨끗해졌지만 `stop`과 `batch`는 `next`에게 계속 방해받습니다. 카운터를 고치고 다시 쟀을 때 조금밖에 빨라지지 않는다면 이런 나머지가 있는지 봅니다.

### 쓰는 스레드별로 나누면

`LAYOUT` 2는 모두 읽기만 하는 것, 모두 쓰는 것, 한 스레드만 쓰는 것을 각각 다른 line에 둡니다.

```c
struct pool {
    alignas(SPACE) atomic_int  stop;        /* read-mostly fields stay together */
    int                        batch;
    alignas(SPACE) atomic_long next;
    struct slot                done[WORKERS];
};
```

![세 배치를 line 상자로 그린 그림. 처음에는 일곱 변수가 line 하나에 있다. done만 띄우면 stop, batch, next가 한 line에 남는다. 쓰는 스레드별로 나누면 stop과 batch, next, done 넷이 각각 자기 line을 가진다](/images/blog/perf-eng/diagrams/part4-02-pool-lines.svg)

상자 하나가 line 하나이고, 폭은 실제 크기와 비례하지 않습니다. 셋째 배치에서 `run.sh 2 64 64`가 보고하는 것은 `next`의 TRUE sharing 하나뿐입니다. 이것은 누가 어느 line을 건드리는지에 대한 결과이고, 세 배치의 처리량은 재지 않았습니다. 실제 프로그램에서는 1단계처럼 시간을 재서 확인합니다. 구조체는 48바이트에서 384바이트가 됐습니다.

남은 `next`는 띄워서 고칠 수 없으니 쓰는 횟수를 줄입니다. `batch`가 그 용도입니다. 번호를 한 번에 16개씩 받아 그만큼 처리하고 다시 받으면 `next`를 쓰는 횟수가 16분의 1이 됩니다. 대신 한 스레드가 받아 둔 16개는 그 스레드가 늦어지면 함께 늦어집니다.

이 스크립트는 기록한 접근만 봅니다. 접근 횟수를 모르므로 무엇이 가장 비싼지는 알려 주지 않습니다. 끝날 때 한 번 읽는 `main()`처럼 드문 접근은 일부러 기록하지 않았습니다. 넣으면 문제가 아닌 것까지 나옵니다.

내 구조체에 쓸 때는 두 가지를 확인합니다.

- **구조체가 line 경계에서 시작하는가.** 스크립트는 구조체의 시작을 line의 시작으로 봅니다. `pool`은 `alignas(256)`이라 맞습니다. 그렇지 않은 구조체라면 `note()`에서 `(char *)&pool`을 빼지 말고 주소를 그대로 출력합니다. 그러면 실제 line대로 묶이고, 위치 자리에는 주소가 나옵니다.
- **변수 하나가 두 line에 걸치는가.** 스크립트는 변수의 시작 위치만 봅니다. 큰 배열이나 구조체는 원소나 멤버로 나눠 기록합니다.

## 3단계 — 몇 바이트를 떨어뜨리나

`alignas(64)`로 고친 배치를 line이 128바이트인 칩에서 쓰면 어떻게 되는지 같은 스크립트로 볼 수 있습니다.

```text
$ ./run.sh 2 64 128
line 0
  +0    stop     read 0123  write -     FALSE sharing, disturbed by next
  +4    batch    read 0123  write -     FALSE sharing, disturbed by next
  +64   next     read -     write 0123  TRUE sharing
line 1
  +128  done[0]  read -     write 0     FALSE sharing, disturbed by done[1]
  +192  done[1]  read -     write 1     FALSE sharing, disturbed by done[0]
line 2
  +256  done[2]  read -     write 2     FALSE sharing, disturbed by done[3]
  +320  done[3]  read -     write 3     FALSE sharing, disturbed by done[2]
```

둘씩 다시 한 line에 들어갔습니다. 1단계의 표에서 64바이트 간격이 128바이트보다 느렸던 것과 맞습니다. `./run.sh 2 128 128`로 간격을 128로 늘리면 `next`만 남고 구조체는 768바이트가 됩니다.

간격을 알려 준다는 값들은 서로 다릅니다. 커널 상수와 Cortex-M7의 값까지 모은 표는 [Modern Recipes 9-09](/blog/embedded/modern-recipes/part9-09-false-sharing#몇-바이트를-띄우나)에 있습니다. 여기서는 1단계의 측정과 맞춰 볼 세 값만 봅니다. 모두 같은 M2 Pro에서 읽었습니다.

| 물어본 곳 | 답 | 무엇인가 |
|---|---:|---|
| macOS의 `sysctl hw.cachelinesize` | 128 | 운영체제가 알려 준 line 크기 |
| Debian 가상 머신의 `getconf LEVEL1_DCACHE_LINESIZE` | 64 | 데이터 캐시 line 가운데 가장 작은 것([`DminLine`](/blog/embedded/modern-recipes/part8-03-cache-alignment)). 간격으로는 모자랄 수 있음 |
| `std::hardware_destructive_interference_size`(Apple clang 21, GCC 14.2) | 256 | 컴파일러가 정한 권장 간격 |

가상 머신에서도 atomic 덧셈을 쟀습니다. 단위는 초입니다.

| 스레드 | 64 B | 128 B | 256 B |
|---:|---:|---:|---:|
| 2 | 0.453 | 0.215 | 0.213 |
| 4 | 0.866 | 0.707 | 0.283 |

두 스레드에서는 128바이트면 충분했지만, 네 스레드에서는 256바이트에서 더 빨라졌습니다. 까닭은 가려내지 못했습니다. 어느 쪽이든 가상 머신이 답한 64는 간격으로 쓰기에 작았습니다.

그래서 이렇게 정합니다.

- **칩이 정해진 제품:** 칩의 기술 문서에서 line 크기를 찾아 상수로 적고, 1단계의 간격 실험으로 확인합니다. 더 띄워도 빨라지지 않는 가장 작은 간격이 답입니다.
- **여러 칩에서 돌 프로그램:** `std::hardware_destructive_interference_size`와 128 가운데 큰 값을 씁니다. 앞의 값은 C++ 표준이 [경합을 피하기 위한 최소 권장 간격](https://eel.is/c++draft/hardware.interference)으로 정한 이름이지만, 실행 중인 칩을 잰 것은 아닙니다. 컴파일러와 대상이 바뀌면 달라집니다. Clang 23도 Arm64용은 256이지만 x86-64용은 64입니다. 파일이나 통신 형식에는 쓰지 않습니다.
- **line이 64바이트인 칩에서도 128이 나을 수 있습니다.** 이웃한 line을 함께 가져오는 프리페치가 있으면 두 line이 하나처럼 움직입니다. `perf c2c report`에 이런 칩을 위한 `--double-cl` 옵션이 따로 있습니다.

간격을 정할 때 놓치기 쉬운 것이 배열입니다. 시작만 맞추면 원소끼리는 그대로 붙어 있습니다.

```c
/* Bad: only the array starts on a boundary, elements are 4 bytes apart */
alignas(128) static atomic_uint counters[8];

/* Good: the element is aligned, so its size grows to 128 bytes too */
struct counter_slot { alignas(128) atomic_uint value; };
static struct counter_slot slots[8];
```

힙에서 얻는 구조체도 조심합니다. `malloc()`은 `alignas(128)`을 알지 못해 경계가 어긋날 수 있습니다. C에서는 `aligned_alloc(alignof(struct pool), sizeof(struct pool))`을 씁니다. C++17부터는 `new`가 타입의 정렬을 지킵니다.

## perf c2c — 대상 PMU와 report를 연결

프로그램이 커서 어느 변수를 의심할지 모르겠다면 Linux의 `perf c2c`를 씁니다. 하드웨어가 뽑은 메모리 접근 표본을 line별로 묶어, 어떤 코드가 line의 몇 바이트째를 건드렸는지 보여 줍니다. 2단계의 기록을 하드웨어가 대신해 주는 셈입니다.

```bash
perf c2c record -o c2c.data -- ./server
perf c2c report -i c2c.data --stdio
```

다음은 [Linux 6.12 문서](https://www.kernel.org/doc/html/v6.12/kernel-hacking/false-sharing.html)에 실린 예에서 볼 열만 남긴 것입니다. 이 글에서 실행한 결과가 아닙니다. `HITM`은 읽으려는 line을 다른 코어가 고친 채로 가지고 있던 경우입니다.

| line 안의 위치 | 그 line의 HITM 중 비율(Lcl) | 접근한 함수 | 소스 위치 |
|---|---:|---|---|
| `0x8` | 42.29% | `__mod_lruvec_page_state` | `memcontrol.h:752` |
| `0x8` | 13.10% | `folio_lruvec_lock_irqsave` | `memcontrol.h:752` |
| `0x8` | 11.20% | `lru_add_fn` | `mm_inline.h:41` |
| `0x8` | 7.62% | `release_pages` | `mm_inline.h:41` |
| `0x10` | 23.29% | `__mod_memcg_lruvec_state` | `memcontrol.c:736` |

다음 순서로 읽습니다.

1. **HITM이 많은 line부터 봅니다.** 문서의 예에서는 이 line 하나에서 2,374번 나왔습니다.
2. **위치(offset)가 몇 개인지 봅니다.** 여기서는 `0x8`과 `0x10` 두 곳입니다. 위치가 하나뿐이고 여러 스레드가 그곳을 쓴다면 true sharing입니다.
3. **쓰는 쪽을 찾습니다.** 위의 다섯 줄은 모두 line을 빼앗긴 읽기입니다. 저장 비율을 보여 주는 `Store Refs` 열에서 같은 line에 쓴 코드를 찾습니다. 읽는 위치와 쓰는 위치가 다르면 false sharing입니다. 문서의 예처럼 쓰기 표본이 0인 경우도 있습니다. 그때는 구조체에서 이웃한 변수를 누가 쓰는지 코드로 확인합니다.
4. **위치를 변수 이름으로 바꿉니다.** `-g`로 빌드했다면 `pahole -C pool ./server`가 구조체 멤버의 위치와 line 경계를 보여 줍니다. 보고서의 위치는 구조체가 아니라 line의 시작부터 센 값이므로, 구조체가 line 경계에서 시작하지 않으면 그만큼 더하거나 뺍니다.

### 기록이 되지 않을 때

이 도구는 접근한 주소까지 남기는 하드웨어 기능이 필요합니다. [6.12의 설명서](https://git.kernel.org/pub/scm/linux/kernel/git/torvalds/linux.git/tree/tools/perf/Documentation/perf-c2c.txt?h=v6.12)에 적힌 조건입니다.

| CPU | 필요한 것 |
|---|---|
| Intel | load latency와 precise store 이벤트 |
| AMD | IBS(Instruction-Based Sampling). Zen 3은 지원하지 않음 |
| Arm64 | SPE(Statistical Profiling Extension)와 이를 켠 커널 |
| PowerPC | 임의로 명령을 뽑는 표본 기능 |

Arm64에서는 보고서가 기본으로 HITM 대신 다른 코어의 캐시에서 받아 온 횟수(peer)로 정렬합니다. HITM 열이 보이지 않아도 고장이 아닙니다.

조건이 맞지 않으면 시작하지 못합니다. SPE가 보이지 않는 Arm64 가상 머신(QEMU)에서 실행한 결과입니다. `fs`는 1단계의 표를 잴 때 쓴 간격 실험 프로그램입니다.

```text
# perf c2c record -o /tmp/c2c.data -- ./fs atomic 2 8 10000000
failed: no PMU supports the memory events
```

임베디드 보드에서도 흔히 만나는 상황입니다. 그럴 때는 1단계의 실험과 2단계의 기록으로 찾습니다. 둘 다 하드웨어 기능이 필요 없습니다.

## 고치는 방법 고르기

떨어뜨리기는 여러 방법 중 하나입니다. 2단계의 결과에 맞춰 고릅니다. 오른쪽 열은 Linux 커널이 실제로 그렇게 고친 커밋입니다(6.12 문서에서 인용).

| 2단계에서 나온 모습 | 고치는 방법 | 치르는 값 | 커널의 예 |
|---|---|---|---|
| 스레드마다 자기 변수를 쓰는데 line이 같음 | 떨어뜨림 | 메모리와 캐시 자리 | `91b6d3256356` |
| 읽기만 하는 변수 옆에 자주 쓰는 변수가 있음 | 구조체에서 순서를 바꿔 다른 line으로 | 새로 이웃이 된 변수끼리 다시 확인 | `802f1d522d5f` |
| 대개 같은 값을 다시 씀 | 먼저 읽고 다를 때만 씀 | 읽기와 쓰기 사이에 값이 바뀔 수 있음 | `7b1002f7cfe5` |
| 모두가 같은 변수에 씀(true sharing) | 스레드별로 세고 가끔 합침, 또는 묶어서 씀 | 합계가 늦게 맞음 | `520f897a3554` |

늘 고쳐야 하는 것도 아닙니다. 자주 실행하지 않는 코드라면 그대로 두는 편이 낫습니다. 카운터가 여덟 개면 128바이트씩 띄워도 1 KB지만, 연결 10만 개마다 128바이트를 더 쓰면 약 12 MB입니다.

고친 뒤에는 같은 부하로 다시 잽니다. Linux 문서도 심한 false sharing을 없앴는데 전체 성능은 뚜렷이 오르지 않을 수 있다고 적습니다. 병목이 다음 자리로 옮겨 가기 때문입니다. 효과가 없으면 되돌리고, 있으면 왜 떨어뜨렸는지 주석을 남깁니다. 이유를 모르는 사람이 빈칸을 없애면 문제가 되돌아옵니다.

## 정리

- 스레드 하나에서는 그대로인데 여럿일 때 떨어뜨려서 빨라지면 false sharing이고, 떨어뜨려도 그대로인데 사본을 나눠 주면 빨라지는 것은 true sharing입니다.
- 변수마다 읽는 스레드와 쓰는 스레드를 적으면 떨어뜨릴 곳이 나옵니다. 읽기만 하는 변수도 피해자가 됩니다.
- 간격은 칩의 line 크기로 정합니다. M2 Pro에서는 64바이트로 부족했습니다. 가상 머신이 알려 준 64도 간격으로 쓰기에는 작았으므로, 실험으로 확인합니다.
- `perf c2c`를 쓸 수 있으면 HITM이 많은 line에서 읽는 위치와 쓰는 위치가 다른지 봅니다.

## 관련 항목

- [4-01: Concurrency 기초](/blog/embedded/performance-engineering/part4-01-concurrency-basics) — 카운터 하나를 정말로 함께 쓸 때의 비용
- [4-09: Cache Coherency](/blog/embedded/performance-engineering/part4-09-cache-coherency) — line이 언제 움직이는지 정하는 규칙
- [6-03: Lock Contention 사례](/blog/embedded/performance-engineering/part6-03-case-lock-contention) — true sharing을 스레드별로 나눠 고친 과정

## 다음 글

[4-03: Lock Contention](/blog/embedded/performance-engineering/part4-03-lock-contention) — 변수가 아니라 lock을 서로 기다리는 경우를 다룹니다.
