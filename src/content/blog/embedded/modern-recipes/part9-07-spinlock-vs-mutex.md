---
title: "Spinlock vs Mutex — 인터럽트와 스레드가 같은 데이터를 쓸 때"
slug: "embedded/modern-recipes/part9-07-spinlock-vs-mutex"
date: 2026-04-18T09:06:00
description: "Linux 드라이버의 완료 건수를 예로 인터럽트와 스레드가 공유할 잠금을 고릅니다. 잠금만 잡은 코드가 멈추는 것을 QEMU에서 실행해 보고, 잘못 골랐을 때 커널이 남기는 경고와 PREEMPT_RT에서 바뀌는 조건을 확인합니다."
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

그래서 "두 정수를 복사하는 데 몇 나노초가 걸리는가?"보다 먼저 물을 것이 있습니다. **완료 건수를 올리는 코드가 인터럽트를 직접 처리합니까, 아니면 알림을 받은 스레드에서 실행됩니까?**

| 같은 데이터에 접근하는 곳 | 먼저 검토할 방법 |
|---|---|
| 시스템 콜, 워크큐(workqueue), 인터럽트 전용 스레드처럼 잠들 수 있는 곳에서만 접근 | mutex로 한 쌍을 보호하고, 복사한 값은 잠금을 놓은 뒤 사용합니다. |
| 일반 Linux 커널에서 하드웨어 인터럽트 처리기와 스레드가 공유 | 스핀락으로 짧게 보호하고, 스레드 쪽에서 같은 CPU의 인터럽트가 끼어들지 못하게 합니다. |
| 일반 Linux 커널에서 타이머나 태스크릿(tasklet) 같은 소프트웨어 인터럽트와 스레드가 공유 | [mutex는 여기서도 쓸 수 없습니다](https://docs.kernel.org/6.12/locking/mutex-design.html). 스레드 쪽에서 `spin_lock_bh()`로 소프트웨어 인터럽트를 막고 짧게 보호합니다. |
| 실시간 Linux 커널(PREEMPT_RT)에서 하드웨어 인터럽트 처리기와 공유 | 처리기가 스레드로 옮겨졌는지 먼저 봅니다. 옮겨졌다면 `spinlock_t`를 그대로 씁니다. 하드 IRQ(하드웨어 인터럽트를 직접 처리하는 곳)에 남는 작은 구간은 `raw_spinlock_t`를 검토합니다. |
| 사용자 공간에서 스레드끼리 공유 | mutex로 시작합니다. 경합이 실제 병목일 때 같은 작업을 다른 방식으로 비교합니다. |

## 일반 커널에서 인터럽트와 공유하는 경우

Linux v6.12에서 실시간 선점 설정인 `CONFIG_PREEMPT_RT`가 꺼진 경우부터 보겠습니다. 장치가 인터럽트 요청(IRQ, Interrupt Request)을 보내면 CPU가 실행 중인 코드를 멈추고 직접 처리기로 들어갑니다. 이곳을 하드 IRQ라고 합니다.

스레드가 `spin_lock()`으로 잠금을 잡은 채 건수를 읽다가 같은 CPU에서 완료 인터럽트를 받았다고 합시다.

1. 처리기도 두 값을 갱신하려고 같은 잠금을 기다립니다.
2. 스레드가 다시 실행되어야 잠금을 풀 수 있습니다.
3. 처리기가 돌아가야 스레드가 실행됩니다. 둘 다 진행할 수 없습니다.

![위쪽은 스레드가 잠금만 잡고 count를 읽은 직후 인터럽트가 들어와, 처리기는 같은 잠금을 기다리며 돌고 스레드는 풀 차례를 얻지 못하는 모습. 아래쪽은 인터럽트를 막고 잠금을 잡아, 두 값을 복사하고 푼 뒤에 처리기가 들어가는 모습](/images/blog/modern-recipes/diagrams/part9-07-irq-same-cpu.svg)

### 멈추는 것을 직접 보기

이 멈춤은 Linux가 없어도 볼 수 있습니다. 아래는 QEMU의 Cortex-M3 보드 모델에서 도는 작은 프로그램입니다. 타이머 인터럽트인 SysTick이 "전송 하나가 끝났다"를 대신해 두 값을 올리고, `main()`은 두 값을 계속 읽습니다. 여기서는 두 값이 늘 같이 오르므로, 다르면 짝이 틀린 것입니다. `MODE`로 아무 잠금도 없음(0), 잠금만 잡음(1), 인터럽트를 막고 잡음(2)을 고릅니다.

<details>
<summary><code>irq_lock.c</code></summary>

```c title="irq_lock.c"
/* The completion interrupt and main code share one pair of values. Cortex-M3, QEMU mps2-an385. */
#include <stdint.h>

#ifndef MODE
#define MODE 2                   /* 0: no lock, 1: lock only, 2: interrupts off, then lock */
#endif

static struct { uint32_t count, last_id; } volatile stats;
static volatile uint32_t lock;   /* one CPU, so a plain flag is enough for this experiment */

static void put(const char *s) {
    register int op __asm__("r0") = 4;                       /* SYS_WRITE0 */
    register const char *arg __asm__("r1") = s;
    __asm__ volatile("bkpt 0xAB" : "+r"(op) : "r"(arg) : "memory");
}
static void put_u32(const char *name, uint32_t v) {
    char b[12], *p = b + 11;
    *p = 0;
    do { *--p = (char)('0' + v % 10); v /= 10; } while (v);
    put(name); put(p);
}
static void quit(void) {
    register int op __asm__("r0") = 0x18;                    /* SYS_EXIT */
    register uint32_t arg __asm__("r1") = 0x20026;
    __asm__ volatile("bkpt 0xAB" : : "r"(op), "r"(arg) : "memory");
    for (;;) {}
}

void SysTick_Handler(void) {     /* stands for "a transfer finished" */
#if MODE != 0
    for (uint32_t spins = 0; lock; ) {
        if (++spins == 1000000) {
            put("stuck: handler waits for the lock, main cannot run to release it\n");
            quit();
        }
    }
    lock = 1;
#endif
    stats.count++;
    stats.last_id++;             /* ids follow the count here, so a good pair is equal */
#if MODE != 0
    lock = 0;
#endif
}

int main(void) {
    *(volatile uint32_t *)0xE000E014 = 199;                  /* SysTick reload */
    *(volatile uint32_t *)0xE000E018 = 0;
    *(volatile uint32_t *)0xE000E010 = 7;                    /* enable, with interrupt */

    uint32_t torn = 0;
    while (stats.count < 10000) {
        uint32_t count, id, primask;
#if MODE == 2
        __asm__ volatile("mrs %0, primask\n cpsid i" : "=r"(primask) : : "memory");
#else
        (void)primask;
#endif
#if MODE != 0
        lock = 1;
#endif
        count = stats.count;
        __asm__ volatile("b 1f\n1:");  /* QEMU delivers interrupts between blocks: end one here */
        id = stats.last_id;
#if MODE != 0
        lock = 0;
#endif
#if MODE == 2
        __asm__ volatile("msr primask, %0" : : "r"(primask) : "memory");
#endif
        if (count != id && torn++ == 0) {
            put_u32("first bad pair: count=", count); put_u32(" last_id=", id); put("\n");
        }
    }
    put_u32("completions: ", stats.count); put_u32("  bad pairs: ", torn); put("\n");
    quit();
    return 0;
}

__attribute__((section(".vectors"), used))
static void (*const vectors[16])(void) = {
    (void (*)(void))0x20008000, (void (*)(void))main, [15] = SysTick_Handler,
};
```

</details>

```bash
for m in 0 1 2; do
  arm-none-eabi-gcc -DMODE=$m -mcpu=cortex-m3 -mthumb -O2 -Wall -Wextra -ffreestanding -nostdlib \
    -Wl,-Ttext=0x100,-Tdata=0x20000000,--section-start=.vectors=0x0,-e,main -o irq_lock$m.elf irq_lock.c
  echo "MODE=$m"
  qemu-system-arm -M mps2-an385 -display none -semihosting -icount shift=3 -kernel irq_lock$m.elf
done
```

```text
MODE=0
first bad pair: count=0 last_id=1
completions: 10000  bad pairs: 2
MODE=1
stuck: handler waits for the lock, main cannot run to release it
MODE=2
completions: 10000  bad pairs: 0
```

- **잠금이 없으면** 1만 번 가운데 두 번 짝이 틀렸습니다. 대부분은 멀쩡하므로 짧은 시험은 통과할 수 있습니다.
- **잠금만 잡으면** 짝이 틀리기 전에 멈춥니다. 처리기에 넣어 둔 횟수 제한이 없었다면 아무 출력도 없이 끝나지 않습니다.
- **인터럽트를 막고 잡으면** 짝도 맞고 멈추지도 않습니다.

이 실험의 코어는 하나입니다. 이런 MCU에서 처리기와 `main()`만 데이터를 나눈다면 인터럽트를 막는 것으로 충분하고 `lock` 변수는 필요 없습니다. 잠금은 다른 코어의 접근까지 막을 때 씁니다.

두 값을 읽는 사이의 `b 1f`는 이 실험에만 필요합니다. QEMU는 명령 묶음의 경계에서만 인터럽트를 넣는데, 두 읽기가 한 묶음이면 그 사이에 끼어들 수 없기 때문입니다. 실제 CPU는 이런 분기 없이도 두 읽기 사이에서 인터럽트를 받습니다. 횟수도 이 설정의 값이니 실제 보드의 빈도로 읽지 않습니다.

### 드라이버 코드로 옮기기

Linux에서는 `MODE=2`를 `spin_lock_irqsave()` 하나로 씁니다. `spin_lock_irqsave()`는 현재 CPU의 인터럽트 상태를 저장하고 일반 인터럽트를 막은 뒤 잠금을 얻습니다. 다른 CPU의 접근은 스핀락이 막습니다. 두 함수에서 각각 자기 호출의 `flags`를 보관합니다. 맨 아래 `xfer_irq()`가 하드 IRQ에서 실행되는 처리기이고, `read_stats()`는 스레드에서 부릅니다. 레지스터 이름은 예입니다.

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

static irqreturn_t xfer_irq(int irq, void *dev)
{
    struct xfer_dev *xd = dev;

    if (!(readl(xd->base + XFER_STATUS) & XFER_DONE))
        return IRQ_NONE;                            /* another device's interrupt */
    writel(XFER_DONE, xd->base + XFER_STATUS);      /* acknowledge */
    record_completion(readl(xd->base + XFER_LAST_ID));
    return IRQ_HANDLED;
}
```

이 처리기는 장치가 `XFER_LAST_ID`를 다음 완료 전까지 붙잡아 준다고 가정했습니다. 상태를 지운 직후에 전송이 하나 더 끝나 번호가 바뀌는 장치라면 건수와 번호가 어긋나고, 잠금으로는 막지 못합니다. 그런 장치는 완료 목록에서 한 건씩 꺼냅니다.

`read_stats()`가 복사본을 반환할 때는 이미 잠금을 놓았고 인터럽트 상태도 원래대로 돌아왔습니다. 그사이에 전송 한 건이 더 끝나더라도 복사본의 두 값은 서로 맞습니다. 이 구간에 가끔만 실행되는 긴 작업을 넣지 않습니다. 평소에는 짧더라도 그 한 번이 도는 동안 같은 잠금을 기다리는 CPU가 모두 돌며 기다리고, 잠금을 쥔 CPU는 일반 인터럽트를 받지 못합니다. 이 예제는 64비트 건수가 한 바퀴 돌지 않는 기간을 가정합니다. 첫 완료 전에는 `count`가 0이므로 `last_id`를 사용하지 않습니다.

사용자에게 전달할 문자열을 만들거나 사용자 메모리에 복사하는 일은 반환 뒤에 합니다. 특히 `copy_to_user()`는 페이지를 준비하는 동안 잠들 수 있습니다. [커널의 사용자 메모리 접근 안내](https://docs.kernel.org/6.12/kernel-hacking/hacking.html)에서도 스핀락을 쥔 동안 이 함수를 부르지 않도록 설명합니다.

### 잘못 골랐을 때 커널이 알려 주는 말

두 실수는 평소에 조용하다가 드물게 멈춥니다. 개발용 커널에 검사를 켜 두면 멈추기 전에 로그로 알려 줍니다.

| 실수 | 켤 설정 | 로그의 첫 줄 |
|---|---|---|
| 스핀락을 쥔 채, 또는 하드 IRQ에서 `mutex_lock()`처럼 잠들 수 있는 함수를 부름 | `CONFIG_DEBUG_ATOMIC_SLEEP` | `BUG: sleeping function called from invalid context at 파일:줄` |
| 하드 IRQ와 나누는 잠금을 스레드에서 `spin_lock()`으로 잡음 | `CONFIG_PROVE_LOCKING` | `WARNING: inconsistent lock state` |

두 문구는 v6.12의 [`__might_resched()`](https://github.com/torvalds/linux/blob/v6.12/kernel/sched/core.c#L8633)와 [lockdep](https://github.com/torvalds/linux/blob/v6.12/kernel/locking/lockdep.c#L4013)이 출력하는 문자열입니다.

첫째 로그는 잠금이 비어 있어 실제로 잠들지 않았을 때도 나옵니다. `파일:줄`은 검사가 들어 있는 곳입니다. `mutex_lock()`이라면 `kernel/locking/mutex.c`가 나오므로, 고칠 곳은 이어지는 호출 경로에서 내 드라이버의 함수를 찾습니다. 다음 줄의 `in_atomic(): 1`은 선점이 막힌 상태였다는 뜻이고, `irqs_disabled(): 1`은 인터럽트가 막혀 있었다는 뜻입니다.

둘째 로그에는 `inconsistent {HARDIRQ-ON-W} -> {IN-HARDIRQ-W} usage.`가 이어집니다. 인터럽트를 켠 채 잡았던 잠금을 하드 IRQ에서도 잡았다는 말입니다. 하드 IRQ 쪽이 먼저 실행됐다면 두 이름의 순서가 바뀝니다. 실제로 겹쳐서 멈추지 않아도, 두 경로가 따로 한 번씩 실행되면 찾아냅니다. 그래서 앞의 실험처럼 드물게 맞물리는 멈춤을 찾기에 좋습니다. 두 설정 모두 검사하는 만큼 느려지므로 제품 커널에서는 끕니다.

### 완료 갱신을 스레드로 옮긴다면

장치의 인터럽트를 확인하고 필요한 응답만 한 뒤 [인터럽트 전용 스레드](https://github.com/torvalds/linux/blob/v6.12/kernel/irq/manage.c#L2107-L2147)를 깨울 수 있는 장치도 있습니다. 등록할 때 `request_irq()` 대신 `request_threaded_irq()`를 부르고 함수를 두 개 넘깁니다. 첫 함수는 하드 IRQ에서 자기 장치의 인터럽트인지 확인하고, 장치의 인터럽트를 끈 뒤 `IRQ_WAKE_THREAD`를 돌려줍니다. 둘째 함수는 깨어난 스레드에서 완료를 기록하고, 끝나면 장치의 인터럽트를 다시 켭니다. 하드 IRQ에서 통계에 손대지 않고 다른 모든 접근자도 잠들 수 있다면 두 함수 모두 mutex로 바꿀 수 있습니다.

먼저 처리기를 둘로 나눕니다. 위의 `xfer_irq()`를 그대로 두고 잠금만 바꾸면 하드 IRQ에서 `mutex_lock()`을 부르게 됩니다. `XFER_IRQ_ENABLE`도 예로 붙인 이름입니다.

```c
static irqreturn_t xfer_irq(int irq, void *dev)     /* hard IRQ: does not touch stats */
{
    struct xfer_dev *xd = dev;

    if (!(readl(xd->base + XFER_STATUS) & XFER_DONE))
        return IRQ_NONE;
    writel(0, xd->base + XFER_IRQ_ENABLE);          /* silent until the thread is done */
    return IRQ_WAKE_THREAD;
}

static irqreturn_t xfer_thread(int irq, void *dev)  /* runs in a thread, may sleep */
{
    struct xfer_dev *xd = dev;

    writel(XFER_DONE, xd->base + XFER_STATUS);
    record_completion(readl(xd->base + XFER_LAST_ID));
    writel(XFER_DONE, xd->base + XFER_IRQ_ENABLE);
    return IRQ_HANDLED;
}
```

그다음 위의 `stats`를 그대로 두고 **두 함수와 잠금 선언을 함께** 바꿉니다. 읽기만 mutex로 바꾸면 인터럽트 쪽의 스핀락과 서로를 막아 주지 못합니다.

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

일반 커널의 mutex도 경합이 생길 때마다 바로 잠들지는 않습니다. [mutex 구현 설명](https://docs.kernel.org/6.12/locking/mutex-design.html)에 따르면 `CONFIG_MUTEX_SPIN_ON_OWNER`가 켜진 경우 잠금을 쥔 태스크가 실행 중이고 다른 태스크로 넘어갈 필요가 없으면 잠시 돌며 기다릴 수 있습니다. 그래도 대기열에서 잠드는 경로가 있으므로 하드 IRQ에서 쓸 수 없습니다.

## 사용자 공간에서는 mutex로 시작합니다

같은 통계를 사용자 프로그램의 여러 스레드가 갱신한다면 인터럽트는 끼어들지 않습니다. 대신 스레드가 잠금을 쥔 채 CPU를 빼앗길 수 있습니다. 사용자 공간의 스핀락은 커널의 스핀락과 달리 운영체제의 선점을 막지 못합니다. 쥔 스레드가 멈춘 동안 나머지는 CPU를 쓰면서 기다립니다.

들어갈 순서를 정해 둔 스핀락(티켓 락, MCS(Mellor-Crummey와 Scott) 락)은 더 약합니다. 잠금이 비어 있어도 **다음 차례의 스레드가 CPU를 받지 못하면** 모두 기다립니다. 가상 CPU 8개인 Linux 가상 머신에서 스레드 8개가 잠금을 약 100 µs씩 쥐었을 때 mutex는 초당 약 4,900번, 순서가 없는 TTAS(Test-and-Test-and-Set) 스핀락은 9,200번을 처리했지만 MCS는 900번에 그쳤습니다. 스레드가 코어보다 많을 수 있는 프로그램은 mutex로 시작합니다.

네 가지 스핀락과 mutex의 구현, 쥐는 시간별 처리량과 CPU 사용량, 내 보드에서 재는 프로그램은 [성능 엔지니어링의 스핀락 분석](/blog/embedded/performance-engineering/part4-04-spinlock)에 있습니다.

## 마감 시간이 있는 작업에서 확인할 것

전송 완료를 받은 뒤 1 ms 안에 통계를 전달해야 한다면 처리량만 비교해서는 답이 나오지 않습니다. 예를 들어 장치 처리와 전송에 최악의 경우 700 µs가 필요하면, 잠금을 기다리고 통계를 복사하며 중간에 선점되는 시간까지 합쳐 300 µs 안에 들어야 합니다. 이 숫자는 예산을 나누는 방법을 보이려고 정한 값입니다.

우선순위가 낮은 스레드가 잠금을 쥔 채 중간 우선순위 작업에 밀리면, 그 잠금을 기다리는 높은 우선순위 작업도 밀립니다. 이를 우선순위 역전이라 합니다. Linux의 [우선순위 상속](https://github.com/torvalds/linux/blob/v6.12/Documentation/locking/rt-mutex.rst)은 기다리는 쪽의 높은 우선순위를 잠금 소유자에게 잠시 빌려 줍니다. 사용자 프로그램이라면 `PTHREAD_PRIO_INHERIT` 설정과 초기화의 성공 여부를 확인합니다. 소유자가 실제로 수행할 일의 최대 시간은 별도로 계산해야 합니다.

## 정리

- 완료 건수와 마지막 번호처럼 짝을 이루는 값은 고칠 때도 읽을 때도 **같은 잠금**으로 감쌉니다.
- 하드 IRQ가 섞이면 스레드 쪽에서 인터럽트를 막고 잡습니다. 잠금만 잡으면 같은 CPU에서 서로를 기다리며 멈춥니다.
- 모든 접근을 잠들 수 있는 스레드로 옮길 수 있으면 mutex를 씁니다. 그 전에 장치가 그동안의 완료를 빠짐없이 보관하는지 봅니다.
- PREEMPT_RT에서는 `spinlock_t`의 `_irqsave`가 인터럽트를 막지 않습니다. 처리기가 스레드로 옮겨졌는지 등록 플래그로 확인합니다.
- 개발용 커널에 `CONFIG_DEBUG_ATOMIC_SLEEP`과 `CONFIG_PROVE_LOCKING`을 켜 두면 두 실수를 멈추기 전에 찾습니다.

다음 [9-08 ABA 문제 회피](/blog/embedded/modern-recipes/part9-08-aba-problem)에서는 잠금을 없애고 포인터만 비교할 때, 주소가 같아도 그사이 목록이 달라질 수 있는 경우를 따라갑니다.

## 관련 항목

- [6-05 FreeRTOS mutex 활용](/blog/embedded/modern-recipes/part6-05-mutex-usage)에서는 잠금 대기 실패와 장치 전송 실패를 구분합니다.
- [성능 엔지니어링의 스핀락 분석](/blog/embedded/performance-engineering/part4-04-spinlock)은 처리량을 잠금이 일한 비율로 바꿔 읽고, 순서를 지키는 잠금이 무너지는 까닭을 모델로 보여 줍니다.
- [mutex 성능 분석](/blog/embedded/performance-engineering/part4-05-mutex)에서는 Linux 스레드 세 개로 우선순위 상속 전후의 대기 시간을 측정합니다.
