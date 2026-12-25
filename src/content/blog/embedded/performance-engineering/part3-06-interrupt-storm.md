---
title: "Interrupt Storm 처리 — NAPI·Rate-Limit·Polling 전환"
slug: "embedded/performance-engineering/part3-06-interrupt-storm"
date: 2026-04-25T09:05:00
description: "이벤트가 몰리면 ISR은 바쁜데 끝낸 일은 0이 됩니다. QEMU에서 그 순간을 만들어 coalescing, 횟수 제한, 마스크+poll을 비교하고 한계 빈도를 계산합니다."
series: "Embedded Performance Engineering"
seriesOrder: 24
tags: [interrupt, storm, rate-limit, napi, coalescing]
draft: false
topics: ["embedded"]
---

메인 루프가 멈췄는데 CPU는 100%입니다. 디버거로 세워 보면 늘 같은 ISR(Interrupt Service Routine) 안입니다. ISR은 이벤트를 잘 받고 있는데, 받은 이벤트를 처리하는 메인 루프에는 차례가 오지 않습니다. 인터럽트가 CPU를 다 쓸 만큼 몰리는 이런 상황을 **인터럽트 폭주**(interrupt storm)라고 부릅니다.

이 글이 답할 질문은 하나입니다. **이벤트가 처리 능력보다 많이 들어올 때, 어떻게 해야 처리량이 0으로 떨어지지 않을까요?** 답을 먼저 적으면 이렇습니다. 넘치는 이벤트는 어차피 버려야 하므로, CPU를 쓰기 **전에** 버리게 만듭니다. 세 가지 방법을 같은 조건에서 돌려 비교하고, 내 시스템이 몇 번까지 버티는지 계산하는 법으로 끝냅니다.

C와 인터럽트의 기본을 아는 독자를 대상으로 합니다. 인터럽트 하나의 진입·복귀 비용은 [앞 편](/blog/embedded/performance-engineering/part3-05-interrupt-latency)에서 다뤘습니다.

## 인터럽트 하나에 쓸 수 있는 시간

먼저 규모를 잡아 봅니다. 1 Gbps Ethernet에서 가장 작은 프레임은 64바이트이고, 선로에서는 앞뒤로 20바이트(preamble·SFD 8, 프레임 간격 12)가 더 붙습니다. 그래서 1초에 최대 1e9 / (84 × 8) = 약 148만 8천 개가 들어옵니다. 패킷마다 인터럽트를 건다면 하나에 쓸 수 있는 시간은 672 ns입니다. 1 GHz 코어라면 672 cycle 안에 진입, 처리, 복귀를 모두 끝내야 합니다.

이 시간을 넘으면 무슨 일이 생길까요? 이벤트가 조금 밀리는 정도로 끝나지 않습니다. 직접 만들어 봅니다.

## 실험 — 이벤트를 점점 빠르게 넣기

QEMU의 Cortex-M4 보드 `mps2-an386`에서 가짜 장치를 하나 만들었습니다. 타이머가 이벤트의 도착을 알리고, 이벤트는 장치 안의 64칸짜리 원형 버퍼(ring buffer)에 쌓입니다. 아래에서는 이 버퍼를 ring이라고 부릅니다. ring이 가득 차면 장치가 스스로 버리므로 CPU는 시간을 쓰지 않습니다.

이벤트 하나를 끝내려면 일이 두 가지 필요합니다.

| 단계 | 하는 일 | 비용 |
|---|---|---|
| 받기 | 장치 ring에서 꺼내 옮깁니다 | 명령 100개 |
| 처리 | 옮긴 데이터로 원래 하려던 일을 합니다 | 명령 300개 |

여기에 인터럽트 진입·복귀 몫으로 명령 22개를 넣었습니다. Cortex-M4의 진입 12 cycle과 복귀 10 cycle을 흉내 낸 값입니다. QEMU는 진입·복귀에 시간을 매기지 않으므로 직접 넣었습니다. 실행은 `-icount shift=3`으로 해서 명령 하나가 가상 시간 8 ns를 쓰게 했습니다.

