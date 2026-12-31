---
title: "Cortex-M 레지스터 구조 분석 — R0~R15·xPSR·CONTROL·Mask Registers"
slug: "embedded/modern-recipes/part2-03-arm-registers"
date: 2026-04-11T09:15:00
description: "Cortex-M4F에서 태스크를 바꾼 뒤 float 합계만 다른 태스크의 값으로 바뀌는 문제를 따라가며, R0~R15와 S0~S31을 컴파일러, 하드웨어, context switch 코드 중 누가 저장하는지 나누고 디버거에서 볼 레지스터를 정합니다."
series: "Modern Embedded Recipes"
seriesOrder: 15
tags: [recipes, arm, registers]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **레지스터를 외울 때는 이름보다 누가 저장하는지를 봅니다.** 함수 호출에서는 컴파일러가, 예외가 들어올 때는 하드웨어가, 태스크(task)를 바꿀 때는 context switch 코드가 각각 일부만 저장합니다. 아무도 맡지 않은 레지스터가 있으면 값이 섞입니다.

## 어떤 상황에서 쓰나

Cortex-M3에서 쓰던 자체 RTOS를 Cortex-M4F(FPU가 있는 M4)로 옮겼습니다. 이 RTOS는 태스크를 바꿀 때 R4~R11과 LR을 저장합니다. 두 태스크가 각자 센서 값의 평균을 `float`로 구합니다. 정수를 쓰는 코드는 모두 정상인데, 평균만 가끔 엉뚱한 값이 나옵니다. 잘 보면 다른 태스크가 더하던 값입니다. 두 태스크는 변수를 공유하지 않습니다.

