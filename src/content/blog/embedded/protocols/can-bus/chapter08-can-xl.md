---
title: "Ch 8: CAN XL — Priority·SDT·VCID·두 CRC"
slug: "embedded/protocols/can-bus/chapter08-can-xl"
date: 2026-05-16T08:00:00
description: "ISO 11898-1:2024의 CAN XL을 길이·우선순위·상위 계층 식별과 CRC로 나누어 설명하고, 장치 공존·트랜시버 조건을 확인합니다."
series: "CAN Bus 심화"
seriesOrder: 8
tags: [can-xl, payload, vcid, ethernet-tunneling, cia-611-1]
draft: true
topics: ["embedded", "embedded/protocols"]
---

## 한 줄 요약

> **CAN XL은 최대 2048 B payload와 분리된 priority·acceptance 정보를 제공합니다. Ethernet CRC를 그대로 쓰는 CAN FD 확장 패킷은 아닙니다.**

데이터가 커지면 작은 프레임을 여러 번 보내는 비용도 커집니다. CAN XL은 큰 데이터 필드와 상위 계층 식별 정보를 제공하지만, 긴 프레임이 차지하는 시간도 함께 고려해야 합니다. 넓은 화물칸이 긴급 화물의 도착 시간을 자동 보장하지 않는 것과 같습니다.

## 표준과 지원 범위를 구분하기

