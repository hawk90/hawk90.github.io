---
title: "Ch 4: CAN 중재 — 비트 순서·비선점 전송·응답 시간"
slug: "embedded/protocols/can-bus/chapter04-arbitration"
date: 2026-05-16T04:00:00
updated: 2026-12-07T09:00:00+09:00
description: "Standard·Extended와 data·remote의 실제 중재 순서를 계산하고, 높은 우선순위에도 남는 blocking·간섭·대기열을 설명합니다."
series: "CAN Bus 심화"
seriesOrder: 4
tags: [can, arbitration, csma-ca, priority, latency]
draft: true
topics: ["embedded", "embedded/protocols"]
---

## 한 줄 요약

> **중재는 ID 숫자만 비교하는 절차가 아닙니다. 선로에 나오는 중재 비트를 비교하고, 이미 시작된 프레임과 호스트 대기는 별도로 셉니다.**

두 사람이 동시에 말을 시작할 때 한쪽이 양보하더라도 다른 사람의 문장이 망가지지 않는 것이 비파괴 중재의 핵심입니다. CAN에서는 dominant 0과 recessive 1의 성질을 사용합니다. 양보한 노드는 수신을 이어가며, 중재에서 패한 사실 자체는 전송 오류가 아닙니다.

## 어느 불일치가 정상적인 양보인가

중재 중 recessive를 보냈는데 dominant가 보이면 그 노드는 양보합니다. 반대로 dominant를 보냈는데 recessive가 보인 것은 같은 의미의 정상 양보가 아닙니다. ACK slot 등 별도 예외를 제외한 영역의 불일치는 오류 검출 규칙으로 해석해야 합니다.

![동시에 송신한 두 노드가 첫 차이 비트에서 중재를 마치는 예](/images/blog/can-bus/diagrams/ch04-can-arbitration.svg)

같은 형식의 data frame에서 0x120과 0x121이 동시에 중재하면 앞의 열 비트는 같고 마지막 ID bit에서 0x120이 이깁니다. 숫자로 작은 ID가 유리하다는 요약은 이처럼 비교 조건이 같을 때 사용합니다.

| 동시에 경쟁하는 프레임 | 먼저 결정하는 비트 |
|---|---|
| Standard data 0x120 / 0x121 | 11 bit ID의 마지막 차이 |
| 같은 Standard ID의 data / remote | dominant RTR인 data |
| Standard / Extended, 같은 11 bit base | RTR/SRR 또는 IDE |
| 같은 ID·형식의 서로 다른 payload | 중재로 송신자를 구별하지 못함; 뒤의 불일치는 오류 가능 |

## 중재 key를 만드는 예제

다음은 CAN CC 프레임의 중재 비교에 필요한 비트만 만듭니다. SOF·stuffing·CRC는 포함하지 않으며, 전송 중인 프레임을 선점하는 scheduler도 아닙니다. 고정 길이의 ID와 뒤따르는 RTR/SRR/IDE 순서에 주목합니다.

```js title="can-arbitration-key.mjs"
export function arbitrationKey({ id, extended = false, remote = false }) {
  if (typeof extended !== 'boolean' || typeof remote !== 'boolean' ||
      !Number.isSafeInteger(id) || id < 0 ||
      id > (extended ? 0x1fffffff : 0x7ff)) {
    throw new RangeError('valid CAN CC identifier and format required');
  }
  const bits = (value, width) => value.toString(2).padStart(width, '0');
  if (!extended) return bits(id, 11) + Number(remote) + '0';
  const base = Math.floor(id / 0x40000);
  const extension = id % 0x40000;
  return bits(base, 11) + '11' + bits(extension, 18) + Number(remote);
}
```

동일 base `0x123`의 Standard remote와 Extended data를 비교해 봅니다. 앞의 11 bit 다음에는 둘 다 recessive 1을 내지만, IDE에서 Standard가 0, Extended가 1이 되어 Standard가 이깁니다. 반대로 Extended의 base가 0x100이고 Standard ID가 0x123이면 base 비교에서 이미 Extended 쪽이 이깁니다. **Standard가 모든 Extended보다 우선하는 것은 아닙니다.**

