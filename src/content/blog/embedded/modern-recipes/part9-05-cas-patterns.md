---
title: "Compare-And-Swap 패턴 — Stack·Counter·Linked List 적용"
slug: "embedded/modern-recipes/part9-05-cas-patterns"
date: 2026-04-18T09:04:00
description: "상한이 있는 카운터처럼 fetch_add로 안 되는 갱신을 CAS loop로 만드는 법, weak와 strong, memory order, 경쟁할 때의 시도 횟수를 실행으로 확인하고 mutex로 바꿀 때를 정합니다."
series: "Modern Embedded Recipes"
seriesOrder: 105
tags: [recipes, concurrency, atomic, cas]
topics: ["embedded"]
---

## 한 줄 요약

> **읽은 값을 보고 새 값을 정해야 하는데 `fetch_add()` 하나로 안 되면 CAS(Compare-And-Swap) loop를 씁니다.** CAS는 "값이 아직 그대로일 때만 바꾸기"이고, 실패하면 새로 읽은 값으로 계산부터 다시 합니다. 여럿이 자주 부딪쳐 버리는 계산이 많아지면 mutex가 더 나을 수도 있으므로, 실제 간격으로 돌려 걸린 시간과 시도 횟수를 함께 재고 정합니다.

## 어떤 상황에서 쓰나

작업 스레드 여덟 개가 요청을 받습니다. 결과를 담을 배열이 500만 칸이라, 전부 합쳐 500만 개까지만 받아야 합니다. 받은 개수는 `std::atomic<int>` 하나에 셉니다. 처음 떠오르는 코드는 이렇습니다.

```cpp
if (counter.load() >= MAX) return false;    // full?
counter.fetch_add(1);                       // Bad: another thread can add between these two lines
return true;
```

줄마다 atomic인데도 여덟 스레드로 돌리면 상한을 넘습니다. 다섯 번 실행한 결과입니다.

```text
$ clang++ -std=c++17 -O2 -DCHECK_FIRST sat.cpp -o bad && for i in 1 2 3 4 5; do ./bad; done
counter 5000006 (MAX 5000000), accepted increments 5000006 of 8000000
counter 5000002 (MAX 5000000), accepted increments 5000002 of 8000000
counter 5000006 (MAX 5000000), accepted increments 5000006 of 8000000
counter 5000006 (MAX 5000000), accepted increments 5000006 of 8000000
counter 5000005 (MAX 5000000), accepted increments 5000005 of 8000000
```

더 받은 요청은 배열 끝을 넘어 쓰게 됩니다. **검사와 쓰기를 어떻게 한 동작으로 묶을까요?** 이 글은 이 카운터를 고치는 데서 시작해, 같은 모양을 stack과 lock에 옮기고, 경쟁이 심할 때도 이 방법이 맞는지를 재 봅니다. 따로 적지 않은 실행은 Apple M2 Pro(8P+4E), macOS 27.2.1, Apple clang 21.0.0의 결과입니다. MCU에서 얼마나 걸리는지를 보여 주는 값은 아닙니다.

## 검사와 쓰기를 한 동작으로 묶기

상한을 5로 줄여 두 스레드의 순서를 따라가면 원인이 보입니다.

![왼쪽은 두 스레드가 모두 4를 읽고 검사를 통과한 뒤 각각 1을 더해 카운터가 상한 5를 넘어 6이 된다. 오른쪽은 A의 CAS가 4를 5로 바꾸자 B의 CAS가 실패해 5를 받고, 다시 검사해 상한이라 그만둔다](/images/blog/modern-recipes/diagrams/part9-05-check-then-write.svg)

왼쪽에서 B가 더하는 순간, B가 검사한 4는 이미 옛 값입니다. CAS는 쓰기 직전에 이것을 확인합니다. C++에서는 두 함수로 제공합니다.

```cpp
bool compare_exchange_weak  (T &expected, T desired);
bool compare_exchange_strong(T &expected, T desired);
```

값이 `expected`와 같으면 `desired`를 쓰고 `true`를 돌려줍니다. 다르면 쓰지 않고, 비교할 때 본 값을 `expected`에 넣고 `false`를 돌려줍니다. 이 비교와 쓰기 사이에는 다른 스레드가 끼어들 수 없습니다. 읽고 고쳐 쓰는 과정을 하나로 묶은 이런 연산을 RMW(Read-Modify-Write)라고 합니다.

```cpp
// sat.cpp — 8 threads try to add 1M each; the counter must stop at MAX
#include <atomic>
#include <cstdio>
#include <thread>
#include <vector>

constexpr int MAX = 5000000;
std::atomic<int> counter{0};

#ifdef CHECK_FIRST
bool inc_saturating()                            // Bad: another thread can add after the check
{
    if (counter.load(std::memory_order_relaxed) >= MAX) return false;
    counter.fetch_add(1, std::memory_order_relaxed);
    return true;
}
#else
bool inc_saturating()                            // Good: the check and the write are one step
{
    int cur = counter.load(std::memory_order_relaxed);
    do {
        if (cur >= MAX) return false;            // full: give up, do not write
    } while (!counter.compare_exchange_weak(cur, cur + 1, std::memory_order_relaxed));
    return true;
}
#endif

int main()
{
    std::atomic<long> accepted{0};
    std::vector<std::thread> t;
    for (int i = 0; i < 8; i++)
        t.emplace_back([&] {
            long ok = 0;
            for (int k = 0; k < 1000000; k++) ok += inc_saturating();
            accepted += ok;
        });
    for (auto &th : t) th.join();
    std::printf("counter %d (MAX %d), accepted increments %ld of 8000000\n",
                counter.load(), MAX, accepted.load());
    return counter.load() != MAX || accepted.load() != MAX;
}
```

