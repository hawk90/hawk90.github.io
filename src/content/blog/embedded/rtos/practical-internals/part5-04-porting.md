---
title: "RTOS 포팅 가이드 — 새 아키텍처에 옮기는 절차"
slug: "embedded/rtos/practical-internals/part5-04-porting"
date: 2026-05-08T09:49:00
description: "포팅이 정말 필요한지부터 가른 뒤, PC에서 도는 100여 줄짜리 FreeRTOS 포트를 새로 만듭니다. 첫 stack, context switch 어셈블리, tick, critical section을 한 줄씩 망가뜨려 보고, 증상에서 틀린 곳을 찾는 시험을 얻습니다."
series: "Practical RTOS Internals"
seriesOrder: 49
tags: [porting, architecture, port-c, context-switch, tick]
topics: ["embedded", "embedded/rtos"]
---

## 한 줄 요약

> **포팅은 커널이 칩에게 부탁하는 네 가지를 채우는 일입니다.** 첫 stack 만들기, 전환, tick, 인터럽트 막기입니다. 하나씩 붙이고 그때마다 같은 시험을 돌리면 어디가 틀렸는지 증상으로 알 수 있습니다.

## 어떤 문제를 푸는가

새 보드에 FreeRTOS를 올려야 합니다. 공식 지원 목록에는 그 보드가 없습니다. 어디까지 직접 써야 할까요? 그리고 다 썼는데 첫 task에서 멈춘다면 **무엇부터 의심해야 할까요?**

## 정말 포팅이 필요한지부터 봅니다

