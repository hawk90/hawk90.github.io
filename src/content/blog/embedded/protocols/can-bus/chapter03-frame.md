---
title: "Ch 3: CAN CC 프레임 — 필드·Bit Stuffing·ACK의 의미"
slug: "embedded/protocols/can-bus/chapter03-frame"
date: 2026-05-16T03:00:00
updated: 2026-12-07T09:00:00+09:00
description: "Standard·Extended와 data·remote 형식을 구분하고, stuffing 예제와 프레임 길이 계산으로 ACK·CRC가 보장하는 범위를 설명합니다."
series: "CAN Bus 심화"
seriesOrder: 3
tags: [can, frame, standard-id, extended-id, bit-stuffing, crc]
draft: true
topics: ["embedded", "embedded/protocols"]
---

## 한 줄 요약

> **프레임 형식, 실제 선로 비트열, 컨트롤러가 전달하는 payload는 서로 다릅니다. ACK는 애플리케이션의 처리 완료 응답이 아닙니다.**

캡처 도구에 ID와 데이터만 보인다고 그 두 항목만 선로에 흐르는 것은 아닙니다. 컨트롤러는 SOF·CRC·ACK 등을 처리하고 소프트웨어에는 해석된 프레임을 전달합니다. 편지의 봉투와 우편 운송 표시가 본문과 구별되는 것처럼, 각 계층의 관측 범위를 나눠야 합니다.

## 네 종류와 두 ID 형식

CAN CC의 프레임 종류는 data·remote·error·overload입니다. Standard(11 bit ID)와 Extended(29 bit ID)는 data/remote 프레임의 형식 구분입니다. Standard data와 Extended data를 따로 세어 프레임 종류가 다섯이라고 외우면 두 축이 섞입니다.

| 종류 | 용도 | 구분할 점 |
|---|---|---|
| Data | payload 전달 | Standard 또는 Extended |
| Remote | 같은 ID 데이터 요청 | RTR=1, data field 없음 |
| Error | 오류 알림 | active/passive flag 구분 |
| Overload | interframe 구간의 특수 상황 | 일반적인 소프트웨어 flow control이 아님 |

![Standard data frame과 뒤따르는 intermission의 개념 배치](/images/blog/can-bus/diagrams/ch03-can-frame.svg)

Standard data에서는 SOF 1, ID 11, RTR 1, IDE 1, r0 1, DLC 4, data 0~64, CRC sequence 15, CRC delimiter 1, ACK slot 1, ACK delimiter 1, EOF 7 bit가 이어집니다. stuffing 전 SOF~EOF는 `44 + 8N` bit이고, intermission 3 bit까지 세면 `47 + 8N`입니다. Intermission은 EOF 뒤의 구간이지 프레임의 마지막 필드는 아닙니다.

Extended 형식은 11 bit base ID 뒤에 SRR·IDE와 18 bit extension이 이어집니다. 같은 base ID로 중재할 때 Standard가 유리한 이유는 [Ch 4](/blog/embedded/protocols/can-bus/chapter04-arbitration)에서 비트 순서로 확인합니다. 단순히 11 bit 숫자와 29 bit 숫자를 크기 비교하지 않습니다.

## DLC·CRC·ACK를 따로 읽기

