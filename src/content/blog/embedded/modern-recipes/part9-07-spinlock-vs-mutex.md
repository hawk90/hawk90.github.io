---
title: "Spinlock vs Mutex — 인터럽트와 스레드가 같은 데이터를 쓸 때"
slug: "embedded/modern-recipes/part9-07-spinlock-vs-mutex"
date: 2026-04-18T09:06:00
description: "Linux 드라이버의 완료 건수를 예로 인터럽트와 스레드가 공유할 잠금을 고르고, PREEMPT_RT에서 바뀌는 조건과 사용자 공간의 대기 비용을 구분합니다."
series: "Modern Embedded Recipes"
seriesOrder: 107
tags: [recipes, concurrency, lock]
topics: ["embedded"]
---

## 한 줄 요약

> **잠금을 고를 때는 같은 데이터를 만지는 코드가 어디서 실행되는지부터 적습니다.** 잠들 수 없는 곳이 한 군데라도 있으면 그 경로에서 mutex를 기다릴 수 없습니다.

## 완료 건수를 누가 읽고 쓰나

장치 드라이버가 전송을 마칠 때마다 완료 건수와 마지막 전송 번호를 기록합니다. 사용자 프로그램이 통계를 요청하면 두 값을 읽어 돌려줍니다. 건수를 읽은 직후 전송이 하나 더 끝나면, 예전 건수에 새 전송 번호를 붙여 보낼 수 있습니다.

[9-06 원자 연산 비용](/blog/embedded/modern-recipes/part9-06-atomic-cost)에서 본 원자 연산으로 각 값을 읽더라도 **두 값을 같은 시점의 한 쌍으로** 읽었다는 보장은 없습니다. 여기서는 두 값을 함께 고치는 구간과 복사하는 구간을 같은 잠금으로 보호하겠습니다.

잠금을 얻지 못했을 때 스핀락(spinlock)은 풀렸는지 반복해서 확인합니다. mutex를 기다리는 스레드는 실행을 멈추고 다른 스레드에 CPU를 내줄 수 있습니다. 기다리던 스레드가 다시 실행되려면 스케줄러가 그 스레드를 골라야 합니다.

그래서 “두 정수를 복사하는 데 몇 나노초가 걸리는가?”보다 먼저 물을 것이 있습니다. **완료 건수를 올리는 코드가 인터럽트를 직접 처리합니까, 아니면 알림을 받은 스레드에서 실행됩니까?**

