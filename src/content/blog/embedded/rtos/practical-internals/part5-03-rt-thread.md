---
title: "RT-Thread 분석 — Object 모델·Components·Smart·Studio"
slug: "embedded/rtos/practical-internals/part5-03-rt-thread"
date: 2026-05-08T09:48:00
description: "RT-Thread에서 아무도 부르지 않은 초기화 함수가 부팅 때 실행되는 과정을 센서 모듈로 따라갑니다. 링커가 만드는 함수 표, 실행 단계, object 이름이 잘리는 규칙과 등록이 안 될 때의 확인 순서를 정리합니다."
series: "Practical RTOS Internals"
seriesOrder: 48
tags: [rt-thread, source-analysis, components, smart, finsh]
topics: ["embedded", "embedded/rtos"]
---

## 한 줄 요약

> **RT-Thread의 모듈은 `main()`이 부르지 않고, 링커가 모은 함수 표에서 실행됩니다.** 모듈이 돌지 않으면 코드를 읽기 전에 표에 들어갔는지, 어느 단계에서 불리는지부터 봅니다.

## 어떤 문제를 푸는가

RT-Thread의 QEMU 보드용 예제에서 `main()`은 한 줄을 출력하고 끝납니다.

```c title="bsp/qemu-vexpress-a9/applications/main.c"
int main(void)
{
    rt_kprintf("Hello RT-Thread!\n");

    return 0;
}
```

그런데 부팅하면 shell이 뜨고 SD 카드까지 mount되어 있습니다. FreeRTOS라면 `main()`에서 task를 만들고 scheduler를 시작하는 코드가 보여야 하는데([5-01](/blog/embedded/rtos/practical-internals/part5-01-freertos-source)), 여기서는 shell을 시작하는 함수를 검색해도 **부르는 곳이 나오지 않습니다.**

이 구조를 모르면 두 가지에서 막힙니다. 내 센서 모듈을 추가했는데 조용히 실행되지 않을 때 어디를 봐야 할지 모르고, 남이 만든 코드의 부팅 순서를 따라갈 수 없습니다. 이 글은 1초마다 값을 출력하는 센서 모듈 하나를 넣으면서 **누가 이 함수를 언제 부르는지** 추적합니다.

기준은 RT-Thread v5.1.0(2024-04-22)입니다. 부팅과 shell 출력은 공식 BSP(Board Support Package) `bsp/qemu-vexpress-a9`를 고치지 않고 QEMU 10.0.13에서 돌린 결과입니다. 센서 모듈은 컴파일과 링크까지만 확인했고 QEMU에서 실행하지 않았습니다.

```text
 \ | /
- RT -     Thread Operating System
 / | \     5.1.0 build Nov 16 2026 11:17:45
 2006 - 2024 Copyright by RT-Thread team
Hello RT-Thread!
msh />
```

## 센서 모듈 하나를 넣는다

파일 하나로 thread와 shell 명령을 만들었습니다. thread는 1초마다, 또는 shell에서 `sensor`를 치면 값을 출력합니다.

```c title="sensor-app.c"
#include <rtthread.h>

static struct rt_semaphore tick;

static void sensor_thread(void *arg)
{
    (void)arg;
    for (;;) {
        rt_sem_take(&tick, RT_TICK_PER_SECOND); /* once a second, or when asked */
        rt_kprintf("sensor: 25 C\n");
    }
}

static int sensor_init(void)
{
    rt_thread_t t;

    rt_sem_init(&tick, "sensor_tick", 0, RT_IPC_FLAG_FIFO);
    t = rt_thread_create("sensor_poll", sensor_thread, RT_NULL, 1024, 15, 10);
    if (t == RT_NULL)
        return -RT_ENOMEM;
    return rt_thread_startup(t);
}
INIT_APP_EXPORT(sensor_init);               /* run it at boot */

static void sensor(int argc, char **argv)
{
    (void)argc; (void)argv;
    rt_sem_release(&tick);
}
MSH_CMD_EXPORT(sensor, read the sensor now); /* add a shell command */
```

