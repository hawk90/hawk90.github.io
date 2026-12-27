---
title: "ARMv7-A Context Switch — AArch32 모드·SVC·Banked Registers"
slug: "embedded/rtos/practical-internals/part2-06-cortex-a-context"
date: 2026-05-05T09:16:00
description: "Cortex-A9에서 FP task를 하나 더하자 정수만 쓰던 task의 값이 깨지는 이유를 FreeRTOS 포트로 풉니다. 모드별 레지스터, SVC와 IRQ의 전환 경로, FP 레지스터를 저장하는 조건을 따라갑니다."
series: "Practical RTOS Internals"
seriesOrder: 16
tags: [cortex-a, svc, mode, banked-registers, mmu]
draft: false
topics: ["embedded", "embedded/rtos"]
---

## 한 줄 요약

> **Cortex-A에서는 하드웨어가 task의 레지스터를 스택에 쌓아 주지 않습니다.** 포트가 저장하지 않은 레지스터는 다른 task가 덮어씁니다. FreeRTOS의 Cortex-A9 포트에서 FP 레지스터는 task가 쓴다고 알려야 저장됩니다.

## 어떤 문제를 푸는가

Cortex-A9 보드의 FreeRTOS에서 오디오 task가 두 입력을 더합니다. 정수 덧셈뿐인 함수입니다.

```c title="mix.c"
#include <stdint.h>

#define SAMPLES 64

void mix_samples(int32_t *restrict out,
                 const int32_t *restrict mic, const int32_t *restrict line)
{
    for (int i = 0; i < SAMPLES; i++) {
        out[i] = mic[i] + line[i];
    }
}
```

오랫동안 잘 돌았습니다. 그런데 `float`로 필터를 계산하는 task를 새로 더하자 오디오 출력에 가끔 엉뚱한 표본이 섞입니다. 새 task의 필터 결과는 멀쩡합니다. 최적화를 `-O1`로 낮추면 증상이 사라집니다.

이 글은 task를 바꿀 때 누가 무엇을 저장하는지 따라가며 이 고장을 풉니다. 기준은 FreeRTOS V11.2.0의 GCC `ARM_CA9` 포트이고, 32-bit로 도는 ARMv7-A(AArch32)입니다. 하드웨어의 규칙은 ARMv7-A 아키텍처 매뉴얼(문서 번호 DDI 0406C.d)을 따릅니다.

## 예외마다 모드가 따로 있습니다

Cortex-M에서는 예외가 걸리면 하드웨어가 여덟 word를 task의 스택에 쌓았습니다([2-05](/blog/embedded/rtos/practical-internals/part2-05-cortex-m-context)). ARMv7-A는 메모리에 아무것도 쌓지 않습니다. 대신 예외의 종류마다 CPU의 모드가 따로 있고, 모드마다 자기만의 레지스터 몇 개를 줍니다. 이렇게 모드별로 따로 있는 레지스터를 banked register라고 합니다.

현재 모드는 상태 레지스터 CPSR(Current Program Status Register)의 하위 5 bit에 들어 있습니다. 자주 만나는 모드는 일곱 개입니다(매뉴얼 표 B1-1, 그림 B1-2).

| 모드 | CPSR 하위 5 bit | 언제 들어가나 | 따로 있는 레지스터 |
|---|---|---|---|
| User | `10000` | 권한이 없는 프로그램 | 없음 |
| System | `11111` | 예외로는 들어가지 않음 | 없음. User와 같은 SP·LR을 씀 |
| Supervisor(SVC) | `10011` | `svc` 명령, 리셋 | SP, LR, SPSR |
| IRQ | `10010` | 일반 인터럽트 | SP, LR, SPSR |
| FIQ | `10001` | 빠른 인터럽트 | SP, LR, SPSR, R8-R12 |
| Abort | `10111` | 메모리 접근 오류 | SP, LR, SPSR |
| Undefined | `11011` | 정의되지 않은 명령 | SP, LR, SPSR |

