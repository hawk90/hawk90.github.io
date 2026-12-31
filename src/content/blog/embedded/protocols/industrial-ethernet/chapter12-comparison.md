---
title: "산업용 이더넷 프로토콜 비교 — EtherCAT·PROFINET·POWERLINK·TSN 선택"
slug: "embedded/protocols/industrial-ethernet/chapter12-comparison"
date: 2026-05-13T09:12:00
updated: 2026-12-27T09:00:00+09:00
description: "드라이브 16대와 카메라가 있는 가상의 설비에 EtherCAT·PROFINET·EtherNet/IP·POWERLINK·Sercos·TSN을 차례로 대입합니다. 선로 시간으로 안 되는 후보를 먼저 지우고, 동기·끊김·안전·라이선스와 제품 근거로 남은 후보를 고릅니다."
series: "Industrial Ethernet 심화"
seriesOrder: 12
tags: [industrial-ethernet, comparison, selection-guide, tsn, industry-4-0]
draft: false
topics: ["embedded", "embedded/protocols"]
---

## 한 줄 요약

> **가장 빠른 프로토콜을 찾지 말고, 내 설비에서 안 되는 후보부터 지웁니다.** 선로 시간 계산으로 지우고, 필요한 기능으로 지우고, 근거를 확인하지 못한 후보는 "모름"으로 따로 둡니다.

