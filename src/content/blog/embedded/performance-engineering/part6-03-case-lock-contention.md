---
title: "사례 분석 — 멀티코어 처리량 저하에서 lock 병목 조사"
slug: "embedded/performance-engineering/part6-03-case-lock-contention"
date: 2026-04-28T09:02:00
description: "스레드를 늘렸더니 느려진 패킷 카운터를 조사합니다. lock, 같은 변수, 같은 cache line을 하나씩 없애 가며 재서 원인을 가르고, 패킷 하나에 드는 시간에 따라 고칠 가치가 있는지 정합니다."
series: "Embedded Performance Engineering"
seriesOrder: 52
tags: [case-study, lock, contention, scalability, perf-lock]
topics: ["embedded"]
---

## 한 줄 요약

> **lock을 없애도 모두가 같은 곳에 쓰면 그대로 느립니다.** 스레드마다 따로 세고 가끔 합칩니다. 고치기 전에는 패킷 하나를 처리하는 시간까지 넣고 잽니다. 그 시간에 따라 문제가 사라지기도 하고, 스레드 8개에서 갑자기 나타나기도 합니다.

## 증상: 스레드를 늘렸더니 느려졌습니다

패킷을 처리하는 데몬이 있습니다. 스레드들은 패킷을 하나 처리할 때마다 공용 통계를 고칩니다.

```c
pthread_mutex_lock(&lock);
shared.packets++;
shared.bytes += bytes;
shared.errors += error;
pthread_mutex_unlock(&lock);
```

처리량을 늘리려고 스레드를 더 만들었는데 오히려 줄었습니다. 이 모양을 작은 프로그램 `counters.c`로 만들어 쟀습니다. 패킷 처리는 난수를 몇 번 섞는 계산으로 대신했고, 패킷 하나에 약 6 ns가 듭니다. 단위 Mpps는 초당 백만 패킷입니다.

| 스레드 | 1 | 2 | 4 | 8 |
|---|---:|---:|---:|---:|
| 처리량(Mpps) | 160.9 | 102.3 | 32.2 | 67.1 |
| 1개일 때 대비 | 1.00배 | 0.64배 | 0.20배 | 0.42배 |

코드를 보면 mutex가 범인 같습니다. 그러면 mutex를 atomic으로 바꾸면 될까요? 이 글은 그 질문에서 시작해 무엇을 고쳐야 하는지, 그리고 **정말 고칠 만큼 손해인지**를 정합니다.

