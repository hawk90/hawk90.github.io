---
title: "Ch 10: J1939 — PGN·PDU1·PDU2와 Transport"
slug: "embedded/protocols/can-bus/chapter10-j1939"
date: 2026-05-16T10:00:00
description: "29 bit ID에서 PGN과 목적지 주소를 분리하고, SPN 위치·주소 관리·TP 길이 한도와 Linux J1939 API의 역할을 정리합니다."
series: "CAN Bus 심화"
seriesOrder: 10
tags: [j1939, sae, heavy-duty, pgn, spn, transport-protocol]
draft: true
topics: ["embedded", "embedded/protocols"]
---

## 한 줄 요약

> **PF가 240 미만이면 PS는 목적지 주소이고 PGN에 넣지 않습니다. PGN·CAN ID·source address를 같은 값처럼 다루지 않습니다.**

29 bit ID를 통째로 메시지 종류라고 쓰면 같은 PGN이라도 송신자나 목적지가 바뀔 때 다른 종류로 분류할 수 있습니다. J1939는 우선순위·파라미터 그룹·주소를 나누어 읽어야 합니다. 우편의 등급·내용 종류·보낸 사람·받는 사람을 분리하는 것과 같습니다.

## 29 bit ID를 분해하기

[Linux J1939 문서](https://docs.kernel.org/6.12/networking/j1939.html)는 다음 필드와 PDU1/PDU2 구분을 설명합니다. 아래 decoder에는 SocketCAN의 EFF/RTR flag를 제거한 순수 29 bit ID만 넣습니다. 프레임이 실제 Extended data인지 확인하는 것은 별도 단계입니다.

![Priority·R·DP·PF·PS·Source로 분해한 J1939 ID](/images/blog/can-bus/diagrams/ch10-j1939-id-structure.svg)

| 필드 | bit 위치 | 역할 |
|---|---|---|
| Priority | 28~26 | 작은 값이 높은 우선순위 |
| R / DP | 25 / 24 | PGN의 상위 page 비트 |
| PF | 23~16 | PDU Format |
| PS | 15~8 | PDU1이면 목적지, PDU2이면 group extension |
| SA | 7~0 | 송신 주소 |

PF < 240인 PDU1에서 PGN의 하위 8 bit는 0으로 정규화합니다. PS=0xFF이면 PDU1도 global destination을 사용할 수 있으므로 PDU1을 무조건 1:1 통신이라고 설명하지 않습니다. PDU2의 PS는 PGN에 포함됩니다.

다음 함수는 주소·PGN·priority를 분리합니다. J1939 payload나 address claim 상태는 해석하지 않습니다.

```js title="j1939-id.mjs"
export function decodeJ1939Id(id) {
  if (!Number.isSafeInteger(id) || id < 0 || id > 0x1fffffff) {
    throw new RangeError('bare 29-bit identifier required');
  }
  const pf = (id >>> 16) & 0xff;
  const ps = (id >>> 8) & 0xff;
  const rawPgn = (id >>> 8) & 0x3ffff;
  return {
    priority: (id >>> 26) & 7,
    reserved: (id >>> 25) & 1,
    dataPage: (id >>> 24) & 1,
    pgn: pf < 240 ? rawPgn & 0x3ff00 : rawPgn,
    source: id & 0xff,
    destination: pf < 240 ? ps : null,
  };
}
```

| 합성 입력 ID | PGN | SA | 목적지 | 의미 |
|---|---:|---:|---|---|
| 0x0CF00400 | 0xF004 | 0x00 | 없음(PDU2) | EEC1 그룹 예 |
| 0x18EAFF80 | 0xEA00 | 0x80 | 0xFF | global Request 예 |
| 0x18EEFF80 | 0xEE00 | 0x80 | 0xFF | Address Claimed 예 |

Request의 PGN을 0xEAFF, Address Claimed의 PGN을 0xEEFF라고 쓰면 destination을 메시지 종류에 섞은 것입니다. Priority나 SA가 달라도 PGN이 같을 수 있습니다.

## PGN과 SPN·신호 위치

PGN은 메시지 그룹이고 SPN은 그 안의 파라미터 식별자입니다. PGN을 맞췄다고 모든 byte가 일반 정수인 것은 아닙니다. 단위·scale·reserved·not-available 값을 해당 파라미터 정의와 함께 확인합니다.

[Kvaser의 J1939 소개](https://kvaser.com/about-can/higher-layer-protocols/j1939-introduction/)는 EEC1의 engine speed가 **1부터 센 byte 4·5**에 있다고 설명합니다. C/Python의 0부터 센 index로는 3·4입니다. 원래 byte 3·4라고 적힌 코드와 혼동하면 한 바이트 어긋납니다.

이 장은 최신 전체 SPN 카탈로그나 OEM 데이터 정의를 제공하지 않습니다. 지원 PGN·반복 주기·정상/오류 값은 장치 매뉴얼과 해당 J1939DA/프로파일로 확인합니다. DBC를 쓰는 구체적인 decode 예는 [Ch 12](/blog/embedded/protocols/can-bus/chapter12-debugging)에서 독립적인 가상 메시지로 다룹니다.

## 주소와 NAME

SA는 8 bit이지만 1~255를 전부 일반 노드 주소로 쓰는 범위가 아닙니다. 0도 유효한 주소이고 254는 null, 255는 global 용도로 구분합니다. 실제 사용 주소와 장치 기능의 관계는 주소 관리 규칙을 따릅니다.

Address Claim은 64 bit NAME과 주소의 관계를 관리합니다. 단순히 서로 다른 CAN ID를 정하는 절차가 아니며, 다른 protocol stack이 같은 SA를 동시에 소유하면 충돌할 수 있습니다. 사서함 번호를 두 사람이 같은 이름으로 사용하지 않도록 소유 관계를 정하는 과정과 비슷합니다.

Linux 문서는 static addressing의 책임과 dynamic addressing 지원을 구분합니다. socket을 생성했다는 이유만으로 적절한 NAME과 주소가 자동 선택되어 전 네트워크의 address claim이 끝나는 것은 아닙니다. 주소를 관리하는 애플리케이션과 kernel의 역할을 나눕니다.

## 8 B를 넘는 데이터

고전적인 J1939-21 TP는 TP.CM과 TP.DT로 데이터를 나눕니다. DT 하나에는 순번 1 B와 데이터 최대 7 B가 들어갑니다. 순번 255개이므로 이 방식의 payload 한도는 `255 × 7 = 1785 B`입니다. 한 TP 세션으로 수 MB를 옮긴다고 설명하지 않습니다.

| 전송 방식 | 대상 | 확인할 동작 |
|---|---|---|
| BAM | broadcast | announce와 순번별 DT, timing·누락 처리 |
| RTS/CTS 방식 | 목적지 기반 | 요청·허용 packet 수·DT·완료 확인 |
| 확장 전송 체계 | 해당 상위 규격·구현 | 지원 범위와 별도 길이 조건 |

예를 들어 20 B를 DT에 나누면 3개 packet이 필요합니다. 마지막 packet의 실제 데이터는 6 B이고 나머지 1 B는 규칙에 따른 padding입니다. 수신 측은 announce의 전체 길이를 사용하며 padding을 애플리케이션 데이터에 붙이지 않습니다.

Linux J1939 구현은 문서에 명시한 ETP도 처리합니다. 그러므로 kernel API의 최대 packet 크기와 J1939-21 TP의 1785 B를 같은 값으로 쓰지 않습니다. 기본 TP와 확장 transport를 구분해 로그에 남깁니다.

## SocketCAN J1939 API

Linux에서는 `socket(PF_CAN, SOCK_DGRAM, CAN_J1939)`로 J1939 socket을 만듭니다. `sockaddr_can.can_addr.j1939`의 NAME·PGN·주소로 local/remote endpoint를 지정하고 `recvfrom()` 등으로 상대 주소 정보를 받습니다. 존재하지 않는 `struct j1939_metadata`를 선언해 사용하는 예제는 피합니다.

일반 raw CAN socket으로 TP.CM/DT를 직접 처리하는 애플리케이션과 kernel J1939 socket이 같은 주소를 독립 관리하지 않도록 합니다. DBC는 신호 정의를 도울 뿐 address claim이나 transport state machine을 대신하지 않습니다.

## 정리

- PDU1의 목적지는 PGN에서 제외합니다.
- PDU1도 global destination을 사용할 수 있습니다.
- SPN의 byte 번호와 배열 index를 구분합니다.
- J1939-21 TP와 확장 transport의 길이 한도를 섞지 않습니다.
- kernel과 사용자 stack의 주소 소유권을 분명히 합니다.

다음 편에서는 raw frame·상위 transport와 가상 backend를 SocketCAN 관점에서 연결합니다.

## 관련 항목

- [Ch 9: CANopen](/blog/embedded/protocols/can-bus/chapter09-canopen)
- [Ch 11: Linux SocketCAN](/blog/embedded/protocols/can-bus/chapter11-socketcan)
- [Linux v6.12 J1939 documentation](https://docs.kernel.org/6.12/networking/j1939.html)
