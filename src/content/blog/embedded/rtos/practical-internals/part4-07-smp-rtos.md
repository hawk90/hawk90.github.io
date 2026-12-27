---
title: "SMP RTOS 설계 — Ready List·Affinity·IPI·Load Balancing"
slug: "embedded/rtos/practical-internals/part4-07-smp-rtos"
date: 2026-05-07T09:39:00
description: "FreeRTOS V11.3.3 SMP를 QEMU의 듀얼 Cortex-M33 보드에서 돌려, 빈 core가 노는 설정, affinity에 따른 완료 시각, 인터럽트 마스크만으로 깨지는 카운터, IPI로 깨우는 과정을 확인합니다."
series: "Practical RTOS Internals"
seriesOrder: 39
tags: [smp, multicore, affinity, ipi, load-balancing]
topics: ["embedded", "embedded/rtos"]
---

## 한 줄 요약

> **SMP RTOS로 옮길 때는 세 가지를 다시 정합니다.** 우선순위가 다른 task를 동시에 돌릴지, 각 task를 어느 core에 허용할지, 공유 데이터를 인터럽트 마스크 대신 무엇으로 지킬지입니다.

## 어떤 문제를 푸는가

단일 core에서 잘 돌던 펌웨어를 core가 둘인 칩으로 옮긴다고 합시다. 단일 core RTOS에서는 한 순간에 task 하나만 실행됩니다. 그래서 인터럽트를 잠깐 막으면 공유 변수를 안전하게 고칠 수 있었고, 우선순위가 가장 높은 task가 도는 동안 나머지는 멈춰 있다고 믿어도 됐습니다. core가 둘이 되면 두 믿음이 모두 깨집니다. core 0이 인터럽트를 막아도 core 1은 계속 실행하고, 두 task가 정말로 동시에 돕니다.

멀티 core를 쓰는 방법은 두 갈래입니다. **SMP**(Symmetric Multi-Processing)는 OS 하나가 모든 core에 task를 나눠 줍니다. **AMP**(Asymmetric Multi-Processing)는 core마다 별도의 OS나 프로그램을 두고 메시지로 통신합니다. 주방 하나에서 요리사 둘이 같은 주문서 꽂이를 보는 것이 SMP이고, 주방을 둘로 나누고 창구로 접시를 주고받는 것이 AMP입니다. AMP는 [4-12](/blog/embedded/rtos/practical-internals/part4-12-amp-openamp)에서 다루고, 이 글은 SMP에 집중합니다.

FreeRTOS의 task와 critical section([3-01](/blog/embedded/rtos/practical-internals/part3-01-critical-section))을 써 본 독자를 대상으로 합니다. 글을 읽고 나면 `FreeRTOSConfig.h`의 SMP 설정과 task별 affinity를 이유를 대며 정하고, 단일 core용 공유 데이터 코드에서 고칠 곳을 찾을 수 있습니다.

## 실험 보드

