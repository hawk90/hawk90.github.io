---
title: "Ch 11: Linux SocketCAN — RAW·FD·필터와 가상 통신"
slug: "embedded/protocols/can-bus/chapter11-socketcan"
date: 2026-05-16T11:00:00
description: "SocketCAN의 프레임 구조·software filter·timestamp를 구분하고, vcan 명령과 python-can virtual 예제로 수신 경로를 설명합니다."
series: "CAN Bus 심화"
seriesOrder: 11
tags: [socketcan, can-utils, linux, candump, vcan, j1939]
draft: true
topics: ["embedded", "embedded/protocols"]
---

## 한 줄 요약

> **SocketCAN은 CAN 장치를 Linux network interface로 제공합니다. vcan과 Python virtual backend는 소프트웨어 경로를 시험하며 실제 중재·ACK·전기 파형을 재현하지 않습니다.**

Linux에서 CAN controller마다 다른 장치 파일 API를 쓰면 프로그램을 옮기기 어렵습니다. SocketCAN은 공통 socket API와 network interface 모델로 이 차이를 줄입니다. 같은 우체국 창구를 이용해도 운송 수단마다 봉투 형식과 운영 규칙이 다른 것처럼 TCP stream과 CAN frame의 의미까지 같아지는 것은 아닙니다.

## RAW와 상위 Transport

