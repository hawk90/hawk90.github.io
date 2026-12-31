---
title: "PREEMPT_RT Linux — Mainline 6.12·Xenomai 4·EVL"
slug: "embedded/rtos/practical-internals/part5-07-preempt-rt-linux"
date: 2026-05-08T09:52:00
description: "가장 급한 스레드가 준비됐는데도 못 도는 동안 CPU는 무엇을 할까요? 일반 커널과 PREEMPT_RT에서 아홉 가지 구간을 시험해 바뀌는 것과 남는 것을 가르고, 드라이버 점검표와 EVL·AMP·RTOS 선택 순서로 잇습니다."
series: "Practical RTOS Internals"
seriesOrder: 52
tags: [preempt-rt, linux, xenomai, evl, real-time-linux]
topics: ["embedded", "embedded/rtos"]
---

## 한 줄 요약

> **PREEMPT_RT는 "지금은 CPU를 못 내준다"는 구간을 줄입니다.** 인터럽트 핸들러와 `spin_lock()` 구간은 급한 스레드가 빼앗을 수 있게 되고, `raw_spin_lock()`, `preempt_disable()`, `local_irq_disable()` 구간은 그대로 남습니다. 그래서 RT 커널의 최악 지연은 남은 구간 가운데 가장 긴 것이 좌우합니다.

RTOS에서 가장 높은 우선순위의 태스크는 준비되면 거의 바로 돕니다. 못 도는 때는 ISR이 실행 중이거나 누군가 critical section에 있을 때뿐이고, 그 구간은 대개 내가 쓴 코드라 길이도 압니다. Linux에서는 이야기가 다릅니다. 모터 제어 스레드에 `SCHED_FIFO` 우선순위 80을 줘도 디스크나 네트워크 드라이버가 CPU를 쥐고 놓지 않으면 기다려야 합니다. 그 코드는 내가 쓰지 않았고, 수천만 줄 가운데 어디인지도 모릅니다.

이 글의 질문은 하나입니다. **가장 급한 스레드가 준비됐는데도 못 도는 동안 CPU는 무엇을 하고 있을까요? PREEMPT_RT는 그중 무엇을 빼앗을 수 있게 바꾸고, 무엇을 그대로 둘까요?** 작은 커널 모듈로 CPU를 일부러 붙잡아 두고, 같은 버전의 일반 커널과 RT 커널에서 급한 스레드가 끼어드는지 봅니다. 답을 알면 드라이버에서 고칠 곳과, RT 커널로도 모자랄 때 갈 곳이 정해집니다.

FreeRTOS 같은 RTOS로 태스크와 ISR을 써 봤다면 읽을 수 있습니다. Linux 커널 모듈을 짜 본 적은 없어도 됩니다.

## 급한 스레드가 기다리는 두 가지 이유

스레드를 깨우는 것은 대개 인터럽트입니다. 타이머가 만료되거나 센서가 신호를 보내면 인터럽트가 들어오고, 핸들러가 급한 스레드를 깨우고, 스케줄러가 CPU를 넘깁니다. 이 길은 두 곳에서 막힙니다.

1. **인터럽트가 못 들어옵니다.** 실행 중인 코드가 인터럽트를 꺼 두면 타이머가 만료돼도 CPU는 모릅니다.
2. **인터럽트는 들어왔지만 스레드를 바꿀 수 없습니다.** 핸들러가 급한 스레드를 깨웠어도, 실행 중인 코드가 선점(preemption)을 막아 두었으면 그 코드가 끝날 때까지 기다립니다.

아래 그림은 우선순위가 낮은 스레드가 5 ms 동안 CPU를 쥐고 있고, 1 ms 뒤에 타이머가 급한 스레드를 깨우는 상황입니다. 네 줄의 차이는 낮은 스레드가 CPU를 어떤 방법으로 쥐고 있느냐뿐입니다.

![5 ms 동안 CPU를 쥔 낮은 스레드와 1 ms에 깨어난 급한 스레드. 일반 커널의 spin_lock과 RT 커널의 raw_spin_lock 구간에서는 5 ms까지 기다리고, RT 커널의 spin_lock 구간에서는 바로 실행된다. local_irq_disable 구간에서는 타이머 인터럽트도 5 ms에야 처리된다](/images/blog/rtos/diagrams/part5-07-who-holds-cpu.svg)

## 시험 방법

그림의 상황을 모듈 `rtlab.ko`로 만듭니다. CPU 2에 고정한 우선순위 10 스레드 `low`가 여러 방법으로 CPU를 쥔 채 5 ms를 보냅니다. 핵심은 이 함수입니다.

```c
/* Runs inside each region: 5 ms of work, the wake-up comes after 1 ms. */
static void body(void)
{
	irqs_off = irqs_disabled();
	/* ... */
	WRITE_ONCE(inside, true);
	hrtimer_start(&timer, ms_to_ktime(1), HRTIMER_MODE_REL_PINNED_HARD);
	burn(5);
	WRITE_ONCE(inside, false);
}
```

타이머 핸들러는 같은 CPU에 고정한 우선순위 80 스레드 `urgent`를 깨웁니다. 핸들러와 `urgent`는 저마다 자기가 실행될 때 `inside`가 참인지 기록합니다. 참이면 구간 도중에(`during`), 거짓이면 구간이 끝난 뒤에(`after`) 실행된 것입니다. 시간의 길이가 아니라 **순서**를 보므로, 가상 머신(VM)이 느리거나 흔들려도 결과가 바뀌지 않습니다.

"일반 커널"도 한 가지가 아닙니다. 커널을 빌드할 때 고르는 선점 모델이 여럿이고, 여기서는 세 가지를 비교합니다.

| 선점 모델 | 커널 코드를 실행하는 중에 빼앗을 수 있나 | 이 글에서 쓴 커널 |
| --- | --- | --- |
| `PREEMPT_VOLUNTARY` | 커널 코드가 스스로 양보하는 지점에서만 | Debian 13의 `linux-image-arm64` |
| `PREEMPT` | critical section 밖이면 어디서나 | Debian 13 소스를 `PREEMPT`로 바꿔 빌드 |
| `PREEMPT_RT` | critical section 안에서도 대부분 | Debian 13의 `linux-image-rt-arm64` |

버전은 모두 6.12.122입니다. Debian의 RT 커널에는 RT 패치가 더 들어 있으므로, `PREEMPT` 커널과 같은 소스에서 선점 모델만 바꾼 RT 커널도 빌드해 같은 표가 나오는지 확인했습니다. `PREEMPT`를 끼워 넣은 까닭은 원인을 가르기 위해서입니다. Debian의 두 커널만 비교하면 달라진 것이 `PREEMPT` 덕분인지 PREEMPT_RT 덕분인지 알 수 없습니다. 어느 모델이든 사용자 공간의 코드는 언제나 빼앗을 수 있습니다. 문제는 시스템 콜이나 드라이버처럼 커널 안에 있을 때입니다.

