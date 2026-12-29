---
title: "Context Switch 원리 분석 — 레지스터 저장·복원·Stack Frame"
slug: "embedded/rtos/practical-internals/part2-04-context-switch"
date: 2026-05-05T09:14:00
description: "정수만 쓰던 태스크에 float 한 줄을 넣자 함수의 스택 사용량은 그대로인데 스택이 넘칩니다. 전환할 때 무엇을 왜 저장하는지 보고, 태스크마다 스택에 얼마를 더 잡을지와 전환을 줄여야 할 때를 정합니다."
series: "Practical RTOS Internals"
seriesOrder: 14
tags: [context-switch, register, stack-frame, caller-saved, callee-saved]
topics: ["embedded", "embedded/rtos"]
---

## 한 줄 요약

> **태스크를 바꿀 때 저장하는 레지스터는 멈춘 태스크의 스택에 쌓입니다.** Cortex-M4F의 FreeRTOS에서는 68바이트이고, 부동소수점 명령을 한 번이라도 쓴 태스크는 204바이트입니다. 컴파일러가 알려 주는 함수별 스택 크기에는 이 몫이 들어 있지 않습니다.

## 어떤 문제를 푸는가

수위를 재는 태스크가 있습니다. ADC 값을 읽어 mm로 바꾸고 10 ms마다 보냅니다. 스택은 512바이트를 줬고 몇 달 동안 문제가 없었습니다. 어느 날 환산식을 정수에서 `float`로 바꿨습니다. 한 줄입니다. 그 뒤로 **며칠에 한 번** 다른 태스크가 이상하게 죽습니다.

고친 줄이 스택을 얼마나 더 쓰는지 컴파일러에게 물어봅니다.

```c title="level.c"
#include <stdint.h>
#include "FreeRTOS.h"
#include "task.h"

extern uint32_t adc_read(void);
extern void     send_level(uint32_t mm);

static uint32_t to_mm(uint32_t raw)
{
#ifdef USE_FLOAT
    return (uint32_t)((float)raw * 0.8057f);
#else
    return raw * 8057u / 10000u;
#endif
}

void level_task(void *arg)
{
    (void)arg;
    for (;;) {
        send_level(to_mm(adc_read()));
        vTaskDelay(pdMS_TO_TICKS(10));
    }
}
```

GCC의 `-fstack-usage`는 함수마다 스택을 몇 바이트 쓰는지 `.su` 파일에 적습니다. 정수와 `float`로 각각 컴파일한 결과입니다.

```text
integer      level.c:17:6:level_task	8	static
USE_FLOAT    level.c:17:6:level_task	8	static
```

똑같이 8바이트입니다. 그런데 실제로는 이 태스크가 쓰는 스택이 136바이트 늘었습니다. 이 글은 그 136바이트가 어디서 오는지 따라가며 태스크의 스택을 얼마로 잡을지 정합니다. 기준은 FreeRTOS V11.2.0의 GCC `ARM_CM4F` 포트이고 MPU를 쓰지 않는 구성입니다. 1 word는 4바이트입니다.

## 왜 레지스터를 모두 저장하나

태스크를 멈췄다가 이어서 돌리려면 CPU 안에 있던 값이 멈추기 전과 같아야 합니다. 이 값들을 문맥(context)이라고 하고, 한 태스크의 것을 저장하고 다음 태스크의 것을 꺼내는 일이 context switch입니다.

무엇까지 저장해야 하는지는 **어디서 멈추는지**에 달려 있습니다. 배열을 더하는 함수의 반복문을 봅니다. arm-none-eabi-gcc 16.2.0, `-mcpu=cortex-m4 -O2`의 결과입니다.

```text
   a:	f853 2b04 	ldr.w	r2, [r3], #4
   e:	428b      	cmp	r3, r1
  10:	4410      	add	r0, r2
  12:	d1fa      	bne.n	a <sum+0xa>
```

