---
title: "Practical RTOS Internals — 실시간 커널 내부 분석 시리즈 소개"
slug: "embedded/rtos/practical-internals/00-preface"
date: 2026-05-04T09:00:00
description: "태스크가 왜 늦게 깨어나는지, 남은 heap이 있는데 할당이 왜 실패하는지를 커널 소스에서 찾습니다. FreeRTOS의 xSemaphoreTake()로 소스 읽는 다섯 단계를 연습하고, 본문 52편을 증상별로 안내합니다."
series: "Practical RTOS Internals"
seriesOrder: 0
tags: [rtos, freertos, zephyr, scheduler, context-switch, embedded, arm, risc-v]
type: tech
featured: true
topics: ["embedded", "embedded/rtos"]
---

```c
xSemaphoreTake(xSensorReady, pdMS_TO_TICKS(10));
```

FreeRTOS를 쓰면 이런 줄을 하루에도 몇 번씩 적습니다. semaphore가 오면 깨어나고, 10 ms 안에 안 오면 포기한다는 뜻입니다. API 설명은 여기까지입니다. 그런데 제품에서 생기는 질문은 그다음에 있습니다.

- 신호를 보냈는데 태스크가 왜 이렇게 늦게 깨어나지?
- 검사하고 잠드는 그 사이에 신호가 오면 어떻게 되지?
- 여러 태스크가 기다리면 누가 먼저 받지?

이 시리즈는 FreeRTOS와 Zephyr를 중심으로 RTOS(Real-Time Operating System)의 소스를 열어 이런 질문에 답합니다. 본문은 5개 Part 52편입니다. 이 소개 글에서는 지금 겪는 문제에 맞는 글을 고르고, 커널 소스를 읽는 순서를 함수 하나로 연습합니다.

## 읽기 전에 알아 둘 것

C의 포인터·구조체·함수 포인터를 읽을 수 있으면 됩니다. RTOS를 한 번이라도 써 봤다면 좋지만, 처음이라면 태스크와 스케줄러부터 설명하는 Part 1에서 시작합니다. Part 2의 컨텍스트 스위치 글은 레지스터와 스택을 다루므로 Arm이나 RISC-V 어셈블리를 조금 읽을 수 있으면 편합니다. API를 언제 어떻게 쓰는지가 먼저 궁금하면 [Modern Embedded Recipes Part 6](/blog/embedded/modern-recipes/part6-01-rtos-decision)이 더 가깝습니다.

## 지금 겪는 문제에서 시작합니다

| 증상이나 질문 | 읽을 순서 | 그 글이 보여 주는 것 |
|---|---|---|
| 태스크가 늦게 깨어납니다 | [추적](/blog/embedded/rtos/practical-internals/part2-11-tracing-observability) → [지연 구간 재기](/blog/embedded/rtos/practical-internals/part2-10-scheduler-latency) → [우선순위 역전](/blog/embedded/rtos/practical-internals/part3-04-priority-inversion) | 늦은 태스크가 아니라 그 사이에 CPU를 쓴 코드를 찾습니다 |
| ISR(Interrupt Service Routine)에서 깨운 태스크가 다음 tick(커널의 주기 인터럽트)에야 돕니다 | [ISR-safe API](/blog/embedded/rtos/practical-internals/part3-09-isr-safe-api) → [인터럽트와 RTOS](/blog/embedded/rtos/practical-internals/part1-05-interrupts-rtos) | `portYIELD_FROM_ISR()`을 빠뜨렸을 때의 차이를 실행으로 확인합니다 |
| mutex를 놓았는데도 태스크의 우선순위가 원래대로 내려오지 않습니다 | [우선순위 상속](/blog/embedded/rtos/practical-internals/part3-05-priority-inheritance) | FreeRTOS는 mutex를 여러 개 쥐고 있으면 마지막 하나를 놓을 때 되돌립니다 |
| 두 태스크만 멈추고 나머지는 멀쩡합니다 | [데드락](/blog/embedded/rtos/practical-internals/part3-10-deadlock) | 쥔 태스크는 커널 API로, 기다리는 대상은 직접 남긴 기록으로 읽어 그립니다 |
| free heap이 충분한데 할당이 실패합니다 | [메모리 요구사항](/blog/embedded/rtos/practical-internals/part4-01-realtime-memory) → [heap_1~5](/blog/embedded/rtos/practical-internals/part4-02-freertos-heap) → [메모리 풀](/blog/embedded/rtos/practical-internals/part4-05-memory-pool) | 남은 용량이 아니라 가장 큰 빈 block을 봅니다 |
| 스택 검사를 켰는데 못 잡고 HardFault가 납니다 | [스택 오버플로](/blog/embedded/rtos/practical-internals/part4-06-stack-overflow) | 검사가 도는 시점과, 검사마다 놓치는 넘침이 다릅니다 |
| 타이머 콜백이 몰려서 실행됩니다 | [Software Timer](/blog/embedded/rtos/practical-internals/part4-09-software-timer) | 콜백은 데몬 태스크 하나가 차례로 부릅니다 |
| 저전력에서 tick이 필요 이상으로 깨웁니다 | [Tickless](/blog/embedded/rtos/practical-internals/part2-09-tickless) | 한 번에 건너뛸 수 있는 tick 수를 계산하고, 깊은 잠에서 SysTick이 멈추는지 봅니다 |
| 코어를 둘로 늘리자 멀쩡하던 코드가 깨집니다 | [SMP 설계](/blog/embedded/rtos/practical-internals/part4-07-smp-rtos) → [Spinlock](/blog/embedded/rtos/practical-internals/part4-08-spinlock-smp) | 인터럽트를 막아도 다른 코어는 막지 못합니다 |
| 어느 RTOS를 쓸지 정해야 합니다 | [선택 가이드](/blog/embedded/rtos/practical-internals/part5-05-selection-guide) | 점수를 매기기 전에 못 쓰는 후보부터 뺍니다 |

