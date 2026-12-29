---
title: "TSN 스케줄링 메커니즘 — Qbv·Qbu·gPTP 동기화 분석"
slug: "embedded/protocols/industrial-ethernet/chapter09-tsn-scheduling"
date: 2026-05-13T09:09:00
updated: 2026-12-07T09:00:00+09:00
description: "1 ms마다 프레임 네 개를 보내는 포트의 시간표를 계산하고, 프로그램이 준비되는 시각에 맞춰 창을 옮긴 뒤 Linux taprio에 넣습니다. 커널이 거부하는 조합과 늦을 때 볼 곳도 정리합니다."
series: "Industrial Ethernet 심화"
seriesOrder: 9
tags: [tsn, qbv, qbu, ptp, scheduling, gcl, ilp, cnc]
draft: false
topics: ["embedded", "embedded/protocols"]
---

## 한 줄 요약

> **시간표는 케이블의 계산만으로 정하지 않습니다.** 프레임이 언제 준비되는지를 먼저 재고, 그 시각 뒤에 창을 엽니다. 창이 아무리 정확해도 프레임이 늦게 도착하면 한 주기를 통째로 기다립니다.

제어 프로그램이 1 ms마다 깨어나 프레임 네 개를 보냅니다. 링크는 1 Gbit/s이고, 같은 포트로 로그와 사진도 나갑니다. [Ch 8](/blog/embedded/protocols/industrial-ethernet/chapter08-tsn)에서 본 Qbv 게이트로 이 네 프레임의 시간을 비워 두려고 합니다. **몇 μs를, 주기의 어디에 비워야 할까요?**

Ch 8은 여러 포트를 지나는 명령이 어떤 기능을 필요로 하는지를 골랐습니다. 이 장은 포트 하나로 좁혀서 시간표를 계산하고 Linux `taprio`에 넣습니다. 네 프레임은 traffic class 1(TC1), 나머지는 TC0으로 나눕니다. Traffic class는 출력 포트가 우선순위에 따라 나누는 줄입니다.

