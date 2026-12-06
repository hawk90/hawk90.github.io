---
title: "Ch 7: CAN FD 프레임 — BRS 경계·DLC·ISO CRC"
slug: "embedded/protocols/can-bus/chapter07-can-fd-frame"
date: 2026-05-16T07:00:00
description: "RRS와 ESI의 값, sample point에서의 속도 전환, 불연속 DLC와 ISO/non-ISO CRC 차이를 확인하고 길이 mapping을 구현합니다."
series: "CAN Bus 심화"
seriesOrder: 7
tags: [can-fd, brs, esi, fdf, frame, iso, non-iso]
draft: true
topics: ["embedded", "embedded/protocols"]
---

## 한 줄 요약

> **FD의 wire DLC와 API의 byte 길이는 다릅니다. RRS는 dominant이고, BRS가 켜진 프레임은 ESI부터 이미 data timing을 사용합니다.**

CAN FD 로그에서 20 B payload를 보았다고 API의 길이 필드에 언제나 DLC 11을 넣는 것은 아닙니다. 컨트롤러와 드라이버가 쓰는 표현을 구분해야 합니다. 좌석 번호와 승객 수가 다른 것처럼, code와 length는 같은 숫자가 아닐 수 있습니다.

## Base format의 주요 필드

다음은 11 bit ID를 쓰는 FD base format의 주요 필드입니다. 고정·동적 stuff bits를 모두 펼친 선로 비트열이 아니라 필드의 개념 순서입니다. 세부 정의는 [CiA CAN FD 설명](https://www.can-cia.org/can-knowledge/can-fd-the-basic-idea)을 기준으로 합니다.

![FD base format에서 BRS sample point 뒤의 data 구간과 CRC delimiter 복귀를 표시한 개념도](/images/blog/can-bus/diagrams/ch07-can-fd-frame-detail.svg)

| 필드 | 의미·값 | 속도 구분 |
|---|---|---|
| SOF·ID | 프레임 시작과 11 bit ID | nominal |
| RRS | remote request substitution, dominant 0 | nominal |
| IDE | base format이면 dominant 0 | nominal |
| FDF | FD 형식이면 recessive 1 | nominal |
| res | reserved, dominant 0 | nominal |
| BRS | recessive이면 속도 전환 | sample point에서 전환 |
| ESI·DLC·Data·CRC | 오류 상태·길이·데이터·검사 | BRS=1이면 data timing |
| CRC delimiter | recessive 구분자 | sample point에서 nominal 복귀 |
| ACK·EOF | 수신 확인·프레임 종료 | nominal |

ESI=0은 error-active, ESI=1은 error-passive 송신자를 나타냅니다. 수신 애플리케이션이 ESI를 해석하는 것과 실제 controller가 자기 오류 상태에 따라 wire ESI를 생성하는 것은 다릅니다. Linux 예제에서 임의로 `CANFD_ESI`를 세우는 것을 일반 송신 초기화로 쓰지 않습니다.

![BRS와 CRC delimiter의 sample point에서 일어나는 두 bit timing 전환의 개념 파형](/images/blog/can-bus/diagrams/ch07-can-fd-brs-transition.svg)

그림의 전압 변화는 timing 구분을 위한 예시이며 실제 CAN_H/CAN_L 측정 파형이 아닙니다. BRS 전환을 ESI 뒤로 옮기거나 ACK까지 fast로 표시하면 실제 필드 경계와 달라집니다.

## DLC와 byte 길이

FD의 DLC 0~8은 같은 byte 수이고, 9~15는 12·16·20·24·32·48·64 B에 대응합니다. 18 B 애플리케이션 데이터를 보내려면 다음 표현 길이 20 B를 선택하고, 나머지 byte의 값과 실제 길이를 나타낼 방법을 프로토콜에서 정합니다.

다음은 DLC에서 길이로, 필요한 길이에서 수용 가능한 DLC로 변환하는 예제입니다. padding의 의미나 실제 CAN 송신은 처리하지 않습니다.

```js title="can-fd-dlc.mjs"
const lengths = [0, 1, 2, 3, 4, 5, 6, 7, 8, 12, 16, 20, 24, 32, 48, 64];
export function fdLength(dlc) {
  if (!Number.isInteger(dlc) || dlc < 0 || dlc > 15) {
    throw new RangeError('DLC 0..15 required');
  }
  return lengths[dlc];
}
export function fdDlc(requiredBytes) {
  if (!Number.isInteger(requiredBytes) || requiredBytes < 0 || requiredBytes > 64) {
    throw new RangeError('length 0..64 required');
  }
  return lengths.findIndex(length => length >= requiredBytes);
}
```

`fdDlc(18)`은 11이고 `fdLength(11)`은 20입니다. Linux `struct canfd_frame.len`은 byte 길이이며 DLC code가 아닙니다. 반면 MCU HAL의 `FDCAN_DLC_BYTES_20` 같은 상수는 API의 인코딩일 수 있으므로 숫자 20을 그대로 대입하는 것과 같다고 가정하지 않습니다.

## CRC·Stuff Count·ISO 구분

CRC는 체크섬 상자 하나로 보이지만 그 앞의 비트 삽입 규칙도 무결성에 영향을 줍니다. [CiA CRC 설명](https://www.can-cia.org/can-knowledge/cyclic-redundancy-check-crc-in-can-frames)은 ISO FD의 3 bit Gray-coded stuff count와 parity, CRC 구간의 fixed stuff bits를 구분합니다. CAN CC의 dynamic destuff 규칙을 CRC 구간 전체에 그대로 적용하는 decoder는 올바르지 않습니다.

| 데이터 필드 길이 | CRC sequence | 다항식의 지수 |
|---|---|---|
| 0~16 B | 17 bit | 17, 16, 14, 13, 11, 6, 4, 1, 0 |
| 20~64 B | 21 bit | 21, 20, 13, 11, 7, 4, 3, 0 |

다항식만 맞춘다고 완전한 FD CRC 구현이 되지는 않습니다. 초기값·입력 bit 순서·stuff bit 포함 범위와 CRC 형식까지 맞아야 합니다. 이 장은 이를 재현한 CRC 생성기나 프레임 적합성 시험 결과를 제시하지 않습니다.

Non-ISO FD에는 ISO FD의 stuff-bit counter 보호가 없습니다. [Bosch M_CAN v3.3.1의 NISO 설정](https://www.bosch-semiconductors.com/media/ip_modules/pdf_2/m_can/mcan_users_manual_v331.pdf)은 IP의 실제 설정 사례입니다. MCU HAL에서 존재 여부가 확인되지 않은 `Init.NonISOOperation` 필드를 만들지 않고, 해당 HAL의 API와 controller 설정을 확인합니다.

## 필터와 길이를 함께 확인하기

FD는 ID 필터를 지나도 실제 frame 형식과 길이를 확인해야 합니다. 같은 ID를 CC와 FD 양쪽에서 어떻게 사용할지 애플리케이션 계약으로 정합니다. 특히 수신 버퍼가 8 B인 경로로 FD frame을 전달하지 않도록 형식·길이와 복사 범위를 대조합니다.

Linux에서는 RAW socket의 FD 옵션과 interface MTU를 확인합니다. 프레임 구조체의 메모리 크기, `len`, 선로의 DLC를 서로 대체하지 않습니다. 서로 다른 크기의 서류 봉투를 같은 상자에 넣기 전에 봉투 종류부터 읽는 절차와 같습니다.

## 정리

- RRS=0이며 FD에는 remote frame이 없습니다.
- BRS sample point 뒤 ESI부터 data timing입니다.
- CRC delimiter sample point에서 nominal로 돌아갑니다.
- DLC code와 API byte 길이를 구분합니다.
- ISO/non-ISO FD는 FD frame을 교환할 때 호환되지 않습니다.

다음 편에서는 CAN XL의 길이 확장과 priority·addressing 분리를 살펴봅니다.

## 관련 항목

- [Ch 6: FD timing과 하드웨어](/blog/embedded/protocols/can-bus/chapter06-can-fd)
- [Ch 8: CAN XL](/blog/embedded/protocols/can-bus/chapter08-can-xl)
- [Linux v6.12 CAN UAPI](https://github.com/torvalds/linux/blob/v6.12/include/uapi/linux/can.h)