`rt_sem_take()`의 두 번째 인자는 ms가 아니라 tick입니다. 이 BSP는 `RT_TICK_PER_SECOND`가 100이라 1000을 넘기면 10초를 기다립니다. 그래서 1초에 해당하는 이 매크로를 넘겼습니다.

`main()`도, 다른 파일의 초기화 목록도 고치지 않습니다. 등록은 두 매크로가 맡습니다.

- `INIT_APP_EXPORT(sensor_init)`은 부팅 때 `sensor_init()`을 부르게 합니다.
- `MSH_CMD_EXPORT(sensor, ...)`는 shell에 `sensor` 명령을 추가합니다.

## 링커가 함수 표를 만든다

`INIT_APP_EXPORT`는 함수를 부르는 코드가 아닙니다. 함수의 **주소를 담은 상수**를 만들고, 이름이 `.rti_fn.6`인 section에 넣습니다. GCC용 정의는 `include/rtdef.h`에 있습니다.

```c title="include/rtdef.h"
#define INIT_EXPORT(fn, level)                                                       \
    rt_used const init_fn_t __rt_init_##fn rt_section(".rti_fn." level) = fn
#define INIT_APP_EXPORT(fn)             INIT_EXPORT(fn, "6")
```

링커는 모든 파일에서 이 section을 모아 **이름순으로** 늘어놓습니다. BSP의 `link.lds`에 그 규칙이 있습니다.

```text title="bsp/qemu-vexpress-a9/link.lds"
KEEP(*(SORT(.rti_fn*)))
```

결과는 함수 주소가 순서대로 놓인 배열입니다. 커널의 `components.c`는 경계를 표시하는 빈 함수도 같은 표에 넣고, 두 구간으로 나눠 부릅니다. `rti_board_start`와 `rti_board_end` 사이는 scheduler를 시작하기 전에 `rt_components_board_init()`이 부릅니다. 그 뒤부터 `rti_end`까지는 `rt_components_init()`이 아래처럼 부릅니다.

```c title="src/components.c"
for (fn_ptr = &__rt_init_rti_board_end; fn_ptr < &__rt_init_rti_end; fn_ptr ++)
{
    (*fn_ptr)();
}
```

그래서 `sensor_init`을 이름으로 부르는 코드가 없습니다. 실제로 표에 들어가는지 `components.c`, BSP의 `main.c`, `sensor-app.c`를 `arm-none-eabi-gcc` 16.2.0으로 컴파일하고 이 `link.lds`로 링크했습니다. 이 컴파일러에는 C 라이브러리 헤더가 없어 `stdio.h` 같은 헤더를 선언만 든 임시 파일로 대신했고, 나머지 커널 파일은 빼고 `--unresolved-symbols=ignore-all`로 링크했습니다. 실행용 image가 아니라 배치만 확인하는 결과입니다. 아래는 표와 관련된 이름만 고른 것입니다.

```text
60010198 T __fsym_sensor
600101a8 T __rt_init_rti_start
600101ac T __rt_init_rti_board_start
600101b0 T __rt_init_rti_board_end
600101b4 T __rt_init_sensor_init
600101b8 T __rt_init_rti_end
```

`sensor_init`이 `rti_board_end`와 `rti_end` 사이에 놓였습니다. 맨 위의 `__fsym_sensor`는 shell 명령 표입니다. `MSH_CMD_EXPORT`가 같은 방법으로 `FSymTab` section에 넣고, shell은 입력한 이름을 이 표에서 찾습니다.

### 표에서 빠지는 두 경우

같은 파일로 조건을 바꿔 다시 링크했습니다. 둘 다 링크는 성공했고, `sensor_init`과 `sensor` 명령만 사라졌습니다.

| 바꾼 조건 | 사라지는 이유 | 고치는 곳 |
|---|---|---|
| `link.lds`에서 두 표의 `KEEP`을 지움 | `--gc-sections`가 아무도 참조하지 않는 데이터로 보고 버립니다. | 직접 만든 링커 스크립트에 `KEEP`을 넣습니다. |
| `sensor-app.o`를 정적 라이브러리 `.a`에 넣음 | 링커는 필요한 이름이 있을 때만 `.a`에서 파일을 꺼냅니다. | 라이브러리를 `--whole-archive`로 감쌉니다. |

