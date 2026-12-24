---
title: "산업용 이더넷 분석 — 일반 이더넷과 결정성 요구의 차이"
slug: "embedded/protocols/industrial-ethernet/chapter01-overview"
date: 2026-05-13T09:01:00
updated: 2026-12-23T09:00:00+09:00
description: "모터 명령이 늦는 원인 네 가지를 Linux 가상 망에서 하나씩 만들고 고쳐 본 뒤, EtherCAT·PROFINET·POWERLINK·Sercos·TSN이 어느 원인을 없애는지로 기술을 좁힙니다."
series: "Industrial Ethernet 심화"
seriesOrder: 1
tags: [industrial-ethernet, ethercat, profinet, tsn]
draft: false
topics: ["embedded", "embedded/protocols"]
---

## 한 줄 요약

> **"명령이 늦는 까닭은 선이 느려서가 아니라, 어디선가 기다렸기 때문입니다."** 큐에서 기다렸는지, 앞 프레임을 기다렸는지, 받는 프로그램을 기다렸는지에 따라 고칠 곳이 다릅니다. 산업용 이더넷 기술은 이 기다림 가운데 무엇을 없애느냐로 갈립니다.

드라이브 한 대가 모터 네 대를 돌립니다. 드라이브는 목표 위치를 받아 모터에 전류를 흘리는 장치입니다. 제어기는 모터 네 대의 목표 위치를 프레임 하나에 담아 1 ms마다 보냅니다. 이 프레임은 100바이트도 되지 않습니다. 100 Mbit/s 이더넷이라면 1 ms에 12,500바이트를 보낼 수 있으니 100배 넘게 남습니다. 그런데 같은 케이블에 카메라를 하나 붙이자 모터가 가끔 덜컥거립니다. 평균 사용량은 여전히 여유가 있습니다.

이 글의 질문은 하나입니다. **링크가 이렇게 남는데 왜 어떤 명령은 늦고, 늦은 원인마다 무엇을 바꿔야 할까요?** Linux 안에 작은 망을 만들어 늦는 원인을 하나씩 켜고, 어디서 시간을 잃었는지 재고, 고친 뒤 다시 재 봅니다. 장비는 필요 없습니다.