## 높은 우선순위도 기다리는 시간

CAN의 기본 전송은 비선점입니다. 긴급 차량도 이미 좁은 다리에 진입한 차량이 빠져나갈 때까지 기다리듯, 높은 우선순위 메시지도 진행 중인 낮은 우선순위 프레임이 끝나야 경쟁합니다. 여기에 컨트롤러 mailbox와 호스트 대기열이 추가됩니다.

| 시간 성분 | 확인할 입력 |
|---|---|
| release와 호스트 대기 | task 주기·jitter·드라이버 큐 |
| 낮은 우선순위의 blocking | 이미 시작 가능한 가장 긴 프레임 |
| 높은 우선순위 간섭 | ID·최소 도착 간격·burst·전송 시간 |
| 자기 전송 | ID 형식·data 길이·stuffing·bit rate |
| 오류와 재전송 | 허용 오류 가정·retry·복구 정책 |

[Ch 3](/blog/embedded/protocols/can-bus/chapter03-frame)의 보수 모델에서는 Standard data 8 B가 intermission 포함 최대 270 μs를 차지합니다. 같은 길이 프레임이 앞에 하나 이미 시작했다면, 단순한 blocking+self 예산은 540 μs입니다. 이것은 호스트 대기와 높은 우선순위 간섭, 오류가 없다는 **가상 예산**이며 실제 응답 시간 측정값이 아닙니다.

## WCRT와 송신 대기열

Worst-Case Response Time 분석은 메시지별 전송 시간·주기·release jitter와 비선점 간섭을 모델링합니다. 반복 계산이 수렴했다고 끝나는 것이 아니라 결과가 deadline 안에 들어가야 하며, 적용한 CAN 응답 시간 분석의 가정도 맞아야 합니다. CPU의 단순 Rate Monotonic 이용률 정리를 CAN에 바로 적용하지 않습니다.

대기열 정책은 버스 우선순위 앞의 줄 서기 규칙입니다. ID 우선 mailbox인지, 송신 요청 순서 FIFO인지에 따라 긴급 메시지가 controller 안에서 먼저 막힐 수 있습니다. STM32 bxCAN의 `TransmitFifoPriority`와 M_CAN의 Tx FIFO/Queue는 해당 MCU·IP 문서로 확인합니다. ID들을 숫자상 멀리 떨어뜨리는 것만으로 응답 시간이 개선되지는 않습니다.

버스 load가 낮아도 순간 burst는 길 수 있습니다. 반대로 load가 높다는 숫자만으로 특정 deadline 실패를 확정할 수도 없습니다. 같은 시간 창에서의 도착 패턴과 큐 정책을 기록한 뒤 메시지별로 분석합니다.

## 정리

- 중재 중 recessive→dominant 관측은 정상적인 양보입니다.
- Standard/Extended 혼합 비교에는 base ID와 SRR·IDE가 관여합니다.
- 높은 우선순위도 이미 전송 중인 프레임을 끊지 못합니다.
- 호스트와 컨트롤러 대기열도 응답 시간의 일부입니다.
- WCRT는 모델·수렴·deadline 비교를 모두 확인합니다.

다음 편은 중재 패배와 전송 오류를 구분하고 TEC·REC와 bus-off를 다룹니다.

## 관련 항목

- [Ch 3: 프레임과 stuffing](/blog/embedded/protocols/can-bus/chapter03-frame)
- [Ch 5: 오류 처리](/blog/embedded/protocols/can-bus/chapter05-error-handling)
- [Bosch CAN Specification 2.0: Arbitration](https://www.tekeye.uk/downloads/can2spec.pdf)
- [Bosch M_CAN v3.3.1: Tx FIFO/Queue](https://www.bosch-semiconductors.com/media/ip_modules/pdf_2/m_can/mcan_users_manual_v331.pdf)
