---
title: "PROFINET 개요 분석 — RT·IRT 클래스와 실시간 등급"
slug: "embedded/protocols/industrial-ethernet/chapter06-profinet"
date: 2026-05-13T09:06:00
updated: 2026-12-23T09:00:00+09:00
description: "1 ms 주기로 도는 드라이브 10대에 PROFINET RT로 충분한지, IRT를 사야 하는지를 정합니다. 지나는 포트 수와 앞 프레임으로 가장 늦은 도착을 계산하고, 시뮬레이터로 확인한 뒤 장치 파일(GSDML)에서 지원 주기를 읽습니다."
series: "Industrial Ethernet 심화"
seriesOrder: 6
tags: [profinet, siemens, rt, irt]
draft: false
topics: ["embedded", "embedded/protocols"]
---

## 한 줄 요약

> **"늦지만 않으면 된다면 RT, 모두가 같은 순간에 움직여야 하면 IRT입니다."** RT로 되는지는 지나는 포트 수에 앞 프레임의 시간을 곱해 보면 알 수 있고, IRT로 되는지는 모든 장치의 프레임이 예약 구간에 들어가는지로 정해집니다.

드라이브 10대를 케이블 한 줄로 이은 설비가 있습니다. 드라이브마다 작은 스위치가 들어 있어서, 옆 드라이브의 프레임을 받아 다음으로 넘깁니다. 드라이브는 1 ms마다 자기 위치값을 제어기로 보냅니다. 줄 끝에는 카메라가 있고, 사진도 같은 케이블을 지나 제어기로 갑니다. 링크는 100 Mbit/s입니다.

![제어기에 드라이브 1부터 10까지 한 줄로 이어지고 줄 끝에 카메라가 붙은 망. 드라이브마다 스위치가 들어 있다. 드라이브 10의 위치값은 1 ms마다 출력 포트 10개를 지나고, 카메라의 사진도 같은 케이블로 제어기에 간다](/images/blog/industrial-ethernet/diagrams/ch06-profinet-line.svg)

PROFINET에는 주기 데이터를 보내는 방식이 여럿 있습니다. RT(Real-Time)는 표준 이더넷 스위치에서도 쓸 수 있고, IRT(Isochronous Real-Time)는 전용 하드웨어가 든 장치를 요구합니다. 이 글의 질문은 하나입니다. **이 설비에 RT로 충분할까요, 아니면 IRT 장치를 사야 할까요?** 가장 늦은 도착 시각을 손으로 계산하고, 작은 시뮬레이터로 맞춰 보고, 장치 파일에서 그 답을 쓸 수 있는지 확인합니다.