R0은 지금까지의 합, R1은 배열의 끝, R2는 방금 읽은 값, R3은 다음에 읽을 주소입니다. `cmp`와 `bne` 사이에서는 비교 결과도 xPSR(프로그램 상태 레지스터)에 들어 있습니다. 인터럽트는 이 네 명령 사이 어디에나 들어옵니다. 그때 다른 태스크로 넘어간다면 이것들을 모두 남겨 둬야 합니다.

같은 반복문 안에서 다른 함수를 부르면 모양이 달라집니다.

```text
  28:	f855 3b04 	ldr.w	r3, [r5], #4
  2c:	3401      	adds	r4, #1
  2e:	441e      	add	r6, r3
  30:	f7ff fffe 	bl	0 <taskYIELD_like>
  34:	42a7      	cmp	r7, r4
  36:	d1f7      	bne.n	28 <sum_with_call+0xc>
```

합과 주소가 R4–R7로 옮겨 갔습니다. Arm의 함수 호출 규약(AAPCS32)에서 R0–R3과 R12는 부른 함수가 바꿔도 되는 레지스터이고, R4–R8, R10, R11은 되돌려 놓아야 하는 레지스터입니다. R9의 쓰임은 플랫폼마다 다르게 정합니다. 컴파일러는 함수를 부르는 곳이 어디인지 알므로 미리 옮겨 둡니다. **인터럽트가 언제 올지는 모르므로 미리 옮길 수 없습니다.**

그래서 함수 호출로만 태스크를 바꾸는 구조라면 R4–R11과 돌아갈 주소만 저장해도 됩니다. FreeRTOS는 인터럽트에서도 태스크를 바꾸므로 전부 저장합니다. 스스로 `vTaskDelay()`를 불러 멈출 때도 같은 길을 지나므로 크기는 같습니다.

## 누가 무엇을 저장하나

| 저장하는 것 | 누가 | word |
|---|---|---:|
| R0–R3, R12, LR, PC, xPSR | 예외에 들어갈 때 하드웨어 | 8 |
| R4–R11, EXC_RETURN | 커널의 PendSV handler | 9 |
| **정수만 쓰는 태스크의 합** | | **17 (68바이트)** |
| S0–S15, FPSCR, 빈칸 하나 | 예외에 들어갈 때 하드웨어가 자리를 잡음 | 18 |
| S16–S31 | 커널의 PendSV handler | 16 |
| **FP를 쓴 태스크의 합** | | **51 (204바이트)** |

FP는 부동소수점(floating point)이고, S0–S31은 FP 레지스터, FPSCR은 그 상태 레지스터입니다. PendSV는 태스크 전환을 맡는 예외입니다. 두 부분 모두 멈춘 태스크의 스택에 쌓입니다. 스택을 8바이트로 맞추느라 하드웨어가 1 word를 더 쓸 때도 있습니다.

EXC_RETURN은 예외에 들어갈 때 하드웨어가 LR에 넣는 값으로, **돌아갈 때 무엇을 꺼낼지**를 알려 줍니다. 앞 줄의 LR은 태스크 함수가 쓰던 원래 값이므로 둘은 다릅니다. bit 4가 0이면 FP 자리까지 26 word를 잡았다는 뜻입니다. 저장 순서를 명령 하나씩 따라가는 일은 [2-05](/blog/embedded/rtos/practical-internals/part2-05-cortex-m-context)에서 합니다.

저장하지 **않는** 것도 알아 둡니다.

- **주변장치 레지스터.** 두 태스크가 같은 UART를 쓰면 전환과 상관없이 섞입니다. mutex로 나눕니다([1-08](/blog/embedded/rtos/practical-internals/part1-08-mutex)).
- **전역 변수와 `static` 변수.** 모든 태스크가 같은 것을 봅니다.
- **C 라이브러리가 안에 갖고 있는 상태.** FreeRTOS는 기본 설정에서 이것을 바꿔 주지 않습니다. 라이브러리가 태스크별 상태를 지원하면 `configUSE_C_RUNTIME_TLS_SUPPORT`로 연결합니다([`tasks.c` L5182-L5188](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L5182-L5188)).