보안 확장과 가상화 확장이 있는 코어에는 Monitor 모드와 Hyp 모드가 더 있습니다. User 모드에서는 모드를 바꾸는 `cps` 명령을 실행해도 모드가 그대로입니다. 예외를 거쳐야 권한이 올라갑니다.

QEMU 11.1.3의 `vexpress-a9`에서 확인했습니다. System 모드에서 SP에 `0x5a5a0000`을 넣고 SVC 모드에서 User의 SP를 읽으면 같은 값이 나옵니다. 두 모드가 SP를 함께 씁니다. System 모드의 R9에 `0x99990000`을, FIQ 모드의 R9에 `0xf1f10000`을 넣고 System 모드로 돌아오면 R9는 `0x99990000` 그대로입니다. FIQ는 R9를 따로 갖습니다.

예외가 걸리면 하드웨어가 하는 일은 셋입니다. CPSR을 새 모드의 SPSR(Saved Program Status Register)에 복사하고, 돌아갈 주소를 새 모드의 LR에 넣고, 모드를 바꾸면서 CPSR의 I bit로 IRQ를 막은 뒤 handler로 뜁니다. **R0부터 R12까지는 task가 쓰던 값이 그대로 남아 있습니다.** FIQ만 R8-R12를 따로 갖습니다. handler가 이 레지스터를 쓰려면 먼저 스스로 저장해야 합니다. FP 레지스터 D0-D31은 어느 모드에서나 같은 것입니다.