모듈은 QEMU의 arm64 `virt` 보드에 설치한 Debian 13에서 빌드했습니다. 전체 코드와 명령은 [글 끝](#직접-돌려-보기)에 있습니다.

## 결과: 여섯 줄이 바뀌고 세 줄은 남는다

`/proc/rtlab/preempt`를 읽으면 모듈이 아홉 가지 구간을 차례로 시험합니다. 처음 보는 이름은 이 정도만 알고 읽으면 됩니다.

- **softirq**는 드라이버가 인터럽트 핸들러에서 미뤄 둔 일을 커널이 이어서 처리하는 단계이고, tasklet은 그 일을 맡기는 방법 하나입니다. `local_bh_disable()`은 자기 CPU에서 softirq가 끼어들지 못하게 합니다.
- **`raw_spin_lock()`** 은 RT 커널에서도 예전 방식대로 도는 spinlock입니다.

RT 커널의 출력입니다. 인터럽트 번호는 VM 구성마다 다릅니다.

```text
region               runs in         irqs off  timer irq  urgent thread
plain kernel code    low             no        during     during
spin_lock            low             no        during     during
spin_lock_irqsave    low             no        during     during
local_bh_disable     low             no        during     during
softirq (tasklet)    low             no        during     during
device IRQ handler   irq/58-rtlab    no        during     during
preempt_disable      low             no        during     after
raw_spin_lock        low             no        during     after
local_irq_disable    low             yes       after      after
```

세 커널의 마지막 열, 곧 급한 스레드가 구간 도중에 CPU를 받았는지를 나란히 놓으면 이렇습니다. 커널마다 40번 넘게 돌렸고 매번 같았습니다.

| CPU를 쥔 코드 | `VOLUNTARY` | `PREEMPT` | `PREEMPT_RT` |
| --- | --- | --- | --- |
| 평범한 커널 코드 | 끝난 뒤 | **도중에** | **도중에** |
| `spin_lock()` 구간 | 끝난 뒤 | 끝난 뒤 | **도중에** |
| `spin_lock_irqsave()` 구간 | 끝난 뒤, 인터럽트도 막힘 | 끝난 뒤, 인터럽트도 막힘 | **도중에** |
| `local_bh_disable()` 구간 | 끝난 뒤 | 끝난 뒤 | **도중에** |
| softirq | 끝난 뒤 | 끝난 뒤 | **도중에** |
| 장치 인터럽트 핸들러 | 끝난 뒤, 인터럽트도 막힘 | 끝난 뒤, 인터럽트도 막힘 | **도중에** |
| `preempt_disable()` 구간 | 끝난 뒤 | 끝난 뒤 | 끝난 뒤 |
| `raw_spin_lock()` 구간 | 끝난 뒤 | 끝난 뒤 | 끝난 뒤 |
| `local_irq_disable()` 구간 | 끝난 뒤, 인터럽트도 막힘 | 끝난 뒤, 인터럽트도 막힘 | 끝난 뒤, 인터럽트도 막힘 |

- **첫 줄은 `PREEMPT`만으로 바뀝니다.** lock도 인터럽트도 상관없는 긴 커널 코드가 문제라면 RT 커널이 아니어도 됩니다.
- **다음 다섯 줄은 PREEMPT_RT가 바꿉니다.** lock을 쥔 코드와 인터럽트 처리가 빼앗을 수 있는 코드가 됩니다.
- **마지막 세 줄은 RT 커널에서도 그대로입니다.** 스케줄러와 하드웨어 인터럽트 처리 자체가 이 방법에 기대고 있기 때문입니다.

이 표는 두 스레드를 같은 CPU에 고정한 결과입니다. 급한 스레드가 쉬는 CPU로 옮겨 갈 수 있으면 일반 커널에서도 여러 줄이 '도중에'로 바뀝니다. 제어 스레드는 대개 CPU를 고정하므로 여기서도 고정했습니다.

## 인터럽트 핸들러가 스레드가 된다

표에서 장치 인터럽트 핸들러는 RT 커널에서 `irq/58-rtlab`이라는 스레드로 돌았습니다. RT 커널은 진짜 인터럽트가 들어온 순간에는 이 스레드를 깨우기만 하고, `request_irq()`로 등록한 핸들러는 스레드 안에서 실행합니다. RTOS에서 ISR은 짧게 두고 나머지를 태스크로 넘기는 [deferred processing](/blog/embedded/rtos/practical-internals/part1-05-interrupts-rtos)을 커널이 모든 드라이버에 강제로 적용한 셈입니다.

시험용 모듈만 그런 것은 아닙니다. Debian에 들어 있는 virtio 디스크 드라이버의 핸들러 `vring_interrupt()`를 ftrace로 잡아 보면, 드라이버 소스가 같은데도 부른 쪽이 다릅니다. 첫 줄이 일반 커널, 둘째 줄이 RT 커널입니다.

```text
          <idle>-0       [000] d.h..    23.753952: vring_interrupt <-__handle_irq_event_percpu
 irq/54-virtio1--216     [002] b...2    23.658611: vring_interrupt <-irq_forced_thread_fn
```

일반 커널에서는 쉬고 있던(`<idle>`) CPU에 인터럽트가 끼어들어 하드 IRQ(`h`)로 처리했습니다. RT 커널에서는 `irq/54-virtio1-…` 스레드가 `irq_forced_thread_fn()`을 거쳐 실행했습니다([`manage.c` 1191~1207행](https://github.com/torvalds/linux/blob/v6.12/kernel/irq/manage.c#L1191-L1207)).

일반 커널도 `threadirqs`를 줘서 부팅하면 핸들러가 스레드에서 돕니다. 그래도 핸들러를 부르는 동안 인터럽트를 꺼 두므로([1196~1197행](https://github.com/torvalds/linux/blob/v6.12/kernel/irq/manage.c#L1196-L1197)) 여전히 빼앗을 수 없습니다.

### 우선순위를 내가 정해야 한다

스레드가 됐으니 우선순위가 있습니다. v6.12의 커널은 인터럽트 스레드에 기본으로 `SCHED_FIFO` 50을 줍니다. 급한 스레드와 인터럽트 스레드의 우선순위를 바꿔 가며 장치 인터럽트 핸들러 줄만 다시 봤습니다.

| 급한 스레드 | 인터럽트 스레드 | 급한 스레드가 CPU를 받은 때 |
| ---: | ---: | --- |
| 80 | 50 (기본값) | 핸들러 도중에 |
| 80 | 90 (`chrt -f -p 90 <tid>`) | 핸들러가 끝난 뒤 |
| 40 | 50 (기본값) | 핸들러가 끝난 뒤 |

RT 커널로 바꿨더라도 내 스레드의 우선순위가 50 이하이면 같은 CPU의 장치 인터럽트가 먼저입니다. 반대로 무조건 높이면, 기다리던 데이터를 받아 올 인터럽트 스레드까지 내가 밀어냅니다. 제어 루프가 네트워크 패킷을 기다린다면 그 네트워크 카드(NIC)의 인터럽트 스레드가 먼저 돌아야 합니다. 커널 소스의 주석도 커널은 알맞은 값을 알 수 없으니 관리자가 정해야 한다고 적습니다([`sched_set_fifo()` 주석](https://github.com/torvalds/linux/blob/v6.12/kernel/sched/syscalls.c#L838-L860)). 스레드를 어느 CPU에 둘지는 [IRQ affinity 글](/blog/embedded/modern-recipes/part7-13-irq-affinity)에서 다룹니다.

스레드로 바뀌지 않는 핸들러도 있습니다. 타이머 인터럽트처럼 `IRQF_NO_THREAD`나 `IRQF_PERCPU`로 등록한 것, 그리고 `IRQF_ONESHOT`으로 등록하면서 직접 넣은 첫 단계 핸들러는 RT 커널에서도 하드 IRQ로 돕니다([1368~1373행](https://github.com/torvalds/linux/blob/v6.12/kernel/irq/manage.c#L1368-L1373)). 이런 핸들러가 길면 아무도 빼앗을 수 없습니다.

## `spin_lock()`이 잠들 수 있는 lock이 된다

일반 커널의 `spinlock_t`는 두 가지 일을 합니다. 다른 CPU를 기다리게 하고, 쥐고 있는 동안 자기 CPU의 선점을 끕니다. RT 커널은 `spinlock_t`를 우선순위 상속이 있는 `rt_mutex`로 바꿉니다. lock을 쥐어도 선점이 꺼지지 않고, 기다리는 스레드는 잠들 수 있습니다([`locktypes.rst`](https://github.com/torvalds/linux/blob/v6.12/Documentation/locking/locktypes.rst)).

`spin_lock_irqsave()`도 이름과 달리 RT 커널에서는 인터럽트를 끄지 않습니다. 위 출력의 `irqs off` 열이 `no`입니다. 일반 커널에서 인터럽트를 끄는 이유는 핸들러가 같은 lock을 잡으려다 자기 CPU를 멈추는 일을 막기 위해서인데, RT 커널에서는 핸들러도 스레드라서 잠들어 기다리면 됩니다.

### 빼앗기면 우선순위 역전은?

lock을 쥔 채 CPU를 빼앗기면 [우선순위 역전](/blog/embedded/rtos/practical-internals/part3-04-priority-inversion)이 생길 수 있습니다. 급한 스레드가 lock을 기다리는데, lock을 쥔 낮은 스레드를 상관없는 중간 스레드가 밀어내는 경우입니다. `/proc/rtlab/pi`는 우선순위 10, 40, 80인 스레드 셋을 한 CPU에 모아 이 상황을 만들고, 단계마다 지금 우선순위를 찍습니다. RT 커널의 출력입니다.

```text
spin_lock
  low   prio 10  holds the lock
  high  prio 80  wants the lock
  low   prio 80  still holds it
  low   prio 80  releases it
  high  prio 80  got the lock
  mid   prio 40  runs 5 ms, never touches the lock
semaphore
  low   prio 10  holds the lock
  high  prio 80  wants the lock
  low   prio 10  still holds it
  mid   prio 40  runs 5 ms, never touches the lock
  low   prio 10  releases it
  high  prio 80  got the lock
```

`spin_lock`에서는 `high`가 기다리기 시작하자 `low`의 우선순위가 10에서 80으로 올라갔고, `mid`는 `high`가 끝난 뒤에야 돌았습니다. [mutex의 우선순위 상속](/blog/embedded/rtos/practical-internals/part3-05-priority-inheritance)과 같은 동작입니다.

semaphore에서는 `low`가 10에 머물렀고 `mid`가 5 ms를 먼저 썼습니다. 커널 semaphore에는 주인이 없어서 누구의 우선순위를 올려야 할지 알 수 없습니다. **lock으로 쓰는 semaphore는 mutex로 바꿉니다.** 이 역전은 `PREEMPT` 커널에서도 똑같이 나왔습니다. `VOLUNTARY` 커널에서는 `low`가 커널 안에서 선점되지 않아 이 시험으로는 보이지 않습니다.

상속은 기다리는 시간을 없애지 않습니다. `high`는 `low`가 lock을 놓을 때까지 기다립니다. 급한 스레드가 쓰는 lock이라면 그 lock을 잡는 코드가 모두 짧아야 합니다.

## softirq도 빼앗을 수 있다

드라이버는 급하지 않은 일을 softirq로 미룹니다. 네트워크 수신과 tasklet이 여기서 돕니다. 일반 커널에서는 softirq를 처리하는 동안 스레드가 CPU를 받지 못하지만, RT 커널에서는 softirq가 스레드 문맥에서 돌아 급한 스레드가 끼어듭니다. `local_bh_disable()`도 선점을 끄지 않습니다.

예외는 급한 스레드가 softirq를 쓸 때입니다. v6.12의 RT 커널은 CPU마다 lock 하나로 softirq 구간들을 줄 세웁니다([`softirq.c` 120~126행](https://github.com/torvalds/linux/blob/v6.12/kernel/softirq.c#L120-L126)). 그래서 급한 스레드가 네트워크로 데이터를 보내는 것처럼 `local_bh_disable()`을 거치는 일을 하면, 같은 CPU에서 먼저 돌던 다른 softirq를 기다릴 수 있습니다. 이 lock은 v6.18부터 기본으로 쓰지 않습니다.

## 그대로 남는 것: 진짜로 끄는 구간

`raw_spinlock_t`는 RT 커널에서도 옛 `spinlock_t`처럼 동작합니다. 스케줄러와 인터럽트 컨트롤러처럼 잠들 수 없는 코드에 필요하기 때문입니다. `preempt_disable()`과 `local_irq_disable()`도 이름 그대로 동작합니다. 우선순위 상속은 이런 구간을 앞당기지 못합니다. 이미 CPU에서 돌고 있고 빼앗을 수 없을 뿐이라, 우선순위를 올려도 바뀔 것이 없습니다.

그래서 `raw_spinlock_t`는 경고를 없애는 도구가 아닙니다. 경고가 난다고 `spinlock_t`를 `raw_spinlock_t`로 바꾸면, 경고는 사라지지만 급한 스레드가 기다릴 구간이 하나 늘어납니다.

### 진짜로 끈 구간에서 잠들면

RT 커널에서 `spin_lock()`은 잠들 수 있는 함수입니다. 그래서 일반 커널에서 괜찮던 코드가 틀린 코드가 됩니다. `raw_spin_lock()`을 쥔 채 `spin_lock()`이나 `kmalloc(GFP_ATOMIC)`을 부르는 경우입니다. `kmalloc()`도 안에서 잠들 수 있는 lock을 잡습니다.

위험한 점은 **평소에는 조용하다**는 것입니다. Debian의 RT 커널에서 둘을 실행하면 아무 메시지도 없습니다. lock이 비어 있으면 잠들 일이 없기 때문입니다. 다른 CPU가 그 `spin_lock`을 쥐고 있을 때 실행하면 이렇게 됩니다. 앞의 시각은 뺐습니다.

```text
rtlab: raw_spin_lock, then contended
BUG: scheduling while atomic: bash/598/0x00000002
...
 schedule_rtlock+0x28/0x50
 rtlock_slowlock_locked+0x30c/0xdd0
 rt_spin_lock+0xd0/0x130
 nest_write+0x1c0/0x1d8 [rtlab]
...
Kernel panic - not syncing: Aiee, killing interrupt handler!
```

lock을 기다리는 일 자체는 끝납니다. 하지만 잠들면 안 되는 곳에서 잠드는 동안 커널이 세던 선점 카운트가 어긋납니다. 그 뒤 평범한 page fault 하나를 처리하지 못해 panic하는 경우가 대부분이었습니다. 검사 옵션을 켠 RT 커널에서는 panic 메시지도 없이 멈춘 실행이 있었습니다.

시험실에서 조용하다가 제품에서 lock이 겹친 날 커널이 멈추는 버그입니다. 우연을 기다리지 않으려면 검사 옵션을 켠 커널에서 한 번 돌립니다. `PROVE_LOCKING`은 lock을 잡는 순서와 문맥을, `DEBUG_ATOMIC_SLEEP`은 잠들면 안 되는 곳에서 잠들 수 있는 함수를 부르는지 검사합니다.

| `raw_spin_lock()` 안에서 부른 것 | `PREEMPT` + 검사 옵션 | Debian RT | RT + 검사 옵션 |
| --- | --- | --- | --- |
| `spin_lock()` | `Invalid wait context` | 겹칠 때만 `scheduling while atomic`, 이어서 대개 panic | `Invalid wait context`, `sleeping function called from invalid context` |
| `kmalloc(GFP_ATOMIC)` | 메시지 없음 | 메시지 없음 | `Invalid wait context`, `sleeping function called from invalid context` |

lock이 겹치지 않아도 첫 실행에 잡힙니다. `spin_lock()`은 RT가 아닌 커널에서도 `PROVE_RAW_LOCK_NESTING`을 켜면 나오므로 지금 쓰는 커널에서 먼저 찾을 수 있습니다. `kmalloc()`은 RT로 빌드한 커널에서만 나왔습니다. 두 커널에서 모두 돌려야 합니다.

## 앱에서 같은 일이 생기는 곳

커널이 길을 비켜 줘도 앱이 스스로 막을 수 있습니다.

**pthread mutex는 기본이 상속 없음입니다.** RT 커널이라고 앱의 mutex까지 바뀌지는 않습니다. 앞의 역전 상황을 사용자 공간의 `pi-app.c`로 옮기면 기본 mutex에서는 `mid`가 먼저 돌고, `PTHREAD_PRIO_INHERIT`를 켠 mutex에서는 `low`와 `high`가 끝난 뒤에 돕니다. 일반 커널과 RT 커널의 결과가 같았습니다.

```text
default mutex
  low  holds the mutex
  high waits for the mutex
  mid  runs, never touches the mutex
  low  releases the mutex
  high got the mutex
PTHREAD_PRIO_INHERIT
  low  holds the mutex
  high waits for the mutex
  low  releases the mutex
  high got the mutex
  mid  runs, never touches the mutex
```

```c
pthread_mutexattr_init(&ma);
pthread_mutexattr_setprotocol(&ma, PTHREAD_PRIO_INHERIT);
pthread_mutex_init(&lock, &ma);
```

**쉬지 않는 루프는 CPU를 다 받지 못합니다.** RTOS에서는 가장 높은 우선순위의 태스크가 쉬지 않으면 나머지가 굶습니다. v6.12의 Linux는 굶는 일반 스레드를 위해 CPU마다 1초에 50 ms를 떼어 둡니다([`deadline.c` 1637~1638행](https://github.com/torvalds/linux/blob/v6.12/kernel/sched/deadline.c#L1637-L1638)). 우선순위 80 스레드와 일반 스레드를 한 CPU에서 쉬지 않고 3초 돌리면 대략 95%와 5%로 나뉘었고, 이 몫(`/sys/kernel/debug/sched/fair_server/cpu2/runtime`)을 0으로 바꾸면 100%와 0%가 됐습니다. 옛 글에 나오는 `sched_rt_runtime_us=-1`로는 v6.12에서 이 몫이 없어지지 않습니다. 급한 스레드가 폴링만 하는 구조라면 1초에 한 번 최대 50 ms가 비는 셈입니다. 몫을 0으로 두면 커널의 뒷일까지 굶을 수 있으니, 루프마다 다음 주기까지 자는 구조로 고칩니다.

메모리도 있습니다. 처음 건드리는 페이지는 page fault를 일으켜 커널로 들어갑니다. 주기를 시작하기 전에 `mlockall(MCL_CURRENT | MCL_FUTURE)`을 부르면 이미 매핑한 메모리는 모두 잠깁니다. 앞으로 자랄 스택은 남으므로, 가장 깊은 호출에 필요한 만큼을 큰 지역 배열에 써서 미리 건드려 둡니다. `mlockall()`과 우선순위 설정은 [리눅스 실시간 산업 통신](/blog/embedded/protocols/industrial-ethernet/chapter11-linux-realtime)에 이어집니다.

## 실물에서 얼마나 늦는지 재기

앞의 결과 표는 "빼앗을 수 있는가"를 알려 주지만 "얼마나 늦는가"는 알려 주지 않습니다. 남은 구간의 길이는 보드, 드라이버, 부하마다 다르므로 제품과 같은 보드와 커널에서 잽니다.

**1. 얼마나 늦는지 봅니다.** `cyclictest`는 정한 시각에 깨어나려다 실제로 늦은 시간을 기록합니다. 네트워크, 저장 장치, 화면처럼 제품이 실제로 쓰는 장치에 부하를 건 채 오래 돌립니다.

```bash
cyclictest --smp --mlockall --priority=80 --interval=1000 \
    --duration=12h --histogram=400 --histfile=hist.txt --quiet
```

`--smp`는 CPU마다 스레드를 하나씩 띄우고, `--interval`은 깨우는 간격을 µs로 정하며, `--histogram=400`은 400 µs까지의 지연을 히스토그램으로 남깁니다. 평균이 아니라 최댓값과, 400 µs를 넘어 히스토그램 밖으로 나간 횟수(`Histogram Overflows`)를 봅니다. `cyclictest`는 재는 동안 CPU가 깊은 절전 상태로 들어가지 않게 막으므로, 제품도 같은 설정이 아니면 실제가 더 나쁠 수 있습니다. 또 `cyclictest`가 재는 것은 깨어나는 시각까지입니다. 그 뒤에 앱이 계산하고 출력하는 시간은 따로 잽니다. 리눅스 실시간 산업 통신에 [출력을 읽는 예](/blog/embedded/protocols/industrial-ethernet/chapter11-linux-realtime#cyclictest-vm에서-돌려-본-것)와 [CPU를 격리하는 방법](/blog/embedded/protocols/industrial-ethernet/chapter11-linux-realtime#cpuirq-배치)이 있습니다.

**2. 누가 막았는지 찾습니다.** 한계를 넘었다면 커널의 timerlat 추적기를 쓰는 `rtla`로 원인을 봅니다. `-T`에 허용할 지연을 µs로 주면, 넘는 순간 멈추고 이유를 나눠 보여 줍니다. 이 추적기는 `CONFIG_TIMERLAT_TRACER`를 켠 커널에만 있습니다. Debian에서는 RT 커널에 켜져 있고 일반 커널에는 꺼져 있습니다. 아래는 `rtlab`을 반복해서 돌리며 4 ms를 넘을 때 잡은 출력입니다.

```text
## CPU 2 hit stop tracing, analyzing it ##
  IRQ handler delay:                                         0.00 us (0.00 %)
  IRQ latency:                                               1.13 us
  Timerlat IRQ duration:                                     5.62 us (0.13 %)
  Blocking thread:                                        4247.12 us (99.47 %)
                             low:1007                     4247.12 us
  IRQ interference                                           9.29 us (0.22 %)
...
```

4247 µs는 모듈이 일부러 만든 값이라 크기는 볼 필요가 없습니다. 읽을 것은 어느 줄이 큰가입니다. 인터럽트는 제때 들어왔고(`IRQ latency`), 깨어난 스레드가 `low`를 기다렸습니다(`Blocking thread`). 앞에서 나눈 두 이유가 그대로 줄로 나뉘어 있습니다. VM에서 따라 할 때 `low` 대신 `swapper`가 나오고 `IRQ latency`가 크면, 호스트가 바빠서 가상 CPU가 늦게 돈 경우입니다. 호스트가 한가할 때 다시 돌립니다.

| 큰 줄 | 뜻 | 찾을 곳 |
| --- | --- | --- |
| `IRQ latency` | 인터럽트가 늦게 들어옴 | `local_irq_disable()`, `raw_spin_lock_irqsave()` 구간, 절전 상태에서 깨는 시간, 펌웨어 |
| `Blocking thread` | 인터럽트는 왔지만 스레드를 못 바꿈 | 이름이 나온 스레드의 `raw_spin_lock()`, `preempt_disable()` 구간 |
| `IRQ interference`, `Thread interference` | 다른 인터럽트나 더 높은 스레드가 먼저 돎 | 우선순위와 CPU 배치 |

`-s`로 지연 한계를 주면(`-T` 이하의 값) 인터럽트가 들어온 순간의 호출 스택도 남아 함수 이름까지 좁힐 수 있습니다([timerlat 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/trace/timerlat-tracer.rst)).

**3. Linux 밖의 원인을 가릅니다.** x86의 SMI(System Management Interrupt)처럼 펌웨어가 CPU를 가져가면 커널은 그 사실조차 모릅니다. 커널 설정을 아무리 바꿔도 줄지 않으므로, `rtla hwnoise`나 [hwlat 추적기](https://github.com/torvalds/linux/blob/v6.12/Documentation/trace/hwlat_detector.rst)로 먼저 확인합니다. 둘 다 인터럽트를 끈 채 CPU를 붙잡고 재므로 제어가 도는 동안에는 돌리지 않습니다.

오래 재서 얻은 최댓값은 **지금까지 본 최악**이지 보장된 한계가 아닙니다. 가장 긴 구간이 마침 그때 겹치지 않았을 수 있습니다. 이 차이는 [WCET와 관측한 최댓값](/blog/embedded/performance-engineering/part1-05-realtime)에서 설명합니다.

## 6.12 이후에 바뀐 것

PREEMPT_RT는 v6.12부터 별도 패치 없이 mainline에서 켤 수 있습니다. v6.11까지는 이 옵션을 고를 수 있는 아키텍처가 없었습니다. 그 뒤의 변화 가운데 이 글의 결과 표와 관계있는 것만 적습니다.

| 버전 | 바뀐 것 | 무엇을 뜻하나 |
| --- | --- | --- |
| v6.12 | x86, arm64, riscv에서 `PREEMPT_RT` 지원 | 32비트 Arm 보드는 v6.12의 mainline만으로는 안 됨 |
| v6.13 | loongarch 지원 추가. `PREEMPT_LAZY` 등장(arm64는 v6.16부터) | 일반 스레드끼리의 선점만 늦춤. `SCHED_FIFO` 스레드는 전처럼 바로 빼앗음 |
| v6.18 | softirq를 줄 세우던 CPU별 lock이 기본에서 빠짐 | `local_bh_disable()`로 CPU별 데이터를 지키던 드라이버는 고쳐야 함 |
| v7.0 | `PREEMPT_LAZY`를 지원하는 아키텍처(x86, arm64 등)에서 `PREEMPT_VOLUNTARY`와 `PREEMPT_NONE`을 고를 수 없음 | 결과 표의 `VOLUNTARY` 열은 이런 칩의 새 커널에는 없음. RT와 비교할 상대는 `PREEMPT`나 `PREEMPT_LAZY` |
| v7.1 | 32비트 Arm 지원 추가 | Cortex-A7 같은 칩도 mainline으로 가능 |

`PREEMPT_LAZY`는 RT와 헷갈리기 쉽습니다. `PREEMPT`처럼 빼앗을 수 있는 커널이되 일반 스레드끼리는 덜 서두르는 모델입니다. `spin_lock()` 구간은 여전히 빼앗을 수 없으므로 PREEMPT_RT를 대신하지 않습니다.

지금 도는 커널이 RT인지는 `uname -v`에 `PREEMPT_RT`가 있는지로 확인합니다. `/sys/kernel/realtime` 파일은 mainline 소스에 없고 Debian의 RT 커널처럼 따로 넣은 커널에만 있어서, 직접 빌드한 커널에서는 파일이 없다고 RT가 아닌 것이 아닙니다. Yocto나 Buildroot로 이미지를 만들 때는 조각 설정 파일이 아니라 빌드가 끝난 `.config`에서 `CONFIG_PREEMPT_RT=y`를 확인합니다. Buildroot에서는 의존하는 옵션이 빠지면 조각에 적은 값이 말없이 사라집니다.

## 남은 구간도 견딜 수 없다면: EVL

RT 커널에서 남은 세 줄은 커널 어디에나 있을 수 있고, 그중 가장 긴 것이 최악 지연에 더해집니다. 다 줄일 수 없다면 급한 일을 Linux 스케줄러 밖으로 꺼내는 방법이 있습니다. Xenomai 4의 EVL 코어가 그렇게 합니다.

![인터럽트가 먼저 out-of-band 쪽 EVL 코어로 가고 나중에 in-band 쪽 Linux 커널로 간다. EVL에 붙은 스레드가 Linux 시스템 콜을 부르면 in-band로 내려가 지연 보장이 없어지고, EVL 서비스를 부르면 다시 올라온다](/images/blog/rtos/diagrams/part5-07-evl-stages.svg)

EVL은 Linux 커널에 Dovetail이라는 패치를 더해 실행 단계를 둘로 나눕니다. 평범한 Linux는 모두 in-band 단계에서, 급한 일은 out-of-band 단계에서 작은 EVL 코어가 스케줄합니다. in-band 쪽의 `local_irq_disable()`은 **인터럽트를 껐다고 표시만** 합니다. CPU는 인터럽트를 계속 받아 out-of-band 쪽에 먼저 넘기고, in-band 쪽에는 나중에 전달합니다. 그래서 Linux 드라이버가 인터럽트를 오래 끄거나 `raw_spin_lock()`을 오래 쥐어도 EVL 스레드는 끼어들 수 있습니다([Xenomai 4 문서, "Xenomai 4 or PREEMPT_RT?"](https://v4.xenomai.org/overview/evl-or-preempt-rt/)). 예외는 두 단계가 함께 쓰는 [hard spinlock](https://v4.xenomai.org/dovetail/kernel-api/locking/) 구간입니다. 이때는 CPU의 인터럽트를 실제로 끄므로, 문서도 구간을 짧게 두라고 합니다.

대신 지킬 것이 있습니다.

- **급한 구간에서 Linux 시스템 콜을 부르지 않습니다.** 부르는 순간 스레드가 in-band로 내려가 지연 보장을 잃습니다. `printf()`나 `malloc()`처럼 안에서 시스템 콜을 부를 수 있는 함수도 마찬가지입니다. `evl_set_thread_mode()`로 `EVL_T_WOSS`를 켜면 이렇게 내려간 스레드에 알림이 갑니다. `SIGDEBUG` 신호로 받으려면 핸들러를 먼저 등록합니다. 핸들러가 없으면 프로세스가 종료됩니다([스레드 문서](https://v4.xenomai.org/api/evl/thread/)).
- **드라이버가 따로 필요합니다.** 평범한 드라이버는 in-band에서 돕니다. 급한 구간에서 SPI나 네트워크를 쓰려면 out-of-band 동작을 지원하는 드라이버가 있거나 직접 고쳐야 합니다.
- **패치한 커널을 따라가야 합니다.** 2026년 12월 기준으로 v7.3, v6.18, v6.12용이 있고, 셋 다 [kernel.org의 장기 지원판](https://www.kernel.org/category/releases.html)입니다. SoC 업체가 준 커널에 옮기는 일은 내 몫입니다.

Linux와 공유하는 캐시와 메모리 버스까지 나뉘지는 않으므로 EVL도 실물에서 재야 합니다.

## 드라이버와 앱을 RT 커널로 옮기기 전에

위 결과를 점검 순서로 바꾸면 이렇습니다. 커널을 멈추거나 값을 깨뜨리는 것부터, 늦게 만드는 것 순서입니다.

| 확인할 것 | RT 커널에서 생기는 일 | 고치는 방법 |
| --- | --- | --- |
| `raw_spin_lock()`, `preempt_disable()`, `local_irq_disable()` 안에서 `spin_lock()`, `kmalloc()`, `kfree()`를 부르나 | lock이 겹치면 커널이 멈출 수 있음 | 할당과 해제를 구간 밖으로 옮김. `local_irq_disable()`과 `spin_lock()`을 따로 쓴 곳은 `spin_lock_irqsave()` 하나로 |
| `spin_lock()`이 선점을 막아 줄 것이라 믿고 CPU별 데이터를 만지나 | 도중에 다른 스레드가 끼어들어 값이 깨짐 | `local_lock_t` |
| `local_bh_disable()`만으로 CPU별 데이터를 지키나 | v6.18부터는 다른 스레드의 softirq 구간이 끼어들어 값이 깨질 수 있음 | `local_lock_nested_bh()` |
| `IRQF_NO_THREAD` 핸들러나 `IRQF_ONESHOT`의 첫 단계 핸들러에서 `spin_lock()`을 잡나 | 하드 IRQ에서 잠들 수 있음 | 스레드 핸들러로 옮김. 하드 IRQ에 꼭 남아야 하는 짧은 구간만 `raw_spinlock_t` |
| 검사 옵션을 켠 커널 둘(`PREEMPT`, `PREEMPT_RT`)에서 드라이버의 모든 경로를 돌렸나 | 평소에는 조용함 | `PROVE_LOCKING`, `PROVE_RAW_LOCK_NESTING`, `DEBUG_ATOMIC_SLEEP`을 켜고 시험. 제품 커널에서는 끔 |
| hrtimer 콜백이 제때 돌아야 하나 | 기본값이 하드 IRQ에서 softirq로 바뀌어 늦어질 수 있음 | `HRTIMER_MODE_*_HARD`로 만들고 콜백을 짧게. 그 안에서 `spin_lock()` 금지 |
| semaphore를 lock으로 쓰나 | 우선순위 상속 없음 | `struct mutex` |
| 하드 IRQ와 `raw_spin_lock()` 구간에서 장치를 폴링하며 기다리나 | 그 시간이 그대로 최악 지연에 더해짐 | 기다림을 스레드로 옮김 |
| 앱의 mutex에 `PTHREAD_PRIO_INHERIT`가 있나 | 커널을 바꿔도 역전이 남음 | 급한 스레드가 쓰는 mutex에 모두 설정 |
| 급한 스레드와 인터럽트 스레드의 우선순위를 정했나 | 인터럽트 스레드는 v6.12에서 기본이 모두 50 | 기다리는 장치는 위, 나머지는 아래 |
| 급한 루프가 주기마다 자고, 메모리를 미리 잡았나 | 1초에 50 ms를 잃거나 page fault로 늦음 | 절대 시각으로 자기, `mlockall()` |

hrtimer와 CPU별 데이터 두 항목의 근거는 커널 문서 [How realtime kernels differ](https://github.com/torvalds/linux/blob/v7.4/Documentation/core-api/real-time/differences.rst)입니다. 새 드라이버라면 이 문서부터 읽습니다.

## RTOS, PREEMPT_RT, EVL, AMP 가운데 고르기

네 가지는 "급한 일을 막을 수 있는 코드가 얼마나 되는가"로 줄을 세울 수 있습니다. 적을수록 최악을 따지기 쉽고, 그만큼 Linux에서 가져다 쓸 것이 줄어듭니다.

| | 급한 일을 막을 수 있는 코드 | 얻는 것 | 치르는 값 | 맞는 경우 |
| --- | --- | --- | --- | --- |
| PREEMPT_RT | Linux 전체의 남은 구간 | 드라이버와 POSIX 코드를 그대로 씀 | 보드마다 재고 막는 코드를 찾아 고침 | 여유가 측정한 최댓값보다 넉넉하고 Linux 기능이 많이 필요할 때 |
| EVL | 주로 EVL 코어와 out-of-band 코드 | 한 CPU에서 Linux와 함께 쓰면서 Linux의 lock을 피함 | 커널 패치 유지, 전용 API와 드라이버 | PREEMPT_RT로 재 보니 모자라고, 급한 I/O가 적고 분명할 때 |
| AMP | 다른 core에서 도는 RTOS와 내 코드. 버스와 메모리는 공유 | Linux가 멈춰도 제어가 이어지게 설계할 수 있음 | 펌웨어 둘과 core 사이 통신 | SoC에 Cortex-M이나 R core가 있고, 제어를 Linux의 장애와 떼어 놓아야 할 때 |
| RTOS만 | 내 코드와 커널의 critical section | 막는 구간을 다 읽고 셀 수 있음 | 네트워크, 파일, UI를 직접 구성 | Linux 기능이 필요 없을 때 |

순서로는 이렇게 정합니다.

1. Linux가 주는 기능이 필요 없으면 RTOS입니다. [RTOS 선택 가이드](/blog/embedded/rtos/practical-internals/part5-05-selection-guide)로 갑니다.
2. Linux가 멈추거나 재부팅하는 동안에도 제어가 이어져야 하면 AMP나 별도의 MCU입니다. PREEMPT_RT와 EVL은 Linux 커널이 죽으면 함께 멈춥니다. 구성은 [AMP와 OpenAMP](/blog/embedded/rtos/practical-internals/part4-12-amp-openamp)에 있습니다.
3. 둘 다 아니면 **PREEMPT_RT부터 재 봅니다.** 코드를 가장 적게 바꾸고, 결과가 나쁘면 `rtla`가 누구 때문인지 알려 줍니다.
4. 막는 코드를 고치고 CPU를 나눠도 모자랄 때 EVL이나 AMP로 갑니다. SoC에 남는 작은 core가 있으면 AMP를, 없거나 Linux와 데이터를 촘촘히 주고받아야 하면 EVL을 먼저 봅니다.

늦으면 사람이 다치는 기능이라면 네 방법 가운데 무엇을 골라도 측정만으로는 모자랍니다. 제품에 적용되는 안전 규격이 무엇을 증거로 요구하는지부터 확인합니다.

## 직접 돌려 보기

QEMU 11.2의 arm64 `virt` 보드(UEFI 부팅, CPU 4개, 메모리 2 GB)와 Debian 13에서 돌렸습니다. **모듈이 CPU를 일부러 멈추고 마지막 시험은 커널을 panic시키므로, 지워도 되는 VM에서만 실행합니다.** 모듈이 이 보드에서 비어 있는 인터럽트 번호 232를 쓰기 때문에 다른 보드나 x86에서는 그대로 올라가지 않습니다. 스레드를 CPU 2에 고정하므로 CPU는 3개 이상이어야 합니다. 저장하지 않은 데이터가 있는 장비나 실물 제어기에서는 `insmod`도 하지 않습니다.

먼저 커널과 도구를 설치하고 모듈을 빌드합니다. 아래 파일들은 한 폴더에 둡니다.

```bash
apt-get install -y build-essential linux-image-rt-arm64 linux-headers-rt-arm64 \
    linux-headers-arm64 rtla rt-tests
make                                  # for the kernel that is running now
insmod rtlab.ko
cat /proc/rtlab/preempt /proc/rtlab/pi
bash trace-irq.sh
gcc -O2 -o pi-app pi-app.c && ./pi-app
gcc -O2 -o hog hog.c && ./hog
echo 0 > /sys/kernel/debug/sched/fair_server/cpu2/runtime         # no share for normal threads
./hog
echo 50000000 > /sys/kernel/debug/sched/fair_server/cpu2/runtime  # back to 50 ms
```

`runtime`을 바꿀 때 v6.12 커널은 `WARNING`과 `system may crash due to starvation`을 출력하기도 합니다. 시험은 끝까지 돌지만, 이것도 버릴 수 있는 VM에서만 하는 이유입니다.

부팅할 때 GRUB의 "Advanced options"에서 커널을 바꾸고 `make`부터 다시 합니다. `PREEMPT` 커널과 검사 옵션을 켠 커널은 `bash build-lab.sh preempt`와 `bash build-lab.sh rt`로 만듭니다. 하나에 7분쯤 걸렸고(CPU 4개, `-j4`), 둘을 합해 디스크를 2.4 GB쯤 썼습니다. 이 스크립트는 그 커널용 모듈을 `rtlab-preempt.ko`, `rtlab-rt.ko`로 남기므로, `make`를 건너뛰고 부팅한 커널에 맞는 파일을 `insmod`합니다.

RT 커널에서만 하는 시험은 다음과 같습니다.

```bash
chrt -f -p 90 "$(pgrep 'irq/.*rtlab')"                  # raise the IRQ thread
cat /proc/rtlab/preempt
chrt -f -p 50 "$(pgrep 'irq/.*rtlab')"
echo 40 > /sys/module/rtlab/parameters/urgent_prio      # lower the urgent thread
cat /proc/rtlab/preempt
echo 80 > /sys/module/rtlab/parameters/urgent_prio
bash who-blocks.sh
echo kmalloc > /proc/rtlab/nest; echo spin_lock > /proc/rtlab/nest; dmesg | tail
```

`PROVE_LOCKING`이 켜는 lock 검사기(lockdep)는 첫 문제를 보고한 뒤 꺼지므로, 검사 옵션을 켠 커널에서는 `kmalloc`과 `spin_lock`을 따로 부팅해서 실행합니다. 맨 마지막에 콘솔 화면을 보면서 lock이 겹치는 경우를 실행합니다. VM을 강제로 다시 켜야 하므로 `sync`를 먼저 부릅니다. Debian RT 커널에서 일곱 번 돌렸을 때 여섯 번은 VM이 곧바로 멈췄고, 한 번은 `BUG` 메시지만 남기고 명령이 끝났습니다. 끝났더라도 선점 카운트가 어긋난 커널이므로 다시 부팅합니다.

```bash
sync; dmesg -n 7
taskset -c 1 bash -c 'echo contended > /proc/rtlab/nest'
```

<details>
<summary>커널 모듈 — rtlab.c, Makefile</summary>

```c title="rtlab.c"
// SPDX-License-Identifier: GPL-2.0
/* One question: an urgent thread is woken while CPU 2 is busy in some region.
 * Does it run before that region ends? Lab VM only: it blocks a CPU on purpose. */
#define pr_fmt(fmt) KBUILD_MODNAME ": " fmt
#include <linux/acpi.h>
#include <linux/hrtimer.h>
#include <linux/interrupt.h>
#include <linux/kthread.h>
#include <linux/module.h>
#include <linux/proc_fs.h>
#include <linux/semaphore.h>
#include <linux/seq_file.h>
#include <linux/slab.h>
#include <uapi/linux/sched/types.h>

#define CPU 2
#define GSI 232                         /* unused SPI on QEMU's virt board */

static int urgent_prio = 80;
module_param(urgent_prio, int, 0644);

static DEFINE_SPINLOCK(lock);
static DEFINE_RAW_SPINLOCK(raw_lock);
static DEFINE_SEMAPHORE(sem, 1);
static DEFINE_MUTEX(run_mutex);         /* one reader at a time */
static DECLARE_COMPLETION(done);
static int irq;

static void burn(int ms)
{
	u64 end = ktime_get_ns() + ms * NSEC_PER_MSEC;

	while (ktime_get_ns() < end)
		cpu_relax();
}

static struct task_struct *start(int (*fn)(void *), void *arg, int prio,
				 const char *name)
{
	struct sched_attr attr = {
		.size = sizeof(attr),
		.sched_policy = SCHED_FIFO,
		.sched_priority = prio,
	};
	struct task_struct *t = kthread_create(fn, arg, "%s", name);

	BUG_ON(IS_ERR(t));              /* a lab may stop here, a driver may not */
	kthread_bind(t, CPU);
	sched_setattr_nocheck(t, &attr);
	return t;
}

/* ---- /proc/rtlab/preempt ------------------------------------------------ */
static struct task_struct *urgent;
static struct hrtimer timer;
static bool inside, irq_inside, urgent_inside, irqs_off;
static char where[32];

static int urgent_fn(void *unused)
{
	urgent_inside = READ_ONCE(inside);
	complete(&done);
	return 0;
}

static enum hrtimer_restart timer_fn(struct hrtimer *t)
{
	irq_inside = READ_ONCE(inside);
	wake_up_process(urgent);
	return HRTIMER_NORESTART;
}

/* Runs inside each region: 5 ms of work, the wake-up comes after 1 ms. */
static void body(void)
{
	irqs_off = irqs_disabled();
	snprintf(where, sizeof(where), "%s", in_hardirq() ? "hard IRQ" :
		 current->comm);
	WRITE_ONCE(inside, true);
	hrtimer_start(&timer, ms_to_ktime(1), HRTIMER_MODE_REL_PINNED_HARD);
	burn(5);
	WRITE_ONCE(inside, false);
}

static irqreturn_t rtlab_irq(int nr, void *dev)
{
	body();
	return IRQ_HANDLED;
}
static void tasklet_fn(struct tasklet_struct *t) { body(); }
static DECLARE_TASKLET(tasklet, tasklet_fn);

static void r_plain(void) { body(); }
static void r_spin(void) { spin_lock(&lock); body(); spin_unlock(&lock); }
static void r_spin_irqsave(void)
{
	unsigned long flags;

	spin_lock_irqsave(&lock, flags);
	body();
	spin_unlock_irqrestore(&lock, flags);
}
static void r_bh(void) { local_bh_disable(); body(); local_bh_enable(); }
static void r_softirq(void)
{
	local_bh_disable();
	tasklet_schedule(&tasklet);
	local_bh_enable();              /* the tasklet runs here */
}
static void r_irq(void)
{
	irq_set_irqchip_state(irq, IRQCHIP_STATE_PENDING, true);
	burn(1);
}
static void r_preempt(void) { preempt_disable(); body(); preempt_enable(); }
static void r_raw(void) { raw_spin_lock(&raw_lock); body(); raw_spin_unlock(&raw_lock); }
static void r_irq_off(void) { local_irq_disable(); body(); local_irq_enable(); }

static const struct { const char *name; void (*fn)(void); } regions[] = {
	{ "plain kernel code", r_plain },
	{ "spin_lock", r_spin },
	{ "spin_lock_irqsave", r_spin_irqsave },
	{ "local_bh_disable", r_bh },
	{ "softirq (tasklet)", r_softirq },
	{ "device IRQ handler", r_irq },
	{ "preempt_disable", r_preempt },
	{ "raw_spin_lock", r_raw },
	{ "local_irq_disable", r_irq_off },
};

static int region_fn(void *fn)
{
	((void (*)(void))fn)();
	complete(&done);
	return 0;
}

static int preempt_show(struct seq_file *m, void *v)
{
	mutex_lock(&run_mutex);
	seq_printf(m, "%-20s %-15s %-9s %-10s %s\n", "region", "runs in",
		   "irqs off", "timer irq", "urgent thread");
	for (int i = 0; i < ARRAY_SIZE(regions); i++) {
		urgent = start(urgent_fn, NULL, urgent_prio, "urgent");
		wake_up_process(start(region_fn, regions[i].fn, 10, "low"));
		wait_for_completion(&done);
		wait_for_completion(&done);
		seq_printf(m, "%-20s %-15s %-9s %-10s %s\n", regions[i].name,
			   where, irqs_off ? "yes" : "no",
			   irq_inside ? "during" : "after",
			   urgent_inside ? "during" : "after");
	}
	mutex_unlock(&run_mutex);
	return 0;
}

/* ---- /proc/rtlab/pi ----------------------------------------------------- */
static struct seq_file *out;
static struct task_struct *high, *mid;
static bool use_sem;

static void say(const char *what)
{
	seq_printf(out, "  %-5s prio %2d  %s\n", current->comm,
		   MAX_RT_PRIO - 1 - current->prio, what);
}
static void take(void) { if (use_sem) down(&sem); else spin_lock(&lock); }
static void give(void) { if (use_sem) up(&sem); else spin_unlock(&lock); }

static int high_fn(void *unused)
{
	say("wants the lock");
	take();
	say("got the lock");
	give();
	complete(&done);
	return 0;
}
static int mid_fn(void *unused)
{
	say("runs 5 ms, never touches the lock");
	burn(5);
	complete(&done);
	return 0;
}
static int low_fn(void *unused)
{
	take();
	say("holds the lock");
	wake_up_process(high);
	say("still holds it");
	wake_up_process(mid);
	burn(1);
	say("releases it");
	give();
	complete(&done);
	return 0;
}
static int pi_show(struct seq_file *m, void *v)
{
	mutex_lock(&run_mutex);
	out = m;
	for (int s = 0; s < 2; s++) {
		use_sem = s;
		seq_printf(m, "%s\n", s ? "semaphore" : "spin_lock");
		high = start(high_fn, NULL, 80, "high");
		mid = start(mid_fn, NULL, 40, "mid");
		wake_up_process(start(low_fn, NULL, 10, "low"));
		for (int i = 0; i < 3; i++)
			wait_for_completion(&done);
	}
	mutex_unlock(&run_mutex);
	return 0;
}

/* ---- /proc/rtlab/nest: wrong nesting under raw_spin_lock ---------------- */
static int holder_fn(void *unused)
{
	spin_lock(&lock);
	complete(&done);
	burn(20);
	spin_unlock(&lock);
	return 0;
}
static ssize_t nest_write(struct file *f, const char __user *buf, size_t n,
			  loff_t *pos)
{
	char what[16] = "";
	void *p = NULL;

	if (copy_from_user(what, buf, min(n, sizeof(what) - 1)))
		return -EFAULT;
	pr_info("raw_spin_lock, then %s\n", strim(what));
	if (what[0] == 'c') {           /* contended: another CPU holds it */
		wake_up_process(start(holder_fn, NULL, 10, "holder"));
		wait_for_completion(&done);
	}
	raw_spin_lock(&raw_lock);
	if (what[0] == 'k') {
		p = kmalloc(64, GFP_ATOMIC);
	} else {
		spin_lock(&lock);
		spin_unlock(&lock);
	}
	raw_spin_unlock(&raw_lock);
	kfree(p);
	pr_info("finished\n");
	return n;
}
static const struct proc_ops nest_ops = { .proc_write = nest_write };

static int __init rtlab_init(void)
{
	struct proc_dir_entry *dir;
	int err;

	if (!cpu_online(CPU))           /* the lab pins its threads here */
		return -ENODEV;
	irq = acpi_register_gsi(NULL, GSI, ACPI_EDGE_SENSITIVE, ACPI_ACTIVE_HIGH);
	if (irq < 0)
		return irq;
	err = request_irq(irq, rtlab_irq, 0, "rtlab", &irq);
	if (err) {
		acpi_unregister_gsi(GSI);
		return err;
	}
	irq_set_affinity(irq, cpumask_of(CPU));
	hrtimer_init(&timer, CLOCK_MONOTONIC, HRTIMER_MODE_REL_PINNED_HARD);
	timer.function = timer_fn;
	dir = proc_mkdir("rtlab", NULL);
	proc_create_single("preempt", 0, dir, preempt_show);
	proc_create_single("pi", 0, dir, pi_show);
	proc_create("nest", 0200, dir, &nest_ops);
	return 0;
}
static void __exit rtlab_exit(void)
{
	remove_proc_subtree("rtlab", NULL);
	hrtimer_cancel(&timer);
	free_irq(irq, &irq);
	acpi_unregister_gsi(GSI);
}
module_init(rtlab_init);
module_exit(rtlab_exit);
MODULE_DESCRIPTION("PREEMPT_RT lab: who can take the CPU away");
MODULE_LICENSE("GPL");
```

```makefile title="Makefile"
obj-m := rtlab.o
KDIR ?= /lib/modules/$(shell uname -r)/build
all:
	$(MAKE) -C $(KDIR) M=$(CURDIR) modules
```

</details>

<details>
<summary>추적 스크립트 — trace-irq.sh, who-blocks.sh</summary>

```bash title="trace-irq.sh"
#!/bin/bash
# In which context does virtio-blk's interrupt handler run?
cd /sys/kernel/tracing
echo 0 > tracing_on; echo > trace
echo vring_interrupt > set_ftrace_filter
echo function > current_tracer
echo 1 > tracing_on
dd if=/dev/vda of=/dev/null bs=4k count=4 iflag=direct 2>/dev/null
echo 0 > tracing_on
sed -n '5,14p' trace
echo nop > current_tracer; echo > set_ftrace_filter
```

```bash title="who-blocks.sh"
#!/bin/bash
# While the lab module loops, ask timerlat which code kept its thread waiting.
rtla timerlat top -q -k -c 2 -H 0 -d 5s --dma-latency 0 -T 4000 > rtla.txt 2>&1 &
sleep 1
for i in $(seq 20); do cat /proc/rtlab/preempt > /dev/null; done
wait
sed -n '/analyzing/,/Thread latency/p' rtla.txt
```

</details>

<details>
<summary>사용자 공간 시험 — pi-app.c, hog.c</summary>

```c title="pi-app.c"
/* Three FIFO threads on one CPU share a pthread mutex, with and without PI. */
#define _GNU_SOURCE
#include <pthread.h>
#include <sched.h>
#include <semaphore.h>
#include <stdio.h>
#include <time.h>

static pthread_mutex_t lock;
static sem_t wake_high, wake_mid;
static struct { const char *who, *what; } events[8];
static int n_events;                    /* one CPU, FIFO: no two writers */

static void say(const char *who, const char *what)
{
    events[n_events].who = who;
    events[n_events++].what = what;
}
static void burn(int ms)                /* CPU time of this thread */
{
    struct timespec t;
    clock_gettime(CLOCK_THREAD_CPUTIME_ID, &t);
    long long end = t.tv_sec * 1000000000LL + t.tv_nsec + ms * 1000000LL;
    do clock_gettime(CLOCK_THREAD_CPUTIME_ID, &t);
    while (t.tv_sec * 1000000000LL + t.tv_nsec < end);
}
static void *high(void *unused)
{
    sem_wait(&wake_high);
    say("high", "waits for the mutex");
    pthread_mutex_lock(&lock);
    say("high", "got the mutex");
    pthread_mutex_unlock(&lock);
    return unused;
}
static void *mid(void *unused)
{
    sem_wait(&wake_mid);
    say("mid", "runs, never touches the mutex");
    burn(5);
    return unused;
}
static void *low(void *unused)
{
    pthread_mutex_lock(&lock);
    say("low", "holds the mutex");
    sem_post(&wake_high);               /* high runs now and blocks */
    sem_post(&wake_mid);
    burn(1);
    say("low", "releases the mutex");
    pthread_mutex_unlock(&lock);
    return unused;
}
static pthread_t start(void *(*fn)(void *), int prio)
{
    struct sched_param sp = { .sched_priority = prio };
    pthread_attr_t a;
    pthread_t t;
    cpu_set_t cpu;

    CPU_ZERO(&cpu);
    CPU_SET(2, &cpu);
    pthread_attr_init(&a);
    pthread_attr_setaffinity_np(&a, sizeof cpu, &cpu);
    pthread_attr_setinheritsched(&a, PTHREAD_EXPLICIT_SCHED);
    pthread_attr_setschedpolicy(&a, SCHED_FIFO);
    pthread_attr_setschedparam(&a, &sp);
    if (pthread_create(&t, &a, fn, NULL)) {
        fputs("pthread_create failed: run as root, needs CPU 2\n", stderr);
        _Exit(1);
    }
    return t;
}
int main(void)
{
    const int protocol[] = { PTHREAD_PRIO_NONE, PTHREAD_PRIO_INHERIT };
    const char *name[] = { "default mutex", "PTHREAD_PRIO_INHERIT" };

    for (int i = 0; i < 2; i++) {
        pthread_mutexattr_t ma;
        pthread_mutexattr_init(&ma);
        pthread_mutexattr_setprotocol(&ma, protocol[i]);
        pthread_mutex_init(&lock, &ma);
        sem_init(&wake_high, 0, 0);
        sem_init(&wake_mid, 0, 0);
        n_events = 0;
        pthread_t h = start(high, 80), m = start(mid, 40);
        nanosleep(&(struct timespec){ 0, 50000000 }, NULL);
        pthread_t l = start(low, 10);
        pthread_join(l, NULL);
        pthread_join(m, NULL);
        pthread_join(h, NULL);
        printf("%s\n", name[i]);
        for (int e = 0; e < n_events; e++)
            printf("  %-4s %s\n", events[e].who, events[e].what);
    }
    return 0;
}
```

```c title="hog.c"
/* The highest-priority thread never sleeps. Does a normal thread still get
 * CPU time on the same CPU?  usage: hog   (3 seconds) */
#define _GNU_SOURCE
#include <pthread.h>
#include <sched.h>
#include <stdio.h>
#include <time.h>

static volatile int stop;
static long long cpu_ns(void)
{
    struct timespec t;
    clock_gettime(CLOCK_THREAD_CPUTIME_ID, &t);
    return t.tv_sec * 1000000000LL + t.tv_nsec;
}
static void *spin(void *used)
{
    while (!stop) {}
    *(long long *)used = cpu_ns();
    return NULL;
}
int main(void)
{
    long long rt_ns, normal_ns;
    struct sched_param sp = { .sched_priority = 80 };
    pthread_attr_t a;
    pthread_t rt, normal;
    cpu_set_t cpu;

    CPU_ZERO(&cpu);
    CPU_SET(2, &cpu);
    pthread_attr_init(&a);
    pthread_attr_setaffinity_np(&a, sizeof cpu, &cpu);
    if (pthread_create(&normal, &a, spin, &normal_ns) ||
        pthread_create(&rt, &a, spin, &rt_ns)) {
        fputs("needs CPU 2\n", stderr);
        return 1;
    }
    if (pthread_setschedparam(rt, SCHED_FIFO, &sp)) {
        fputs("run as root\n", stderr);
        return 1;
    }
    nanosleep(&(struct timespec){ 3, 0 }, NULL);
    stop = 1;
    pthread_join(rt, NULL);
    pthread_join(normal, NULL);
    printf("FIFO 80: %.0f%%  normal thread: %.0f%%\n",
           100.0 * rt_ns / (rt_ns + normal_ns),
           100.0 * normal_ns / (rt_ns + normal_ns));
    return 0;
}
```

</details>

<details>
<summary>PREEMPT 커널과 검사 커널 빌드 — build-lab.sh</summary>

```bash title="build-lab.sh"
#!/bin/bash
# build-lab.sh preempt|rt : Debian's 6.12 source, two builds that differ only in
# the preemption model. Both carry the lock checkers. Run as root in the VM.
set -e
apt-get install -y build-essential bc flex bison libssl-dev libelf-dev linux-source-6.12
mkdir -p /root/k && cd /root/k
[ -f Makefile ] || tar xf /usr/src/linux-source-6.12.tar.xz --strip-components=1
cp /boot/config-*+deb13-arm64 .config
yes "" | make localmodconfig > /dev/null          # only modules in use now
scripts/config --set-str LOCALVERSION "-lab-$1" -d LOCALVERSION_AUTO \
    -d DEBUG_INFO_BTF -d DEBUG_INFO_DWARF_TOOLCHAIN_DEFAULT -e DEBUG_INFO_NONE \
    -d MODULE_SIG --set-str SYSTEM_TRUSTED_KEYS "" \
    -d PREEMPT_VOLUNTARY -e PREEMPT \
    -e DEBUG_KERNEL -e PROVE_LOCKING -e PROVE_RAW_LOCK_NESTING -e DEBUG_ATOMIC_SLEEP
[ "$1" = rt ] && scripts/config -e EXPERT -d PREEMPT -e PREEMPT_RT
make olddefconfig > /dev/null
grep -E "^CONFIG_(PREEMPT|PREEMPT_RT|PROVE_LOCKING|DEBUG_ATOMIC_SLEEP)=" .config
make -j"$(nproc)" Image modules > make.log 2>&1
make modules_install INSTALL_MOD_STRIP=1 > /dev/null
make install > /dev/null                          # copies to /boot, updates GRUB
make -C "$OLDPWD" KDIR=/root/k                    # the lab module for this kernel
cp "$OLDPWD/rtlab.ko" "$OLDPWD/rtlab-$1.ko"       # the next build overwrites rtlab.ko
```

</details>

## 정리

- 급한 스레드가 기다리는 이유는 둘입니다. 인터럽트가 못 들어왔거나, 들어왔는데 스레드를 바꿀 수 없거나.
- PREEMPT_RT는 `spin_lock()` 구간, softirq, 장치 인터럽트 핸들러를 빼앗을 수 있게 바꿉니다. lock 없는 커널 코드는 `PREEMPT`만으로도 빼앗을 수 있습니다.
- `raw_spin_lock()`, `preempt_disable()`, `local_irq_disable()` 구간과, 스레드로 바뀌지 않는 하드 IRQ 핸들러는 그대로입니다. 최악 지연을 줄이는 일은 이런 구간을 찾아 줄이는 일입니다.
- 진짜로 끈 구간 안에서 `spin_lock()`이나 `kmalloc()`을 부르는 버그는 평소에 조용합니다. 검사 옵션을 켠 커널에서 먼저 찾습니다.
- Linux가 필요하면 PREEMPT_RT부터 재 보고, 막는 코드를 고쳐도 모자랄 때 EVL이나 AMP로 갑니다.

이 글이 시리즈의 마지막입니다. RTOS가 정말 필요한지부터 다시 따져 보려면 [1-01](/blog/embedded/rtos/practical-internals/part1-01-why-rtos)로, PREEMPT_RT 위에서 산업용 네트워크를 돌리려면 [리눅스 실시간 산업 통신](/blog/embedded/protocols/industrial-ethernet/chapter11-linux-realtime)으로 이어 갑니다.

## 근거 자료

- Linux v6.12: [`kernel/Kconfig.preempt`](https://github.com/torvalds/linux/blob/v6.12/kernel/Kconfig.preempt)(선점 모델), [`locktypes.rst`](https://github.com/torvalds/linux/blob/v6.12/Documentation/locking/locktypes.rst)(lock 종류와 RT에서의 동작), [`spinlock_rt.h`](https://github.com/torvalds/linux/blob/v6.12/include/linux/spinlock_rt.h)(`spin_lock_irqsave()`가 인터럽트를 끄지 않음), [`kernel/irq/manage.c`](https://github.com/torvalds/linux/blob/v6.12/kernel/irq/manage.c)(강제 스레드화)
- 이후 버전: [v6.13](https://github.com/torvalds/linux/blob/v6.13/kernel/Kconfig.preempt)과 [v6.18](https://github.com/torvalds/linux/blob/v6.18/kernel/Kconfig.preempt)의 `Kconfig.preempt`(`PREEMPT_LAZY`, `PREEMPT_RT_NEEDS_BH_LOCK`), [v7.0 `Kconfig.preempt`](https://github.com/torvalds/linux/blob/v7.0/kernel/Kconfig.preempt)(`PREEMPT_VOLUNTARY`의 조건), [v7.1 `arch/arm/Kconfig`](https://github.com/torvalds/linux/blob/v7.1/arch/arm/Kconfig)(`ARCH_SUPPORTS_RT`)
- Linux v7.4 [real-time 문서](https://github.com/torvalds/linux/tree/v7.4/Documentation/core-api/real-time): 일반 커널과의 차이, 하드웨어, 커널 설정
- [Xenomai 4 문서](https://v4.xenomai.org/)(r63, 2026년 12월 확인): [dual kernel이 맞는 경우](https://v4.xenomai.org/overview/dual-kernel/), [PREEMPT_RT와의 비교](https://v4.xenomai.org/overview/evl-or-preempt-rt/), [드라이버](https://v4.xenomai.org/core/drivers/)

## 관련 항목

- [1-05: 인터럽트와 RTOS](/blog/embedded/rtos/practical-internals/part1-05-interrupts-rtos) — RTOS에서 ISR의 일을 태스크로 넘기는 방법
- [3-05: Priority Inheritance 구현](/blog/embedded/rtos/practical-internals/part3-05-priority-inheritance) — 우선순위가 오르내리는 과정을 RTOS 코드로
- [4-08: SMP Spinlock 구현](/blog/embedded/rtos/practical-internals/part4-08-spinlock-smp) — `raw_spin_lock()` 아래에 있는 진짜 spinlock
- [4-12: AMP와 OpenAMP](/blog/embedded/rtos/practical-internals/part4-12-amp-openamp) — Linux와 RTOS를 다른 core에 두는 구성
- [5-06: Apache NuttX 분석](/blog/embedded/rtos/practical-internals/part5-06-nuttx) — 반대로 Linux 프로그램을 RTOS로 옮길 때
- [IRQ Affinity 설정](/blog/embedded/modern-recipes/part7-13-irq-affinity) — 인터럽트 스레드를 CPU에 배치하기
- [실시간 성능 분석](/blog/embedded/performance-engineering/part1-05-realtime) — 관측한 최댓값과 WCET의 차이
