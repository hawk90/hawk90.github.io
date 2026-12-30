---
title: "큐와 메시지 패싱 — Producer-Consumer·Ring Buffer·전달 의미"
slug: "embedded/rtos/practical-internals/part1-09-queues"
date: 2026-05-04T09:09:00
description: "센서 값을 큐로 보냈는데 번호가 빠지거나 같은 값이 여러 번 옵니다. 받은 번호의 모양으로 원인을 가르고, 큐에 값을 넣을지 포인터를 넣을지, 가득 찼을 때 버릴지 기다릴지, 길이를 몇으로 할지 정합니다."
series: "Practical RTOS Internals"
seriesOrder: 9
tags: [queue, message-passing, producer-consumer, ring-buffer]
draft: false
topics: ["embedded", "embedded/rtos"]
---

## 한 줄 요약

> **큐는 복사해서 넣고, 넣은 순서대로 꺼내 줍니다. 가득 찼을 때 무엇을 잃을지는 정해 주지 않습니다.** 새 값을 버릴지, 옛 값을 버릴지, 보내는 쪽이 늦어질지는 코드가 고릅니다. 메시지에 번호와 시각을 넣어 두면 지금 무엇을 잃고 있는지 바로 보입니다.

## 어떤 문제를 푸는가

센서 task가 10 ms마다 값을 재고, 업로드 task가 그 값을 서버로 보냅니다. 재는 쪽(producer)과 보내는 쪽(consumer)의 속도가 다르므로 사이에 값을 둘 곳이 필요합니다. 그런데 서버의 그래프가 이상합니다. 어떤 구간은 값이 비어 있고, 어떤 구간은 **똑같은 값이 여러 번** 찍혔습니다. 센서 코드도 네트워크 코드도 따로 시험하면 멀쩡합니다.

두 task가 값을 넘기는 방법은 여러 가지이고, 방법마다 잃는 것이 다릅니다. 이 글은 여섯 가지를 같은 조건에서 돌려 **받은 번호의 모양으로 원인을 찾습니다.** 그다음 큐에 값을 넣을지 포인터를 넣을지, 가득 차면 어떻게 할지, 길이를 몇으로 할지 정합니다.

큐가 안에서 포인터와 대기 목록을 어떻게 움직이는지는 [3-07](/blog/embedded/rtos/practical-internals/part3-07-queue-impl)에서, 경계 없이 흐르는 바이트를 넘기는 방법은 [3-11](/blog/embedded/rtos/practical-internals/part3-11-stream-message-buffer)에서 다룹니다.

## 여섯 가지로 넘겨 봅니다

센서 task가 10 ms마다 번호를 하나씩 올려 1부터 12까지 만듭니다. 네트워크가 느려서 업로드 task는 하나를 보내는 데 35 ms가 걸립니다. 센서 task의 우선순위가 더 높고, 큐의 길이는 4입니다. `latest`만 1입니다. 메시지에는 번호와 잰 시각을 넣습니다.

```c
typedef struct { uint32_t seq; TickType_t taken; } Sample_t;
```

| 이름 | 넘기는 방법 |
|---|---|
| `flag` | mutex로 지키는 전역 변수 하나와 "새 값 있음" 표시 |
| `latest` | 길이 1인 큐에 덮어씀 |
| `pointer` | 전역 버퍼 하나에 쓰고 그 **주소**를 큐에 넣음 |
| `drop` | 값을 큐에 넣고, 가득 찼으면 새 값을 버림 |
| `oldest` | 값을 큐에 넣고, 가득 찼으면 가장 오래된 값을 버림 |
| `wait` | 값을 큐에 넣고, 가득 찼으면 자리가 날 때까지 기다림 |

PC에서 FreeRTOS의 POSIX 포트로 돌린 결과입니다. 첫 줄이 업로드 task가 받은 번호입니다. `dropped`는 버린 수이고 괄호 안의 `first`는 처음 버린 번호입니다. `sample gap`은 센서를 잰 간격의 최댓값이고, `age`는 재고 나서 업로드 task가 받을 때까지 걸린 시간의 최댓값입니다.

