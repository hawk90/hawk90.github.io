---
title: "Semaphore 개념 분해 — Counting·Binary·P/V 연산"
slug: "embedded/rtos/practical-internals/part1-07-semaphore"
date: 2026-05-04T09:07:00
description: "UART로 명령 세 줄이 한꺼번에 왔는데 답은 하나만 나오고, 그 뒤로 답이 계속 밀립니다. semaphore가 기억하는 것은 count 하나뿐이라는 점에서 원인을 찾고, binary·counting·큐를 고르는 기준을 정리합니다."
series: "Practical RTOS Internals"
seriesOrder: 7
tags: [semaphore, counting, binary, dijkstra, pv]
draft: false
topics: ["embedded", "embedded/rtos"]
---

## 한 줄 요약

> **semaphore가 기억하는 것은 숫자(count) 하나입니다.** 태스크가 기다리기 전에 온 신호도 count에 남지만, count가 최댓값이면 그다음 신호는 사라집니다. 그래서 신호 한 번을 일 하나로 세면 안 될 때가 있습니다.

## 어떤 문제를 푸는가

UART로 명령을 한 줄씩 받아 답하는 콘솔이 있습니다. 인터럽트가 한 줄을 버퍼에 넣고 semaphore로 알리면, 태스크가 깨어나 한 줄을 꺼내 답합니다. 손으로 한 줄씩 칠 때는 잘 됩니다. 그런데 더 급한 태스크가 CPU를 쓰는 동안 명령 세 줄을 한꺼번에 붙여 넣으니 첫 줄에만 답이 옵니다. 네 번째 명령을 치면 두 번째 명령의 답이 나옵니다. 그 뒤로도 답이 두 줄씩 밀립니다.

버퍼는 넘치지 않았고 인터럽트도 세 번 다 돌았습니다. **나머지 신호 두 번은 어디로 갔을까요?** 이 질문에 답하려면 semaphore가 무엇을 기억하고 무엇을 잊는지 알아야 합니다.

[1-06](/blog/embedded/rtos/practical-internals/part1-06-sync-basics)의 도구는 모두 "한 번에 하나만 들어간다"를 지키는 것이었습니다. 이번에는 다른 일입니다. 한쪽이 "일이 생겼다"고 알리고 다른 쪽은 그때까지 잠들어 있습니다.

## count 하나와 연산 두 개

semaphore에는 0 이상인 정수 count가 하나 있고, 연산은 둘입니다.

| 연산 | FreeRTOS 함수 | 하는 일 |
| --- | --- | --- |
| take (P) | `xSemaphoreTake(sem, timeout)` | count가 0보다 크면 1 줄이고 지나간다. 0이면 커질 때까지 기다린다 |
| give (V) | `xSemaphoreGive(sem)` | count를 1 늘리고 기다리는 태스크가 있으면 깨운다 |

