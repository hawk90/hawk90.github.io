---
title: "C++ in RTOS — RAII·std::thread·ETL·Coroutine"
slug: "embedded/rtos/practical-internals/part4-13-cpp-in-rtos"
date: 2026-05-07T09:45:00
description: "task를 가진 C++ 객체를 언제 지워도 되는지 FreeRTOS에서 확인합니다. 소멸자에서 바로 vTaskDelete()를 부르면 남는 lock과 TCB 포인터를 보고, 안전한 종료 순서와 queue·std::thread·coroutine에 같은 기준을 적용합니다."
series: "Practical RTOS Internals"
seriesOrder: 45
tags: [cpp, rtos, raii, std-thread, std-mutex, etl, coroutine]
topics: ["embedded", "embedded/rtos"]
---

## 한 줄 요약

> **C++ 객체의 수명은 블록이 정하지만, 커널은 그 블록을 모릅니다.** 커널이 객체 안의 메모리를 더 쓰지 않는다는 것을 확인한 뒤에 소멸자를 끝내야 합니다.

## 어떤 문제를 푸는가

센서를 읽는 task를 C++ 클래스로 감쌌습니다. 생성자가 task를 만들고 소멸자가 지웁니다. 센서를 쓰는 동안만 객체를 두면 task도 함께 생겼다 사라지니 깔끔해 보입니다.

```cpp
{
    SensorWorker worker(bus, samples, 1);
    vTaskDelay(pdMS_TO_TICKS(27));
}                                   // the task should be gone here
```

이 객체를 지웠더니 센서 버스를 아무도 쓰지 못하게 됐습니다. 소멸자를 고치니 이번에는 객체가 사라졌는데도 커널이 그 task를 여전히 실행할 task로 세고 있었습니다. 둘 다 컴파일 경고가 없고, 바로 멈추지도 않습니다.

이 글의 질문은 **"task를 가진 C++ 객체를 언제 지워도 되는가"** 입니다. RAII(Resource Acquisition Is Initialization), 즉 생성자가 자원을 얻고 소멸자가 돌려주는 방식을 task에 적용하면서 답을 찾고, 같은 기준으로 queue, `std::thread`, ETL, coroutine을 살펴봅니다. FreeRTOS의 task와 mutex를 써 봤고 C++ 클래스를 읽을 수 있으면 됩니다. task를 끝까지 살려 둘 수 있다면 지우지 않는 편이 가장 간단합니다. 아래 순서는 꼭 지워야 할 때 씁니다.

## 실험 준비

FreeRTOS V11.2.0의 POSIX 포트를 macOS 27.2.1에서 Apple clang 21.0.0으로 빌드했습니다. 4-07과 4-08은 Cortex-M33 SMP 때문에 V11.3.3을 썼고, core가 하나인 이 글은 시리즈의 다른 글처럼 V11.2.0을 씁니다. 스레드로 task를 흉내 내지만 task list, mutex, `vTaskDelete()`는 실제 커널 코드입니다. 보드의 stack 크기나 실행 시간은 이 환경으로 알 수 없습니다.

먼저 커널 객체 둘을 클래스로 감쌉니다. 둘 다 메모리를 객체 안에 두므로 heap을 쓰지 않습니다.

```cpp title="rtos-objects.hpp"
#pragma once
#include <cstddef>
#include <cstdint>
#include <type_traits>
#include "FreeRTOS.h"
#include "queue.h"
#include "semphr.h"

class Mutex {                                   // tasks only, not recursive
public:
    Mutex() : handle_(xSemaphoreCreateMutexStatic(&memory_)) {}
    Mutex(const Mutex&) = delete;
    Mutex& operator=(const Mutex&) = delete;

    void lock() { while (xSemaphoreTake(handle_, portMAX_DELAY) != pdTRUE) {} }
    bool try_lock() { return xSemaphoreTake(handle_, 0) == pdTRUE; }
    void unlock() { xSemaphoreGive(handle_); }
private:
    StaticSemaphore_t memory_;
    SemaphoreHandle_t handle_;
};

template <class T, std::size_t N>
class StaticQueue {
    static_assert(std::is_trivially_copyable_v<T>, "queue copies raw bytes");
    static_assert(N > 0);
public:
    StaticQueue() : handle_(xQueueCreateStatic(N, sizeof(T), bytes_, &memory_)) {}
    StaticQueue(const StaticQueue&) = delete;
    StaticQueue& operator=(const StaticQueue&) = delete;

    bool push(const T& item, TickType_t wait) { return xQueueSend(handle_, &item, wait) == pdTRUE; }
    bool pop(T& item, TickType_t wait) { return xQueueReceive(handle_, &item, wait) == pdTRUE; }
private:
    StaticQueue_t memory_;
    std::uint8_t bytes_[N * sizeof(T)];
    QueueHandle_t handle_;
};
```