CAN CC의 data field는 최대 8 B입니다. 네 비트 DLC와 데이터 바이트 수는 별개 표현이며, DLC 9~15도 CC에서는 최대 8 B를 나타냅니다. Linux API의 `len`과 원래 DLC를 보존하는 `len8_dlc` 구분은 [UAPI 헤더](https://github.com/torvalds/linux/blob/v6.12/include/uapi/linux/can.h)에서 확인할 수 있습니다.

[CiA CRC 설명](https://www.can-cia.org/can-knowledge/cyclic-redundancy-check-crc-in-can-frames)의 CAN CC 다항식은 CRC-15입니다. CRC는 전송 비트의 오류를 검출하는 수단이며 데이터의 단위·의미·신선도를 검사하지 않습니다. 맞는 철자로 쓴 문장도 내용이 틀릴 수 있는 것과 같습니다.

수신 컨트롤러는 정상 수신한 프레임에 ACK를 보낼 수 있습니다. 하드웨어 acceptance filter가 애플리케이션에 전달할 ID를 걸러도 그것이 곧 ACK 대상 필터는 아닙니다. 따라서 ACK 한 번으로 특정 수신자나 특정 애플리케이션의 처리를 증명하지 않습니다.

## Bit Stuffing을 직접 따라가기

별도의 clock 선이 없으므로 일정한 edge가 있어야 수신기가 동기를 유지하기 쉽습니다. CAN CC는 SOF부터 CRC sequence까지 같은 값이 다섯 번 연속되면 반대 비트를 삽입합니다. 삽입한 비트도 다음 연속 길이에 영향을 줍니다. CRC delimiter 이후의 고정 형식 영역에는 이 동적 stuffing 규칙을 적용하지 않습니다.

![같은 비트 다섯 개 뒤에 반대 비트를 삽입하는 CAN CC stuffing 예](/images/blog/can-bus/diagrams/ch03-can-bit-stuffing.svg)

다음 함수는 **이미 만들어진 stuffing 대상 비트열**을 변환합니다. CRC 계산기나 전체 CAN 프레임 생성기는 아닙니다.

```js title="can-cc-stuff.mjs"
export function stuffBits(bits) {
  if (typeof bits !== 'string' || !/^[01]*$/.test(bits)) {
    throw new TypeError('binary string required');
  }
  let result = '', previous = '', run = 0;
  for (const bit of bits) {
    result += bit;
    run = bit === previous ? run + 1 : 1;
    previous = bit;
    if (run === 5) {
      previous = bit === '0' ? '1' : '0';
      result += previous;
      run = 1;
    }
  }
  return result;
}
```

| 입력 | 출력 | 추가 비트 |
|---|---|---:|
| `00000` | `000001` | 1 |
| `11111` | `111110` | 1 |
| `010101` | `010101` | 0 |

8 B Standard data의 stuffing 대상 길이는 SOF~CRC sequence의 `34 + 64 = 98` bit입니다. 첫 stuff 뒤에는 삽입 비트와 데이터 네 비트로 다음 다섯 개 연속을 만들 수 있으므로, 단순한 보수 상한은 `floor((98 - 1)/4) = 24`개입니다. 따라서 intermission 포함 `111 + 24 = 135` bit, 500 kbit/s에서 270 μs를 **이 길이 모델의 상한**으로 잡을 수 있습니다. CRC와 고정 필드가 제한하는 실제 가능한 최대 패턴을 모두 탐색한 값은 아닙니다.

## 필터와 오류 프레임

필터는 애플리케이션으로 넘길 프레임을 줄이는 우편 분류함과 같습니다. MCU별 필터 레지스터가 다르고, SocketCAN의 socket filter는 Linux 수신 경로의 소프트웨어 필터입니다. 둘을 같은 기능 위치로 설명하지 않습니다.

오류 감지 시 error-active 노드의 flag는 dominant 6 bit, error-passive 노드의 flag는 recessive 6 bit입니다. CRC 오류의 signaling 시점 같은 세부 예외도 있으므로 모든 오류가 감지 즉시 똑같은 비트를 보낸다고 요약하지 않습니다. [Bosch CAN Specification 2.0, Part B의 error signaling과 fault confinement](https://www.tekeye.uk/downloads/can2spec.pdf)을 기준으로 다음 편들에서 중재와 오류를 구분합니다.

## 정리

- 프레임 종류와 Standard/Extended 형식은 별개입니다.
- Standard data의 `47 + 8N`에는 intermission 3 bit가 들어 있습니다.
- stuffing은 동적 비트 삽입이며 CRC delimiter 이후에는 적용하지 않습니다.
- ACK는 대상 애플리케이션의 처리 완료 응답이 아닙니다.
- payload 캡처만으로 선로 비트 수를 그대로 세지 않습니다.

다음 편에서는 같은 시각 송신한 프레임이 어떤 비트에서 중재를 마치는지 확인합니다.

## 관련 항목

- [Ch 2: 물리 계층과 timing](/blog/embedded/protocols/can-bus/chapter02-physical)
- [Ch 4: 중재와 응답 시간](/blog/embedded/protocols/can-bus/chapter04-arbitration)
- [Ch 5: 오류 상태](/blog/embedded/protocols/can-bus/chapter05-error-handling)