드라이브가 16대인 기계를 새로 만듭니다. 제어기는 매 주기 드라이브마다 16바이트를 보내고 16바이트를 받습니다. 같은 기계에 검사용 카메라도 있습니다. [Ch 6](/blog/embedded/protocols/industrial-ethernet/chapter06-profinet#포트마다-다시-기다린다)의 카메라처럼 가장 긴 프레임으로 평균 55.8 Mbit/s를 보냅니다. 링크는 100 Mbit/s이고 드라이브는 한 줄로 잇고 싶습니다. **어떤 산업용 이더넷을 골라야 할까요?**

답은 주기와 카메라의 케이블에 따라 달라집니다. 그래서 주기가 1 ms인 경우와 250 μs인 경우를 나란히 놓고, 카메라가 같은 케이블을 쓸 때와 아닐 때를 견줍니다. 숫자는 방법을 보이려고 만든 가상의 요구입니다. 글 끝의 [계산기](#전체-코드로-재현하기)에 내 설비의 값을 넣으면 같은 표가 나옵니다.

## 후보는 다섯, TSN은 재료

EtherCAT, PROFINET, EtherNet/IP, POWERLINK, Sercos는 장치의 데이터를 어떻게 부르고 연결을 어떻게 맺는지까지 정한 프로토콜입니다. TSN(Time-Sensitive Networking)은 다릅니다. 스위치가 프레임을 제때 내보내는 기능의 묶음이고, 프레임 안의 값은 정하지 않습니다([Ch 8](/blog/embedded/protocols/industrial-ethernet/chapter08-tsn)).

![두 체계가 각자의 장치 데이터 모델, 제어 상태, 안전 프로토콜을 가진 채 같은 TSN 기능 층과 Ethernet 위에 놓인 모습. 같은 TSN 기능을 써도 위의 층은 서로 호환되지 않는다](/images/blog/industrial-ethernet/diagrams/ch12-tsn-backbone.svg)

그러니 "PROFINET이냐 TSN이냐"는 맞지 않는 질문입니다. PROFINET의 CC-D 등급처럼 프로토콜이 TSN 기능을 가져다 씁니다([PI FAQ](https://www.profinet.com/community/faq)). 고를 때는 프로토콜을 정하고, 그 프로토콜이 이 설비에서 TSN 기능을 필요로 하는지를 봅니다.

## 첫째: 선로 시간으로 지운다

장치 목록이나 가격을 보기 전에 계산부터 합니다. 데이터가 주기 안에 선로를 지나가지 못하면 어떤 제품을 사도 안 되기 때문입니다. 후보마다 케이블을 쓰는 방법이 달라 식도 다르고, 나온 숫자의 뜻도 둘로 갈립니다. PROFINET에는 우선순위로 먼저 보내는 RT(Real-Time)와 시간을 예약해 보내는 IRT(Isochronous Real-Time)가 있습니다. EtherCAT, IRT, POWERLINK는 시간표대로 보내므로 **반드시 필요한 시간**이 나옵니다. RT와 EtherNet/IP는 스위치에서 서로 기다리므로 **가장 늦을 때의 시간**, 곧 상한이 나옵니다.

| 후보 | 케이블을 쓰는 방법 | 한 주기에 견줄 시간 |
|---|---|---|
| [EtherCAT](/blog/embedded/protocols/industrial-ethernet/chapter03-ethercat-architecture#한-대씩-물으면-1-ms가-모자란다) | 모든 장치의 데이터를 프레임 하나에 모음 | 모은 프레임 + 장치마다 지나는 지연 |
| [PROFINET RT](/blog/embedded/protocols/industrial-ethernet/chapter06-profinet#포트마다-다시-기다린다) | 장치마다 프레임, 스위치에서 우선순위 | 길 + 포트마다 긴 프레임 하나 + 다른 장치의 프레임 |
| [PROFINET IRT](/blog/embedded/protocols/industrial-ethernet/chapter06-profinet#예약-구간에-다-들어가지-않으면) | 장치마다 프레임, 예약한 시간에 | 장치 수 × 프레임. 주기의 절반까지로 둠. 시계가 맞고, 스위치가 다 받기 전에 넘긴다고 가정 |
| EtherNet/IP | 장치마다 UDP 패킷, 표준 스위치 | PROFINET RT와 같은 식, 헤더가 더 김 |
| [POWERLINK](/blog/embedded/protocols/industrial-ethernet/chapter10-powerlink#최소-프레임으로-보는-선로-시간-하한) | 한 대씩 부르고 답을 들음 | (장치 수 × 2 + 2)개의 프레임 |

Sercos도 EtherCAT처럼 여러 장치의 데이터를 몇 개의 프레임에 모읍니다. 다만 공개된 자료만으로는 프레임 크기를 정확히 계산할 수 없어 표에서 뺐습니다. [Sercos International](https://www.sercos.org/technology/blendedinfrastructure/)이 드는 예는 드라이브 64대, 주기 2 ms에 실시간 구간 400 μs입니다.

카메라가 같은 케이블을 쓰는 1 ms 주기부터 계산합니다.

```text
$ python3 fieldbus_fit.py --camera
16 drives, 1000 us, 100 Mbit/s, camera yes
PROFINET RT                   2216.9 of 1000.0  not sure
EtherNet/IP, priority         2261.5 of 1000.0  not sure
  either, with preemption      475.9 of 1000.0  fits
EtherCAT                        54.0 of 1000.0  fits     camera needs its own cable
PROFINET IRT                   112.6 of  500.0  fits     pictures up to 84 Mbit/s
POWERLINK                      351.5 of 1000.0  fits     pictures up to 12 Mbit/s
```

`not sure`는 상한이 주기를 넘는다는 뜻입니다. PROFINET RT와 EtherNet/IP는 늘 늦는 것이 아니라 **제때 온다고 보장할 수 없습니다.** 자기 데이터가 커서가 아닙니다. 드라이브 안의 스위치 16개를 지나며, 포트마다 사진 프레임 하나를 123 μs씩 기다릴 수 있기 때문입니다.

그 아래 줄은 지나는 모든 포트가 프레임 선점([Ch 8](/blog/embedded/protocols/industrial-ethernet/chapter08-tsn#qbu와-8023br-프레임-선점))을 지원할 때의 값입니다. 사진을 중간에 끊을 수 있어서 통과합니다. 드라이브 안의 스위치까지 모두 지원해야 하므로, 이 글에서는 없는 것으로 보고 진행합니다.

EtherCAT은 필요한 시간이 가장 짧습니다. 카메라는 따로 깔아야 합니다. EtherCAT에도 일반 이더넷 프레임을 조각내어 싣는 EoE(Ethernet over EtherCAT)가 있지만, 주기 데이터 사이의 남는 시간에 mailbox로 나르는 통로입니다. 보낼 수 있는 양이 주기와 mailbox 크기에 달려 있어서([Beckhoff](https://infosys.beckhoff.com/content/1033/ep6601-0002/15635702539.html)), 장치를 꽂아 재기 전에는 사진을 다 싣는다고 볼 수 없습니다.

IRT와 POWERLINK는 카메라가 있어도 드라이브의 데이터를 지킵니다. 대신 사진이 쓸 수 있는 시간이 정해집니다. POWERLINK는 주기마다 긴 프레임을 하나만 내보낼 수 있어 12 Mbit/s가 한계입니다. 게다가 누가 보낼지를 MN(Managing Node, 주기를 이끄는 장치)이 정하므로, 이 규칙을 모르는 보통의 카메라는 그대로 꽂을 수 없습니다.

조건을 바꾸면 답이 이렇게 움직입니다. ○는 산술로 가능, △는 보장할 수 없음, ×는 불가능입니다. 숫자의 단위는 μs이고, 괄호는 사진이 쓸 수 있는 양(Mbit/s)입니다.

| 조건 | RT | EtherNet/IP | EtherCAT | IRT | POWERLINK |
|---|:-:|:-:|:-:|:-:|:-:|
| 1 ms, 카메라 따로 | ○ 248 | ○ 293 | ○ 54 | ○ 113 | ○ 228 |
| 1 ms, 카메라가 줄 끝 | △ 2217 | △ 2262 | 따로 | ○ 113 (84) | ○ 352 (12) |
| 1 ms, 카메라가 제어기 옆 | ○ 371 | ○ 416 | 따로 | ○ 113 (84) | ○ 352 (12) |
| 1 ms, 포트 2개만 지남 | ○ 368 | ○ 392 | 따로 | ○ 113 (84) | ○ 352 (12) |
| 250 μs, 카메라 따로 | ○ 248 | △ 293 | ○ 54 | ○ 113 | ○ 228 |
| 250 μs, 카메라가 줄 끝 | △ 2217 | △ 2262 | 따로 | ○ 113 (48) | × 352 |

표에서 세 가지를 읽습니다.

- **프로토콜보다 배선이 답을 바꿀 때가 있습니다.** 1 ms 설비에서 카메라를 줄 끝이 아니라 제어기 바로 옆의 드라이브에 꽂으면(`--camera-ports 1`), 사진과 부딪치는 포트가 하나로 줄어 둘 다 들어옵니다. 드라이브를 스위치 하나에 모아 꽂아도(`--ports 2`) 같습니다. 새 기술을 사기 전에 확인할 일입니다.
- **○라고 다 같지 않습니다.** 250 μs에서 RT의 248 μs와 POWERLINK의 228 μs는 여유가 거의 없습니다. POWERLINK는 장치 16대가 답을 준비하는 시간이 빠져 있으니, 남은 22 μs를 나눠 한 대가 1.3 μs 안에 답해야 합니다. 이런 ○는 사실상 ×로 봅니다. 괄호의 숫자가 카메라가 보내는 55.8보다 작으면 드라이브는 살아도 사진이 밀리다 버려집니다.
- **×는 확정이고 △와 ○는 시작입니다.** △는 드물게만 늦을 수도 있어서, 잠깐 재 보고 괜찮다고 판단하기 쉽습니다. ○도 선로만 본 답입니다. 제어기의 처리 시간과 스위치의 실제 지연은 재 봐야 합니다.

링크를 1 Gbit/s로 올리면 스위치를 쓰는 후보도 숫자가 크게 줄어듭니다. 250 μs에 카메라까지 줄 끝에 달면 RT의 상한은 249 μs로 겨우 들어오고 EtherNet/IP는 253 μs로 조금 넘칩니다. 여기에 프레임 선점을 더하면 둘 다 75 μs 안입니다(`--cycle 250 --camera --mbit 1000`). 단, 드라이브까지 모두 1 Gbit/s를 지원해야 합니다. 계산기의 EtherCAT, IRT, POWERLINK 식은 100 Mbit/s용이라, 다른 속도를 넣으면 이 세 줄은 나오지 않습니다. 떨어졌다는 뜻이 아닙니다.

## 둘째: 같은 순간에 움직여야 하는가

제때 도착하는 것과 같은 순간에 움직이는 것은 다른 요구입니다. 컨베이어는 앞의 것만 있으면 됩니다. 종이 한 장을 함께 당기는 여러 축은 뒤의 것도 필요합니다. 이때는 시계를 맞추는 기능이 있는지로 다시 지웁니다.

| 후보 | 같은 순간을 만드는 방법 | 공개된 값 | 값의 성격 |
|---|---|---|---|
| EtherCAT | 장치마다 시계를 맞추는 DC(Distributed Clocks) | 시각의 단위 1 ns | 칩이 시각을 적는 단위. 정확도가 아님 |
| PROFINET RT | 없음 | | |
| PROFINET IRT | 시계를 맞추고 보내는 시각까지 예약 | 흔들림 1 μs 미만. 주기 250 μs, 하드웨어에 따라 31.25 μs | 단체의 기술 설명([PI](https://us.profinet.com/?p=19941)) |
| EtherNet/IP | CIP Sync로 시계를 맞추고 명령에 시각을 적음 | 두 장치 사이 100 ns 미만 | 단체의 소개([ODVA](https://www.odva.org/technology-standards/distinct-cip-services/cip-sync/)) |
| POWERLINK | 주기 시작을 모두에게 동시에 알림 | [Ch 10](/blog/embedded/protocols/industrial-ethernet/chapter10-powerlink) 참고 | |
| Sercos | 주기 통신과 동기를 함께 정함 | 주기 31.25 μs~65 ms, 1 μs보다 훨씬 작음 | 단체의 소개([Sercos](https://www.sercos.org/technology/)) |

여기서 EtherNet/IP의 생각이 다릅니다. IRT는 도착 시각이 흔들리지 않게 망을 고칩니다. [CIP Motion](https://www.odva.org/technology-standards/distinct-cip-services/cip-motion/)은 망의 흔들림을 그대로 두고, 명령에 적힌 시각이 되면 장치가 움직이게 합니다. 그래서 표준 스위치로도 됩니다. 그래도 명령은 적힌 시각보다 먼저 와야 하므로 첫째 계산을 건너뛸 수는 없습니다.

공개된 값끼리 순위를 매기지는 않습니다. Sercos의 31.25 μs는 설정할 수 있는 가장 짧은 주기이고 PROFINET의 31.25 μs는 특정 하드웨어에서의 값입니다. 장치 수와 데이터 크기가 빠져 있어, 이 설비에서 그 주기가 된다는 뜻이 아닙니다. **공개된 값은 내 요구가 범위 밖이면 지우는 데만 씁니다.**

## EtherNet/IP의 CIP 메시징과 RPI

EtherNet/IP는 이 시리즈에 따로 장이 없으므로, 견주는 데 필요한 만큼 여기서 봅니다. 앞의 계산에서 EtherNet/IP가 RT보다 조금 불리했던 이유도 여기에 있습니다.

EtherNet/IP는 표준 IP 위에 CIP(Common Industrial Protocol)를 얹습니다. CIP는 장치의 데이터를 객체로 나타내고, 장치 종류마다 어떤 객체를 가져야 하는지를 profile로 묶습니다([ODVA](https://www.odva.org/technology-standards/key-technologies/common-industrial-protocol-cip/)). 통신 경로는 둘입니다.

| 경로 | 실어 나르는 것 | 전송 |
|---|---|---|
| Explicit 메시지 | 설정, 속성 조회, 진단. 무엇을 요청하는지가 메시지에 적힘 | TCP |
| Implicit I/O | 주기 데이터. 미리 연 연결의 번호로 뜻을 앎 | UDP 2222번 포트 |

UDP를 쓴다고 연결이 없는 것은 아닙니다. 제어기(Scanner)가 ForwardOpen이라는 요청으로 드라이브(Adapter)와 CIP 연결을 엽니다. 이때 주고받을 데이터 묶음(Assembly)과 크기, 그리고 간격을 방향마다 따로 정합니다. 설정 도구에서 O→T(Originator to Target)는 연결을 연 제어기에서 드라이브로 가는 출력이고, T→O는 드라이브에서 제어기로 오는 입력입니다. 이 간격이 **RPI(Requested Packet Interval)**입니다. 어떤 Assembly가 있는지는 장치의 EDS(Electronic Data Sheet) 파일에서 찾습니다([ODVA 입문서](https://www.odva.org/wp-content/uploads/2020/05/PUB00213R0_EtherNetIP_Developers_Guide.pdf) 인쇄 페이지 18, 24~25, 29).

두 경로는 따로 확인합니다. TCP로 드라이브의 이름을 읽었다고 UDP의 주기 데이터까지 오가는 것은 아닙니다. 방화벽이 2222번 포트를 막거나 Assembly의 크기가 다르면 조회는 되는데 I/O만 멈춥니다.

### 데이터보다 패킷 수가 먼저 찬다

16바이트를 보내려면 앞에 붙는 것이 훨씬 많습니다. 공개 구현인 OpENer 2.3의 I/O 연결은 CIP 쪽에서 20바이트를 붙입니다. 여기에 UDP와 IP 28바이트, 이더넷 18바이트, VLAN 태그 4바이트가 더해져 86바이트 프레임이 됩니다. 제어기가 내보내는 방향에는 Run/Idle을 알리는 4바이트가 더 붙기도 합니다.

그래서 데이터가 적어도 패킷은 많습니다. 다음 함수는 장치마다 방향별로 정한 간격에 한 개씩 보낼 때의 패킷 수와 데이터양을 구합니다. 장치 32대에 1 ms마다 32바이트를 보내고 2 ms마다 64바이트를 받는 예입니다.

```js title="ethernet-ip-load.mjs"
export function cyclicLoad(nodes, outputBytes, inputBytes, outputRpiUs, inputRpiUs) {
  const values = [nodes, outputBytes, inputBytes, outputRpiUs, inputRpiUs];
  if (!values.every(Number.isSafeInteger) || nodes <= 0 ||
      outputBytes < 0 || inputBytes < 0 || outputRpiUs <= 0 || inputRpiUs <= 0) {
    throw new RangeError('integer node count, byte sizes and positive intervals required');
  }
  const outputPps = nodes * (1_000_000 / outputRpiUs);
  const inputPps = nodes * (1_000_000 / inputRpiUs);
  return {
    packetsPerSecond: outputPps + inputPps,
    payloadBitsPerSecond: 8 * (outputPps * outputBytes + inputPps * inputBytes),
  };
}

console.log(cyclicLoad(32, 32, 64, 1000, 2000));
```

```text
{ packetsPerSecond: 48000, payloadBitsPerSecond: 16384000 }
```

데이터는 16.4 Mbit/s뿐인데 패킷은 1초에 48,000개입니다. 간격을 절반으로 줄이면 96,000개가 됩니다. 제어기의 통신 모듈에는 초당 패킷 한도가 있으니, 이 값을 제품 설명서의 한도와 맞춰 봅니다. 앞의 설비는 1 ms일 때 32,000개, 250 μs일 때 128,000개입니다.

RPI 1 ms가 반응 시간 1 ms를 뜻하지도 않습니다. 센서가 값을 읽는 때, 패킷이 나가는 때, 제어 프로그램이 도는 때가 서로 맞춰져 있지 않으면 단계마다 한 번씩 더 기다립니다([Ch 2](/blog/embedded/protocols/industrial-ethernet/chapter02-realtime-requirements)).

## 셋째: 끊기거나 고장 나면 어떻게 되는가

한 줄 배선은 간단하지만, 가운데가 끊기면 뒤쪽을 모두 잃습니다. 후보마다 대비책과 걸리는 시간이 다릅니다.

| 후보 | 끊김을 아는 방법 | 끊겨도 이어 가는 방법 |
|---|---|---|
| EtherCAT | 응답한 장치를 세는 WKC(Working Counter)가 모자람 | 제어기의 두 번째 포트로 고리를 만듦([Ch 3](/blog/embedded/protocols/industrial-ethernet/chapter03-ethercat-architecture#두-번째-nic로-고리를-닫으면)) |
| PROFINET | 정한 횟수만큼 새 데이터가 안 옴 | 링이 끊기면 길을 바꾸는 MRP(Media Redundancy Protocol)는 보통 200 ms 미만, IRT의 MRPD(Media Redundancy for Planned Duplication)는 두 방향으로 미리 보냄([Ch 7](/blog/embedded/protocols/industrial-ethernet/chapter07-profinet-io#mrp와-mrpd-복구-시간을-해석하기)) |
| EtherNet/IP | 연결마다 정한 시간이 지남 | 링 구성인 DLR(Device Level Ring)을 장치가 지원하는지 확인 |
| Sercos | 링이 끊긴 것을 25 μs 안에 앎 | 잃는 데이터는 많아야 한 주기([Sercos](https://www.sercos.org/technology/)) |
| POWERLINK | 부른 장치의 답(PRes)이 오지 않음([Ch 10](/blog/embedded/protocols/industrial-ethernet/chapter10-powerlink#문제를-좁히는-관찰점)) | 주기를 이끄는 MN을 두 대 두는 메시지가 정의돼 있음. 제품이 지원하는지, 케이블 이중화가 되는지는 제조사에 확인 |

이 설비에서 "데이터가 3주기 없으면 안전하게 멈춘다"고 정했다면, 1 ms 주기에서는 3 ms입니다. MRP가 길을 바꾸는 200 ms를 견디지 못합니다. 링으로 배선해도 기계는 멈춘다는 뜻입니다.

### 가용성, 안전, 보안은 서로 대신하지 못한다

- **가용성**은 끊겨도 계속 도는 것입니다. MRP나 프레임을 두 벌 보내는 기능(FRER)이 여기에 속합니다.
- **기능 안전**은 잘못됐을 때 사람이 다치지 않게 멈추는 것입니다. PROFIsafe, CIP Safety, openSAFETY 같은 별도 프로토콜과 안전 인증을 받은 장치가 필요합니다. 케이블을 두 벌 깔았다고 안전 기능이 되지는 않습니다([Ch 10](/blog/embedded/protocols/industrial-ethernet/chapter10-powerlink#opensafety와-안전-기능의-경계)).
- **보안**은 누가 이 망에 명령을 넣을 수 있는지입니다. 업무망과의 경계, 접근 권한, 업데이트 절차를 따로 설계합니다.

### 기존 망과 게이트웨이로 이을 때

기존 라인이 다른 프로토콜을 쓴다면 게이트웨이로 잇게 됩니다. 값은 옮겨지지만, 양쪽의 시간 기준과 안전과 보안은 이어지지 않습니다.

![망 A와 망 B를 게이트웨이로 연결한 모습. 기능 안전, 보안, 시간 기준은 자동으로 이어지지 않는다. 늘어난 지연, 오래된 값의 표시, 한쪽이 끊겼을 때 다른 쪽에 남는 값은 따로 설계하고 시험한다](/images/blog/industrial-ethernet/diagrams/ch12-vendor-locked.svg)

가장 위험한 것은 마지막 항목입니다. 망 A가 끊겨도 게이트웨이가 마지막 값을 망 B에 계속 보내면, B의 제어기에는 정상으로 보입니다. 한쪽 케이블을 뽑고 다른 쪽에서 값이 "오래됨"으로 바뀌는지 시험합니다.

## 넷째: 제품과 근거로 고른다

남은 후보는 프로토콜이 아니라 제품으로 견줍니다. 이미 가진 제어기가 지원하지 않는 후보는 여기서 떨어집니다. 요구는 잴 수 있는 숫자로 적습니다. 주기와 데이터의 나이는 다른 값입니다. 센서가 주기 중간에 읽은 값은 다음 프레임을 기다렸다가 실리므로, 주기가 250 μs여도 제어기가 쓸 때는 250 μs보다 오래됐을 수 있습니다.

| 요구 | 예 | 무엇으로 확인하나 |
|---|---|---|
| 주기 | 250 μs | 제어기와 드라이브가 함께 지원하는 값. PROFINET이면 장치 파일의 `SendClock` |
| 데이터의 나이 | 센서가 읽고 400 μs 안에 사용 | 읽은 시각과 쓴 시각의 기록 |
| 동시성 | 두 축의 출력 차이 1 μs 이하 | 한 계측기로 잰 두 출력 |
| 끊김 | 3주기 없으면 정지 | 케이블을 뽑는 시험 |

그리고 후보마다 지금 아는 것을 상태로 적습니다. 가상의 세 제품입니다.

| 필수 조건 | 제품 A | 제품 B | 제품 C |
|---|---|---|---|
| 우리 제어기와 연결 | 설명서로 확인 | 설명서로 확인 | 자료 없음 |
| 250 μs 주기 | 설정 도구가 받아들임 | 장치 파일의 최소가 1 ms | 장치 파일에 있음 |
| 부하를 걸고 잰 지연 | 아직 안 잼 | | 아직 안 잼 |
| 지금의 판단 | 시험할 후보 | 탈락 | 제조사에 질문 |

B는 탈락입니다. A와 C를 점수로 줄 세우지 않습니다. A는 "시험하면 알 수 있음"이고 C는 "아직 모름"이라, 다음에 할 일이 다르기 때문입니다. 설정 도구가 250 μs를 받아들였다는 것도 실제로 250 μs에 돈다는 증거는 아닙니다.

### 라이선스와 비용

공개 구현을 제품에 넣을 생각이라면 라이선스가 후보를 지우기도 합니다.

| 구현 | 라이선스 | 어디서 봤나 |
|---|---|---|
| SOEM 1.4.0 (EtherCAT) | GPLv2, 여기에 Beckhoff의 마스터 라이선스 조건 | [Ch 5](/blog/embedded/protocols/industrial-ethernet/chapter05-ethercat-master) |
| SOEM 2.0.0 | GPLv3 또는 상용 라이선스 | [`LICENSE.md`](https://github.com/OpenEtherCATsociety/SOEM/blob/v2.0.0/LICENSE.md) |
| IgH EtherCAT Master | 커널 쪽 GPLv2, 라이브러리 LGPL 2.1 | Ch 5 |
| openPOWERLINK | 대부분 BSD, 일부 플랫폼용 파일은 GPLv2 등 | [Ch 10](/blog/embedded/protocols/industrial-ethernet/chapter10-powerlink#라이선스의-범위) |

SOEM처럼 판이 바뀌며 조건도 바뀌므로, 실제로 쓸 판의 라이선스 파일을 읽습니다. 하드웨어 가격 말고도 설정 도구, 인증 시험, 교육, 예비 부품이 비용에 들어갑니다.

## 이 설비라면

앞의 과정을 처음 설비에 적용한 결과입니다.

| 상황 | 고를 것 | 이유 |
|---|---|---|
| 1 ms, 늦지만 않으면 됨 | PROFINET RT나 EtherNet/IP. 카메라는 제어기 옆에 꽂거나 드라이브를 스위치에 모아 꽂음 | 배선만 바꾸면 카메라도 함께 쓸 수 있음. 가진 제어기가 지원하는 쪽 |
| 250 μs, 같은 순간, 카메라 케이블을 따로 깖 | EtherCAT. DC를 지원하는 드라이브로 | 54 μs만 써서 여유가 가장 큼. 두 축의 출력 차이는 직접 잼 |
| 250 μs, 같은 순간, 케이블 하나, 사진이 48 Mbit/s 이하 | PROFINET IRT. Sercos는 제조사에 계산을 요청 | 100 Mbit/s에서 산술로 남는 후보 |
| 위와 같은데 사진이 55.8 Mbit/s | 계산한 후보 중에는 없음. 사진을 줄이거나 케이블을 나눔 | 예약 구간 뒤에 긴 프레임이 주기마다 하나만 들어감 |
| 위와 같고 1 Gbit/s 장치를 구할 수 있음 | TSN 기능을 쓰는 PROFINET CC-D 등 | 여유가 커지지만 장치가 있는지부터 확인 |

**처음의 설비는 카메라가 55.8 Mbit/s를 보내므로, 250 μs에서 100 Mbit/s 케이블 하나로 끝내는 답은 찾지 못했습니다.** 250 μs에서 IRT의 예약 구간 113 μs를 빼면 137 μs가 남고, 123 μs짜리 사진 프레임은 하나만 들어갑니다. 1초에 4000개, 48 Mbit입니다. [Ch 6](/blog/embedded/protocols/industrial-ethernet/chapter06-profinet#내-설비의-숫자를-넣기)에서 10대로 계산했을 때와 같은 벽입니다. 카메라 케이블을 나누고 EtherCAT이나 IRT를 쓰는 것이 이 설비의 답입니다.

IRT는 드라이브 쪽 여유도 12 μs뿐입니다. 드라이브를 두 대 더 달면 126.7 μs가 되어 주기의 절반이라는 한도를 넘습니다. 늘릴 계획이 있다면 지금 계산에 넣습니다.

고른 뒤에는 결과만 남기지 말고 조건을 함께 남깁니다. 모델과 펌웨어 판, 설정 파일, 배선, 데이터 크기, 건 부하, 관측한 최댓값입니다. 나중에 무언가 바뀌었을 때 어디까지 다시 시험할지를 이 기록이 알려 줍니다.

| 바뀐 것 | 다시 볼 것 |
|---|---|
| 데이터 크기, 장치 수 | 첫째 계산, 초당 패킷 수 |
| 주기나 RPI | 첫째 계산, 끊김을 판단하는 시간 |
| 배선, 스위치 | 지나는 포트 수, 끊김 시험 |
| 펌웨어, 설정 도구 | 지연과 동시성 측정 |

## 전체 코드로 재현하기

Python 3만 있으면 됩니다. 장치 수, 바이트 수, 주기를 내 설비의 값으로 바꿔 실행합니다.

```bash
python3 fieldbus_fit.py --drives 16 --out 16 --inp 16 --cycle 250 --camera
```

스위치 지연은 2 μs, EtherCAT 장치의 지연은 Ch 3의 ET1100 평균값(처리하며 305 ns, 돌아올 때 265 ns)을 썼습니다. PHY와 케이블의 지연은 뺐습니다. 스위치를 쓰는 후보는 제어기로 모이는 방향을 계산하며, 기다림이 모두 겹치는 가장 나쁜 경우입니다. 카메라는 줄 끝에 있어 모든 포트에서 부딪친다고 보고, `--camera-ports`로 바꿉니다. 사진의 양은 Ch 6처럼 프레임마다 데이터 1500바이트로 셉니다.

<details>
<summary>fieldbus_fit.py</summary>

```python title="fieldbus_fit.py"
#!/usr/bin/env python3
"""fieldbus_fit.py - can the cyclic data of all drives arrive within one cycle?
Arithmetic on the wire only, times in us. "fits" still has to be measured. "NO" is final: the wire
itself is too short. "not sure" is an upper bound over the limit: it may be late, not always."""
import argparse
import math

p = argparse.ArgumentParser()
p.add_argument("--drives", type=int, default=16, help="number of drives")
p.add_argument("--ports", type=int, help="switch ports on the way, if not one per drive")
p.add_argument("--out", type=int, default=16, help="bytes to each drive per cycle")
p.add_argument("--inp", type=int, default=16, help="bytes from each drive per cycle")
p.add_argument("--cycle", type=float, default=1000)
p.add_argument("--mbit", type=float, default=100)
p.add_argument("--switch", type=float, default=2, help="delay inside one switch")
p.add_argument("--camera", action="store_true", help="full-size frames share the cable")
p.add_argument("--camera-ports", type=int, help="ports the pictures pass, if not all of them")
o = p.parse_args()

n, ports, byte = o.drives, o.ports or o.drives, 8 / o.mbit
full = (1518 + 20) * byte                      # 20: preamble 8 and gap 12


def show(name, need, limit, note="", bad="NO"):
    print(f"{name:28}{need:8.1f} of {limit:6.1f}  {'fits' if need <= limit else bad:9}{note}".rstrip())


def switched(name, frame, block):
    """Every drive sends its own frame through the switches to the controller."""
    own = frame * byte
    path = ports * own + (ports - 1) * o.switch
    blocked = (o.camera_ports or ports) if o.camera else 0
    show(name, path + blocked * block + (n - 1) * own, o.cycle, bad="not sure")


print(f"{n} drives, {o.cycle:g} us, {o.mbit:g} Mbit/s, camera {'yes' if o.camera else 'no'}")
rt = max(max(o.out, o.inp), 40) + 48           # VLAN tag, FrameID, status, FCS, preamble, gap
eip = o.inp + 20 + 28 + 18 + 4 + 20            # CIP items, IP and UDP, Ethernet, VLAN tag, wire
switched("PROFINET RT", rt, full)
switched("EtherNet/IP, priority", eip, full)
switched("  either, with preemption", max(rt, eip), 143 * byte)
if o.mbit == 100:
    data = n * (o.out + o.inp)
    frames = math.ceil(data / 1486)
    ring = (data + frames * (32 + 20)) * byte + n * 0.305 + (n - 1) * 0.265
    show("EtherCAT", ring, o.cycle, "camera needs its own cable" if o.camera else "")
    frames = int((o.cycle - n * rt * byte) // full)      # pictures that fit after the reserved time
    show("PROFINET IRT", n * rt * byte, o.cycle / 2,
         f"pictures up to {frames * 1500 * 8 / o.cycle:.0f} Mbit/s" if o.camera else "")
    poll = 2 * 84 + n * (max(o.out + 28, 64) + max(o.inp + 28, 64) + 40)
    need = poll * byte + (full if o.camera else 0)
    show("POWERLINK", need, o.cycle, f"pictures up to {1500 * 8 / o.cycle:.0f} Mbit/s"
         if o.camera and need <= o.cycle else "answer time not counted")
```

</details>

## 정리

- 선로 시간 계산으로 먼저 지웁니다. 필요한 시간이 주기를 넘으면 확정이고, 상한이 넘으면 보장할 수 없다는 뜻입니다. 들어온다고 하면 그때부터 재 봅니다.
- 드라이브의 데이터가 들어와도 카메라가 쓸 시간이 남는지는 따로 셉니다.
- 여러 장치가 케이블을 나눠 쓰면 데이터양보다 지나는 포트 수와 긴 프레임이 결과를 정합니다. 배선만 바꿔도 답이 달라집니다.
- 제때 도착하는 것, 같은 순간에 움직이는 것, 끊겨도 도는 것, 안전하게 멈추는 것은 서로 다른 요구입니다.
- 단체가 공개한 최소 주기는 범위를 벗어난 후보를 지우는 데만 쓰고, 내 설비의 값은 직접 잽니다.

이것으로 시리즈를 마칩니다. 제어기를 Linux로 만들 계획이라면 [Ch 11](/blog/embedded/protocols/industrial-ethernet/chapter11-linux-realtime)의 측정부터 해 보는 것이 좋습니다. 망을 잘 골라도 프로그램이 늦게 깨어나면 명령은 늦습니다. 그 원인을 커널 안에서 더 보려면 [PREEMPT_RT 글](/blog/embedded/rtos/practical-internals/part5-07-preempt-rt-linux)로 이어집니다.

## 근거 자료

- PROFINET: [PI의 IRT 설명](https://us.profinet.com/?p=19941), [PI FAQ](https://www.profinet.com/community/faq). 프레임 크기와 예약 구간의 근거는 [Ch 6](/blog/embedded/protocols/industrial-ethernet/chapter06-profinet#근거-자료)에 있습니다.
- EtherNet/IP: ODVA의 [CIP](https://www.odva.org/technology-standards/key-technologies/common-industrial-protocol-cip/), [CIP Sync](https://www.odva.org/technology-standards/distinct-cip-services/cip-sync/), [CIP Motion](https://www.odva.org/technology-standards/distinct-cip-services/cip-motion/) 소개와 2008년 입문서 [PUB00213R0](https://www.odva.org/wp-content/uploads/2020/05/PUB00213R0_EtherNetIP_Developers_Guide.pdf). 패킷에 붙는 바이트는 [OpENer 2.3의 `cipioconnection.c`](https://github.com/EIPStackGroup/OpENer/blob/v2.3/source/src/cip/cipioconnection.c)
- EtherCAT: Beckhoff의 [EoE 설명](https://infosys.beckhoff.com/content/1033/tc3_io_intro/1446581387.html)과 [EP6601의 처리량 조건](https://infosys.beckhoff.com/content/1033/ep6601-0002/15635702539.html)
- Sercos: Sercos International의 [기술 소개](https://www.sercos.org/technology/)와 [표준 이더넷과 함께 쓰기](https://www.sercos.org/technology/blendedinfrastructure/)
- POWERLINK: openPOWERLINK 2.7.2 [`frame.h`](https://github.com/OpenAutomationTechnologies/openPOWERLINK_V2/blob/V2.7.2/stack/include/oplk/frame.h) 184~211행(데이터가 24번째 바이트부터 시작)

## 관련 항목

- [Ch 1: 산업용 이더넷 개요](/blog/embedded/protocols/industrial-ethernet/chapter01-overview) — 명령이 늦는 네 가지 원인을 실험으로 봅니다.
- [Ch 5: EtherCAT Master 구현](/blog/embedded/protocols/industrial-ethernet/chapter05-ethercat-master) — EtherCAT을 골랐다면 마스터를 고를 차례입니다.
- [Ch 6: PROFINET 개요](/blog/embedded/protocols/industrial-ethernet/chapter06-profinet) — RT의 상한과 IRT의 예약 구간을 시뮬레이터로 확인합니다.
- [Ch 8: TSN 표준 분석](/blog/embedded/protocols/industrial-ethernet/chapter08-tsn) — 표의 "프레임 선점"이 언제 듣고 언제 꺼지는지 봅니다.