따로 적지 않은 측정은 모두 Apple M2 Pro(빠른 코어 8개, 느린 코어 4개), macOS 27.2.1, Apple clang 21.0.0 `-O2`에서 했고, 5회의 중앙값입니다. macOS에서는 스레드를 코어에 고정하지 못합니다. 다른 작업도 돌고 있었지만 각 5회의 범위는 대부분 중앙값의 10% 안이었습니다. 전체 코드는 [글 끝](#countersc)에 있습니다.

## 하나씩 없애 가며 잽니다

통계를 고치는 방법만 바꾼 네 가지를 더 만들었습니다. 앞의 것과 하나씩만 다르므로, 어디에서 빨라지는지 보면 원인이 나옵니다.

| 이름 | 통계를 고치는 방법 | 스레드끼리 함께 쓰는 것 |
|---|---|---|
| `mutex` | lock을 잡고 공용 변수를 고침 | lock, 변수 |
| `atomic` | lock 없이 공용 변수에 atomic 덧셈 | 변수 |
| `packed` | 배열에서 자기 자리에 atomic 덧셈. 자리는 24바이트씩 붙어 있음 | cache line |
| `padded` | 자기 자리에 atomic 덧셈. 자리마다 128바이트 | 없음 |

cache line은 캐시가 한 번에 옮기는 묶음이고, 이 칩에서는 128바이트입니다(`sysctl hw.cachelinesize`). 스레드 8개가 쓰는 곳을 line 위에 그리면 이렇습니다.

![128바이트 line 두 개에 쓰는 곳을 표시한 그림. atomic은 모두 한 변수에 쓴다. packed는 24바이트 자리 여덟 개가 line 두 개에 붙어 있다. padded는 스레드마다 line을 하나씩 쓴다](/images/blog/perf-eng/diagrams/part6-03-who-writes.svg)

atomic 덧셈은 모두 `memory_order_relaxed`입니다. 덧셈 하나가 쪼개지지 않으면 되고 다른 데이터와의 순서는 필요 없다는 뜻입니다([4-08](/blog/embedded/performance-engineering/part4-08-memory-ordering)).

| 스레드 | 1 | 2 | 4 | 8 | 8개 / 1개 |
|---|---:|---:|---:|---:|---:|
| `mutex` | 160.9 | 102.3 | 32.2 | 67.1 | 0.42배 |
| `atomic` | 178.0 | 77.0 | 36.9 | 21.2 | 0.12배 |
| `packed` | 179.5 | 87.0 | 82.4 | 50.8 | 0.28배 |
| `padded` | 176.2 | 339.1 | 661.1 | 1,312.6 | 7.45배 |

아래에서 위로 읽습니다.

- **`padded`는 7.45배까지 늘었습니다.** 계산도 덧셈도 `atomic`과 같습니다. 그러니 코어나 메모리 대역폭이 모자란 것이 아니라 통계를 쓰는 곳이 문제입니다.
- **`packed`는 스레드 두 개부터 느려집니다.** 코드로는 아무것도 함께 쓰지 않지만 line을 함께 씁니다. 한 코어가 쓰려면 그 line을 혼자 가져야 해서, 쓸 때마다 line이 코어 사이를 오갑니다([4-09](/blog/embedded/performance-engineering/part4-09-cache-coherency)). 이것이 [false sharing](/blog/embedded/performance-engineering/part4-02-false-sharing)입니다.
- **스레드 8개에서 `atomic`은 `mutex`보다도 느립니다.** lock은 없앴지만 line이 오가는 일은 그대로입니다. 스레드 8개가 CPU 7.7개를 쓰면서 1개일 때의 8분의 1밖에 못 했습니다. 잠드는 스레드가 거의 없어 `top`으로는 열심히 일하는 것처럼 보입니다.

원인은 lock이 아니라 **여러 스레드가 같은 line에 쓰는 것**입니다. mutex를 atomic으로 바꾸는 것은 고친 것이 아닙니다.

### mutex가 atomic을 이긴 까닭

lock이 있는 쪽이 세 배 빠르다니 이상합니다. `counters`는 lock을 얻은 스레드가 바로 전에 놓은 그 스레드였던 비율도 셉니다. `mutex`에 스레드 8개일 때 99%였습니다. 한 스레드가 lock을 놓자마자 다시 잡아 한참을 혼자 돌았다는 뜻입니다. 그동안은 line도 lock도 옮겨 다니지 않습니다.

이것은 mutex의 장점이 아니라 실험이 만든 우연입니다. 패킷 하나가 6 ns면 끝나니 다른 스레드가 깨어나기 전에 다시 lock 앞에 옵니다. 실제 패킷 처리는 훨씬 깁니다. 그러면 결과도 달라질까요?

## 패킷 하나가 길어지면

`counters`의 마지막 인자는 패킷 하나에 하는 계산의 양입니다. 스레드 8개를 두고 이것만 늘렸습니다. 괄호는 `padded`에 견준 비율입니다. `padded`는 서로 방해하지 않으므로 이 값이 100%에 가까우면 통계 때문에 잃는 것이 없다는 뜻입니다.

| 패킷 하나 | `mutex` | `atomic` | `packed` | `padded`(Mpps) |
|---|---:|---:|---:|---:|
| 약 6 ns | 67.1 (5%) | 21.2 (2%) | 50.8 (4%) | 1,312.6 |
| 약 105 ns | 4.95 (7%) | 13.4 (19%) | 22.3 (31%) | 71.1 |
| 약 1 µs | 1.72 (24%) | 7.07 (99%) | 7.14 (100%) | 7.11 |
| 약 10 µs | 0.67 (94%) | 0.71 (100%) | 0.71 (100%) | 0.71 |

같은 컴퓨터의 Debian 13 가상 머신(커널 6.12, GCC 14.2, vCPU 8개)에서도 돌려 보았습니다. 105 ns에서는 거의 같습니다. `mutex` 4.50, `atomic` 12.6, `packed` 22.1, `padded` 70.9입니다. 6 ns에서는 `mutex`가 21.8로 `atomic`의 20.2와 비슷해졌습니다. lock을 기다리는 방법이 운영체제마다 달라, **`mutex`의 값은 가장 옮겨 쓰기 어려운 숫자**입니다. `padded`가 훨씬 빠른 것은 양쪽이 같습니다.

세 가지가 보입니다.

**순위가 뒤집힙니다.** 105 ns에서는 `atomic`이 `mutex`보다 빠릅니다. 6 ns짜리 실험만 했다면 "atomic이 더 느리다"는 틀린 결론을 가져갔을 것입니다.

**`atomic`은 1 µs면 충분합니다.** 덧셈이 드문드문 일어나 line을 두고 다툴 일이 거의 없습니다. 이때 자리를 나누는 수고는 얻는 것이 없습니다.

**`mutex`는 1 µs에서도 4분의 3을 잃습니다.** lock 안의 일은 덧셈 몇 번뿐인데도 그렇습니다. 같은 스레드가 다시 잡는 비율은 6%로 떨어졌고, 패킷 160만 개를 처리하는 동안 스레드가 235,598번 전환됐습니다. 거의 매번 다른 스레드로 넘어가고, 그때 잠든 스레드를 깨우는 일이 섞입니다. 짧게 쥐는데도 넘기느라 느린, [4-03의 C](/blog/embedded/performance-engineering/part4-03-lock-contention#c-넘기느라-비어-있다--lock-convoy)와 닮은 모양입니다.

게다가 이 손해는 천천히 오지 않습니다. 약 1 µs짜리 패킷에서 `mutex`는 스레드 4개까지 멀쩡했습니다.

| 스레드 | 1 | 2 | 4 | 8 |
|---|---:|---:|---:|---:|
| `mutex`(Mpps) | 0.96 | 1.84 | 3.55 | 1.72 |
| `padded`(Mpps) | 0.96 | 1.85 | 3.62 | 7.11 |

4개에서 3.70배로 잘 늘다가 8개에서 2개일 때보다 느려졌습니다. **지금 스레드 수에서 괜찮다고 두 배에서도 괜찮은 것은 아닙니다.** 제품에서 쓸 스레드 수로 재야 합니다.

경계의 위치는 이 칩과 이 운영체제의 것입니다. mutex가 기다리는 방법과 코어 사이의 거리가 다르면 달라집니다. 다른 보드에서는 표를 옮기지 말고 `counters`를 돌려 다시 만듭니다.

## 고치는 방법은 둘입니다

공유하는 곳에 덜 쓰면 됩니다. 쓰는 곳을 나누거나, 쓰는 횟수를 줄입니다.

### 자리를 나눕니다

`padded`입니다. 스레드마다 번호를 하나씩 주고 그 번호의 자리에만 씁니다.

```c
struct slot { _Atomic uint64_t packets, bytes, errors; };              /* 24 bytes */
struct padded_slot { _Alignas(LINE) struct slot s; };                  /* one line each */
static struct padded_slot padded[MAX_WORKERS];

/* worker number id */
atomic_fetch_add_explicit(&padded[id].s.packets, 1, memory_order_relaxed);
```

`_Alignas`를 구조체의 멤버에 붙이면 구조체의 크기도 128의 배수가 되어 배열의 자리들이 저절로 떨어집니다. `LINE`은 대상 칩에 맞춥니다. 가상 머신이 알려 주는 값은 작을 수 있으니 [4-02의 3단계](/blog/embedded/performance-engineering/part4-02-false-sharing#3단계--몇-바이트를-떨어뜨리나)로 확인합니다.

번호는 스레드를 만들 때 정한 것이어야 합니다. `sched_getcpu()`로 얻은 CPU 번호를 쓰면, 번호를 얻은 직후 스레드가 옮겨져 두 스레드가 한 자리에 쓸 수 있습니다. atomic 덧셈이라 합계는 맞지만 다시 line을 다툽니다.

합계는 읽는 쪽이 모든 자리를 더해 구합니다. 이때 `packets`와 `bytes`를 따로 읽으므로, 그 사이에 패킷이 하나 더 세어지면 **두 값이 서로 다른 순간의 것**일 수 있습니다. 화면에 보일 통계라면 괜찮지만, 둘을 나눠 평균 길이를 정확히 구해야 한다면 다음 방법이 낫습니다.

자리를 atomic이 아닌 보통 `uint64_t`로 두면 안 됩니다. 한 스레드가 쓰는 동안 다른 스레드가 읽으면 data race이고, C11은 그 결과를 정하지 않습니다([N1570](https://www.open-std.org/jtc1/sc22/wg14/www/docs/n1570.pdf) 5.1.2.4의 25번째 문단).

### 모았다가 한 번에 더합니다

다른 방법은 지역 변수로 세다가 1,024개마다 mutex를 잡고 더하는 것입니다. `counters`에서 `batch`입니다. 처음의 코드에 지역 변수 하나만 더하면 됩니다.

```c
struct stats local = {0};                       /* one per thread, nobody else sees it */

/* for each packet */
local.packets++; local.bytes += bytes; local.errors += error;
if (local.packets == FLUSH_EVERY) {
    add_shared(id, local.packets, local.bytes, local.errors);          /* takes the mutex */
    local = (struct stats){0};
}

/* before the thread ends or goes to sleep */
if (local.packets) add_shared(id, local.packets, local.bytes, local.errors);
```

스레드 8개의 처리량은 6 ns짜리 패킷에서 1,161.0 Mpps로 `padded`의 88%였고, 105 ns부터는 같았습니다. mutex가 그대로 있는데도 이렇습니다. lock이 나쁜 것이 아니라 **패킷마다** 잡은 것이 나빴습니다.

세 값을 한 번에 더하므로, mutex를 잡고 읽으면 서로 맞는 값을 얻습니다. 대신 스레드마다 최대 1,023개가 아직 빠져 있습니다. 마지막 줄을 잊기 쉽습니다. 패킷이 끊겨 스레드가 잠들면 그 나머지는 다음 패킷이 올 때까지 통계에 나타나지 않습니다. 그래서 기다리기 전에도 더합니다.

### 어느 쪽을 고르나

| 필요한 것 | 방법 |
|---|---|
| 통계를 끈 빌드와 처리량이 거의 같음 | 지금 코드를 그대로 둠. `mutex`는 늘릴 스레드 수로도 확인 |
| 여러 값이 서로 맞아야 함, 조금 늦어도 됨 | `batch` |
| 언제 읽어도 거의 지금 값이어야 함 | `padded` |
| 32비트 마이크로컨트롤러의 두 코어 | `batch`. 또는 자리를 `uint32_t`로 두고 읽는 쪽이 늘어난 만큼 더함 |

마지막 줄에는 까닭이 있습니다. Arm GCC 14.2로 빌드하면 코어마다 되는 덧셈이 다릅니다. 링크 실패는 명령 대신 `__atomic_fetch_add_8` 같은 함수를 부르는데 이 툴체인에 그 함수가 없다는 뜻입니다.

| 코어 | 64비트 atomic 덧셈 | 32비트 atomic 덧셈 |
|---|---|---|
| Cortex-M4, M7 | 링크 실패 | `ldrex`와 `strex` |
| Cortex-M0+ | 링크 실패 | 링크 실패 |
| Cortex-A7, A9 | `ldrexd` | 됨 |

자리마다 쓰는 쪽이 하나뿐이면 덧셈 명령이 없어도 됩니다. 읽고, 1을 더하고, 쓰면 충분합니다. 이 코드는 Cortex-M0+에서도 링크됩니다.

```c
/* the only writer of this slot */
uint32_t n = atomic_load_explicit(&slot->packets, memory_order_relaxed);
atomic_store_explicit(&slot->packets, n + 1, memory_order_relaxed);

/* the reader, at least once in every 2^32 packets */
uint32_t now = atomic_load_explicit(&slot->packets, memory_order_relaxed);
total += (uint32_t)(now - last);        /* total is 64 bits, used by the reader only */
last = now;
```

`batch`를 쓰려면 두 코어가 함께 볼 수 있는 lock, 곧 칩의 하드웨어 세마포어나 스핀락이 있어야 합니다.

이 방법을 카운터가 아닌 곳에 쓸 때는 조심합니다. "남은 자리가 0이면 거절"처럼 **합계를 보고 바로 결정하는 값**은 나눌 수 없습니다. 나뉜 자리를 더하는 동안에도 값이 바뀌기 때문입니다.

## 내 프로그램에서 확인하는 순서

1. **통계를 끄고 잽니다.** 통계 고치는 줄을 빼고 빌드해 같은 부하를 줍니다. 빨라지는 만큼이 고쳐서 얻을 수 있는 최대입니다. 그대로면 통계는 문제가 아니므로 [4-10](/blog/embedded/performance-engineering/part4-10-smp-analysis)에서 다른 원인을 찾습니다.
2. **스레드 수를 1, 2, 4, 8로 바꿔 잽니다.** 제품에서 쓸 수까지 갑니다. 앞에서 본 것처럼 마지막 칸에서 갑자기 꺾일 수 있습니다.
3. **CPU 사용량과 스레드 전환 횟수를 함께 봅니다.** 느린 까닭을 나누는 단서입니다.
4. **한 가지만 고치고 같은 조건으로 다시 잽니다.**

3번에서 볼 것은 이렇습니다. 숫자는 105 ns짜리 패킷 800만 개를 스레드 8개로 처리했을 때입니다.

| | 쓴 CPU | 스레드 전환 | 읽는 법 |
|---|---:|---:|---|
| `mutex` | 7.3개 | 234,219 | 자고 깨는 일이 많음. lock을 의심 |
| `atomic` | 7.6개 | 682 | 바쁜데 느림. 같은 line에 쓰는 곳을 의심 |
| `packed` | 6.9개 | 202 | `atomic`과 같음. 변수가 달라도 line을 확인 |
| `padded` | 8.0개 | 87 | 바쁘고 빠름 |

`atomic`과 `packed`는 이 숫자로 구별되지 않습니다. 떨어뜨려 보면 압니다. `packed`는 자리를 띄우면 낫고, `atomic`은 변수가 하나뿐이라 띄워도 낫지 않습니다. 또 전환이 적다고 lock이 무죄인 것은 아닙니다. 스핀락은 자지 않고 돌면서 기다리므로 `atomic`처럼 보입니다.

Linux에서는 이 둘을 다음처럼 얻습니다. 첫 줄은 전체 횟수이고, 둘째 줄은 mutex가 커널에 도움을 청한 횟수까지 보여 줍니다. 둘째 줄에는 root 권한이 필요할 수 있습니다.

```bash
perf stat -e task-clock,context-switches ./counters mutex 8 1000000 60
perf stat -e context-switches,syscalls:sys_enter_futex ./counters mutex 8 1000000 60
```

lock이 의심되는데 여러 개라면 [4-03의 `lockstat.h`](/blog/embedded/performance-engineering/part4-03-lock-contention#내-프로그램의-lock마다-셉니다)로 하나씩 셉니다. `perf lock`은 이름과 달리 커널 안의 lock을 보여 주므로 이 mutex는 나오지 않습니다. line을 함께 쓰는 변수를 모르겠다면 [4-02의 `perf c2c`](/blog/embedded/performance-engineering/part4-02-false-sharing#perf-c2c--대상-pmu와-report를-연결)를 씁니다. 메모리 접근을 표본으로 뽑는 하드웨어가 필요해 가상 머신에서는 대개 돌지 않습니다.

## counters.c

측정에 쓴 프로그램 전체입니다. 인자는 통계를 고치는 방법, 스레드 수, 스레드마다 처리할 패킷 수, 패킷 하나에 할 계산의 양입니다.

```c title="counters.c"
#include <pthread.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/resource.h>
#include <time.h>

#define MAX_WORKERS 16
#define LINE 128                                /* cache line size of the target */
#define FLUSH_EVERY 1024

struct stats { uint64_t packets, bytes, errors; };
struct slot { _Atomic uint64_t packets, bytes, errors; };              /* 24 bytes */
struct padded_slot { _Alignas(LINE) struct slot s; };                  /* one line each */

static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
static struct stats shared;                     /* mutex, batch; changes only while lock is held */
static uint64_t taken, again;                   /* again: the last owner took the lock once more */
static int owner = -1;
static _Alignas(LINE) struct slot shared_atomic;
static _Alignas(LINE) struct slot packed[MAX_WORKERS];
static struct padded_slot padded[MAX_WORKERS];

enum mode { MUTEX, ATOMIC, PACKED, PADDED, BATCH, MODES };
static const char *const names[MODES] = {"mutex", "atomic", "packed", "padded", "batch"};
static enum mode mode;
static uint64_t packets_each;
static int rounds, workers;
static atomic_int ready;
static _Atomic uint32_t sink;                   /* keeps the work from being optimized away */

static void add_shared(int id, uint64_t packets, uint64_t bytes, uint64_t errors) {
    pthread_mutex_lock(&lock);
    taken++;
    again += owner == id;
    owner = id;
    shared.packets += packets;
    shared.bytes += bytes;
    shared.errors += errors;
    pthread_mutex_unlock(&lock);
}

static void add_atomic(struct slot *s, uint32_t bytes, uint32_t error) {
    atomic_fetch_add_explicit(&s->packets, 1, memory_order_relaxed);
    atomic_fetch_add_explicit(&s->bytes, bytes, memory_order_relaxed);
    if (error) atomic_fetch_add_explicit(&s->errors, 1, memory_order_relaxed);
}

static void *worker(void *arg) {
    int id = (int)(intptr_t)arg;
    uint32_t x = 2463534242u + (uint32_t)id;
    struct stats local = {0};

    atomic_fetch_add(&ready, 1);
    while (atomic_load(&ready) < workers) {}    /* start together */
    for (uint64_t i = 0; i < packets_each; i++) {
        for (int r = 0; r < rounds; r++) {      /* stands for handling one packet */
            x ^= x << 13; x ^= x >> 17; x ^= x << 5;
        }
        uint32_t bytes = 64 + x % 1024, error = x % 1000 == 0;
        switch (mode) {
        case MUTEX:  add_shared(id, 1, bytes, error); break;
        case ATOMIC: add_atomic(&shared_atomic, bytes, error); break;
        case PACKED: add_atomic(&packed[id], bytes, error); break;
        case PADDED: add_atomic(&padded[id].s, bytes, error); break;
        default:                                /* BATCH */
            local.packets++; local.bytes += bytes; local.errors += error;
            if (local.packets == FLUSH_EVERY) {
                add_shared(id, local.packets, local.bytes, local.errors);
                local = (struct stats){0};
            }
        }
    }
    if (local.packets) add_shared(id, local.packets, local.bytes, local.errors);
    atomic_fetch_add(&sink, x);
    return NULL;
}

static struct stats total(void) {               /* may run while the workers count */
    pthread_mutex_lock(&lock);
    struct stats t = shared;
    pthread_mutex_unlock(&lock);
    for (int i = -1; i < 2 * MAX_WORKERS; i++) {
        struct slot *s = i < 0 ? &shared_atomic : i < MAX_WORKERS ? &packed[i] : &padded[i - MAX_WORKERS].s;
        t.packets += atomic_load_explicit(&s->packets, memory_order_relaxed);
        t.bytes += atomic_load_explicit(&s->bytes, memory_order_relaxed);
        t.errors += atomic_load_explicit(&s->errors, memory_order_relaxed);
    }
    return t;
}

static double seconds(struct timespec t) { return (double)t.tv_sec + (double)t.tv_nsec / 1e9; }

int main(int argc, char **argv) {
    mode = MODES;
    if (argc == 5)
        for (int m = 0; m < MODES; m++) if (!strcmp(argv[1], names[m])) mode = (enum mode)m;
    if (mode == MODES) {
        fprintf(stderr, "usage: counters mutex|atomic|packed|padded|batch WORKERS PACKETS_EACH ROUNDS\n");
        return 2;
    }
    workers = atoi(argv[2]);
    packets_each = strtoull(argv[3], NULL, 10);
    rounds = atoi(argv[4]);
    if (workers < 1 || workers > MAX_WORKERS || packets_each < 1 || rounds < 1) {
        fprintf(stderr, "bad arguments\n");
        return 2;
    }
    pthread_t t[MAX_WORKERS];
    struct timespec a, b;
    clock_gettime(CLOCK_MONOTONIC, &a);
    for (int i = 0; i < workers; i++)
        if (pthread_create(&t[i], NULL, worker, (void *)(intptr_t)i)) { perror("pthread_create"); return 1; }
    for (int i = 0; i < workers; i++) pthread_join(t[i], NULL);
    clock_gettime(CLOCK_MONOTONIC, &b);

    double wall = seconds(b) - seconds(a);
    struct rusage u;
    getrusage(RUSAGE_SELF, &u);
    double cpu = (double)(u.ru_utime.tv_sec + u.ru_stime.tv_sec)
               + (double)(u.ru_utime.tv_usec + u.ru_stime.tv_usec) / 1e6;
    struct stats s = total();
    if (s.packets != packets_each * (uint64_t)workers) { fprintf(stderr, "lost packets\n"); return 1; }
    printf("%-6s %2d workers %8.2f Mpps  %4.1f CPUs busy  %8ld switches  %3.0f%% again\n", names[mode], workers,
           (double)s.packets / wall / 1e6, cpu / wall, u.ru_nvcsw + u.ru_nivcsw,
           taken ? 100.0 * (double)again / (double)taken : 0.0);
    return 0;
}
```

방법들을 번갈아 다섯 번씩 돌려 중앙값과 범위를 내는 스크립트입니다.

```bash title="sweep.sh"
#!/bin/bash
# usage: ./sweep.sh ROUNDS PACKETS_EACH     median of 5 runs, the modes take turns
set -euo pipefail
for run in 1 2 3 4 5; do
    for mode in mutex atomic packed padded batch; do
        for workers in 1 2 4 8; do ./counters $mode $workers $2 $1; done
    done
done | sort -k1,1 -k2,2n -k4,4n | awk '
    { v[NR % 5] = $4; cpu[NR % 5] = $6; sw[NR % 5] = $9; ag[NR % 5] = $11 }
    NR % 5 == 0 { if ($2 == 1) one = v[3]
                  printf "%-6s %d  %8.2f Mpps (%.2f to %.2f)  %5.2fx  %4.1f CPUs  %d switches  %s again\n", $1, $2, v[3], v[1], v[0], v[3] / one, cpu[3], sw[3], ag[3] }'
```

```bash
cc -std=gnu11 -O2 -pthread counters.c -o counters
chmod +x sweep.sh
./sweep.sh 3 10000000       # about 6 ns for each packet on the M2 Pro
./sweep.sh 60 1000000       # 105 ns
./sweep.sh 600 200000       # 1 us
./sweep.sh 6000 20000       # 10 us
```

첫 줄은 1분쯤 걸립니다. 패킷 하나의 시간은 `padded`에 스레드 1개일 때의 처리량으로 구합니다. 9.55 Mpps면 1000 ÷ 9.55로 약 105 ns입니다. 다른 칩에서는 같은 `ROUNDS`라도 시간이 다르므로 이 값부터 확인합니다. 두 번째 명령의 `mutex` 부분은 이렇게 나왔습니다. `again`은 lock을 바로 다시 잡은 비율입니다.

```text
mutex  1      9.28 Mpps (9.16 to 9.29)   1.00x   1.0 CPUs  7 switches  100% again
mutex  2      6.33 Mpps (6.23 to 6.38)   0.68x   1.6 CPUs  121509 switches  90% again
mutex  4      4.21 Mpps (4.03 to 4.33)   0.45x   3.0 CPUs  593093 switches  82% again
mutex  8      4.95 Mpps (4.93 to 5.06)   0.53x   7.3 CPUs  234219 switches  85% again
```

프로그램은 끝날 때 센 패킷 수가 맞는지 확인하고 틀리면 `lost packets`를 내며 실패합니다. 확인이 살아 있는지 보려면 `add_shared()`에서 lock과 unlock을 지우고 `mutex`를 스레드 8개로 돌립니다.

`ROUNDS`의 계산은 캐시도 메모리도 거의 쓰지 않습니다. 실제 패킷 처리는 메모리를 읽으므로 스레드를 늘렸을 때 다른 한계가 먼저 올 수 있습니다. 그래서 이 프로그램은 통계가 손해를 내는 조건을 찾는 데 쓰고, 고친 효과는 실제 데몬에서 잽니다.

## 정리

- lock을 없애는 것과 공유를 없애는 것은 다릅니다. mutex를 atomic으로 바꿔도 모두가 같은 line에 쓰면 스레드를 늘린 만큼 빨라지지 않습니다.
- 빈 반복문으로 잰 순위는 실제 순위가 아닙니다. 패킷 하나의 시간을 넣자 `mutex`와 `atomic`이 뒤집혔습니다.
- 패킷마다 쓰지 않으면 mutex로도 충분합니다. 모았다가 더하거나 자리를 나눕니다.
- 통계를 끈 빌드가 고쳐서 얻을 수 있는 최대를 먼저 알려 줍니다.

이 사례의 병목은 코어끼리 같은 곳에 쓰는 것이었습니다. 다음 사례에서는 코어가 아니라 장치가 메모리에 쓰는 [카메라 payload와 DMA 경로](/blog/embedded/performance-engineering/part6-04-case-dma-tuning)를 조사합니다.

## 관련 항목

- [6-02: 행렬 곱 성능 사례](/blog/embedded/performance-engineering/part6-02-case-cache-thrashing) — 가설마다 하나만 바꿔 재는 같은 방법으로 캐시를 조사한 앞 사례
- [4-03: Lock Contention 분석](/blog/embedded/performance-engineering/part4-03-lock-contention) — lock이 여럿일 때 어느 것이 왜 막히는지 재는 법
- [4-02: False Sharing 진단](/blog/embedded/performance-engineering/part4-02-false-sharing) — 어느 변수가 line을 함께 쓰는지 찾는 법
- [Modern Recipes 9-09](/blog/embedded/modern-recipes/part9-09-false-sharing) — 스레드별 카운터를 둘 곳, `thread_local`과 커널의 per-CPU 변수
- [1-07: 성능 모델링](/blog/embedded/performance-engineering/part1-07-modeling) — 스레드를 늘려 얻을 수 있는 한계를 식으로 계산하기
