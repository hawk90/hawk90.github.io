---
title: "Cortex-M 레지스터 구조 분석 — R0~R15·xPSR·CONTROL·Mask Registers"
slug: "embedded/modern-recipes/part2-03-arm-registers"
date: 2026-04-11T09:15:00
description: "Cortex-M4F에서 task를 바꾼 뒤 float 합계만 다른 task의 값으로 바뀌는 문제를 따라가며, R0~R15와 S0~S31을 컴파일러, 하드웨어, context switch 코드 중 누가 저장하는지 나누고 디버거에서 볼 레지스터를 정합니다."
series: "Modern Embedded Recipes"
seriesOrder: 15
tags: [recipes, arm, registers]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **레지스터를 외울 때는 이름보다 누가 저장하는지를 봅니다.** 함수 호출에서는 컴파일러가, 예외가 들어올 때는 하드웨어가, task를 바꿀 때는 context switch 코드가 각각 일부만 저장합니다. 아무도 맡지 않은 레지스터가 있으면 값이 섞입니다.

## 어떤 상황에서 쓰나

Cortex-M3에서 쓰던 자체 RTOS를 Cortex-M4F(FPU가 있는 M4)로 옮겼습니다. 이 RTOS는 task를 바꿀 때 R4~R11과 LR을 저장합니다. 두 task가 각자 센서 값의 평균을 `float`로 구합니다. 정수를 쓰는 코드는 모두 정상인데, 평균만 가끔 엉뚱한 값이 나옵니다. 잘 보면 다른 task가 더하던 값입니다. 두 task는 변수를 공유하지 않습니다.