계산과 비교는 글 끝의 Python 모델로 했습니다. `taprio` 설정은 Debian 12 가상 머신(커널 6.1.0-56-arm64, iproute2 6.1.0)의 가상 케이블 veth에서 실행한 기록이고, 동작 설명은 Linux v6.12의 [`sch_taprio.c`](https://github.com/torvalds/linux/blob/v6.12/net/sched/sch_taprio.c)와 iproute2 v6.12.0의 [`tc-taprio(8)`](https://git.kernel.org/pub/scm/network/iproute2/iproute2.git/tree/man/man8/tc-taprio.8?h=v6.12.0)을 따릅니다. 실제 네트워크 카드의 송신 시각은 재지 않았습니다.

모델에는 가정이 하나 있습니다. 포트는 **앞 프레임이 케이블을 다 지난 뒤에** 다음 프레임을 고릅니다. 케이블 바로 앞에 게이트가 있는 하드웨어가 이렇게 움직입니다. 커널이 게이트를 여닫는 소프트웨어 모드는 다릅니다. 그 차이는 [아래](#소프트웨어-모드는-이미-넘긴-프레임을-세지-않는다)에서 같은 모델로 봅니다.

## 한 포트의 시간 예산

먼저 창의 길이를 정합니다. 프레임은 FCS(Frame Check Sequence)까지 256바이트입니다. 케이블에서는 앞의 preamble 8바이트와 프레임 사이 간격 12바이트가 더 필요하므로, 하나에 (256 + 8 + 12) × 8 = 2208 ns입니다. 네 개는 8832 ns입니다. 창을 12 μs로 잡으면 3168 ns가 남습니다.

다음은 창 앞입니다. TC0의 1522바이트 프레임이 창이 열리기 직전에 출발하면 12,336 ns 동안 케이블을 차지합니다. 그래서 그보다 긴 16 μs 동안은 아무것도 출발시키지 않습니다. 이 구간이 guard band입니다.

| 구간 | 기간 | 게이트 | 목적 |
|---|---:|---:|---|
| 0~12 μs | 12,000 ns | `0x02` | TC1만 보냄 |
| 12~984 μs | 972,000 ns | `0x01` | TC0만 보냄 |
| 984~1000 μs | 16,000 ns | `0x00` | 다음 창 앞의 guard band |

게이트 값의 비트 번호가 traffic class 번호입니다. 이 목록이 GCL(Gate Control List)입니다. guard band는 **보호할 창의 앞**, 여기서는 주기의 끝에 있어야 합니다. TC1 창 바로 뒤에 두면 주기 경계를 넘어오는 프레임을 막지 못합니다.

```text
$ python3 tsn_port.py check
window  12000 ns, four frames need   8832 ns: ok
guard   16000 ns, longest frame is  12336 ns: ok
the last frame may start at 9792 ns, so all four must be queued by 3168 ns after TC1 opens
$ python3 tsn_port.py check --mbps 100
window  12000 ns, four frames need  88320 ns: TOO SHORT
guard   16000 ns, longest frame is 123360 ns: TOO SHORT
the last frame may start at -10080 ns, so all four must be queued by -76320 ns after TC1 opens
```

100 Mbit/s로 바꾸면 모두 열 배가 걸려 창도 guard band도 모자랍니다. 자동 협상이 낮은 속도로 떨어지면 같은 시간표가 무너진다는 뜻입니다. 링크 속도도 시간표의 입력으로 보고 감시합니다. v6.12의 taprio는 링크 속도가 바뀌면 창마다 들어갈 수 있는 최대 길이를 다시 계산하고, 그보다 긴 프레임은 큐에 넣을 때 버립니다. 100 Mbit/s에서 12 μs는 150바이트이므로, 이 장의 256바이트 프레임은 늦는 것이 아니라 모두 사라집니다.

프레임 선점(Qbu)을 함께 쓰면 guard band를 줄일 수 있습니다. 큰 프레임을 중간에서 끊을 수 있으면 기다리는 길이가 143바이트, 1.144 μs로 줄기 때문입니다. 양쪽 장치가 모두 지원하고 실제로 켜졌을 때만 그렇습니다. 확인하는 법은 [Ch 8의 Qbu 절](/blog/embedded/protocols/industrial-ethernet/chapter08-tsn#qbu와-8023br-프레임-선점)에 있습니다.

## 창을 언제 열까

위 계산의 마지막 줄에 조건이 하나 있었습니다. 네 프레임이 **창이 열리고 3168 ns 안에** 큐에 들어와 있어야 합니다. 프로그램이 주기 시작에 깨어나 값을 계산하고 `send()`를 부른다면 이 시간 안에 끝날까요? 프로그램이 늦는 최대 시간(μs)을 `--ready`로 바꿔 봅니다.

```text
$ python3 tsn_port.py run --ready 3
0 of 20000 frames missed their cycle, worst 11.8 us, TC0 ran 0 ns into the TC1 window
$ python3 tsn_port.py run --ready 5
1846 of 20000 frames missed their cycle, worst 1002.2 us, TC0 ran 0 ns into the TC1 window
$ python3 tsn_port.py run --ready 80
19305 of 20000 frames missed their cycle, worst 1008.8 us, TC0 ran 0 ns into the TC1 window
```

3 μs까지는 모두 제때 나가고, 5 μs부터 일부가 다음 주기로 밀립니다. 늦은 프레임은 2 μs 늦는 것이 아니라 약 1 ms 늦습니다. 80 μs면 거의 모두 한 주기를 기다립니다. Linux 프로그램이 깨어나는 데만 수십 μs가 걸릴 수 있다는 것을 생각하면 이쪽이 현실에 가깝습니다. [Ch 11](/blog/embedded/protocols/industrial-ethernet/chapter11-linux-realtime)의 가상 머신에서는 평균만 약 80 μs였고 최댓값은 훨씬 컸습니다.

![주기 시작에 창을 열면 80 μs 뒤에 준비된 프레임이 다음 주기의 창까지 기다린다. 창을 80 μs 뒤에 열면 준비된 프레임이 바로 나간다. 길이는 비례하지 않음](/images/blog/industrial-ethernet/diagrams/ch09-open-when-ready.svg)

고치는 방법은 둘입니다. 창을 80 μs 넓히거나, 창을 80 μs 뒤로 옮깁니다.

```text
$ python3 tsn_port.py run --ready 80 --window 92
0 of 20000 frames missed their cycle, worst 88.8 us, TC0 ran 0 ns into the TC1 window
$ python3 tsn_port.py run --ready 80 --open 80
0 of 20000 frames missed their cycle, worst 88.8 us, TC0 ran 0 ns into the TC1 window
```

둘 다 한 프레임도 놓치지 않고 가장 늦은 프레임도 같습니다. 하지만 TC1 창이 차지하는 시간은 넓히면 주기의 9.2%이고, 옮기면 1.2% 그대로입니다. guard band 1.6%는 어느 쪽이든 더 듭니다. 그래서 **길이는 케이블 계산으로, 위치는 프로그램의 측정값으로** 정합니다. 80은 예로 든 값입니다. 자기 제어기에서 주기 시작부터 `send()`가 끝날 때까지를 부하를 건 상태로 재고, 그 최댓값에 여유를 더해 넣습니다.

창을 옮겨서는 해결되지 않는 경우도 있습니다. 최댓값이 주기에 가깝거나 한계 없이 커진다면 먼저 프로그램 쪽을 고쳐야 합니다. 결과가 88.8 μs보다 빨리 필요하다면, 이번 주기에 계산한 값을 다음 주기 시작 전에 미리 큐에 넣는 방법을 씁니다. 이때는 창을 주기 시작에 열어도 됩니다. 대신 값이 한 주기 오래된 것입니다.

## taprio에 넣기

qdisc(queueing discipline)는 커널이 보낼 프레임을 줄 세우고 꺼내는 규칙이고, taprio는 그 가운데 하나입니다. `tc` 명령으로 네트워크 장치에 붙입니다. 송신 큐를 네 개로 만든 veth(`ip link add tsn0 numtxqueues 4 ... type veth ...`)에 앞의 시간표를 넣은 기록입니다.

```bash
tc qdisc replace dev tsn0 parent root handle 100 taprio \
  num_tc 2 \
  map 0 0 0 0 0 0 0 1 0 0 0 0 0 0 0 0 \
  queues 1@0 1@1 \
  base-time 200 \
  sched-entry S 02 12000 \
  sched-entry S 01 972000 \
  sched-entry S 00 16000 \
  clockid CLOCK_TAI
```

`map`은 커널이 패킷마다 붙이는 priority 0~15를 traffic class로 바꾸는 표입니다. 프로그램은 소켓 옵션 `SO_PRIORITY`로 이 값을 정합니다. 여기서는 7만 TC1입니다. `socket(7)`에 따르면 0~6 밖의 값에는 `CAP_NET_ADMIN` 권한이 필요합니다. 권한이 없으면 `setsockopt()`가 실패하고 프레임은 TC0으로 나가므로 반환값을 확인합니다. `queues 1@0 1@1`은 TC0에 큐 0을, TC1에 큐 1을 줍니다. priority 7과 0으로 프레임을 1000개씩 보내고 통계를 읽었습니다.

```text
# tc -s qdisc show dev tsn0
qdisc taprio 100: root refcnt 5 tc 2 map 0 0 0 0 0 0 0 1 0 0 0 0 0 0 0 0
queues offset 0 count 1 offset 1 count 1
clockid TAI	base-time 200 cycle-time 1000000 cycle-time-extension 0
	index 0 cmd S gatemask 0x2 interval 12000
	index 1 cmd S gatemask 0x1 interval 972000
	index 2 cmd S gatemask 0 interval 16000

 Sent 512070 bytes 2001 pkt (dropped 0, overlimits 0 requeues 0)
...
qdisc pfifo 0: parent 100:2 limit 1000p
 Sent 256000 bytes 1000 pkt (dropped 0, overlimits 0 requeues 0)
...
qdisc pfifo 0: parent 100:1 limit 1000p
 Sent 256070 bytes 1001 pkt (dropped 0, overlimits 0 requeues 0)
```

`100:2`가 TC1의 큐이고 정확히 1000개가 지났습니다. 매핑이 맞는지는 이 숫자로 확인합니다. 통계의 256바이트에는 FCS가 없으므로 앞에서 계산한 프레임보다 4바이트 긴 프레임입니다. 매핑을 보는 데는 차이가 없습니다. `100:1`에 하나 더 있는 70바이트는 이 시험이 보내지 않은 프레임입니다. VLAN의 우선순위 PCP(Priority Code Point)는 이 priority와 별개입니다. 스위치가 PCP를 본다면 `ip link ... egress-qos-map`으로 둘을 이어 주고, 캡처로 실제 PCP를 확인합니다.

### 창을 옮기려면 base-time을 바꾼다

`base-time`은 시간표가 시작하는 기준 시각입니다. 과거여도 됩니다. 커널의 `taprio_get_start_time()`은 `n = (now - base) / cycle`을 구해 `base + (n + 1) × cycle`에서 시작합니다. 그래서 중요한 것은 값 자체가 아니라 **주기로 나눈 나머지**입니다. 프로그램이 `CLOCK_TAI`의 1 ms 배수마다 깨어난다면, `base-time 80000`이 창을 80 μs 뒤로 옮깁니다. 목록은 그대로 둡니다.

프로그램도 같은 시계의 같은 배수에서 깨어나야 합니다. `CLOCK_MONOTONIC`으로 깨어나거나 "이전 시각에서 1 ms 뒤"로만 반복하면, 프로그램과 창의 간격이 시작할 때마다 달라집니다. 잘 되다가 재시작한 뒤에 한 주기씩 늦는다면 이것을 의심합니다.

### 커널이 재는 길이에 24바이트를 더한다

소프트웨어 taprio는 프레임을 꺼낼 때 지금 시각에 그 프레임의 길이를 더해, 창이 닫히기 전에 끝나지 않으면 꺼내지 않습니다. 그런데 커널이 아는 길이에는 preamble 8, FCS 4, 간격 12바이트가 빠져 있습니다. 1 Gbit/s에서 192 ns입니다. guard band를 없애고 창을 9 μs로 빠듯하게 잡아 차이를 봅니다. 여기서도 프레임은 하나가 끝난 뒤에 다음 것을 고릅니다.

```text
$ python3 tsn_port.py run --window 9 --guard 0
18 of 20000 frames missed their cycle, worst 9.0 us, TC0 ran 184 ns into the TC1 window
$ python3 tsn_port.py run --window 9 --guard 0 --stab 24
0 of 20000 frames missed their cycle, worst 8.8 us, TC0 ran 0 ns into the TC1 window
```

첫 실행에서는 TC0 프레임이 창을 184 ns 침범했고, 그 때문에 TC1 프레임 18개가 주기를 놓쳤습니다. `stab overhead 24`는 커널이 계산하는 길이에 24바이트를 더하는 옵션으로, `tc-taprio(8)`의 예제에도 들어 있습니다. 물리 포트에 쓸 명령은 이렇게 됩니다.

```bash title="taprio-shifted.sh"
tc qdisc replace dev eth0 parent root handle 100 stab overhead 24 taprio \
  num_tc 2 \
  map 0 0 0 0 0 0 0 1 0 0 0 0 0 0 0 0 \
  queues 1@0 1@1 \
  base-time 80000 \
  sched-entry S 02 12000 \
  sched-entry S 01 972000 \
  sched-entry S 00 16000 \
  clockid CLOCK_TAI
```

앞의 veth 기록에는 `stab`이 없고, 이 명령은 실행하지 않은 구성 예입니다. veth에서는 커널이 링크 속도를 10 Gbit/s로 보고 길이를 계산합니다. 그래서 veth에서 잘 된다고 1 Gbit/s 포트에서도 창이 맞는다고 할 수 없습니다.

### 소프트웨어 모드는 이미 넘긴 프레임을 세지 않는다

커널은 꺼낸 프레임을 카드에 넘기고 곧바로 다음 프레임을 봅니다. `taprio_dequeue_from_txq()`가 확인하는 것은 게이트가 열려 있는지, 지금부터 **이 프레임 하나**가 창 안에 끝나는지, 이 창에서 꺼낸 바이트의 합이 창의 길이만큼을 넘지 않는지입니다. 카드에 이미 넘긴 프레임이 케이블을 얼마나 차지할지는 계산에 없습니다. TC0의 1522바이트 프레임 열 개가 창이 닫히기 14 μs 전에 한꺼번에 들어온 경우를, 하나씩 고르는 포트와 모두 받아 두는 카드로 비교합니다. 24바이트 보정과 16 μs guard band는 둘 다 있습니다.

```text
$ python3 tsn_port.py burst --ready 5 --stab 24
frame by frame  TC0:  1 of 10 pass,      0 ns into the TC1 window; TC1 ready at 5000 ns: 3 of 4 pass
all at once     TC0: 10 of 10 pass,  93360 ns into the TC1 window; TC1 ready at 5000 ns: 4 of 4 pass
```

하나씩 고르면 한 개만 나가고 나머지는 다음 창을 기다립니다. 한꺼번에 넘기면 열 개가 모두 검사를 통과해, 뒤의 프레임들이 TC1 창을 덮고도 한참 더 나갑니다. guard band는 마지막에 출발하는 프레임 하나를 막을 길이이지, 카드에 쌓인 프레임을 막을 길이가 아닙니다. TC1 쪽의 숫자도 달라집니다. 5 μs에 준비된 프레임이 하나씩 고르면 세 개만 나가지만, 한꺼번에 넘기면 네 개가 모두 통과하고 마지막 것은 창이 닫힌 뒤에 케이블을 지납니다. 3168 ns는 네 프레임이 창 안에서 **끝나게** 하는 설계 조건이고, 소프트웨어 모드가 그 조건을 강제하지는 않습니다.

이 비교의 아래 줄은 카드가 프레임을 제한 없이 받아 주는 극단입니다. 실제로 몇 개를 미리 받는지는 드라이버와 카드가 정합니다. full offload는 게이트를 카드의 큐와 케이블 사이로 옮기므로, 카드에 쌓인 TC0 프레임도 창이 닫히면 멈춥니다.

## 세 가지 모드

지금까지는 커널이 타이머로 게이트를 여닫는 소프트웨어 모드였습니다. 게이트를 누가 여닫느냐에 따라 모드가 셋입니다.

| 모드 | 설정 | 송신 시각을 지키는 것 | 고르는 경우 |
|---|---|---|---|
| software | `flags` 없음, `clockid` | 커널 타이머 | 매핑과 시간표를 시험할 때. 타이머가 늦는 만큼 창도 늦음 |
| txtime-assist | `flags 0x1`, `txtime-delay`, `clockid` | 프레임마다 적은 송신 시각. ETF qdisc가 정렬하고, 지원하는 카드가 그 시각에 보냄 | 카드가 launch time은 지원하지만 게이트는 없을 때. ETF를 붙인 큐만 시각을 지킴 |
| full offload | `flags 0x2` | 카드가 자기 시계로 GCL을 실행 | 창이 몇 μs로 좁을 때. TC0까지 하드웨어가 막음 |

12 μs 창을 실제로 지키려면 full offload를 먼저 봅니다. 소프트웨어 모드는 qdisc에서 꺼내는 시각만 정합니다.

### full offload는 카드의 시계를 쓴다

같은 시간표에 `flags 0x2`를 주면 veth에서는 거부됩니다.

```text
Error: Device does not have a PTP clock.
```

카드가 PHC(PTP Hardware Clock)라는 자기 시계로 게이트를 돌리기 때문입니다. 같은 이유로 `clockid`를 함께 주면 `The 'clockid' cannot be specified for full offload`로 거부됩니다. PHC가 있는지는 `ethtool -T`로 봅니다. PHC가 있다고 full offload도 된다는 뜻은 아닙니다. 드라이버가 taprio offload를 구현했는지는 명령을 넣어 봐야 압니다.

### txtime-assist는 두 시간을 맞춰야 한다

taprio가 프레임마다 송신 시각을 적고, ETF(Earliest TxTime First)가 그 시각 순서로 내보냅니다. veth에서 확인한 기록입니다.

```text
# tc qdisc replace dev tsn0 parent 100:2 etf clockid CLOCK_TAI delta 200000 offload skip_sock_check
Error: Specified device does not support ETF offload.
# tc qdisc replace dev tsn0 parent 100:2 etf clockid CLOCK_TAI delta 200000 skip_sock_check
# tc -d qdisc show dev tsn0
qdisc taprio 100: root refcnt 5 tc 2 map 0 0 0 0 0 0 0 1 0 0 0 0 0 0 0 0
queues offset 0 count 1 offset 1 count 1
clockid TAI flags 0x1 txtime delay 200000	base-time 200 cycle-time 1000000 cycle-time-extension 0
...
qdisc etf 8002: parent 100:2 clockid TAI delta 200000 offload off deadline_mode off skip_sock_check on
```

`offload`는 카드가 적힌 시각에 보내는 기능이라 veth에는 없습니다. 없으면 ETF는 커널 타이머로 꺼내는 시각만 맞춥니다.

이 모드에서는 taprio가 게이트를 닫아 막지 않습니다. v6.12의 코드는 `txtime-assist`일 때 게이트와 길이 검사를 건너뛰고, 적어 둔 시각을 ETF가 지킬 것으로 봅니다. 그래서 ETF가 없는 traffic class의 프레임은 적힌 시각과 관계없이 바로 나가 TC1 창에도 들어갑니다. 위 기록은 `100:2`에만 ETF를 붙였지만, 창을 비우려면 TC0의 `100:1`에도 붙여야 합니다.

`txtime-delay`와 `delta`의 관계를 봅니다. taprio는 지금보다 `txtime-delay`만큼 뒤의 시각부터 자리를 찾습니다. ETF는 송신 시각의 `delta` 전에 프레임을 꺼내고, 이미 지난 시각이면 버립니다. 그래서 `txtime-delay`가 `delta`보다 커야 프레임이 ETF에 도착했을 때 아직 꺼낼 시각이 남아 있습니다. 위 기록은 둘이 같아 여유가 0입니다. 실제 카드에서는 다음처럼 차이를 둡니다. 값은 예이고 실행하지 않았습니다.

```bash title="etf-with-delay-margin.sh"
tc qdisc replace dev eth0 parent root handle 100 stab overhead 24 taprio \
  num_tc 2 \
  map 0 0 0 0 0 0 0 1 0 0 0 0 0 0 0 0 \
  queues 1@0 1@1 \
  base-time 380000 \
  sched-entry S 02 12000 \
  sched-entry S 01 972000 \
  sched-entry S 00 16000 \
  flags 0x1 txtime-delay 300000 clockid CLOCK_TAI
for class in 100:1 100:2; do   # TC0 needs ETF too, or it ignores the gates
  tc qdisc replace dev eth0 parent "$class" etf \
    clockid CLOCK_TAI delta 200000 offload skip_sock_check
done
```

대가가 있습니다. 이 설정에서는 프레임이 준비된 뒤 300 μs가 지나야 나갈 수 있습니다. 그래서 창을 준비 시각 80 μs와 `txtime-delay` 300 μs를 더한 380 μs에 열었습니다. `base-time`을 80000으로 두면 80 μs에 준비된 프레임은 다음 주기로 갑니다. 적당한 `txtime-delay`는 ETF의 `dropped`가 늘지 않는 가장 작은 값입니다.

### 커널이 막는 조합

같은 가상 머신에서 잘못된 조합을 넣은 결과입니다.

| 시도 | 커널 6.1의 응답 | 고치는 법 |
|---|---|---|
| `flags 0x3` | `Specified 'flags' are not valid.` | 두 모드 중 하나만 고름 |
| 실행 중에 `flags` 변경 | `Changing 'flags' of a running schedule is not supported.` | root qdisc를 지우고 다시 만듦 |
| software 모드에 `clockid` 없음 | `Specifying a 'clockid' is mandatory.` | `clockid CLOCK_TAI` 추가 |
| `flags` 없이 `txtime-delay` | `txtime-delay can only be set when txtime-assist mode is enabled.` | `flags 0x1` 추가 |
| 큐가 하나인 장치(dummy) | `Multi-queue device is required.` | 송신 큐가 여럿인 장치를 씀. veth는 `numtxqueues`로 만듦 |

메시지는 버전에 따라 바뀝니다. v6.12에서 첫 줄은 `TXTIME_ASSIST and FULL_OFFLOAD are mutually exclusive`입니다. 스크립트는 문구가 아니라 종료 코드로 실패를 판단합니다.

## PHC와 시스템 시계는 따로 맞춥니다

시계가 하나 더 늘었습니다. 프로그램은 시스템 시계로 깨어나는데, full offload의 게이트는 카드의 PHC로 열립니다. 둘이 어긋나면 `base-time`을 아무리 잘 정해도 창이 엉뚱한 곳에 열립니다. 두 단계로 맞춥니다.

1. `ptp4l`이 망의 기준 시계와 PHC를 맞춥니다. TSN에서 쓰는 gPTP(802.1AS) 설정은 LinuxPTP v4.4의 [`configs/gPTP.cfg`](https://github.com/richardcochran/linuxptp/blob/v4.4/configs/gPTP.cfg)에 있습니다. `network_transport L2`, `delay_mechanism P2P`, `transportSpecific 0x1` 같은 항목을 함께 바꾸므로 파일을 통째로 줍니다.
2. `phc2sys`가 PHC와 시스템 시계를 맞춥니다. 망에서 시각을 받는 장치는 PHC가 기준이고, 자기 시스템 시계를 망에 나눠 주는 장치는 반대입니다.

```bash
ptp4l -i eth0 -f /etc/linuxptp/gPTP.cfg -m
phc2sys -s eth0 -c CLOCK_REALTIME -w -m --transportSpecific=1
```

`phc2sys -w`는 `ptp4l`이 준비될 때까지 기다리며 둘이 메시지를 주고받습니다. gPTP는 `transportSpecific`이 1이므로 `phc2sys`에도 같은 값을 줍니다. 이 명령들도 실행하지 않은 구성 예입니다.

`CLOCK_TAI`는 `CLOCK_REALTIME`에 윤초만큼의 차이(2017년부터 37초)를 더한 시계입니다. 커널이 이 차이를 모르면 두 시계가 같은 값을 냅니다. 37초는 1 ms의 배수라서 이 장의 주기에서는 창의 위치가 달라지지 않습니다. 그래서 들키지 않고 넘어가기 쉽지만, 3 ms처럼 37초가 배수로 떨어지지 않는 주기에서는 위치가 틀어집니다. 두 값을 읽어 차이가 37초인지 확인합니다.

```bash
python3 -c "import time; print(round(time.clock_gettime(time.CLOCK_TAI) - time.time()))"
```

## 다음 스위치의 창

프레임이 스위치를 하나 지나면 다음 포트에는 늦게 도착합니다. 다음 포트의 창도 그만큼 뒤에 엽니다. 스위치 안의 지연이 최대 2 μs라고 하면, 첫 프레임이 다 들어오는 (256 + 8) × 8 = 2112 ns를 더해 약 4.1 μs입니다. 여기에 케이블의 전파 지연(1 m에 약 5 ns, 100 m면 약 0.5 μs)이 붙습니다. 케이블이 짧아 무시할 수 있다면 같은 GCL에 `base-time`만 4112 ns 뒤로 옮기면 됩니다. 그리고 두 시계의 오차만큼 창의 양쪽을 넓힙니다. 오차가 여유를 넘으면 어떻게 되는지는 [Ch 8](/blog/embedded/protocols/industrial-ethernet/chapter08-tsn#8021as-시계가-어긋나면-더-나빠진다)에서 봤습니다.

흐름이 하나면 이렇게 손으로 됩니다. 흐름이 여럿이고 서로 다른 포트에서 만나면 손으로 짜기 어렵습니다. 서로 다른 흐름이 같은 링크를 동시에 쓰지 않으면서 각자의 기한을 지키는 시작 시각을 찾는 문제가 됩니다. 이런 문제는 ILP(Integer Linear Programming, 정수 선형 계획)로 풀 수 있습니다. "A가 먼저 또는 B가 먼저"를 0과 1의 변수로 두고 나머지를 부등식으로 적습니다. 주기가 다른 흐름이 섞이면 모든 주기의 최소공배수만큼 펼쳐서 풉니다. 간단한 순차 배치가 실패했다고 해가 없는 것은 아니고, 해를 찾았다고 장치에서 되는 것도 아닙니다. 장치가 받아 주는 GCL 항목 수와 시간의 최소 단위도 조건에 넣어야 합니다.

## 정말 그 시각에 나가는지 확인하기

`tc`가 오류 없이 끝난 것은 시간표를 받아들였다는 뜻일 뿐입니다. 한 단계씩 확인합니다.

| 확인할 것 | 방법 | 통과하면 말할 수 있는 것 |
|---|---|---|
| 매핑 | `tc -s qdisc show`에서 TC1 큐의 개수 | 프레임이 맞는 줄에 섬 |
| 준비 시각 | 프로그램에서 `send()` 뒤의 `CLOCK_TAI`를 주기로 나눈 나머지 기록 | 창이 열리기 전에 준비됨 |
| 시계 | `ptp4l`과 `phc2sys`가 보고하는 오차 | 창이 맞는 곳에 열림 |
| 송신 시각 | 하드웨어로 시각을 찍는 카드나 TAP에서 캡처 | 실제로 창 안에 나감 |

마지막 줄이 유일한 최종 증거입니다. 보내는 컴퓨터의 `tcpdump`는 카드에 넘기기 전의 시각이라 이 용도로 쓸 수 없습니다. 늦는 프레임이 있다면 모양으로 원인을 좁힙니다.

| 증상 | 먼저 볼 것 |
|---|---|
| 가끔 한 주기 가까이 늦음 | 준비 시각의 최댓값. 창보다 늦게 준비되는 주기가 있음 |
| 재시작한 뒤부터 계속 한 주기 늦음 | 프로그램이 깨어나는 시각과 `base-time`의 나머지 |
| 모두 같은 만큼 늦거나 빠름 | PHC와 시스템 시계의 차이, `base-time` |
| 12 μs 안팎으로 늦음 | guard band. 길이를 보지 않는 장치인지, 링크 속도가 맞는지 |
| 수십 μs 늦고 바로 앞에 TC0 프레임이 이어져 있음 | 소프트웨어 모드에서 카드에 먼저 쌓인 프레임. txtime-assist라면 ETF가 없는 traffic class |
| 프레임이 사라짐 | ETF의 `dropped`와 `txtime-delay`가 `delta`보다 큰지. taprio의 `dropped`와 링크 속도 |
| TC1 큐의 개수가 그대로 | `SO_PRIORITY`와 `map` |

## 전체 코드로 재현하기

Python 3만 있으면 됩니다. 위쪽의 프레임 길이와 주기를 자기 값으로 바꿔 씁니다.

<details>
<summary>tsn_port.py</summary>

```python title="tsn_port.py"
#!/usr/bin/env python3
"""tsn_port.py check|run|burst - does a 1 ms gate schedule carry four 256-byte frames on time?
Times in ns. "run": a port that takes the next frame only when the last one has left the cable.
"burst": the same port next to one that takes every frame at once, under the rule of Linux v6.12 software taprio."""
import argparse
import random

L1 = 20                                  # preamble 8 + gap 12, on the wire only
FCS = 4                                  # in the MAC length, but not in the length taprio sees

def parse():
    p = argparse.ArgumentParser()
    p.add_argument("mode", choices=("check", "run", "burst"))
    p.add_argument("--mbps", type=int, default=1000)
    p.add_argument("--open", type=float, default=0, help="us after the cycle start when TC1 opens")
    p.add_argument("--window", type=float, default=12, help="us that TC1 stays open")
    p.add_argument("--guard", type=float, default=16, help="us closed before TC1 opens")
    p.add_argument("--ready", type=float, default=0, help="worst delay of the program in us")
    p.add_argument("--stab", type=int, default=0, help="stab overhead in bytes")
    p.add_argument("--cycles", type=int, default=5000)
    o = p.parse_args()
    o.byte = 8000 / o.mbps
    o.open, o.window, o.guard, o.ready = (round(v * 1000) for v in (o.open, o.window, o.guard, o.ready))
    return o

CYCLE, CRITICAL, COUNT, OTHER = 1_000_000, 256, 4, 1522      # MAC lengths with FCS

def check(o):
    need, guard = COUNT * (CRITICAL + L1) * o.byte, (OTHER + L1) * o.byte
    print(f"window {o.window:6} ns, four frames need {need:6.0f} ns: {'ok' if need <= o.window else 'TOO SHORT'}")
    print(f"guard  {o.guard:6} ns, longest frame is {guard:6.0f} ns: {'ok' if guard <= o.guard else 'TOO SHORT'}")
    print(f"the last frame may start at {o.window - need / COUNT:.0f} ns, so all four must be queued "
          f"by {o.window - need:.0f} ns after TC1 opens")

def run(o):
    """TC0 always has a frame waiting. TC1 gets four frames per cycle, up to --ready us late."""
    rng, now, late, worst, intrusion = random.Random(1), 0.0, 0, 0.0, 0.0
    queue, cycle, other = [], 0, OTHER
    while cycle < o.cycles or queue:
        while cycle < o.cycles and cycle * CYCLE <= now:
            ready = cycle * CYCLE + rng.uniform(0, o.ready)
            queue += [(ready, cycle)] * COUNT
            cycle += 1
        at = (now - o.open) % CYCLE      # 0 = TC1 opens
        in_window = at < o.window
        size = CRITICAL if in_window else other
        left = (o.window if in_window else CYCLE - o.guard) - at
        fits = (size - FCS + o.stab) * o.byte < left             # what taprio compares
        if in_window and queue and queue[0][0] <= now and fits:
            due = queue.pop(0)[1]
            now += (size + L1) * o.byte
            took = now - due * CYCLE
            late, worst = late + (took > o.open + o.window), max(worst, took)
        elif not in_window and fits:
            now += (size + L1) * o.byte
            over = (now - o.open) % CYCLE
            if over < o.window: intrusion = max(intrusion, over)
            other = rng.choice((123, 600, OTHER, OTHER))
        else:                            # nothing may start: go to the next event
            edge = now + (o.window - at if in_window else CYCLE - at)
            waiting = queue[0][0] if in_window and queue and queue[0][0] > now else edge
            now = min(edge, waiting)
    print(f"{late} of {o.cycles * COUNT} frames missed their cycle, worst {worst / 1000:.1f} us, "
          f"TC0 ran {intrusion:.0f} ns into the TC1 window")

def hand_over(o, start, count, mac, opens, closes, at_once):
    """How many of the frames queued at `start` pass the gate, and when does the last one leave the cable?"""
    size, budget, wire, passed = mac - FCS + o.stab, (closes - opens) // o.byte, start, 0
    for _ in range(count):
        now = start if at_once else wire
        if now + size * o.byte >= closes or budget < size:   # taprio does not count frames already handed over
            break
        budget, wire, passed = budget - size, wire + (mac + L1) * o.byte, passed + 1
    return passed, wire

def burst(o):
    closes = CYCLE - o.guard
    for name, at_once in (("frame by frame", False), ("all at once", True)):
        passed, wire = hand_over(o, closes - 14_000, 10, OTHER, o.window, closes, at_once)
        late, _ = hand_over(o, o.ready, COUNT, CRITICAL, 0, o.window, at_once)
        print(f"{name:<15} TC0: {passed:2} of 10 pass, {max(0, wire - CYCLE):6.0f} ns into the TC1 window; "
              f"TC1 ready at {o.ready} ns: {late} of {COUNT} pass")

if __name__ == "__main__":
    options = parse()
    {"check": check, "run": run, "burst": burst}[options.mode](options)
```

</details>

`check`와 `run`은 앞 프레임이 끝난 뒤에 다음 프레임을 고르는 포트이고, `burst`는 그 포트와 카드가 모두 받아 두는 경우를 나란히 계산합니다. 커널 타이머의 지연, 드라이버의 큐 길이, 시계 오차는 없습니다. TC0에는 늘 보낼 프레임이 있고, 준비 시각은 0부터 `--ready` 사이에서 고르게 뽑습니다. 그래서 놓친 개수의 비율은 실제와 다릅니다. 믿을 수 있는 것은 한계가 어디인지, 즉 네 프레임을 창 안에서 끝내려면 3168 ns 안에 준비돼야 한다는 점입니다.

## 정리

- 창의 길이는 케이블에서 걸리는 시간으로, 창의 위치는 프로그램이 준비되는 최대 시각으로 정합니다.
- 창이 닫힌 뒤에 준비된 프레임은 조금 늦지 않고 한 주기를 늦습니다. 이 예에서 네 프레임이 창 안에 끝나려면 3168 ns 안에 준비돼야 합니다.
- 위치는 `base-time`을 주기로 나눈 나머지로 옮깁니다. 프로그램도 같은 시계의 같은 배수에서 깨어나야 합니다.
- 커널이 재는 길이에는 24바이트가 빠져 있습니다. `stab overhead 24`를 함께 줍니다. 소프트웨어 모드는 카드에 이미 넘긴 프레임을 세지 않으므로, 창을 케이블에서 지키려면 full offload를 씁니다.
- 설정이 받아들여진 것과 그 시각에 나가는 것은 다릅니다. 하드웨어로 시각을 찍어 확인합니다.

다음 [Ch 10: POWERLINK·OpenSAFETY](/blog/embedded/protocols/industrial-ethernet/chapter10-powerlink)는 시간표 대신 한 장치가 차례로 물어보는 방식으로 같은 문제를 풉니다.

## 관련 항목

- [Ch 8: TSN 표준 개요](/blog/embedded/protocols/industrial-ethernet/chapter08-tsn) — 게이트가 정말 필요한지, 선점으로 충분한지 고르는 법
- [Ch 11: Linux 실시간](/blog/embedded/protocols/industrial-ethernet/chapter11-linux-realtime) — 준비 시각을 정하는 wakeup 지연을 재는 법
- [Linux v6.12 `sch_taprio.c`](https://github.com/torvalds/linux/blob/v6.12/net/sched/sch_taprio.c) — `taprio_dequeue_from_txq()`와 `taprio_get_start_time()`
- [Linux v6.12 `sch_etf.c`](https://github.com/torvalds/linux/blob/v6.12/net/sched/sch_etf.c) — 송신 시각이 지난 프레임을 버리는 조건
- [iproute2 v6.12.0 `tc-taprio(8)`](https://git.kernel.org/pub/scm/network/iproute2/iproute2.git/tree/man/man8/tc-taprio.8?h=v6.12.0)
