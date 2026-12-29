---
title: "TSN 표준 분석 — IEEE 802.1 Time-Sensitive Networking 개요"
slug: "embedded/protocols/industrial-ethernet/chapter08-tsn"
date: 2026-05-13T09:08:00
updated: 2026-12-27T09:00:00+09:00
description: "'TSN 지원' 스위치에서 무엇을 켜야 모터 명령이 50 μs 안에 도착할까요? 포트 다섯 개를 지나는 명령으로 우선순위·선점·시간 게이트를 비교하고, 한 포트의 설정이나 시계가 어긋났을 때 무엇이 먼저 무너지는지 시뮬레이터로 확인합니다."
series: "Industrial Ethernet 심화"
seriesOrder: 8
tags: [tsn, ieee-802-1, deterministic-ethernet, gptp, qbv, qbu, qci, cb, frer, qcc]
draft: false
topics: ["embedded", "embedded/protocols"]
---

## 한 줄 요약

> **TSN은 켜고 끄는 기능 하나가 아니라 골라 쓰는 표준 묶음입니다.** 지나는 포트 수에 포트마다 기다리는 시간을 곱해 보면 우선순위, 선점, 시간 게이트 중 어디까지 필요한지 정할 수 있습니다. 뒤로 갈수록 덜 기다리지만, 경로의 모든 장치에 요구하는 조건이 늘어납니다.

제어기가 250 μs마다 드라이브에 명령을 보냅니다. 드라이브는 주기가 시작되고 50 μs 뒤에 그 명령을 적용하므로 그 전에 도착해야 합니다. 사이에는 스위치가 네 대 있고, 카메라의 사진 같은 다른 트래픽이 스위치마다 들어와 같은 케이블을 씁니다. 링크는 모두 1 Gbit/s입니다. 이 글에서 계속 쓸 가상의 설비입니다.

![제어기에서 스위치 A, B, C, D를 거쳐 드라이브까지 한 줄로 이어진 망. 명령은 제어기의 포트와 스위치 네 대의 포트, 모두 다섯 출력 포트를 지난다. 스위치마다 사진 등 다른 트래픽이 들어온다](/images/blog/industrial-ethernet/diagrams/ch08-five-ports.svg)

