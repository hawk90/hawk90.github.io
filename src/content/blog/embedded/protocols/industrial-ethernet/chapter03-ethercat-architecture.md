---
title: "EtherCAT 아키텍처 분해 — Processing on the Fly 메커니즘"
slug: "embedded/protocols/industrial-ethernet/chapter03-ethercat-architecture"
date: 2026-05-13T09:03:00
updated: 2026-12-23T09:00:00+09:00
description: "EtherCAT이 프레임 하나로 서보와 I/O 수십 대를 읽고 쓰는 방법을 따라가고, 케이블 단선·매핑 오류·펌웨어 정지가 마스터에 어떻게 보이는지 소프트웨어 슬레이브와 SOEM으로 직접 확인합니다."
series: "Industrial Ethernet 심화"
seriesOrder: 3
tags: [ethercat, beckhoff, on-the-fly]
draft: false
topics: ["embedded", "embedded/protocols"]
---

## 한 줄 요약

> **"EtherCAT에서는 마스터가 모두의 칸을 마련한 프레임 하나를 보내고, 슬레이브는 그 프레임이 지나가는 동안 자기 칸만 읽고 씁니다."** 그래서 주기 통신은 빨라지지만, 고장이 나도 어느 장치가 문제인지 알려 주는 오류 응답이 없습니다. 지난 값이 남은 칸이나 모자란 카운터를 보고 마스터가 알아내야 합니다.

로봇 셀에 서보와 I/O 모듈이 40대 있고, 1 ms마다 모두에게 목표값을 주고 현재값을 읽어야 합니다. CAN이나 UART로 장치를 읽어 봤다면 한 대에 요청을 보내고, 답을 받고, 다음 장치로 넘어가는 코드가 먼저 떠오릅니다. 40대에서는 이 방식의 시간이 모자랍니다.