메모리를 아무리 봐도 원인이 없습니다. 합계는 메모리가 아니라 레지스터에 있었기 때문입니다. 이 글은 이 문제를 따라가며 레지스터를 나누어 보고, 마지막에 디버거로 멈췄을 때 어떤 레지스터부터 볼지 정리합니다. 기준은 Armv7-M의 [Architecture Reference Manual](https://developer.arm.com/documentation/ddi0403/ee/)(DDI 0403E.e)입니다.

## 레지스터마다 저장하는 쪽이 다릅니다

정수 연산에 쓰는 레지스터는 R0~R15의 16개이고, M4F에는 `float`용 S0~S31이 더 있습니다. 모두 32-bit입니다.

| 레지스터 | 하는 일 | 함수를 부를 때 | 예외가 들어올 때 | 태스크를 바꿀 때 |
| --- | --- | --- | --- | --- |
| R0~R3 | 인자, 반환값 | 부르는 쪽 | 하드웨어 | - |
| R4~R11 | 지역 변수 | 불린 쪽 | - | 코드가 저장 |
| R12 | 임시 값 | 부르는 쪽 | 하드웨어 | - |
| R13 (SP) | 스택의 현재 위치 | 불린 쪽 | - | 코드가 저장 |
| R14 (LR) | 돌아갈 주소 | 부르는 쪽 | 하드웨어 | 핸들러의 LR([EXC_RETURN](#lr의-특별한-값-exc_return))을 코드가 저장 |
| R15 (PC) | 실행할 주소 | - | 하드웨어 | - |
| xPSR | 상태 비트 | - | 하드웨어 | - |
| S0~S15, FPSCR | `float` 인자, 임시 값, FPU 상태 | 부르는 쪽(FPSCR은 상태 비트만) | 하드웨어(FPU를 썼을 때) | - |
| S16~S31 | `float` 지역 변수 | 불린 쪽 | - | 코드가 저장 |

함수를 부를 때의 규칙은 Arm의 호출 규약 [AAPCS32](https://github.com/ARM-software/abi-aa/blob/2024Q3/aapcs32/aapcs32.rst)가 정합니다. "부르는 쪽"(caller-saved)은 함수를 부르고 나면 값이 바뀔 수 있다는 뜻이고, "불린 쪽"(callee-saved)은 그 레지스터를 쓰려면 원래 값을 돌려놓아야 한다는 뜻입니다. R9의 역할은 플랫폼이 따로 정할 수 있습니다. FPSCR에서 호출 뒤에 바뀔 수 있는 것은 비교 결과와 누적된 오류 표시뿐이고, 반올림 방식 같은 설정은 보통의 함수가 바꾸지 않습니다.

표의 세 번째와 네 번째 열을 비교하면 하드웨어가 저장하는 것은 대체로 "부르는 쪽" 레지스터입니다. 그래서 예외 핸들러(handler)를 보통의 C 함수로 쓸 수 있습니다. 나머지는 핸들러가 함수 규칙대로 돌려놓습니다.

태스크를 바꿀 때는 다릅니다. 핸들러가 끝나면 원래 코드가 아니라 다른 태스크로 돌아가므로, 나머지 레지스터도 코드가 직접 저장해야 합니다. 마지막 열이 그 목록입니다.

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

`read_sensor()`의 반환값은 `s0`에 오고, 합계 `sum`은 `s16`에 있습니다. 함수를 부른 뒤에도 남아야 하는 값이라 컴파일러가 "불린 쪽"이 지켜 주는 레지스터를 골랐습니다. `read_sensor()`가 센서를 기다리는 동안 다른 태스크가 실행되면, `s16`을 지키는 일은 context switch 코드의 몫입니다.

Cortex-M3에는 FPU가 없으므로 이 RTOS의 코드는 S 레지스터를 모릅니다. M4F에서 그대로 쓰면 `s16`은 아무도 저장하지 않습니다. 두 태스크가 같은 `average()`를 돌리면 합계도 같은 `s16`에 놓입니다.

두 태스크를 QEMU의 Cortex-M4F에서 실행했습니다. 태스크 A의 센서는 늘 1.25, 태스크 B의 센서는 늘 2.5를 돌려주므로 평균도 1.25와 2.5여야 합니다. R4~R11과 LR만 저장하는 핸들러의 결과입니다.

```text
task A average = 3.437
task B average = 0.859
```

A의 합계에는 B가 더한 값이 섞였습니다. `s16`이 하나뿐이라 두 태스크가 같은 합계에 번갈아 더했습니다. B가 얻은 0.859는 A가 이미 나눠 놓은 평균 3.437을 다시 4로 나눈 값입니다. A의 `average()`는 끝나면서 `s16`을 처음 값인 0으로 되돌렸습니다. 그 뒤 B가 센서를 읽고 돌아왔을 때 `s0`에는 센서 값 2.5가 아니라 A의 반환값이 남아 있었고, B는 그 값을 0에 더했습니다. `s0`까지 섞이는 까닭은 [태스크를 바꾸는 코드](#태스크를-바꾸는-코드)에서 봅니다.

반복 횟수를 세는 `r4`는 저장되므로 두 태스크 모두 네 번을 정확히 돌았고, 멈추거나 오류가 나지도 않습니다. 실행한 파일은 [뒤](#qemu에서-직접-돌려-보기)에 있습니다.

FreeRTOS의 `ARM_CM3` 포트를 M4F에서 그대로 쓰면 더 나쁩니다. 이 포트는 LR을 태스크마다 저장하지 않아서 `float`를 쓰지 않는 태스크까지 죽을 수 있습니다. 그 과정은 [PRTOS 2-05](/blog/embedded/rtos/practical-internals/part2-05-cortex-m-context)에서 따라갑니다.

## SP는 두 개입니다

저장할 곳은 스택(stack)입니다. Cortex-M의 SP는 이름은 하나지만 실제 레지스터는 둘입니다.

- **MSP(Main Stack Pointer)**: reset 직후와 모든 예외 핸들러가 씁니다.
- **PSP(Process Stack Pointer)**: `CONTROL`의 SPSEL 비트를 1로 하면 핸들러 밖의 코드가 씁니다. Arm 문서는 핸들러 밖의 상태를 Thread mode, 핸들러가 도는 상태를 Handler mode라고 부릅니다. RTOS는 태스크마다 스택을 따로 두고 PSP로 가리킵니다.

핸들러는 항상 MSP를 쓰므로 인터럽트가 겹쳐 들어와도 태스크의 스택은 레지스터를 저장할 만큼만 더 필요합니다.

```c
/* fill PSP first: SPSEL takes effect at once */
__set_PSP(task_stack_top);
__set_CONTROL(__get_CONTROL() | CONTROL_SPSEL_Msk);   /* CMSIS adds the ISB */
```

순서를 거꾸로 하면 아직 정하지 않은 주소를 스택으로 쓰게 됩니다.

## 예외가 들어올 때 스택에 쌓이는 것

태스크가 도는 중에 예외가 들어오면 하드웨어는 표의 레지스터를 그 태스크의 스택, 곧 PSP가 가리키는 곳에 쌓습니다. 이 묶음이 스택 프레임(stack frame)입니다. 그림은 이어서 태스크를 바꾸는 코드까지 저장을 마친 모습입니다. 색이 다른 두 부분을 누가 저장했는지 봅니다.

![태스크 스택에 저장된 레지스터. 하드웨어가 xPSR부터 R0까지, 핸들러가 EXC_RETURN과 R4~R11을 저장해 68 byte. FPU를 쓴 태스크는 하드웨어가 S0~S15와 FPSCR을, 핸들러가 S16~S31을 더해 204 byte.](/images/blog/modern-recipes/diagrams/part2-03-task-stack-frame.svg)

숫자는 저장이 끝난 주소에서 떨어진 byte 수입니다. 핸들러는 PSP의 값을 R0에 옮겨 내려가며 저장하고, 마지막 주소를 태스크의 정보에 적어 둡니다. PSP 레지스터 자체는 아직 하드웨어가 저장한 부분의 끝, 곧 R0이 저장된 칸을 가리킵니다. FPU를 한 번이라도 쓴 태스크는 68 byte가 아니라 204 byte가 필요합니다. 태스크의 스택 크기를 정할 때 이 차이를 더합니다. 시작 주소를 8의 배수로 맞추느라 4 byte가 더 들어갈 수도 있습니다.

### LR의 특별한 값 EXC_RETURN

핸들러에 들어온 순간의 LR은 주소가 아닙니다. 하드웨어가 "어디로, 어떤 프레임으로 돌아갈지"를 적어 둔 값이고 EXC_RETURN이라고 부릅니다(Table B1-9).

| EXC_RETURN | 돌아갈 곳 | 프레임 |
| --- | --- | --- |
| `0xFFFFFFF1` | 다른 핸들러, MSP | 기본 |
| `0xFFFFFFF9` | 핸들러 밖의 코드, MSP | 기본 |
| `0xFFFFFFFD` | 핸들러 밖의 코드, PSP | 기본 |
| `0xFFFFFFE1`, `0xFFFFFFE9`, `0xFFFFFFED` | 위와 같은 순서 | FPU 레지스터 포함(bit 4 = 0) |

핸들러가 `BX LR`로 끝나면 하드웨어가 이 값을 보고 맞는 스택에서 프레임을 꺼냅니다. SVC(소프트웨어로 일으키는 예외) 핸들러에서 LR을 읽으면 상황에 따라 값이 바뀝니다. QEMU `mps2-an386`(Cortex-M4F)에서 실행한 결과이고, 환경은 [뒤](#다른-실행에-쓴-cmsis-구성)에 있습니다.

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

SPSEL을 켜면 `CONTROL`이 `0x2`가 되고 EXC_RETURN은 PSP를 가리킵니다. FPU 명령을 처음 실행하면 FPCA(FPU 사용 중) 비트가 켜져 `0x6`이 되고, 그 뒤의 예외부터 bit 4가 0입니다. 이 비트가 "이 태스크의 `float` 레지스터도 저장해야 하는가"의 답입니다.

## 태스크를 바꾸는 코드

태스크를 바꾸는 일은 보통 PendSV 핸들러가 합니다. PendSV는 소프트웨어가 요청하는 예외이고, 우선순위를 가장 낮게 두면 다른 인터럽트가 모두 끝난 뒤에 실행됩니다. M4F에 맞는 핸들러는 다음과 같습니다. `current_tcb`는 지금 태스크의 정보를 담은 구조체인 TCB(Task Control Block)를 가리키고, 그 첫 칸에 저장이 끝난 SP를 둡니다. `scheduler_next()`는 `current_tcb`를 다음 태스크로 바꿉니다.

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

`tst r14, #0x10`이 EXC_RETURN의 bit 4를 봅니다. `it eq`는 다음 명령 하나를 앞의 결과가 0일 때만 실행하게 하고, `r0!`는 저장한 만큼 R0도 옮깁니다. bit 4가 0이면 S16~S31을 저장하고, 되돌릴 때는 새 태스크의 EXC_RETURN으로 다시 판단합니다. 그래서 LR도 R4~R11과 함께 태스크의 스택에 넣습니다. 한 태스크만 FPU를 썼을 때 LR을 바꾸지 않고 돌아가면 하드웨어가 크기가 다른 프레임을 꺼내 PSP가 72 byte 어긋납니다.

처음의 RTOS에 없던 것은 `vstmdbeq`와 `vldmiaeq`입니다. FreeRTOS의 `ARM_CM3` 포트에는 태스크마다 LR을 저장하는 부분도 없습니다.

`vstmdbeq`는 하는 일이 하나 더 있습니다. 하드웨어는 S0~S15의 자리만 비워 두고, 핸들러가 FPU 명령을 처음 실행할 때 실제로 씁니다. 이것을 lazy stacking이라고 합니다(B1.5.7절). 핸들러에 FPU 명령이 하나도 없으면 S0~S15도 메모리에 쓰이지 않은 채 다음 태스크로 넘어갑니다. **S16~S31만 섞이는 것이 아니라 하드웨어가 맡은 줄 알았던 S0~S15까지 섞입니다.** 위 실험에서 `s5`에 A는 1.25, B는 2.5를 두고 양보하게 하면, 이 명령이 없는 핸들러에서는 A가 돌아왔을 때 `s5`도 2.5였습니다.

FreeRTOS V11.2.0의 `ARM_CM4F` 포트도 같은 순서로 저장합니다(`portable/GCC/ARM_CM4F/port.c`의 `xPortPendSVHandler`). 다만 인터럽트를 막는 구간이 다릅니다. 위 코드는 처음부터 끝까지 `cpsid i`로 막지만, FreeRTOS는 다음 태스크를 고르는 `vTaskSwitchContext` 앞뒤만 BASEPRI로 막습니다. FreeRTOS를 쓴다면 이 코드를 직접 쓸 필요 없이 칩에 맞는 포트를 고르면 됩니다. 한 줄씩의 설명은 [PRTOS 2-05](/blog/embedded/rtos/practical-internals/part2-05-cortex-m-context)에 있습니다.

### QEMU에서 직접 돌려 보기

파일 세 개면 앞의 고장과 고친 결과를 모두 볼 수 있습니다. `avg.c`는 앞에서 컴파일한 파일입니다. `pendsv.S`는 위 핸들러의 앞에 다음 다섯 줄을 붙인 것입니다.

```asm
.syntax unified
.thumb
.text
.global PendSV_Handler
.type PendSV_Handler, %function
```

`switch.c`는 두 태스크와 `scheduler_next()`, vector table을 담습니다. `read_sensor()`가 값을 정한 뒤 양보해서, 센서를 기다리는 동안 다른 태스크가 도는 상황을 만듭니다.

처음 실행하는 태스크는 저장된 적이 없으므로 `first_frame()`이 저장된 것처럼 꾸며 놓습니다. 높은 주소부터 xPSR = `0x01000000`, PC = 태스크 함수, LR, R12, R3~R1, R0 = 인자를 넣고, 그 아래에 EXC_RETURN = `0xFFFFFFFD`와 R11~R4를 둡니다. 그림의 왼쪽과 같은 모양입니다.

<details>
<summary><code>switch.c</code></summary>

```c title="switch.c"
/* Two tasks average their own sensor with average() from avg.c. QEMU mps2-an386 (Cortex-M4F). */
#include <stdint.h>

float average(int n);
void PendSV_Handler(void);

typedef struct { uint32_t *sp; } tcb_t;
static tcb_t boot, task[2];
tcb_t *current_tcb = &boot;
static uint32_t stack[3][256] __attribute__((aligned(8)));

void scheduler_next(void) {
    current_tcb = current_tcb == &task[0] ? &task[1] : &task[0];
}

static void yield(void) {
    *(volatile uint32_t *)0xE000ED04 = 1u << 28;             /* ICSR: pend PendSV */
    __asm__ volatile("dsb\n isb");
}

float read_sensor(void) {
    float value = current_tcb == &task[0] ? 1.25f : 2.5f;    /* task A, task B */
    yield();                                                 /* "waiting": the other task runs */
    return value;
}

static int semi(int op, const void *arg) {
    register int r0 __asm__("r0") = op;
    register const void *r1 __asm__("r1") = arg;
    __asm__ volatile("bkpt 0xab" : "+r"(r0) : "r"(r1) : "memory");
    return r0;
}

static void report(char name, float value) {
    char line[] = "task ? average = ?.???\n";
    int milli = (int)(value * 1000.0f);
    line[5] = name;
    line[17] = (char)('0' + milli / 1000 % 10);
    line[19] = (char)('0' + milli / 100 % 10);
    line[20] = (char)('0' + milli / 10 % 10);
    line[21] = (char)('0' + milli % 10);
    semi(0x04, line);                                        /* SYS_WRITE0 */
}

static void task_main(uint32_t id) {
    static int finished;
    float mean = average(4);
    report("AB"[id], mean);
    if (++finished == 2) semi(0x18, (void *)0x20026);        /* SYS_EXIT */
    for (;;) yield();
}

static uint32_t *first_frame(uint32_t *top, uint32_t arg) {
    *--top = 0x01000000;                                     /* xPSR: Thumb bit */
    *--top = (uint32_t)task_main;                            /* PC */
    for (int i = 0; i < 5; i++) *--top = 0;                  /* LR, R12, R3, R2, R1 */
    *--top = arg;                                            /* R0 */
    *--top = 0xFFFFFFFD;                                     /* EXC_RETURN: PSP, no FPU state yet */
    for (int i = 0; i < 8; i++) *--top = 0;                  /* R11 down to R4 */
    return top;
}

static void reset(void) {
    *(volatile uint32_t *)0xE000ED88 |= 0xFu << 20;          /* CPACR: turn the FPU on */
    __asm__ volatile("dsb\n isb");
    task[0].sp = first_frame(stack[0] + 256, 0);
    task[1].sp = first_frame(stack[1] + 256, 1);
    __asm__ volatile("msr psp, %0\n msr control, %1\n isb"   /* from here on: PSP */
                     : : "r"(stack[2] + 256), "r"(2));
    yield();                                                 /* saves boot, starts a task */
    for (;;) {}
}

static void fault(void) { semi(0x04, "fault\n"); semi(0x18, (void *)0x20023); for (;;) {} }

__attribute__((section(".vectors"), used))
static void (*const vectors[16])(void) = {
    (void (*)(void))0x20010000, reset, fault, fault, fault, fault, fault,
    [11] = fault, [14] = PendSV_Handler,
};
```

</details>

첫 두 줄의 `sed`가 `s16`~`s31`을 다루는 명령을 빼서 Cortex-M3용 핸들러를 만듭니다. 두 핸들러를 같은 옵션으로 빌드해 실행합니다.

```bash
sed '/tst r14/d; /it eq/d; /vstmdbeq/d; /vldmiaeq/d' pendsv.S > pendsv_m3.S
for h in pendsv_m3 pendsv; do
  arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -mfloat-abi=hard -mfpu=fpv4-sp-d16 -O2 -Wall -Wextra \
    -ffreestanding -nostdlib -Wl,-Ttext=0x100,-Tdata=0x20000000,--section-start=.vectors=0x0,-e,PendSV_Handler \
    -o $h.elf switch.c avg.c $h.S
  echo "== $h.S"
  qemu-system-arm -M mps2-an386 -display none -semihosting -kernel $h.elf
done
```

```text
== pendsv_m3.S
task A average = 3.437
task B average = 0.859
== pendsv.S
task A average = 1.250
task B average = 2.500
```

arm-none-eabi-gcc 16.2.0과 QEMU 11.2.0으로 실행했습니다. `vstmdbeq`와 `vldmiaeq`를 넣은 핸들러에서는 두 평균이 모두 맞습니다. QEMU로는 값이 맞는지만 볼 수 있고 걸리는 시간은 잴 수 없습니다. 이 파일은 QEMU가 `.data`를 RAM에 바로 올려 주는 데 기댑니다. 보드에서는 [시작 코드](/blog/embedded/modern-recipes/part3-06-startup-code)가 그 일을 해야 합니다.

### 다른 실행에 쓴 CMSIS 구성

이 글의 나머지 QEMU 출력(EXC_RETURN, BASEPRI, fault)은 [CMSIS_6](https://github.com/ARM-software/CMSIS_6)의 `core_cm4.h`를 쓰는 작은 프로그램으로 QEMU 11.1.3에서 얻었습니다. CMSIS에 필요한 장치 헤더는 하나입니다. `an386.h`로 저장하고 C 파일에서 include하면 `__get_CONTROL()`이나 `__set_BASEPRI()`를 바로 쓸 수 있습니다. 이 시리즈의 다른 QEMU 실행도 같은 구성을 씁니다.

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

부팅 코드와 출력 함수는 [10-03의 실험 파일](/blog/embedded/modern-recipes/part10-03-gdb-remote-debug#실험에-쓸-파일)을 씁니다. 링커 스크립트는 `FLASH`의 시작을 `0x00000000`으로 바꿔 `an386.ld`로 저장합니다. 다음 `probe.c`로 구성이 맞는지 확인합니다.

```c title="probe.c"
#include "an386.h"
void pr(const char *f, ...);

int main(void)
{
    __set_BASEPRI(5u << (8 - __NVIC_PRIO_BITS));
    pr("BASEPRI = 0x%02x\n", __get_BASEPRI());
    return 0;
}
```

```bash
git clone --depth 1 https://github.com/ARM-software/CMSIS_6
arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -mfloat-abi=hard -mfpu=fpv4-sp-d16 -O1 -g \
  -ffreestanding -nostdlib -Wall -I. -ICMSIS_6/CMSIS/Core/Include \
  -T an386.ld startup.c sh.c probe.c -o probe.elf
qemu-system-arm -M mps2-an386 -display none -semihosting -kernel probe.elf
```

`BASEPRI = 0xa0`이 나오면 됩니다.

출력에는 디버거를 통해 PC의 터미널로 글자를 보내는 semihosting을 씁니다. `switch.c`의 `semi()`처럼 `r0`에 기능 번호, `r1`에 문자열 주소를 넣고 `bkpt 0xab`를 실행하면 됩니다. `0x04`가 문자열을 쓰는 `SYS_WRITE0`입니다([Semihosting 명세](https://github.com/ARM-software/abi-aa/blob/2024Q3/semihosting/semihosting.rst)). 권한이 낮은(unprivileged) 코드에서도 출력하려면 `-semihosting` 대신 `-semihosting-config enable=on,target=native,userspace=on`을 줍니다. 이 옵션 없이 그런 코드에서 `bkpt 0xab`를 실행하면 출력 대신 HardFault로 끝났습니다.

## 지금 무엇이 실행 중이고 무엇이 막혔나

나머지 레지스터는 값을 담지 않고 코어의 상태를 나타냅니다. Cortex-A에서 넘어왔다면 CPSR, SPSR과 mode마다 따로 있는 레지스터를 찾게 되지만, Cortex-M에는 없습니다. 이름 하나에 실제 레지스터가 둘인 것은 SP뿐입니다.

| 레지스터 | 볼 비트 | 뜻 |
| --- | --- | --- |
| xPSR | bit 8~0 (IPSR) | 실행 중인 예외 번호. 0이면 핸들러가 아님. 코드에서는 `__get_xPSR() & 0x1FF` |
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
| 1 | IPSR | 0이면 태스크나 `main`. 3이면 HardFault, 16 이상이면 칩의 인터럽트 |
| 2 | 핸들러 첫 줄의 LR | bit 2가 1이면 프레임은 PSP, 0이면 MSP에 있음 |
| 3 | 핸들러 첫 줄에서 그 SP + 24 | 멈추기 직전의 PC. SP + 20은 그때의 LR |
| 4 | PRIMASK, BASEPRI | 인터럽트가 오지 않을 때. 0이 아니면 누가 되돌리지 않았는지 찾음 |
| 5 | LR의 bit 4 | `float`만 깨질 때. 0인데 S16~S31을 저장하는 코드가 없으면 원인 |

처음의 문제는 5번입니다. PendSV 핸들러에 중단점을 걸었을 때 LR이 `0xFFFFFFED`인데 핸들러의 디스어셈블리에 `vstmdb`가 없으면 찾은 것입니다. 고치는 방법은 위의 두 명령을 넣는 것입니다. FreeRTOS라면 `ARM_CM4F` 포트를 씁니다. FPU를 쓰지 않아도 되는 제품이라면 라이브러리까지 모두 `-mfloat-abi=soft`로 빌드해 S 레지스터를 아예 쓰지 않는 방법도 있습니다.

## 자주 보는 함정

> ⚠️ BASEPRI에 우선순위 숫자를 그대로 쓰기

우선순위 비트는 8-bit 필드의 위쪽에 있습니다. 3-bit를 구현한 칩에서 5를 막으려면 `5 << 5`, 곧 앞의 출력에 나온 `0xA0`을 써야 합니다. 5를 그대로 쓰면 구현하지 않은 아래 비트라 0으로 읽히고, 아무것도 막지 않습니다. 이 글의 QEMU 모델은 8-bit를 모두 구현하므로([2-04](/blog/embedded/modern-recipes/part2-04-cortex-m-exceptions)) 이 함정은 실제 칩에서만 볼 수 있습니다.

> ⚠️ 권한이 낮은 태스크에서 코어의 제어 레지스터에 접근하기

nPRIV가 1인 코드가 `SCB`나 `NVIC`의 레지스터를 읽으면 BusFault가 납니다. 소프트웨어로 인터럽트를 요청하는 `STIR`처럼 설정으로 허용할 수 있는 것은 일부뿐입니다. QEMU에서 `CONTROL`을 `0x3`으로 바꾸고 예외 상태를 담은 `SCB->ICSR`을 읽은 결과입니다.

```text
CONTROL (unprivileged, PSP) = 0x00000003
BusFault CFSR = 0x00008200
  BFAR = 0xE000ED04
```

오류의 종류를 담는 CFSR에서 bit 9(PRECISERR, 정확한 위치를 아는 BusFault)와 bit 15(BFARVALID, 주소가 유효함)가 켜졌습니다. 오류가 난 주소를 담는 BFAR는 `ICSR`의 주소입니다. 이런 접근은 SVC 핸들러처럼 권한이 있는 코드로 옮깁니다.

> ⚠️ 새 태스크의 xPSR에 T 비트를 빠뜨리기

처음 스택을 꾸밀 때 xPSR을 0으로 두면 그 태스크로 돌아가는 순간 UsageFault(INVSTATE)가 납니다. UsageFault를 켜지 않았다면 HardFault로 올라갑니다. QEMU에서 두 경우를 실행했습니다.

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
- 태스크를 바꾸는 코드는 R4~R11, EXC_RETURN, SP를 저장해야 하고, EXC_RETURN의 bit 4가 0이면 S16~S31도 저장해야 합니다.
- 핸들러는 MSP를, 태스크는 PSP를 씁니다. FPU를 쓴 태스크는 레지스터 저장에 204 byte가 필요합니다.
- 정수는 멀쩡한데 `float`만 깨지면 메모리보다 먼저 context switch 코드가 S16~S31을 저장하는지 봅니다.

## 다음 편

[2-04: Cortex-M 예외 처리](/blog/embedded/modern-recipes/part2-04-cortex-m-exceptions)에서는 예외가 언제 실행되고 언제 기다리는지를 다룹니다. 여기서 본 PRIMASK, BASEPRI와 EXC_RETURN을 그대로 씁니다.

## 관련 항목

- [2-01: Cortex-M 시리즈 비교](/blog/embedded/modern-recipes/part2-01-cortex-m-comparison) — FPU와 BASEPRI가 있는 코어와 없는 코어
- [2-07: Cortex-M4 MPU 활용](/blog/embedded/modern-recipes/part2-07-arm-mpu) — PSP와 nPRIV로 태스크를 나누고 스택이 넘치면 멈추게 하는 방법
- [10-04: HardFault 분석](/blog/embedded/modern-recipes/part10-04-hardfault-analysis) — 스택 프레임을 읽어 멈춘 명령을 찾는 핸들러
- [PRTOS 2-05: Cortex-M context switch](/blog/embedded/rtos/practical-internals/part2-05-cortex-m-context) — `ARM_CM3` 포트를 M4F에 쓸 때 정수 태스크까지 죽는 이유와 FreeRTOS의 PendSV
