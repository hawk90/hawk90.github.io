---
title: "WCET 분석 준비 — 입력 상한과 실행시간 측정"
slug: "embedded/modern-recipes/part8-12-wcet-analysis"
date: 2026-04-17T09:11:00
description: "최대 32바이트 디코더의 반복 상한과 오류 경로를 확인하고, QEMU 측정 기록을 실행시간 상한·태스크 응답시간과 구별합니다."
series: "Modern Embedded Recipes"
seriesOrder: 100
tags: [recipes, performance, wcet]
topics: ["embedded"]
---

## 끝나는 조건부터 정합니다

센서 패킷을 처리하는 함수가 평소에는 빨라도, 긴 입력이나 오류 처리에서 오래 걸리면 다음 작업이 밀릴 수 있습니다. WCET(Worst-Case Execution Time)는 정해진 코드·입력·하드웨어 조건에서 가능한 최악 실행시간입니다. 분석은 그 시간을 덮는 상한을 구하며, 유한한 시험에서 관측한 최댓값은 시험한 실행들에 대한 기록입니다.

여기서는 **입력 길이를 제한하고, 정상·오류 경로를 실행한 뒤, 측정의 조건을 기록하는 준비 과정**을 다룹니다. 정적 분석은 가능한 코드 경로와 하드웨어 모델로 상한을 계산하고, 측정 기반 분석은 실행을 관찰합니다. 두 방법을 결합하는 방식까지 포함한 분류와 문헌은 [실시간 성능 분석](/blog/embedded/performance-engineering/part1-05-realtime)에 있습니다. 이 글의 예제는 상용 WCET 분석기를 돌리거나 실물 보드의 상한을 산출하는 예제가 아닙니다.