## 커널 소스를 읽는 다섯 단계

커널 소스는 함수가 서로 얽혀 있어 첫 줄부터 읽으면 길을 잃습니다. 어느 RTOS든 다음 순서로 읽으면 길을 찾기 쉽습니다. 맨 위의 `xSemaphoreTake()`로 한 번 따라가 보겠습니다. 줄 번호는 [FreeRTOS V11.2.0](https://github.com/FreeRTOS/FreeRTOS-Kernel/tree/V11.2.0)이고, 포트는 Cortex-M4F용 `GCC/ARM_CM4F`입니다.

| 단계 | 소스에서 찾은 것 | 알게 되는 것 |
|---|---|---|
| 1. 공개 API의 입구 | `semphr.h:298`. `xQueueSemaphoreTake()`를 부르는 매크로입니다 | semaphore 전용 코드가 아니라 큐 코드(`queue.c`)로 들어갑니다 |
| 2. 자료구조 | `queue.c:103`의 `QueueDefinition`. 개수 `uxMessagesWaiting`과 기다리는 태스크 목록 `xTasksWaitingToReceive`가 있습니다 | semaphore의 count는 큐에 든 항목 수입니다 |
| 3. 임계 구역 | `queue.c:1684`에서 들어가 개수를 확인하고 줄입니다. 개수가 0이면 `1771`에서 스케줄러를 멈추고 `1772`에서 큐를 잠급니다 | 짧은 검사는 인터럽트를 막고, 긴 대기 등록은 인터럽트를 열어 둔 채 합니다 |
| 4. 스케줄러가 끼는 곳 | `queue.c:1781`에서 비었는지 **다시** 확인하고, `1802`에서 대기 목록에 넣고, `1805`에서 스케줄러를 다시 켭니다 | 잠드는 결정은 여기서 납니다 |
| 5. 아키텍처 코드 | `portmacro.h:88`의 `portYIELD()`가 컨텍스트 스위치에 쓰는 Cortex-M 예외인 PendSV를 요청하고, `port.c:504`의 핸들러가 레지스터를 바꿉니다 | 실제 전환은 예외 핸들러에서 일어납니다 |

다섯 단계를 지나면 처음 질문의 답이 보입니다.

**검사와 잠들기 사이에 신호가 오면?** 3단계의 검사가 끝나고 4단계에서 잠들기 전에 ISR이 semaphore를 줄 수 있습니다. 그래서 커널은 먼저 큐를 잠그고(1772행), 1781행에서 개수를 한 번 더 확인합니다. 큐가 잠긴 동안 ISR이 신호를 주면 개수는 바로 늘지만, 기다리는 태스크를 깨우는 일은 `cTxLock`에 적어 두었다가 `prvUnlockQueue()`(1803행)에서 합니다. 잠그고 다시 확인하는 이 과정을 빼고 비슷한 대기 함수를 직접 만들면, 신호가 이미 와 있는데도 깨어나지 못하고 계속 자는 일이 가끔 생깁니다. 자세한 과정은 [semaphore 내부 구현](/blog/embedded/rtos/practical-internals/part3-02-semaphore-impl)에 있습니다.

**누가 먼저 받나?** 1802행이 부르는 `vTaskPlaceOnEventList()`(`tasks.c:5296`)는 대기 목록에 우선순위 순으로 넣습니다. 먼저 기다린 태스크가 아니라 우선순위가 높은 태스크가 먼저 깨어납니다. 우선순위가 같으면 먼저 기다린 쪽이 먼저입니다.

**왜 늦게 깨어나나?** 5단계의 PendSV는 다른 ISR이 모두 끝나고 임계 구역이 열린 뒤에야 실행됩니다. 깨우는 쪽 코드가 빨라도 그 구간이 길면 늦습니다. 전환이 일어나도 더 높은 우선순위 태스크가 준비돼 있으면 그쪽이 먼저 돕니다. 이 구간을 재는 법이 [Scheduler Latency 측정](/blog/embedded/rtos/practical-internals/part2-10-scheduler-latency)입니다.

Zephyr의 `k_sem_take()`도 같은 다섯 가지를 찾으며 읽습니다. 비교는 [Zephyr 커널 분석](/blog/embedded/rtos/practical-internals/part5-02-zephyr-source)에서 합니다.

## 어디까지 믿을 수 있나

소스를 읽어 알 수 있는 것과, 보드에서 제때 끝난다는 보장은 다릅니다. 글마다 어떤 방법으로 확인했는지 적으므로 아래 기준으로 읽습니다.

| 확인 방법 | 말할 수 있는 것 | 말할 수 없는 것 |
|---|---|---|
| 소스 읽기 | 그 버전과 설정에서 코드가 가는 길 | 걸리는 시간 |
| QEMU나 PC에서 실행 | 실행한 입력에서의 순서와 반환값 | 보드에서의 시간 |
| 보드에서 측정 | 그 클록·부하·기간에 본 가장 긴 시간 | 앞으로도 그보다 길지 않다는 보장 |

마지막 줄이 중요합니다. 하루 동안 잰 최댓값이 40 µs라고 해서 최악 실행 시간(WCET, Worst-Case Execution Time)이 40 µs라는 뜻은 아닙니다. 가장 나쁜 조합이 그 하루에 나오지 않았을 수 있습니다. 이 차이는 [실시간성 분석](/blog/embedded/rtos/practical-internals/part1-10-realtime-analysis)에서 다룹니다.

## 분석하는 RTOS와 버전

| RTOS | 기준 버전 | 참고 |
|---|---|---|
| FreeRTOS | [V11.2.0](https://github.com/FreeRTOS/FreeRTOS-Kernel/tree/V11.2.0) | 단일 코어와 SMP 경로가 같은 `tasks.c`에 있습니다. `configNUMBER_OF_CORES`로 갈립니다. SMP 글([4-07](/blog/embedded/rtos/practical-internals/part4-07-smp-rtos))만 V11.3.3을 씁니다 |
| Zephyr | [v3.7.0](https://github.com/zephyrproject-rtos/zephyr/tree/v3.7.0) | 장기 지원 버전(LTS3)입니다 |
| RT-Thread | [v5.1.0](https://github.com/RT-Thread/rt-thread/tree/v5.1.0) | [5-03](/blog/embedded/rtos/practical-internals/part5-03-rt-thread)에서 읽습니다 |
| Linux PREEMPT_RT | v6.12 | 이 버전부터 x86·arm64·riscv에서 별도 패치 없이 켤 수 있습니다([5-07](/blog/embedded/rtos/practical-internals/part5-07-preempt-rt-linux)) |

Eclipse ThreadX와 개발이 끝난 Mbed OS는 2026년 12월의 최신 버전끼리 비교하는 [선택 가이드](/blog/embedded/rtos/practical-internals/part5-05-selection-guide)에서, Apache NuttX는 13.1.0을 기준으로 [5-06](/blog/embedded/rtos/practical-internals/part5-06-nuttx)에서 다룹니다. 다른 버전을 쓴다면 줄 번호는 달라지지만 위의 다섯 단계로 같은 자리를 찾을 수 있습니다.

## 본문 52편

| 목적 | 읽는 순서 |
|---|---|
| RTOS가 처음입니다 | Part 1 → [2-04](/blog/embedded/rtos/practical-internals/part2-04-context-switch) → [5-01](/blog/embedded/rtos/practical-internals/part5-01-freertos-source) |
| 쓰고 있는 RTOS의 동작을 이해하고 싶습니다 | Part 2 → Part 3 → Part 4 |
| 새 칩에 포팅하거나 커널을 고칩니다 | [2-04](/blog/embedded/rtos/practical-internals/part2-04-context-switch)와 자기 아키텍처 글([2-05](/blog/embedded/rtos/practical-internals/part2-05-cortex-m-context)·[2-06](/blog/embedded/rtos/practical-internals/part2-06-cortex-a-context)·[2-07](/blog/embedded/rtos/practical-internals/part2-07-riscv-context)) → [2-08](/blog/embedded/rtos/practical-internals/part2-08-tick-timer) → [5-04](/blog/embedded/rtos/practical-internals/part5-04-porting) |

### Part 1: RTOS Fundamentals (10편)

태스크, 스케줄링, 동기화가 왜 필요한지부터 시작합니다. 뒤 Part에서 쓰는 말을 여기서 정합니다.

| 번호 | 글 | 다루는 것 |
|---|---|---|
| 1-01 | [RTOS가 필요한 이유](/blog/embedded/rtos/practical-internals/part1-01-why-rtos) | 슈퍼루프의 최악 응답 시간, RTOS가 필요한 때 |
| 1-02 | [Task와 Thread 개념](/blog/embedded/rtos/practical-internals/part1-02-task-thread) | TCB, 상태 머신, 생명 주기 |
| 1-03 | [스케줄링 알고리즘](/blog/embedded/rtos/practical-internals/part1-03-scheduling-algorithms) | 우선순위를 주는 순서, 마감을 지키는지 계산(RTA), EDF와 비교 |
| 1-04 | [Preemption과 Cooperation](/blog/embedded/rtos/practical-internals/part1-04-preemption) | 선점형 vs 협력형, trade-off |
| 1-05 | [인터럽트와 RTOS](/blog/embedded/rtos/practical-internals/part1-05-interrupts-rtos) | 바이트를 잃는 두 자리, 큐 길이, 인터럽트 우선순위 |
| 1-06 | [동기화 기초](/blog/embedded/rtos/practical-internals/part1-06-sync-basics) | Critical section, mutual exclusion |
| 1-07 | [Semaphore 개념](/blog/embedded/rtos/practical-internals/part1-07-semaphore) | Counting, binary, 사용 패턴 |
| 1-08 | [Mutex 개념](/blog/embedded/rtos/practical-internals/part1-08-mutex) | Ownership, recursive, priority inheritance |
| 1-09 | [큐와 메시지 패싱](/blog/embedded/rtos/practical-internals/part1-09-queues) | Producer-consumer, mailbox |
| 1-10 | [실시간성 분석](/blog/embedded/rtos/practical-internals/part1-10-realtime-analysis) | Latency, jitter, deadline, WCET |

### Part 2: Scheduler & Context Switch (11편)

다음에 돌 태스크를 고르는 코드와, 실제로 바꾸는 코드를 나누어 봅니다.

| 번호 | 글 | 다루는 것 |
|---|---|---|
| 2-01 | [Ready List 자료구조](/blog/embedded/rtos/practical-internals/part2-01-ready-list) | 연결 리스트·비트맵·O(1) 선택 |
| 2-02 | [Blocked List 자료구조](/blog/embedded/rtos/practical-internals/part2-02-blocked-list) | 깨어날 시각 순 정렬·tick wraparound |
| 2-03 | [Scheduler 알고리즘 구현](/blog/embedded/rtos/practical-internals/part2-03-scheduler-algorithm) | 다음 태스크를 고르는 코드 |
| 2-04 | [Context Switch 원리](/blog/embedded/rtos/practical-internals/part2-04-context-switch) | 저장하는 레지스터와 태스크 스택 크기 |
| 2-05 | [ARM Cortex-M Context Switch](/blog/embedded/rtos/practical-internals/part2-05-cortex-m-context) | PendSV, 어셈블리 분석 |
| 2-06 | [ARMv7-A Context Switch](/blog/embedded/rtos/practical-internals/part2-06-cortex-a-context) | AArch32 모드, SVC, banked register |
| 2-07 | [RISC-V Context Switch](/blog/embedded/rtos/practical-internals/part2-07-riscv-context) | ECALL, mret, CSR |
| 2-08 | [Tick과 타이머](/blog/embedded/rtos/practical-internals/part2-08-tick-timer) | 사라지는 짧은 대기, tick 주기 정하기, SysTick 조건 |
| 2-09 | [Tickless 모드 구현](/blog/embedded/rtos/practical-internals/part2-09-tickless) | 쉬는 동안 tick 멈추기·시간 보정 |
| 2-10 | [Scheduler Latency 측정](/blog/embedded/rtos/practical-internals/part2-10-scheduler-latency) | 시작·종료 지점 정하기·GPIO·DWT·cyclictest |
| 2-11 | [RTOS Tracing과 Observability](/blog/embedded/rtos/practical-internals/part2-11-tracing-observability) | 이벤트 기록·잃은 개수·SystemView |

### Part 3: IPC & Synchronization Internals (11편)

태스크가 서로 기다리고 깨우는 코드입니다. FreeRTOS의 semaphore와 mutex는 큐 코드에서 갈라져 나옵니다.

| 번호 | 글 | 다루는 것 |
|---|---|---|
| 3-01 | [Critical Section 구현](/blog/embedded/rtos/practical-internals/part3-01-critical-section) | 누구를 막는지로 고르기, BASEPRI, 막는 시간 |
| 3-02 | [Semaphore 내부 구현](/blog/embedded/rtos/practical-internals/part3-02-semaphore-impl) | 확인과 잠들기 사이에 온 신호 |
| 3-03 | [Mutex 내부 구현](/blog/embedded/rtos/practical-internals/part3-03-mutex-impl) | Owner tracking, recursion |
| 3-04 | [Priority Inversion 문제](/blog/embedded/rtos/practical-internals/part3-04-priority-inversion) | 원인, 사례, Mars Pathfinder |
| 3-05 | [Priority Inheritance 구현](/blog/embedded/rtos/practical-internals/part3-05-priority-inheritance) | 상속·복원 시점·여러 mutex |
| 3-06 | [Priority Ceiling Protocol](/blog/embedded/rtos/practical-internals/part3-06-priority-ceiling) | original·immediate ceiling |
| 3-07 | [큐 내부 구현](/blog/embedded/rtos/practical-internals/part3-07-queue-impl) | ring 위치, 대기 목록, 멈춘 큐 읽기 |
| 3-08 | [Event Group 구현](/blog/embedded/rtos/practical-internals/part3-08-event-group) | 비트 플래그, AND/OR 대기 |
| 3-09 | [ISR-safe API 설계](/blog/embedded/rtos/practical-internals/part3-09-isr-safe-api) | 태스크와 인터럽트가 함께 부르는 자기 함수 |
| 3-10 | [데드락 탐지와 회피](/blog/embedded/rtos/practical-internals/part3-10-deadlock) | wait-for graph·lock ordering·timeout |
| 3-11 | [Stream Buffer와 Message Buffer](/blog/embedded/rtos/practical-internals/part3-11-stream-message-buffer) | 바이트 흐름·메시지 경계·단일 writer/reader |

### Part 4: Memory & Advanced Topics (13편)

메모리 할당의 최악 시간에서 시작해 멀티코어와 보안 영역까지 갑니다.

| 번호 | 글 | 다루는 것 |
|---|---|---|
| 4-01 | [실시간 메모리 요구사항](/blog/embedded/rtos/practical-internals/part4-01-realtime-memory) | Determinism, fragmentation |
| 4-02 | [FreeRTOS heap_1~5 분석](/blog/embedded/rtos/practical-internals/part4-02-freertos-heap) | 구현 다섯 가지의 차이와 고르는 기준 |
| 4-03 | [TLSF 알고리즘](/blog/embedded/rtos/practical-internals/part4-03-tlsf) | Two-Level Segregated Fit |
| 4-04 | [정적 메모리 할당](/blog/embedded/rtos/practical-internals/part4-04-static-allocation) | Static allocation 패턴 |
| 4-05 | [메모리 풀 구현](/blog/embedded/rtos/practical-internals/part4-05-memory-pool) | 누수와 이중 반납 찾기, block 수 |
| 4-06 | [스택 오버플로 탐지](/blog/embedded/rtos/practical-internals/part4-06-stack-overflow) | Canary, MPU 활용 |
| 4-07 | [SMP RTOS 설계](/blog/embedded/rtos/practical-internals/part4-07-smp-rtos) | 멀티코어, 로드 밸런싱 |
| 4-08 | [Spinlock과 SMP 동기화](/blog/embedded/rtos/practical-internals/part4-08-spinlock-smp) | LDREX/STREX, EXTEXCLALL, WFE/SEV, ticket lock·MCS |
| 4-09 | [Software Timer 구현](/blog/embedded/rtos/practical-internals/part4-09-software-timer) | Timer task, callback |
| 4-10 | [System Call 구현](/blog/embedded/rtos/practical-internals/part4-10-syscall) | User/Kernel 모드 분리 |
| 4-11 | [TrustZone과 TF-M 통합](/blog/embedded/rtos/practical-internals/part4-11-trustzone-tfm) | Cortex-M33 보안 격리, 태스크별 secure context, PSA |
| 4-12 | [AMP와 OpenAMP](/blog/embedded/rtos/practical-internals/part4-12-amp-openamp) | Heterogeneous SoC, RPMsg, remoteproc |
| 4-13 | [C++ in RTOS](/blog/embedded/rtos/practical-internals/part4-13-cpp-in-rtos) | task를 가진 객체의 수명, std::thread, coroutine |

### Part 5: RTOS Source Analysis & Comparison (7편)

RTOS를 하나씩 통째로 읽고 비교합니다.

| 번호 | 글 | 다루는 것 |
|---|---|---|
| 5-01 | [FreeRTOS 소스 분석](/blog/embedded/rtos/practical-internals/part5-01-freertos-source) | tasks.c, queue.c, port.c |
| 5-02 | [Zephyr 커널 분석](/blog/embedded/rtos/practical-internals/part5-02-zephyr-source) | k_thread, k_sem, 드라이버 모델 |
| 5-03 | [RT-Thread 분석](/blog/embedded/rtos/practical-internals/part5-03-rt-thread) | 경량 RTOS 구조 |
| 5-04 | [RTOS 포팅 가이드](/blog/embedded/rtos/practical-internals/part5-04-porting) | 새 아키텍처 포팅 절차 |
| 5-05 | [RTOS 선택 가이드](/blog/embedded/rtos/practical-internals/part5-05-selection-guide) | 프로젝트별 선택 기준 |
| 5-06 | [Apache NuttX 분석](/blog/embedded/rtos/practical-internals/part5-06-nuttx) | POSIX API·PX4·빌드 모드 |
| 5-07 | [PREEMPT_RT Linux 비교](/blog/embedded/rtos/practical-internals/part5-07-preempt-rt-linux) | mainline 6.12·Xenomai 4·남는 비선점 구간 |

## 레퍼런스

- Richard Barry 등, [FreeRTOS 문서](https://www.freertos.org/Documentation/00-Overview)와 [FreeRTOS-Kernel 소스](https://github.com/FreeRTOS/FreeRTOS-Kernel)
- [Zephyr 문서](https://docs.zephyrproject.org/)와 [Zephyr 소스](https://github.com/zephyrproject-rtos/zephyr), [RT-Thread 소스](https://github.com/RT-Thread/rt-thread)
- Christopher Svec, ["FreeRTOS"](https://aosabook.org/en/v2/freertos.html), *The Architecture of Open Source Applications*, Vol. 2 — 커널 구조를 처음 훑을 때
- Giorgio C. Buttazzo, *Hard Real-Time Computing Systems*, 3rd ed., Springer, 2011 — 스케줄 가능성 분석(Part 1)과 우선순위 프로토콜(Part 3)
- Jane W. S. Liu, *Real-Time Systems*, Prentice Hall, 2000 — 같은 주제의 교과서
- Jean J. Labrosse, *µC/OS-III: The Real-Time Kernel*, Micriµm Press — 다른 커널의 설계를 책 한 권으로 따라갈 때
- Abraham Silberschatz, Peter B. Galvin, Greg Gagne, *Operating System Concepts*, 10th ed., Wiley, 2018 — 범용 운영체제와 비교할 때

---

다음 글: [Part 1-01: RTOS가 필요한 이유](/blog/embedded/rtos/practical-internals/part1-01-why-rtos)
