---
title: "Cortex-M3 스택 분석 — 패턴 잔여량과 호출 경로 비교"
slug: "embedded/modern-recipes/part8-09-stack-analysis"
date: 2026-04-17T09:08:00
description: "Cortex-M3에서 패턴 잔여량과 실제 스택 포인터 이동을 비교하고, GCC 함수별 .su 보고서를 호출 경로와 연결하며 FreeRTOS의 반환 단위를 구별합니다."
series: "Modern Embedded Recipes"
seriesOrder: 97
tags: [recipes, memory, stack]
topics: ["embedded"]
---

## 스택 크기를 정하기 전에 숫자의 뜻을 나눕니다

스택은 함수 호출과 지역 변수 등을 위해 실행 중 사용하는 메모리입니다. 큰 지역 배열을 가진 함수가 가끔 호출되거나 오류 경로에서 호출이 깊어지면 평소와 다른 크기가 필요합니다. 먼저 **패턴이 얼마나 남았는지, 스택 포인터가 어디까지 내려갔는지, 어떤 함수들이 동시에 호출돼 있는지**를 나눠 봅니다.

이 글은 운영체제 없이 동작하는 Cortex-M3의 main 스택을 사용합니다. MSP(Main Stack Pointer)가 높은 주소에서 낮은 주소로 내려가는 구성이고, 스택 시작과 크기는 링커가 정합니다. 두 스택 포인터의 용도는 [2-03 ARM 레지스터](/blog/embedded/modern-recipes/part2-03-arm-registers), C 초기화 전후의 순서는 [3-06 시작 코드](/blog/embedded/modern-recipes/part3-06-startup-code)에서 이어 읽을 수 있습니다.

| 기록 | 단위·뜻 | 이 예제에서 확인하는 방법 |
|---|---|---|
| 패턴 잔여량 | 낮은 경계부터 연속해서 채움 값이 남은 바이트 수 | 초기 패턴을 스캔 |
| 덮인 범위 | 전체 크기에서 패턴 잔여량을 뺀 값 | 실제 사용량과 혼동하지 않도록 별도 표기 |
| SP 최저 지점 | 실행 중 직접 읽은 스택 포인터의 낮은 주소 | 시험 함수의 가장 깊은 지점에서 기록 |
| 함수별 프레임 | 선택한 바이너리에서 각 함수가 쓰는 스택 공간 | GCC의 `.su` 보고서 |

아래 그림에서 패턴이 남은 구간의 길이가 스캔 결과입니다. SP가 내려가도 해당 메모리에 쓰지 않았다면 패턴은 그대로일 수 있습니다. 따라서 이 방법은 주소를 예약한 깊이와 실제로 덮어쓴 경계를 구별해야 합니다.

![높은 주소에서 낮은 주소로 자라는 main 스택에서 덮인 영역과 패턴 잔여 영역을 나누며, 데이터를 쓰지 않고 SP만 내리면 패턴 경계가 따라오지 않는 관계](/images/blog/modern-recipes/diagrams/part8-09-stack-pattern.svg)

## C 진입 전에 예약 영역을 채웁니다