이 설정으로 믿을 수 있는 것과 없는 것이 있습니다. [QEMU 문서](https://github.com/qemu/qemu/blob/v11.2.0/qemu-options.hx#L5367)는 `-icount`가 cycle 단위로 정확하지는 않다고 적습니다. 따라서 "초당 몇 건"이라는 값은 보드의 성능이 아닙니다. 볼 것은 **이벤트가 늘 때 곡선이 어느 쪽으로 휘는가**입니다.

### ISR에서 다 받으면 처리량이 0이 된다

가장 흔한 구조부터 봅니다. ISR이 ring을 비울 때까지 받아서 메모리 큐에 넣고, 메인 루프가 큐에서 하나씩 꺼내 처리합니다.

```c
void rx_irq(void) {
    T0_INTCLR = 1;
    while (ring_pop()) {
        rx_work();
        if (backlog < BACKLOG) backlog++;
        else wasted++;                          /* work thrown away */
    }
}
```

들어오는 이벤트를 초당 5만 건에서 125만 건까지 늘렸습니다. 아래 그림의 빨간 실선이 이 구조입니다.

![들어온 이벤트에 따른 처리량. ISR에서 다 받기는 초당 25만 건 부근에서 꺾여 62만 5천 건부터 거의 0이 되고, 8건마다 인터럽트는 100만 건에서 0이 되며, 횟수 제한은 20만 건, 마스크와 poll은 28만 건에서 평평하게 유지된다](/images/blog/perf-eng/diagrams/part3-06-livelock-curve.svg)

| 들어온 이벤트(천 건/초) | 끝낸 이벤트 | 받은 뒤 버린 이벤트(20 ms 동안) | 메인 루프가 가장 오래 멈춘 시간 |
|---:|---:|---:|---:|
| 200 | 199 | 0 | 4 µs |
| 250 | 219 | 545 | 5 µs |
| 500 | 68 | 8,570 | 15 µs |
| 625 | 4 | 12,341 | 223 µs |
| 833 | 0 | 16,602 | 실험 내내(20 ms) |

처리량은 최고점에서 멈추지 않고 **다시 내려갑니다**. ISR이 메인 루프보다 항상 먼저 실행되기 때문입니다. 이벤트가 늘수록 ISR이 받는 데 시간을 더 쓰고, 메인 루프에 남는 시간은 줄어듭니다. 큐가 가득 찬 뒤에도 ISR은 명령 100개를 써서 이벤트를 받고 나서 버립니다. 625에서는 12,500건 가운데 12,341건을 그렇게 버렸습니다.

인터럽트 **횟수**만 봐서는 이 상태를 알아채기 어렵습니다. 한계를 넘으면 ISR이 ring을 비우는 동안 다음 이벤트가 또 와서 ISR 하나가 좀처럼 끝나지 않습니다. 그래서 인터럽트는 62만 5천 건에서 초당 56만 번, 83만 3천 건에서 14만 번으로 오히려 줄고, 100만 건부터는 ISR 하나가 실험 내내 돕니다.

일은 계속하는데 끝나는 일이 없는 이 상태를 **receive livelock**이라고 합니다. Mogul과 Ramakrishnan이 1996년 [USENIX 논문](https://www.usenix.org/publications/library/proceedings/sd96/full_papers/mogul.ps)에서 UNIX 커널의 네트워크 처리로 분석한 문제입니다.

## 방법 1 — 여러 건을 모아 인터럽트 하나로 (coalescing)

장치가 이벤트를 여러 개 모았다가 인터럽트를 한 번만 거는 기능입니다. 실험에서는 8건마다 한 번 걸리게 했습니다. 그림의 파란 점선입니다.

초당 50만 건에서 처리량이 68에서 152로 늘었습니다. 하지만 100만 건에서는 똑같이 0입니다. 줄어든 것은 인터럽트 진입·복귀처럼 **인터럽트마다** 드는 비용뿐이고, 받기 비용은 여전히 이벤트마다 ISR 안에서 듭니다. 위 논문도 같은 말을 합니다. "Batching can shift the livelock point but cannot, by itself, prevent livelock."

그래도 평소 부하를 가볍게 하는 효과는 분명합니다. 25만 건에서는 처리량을 다 따라가면서 인터럽트가 초당 25만 번에서 3만 1천 번으로 줄었습니다. 대신 먼저 온 이벤트가 나머지를 기다리므로 첫 이벤트의 지연 시간이 늘어납니다.

Linux에서는 네트워크 장치의 이 값을 `ethtool`로 보고 바꿉니다. `rx-usecs`는 기다릴 시간, `rx-frames`는 모을 개수입니다.

```bash
ethtool -c eth0                          # show current values
ethtool -C eth0 rx-usecs 50 rx-frames 16 # not every driver accepts this
```

MCU의 UART 수신이라면 DMA가 같은 역할을 합니다. 4,096바이트 원형 버퍼의 절반과 끝에서만 인터럽트를 받으면 바이트마다 걸리던 인터럽트가 2,048분의 1로 줄어듭니다. 이때 half-transfer 콜백을 빼먹으면 앞 절반의 데이터도 버퍼가 다 찰 때까지 기다립니다. 코드는 [Modern Recipes 11-08](/blog/embedded/modern-recipes/part11-08-dma-completion)에 있습니다.

## 방법 2 — 정한 횟수를 넘으면 잠시 끄기 (rate limit)

일정 시간 동안 받을 인터럽트 횟수를 정해 두고, 넘으면 그 시간이 끝날 때까지 인터럽트를 막습니다. 막혀 있는 동안 온 이벤트는 ring이 넘치면서 CPU 비용 없이 버려집니다.

```c
if (now() - win_start >= WINDOW) { win_start = now(); win_count = 0; }
if (++win_count > limit) {              /* over the quota */
    NVIC_ICER0 = RX_IRQ;                /* main loop re-enables it later */
    masked = 1;
    return;
}
```

250 µs마다 50번으로 제한하면 이벤트가 아무리 늘어도 초당 20만 건을 끝냅니다. 그런데 제한을 100번으로 올리면 14만 2천 건으로 오히려 떨어집니다. 100건은 받을 수 있어도 250 µs 안에 처리까지 끝낼 수 없는 양이기 때문입니다. **횟수는 받기와 처리를 합친 시간으로 정해야 합니다.** 이 실험에서는 둘을 합쳐 한 건에 약 4.3 µs가 드니, 250 µs에 57건이 한계입니다.

이 방법은 값을 미리 정해야 하고, 처리 시간이 바뀌면 다시 정해야 합니다. 대신 **처리할 일이 없는 인터럽트**에는 이 방법이 맞습니다. 잡음이 많은 GPIO 입력이나, 장치가 고장 나 계속 켜진 인터럽트 선에는 거둘 데이터가 없으므로 끊는 수밖에 없습니다.

Linux에도 이런 차단기가 있습니다. [`kernel/irq/spurious.c`](https://github.com/torvalds/linux/blob/v6.12/kernel/irq/spurious.c#L409-L434)는 인터럽트를 10만 번 세는 동안 아무 드라이버도 자기 것이라고 하지 않은 경우가 99,900번을 넘으면 `nobody cared`를 찍고 그 인터럽트 선을 끕니다. 커널 로그에서 이 문구를 봤다면 부하가 많은 것이 아니라, 핸들러가 자기 장치의 인터럽트를 알아보지 못해 `IRQ_NONE`을 돌려줬거나, 드라이버가 없는 장치가 신호를 내는 쪽을 의심합니다. 반대로 핸들러가 원인을 지우지 않은 채 `IRQ_HANDLED`를 돌려주면, 인터럽트가 끝없이 걸려도 이 차단기는 세지 않으므로 문구가 나오지 않습니다.

## 방법 3 — ISR은 막기만 하고, 메인 루프가 거두기 (poll)

ISR이 받기조차 하지 않습니다. 자기 인터럽트를 막고 깃발만 세웁니다. 메인 루프는 ring에서 직접 꺼내 처리까지 마치고, ring이 비면 인터럽트를 다시 엽니다.

```c
void rx_irq(void) {
    T0_INTCLR = 1;
    NVIC_ICER0 = RX_IRQ;                /* mask, leave the rest */
    poll_due = 1;
}

/* called from the main loop when poll_due is set */
uint32_t n = 0;
while (n < budget && ring_pop()) { rx_work(); process_work(); done++; n++; }
if (n < budget) {                       /* ring is empty */
    poll_due = 0;
    NVIC_ISER0 = RX_IRQ;
}
```

그림의 초록 선처럼 초당 28만 건에서 평평해지고, 125만 건이 들어와도 그대로입니다. 넘친 이벤트는 모두 장치 ring에서 버려졌고, 받아 놓고 버린 이벤트는 0건입니다.

이 구조는 **인터럽트와 폴링(polling)을 저절로 오갑니다**. 초당 20만 건까지는 이벤트마다 인터럽트가 한 번씩 걸려 바로 반응합니다. 31만 건부터는 ring이 비지 않아 인터럽트가 다시 열리지 않고, 메인 루프가 계속 거두기만 합니다. 방법 2와 달리 언제 전환할지 숫자로 정할 필요가 없습니다.

대신 조건이 하나 있습니다. 막아 둔 동안 이벤트를 **쌓아 둘 곳이 장치에 있어야 합니다**. 수신 레지스터가 한 바이트뿐인 UART에서 인터럽트를 막으면, 메인 루프가 읽기 전에 온 다음 바이트부터 잃습니다. 이런 장치는 DMA 원형 버퍼로 받아 그 버퍼를 ring으로 씁니다.

### budget은 다른 일이 기다리는 시간이다

`budget`은 한 번에 거둘 최대 개수입니다. 이 값을 바꿔도 처리량은 거의 같았지만, 메인 루프의 다른 일이 기다리는 시간은 크게 달라졌습니다.

| budget | 초당 끝낸 이벤트(천 건) | 메인 루프가 가장 오래 멈춘 시간 |
|---:|---:|---:|
| 8 | 280 | 28 µs |
| 64 | 281 | 227 µs |

이벤트 하나에 약 3.5 µs가 드니 `budget × 3.5 µs`와 맞습니다. 방법 2의 4.3 µs보다 짧은 것은 poll 중에는 이벤트마다 드는 인터럽트 진입·복귀와 큐에 넣고 빼는 일이 없기 때문입니다.

메인 루프에 1 ms마다 돌아야 하는 제어 코드가 있다면, 그 코드가 참을 수 있는 시간을 한 건의 처리 시간으로 나눠 budget을 정합니다. budget 없이 ring이 빌 때까지 돌면 이벤트는 처리되지만, 이번에는 메인 루프의 다른 일이 차례를 얻지 못합니다.

### 인터럽트를 다시 열 때 한 건을 놓칠 수 있다

poll 방식에는 함정이 하나 있습니다. ring이 빈 것을 확인하고 인터럽트를 여는 **사이에** 이벤트가 오면 어떻게 될까요? 장치에 따라 답이 다릅니다.

- 막혀 있던 동안의 이벤트를 상태 비트로 **기억하는** 장치라면, 여는 순간 인터럽트가 걸립니다. 위 실험은 NVIC에서만 막아 장치의 상태 비트가 남으므로 이쪽입니다.
- **기억하지 않는** 장치라면 인터럽트가 걸리지 않습니다. 이벤트는 ring에 남아, 다음 이벤트가 와서 깨워 줄 때까지 기다립니다. 다음 이벤트가 없으면 영영 처리되지 않습니다.

두 번째 경우를 만들려고 타이머의 인터럽트 허용 비트를 껐다 켜 봤습니다. QEMU의 이 타이머 모델은 허용 비트가 꺼진 동안의 만료를 상태에 남기지 않습니다. 100 ms 동안 "ring에는 일이 있는데 깨워 줄 인터럽트가 없는" 순간을 셌습니다.

```text
order          k/s  events   stuck
unmask            50    4999       0
unmask+recheck    50    4999       0
unmask           100    9999      55
unmask+recheck   100    9999       0
unmask           125   12499     186
unmask+recheck   125   12499       0
```

이 실험에서는 초당 5만 건까지 한 번도 안 생기다가 10만 건부터 생깁니다. 이벤트가 일정한 간격으로 오므로, 느릴 때는 ring을 비우는 순간과 다음 이벤트가 겹치지 않기 때문입니다. 간격이 들쭉날쭉한 실제 장치라면 느릴 때도 겹칠 수 있습니다. 시험에서는 멀쩡하다가 현장에서 가끔 멈추는 종류의 버그입니다. 해결은 **연 다음에 한 번 더 보는 것**입니다.

```c
poll_due = 0;
rx_unmask();
if (!ring_has_work()) return;
rx_mask();                              /* something slipped in */
poll_due = 1;                           /* keep polling */
```

보드에서는 `rx_unmask()`와 `ring_has_work()` 사이에 `__DSB()`를 넣습니다. 인터럽트를 여는 쓰기가 끝나기 전에 ring을 먼저 읽으면, 막으려던 틈이 다시 생깁니다. QEMU에서는 이 순서 문제가 드러나지 않습니다. `__DSB()`가 하는 일은 [다음 편](/blog/embedded/performance-engineering/part3-07-mmio)에서 다룹니다.

55와 186이라는 횟수는 코드 배치나 처리 시간만 바뀌어도 달라지므로 뜻이 없습니다. 0인지 아닌지가 중요합니다.

## Linux에서는 NAPI가 방법 3이다

Linux 네트워크 드라이버가 쓰는 구조의 이름이 NAPI입니다. [커널 문서 `napi.rst`(v6.12)](https://github.com/torvalds/linux/blob/v6.12/Documentation/networking/napi.rst)의 규칙은 위 실험의 코드와 하나씩 짝이 맞습니다.

| 실험 코드 | NAPI의 규칙 |
|---|---|
| ISR에서 막고 깃발을 세웁니다 | `napi_schedule_prep()`이 참이면 장치 인터럽트를 막고 `__napi_schedule()`을 부릅니다 |
| `budget`까지만 거둡니다 | poll 함수는 Rx 패킷을 `budget`까지만 처리합니다. 기본값은 [64](https://github.com/torvalds/linux/blob/v6.12/include/linux/netdevice.h#L2620)입니다 |
| 할 일이 남으면 다시 옵니다 | 남았으면 정확히 `budget`을 돌려줍니다. 그러면 커널이 다시 부릅니다 |
| 비었을 때만 엽니다 | `napi_complete_done()`이 성공한 뒤에만 인터럽트를 엽니다 |

다시 열 때의 재확인도 실제 드라이버에 있습니다. [`virtio_net.c`의 `virtqueue_napi_complete()`](https://github.com/torvalds/linux/blob/v6.12/drivers/net/virtio_net.c#L711-L727)는 `napi_complete_done()`이 성공한 뒤 `virtqueue_poll()`로 큐를 한 번 더 봅니다. 이 함수도 [큐를 보기 직전에 메모리 배리어](https://github.com/torvalds/linux/blob/v6.12/drivers/virtio/virtio_ring.c#L2483-L2493)를 둡니다. 새 항목이 있으면 NAPI를 다시 예약합니다. 드라이버 코드의 전체 골격은 [Modern Recipes 11-08](/blog/embedded/modern-recipes/part11-08-dma-completion)에서 e1000e를 예로 봅니다.

### 실제로 몇 개씩 모이나

M2 Pro의 Debian 가상 머신에서 확인했습니다. 호스트에서 SSH로 200 MiB를 보내고, 전후의 `/proc/interrupts`와 `/sys/class/net/enp0s1/statistics/rx_packets`를 비교했습니다.

| 실행 | 인터럽트 증가 | 받은 패킷 증가 | 인터럽트당 패킷 |
|---:|---:|---:|---:|
| 1 | 8,115 | 147,013 | 18.1 |
| 2 | 9,564 | 147,705 | 15.4 |
| 3 | 12,421 | 148,695 | 12.0 |

이 장치는 하드웨어 coalescing을 지원하지 않습니다. `ethtool -c`에 나오는 `rx-frames: 1`은 [드라이버가 채워 넣은 값](https://github.com/torvalds/linux/blob/v6.12/drivers/net/virtio_net.c#L5118-L5129)입니다. 그런데도 인터럽트 하나에 패킷이 12~18개씩 처리됐으니, 인터럽트를 막아 둔 동안 쌓인 패킷을 poll이 함께 거둔 결과로 볼 수 있습니다. 이 인터럽트 번호는 송신 큐와 설정 알림도 함께 쓰므로 수신만 따지면 비율은 더 높을 수 있습니다. QEMU가 알림을 어떻게 묶는지는 따로 보지 않았습니다.

### NAPI로도 모자랄 때

- **한 CPU에 몰린다면 나눕니다.** NIC(네트워크 카드)의 RSS(Receive Side Scaling)는 패킷 헤더의 해시로 수신 큐를 고르는 기능입니다. 큐마다 인터럽트가 따로 있으면 부하도 여러 CPU로 나뉩니다. `ethtool -X eth0 equal 4`는 큐 네 개에 고르게 나누라는 뜻입니다. 큐의 인터럽트를 CPU에 묶는 법은 [Modern Recipes 7-13](/blog/embedded/modern-recipes/part7-13-irq-affinity)에 있습니다.
- **지연 시간이 더 중요하다면 앱이 직접 poll합니다.** `net.core.busy_poll`은 `poll()`·`select()`가 이벤트를 기다리며 바쁘게 돌 시간(µs)입니다. 이 값만 켜서는 동작하지 않고, 소켓에 `SO_BUSY_POLL`을 설정하거나 `net.core.busy_read`도 함께 켜야 합니다. [커널 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/admin-guide/sysctl/net.rst)는 소켓이 몇 개면 50, 수백 개면 100을 권하고, 전력 소모가 늘어난다고 적습니다.
- **`net.ipv4.icmp_ratelimit`은 수신 대책이 아닙니다.** 이름 때문에 헷갈리지만, [커널 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/networking/ip-sysctl.rst)에 따르면 ICMP 패킷을 **보내는** 속도의 제한입니다. 밖에서 쏟아지는 패킷의 인터럽트는 줄지 않습니다.

## 내 시스템은 몇 번까지 버티나

값 두 개만 재면 계산할 수 있습니다. 이벤트 하나에 ISR이 쓰는 시간 `C_isr`와 메인 루프가 쓰는 시간 `C_main`입니다. ISR에서 다 받는 구조라면 초당 `x`건이 들어올 때 처리량은 다음 둘 중 작은 쪽입니다.

```text
x                          (all events finished)
(1 - x * C_isr) / C_main   (time left after the ISR, divided by work)
```

여기서 두 문턱이 나옵니다.

| 문턱 | 식 | 이 실험의 값 |
|---|---|---:|
| 처리량이 꺾이는 곳 | 1 / (C_isr + C_main) | 초당 23만 건 |
| 처리량이 0이 되는 곳 | 1 / C_isr | 초당 61만 건 |

실험에서 31만 2천 건이 들어올 때는 18만 1천 건, 50만 건일 때는 6만 8천 건을 끝냈습니다. 두 점을 `x × C_isr + 처리량 × C_main = 1`에 넣고 연립해서 풀면 `C_isr` = 1.63 µs, `C_main` = 2.71 µs입니다. 앞에서 정한 명령 수로 어림한 0.98 µs(122개)와 2.4 µs(300개)보다 긴 것은 ring을 확인하고 큐를 세고 인터럽트를 막았다 여는 명령이 더 들기 때문입니다. 그래서 어림한 값이 아니라 잰 값을 넣어야 합니다.

이 값으로 계산하면 25만 건에서 219, 41만 6천 건에서 118이 나오고, 계산에 쓰지 않은 두 점의 실제 결과도 219와 118입니다.

보드에서는 이렇게 씁니다.

1. `CYCCNT`로 ISR과 처리 함수의 cycle을 잽니다. 재는 법은 [앞 편](/blog/embedded/performance-engineering/part3-05-interrupt-latency)에 있습니다. ISR 쪽에는 진입·복귀 비용도 더합니다.
2. 두 문턱을 구하고, 장치가 낼 수 있는 **최대** 빈도와 비교합니다. 평균이 아니라 최대여야 합니다.
3. 최대 빈도가 첫 문턱보다 충분히 낮으면 지금 구조로 됩니다. 다른 일에 CPU의 절반을 남기고 싶다면 문턱도 절반으로 잡습니다.
4. 넘거나 여유가 모자라면 아래 표에서 고릅니다.

1 Mbps UART로 연습해 봅시다. 한 바이트가 10비트이므로 최대 빈도는 초당 10만 건입니다. 재 보니 `C_isr`가 4 µs, `C_main`이 2 µs였다고 **가정**하면 첫 문턱은 1 / 6 µs = 초당 약 16만 7천 건입니다. 무너지지는 않지만, CPU의 절반을 남기려면 기준이 8만 3천 건이라 여유가 모자랍니다. ISR만으로 CPU의 40%를 쓰므로 표의 첫 줄, DMA를 고릅니다.

| 상황 | 고를 방법 | 정해야 할 값 |
|---|---|---|
| 최대 빈도가 문턱보다 낮고, 인터럽트에 드는 시간만 줄이고 싶다 | coalescing이나 DMA | 첫 이벤트가 기다려도 되는 시간 |
| 거둘 데이터가 있고 최대 빈도가 문턱을 넘는다 | 마스크 + poll | budget = 다른 일이 기다려도 되는 시간 ÷ 한 건의 시간 |
| 거둘 데이터가 없는 인터럽트가 몰린다 | 횟수 제한 | 시간 창 × 이 인터럽트에 내줄 CPU 비율 ÷ C_isr 이하의 횟수 |
| 더 급한 인터럽트가 폭주 때문에 늦는다 | 급한 쪽의 우선순위를 더 높여 선점하게 하기([3-05](/blog/embedded/performance-engineering/part3-05-interrupt-latency)) | 폭주하는 인터럽트의 우선순위를 낮게 |

세 방법은 함께 쓸 수 있습니다. 실제 NIC 드라이버는 coalescing으로 평소 인터럽트를 줄이고, 몰릴 때는 NAPI로 버팁니다.

## 전체 코드로 재현하기

코드를 돌리지 않는다면 [정리](#정리)로 넘어가도 됩니다. 아래 네 파일을 한 폴더에 둡니다. Arm GNU GCC 16.2.0과 QEMU 11.2.0에서 확인했고, 두 프로그램 모두 1분 안에 끝납니다. `-icount` 덕분에 다시 돌려도 결과가 같습니다. 컴파일러 버전이 다르면 명령 수가 달라져 숫자는 조금 바뀝니다.

```bash title="run.sh"
arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -O2 -Wall -Wextra -ffreestanding -nostdlib \
  -Wl,--section-start=.vec=0,-Ttext=0x100,-Tdata=0x20000000,-Tbss=0x20001000,-e,reset \
  -o $1.elf $1.c
qemu-system-arm -M mps2-an386 -icount shift=3 -nographic -monitor none -serial none \
  -semihosting-config enable=on,target=native -kernel $1.elf
```

`sh run.sh storm`과 `sh run.sh rearm`으로 실행합니다. `storm`은 방법마다 한 줄을 찍습니다. `arg`는 묶는 개수·제한 횟수·budget이고, `offered`·`done`·`irqs`는 초당 천 건 단위입니다. `wasted`는 받은 뒤 버린 수, `ringdrop`은 장치가 버린 수로 20 ms 동안의 합입니다. 50만 건 부분은 이렇게 나옵니다.

```text
mode  arg  offered  done  irqs  stall_us  wasted  ringdrop
isr    0      500    68   500        15    8570         0
coal    8      500   152    62        22    6887         0
limit   50      500   200   204        16       0      5879
limit  100      500   143   404        16    5074      1931
poll    8      500   280     0        28       0      4325
poll   64      500   282     0       226       0      4291
```

```c title="event.h"
#include <stdint.h>

#define REG(a)      (*(volatile uint32_t *)(a))
#define T0_CTRL     REG(0x40000000u)        /* event source, IRQ 8 */
#define T0_VALUE    REG(0x40000004u)
#define T0_RELOAD   REG(0x40000008u)
#define T0_INTCLR   REG(0x4000000Cu)
#define T1_CTRL     REG(0x40001000u)        /* free-running 25 MHz clock */
#define T1_VALUE    REG(0x40001004u)
#define T1_RELOAD   REG(0x40001008u)
#define NVIC_ISER0  REG(0xE000E100u)
#define NVIC_ICER0  REG(0xE000E180u)
#define NVIC_ICPR0  REG(0xE000E280u)
#define RX_IRQ      (1u << 8)

enum { RING = 64 };

static inline uint32_t now(void) { return ~T1_VALUE; }
static inline void burn(uint32_t n) {           /* run n instructions */
    n /= 2;
    __asm__ volatile("1: subs %0, #1\n bne 1b" : "+r"(n) :: "cc");
}

/* The device: one event every `period` ticks into a ring of 64 slots. */
static uint32_t period, test_ticks, t_start, seen, ring, ring_drop;

static void device_start(uint32_t p, uint32_t ticks, uint32_t per_irq) {
    NVIC_ICER0 = RX_IRQ; T0_CTRL = 0; T0_INTCLR = 1; NVIC_ICPR0 = RX_IRQ;
    period = p; test_ticks = ticks;
    seen = ring = ring_drop = 0;
    T0_RELOAD = T0_VALUE = p * per_irq - 1;     /* interrupt every per_irq events */
    t_start = now();
    T0_CTRL = 9;                                /* timer on, interrupt on */
    NVIC_ISER0 = RX_IRQ;
}
static int test_over(void) { return now() - t_start >= test_ticks; }

static int ring_pop(void) {
    if (test_over()) return 0;
    uint32_t arrived = (now() - t_start) / period;
    ring += arrived - seen;
    seen = arrived;
    if (ring > RING) { ring_drop += ring - RING; ring = RING; }
    if (!ring) return 0;
    ring--;
    return 1;
}

/* Print through semihosting. */
static void sh(uint32_t op, const void *arg) {
    register uint32_t r0 __asm__("r0") = op;
    register const void *r1 __asm__("r1") = arg;
    __asm__ volatile("bkpt 0xab" : "+r"(r0) : "r"(r1) : "memory");
}
static void num(uint32_t v, int w) {
    char b[13]; int i = 12; b[i] = 0;
    do { b[--i] = (char)('0' + v % 10); v /= 10; } while (v);
    while (12 - i < w) b[--i] = ' ';
    sh(4, b + i);
}

static void finish(void) { sh(0x18, (void *)0x20026); for (;;) { } }

int main(void);
void rx_irq(void);
void reset(void) { T1_RELOAD = T1_VALUE = 0xffffffffu; T1_CTRL = 1; main(); finish(); }
static void hang(void) { sh(4, "FAULT\n"); finish(); }
__attribute__((section(".vec"), used)) void *const vec[16 + 9] = {
    [0] = (void *)0x20400000, [1] = reset, [2] = hang, [3] = hang, [16 + 8] = rx_irq,
};
```

```c title="storm.c"
#include "event.h"

enum { BACKLOG = 64, WINDOW = 6250 /* 250 us */ };
enum mode { ISR_ALL, COALESCE, LIMIT, POLL };

static volatile uint32_t backlog, irqs, wasted, masked, poll_due;
static uint32_t mode, limit, budget, win_start, win_count, done;

static void rx_work(void)      { burn(100); }   /* copy one event out */
static void process_work(void) { burn(300); }   /* what we actually want */

void rx_irq(void) {
    burn(22);                                   /* entry 12 + exit 10 */
    irqs++;
    T0_INTCLR = 1;
    if (mode == POLL) {
        NVIC_ICER0 = RX_IRQ;                    /* mask, leave the rest */
        poll_due = 1;
        return;
    }
    if (mode == LIMIT) {
        if (now() - win_start >= WINDOW) { win_start = now(); win_count = 0; }
        if (++win_count > limit) {              /* over the quota */
            NVIC_ICER0 = RX_IRQ;
            masked = 1;
            return;
        }
        if (!ring_pop()) return;
        rx_work();
        if (backlog < BACKLOG) backlog++; else wasted++;
        return;
    }
    while (ring_pop()) {
        rx_work();
        if (backlog < BACKLOG) backlog++;
        else wasted++;                          /* work thrown away */
    }
}

static void main_loop_once(void) {
    if (mode == POLL) {
        if (!poll_due) return;
        uint32_t n = 0;
        while (n < budget && ring_pop()) { rx_work(); process_work(); done++; n++; }
        if (n < budget) {                       /* ring is empty */
            poll_due = 0;
            NVIC_ISER0 = RX_IRQ;
        }
        return;
    }
    if (masked && now() - win_start >= WINDOW) { masked = 0; NVIC_ISER0 = RX_IRQ; }
    if (backlog) {
        NVIC_ICER0 = RX_IRQ; __asm__ volatile("dsb\n isb");      /* ISR also writes backlog */
        backlog--;
        if (!masked) NVIC_ISER0 = RX_IRQ;
        process_work();
        done++;
    }
}

static void run(uint32_t m, uint32_t p, uint32_t arg) {
    static const char *const name[] = {"isr", "coal", "limit", "poll"};
    mode = m; budget = limit = arg;
    backlog = irqs = wasted = masked = poll_due = win_count = done = 0;
    device_start(p, 500000, m == COALESCE ? arg : 1);           /* 20 ms */
    win_start = t_start;
    uint32_t last = t_start, gap = 0;
    int over;
    do {
        over = test_over();
        if (!over) main_loop_once();
        uint32_t t = now();
        if (t - last > gap) gap = t - last;
        last = t;
    } while (!over);
    NVIC_ICER0 = RX_IRQ;
    sh(4, name[m]); num(arg, 5);
    num(25000 / p, 9);                          /* offered, k/s */
    num(done / 20, 6); num(irqs / 20, 6);       /* finished, interrupts, k/s */
    num(gap / 25, 10);                          /* longest stall of main, us */
    num(wasted, 8); num(ring_drop, 10); sh(4, "\n");
}

int main(void) {
    static const uint16_t per[] = {500, 250, 125, 100, 80, 60, 50, 40, 30, 25, 20};
    sh(4, "mode  arg  offered  done  irqs  stall_us  wasted  ringdrop\n");
    for (unsigned i = 0; i < 11; i++) {
        run(ISR_ALL, per[i], 0);
        run(COALESCE, per[i], 8);
        run(LIMIT, per[i], 50);
        run(LIMIT, per[i], 100);
        run(POLL, per[i], 8);
        run(POLL, per[i], 64);
    }
    return 0;
}
```

```c title="rearm.c"
#include "event.h"

static volatile uint32_t poll_due;
static uint32_t recheck, stuck, done, seed;

static uint32_t rnd(void) { seed ^= seed << 13; seed ^= seed >> 17; seed ^= seed << 5; return seed; }

static void rx_mask(void)   { T0_CTRL = 1; }    /* events now leave no flag */
static void rx_unmask(void) { T0_CTRL = 9; }

void rx_irq(void) {
    T0_INTCLR = 1;
    rx_mask();
    poll_due = 1;
}

static int ring_has_work(void) {
    if (!ring_pop()) return 0;
    ring++;                                     /* only looking */
    return 1;
}

static void poll(void) {
    for (;;) {
        while (ring_pop()) { burn(100 + (rnd() & 1022)); done++; }
        poll_due = 0;
        rx_unmask();
        if (!recheck || !ring_has_work()) return;
        rx_mask();                              /* something slipped in */
        poll_due = 1;
    }
}

/* Work is waiting, but no interrupt is coming for it. */
static void check(void) {
    if (poll_due || !ring_has_work()) return;
    burn(100);
    if (!poll_due) { stuck++; while (!poll_due && !test_over()) { } }
}

static void run(uint32_t p, uint32_t again) {
    recheck = again; seed = 1;
    poll_due = stuck = done = 0;
    device_start(p, 2500000, 1);                /* 100 ms */
    while (!test_over()) { if (poll_due) poll(); else check(); }
    NVIC_ICER0 = RX_IRQ;
    sh(4, again ? "unmask+recheck" : "unmask        ");
    num(25000 / p, 6); num(done, 8); num(stuck, 8); sh(4, "\n");
}

int main(void) {
    static const uint16_t per[] = {1000, 500, 250, 200};
    sh(4, "order          k/s  events   stuck\n");
    for (unsigned i = 0; i < 4; i++) { run(per[i], 0); run(per[i], 1); }
    return 0;
}
```

## 정리

- ISR에서 다 받는 구조는 한계를 넘으면 처리량이 유지되지 않고 0으로 떨어집니다. 받는 데 쓴 CPU가 모두 버려지기 때문입니다.
- coalescing은 무너지는 지점을 뒤로 미룰 뿐, 없애지는 못합니다.
- 횟수 제한은 받기와 처리를 합친 시간으로 정합니다. 너무 크게 잡으면 다시 무너집니다.
- 마스크 + poll은 넘친 이벤트를 장치가 버리게 해서 최대 처리량을 지킵니다. budget으로 다른 일의 대기 시간을 정하고, 인터럽트를 다시 연 뒤에는 한 번 더 확인합니다.
- `C_isr`와 `C_main`을 재면 꺾이는 곳과 0이 되는 곳을 미리 계산할 수 있습니다.

poll로 바꾸면 이제 장치 레지스터를 반복해서 읽게 됩니다. 읽기만 해도 상태가 지워지는 레지스터라면 문제가 됩니다. 다음 [MMIO 편](/blog/embedded/performance-engineering/part3-07-mmio)에서 봅니다.

## 관련 항목

- [3-05: 인터럽트 지연 시간](/blog/embedded/performance-engineering/part3-05-interrupt-latency) — 인터럽트 하나의 진입 비용과 재는 법
- [Modern Recipes 11-08: DMA 완료 통지](/blog/embedded/modern-recipes/part11-08-dma-completion) — NAPI poll 함수를 실제 드라이버로 보고, coalescing 값을 바꿔 봅니다
- [Modern Recipes 7-13: IRQ affinity](/blog/embedded/modern-recipes/part7-13-irq-affinity) — 인터럽트를 여러 CPU로 나누기
- [Modern Recipes 10-07: 인터럽트 디버깅](/blog/embedded/modern-recipes/part10-07-interrupt-debugging) — 상태 비트를 지우지 않아 인터럽트가 끝없이 걸리는 경우
- [Practical RTOS Internals 1-05: 인터럽트와 RTOS](/blog/embedded/rtos/practical-internals/part1-05-interrupts-rtos) — 방법 3의 메인 루프 자리에 태스크를 두는 구조

## 참고 자료

- Jeffrey C. Mogul, K. K. Ramakrishnan, [Eliminating Receive Livelock in an Interrupt-driven Kernel](https://www.usenix.org/publications/library/proceedings/sd96/full_papers/mogul.ps), USENIX 1996 Annual Technical Conference (PostScript)
- Linux v6.12: [`napi.rst`](https://github.com/torvalds/linux/blob/v6.12/Documentation/networking/napi.rst), [`scaling.rst`](https://github.com/torvalds/linux/blob/v6.12/Documentation/networking/scaling.rst)(RSS), [`sysctl/net.rst`](https://github.com/torvalds/linux/blob/v6.12/Documentation/admin-guide/sysctl/net.rst), [`ip-sysctl.rst`](https://github.com/torvalds/linux/blob/v6.12/Documentation/networking/ip-sysctl.rst), [`spurious.c`](https://github.com/torvalds/linux/blob/v6.12/kernel/irq/spurious.c), [`virtio_net.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/net/virtio_net.c), [`virtio_ring.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/virtio/virtio_ring.c)
- QEMU v11.2.0: [`-icount` 설명](https://github.com/qemu/qemu/blob/v11.2.0/qemu-options.hx#L5367), [`cmsdk-apb-timer.c`](https://github.com/qemu/qemu/blob/v11.2.0/hw/timer/cmsdk-apb-timer.c)
- `ethtool(8)` man page (Debian 13)