```text
flag     1 4 8 11 12
         dropped 0 (first 0), sample gap up to 10 ms, age up to 31 ms
latest   1 4 8 11 12
         dropped 0 (first 0), sample gap up to 10 ms, age up to 30 ms
pointer  1 4 8 11 12 12 12 12
         dropped 4 (first 7), sample gap up to 10 ms, age up to 135 ms
drop     1 2 3 4 5 6 9 12
         dropped 4 (first 7), sample gap up to 10 ms, age up to 135 ms
oldest   1 2 5 8 9 10 11 12
         dropped 4 (first 3), sample gap up to 10 ms, age up to 135 ms
wait     1 2 3 4 5 6 7 8 9 10 11 12
         dropped 0 (first 0), sample gap up to 35 ms, age up to 176 ms
```

![보낸 번호 1부터 12 가운데 업로드 task가 받은 것. flag와 latest와 pointer는 1, 4, 8, 11, 12를 받고 pointer는 12를 세 번 더 받음. drop은 1부터 6과 9, 12. oldest는 1, 2, 5와 8부터 12. wait는 전부](/images/blog/rtos/diagrams/part1-09-received-numbers.svg)

받는 쪽이 3.5배 느리니 **모두 제때 받는 방법은 없습니다.** 방법에 따라 손해가 다른 곳에 나타날 뿐입니다.

- **`flag`와 `latest`** 는 중간 값을 잃지만 받는 값이 늘 최근 것입니다. 둘의 결과는 같습니다. 그런데 `flag`는 기다릴 대상이 없어 업로드 task가 1 ms마다 깨어나 표시를 확인하고, `latest`는 값이 올 때까지 잡니다. `dropped`가 0인 것은 잃지 않아서가 아닙니다. 덮어쓰기는 실패하는 일이 없어 **세어지지 않을** 뿐입니다.
- **`drop`과 `oldest`** 는 네 개를 잃고, 몇 개를 잃었는지 압니다. `drop`은 앞쪽을, `oldest`는 뒤쪽을 더 남깁니다.
- **`wait`** 는 하나도 잃지 않은 대신 센서 task가 멈췄습니다. 10 ms마다 재야 할 센서를 35 ms 만에 잰 적이 있습니다. 값은 다 왔지만 재지 못한 순간이 생겼습니다.
- **`pointer`** 가 서버의 그래프입니다. 큐에는 여덟 개가 들어갔고 여덟 번 받았는데, 받은 내용은 다섯 가지뿐입니다.

## 큐는 넣은 것만 복사합니다

`pointer`의 코드는 이렇습니다. 값이 크면 복사가 아까우니 주소만 보내자는 생각에서 자주 나옵니다.

```c
static Sample_t reused;                /* one buffer for every message */
Sample_t *p = &reused;
reused = s;
if (xQueueSend(q, &p, 0) != pdPASS) dropped++;
```

`xQueueSend()`는 만들 때 정한 항목 크기만큼 바이트를 큐 안으로 복사합니다. 여기서 항목은 주소이므로 **주소만** 복사됩니다. 여덟 항목이 모두 같은 버퍼를 가리키고, 업로드 task가 주소를 꺼내 읽을 때는 그 버퍼에 가장 나중에 쓴 값이 있습니다. 센서가 계속 바쁘면 번호가 건너뛰고, 센서가 쉬면 마지막 값이 큐에 남은 수만큼 되풀이됩니다.

버퍼가 `static`이 아니라 함수의 지역 변수였다면 더 나쁩니다. 함수가 끝난 뒤 그 자리를 다른 함수가 쓰므로 엉뚱한 바이트가 옵니다. 구조체를 값으로 넣어도 **그 안에 든 포인터**가 가리키는 곳은 복사되지 않으므로 같은 일이 생깁니다.

고치는 방법은 둘입니다.

