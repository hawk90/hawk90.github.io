---
title: "Queue 내부 구현 추적 — Ring Buffer·2 Wait Lists·Atomic Send/Receive"
slug: "embedded/rtos/practical-internals/part3-07-queue-impl"
date: 2026-05-06T09:28:00
description: "멈춘 장비를 디버거로 세우고 FreeRTOS 큐 구조체를 펼쳤을 때, 누가 누구를 기다리는지와 다음에 나올 메시지가 어느 칸에 있는지 읽는 방법을 실제 커널의 필드 값을 찍어 가며 설명합니다."
series: "Practical RTOS Internals"
seriesOrder: 28
tags: [queue, ring-buffer, wait-list, atomic]
draft: false
topics: ["embedded", "embedded/rtos"]
---

## 한 줄 요약

> **멈춘 큐는 항목 수, 두 대기 목록의 길이, lock 값으로 읽습니다.** 항목이 가득 찼고 보내려는 태스크가 줄을 서 있으면 받는 쪽을, 비었고 받으려는 태스크가 서 있으면 보내는 쪽을 봅니다. 다음에 나올 항목은 `pcReadFrom`이 가리키는 칸이 아니라 **그 다음 칸**에 있습니다.

## 어떤 문제를 푸는가

장비가 멈췄습니다. 디버거를 붙여 세워 보니 태스크 `S`가 `xQueueSend()` 안에서 자고 있습니다. 큐 핸들을 펼치면 이런 값이 나옵니다. 아래는 글 끝의 프로그램을 PC에서 디버거 LLDB로 세워 얻은 출력에서 필요한 값만 추린 것입니다.

```text
(lldb) p *q
  pcHead = 0x00000001005d10a0
  pcWriteTo = 0x00000001005d10a0
      pcTail = 0x00000001005d10ac
      pcReadFrom = 0x00000001005d10a8
  xTasksWaitingToSend     uxNumberOfItems = 1
  xTasksWaitingToReceive  uxNumberOfItems = 0
  uxMessagesWaiting = 3
  uxLength = 3
  uxItemSize = 4
  cRxLock = '\xff'
  cTxLock = '\xff'
(lldb) p *(int(*)[3])q->pcHead
(int[3])  ([0] = 9, [1] = 2, [2] = 3)
```

이 화면으로 두 가지에 답해 봅시다. **누가 누구를 기다리는가**, 그리고 **다음에 꺼낼 값은 9, 2, 3 가운데 무엇인가**입니다. `pcReadFrom`은 `pcHead`에서 8바이트 뒤, 곧 3이 든 칸을 가리킵니다. 그러나 다음에 나오는 값은 3이 아닙니다.

[1-09](/blog/embedded/rtos/practical-internals/part1-09-queues)에서 큐를 언제 쓰는지 봤습니다. 이 글은 큐 구조체 `Queue_t`의 필드들이 send와 receive 때 어떻게 움직이는지 따라갑니다. 커널은 FreeRTOS V11.2.0이고, 줄 번호는 따로 적지 않으면 그 버전의 [`queue.c`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/queue.c)입니다.

## 큐의 상태를 찍어 봅니다

`Queue_t`는 `queue.c` 안에만 정의되어 있습니다. 그래서 `queue.c`를 통째로 `#include`한 작은 프로그램으로 필드를 찍었습니다. `int` 세 개가 들어가는 큐이고, 커널 코드는 고치지 않았습니다. 다음 함수가 한 단계마다 한 줄을 찍습니다.

```c
static void view(const char *step) {
    int *slot = (int *)q->pcHead;      /* this queue holds three ints */
    printf("%-22s [%2d %2d %2d]  n=%d  write=%d read=%d  send=%d recv=%d  tx=%d\n",
           step, slot[0], slot[1], slot[2], (int)q->uxMessagesWaiting,
           (int)((int *)q->pcWriteTo - slot), (int)((int *)q->u.xQueue.pcReadFrom - slot),
           (int)q->xTasksWaitingToSend.uxNumberOfItems,
           (int)q->xTasksWaitingToReceive.uxNumberOfItems, q->cTxLock);
}
```