[Linux SocketCAN 문서](https://docs.kernel.org/networking/can.html)는 CAN core와 protocol module을 나눕니다. 자주 쓰는 경로는 다음과 같으며 이것이 모든 지원 protocol의 목록은 아닙니다. 선택한 API가 frame을 전달하는지 재조립된 메시지를 전달하는지 확인합니다.

| protocol | socket 종류 | 애플리케이션이 다루는 단위 |
|---|---|---|
| CAN_RAW | SOCK_RAW | CAN CC/FD 등의 frame |
| CAN_BCM | SOCK_DGRAM | 반복 송수신·변경 감시 작업 |
| CAN_ISOTP | SOCK_DGRAM | ISO-TP로 분할·재조립한 payload |
| CAN_J1939 | SOCK_DGRAM | J1939 주소·PGN과 transport payload |

ISO-TP는 전송 계층이고 UDS는 진단 서비스입니다. OBD-II와 UDS를 같은 이름으로 바꾸어 쓰거나, `0x7E0/0x7E8`을 모든 시스템의 고정 주소로 두지 않습니다. 실제 장치가 요구하는 addressing·서비스를 상위 명세로 확인합니다.

## 프레임 구조와 FD 옵션

[Linux v6.12 UAPI](https://github.com/torvalds/linux/blob/v6.12/include/uapi/linux/can.h)의 CC frame과 FD frame은 메모리 레이아웃과 크기가 다릅니다. 구조체 전체 크기는 선로 비트 수가 아닙니다. 구조체에 CRC나 bit stuffing을 직접 채우지 않습니다.

| 항목 | CAN CC | CAN FD |
|---|---|---|
| 구조체 | `struct can_frame` | `struct canfd_frame` |
| 메모리 크기 / MTU 상수 | CAN_MTU, 16 B | CANFD_MTU, 72 B |
| 데이터 byte 길이 | `len`, 0~8 | `len`, 0~64 |
| ID·형식 | `can_id`와 EFF/RTR/ERR flag | `can_id`, FD용 flags 추가 |

RAW socket에서 FD 수신을 사용하려면 `CAN_RAW_FD_FRAMES`를 설정하고 충분한 버퍼를 사용합니다. 반환 길이가 CAN_MTU인지 CANFD_MTU인지 확인한 뒤 해석합니다. `CANFD_BRS`는 FD bit-rate switching 요청이고 `CANFD_ESI`는 오류 상태 관련 정보라 일반 송신 예제에서 무조건 둘 다 세우지 않습니다.

## 필터와 자기 송신 수신

Socket filter는 Linux 수신 경로의 software 필터입니다. 하드웨어 acceptance filter가 자동으로 같은 조건으로 설정되는 것은 아닙니다. 또 socket 단위 수신과 버스 전체 캡처는 다른 범위입니다.

Standard data ID 0x123만 선택하려면 SFF 11 bit뿐 아니라 EFF/RTR 구분도 고려합니다. Linux 문서의 정확 일치 mask는 `CAN_SFF_MASK | CAN_EFF_FLAG | CAN_RTR_FLAG`입니다. ID 하위 11 bit만 비교하면 Extended ID의 일부나 remote frame이 함께 통과할 수 있습니다.

RAW socket의 local loopback과 같은 socket의 자기 송신 수신 옵션도 별개입니다. 기본적으로 다른 socket은 local echo를 받을 수 있어도 송신한 그 socket이 자기 메시지를 반드시 받는 것은 아닙니다. 송수신 두 객체를 쓰면 시험 의도가 명확해집니다.

## Linux vcan에서 형식 확인하기

다음 명령은 Linux 시험 환경의 `vcan0`를 생성합니다. 실제 장비의 `can0` 설정 명령이 아니며, 이미 같은 이름이 있으면 생성 명령은 실패합니다. `vcan`과 CAN FD를 지원하는 kernel 및 can-utils가 필요합니다.

```bash title="vcan-setup.sh"
sudo modprobe vcan
sudo ip link add dev vcan0 type vcan
sudo ip link set dev vcan0 up
ip -details -statistics link show dev vcan0
```

수신 터미널에서 먼저 캡처를 시작한 뒤 다른 터미널에서 frame을 보냅니다. [can-utils v2023.03 cansend](https://github.com/linux-can/can-utils/blob/v2023.03/cansend.c)와 [candump](https://github.com/linux-can/can-utils/blob/v2023.03/candump.c)의 문법을 기준으로 한 실행 예입니다.

```bash title="vcan-candump.sh"
candump -t a vcan0
```

```bash title="vcan-send.sh"
cansend vcan0 123#1122
cansend vcan0 123##1AABB
```

둘째 송신은 FD 형식의 flags 1(BRS)과 data `AA BB`입니다. `##8`을 BRS라고 부르지 않습니다. `candump -l`은 파일 logging이며 자동 파일 rotation 기능이라고 해석하지 않습니다. 수신 오류를 표시하려면 `candump -e`와 error mask 등 사용 버전의 옵션을 함께 확인합니다.

## python-can으로 수신하기

[python-can SocketCAN 문서](https://python-can.readthedocs.io/en/stable/interfaces/socketcan.html)의 backend를 사용하면 interface 이름을 인자로 받아 수신할 수 있습니다. 아래 코드는 존재하는 시험 interface를 열기만 하며 bitrate와 배선은 설정하지 않습니다. 한 번의 대기 timeout을 명시하고 context manager로 자원을 해제합니다.

```python title="socketcan-receive.py"
import sys
import can

with can.Bus(interface="socketcan", channel=sys.argv[1], fd=True) as bus:
    bus.set_filters([{"can_id": 0x123, "can_mask": 0x7FF, "extended": False}])
    message = bus.recv(timeout=1.0)
    if message is None:
        raise TimeoutError("no matching frame received")
    if message.is_remote_frame or message.is_error_frame:
        raise ValueError("data frame required")
    print(hex(message.arbitration_id), message.is_fd, message.data.hex())
```

실제 Linux에서는 `python socketcan-receive.py vcan0`처럼 실행합니다. Timeout은 그 socket에 조건을 만족한 메시지가 오지 않았다는 뜻이지 모든 CAN 선로가 멈췄다는 뜻은 아닙니다. 이 수신 예제는 macOS에서 SocketCAN 실행 검증을 한 코드로 표시하지 않습니다.

## OS 독립적인 virtual 시험

Python virtual backend는 Linux vcan과 다릅니다. 같은 Python process의 같은 channel에 연결된 Bus 객체끼리 메시지를 주고받습니다. 프로세스 밖 kernel interface가 생기는 것은 아닙니다.

다음 예는 python-can 4.6.1의 [virtual backend](https://python-can.readthedocs.io/en/stable/interfaces/virtual.html)로 두 객체 사이의 FD 전달을 확인합니다. 실제 중재나 bit rate에 따른 지연 모델은 없습니다.

```python title="can-virtual-roundtrip.py"
import can

with can.Bus(interface="virtual", channel="can-series") as receiver, \
     can.Bus(interface="virtual", channel="can-series") as sender:
    message = can.Message(arbitration_id=0x123, is_extended_id=False,
                          is_fd=True, bitrate_switch=True,
                          data=[0xAA, 0xBB], check=True)
    sender.send(message)
    received = receiver.recv(timeout=1.0)
    assert received is not None
    assert received.arbitration_id == 0x123
    assert received.is_fd and received.bitrate_switch
    assert bytes(received.data) == bytes([0xAA, 0xBB])
```

이 예는 실제 라이브러리의 virtual 경로를 실행할 수 있습니다. 반면 transceiver·ACK·bus load·bus-off·hardware timestamp를 확인한 결과가 아닙니다. 다음 편에서 이 경로에 DBC 해석을 연결합니다.

## 실제 인터페이스와 Timestamp

물리 interface 설정은 해당 interface를 내린 뒤 nominal/data rate와 mode를 구성하고 다시 올리는 순서를 따릅니다. 먼저 `ip -details -statistics link show dev can0`로 지원·현재 상태를 읽습니다. USB adapter나 `slcan`처럼 별도 설정 경로가 필요한 장치도 있습니다.

수신 timestamp의 단위가 μs 또는 ns라고 정확도도 그만큼인 것은 아닙니다. Software receive 시각, controller/adapter의 hardware 시각, 애플리케이션의 처리 시각을 구분합니다. 송수신 시간 차이를 구하려면 같은 시계 기준과 동일 메시지의 대응 관계부터 확인합니다.

## 정리

- frame API와 재조립 transport API를 구분합니다.
- CAN_MTU·CANFD_MTU는 메모리 구조 크기입니다.
- software filter에는 ID뿐 아니라 frame 형식 조건도 넣습니다.
- vcan과 Python virtual backend는 다른 시험 경로입니다.
- timestamp 해상도와 실제 정확도·측정 경계를 구분합니다.

마지막 편에서는 DBC와 가상 송수신을 실행하고 실버스 디버깅의 관측 순서를 정리합니다.

## 관련 항목

- [Ch 10: J1939](/blog/embedded/protocols/can-bus/chapter10-j1939)
- [Ch 12: DBC와 디버깅](/blog/embedded/protocols/can-bus/chapter12-debugging)
- [Linux SocketCAN documentation](https://docs.kernel.org/networking/can.html)