## FP는 한 번만 써도 계속 204바이트입니다

하드웨어는 태스크가 FP를 쓰는지 CONTROL 레지스터의 FPCA(Floating Point Context Active)라는 bit로 압니다. FP 명령을 하나 실행하면 1이 됩니다. 예외에 들어가면 이 값을 뒤집어 EXC_RETURN의 bit 4에 적고, 돌아올 때 다시 FPCA로 되돌립니다(Armv7-M 매뉴얼 B1.4.4, B1.5.8). FP 계산이 끝났다고 0으로 돌려놓는 단계는 없습니다. 그래서 초기화할 때 `float`를 한 번 쓴 태스크도 그 뒤로는 **멈출 때마다 51 word**를 씁니다.

실제로 저장된 것을 봤습니다. 정수만 쓰는 `int_task`와 `float` 계산을 하는 `fp_task`가 번갈아 양보하고, 우선순위가 높은 감독 태스크가 멈춰 있는 두 태스크의 스택을 읽습니다. FPU가 있는 QEMU `mps2-an386`에서 얻은 출력입니다.

```text
before start: int_task initial frame EXC_RETURN=0xfffffffd PC=0x44c xPSR=0x1000000 R0=0x0
int_task: EXC_RETURN=0xfffffffd FP frame=no   stacked PC=0x464 xPSR=0x1000000  context=17 words (68 bytes)
fp_task : EXC_RETURN=0xffffffed FP frame=yes  stacked PC=0x49e xPSR=0x1000000  context=51 words (204 bytes)
```

마지막 숫자가 `d`인 `0xfffffffd`는 bit 4가 1이고, `0xffffffed`는 0입니다. word 수는 이 bit를 보고 위 표의 값을 더한 것이지 따로 잰 것이 아닙니다. 배치가 맞는지는 PC로 확인했습니다. `fp_task`의 PC는 앞에 FP 레지스터 16 word가 있다고 보고 읽은 값입니다. 그 값 `0x49e`가 `fp_task` 함수의 범위(`0x470`–`0x4af`) 안에 있습니다. 자리를 잘못 셌다면 엉뚱한 값이 나왔을 것입니다.

FP 레지스터를 매번 다 쓰는 것은 아닙니다. 하드웨어는 S0–S15의 **자리만 먼저 잡고** 값은 필요할 때 저장합니다. lazy stacking이라고 합니다. 시간을 아끼는 방법일 뿐 스택은 똑같이 듭니다.

## 스택을 얼마로 잡나

전환할 때 쓰는 자리는 **멈춘 그 순간의 깊이 위에** 얹힙니다. 그래서 가장 깊은 곳에서 멈추는 경우로 계산합니다.

$$\text{필요한 스택} = \text{가장 깊은 호출의 합} + 68\ \text{또는}\ 204 + \text{정렬}\ 4 + \text{여유}$$

수위 태스크에서 가장 깊은 호출이 360바이트라고 가정하고 넣어 봅니다. 정렬 4바이트와, 스택 맨 위에서 이 포트가 쓰지 않고 남기는 8바이트는 뺐습니다. 넣으면 여유는 그만큼 더 줄어듭니다.

![512바이트 스택에 함수들이 쓰는 360바이트를 넣고 전환할 때 저장하는 몫을 얹은 그림. 정수만 쓰는 태스크는 68바이트를 더해 84바이트가 남고, FP를 쓴 태스크는 204바이트를 더해 끝을 52바이트 넘는다](/images/blog/rtos/diagrams/part2-04-stack-budget.svg)