EtherCAT은 같은 일을 프레임 하나로 끝냅니다. 이 글은 두 질문을 차례로 따라갑니다. **프레임 하나가 어떻게 40대를 모두 처리하는가? 그리고 케이블이 빠지거나 설정이 어긋나면 마스터에는 무엇이 보이는가?** 뒤의 질문은 Linux 안에 소프트웨어 슬레이브 세 대를 만들고 실제 오픈소스 마스터인 SOEM(Simple Open EtherCAT Master)을 붙여 확인합니다. 장비는 필요 없습니다. 지금 고장 난 장비를 보고 있다면 [점검 순서](#내-장비에서-짚어-가는-순서)부터 읽어도 됩니다.

## 한 대씩 물으면 1 ms가 모자란다

먼저 한 대씩 묻는 방식이 얼마나 걸리는지 계산합니다. 100 Mbit/s 이더넷에서는 1바이트를 보내는 데 80 ns가 걸립니다. 가장 짧은 프레임도 64바이트이고 앞에 preamble 8바이트가 붙으므로, 보내는 데 5.76 μs가 듭니다.

장치 40대를 store-and-forward 스위치 하나에 별 모양으로 연결했다고 합시다. store-and-forward는 프레임을 끝까지 받은 뒤에 내보내는 방식입니다. 요청은 마스터에서 스위치로, 스위치에서 장치로 두 번 전송되고 응답도 마찬가지입니다.

| 항목 | 계산 | 시간 |
|---|---|---:|
| 장치 한 대에 묻고 답 받기 | 5.76 μs × 4 | 23.04 μs |
| 40대를 차례로 | 23.04 μs × 40 | 921.6 μs |
| 1 ms에서 남는 시간 | (1000 − 921.6) ÷ 40 | 대당 1.96 μs |

선 위의 시간만으로 주기의 92%를 썼습니다. 스위치가 처리하는 시간과 PHY, 케이블의 지연은 아직 넣지 않았습니다. 장치가 요청을 해석하고 답을 만들 시간은 한 대에 2 μs도 남지 않습니다. 제어 계산을 할 시간은 이 표에 아직 넣지도 않았습니다. 답을 기다리지 않고 요청을 겹쳐 보내면 줄어들지만, 그래도 장치마다 최소 크기의 프레임을 따로 쓰는 낭비는 남습니다. 목표값 몇 바이트를 전하려고 매번 64바이트를 채우기 때문입니다.

EtherCAT은 40대분의 데이터를 프레임 하나에 모읍니다. 장치마다 16바이트를 쓴다면 데이터는 640바이트입니다. 헤더와 검사값을 더한 프레임은 672바이트이고, preamble과 프레임 사이 간격까지 합치면 692바이트, 시간으로는 55.36 μs입니다. 여기에 장치를 지날 때마다 생기는 지연이 붙습니다.

그 지연은 Beckhoff의 슬레이브 칩 ET1100 데이터시트(Section III Table 91)에서 볼 수 있습니다. MII(Media Independent Interface)는 칩과 이더넷 PHY를 잇는 인터페이스이고, EBUS는 붙어 있는 모듈끼리 PHY 없이 잇는 Beckhoff의 버스입니다. 표의 값은 FIFO size 7, TX shift 00일 때 ET1100의 포트 사이에서 걸리는 시간입니다.

| ET1100 안의 경로 | 최소 | 평균 | 최대 |
|---|---:|---:|---:|
| MII → MII, 데이터를 처리하며 통과 | 280 ns | 305 ns | 335 ns |
| MII → MII, 처리 없이 통과 | 240 ns | 265 ns | 295 ns |
| EBUS → EBUS, 데이터를 처리하며 통과 | 140 ns | 150 ns | 160 ns |

40대를 처리하며 지나가고(305 ns × 40), 돌아오는 길에 39대를 그냥 통과하면(265 ns × 39) 약 22.5 μs입니다. 프레임 시간과 더해 **약 78 μs**입니다. PHY와 케이블의 지연은 뺀 값입니다. 40대를 한 줄로 이으면 프레임은 케이블 구간을 왕복 80번 지나므로, 구간마다 100 ns씩만 더해도 8 μs가 늘어납니다. 실제 장비를 계산할 때는 PHY 데이터시트의 송수신 지연을 더합니다. 그래도 921.6 μs와는 자릿수가 다르고, 1 ms의 대부분이 계산에 남습니다.

이 계산이 성립하려면 장치가 프레임을 끝까지 받아 놓고 처리해서는 안 됩니다. 672바이트를 매번 받아 두면 한 대에서만 50 μs 넘게 걸립니다.

## 프레임은 멈추지 않고 지나간다

EtherCAT 슬레이브에는 ESC(EtherCAT Slave Controller)라는 전용 칩이나 회로가 들어갑니다. ESC는 프레임을 저장하지 않습니다. 비트가 ESC를 지나가는 동안 필요한 자리의 값을 꺼내고, 같은 자리에 새 값을 넣어 바로 내보냅니다. 지나가는 컨베이어를 세우지 않고 자기 칸의 물건만 바꾸는 작업자와 비슷합니다. 이 방식을 processing on the fly라고 부릅니다. 프레임을 다 받기 전에 내보내는 cut-through 스위치도 있지만, 스위치는 내용을 고치지 않는다는 점이 다릅니다.

지연을 정하는 것은 수신 FIFO의 크기와 데이터를 처리하는 회로인 EPU(EtherCAT Processing Unit)입니다. ESC는 지연을 줄이려고 송신 FIFO를 두지 않습니다(ESC 데이터시트 Section I 3장).

아래 그림에서 테두리가 굵어지는 칸을 왼쪽에서 오른쪽으로 따라가면 됩니다. 슬레이브를 하나 지날 때마다 입력 칸이 하나씩 새 값으로 바뀌고 WKC(Working Counter)가 커집니다.

![프레임이 servo-a, servo-b, sensor를 지나며 바뀌는 과정. 위는 정상 배선으로, 입력 칸이 하나씩 새 값이 되고 WKC가 0, 3, 6, 7로 커진 뒤 마지막 장치에서 되돌아온다. 아래는 servo-b와 sensor 사이가 끊긴 경우로, servo-b에서 되돌아오고 WKC는 6이며 sensor의 칸에는 지난번 값이 남는다](/images/blog/industrial-ethernet/diagrams/ch03-ethercat-topology.svg)

EtherCAT 프레임 안에는 명령 하나와 그 데이터를 담은 묶음이 하나 이상 들어갑니다. 이 묶음을 datagram이라고 하고, 이 글의 주기 프레임에는 하나만 들어 있습니다. WKC는 datagram 끝에 붙은 2바이트 카운터입니다. 슬레이브가 자기 몫을 읽거나 쓰는 데 성공하면 값을 올립니다. 읽기와 쓰기를 함께 하는 명령 LRW(Logical Read Write)에서는 읽기에 1, 쓰기에 2를 더합니다. 서보는 출력과 입력이 모두 있으니 3, 센서는 입력만 있으니 1입니다. 마스터는 `3 + 3 + 1 = 7`을 미리 알고 있다가 돌아온 값과 비교합니다. datagram의 바이트 구조와 다른 명령은 [Ch 4](/blog/embedded/protocols/industrial-ethernet/chapter04-ethercat-frame)에서 다룹니다.

### 배선은 한 줄인데 프레임은 어떻게 돌아오나

그림의 배선은 한 줄이고, 끝에서 마스터로 돌아오는 케이블은 따로 없습니다. 되돌리는 일은 ESC의 포트가 합니다. 기본인 Auto 모드에서 포트는 링크가 있으면 열리고 없으면 닫힙니다. 닫힌 포트로 나가야 할 프레임은 칩 안에서 다음 포트로 넘어갑니다(Section I 3.1절, 3.3절). 줄 끝의 장치는 뒤쪽 포트에 아무것도 꽂혀 있지 않으므로 프레임을 왔던 쪽으로 돌려보냅니다.

100BASE-TX 케이블은 송신 쌍과 수신 쌍이 따로 있어서 가는 프레임과 오는 프레임이 부딪히지 않습니다. 처리는 가는 길에서만 합니다. 포트가 두 개인 ESC의 순서는 `0 → EPU → 1`, 돌아올 때는 `1 → 0`입니다(3.2절 Table 10). 그래서 같은 데이터가 두 번 처리되지 않습니다.

이 규칙은 고장이 났을 때도 그대로 작동합니다. 중간 케이블이 빠지면 바로 앞 장치의 뒤쪽 포트가 닫히고, 그 장치가 새로운 줄 끝이 됩니다. 앞쪽 장치들은 계속 통신합니다.

분기 포트가 있는 장치를 쓰면 나무 모양으로도 배선할 수 있습니다. 어느 모양이든 프레임은 열린 포트를 정해진 순서로 돌아 하나의 고리를 그립니다.

### 스위치를 끼우면 안 되는 이유

ESC는 MAC(Media Access Control) 주소를 보지 않습니다. ET1100, ET1200, IP Core, ESC20은 목적지가 무엇이든 들어온 EtherCAT 프레임을 처리합니다(3장). 대신 처리한 프레임의 출발지 MAC에서 비트 하나(`SOURCE_MAC[1]`)를 1로 바꿉니다. 마스터는 이 비트로 자기가 방금 보낸 프레임과 한 바퀴 돌아온 프레임을 구분합니다.

주소로 길을 찾는 일반 스위치에는 이런 프레임이 맞지 않습니다. 데이터시트 3장은 ESC 사이와 마스터와 첫 슬레이브 사이에 unmanaged switch를 두지 못한다고 적습니다. 사무실 망에 섞었을 때 생기는 broadcast storm은 [Ch 1의 오해 절](/blog/embedded/protocols/industrial-ethernet/chapter01-overview#ethercat-장치를-사무실-망에-꽂아도-그냥-무시된다)에 있습니다. SOEM 같은 마스터는 일반 NIC(Network Interface Card)로도 동작하지만, 그 포트는 EtherCAT 전용으로 떼어 두어야 합니다.

## 논리 주소: 모두의 칸을 한 줄로 세운다

프레임이 지나가는 동안 처리하려면 각 슬레이브가 어디가 자기 칸인지 바로 알아야 합니다. 칩 안의 실제 메모리 주소를 프레임에 쓰면 곤란합니다. 서보 두 대가 모두 `0x1100`에 출력 버퍼를 두고 있어서, `0x1100`만으로는 누구의 것인지 알 수 없습니다. 장치를 하나씩 지정하면 datagram이 장치 수만큼 필요합니다.

그래서 32비트짜리 **논리 주소**를 따로 둡니다. 마스터는 시작할 때 모두의 데이터를 논리 주소에 한 줄로 세우고, 각 슬레이브에 "논리 주소 `0x0C`부터 4바이트는 네 메모리 `0x1180`이다"라고 알려 둡니다. 슬레이브 쪽에서 이 표를 들고 있는 회로가 FMMU(Fieldbus Memory Management Unit)입니다.

![논리 주소 28바이트가 슬레이브 메모리로 나뉘는 모습. 출력 a와 b는 servo-a와 servo-b의 0x1100으로, 0x0C부터의 입력 세 칸은 servo-a, servo-b, sensor의 0x1180에서 온다](/images/blog/industrial-ethernet/diagrams/ch03-logical-map.svg)

그림은 뒤의 실험에서 쓰는 배치입니다. 화살표 하나가 FMMU 하나이고, 방향은 데이터가 흐르는 방향입니다. 같은 배치를 표로 쓰면 다음과 같습니다.

| 논리 주소 | 장치 | 방향 | FMMU | 물리 주소 |
|---|---|---|---:|---|
| `0x00`~`0x03` | servo-a | 출력 | 0 | `0x1100` |
| `0x04`~`0x0B` | servo-b | 출력 | 0 | `0x1100` |
| `0x0C`~`0x0F` | servo-a | 입력 | 1 | `0x1180` |
| `0x10`~`0x17` | servo-b | 입력 | 1 | `0x1180` |
| `0x18`~`0x1B` | sensor | 입력 | 0 | `0x1180` |

순서는 SOEM이 정한 것입니다. `ecx_config_map_group()`은 모든 장치의 출력을 먼저 놓고([1205행](https://github.com/OpenEtherCATsociety/SOEM/blob/v1.4.0/soem/ethercatconfig.c#L1205)) 그 뒤에 입력을 이어 붙입니다([1265행](https://github.com/OpenEtherCATsociety/SOEM/blob/v1.4.0/soem/ethercatconfig.c#L1265)). 장치마다 비어 있는 다음 FMMU를 쓰므로 서보의 입력은 FMMU 1, 출력이 없는 sensor의 입력은 FMMU 0이 맡습니다.

FMMU 하나는 이어진 논리 주소 구간 하나를 이어진 물리 주소 구간 하나에 연결합니다. 비트 단위로도 나눌 수 있어 1비트짜리 디지털 입력 여덟 개를 한 바이트에 모을 수 있습니다. 설정 레지스터는 `0x0600`부터 16바이트씩입니다. 논리 주소가 자기 구간에 걸리지 않으면 ESC는 그 데이터를 건드리지 않습니다(Section I 7장).

**마지막 문장이 고장을 읽는 열쇠입니다.** 칸의 주인이 없거나 응답하지 않아도 오류 표시가 들어오지 않습니다. 마스터가 실어 보낸 바이트가 그대로 돌아올 뿐입니다.

## SyncManager: 쓰는 도중의 값을 읽지 않게 한다

프레임은 MCU(Microcontroller Unit)의 사정과 상관없이 지나갑니다. 펌웨어가 4바이트 위치값 가운데 2바이트만 쓴 순간에 프레임이 그 메모리를 읽으면, 앞은 새 값이고 뒤는 옛 값인 위치가 마스터로 갑니다. SyncManager는 이 충돌을 막습니다.

아래 그림은 프레임이 만나는 순서대로 ESC의 안쪽을 그린 것입니다. FMMU가 "어디인가"를 정하고 SyncManager가 "지금 어느 버퍼인가"를 정합니다. 펌웨어는 반대편에서 PDI(Process Data Interface)로 접근합니다.

![ESC 내부 구조. port 0에서 들어온 프레임이 EtherCAT Processing Unit을 지나 port 1로 나가고, 처리 장치는 FMMU와 SyncManager를 거쳐 process RAM에 접근한다. MCU 펌웨어는 PDI로 SyncManager에 연결된다](/images/blog/industrial-ethernet/diagrams/ch03-esc-block.svg)

목표값과 현재 위치처럼 매 주기 오가는 데이터를 process data라고 합니다. process data에는 버퍼 셋을 씁니다. 하나는 쓰는 쪽이 채우는 중이고, 하나는 읽는 쪽이 읽는 중이며, 나머지 하나는 마지막으로 끝까지 쓰인 값을 들고 있습니다. 쓰기가 끝나면 버퍼의 역할이 바뀝니다. 양쪽 모두 상대를 기다리지 않습니다. 대신 읽는 쪽이 느리면 중간 값은 건너뜁니다. 새 값이 들어왔다는 사실은 인터럽트로 알려 주므로 펌웨어가 폴링할 필요도 없습니다. 설정 레지스터는 `0x0800`부터입니다.

펌웨어는 세 버퍼의 주소를 알 필요가 없습니다. 언제나 첫 번째 버퍼의 주소만 쓰고, 실제로 닿을 곳은 SyncManager가 바꿔 줍니다. 그래서 배치할 때 실수하기 쉽습니다. 시작 주소 `0x1000`, 길이 `0x100`으로 설정해도 실제로는 `0x1000`~`0x12FF`를 차지하므로, 다음 SyncManager는 `0x1300`부터 놓아야 합니다.

버퍼가 바뀌는 조건은 두 가지입니다.

- **시작 주소부터 끝 주소까지 접근해야 합니다.** 끝 바이트에 닿지 않으면 교환이 일어나지 않습니다. FMMU 길이가 짧을 때 값이 멈추는 까닭입니다.
- **프레임의 FCS(Frame Check Sequence)가 맞아야 합니다.** 프레임이 이미 지나간 뒤에 검사값이 나오므로, ESC는 써 둔 값을 바로 넘기지 않고 FCS를 확인한 뒤에 받아들입니다. 깨진 프레임의 출력이 모터까지 가지 않습니다.

설정이나 펌웨어 파일처럼 하나도 잃으면 안 되는 데이터에는 mailbox 모드를 씁니다. 버퍼 하나를 두고, 다 쓰면 잠그고 상대가 다 읽어야 다시 엽니다. 그 위에 올라가는 CoE, FoE 같은 프로토콜은 [Ch 4](/blog/embedded/protocols/industrial-ethernet/chapter04-ethercat-frame)에 정리되어 있습니다.

| 모드 | 버퍼 | 느린 쪽이 있으면 | 쓰는 곳 |
|---|---:|---|---|
| buffered | 3 | 옛 값을 버리고 최신 값만 전달 | 목표값, 위치, 센서값 |
| mailbox | 1 | 다음 쓰기를 막고 기다림 | 파라미터, 파일 전송 |

FMMU 하나를 읽기와 쓰기 겸용으로 설정하는 방법도 있지만 SyncManager와는 함께 쓰지 못합니다(7장). SyncManager는 방향이 하나로 정해져 있어 읽기용과 쓰기용이 따로 필요하고, 두 SyncManager는 같은 물리 주소를 가질 수 없습니다. 그런데 겸용 FMMU는 물리 주소를 하나만 가리킵니다. 그래서 서보처럼 입출력이 모두 있는 장치는 FMMU를 두 개 씁니다.

FMMU와 SyncManager의 수, RAM 크기는 칩마다 다릅니다. 펌웨어를 다른 칩으로 옮길 때는 아래 표부터 봅니다.

<details>
<summary>ESC별 FMMU, SyncManager, RAM (Section I Table 1)</summary>

| 항목 | ET1200 | ET1100 | IP Core | ESC20 |
|---|---|---|---|---|
| 포트 | 2~3 | 2~4 | 1~3 | 2 |
| FMMU | 3 | 8 | 0~8 | 4 |
| SyncManager | 4 | 8 | 0~8 | 4 |
| 데이터 RAM | 1 KB | 8 KB | 0~60 KB | 4 KB |
| 시계 폭 | 64 bit | 64 bit | 32/64 bit | 32 bit |
| 디지털 I/O | 16 bit | 32 bit | 8~32 bit | 32 bit |
| MCU 연결 | SPI | SPI, 8/16 bit 버스 | SPI, 버스, 온칩 버스 | SPI, 버스 |

ET1100에서 버퍼 셋짜리 데이터를 512바이트씩 두 방향으로 쓰면 3 KB인데, ET1200의 RAM은 1 KB입니다.

</details>

## 상태 머신: 준비된 만큼만 연다

FMMU와 SyncManager를 설정하기 전에 출력이 나가면 서보가 엉뚱한 값으로 움직입니다. 그래서 슬레이브는 준비된 만큼만 통신을 엽니다. 이 단계를 ESM(EtherCAT State Machine)이라고 합니다. 마스터는 AL(Application Layer) Control 레지스터 `0x0120`에 원하는 상태를 쓰고, 슬레이브는 확인이 끝나면 AL Status `0x0130`에 현재 상태를 올립니다.

| 상태 | 값 | 이 상태에서 되는 것 |
|---|---:|---|
| Init | 1 | mailbox도 process data도 안 됨 |
| Pre-Op | 2 | mailbox로 파라미터 설정. 마스터가 process data용 SyncManager와 FMMU를 설정 |
| Safe-Op | 4 | 입력은 갱신됨. 출력은 안전 상태로 유지 |
| Op | 8 | 입력과 출력이 모두 동작 |
| Boot (선택) | 3 | Init에서만 들어감. 펌웨어 갱신용 mailbox만 됨 |

Init에서 Op로 바로 가지 못하고 한 단계씩 올라갑니다. SOEM에서는 두 함수와 애플리케이션이 나누어 맡습니다.

설정에 쓸 정보는 슬레이브마다 하나씩 있는 EEPROM에 들어 있습니다. 제품 번호, SyncManager 배치, 입출력 데이터 묶음인 PDO(Process Data Object)의 크기입니다. 이 글의 배치에서 SyncManager(그림과 출력에서는 SM) 0과 1은 mailbox, 2는 출력, 3은 입력을 맡습니다.

| 전이 | 누가 | 하는 일 |
|---|---|---|
| Init → Pre-Op | `ecx_config_init()` | EEPROM에서 읽은 값으로 mailbox용 SyncManager 0, 1을 설정(없으면 기본값 `0x1000`·`0x1080`, 길이 `0x80`)하고 Pre-Op를 요청([599행](https://github.com/OpenEtherCATsociety/SOEM/blob/v1.4.0/soem/ethercatconfig.c#L570-L599)) |
| Pre-Op → Safe-Op | `ecx_config_map_group()` | process data용 SyncManager와 FMMU를 설정하고 Safe-Op를 요청([1291행](https://github.com/OpenEtherCATsociety/SOEM/blob/v1.4.0/soem/ethercatconfig.c#L1291)) |
| Safe-Op → Op | 애플리케이션 | 유효한 출력을 먼저 한 번 보낸 뒤 Op를 요청 |

슬레이브가 설정을 받아들이지 못하면 원래 상태에 머물면서 AL Status의 비트 4(`0x10`)를 세우고, AL Status Code `0x0134`에 이유를 적습니다. 예를 들어 `0x12`는 "Pre-Op(2)에서 오류(`0x10`)로 멈춤"입니다.

Safe-Op에서도 입력은 정상적으로 보입니다. 값이 읽힌다고 출력도 나간다고 생각하면 안 됩니다. ESC에는 새 출력이 정해진 시간 안에 오지 않으면 출력을 안전 상태로 되돌리는 타이머인 watchdog이 있습니다. 이 감시를 꺼 둔 모듈은 Safe-Op에서도 출력이 바뀔 수 있습니다([Beckhoff ESM 설명](https://infosys.beckhoff.com/content/1033/el6201/1036980875.html)). 또 Op는 통신이 준비됐다는 뜻이지 서보가 켜졌다는 뜻은 아닙니다. 드라이브의 상태는 process data 안의 상태 값으로 따로 확인합니다.

여러 축이 같은 순간에 움직여야 하면 DC(Distributed Clocks)로 시계를 맞춥니다. 기준은 마스터가 아니라 DC를 지원하는 첫 슬레이브이고, 마스터는 주기 프레임에 datagram 하나를 더 실어 기준 시각을 나머지 장치에 돌립니다. 기준 시계의 처음 값은 마스터가 정해 줍니다. 초기화 순서와 처음 시작할 때의 주의점은 [Ch 2의 Distributed Clock 절](/blog/embedded/protocols/industrial-ethernet/chapter02-realtime-requirements#ethercat-distributed-clock--ptp와-다른-방식)에 있습니다.

## 실험: 슬레이브 세 대를 세우고 하나씩 망가뜨린다

이제 두 번째 질문으로 넘어갑니다. 고장이 나면 마스터에는 무엇이 보일까요? Linux의 가상 케이블인 veth 네 쌍으로 슬레이브 세 대를 한 줄로 연결합니다. veth는 한쪽을 내리면 상대쪽 링크도 꺼지므로 케이블을 뽑는 효과를 그대로 냅니다([veth(4)](https://man7.org/linux/man-pages/man4/veth.4.html)).

- `slave.c`는 슬레이브 한 대입니다. raw socket 두 개를 포트로 쓰고, 포트 열림과 닫힘, FMMU, 버퍼 셋, WKC, 상태 전이, EEPROM을 흉내 냅니다. 펌웨어 부분은 1 ms마다 돌면서 받은 목표값을 그대로 현재 위치로 돌려주고 샘플 카운터를 1 올립니다.
- `master.c`는 SOEM v1.4.0으로 슬레이브를 찾아 Op까지 올린 뒤, 정상일 때와 고장을 낸 뒤의 값을 비교합니다. 마지막에는 장치마다 따로 레지스터를 읽습니다.
- `lab.sh`는 배선을 만들고 경우를 골라 실행합니다.

포트 규칙은 다음 함수 하나로 옮겼습니다. 앞에서 설명한 `0 → EPU → 1`, `1 → 0`과 닫힌 포트의 되돌림이 모두 들어 있습니다.

```c
static void forward(int from, uint8_t *f, int len)
{
    int to = 1 - from;
    if (from == 0 || !carrier(0)) process(f, len);
    if (!carrier(to)) to = from;
    if (send(sock[to], f, (size_t)len, 0) < 0) { /* link just went down: the frame is lost */ }
}
```

`!carrier(0)`은 port 0이 닫힌 경우입니다. port 1로 들어온 프레임이 닫힌 port 0에서 되돌아가면서 EPU를 지나므로 이때도 처리합니다. 뒤의 이중화 실험에서 sensor가 이렇게 동작합니다.

**이 모델로 시간을 재면 안 됩니다.** 소프트웨어는 프레임을 끝까지 받은 뒤에 처리하므로 ESC의 핵심인 '저장하지 않고 통과시키기'가 없습니다. DC, FCS 검사, watchdog, mailbox, 비트 단위 FMMU도 없습니다. 상태가 내려가도 SyncManager를 끄지 않습니다. 그래서 실제 장비라면 watchdog이 먼저 반응할 상황도 여기서는 그대로 지나갑니다. 이 실험이 보여 주는 것은 값과 WKC, 레지스터가 어떻게 남는가입니다. 지연은 앞의 데이터시트 값으로 판단합니다.

전체 코드와 빌드 방법은 [뒤에](#전체-코드로-재현하기) 모아 두었습니다. 실행 환경은 Debian 13 arm64 VM(커널 6.12.122, GCC 14.2.0, CMake 3.31.6)이고, Debian 12를 쓰는 Ch 4, Ch 5와는 다른 환경입니다.

### 정상: 값이 채워지는 모습

먼저 슬레이브마다 프레임이 들어올 때와 나갈 때의 데이터를 찍습니다. 마스터는 새 목표값 1500(`dc05`)과 2500(`c409`)을 처음 실어 보냅니다. 바이트는 낮은 자리부터 나옵니다.

```bash
sudo ./lab.sh frame | grep '^slave [123]'
```

```text
slave 1 in  WKC 0  dc050000 c4090000 00000000 e803b601 d007b701 fa000000 2c01b401
slave 1 out WKC 3  dc050000 c4090000 00000000 e803b801 d007b701 fa000000 2c01b401
slave 2 in  WKC 3  dc050000 c4090000 00000000 e803b801 d007b701 fa000000 2c01b401
slave 2 out WKC 6  dc050000 c4090000 00000000 e803b801 d007ba01 fa000000 2c01b401
slave 3 in  WKC 6  dc050000 c4090000 00000000 e803b801 d007ba01 fa000000 2c01b401
slave 3 out WKC 7  dc050000 c4090000 00000000 e803b801 d007ba01 fa000000 2c01b701
```

왼쪽 세 묶음이 출력이고, 그 뒤가 servo-a, servo-b, sensor의 입력입니다. 입력 묶음마다 앞 2바이트가 위치, 다음 2바이트가 샘플 카운터입니다. servo-a를 지나면 네 번째 묶음의 카운터만 바뀌고 WKC가 3이 됩니다. servo-b와 sensor도 자기 묶음만 바꿉니다. 카운터 값은 실행할 때마다 다릅니다.

servo-a의 위치가 아직 1000(`e803`)인 것도 눈여겨볼 만합니다. 목표값 1500은 같은 프레임에 실려 있지만, 펌웨어가 꺼내 쓰기 전에 프레임은 이미 입력을 싣고 떠났습니다. **명령의 결과는 빨라야 다음 프레임에 보입니다.** 제어기를 설계할 때는 이 한 주기를 지연에 넣어야 합니다.

### 케이블이 빠졌을 때

servo-b와 sensor 사이를 끊고, 200번 더 주고받은 뒤의 결과입니다. 고장 전에는 모든 경우가 WKC 7이고 카운터 셋이 다 움직였으므로, 고장 뒤만 봅니다.

```bash
sudo ./lab.sh cable-23 | sed -n '/^after/,$p'
```

```text
after: WKC 6 (expected 7)
  servo-a  position  1500  sample counter moves
  servo-b  position  2500  sample counter moves
  sensor   position   300  sample counter stands still
slave    answers  AL status  AL code  port 0  port 1  input FMMU   input SM
servo-a  yes      0x08       0x0000   open    open    0x0c+4 on    0x1180+4
servo-b  yes      0x08       0x0000   open    closed  0x10+8 on    0x1180+8
sensor   no
```

아래쪽 표는 마스터가 장치마다 따로 읽은 레지스터입니다. `AL status`의 `0x08`은 Op이고, `port`는 그 포트가 열렸는지 닫혔는지입니다. `input FMMU`의 `0x0c+4 on`은 논리 주소 `0x0C`부터 4바이트를 맡아 켜져 있다는 뜻이고, `input SM`의 `0x1180+4`는 SyncManager가 물리 주소 `0x1180`부터 4바이트를 관리한다는 뜻입니다.

servo-a와 servo-b는 새 목표값 1500과 2500을 잘 따라갔습니다. servo-b가 port 1을 닫고 줄 끝이 되었기 때문입니다. 문제는 sensor입니다. **값이 0이 되거나 오류가 나지 않고 300이 그대로 보입니다.** 이 모델의 sensor는 정상일 때도 늘 300을 내므로, 값이 멈췄다는 증거는 300이 아니라 움직이지 않는 샘플 카운터입니다. SOEM은 입력 칸을 포함한 메모리 전체를 LRW에 실어 보내고, 돌아온 바이트를 WKC와 상관없이 다시 그 자리에 복사합니다([1933~1951행](https://github.com/OpenEtherCATsociety/SOEM/blob/v1.4.0/soem/ethercatmain.c#L1933-L1951)). 아무도 고치지 않은 칸에는 지난 값이 남습니다.

LRW를 지원하지 않는 슬레이브가 있으면 모습이 달라집니다. SOEM은 읽기(LRD)와 쓰기(LWR)를 나누고, LRD의 데이터는 0으로 채워 보냅니다([`ethercatbase.c` 45~48행](https://github.com/OpenEtherCATsociety/SOEM/blob/v1.4.0/soem/ethercatbase.c#L45-L48)). 그때는 같은 고장에서 sensor의 값이 0으로 보입니다. 어느 쪽이든 값만 보고는 고장인지 알 수 없습니다.

Beckhoff의 TwinCAT도 결과는 같습니다. WcState가 1이면 입력은 마지막 유효값에 멈춘다고 문서에 적혀 있습니다([WcState 설명](https://infosys.beckhoff.com/content/1033/b110_ethercat_optioninterface/1984417163.html)). 그래서 입력을 쓰기 전에 반드시 WKC를 먼저 봐야 합니다.

첫 케이블을 뽑으면(`cable-m`) 프레임이 아예 돌아오지 않아 `ec_receive_processdata()`가 −1을 돌려줍니다. 줄의 일부가 빠진 것과는 다른 신호입니다.

### 같은 WKC 6, 다른 원인

이번에는 케이블은 그대로 두고 servo-a의 입력 FMMU만 끕니다.

```bash
sudo ./lab.sh in-off | sed -n '/^after/,$p'
```

```text
after: WKC 6 (expected 7)
  servo-a  position  1000  sample counter stands still
  servo-b  position  2500  sample counter moves
  sensor   position   300  sample counter moves
slave    answers  AL status  AL code  port 0  port 1  input FMMU   input SM
servo-a  yes      0x08       0x0000   open    open    0x0c+4 off   0x1180+4
servo-b  yes      0x08       0x0000   open    open    0x10+8 on    0x1180+8
sensor   yes      0x08       0x0000   open    closed  0x18+4 on    0x1180+4
```

WKC가 6인 것은 똑같습니다. 하지만 원인은 sensor의 케이블이 아니라 servo-a의 설정입니다. WKC는 합계라서 누가 빠졌는지 말해 주지 않습니다. 갈라 주는 것은 장치마다 따로 물어본 아래쪽 표입니다. 케이블이 빠지면 응답하지 않는 장치가 있고 그 앞 장치의 port 1이 닫혀 있습니다. 설정이 틀리면 모두 응답하고 포트도 정상인데 FMMU 하나가 꺼져 있습니다.

더 조심할 것은 servo-a의 위치입니다. 목표값은 1500으로 바뀌어 모터는 움직였는데, 마스터는 위치를 1000으로 봅니다. 이 값을 그대로 제어 계산에 넣으면 오차 500이 계속 남은 것으로 보이고, 오차를 쌓아 가는 적분 제어라면 명령이 점점 커집니다.

### WKC는 맞는데 값이 틀린 세 경우

다음 셋은 모두 WKC 7이 나옵니다. WKC만 감시하는 프로그램은 하나도 잡지 못합니다. 첫 번째는 servo-b의 입력 FMMU가 4바이트 앞을 가리키는 경우입니다.

```bash
sudo ./lab.sh in-moved | sed -n '/^after/,$p'
```

```text
after: WKC 7 (expected 7)
  servo-a  position  2500  sample counter moves
  servo-b  position   250  sample counter stands still
  sensor   position   300  sample counter moves
slave    answers  AL status  AL code  port 0  port 1  input FMMU   input SM
servo-a  yes      0x08       0x0000   open    open    0x0c+4 on    0x1180+4
servo-b  yes      0x08       0x0000   open    open    0x0c+8 on    0x1180+8
sensor   yes      0x08       0x0000   open    closed  0x18+4 on    0x1180+4
```

servo-a의 위치가 2500으로 보입니다. servo-a가 쓴 칸을 뒤따라오는 servo-b가 덮어썼습니다. servo-b의 위치 자리에는 servo-b의 온도값 250이 들어왔습니다. 두 장치 모두 읽고 쓰는 데 성공했으므로 WKC는 정상입니다. 아래 표에서 servo-b의 `0x0c+8`이 servo-a의 `0x0c+4`와 겹치는 것이 유일한 단서입니다.

나머지 둘은 겉모습이 같습니다. 어느 쪽이든 servo-b의 위치가 2000에 멈추고 샘플 카운터도 서 있습니다.

| 실행 | 만든 고장 | 갈라 주는 곳 |
|---|---|---|
| `in-short` | servo-b의 입력 FMMU 길이가 6 | FMMU `0x10+6`과 SyncManager `0x1180+8`의 길이가 다름 |
| `mcu` | servo-b의 펌웨어가 멈춤 | 이 모델의 레지스터는 모두 정상. 샘플 카운터만 멈춤 |

`in-short`에서 값이 멈추는 것은 앞에서 본 버퍼 교환 조건 때문입니다. 마스터가 8바이트 버퍼를 6바이트까지만 읽으니 끝 주소에 닿지 못하고, 읽는 쪽 버퍼가 바뀌지 않습니다. 데이터시트의 조건을 코드로 옮긴 결과이며, 실제 ESC에서 재현한 것은 아닙니다.

`mcu`가 가장 찾기 어렵습니다. ESC는 펌웨어 없이도 프레임을 통과시키고 WKC를 올립니다. **WKC는 ESC의 메모리에 닿았다는 뜻이지 펌웨어가 살아 있다는 뜻이 아닙니다.** 그래서 process data에 샘플 카운터를 넣어 두는 것이 좋습니다. 카운터가 없으면 축이 정말 서 있는 것인지, 펌웨어가 죽은 것인지 값만 보고는 가릴 수 없습니다.

실제 ESC에는 단서가 하나 더 있습니다. 펌웨어가 일정 시간 PDI에 접근하지 않으면 PDI watchdog이 만료되고, DL(Data Link) Status `0x0110`의 비트 1이 0이 됩니다. Microchip의 ESC인 LAN9252는 기본 시간이 100 ms이고, 시간을 0으로 두면 이 감시가 꺼집니다([데이터시트](https://ww1.microchip.com/downloads/en/DeviceDoc/00001909A.pdf)). 펌웨어가 PDI에는 접근하면서 값만 갱신하지 않는 고장은 여기에도 나타나지 않으므로 샘플 카운터는 여전히 필요합니다.

### Op까지 올라가지 못할 때

servo-b의 EEPROM에는 입력이 8바이트라고 적혀 있는데 펌웨어는 6바이트를 기대하게 만들었습니다. 펌웨어를 고치고 EEPROM을 새로 굽지 않으면 생기는 어긋남입니다.

```bash
sudo ./lab.sh firmware
```

```text
3 slaves, process image 28 bytes, expected WKC 7
servo-a  AL status 0x04, code 0x0000: No error
servo-b  AL status 0x12, code 0x001e: Invalid input configuration
sensor   AL status 0x04, code 0x0000: No error
```

servo-b만 `0x12`, 즉 Pre-Op에서 오류로 멈췄고 코드가 이유를 말해 줍니다. "Op로 안 올라간다"는 증상만으로는 알 수 없던 내용입니다. 어느 코드를 언제 낼지는 슬레이브 펌웨어가 정합니다. 여기서는 길이가 다르면 `0x001E`를 내도록 짰고, 코드의 이름은 SOEM의 [`ethercatprint.c`](https://github.com/OpenEtherCATsociety/SOEM/blob/v1.4.0/soem/ethercatprint.c#L101-L125)가 붙였습니다.

### 두 번째 NIC로 고리를 닫으면

줄 끝 장치의 빈 포트를 마스터의 두 번째 NIC에 연결하면 끊긴 곳의 뒤쪽에도 반대편에서 닿을 수 있습니다. 이 구성을 cable redundancy라고 합니다. SOEM에서는 `ec_init()` 대신 `ec_init_redundant()`로 엽니다. 같은 케이블을 끊어 봅니다.

```bash
sudo ./lab.sh ring | sed -n '/^after/,$p'
```

```text
after: WKC 7 (expected 7)
  servo-a  position  1500  sample counter moves
  servo-b  position  2500  sample counter moves
  sensor   position   300  sample counter moves
slave    answers  AL status  AL code  port 0  port 1  input FMMU   input SM
servo-a  yes      0x08       0x0000   open    open    0x0c+4 on    0x1180+4
servo-b  yes      0x08       0x0000   open    closed  0x10+8 on    0x1180+8
sensor   yes      0x08       0x0000   closed  open    0x18+4 on    0x1180+4
```

세 대가 모두 살아 있고 WKC도 7입니다. SOEM은 양쪽 NIC에서 프레임이 각각 되돌아온 것을 보면, 앞쪽 절반이 채워진 프레임을 두 번째 NIC로 다시 보내 나머지 절반을 채웁니다([`nicdrv.c` 508~534행](https://github.com/OpenEtherCATsociety/SOEM/blob/v1.4.0/oshw/linux/nicdrv.c#L508-L534)).

운전은 계속되지만 경보도 울리지 않습니다. 한 군데 더 끊어지면 그 사이의 장치를 잃습니다. 이중화를 쓴다면 WKC 말고도 닫혀 있으면 안 되는 포트를 따로 감시해야 합니다. 위에서는 servo-b의 port 1과 sensor의 port 0이 닫혀 있어 끊긴 구간이 드러납니다.

이중화를 쓰기 전에 확인할 조건이 셋 있습니다. Beckhoff의 [cable redundancy 설명](https://infosys.beckhoff.com/content/1033/ethercatsystem/2474143371.html)과 SOEM의 코드에서 나온 것입니다.

- **장치 한 대의 고장**: 이 기능은 케이블 한 곳이 끊어져도 통신을 잇기 위한 것입니다. TwinCAT에서 장치 한 대가 꺼져도 나머지를 계속 쓰려면 영향을 받는 I/O를 별도 SyncUnit(따로 갱신하고 진단하는 데이터 묶음)으로 나누어 두어야 합니다. 여러 장치의 고장은 범위 밖입니다.
- **DC와 함께 쓰기**: 프레임이 거꾸로 들어오는 장치는 지연 계산이 달라집니다(Section I 9.1.2.1절). TwinCAT은 이 조합에 포트 멀티플라이어 CU2508을 요구합니다. 다른 마스터라면 두 기능을 함께 지원하는지 확인합니다.
- **끊어진 자리**: 첫 케이블이나 마지막 케이블이 끊기면 한쪽 NIC에는 프레임이 오지 않습니다. SOEM은 두 프레임이 모두 오거나 timeout이 될 때까지 기다리므로([`nicdrv.c` 490행](https://github.com/OpenEtherCATsociety/SOEM/blob/v1.4.0/oshw/linux/nicdrv.c#L490)), 주기마다 `ec_receive_processdata()`에 준 시간을 다 씁니다. 1 ms 주기라면 timeout을 그보다 짧게 잡고 시험합니다.

## 내 장비에서 짚어 가는 순서

앞의 실험과 레지스터 문서를 합쳐 확인 순서를 만들면 다음과 같습니다. 위에서부터 보면 범위가 넓은 고장이 먼저 걸러집니다. 단선, 매핑 오류, 펌웨어 정지, 상태 전이 실패, 이중화는 소프트웨어 모델에서 재현했고, 오류 카운터와 스위치, 장치 전원, 프로그램의 offset은 실험하지 않았습니다. 실물 장비로 확인한 표는 아닙니다.

| 보이는 증상 | 확인할 것 | 원인 |
|---|---|---|
| 프레임이 안 돌아옴(SOEM은 −1) | 마스터 NIC의 링크, 첫 케이블, 중간에 끼운 스위치 | 첫 장치에 닿지 못함. 또는 돌아오는 길에 깨지거나 마스터의 timeout보다 늦음 |
| Op로 못 올라감 | AL Status `0x0130`의 비트 4, AL Status Code `0x0134` | 코드가 가리키는 설정. 길이 오류면 EEPROM과 펌웨어의 데이터 크기 비교 |
| WKC가 모자라고 응답 없는 장치가 있음 | 마지막으로 응답한 장치의 DL Status `0x0110`: 닫힌 포트 | 그 포트 뒤의 케이블이나 다음 장치의 전원 |
| WKC가 모자라는데 모두 응답함 | 장치별 AL Status, FMMU `0x0600`~, SyncManager `0x0800`~ | Init이나 Pre-Op로 내려간 장치, 꺼지거나 틀린 매핑 |
| 가끔 프레임이 안 돌아오거나 WKC가 모자람 | 포트별 오류 카운터 `0x0300`~`0x0307` | 값이 늘어나는 포트에 연결된 케이블이나 커넥터. 모두 0이면 마스터의 timeout과 주기 지연 |
| WKC는 맞는데 값이 엉뚱함 | 프로그램의 offset과 자료형, 그다음 장치별 FMMU의 논리 시작 주소와 길이 | 옆 칸을 읽거나 칸이 겹침 |
| WKC는 맞는데 값이 안 변함 | FMMU와 SyncManager의 길이, DL Status의 비트 1, 샘플 카운터 | 길이가 다르면 매핑, 비트 1이 0이면 펌웨어 정지. 둘 다 정상이면 펌웨어가 값을 갱신하지 않음 |
| WKC도 맞고 입력도 움직이는데 명령만 안 먹음 | 장치별 AL Status `0x0130`과 AL Status Code | Safe-Op로 내려온 장치. 입력은 갱신되지만 출력은 적용하지 않음 |
| 이중화인데 증상이 없음 | 닫혀 있으면 안 되는 포트 | 이미 한 곳이 끊어짐 |

길이 비교는 SyncManager 하나에 FMMU 하나를 쓸 때의 기준입니다. FMMU 하나가 이어진 SyncManager 여럿을 덮는 배치에서는 정상이어도 길이가 다릅니다.

WKC가 맞는데 값이 엉뚱하면 프로그램의 offset부터 봅니다. 장비를 건드리지 않고 확인할 수 있기 때문입니다. 이 배치에서 입력은 `0x0C`부터인데 포인터를 `0x00`에 두면, 통신은 완벽한데 자기가 보낸 출력을 센서값으로 읽게 됩니다.

레지스터는 주기 통신과 별개로 읽습니다. 이때 쓰는 명령이 FPRD(Configured Address Physical Read)입니다. 논리 주소 대신, 마스터가 시작할 때 장치마다 매긴 번호로 한 대를 골라 읽습니다. SOEM에서는 `master.c`의 `ask_each()`처럼 `ec_FPRD()`를 부릅니다.

IgH EtherCAT Master를 쓴다면 명령줄에서 읽을 수 있습니다. 아래 명령은 IgH 1.6.9의 소스에서 형식만 확인했고, 이 글의 실험에서는 실행하지 않았습니다. 처음 세 줄은 두 번째 슬레이브(번호는 0부터)의 상태와 코드, 포트 상태를 읽고, 마지막 줄은 모든 장치의 오류 카운터를 표로 보여 줍니다. 닫힌 포트의 칸은 비어 있으므로, 빈칸을 오류 0으로 읽지 않습니다.

```bash
ethercat reg_read -p 1 -t uint16 0x0130
ethercat reg_read -p 1 -t uint16 0x0134
ethercat reg_read -p 1 -t uint16 0x0110
ethercat crc
```

DL Status `0x0110`에서 port 0은 비트 8, port 1은 비트 10이 1이면 닫힌 것입니다. 비트 4와 5는 각 포트의 링크입니다([IgH 1.6.9 `fsm_slave_scan.c`](https://gitlab.com/etherlab.org/ethercat/-/blob/1.6.9/master/fsm_slave_scan.c#L519-L527)). 줄 끝 장치의 뒤쪽 포트는 닫혀 있는 것이 정상이므로, 설치 직후 정상 상태의 값을 적어 두고 그것과 비교합니다.

## 전체 코드로 재현하기

root 권한이 있는 Linux가 필요합니다. 처음 한 번 도구를 설치하고 SOEM을 빌드합니다. `-Wno-error=stringop-truncation`이 필요한 이유는 [Ch 5의 빌드 절](/blog/embedded/protocols/industrial-ethernet/chapter05-ethercat-master)에 있습니다. CMake 4라면 `-DCMAKE_POLICY_VERSION_MINIMUM=3.5`도 더합니다.

```bash
sudo apt-get install -y gcc libc6-dev make cmake git ca-certificates iproute2
git clone --branch v1.4.0 --depth 1 https://github.com/OpenEtherCATsociety/SOEM.git
cmake -S SOEM -B soem-build -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_C_FLAGS="-Wno-error=stringop-truncation"
cmake --build soem-build --target soem
```

> ⚠️ `master`는 슬레이브를 Op로 올리고 출력에 값을 씁니다. 실제 드라이브가 연결된 NIC 이름을 주면 축이 움직일 수 있으므로, `lab.sh`가 만드는 `m0`과 `m1`에만 실행합니다. `lab.sh`는 시작할 때 `m0`, `s1b`, `s2b`, `s3b`라는 인터페이스가 있으면 지웁니다.

아래 세 파일을 같은 폴더에 저장하고 빌드합니다. 실험은 `ok`, `frame`, `cable-m`, `cable-12`, `cable-23`, `in-off`, `in-short`, `in-moved`, `mcu`, `firmware`, `ring` 가운데 하나를 골라 실행합니다.

```bash
gcc -O2 -Wall -Wextra -o slave slave.c
gcc -O2 -Wall -Wextra -I SOEM/soem -I SOEM/osal -I SOEM/osal/linux -I SOEM/oshw/linux \
  -o master master.c soem-build/libsoem.a -lpthread
chmod +x lab.sh
sudo ./lab.sh ok
```

정상일 때의 전체 출력은 다음과 같습니다. 컴퓨터가 바쁘면 응답이 SOEM의 timeout보다 늦어 결과가 달라질 수 있습니다. 그때는 다시 실행합니다.

```text
3 slaves, process image 28 bytes, expected WKC 7
before: WKC 7 (expected 7)
  servo-a  position  1000  sample counter moves
  servo-b  position  2000  sample counter moves
  sensor   position   300  sample counter moves
slave    answers  AL status  AL code  port 0  port 1  input FMMU   input SM
servo-a  yes      0x08       0x0000   open    open    0x0c+4 on    0x1180+4
servo-b  yes      0x08       0x0000   open    open    0x10+8 on    0x1180+8
sensor   yes      0x08       0x0000   open    closed  0x18+4 on    0x1180+4
```

<details>
<summary>slave.c: 소프트웨어 슬레이브 한 대</summary>

```c title="slave.c"
/* slave.c - software model of one EtherCAT slave: ports, FMMU, SyncManager, states.
   usage: slave NUMBER PORT0 PORT1|- OUT_BYTES IN_BYTES FIRMWARE_IN_BYTES NAME
   SIGUSR1 stops the firmware, SIGUSR2 prints the next LRW frame. */
#define _GNU_SOURCE
#include <arpa/inet.h>
#include <net/if.h>
#include <netpacket/packet.h>
#include <poll.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <time.h>
#include <unistd.h>

enum { STATION = 0x10, DLSTAT = 0x110, ALCTL = 0x120, ALSTAT = 0x130, ALCODE = 0x134,
       EEPCTL = 0x502, EEPADR = 0x504, EEPDAT = 0x508, FMMU = 0x600, SM = 0x800,
       INIT = 1, PREOP = 2, SAFEOP = 4, OP = 8, ERR = 0x10, NFMMU = 3, NSM = 4 };

static uint8_t mem[0x2000];             /* 0x0000 registers, 0x1000 process RAM */
static uint8_t sii[256];                /* EEPROM image */
static const char *port[2];
static int sock[2] = { -1, -1 };
static int out_len, in_len, fw_in_len;
static volatile sig_atomic_t stalled, trace;

static uint16_t get16(const uint8_t *p) { return (uint16_t)(p[0] | p[1] << 8); }
static uint32_t get32(const uint8_t *p) { return get16(p) | (uint32_t)get16(p + 2) << 16; }
static void put16(uint8_t *p, unsigned v) { p[0] = (uint8_t)v; p[1] = (uint8_t)(v >> 8); }

/* ---- SyncManager, three-buffer mode ---- */
static struct sm { int wr, last, rd, fresh, rd_open, wr_open; } sms[NSM];

static uint8_t *sm_reg(int i) { return mem + SM + 8 * i; }
static int sm_find(unsigned addr)
{
    for (int i = 0; i < NSM; i++) {
        unsigned s = get16(sm_reg(i)), n = get16(sm_reg(i) + 2);
        if ((sm_reg(i)[6] & 1) && addr >= s && addr < s + n) return i;
    }
    return -1;
}

/* One access to a buffer. It must begin at the first byte; the last byte swaps buffers. */
static int sm_access(int i, unsigned addr, uint8_t *p, unsigned n, int write)
{
    struct sm *b = &sms[i];
    unsigned s = get16(sm_reg(i)), len = get16(sm_reg(i) + 2), off = addr - s;
    int *open = write ? &b->wr_open : &b->rd_open;
    if (s + 3 * len > sizeof mem) return 0;                     /* three buffers must fit */
    if (off == 0 && !*open) {
        if (!write && b->fresh) { int t = b->rd; b->rd = b->last; b->last = t; b->fresh = 0; }
        *open = 1;
    }
    if (!*open || off + n > len) return 0;
    uint8_t *q = mem + s + (unsigned)(write ? b->wr : b->rd) * len + off;
    if (write) memcpy(q, p, n); else memcpy(p, q, n);
    if (off + n == len) {
        if (write) { int t = b->wr; b->wr = b->last; b->last = t; b->fresh = 1; }
        *open = 0;
    }
    return 1;
}

/* ---- access from the EtherCAT side ---- */
static void write_hook(unsigned addr, unsigned n)
{
    if (addr <= EEPCTL && addr + n > EEPCTL + 1) {              /* EEPROM command */
        unsigned a = get16(mem + EEPADR) * 2u;
        if ((get16(mem + EEPCTL) & 0x0700) == 0x0100)
            for (unsigned k = 0; k < 4; k++)
                mem[EEPDAT + k] = a + k < sizeof sii ? sii[a + k] : 0xff;
        put16(mem + EEPCTL, 0);                                 /* done, no error */
    }
    for (int i = 0; i < NSM; i++)
        if (addr < SM + 8u * i + 8 && addr + n > SM + 8u * i)
            sms[i] = (struct sm){ 0, 1, 2, 0, 0, 0 };
}

static int ecat_read(unsigned addr, uint8_t *p, unsigned n)
{
    int i = sm_find(addr);
    if (i >= 0) return !(sm_reg(i)[4] & 4) && sm_access(i, addr, p, n, 0);
    if (addr + n > sizeof mem) return 0;
    memcpy(p, mem + addr, n);
    return 1;
}

static int ecat_write(unsigned addr, uint8_t *p, unsigned n)
{
    int i = sm_find(addr);
    if (i >= 0) return (sm_reg(i)[4] & 4) && sm_access(i, addr, p, n, 1);
    if (addr + n > sizeof mem) return 0;
    if (addr >= ALSTAT && addr < ALCODE + 2) return 0;          /* read only */
    memcpy(mem + addr, p, n);
    write_hook(addr, n);
    return 1;
}

/* Logical access: every active FMMU of this direction copies its own slice. */
static int logical(uint32_t la, uint8_t *data, unsigned n, int write)
{
    int ok = 0;
    for (int i = 0; i < NFMMU; i++) {
        const uint8_t *f = mem + FMMU + 16 * i;                 /* whole bytes only */
        if (!(f[12] & 1) || !(f[11] & (write ? 2 : 1))) continue;
        uint32_t fs = get32(f), fe = fs + get16(f + 4);
        uint32_t s = la > fs ? la : fs, e = la + n < fe ? la + n : fe;
        if (s >= e) continue;
        for (; s < e; s++) {                                    /* one good byte is enough */
            unsigned pa = get16(f + 8) + (s - fs);
            ok |= write ? ecat_write(pa, data + (s - la), 1) : ecat_read(pa, data + (s - la), 1);
        }
    }
    return ok;
}

/* ---- the processing unit: change the datagrams while the frame passes ---- */
static int carrier(int p)
{
    char path[64], c = '0';
    if (sock[p] < 0) return 0;
    snprintf(path, sizeof path, "/sys/class/net/%s/carrier", port[p]);
    FILE *f = fopen(path, "r");
    if (f) { if (fread(&c, 1, 1, f) != 1) c = '0'; fclose(f); }
    return c == '1';
}

static void show(const char *tag, const uint8_t *d, unsigned n, unsigned wkc)
{
    printf("slave %d %s WKC %u ", get16(mem + STATION) - 0x1000, tag, wkc);
    for (unsigned k = 0; k < n; k++) printf("%s%02x", k % 4 ? "" : " ", d[k]);
    printf("\n");
    fflush(stdout);
}

static void process(uint8_t *f, int len)
{
    int off = 16, more = 1;
    f[6] |= 2;                                                  /* SOURCE_MAC[1] */
    put16(mem + DLSTAT, (carrier(0) ? 0x0210 : 0x0100) | (carrier(1) ? 0x0820 : 0x0400));
    while (more && off + 12 <= len) {
        uint8_t *d = f + off, *data = d + 10;
        unsigned cmd = d[0], adp = get16(d + 2), ado = get16(d + 4), l = get16(d + 6);
        unsigned n = l & 0x7ff, add = 0;
        more = l >> 15;
        if (off + 12 + (int)n > len) break;
        uint8_t *w = data + n;
        int t = trace && cmd == 12, mine = 0;
        if (t) show("in ", data, n, get16(w));
        if (cmd >= 1 && cmd <= 3) { mine = adp == 0; put16(d + 2, adp + 1); }
        if (cmd >= 4 && cmd <= 6) mine = adp == get16(mem + STATION);
        if (cmd >= 7 && cmd <= 9) { mine = 1; put16(d + 2, adp + 1); }
        if (mine) {
            uint8_t old[1600], in[1600];
            int kind = (int)(cmd - 1) % 3;                      /* 0 read, 1 write, 2 both */
            memcpy(old, data, n);
            if (kind != 1 && ecat_read(ado, in, n)) {
                for (unsigned k = 0; k < n; k++)
                    data[k] = cmd >= 7 ? data[k] | in[k] : in[k];
                add += 1;
            }
            if (kind != 0 && ecat_write(ado, old, n)) add += kind == 2 ? 2 : 1;
        }
        if (cmd == 11 && logical(get32(d + 2), data, n, 1)) add = 1;
        if (cmd == 10 && logical(get32(d + 2), data, n, 0)) add = 1;
        if (cmd == 12) {
            uint8_t old[1600];
            memcpy(old, data, n);
            if (logical(get32(d + 2), data, n, 0)) add += 1;
            if (logical(get32(d + 2), old, n, 1)) add += 2;
        }
        put16(w, get16(w) + add);
        if (t) { show("out", data, n, get16(w)); trace = 0; }
        off += 12 + (int)n;
    }
}

/* 0 -> processing unit -> 1, and 1 -> 0. A closed port hands the frame to the next one. */
static void forward(int from, uint8_t *f, int len)
{
    int to = 1 - from;
    if (from == 0 || !carrier(0)) process(f, len);
    if (!carrier(to)) to = from;
    if (send(sock[to], f, (size_t)len, 0) < 0) { /* link just went down: the frame is lost */ }
}

/* ---- slave firmware: the MCU side, runs every 1 ms ---- */
static void firmware(void)
{
    static uint16_t sample, target;
    unsigned req = mem[ALCTL] & 0x0f, now = mem[ALSTAT] & 0x0f, code = 0;
    if ((mem[ALCTL] & ERR) && (mem[ALSTAT] & ERR)) mem[ALSTAT] = (uint8_t)now;   /* acknowledge */
    if (req != now && !(mem[ALSTAT] & ERR)) {
        if (req == SAFEOP && now == PREOP) {
            if (get16(sm_reg(2) + 2) != out_len) code = 0x1d;
            if (get16(sm_reg(3) + 2) != fw_in_len) code = 0x1e;
        } else if (req > now && req != now * 2) code = 0x11;
        mem[ALSTAT] = (uint8_t)(code ? now | ERR : req);
        put16(mem + ALCODE, code);
        mem[ALCTL] = (uint8_t)(code ? now : req);
        now = mem[ALSTAT] & 0x0f;
    }
    if (now == OP && out_len) {
        uint8_t o[8];
        if (sm_access(2, get16(sm_reg(2)), o, (unsigned)out_len, 0)) target = get16(o);
    }
    if (now >= SAFEOP) {                /* position, sample counter, temperature */
        uint8_t in[8] = { 0 };
        put16(in, out_len ? target : 300);
        put16(in + 2, ++sample);
        put16(in + 4, 250);
        sm_access(3, get16(sm_reg(3)), in, (unsigned)in_len, 1);
    }
}

/* ---- EEPROM: identity, name, SyncManagers and PDO sizes ---- */
static uint8_t *cat(uint8_t *p, unsigned type, const void *body, unsigned n)
{
    put16(p, type);
    put16(p + 2, (n + 1) / 2);
    memcpy(p + 4, body, n);
    return p + 4 + (n + 1) / 2 * 2;
}

static void make_sii(int number, const char *name)
{
    uint8_t *p = sii + 0x80, s[34] = { 1 }, sm[32] = { 0 }, pdo[16] = { 0 };
    put16(sii + 0x14, 0x1000 + (unsigned)number);               /* product code */
    s[1] = (uint8_t)strlen(name);
    memcpy(s + 2, name, s[1]);
    p = cat(p, 10, s, 2u + s[1]);
    if (out_len) { put16(sm + 16, 0x1100); put16(sm + 18, (unsigned)out_len); sm[20] = 0x24; sm[22] = 1; }
    put16(sm + 24, 0x1180); put16(sm + 26, (unsigned)in_len); sm[28] = 0x20; sm[30] = 1;
    p = cat(p, 41, sm, 32);
    put16(pdo, 0x1a00); pdo[2] = 1; pdo[3] = 3; pdo[13] = (uint8_t)(in_len * 8);
    p = cat(p, 50, pdo, 16);
    put16(pdo, 0x1600); pdo[3] = 2; pdo[13] = (uint8_t)(out_len * 8);
    if (out_len) p = cat(p, 51, pdo, 16);
    put16(p, 0xffff);
}

static int open_port(const char *name)
{
    struct sockaddr_ll a = { .sll_family = AF_PACKET, .sll_protocol = htons(0x88a4),
                             .sll_ifindex = (int)if_nametoindex(name) };
    int s = socket(AF_PACKET, SOCK_RAW, htons(0x88a4));
    if (s < 0 || !a.sll_ifindex || bind(s, (struct sockaddr *)&a, sizeof a)) { perror(name); exit(1); }
    return s;
}

static void on_signal(int s) { if (s == SIGUSR1) stalled = !stalled; else trace = 1; }

int main(int argc, char **argv)
{
    if (argc != 8) { fprintf(stderr, "see the usage line at the top\n"); return 2; }
    port[0] = argv[2]; port[1] = argv[3];
    out_len = atoi(argv[4]); in_len = atoi(argv[5]); fw_in_len = atoi(argv[6]);
    sock[0] = open_port(port[0]);
    if (strcmp(port[1], "-")) sock[1] = open_port(port[1]);
    mem[0] = 0x11; mem[ALSTAT] = mem[ALCTL] = INIT;
    make_sii(atoi(argv[1]), argv[7]);
    signal(SIGUSR1, on_signal); signal(SIGUSR2, on_signal);
    struct timespec next;
    clock_gettime(CLOCK_MONOTONIC, &next);
    for (;;) {
        struct pollfd pf[2] = { { sock[0], POLLIN, 0 }, { sock[1], POLLIN, 0 } };
        struct timespec now;
        clock_gettime(CLOCK_MONOTONIC, &now);
        long wait = (next.tv_sec - now.tv_sec) * 1000000000L + next.tv_nsec - now.tv_nsec;
        if (wait <= 0) {
            if (!stalled) firmware();
            next = now; next.tv_nsec += 1000000;
            if (next.tv_nsec >= 1000000000) { next.tv_sec++; next.tv_nsec -= 1000000000; }
            wait = 1000000;
        }
        struct timespec w = { 0, wait };
        if (ppoll(pf, 2, &w, NULL) <= 0) continue;
        for (int p = 0; p < 2; p++) {
            uint8_t f[1600];
            if (!(pf[p].revents & (POLLIN | POLLERR))) continue;
            ssize_t n = recv(sock[p], f, sizeof f, MSG_DONTWAIT);
            if (n >= 28) forward(p, f, (int)n);
        }
    }
}
```

</details>

<details>
<summary>master.c: SOEM으로 주고받고 고장을 넣는 마스터</summary>

```c title="master.c"
/* master.c - exchange process data with SOEM, inject one fault, and show what is left to see.
   usage: master NIC[,NIC2] FAULT   (FAULT: none, in-off, in-short, in-moved or a shell command) */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include "ethercat.h"

static uint8 image[4096];
static int expected;

static uint16 u16(const uint8 *p) { return (uint16)(p[0] | p[1] << 8); }

/* Run 200 cycles with new targets. Returns the last WKC. */
static int run(uint16 a, uint16 b, uint16 *mid)
{
    int wkc = 0;
    struct timespec t = { 0, 2000000 };
    for (int c = 0; c < 200; c++) {
        memcpy(ec_slave[1].outputs, &a, 2);
        memcpy(ec_slave[2].outputs, &b, 2);
        ec_send_processdata();
        wkc = ec_receive_processdata(20000);
        if (c == 100)
            for (int s = 1; s <= ec_slavecount; s++) mid[s] = u16(ec_slave[s].inputs + 2);
        nanosleep(&t, NULL);
    }
    return wkc;
}

static void show(const char *when, int wkc, const uint16 *mid)
{
    printf("%s: WKC %d (expected %d)\n", when, wkc, expected);
    for (int s = 1; s <= ec_slavecount; s++)
        printf("  %-8s position %5u  sample counter %s\n", ec_slave[s].name, u16(ec_slave[s].inputs),
               u16(ec_slave[s].inputs + 2) != mid[s] ? "moves" : "stands still");
}

/* Ask each slave by its station address. This works on real slaves as well. */
static void ask_each(void)
{
    printf("slave    answers  AL status  AL code  port 0  port 1  input FMMU   input SM\n");
    for (int s = 1; s <= ec_slavecount; s++) {
        uint16 a = ec_slave[s].configadr, dl = 0, sm[2] = { 0 };
        struct { uint16 state, rsvd, code; } al = { 0, 0, 0 };
        ec_fmmut f;
        int k = ec_slave[s].Obits ? 1 : 0;
        memset(&f, 0, sizeof f);
        int ok = ec_FPRD(a, ECT_REG_ALSTAT, sizeof al, &al, EC_TIMEOUTRET3);
        if (ok != 1) { printf("%-8s no\n", ec_slave[s].name); continue; }
        ec_FPRD(a, ECT_REG_DLSTAT, sizeof dl, &dl, EC_TIMEOUTRET3);
        ec_FPRD(a, (uint16)(ECT_REG_FMMU0 + 16 * k), sizeof f, &f, EC_TIMEOUTRET3);
        ec_FPRD(a, ECT_REG_SM3, sizeof sm, sm, EC_TIMEOUTRET3);
        printf("%-8s yes      0x%02x       0x%04x   %-6s  %-6s  0x%02x+%d %-3s   0x%04x+%d\n",
               ec_slave[s].name, al.state, al.code, dl & 0x0100 ? "closed" : "open",
               dl & 0x0400 ? "closed" : "open", f.LogStart, f.LogLength,
               f.FMMUactive ? "on" : "off", sm[0], sm[1]);
    }
}

/* Change the input FMMU of one slave behind SOEM's back. */
static void break_fmmu(int s, int active, int length, int start)
{
    ec_fmmut f = ec_slave[s].FMMU[1];
    f.FMMUactive = (uint8)active;
    f.LogLength = (uint16)(f.LogLength + length);
    f.LogStart += (uint32)start;
    ec_FPWR(ec_slave[s].configadr, ECT_REG_FMMU1, sizeof f, &f, EC_TIMEOUTRET3);
}

int main(int argc, char **argv)
{
    char nic[64], *nic2;
    uint16 mid[EC_MAXSLAVE] = { 0 };
    if (argc != 3) { fprintf(stderr, "usage: master NIC[,NIC2] FAULT\n"); return 2; }
    snprintf(nic, sizeof nic, "%s", argv[1]);
    if ((nic2 = strchr(nic, ','))) *nic2++ = 0;
    if (!(nic2 ? ec_init_redundant(nic, nic2) : ec_init(nic))) { perror("ec_init"); return 1; }
    if (ec_config_init(FALSE) <= 0) { puts("no slaves"); return 1; }
    int size = ec_config_map(image);
    if (ec_slavecount < 2 || !ec_slave[1].outputs || !ec_slave[2].outputs) {
        puts("the first two slaves must have outputs");
        return 1;
    }
    expected = ec_group[0].outputsWKC * 2 + ec_group[0].inputsWKC;
    printf("%d slaves, process image %d bytes, expected WKC %d\n", ec_slavecount, size, expected);
    ec_statecheck(0, EC_STATE_SAFE_OP, EC_TIMEOUTSTATE);
    ec_readstate();
    if (ec_slave[0].state != EC_STATE_SAFE_OP) {
        for (int s = 1; s <= ec_slavecount; s++)
            printf("%-8s AL status 0x%02x, code 0x%04x: %s\n", ec_slave[s].name, ec_slave[s].state,
                   ec_slave[s].ALstatuscode, ec_ALstatuscode2string(ec_slave[s].ALstatuscode));
        return 1;
    }
    ec_send_processdata();
    ec_receive_processdata(20000);
    ec_slave[0].state = EC_STATE_OPERATIONAL;
    ec_writestate(0);
    int state = 0;
    for (int i = 0; i < 100 && state != EC_STATE_OPERATIONAL; i++) {
        ec_send_processdata();
        ec_receive_processdata(20000);
        state = ec_statecheck(0, EC_STATE_OPERATIONAL, 5000);
    }
    if (state != EC_STATE_OPERATIONAL) { puts("not all slaves reached Op"); ask_each(); return 1; }

    int wkc = run(1000, 2000, mid);
    show("before", wkc, mid);
    const char *f = argv[2];
    if (!strcmp(f, "in-off")) break_fmmu(1, 0, 0, 0);
    else if (!strcmp(f, "in-short")) break_fmmu(2, 1, -2, 0);
    else if (!strcmp(f, "in-moved")) break_fmmu(2, 1, 0, -4);
    else if (strcmp(f, "none") && system(f)) return 1;
    if (strcmp(f, "none")) {
        wkc = run(1500, 2500, mid);
        show("after", wkc, mid);
    }
    ask_each();
    ec_close();
    return 0;
}
```

</details>

<details>
<summary>lab.sh: 배선과 실행</summary>

```bash title="lab.sh"
#!/bin/bash
# lab.sh CASE - build a chain of three software slaves on veth pairs and run one case
set -e
cd "$(dirname "$0")"
unplug() { for i in m0 s1b s2b s3b; do ip link del $i 2>/dev/null || true; done; }
trap 'kill $(jobs -p) 2>/dev/null || true; unplug' EXIT
unplug
# each veth pair is one cable: m0=s1a, s1b=s2a, s2b=s3a, s3b=m1
ip link add m0 type veth peer name s1a
ip link add s1b type veth peer name s2a
ip link add s2b type veth peer name s3a
ip link add s3b type veth peer name m1
for i in m0 s1a s1b s2a s2b s3a s3b m1; do ip link set $i up; done
fw=8 last=- nic=m0
[ "$1" = firmware ] && fw=6                 # servo-b firmware expects 6 bytes, EEPROM says 8
[ "$1" = ring ] && last=s3b nic=m0,m1       # second NIC closes the ring
./slave 1 s1a s1b   4 4 4   servo-a & p1=$!
./slave 2 s2a s2b   8 8 $fw servo-b & p2=$!
./slave 3 s3a $last 0 4 4   sensor  & p3=$!
sleep 0.5
case $1 in
  ok|firmware)   fault=none ;;
  frame)         fault="kill -USR2 $p1 $p2 $p3" ;;
  cable-m)       fault='ip link set s1a down' ;;
  cable-12)      fault='ip link set s1b down' ;;
  cable-23|ring) fault='ip link set s2b down' ;;
  mcu)           fault="kill -USR1 $p2" ;;
  in-off|in-short|in-moved) fault=$1 ;;
  *)             echo "unknown case: $1"; exit 2 ;;
esac
./master $nic "$fault"
```

</details>

## 정리

- 한 대씩 묻는 방식은 장치마다 최소 크기의 프레임을 씁니다. EtherCAT은 그 비용을 프레임 하나로 모으고, 장치마다 수백 ns의 통과 지연만 더합니다.
- 입력을 쓰기 전에 WKC를 봅니다. 모자란 주기의 입력에는 지난 값이나 0이 섞여 있고, 값의 모양만으로는 구분되지 않습니다.
- WKC가 모자라면 장치마다 따로 물어 단선과 설정 오류를 가릅니다. WKC가 맞아도 칸이 겹치거나 펌웨어가 멈출 수 있으니 샘플 카운터를 데이터에 넣어 둡니다.
- 정상일 때의 포트 상태, FMMU, SyncManager 값을 기록해 두면 고장 났을 때 비교할 기준이 생깁니다.

다음 편은 **Ch 4: EtherCAT 프레임 구조 분석**입니다. 여기서는 데이터 칸만 그린 datagram을 바이트 단위로 열어, 명령과 주소, WKC가 프레임의 어디에 있는지 봅니다.

## 근거 자료

- [Beckhoff ESC 데이터시트 Section I: Technology v2.3](https://download.beckhoff.com/download/document/io/ethercat-development-products/ethercat_esc_datasheet_sec1_technology_2i3.pdf)(포트와 처리 순서 3장, FMMU 7장, SyncManager 8장, DC 9장, 상태 머신 10장)
- [Beckhoff ET1100 Section III: Hardware Description v2.1](https://download.beckhoff.com/download/document/io/ethercat-development-products/ethercat_et1100_datasheet_v2i1.pdf)(Table 91의 통과 지연)
- [Beckhoff InfoSys: FMMU와 SyncManager](https://infosys.beckhoff.com/content/1033/tc3_io_intro/4981170059.html)(버퍼 셋의 역할과 주소, mailbox의 잠금), [WKC 진단 정보](https://infosys.beckhoff.com/content/1033/tcsystemmanager/1089009035.html)
- [Microchip LAN9252 데이터시트](https://ww1.microchip.com/downloads/en/DeviceDoc/00001909A.pdf) DS00001909A(DL Status의 비트, PDI watchdog의 시간)
- [SOEM v1.4.0](https://github.com/OpenEtherCATsociety/SOEM/tree/v1.4.0)(슬레이브 탐색과 매핑, process data 송수신, 이중화)
- [IgH EtherCAT Master 1.6.9 `CommandCrc.cpp`](https://gitlab.com/etherlab.org/ethercat/-/blob/1.6.9/tool/CommandCrc.cpp)(오류 카운터 `0x0300`~`0x030B`의 배치)
- Linux man-pages: [packet(7)](https://man7.org/linux/man-pages/man7/packet.7.html)(raw socket이 이더넷 헤더까지 그대로 주고받는 조건)

EtherCAT 규격은 IEC 61158 Type 12로 표준화되어 있고, 상세 규격인 ETG.1000 시리즈는 ETG(EtherCAT Technology Group)가 배포합니다. SOEM 같은 공개 마스터로 통신이 된다고 해서 만든 슬레이브가 적합성 시험을 통과한 것은 아닙니다.

## 관련 항목

- [Ch 2: 산업용 통신 실시간 요구사항](/blog/embedded/protocols/industrial-ethernet/chapter02-realtime-requirements) — 주기와 jitter를 정의하고, DC가 시계를 맞추는 순서를 봅니다.
- [Ch 4: EtherCAT 프레임 구조 분석](/blog/embedded/protocols/industrial-ethernet/chapter04-ethercat-frame) — LRW와 WKC를 바이트로 읽는 방법을 봅니다.
- [Ch 5: EtherCAT Master 구현](/blog/embedded/protocols/industrial-ethernet/chapter05-ethercat-master) — SOEM과 IgH로 실제 마스터를 만들 때의 초기화와 주기 스레드를 봅니다.
- [Ch 11: 리눅스 실시간 산업 통신](/blog/embedded/protocols/industrial-ethernet/chapter11-linux-realtime) — 프레임을 1 ms마다 제때 내보내는 호스트 쪽 조건을 봅니다.
- [Ch 12: 산업용 이더넷 프로토콜 비교](/blog/embedded/protocols/industrial-ethernet/chapter12-comparison) — PROFINET, POWERLINK와 견주어 고를 때의 기준을 봅니다.