FreeRTOS V11.3.3을 QEMU 11.2.0의 `mps2-an521` 보드에서 돌렸습니다. Arm의 Cortex-M33 두 개짜리 FPGA 보드를 흉내 낸 모델이고, 커널의 `ARM_CM33_NTZ` 포트를 고치지 않고 그대로 썼습니다. 앞 장까지는 V11.2.0과 단일 core 보드를 썼지만, Cortex-M33 SMP가 V11.3.1에 들어와서 이 글은 판과 보드를 바꿨습니다. 빌드는 Arm GNU Toolchain 14.2.Rel1 `-O2`이고, 전체 코드와 명령은 [글 끝](#전체-코드로-재현하기)에 있습니다.

QEMU를 `-accel tcg,thread=multi`로 실행하면 가상 core마다 PC의 스레드가 하나씩 붙어, 두 core가 실제로 겹쳐서 실행됩니다. 그래서 경합 결과는 돌릴 때마다 달라지고, PC가 바쁘면 tick도 몇 개씩 밀립니다. 이 글에서 볼 것은 "동시에 도는가", "값이 깨지는가", "몇 tick 뒤에 깨는가"이고, 보드의 cycle 수나 캐시 비용은 이 환경으로 알 수 없습니다. 메모리 접근 순서가 바뀌어 생기는 버그도 여기서 안 나타났다고 없다고 볼 수 없습니다. Zephyr·Linux·RP2040 설명은 실행 결과가 아니라 소스와 문서로 확인한 내용입니다.

## Ready List를 하나로 둘까, core마다 둘까

스케줄러는 실행할 수 있는 task를 ready list에 모아 두고 가장 높은 우선순위를 고릅니다([2-01](/blog/embedded/rtos/practical-internals/part2-01-ready-list)). core가 둘이면 이 list를 하나만 두고 함께 볼지, core마다 하나씩 둘지부터 정해야 합니다.

![왼쪽은 core 0과 core 1이 lock 하나를 거쳐 ready list 하나를 공유하는 구조, 오른쪽은 core마다 lock과 ready list가 따로 있고 task를 migration으로 옮기는 구조](/images/blog/rtos/diagrams/part4-07-smp-ready-lists.svg)

**하나를 공유하면** 빈 core가 list에서 바로 다음 task를 가져가므로 부하가 저절로 나뉩니다. 대신 모든 core의 스케줄링이 lock 하나를 지나가서, 한 core가 고르는 동안 다른 core는 기다립니다. core가 늘수록 기다릴 일도 늘어납니다.

공유 list에서 고르는 일은 다음 순서로 이뤄집니다. 고른 task를 lock 안에서 "실행 중"으로 표시하는 것이 핵심입니다. 이 표시가 없으면 lock을 놓자마자 다른 core가 같은 task를 또 고를 수 있습니다.

```text
schedule(core):
    lock(global_lock)
    for task in ready_list, highest priority first:
        if task is not running on another core
           and task.affinity allows core:
            mark task as running on core
            break
    unlock(global_lock)
    switch to task
```

**core마다 두면** 자기 list에서 고를 때 다른 core를 기다리지 않습니다. 대신 core 0에 task 열 개가 쌓이고 core 1이 비어 있어도 저절로 옮겨지지 않습니다. 그래서 task를 깨울 때 어느 core의 list에 넣을지 고르는 정책이 필요합니다. 그래도 치우치면 주기적으로 task를 옮기는 balancing이나, 빈 core가 남의 list에서 task를 가져오는 work stealing을 따로 만들어야 합니다. 이렇게 task가 다른 core로 옮겨 가는 것을 migration이라고 하고, 옮길 때는 상대 list의 lock도 잡아야 합니다.

| 기준 | 하나를 공유 | core마다 따로 |
| --- | --- | --- |
| 부하 나누기 | 저절로 됨 | balancing이나 work stealing 필요 |
| lock을 기다리는 때 | 모든 스케줄링 | 다른 core의 task를 깨우거나 옮길 때 |
| 맞는 경우 | core가 적고 task가 어느 core에서나 돌아도 될 때 | core가 많거나 task를 core에 고정해 둘 때 |

실제 커널의 선택도 갈립니다.

- **FreeRTOS**는 하나를 공유합니다. `pxReadyTasksLists[]`는 하나뿐이고, core마다 있는 것은 현재 task 포인터 `pxCurrentTCBs[]`입니다([2-03](/blog/embedded/rtos/practical-internals/part2-03-scheduler-algorithm)). [`prvSelectHighestPriorityTask()`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.3.3/tasks.c#L994)가 위의 두 조건을 검사하고 task에 core 번호를 적습니다.
- **Zephyr v3.7.0**도 기본은 하나입니다(문서에서는 run queue라고 부릅니다). `CONFIG_SCHED_CPU_MASK_PIN_ONLY`를 켜면 스레드마다 core를 하나씩만 지정하는 대신 [core별 list](https://github.com/zephyrproject-rtos/zephyr/blob/v3.7.0/kernel/sched.c#L90-L117)를 씁니다.
- **Linux v6.12**는 CPU마다 runqueue를 두고, 할 일이 없어진 CPU가 다른 CPU에서 task를 가져옵니다(`sched_balance_newidle()`).

FreeRTOS를 쓴다면 list 구조는 고를 수 없습니다. 정할 것은 다음 두 설정입니다.

## 빈 core가 놀 때 — configRUN_MULTIPLE_PRIORITIES

list를 공유하면 빈 core가 항상 다음 task를 가져갈 것 같지만, FreeRTOS의 기본 설정에서는 그렇지 않습니다. CPU를 100 tick 동안 쓰면 끝나는 job 두 개로 확인합니다. 우선순위 3은 core 0에, 우선순위 2는 core 1에 고정했으니 서로 자리를 다툴 이유가 없습니다.

```c title="smp-lab.c (2/7)"
static void lab_priorities(void)
{
    const UBaseType_t prio[] = { 3, 2 }, mask[] = { CORE0, CORE1 };
    start_jobs(2, prio, mask);
    printf("configRUN_MULTIPLE_PRIORITIES=%d\n", configRUN_MULTIPLE_PRIORITIES);
    for (int i = 0; i < 2; i++)
        printf("  priority %u job: ticks %3lu - %3lu on core %u\n",
               (unsigned)prio[i], (unsigned long)jobs[i].first,
               (unsigned long)jobs[i].last, jobs[i].prev);
}
```

`start_jobs()`는 job을 만들고 모두 끝날 때까지 기다리는 함수입니다. 뒤의 실험에는 도우미 함수 셋이 더 나옵니다. `spawn()`은 `xTaskCreateAffinitySet()`으로 mask를 지정해 task를 만들고, `finish()`는 끝났다고 알린 뒤 자신을 지우며, `wait_for(n)`은 task `n`개가 끝나기를 기다립니다. 같은 코드를 `configRUN_MULTIPLE_PRIORITIES`만 바꿔 두 번 돌렸습니다.

```text
configRUN_MULTIPLE_PRIORITIES=0
  priority 3 job: ticks   1 - 100 on core 0
  priority 2 job: ticks 105 - 204 on core 1
configRUN_MULTIPLE_PRIORITIES=1
  priority 3 job: ticks   1 - 100 on core 0
  priority 2 job: ticks   1 - 100 on core 1
```

![configRUN_MULTIPLE_PRIORITIES가 0이면 core 1이 우선순위 3 job이 끝날 때까지 idle로 기다렸다가 우선순위 2 job을 돌리고, 1이면 두 core가 동시에 도는 시간표](/images/blog/rtos/diagrams/part4-07-run-multiple-priorities.svg)

기본값 0에서는 core 1이 비어 있는데도 우선순위 2 job이 100 tick을 기다렸습니다. 이 설정의 스케줄러는 다른 core가 더 높은 우선순위를 돌리고 있으면 그보다 낮은 task를 고르지 않고 idle task를 돌립니다. 1로 바꾸자 두 job이 같은 tick에 시작해 같은 tick에 끝났습니다. 그림은 이 결과에서 시작할 때의 몇 tick 차이를 빼고 그린 것입니다.

0은 "높은 task가 도는 동안 낮은 task는 멈춰 있다"는 단일 core의 가정에 가깝게 동작합니다. 다만 lock은 아닙니다. 낮은 task가 도는 core에는 IPI(core 사이 인터럽트, [뒤에서](#ipi--다른-core에-알리기) 다룹니다)로 멈추라고 알릴 뿐이고, 멈췄는지 기다리지 않습니다. 그 task가 인터럽트를 막고 있으면 다시 열 때까지 높은 task와 함께 돕니다. 이 가정에 기대어 lock 없이 공유 변수를 만지던 코드는 1에서 더 쉽게 깨집니다. 그래서 순서를 이렇게 잡습니다.

1. 처음 옮길 때는 0으로 두고 동작을 확인합니다. 0에서도 우선순위가 같은 task끼리, 그리고 한 core의 ISR과 다른 core의 task는 동시에 돕니다. 이들이 함께 쓰는 데이터와 인터럽트 마스크만으로 지키던 데이터부터 고칩니다.
2. 우선순위가 다른 task 사이의 공유 데이터에도 lock을 넣은 뒤 1로 바꿉니다. 우선순위가 제각각인 시스템을 0으로 두면 두 번째 core는 대부분 놉니다.

아래 실험은 모두 1에서 돌렸습니다.

## Affinity와 Load Balancing

affinity는 task가 돌 수 있는 core를 bit mask로 적은 것입니다. bit 0이 core 0, bit 1이 core 1이라 mask 자료형 `UBaseType_t`의 bit 수가 core 수보다 적으면 안 됩니다. `configUSE_CORE_AFFINITY`가 1일 때 쓸 수 있고, 지정하지 않으면 어느 core에서나 돕니다.

### 고정하면 빈 core가 도와주지 못합니다

우선순위가 같고 CPU를 100 tick씩 쓰는 job 네 개를, mask만 바꿔 가며 돌렸습니다. 일의 총량은 400 tick이니 두 core에 고르게 나뉘면 200 tick에 끝납니다.

```c title="smp-lab.c (3/7)"
static void lab_affinity(const char *name, const UBaseType_t *mask)
{
    const UBaseType_t prio[] = { 2, 2, 2, 2 };
    unsigned last = 0, moves = 0;
    start_jobs(4, prio, mask);
    for (int i = 0; i < 4; i++) {
        if (jobs[i].last > last) last = jobs[i].last;
        moves += jobs[i].moves;
    }
    printf("affinity %-9s last job done at tick %3u, moves between cores %3u\n",
           name, last, moves);
}
```

```text
affinity any       last job done at tick 200, moves between cores 144
affinity 2 + 2     last job done at tick 200, moves between cores   0
affinity 3 + 1     last job done at tick 300, moves between cores   0
affinity 4 + 0     last job done at tick 400, moves between cores   0
```

mask를 주지 않은 `any`는 200 tick 근처에서 끝났습니다. FreeRTOS에는 주기적으로 부하를 맞추는 balancer가 따로 없습니다. 빈 core가 공유 list에서 다음 task를 고르는 것이 곧 load balancing입니다. 반면 `3 + 1`에서는 core 1이 자기 job을 끝낸 뒤 200 tick 동안 놀았고, core 0에 묶인 세 job은 300 tick이 걸렸습니다. `4 + 0`은 단일 core와 같습니다.

`any`의 대가는 마지막 숫자입니다. job들이 다른 core로 144번 옮겨 갔습니다. tick마다 같은 우선순위끼리 자리를 바꾸는 time slicing 때문입니다. core마다 캐시가 있는 칩이라면 옮길 때마다 캐시를 다시 채워야 하는데, QEMU는 이 비용을 보여 주지 않습니다. 보드에서 잴 때는 같은 core 안의 전환, 다른 core로 옮기는 전환, 다른 core를 깨우는 경우를 나눠 cycle counter로 분포를 남깁니다.

### 고정은 생성할 때 합니다

`xTaskCreate()`로 만든 뒤 `vTaskCoreAffinitySet()`으로 고정하는 코드에는 틈이 있습니다. 두 호출 사이에 다른 core가 새 task를 가져가 실행할 수 있습니다. 두 방법으로 1000번씩 만들고, 새 task가 처음 실행된 core를 셌습니다.

```c title="smp-lab.c (4/7)"
static volatile int first_core;
static void probe(void *arg)
{
    (void)arg;
    first_core = portGET_CORE_ID();
    ulTaskNotifyTake(pdTRUE, portMAX_DELAY);    /* stay alive until h is used */
    finish();
}
static void lab_pinning(void)
{
    int later = 0, at_create = 0;
    for (int i = 0; i < 1000; i++) {
        TaskHandle_t h;
        configASSERT(xTaskCreate(probe, "p", 256, NULL, 2, &h) == pdPASS);
        vTaskCoreAffinitySet(h, CORE0);
        xTaskNotifyGive(h);
        wait_for(1);
        later += first_core;
        spawn(probe, NULL, 2, CORE0, &h);
        xTaskNotifyGive(h);
        wait_for(1);
        at_create += first_core;
    }
    printf("first ran on core 1: mask set later %d/1000, at creation %d/1000\n",
           later, at_create);
}
```

```text
first ran on core 1: mask set later 41/1000, at creation 0/1000
```

나중에 고정한 쪽은 일부가 core 1에서 시작했습니다. 다섯 번 돌린 결과는 1000번 중 32~109번이었고, 생성할 때 고정한 쪽은 매번 0이었습니다. task가 첫 줄에서 core 0 전용 주변장치를 건드린다면 가끔만 나타나는 버그가 됩니다. `xTaskCreateAffinitySet()`은 task를 list에 넣기 전에 mask를 적으므로 이런 틈이 없습니다.

Zephyr는 순서로 막습니다. `k_thread_cpu_mask_*()`와 `k_thread_cpu_pin()`은 실행 가능한 스레드에 부르면 `-EINVAL`을 돌려줍니다. 그래서 시작 지연을 `K_FOREVER`로 주어 스레드를 만들고, `k_thread_cpu_pin()`의 반환값을 확인한 뒤 `k_thread_start()`를 부릅니다. v3.7.0에서 이 API를 쓰려면 `CONFIG_SCHED_CPU_MASK`와 함께 단순 list 스케줄러 `CONFIG_SCHED_DUMB`를 골라야 합니다.

### 어떤 task를 고정할까

- **마감이 있는 제어 task**는 core 하나에 고정합니다. 어느 core에서 도는지 정해져야 응답 시간을 따질 수 있습니다. 이때 그 core를 mask에 포함한 task를 전부 넣어 계산합니다. mask를 넓게 준 task도 그 core를 차지할 수 있기 때문입니다.
- **로그·통신처럼 늦어도 되는 task**는 mask를 주지 않습니다. 남는 core를 골라 쓰게 두는 편이 전체 처리량에 유리합니다.
- **특정 core의 인터럽트나 주변장치에 묶인 task**는 그 core에 고정합니다.

고정했다고 응답 시간이 보장되지는 않습니다. 그 core로 들어오는 인터럽트, 다른 core와 함께 쓰는 버스와 메모리, 다음 절의 커널 lock은 그대로 남습니다. 마감을 지키는지는 고정한 상태에서 응답 시간을 다시 재어 확인합니다.

## Critical Section을 다시 정의하기

두 core가 같은 변수에 1을 더할 때 `counter++`는 읽기·더하기·쓰기 세 명령입니다. 두 core가 다음처럼 겹치면 두 번 더했는데 값은 하나만 늘어납니다.

| 순서 | core 0 | core 1 | `counter` |
| --- | --- | --- | --- |
| 1 | 5를 읽음 | | 5 |
| 2 | | 5를 읽음 | 5 |
| 3 | 6을 씀 | | 6 |
| 4 | | 6을 씀 | 6 |

단일 core에서는 인터럽트를 막으면 1번과 3번 사이에 아무도 끼어들지 못했습니다. SMP에서도 그런지, 같은 증가를 네 가지 방법으로 감싸 비교합니다. `portSET_INTERRUPT_MASK()`는 호출한 core에서 `configMAX_SYSCALL_INTERRUPT_PRIORITY`까지의 인터럽트만 막는 포트 매크로입니다. 그보다 급한 인터럽트는 커널 API를 부르지 않는다는 약속으로 열어 둡니다([3-01](/blog/embedded/rtos/practical-internals/part3-01-critical-section)).

```c title="smp-lab.c (5/7)"
enum guard { NONE, IRQ_MASK, SUSPEND_ALL, CRITICAL };
static const char *const guard_name[] = {
    "none", "irq mask", "vTaskSuspendAll", "taskENTER_CRITICAL"
};
static const uint32_t loops[] = { 2000000, 2000000, 200000, 200000 };
static volatile uint32_t counter;
static volatile uint8_t ready[2];

static void add(enum guard g, int id)
{
    ready[id] = 1;
    while (!ready[!id]) {}          /* start together */
    for (uint32_t i = 0; i < loops[g]; i++) {
        uint32_t saved = 0;
        if (g == IRQ_MASK)    saved = portSET_INTERRUPT_MASK();
        if (g == SUSPEND_ALL) vTaskSuspendAll();
        if (g == CRITICAL)    taskENTER_CRITICAL();
        counter++;
        if (g == CRITICAL)    taskEXIT_CRITICAL();
        if (g == SUSPEND_ALL) (void)xTaskResumeAll();
        if (g == IRQ_MASK)    portCLEAR_INTERRUPT_MASK(saved);
    }
    finish();
}
static void adder0(void *arg) { add((enum guard)(uintptr_t)arg, 0); }
static void adder1(void *arg) { add((enum guard)(uintptr_t)arg, 1); }

static void lab_counter(enum guard g, UBaseType_t second)
{
    counter = 0;
    ready[0] = ready[1] = 0;
    spawn(adder0, (void *)g, 2, CORE0, NULL);
    spawn(adder1, (void *)g, 2, second, NULL);
    wait_for(2);
    printf("cores %s  %-18s %7lu / %7lu\n",
           second == CORE0 ? "0,0" : "0,1", guard_name[g],
           (unsigned long)counter, (unsigned long)(2 * loops[g]));
}
```

```text
cores 0,0  irq mask           4000000 / 4000000
cores 0,1  none               2031937 / 4000000
cores 0,1  irq mask           3589896 / 4000000
cores 0,1  vTaskSuspendAll     400000 /  400000
cores 0,1  taskENTER_CRITICAL  400000 /  400000
```

첫 줄과 셋째 줄은 같은 함수입니다. 두 task를 core 0에 두면 인터럽트 마스크만으로 정확하고, core 0과 1에 나눠 두면 증가분이 사라집니다. 컴파일러도 커널도 경고하지 않습니다. 마스크 쪽이 `none`보다 덜 잃은 것은 일부라도 보호돼서가 아닙니다. 마스크를 켜고 끄는 데 시간을 쓰느라 `counter++`끼리 겹칠 기회가 줄었을 뿐입니다. 잃어버리는 양은 실행마다 다릅니다. 같은 실험을 12번 더 돌렸더니 아무 보호도 없는 `none`이 두 번은 400만을 정확히 맞췄습니다. 시험을 통과했다고 안전한 코드는 아닙니다. 아래 두 방법의 반복 횟수가 적은 것은 lock을 기다리느라 오래 걸리기 때문입니다.

SMP용 `taskENTER_CRITICAL()`은 두 가지 일을 합니다. 자기 core의 인터럽트를 막고, 이어서 커널의 task lock을 먼저, ISR lock을 나중에 잡습니다([`vTaskEnterCritical()`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.3.3/tasks.c#L7129)). 인터럽트 마스크는 같은 core의 ISR을, lock은 다른 core를 막습니다. 잡는 순서도 정해져 있습니다. 두 core가 두 lock을 서로 반대 순서로 잡으면 상대가 쥔 것을 기다리며 둘 다 멈추기 때문입니다.

마스크와 lock 중 하나만으로는 모자랍니다. lock만 잡고 인터럽트를 열어 두면 같은 core의 ISR이 끼어듭니다. 재진입을 허용하지 않는 lock이면 ISR은 풀리기를 영원히 기다립니다. lock을 쥔 task는 ISR이 끝나야 다시 실행되기 때문입니다. FreeRTOS의 두 lock처럼 같은 core의 재진입을 허용하면, ISR이 그대로 들어와 고치던 데이터를 봅니다.

`vTaskSuspendAll()`도 정확했습니다. SMP에서는 이 함수가 task lock을 쥔 채 돌아오고 `xTaskResumeAll()`이 놓기 때문입니다. 다만 막히는 것은 task lock을 잡는 코드, 곧 다른 task의 `taskENTER_CRITICAL()`과 `vTaskSuspendAll()`뿐입니다. ISR의 `taskENTER_CRITICAL_FROM_ISR()`은 ISR lock만 잡으므로 **ISR과 나누는 데이터에는 쓸 수 없습니다**. 이미 다른 core에서 돌고 있는 task가 lock 없이 변수를 만져도 그대로 통과합니다. 어느 방법이든 **그 데이터를 만지는 모든 코드가 같은 lock을 써야** 합니다.

### 커널 lock은 시스템 전체가 함께 씁니다

FreeRTOS의 두 lock은 스케줄러와 커널 API도 함께 씁니다. core 1의 task가 `taskENTER_CRITICAL()`을 오래 쥐면 core 0은 task를 바꾸지 못하고, core 0의 tick ISR도 ISR lock을 기다립니다([`SysTick_Handler()`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.3.3/portable/GCC/ARM_CM33_NTZ/non_secure/port.c#L1077)). 관계없는 core에 고정해 둔 제어 task까지 늦어지므로, 단일 core 때보다 더 짧게 잡아야 합니다. 공유 변수마다 어느 core의 누가 만지는지, task인지 ISR인지를 먼저 적고 아래에서 고릅니다.

| 누가 만지는 데이터인가 | 쓸 것 |
| --- | --- |
| task끼리만, 오래 걸릴 수 있음 | mutex |
| task와 ISR, 몇 줄짜리 갱신 | `taskENTER_CRITICAL()`, ISR에서는 `taskENTER_CRITICAL_FROM_ISR()` |
| 커널과 무관한 짧은 갱신이 잦음 | 인터럽트 마스크와 전용 spinlock |

마지막 줄의 spinlock은 풀릴 때까지 task를 재우지 않고 반복해서 확인하며 기다리는 lock입니다. [4-08](/blog/embedded/rtos/practical-internals/part4-08-spinlock-smp)에서 만듭니다. Linux 드라이버의 `spin_lock_irqsave()`가 이 조합을 한 함수로 묶은 것입니다. Zephyr도 데이터마다 `k_spinlock`을 따로 두라고 권하고, 단일 core 시절의 `irq_lock()`은 SMP에서 전역 spinlock 하나로 동작하게 해 두었습니다.

## IPI — 다른 core에 알리기

core 0이 core 1에서 돌아야 할 task를 깨웠다면, core 1에 "다시 골라라"라고 알려야 합니다. 이때 보내는 인터럽트가 IPI(Inter-Processor Interrupt)입니다. 다른 일을 하고 있는 옆 요리사의 어깨를 두드리는 것과 같습니다.

두드리는 하드웨어는 칩마다 다릅니다. Cortex-A의 인터럽트 컨트롤러 GIC에는 소프트웨어로 발생시키는 SGI(Software Generated Interrupt)가 있고, RP2040은 core 사이 FIFO의 인터럽트를 씁니다. AN521 보드에는 core 사이에 MHU(Message Handling Unit)라는 작은 mailbox가 있습니다. 첫 번째 MHU(MHU0)의 레지스터에 값을 쓰면 상대 core에 IRQ 6이 걸립니다.

```c title="an521-smp.c"
#include "FreeRTOS.h"
#include "task.h"

#define REG(a)      (*(volatile uint32_t *)(a))
#define INITSVTOR1  REG(0x50021114)            /* core 1 vector table */
#define CPUWAIT     REG(0x50021118)            /* bit n = 1 holds core n */
#define MHU0(off)   REG(0x50003000 + (off))    /* mailbox between the cores */
#define ICSR        REG(0xE000ED04)

extern uint32_t vectors1[];
volatile uint32_t ipi_sent[2];

/* configWAKE_SECONDARY_CORES: release core 1 from reset hold. */
BaseType_t an521_wake_core1(void)
{
    INITSVTOR1 = (uint32_t)vectors1;
    CPUWAIT = 0;
    return pdTRUE;
}

/* portYIELD_CORE(): raise the MHU0 interrupt on the target core. */
void vInterruptCore(uint8_t core)
{
    ipi_sent[core]++;
    MHU0(core ? 0x14 : 0x04) = 1;              /* CPUnINTR_SET */
}

/* Runs on the interrupted core and asks it to pick a task again. */
void MHU0_Handler(void)
{
    MHU0(portGET_CORE_ID() ? 0x18 : 0x08) = 1; /* CPUnINTR_CLR */
    ICSR = 1u << 28;                           /* pend PendSV */
}
```

FreeRTOS가 IPI를 쓰는 목적은 재스케줄링 하나입니다. 커널이 [`prvYieldForTask()`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.3.3/tasks.c#L879)에서 양보할 core를 고르고 `portYIELD_CORE()`를 부르면, 이 포트에서는 `vInterruptCore()`가 실행됩니다. 인터럽트를 받은 core는 PendSV(task 전환을 맡는 예외, [2-04](/blog/embedded/rtos/practical-internals/part2-04-context-switch))를 예약해 task를 다시 고릅니다. 이미 양보를 요청해 둔 core는 `taskTASK_SCHEDULED_TO_YIELD`로 표시해 두고 다시 보내지 않으므로, 깨우는 횟수와 IPI 횟수가 늘 같지는 않습니다. Linux는 `smp_call_function_single()`로 다른 CPU에서 함수를 실행시키는 데도 IPI를 씁니다.

core 0의 task가 `xTaskNotifyGive()`로 다른 task를 깨우고, IPI 횟수와 깨어나기까지의 tick을 셌습니다. `holder`는 core 1을 30 tick 동안 차지하는 낮은 우선순위 task입니다.

```c title="smp-lab.c (6/7)"
extern volatile uint32_t ipi_sent[2];
static volatile TickType_t woke;
static volatile int holding;

static void waiter(void *arg)
{
    (void)arg;
    ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
    woke = xTaskGetTickCount();
    finish();
}
static void holder(void *mask)      /* keeps core 1 busy for 30 ticks */
{
    uint32_t saved = mask ? portSET_INTERRUPT_MASK() : 0;
    TickType_t start = xTaskGetTickCount();
    holding = 1;
    while (xTaskGetTickCount() - start < 30) {}
    if (mask) portCLEAR_INTERRUPT_MASK(saved);
    finish();
}
static void lab_wake(const char *name, UBaseType_t core, int hold, int mask)
{
    TaskHandle_t w;
    spawn(waiter, NULL, 3, core, &w);
    do vTaskDelay(2); while (eTaskGetState(w) != eBlocked);
    holding = 0;
    if (hold) {
        spawn(holder, (void *)mask, 2, core, NULL);
        while (!holding) {}
    }
    /* let IPIs already sent by the last tick be handled first */
    for (volatile int i = 0; i < 20000; i++) {}
    uint32_t before = ipi_sent[1];
    TickType_t given = xTaskGetTickCount();
    xTaskNotifyGive(w);
    uint32_t ipis = ipi_sent[1] - before;
    wait_for(1 + hold);
    printf("%-24s IPIs to core 1: %lu  wake-up after %2lu ticks\n", name,
           (unsigned long)ipis, (unsigned long)(woke - given));
}
```

```text
waiter on core 0         IPIs to core 1: 0  wake-up after  0 ticks
core 1 idle              IPIs to core 1: 1  wake-up after  0 ticks
core 1 busy              IPIs to core 1: 1  wake-up after  0 ticks
core 1 busy, irq masked  IPIs to core 1: 1  wake-up after 30 ticks
```

기다리는 task가 같은 core에 있으면 IPI가 필요 없습니다. core 1에 있으면 한 번 보내고(tick이 이미 요청해 둔 양보와 겹치면 0이 나오기도 합니다), core 1이 바쁘더라도 곧 선점합니다. 그런데 `holder`가 인터럽트를 막고 있으면 같은 IPI를 보내고도 약 30 tick 뒤에야 깨어났습니다. 보낸 쪽은 할 일을 다 했지만 받는 쪽이 인터럽트를 열 때까지 처리되지 않습니다. 그래서 core 1의 응답 시간을 따질 때는 core 1에서 가장 길게 인터럽트를 막는 구간을 더합니다.

## SMP를 켜는 데 필요한 포트와 보드 코드

`configNUMBER_OF_CORES`를 2로 바꾸는 것만으로는 SMP가 되지 않습니다. 단일 core 포트에서는 `FreeRTOS.h`가 `portGET_CORE_ID` 같은 매크로가 없다며 빌드를 멈춥니다. 커널 저장소에서 SMP를 지원하는 포트는 버전마다 늘었습니다.

| 버전 | SMP 포트 |
| --- | --- |
| V11.0.0 | RP2040, XCORE.AI |
| V11.2.0 | Renesas F1Kx 추가 |
| V11.3.0 | Cortex-R82 추가 |
| V11.3.1 | Cortex-M33 추가(TrustZone과 MPU를 쓰지 않는 `ARM_CM33_NTZ`) |

V11.3.1의 변경 기록은 "Armv8-M ports"라고 넓게 적지만, 포트 헤더는 검증된 `ARM_CM33_NTZ`가 아니면 `#error`로 막습니다. 이 목록 밖에도 있습니다. ESP32는 Espressif가 관리하는 별도의 SMP 커널을 쓰고, 듀얼 Cortex-M33 칩인 RP2350의 포트는 커뮤니티 포트 저장소에 있습니다.

Cortex-M33 포트를 새 보드에 올릴 때 직접 채울 것은 다섯 가지입니다.

| 채울 것 | 하는 일 | AN521에서 |
| --- | --- | --- |
| `configCORE_ID_REGISTER` | 읽으면 자기 core 번호가 나오는 주소 | `0x5001F000` |
| `configWAKE_SECONDARY_CORES` | 멈춰 있는 core 1을 깨움 | 벡터 테이블 주소를 쓰고 `CPUWAIT`를 0으로 |
| `vInterruptCore()` | IPI를 보냄 | MHU0 |
| core 1의 reset 코드 | 인터럽트 우선순위 설정, 준비 완료 표시, `svc 102`로 첫 task 시작 | `core1_reset()` |
| core마다 `ACTLR.EXTEXCLALL` 또는 shareable MPU 영역 | 두 core의 LDREX/STREX가 서로를 보게 함([4-08](/blog/embedded/rtos/practical-internals/part4-08-spinlock-smp#두-core가-같은-감시-장치를-보는가)) | 이 글의 코드에는 없음. QEMU에서는 없어도 동작 |

`vInterruptCore()`는 특히 빠뜨리기 쉽습니다. 포트에 아무 일도 하지 않는 weak 함수(같은 이름의 함수를 정의하면 그쪽으로 바뀌는 기본 함수)가 들어 있어서, 정의하지 않아도 빌드가 됩니다. 그러면 core 1에 다시 고르라고 알릴 방법이 없습니다. 이 글의 코드에서 이 함수만 빼면 오류 없이 빌드되지만, core 1에 고정한 첫 job이 시작하지 못해 첫 줄도 출력되지 않습니다.

## 캐시가 있는 SMP와 없는 SMP

core마다 데이터 캐시가 있는 칩에서는 두 core가 같은 캐시 라인을 번갈아 쓸 때마다 라인이 core 사이를 오갑니다. 서로 다른 변수라도 한 라인에 들어 있으면 같은 비용이 듭니다. 이를 false sharing이라고 하며, [Performance Engineering 4-09](/blog/embedded/performance-engineering/part4-09-cache-coherency)에서 다룹니다. ready list와 lock도 여러 core가 함께 쓰는 데이터라 예외가 아닙니다.

반대로 캐시가 없는 곳에 캐시 처방을 하는 실수도 있습니다. RP2040의 16 KB 캐시는 XIP(eXecute In Place, 외부 flash의 코드를 바로 실행하는 방식) 전용입니다. datasheet 2.6.3.1절도 이 캐시가 flash 접근에만 관여하므로, flash를 다시 쓸 때가 아니면 캐시 일관성을 고려할 필요가 없다고 설명합니다. SRAM의 값을 다른 core에 보이려고 캐시를 flush할 일이 없습니다. 필요한 것은 동기화이고, RP2040에는 이를 위한 하드웨어 spinlock이 32개 있습니다.

## 자주 하는 실수

- **인터럽트만 막고 공유 변수를 고칩니다.** 다음 코드는 단일 core에서만 안전합니다.

```c
/* 회피: masks this core only, other cores still enter */
__disable_irq();
shared_total += sample;
__enable_irq();

/* Good: masks this core and takes the kernel locks */
taskENTER_CRITICAL();
shared_total += sample;
taskEXIT_CRITICAL();
```

- **우선순위로 배제합니다.** "나보다 낮은 task는 지금 못 돈다"는 `configRUN_MULTIPLE_PRIORITIES`가 1이면 거짓입니다.
- **spinlock을 쥔 채 block합니다.** 그 lock을 기다리는 core는 task가 다시 깨어날 때까지 헛돕니다. 기다릴 일이 있으면 mutex를 씁니다.
- **affinity를 lock 대신 씁니다.** 두 task를 같은 core에 고정하면 동시에 돌지는 않지만 선점은 여전히 일어납니다. 나중에 누가 mask를 넓히면 두 core 사이의 경합까지 생깁니다.

## 전체 코드로 재현하기

아래 파일을 한 폴더에 두고 커널을 받습니다. `smp-lab.c`는 (1/7)부터 (7/7)까지 번호 순서로 이어 붙인 파일입니다. `printf()`는 디버거 통로로 글자를 내보내는 semihosting을 써서 UART 드라이버가 필요 없습니다.

`rdimon.specs`가 들어 있는 [Arm GNU Toolchain](https://developer.arm.com/downloads/-/arm-gnu-toolchain-downloads)의 `bin`을 `PATH` 앞에 둡니다. newlib이 없는 배포판(예: Homebrew의 `arm-none-eabi-gcc`)으로 빌드하면 `cannot read spec file 'rdimon.specs'`로 멈춥니다.

```bash
git clone --depth 1 -b V11.3.3 https://github.com/FreeRTOS/FreeRTOS-Kernel.git
bash build.sh
```

<details>
<summary>build.sh, 설정, 실험 코드, 보드 시작 코드 전체</summary>

```bash title="build.sh"
K=FreeRTOS-Kernel
P=$K/portable/GCC/ARM_CM33_NTZ/non_secure
for multi in 0 1; do
  arm-none-eabi-gcc -mcpu=cortex-m33 -mthumb -mfloat-abi=soft -O2 -Wall \
    -DconfigRUN_MULTIPLE_PRIORITIES=$multi -I. -I$K/include -I$P \
    -nostartfiles -T an521.ld --specs=rdimon.specs -o smp-$multi.elf \
    smp-lab.c an521-smp.c startup.c $K/tasks.c $K/list.c $K/queue.c \
    $K/portable/MemMang/heap_4.c $P/port.c $P/portasm.c
  qemu-system-arm -M mps2-an521 -accel tcg,thread=multi \
    -nographic -semihosting -kernel smp-$multi.elf
done
```

```c title="FreeRTOSConfig.h"
#define configNUMBER_OF_CORES            2
#define configUSE_CORE_AFFINITY          1
#ifndef configRUN_MULTIPLE_PRIORITIES    /* build.sh passes 0 or 1 */
#define configRUN_MULTIPLE_PRIORITIES    1
#endif
#define configCORE_ID_REGISTER           0x5001F000   /* reads 0 or 1 */
#define configWAKE_SECONDARY_CORES       an521_wake_core1

#define configENABLE_TRUSTZONE           0
#define configRUN_FREERTOS_SECURE_ONLY   1
#define configENABLE_FPU                 0
#define configENABLE_MPU                 0
#define configCPU_CLOCK_HZ               20000000
#define configTICK_RATE_HZ               1000
#define configTICK_TYPE_WIDTH_IN_BITS    TICK_TYPE_WIDTH_32_BITS
#define configMAX_SYSCALL_INTERRUPT_PRIORITY 0x40
#define configMAX_PRIORITIES             6
#define configMINIMAL_STACK_SIZE         256
#define configTOTAL_HEAP_SIZE            65536
#define configUSE_PREEMPTION             1
#define configUSE_IDLE_HOOK              0
#define configUSE_PASSIVE_IDLE_HOOK      0
#define configUSE_TICK_HOOK              1
#define INCLUDE_vTaskDelete              1
#define INCLUDE_vTaskDelay               1
#define INCLUDE_vTaskSuspend             1
#define INCLUDE_eTaskGetState            1
extern void lab_assert(const char *file, int line);
#define configASSERT(x)  do { if (!(x)) lab_assert(__FILE__, __LINE__); } while (0)
```

job이 쓴 CPU 시간은 tick hook이 셉니다. tick마다 각 core에서 돌고 있는 task를 확인해, job이면 1을 더합니다. PC가 느려도 tick 수로 비교할 수 있습니다.

```c title="smp-lab.c (1/7)"
#include <stdio.h>
#include <unistd.h>
#include "FreeRTOS.h"
#include "task.h"

#define ANY    tskNO_AFFINITY
#define CORE0  ((UBaseType_t)1 << 0)
#define CORE1  ((UBaseType_t)1 << 1)
#define NEED   100u                 /* CPU ticks each job consumes */

typedef struct {
    TaskHandle_t handle;
    TickType_t first, last;         /* ticks since the lab started */
    volatile unsigned used;         /* ticks this job was on a core */
    unsigned cores, moves, prev;
} job_t;
static job_t jobs[4];
static TickType_t t0;
static TaskHandle_t control;

/* Runs on core 0 every tick: which job is on each core right now? */
void vApplicationTickHook(void)
{
    for (BaseType_t core = 0; core < configNUMBER_OF_CORES; core++) {
        TaskHandle_t now = xTaskGetCurrentTaskHandleForCore(core);
        for (int i = 0; i < 4; i++) {
            job_t *j = &jobs[i];
            if (j->handle != now || j->used == NEED) continue;
            j->last = xTaskGetTickCountFromISR() - t0;
            if (j->used++ == 0) j->first = j->last;
            else if (j->prev != (unsigned)core) j->moves++;
            j->prev = core;
            j->cores |= 1u << core;
        }
    }
}

static void finish(void) { xTaskNotifyGive(control); vTaskDelete(NULL); }
static void wait_for(int n)
{
    while (n-- > 0) ulTaskNotifyTake(pdFALSE, portMAX_DELAY);
    /* control + 2 idle tasks left: every deleted task has been freed */
    while (uxTaskGetNumberOfTasks() > 3) vTaskDelay(1);
}
static void job(void *arg)
{
    job_t *j = arg;
    while (j->used < NEED) {}
    finish();
}
static void spawn(TaskFunction_t fn, void *arg, UBaseType_t prio,
                  UBaseType_t mask, TaskHandle_t *out)
{
    configASSERT(xTaskCreateAffinitySet(fn, "lab", 256, arg, prio,
                                        mask, out) == pdPASS);
}
static void start_jobs(int n, const UBaseType_t *prio, const UBaseType_t *mask)
{
    t0 = xTaskGetTickCount();
    for (int i = 0; i < 4; i++) jobs[i] = (job_t){ 0 };
    for (int i = 0; i < n; i++)
        spawn(job, &jobs[i], prio[i], mask[i], &jobs[i].handle);
    wait_for(n);
}
```

```c title="smp-lab.c (7/7)"
static void control_task(void *arg)
{
    (void)arg;
    lab_priorities();
    if (configRUN_MULTIPLE_PRIORITIES == 1) {
        lab_affinity("any", (UBaseType_t[]){ ANY, ANY, ANY, ANY });
        lab_affinity("2 + 2", (UBaseType_t[]){ CORE0, CORE0, CORE1, CORE1 });
        lab_affinity("3 + 1", (UBaseType_t[]){ CORE0, CORE0, CORE0, CORE1 });
        lab_affinity("4 + 0", (UBaseType_t[]){ CORE0, CORE0, CORE0, CORE0 });
        lab_pinning();
        lab_counter(IRQ_MASK, CORE0);
        for (int g = NONE; g <= CRITICAL; g++) lab_counter(g, CORE1);
        lab_wake("waiter on core 0", CORE0, 0, 0);
        lab_wake("core 1 idle", CORE1, 0, 0);
        lab_wake("core 1 busy", CORE1, 1, 0);
        lab_wake("core 1 busy, irq masked", CORE1, 1, 1);
    }
    fflush(stdout);
    _exit(0);
}
int main(void)
{
    xTaskCreateAffinitySet(control_task, "control", 1024, NULL, 4,
                           CORE0, &control);
    vTaskStartScheduler();
    return 0;
}
```

나머지는 보드 시작 코드와 링커 스크립트입니다. QEMU가 ELF의 `.data`를 RAM에 바로 올려 주고 `.bss`도 0으로 채워 주므로 복사 코드를 생략했습니다. 실제 보드의 시작 코드로는 쓸 수 없습니다.

```c title="startup.c"
#include <stdio.h>
#include <unistd.h>
#include "FreeRTOS.h"
#include "task.h"

extern int main(void);
extern void initialise_monitor_handles(void);
extern void vPortConfigureInterruptPriorities(void);
extern void SVC_Handler(void), PendSV_Handler(void);
extern void SysTick_Handler(void), MHU0_Handler(void);
extern volatile uint8_t ucSecondaryCoresReadyFlags[];
static uint32_t stack0[1024], stack1[512];

static void enable_ipi(void)
{
    *(volatile uint8_t *)0xE000E406 = 0xE0;     /* IRQ 6 below the syscall mask */
    *(volatile uint32_t *)0xE000E100 = 1u << 6; /* enable IRQ 6 = MHU0 */
}
void core0_reset(void)
{
    initialise_monitor_handles();               /* printf over semihosting */
    enable_ipi();
    main();
    for (;;) {}
}
static void core1_reset(void)
{
    vPortConfigureInterruptPriorities();
    enable_ipi();
    ucSecondaryCoresReadyFlags[0] = pdTRUE;
    __asm volatile("svc 102");                  /* portSVC_START_SCHEDULER */
    for (;;) {}
}
void lab_assert(const char *file, int line)
{
    printf("ASSERT %s:%d\n", file, line);
    fflush(stdout);
    _exit(1);
}
static void fault(void) { lab_assert("fault", 0); }

typedef void (*vector_t)(void);
#define TABLE(stack, reset) { (vector_t)(stack + sizeof stack / 4), reset, \
    fault, fault, fault, fault, fault, fault, 0, 0, 0, SVC_Handler,        \
    fault, 0, PendSV_Handler, SysTick_Handler, [16 + 6] = MHU0_Handler }
__attribute__((section(".vectors0"), used))
const vector_t table0[128] = TABLE(stack0, core0_reset);
__attribute__((section(".vectors1"), used))
const vector_t table1[128] = TABLE(stack1, core1_reset);
```

```text title="an521.ld"
ENTRY(core0_reset)
SECTIONS {
  .text 0x10000000 : {
    KEEP(*(.vectors0))  . = ALIGN(512);
    vectors1 = .;  KEEP(*(.vectors1))
    *(.text* .rodata* .ARM.*)
  }
  .data 0x38000000 : { *(.data*) }
  .bss : { *(.bss* COMMON)  . = ALIGN(8);  end = .; }
}
```

</details>

## 정리

- FreeRTOS SMP는 ready list 하나를 모든 core가 공유하고, 빈 core가 거기서 고르는 것이 곧 load balancing입니다.
- 기본 설정에서는 다른 core가 더 높은 우선순위를 돌리는 동안 낮은 task가 기다립니다. 공유 데이터에 lock을 넣은 뒤 `configRUN_MULTIPLE_PRIORITIES`를 1로 바꿉니다.
- 마감이 있는 task만 고정하고, mask는 생성할 때 줍니다. 치우쳐 고정하면 옆 core가 놀아도 늦게 끝납니다.
- 인터럽트 마스크는 자기 core만 막습니다. 다른 core까지 막으려면 lock이 함께 필요하고, 커널 lock을 오래 쥐면 모든 core가 늦어집니다.
- 다른 core를 깨우는 시간에는 그 core가 인터럽트를 막는 시간이 더해집니다.

다음 [4-08](/blog/embedded/rtos/practical-internals/part4-08-spinlock-smp)에서는 이 글에서 커널이 대신 잡아 준 spinlock을 직접 만들며 각 부품이 어떤 고장을 막는지 확인하고, 기다린 순서를 지키는 lock까지 살펴봅니다.

## 근거 자료

- FreeRTOS-Kernel V11.3.3: [tasks.c](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.3.3/tasks.c)(task 선택, 양보, critical section), [FreeRTOS.h](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.3.3/include/FreeRTOS.h)(SMP 설정의 기본값과 필수 매크로), [ARM_CM33_NTZ 포트](https://github.com/FreeRTOS/FreeRTOS-Kernel/tree/V11.3.3/portable/GCC/ARM_CM33_NTZ/non_secure), [History.txt](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.3.3/History.txt)(버전별 SMP 포트)
- QEMU v11.2.0: [MPS2/MPS3 보드 문서](https://www.qemu.org/docs/master/system/arm/mps2.html), [armsse-mhu.c](https://gitlab.com/qemu-project/qemu/-/blob/v11.2.0/hw/misc/armsse-mhu.c)와 [iotkit-sysctl.c](https://gitlab.com/qemu-project/qemu/-/blob/v11.2.0/hw/misc/iotkit-sysctl.c)(MHU, `INITSVTOR1`, `CPUWAIT` 레지스터)
- Zephyr v3.7.0: [SMP 문서](https://docs.zephyrproject.org/3.7.0/kernel/services/smp/smp.html), [kernel/Kconfig](https://github.com/zephyrproject-rtos/zephyr/blob/v3.7.0/kernel/Kconfig#L121-L154)(CPU mask 조건), [cpu_mask.c](https://github.com/zephyrproject-rtos/zephyr/blob/v3.7.0/kernel/cpu_mask.c)
- Linux v6.12: [kernel/sched/core.c](https://github.com/torvalds/linux/blob/v6.12/kernel/sched/core.c#L120)(CPU별 runqueue), [include/linux/smp.h](https://github.com/torvalds/linux/blob/v6.12/include/linux/smp.h#L50)
- [ESP-IDF v5.4 FreeRTOS 문서](https://docs.espressif.com/projects/esp-idf/en/v5.4/esp32/api-reference/system/freertos_idf.html)(별도 SMP 커널), [커뮤니티 RP2350 포트](https://github.com/FreeRTOS/FreeRTOS-Kernel-Community-Supported-Ports/tree/main/GCC/RP2350_ARM_NTZ)(2026-12 확인)
- [RP2040 datasheet](https://datasheets.raspberrypi.com/rp2040/rp2040-datasheet.pdf): 2.3.1.3 Hardware Spinlocks, 2.6.3.1 XIP Cache

## 관련 항목

- [2-03: Scheduler Algorithm](/blog/embedded/rtos/practical-internals/part2-03-scheduler-algorithm) — 단일 core에서 다음 task를 고르는 방법
- [3-01: Critical Section](/blog/embedded/rtos/practical-internals/part3-01-critical-section) — BASEPRI와 중첩, 이 글의 출발점이 되는 단일 core 규칙
- [4-08: SMP Spinlock](/blog/embedded/rtos/practical-internals/part4-08-spinlock-smp) — lock 자체의 구현과 공정성
- [4-12: AMP와 OpenAMP](/blog/embedded/rtos/practical-internals/part4-12-amp-openamp) — core마다 다른 OS를 돌리는 구성
- [Performance Engineering 4-10: SMP Analysis](/blog/embedded/performance-engineering/part4-10-smp-analysis) — Linux에서 migration과 CPU별 부하를 재는 방법
