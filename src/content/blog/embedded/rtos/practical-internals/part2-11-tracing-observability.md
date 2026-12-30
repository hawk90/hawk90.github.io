---
title: "RTOS Tracing과 Observability — Tracealyzer·SystemView·ITM/ETM"
slug: "embedded/rtos/practical-internals/part2-11-tracing-observability"
date: 2026-05-05T09:21:00
description: "메시지 100개 중 3개가 1 ms 넘게, 길게는 3.7 ms 늦습니다. 그 사이 CPU는 누가 썼을까요? FreeRTOS trace macro로 작은 기록기를 만들어 범인을 찾고, 기록이 틀리는 경우와 Tracealyzer·SystemView·ITM·ETM을 고르는 기준을 정리합니다."
series: "Practical RTOS Internals"
seriesOrder: 21
tags: [tracing, observability, tracealyzer, systemview, itm, etm]
topics: ["embedded", "embedded/rtos"]
---

## 한 줄 요약

> **늦은 이유는 늦게 실행된 태스크가 아니라 그 사이에 실행된 코드에 있습니다.** 태스크 전환, 준비됨, 큐, 인터럽트를 시각과 함께 RAM에 남기면 그 사이 CPU를 누가 썼는지 나옵니다. 다만 잃은 이벤트 수를 함께 봐야 그 기록을 믿을 수 있습니다.

## 어떤 문제를 푸는가

센서 인터럽트가 10 ms마다 큐로 메시지를 보내고, `control` 태스크가 받아 처리합니다. 대개는 0.01 ms 만에 받는데 100개 중 3개는 1 ms 넘게 늦고, 가장 늦은 것은 3.7 ms가 걸립니다. 에러도 없고 태스크마다 코드를 읽어 봐도 이상한 곳이 없습니다.

이 글의 질문은 하나입니다. **메시지를 보내고 받는 사이, CPU는 누가 썼을까요?** 답을 얻으려면 무슨 일이 언제 일어났는지를 순서대로 남겨야 합니다. 이런 기록을 trace라고 합니다. FreeRTOS에는 태스크가 바뀌거나 큐에 메시지가 들어갈 때마다 불리는 빈 매크로(trace macro)가 있어서, 여기에 몇 줄을 채우면 기록기가 됩니다. [2-03](/blog/embedded/rtos/practical-internals/part2-03-scheduler-algorithm)에서 `traceTASK_SWITCHED_IN()`으로 전환 순서만 찍어 봤고, 이번에는 원인을 찾을 만큼 남깁니다.

FreeRTOS로 태스크를 몇 개 만들어 봤다면 읽을 수 있습니다. 다 읽으면 늦은 메시지 하나를 골라 원인을 짚고, 필요한 버퍼 크기를 계산하고, 상용 도구가 필요한 때를 판단할 수 있습니다.

## 가끔 늦는 프로그램

태스크는 셋입니다. 숫자가 클수록 우선순위가 높습니다.

| 이름 | 우선순위 | 하는 일 |
| --- | ---: | --- |
| `net` | 4 | 7 ms 쉴 때마다 0.6 ms 동안 설정 표를 읽고 계산 |
| `control` | 3 | 센서 메시지를 받아 0.3 ms 동안 처리 |
| `store` | 1 | 83 ms 쉴 때마다 4 ms 동안 설정 표를 다시 만듦 |

센서 인터럽트는 메시지에 보낸 시각을 적습니다. `control`은 받은 시각과의 차이를 세어 마지막에 출력합니다.

```text
samples 100, later than 1 ms: 3, worst 3688 us
```

우선순위만 보면 `control`을 늦출 수 있는 것은 `net`과 인터럽트뿐입니다. 그런데 `net`은 0.6 ms만 씁니다. 3.7 ms는 설명되지 않습니다.