| 출력 | 필드 | 뜻 |
| --- | --- | --- |
| `[ ]` | `pcHead`부터 `pcTail` 앞까지 | 세 칸에 든 값 |
| `n` | `uxMessagesWaiting` | 들어 있는 항목 수 |
| `write` | `pcWriteTo` | 다음에 쓸 칸 |
| `read` | `u.xQueue.pcReadFrom` | 다음에 읽을 칸의 **바로 앞** 칸. receive 직후라면 마지막으로 읽은 칸 |
| `send` | `xTasksWaitingToSend` | 자리가 나기를 기다리는 태스크 수 |
| `recv` | `xTasksWaitingToReceive` | 항목이 오기를 기다리는 태스크 수 |
| `tx` | `cTxLock` | 큐가 lock된 동안 인터럽트가 넣은 횟수. 풀려 있으면 -1 |

전체 프로그램과 빌드 명령은 [글 끝](#직접-돌려-보기)에 있습니다. PC에서 POSIX 포트로 돌린 결과이고, 시간을 재는 실험이 아니므로 순서와 값만 봅니다.

## 다음에 나올 항목은 어디에 있나

큐를 만들어 1, 2, 3을 보내고, 하나를 받은 뒤, 9를 맨 앞에 보냈습니다.

```text
create                 [ 0  0  0]  n=0  write=0 read=2  send=0 recv=0  tx=-1
send 1 2 3             [ 1  2  3]  n=3  write=0 read=2  send=0 recv=0  tx=-1
receive -> 1           [ 1  2  3]  n=2  write=0 read=0  send=0 recv=0  tx=-1
send 9 to front        [ 9  2  3]  n=3  write=0 read=2  send=0 recv=0  tx=-1
```

![세 칸짜리 큐에서 read와 write 위치의 변화. 만든 직후 read는 마지막 칸, write는 첫 칸. 1, 2, 3을 보내면 write가 한 바퀴 돌아 첫 칸으로 옴. 1을 받으면 read가 첫 칸으로 가고 다음 항목은 둘째 칸의 2. 9를 맨 앞에 보내면 첫 칸에 쓰고 read는 마지막 칸으로 물러남](/images/blog/rtos/diagrams/part3-07-ring-pointers.svg)

그림에서 주황색이 다음에 나올 항목이고, 언제나 `read`의 다음 칸입니다. 새 큐의 `read`가 마지막 칸에서 시작하는 것도(323행) 다음 칸인 0번부터 읽게 하려는 것입니다.

receive는 `read`를 먼저 한 칸 옮기고 그 자리에서 복사합니다. **꺼낸 값은 지우지 않습니다.** 세 번째 줄에서 1을 받은 뒤에도 0번 칸에는 1이 그대로 있습니다. 메모리를 직접 볼 때 값이 보인다고 항목이 있는 것은 아니며, 몇 개가 유효한지는 `n`이 정합니다.

처음 화면의 답도 나왔습니다. `pcReadFrom`이 2번 칸이므로 다음은 한 바퀴 돌아 0번 칸, 곧 9입니다. 디버거에서는 이렇게 셉니다.

1. `(pcReadFrom - pcHead) / uxItemSize`로 `read`의 칸 번호를 구합니다.
2. 1을 더하고, `uxLength`와 같으면 0으로 돌립니다. 여기가 다음 항목입니다.
3. 거기서부터 `uxMessagesWaiting`개가 나올 순서대로 놓여 있습니다.

### 맨 앞에 끼워 넣기

`xQueueSend()`, `xQueueSendToFront()`, `xQueueOverwrite()`는 모두 `xQueueGenericSend()`를 부르는 매크로이고, 복사할 위치만 다릅니다. 실제 복사는 `prvCopyDataToQueue()`(2393행)와 `prvCopyDataFromQueue()`(2476행)가 합니다.

| 함수 | 복사하는 칸 | 포인터의 이동 |
| --- | --- | --- |
| `xQueueSend()` | `write` | 복사한 뒤 `write`를 한 칸 앞으로 |
| `xQueueSendToFront()` | `read` | 복사한 뒤 `read`를 한 칸 뒤로 |
| `xQueueReceive()` | `read`의 다음 칸 | `read`를 한 칸 앞으로 옮긴 뒤 복사 |

큐에 자리가 하나라도 있으면 `read` 칸은 비어 있습니다. 가득 찬 큐에서는 이 칸에도 항목이 있지만, 그때는 `xQueueSendToFront()`가 복사하지 않고 기다리거나 실패합니다. 빈 칸에 쓰고 한 칸 물러나면 다음 receive가 바로 그 칸을 읽습니다. 그래서 뒤의 항목을 밀지 않고도 맨 앞에 넣을 수 있습니다. 포인터가 끝을 넘었는지는 나머지 연산 대신 `pcTail`, `pcHead`와 비교해 정합니다.

`xQueueOverwrite()`는 길이가 1인 큐에만 씁니다. 자리가 있는지 묻지 않고 복사하며, 이미 항목이 있으면 개수를 1로 유지합니다. 칸이 하나뿐이라 `read`가 물러나도 같은 칸입니다.

## 기다리는 줄은 두 개입니다

이제 큐가 가득 찬 상태에서 우선순위 3인 태스크 `S`가 7을 보냅니다. 그다음 우선순위 2인 태스크가 하나를 받습니다.

```text
S sends 7, blocks      [ 9  2  3]  n=3  write=0 read=2  send=1 recv=0  tx=-1
receive -> 9           [ 7  2  3]  n=3  write=1 read=0  send=0 recv=0  tx=-1
```

첫 줄이 이 글을 시작한 화면입니다. 9를 받자 `S`가 깨어나 빈 칸에 7을 넣었고, `n`은 다시 3이 되었습니다. 보내는 태스크가 줄을 서 있는 큐는 하나를 꺼내도 `n`이 줄지 않은 것처럼 보일 수 있습니다.

### 높은 우선순위가 먼저 깨어납니다

받는 쪽 줄도 같은 방식입니다. 빈 큐에서 `R1`(우선순위 1)이 먼저 기다리고 `R3`(우선순위 3)이 나중에 왔을 때, 42를 보내면 이렇게 됩니다.

```text
R3 waits too           [ 7  5  3]  n=0  write=2 read=1  send=0 recv=2  tx=-1
    R3 got 42
send 42                [ 7  5 42]  n=0  write=0 read=2  send=0 recv=2  tx=-1
```

먼저 온 `R1`이 아니라 `R3`이 받았습니다. 대기 목록은 우선순위 순서로 정렬되고([`tasks.c` 5306~5317행](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L5306-L5317)), 먼저 온 순서는 우선순위가 같을 때만 따집니다. `R3`이 받자마자 다시 기다리므로 다음에 보낸 43도 `R3`이 가져갑니다. **우선순위가 다른 태스크를 한 큐에 여럿 세우면 일이 고르게 나뉘지 않습니다.** 일을 나눠 맡길 태스크들은 우선순위를 같게 둡니다.

### 깨어났다고 받은 것은 아닙니다

이번에는 `R1`만 기다릴 때 우선순위 2인 태스크가 5를 보내고, 곧바로 자기가 다시 받습니다.

```text
R1 waits               [ 7  2  3]  n=0  write=1 read=0  send=0 recv=1  tx=-1
send 5                 [ 7  5  3]  n=1  write=2 read=0  send=0 recv=0  tx=-1
receive -> 5           [ 7  5  3]  n=0  write=2 read=1  send=0 recv=0  tx=-1
R1 has run             [ 7  5  3]  n=0  write=2 read=1  send=0 recv=1  tx=-1
```

`send 5`에서 `R1`은 줄에서 빠져 실행 가능한 상태가 되었습니다. 그런데 `R1`이 CPU를 받기 전에 다른 태스크가 5를 가져갔습니다. 뒤늦게 실행된 `R1`은 빈 큐를 보고 다시 줄을 섭니다. 항목이 특정 태스크에 배정되지 않고 큐에 있으므로 먼저 실행된 쪽이 가져갑니다.

`xQueueReceive()`는 이 때문에 전체가 반복문입니다. 깨어나면 처음으로 돌아가 `n`을 다시 봅니다. timeout은 다시 시작하지 않습니다. 이미 기다린 시간을 뺀 만큼만 더 기다립니다([`tasks.c` 5635~5640행](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L5635-L5640)). 밖에서 보면 `R1`은 한 번도 깨지 않은 것과 같습니다. 그래서 trace에 "큐 때문에 깼는데 받지 못하고 다시 잠든 태스크"가 보여도 버그가 아닐 수 있습니다.

## lock은 줄을 서는 동안만 걸립니다

태스크가 줄을 서는 데는 시간이 걸립니다. 커널은 그동안 인터럽트를 계속 막지 않고, 스케줄러만 멈춘 채 큐에 lock을 겁니다. 그 사이 들어온 인터럽트는 큐에 항목을 넣을 수 있지만 대기 목록은 건드리지 못합니다. 태스크가 목록을 고치는 도중일 수 있기 때문입니다. 대신 `cTxLock`을 1 올려 "넣었으니 나중에 깨워 달라"는 표시를 남깁니다.

실제로는 짧은 순간이라 보기 어려우므로, 프로그램에서 커널의 `prvLockQueue()`를 직접 불러 lock을 걸고 인터럽트용 함수로 50을 보냈습니다. 인터럽트가 아니라 태스크에서 부른 것이고, 지나가는 커널 코드는 같습니다.

```text
locked                 [43  5 42]  n=0  write=1 read=0  send=0 recv=2  tx=0
ISR sends 50           [43 50 42]  n=1  write=2 read=0  send=0 recv=2  tx=1
unlocked               [43 50 42]  n=1  write=2 read=0  send=0 recv=1  tx=-1
    R3 got 50
scheduler resumed      [43 50 42]  n=0  write=2 read=1  send=0 recv=2  tx=-1
```

lock 중에 보내자 `n`은 바로 1이 되었지만 `recv`는 2 그대로이고 `tx`가 1이 되었습니다. lock을 풀 때 `prvUnlockQueue()`(2497행)가 `tx`를 보고 `R3`을 줄에서 뺐습니다. `R3`은 스케줄러가 다시 움직인 뒤에 항목을 받습니다.

lock이 걸려 있지 않으면 인터럽트가 그 자리에서 대기 목록을 고쳐 태스크를 깨웁니다(1217행). `cRxLock`은 반대쪽입니다. 인터럽트가 항목을 꺼내 자리가 났을 때 보내려는 태스크를 깨우는 데 씁니다. 두 값은 -1이 정상이고, 0이면 lock만 걸린 상태입니다. 처음 화면의 `'\xff'`가 -1입니다.

줄을 서기 직전에 온 신호를 이 lock이 어떻게 지키는지는 [3-02](/blog/embedded/rtos/practical-internals/part3-02-semaphore-impl#take--즉시-성공과-block-경로)에서 semaphore로 단계마다 따라갔습니다. semaphore도 항목 크기가 0인 큐라 과정이 같습니다.

## 멈춘 큐 읽기

장비를 세우고 `p *q`로 펼쳤을 때 읽는 방법입니다. `Queue_t`의 정의가 다른 파일에 있어도 디버그 정보로 빌드했다면 [GDB가 기본 설정에서 찾아 줍니다](https://sourceware.org/gdb/current/onlinedocs/gdb.html/Symbols.html). CPU를 세우면 제어 코드도 멈추므로 모터나 히터가 달린 장비는 출력을 먼저 끕니다. `uxLength`를 `len`으로 줄여 적습니다.

| 보이는 값 | 뜻 | 다음에 볼 곳 |
| --- | --- | --- |
| `n = len`, `send ≥ 1` | 가득 차서 보내는 쪽이 기다림 | 받는 태스크가 어디서 멈췄는지 |
| `n = len`, `send = 0` | 가득 찼지만 아무도 기다리지 않음 | timeout 0으로 보내 버린 항목이 있는지, 받는 태스크가 도는지 |
| `n = 0`, `recv ≥ 1` | 비어서 받는 쪽이 기다림. 할 일이 없을 때의 정상 상태이기도 함 | 와야 할 항목이 있다면 보내는 쪽이 실행되었는지, 실패한 send가 있는지 |
| `n ≥ 1`, `recv = 0` | 받을 태스크가 깨어났지만 아직 실행되지 못했거나, 다른 일을 하는 중 | 받는 태스크의 상태. 실행 가능(ready)이면 CPU를 쥔 높은 우선순위 태스크, 아니면 그 태스크가 멈춘 곳 |
| `n ≥ 1`, `recv ≥ 1` | 받는 태스크가 둘 이상. 앞 태스크는 깨어났지만 아직 받아 가지 않았고, 뒤 태스크가 줄에 남음 | 깨어난 태스크가 왜 CPU를 못 받는지 |
| `n < len`, `send ≥ 1` | 보내는 태스크가 둘 이상. 자리가 나서 앞 태스크는 깨어났지만 아직 넣지 않음 | 깨어난 보내는 태스크가 왜 CPU를 못 받는지 |
| `cTxLock`이나 `cRxLock`이 0 이상 | 어떤 태스크가 줄을 서는 도중에 세움. 위의 뜻풀이는 두 값이 모두 -1일 때만 맞음 | 잠깐 실행했다가 다시 세워서 봄 |

깨어난 태스크는 실행되기 전에 이미 줄에서 빠집니다. 그래서 받는 태스크가 하나뿐인 큐에서는 "깨웠는데 CPU를 못 받는" 상태가 `recv = 0`으로 보입니다. 앞의 `send 5` 단계가 그랬습니다. `unlocked` 단계는 받는 태스크가 둘인 경우입니다. 깨어난 `R3`은 줄에서 빠졌고 `R1`이 남아 `recv=1`이었습니다. 이런 상태가 계속되면 큐가 아니라 스케줄링을 봅니다.

예외가 하나 있습니다. queue set에 넣은 큐를 태스크가 직접 받으려고 기다리면 `n = 1`, `recv = 1`에서 영원히 멈춥니다. 이런 큐에 항목을 넣으면 커널은 [큐가 아니라 set에 알립니다](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/queue.c#L980). `pxQueueSetContainer`가 0이 아니면 `xQueueSelectFromSet()`으로 기다리도록 고칩니다.

줄 맨 앞에 누가 있는지는 대기 목록에서 이름을 꺼내 확인합니다. 목록 길이가 1 이상일 때만 씁니다.

```text
(lldb) p ((TCB_t *)q->xTasksWaitingToSend.xListEnd.pxNext->pvOwner)->pcTaskName
(char[16]) "S"
```

처음 화면은 표의 첫 줄입니다. `S`보다는, 큐를 비워야 할 태스크가 왜 오지 않는지를 봅니다. 그 태스크도 다른 큐의 `xTasksWaitingToSend`에 서 있고 그 큐를 비울 태스크가 `S`라면 둘은 서로를 기다립니다. 둘 다 `portMAX_DELAY`로 보냈다면 스스로 풀리지 않습니다. 이런 고리는 [3-10](/blog/embedded/rtos/practical-internals/part3-10-deadlock)에서 다룹니다.

## 복사하는 동안 인터럽트가 기다립니다

`xQueueSend()`와 `xQueueReceive()`는 항목을 복사하는 `memcpy()`까지 임계 구역 안에서 실행합니다. 값과 포인터와 개수가 함께 바뀌어야 다른 쪽이 반쯤 복사된 항목을 보지 않습니다. 그 대신 항목이 클수록 임계 구역이 길어집니다. Cortex-M3 포트라면 그동안 `configMAX_SYSCALL_INTERRUPT_PRIORITY`와 같거나 덜 급한 인터럽트가 기다립니다([3-01](/blog/embedded/rtos/practical-internals/part3-01-critical-section)).

큰 데이터는 값 대신 포인터를 넣어 이 구간을 줄입니다. 그러면 큐는 포인터만 복사하므로, 약속이 필요합니다. send가 성공하면 보낸 쪽은 버퍼를 더 고치지 않고, 받은 쪽이 다 쓴 뒤 한 번만 반납합니다. send가 실패하면 버퍼는 아직 보낸 쪽 것이므로 보낸 쪽이 반납하거나 다시 보냅니다. 버퍼 풀까지 갖춘 코드는 [Recipe 6-06](/blog/embedded/modern-recipes/part6-06-queue-usage)에 있습니다. 길이가 매번 다른 데이터라면 [3-11의 stream buffer와 message buffer](/blog/embedded/rtos/practical-internals/part3-11-stream-message-buffer)가 맞습니다.

## 자주 하는 실수

> ⚠️ 만들 때와 보낼 때의 크기가 다름

큐는 만들 때 받은 `uxItemSize`만큼만 복사하고, 넘겨받은 포인터가 가리키는 변수의 크기는 모릅니다. 4바이트 큐에 8바이트 구조체를 보내면 앞의 4바이트만 가고 경고도 없습니다. 반대로 변수가 더 작으면 그 뒤의 메모리까지 읽거나 덮어씁니다. 디버거에서 `uxItemSize`를 `sizeof`와 비교하면 바로 드러납니다.

> ⚠️ 정적 큐의 메모리를 지역 변수로 둠

`xQueueCreateStatic()`에는 제어 구조체 `StaticQueue_t`와 `uxLength * uxItemSize`바이트의 저장 공간을 따로 넘깁니다. 어느 하나라도 함수의 지역 변수이면 함수가 끝난 뒤 다른 호출이 그 자리를 덮어씁니다. 둘 다 전역이나 `static`으로 둡니다. `p *q`에서 `uxMessagesWaiting`이 `uxLength`보다 큰 것처럼 있을 수 없는 값이 보이면 이 경우부터 의심합니다.

> ⚠️ 큐 길이를 평균으로 정함

timeout 0으로 보낼 때 자리가 없으면 `errQUEUE_FULL`이 돌아오고 항목은 큐에 들어가지 않습니다. 가끔 `uxQueueMessagesWaiting()`을 읽는 것으로는 짧게 몰린 순간을 놓칩니다. 먼저 실패한 send를 세고, 여유를 알고 싶으면 보내는 쪽에서 send 직후의 개수를 읽어 최댓값을 남깁니다.

## 직접 돌려 보기

FreeRTOS-Kernel V11.2.0 소스와 C 컴파일러만 있으면 됩니다. 아래 결과는 macOS에서 얻었습니다. 파일 두 개를 한 디렉터리에 둡니다. `FreeRTOSConfig.h`는 PC에서 돌리기 위한 최소 설정입니다.

```c title="FreeRTOSConfig.h"
#include <stdlib.h>
#define configUSE_PREEMPTION              1
#define configUSE_IDLE_HOOK               0
#define configUSE_TICK_HOOK               0
#define configCPU_CLOCK_HZ                100000000UL
#define configTICK_RATE_HZ                1000
#define configMAX_PRIORITIES              8
#define configMINIMAL_STACK_SIZE          1024
#define configTOTAL_HEAP_SIZE             (128 * 1024)
#define configTICK_TYPE_WIDTH_IN_BITS     TICK_TYPE_WIDTH_64_BITS
#define configSUPPORT_STATIC_ALLOCATION   0
#define configUSE_MUTEXES                 1
#define configUSE_COUNTING_SEMAPHORES     1
#define configUSE_TIMERS                  0
#define configASSERT(x)                   do { if (!(x)) abort(); } while (0)
#define INCLUDE_vTaskDelay                1
#define INCLUDE_vTaskSuspend              1
#define INCLUDE_vTaskEndScheduler         1
```

`queue-view.c`는 앞에서 나눠 본 단계를 차례로 실행합니다. `demo`의 우선순위가 2이므로, 3인 태스크는 만들자마자 실행되고 1인 `R1`은 `vTaskDelay()` 동안에만 실행됩니다.

```c title="queue-view.c"
#include <stdio.h>
#include "queue.c"                     /* the kernel file itself, so Queue_t is visible */

static QueueHandle_t q;

static void view(const char *step) {
    int *slot = (int *)q->pcHead;      /* this queue holds three ints */
    printf("%-22s [%2d %2d %2d]  n=%d  write=%d read=%d  send=%d recv=%d  tx=%d\n",
           step, slot[0], slot[1], slot[2], (int)q->uxMessagesWaiting,
           (int)((int *)q->pcWriteTo - slot), (int)((int *)q->u.xQueue.pcReadFrom - slot),
           (int)q->xTasksWaitingToSend.uxNumberOfItems,
           (int)q->xTasksWaitingToReceive.uxNumberOfItems, q->cTxLock);
}
static void put(int v)  { xQueueSend(q, &v, portMAX_DELAY); }
static int  get(void)   { int v; xQueueReceive(q, &v, portMAX_DELAY); return v; }

static void sender(void *arg) { (void)arg; put(7); vTaskSuspend(NULL); }
static void receiver(void *name) {
    for (;;) printf("    %s got %d\n", (char *)name, get());
}

static void demo(void *arg) {          /* priority 2 */
    (void)arg;
    int v = 9;
    q = xQueueCreate(3, sizeof(int));
    memset(q->pcHead, 0, 3 * sizeof(int));   /* only to make the print readable */
    view("create");
    put(1); put(2); put(3);        view("send 1 2 3");
    get();                         view("receive -> 1");
    xQueueSendToFront(q, &v, 0);   view("send 9 to front");
    xTaskCreate(sender, "S", 1024, NULL, 3, NULL);
                                   view("S sends 7, blocks");
    get();                         view("receive -> 9");
    get(); get(); get();           view("receive x3");

    xTaskCreate(receiver, "R1", 1024, "R1", 1, NULL);
    vTaskDelay(20);                view("R1 waits");
    put(5);                        view("send 5");
    get();                         view("receive -> 5");
    vTaskDelay(20);                view("R1 has run");

    xTaskCreate(receiver, "R3", 1024, "R3", 3, NULL);
                                   view("R3 waits too");
    put(42);                       view("send 42");
    put(43); vTaskDelay(20);       view("send 43");

    vTaskSuspendAll();
    prvLockQueue(q);               view("locked");
    v = 50;
    xQueueSendFromISR(q, &v, NULL); view("ISR sends 50");
    prvUnlockQueue(q);             view("unlocked");
    xTaskResumeAll();              view("scheduler resumed");
    vTaskEndScheduler();
}

int main(void) {
    xTaskCreate(demo, "demo", 1024, NULL, 2, NULL);
    vTaskStartScheduler();
    return 0;
}
```

커널의 `queue.c`는 이미 포함되었으므로 컴파일할 파일 목록에 넣지 않습니다.

```bash
git clone --depth 1 -b V11.2.0 https://github.com/FreeRTOS/FreeRTOS-Kernel k
P=k/portable/ThirdParty/GCC/Posix
cc -g -D_DARWIN_C_SOURCE -I. -Ik -Ik/include -I$P queue-view.c k/tasks.c k/list.c \
   k/portable/MemMang/heap_3.c $P/port.c $P/utils/wait_for_event.c -pthread -o queue-view
./queue-view
```

글 처음의 디버거 화면은 `queue-view.c` 33행, 곧 `receive -> 9` 단계 바로 앞에서 세우면 나옵니다. 주소는 실행할 때마다 다릅니다.

```bash
lldb -o "b queue-view.c:33" -o run -o "p *q" -o "p *(int(*)[3])q->pcHead" ./queue-view
```

아래는 Apple clang 21.0.0으로 빌드한 전체 출력입니다.

```text
create                 [ 0  0  0]  n=0  write=0 read=2  send=0 recv=0  tx=-1
send 1 2 3             [ 1  2  3]  n=3  write=0 read=2  send=0 recv=0  tx=-1
receive -> 1           [ 1  2  3]  n=2  write=0 read=0  send=0 recv=0  tx=-1
send 9 to front        [ 9  2  3]  n=3  write=0 read=2  send=0 recv=0  tx=-1
S sends 7, blocks      [ 9  2  3]  n=3  write=0 read=2  send=1 recv=0  tx=-1
receive -> 9           [ 7  2  3]  n=3  write=1 read=0  send=0 recv=0  tx=-1
receive x3             [ 7  2  3]  n=0  write=1 read=0  send=0 recv=0  tx=-1
R1 waits               [ 7  2  3]  n=0  write=1 read=0  send=0 recv=1  tx=-1
send 5                 [ 7  5  3]  n=1  write=2 read=0  send=0 recv=0  tx=-1
receive -> 5           [ 7  5  3]  n=0  write=2 read=1  send=0 recv=0  tx=-1
R1 has run             [ 7  5  3]  n=0  write=2 read=1  send=0 recv=1  tx=-1
R3 waits too           [ 7  5  3]  n=0  write=2 read=1  send=0 recv=2  tx=-1
    R3 got 42
send 42                [ 7  5 42]  n=0  write=0 read=2  send=0 recv=2  tx=-1
    R3 got 43
send 43                [43  5 42]  n=0  write=1 read=0  send=0 recv=2  tx=-1
locked                 [43  5 42]  n=0  write=1 read=0  send=0 recv=2  tx=0
ISR sends 50           [43 50 42]  n=1  write=2 read=0  send=0 recv=2  tx=1
unlocked               [43 50 42]  n=1  write=2 read=0  send=0 recv=1  tx=-1
    R3 got 50
scheduler resumed      [43 50 42]  n=0  write=2 read=1  send=0 recv=2  tx=-1
```

다음은 필드를 보지 않고 API만으로 같은 동작을 확인하는 함수입니다. 값 복사, 가득 참과 비어 있음, 맨 앞에 넣기, 덮어쓰기를 차례로 검사합니다. 1을 보낸 뒤 변수를 99로 바꿔도 받은 값은 1입니다. 큐를 쓰는 코드를 다른 커널 버전으로 옮길 때 태스크 하나에서 불러 보면 됩니다. 이 파일은 `queue.c`를 포함하지 않으므로, 위 빌드 명령의 `queue-view.c` 자리에 `queue-contract.c k/queue.c`와 태스크를 만들어 `check_queue_contract()`를 부르는 `main.c`를 넣습니다. 맞으면 아무것도 출력하지 않고, 어긋나면 `assert`가 멈춘 줄을 알려 줍니다. `NDEBUG`를 정의하면 `assert` 안의 호출까지 사라지므로 정의하지 않습니다.

```c title="queue-contract.c"
#include <assert.h>
#include "FreeRTOS.h"
#include "queue.h"
void check_queue_contract(void) {
    QueueHandle_t q = xQueueCreate(2, sizeof(int));
    assert(q != NULL);
    int a = 1, b = 2, c = 3, out = 0;
    assert(xQueueSend(q, &a, 0) == pdTRUE); a = 99;
    assert(xQueueSend(q, &b, 0) == pdTRUE);
    assert(xQueueSend(q, &c, 0) == pdFALSE);
    assert(xQueueReceive(q, &out, 0) == pdTRUE && out == 1);
    assert(xQueueSend(q, &c, 0) == pdTRUE);
    assert(xQueueReceive(q, &out, 0) == pdTRUE && out == 2);
    assert(xQueueSendToFront(q, &a, 0) == pdTRUE);
    assert(xQueueReceive(q, &out, 0) == pdTRUE && out == 99);
    assert(xQueueReceive(q, &out, 0) == pdTRUE && out == 3);
    assert(xQueueReceive(q, &out, 0) == pdFALSE);
    vQueueDelete(q);
    q = xQueueCreate(1, sizeof(int)); assert(q != NULL);
    assert(xQueueOverwrite(q, &a) == pdTRUE);
    assert(uxQueueMessagesWaiting(q) == 1);
    assert(xQueueOverwrite(q, &b) == pdTRUE);
    assert(uxQueueMessagesWaiting(q) == 1);
    assert(xQueueReceive(q, &out, 0) == pdTRUE && out == 2);
    vQueueDelete(q);
}
```

## 정리

- 다음에 나올 항목은 `pcReadFrom`의 다음 칸입니다. 칸에 남은 값이 유효한지는 `uxMessagesWaiting`이 정합니다.
- 큐가 멈췄으면 항목 수와 두 대기 목록을 함께 봅니다. 줄을 선 태스크보다 **그 태스크가 기다리는 반대쪽**을 먼저 봅니다.
- 항목이 있는데 아무도 가져가지 않으면 받는 태스크의 상태를 봅니다. 깨어난 태스크는 줄에서 이미 빠졌으므로 `recv`가 0이어도 CPU를 기다리는 중일 수 있습니다.
- 대기 목록은 우선순위 순서이고, 깨어난 태스크는 항목을 다시 확인합니다. 다른 태스크가 먼저 가져갈 수 있습니다.
- lock은 태스크가 줄을 서는 동안만 걸리고, 그 사이 인터럽트가 넣은 횟수를 세어 두었다가 풀 때 깨웁니다.

다음 [3-08](/blog/embedded/rtos/practical-internals/part3-08-event-group)은 **event group**입니다. 큐는 항목 하나에 한 태스크를 깨우지만, event group은 조건이 맞는 태스크를 한꺼번에 깨웁니다.

## 근거 자료

- [FreeRTOS V11.2.0 `queue.c`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/queue.c): 구조체(103~140행), lock 매크로(258~300행), 보내기(942행), 인터럽트에서 보내기(1160행), 받기(1505행)
- [같은 버전 `queue.h`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/queue.h): 매크로가 넘기는 복사 위치(68~70행), 덮어쓰기는 길이 1인 큐 전용
- [같은 버전 `tasks.c`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c): 대기 목록 정렬(5296행), 깨우기(5394행), 남은 timeout 계산(5587행)

## 관련 항목

- [1-09: 큐와 메시지 패싱](/blog/embedded/rtos/practical-internals/part1-09-queues) — 큐를 언제 쓰는지, 값과 포인터 중 무엇을 넣을지. 이 글의 전제입니다
- [3-02: Semaphore 내부 구현](/blog/embedded/rtos/practical-internals/part3-02-semaphore-impl) — 같은 구조체로 만든 semaphore와, 줄 서기 직전의 신호를 지키는 과정
- [3-08: Event Group 분석](/blog/embedded/rtos/practical-internals/part3-08-event-group) — 다음 편. 여러 태스크를 한꺼번에 깨우는 방법
- [Recipe 6-06: Queue 활용](/blog/embedded/modern-recipes/part6-06-queue-usage) — 포인터 큐의 버퍼 풀과 반환 책임
