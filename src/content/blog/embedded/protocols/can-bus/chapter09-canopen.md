---
title: "Ch 9: CANopen — OD·SDO·PDO·NMT와 Heartbeat"
slug: "embedded/protocols/can-bus/chapter09-canopen"
date: 2026-05-16T09:00:00
description: "CANopen CC의 데이터 모델과 기본 COB-ID를 구분하고, expedited SDO 응답 해석과 PDO mapping·NMT·heartbeat의 조건을 확인합니다."
series: "CAN Bus 심화"
seriesOrder: 9
tags: [canopen, sdo, pdo, nmt, object-dictionary, cia-301]
draft: true
topics: ["embedded", "embedded/protocols"]
---

## 한 줄 요약

> **CANopen은 Object Dictionary와 통신 객체로 데이터의 의미와 장치 상태를 정합니다. PDO에는 매번 OD index가 실리는 것이 아니라 미리 정한 mapping을 적용합니다.**

CAN 링크가 바이트를 정확히 전달해도 어떤 값이 온도이고 어떤 값이 상태인지 알아야 합니다. CANopen의 OD는 장치의 주소록, SDO는 특정 항목을 조회하는 창구, PDO는 미리 정한 항목 묶음을 반복 배송하는 방식에 비유할 수 있습니다. 이 장은 CAN CC 위의 CANopen CC를 기준으로 하며 CANopen FD와 구분합니다.

## Object Dictionary와 장치 프로파일

OD 항목은 16 bit index와 8 bit sub-index로 지정합니다. 자료형·접근 권한·PDO mapping 가능 여부도 항목 정의에 포함됩니다. 같은 숫자의 값을 읽더라도 프로파일과 제조사 정의를 확인해야 합니다.

![통신 프로파일·제조사 정의·장치 프로파일로 나누는 Object Dictionary의 주요 영역](/images/blog/can-bus/diagrams/ch09-canopen-od-map.svg)

| 영역·예 | 의미 | 확인할 계약 |
|---|---|---|
| 0x1000~0x1FFF | 통신 프로파일 영역 | CiA 301과 선택 기능 |
| 0x2000~0x5FFF | 제조사 정의 영역 | 장치 매뉴얼·EDS |
| 0x6000~0x9FFF | 장치 프로파일 영역 | 해당 CiA device profile |
| 0x1016 / 0x1017 | heartbeat consumer / producer 시간 | 감시 상대와 시간 설정 |
| 0x6040 / 0x6041 | CiA 402 Controlword / Statusword | 드라이브 상태 머신 |

