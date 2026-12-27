---
title: "Mutex 개념 분해 — Ownership·Recursive·Priority Inheritance"
slug: "embedded/rtos/practical-internals/part1-08-mutex"
date: 2026-05-04T09:08:00
description: "SPI를 DMA로 보내면서 mutex를 완료 인터럽트에서 돌려주면 왜 안 될까요. 소유자를 기록한다는 한 가지 차이에서 반납 규칙, 우선순위 상속, 재귀를 끌어내고, 일곱 가지 사용을 돌려 어떤 실수가 조용히 지나가는지 확인합니다."
series: "Practical RTOS Internals"
seriesOrder: 8
tags: [mutex, ownership, recursive, priority-inheritance, mutual-exclusion]
draft: false
topics: ["embedded", "embedded/rtos"]
---

## 한 줄 요약

> **mutex는 누가 잡았는지 기억하는 잠금입니다.** 그래서 잡은 task가 직접 돌려줘야 합니다. 돌려주는 쪽이 인터럽트나 다른 task라면 mutex가 아니라 semaphore의 일입니다.

## 어떤 문제를 푸는가

task 둘이 SPI(Serial Peripheral Interface) 버스 하나를 나눠 씁니다. 한 task의 전송 도중 다른 task가 끼어들면 두 데이터가 섞이므로 mutex로 감쌉니다. 전송은 DMA(Direct Memory Access)가 합니다. 언제 끝나는지는 완료 인터럽트가 아니까, 돌려주는 일도 인터럽트에 맡기면 될 것 같습니다.

```c
void send(const uint8_t *buf, size_t n)
{
    xSemaphoreTake(spi_mutex, portMAX_DELAY);
    spi_dma_start(buf, n);                          /* returns at once */
}
void SPI_DMA_IRQHandler(void)
{
    BaseType_t woken = pdFALSE;
    xSemaphoreGiveFromISR(spi_mutex, &woken);       /* wrong */
    portYIELD_FROM_ISR(woken);
}
```

컴파일은 됩니다. 그런데 첫 전송이 끝나는 순간 `configASSERT`에 걸려 `queue.c` 1356행에서 멈춥니다. 검사를 끄면 멈추지는 않지만, 한참 뒤 우선순위가 이상한 task가 생깁니다. **왜 mutex는 남이 돌려줄 수 없고, 그러면 이 코드는 어떻게 고쳐야 할까요?**

[1-07](/blog/embedded/rtos/practical-internals/part1-07-semaphore)의 semaphore는 개수만 기억했습니다. FreeRTOS **V11.2.0**의 mutex는 여기에 소유자를 하나 더 적습니다. 이 글은 그 한 칸이 무엇을 바꾸는지 봅니다.

## 소유자를 적으면 달라지는 것

