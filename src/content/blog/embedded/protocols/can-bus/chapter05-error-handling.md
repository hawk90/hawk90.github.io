---
title: "Ch 5: CAN 오류 처리 — TEC·REC·Error Passive·Bus-Off"
slug: "embedded/protocols/can-bus/chapter05-error-handling"
date: 2026-05-16T05:00:00
description: "오류 종류와 카운터 예외를 구분하고, ACK 없는 단독 노드·bus-off 복구·bxCAN ESR 진단을 근거와 함께 설명합니다."
series: "CAN Bus 심화"
seriesOrder: 5
tags: [can, error, fault-confinement, bus-off, tec, rec]
draft: true
topics: ["embedded", "embedded/protocols"]
---

## 한 줄 요약

> **오류 카운터는 단순 실패 횟수가 아닙니다. ACK 부재만 반복되는 단독 노드가 반드시 bus-off가 된다는 설명은 틀립니다.**

중재에서 양보한 노드는 고장난 노드가 아닙니다. 반면 잘못된 비트를 내거나 프레임을 계속 훼손하는 노드는 통신에 참여하는 방식을 제한해야 합니다. Fault confinement은 반복해서 발언을 방해하는 참가자의 권한을 줄이는 규칙과 비슷하지만, 물리 단락까지 해결하는 보호 회로는 아닙니다.

## 오류 종류와 관측 지점

같은 증상도 송신자와 수신자가 보는 오류가 다를 수 있습니다. CRC 오류는 수신 측 검사 결과이고 ACK 오류는 송신자가 ACK slot을 해석한 결과입니다. 오류 코드 하나를 배선 문제 하나에 곧바로 대응시키지 않습니다.

| 종류 | 핵심 관측 | 구분할 예외 |
|---|---|---|
| Bit error | 송신 비트와 버스 관측 불일치 | 중재의 양보·ACK 등 |
| Stuff error | stuffing 대상 영역의 규칙 위반 | 고정 형식 구간의 긴 recessive는 정상 |
| CRC error | 수신 CRC 불일치 | signaling 시점은 CRC 검사 규칙을 따름 |
| Form error | delimiter 등 고정 형식 위반 | 필드별 예외를 구분 |
| ACK error | 송신자가 dominant ACK를 받지 못함 | 상대 부재·silent mode·수신 실패 등 |

