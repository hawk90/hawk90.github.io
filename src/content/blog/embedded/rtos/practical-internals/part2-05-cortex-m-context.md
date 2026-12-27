---
title: "ARM Cortex-M Context Switch — PendSV·MSP/PSP 어셈블리 추적"
slug: "embedded/rtos/practical-internals/part2-05-cortex-m-context"
date: 2026-05-05T09:15:00
description: "Cortex-M4F에 Cortex-M3용 FreeRTOS 포트를 쓰면 왜 엉뚱한 task가 죽는지 PendSV 어셈블리와 EXC_RETURN으로 풉니다. 저장된 스택의 배치를 알면 멈춘 보드에서 잠든 task의 PC도 읽을 수 있습니다."
series: "Practical RTOS Internals"
seriesOrder: 15
tags: [cortex-m, pendsv, msp, psp, svc, assembly]
topics: ["embedded", "embedded/rtos"]
---

## 한 줄 요약

> **task마다 레지스터뿐 아니라 "내 스택이 어떤 모양으로 저장됐는지"도 따로 저장해야 합니다.** Cortex-M에서 그 값이 EXC_RETURN이고, 이것을 task끼리 섞으면 스택 포인터가 72바이트 어긋납니다.

## 어떤 문제를 푸는가

Cortex-M3 보드에서 잘 돌던 FreeRTOS 프로젝트를 Cortex-M4F로 옮겼습니다. 포트 파일은 `ARM_CM3` 것을 그대로 두고 컴파일 옵션만 `-mcpu=cortex-m4 -mfloat-abi=hard`로 바꿨습니다. 빌드는 오류 없이 끝나고 한동안 잘 돕니다. 그런데 한 task에서 `float` 계산을 시작하자, **소수점을 쓰지 않는 다른 task**가 엉뚱한 주소에서 HardFault로 죽습니다.

포트의 어셈블리 한 줄 차이로 생기는 일입니다. 이 글은 PendSV handler를 따라가며 task가 멈춘 자리에서 정확히 이어지려면 무엇이 저장돼야 하는지 보고, 위의 고장을 숫자로 풀어 봅니다. 같은 지식으로 멈춘 보드에서 잠든 task가 어디에 서 있는지도 읽을 수 있습니다.

기준은 FreeRTOS V11.2.0의 GCC `ARM_CM4F` 포트이고 MPU(Memory Protection Unit)를 쓰지 않는 구성입니다. 하드웨어 동작은 Armv7-M 아키텍처 매뉴얼(문서 번호 DDI 0403E.e)로 확인했습니다. 저장해야 할 것의 전체 목록은 [2-04](/blog/embedded/rtos/practical-internals/part2-04-context-switch)에 있습니다.

## 스택이 둘입니다

Cortex-M에는 스택 포인터가 두 개 있습니다.

| 스택 포인터 | 누가 쓰나 |
|---|---|
| PSP(Process Stack Pointer) | 돌고 있는 task. task마다 자기 스택을 가리킴 |
| MSP(Main Stack Pointer) | 부팅 코드와 모든 예외 handler |

task가 돌다가 인터럽트가 걸리면 하드웨어가 R0-R3, R12, LR, PC, xPSR 여덟 word를 저장합니다. 이 묶음을 예외 프레임이라고 합니다. **프레임은 PSP 쪽, 즉 task의 스택에 쌓이고** 이어서 도는 handler는 MSP를 씁니다(매뉴얼 B1.5.6). handler 도중에 또 걸린 인터럽트의 프레임은 MSP에 쌓입니다. 그래서 task 스택에는 프레임 하나와 PendSV가 이어서 저장할 자리만 더 잡으면 됩니다. 이 포트에서는 둘을 합쳐 17 word이고, FP를 쓰는 task는 51 word입니다. 스택을 8바이트로 맞추느라 1 word가 더 들 수도 있습니다. 겹친 인터럽트와 handler의 지역 변수는 MSP 쪽 크기를 정할 때 셉니다([4-06](/blog/embedded/rtos/practical-internals/part4-06-stack-overflow)).

## EXC_RETURN은 돌아가는 방법을 적은 값입니다

handler에 들어가면 LR(R14)에는 돌아갈 주소 대신 `0xFFFFFFxx` 모양의 값이 들어 있습니다. 이것이 EXC_RETURN입니다. handler가 `bx lr`로 이 값에 뛰면 하드웨어가 예외 복귀로 알아듣고, 값의 bit를 보고 어느 스택에서 무엇을 꺼낼지 정합니다(매뉴얼 B1.5.8).

