---
title: "Ch 12: CAN 디버깅 — DBC·가상 송수신·측정 경계"
slug: "embedded/protocols/can-bus/chapter12-debugging"
date: 2026-05-16T12:00:00
description: "실행 가능한 DBC 예제와 두 virtual Bus로 encode·전달·decode를 확인하고, 실버스의 파형·오류·지연·부하를 따로 평가합니다."
series: "CAN Bus 심화"
seriesOrder: 12
tags: [can, debugging, canalyzer, pcan, kvaser, dbc, bus-load]
draft: true
topics: ["embedded", "embedded/protocols"]
---

## 한 줄 요약

> **DBC 해석, 소프트웨어 송수신, 실제 선로의 오류와 시간 성능은 다른 검증입니다. 같은 ID·자료형·관측 경계를 맞춘 뒤 결과를 연결합니다.**

CAN 디버깅은 처음부터 모든 파형과 메시지를 한 화면에 모으는 일이 아닙니다. 먼저 확인할 질문을 정하고 그 질문에 맞는 도구를 선택합니다. 번역 사전이 맞는지, 편지가 전달되는지, 배송이 제시간에 끝나는지를 각각 확인하는 것과 같습니다.

## 도구를 고르는 기준

가격이나 특정 회사의 사실상 표준이라는 표현 대신 필요한 관측을 기준으로 고릅니다. 상용 도구와 공개 도구 모두 adapter·driver·라이선스와 protocol 지원 범위를 확인합니다. 신호 해석에 필요한 DBC나 장치 description 파일도 별도로 준비합니다.

| 질문 | 도구·자료 | 직접 답하지 못하는 것 |
|---|---|---|
| 신호가 전기적으로 정상인가 | scope·multimeter·transceiver 자료 | 애플리케이션의 값 해석 |
| 어떤 frame과 오류가 있는가 | CAN adapter·can-utils·분석기 | 놓친 frame이 전혀 없다는 보장 |
| 바이트의 의미는 무엇인가 | DBC·장치 매뉴얼·CANopen/J1939 정의 | 실제 센서의 물리 정확도 |
| 제어 반응이 제때 끝나는가 | 대응 가능한 timestamp·외부 계측 | 단일 수신 로그만으로 전체 지연 |

## DBC를 하나의 메시지로 검증하기

DBC는 ID와 각 신호의 bit 위치·byte order·부호·scale·offset을 기술합니다. `@1`은 Intel little-endian, `@0`은 Motorola big-endian입니다. 특히 Motorola의 start-bit 진행 규칙을 Intel처럼 단순 증가로 해석하지 않습니다.

다음은 **가상의 Standard ID 0x100 메시지**를 기술하는 완결된 작은 DBC입니다. `BO_`의 ID 256은 십진수이며 실제 ECU나 J1939 EEC1 정의가 아닙니다. 이 내용을 `vehicle.dbc`로 저장합니다.

```text title="vehicle.dbc"
VERSION "can-series-example"
NS_ :
BS_:
BU_: ECU_Engine Driver

BO_ 256 EngineData: 8 ECU_Engine
 SG_ EngineSpeed : 0|16@1+ (0.125,0) [0|8031.875] "rpm" Driver
 SG_ Throttle : 16|8@1+ (1,0) [0|100] "%" Driver
 SG_ EngTemp : 24|8@1+ (1,-40) [-40|215] "degC" Driver
```

| 신호 | raw 예 | 변환 | 물리값 |
|---|---:|---|---:|
| EngineSpeed | 0x1000 = 4096 | raw × 0.125 | 512 rpm |
| Throttle | 25 | raw | 25% |
| EngTemp | 65 | raw - 40 | 25 °C |