[Bosch CAN Specification 2.0 Part B](https://www.tekeye.uk/downloads/can2spec.pdf)의 fault confinement은 사건별 TEC·REC 변화와 예외를 정의합니다. 모든 송신 실패에 무조건 +8, 모든 수신 성공에 무조건 -1을 적용하는 카운터 emulator는 해당 규칙과 같지 않습니다. 특히 REC가 passive 범위에 있던 뒤의 성공 수신은 단순 -1로 설명되지 않습니다.

## Active·Passive·Bus-Off

TEC는 송신 오류 카운터, REC는 수신 오류 카운터입니다. 다음 임계값은 프로토콜 개념이며 MCU 레지스터에서 읽을 수 있는 bit 수와 같다고 가정하지 않습니다. 예를 들어 bus-off 임계값은 256이지만 8 bit TEC 필드에 256이 그대로 표시되는 것은 아닙니다.

![오류 카운터 임계값과 bus-off 복구 조건을 구분한 상태도](/images/blog/can-bus/diagrams/ch05-can-fault-confinement.svg)

| 상태 | 조건 | 통신 참여 |
|---|---|---|
| Error active | TEC < 128, REC < 128 | active error flag 사용 |
| Error passive | TEC ≥ 128 또는 REC ≥ 128, bus-off 아님 | passive error flag와 추가 송신 제약 |
| Bus-off | TEC ≥ 256 | 정상 CAN 송수신 참여에서 제외 |

Passive error flag는 recessive 여섯 비트라 다른 dominant 전송을 덮어쓰지 않습니다. 그렇다고 해당 노드가 아무 영향도 주지 않거나 데이터가 항상 유효하다는 뜻은 아닙니다. Bus-off 뒤 애플리케이션이 오래된 입력을 계속 쓸지는 통신 컨트롤러가 정해 주지 않습니다.

## 단독 노드의 ACK 오류

다른 active 노드가 없는 버스에서 송신하면 ACK가 없을 수 있습니다. 하지만 error-passive 송신자가 ACK 부재를 검출하고 passive flag 중 dominant도 보지 않는 경우에는 TEC 증가 예외가 적용됩니다. Bosch 문서는 이 이유만으로 시작 단계의 단독 노드가 passive는 되어도 bus-off는 되지 않는다고 명시합니다.

따라서 **몇 번 재시도하면 반드시 bus-off**라는 고정 횟수 계산을 하지 않습니다. ACK 부재 외의 bit/form 오류가 함께 있으면 다른 경로로 bus-off가 될 수 있습니다. Loopback은 소프트웨어와 컨트롤러 경로를 확인하는 거울 시험이고, 실제 배선·다른 노드의 ACK를 확인하는 시험은 아닙니다.

## Bus-Off 복구의 시간 조건

복구 허용에는 **연속 recessive 11 bit인 구간을 128회 관측**하는 조건이 있습니다. 1408 bit 전체가 끊김 없이 recessive여야 한다는 뜻과 다릅니다. 실제 재시작은 컨트롤러의 동작과 소프트웨어 정책도 따릅니다.

500 kbit/s에서 단순 bit-time 환산은 `128 × 11 / 500000 = 2.816 ms`입니다. 이 계산은 idle 관측에 필요한 시간 척도이지 오류 발생부터 애플리케이션 정상 복귀까지의 보장 시간이 아닙니다. Linux의 `restart-ms` 설정도 이 물리적 bit-time 조건과 동일한 타이머가 아닙니다.

[Bosch M_CAN v3.3.1](https://www.bosch-semiconductors.com/media/ip_modules/pdf_2/m_can/mcan_users_manual_v331.pdf)의 bus-off와 ECR·PSR 설명처럼 IP별 제어 절차를 확인합니다. 소프트웨어가 상태를 clear했다고 배선이나 clock 설정이 고쳐지는 것은 아닙니다. 재시작 횟수·간격과 실패 시 처리 정책을 정하고 원래 오류 기록을 보존합니다.

## bxCAN ESR의 값을 보존하는 예제

진단 register를 다른 시각에 여러 번 읽으면 서로 다른 사건의 값이 섞일 수 있습니다. 다음 함수는 **이미 한 번 읽은 STM32 bxCAN ESR 값**에서 필드만 추출합니다. FDCAN/M_CAN에는 이 레지스터 배치를 적용하지 않습니다. LEC를 `bool`로 저장하면 0~7 코드가 0/1로 사라집니다.

```c title="bxcan-esr-decode.c"
#include <stdint.h>
#include <stdbool.h>

struct bxcan_status {
    uint8_t tec, rec, lec;
    bool passive, bus_off;
};

struct bxcan_status decode_bxcan_esr(uint32_t esr) {
    return (struct bxcan_status) {
        .tec = (uint8_t)(esr >> 16),
        .rec = (uint8_t)(esr >> 24),
        .lec = (uint8_t)((esr >> 4) & 7u),
        .passive = (esr & (1u << 1)) != 0,
        .bus_off = (esr & (1u << 2)) != 0,
    };
}
```

필드 위치는 [STM32F4 CMSIS의 ESR mask 정의](https://github.com/STMicroelectronics/cmsis-device-f4/blob/v2.6.10/Include/stm32f407xx.h)를 기준으로 합니다. 예를 들어 합성값 `0x05800032`는 TEC=128, REC=5, LEC=3, passive=true, bus_off=false로 풀립니다. 실제 보드에서 읽은 결과는 아닙니다.

## 오류를 좁히는 기록

| 함께 기록할 것 | 판단에 주는 도움 |
|---|---|
| 시각·controller 상태·TEC/REC | 일시적 사건과 반복 누적을 구분 |
| LEC와 error frame | 마지막 코드와 전체 사건 수를 구분 |
| bit timing·mode·상대 노드 | ACK 부재와 timing 실패 가설 비교 |
| CAN_H/CAN_L·RXD 파형 | 전기 문제와 소프트웨어 해석 분리 |
| 재시작과 입력 유효성 | 통신 복귀와 애플리케이션 복귀 구분 |

Fault confinement이 있다고 모든 결함이 격리되지는 않습니다. 트랜시버가 버스를 dominant로 붙잡거나 배선이 단락되면 논리적인 송신 중단만으로 회복되지 않을 수 있습니다. 컨트롤러의 상태와 물리 계층을 함께 확인합니다.

## 정리

- 중재 패배와 통신 오류를 구분합니다.
- TEC·REC에는 사건별 증가·감소 예외가 있습니다.
- 단독 노드의 ACK 부재만으로 bus-off를 단정하지 않습니다.
- 복구의 bit 관측 조건과 소프트웨어 재시작 정책은 별개입니다.
- 오류 register는 원래 값과 시각을 보존합니다.

다음 편은 CAN FD의 두 timing 설정과 하드웨어 지원 조건을 다룹니다.

## 관련 항목

- [Ch 4: CAN 중재](/blog/embedded/protocols/can-bus/chapter04-arbitration)
- [Ch 6: CAN FD](/blog/embedded/protocols/can-bus/chapter06-can-fd)
- [Ch 12: 디버깅 기록](/blog/embedded/protocols/can-bus/chapter12-debugging)
