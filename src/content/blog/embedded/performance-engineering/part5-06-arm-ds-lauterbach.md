---
title: "ARM DS·Lauterbach 분석 — Hardware Trace 전문 도구"
slug: "embedded/performance-engineering/part5-06-arm-ds-lauterbach"
date: 2026-04-27T09:05:00
description: "가끔 40 µs씩 늦는 tick의 원인을 hardware trace로 잡으려 할 때, 칩과 보드가 trace를 내보낼 수 있는지 계산하고 TRACE32·Arm DS로 늦은 순간 직전을 남기는 방법입니다."
series: "Embedded Performance Engineering"
seriesOrder: 45
tags: [arm-ds, lauterbach, trace32, etm, ptm, streamline]
topics: ["embedded"]
---

## 한 줄 요약

> **Hardware trace는 늦은 순간 바로 앞에 코어가 무엇을 실행했는지 보여 줍니다.** 장비를 빌리기 전에 칩에 어떤 trace 회로가 있는지, 보드에서 trace 핀을 몇 개 쓸 수 있는지부터 확인합니다. 드물게 생기는 문제라면 큰 버퍼보다 늦은 순간에 기록을 멈추는 코드가 먼저입니다.

## 어떤 문제를 푸는가

1 ms마다 도는 tick ISR이 있습니다. 거의 늘 제때 시작하는데 한 시간에 한두 번 40 µs쯤 늦습니다. 늦었다는 사실은 타이머를 읽어 알아냈습니다. 이제 궁금한 것은 **그 40 µs 동안 코어가 무엇을 하고 있었는가**입니다.

지금까지 본 도구로는 답하기 어렵습니다. Sampling([5-01](/blog/embedded/performance-engineering/part5-01-perf-basics))은 띄엄띄엄 찍으므로 한 시간에 한 번 있는 40 µs를 놓치기 쉽습니다. 의심 가는 곳마다 기록 코드를 넣으면 실행 시간이 바뀌고, 의심하지 않은 곳은 여전히 보이지 않습니다.

ETM(Embedded Trace Macrocell)은 코어 옆에 붙은 회로입니다. 코어가 어느 분기로 갔는지를 압축해 내보냅니다. PC의 도구는 여기에 실행 파일을 맞춰 보고 실행한 명령의 순서를 되살립니다. 그래서 보드에서 돌린 것과 똑같은 실행 파일이 필요합니다. 이 기록을 받는 대표적인 도구가 Lauterbach의 TRACE32와 Arm의 Arm DS(Arm Development Studio)입니다. 둘 다 디버거 프로그램과 보드에 꽂는 장비를 함께 씁니다.

이 글은 자동차용 MCU인 TI TMS570LC4357로 처음부터 끝까지 따라갑니다. 코어는 300 MHz Cortex-R5F입니다. 장비를 직접 써 보고 쓴 글은 아닙니다. 명령과 동작은 제조사 문서에서, 용량은 계산으로 구했습니다.

## 먼저 칩이 무엇을 내보내는지 봅니다