실행 중인 C 함수에서 자기 스택 전체를 패턴으로 덮으면 복귀 주소와 지역 변수도 손상됩니다. 예제는 리셋 진입 직후, 스택을 쓰는 C 함수로 넘어가기 전에 채웁니다. [CMSIS 시작 파일의 벡터 배치](https://arm-software.github.io/CMSIS_6/main/Core/startup_c_pg.html)처럼 코어는 첫 값에서 초기 MSP를 읽고, 다음 어셈블리는 레지스터만 사용해 예약된 스택 영역을 초기화합니다.

다음 `main-stack-fill.S`가 초기 채움 단계입니다. `Reset_C`는 뒤의 실행 스크립트가 생성하는 데이터 복사·0 초기화와 예제 실행 진입점입니다.

```asm title="main-stack-fill.S"
.syntax unified
.cpu cortex-m3
.thumb
.section .text.Reset_Handler,"ax",%progbits
.global Reset_Handler
.thumb_func
Reset_Handler:
    cpsid i
    ldr r0, =_stack_limit
    ldr r1, =_stack_top
    ldr r2, =0xA5A5A5A5
1:
    cmp r0, r1
    bhs 2f
    str r2, [r0], #4
    b 1b
2:
    b Reset_C
```

스크립트의 링커 설정은 64 KB RAM의 맨 위 2 KB를 main 스택으로 예약합니다. 2 KB는 이 시험의 입력값입니다. 아래 두 assertion은 경계의 8바이트 정렬과 일반 데이터 영역의 침범을 링크 단계에서 확인합니다. 전체 링커 파일은 작업 폴더의 `linker.ld`로 생성됩니다.

```ld title="stack-region-fragment"
_stack_top = ORIGIN(RAM) + LENGTH(RAM);
_stack_limit = _stack_top - 2048;
ASSERT((_stack_top & 7) == 0 && (_stack_limit & 7) == 0, "stack alignment")
ASSERT(_ebss <= _stack_limit, "RAM sections overlap main stack")
```

이 예제에서는 일반 인터럽트를 차단한 상태로 실행하고, 다른 태스크·DMA(Direct Memory Access)는 사용하지 않습니다. 제품의 메모리 배치에서는 힙, 보존 데이터, 다른 스택까지 함께 예약해야 합니다. 링커의 영역 분리와 실행 중 접근을 막는 보호 기능은 역할이 다릅니다.

### 스캔 함수는 잔여 바이트만 반환합니다

다음 파일은 낮은 경계부터 연속된 패턴 워드 수를 세고 바이트로 바꿉니다. 호출자는 `base`가 `words`개 워드를 읽을 수 있는 영역을 가리키도록 전달합니다. `words`가 0이면 NULL 포인터도 허용합니다.

```c title="watermark.c"
#include <stddef.h>
#include <stdint.h>

size_t stack_untouched_bytes(const volatile uint32_t *base, size_t words) {
    size_t untouched = 0;
    while (untouched < words && base[untouched] == UINT32_C(0xA5A5A5A5)) {
        ++untouched;
    }
    return untouched * sizeof(uint32_t);
}
```

스택 2,048 B에서 이 함수가 뒤의 시험에서 얻는 1,480 B를 반환하면 패턴 잔여량은 1,480 B, 덮인 범위는 568 B입니다. 스캐너 자신의 호출과 시작 코드가 쓰는 스택도 같은 예약 영역의 관측에 들어갑니다.

## SP만 내리기와 실제로 쓰기를 비교합니다

두 시험 함수는 똑같이 512 B를 예약했다가 복구합니다. 첫 함수는 그 메모리를 쓰지 않고, 두 번째는 128워드를 `0x3c3c3c3c`로 채웁니다. 반환값은 예약한 구간의 낮은 주소입니다. 512는 스택 정렬을 유지하는 시험 크기이며, 어느 함수도 2 KB 예약 영역을 넘어가도록 호출하지 않습니다.

```asm title="stack-probes.S"
.syntax unified
.cpu cortex-m3
.thumb
.text
.global reserve_only
.thumb_func
reserve_only:
    sub sp, sp, #512
    mov r0, sp
    add sp, sp, #512
    bx lr

.global reserve_and_touch
.thumb_func
reserve_and_touch:
    sub sp, sp, #512
    mov r0, sp
    movs r1, #128
    ldr r2, =0x3c3c3c3c
1:
    str r2, [r0], #4
    subs r1, r1, #1
    bne 1b
    mov r0, sp
    add sp, sp, #512
    bx lr
```

스캔은 시작 코드 진입 뒤, `reserve_only()` 뒤, `reserve_and_touch()` 뒤에 수행합니다. 출력 함수가 관측을 바꾸지 않도록 세 결과를 모두 저장한 다음 출력합니다. 실제로 얻은 결과는 아래 실행 절에서 봅니다.

## 함수별 보고서는 호출 경로에 맞춰 읽습니다

GCC의 `-fstack-usage`는 함수별 이름·바이트 수·분류를 `.su` 파일에 기록합니다. [GCC 14.2 매뉴얼](https://gcc.gnu.org/onlinedocs/gcc-14.2.0/gcc.pdf#page=337)의 `-fstack-usage` 설명에서 `static`은 고정된 프레임, `dynamic`은 함수 안에서도 스택이 움직이는 경우입니다. `dynamic,bounded`라면 보고된 값은 그 함수의 사용 상한이고, `dynamic`만 있으면 추가 동적 사용량까지 고정 상한으로 읽을 수 없습니다.

다음 `frames.c`는 `outer()`의 지역 배열을 유지한 채 `leaf()`를 호출합니다. `noinline`과 `noclone`은 이 시험의 두 함수를 별도로 남기고, `volatile` 배열은 실제 메모리 접근을 남기기 위한 설정입니다. 최적화된 제품의 호출 구조와 같다는 뜻은 아닙니다.

```c title="frames.c"
#include <stdint.h>

volatile uintptr_t leaf_sp;

__attribute__((noinline, noclone))
uint32_t leaf(uint32_t seed) {
    volatile uint8_t frame[96];
    for (unsigned i = 0; i < sizeof(frame); ++i) frame[i] = (uint8_t)(seed + i);
    uintptr_t sp;
    __asm__ volatile("mov %0, sp" : "=r"(sp));
    leaf_sp = sp;
    return (uint32_t)frame[0] + frame[95];
}

__attribute__((noinline, noclone))
uint32_t outer(uint32_t seed) {
    volatile uint8_t frame[32];
    frame[0] = (uint8_t)seed;
    frame[31] = (uint8_t)(seed + 1u);
    uint32_t result = leaf(seed);
    return result + frame[0] + frame[31];
}
```

`outer()`가 호출된 상태에서 `leaf()`도 실행되므로 두 프레임은 동시에 존재합니다. 이 경로는 두 함수의 보고값을 합쳐 읽습니다. 반면 서로 호출하지 않고 차례로 끝나는 함수들의 프레임을 모두 더하면 실제보다 큰 값이 됩니다. 어셈블리 함수와 라이브러리, 인터럽트 진입 시 저장되는 상태는 해당 C 함수의 `.su` 행만으로 채워지지 않습니다.

## 예제 실행과 관측 결과

저장소 루트에서 다음을 실행합니다. 스크립트는 본문의 네 파일을 추출하고 벡터 테이블·링커 설정·실행용 C 코드를 작업 폴더에 생성합니다. 이 예제는 Arm GNU Toolchain 14.2.Rel1의 GCC 14.2.1, Cortex-M3용 `-mcpu=cortex-m3 -mthumb -O2 -ffreestanding -fno-builtin`, QEMU 11.1.4 `mps2-an385` 구성입니다. 표준 라이브러리와 RTOS(Real-Time Operating System)는 연결하지 않습니다.

```bash
ARM_TOOLCHAIN_BIN=/path/to/arm-gnu-toolchain/bin \
STACK_WORK=/tmp/modern-stack \
node scripts/verify-modern-recipes-stack.mjs
```

다음은 QEMU의 실제 출력입니다. `free`는 패턴 잔여량, `touched_span`은 전체에서 그 값을 뺀 범위, `sp_drop`은 호출자에서 시험 함수의 낮은 SP까지의 거리입니다. 단위는 모두 바이트입니다.

```text
baseline free=1988 touched_span=60
reserve_only free=1988 touched_span=60 sp_drop=512
touch512 free=1480 touched_span=568 sp_drop=512
outer+leaf sp_drop=136 result=124
```

처음 60 B에는 `Reset_C`의 8 B, 실행용 `app`의 48 B, 스캐너의 4 B가 들어갑니다. 두 어셈블리 함수의 호출자 프레임은 56 B이므로 512 B를 실제로 쓰면 전체에서 568 B가 덮입니다. 처음 60 B에서 늘어난 양은 508 B입니다. 스캔 결과의 차이를 곧바로 한 함수의 프레임 크기로 읽으면 이 차이를 놓칩니다.

작업 폴더에서 `cat frames.su`로 읽는 보고서는 다음과 같습니다.

```text
frames.c:6:10:leaf  96  static
frames.c:16:10:outer  40  static
```

실제 파일의 필드는 탭으로 구분됩니다. 앞은 위치와 함수 이름, 가운데는 바이트 수, 끝은 분류입니다. 가장 큰 함수 하나만 고르면 96 B이지만 이 호출 경로는 **40 + 96 = 136 B**이며, `leaf()` 안에서 기록한 SP 차이도 136 B입니다. 시작 코드와 호출자인 `app()`의 프레임은 이 두 함수의 합에 포함하지 않았습니다.

`reserve_only()`는 SP를 512 B 내렸는데도 스캔 결과를 바꾸지 않았습니다. 패턴이 그대로 남았기 때문입니다. `reserve_and_touch()`는 같은 깊이에 실제로 써서 덮인 경계가 내려갔습니다. 패턴 잔여량을 전체에서 뺀 값은 **관측한 덮인 범위**로 기록하고, 예약 깊이의 최댓값으로 이름 붙이지 않습니다. 쓴 데이터가 우연히 패턴과 같은 경우에도 같은 문제가 생깁니다.

스크립트는 `.su` 보고서와 `leaf_sp`를 대조하고, 주소·정의되지 않은 동작 검사기를 켠 호스트 시험에서 스캐너의 빈 범위·전체 패턴·일부 변경·첫 워드 변경을 확인합니다. 또 일반 데이터가 스택 영역을 침범하는 링커 입력은 `RAM sections overlap main stack` 오류로 거절되는지 확인합니다.

### FreeRTOS의 반환값도 단위를 먼저 봅니다

FreeRTOS V11.2.0의 [`uxTaskGetStackHighWaterMark2()`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/task.h)는 `configSTACK_DEPTH_TYPE`으로 최소 잔여 워드 수를 반환합니다. 바이트로 바꾸려면 `(size_t)free_words * sizeof(StackType_t)`를 사용합니다. 비슷한 이름의 `uxTaskGetStackHighWaterMark()`는 반환형이 `UBaseType_t`입니다. 사용할 API의 `INCLUDE_...` 설정도 함께 켭니다. [`tasks.c`의 스캔 구현](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L6364-L6377)도 연속된 채움 바이트 수를 `sizeof(StackType_t)`로 나누므로, 단위와 패턴 방식의 관측 범위를 함께 읽습니다.

이것은 이 글의 main 스택 스캐너를 FreeRTOS 내부에 그대로 넣으라는 뜻이 아닙니다. 태스크 스택은 커널 API로 확인합니다. V11.2.0에서 MPU(Memory Protection Unit, 메모리 보호 장치)를 사용하지 않는 `ARM_CM3` 구성에서 overflow 검사는 [`vTaskSwitchContext()`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c) 안의 `taskCHECK_FOR_STACK_OVERFLOW()`가 수행하고, 설정한 검사 매크로가 오류를 발견하면 애플리케이션의 훅을 호출합니다. 검사 방식 1·2의 실제 검출 사례와 훅 문맥은 [PRTOS 스택 오버플로](/blog/embedded/rtos/practical-internals/part4-06-stack-overflow)에서 별도로 다룹니다.

## 관측에서 제품의 스택 예산으로 넘어가기

제품에서는 태스크별 정상·오류·재시도 경로와 실제 호출 관계를 묶고, 인터럽트 중첩·부동소수점 문맥·라이브러리 호출에 필요한 공간을 더 분석합니다. 이 시험은 main 스택 하나와 지정한 세 호출만 실행했고, 예외·인터럽트·RTOS 스케줄러 경로는 실행하지 않았습니다.

| 확인 수단 | 확인하는 사건 | 별도로 필요한 근거 |
|---|---|---|
| 패턴 스캔 | 낮은 경계부터 남은 채움 값 | 미실행 경로, 쓰지 않은 예약 공간 |
| `.su`와 호출 관계 | 함수 프레임이 동시에 존재하는 경로 | 어셈블리·동적 크기·재귀·간접 호출 |
| 컴파일러 스택 보호 | 함수의 확인용 값인 카나리(canary) 변경 | 해당 함수의 계측 여부와 검사 시점 |
| MPU 보호 영역 | 접근 금지 영역에 대한 접근 | 실제 칩의 영역 정렬·권한·예외 처리 |

컴파일러 스택 보호와 MPU는 이 시험에서 실행하지 않았습니다. 컴파일러 스택 보호의 동작은 [GCC 14.2 계측 옵션](https://gcc.gnu.org/onlinedocs/gcc-14.2.0/gcc/Instrumentation-Options.html), MPU 영역 설정은 [2-07 ARM MPU](/blog/embedded/modern-recipes/part2-07-arm-mpu)와 해당 칩 문서에서 이어 확인합니다. 스택 크기는 실행 기록, 호출 경로와 이런 별도 비용을 합쳐 정하고, 컴파일 옵션이나 오류 처리 코드를 바꾸면 같은 조건으로 다시 확인합니다.

다음은 [펌웨어 용량 줄이기](/blog/embedded/modern-recipes/part8-10-code-size-optimization)입니다. 여기서 다룬 실행 중 RAM 사용량과 별개로, 플래시에 저장할 이미지에서 불필요한 코드와 데이터를 제거합니다.

## 관련 항목

- [8-08 ARM NEON 심화](/blog/embedded/modern-recipes/part8-08-neon) — 대상과 컴파일 옵션에 따라 바뀌는 생성 코드를 비교합니다.
- [PRTOS 스택 오버플로](/blog/embedded/rtos/practical-internals/part4-06-stack-overflow) — 태스크별 워드 단위와 overflow 훅·카나리·MPU의 검출 사례를 읽습니다.
- [8-01 동적 메모리](/blog/embedded/modern-recipes/part8-01-dynamic-memory) — 스택과 별도로 확보할 힙 영역과 할당 방식을 확인합니다.