[CiA CANopen 소개](https://www.can-cia.org/can-knowledge/canopen)는 통신 객체와 장치 프로파일의 역할을 구분합니다. CANopen의 NMT Operational과 CiA 402 드라이브의 동작 가능 상태는 같은 상태가 아닙니다. 노드가 통신 준비를 마쳐도 구동 상태는 별도 판정합니다.

## SDO: 요청과 응답을 연결하기

기본 SDO 연결에서 node X로 가는 요청 COB-ID는 `0x600 + X`, 응답은 `0x580 + X`입니다. 연결을 재설정할 수 있으므로 이 기본값이 모든 캡처의 고정 주소는 아닙니다. 편지의 회신 주소처럼 요청과 응답의 대상도 함께 확인합니다.

node 1의 OD `0x2000:00`을 읽는 **합성 예**입니다. index는 little-endian으로 들어가며 다음 두 payload는 실제 장치 캡처가 아닙니다.

| 방향 | CAN ID | 8 B payload | 의미 |
|---|---:|---|---|
| client→server | 0x601 | `40 00 20 00 00 00 00 00` | initiate upload request |
| server→client | 0x581 | `43 00 20 00 78 56 34 12` | expedited 4 B 값 0x12345678 |
| server→client | 0x581 | `80 00 20 00 00 00 02 06` | abort code 0x06020000 |

[CANopenNode SDO server 문서](https://canopennode.github.io/CANopenNode/group__CO__SDOserver.html)의 전송 종류를 기준으로, 다음 decoder는 **size가 표시된 expedited upload 응답과 abort만** 다룹니다. CAN ID·요청 timeout·segmented/block 전송은 호출자가 별도로 처리합니다.

```js title="canopen-sdo-response.mjs"
export function sdoUploadResponse(index, subindex, bytes) {
  if (!Number.isInteger(index) || index < 0 || index > 0xffff ||
      !Number.isInteger(subindex) || subindex < 0 || subindex > 0xff ||
      !(bytes instanceof Uint8Array) || bytes.length !== 8) {
    throw new RangeError('index, subindex and eight bytes required');
  }
  if (bytes[1] + bytes[2] * 256 !== index || bytes[3] !== subindex) {
    throw new RangeError('response does not match requested OD entry');
  }
  const unsigned = count => Array.from(bytes.slice(4, 4 + count))
    .reduce((value, byte, i) => value + byte * 2 ** (8 * i), 0);
  if (bytes[0] === 0x80) return { abort: unsigned(4) };
  if (![0x43, 0x47, 0x4b, 0x4f].includes(bytes[0])) {
    throw new RangeError('sized expedited upload response required');
  }
  const size = 4 - ((bytes[0] >> 2) & 3);
  return { size, value: unsigned(size) };
}
```

반환한 `value`는 부호 없는 정수입니다. OD가 signed 정수·문자열·부동소수점이면 해당 자료형으로 다시 해석합니다. Segmented SDO는 toggle·순서·timeout을, block SDO는 블록 확인 같은 추가 상태를 다루므로 이 함수에 단편을 넣는다고 재조립되지는 않습니다.

## PDO: mapping과 송신 조건

PDO는 송신할 때마다 index를 싣지 않고 미리 정한 배송표를 따릅니다. 송신 노드에서 본 TPDO와 수신 노드에서 본 RPDO가 같은 payload를 해석하도록 mapping을 맞춥니다. 데이터 폭·순서·부호 중 하나만 달라도 같은 바이트에서 다른 값을 얻게 됩니다.

예를 들어 Statusword 16 bit, Position actual 32 bit, Velocity actual 16 bit를 묶으면 64 bit, 즉 8 B입니다. 일반적인 CANopen CC PDO 한 개의 데이터 한도에 들어갑니다. 각 항목이 실제로 해당 노드에서 mapping 가능한지도 확인해야 합니다.

| 기본 connection set, node X | COB-ID |
|---|---:|
| TPDO1 / RPDO1 | 0x180+X / 0x200+X |
| TPDO2 / RPDO2 | 0x280+X / 0x300+X |
| TPDO3 / RPDO3 | 0x380+X / 0x400+X |
| TPDO4 / RPDO4 | 0x480+X / 0x500+X |

이 네 쌍은 기본 connection set이며 프로토콜 전체의 PDO 개수가 반드시 넷이라는 뜻은 아닙니다. [CANopenNode PDO 문서](https://canopennode.github.io/CANopenNode/group__CO__PDO.html)의 mapping과 transmission type을 장치 설정에 대응시킵니다. SYNC 뒤 여러 TPDO가 송신 가능해져도 선로에서는 CAN 중재에 따라 순서대로 전송됩니다.

## NMT와 Heartbeat

NMT는 장치의 통신 상태를 전환합니다. Heartbeat는 그 상태를 주기적으로 알리지만, 항상 1초 주기·3회 누락 시 고장이라는 고정 규칙은 아닙니다. Producer 시간과 consumer 감시 시간을 설정값으로 확인합니다.

![NMT 초기화와 Pre-Operational·Operational·Stopped 상태 전이](/images/blog/can-bus/diagrams/ch09-canopen-nmt-state.svg)

[CANopenNode NMT/Heartbeat 문서](https://canopennode.github.io/CANopenNode/group__CO__NMT__Heartbeat.html)에 대응하는 값은 다음과 같습니다. 시작할 때의 boot-up 알림 0과 주기 heartbeat의 운전 상태를 구분합니다.

| 항목 | 값·의미 |
|---|---|
| NMT command | CAN ID 0, payload는 command와 node ID |
| node ID 0 지정 | command에서 전체 노드를 대상 지정 |
| Start / Stop / Pre-op | command 0x01 / 0x02 / 0x80 |
| Heartbeat ID | 기본값 0x700 + node ID |
| Heartbeat state | Operational 0x05, Stopped 0x04, Pre-op 0x7F |
| Pre-Operational | SDO 등은 사용 가능, PDO는 비활성 |
| Stopped | NMT consumer와 heartbeat producer 동작 |

EMCY는 이상 사건을 전하는 별도 통신 객체입니다. 기본 COB-ID는 `0x80 + node ID`이고 error code·error register와 장치별 정보를 담습니다. Heartbeat 도착, error register 정상, process data 갱신을 같은 판정으로 처리하지 않습니다.

## EDS·DCF와 구현

EDS는 장치의 OD와 통신 기능을 기술하고 DCF는 구성한 값의 저장에 사용합니다. 파일을 읽을 수 있다는 사실만으로 firmware나 운전 조건이 일치한다고 판정하지 않습니다. 장치 identity와 실제 mapping을 대조합니다.

[CANopenNode v4.0 LICENSE](https://github.com/CANopenNode/CANopenNode/blob/v4.0/LICENSE)는 Apache-2.0입니다. 구현을 고를 때는 채택한 tag와 파일별 조건을 확인합니다. `CO_process()`의 시간 차이 인자도 1 ms라는 이유로 1을 넣지 않고 해당 버전의 microsecond 단위를 확인합니다.

CANopen FD는 CiA 1301 기반의 mapping과 USDO 등을 사용합니다. CC 장치가 FD 통신 객체를 그대로 해석한다고 가정하지 않습니다. [CiA higher-layer protocols](https://www.can-cia.org/can-knowledge/standardized-higher-layer-protocols)에서 대상 프로토콜을 확인합니다.

## 정리

- OD 항목과 PDO payload의 mapping을 구분합니다.
- SDO 응답은 요청 index·sub-index·command·abort를 확인합니다.
- 기본 COB-ID 표를 전체 구성의 고정 주소로 취급하지 않습니다.
- NMT·heartbeat·장치 프로파일 상태는 서로 다른 관측입니다.
- CANopen CC와 FD의 상호운용을 자동 가정하지 않습니다.

다음 편은 J1939 ID에서 PGN과 목적지 주소를 구분하는 방법을 다룹니다.

## 관련 항목

- [Ch 8: CAN XL](/blog/embedded/protocols/can-bus/chapter08-can-xl)
- [Ch 10: J1939](/blog/embedded/protocols/can-bus/chapter10-j1939)
- [CANopenNode 문서](https://canopennode.github.io/CANopenNode/)
