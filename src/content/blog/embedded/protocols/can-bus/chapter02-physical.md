---
title: "Ch 2: CAN 물리 계층 — 차동 신호·종단·Bit Timing"
slug: "embedded/protocols/can-bus/chapter02-physical"
date: 2026-05-16T02:00:00
updated: 2026-12-07T09:00:00+09:00
description: "고속 CAN의 트랜시버와 종단·분기선 조건을 구분하고, 42 MHz·80 MHz 예제로 bit rate와 sample point를 계산합니다."
series: "CAN Bus 심화"
seriesOrder: 2
tags: [can, physical-layer, differential, termination, bit-timing, transceiver]
draft: true
topics: ["embedded", "embedded/protocols"]
---

## 한 줄 요약

> **bit rate가 같아도 전파·트랜시버 지연과 sample point 여유가 맞아야 통신합니다. 종단과 전압은 해당 물리 계층의 조건으로 확인합니다.**

컨트롤러가 올바른 프레임을 생성해도 반사된 신호를 잘못 샘플링하면 오류가 납니다. 이 장은 가장 흔한 고속 2선 CAN을 대상으로 전기 신호와 시간 설정을 연결합니다. 저속 fault-tolerant CAN이나 다른 물리 계층에 같은 전압·종단을 그대로 적용하지 않습니다.

## TXD/RXD와 CAN_H/CAN_L

컨트롤러는 논리 비트를 만들고 트랜시버가 버스 전압으로 변환합니다. 통역사가 문장을 다른 언어로 바꾸듯 두 인터페이스의 역할이 다릅니다. MCU TXD는 트랜시버 TXD에, 트랜시버 RXD는 MCU RXD에 연결합니다.

![컨트롤러의 논리 핀과 차동 버스 사이에 놓이는 트랜시버](/images/blog/can-bus/diagrams/ch02-can-transceiver.svg)

5 V 계열 고속 트랜시버의 대표적인 정상 동작 예는 다음과 같습니다. 수신 임계값·허용 common-mode 범위·전원 조건은 부품 데이터시트로 확인합니다.

| 상태 | 논리값 | CAN_H·CAN_L의 대표적 관계 |
|---|---:|---|
| Dominant | 0 | CAN_H 약 3.5 V, CAN_L 약 1.5 V, 차이 약 2 V |
| Recessive | 1 | 두 선 약 2.5 V, 차이 약 0 V |

![두 선의 전압차로 dominant와 recessive를 구분하는 개념도](/images/blog/can-bus/diagrams/ch02-can-differential.svg)

버스에서 dominant가 recessive를 덮는 성질이 중재를 가능하게 합니다. 다만 CAN을 I²C처럼 단순한 open-drain 회로로 해석하지 않습니다. 차동 신호는 공통 잡음에 유리하지만, 두 선의 차이가 같다고 입력 전압 범위를 무한히 벗어나도 된다는 뜻은 아닙니다.