FreeRTOS의 mutex는 처음 count가 1인 binary semaphore와 거의 같습니다. take하면 0, give하면 1이 됩니다. 차이는 take에 성공한 task를 [`xMutexHolder`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/queue.c#L74-L78)에 적는다는 것입니다. 이 기록에서 세 가지가 나옵니다.

| | mutex | binary semaphore |
|---|---|---|
| 소유자 | 기록함 | 없음 |
| 돌려주는 쪽 | take한 task | 아무 task나 인터럽트 |
| 급한 task가 기다리면 | 소유자의 우선순위를 올림 | 그대로 둠 |
| 같은 task가 또 잡기 | 재귀 mutex로 만들면 됨 | 안 됨 |
| 인터럽트에서 | 쓰지 않음 | `FromISR` 함수로 give, take |
| 만든 직후 | 잡을 수 있음 | 비어 있음 (give해야 잡힘) |
| 알맞은 일 | 자원을 나눠 쓰기 | 일이 끝났다고 알리기 |

가장 급한 이유는 셋째 줄입니다. 우선순위 1인 `low`가 mutex를 잡은 채 3인 `high`가 기다리면, 2인 task가 `low`를 밀어내 `high`까지 늦출 수 있습니다. **priority inheritance**(우선순위 상속)는 `high`가 기다리는 동안 `low`를 3으로 올려 이 일을 막습니다. 누구를 올릴지 알려면 소유자를 적어 두어야 합니다. 세 task가 밀고 밀리는 순서는 [3-04의 시간표](/blog/embedded/rtos/practical-internals/part3-04-priority-inversion#10-tick짜리-잠금을-58-tick-기다리다)에 그림으로 있습니다.

직접 돌려 보면 이렇습니다. `owner`는 커널이 적어 둔 소유자입니다.

```text
1. correct use
  low took it                        owner=low     low's priority=1
  high waits                         owner=low     low's priority=3
  high took it                       owner=high    low's priority=1
  low gave it                        owner=nobody  low's priority=1
```

`high`가 기다리자 `low`가 3이 됐고, 돌려주자마자 1로 내려왔습니다. FreeRTOS에는 상속을 켜고 끄는 설정이 따로 없습니다. `configUSE_MUTEX_PI`라는 이름은 V11.2.0 소스에 나오지 않습니다. `configUSE_MUTEXES`를 1로 하고 `xSemaphoreCreateMutex()`로 만들면 언제나 켜져 있습니다. 상속이 없을 때 대기가 얼마나 길어지는지는 [3-04](/blog/embedded/rtos/practical-internals/part3-04-priority-inversion)에서 잽니다.

우선순위를 되돌리는 시점은 알아 둘 만합니다. `low`가 상관없는 mutex `m2`까지 쥐고 있던 경우입니다.

```text
2. correct use, low owns m2 as well
  high waits                         owner=low     low's priority=3
  high took it                       owner=high    low's priority=3
  low gave it, still owns m2         owner=nobody  low's priority=3
  low gave m2                        owner=nobody  low's priority=1
```

`high`가 기다린 것은 돌려줬는데도 `low`는 3에 머물렀고, `m2`까지 놓은 뒤에야 1이 됐습니다. 그동안 `high`는 mutex를 얻고도 `low`를 선점하지 못합니다. 둘 다 3이라 번갈아 돌 뿐입니다. give할 때 커널은 task가 쥔 mutex의 **개수**가 0이 되어야 우선순위를 되돌립니다([`tasks.c` L6764](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L6764)). 이 규칙은 [3-05](/blog/embedded/rtos/practical-internals/part3-05-priority-inheritance#multi-mutex-시나리오)에서 따라갑니다. 기다리던 쪽이 timeout으로 포기할 때는 [되돌리는 길이 따로](/blog/embedded/rtos/practical-internals/part3-05-priority-inheritance#disinherit-after-timeout) 있습니다. 여기서는 "개수를 센다"만 기억하면 됩니다. 바로 다음에 문제가 됩니다.

## 남이 돌려주면 무엇이 망가지나

처음의 코드를 작게 옮겼습니다. `low`가 잡은 mutex를 tick 인터럽트가 give합니다. `configASSERT`는 멈추는 대신 위치만 찍고 계속 가게 했습니다. 멈추지 않고 계속 간 결과가 곧 검사를 끈 빌드의 결과입니다.

```text
3. an interrupt gives low's mutex
  high waits                         owner=low     low's priority=3
    configASSERT: queue.c:1356
  high took it                       owner=high    low's priority=3
  after the interrupt                owner=nobody  low's priority=3
  low used another mutex             owner=nobody  low's priority=3
```

`high`는 들어갔습니다. `low`가 아직 돌려주지 않았는데도 그렇습니다. 그리고 `low`의 우선순위가 3에서 **내려오지 않습니다.** 그 뒤에 다른 mutex를 정상으로 쓰고 놓아도 그대로입니다. 인터럽트용 give는 `low`가 쥔 개수를 줄이지 않습니다. 개수가 영영 0이 되지 않으니 되돌릴 때도 오지 않습니다. 며칠 뒤 "낮은 task가 왜 급한 task를 막지?"라는 증상으로 나타날 문제입니다.

mutex를 잘못 쓰는 다른 방법도 같은 프로그램으로 돌렸습니다.

| 잘못 쓴 방법 | `configASSERT`가 알려 주나 | 그대로 두면 |
|---|---|---|
| 인터럽트가 task의 mutex를 give | 예. `queue.c` 1356행 | 둘이 함께 들어가고 우선순위가 돌아오지 않음 |
| 다른 task가 give | 예. `tasks.c` 6755행 | 소유자가 쓰는 중에 열림 |
| 인터럽트가 아무도 잡지 않은 mutex를 take | **아니요.** 1(성공)을 돌려줌 | 소유자 없이 잠김. `high`는 50 tick 뒤 포기 |
| 같은 task가 또 take | **대개 아니요** | 자기가 놓기를 기다림. timeout이 `portMAX_DELAY`이면 영원히 멈춤 |
| 쥔 task를 삭제 | 믿을 수 없음 | 아무도 풀 수 없음 |

굵게 적은 두 줄은 개발 중에도 조용히 지나가기 쉽습니다. 넷째 줄은 시간을 정해 기다리다 포기할 때, 다른 task에게 물려받은 우선순위가 남아 있으면 `tasks.c` 6876행의 검사에 걸립니다. 그 조건이 아니면 0만 돌아옵니다. 멈춘 task가 mutex를 기다리고 있으면 `xSemaphoreGetMutexHolder()`로 소유자를 봅니다. `NULL`인데 잠겨 있으면 셋째 줄이고, 자기 자신이면 넷째 줄입니다. 이 함수를 쓰려면 `INCLUDE_xSemaphoreGetMutexHolder`를 1로 둡니다.

마지막 줄은 이 실행에서 `tasks.c` 6849행의 검사에 걸렸지만 늘 걸린다고 볼 수 없습니다. mutex에는 지워진 task의 주소가 소유자로 남아 있고, 커널은 이미 해제된 메모리를 읽습니다. 다른 task를 `vTaskDelete()`로 지우지 말고, 스스로 mutex를 놓고 끝나게 신호를 보냅니다.

## 기다리는 일과 지키는 일을 나누기

이제 SPI 코드를 고칩니다. 섞여 있던 두 가지 일을 객체 둘로 나눕니다. **버스를 지키는 일**은 mutex가 하고, **끝났다고 알리는 일**은 binary semaphore가 합니다. 인터럽트는 알리기만 하고, 버스는 잡았던 task가 돌려줍니다.

```c title="bus.c (발췌)"
static BaseType_t bus_send(unsigned ticks)
{
    xSemaphoreTake(bus, portMAX_DELAY);
    (void)xSemaphoreTake(done, 0);        /* drop a signal left from last time */
    dma_start(ticks);
    BaseType_t ok = xSemaphoreTake(done, pdMS_TO_TICKS(5));
    if (!ok && STOP_FIRST) dma_stop();    /* nobody may write after the give */
    xSemaphoreGive(bus);                  /* the task that took it gives it */
    return ok;
}
```

`bus`가 mutex이고 `done`이 완료를 알리는 semaphore입니다. 기다리는 task는 잠들어 있으므로 CPU를 쓰지 않습니다. 조심할 곳은 timeout입니다. **5 tick이 지나 포기한 것은 task이지 DMA가 아닙니다.** 전송이 살아 있는데 버스를 돌려주면 다음 task의 전송과 겹칩니다.

![버스 소유자와 DMA의 시간 순서. 위: timeout 뒤 바로 give하면 A의 전송이 끝나기 전에 B의 전송이 시작되어 겹침. 아래: DMA를 멈춘 뒤 give하면 B의 전송이 그 뒤에 시작됨](/images/blog/rtos/diagrams/part1-08-return-after-stop.svg)

DMA를 tick 인터럽트로 흉내 내어 확인했습니다. 전송은 2 tick에 끝나지만 열 번에 한 번은 12 tick이 걸려 timeout이 납니다. `overlaps`는 앞의 전송이 남아 있는데 새 전송을 시작한 횟수입니다.

```text
stop DMA first=0  transfers 1305  timeouts 130  overlaps 130
stop DMA first=1  transfers 1306  timeouts 130  overlaps 0
```

그냥 돌려주면 timeout마다 겹쳤고, 멈춘 뒤 돌려주면 한 번도 겹치지 않았습니다. 보드에서는 `dma_stop()` 자리에 전송을 멈추고 **멈춘 것을 확인하는** 코드가 들어갑니다. STM32F4의 HAL(Hardware Abstraction Layer, 제조사가 주는 드라이버)이라면 `HAL_SPI_Abort()`가 DMA를 끄고 결과를 돌려줍니다. 다만 이 함수는 SPI가 마지막 바이트까지 내보냈는지를 나타내는 `BSY`를 보지 않습니다. 버스를 돌려주기 전에 `BSY`가 내려가기를 시간을 정해 기다립니다. 정상으로 끝난 전송에서는 이 확인이 필요 없습니다. SPI가 마스터이면 HAL이 `BSY`가 내려간 것을 본 뒤 전송 완료 콜백을 부르고, 기다리다 시간이 넘으면 오류 콜백을 부릅니다. 멈추지 못했다면 버스를 돌려주는 대신 주변장치를 다시 초기화합니다.

시작하기 전에 `done`을 한 번 비우는 줄도 필요합니다. timeout이 난 뒤 DMA를 멈추기 전에 완료 신호가 올 수 있습니다. 그 신호가 남아 있으면 다음 전송의 기다림이 시작하자마자 끝나 버립니다.

### 인터럽트가 버스를 돌려주게 하고 싶다면

버스 자체를 semaphore로 만드는 설계도 있습니다. 시작만 걸고 다른 일을 하러 가는 task라면 이쪽이 자연스럽습니다. 대신 mutex가 해 주던 일 세 가지를 직접 맡습니다.

- 돌려주는 쪽이 맞는지 검사해 주지 않습니다. 완료와 오류 인터럽트가 따로 와서 두 번 give하면, 그 사이 버스를 잡은 task가 있을 때 하나가 더 들어갑니다.
- 상속이 없습니다. 낮은 task가 버스를 잡고 전송을 시작하기 전에 중간 task에 밀리면 급한 task도 함께 밀립니다.
- 전송이 끝나지 않으면 아무도 돌려주지 않습니다. 시간을 재고 멈춰 줄 누군가를 정해 두어야 합니다.

## 같은 task가 또 잡아야 할 때

`sensor_calibrate()`가 mutex를 잡은 채 `sensor_read()`를 부르고, `sensor_read()`도 같은 mutex를 잡습니다. 일반 mutex라면 위 표의 넷째 줄처럼 자기 자신을 기다립니다. **재귀(recursive) mutex**는 소유자가 자기이면 기다리지 않고 횟수만 늘립니다. take한 만큼 give해야 풀립니다.

```c
SemaphoreHandle_t sensor_lock;                 /* xSemaphoreCreateRecursiveMutex() */

int sensor_read(void)
{
    xSemaphoreTakeRecursive(sensor_lock, portMAX_DELAY);
    int v = read_registers();
    xSemaphoreGiveRecursive(sensor_lock);      /* still locked if the caller holds it */
    return v;
}
```

`configUSE_RECURSIVE_MUTEXES`를 1로 두고, take와 give 모두 이름에 `Recursive`가 붙은 함수를 씁니다. 이 give는 소유자가 아니면 멈추지 않고 `pdFAIL`을 돌려주므로 반환값을 봐야 압니다([3-03](/blog/embedded/rtos/practical-internals/part3-03-mutex-impl)).

새로 만드는 코드라면 함수를 둘로 나누는 편이 낫습니다.

```c
static int read_locked(void) { return read_registers(); }   /* caller holds the lock */

int sensor_read(void)
{
    xSemaphoreTake(sensor_lock, portMAX_DELAY);
    int v = read_locked();
    xSemaphoreGive(sensor_lock);
    return v;
}
```

`sensor_calibrate()`는 잠금을 한 번 잡고 `read_locked()`를 부릅니다. 어디서 잠기고 풀리는지 코드에 보이고, 실수로 두 번 잡으면 그 경로를 처음 지날 때 task가 멈추므로 시험에서 드러납니다. 재귀 mutex는 고칠 수 없는 콜백이 다시 들어오는 경우처럼 호출 경로를 나눌 수 없을 때 씁니다.

## 소유자가 있어도 해결되지 않는 것

**서로의 mutex를 기다리는 경우.** A가 X를 쥔 채 Y를, B가 Y를 쥔 채 X를 기다리면 둘 다 멈춥니다. 이것이 교착 상태(deadlock)입니다. 우선순위를 올려도 풀리지 않습니다. 여러 개를 잡을 때는 모든 코드가 같은 순서로 잡습니다. timeout은 한쪽을 물러나게 할 뿐이고, 물러난 쪽이 쥐고 있던 것을 놓아야 상대가 진행합니다. 이때도 물러난 쪽은 제 일을 못 한 채이므로 다시 시도해야 합니다. 방법은 [3-10](/blog/embedded/rtos/practical-internals/part3-10-deadlock)에 있습니다.

**쥐고 있는 시간.** 상속은 중간 task가 끼어드는 것만 막습니다. 기다리는 쪽은 소유자가 쥐고 있는 시간만큼은 그대로 기다립니다. `bus_send()`에서는 전송 시간에 timeout까지가 그 시간입니다. 출력이나 계산은 give한 뒤에 합니다. timeout은 가장 긴 정상 전송(바이트 수 × 8 ÷ SPI 클록)보다 길게 둡니다. 첫 tick은 일부만 남아 있을 수 있으므로([1-04](/blog/embedded/rtos/practical-internals/part1-04-preemption#tick-rate-선택)) tick으로 올림한 값에 1을 더합니다. 그러면 기다리는 쪽의 상한도 함께 정해집니다.

**잠그는 순간 미리 올리는 방식.** 쓰는 task 중 가장 높은 우선순위로 처음부터 올려 두는 priority ceiling이라는 방법도 있습니다. FreeRTOS의 mutex에는 이 기능이 없습니다. 흉내 내는 법과 차이는 [3-06](/blog/embedded/rtos/practical-internals/part3-06-priority-ceiling)에서 다룹니다.

## 자주 하는 실수

> ⚠️ 잠금을 binary semaphore로 만듦

평소에는 똑같이 동작합니다. 급한 task가 가끔 늦는 증상이 나면 만드는 함수부터 봅니다. `xSemaphoreCreateBinary()`로 만든 것에는 상속이 없습니다.

> ⚠️ `xSemaphoreTake()`의 반환값을 버림

timeout이 있는 take가 실패했는데 그대로 자원을 쓰면 잠그지 않은 것과 같습니다. 그 뒤의 give는 남의 mutex를 돌려주는 일이 됩니다. 성공했을 때만 쓰고 돌려줍니다.

> ⚠️ 중간에 `return`해 give를 건너뜀

오류 경로가 늘수록 놓치기 쉽습니다. 잡고 부르고 돌려주는 함수를 하나로 두고, 일은 그 안에서 부르는 함수에 맡깁니다. C++이라면 소멸자가 돌려주는 [guard](/blog/embedded/rtos/practical-internals/part4-13-cpp-in-rtos)를 씁니다.

## 정리

무엇으로 만들지는 **누가 돌려주는가**로 정합니다.

| 돌려주는 쪽 | 고를 것 |
|---|---|
| 잡았던 task | mutex |
| 잡았던 task인데, 끝난 것은 인터럽트가 앎 | mutex와 완료 semaphore 하나씩 |
| 인터럽트나 다른 task | semaphore. 소유자 검사, 상속, timeout 처리를 직접 맡음 |
| 잡았던 task이고, 이미 쥔 채 또 잡음 | 함수를 나눔. 나눌 수 없으면 재귀 mutex |
| 돌려줄 것이 없음 (인터럽트와 변수 몇 개를 나눔) | mutex가 아니라 [critical section](/blog/embedded/rtos/practical-internals/part3-01-critical-section) |

개발 빌드에는 `configASSERT`를 켜 둡니다. 남이 돌려주는 실수 두 가지는 그 자리에서 드러납니다. 인터럽트의 take는 드러나지 않고 이중 take는 대개 드러나지 않으니 소유자를 직접 찍어 봅니다.

다음 편은 **큐**입니다. 자원을 나눠 쓰는 대신 데이터를 넘기면 잠금 없이 되는 일이 많습니다.

## 직접 돌려 보기

FreeRTOS의 POSIX 포트로 PC에서 돌립니다. [1-06의 `build.sh`](/blog/embedded/rtos/practical-internals/part1-06-sync-basics#직접-돌려-보기)와 커널 소스를 같은 폴더에 둡니다. `FreeRTOSConfig.h`는 [3-07](/blog/embedded/rtos/practical-internals/part3-07-queue-impl#직접-돌려-보기)의 것에서 `configUSE_TICK_HOOK`과 `configASSERT` 줄을 아래로 바꾸고, 나머지 네 줄을 더합니다.

```c
#define configUSE_TICK_HOOK               1
void check_failed(const char *file, int line);
#define configASSERT(x)                   do { if (!(x)) check_failed(__FILE__, __LINE__); } while (0)
#define configUSE_RECURSIVE_MUTEXES       1
#define INCLUDE_uxTaskPriorityGet         1
#define INCLUDE_vTaskDelete               1
#define INCLUDE_xSemaphoreGetMutexHolder  1
```

```bash
sh build.sh owner.c -o owner && ./owner
sh build.sh -DSTOP_FIRST=0 bus.c -o bus0 && ./bus0
sh build.sh -DSTOP_FIRST=1 bus.c -o bus1 && ./bus1
```

<details>
<summary>owner.c: 바르게 쓴 두 가지와 잘못 쓴 다섯 가지</summary>

```c title="owner.c"
#include <stdio.h>
#include <string.h>
#include "FreeRTOS.h"
#include "task.h"
#include "semphr.h"

static SemaphoreHandle_t m, m2;
static TaskHandle_t low, high;
static volatile int step;                 /* what low does next */
static volatile BaseType_t isr_give, isr_take;

void check_failed(const char *file, int line)       /* configASSERT calls this */
{
    const char *base = strrchr(file, '/');
    printf("    configASSERT: %s:%d\n", base ? base + 1 : file, line);
}                                         /* returns: like a build without the check */

void vApplicationTickHook(void)           /* runs inside the tick interrupt */
{
    BaseType_t woken = pdFALSE;
    if (isr_give) { isr_give = 0; xSemaphoreGiveFromISR(m, &woken); }
    if (isr_take) {
        isr_take = 0;
        printf("    TakeFromISR returned %d\n", (int)xSemaphoreTakeFromISR(m, &woken));
    }
    portYIELD_FROM_ISR(woken);
}
static const char *owner(void)
{
    TaskHandle_t t = xSemaphoreGetMutexHolder(m);
    return t == NULL ? "nobody" : t == low ? "low" : t == high ? "high" : "control";
}
static void show(const char *what)
{
    printf("  %-34s owner=%-7s low's priority=%d\n",
           what, owner(), (int)uxTaskPriorityGet(low));
}

static void low_task(void *arg)           /* priority 1 */
{
    (void)arg;
    for (;;) {
        while (step == 0) vTaskDelay(1);
        int s = step;
        if (s == 1) xSemaphoreTake(m, portMAX_DELAY);
        if (s == 2) xSemaphoreGive(m);
        if (s == 3) xSemaphoreTake(m2, portMAX_DELAY);
        if (s == 4) xSemaphoreGive(m2);
        if (s == 5) printf("    second take returned %d\n", (int)xSemaphoreTake(m, 5));
        step = 0;
    }
}
static void high_task(void *arg)          /* priority 3 */
{
    (void)arg;
    for (;;) {
        ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
        if (xSemaphoreTake(m, pdMS_TO_TICKS(50)) == pdTRUE) {
            show("high took it");
            xSemaphoreGive(m);
        } else {
            printf("  high gave up after 50 ticks\n");
        }
    }
}
static void low_does(int s) { step = s; while (step) vTaskDelay(1); }
static void fresh(const char *title)      /* new mutexes, new low */
{
    if (low) vTaskDelete(low);
    m = xSemaphoreCreateMutex();
    m2 = xSemaphoreCreateMutex();
    step = 0;
    xTaskCreate(low_task, "low", configMINIMAL_STACK_SIZE, NULL, 1, &low);
    printf("%s\n", title);
}

static void control(void *arg)            /* priority 4 */
{
    (void)arg;
    xTaskCreate(high_task, "high", configMINIMAL_STACK_SIZE, NULL, 3, &high);

    fresh("1. correct use");
    low_does(1);                          show("low took it");
    xTaskNotifyGive(high); vTaskDelay(3); show("high waits");
    low_does(2);           vTaskDelay(3); show("low gave it");

    fresh("2. correct use, low owns m2 as well");
    low_does(1); low_does(3);
    xTaskNotifyGive(high); vTaskDelay(3); show("high waits");
    low_does(2);           vTaskDelay(3); show("low gave it, still owns m2");
    low_does(4);           vTaskDelay(3); show("low gave m2");

    fresh("3. an interrupt gives low's mutex");
    low_does(1);
    xTaskNotifyGive(high); vTaskDelay(3); show("high waits");
    isr_give = 1;          vTaskDelay(3); show("after the interrupt");
    low_does(3); low_does(4);             show("low used another mutex");

    fresh("4. another task gives low's mutex");
    low_does(1);                          show("low took it");
    xSemaphoreGive(m);                    show("control gave it");
    xTaskNotifyGive(high); vTaskDelay(3);

    fresh("5. an interrupt takes a free mutex");
    isr_take = 1;          vTaskDelay(3); show("after the interrupt");
    xTaskNotifyGive(high); vTaskDelay(60);

    fresh("6. low takes it twice");
    low_does(1); low_does(5);             show("after 5 ticks");

    fresh("7. low is deleted while it owns the mutex");
    low_does(1);                          show("low took it");
    vTaskDelete(low); low = NULL;
    xTaskNotifyGive(high); vTaskDelay(60);

    vTaskEndScheduler();
}
int main(void)
{
    xTaskCreate(control, "control", configMINIMAL_STACK_SIZE, NULL, 4, NULL);
    vTaskStartScheduler();
    return 0;
}
```

</details>

<details>
<summary>bus.c: 전송 완료를 기다려 버스를 돌려주기</summary>

```c title="bus.c"
#include <stdatomic.h>
#include <stdio.h>
#include "FreeRTOS.h"
#include "task.h"
#include "semphr.h"

#ifndef STOP_FIRST
#define STOP_FIRST 1                      /* 0: give the bus back while DMA runs */
#endif
static SemaphoreHandle_t bus, done;
static volatile unsigned dma_left;        /* ticks until the transfer ends */
static atomic_uint overlaps, timeouts, transfers;
static volatile int stop;

void check_failed(const char *file, int line)
{
    printf("configASSERT: %s:%d\n", file, line);
}
void vApplicationTickHook(void)           /* the DMA engine and its interrupt */
{
    BaseType_t woken = pdFALSE;
    if (dma_left && --dma_left == 0) xSemaphoreGiveFromISR(done, &woken);
    portYIELD_FROM_ISR(woken);
}
static void dma_start(unsigned ticks)
{
    taskENTER_CRITICAL();
    if (dma_left) overlaps++;             /* the other task's bytes are still moving */
    dma_left = ticks;
    taskEXIT_CRITICAL();
}
static void dma_stop(void)
{
    taskENTER_CRITICAL();
    dma_left = 0;
    taskEXIT_CRITICAL();
}

static BaseType_t bus_send(unsigned ticks)
{
    xSemaphoreTake(bus, portMAX_DELAY);
    (void)xSemaphoreTake(done, 0);        /* drop a signal left from last time */
    dma_start(ticks);
    BaseType_t ok = xSemaphoreTake(done, pdMS_TO_TICKS(5));
    if (!ok && STOP_FIRST) dma_stop();    /* nobody may write after the give */
    xSemaphoreGive(bus);                  /* the task that took it gives it */
    return ok;
}
static void sender(void *arg)
{
    (void)arg;
    for (unsigned i = 1; !stop; i++) {
        if (!bus_send(i % 10 ? 2 : 12)) timeouts++;     /* every tenth one hangs */
        transfers++;
    }
    vTaskSuspend(NULL);
}
static void control(void *arg)
{
    (void)arg;
    bus = xSemaphoreCreateMutex();
    done = xSemaphoreCreateBinary();
    xTaskCreate(sender, "A", configMINIMAL_STACK_SIZE, NULL, 2, NULL);
    xTaskCreate(sender, "B", configMINIMAL_STACK_SIZE, NULL, 2, NULL);
    vTaskDelay(3000);
    stop = 1;
    vTaskDelay(50);
    printf("stop DMA first=%d  transfers %u  timeouts %u  overlaps %u\n",
           STOP_FIRST, transfers, timeouts, overlaps);
    vTaskEndScheduler();
}
int main(void)
{
    xTaskCreate(control, "control", configMINIMAL_STACK_SIZE, NULL, 3, NULL);
    vTaskStartScheduler();
    return 0;
}
```

</details>

결과는 macOS 27.2.1, Apple clang 21.0.0에서 얻었습니다. `owner.c`의 출력은 세 번 모두 같았습니다. 7번은 해제된 메모리를 읽으므로 다른 컴퓨터에서는 다를 수 있습니다. `bus.c`는 DMA를 tick 인터럽트로 흉내 낸 것이라, 실제 DMA를 멈추는 데 걸리는 시간은 보여 주지 않습니다.

## 근거 자료

- FreeRTOS V11.2.0 [`queue.c`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/queue.c): 소유자 칸(L74-L78), 인터럽트의 give 검사(L1353-L1356)
- 같은 버전 [`tasks.c`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c): 소유자 검사(L6755), 우선순위를 되돌리는 조건(L6764), 쥔 개수를 늘리는 곳(L7678)
- 같은 버전 [`semphr.h`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/semphr.h#L655-L656): `xSemaphoreTakeFromISR()`을 mutex에 쓰지 말라는 설명
- [STM32F4 HAL v1.8.6 `stm32f4xx_hal_spi.c`](https://github.com/STMicroelectronics/stm32f4xx-hal-driver/blob/v1.8.6/Src/stm32f4xx_hal_spi.c#L2008): `HAL_SPI_Abort()`(L2008), 완료를 확인하는 `SPI_EndRxTxTransaction()`(L3604)

## 관련 항목

- [1-07: Semaphore 개념](/blog/embedded/rtos/practical-internals/part1-07-semaphore) — 소유자가 없는 쪽. 알림을 잃지 않는 방법
- [1-09: 큐와 메시지 패싱](/blog/embedded/rtos/practical-internals/part1-09-queues) — 다음 편. 버스를 맡은 task 하나에 요청을 보내는 설계의 재료
- [3-04: Priority Inversion 문제](/blog/embedded/rtos/practical-internals/part3-04-priority-inversion) — 상속이 없을 때의 대기와, 있어도 남는 대기
- [Recipe 6-05: Mutex 활용](/blog/embedded/modern-recipes/part6-05-mutex-usage) — timeout과 전송 오류를 나눠 돌려주는 SPI 함수와 C++ guard