```text
$ clang++ -std=c++17 -O2 sat.cpp -o sat && ./sat
counter 5000000 (MAX 5000000), accepted increments 5000000 of 8000000
```

이제 정확히 500만에서 멈춥니다. `cur`는 스레드마다 따로 있는 지역 변수이고, 실패할 때마다 새 값으로 바뀝니다. 그래서 loop 안에서 `load()`를 다시 부르지 않습니다. 대신 **검사도 다시 해야 하므로** `if`가 loop 안에 있습니다. 검사를 `do` 앞으로 빼면 그림의 왼쪽과 같은 문제가 돌아옵니다.

### loop 안에는 계산만 둔다

CAS가 실패하면 loop의 본문이 다시 실행됩니다. 여기에 응답 전송 같은 일을 넣으면 요청 하나에 여러 번 나갑니다. `send_ack()`가 전송 대신 횟수만 세게 해서 확인했습니다.

```cpp
// Bad: repeated when the CAS fails
do {
    send_ack();
} while (!counter.compare_exchange_weak(cur, cur + 1, std::memory_order_relaxed));

// Good: once, after the update is ours
while (!counter.compare_exchange_weak(cur, cur + 1, std::memory_order_relaxed)) {}
send_ack();
```

여덟 스레드가 80만 번 올릴 때 위쪽은 세 번 실행에서 응답을 185만, 369만, 476만 번 보냈고, 아래쪽은 정확히 80만 번 보냈습니다. 로그, 메모리 할당과 해제, 장치 레지스터 쓰기도 성공한 뒤로 옮깁니다.

### 비교하는 것은 `==`가 아니라 비트

CAS는 `operator==`를 부르지 않고 저장된 비트를 비교합니다. `std::atomic<float>`에 `0.0f`가 있고 `expected`가 `-0.0f`이면 `==`로는 같지만 부호 비트가 달라 실패합니다.

```cpp
// pad.cpp — compare_exchange compares bytes, not operator==
#include <atomic>
#include <cstdio>
int main()
{
    std::atomic<float> level{0.0f};
    float expected = -0.0f;
    bool equal = expected == level.load();
    bool swapped = level.compare_exchange_strong(expected, 1.0f);
    std::printf("== says %d, compare_exchange says %d\n", equal, swapped);
}
```

```text
$ clang++ -std=c++17 -O2 pad.cpp -o pad && ./pad
== says 1, compare_exchange says 0
```

