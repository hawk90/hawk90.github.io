---
title: "Lock-Free 자료구조 성능 — CAS·ABA·Hazard Pointer·Epoch Reclamation"
slug: "embedded/performance-engineering/part4-07-lock-free"
date: 2026-04-26T09:06:00
description: "mutex로 감싼 스택을 lock-free로 바꾸면 무엇이 좋아지는지 잽니다. 처리량, 스레드 하나가 멈췄을 때 나머지의 진행, 해제하지 못하고 쌓이는 노드를 mutex·hazard pointer·epoch로 비교하고 바꿀지 정합니다."
series: "Embedded Performance Engineering"
seriesOrder: 36
tags: [lock-free, cas, aba, hazard-pointer, epoch]
topics: ["embedded"]
---

## 한 줄 요약

> **lock-free가 약속하는 것은 속도가 아니라, 한 스레드가 멈춰도 나머지는 나아간다는 것입니다.** 그 대가로 꺼낸 노드를 언제 해제할지가 어려워집니다. 멈추는 것이 문제가 아니라면 mutex를 두고 잡는 횟수부터 줄입니다.

## 어떤 문제를 푸는가

작업 스레드 여덟 개가 연결 리스트로 만든 스택 하나를 함께 씁니다. mutex로 감쌌더니 두 가지 불만이 나옵니다. 스레드를 늘려도 빨라지지 않고, 가끔 모두가 한꺼번에 멈췄다가 다시 움직입니다. "lock-free로 바꾸면 둘 다 해결된다"는 말을 들었습니다.

반은 맞습니다. 같은 스택을 네 가지로 만들어 세 가지를 잽니다.

- 처리량: 정말 빨라지나
- 멈춤: 스레드 하나가 도중에 멈추면 나머지는 어떻게 되나
- 메모리: 꺼낸 노드를 언제 해제할 수 있나