둘은 사라진 범위로 구별합니다. `KEEP`이 없으면 shell과 mount를 포함해 **등록한 함수가 모두** 사라지고, 라이브러리 문제라면 **그 안의 모듈만** 사라집니다. 다른 모듈은 도는데 내 것만 없다면 두 번째입니다.

두 번째는 센서 코드를 별도 라이브러리로 나눌 때 만납니다. `--whole-archive`로 감싸 링크하니 두 항목이 다시 나타났습니다. section과 `KEEP`의 기본은 [Modern Recipes 3-04](/blog/embedded/modern-recipes/part3-04-linker-script-basics)에서 다룹니다.

## 언제 불리는가

매크로 이름에 붙은 단계가 실행 순서를 정합니다.

![BOARD 단계는 scheduler 시작 전에, PREV·DEVICE·COMPONENT·ENV·APP 단계는 main thread 안에서 차례로 실행되고 마지막에 main()이 불리는 순서](/images/blog/rtos/diagrams/part5-03-boot-order.svg)

가장 큰 경계는 **scheduler가 시작되기 전과 후**입니다. BOARD 단계는 인터럽트를 막은 채 scheduler보다 먼저 실행됩니다. 아직 실행 중인 thread가 없으니 `rt_thread_mdelay()`나 semaphore로 기다릴 수 없습니다. 나머지 단계는 커널이 만든 main thread에서 실행되므로 기다릴 수 있습니다.

| 매크로 | 단계 | 이 BSP에서 하는 일 | 쓸 때의 조건 |
|---|---|---|---|
| `INIT_BOARD_EXPORT` | 1 | UART, timer | 기다리지 않습니다. |
| `INIT_PREV_EXPORT` | 2 | workqueue, SD 카드 감지 thread | driver가 쓸 공용 기능입니다. |
| `INIT_DEVICE_EXPORT` | 3 | SD controller | device를 등록합니다. |
| `INIT_COMPONENT_EXPORT` | 4 | FatFs 등록 | driver 위의 계층입니다. |
| `INIT_ENV_EXPORT` | 5 | SD 카드 mount | 파일 시스템이 등록된 뒤입니다. |
| `INIT_APP_EXPORT` | 6 | shell | 앞 단계를 모두 쓸 수 있습니다. |

센서 모듈이 SD 카드에서 보정값을 읽는다면 APP에 둬야 합니다. DEVICE에 두면 아직 mount되지 않은 파일을 엽니다. 같은 단계 안의 순서는 매크로가 정해 주지 않습니다. 순서가 필요하면 단계를 나누거나, 기다릴 대상이 준비됐는지 직접 확인합니다.

`components.c`의 설명 주석은 DEVICE를 2, COMPONENT를 3으로 적어 `rtdef.h`의 실제 값과 다릅니다. **순서는 주석이 아니라 `rtdef.h`에서 확인합니다.** 특히 `INIT_FS_EXPORT`는 `"6.0"`이라 APP보다 뒤에 놓입니다.

### 한 함수가 느리면 뒤가 모두 늦어진다

main thread가 표를 하나씩 부르므로 앞 함수가 끝나야 다음으로 갑니다. 이 BSP의 mount 함수는 맨 앞에서 1초를 쉽니다. 그동안 뒤에 있는 shell도, `main()`도 시작하지 못합니다. 빈 카드로 부팅했을 때는 mount에 실패해 format까지 했습니다. 아래 로그에서 색상 코드는 지웠습니다.

```text
[W/DFS.fs] mount / failed with file system type: elm
[W/FileSystem] [sd] File System on SD ('sd') initialization failed!
[W/FileSystem] [sd] Try to format and re-mount...
[I/FileSystem] [sd] File System on SD ('sd') initialized!
```

> ⚠️ 이 mount 함수는 실패한 이유를 확인하지 않고 바로 format합니다. 자료가 든 카드도 mount에 실패하면 지워질 수 있고 되돌릴 수 없으므로, 제품 코드에 그대로 가져가지 않습니다.

