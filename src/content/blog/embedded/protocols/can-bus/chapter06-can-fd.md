---
title: "Ch 6: CAN FD — 두 Bit Timing과 64 B Payload"
slug: "embedded/protocols/can-bus/chapter06-can-fd"
date: 2026-05-16T06:00:00
description: "CAN FD를 고정 속도로 설명하지 않고 BRS·장치 공존·트랜시버·nominal/data timing의 조건과 처리량 예산을 구분합니다."
series: "CAN Bus 심화"
seriesOrder: 6
tags: [can-fd, flexible-data-rate, bosch, iso-11898-1]
draft: true
topics: ["embedded", "embedded/protocols"]
---

## 한 줄 요약

> **CAN FD는 최대 64 B 데이터와 선택적인 bit-rate switching을 제공합니다. nominal과 data 속도는 지원 장치와 네트워크 조건에 맞춰 정합니다.**

CAN CC의 8 B 제한은 큰 설정 데이터나 여러 계측값을 보낼 때 프레임 수를 늘립니다. CAN FD는 상자를 크게 하고, 중재가 끝난 구간을 더 빠르게 전송하는 방법입니다. 다만 더 큰 상자를 가득 채워야 언제나 효율적인 것도 아니고, 데이터 속도 비율만큼 전체 처리량이 늘어나는 것도 아닙니다.

## CC와 FD의 차이