[Ch 1](/blog/embedded/protocols/industrial-ethernet/chapter01-overview#원인-2-앞-프레임이-이미-나가고-있다)에서 본 두 가지를 이어서 씁니다. 우선순위를 줘도 이미 나가고 있는 프레임은 기다려야 하고, 시간을 나누면 그 기다림이 사라집니다. 거기서는 스위치가 하나였습니다. 이 글에서는 여러 대를 지납니다.

## 무엇이 필요한지부터 가른다

"1 ms 주기"라는 말에는 서로 다른 두 요구가 섞여 있습니다.

첫째는 늦지 않는 것입니다. 이번 주기의 값이 다음 주기 전에만 오면 됩니다. 0.1 ms에 오든 0.6 ms에 오든 상관없습니다. 컨베이어의 센서나 밸브가 대개 이렇습니다.

둘째는 같은 순간에 움직이는 것입니다. 축 여러 개가 함께 종이를 당기거나 로봇 팔을 움직인다면, 모든 축이 같은 시각의 위치를 재고 같은 시각에 새 목표를 적용해야 합니다. 값이 제때 와도 도착 시각이 매번 다르면, 받는 대로 쓰는 축들은 서로 어긋납니다.

| | RT | IRT |
|---|---|---|
| 스위치가 하는 일 | 주기 데이터를 먼저 내보냄 | 정해진 시각에 길을 비워 둠 |
| 약속하는 것 | 다른 일반 프레임보다 먼저 나감 | 보내는 시각과 도착하는 시각 |
| 장치끼리의 시계 | 요구하지 않음 | 1 μs 안으로 맞춤 |
| 필요한 하드웨어 | 표준 이더넷. 스위치 조건은 [아래](#계산이-깨지는-경우) | IRT를 지원하는 장치와 스위치 |

PROFINET을 관리하는 PI(PROFIBUS & PROFINET International)의 [설계 지침](https://www.profibus.com/download/profinet-installation-guidelines)(Design Guideline 1.59, 2025년)은 대강의 경계를 이렇게 둡니다. 공정이 요구하는 시간이 10 ms보다 길면 RT로 되고, 5 ms보다 짧고 250 μs보다 길면 시계를 맞춘 IRT나 TSN(Time-Sensitive Networking)을 씁니다(2.2.2절). TSN은 [Ch 8](/blog/embedded/protocols/industrial-ethernet/chapter08-tsn)에서 다룹니다.

이 숫자는 장치가 새 값을 보내는 간격인 갱신 주기가 아니라 공정의 요구 시간입니다. 입력을 읽고, 보내고, 계산하고, 다시 보내 출력하는 과정을 다 합친 것입니다. RT에서는 이 단계들의 주기가 서로 맞춰져 있지 않아서, 단계마다 방금 지나간 차례를 한 번씩 더 기다릴 수 있습니다. 같은 지침의 7.1.4절 예는 갱신 주기 2 ms, 제어기 주기 15 ms, 장치 주기 3 ms입니다. 이때 반응 시간은 16.2~41.2 ms로 벌어지고, 갱신 주기를 1 ms로 줄여도 최악은 39.2 ms입니다. 그러니 갱신 주기 1 ms만 보고 "5 ms보다 짧으니 IRT"라고 정하면 안 되고, 1 ms로 보내면 1 ms 안에 반응한다고 생각해서도 안 됩니다.

이제 첫째 요구, 곧 1 ms 안에 도착하는지부터 계산합니다.

## RT: VLAN 우선순위로 대기를 줄이기

### 프레임 하나가 차지하는 시간

계산의 재료는 프레임의 길이입니다. PROFINET의 주기 데이터는 TCP/IP 없이 이더넷 프레임에 바로 실립니다. 앞쪽의 VLAN(Virtual LAN) 태그 4바이트 안에 우선순위 3비트가 있고, PROFINET은 여기에 6을 넣습니다.

![RT 프레임의 배치. preamble 8, 목적지 6, 출발지 6, VLAN 태그 4, 종류 2(0x8892), FrameID 2, IO 데이터 40 이상, 상태 4, FCS 4, 빈 간격 12바이트. VLAN 태그 안의 우선순위 3비트가 6이다. 합은 IO 데이터 + 48바이트](/images/blog/industrial-ethernet/diagrams/ch06-profinet-rt-frame.svg)

FrameID는 어느 연결의 데이터인지 알리는 번호입니다. 상태 4바이트에는 보낸 쪽의 주기 번호 2바이트와, 이 데이터를 믿어도 되는지를 적은 2바이트가 들어 있습니다([Ch 7](/blog/embedded/protocols/industrial-ethernet/chapter07-profinet-io#iocr-주기와-apdu-status-읽기)). IO 데이터는 모듈마다 붙는 상태 바이트까지 합친 길이이고, 40바이트보다 짧으면 40바이트로 채웁니다. 앞뒤에 붙는 것을 모두 더하면 48바이트이므로 시간은 이렇게 구합니다.

```text
frame time = (IO data + 48) x 8 / link speed        IO data: at least 40 bytes
60 bytes at 100 Mbit/s:      (60 + 48) x 0.08 us = 8.64 us
1518-byte Ethernet frame:    (1518 + 20) x 0.08 us = 123.04 us
```

위치값 프레임은 8.64 μs, 사진을 나르는 가장 긴 프레임은 VLAN 태그가 없을 때 123.04 μs입니다. 드라이브 10대를 다 합쳐도 1 ms의 8.6%뿐입니다. PI의 지침도 60바이트짜리 장치 하나를 1 ms에 0.86%로 적고, 주기 데이터가 20% 아래면 따로 할 일이 없다고 합니다(표 7-3, 7-4). 사용률만 보면 걱정할 것이 없어 보입니다.

그림대로인지 실제 프레임으로 확인합니다. 공개 PROFINET 장치 스택인 [p-net](https://github.com/rtlabs-com/p-net/tree/v0.2.0)의 예제 장치에 [파이썬 제어기](https://github.com/f0rw4rd/profinet-py/tree/v0.6.8)를 붙여, 1 ms 주기로 IO 8바이트를 주고받게 했습니다. 장치가 보낸 프레임입니다([실행 스크립트](#전체-코드로-재현하기)).

```text
interval_ms  bytes  priority  ethertype  cycle_counter
      0.994     64         6     0x8892          32032
      1.024     64         6     0x8892          32064
      0.985     64         6     0x8892          32096
      1.000     64         6     0x8892          32128
      0.993     64         6     0x8892          32160
      1.010     64         6     0x8892          32192
      1.002     64         6     0x8892          32224
      1.001     64         6     0x8892          32256
13657 frames, interval 0.511 to 12.757 ms
```

우선순위 6과 종류 `0x8892`가 보입니다. 길이 64바이트는 캡처에 잡히지 않는 FCS 4, preamble 8, 빈 간격 12를 더하면 88바이트이고, 계산식의 `40 + 48`과 같습니다.

`cycle_counter`는 31.25 μs를 1로 세는 시계입니다. 매번 32씩 늘었으니 장치는 1 ms마다 보낸다고 말하고 있습니다. 그런데 실제 간격은 1 ms 근처에서 조금씩 다르고, 마지막 줄처럼 전체를 보면 0.5 ms부터 12.8 ms까지 벌어집니다. 가장 긴 간격은 컴퓨터의 부하에 따라 크게 달라집니다. 중간에 스위치도 다른 트래픽도 없으므로 망에서 줄을 선 것이 아닙니다. 프레임을 보내는 프로그램이 VM에서 제때 실행되지 못한 쪽이고, Ch 1의 원인 3에 해당합니다. **설정한 주기는 장치의 계획이지, 받는 쪽에서 본 간격이 아닙니다.** 여기서부터는 망에서 생기는 어긋남만 따로 봅니다.

### 포트마다 다시 기다린다

우선순위 6인 프레임이라도 이미 나가고 있는 사진 프레임은 끝까지 기다립니다. 드라이브 10의 위치값은 출력 포트를 10개 지납니다. 한 번 끼어들었으니 그다음부터는 앞이 비어 있을 것 같지만 그렇지 않습니다.

보통의 스위치는 프레임을 끝까지 받은 다음 내보냅니다. 이 방식을 저장 후 전달(store and forward)이라고 합니다. 앞서간 사진 프레임은 다음 스위치에서 막 나가기 시작했는데, 짧은 위치값 프레임이 곧바로 따라붙습니다. 그래서 같은 사진 프레임을 포트마다 다시 기다립니다. 아래 그림에서 빨간 칸이 위치값 프레임입니다. 줄이 바뀔 때마다 사진 프레임 1의 뒤에 다시 서는 것을 봅니다.

![드라이브 10, 9, 8의 출력 포트를 차례로 그린 시간 축. 빨간 위치값 프레임이 첫 포트에서 사진 프레임 1을 118 μs 기다려 나가고, 다음 두 포트에서도 같은 사진 프레임 1에 다시 막혀 114 μs씩 기다린다](/images/blog/industrial-ethernet/diagrams/ch06-profinet-wait.svg)

이 망을 시뮬레이터 `rtirt.py`에 넣습니다. 카메라는 Ch 1과 같이 4.3 ms마다 가장 긴 프레임 20개를 한꺼번에 보내고(평균 55.8 Mbit/s), 드라이브마다 시계가 조금씩 달라 프레임이 겹치는 위치가 계속 바뀝니다. 스위치가 프레임을 처리하는 시간은 2 μs로 가정했습니다. 먼저 카메라가 없을 때와 있을 때입니다.

```bash
python3 rtirt.py
python3 rtirt.py --load camera
```

```text
drive 10: 104.4 to 113.0 us, varies by 8.6 us, 0 of 5000 later than one cycle
limit by hand: path 104.4 + full frames 0.0 + other drives 77.8 = 182.2 us
controller link: drives 8.6%, load 0.0 Mbit/s
drive 10: 104.4 to 1334.4 us, varies by 1230.0 us, 1357 of 5000 later than one cycle
limit by hand: path 104.4 + full frames 1230.4 + other drives 77.8 = 1412.6 us
controller link: drives 8.6%, load 55.8 Mbit/s
```

첫 줄은 가장 먼 드라이브 10의 값이 제어기에 닿기까지 걸린 시간의 범위입니다. 카메라가 없으면 0.1 ms 남짓입니다. 카메라를 켜면 가장 늦은 값이 1334 μs로 주기 1 ms를 넘습니다.

늦은 횟수 1357은 믿지 않습니다. 이 모델은 프레임의 길이가 모두 같아 두 프레임이 똑같은 순간에 만나는 일이 잦고, 그때 누구를 먼저 보내느냐에 따라 10%에서 34%까지 달라집니다. 스위치의 처리 시간을 1 ns만 흔들면 가장 늦은 값이 1286 μs로 줄지만, 1 ms를 넘는 것은 같습니다. 그래서 여기서는 가장 늦은 값만 봅니다.

둘째 줄은 시뮬레이션이 아니라 손계산입니다. 세 가지를 더합니다.

| 항목 | 식 | 10대 한 줄 |
|---|---|---:|
| 길을 지나는 시간 | 포트 수 × 자기 프레임 + 스위치 수 × 2 μs | 10 × 8.64 + 9 × 2 = 104.4 |
| 앞 프레임 | 포트 수 × 123.04 μs | 1230.4 |
| 같은 우선순위의 다른 장치 | 나머지 장치 수 × 8.64 μs | 77.8 |

마지막 항목은 다른 드라이브 9대가 하필 모두 앞에 서는 경우입니다. 우선순위가 같으면 먼저 온 순서대로 나가기 때문입니다. `--bunch`를 주면 모든 드라이브의 프레임이 포트에서 만나도록 맞추고, 카메라가 없을 때의 상한 182.2 μs가 그대로 나옵니다.

카메라를 켠 결과는 상한보다 78 μs 작습니다. 사진 프레임을 뒤따라가는 동안에는 자기 프레임을 옮기는 시간 8.64 μs가 기다리는 시간 안에 겹치기 때문입니다. 첫 포트에서 123.04, 나머지 아홉 포트에서 125.04씩, 여기에 자기 프레임 8.64와 다른 드라이브 77.76을 더하면 1334.8 μs로 시뮬레이션과 맞습니다. 상한이 모두 실현되려면 포트마다 서로 상관없는 긴 프레임이 막 나가기 시작해야 합니다.

### 줄을 나누면 들어온다

식에서 큰 것은 `포트 수 × 123 μs`입니다. 장치를 바꾸기 전에 포트 수부터 줄입니다. 드라이브를 5대씩 두 줄로 나누어 제어기의 서로 다른 포트에 꽂습니다. 카메라가 붙은 줄은 이렇게 됩니다.

```bash
python3 rtirt.py --load camera --drives 5
```

```text
drive 5: 51.2 to 665.9 us, varies by 614.7 us, 0 of 5000 later than one cycle
limit by hand: path 51.2 + full frames 615.2 + other drives 34.6 = 701.0 us
controller link: drives 4.3%, load 55.8 Mbit/s
```

늦어도 0.7 ms입니다. 제어기에 포트가 하나뿐이면 앞에 스위치를 하나 놓습니다. 그러면 지나는 포트가 6개가 되고 마지막 포트에서 10대가 다시 만나 상한은 877.8 μs입니다. 그래도 1 ms 안입니다.

다만 도착 간격은 1 ms가 아니라 0.4~1.6 ms 사이에서 흔들립니다. 1 ms마다 읽는 제어기는 어떤 주기에는 새 값을 못 보고 어떤 주기에는 두 개를 봅니다. 그래도 되는 설비라면 IRT를 살 이유가 없습니다. Ch 1에서 우선순위만으로 부족했던 것은 허용치를 0.1 ms로 잡았기 때문입니다. 그 요구라면 포트 하나의 123 μs로도 이미 넘치므로 두 줄로 나눠도 되지 않습니다.

한 줄에 몇 대까지 되는지도 같은 식으로 나옵니다. 장치가 한 대 늘 때마다 상한은 길을 지나는 10.64, 앞 프레임 123.04, 다른 장치 8.64를 더해 142.32 μs씩 커집니다. 7대의 상한은 985.6 μs로 1 ms에 들어가고, 8대는 1127.9 μs로 넘칩니다. 시뮬레이션도 7대에서는 933.6 μs, 8대에서는 1065.5 μs로 갈립니다. 7대는 여유가 14 μs뿐이라, 스위치의 처리 시간이 2 μs가 아니라 10 μs면 상한이 1034 μs가 됩니다. 제품의 값을 `--switch`에 넣고 다시 봅니다.

PI의 지침이 저장 후 전달 스위치에 허용하는 개수도 비슷합니다(표 7-1).

| 갱신 주기 | 1 ms | 2 ms | 4 ms | 8 ms |
|---|---:|---:|---:|---:|
| 세 항목을 더해 구한 포트 수 | 7 | 14 | 28 | 56 |
| PI 지침의 스위치 수 | 7 | 14 | 28 | 58 |

지침은 이만큼 이으면 가장 나쁜 경우에 갱신 주기를 다 쓴다고만 적고 식은 밝히지 않습니다. 그래도 값이 가까우니 처음 어림하기에는 충분합니다. 세는 법은 조금 다릅니다. 지침은 제어기와 장치 사이의 스위치만 세고, 이 글은 보내는 장치 자신의 포트까지 셉니다. 이 설비는 줄 끝 드라이브 뒤에 카메라가 있어 그 포트에서도 사진을 기다리기 때문입니다. 지침은 고장을 찾고 관리하기 쉽도록 한 줄을 45대까지로 계획하라고도 권합니다(7.3.1절).

표를 거꾸로 읽으면 다른 길도 보입니다. 갱신 주기를 2 ms로 늘려도 된다면 10대 한 줄도 그대로 쓸 수 있습니다.

> ⚠️ 갱신 주기를 늘리면 끊김을 알아채는 시간도 함께 늘어납니다. 지침의 기본값대로 세 번을 놓쳤을 때 끊겼다고 본다면 1 ms에서는 3 ms, 2 ms에서는 6 ms입니다(7.2.2절). 늘어난 시간 안에 설비가 안전하게 멈추는지 먼저 확인합니다. 늦은 프레임을 가리려고 감시 횟수를 늘리지는 않습니다.

### 계산이 깨지는 경우

위의 식에는 가정이 둘 있습니다. 하나는 지나는 스위치가 모두 우선순위 6을 먼저 내보낸다는 것입니다. PI의 설명서는 RT 망에 쓸 시중 스위치의 조건으로 이 우선 처리와 함께 100 Mbit/s 전이중(보내기와 받기를 동시에 함), 자동 협상, 이웃 장치를 찾는 LLDP(Link Layer Discovery Protocol) 지원을 듭니다(System Description 3.1절).

다른 하나는 사진의 우선순위가 6보다 낮다는 것입니다. 번호가 낮아도 스위치의 큐가 적으면 같은 줄에 설 수 있습니다. 우선순위 여덟 개를 큐 두 개에 나누는 스위치에서는 흔히 4~7이 한 큐를 씁니다. 게다가 PI의 지침은 카메라나 음성 장비 가운데 자기 프레임에 스스로 높은 우선순위를 붙이는 것이 있다고 경고합니다(7.3.4절). 사진이 우선순위 6으로 나오면 어떻게 될까요?

```bash
python3 rtirt.py --load camera --drives 5 --load-prio 6
```

```text
drive 5: 51.2 to 3063.6 us, varies by 3012.4 us, 2409 of 5000 later than one cycle
limit by hand: path 51.2 + full frames 615.2 + other drives 34.6 = 701.0 us
controller link: drives 4.3%, load 55.8 Mbit/s
```

두 줄로 나눠 통과했던 구성이 3 ms까지 늦습니다. 위치값이 사진 프레임 20개 뒤에 줄을 서기 때문이고, 손계산의 701 μs는 더는 상한이 아닙니다. 카메라 설정에서 우선순위를 끄고, 끌 수 없거나 붙이는지 확실하지 않으면 케이블을 나눕니다.

스위치를 바꾸는 방법도 있습니다. 결과를 나란히 놓으면 이렇습니다. 모두 10대 한 줄입니다. 위의 세 줄은 카메라를 켠 것이고, 아래 두 줄은 카메라 대신 포트마다 다른 장비가 긴 프레임을 쉬지 않고 보내는 경우라 서로 견줍니다.

| 바꾼 것 | 옵션 | 가장 늦은 도착 | 읽는 법 |
|---|---|---:|---|
| (기준) | | 1334.4 μs | 1 ms를 넘음 |
| 1 Gbit/s 링크 | `--mbit 1000` | 144.6 μs | 모든 프레임이 10분의 1 |
| 컷스루 스위치 | `--cut` | 378.6 μs | 같은 카메라를 따라갈 때만 짧음 |
| 저장 후 전달, 포트마다 다른 트래픽 | `--load every` | 1033.4 μs | 아래 줄의 기준 |
| 컷스루, 포트마다 다른 트래픽 | `--cut --load every` | 959.7 μs | 74 μs만 줄어듦 |

컷스루(cut through)는 목적지만 읽으면 바로 다음 포트로 넘기는 방식입니다. 앞선 사진 프레임도 함께 앞으로 나아가므로 포트마다 다시 막히지 않습니다. PI의 지침은 이런 스위치라면 1 ms에 64대까지 허용합니다(표 7-2). 하지만 포트마다 다른 장비가 긴 프레임을 보내면 컷스루도 그 앞에서 기다립니다. 표의 마지막 줄은 1 ms 안이지만 손계산의 상한은 1334.8 μs이고, `--seed 5`로 돌리면 실제로 1018 μs가 나옵니다. 64대라는 숫자는 망에 일반 트래픽이 얼마나 끼어드는지 확인한 뒤에 씁니다.

링크를 1 Gbit/s로 올리는 것이 가장 효과가 크지만 드라이브가 지원해야 합니다. 한 구간만 100 Mbit/s로 남아도 그 구간에서는 긴 프레임 하나에 123 μs가 걸립니다.

## IRT: 동기화된 예약 구간

두 줄로 나눈 RT는 늦지 않았습니다. 그래도 도착 시각은 615 μs나 흔들립니다. 드라이브들이 같은 순간에 움직여야 한다면 줄을 더 나누어도 해결되지 않습니다. 포트 하나만 지나도 123 μs는 흔들리기 때문입니다.

IRT는 주기의 앞부분을 예약 구간(red phase)으로 떼어 놓습니다. 장치마다 언제 보낼지를 미리 계산해 두고, 그 시간에는 다른 프레임이 끼어들지 못합니다. 사진 같은 나머지 프레임은 뒤의 개방 구간(green phase)에 우선순위대로 나갑니다. 다음 예약 구간이 시작되기 전에 다 보내지 못할 프레임은 스위치가 붙잡아 두었다가 다음 개방 구간에 보냅니다([PI System Description](https://www.profibus.de/fileadmin/media/downloadsection/technical_description_%26_books/PROFINET_System_Description_engl_2018_Update.pdf) 5.1절).

![제어기로 가는 포트의 1 ms. RT에서는 드라이브 프레임이 사진 프레임 사이로 불규칙하게 들어간다. IRT에서는 주기 시작의 예약 구간 86.4 μs에 드라이브 10대가 모두 나가고, 개방 구간에 사진 프레임 7개가 나가며, 끝의 52 μs는 비워 둔다](/images/blog/industrial-ethernet/diagrams/ch06-profinet-cycle.svg)

같은 10대 한 줄에 카메라를 켠 채 방식만 바꿉니다.

```bash
python3 rtirt.py --mode irt --load camera
```

```text
plan: 10 drives need 86.4 us, limit 500.0 us, 10 fit
drive 10: 26.6 to 26.6 us, varies by 0.0 us, 0 of 5000 later than one cycle
controller link: drives 8.6%, load 55.8 Mbit/s
```

5000번 모두 같은 시간이 걸렸습니다. 손계산으로도 `8.64 + 9 × 2 = 26.64 μs`, 곧 자기 프레임과 스위치 아홉 대의 처리 시간뿐입니다. 카메라가 보낸 양은 RT 때와 같습니다. 사진이 밀리기는 해도 개방 구간이 넉넉해서 결국 다 갔습니다.

흔들림이 정확히 0인 것은 시계가 완벽한 모델이기 때문입니다. 실제 IRT의 약속은 1 μs 미만입니다.

### 예약 구간에 다 들어가지 않으면

IRT라고 해서 장치를 마음껏 늘릴 수 있는 것은 아닙니다. 제어기로 가는 마지막 케이블로는 모든 장치의 프레임이 차례로 지나가야 합니다. 그래서 필요한 예약 구간은 `장치 수 × 프레임 시간`입니다. 10대면 86.4 μs입니다. 시뮬레이터는 이 구간을 주기의 절반까지로 제한했습니다. Siemens의 STEP 7에서는 주기 데이터의 몫을 최대 25, 37.5, 50% 가운데서 고르고, 고성능 옵션을 켤 수 있는 구성이면 90%까지 고릅니다([PROFINET with STEP 7](https://cache.industry.siemens.com/dl/files/856/49948856/att_897210/v1/profinet_step7_v18_function_manual_en-US_en-US.pdf) 2022년 11월판 6.5.6절). 입출력까지 주기에 맞추는 구성에서는 90%를 피하라고 합니다(6.6.4절).

주기를 250 μs로 줄이고 드라이브를 16대로 늘려 봅니다. 필요한 구간은 138.2 μs인데 절반은 125 μs입니다. 실제 설계 도구라면 이런 계획은 고쳐야 합니다. 여기서는 들어가지 못한 드라이브 15와 16을 RT로 보내게 했습니다.

```bash
python3 rtirt.py --mode irt --load camera --cycle 250 --drives 16
```

```text
plan: 16 drives need 138.2 us, limit 125.0 us, 14 fit
drive 16: 38.6 to 295.2 us, varies by 256.5 us, 336 of 5000 later than one cycle
controller link: drives 55.3%, load 0.0 Mbit/s
```

들어간 14대는 여전히 흔들리지 않지만, 드라이브 16은 한 주기를 넘겨 도착하기도 합니다. `--seed`를 2~5로 바꾸면 1.2~1.5 ms, 곧 대여섯 주기까지 늦습니다. 남은 구간이 129 μs뿐이라, 123 μs짜리 사진 프레임 하나가 먼저 들어가면 드라이브 16은 다음 주기까지 밀리고 다음 포트에서 또 밀립니다.

사진도 손해를 봅니다. 이 실행에서는 제어기에 하나도 도착하지 못했습니다. 드라이브 15와 16의 RT 프레임이 먼저 17 μs를 쓰고 나면 사진 프레임이 들어갈 틈이 없습니다. **흔들리지 않는다는 약속은 예약 구간에 들어간 프레임에만 있습니다.** 예약 구간을 크게 잡을수록 나머지가 쓸 시간은 줄어듭니다.

들어가지 않을 때 할 수 있는 일은 정해져 있습니다. 주기를 늘리거나, 보내는 데이터를 줄이거나, 줄을 나누어 제어기의 다른 포트에 붙입니다. 장치가 지원하면 프레임을 합칠 수도 있습니다. DFP(Dynamic Frame Packing)는 한 줄로 이어진 장치들의 데이터를 프레임 하나에 담는 방식입니다. 제어기로 가는 방향에서는 스위치들이 각 장치의 몫을 한 프레임에 모으고, 반대 방향에서는 각 장치가 자기 몫을 떼어 낸 뒤 나머지를 넘깁니다(System Description 5.3절). 48바이트씩 붙던 비용이 줄어듭니다.

주기가 더 짧아지면 다른 벽에 부딪힙니다. 125 μs 주기에서는 5대만 있어도 남는 구간이 82 μs라 가장 긴 프레임은 영영 나가지 못합니다. `--cycle 125 --drives 5`로 돌리면 사진이 0 Mbit/s인 것이 보입니다. 그래서 250 μs보다 짧은 주기에서는 긴 일반 프레임을 조각내어 여러 주기에 나누어 보냅니다(System Description 5장). STEP 7 설명서가 예로 든 CPU 1518-4는 125 μs 주기에서 언제나 이 방식을 씁니다. STEP 7에서 이 방식을 쓰려면 제어기 인터페이스의 포트를 하나만 남기고 꺼야 합니다(6.6.2절). 그러니 줄을 나누어 같은 인터페이스의 다른 포트에 붙이는 방법과는 함께 쓸 수 없습니다.

### IRT를 사면 따라오는 조건

예약 구간은 모두의 시계가 맞아야 성립합니다. 망에서 한 장치가 기준 시계가 되어 동기 프레임을 보내고, 나머지는 자기에게 오기까지 걸린 시간을 더해 시계를 맞춥니다. 프레임이 10 μs 걸려 왔다면 담긴 시각도 10 μs 전의 것이라고 보는 식입니다. 케이블마다 지연을 미리 재 두고 스위치의 전달 시간도 셈에 넣습니다. 이 일을 하는 PROFINET의 동기 프로토콜이 PTCP입니다. 원리는 [Ch 2](/blog/embedded/protocols/industrial-ethernet/chapter02-realtime-requirements)의 PTP와 같습니다.

그래서 RT에는 없던 조건이 생깁니다.

- IRT 장치들은 IRT를 지원하지 않는 장치를 사이에 끼우지 않고 서로 이어져야 합니다(System Description 5.1절). 줄 가운데에 RT 전용 장치나 일반 스위치를 둘 수 없습니다. RT 장치는 가지 끝에 답니다.
- 어느 포트에 무엇이 꽂혔는지를 설계 도구에 그대로 입력해야 합니다. 도구가 그 배선으로 보내는 시각을 계산하기 때문입니다. 케이블을 다른 포트로 옮기면 계획과 달라집니다.
- 기준 시계가 되는 장치가 고장 나면 IRT로 묶인 장치의 통신이 모두 끊깁니다(STEP 7 설명서 6.5.3절). 설명서는 되도록 제어기를 기준 시계로 두라고 권합니다(6.5.7절).
- 링크는 100 Mbit/s입니다. 1 Gbit/s가 필요하면 TSN을 쓰는 등급을 봅니다.

## 장치 파일에서 확인하기

계산으로 고른 방식과 주기를 장치가 지원하지 않으면 소용이 없습니다. PROFINET 장치에는 제조사가 만든 GSDML 파일이 딸려 옵니다. 장치의 모듈과 통신 기능을 적은 GSD(General Station Description)를 XML로 쓴 파일이고, 설계 도구가 이것을 읽습니다. 구매하기 전에 제조사 사이트에서 받아 열어 볼 수 있습니다.

### 주기 계산: send clock factor와 reduction ratio

파일에는 "1 ms 지원"이라고 적혀 있지 않습니다. 두 숫자의 목록으로 적혀 있고, 갱신 주기는 둘을 곱해 구합니다.

```text
update time = 31.25 us x SendClock x ReductionRatio
```

SendClock은 망 전체가 쓰는 기본 주기를 31.25 μs의 배수로 적은 값입니다. ReductionRatio는 그 주기 몇 번마다 한 번 보낼지입니다. SendClock 32는 1 ms이고, 여기에 ReductionRatio 4를 쓰면 4 ms마다 보냅니다. 앞의 캡처에서 `cycle_counter`가 32씩 늘어난 것은 32와 1을 썼기 때문입니다.

곱이 같다고 다 쓸 수 있는 것은 아닙니다. 두 숫자가 각각 목록에 있어야 합니다. 공개된 두 파일을 나란히 놓고 읽어 봅니다. 하나는 [p-net 예제 장치의 GSDML](https://github.com/rtlabs-com/p-net/blob/v0.2.0/sample_app/GSDML-V2.4-RT-Labs-P-Net-Sample-App-20220324.xml#L53-L55), 다른 하나는 [Siemens PN Driver 문서의 예제](https://docs.industrial-operations-x.siemens.cloud/r/en-us/v3.3.0/profinet-driver/gsdml-getting-started/definition-of-real-time-classes?contentId=VAUaCmra9CrpBiKc6HRAog)입니다.

| 찾을 속성 | p-net 예제 | Siemens 예제 |
|---|---|---|
| `SupportedRT_Classes` | `RT_CLASS_1` | `RT_CLASS_1;RT_CLASS_3` |
| `TimingProperties`의 `SendClock` | `32` | `8 16 32 64 128` |
| `TimingProperties`의 `ReductionRatio` | `1 2 4` … `512` | `1 2 4` … `512` |
| `RT_Class3TimingProperties`의 `SendClock` | 없음 | `4 6 8 12 16` … `128` |
| `IsochroneModeInRT_Classes` | 없음 | `RT_CLASS_3` |

`RT_CLASS_1`이 RT이고 `RT_CLASS_3`이 IRT입니다. 2.1판까지의 GSDML에서는 이름이 단수형 `SupportedRT_Class`입니다. 이 표로 다음을 알 수 있습니다.

- p-net 예제 장치는 RT만 되고 1 ms가 가장 빠릅니다. ReductionRatio는 주기를 늘리기만 하므로 32보다 빨라질 길이 없습니다. IRT 망의 가운데에도 둘 수 없습니다.
- Siemens 예제 장치는 RT로 250 μs(8 × 31.25)까지, IRT로 125 μs(4 × 31.25)까지 됩니다. 두 방식의 목록이 따로이므로 `TimingProperties`만 보고 IRT의 주기를 판단하면 틀립니다.
- 이 장치에 RT로 250 μs를 주려면 8 × 1로 적습니다. 2 × 4도 250 μs이지만 목록에 2가 없어 고를 수 없습니다.
- `IsochroneModeInRT_Classes`는 통신뿐 아니라 장치의 입출력 동작까지 주기에 맞출 수 있다는 뜻입니다. 모든 축이 같은 순간에 움직여야 한다면 이 속성까지 확인합니다. IRT로 값이 제때 와도 장치가 자기 박자로 적용하면 소용이 없습니다.

제어기 쪽도 같은 주기를 지원해야 합니다. PI가 소개하는 가장 짧은 주기는 31.25 μs이지만 하드웨어가 받쳐 줄 때의 값이고, STEP 7 설명서가 IRT에 적은 하한은 125 μs입니다. 그마저 CPU마다 다릅니다.

### 카탈로그의 CC-A부터 CC-D까지

제품 설명서에는 RT나 IRT 대신 CC-B 같은 적합성 등급(Conformance Class)이 적혀 있기도 합니다. 장치가 반드시 갖춰야 할 기능을 정한 것입니다. 아래는 PI 지침의 표 2-3에서 고른 것입니다.

| 등급 | 실시간 방식 | 더해지는 것 | 링크 속도 |
|---|---|---|---|
| CC-A | RT | 가장 기본적인 묶음 | 10 Mbit/s~10 Gbit/s |
| CC-B | RT | 인증된 스위치, SNMP 진단, 이웃 장치 찾기 | 10 Mbit/s~10 Gbit/s |
| CC-C | IRT | 실시간 트래픽의 분리. 무선은 쓸 수 없음 | 100 Mbit/s |
| CC-D | TSN | 실시간 트래픽의 분리 | 10 Mbit/s~1 Tbit/s |

이 표에서 놓치기 쉬운 것이 셋 있습니다. CC-C라고 해서 입출력까지 주기에 맞추는 기능이 꼭 있는 것은 아닙니다. 선택 기능이므로 앞의 `IsochroneModeInRT_Classes`를 봅니다. CC-D는 CC-C의 상위 등급이 아닙니다. 지침은 함께 동작하는 장치 무리 하나에 둘을 섞을 수 없고 서로 호환되지 않는다고 적습니다(2.3.2절). 등급은 최소 요건이라, 어떤 주기까지 되는지는 등급이 아니라 GSDML이 알려 줍니다.

## 내 설비의 숫자를 넣기

처음의 질문으로 돌아갑니다. 다음 순서로 답이 나옵니다.

**1. 요구를 한 문장으로 적습니다.** "1 ms마다 새 값이 다음 주기 전에 온다"인지 "축 10개가 1 μs 안에 함께 움직인다"인지 정합니다. 뒤쪽이면 3번으로 갑니다.

**2. RT의 상한을 계산합니다.** 가장 먼 장치가 지나는 포트 수, IO 데이터 크기, 장치 수를 넣습니다. 배선이 한 줄이면 `--drives`에 장치 수, `--data`에 IO 데이터 크기, `--cycle`에 갱신 주기(μs), `--switch`에 제품 자료의 스위치 지연을 넣습니다. 이 프로그램은 장치 수와 가장 먼 장치가 지나는 포트 수가 같다고 봅니다. 스위치에서 갈라지는 배선이면 앞의 세 항목 표에 포트 수, 스위치 수, 장치 수를 따로 넣어 더합니다.

```bash
python3 rtirt.py --cycle 2000 --drives 12 --data 80 --load camera
```

```text
drive 12: 144.9 to 1621.1 us, varies by 1476.3 us, 0 of 5000 later than one cycle
limit by hand: path 144.9 + full frames 1476.5 + other drives 112.6 = 1734.0 us
controller link: drives 6.1%, load 55.8 Mbit/s
```

`limit by hand`가 갱신 주기보다 작으면 RT로 갑니다. 크면 줄을 나누고, 카메라 같은 장비를 다른 케이블로 옮기고, 갱신 주기를 늘릴 수 있는지 봅니다. 셋 다 장치를 바꾸기 전에 해 볼 수 있습니다. 우선순위를 스스로 올리는 장비가 없는지도 이때 확인합니다.

**3. IRT면 예약 구간을 계산합니다.** 같은 숫자에 `--mode irt`를 붙이고, `--share`에 설계 도구에서 고를 비율을 넣습니다. `fit`이 장치 수와 같아야 합니다. 남는 구간이 가장 긴 프레임의 123 μs보다 넉넉한지도 봅니다.

**4. 장치 파일을 엽니다.** 고른 방식이 `SupportedRT_Classes`에 있는지 보고, 그 방식의 `SendClock`과 `ReductionRatio`에서 하나씩 골라 주기를 만들 수 있는지 확인합니다. IRT라면 줄에 끼는 모든 장치가 그래야 합니다.

드라이브 10대의 답은 이렇습니다.

- **각 축이 따로 움직이고, 위치 제어가 드라이브 안에서 돌며, 제어기가 새 값 없는 주기를 견딘다면 RT로 됩니다.** 다만 지금 배선 그대로는 안 됩니다. 카메라까지 한 줄이면 상한이 1.41 ms입니다. 카메라를 다른 케이블로 옮기고 다른 긴 프레임도 없다면 10대 한 줄이 0.18 ms에 들어옵니다. 옮길 수 없으면 5대씩 두 줄로 나누어 0.70 ms로 맞춥니다. PI의 지침은 서보 드라이브를 시간 요구가 높은 쪽으로 분류하니(표 2-2), 드라이브 제조사가 요구하는 통신 방식부터 확인합니다.
- **10대가 한 몸처럼 움직여야 한다면 IRT입니다.** 예약 구간은 86.4 μs라 1 ms에는 넉넉합니다. 주기의 절반을 쓸 수 있다면 250 μs에도 드라이브는 모두 들어갑니다. 하지만 남는 구간에 긴 프레임이 주기마다 하나뿐이라 48 Mbit/s가 한계이고, 55.8 Mbit/s를 내는 이 카메라의 사진은 계속 밀리다가 버려집니다. 그때는 카메라를 다른 케이블로 옮깁니다.
- **새로 짓는 설비이고 1 Gbit/s가 필요하다면 CC-D를 봅니다.** 지침은 2024년 7월 기준으로 시장에 나온 CC-D 장치가 없다고 적었으니(2.3.3절) 제조사에 출시 여부부터 묻습니다.

계산이 통과해도 실제 장치로 한 번은 재야 합니다. 부하를 거는 시험은 운전 중인 망이 아니라, 축이 움직이지 않게 해 둔 시험용 구성에서 합니다. 이 글의 숫자는 모델의 값이라 설비의 성능이나 안전 기능의 근거로 쓸 수 없습니다. 이 시뮬레이터에는 다음이 빠져 있습니다.

- 스위치의 처리 시간은 모두 2 μs로 같습니다. 실물은 제품마다 다르고, 장치 안에서 프레임을 준비하는 시간도 더해집니다.
- IRT의 시계 오차와 케이블 지연이 없습니다. 실제 계획에는 그만큼의 여유가 들어갑니다. 프레임 길이는 IRT도 RT와 같게 셌고, 모든 포트에 같은 길이의 예약 구간을 두었습니다.
- 드라이브에서 제어기로 가는 방향만 봅니다. 반대 방향은 케이블의 다른 선을 쓰므로, 그쪽의 다른 트래픽으로 따로 계산합니다.
- 프레임이 사라지거나 제어 프로그램이 늦게 깨어나는 일은 없습니다. 뒤쪽은 [Ch 11](/blog/embedded/protocols/industrial-ethernet/chapter11-linux-realtime)의 몫입니다.

## 전체 코드로 재현하기

`rtirt.py`는 Python 3만 있으면 어디서나 돌고, 같은 `--seed`면 같은 숫자가 나옵니다(Python 3.15에서 확인). 대부분 몇 초면 끝나고, 사진이 끝없이 밀리는 `--mode irt --load camera --cycle 125 --drives 5`는 수십 초까지 걸릴 수 있습니다. 옵션은 `--help`에 있습니다.

<details>
<summary>rtirt.py: RT의 우선순위 큐와 IRT의 예약 구간을 같은 줄에서 돌리는 시뮬레이터</summary>

```python title="rtirt.py"
#!/usr/bin/env python3
"""rtirt.py - drives in a line send to one controller: does RT arrive in time, or is IRT needed?

Port 0 leads to the controller. The frame of drive d leaves on port d and then crosses
ports d-1 ... 0. All times are in microseconds.
"""
import argparse
import heapq
import random

IMAGE, IMAGE_US = 20, 4300.0         # one camera image: 20 full-size frames every 4.3 ms


def options():
    p = argparse.ArgumentParser()
    p.add_argument("--mode", choices=("rt", "irt"), default="rt")
    p.add_argument("--cycle", type=float, default=1000, help="update time in us")
    p.add_argument("--drives", type=int, default=10, help="drives in one line")
    p.add_argument("--data", type=int, default=60, help="IO data bytes per drive")
    p.add_argument("--mbit", type=float, default=100, help="link speed")
    p.add_argument("--switch", type=float, default=2, help="delay inside one switch in us")
    p.add_argument("--cut", action="store_true", help="cut-through instead of store-and-forward")
    p.add_argument("--load", choices=("none", "camera", "every"), default="none",
                   help="camera: images from the end of the line; every: a full frame at every port")
    p.add_argument("--load-prio", type=int, default=0, help="VLAN priority of the load")
    p.add_argument("--bunch", action="store_true", help="RT frames of all drives meet at each port")
    p.add_argument("--share", type=float, default=50, help="IRT: reserved percent of the cycle")
    p.add_argument("--cycles", type=int, default=5000)
    p.add_argument("--seed", type=int, default=1)
    return p.parse_args()


def plan(drives, rt_us, switch_us):
    """Fix the send time of every drive so that no two frames want a port at the same time."""
    taken, start, end = [0.0] * drives, [], []
    for d in range(drives):
        # the frame reaches port p at start + (d - p) * switch_us and must find it free
        t = max(taken[p] - (d - p) * switch_us for p in range(d + 1))
        for p in range(d + 1):
            taken[p] = t + (d - p) * switch_us + rt_us
        start.append(t)
        end.append(t + d * switch_us + rt_us)
    return start, end


def main():
    o = options()
    byte_us = 8 / o.mbit
    rt_us = (max(o.data, 40) + 48) * byte_us       # 48: headers, status, FCS, preamble and gap
    full_us = (1518 + 20) * byte_us
    rng = random.Random(o.seed)
    reserved, start, fit = 0.0, [], 0
    if o.mode == "irt":
        o.cut = True                               # planned frames pass through without storing
        start, end = plan(o.drives, rt_us, o.switch)
        limit = o.cycle * o.share / 100
        fit = sum(e <= limit for e in end)
        reserved = end[fit - 1] if fit else 0.0    # the unused rest stays open
        print(f"plan: {o.drives} drives need {end[-1]:.1f} us, limit {limit:.1f} us, {fit} fit")

    events, count = [], 0
    queues = [([], [], []) for _ in range(o.drives)]   # per port: planned, high, low priority
    busy = [0.0] * o.drives                            # the port is sending until this time

    def at(t, port, frame=None):
        nonlocal count
        count += 1
        heapq.heappush(events, (t, count, port, frame))

    # a frame is (kind, drive, time it was handed to its first port)
    total = o.cycles * o.cycle
    for d in range(o.drives):
        phase, drift = rng.uniform(0, o.cycle), 1 + rng.uniform(-500e-6, 500e-6)
        if o.bunch:
            phase, drift = (o.drives - d) * (rt_us + o.switch), 1
        for c in range(o.cycles):
            if d < fit:
                at(c * o.cycle + start[d], d, ("irt", d, c * o.cycle + start[d]))
            else:                                      # RT: every drive runs on its own clock
                t = phase + c * o.cycle * drift
                at(t, d, ("rt", d, t))
    if o.load == "camera":
        for i in range(int(total / IMAGE_US)):
            for _ in range(IMAGE):
                at(i * IMAGE_US, o.drives - 1, ("load", -1, 0.0))
    elif o.load == "every":
        for p in range(o.drives):
            at(rng.uniform(0, full_us), p, ("fill", -1, 0.0))

    age, load_bytes = [], 0                            # age: what the last drive experienced
    while events:
        now, _, port, frame = heapq.heappop(events)
        if now > total:
            break
        planned, high, low = queues[port]
        if frame:
            kind = frame[0]
            urgent = kind == "rt" or o.load_prio >= 6
            (planned if kind == "irt" else high if urgent else low).append(frame)
        if now < busy[port] - 1e-6:
            continue                                   # looked at again when the port is free
        queue = planned or high or low
        if not queue:
            continue
        kind, drive, born = queue[0]
        size = rt_us if kind in ("irt", "rt") else full_us
        if kind != "irt" and reserved:                 # stay out of the reserved part
            phase = now % o.cycle
            if phase < reserved - 1e-6:
                at(now - phase + reserved, port)
                continue
            if phase + size > o.cycle + 1e-6:          # it would run into the next one
                at(now - phase + o.cycle + reserved, port)
                continue
        queue.pop(0)
        busy[port] = now + size
        at(busy[port], port)
        if kind == "fill":                             # leaves the line at the next switch
            at(busy[port], port, (kind, drive, born))
        elif port:
            at(now + o.switch + (0 if o.cut else size), port - 1, (kind, drive, born))
        elif drive == o.drives - 1:
            age.append(now + size - born)
        if port == 0 and kind in ("load", "fill"):
            load_bytes += 1500

    print(f"drive {o.drives}: {min(age):.1f} to {max(age):.1f} us, "
          f"varies by {max(age) - min(age):.1f} us, "
          f"{sum(a > o.cycle for a in age)} of {len(age)} later than one cycle")
    if o.mode == "rt":
        path = o.drives * rt_us + (o.drives - 1) * o.switch
        if o.cut:
            path -= (o.drives - 1) * rt_us
        full = o.drives * full_us if o.load != "none" else 0
        other = (o.drives - 1) * rt_us
        print(f"limit by hand: path {path:.1f} + full frames {full:.1f} + other drives {other:.1f}"
              f" = {path + full + other:.1f} us")
    print(f"controller link: drives {o.drives * rt_us / o.cycle:.1%}, "
          f"load {load_bytes * 8 / total:.1f} Mbit/s")


main()
```

</details>

실제 프레임은 Debian 13 arm64 VM(커널 6.12.122)에서 얻었습니다. 가상 케이블 한 가닥의 양 끝에 장치와 제어기를 놓습니다.

> ⚠️ root 권한으로 network namespace를 만들고, 외부 저장소의 코드를 받아 root로 실행합니다. 업무용 컴퓨터가 아니라 지워도 되는 VM에서 돌립니다. `pn-dev`와 `pn-ctl`이라는 namespace를 만들고 끝나면 지웁니다. 실제 PROFINET 설비가 연결된 망에서는 실행하지 않습니다.

```bash
sudo apt update
sudo apt install git ca-certificates cmake make gcc g++ tcpdump tshark python3-construct
sudo bash pnet-lab.sh
```

스크립트는 p-net의 한 줄을 고칩니다. p-net은 100 Mbit/s 전이중 이상의 포트가 없으면 연결을 끊는데, 가상 케이블을 그런 포트로 알아보지 못합니다. 고치지 않으면 제어기 로그에는 응답이 없다고만 나오고, 캡처를 `tshark`로 풀면 `PDEV, no port offers required speed/duplexity` 알람이 보입니다. 간격은 실행할 때마다 다르고, 컴퓨터가 바쁘면 제어기가 중간에 멈추기도 합니다. 그래도 그때까지의 프레임은 출력됩니다.

<details>
<summary>pnet-lab.sh: PROFINET 장치와 제어기를 띄우고 프레임을 출력하는 스크립트</summary>

```bash title="pnet-lab.sh"
#!/bin/bash
# pnet-lab.sh - run a PROFINET device and a controller on one virtual cable and print the RT frames
set -e
[ "$(id -u)" = 0 ] || { echo "run as root"; exit 1; }
[ -d p-net ] || git clone -q -c advice.detachedHead=false -b v0.2.0 --recurse-submodules https://github.com/rtlabs-com/p-net
[ -d profinet-py ] || git clone -q -c advice.detachedHead=false -b v0.6.8 https://github.com/f0rw4rd/profinet-py
# p-net wants a port of 100 Mbit/s full duplex or better; it does not recognize a veth cable as one
sed -i 's/return (pf_pdport_is_a_fast_port_in_use (net)) ? 0 : -1;/return 0;/' p-net/src/device/pf_cmdev.c
cmake -S p-net -B p-net/build -Wno-dev -DBUILD_TESTING=OFF >/dev/null
cmake --build p-net/build -j2 >/dev/null

work=$(mktemp -d)
cleanup() {
  kill $device $capture 2>/dev/null || true
  ip netns del pn-dev 2>/dev/null || true
  ip netns del pn-ctl 2>/dev/null || true
}
trap cleanup EXIT
ip netns add pn-dev
ip netns add pn-ctl
ip link add eth0 netns pn-ctl type veth peer name eth0 netns pn-dev
ip -n pn-ctl addr add 192.168.99.1/24 dev eth0
ip -n pn-dev addr add 192.168.99.2/24 dev eth0
ip -n pn-ctl link set eth0 up
ip -n pn-dev link set eth0 up

mkdir "$work/store"
ip netns exec pn-dev p-net/build/pn_dev -i eth0 -s test-pn-device -p "$work/store" >"$work/device.log" 2>&1 &
device=$!
ip netns exec pn-ctl tcpdump -Z root -q -i eth0 -w "$work/rt.pcap" 2>/dev/null &
capture=$!
sleep 3
# the controller asks for send clock factor 32 and reduction ratio 1: one frame every 1 ms
PROFINET_IFACE=eth0 PROFINET_CYCLE_MS=1 timeout -s INT 15 ip netns exec pn-ctl \
  python3 profinet-py/examples/18_cyclic_io.py >"$work/controller.log" 2>&1 || true
sleep 1
kill $capture; wait $capture 2>/dev/null || true

# frame ID 0xC001: from the device to the controller
tshark -r "$work/rt.pcap" -Y "pn_rt.frame_id == 0xc001" -T fields \
  -e frame.time_delta_displayed -e frame.len -e vlan.priority -e vlan.etype -e pn_rt.cycle_counter \
  >"$work/rt.txt" 2>/dev/null
echo "interval_ms  bytes  priority  ethertype  cycle_counter"
awk 'NR >= 1001 && NR <= 1008 {printf "%11.3f  %5d  %8d  %9s  %13d\n", $1 * 1000, $2, $3, $4, $5}' "$work/rt.txt"
awk 'NR > 1 {d = $1 * 1000; s += d; if (d > max) max = d; if (NR == 2 || d < min) min = d}
     END {printf "%d frames, interval %.3f to %.3f ms\n", NR, min, max}' "$work/rt.txt"
echo "logs and capture: $work"
```

</details>

## 정리

- 사용률은 답을 주지 않습니다. 8.6%만 쓰는 망에서도 10대 한 줄은 1 ms를 넘겼습니다. 포트 수에 긴 프레임의 시간을 곱한 값을 봅니다.
- RT에서 짧은 프레임은 앞의 긴 프레임을 포트마다 다시 기다립니다. 줄을 나누면 상한은 줄지만 흔들림은 남습니다.
- IRT는 흔들림을 없애는 대신 예약 구간이라는 한정된 자리를 나눠 줍니다. 자리를 못 얻은 프레임에는 그 약속이 없고, 남은 시간을 나눠 씁니다.
- 장치 파일에서는 RT와 IRT의 `SendClock` 목록을 따로 읽습니다.

다음 [Ch 7: PROFINET IO 모델](/blog/embedded/protocols/industrial-ethernet/chapter07-profinet-io)에서는 이 주기 프레임이 오가기 전에 일어나는 일을 봅니다. 제어기가 장치를 찾아 연결을 맺고, 프레임이 끊기면 알아채는 과정입니다.

## 근거 자료

- [PROFINET Design Guideline](https://www.profibus.com/download/profinet-installation-guidelines) 1.59판(PI, 2025년 1월): 요구 시간과 방식(2.2.2절), 등급(2.3절), 갱신 주기의 식(7.1.2절), 감시 시간(7.2.2절), 스위치 수(7.3.1절), 망 부하(7.3.3~7.3.4절)
- [PROFINET System Description](https://www.profibus.de/fileadmin/media/downloadsection/technical_description_%26_books/PROFINET_System_Description_engl_2018_Update.pdf) 2018년판(PI): RT의 우선순위와 스위치 요건(3.1절), IRT의 동기와 예약 구간(5장). CC-D가 생기기 전의 문서라 등급은 위의 지침을 따랐습니다.
- [PI의 IRT 설명](https://us.profinet.com/?p=19941): 기본 250 μs, 하드웨어에 따라 31.25 μs, 흔들림 1 μs 미만
- [PROFINET with STEP 7](https://cache.industry.siemens.com/dl/files/856/49948856/att_897210/v1/profinet_step7_v18_function_manual_en-US_en-US.pdf) 2022년 11월판(Siemens): RT와 IRT의 비교(6.5절), DFP와 프레임 조각내기(6.6절)
- p-net 1.0.4(Ch 7과 같은 판입니다. 공개 소스에 예제 장치가 없어 실행에는 0.2.0을 썼습니다): 프레임에 우선순위를 쓰는 곳([`pf_ppm.c` 162~164행](https://github.com/rtlabs-com/p-net/blob/public/v1.0.4/src/common/pf_ppm.c#L162-L164)), 우선순위가 6이 아닌 연결 요청을 거부하는 곳([`pf_cmdev.c` 3271행](https://github.com/rtlabs-com/p-net/blob/public/v1.0.4/src/device/pf_cmdev.c#L3271)), 두 배수의 허용 범위([`pf_types.h` 1484~1485행](https://github.com/rtlabs-com/p-net/blob/public/v1.0.4/src/pf_types.h#L1484-L1485))

## 관련 항목

- [Ch 1: 산업용 이더넷 개요](/blog/embedded/protocols/industrial-ethernet/chapter01-overview) — 스위치 하나에서 큐와 앞 프레임의 기다림을 직접 만들어 봅니다.
- [Ch 3: EtherCAT 아키텍처](/blog/embedded/protocols/industrial-ethernet/chapter03-ethercat-architecture) — 같은 한 줄 배선에서 프레임 하나로 모든 장치를 처리하는 다른 답을 봅니다.
- [Ch 8: TSN 표준](/blog/embedded/protocols/industrial-ethernet/chapter08-tsn) — CC-D가 쓰는 표준 기능으로 시간을 나누는 법을 봅니다.
- [Ch 12: 산업용 이더넷 프로토콜 비교](/blog/embedded/protocols/industrial-ethernet/chapter12-comparison) — 다른 기술과 같은 조건으로 견줍니다.