12편 시리즈의 첫 글입니다. C 문법을 알고 보드에 펌웨어를 올려 본 적이 있으면 읽을 수 있고, 산업용 통신은 몰라도 됩니다. 나머지 글의 범위는 [시리즈 안내](#시리즈에서-어디로-갈까)에 있습니다. 이 글의 끝에서는 [EtherCAT, PROFINET 같은 기술이 각각 어느 원인을 없애는지](#기술마다-없애는-기다림이-다르다)로 이어서, 내 요구에 맞는 기술을 좁히는 순서를 정리합니다.

## 명령 하나가 지나는 길

아래 그림은 이 글에서 쓰는 망입니다. 제어기와 카메라가 스위치 하나에 꽂혀 있고, 스위치에서 나온 케이블 하나를 드라이브와 영상 저장 PC가 함께 씁니다. 케이블 끝에서 둘로 갈라 주는 장치는 그림에서 뺐습니다. 영상 저장 PC를 스위치의 다른 포트에 꽂으면 사진은 이 케이블을 지나지 않지만, 여기서는 그럴 수 없는 배선이라고 가정합니다. 번호 1~4가 앞으로 켜 볼 원인의 자리입니다.

![제어기와 카메라가 스위치를 거쳐 케이블 하나로 드라이브와 영상 저장 PC에 이어진 망. 늦는 자리는 1 출력 큐, 2 케이블을 차지한 앞 프레임, 3 드라이브의 프로그램, 4 중간에 사라진 프레임이다. 아래 시간 축은 tick, sent, arrived, used 네 시각으로 controller, network, drive 구간을 나눈다](/images/blog/industrial-ethernet/diagrams/ch01-late-points.svg)

스위치는 받은 프레임을 내보낼 포트의 **출력 큐**에 세웁니다. 케이블은 한 번에 프레임 하나만 실을 수 있으므로, 두 곳에서 동시에 프레임이 오면 하나는 기다려야 합니다. 도착한 프레임은 드라이브의 운영체제가 먼저 받고, 그다음 드라이브의 프로그램이 꺼내 씁니다.

늦었다는 사실만으로는 고칠 곳을 모릅니다. 그래서 명령마다 네 번 시각을 찍습니다.

| 시각 | 언제 | 앞 시각과의 차이가 크면 |
|---|---|---|
| `tick` | 보내기로 약속한 시각 | (기준) |
| `sent` | 제어기가 실제로 보낸 시각 | 제어기 프로그램이 늦게 깨어남 |
| `arrived` | 드라이브의 커널에 들어온 시각 | 큐, 앞 프레임, 재전송 |
| `used` | 드라이브 프로그램이 꺼낸 시각 | 받는 프로그램이 늦게 깨어남 |

`arrived`는 프로그램이 아니라 커널이 찍습니다. 소켓에 `SO_TIMESTAMPNS`를 켜면 패킷이 커널에 들어온 시각을 데이터와 함께 받을 수 있습니다([v6.12 timestamping 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/networking/timestamping.rst)). 이 시각이 있어야 망에서 늦은 것과 프로그램이 늦은 것을 가릅니다.

## 열 배 느린 망에서 실험한다

Linux에서 network namespace는 네트워크 설정이 따로 있는 방이고, veth는 두 방을 잇는 가상 케이블입니다. `lab.py`는 방 네 개(제어기, 카메라, 스위치, 드라이브 쪽)를 만들고 가운데 방에 스위치 역할을 하는 bridge를 놓습니다.

veth에는 속도 제한이 없으므로 느린 케이블도 만들어야 합니다. 스위치의 출력 포트에 Linux의 속도 제한 기능인 HTB(Hierarchical Token Bucket)를 걸면, 프레임을 하나 내보낸 뒤 그 길이만큼의 시간이 지나야 다음 프레임이 나갑니다([`sch_htb.c` 657~668행](https://github.com/torvalds/linux/blob/v6.12/net/sched/sch_htb.c#L657-L668)). 프레임이 케이블을 차지하는 모습과 같습니다.

가상 머신(VM)은 스스로도 0.1 ms 안팎으로 흔들립니다. 1 ms 주기에서 0.1 ms 늦은 명령을 찾으려 하면 그 흔들림에 묻힙니다. 그래서 망의 시간을 모두 열 배로 늘렸습니다. 비율이 그대로라서 망에서 누가 누구를 기다리는지는 바뀌지 않습니다. 다만 프로그램이 CPU를 기다리는 시간(원인 3)과 TCP가 다시 보내기까지 기다리는 시간(원인 4)은 Linux가 정하므로 열 배로 늘지 않습니다. 이 두 값은 10으로 나누어 읽지 않습니다.

| 항목 | 풀려는 문제 | 실험 |
|---|---:|---:|
| 링크 | 100 Mbit/s | 10 Mbit/s |
| 명령 주기 | 1 ms | 10 ms |
| 이보다 늦으면 '늦음' | 0.1 ms | 1 ms |
| 1,518바이트 프레임이 케이블을 차지하는 시간 | 0.123 ms | 1.23 ms |

마지막 줄은 이 글에서 계속 쓰는 값입니다. 1,518바이트는 VLAN 태그가 없는 가장 긴 이더넷 프레임입니다. 앞에 붙는 preamble 8바이트와 프레임 사이에 비워 두는 12바이트까지 더하면 `(1518 + 20) × 8 ÷ 10 Mbit/s = 1.2304 ms`입니다. 1 Gbit/s라면 12.3 μs입니다.

> ⚠️ **아래의 ms 값은 실물 이더넷이나 제어기의 성능이 아닙니다.** 가상 케이블에는 전기 신호도 스위치 칩도 없습니다. 이 실험에서 가져갈 것은 어느 구간이 늘어나는지, 그리고 고친 뒤 그 구간이 줄어드는지입니다.

스크립트는 [뒤에](#전체-코드로-재현하기) 있습니다. 먼저 카메라가 없는 망입니다. 5초 동안 명령 500개를 보냅니다.

```bash
sudo python3 lab.py quiet
```

```text
500 of 500 commands arrived, 0 late, longest silence 10.2 ms
slowest #0: controller 0.05 + network 0.10 + drive 0.06 = 0.20 ms
```

첫 줄은 도착한 수, 1 ms 넘게 늦은 수, 드라이브가 새 명령 없이 지낸 가장 긴 시간입니다. 10 ms마다 보내므로 정상이면 10 ms 남짓입니다. 둘째 줄은 가장 느렸던 명령 하나를 세 구간으로 나눈 것입니다. 늦은 명령이 없고 어느 구간도 크지 않습니다. 이 상태를 기준으로 원인을 하나씩 켭니다.

## 원인 1: 같은 큐에 줄을 선다

카메라를 켭니다. 43 ms마다 30 KB짜리 사진을 한 장 찍어 가장 긴 프레임 20개로 한꺼번에 보냅니다. 케이블 사용률은 60%가 안 됩니다. 주기를 10 ms의 배수로 두지 않은 것은 명령과 사진이 겹치는 위치를 골고루 바꾸기 위해서입니다.

```bash
sudo python3 lab.py camera
```

```text
500 of 500 commands arrived, 266 late, longest silence 33.7 ms
slowest #13: controller 0.01 + network 23.71 + drive 0.04 = 23.76 ms
```

명령의 절반이 늦었습니다. 가장 느린 명령을 보면 제어기는 제때 보냈고 드라이브도 바로 꺼냈습니다. 시간은 전부 `network`에서 갔습니다. 큐가 하나뿐이라 명령은 먼저 온 사진 프레임 뒤에 섭니다. 프레임 20개가 모두 나가는 데 `20 × 1.23 = 24.6 ms`가 걸리니, 사진 바로 뒤에 도착한 명령은 두 주기 넘게 기다립니다.

사용률이 60%가 안 된다는 말은 긴 시간의 평균입니다. 사진이 쏟아지는 24.6 ms 동안 케이블은 쉴 틈이 없습니다. **평균 여유는 명령이 도착한 바로 그 순간의 줄 길이를 알려 주지 않습니다.** 필요한 것은 아무리 늦어도 언제까지는 도착한다는 상한입니다. 이 상한을 미리 말할 수 있는 성질을 결정성(determinism)이라고 합니다.

### 고치기: 명령을 먼저 내보낸다

출력 큐를 둘로 나누고, 케이블이 빌 때마다 명령 큐부터 봅니다. Linux의 `prio`가 하는 일입니다([`sch_prio.c` 111행](https://github.com/torvalds/linux/blob/v6.12/net/sched/sch_prio.c#L111)). 실험에서는 UDP 포트 번호로 명령을 알아봅니다. 실제 스위치는 VLAN(Virtual LAN) 태그 안의 우선순위 숫자를 많이 씁니다.

```bash
sudo python3 lab.py priority
```

```text
500 of 500 commands arrived, 50 late, longest silence 11.2 ms
slowest #22: controller 0.01 + network 1.23 + drive 0.03 = 1.27 ms
```

가장 긴 기다림이 23 ms대에서 1.2 ms대로 줄었습니다. 그래도 0이 되지는 않았고, 늦은 명령이 아직 수십 개 남았습니다. 남은 기다림은 큐에서 생긴 것이 아닙니다.

## 원인 2: 앞 프레임이 이미 나가고 있다

우선순위는 다음에 나갈 프레임을 고르는 규칙입니다. 이미 케이블에 실리고 있는 프레임은 멈추지 못합니다. 명령이 도착했을 때 사진 프레임이 막 나가기 시작했다면, 우선순위가 가장 높아도 그 프레임이 끝날 때까지 기다립니다. 그 시간이 최대 1.23 ms입니다.

늦은 명령의 수도 계산으로 설명됩니다. 사진이 나가는 시간은 43 ms 가운데 24.6 ms, 곧 57%입니다. 그때 도착한 명령의 기다림은 0에서 1.23 ms 사이에 고르게 퍼지므로, 1 ms를 넘는 것은 그중 19%입니다. 둘을 곱하면 11%, 500개 가운데 약 54개입니다. 실험을 열다섯 번 되풀이했을 때 46~75개였습니다. 명령과 사진이 겹치는 자리가 열 가지뿐이고 가상 망에서 기본으로 걸리는 0.1 ms도 뺀 어림이라, 몇십 % 어긋날 수 있습니다.

아래 그림은 같은 순간에 도착한 명령을 세 방식으로 내보낸 모습입니다. 빨간 막대가 명령이고, 파란 선에서 빨간 막대까지가 기다린 시간입니다.

![출력 포트에서 프레임이 나가는 순서를 견준 시간 축. 큐가 하나면 명령이 사진 프레임 네 개 뒤인 4.5 ms에 나간다. 우선순위 큐를 쓰면 나가던 프레임 하나만 기다려 0.8 ms에 나간다. 시간을 나누면 명령 시각 앞을 비워 두어 0 ms에 바로 나간다](/images/blog/industrial-ethernet/diagrams/ch01-port-timeline.svg)

### 고치기: 명령이 나갈 시간을 비워 둔다

명령이 언제 나갈지는 미리 압니다. 10 ms마다 정해진 시각입니다. 그러면 그 시각에 케이블이 비어 있도록 다른 쪽이 비켜 주면 됩니다. 실험에서는 카메라가 두 규칙을 지킵니다. 매 주기의 처음 1 ms에는 보내지 않고, 다음 주기가 시작되기 전에 끝나지 않을 프레임은 시작하지 않습니다. 우선순위 큐는 켜 둔 채이지만, 빼고 돌려도 늦은 명령은 0~3개입니다.

```bash
sudo python3 lab.py slot
```

```text
500 of 500 commands arrived, 0 late, longest silence 10.1 ms
slowest #0: controller 0.04 + network 0.10 + drive 0.05 = 0.19 ms
```

`network`가 카메라가 없을 때와 같은 수준으로 돌아왔습니다. 대신 치른 값이 있습니다. 한 주기에 사진 프레임을 7개까지만 보낼 수 있어서 20개를 보내는 데 세 주기가 걸립니다. 주기 시작에 맞춰 찍은 사진이라면 24.6 ms가 아니라 28.4 ms 뒤에 다 도착합니다.

조건도 두 가지 생겼습니다. **카메라와 제어기의 시계가 맞아야 하고, 케이블을 쓰는 모두가 규칙을 지켜야 합니다.** 실험에서는 한 컴퓨터 안이라 시계가 같고 카메라도 말을 잘 듣습니다. 우선순위 큐 없이 카메라의 시계만 2 ms 늦추자 298개가 늦었습니다. 실제 망에서 시계를 맞추는 방법과, 규칙을 어기는 장치가 있어도 시간을 지켜 내는 방법이 뒤에서 볼 기술들의 핵심입니다.

기다림을 줄이는 길은 둘이 더 있습니다. 링크를 1 Gbit/s로 올리면 앞 프레임을 기다리는 시간이 10분의 1이 됩니다. 나가던 프레임을 잠시 끊고 끼어드는 프레임 선점도 있으며, [Ch 8](/blog/embedded/protocols/industrial-ethernet/chapter08-tsn#qbu와-8023br-프레임-선점)에서 다룹니다.

## 원인 3: 도착했는데 프로그램이 늦게 깨어난다

카메라를 끄고, 드라이브의 CPU에서 쉬지 않고 계산하는 프로그램 세 개를 돌립니다. 셋은 `nice` 값을 -10으로 낮춰 CPU를 더 많이 받게 했습니다. 망에는 명령만 있습니다. 다른 실험에서는 받는 프로그램을 처음부터 실시간 정책으로 돌렸고, 여기서만 일반 정책으로 바꿨습니다. 부하 없이 정책만 바꾸면 늦은 명령은 0~3개입니다.

```bash
sudo python3 lab.py busy
```

```text
500 of 500 commands arrived, 129 late, longest silence 12.7 ms
slowest #0: controller 0.04 + network 0.10 + drive 14.59 = 14.73 ms
```

이번에는 `network`가 아니라 `drive`가 늘었습니다. 명령은 제때 커널에 도착했습니다. 하지만 Linux의 기본 스케줄러는 실행하려는 프로그램들에 CPU 시간을 몫대로 나눠 주므로([Linux 스케줄러 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/scheduler/sched-eevdf.rst)), 드라이브 프로그램은 명령이 와 있어도 차례를 기다립니다. 스위치를 아무리 좋은 것으로 바꿔도 이 시간은 줄지 않습니다. 늦은 수가 실행마다 59~252개로 크게 다른 것도 특징입니다. 다른 프로그램에 맡겨 둔 시간이라 예측하기 어렵습니다. 계산 프로그램의 `nice` 값은 결론을 바꾸지 않습니다. 0, -5, -10에서 모두 늦은 명령이 나왔고, 회차마다 수십 개에서 200개 넘게까지 흔들렸습니다. 여기서는 -10으로 통일했습니다.

### 고치기: 받는 프로그램이 먼저 실행되게 한다

받는 프로그램을 `SCHED_FIFO`라는 실시간 정책으로 바꿉니다. 이 정책의 프로그램은 실행할 일이 생기면 일반 프로그램을 바로 밀어내고 CPU를 차지합니다([sched(7)](https://man7.org/linux/man-pages/man7/sched.7.html)). 계산 프로그램 세 개는 그대로 돌고 있습니다.

```bash
sudo python3 lab.py fifo
```

```text
500 of 500 commands arrived, 0 late, longest silence 10.3 ms
slowest #486: controller 0.10 + network 0.18 + drive 0.07 = 0.35 ms
```

실험에서 드라이브 역할을 Linux 프로그램이 맡았을 뿐, 같은 일은 제어기 쪽에서도 생깁니다. 여러 번 돌리다 보면 `controller`가 가장 큰 줄이 가끔 나옵니다. 보내는 프로그램이 늦게 깨어난 것입니다. 이 실험의 제어기는 실시간 정책으로 도는데도 늦었으므로, 게스트 안의 다른 프로그램에 밀린 것은 아닙니다. 실물 제어기에서는 [Ch 11](/blog/embedded/protocols/industrial-ethernet/chapter11-linux-realtime)에서 다루는 커널과 CPU 배치의 문제입니다.

## 원인 4: 사라진 명령을 다시 기다린다

케이블 접촉이 나쁘거나 큐가 넘치면 프레임이 사라집니다. 이번에는 제어기가 보낸 패킷을 100개마다 하나씩 스위치에서 버립니다. 이더넷은 사라진 프레임을 다시 보내지 않으므로, 다시 보내는 일은 그 위의 TCP가 맡습니다. TCP는 상대가 데이터를 받았는지 확인하고, 확인이 없으면 다시 보냅니다. 제어기는 명령을 TCP로 보내고, 드라이브의 답을 받은 뒤에 다음 명령을 보냅니다. 요청과 응답을 번갈아 하는 흔한 방식입니다.

```bash
sudo python3 lab.py loss-wait
```

```text
419 of 500 commands arrived, 4 late, longest silence 221.1 ms
slowest #447: controller 0.00 + network 211.07 + drive 0.04 = 211.12 ms
```

늦은 명령은 4개뿐이라 괜찮아 보입니다. 그런데 도착한 명령이 500개가 아닙니다. 하나가 사라질 때마다 200 ms 넘게 멈추었고, 그동안 보냈어야 할 명령 20개쯤은 아예 나가지 못했습니다. 모터는 그 시간 내내 옛 목표를 따라갑니다. 명령 대신 드라이브의 답이 사라지게 하면 늦은 명령은 0개로 찍히는데도 똑같이 220 ms씩 멈춥니다. 늦은 수만 세면 이 고장을 놓칩니다.

200 ms는 케이블 속도와 관계없이 정해 둔 기본값입니다. TCP는 답이 오지 않으면 일정 시간을 기다린 뒤 다시 보냅니다. 이 시간을 RTO(Retransmission Timeout)라고 하며, Linux는 그 하한을 200 ms로 둡니다([`tcp.h` 147행](https://github.com/torvalds/linux/blob/v6.12/include/net/tcp.h#L147)의 `HZ/5`). 더 일찍 확인용으로 한 번 보내 보는 tail loss probe도 있지만, 보내 놓고 답을 기다리는 패킷이 하나뿐이면 여기에도 같은 200 ms를 더합니다([`tcp_output.c` 2887~2897행](https://github.com/torvalds/linux/blob/v6.12/net/ipv4/tcp_output.c#L2887-L2897)). 이 실험에서 실제로 다시 보낸 것도 이 probe였습니다(`nstat`의 `TCPLossProbes` 4, `TCPTimeouts` 0).

하한은 `net.ipv4.tcp_rto_min_us`로 바꿀 수 있습니다. 20 ms로 낮추면 멈춤도 37 ms로 줄어듭니다. 그래도 하나를 잃을 때마다 두세 주기를 놓칩니다. 표준인 RFC 6298은 1초 이상을 권합니다(2.4절). 200 ms는 열 배로 늘린 것이 아니므로 1 ms 주기라면 명령 200개, 250 μs 주기라면 800개를 놓칩니다.

### 고치기: 옛 명령을 기다리지 않는다

답을 기다리지 않고 매 주기 새 명령을 보내면 어떻게 될까요? 같은 손실에서 TCP와 UDP를 견줍니다. UDP는 받았는지 확인하지 않고 다시 보내지도 않는 방식이며, 원인 1~3의 명령은 모두 UDP로 보냈습니다.

```bash
sudo python3 lab.py loss-stream
sudo python3 lab.py loss-udp
```

```text
500 of 500 commands arrived, 5 late, longest silence 20.1 ms
slowest #196: controller 0.01 + network 10.16 + drive 0.02 = 10.19 ms
495 of 500 commands arrived, 0 late, longest silence 20.0 ms
slowest #241: controller 0.59 + network 0.13 + drive 0.04 = 0.75 ms
```

둘 다 멈춤이 20 ms, 곧 한 주기를 건너뛴 것으로 줄었습니다. TCP도 뒤따라온 패킷 덕분에 앞의 손실을 200 ms보다 먼저 알아챕니다. 차이는 무엇이 도착하느냐입니다. TCP는 순서를 지켜야 하므로 사라진 명령을 다시 받아 전달한 뒤에야 새 명령을 줍니다. 그래서 500개가 다 왔지만 5개는 한 주기 늦은 옛 목표입니다. UDP는 5개를 잃고 곧바로 다음 명령을 줍니다.

**목표 위치처럼 다음 값이 곧 오는 데이터에서는 옛 값을 되찾는 것보다 새 값을 제때 받는 것이 낫습니다.** 뒤에서 볼 EtherCAT, PROFINET, EtherNet/IP가 주기 데이터를 TCP로 보내지 않는 것도 이 성질과 맞습니다. TCP로 장치를 주기적으로 조회하는 Modbus TCP 같은 방식은 원인 4를 그대로 안고 갑니다. 대신 하나가 빠졌다는 사실은 받는 쪽이 알아야 합니다. 드라이브는 새 명령이 몇 주기 오지 않으면 안전하게 멈추도록 만듭니다. 설정 파일처럼 하나도 빠지면 안 되는 데이터는 여전히 TCP나 확인 응답이 있는 방식이 맞습니다.

## 네 원인을 나란히 놓으면

한 번의 실행에서 우연히 나온 숫자를 믿지 않으려고 여러 번 되풀이했습니다. `busy`와 `fifo`는 열 번, `loss-udp`는 열네 번, 나머지는 열다섯 번입니다. 늦은 수와 마지막 열은 모두 가운데값이고, 괄호 안은 늦은 수의 가장 작은 값과 가장 큰 값입니다.

`busy`와 `fifo`는 계산 프로그램의 설정이 달랐던 다섯 번을 표에서 뺐습니다. 넣으면 `busy`의 가운데값은 134개로 내려가고 `fifo`는 0개 그대로입니다. `loss-udp`는 한 번이 가상 망을 만들지 못해 빠졌습니다.

| 실행 | 켠 원인과 고친 것 | 늦은 명령 | 새 명령 없이 지낸 가장 긴 시간 |
|---|---|---:|---:|
| `quiet` | 없음 | 0 (0~43) | 10.2 ms |
| `camera` | 원인 1: 같은 큐에 사진 | 267 (265~269) | 33.7 ms |
| `priority` | 명령을 먼저 내보냄 | 54 (46~75) | 11.2 ms |
| `slot` | 명령 시각에 케이블을 비움 | 0 (0~14) | 10.3 ms |
| `busy` | 원인 3: 바쁜 CPU | 222 (59~252) | 16.9 ms |
| `fifo` | 받는 프로그램을 먼저 실행 | 0 (0~35) | 10.2 ms |
| `loss-wait` | 원인 4: 답을 기다리는 TCP | 4 (4~11), 못 보낸 명령 80~94개 | 217.6 ms |
| `loss-stream` | TCP로 매 주기 보냄 | 5 (5~22) | 20.1 ms |
| `loss-udp` | UDP로 매 주기 보냄 | 0 (0~6), 사라진 명령 5개 | 20.1 ms |

원인을 켜지 않은 `quiet`에서도 43개가 늦은 회차가 있습니다. 같은 컴퓨터에서 다른 VM들도 돌고 있었고, 이런 회차에는 `controller`나 `drive`가 100 ms 넘게 튀어, 새 명령 없이 117.7 ms를 지내기도 했습니다. 큰 쪽 값에는 이런 흔들림이 섞여 있으므로 가운데값으로 견줍니다.

표에서 읽을 것은 순서입니다. 우선순위를 줘도 앞 프레임은 남고, 망을 비워도 프로그램이 늦으면 늦습니다. **원인 1을 고치자 원인 2가 드러났듯이, 한 원인을 고쳐도 다른 원인이 남아 있을 수 있습니다.** 그래서 고치기 전에 네 시각부터 찍습니다.

## 기술마다 없애는 기다림이 다르다

산업용 이더넷 기술의 소개를 읽으면 이름과 약어가 한꺼번에 쏟아집니다. 지금까지 본 원인으로 물으면 갈림길이 보입니다. 다른 프레임과 줄을 서지 않게 하는가, 이미 나가던 프레임까지 막는가, 일반 트래픽을 같은 케이블에 실을 수 있는가입니다.

| 기술 | 줄과 앞 프레임을 어떻게 다루나 | 일반 트래픽과 한 케이블 | 이어 읽기 |
|---|---|---|---|
| EtherCAT | 마스터(제어기)의 프레임만 다니게 해서 둘 다 없앰 | 직접은 안 됨. EtherCAT 안에 감싸 보내는 EoE만 가능 | [Ch 3](/blog/embedded/protocols/industrial-ethernet/chapter03-ethercat-architecture) |
| PROFINET RT | 우선순위로 먼저 내보냄. 앞 프레임은 남음 | 가능 | [Ch 6](/blog/embedded/protocols/industrial-ethernet/chapter06-profinet) |
| PROFINET IRT | 시계를 맞추고 스위치가 구간을 비움 | 남은 구간에 가능 | [Ch 6](/blog/embedded/protocols/industrial-ethernet/chapter06-profinet#irt-동기화된-예약-구간) |
| POWERLINK | 관리 노드가 부른 장치만 보냄 | 주기 끝의 비동기 구간에 가능. 일반 망은 게이트웨이로 연결 | [Ch 10](/blog/embedded/protocols/industrial-ethernet/chapter10-powerlink) |
| Sercos | 실시간 구간에 온 일반 프레임을 붙잡아 둠 | 남은 구간에 가능 | [Ch 12](/blog/embedded/protocols/industrial-ethernet/chapter12-comparison) |
| EtherNet/IP | 표준 스위치를 그대로 씀. 스위치 설정에 달림 | 가능 | [Ch 12](/blog/embedded/protocols/industrial-ethernet/chapter12-comparison#ethernetip의-cip-메시징과-rpi) |
| TSN | 우선순위, 시간 게이트, 선점 가운데 골라 씀 | 가능 | [Ch 8](/blog/embedded/protocols/industrial-ethernet/chapter08-tsn) |

**우선순위로 푸는 쪽**은 실험의 `priority`와 같습니다. PROFINET RT(Real-Time)는 주기 데이터에 VLAN 우선순위 6을 붙이고, 이를 먼저 처리하는 스위치를 요구합니다([PI 시스템 설명서](https://www.profibus.de/fileadmin/media/downloadsection/technical_description_%26_books/PROFINET_System_Description_engl_2018_Update.pdf) 3.1절). 시중의 표준 스위치를 쓸 수 있는 대신, 포트를 지날 때마다 앞 프레임 하나를 기다릴 수 있습니다.

**시간을 나누는 쪽**은 실험의 `slot`과 같습니다. 정해진 순서로 시간을 나눠 쓰는 이 방식을 TDMA(Time Division Multiple Access)라고 하며, [Ch 2](/blog/embedded/protocols/industrial-ethernet/chapter02-realtime-requirements#tdma--시간-슬롯-분할)에서 다시 봅니다. 다만 카메라의 선의에 맡기지 않습니다.

- PROFINET IRT(Isochronous Real-Time)는 매 주기 앞부분을 예약하고, 그전에 다 보내지 못할 일반 프레임을 스위치가 붙잡아 두었다가 다음 구간에 보냅니다(같은 문서 5장). `slot`에서 카메라가 하던 판단을 망이 대신합니다.
- Sercos도 실시간 구간에 들어온 표준 이더넷 프레임을 붙잡아 두었다가 나중에 보냅니다([Sercos International](https://www.sercos.org/technology/blendedinfrastructure/)). 실시간 구간 안에서는 여러 장치의 데이터를 몇 개의 프레임에 모아 지나가는 동안 처리합니다([기술 소개](https://www.sercos.org/technology/)).
- POWERLINK는 관리 노드가 장치를 차례로 부르고, 불린 장치만 답합니다. TCP/IP는 그 뒤의 비동기 구간에 보냅니다([openPOWERLINK 문서](https://github.com/OpenAutomationTechnologies/openPOWERLINK_V2/blob/V2.7.2/doc/powerlink.md)).
- TSN(Time-Sensitive Networking)은 완성된 프로토콜이 아니라 [IEEE 802가 정한 표준의 묶음](https://1.ieee802.org/tsn/)입니다. 802.1Qbv가 출력 큐를 시간표대로 여닫고, 802.1Qbu는 IEEE 802.3br과 함께 나가던 프레임을 끊고 급한 프레임을 끼워 넣습니다.

**케이블을 따로 쓰는 쪽**이 EtherCAT입니다. 마스터가 보낸 프레임이 모든 장치를 지나가고, 장치는 그 프레임에서 자기 칸만 읽고 씁니다. 다른 송신자가 없으니 줄을 설 일이 없습니다.

카메라를 같은 케이블에 직접 꽂을 수는 없습니다. 일반 프레임을 EtherCAT의 비주기 통로로 감싸 나르는 EoE(Ethernet over EtherCAT)가 있지만([Beckhoff EL6601](https://infosys.beckhoff.com/content/1033/el6601_el6614/2349504139.html)), 대역폭이 큰 영상은 다른 케이블로 옮기는 편이 낫습니다.

원인 4를 푸는 방법은 기술마다 비슷합니다. EtherCAT의 기본 형식([Wireshark 문서](https://wiki.wireshark.org/Protocols/ethercat))과 PROFINET의 주기 데이터(PI 시스템 설명서 3.1절)는 TCP/IP를 거치지 않고 이더넷 프레임에 바로 실립니다. EtherNet/IP는 주기 데이터에 UDP를 씁니다([ODVA](https://www.odva.org/technology-standards/key-technologies/ethernet-ip/)).

**원인 3은 어느 기술도 대신 고쳐 주지 않습니다.** 받은 값을 언제 쓰는지는 장치와 제어기의 프로그램에 달렸습니다. 대신 여러 기술이 시계를 맞추는 방법을 함께 정해 둡니다. 모두가 같은 시계를 보면 "받는 대로"가 아니라 "다음 주기 시작에" 값을 적용하기로 약속할 수 있고, 그 시각보다 일찍 온 명령의 작은 흔들림은 결과에 남지 않습니다. EtherCAT의 DC(Distributed Clocks)와 IEEE 1588 PTP(Precision Time Protocol)가 시계를 맞추는 방법은 [Ch 2](/blog/embedded/protocols/industrial-ethernet/chapter02-realtime-requirements)에서 봅니다.

## 내 요구로 좁히는 순서

기술 이름에서 시작하면 비교가 끝나지 않습니다. 아래 순서로 물으면 후보가 하나씩 떨어집니다.

**1. 늦으면 무엇이 잘못되는지 적습니다.** 주기와 허용되는 늦음을 숫자로 적고, 넘겼을 때의 결과로 등급을 정합니다. 한 망에 등급이 다른 데이터가 섞이는 것이 보통입니다.

| 등급 | 늦으면 | 예 |
|---|---|---|
| soft | 품질이 떨어짐 | 화면 갱신, 영상 |
| firm | 그 값은 버려야 함 | 상태 수집 |
| hard | 기계가 잘못 움직임 | 모터 동기, 비상 정지 |

사람의 안전이 걸린 동작은 빠른 망을 고르는 것으로 끝나지 않습니다. 안전 통신은 [Ch 10](/blog/embedded/protocols/industrial-ethernet/chapter10-powerlink#opensafety와-안전-기능의-경계)에서 따로 봅니다.

**2. 앞 프레임의 기다림을 계산합니다.** 우선순위를 쓰더라도 스위치 포트마다 가장 긴 프레임 하나를 기다릴 수 있습니다. PROFINET RT에 같은 계산을 적용한 예는 [Ch 6](/blog/embedded/protocols/industrial-ethernet/chapter06-profinet#rt-vlan-우선순위로-대기를-줄이기)에 있습니다.

| 링크 | 포트 하나 | 포트 셋을 지날 때 |
|---|---:|---:|
| 100 Mbit/s | 123 μs | 369 μs |
| 1 Gbit/s | 12.3 μs | 36.9 μs |

이 값이 허용치를 넘으면 우선순위만으로는 안 됩니다. 넘지 않더라도 통과가 확정된 것은 아닙니다. 스위치의 처리 시간과 같은 우선순위끼리의 줄을 더해야 합니다.

**3. 케이블을 나눠 쓸지 정합니다.** 주기 데이터만 다니는 케이블을 따로 깔 수 있으면 EtherCAT처럼 전용으로 쓰는 쪽이 단순합니다. 카메라나 사무실 망과 함께 써야 하면 구간을 나누는 기술이나 TSN을 봅니다.

**4. 이미 있는 장비를 봅니다.** 제어기와 드라이브가 지원하지 않으면 앞의 계산은 소용이 없습니다. 장치 수와 데이터 크기가 주기 안에 들어가는지도 이때 확인합니다. [Ch 3](/blog/embedded/protocols/industrial-ethernet/chapter03-ethercat-architecture#한-대씩-물으면-1-ms가-모자란다)이 장치 40대로 이 계산을 합니다.

**5. 제어기와 드라이브의 시간을 따로 잽니다.** 망이 통과해도 원인 3이 남습니다.

처음의 문제에 대입해 봅니다. 주기는 1 ms, 허용치는 0.1 ms, 링크는 100 Mbit/s이고 카메라가 같은 케이블을 씁니다. 포트 하나에서만 123 μs를 기다릴 수 있으니 우선순위만으로는 부족합니다. 남는 길은 셋입니다. 카메라를 다른 케이블로 옮기거나, IRT나 TSN처럼 구간을 비우는 기술을 쓰거나, 장치가 지원한다면 링크를 1 Gbit/s로 올리고 우선순위를 씁니다. 드라이브가 이미 EtherCAT용이라면 첫째가 답입니다. 스위치까지 새로 고를 수 있고 케이블을 하나로 유지해야 한다면 둘째부터 봅니다.

## 자주 하는 오해

### "기가비트 Ethernet이면 산업용으로 충분하다"

원인 1과 2의 기다림은 짧아집니다. 그러나 한 번에 몇 개가 줄을 설지는 속도가 정해 주지 않고, 원인 3의 CPU 대기와 원인 4의 재전송 대기 시간은 링크 속도를 올려도 줄지 않습니다. 사용률을 계산해 여유가 있다고 판단하는 것도 같은 함정입니다. 64바이트를 32축에 250 μs마다, 256바이트를 100대에 1 ms마다 보낸다고 가정하면 데이터는 270 Mbit/s로 1 Gbit/s의 27%입니다. 이 숫자에는 가장 늦은 프레임이 언제 도착하는지가 들어 있지 않습니다.

평균과 최대가 얼마나 다르게 움직이는지는 ping으로도 보입니다. Debian 12 VM(커널 6.1.0-56-arm64, 가상 CPU 4개)에서 QEMU의 가상 게이트웨이로 2 ms마다 5000번 보냈습니다. 둘째는 `stress-ng --cpu 4 --hdd 2`로 CPU와 디스크를 바쁘게 한 상태입니다.

```text
# idle
5000 packets transmitted, 5000 received, 0% packet loss, time 9997ms
rtt min/avg/max/mdev = 0.026/0.056/0.169/0.019 ms
# with stress-ng --cpu 4 --hdd 2
5000 packets transmitted, 5000 received, 0% packet loss, time 15684ms
rtt min/avg/max/mdev = 0.012/0.041/2.736/0.083 ms
```

부하를 걸자 평균은 오히려 내려갔는데 최대는 2.736 ms로 평균의 67배가 됐습니다. 평균만 적은 보고서로는 이 차이를 알 수 없습니다.

### "PREEMPT_RT만 켜면 hard real-time이다"

PREEMPT_RT는 Linux 커널이 급한 프로그램을 더 빨리 실행하게 하는 설정입니다([커널 문서](https://docs.kernel.org/core-api/real-time/theory.html)). 원인 3을 줄이는 수단이고, 스위치의 큐와 앞 프레임은 건드리지 못합니다. 모든 장비에 필요한 것도 아닙니다. RTOS나 전용 칩이 주기를 맡는 구성도 있습니다. 선점이 무엇인지는 [RTOS의 preemption 글](/blog/embedded/rtos/practical-internals/part1-04-preemption)에서, Linux의 설정과 측정은 [Ch 11](/blog/embedded/protocols/industrial-ethernet/chapter11-linux-realtime)에서 다룹니다.

### "TSN이 나오면 EtherCAT은 사라진다"

TSN은 프레임을 제때 나르는 방법만 정합니다. 데이터의 어느 바이트가 목표 위치인지, 장치가 어떤 상태를 거쳐 켜지는지는 정하지 않습니다. 그래서 그 위에 응용 프로토콜이 올라가야 합니다. PROFINET이 그런 예로, TSN 위에서 쓰는 구성을 CC-D라는 등급으로 정했습니다([PI FAQ](https://www.profinet.com/community/faq)). 기존 장치를 TSN 스위치에 꽂는다고 저절로 바뀌지는 않습니다. 산업 자동화에서 TSN의 어느 기능을 쓸지 정한 [IEC/IEEE 60802](https://1.ieee802.org/tsn/iec-ieee-60802/)는 2026년 6월 29일에 발행되었습니다.

### "EtherCAT 장치를 사무실 망에 꽂아도 그냥 무시된다"

반대입니다. EtherCAT 장치에는 ESC(EtherCAT Slave Controller)라는 통신 칩이나 회로가 들어갑니다. 그 가운데 ET1100, ET1200, IP Core, ESC20은 MAC 주소도 IP 주소도 없고, 목적지를 보지 않은 채 들어온 프레임을 왔던 쪽으로 되돌려 보냅니다. 모두에게 보내는 broadcast 프레임까지 망으로 되돌아가 망을 채울 수 있습니다. Beckhoff의 [ESC 데이터시트](https://download.beckhoff.com/download/document/io/ethercat-development-products/ethercat_esc_datasheet_sec1_technology_2i3.pdf)(Section I v2.3, 3장)는 ESC를 사무실 망에 직접 꽂으면 broadcast storm이 생긴다고 경고합니다.

EtherCAT이 아닌 프레임을 통과시킬지 버릴지는 ESC의 설정(레지스터 `0x0100`의 비트 0)에 달렸지만, 그 설정을 믿고 꽂을 일은 아닙니다. 같은 장은 ESC 사이나 마스터와 첫 슬레이브(마스터의 프레임을 처리하는 EtherCAT 장치) 사이에 설정 기능이 없는 일반 스위치(unmanaged switch)를 두지 못한다고도 적습니다.

> ⚠️ EtherCAT 장치는 사무실 망의 벽 포트나 스위치에 꽂지 않습니다. 마스터의 전용 포트에만 연결합니다. 이미 꽂아서 망이 느려졌다면 그 케이블부터 뽑습니다.

## 시리즈에서 어디로 갈까

EtherCAT을 깊게 보고 나머지를 견주는 순서입니다. 공개된 마스터 소스와 장비 없이 돌릴 수 있는 실험이 있어서, 한 기술을 끝까지 따라가며 기준을 잡기에 좋습니다.

| 지금 궁금한 것 | 글 | 직접 해 보는 것 |
|---|---|---|
| 주기, 흔들림, 시계 맞추기 | Ch 2 | PTP 계산과 VM의 `ptp4l` |
| 프레임 하나로 40대를 처리하는 법 | Ch 3 | 소프트웨어 슬레이브로 고장 내기 |
| EtherCAT 프레임의 바이트와 마스터 코드 | Ch 4, Ch 5 | 프레임 해석기, SOEM 빌드 |
| 스위치를 쓰면서 제때 보내는 법 | Ch 6, Ch 7 | RT와 IRT 시뮬레이터, 장치 파일(GSDML)과 상태 값 읽기 |
| 표준 스위치 기능으로 시간을 나누는 법 | Ch 8, Ch 9 | `tc`로 게이트 걸기, 시간표 계산 |
| 차례로 부르는 방식과 안전 통신 | Ch 10 | openPOWERLINK 빌드와 캡처 |
| 제어기 프로그램이 늦게 깨어나는 문제 | Ch 11 | `cyclictest` |
| 여러 기술을 같은 조건으로 고르기 | Ch 12 | EtherNet/IP 패킷 수 계산 |

장비가 없어도 형식과 계산, 고장이 드러나는 모습은 모두 확인할 수 있습니다. 실제로 몇 μs 안에 도착하는지는 대상 장비에서 재야 압니다. Ch 2 이후의 계산 예제는 이 블로그 저장소를 받아 루트에서 `node scripts/verify-industrial-ethernet-series.mjs`를 실행하면 한꺼번에 검산합니다(C 예제에는 `clang`이 필요합니다).

Ch 3부터는 TCP/IP 아래의 이더넷 프레임을 직접 봅니다. 목적지와 출발지 MAC 주소 다음에 오는 2바이트 EtherType이 프레임의 종류를 정한다는 것, 그리고 바이트 순서(byte order)가 프로토콜마다 다르다는 것만 알고 가면 됩니다.

## 전체 코드로 재현하기

Debian 13 arm64 VM(커널 6.12.122, Python 3.13.5, iproute2 6.15.0, 가상 CPU 2개)에서 실행했습니다. `os.setns`를 쓰므로 Python 3.12 이상이 필요하고, 프로그램을 CPU 0과 1에 나눠 고정하므로 CPU도 두 개 이상 있어야 합니다. 따로 설치할 패키지는 없습니다.

> ⚠️ root 권한으로 network namespace를 만들고 실시간 우선순위를 씁니다. 업무용 컴퓨터보다 VM에서 실행하는 편이 안전합니다. 시작할 때와 끝나거나 중단할 때 `lab-ctl`, `lab-cam`, `lab-sw`, `lab-cell`이라는 namespace를 지우므로, 같은 이름을 이미 쓰고 있다면 먼저 바꿉니다. `kill -9`로 끝내 namespace가 남았다면 `ip netns`로 `lab-`으로 시작하는 이름을 확인해 `ip netns del`로 지웁니다.

`lab.py`를 저장하고 다음을 실행하면 아홉 경우를 1분 안팎에 모두 돌립니다.

```bash
for c in quiet camera priority slot busy fifo loss-wait loss-stream loss-udp; do
  echo "== $c"; sudo python3 lab.py $c
done
```

늦은 수와 시간은 실행할 때마다 조금씩 다릅니다. `quiet`부터 늦은 명령이 많다면 컴퓨터가 바쁜 것이므로 다른 VM을 끄고 다시 잽니다. `camera`에서 늦은 명령이 없다면 속도 제한이 걸리지 않은 것입니다. 실행 중에 다른 터미널에서 `sudo tc -n lab-sw -s class show dev p1`을 쳐서 `rate 10Mbit`이 보이는지 확인합니다.

이 실험에는 빠진 것도 있습니다. 명령은 스위치를 한 번만 지나고, 스위치의 처리 시간과 케이블 지연이 없습니다. 네 시각은 모두 한 컴퓨터의 같은 시계로 찍었습니다. 장치가 떨어져 있으면 시계를 먼저 맞춰야 `sent`와 `arrived`를 뺄 수 있습니다.

<details>
<summary>lab.py: 망을 만들고 원인을 하나씩 켜는 스크립트</summary>

```python title="lab.py"
#!/usr/bin/env python3
"""lab.py CASE - send a motor command every 10 ms and show where the late ones lost time."""
import ctypes, os, select, signal, socket, struct, subprocess, sys, time, traceback

MS = 1_000_000             # all times are in nanoseconds
CYCLE = 10 * MS            # one command per cycle
LIMIT = 1 * MS             # late: used more than 1 ms after its tick
COUNT = 500                # commands per run, 5 seconds
FRAME = 1_230_400          # 1518-byte frame at 10 Mbit/s: (1518 + 20) * 800 ns
DRIVE = "10.0.0.2"         # the image recorder sits behind the same cable
SO_TIMESTAMPNS = 35        # ask the kernel for the arrival time of each packet
CASES = "quiet camera priority slot busy fifo loss-wait loss-stream loss-udp".split()
CLEAN = "for n in ctl cam sw cell; do ip netns del lab-$n; done"


def sh(cmd, check=True):
    subprocess.run(cmd, shell=True, check=check, stderr=None if check else subprocess.DEVNULL)


def build(case):
    """Controller (p0), cell (p1) and camera (p2) plugged into one switch."""
    sh("for n in ctl cam sw cell; do ip netns add lab-$n; done")
    sh("ip -n lab-sw link add br0 type bridge; ip -n lab-sw link set br0 up")
    for port, (ns, ip) in enumerate((("ctl", "10.0.0.1"), ("cell", DRIVE), ("cam", "10.0.0.3"))):
        sh(f"ip -n lab-sw link add p{port} type veth peer name eth0 netns lab-{ns}")
        sh(f"ip -n lab-sw link set p{port} master br0 up")
        sh(f"ip -n lab-{ns} addr add {ip}/24 dev eth0; ip -n lab-{ns} link set eth0 up")
    tc = "tc -n lab-sw"
    # p1 is a 10 Mbit/s cable: with this tiny burst a frame waits until the previous one is off the wire
    sh(f"{tc} qdisc add dev p1 root handle 1: htb default 1")
    sh(f"{tc} class add dev p1 parent 1: classid 1:1 htb rate 10mbit burst 1 cburst 1 overhead 24")
    if case in ("priority", "slot"):
        sh(f"{tc} qdisc add dev p1 parent 1:1 handle 2: prio bands 2 priomap {'1 ' * 16}")
        sh(f"{tc} filter add dev p1 parent 2: protocol ip flower ip_proto udp dst_port 5000 classid 2:1")
    else:
        sh(f"{tc} qdisc add dev p1 parent 1:1 handle 2: pfifo limit 1000")
    if case.startswith("loss"):        # lose every 100th packet from the controller
        proto = "udp" if case == "loss-udp" else "tcp"
        sh(f"{tc} qdisc add dev p0 clsact")
        sh(f"{tc} filter add dev p0 ingress protocol ip flower ip_proto {proto} dst_port 5000 "
           "action gact pass random determ drop 100")


def spawn(ns, cpu, policy, func, *args):
    """Run func in a child process inside one namespace, pinned to one CPU."""
    pid = os.fork()
    if pid:
        return pid
    for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
        signal.signal(sig, signal.SIG_DFL)         # only the parent cleans up
    ctypes.CDLL(None).prctl(1, signal.SIGKILL)     # PR_SET_PDEATHSIG: never outlive the parent
    try:
        with open(f"/run/netns/lab-{ns}") as f:
            os.setns(f.fileno(), os.CLONE_NEWNET)
        os.sched_setaffinity(0, {cpu})
        os.sched_setscheduler(0, policy, os.sched_param(80 if policy == os.SCHED_FIFO else 0))
        func(*args)
    except BaseException:
        traceback.print_exc()
        os._exit(1)                                # never run the parent's cleanup in a child
    os._exit(0)


def sleep_until(t):
    while (left := t - time.time_ns()) > 0:
        time.sleep(left / 1e9)


def controller(start, tcp, wait):
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM if tcp else socket.SOCK_DGRAM)
    if tcp:
        s.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
    s.connect((DRIVE, 5000))
    for n in range(COUNT):
        tick = start + n * CYCLE
        if wait and time.time_ns() > tick:
            continue                   # the last reply came too late: this cycle has no command
        sleep_until(tick)
        s.send(struct.pack("!QQQ", n, tick, time.time_ns()).ljust(32))
        if wait:
            s.recv(1)


def camera(start, use_slot):
    """One 30 KB image every 43 ms, as 20 full-size frames."""
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.connect((DRIVE, 6000))
    for image in range(COUNT * CYCLE // (43 * MS)):
        sleep_until(start + image * 43 * MS)
        left = 20
        while left:
            now = time.time_ns()
            phase = (now - start) % CYCLE
            if use_slot and phase < MS:            # the first 1 ms belongs to the command
                sleep_until(now - phase + MS)
                continue
            n = min(left, (CYCLE - phase) // FRAME) if use_slot else left
            for _ in range(n):
                s.send(bytes(1472))
            left -= n
            if left:                               # the rest does not fit before the next tick
                sleep_until(now - phase + CYCLE + MS)


def drive(start, tcp, wait):
    recorder = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    recorder.bind((DRIVE, 6000))                   # image frames end here
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM if tcp else socket.SOCK_DGRAM)
    s.bind((DRIVE, 5000))
    if tcp:
        s.listen()
        s.settimeout(5)                            # give up if the controller never connects
        s = s.accept()[0]
        s.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
    s.setsockopt(socket.SOL_SOCKET, SO_TIMESTAMPNS, 1)
    log, end = [], start + (COUNT + 30) * CYCLE
    while select.select([s], [], [], max(0, end - time.time_ns()) / 1e9)[0]:
        data, extra, _, _ = s.recvmsg(32, 64)
        used = time.time_ns()
        if len(data) < 32:
            break
        sec, nsec = struct.unpack("qq", extra[0][2])
        n, tick, sent = struct.unpack("!QQQ", data[:24])
        log.append((n, tick, sent, sec * 10**9 + nsec, used))
        if wait:
            s.send(b"k")
    report(log)


def report(log):
    late = sum(used - tick > LIMIT for _, tick, _, _, used in log)
    silence = max(b[4] - a[4] for a, b in zip(log, log[1:]))
    n, tick, sent, arrived, used = max(log, key=lambda r: r[4] - r[1])
    print(f"{len(log)} of {COUNT} commands arrived, {late} late, longest silence {silence / MS:.1f} ms")
    print(f"slowest #{n}: controller {(sent - tick) / MS:.2f} + network {(arrived - sent) / MS:.2f}"
          f" + drive {(used - arrived) / MS:.2f} = {(used - tick) / MS:.2f} ms", flush=True)


def spin(nice=0):
    os.nice(nice)
    while True:
        pass


def main():
    if len(sys.argv) != 2 or sys.argv[1] not in CASES:
        sys.exit("usage: lab.py " + "|".join(CASES))
    case = sys.argv[1]
    tcp, wait = case in ("loss-wait", "loss-stream"), case == "loss-wait"
    others = []
    for sig in (signal.SIGTERM, signal.SIGHUP):    # clean up on these as well as on Ctrl-C
        signal.signal(sig, lambda *_: sys.exit(1))
    sh(CLEAN, check=False)
    try:
        build(case)
        start = time.time_ns() + 1000 * MS
        # a virtual CPU that falls asleep wakes up late, so keep both awake with idle-priority loops
        others += [spawn("sw", cpu, os.SCHED_IDLE, spin) for cpu in (0, 1)]
        policy = os.SCHED_OTHER if case == "busy" else os.SCHED_FIFO
        receiver = spawn("cell", 1, policy, drive, start, tcp, wait)
        time.sleep(0.3)
        others.append(spawn("ctl", 0, os.SCHED_FIFO, controller, start, tcp, wait))
        if case in ("camera", "priority", "slot"):
            others.append(spawn("cam", 0, os.SCHED_OTHER, camera, start, case == "slot"))
        if case in ("busy", "fifo"):   # three programs that never stop computing
            others += [spawn("cell", 1, os.SCHED_OTHER, spin, -10) for _ in range(3)]
        os.waitpid(receiver, 0)
    finally:
        for pid in others:
            os.kill(pid, signal.SIGKILL)
        sh(CLEAN, check=False)


main()
```

</details>

## 정리

- 늦은 명령을 보면 보낼 시각, 보낸 시각, 도착한 시각, 쓴 시각부터 나눕니다. 늘어난 구간이 고칠 곳을 알려 줍니다.
- 큐의 줄은 우선순위로, 이미 나가는 프레임은 시간 나누기나 전용 케이블로, 늦게 깨어나는 프로그램은 실행 정책으로, 재전송은 새 값을 계속 보내는 방식으로 풉니다. 서로 바꿔 쓸 수 없습니다.
- 기술을 고를 때는 '허용되는 늦음'과 '포트 수 × 가장 긴 프레임의 시간'을 먼저 견줍니다. 여기서 우선순위로 충분한지, 구간을 비워야 하는지가 갈립니다.

다음 편은 **Ch 2: 산업용 통신 실시간 요구사항**입니다. 이 글에서 '1 ms 넘게 늦음'이라고 거칠게 적은 요구를 주기, 흔들림, 시계 오차로 나눠 적고, 떨어져 있는 장치의 시계를 맞추는 방법을 봅니다.

## 근거 자료

- Linux v6.12: [`timestamping.rst`](https://github.com/torvalds/linux/blob/v6.12/Documentation/networking/timestamping.rst)(패킷 도착 시각), [`sch_htb.c`](https://github.com/torvalds/linux/blob/v6.12/net/sched/sch_htb.c)와 [`sch_prio.c`](https://github.com/torvalds/linux/blob/v6.12/net/sched/sch_prio.c)(속도 제한과 우선순위), [`tcp_output.c`](https://github.com/torvalds/linux/blob/v6.12/net/ipv4/tcp_output.c)(tail loss probe)
- [RFC 6298](https://www.rfc-editor.org/rfc/rfc6298) 2절(TCP 재전송 시간의 계산과 하한)
- [PI PROFINET System Description](https://www.profibus.de/fileadmin/media/downloadsection/technical_description_%26_books/PROFINET_System_Description_engl_2018_Update.pdf) 2018년 판(RT 3.1절, IRT 5장), [PI의 IRT 설명](https://us.profinet.com/?p=19941)
- [openPOWERLINK V2.7.2 `powerlink.md`](https://github.com/OpenAutomationTechnologies/openPOWERLINK_V2/blob/V2.7.2/doc/powerlink.md)(관리 노드의 호출과 비동기 구간)
- [Sercos International: Blended Infrastructure](https://www.sercos.org/technology/blendedinfrastructure/)(실시간 구간에 온 일반 프레임의 처리)
- [Sercos International: Transmission Principle](https://www.sercos.org/technology/functions-and-features/transmission-principle/)(실시간 구간과 일반 구간)
- [IEEE 802.1 TSN Task Group](https://1.ieee802.org/tsn/)(802.1Qbv, 802.1Qbu, IEC/IEEE 60802)
- [Beckhoff ESC 데이터시트 Section I v2.3](https://download.beckhoff.com/download/document/io/ethercat-development-products/ethercat_esc_datasheet_sec1_technology_2i3.pdf) 3장(ESC의 프레임 처리와 사무실 망 연결 경고)

규격을 관리하는 곳은 기술마다 다릅니다.

- EtherCAT: [ETG(EtherCAT Technology Group)](https://www.ethercat.org/)
- PROFINET: [PI(PROFIBUS & PROFINET International)](https://www.profibus.com/)
- EtherNet/IP: [ODVA](https://www.odva.org/technology-standards/key-technologies/ethernet-ip/)
- Sercos: [Sercos International](https://www.sercos.org/technology/)
- POWERLINK: [B&R](https://www.br-automation.com/en/technologies/powerlink/service-downloads/). 규격을 관리하던 EPSG(Ethernet POWERLINK Standardization Group)가 2023년 3월 31일 해산한 뒤 B&R이 문서와 인증을 이어받았습니다.

## 관련 항목

- [Ch 2: 산업용 통신 실시간 요구사항](/blog/embedded/protocols/industrial-ethernet/chapter02-realtime-requirements) — 허용되는 늦음을 숫자로 적는 방법과 시계 동기를 봅니다.
- [Ch 3: EtherCAT 아키텍처](/blog/embedded/protocols/industrial-ethernet/chapter03-ethercat-architecture) — 다른 송신자가 없는 망에서 프레임 하나가 40대를 처리하는 과정을 봅니다.
- [Modern Embedded Recipes 7-13: IRQ affinity](/blog/embedded/modern-recipes/part7-13-irq-affinity) — 네트워크 인터럽트를 어느 CPU가 처리할지 정해 원인 3을 더 줄입니다.
- [Practical RTOS Internals: Preemption과 Cooperation](/blog/embedded/rtos/practical-internals/part1-04-preemption) — 급한 태스크가 CPU를 빼앗는 과정을 봅니다.
