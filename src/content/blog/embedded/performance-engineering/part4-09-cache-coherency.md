---
title: "Cache Coherency 프로토콜 — MESI·MOESI·Snoop·Directory"
slug: "embedded/performance-engineering/part4-09-cache-coherency"
date: 2026-04-26T09:08:00
description: "lock을 기다리기만 하는 코어가 왜 다른 코어를 느리게 하는지 MESI 상태를 따라가며 셉니다. 어떤 접근이 cache line을 옮기는지 예측하는 법, snoop과 directory의 차이, 하드웨어가 맞춰 주지 않는 경우를 다룹니다."
series: "Embedded Performance Engineering"
seriesOrder: 38
tags: [coherency, mesi, moesi, snoop, directory]
topics: ["embedded"]
---

## 한 줄 요약

> **캐시 일관성(cache coherence)은 코어마다 가진 사본의 값이 어긋나지 않게 하드웨어가 지키는 규칙입니다.** 읽기만 하면 거의 공짜이고, 쓰는 코어가 바뀔 때마다 cache line(캐시가 한 번에 옮기는 묶음)이 코어 사이를 건너갑니다.

## 어떤 문제를 푸는가

코어 0이 lock을 쥐고 일하고, 코어 1, 2, 3은 lock이 풀리기를 기다립니다. 기다리는 코드는 두 가지로 쓸 수 있습니다.

```c
/* A: try to take the lock again and again */
while (atomic_exchange_explicit(&lock, 1, memory_order_acquire)) {}

/* B: look until it seems free, then try */
do {
    while (atomic_load_explicit(&lock, memory_order_relaxed)) {}
} while (atomic_exchange_explicit(&lock, 1, memory_order_acquire));
```

둘 다 맞는 코드입니다. 그런데 기다리는 동안 A는 코어 사이의 통신을 계속 만들고, B는 거의 만들지 않습니다. 그렇다고 늘 B가 나은 것도 아닙니다. A에서는 이미 1인 자리에 1을 또 쓸 뿐인데, 왜 다를까요?

캐시 일관성의 규칙을 알면 코드만 보고도 답할 수 있습니다. 이 글에서는 규칙을 따라가며 line이 몇 번 움직이는지 세고, 그 규칙이 **지켜 주지 않는 것**까지 봅니다. 서로 다른 변수가 같은 line에 놓여 생기는 문제(false sharing)와 떨어뜨리는 간격은 [4-02](/blog/embedded/performance-engineering/part4-02-false-sharing)에서 따로 다룹니다.

## 규칙은 네 가지 상태입니다

코어마다 L1 캐시가 있으면 같은 데이터의 사본이 여러 개 생깁니다. 하드웨어는 변수 하나가 아니라 cache line(흔히 64바이트) 단위로 사본의 상태를 적어 둡니다. 가장 기본이 되는 방식이 네 상태의 머리글자를 딴 MESI입니다.

| 상태 | 뜻 | 읽을 때 | 쓸 때 |
|---|---|---|---|
| M(Modified) | 나만 가졌고, 메모리보다 새 값 | 바로 | 바로 |
| E(Exclusive) | 나만 가졌고, 메모리와 같은 값 | 바로 | 바로. M이 됨 |
| S(Shared) | 다른 코어도 가졌을 수 있음 | 바로 | 다른 사본을 버리게 한 뒤. M이 됨 |
| I(Invalid) | 쓸 수 있는 사본이 없음 | line을 가져옴 | line을 가져오고 다른 사본을 버리게 함 |

![MESI 상태 네 개. I에서 읽으면 남에게 사본이 없을 때 E, 있을 때 S로 간다. E에서 쓰면 알림 없이 M으로, S에서 쓰면 남의 사본을 버리게 하고 M으로 간다. 다른 코어가 읽으면 M은 S가 된다](/images/blog/perf-eng/diagrams/part4-09-mesi-states.svg)

그림에서 뺀 화살표가 둘 있습니다. 다른 코어가 **읽으면** E도 S가 되고, 다른 코어가 **쓰면** 어느 상태든 I가 됩니다.

