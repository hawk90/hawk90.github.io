---
title: "RTOS-aware 디버깅과 임베디드 트러블슈팅 — Task·Stack·Fault 분석"
slug: "tools/debugging/embedded/chapter07-rtos-troubleshooting"
date: 2026-05-26T09:07:00
description: "FreeRTOS 펌웨어가 멈췄을 때 어느 task가 무엇을 기다리는지, HardFault가 어느 task의 어느 줄에서 났는지 찾습니다. 스택 오버플로로 디버거 화면을 믿을 수 없는 경우도 가려냅니다."
tags: [rtos, freertos, zephyr, hardfault, mpu, troubleshooting, embedded]
series: "Embedded Debugging"
seriesOrder: 7
draft: false
topics: ["tools", "tools/debugging"]
---

센서 값이 어느 순간부터 올라오지 않습니다. 디버거로 CPU를 멈추고 `backtrace`를 치면 idle task만 보입니다. 센서를 읽던 task는 어디로 갔을까요? 이 장은 이렇게 멈춘 FreeRTOS 펌웨어에서 문제의 task와 코드 줄을 찾습니다.

멈춘 직후 PC(Program Counter)가 어디인지에 따라 할 일이 갈립니다.

| 멈춘 곳 | 뜻 | 볼 절 |
|------|-----|-----|
| idle task나 다른 task | CPU는 정상이고 task 하나가 기다리는 중 | [어느 task가 무엇을 기다리나](#어느-task가-무엇을-기다리나) |
| fault 핸들러 | 잘못된 명령이나 접근으로 예외가 남 | [fault는 어느 줄에서 났나](#fault는-어느-줄에서-났나) |
| 오버플로 hook, 또는 task 이름이 깨져 보임 | 스택이 넘쳐 커널 변수까지 덮었을 수 있음 | [화면을 믿으면 안 될 때](#화면을-믿으면-안-될-때) |

## 어느 task가 무엇을 기다리나

지금 돌지 않는 task의 레지스터는 그 task의 스택에 저장되어 있습니다. 커널은 task마다 TCB(Task Control Block)를 두고 저장된 스택 위치, 이름, 우선순위를 적습니다. TCB들은 Ready, Delayed, Suspended 같은 리스트에 매달려 있습니다. 그러니 멈춘 상태에서 이 리스트를 따라가면 모든 task를 볼 수 있습니다.

아래 `tasks` 명령은 그 일을 하는 GDB Python 스크립트입니다. CPU를 멈춘 다음 `source tasks.py`로 읽고 `tasks`를 칩니다. GDB가 Python을 지원해야 하므로 `python print(1)`이 1을 찍는지 먼저 봅니다. Arm 툴체인 14.2의 `arm-none-eabi-gdb`는 지원하지 않아 `import`가 없는 명령이라고 합니다. 그럴 때는 `gdb-multiarch`처럼 Python이 들어간 GDB를 씁니다. 또 보드에 올린 것과 같은 빌드의 심볼 있는 ELF를 열어 둬야 합니다.

<details>
<summary><code>tasks.py</code> — FreeRTOS task 목록을 출력하는 GDB 명령</summary>

```python title="tasks.py"
import gdb

FP_PORT = False      # True for ARM_CM4F and ARM_CM7, which also save EXC_RETURN
FILL = 0xA5A5A5A5    # tskSTACK_FILL_BYTE, four times

def var(name):
    symbol = gdb.lookup_static_symbol(name) or gdb.lookup_global_symbol(name)
    value = symbol.value() if symbol else None
    return None if value is None or value.is_optimized_out else value

def tasks_in(lst):
    end = lst['xListEnd'].address
    item = lst['xListEnd']['pxNext']
    for _ in range(min(int(lst['uxNumberOfItems']), 100)):   # a broken list must not loop forever
        if int(item) == int(end):
            break
        yield item['pvOwner'].cast(gdb.lookup_type('TCB_t').pointer())
        item = item['pxNext']

def word(address):
    return int(address.cast(gdb.lookup_type('unsigned int').pointer()).dereference())

def saved_pc(tcb):
    top = tcb['pxTopOfStack']
    skip = 8                                             # r4-r11
    if FP_PORT:
        skip = 9 if word(top + 8) & 0x10 else 25         # + EXC_RETURN, + s16-s31
    return word(top + skip + 6)

def free_words(tcb):
    count = 0
    while count < 4096 and word(tcb['pxStack'] + count) == FILL:
        count += 1
    return count

def event_list(tcb):
    item = tcb['xEventListItem']
    # FreeRTOS.h renames this field unless configENABLE_BACKWARD_COMPATIBILITY is 0
    names = [field.name for field in item.type.fields()]
    return int(item['pvContainer' if 'pvContainer' in names else 'pxContainer'])

def waits_for(tcb):
    where = event_list(tcb)
    if where == 0:
        waiting = tcb['ucNotifyState']
        slots = range(waiting.type.range()[1] + 1)
        return 'notification' if any(int(waiting[i]) == 1 for i in slots) else ''
    registry = var('xQueueRegistry')
    for i in range(registry.type.range()[1] + 1 if registry is not None else 0):
        if int(registry[i]['xHandle']) == 0:
            continue
        queue = registry[i]['xHandle'].dereference()
        name = registry[i]['pcQueueName'].string()
        if int(queue['xTasksWaitingToSend'].address) == where:
            return f'space in {name}'
        if int(queue['xTasksWaitingToReceive'].address) == where:
            if int(queue['pcHead']) != 0:                # only a mutex has pcHead == NULL
                return f'data in {name}'
            holder = queue['u']['xSemaphore']['xMutexHolder']
            if int(holder) == 0:
                return f'mutex {name}, held by nobody'
            holder = holder.cast(gdb.lookup_type('TCB_t').pointer())
            return f"mutex {name}, held by {holder['pcTaskName'].string()}"
    return f'unregistered object, list {where:#x}'

class Tasks(gdb.Command):
    """List FreeRTOS tasks: state, free stack words, saved PC, what they wait for."""

    def __init__(self):
        super().__init__('tasks', gdb.COMMAND_STATUS)

    def invoke(self, arg, from_tty):
        ready = var('pxReadyTasksLists')
        lists = [('Ready', ready[i]) for i in range(ready.type.range()[1] + 1)]
        lists += [('Blocked', var('xDelayedTaskList1')), ('Blocked', var('xDelayedTaskList2')),
                  ('Suspended', var('xSuspendedTaskList')),
                  ('Deleted', var('xTasksWaitingTermination'))]
        current = int(var('pxCurrentTCB'))
        pending = var('xPendingReadyList')
        seen = set()
        for state, lst in lists:
            for tcb in tasks_in(lst) if lst is not None else ():
                seen.add(int(tcb))
                shown, where, reason = state, '', ''
                if int(tcb) == current:
                    shown = 'Running'
                else:
                    where = gdb.execute(f'info symbol {saved_pc(tcb):#x}', to_string=True)
                    where = where.split(' in section')[0].strip()
                    if pending is not None and event_list(tcb) == int(pending.address):
                        shown = 'Ready'                  # woken while the scheduler was suspended
                    else:
                        reason = waits_for(tcb)
                        if state == 'Suspended' and reason:
                            shown = 'Blocked'            # waits without a timeout
                print(f"{tcb['pcTaskName'].string():9}{shown:10}prio {int(tcb['uxPriority'])}  "
                      f"free {free_words(tcb):4}  {where:30}{reason}".rstrip())
        print(f"{len(seen)} different tasks listed, kernel counts {int(var('uxCurrentNumberOfTasks'))}")
        if current not in seen:
            print(f'warning: pxCurrentTCB {current:#x} is not in any list')

Tasks()
```

</details>

센서 값이 갱신되지 않는 펌웨어를 만들어 멈춰 봤습니다. FreeRTOS V11.2.0을 ARM_CM3 포트로 빌드해 QEMU 11.1.3의 `mps2-an385`에서 돌리고 GDB 18.1로 붙었습니다. 실제 보드는 쓰지 않았습니다.

<details>
<summary><code>app.c</code> — 센서가 멈추는 펌웨어 (시작 코드와 링커 스크립트는 뺐습니다)</summary>

```c title="app.c"
#include "FreeRTOS.h"
#include "task.h"
#include "queue.h"
#include "semphr.h"

static SemaphoreHandle_t i2c_lock;
static QueueHandle_t uart_rx;
static TaskHandle_t logger_handle;

static void sensor(void *arg) {
    (void)arg;
    for (;;) {
        xSemaphoreTake(i2c_lock, portMAX_DELAY);     /* read the sensor over I2C */
        xSemaphoreGive(i2c_lock);
        vTaskDelay(pdMS_TO_TICKS(100));
    }
}

static void logger(void *arg) {
    (void)arg;
    for (;;) {
        xSemaphoreTake(i2c_lock, portMAX_DELAY);     /* write a record to an I2C EEPROM */
        vTaskDelay(pdMS_TO_TICKS(20));
        xSemaphoreGive(i2c_lock);
        vTaskDelay(pdMS_TO_TICKS(30));
    }
}

static void uart(void *arg) {
    char c;
    (void)arg;
    for (;;) xQueueReceive(uart_rx, &c, portMAX_DELAY);
}

static void ui(void *arg) {
    (void)arg;
    vTaskDelay(pdMS_TO_TICKS(260));
    vTaskSuspend(logger_handle);                     /* the bug: logger may hold i2c_lock now */
    for (;;) vTaskDelay(pdMS_TO_TICKS(500));
}

static void net(void *arg) {
    (void)arg;
    for (;;) ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
}

int main(void) {
    i2c_lock = xSemaphoreCreateMutex();
    uart_rx = xQueueCreate(16, 1);
    vQueueAddToRegistry(i2c_lock, "i2c_lock");
    vQueueAddToRegistry(uart_rx, "uart_rx");
    xTaskCreate(ui, "ui", 128, NULL, 1, NULL);
    xTaskCreate(logger, "logger", 128, NULL, 1, &logger_handle);
    xTaskCreate(sensor, "sensor", 128, NULL, 2, NULL);
    xTaskCreate(net, "net", 128, NULL, 2, NULL);
    xTaskCreate(uart, "uart", 128, NULL, 3, NULL);
    vTaskStartScheduler();
    for (;;) { }
}
```

</details>

```text
(gdb) tasks
IDLE     Running   prio 0  free  112
ui       Blocked   prio 1  free  106  vTaskDelay + 16
uart     Blocked   prio 3  free   96  xQueueReceive + 254           data in uart_rx
net      Blocked   prio 2  free  104  ulTaskGenericNotifyTake + 142 notification
logger   Suspended prio 2  free  106  vTaskDelay + 16
sensor   Blocked   prio 2  free  100  xQueueSemaphoreTake + 284     mutex i2c_lock, held by logger
6 different tasks listed, kernel counts 6
```

`sensor`는 뮤텍스 `i2c_lock`을 기다립니다. 그 뮤텍스는 `logger`가 쥐고 있고, `logger`는 Suspended입니다. 센서 코드에는 잘못이 없습니다. I²C를 쥔 task를 누군가 세운 것이 원인입니다. 세운 쪽을 찾으려면 `vTaskSuspend`에 브레이크포인트를 걸고 처음부터 다시 실행합니다.

```text
(gdb) bt 2
#0  vTaskSuspend (xTaskToSuspend=0x20000670 <ucHeap+1312>) at tasks.c:3150
#1  0x00000142 in ui (arg=<optimized out>) at app.c:38
```

`ui`가 `app.c` 38행에서 `logger`를 세웠습니다. `logger`가 뮤텍스를 쥔 순간인지 확인하지 않은 것이 버그입니다. 밖에서 세우는 대신 `logger`에 멈추라고 알리고, `logger`가 뮤텍스를 돌려준 뒤 스스로 멈추게 고칩니다.

줄마다 다섯 가지를 봅니다.

- **상태.** `Running`은 지금 CPU를 쓰는 task이고 하나뿐입니다. `Ready`는 차례만 기다리는 task, `Blocked`는 시간이나 큐, 뮤텍스를 기다리는 task, `Suspended`는 `vTaskSuspend()`로 세운 task입니다.
- **prio.** 지금의 우선순위입니다. `logger`는 1로 만든 task인데 2로 나옵니다. 우선순위 2인 `sensor`가 뮤텍스를 기다리면서 주인의 우선순위를 자기만큼 올렸기 때문입니다(우선순위 상속). 원래 값은 TCB의 `uxBasePriority`에 있습니다.
- **free.** 스택에서 한 번도 쓰지 않은 워드 수입니다. 여기서는 모두 128워드로 만들어 넉넉합니다. 0에 가까운 task가 있으면 그것이 다음 의심 대상입니다.
- **함수 이름.** 저장된 PC가 가리키는 곳입니다. task가 어느 커널 함수에서 CPU를 내놓았는지 보여 줍니다. `logger`는 `vTaskDelay()`로 쉬는 동안 `ui`가 세웠으므로 `vTaskSuspend`가 아니라 `vTaskDelay`로 나옵니다.
- **기다리는 대상.** 큐나 뮤텍스의 이름과 주인입니다. `unregistered object`가 나오면 그 객체를 등록하지 않은 것입니다. `configQUEUE_REGISTRY_SIZE`를 1 이상으로 두고 `vQueueAddToRegistry(i2c_lock, "i2c_lock")`를 부르면 이름이 보입니다.

### Suspended로 보이지만 기다리는 중

`uart`는 `portMAX_DELAY`로 큐를 기다립니다. FreeRTOS는 `INCLUDE_vTaskSuspend`가 1이면 시간제한이 없는 대기를 Delayed 리스트가 아니라 `xSuspendedTaskList`에 넣습니다. 리스트 이름만 보여 주는 도구라면 이 task를 Suspended로 표시합니다. 아무도 `vTaskSuspend()`를 부르지 않았는데도 그렇습니다.

커널의 `eTaskGetState()`는 이벤트 리스트와 알림(notification) 대기 여부까지 보고 Blocked로 고쳐 답합니다. 위 스크립트도 같은 기준을 씁니다. 함수 이름만으로는 가릴 수 없습니다. 위의 `logger`처럼 다른 task가 세운 경우에는 세워지기 전에 있던 함수가 나옵니다.

### 이 출력이 틀리는 두 경우

- **함수 이름이 모두 엉뚱하다.** 포트가 다릅니다. ARM_CM3 포트는 r4~r11 8워드만 더 저장하지만, ARM_CM4F와 ARM_CM7 포트는 EXC_RETURN도 저장하고 FPU(Floating-Point Unit)를 쓴 task라면 s16~s31까지 저장합니다. `FP_PORT`를 `True`로 바꿉니다. 같은 펌웨어를 ARM_CM4F 포트로 빌드해 QEMU의 Cortex-M4(`mps2-an386`)에서 돌리고 `False`로 읽었더니, 돌고 있지 않은 다섯이 모두 `xTaskResumeAll + 31`로 나왔습니다. 한 워드 앞에 있는 LR을 PC로 읽은 것입니다. `True`로 바꾸자 위와 같은 함수 이름이 나왔습니다. ARM_CM33처럼 저장 순서가 또 다른 포트에는 `saved_pc()`를 새로 써야 합니다.
- **free가 모두 0이다.** 커널이 스택을 `0xa5`로 채우지 않은 빌드입니다. `configCHECK_FOR_STACK_OVERFLOW`가 2 이상이거나, `configUSE_TRACE_FACILITY` 또는 `INCLUDE_uxTaskGetStackHighWaterMark`가 1일 때만 채웁니다.

`free`는 `uxTaskGetStackHighWaterMark()`와 같은 방식으로 셉니다. 지금까지 지나간 경로에서 본 최소 여유이고, 아직 타지 않은 경로는 보증하지 않습니다. 스택 크기를 정하는 법은 [Practical RTOS Internals 4-06](/blog/embedded/rtos/practical-internals/part4-06-stack-overflow)에 있습니다.

## `info threads`로 보려면

OpenOCD도 같은 리스트를 읽어 task를 GDB의 스레드로 보여 줍니다. 그러면 `thread 3`으로 옮겨 가 그 task의 `backtrace` 전체를 볼 수 있습니다. 기본은 꺼져 있으니 설정 파일에 한 줄을 넣습니다. `auto` 대신 `FreeRTOS`나 `Zephyr`를 직접 적어도 됩니다.

```tcl
$_TARGETNAME configure -rtos auto
```

다만 OpenOCD의 FreeRTOS 지원은 돌고 있는 task에만 `State: Running`을 붙이고, 나머지의 상태는 알려 주지 않습니다. 무엇을 기다리는지는 `backtrace`에 나온 함수와 인자로 판단합니다.

목록이 나오지 않으면 메시지로 원인을 가립니다.

| 보이는 것 | 원인 | 할 일 |
|------|-----|-----|
| 스레드가 `Current Execution` 하나뿐 | 스케줄러가 아직 시작하지 않음 | `vTaskStartScheduler()` 뒤에서 멈춤 |
| `RTOS FreeRTOS not detected. (GDB could not find symbol '…')` | ELF에 그 심볼이 없음 | strip하지 않은 같은 빌드의 ELF를 GDB에 줌 |
| `FreeRTOS: uxTopUsedPriority is not defined, …` | Ready 리스트 개수를 알려 줄 상수가 없음 | 아래 설명 참고 |
| `No RTOS could be auto-detected!` | 맞는 RTOS가 하나도 없음 | `-rtos FreeRTOS`로 이름을 정해 어떤 심볼이 없는지 봄 |

FreeRTOS에서 꼭 필요한 심볼은 `pxCurrentTCB`, `pxReadyTasksLists`, `xDelayedTaskList1`, `xDelayedTaskList2`, `pxDelayedTaskList`, `pxOverflowDelayedTaskList`, `xPendingReadyList`, `uxCurrentNumberOfTasks`, `xSchedulerRunning`입니다. `uxTopUsedPriority`는 감지할 때는 없어도 넘어가지만 목록을 만들 때 필요합니다. 있는지는 `nm`으로 확인합니다.

```bash
arm-none-eabi-nm app.elf | grep -E 'pxCurrentTCB|uxTopUsedPriority|xSchedulerRunning'
```

V10.4.2부터 커널은 `tasks.c`에 `uxTopUsedPriority`를 두고 `vTaskStartScheduler()`에서 참조해 최적화로 지워지지 않게 합니다. 이 상수가 없는 커널이라면 OpenOCD 소스의 `contrib/rtos-helpers/FreeRTOS-openocd.c`를 펌웨어에 함께 링크합니다. Zephyr는 `CONFIG_DEBUG_THREAD_INFO=y`로 빌드해야 OpenOCD가 읽을 심볼이 생깁니다.

J-Link는 GDB Server에 플러그인을 지정합니다. 사용법은 [4장](/blog/tools/debugging/embedded/chapter04-jlink)에 있습니다.

```bash
JLinkGDBServer -device STM32F407VG -if SWD -rtos GDBServer/RTOSPlugin_FreeRTOS
```

## fault는 어느 줄에서 났나

Cortex-M은 fault가 나면 그 순간의 레지스터 8개를 스택에 쌓고 핸들러로 갑니다. 핸들러 안에서 보는 PC와 `backtrace`보다 이 쌓인 값이 중요합니다.

![Cortex-M이 예외에 들어갈 때 스택에 쌓는 8워드. 낮은 주소부터 R0, R1, R2, R3, R12, LR, PC, xPSR 순서이고 SP는 R0을 가리킨다](/images/blog/tools/diagrams/cortex-m-exception-frame.svg)

그림 맨 아래의 SP 칸은 스택의 한 칸이 아니라 R0의 주소를 가리킨다는 표시입니다. 그 R0부터 위로 읽습니다. 일곱 번째 워드가 fault가 난 PC이고, 그 아래 여섯 번째가 LR(Link Register)입니다. task에서 난 fault라면 PSP(Process Stack Pointer) 쪽에, 인터럽트에서 났다면 MSP(Main Stack Pointer) 쪽에 있습니다. 핸들러에 들어온 직후의 `$lr`에서 비트 2가 1이면 PSP입니다. GDB에서는 이렇게 봅니다.

```text
(gdb) p/x $lr
(gdb) x/8wx $psp
(gdb) p pxCurrentTCB->pcTaskName
(gdb) x/wx 0xE000ED28
```

마지막 주소는 CFSR(Configurable Fault Status Register)입니다. 어떤 종류의 잘못인지 비트로 알려 줍니다. 모든 비트의 뜻과 핸들러 코드는 [Modern Recipes 10-04](/blog/embedded/modern-recipes/part10-04-hardfault-analysis)에 있습니다. 여기서는 읽는 순서가 달라지는 네 가지만 봅니다. 앞의 세 가지 출력은 QEMU 11.1.3의 `mps2-an385`(Cortex-M3)에서 task 안에 fault를 일으켜 얻었습니다. 그 시험 프로그램은 싣지 않았습니다.

### PC가 답인 경우 — 0으로 나누기

`CCR.DIV_0_TRP`를 켜고 `divide(7, 0)`을 불렀습니다.

```text
FAULT exc=3 EXC_RETURN=fffffffd stack=PSP
  r0=00000007 r1=00000000 r2=e000e000 r3=00000210 r12=a5a5a5a5
  lr=000000b7 pc=00000040 xpsr=21000000
  CFSR=02000000 HFSR=40000000 MMFAR=00000000 BFAR=00000000
  CFSR bit 25 DIVBYZERO
  HFSR FORCED
```

`EXC_RETURN`이 `fffffffd`이니 비트 2가 1이고 task에서 난 fault입니다. CFSR은 `DIVBYZERO`를 가리킵니다. 쌓인 PC를 `addr2line`에 넣으면 줄 번호가 나옵니다.

```text
$ arm-none-eabi-addr2line -e rtos2.elf -f -s 0x40
divide
app.c:41
```

예외 번호 3은 HardFault이지만 진짜 원인은 UsageFault입니다. `SHCSR.USGFAULTENA`를 켜지 않아 HardFault로 올라갔고, 그 표시로 HFSR(HardFault Status Register)의 `FORCED`가 섰습니다. 이 비트를 켜고 다시 돌리면 예외 번호만 6으로 바뀌고 CFSR과 PC는 같습니다. 그래서 HardFault에서도 CFSR부터 봅니다.

### LR이 답인 경우 — 잘못된 함수 포인터

비트 0이 0인 주소 `0x100`을 함수 포인터로 불렀습니다. Cortex-M은 Thumb 명령만 실행하고, 분기 주소의 비트 0이 1이어야 합니다.

```text
FAULT exc=3 EXC_RETURN=fffffffd stack=PSP
  r0=00000000 r1=2000083c r2=10000000 r3=00000100 r12=a5a5a5a5
  lr=000000cf pc=00000100 xpsr=60000000
  CFSR=00020000 HFSR=40000000 MMFAR=00000000 BFAR=00000000
  CFSR bit 17 INVSTATE
  HFSR FORCED
```

PC `0x100`은 뛰어간 곳일 뿐 우리 코드의 줄이 아닙니다. CFSR이 `INVSTATE`이고 PC가 엉뚱하면 LR을 봅니다. 호출한 곳의 다음 주소가 들어 있습니다.

```text
$ arm-none-eabi-addr2line -e rtos4.elf -f -s 0xcf
fault_task
app.c:51
```

### 주소가 답인 경우 — 누가 이 메모리를 덮었나

변수가 이유 없이 바뀐다면 그 자리를 MPU(Memory Protection Unit)로 막아 덮는 순간을 잡을 수 있습니다. 32바이트로 정렬한 배열 `guarded`를 접근 금지로 두고 `guarded[2]`에 썼습니다. 레지스터 배치는 Armv7-M 기준이고 이름은 CMSIS를 따랐습니다. 아래 출력은 `__DSB()`와 `__ISB()`를 넣기 전의 것이고, 넣은 뒤에도 예외 번호와 CFSR은 같았습니다.

```c
MPU->RNR  = 0;
MPU->RBAR = (uint32_t)guarded;                       /* 32-byte aligned */
MPU->RASR = (0u << 24) | (4u << 1) | 1u;             /* AP=000, SIZE=4 -> 32 bytes, ENABLE */
MPU->CTRL = (1u << 2) | 1u;                          /* PRIVDEFENA | ENABLE */
SCB->SHCSR |= (1u << 16);                            /* MEMFAULTENA */
__DSB();
__ISB();                                             /* the new MPU settings apply from here */
guarded[2] = 0x1234;
```

```text
FAULT exc=4 EXC_RETURN=fffffffd stack=PSP
  r0=00000000 r1=20000060 r2=00010000 r3=00001234 r12=a5a5a5a5
  lr=000009b5 pc=00000094 xpsr=21000000
  CFSR=00000082 HFSR=00000000 MMFAR=20000068 BFAR=00000000
  CFSR bit 1 DACCVIOL
  CFSR bit 7 MMARVALID
```

`MMARVALID`가 서 있으면 MMFAR(MemManage Fault Address Register)에 접근한 주소가 있습니다. `0x20000068`은 `guarded`(`0x20000060`)의 세 번째 워드이고, 쌓인 PC는 거기에 쓴 명령입니다. `PRIVDEFENA`는 막지 않은 나머지 영역에 특권 코드가 평소처럼 접근하게 합니다.

정상 코드도 쓰는 변수라면 이 방법은 정상 접근에서도 멈춥니다. 그럴 때는 GDB의 `watch`가 낫습니다. FreeRTOS의 MPU 전용 포트를 쓴다면 region을 커널이 관리하므로 손으로 바꾸지 않습니다.

### PC도 믿을 수 없는 경우

CFSR에 `IMPRECISERR`가 서면 쌓인 PC는 원인 명령보다 뒤입니다. 쓰기가 버퍼에 들어간 다음 늦게 실패하기 때문입니다. Cortex-M3와 M4에서 쓰기 버퍼를 꺼 원인을 찾는 절차는 [10-04의 해당 절](/blog/embedded/modern-recipes/part10-04-hardfault-analysis#imprecise-bfsr--가장-까다로움)에 있습니다. `STKERR`나 `MSTKERR`가 서면 레지스터를 쌓는 일부터 실패한 것이라 스택 값 전체를 읽지 않습니다. 이때는 스택 오버플로부터 의심합니다.

## 화면을 믿으면 안 될 때

지금까지의 방법은 모두 `pxCurrentTCB`와 task 리스트가 멀쩡하다고 가정했습니다. 스택 오버플로는 이 가정을 깹니다.

128워드(512바이트) 스택을 가진 task `greedy`가 재귀 함수를 부르게 했습니다. 호출 한 번에 72바이트를 씁니다. `configCHECK_FOR_STACK_OVERFLOW`는 2이고, hook은 넘겨받은 이름과 TCB 주소를 출력합니다.

| 재귀 깊이 | hook 출력 |
|-----------|------|
| 4~7 | 없음 |
| 8 | `stack overflow hook: task "" (TCB 0x20000600)` |
| 20 | `stack overflow hook: task "dy" (TCB 0x2000060c)` |

hook은 불렸지만 `greedy`라는 이름은 나오지 않았습니다. 실제 TCB는 `0x20000608`입니다. 깊이 20에서는 4바이트 뒤를 TCB로 여겨 `greedy`의 뒷부분 `dy`를 읽었습니다.

![메모리 배치. 위에서부터 greedy의 TCB, 스택 512바이트, 힙 앞부분, pxCurrentTCB, pxReadyTasksLists 순서다. 아래로 자라는 스택이 넘치면 힙 앞부분을 지나 커널 변수에 닿는다](/images/blog/tools/diagrams/rtos-overflow-into-kernel.svg)

스택 바로 아래에 힙 앞부분이 있고, 그 아래에 커널 변수가 있습니다. `greedy`의 스택 끝에서 `pxCurrentTCB`까지는 152바이트뿐입니다. hook이 인자로 넘기는 값이 바로 이 변수입니다. 무엇이 스택 아래에 오는지는 빌드마다 다르니 자기 MAP 파일에서 확인합니다.

깊이 7에서 조용했던 것도 안전하다는 뜻이 아닙니다. 재귀만으로 504바이트를 쓰므로 남는 것은 많아야 8바이트입니다. 그때 인터럽트가 걸리면 32바이트를 더 쌓아야 하니 넘칩니다. FreeRTOS는 task를 바꿀 때만 검사하고, 그것도 스택 포인터와 끝의 네 워드만 봅니다.

### 믿어도 되는지 확인하기

`tasks`의 마지막 줄이 이 확인을 돕습니다. 앞의 펌웨어를 멈춘 상태에서 GDB의 `set var`로 값을 일부러 망가뜨려 본 결과입니다.

| 망가뜨린 것 | `tasks`의 출력 |
|------|-----|
| `pxCurrentTCB`를 4바이트 밀기 | `Running`인 task가 없고 `warning: pxCurrentTCB 0x20000ff4 is not in any list` |
| 리스트의 `pxNext`가 자기 자신을 가리킴 | `uart`가 네 번 나오고 `3 different tasks listed, kernel counts 6` |
| `pxNext`가 없는 주소를 가리킴 | `Cannot access memory at address 0x4141414d` |
| `logger`의 스택 끝 워드를 0으로 덮기 | `logger`의 `free`가 0. 목록과 개수는 정상 |

앞의 세 가지가 보이면 화면의 task 이름을 믿지 않습니다. `free`가 0인 task부터 의심하고, 그 task의 스택을 크게 늘려 증상이 사라지는지 봅니다. 사라지면 `free`로 실제 사용량을 다시 잽니다. 다만 커널이 리스트를 고치는 도중에 멈췄어도 개수가 잠시 어긋납니다. `continue`로 조금 더 돌린 뒤 다시 멈춰 봅니다.

넘치는 순간을 잡으려면 의심 가는 task의 스택 끝에 쓰기 감시를 겁니다. task를 만든 뒤, 스택이 아직 멀쩡할 때 핸들을 GDB 변수에 담아 둡니다. 여기서 `greedy_handle`은 `xTaskCreate()`가 채운 핸들 변수입니다.

```text
(gdb) set $stack_end = ((TCB_t *)greedy_handle)->pxStack
(gdb) watch *(unsigned int *)$stack_end
```

함수가 큰 지역 배열을 잡고 끝 워드를 건너뛰면 이 감시도 놓칩니다.

### Cortex-M33이라면 하드웨어가 잡는다

Cortex-M33 같은 Armv8-M Mainline 코어에는 스택 한계 레지스터 PSPLIM과 MSPLIM이 있습니다. SP가 한계보다 내려가려 하면 커널 변수를 덮기 전에 UsageFault가 나고, CFSR 비트 20 `STKOF`가 섭니다. FreeRTOS의 ARM_CM33 포트는 task를 바꿀 때 PSPLIM을 함께 바꿉니다. 그래서 task 스택은 따로 설정하지 않아도 됩니다. Cortex-M3, M4, M7에는 이 레지스터가 없습니다.

인터럽트가 쓰는 MSP는 직접 MSPLIM을 정해야 합니다. 이때 핸들러가 쓸 자리도 남겨야 합니다. QEMU `mps2-an505`에서 MSPLIM을 스택 하한에 두고 재귀를 돌린 첫 시도는 이렇게 끝났습니다.

```text
MSPLIM set, recursing
qemu: fatal: Lockup: can't escalate 3 to HardFault (current priority -1)
```

UsageFault 핸들러도 한계에 닿은 그 MSP를 쓰기 때문입니다. 핸들러의 첫 `push`에서 다시 `STKOF`가 났고 HardFault도 같은 이유로 실패했습니다. 스택 하한 아래에 `0x200`바이트를 비워 두고, 핸들러의 첫 명령에서 한계를 풀자 원인이 출력됐습니다.

```c
__attribute__((naked)) void UsageFault_Handler(void) {
    __asm volatile("movs r0, #0\n msr msplim, r0\n b UsageFault_C");   /* give the handler room first */
}
```

```text
MSPLIM set, recursing
UsageFault: CFSR=00100000 STKOF=1 sp=380001e8 msplim=00000000
```

한계만 풀고 자리를 비우지 않으면 핸들러가 그 아래 메모리를 덮습니다. 두 가지를 함께 해야 합니다. 이 핸들러는 원인을 출력하고 멈추거나 재시작하는 용도입니다. 한계를 되돌리지 않으므로 원래 코드로 돌아가지 않습니다.

## 커널이 뜨기도 전에 멈춘다면

task가 하나도 없으면 위의 방법은 쓸 수 없습니다. 아래에서 위로 확인합니다. 앞의 것이 안 되면 뒤는 볼 필요가 없습니다.

1. 프로브가 타깃 전압을 읽는가. 전원과 배선 문제를 먼저 뺍니다.
2. IDCODE나 DPIDR이 읽히는가. 안 되면 [2장](/blog/tools/debugging/embedded/chapter02-jtag-swd-coresight#층마다-끊어-보기)에서 연결이 어디까지 됐는지 봅니다.
3. `reset halt` 뒤의 PC가 벡터 테이블에 적힌 `Reset_Handler`인가. 다르면 다른 위치로 부팅했거나 이미지가 잘못 쓰였습니다.
4. 한 명령씩 실행되는가. 되면 `main`에 브레이크포인트를 걸고 어디까지 가는지 봅니다.
5. CFSR과 HFSR에 fault가 남았는가. 남았으면 앞 절로 돌아갑니다.

## 디버거가 없는 제품이라면

현장에서 난 fault는 핸들러가 남긴 기록으로만 볼 수 있습니다. 쌓인 레지스터 8개, EXC_RETURN, CFSR, HFSR, MMFAR, BFAR(BusFault Address Register)를 재시작 뒤에도 남는 메모리에 저장합니다. 여기에 `pxCurrentTCB`의 값도 함께 넣으면 어느 task였는지 알 수 있습니다. 이름보다 주소를 저장하는 편이 낫습니다. 깨진 TCB에서 이름을 읽다가 핸들러 안에서 다시 fault가 날 수 있기 때문입니다. 저장하는 핸들러는 [10-04의 제품용 핸들러](/blog/embedded/modern-recipes/part10-04-hardfault-analysis#제품에-넣을-핸들러)에 있습니다.

## 정리

멈춘 펌웨어를 볼 때는 이 순서로 좁힙니다.

1. PC가 fault 핸들러가 아니면 `tasks`로 어느 task가 무엇을 기다리는지 봅니다. 뮤텍스라면 쥐고 있는 task로 옮겨 갑니다.
2. fault 핸들러라면 CFSR을 읽고 쌓인 PC를 `addr2line`에 넣습니다. PC가 코드 밖이면 LR을, `MMARVALID`가 서 있으면 MMFAR도 봅니다.
3. `Running`인 task가 없거나, 개수가 계속 다르거나, 이름이 깨졌으면 화면을 믿지 않습니다. `free`가 0인 task의 스택부터 늘려 봅니다.

보드에 아예 붙지 못하는 문제는 [2장의 층별 표](/blog/tools/debugging/embedded/chapter02-jtag-swd-coresight#층마다-끊어-보기)로, 잠긴 칩은 [3장](/blog/tools/debugging/embedded/chapter03-openocd)으로 찾습니다.

멈추지는 않는데 DMA로 받은 값만 이상하다면 캐시를 의심합니다. 이 문제는 [Modern Recipes 8-03](/blog/embedded/modern-recipes/part8-03-cache-alignment#dma에서는-line-전체의-소유권-관리하기)에서 다룹니다.

다음 [8장](/blog/tools/debugging/embedded/chapter08-cxl-link-debug)은 CXL 장치의 링크가 올라오지 않을 때 호스트에서 확인하는 순서를 다룹니다.

## 관련 항목

- [Modern Recipes 10-04](/blog/embedded/modern-recipes/part10-04-hardfault-analysis) — CFSR의 모든 비트와 제품에 넣을 fault 핸들러
- [Practical RTOS Internals 4-06](/blog/embedded/rtos/practical-internals/part4-06-stack-overflow) — task마다 스택 크기를 정하는 법

## 참고 자료

- [FreeRTOS-Kernel](https://github.com/FreeRTOS/FreeRTOS-Kernel) — `tasks.c`, `queue.c`, `include/stack_macros.h`, `portable/GCC/`. `tasks` 실험은 V11.2.0으로, fault와 스택 오버플로 출력은 V11.1.0 이후의 개발 버전(`ca759444e`)으로 얻었습니다.
- [OpenOCD](https://github.com/openocd-org/openocd) — `src/rtos/freertos.c`, `src/rtos/rtos.c`, 매뉴얼의 RTOS Support 절
- [ARMv7-M Architecture Reference Manual](https://developer.arm.com/documentation/ddi0403/latest/) — 예외 진입, EXC_RETURN, CFSR, MPU
- [CMSIS 5.9.0 Core](https://github.com/ARM-software/CMSIS_5/tree/5.9.0/CMSIS/Core/Include) — `core_cm3.h`, `core_cm33.h`의 비트 정의
