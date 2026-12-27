---
title: "전력 최적화 — WFI 경합과 절전 전환 비용 검증"
slug: "embedded/modern-recipes/part8-11-power-optimization"
date: 2026-04-17T09:10:00
description: "QEMU Cortex-M3에서 이벤트 확인과 WFI 사이의 경합을 재현하고, 진입·대기·복귀 시간을 모두 포함한 전하·에너지 예산으로 절전 상태를 비교합니다."
series: "Modern Embedded Recipes"
seriesOrder: 99
tags: [recipes, performance, power]
topics: ["embedded"]
---

## 쉬게 하기 전에 깨울 수 있어야 합니다

[8-10 코드 크기 최적화](/blog/embedded/modern-recipes/part8-10-code-size-optimization)에서는 최종 이미지와 실행 경로를 확인했습니다. 전력 최적화에서는 일을 하지 않는 동안 CPU를 쉬게 하되, 새 일이 생기면 제때 처리하는 경로가 필요합니다. 단순히 대기 명령을 넣거나 가장 낮은 대기 전류를 고르는 것만으로는 이 조건이 충족되지 않습니다.

이 글은 두 질문을 실행 예제로 확인합니다. **대기 직전에 일이 들어와도 놓치지 않는가, 더 깊은 절전 상태의 전환 비용을 회수할 시간이 있는가**입니다. 첫 질문은 QEMU 11.1.4의 Cortex-M3 모델로, 두 번째는 가정한 상태별 전류·시간·전압을 계산하는 코드로 검증합니다. QEMU의 인터럽트 관측을 전류·전력·실물 복귀 지연 측정으로 바꾸어 읽지 않습니다.

## 이벤트 확인과 WFI 사이의 빈틈