ETM은 코어마다 버전이 다르고, 내보낼 수 있는 것도 다릅니다. [Lauterbach의 ETM 교육 문서](https://www2.lauterbach.com/pdf/training_arm_etm.pdf)(Release 09.2024)에 있는 표를 줄이면 다음과 같습니다. PTM(Program Trace Macrocell)은 데이터 기록을 뺀 실행 흐름 전용 회로입니다.

| 코어 | 회로 | 읽고 쓴 데이터 | cycle 수 | 명령당 bit |
|---|---|---|---|---:|
| Cortex-M3/M4/M23 | ETMv3 | DWT가 맡음 | 없음 | 약 1.20 |
| Cortex-M7/M33 | ETMv4 | DWT가 맡음 | 있음 | 약 0.35 |
| Cortex-R4/R5 | ETMv3 | 있음 | 있음 | 약 1.20 |
| Cortex-R7/R8/R52 | ETMv4 | 있음 | 있음 | 약 0.40 |
| Cortex-A9/A15/A17 | PTM | 없음 | 있음 | 약 0.30 |
| Cortex-A3x/A5x/A7x | ETMv4 | 없음 | 있음 | 약 0.30 |

마지막 열은 실행 흐름만 내보낼 때 Arm이 밝힌 값입니다. 데이터나 cycle 수를 함께 내보내면 늘어납니다. 실행 순서만 알면 되는 문제에는 모든 줄이 쓸 만하고, "이 변수를 누가 바꿨나"를 찾으려면 데이터 열을 봐야 합니다.

표의 DWT(Data Watchpoint and Trace)는 Cortex-M에 있는 별도의 디버그 회로이고 [다음 글](/blog/embedded/performance-engineering/part5-07-baremetal-profiling)에서 다룹니다.

표에 있는 코어라고 칩에 회로가 꼭 들어 있지는 않습니다. Cortex-M에서는 특히 그렇습니다. [Cortex-M 교육 문서](https://www2.lauterbach.com/pdf/training_cortexm_etm.pdf)(Release 02.2026)에 따르면 M3·M4·M7·M23·M33의 ETM은 칩 회사가 넣을지 말지 고르는 부품이고, M0와 M1에는 trace 기능이 없습니다. M0+에는 MTB(Micro Trace Buffer)만 넣을 수 있습니다. MTB는 칩 안의 RAM 일부에 실행 흐름을 적는 작은 회로입니다. 그 RAM은 프로그램도 함께 쓰므로 링커 스크립트에서 `.mtb` 같은 섹션으로 자리를 떼어 둡니다. 위치와 크기를 소프트웨어로 정하므로 개발이 끝나면 프로그램이 되돌려 쓸 수 있습니다.

그래서 코어 이름보다 칩의 데이터시트를 믿습니다. [TMS570LC4357 데이터시트](https://www.ti.com/lit/ds/symlink/tms570lc4357.pdf)(SPNS195C) 6.22절에는 세 가지가 나옵니다.

- ETM-R5가 있고 ETMv3을 따릅니다. 실행 흐름과 cycle 수를 모두 받을 수 있습니다.
- 디버그 부품 목록에 ETB(Embedded Trace Buffer) 같은 칩 안의 trace 버퍼가 없습니다. **핀으로 내보내 외부 장비로 받아야 합니다.**
- 내보내는 회로인 TPIU(Trace Port Interface Unit)는 데이터 핀을 32개까지 씁니다.

## 보드에서 쓸 수 있는 핀으로 충분한지 계산합니다

핀 32개가 칩에 있어도 보드에서 다 쓸 수 있다는 뜻은 아닙니다. 데이터시트의 핀 표를 보면 `ETMDATA[31:8]`은 외부 메모리 버스(EMIF)와 같은 핀을 씁니다. 외부 SDRAM을 단 보드라면 trace에 남는 것은 전용 핀 `ETMDATA[7:0]` 8개입니다.

8개로 되는지는 곱셈으로 어림합니다.

- **내보낼 수 있는 양**: trace 클록으로 칩 내부의 VCLK를 고르고 75 MHz로 둡니다. CPU 300 MHz, HCLK 150 MHz에서 데이터시트의 클록 규칙으로 고를 수 있는 가장 빠른 값입니다. 핀 하나가 초당 75 Mbit를 보내므로 8개면 0.6 Gbit/s, 32개면 2.4 Gbit/s입니다. 클록을 바깥에서 넣어 데이터시트 표 6-56의 한계까지 올려도 8개에 0.88 Gbit/s라 아래 결론은 같습니다.
- **생기는 양**: 한 cycle에 명령 하나를 실행한다고 두면 `300 M × 1.2 bit = 0.36 Gbit/s`입니다. Cycle 수까지 받으면 교육 문서의 표현으로 최대 4배가 필요하므로 1.44 Gbit/s로 잡습니다.

| 기록할 것 | 생기는 양 | 핀 8개 (0.6) | 핀 32개 (2.4) |
|---|---:|---|---|
| 실행 흐름 | 0.36 Gbit/s | 60% 사용 | 15% 사용 |
| 실행 흐름 + cycle 수 | 최대 1.44 Gbit/s | **부족할 수 있음** | 60% 사용 |

모두 계산한 평균값입니다. 한 cycle에 명령을 1.5개 실행한다고 바꾸면 실행 흐름은 핀 8개의 90%, cycle 수까지 받으면 핀 32개의 90%를 씁니다. 평균이 들어맞아도 분기가 몰리면 순간적으로 넘칠 수 있으니, 받은 뒤에 넘쳤는지 꼭 확인합니다.

**핀이 8개라고 시간을 모르는 것은 아닙니다.** TRACE32는 핀으로 들어온 기록을 저장할 때 장비의 시계로 시각을 찍습니다. 핀으로 받을 때의 기본값이고, 이 시각은 trace 핀을 더 쓰지 않습니다([ETM 설명서](https://www2.lauterbach.com/pdf/trace_arm_etm.pdf)의 `ETM.TImeMode`). 기록이 칩 안에서 밀렸다가 나오는 만큼 어긋날 수 있지만, 40 µs 동안 멈춘 곳을 찾는 데는 쓸 수 있습니다. Cycle 수는 명령 몇 개가 정확히 몇 cycle 걸렸는지 따질 때 필요합니다.

그래서 SDRAM을 단 보드라면 핀 8개로 실행 흐름과 장비의 시각부터 봅니다. 정확한 cycle 수가 꼭 필요할 때만 SDRAM을 쓰지 않는 시험용 펌웨어나 trace 핀을 모두 뽑아 둔 개발 보드를 준비합니다.

ETM 안에는 핀으로 나가기 전에 기록을 잠시 담는 작은 FIFO가 있습니다. 나가는 속도가 모자라면 이 FIFO가 넘치고 기록에 구멍이 생깁니다. 교육 문서는 이런 구멍을 도구가 대부분 메울 수 있지만, **구멍 안에서 일어난 예외는 되살릴 수 없다**고 적습니다. 인터럽트도 예외입니다. ISR이 왜 늦었는지 찾는 중이라면 가장 필요한 부분이 사라지는 셈입니다.

데이터 기록도 끕니다. ETMv3은 FIFO가 넘칠 것 같을 때 데이터 기록을 버리도록 설정할 수 있는데, 버렸다는 표시를 남기지 않습니다. 이 문제에는 필요하지도 않습니다.

## 늦은 순간에 기록을 멈춥니다

한 시간을 통째로 담을 수 있을까요? Arm의 [DSTREAM-PT](https://www.arm.com/products/development-tools/debug-probes/dstream-pt)는 장비 안에 8 GB를 저장합니다. 위의 값으로 나누면 실행 흐름만 받아도 약 3분, cycle 수까지 받으면 44초입니다. 한 시간에는 어림도 없습니다.

하지만 필요한 것은 한 시간이 아니라 늦은 40 µs입니다. 실행 흐름만이면 약 1.8 KB, cycle 수를 더해도 7.2 KB입니다. 오래된 기록을 계속 덮어쓰다가 **늦은 순간에 멈추면** 됩니다.

![늦은 tick 하나의 시간표. 기한이 지났지만 코어는 인터럽트를 막은 구간을 실행하고, 40 µs 뒤에야 tick ISR이 시작됨. trace 버퍼에는 late_tick에서 멈추기 직전까지 실행한 순서가 남음](/images/blog/perf-eng/diagrams/part5-06-late-tick.svg)

늦었는지는 펌웨어가 스스로 판단합니다. 이 칩의 타이머 RTI(Real-Time Interrupt)는 기한이 되면 `RTICOMP0`에 주기 `RTIUDCP0`을 더해 다음 기한을 만듭니다([TRM SPNU563A](https://www.ti.com/lit/ug/spnu563a/spnu563a.pdf) 17.2.2절). 따라서 방금 지난 기한은 `RTICOMP0 - RTIUDCP0`입니다. 지금 시각에서 이 값을 빼면 늦은 시간이 나옵니다.

```c title="late-tick.c"
#include <stdint.h>
#include <stdbool.h>

#define RTI(offset) (*(volatile uint32_t *)(0xFFFFFC00u + (offset)))
#define RTIFRC0   RTI(0x10)          /* free running counter, 1 MHz here */
#define RTICOMP0  RTI(0x50)          /* the next tick */
#define RTIUDCP0  RTI(0x54)          /* added to RTICOMP0 on every match */

#define LATE_LIMIT 20u               /* 20 us */

volatile uint32_t late_by;
uint32_t last_due;                   /* set to RTICOMP0 - RTIUDCP0 before starting */

bool tick_is_late(uint32_t now, uint32_t due, uint32_t period)
{
    bool skipped = due - last_due != period;
    last_due = due;
    late_by = now - due;
    return skipped || late_by > LATE_LIMIT;
}

__attribute__((noinline)) void late_tick(void)
{
    __asm__ volatile("nop");         /* the debugger stops here */
}

void tick_check(void)                /* first call in the 1 ms tick handler */
{
    uint32_t now = RTIFRC0;
    uint32_t period = RTIUDCP0;
    if (tick_is_late(now, RTICOMP0 - period, period))
        late_tick();
}
```

카운터는 1 µs마다 1씩 오른다고 두었습니다. RTICLK가 75 MHz라면 `RTICPUC0`에 74를 넣습니다. `skipped`는 한 주기 넘게 늦은 경우를 잡습니다. 이때는 기한이 이미 한 번 더 넘어가서 `late_by`만 보면 조금 늦은 것처럼 보입니다. 판단하는 함수만 PC에서 돌리면 다음과 같습니다.

```text
on time           late_by=2    stop=0
40 us late        late_by=40   stop=1
counter wraps     late_by=27   stop=1
one tick skipped  late_by=3    stop=1
```

이 코드는 원인을 찾지 않습니다. 기록을 멈출 때만 정합니다. 그래서 의심 가는 곳마다 코드를 넣는 것과 달리 tick마다 짧은 비교 하나만 늘어납니다.

### TRACE32로 받습니다

보드 연결과 trace 핀 설정이 끝났다면 나머지는 짧습니다. 이 방법은 코어를 멈춥니다. 모터처럼 제어가 끊기면 안 되는 장치가 연결돼 있으면 다음 절의 방법을 씁니다.

아래는 핀 32개를 쓰는 경우입니다. 핀이 8개면 cycle 수에 관한 두 줄(`ETM.TImeMode`와 `Trace.CLOCK`)과 마지막 줄의 `CLOCKS.BACK`을 뺍니다. 그러면 `TIme.BACK`은 장비가 찍은 시각의 차이가 됩니다.

```text
ETM.DataTrace OFF                          ; program flow only
ETM.TImeMode CycleAccurate                 ; record cycle counts too
Trace.CLOCK 300.MHZ                        ; CPU clock, to turn cycles into time
Trace.Mode Fifo                            ; keep overwriting the oldest records
Break.Set late_tick                        ; stop the core here
Go

; after the core has stopped
Trace.FLOWPROCESS                          ; decode the whole recording first
PRINT %Decimal Trace.FLOW.FIFOFULL()       ; gaps from ETM FIFO overflow
PRINT %Decimal Trace.FLOW.ERRORS()         ; records that do not match the program
Trace.List CLOCKS.BACK TIme.BACK DEFault   ; clocks and time next to each record
```

`Trace.Mode Fifo`는 장비의 메모리를 돌려쓰는 방식을 말하고, 앞에서 본 ETM 안의 FIFO와는 다른 것입니다. 첫 기록부터 담고 가득 차면 끝내는 `Trace.Mode Stack`을 고르면 시작 직후만 남습니다. CPU 클록을 바꿔 가며 쓰는 펌웨어라면 `Trace.CLOCK` 하나로는 시간이 틀립니다. 이때는 `ETM.TImeMode CycleAccurate+ExternalTrack`을 씁니다.

목록을 읽기 전에 두 숫자부터 봅니다. TRACE32는 보통 화면에 필요한 만큼만 기록을 가져와 풉니다. `Trace.FLOWPROCESS`로 전체를 먼저 풀어야 두 숫자가 기록 전체의 값이 됩니다. `FIFOFULL`이 0이 아니면 구멍이 있다는 뜻이므로 늦은 구간에 걸쳤는지 확인합니다. `ERRORS`가 0이 아니면 핀 신호나 실행 파일이 맞지 않는 것이므로 목록을 해석하지 말고 설정부터 고칩니다.

### 코어를 멈출 수 없으면 기록만 멈춥니다

모터가 도는 중에 breakpoint로 코어를 세우면 제어도 멈춥니다. 이때는 기록만 멈추게 합니다.

```text
Break.Set late_tick /Program /TraceTrigger
```

ETMv3에서는 ETM이 낸 신호가 TPIU까지 가도록 길을 따로 이어야 합니다. 이 길이 CTI(Cross Trigger Interface)입니다. 여기서 교육 문서의 예를 그대로 베끼면 안 됩니다. 문서의 표는 TPIU로 가는 출력을 3번으로 적지만, TMS570LC4357에서는 CTI3의 0번입니다(데이터시트 표 6-49). ETM 쪽은 CTI1의 6번 입력으로 문서와 같습니다. 번호가 틀리면 늦은 tick이 와도 기록이 계속 덮어써집니다. 시험을 시작하기 전에 늘 지나가는 함수에 걸어 보고 실제로 멈추는지 확인합니다.

Arm DS에서는 `late_tick`에 Trace Trigger Point를 걸고 Trace view의 속성에서 Stop Trace Capture On Trigger를 켭니다. [사용자 설명서](https://documentation-service.arm.com/static/6269598e7e121f01fd22dcdd)(2022.0)에 따르면 이때 코어는 멈추지 않습니다. 이 도구도 칩에서 신호가 이어져 있어야 하고, Cortex-M에서는 이 기능을 쓸 수 없습니다.

## 기한과 ISR 진입 사이를 읽습니다

목록에서 tick ISR의 진입을 찾고 `late_by`만큼 거슬러 올라갑니다. `TIme.BACK`은 바로 앞 기록과의 시간 차이이므로 거꾸로 더해 가면 됩니다. 그 사이에 실행한 것이 원인의 후보입니다.

| ISR 진입 앞에 보이는 것 | 뜻 | 고칠 곳 |
|---|---|---|
| `CPSID i` 같은 명령으로 인터럽트를 막은 구간이 `CPSIE i`로 끝나자마자 ISR이 시작됨 | 인터럽트를 막은 구간이 길었음 | 그 구간을 줄이거나 나눔 |
| 다른 ISR이 끝나자마자 시작됨 | 그 ISR이 양보하지 않았음 | ISR을 짧게 하거나 우선순위와 중첩 설정을 바꿈 |
| 명령은 몇 개뿐인데 `TIme.BACK`이 수십 µs임 | 느린 메모리나 주변장치의 응답을 기다렸음 | 그 주소를 쓰는 코드와 버스 사용 ([3-02](/blog/embedded/performance-engineering/part3-02-bus-contention)) |
| 평범한 코드가 끊김 없이 이어짐 | 더 앞에서 인터럽트가 막혔거나, 코어 밖에서 늦었거나, 기한 계산이 틀림 | 기한보다 앞의 기록을 먼저 보고, 없으면 타이머와 인터럽트 컨트롤러 설정 |
| FIFO가 넘쳤다는 표시 | 이 기록으로는 판단할 수 없음 | cycle 수를 끄거나 핀을 늘려 다시 받음 |

세 번째 줄은 핀 8개로도 보입니다. 그 안에서 어느 명령이 몇 cycle을 썼는지까지 알아야 하면 핀을 늘려 cycle 수를 받습니다.

`CPSID`가 안 보인다고 인터럽트가 열려 있었다고 단정하지는 않습니다. 코어는 IRQ에 들어갈 때 스스로 IRQ를 막고, `MSR` 명령으로 CPSR(Current Program Status Register, 코어의 상태 레지스터)을 써서 막는 코드도 있습니다. 그래서 예외에 들어간 곳과 `MSR CPSR`도 함께 찾습니다.

Trace에 **인터럽트 신호가 도착한 때는 나오지 않습니다.** ETM은 코어가 실행한 것만 적기 때문입니다. 이 글에서는 타이머의 기한이 도착한 때를 대신했습니다. CAN 수신처럼 밖에서 오는 신호라면 핀을 오실로스코프로 함께 보거나 타이머의 capture 기능으로 시각을 남겨야 합니다.

원인을 고친 다음에는 `late_tick`에 걸리지 않는지 같은 조건으로 다시 돌립니다. 이렇게 얻은 최댓값은 시험하는 동안의 최댓값이고, 앞으로도 넘지 않는다는 증명은 아닙니다.

## 다른 질문에는 다른 기능을 씁니다

이름이 비슷한 기능이 많아서 ETM만 있으면 다 될 것 같지만, 질문마다 필요한 것이 다릅니다.

**어느 함수가 오래 걸리나, cache miss가 많은가.** Arm DS에 들어 있는 Streamline이 맞습니다. 운영체제가 없으면 Barman이라는 코드를 펌웨어에 넣고 주기적으로 불러야 합니다. 곧 sampling이라 드문 40 µs를 찾는 데는 맞지 않습니다. 저장 방식에 "ETM"도 있지만 실행 흐름을 보여 주는 기능이 아닙니다. Barman이 모은 값을 ETM의 데이터 기록으로 실어 나르는 것이고, 데이터 주소를 기록할 수 있는 ETM이 필요합니다([Streamline 설명서](https://documentation-service.arm.com/static/5f4f6c97ca7b6a3399378218) 7.4판 2.6절). Barman은 개발용입니다. Arm은 보안 검토 없이 출시 제품에 넣지 말라고 경고합니다.

**RTOS 태스크마다 얼마나 썼나.** 실행 흐름만으로는 나오지 않습니다. [TRACE32의 FreeRTOS 설명서](https://www2.lauterbach.com/pdf/rtos_freertos.pdf)(Release 02.2026)는 태스크 전환을 따로 기록해야 한다고 적습니다. 데이터 기록으로 현재 태스크 변수를 받거나 펌웨어에 기록 코드를 넣는 방법이 있습니다. RTOS가 태스크를 바꿀 때 Context ID 레지스터도 고쳐 쓴다면 `ETM.ContextID 32`로 그 값을 받을 수 있습니다. 데이터를 기록하지 못하는 Cortex-A에서는 이 방법을 먼저 확인합니다. 준비되면 `Trace.STATistic.TASK`와 `Trace.Chart.TASK`로 봅니다. 태스크가 ready인지 blocked인지는 기록 코드를 넣어야만 나옵니다. 이런 기록기를 직접 만드는 방법은 [Practical RTOS Internals 2-11](/blog/embedded/rtos/practical-internals/part2-11-tracing-observability)에 있습니다.

**시험이 코드를 다 지나갔나(coverage).** 실행 흐름으로 어느 명령을 실행했는지 알 수 있습니다. 다만 소스 줄로 되돌리는 일은 최적화를 많이 할수록 어긋납니다. [Lauterbach의 coverage 문서](https://www2.lauterbach.com/pdf/app_code_coverage.pdf)(Release 02.2026)는 이 때문에 양산용 코드로는 잴 수 없다고 적고, 조건 하나하나를 따지는 MC/DC(Modified Condition/Decision Coverage)에는 기록 코드가 필요할 수 있다고 덧붙입니다.

## 장비를 빌리기 전에 확인할 것

두 회사 모두 제품 페이지에 가격을 적지 않으므로 견적을 받아야 합니다. 그 전에 아래 순서로 보면 필요 없는 장비를 거를 수 있습니다.

1. **칩에 ETM이나 PTM이 있는가.** 없으면 타이머와 GPIO로 좁힙니다. [다음 글](/blog/embedded/performance-engineering/part5-07-baremetal-profiling)의 방법입니다.
2. **칩 안에 trace 버퍼가 있는가.** 있으면 trace 핀이 없는 보드에서도 됩니다. 버퍼가 8 KB라면 위의 예에서 실행 흐름 약 180 µs입니다. 늦은 순간에 멈출 수 있으면 작은 버퍼로도 됩니다.
3. **없다면 trace 핀이 커넥터까지 나와 있는가, 몇 개인가.** 생기는 양과 비교합니다. 병렬 핀 대신 고속 직렬(HSSTP)로 내보내는 칩은 장비도 다릅니다. Arm 제품에서는 [DSTREAM-HT](https://www.arm.com/products/development-tools/debug-probes/dstream-ht)입니다.
4. **늦은 순간을 펌웨어가 알 수 있는가.** 알 수 없으면 버퍼가 아무리 커도 어디를 봐야 할지 모릅니다. 몇 분 이상 이어서 받아야 한다면 PC로 바로 흘려보내는 `Trace.Mode STREAM`이 있지만, 평균 양이 PC 연결 속도를 넘으면 쓸 수 없습니다.

TRACE32와 Arm DS 가운데 무엇을 쓸지는 그다음입니다. 이 글의 문제는 두 도구 모두 기능이 있습니다. 팀에 이미 있는 장비가 이 칩과 핀 수를 지원하는지부터 물어봅니다.

## 정리

- 타이머는 얼마나 늦었는지를, trace는 그동안 무엇을 했는지를 알려 줍니다. 둘을 함께 써야 원인까지 갑니다.
- 남는 핀의 수가 얼마나 자세히 받을지를 정합니다. 이 글의 칩에서는 8개로도 실행 순서와 장비가 찍은 시각을 받아 40 µs짜리 멈춤을 찾습니다. 32개면 정확한 cycle 수까지 받습니다.
- 드문 문제는 기록을 길게 하는 대신 문제가 생긴 순간에 멈춥니다.
- 목록을 읽기 전에 FIFO가 넘친 횟수와 오류 수를 봅니다. 구멍 안의 인터럽트는 되살릴 수 없습니다.

ETM이 없거나 핀이 나오지 않은 보드도 많습니다. 다음 글에서는 그런 보드에서 GPIO와 코어 안의 카운터로 시간을 재는 방법을 다룹니다.

## 관련 항목

- [5-07: Bare-metal 프로파일링](/blog/embedded/performance-engineering/part5-07-baremetal-profiling) — trace 장비 없이 재는 방법
- [3-05: Interrupt Latency](/blog/embedded/performance-engineering/part3-05-interrupt-latency) — 인터럽트가 늦어지는 까닭과 최악의 경우 계산
- [Embedded Debugging: JTAG·SWD·CoreSight](/blog/tools/debugging/embedded/chapter02-jtag-swd-coresight) — 디버거의 요청이 DP와 AP를 지나 코어 옆 회로에 닿는 길