볼 곳은 "쓸 때" 열입니다. 쓰려면 혼자 가져야 합니다. **혼자 가진 코어는 몇 번을 써도 통신이 없고, 나눠 가진 코어는 한 번만 써도 통신이 생깁니다.** 쓰는 값이 전과 같은지는 묻지 않습니다.

## 움직임을 세어 봅니다

규칙을 그대로 옮긴 모델입니다. `fetch`는 line을 다른 곳에서 가져온 횟수, `drop`은 다른 코어의 사본을 버리게 한 횟수입니다. 이 둘에 들지 않는 통신은 [뒤에](#모델에-없는-것) 적었습니다.

```python title="mesi.py"
# mesi.py - follow cache lines between cores and count what crosses
class Bus:
    def __init__(self, cores):
        self.state = [{} for _ in range(cores)]      # per core: line -> M, E or S
        self.fetch = self.drop = 0

    def read(self, core, line):
        mine = self.state[core]
        if line in mine:                             # M, E and S can all be read at once
            return
        self.fetch += 1
        others = [s for s in self.state if line in s]
        for s in others:
            s[line] = "S"                            # an M copy hands over its data here
        mine[line] = "S" if others else "E"

    def write(self, core, line):
        mine = self.state[core]
        if mine.get(line) in ("M", "E"):             # the only copy: no message
            mine[line] = "M"
            return
        if line not in mine:
            self.fetch += 1
        for s in self.state:
            if s is not mine and s.pop(line, None):
                self.drop += 1
        mine[line] = "M"

    def show(self, line):
        return " ".join(s.get(line, "I") for s in self.state)


def trace():
    bus = Bus(2)
    for text, act, core in [("core 0 writes", bus.write, 0), ("core 1 reads ", bus.read, 1),
                            ("core 1 reads ", bus.read, 1), ("core 0 writes", bus.write, 0),
                            ("core 0 writes", bus.write, 0), ("core 1 reads ", bus.read, 1)]:
        before = bus.fetch, bus.drop
        act(core, "x")
        print(f"{text}  states {bus.show('x')}  fetch {bus.fetch - before[0]}  drop {bus.drop - before[1]}")


def count(name, cores, step, rounds=1000):
    bus = Bus(cores)
    for r in range(rounds):
        step(bus, r)
    print(f"{name:34} fetch {bus.fetch / rounds:6.2f}  drop {bus.drop / rounds:6.2f}")


def both(op, *lines):                                # core i uses lines[i] once per round
    return lambda bus, r: [getattr(bus, op)(core, line) for core, line in enumerate(lines)]


def flag(bus, r):                                    # one write, then ten looks at it
    bus.write(0, "flag")
    for _ in range(10):
        bus.read(1, "flag")


def lock(polls, looks, cores=4):                 # the lock goes round and all others wait
    def step(bus, r):
        owner = r % cores
        waiters = [(owner + k) % cores for k in range(1, cores)]
        for _ in range(looks):                   # A polls by writing, B by reading
            for core in waiters:
                getattr(bus, polls)(core, "lock")
        bus.write(owner, "lock")                 # release
        if polls == "read":                      # B, worst case: all see it free, all try
            for core in waiters:
                bus.read(core, "lock")
            for core in reversed(waiters):
                bus.write(core, "lock")
        else:                                    # A: the next poll takes it
            bus.write(waiters[0], "lock")
    return step


trace()
print("\nper round:")
count("both read x", 2, both("read", "x", "x"))
count("both write x", 2, both("write", "x", "x"))
count("write a and b, same line", 2, both("write", "ab", "ab"))
count("write a and b, separate lines", 2, both("write", "a", "b"))
count("write a flag, look 10 times", 2, flag)
for looks in 1, 10, 100:
    count(f"A: 3 cores wait, looks {looks}", 4, lock("write", looks))
    count(f"B: 3 cores wait, looks {looks}", 4, lock("read", looks))
```

먼저 두 코어가 line 하나를 주고받는 모습입니다. `states`는 코어 0과 1의 상태입니다.

```text
$ python3 mesi.py
core 0 writes  states M I  fetch 1  drop 0
core 1 reads   states S S  fetch 1  drop 0
core 1 reads   states S S  fetch 0  drop 0
core 0 writes  states M I  fetch 0  drop 1
core 0 writes  states M I  fetch 0  drop 0
core 1 reads   states S S  fetch 1  drop 0

per round:
both read x                        fetch   0.00  drop   0.00
both write x                       fetch   2.00  drop   2.00
write a and b, same line           fetch   2.00  drop   2.00
write a and b, separate lines      fetch   0.00  drop   0.00
write a flag, look 10 times        fetch   1.00  drop   1.00
A: 3 cores wait, looks 1           fetch   5.00  drop   5.00
B: 3 cores wait, looks 1           fetch   8.00  drop   8.00
A: 3 cores wait, looks 10          fetch  32.00  drop  32.00
B: 3 cores wait, looks 10          fetch   8.00  drop   8.00
A: 3 cores wait, looks 100         fetch 302.00  drop 302.00
B: 3 cores wait, looks 100         fetch   8.00  drop   8.00
```

처음 여섯 줄에서 두 가지를 확인합니다. 셋째 줄처럼 이미 가진 사본을 **다시 읽는 것은 공짜**입니다. 다섯째 줄처럼 혼자 가진 line에 **이어서 쓰는 것도 공짜**입니다. 비용은 쓰는 코어가 바뀌거나, 한 코어가 쓴 line을 다른 코어가 읽을 때 생깁니다.

위 출력의 끝 여섯 줄이 처음의 A와 B입니다. 네 코어가 lock을 돌아가며 쥐고, 나머지 셋은 풀릴 때까지 한 번, 열 번, 백 번씩 확인합니다(`looks`). 숫자는 lock이 다음 코어로 한 번 넘어갈 때까지의 이동을 모두 더한 것이고, 푸는 쓰기와 다음 코어가 가져가는 쓰기도 들어 있습니다.

- **A는 확인할수록 늘어납니다.** 5, 32, 302번입니다. `atomic_exchange`는 값이 그대로여도 쓰기입니다. 코어 1이 쓰면 코어 2의 사본이 사라지고, 코어 2가 쓰려면 다시 가져와야 합니다.
- **B는 얼마를 기다리든 8번입니다.** 기다리는 동안에는 셋이 S 상태의 사본을 나눠 들고 각자 자기 캐시만 봅니다. 대신 lock이 풀리면 셋이 새 값을 가져오고 한꺼번에 `atomic_exchange`를 시도합니다. 모델은 셋이 모두 시도하는 가장 나쁜 경우를 셉니다.

그래서 **금방 풀리는 lock에서는 A가 덜 옮깁니다.** 한 번만 확인하고 얻는다면 5번 대 8번입니다. 이 모델에서는 두 번이면 같고 세 번부터 B가 적습니다. 기다리는 코어가 하나뿐이면 A도 늘지 않습니다. 그 코어가 line을 혼자 가진 채 계속 쓰기 때문입니다.

A의 이동이 많아지면 기다리는 코어만 손해를 보지 않습니다. lock을 푸는 코어도 line을 되찾아 와야 하고, 코어들이 함께 쓰는 연결망이 이 통신으로 바빠집니다.

A는 TAS(Test-and-Set), B는 TTAS(Test-and-Test-and-Set)라고 부릅니다. [4-04](/blog/embedded/performance-engineering/part4-04-spinlock#test-and-test-and-set-ttas)가 스레드 여덟 개로 둘의 처리량을 쟀습니다. 모델과 나란히 놓으면 설명되는 것과 아닌 것이 갈립니다.

| lock을 쥔 시간 | 4-04에서 빠른 쪽 | 이 모델로 설명되나 |
|---|---|---|
| 약 0.1 µs, 1 µs, 100 µs | B | 방향은 맞음. 그동안 세 번 넘게 확인했다면 B가 덜 옮김 |
| 약 10 µs | A | 안 됨. 모델은 오래 기다릴수록 B가 유리하다고 말함 |

몇 배 빠른지도 이 모델로는 알 수 없습니다. 이동 한 번의 시간, 동시에 일어나는 접근, 운영체제가 스레드를 멈추는 일이 빠져 있습니다. 이동 횟수로 후보를 고르고, 결정은 내 보드에서 잰 처리량으로 합니다.

### 모델에 없는 것

- **세지 않은 통신:** S인 line에 쓰면 데이터는 오지 않지만 허락을 받는 통신은 있습니다. 버릴 사본이 있을 때 `drop`에만 나타납니다. M인 line을 남이 읽을 때 메모리에 되쓰는 일은 어디에도 세지 않습니다.
- **캐시의 크기:** 자리가 모자라 쫓겨난 line을 다시 가져오는 일은 세지 않습니다.
- **접근의 순서:** 접근이 하나씩 차례로 일어난다고 정했습니다. 실제 코어는 line을 한 번 얻으면 여러 번 이어서 쓰기도 합니다.
- **캐시 밖에서 하는 atomic:** 일부 Arm 코어는 line을 자기 캐시로 가져오지 않고 atomic 연산을 연결망 쪽에 맡길 수 있습니다. 이를 far atomic이라고 합니다. 그러면 A의 이동은 이 출력과 달라집니다. 예를 들어 Neoverse N1용 펌웨어에는 캐시되는 atomic을 모두 코어 가까이에서 하도록 [고정하는 설정](https://github.com/ARM-software/arm-trusted-firmware/blob/v2.15.0/lib/cpus/aarch64/neoverse_n1.S#L242-L244)이 있습니다.

### 코드를 보고 예측하기

| 접근 모양 | line의 움직임 | 줄이는 법 |
|---|---|---|
| 모두 읽기만 함 | 코어마다 처음 한 번 | 그대로 둠 |
| 한 코어만 읽고 씀 | 처음 한 번 | 그대로 둠 |
| 한 코어가 쓰고 다른 코어가 자주 확인 | 쓸 때마다 확인하는 코어 수만큼 | 덜 자주 씀. 여러 건을 모아 한 번에 알림 |
| 여러 코어가 같은 변수에 씀 | 쓰는 코어가 바뀔 때마다 | 코어마다 따로 세고 나중에 합침([4-01](/blog/embedded/performance-engineering/part4-01-concurrency-basics#고쳤더니-왜-느려지나)) |
| 여러 코어가 서로 다른 변수에 쓰는데 line이 같음 | 위와 같음 | 변수를 떨어뜨림([4-02](/blog/embedded/performance-engineering/part4-02-false-sharing)) |
| 여럿이 atomic 쓰기로 되풀이해 확인(A) | 확인할 때마다. 오래 기다릴수록 늘어남 | 읽으며 기다림(B) |
| 여럿이 읽으며 기다리다 풀리면 시도(B) | 기다린 시간과 상관없이, 풀릴 때 코어 수에 비례 | 기다리는 코어를 줄임. 금방 풀리면 A와 비교 |
| 대개 같은 값을 다시 씀 | 다른 코어가 읽거나 쓴 뒤마다 | 먼저 읽고 값이 다를 때만 씀 |

마지막 줄도 쓰기 전에 읽어 본다는 점에서 B와 같은 생각입니다. 상태 플래그를 주기마다 다시 쓰는 코드라면, 값이 그대로인 주기에는 다른 코어의 사본을 버리게 하지 않습니다. 다만 읽기와 쓰기 사이에 다른 코어가 값을 바꿀 수 있으니, 늦게 써도 되는 값일 때만 그렇게 합니다.

## 하드웨어가 지켜 주지 않는 것

캐시 일관성이 있는데도 값이 틀릴 수 있습니다. 규칙이 약속하는 것은 **한 자리의 값에 대해 모든 코어가 같은 순서를 본다**는 것까지입니다.

| 증상 | 까닭 | 할 일 |
|---|---|---|
| 카운터가 모자라게 셈 | 읽고 더하고 쓰는 사이에 다른 코어가 끼어듦 | atomic 연산([4-01](/blog/embedded/performance-engineering/part4-01-concurrency-basics)) |
| 플래그는 섰는데 데이터가 옛 값 | 서로 다른 두 자리의 순서는 약속하지 않음 | `release`와 `acquire`([4-08](/blog/embedded/performance-engineering/part4-08-memory-ordering)) |
| 다른 코어가 바꾼 값을 반복문이 못 봄 | 컴파일러가 메모리를 다시 읽지 않음 | atomic 변수 |
| DMA로 받은 버퍼가 옛 값 | DMA 장치가 이 규칙에 들어 있지 않음 | clean과 invalidate(아래) |
| 둘째 코어를 켠 뒤로 가끔 값이 틀림 | 규칙이 켜지지 않았거나 메모리를 공유용으로 매핑하지 않음 | 부팅 코드와 페이지 테이블(아래) |

### DMA가 규칙 밖에 있을 때

Cortex-M7처럼 캐시와 DMA가 서로를 모르는 칩에서는 소프트웨어가 맞춥니다. 보낼 때는 캐시의 새 값을 메모리로 내보내고(clean), 받을 때는 캐시의 옛 사본을 버립니다(invalidate).

```c
/* Both buffers start on a 32-byte line and fill whole lines. */
SCB_CleanDCache_by_Addr(tx_buf, len);        /* push what the CPU wrote */
start_dma_tx(tx_buf, len);

SCB_InvalidateDCache_by_Addr(rx_buf, len);   /* no dirty line may land on new data */
start_dma_rx(rx_buf, len);
/* ... after the receive-complete interrupt ... */
SCB_InvalidateDCache_by_Addr(rx_buf, len);   /* drop lines read in the meantime */
```

받는 쪽은 두 번입니다. 앞의 것은 고친 채 남은 line이 나중에 쫓겨나며 새 데이터를 덮는 일을 막고, 뒤의 것은 전송하는 동안 코어가 미리 읽어 둔 옛 사본을 버립니다. 첫 줄의 조건도 꼭 지킵니다. 버퍼와 다른 변수가 line을 나눠 쓰면 invalidate가 그 변수의 새 값까지 버립니다. 까닭과 버퍼 선언은 [Modern Recipes 8-03](/blog/embedded/modern-recipes/part8-03-cache-alignment)에, 캐시를 쓰지 않는 영역으로 빼는 방법은 [2-06](/blog/embedded/modern-recipes/part2-06-arm-cache)에 있습니다.

### 켜지 않으면 규칙도 없습니다

멀티코어 칩을 처음 켜는 코드에서는 일관성도 켜야 할 때가 있습니다.

- **Cortex-A53:** 캐시를 켜기 전에 `CPUECTLR_EL1`의 `SMPEN` 비트를 세웁니다. [기술 참조 매뉴얼](https://documentation-service.arm.com/static/5e9075f9c8052b1608761519)(DDI 0500E, 6.2.5절)은 이 비트가 서 있을 때만 코어 사이의 일관성이 유지되고, 아니면 데이터가 깨질 수 있다고 적습니다.
- **CCI-400:** 여러 클러스터를 잇는 Arm의 연결 장치입니다. 리셋 뒤에는 클러스터 사이의 확인이 꺼져 있어 Snoop Control Register로 켭니다([DDI 0470H](https://documentation-service.arm.com/static/5e8f14137100066a414f72ae)).

- **페이지 테이블:** Armv8-A에서는 메모리 영역마다 공유 속성(shareability)을 적습니다. 코어들이 함께 쓰는 일반 메모리는 캐시를 쓰면서 Inner Shareable로 매핑합니다. Non-shareable로 매핑하면 하드웨어가 다른 코어의 사본까지 맞춰 준다고 기대할 수 없습니다. Arm의 참조 펌웨어 TF-A도 일반 메모리에 [`ISH`(Inner Shareable)를 붙입니다](https://github.com/ARM-software/arm-trusted-firmware/blob/v2.15.0/lib/xlat_tables_v2/xlat_tables_core.c#L204-L211). 같은 메모리를 코어마다 다른 속성으로 매핑하지도 않습니다.

보통은 부트로더, 펌웨어, 운영체제가 합니다. 직접 짠 부팅 코드에서 둘째 코어를 켠 뒤 드물게 값이 틀린다면 애플리케이션의 lock보다 이 설정을 먼저 봅니다. 코어 하나일 때는 드러나지 않습니다.

## 누구에게 물어볼까: snoop과 directory

쓰려는 코어는 다른 사본이 어디에 있는지 알아야 합니다. 찾는 방법이 두 가지입니다.

**Snoop**은 모두에게 묻습니다. 회의실에서 "이 문서 고칩니다"라고 말하면 사본을 가진 사람이 버리는 식입니다. 단순하지만 묻는 양이 코어 수에 따라 늘어납니다. 앞의 CCI-400이 이 방식으로, 클러스터 두 개를 서로 확인하게 잇습니다.

**Directory**는 누가 사본을 가졌는지 장부에 적어 두고 그 코어에만 묻습니다. 코어가 수십 개인 서버용 칩에 맞습니다. Arm의 [CMN-600](https://documentation-service.arm.com/static/5fe3521b89a395015c28e485)(100180_0302_01_en, 2.1.3절)은 이 장부를 snoop filter라고 부르고, 될 수 있으면 모두에게 묻는 대신 가진 쪽에만 묻습니다.

| | Snoop | Directory |
|---|---|---|
| 쓰기 한 번에 묻는 상대 | 연결된 모든 캐시 | 장부에 적힌 캐시 |
| 드는 것 | 연결망의 통신량 | 장부를 둘 메모리와 찾는 시간 |
| 성능이 나빠지는 때 | 코어가 많고 공유 쓰기가 잦음 | 장부가 모자라 항목을 쫓아냄. 그 line의 사본도 함께 버려짐 |

CMN-600이 있는 Linux 서버라면 이 연결망의 PMU에서 `hnf_sf_evictions`(장부에서 쫓아낸 횟수)를 세어 마지막 줄을 의심해 볼 수 있습니다([Linux 6.12의 이벤트 목록](https://github.com/torvalds/linux/blob/v6.12/drivers/perf/arm-cmn.c#L935-L937)).

어느 쪽이든 코드를 고치는 방법은 같습니다. 움직이는 횟수를 줄입니다. 차이는 코어를 늘렸을 때 드러납니다.

제품 문서에서는 연결 규격의 이름을 만납니다. 모두 Arm의 버스 규격 묶음인 AMBA에 들어 있습니다. **ACE**는 캐시를 가진 CPU 클러스터가 서로의 캐시를 확인하는 연결이고, **ACE-Lite**는 GPU처럼 남의 캐시를 확인하기만 하는 장치의 연결입니다. **CHI**는 CMN-600처럼 큰 연결망에서 쓰는 규격입니다. DMA 장치가 ACE-Lite로 붙어 있고 확인이 켜져 있다면 앞의 clean과 invalidate가 필요 없을 수 있습니다. 칩 설명서에서 그 장치의 연결 방식을 확인합니다.

### MOESI의 O는 무엇을 아끼나

MESI에서 M인 line을 다른 코어가 읽으면 둘 다 S가 됩니다. S는 메모리와 같은 값이라는 뜻이므로 고친 내용을 메모리에도 써야 합니다. MOESI는 O(Owned) 상태를 더합니다. "고친 값인데 남과 나눠 가졌고, 나중에 메모리에 쓸 책임은 나에게 있다"는 뜻입니다. 메모리 쓰기를 미루고 코어끼리 바로 넘겨줄 수 있습니다. Cortex-A53이 이 방식을 씁니다(DDI 0500E, 6.2.5절).

코어 사이에서 line이 움직이는 횟수는 그대로입니다. 그래서 앞의 표는 MOESI에서도 쓸 수 있습니다.

## 정말 이 문제인지 확인하기

스레드를 늘렸는데 느려졌다고 모두 이 문제는 아닙니다. 다음 순서로 좁힙니다.

1. **공유를 끊고 다시 잽니다.** 스레드마다 자기 사본을 쓰게 하거나 의심하는 변수를 멀리 떨어뜨립니다. 답이 틀려도 괜찮은 실험입니다. 빨라지지 않으면 메모리 대역폭([2-08](/blog/embedded/performance-engineering/part2-08-memory-bandwidth))이나 일의 나눔을 봅니다.
2. **누가 쓰는지 적습니다.** 의심하는 line에 어느 코어가 읽고 쓰는지 적어 위 표에서 줄을 찾습니다.
3. **도구로 위치를 찾습니다.** 어느 변수인지 모르면 Linux의 `perf c2c`가 line 주소와 접근한 코드를 보여 줍니다. Arm에서는 SPE(Statistical Profiling Extension)가 있는 코어와 커널 설정이 필요합니다. 없으면 `failed: no PMU supports the memory events`로 끝납니다. 보고서를 읽는 방법은 [4-02](/blog/embedded/performance-engineering/part4-02-false-sharing#perf-c2c--대상-pmu와-report를-연결)에 있습니다.
4. **한 번 넘기는 값을 잽니다.** 내 보드에서 이 값을 알면 "초당 100만 번 옮기면 얼마"를 계산할 수 있습니다.

네 번째에 쓸 프로그램입니다. 두 스레드가 숫자 하나를 번갈아 올립니다.

<details>
<summary>handoff.c</summary>

```c title="handoff.c"
#define _GNU_SOURCE
#include <pthread.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <time.h>
#ifdef __linux__
#include <sched.h>
#endif
#define TURNS 2000000u
static _Alignas(256) atomic_uint turn;
static int cpu[2] = {0, 1};

static void *player(void *arg) {
    unsigned me = (unsigned)(size_t)arg;
#ifdef __linux__
    cpu_set_t set;
    CPU_ZERO(&set);
    CPU_SET(cpu[me], &set);
    if (pthread_setaffinity_np(pthread_self(), sizeof set, &set)) { puts("no such CPU"); exit(1); }
#endif
    for (unsigned t = me; t < TURNS; t += 2) {
        while (atomic_load_explicit(&turn, memory_order_acquire) != t) {}
        atomic_store_explicit(&turn, t + 1, memory_order_release);
    }
    return NULL;
}

int main(int argc, char **argv) {                  /* usage: ./handoff CPU_A CPU_B */
    if (argc == 3) { cpu[0] = atoi(argv[1]); cpu[1] = atoi(argv[2]); }
    struct timespec a, b;
    pthread_t other;
    clock_gettime(CLOCK_MONOTONIC, &a);
    pthread_create(&other, NULL, player, (void *)1);
    player((void *)0);
    pthread_join(other, NULL);
    clock_gettime(CLOCK_MONOTONIC, &b);
    double ns = (b.tv_sec - a.tv_sec) * 1e9 + (b.tv_nsec - a.tv_nsec);
    printf("%.1f ns per handoff\n", ns / TURNS);
}
```

</details>

```bash
gcc -O2 -pthread handoff.c -o handoff
./handoff 0 1        # two CPU numbers
./handoff 0 4        # another pair, perhaps in another cluster
```

코어 쌍을 바꿔 가며 다섯 번 넘게 돌리고 중앙값을 봅니다. 같은 클러스터와 다른 클러스터의 값이 갈리면 자주 주고받는 스레드를 한 클러스터에 둡니다. 다른 작업이 많거나 스레드를 코어에 고정할 수 없는 환경(macOS 등)에서는 값이 크게 흔들려 쓸 수 없습니다. 프로그램은 `ns per handoff` 한 줄을 출력합니다. 여기에 예시 값은 싣지 않았습니다. 한가한 기계에서 아직 돌려 보지 못했기 때문입니다. 이 값에는 line이 건너가는 시간과 함께 기다리던 코어가 새 값을 알아채는 시간도 들어 있습니다.

## NUMA — Multi-Socket Coherency

CPU 소켓이 여럿이면 메모리도 소켓마다 나뉩니다. 이를 NUMA(Non-Uniform Memory Access)라고 합니다. 규칙은 같지만 line이 소켓 사이의 링크를 건너야 하므로 한 번의 값이 커집니다. 그래서 자주 주고받는 스레드와 그 메모리를 한 소켓에 둡니다.

```bash
numactl --cpunodebind=0 --membind=0 ./prog
```

메모리는 대개 그 페이지를 **처음 건드린** CPU의 소켓에 놓입니다([Linux 6.12 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/admin-guide/mm/numa_memory_policy.rst)). 스레드 하나가 버퍼를 모두 초기화하면 메모리가 한쪽에 몰립니다. 쓸 스레드가 직접 초기화하게 합니다. 실제로 어디에 놓였는지 세는 방법은 [Modern Recipes 8-06](/blog/embedded/modern-recipes/part8-06-numa)에 있습니다.

같은 규칙을 PCIe로 꽂은 가속기와 메모리까지 넓힌 연결이 CXL(Compute Express Link)입니다. [3-11](/blog/embedded/performance-engineering/part3-11-cxl-interconnect)에서 다룹니다.

## 정리

- 읽기는 나눠 가질 수 있지만 쓰기는 혼자 가져야 합니다. 비용은 쓰는 코어가 바뀌거나, 쓴 line을 다른 코어가 읽을 때 생깁니다.
- 같은 값을 다시 쓰는 것도 쓰기입니다. 여럿이 오래 기다린다면 읽으면서 기다립니다. 금방 풀리는 lock에서는 이득이 없을 수 있습니다.
- 코드를 보고 "누가 쓰고 누가 읽나"를 적으면 line이 얼마나 움직일지 예측할 수 있습니다.
- 일관성은 한 자리의 값만 맞춥니다. 연산을 쪼개지지 않게 하는 일, 두 변수의 순서, DMA는 따로 맞춰야 합니다.
- Snoop은 모두에게, directory는 가진 쪽에만 묻습니다. 코드에서 할 일은 둘 다 움직임을 줄이는 것입니다.

## 관련 항목

- [4-02: False Sharing 진단](/blog/embedded/performance-engineering/part4-02-false-sharing) — 다른 변수인데 line이 같을 때의 측정과 배치
- [4-08: Memory Ordering](/blog/embedded/performance-engineering/part4-08-memory-ordering) — 두 변수의 순서를 약속하는 방법
- [Modern Embedded Recipes 9-09](/blog/embedded/modern-recipes/part9-09-false-sharing) — 카운터를 코어마다 나누는 코드

## 참고 자료

- Arm: Cortex-A53 MPCore TRM(DDI 0500E) 6.2.5절, CoreLink CCI-400 TRM(DDI 0470H) 2장, CoreLink CMN-600 TRM(100180_0302_01_en) 2.1.3절
- Linux 6.12: [`perf-c2c.txt`](https://github.com/torvalds/linux/blob/v6.12/tools/perf/Documentation/perf-c2c.txt) — Arm에서 SPE가 필요한 까닭
- [CMSIS 5.9.0 `cachel1_armv7.h`](https://github.com/ARM-software/CMSIS_5/blob/5.9.0/CMSIS/Core/Include/cachel1_armv7.h) — clean과 invalidate 함수

## 다음 글

[4-10: SMP 성능 분석](/blog/embedded/performance-engineering/part4-10-smp-analysis) — 스레드를 어느 코어에 둘지 정하고, 코어를 늘릴수록 빨라지는지 확인합니다.