측정은 Apple M2 Pro(빠른 코어 8개, 느린 코어 4개), macOS 27.2.1, Apple clang 21.0.0 `-O2`에서 했고 5회의 중앙값입니다. 다른 작업도 돌고 있었습니다. 코드는 [글 끝](#stacksc)에 있습니다.

## lock 없이 꺼내려면

스택의 꼭대기를 가리키는 `top` 하나를 여럿이 고칩니다. lock을 빼면 CAS(compare-and-swap)를 씁니다. **내가 읽은 값이 아직 그대로일 때만 새 값으로 바꾸고, 아니면 실패하는** 연산입니다. 실패하면 다시 읽고 처음부터 합니다([Modern Recipes 9-05](/blog/embedded/modern-recipes/part9-05-cas-patterns)). 이 방식의 스택을 Treiber 스택이라고 합니다.

```c
/* Bad: works only as long as nobody frees a node */
for (;;) {
    struct node *n = atomic_load(&top);
    if (!n) return NULL;
    struct node *next = n->next;                    /* (1) n may be freed by now */
    if (atomic_compare_exchange_strong(&top, &n, next)) return n;       /* (2) */
}
```

`top`을 읽은 뒤 CAS까지 사이에 다른 스레드가 같은 노드를 꺼내 해제할 수 있습니다. 그러면 두 가지가 깨집니다.

- **(1)에서 해제된 메모리를 읽습니다.** `n`은 이미 남의 것입니다.
- **(2)가 성공하면 안 되는데 성공합니다.** X를 읽고 멈춘 사이 다른 스레드가 X와 Y를 꺼내고, 새 노드를 같은 주소 X에 얻어 다시 넣었다고 합시다. `top`은 여전히 X라 CAS는 성공하고, `top`은 이미 꺼낸 Y를 가리킵니다. 값이 A에서 B로 갔다가 A로 돌아온 것을 모른다고 해서 **ABA 문제**라고 합니다.

ABA를 한 단계씩 재현한 것은 [Modern Recipes 9-08](/blog/embedded/modern-recipes/part9-08-aba-problem)에 있습니다. 포인터 옆에 번호를 붙여 함께 비교하면 (2)는 막지만 (1)은 막지 못합니다.

둘 다 뿌리는 하나입니다. **아직 누군가 들고 있는 노드를 해제한 것**입니다. mutex 안에서 꺼냈다면 다른 스레드가 그 노드를 들고 있을 수 없으니 바로 해제하면 됩니다. lock을 없애면 이 확인을 따로 해야 합니다. 이것을 메모리 회수(reclamation)라고 하고, 방법은 크게 둘입니다.

| | 읽는 쪽이 하는 일 | 해제하는 때 |
|---|---|---|
| hazard pointer | 읽을 노드의 주소를 모두가 보는 자리에 적음 | 아무도 그 주소를 적어 두지 않았을 때 |
| epoch | 들어올 때 지금의 시대 번호를 적고, 나갈 때 지움 | 시대가 두 번 넘어갔을 때 |

hazard pointer는 어느 노드를 보는지까지 적고, epoch는 안에 있다는 것만 적습니다. 이 차이가 뒤에서 크게 나타납니다. 꺼낸 노드는 바로 해제하지 않고 스레드마다 쌓아 두었다가, 확인이 되면 한꺼번에 해제합니다.

네 가지를 비교합니다. `leak`은 회수에 드는 비용을 가려내려고 넣은 것으로, 끝날 때까지 아무것도 해제하지 않습니다. 제품에는 쓸 수 없습니다.

| 이름 | 스택 | 꺼낸 노드 |
|---|---|---|
| `mutex` | lock 안에서 고침 | 바로 해제 |
| `leak` | CAS | 해제하지 않음 |
| `hazard` | CAS | hazard pointer |
| `epoch` | CAS | epoch |

## 빨라지나

스레드마다 노드를 하나 할당해 넣고 하나를 꺼내는 일을 되풀이합니다. 그 사이에 다른 일을 얼마나 하는지를 세 가지로 바꿨습니다. 단위는 초당 백만 번입니다.

| 사이의 일 | 스레드 | `mutex` | `leak` | `hazard` | `epoch` |
|---|---:|---:|---:|---:|---:|
| 없음 | 1 | 56.0 | 55.8 | 44.6 | 47.0 |
| 없음 | 8 | 19.4 | 3.6 | 2.5 | 3.3 |
| 약 0.1 µs | 1 | 9.5 | 9.4 | 9.1 | 9.1 |
| 약 0.1 µs | 4 | 4.9 | 8.0 | 8.1 | 8.3 |
| 약 0.1 µs | 8 | 3.8 | 2.8 | 2.8 | 3.5 |
| 약 1 µs | 1 | 0.96 | 0.96 | 0.96 | 0.96 |
| 약 1 µs | 4 | 3.5 | 3.5 | 3.5 | 3.5 |
| 약 1 µs | 8 | 1.3 | 6.5 | 5.8 | 6.4 |

**한 방향으로 말할 수 없습니다.** 8개가 쉬지 않고 두드리면 mutex가 다섯 배 넘게 빠르고, 사이에 1 µs쯤 일하면 lock-free가 네 배 넘게 빠르고, 같은 조건에서 스레드가 4개면 모두 같습니다.

- **`leak`도 느린 줄이 있습니다.** 회수를 전혀 안 하는데도 그렇습니다. 모두가 `top` 하나를 고치므로 그것이 든 cache line이 코어 사이를 오가고, 진 쪽은 처음부터 다시 합니다. lock을 없애도 이 다툼은 남습니다.
- **일이 없을 때 mutex가 빠른 것은 한 스레드가 연달아 잡기 때문입니다.** 실제 프로그램에서는 기대하기 어렵습니다. [6-03](/blog/embedded/performance-engineering/part6-03-case-lock-contention#mutex가-atomic을-이긴-까닭)에서 같은 일을 카운터로 확인했습니다.
- **1 µs에 8개일 때 mutex가 무너지는 것도 6-03과 같은 모양입니다.** 이 경계는 운영체제의 mutex에 따라 달라지므로 다른 곳에 옮기지 않습니다.
- **회수에는 값이 듭니다.** 스레드 하나에서 한 번에 `mutex`는 17.9 ns, `hazard`는 22.4 ns, `epoch`는 21.3 ns입니다(처리량의 역수). 사이의 일이 1 µs면 묻힙니다.

그러니 lock-free로 바꾼다고 늘 빨라지지는 않습니다. 1 µs에 8개처럼 크게 이기는 조건도 있지만, 0.1 µs에 8개에서는 mutex보다 나을 것이 없었습니다. 내 프로그램의 스레드 수와 사이의 일로 재 봐야 알고, 어느 쪽이든 다툼 자체를 줄이는 것이 먼저입니다.

같은 컴퓨터의 Debian 13 가상 머신(vCPU 8개)에서도 일이 없는 8개는 `mutex`가 9.0으로 나머지(2.6~2.9)보다 빨랐습니다.

## 한 스레드가 멈추면

lock-free라는 이름이 약속하는 것은 따로 있습니다. C++23 초안은 lock-free 실행 여럿이 동시에 돌 때 [적어도 하나는 끝나야 한다](https://timsong-cpp.github.io/cppwp/n4950/intro.progress)고 권합니다. 어느 것이 언제 끝나는지는 말하지 않습니다. 모든 호출이 정해진 걸음 안에 끝나는 성질은 wait-free라고 따로 부릅니다([Modern Recipes 9-02](/blog/embedded/modern-recipes/part9-02-wait-free)).

이 약속을 시험하려고 스레드 0을 꺼내는 도중에 한 번 100 ms 재웠습니다. `mutex`에서는 lock을 쥔 채, 나머지에서는 `top`을 읽고 CAS를 하기 전입니다. 실제로는 우선순위가 높은 스레드에게 CPU를 빼앗기거나, lock 안에서 파일을 쓰거나, 없는 페이지를 읽어 올 때 이렇게 멈춥니다. 스레드는 8개, 사이의 일은 약 0.1 µs입니다.

![스레드 0이 100 ms 멈춘 동안의 비교. mutex는 나머지 7개가 lock을 기다려 한 번만 진행했다. hazard는 34만 번 진행하고 노드 512개가 쌓였다. epoch는 40만 번 진행하고 노드 40만 개가 쌓였다](/images/blog/perf-eng/diagrams/part4-07-stopped-thread.svg)

| | 멈춘 동안 나머지가 한 횟수 | 나머지가 겪은 가장 긴 한 번 | 해제하지 못한 노드 |
|---|---:|---:|---:|
| `mutex` | 1 | 105.2 ms | 0 |
| `leak` | 391,985 | 0.7 ms | 4,000,000 |
| `hazard` | 340,986 | 0.2 ms | 512 |
| `epoch` | 398,654 | 1.4 ms | 403,952 |

**여기가 lock-free를 쓰는 이유입니다.** mutex는 한 스레드가 멈추자 모두 멈췄습니다. lock-free 쪽은 멈춘 적이 없는 것처럼 진행했습니다. 처음의 두 번째 불만, 가끔 모두가 한꺼번에 멈추는 것은 이렇게 없어집니다. `mutex`의 1번은 스레드 0이 세기 시작한 뒤 이미 끝나 가던 것입니다.

가장 긴 한 번이 0이 아닌 점도 봅니다. 나머지도 운영체제에 CPU를 빼앗기고, CAS에서 여러 번 질 수 있습니다. 다섯 번의 실행에서 `epoch`는 3.0 ms, `leak`은 5.5 ms까지 나왔습니다. **lock-free는 응답 시간의 상한을 주지 않습니다.**

### 메모리는 다른 이야기입니다

노드 열을 보면 두 회수 방법이 갈립니다.

`hazard`는 512개에서 멈췄습니다. 스레드마다 64개가 쌓이면 확인해서 해제하고, 멈춘 스레드가 붙잡는 것은 **자기가 주소를 적은 노드 하나**뿐입니다. 8 × 64라는 상한이 스레드가 얼마나 오래 멈추든 그대로입니다.

`epoch`는 100 ms 동안 40만 개가 쌓였습니다. 멈춘 스레드가 "안에 있다"고 적어 둔 채라 시대가 넘어가지 못하고, 그 뒤에 꺼낸 것을 **아무것도** 해제하지 못합니다. 노드가 24바이트라 9.7 MB입니다(계산값, 할당기가 덧붙이는 크기는 뺌). 1초 멈추면 열 배입니다. epoch 방식을 정리한 Keir Fraser의 [박사 논문](https://www.cl.cam.ac.uk/techreports/UCAM-CL-TR-579.html) 5.2.3절도 스레드 하나가 멈추면 노드가 영영 회수되지 않으므로 엄밀히는 lock-free가 아니라고 적습니다.

메모리가 정해진 임베디드 장치에서는 이 차이가 속도보다 중요합니다. 메모리가 다 차면 `malloc()`이 실패하고, 결국 모두 멈추기는 마찬가지입니다. RCU도 읽는 쪽이 나가기를 기다리는 점에서 같은 계열이라 같은 약점이 있습니다([4-06](/blog/embedded/performance-engineering/part4-06-rw-lock#rcu--lock-없는-read)).

## 회수하는 코드에서 볼 곳

`stacks.c`에서 까다로운 두 군데만 봅니다.

**hazard pointer는 적고 나서 다시 확인합니다.** `top`을 읽고 주소를 적는 사이에 그 노드가 이미 해제됐을 수 있기 때문입니다. 적은 뒤에도 `top`이 그대로면, 노드를 해제하려는 쪽은 반드시 내가 적은 주소를 봅니다.

```c
n = atomic_load(&top);
atomic_store(&w->hazard, n);
if (atomic_load(&top) != n) continue;           /* it may be gone already */
```

여기의 atomic 연산은 모두 기본값인 `seq_cst`입니다. "쓰고 나서 다른 변수를 읽는" 순서를 지켜야 하는데, release와 acquire로는 지켜지지 않습니다([4-08](/blog/embedded/performance-engineering/part4-08-memory-ordering#seq-cst--sequential-consistency)).

**epoch는 모두가 지금 시대를 본 뒤에만 넘어갑니다.** 아래의 `in`은 스레드가 들어올 때 적은 값입니다. 밖에 있으면 0이고, 안에 있으면 시대 번호에 1을 더한 값입니다. 안에 있는 스레드 가운데 옛 시대를 적어 둔 것이 하나라도 있으면 그만둡니다. 해제는 시대가 두 번 넘어간 뒤에 합니다. 한 번 넘어간 직후에는 바로 앞 시대에 들어온 스레드가 아직 노드를 들고 있을 수 있기 때문입니다. 위에서 노드가 쌓인 까닭이 이 한 줄입니다.

```c
if (in && in != e + 1) return;
```

이런 코드는 **틀려도 시험을 통과합니다.** 세 가지를 일부러 망가뜨려 AddressSanitizer로 세 번씩 돌렸습니다.

| 지운 것 | 결과 |
|---|---|
| `epoch`에서 위의 확인 | 세 번 모두 `heap-use-after-free` |
| `hazard`에서 남이 적은 주소와의 비교 | 세 번 모두 `heap-use-after-free` |
| `hazard`에서 `top`을 다시 읽는 확인 | **세 번 모두 아무 말 없이 통과** |

마지막 줄은 분명한 버그인데 걸리지 않았습니다. 틈이 몇 ns라 시험하는 동안 마주치지 않은 것입니다. 사이의 일을 없애고 스레드 8개로 더 세게 돌리면 잡히기도 합니다. 그래서 회수 코드는 직접 만들지 않고, 증명과 시험을 오래 거친 라이브러리를 가져다 씁니다. 이 글의 `stacks.c`도 비교하려고 만든 것이지 제품용이 아닙니다. hazard pointer가 왜 맞는지는 [Modern Recipes 9-04](/blog/embedded/modern-recipes/part9-04-hazard-pointer)에서 더 따집니다.

## 회수가 필요 없는 모양을 먼저 찾습니다

어려운 것은 여럿이 동시에 하나씩 꺼내기 때문입니다. 요구를 조금 바꾸면 문제가 사라집니다.

### 한꺼번에 가져가기

여러 스레드가 넣고 하나가 처리한다면, 하나씩 꺼내지 말고 통째로 떼어 갑니다. 떼어 낸 뒤에는 그 리스트를 볼 수 있는 스레드가 하나뿐이라 바로 해제해도 됩니다. `next`를 읽고 CAS하는 틈이 없으니 ABA도 없습니다.

```c title="takeall.c"
#include <pthread.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>

enum { SENDERS = 4, EACH = 200000 };
struct event { struct event *next; long value; };
static _Atomic(struct event *) inbox;

static void send(struct event *e) {             /* any thread */
    e->next = atomic_load_explicit(&inbox, memory_order_relaxed);
    while (!atomic_compare_exchange_weak_explicit(&inbox, &e->next, e,
               memory_order_release, memory_order_relaxed)) {}
}

static struct event *take_all(void) {           /* newest first */
    return atomic_exchange_explicit(&inbox, NULL, memory_order_acquire);
}

static void *sender(void *arg) {
    for (long i = 1; i <= EACH; i++) {
        struct event *e = malloc(sizeof *e);
        if (!e) abort();
        e->value = i;
        send(e);
    }
    return arg;
}

int main(void) {
    pthread_t t[SENDERS];
    long got = 0, sum = 0;
    for (int i = 0; i < SENDERS; i++) if (pthread_create(&t[i], NULL, sender, NULL)) return 1;
    while (got < (long)SENDERS * EACH)
        for (struct event *e = take_all(), *next; e; e = next) {
            next = e->next;                     /* only this thread can reach it now */
            sum += e->value;
            got++;
            free(e);
        }
    for (int i = 0; i < SENDERS; i++) pthread_join(t[i], NULL);
    printf("%ld events, sum %s\n", got, sum == (long)SENDERS * EACH * (EACH + 1) / 2 ? "ok" : "WRONG");
}
```

```text
$ cc -std=gnu11 -O2 -pthread takeall.c -o takeall && ./takeall
800000 events, sum ok
```

ThreadSanitizer와 AddressSanitizer로 빌드해도 경고가 없었습니다. 순서는 나중에 넣은 것이 앞에 옵니다. 넣은 순서가 필요하면 떼어 낸 뒤 뒤집습니다. Linux 커널의 `llist`가 이 모양입니다. v6.12의 [`llist.h`](https://github.com/torvalds/linux/blob/v6.12/include/linux/llist.h#L5) 주석은 `llist_del_all()`은 여럿이 불러도 lock이 필요 없지만, 하나씩 꺼내는 `llist_del_first()`를 다른 꺼내기와 함께 부르려면 lock이 필요하다고 적습니다. 앞에서 본 ABA 때문입니다.

이 예는 할 일이 없으면 쉬지 않고 돕니다. 실제로는 넣은 쪽이 세마포어나 태스크 알림으로 깨웁니다.

### Lock-Free SPSC Queue

넣는 스레드도 하나, 꺼내는 스레드도 하나라면 배열과 번호 두 개로 됩니다. SPSC(Single-Producer Single-Consumer) 큐라고 합니다. 번호마다 쓰는 쪽이 하나라 CAS가 없고, 노드를 할당하지 않으니 회수도 없습니다. 아래는 넣는 쪽입니다. `head`는 넣은 개수, `tail`은 꺼낸 개수이고, 칸 수 `CAP`은 2의 거듭제곱입니다.

```c
static int push(uint64_t v) {
    size_t h = atomic_load_explicit(&head, memory_order_relaxed);
    size_t t = atomic_load_explicit(&tail, memory_order_acquire);
    if (h - t == CAP) return 0;                                 /* full */
    ring[h & (CAP - 1)] = v;
    atomic_store_explicit(&head, h + 1, memory_order_release);  /* publish after the data */
    return 1;
}
```

M2 Pro 위의 Debian 13 가상 머신(QEMU 11.1.3, GCC 14.2.0)에서 1,024칸짜리로 2,000만 개를 넘겼을 때 초당 1,530만 개였고, 같은 배열을 mutex로 감싸면 700만 개였습니다. 순서가 어긋난 값은 없었습니다. 꺼내는 쪽까지 있는 전체 코드와 ISR에서 쓰는 법은 [Modern Recipes 9-01](/blog/embedded/modern-recipes/part9-01-lock-free-ring)에 있습니다. 넣는 쪽이 둘이 되는 순간 이 코드는 틀립니다. 그때는 스레드마다 큐를 하나씩 두거나 [9-10](/blog/embedded/modern-recipes/part9-10-mpmc-queue)의 큐를 봅니다.

## 바꿀지 정하기

| 상황 | 할 일 |
|---|---|
| 처리량이 모자람 | 먼저 다툼을 줄임. 스레드마다 노드를 몇 개씩 따로 갖고, 모자랄 때만 공용 스택에서 묶음으로 가져옴. 카운터로 같은 방법을 잰 것은 [6-03](/blog/embedded/performance-engineering/part6-03-case-lock-contention#모았다가-한-번에-더합니다) |
| lock을 쥔 채 파일, 통신, `sleep`을 기다림 | 그 일을 lock 밖으로 뺌([4-03](/blog/embedded/performance-engineering/part4-03-lock-contention#모양에-맞게-고칩니다)) |
| lock을 쥔 스레드가 우선순위에 밀려 멈춤 | 우선순위 상속 mutex([4-05](/blog/embedded/performance-engineering/part4-05-mutex#priority-inheritance)) |
| 한쪽이 ISR이라 기다릴 수 없음 | SPSC 큐. 단일 코어라면 짧은 임계 구역도 됨([Embedded C++ 4-04](/blog/embedded/embedded-cpp/part4-04-lock-free-container)) |
| 여럿이 넣고 하나가 처리함 | 한꺼번에 가져가기 |
| 위로 안 되고, 누가 멈춰도 나머지가 가야 함 | 검증된 lock-free 라이브러리. 스레드가 안에서 멈출 수 있고 메모리가 정해져 있으면 hazard pointer 계열 |

아래로 갈수록 어렵습니다. 위에서부터 봅니다.

마지막 줄까지 왔다면 **할당기도 확인합니다.** `stacks.c`는 넣을 때마다 `malloc()`을 부르는데, 할당기가 안에서 lock을 쓰면 그 lock을 쥔 스레드가 멈췄을 때 모두 멈춥니다. 미리 할당한 노드를 씁니다. 이때도 꺼낸 노드는 `free()`할 때와 같은 확인을 거친 뒤에 돌려줍니다. 바로 돌려주면 같은 주소가 금방 다시 들어와 ABA가 생깁니다([Modern Recipes 9-08](/blog/embedded/modern-recipes/part9-08-aba-problem)). 로그를 남기는 함수도 마찬가지입니다.

바꾼 뒤에는 처리량 말고도 두 가지를 잽니다. 스레드 하나를 일부러 멈춘 채 나머지의 진행을 보고, 해제하지 못한 노드의 최대 개수를 봅니다. `stacks.c`의 마지막 인자와 `unfreed`가 이 둘입니다.

## ISA와 성능을 구분

lock-free로 정했다면 빌드 옵션도 한 번 봅니다. CAS가 어떤 명령이 되는지가 여기에 달렸습니다. Armv8.0은 읽고 나서 그 사이 아무도 건드리지 않았을 때만 쓰는 `LDXR`/`STXR`를 반복합니다. 이 방식을 LL/SC(Load-Linked/Store-Conditional)라고 합니다. Armv8.1의 LSE(Large System Extensions)는 이것을 명령 하나로 하는 `CAS`와 `LDADD`를 더했습니다.

GCC 14.2는 AArch64에서 `-march`를 주지 않으면 4바이트 CAS 대신 `__aarch64_cas4_acq_rel` 같은 함수를 부릅니다. 이 함수가 실행 중에 CPU를 보고 둘 가운데 하나를 고릅니다([`-moutline-atomics`](https://gcc.gnu.org/onlinedocs/gcc-14.2.0/gcc/AArch64-Options.html), 기본으로 켜짐). 프로파일에 이 이름이 보이면 atomic 연산입니다. 칩이 정해져 있으면 `-mcpu`로 이름을 줍니다. Cortex-A76처럼 LSE가 있는 코어면 `CAS` 명령이 바로 들어갑니다. Cortex-A53이나 A72에는 LSE가 없어서 이름을 줘도 함수를 부릅니다. 이때는 `-mno-outline-atomics`를 더해야 `LDXR`/`STXR` 계열이 그 자리에 들어갑니다.

명령이 하나가 되어도 cache line이 코어 사이를 오가는 일은 없어지지 않습니다. 그래서 다툴 때 LSE가 늘 빠르지는 않습니다. [Modern Recipes 9-06](/blog/embedded/modern-recipes/part9-06-atomic-cost)에서 두 방식을 간격별로 쟀는데, 빈 반복문에서는 LSE가 오히려 느렸습니다.

## 정리

- lock-free로 바꾸면 한 스레드가 멈춰도 나머지가 나아갑니다. 빨라지는지는 스레드 수와 사이의 일에 따라 다릅니다.
- 노드를 해제하는 시점이 가장 어렵습니다. 하나씩 꺼내지 않거나, 노드를 할당하지 않는 모양을 먼저 찾습니다.
- hazard pointer는 읽을 때마다 조금 더 내고 메모리의 상한을 얻습니다. epoch는 멈춘 스레드 하나 때문에 메모리가 끝없이 쌓일 수 있습니다.
- 회수 코드의 버그는 시험을 통과합니다. 직접 만들지 않습니다.

## stacks.c

세 측정에 쓴 프로그램입니다. 인자는 스택의 종류, 스레드 수, 스레드마다 반복할 횟수, 사이에 할 계산의 양, 멈출 시간(ms)입니다. 멈출 시간이 0이면 시계를 읽지 않습니다.

```c title="stacks.c"
#include <pthread.h>
#include <stdatomic.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#define MAX_WORKERS 16
#define LINE 128                                /* cache line size of the target */
#define PILE 64                                 /* try to free after this many removed nodes */

struct node { struct node *next, *next_removed; uint64_t value; };
struct pile { struct node *head; uint64_t epoch; long count; };

struct worker {                                 /* one line or more each */
    _Alignas(LINE) _Atomic(struct node *) hazard;       /* the node I may be reading */
    _Atomic uint64_t inside;                    /* epoch + 1 while in pop(), else 0 */
    _Atomic long done;
    struct pile piles[3];                       /* removed, not freed yet. hazard uses only [0] */
    long waiting, most_waiting;
    uint64_t longest, popped_sum;
};

enum kind { MUTEX, LEAK, HAZARD, EPOCH, KINDS };
static const char *const names[KINDS] = {"mutex", "leak", "hazard", "epoch"};
static enum kind kind;
static struct worker workers[MAX_WORKERS];
static int count, rounds, stall_ms;
static long loops, during_stall;
static atomic_int ready;

static _Alignas(LINE) _Atomic(struct node *) top;
static _Alignas(LINE) _Atomic uint64_t epoch = 1;
static _Alignas(LINE) pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
static struct node *locked_top;                 /* used only with the mutex */

static uint64_t now(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return (uint64_t)t.tv_sec * 1000000000u + (uint64_t)t.tv_nsec;
}

/* Worker 0 stops here once: with the lock, or with a node it is about to read. */
static void stall_here(struct worker *w, long i) {
    static bool done;                           /* pop() may come here again after a lost race */
    if (stall_ms == 0 || w != workers || i != loops / 10 || done) return;
    done = true;
    long before = 0, after = 0;
    for (int k = 1; k < count; k++) before += atomic_load(&workers[k].done);
    nanosleep(&(struct timespec){stall_ms / 1000, stall_ms % 1000 * 1000000L}, NULL);
    for (int k = 1; k < count; k++) after += atomic_load(&workers[k].done);
    during_stall = after - before;
}

static void free_pile(struct worker *w, struct pile *p) {
    while (p->head) {
        struct node *n = p->head;
        p->head = n->next_removed;
        free(n);
    }
    w->waiting -= p->count;
    p->count = 0;
}

static void add_to_pile(struct worker *w, struct pile *p, struct node *n) {
    n->next_removed = p->head;
    p->head = n;
    p->count++;
    if (++w->waiting > w->most_waiting) w->most_waiting = w->waiting;
}

static void remove_hazard(struct worker *w, struct node *n) {
    struct pile *mine = &w->piles[0];
    add_to_pile(w, mine, n);
    if (mine->count < PILE) return;
    struct node *used[MAX_WORKERS], *list = mine->head;
    for (int k = 0; k < count; k++) used[k] = atomic_load(&workers[k].hazard);
    w->waiting -= mine->count;
    *mine = (struct pile){0};
    while (list) {                              /* keep what somebody may be reading */
        struct node *next = list->next_removed;
        bool keep = false;
        for (int k = 0; k < count; k++) keep |= used[k] == list;
        if (keep) add_to_pile(w, mine, list);
        else free(list);
        list = next;
    }
}

static void remove_epoch(struct worker *w, struct node *n) {
    uint64_t e = atomic_load(&epoch);
    for (int k = 0; k < 3; k++)                 /* two epochs later nobody can hold them */
        if (w->piles[k].count && w->piles[k].epoch + 2 <= e) free_pile(w, &w->piles[k]);
    struct pile *mine = &w->piles[e % 3];
    mine->epoch = e;
    add_to_pile(w, mine, n);
    if (mine->count % PILE) return;
    for (int k = 0; k < count; k++) {           /* move on only if everyone inside has seen e */
        uint64_t in = atomic_load(&workers[k].inside);
        if (in && in != e + 1) return;
    }
    atomic_compare_exchange_strong(&epoch, &e, e + 1);
}

static void push(struct node *n) {
    if (kind == MUTEX) {
        pthread_mutex_lock(&lock);
        n->next = locked_top;
        locked_top = n;
        pthread_mutex_unlock(&lock);
        return;
    }
    n->next = atomic_load(&top);
    while (!atomic_compare_exchange_weak(&top, &n->next, n)) {}
}

static bool pop(struct worker *w, long i, uint64_t *value) {
    struct node *n;
    if (kind == MUTEX) {
        pthread_mutex_lock(&lock);
        n = locked_top;
        stall_here(w, i);
        if (n) locked_top = n->next;
        pthread_mutex_unlock(&lock);
        if (!n) return false;
        *value = n->value;
        free(n);                                /* nobody else can see it any more */
        return true;
    }
    if (kind == EPOCH) atomic_store(&w->inside, atomic_load(&epoch) + 1);
    for (;;) {
        n = atomic_load(&top);
        if (kind == HAZARD) {
            atomic_store(&w->hazard, n);
            if (atomic_load(&top) != n) continue;       /* it may be gone already */
        }
        if (!n) break;
        stall_here(w, i);
        struct node *next = n->next;            /* the read that needs protection */
        if (atomic_compare_exchange_strong(&top, &n, next)) break;
    }
    if (n) *value = n->value;
    if (kind == HAZARD) atomic_store(&w->hazard, NULL);
    if (n && kind == HAZARD) remove_hazard(w, n);
    if (n && kind == EPOCH) remove_epoch(w, n);
    if (n && kind == LEAK) add_to_pile(w, &w->piles[0], n);     /* never freed while running */
    if (kind == EPOCH) atomic_store(&w->inside, 0);
    return n != NULL;
}

static void *run(void *arg) {
    struct worker *w = arg;
    uint32_t x = 2463534242u + (uint32_t)(w - workers);
    atomic_fetch_add(&ready, 1);
    while (atomic_load(&ready) < count) {}      /* start together */
    for (long i = 0; i < loops; i++) {
        for (int r = 0; r < rounds; r++) { x ^= x << 13; x ^= x >> 17; x ^= x << 5; }
        struct node *n = malloc(sizeof *n);
        if (!n) { fprintf(stderr, "out of memory\n"); exit(1); }
        n->value = x;
        w->popped_sum -= x;
        uint64_t value, start = stall_ms ? now() : 0;
        push(n);
        if (pop(w, i, &value)) w->popped_sum += value;
        if (stall_ms) {
            uint64_t took = now() - start;
            if (took > w->longest) w->longest = took;
        }
        atomic_store_explicit(&w->done, i + 1, memory_order_relaxed);
    }
    return NULL;
}

int main(int argc, char **argv) {
    kind = KINDS;
    if (argc == 6)
        for (int k = 0; k < KINDS; k++) if (!strcmp(argv[1], names[k])) kind = (enum kind)k;
    if (kind == KINDS) {
        fprintf(stderr, "usage: stacks mutex|leak|hazard|epoch WORKERS LOOPS ROUNDS STALL_MS\n");
        return 2;
    }
    count = atoi(argv[2]); loops = atol(argv[3]); rounds = atoi(argv[4]); stall_ms = atoi(argv[5]);
    if (count < 1 || count > MAX_WORKERS || loops < 10 || rounds < 0 || stall_ms < 0) {
        fprintf(stderr, "bad arguments\n");
        return 2;
    }
    pthread_t t[MAX_WORKERS];
    uint64_t start = now();
    for (int k = 0; k < count; k++)
        if (pthread_create(&t[k], NULL, run, &workers[k])) { perror("pthread_create"); return 1; }
    for (int k = 0; k < count; k++) pthread_join(t[k], NULL);
    double seconds = (double)(now() - start) / 1e9;

    uint64_t sum = 0, longest = 0;
    long most = 0;
    for (struct node *n = kind == MUTEX ? locked_top : atomic_load(&top), *next; n; n = next) {
        next = n->next;
        sum += n->value;                        /* pushed and never popped */
        free(n);
    }
    for (int k = 0; k < count; k++) {
        sum += workers[k].popped_sum;
        most += workers[k].most_waiting;
        if (k && workers[k].longest > longest) longest = workers[k].longest;
        for (int p = 0; p < 3; p++) free_pile(&workers[k], &workers[k].piles[p]);
    }
    if (sum) { fprintf(stderr, "values lost or repeated\n"); return 1; }
    printf("%-6s %2d workers %7.2f M loops/s  unfreed %8ld", names[kind], count,
           (double)loops * count / seconds / 1e6, most);
    if (stall_ms) printf("  others did %8ld loops in the stall, longest %6.1f ms", during_stall, (double)longest / 1e6);
    printf("\n");
    return 0;
}
```

처리량의 표는 다음 스크립트로 얻었습니다.

```bash title="sweep.sh"
#!/bin/bash
# usage: ./sweep.sh ROUNDS LOOPS     M loops/s, median of 5 runs, the kinds take turns
set -euo pipefail
for run in 1 2 3 4 5; do
    for kind in mutex leak hazard epoch; do
        for workers in 1 2 4 8; do ./stacks $kind $workers $2 $1 0; done
    done
done | sort -k1,1 -k2,2n -k4,4n | awk '
    { v[NR % 5] = $4 }
    NR % 5 == 0 { printf "%-6s %d  %6.2f (%.2f to %.2f)\n", $1, $2, v[3], v[1], v[0] }'
```

```bash
cc -std=gnu11 -O2 -pthread stacks.c -o stacks
chmod +x sweep.sh
./sweep.sh 0 500000             # nothing between two loops
./sweep.sh 60 300000            # about 0.1 us on the M2 Pro
./sweep.sh 600 100000           # about 1 us
for kind in mutex leak hazard epoch; do ./stacks $kind 8 500000 60 100; done
```

마지막 줄을 한 번 돌린 결과입니다.

```text
mutex   8 workers    2.95 M loops/s  unfreed        0  others did        2 loops in the stall, longest  105.2 ms
leak    8 workers    4.03 M loops/s  unfreed  4000000  others did   387961 loops in the stall, longest    0.7 ms
hazard  8 workers    3.40 M loops/s  unfreed      512  others did   345319 loops in the stall, longest    0.1 ms
epoch   8 workers    3.94 M loops/s  unfreed   394821  others did   390069 loops in the stall, longest    1.0 ms
```

`unfreed`는 스레드마다 가장 많이 쌓였을 때의 개수를 더한 값이라, 한순간의 개수보다 조금 클 수 있습니다. 멈춤이 없으면 `epoch`는 스레드 8개에서 수천 개였습니다. 프로그램은 넣은 값과 꺼낸 값의 합이 다르면 `values lost or repeated`를 내고 실패합니다.

## 관련 항목

- [4-03: Lock Contention 분석](/blog/embedded/performance-engineering/part4-03-lock-contention) — mutex가 왜 막히는지부터 가리는 법
- [4-06: RW-Lock](/blog/embedded/performance-engineering/part4-06-rw-lock) — 읽기가 대부분일 때의 RCU와 seqlock
- [Embedded C++ 4-03: Lock-free 기초](/blog/embedded/embedded-cpp/part4-03-lock-free-basics) — ISR과 변수를 나눌 때의 atomic
- [Modern Recipes 9-08: ABA 문제](/blog/embedded/modern-recipes/part9-08-aba-problem) — 번호를 붙여 막는 법과 그 번호가 한 바퀴 돌 때

## 다음 글

[4-08: Memory Ordering](/blog/embedded/performance-engineering/part4-08-memory-ordering) — 위 코드의 release, acquire, `seq_cst`가 각각 무엇을 막는지 봅니다.