센서 초기화가 수백 ms를 기다린다면 `sensor_init()`에서 직접 기다리지 않습니다. 예제처럼 thread만 만들고 돌아온 뒤, 기다리는 일은 thread 안에서 합니다.

반환값에도 함정이 있습니다. 위의 반복문은 반환값을 버립니다. `sensor_init()`이 메모리가 부족해 `-RT_ENOMEM`을 돌려줘도 부팅은 그대로 진행되고 아무 말이 없습니다. Kconfig에서 `RT_DEBUGING_AUTO_INIT`을 켜면 함수마다 이름과 반환값을 출력합니다. 부팅이 멈췄다면 마지막에 찍힌 이름이 멈춘 함수입니다. 다만 BOARD 단계는 이 BSP가 console을 정하기 전에 실행되어 이름이 찍히지 않습니다. 아무것도 나오지 않고 멈췄다면 BOARD 단계부터 봅니다.

## 만든 것을 이름으로 찾기

shell에서 `list thread`를 치면 따로 등록한 적 없는 thread까지 모두 나옵니다. RT-Thread에서는 만들기만 해도 목록에 올라가기 때문입니다.

thread, semaphore, device의 구조체는 모두 `struct rt_object`로 시작합니다. semaphore처럼 중간에 한 겹을 더 두는 것도 맨 앞은 `rt_object`입니다. 선택 기능의 필드를 빼면 다음과 같습니다.

```c title="include/rtdef.h"
struct rt_object
{
    char        name[RT_NAME_MAX];
    rt_uint8_t  type;
    rt_uint8_t  flag;
    rt_list_t   list;
};
```

첫 멤버의 주소는 구조체 전체의 주소와 같으므로, 커널은 어떤 종류든 `rt_object`로 다루다가 원래 구조체로 되돌릴 수 있습니다. C에서 상속을 흉내 내는 방법입니다.

만드는 함수는 이 object를 종류별 list에 넣습니다. `list thread`는 thread list를 처음부터 읽어 출력합니다.

```text
msh />list thread
thread   pri  status      sp     stack size max used left tick   error  tcb addr
-------- ---  ------- ---------- ----------  ------  ---------- ------- ----------
tshell    20  running 0x00000188 0x00001000    16%   0x0000000a OK      0x600b1bc8
aio      128  suspend 0x00000080 0x00000800    06%   0x0000000a OK      0x600afbc0
mmcsd_de  22  suspend 0x000000c0 0x00004000    35%   0x00000014 EINTRPT 0x600a4350
sys wor   23  suspend 0x00000084 0x00002004    01%   0x0000000a OK      0x600ad6f8
tidle0   255  ready   0x0000005c 0x00001000    05%   0x00000007 OK      0x600a8730
timer      4  suspend 0x000000b8 0x00001000    04%   0x0000000a EINTRPT 0x600aa1b8
```

`max used` 열은 stack을 가장 많이 썼을 때의 비율입니다. 새 thread의 stack 크기를 정한 뒤 이 값으로 확인합니다. `tidle0`의 우선순위가 가장 큰 255인 것에서 보이듯, RT-Thread는 FreeRTOS와 반대로 **숫자가 작을수록 우선순위가 높습니다.**

### 이름은 일곱 글자까지만 쓴다

목록을 다시 보면 이름이 잘려 있습니다. `sys workq`는 일곱 글자 `sys wor`로, `mmcsd_detect`는 여덟 글자 `mmcsd_de`로 남았습니다. `RT_NAME_MAX`의 기본값은 8인데, 만드는 방법에 따라 복사하는 길이가 다릅니다. 메모리를 할당하는 `rt_thread_create()` 쪽은 7글자와 끝 표시를, 미리 마련한 구조체를 쓰는 `rt_thread_init()` 쪽은 8글자를 복사합니다.

출력만의 문제가 아닙니다. 이름으로 찾는 `rt_object_find()`는 **8글자를 비교합니다.** v5.1.0의 `object.c`를 PC에서 컴파일해 예제의 두 이름을 찾았습니다.