[NXP TJA1051 데이터시트](https://www.nxp.com/docs/en/data-sheet/TJA1051.pdf)의 VCC와 특정 suffix의 VIO를 구분해 보세요. VIO가 MCU 논리 전압에 맞는 것과 버스측 VCC 요구를 만족하는 것은 별개입니다. 절연 소자를 추가할 때는 절연 전원과 추가 전파 지연도 계산에 포함합니다.

## 종단과 분기선

전송선 끝에서 되돌아오는 반사는 복도 끝의 메아리와 비슷합니다. 고속 CAN 기본 선형 배선에서는 양 끝을 케이블 특성 임피던스에 맞춰 종단합니다. 중간 노드마다 120 Ω을 추가하는 구조가 아닙니다.

[TI SLLA270](https://www.ti.com/lit/an/slla270/slla270.pdf)의 종단·stub·loop delay 설명을 기준으로, 기본 120 Ω 종단 둘의 무전원 병렬 저항은 약 60 Ω입니다. 약 120 Ω이면 한 종단 누락을, 약 40 Ω이면 세 종단을 의심할 수 있습니다. 다른 회로 경로와 스위치형 종단이 있으면 이 단순 모델과 달라집니다.

![60 Ω 두 개와 중간점 커패시터를 사용하는 split termination 예](/images/blog/can-bus/diagrams/ch02-can-split-termination.svg)

Split termination은 60 Ω 두 개로 합계 120 Ω을 만들고 중간점에 커패시터를 연결하는 방식입니다. 그림의 커패시터값은 회로 예이며 모든 보드의 정답이 아닙니다. 분기선은 짧게 하고, 허용 길이는 edge·케이블·트랜시버·배선 조건으로 검토합니다. bit rate 하나에 보편적인 최대 거리와 stub 길이를 대응시키지 않습니다.

## Bit Timing을 계산하기

비트 안에서 언제 읽을지 정하는 것이 sample point입니다. 사진의 셔터를 너무 일찍 누르면 신호가 아직 안정되지 않았고, 너무 늦으면 다음 경계에 가까워집니다. CAN 컨트롤러는 시간을 TQ(Time Quantum)로 나누어 이 위치를 설정합니다.

![Sync·Propagation·Phase segment와 sample point의 관계](/images/blog/can-bus/diagrams/ch02-can-sample-point.svg)

TSEG1을 PROP_SEG와 PHASE_SEG1의 합으로 쓰는 모델에서는 다음과 같습니다. 아래 prescaler는 **실제 분주 비율**이며 레지스터에 저장되는 값이 아닙니다.

- TQ 시간 = prescaler / CAN kernel clock
- 비트당 TQ = 1 + TSEG1 + TSEG2
- bit rate = CAN kernel clock / (prescaler × 비트당 TQ)
- sample point = (1 + TSEG1) / 비트당 TQ

다음 함수는 산술만 확인합니다. 컨트롤러별 segment 범위·SJW·발진기 허용 오차를 검사하는 설정 도구는 아닙니다.

```js title="can-bit-timing.mjs"
export function bitTiming(clockHz, prescaler, tseg1, tseg2) {
  if (![clockHz, prescaler, tseg1, tseg2].every(
      value => Number.isSafeInteger(value) && value > 0)) {
    throw new RangeError('positive integer timing values required');
  }
  const total = 1n + BigInt(tseg1) + BigInt(tseg2);
  const divisor = BigInt(prescaler) * total;
  if (BigInt(clockHz) % divisor !== 0n) {
    throw new RangeError('this example requires an exact integer bit rate');
  }
  return {
    bitrate: Number(BigInt(clockHz) / divisor),
    samplePoint: Number(1n + BigInt(tseg1)) / Number(total),
  };
}
```

| CAN clock | prescaler | TSEG1 / TSEG2 | bit rate | sample point |
|---|---:|---|---:|---:|
| 42 MHz | 6 | 11 / 2 | 500 kbit/s | 12/14 ≈ 85.714% |
| 80 MHz | 10 | 13 / 2 | 500 kbit/s | 14/16 = 87.5% |

두 노드의 설정을 비교할 때는 같은 bit rate뿐 아니라 전파와 재동기화 여유를 확인합니다. 위 두 행은 산술 예이며 서로 다른 노드의 timing 조합에 대한 통신 합격 결과가 아닙니다.

## MCU에 설정을 옮길 때

같은 산술도 API와 레지스터 표현은 다를 수 있습니다. 예를 들어 STM32 bxCAN HAL은 `CAN_BS1_*` 같은 상수를 쓰며, M_CAN 계열 설정과 같은 구조체가 아닙니다. MCU의 clock tree와 CAN kernel clock을 먼저 확인한 뒤 변환합니다.

같은 버스의 노드가 sample point 수치까지 반드시 일치해야 하는 규칙은 아닙니다. 서로의 bit rate와 timing 허용 범위를 만족해야 합니다. SJW는 재동기화로 조정할 수 있는 폭이지 통신 속도를 바꾸는 설정이 아닙니다.

## 확인하는 순서

먼저 전원·standby/silent 핀·TXD/RXD를 확인합니다. 다음으로 무전원에서 종단과 도통을 확인하고 파형과 bit timing을 봅니다. 로직 분석기의 decode 결과만으로는 common-mode·반사·상승 시간을 판단할 수 없습니다.

| 증상 | 다음에 남길 증거 |
|---|---|
| 전혀 수신하지 못함 | RXD 변화, nominal rate, 컨트롤러 상태 |
| 속도를 높이면 실패 | 분기선·파형·loop delay와 timing 여유 |
| 특정 연결에서만 실패 | 종단 위치·접지·부품 suffix·전원 조건 |
| loopback만 성공 | 외부 트랜시버·배선과 다른 노드의 ACK |

## 정리

- 차동 전압과 common-mode 범위를 함께 확인합니다.
- 기본 고속 CAN에서는 양 끝 종단과 짧은 분기선이 출발점입니다.
- bit rate와 sample point는 같은 설정값이 아닙니다.
- prescaler·segment의 API 표현과 실제 분주 비율을 구분합니다.
- loopback은 배선과 외부 ACK를 검증하지 않습니다.

다음 편은 프레임의 필드·bit stuffing·ACK를 다룹니다.

## 관련 항목

- [Ch 1: CAN의 계층](/blog/embedded/protocols/can-bus/chapter01-overview)
- [Ch 3: CAN CC 프레임](/blog/embedded/protocols/can-bus/chapter03-frame)
- [TI: Controller Area Network Physical Layer Requirements](https://www.ti.com/lit/an/slla270/slla270.pdf)