P와 V는 Dijkstra가 붙인 이름입니다. 이 연산을 정의한 글 [EWD 123](https://www.cs.utexas.edu/~EWD/transcriptions/EWD01xx/EWD123.html)은 0과 1만 갖는 것을 binary semaphore, 더 큰 값도 갖는 것을 general semaphore라고 불렀습니다. FreeRTOS에서는 뒤의 것을 counting semaphore라고 합니다. P를 "먼저 줄이고, 음수가 되면 기다린다"로 설명하는 교과서도 있습니다. 음수로 대기자 수까지 세는 구현이고, FreeRTOS의 count는 음수가 되지 않습니다.

FreeRTOS에서 둘의 차이는 count의 최댓값뿐입니다.

| 만드는 함수 | 최댓값 | 처음 값 |
| --- | ---: | ---: |
| `xSemaphoreCreateBinary()` | 1 | 0 |
| `xSemaphoreCreateCounting(max, initial)` | `max` | `initial` |

최댓값에서 give하면 count는 그대로이고 함수가 `pdFALSE`를 돌려줍니다. 앞의 콘솔이 잃은 신호 두 번이 여기에 걸렸습니다.

## 신호 셋이 하나로 합쳐집니다

인터럽트가 연달아 세 번 give하는 동안 태스크가 한 번도 실행되지 못하면 어떻게 되는지 봅시다. 우선순위 3의 `producer`가 CPU를 쥔 채 `pend()`로 타이머 인터럽트를 세 번 일으키고, 인터럽트는 매번 같은 semaphore를 give합니다. 인터럽트에서는 기다리지 않는 `xSemaphoreGiveFromISR()`을 씁니다. 지금 실행 중인 태스크보다 급한 태스크를 깨웠으면 `w`가 `pdTRUE`가 되고, `portYIELD_FROM_ISR(w)`가 인터럽트를 나갈 때 전환해 달라고 요청합니다([1-05](/blog/embedded/rtos/practical-internals/part1-05-interrupts-rtos)). 우선순위 2의 `consumer`는 `producer`가 끝난 뒤에야 실행되어 take가 몇 번 성공하는지 셉니다.

```c title="coalesce.c (발췌)"
void TIMER0_IRQHandler(void) {
  BaseType_t w=pdFALSE;
  give_ret[nirq++]=xSemaphoreGiveFromISR(sem,&w);
  portYIELD_FROM_ISR(w);
}
static void consumer(void*a){ (void)a; int got=0;
  if(xSemaphoreTake(sem,portMAX_DELAY)==pdTRUE) got++;     /* first wake */
  while(xSemaphoreTake(sem,0)==pdTRUE) got++;              /* drain what is left */
  /* ... print ... */ }
static void producer(void*a){ (void)a;
  /* ... enable IRQ8 at priority 0xE0 ... */
  vTaskDelay(1);                       /* let consumer block first */
  pend(); pend(); pend();              /* 3 events while producer (prio 3) keeps the CPU */
  vTaskDelete(NULL); }
```

같은 코드를 binary와 `xSemaphoreCreateCounting(255, 0)`으로 각각 빌드했습니다. FreeRTOS V11.2.0 `ARM_CM3` 포트, arm-none-eabi-gcc 16.2.0 `-O2`, QEMU 11.1.3 `mps2-an385 -icount shift=5`의 결과입니다.

```text
binary  : give results=1,0,0  takes succeeded=1
counting: give results=1,1,1  takes succeeded=3
```

binary에서는 두 번째와 세 번째 give가 실패했고(`0`은 `pdFALSE`) take는 한 번만 성공했습니다. 여기까지는 binary semaphore가 원래 하는 일입니다. **"신호가 적어도 한 번 있었다"는 남고, 몇 번이었는지는 남지 않습니다.** 콘솔의 진짜 잘못은 이 신호를 받은 태스크 쪽에 있습니다.

## 답이 두 줄씩 밀리는 이유

아래 코드는 콘솔을 태스크 하나로 줄여, 같은 순서를 세 가지 방법으로 돌립니다. `line_arrives()`가 인터럽트 역할이고, `serve_one()`과 `serve_all()`은 깨어난 태스크가 하는 일입니다. 실제 태스크는 `portMAX_DELAY`로 기다리지만, 여기서는 timeout을 0으로 두어 기다리게 될 자리에서 멈추고 버퍼에 남은 줄 수를 찍습니다.

```c title="semaphore-check.c"
#include <assert.h>
#include <stdio.h>
#include "FreeRTOS.h"
#include "semphr.h"

static SemaphoreHandle_t lines;
static int ring[8];
static unsigned head, tail;                  /* head - tail = lines not served yet */

static void line_arrives(int n) {            /* the UART interrupt's part */
    assert(head - tail < 8);
    ring[head++ % 8] = n;                    /* store first, then signal */
    printf("  line %d give=%d", n, (int)xSemaphoreGive(lines));
}
static void serve_one(void) { printf("  reply %d", ring[tail++ % 8]); }
static void serve_all(void) { while (tail != head) serve_one(); }

static void console_task_runs(void (*serve)(void)) {
    while (xSemaphoreTake(lines, 0) == pdTRUE) serve();    /* 0: stop where it would wait */
    printf("  | left %u\n", head - tail);
}
static void try_with(const char *name, SemaphoreHandle_t sem, void (*serve)(void),
                     unsigned left) {            /* lines expected to stay behind */
    assert(sem != NULL);
    lines = sem; head = tail = 0;
    printf("%s\n", name);
    line_arrives(1); line_arrives(2); line_arrives(3); console_task_runs(serve);
    assert(head - tail == left);
    line_arrives(4);                                   console_task_runs(serve);
    assert(head - tail == left);
    vSemaphoreDelete(sem);
}
void check_semaphore(void) {
    try_with("binary, one line per take",   xSemaphoreCreateBinary(),       serve_one, 2);
    try_with("binary, until ring is empty", xSemaphoreCreateBinary(),       serve_all, 0);
    try_with("counting, one line per take", xSemaphoreCreateCounting(8, 0), serve_one, 0);
}
```

돌리려면 태스크 하나에서 이 함수를 부르는 `main.c`가 필요합니다.

```c title="main.c"
#include "FreeRTOS.h"
#include "task.h"
void check_semaphore(void);
static void run(void *arg) { (void)arg; check_semaphore(); vTaskEndScheduler(); }
int main(void) {
    xTaskCreate(run, "run", 1024, NULL, 2, NULL);
    vTaskStartScheduler();
    return 0;
}
```

설정 파일과 빌드 명령은 [3-07](/blog/embedded/rtos/practical-internals/part3-07-queue-impl#직접-돌려-보기)의 것을 쓰되, 명령의 `queue-view.c`를 `main.c semaphore-check.c k/queue.c`로 바꿉니다. PC에서 FreeRTOS V11.2.0의 POSIX 포트로 돌린 출력입니다.

```text
binary, one line per take
  line 1 give=1  line 2 give=0  line 3 give=0  reply 1  | left 2
  line 4 give=1  reply 2  | left 2
binary, until ring is empty
  line 1 give=1  line 2 give=0  line 3 give=0  reply 1  reply 2  reply 3  | left 0
  line 4 give=1  reply 4  | left 0
counting, one line per take
  line 1 give=1  line 2 give=1  line 3 give=1  reply 1  reply 2  reply 3  | left 0
  line 4 give=1  reply 4  | left 0
```

첫 번째가 콘솔의 증상 그대로입니다. 1번에 답한 뒤 count는 0인데 버퍼에는 두 줄이 있습니다. 태스크는 버퍼가 아니라 count를 보고 기다리므로 그대로 잠듭니다. 4번이 와서 깨면 가장 오래된 2번에 답하고 다시 잠듭니다. 밀린 두 줄은 스스로 줄지 않습니다.

두 줄이 밀리는 것은 세 줄이 모두 온 뒤에야 태스크가 실행됐기 때문입니다. 1번에 답하는 동안 2번과 3번이 왔다면 신호 하나는 count에 남아 한 줄만 밀립니다. 한 줄 올 때마다 태스크가 다시 잠들 틈이 있으면 전혀 밀리지 않습니다. 그래서 이 문제는 CPU가 바쁘고 명령이 몰릴 때만 나타납니다.

![명령 세 줄이 도착한 뒤 버퍼와 count의 변화. take 한 번에 한 줄씩 처리하면 두 줄이 버퍼에 남은 채 count가 0이 되어 대기하고, 4번 줄이 와도 두 줄이 남음. 버퍼가 빌 때까지 처리하면 매번 버퍼가 비고 count가 0이 됨](/images/blog/rtos/diagrams/part1-07-lines-left-behind.svg)

### 고치는 방법 두 가지

**깨어나면 버퍼가 빌 때까지 처리합니다.** 신호를 "한 줄이 왔다"가 아니라 "버퍼를 보라"로 읽는 방법이고, binary semaphore로 충분합니다. 실제 태스크는 이런 모양입니다. `ring_get()`은 한 줄을 꺼내고, 비어 있으면 `false`를 돌려주는 애플리케이션 함수입니다.

```c
void console_task(void *arg) {
    (void)arg;
    line_t line;
    for (;;) {
        if (xSemaphoreTake(lines, portMAX_DELAY) != pdTRUE) continue;
        while (ring_get(&line)) reply(&line);    /* until the ring is empty */
    }
}
```

조건은 두 가지입니다.

- 데이터를 먼저 넣고 give합니다. 알리는 쪽이 태스크이거나 코어가 둘 이상이면, 거꾸로 했을 때 그 사이에 깨어난 태스크가 빈 버퍼를 보고 다시 잠들고, 뒤늦게 들어간 데이터에는 신호가 없습니다. 코어가 하나이고 인터럽트가 알릴 때는 인터럽트가 끝나야 태스크가 실행되므로 이런 틈이 없습니다. 그래도 순서를 지켜 두면 코드를 옮겨도 안전합니다.
- 깨어났는데 버퍼가 비어 있어도 괜찮아야 합니다. 처리하는 도중에 온 줄은 그 자리에서 함께 처리되고, 그 줄의 신호는 count에 남아 태스크를 한 번 더 깨웁니다.

**counting semaphore로 줄 수를 셉니다.** count가 버퍼에 든 줄 수와 같아지므로 take 한 번에 한 줄씩 꺼내면 됩니다. 최댓값은 버퍼의 칸 수 이상이어야 합니다. 작으면 binary와 똑같이 신호를 잃습니다. 버퍼가 가득 차서 줄을 버렸다면 give도 하지 않아야 두 숫자가 어긋나지 않습니다.

둘 다 버퍼와 신호를 따로 관리하고, 인터럽트와 태스크가 함께 만지는 버퍼의 위치 값도 직접 보호해야 합니다. FreeRTOS의 큐는 항목을 넣는 일과 기다리는 태스크를 깨우는 일을 한 함수에서 하므로 어긋날 일이 없습니다. 새로 만드는 코드라면 [1-09의 큐](/blog/embedded/rtos/practical-internals/part1-09-queues)부터 검토합니다.

## 기다리기 전에 온 신호는 남습니다

반대로 걱정하지 않아도 되는 경우도 있습니다. 태스크가 `ready`를 확인하고 막 기다리려는 순간에 인터럽트가 끼어들면 어떻게 될까요?

```c
if (!ready) {
    /* the interrupt runs here: ready = 1, then give */
    xSemaphoreTake(sem, portMAX_DELAY);     /* count is already 1: returns at once */
}
```

give가 먼저 왔지만 count가 1로 남아 있으므로 take는 기다리지 않고 지나갑니다. 모든 신호가 이렇지는 않습니다. POSIX의 [`pthread_cond_signal()`](https://pubs.opengroup.org/onlinepubs/9799919799/functions/pthread_cond_signal.html)은 기다리는 스레드가 없으면 아무 일도 하지 않습니다. 같은 자리에서 불렀다면 그 신호는 사라집니다.

count를 확인하고 잠드는 과정을 직접 만들 때도 같은 틈이 생깁니다. count가 0인 것을 보고 임계 구역을 나온 뒤 따로 잠들면, 그 사이의 give를 놓칩니다. FreeRTOS는 이 틈을 막아 두었고, 방법은 [3-02](/blog/embedded/rtos/practical-internals/part3-02-semaphore-impl)에서 줄 단위로 따라갑니다.

## FreeRTOS 안에서는 빈 큐입니다

FreeRTOS V11.2.0에는 semaphore 구조체가 따로 없습니다. **항목 크기가 0인 큐**를 만들고, 큐에 든 항목 수(`uxMessagesWaiting`)를 count로 씁니다. 큐의 길이가 count의 최댓값입니다. 기다리는 태스크는 큐의 대기 목록 `xTasksWaitingToReceive`에 우선순위 순서로 들어갑니다. 여기서 두 가지가 나옵니다.

- **여러 태스크가 기다리면 우선순위가 높은 쪽이 먼저 깨어납니다.** 먼저 기다린 순서는 우선순위가 같을 때만 따집니다.
- **깨어난 것과 얻은 것은 다릅니다.** give는 대기자를 실행 가능한 상태로 옮길 뿐입니다. take 안에서 깨어난 태스크는 [count를 다시 확인합니다](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/queue.c#L1682-L1698). 그 사이 다른 태스크가 가져갔다면 다시 기다립니다. `xSemaphoreTake()`가 `pdTRUE`를 돌려줬을 때만 얻은 것입니다.

## count로 할 수 있는 다른 일

count가 무엇을 세는지에 따라 처음 값과 최댓값이 정해집니다.

| 세는 것 | 처음 값 | 최댓값 | take | give |
| --- | --- | --- | --- | --- |
| 아직 처리하지 않은 일이 있는가 | 0 | 1 | 신호를 기다림 | 알림 |
| 아직 처리하지 않은 일의 수 | 0 | 밀릴 수 있는 최대 수 | 하나 처리 | 하나 발생 |
| 남은 자원의 수 | N | N | 하나 빌림 | 반납 |
| 남은 요청 허용량 | 한 번에 허용할 수 | 처음 값과 같게 | 요청 하나 | 일정 시간마다 보충 |

세 번째 줄은 버퍼 다섯 개를 여러 태스크가 나눠 쓰는 경우입니다. 다섯이 모두 나가 있으면 여섯 번째 태스크는 누가 반납할 때까지 기다립니다. semaphore는 몇 개가 남았는지만 알고 **어느 것이 비었는지는 모릅니다.** 빈 버퍼를 고르는 목록은 따로 보호해야 하고, 반납할 때는 버퍼를 목록에 돌려놓은 뒤 give합니다. DMA 채널로 만든 예는 [Recipe 6-04](/blog/embedded/modern-recipes/part6-04-semaphore-usage)에 있습니다.

마지막 줄은 요청 속도를 제한하는 token bucket입니다. 소프트웨어 타이머가 100 ms마다 하나씩 채웁니다.

```c
SemaphoreHandle_t tokens;                /* xSemaphoreCreateCounting(10, 10) */

void refill(TimerHandle_t t) {           /* auto-reload timer, 100 ms */
    (void)t;
    xSemaphoreGive(tokens);              /* already 10: this token is dropped */
}
void handle_request(void) {
    if (xSemaphoreTake(tokens, portMAX_DELAY) == pdTRUE) do_request();
}
```

여기서는 최댓값에서 give가 실패하는 것이 필요한 동작입니다. 쉬는 동안 쌓이는 허용량이 10개를 넘지 않습니다. 긴 시간의 평균은 초당 10개이지만 모든 1초가 10개 이하는 아닙니다. 10개가 쌓인 상태에서 시작하면 첫 1초에는 새로 채운 10개까지 20개가 나갈 수 있습니다.

## 데이터를 보호하는 데는 쓰지 않습니다

binary semaphore를 1로 만들어 두고 take와 give로 감싸면 잠금처럼 보입니다. 하지만 semaphore에는 **소유자가 없습니다.** 누가 take했는지 기록하지 않으므로 문제가 둘 생깁니다.

- **아무나 give할 수 있습니다.** 태스크 A가 take한 동안 다른 코드가 실수로 give하면 count가 다시 1이 됩니다. 태스크 B의 take가 성공해 둘이 함께 들어갑니다. mutex는 `configASSERT()`를 정의해 두었다면 소유자가 아닌 태스크가 give할 때 멈춥니다([`tasks.c` L6755](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L6755)).
- **우선순위를 물려줄 상대를 모릅니다.** 낮은 우선순위 태스크가 take한 채 중간 우선순위 태스크에 밀리면, 기다리는 높은 우선순위 태스크도 함께 밀립니다. 이것을 우선순위 역전(priority inversion)이라고 합니다. mutex는 기다리는 쪽의 우선순위를 소유자에게 물려주어 이 시간을 줄입니다. 커널은 [mutex일 때만 소유자를 기록하고](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/queue.c#L1702-L1706) [mutex를 기다릴 때만 `xTaskPriorityInherit()`를 부릅니다](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/queue.c#L1787-L1791).

공유 데이터는 mutex로 지키고, 알릴 때 semaphore를 씁니다. 둘의 비교표는 [1-08](/blog/embedded/rtos/practical-internals/part1-08-mutex)에, 밀리는 시간이 얼마나 길어지는지는 [3-04](/blog/embedded/rtos/practical-internals/part3-04-priority-inversion)에 있습니다.

## 자주 하는 실수

> ⚠️ give의 반환값을 버림

binary로 알릴 때는 `pdFALSE`가 "이미 알렸다"는 뜻이라 무시해도 됩니다. counting으로 개수를 셀 때는 한 번을 잃었다는 뜻이므로 실패 횟수를 세어 둡니다. 이 숫자가 오르면 최댓값이 작거나 태스크가 제때 처리하지 못하는 것입니다.

> ⚠️ binary semaphore가 1로 시작한다고 생각함

`xSemaphoreCreateBinary()`는 0으로 시작합니다. 예전 매크로 `vSemaphoreCreateBinary()`는 첫 take가 바로 통과하는 상태로 만들었습니다([`semphr.h` L128-L134](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/semphr.h#L128-L134)). 옛 코드를 옮긴 뒤 첫 take에서 멈춘다면 이 차이를 봅니다. 1에서 시작해야 하면 만든 직후 한 번 give합니다.

> ⚠️ 인터럽트에서 `FromISR`이 없는 함수를 부름

인터럽트에서는 `xSemaphoreGiveFromISR()`을 씁니다. take에도 `xSemaphoreTakeFromISR()`이 있지만 timeout이 없어 바로 성공하거나 실패하고, mutex에는 쓸 수 없습니다.

> ⚠️ 정적으로 만든 semaphore의 메모리가 먼저 사라짐

`xSemaphoreCreateBinaryStatic(&buf)`는 힙 대신 `StaticSemaphore_t buf`를 씁니다. `buf`가 함수의 지역 변수이면 함수가 끝난 뒤 semaphore가 덮어써집니다. 전역이나 `static` 변수로 둡니다. `vSemaphoreDelete()`는 이 메모리를 해제하지 않습니다.

## 정리

처음의 콘솔로 돌아가면, 신호 두 번은 태스크가 실행되기 전에 와서 사라졌습니다. count가 이미 1이었기 때문입니다. 사라진 신호보다 큰 문제는 태스크가 신호 한 번을 명령 한 줄로 센 것이었습니다. 비슷한 증상을 만나면 다음 순서로 고릅니다.

| 신호가 사라져도 할 일을 알 수 있는가 | 고를 것 |
| --- | --- |
| 데이터가 버퍼에 남아 있음 | binary semaphore. 깨어나면 빌 때까지 처리 |
| count가 유일한 기록임 (예: 버튼을 누른 횟수) | counting semaphore. give 실패를 셈 |
| 위의 두 경우인데 받는 태스크가 하나로 정해져 있음 | semaphore 대신 태스크 notification도 됨. 따로 만들 객체가 없음([Recipe 6-04](/blog/embedded/modern-recipes/part6-04-semaphore-usage)) |
| 신호마다 데이터를 함께 넘겨야 함 | [큐](/blog/embedded/rtos/practical-internals/part1-09-queues) |
| 알림이 아니라 공유 데이터를 지키려는 것 | [mutex](/blog/embedded/rtos/practical-internals/part1-08-mutex) |

"마지막 일이 다음 일이 올 때에야 처리된다"는 증상이 보이면 버퍼에 남은 개수와 count를 나란히 찍어 봅니다. 버퍼에는 있는데 count가 0이고 태스크가 자고 있으면 이 글의 문제입니다.

다음 편에서는 **mutex**를 다룹니다. 소유자를 기록하면 무엇이 달라지는지, 우선순위를 어떻게 물려주는지 봅니다.

## 관련 항목

- [1-06: 동기화 기초](/blog/embedded/rtos/practical-internals/part1-06-sync-basics) — 공유 데이터를 지키는 도구. 이 글의 전제입니다
- [1-08: Mutex 개념](/blog/embedded/rtos/practical-internals/part1-08-mutex) — 다음 편. 소유자와 우선순위 상속
- [3-02: Semaphore 내부 구현](/blog/embedded/rtos/practical-internals/part3-02-semaphore-impl) — 확인하고 잠드는 사이의 틈을 커널이 막는 방법
- [Recipe 6-04: Semaphore 선택](/blog/embedded/modern-recipes/part6-04-semaphore-usage) — 태스크 notification까지 넣은 선택 기준과 보드 코드