```text
thread    stored "sensor_"  find NULL
semaphore stored "sensor_t" find ok
find sensor_tock ok (wrong object)
```

- `rt_thread_create()`로 만든 `sensor_poll`은 `rt_thread_find("sensor_poll")`로 찾을 수 없습니다. 저장된 이름은 7글자에서 끝났는데, 찾는 쪽은 여덟 번째 글자 `p`까지 비교하기 때문입니다.
- `rt_sem_init()`으로 만든 `sensor_tick`은 찾아지지만, 앞 8글자가 같은 다른 이름으로 찾아도 나옵니다.

device도 두 번째 방식입니다. `rt_device_find("sensor_temp")`와 `rt_device_find("sensor_time")`은 같은 device를 돌려줍니다. 둘을 모두 등록하려고 하면 두 번째 `rt_device_register()`가 이미 있는 이름으로 보고 `-RT_ERROR`를 돌려줍니다. 이 반환값을 확인하지 않으면 첫 번째 device를 두 번째로 알고 쓰게 됩니다.

semaphore는 이름이 같아도 만들 때 막지 않습니다. 앞의 QEMU에서 `list sem`을 치면 `wqueue`가 둘 있습니다.

```text
msh />list sem
semaphor v   suspend thread
-------- --- --------------
shrx     000 0
sem_sd0  001 0
psem     001 0
wqueue   000 0
sd_ack   000 0
wqueue   000 0
stimer   000 1:timer
```

이 이름으로 `rt_object_find()`를 부르면 list에서 먼저 만나는 하나만 나옵니다. 이름은 사람이 알아보는 표시이고, object를 구별하는 것은 주소입니다. `stimer` 줄의 `1:timer`는 `timer` thread 하나가 이 semaphore를 기다린다는 뜻이라, 멈춘 thread가 무엇을 기다리는지 찾을 때도 씁니다.

이름은 7글자 안에서 다르게 짓거나 `RT_NAME_MAX`를 늘립니다. 앞의 예제를 제품에 쓴다면 `sensor_poll`은 `s_poll`로, `sensor_tick`은 `s_tick`으로 바꿉니다. 만들 때 받은 포인터가 있다면 이름으로 찾지 않고 그것을 씁니다.

<details>
<summary>이름 규칙을 확인한 코드</summary>

커널의 `src/object.c`와 `src/klibc/kstring.c`를 고치지 않고 함께 컴파일했습니다. 아래 `rtconfig.h`는 PC용 최소 설정입니다.

```c title="host/rtconfig.h"
#pragma once
#define RT_NAME_MAX 8
#define RT_CPUS_NR 1
#define RT_ALIGN_SIZE 8
#define RT_THREAD_PRIORITY_MAX 32
#define RT_TICK_PER_SECOND 1000
#define RT_USING_DEVICE
#define RT_USING_SEMAPHORE
#define RT_USING_HEAP
#define RT_USING_SMALL_MEM
#define RT_VER_NUM 0x50100
#define ARCH_CPU_64BIT
#define RT_USING_LIBC
#define RT_USING_CONSOLE
```

`name.c` 아래쪽 함수들은 메모리와 인터럽트를 대신하는 가짜 구현입니다.

```c title="host/name.c"
#include <rtthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
int main(void)
{
    static struct rt_semaphore tick;
    rt_object_t t = rt_object_allocate(RT_Object_Class_Thread, "sensor_poll");
    rt_object_init(&tick.parent.parent, RT_Object_Class_Semaphore, "sensor_tick");
    printf("thread    stored \"%.8s\"  find %s\n", t->name,
           rt_object_find("sensor_poll", RT_Object_Class_Thread) ? "ok" : "NULL");
    printf("semaphore stored \"%.8s\" find %s\n", tick.parent.parent.name,
           rt_object_find("sensor_tick", RT_Object_Class_Semaphore) ? "ok" : "NULL");
    printf("find sensor_tock %s\n", rt_object_find("sensor_tock", RT_Object_Class_Semaphore) ? "ok (wrong object)" : "NULL");
}
/* test doubles for the parts outside object.c */
void *rt_malloc(rt_size_t n) { return malloc(n); }
void rt_free(void *p) { free(p); }
rt_base_t rt_hw_interrupt_disable(void) { return 0; }
void rt_hw_interrupt_enable(rt_base_t l) { (void)l; }
rt_uint8_t rt_interrupt_get_nest(void) { return 0; }
```