| EXC_RETURN | 돌아갈 곳 | 꺼낼 프레임 |
|---|---|---|
| `0xFFFFFFFD` | task(PSP) | 기본 8 word |
| `0xFFFFFFED` | task(PSP) | FP 포함 26 word |
| `0xFFFFFFF9` / `0xFFFFFFE9` | MSP를 쓰는 일반 코드 | 8 / 26 word |
| `0xFFFFFFF1` / `0xFFFFFFE1` | 다른 handler | 8 / 26 word |

FP는 부동소수점(floating point)입니다. task가 FP 명령을 한 번이라도 쓴 뒤 예외가 걸리면 하드웨어는 S0-S15와 FPSCR(FP 상태 레지스터)의 자리까지 26 word를 잡고, EXC_RETURN의 bit 4를 0으로 둡니다. **bit 4가 1이면 8 word, 0이면 26 word입니다.** task가 FP를 썼는지는 task마다 다르므로 이 값도 task마다 다릅니다.

## PendSV handler가 하는 일

전환은 PendSV라는 예외에서 일어납니다. 커널이나 ISR이 전환을 요청하면 PendSV를 대기 상태로만 표시해 두고, 우선순위가 가장 낮은 PendSV는 다른 handler가 모두 끝난 뒤에 들어옵니다. 포트가 PendSV를 가장 낮은 우선순위로 두는 것은 이 때문입니다. 높이면 다른 handler가 끝나지 않았는데 task를 바꾸게 됩니다. 요청하는 쓰기 뒤에는 `dsb`와 `isb`가 붙습니다. `dsb`는 그 쓰기가 끝나기를 기다리고, `isb`는 뒤의 명령을 새로 가져오게 해서 다음 명령이 PendSV보다 먼저 실행되는 일을 막습니다. 요청하는 코드와 시점은 [1-04](/blog/embedded/rtos/practical-internals/part1-04-preemption)에서 봤습니다.

