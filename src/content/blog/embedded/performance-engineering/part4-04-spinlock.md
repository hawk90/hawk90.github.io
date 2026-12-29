---
title: "Spinlock 성능 분석 — Spin-Wait vs Context Switch·Ticket·MCS"
slug: "embedded/performance-engineering/part4-04-spinlock"
date: 2026-04-26T09:03:00
description: "공정한 MCS lock으로 바꿨는데 처리량이 mutex의 5분의 1로 떨어졌습니다. lock 다섯 가지의 처리량과 CPU 사용량을 읽고, 순서를 지키는 spinlock이 언제 무너지는지, 언제 돌고 언제 잠들지 정하는 방법을 봅니다."
series: "Embedded Performance Engineering"
seriesOrder: 33
tags: [spinlock, smp, ticket-lock, mcs]
topics: ["embedded"]
---

## 한 줄 요약

> **Spinlock은 lock을 쥔 스레드와 다음 차례인 스레드가 둘 다 실행 중일 때만 빠릅니다.** 어느 한쪽이 CPU를 잃으면 나머지는 CPU를 태우며 기다립니다. 순서를 지키는 lock일수록 이런 일이 자주 생깁니다.

## 공정한 lock으로 바꿨더니 느려졌다

작업 스레드 8개가 통계 하나를 함께 갱신합니다. 갱신에는 약 100 µs가 걸리고 lock 하나로 보호합니다. mutex를 쓰다가, 도착한 순서대로 들어가고 코어가 많아도 잘 버틴다는 MCS lock으로 바꿨습니다. 처리량은 초당 4,900번에서 900번으로 떨어졌습니다. 순서를 정하지 않고 먼저 본 쪽이 가져가는 단순한 spinlock(TTAS)은 9,200번이었습니다. 실제 갱신 대신 약 100 µs 동안 도는 빈 반복문을 넣고 잰 값입니다.

이 글은 이 결과를 따라가며 세 가지에 답합니다.

- lock마다 기다리는 방법이 어떻게 다른가
- 순서를 지키는 lock이 왜 무너졌나
- 내 코드에서는 돌면서 기다릴까, 잠들까

애초에 잠들 수 없는 곳이라 mutex를 쓸 수 없는 경우는 [Modern Recipes 9-07](/blog/embedded/modern-recipes/part9-07-spinlock-vs-mutex)에서 고릅니다. 여기서는 둘 다 쓸 수 있을 때의 비용을 다룹니다.

## 네 가지 spinlock은 기다리는 방법이 다르다

Spinlock은 lock이 풀릴 때까지 잠들지 않고 반복문을 돕니다. 무엇을 보며 도는지, 풀리면 누가 가져가는지가 다릅니다.

| Lock | 기다리면서 하는 일 | 풀리면 누가 갖나 | 풀릴 때 다시 읽는 코어 |
|---|---|---|---|
| TAS | 공유 변수에 계속 씀 | 먼저 성공한 쪽 | 기다리는 코어 모두 |
| TTAS | 공유 변수를 읽음 | 먼저 성공한 쪽 | 기다리는 코어 모두 |
| Ticket | 지금 불린 번호를 읽음 | 번호 순서 | 기다리는 코어 모두 |
| MCS | 자기 노드의 표시를 읽음 | 줄 선 순서 | 다음 코어 하나 |

아래 파일에 네 가지가 모두 있습니다. 각 `*_lock` 함수의 반복문이 표의 둘째 열입니다.