RT-Thread v5.1.0을 `rt-thread` 폴더에 두고 빌드합니다.

```bash
R=rt-thread
cc -std=gnu99 -w -Ihost -I$R/include -I$R/libcpu/arm/cortex-m4 \
   host/name.c $R/src/object.c $R/src/klibc/kstring.c -o name && ./name
```

</details>

## 구조를 알면 소스가 읽힌다

지금까지 본 두 구조, 함수 표와 object list가 저장소 전체를 잇습니다. 낯선 component를 읽을 때는 그 디렉터리에서 `INIT_`을 검색하면 시작점이 나옵니다.

| 기능 | 위치 | 시작점 |
|---|---|---|
| shell(FinSH/MSH) | `components/finsh/` | `finsh_system_init`, APP |
| 파일 시스템(DFS) | `components/dfs/` | `dfs_init`은 PREV, FatFs 등록은 COMPONENT |
| 네트워크(lwIP 등) | `components/net/` | Kconfig에서 켭니다. |
| POSIX API | `components/libc/` | Kconfig에서 켭니다. |
| Smart의 user process | `components/lwp/` | `lwp_startup`, APP |

켜고 끄는 일은 Kconfig가 맡습니다. BSP 폴더에서 `scons --menuconfig`로 고르고 `scons`로 빌드하면 선택이 `rtconfig.h`에 매크로로 남습니다. 꺼진 기능은 소스가 저장소에 있어도 표에 없습니다. 툴체인 위치는 `RTT_EXEC_PATH` 환경 변수로 줍니다. 이 글의 QEMU 출력은 Debian 13의 newlib이 든 `arm-none-eabi` 툴체인과 `RTT_EXEC_PATH=/usr/bin scons -j4`로 빌드해 얻었습니다. 같은 저장소라도 BSP마다 상태는 다릅니다. PC에서 바로 도는 `bsp/simulator`도 시도했지만, arm64 Debian 13에서는 glibc의 `struct timeval`과 RT-Thread의 헤더가 충돌해 빌드되지 않았습니다. 이 헤더는 x86_64에서 그 정의를 빼므로 결과가 다를 수 있고, x86_64에서는 확인하지 않았습니다.

RT-Thread Studio는 이 설정과 빌드를 화면에서 다루는 별도의 IDE입니다.

**Smart**는 user mode에서 도는 process를 추가하는 구성입니다. `RT_USING_SMART`를 켜면 process를 관리하는 LWP(Light-Weight Process)와 파일 시스템이 함께 선택됩니다. 기본값은 꺼짐이므로, 응용 프로그램을 커널과 나눠야 할 때 따로 검토합니다.

scheduler는 [2-01](/blog/embedded/rtos/practical-internals/part2-01-ready-list)에서 본 bitmap을 씁니다. 우선순위를 256개로 설정하면 두 단계로 찾습니다. 32비트 group에서 가장 낮은 1의 위치로 8개짜리 묶음을 고르고, 그 묶음의 8비트에서 다시 가장 낮은 1을 찾습니다. 묶음 2에서 bit 2가 가장 낮으면 우선순위는 2 × 8 + 2 = 18입니다. semaphore는 object마다 spinlock을 둡니다. core가 하나인 빌드에서는 인터럽트를 막는 것과 같습니다.

## FreeRTOS·Zephyr와 비교하면

먼저 모듈을 부팅에 끼워 넣는 방법을 비교합니다.

