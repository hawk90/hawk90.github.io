---
title: "Stack Overflow 탐지 — Canary·MPU·Watermark 3중 방어"
slug: "embedded/rtos/practical-internals/part4-06-stack-overflow"
date: 2026-05-07T09:38:00
description: "FreeRTOS 스택 검사를 켰는데 hook은 조용하고 HardFault만 납니다. 커널의 검사 코드로 어떤 넘침을 놓치는지 확인하고, 범인 task를 찾아 스택 크기를 정한 뒤 MPU guard와 컴파일러 검사로 빈틈을 메웁니다."
series: "Practical RTOS Internals"
seriesOrder: 38
tags: [stack-overflow, canary, mpu, watermark]
topics: ["embedded", "embedded/rtos"]
---

## 한 줄 요약

> **FreeRTOS의 스택 검사가 조용하다고 스택이 넘치지 않은 것은 아닙니다.** 이 검사는 task를 바꿀 때 스택 끝의 네 word만 봅니다. 큰 배열을 잡고 조금만 쓰면 그 네 word를 건너뛴 채 이웃 메모리를 덮습니다.

## 어떤 문제를 푸는가

수신 task를 스택 128 word로 만들었습니다. 며칠에 한 번 HardFault가 나는데, 멈춘 곳은 이 task와 상관없는 커널 코드입니다. 스택을 의심해 `configCHECK_FOR_STACK_OVERFLOW`를 2로 켰습니다. hook은 한 번도 불리지 않습니다. 남은 스택을 재는 `uxTaskGetStackHighWaterMark()`도 92 word가 남았다고 합니다. 그러면 스택은 범인이 아닐까요?

범인일 수 있습니다. 이 글은 두 검사가 이렇게 답하면서도 스택이 넘치는 경우를 만들어 보고, 순서대로 **범인 찾기, 크기 정하기, 다음에는 그 자리에서 멈추게 하기**로 갑니다. FreeRTOS V11.2.0과 Cortex-M3를 기준으로 합니다.

먼저 낱말 하나를 정해 둡니다. Cortex-M의 스택은 높은 주소에서 시작해 함수를 부를수록 낮은 주소로 내려갑니다. 스택의 가장 낮은 주소가 끝이고, FreeRTOS는 이곳을 `pxStack`이라고 부릅니다. SP(스택 포인터)가 끝보다 아래로 내려가면 넘친 것입니다. MPU 같은 보호 장치가 없으면 CPU는 그 사실을 모르고 계속 씁니다.

![같은 깊이로 넘친 스택 두 개. 왼쪽은 넘친 만큼 다 써서 끝의 네 word와 이웃 메모리가 모두 덮였다. 오른쪽은 큰 배열을 잡고 조금만 써서 끝의 네 word는 그대로인데 그 아래 이웃 메모리는 덮였다](/images/blog/rtos/diagrams/part4-06-stack-layout.svg)

끝 아래에는 대개 다른 task가 있습니다. `xTaskCreate()`는 스택을 먼저, TCB(Task Control Block, task의 상태를 적은 구조체)를 나중에 할당합니다(`tasks.c:1651-1653`). heap에서 차례로 task를 만들었다면 이 task의 바로 아래는 **앞서 만든 task의 TCB**인 경우가 많습니다. 그래서 넘친 task는 멀쩡하고 다른 task가 죽습니다.

## Canary 패턴 — FreeRTOS Method 2

`FreeRTOSConfig.h`의 설정값 하나로 검사 방법을 고릅니다.

```c
#define configCHECK_FOR_STACK_OVERFLOW 2
```

| 값 | 보는 것 |
|---|---|
| 1 | 저장한 SP가 `pxStack` 이하인가 |
| 2 | 위의 것에 더해, 끝의 네 word가 모두 `0xa5a5a5a5`인가 |