구조체라면 멤버 사이를 채우는 padding도 문제입니다. C++17은 padding까지 포함한 메모리 내용을 비교합니다([N4659 [atomics.types.operations] p18](https://timsong-cpp.github.io/cppwp/n4659/atomics.types.operations#18)). C++20은 값에 쓰이지 않는 padding을 무시합니다([N4868 p23과 Note 7](https://timsong-cpp.github.io/cppwp/n4868/atomics.types.operations#23)). C++17에서 구조체를 CAS하려면 아래 `tagged_ptr`처럼 padding이 없게 만듭니다.

## weak와 strong 고르기

둘의 차이는 값이 같은데도 실패할 수 있느냐입니다. `weak`는 그럴 수 있고, 이것을 spurious failure라고 합니다([N4868 p27](https://timsong-cpp.github.io/cppwp/n4868/atomics.types.operations#27)). 왜 이런 함수가 필요한지는 기계어를 보면 압니다.

```cpp
// ws.cpp — what weak and strong compare_exchange compile to
#include <atomic>

bool cas_weak(std::atomic<int> &a, int &expected, int desired)
{
    return a.compare_exchange_weak(expected, desired, std::memory_order_relaxed);
}

bool cas_strong(std::atomic<int> &a, int &expected, int desired)
{
    return a.compare_exchange_strong(expected, desired, std::memory_order_relaxed);
}
```

Cortex-M4용으로 컴파일한 두 함수의 가운데 부분입니다(Arm GNU Toolchain 14.2.Rel1). 괄호는 분기할 곳을 풀어 쓴 것입니다.

```bash
arm-none-eabi-g++ -std=c++17 -O2 -mcpu=cortex-m4 -mthumb -c ws.cpp -o ws.o
arm-none-eabi-objdump -d --no-show-raw-insn -C ws.o
```

```text
cas_weak                              cas_strong
   4: ldrex  r4, [r0]                   24: ldrex  r4, [r0]
   8: cmp    r4, r3                     28: cmp    r4, r3
   a: bne.n  14  (different: fail)      2a: bne.n  36  (different: fail)
   c: strex  ip, r2, [r0]               2c: strex  ip, r2, [r0]
  10: cmp.w  ip, #0                     30: cmp.w  ip, #0
                                        34: bne.n  24  (store failed: again)
```

`ldrex`는 값을 읽으면서 표시를 남기고, `strex`는 그 표시가 남아 있을 때만 저장합니다. 두 명령 사이에 인터럽트가 들어오면 값이 그대로여도 표시가 지워져 저장이 실패합니다([ECPP 4-03](/blog/embedded/embedded-cpp/part4-03-lock-free-basics)). `weak`는 그대로 실패를 알리고, `strong`은 마지막 줄의 분기로 스스로 다시 합니다. 바깥 loop가 이미 다시 시도한다면 안쪽 loop는 필요 없습니다.

| CPU와 옵션 | `weak` | `strong` |
|---|---|---|
| Cortex-M4 | `ldrex`/`strex` 한 번 | `strex`가 실패하면 반복 |
| Cortex-M0+ | `__atomic_compare_exchange_4`를 찾다가 링크 실패 | 같음 |
| AArch64, `-march=armv8-a -mno-outline-atomics` | `ldxr`/`stxr` 한 번 | `stxr`이 실패하면 반복 |
| AArch64, `-march=armv8.1-a` | `cas` 한 명령 | 같은 명령 |

`-mno-outline-atomics`는 GCC가 명령을 직접 내게 하려고 붙였습니다. 빼면 실행 중에 CPU를 확인해 명령을 고르는 함수의 호출이 나옵니다([Performance Engineering 4-07](/blog/embedded/performance-engineering/part4-07-lock-free#isa와-성능을-구분)).

Cortex-M0+에는 `ldrex`가 없습니다. 코어가 하나라면 CAS 대신 인터럽트를 잠깐 막는 임계 구역을 씁니다.

<details>
<summary>표의 AArch64 줄을 만든 전체 출력</summary>

Debian 13 arm64에서 g++ 14.2.0으로 컴파일했습니다.

```text
### g++ -std=c++17 -O2 -march=armv8-a -mno-outline-atomics -c ws.cpp   (g++ 14.2.0, aarch64)
0000000000000000 <cas_weak(std::atomic<int>&, int&, int)>:
   0:	ldr	w3, [x1]
   4:	ldxr	w4, [x0]
   8:	cmp	w4, w3
   c:	b.ne	18 <cas_weak(std::atomic<int>&, int&, int)+0x18>  // b.any
  10:	stxr	w5, w2, [x0]
  14:	cmp	w5, #0x0
  18:	cset	w0, eq	// eq = none
  1c:	b.eq	24 <cas_weak(std::atomic<int>&, int&, int)+0x24>  // b.none
  20:	str	w4, [x1]
  24:	ret

0000000000000028 <cas_strong(std::atomic<int>&, int&, int)>:
  28:	ldr	w3, [x1]
  2c:	ldxr	w4, [x0]
  30:	cmp	w4, w3
  34:	b.ne	40 <cas_strong(std::atomic<int>&, int&, int)+0x18>  // b.any
  38:	stxr	w5, w2, [x0]
  3c:	cbnz	w5, 2c <cas_strong(std::atomic<int>&, int&, int)+0x4>
  40:	cset	w0, eq	// eq = none
  44:	b.eq	4c <cas_strong(std::atomic<int>&, int&, int)+0x24>  // b.none
  48:	str	w4, [x1]
  4c:	ret
### g++ -std=c++17 -O2 -march=armv8.1-a -c ws.cpp   (g++ 14.2.0, aarch64)
0000000000000000 <cas_weak(std::atomic<int>&, int&, int)>:
   0:	ldr	w4, [x1]
   4:	mov	w3, w4
   8:	cas	w3, w2, [x0]
   c:	cmp	w3, w4
  10:	cset	w0, eq	// eq = none
  14:	b.eq	1c <cas_weak(std::atomic<int>&, int&, int)+0x1c>  // b.none
  18:	str	w3, [x1]
  1c:	ret

0000000000000020 <cas_strong(std::atomic<int>&, int&, int)>:
  20:	ldr	w4, [x1]
  24:	mov	w3, w4
  28:	cas	w3, w2, [x0]
  2c:	cmp	w3, w4
  30:	cset	w0, eq	// eq = none
  34:	b.eq	3c <cas_strong(std::atomic<int>&, int&, int)+0x1c>  // b.none
  38:	str	w3, [x1]
  3c:	ret
```

</details>

**loop 안이면 `weak`, 한 번만 시도하면 `strong`입니다.** loop에서 `strong`을 써도 결과는 맞습니다. 반대로 한 번만 시도하면서 `weak`를 쓰면, 아무도 건드리지 않았는데 "다른 쪽이 먼저 했다"고 잘못 판단할 수 있습니다. 어느 쪽이든 반환값을 버리면 안 됩니다. 실패한 갱신이 아무 표시 없이 사라집니다.

## memory order 정하기

앞의 카운터는 모두 `relaxed`였습니다. 카운터 값 말고는 다른 데이터를 넘기지 않기 때문입니다. CAS로 **다른 데이터를 공개**하면 달라집니다. 리스트 머리에 node를 붙이는 경우가 그렇습니다.

### Lock-free stack push

node를 완성하고, 지금의 머리를 `next`에 넣고, 머리가 아직 그대로면 새 node로 바꿉니다.

```cpp
struct node { node *next; int val; };
std::atomic<node *> top;

void push(int v)
{
    node *n = new node{nullptr, v};
    node *cur = top.load(std::memory_order_relaxed);
    do {
        n->next = cur;                           // recomputed on every try
    } while (!top.compare_exchange_weak(cur, n, std::memory_order_release,
                                        std::memory_order_relaxed));
}
```

order가 두 개입니다. CAS는 성공하면 읽고 쓰지만, 실패하면 읽기만 하므로 따로 정합니다. 실패 쪽에는 쓴 것이 없으니 `release`와 `acq_rel`을 줄 수 없습니다.

성공 쪽의 `release`는 "이 주소를 본 스레드에게 그 전에 쓴 내용도 보이게 하라"는 뜻입니다. `relaxed`로 바꾸면 무엇이 틀리는지 TSan(ThreadSanitizer)으로 확인합니다.

```cpp
// relaxed_push.cpp — publishing a node with a relaxed CAS, then reading its payload
#include <atomic>
#include <cstdio>
#include <thread>

struct node { node *next; int val; };
std::atomic<node *> top{nullptr};

#ifndef PUSH_ORDER
#define PUSH_ORDER std::memory_order_relaxed
#endif

int main()
{
    std::thread producer([] {
        for (int i = 0; i < 1000; i++) {
            node *n = new node{nullptr, i};       // plain writes to the node
            node *cur = top.load(std::memory_order_relaxed);
            do {
                n->next = cur;
            } while (!top.compare_exchange_weak(cur, n, PUSH_ORDER, std::memory_order_relaxed));
        }
    });
    long seen = 0;
    for (int spins = 0; spins < 1000000; spins++)
        if (node *n = top.load(std::memory_order_acquire)) seen += n->val;   // reads n->val
    producer.join();
    node *n = top.load();                       // no concurrent accesses remain
    while (n) {
        node *next = n->next;
        delete n;
        n = next;
    }
    std::printf("done (%ld)\n", seen);
}
```

```text
$ clang++ -std=c++17 -O2 -g -fsanitize=thread relaxed_push.cpp -o rp && ./rp
WARNING: ThreadSanitizer: data race (pid=31817)
  Read of size 4 at 0x00010d100b98 by main thread:
    #0 main relaxed_push.cpp:26 (rp:arm64+0x1000007b4)
  Previous write of size 4 at 0x00010d100b98 by thread T1:
    #0 main::$_0::operator()() const relaxed_push.cpp:17 (rp:arm64+0x100000910)
  ... (allocation and thread creation stacks omitted)
SUMMARY: ThreadSanitizer: data race relaxed_push.cpp:26 in main
done (997092909)
ThreadSanitizer: reported 1 warnings
$ clang++ -std=c++17 -O2 -g -fsanitize=thread -DPUSH_ORDER=std::memory_order_release relaxed_push.cpp -o rp2 && ./rp2
done (916880407)
```

17행에서 쓴 `val`을 26행에서 읽는데, 둘의 순서를 정해 주는 것이 없다는 보고입니다. `release`로 바꾸면 읽는 쪽의 `acquire`와 짝이 되어 경고가 사라집니다. `done`의 합계는 읽은 시점에 따라 달라지므로 비교할 값이 아닙니다.

위의 `push()`만으로 stack이 완성되지는 않습니다. pop은 `cur->next`를 읽어야 하는데, 그 순간 다른 스레드가 `cur`를 해제했을 수 있습니다. 이 보호는 [9-04](/blog/embedded/modern-recipes/part9-04-hazard-pointer)의 hazard pointer가 맡습니다. 그 글의 stack은 head의 CAS를 `seq_cst`로 쓰므로, 여기의 `release` push를 섞지 않습니다.

### CAS로 만든 spinlock

lock은 `acquire`가 필요한 예입니다. 0을 1로 바꾸는 데 성공한 스레드는, 앞사람이 lock을 쥐고 쓴 내용을 모두 봐야 합니다.

```cpp
// spin.cpp — test-and-set spinlock from one CAS; 8 threads bump a plain int under it
#include <atomic>
#include <cstdio>
#include <thread>
#include <vector>

std::atomic<int> locked{0};
long shared_count;                               // plain variable, protected by the lock

bool try_lock()
{
    int expected = 0;
    return locked.compare_exchange_strong(expected, 1, std::memory_order_acquire,
                                          std::memory_order_relaxed);
}
void lock()
{
    while (!try_lock())
        while (locked.load(std::memory_order_relaxed)) {}     // wait by reading, not by CAS
}
void unlock() { locked.store(0, std::memory_order_release); }

int main()
{
    std::vector<std::thread> t;
    for (int i = 0; i < 8; i++)
        t.emplace_back([] {
            for (int k = 0; k < 200000; k++) {
                lock();
                shared_count++;
                unlock();
            }
        });
    for (auto &th : t) th.join();
    std::printf("shared_count %ld (expected 1600000)\n", shared_count);
    return shared_count != 1600000;
}
```

```text
$ clang++ -std=c++17 -O2 -g -fsanitize=thread spin.cpp -o spin && ./spin
shared_count 1600000 (expected 1600000)
```

`shared_count`는 평범한 `long`인데 합계가 맞고 TSan도 조용합니다. CAS가 실패하면 0이 될 때까지 **읽기만** 하며 기다립니다. CAS를 계속 걸면 기다리는 스레드마다 cache line(캐시가 한 번에 옮기는 묶음)을 쓰기용으로 가져가기 때문입니다([Performance Engineering 4-09](/blog/embedded/performance-engineering/part4-09-cache-coherency)). 한 번만 시도하는 `try_lock()`은 `strong`을 씁니다. 이 lock은 순서를 지키지 않고, 쥔 스레드가 멈추면 나머지는 계속 돕니다. 쓸 만한 곳은 [9-07](/blog/embedded/modern-recipes/part9-07-spinlock-vs-mutex)에서 고릅니다.

| CAS가 하는 일 | 성공 | 실패 |
|---|---|---|
| 개수만 셈 | `relaxed` | `relaxed` |
| 완성한 데이터를 공개함 | `release` | `relaxed` |
| lock을 잡음, 공개된 데이터를 가져옴 | `acquire` | `relaxed` |
| 가져오면서 공개도 함 | `acq_rel` | `relaxed` |
| 두 표시의 앞뒤를 모든 스레드가 같게 봐야 함 | `seq_cst` | `seq_cst` |

실패한 뒤 `expected`로 받은 포인터를 따라가 읽는다면 실패 쪽도 `acquire`로 올립니다. order를 적지 않으면 둘 다 `seq_cst`이므로, 확신이 없으면 비워 둡니다.

## 부딪치면 얼마나 다시 하나

CAS loop에서 실패는 곧 버린 계산입니다. 스레드 여럿이 값 하나를 200만 번씩 올리면서 **갱신 한 번에 몇 번 시도했는지**를 셌습니다. 방식은 넷입니다.

- `faa`는 `fetch_add()`입니다.
- `cas`는 앞의 CAS loop입니다.
- `backoff`는 실패할 때마다 1, 2, 4, …, 1024번으로 늘려 가며 쉬었다가 다시 읽습니다.
- `mutex`는 `std::mutex`를 잡고 계산해서 씁니다.

`work`는 읽은 값으로 새 값을 계산하는 데 드는 반복 횟수이고, `gap`은 다음 갱신까지 혼자 하는 일의 반복 횟수입니다. 이 Mac에서 `work=100`은 약 30 ns, `gap=2000`은 약 600 ns입니다. 시간은 전체 경과 시간을 갱신 횟수로 나눈 값(ns)이고, 괄호 안은 갱신 하나에 든 시도 횟수입니다. 세 번 실행한 범위입니다.

| 조건 | 스레드 | `faa` | `cas` | `backoff` | `mutex` |
|---|---:|---:|---:|---:|---:|
| `work=0`, `gap=0` | 1 | 1.9~2.0 | 2.0~2.1 (1.0) | 2.0~2.1 (1.0) | 6.7~7.3 |
| | 4 | 11~14 | 15~17 (1.3) | 7~19 (1.1~1.3) | 24~37 |
| | 8 | 22~32 | 31~77 (1.6~2.3) | 45~57 (1.7) | 15~16 |
| `work=100`, `gap=0` | 1 | 해당 없음 | 31 (1.0) | 35 (1.0) | 35 |
| | 4 | 해당 없음 | 141~145 (3.6~3.7) | 50~54 (1.3) | 88~104 |
| | 8 | 해당 없음 | 312~349 (6.9~7.5) | 225~252 (4.2~4.3) | 67~73 |
| `work=100`, `gap=2000` | 1 | 해당 없음 | 616~639 (1.0) | 643~664 (1.0) | 621~645 |
| | 4 | 해당 없음 | 197~198 (1.4~1.5) | 198~201 (1.4~1.5) | 174~243 |
| | 8 | 해당 없음 | 265~294 (4.9~5.5) | 258~265 (4.2~4.5) | 506~517 |

`faa`는 읽은 값으로 계산할 수 없으므로 `work`가 있는 줄에는 해당하지 않습니다. 표에서 네 가지를 읽습니다.

- **연산 하나로 되면 그것부터 씁니다.** `fetch_add()`에는 직접 쓴 loop도, 버리는 계산도 없습니다. 이 Mac에서는 명령 하나이고, Cortex-M4에서는 컴파일러가 `ldrex`/`strex` 반복을 만들어 줍니다. 그래도 늘 가장 빠른 것은 아닙니다. 여덟 스레드가 더하기만 되풀이한 줄에서는 mutex가 15~16 ns로 `faa`의 22~32 ns보다 빨랐습니다. 이렇게 몰리는 카운터라면 방식을 바꾸기 전에 스레드마다 나눠 셀 수 있는지 봅니다.
- **계산이 길면 버리는 양이 늡니다.** 여덟 스레드가 쉬지 않고 부딪치면 갱신 하나에 계산을 일곱 번쯤 했습니다. 이때는 mutex가 네 배 넘게 빨랐습니다. 잡고 나서 계산하므로 버리는 계산이 없습니다.
- **사이에 다른 일이 있으면 순위가 뒤집힐 수 있습니다.** 스레드 넷에서는 셋이 비슷했고, 여덟에서는 mutex가 가장 느렸습니다. 갱신만 반복하는 시험으로는 자기 프로그램의 답을 알 수 없습니다.
- **backoff가 늘 돕지는 않습니다.** `work=100`에 스레드 넷이면 시간이 `cas`의 40% 아래로 줄었지만, `gap`을 넣으면 차이가 거의 없었습니다. 1024라는 상한도 이 Mac에서 정한 값이 아니라 예로 고른 값입니다.

다른 CPU에서는 숫자도 순위도 달라질 수 있습니다. 왜 mutex의 순위가 바뀌었는지까지는 이 측정으로 가르지 못합니다.

### 평균보다 나쁜 한 번

`work=100`, `gap=0`에서 CAS loop의 갱신 하나는 최악의 경우 스레드 두 개로 158,346번, 여덟 개로 207,212번 시도했습니다. 다른 스레드가 연달아 이기는 동안 계속 진 것입니다. 전체는 계속 나아가지만 **내 갱신이 언제 끝나는지는 정해지지 않습니다.** 마감 시간이 있는 작업에서는 시도 횟수에 상한을 두고, 넘으면 실패를 돌려주거나 다음 주기로 미룹니다. 이때 가득 찬 것과 계속 진 것을 구분해 돌려줍니다.

```cpp
enum class Inc { ok, full, busy };

Inc inc_with_limit(int tries)
{
    int cur = counter.load(std::memory_order_relaxed);
    while (tries-- > 0) {
        if (cur >= MAX) return Inc::full;        // no room: do not retry
        if (counter.compare_exchange_weak(cur, cur + 1, std::memory_order_relaxed)) return Inc::ok;
    }
    return Inc::busy;                            // lost every time: try in the next period
}
```

<details>
<summary>측정 프로그램 contend.cpp</summary>

`yield`는 AArch64 명령입니다. x86-64에서는 `pause`로 바꿉니다.

```cpp
// contend.cpp — N threads update one value. work: steps computed from the value they read,
// gap: steps of private work between two updates
#include <algorithm>
#include <atomic>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <mutex>
#include <thread>
#include <vector>

constexpr int OPS = 2000000;                     // per thread
std::atomic<long> counter;
std::mutex m;
int work, gap;

long spend(int steps, long value)                 // stands in for the real calculation
{
    for (int i = 0; i < steps; i++) __asm__ volatile("" : "+r"(value));
    return value;
}
long next_value(long value) { return spend(work, value) + 1; }

int inc_faa() { counter.fetch_add(1, std::memory_order_relaxed); return 1; }

int inc_mutex()
{
    std::lock_guard<std::mutex> guard(m);
    counter.store(next_value(counter.load(std::memory_order_relaxed)), std::memory_order_relaxed);
    return 1;
}

template <bool Backoff>
int inc_cas()                                    // returns how many times it had to try
{
    int tries = 1;
    unsigned delay = 1;
    long cur = counter.load(std::memory_order_relaxed);
    while (!counter.compare_exchange_weak(cur, next_value(cur), std::memory_order_relaxed)) {
        tries++;
        if (Backoff) {
            for (unsigned i = 0; i < delay; i++) __asm__ volatile("yield");   // AArch64 hint
            if (delay < 1024) delay *= 2;
            cur = counter.load(std::memory_order_relaxed);
        }
    }
    return tries;
}

int number(const char *text, int low, int high)
{
    char *end;
    long value = std::strtol(text, &end, 10);
    if (end == text || *end != '\0' || value < low || value > high) std::exit(1);
    return static_cast<int>(value);
}

int main(int argc, char **argv)
{
    if (argc < 3 || argc > 5) return 1;
    const char *mode = argv[1];
    int (*inc)() = !std::strcmp(mode, "faa") ? inc_faa
                 : !std::strcmp(mode, "mutex") ? inc_mutex
                 : !std::strcmp(mode, "cas") ? inc_cas<false>
                 : !std::strcmp(mode, "backoff") ? inc_cas<true> : nullptr;
    if (!inc) return 1;
    int threads = number(argv[2], 1, 16);
    work = argc > 3 ? number(argv[3], 0, 100000) : 0;
    gap = argc > 4 ? number(argv[4], 0, 100000) : 0;

    std::atomic<bool> go{false};
    std::atomic<long> tries{0};
    std::vector<int> worst(threads);
    std::vector<std::thread> t;
    for (int i = 0; i < threads; i++)
        t.emplace_back([&, i] {
            while (!go.load(std::memory_order_acquire)) {}
            long sum = 0;
            int most = 0;
            for (int k = 0; k < OPS; k++) {
                spend(gap, k);
                int n = inc();
                sum += n;
                most = std::max(most, n);
            }
            tries += sum;
            worst[i] = most;
        });
    auto t0 = std::chrono::steady_clock::now();
    go.store(true, std::memory_order_release);
    for (auto &th : t) th.join();
    std::chrono::duration<double, std::nano> ns = std::chrono::steady_clock::now() - t0;
    double updates = double(threads) * OPS;
    std::printf("%-8s threads=%d work=%-3d gap=%-4d %6.1f ns/update  %5.2f tries/update  worst %d  (counter %ld)\n",
                mode, threads, work, gap, ns.count() / updates, double(tries) / updates,
                *std::max_element(worst.begin(), worst.end()), counter.load());
    return counter.load() != static_cast<long>(threads) * OPS;
}
```

```bash
clang++ -std=c++17 -O2 contend.cpp -o contend
for n in 1 2 4 8; do
    for m in faa cas backoff mutex; do ./contend "$m" "$n"; done
    for m in cas backoff mutex; do
        ./contend "$m" "$n" 100
        ./contend "$m" "$n" 100 2000
    done
done
```

```text
cas      threads=8 work=100 gap=0     311.9 ns/update   6.86 tries/update  worst 39405  (counter 16000000)
backoff  threads=8 work=100 gap=0     251.8 ns/update   4.29 tries/update  worst 11764  (counter 16000000)
mutex    threads=8 work=100 gap=0      67.3 ns/update   1.00 tries/update  worst 1  (counter 16000000)
```

</details>

통계용 카운터라면 앞의 네 방식을 비교하기 전에, 카운터 하나를 여럿이 쓰는 구조부터 바꿉니다. 스레드마다 따로 세고 읽을 때 합치면 부딪칠 일이 없습니다. 얼마나 줄어드는지는 [9-06](/blog/embedded/modern-recipes/part9-06-atomic-cost)에서 잽니다. 상한이 있는 카운터는 이렇게 나누면 전체 개수를 바로 알 수 없으므로 그대로 옮길 수 없습니다.

## 값 하나로 부족할 때

### Tagged pointer로 ABA 회피

CAS는 값이 같은지만 봅니다. 내가 A를 읽은 뒤 다른 스레드가 A를 빼고 B를 뺀 다음 A를 다시 넣었다면, 머리는 다시 A라서 CAS가 성공합니다. 그런데 내가 `next`로 적어 둔 B는 이미 stack에 없습니다. 이것이 ABA 문제입니다. 개수를 세는 카운터는 값이 돌아와도 괜찮지만 포인터는 그렇지 않습니다.

한 방법은 포인터 옆에 번호(tag)를 두고 바꿀 때마다 1씩 올리는 것입니다. 포인터가 같아도 번호가 달라 실패합니다. 대신 16바이트를 한 번에 CAS해야 합니다. 되는지는 컴파일러에 물어봅니다.

```cpp
// tagged.cpp — is a 16-byte {pointer, tag} atomic lock-free here?
#include <atomic>
#include <cstdint>
#include <cstdio>

struct node;
struct tagged_ptr { node *p; std::uint64_t tag; };
std::atomic<tagged_ptr> top{tagged_ptr{nullptr, 0}};

bool bump(tagged_ptr expected)
{
    return top.compare_exchange_strong(expected, tagged_ptr{expected.p, expected.tag + 1});
}

int main()
{
    std::printf("sizeof(tagged_ptr) = %zu, is_always_lock_free = %d, is_lock_free() = %d\n",
                sizeof(tagged_ptr), (int)std::atomic<tagged_ptr>::is_always_lock_free,
                (int)top.is_lock_free());
    return bump(tagged_ptr{nullptr, 0}) ? 0 : 1;
}
```

```text
### macOS: clang++ -std=c++17 -O2 tagged.cpp -o tagged && ./tagged   (Apple clang 21.0.0)
sizeof(tagged_ptr) = 16, is_always_lock_free = 1, is_lock_free() = 1
exit=0
10000054c:     	caspal	x4, x5, x2, x3, [x8]
### Debian 13 arm64 (g++ 14.2.0)
$ g++ -std=c++17 -O2 tagged.cpp -o tagged
/usr/bin/ld: /tmp/ccE8H5sx.o: in function `bump(tagged_ptr)':
tagged.cpp:(.text+0x28): undefined reference to `__atomic_compare_exchange_16'
/usr/bin/ld: /tmp/ccE8H5sx.o: in function `main':
tagged.cpp:(.text.startup+0x10): undefined reference to `__atomic_is_lock_free'
collect2: error: ld returned 1 exit status
$ g++ -std=c++17 -O2 tagged.cpp -o tagged -latomic && ./tagged; echo exit=$?
sizeof(tagged_ptr) = 16, is_always_lock_free = 0, is_lock_free() = 0
exit=0
$ objdump -d --no-show-raw-insn -C tagged | grep -E 'bl.*<(bump|__atomic_compare_exchange_16)'
 7b4:	bl	940 <bump(tagged_ptr)>
 968:	bl	700 <__atomic_compare_exchange_16@plt>
```

같은 M2 위인데도 Apple clang은 `caspal` 한 명령을 냈고, Debian의 g++ 14.2.0은 libatomic의 함수를 불렀습니다. 뒤의 것은 `is_always_lock_free`가 0이고 `-latomic`이 없으면 링크되지 않습니다. 인터럽트 처리 함수처럼 lock을 기다리면 안 되는 곳에서 쓴다면 `static_assert(std::atomic<tagged_ptr>::is_always_lock_free)`를 걸어 컴파일할 때 걸러 냅니다.

tag는 바뀐 적이 있는지만 알려 줍니다. `cur->next`를 읽는 동안 node가 해제되지 않게 지켜 주지는 않으므로, node를 돌려주지 않는 고정 풀이나 hazard pointer가 따로 필요합니다. tag도 한 바퀴 돌면 같은 값이 되는데, 몇 비트면 충분한지는 [9-08](/blog/embedded/modern-recipes/part9-08-aba-problem)에서 재현합니다.

### 자리를 예약하고 순번으로 알리기

큐에 값을 넣으려면 위치를 정하고 값을 씁니다. 둘을 CAS 하나로 묶을 수 없으므로, CAS로는 **위치만 예약**하고 다 썼다는 사실은 칸마다 둔 순번으로 알립니다. [9-10](/blog/embedded/modern-recipes/part9-10-mpmc-queue)의 `mpmc.h`에서 넣는 쪽만 옮겼습니다. `N`은 2의 거듭제곱이라 `pos & (N - 1)`로 칸을 고릅니다.

```cpp
    bool try_enqueue(const T &v)
    {
        size_t pos = enq_pos_.load(std::memory_order_relaxed);
        cell *c;
        for (;;) {
            c = &buf_[pos & (N - 1)];
            size_t seq = c->seq.load(std::memory_order_acquire);
            size_t delta = seq - pos;          // unsigned modulo arithmetic
            if (delta == 0) {
                if (enq_pos_.compare_exchange_weak(pos, pos + 1, std::memory_order_relaxed))
                    break;                       // slot is ours
            } else if (delta > SIZE_MAX / 2) {
                return false;                    // full
            } else {
                pos = enq_pos_.load(std::memory_order_relaxed);   // someone moved ahead
            }
        }
        c->data = v;
        c->seq.store(pos + 1, std::memory_order_release);        // publish to consumers
        return true;
    }
```

순번에서 위치를 뺀 `delta`로 세 경우를 가릅니다.

| `delta` | 뜻 | 할 일 |
|---|---|---|
| 0 | 이 칸이 내 차례 | CAS로 예약. 지면 갱신된 `pos`로 다시 |
| 아주 큰 수(뺄셈이 0 아래로 내려감) | 한 바퀴 전의 값이 아직 있음 | `false` |
| 그 밖의 양수 | 다른 생산자가 앞질러 감 | 위치를 다시 읽음 |

**CAS가 졌을 때 `false`를 돌려주지 않는 것**이 요점입니다. 돌려주면 부른 쪽은 "가득 참"과 "한 번 졌음"을 구분하지 못합니다. 또 예약만 하고 멈춘 생산자가 있으면 소비자는 그 칸에서 막힙니다. CAS를 썼다고 멈춤에 안전해지는 것은 아닙니다. 순번이 바뀌는 그림과 멈춤을 재현하는 코드는 9-10에 있습니다.

## 고르는 순서

위에서부터 처음 맞는 줄을 고릅니다.

| 갱신의 모양 | 쓸 것 |
|---|---|
| CAS 명령이 없는 CPU(Cortex-M0/M0+) | 임계 구역 |
| 더하기, 비트 켜고 끄기, 통째로 바꾸기 | `fetch_add()`, `fetch_or()`, `fetch_and()`, `exchange()` |
| 스레드끼리 나누고, 계산 중에 I/O나 할당이 필요함 | mutex |
| 한 번에 CAS할 수 없는 크기, 변수 여러 개 | mutex. MCU의 인터럽트와 나누면 임계 구역 |
| 언제 끝나는지 상한이 필요함 | 시도 횟수를 제한한 `weak` CAS, 또는 쓰는 쪽을 하나로 줄이기 |
| 읽은 값으로 새 값을 계산함 | CAS loop. 갱신당 시도 횟수가 크면 mutex와 걸린 시간을 비교 |

이미 있는 CAS loop가 의심스러우면 증상으로 찾습니다.

| 증상 | 볼 곳 |
|---|---|
| 상한이나 조건을 가끔 넘김 | 검사가 loop 밖에 있는지, `load()`와 `fetch_add()`로 나뉘었는지 |
| 응답이나 로그가 여러 번 나옴 | loop 안의 부수 효과 |
| 갱신이 가끔 사라짐 | 반환값을 버리는 곳, loop 없는 `weak` |
| 값은 바뀌었는데 가리키는 내용이 옛것 | 성공 쪽이 `release`인지, 읽는 쪽이 `acquire`인지. TSan으로 확인 |
| 스레드를 늘리면 CPU만 오름 | 갱신당 시도 횟수 |
| pop에서 잘못된 주소를 읽음 | node를 해제하는 시점, ABA |

TSan이 조용하다는 것은 이번 실행에서 race를 찾지 못했다는 뜻입니다. 앞의 상한 문제는 모든 접근이 atomic이라 TSan이 잡아 주지 않습니다. 그래서 `accepted`와 `counter`처럼 개수를 맞춰 보는 검사를 함께 둡니다.

## 정리

- 검사와 `fetch_add()`를 나누면 각각 atomic이어도 상한을 넘습니다. CAS loop 안에서 검사하면 정확히 멈춥니다.
- 실패하면 `expected`가 새 값으로 바뀝니다. 그 값으로 검사와 계산을 다시 하고, 부수 효과는 성공한 뒤로 뺍니다.
- loop 안에서는 `weak`, 한 번만 시도할 때는 `strong`을 씁니다.
- 데이터를 공개하는 CAS는 성공 쪽을 `release`로 둡니다. 개수만 세면 `relaxed`로 충분합니다.
- 경쟁이 심하고 계산이 길면 mutex가 나을 수 있습니다. 실제 간격을 넣고 갱신당 시도 횟수와 함께 재서 정합니다.

## 다음 편

[9-06: Atomic 비용](/blog/embedded/modern-recipes/part9-06-atomic-cost)에서는 공유 카운터 하나가 얼마나 느린지, memory order를 바꾸면 나아지는지 잽니다.

## 관련 항목

- [9-04: Hazard Pointer](/blog/embedded/modern-recipes/part9-04-hazard-pointer) — pop이 읽는 node를 해제하지 못하게 지키는 법
- [9-08: ABA 문제 회피](/blog/embedded/modern-recipes/part9-08-aba-problem) — ABA를 단계별로 재현하고 tag 비트 수를 정하는 법
- [9-10: MPMC 큐](/blog/embedded/modern-recipes/part9-10-mpmc-queue) — 위치 예약과 순번을 쓰는 큐 전체
- [ECPP 4-03: 임베디드 Lock-free 기초](/blog/embedded/embedded-cpp/part4-03-lock-free-basics) — Cortex-M에서 인터럽트와 값을 나눌 때 `ldrex`/`strex`가 하는 일