```c title="locks.h"
/* locks.h - four spinlocks; they differ in what a waiter does while it waits */
#include <stdatomic.h>
#include <stdbool.h>
#include <stddef.h>

static inline void cpu_relax(void) {
#if defined(__aarch64__)
    __asm__ volatile("yield");
#elif defined(__x86_64__)
    __asm__ volatile("pause");
#endif
}

typedef struct { atomic_int locked; } spinlock;

static inline void tas_lock(spinlock *l) {            /* waits by writing */
    while (atomic_exchange_explicit(&l->locked, 1, memory_order_acquire))
        cpu_relax();
}

static inline void ttas_lock(spinlock *l) {           /* waits by reading */
    while (atomic_exchange_explicit(&l->locked, 1, memory_order_acquire))
        while (atomic_load_explicit(&l->locked, memory_order_relaxed))
            cpu_relax();
}

static inline void spin_unlock(spinlock *l) {
    atomic_store_explicit(&l->locked, 0, memory_order_release);
}

typedef struct { atomic_uint next, serving; } ticket_lock_t;

static inline void ticket_lock(ticket_lock_t *l) {       /* waits for its number */
    unsigned mine = atomic_fetch_add_explicit(&l->next, 1, memory_order_relaxed);
    while (atomic_load_explicit(&l->serving, memory_order_acquire) != mine)
        cpu_relax();
}

static inline void ticket_unlock(ticket_lock_t *l) {
    atomic_fetch_add_explicit(&l->serving, 1, memory_order_release);
}

typedef struct mcs_node mcs_node;
struct mcs_node {
    _Atomic(mcs_node *) next;
    atomic_bool waiting;
};
typedef struct { _Atomic(mcs_node *) tail; } mcs_lock_t;

static inline void mcs_lock_init(mcs_lock_t *lock) { atomic_init(&lock->tail, NULL); }

static inline void mcs_lock_acquire(mcs_lock_t *lock, mcs_node *node) {
    atomic_store_explicit(&node->next, NULL, memory_order_relaxed);
    atomic_store_explicit(&node->waiting, true, memory_order_relaxed);
    mcs_node *before = atomic_exchange_explicit(&lock->tail, node, memory_order_acq_rel);
    if (before != NULL) {
        atomic_store_explicit(&before->next, node, memory_order_release);
        while (atomic_load_explicit(&node->waiting, memory_order_acquire))
            cpu_relax();                                 /* reads only its own node */
    }
}

static inline void mcs_lock_release(mcs_lock_t *lock, mcs_node *node) {
    mcs_node *after = atomic_load_explicit(&node->next, memory_order_acquire);
    if (after == NULL) {
        mcs_node *expected = node;
        if (atomic_compare_exchange_strong_explicit(&lock->tail, &expected, NULL,
                memory_order_release, memory_order_relaxed))
            return;
        while ((after = atomic_load_explicit(&node->next, memory_order_acquire)) == NULL)
            cpu_relax();                                 /* someone is just joining */
    }
    atomic_store_explicit(&after->waiting, false, memory_order_release);
}
```

`cpu_relax()`는 "기다리는 중"이라고 코어에 알리는 명령입니다. arm64에서는 `yield`, x86에서는 `pause`이고, 운영체제에 CPU를 넘기는 것은 아닙니다. 메모리 순서와 `LDREX`/`STREX`로 내려가는 구현은 [RTOS 4-08](/blog/embedded/rtos/practical-internals/part4-08-spinlock-smp)에서 다룹니다.

### Test-and-Set (TAS)

매번 1을 써 보고, 원래 값이 0이었으면 얻은 것입니다. 실패한 시도도 쓰기입니다. 쓰려면 cache line을 자기 것으로 가져와야 하므로, 기다리는 코어들 사이를 line이 계속 오갑니다.

### Test-and-Test-and-Set (TTAS)

값이 0이 될 때까지 읽기만 하다가, 0을 본 뒤에만 씁니다. 읽는 동안에는 코어마다 자기 캐시의 사본을 봅니다. 대신 풀리는 순간 기다리던 코어가 한꺼번에 달려듭니다. 어느 쪽이 line을 덜 옮기는지는 [4-09](/blog/embedded/performance-engineering/part4-09-cache-coherency)에서 횟수로 셉니다.

### Ticket과 MCS

둘 다 줄을 세웁니다. Ticket은 번호표를 뽑고 전광판 하나를 모두가 봅니다. MCS(Mellor-Crummey와 Scott)는 줄 선 스레드가 저마다 자기 노드를 보고, 앞사람이 내 노드를 고쳐 줍니다. 그래서 풀 때 다시 읽는 코어가 하나뿐입니다. 코어가 많을 때 MCS가 잘 버틴다는 말은 이 차이에서 나옵니다.

`mcs_lock_release()`는 두 갈래입니다. 뒤에 선 노드가 없으면 `tail`을 비우고 끝냅니다. 그사이 누가 줄을 서고 있으면 그 노드가 이어질 때까지 잠깐 기다렸다가 넘깁니다. 노드는 줄을 서기 전부터 `mcs_lock_release()`가 돌아올 때까지 살아 있어야 합니다. 그 전에 사라지면 뒷사람이 없어진 메모리에 씁니다.