[Cantools 문서](https://cantools.readthedocs.io/en/latest/)의 encode/decode API를 사용하면 같은 사전으로 반대 변환을 확인할 수 있습니다. CRC가 맞거나 ACK가 왔다는 사실만으로 DBC revision까지 일치한다고 판단하지 않습니다.

## 두 Virtual Bus로 전달과 해석 연결하기

다음은 cantools 40.7.1과 python-can 4.6.1로 실행할 수 있는 예제입니다. `vehicle.dbc`와 같은 디렉터리에서 실행합니다. 송신 객체와 수신 객체를 따로 두고, 수신 ID·형식·길이까지 확인합니다.

```python title="dbc-virtual-roundtrip.py"
import can
import cantools

database = cantools.database.load_file("vehicle.dbc")
definition = database.get_message_by_name("EngineData")
expected = {"EngineSpeed": 512.0, "Throttle": 25, "EngTemp": 25}
payload = definition.encode(expected)

with can.Bus(interface="virtual", channel="dbc-review") as receiver, \
     can.Bus(interface="virtual", channel="dbc-review") as sender:
    receiver.set_filters([{"can_id": definition.frame_id,
                           "can_mask": 0x7FF, "extended": False}])
    sender.send(can.Message(arbitration_id=definition.frame_id,
                            is_extended_id=definition.is_extended_frame,
                            data=payload, check=True))
    received = receiver.recv(timeout=1.0)
    assert received is not None
    assert received.arbitration_id == 0x100
    assert not received.is_extended_id and not received.is_fd
    assert len(received.data) == definition.length
    decoded = definition.decode(received.data)
    assert decoded == expected
    print(decoded)
```

이 예제는 실제 DBC parser와 virtual transport를 사용하지만 CAN protocol conformance 시험은 아닙니다. `virtual`은 OS 독립적인 Python backend이고 Linux `vcan` interface도 아닙니다. 같은 코드를 실버스의 시간 보장 근거로 사용하지 않습니다.

Decoder의 실패 경로도 확인합니다. DBC에 없는 ID, 잘린 payload, 잘못된 frame 형식, 범위를 벗어난 encode 값은 각각 다른 오류입니다. Timeout에서 `received`가 `None`인 상태를 확인하지 않고 `.data`를 읽으면 통신 문제 위에 프로그램 예외를 더 얹게 됩니다.

## 실버스에서 조용한 노드 찾기

실제 배선에서는 파형·controller 상태·소프트웨어 수신을 순서대로 좁힙니다. 시험 환경과 adapter의 active/listen-only mode도 기록합니다. Listen-only 분석기만 더 연결했다고 다른 노드의 ACK가 생기지는 않습니다.

1. 전원·standby/silent 핀과 TXD/RXD 연결을 확인합니다.
2. 무전원에서 종단·도통을 확인하고 별도 회로 경로의 영향을 봅니다.
3. nominal timing과 FD의 data timing·ISO mode를 대조합니다.
4. controller 상태·TEC/REC·error code를 시각과 함께 기록합니다.
5. 수신 filter·socket 옵션·실제 interface와 application timeout을 확인합니다.
6. 알려진 입력 변화로 raw 값과 decode 값이 함께 바뀌는지 확인합니다.

단독 노드의 ACK 부재와 bus-off는 [Ch 5](/blog/embedded/protocols/can-bus/chapter05-error-handling)의 예외를 따릅니다. 자동 재시작 후에도 실패한다고 원인을 무조건 하드웨어라고 결론내리지 않습니다. 잘못된 timing·mode·주소 구성도 재현될 수 있습니다.

## Latency와 Bus Load 측정

`candump -t a`는 수신 timestamp를 보여 줍니다. 그것 하나만으로 센서 취득→송신 요청→실제 중재→수신→출력 완료의 시간을 얻지는 못합니다. 같은 sequence나 식별 가능한 데이터를 사용하고 각 timestamp의 시계와 위치를 적습니다.

Bus load는 정한 시간 창에서 선로가 점유된 비율입니다. `candump | wc -l`은 EOF까지의 총 줄 수일 뿐 초당 frame 수나 load가 아닙니다. Frame 수를 고정 비트 수와 곱할 때도 CC/FD·ID 형식·DLC·stuffing·오류·재전송의 가정을 밝혀야 합니다.

예를 들어 500 kbit/s에서 1초 동안 Standard data 8 B가 1000회 성공했다는 **가정**이면, stuffing 전 intermission 포함 모델은 `1000 × 111 / 500000 = 22.2%`입니다. Ch 3의 보수 모델 135 bit를 적용하면 27%입니다. 실제 관측 load의 정확값은 아니며, FD에 같은 계산을 그대로 적용하지 않습니다.

30% 미만이면 안전하다는 보편적인 판정선은 없습니다. 평균 load가 같아도 순간 burst·우선순위·deadline은 다를 수 있습니다. 캡처 도구가 drop한 frame과 controller가 관측한 오류도 함께 기록합니다.

## 검증을 다시 실행하기

저장소 루트에서 다음 명령으로 글의 예제를 직접 추출해 검사할 수 있습니다. Node 의존성과 clang, python-can 4.6.1·cantools 40.7.1이 설치된 Python이 필요합니다. 전용 Python을 쓸 때는 `--python /경로/bin/python`을 붙입니다.

```bash title="verify-can-series.sh"
node scripts/verify-can-bus-series.mjs
```

스크립트는 bit timing·stuffing·중재 key·ESR decode·FD/XL 길이·SDO·J1939 ID를 합성 입력으로 확인하고, 위 DBC와 두 Python virtual 예제를 실행합니다. shell은 구문만 검사합니다. 실물 NIC·controller·Linux vcan 설정이나 frame 전송은 수행하지 않습니다.

## 정리

- DBC의 ID·형식·길이·자료형·scale을 함께 검증합니다.
- 같은 socket의 자기 송신 수신을 가정하지 않고 두 객체를 씁니다.
- 가상 시험·실물 파형·전체 지연 검증의 경계를 구분합니다.
- load의 시간 창과 frame 길이 모델을 밝힙니다.
- 로그에는 성공뿐 아니라 timeout·잘린 데이터·오류·drop도 남깁니다.

이 시리즈에서는 물리 신호부터 상위 프로토콜과 소프트웨어 검산까지 연결했습니다. 이어서 [Embedded Protocols 심화](/blog/embedded/protocols/embedded-serial/chapter01-overview)의 SPI·I²C·UART·RS-485를, 그다음 [MIPI 심화](/blog/embedded/protocols/mipi/chapter01-overview)의 카메라·디스플레이 경로를 같은 방식으로 살펴볼 수 있습니다.

## 관련 항목

- [Ch 1: 계층과 시리즈 범위](/blog/embedded/protocols/can-bus/chapter01-overview)
- [Ch 11: SocketCAN과 virtual backend](/blog/embedded/protocols/can-bus/chapter11-socketcan)
- [Industrial Ethernet의 측정 경계](/blog/embedded/protocols/industrial-ethernet/chapter11-linux-realtime)
- [Cantools 문서](https://cantools.readthedocs.io/en/latest/)
- [python-can virtual 문서](https://python-can.readthedocs.io/en/stable/interfaces/virtual.html)