| 방법 | 알맞은 때 | 지킬 것 |
|---|---|---|
| 값을 넣음 | 항목이 작음 | 없음. 보낸 뒤 원래 변수를 바로 다시 써도 됨 |
| 주소를 넣되 메시지마다 버퍼를 따로 씀 | 항목이 큼 | 보내기에 성공하면 보낸 쪽은 손대지 않음. 받은 쪽이 다 쓰고 반납. 보내기에 실패하면 보낸 쪽이 반납 |

얼마부터 큰지는 복사하는 시간으로 정합니다. 커널은 복사하는 동안 인터럽트를 막고(Cortex-M3 포트라면 커널 API를 부르는 인터럽트만), 한 메시지는 넣을 때와 꺼낼 때 한 번씩 복사됩니다. [Recipe 6-06의 측정](/blog/embedded/modern-recipes/part6-06-queue-usage#item-크기와-비용)에서 256바이트 항목은 4바이트 항목의 약 10배가 걸렸습니다. QEMU에서 실행한 명령 수로 쟀고 `memcpy`도 한 바이트씩 복사하는 단순한 것이었으므로, 보드에서는 비율이 다릅니다. 수십 바이트까지는 값으로 시작하고, 수백 바이트라면 재 보고 정하는 편이 쉽습니다. 버퍼를 나눠 주고 돌려받는 코드도 6-06에 있고, 반납을 잊거나 두 번 했을 때 찾는 방법은 [4-05](/blog/embedded/rtos/practical-internals/part4-05-memory-pool)에 있습니다.

## 가득 찼을 때 무엇을 할까

`xQueueSend()`의 마지막 인자가 기다릴 시간입니다. 0이면 자리가 없을 때 바로 `errQUEUE_FULL`이 돌아오고, 메시지는 들어가지 않습니다. **반환값을 보지 않으면 아무 흔적 없이 사라집니다.** `portMAX_DELAY`이면 자리가 날 때까지 잡니다.

무엇을 고를지는 받는 쪽이 이 값을 어디에 쓰는지에 달려 있습니다.

| 값의 쓰임 | 고를 것 | 예 |
|---|---|---|
| 지금 상태만 알면 됨 | 길이 1과 `xQueueOverwrite()` | 화면에 띄울 온도, 제어 목표값 |
| 하나하나가 필요하고 보내는 쪽이 기다려도 됨 | 기다림 | 파일을 읽어 넘기는 task |
| 하나하나가 필요하지만 기다릴 수 없음 | 길이를 늘리고 버린 수를 셈 | 정해진 주기로 재는 센서, 인터럽트 |
| 잃더라도 최근 기록이 중요함 | 가장 오래된 것을 버림 | 고장 직전의 기록 |

셋째 줄에서 버린 수는 0이어야 정상입니다. 0이 아니면 다음 절의 계산이 틀렸거나 받는 쪽이 멈춘 것입니다.

가장 오래된 것을 버리는 함수는 FreeRTOS에 없습니다. 보내는 쪽이 하나 꺼내고 다시 넣습니다. 꺼내는 사이에 업로드 task나 다른 task가 끼어들 수 있으므로, 들어갈 때까지 되풀이합니다.

```c
while (xQueueSend(q, &s, 0) != pdPASS)
    if (xQueueReceive(q, &old, 0) == pdPASS) count_drop(old.seq);
```

### Mailbox

길이가 1인 큐를 최근 값 하나만 두는 곳으로 쓰는 방법을 mailbox라고 부릅니다. `xQueueOverwrite()`는 자리가 있는지 묻지 않고 덮어씁니다. 길이가 2 이상인 큐에 쓰면 `configASSERT`에 걸립니다([`queue.c` 955행](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/queue.c#L955)).

읽는 쪽은 두 가지입니다. `xQueueReceive()`로 꺼내면 같은 값을 두 번 처리하지 않습니다. `xQueuePeek()`로 보면 값이 남아 있어 여러 task가 같은 값을 볼 수 있습니다. 그 대신 새 값인지는 알 수 없으므로 번호나 시각을 함께 넣어 비교합니다. 센서가 멈춰도 `xQueuePeek()`는 마지막 값을 계속 돌려줍니다.

### 인터럽트에서 보낼 때

인터럽트는 기다릴 수 없으므로 이름에 `FromISR`이 붙은 함수를 씁니다. 기다릴 시간을 넣는 자리가 없고, 가득 차면 언제나 바로 실패합니다.

```c
BaseType_t woken = pdFALSE;
if (xQueueSendFromISR(q, &s, &woken) != pdPASS) dropped++;
portYIELD_FROM_ISR(woken);
```

기다리던 task가 깨어났고 그 task의 우선순위가 지금 끊긴 task보다 높으면 `woken`이 `pdTRUE`가 됩니다. 마지막 줄이 이것을 보고 인터럽트가 끝나자마자 그 task로 넘어갑니다. 이 함수들을 부를 수 있는 인터럽트의 우선순위는 정해져 있습니다([3-09](/blog/embedded/rtos/practical-internals/part3-09-isr-safe-api)). UART처럼 바이트마다 인터럽트가 오는 경우는 [1-05](/blog/embedded/rtos/practical-internals/part1-05-interrupts-rtos)에서 어디서 바이트를 잃는지 찾았습니다.

## 길이는 받는 쪽이 쉬는 가장 긴 시간으로 정합니다

네트워크가 평소에는 빨라서 하나를 3 ms에 보내고, 가끔 한 번 65 ms 동안 막힌다고 합시다. 평균으로는 받는 쪽이 훨씬 빠릅니다. 그래도 길이 4로는 모자랍니다. 세 번째 값에서 한 번만 막히게 하고 길이를 바꿔 돌렸습니다.

| 큐의 길이 | 4 | 5 | 6 | 7 |
|---|---:|---:|---:|---:|
| 버린 수 | 2 | 1 | 0 | 0 |

65 ms 동안 10 ms마다 하나씩 오면 최대 일곱 개가 옵니다. 이 실행에서는 값이 온 직후에 막히기 시작해서 여섯 개만 왔습니다. 막히는 때를 고를 수 없으므로 일곱으로 잡습니다.

$$\text{길이} \ge \left\lceil \frac{\text{받는 쪽이 다시 꺼내러 오기까지 가장 긴 시간}}{\text{값이 오는 가장 짧은 간격}} \right\rceil$$

위의 시간에는 네트워크가 막힌 시간만이 아니라, 그 값을 처리하는 시간과 더 급한 task에 밀린 시간도 넣습니다. 값이 묶음으로 온다면 간격이 0에 가까우므로 묶음의 크기를 따로 더합니다. 다음에 막히기 전에 밀린 것을 다 비울 수 있는지도 봅니다. 여기서는 하나를 처리하는 데 3 ms, 값이 오는 간격이 10 ms라 일곱 개가 밀려도 30 ms쯤이면 빕니다.

**평균에서 이미 느리다면 길이로는 풀리지 않습니다.** 처음 조건(하나에 35 ms)에서 길이를 40으로 열 배 늘리고 값을 100개 보냈습니다.

```text
         dropped 31 (first 57), sample gap up to 10 ms, age up to 1395 ms
```

57번째, 곧 0.56초에 버리기 시작했고 결국 31개를 잃었습니다. 게다가 큐에 줄을 서는 시간이 생겨, 업로드 task가 받은 값 가운데는 1.4초 전에 잰 것도 있습니다. 긴 큐는 고장을 늦게 드러내고 값을 낡게 만듭니다. 이럴 때는 받는 쪽을 빠르게 하거나, 여러 값을 한 번에 묶어 보내거나, 덜 잽니다.

## 큐 안에서는

큐는 같은 크기의 칸을 한 줄로 놓고, 끝까지 쓰면 처음으로 돌아가는 원형 버퍼(ring buffer)입니다. 그래서 값을 꺼내도 나머지를 앞으로 당기지 않습니다. 옆에는 대기 목록이 둘 있습니다. 가득 차서 기다리는 task의 목록(`xTasksWaitingToSend`)과 비어서 기다리는 task의 목록(`xTasksWaitingToReceive`)입니다. 넣기와 "기다리는 task 깨우기"를 한 함수가 하므로, 버퍼와 semaphore를 따로 관리할 때처럼 둘이 어긋나지 않습니다.

대기 목록은 먼저 온 순서가 아니라 우선순위 순서입니다. 받는 task를 여럿 둘 때 알아 두어야 할 점이고, 실제 필드 값을 찍어 보는 것은 [3-07](/blog/embedded/rtos/practical-internals/part3-07-queue-impl#기다리는-줄은-두-개입니다)에서 합니다.

메모리는 만들 때 한꺼번에 잡습니다. `길이 × 항목 크기`에 관리용 구조체가 더 붙습니다. 이 글의 `Sample_t`는 32비트 tick을 쓰는 MCU에서 8바이트이므로 길이 7이면 칸에 56바이트를 씁니다. heap을 쓰지 않으려면 `xQueueCreateStatic()`에 두 메모리를 직접 넘깁니다. 둘 다 큐를 쓰는 동안 살아 있어야 하므로 전역이나 `static`으로 둡니다.

## 받은 번호로 찾기

메시지에 번호와 시각을 넣고, 보내기에 실패한 수를 세어 둡니다. 셋을 함께 보면 어디를 고칠지 정해집니다.

| 받은 번호 | 버린 수 | 원인 | 고칠 것 |
|---|---|---|---|
| 빠짐 | 빠진 수와 같음 | 큐가 가득 참 | 받는 쪽의 최장 시간으로 길이를 다시 계산 |
| 빠짐 | 빠진 수보다 적음 | 다른 곳에서 잃음. 덮어쓰는 큐, 한 버퍼를 가리키는 여러 항목, 반환값을 안 보는 `xQueueSend()`, 큐 앞이나 뒤의 통신 | 큐에 무엇을 넣는지 보고, 보내는 곳마다 반환값을 확인 |
| 같은 번호가 되풀이됨 | 상관없음 | 여러 항목이 한 버퍼를 가리킴. 또는 `xQueuePeek()`로 같은 값을 다시 읽음 | 값을 넣거나 버퍼를 따로 씀. peek라면 번호를 비교 |
| 빠지지 않음, 잰 간격이 벌어짐 | 0 | 보내는 쪽이 자리를 기다림 | 기다리지 않고 버린 수를 셈. 또는 받는 쪽을 빠르게 |
| 빠지지 않음, 받을 때 이미 오래됨 | 0 | 큐에 쌓여 있음 | 받는 쪽의 평균 속도. 최근 값만 필요하면 길이 1 |
| 번호가 말이 안 되는 값 | 상관없음 | 만들 때의 항목 크기와 변수의 크기가 다름. 또는 이미 사라진 버퍼의 주소 | `sizeof`를 비교([3-07](/blog/embedded/rtos/practical-internals/part3-07-queue-impl#자주-하는-실수)), 버퍼의 수명 |

둘째 줄이 함정입니다. 서버까지 가는 길에는 큐 말고도 잃을 곳이 있습니다. 업로드 task가 **받은 직후의 번호**와 서버의 번호를 따로 비교해야 큐의 탓인지 네트워크의 탓인지 갈립니다. 같은 번호의 되풀이도 업로드 task가 재전송해서 생길 수 있으므로 이 비교를 먼저 합니다.

## 정리

- 처음의 장비는 버퍼 하나의 주소를 큐에 여러 번 넣었습니다. `Sample_t`를 값으로 넣으면 같은 값의 되풀이가 사라집니다. 그래도 받는 쪽이 느린 동안은 값이 빠지므로 가득 찼을 때 할 일을 따로 정합니다.
- 길이는 평균이 아니라 받는 쪽이 가장 오래 못 오는 시간으로 계산합니다. 평균에서 느리면 길이를 늘려도 버리는 때가 늦춰질 뿐입니다.
- 버린 수를 세지 않는 큐는 잃고 있어도 정상으로 보입니다.

다음 편 [1-10](/blog/embedded/rtos/practical-internals/part1-10-realtime-analysis)에서는 여기서 "가장 긴 시간"이라고 부른 값을 task마다 계산하는 방법을 봅니다.

## 직접 돌려 보기

새 폴더에 `queue-loss.c`와 [1-06의 `build.sh`와 커널 소스](/blog/embedded/rtos/practical-internals/part1-06-sync-basics#직접-돌려-보기), [3-07의 `FreeRTOSConfig.h`](/blog/embedded/rtos/practical-internals/part3-07-queue-impl#직접-돌려-보기)를 둡니다. 첫 명령이 여섯 가지 비교, 둘째가 길이를 바꾼 표, 셋째가 길이 40입니다.

```bash
sh build.sh -DINCLUDE_xTaskDelayUntil=1 queue-loss.c -o queue-loss
for how in flag latest pointer drop oldest wait; do ./queue-loss $how; done

for len in 4 5 6 7; do
  sh build.sh -DINCLUDE_xTaskDelayUntil=1 -DLEN=$len -DSEND_TIME=3 -DSTALL=65 queue-loss.c -o queue-loss
  ./queue-loss drop
done

sh build.sh -DINCLUDE_xTaskDelayUntil=1 -DLEN=40 -DSAMPLES=100 queue-loss.c -o queue-loss
./queue-loss drop
```

<details>
<summary>queue-loss.c 전체</summary>

```c title="queue-loss.c"
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "FreeRTOS.h"
#include "task.h"
#include "queue.h"
#include "semphr.h"

#ifndef LEN
#define LEN 4                              /* queue length */
#endif
#ifndef SAMPLES
#define SAMPLES 12
#endif
#ifndef SEND_TIME
#define SEND_TIME 35                       /* ms to upload one sample */
#endif
#ifndef STALL
#define STALL SEND_TIME                    /* ms for the third upload only */
#endif
#define PERIOD 10                          /* ms between samples; 1 tick = 1 ms */

typedef struct { uint32_t seq; TickType_t taken; } Sample_t;

static const char *how;                    /* which way to hand a sample over */
static QueueHandle_t q;
static SemaphoreHandle_t lock;             /* these three: "flag" only */
static Sample_t shared;
static bool ready;

static unsigned dropped, got, first_drop;  /* for the report */
static TickType_t taken_at[SAMPLES + 1];
static struct { uint32_t seq; TickType_t age; } received[SAMPLES + LEN + 1];

static bool is(const char *name) { return strcmp(how, name) == 0; }

static void count_drop(uint32_t seq) { if (dropped++ == 0) first_drop = seq; }

static void hand_over(Sample_t s)
{
    static Sample_t reused;                /* "pointer": one buffer for every message */
    Sample_t *p = &reused, old;

    if (is("flag")) {
        xSemaphoreTake(lock, portMAX_DELAY);
        shared = s;
        ready = true;
        xSemaphoreGive(lock);
    } else if (is("drop")) {
        if (xQueueSend(q, &s, 0) != pdPASS) count_drop(s.seq);
    } else if (is("oldest")) {
        while (xQueueSend(q, &s, 0) != pdPASS)
            if (xQueueReceive(q, &old, 0) == pdPASS) count_drop(old.seq);
    } else if (is("wait")) {
        xQueueSend(q, &s, portMAX_DELAY);
    } else if (is("latest")) {
        xQueueOverwrite(q, &s);
    } else {
        reused = s;
        if (xQueueSend(q, &p, 0) != pdPASS) count_drop(s.seq);
    }
}

static Sample_t take(void)
{
    Sample_t s = { 0 }, *p;
    if (is("flag")) {
        for (bool ok = false; !ok; ) {
            xSemaphoreTake(lock, portMAX_DELAY);
            if (ready) { s = shared; ready = false; ok = true; }
            xSemaphoreGive(lock);
            if (!ok) vTaskDelay(1);        /* nothing to wait on, so keep asking */
        }
    } else if (is("pointer")) {
        xQueueReceive(q, &p, portMAX_DELAY);
        s = *p;
    } else {
        xQueueReceive(q, &s, portMAX_DELAY);
    }
    return s;
}

static void sensor(void *arg)              /* priority 3 */
{
    TickType_t next = xTaskGetTickCount();
    (void)arg;
    for (uint32_t seq = 1; seq <= SAMPLES; seq++) {
        Sample_t s = { seq, xTaskGetTickCount() };
        taken_at[seq] = s.taken;
        hand_over(s);
        vTaskDelayUntil(&next, PERIOD);
    }
    vTaskSuspend(NULL);
}

static void uplink(void *arg)              /* priority 2 */
{
    (void)arg;
    for (;;) {
        Sample_t s = take();
        received[got].seq = s.seq;
        received[got++].age = xTaskGetTickCount() - s.taken;
        vTaskDelay(got == 3 ? STALL : SEND_TIME);
    }
}

static void report(void *arg)              /* priority 4: print once, then leave */
{
    TickType_t gap = 0, age = 0;
    (void)arg;
    vTaskDelay(SAMPLES * (PERIOD + SEND_TIME) + STALL + 100);
    taskENTER_CRITICAL();                  /* no other task runs from here on */
    for (int i = 2; i <= SAMPLES; i++)
        if (taken_at[i] - taken_at[i - 1] > gap) gap = taken_at[i] - taken_at[i - 1];
    printf("%-8s", how);
    for (unsigned i = 0; i < got; i++) {
        if (SAMPLES <= 12) printf(" %u", (unsigned)received[i].seq);
        if (received[i].age > age) age = received[i].age;
    }
    printf("\n         dropped %u (first %u), sample gap up to %u ms, age up to %u ms\n",
           dropped, first_drop, (unsigned)gap, (unsigned)age);
    fflush(stdout);
    _Exit(0);
}

int main(int argc, char **argv)
{
    how = argc > 1 ? argv[1] : "drop";
    q = xQueueCreate(is("latest") ? 1 : LEN, is("pointer") ? sizeof(Sample_t *) : sizeof(Sample_t));
    lock = xSemaphoreCreateMutex();
    configASSERT(q != NULL && lock != NULL);
    BaseType_t ok = xTaskCreate(sensor, "sensor", 1024, NULL, 3, NULL);
    ok &= xTaskCreate(uplink, "uplink", 1024, NULL, 2, NULL);
    ok &= xTaskCreate(report, "report", 1024, NULL, 4, NULL);
    configASSERT(ok == pdPASS);
    vTaskStartScheduler();
    return 1;
}
```

</details>

macOS 27.2.1, Apple clang 21.0.0과 FreeRTOS V11.2.0에서 돌렸습니다. PC가 바쁘면 `sample gap`과 `age`가 1~2 ms 달라지지만 받은 번호는 같습니다. tick으로 시간을 흉내 낸 실험이므로 복사에 드는 시간이나 인터럽트의 지연은 알 수 없습니다. 보드에서 돌리지는 않았습니다.

## 근거 자료

- FreeRTOS V11.2.0 [`queue.h`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/queue.h): 값을 복사한다는 약속, `xQueueOverwrite()`와 `xQueuePeek()`, `FromISR` 함수
- FreeRTOS V11.2.0 [`queue.c`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/queue.c): 원형 버퍼와 두 대기 목록, 복사하는 구간

## 관련 항목

- [1-07: Semaphore 개념](/blog/embedded/rtos/practical-internals/part1-07-semaphore) — 데이터 없이 "일어났다"만 알릴 때
- [1-08: Mutex 개념](/blog/embedded/rtos/practical-internals/part1-08-mutex) — 값을 넘기지 않고 함께 쓸 때
- [3-07: Queue 내부 구현](/blog/embedded/rtos/practical-internals/part3-07-queue-impl) — 멈춘 큐를 디버거로 읽기
- [3-11: Stream Buffer와 Message Buffer](/blog/embedded/rtos/practical-internals/part3-11-stream-message-buffer) — 길이가 매번 다른 데이터
- [Recipe 6-06: FreeRTOS Queue 활용](/blog/embedded/modern-recipes/part6-06-queue-usage) — 포인터를 넣을 때의 버퍼 풀 전체 코드