[CiA CAN XL 설명](https://www.can-cia.org/can-knowledge/can-xl)은 CAN XL이 ISO 11898-1:2024에 표준화되었고 데이터 필드가 1~2048 B라고 설명합니다. CiA 610은 protocol·test 계열, CiA 611은 higher-layer services 계열입니다. CiA 611-1을 CAN XL 전체 데이터 링크 규격으로 소개하지 않습니다.

| 구분 | 의미 | 비교에서 주의할 점 |
|---|---|---|
| 11 bit priority ID | 중재 우선순위 | CC의 node address가 아님 |
| AF, 32 bit | acceptance/addressing 정보 | 해석은 상위 계층과 SDT에 연결 |
| SDT, 8 bit | service data unit type | 상위 계층 사용 방식을 식별 |
| VCID, 8 bit | virtual CAN network ID | 물리 버스가 분리되는 것은 아님 |
| 데이터 길이 | 1~2048 B, 1 B 단위 | FD의 불연속 DLC와 다름 |

VCID가 256개라는 것은 공유 선로 위 논리 네트워크를 구분하는 기능입니다. 방 번호가 여러 개라도 건물 출입구가 하나면 출입 용량을 공유하듯, VCID가 별도의 선로 대역폭이나 보안 격리를 만들지는 않습니다. priority ID와 VCID를 이어 붙여 더 긴 중재 ID라고 설명하지 않습니다.

## 길이 표현을 계산하기

[Linux v6.12 CAN UAPI](https://github.com/torvalds/linux/blob/v6.12/include/uapi/linux/can.h)는 XL DLC 0~2047과 byte 길이 1~2048의 관계를 명시합니다. 다음 함수는 이 관계만 검산합니다. `struct canxl_frame.len` 같은 API field에는 byte 길이를 쓰므로 wire code와 혼동하지 않습니다.

```js title="can-xl-length.mjs"
export function xlLength(dlc) {
  if (!Number.isInteger(dlc) || dlc < 0 || dlc > 2047) {
    throw new RangeError('XL DLC 0..2047 required');
  }
  return dlc + 1;
}
```

| DLC code | byte 길이 |
|---:|---:|
| 0 | 1 |
| 17 | 18 |
| 2047 | 2048 |

payload만 2048 B인 경우 10 Mbit/s에서 1.6384 ms를 차지합니다. header·CRC·stuffing·속도 전환·ACK가 빠진 **가상 속도의 payload 하한**입니다. 큰 데이터가 많아질수록 priority가 높은 짧은 메시지의 blocking을 별도로 평가해야 합니다.

## PCRC와 FCRC

CAN XL은 제어 정보용 13 bit PCRC와 32 bit FCRC를 사용합니다. [CiA의 CRC 설명](https://www.can-cia.org/can-knowledge/cyclic-redundancy-check-crc-in-can-frames)에 따르면 FCRC는 PCRC를 포함한 프레임을 보호합니다. **CRC 폭이 32 bit라는 이유로 Ethernet CRC-32와 같은 알고리즘은 아닙니다.**

따라서 Ethernet frame을 터널링하더라도 CAN XL의 FCRC를 Ethernet FCS 대신 재사용하지 않습니다. 봉투 속 편지의 서명과 운송 봉투의 봉인이 서로 다른 것과 같습니다. 각 캡슐화 계층이 보호하는 정보와 생성·검사 위치를 구분합니다.

## SDT와 터널링

SDT는 EtherType처럼 다음 계층의 해석을 고르는 표지 역할을 합니다. CiA 설명은 content-based addressing, CC/FD mapped tunneling, Ethernet tunneling을 예로 듭니다. 등록표를 확인하지 않은 IPv4·IPv6·TCP·UDP의 임의 숫자 목록을 SDT 표준값으로 제시하지 않습니다.

같은 SDT에서도 어떤 데이터를 어디에 배치하는지는 해당 mapping을 따라야 합니다. 2048 B 공간 안에 들어간다는 이유만으로 모든 Ethernet·IP 도구가 바로 이해하거나 routing이 자동 생기는 것은 아닙니다. MTU·mapping·gateway 처리와 양끝의 지원을 확인합니다.

## 컨트롤러와 트랜시버의 지원 조건

XL controller가 CC·FD·XL 형식을 지원하는 것과 레거시 노드가 XL frame 동안 오류를 내지 않는 것은 다릅니다. 실제 frame 종류와 노드의 tolerance, 사용 중인 물리 계층 모드를 모두 확인해야 합니다. 무조건 공존 가능하거나 무조건 불가능하다고 세대 이름만으로 정하지 않습니다.

[CiA CAN XL 자료](https://www.can-cia.org/can-knowledge/can-xl)는 PMA 선택과 CAN SIC XL의 별도 data TX/RX mode를 설명합니다. 기존 high-speed/SIC transceiver를 사용하는 구성과 SIC XL의 고속 mode switching을 사용하는 구성을 나눕니다. FD의 BRS 전환과 XL의 transceiver mode switching은 같은 기능이 아닙니다.

| 구매·구성 전에 확인할 것 | 필요한 증거 |
|---|---|
| MCU/IP가 XL frame을 처리하는가 | 정확한 모델의 peripheral 목록·reference manual |
| 트랜시버가 목표 mode를 지원하는가 | 데이터시트의 PMA·mode·timing 조건 |
| 운영체제·드라이버 경로가 있는가 | 사용 버전의 UAPI·driver·tool 지원 |
| 노드 조합이 실제로 동작하는가 | frame 형식·오류 처리·timing 시험 |

TJA1463이나 STM32U5 같은 제품군 이름만으로 XL controller/SIC XL 지원을 단정하지 않습니다. 확인하지 못한 외부 controller SKU와 미래 양산 로드맵도 선정 근거에 넣지 않습니다.

## 정리

- CAN XL은 ISO 11898-1:2024의 데이터 링크 확장입니다.
- priority와 acceptance/addressing을 분리합니다.
- DLC는 0~2047 code, 데이터는 1~2048 B입니다.
- PCRC·FCRC는 Ethernet FCS와 별개입니다.
- SDT mapping과 장치 공존·PMA 지원은 각각 확인합니다.

다음 편은 CANopen의 OD·SDO·PDO·NMT가 바이트에 어떤 의미를 부여하는지 다룹니다.

## 관련 항목

- [Ch 7: CAN FD 형식](/blog/embedded/protocols/can-bus/chapter07-can-fd-frame)
- [Ch 9: CANopen](/blog/embedded/protocols/can-bus/chapter09-canopen)
- [CiA: CAN XL](https://www.can-cia.org/can-knowledge/can-xl)