FreeRTOS 포트는 task를 **System 모드**에서 돌립니다. 새 task의 초기 CPSR이 `0x1f`인 것이 그 결정입니다([`port.c` L99](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CA9/port.c#L99)). System 모드는 권한이 있으면서 예외로는 들어가지 않습니다. 그래서 인터럽트가 걸려도 task의 SP와 LR은 덮이지 않습니다. 대신 task가 커널의 메모리를 건드리는 것도 막지 못합니다. 권한을 나누는 방법은 [4-10](/blog/embedded/rtos/practical-internals/part4-10-syscall)에서 다룹니다.

## task가 스스로 양보할 때: SVC

`taskYIELD()`는 이 포트에서 `svc` 명령 하나입니다. 소스에는 옛 이름인 `SWI`로 적혀 있습니다. handler인 `FreeRTOS_SWI_Handler`는 저장, 선택, 복원을 차례로 합니다. 명령에 붙은 번호는 읽지 않으므로 `svc #1`을 실행해도 전환이 일어납니다.

먼저 저장입니다. [`portASM.S` L57-L90](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CA9/portASM.S#L57-L90)의 `portSAVE_CONTEXT`에서 원래 주석을 빼고 설명을 붙였습니다.

```asm
    SRSDB   sp!, #SYS_MODE       @ LR and SPSR of this mode, onto the task's stack
    CPS     #SYS_MODE            @ from here on, SP and LR are the task's own
    PUSH    {R0-R12, R14}
    LDR     R2, ulCriticalNestingConst
    LDR     R1, [R2]
    PUSH    {R1}
    LDR     R2, ulPortTaskHasFPUContextConst
    LDR     R3, [R2]
    CMP     R3, #0               @ did this task say it uses FP?
    FMRXNE  R1,  FPSCR
    PUSHNE  {R1}
    VPUSHNE {D0-D15}
    VPUSHNE {D16-D31}
    PUSH    {R3}                 @ the answer itself goes last
    LDR     R0, pxCurrentTCBConst
    LDR     R1, [R0]
    STR     SP, [R1]             @ pxTopOfStack
```

첫 줄의 `SRSDB`가 모드 사이의 다리입니다. 지금은 SVC 모드라서 돌아갈 주소와 CPSR은 SVC 모드의 LR과 SPSR에 있습니다. `SRSDB`는 이 두 값을 지정한 모드의 스택, 즉 task의 스택에 씁니다. 그다음 `CPS`로 System 모드가 되면 나머지는 평범한 `PUSH`입니다. 저장이 끝나면 SVC 모드의 스택에는 아무것도 남지 않습니다.

critical nesting은 `taskENTER_CRITICAL()`이 겹친 횟수입니다. 이 포트에서는 전역 변수라서 task마다 따로 저장합니다.

FP 레지스터 앞에는 조건이 있습니다. 명령 끝의 `NE`는 바로 앞 비교에서 값이 0이 아니었을 때만 실행하라는 뜻입니다. 전역 변수 `ulPortTaskHasFPUContext`가 0이면 D0-D31과 FP 상태 레지스터 FPSCR은 저장되지 않습니다. 이 변수도 task마다 저장하고 복원하므로, 아래에서는 task의 **FP 표시**라고 부릅니다.

복원은 거꾸로 갑니다. 다음 task의 스택에서 FP 표시를 먼저 꺼내고, 0이 아니면 FP 레지스터를 되돌립니다. 끝은 이 두 줄입니다.

```asm
    POP     {R0-R12, R14}
    RFEIA   sp!                  @ PC and CPSR together
```

`RFEIA`는 `SRSDB`가 쓴 두 word를 PC와 CPSR로 한 번에 읽습니다. 주소와 상태를 따로 바꾸면 그 사이에 엉뚱한 상태로 명령이 실행되므로 한 명령으로 합니다.

그 사이에는 인터럽트 컨트롤러 GIC(Generic Interrupt Controller)의 마스크를 맞추는 단계가 있습니다. critical nesting이 0이면 모두 열고, 아니면 커널 API를 쓰는 인터럽트를 막습니다. Cortex-M의 BASEPRI가 하던 일을 GIC의 레지스터 ICCPMR이 대신합니다.

![두 task의 저장된 스택. 둘 다 +0에 FP 표시가 있다. 신고하지 않은 task는 이어서 critical nesting, R0–R12와 LR, PC와 CPSR이 오고 모두 18 word다. FP를 신고한 task는 표시 다음에 D16–D31, D0–D15, FPSCR이 끼어 모두 83 word다](/images/blog/rtos/diagrams/part2-06-ca9-saved-stack.svg)

숫자는 `pxTopOfStack`에서 센 word 수입니다. 스택 크기를 정할 때는 여기에 조금 더 얹습니다. 다음 task를 고르는 `vTaskSwitchContext()`를 부를 때도 SP가 나가는 task의 스택을 가리키고 있어, 이 함수가 쓰는 몫도 그 task의 스택에서 나갑니다. Cortex-M에서는 이 몫이 MSP 쪽이었습니다.

앞 편의 Cortex-M4F와 나란히 놓으면 이렇습니다.

| 저장하는 양 | Cortex-M4F | Cortex-A9 |
|---|---:|---:|
| FP를 쓰지 않는 task | 17 word (하드웨어 8) | 18 word (하드웨어 0) |
| FP를 쓰는 task | 51 word | 83 word |
| FP를 쓰는지 아는 방법 | 하드웨어가 EXC_RETURN에 표시 | task가 함수를 불러 표시 |

마지막 줄이 처음의 고장으로 이어집니다.

## 인터럽트에서 바꿀 때: IRQ

전환은 tick 같은 인터럽트에서도 일어납니다. `FreeRTOS_IRQ_Handler`([L171-L279](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CA9/portASM.S#L171-L279))는 SVC와 세 가지가 다릅니다.

**돌아갈 주소를 4만큼 뺍니다.** `svc`는 LR에 다음 명령의 주소를 넣지만, IRQ는 돌아갈 주소에 4를 더한 값을 넣습니다(매뉴얼 표 B1-7). 그래서 첫 명령이 `SUB lr, lr, #4`입니다. IRQ handler를 직접 쓰면서 이 줄을 빠뜨리면 돌아갈 때 ARM 명령 하나를 건너뜁니다.

**SVC 모드로 옮겨서 일합니다.** IRQ 모드에 머문 채 인터럽트를 다시 열면, handler가 함수를 부르며 LR에 넣어 둔 복귀 주소를 두 번째 IRQ가 덮어씁니다. 포트는 IRQ 모드의 스택에 LR과 SPSR 두 word만 넣고 SVC 모드로 바꾼 다음 C handler를 부릅니다. 그래서 ISR의 지역 변수와 함수 호출은 **SVC 스택**을 씁니다. 시작 코드에서 스택 크기를 정할 때 IRQ 스택만 키우면 소용이 없습니다.

**가장 바깥 인터럽트에서만 바꿉니다.** ISR이 `portYIELD_FROM_ISR()`을 부르면 전역 변수 `ulPortYieldRequired`에 표시만 남습니다. 겹친 인터럽트가 모두 끝나 `ulPortInterruptNesting`이 0이 되면 그때 표시를 봅니다. 표시가 있으면 잠시 저장한 레지스터를 되돌려 IRQ에 막 들어온 상태를 만든 뒤 `portSAVE_CONTEXT`를 실행합니다.

두 경로가 같은 매크로로 저장하므로 스택의 모양도 같습니다. `svc`로 멈춘 task를 IRQ가 깨워도 되고, 그 반대도 됩니다.

## 정수만 쓰는 task가 깨진 이유

`mix_samples()`를 빌드해서 명령을 봅니다.

```bash
arm-none-eabi-gcc -mcpu=cortex-a9 -mfpu=neon -mfloat-abi=softfp -marm \
    -ffreestanding -O2 -c mix.c -o mix.o
arm-none-eabi-objdump -d --no-show-raw-insn mix.o
```

```text
00000000 <mix_samples>:
   0:	add	r3, r2, #256	@ 0x100
   4:	vld1.32	{d18-d19}, [r2]!
   8:	vld1.32	{d16-d17}, [r1]!
   c:	cmp	r3, r2
  10:	vadd.i32	q8, q8, q9
  14:	vst1.32	{d16-d17}, [r0]!
  18:	bne	4 <mix_samples+0x4>
  1c:	bx	lr
```

소스에는 `float`가 없는데 `d16`부터 `d19`까지 씁니다. 컴파일러가 덧셈 네 개를 NEON 명령 하나로 묶었습니다. NEON은 여러 값을 한꺼번에 계산하는 SIMD(Single Instruction, Multiple Data) 확장이고, FP와 같은 D 레지스터를 씁니다. `q8`은 `d16`과 `d17`을 합쳐 부르는 이름입니다. 이 컴파일러(GCC 16.2.0)는 `-O1`에서는 묶지 않습니다.

`0x10`에서 더한 직후 tick이 걸려 필터 task로 바뀌었다고 해 봅니다.

1. 오디오 task의 FP 표시는 0이므로 `d16-d19`를 저장하지 않습니다.
2. 필터 task를 복원합니다. 표시가 1이므로 `VPOPNE`가 D0-D31을 모두, 이 task가 지난번에 멈췄을 때의 값으로 덮습니다. `d16-d17`은 이때 이미 바뀝니다.
3. 오디오 task로 돌아옵니다. 표시가 0이므로 복원할 것이 없고, `d16-d17`에는 필터 task 쪽 값이 남아 있습니다.
4. `0x14`의 `vst1.32`가 그 값을 출력 버퍼에 씁니다. 표본 네 개가 엉뚱한 값이 됩니다.

필터 코드가 `d16`을 쓰지 않아도 이렇게 됩니다. `float`를 하나씩 계산하는 필터를 같은 옵션으로 빌드해 보니 앞쪽 레지스터 D0-D15 안에서만 계산했습니다. 필터의 disassembly에 `d16`이 없다고 이 원인을 지우면 안 됩니다. 덮어쓰는 것은 필터의 계산이 아니라 포트의 복원 코드입니다.

fault는 나지 않습니다. 새로 넣은 task는 `vPortTaskUsesFPU()`를 제대로 불렀기 때문에 멀쩡합니다. 깨지는 쪽은 **신고하지 않은 task**입니다. 새 코드를 아무리 들여다봐도 원인이 보이지 않습니다.

어느 task가 다치는지는 조합에 달렸습니다. ISR은 NEON을 쓰지 않는다고 놓고 봅니다.

| D 레지스터를 쓰는 코드 | 깨질 수 있는 쪽 |
|---|---|
| 신고하지 않은 task 하나뿐 | 없음. 덮어쓸 상대가 없음 |
| 신고하지 않은 task와 신고한 task | 신고하지 않은 task |
| 신고하지 않은 task 둘 | 둘 다 |
| 신고한 task들뿐 | 없음 |

첫 줄 때문에 잘못된 구성이 오래 숨어 있습니다. 두 번째 사용자가 생기는 날 드러납니다.

## 고치는 두 가지 방법

표시를 켜는 시점은 `configUSE_TASK_FPU_SUPPORT`로 정합니다([`port.c` L284-L309](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CA9/port.c#L284-L309)).

| 값 | 새 task의 FP 표시 | 할 일 |
|---|---|---|
| 1 (정의하지 않으면 이 값) | 0 | FP나 NEON을 쓰는 task가 처음에 `vPortTaskUsesFPU()`를 부름 |
| 2 | 1 | 없음. `vPortTaskUsesFPU()`는 빈 매크로가 됨 |

**스택에 여유가 있으면 2로 둡니다.** 앞에서 본 것처럼 NEON을 쓸지는 컴파일러가 정하므로, 소스를 읽고 신고할 task를 고르는 방법은 빠뜨리기 쉽습니다. 값은 task마다 스택 65 word(260바이트)이고, 정수만 쓰는 task도 전환할 때마다 그만큼을 쓰고 읽습니다. task가 스무 개면 스택이 5,200바이트 늘어납니다.

**메모리나 전환 시간이 빠듯하면 1로 두고 정수 코드에서 NEON을 막습니다.** `-mgeneral-regs-only`를 붙이면 `mix.c`는 `-O2`에서도 R 레지스터만 씁니다. 같은 `-mfloat-abi`로 빌드한 다른 파일과 링크도 됩니다. `float`를 쓰는 파일에는 붙일 수 없어 파일마다 옵션을 나눠야 합니다. GCC의 옵션이라 clang 23.1.8은 32-bit Arm에서 받지 않습니다. 이미 빌드된 라이브러리에는 효과가 없습니다. 예를 들어 newlib 4.4.0의 ARMv7-A용 `memcpy()`는 NEON을 켜고 빌드하면 8바이트 이상을 복사할 때 `d0`을 씁니다.

그래서 1을 쓸 때는 링크가 끝난 실행 파일(ELF)에서 확인합니다. 이 명령은 FP나 NEON 명령이 있는 함수와 그 개수를 셉니다.

```bash
arm-none-eabi-objdump -d --no-show-raw-insn app.elf |
  awk '/^[0-9a-f]+ <.*>:$/ {fn=$2} $2 ~ /^v/ {n[fn]++}
       END {for (f in n) print n[f], f}' | sort -rn
```

커널과 `mix.c`만 `-O2 -mfpu=neon`으로 링크한 ELF에서는 이렇게 나왔습니다.

```text
6 <xStreamBufferResetFromISR>:
6 <xStreamBufferReset>:
6 <vApplicationIRQHandler>:
6 <switch_before_exit>:
6 <FreeRTOS_SWI_Handler>:
4 <mix_samples>:
3 <vPortRestoreTaskContext>:
3 <pxPortInitialiseStack>:
2 <vListInitialise>:
1 <vPortTaskUsesFPU>:
```

목록에서 `FreeRTOS_SWI_Handler`, `switch_before_exit`, `vPortRestoreTaskContext`, `vApplicationIRQHandler`는 `portASM.S`에 있고, 원래 FP 레지스터를 저장하고 되돌리는 코드입니다. 나머지가 확인할 것입니다. 큐나 task를 만드는 커널 함수도 들어 있습니다. 목록에 나온 함수를 부르는 task는 모두 `vPortTaskUsesFPU()`를 task 함수의 첫 줄에서 불러야 합니다. 이 목록은 함수만 보여 주고, 누가 부르는지는 알려 주지 않습니다. 소프트웨어 타이머의 콜백은 커널이 만든 타이머 task에서 돕니다. 콜백이 목록의 함수를 부른다면 `configUSE_DAEMON_TASK_STARTUP_HOOK`을 1로 두고, 타이머 task가 시작할 때 부르는 `vApplicationDaemonTaskStartupHook()`에서 신고합니다.

함수 포인터로 부르는 곳까지 따라갈 자신이 없다면 2를 쓰는 편이 안전합니다.

## ISR은 이름으로 정해집니다

task가 모두 신고해도 남는 구멍이 있습니다. 인터럽트에 들어올 때 포트는 정수 레지스터만 저장합니다. ISR이 NEON을 쓰면 멈춘 task의 `d16`을 덮고, 그 뒤에 전환이 일어나면 이미 덮인 값이 저장됩니다.

포트는 C handler의 **이름**으로 이것을 고르게 했습니다([L281-L317](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CA9/portASM.S#L281-L317)).

| 응용이 만든 함수 | ISR 앞뒤에서 FP 레지스터 |
|---|---|
| `vApplicationFPUSafeIRQHandler()` | D0-D7, D16-D31, FPSCR을 저장하고 되돌림 |
| `vApplicationIRQHandler()` | 저장하지 않음 |

D8-D15가 빠진 것은 호출 규약(AAPCS32)이 함수에게 보존하라고 정한 레지스터라서 컴파일러가 알아서 저장하기 때문입니다. 안전한 쪽은 인터럽트마다 SVC 스택을 50 word, 200바이트 더 씁니다. 표의 레지스터가 49 word이고, C 함수를 부르기 전에 저장하는 LR이 1 word입니다.

어느 쪽이 링크됐는지는 `nm`으로 봅니다.

```bash
arm-none-eabi-nm app.elf | grep 'IRQHandler$'
```

```text
0000c0a0 T vApplicationFPUSafeIRQHandler
00008290 W vApplicationIRQHandler
```

`T`는 응용이 만든 함수이고 `W`는 포트가 준 기본 함수입니다. 위는 안전한 구성입니다. `vApplicationIRQHandler`가 `T`라면 저장하지 않는 구성이므로, ISR과 ISR이 부르는 함수가 앞의 목록에 없어야 합니다. ISR에 `float`가 없어도 확인합니다. `xQueueSendFromISR()`은 항목을 `memcpy()`로 복사하므로([`queue.c` L2423](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/queue.c#L2423)), 앞의 newlib을 링크하면 8바이트 이상의 항목에서 `d0`이 바뀝니다. `configUSE_TASK_FPU_SUPPORT`를 2로 두어도 이 부분은 달라지지 않습니다.

## 멈춘 보드에서 확인하기

의심 가는 task의 저장된 스택을 디버거로 읽습니다. `h`는 task의 handle이고, 지금 돌고 있지 **않은** task여야 합니다. 도는 task의 `pxTopOfStack`은 지난번에 멈췄을 때의 값입니다.

```text
(gdb) set $s = (unsigned int *)((TCB_t *)h)->pxTopOfStack
(gdb) print $s[0]
(gdb) info symbol $s[16]
(gdb) info symbol $s[81]
```

`$s[0]`이 FP 표시입니다. 0이면 PC는 셋째 줄의 `$s[16]`이고, 1이면 넷째 줄의 `$s[81]`입니다. **표시가 0인데 PC가 앞의 목록에 있는 함수 안이라면** 처음의 고장과 같은 조건입니다. 그 자리에서 멈추지 않았다고 해서 문제가 없다는 뜻은 아니므로, 마지막 판단은 목록과 `vPortTaskUsesFPU()` 호출을 맞춰 보고 내립니다. 지금 도는 task의 표시는 `print ulPortTaskHasFPUContext`로 봅니다.

이 네 명령은 위의 배치로 적은 것이고, 보드에 GDB를 붙여 실행해 보지는 않았습니다.

## 이 글의 배치가 맞는 범위

위의 word 수와 설정 이름은 `ARM_CA9` 포트의 것입니다. 환경이 다르면 다음을 다시 확인합니다.

| 환경 | 달라지는 것 |
|---|---|
| 64-bit로 도는 Cortex-A(AArch64) | 모드 대신 EL0-EL3를 쓰고 명령도 다름. FreeRTOS `ARM_AARCH64` 포트에도 같은 FP 표시와 설정이 있음 |
| Cortex-R5 (`ARM_CR5`) | 설정 0이 더 있음. FP를 켜고 빌드하면 0은 `#error`로 막힘 |
| task마다 주소 공간이 다른 OS | 전환할 때 페이지 테이블도 바꿈. `ARM_CA9` 포트는 모든 task가 같은 주소를 쓰므로 전환 코드에 TLB나 캐시를 다루는 명령이 없음 |
| 보안 영역과 오가는 전환 | Monitor 모드의 코드가 맡음. 이 포트에는 없음 |

저장 순서는 버전과 포트마다 다를 수 있으므로, 다른 포트에서는 `$s[16]` 같은 숫자를 그 포트의 `portASM.S`에서 다시 셉니다.

## 정리

| 증상 | 먼저 볼 것 |
|---|---|
| FP task를 더한 뒤 **다른** task의 값이 깨짐 | 깨진 task의 FP 표시. 정수 코드라도 역어셈블리에 `v`로 시작하는 명령이 있는지 |
| `-O1`에서는 되고 `-O2`에서는 깨짐 | 위와 같음. 컴파일러가 NEON을 쓰기 시작했는지 |
| 신고한 task의 `float`도 가끔 깨짐 | `nm`에서 `vApplicationIRQHandler`가 `T`인지 |
| FP를 신고한 뒤 스택이 넘침 | 저장에만 83 word(332바이트)가 드는지 계산했는지 |
| 인터럽트를 한 번 받은 뒤 엉뚱한 곳에서 이어짐 | 직접 쓴 IRQ handler가 LR에서 4를 뺐는지 |

하드웨어가 저장해 주는 것이 적을수록, 무엇을 저장할지는 포트와 설정의 약속이 됩니다. 새 코어로 옮길 때는 정수 레지스터보다 **조건이 붙은 저장**부터 찾아봅니다.

다음 편은 모드별 레지스터조차 없는 RISC-V의 전환을 봅니다.

## 1차 자료

- FreeRTOS V11.2.0 [`ARM_CA9/portASM.S`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CA9/portASM.S), [`port.c`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CA9/port.c), [`portmacro.h`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CA9/portmacro.h): 저장·복원, FP 표시, ISR 이름
- [Arm ARMv7-A/R Architecture Reference Manual](https://developer.arm.com/documentation/ddi0406/latest), DDI 0406C.d: B1.3(모드와 banked register), B1.8.3(예외 진입, 표 B1-7), B9.3.13(RFE), B9.3.16(SRS)
- [Arm AAPCS32 2025Q1](https://github.com/ARM-software/abi-aa/blob/2025Q1/aapcs32/aapcs32.rst): D8-D15(S16-S31)는 함수가 보존
- [newlib 4.4.0 `memcpy-armv7a.S`](https://github.com/mirror/newlib-cygwin/blob/newlib-4.4.0/newlib/libc/machine/arm/memcpy-armv7a.S): NEON을 쓰는 복사

역어셈블리와 `nm`의 출력은 arm-none-eabi-gcc 16.2.0으로 V11.2.0 커널을 빌드해 얻었습니다. 표본이 깨지는 과정은 소스와 역어셈블리로 추적한 것이고, 보드에서 재현한 결과가 아닙니다.

## 관련 항목

- [2-05: Cortex-M Context Switch](/blog/embedded/rtos/practical-internals/part2-05-cortex-m-context) — 하드웨어가 프레임을 쌓고 FP 사용 여부도 알려 주는 코어
- [2-07: RISC-V Context Switch](/blog/embedded/rtos/practical-internals/part2-07-riscv-context) — 모든 레지스터를 소프트웨어가 저장하는 코어
- [4-06: Stack Overflow 탐지](/blog/embedded/rtos/practical-internals/part4-06-stack-overflow) — 저장할 자리까지 더해 스택 크기를 정하는 방법