WFI(Wait For Interrupt)는 인터럽트 등을 기다리도록 하는 명령입니다. [CMSIS의 WFI 설명](https://arm-software.github.io/CMSIS_6/latest/Core/group__intrinsic__CPU__gr.html)은 처리 가능한 인터럽트, PRIMASK로 마스킹된 인터럽트의 pending 진입, 디버그 진입 요청을 복귀 조건으로 듭니다. pending은 요청이 들어와 처리를 기다리는 상태입니다. WFI 자체가 특정 MCU의 Stop 모드나 소비 전류를 지정하지는 않습니다.

다음 순서라면 일을 알리는 플래그가 이미 1인데 CPU가 다시 기다릴 수 있습니다. 플래그를 0으로 읽은 직후 인터럽트 처리기가 실행돼 1을 쓰고 끝났다면, 뒤의 WFI 시점에는 그 인터럽트가 더 이상 pending이 아닐 수 있기 때문입니다.

1. 메인 코드가 `work_ready == 0`을 읽습니다.
2. IRQ(Interrupt Request)가 들어와 처리기가 `work_ready = 1`로 만듭니다.
3. 메인 코드가 WFI를 실행하고 다른 깨우기 원인을 기다립니다.

이 빈틈을 막는 아래 `idle-once.c`는 **단일 Cortex-M3, 권한 있는 Thread 모드의 베어메탈 예제**입니다. Thread 모드는 일반 프로그램이 실행되는 문맥입니다. [PRIMASK](https://arm-software.github.io/CMSIS_6/latest/Core/group__Core__Register__gr.html)는 설정 가능한 우선순위의 예외가 처리기에 진입하지 못하게 하는 마스크이며, 요청이 pending이 되는 것까지 막지는 않습니다.

```c title="idle-once.c"
#include <stdint.h>

extern volatile uint32_t work_ready;
#ifdef IDLE_TEST_INJECT
extern void inject_irq0(void);
#endif

void idle_once(void) {
    uint32_t saved;
    __asm__ volatile("mrs %0, primask\ncpsid i" : "=r"(saved) :: "memory");
    if (work_ready == 0) {
#ifdef IDLE_TEST_INJECT
        inject_irq0();
#endif
        __asm__ volatile("dsb\nwfi\nisb" ::: "memory");
    }
    __asm__ volatile("msr primask, %0\nisb" :: "r"(saved) : "memory");
}
```

마스크를 저장하고 처리기 진입을 막은 뒤 플래그를 다시 봅니다. 그 뒤 요청이 들어오면 pending으로 남아 WFI를 깨울 수 있고, 마스크를 원래 값으로 돌린 뒤 처리기가 실행됩니다. `DSB`(Data Synchronization Barrier)는 앞선 명시적 메모리 접근의 완료를 기다리고, `ISB`(Instruction Synchronization Barrier)는 명령 실행 문맥을 동기화하는 장벽입니다. 빈 컴파일러 장벽이나 `volatile` 플래그만으로 이 처리기 진입 순서를 대신하지 않습니다.

`IDLE_TEST_INJECT`는 경계 시점에 IRQ를 넣는 시험 빌드 옵션입니다. 일반 빌드에서는 해당 호출이 없습니다. 이 함수는 한 번의 대기를 시도할 뿐이며, 복귀했다고 유용한 일이 있다고 보장하지 않습니다. 호출자는 플래그를 다시 검사하고, 실제 이벤트를 소비하거나 지울 때의 경쟁도 설계해야 합니다. 이 예제는 처리기가 0을 1로 바꾸는 플래그에 한정하며 여러 이벤트를 세거나 멀티코어를 동기화하는 구현이 아닙니다.

## QEMU에서 기다림의 차이를 확인하기

저장소 루트에서 다음 명령을 실행합니다. Arm GNU 툴체인과 `qemu-system-arm`, Node.js가 필요합니다. 검증 스크립트는 위 모듈과 뒤의 에너지 계산 모듈을 그대로 추출하며, 시작 코드·벡터·시험 드라이버·결과를 작업 폴더에 남깁니다.

```bash
POWER_REVIEW_WORK=/tmp/power-review \
node scripts/verify-modern-recipes-power.mjs
```

실행 대상은 QEMU의 `mps2-an385` Cortex-M3 모델입니다([QEMU MPS2 문서](https://www.qemu.org/docs/master/system/arm/mps2.html)). IRQ 0을 소프트웨어로 pending 상태에 넣고, 별도의 SysTick 타이머를 구조용 깨우기로 둡니다. 마스크를 막는 명령만 제거한 비교 빌드와 원래 빌드를 같은 주입 조건으로 실행합니다. 비교 빌드는 잘못된 순서의 재현용이며 적용 코드가 아닙니다.

Arm GNU 14.2.Rel1에서 빌드하고 QEMU 11.1.4에서 얻은 결과입니다. ‘구조 타이머’는 시험이 끝없이 기다리지 않도록 둔 별도의 깨우기 원인입니다.

| 경로·시험 조건 | 복귀 뒤 작업 플래그 | 작업 IRQ 실행 횟수 | 구조 타이머 실행 횟수 |
|---|---:|---:|---:|
| 보호 없음·확인 직후 IRQ 주입 | 1 | 1 | 1 |
| 보호함·같은 IRQ 주입 | 1 | 1 | 0 |
| 보호함·시작부터 작업 있음 | 1 | 0 | 0 |
| 보호함·타이머만 발생 | 0 | 0 | 1 |

작업 플래그가 이미 1인 경우에는 대기와 시험 주입을 건너뛰었습니다. 일반 빌드는 시험 주입 함수 없이도 대상용 오브젝트로 컴파일되는지 별도로 확인합니다.

보호한 경로에서는 IRQ 처리기가 WFI 전에 실행을 끝내지 않으므로 추가 타이머를 기다리지 않았습니다. 타이머만으로 복귀한 경우에는 작업 플래그가 여전히 0이어서, 복귀와 유용한 작업 발생이 다른 사건이라는 점도 확인할 수 있습니다. 진입 시 PRIMASK가 이미 1인 시험에서는 그 값을 보존하고, 호출자가 마스크를 풀기 전까지 작업 처리기가 실행되지 않는지도 검사합니다.

이 시험은 인터럽트 순서의 확인입니다. 실제 보드의 전류 감소량, Stop 진입·복귀, 주변장치 클록 차단은 실행하지 않았습니다. RTOS(Real-Time Operating System)에서는 스케줄러와 포트가 대기·틱 보정을 관리하므로 이 함수를 idle hook에 그대로 추가하지 않습니다. 틱리스(tickless) 경로와 훅의 역할은 [실전 RTOS의 Tickless](/blog/embedded/rtos/practical-internals/part2-09-tickless) 및 [FreeRTOS 저전력 지원](https://www.freertos.org/Documentation/02-Kernel/02-Kernel-features/07-Lower-power-support)으로 이어집니다.

## 한 주기의 시간을 빠짐없이 에너지 예산에 넣기

안전하게 기다릴 수 있어도 깊은 절전 상태가 항상 유리한 것은 아닙니다. 진입·복귀 동안 쓰는 전류와 그 시간만큼 줄어든 대기 시간을 함께 계산해야 합니다. 같은 주기를 비교하면서 전환 비용만 더하고 원래 대기 시간을 그대로 두면, 한 주기보다 긴 시간을 계산한 셈이 됩니다.

다음은 **특정 MCU의 대표값이 아닌 가정 입력**입니다. 비교 주기는 1초이고, 작업은 두 경로 모두 2 ms·5,000 µA입니다. 얕은 대기 전류는 5 µA, 깊은 대기 전류는 1 µA로 가정합니다. 얕은 경로의 추가 전환 비용은 0으로 가정합니다. 깊은 경로는 진입 0.5 ms와 복귀 1.5 ms 동안 각각 10,000 µA를 쓰며, 그만큼 대기가 998 ms에서 996 ms로 줄어듭니다. 측정 경계의 전압은 모두 3 V입니다.

![1초의 얕은 대기 경로가 작업 2 ms와 대기 998 ms로, 깊은 경로가 작업 2 ms·진입 0.5 ms·대기 996 ms·복귀 1.5 ms로 나뉘어 전환 시간을 포함해 같은 주기를 구성하는 비교](/images/blog/modern-recipes/diagrams/part8-11-energy-budget.svg)

그림의 상자는 어떤 구간을 한 번씩 셌는지 보여 줍니다. 상자 폭은 시간이나 전류에 비례하지 않으며 각 라벨의 수치를 계산에 사용합니다. 각 구간의 전류와 시간으로 전하를 구하고, 여기에 해당 구간의 전압을 곱해 에너지를 구합니다.

$$Q = \sum_i I_i t_i, \qquad E = \sum_i V_i I_i t_i, \qquad I_{\mathrm{avg}} = Q/T$$

단위가 µA와 초이면 전하는 µC(마이크로쿨롱), 전압이 V이면 에너지는 µJ(마이크로줄)입니다. 전압이 구간마다 다르면 평균 전류에 임의의 한 전압을 곱하는 대신 각 구간의 에너지를 합칩니다. 아래 `budget.mjs`는 Node.js에서 실행하는 전체 파일입니다. `segments`는 구간 객체의 배열이고 각 객체의 `durationUs`·`currentUa`·`voltageV`는 각각 µs·µA·V 단위의 숫자입니다.

```js title="budget.mjs"
export function budget(periodUs, segments) {
    if (!Number.isSafeInteger(periodUs) || periodUs <= 0 ||
        !Array.isArray(segments) || segments.length === 0)
        throw new RangeError('invalid period or segments');
    let usedUs = 0, chargeUc = 0, energyUj = 0;
    for (const s of segments) {
        if (!s || !Number.isSafeInteger(s.durationUs) || s.durationUs < 0 ||
            ![s.currentUa, s.voltageV].every(v => Number.isFinite(v) && v >= 0))
            throw new RangeError('invalid segment');
        usedUs += s.durationUs;
        const q = s.currentUa * (s.durationUs / 1e6);
        chargeUc += q;
        energyUj += s.voltageV * q;
    }
    if (!Number.isSafeInteger(usedUs) || usedUs !== periodUs ||
        !Number.isFinite(chargeUc) || !Number.isFinite(energyUj))
        throw new RangeError('time budget mismatch or overflow');
    return {chargeUc, energyUj, averageUa: chargeUc / (periodUs / 1e6)};
}
```

이 함수는 각 구간의 전류가 일정하다고 가정하는 계산 모델입니다. 시간 합이 주기보다 짧거나 길면 거절하므로, 전환 시간을 더한 뒤 원래 대기 시간을 그대로 둔 입력을 걸러낼 수 있습니다. 실제 측정 자료라면 구간을 어떻게 나눴는지와 빠진 전류 변화가 없는지도 별도로 확인합니다.

검증 스크립트가 위 입력으로 계산한 값입니다. 같은 주기의 얕은 경로와 깊은 경로를 비교하며, 10초 행은 애플리케이션이 그 주기를 허용하는 별도 조건입니다.

| 가정 주기·경로 | 주기당 전하 | 평균 전류 | 주기당 에너지 |
|---|---:|---:|---:|
| 1초·얕은 대기 | 14.99 µC | 14.99 µA | 44.97 µJ |
| 1초·깊은 대기 | 30.996 µC | 30.996 µA | 92.988 µJ |
| 10초·얕은 대기 | 59.99 µC | 5.999 µA | 179.97 µJ |
| 10초·깊은 대기 | 39.996 µC | 3.9996 µA | 119.988 µJ |

시간 합의 누락·초과, 음수 전류·전압, 유한하지 않은 값, 너무 짧은 주기는 검사에서 거절합니다. 전압이 다른 두 구간을 넣는 시험도 실행해 구간별 에너지를 합산하는지 확인했습니다.

깊은 상태의 대기 전류가 작아도 1초 주기에서는 전환 비용을 회수하지 못합니다. 애플리케이션이 10초 주기를 허용하는 조건에서는 같은 작업을 한 번 끝낸 뒤 회수할 시간이 길어져 결론이 뒤집힙니다. 이 두 가정 모델의 전하는 주기 5.0015초에서 같아지며, 그 직전과 직후에서 유불리가 바뀝니다. 모두 보드의 전류 측정값이 아닙니다.

## 보드에 적용할 때 남길 증거

전하 예산의 입력은 같은 측정 지점에서 얻어야 합니다. MCU 전원 레일의 전류, 보드 입력단의 전류, 여러 부품의 서로 다른 전압을 한 경계의 값처럼 섞지 않습니다. 전원 변환 손실과 외부 센서·무선 회로가 포함됐는지를 기록하고, 배터리 수명은 유효 용량·부하·온도·자가 방전까지 별도로 평가합니다.

| 바꾸려는 것 | 고정할 조건과 추가 증거 |
|---|---|
| 대기 상태 | 정확한 부품·보존 메모리·깨우기 원인·복귀 지연과 작업 마감 시각 |
| 주변장치 클록 차단 | 진행 중 전송의 종료·인터럽트와 DMA 의존성·복원 뒤 동작 |
| 전압·주파수 | 동일 입력의 작업 완료시간·전환 에너지·클록과 전압의 허용 조합 |
| 측정 장비 | 측정 지점·샘플 간격·범위 전환·잡음 수준·짧은 전류 변화 포착 |

DVFS(Dynamic Voltage and Frequency Scaling)는 전압과 주파수를 조절하는 기법입니다. 주파수를 낮춰 작업이 길어지면 총 에너지가 증가할 수도 있으므로 같은 완료 작업량을 비교합니다. 전압·클록·플래시 대기 설정의 변경 순서는 대상 부품의 절차로 구현하며, 이 글의 에너지 계산을 실제 변경 함수로 취급하지 않습니다.

계측기를 고를 때는 이름보다 측정 조건을 봅니다. 부담 전압(burden voltage)은 전류 측정을 위해 직렬로 넣은 계측기에 생기는 전압 강하입니다. 이 강하가 보드의 공급 전압을 바꾸는지, 샘플 간격이 짧은 깨우기 전류를 놓치는지 함께 확인합니다. 장비를 연결한 뒤 동작 자체가 바뀌면 전류 수치만 비교할 수 없습니다.

## 다음 글과 관련 항목

다음은 [8-12 WCET 분석 준비](/blog/embedded/modern-recipes/part8-12-wcet-analysis)입니다. 절전 복귀와 클록 변경이 들어간 뒤에도 작업 마감 시각을 지킬 수 있도록, 관측 실행시간과 응답시간 분석의 범위를 나눕니다.

- [8-10 펌웨어 용량 줄이기](/blog/embedded/modern-recipes/part8-10-code-size-optimization) — 이미지 크기와 실행 경로가 바뀌면 같은 작업을 비교하는 조건도 확인합니다.
- [6-03 RTOS 스케줄러 동작 분석](/blog/embedded/modern-recipes/part6-03-scheduler-internals) — 인터럽트가 깨운 task가 늦게 실행되는 원인을 찾고, tickless가 tick 인터럽트를 얼마나 줄이는지 봅니다.
- [Performance 3-09 전력과 성능](/blog/embedded/performance-engineering/part3-09-power-vs-performance) — 같은 작업량에서 빠르게 끝내고 쉬는 전략과 전압·주파수 변경을 비교합니다.