| 커널 | 모듈을 시작하는 곳 | 좋은 점 | 대가 |
|---|---|---|---|
| FreeRTOS V11.2.0 | `main()`에서 직접 부릅니다. | 순서가 코드에 보입니다. | 모듈마다 `main()`을 고칩니다. |
| Zephyr v3.7.0 | `SYS_INIT(함수, 단계, 순위)` | 같은 단계 안의 순위도 정합니다. | 단계와 순위를 익혀야 합니다. |
| RT-Thread v5.1.0 | `INIT_*_EXPORT(함수)` | 파일만 넣으면 됩니다. | 실패해도 조용하고, 같은 단계의 순서를 정하지 못합니다. |

커널 안쪽에서는 다음이 다릅니다. 한 커널의 코드를 다른 커널로 옮길 때 특히 우선순위의 방향을 놓치기 쉽습니다.

| 항목 | FreeRTOS V11.2.0 | Zephyr v3.7.0 | RT-Thread v5.1.0 |
|---|---|---|---|
| 높은 우선순위 | 큰 숫자 | 작은 숫자 | 작은 숫자 |
| 우선순위 수 | `configMAX_PRIORITIES` | Kconfig | 8, 32, 256 중 선택 |
| semaphore 보호 | critical section | `sem.c`의 lock 하나 | object마다 spinlock |

제품 코드에서 순서가 중요한 모듈이 여럿이라면 하나만 APP에 등록하고, 그 함수에서 나머지를 차례로 부르는 방법도 있습니다. 순서와 반환값을 한곳에서 확인할 수 있습니다.

## 모듈이 실행되지 않을 때

위에서부터 차례로 확인합니다.

1. **파일이 빌드에 들어갔는가.** `scons`의 출력에 파일 이름이 있는지, 기능을 켜는 매크로가 `rtconfig.h`에 있는지 봅니다.
2. **표에 들어갔는가.** 다음 명령에 함수가 없으면 링크 문제입니다. 다른 함수까지 모두 없으면 `KEEP`을, 내 함수만 없으면 정적 라이브러리를 봅니다. `RT_DEBUGING_AUTO_INIT`을 켠 빌드에서는 이름이 `__rt_init_desc_`로 시작합니다.

   ```bash
   arm-none-eabi-nm -n rtthread.elf | grep __rt_init_
   ```

3. **불렸는가, 무엇을 돌려줬는가.** `RT_DEBUGING_AUTO_INIT`을 켜고 부팅 로그를 봅니다. 아무 이름도 없으면 로그가 나오기 전인 BOARD 단계를 의심합니다. 앞 함수에서 멈췄다면 그 뒤는 모두 불리지 않습니다.
4. **단계가 맞는가.** 필요한 device나 파일 시스템이 더 뒤 단계에서 준비되는지 `rtdef.h`의 번호로 비교합니다.
5. **thread가 살아 있는가.** `list thread`에 이름이 있는지 봅니다. 7글자나 8글자로 잘린 이름을 찾아야 합니다. 있는데 돌지 않으면 상태와 우선순위를, 없으면 `rt_thread_create()`의 반환값을 봅니다.

## 자주 보는 함정

> ⚠️ `RT_THREAD_CTRL_BIND_CPU`에 변수의 주소를 넘김

`rt_thread_control()`로 thread를 특정 core에 묶을 때, 세 번째 인자는 포인터 타입이지만 **값 자체가 core 번호**로 쓰입니다. core 1에 묶으려면 `(void *)1`을 넘깁니다.

> ⚠️ 정적 object의 이름을 `%s`로 출력

`rt_sem_init()`처럼 구조체를 직접 넘겨 만든 object의 이름이 8글자 이상이면 문자열 끝 표시가 없습니다. `%.*s`로 `RT_NAME_MAX`글자까지만 출력합니다.

> ⚠️ 곧 사라질 메모리에 정적 object를 둠

구조체가 사라져도 종류별 list에는 그 주소가 남습니다. 먼저 `rt_sem_detach()`처럼 짝이 되는 함수로 list에서 뺍니다.

## 정리