[Wilhelm 외의 WCET 조사 논문](https://www.es.mdu.se/pdf_publications/1258.pdf)의 1절과 4절은 관측 최댓값, 가능한 최악 실행시간, 분석으로 얻은 상한을 구별합니다. 시험에서 빠진 입력이나 초기 하드웨어 상태가 더 긴 경로를 만들 수 있으므로, 측정값을 상한으로 채택하려면 시험 범위가 충분하다는 별도 근거가 필요합니다.

| 기록 | 답하는 질문 | 이 글에서 얻는 근거 |
|---|---|---|
| 입력·반복 상한 | 함수가 최대 몇 바이트를 처리하는가? | 길이 검사와 루프 진행 조건 |
| 관측 최댓값 | 시험한 실행 중 무엇이 가장 오래 걸렸는가? | 입력별 타이머 차이와 결과 |
| 실행시간 상한 | 허용된 모든 실행이 얼마 안에 끝나는가? | 별도 경로 분석과 프로세서·메모리 모델 필요 |
| 응답시간 상한 | 작업이 준비된 뒤 언제 완료되는가? | 실행 외 대기·선점·공유 자원 분석 필요 |

## 32바이트 디코더의 계약

다음 디코더는 자체 예제 형식의 바이트열을 처리합니다. `0x7d` 다음의 `0x5d`와 `0x5e`는 각각 데이터 `0x7d`와 `0x7e`로 복원합니다. 나머지 바이트는 그대로 데이터로 셉니다. 결과는 복원한 데이터 개수와 단순 합계이며, 암호학적 검사나 통신 규격의 구현은 아닙니다.

입력은 **인코딩된 길이 최대 32바이트**입니다. 그 범위에서는 `src`가 `n`바이트를 읽을 수 있는 메모리를 가리켜야 합니다. 길이 0은 NULL 포인터로도 호출할 수 있고, 32를 넘으면 포인터를 읽기 전에 거절합니다. `steps`는 루프 본문에 들어간 횟수를 기록합니다.

다음 전체 파일을 `decode.c`로 저장합니다. 시작 전에 길이를 검사하고, 매 반복에서 입력을 적어도 한 바이트 소비하도록 구성했습니다.

```c title="decode.c"
#include <stddef.h>
#include <stdint.h>

#define MAX_ENCODED 32u
enum decode_status { DECODE_OK, TOO_LONG, TRUNCATED, BAD_ESCAPE };
typedef struct {
    enum decode_status status;
    uint32_t produced, sum, steps;
} decode_result_t;

decode_result_t decode(const uint8_t *src, size_t n) {
    decode_result_t r = {DECODE_OK, 0, 0, 0};
    if (n > MAX_ENCODED) {
        r.status = TOO_LONG;
        return r;
    }
    for (size_t i = 0; i < n; ++i) {
        ++r.steps;
        uint8_t byte = src[i];
        if (byte == 0x7d) {
            if (i + 1u == n) {
                r.status = TRUNCATED;
                return r;
            }
            byte = src[++i];
            if (byte != 0x5d && byte != 0x5e) {
                r.status = BAD_ESCAPE;
                return r;
            }
            byte ^= 0x20u;
        }
        ++r.produced;
        r.sum += byte;
    }
    return r;
}
```

`for`의 갱신과 escape 처리의 `++i`는 모두 입력 위치를 앞으로 옮깁니다. 유효한 길이에서는 입력 위치가 0에서 시작해 최대 32바이트를 소비하므로 루프 본문은 **최대 32회** 실행됩니다. 마지막 escape 바이트와 잘못된 escape 뒤의 즉시 반환도 이 범위에 포함됩니다. 함수 안에는 동적 할당·재귀·완료를 기다리는 루프가 없습니다.

이것은 코드의 반복 상한입니다. 한 반복의 실행시간에는 분기와 메모리 접근 비용이 있으므로, 32회라는 숫자를 곧바로 32 cycle로 바꿀 수는 없습니다. 반복마다 최악 비용을 더하는 정적 분석에 넘길 때는 이 입력 계약과 최종 바이너리를 함께 전달합니다.

### 정상 경로만 시험하지 않습니다

짧은 정상 입력만 넣으면 최대 길이와 오류 처리의 비용이 빠집니다. 다음 입력들은 처리 길이와 분기 위치를 따로 바꾸기 위한 시험입니다. `produced`는 오류가 나기 전까지 복원한 바이트 수이며, 오류 결과를 정상 패킷처럼 사용해서는 안 됩니다.

| 시험 | 입력 | 확인할 결과 |
|---|---|---|
| 빈 입력 | 길이 0 | 성공, 처리 0회 |
| 짧은 정상 | `0x11` 1개 | 성공, 합계 17 |
| 최대 정상 | `0x11` 32개 | 성공, 처리 32회 |
| 최대 escape | `0x7d 0x5d` 16쌍 | 성공, 복원 16개 |
| 끝에서 잘림 | 정상 31개 뒤 `0x7d` | `TRUNCATED`, 처리 32회 |
| 앞에서 오류 | `0x7d 0x00` 뒤 정상 30개 | `BAD_ESCAPE`, 처리 1회 |
| 길이 초과 | 길이 33 | `TOO_LONG`, 처리 0회 |

## 본문 코드를 실행하고 기록하기

저장소 루트에서 다음 명령을 실행합니다. 스크립트는 본문의 `decode.c`를 추출하고, 입력 생성·시작 코드·타이머 계측부를 작업 폴더에 만듭니다. 제품의 수신 인터럽트나 태스크 설정을 바꾸는 명령은 아닙니다.

```bash
ARM_TOOLCHAIN_BIN=/path/to/arm-gnu-toolchain/bin \
WCET_WORK=/tmp/modern-wcet \
node scripts/verify-modern-recipes-wcet.mjs
```

호스트에서는 Clang의 주소·정의되지 않은 동작 검사기를 켜고 결과를 확인합니다. 4개 바이트 값으로 만들 수 있는 길이 0~6의 입력 5,461개에서 처리 횟수·결과 범위를 검사하고, 별도로 escape를 생성해 복원 결과를 대조합니다. 이는 경계 시험을 보강하는 과정이며, 길이 32의 모든 입력을 열거한 것은 아닙니다.

Arm에서는 GNU Toolchain 14.2.Rel1의 GCC 14.2.1로 `-O0`와 `-O2`를 각각 ELF(Executable and Linkable Format) 파일로 빌드하고 QEMU 11.1.4 `mps2-an385`에서 실행합니다. 두 구성 모두 `-mcpu=cortex-m3 -mthumb -ffreestanding -nostdlib`를 사용하며 LTO(Link-Time Optimization)는 끕니다. 각 입력을 20회 호출하고 최솟값·최댓값을 기록합니다. `steps`와 합계 계산도 계측 대상에 포함됩니다.

### 타이머가 재는 구간

예제는 SysTick 시스템 타이머를 인터럽트 없이 내려 세는 카운터로 사용합니다. 시작 시 `LOAD=0x00ffffff`, `VAL=0`, `CTRL=5`로 설정하고 현재값이 0을 벗어난 뒤 계측을 시작합니다. `CTRL`의 값 5는 코어 클록 선택과 카운터 활성화를 뜻하며 타이머 인터럽트는 켜지 않습니다. 각 표본은 다시 초기화하고, 측정 중 한 바퀴를 돌았다는 `COUNTFLAG`가 서면 해당 표본을 실패로 처리합니다. 별도 시험에서는 재장전 값을 31로 줄여 `TIMER_WRAP`과 오류 종료를 확인합니다.

아래 코드는 스크립트가 생성하는 계측부의 발췌입니다. 타이머 초기화 후 `src`와 `n`이 준비된 지점에서 호출합니다. `consume()`은 결과를 저장해 호출이 제거되지 않도록 하고, 타이머를 읽은 뒤 실행합니다.

```c title="measurement-fragment"
uint32_t start = SYSTICK_VAL;
decode_result_t result = decode(src, n);
uint32_t end = SYSTICK_VAL;
uint32_t flags = SYSTICK_CTRL;
if (flags & (1u << 16)) fail_timer_wrap();
uint32_t elapsed = (start - end) & 0x00ffffffu;
consume(result);
```

따라서 값에는 디코더 호출과 타이머 두 번 읽기 사이의 명령이 들어갑니다. 인터럽트와 다른 태스크는 실행하지 않습니다. 제품의 태스크 안에서 다른 인터럽트가 끼어들 수 있게 재면 그 중단 시간도 구간에 포함되므로, 두 결과는 다른 측정 조건입니다. SysTick의 용도는 [Arm CMSIS-Core 설명](https://arm-software.github.io/CMSIS_6/main/Core/group__SysTick__gr.html), 비트 위치와 24비트 범위는 [CMSIS 6.1.0 Cortex-M3 헤더](https://github.com/ARM-software/CMSIS_6/blob/v6.1.0/CMSIS/Core/Include/core_cm3.h)의 정의와 생성된 계측 코드를 함께 봅니다.

### 관측 결과와 해석

아래 단위는 **QEMU 가상 SysTick 카운트**입니다. `-icount shift=5`는 실행 명령 수로 가상 시간을 진행시킵니다. [QEMU 설명](https://www.qemu.org/docs/master/devel/tcg-icount.html)에 따르면 이 방식은 실물 명령어의 cycle 비용을 재현하는 시뮬레이션이 아닙니다. 따라서 이 값을 보드의 µs로 환산하거나 제품 WCET로 채택하지 않습니다.

| 입력 | 상태 | 처리 횟수 | `-O0` 최소~최대 | `-O2` 최소~최대 |
|---|---|---:|---:|---:|
| 빈 입력 | 성공 | 0 | 32~32 | 20~20 |
| 짧은 정상 | 성공 | 1 | 52~52 | 27~27 |
| 최대 정상 | 성공 | 32 | 672~672 | 250~250 |
| 최대 escape | 성공 | 16 | 595~595 | 237~237 |
| 끝에서 잘림 | TRUNCATED | 32 | 667~667 | 251~251 |
| 앞에서 오류 | BAD_ESCAPE | 1 | 58~58 | 31~31 |
| 길이 초과 | TOO_LONG | 0 | 28~28 | 16~16 |

`-O2`에서는 끝에서 잘린 입력이 정상 최대 길이보다 1카운트 길지만, `-O0`에서는 정상 최대 길이가 더 깁니다. 같은 길이·반복 횟수라도 종료 경로와 생성된 명령어가 다르기 때문입니다. 최적화 설정을 바꾸면 기존의 가장 느린 시험 사례도 다시 비교합니다.

20회 값이 같은 것은 이 가상 환경의 고정된 입력과 실행 조건에서 나온 결과입니다. 관측한 가장 긴 경로는 이 시험 집합의 결과입니다. 이 표를 다음 실행시간 분석의 시험 사례 목록과 비교하면 누락된 경로를 찾는 데 쓸 수 있습니다.

## 실행시간 기록을 응답시간 분석에 넘기기

태스크가 실행할 준비를 마친 시점부터 완료할 때까지를 응답시간이라고 합니다. 여기에는 함수가 프로세서에서 실행한 시간 외에도, 다른 태스크의 잠금을 기다리는 시간과 우선순위가 높은 작업에 선점된 시간이 들어갑니다. 함수가 데드라인(deadline, 완료 기한)보다 빨리 끝나는 표본이 있어도 시스템의 응답시간 예산은 별도로 계산해야 합니다.

아래 그림의 위쪽은 인터럽트 없는 계측 구간이고, 아래쪽은 공유 자원과 선점이 있는 태스크의 완료 구간입니다. 박스 길이는 실제 측정값을 나타내지 않습니다. 두 구간의 시작과 포함 항목을 맞춰야 측정값을 분석의 어느 항에 넣을지 정할 수 있습니다.

![함수 호출을 감싼 계측 구간과 달리 태스크 응답 구간에는 잠금 대기와 선점된 시간이 더해지는 관계](/images/blog/modern-recipes/diagrams/part8-12-execution-response.svg)

RTA(Response-Time Analysis, 응답시간 분석)는 실행시간 상한에 공유 자원 대기와 상위 우선순위 작업의 간섭을 반영해 응답시간 상한을 구하는 방법입니다. 고정 우선순위 모델의 반복 계산과 전제는 [PRTOS 실시간성 분석](/blog/embedded/rtos/practical-internals/part1-10-realtime-analysis)의 RTA 절로 이어집니다. 그 계산의 실행시간 입력에는 관측 최댓값을 임의의 안전 배수로 키운 값 대신, 채택 근거가 있는 상한을 사용합니다.

### 분석 입력표의 빈칸을 남깁니다

코드와 입력 제한을 갖추면 무엇을 알고 무엇이 더 필요한지 구체적으로 기록할 수 있습니다. 이 예제를 제품 분석으로 옮길 때는 다음 자료를 채웁니다.

| 항목 | 이 예제의 기록 | 제품에서 보탤 근거 |
|---|---|---|
| 분석 대상 | `decode.c`와 최적화별 ELF 해시 | 제품의 최종 ELF·컴파일러·링커 설정 |
| 입력 범위 | 인코딩 길이 0~32 | 수신 경로가 실제로 강제하는 길이 제한 |
| 반복 상한 | 최대 32회, 입력 위치가 매번 증가 | 분석기에 넘길 루프 상한과 미해결 경로 검토 |
| 실행 환경 | QEMU, 인터럽트·태스크 없음 | 프로세서·메모리·캐시·버스 경쟁 모델 |
| 계측 범위 | 호출과 카운터 읽기 사이, 계측 비용 포함 | 실물 타이머 조건·계측 비용·선점 포함 여부 |
| 실행시간 상한 | 미산출 | 도구·모델·입력 가정이 명시된 상한 |
| 응답시간 | 미산출 | 잠금 대기·선점·작업 주기·데드라인 |

캐시가 있는 제품에서는 처음 호출할 때와 반복 호출할 때 메모리에 남은 내용이 달라집니다. 다른 태스크나 DMA(Direct Memory Access)가 메모리 버스를 사용하면 접근 지연도 달라질 수 있습니다. 이런 상태를 시험 조건과 하드웨어 모델에 포함하고, 이 예제의 인터럽트 없는 가상 카운트와 분리합니다. 캐시의 배치 문제는 [8-03 캐시 정렬](/blog/embedded/modern-recipes/part8-03-cache-alignment)에서 이어 읽을 수 있습니다.

## 코드 경계를 제품 계약으로 유지하기

수신 함수가 길이 검사를 우회하거나, 함수 안에 무제한 재시도·재귀·동적 할당을 추가하면 현재의 분석 범위도 바뀝니다. `decode()`의 길이 제한을 API(Application Programming Interface)의 계약으로 유지하고, 초과 입력과 오류 경로를 회귀 시험에 남깁니다. 최대 스택 깊이는 [8-09 스택 분석](/blog/embedded/modern-recipes/part8-09-stack-analysis), 동적 할당의 범위는 [8-01 동적 메모리](/blog/embedded/modern-recipes/part8-01-dynamic-memory)와 함께 점검합니다.

입력 0~32라는 제한은 코드에서 확인할 수 있고, 처리 32회라는 상한은 루프 구조로 설명할 수 있습니다. 여기에 실물 하드웨어 비용을 결합해야 실행시간 상한이 됩니다. 상한의 가정을 바꾼 경우에는 최종 바이너리와 분석 결과를 다시 묶어 관리합니다.

## 다음 글과 관련 항목

다음은 [lock-free 링 버퍼](/blog/embedded/modern-recipes/part9-01-lock-free-ring)입니다. 실행시간에 이어 여러 태스크가 데이터를 나누는 동시성 문제로 넘어갑니다.

- [8-11 전력 최적화](/blog/embedded/modern-recipes/part8-11-power-optimization) — 클록과 대기 상태를 바꾼 뒤 시간 분석 조건도 맞춰 봅니다.
- [실시간 성능 분석](/blog/embedded/performance-engineering/part1-05-realtime) — WCET 방법론과 관측 최대·상한의 차이를 문헌과 함께 읽습니다.
- [PRTOS 실시간성 분석](/blog/embedded/rtos/practical-internals/part1-10-realtime-analysis) — 실행시간 상한에서 시스템의 응답시간과 데드라인 판정으로 넘어갑니다.