들어온 순간 하드웨어가 이미 프레임을 task 스택에 쌓았습니다. handler는 나머지를 이어서 저장합니다. 다음 세 조각은 [`ARM_CM4F/port.c` L504-L550](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM4F/port.c#L504-L550)에서 주석과 특정 칩용 우회 코드를 뺀 것입니다. 원본의 `%0`은 이름으로 바꿔 적었습니다.

```asm
    mrs r0, psp
    isb
    ldr r3, =pxCurrentTCB
    ldr r2, [r3]
    tst r14, #0x10              @ did this task use FP?
    it eq
    vstmdbeq r0!, {s16-s31}     @ then save the other half of the FP registers
    stmdb r0!, {r4-r11, r14}    @ r14 is this task's EXC_RETURN
    str r0, [r2]                @ pxTopOfStack, the first field of the TCB
```

여기까지가 저장입니다. 마지막 `stmdb`에 `r14`가 들어 있는 것을 기억해 둡니다. 이제 다음 task를 고릅니다.

```asm
    stmdb sp!, {r0, r3}
    mov r0, #configMAX_SYSCALL_INTERRUPT_PRIORITY
    msr basepri, r0             @ hold off interrupts that may call the kernel
    dsb
    isb
    bl vTaskSwitchContext       @ updates pxCurrentTCB
    mov r0, #0
    msr basepri, r0
    ldmia sp!, {r0, r3}
```

여기서도 `dsb`는 앞의 메모리 접근이 끝나기를 기다리고, `isb`는 바로 앞에서 바꾼 BASEPRI가 다음 명령부터 적용되게 합니다.

handler에서 `sp`는 MSP입니다. 함수를 부르면 R0와 R3이 바뀔 수 있어 잠시 넣어 둡니다. 복원할 때 필요한 것은 `pxCurrentTCB`의 주소가 든 R3입니다. `bl`은 LR도 덮어쓰지만 EXC_RETURN은 이미 task 스택에 있으므로 괜찮습니다.

```asm
    ldr r1, [r3]                @ pxCurrentTCB now points to the next task
    ldr r0, [r1]
    ldmia r0!, {r4-r11, r14}    @ the next task's own EXC_RETURN
    tst r14, #0x10
    it eq
    vldmiaeq r0!, {s16-s31}
    msr psp, r0
    isb
    bx r14                      @ hardware restores the rest
```

저장의 반대 순서입니다. `bx r14`를 실행하면 하드웨어가 새 PSP에서 프레임을 꺼내고, 그 안의 PC부터 이어서 돕니다.

두 task의 스택에는 이렇게 남습니다.

![정수만 쓰는 task와 FP를 쓴 task의 저장된 스택. 둘 다 R4–R11 위 8번째 word에 EXC_RETURN이 있다. 정수 task는 9번째부터 하드웨어 프레임이고 모두 17 word다. FP task는 그 사이에 S16–S31이 끼어 25번째부터 하드웨어 프레임이고 모두 51 word다](/images/blog/rtos/diagrams/part2-05-pendsv-context-save.svg)

숫자는 `pxTopOfStack`에서 센 word 수입니다. EXC_RETURN은 두 경우 모두 +8에 있어 먼저 읽을 수 있고, 그 값이 나머지의 모양을 알려 줍니다.

## EXC_RETURN을 섞으면 72바이트가 어긋납니다

처음의 고장으로 돌아갑니다. `ARM_CM3` 포트의 PendSV는 이렇게 다릅니다([`ARM_CM3/port.c` L455-L488](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM3/port.c#L455-L488)).

```asm
    stmdb r0!, {r4-r11}         @ no r14, no FP registers
    str r0, [r2]
    stmdb sp!, {r3, r14}        @ EXC_RETURN waits on the MSP
    ...                         @ pick the next task
    ldmia sp!, {r3, r14}        @ and comes back, still the old task's
    ...
    bx r14
```

나간 task의 EXC_RETURN으로 들어올 task를 복원합니다. FP가 없는 Cortex-M3에서는 모든 task의 값이 `0xFFFFFFFD`라 문제가 없습니다. Cortex-M4F에서 FP를 쓰면 값이 둘로 갈립니다.

FP를 쓴 task가 나가고 정수 task가 들어오는 경우를 계산합니다. 정수 task의 스택 포인터는 멈추기 전에 `0x20002000`이었다고 가정합니다.

| 단계 | 제대로 된 포트 | EXC_RETURN이 섞인 포트 |
|---|---|---|
| 하드웨어 프레임의 시작 | `0x20001FE0` | `0x20001FE0` |
| 복귀에 쓰는 EXC_RETURN | `0xFFFFFFFD` | `0xFFFFFFED` |
| 하드웨어가 더하는 크기 | 32바이트 | 104바이트 |
| 복귀한 뒤의 PSP | `0x20002000` | `0x20002048` |

매뉴얼의 복귀 규칙(B1.5.8의 `PopStack()`)으로 계산한 값입니다. 차이가 104 − 32 = 72바이트입니다.

찾기 어려운 까닭은 **복귀 자체는 성공하기** 때문입니다. PC는 두 형식 모두 프레임의 같은 자리(+0x18)에 있어 올바른 주소로 돌아갑니다. 하드웨어의 검사도 걸리지 않습니다. EXC_RETURN의 하위 4 bit가 정해진 값이 아니면 UsageFault(INVPC)가 나지만, bit 4가 실제 프레임과 맞는지는 확인하지 않습니다. task는 스택 포인터가 어긋난 채로 계속 돌다가, 지역 변수를 잘못 읽거나 함수가 끝날 때 엉뚱한 값을 복귀 주소로 꺼냅니다. 죽는 곳은 원인에서 멀리 떨어진 함수입니다.

반대로 정수 task가 나가고 FP task가 들어오면 PSP가 72바이트 모자라고 S0-S15도 복원되지 않습니다.

FP 레지스터의 값도 지켜지지 않습니다. S16-S31은 `ARM_CM3`의 PendSV가 저장하지 않습니다. S0-S15는 하드웨어가 자리만 잡아 두고 handler가 FP 명령을 처음 쓸 때 저장하는데, `ARM_CM3`의 PendSV에는 FP 명령이 없습니다. 저장이 미뤄진 채 26 word 형식으로 복귀하면 하드웨어는 레지스터의 값이 아직 유효하다고 보고 저장도 복원도 하지 않습니다(`PopStack()`의 LSPACT 처리). 그 뒤 다른 task가 FP를 쓰면 값이 덮입니다.

`ARM_CM4F` 포트에서는 앞에서 본 `r14`가 이 일을 막습니다. 두 포트가 컴파일러에게 요구하는 것도 다릅니다. `ARM_CM4F`는 FP 옵션 없이 컴파일하면 `#error`로 멈추지만([L37-L39](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM4F/port.c#L37-L39)), `ARM_CM3`는 `-mfloat-abi=hard`로 컴파일해도 아무 말이 없습니다. FPU를 켜는 일도 `ARM_CM4F`만 합니다([`vPortEnableVFP()` L834](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM4F/port.c#L834)). 그래서 처음의 고장은 시작 코드가 FPU를 이미 켜 둔 보드에서 나옵니다. 켜지 않았다면 첫 FP 명령에서 UsageFault(NOCP)가 납니다. 포트의 이름은 직접 확인해야 합니다.

## 잠든 task가 어디에 서 있는지 읽기

보드가 멈췄을 때 디버거의 `backtrace`는 지금 도는 task만 보여 줍니다. 나머지 task의 레지스터는 각자의 스택에 있으므로 위의 그림대로 읽으면 됩니다. GDB에서 `h`가 task의 handle일 때 순서는 이렇습니다.

```text
(gdb) set $s = (unsigned int *)((TCB_t *)h)->pxTopOfStack
(gdb) print/x $s[8]
(gdb) info symbol $s[9 + 6]
(gdb) info symbol $s[25 + 6]
```

이 네 명령은 위의 배치로 적은 것이고, 보드나 QEMU에 GDB를 붙여 실행해 보지는 않았습니다.

두 번째 줄이 EXC_RETURN입니다. `0xfffffffd`면 프레임이 +9에서 시작하므로 셋째 줄이 PC이고, `0xffffffed`면 +25에서 시작하므로 넷째 줄이 PC입니다. 프레임의 순서가 R0, R1, R2, R3, R12, LR, PC, xPSR이라 PC는 여섯 칸 뒤입니다. +5는 LR입니다.

기다리는 task의 PC는 대개 `vTaskDelay()`나 queue 함수 안에 있습니다. 어떤 queue나 semaphore를 기다리는지는 [2-01](/blog/embedded/rtos/practical-internals/part2-01-ready-list)의 방법으로 TCB에서 찾습니다. FreeRTOS를 아는 디버그 서버는 이 일을 대신합니다. OpenOCD 0.12.0도 저장된 EXC_RETURN의 bit 4를 보고 두 배치 중 하나를 고릅니다([`FreeRTOS.c` L469-L472](https://github.com/openocd-org/openocd/blob/v0.12.0/src/rtos/FreeRTOS.c#L469-L472)). 디버거가 보여 주는 task 목록이 이상할 때는 손으로 읽은 값과 비교합니다.

포트가 다르면 자리도 다릅니다. 모두 V11.2.0에서 MPU를 끈 구성입니다.

| 포트 | EXC_RETURN | 하드웨어 프레임 |
|---|---|---|
| `ARM_CM4F` | +8 | +9, FP를 썼으면 +25 |
| `ARM_CM3` | task 스택에 없음 | +8 |
| `ARM_CM0` | +0 | +9 |

## 첫 task는 만들어 둔 프레임으로 시작합니다

처음 도는 task에는 저장된 것이 없습니다. 그래서 `xTaskCreate()`가 스택에 가짜 프레임을 만들어 둡니다. PC 자리에는 task 함수의 주소를, +8에는 `0xFFFFFFFD`를 적습니다. 스케줄러를 시작하면 SVC(Supervisor Call) 예외의 handler가 이것을 복원합니다([`port.c` L260-L274](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM4F/port.c#L260-L274)).

```asm
    ldr r3, =pxCurrentTCB
    ldr r1, [r3]
    ldr r0, [r1]
    ldmia r0!, {r4-r11, r14}
    msr psp, r0
    isb
    mov r0, #0
    msr basepri, r0
    bx r14
```

PendSV의 뒷부분과 거의 같습니다. 저장할 앞 task가 없으니 복원만 합니다. task가 MSP 대신 PSP를 쓰게 되는 것도 `0xFFFFFFFD`로 복귀하기 때문입니다. 직접 포트를 고칠 때는 이 초기 프레임, SVC, PendSV 셋이 같은 배치를 써야 합니다. 하나만 다른 포트에서 가져오면 첫 task부터 PC를 엉뚱한 자리에서 읽습니다.

## BASEPRI에는 밀어 넣은 값을 씁니다

`vTaskSwitchContext()`를 부르는 동안에는 ready list가 바뀌면 안 됩니다. BASEPRI에 값을 쓰면 우선순위 숫자가 그 값과 같거나 큰, 즉 덜 급한 인터럽트가 막힙니다. 커널 API를 부르는 ISR은 모두 이 범위에 있어야 하고, 그보다 급한 인터럽트는 전환 중에도 들어옵니다.

값의 모양에 주의합니다. 우선순위 필드는 8비트이지만 칩은 보통 위쪽 몇 비트만 구현합니다. 4비트를 구현한 칩에서 논리 우선순위 5는 `0x50`입니다. `FreeRTOSConfig.h`의 `configMAX_SYSCALL_INTERRUPT_PRIORITY`에 적을 값이 이것이고, 아래에서는 `ENCODED_MAX_SYSCALL_PRIORITY`입니다.

```c title="priority-encoding.c"
#define IMPLEMENTED_PRIORITY_BITS 4U
#define LOGICAL_MAX_SYSCALL_PRIORITY 5U
#define ENCODED_MAX_SYSCALL_PRIORITY     (LOGICAL_MAX_SYSCALL_PRIORITY << (8U - IMPLEMENTED_PRIORITY_BITS))
_Static_assert(ENCODED_MAX_SYSCALL_PRIORITY == 0x50U,
               "BASEPRI uses encoded priority bits");
```

숫자 5를 그대로 쓰면 구현되지 않은 아래 비트가 0으로 읽혀 BASEPRI가 0이 됩니다(매뉴얼 B1.5.4). BASEPRI 0은 아무것도 막지 않는다는 뜻입니다. `configASSERT`를 켜 두었다면 스케줄러를 시작할 때 걸립니다. 포트가 이 값에서 구현된 비트만 남겨 0인지 확인하기 때문입니다([`port.c` L369-L378](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM4F/port.c#L369-L378)). 켜지 않았다면 커널은 보호받지 못한 채 돌고 가끔만 깨집니다. 범위 밖의 ISR에서 커널 API를 부르는 실수는 `configASSERT`를 켜 두면 잡힙니다. [1-05](/blog/embedded/rtos/practical-internals/part1-05-interrupts-rtos)에서 실제로 걸리는 모습을 봤습니다.

## FP 레지스터는 필요할 때 저장됩니다

26 word 프레임이라고 해서 예외마다 26번 쓰지는 않습니다. 하드웨어는 S0-S15의 자리만 잡아 두고, handler가 FP 명령을 처음 쓸 때 저장합니다. 이것을 lazy stacking이라고 합니다. 포트는 스케줄러를 시작할 때 FPCCR(Floating Point Context Control Register)의 두 bit를 켜서 이 방식을 씁니다([`port.c` L448](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM4F/port.c#L448)). 리셋 값도 둘 다 1입니다.

시간은 줄지만 공간은 그대로입니다. FP를 쓰는 task의 스택에는 앞에서 본 51 word, 204바이트와 정렬용 1 word를 그대로 잡습니다. PendSV의 `vstmdb`도 FP 명령이라, FP를 쓴 task에서 다른 task로 바꿀 때는 미뤄 둔 저장까지 이때 일어납니다. S16-S31은 하드웨어가 저장하지 않으므로 PendSV가 맡습니다.

같은 규칙 덕분에 C로 쓴 ISR에서 `float`를 써도 task의 값은 남습니다. S0-S15는 ISR의 첫 FP 명령 때 하드웨어가 저장하고, S16-S31은 호출 규약(AAPCS32)이 함수에게 보존하라고 정해서 컴파일러가 저장합니다. 대신 미뤄 둔 저장이 그때 일어나므로 ISR이 그만큼 길어집니다.

## Cortex-M0는 한 번에 옮기지 못합니다

Cortex-M0의 `stmia`는 R0-R7만 다룹니다. R8-R11은 낮은 레지스터로 옮긴 다음 저장해야 하므로 순서가 중요합니다. [`ARM_CM0/portasm.c` L392-L434](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM0/portasm.c#L392-L434)의 저장 부분입니다.

```asm
    subs r0, r0, #36            @ room for nine words
    str r0, [r1]                @ pxTopOfStack
    mov r3, lr
    stmia r0!, {r3-r7}          @ EXC_RETURN first, then r4-r7
    mov r4, r8                  @ r4-r7 are safe to overwrite now
    mov r5, r9
    mov r6, r10
    mov r7, r11
    stmia r0!, {r4-r7}
```

R4-R7을 먼저 저장하지 않으면 `mov r4, r8`에서 원래 값을 잃습니다. EXC_RETURN이 맨 앞에 오는 것도 이 순서 때문이고, 그래서 위의 표에서 `ARM_CM0`만 +0입니다. 복원은 높은 레지스터부터 합니다.

```asm
    adds r0, r0, #20            @ skip EXC_RETURN and r4-r7
    ldmia r0!, {r4-r7}
    mov r8, r4                  @ high registers first, through r4-r7
    mov r9, r5
    mov r10, r6
    mov r11, r7
    msr psp, r0                 @ now at the hardware frame
    subs r0, r0, #36
    ldmia r0!, {r3-r7}          @ then EXC_RETURN and the real r4-r7
    bx r3
```

R4-R7을 먼저 복원하면 R8-R11을 옮기면서 다시 덮어쓰게 됩니다.

BASEPRI도 없습니다. 이 포트는 다음 task를 고르는 동안 `cpsid i`로 인터럽트를 막습니다. critical section도 마찬가지입니다([`portmacro.h` L308](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM0/portmacro.h#L308)). NMI와 HardFault를 뺀 모든 인터럽트가 늦어지므로, Cortex-M0에서는 critical section의 길이가 가장 급한 인터럽트의 응답 시간에 그대로 더해집니다.

## 정리

전환이 의심될 때는 증상으로 볼 곳을 좁힙니다.

| 증상 | 먼저 볼 것 |
|---|---|
| FP를 쓰기 시작한 뒤 **다른** task가 죽음 | 링크된 포트가 `ARM_CM4F`인지, PendSV가 `r14`를 task 스택에 저장하는지 |
| `float` 값이 가끔 다른 값으로 바뀜 | 위와 같음. FP 레지스터가 저장되지 않는지 |
| UsageFault의 INVPC | 스택의 EXC_RETURN 자리가 덮였는지, 초기 프레임과 SVC·PendSV의 배치가 같은지 |
| 첫 task가 시작하지 않음 | vector table의 SVC·PendSV handler 이름, 초기 프레임 |
| 부하가 클 때만 list가 깨짐 | `configASSERT`를 켜고 다시 돌림. `configMAX_SYSCALL_INTERRUPT_PRIORITY`를 밀어 넣은 값으로 적었는지 |

기억할 것은 하나입니다. 하드웨어는 스택의 모양을 확인하지 않고 EXC_RETURN이 말하는 대로 꺼냅니다. 그래서 저장한 task의 값으로만 복원해야 합니다.

다음 편은 예외마다 레지스터가 따로 있는 Cortex-A의 전환을 봅니다.

## 1차 자료

- [FreeRTOS V11.2.0 `ARM_CM4F/port.c`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM4F/port.c), [`ARM_CM3/port.c`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM3/port.c), [`ARM_CM0/portasm.c`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM0/portasm.c): 세 포트의 저장 순서
- Armv7-M Architecture Reference Manual, DDI 0403E.e: B1.5.4(우선순위), B1.5.6-B1.5.7(예외 진입, FP 프레임), B1.5.8(EXC_RETURN, `PopStack()`), B3.2.21(FPCCR)
- [Arm AAPCS32 2025Q1](https://github.com/ARM-software/abi-aa/blob/2025Q1/aapcs32/aapcs32.rst) L959-L960: S16-S31은 보존, S0-S15는 보존하지 않아도 됨
- [OpenOCD 0.12.0 `FreeRTOS.c`](https://github.com/openocd-org/openocd/blob/v0.12.0/src/rtos/FreeRTOS.c): 저장된 프레임을 고르는 방법

72바이트 계산은 매뉴얼의 규칙으로 구한 값이며, 섞인 포트를 보드에서 돌려 본 결과가 아닙니다. 두 포트의 컴파일 동작은 arm-none-eabi-gcc 16.2.0으로 확인했습니다.

## 관련 항목

- [2-04: Context Switch 원리](/blog/embedded/rtos/practical-internals/part2-04-context-switch) — 저장된 프레임을 QEMU에서 직접 읽은 실험
- [2-06: ARMv7-A Context Switch](/blog/embedded/rtos/practical-internals/part2-06-cortex-a-context) — 하드웨어가 프레임을 쌓지 않는 코어의 전환
- [1-05: 인터럽트와 RTOS](/blog/embedded/rtos/practical-internals/part1-05-interrupts-rtos) — BASEPRI 범위 밖의 ISR이 커널 API를 부를 때
- [3-09: ISR-Safe API 설계](/blog/embedded/rtos/practical-internals/part3-09-isr-safe-api) — ISR에서 PendSV를 요청하는 API