task를 만들 때 스택 전체를 `0xa5`로 채워 두므로, 끝의 네 word가 바뀌었다면 누군가 거기까지 쓴 것입니다. 이런 표시를 canary라고 합니다. 두 방법 모두 task가 CPU를 내놓을 때, 곧 `vTaskSwitchContext()` 안에서만 봅니다(`tasks.c:5153`). V11.1.0의 방법 2는 SP를 보지 않고 네 word만 보므로, 그 버전에서는 아래 4번도 놓칠 수 있습니다([Modern Recipes 6-12](/blog/embedded/modern-recipes/part6-12-rtos-debugging)).

커널의 검사 코드 `stack_macros.h`를 그대로 가져와 PC에서 돌렸습니다. 스택은 128 word짜리 배열이고, 함수가 불릴 때 SP가 내려가고 값이 쓰이는 것은 흉내 냈습니다. 코드는 [글 끝](#직접-돌려-보기)에 있습니다.

```text
method 2                             broken   unused   check
1 fits                                    0       48   -
2 too deep, filled, returned             32        0   hook
3 too deep, half empty, returned          8       92   -
4 too deep, switched out inside          24      104   hook
5 someone else hit the last words         0        2   hook
```

`broken`은 덮인 이웃 메모리의 word 수, `unused`는 watermark가 말하는 남은 word 수입니다.

**3번이 이 글의 고장입니다.** 이웃 메모리가 여덟 word나 깨졌는데 검사는 통과하고 watermark는 92 word가 남았다고 답합니다. 함수가 큰 배열을 잡아 SP를 끝보다 아래로 내렸지만, 배열을 거의 쓰지 않아 끝의 네 word가 그대로 남았습니다. task를 바꿀 때는 그 함수가 이미 끝나 SP도 정상입니다. 두 도구 모두 **무엇이 쓰였는지**로 판단하므로, 건너뛴 자리는 보지 못합니다.

나머지도 방법 1과 견주면 뜻이 분명해집니다. 방법 1로 돌리면 4번만 잡습니다. 넘쳤다가 돌아온 2번도, 다른 코드가 끝을 덮은 5번도 놓칩니다. 방법 2가 더하는 것은 비교 네 번뿐이므로 둘 중에서는 2를 씁니다.

### 잡을 수 있는 넘침도 hook까지 못 갈 때가 있습니다

4번은 넘친 채로 task가 바뀌는 경우라 SP만 봐도 잡혀야 합니다. 그런데 QEMU 11.1.3의 Cortex-M3(`mps2-an385`)에서 512바이트 스택으로 560바이트를 쓰는 함수를 부르고 그 안에서 기다리게 하자 이렇게 되었습니다.

```text
[SCEN 3, configCHECK_FOR_STACK_OVERFLOW=2]
  call a 560-byte frame on a 512-byte stack and block inside it
HardFault CFSR=0x01000000 HFSR=0x40000000 MMFAR=0x00000000
```

이 task의 스택은 heap의 첫 자리에 있었고, 바로 아래에는 커널이 heap을 관리하는 변수가 있었습니다. 그것이 깨져 검사 차례가 오기 전에 멈췄습니다. 같은 자리에서 2번과 5번은 hook이 불렸습니다. **무엇이 깨졌는지에 따라 hook보다 HardFault가 먼저 올 수 있습니다.**

`CFSR`(Configurable Fault Status Register)은 fault의 원인을 비트로 적는 레지스터입니다. `0x01000000`은 `UNALIGNED`, 어긋난 주소에 접근했다는 뜻입니다. 스택 이야기는 어디에도 없습니다. 깨진 포인터를 나중에 쓰다가 난 fault이므로 증상일 뿐입니다. 다른 비트를 읽는 법은 [Modern Recipes 10-04](/blog/embedded/modern-recipes/part10-04-hardfault-analysis#step-2--cfsr-비트-해석)에 있습니다.

## 범인 task 찾기

멈춘 곳이 아니라 **task마다 스택 끝을** 봅니다. 죽은 task가 아니라 그보다 높은 주소에 스택이 있는 task가 범인일 수 있기 때문입니다.

1. 디버거로 멈춘 뒤 모든 task의 남은 스택을 봅니다. GDB 스크립트는 [RTOS-aware 디버깅](/blog/tools/debugging/embedded/chapter07-rtos-troubleshooting)에 있습니다. 0에 가까운 task가 있으면 끝까지 다 쓴 넘침이거나 다른 코드가 끝을 덮은 것입니다(앞의 2번과 5번).
2. 모두 넉넉하면 **깨진 자리의 바로 위**에 있는 스택을 찾습니다. 깨진 TCB나 변수의 주소를 적고, 그보다 높은 `pxStack` 가운데 가장 가까운 task가 첫 용의자입니다.
3. 그 task가 부르는 함수 가운데 큰 지역 배열이 있는지 봅니다. 다음 절의 컴파일러 경고가 이 일을 대신 합니다.
4. 용의자의 스택을 두 배로 늘려 다시 돌리고, 쓴 깊이를 봅니다. 이제 넘친 자리도 스택 안이라 watermark에 잡힙니다. 3번을 256 word로 늘려 돌리니 남은 것은 96, 곧 쓴 깊이는 160 word였습니다. **예전 크기 128을 넘었으니 확정**입니다. 고장이 사라졌다는 것만으로는 확정하지 않습니다. 메모리 배치가 바뀌어 다른 것을 덮고 있을 수 있습니다.

hook이 불렸다면 더 쉽습니다. 인자로 넘친 task의 핸들이 옵니다. 다만 hook은 task를 바꾸는 예외 안에서 불리고, 이미 메모리가 깨진 뒤입니다. 그래서 하는 일을 줄입니다.

```c title="overflow-hook.c"
#include "FreeRTOS.h"
#include "task.h"
_Noreturn extern void board_fail_stop(TaskHandle_t culprit);

void vApplicationStackOverflowHook(TaskHandle_t task, char *name)
{
    (void)name;                 /* the name lives in the TCB, which may be damaged */
    board_fail_stop(task);
}
```

`board_fail_stop()`은 보드마다 만드는 함수입니다. 출력을 안전한 상태로 두고, 핸들 값을 리셋해도 남는 RAM에 적고, 리셋합니다. 핸들은 주소이므로 map 파일이나 디버거로 어느 task인지 알 수 있습니다. 여기서 `printf()`를 부르거나 FreeRTOS 함수를 부르지 않습니다. 넘친 task를 지우고 계속 가는 것도 안 됩니다. 무엇이 깨졌는지 모르기 때문입니다.

## 스택 크기 정하기

### 컴파일러에게 가장 깊은 길을 묻습니다

3번 넘침은 실행해서는 보이지 않지만 컴파일할 때는 보입니다. 배열의 크기는 쓰든 안 쓰든 정해져 있기 때문입니다. 처음의 수신 task를 닮은 코드입니다. 평소에는 `handle_line()`까지만 가고, 오류가 났을 때만 `report_error()`를 부릅니다.

```c title="rx.c"
// A task that normally needs little stack, and an error path that needs a lot.
extern int  read_line(char *buf, int max);      // both are in other files
extern void send_line(const char *s);

__attribute__((noinline)) static void report_error(int code)
{
    char text[512];                             // usually only a few bytes are used
    text[0] = 'E';
    text[1] = (char)('0' + code);
    text[2] = 0;
    send_line(text);
}

__attribute__((noinline)) static int handle_line(void)
{
    char line[64];
    int n = read_line(line, sizeof line);
    if (n < 0) { report_error(-n); return -1; }
    return line[0];
}

void rx_task(void *arg)
{
    (void)arg;
    for (;;) handle_line();
}
```

```text
$ arm-none-eabi-gcc -mcpu=cortex-m3 -mthumb -O2 -fstack-usage -Wstack-usage=256 -c rx.c
rx.c: In function 'report_error':
rx.c:5:39: warning: stack usage is 520 bytes [-Wstack-usage=]
$ cat rx.su
rx.c:5:39:report_error	520	static
rx.c:14:38:handle_line.isra	72	static
rx.c:22:6:rx_task	8	static
```

`-Wstack-usage=256`은 한 함수가 256바이트보다 많이 쓰면 알려 줍니다. 며칠에 한 번 나던 고장이 빌드할 때 한 줄로 나옵니다. `.su` 파일에는 함수마다 쓰는 바이트가 적힙니다. 가장 깊은 길을 더하면 필요한 크기가 됩니다.

| 몫 | 바이트 |
|---|---:|
| `rx_task` + `handle_line` + `report_error` | 8 + 72 + 520 = 600 |
| task를 바꿀 때 저장하는 레지스터 16 word | 64 |
| `send_line()`과 그 안에서 부르는 함수 | 같은 방법으로 더함 |
| 합계 | **664 + `send_line()`의 몫** |

128 word, 곧 512바이트로는 처음부터 모자랐습니다. 16 word는 Cortex-M3의 값입니다. Cortex-M4F의 포트는 17 word를, FPU를 쓰는 task라면 51 word를 저장합니다([2-05](/blog/embedded/rtos/practical-internals/part2-05-cortex-m-context)). `xTaskCreate()`의 크기는 바이트가 아니라 **word 단위**이므로 4로 나눠 넣습니다. 함수 포인터와 재귀는 `.su`만으로 더할 수 없습니다. 재귀는 깊이의 상한을 정하거나 반복문으로 바꿉니다. 더하는 절차는 [4-04](/blog/embedded/rtos/practical-internals/part4-04-static-allocation#stack-size-계산---fstack-usage)에 더 있습니다.

크기를 늘리기 전에 큰 배열부터 줄입니다. 이 코드는 512바이트를 잡고 몇 바이트만 씁니다. `text`를 32바이트로 줄이고 다시 컴파일하니 `report_error`가 40바이트가 되었습니다.

`printf()`도 큰 배열을 숨기고 있을 수 있습니다. newlib-nano에서 `%f`를 찍으면 `_printf_float()`와 `_dtoa_r()` 두 함수만으로 224바이트를 씁니다(Arm GCC 14.2, Cortex-M4). 쓰는 C 라이브러리의 값은 따로 재야 합니다.

### 실행해서 확인합니다

계산이 맞는지는 watermark로 봅니다. 한 번에 모든 task를 읽는 함수가 있습니다.

```c
void check_stacks(void)
{
    static TaskStatus_t st[MAX_TASKS];
    UBaseType_t n = uxTaskGetSystemState(st, MAX_TASKS, NULL);

    if (n == 0) log_warn("MAX_TASKS is too small");
    for (UBaseType_t i = 0; i < n; i++)
        if (st[i].usStackHighWaterMark < LOW_WORDS)
            log_warn("%s: %u words left", st[i].pcTaskName,
                     (unsigned)st[i].usStackHighWaterMark);
}
```

`MAX_TASKS`, `LOW_WORDS`, `log_warn()`은 제품에서 정합니다. `MAX_TASKS`에는 idle task와 timer task도 셉니다. `configUSE_TRACE_FACILITY`는 1이어야 합니다. 배열이 task 수보다 작으면 이 함수는 아무것도 채우지 않고 0을 돌려주므로, 0을 "문제없음"으로 읽지 않게 합니다. 스케줄러를 세워 둔 채 모든 스택을 훑으니 자주 부르지 않습니다. 이름은 TCB 안을 가리키는 포인터입니다. task를 지우는 시스템에서는 읽기 전에 사라질 수 있어 번호(`xTaskNumber`)만 씁니다. 이 함수는 소스의 동작을 읽고 쓴 것으로, 보드에서 돌리지는 않았습니다.

두 숫자는 서로의 빈 곳을 채웁니다.

| 계산과 측정 | 뜻 |
|---|---|
| 측정이 계산보다 얕음 | 가장 깊은 길을 아직 안 지났거나, 큰 배열을 다 쓰지 않음. **크기는 계산을 따름** |
| 측정이 계산보다 깊음 | 계산에서 빠진 함수가 있음. 함수 포인터, 라이브러리, 재귀를 찾음 |
| 비슷함 | 그 위에 여유를 더함. 여유가 몇 바이트인지 적어 두고, 코드가 바뀌면 `.su`를 다시 더해 여유가 남았는지 봄 |

## MPU로 Hardware 보호

여기까지는 넘친 뒤에 찾는 방법입니다. 넘치는 순간에 멈추려면 하드웨어가 필요합니다. MPU(Memory Protection Unit)로 스택 끝 아래에 아무도 못 쓰는 띠(guard)를 두면, 거기에 쓰는 명령에서 바로 MemManage fault가 납니다.

RTOS 없이 QEMU의 Cortex-M3에서 `[다른 데이터 128바이트][guard 32바이트][스택]`을 만들고 두 곳에 썼습니다. guard는 읽기와 쓰기를 모두 막은 구역입니다.

```text
== SCEN 1
below=0x20000000 guard=0x20000080 stack=0x200000a0
write to stack[0] ok
write to guard[7] (just below stack[0])
MemManage CFSR=0x00000082 HFSR=0x00000000 MMFAR=0x2000009c
== SCEN 2
below=0x20000000 guard=0x20000080 stack=0x200000a0
write to stack[0] ok
write to below[31] (skips the 32-byte guard)
no fault; below[31]=0xdead
```

첫 번째는 바로 멈췄고, 주소를 담는 `MMFAR`(MemManage Fault Address Register)이 guard 안을 정확히 가리킵니다. 두 번째는 guard를 건너뛰어 아무 일도 없었습니다. **끝의 네 word를 건너뛴 3번과 같은 빈틈입니다.** 띠가 가장 큰 함수보다 넓어야 막힙니다. 앞의 `-Wstack-usage=`가 여기서도 쓰입니다. 두 값은 짝으로 정합니다. guard를 256바이트로 두고 `-Wstack-usage=255`로 빌드하면, guard를 한 번에 건너뛸 수 있는 함수는 모두 경고에 나옵니다. 앞의 `report_error`(520바이트)도 걸립니다. 32바이트 guard에 맞추면 72바이트를 쓰는 `handle_line` 같은 보통 함수까지 걸려 쓸 수 없습니다. 대신 task마다 guard만큼 RAM을 더 씁니다.

FreeRTOS에서는 두 갈래입니다.

- **ARMv7-M(Cortex-M3/M4/M7)**: `ARM_CM3_MPU` 같은 MPU 포트를 씁니다. 권한이 낮은 task는 자기 스택 밖을 쓰면 fault가 나고, 이 포트에서는 앞의 canary 검사가 비어 있습니다(`stack_macros.h`의 주석). 일반 포트에 guard만 손으로 두려면 task를 바꿀 때마다 guard의 위치도 바꿔야 합니다. guard의 설정값은 [Modern Recipes 2-07](/blog/embedded/modern-recipes/part2-07-arm-mpu)에 있습니다.
- **ARMv8-M Mainline(Cortex-M33 등)**: CPU에 SP의 하한을 적는 `PSPLIM` 레지스터가 있습니다. FreeRTOS의 `ARM_CM33` 포트는 task를 바꿀 때 이 값도 함께 바꿉니다. SP가 하한보다 내려가려 하면 UsageFault가 나고 `CFSR`에 `STKOF`가 섭니다. **쓴 자리가 아니라 SP를 보므로** 3번처럼 배열을 쓰지 않아도 걸립니다. 실제로 멈추는 모습은 [RTOS-aware 디버깅](/blog/tools/debugging/embedded/chapter07-rtos-troubleshooting#cortex-m33이라면-하드웨어가-잡는다)에 있습니다. 새 칩을 고를 수 있다면 이쪽이 가장 간단합니다.

## GCC Stack Protector — Per-Function Canary

지금까지는 스택 전체의 끝을 봤습니다. 지역 배열 하나를 넘겨 쓴 버그는 스택 안에서 끝나므로 어느 것에도 안 걸립니다. 이것은 컴파일러의 `-fstack-protector-strong`이 봅니다. 지역 배열이 있는 함수에 들어갈 때 표시를 하나 두고, 나갈 때 그대로인지 확인합니다. 16바이트 버퍼에 24바이트를 쓴 결과입니다.

```text
  buggy_copy wrote 16 bytes into buf[16], about to return
  buggy_copy wrote 24 bytes into buf[16], about to return
  -> __stack_chk_fail: canary changed, detected at function return
```

쓴 순간이 아니라 **함수가 끝날 때** 잡습니다. 운영체제가 없는 펌웨어에서는 비교할 값과 실패했을 때 부를 함수가 필요합니다. 툴체인이 주지 않으면 link 오류가 나므로 직접 만듭니다.

```c
uintptr_t __stack_chk_guard = 0x5bd1e995u;      /* better: a random value set at boot */
_Noreturn void __stack_chk_fail(void) { board_fail_stop(NULL); }
```

이름이 비슷한 `-fstack-clash-protection`은 guard를 건너뛰지 못하게 큰 배열의 중간을 미리 건드리는 옵션입니다. 솔깃하지만 MCU에는 잘 맞지 않습니다. 16 KB 배열을 가진 함수를 Cortex-M3용으로 컴파일하니 4,096바이트마다 한 번씩 건드렸습니다. 32바이트 guard는 여전히 건너뜁니다.

## ISR은 다른 스택을 씁니다

Cortex-M에는 스택 포인터가 둘입니다. task는 PSP(Process Stack Pointer)를, 인터럽트 함수는 MSP(Main Stack Pointer)를 씁니다. 그래서 **ISR(Interrupt Service Routine) 안의 큰 배열은 task의 스택이 아니라 MSP 스택을 넘칩니다.** FreeRTOS의 검사는 task의 스택만 보므로 hook도, watermark도 이것을 모릅니다.

```c
void uart_isr(void)
{
    char buf[4096];     /* 4 KB on the main stack, invisible to FreeRTOS */
    /* ... */
}
```

- 크기는 겹칠 수 있는 인터럽트의 가장 깊은 길을 모두 더해 정합니다. 우선순위가 다른 인터럽트는 겹칩니다.
- 여유는 부팅할 때 안 쓴 부분을 패턴으로 채우고 세어 봅니다. 이미 쓰고 있는 위쪽을 채우면 돌아갈 주소가 지워지므로, C에 들어오기 전의 시작 코드에서 합니다. 코드는 [Modern Recipes 8-09](/blog/embedded/modern-recipes/part8-09-stack-analysis)에 있습니다.
- MSP 스택 아래에 무엇이 있는지는 링커 스크립트가 정합니다. map 파일에서 확인하고, MPU를 쓴다면 이쪽에도 guard를 둡니다.

## 방법별로 잡는 것과 놓치는 것

넘침의 모양을 왼쪽에서 고르면 어느 장치가 언제 알려 주는지 보입니다.

| 넘침 | 방법 1 | 방법 2 | MPU guard | `PSPLIM` | `-Wstack-usage` |
|---|---|---|---|---|---|
| 넘쳤다가 돌아옴, 다 씀 | 놓침 | task를 바꿀 때 | 그 자리에서 | 그 자리에서 | 큰 함수면 |
| 넘쳤다가 돌아옴, **끝을 건너뜀** | 놓침 | **놓침** | guard보다 멀리 뛰면 놓침 | 그 자리에서 | 빌드할 때 |
| 넘친 채 task가 바뀜 | 대개. HardFault가 먼저일 수 있음 | 같음 | 그 자리에서 | 그 자리에서 | 큰 함수면 |
| 작은 함수를 깊이 부름, 재귀 | 넘친 채 바뀔 때만 | 대개 | 그 자리에서 | 그 자리에서 | 놓침 |
| 스택 안에서 배열만 넘침 | 놓침 | 놓침 | 놓침 | 놓침 | 놓침. stack protector가 함수 끝에서 |
| ISR이 MSP를 넘김 | 놓침 | 놓침 | MSP에도 두었다면 | `MSPLIM`을 설정했다면 | 큰 함수면 |

방법 1과 2의 앞 세 줄은 위에서 돌린 결과이고, `PSPLIM`과 재귀, ISR 줄은 각 장치가 보는 것에서 이끌어 낸 것입니다.

## 정리

- 검사가 조용하고 watermark가 넉넉해도 스택은 넘칠 수 있습니다. 큰 배열을 잡고 조금만 쓰는 함수를 찾습니다.
- 범인은 멈춘 task가 아니라 깨진 자리의 바로 위에 스택이 있는 task입니다.
- 크기는 `.su`로 가장 깊은 길을 더해 정하고, watermark로 빠진 것이 없는지 확인합니다.
- 양산 빌드에도 방법 2를 켜 둡니다. task를 바꿀 때 비교 다섯 번입니다. `-Wstack-usage=`는 실행 비용이 없습니다.
- ISR의 스택은 따로 재고 따로 지킵니다.

다음 편 [4-07](/blog/embedded/rtos/practical-internals/part4-07-smp-rtos)에서는 코어가 둘 이상일 때 task를 어떻게 나누는지 봅니다.

## 직접 돌려 보기

`stack_macros.h`는 FreeRTOS V11.2.0의 파일을 고치지 않고 씁니다.

```bash
curl -fsSLO https://raw.githubusercontent.com/FreeRTOS/FreeRTOS-Kernel/V11.2.0/include/stack_macros.h
for m in 1 2; do
  cc -std=c11 -Wall -Wextra -DconfigCHECK_FOR_STACK_OVERFLOW=$m seen.c -o seen && ./seen
done
```

<details>
<summary>seen.c</summary>

```c title="seen.c"
// What does each FreeRTOS stack check see? The check is the kernel's own macro;
// the stack is a plain array and the calls on it are imitated.
// Build twice: -DconfigCHECK_FOR_STACK_OVERFLOW=1 and =2
#include <stdint.h>
#include <stdio.h>
#include <string.h>

typedef uint32_t StackType_t;
typedef void *TaskHandle_t;
struct tcb { StackType_t *pxTopOfStack, *pxStack; char pcTaskName[8]; };
static struct tcb task, *pxCurrentTCB = &task;
static int hook_calls;
static void vApplicationStackOverflowHook(TaskHandle_t t, char *name)
{
    (void)t; (void)name;
    hook_calls++;
}
#define portSTACK_GROWTH      (-1)
#define portUSING_MPU_WRAPPERS  0
#include "stack_macros.h"               // unchanged file from FreeRTOS V11.2.0

enum { BELOW = 64, WORDS = 128 };       // words
static StackType_t ram[BELOW + WORDS];  // [something else][stack of our task]
static StackType_t *sp;

static void start(void)
{
    for (int i = 0; i < BELOW; i++) ram[i] = 0x11111111;
    memset(ram + BELOW, 0xa5, WORDS * sizeof ram[0]);
    task.pxStack = ram + BELOW;
    sp = ram + BELOW + WORDS;
    hook_calls = 0;
}
// enter a function: move SP by `size` words, then write the highest `top` words
// (saved registers) and the lowest `low` words (start of a local array)
static void enter(int size, int top, int low)
{
    for (int i = 0; i < top; i++) sp[-1 - i] = 0x22222222;
    sp -= size;
    for (int i = 0; i < low; i++) sp[i] = 0x33333333;
}
static void leave(int size) { sp += size; }

static void report(const char *what)
{
    int broken = 0, unused = 0;
    task.pxTopOfStack = sp - 16;        // the port saves 16 words, then stores SP
    for (int i = 0; i < 16; i++) sp[-1 - i] = 0x44444444;
    for (int i = 0; i < BELOW; i++) broken += ram[i] != 0x11111111;
    while (unused < WORDS && task.pxStack[unused] == 0xa5a5a5a5) unused++;
    taskCHECK_FOR_STACK_OVERFLOW();
    printf("%-34s %8d %8d   %s\n", what, broken, unused, hook_calls ? "hook" : "-");
}

int main(void)
{
    printf("method %d%26s %8s %8s   %s\n", configCHECK_FOR_STACK_OVERFLOW, "",
           "broken", "unused", "check");

    start(); enter(20, 4, 0); enter(60, 4, 56);
    leave(60); report("1 fits");

    start(); enter(20, 4, 0); enter(140, 4, 136);
    leave(140); report("2 too deep, filled, returned");

    start(); enter(20, 4, 0); enter(140, 4, 8);
    leave(140); report("3 too deep, half empty, returned");

    start(); enter(20, 4, 0); enter(140, 4, 8);
    report("4 too deep, switched out inside");

    start(); enter(20, 4, 0); ram[BELOW + 2] = 0;
    report("5 someone else hit the last words");
    return 0;
}
```

</details>

숫자를 바꿔 볼 곳은 `enter()`의 인자입니다. 3번의 `8`은 배열에서 실제로 쓴 word 수입니다. 32까지는 놓치고 33부터 잡습니다. 이 프로그램은 검사가 무엇을 보는지만 보여 줍니다. 실제 task에서 무엇이 깨지는지는 메모리 배치에 달려 있습니다.

PC의 출력은 Apple clang 21.0.0으로, `rx.c`는 `arm-none-eabi-gcc` 16.2.0으로 얻었습니다. HardFault, MPU, `buggy_copy`의 출력은 QEMU 11.1.3 `mps2-an385`에서 FreeRTOS V11.2.0의 `ARM_CM3` 포트와 같은 컴파일러로 얻은 것입니다. 이 세 출력을 만든 시험 프로그램은 글에 싣지 않았습니다. hook과 HardFault가 갈리는 모습을 QEMU에서 직접 보려면 [Modern Recipes 6-12](/blog/embedded/modern-recipes/part6-12-rtos-debugging#재현-환경)의 전체 프로그램을 씁니다.

## 근거 자료

- FreeRTOS V11.2.0 [`stack_macros.h`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/stack_macros.h): 두 방법의 조건과 MPU 포트에서 비어 있는 까닭
- FreeRTOS V11.2.0 [`tasks.c`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c): 검사 시점, 스택과 TCB의 할당 순서, watermark를 세는 `prvTaskCheckFreeStackSpace()`
- FreeRTOS V11.2.0 [`ARM_CM33_NTZ/non_secure/portasm.c`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM33_NTZ/non_secure/portasm.c): task를 바꿀 때의 `PSPLIM`
- GCC [Instrumentation Options](https://gcc.gnu.org/onlinedocs/gcc/Instrumentation-Options.html), [Warning Options](https://gcc.gnu.org/onlinedocs/gcc/Warning-Options.html): stack protector, stack clash, `-Wstack-usage=`

## 관련 항목

- [2-05: ARM Cortex-M Context Switch](/blog/embedded/rtos/practical-internals/part2-05-cortex-m-context) — Cortex-M4F에서 task의 스택에 저장되는 17 word와 51 word
- [4-04: Static Allocation](/blog/embedded/rtos/practical-internals/part4-04-static-allocation) — `.su`를 더하는 절차와 스택을 정적으로 잡는 법
- [4-05: Memory Pool](/blog/embedded/rtos/practical-internals/part4-05-memory-pool) — 큰 지역 버퍼를 스택 밖으로 옮길 곳
- [Embedded Debugging: RTOS-aware 디버깅](/blog/tools/debugging/embedded/chapter07-rtos-troubleshooting) — GDB로 모든 task의 스택 여유를 한 번에 보는 법
- [Modern Recipes 10-04: HardFault 분석](/blog/embedded/modern-recipes/part10-04-hardfault-analysis) — fault가 난 명령을 찾는 법