`float`로 바꾸기 전에는 84바이트가 남았고, 바꾼 뒤에는 52바이트가 넘칩니다. **며칠에 한 번**인 까닭도 여기 있습니다. 가장 깊은 함수가 도는 짧은 순간에 인터럽트가 걸리고, **그 인터럽트가 다른 태스크로 넘어가게 해야** 넘칩니다. 인터럽트만 처리하고 돌아오면 하드웨어의 몫 104바이트만 얹혀 464바이트에 그칩니다. 얕은 곳에서 멈춰도 멀쩡합니다. 넘친 값은 스택 아래쪽의 다른 메모리를 덮으므로, 죽는 것은 넘친 태스크가 아니라 다른 태스크일 때가 많습니다.

남은 스택을 재는 `uxTaskGetStackHighWaterMark()`만 믿으면 안 되는 이유이기도 합니다. 이 함수는 **지금까지 실제로 쓴** 깊이를 알려 줍니다. 시험하는 동안 가장 깊은 곳에서 멈춘 적이 없다면 전환의 몫이 빠진 값입니다. 가장 깊은 호출은 `-fstack-usage`로 더하고([4-04](/blog/embedded/rtos/practical-internals/part4-04-static-allocation#stack-size-계산---fstack-usage)), 저장하는 몫을 손으로 얹은 뒤, 측정값은 그보다 작은지 확인하는 데 씁니다.

인터럽트 함수가 쓰는 지역 변수는 더하지 않습니다. Cortex-M에서 handler는 MSP라는 별도의 스택을 쓰고, 겹쳐 들어온 인터럽트도 그쪽에 쌓입니다. 태스크 스택에는 처음 걸린 예외의 몫 하나만 쌓입니다.

포트가 다르면 숫자도 다릅니다. 모두 V11.2.0입니다.

| 포트 | 정수만 | FP까지 | 태스크 스택에 더할 다른 것 |
|---|---:|---:|---|
| `ARM_CM3` | 64바이트 | 해당 없음 | 없음 |
| `ARM_CM4F` | 68바이트 | 204바이트 | 없음 |
| `ARM_CA9` | 72바이트 | 332바이트 | 다음 태스크를 고르는 함수의 몫([2-06](/blog/embedded/rtos/practical-internals/part2-06-cortex-a-context)) |
| RISC-V RV32I | 124바이트 | 표준 포트는 저장하지 않음 | 칩이 더한 레지스터([2-07](/blog/embedded/rtos/practical-internals/part2-07-riscv-context)) |

## 어느 태스크가 FP를 쓰는지 찾기

소스에서 `float`를 찾는 것으로는 부족합니다. 태스크가 부르는 라이브러리 안에도 있을 수 있습니다. 방법은 둘입니다.

**빌드한 파일에서 찾습니다.** FP 명령은 이름이 `v`로 시작합니다. 함수 이름과 함께 뽑습니다.

```bash
arm-none-eabi-objdump -d level.o | grep -E '^[0-9a-f]+ <|[[:space:]]v[a-z]+'
```

`-DUSE_FLOAT`로 만든 `level.o`에서는 `level_task` 아래에 `vldr`, `vmov`, `vcvt`, `vmul`이 나오고, 정수로 만든 것에서는 함수 이름만 나옵니다. 제품에서는 `.elf` 전체에 쓰고, 나온 함수를 부르는 태스크를 찾습니다. 이때 `xPortPendSVHandler`는 늘 나옵니다. FP를 쓴 태스크의 S16–S31을 저장하고 꺼내는 명령이 들어 있기 때문이므로 건너뜁니다. 함수 포인터로 부르는 것은 놓칠 수 있습니다.

**돌고 있는 보드에서 읽습니다.** 멈춰 있는 태스크의 EXC_RETURN을 봅니다.

```c title="saved-words.c"
#include <stdint.h>
#include "FreeRTOS.h"
#include "task.h"

/* Words saved on the stack of a task that is not running now (ARM_CM4F, no MPU). */
unsigned saved_words(TaskHandle_t h)
{
    const uint32_t *sp = *(uint32_t *const *)h;  /* pxTopOfStack is the first TCB member */
    int fp = (sp[8] & 0x10) == 0;                /* r4-r11, then EXC_RETURN */

    return fp ? 9 + 16 + 26 : 9 + 8;
}
```

`pxTopOfStack`은 TCB(Task Control Block)의 첫 필드이고 저장이 끝난 스택의 위치를 가리킵니다. 거기서 여덟 칸 위가 EXC_RETURN입니다. 태스크가 돌고 있을 때는 옛 값이 들어 있으므로 **다른 태스크에서** 부르고, 읽는 동안 상대가 돌지 않게 `vTaskSuspendAll()`로 감쌉니다. 멀티코어 구성에는 맞지 않습니다. 아직 FP를 쓰는 코드를 지나지 않은 태스크는 17로 나옵니다.

FP를 쓰지 않기로 한 파일은 `-mgeneral-regs-only`로 컴파일해 막습니다. `level.c`에 이 옵션과 `-DUSE_FLOAT`를 함께 주면 `argument of type 'float' not permitted` 오류로 멈춥니다. 한 줄이 몰래 136바이트를 더하는 일을 빌드에서 잡습니다.

## 전환은 얼마나 비싼가

저장하고 꺼내는 시간은 스택보다 덜 걱정해도 되는 경우가 많습니다. 다만 횟수를 곱해 봐야 압니다.

$$\text{CPU 부담} = \frac{\text{전환 한 번의 cycle} \times \text{1초에 바꾸는 횟수}}{\text{CPU 클록}}$$

168 MHz에서 전환 한 번이 500 cycle이라고 **가정한** 계산입니다.

| 구조 | 1초에 바꾸는 횟수 | 부담 |
|---|---:|---:|
| 1 ms마다 깨어나는 태스크 하나 | 2,000 | 0.6% |
| 115200 baud UART에서 바이트마다 태스크를 깨움 | 23,040 | 6.9% |
| 같은 UART에서 64바이트마다 깨움 | 360 | 0.1% |

깨어날 때 한 번, 다시 잠들 때 한 번이라 횟수는 두 배입니다. 둘째 줄처럼 **작은 일마다 태스크를 깨우는 구조**가 전환을 비싸게 만듭니다. 전환 코드를 다듬는 것보다 한꺼번에 모아서 깨우는 편이 훨씬 크게 줄입니다.

500이라는 숫자는 자기 보드에서 재어 바꿉니다. 하드웨어가 하는 부분은 Cortex-M4에서 예외 진입에 최대 12 cycle, 복귀에 10 cycle입니다. 스택에 FP 레지스터의 자리가 있으면 **복귀가 27 cycle**로 늘어납니다. 메모리에 기다림이 없을 때의 값입니다. 여기에 레지스터를 옮기고 다음 태스크를 고르는 시간이 더해지고, flash가 느리면 더 늘어납니다. FP를 쓴 태스크는 자리를 34 word 더 잡고 그 가운데 33 word를 옮깁니다. 재는 방법과 어디서 어디까지 잴지는 [2-10](/blog/embedded/rtos/practical-internals/part2-10-scheduler-latency)에 있습니다. QEMU는 cycle을 흉내 내지 않으므로 이 용도로 쓰지 않습니다.

## 처음 도는 태스크에는 저장된 것이 없습니다

한 번도 돌지 않은 태스크는 꺼낼 값이 없습니다. 그래서 `xTaskCreate()`는 **막 멈춘 것처럼 보이는** 스택을 만들어 둡니다. 전환 코드는 처음인지 따질 필요 없이 똑같이 꺼냅니다. 채우는 값은 [`pxPortInitialiseStack()`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM4F/port.c#L199-L230)에 있습니다.

| 자리 | 넣는 값 | 그래서 |
|---|---|---|
| PC | 태스크 함수의 주소 | 첫 복귀가 함수의 시작으로 감 |
| R0 | `xTaskCreate()`에 준 인자 | 함수의 첫 인자가 됨 |
| LR | 오류 처리 함수의 주소 | 태스크 함수가 `return`하면 여기로 와서 멈춤 |
| xPSR | `0x01000000` | Thumb 명령 상태 |
| EXC_RETURN | `0xFFFFFFFD` | FP 자리 없음. 태스크용 스택(PSP)으로 돌아감 |

앞의 출력 첫 줄이 이 모습입니다. 나머지 레지스터는 자리만 비워 두므로 처음 값을 믿으면 안 됩니다.

LR 줄은 실수를 찾을 때 쓸모가 있습니다. 태스크 함수의 무한 반복을 빠뜨리면 `prvTaskExitError()`에서 멈춰 있습니다. 태스크를 끝내려면 `return` 대신 `vTaskDelete(NULL)`을 부릅니다.

## 정리

| 상황 | 할 일 |
|---|---|
| 태스크의 스택을 정함 | 가장 깊은 호출에 68바이트, FP를 쓰면 204바이트를 더하고 정렬 4와 여유를 둠 |
| 정수 태스크에 `float`를 처음 넣음 | 스택을 136바이트 늘림. `.su` 파일로는 보이지 않음 |
| FP를 쓰면 안 되는 파일 | `-mgeneral-regs-only`로 컴파일 |
| `float`를 넣은 뒤 **가끔** 다른 태스크가 죽음 | 스택 넘침부터 확인([4-06](/blog/embedded/rtos/practical-internals/part4-06-stack-overflow)). 넘치지 않았다면 포트가 `ARM_CM4F`인지([2-05](/blog/embedded/rtos/practical-internals/part2-05-cortex-m-context)) |
| 전환이 부담스러움 | 1초에 몇 번 바꾸는지 먼저 셈. 많으면 모아서 깨움 |

다음 편 [2-05](/blog/embedded/rtos/practical-internals/part2-05-cortex-m-context)에서는 Cortex-M의 PendSV handler를 한 명령씩 따라가며, EXC_RETURN을 태스크마다 따로 저장하는 이유를 봅니다.

## 근거 자료

- FreeRTOS V11.2.0 [`ARM_CM4F/port.c`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM4F/port.c#L504-L550): PendSV가 저장하는 레지스터
- Armv7-M Architecture Reference Manual, DDI 0403E.e: B1.4.4(CONTROL.FPCA), B1.5.6-B1.5.8(예외 프레임, FP 자리, 복귀), B3.2.21(FPCCR)
- [Arm AAPCS32 2025Q1](https://github.com/ARM-software/abi-aa/blob/2025Q1/aapcs32/aapcs32.rst) L880-L881: 함수가 되돌려 놓아야 하는 레지스터
- Cortex-M4 Technical Reference Manual r0p1(100166_0001_04_en) 3.9.2: 예외 진입과 복귀 cycle

컴파일 결과는 모두 arm-none-eabi-gcc 16.2.0에서 `-mcpu=cortex-m4 -mthumb -mfloat-abi=hard -mfpu=fpv4-sp-d16 -O2 -ffreestanding`으로 얻었습니다. 저장된 스택의 출력은 같은 컴파일러와 FreeRTOS V11.2.0, QEMU 11.1.3 `mps2-an386 -icount shift=5`의 결과이고, 그 시험 프로그램 전체는 싣지 않았습니다. `saved-words.c`는 컴파일만 확인했습니다. 스택이 넘치는 예와 500 cycle은 가정한 값으로 계산한 것입니다.

## 관련 항목

- [1-02: Task와 Thread](/blog/embedded/rtos/practical-internals/part1-02-task-thread) — TCB와 태스크별 스택, 남은 양을 재는 실험
- [2-03: Scheduler 알고리즘](/blog/embedded/rtos/practical-internals/part2-03-scheduler-algorithm) — 언제 바꾸고 누구를 고르는지
- [2-05: ARM Cortex-M Context Switch](/blog/embedded/rtos/practical-internals/part2-05-cortex-m-context) — 이 글의 17 word와 51 word를 쌓는 명령들
- [Recipe 6-02: Task 설계](/blog/embedded/modern-recipes/part6-02-task-design) — 태스크를 나누면서 스택 크기를 정하는 순서