보드가 새것이어도 CPU는 새것이 아닌 경우가 많습니다. [`portable/GCC/`](https://github.com/FreeRTOS/FreeRTOS-Kernel/tree/V11.2.0/portable/GCC)와 컴파일러별 폴더에서 코어 이름을 찾습니다.

| 상황 | 직접 쓰는 것 |
|---|---|
| 코어와 컴파일러의 포트가 있음 | `FreeRTOSConfig.h`, vector table, startup, linker script. **커널 포트는 그대로** |
| 코어의 포트는 있고 인터럽트 controller나 타이머만 다름 | 위에 더해 tick 설정 함수. RISC-V라면 칩별 확장 파일 |
| 코어의 포트가 없음 | 이 글의 네 가지 전부 |

첫 줄이라면 이 글의 [Cortex-M 절](#cortex-m-보드에서-걸리는-곳)로 바로 가도 됩니다. Zephyr도 같은 구분을 폴더로 합니다. CPU는 `arch/`, 칩은 `soc/`, 보드는 `boards/`에 있어서 새 보드는 대개 뒤의 둘만 더합니다([5-02](/blog/embedded/rtos/practical-internals/part5-02-zephyr-source)).

## 커널이 부탁하는 네 가지

`tasks.c`는 레지스터도 타이머도 모릅니다. 필요할 때 정해진 이름을 부릅니다. 오른쪽 두 칸은 칩마다 답이 다르다는 것만 보고 넘어가도 됩니다.

| 부탁 | 이름 | Cortex-M4F 포트의 답 | RISC-V 포트의 답 |
|---|---|---|---|
| 새 task의 첫 stack | `pxPortInitialiseStack()` | PendSV가 꺼낼 모양 ([L205](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM4F/port.c#L205)) | trap에서 돌아갈 때 꺼낼 모양 ([L198](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/RISC-V/portASM.S#L198)) |
| 전환 | `portYIELD()` | PendSV를 요청 | `ecall` 명령으로 trap에 들어감 |
| tick과 시작 | `xPortStartScheduler()` | SysTick을 켜고 `svc 0` | 타이머를 켜고 첫 task로 |
| 인터럽트 막기 | `portENTER_CRITICAL()` 등 | `BASEPRI`를 올림 | `mstatus`의 bit 3을 지움 |

`svc`와 `ecall`은 프로그램이 스스로 예외를 일으키는 명령입니다. PendSV는 요청해 두면 다른 인터럽트가 끝난 뒤에 도는 Cortex-M의 예외이고([2-05](/blog/embedded/rtos/practical-internals/part2-05-cortex-m-context)), trap은 RISC-V에서 예외와 인터럽트를 함께 이르는 말입니다([2-07](/blog/embedded/rtos/practical-internals/part2-07-riscv-context)). `BASEPRI`는 정한 우선순위 이하의 인터럽트를 막는 레지스터, `mstatus`의 bit 3은 인터럽트 전체를 허용하는 bit입니다.

여기에 `StackType_t`나 `TickType_t` 같은 타입과 stack 정렬을 `portmacro.h`에 적습니다. 빌드하려면 `vPortEndScheduler()`와 `portTASK_FUNCTION()`, `portTASK_FUNCTION_PROTO()`도 있어야 합니다.

모양만 있는 빈 틀이 [`portable/template/`](https://github.com/FreeRTOS/FreeRTOS-Kernel/tree/V11.2.0/portable/template)에 있는데, 값까지 그대로 쓰면 안 됩니다. `StackType_t`가 `uint8_t`이고 정렬이 4입니다. 가장 높은 우선순위를 찾는 `portGET_HIGHEST_PRIORITY()`는 [언제나 0을 답합니다](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/template/portmacro.h#L49-L71). 이 매크로를 아래 포트에 넣었더니 우선순위 0인 idle task만 뽑혀 첫 task가 한 줄도 돌지 않았습니다. 처음에는 `configUSE_PORT_OPTIMISED_TASK_SELECTION`을 0으로 두고 커널의 C 코드에 맡깁니다.

## PC에서 새 포트를 만듭니다

보드 없이 이 네 가지를 모두 만들어 볼 수 있습니다. 대상은 **AArch64(64비트 Arm) PC의 프로그램 하나**입니다. task마다 stack을 따로 두고, 인터럽트 대신 `SIGALRM` 신호를 씁니다. FreeRTOS에 있는 POSIX 포트는 task마다 thread를 만들지만, 여기서는 레지스터를 직접 바꿉니다. 칩에서 하는 일과 같습니다.

### 1. 전환 — 무엇을 저장할지는 ABI가 정합니다

C 함수를 부르면 어떤 레지스터는 그대로 남아야 하고 어떤 것은 바뀌어도 됩니다. 이 약속이 ABI(Application Binary Interface)입니다. AArch64에서는 `x19`~`x29`와 `d8`~`d15`가 남아야 하는 쪽입니다. 전환도 함수 하나로 만들면 이것들과 돌아갈 주소인 `x30`, 모두 20개만 저장하면 됩니다. 나머지는 부른 쪽이 이미 버렸거나 stack에 옮겨 두었습니다.

`switch_stack()`은 20개를 지금 stack에 넣고, `sp`를 새 task의 것으로 바꾸고, 같은 순서로 꺼낸 뒤 `ret`으로 끝납니다. 전체 어셈블리는 [아래](#직접-돌려-보기)에 있습니다.

인터럽트에서 바뀔 때는 나머지 레지스터도 살려야 합니다. 여기서는 신호를 처리할 때 운영체제가 모두 저장합니다. Cortex-M에서는 하드웨어가 여덟 개를 저장하고, task가 FPU를 썼다면 `S0`~`S15`와 `FPSCR`의 자리도 잡습니다.

### 2. 첫 stack — 방금 저장된 것처럼 꾸밉니다

새 task는 한 번도 돈 적이 없으니 꺼낼 것이 없습니다. 그래서 `switch_stack()`이 방금 저장한 것과 **똑같은 모양**을 미리 만듭니다.

```c
StackType_t *pxPortInitialiseStack(StackType_t *top, TaskFunction_t code, void *arg)
{
    top -= 20;                            /* 160 bytes, as saved above */
    top[0] = (StackType_t)code;           /* x19 */
    top[1] = (StackType_t)arg;            /* x20 */
    top[10] = 0;                          /* x29 */
    top[11] = (StackType_t)task_entry;    /* x30: ret goes here */
    return top;
}
```

![새 task의 stack. 낮은 주소부터 x19에 task 함수, x20에 인자, x21에서 x29, x30에 task_entry, d8에서 d15가 놓인다. switch_stack이 모두 꺼내고 ret하면 task_entry로 가서 인터럽트를 켜고 task 함수를 부른다](/images/blog/rtos/diagrams/part5-04-first-frame.svg)

`task_entry`는 인터럽트를 켜고 인자를 `x0`에 옮긴 뒤 task 함수를 부릅니다. task 함수가 돌아오면 `abort()`로 멈춥니다. FreeRTOS의 task는 끝나면 안 되기 때문입니다.

### 3. 인터럽트 막기 — 겹쳐도 됩니다

critical section 안에서 부른 함수가 또 critical section에 들어갈 수 있습니다. 안쪽이 끝날 때 인터럽트를 켜면 바깥쪽이 뚫립니다. 그래서 횟수를 세고 0이 될 때만 켭니다.

이 포트에서는 횟수를 **task마다 따로** 두어야 합니다. `xQueueSend()`는 critical section 안에서 양보하고 여기서는 그 자리에서 전환하므로, 횟수가 1인 채 다른 task로 넘어가기 때문입니다. 전환하기 전에 자기 stack의 지역 변수에 적어 둡니다. RISC-V 포트도 [task의 stack에 함께 저장합니다](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/RISC-V/portContext.h#L102).

```c
static void switch_task(void)
{
    unsigned mine = nesting;
    StackType_t **old = pxCurrentTCB;
    vTaskSwitchContext();
    if (pxCurrentTCB != old) {
        nesting = 0;                      /* a new task starts with none */
        switch_stack(old, *pxCurrentTCB);
    }
    nesting = mine;                       /* back in this task */
}
```

`vTaskSwitchContext()`는 커널의 함수이고 `pxCurrentTCB`를 다음 task로 바꿉니다. TCB의 첫 칸이 저장된 stack 위치라서 `old`에 바로 쓸 수 있습니다([5-01](/blog/embedded/rtos/practical-internals/part5-01-freertos-source)).

Cortex-M4F 포트에는 [전역 변수 하나](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM4F/port.c#L161)뿐입니다. critical section 안에서 양보해도 PendSV는 구간을 나와 인터럽트가 열린 뒤에 돌고, 그때 횟수는 늘 0입니다. 옮기려는 칩에서 전환이 언제 일어나는지를 먼저 보고 정합니다.

### 4. tick — 판단은 커널이 합니다

타이머가 울리면 `xTaskIncrementTick()`을 부릅니다. 깨울 task가 있는지, 바꿔야 하는지는 커널이 정합니다. 포트는 **반환값이 참이면 전환**하기만 하면 됩니다.

```c
if (xTaskIncrementTick() != pdFALSE) switch_task();
```

`port.c`는 빈 줄을 빼고 120줄입니다. 이것과 짧은 `portmacro.h`로 고치지 않은 `tasks.c`와 `queue.c`가 돕니다.

## 한 군데씩 망가뜨려 봅니다

시험은 일곱 가지이고, 앞의 것이 되어야 뒤의 것을 볼 수 있는 순서로 놓았습니다.

```text
$ sh build.sh
1 first task runs                      ok
2 higher task ran before send ended    ok
3 delay of 20 ticks ends               ok
4 tick wakes this task over busy ones  ok
5 FP registers survive                 ok
6 nested critical section holds        ok
7 interrupts open in a woken task      ok
```

이제 `port.c`를 한 군데씩 바꿔 같은 시험을 돌립니다. 4초 안에 끝나지 않으면 멈춘 것으로 봅니다.

| 바꾼 곳 | 마지막으로 통과한 시험 | 그다음 |
|---|---|---|
| 돌아갈 주소를 다른 칸에 넣음 | 없음 | 잘못된 주소로 죽음 |
| 첫 stack을 8바이트 어긋나게 둠 | 없음 | 정렬 오류로 죽음 |
| `vPortYield()`가 아무것도 안 함 | 없음 | 멈춤 |
| 타이머를 켜지 않음 | 2 | 멈춤 |
| 새 task가 인터럽트를 켜지 않고 시작함 | 2 | 멈춤 |
| tick의 반환값을 무시함 | 2 | 멈춤 |
| `d8`~`d15`를 되돌리지 않음 | 7. 단 **5만 FAIL** | 끝까지 돎 |
| critical section 횟수를 세지 않음 | 7. 단 **6만 FAIL** | 끝까지 돎 |
| 횟수를 task마다 두지 않음 | 6. **7이 FAIL** | 끝까지 돎 |

위 세 줄은 바로 드러납니다. 가운데 세 줄은 증상이 같으므로 두 가지를 더 봅니다. tick handler에 breakpoint를 걸어 **불리는지**, 불린다면 `xTickCount`가 **느는데도 바뀌지 않는지**입니다. 늘기만 하면 반환값이고, 불리지 않으면 타이머나 인터럽트 허용입니다.

아래 세 줄이 위험합니다. 시스템은 멀쩡해 보이고 계산 결과가 가끔 틀리거나 인터럽트가 늦어질 뿐입니다. 마지막 줄은 앞의 여섯 시험만으로는 보이지 않습니다. 7번은 보내기 도중에 깨어난 task가 critical section을 한 번 드나든 뒤에도 인터럽트가 열려 있는지 봅니다.

5번 시험도 쉽게 놓칩니다. task가 `taskYIELD()`를 부르지 않게 바꿨더니 `d8`~`d15`를 되돌리지 않는데도 **ok**가 나왔습니다. tick으로만 바뀌면 운영체제가 모든 레지스터를 되돌려 주기 때문입니다. 그래서 스스로 양보하는 길과 tick으로 빼앗기는 길을 **둘 다** 지나게 해야 합니다. task마다 다른 값을 쓰는 것도 중요합니다. 값이 같으면 서로 바뀌어도 모릅니다.

**컴파일러의 최적화도 결과를 바꿉니다.** `-O0`으로 빌드하자 `d8`~`d15`를 되돌리지 않는 포트가 일곱 시험을 모두 통과했습니다. `-O1`, `-O2`, `-Os`에서는 5번이 틀렸습니다. 최적화를 끄면 계산 중인 값이 stack에 있어서 레지스터가 망가져도 드러나지 않습니다. 시험은 제품과 같은 옵션으로 돌립니다.

이 순서는 칩에서도 그대로 씁니다. 다만 Cortex-M에서는 양보와 tick이 모두 PendSV로 전환하므로 길이 하나입니다.

1. 첫 task가 첫 줄을 실행하는지 봅니다. 출력이 없어도 되게 LED나 GPIO로 봅니다.
2. tick 없이 양보만으로 두 task가 번갈아 도는지 봅니다.
3. tick을 켜고 `vTaskDelay()`가 끝나는지, 시간이 맞는지 봅니다.
4. 바쁜 task를 두고 높은 task가 깨어나는지 봅니다.
5. 모든 레지스터에 task마다 다른 값을 넣고, 양보와 tick을 섞어 오래 돌립니다. FPU를 쓰면 FPU도 넣습니다.
6. 겹친 critical section, 깨어난 직후의 인터럽트 상태, 인터럽트에서 보내는 큐를 시험합니다.

## Cortex-M 보드에서 걸리는 곳

커널 포트가 이미 있다면 틀리는 곳은 보드 쪽입니다. 이 시리즈의 예제를 QEMU `mps2-an385`와 `mps2-an386`에 올리면서도 vector table, startup, linker script, `FreeRTOSConfig.h`를 직접 썼습니다.

**handler 이름.** 칩 회사의 startup은 `SVC_Handler`처럼 자기 이름을 vector table에 넣습니다. 그 함수에서 포트의 함수로 건너뛰게 만들었더니 시작하자마자 멈췄습니다.

```text
ASSERT FAIL pxVectorTable[ portVECTOR_INDEX_SVC ] == vPortSVCHandler at ../src/freertos-V11.2.0/portable/GCC/ARM_CM4F/port.c:342
```

이 검사는 vector table의 **주소가 정확히 같은지**만 봅니다. startup 파일을 고치지 않고 맞추려면 `FreeRTOSConfig.h`에서 포트의 함수 이름을 바꿉니다. 그러면 포트가 `SVC_Handler`라는 이름으로 컴파일되어 table에 바로 들어가고 검사도 통과합니다.

```c
#define vPortSVCHandler      SVC_Handler
#define xPortPendSVHandler   PendSV_Handler
#define xPortSysTickHandler  SysTick_Handler
```

칩 회사의 코드에 같은 이름의 함수가 이미 있으면 중복 정의 오류가 나므로 그쪽을 지웁니다. table을 직접 쓴다면 포트의 이름을 그대로 넣습니다. 꼭 거쳐 가야 한다면 `configCHECK_HANDLER_INSTALLATION`을 0으로 둡니다([소스의 설명](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM4F/port.c#L310-L343)). SysTick은 검사하지 않으므로 빠뜨리면 시험 3이 끝나지 않습니다.

**우선순위 bit 수.** `configPRIO_BITS`는 칩이 구현한 bit 수이고, `configMAX_SYSCALL_INTERRUPT_PRIORITY`는 그 위쪽 bit에 맞춰 적습니다. MPS2 보드의 CMSIS 헤더는 3 bit로 정하므로 `2 << 5`로 두었습니다. QEMU의 `mps2-an386`은 [8 bit를 모두 구현해서](https://github.com/qemu/qemu/blob/v11.1.3/hw/intc/armv7m_nvic.c#L2736-L2741) 이 값을 잘못 밀어도 대부분 그냥 지나갑니다. 칩에서는 구현되지 않은 bit가 켜져 있으면 같은 함수의 다음 검사에 걸립니다. 그러나 4 bit 칩에 `2 << 5`를 적는 것처럼 bit 수를 적게 잡은 실수는 걸리지 않고 경계만 달라집니다. 헤더의 `__NVIC_PRIO_BITS`와 맞춰 봅니다([2-05](/blog/embedded/rtos/practical-internals/part2-05-cortex-m-context#basepri에는-밀어-넣은-값을-씁니다)).

**startup.** `.data`를 복사하지 않거나 `.bss`를 지우지 않으면 커널의 전역 변수가 쓰레기 값에서 시작합니다. 커널을 부르기 전에 초깃값이 있는 전역 변수 하나와 없는 하나를 읽어 확인합니다. linker script에는 칩의 flash와 RAM 주소를 적습니다. `mps2` 보드에서는 0x0과 0x20000000이고, table의 첫 칸은 RAM의 끝입니다.

**시작하기 전의 지연.** 첫 커널 객체를 만들면 스케줄러를 시작할 때까지 `BASEPRI`가 올라간 채로 남습니다. 횟수의 [초깃값이 0이 아니라서](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM4F/port.c#L161) critical section을 나와도 0이 되지 않기 때문입니다. 그 뒤에 `BASEPRI`에 막히는 tick 인터럽트로 시간을 세는 함수를 부르면 끝나지 않습니다. 그런 초기화는 task나 큐를 만들기 전에 마칩니다.

**main()의 stack.** 스케줄러를 시작할 때 포트는 VTOR(Vector Table Offset Register)가 가리키는 table의 첫 칸을 읽어 [MSP를 처음으로 되돌립니다](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM4F/port.c#L284-L288). `main()`의 지역 변수는 덮이므로 task에 넘기지 않습니다. bootloader가 있다면 VTOR가 내 table을 가리키는지도 봅니다.

**FPU와 포트의 짝.** `ARM_CM3` 포트를 FPU 옵션으로 컴파일해도 오류나 경고가 나오지 않습니다. 그런데 `S16`~`S31`을 저장하는 코드가 없어서 5번 시험과 같은 문제가 생깁니다. FPU를 쓰면 `ARM_CM4F`를 고릅니다.

**tick의 우선순위.** Cortex-M4F의 tick handler는 자기가 가장 낮은 우선순위라고 믿고 [이전 상태를 저장하지 않습니다](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM4F/port.c#L560-L583). 다른 타이머로 tick을 만든다면 그 인터럽트도 가장 낮게 둡니다.

### 첫 stack을 실제 함수와 견줍니다

새 포트를 쓰거나 기존 포트를 고칠 때, 첫 stack은 실행하기 전에 확인할 수 있습니다. 기대하는 모양을 따로 적고 실제 함수의 결과와 비교합니다. Cortex-M4F의 모양입니다.

```c title="m4-frame-fixture.c"
#include <stdint.h>
/* Same layout as the real function, for comparison only; not a port. */
void make_m4_basic_fixture(uint32_t storage[18], uint32_t pc,
                           uint32_t argument, uint32_t task_return)
{
    for (unsigned i = 0; i < 18; ++i) storage[i] = 0;
    storage[8] = UINT32_C(0xfffffffd); /* EXC_RETURN */
    storage[9] = argument;           /* R0 */
    storage[14] = task_return;       /* task LR */
    storage[15] = pc & UINT32_C(0xfffffffe);
    storage[16] = UINT32_C(0x01000000); /* xPSR Thumb state */
}
```

`mps2-an386`에서 `0xa5a5a5a5`로 채운 배열에 진짜 `pxPortInitialiseStack()`을 불러 비교했습니다. 인자는 `0x1234`입니다.

```text
pxPortInitialiseStack: top=0x20000100 returned sp=0x200000bc (17 words below top)
  sp[ 7]=0xa5a5a5a5
  sp[ 8]=0xfffffffd
  sp[ 9]=0x00001234
  sp[13]=0xa5a5a5a5
  sp[14]=0x00003fe1
  sp[15]=0x00000784
  sp[16]=0x01000000
  sp[17]=0xa5a5a5a5
fixture vs real on initialised slots (8 EXC_RETURN, 9 R0, 14 LR, 15 PC, 16 xPSR): match
```

값을 넣는 다섯 칸이 같습니다. `sp[8]`의 `0xfffffffd`는 예외에서 어디로 돌아갈지 정하는 EXC_RETURN 값입니다. `sp[14]`는 task 함수가 끝났을 때 갈 곳으로, 여기서 멈추는 함수 `prvTaskExitError()`의 주소입니다. 맨 아래 bit가 1인 것은 Thumb 상태라는 표시입니다. `sp[15]`는 task 함수의 주소에서 맨 아래 bit를 지운 값, `sp[16]`은 Thumb 상태를 켠 xPSR입니다. 나머지 `0xa5a5a5a5`는 포트가 건드리지 않은 칸입니다. Cortex-M3 포트에는 `sp[8]`이 없으므로 **두 포트의 첫 stack을 바꿔 쓰면 안 됩니다.**

## 그다음에 채울 것

일곱 시험을 통과하면 한 코어에서 커널이 돕니다. 필요할 때 더합니다.

- **인터럽트에서 부르는 API**: 이전 상태를 돌려받아 되돌리는 `portSET_INTERRUPT_MASK_FROM_ISR()`과 `portYIELD_FROM_ISR()`이 필요합니다. 위의 작은 포트에는 없습니다.
- **빠른 task 선택**: 가장 높은 bit를 찾는 명령이 있으면 연결하고 `configUSE_PORT_OPTIMISED_TASK_SELECTION`을 1로 바꿉니다([2-01](/blog/embedded/rtos/practical-internals/part2-01-ready-list)). 없어도 돕니다.
- **tickless**: `vPortSuppressTicksAndSleep()`을 만듭니다([2-09](/blog/embedded/rtos/practical-internals/part2-09-tickless)).
- **Cortex-A**: SysTick도 PendSV도 없습니다. interrupt controller(GIC)의 주소와 tick 타이머를 설정하는 함수를 [따로 알려 줘야 합니다](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CA9/port.c).
- **여러 코어**: 코어 번호, 다른 코어에 전환을 요청하는 방법, lock 두 개가 더 필요합니다([4-07](/blog/embedded/rtos/practical-internals/part4-07-smp-rtos)).

## 자주 하는 실수

> ⚠️ 가까운 포트를 복사하고 저장하는 레지스터를 그대로 둠

FPU나 확장 레지스터가 다르면 시험 5만 틀립니다. 칩의 ABI 문서에서 남아야 하는 레지스터를 하나씩 대조합니다.

> ⚠️ task 함수의 주소만 넣고 돌아갈 곳을 비워 둠

task 함수가 실수로 끝나면 엉뚱한 주소로 갑니다. 멈추는 함수의 주소를 넣어 두면 바로 드러납니다.

> ⚠️ 시험이 통과했으니 레지스터를 모두 저장했다고 봄

위의 `-O0`처럼 컴파일러가 그 레지스터에 값을 두지 않았을 수 있습니다. 제품과 같은 옵션으로 빌드하고, 일부러 저장을 하나 빼고 시험이 **실패하는지** 확인합니다.

## 정리

- 코어의 포트가 이미 있으면 커널은 건드리지 않고 보드 쪽 파일만 씁니다.
- 새 포트는 첫 stack, 전환, tick, 인터럽트 막기의 네 가지입니다. 첫 stack은 전환이 꺼낼 모양과 같아야 합니다.
- 첫 task에서 죽으면 첫 stack, delay에서 멈추면 tick, 값만 틀리면 레지스터와 critical section을 봅니다.
- 시험을 믿으려면 포트를 일부러 망가뜨려 시험이 잡는지 봅니다.

다음 편은 [5-05 RTOS 선택 가이드](/blog/embedded/rtos/practical-internals/part5-05-selection-guide)입니다. 탈락 조건부터 확인해 RTOS 후보를 좁힙니다.

## 직접 돌려 보기

AArch64 PC(Apple Silicon이나 64비트 Arm Linux)가 필요합니다. 커널 소스를 `k`라는 이름으로 같은 폴더에 두고, 아래 여섯 파일을 저장한 뒤 `sh build.sh`와 `sh break.sh`를 실행합니다.

```bash title="build.sh"
cc -std=gnu11 -O2 -Wall -Wextra -I. -Ik/include test.c "${1:-port.c}" \
   k/tasks.c k/queue.c k/list.c k/portable/MemMang/heap_3.c -o porttest && ./porttest
```

<details>
<summary>port.c와 portmacro.h</summary>

```c title="port.c"
#include <errno.h>
#include <signal.h>
#include <stdlib.h>
#include <sys/time.h>
#include "FreeRTOS.h"
#include "task.h"

/* The first field of a TCB is its saved stack pointer. */
extern StackType_t **volatile pxCurrentTCB;
static unsigned nesting;                  /* of the running task */

/* 1. Context switch: push what the C ABI wants kept, swap sp, pop. */
void switch_stack(StackType_t **save_sp, StackType_t *new_sp);
void task_entry(void);
#define STR2(x) #x
#define STR(x)  STR2(x)
#define SYM(x)  STR(__USER_LABEL_PREFIX__) #x
__asm__(
    ".text\n .p2align 2\n"
    ".globl " SYM(switch_stack) "\n"
    SYM(switch_stack) ":\n"
    "  stp x19, x20, [sp, #-160]!\n"
    "  stp x21, x22, [sp, #16]\n"
    "  stp x23, x24, [sp, #32]\n"
    "  stp x25, x26, [sp, #48]\n"
    "  stp x27, x28, [sp, #64]\n"
    "  stp x29, x30, [sp, #80]\n"
    "  stp d8,  d9,  [sp, #96]\n"
    "  stp d10, d11, [sp, #112]\n"
    "  stp d12, d13, [sp, #128]\n"
    "  stp d14, d15, [sp, #144]\n"
    "  mov x9, sp\n"
    "  str x9, [x0]\n"
    "  mov sp, x1\n"
    "  ldp x21, x22, [sp, #16]\n"
    "  ldp x23, x24, [sp, #32]\n"
    "  ldp x25, x26, [sp, #48]\n"
    "  ldp x27, x28, [sp, #64]\n"
    "  ldp x29, x30, [sp, #80]\n"
    "  ldp d8,  d9,  [sp, #96]\n"
    "  ldp d10, d11, [sp, #112]\n"
    "  ldp d12, d13, [sp, #128]\n"
    "  ldp d14, d15, [sp, #144]\n"
    "  ldp x19, x20, [sp], #160\n"
    "  ret\n"                             /* to x30 */
    ".globl " SYM(task_entry) "\n"
    SYM(task_entry) ":\n"                 /* x19: function, x20: argument */
    "  bl " SYM(vPortEnableInterrupts) "\n"
    "  mov x0, x20\n"
    "  blr x19\n"
    "  bl " SYM(abort) "\n"               /* a task must not return */
);

/* 2. A new task looks as if switch_stack() had just saved it. */
StackType_t *pxPortInitialiseStack(StackType_t *top, TaskFunction_t code, void *arg)
{
    top -= 20;                            /* 160 bytes, as saved above */
    top[0] = (StackType_t)code;           /* x19 */
    top[1] = (StackType_t)arg;            /* x20 */
    top[10] = 0;                          /* x29 */
    top[11] = (StackType_t)task_entry;    /* x30: ret goes here */
    return top;
}

/* 3. "Interrupts" are the SIGALRM signal. */
static void mask(int how)
{
    sigset_t s;
    sigemptyset(&s);
    sigaddset(&s, SIGALRM);
    sigprocmask(how, &s, NULL);
}
void vPortDisableInterrupts(void) { mask(SIG_BLOCK); }
void vPortEnableInterrupts(void)  { mask(SIG_UNBLOCK); }
void vPortEnterCritical(void)
{
    vPortDisableInterrupts();
    nesting++;
}
void vPortExitCritical(void)
{
    configASSERT(nesting);
    if (--nesting == 0) vPortEnableInterrupts();
}

/* 4. Pick the next task and switch to it. Interrupts are off here. */
static void switch_task(void)
{
    unsigned mine = nesting;
    StackType_t **old = pxCurrentTCB;
    vTaskSwitchContext();
    if (pxCurrentTCB != old) {
        nesting = 0;                      /* a new task starts with none */
        switch_stack(old, *pxCurrentTCB);
    }
    nesting = mine;                       /* back in this task */
}
void vPortYield(void)
{
    vPortDisableInterrupts();
    switch_task();
    if (nesting == 0) vPortEnableInterrupts();
}

/* 5. Tick: the kernel decides, the port switches. */
static void tick(int sig)
{
    int e = errno;
    (void)sig;
    if (xTaskIncrementTick() != pdFALSE) switch_task();
    errno = e;
}

/* 6. Start. */
BaseType_t xPortStartScheduler(void)
{
    static StackType_t *main_sp;
    struct sigaction a = { .sa_handler = tick, .sa_flags = SA_RESTART };
    struct itimerval t = { { 0, 1000000 / configTICK_RATE_HZ },
                           { 0, 1000000 / configTICK_RATE_HZ } };
    sigemptyset(&a.sa_mask);
    sigaction(SIGALRM, &a, NULL);
    setitimer(ITIMER_REAL, &t, NULL);
    switch_stack(&main_sp, *pxCurrentTCB);
    return pdFALSE;
}
void vPortEndScheduler(void) { }
```

```c title="portmacro.h"
#ifndef PORTMACRO_H
#define PORTMACRO_H
#include <stdint.h>

typedef uint64_t StackType_t;
typedef long BaseType_t;
typedef unsigned long UBaseType_t;
typedef uint64_t TickType_t;
#define portMAX_DELAY          ((TickType_t)-1)
#define portPOINTER_SIZE_TYPE  uintptr_t
#define portTICK_PERIOD_MS     ((TickType_t)1000 / configTICK_RATE_HZ)

#define portSTACK_GROWTH       (-1)
#define portBYTE_ALIGNMENT     16         /* AArch64 requires it for sp */

extern void vPortYield(void);
extern void vPortEnterCritical(void);
extern void vPortExitCritical(void);
extern void vPortDisableInterrupts(void);
extern void vPortEnableInterrupts(void);
#define portYIELD()               vPortYield()
#define portENTER_CRITICAL()      vPortEnterCritical()
#define portEXIT_CRITICAL()       vPortExitCritical()
#define portDISABLE_INTERRUPTS()  vPortDisableInterrupts()
#define portENABLE_INTERRUPTS()   vPortEnableInterrupts()

#define portTASK_FUNCTION_PROTO(f, p)  void f(void *p)
#define portTASK_FUNCTION(f, p)        void f(void *p)
#endif
```

</details>

<details>
<summary>FreeRTOSConfig.h, test.c, break.sh</summary>

```c title="FreeRTOSConfig.h"
#include <stdio.h>
#include <stdlib.h>
#define configUSE_PREEMPTION           1
#define configUSE_IDLE_HOOK            0
#define configUSE_TICK_HOOK            0
#define configTICK_RATE_HZ             100
#define configMAX_PRIORITIES           5
#define configMINIMAL_STACK_SIZE       8192     /* 64 KB: signals use it too */
#define configMAX_TASK_NAME_LEN        8
#define configTICK_TYPE_WIDTH_IN_BITS  TICK_TYPE_WIDTH_64_BITS
#define configSUPPORT_STATIC_ALLOCATION 0
#define configTOTAL_HEAP_SIZE          0        /* heap_3 uses malloc */
#define configASSERT(x) \
    do { if (!(x)) { printf("ASSERT %s:%d %s\n", __FILE__, __LINE__, #x); abort(); } } while (0)
#define INCLUDE_vTaskDelay             1
#define INCLUDE_vTaskSuspend           1
```

```c title="test.c"
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <time.h>
#include "FreeRTOS.h"
#include "task.h"
#include "queue.h"
#define WORDS configMINIMAL_STACK_SIZE

static QueueHandle_t q;
static volatile unsigned bad_fp, in_critical, broken, closed;

static int interrupts_open(void)
{
    sigset_t s;
    sigprocmask(SIG_BLOCK, NULL, &s);     /* only reads the mask */
    return !sigismember(&s, SIGALRM);
}
static void say(const char *name, int ok)
{
    taskENTER_CRITICAL();
    printf("%-38s %s\n", name, ok ? "ok" : "FAIL");
    fflush(stdout);
    taskEXIT_CRITICAL();
}
static void answer(void *arg)             /* priority 3 */
{
    int v;
    (void)arg;
    for (;;) {
        xQueueReceive(q, &v, portMAX_DELAY);     /* woken inside a send */
        taskENTER_CRITICAL();
        taskEXIT_CRITICAL();
        if (!interrupts_open()) closed++;
        xQueueSend((QueueHandle_t)arg, &v, 0);
    }
}
static void fp(void *arg)                 /* priority 1, two of them */
{
    double seed = *(double *)arg;
    for (;;) {
        double a = seed;
        for (int i = 0; i < 100000; i++) {
            a = a * 0.5 + seed * 0.5;     /* the tick may switch here */
            if (i % 1000 == 0) taskYIELD();
        }
        if (a != *(double *)arg) bad_fp++;
        taskENTER_CRITICAL();
        if (in_critical) broken++;
        in_critical = 1;
        taskENTER_CRITICAL();
        taskEXIT_CRITICAL();              /* must stay closed */
        for (volatile int i = 0; i < 3000000; i++) {}
        in_critical = 0;
        taskEXIT_CRITICAL();
    }
}
static double now(void)
{
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return t.tv_sec + t.tv_nsec / 1e9;
}
static void check(void *arg)              /* priority 2 */
{
    static double x = 1.0, y = 3.0;
    int v = 42, r = 0;
    say("1 first task runs", 1);
    QueueHandle_t back = arg;
    xQueueSend(q, &v, 0);
    say("2 higher task ran before send ended", xQueueReceive(back, &r, 0) && r == 42);
    double t = now();
    vTaskDelay(20);
    t = now() - t;
    say("3 delay of 20 ticks ends", t > 0.18);
    xTaskCreate(fp, "fp1", WORDS, &x, 1, NULL);
    xTaskCreate(fp, "fp2", WORDS, &y, 1, NULL);
    vTaskDelay(100);
    say("4 tick wakes this task over busy ones", 1);
    say("5 FP registers survive", bad_fp == 0);
    say("6 nested critical section holds", broken == 0);
    xQueueSend(q, &v, 0);
    say("7 interrupts open in a woken task", closed == 0 && interrupts_open());
    exit(0);
}
int main(void)
{
    QueueHandle_t back = xQueueCreate(1, sizeof(int));
    q = xQueueCreate(1, sizeof(int));
    xTaskCreate(answer, "answer", WORDS, back, 3, NULL);
    xTaskCreate(check, "check", WORDS, back, 2, NULL);
    vTaskStartScheduler();
    printf("scheduler returned\n");
}
```

```bash title="break.sh"
# break one part of port.c at a time and run the same test for 4 s
# OPT=-O0 sh break.sh builds without optimisation
try() {
  echo "-- $1"
  sed "$2" port.c > broken.c
  cmp -s port.c broken.c && { echo "sed changed nothing"; return; }
  cc -std=gnu11 ${OPT:--O2} -w -I. -Ik/include test.c broken.c k/tasks.c k/queue.c \
     k/list.c k/portable/MemMang/heap_3.c -o broken || return
  ./broken & pid=$!
  ( sleep 4; kill -9 $pid ) 2>/dev/null & guard=$!
  wait $pid 2>/dev/null; echo "exit $?"
  kill $guard 2>/dev/null; wait $guard 2>/dev/null
}
try "return address in the wrong slot"   's/top\[11\] = /top[10] = /'
try "stack 8 bytes off"                  's/top -= 20;/top -= 19;/'
try "yield does nothing"                 '/^void vPortYield/,/^}/s/switch_task();//'
try "no timer"                           '/setitimer/d'
try "first task keeps interrupts off"    '/  bl " SYM(vPortEnableInterrupts)/d'
try "tick ignores the return value"      's/!= pdFALSE) switch_task();/!= pdFALSE) {}/'
try "FP registers not restored"          '/ldp d/d'
try "critical section does not nest"     's/if (--nesting == 0)/--nesting;/'
try "critical count not kept per task"   '/nesting = 0; /d; /nesting = mine; /d'
```

</details>

`break.sh`의 `exit 138`과 `139`는 잘못된 메모리 접근으로 죽은 것이고, `137`은 4초 뒤 script가 끝낸 것입니다. `OPT=-O0 sh break.sh`로 최적화를 끈 결과를 봅니다. macOS 27.2.1, Apple clang 21.0.0에서 실행했고 Linux에서는 돌려 보지 않았습니다. 원리를 보기 위한 포트이므로 제품에는 [POSIX 포트](https://github.com/FreeRTOS/FreeRTOS-Kernel/tree/V11.2.0/portable/ThirdParty/GCC/Posix)를 씁니다.

Cortex-M4F의 결과는 arm-none-eabi-gcc 16.2.0과 QEMU 11.1.3에서 얻었습니다. FPU 옵션을 준 `ARM_CM3`와 이름을 바꾼 handler는 컴파일해 결과를 확인했고 보드에서 돌리지 않았습니다. 시작하기 전의 지연과 MSP, RISC-V, Cortex-A는 소스만 읽었습니다.

## 근거 자료

- FreeRTOS V11.2.0 [`portable/template`](https://github.com/FreeRTOS/FreeRTOS-Kernel/tree/V11.2.0/portable/template), [`ARM_CM4F/port.c`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM4F/port.c), [`RISC-V/portASM.S`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/RISC-V/portASM.S), [`RISC-V/portmacro.h`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/RISC-V/portmacro.h#L94-L122)
- [Procedure Call Standard for the Arm 64-bit Architecture](https://github.com/ARM-software/abi-aa/blob/main/aapcs64/aapcs64.rst): 함수 호출 뒤에도 남아야 하는 레지스터, stack 정렬
- [Zephyr 3.7.0](https://github.com/zephyrproject-rtos/zephyr/tree/v3.7.0) `arch/`, `soc/`, `boards/`

## 관련 항목

- [2-05: Cortex-M Context Switch](/blog/embedded/rtos/practical-internals/part2-05-cortex-m-context) — PendSV가 저장하는 것과 하드웨어가 저장하는 것
- [2-07: RISC-V Context Switch](/blog/embedded/rtos/practical-internals/part2-07-riscv-context) — trap 하나로 전환과 tick을 처리하는 방법
- [3-01: Critical Section](/blog/embedded/rtos/practical-internals/part3-01-critical-section) — 인터럽트를 어디까지 막을지
- [5-01: FreeRTOS 소스 분석](/blog/embedded/rtos/practical-internals/part5-01-freertos-source) — 커널이 포트를 부르는 자리 찾기