`Mutex`에는 `lock()`과 `unlock()`이 있어 표준 `std::lock_guard<Mutex>`에 그대로 넣을 수 있습니다. `lock_guard`는 생성자에서 `lock()`을, 소멸자에서 `unlock()`을 부릅니다. 성공 여부를 묻지 않으므로 `lock()`은 얻은 뒤에만 돌아와야 합니다. 시간 제한이 필요하면 [Embedded C++ 2-02](/blog/embedded/embedded-cpp/part2-02-raii-patterns#stdmutex가-없는-툴체인에서-rtos-잠금-쓰기)의 `std::unique_lock` 예제를 봅니다.

두 클래스에는 소멸자가 없습니다. 기다리는 task가 있는 mutex나 queue를 지우면 안 되므로, 이 글에서는 끝까지 살아 있는 전역 객체로만 씁니다.

## 소멸자에서 task를 바로 지우면

센서 task의 본문은 lock을 쥔 채 10 ms 동안 전송하고, 결과를 queue에 넣고, 5 ms를 쉽니다. 소멸자에서 `vTaskDelete()`를 바로 부르는 판부터 실행했습니다. 27 ms에 지우면 두 번째 전송 도중입니다.

```text
$ ./build.sh main.cpp -DKILL
tasks in kernel: 2, bus: LOCKED
samples kept after the worker is gone: 1
```

남은 task 2개는 객체를 만든 `control`과 커널의 idle task입니다. 센서 task는 사라졌지만 버스는 잠긴 채입니다. `lock_guard`의 소멸자는 실행이 블록을 **벗어날 때** 불립니다. `vTaskDelete()`는 그 task를 커널의 list에서 빼고 다시 실행하지 않을 뿐이고, task를 블록 밖으로 내보내지 않습니다. 커널은 C 코드라 task의 stack에 어떤 C++ 객체가 있는지도 모릅니다.

문제는 잠긴 버스로 끝나지 않습니다. FreeRTOS의 mutex는 우선순위 역전을 막으려고 소유자의 우선순위를 올립니다([3-04](/blog/embedded/rtos/practical-internals/part3-04-priority-inversion)). 그래서 mutex 안에 소유자의 TCB(Task Control Block, task 정보를 담은 구조체)를 가리키는 포인터가 있습니다. 지워진 task가 쥔 lock을 다른 task가 기다리면, 커널은 이 포인터를 따라가 이미 사라진 객체의 메모리를 읽고 고칠 수 있습니다.

## 끝났다는 신호를 받아도 이르다

그러면 task에게 스스로 끝내라고 알리면 됩니다. task가 블록을 벗어나 lock을 풀고, "끝났다"고 알린 뒤 `vTaskDelete(nullptr)`로 자신을 지우게 했습니다.

```text
$ ./build.sh main.cpp -DSELF_DELETE
worker is still ready
tasks in kernel: 3, bus: free
samples kept after the worker is gone: 2
```

버스는 풀렸습니다. 그런데 소멸자가 끝나는 순간에도 task는 ready, 즉 언제든 실행될 수 있는 상태입니다. 신호를 보내자 우선순위가 높은 `control` task가 곧바로 깨어났고, 센서 task는 자기를 지우는 줄까지 가지 못했습니다. 이 상태에서 객체가 사라지면 센서 task는 나중에 다른 데이터로 덮였을 수 있는 stack에서 실행을 이어 갑니다.

자기를 지우는 줄까지 갔어도 충분하지 않습니다. [Embedded C++ 2-02](/blog/embedded/embedded-cpp/part2-02-raii-patterns#소멸자가-돌지-않는-경우)의 task는 이렇게 끝나도 됩니다. TCB와 stack이 `static`이라 사라지지 않기 때문입니다. 여기서는 둘이 곧 없어질 객체 안에 있습니다. 실행 중인 task는 자기 stack 위에서 돌고 있으므로 커널이 바로 치울 수 없습니다. `vTaskDelete(nullptr)`은 TCB를 삭제 대기 list에 넣고, 나중에 **idle task가** 꺼내 정리합니다. 그 전까지 TCB의 메모리는 커널이 쓰는 중입니다.

![커널의 task list, bus mutex의 소유자 칸, 삭제 대기 list가 각각 SensorWorker 객체 안의 tcb_를 가리키고, tcb_는 stack_을 가리키는 구조](/images/blog/rtos/diagrams/part4-13-kernel-pointers.svg)

객체를 지워도 되는 때는 이 화살표가 **모두 사라진 뒤**입니다. TCB와 stack을 heap에서 얻는 `xTaskCreate()`를 쓰면 커널이 두 메모리를 알아서 해제합니다. 그래도 task 함수가 객체의 다른 멤버를 쓴다면 같은 문제가 남습니다.

## 세 단계로 끝내기

고친 소멸자는 멈추라고 알리고, task가 일을 마쳤다고 표시한 뒤 스스로 suspend할 때까지 기다린 다음, 밖에서 지웁니다.

```cpp title="sensor-worker.hpp"
#pragma once
#include <atomic>
#include <mutex>
#include "rtos-objects.hpp"
#include "task.h"

struct Sample { std::uint32_t seq; std::int32_t value; };

class SensorWorker {
public:
    SensorWorker(Mutex& bus, StaticQueue<Sample, 4>& out, UBaseType_t priority)
        : bus_(bus), out_(out), owner_(xTaskGetCurrentTaskHandle()),
          task_(xTaskCreateStatic(entry, "sensor", kStackWords, this,
                                  priority, stack_, &tcb_)) {}
    SensorWorker(const SensorWorker&) = delete;
    SensorWorker& operator=(const SensorWorker&) = delete;

    ~SensorWorker()
    {
#if defined(KILL)                               // Bad: the guard never runs
        vTaskDelete(task_);
#elif defined(SELF_DELETE)                      // Bad: "done" is not "gone"
        xTaskNotifyGive(task_);
        ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
#else                                           // Good
        configASSERT(xTaskGetCurrentTaskHandle() != task_);
        xTaskNotifyGive(task_);                 // 1. ask it to stop
        while (!stopped_.load() || eTaskGetState(task_) != eSuspended)
            vTaskDelay(1);                      // 2. wait until it parks itself
        vTaskDelete(task_);                     // 3. take it out of the kernel
#endif
        report(task_);
    }
private:
    static void entry(void* self) { static_cast<SensorWorker*>(self)->run(); }
    void run()
    {
        std::uint32_t seq = 0;
        while (ulTaskNotifyTake(pdTRUE, pdMS_TO_TICKS(5)) == 0) {
            Sample sample{++seq, 0};
            {
                std::lock_guard<Mutex> lock(bus_);
                vTaskDelay(pdMS_TO_TICKS(10));  // the transfer
                sample.value = 25;
            }
            out_.push(sample, 0);               // never wait here: see the text
        }
#ifdef SELF_DELETE
        xTaskNotifyGive(owner_);
        vTaskDelete(nullptr);
#else
        stopped_.store(true);                   // no lock or queue after this line
        for (;;) vTaskSuspend(nullptr);
#endif
    }
    static void report(TaskHandle_t task);      // prints what the kernel still holds

    static constexpr std::size_t kStackWords = 256;
    Mutex& bus_;
    StaticQueue<Sample, 4>& out_;
    TaskHandle_t owner_;
    StaticTask_t tcb_;
    StackType_t stack_[kStackWords];
    std::atomic<bool> stopped_{false};
    TaskHandle_t task_;                         // last: the task starts using the rest
};
```

`#if`로 나눈 앞의 두 갈래가 지금까지 본 잘못된 판이고, `#else`가 고친 판입니다. 결과는 다음과 같습니다.

```text
$ ./build.sh main.cpp
tasks in kernel: 2, bus: free
samples kept after the worker is gone: 2
```

각 단계가 화살표를 하나씩 없앱니다.

1. **알림을 보냅니다.** task는 `while`의 조건에서 알림을 확인하므로 전송이 끝난 뒤에만 멈춥니다. `lock_guard`의 블록을 이미 벗어났으니 mutex의 소유자 칸이 비어 있습니다. 전송 중에 온 알림도 기록되어 다음 확인 때 보입니다.
2. **`stopped_`와 suspend를 모두 확인합니다.** `stopped_`는 `run()`의 맨 끝, 지역 객체가 모두 사라진 자리에서 켜집니다. 그 뒤로는 lock도 queue도 쓰지 않습니다. suspend까지 확인하는 이유는 표시한 직후의 task가 아직 ready일 수 있기 때문입니다.
3. **밖에서 지웁니다.** 실행 중이 아닌 다른 task를 지우므로 `vTaskDelete()`가 삭제 대기 list를 거치지 않고 그 자리에서 정리합니다.

`eTaskGetState()`만 보면 될 것 같지만 충분하지 않습니다. 이 함수는 task가 어느 list에 있는지로 상태를 판단하는데, `portMAX_DELAY`로 mutex를 기다리는 task도 suspended list에 들어갑니다. 커널은 무언가를 기다리는 중인지 한 번 더 확인해 둘을 구별합니다. list를 읽은 다음 이 확인을 하기 전에 mutex가 풀리면, 방금 lock을 얻은 task가 `eSuspended`로 보입니다.

정말 그런지 커널의 두 확인 사이에서 다른 task가 mutex를 풀도록 시점을 강제로 맞춰 실행했습니다. `eTaskGetState()`만 보는 소멸자는 lock을 쥔 task를 지워 버스가 잠겼고, `stopped_`를 함께 보면 풀려 있었습니다. 강제로 만든 상황이라 실제로 얼마나 자주 생기는지는 알 수 없습니다.

이 코드에는 조건이 셋 있습니다.

- **core가 하나일 때의 코드입니다.** SMP에서는 suspended list에 들어간 task가 다른 core에서 아직 물러나는 중일 수 있습니다. 이때 `vTaskDelete()`는 삭제 대기 list를 쓰므로 바로 메모리를 재사용할 수 없습니다. SMP라면 task를 지우지 않고 계속 두는 편이 간단합니다.
- **task가 오래 막히지 않아야 합니다.** 소멸자는 전송 한 번이 끝날 때까지 기다립니다. 전송에 시간 제한이 없으면 소멸자도 끝나지 않습니다.
- **알림을 다른 용도와 섞지 않습니다.** DMA 완료도 같은 알림으로 받는다면 멈추라는 신호와 구별할 수 없습니다. 알림 index를 나누거나 종료용 변수를 따로 둡니다.

`task_`를 맨 뒤에 선언한 것도 의도한 순서입니다. 멤버는 선언한 순서로 초기화되고, 새 task의 우선순위가 더 높으면 생성자가 끝나기 전에 실행됩니다. task를 먼저 만들면 아직 준비되지 않은 `out_`이나 `bus_`를 쓸 수 있습니다. 같은 이유로 이 클래스를 상속해 `run()`을 virtual로 만들지 않습니다. 파생 클래스의 생성자가 돌기 전에 task가 시작될 수 있습니다.

<details>
<summary>실험 전체 코드: FreeRTOSConfig.h, main.cpp, build.sh</summary>

`rtos-objects.hpp`, `sensor-worker.hpp`와 같은 폴더에 둡니다. 커널은 한 번만 받습니다.

```bash
curl -fL https://github.com/FreeRTOS/FreeRTOS-Kernel/archive/refs/tags/V11.2.0.tar.gz | tar xz
chmod +x build.sh
```

커널 설정입니다. 동적 할당을 끄고 이 글에서 쓰는 함수만 켭니다.

```c title="FreeRTOSConfig.h"
#pragma once
#define configTICK_RATE_HZ                   1000
#define configTICK_TYPE_WIDTH_IN_BITS        TICK_TYPE_WIDTH_32_BITS
#define configMAX_PRIORITIES                 4
#define configMINIMAL_STACK_SIZE             256
#define configUSE_PREEMPTION                 1
#define configUSE_IDLE_HOOK                  0
#define configUSE_TICK_HOOK                  0
#define configUSE_MUTEXES                    1
#define configSUPPORT_STATIC_ALLOCATION      1
#define configSUPPORT_DYNAMIC_ALLOCATION     0
#define configKERNEL_PROVIDED_STATIC_MEMORY  1
#define INCLUDE_vTaskDelay                   1
#define INCLUDE_vTaskDelete                  1
#define INCLUDE_vTaskSuspend                 1
#define INCLUDE_eTaskGetState                1
#define configASSERT(x) do { if (!(x)) __builtin_trap(); } while (0)
```

`main.cpp`는 객체를 만들고 27 ms 뒤에 없앤 다음, 커널에 남은 것을 출력합니다.

```cpp title="main.cpp"
#include <cstdio>
#include <cstdlib>
#include "sensor-worker.hpp"

static Mutex bus;
static StaticQueue<Sample, 4> samples;

void SensorWorker::report([[maybe_unused]] TaskHandle_t task)
{
#ifdef SELF_DELETE
    static const char* const names[] = {"running", "ready", "blocked", "suspended", "deleted"};
    std::printf("worker is still %s\n", names[eTaskGetState(task)]);
#endif
    const bool is_free = bus.try_lock();
    if (is_free) bus.unlock();
    std::printf("tasks in kernel: %u, bus: %s\n",
                static_cast<unsigned>(uxTaskGetNumberOfTasks()), is_free ? "free" : "LOCKED");
}
static void control(void*)
{
    {
        SensorWorker worker(bus, samples, 1);
        vTaskDelay(pdMS_TO_TICKS(27));          // stop it during a transfer
    }
    Sample s;
    unsigned n = 0;
    while (samples.pop(s, 0)) ++n;
    std::printf("samples kept after the worker is gone: %u\n", n);
    std::fflush(stdout);
    std::_Exit(0);
}
int main()
{
    static StaticTask_t tcb;
    static StackType_t stack[1024];
    xTaskCreateStatic(control, "control", 1024, nullptr, 2, stack, &tcb);
    vTaskStartScheduler();
}
```

빌드 스크립트입니다. `-DKILL`과 `-DSELF_DELETE`로 잘못된 두 판을 고릅니다.

```bash title="build.sh"
#!/bin/bash
# usage: ./build.sh source.cpp [options]
K=FreeRTOS-Kernel-11.2.0; P=$K/portable/ThirdParty/GCC/Posix
I=(-I. -I$K/include -I$P -I$P/utils)
cc -O1 -pthread "${I[@]}" -c $K/tasks.c $K/list.c $K/queue.c \
   $P/port.c $P/utils/wait_for_event.c || exit 1
c++ -std=c++20 -O1 -Wall -Wextra -pthread "${I[@]}" "$@" \
   tasks.o list.o queue.o port.o wait_for_event.o -o app && ./app
```

</details>

## 데이터는 복사해서 넘긴다

실험의 마지막 줄을 보면 센서 객체가 사라진 뒤에도 표본 두 개를 읽었습니다. FreeRTOS queue가 `memcpy()`로 내용을 복사해 두기 때문입니다([3-07](/blog/embedded/rtos/practical-internals/part3-07-queue-impl)). 받는 쪽은 보낸 객체가 살아 있는지 신경 쓸 필요가 없습니다.

바이트만 복사하므로 아무 타입이나 넣을 수는 없습니다. `std::string`은 복사할 때 생성자가 글자까지 옮겨야 하는데, `memcpy()`는 생성자를 부르지 않습니다. `StaticQueue`는 바이트를 그대로 복사해도 되는 타입(trivially copyable)만 받습니다. `StaticQueue<std::string, 4>`를 선언하면 컴파일이 멈춥니다.

```text
error: static assertion failed due to requirement
'std::is_trivially_copyable_v<std::string>': queue copies raw bytes
```

포인터는 이 검사를 통과합니다. 하지만 복사되는 것은 주소뿐이라, 객체 안의 버퍼 주소를 queue에 넣으면 앞의 수명 문제가 되돌아옵니다. 큰 데이터는 [4-05](/blog/embedded/rtos/practical-internals/part4-05-memory-pool)의 memory pool처럼 누가 돌려줄지 정한 메모리로 넘깁니다.

`run()`이 `push()`를 기다림 없이 부르는 것도 종료 때문입니다. queue를 비우는 task가 소멸자에서 기다리는 바로 그 task라면, 가득 찬 queue 앞에서 서로를 기다리게 됩니다. 여기서는 표본을 버리지만 버린 횟수를 세어 두는 것이 좋습니다. 4칸짜리 queue에 다섯 번 넣어 보면 마지막 `push()`가 기다리지 않고 `false`를 돌려줍니다.

```cpp title="queue-full.cpp"
#include <cstdio>
#include "rtos-objects.hpp"
#include "task.h"

struct Sample { std::uint32_t seq; std::int32_t value; };
static StaticQueue<Sample, 4> samples;

int main()                                      // no wait, so no scheduler needed
{
    for (std::uint32_t i = 1; i <= 5; ++i)
        std::printf("push %u: %s\n", static_cast<unsigned>(i),
                    samples.push(Sample{i, 25}, 0) ? "true" : "false");
    Sample s;
    samples.pop(s, 0);
    std::printf("first out: %u\n", static_cast<unsigned>(s.seq));
}
```

앞의 `build.sh`로 `./build.sh queue-full.cpp`를 실행한 결과입니다. 먼저 넣은 표본은 그대로 남아 있습니다.

```text
push 1: true
push 2: true
push 3: true
push 4: true
push 5: false
first out: 1
```

## ISR과 공유하는 값

ISR(Interrupt Service Routine)에서는 mutex를 잡을 수 없습니다. task와 ISR이 함께 쓰는 짧은 구간은 FreeRTOS의 critical section을 같은 방식으로 감쌉니다.

```cpp title="critical-section.hpp"
#pragma once
#include "FreeRTOS.h"
#include "task.h"

class CriticalSection {                         // tasks only
public:
    CriticalSection() { taskENTER_CRITICAL(); }
    ~CriticalSection() { taskEXIT_CRITICAL(); }
    CriticalSection(const CriticalSection&) = delete;
    CriticalSection& operator=(const CriticalSection&) = delete;
};
```

FreeRTOS가 중첩 횟수를 세므로 이미 critical section 안에서 만들어도 바깥 구간을 일찍 풀지 않습니다. 이 클래스는 task에서만 씁니다. ISR 쪽은 이전 상태를 돌려받는 `taskENTER_CRITICAL_FROM_ISR()`을 씁니다([3-01](/blog/embedded/rtos/practical-internals/part3-01-critical-section)). 블록 안에서는 `vTaskDelay()`처럼 기다리는 함수를 부르지 않습니다.

RTOS 없이 PRIMASK를 직접 저장하고 복원하는 guard와, 무조건 다시 켰을 때의 고장은 [Embedded C++ 2-02](/blog/embedded/embedded-cpp/part2-02-raii-patterns#인터럽트를-다시-켜-버리는-잠금)에 있습니다. FreeRTOS critical section과 PRIMASK guard를 한 구간에서 섞지 않습니다.

## std::thread를 쓰면 해결될까

PC의 C++에서는 `std::thread`가 스레드를 가진 객체입니다. 이쪽은 같은 질문에 다르게 답합니다. 스레드가 끝나기를 기다리는 `join()`을 부르지 않고 객체를 없애면 프로그램을 끝냅니다. 본문이 이미 끝났는지는 상관없습니다. 빈 함수를 실행하고 100 ms 뒤에 확인했습니다.

```cpp title="thread.cpp"
#include <chrono>
#include <cstdio>
#include <thread>
int main()
{
    std::thread t([] {});
    std::this_thread::sleep_for(std::chrono::milliseconds(100));
    std::printf("joinable after the body returned: %d\n", t.joinable());
    std::fflush(stdout);
}                                               // ~thread() without join()
```

`c++ -std=c++20 -O1 thread.cpp -o thread`로 빌드해 실행하고 종료 코드를 확인한 결과입니다.

```text
joinable after the body returned: 1
libc++abi: terminating
exit=134
```

`joinable()`이 1이면 아직 `join()`이나 `detach()`로 정리하지 않았다는 뜻입니다. 조용히 메모리를 망가뜨리는 대신 바로 멈추므로 실수를 찾기는 쉽습니다. C++20의 `std::jthread`는 소멸자가 멈추라고 요청한 뒤 `join()`합니다. 앞의 `SensorWorker`와 같은 생각입니다.

그래도 RTOS task에는 바로 쓰기 어렵습니다. 생성자가 **우선순위와 stack 크기를 받지 않습니다.** 게다가 `arm-none-eabi` 툴체인처럼 스레드를 지원하지 않게 만든 표준 라이브러리에서는 함수를 받아 스레드를 시작하는 생성자가 없어 컴파일되지 않습니다([Embedded C++ 1-03](/blog/embedded/embedded-cpp/part1-03-runtime-requirements#1-베어메탈에서-stdthread와-stdmutex-사용)). RTOS API로 task를 만들고 종료 순서만 `jthread`에서 빌려 오는 편이 낫습니다.

## ETL과 표준 라이브러리에서 확인할 것

ETL(Embedded Template Library)의 `etl::vector<Sample, 16>`은 원소를 객체 안에 둡니다. heap은 쓰지 않지만 메모리가 없어지는 것은 아니어서, task 함수의 지역 변수로 두면 그만큼 stack이 필요합니다. 용량을 넘었을 때의 동작도 설정에 따라 다릅니다. 20.49.0에서 `ETL_CHECK_PUSH_POP`을 켜지 않으면 `push_back()`이 용량을 검사하지 않습니다. 설정별 결과는 [Embedded C++ 4-02](/blog/embedded/embedded-cpp/part4-02-etl-library)에 있습니다.

여기서 잠시 수명 질문을 벗어나, C++를 RTOS에 올릴 때 함께 확인할 것을 짚습니다. 표준 라이브러리 기능은 이름이 있어도 보드에서 그대로 동작하지 않을 수 있습니다. RTOS에서 자주 만나는 둘은 다음과 같습니다.

**함수 안의 `static` 객체.** 두 task가 처음 호출에 함께 들어오면 PC의 런타임은 한쪽을 기다리게 합니다. 스레드를 모르는 `arm-none-eabi` 런타임은 기다리지 못하고 오류로 멈춥니다. `-fno-threadsafe-statics`를 켜면 검사가 사라져 생성자가 두 번 돌 수 있습니다. 어느 쪽이든 scheduler를 시작하기 전에 한 번 불러 초기화를 끝냅니다([Embedded C++ 1-03](/blog/embedded/embedded-cpp/part1-03-runtime-requirements#베어메탈의-guard는-잠그지-않습니다)).

**`std::atomic`의 크기.** Homebrew의 `arm-none-eabi-g++` 16.2.0 `-O2`로 덧셈 하나를 컴파일했습니다. 헤더가 없는 툴체인이라 `std::atomic`이 내부에서 쓰는 `__atomic_fetch_add()`로 확인했습니다. 순서는 `std::atomic`의 기본값인 `seq_cst`입니다.

| `-mcpu` | 1·2·4바이트 덧셈 | 8바이트 덧셈 |
|---|---|---|
| `cortex-m0` | `__atomic_fetch_add_1`, `_2`, `_4` 호출 | `__atomic_fetch_add_8` 호출 |
| `cortex-m3`, `cortex-m4` | 앞뒤의 `dmb`와 `ldrex`·`strex` 계열 반복문 | `__atomic_fetch_add_8` 호출 |
| `cortex-m33` | `ldaex`·`stlex` 계열 반복문 | `__atomic_fetch_add_8` 호출 |

호출되는 함수는 이 툴체인의 `libgcc`에 없어 링크할 때 `undefined reference`가 납니다. 인터럽트를 막는 함수를 직접 만들어 채울 수는 있지만, 그때부터는 lock 없는 연산이 아닙니다. 64비트 카운터라면 critical section이 더 분명합니다. `memory_order_relaxed`로 올린 카운터는 값 하나만 지킵니다. 다른 데이터가 준비됐다는 표시로 쓰려면 release로 쓰고 acquire로 읽습니다([4-08](/blog/embedded/rtos/practical-internals/part4-08-spinlock-smp#데이터가-lock보다-늦게-보이지-않는가)).

## coroutine에도 같은 질문을 한다

센서 전원을 켜고 10 ms 뒤에 읽는 일을 task 하나로 만들면, 기다리는 동안에도 stack을 차지합니다. 이런 일이 스무 개라면 stack도 스무 개입니다. C++20 coroutine은 중간에 멈췄다가 이어서 실행할 수 있는 함수입니다. 멈춰 있는 동안 필요한 값만 **frame**이라는 메모리에 남기므로, task 하나가 여러 coroutine을 번갈아 이어 갈 수 있습니다.

RTOS가 coroutine을 스케줄하는 것은 아닙니다. `co_await`에서 멈추면 `resume()`을 부른 코드로 돌아갈 뿐이고, 언제 다시 부를지는 직접 정합니다. 그래서 앞의 질문이 그대로 나옵니다. **나중에 `resume()`을 부를 쪽이 남아 있는데 frame을 지우면 안 됩니다.**

아래 코드는 객체 하나가 frame을 소유합니다. `promise_type`은 컴파일러가 coroutine을 만들 때 찾는 이름입니다. 그 안의 `operator new`가 frame을 둘 자리를 정합니다.

```cpp title="routine.cpp"
#include <coroutine>
#include <cstddef>
#include <cstdio>
#include <cstdlib>
#include <exception>

class Routine {
public:
    struct promise_type {
        Routine get_return_object() { return Routine(Handle::from_promise(*this)); }
        std::suspend_always initial_suspend() noexcept { return {}; }
        std::suspend_always final_suspend() noexcept { return {}; }
        void return_void() noexcept {}
        void unhandled_exception() noexcept { std::terminate(); }

        static void* operator new(std::size_t size)     // one fixed slot, no heap
        {
            std::printf("frame: %zu bytes\n", size);
            if (used || size > sizeof(slot)) std::abort();
            used = true;
            return slot;
        }
        static void operator delete(void*) { used = false; }
        alignas(std::max_align_t) static inline unsigned char slot[256];
        static inline bool used = false;
    };
    using Handle = std::coroutine_handle<promise_type>;

    ~Routine() { handle_.destroy(); }
    Routine(const Routine&) = delete;
    Routine& operator=(const Routine&) = delete;
    bool step() { if (!handle_.done()) handle_.resume(); return !handle_.done(); }
private:
    explicit Routine(Handle h) : handle_(h) {}
    Handle handle_;
};

[[gnu::noinline]] Routine start_sensor()          // keep the frame visible
{
    std::puts("power on");
    co_await std::suspend_always{};             // come back after 10 ms
    std::puts("read");
}
int main()
{
    Routine r = start_sensor();
    std::puts("created");
    while (r.step()) std::puts("-- other work --");
}
```

`c++ -std=c++20 -O1 routine.cpp -o routine`으로 빌드해 실행한 결과입니다.

```text
frame: 24 bytes
created
power on
-- other work --
read
```

`created`가 먼저 나온 것은 `initial_suspend()`가 시작하자마자 멈추게 했기 때문입니다. `final_suspend()`도 끝에서 멈추게 했습니다. 끝에서 멈추지 않으면 frame은 스스로 사라지고, 그 뒤에 부르는 `done()`과 `~Routine()`의 `destroy()`가 이미 없는 frame을 쓰게 됩니다. 그 뒤 `step()`을 부를 때마다 다음 멈출 곳까지 갑니다.

frame 크기는 컴파일러가 정합니다. 같은 코드를 GCC 16.2.0으로 빌드하면 32바이트였습니다. `noinline`을 빼면 Apple clang은 frame 할당을 아예 없앴습니다. 크기를 코드에 고정하지 말고, 예제처럼 모자랄 때 멈추게 합니다. `operator new`를 정의하지 않으면 보통 heap에서 frame을 얻습니다.

이 예제는 `main()`만 `step()`을 부르므로 안전합니다. software timer가 `resume()`을 부르게 바꾸면 timer를 먼저 멈춰야 합니다. `xTimerStop()`은 요청을 queue에 넣을 뿐이라 반환한 뒤에도 callback이 돌 수 있습니다([4-09](/blog/embedded/rtos/practical-internals/part4-09-software-timer)). 그래서 timer는 task에 알림만 보내고, frame을 소유한 task가 `resume()`과 `destroy()`를 모두 맡는 구조가 단순합니다.

## 자주 보는 함정

> ⚠️ 객체가 자기 자신을 지우는 경우

센서 task 안에서 마지막 소유자를 없애 `SensorWorker`의 소멸자가 불리면, 자기가 suspend하기를 자기가 기다립니다. 소멸자의 `configASSERT()`가 이 경우를 잡습니다. 객체는 다른 task가 지웁니다.

> ⚠️ `lock_guard`를 쥔 채 `vTaskSuspend()`를 부름

suspend해도 블록을 벗어난 것이 아니므로 lock은 풀리지 않습니다. task를 밖에서 임의로 suspend하는 코드도 같은 문제를 만듭니다. 앞의 소멸자는 `stopped_`가 켜지지 않았으므로 lock을 쥔 task를 지우지는 않지만, 누가 그 task를 다시 깨울 때까지 끝나지 않습니다.

> ⚠️ 예외로 정리하려고 함

`-fno-exceptions`로 빌드해도 `return`과 `break`에서는 소멸자가 불립니다. RAII를 쓰려고 예외를 켤 필요는 없습니다. 예외를 켰다면 task 함수 밖으로 나가지 않게 합니다. FreeRTOS의 C 코드는 예외를 받지 못합니다.

## 지우기 전에 확인할 것

객체를 지우는 코드가 있으면 "아직 이 메모리를 가리키는 쪽이 누구인가"를 묻습니다.

| 객체가 가진 것 | 아직 쓰는 쪽 | 지우기 전에 할 일 |
|---|---|---|
| 객체 안의 TCB와 stack | task list, idle task | 멈춤 표시와 suspend를 모두 확인한 뒤 밖에서 지웁니다. |
| lock | mutex의 소유자 칸, 기다리는 task | 블록을 벗어나 풀게 합니다. |
| queue, semaphore | 기다리는 task, 보내는 ISR | 쓰는 쪽을 모두 멈춥니다. 어려우면 전역으로 둡니다. |
| timer callback에 넘긴 `this` | timer daemon과 그 queue | 멈춤 요청이 처리된 것을 확인합니다. |
| DMA 버퍼 | DMA 하드웨어 | 전송을 멈추고 끝난 것을 확인합니다. |
| coroutine frame | `resume()`을 부를 코드 | 부르는 쪽을 먼저 멈춥니다. |

답하기 어렵다면 **지우지 않는 설계**가 낫습니다. 많은 펌웨어에서 task는 부팅할 때 만들고 끝까지 둡니다. 센서를 끄는 일은 객체를 지우는 대신 task에 "쉬어라"라는 명령을 보내면 됩니다.

이미 고장 난 시스템에서는 다음처럼 좁힙니다.

- **mutex가 풀리지 않습니다.** `FreeRTOSConfig.h`에서 `INCLUDE_xSemaphoreGetMutexHolder`를 1로 두고 `xSemaphoreGetMutexHolder()`로 소유자를 봅니다. 디버거의 task 목록에 없는 주소라면 lock을 쥔 채 지워진 task입니다.
- **객체를 지운 뒤 한참 지나 HardFault가 납니다.** 삭제 대기 list나 timer가 옛 주소를 쓰는지 봅니다. `vTaskDelete`를 검색해 바로 뒤에서 메모리를 돌려주는 곳을 찾습니다.
- **소멸자가 끝나지 않습니다.** 그 task가 무엇을 기다리는지, 밖에서 suspend되지 않았는지 봅니다. 시간 제한 없는 queue나 전송이 대부분의 출발점입니다.

## 정리

- `vTaskDelete()`는 지워지는 task의 지역 객체를 정리하지 않습니다. 쥐고 있던 lock도 그대로 남습니다.
- "끝났다"는 신호는 커널이 메모리를 놓았다는 뜻이 아닙니다. 알리고, 멈춤 표시와 suspend를 모두 확인하고, 밖에서 지웁니다.
- queue로는 값을 복사해 넘기고, `static_assert`로 바이트 복사가 안 되는 타입을 막습니다.
- `std::thread`에는 RTOS task에 필요한 우선순위와 stack 크기가 없습니다. 멈추고 기다리는 순서만 가져옵니다.
- coroutine의 frame, timer의 `this`, DMA 버퍼도 같은 질문으로 확인합니다. 답이 복잡하면 지우지 않습니다.

다음 [5-01](/blog/embedded/rtos/practical-internals/part5-01-freertos-source)부터는 FreeRTOS 소스에서 이런 list와 queue가 어떻게 이어지는지 직접 따라갑니다.

## 근거 자료

- FreeRTOS-Kernel V11.2.0 `tasks.c`: [`vTaskDelete()`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L2213-L2365), [`eTaskGetState()`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L2508-L2630), [idle task의 정리](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L6099-L6175)
- FreeRTOS-Kernel V11.2.0 `queue.c`: [mutex를 기다릴 때 소유자의 우선순위를 올리는 코드](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/queue.c#L1785-L1795), [내용을 복사하는 코드](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/queue.c#L2423)
- FreeRTOS-Kernel V11.2.0: [POSIX 포트](https://github.com/FreeRTOS/FreeRTOS-Kernel/tree/V11.2.0/portable/ThirdParty/GCC/Posix)(이 글의 실행 환경)
- C++ 표준 초안: [`std::thread`의 소멸자](https://eel.is/c++draft/thread.thread.destr), [`std::jthread`의 소멸자](https://eel.is/c++draft/thread.jthread.cons), [`lock()`의 조건](https://eel.is/c++draft/thread.req.lockable.basic), [coroutine](https://eel.is/c++draft/dcl.fct.def.coroutine)
- [ETL 20.49.0](https://github.com/ETLCPP/etl/tree/20.49.0): `vector.h`와 `error_handler.h`의 용량 검사

## 관련 항목

- [1-02: Task와 Thread](/blog/embedded/rtos/practical-internals/part1-02-task-thread) — task 상태와 삭제가 처리되는 시점
- [4-04: Static Allocation](/blog/embedded/rtos/practical-internals/part4-04-static-allocation) — TCB와 stack을 직접 마련하는 방법
- [Embedded C++ 2-02: RAII 패턴](/blog/embedded/embedded-cpp/part2-02-raii-patterns) — 정리 순서, DMA, 소멸자가 돌지 않는 경우
- [Embedded C++ 3-10: 소유권 모델](/blog/embedded/embedded-cpp/part3-10-ownership-model) — 포인터를 queue로 넘길 때의 책임
- [Embedded C++ 2-08: 정적 다형성](/blog/embedded/embedded-cpp/part2-08-static-polymorphism) — virtual 호출의 비용과 대안