카탈로그에 "TSN 지원"이라고 적힌 스위치를 샀다고 하겠습니다. **무엇을 켜야 명령이 50 μs 안에 도착할까요?** TSN(Time-Sensitive Networking)은 [IEEE 802.1 TSN Task Group](https://1.ieee802.org/tsn/)이 관리하는 표준 여러 개의 이름이라, "지원"이라는 말만으로는 답이 나오지 않습니다. 기다림을 줄이는 세 단계를 차례로 적용하고, 그다음에 고장과 단선에 대비하는 기능을 봅니다.

## 우선순위만으로 되는지 먼저 계산한다

기다림이 전혀 없을 때의 시간부터 구합니다. 명령 프레임은 FCS(Frame Check Sequence)까지 100바이트이고, 스위치가 프레임을 받아 다음 포트로 넘기는 데 2 μs가 걸린다고 가정합니다. 프레임 앞에는 preamble 8바이트가 붙습니다.

```text
one port:           (100 + 8) x 8 ns           =  0.864 us
nobody in the way:  5 ports x 0.864 + 4 x 2    = 12.32 us
one full frame:     (1522 + 8 + 12) x 8 ns     = 12.336 us
```

명령에 높은 우선순위를 주면 같은 큐에 쌓인 사진보다 먼저 나갑니다. 그래도 이미 나가고 있는 프레임은 끝날 때까지 기다려야 합니다. VLAN 태그까지 1522바이트인 프레임이면 12.336 μs이고, 이 일이 포트마다 새로 생길 수 있습니다([Ch 6](/blog/embedded/protocols/industrial-ethernet/chapter06-profinet#포트마다-다시-기다린다)). 다섯 포트에서 모두 걸리면 12.32 + 5 × 12.336 = **74.0 μs**입니다. 50 μs를 넘습니다.

얼마나 자주 넘는지는 글 끝의 [시뮬레이터](#전체-코드로-재현하기)로 봅니다. 다른 트래픽이 링크의 60%쯤을 쓰는 상태에서 명령 5000개를 보냅니다. `fifo`는 모두 한 줄로 세우는 경우입니다.

```text
$ python3 tsn_path.py fifo
fifo: 12.3 to 162.5 us, 2272 of 5000 later than 50 us
$ python3 tsn_path.py priority
priority: 12.3 to 63.1 us, 45 of 5000 later than 50 us
```

우선순위로 늦는 명령이 2272개에서 45개로 줄었습니다. 다섯 포트에서 연달아 걸려야 늦으므로 드물게 생깁니다. 250 μs 주기에서 5000개는 1.25초이니, 이 비율이면 1초에 36번꼴로 늦습니다. 잠깐 돌려 보고 "된다"고 판단하기 쉬운 종류의 실패입니다.

포트가 셋이라면 상한이 줄어듭니다. 3 × 0.864 + 2 × 2 + 3 × 12.336 = 43.6 μs라서 우선순위만으로 충분합니다. 이때는 TSN 기능을 더 살 이유가 없습니다.

## Qbu와 802.3br: 프레임 선점

프레임 선점은 나가고 있던 프레임을 끊습니다. 급한 프레임(express)이 오면 끊을 수 있는 프레임(preemptible)을 조각에서 멈추고, 급한 것을 보낸 뒤 나머지를 이어 보냅니다. 받는 쪽은 조각을 다시 합칩니다. 어느 traffic class를 끊어도 되는지는 IEEE 802.1Qbu가, 끊고 합치는 MAC Merge 계층은 IEEE 802.3br이 정합니다. Traffic class는 출력 포트가 우선순위에 따라 나누는 줄입니다.

![express traffic class는 eMAC으로, preemptible traffic class는 pMAC으로 가서 MAC Merge에서 합쳐진다. 링크에서는 preemptible 프레임이 조각에서 멈추고 express 프레임이 나간 뒤 남은 조각이 이어진다. 끊길 때까지 1 Gbit/s에서 최대 1.144 μs를 기다린다](/images/blog/industrial-ethernet/diagrams/ch08-qbu-preemption.svg)

아무 데서나 끊지는 못합니다. 조각에도 최소 길이가 있어서, 짧은 프레임이나 거의 다 나간 프레임은 끝까지 보냅니다. 이때 가장 오래 기다리는 길이가 preamble과 프레임 간격까지 143바이트라는 것이 [Thiele와 Ernst의 분석](https://www.cister-labs.pt/docs/multi_level_preemption_in_tsn__feasibility_and_requirements_analysis/1638/attach.pdf)입니다(링크는 이 결과를 다시 정리한 Ojewale 등의 논문). 1 Gbit/s에서 1.144 μs로, 12.336 μs의 10분의 1이 안 됩니다. 다섯 포트의 상한은 12.32 + 5 × 1.144 = **18.0 μs**입니다.

```text
$ python3 tsn_path.py preempt
preempt: 12.3 to 14.6 us, 0 of 5000 later than 50 us
$ python3 tsn_path.py preempt --plain 2
preempt: 12.3 to 37.0 us, 0 of 5000 later than 50 us
$ python3 tsn_path.py preempt --plain 3
preempt: 12.3 to 47.2 us, 0 of 5000 later than 50 us
```

공통 시계 없이도 50 μs 안에 들어옵니다. `--plain N`은 앞의 N개 포트가 선점을 못 하고 우선순위만 쓰는 경우입니다. 둘까지는 상한이 40.4 μs라 괜찮습니다. 셋이면 상한이 51.6 μs입니다. 시뮬레이션에서는 하나도 늦지 않았지만, 보지 못했을 뿐 늦을 수 있습니다. 합격은 관측한 최댓값이 아니라 상한으로 정합니다.

### 켰는데 동작하지 않을 수 있다

선점은 케이블 양 끝이 모두 지원해야 합니다. 그래서 상대에게 시험 프레임을 보내 확인하는 verify 절차가 있습니다. Linux에서는 케이블의 양 끝에서 이렇게 켜고 상태를 읽습니다. `eth0`은 내 포트의 이름으로 바꿉니다. 이 명령은 ethtool 6.3에 들어왔고, 네트워크 카드와 드라이버가 지원해야 합니다. 옵션은 `ethtool(8)`에서 확인했고, 지원하는 카드가 없어 실행해 보지는 않았습니다.

```bash
sudo ethtool --set-mm eth0 pmac-enabled on tx-enabled on verify-enabled on
sudo ethtool --show-mm eth0
```

`pmac-enabled`는 끊긴 조각을 받는 쪽, `tx-enabled`는 끊어 보내는 쪽입니다. 출력에서 읽을 항목은 셋입니다.

| 출력 항목 | 뜻 |
|---|---|
| `TX enabled` | 끊어 보내기를 설정에서 켰는가 |
| `TX active` | 실제로 끊어 보내는가 |
| `TX minimum fragment size` | 마지막이 아닌 조각의 최소 길이. 상대가 받을 수 있는 값이어야 함 |

`TX enabled`가 켜져 있어도 verify가 실패하면 `TX active`는 꺼집니다. 그 포트는 우선순위만 쓰는 포트이고, 위의 `--plain`에 해당합니다. verify를 끄면 확인 없이 `TX active`가 켜지므로, 상대가 정말 지원하는지는 따로 알아봐야 합니다. 최소 길이가 60바이트보다 크게 잡혀 있으면 1.144 μs라는 값도 커집니다. 어느 traffic class를 끊을 수 있게 할지는 `tc-mqprio(8)`나 `tc-taprio(8)`의 `fp`로 정합니다.

## Qbv: 명령이 지날 시간을 비워 둔다

18 μs로도 부족하거나 도착 시각이 거의 흔들리지 않아야 한다면, 명령이 지나갈 시간에 다른 프레임을 아예 막습니다. IEEE 802.1Qbv는 출력 포트의 traffic class마다 게이트를 두고, 게이트 제어 목록(GCL, Gate Control List)에 적힌 시각에 열고 닫습니다. 명령이 포트에 도착할 시각에 맞춰 5 μs씩 비워 두면 이렇게 됩니다.

```text
$ python3 tsn_path.py gate
gate: 12.3 to 12.3 us, 0 of 5000 later than 50 us
```

기다림이 없어졌습니다. 다만 비워 둔 시간 직전에 큰 프레임이 출발하면 그 시간을 침범합니다. 그래서 게이트가 닫히기 전에 끝낼 수 없는 프레임은 출발시키지 않아야 합니다. 이 빈 시간을 guard band라고 합니다.

누가 지키는지는 구현마다 다릅니다. Linux의 소프트웨어 taprio는 프레임을 꺼낼 때 그 프레임의 길이를 보고 창 안에 끝나지 않으면 보내지 않습니다. NXP LS1028A의 스위치는 길이를 따지지 않고 내보내므로, 드라이버가 최대 프레임만큼의 guard band를 하드웨어에 따로 켭니다. 장치 설명서에서 이 부분을 확인하고, 스스로 막지 않는 장치라면 GCL에 모든 게이트를 닫는 구간을 직접 넣습니다. [Ch 9](/blog/embedded/protocols/industrial-ethernet/chapter09-tsn-scheduling#한-포트의-시간-예산)의 시간표에 있는 16 μs 구간이 그것입니다. 소프트웨어 taprio는 [카드에 이미 넘긴 프레임은 보지 못하므로](/blog/embedded/protocols/industrial-ethernet/chapter09-tsn-scheduling#소프트웨어-모드는-이미-넘긴-프레임을-세지-않는다) 여기서도 이 구간을 두는 편이 안전합니다. 길이를 보지 않는 장치에 같은 시간표를 옮기면 꼭 필요합니다.

### 802.1AS: 시계가 어긋나면 더 나빠진다

게이트는 포트마다 자기 시계로 열립니다. 다섯 포트가 같은 시각을 알아야 하고, 그 일을 IEEE 802.1AS가 맡습니다. 이웃한 장치끼리 케이블 지연을 재면서 기준 시계의 시각을 한 단계씩 넘기는 방식입니다. 설정은 [Ch 9](/blog/embedded/protocols/industrial-ethernet/chapter09-tsn-scheduling#phc와-시스템-시계는-따로-맞춥니다)에서 봅니다.

세 번째 포트의 시계만 어긋나게 해 보겠습니다.

```text
$ python3 tsn_path.py gate --clock 4
gate: 16.3 to 16.3 us, 0 of 5000 later than 50 us
$ python3 tsn_path.py gate --clock 5
gate: 262.3 to 262.3 us, 5000 of 5000 later than 50 us
```

4 μs까지는 4 μs 늦을 뿐입니다. 5 μs가 되자 **모든 명령이 한 주기를 통째로 늦습니다.** 우선순위만 쓸 때보다 훨씬 나쁩니다.

![포트 3의 시계가 5 μs 늦어 명령이 게이트 앞에서 5 μs를 기다린다. 그 뒤 포트 4에 도착하면 5 μs 동안 열렸던 게이트가 막 닫혀서, 다음 주기에 열릴 때까지 245 μs를 더 기다린다](/images/blog/industrial-ethernet/diagrams/ch08-gate-miss.svg)

세 번째 포트가 늦게 열려 명령이 5 μs 늦게 나갔고, 네 번째 포트에 닿았을 때는 게이트가 이미 닫혔습니다. 견딜 수 있는 것은 **두 포트의 시계 차이**이고, 그 한도는 열린 시간에서 명령이 차지하는 시간을 뺀 값입니다. 여기서는 5 − 0.96 = 4.04 μs입니다. `--clock -5`처럼 빠른 쪽으로 어긋나도 결과는 같습니다.

위의 실험은 한 포트만 틀렸다고 가정했습니다. 실제로는 모든 시계가 조금씩 틀립니다. 옆 포트가 반대쪽으로 어긋나면 차이는 두 배가 됩니다. `--opposite`는 네 번째 포트에 같은 크기의 오차를 반대로 줍니다.

```text
$ python3 tsn_path.py gate --clock 2 --opposite
gate: 14.3 to 14.3 us, 0 of 5000 later than 50 us
$ python3 tsn_path.py gate --clock 2.03 --opposite
gate: 262.3 to 262.3 us, 5000 of 5000 later than 50 us
```

그래서 시계마다 허용할 오차는 기준 시계에서 **±2.02 μs**입니다. [Ch 2](/blog/embedded/protocols/industrial-ethernet/chapter02-realtime-requirements)의 가상 머신에서 소프트웨어로 시각을 찍은 `ptp4l`은 최대 4.313 μs의 오차를 보고했습니다. 이 여유의 두 배가 넘습니다. 그래서 게이트를 쓰려면 하드웨어가 시각을 찍는 장치가 필요합니다.

기준 시계가 고장 났을 때 무엇이 이어받는지도 정해 둡니다. 802.1AS에는 남은 장치 가운데서 기준 시계를 다시 뽑는 BMCA(Best Master Clock Algorithm)가 있습니다. 2024년에 나온 [802.1ASdm](https://1.ieee802.org/tsn/802-1asdm/)은 다시 뽑지 않고, 미리 함께 돌던 두 번째 시계로 넘어가는 hot standby를 정합니다. 장치가 어느 쪽을 지원하는지 묻고, 기준 시계를 꺼 보면서 그동안 명령이 게이트를 놓치는지 시험합니다.

시계가 다 맞아도 같은 일이 생깁니다. 제어기의 네트워크 카드가 게이트를 지원하지 않아 첫 포트만 우선순위로 보내는 경우입니다.

```text
$ python3 tsn_path.py gate --plain 1
gate: 12.3 to 262.3 us, 1691 of 5000 later than 50 us
```

첫 포트에서 사진 프레임에 4 μs 넘게 밀린 명령은 다음 게이트를 놓칩니다. **스위치만 바꾸고 제어기를 그대로 두면 바꾸기 전보다 더 자주 늦을 수 있습니다.** 프로그램이 명령을 늦게 넘겨도 똑같습니다.

### 명령의 게이트는 닫지 않는 방법

이렇게 무너지는 이유는 명령의 게이트까지 닫기 때문입니다. 명령의 게이트는 늘 열어 두고, 명령이 지날 시간에 다른 게이트만 닫는 구성도 가능합니다. traffic class 7이 명령이라면 GCL은 이렇게 다릅니다. 숫자의 비트 하나가 traffic class 하나이고, 1이면 열림입니다. 맨 위 비트가 명령의 게이트입니다. `0x7f`는 명령만 닫고 나머지를 모두 연 상태입니다.

| 구간 | 명령만 여는 구성 (`gate`) | 명령은 늘 여는 구성 (`open`) |
|---|---|---|
| 처음 5 μs | `0x80` | `0x80` |
| 나머지 245 μs | `0x7f` | `0xff` |

```text
$ python3 tsn_path.py open
open: 12.3 to 12.3 us, 0 of 5000 later than 50 us
$ python3 tsn_path.py open --clock 5
open: 12.3 to 17.3 us, 0 of 5000 later than 50 us
$ python3 tsn_path.py open --plain 1
open: 12.3 to 59.4 us, 48 of 5000 later than 50 us
```

모두 맞으면 결과가 같고, 어긋나면 한 주기를 놓치는 대신 우선순위만 쓰는 수준으로 물러납니다. 상한도 앞에서 구한 74.0 μs입니다. 공짜는 아닙니다. 명령의 게이트가 닫히지 않으니, 너무 일찍 나온 명령이나 잘못된 장치의 프레임도 다음 스위치로 그대로 흘러갑니다. 여러 명령이 순서대로 지나야 하는 설비에서는 이 점이 문제가 됩니다. 늦은 명령을 버리는 편이 안전한 설비라면 닫는 구성이 맞습니다.

## Qci: 한 장치가 약속보다 많이 보낼 때

지금까지는 명령의 우선순위를 명령만 쓴다고 가정했습니다. 같은 우선순위를 쓰는 다른 장치가 고장 나서, 주기마다 하나씩 보낼 프레임을 10 ms마다 100개씩 몰아 보내면 어떻게 될까요?

```text
$ python3 tsn_path.py priority --faulty
priority: 12.3 to 136.5 us, 170 of 5000 later than 50 us
$ python3 tsn_path.py gate --faulty
gate: 12.3 to 5012.3 us, 3000 of 5000 later than 50 us
$ python3 tsn_path.py gate --faulty --police
gate: 12.3 to 13.3 us, 0 of 5000 later than 50 us, 12375 frames dropped on entry
```

게이트가 오히려 피해를 키웠습니다. 5 μs 안에 이런 프레임이 다섯 개만 나가므로, 100개가 빠지는 데 20주기가 걸립니다. 출력 게이트는 줄을 나눌 뿐, 같은 줄에 선 프레임이 누구 것인지는 보지 않습니다.

그래서 들어오는 쪽에서 막습니다. IEEE [802.1Qci](https://1.ieee802.org/tsn/802-1qci/)의 PSFP(Per-Stream Filtering and Policing)는 프레임을 스트림별로 알아보고, 정한 크기와 시간과 양을 벗어나면 버립니다. `--police`는 그 장치의 프레임을 주기마다 하나만 들인 결과입니다.

![수신 프레임이 stream filter, maximum SDU size filter, stream gate, flow meter를 차례로 거쳐 출력 queue로 간다. 크기, 게이트, 양의 단계마다 폐기와 계수기가 따로 있다](/images/blog/industrial-ethernet/diagrams/ch08-qci-pipeline.svg)

그림의 순서는 IEEE 802.1 작업 그룹의 [P802.1Qcr 8.6.5 정리 제안](https://grouper.ieee.org/groups/802/1/files/public/docs2019/cr-seaman-8-6-5-organization-0719-v02.pdf)을 따릅니다. 가운데의 stream gate는 시각으로 거르므로 Qbv처럼 시계가 맞아야 합니다. 크기와 양으로 거르는 단계는 공통 시계가 없어도 됩니다.

### 버린 수를 읽는다

Linux에는 stream gate에 해당하는 `tc-gate(8)`가 있습니다. 가상 머신(Debian 12, 커널 6.1.0-56-arm64, iproute2 6.1.0)의 가상 케이블에 0.5초 열고 0.5초 닫는 게이트를 걸고, 10 ms 간격으로 프레임 400개를 보냈습니다. 가상 케이블을 만드는 명령과 프레임을 보내는 프로그램은 아래에서 뺐습니다. 직접 해 보려면 `ip link add`로 veth 한 쌍을 만들고, 한쪽에서 EtherType `0x88b5`인 프레임을 보냅니다.

```text
# tc filter add dev tsn1 ingress protocol 0x88b5 flower skip_hw \
    action gate clockid CLOCK_TAI base-time 0 \
    sched-entry open 500000000 -1 -1 sched-entry close 500000000 -1 -1
# tc -s filter show dev tsn1 ingress
...
	 number    0	gate-state open 	interval 500ms	 ipv wildcard	 max-octets wildcard
	 number    1	gate-state close 	interval 500ms	 ipv wildcard	 max-octets wildcard
...
	Action statistics:
	Sent 96800 bytes 400 pkt (dropped 170, overlimits 0 requeues 0)
```

닫힌 동안 도착한 170개가 버려졌습니다. 다시 돌렸을 때는 205개였습니다. 보내는 프로그램이 게이트의 시각에 맞추지 않았기 때문입니다. 실제 장비에서도 같은 숫자를 봅니다. 정상인 명령이 사라지는데 이 숫자가 오른다면, 보내는 시각이나 스트림을 알아보는 규칙이 틀렸다는 뜻입니다.

## CB: 케이블이 끊겨도 기다리지 않는다

앞의 기능은 늦지 않게 할 뿐, 끊긴 케이블을 대신하지 못합니다. 망을 링으로 만들어 두고 끊기면 길을 바꾸는 방법이 있지만 시간이 걸립니다. [Ch 7](/blog/embedded/protocols/industrial-ethernet/chapter07-profinet-io#mrp와-mrpd-복구-시간을-해석하기)에서 본 MRP의 재구성 시간은 보통 200 ms 미만입니다. 200 ms라면 250 μs 주기로는 명령 800개입니다.

[IEEE 802.1CB](https://1.ieee802.org/tsn/802-1cb/)의 FRER(Frame Replication and Elimination for Reliability)는 처음부터 두 벌을 보냅니다. 받는 쪽은 순서 번호를 보고 먼저 온 것만 받습니다. 길을 바꿀 필요가 없으니 기다림도 없습니다.

![보내는 쪽이 프레임 42를 복제해 스위치 X와 Y를 지나는 경로 A, 스위치 P와 Q를 지나는 경로 B로 함께 보내고, 받는 쪽은 먼저 온 42만 받는다](/images/blog/industrial-ethernet/diagrams/ch08-frer-replication.svg)

주의할 점이 셋 있습니다.

- 두 경로가 같은 스위치나 같은 전원을 거치면 그것이 고장 날 때 둘 다 잃습니다.
- 두 벌 모두 늦지 않아야 합니다. 앞의 상한 계산을 경로마다 따로 합니다.
- 한쪽이 끊겨도 받는 프로그램에는 아무 변화가 없습니다. 경로마다 도착한 수를 감시하지 않으면, 다음에 다른 쪽이 끊길 때 비로소 알게 됩니다.

## 표준 이름과 기능 맞추기

카탈로그에는 표준 번호가 적혀 있습니다. 많은 개정안이 지금은 IEEE 802.1Q 본판에 합쳐져 있어서, 새 장비의 문서에는 Qbv 대신 802.1Q의 "scheduled traffic"이라고 적힐 수도 있습니다.

| 하는 일 | 표준 | 공통 시계 | 지원해야 하는 곳 |
|---|---|---|---|
| 시계 맞추기 | 802.1AS | (이것이 만듦) | 시계를 넘기는 모든 장치 |
| 시간 게이트 | 802.1Qbv-2015 | 필요 | 명령이 지나는 모든 출력 포트 |
| 프레임 선점 | 802.1Qbu-2016, 802.3br | 필요 없음 | 케이블마다 양 끝 |
| 입구에서 거르기 | 802.1Qci-2017 | stream gate만 필요 | 믿지 못할 장치가 붙는 포트 |
| 두 벌 보내기 | 802.1CB-2017 | 필요 없음 | 나누는 곳과 합치는 곳 |
| 박자를 맞춰 모았다가 전달 | 802.1Qch-2017 | 필요 | 경로의 스위치 |
| 필요한 스트림을 망에 요청하고 설정 | 802.1Qcc-2018 | 해당 없음 | 장치와 설정 도구 |

[Qch](https://1.ieee802.org/tsn/802-1qch/)는 모든 스위치가 같은 박자로 프레임을 모았다가 내보내는 방식입니다. 망의 모양과 상관없이 지연을 쉽게 계산하는 것이 목적입니다. Qcc는 스트림이 많아 손으로 시간표를 짜기 어려울 때 필요합니다. 어떤 기능을 어떤 조건으로 묶을지는 산업 자동화용 프로파일인 [IEC/IEEE 60802](https://1.ieee802.org/tsn/iec-ieee-60802/)가 정하며, 2026년 6월 29일에 발행되었습니다.

TSN은 프레임이 언제 도착하는지까지만 다룹니다. 그 안의 값이 속도인지 위치인지는 PROFINET이나 OPC UA 같은 위쪽 프로토콜이 정합니다. PROFINET은 V2.4부터 이 표준 기능 위에서 도는 구성을 CC-D라는 등급으로 정의했습니다([PI FAQ](https://www.profinet.com/community/faq)). OPC UA PubSub의 전송 방식은 [Part 14 §7.3](https://reference.opcfoundation.org/specs/OPC-10000-14/7.3)에 있습니다. 같은 TSN 스위치에 꽂았다고 두 프로토콜이 서로 통하지는 않습니다.

## 내 설비에서 고르는 순서

먼저 계산합니다. 포트 수를 `N`, 가장 긴 다른 프레임의 시간을 `B`라고 합니다.

| 상한 | 요구 시간 안이면 | 이 설비에서 |
|---|---|---|
| 기다림 없는 시간 + `N` × `B` | 우선순위만 씀 | 74.0 μs, 실패 |
| 기다림 없는 시간 + `N` × 143바이트의 시간 | 선점을 더함 | 18.0 μs, 통과 |
| 기다림 없는 시간 + 시계 오차. 시계마다 오차가 (열린 시간 − 명령의 시간)의 절반보다 작을 때만 성립 | 게이트를 더함 | 오차가 ±2.02 μs 안이면 약 12.3 μs + 오차. 넘으면 한 주기를 놓쳐 262.3 μs |

이 설비라면 선점을 고르겠습니다. 요구를 채우면서 시계 맞추기와 시간표가 필요 없고, 두 포트까지는 선점이 꺼져도 견딥니다. 축끼리 도착 시각이 1 μs 안으로 맞아야 하거나 상한이 18 μs보다 짧아야 하면 그때 게이트로 갑니다. 명령과 같은 우선순위를 쓰는 다른 장치가 있다면 그 프레임의 시간도 상한에 더하고, 입구에서 거르는 기능을 함께 봅니다.

켠 뒤에도 늦는다면 증상으로 좁힙니다.

| 증상 | 먼저 볼 것 |
|---|---|
| 가끔 12 μs 안팎씩 늦음 | 선점이 꺼진 포트. `ethtool --show-mm`의 `TX active` |
| 거의 한 주기만큼 늦음 | 시계 오차, 게이트를 못 쓰는 앞 포트, 늦게 보내는 프로그램 |
| 특정 장치를 켜면 늦음 | 같은 우선순위를 쓰는 장치. 입구의 계수기 |
| 늦지 않고 사라짐 | stream gate나 게이트의 폐기 수, 스트림을 알아보는 규칙 |
| 게이트 설정이 거부됨 | 네트워크 카드의 시계 유무. [Ch 9의 오류 목록](/blog/embedded/protocols/industrial-ethernet/chapter09-tsn-scheduling#커널이-막는-조합) |

이 시뮬레이터는 실제 스위치를 잰 것이 아닙니다. 스위치 안의 지연을 2 μs로 고정했고, 명령이 하나이며, 시계 오차도 한두 포트에만 넣었습니다. 장비를 정할 때는 데이터시트의 최대 전달 지연과 내 프레임 길이를 넣어 상한을 다시 계산합니다.

## 전체 코드로 재현하기

Python 3만 있으면 됩니다. 난수의 시작값이 고정되어 있어 같은 결과가 나옵니다. `CYCLE`, `NEED`, `COMMAND`, `SWITCH`를 내 설비의 값으로 바꾸고 `--ports`로 포트 수를 정합니다.

<details>
<summary>tsn_path.py</summary>

```python title="tsn_path.py"
#!/usr/bin/env python3
"""tsn_path.py MODE - one motor command crosses five output ports. Which TSN feature gets it
there in time, and what happens when one port is not set up like the others? Times in ns."""
import argparse
import random
from collections import deque

BYTE = 8                                 # one byte at 1 Gbit/s
CYCLE, NEED = 250_000, 50_000            # a command every 250 us, used 50 us after its tick
COMMAND, SWITCH = 100, 2_000             # command frame in bytes with FCS; delay inside a switch
WINDOW = 5_000                           # gate mode: time reserved at each port
HIGH, LOW = 0, 1


def wire(size):
    return (size + 20) * BYTE            # preamble 8 + gap 12


def gate_start(kind, t, need, mode, opens):
    """Earliest time >= t when a frame that needs `need` ns may start."""
    if mode not in ("gate", "open"):
        return t
    while True:
        at = (t - opens) % CYCLE         # position in this port's schedule, window first
        left = (WINDOW if kind == HIGH else CYCLE) - at
        closed = kind == HIGH and at >= WINDOW or kind == LOW and at < WINDOW
        if kind == HIGH and mode == "open":
            return t                     # the command's gate never closes
        if not closed and left >= need:  # must also end before the gate closes
            return t
        t += (WINDOW if kind == LOW and at < WINDOW else CYCLE) - at


def port(high, low, mode, opens):
    """Send two queues through one port. Returns the end of every command frame."""
    high, low, now, done = deque(high), deque(low), 0, []
    while high:
        t, size, tick = high[0]
        h = gate_start(HIGH, max(now, t), wire(size), mode, opens)
        if low:
            l = gate_start(LOW, max(now, low[0][0]), wire(low[0][1]), mode, opens)
            if l < h:                    # the other frame starts first
                t_low, s_low = low.popleft()
                now = l + wire(s_low)
                if mode == "preempt" and h < now:
                    sent = max(-(-(h - l) // BYTE) - 8, 60)     # at least 60 bytes go out
                    if s_low - sent >= 64:                      # and at least 64 must remain
                        now = l + (8 + sent + 4 + 12) * BYTE    # check value, then the gap
                        low.appendleft((now, s_low - sent))
                continue
        high.popleft()
        now = h + wire(size)
        if tick is not None:
            done.append((h + wire(size) - 96, tick))
    return done


def main():
    p = argparse.ArgumentParser()
    p.add_argument("mode", choices=("fifo", "priority", "preempt", "gate", "open"))
    p.add_argument("--ports", type=int, default=5)
    p.add_argument("--plain", type=int, default=0, help="ports that only know priority")
    p.add_argument("--clock", type=float, default=0, help="clock error of port 3 in us")
    p.add_argument("--opposite", action="store_true", help="port 4 is wrong by the same amount, the other way")
    p.add_argument("--faulty", action="store_true", help="a device floods the command's queue")
    p.add_argument("--police", action="store_true", help="let one frame per cycle in")
    p.add_argument("--cycles", type=int, default=5000)
    p.add_argument("--seed", type=int, default=1)
    o = p.parse_args()
    rng = random.Random(o.seed)
    commands, planned, dropped = [(k * CYCLE, k * CYCLE) for k in range(o.cycles)], 0, 0
    for n in range(1, o.ports + 1):
        mode = "priority" if n <= o.plain else o.mode
        low, t = [], 0.0                 # other traffic: about 60% of every link
        while t < (o.cycles + 1) * CYCLE:
            size = rng.choice((123, 600, 1522, 1522))
            low.append((int(t), size))
            t += rng.expovariate(1) * wire(size) / 0.6
        high = [(t, COMMAND, tick) for t, tick in commands]
        if o.faulty and n == 2:          # should send one frame per cycle, sends 100 at once
            burst = 1 if o.police else 100
            dropped = (100 - burst) * len(range(0, o.cycles, 40))
            high = sorted(high + [(k * CYCLE, COMMAND, None) for k in range(0, o.cycles, 40)
                                  for _ in range(burst)], key=lambda f: f[0])
        if mode == "fifo":
            merged = sorted(high + [(t, s, None) for t, s in low], key=lambda f: f[0])
            done = port(merged, [], mode, 0)
        else:
            opens = planned + round(o.clock * 1000) * (1 if n == 3 else -1 if n == 4 and o.opposite else 0)
            done = port(high, low, mode, opens)
        last = n == o.ports
        commands = [(end + (0 if last else SWITCH), tick) for end, tick in done]
        planned += wire(COMMAND) - 96 + SWITCH
    delay = [end - tick for end, tick in commands]
    late = sum(d > NEED for d in delay)
    print(f"{o.mode}: {min(delay) / 1000:.1f} to {max(delay) / 1000:.1f} us, "
          f"{late} of {len(delay)} later than {NEED // 1000} us"
          + (f", {dropped} frames dropped on entry" if o.police else ""))


main()
```

</details>

## 정리

- "TSN 지원"은 답이 아닙니다. 필요한 기능 이름과, 그 기능이 경로의 어느 포트에서 켜지는지를 묻습니다.
- 우선순위의 상한은 포트마다 긴 프레임 하나, 선점의 상한은 포트마다 143바이트입니다. 합격은 관측한 최댓값이 아니라 이 상한으로 정합니다.
- 시간 게이트는 가장 정확하지만 가장 크게 무너집니다. 두 포트의 시계 차이가 여유를 넘으면 모든 명령이 한 주기 늦습니다. 이 설비에서는 시계마다 ±2.02 μs까지입니다.
- 게이트는 같은 줄에 선 고장 난 장치를 막지 못합니다. 그 일은 입구의 Qci가 합니다.

다음 [Ch 9: TSN 스케줄링](/blog/embedded/protocols/industrial-ethernet/chapter09-tsn-scheduling)에서는 포트 하나의 시간표를 직접 계산해 Linux `taprio`에 넣습니다.

## 근거 자료

- [IEEE 802.1 TSN Task Group](https://1.ieee802.org/tsn/): 표준 목록과 802.1Q에 합쳐진 개정안. 표준 본문은 유료라 공개된 설명까지만 썼습니다.
- [Ojewale 등, Multi-level Preemption in TSN](https://www.cister-labs.pt/docs/multi_level_preemption_in_tsn__feasibility_and_requirements_analysis/1638/attach.pdf): 끊을 수 없는 최대 길이 143바이트와 1 Gbit/s에서의 1.144 μs
- Linux v6.12: MAC Merge의 상태([`ethtool-netlink.rst`](https://github.com/torvalds/linux/blob/v6.12/Documentation/networking/ethtool-netlink.rst)), 소프트웨어 게이트의 guard band([`sch_taprio.c` 731~738행](https://github.com/torvalds/linux/blob/v6.12/net/sched/sch_taprio.c#L731-L738)), LS1028A 스위치의 guard band([`felix_vsc9959.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/net/dsa/ocelot/felix_vsc9959.c#L1459-L1471))
- [ethtool 6.15의 `ethtool(8)`](https://git.kernel.org/pub/scm/network/ethtool/ethtool.git/tree/ethtool.8.in?h=v6.15): `--set-mm`의 옵션
- [IEEE 802.1ASdm-2024](https://1.ieee802.org/tsn/802-1asdm/): BMCA를 쓰지 않는 hot standby
- [iproute2 v6.12.0 `tc-gate.8`](https://git.kernel.org/pub/scm/network/iproute2/iproute2.git/tree/man/man8/tc-gate.8?h=v6.12.0)과 같은 판의 `tc-mqprio.8`, `tc-taprio.8`

## 관련 항목

- [Ch 2: 실시간 요구사항](/blog/embedded/protocols/industrial-ethernet/chapter02-realtime-requirements) — 시계 오차를 재는 방법과 위의 4.313 μs가 나온 실험이 있습니다.
- [Ch 6: PROFINET 개요](/blog/embedded/protocols/industrial-ethernet/chapter06-profinet) — 100 Mbit/s 한 줄에서 포트마다 기다리는 시간을 더 자세히 계산합니다.
- [Ch 7: PROFINET IO 모델](/blog/embedded/protocols/industrial-ethernet/chapter07-profinet-io) — 링이 끊겼을 때 연결이 버티는 시간을 봅니다.
- [Ch 12: 산업용 이더넷 프로토콜 비교](/blog/embedded/protocols/industrial-ethernet/chapter12-comparison) — TSN 위에 올릴 프로토콜까지 함께 고릅니다.