순서를 지키면 가장 오래 기다린 시간이 줄어듭니다. 스레드 4개가 약 100 µs씩 쥐었을 때, 100번 중 가장 느린 한 번의 경계(p99)는 TTAS가 3,089 µs, Ticket이 245 µs였습니다.

## 처리량과 CPU 사용량

스레드 8개가 lock 하나를 다투고, lock 밖에서도 같은 길이의 일을 합니다. 단위는 초당 천 번이고, 5회 가운데 중앙값입니다.

| 쥔 시간 | TAS | TTAS | Ticket | MCS | `pthread_mutex` |
|---|---:|---:|---:|---:|---:|
| 약 0.1 µs | 1,394 | 1,946 | 1,340 | 190 | 2,409 |
| 약 1 µs | 654 | 763 | 480 | 718 | 370 |
| 약 10 µs | 34.7 | 27.5 | 60.8 | 80.3 | 41.7 |
| 약 100 µs | 7.0 | 9.2 | 1.3 | 0.9 | 4.9 |

Apple M2 Pro에서 QEMU(HVF)로 돌린 Debian 13 arm64 가상 머신의 값입니다. 가상 CPU(vCPU)가 8개이고 커널은 6.12.116, 컴파일러는 GCC 14.2.0, glibc는 2.41입니다. 같은 Mac에서 다른 작업도 돌고 있었습니다. [아래](#내-보드에서-재기)의 프로그램은 같은 조건을 재도록 새로 쓴 것이고, 표의 값을 잰 프로그램은 아닙니다. 다른 보드에 옮겨 쓸 수 있는 값이 아니라 **읽는 법을 보이는 예**입니다.

### lock이 일한 시간을 구한다

숫자를 그대로 비교하기 전에 상한부터 구합니다. lock 안에는 한 번에 하나만 들어가므로 100 µs씩 쥐면 초당 10,000번이 한계입니다. 표의 값에 쥔 시간을 곱하면 **누군가 lock을 쥐고 일한 시간의 비율**이 나옵니다. 쥔 시간이 대략의 값이라 결과도 대략의 값입니다. 측정할 때의 반복문으로 계산하면 실제로 쥔 시간은 적힌 것보다 10%쯤 길어서, 비율도 그만큼 더 높을 수 있습니다.

| 쥔 시간 | TAS | TTAS | Ticket | MCS | `pthread_mutex` |
|---|---:|---:|---:|---:|---:|
| 약 0.1 µs | 14% | 19% | 13% | 2% | 24% |
| 약 1 µs | 65% | 76% | 48% | 72% | 37% |
| 약 10 µs | 35% | 28% | 61% | 80% | 42% |
| 약 100 µs | 70% | 92% | 13% | 9% | 49% |

- **0.1 µs에서는 모두 낮습니다.** 일보다 lock을 넘기는 시간이 더 깁니다. 어떤 lock을 고르든 대부분을 넘기는 데 쓰므로, lock을 바꾸기보다 잡는 횟수를 줄입니다.
- **100 µs의 MCS는 9%입니다.** 나머지 91% 동안에는 아무도 lock 안에서 일하지 못했습니다. 넘기는 데 드는 시간은 0.1 µs 줄을 보면 몇 µs 정도이므로, 100 µs마다 약 1 ms씩 비는 것을 설명하지 못합니다. 다음 차례가 실행되지 않았다고 의심할 만합니다.
- **모든 구간에서 이기는 lock은 없습니다.** 쥔 시간마다 가장 빠른 것이 다릅니다.

### 처리량이 비슷하면 CPU를 본다

같은 실행에서 spinlock은 CPU를 6.0~8.0개, mutex는 1.2~4.6개 썼습니다. 스레드를 4개로 줄이고 100 µs씩 쥐게 하면 무너지는 lock이 없어 비교하기 좋습니다.

| | 초당 횟수 | 사용한 CPU | 한 번에 쓴 CPU 시간(계산) |
|---|---:|---:|---:|
| spinlock 네 가지 | 9,300~9,600 | 3.7~4.0개 | 약 390~430 µs |
| mutex | 8,200 | 1.8개 | 약 220 µs |

한 번에 필요한 일은 lock 안팎을 합쳐 약 200 µs입니다. mutex는 거의 그만큼만 썼고 spinlock은 두 배를 썼습니다. 처리량 13~17%를 얻으려고 CPU 두 개를 더 태운 셈입니다. 그 CPU에서 할 다른 일이 있다면 손해입니다.

## 순서를 지키는 lock은 왜 무너지나

Ticket과 MCS는 lock이 비었더라도 **다음 차례만** 들어갈 수 있습니다. 그 스레드가 CPU를 잃은 상태라면 나머지는 실행 중이어도 들어가지 못합니다.

![위쪽은 순서대로 넘기는 lock이다. 다음 차례인 스레드 2가 CPU를 빼앗긴 동안 lock이 비어 있어도 스레드 1, 3, 4가 기다린다. 아래쪽은 실행 중인 쪽이 가져가는 lock이다. 같은 동안 스레드 3, 4, 1이 차례로 일한다](/images/blog/perf-eng/diagrams/part4-04-next-in-line.svg)

얼마나 손해인지 간단한 모델로 봅니다. 스레드마다 CPU가 하나씩 있고, 가끔 그 CPU를 4 ms씩 빼앗깁니다. lock을 넘기는 비용은 0으로 두었습니다. 바꾸는 것은 빼앗기는 비율과 스레드의 수입니다.

```python title="stall.py"
# stall.py - threads share one lock; now and then a CPU is taken away from its thread
import random

HOLD = 100.0                                    # us inside the lock, and the same outside
AWAY = 4000.0                                   # how long a CPU is gone, us
END  = 20_000_000.0                             # 20 s

def run(threads, share, fifo):
    rng = random.Random(1)
    gone = [[] for _ in range(threads)]         # (from, to) periods without a CPU
    for periods in gone:
        t = 0.0
        while share and t < END * 2:
            t += rng.expovariate(share / (AWAY * (1 - share)))
            periods.append((t, t + AWAY))
            t += AWAY
    at = [0] * threads

    def running_from(i, t):                     # first moment >= t with a CPU
        while at[i] < len(gone[i]) and gone[i][at[i]][1] <= t: at[i] += 1
        if at[i] < len(gone[i]) and gone[i][at[i]][0] <= t: return gone[i][at[i]][1]
        return t

    def work(i, t, amount):                     # finish time of CPU work begun at t
        t = running_from(i, t)
        while at[i] < len(gone[i]) and gone[i][at[i]][0] < t + amount:
            amount -= gone[i][at[i]][0] - t
            t = gone[i][at[i]][1]
            at[i] += 1
        return t + amount

    ready = [work(i, 0.0, rng.random() * HOLD) for i in range(threads)]
    free, done = 0.0, 0
    while free < END:
        now = max(free, min(ready))
        waiting = [i for i in range(threads) if ready[i] <= now]
        if fifo:                                # the first in line, running or not
            i = min(waiting, key=lambda k: ready[k])
        else:                                   # whoever is running sees it first
            rng.shuffle(waiting)
            i = min(waiting, key=lambda k: running_from(k, now))
        free = work(i, now, HOLD)
        ready[i] = work(i, free, HOLD)
        done += 1
    return done * HOLD / free

print("CPU gone  threads   any order   in order   all running")
for share in 0.0, 0.02, 0.10:
    for threads in 4, 8:
        print(f"{share:7.0%} {threads:8}   {run(threads, share, False):8.0%} {run(threads, share, True):10.0%}"
              f" {(1 - share) ** threads:12.0%}")
```

```text
$ python3 stall.py
CPU gone  threads   any order   in order   all running
     0%        4       100%       100%         100%
     0%        8       100%       100%         100%
     2%        4        98%        91%          92%
     2%        8        98%        79%          85%
    10%        4        89%        59%          66%
    10%        8        91%        30%          43%
```

`any order`와 `in order`는 lock이 일한 시간의 비율입니다. 마지막 열은 모든 스레드가 동시에 실행 중일 확률입니다.

- **아무도 CPU를 잃지 않으면 차이가 없습니다.** 다만 이 모델은 lock을 넘기는 비용을 0으로 두었습니다. 실제로 순서를 지키는 것이 공짜라는 뜻은 아닙니다.
- **10%씩 잃으면** 순서가 없는 쪽은 약 90%로, lock을 쥔 스레드가 멈춘 만큼만 손해를 봅니다. 순서대로 넘기는 쪽은 스레드 4개에서 59%, 8개에서 30%입니다.
- **스레드가 늘수록 나빠집니다.** 줄에 선 스레드가 하나라도 멈추면 언젠가 그 차례에서 모두 멈추기 때문입니다. 결과는 마지막 열보다 조금 더 낮습니다.
- **한 번에 얼마나 오래 빼앗기는지도 중요합니다.** 같은 10%라도 `AWAY`를 40 ms로 늘리면 스레드 8개의 `in order`는 약 26%입니다. 0.2 ms로 줄이면 스레드가 4개든 8개든 약 70%로, 늘린 손해가 보이지 않습니다.

이 모델이 표를 다 설명하지는 않습니다. 가상 머신에서 vCPU를 얼마나 빼앗겼는지 재지 않았고, 10 µs에서 MCS가 가장 빨랐던 까닭도 여기에는 없습니다. 표의 줄마다 Mac의 부하가 달랐을 수 있습니다. 모델이 말하는 것은 **스레드가 멈출 수 있는 곳에서 순서를 지키는 spinlock은 크게 느려질 수 있다**는 방향입니다.

### 스레드가 멈추는 곳

| 환경 | 멈추는 까닭 | 할 수 있는 일 |
|---|---|---|
| 사용자 프로그램, 스레드가 코어보다 많음 | 스케줄러가 다른 스레드를 실행 | mutex를 씀. 스레드를 코어 수보다 적게 둠 |
| 가상 머신 | 호스트가 vCPU를 멈춤. 게스트 안에서는 막을 수 없음 | mutex를 씀 |
| 커널이나 RTOS에서 선점을 막고 쥠 | 인터럽트만 끼어듦 | 순서를 지키는 lock도 쓸 수 있음. 인터럽트 처리 시간을 더해 계산 |

Linux 커널의 보통 spinlock은 셋째 줄에 해당합니다. PREEMPT_RT를 켠 커널은 예외입니다. `spinlock_t`가 잠들 수 있는 lock으로 바뀝니다([Modern Recipes 9-07](/blog/embedded/modern-recipes/part9-07-spinlock-vs-mutex#preempt_rt에서-달라지는-점)). v6.12의 [`qspinlock.c`](https://github.com/torvalds/linux/blob/v6.12/kernel/locking/qspinlock.c#L30-L62)는 MCS를 4바이트로 줄인 것입니다. 커널도 가상 머신에서는 같은 문제를 만납니다. 그래서 [`qspinlock_paravirt.h`](https://github.com/torvalds/linux/blob/v6.12/kernel/locking/qspinlock_paravirt.h)는 앞 노드의 vCPU가 실행 중이 아니면 도는 것을 멈추고 자기 vCPU를 재웁니다. v6.12에서 이 기능은 x86에는 있고 arm64에는 없습니다.

## 돌까, 잠들까

잠들면 CPU를 내주는 대신 재우고 깨우는 비용이 듭니다. 같은 가상 머신에서 두 스레드가 futex(Linux에서 스레드를 재우고 깨우는 시스템 콜)로 차례를 주고받게 했더니, 한 번 넘기는 데 같은 CPU에서는 650 ns, 서로 다른 CPU 사이에서는 13,108 ns가 걸렸습니다. 이것도 이 환경의 값이고, 잰 프로그램은 남아 있지 않습니다. 자릿수만 참고합니다.

그래서 비교할 것은 쥔 시간이 아니라 **기다릴 시간**입니다. 쥐는 시간이 2 µs라도 앞에 7개가 있으면 14 µs를 기다립니다.

- 기다릴 시간이 재우고 깨우는 비용보다 짧으면 도는 편이 쌉니다.
- 더 길면 잠드는 편이 쌉니다.
- 모르면 **그 비용만큼만 돌다가 잠듭니다.** 비용을 13 µs라고 하면, 바로 풀릴 때는 돈 만큼만 쓰고 오래 걸릴 때는 13 + 13 = 26 µs를 씁니다. 처음부터 잠들었을 때의 두 배를 넘지 않습니다(계산값).

언제 끝날지 모르는 일은 계산할 것도 없습니다. **spinlock을 쥔 채 네트워크의 응답이나 플래시 쓰기를 기다리지 않습니다.** 그동안 다른 코어가 모두 돌며 기다립니다. 필요한 값만 복사하고 lock을 푼 뒤에 기다립니다.

마지막 방법이 adaptive mutex입니다. glibc의 `PTHREAD_MUTEX_ADAPTIVE_NP`는 한도까지 돌고 잠듭니다. 한도는 고정된 값이 아니라, 지난번에 돈 횟수를 기억해 정해진 상한 안에서 조절합니다. 효과는 [4-05](/blog/embedded/performance-engineering/part4-05-mutex)에서 봅니다. Linux 커널의 mutex는 횟수 대신 [lock을 쥔 태스크가 실행 중인지](https://docs.kernel.org/6.12/locking/mutex-design.html)를 봅니다. 실행 중이면 곧 풀릴 테니 돌고, 아니면 잠듭니다. 앞 절에서 본 문제를 직접 확인하는 방법입니다.

### 코어가 하나라면 돌지 않는다

코어가 하나면 기다리는 스레드가 도는 동안 lock을 쥔 스레드는 실행될 수 없습니다. 기다리는 쪽의 우선순위가 더 높으면 스스로 양보하지 않는 한 끝나지 않습니다.

같은 가상 머신에서 두 스레드를 CPU 하나에 고정해 봤습니다. 보통 우선순위의 스레드가 lock을 쥐고 20 ms짜리 일을 하고, `SCHED_FIFO` 우선순위 50인 스레드가 돌며 기다립니다. 세 번 모두 950 ms 넘게 걸렸습니다. 이 프로그램도 남아 있지 않지만 까닭은 커널 코드에서 확인됩니다. Linux v6.12는 보통 스레드에게 [1초마다 50 ms를 남겨 둡니다](https://github.com/torvalds/linux/blob/v6.12/kernel/sched/deadline.c#L1637-L1640). 끝나기라도 한 것은 그 덕분입니다. 그런 장치가 없는 RTOS라면 영원히 멈춥니다.

단일 코어 Cortex-M에서는 인터럽트를 잠깐 막거나 mutex를 씁니다([RTOS 3-01](/blog/embedded/rtos/practical-internals/part3-01-critical-section)). 코어가 둘 이상인 MCU에서는 코어 사이에 spinlock이 필요하지만, 같은 코어의 인터럽트와 선점은 따로 막습니다. Zephyr의 [`k_spin_lock()`](https://github.com/zephyrproject-rtos/zephyr/blob/v3.7.0/include/zephyr/spinlock.h)은 자기 코어의 인터럽트를 먼저 막고 lock을 잡습니다. RP2040은 칩에 spinlock 32개가 있고, [데이터시트](https://datasheets.raspberrypi.com/rp2040/rp2040-datasheet.pdf) 2.3.1.3절은 짧은 구간에만 쓰라고 권합니다.

## 내 보드에서 재기

아래 프로그램을 `locks.h`와 같은 폴더에 둡니다. 다섯 lock의 처리량과 함께, 앞에서 손으로 구한 두 값(lock이 일한 비율, 한 번에 쓴 CPU 시간)도 출력합니다.

```c title="spinbench.c"
/* spinbench.c - throughput and CPU use of one lock shared by T threads */
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/resource.h>
#include <time.h>
#include "locks.h"

static _Alignas(128) spinlock spin;
static _Alignas(128) ticket_lock_t ticket;
static _Alignas(128) mcs_lock_t mcs;
static _Alignas(128) pthread_mutex_t mutex = PTHREAD_MUTEX_INITIALIZER;
static _Alignas(128) long counter;               /* plain: the lock must protect it */
static const char *names[] = {"tas", "ttas", "ticket", "mcs", "mutex"};
static int kind = -1;
static long inside, outside, ops;

static void burn(long n) { for (volatile long i = 0; i < n; i++) { } }

static void *worker(void *unused) {
    (void)unused;
    _Alignas(128) mcs_node node;
    for (long i = 0; i < ops; i++) {
        burn(outside);
        switch (kind) {
        case 0: tas_lock(&spin); break;
        case 1: ttas_lock(&spin); break;
        case 2: ticket_lock(&ticket); break;
        case 3: mcs_lock_acquire(&mcs, &node); break;
        default: pthread_mutex_lock(&mutex);
        }
        burn(inside);
        counter++;
        switch (kind) {
        case 0: case 1: spin_unlock(&spin); break;
        case 2: ticket_unlock(&ticket); break;
        case 3: mcs_lock_release(&mcs, &node); break;
        default: pthread_mutex_unlock(&mutex);
        }
    }
    return NULL;
}

static double seconds(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return t.tv_sec + t.tv_nsec / 1e9;
}

static double cpu_seconds(void) {
    struct rusage r;
    getrusage(RUSAGE_SELF, &r);
    return r.ru_utime.tv_sec + r.ru_stime.tv_sec + (r.ru_utime.tv_usec + r.ru_stime.tv_usec) / 1e6;
}

int main(int argc, char **argv) {
    for (int i = 0; argc == 6 && i < 5; i++) if (!strcmp(argv[1], names[i])) kind = i;
    int threads = argc == 6 ? atoi(argv[2]) : 0;
    if (kind < 0 || threads < 1 || threads > 64 || (ops = atol(argv[5])) < 1) {
        fprintf(stderr, "usage: %s tas|ttas|ticket|mcs|mutex THREADS IN OUT OPS\n", argv[0]);
        return 2;
    }
    inside = atol(argv[3]);
    outside = atol(argv[4]);

    double t0 = seconds();                       /* cost of the loop itself */
    burn(20000000);
    double unit = (seconds() - t0) / 20000000;

    mcs_lock_init(&mcs);
    pthread_t id[64];
    double wall = seconds(), cpu = cpu_seconds();
    for (int i = 0; i < threads; i++) if (pthread_create(&id[i], NULL, worker, NULL)) return 1;
    for (int i = 0; i < threads; i++) pthread_join(id[i], NULL);
    wall = seconds() - wall;
    cpu = cpu_seconds() - cpu;

    double rate = threads * ops / wall, hold = inside * unit;
    printf("%-6s threads %2d  hold %7.2f us  %9.0f/s  lock busy %4.0f%%  cores %.1f  cpu/op %7.2f us  %s\n",
           names[kind], threads, hold * 1e6, rate, rate * hold * 100, cpu / wall,
           cpu / (threads * ops) * 1e6, counter == threads * ops ? "ok" : "COUNTER WRONG");
    return counter != threads * ops;
}
```

빌드하고 스레드 4개로 다섯 가지를 차례로 돌립니다.

```bash
gcc -O2 -pthread spinbench.c -o spinbench
for k in tas ttas ticket mcs mutex; do ./spinbench $k 4 500 500 200000; done
```

인자는 lock의 종류, 스레드 수, lock 안과 밖에서 도는 횟수, 스레드마다 잡는 횟수입니다. macOS와 Clang 21에서 다섯 가지가 모두 `ok`로 끝났고 ThreadSanitizer도 경고하지 않았습니다. 이 확인은 **lock이 값을 지킨다**는 것까지입니다. 속도는 새로 재지 않았습니다.

결과를 읽는 순서입니다.

1. 마지막 칸이 `ok`인지 봅니다. `COUNTER WRONG`이면 lock이 틀린 것이라 나머지는 볼 필요가 없습니다.
2. `hold`가 내 임계구역의 길이와 비슷하도록 횟수를 바꿉니다.
3. 스레드 수를 코어 수보다 적게, 같게, 많게 바꿔 세 번 잽니다. `ticket`과 `mcs`의 `lock busy`가 뒤로 갈수록 뚝 떨어지면 이 글과 같은 문제입니다. 코어보다 많을 때는 아주 오래 걸릴 수 있으니 횟수를 줄여 시작합니다.
4. 처리량이 비슷한 후보끼리는 `cpu/op`이 작은 쪽을 고릅니다.

## 증상으로 찾기

증상이 같아도 원인이 다를 수 있으므로, 오른쪽 열로 가른 뒤에 고칩니다.

| 증상 | 의심할 것 | 구별하는 법 |
|---|---|---|
| CPU는 가득 찼는데 처리량이 낮음 | 다음 차례나 lock을 쥔 스레드가 멈춤 | 스레드를 코어 수보다 적게 줄여 다시 잼. Ticket과 MCS가 TTAS와 비슷한 수준으로 돌아오면 가능성이 큼 |
| 위와 같은데 스레드를 줄여도 모든 lock이 낮음 | lock을 넘기는 비용이 일보다 큼 | 여러 건을 모아 한 번에 처리해 봄. 처리량이 크게 오르면 맞음 |
| 평소에는 빠른데 가끔 아주 오래 기다림 | 순서가 없는 lock에서 한 스레드가 계속 밀림 | 스레드마다 가장 오래 기다린 시간을 기록. 몇 개만 길면 맞음 |
| 한 코어에서 완전히 멈춤 | lock을 쥔 채 인터럽트가 같은 lock을 잡음 | 호출 스택의 맨 위가 lock 함수이고, 인터럽트 핸들러가 그것을 불렀으며, 그 아래에 임계구역을 실행하던 코드가 있음 |

Linux에서는 `/proc/<PID>/task/<TID>/status`의 `nonvoluntary_ctxt_switches`로 스레드가 원하지 않게 CPU를 내준 횟수를 볼 수 있습니다. 가상 머신에서 호스트가 vCPU를 멈춘 것은 이 숫자에 나오지 않습니다.

표의 마지막 줄은 비용이 아니라 버그입니다. 처음 부른 lock 함수는 이미 lock을 얻고 돌아왔으므로 스택에 남아 있지 않습니다. lock 함수가 두 번 나오기를 기다리면 놓칩니다. Linux 커널에서는 인터럽트와 함께 쓰는 lock을 [`spin_lock_irqsave()`](https://docs.kernel.org/6.12/locking/spinlocks.html)로 잡습니다. 같은 CPU의 인터럽트를 막아 두 번째 획득이 생기지 않게 합니다.

처음의 통계 갱신에는 mutex를 씁니다. 100 µs는 재우고 깨우는 비용보다 길고, 가상 머신이라 스레드가 언제든 멈출 수 있습니다. TTAS가 두 배 가까이 빨랐지만 CPU를 6개 이상 쓰고, 오래 밀리는 스레드가 생길 수 있습니다. 그보다 먼저 할 일은 100 µs를 줄이는 것입니다. 스레드마다 따로 모았다가 가끔 합치면 lock을 다툴 일이 거의 없어집니다([4-03](/blog/embedded/performance-engineering/part4-03-lock-contention)).

## 정리

- 처리량에 쥔 시간을 곱하면 lock이 일한 비율이 나옵니다. 기다리는 스레드가 있는데 이 값이 낮으면 넘기는 데 시간이 들거나 다음 차례가 멈춘 것입니다.
- 순서를 지키는 lock은 오래 밀리는 스레드를 없애 주지만, 줄에 선 스레드가 모두 계속 실행될 때만 빠릅니다.
- 기다릴 시간과 재우고 깨우는 비용을 비교합니다. 모르면 그 비용만큼만 돌다가 잠듭니다.
- 사용자 프로그램과 가상 머신에서는 mutex부터 씁니다. Spinlock은 재 본 뒤에 고릅니다.
- 코어가 하나면 돌며 기다리지 않습니다.

## 관련 항목

- [4-03: Lock Contention](/blog/embedded/performance-engineering/part4-03-lock-contention) — lock을 바꾸기 전에 다툼 자체를 줄이는 방법
- [RTOS 4-08: SMP Spinlock](/blog/embedded/rtos/practical-internals/part4-08-spinlock-smp) — 같은 lock을 `LDREX`/`STREX`와 `WFE`로 구현하기
- [Modern Recipes 9-07: Spinlock과 Mutex](/blog/embedded/modern-recipes/part9-07-spinlock-vs-mutex) — 인터럽트와 데이터를 나눌 때 고르는 기준

## 다음 글

[4-05: Mutex 성능](/blog/embedded/performance-engineering/part4-05-mutex) — 다툼이 없을 때 mutex가 얼마나 싼지, 잠들 때 무슨 일이 일어나는지 다룹니다.
