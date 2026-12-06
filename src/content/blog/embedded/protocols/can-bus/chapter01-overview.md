---
title: "Ch 1: CAN 통신의 계층 — CAN CC·FD·XL과 상위 프로토콜"
slug: "embedded/protocols/can-bus/chapter01-overview"
date: 2026-05-16T01:00:00
updated: 2026-12-07T09:00:00+09:00
description: "CAN의 내용 기반 식별과 중재를 출발점으로 데이터 링크·물리 계층·응용 프로토콜을 구분하고, 12편의 실습 범위를 정합니다."
series: "CAN Bus 심화"
seriesOrder: 1
tags: [can, can-bus, automotive, bosch, iso-11898]
draft: true
topics: ["embedded", "embedded/protocols"]
---

## 한 줄 요약

> **CAN은 공유 버스에서 메시지를 중재하고 오류를 검출하는 통신 체계입니다. ID의 의미와 데이터 해석은 상위 프로토콜 또는 시스템 설계가 정합니다.**

여러 제어기가 같은 센서값을 써야 할 때, 제어기마다 별도 신호선을 연결하면 배선과 변경 비용이 커집니다. CAN에서는 한 송신자가 프레임을 보내고 여러 노드가 받아볼 수 있습니다. 방송 채널의 번호처럼 ID가 메시지를 구별하지만, 기본 CAN ID가 곧 송신 노드 주소인 것은 아닙니다.