메모리를 아무리 봐도 원인이 없습니다. 합계는 메모리가 아니라 레지스터에 있었기 때문입니다. 이 글은 이 문제를 따라가며 레지스터를 나누어 보고, 마지막에 디버거로 멈췄을 때 어떤 레지스터부터 볼지 정리합니다. 기준은 Armv7-M의 [Architecture Reference Manual](https://developer.arm.com/documentation/ddi0403/ee/)(DDI 0403E.e)입니다.

## 레지스터마다 저장하는 쪽이 다릅니다

정수 연산에 쓰는 레지스터는 R0~R15의 16개이고, M4F에는 `float`용 S0~S31이 더 있습니다. 모두 32-bit입니다.

| 레지스터 | 하는 일 | 함수를 부를 때 | 예외가 들어올 때 | task를 바꿀 때 |
| --- | --- | --- | --- | --- |
| R0~R3 | 인자, 반환값 | 부르는 쪽 | 하드웨어 | - |
| R4~R11 | 지역 변수 | 불린 쪽 | - | 코드가 저장 |
| R12 | 임시 값 | 부르는 쪽 | 하드웨어 | - |
| R13 (SP) | stack의 현재 위치 | 불린 쪽 | - | 코드가 저장 |
| R14 (LR) | 돌아갈 주소 | 부르는 쪽 | 하드웨어 | - |
| R15 (PC) | 실행할 주소 | - | 하드웨어 | - |
| xPSR | 상태 비트 | - | 하드웨어 | - |
| S0~S15, FPSCR | `float` 인자, 임시 값, FPU 상태 | 부르는 쪽(FPSCR은 상태 비트만) | 하드웨어(FPU를 썼을 때) | - |
| S16~S31 | `float` 지역 변수 | 불린 쪽 | - | 코드가 저장 |

함수를 부를 때의 규칙은 Arm의 호출 규약 [AAPCS32](https://github.com/ARM-software/abi-aa/blob/2024Q3/aapcs32/aapcs32.rst)가 정합니다. "부르는 쪽"(caller-saved)은 함수를 부르고 나면 값이 바뀔 수 있다는 뜻이고, "불린 쪽"(callee-saved)은 그 레지스터를 쓰려면 원래 값을 돌려놓아야 한다는 뜻입니다. R9의 역할은 플랫폼이 따로 정할 수 있습니다. FPSCR에서 호출 뒤에 바뀔 수 있는 것은 비교 결과와 누적된 오류 표시뿐이고, 반올림 방식 같은 설정은 보통의 함수가 바꾸지 않습니다.

표의 세 번째와 네 번째 열을 비교하면 하드웨어가 저장하는 것은 대체로 "부르는 쪽" 레지스터입니다. 그래서 예외 handler를 보통의 C 함수로 쓸 수 있습니다. 나머지는 handler가 함수 규칙대로 돌려놓습니다.

task를 바꿀 때는 다릅니다. handler가 끝나면 원래 코드가 아니라 다른 task로 돌아가므로, 나머지 레지스터도 코드가 직접 저장해야 합니다. 마지막 열이 그 목록입니다.

### 합계는 S16에 있습니다

평균을 구하는 함수를 컴파일해 봅니다.

```c title="avg.c"
extern float read_sensor(void);          /* may wait: other tasks run meanwhile */

float average(int n) {
    float sum = 0.0f;
    for (int i = 0; i < n; i++)
        sum += read_sensor();
    return sum / (float)n;
}
```

```bash
arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -mfloat-abi=hard -mfpu=fpv4-sp-d16 -O2 -c avg.c
arm-none-eabi-objdump -d --no-show-raw-insn avg.o
```

arm-none-eabi-gcc 16.2.0의 출력에서 반복문 부분입니다.

```text
  10:	bl	0 <read_sensor>
  14:	adds	r4, #1
  16:	cmp	r5, r4
  18:	vadd.f32	s16, s16, s0
  1c:	bne.n	10 <average+0x10>
```

`read_sensor()`의 반환값은 `s0`에 오고, 합계 `sum`은 `s16`에 있습니다. 함수를 부른 뒤에도 남아야 하는 값이라 컴파일러가 "불린 쪽"이 지켜 주는 레지스터를 골랐습니다. `read_sensor()`가 센서를 기다리는 동안 다른 task가 실행되면, `s16`을 지키는 일은 context switch 코드의 몫입니다.

Cortex-M3에는 FPU가 없으므로 이 RTOS의 코드는 S 레지스터를 모릅니다. M4F에서 그대로 쓰면 `s16`은 아무도 저장하지 않습니다. 두 task가 같은 `average()`를 돌리면 합계도 같은 `s16`에 놓이고, 처음에 본 증상이 나타납니다.

FreeRTOS의 `ARM_CM3` 포트를 M4F에서 그대로 쓰면 더 나쁩니다. 이 포트는 LR을 task마다 저장하지 않아서 `float`를 쓰지 않는 task까지 죽을 수 있습니다. 그 과정은 [PRTOS 2-05](/blog/embedded/rtos/practical-internals/part2-05-cortex-m-context)에서 따라갑니다.

## SP는 두 개입니다

저장할 곳은 stack입니다. Cortex-M의 SP는 이름은 하나지만 실제 레지스터는 둘입니다.

- **MSP(Main Stack Pointer)**: reset 직후와 모든 예외 handler가 씁니다.
- **PSP(Process Stack Pointer)**: `CONTROL`의 SPSEL 비트를 1로 하면 handler 밖의 코드가 씁니다. Arm 문서는 handler 밖의 상태를 Thread mode, handler가 도는 상태를 Handler mode라고 부릅니다. RTOS는 task마다 stack을 따로 두고 PSP로 가리킵니다.

handler는 항상 MSP를 쓰므로 인터럽트가 겹쳐 들어와도 task의 stack은 레지스터를 저장할 만큼만 더 필요합니다.

```c
/* fill PSP first: SPSEL takes effect at once */
__set_PSP(task_stack_top);
__set_CONTROL(__get_CONTROL() | CONTROL_SPSEL_Msk);   /* CMSIS adds the ISB */
```

순서를 거꾸로 하면 아직 정하지 않은 주소를 stack으로 쓰게 됩니다.

## 예외가 들어올 때 stack에 쌓이는 것

task가 도는 중에 예외가 들어오면 하드웨어는 표의 레지스터를 그 task의 stack, 곧 PSP가 가리키는 곳에 쌓습니다. 이 묶음이 stack frame입니다. 그림은 이어서 task를 바꾸는 코드까지 저장을 마친 모습입니다. 색이 다른 두 부분을 누가 저장했는지 봅니다.

![task stack에 저장된 레지스터. 하드웨어가 xPSR부터 R0까지, handler가 EXC_RETURN과 R4~R11을 저장해 68 byte. FPU를 쓴 task는 하드웨어가 S0~S15와 FPSCR을, handler가 S16~S31을 더해 204 byte.](/images/blog/modern-recipes/diagrams/part2-03-task-stack-frame.svg)

숫자는 저장이 끝난 주소에서 떨어진 byte 수입니다. handler는 PSP의 값을 R0에 옮겨 내려가며 저장하고, 마지막 주소를 task의 정보에 적어 둡니다. PSP 레지스터 자체는 아직 하드웨어가 저장한 부분의 끝, 곧 R0이 저장된 칸을 가리킵니다. FPU를 한 번이라도 쓴 task는 68 byte가 아니라 204 byte가 필요합니다. task의 stack 크기를 정할 때 이 차이를 더합니다. 시작 주소를 8의 배수로 맞추느라 4 byte가 더 들어갈 수도 있습니다.

### LR의 특별한 값 EXC_RETURN

handler에 들어온 순간의 LR은 주소가 아닙니다. 하드웨어가 "어디로, 어떤 frame으로 돌아갈지"를 적어 둔 값이고 EXC_RETURN이라고 부릅니다(Table B1-9).

| EXC_RETURN | 돌아갈 곳 | frame |
| --- | --- | --- |
| `0xFFFFFFF1` | 다른 handler, MSP | 기본 |
| `0xFFFFFFF9` | handler 밖의 코드, MSP | 기본 |
| `0xFFFFFFFD` | handler 밖의 코드, PSP | 기본 |
| `0xFFFFFFE1`, `0xFFFFFFE9`, `0xFFFFFFED` | 위와 같은 순서 | FPU 레지스터 포함(bit 4 = 0) |

handler가 `BX LR`로 끝나면 하드웨어가 이 값을 보고 맞는 stack에서 frame을 꺼냅니다. SVC(소프트웨어로 일으키는 예외) handler에서 LR을 읽으면 상황에 따라 값이 바뀝니다. QEMU `mps2-an386`(Cortex-M4F)에서 실행한 결과이고, 환경은 뒤의 "QEMU에서 직접 돌려 보기"에 있습니다.

```text
CONTROL at reset = 0x00000000
EXC_RETURN (thread, MSP)         = 0xFFFFFFF9
SVC IPSR = 0x0000000B
CONTROL after SPSEL = 0x00000002
EXC_RETURN (thread, PSP)         = 0xFFFFFFFD
CONTROL after FP op = 0x00000006
EXC_RETURN (thread, PSP, FP ctx) = 0xFFFFFFED
SysTick IPSR = 0x0000000F
```

SPSEL을 켜면 `CONTROL`이 `0x2`가 되고 EXC_RETURN은 PSP를 가리킵니다. FPU 명령을 처음 실행하면 FPCA(FPU 사용 중) 비트가 켜져 `0x6`이 되고, 그 뒤의 예외부터 bit 4가 0입니다. 이 비트가 "이 task의 `float` 레지스터도 저장해야 하는가"의 답입니다.

## task를 바꾸는 코드

task를 바꾸는 일은 보통 PendSV handler가 합니다. PendSV는 소프트웨어가 요청하는 예외이고, 우선순위를 가장 낮게 두면 다른 인터럽트가 모두 끝난 뒤에 실행됩니다. M4F에 맞는 handler는 다음과 같습니다. `current_tcb`는 지금 task의 정보를 담은 구조체인 TCB(Task Control Block)를 가리키고, 그 첫 칸에 저장이 끝난 SP를 둡니다. `scheduler_next()`는 `current_tcb`를 다음 task로 바꿉니다.

```asm
PendSV_Handler:
    cpsid i                          @ IRQ disable

    mrs r0, psp                      @ R0 = PSP (current task stack)

    @ EXC_RETURN bit 4 = 0: this task used the FPU
    tst r14, #0x10
    it eq
    vstmdbeq r0!, {s16-s31}

    @ hardware already pushed R0-R3, R12, LR, PC, xPSR
    stmdb r0!, {r4-r11, lr}

    @ save SP to TCB
    ldr r1, =current_tcb
    ldr r1, [r1]
    str r0, [r1]

    @ scheduler
    bl scheduler_next

    @ load next TCB → SP
    ldr r1, =current_tcb
    ldr r1, [r1]
    ldr r0, [r1]

    @ pop R4 ~ R11
    ldmia r0!, {r4-r11, lr}

    tst r14, #0x10
    it eq
    vldmiaeq r0!, {s16-s31}

    msr psp, r0                      @ PSP = new task stack
    cpsie i
    bx lr                            @ EXC_RETURN of the new task
```

`tst r14, #0x10`이 EXC_RETURN의 bit 4를 봅니다. 0이면 S16~S31을 저장하고, 되돌릴 때는 새 task의 EXC_RETURN으로 다시 판단합니다. 그래서 LR도 R4~R11과 함께 task의 stack에 넣습니다. 한 task만 FPU를 썼을 때 LR을 바꾸지 않고 돌아가면 하드웨어가 크기가 다른 frame을 꺼내 PSP가 72 byte 어긋납니다.

처음의 RTOS에 없던 것은 `vstmdbeq`와 `vldmiaeq`입니다. FreeRTOS의 `ARM_CM3` 포트에는 task마다 LR을 저장하는 부분도 없습니다.

`vstmdbeq`는 하는 일이 하나 더 있습니다. 하드웨어는 S0~S15의 자리만 비워 두고, handler가 FPU 명령을 처음 실행할 때 실제로 씁니다. 이것을 lazy stacking이라고 합니다(B1.5.7절). handler에 FPU 명령이 하나도 없으면 S0~S15도 메모리에 쓰이지 않은 채 다음 task로 넘어갑니다. **S16~S31만 섞이는 것이 아니라 하드웨어가 맡은 줄 알았던 S0~S15까지 섞입니다.**

FreeRTOS V11.2.0의 `ARM_CM4F` 포트도 같은 순서로 저장합니다(`portable/GCC/ARM_CM4F/port.c`의 `xPortPendSVHandler`). 다만 인터럽트를 막는 구간이 다릅니다. 위 코드는 처음부터 끝까지 `cpsid i`로 막지만, FreeRTOS는 다음 task를 고르는 `vTaskSwitchContext` 앞뒤만 BASEPRI로 막습니다. FreeRTOS를 쓴다면 이 코드를 직접 쓸 필요 없이 칩에 맞는 포트를 고르면 됩니다. 한 줄씩의 설명은 [PRTOS 2-05](/blog/embedded/rtos/practical-internals/part2-05-cortex-m-context)에 있습니다.

### QEMU에서 직접 돌려 보기

위 handler로 두 task가 `s16`에 서로 다른 값을 둔 채 번갈아 양보하게 했습니다. `.S` 파일에는 `.syntax unified`와 `.thumb`만 더했고, C 쪽은 `current_tcb`, `scheduler_next()`, 처음 stack의 내용을 준비합니다.

처음 실행하는 task는 저장된 적이 없으므로 저장된 것처럼 꾸며 놓습니다. 높은 주소부터 xPSR = `0x01000000`, PC = task 함수, LR, R12, R3~R1, R0 = 인자를 넣고, 그 아래에 EXC_RETURN = `0xFFFFFFFD`와 R11~R4를 둡니다. 그림의 왼쪽과 같은 모양입니다.

- 도구: arm-none-eabi-gcc 16.2.0, [CMSIS_6](https://github.com/ARM-software/CMSIS_6)의 `core_cm4.h`, 표준 라이브러리 없이 `-nostdlib`
- 보드: QEMU 11.1.3 `qemu-system-arm -M mps2-an386`
- 하네스: vector table과 `.data`, `.bss`를 준비하는 `startup.c`, FLASH `0x00000000`과 RAM `0x20000000`의 `link.ld`

CMSIS에 필요한 장치 헤더는 하나입니다. `harness/an386.h`로 저장하고 C 파일에서 include합니다. 이 시리즈의 다른 QEMU 실행도 같은 구성을 씁니다.

```c
/* minimal device header for QEMU mps2-an386 (Cortex-M4) to use CMSIS core_cm4.h */
#pragma once
typedef enum IRQn {
  NonMaskableInt_IRQn = -14, HardFault_IRQn = -13, MemoryManagement_IRQn = -12,
  BusFault_IRQn = -11, UsageFault_IRQn = -10, SVCall_IRQn = -5, DebugMonitor_IRQn = -4,
  PendSV_IRQn = -2, SysTick_IRQn = -1, UART0RX_IRQn = 0
} IRQn_Type;
#define __CM4_REV              0x0001U
#define __MPU_PRESENT          1U
#define __FPU_PRESENT          1U
#define __NVIC_PRIO_BITS       3U
#define __Vendor_SysTickConfig 0U
#include "core_cm4.h"
```

출력에는 디버거를 통해 PC의 터미널로 글자를 보내는 semihosting을 씁니다. `r0`에 기능 번호, `r1`에 문자열 주소를 넣고 `bkpt 0xab`를 실행하면 됩니다. `0x04`가 문자열을 쓰는 `SYS_WRITE0`입니다([Semihosting 명세](https://github.com/ARM-software/abi-aa/blob/2024Q3/semihosting/semihosting.rst)).

```c
static inline int semi(int op, const void *arg) {
    register int r0 __asm__("r0") = op;
    register const void *r1 __asm__("r1") = arg;
    __asm__ volatile("bkpt 0xab" : "+r"(r0) : "r"(r1) : "memory");
    return r0;
}

void puts_(const char *s) {
    semi(0x04, s);
}
```

```bash
arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -mfloat-abi=hard -ffreestanding -O1 -g \
  -Iharness -ICMSIS_6/CMSIS/Core/Include -nostdlib -T harness/link.ld \
  harness/startup.c harness/semi.c main.c pendsv.S -o p2-03.elf
qemu-system-arm -M mps2-an386 -nographic -monitor none -serial none \
  -semihosting-config enable=on,target=native,userspace=on -kernel p2-03.elf
```

`userspace=on`은 권한이 낮은(unprivileged) 코드에서도 출력하게 합니다. 이 옵션 없이 그런 코드에서 `bkpt 0xab`를 실행하면 출력 대신 HardFault로 끝났습니다.

```text
task A s16 bits = 0x3FA00000
task B s16 bits = 0x40200000
task A s16 bits = 0x3FA00000
task B s16 bits = 0x40200000
task A s16 bits = 0x3FA00000
task B s16 bits = 0x40200000
done
```

`0x3FA00000`은 1.25f, `0x40200000`은 2.5f입니다. 양보하고 돌아온 뒤에도 자기 값을 갖고 있으므로 S16이 제대로 저장되고 복원됐습니다. `vstmdbeq`와 `vldmiaeq`가 없는 handler라면 task A가 돌아왔을 때 `s16`에는 B가 마지막으로 쓴 2.5f가 남아 있어야 합니다. 이쪽은 위 규칙에서 나온 예상이고 실행하지는 않았습니다. 직접 보려면 위 handler에서 이 두 줄과 바로 앞의 `it eq`를 빼고 다시 빌드합니다. QEMU로는 값이 맞는지만 볼 수 있고 걸리는 시간은 잴 수 없습니다.

## 지금 무엇이 실행 중이고 무엇이 막혔나

나머지 레지스터는 값을 담지 않고 코어의 상태를 나타냅니다. Cortex-A에서 넘어왔다면 CPSR, SPSR과 mode마다 따로 있는 레지스터를 찾게 되지만, Cortex-M에는 없습니다. 이름 하나에 실제 레지스터가 둘인 것은 SP뿐입니다.

| 레지스터 | 볼 비트 | 뜻 |
| --- | --- | --- |
| xPSR | bit 8~0 (IPSR) | 실행 중인 예외 번호. 0이면 handler가 아님. 코드에서는 `__get_xPSR() & 0x1FF` |
| xPSR | bit 24 (T) | Thumb 상태. Cortex-M에서는 항상 1이어야 함 |
| xPSR | bit 31~27 (N, Z, C, V, Q) | 연산 결과. M4는 bit 19~16(GE)도 사용 |
| CONTROL | bit 0 (nPRIV) | 1이면 권한이 낮음 |
| CONTROL | bit 1, bit 2 (SPSEL, FPCA) | PSP 사용, FPU 사용 |
| PRIMASK | bit 0 | 1이면 NMI와 HardFault를 뺀 모든 예외를 막음 |
| FAULTMASK | bit 0 | 1이면 NMI를 뺀 모든 예외를 막음 |
| BASEPRI | bit 7~0 | 0이 아니면 우선순위 값이 이 값 이상인 예외를 막음 |

FAULTMASK와 BASEPRI는 Cortex-M3부터 있고 M0, M0+에는 없습니다.

IPSR은 인터럽트 번호와 다릅니다. 칩의 인터럽트는 16부터 시작하므로 CMSIS의 `IRQn`은 IPSR에서 16을 뺀 값입니다. 앞의 출력에서 SVC는 11, SysTick은 15였습니다.

### PRIMASK와 BASEPRI

PRIMASK는 모두 막고, BASEPRI는 덜 급한 것만 막습니다. 우선순위는 값이 작을수록 급합니다.

```c
/* block everything; put the old state back so that nesting works */
uint32_t old = __get_PRIMASK();
__disable_irq();
/* ... */
__set_PRIMASK(old);

/* block priority values 5 and up; 0 to 4 still run */
uint32_t old_basepri = __get_BASEPRI();
__set_BASEPRI(5 << (8 - __NVIC_PRIO_BITS));
/* ... */
__set_BASEPRI(old_basepri);
```

QEMU에서 IRQ0의 우선순위를 3, IRQ1을 6으로 두고, BASEPRI로 막은 구간 안에서 둘을 함께 요청했습니다.

```text
BASEPRI = 5 << (8 - __NVIC_PRIO_BITS); pend IRQ0 and IRQ1
  BASEPRI register = 0x000000A0
  IRQ0 (prio 3) ran
  (still inside BASEPRI section)
  IRQ1 (prio 6) ran
  BASEPRI = 0
```

3인 IRQ0은 막은 구간 안에서 바로 실행됐습니다. 6인 IRQ1은 BASEPRI를 0으로 되돌리는 순간 실행되므로, 그다음에 찍은 `BASEPRI = 0`보다 먼저 나왔습니다. FreeRTOS도 critical section에서 BASEPRI를 `configMAX_SYSCALL_INTERRUPT_PRIORITY`로 올립니다. 이보다 급한 인터럽트는 계속 실행되는 대신 FreeRTOS API를 부를 수 없습니다.

## 디버거에서 볼 순서

멈춘 자리에서 다음 순서로 읽습니다. 앞의 값이 뒤에서 볼 곳을 정합니다.

| 순서 | 볼 값 | 판단 |
| ---: | --- | --- |
| 1 | IPSR | 0이면 task나 `main`. 3이면 HardFault, 16 이상이면 칩의 인터럽트 |
| 2 | handler 첫 줄의 LR | bit 2가 1이면 frame은 PSP, 0이면 MSP에 있음 |
| 3 | handler 첫 줄에서 그 SP + 24 | 멈추기 직전의 PC. SP + 20은 그때의 LR |
| 4 | PRIMASK, BASEPRI | 인터럽트가 오지 않을 때. 0이 아니면 누가 되돌리지 않았는지 찾음 |
| 5 | LR의 bit 4 | `float`만 깨질 때. 0인데 S16~S31을 저장하는 코드가 없으면 원인 |

처음의 문제는 5번입니다. PendSV handler에 중단점을 걸었을 때 LR이 `0xFFFFFFED`인데 handler의 디스어셈블리에 `vstmdb`가 없으면 찾은 것입니다. 고치는 방법은 위의 두 명령을 넣는 것입니다. FreeRTOS라면 `ARM_CM4F` 포트를 씁니다. FPU를 쓰지 않아도 되는 제품이라면 라이브러리까지 모두 `-mfloat-abi=soft`로 빌드해 S 레지스터를 아예 쓰지 않는 방법도 있습니다.

## 자주 보는 함정

> ⚠️ BASEPRI에 우선순위 숫자를 그대로 쓰기

우선순위 비트는 8-bit 필드의 위쪽에 있습니다. 3-bit를 구현한 칩에서 5를 막으려면 `5 << 5`, 곧 앞의 출력에 나온 `0xA0`을 써야 합니다. 5를 그대로 쓰면 구현하지 않은 아래 비트라 0으로 읽히고, 아무것도 막지 않습니다. 이 글의 QEMU 모델은 8-bit를 모두 구현하므로([2-04](/blog/embedded/modern-recipes/part2-04-cortex-m-exceptions)) 이 함정은 실제 칩에서만 볼 수 있습니다.

> ⚠️ 권한이 낮은 task에서 코어의 제어 레지스터에 접근하기

nPRIV가 1인 코드가 `SCB`나 `NVIC`의 레지스터를 읽으면 BusFault가 납니다. 소프트웨어로 인터럽트를 요청하는 `STIR`처럼 설정으로 허용할 수 있는 것은 일부뿐입니다. QEMU에서 `CONTROL`을 `0x3`으로 바꾸고 예외 상태를 담은 `SCB->ICSR`을 읽은 결과입니다.

```text
CONTROL (unprivileged, PSP) = 0x00000003
BusFault CFSR = 0x00008200
  BFAR = 0xE000ED04
```

오류의 종류를 담는 CFSR에서 bit 9(PRECISERR, 정확한 위치를 아는 BusFault)와 bit 15(BFARVALID, 주소가 유효함)가 켜졌습니다. 오류가 난 주소를 담는 BFAR는 `ICSR`의 주소입니다. 이런 접근은 SVC handler처럼 권한이 있는 코드로 옮깁니다.

> ⚠️ 새 task의 xPSR에 T 비트를 빠뜨리기

처음 stack을 꾸밀 때 xPSR을 0으로 두면 그 task로 돌아가는 순간 UsageFault(INVSTATE)가 납니다. UsageFault를 켜지 않았다면 HardFault로 올라갑니다. QEMU에서 두 경우를 실행했습니다.

```text
# SHCSR.USGFAULTENA = 1
UsageFault CFSR = 0x00020000
  UFSR.INVSTATE = 0x00000001
# SHCSR.USGFAULTENA = 0
HardFault HFSR = 0x40000000
  CFSR = 0x00020000
```

CFSR의 bit 17이 INVSTATE입니다. UsageFault를 끈 쪽은 같은 비트가 켜진 채 HFSR의 bit 30(FORCED)도 1입니다. 다른 fault가 HardFault로 올라왔다는 표시입니다. FreeRTOS V11.2.0의 `ARM_CM4F` 포트도 처음 값으로 `0x01000000`을 넣습니다(`portINITIAL_XPSR`).

> ⚠️ 인라인 어셈블리가 바꾼 레지스터를 알리지 않기

컴파일러는 `asm` 안을 읽지 않습니다. 앞의 `semi()`에서 `r0`은 입력이면서 반환값이라 바뀝니다. 그래서 `"+r"(r0)`으로 적었습니다. 입력인 `"r"`로만 적으면 컴파일러는 `bkpt` 뒤에도 `r0`에 `op`가 남아 있다고 믿고 그 값을 다시 씁니다. 입력도 출력도 아닌 레지스터를 바꾸면 세 번째 콜론 뒤의 clobber 목록에 적습니다([GCC 매뉴얼의 Extended Asm](https://gcc.gnu.org/onlinedocs/gcc/Extended-Asm.html)).

## 정리

- 예외가 들어오면 하드웨어가 R0~R3, R12, LR, PC, xPSR을 저장하고, FPU를 쓴 코드라면 S0~S15와 FPSCR의 자리도 만듭니다.
- task를 바꾸는 코드는 R4~R11, EXC_RETURN, SP를 저장해야 하고, EXC_RETURN의 bit 4가 0이면 S16~S31도 저장해야 합니다.
- handler는 MSP를, task는 PSP를 씁니다. FPU를 쓴 task는 레지스터 저장에 204 byte가 필요합니다.
- 정수는 멀쩡한데 `float`만 깨지면 메모리보다 먼저 context switch 코드가 S16~S31을 저장하는지 봅니다.

## 다음 편

[2-04: Cortex-M 예외 처리](/blog/embedded/modern-recipes/part2-04-cortex-m-exceptions)에서는 예외가 언제 실행되고 언제 기다리는지를 다룹니다. 여기서 본 PRIMASK, BASEPRI와 EXC_RETURN을 그대로 씁니다.

## 관련 항목

- [2-01: Cortex-M 시리즈 비교](/blog/embedded/modern-recipes/part2-01-cortex-m-comparison) — FPU와 BASEPRI가 있는 코어와 없는 코어
- [2-07: Cortex-M4 MPU 활용](/blog/embedded/modern-recipes/part2-07-arm-mpu) — PSP와 nPRIV로 task를 나누고 stack이 넘치면 멈추게 하는 방법
- [10-04: HardFault 분석](/blog/embedded/modern-recipes/part10-04-hardfault-analysis) — stack frame을 읽어 멈춘 명령을 찾는 handler
- [PRTOS 2-05: Cortex-M context switch](/blog/embedded/rtos/practical-internals/part2-05-cortex-m-context) — `ARM_CM3` 포트를 M4F에 쓸 때 정수 task까지 죽는 이유와 FreeRTOS의 PendSV