- `INIT_*_EXPORT`는 함수 주소를 section에 넣고, 링커가 단계 이름순으로 모은 표를 커널이 차례로 부릅니다.
- BOARD 단계에서는 기다릴 수 없습니다. 그 뒤 단계에서는 기다릴 수 있지만 뒤의 모듈과 `main()`이 함께 늦어집니다.
- 링커 스크립트의 `KEEP`이 없거나 정적 라이브러리에 넣으면 링크가 성공해도 표에서 빠질 수 있습니다.
- 초기화 함수의 반환값은 기본 설정에서 버려집니다. `RT_DEBUGING_AUTO_INIT`으로 확인합니다.
- object 이름은 7글자 안에서 서로 다르게 짓습니다.

다음 [5-04](/blog/embedded/rtos/practical-internals/part5-04-porting)에서는 새 아키텍처에 RTOS를 옮길 때 채워야 할 함수를 봅니다.

## 근거 자료

- RT-Thread v5.1.0 부팅: [components.c](https://github.com/RT-Thread/rt-thread/blob/v5.1.0/src/components.c#L57-L282)(함수 표와 main thread), [rtdef.h](https://github.com/RT-Thread/rt-thread/blob/v5.1.0/include/rtdef.h#L155-L206)(`INIT_*_EXPORT`의 단계), [link.lds](https://github.com/RT-Thread/rt-thread/blob/v5.1.0/bsp/qemu-vexpress-a9/link.lds)
- RT-Thread v5.1.0 object: [object.c](https://github.com/RT-Thread/rt-thread/blob/v5.1.0/src/object.c)의 `rt_object_init()`, `rt_object_allocate()`, `rt_object_find()`, [device.c](https://github.com/RT-Thread/rt-thread/blob/v5.1.0/components/drivers/core/device.c#L60-L75)의 `rt_device_register()`, [src/Kconfig](https://github.com/RT-Thread/rt-thread/blob/v5.1.0/src/Kconfig)(`RT_NAME_MAX`, 우선순위 수, Smart)
- RT-Thread v5.1.0 예제와 shell: [mnt.c](https://github.com/RT-Thread/rt-thread/blob/v5.1.0/bsp/qemu-vexpress-a9/applications/mnt.c)(SD 카드 mount), [shell.c](https://github.com/RT-Thread/rt-thread/blob/v5.1.0/components/finsh/shell.c#L752-L826), [finsh.h](https://github.com/RT-Thread/rt-thread/blob/v5.1.0/components/finsh/finsh.h)(`MSH_CMD_EXPORT`)
- RT-Thread v5.1.0 scheduler와 thread: [scheduler_up.c](https://github.com/RT-Thread/rt-thread/blob/v5.1.0/src/scheduler_up.c#L88-L110), [ipc.c](https://github.com/RT-Thread/rt-thread/blob/v5.1.0/src/ipc.c#L558-L573), [thread.c](https://github.com/RT-Thread/rt-thread/blob/v5.1.0/src/thread.c#L814-L820)(`BIND_CPU`)
- [RT-Thread v5.1.0 README](https://github.com/RT-Thread/rt-thread/blob/v5.1.0/README.md): RT-Thread Studio와 Env
- [Zephyr v3.7.0 init.h](https://github.com/zephyrproject-rtos/zephyr/blob/v3.7.0/include/zephyr/init.h): `SYS_INIT`의 단계와 순위
- [GNU ld 문서](https://sourceware.org/binutils/docs/ld/Input-Section-Keep.html): `KEEP`과 `--gc-sections`

## 관련 항목

- [2-01: Ready List](/blog/embedded/rtos/practical-internals/part2-01-ready-list) — 우선순위 bitmap의 동작
- [5-01: FreeRTOS 소스 분석](/blog/embedded/rtos/practical-internals/part5-01-freertos-source) — `main()`에서 직접 시작하는 커널
- [5-02: Zephyr 커널 분석](/blog/embedded/rtos/practical-internals/part5-02-zephyr-source) — driver를 devicetree로 만드는 다른 방식
- [5-05: RTOS 선택 가이드](/blog/embedded/rtos/practical-internals/part5-05-selection-guide) — 라이선스와 필요한 기능으로 고르는 순서
- [Modern Recipes 3-04: 링커 스크립트 기초](/blog/embedded/modern-recipes/part3-04-linker-script-basics) — section 배치와 `KEEP`