[CiA의 역사 자료](https://www.can-cia.org/can-knowledge/history-of-can-technology)에 따르면 Bosch는 1986년 SAE 행사에서 CAN을 소개했습니다. 이를 1991년 CAN Specification 2.0의 발표와 혼동하지 않습니다. 이 시리즈에서는 전통적인 CAN을 **CAN CC(Classic CAN)**로 부르고, 기존 문서의 CAN 2.0 표기도 함께 사용합니다.

## 컨트롤러·트랜시버·버스의 역할

같은 CAN 핀이 있다고 보드 두 개가 곧 통신하는 것은 아닙니다. 프레임을 만드는 회로, 전기 신호를 만드는 회로, 신호가 지나는 배선을 나누어 봐야 합니다. 편지를 작성하는 사람과 우편 운송 수단, 도로의 역할이 다른 것과 같습니다.

![두 끝에 종단을 두고 여러 노드를 연결하는 고속 CAN 버스의 기본 배선](/images/blog/can-bus/diagrams/ch01-can-topology.svg)

| 계층·구성 | 담당하는 일 | 확인할 자료 |
|---|---|---|
| 애플리케이션·상위 프로토콜 | ID 할당, 데이터 단위, 명령·상태와 timeout | 시스템 명세, CANopen·J1939, DBC |
| CAN 컨트롤러 | 중재, 프레임, CRC, ACK, 오류 상태 | MCU reference manual, ISO 11898-1 |
| 트랜시버 | TXD/RXD와 CAN_H/CAN_L 사이 변환 | 정확한 부품·suffix의 데이터시트 |
| 배선 | 전파·반사·종단·분기선·접지 경로 | 네트워크와 보드 설계 |

[CiA의 CAN CC 설명](https://www.can-cia.org/can-knowledge/can-cc)은 CAN ID가 내용과 접근 우선순위를 나타낸다고 설명합니다. 고속 CAN 물리 계층은 ISO 11898-2의 대상이고, 저전력·선택적 wake-up 기능도 판에 따라 이 표준에 통합되어 있습니다. 오래된 -5·-6 번호를 현재 부품의 독립 표준 목록처럼 나열하기보다, 해당 부품이 준수한다고 밝힌 판을 확인합니다.

## 세 세대에서 바뀐 것

큰 데이터 상자를 실을 수 있게 되었다고 모든 배송이 빨라지는 것은 아닙니다. CAN FD와 CAN XL은 데이터 길이와 전송 방식을 확장하지만, 링크 속도·프레임 구성·경쟁 트래픽이 전체 처리량을 결정합니다.

| 구분 | 데이터 필드 | 핵심 변화 | 별도로 확인할 조건 |
|---|---|---|---|
| CAN CC | 0~8 B | 11/29 bit ID, 단일 bit rate | bit timing·topology·transceiver |
| CAN FD | 최대 64 B, 길이 코드가 불연속 | 선택적인 bit-rate switching, CRC 강화 | nominal/data timing, ISO/non-ISO, FD 지원 |
| CAN XL | 1~2048 B | priority ID와 acceptance 분리, SDT·VCID | XL 컨트롤러·물리 계층·운영 모드 |

CAN FD의 데이터 속도는 5 Mbit/s로 고정되지 않습니다. 예를 들어 [NXP TJA1051 Rev. 9](https://www.nxp.com/docs/en/data-sheet/TJA1051.pdf)는 CAN FD fast phase에서 최대 5 Mbit/s의 timing을 명시하지만, 이것은 해당 부품의 조건입니다. 목표 속도는 컨트롤러와 트랜시버, 배선 모두가 만족해야 합니다.

[CiA CAN XL 설명](https://www.can-cia.org/can-knowledge/can-xl)은 CAN XL을 ISO 11898-1:2024에 표준화된 기술로 소개합니다. XL 컨트롤러가 CC·FD 형식을 지원하는 것과 기존 CC 전용 노드가 XL 프레임을 허용하는 것은 다른 조건입니다. 세대 이름만으로 같은 배선의 공존을 판단하지 않습니다.

## 중재가 보장하는 것과 남는 요구

같은 형식의 데이터 프레임이 동시에 중재하면 작은 ID가 우선합니다. 이미 전송 중인 프레임은 끊지 않으며, 서로 다른 형식과 remote/data의 비교에는 추가 비트가 관여합니다. 긴급 호출이라도 이미 진행 중인 발언이 끝날 때까지 기다리는 회의와 비슷합니다.

따라서 높은 우선순위만으로 deadline을 보장하지 않습니다. 송신 task의 release, 컨트롤러 대기열, 이미 시작한 프레임, 높은 우선순위 트래픽, 오류와 재전송을 시간 예산에 넣어야 합니다. 버스 이용률에 보편적인 합격선 하나를 붙이는 대신, 필요한 메시지의 응답 시간을 따로 평가합니다.

| 관측 | 그 사실만으로 알 수 없는 것 |
|---|---|
| 프레임이 ACK를 받음 | 특정 애플리케이션이 값을 사용했는가 |
| CRC가 맞음 | 값의 단위·신호 매핑이 올바른가 |
| ID 우선순위가 높음 | 요구 deadline 안에 완료하는가 |
| 오류 카운터가 낮음 | 배선의 모든 부하·온도 조건이 검증되었는가 |

## CANopen·J1939·DBC가 더하는 의미

CANopen은 Object Dictionary와 통신 객체로 데이터와 장치 상태를 모델링합니다. J1939는 29 bit ID의 PGN·주소와 데이터 파라미터 체계를 정의합니다. DBC는 특정 네트워크의 신호 위치·부호·scale을 설명하는 파일이며, 자체 전송 프로토콜은 아닙니다.

예를 들어 raw payload `00 10`만으로는 4096이라는 정수인지, 512 rpm인지 알 수 없습니다. 같은 사전으로 단어를 읽듯 송신자와 수신자가 같은 데이터 정의를 써야 합니다. [CANopenNode](https://canopennode.github.io/CANopenNode/)와 [Linux J1939](https://docs.kernel.org/6.12/networking/j1939.html)는 이 상위 계층을 구현한 공개 사례입니다.

## 시리즈를 따라가는 방법

| 장 | 중심 질문 | 예제·관측 |
|---|---|---|
| 1~2 | 어떤 계층과 시간 조건이 필요한가 | topology·종단·bit timing 계산 |
| 3~5 | 프레임을 어떻게 중재하고 실패를 다루는가 | stuffing·중재 key·오류 상태 |
| 6~8 | FD·XL에서 무엇이 바뀌는가 | DLC·BRS·CRC·길이 조건 |
| 9~10 | 바이트에 어떤 의미를 부여하는가 | SDO·PDO·heartbeat·PGN 분해 |
| 11~12 | 소프트웨어와 실제 버스를 어떻게 검증하는가 | SocketCAN·virtual transport·DBC |

각 장의 합성 입력은 형식과 산술을 검산하는 예입니다. 11~12편의 Python virtual backend는 실 CAN 컨트롤러와 배선 없이 실행하며, Linux `vcan`과도 구분합니다. 전기 파형, 실제 중재, ACK, bus-off 복구와 deadline은 대상 장비에서 확인해야 합니다.

## 정리

- CAN ID, 노드 주소, payload의 의미를 구분합니다.
- 컨트롤러·트랜시버·배선의 지원 조건을 각각 확인합니다.
- CAN FD는 고정된 5 Mbit/s 링크가 아닙니다.
- 중재 우선순위와 전체 응답 시간은 별개입니다.
- 상위 프로토콜과 DBC가 데이터 해석을 구체화합니다.

다음 편에서는 고속 CAN의 차동 신호와 종단, bit timing을 실제 계산으로 연결합니다.

## 관련 항목

- [Ch 2: CAN 물리 계층과 bit timing](/blog/embedded/protocols/can-bus/chapter02-physical)
- [Ch 11: SocketCAN과 가상 통신](/blog/embedded/protocols/can-bus/chapter11-socketcan)
- [Industrial Ethernet: 지연과 결정성](/blog/embedded/protocols/industrial-ethernet/chapter01-overview)
- [CiA: CAN 기술의 역사](https://www.can-cia.org/can-knowledge/history-of-can-technology)