[CiA CAN FD 설명](https://www.can-cia.org/can-knowledge/can-fd-the-basic-idea)은 nominal 구간과 data 구간의 두 bit timing, 최대 64 B 데이터, BRS에 따른 속도 전환을 구분합니다. BRS=0인 FD frame도 존재합니다. 따라서 FD 형식과 빠른 데이터 속도를 동일한 속성으로 보지 않습니다.

![CAN CC와 CAN FD의 필드 및 두 속도 구간 비교](/images/blog/can-bus/diagrams/ch06-can-fd-frame.svg)

| 항목 | CAN CC | CAN FD |
|---|---|---|
| ID | 11/29 bit | 11/29 bit |
| 데이터 | 0~8 B | 최대 64 B, DLC mapping 적용 |
| remote frame | 지원 | 지원하지 않음 |
| 속도 설정 | nominal | nominal과 data, BRS로 선택 |
| CRC sequence | 15 bit | 17/21 bit |
| 오류 상태 표시 | 별도 ESI 없음 | ESI 사용 |

FDF가 FD 형식을, BRS가 속도 전환을, ESI가 송신 노드의 error-active/passive 상태를 나타냅니다. CRC·stuff count의 구조는 [Ch 7](/blog/embedded/protocols/can-bus/chapter07-can-fd-frame)에서 따로 다룹니다.

## 두 timing을 계산하는 예

두 구간은 같은 출발 clock에서도 다른 prescaler와 segment 설정을 쓸 수 있습니다. 택배 분류장에서는 천천히 순서를 정하고 전용 운송 구간에서는 빠르게 달리는 것과 비슷합니다. 아래는 CAN kernel clock이 80 MHz라는 **가정의 산술 예**입니다.

| 구간 | prescaler | TSEG1 | TSEG2 | bit rate | sample point |
|---|---:|---:|---:|---:|---:|
| nominal | 10 | 13 | 2 | 500 kbit/s | 87.5% |
| data | 2 | 15 | 4 | 2 Mbit/s | 80% |

[Ch 2의 계산 함수](/blog/embedded/protocols/can-bus/chapter02-physical)는 두 결과를 검산할 수 있습니다. 같은 분모나 정수배 관계를 CAN 전체의 보편 규칙으로 요구하지 않습니다. 컨트롤러가 허용하는 segment 범위, SJW, clock 허용 오차와 data 구간의 delay compensation 조건을 별도로 확인합니다.

[Bosch M_CAN v3.3.1](https://www.bosch-semiconductors.com/media/ip_modules/pdf_2/m_can/mcan_users_manual_v331.pdf)은 DBTP·NBTP와 transmitter delay compensation을 구분합니다. 컨트롤러의 송신 비트 모니터링을 위한 secondary sample point를 원격 노드의 data sample point와 혼동하지 않습니다. 빠른 속도에서 왕복 transceiver 지연을 어떻게 다루는지가 중요합니다.

## 속도 전환과 전기 모드

BRS가 설정되면 BRS의 sample point에서 data timing으로, CRC delimiter의 sample point에서 nominal timing으로 돌아갑니다. ACK는 nominal 구간입니다. BRS 직전 별도 GPIO로 모든 일반 FD 트랜시버를 fast mode로 바꾸어야 하는 규칙은 아닙니다.

CAN XL의 transceiver mode switching과 CAN FD의 bit-rate switching은 다른 메커니즘입니다. 부품의 standby·silent 기능도 전송 속도 전환용 핀이 아닐 수 있습니다. 실제 핀 기능과 timing 조건은 데이터시트로 확인합니다.

## 어떤 노드와 공존하는가

FD 컨트롤러는 CC frame을 주고받을 수 있지만, CC 전용 컨트롤러가 FD frame을 오류 없이 넘기는 것은 별도 조건입니다. 오래된 수신기가 새 문법을 읽지 못하는 상황과 같습니다. 같은 버스에서 CC frame만 보내는 구성과 실제 FD frame을 보내는 구성을 구분합니다.

| 확인 질문 | 판단 자료 |
|---|---|
| FD frame을 송수신하는가 | controller의 ISO FD 지원 |
| FD frame 동안 기존 노드는 어떻게 동작하는가 | FD tolerance·운영 모드의 명시적 지원 |
| 목표 data 속도를 처리하는가 | transceiver의 보장 timing과 배선 |
| 장치 사이 frame 규칙이 맞는가 | ISO/non-ISO 설정 |

[NXP TJA1051 Rev. 9](https://www.nxp.com/docs/en/data-sheet/TJA1051.pdf)는 CAN FD fast phase에서 5 Mbit/s timing을 명시합니다. 따라서 이 부품명을 일괄적으로 FD 부적합이라고 분류하면 틀립니다. 부품 suffix·데이터시트 revision·전원 조건과 목표 속도를 대조합니다.

## Payload와 선로 시간의 차이

64 B payload를 2 Mbit/s로 나눈 256 μs는 **data 바이트 자체**의 시간일 뿐입니다. nominal header와 trailer, CRC·stuff bits·속도 전환 구간이 추가됩니다. payload 처리량을 선로 속도와 같다고 보면 bus load를 과소평가합니다.

가상 예로 nominal 시간 예산 40 μs와 data 시간 예산 300 μs를 따로 잡으면 합계는 340 μs입니다. 실제 프레임 비트 수로부터 얻은 측정값은 아닙니다. 목표 프레임의 형식·길이·CRC·stuffing을 반영한 전송 시간과 실측을 비교해야 합니다.

## 정리

- FD 형식과 BRS는 다른 설정입니다.
- nominal/data timing을 각각 계산하고 장치 제약을 확인합니다.
- ACK는 nominal 구간이며 전환은 sample point에서 일어납니다.
- FD 지원 controller와 적합한 transceiver를 함께 확인합니다.
- 큰 payload와 빠른 data 속도가 전체 지연을 자동 보장하지 않습니다.

다음 편은 FD 필드·DLC·ISO CRC와 Linux API의 길이 표현을 연결합니다.

## 관련 항목

- [Ch 5: 오류 상태](/blog/embedded/protocols/can-bus/chapter05-error-handling)
- [Ch 7: CAN FD 프레임](/blog/embedded/protocols/can-bus/chapter07-can-fd-frame)
- [Ch 8: CAN XL](/blog/embedded/protocols/can-bus/chapter08-can-xl)