| 같은 데이터에 접근하는 곳 | 먼저 검토할 방법 |
|---|---|
| 시스템 콜, 워크큐(workqueue), 인터럽트 전용 스레드처럼 잠들 수 있는 곳에서만 접근 | mutex로 한 쌍을 보호하고, 복사한 값은 잠금을 놓은 뒤 사용합니다. |
| 일반 Linux 커널에서 하드웨어 인터럽트 처리기와 스레드가 공유 | 스핀락으로 짧게 보호하고, 스레드 쪽에서 같은 CPU의 인터럽트가 끼어들지 못하게 합니다. |
| 일반 Linux 커널에서 타이머나 태스크릿(tasklet) 같은 소프트웨어 인터럽트와 스레드가 공유 | [mutex는 여기서도 쓸 수 없습니다](https://docs.kernel.org/6.12/locking/mutex-design.html). 스레드 쪽에서 `spin_lock_bh()`로 소프트웨어 인터럽트를 막고 짧게 보호합니다. |
| 실시간 Linux 커널에서 하드웨어 인터럽트 처리기와 공유 | 처리기가 스레드로 옮겨졌는지 먼저 봅니다. 옮겨졌다면 `spinlock_t`를 그대로 씁니다. 하드웨어 인터럽트에 남는 작은 구간은 `raw_spinlock_t`를 검토합니다. |
| 사용자 공간에서 스레드끼리 공유 | mutex로 시작합니다. 경합이 실제 병목일 때 같은 작업을 다른 방식으로 비교합니다. |

## 일반 커널에서 인터럽트와 공유하는 경우

Linux v6.12에서 실시간 선점 설정인 `CONFIG_PREEMPT_RT`가 꺼진 경우부터 보겠습니다. 장치가 인터럽트 요청(IRQ, Interrupt Request)을 보내면 CPU가 실행 중인 코드를 멈추고 직접 처리기로 들어갑니다. 이곳을 하드 IRQ 문맥이라고 합니다.

스레드가 `spin_lock()`으로 잠금을 잡은 채 건수를 읽다가 같은 CPU에서 완료 인터럽트를 받았다고 합시다.

1. 처리기도 두 값을 갱신하려고 같은 잠금을 기다립니다.
2. 스레드가 다시 실행되어야 잠금을 풀 수 있습니다.
3. 처리기가 돌아가야 스레드가 실행됩니다. 둘 다 진행할 수 없습니다.

다음은 이 순서를 차단하는 드라이버의 일부입니다. `spin_lock_irqsave()`는 현재 CPU의 인터럽트 상태를 저장하고 일반 인터럽트를 막은 뒤 잠금을 얻습니다. 다른 CPU의 접근은 스핀락이 막습니다. 두 함수에서 각각 자기 호출의 `flags`를 보관합니다.

```c
struct completion_stats {
    u64 count;
    u32 last_id;
};

static DEFINE_SPINLOCK(stats_lock);
static struct completion_stats stats;

static void record_completion(u32 id)
{
    unsigned long flags;

    spin_lock_irqsave(&stats_lock, flags);
    stats.count++;
    stats.last_id = id;
    spin_unlock_irqrestore(&stats_lock, flags);
}

static struct completion_stats read_stats(void)
{
    unsigned long flags;
    struct completion_stats snapshot;

    spin_lock_irqsave(&stats_lock, flags);
    snapshot = stats;
    spin_unlock_irqrestore(&stats_lock, flags);
    return snapshot;
}
```

`read_stats()`가 복사본을 반환할 때는 이미 잠금을 놓았고 인터럽트 상태도 원래대로 돌아왔습니다. 그사이에 전송 한 건이 더 끝나더라도 복사본의 두 값은 서로 맞습니다. 이 구간에 가끔만 실행되는 긴 작업을 넣지 않습니다. 평소에는 짧더라도 그 한 번이 도는 동안 같은 잠금을 기다리는 CPU가 모두 돌며 기다리고, 잠금을 쥔 CPU는 일반 인터럽트를 받지 못합니다. 이 예제는 64비트 건수가 한 바퀴 돌지 않는 기간을 가정합니다. 첫 완료 전에는 `count`가 0이므로 `last_id`를 사용하지 않습니다.

사용자에게 전달할 문자열을 만들거나 사용자 메모리에 복사하는 일은 반환 뒤에 합니다. 특히 `copy_to_user()`는 페이지를 준비하는 동안 잠들 수 있습니다. [커널의 사용자 메모리 접근 안내](https://docs.kernel.org/6.12/kernel-hacking/hacking.html)에서도 스핀락을 쥔 동안 이 함수를 부르지 않도록 설명합니다. 개발 중에는 `CONFIG_DEBUG_ATOMIC_SLEEP`을 켠 커널로 시험합니다. 잠들 수 없는 곳에서 `mutex_lock()`처럼 잠들 수 있는 함수를 부르면 커널 로그에 경고가 남습니다.

### 완료 갱신을 스레드로 옮긴다면

장치의 인터럽트를 확인하고 필요한 응답만 한 뒤 [인터럽트 전용 스레드](https://github.com/torvalds/linux/blob/v6.12/kernel/irq/manage.c#L2107-L2147)를 깨울 수 있는 장치도 있습니다. 등록할 때 `request_irq()` 대신 `request_threaded_irq()`를 부르고 함수를 두 개 넘깁니다. 첫 함수는 하드 IRQ에서 자기 장치의 인터럽트인지 확인하고, 장치의 인터럽트를 끈 뒤 `IRQ_WAKE_THREAD`를 돌려줍니다. 둘째 함수는 깨어난 스레드에서 완료를 기록하고, 끝나면 장치의 인터럽트를 다시 켭니다. 하드 IRQ에서 통계에 손대지 않고 다른 모든 접근자도 잠들 수 있다면 두 함수 모두 mutex로 바꿀 수 있습니다.

위의 `stats`를 그대로 두고 **두 함수와 잠금 선언을 함께** 바꾼 예입니다. 읽기만 mutex로 바꾸면 인터럽트 쪽의 스핀락과 서로를 막아 주지 못합니다.

```c
static DEFINE_MUTEX(stats_mutex);

static void record_completion(u32 id)
{
    mutex_lock(&stats_mutex);
    stats.count++;
    stats.last_id = id;
    mutex_unlock(&stats_mutex);
}

static struct completion_stats read_stats(void)
{
    struct completion_stats snapshot;

    mutex_lock(&stats_mutex);
    snapshot = stats;
    mutex_unlock(&stats_mutex);
    return snapshot;
}
```

이제 건수는 스레드가 처리한 완료 항목 수입니다. 스레드를 한 번 깨우는 사이 장치가 세 건을 끝냈다면, 장치의 완료 목록에서 세 건을 꺼내 각각 기록해야 합니다. 장치가 완료 항목을 보관하지 않는다면 이 방식으로 옮기기 전에 이벤트를 잃지 않을 방법부터 마련합니다.

### PREEMPT_RT에서 달라지는 점

같은 `spinlock_t`라도 [Linux v6.12의 잠금 규칙](https://docs.kernel.org/6.12/locking/locktypes.html#raw-spinlock-t-and-spinlock-t)에 따르면 커널 설정에 따라 동작이 달라집니다. 선점은 실행 중인 태스크를 멈추고 다른 태스크를 실행하는 일입니다. 같은 CPU에서 하드 IRQ가 들어오는 것과 구분합니다.

| 일반 `spinlock_t`의 동작 | PREEMPT_RT 꺼짐 | PREEMPT_RT 켜짐 |
|---|---|---|
| 획득을 기다리는 방법 | 잠들지 않고 기다림 | 실시간 mutex(`rt_mutex`) 기반으로 잠들 수 있음 |
| 보유 중 태스크 선점 | 막음 | 허용 |
| `_irqsave`가 하드 IRQ를 차단하는가 | 예 | 아니요 |

PREEMPT_RT는 보통의 인터럽트 처리기를 [자동으로 스레드에서 실행](https://github.com/torvalds/linux/blob/v6.12/kernel/irq/manage.c#L1368-L1405)합니다. 그런 처리기라면 첫 예제를 고치지 않고 쓸 수 있습니다. 예외는 `IRQF_NO_THREAD`, `IRQF_PERCPU`, `IRQF_ONESHOT` 가운데 하나를 지정한 처리기입니다. 이런 플래그가 있으면 첫 번째 처리기, 곧 `handler`를 커널이 스레드로 옮기지 않으므로 하드 IRQ에서 실행됩니다. 하지만 `request_threaded_irq()`에 따로 넘긴 스레드 함수 `thread_fn`은 `IRQF_ONESHOT`이 있어도 스레드에서 실행됩니다. 통계를 어느 함수에서 갱신하는지와 등록 플래그를 함께 확인합니다.

하드 IRQ에 남은 처리기와는 `spin_lock_irqsave()`로 공유할 수 없습니다. 그곳에 꼭 남겨야 하는 낮은 수준의 작업이라면 두 쪽 모두 `raw_spin_lock_irqsave()`와 `raw_spin_unlock_irqrestore()`를 사용하고 그 안에서는 잠들 수 있는 호출을 모두 뺍니다. 이 경우 잠금 선언도 `DEFINE_RAW_SPINLOCK`으로 바꿉니다. 대신 이 구간은 실시간 커널에서도 선점되지 않으므로 급한 스레드가 그만큼 기다립니다. [PREEMPT_RT가 줄이는 지연](/blog/embedded/rtos/practical-internals/part5-07-preempt-rt-linux)에서 두 잠금의 실행 순서를 비교합니다.

반대로 일반 커널의 mutex는 경합이 생길 때마다 바로 잠들지는 않습니다. [mutex 구현 설명](https://docs.kernel.org/6.12/locking/mutex-design.html)에 따르면 `CONFIG_MUTEX_SPIN_ON_OWNER`가 켜진 경우 잠금을 쥔 태스크가 실행 중이고 다른 태스크로 넘어갈 필요가 없으면 잠시 돌며 기다릴 수 있습니다. 그래도 대기열에서 잠드는 경로가 있으므로 하드 IRQ에서 쓸 수 없습니다.

## 사용자 공간에서 다음 차례가 실행되지 않는다면

이제 같은 통계를 사용자 프로그램의 여러 스레드가 갱신한다고 합시다. 사용자 공간에서 직접 만든 스핀락은 잡는 순간에도, 잡고 있는 동안에도 운영체제의 선점을 막지 못합니다. 잠금을 쥔 스레드가 멈춘 동안 나머지 스레드는 CPU를 써 가며 기다릴 수 있습니다.

대기 순서가 정해져 있으면 잠금을 놓은 뒤에도 같은 일이 생깁니다. 세 스핀락의 캐시 동작과 보유 시간별 성능은 [성능 엔지니어링의 스핀락 분석](/blog/embedded/performance-engineering/part4-04-spinlock)이 자세히 다룹니다. 여기서는 **다음 차례의 스레드가 CPU를 받지 못하면 누가 기다리는가**만 비교합니다.

| 방식 | 기다리면서 읽는 값 | 잠금이 풀리면 |
|---|---|---|
| TTAS(Test-and-Test-and-Set) | 모두 같은 잠금 표시 | 실행 중인 대기자가 먼저 잡을 수 있습니다. |
| 티켓 락(ticket lock) | 지금 불린 번호 | 자기 번호가 불린 스레드만 들어갑니다. |
| MCS(Mellor-Crummey–Scott) 락 | 각자 자기 노드의 대기 표시 | 앞사람이 내 표시를 지워 주면 들어갑니다. |

![A가 B에게 MCS 잠금을 넘겨도 B가 실행되지 않으면 C는 자기 대기 표시가 바뀔 때까지 기다립니다.](/images/blog/modern-recipes/diagrams/part9-07-mcs-handoff.svg)

A가 잠금을 쥐고 B와 C가 차례로 줄을 섰습니다. B가 CPU를 다른 스레드에 내준 사이 A가 B의 `locked`를 `false`로 바꿉니다. C가 읽는 것은 여전히 `true`인 **자기 노드**입니다. B가 실행돼 일을 끝내고 C에게 넘겨야 C가 들어갑니다.

이것이 [티켓 락과 MCS 락](https://www.cs.rochester.edu/research/synchronization/pseudocode/ss.html)이 먼저 줄을 선 순서대로 잠금을 넘기면서도 대기 시간의 상한을 보장하지 못하는 이유입니다. Linux의 [큐 기반 스핀락](https://github.com/torvalds/linux/blob/v6.12/kernel/locking/qspinlock.c#L32-L62)은 MCS를 변형한 구현입니다. 아래에서 재는 대상은 사용자 프로그램이 직접 구현한 세 방식과 `pthread_mutex_t`입니다.

## 처리량과 CPU 시간을 함께 읽기

스레드마다 잠금을 잡고, `hold`번 반복한 뒤 공유 카운터를 하나 늘리고 잠금을 풉니다. 이 과정을 한 스레드가 `ops`번 수행합니다. `hold`는 반복 횟수라서 CPU마다 실제 보유 시간이 달라집니다. 0으로 두어도 카운터를 올리는 일은 남습니다.

아래는 Apple M2 Pro(12코어, macOS 27.2.1, Apple Clang 21.0.0)에서 스레드 네 개로 잰 값입니다. `hold`가 0과 200일 때는 스레드당 20만 번, 20,000일 때는 2천 번 잠금을 잡았습니다. 측정한 뒤 아래 프로그램에 인자 검사와 오류 처리를 더했고, 잠금과 측정 구간은 같습니다. 단위는 초당 천 건이고, 괄호 안은 프로세스 전체가 쓴 CPU 시간을 실제 경과 시간으로 나눈 값입니다.

| `hold` | TTAS | 티켓 | MCS | mutex |
|---:|---:|---:|---:|---:|
| 0 | 4,645 (3.9) | 8,266 (4.0) | 6,029 (4.0) | 39,878 (2.8) |
| 200 | 3,459 (3.7) | 2,232 (4.0) | 2,397 (4.0) | 1,701 (2.7) |
| 20,000 | 41 (3.5) | 37 (4.0) | 42 (4.0) | 55 (1.1) |

먼저 볼 것은 괄호 안의 값입니다. `hold=20000`에서 티켓과 MCS는 평균 4.0개, TTAS는 3.5개 코어를 썼고 mutex는 1.1개를 썼습니다. 기다리는 스레드가 잠들면 그 CPU를 다른 일에 쓸 수 있습니다. 이 비율로 개별 스레드가 몇 번 잠들었는지는 알 수 없습니다.

처리량의 순위는 결론으로 삼지 않습니다. 스레드가 하나뿐이라 경합이 없을 때도 `hold=20000`에서 TTAS와 MCS는 초당 14만 5천~14만 7천 건, 티켓과 mutex는 3만 7천~3만 8천 건으로 네 배 가까이 벌어졌습니다. 원인을 가르지 못했으므로 표의 차이도 잠금 방식 때문이라고 말할 수 없습니다. “구간이 짧으면 스핀락이 빠르다”는 말을 이 표로 확인할 수 없는 것도 같은 이유입니다.

### 스레드가 코어보다 많을 때

스레드를 코어 수의 두 배인 24개로 늘리고 실행마다 20초 제한을 걸었습니다. Mac에서는 `perl -e 'alarm 20; exec @ARGV' ./lockbench mcs 24 200 200000`처럼 실행하면 20초 뒤 `SIGALRM`으로 끝납니다. `hold`가 200과 20,000일 때 TTAS와 mutex는 끝났지만, 티켓과 MCS는 두 경우 모두 제한에 걸려 `SIGALRM`으로 종료됐습니다. 앞의 그림처럼 다음 차례의 스레드가 CPU를 받지 못해 나머지가 모두 기다리는 상황과 들어맞습니다. 다른 작업이 함께 돌던 Mac에서 한 번씩 확인한 결과라 처리량은 싣지 않습니다. 제한에 걸렸다는 사실만으로 영원히 멈췄다고 할 수도 없습니다.

모두 끝난 측정에서도 이 두 방식이 크게 느려진 예가 있습니다. [성능 엔지니어링의 스핀락 분석](/blog/embedded/performance-engineering/part4-04-spinlock)에서는 가상 CPU 8개에서 스레드 8개가 잠금을 약 100 µs씩 쥐었을 때 mutex는 초당 약 4,900건을 처리했지만 티켓은 1,300건, MCS는 900건에 그쳤습니다. 순서를 정하지 않는 TTAS는 9,200건으로 가장 높았습니다. 느려진 원인은 스핀락 전체가 아니라 다음 차례를 정해 둔 방식에 있습니다. 대신 그 글의 측정에서 스핀락은 코어를 6~8개 썼고 mutex는 1.2~4.6개 썼습니다. 스레드가 4개일 때는 이런 붕괴가 없었습니다. 보유 시간과 스레드 수에 따른 자세한 비교는 그 글에 있습니다.

### 마감 시간이 있는 작업에서 확인할 것

전송 완료를 받은 뒤 1 ms 안에 통계를 전달해야 한다면 처리량만 비교해서는 답이 나오지 않습니다. 예를 들어 장치 처리와 전송에 최악의 경우 700 µs가 필요하면, 잠금을 기다리고 통계를 복사하며 중간에 선점되는 시간까지 합쳐 300 µs 안에 들어야 합니다. 이는 예산을 정하는 계산 예입니다.

우선순위가 낮은 스레드가 잠금을 쥔 채 중간 우선순위 작업에 밀리면, 그 잠금을 기다리는 높은 우선순위 작업도 밀립니다. 이를 우선순위 역전이라 합니다. Linux의 [우선순위 상속](https://github.com/torvalds/linux/blob/v6.12/Documentation/locking/rt-mutex.rst)은 기다리는 쪽의 높은 우선순위를 잠금 소유자에게 잠시 빌려 줍니다. 사용자 프로그램이라면 `PTHREAD_PRIO_INHERIT` 설정과 초기화의 성공 여부를 확인합니다. 소유자가 실제로 수행할 일의 최대 시간은 별도로 계산해야 합니다.

## 같은 조건으로 비교하는 코드

아래 두 파일은 64비트 Arm(AArch64)용 C++17 예제입니다. 첫 파일의 `tas_lock`은 이름이 짧지만 획득에 실패하면 읽기만 하며 기다리는 TTAS입니다. `yield`는 프로세서에 주는 힌트입니다. 이 명령만으로 스케줄러가 다음 차례의 스레드를 실행하지는 않습니다.

`locks.h`에서 그림의 A가 하는 일은 마지막 줄 부근의 `succ->locked.store(false, …)`입니다. B는 자기 `locked`를 읽습니다. `tail`은 마지막에 줄을 선 노드를 가리킵니다.

```cpp
#pragma once
// locks.h — test-and-test-and-set, ticket and MCS spinlocks
#include <atomic>

static inline void cpu_relax() { __asm__ volatile("yield" ::: "memory"); }

struct tas_lock {
    std::atomic<int> v{0};
    void lock() {
        for (;;) {
            int expected = 0;
            if (v.compare_exchange_weak(expected, 1, std::memory_order_acquire,
                                        std::memory_order_relaxed)) return;
            while (v.load(std::memory_order_relaxed)) cpu_relax();   // spin on a read
        }
    }
    void unlock() { v.store(0, std::memory_order_release); }
};

struct ticket_lock {
    std::atomic<unsigned> next{0};
    std::atomic<unsigned> now{0};
    void lock() {
        unsigned my = next.fetch_add(1, std::memory_order_relaxed);
        while (now.load(std::memory_order_acquire) != my) cpu_relax();
    }
    void unlock() { now.store(now.load(std::memory_order_relaxed) + 1, std::memory_order_release); }
};

struct alignas(128) mcs_node {
    std::atomic<mcs_node *> next{nullptr};
    std::atomic<bool> locked{false};
};

struct mcs_lock {
    std::atomic<mcs_node *> tail{nullptr};
    void lock(mcs_node *me) {                       // Mellor-Crummey & Scott 1991, Fig. 5
        me->next.store(nullptr, std::memory_order_relaxed);
        me->locked.store(true, std::memory_order_relaxed);
        mcs_node *prev = tail.exchange(me, std::memory_order_acq_rel);
        if (prev) {
            prev->next.store(me, std::memory_order_release);
            while (me->locked.load(std::memory_order_acquire)) cpu_relax();   // spin on my own line
        }
    }
    void unlock(mcs_node *me) {
        mcs_node *succ = me->next.load(std::memory_order_acquire);
        if (!succ) {
            mcs_node *expected = me;
            if (tail.compare_exchange_strong(expected, nullptr, std::memory_order_acq_rel)) return;
            while (!(succ = me->next.load(std::memory_order_acquire))) cpu_relax();
        }
        succ->locked.store(false, std::memory_order_release);
    }
};
```

MCS 노드는 줄을 서기 전부터 `unlock()`이 돌아올 때까지 유효해야 합니다. 동시에 두 줄에 서려면 노드도 두 개 필요합니다. 노드를 재사용할 때는 먼저 `next`를 비웁니다. 이전 대기열의 다음 사람이 남아 있으면 잠금을 엉뚱한 곳에 넘기게 됩니다.

티켓 번호는 언젠가 0으로 돌아옵니다. 아직 반환되지 않은 번호의 수가 `unsigned`로 표현할 수 있는 번호의 가짓수보다 작아야 두 스레드가 같은 번호를 받지 않습니다. 이 세 구현에는 재귀 획득이나 대기 취소 기능이 없습니다.

### 네 방식으로 공유 카운터 올리기

두 번째 파일 `lockbench.cpp`는 한 스레드에 MCS 노드를 하나씩 둡니다. 측정 구간은 스레드를 만들기 직전부터 마지막 스레드를 회수할 때까지입니다. `counter`가 `threads × ops`와 맞으면 `ok`, 틀리면 `COUNTER WRONG`을 출력합니다.

```cpp
// lockbench.cpp — throughput and CPU burn of four locks for a given hold time and thread count
#include "locks.h"
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <pthread.h>
#include <sys/resource.h>
#include <thread>
#include <vector>

static volatile unsigned long sink;
static long counter;                              // plain; the lock must protect it

__attribute__((noinline)) static void critical(long n)   // identical critical section for every lock
{
    for (long i = 0; i < n; i++) sink = sink + 1;
    counter++;
}

int main(int argc, char **argv)
{
    if (argc != 5 || (std::strcmp(argv[1], "tas") != 0 && std::strcmp(argv[1], "ticket") != 0 &&
        std::strcmp(argv[1], "mcs") != 0 && std::strcmp(argv[1], "mutex") != 0)) return 1;
    auto parse = [](const char *s, long low, long high, long &v) {
        char *end;
        v = std::strtol(s, &end, 10);
        return end != s && *end == '\0' && v >= low && v <= high;
    };
    long count, hold, ops;
    if (!parse(argv[2], 1, 256, count) || !parse(argv[3], 0, 1000000, hold) ||
        !parse(argv[4], 1, 1000000000, ops)) return 1;
    const char *kind = argv[1];
    int threads = static_cast<int>(count);
    tas_lock tas; ticket_lock tkt; mcs_lock mcs;
    pthread_mutex_t mtx = PTHREAD_MUTEX_INITIALIZER;

    auto body = [&](int) {
        mcs_node node;
        for (long i = 0; i < ops; i++) {
            if (!std::strcmp(kind, "tas")) { tas.lock(); critical(hold); tas.unlock(); }
            else if (!std::strcmp(kind, "ticket")) { tkt.lock(); critical(hold); tkt.unlock(); }
            else if (!std::strcmp(kind, "mcs")) { mcs.lock(&node); critical(hold); mcs.unlock(&node); }
            else { pthread_mutex_lock(&mtx); critical(hold); pthread_mutex_unlock(&mtx); }
        }
    };
    struct rusage r0, r1;
    getrusage(RUSAGE_SELF, &r0);
    auto t0 = std::chrono::steady_clock::now();
    std::vector<std::thread> t;
    for (int i = 0; i < threads; i++) t.emplace_back(body, i);
    for (auto &x : t) x.join();
    std::chrono::duration<double> wall = std::chrono::steady_clock::now() - t0;
    getrusage(RUSAGE_SELF, &r1);
    double cpu = (r1.ru_utime.tv_sec - r0.ru_utime.tv_sec) + (r1.ru_utime.tv_usec - r0.ru_utime.tv_usec) / 1e6
               + (r1.ru_stime.tv_sec - r0.ru_stime.tv_sec) + (r1.ru_stime.tv_usec - r0.ru_stime.tv_usec) / 1e6;
    std::printf("%-6s threads=%2d hold=%6ld  %8.0f k ops/s  cpu/wall %4.1f  %s\n", kind, threads, hold,
                threads * ops / wall.count() / 1e3, cpu / wall.count(),
                counter == threads * ops ? "ok" : "COUNTER WRONG");
    const bool ok = counter == threads * ops;
    return pthread_mutex_destroy(&mtx) != 0 || !ok;
}
```

### 먼저 합계를 확인합니다

아래는 Debian 13 arm64 게스트(가상 CPU 4개, Linux 6.12.118, g++ 14.2.0, glibc 2.41)에서 위 두 파일을 사용한 기록입니다. `tas`, `ticket`, `mcs`, `mutex` 순으로 스레드 네 개가 각각 10,000번씩 카운터를 올립니다. 실패하면 `exit`로 끝나므로 터미널에 바로 붙여 넣지 말고 `run.sh`로 저장해 `bash run.sh`로 실행합니다. 뒤의 반복 실행도 같습니다.

```bash
g++ -std=c++17 -O2 -Wall -Wextra -Werror -pthread lockbench.cpp -o lockbench -latomic
for k in tas ticket mcs mutex; do
    timeout 20 ./lockbench "$k" 4 10 10000 || exit "$?"
done
```

```text
tas    threads= 4 hold=    10      7529 k ops/s  cpu/wall  3.7  ok
ticket threads= 4 hold=    10      6807 k ops/s  cpu/wall  4.0  ok
mcs    threads= 4 hold=    10      4829 k ops/s  cpu/wall  3.9  ok
mutex  threads= 4 hold=    10     15429 k ops/s  cpu/wall  3.1  ok
```

네 방식 모두 카운터 값이 40,000이었습니다. 이 합계로 서로 다른 스케줄에서의 상호 배제나 최대 대기 시간을 증명할 수는 없습니다. 실행 환경과 반복 횟수가 다르므로 위의 Mac 표와 처리량을 바로 비교하지 않습니다.

### 그다음 스레드 수를 바꿉니다

Linux에서는 아래처럼 스레드 수와 `hold`를 바꿔 볼 수 있습니다. 각 조합이 끝날 때까지 무한히 기다리지 않도록 GNU `timeout`을 씁니다. 이 프로그램의 일반 입력 오류는 종료 코드 1입니다. 124는 시간 제한을 확인할 행으로 따로 남기고, 다른 실패는 그대로 중단합니다.

```bash
for hold in 0 200 20000; do
    ops=$((hold == 20000 ? 2000 : 200000))
    for threads in 1 4 8; do
        for k in tas ticket mcs mutex; do
            if timeout 30 ./lockbench "$k" "$threads" "$hold" "$ops"; then
                continue
            else
                rc=$?
            fi
            if [ "$rc" -eq 124 ]; then
                echo "$k threads=$threads hold=$hold timeout" >&2
            else
                exit "$rc"
            fi
        done
    done
done
```

가상 CPU 네 개를 기준으로 한 조합입니다. 다른 기기에서는 프로그램이 실제로 쓸 수 있는 코어 수를 기준으로 그보다 적을 때와 많을 때를 넣습니다. 같은 조합을 여러 번 반복해 처리량, CPU 시간과 실패한 횟수를 함께 기록합니다. 대기 시간이 중요한 프로그램이라면 별도로 잠금 요청과 획득 시각을 기록해 분포를 봅니다.

## 정리

완료 건수와 마지막 번호를 일관되게 읽는 문제로 돌아가겠습니다. 하드 IRQ와 공유한다면 일반 커널에서는 두 값을 복사할 때까지만 인터럽트와 잠금을 관리합니다. 갱신을 스레드로 옮겼다면 장치가 그동안의 완료를 빠짐없이 보관하는지 확인하고 mutex를 검토합니다.

사용자 공간에서는 실제 작업량과 스레드 수로 비교합니다. 먼저 줄을 선 사람이 먼저 들어가도, 그 사람이 언제 CPU를 받을지는 스케줄러에 달려 있습니다.

다음 [9-08 ABA 문제 회피](/blog/embedded/modern-recipes/part9-08-aba-problem)에서는 잠금을 없애고 포인터만 비교할 때, 주소가 같아도 그사이 목록이 달라질 수 있는 경우를 따라갑니다.

## 관련 항목

- [6-05 FreeRTOS mutex 활용](/blog/embedded/modern-recipes/part6-05-mutex-usage)에서는 잠금 대기 실패와 장치 전송 실패를 구분합니다.
- [성능 엔지니어링의 스핀락 분석](/blog/embedded/performance-engineering/part4-04-spinlock)은 처리량을 잠금이 일한 비율로 바꿔 읽고, 순서를 지키는 잠금이 무너지는 까닭을 모델로 보여 줍니다.
- [mutex 성능 분석](/blog/embedded/performance-engineering/part4-05-mutex)에서는 Linux 스레드 세 개로 우선순위 상속 전후의 대기 시간을 측정합니다.