FreeRTOS V11.2.0의 `ARM_CM3` 포트를 QEMU 11.2.0의 `mps2-an385`(Cortex-M3) 보드에서 돌렸고, 컴파일러는 Arm GNU Toolchain 14.2.Rel1 `-O2`입니다. QEMU의 `-icount shift=5`는 명령 하나를 32 ns로 치는 가상 시간이라, 여러 번 돌려도 숫자가 같습니다. 대신 이 글의 ms와 count는 **실제 칩의 시간이 아닙니다.** 이벤트의 순서와, 같은 환경 안에서의 비교에만 씁니다. 전체 파일과 명령은 [글 끝](#직접-돌려-보기)에 있습니다.

### 합계로는 범인이 보이지 않습니다

가장 손쉬운 측정은 태스크별 CPU 사용 시간입니다. `configGENERATE_RUN_TIME_STATS`를 1로 두고 `portGET_RUN_TIME_COUNTER_VALUE()`에 타이머를 연결하면, 커널이 태스크를 바꿀 때마다 나가는 태스크에 그동안의 시간을 더합니다. 아래 함수는 그 값을 최대 8개 태스크까지 읽습니다. 태스크가 더 많으면 `uxTaskGetSystemState()`가 0을 돌려주므로 실패로 처리합니다. 이 API를 쓰려면 `configUSE_TRACE_FACILITY`도 1이어야 합니다.

```c title="runtime-snapshot.c"
#include <stdbool.h>
#include "FreeRTOS.h"
#include "task.h"
extern void report_task_stat(const TaskStatus_t *task,
                             configRUN_TIME_COUNTER_TYPE total);
bool report_runtime_snapshot(void) {
    TaskStatus_t snapshot[8];
    configRUN_TIME_COUNTER_TYPE total = 0;
    UBaseType_t count = uxTaskGetSystemState(snapshot, 8, &total);
    if (count == 0 || total == 0) return false;
    for (UBaseType_t i = 0; i < count; ++i)
        report_task_stat(&snapshot[i], total);
    return true;
}
```

```text
  control   3.2%
  IDLE     83.8%
  net       8.4%
  store     4.4%
```

CPU는 84% 놀고 있고 `store`는 4.4%만 썼습니다. 바빠서 늦은 것이 아니라는 점은 알았지만, 가장 늦은 메시지를 보낸 뒤 3.7 ms 동안 누가 실행 중이었는지는 합계에 없습니다. 게다가 인터럽트가 쓴 시간은 따로 나오지 않습니다. 커널은 태스크가 바뀔 때만 시간을 나누므로, 인터럽트 시간은 그때 실행 중이던 태스크에 들어갑니다.

이 합계는 타이머가 한 바퀴 돌기 전까지만 맞습니다. 커널은 넘침을 처리하지 않습니다([`tasks.c` 5133~5150행](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L5133-L5150)의 주석). 여기서는 171.8초이고, 실행 중에 한 바퀴 돌게 하니 `net`이 34156%로 나왔습니다. 오래 켜 두는 제품이라면 더 느린 타이머를 쓰거나, `configRUN_TIME_COUNTER_TYPE`을 64비트로 두고 넘침을 직접 처리한 값을 연결합니다.

이 함수 대신 문자열을 만들어 주는 `vTaskGetRunTimeStats()`를 쓸 수도 있습니다. 다만 버퍼 크기를 받지 않으므로 태스크 수와 이름 길이에 따라 고정 크기 버퍼가 넘칠 수 있습니다. 크기를 받는 `vTaskGetRunTimeStatistics()`를 쓴 예는 [RTOS 디버깅 기법](/blog/embedded/modern-recipes/part6-12-rtos-debugging)에 있습니다.

### printf를 넣으면 다른 문제가 됩니다

그럼 태스크마다 한 줄씩 찍어 보면 어떨까요. UART로 `control`, `net`, `store`를 찍는 코드를 넣고 다시 돌렸습니다. QEMU의 UART는 전송 시간을 흉내 내지 않으므로, 글자마다 115200 baud의 10비트 시간(약 87 µs)을 기다리게 했습니다.

| | 1 ms 넘게 늦은 메시지를 보낸 시각 | 가장 늦은 메시지 |
| --- | --- | ---: |
| 그대로 | 260, 520, 780 ms | 3.69 ms |
| 태스크마다 한 줄 출력 | 260, 350, 440, 530, 970 ms | 4.73 ms |

출력 한 줄에 0.4~0.8 ms가 걸려 태스크들이 서로 만나는 때가 달라졌습니다. 520과 780 ms의 메시지는 제때 도착했고, 멀쩡하던 메시지 넷이 새로 늦었습니다. 찾던 문제 대신 출력이 만든 문제를 보게 된 셈입니다. 필요한 것은 실행 중에는 RAM에 짧게 적어 두고, 출력은 나중에 하는 방법입니다.

## 8바이트짜리 기록기

기록 하나는 시각 4바이트, 종류 1바이트, 번호 1바이트, 덧붙이는 값 2바이트입니다. 이것을 ring buffer에 넣습니다. 끝까지 차면 처음으로 돌아가 가장 오래된 것부터 덮어쓰는 배열입니다.

```c title="trace.c"
#include <fcntl.h>
#include <string.h>
#include <unistd.h>
#include "FreeRTOS.h"

#ifndef TRACE_EVENTS
#define TRACE_EVENTS 4096u          /* a power of two */
#endif

struct trace {
    char     magic[4];
    uint32_t hz, size;
    uint32_t head;                  /* events ever recorded, not an index */
    char     name[16][12];
    struct { uint32_t time; uint8_t type, id; uint16_t arg; } ring[TRACE_EVENTS];
} trace = { "TRC1", configCPU_CLOCK_HZ, TRACE_EVENTS, 0, { "" }, { { 0 } } };

static volatile uint32_t frozen;

/* Callable from any task or interrupt except NMI, and from inside the
 * kernel: it never calls the kernel and never waits. */
void trace_put(unsigned type, unsigned id, unsigned arg)
{
    uint32_t primask;
    __asm volatile("mrs %0, primask\n cpsid i" : "=r"(primask) :: "memory");
    if (!frozen) {
        uint32_t n = trace.head, i = n % TRACE_EVENTS;
        trace.ring[i].time = now();
        trace.ring[i].type = type;
        trace.ring[i].id = id;
        trace.ring[i].arg = arg;
        __asm volatile("" ::: "memory");
        trace.head = n + 1;             /* count it only when it is complete */
    }
    __asm volatile("msr primask, %0" :: "r"(primask) : "memory");
}
void trace_name(unsigned id, const char *name)
{
    if (id < 16) strncpy(trace.name[id], name, sizeof trace.name[0] - 1);
}
void trace_freeze(void) { frozen = 1; }

void trace_save(const char *path)   /* semihosting: QEMU writes the host file */
{
    trace_freeze();
    int fd = open(path, O_WRONLY | O_CREAT | O_TRUNC | O_BINARY, 0644);
    configASSERT(fd >= 0 && write(fd, &trace, sizeof trace) == sizeof trace);
    close(fd);
}
```

`head`는 배열의 위치가 아니라 **지금까지 기록한 이벤트의 총수**입니다. 이 값이 `size`보다 크면 그 차이만큼 앞부분을 잃었다는 뜻입니다. 이 숫자를 왜 꼭 남겨야 하는지는 [뒤에서](#앞이-사라진-기록) 봅니다. 내용을 다 적은 뒤에 `head`를 올리므로, 적는 도중에 멈춰도 덜 적힌 칸이 새 이벤트로 세어지지 않습니다.

이제 커널이 이 함수를 부르게 합니다. `FreeRTOSConfig.h`에서 매크로를 정의하면 커널 소스를 고치지 않아도 그 자리에 코드가 들어갑니다. 핵심만 옮기면 이렇습니다.

```c
#define traceTASK_SWITCHED_IN()   trace_put(T_RUN, pxCurrentTCB->uxTCBNumber, 0)
#define traceMOVED_TASK_TO_READY_STATE(tcb) trace_put(T_READY, (tcb)->uxTCBNumber, 0)
#define traceQUEUE_SEND_FROM_ISR(q)        QUEUE_EVENT(T_SEND, q)
#define traceQUEUE_RECEIVE(q)              QUEUE_EVENT(T_RECV, q)
#define traceISR_ENTER()             trace_put(T_ISR, trace_irq(), 0)
```

**준비됨과 실행을 따로 남기는 것이 중요합니다.** `T_READY`는 태스크가 실행할 수 있게 된 순간(준비됨)이고, `T_RUN`은 실제로 CPU를 받은 순간입니다. 둘 사이가 벌어졌는지, 보냄과 준비됨 사이가 벌어졌는지에 따라 원인이 달라집니다.

인터럽트의 끝은 `portYIELD_FROM_ISR()` 안의 `traceISR_EXIT()`이 남겨 줍니다. 시작은 커널이 모르므로 핸들러 첫 줄에서 `traceISR_ENTER()`를 직접 부릅니다. tick 인터럽트는 포트 코드가 양쪽을 모두 부릅니다([`port.c` 491~515행](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM3/port.c#L491-L515)).

커널을 부르지 않아 `portYIELD_FROM_ISR()`이 없는 핸들러라면 끝에서 `traceISR_EXIT()`도 직접 부릅니다. 끝을 빠뜨리면 그 뒤의 시간이 모두 그 인터럽트의 것으로 계산됩니다. 시작도 끝도 남기지 않은 핸들러의 시간은 그때 끊긴 태스크에 들어갑니다. 2 ms짜리 핸들러를 기록하지 않고 돌려 보니 범인이 `IDLE`로 나왔습니다. **IDLE이나 짧아야 할 태스크가 범인으로 나오면 기록하지 않은 인터럽트부터 의심합니다.**

### 매크로 안에서 해도 되는 일

`traceTASK_SWITCHED_IN()`은 스케줄러가 시작할 때 한 번을 빼면 태스크를 바꾸는 PendSV 예외([2-05](/blog/embedded/rtos/practical-internals/part2-05-cortex-m-context)) 안에서, `traceQUEUE_SEND_FROM_ISR()`은 인터럽트 핸들러 안에서 불립니다. 그래서 `trace_put()`은 두 가지를 지킵니다.

- **커널 API를 부르지 않습니다.** 전환 매크로에 `taskENTER_CRITICAL()`과 `taskEXIT_CRITICAL()`만 넣어 봤더니 첫 전환에서 `ASSERT …/ARM_CM3/port.c:438`로 멈췄습니다. 인터럽트용이 아닌 함수를 예외 안에서 불렀다는 검사입니다. 큐, semaphore, `printf`도 넣지 않습니다.
- **기다리지 않고, 적는 동안만 인터럽트를 모두 막습니다.** `taskENTER_CRITICAL()`이 쓰는 BASEPRI는 `configMAX_SYSCALL_INTERRUPT_PRIORITY`보다 급한 인터럽트를 막지 못합니다([3-01](/blog/embedded/rtos/practical-internals/part3-01-critical-section)). 그런 핸들러도 기록하려면 PRIMASK를 씁니다. 원래 값을 저장했다가 되돌리므로 이미 막힌 구간에서 불러도 안전합니다. [타이밍/race 진단](/blog/embedded/modern-recipes/part10-09-timing-race-diag)의 기록기는 칸을 잡고 시각을 읽는 동안만 막아 더 짧게 끝납니다. 칸의 순서는 맞지만, 나머지를 적기 전에 끼어든 인터럽트가 버퍼를 읽거나 기록을 멈추면 덜 채운 칸이 남을 수 있습니다. 여기서는 이웃한 이벤트의 시각 차이를 더하므로, 다 적을 때까지 막아 그런 칸이 없게 합니다. PRIMASK도 NMI와 HardFault는 막지 못하므로 NMI 핸들러에서는 `trace_put()`을 부르지 않습니다.

급한 인터럽트가 `trace_put()`을 부를 수 있다고 해서 커널 API까지 부를 수 있게 되는 것은 아닙니다. 그 규칙은 그대로입니다.

### 자기 프로젝트로 옮길 때 바꿀 곳

이 기록기는 이 글의 프로그램에 맞춰져 있습니다. 다른 보드로 옮길 때는 다음을 먼저 고칩니다.

- **시계**: `now()`가 읽을 32비트 타이머를 정하고, `trace.hz`에는 `configCPU_CLOCK_HZ` 대신 그 타이머의 주파수를 넣습니다. Cortex-M0/M0+에는 DWT cycle counter가 없습니다. 고른 타이머가 저전력 상태에서 멈추는지도 확인합니다.
- **태스크 이름표**: 이름은 번호 15까지만 담고, 넘는 태스크는 `task 17`처럼 번호로 나옵니다. 늘리려면 `trace.c`의 두 16과 `decode.py`의 `range(16)`을 함께 키우고, 이벤트가 시작하는 위치 208도 `16 + 12 × 칸 수`로 고칩니다. 번호는 8비트로 남기므로 255를 넘으면 겹칩니다. 커널의 태스크 번호는 만들 때와 지울 때 모두 오르므로, 태스크를 자주 만들고 지우는 제품이라면 번호를 16비트로 넓히고 이름도 이벤트로 남깁니다.
- **큐와 인터럽트 번호**: 따라갈 큐에 `vQueueSetQueueNumber()`로 번호를 주고, `decode.py`의 큐 번호 1과 인터럽트 번호 24를 자기 값으로 바꿉니다.
- **꺼내는 방법**: `trace_save()`는 QEMU용입니다. 보드에서는 지우고 디버거나 UART로 `trace`를 꺼냅니다.
- **여러 코어**: PRIMASK는 자기 코어의 인터럽트만 막습니다. 두 코어가 `head`를 함께 올리면 기록이 섞이므로 코어마다 버퍼를 따로 둡니다.

## 기록을 풀어 범인 찾기

프로그램은 끝날 때 `trace` 구조체를 파일로 씁니다. 실제 보드라면 GDB로 멈춘 뒤 같은 바이트를 꺼냅니다. CPU를 세우면 제어 코드도 멈추므로, 모터나 히터가 연결된 보드라면 출력을 먼저 끕니다.

```text
(gdb) dump binary value trace.bin trace
```

멈춘 자리가 `trace_put()` 안이면 `finish`로 함수를 빠져나온 뒤 꺼냅니다. 버퍼가 이미 한 바퀴 돌았다면 새 이벤트로 덮어쓰던 가장 오래된 칸이 깨져 있을 수 있기 때문입니다. 리셋으로 끊긴 기록이라면 첫 칸은 믿지 않습니다.

호스트의 `decode.py`는 이벤트를 시간순으로 읽으면서 지금 CPU를 가진 태스크나 인터럽트에 시간을 더합니다. 큐는 먼저 넣은 것이 먼저 나오므로 보냄과 받음을 차례대로 짝지으면, 그 사이의 시간을 누가 썼는지 나옵니다. `xQueueSendToFront()`, `xQueueOverwrite()`, `xQueueReset()`을 쓰는 큐에는 이 짝짓기가 맞지 않습니다.

```text
$ python3 decode.py trace.bin
3149 events in 1000.1 ms, 0 older events lost
sensor ISR every 10.000 to 10.000 ms
100 messages, 3 waited more than 1 ms
  sent at  780.064 ms, waited 3.686 ms: store 3.064, net 0.609, tick ISR 0.005, sensor ISR 0.004, control 0.003
  sent at  520.064 ms, waited 2.686 ms: store 2.066, net 0.609, sensor ISR 0.004, tick ISR 0.003, control 0.003
  sent at  260.064 ms, waited 1.686 ms: store 1.067, net 0.609, sensor ISR 0.004, control 0.003, tick ISR 0.002
  sent at  870.064 ms, waited 0.686 ms: net 0.609, store 0.068, sensor ISR 0.004, control 0.003, tick ISR 0.001
```

첫 줄의 잃은 이벤트가 0이므로 뒤의 숫자를 믿을 수 있습니다. 질문의 답은 `store`입니다. 의심했던 `net`은 0.609 ms만 썼고, **우선순위가 가장 낮은 태스크가 3 ms 넘게 CPU를 쥐고 있었습니다.** 왜 `control`이 빼앗지 못했는지는 그 구간을 펼쳐 봅니다.

```text
$ python3 decode.py trace.bin 780 784.07
      ms  CPU         event
 780.062  store       sensor ISR enters
 780.064  sensor ISR  send, 0 waiting before
 780.068  sensor ISR  sensor ISR exits, wants a switch
 780.097  store       tick ISR enters
 780.098  tick ISR    tick ISR exits
 781.097  store       tick ISR enters
 781.098  tick ISR    tick ISR exits
 782.097  store       tick ISR enters
 782.098  tick ISR    tick ISR exits
 783.097  store       tick ISR enters
 783.098  tick ISR    tick ISR exits
 783.127  store       control is ready
 783.131  store       net is ready
 783.138  store       net runs
 783.747  net         control runs
 783.750  control     control receives
 784.066  control     store runs
```

두 가지가 이상합니다. 센서 인터럽트는 전환을 요청하며 끝났는데(`wants a switch`) `store`가 계속 실행됩니다. 그리고 메시지가 이미 큐에 있는데 `control is ready`는 3 ms 뒤에야 나옵니다.

커널 소스를 보면 이 둘이 함께 나오는 조건이 하나 있습니다. 스케줄러가 멈춰 있으면(`vTaskSuspendAll()`) 인터럽트가 깨운 태스크는 ready list 대신 대기 목록에 들어갔다가([`tasks.c` 5421~5445행](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L5421-L5445)) `xTaskResumeAll()`이 풀릴 때 옮겨집니다. 전환 요청도 그때까지 미뤄집니다([5113~5118행](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L5113-L5118)).

아직은 추측입니다. 첫 기록에는 스케줄러를 멈추는 이벤트가 없으니, 그 이벤트를 추가해 다시 기록합니다. V11에는 API마다 들어갈 때와 나올 때의 매크로가 있어 두 줄이면 됩니다.

```c
#define traceENTER_vTaskSuspendAll()  trace_put(T_SUSPEND, 0, 0)
#define traceENTER_xTaskResumeAll()   trace_put(T_RESUME, 0, 0)
```

```text
 779.231  IDLE        store runs
 779.232  store       store suspends the scheduler
 780.184  store       sensor ISR enters
 780.187  sensor ISR  send, 0 waiting before
 ...
 783.253  store       store resumes the scheduler
 783.255  store       control is ready
```

추측이 맞았습니다. 시각이 0.12 ms 뒤로 간 것은 `decode.py`가 첫 이벤트를 0으로 잡는데, 이번에는 큐를 만들려고 메모리를 할당할 때(`heap_4.c`) 부른 `vTaskSuspendAll()`이 먼저 기록됐기 때문입니다. 늦은 메시지는 그대로입니다. `store`의 코드는 이랬습니다.

```c
vTaskSuspendAll();        /* net must not see half a table */
rebuild(settings);        /* 4 ms */
xTaskResumeAll();
```

`net`이 만들다 만 표를 읽지 못하게 하려고 스케줄러를 멈췄는데, 표와 상관없는 `control`까지 멈춘 것입니다. 이 4 ms 안에 센서 메시지가 들어온 때만 늦으므로 100번 중 3번만 나타났습니다.

### 고치고 다시 기록하기

mutex로 바꾸면 될 것 같지만 여기서는 모자랍니다. `net`이 기다리는 동안 `store`가 `net`의 우선순위 4를 물려받아([3-05](/blog/embedded/rtos/practical-internals/part3-05-priority-inheritance)) 우선순위 3인 `control`을 다시 막습니다. `configUSE_MUTEXES`를 1로 두고 `net`의 표 읽기와 `store`의 표 만들기를 같은 mutex로 감싸 돌려 보니 2개가 여전히 늦었고 최대는 2.7 ms였습니다. 글 끝의 `lab.c`에는 없는 판입니다. 직접 해 보려면 `xSemaphoreCreateMutex()`로 만든 mutex로 두 곳을 감싸고, 다른 막는 방법이 켜지지 않게 `-DSTORE=4 -DconfigUSE_MUTEXES=1`로 돌립니다.

줄여야 할 것은 막는 시간입니다. 새 표를 따로 만들고, 다 되면 포인터만 바꿉니다.

```c
int *next = settings == tables[0] ? tables[1] : tables[0];
rebuild(next);            /* nobody reads this copy yet */
portMEMORY_BARRIER();     /* finish the table first */
settings = next;          /* one word: old table or new */
```

`portMEMORY_BARRIER()`는 컴파일러가 표에 쓰는 코드를 포인터 교체 뒤로 옮기지 못하게 합니다. 읽는 쪽인 `net`은 `store`보다 우선순위가 높고 표를 읽는 도중에 쉬지 않습니다. 그래서 `net`이 옛 표를 읽는 동안 `store`가 그 표를 다시 쓰는 일은 없습니다. 읽는 태스크가 중간에 block하거나 `store`보다 낮다면 이 방법만으로는 부족합니다.

```text
samples 100, later than 1 ms: 0, worst 14 us
3164 events in 1000.1 ms, 0 older events lost
```

![고치기 전과 뒤의 시간축. 고치기 전에는 store가 스케줄러를 멈춘 동안 780 ms에 보낸 메시지가 기다려 783.7 ms에 control이 받는다. 고친 뒤에는 보낸 즉시 control이 store를 밀어내고 받는다](/images/blog/rtos/diagrams/part2-11-late-message.svg)

그림의 막대는 두 기록의 시각을 그대로 옮긴 것이고, '스케줄러 멈춤' 구간만 두 번째 기록에서 가져왔습니다. 고친 뒤에도 `store`는 똑같이 4 ms쯤 일합니다. 달라진 것은 `control`이 끼어들 수 있다는 점입니다.

## 늦는 모양으로 원인 가르기

늦어진 결과가 같아도 원인에 따라 기록의 모양이 다릅니다. 같은 프로그램에서 `store`가 `control`을 막는 방법만 바꿔 비교했습니다. 첫째는 `store`의 우선순위를 5로 올린 것, 둘째는 위의 `vTaskSuspendAll()`, 셋째는 `taskENTER_CRITICAL()`로 감싼 것입니다.

![control이 늦는 세 가지 기록. 우선순위 때문이면 보냄과 준비됨이 붙어 있다. 스케줄러가 멈췄으면 준비됨만 3 ms 밀리고 tick은 계속 온다. 인터럽트가 막혔으면 tick이 사라지고 보냄 자체가 3 ms 늦는다](/images/blog/rtos/diagrams/part2-11-delay-signatures.svg)

| 기록의 모양 | 원인 | 다음에 볼 것 |
| --- | --- | --- |
| 바로 준비됐는데 다른 태스크가 실행됨 | 우선순위가 높거나 같은 태스크, 우선순위를 물려받은 태스크. 실행 중인 태스크가 더 낮다면 빠진 전환 요청 | 그 태스크의 지금 우선순위와 한 번에 쓰는 시간, 핸들러의 `portYIELD_FROM_ISR()` |
| 준비가 늦고 tick은 제때 옴 | 멈춘 스케줄러 | `vTaskSuspendAll()`을 부르는 곳 |
| tick이 빠지고 인터럽트 자체가 늦음 | 막힌 인터럽트 | critical section과 긴 핸들러 |
| 이벤트가 통째로 비어 있음 | 기록이 빠짐 | 잃은 개수, 멈춘 기록기, 기록하지 않은 인터럽트 |

셋째 경우에는 프로그램이 스스로 잰 값이 틀립니다. `taskENTER_CRITICAL()` 판의 출력입니다.

```text
samples 100, later than 1 ms: 0, worst 632 us
sensor ISR every 6.954 to 13.046 ms
```

늦은 메시지가 없다고 나오지만, 10 ms마다 와야 할 센서 인터럽트가 13 ms 만에 온 적이 있습니다. 핸들러가 3 ms 늦게 시작했고 보낸 시각도 그때 적었으므로, 그 3 ms는 어디에도 잡히지 않았습니다. 이 판에서는 1초 동안 tick도 33번 사라졌습니다. 막힌 동안 밀린 tick은 한 번만 처리되므로 커널의 시간이 그만큼 늦어지고 `vTaskDelay()`도 길어집니다. 스케줄러만 멈췄을 때는 밀린 tick을 나중에 채웁니다. **핸들러 안에서 찍은 시각은 사건이 일어난 시각이 아니라 핸들러가 실행된 시각입니다.** 주기가 정해진 인터럽트라면 간격을 확인하고, 아니라면 타이머의 입력 캡처처럼 하드웨어가 남긴 시각이나 핀을 바깥에서 잽니다([2-10](/blog/embedded/rtos/practical-internals/part2-10-scheduler-latency)).

## 기록이 사실과 달라지는 경우

### 앞이 사라진 기록

위의 기록기는 4,096개, 곧 32 KB를 썼습니다. 작은 MCU에서는 부담스러우니 128개(1 KB)로 줄여 같은 프로그램을 돌립니다.

```text
samples 100, later than 1 ms: 3, worst 3688 us
128 events in 40.0 ms, 3021 older events lost
sensor ISR every 10.000 to 10.000 ms
4 messages, 0 waited more than 1 ms
```

프로그램은 3개가 늦었다고 하는데 기록에는 늦은 메시지가 없습니다. 마지막 40 ms만 남았고 그 안에서는 일이 없었기 때문입니다. `3021 older events lost`를 보지 않으면 "늦은 적이 없다"로 잘못 읽습니다. **기록에 없다는 것은 일어나지 않았다는 뜻이 아닙니다.** `head`도 32비트라 이 프로그램의 속도면 약 16일 뒤 0으로 돌아가고, 그 직후에는 잃은 개수가 0으로 보입니다. 몇 주씩 켜 두는 제품에는 한 바퀴 돌았다는 표시를 따로 둡니다.

버퍼를 키우는 것보다 나은 방법이 있습니다. 늦은 것을 발견한 순간 기록을 멈춥니다. `control`이 1 ms 넘게 늦은 메시지를 받으면 `trace_freeze()`를 부르게 하고, 버퍼는 128개 그대로 두었습니다.

```text
128 events in 40.7 ms, 697 older events lost
sensor ISR every 10.000 to 10.000 ms
4 messages, 1 waited more than 1 ms
  sent at   38.967 ms, waited 1.686 ms: store 1.067, net 0.609, sensor ISR 0.004, control 0.003, tick ISR 0.002
```

이제 1 KB에 범인이 담겼습니다. 전체 기록의 260 ms에 있던 첫 번째 늦은 메시지입니다. 시각은 남은 첫 이벤트를 0으로 다시 센 값입니다.

크기는 이렇게 정합니다.

1. **이벤트 수를 셉니다.** 이 프로그램은 1초에 3,149개이고, 하나가 8바이트이므로 초당 약 25 KB입니다. 그중 2,000개가 tick 인터럽트의 시작과 끝입니다.
2. **보고 싶은 시간을 정합니다.** 원인이 시작된 때부터 늦었다고 알아채는 때까지입니다. 여기서는 5 ms쯤이고, 앞뒤 주기까지 보려면 40 ms가 넉넉합니다.
3. **곱합니다.** 3,149 × 0.04 ≈ 126개이므로 128개, 1 KB입니다.

평균으로 계산한 값이라 이벤트가 몰리는 순간에는 모자랍니다. 아래 비용 측정처럼 두 태스크가 쉬지 않고 전환하면 128개는 0.4 ms 만에 찹니다. 그러니 계산한 크기로 실제로 멈춰 보고, 원인이 시작되는 지점이 들어 있는지 확인합니다. 모자라면 먼저 tick 이벤트를 뺍니다. 이 프로그램에서는 이것만으로 64%가 줄지만, 세 번째 모양(tick이 빠짐)을 알아볼 단서도 함께 사라집니다.

### 기록에도 비용이 듭니다

우선순위가 같은 두 태스크가 `taskYIELD()`로 1만 번 서로 전환하는 시간을 쟀습니다. 단위는 25 MHz 타이머의 count입니다.

| 기록기 | 전환 하나 | 늘어난 비용 |
| --- | ---: | ---: |
| 없음 | 55 | |
| 이 글의 `trace_put()` | 77 | 22 (40%) |
| Percepio TraceRecorder 4.12.0, RingBuffer | 182 | 127 (231%) |

두 기록기는 남기는 내용이 달라, 이 표가 어느 쪽이 더 잘 만들었는지를 말해 주지는 않습니다. TraceRecorder는 전환마다 우선순위까지 남기고 Tracealyzer가 읽을 형식으로 저장합니다.

두 기록기 모두 켠 채로 잰 전환 시간은 제품의 전환 시간이 아닙니다. 다만 전체로 보면 작습니다. 이 프로그램에서는 1초에 3,149 × 22 ≈ 69,000 count, 곧 CPU의 0.3%입니다. 기록기를 끄고 돌려도 늦은 메시지는 3개, 최대 3,668 µs로 기록할 때(3,688 µs)와 거의 같았습니다. 이렇게 **기록기를 끈 판에서도 증상이 그대로인지** 확인해야 기록이 문제를 바꾸지 않았다고 말할 수 있습니다.

비율은 QEMU 명령 수 기준입니다. 캐시나 flash 대기가 있는 칩에서는 달라지므로 보드에서 다시 잽니다. 이 측정은 run-time stats를 켠 상태라 전환마다 타이머를 한 번 더 읽는 시간도 세 줄에 똑같이 들어 있습니다.

### 시각이 한 바퀴 돌 때

32비트 타이머는 25 MHz에서 171.8초, 168 MHz에서 25.6초면 0으로 돌아갑니다. 타이머가 실행 도중 한 바퀴 돌게 시작값을 바꿔 돌리면, 두 이벤트의 시각이 `0xffffb2d6` 다음에 `0x000010e4`로 찍힙니다. 그대로 빼면 −171.8초입니다. 32비트 부호 없는 뺄셈으로 이웃한 이벤트의 차이를 구해 더하면 맞는 시간이 나옵니다.

```python
ms += ((time - last) & 0xFFFFFFFF) / hz * 1000      # survives one wrap
```

이렇게 고친 스크립트는 시작값을 바꾼 기록에서도 같은 결과를 냈습니다. 단, 이웃한 두 이벤트 사이가 한 바퀴보다 짧아야 합니다. tick 이벤트가 있으면 걱정할 일이 없지만, tick을 기록하지 않거나 [tickless](/blog/embedded/rtos/practical-internals/part2-09-tickless)로 오래 자는 제품이라면 몇 바퀴를 돌았는지 알 수 없습니다. 이럴 때는 tick 수나 RTC 값을 이벤트로 가끔 남깁니다.

## 도구를 고르는 기준

직접 만든 기록기로 충분한 때도 많지만, 이벤트가 많아지면 눈으로 읽기 어렵고 실행 중에 계속 볼 수도 없습니다. 이때 쓰는 도구들은 무엇을 기록하느냐와 어떻게 꺼내느냐가 다릅니다. SystemView, ITM, ETM과 Tracealyzer의 화면은 돌려 보지 않았고, 소스와 문서로 확인한 내용입니다.

| 도구 | 알 수 있는 것 | 필요한 것 | 고를 때 |
| --- | --- | --- | --- |
| 직접 만든 기록기 | 내가 고른 이벤트 | RAM 수 KB, 디버거나 UART로 꺼내기 | 의심 가는 문제 하나, 제품에 남길 기록 |
| Tracealyzer(TraceRecorder) | 태스크, 큐, 인터럽트의 시간축과 통계 | 타깃 소스는 Apache-2.0, PC 프로그램은 연간 구독. 버퍼로 모으면 추가 핀 없음 | RTOS 전체를 팀이 함께 볼 때 |
| SystemView | 위와 비슷한 시간축 | 실시간 기록은 J-Link(추가 핀 없음), 또는 네트워크나 시리얼 연결. 상업적으로 쓰면 유료 | J-Link로 실행 중인 보드를 볼 때 |
| ITM + DWT | 코드가 쓴 값, 주기적으로 뽑은 PC(실행 중인 주소), 예외의 시작과 끝 | 이 하드웨어를 넣은 칩(Cortex-M3·M4·M7 등. 같은 코어라도 칩마다 다르고, Cortex-M0/M0+에는 ITM이 없음), SWO 핀 하나와 받는 프로브 | 인터럽트 흐름을 코드 수정 없이 볼 때 |
| ETM | 실행한 명령의 흐름 전체 | ETM이 들어 있는 칩, trace 핀과 전용 장비 또는 칩 안의 trace 버퍼(ETB), 같은 빌드의 ELF | 어떤 경로로 거기까지 갔는지 모를 때 |

ITM(Instrumentation Trace Macrocell)은 코드가 레지스터에 쓴 값을 칩 밖으로 내보내는 하드웨어입니다. DWT(Data Watchpoint and Trace)와 ETM(Embedded Trace Macrocell)은 코드를 넣지 않아도 CPU의 움직임을 기록합니다. ITM과 DWT의 기록은 SWO(Serial Wire Output) 핀으로 나옵니다.

늦은 메시지 같은 문제는 앞의 세 도구로 풉니다. 태스크와 큐를 아는 것은 커널에 들어간 매크로이기 때문입니다. ETM은 실행한 명령의 흐름을 보여 주지만, 내보내는 속도가 모자라면 중간이 빠지고 어느 태스크의 명령인지는 따로 알려 줘야 합니다([ARM DS·Lauterbach 글](/blog/embedded/performance-engineering/part5-06-arm-ds-lauterbach)의 "다른 질문에는 다른 기능을 씁니다" 절).

### Tracealyzer와 TraceRecorder

이벤트를 모으는 방법은 둘입니다. RAM에 담아 두고 멈춘 뒤 꺼내는 방식(snapshot, 여기서는 RingBuffer)과 실행 중에 계속 내보내는 방식(streaming)입니다. 가끔 나는 문제 하나를 잡을 때는 앞의 것으로 충분하고, 몇 시간을 지켜봐야 하면 뒤의 것을 씁니다.

TraceRecorder는 위와 같은 매크로를 정의해 이벤트를 모으는 타깃 쪽 소스입니다. QEMU에서 RingBuffer 방식으로 돌려 보니 기본값 10 KB 버퍼에 이름표 등을 더해 RAM을 13.6 KB 썼고, 전환 하나에 127 count가 더 들었습니다. 대신 태스크, 큐, 메모리 할당을 이미 다 알고 있고, 모은 데이터를 Tracealyzer가 그려 줍니다.

쓸 때 틀리기 쉬운 것은 초기화 순서입니다([`trcRecorder.h`](https://github.com/percepio/TraceRecorderSource/blob/Tz4/4.12/v4.12.0/include/trcRecorder.h#L129-L187)).

```c
if (xTraceEnable(TRC_START) != TRC_SUCCESS) {   /* before any xTaskCreate() or xQueueCreate() */
    /* report it: nothing will be recorded */
}
```

- 태스크나 큐를 만들기 전에 불러야 합니다.
- 시각에 쓰는 타이머가 먼저 돌고 있어야 합니다. 타이머가 늦게 준비되면 `xTraceInitialize()`를 앞에서 부르고, `xTraceEnable()`은 나중에 부릅니다.
- `TRC_START_AWAIT_HOST`는 streaming 방식 전용이고, PC에서 시작을 누를 때까지 타깃을 멈춥니다. 제품 코드에는 넣지 않습니다.

### SystemView

타깃 코드가 SEGGER의 RTT(Real-Time Transfer) 버퍼에 이벤트를 쓰면, J-Link가 CPU를 세우지 않고 디버그 포트로 그 RAM을 읽어 갑니다. 실행 중에 메모리를 읽을 수 있는 Cortex-M과 Renesas RX에서 이렇게 연속으로 기록합니다. 실행 중에 메모리를 읽을 수 없는 CPU는 버퍼가 찰 때까지, 또는 마지막 부분만 담아 두고 멈춘 뒤에 읽습니다. 저장한 파일은 J-Link나 보드 없이도 열립니다. 라이선스는 J-Link가 있느냐가 아니라 상업적으로 쓰느냐로 갈립니다([사용 설명서](https://doc.segger.com/UM08027_SystemView.html)의 Licensing 절).

초기화는 `SEGGER_SYSVIEW_Conf()`, 시작은 `SEGGER_SYSVIEW_Start()`입니다. FreeRTOS에 붙이는 방법과 버퍼 크기는 [RTOS 디버깅 기법](/blog/embedded/modern-recipes/part6-12-rtos-debugging)에, 구간을 재는 marker 함수는 [Bare-metal 프로파일링](/blog/embedded/performance-engineering/part5-07-baremetal-profiling)에 있습니다.

### ITM으로 보낼 때 기다리지 않기

ITM이 내보내는 일은 하드웨어가 하지만 레지스터에 쓰는 것은 CPU입니다. 보낼 자리가 없을 때 어떻게 할지는 코드가 정합니다.

CMSIS의 `ITM_SendChar()`는 ITM과 포트 0이 꺼져 있으면 바로 돌아오지만, 켜져 있으면 자리가 날 때까지 `while` 문으로 기한 없이 기다립니다([`core_cm4.h` 2172~2184행](https://github.com/ARM-software/CMSIS_6/blob/v6.1.0/CMSIS/Core/Include/core_cm4.h#L2172-L2184)). 전환 매크로나 인터럽트에 넣으면 그동안 다른 태스크도 실행되지 못합니다. 아래 함수는 한 번만 보고, 자리가 없으면 버립니다.

```c title="itm-try-putc.c"
#include <stdbool.h>
#include <stdint.h>
/* Include the actual device CMSIS header before compiling this source. */
bool itm_try_putc(uint8_t byte) {
    if ((ITM->TCR & ITM_TCR_ITMENA_Msk) == 0U ||
        (ITM->TER & 1U) == 0U || ITM->PORT[0].u32 == 0U)
        return false;
    ITM->PORT[0].u8 = byte;
    return true;
}
```

`false`를 받으면 잃은 개수를 세어 둡니다. 기다리면 타이밍이 바뀌고, 버리면 기록이 빕니다. 버리는 쪽을 골랐다면 버린 사실이 남아야 합니다. 자리를 확인한 뒤 쓰기 전에 다른 인터럽트가 그 자리를 채울 수도 있으므로, 태스크와 인터럽트에서 함께 부른다면 `trace_put()`처럼 확인과 쓰기를 PRIMASK로 묶습니다. TraceRecorder의 ITM 포트도 기본 설정에서는 자리가 날 때까지 기다린다고 적혀 있으므로([`trcStreamPort.c`](https://github.com/percepio/TraceRecorderSource/blob/Tz4/4.12/v4.12.0/streamports/ARM_ITM/trcStreamPort.c#L22-L42)) 붙이기 전에 확인합니다.

ITM을 켜는 순서와 SWO 속도 설정, RTT와의 비교는 [임베디드 Trace 비교](/blog/tools/debugging/embedded/chapter06-trace)에 있습니다.

## 제품에 남겨 둘 기록

개발실에서 재현되지 않는 문제라면 제품이 스스로 기록하고 있어야 합니다. 그렇다고 모든 이벤트를 남길 필요는 없습니다. 다음 기준으로 고릅니다.

- **무엇을**: 태스크 전환과 준비됨, 데드라인이 걸린 큐의 보냄과 받음, 오류를 처리하는 곳. 하나를 뺐을 때 "그때 누가 실행 중이었나"에 답할 수 없다면 남깁니다.
- **언제 멈출지**: 데드라인 초과, `configASSERT`, HardFault, watchdog이 리셋하기 전에 알려 주는 인터럽트(칩에 있을 때)입니다. 멈추지 않으면 원인이 덮어써집니다.
- **어디에**: 재시작해도 지워지지 않는 곳입니다. 이 글의 `trace`는 초기값이 있어 `.data`에 들어갑니다. 그래서 RAM과 같은 크기의 flash를 더 쓰고, 재시작하면 시작 코드가 초기값으로 덮어씁니다. 제품에서는 초기값을 빼고 시작 코드가 건드리지 않는 별도 섹션에 두거나 backup SRAM에 복사합니다. 별도 섹션에 두었다면 부팅할 때 지난 기록부터 꺼내고, 그 뒤에 `magic`, `hz`, `size`를 채우고 `head`를 0으로 만듭니다. Cortex-M7에서 데이터 캐시를 켰다면 멈출 때 버퍼를 메모리로 내려 씁니다(clean). 별도 섹션에 두고 리셋 뒤에 이어 쓰는 코드는 [임베디드 로깅 시스템 설계](/blog/embedded/modern-recipes/part10-11-logging-system)에, 다음 부팅에서 읽어 해석하는 과정은 [포스트모템 분석](/blog/embedded/modern-recipes/part10-12-postmortem-analysis)에 있습니다.
- **함께 남길 것**: 잃은 개수, 타이머 주파수, 펌웨어 버전. 버전이 없으면 태스크 번호와 이벤트 종류를 다른 빌드의 뜻으로 읽게 됩니다.

기록기를 켠 채 출고한다면 응답 시간도 켠 상태로 잽니다. 끈 빌드로 잰 값은 그 제품의 값이 아닙니다. 가장 급한 인터럽트도 `trace_put()`이 도는 동안만큼 늦어집니다.

기록에는 사용자 데이터를 넣지 않습니다. 이 글의 기록기는 큐 번호와 쌓인 개수만 남기고 메시지 내용은 남기지 않습니다. 디버깅하다가 문자열이나 패킷 앞부분을 이벤트에 넣으면 비밀번호나 키가 RAM에 오래 남고, 장애 보고서에 실려 밖으로 나갑니다. 내용이 필요하면 길이나 순번으로 대신합니다. 버퍼를 꺼내는 통로인 디버그 포트와 덤프 명령도 제품에서는 인증한 사람만 쓰게 막습니다.

## 증상에서 도구까지

1. **증상을 숫자로 만듭니다.** 보낸 시각과 받은 시각의 차이를 재고, 기준을 넘은 개수를 셉니다.
2. **합계로 큰 원인을 거릅니다.** run-time stats에서 한 태스크가 CPU를 거의 다 쓴다면 거기서 끝납니다. CPU가 남는데도 늦으면 다음으로 갑니다.
3. **네 가지를 기록합니다.** 태스크 전환, 준비됨, 문제가 된 큐의 보냄과 받음, 인터럽트의 시작과 끝입니다. 기준을 넘은 순간 기록을 멈춥니다.
4. **잃은 개수와 구간을 확인합니다.** 원인이 시작되는 지점이 없으면 버퍼를 키우거나 이벤트를 줄입니다.
5. **보냄, 준비됨, 받음 가운데 어디가 벌어졌는지 봅니다.** 앞의 표에서 원인을 고르고, 확인할 이벤트를 하나 더해 다시 기록합니다.
6. **고친 뒤 같은 기록을 다시 남깁니다.** 기록기를 끈 판에서도 증상이 사라졌는지 봅니다.

3번에서 이벤트를 직접 고르기 어렵거나 태스크가 수십 개라면 Tracealyzer나 SystemView를 씁니다. 5번에서 태스크는 찾았는데 그 안의 어느 코드가 오래 걸리는지 모르겠다면 DWT의 PC 샘플을, 어떤 경로로 거기에 갔는지까지 필요하면 ETM을 씁니다.

## 직접 돌려 보기

Arm GNU Toolchain과 QEMU 11 이상, Python 3가 필요합니다. semihosting으로 파일을 쓰므로 newlib(`rdimon.specs`)이 함께 들어 있는 배포판이어야 합니다. 아래 파일과 본문의 `trace.c`, `runtime-snapshot.c`를 한 폴더에 두고 실행합니다.

```bash
git clone --depth 1 --branch V11.2.0 https://github.com/FreeRTOS/FreeRTOS-Kernel.git
chmod +x run.sh percepio.sh
./run.sh -DSTATS && python3 decode.py trace.bin
python3 decode.py trace.bin 780 784.07
```

프로그램은 1초어치를 돌린 뒤 스스로 끝납니다. 나머지 실험은 옵션만 다릅니다.

| 명령 | 실험 |
| --- | --- |
| `./run.sh -DTRACE=2` | 스케줄러를 멈추는 이벤트까지 기록 |
| `./run.sh -DSTORE=FIXED` | 고친 프로그램 |
| `./run.sh -DSTORE=PRIORITY` | `store`의 우선순위를 5로 |
| `./run.sh -DSTORE=CRITICAL` | critical section으로 감싸기 |
| `./run.sh -DUART_LOG` | 태스크마다 한 줄 출력 |
| `./run.sh -DTRACE=0` | 기록기 끄기 |
| `./run.sh -DTRACE_EVENTS=128u` | 버퍼 1 KB |
| `./run.sh -DTRACE_EVENTS=128u -DON_LATE=trace_freeze` | 1 KB, 늦으면 멈춤 |
| `./run.sh "-DCLOCK_START=US(500000)"` | 0.5초 뒤 타이머가 한 바퀴 |
| `APP=bench.c ./run.sh -DTRACE=0`(또는 `1`) | 전환 비용 |
| `./percepio.sh` | TraceRecorder의 전환 비용 |

기록이 나오지 않고 `ASSERT`가 보이면 그 줄 번호부터 봅니다. `trace.bin`이 이전 실행의 것인지도 확인합니다. `-DTRACE=0`은 새 파일을 만들지 않습니다.

<details>
<summary>설정과 매크로 — FreeRTOSConfig.h, trace.h</summary>

```c title="FreeRTOSConfig.h"
#ifndef FREERTOS_CONFIG_H
#define FREERTOS_CONFIG_H
#include <stdint.h>

#define configCPU_CLOCK_HZ                      25000000UL
#define configTICK_RATE_HZ                      1000
#define configTICK_TYPE_WIDTH_IN_BITS           TICK_TYPE_WIDTH_32_BITS
#define configUSE_PREEMPTION                    1
#define configUSE_TIME_SLICING                  0
#define configUSE_PORT_OPTIMISED_TASK_SELECTION 1
#define configMAX_PRIORITIES                    8
#define configMINIMAL_STACK_SIZE                256
#define configTOTAL_HEAP_SIZE                   (32 * 1024)
#define configMAX_TASK_NAME_LEN                 12
#define configUSE_IDLE_HOOK                     0
#define configUSE_TICK_HOOK                     0
#define configCHECK_FOR_STACK_OVERFLOW          0
#define configKERNEL_INTERRUPT_PRIORITY         255
#define configMAX_SYSCALL_INTERRUPT_PRIORITY    (5 << 5)
#define INCLUDE_vTaskDelay                      1
#define INCLUDE_vTaskSuspend                    1

void lab_assert(const char *file, int line);
#define configASSERT(x) do { if (!(x)) lab_assert(__FILE__, __LINE__); } while (0)

#define vPortSVCHandler     SVC_Handler
#define xPortPendSVHandler  PendSV_Handler
#define xPortSysTickHandler SysTick_Handler

/* TIMER1 counts down from 2^32 - 1 at 25 MHz: one wrap takes 171.8 s. */
#define TIMER1_VALUE (*(volatile uint32_t *)0x40001004)
static inline uint32_t now(void) { return ~TIMER1_VALUE; }

#define configUSE_TRACE_FACILITY                1   /* task and queue numbers */
#define configGENERATE_RUN_TIME_STATS           1
#define portCONFIGURE_TIMER_FOR_RUN_TIME_STATS()
#define portGET_RUN_TIME_COUNTER_VALUE()        now()

#ifdef PERCEPIO
#include "trcRecorder.h"
#else
#include "trace.h"
#endif
#endif
```

```c title="trace.h"
#ifndef TRACE_H
#define TRACE_H
#include <stdint.h>

enum trace_type { T_RUN = 1, T_READY, T_SEND, T_FULL, T_RECV,
                  T_ISR, T_ISR_END, T_SUSPEND, T_RESUME };

void trace_put(unsigned type, unsigned id, unsigned arg);
void trace_name(unsigned id, const char *name);
void trace_freeze(void);
void trace_save(const char *path);

static inline unsigned trace_irq(void)      /* exception number, 0 in a task */
{
    uint32_t ipsr;
    __asm volatile("mrs %0, ipsr" : "=r"(ipsr));
    return ipsr;
}

#ifndef TRACE
#define TRACE 1
#endif
#if TRACE
/* The kernel expands these inside tasks.c, queue.c and port.c. */
#define traceTASK_CREATE(tcb)     trace_name((tcb)->uxTCBNumber, (tcb)->pcTaskName)
#define traceTASK_SWITCHED_IN()   trace_put(T_RUN, pxCurrentTCB->uxTCBNumber, 0)
#define traceMOVED_TASK_TO_READY_STATE(tcb) trace_put(T_READY, (tcb)->uxTCBNumber, 0)

#define QUEUE_EVENT(type, q)      trace_put(type, (q)->uxQueueNumber, (q)->uxMessagesWaiting)
#define traceQUEUE_SEND(q)                 QUEUE_EVENT(T_SEND, q)
#define traceQUEUE_SEND_FROM_ISR(q)        QUEUE_EVENT(T_SEND, q)
#define traceQUEUE_SEND_FAILED(q)          QUEUE_EVENT(T_FULL, q)
#define traceQUEUE_SEND_FROM_ISR_FAILED(q) QUEUE_EVENT(T_FULL, q)
#define traceQUEUE_RECEIVE(q)              QUEUE_EVENT(T_RECV, q)

#define traceISR_ENTER()             trace_put(T_ISR, trace_irq(), 0)
#define traceISR_EXIT()              trace_put(T_ISR_END, trace_irq(), 0)
#define traceISR_EXIT_TO_SCHEDULER() trace_put(T_ISR_END, trace_irq(), 1)
#endif
#if TRACE > 1   /* second recording: who stopped the scheduler? */
#define traceENTER_vTaskSuspendAll()  trace_put(T_SUSPEND, 0, 0)
#define traceENTER_xTaskResumeAll()   trace_put(T_RESUME, 0, 0)
#endif
#endif
```

</details>

<details>
<summary>프로그램 — lab.c</summary>

```c title="lab.c"
#include <stdbool.h>
#include <stdio.h>
#include <unistd.h>
#include "FreeRTOS.h"
#include "task.h"
#include "queue.h"

enum { FIXED, SUSPEND, CRITICAL, PRIORITY };    /* what store does to control */
#ifndef STORE
#define STORE SUSPEND
#endif
#ifndef SAMPLES
#define SAMPLES 100
#endif
#ifndef ON_LATE
#define ON_LATE()                               /* e.g. trace_freeze() */
#endif
#ifndef CLOCK_START
#define CLOCK_START 0xffffffffu                 /* now() starts at 0 */
#endif
#define US(n) ((n) * 25u)                       /* 25 MHz timer counts */

struct timer { volatile uint32_t ctrl, value, reload, intclear; };
#define TIMER0 ((struct timer *)0x40000000)     /* the "sensor", every 10 ms */
#define TIMER1 ((struct timer *)0x40001000)     /* now() */

struct sample { uint32_t number, sent; };
static QueueHandle_t samples;
static int tables[2][8];
static int *volatile settings = tables[0];
static volatile int sink;

bool report_runtime_snapshot(void);
void report_task_stat(const TaskStatus_t *task, configRUN_TIME_COUNTER_TYPE total)
{
    unsigned long permille = task->ulRunTimeCounter / (total / 1000);
    printf("  %-8s %2lu.%lu%%\n", task->pcTaskName, permille / 10, permille % 10);
}

static void burn(uint32_t us)                   /* CPU work, not waiting */
{
    uint32_t n = us * 125 / 8;                  /* 2 instructions, 64 ns */
    __asm volatile("1: subs %0, #1\n bne 1b" : "+r"(n) :: "cc");
}
#ifdef UART_LOG
#define UART0_DATA (*(volatile uint32_t *)0x40004000)
static void say(const char *s)                  /* polling UART, 115200 baud */
{
    for (; *s; s++) {
        uint32_t t = now();
        UART0_DATA = *s;
        while (now() - t < US(1000000) / 11520) {}  /* 10 bits on the wire */
    }
}
#else
#define say(s) ((void)0)
#endif

void TIMER0_Handler(void)
{
    static uint32_t number;
    BaseType_t woken = pdFALSE;
    traceISR_ENTER();
    TIMER0->intclear = 1;
    struct sample s = { ++number, now() };
    xQueueSendFromISR(samples, &s, &woken);
    portYIELD_FROM_ISR(woken);
}

static void control(void *arg)                  /* priority 3 */
{
    struct sample s;
    uint32_t late = 0, worst = 0;
    (void)arg;
    for (int i = 0; i < SAMPLES; i++) {
        xQueueReceive(samples, &s, portMAX_DELAY);
        uint32_t wait = now() - s.sent;
        if (wait > worst) worst = wait;
        if (wait > US(1000)) { late++; ON_LATE(); }
        say("control\r\n");
        burn(300);
    }
    trace_freeze();
    TIMER0->ctrl = 0;
    printf("samples %d, later than 1 ms: %lu, worst %lu us\n", SAMPLES,
           (unsigned long)late, (unsigned long)worst / 25);
#ifdef STATS
    report_runtime_snapshot();
#endif
#if TRACE
    trace_save("trace.bin");
#endif
    fflush(stdout);
    _exit(0);
}
static void net(void *arg)                      /* priority 4 */
{
    (void)arg;
    for (;;) {
        vTaskDelay(7);
        const int *table = settings;
        for (int i = 0; i < 8; i++) sink += table[i];
        say("net\r\n");
        burn(600);
    }
}
static void rebuild(int *table)                 /* 4 ms of CPU time */
{
    for (int i = 0; i < 8; i++) { table[i]++; burn(500); }
}
static void store(void *arg)                    /* priority 1 */
{
    (void)arg;
    for (;;) {
        vTaskDelay(83);
        say("store\r\n");
        if (STORE == FIXED) {
            int *next = settings == tables[0] ? tables[1] : tables[0];
            rebuild(next);                      /* nobody reads this copy yet */
            portMEMORY_BARRIER();               /* finish the table first */
            settings = next;                    /* one word: old table or new */
            continue;
        }
        if (STORE == SUSPEND) vTaskSuspendAll();    /* net must not see */
        if (STORE == CRITICAL) taskENTER_CRITICAL();    /* half a table */
        rebuild(settings);
        if (STORE == CRITICAL) taskEXIT_CRITICAL();
        if (STORE == SUSPEND) xTaskResumeAll();
    }
}

int main(void)
{
    TIMER1->reload = 0xffffffffu;
    TIMER1->value = CLOCK_START;
    TIMER1->ctrl = 1;
    samples = xQueueCreate(4, sizeof(struct sample));
    vQueueSetQueueNumber(samples, 1);
    xTaskCreate(control, "control", 2048, NULL, 3, NULL);
    xTaskCreate(net, "net", 256, NULL, 4, NULL);
    xTaskCreate(store, "store", 256, NULL, STORE == PRIORITY ? 5 : 1, NULL);
    *(volatile uint8_t *)0xE000E408 = 6 << 5;   /* IRQ 8 may call the kernel */
    *(volatile uint32_t *)0xE000E100 = 1u << 8;
    TIMER0->reload = TIMER0->value = US(10000) - 1;
    TIMER0->ctrl = 9;                           /* enable + interrupt */
    vTaskStartScheduler();
    return 0;
}
```

</details>

<details>
<summary>시작 코드, 링커 스크립트, 빌드 — startup.c, mps2.ld, run.sh</summary>

QEMU가 ELF의 `.data`를 RAM에 바로 올리고 `.bss`는 0으로 시작하므로 복사 코드를 뺐습니다. 실제 보드에는 쓸 수 없습니다.

```c title="startup.c"
#include <stdio.h>
#include <unistd.h>
#include <stdint.h>

extern int main(void);
extern void initialise_monitor_handles(void);
extern void SVC_Handler(void), PendSV_Handler(void), SysTick_Handler(void);
extern void TIMER0_Handler(void) __attribute__((weak));
extern uint32_t stack_top[];

void lab_assert(const char *file, int line)
{
    printf("ASSERT %s:%d\n", file, line);
    fflush(stdout);
    _exit(1);
}
static void fault(void) { lab_assert("fault", 0); }
void reset(void)
{
    initialise_monitor_handles();       /* printf and fopen over semihosting */
    main();
    for (;;) {}
}
typedef void (*vector_t)(void);
__attribute__((section(".vectors"), used))
const vector_t vectors[16 + 32] = {
    (vector_t)stack_top, reset, fault, fault, fault, fault, fault,
    [11] = SVC_Handler, [14] = PendSV_Handler, [15] = SysTick_Handler,
    [16 + 8] = TIMER0_Handler,
};
```

```text title="mps2.ld"
ENTRY(reset)
SECTIONS {
  .text 0x00000000 : { KEEP(*(.vectors)) *(.text* .rodata* .ARM.*) }
  .data 0x20000000 : { *(.data*) }
  .bss : { *(.bss* COMMON) . = ALIGN(8); end = .; }
  stack_top = 0x20400000;
}
```

```bash title="run.sh"
#!/bin/bash
# usage: ./run.sh [compiler flags]     bench: APP=bench.c ./run.sh
set -e
K=FreeRTOS-Kernel P=$K/portable/GCC/ARM_CM3
arm-none-eabi-gcc -mcpu=cortex-m3 -mthumb -O2 -g -Wall -Wextra "$@" \
  -I. -I$K/include -I$P --specs=rdimon.specs -nostartfiles -T mps2.ld \
  startup.c ${APP:-lab.c runtime-snapshot.c} trace.c \
  $K/tasks.c $K/queue.c $K/list.c $P/port.c $K/portable/MemMang/heap_4.c -o lab.elf
qemu-system-arm -M mps2-an385 -icount shift=5 -display none \
  -semihosting-config enable=on,target=native -kernel lab.elf
```

</details>

<details>
<summary>기록을 푸는 스크립트 — decode.py</summary>

```python title="decode.py"
"""Read trace.bin.  usage: decode.py trace.bin [from_ms to_ms]"""
import struct
import sys

RUN, READY, SEND, FULL, RECV, ISR, ISR_END, SUSPEND, RESUME = range(1, 10)
data = open(sys.argv[1], "rb").read()
magic, hz, size, head = struct.unpack_from("<4s3I", data)
assert magic == b"TRC1", "not a trace file"
names = [data[16 + 12 * i:28 + 12 * i].split(b"\0")[0].decode() for i in range(16)]
names = {i: n for i, n in enumerate(names) if n}
irqs = {15: "tick ISR", 24: "sensor ISR"}

# Oldest event first. If head passed size, the oldest head - size are gone.
events, ms, last = [], 0.0, None
for n in range(max(0, head - size), head):
    time, kind, who, arg = struct.unpack_from("<IBBH", data, 208 + 8 * (n % size))
    if last is not None:
        ms += ((time - last) & 0xFFFFFFFF) / hz * 1000      # survives one wrap
    last = time
    events.append((ms, kind, who, arg))
print(f"{len(events)} events in {ms:.1f} ms, {head - len(events)} older events lost")

task, isr = "?", []                 # unknown until the first RUN event
queue, waits, cpu, before = [], [], {}, 0.0
lines, sensor = [], []
for ms, kind, who, arg in events:
    owner = isr[-1] if isr else task
    cpu[owner] = cpu.get(owner, 0) + ms - before    # who had the CPU so far
    before = ms
    if kind == RUN:
        task = names.get(who, f"task {who}")
        text = f"{task} runs"
    elif kind == READY:
        text = names.get(who, f"task {who}") + " is ready"
    elif kind in (SEND, FULL):
        text = f"send, {arg} waiting before" + (" -> FULL" if kind == FULL else "")
        if kind == SEND and who == 1:                   # the queue we follow
            queue = [None] * (arg - len(queue)) + queue
            queue.append((ms, dict(cpu)))
    elif kind == RECV:
        text = f"{task} receives"
        if who == 1 and queue and (sent := queue.pop(0)):
            used = {k: v - sent[1].get(k, 0) for k, v in cpu.items()}
            waits.append((ms - sent[0], sent[0], used))
    elif kind == ISR:
        isr.append(irqs.get(who, f"exception {who}"))
        text = f"{isr[-1]} enters"
        if who == 24:
            sensor.append(ms)
    elif kind == ISR_END:
        text = (isr.pop() if isr else "ISR") + " exits" + (", wants a switch" if arg else "")
    else:
        text = f"{task} " + ("suspends" if kind == SUSPEND else "resumes") + " the scheduler"
    lines.append((ms, owner, text))

if len(sys.argv) == 4:
    lo, hi = float(sys.argv[2]), float(sys.argv[3])
    print("      ms  CPU         event")
    for ms, owner, text in lines:
        if lo <= ms <= hi:
            print(f"{ms:8.3f}  {owner:<10}  {text}")
else:
    gaps = [b - a for a, b in zip(sensor, sensor[1:])]
    if gaps:
        print(f"sensor ISR every {min(gaps):.3f} to {max(gaps):.3f} ms")
    print(f"{len(waits)} messages, {sum(w[0] > 1 for w in waits)} waited more than 1 ms")
    for wait, sent, used in sorted(waits, key=lambda w: -w[0])[:4]:
        shares = sorted(((v, k) for k, v in used.items() if v > 0.0005), reverse=True)
        print(f"  sent at {sent:8.3f} ms, waited {wait:.3f} ms: "
              + ", ".join(f"{k} {v:.3f}" for v, k in shares))
```

</details>

<details>
<summary>비용 측정 — bench.c, trc-port.h, percepio.sh</summary>

QEMU는 TraceRecorder가 기본으로 쓰는 DWT cycle counter를 흉내 내지 않습니다. 그래서 `trc-port.h`가 타이머를 바꿔 끼웁니다.

```c title="bench.c"
/* What does a recorder cost? Two tasks hand the CPU to each other. */
#include <stdio.h>
#include <unistd.h>
#include "FreeRTOS.h"
#include "task.h"

#define YIELDS 5000                             /* per task */
#define TIMER1 ((volatile uint32_t *)0x40001000)
static uint32_t start, running = 2;

static void pingpong(void *arg)
{
    (void)arg;
    if (start == 0) start = now();
    for (int i = 0; i < YIELDS; i++) taskYIELD();
    if (--running == 0) {
        uint32_t used = now() - start;
        printf("%lu counts per switch\n", (unsigned long)used / (2 * YIELDS));
        fflush(stdout);
        _exit(0);
    }
    vTaskSuspend(NULL);
}
int main(void)
{
    TIMER1[2] = TIMER1[1] = 0xffffffffu;        /* reload, value */
    TIMER1[0] = 1;
#ifdef PERCEPIO
    configASSERT(xTraceEnable(TRC_START) == TRC_SUCCESS);
#else
    uint32_t t = now();
    for (int i = 0; i < 1000; i++) trace_put(T_RUN, 0, 0);
    printf("%lu counts per trace_put, ", (unsigned long)(now() - t) / 1000);
#endif
    xTaskCreate(pingpong, "a", 2048, NULL, 2, NULL);
    xTaskCreate(pingpong, "b", 2048, NULL, 2, NULL);
    vTaskStartScheduler();
    return 0;
}
```

```c title="trc-port.h"
/* TraceRecorder "application defined" port: TIMER1 instead of DWT. */
#include <stdint.h>
#define TRC_HWTC_TYPE          TRC_FREE_RUNNING_32BIT_INCR
#define TRC_HWTC_COUNT         now()
#define TRC_HWTC_PERIOD        0
#define TRC_HWTC_DIVISOR       1
#define TRC_HWTC_FREQ_HZ       configCPU_CLOCK_HZ
#define TRC_IRQ_PRIORITY_ORDER 0
#define TRC_PORT_SPECIFIC_INIT()
#define TRACE_ALLOC_CRITICAL_SECTION() uint32_t TRACE_ALLOC_CRITICAL_SECTION_NAME;
#define TRACE_ENTER_CRITICAL_SECTION() \
    __asm volatile("mrs %0, primask\n cpsid i" \
                   : "=r"(TRACE_ALLOC_CRITICAL_SECTION_NAME) :: "memory")
#define TRACE_EXIT_CRITICAL_SECTION() \
    __asm volatile("msr primask, %0" \
                   :: "r"(TRACE_ALLOC_CRITICAL_SECTION_NAME) : "memory")
```

```bash title="percepio.sh"
#!/bin/bash
# The same ping-pong benchmark with Percepio's recorder in its RingBuffer mode.
set -e
T=TraceRecorderSource C=percepio-config
[ -d $T ] || git clone -q --depth 1 --branch Tz4/4.12/v4.12.0 \
  https://github.com/percepio/TraceRecorderSource.git
mkdir -p $C
sed -e 's/^#error "Trace Recorder.*/#include "trc-port.h"/' \
    -e 's/TRC_HARDWARE_PORT_NOT_SET/TRC_HARDWARE_PORT_APPLICATION_DEFINED/' \
    $T/config/trcConfig.h > $C/trcConfig.h
sed 's/ FREERTOS_VERSION_NOT_SET/ TRC_FREERTOS_VERSION_11_1_0/' \
    $T/kernelports/FreeRTOS/config/trcKernelPortConfig.h > $C/trcKernelPortConfig.h
cp $T/streamports/RingBuffer/config/trcStreamPortConfig.h $C
APP="bench.c $(echo $T/trc*.c) $T/kernelports/FreeRTOS/trcKernelPort.c
     $T/streamports/RingBuffer/trcStreamPort.c" \
  ./run.sh -DPERCEPIO -w -I$C -I$T/include -I$T/kernelports/FreeRTOS/include \
  -I$T/streamports/RingBuffer/include
```

</details>

## 정리

- 늦은 메시지의 원인은 받는 태스크가 아니라 보냄과 받음 사이에 CPU를 쓴 코드에 있습니다. 여기서는 우선순위가 가장 낮은 `store`였습니다.
- 보냄, 준비됨, 받음을 따로 남기면 우선순위, 멈춘 스케줄러, 막힌 인터럽트를 가를 수 있습니다.
- 잃은 개수가 없는 기록은 "아무 일도 없었다"는 증거가 되지 못합니다. 버퍼를 키우기 전에 문제가 생긴 순간 멈추게 합니다.
- 기록기는 커널 API를 부르지도, 기다리지도 않습니다. ITM으로 보낼 때도 같습니다.

이 글로 스케줄러를 다룬 Part 2를 마칩니다. 범인이었던 `vTaskSuspendAll()`은 critical section을 대신하는 도구 하나일 뿐입니다. 다음 [3-01](/blog/embedded/rtos/practical-internals/part3-01-critical-section)에서는 공유 데이터를 지키는 방법마다 무엇을 막고 무엇을 막지 않는지 비교합니다.

## 근거 자료

- FreeRTOS-Kernel V11.2.0: [tasks.c](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c)(전환, 준비됨, 스케줄러 멈춤), [queue.c](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/queue.c)(큐 매크로가 불리는 곳), [FreeRTOS.h](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/FreeRTOS.h#L617)(빈 기본 정의), [ARM_CM3 포트](https://github.com/FreeRTOS/FreeRTOS-Kernel/tree/V11.2.0/portable/GCC/ARM_CM3)
- Percepio: [TraceRecorderSource v4.12.0](https://github.com/percepio/TraceRecorderSource/tree/Tz4/4.12/v4.12.0)(초기화 순서, RingBuffer와 ITM 포트, `LICENSE.md`), [FreeRTOS 시작 가이드](https://percepio.com/getstarted/latest/html/freertos.html)(버퍼로 모아 읽는 방법), [Tracealyzer 라이선스](https://percepio.com/tracealyzer/licensing/)(2026-12 확인)
- SEGGER [SystemView User Guide](https://doc.segger.com/UM08027_SystemView.html) UM08027, 소프트웨어 4.12: 필요한 자원, 지원 CPU, 기록 방식, 라이선스
- Arm CMSIS 6.1.0 [core_cm4.h](https://github.com/ARM-software/CMSIS_6/blob/v6.1.0/CMSIS/Core/Include/core_cm4.h#L2163-L2184): `ITM_SendChar()`
- QEMU v11.2.0: [mps2.c](https://gitlab.com/qemu-project/qemu/-/blob/v11.2.0/hw/arm/mps2.c), [cmsdk-apb-timer.c](https://gitlab.com/qemu-project/qemu/-/blob/v11.2.0/hw/timer/cmsdk-apb-timer.c)(타이머), [cmsdk-apb-uart.c](https://gitlab.com/qemu-project/qemu/-/blob/v11.2.0/hw/char/cmsdk-apb-uart.c)(전송 시간이 없는 UART)

## 관련 항목

- [2-10: Scheduler Latency 측정](/blog/embedded/rtos/practical-internals/part2-10-scheduler-latency) — 깨움부터 실행까지의 시간을 구간으로 나눠 재는 방법
- [3-01: Critical Section](/blog/embedded/rtos/practical-internals/part3-01-critical-section) — 이 글의 세 가지 막는 방법이 각각 무엇을 막는지
- [3-04: Priority Inversion](/blog/embedded/rtos/practical-internals/part3-04-priority-inversion) — 낮은 태스크가 높은 태스크를 늦추는 또 다른 경우
- [Performance Engineering 5-07: Bare-metal 프로파일링](/blog/embedded/performance-engineering/part5-07-baremetal-profiling) — DWT, GPIO로 구간 하나의 시간을 재는 방법
- [Embedded Debugging 6장: Trace 비교](/blog/tools/debugging/embedded/chapter06-trace) — RTT, SWO, UART 가운데 꺼내는 통로 고르기
