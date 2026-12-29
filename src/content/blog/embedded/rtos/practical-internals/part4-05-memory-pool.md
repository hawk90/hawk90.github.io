---
title: "Memory Pool — Fixed-Size Block Allocator의 단순함과 강력함"
slug: "embedded/rtos/practical-internals/part4-05-memory-pool"
date: 2026-05-07T09:37:00
description: "수신 버퍼 pool이 며칠에 한 번 바닥나거나 두 곳에서 같은 버퍼를 씁니다. FreeRTOS 큐로 만든 pool에서 그 고장을 재현하고, 누가 어느 block을 쥐고 있는지 알 수 있게 고친 뒤 block 수를 정합니다."
series: "Practical RTOS Internals"
seriesOrder: 37
tags: [pool, fixed-size, free-list, slab]
topics: ["embedded", "embedded/rtos"]
---

## 한 줄 요약

> **pool의 고장은 대부분 할당이 아니라 반납에서 납니다.** 빠뜨리면 조금씩 말라 가고, 두 번 하면 같은 block이 두 곳에 나갑니다. block마다 누가 쥐고 있는지 적어 두면 두 고장 모두 찾을 수 있습니다.

## 어떤 문제를 푸는가

네트워크 장비가 패킷을 받습니다. ISR(Interrupt Service Routine, 인터럽트 함수)이 버퍼에 데이터를 채우고, 버퍼의 포인터를 큐로 해석 task에 넘깁니다. 버퍼를 `malloc()`으로 잡으면 걸리는 시간이 일정하지 않고 메모리가 조각날 수 있어([4-01](/blog/embedded/rtos/practical-internals/part4-01-realtime-memory)), 같은 크기의 block 여덟 개를 미리 잡아 두고 돌려 씁니다. 이것이 memory pool입니다. 크기가 모두 같으니 빈 block이 하나라도 있으면 바로 쓸 수 있습니다.

며칠 뒤 두 가지 신고가 들어왔습니다. 한 대는 **수신이 완전히 멈췄고**, 다시 켜면 또 며칠은 괜찮습니다. 다른 한 대는 가끔 **패킷 두 개의 내용이 섞입니다.** pool의 할당 코드는 열 줄 남짓이고 몇 번을 봐도 맞습니다.

두 고장 모두 버퍼를 돌려주는 쪽에서 났습니다. 이 글은 pool을 FreeRTOS 큐로 만들어 두 고장을 재현하고, 범인을 찾을 수 있게 고칩니다. 마지막에 block을 몇 개 둘지 정합니다.

![block이 도는 길. 빈 block 큐에서 수신 ISR이 꺼내 채우고, 데이터 큐를 거쳐 해석 task가 읽고 반납한다. 반납을 빠뜨리면 바닥나고, 두 번 반납하면 같은 block이 둘에게 나가고, 반납한 뒤에 쓰면 다음 주인의 데이터가 깨진다](/images/blog/rtos/diagrams/part4-05-block-round-trip.svg)

## RTOS API로 Pool을 구성할 때

FreeRTOS에는 pool 함수가 없습니다. 대신 **빈 block의 포인터를 큐에 넣어 둡니다.** 꺼내면 할당이고 넣으면 반납입니다. 이것만으로 얻는 것이 많습니다. 빈 block이 없을 때 정한 시간만큼 기다릴 수 있고, ISR에서도 `FromISR` 함수로 쓸 수 있고, 여러 task가 동시에 불러도 큐가 지켜 줍니다.

큐가 해 주지 않는 것은 하나입니다. **넣는 값이 맞는지 보지 않습니다.** block 네 개로 만든 pool에서 하나를 꺼내 두 번 반납한 뒤, 꺼낼 수 있는 만큼 꺼냈습니다. PC에서 FreeRTOS의 POSIX 포트로 돌린 출력입니다.

```text
length 8, 0 other out: second return accepted, then 5 gets, 1 shared
length 4, 0 other out: second return refused , then 4 gets, 0 shared
length 4, 1 other out: second return accepted, then 4 gets, 1 shared
```

`length`는 큐의 길이, `other out`은 그때 밖에 나가 있던 다른 block의 수입니다.

- 첫 줄: 큐를 넉넉히 8칸으로 두자 네 개짜리 pool에서 다섯 번 꺼내졌습니다. 그중 둘은 **같은 block**입니다.
- 둘째 줄: 길이를 block 수와 같게 하면 자리가 없어 두 번째 반납이 거절됩니다.
- 셋째 줄: 하지만 다른 block이 하나라도 나가 있으면 그만큼 자리가 있어 그대로 받아들여집니다.

실제 장비에서는 늘 몇 개가 나가 있으므로 셋째 줄이 보통입니다. 둘째 줄만 시험하고 "큐가 막아 준다"고 믿으면 안 됩니다. 섞인 패킷이 바로 이 경우였습니다. 두 task가 같은 메모리를 각자 자기 것으로 알고 썼습니다.

## 누가 쥐고 있는지 적습니다

block마다 두 가지를 적습니다. 지금 쥐고 있는 쪽의 이름과 받은 시각입니다. 반납할 때는 이름이 비어 있으면 거절합니다. 전체 코드는 [글 끝](#직접-돌려-보기)에 있고, 반납 부분은 이렇습니다.

```c
bool pool_put(void *p)
{
    int i = block_of(p);
    bool ok = false;
    taskENTER_CRITICAL();
    if (i >= 0 && holder[i] != NULL) {
        holder[i] = NULL;
        ok = true;
    } else {
        bad_return++;
    }
    taskEXIT_CRITICAL();
    if (!ok) return false;

    uint8_t n = (uint8_t)i;
    memset(p, FREED, BLOCK_SIZE);
    return xQueueSend(free_q, &n, 0) == pdPASS;
}
```

- **`block_of()`** 는 포인터가 이 pool의 block 시작 주소인지 확인하고 몇 번째인지 계산합니다. 다른 pool의 포인터, block 중간 주소, `NULL`은 -1이 됩니다. 나눗셈 한 번이라 block이 많아도 시간이 같습니다.
- **이름을 확인하고 지우는 일**은 critical section에서 한꺼번에 합니다. 떼어 놓으면 두 task가 동시에 반납할 때 둘 다 통과합니다.
- 큐에는 포인터 대신 **번호**를 넣습니다. 큐 길이는 block 수와 같습니다. 그러면 바르게 쓰는 한 마지막 `xQueueSend()`는 실패하지 않습니다.
- 반납한 block은 `0xDD`로 채웁니다. 다음에 꺼낼 때 다른 값이 있으면 **아무도 쥐지 않은 동안 누군가 쓴** 것입니다. 처음 달라진 바이트의 주소를 `late_at`에 남깁니다.

소유가 넘어갈 때 이름을 바꾸는 `pool_pass()`도 **같은 확인을 합니다.** 데이터 큐에 같은 포인터가 두 번 들어간 경우를 따라가 보면 이유가 보입니다. 해석 task가 첫 번째 것을 처리하고 반납합니다. 두 번째 것을 받았을 때 `pool_pass()`가 확인 없이 이름을 적으면, 반납된 block에 이름이 되살아나 `pool_put()`의 검사까지 통과합니다. 그래서 이름이 비어 있으면 `false`를 돌려주고, 받은 쪽은 그 포인터를 건드리지 않고 넘어갑니다.

```c
bool pool_pass(void *p, const char *who)
{
    int i = block_of(p);
    bool ok = false;
    taskENTER_CRITICAL();
    if (i >= 0 && holder[i] != NULL) {
        since[i] = xTaskGetTickCount();
        holder[i] = who;
        ok = true;
    } else {
        bad_return++;
    }
    taskEXIT_CRITICAL();
    return ok;
}
```

```text
checked: return 1, again 0, a+1 0, NULL 0
checked: queued twice: pass 1, put 1, then pass 0
checked: late writes seen 1 at block 0 byte 3, ninth get NULL
checked: stale return while someone else holds it: 1
```

두 번째 반납, 중간 주소, `NULL`이 모두 거절됐습니다. 두 번 넘어온 포인터는 두 번째 `pool_pass()`에서 걸렸고, 반납한 뒤에 쓴 한 바이트는 위치까지 나왔습니다. 여덟 개를 다 꺼낸 뒤 아홉 번째는 `NULL`입니다.

**마지막 줄은 이 검사가 못 잡는 경우입니다.** A가 반납한 block을 B가 받아 간 다음에 A가 한 번 더 반납하면, 이름이 있으므로 정상으로 보입니다. B가 쓰는 도중에 block이 풀려 버립니다. 큐는 먼저 반납한 것을 먼저 내주므로 빈 block이 여럿이면 같은 block이 다시 나갈 때까지 시간이 있고, 그 block이 다시 나가기 전에 한 이중 반납은 잡힙니다. pool이 바닥나 있으면 반납한 block이 바로 다음에 나가므로 그 틈이 없습니다.

완전히 막으려면 **세대 번호**를 씁니다. 꺼낼 때마다 block의 번호를 하나 올려 포인터와 함께 주고, 반납할 때 지금 번호와 같은지 비교합니다([Recipe 8-01](/blog/embedded/modern-recipes/part8-01-dynamic-memory#1-수신-버퍼-고정-크기-pool)의 끝). C++라면 반납을 한 번만 하게 타입으로 강제하는 편이 쉽습니다([Embedded C++ 3-10](/blog/embedded/embedded-cpp/part3-10-ownership-model)).

`0xDD`를 채우고 확인하는 일은 block 크기만큼 시간이 듭니다. ISR에서 꺼낼 때도 확인하므로 block이 크면 개발 빌드에서만 켭니다. 이름과 시각은 32비트 MCU에서 block마다 8바이트이고 크기와 상관없이 같은 시간이 듭니다. 64바이트 block이라면 메모리의 1/8이니, block이 아주 작지 않다면 제품에도 남겨 둘 만합니다.

## 말라 가는 pool에서 범인 찾기

수신이 멈춘 장비로 돌아갑니다. tick마다 패킷 하나가 오고 25개마다 하나는 깨진 패킷입니다. 해석 task는 깨진 패킷을 보면 바로 다음으로 넘어가는데, **그 길에서 반납을 빠뜨렸습니다.**

```c
xQueueReceive(data_q, &p, portMAX_DELAY);
if (!pool_pass(p, "parser")) continue;   /* already returned: not ours */
if (p[0] && LEAK) continue;              /* the mistake: an early way out */
pool_put(p);
```

바른 코드와 실수한 코드로 300개씩 받았습니다.

```text
stream: dropped 0 of 300, free now 8, lowest 7
```

```text
stream: dropped 100 of 300, free now 0, lowest 0
  block 0: parser, for 195 ticks
  block 1: parser, for 170 ticks
  block 2: parser, for 295 ticks
  block 3: parser, for 145 ticks
  block 4: parser, for 120 ticks
  block 5: parser, for 220 ticks
  block 6: parser, for 270 ticks
  block 7: parser, for 245 ticks
```

실수한 쪽은 여덟 번째 깨진 패킷에서 바닥났고 그 뒤의 100개를 모두 잃었습니다. 표가 두 가지를 알려 줍니다. 쥔 쪽이 모두 `parser`이고, 받은 시각이 **25 tick 간격**입니다. 25개마다 일어나는 일이 원인이라는 뜻입니다. 이름이 여러 곳으로 흩어지고 시간이 짧다면 새는 것이 아니라 그냥 바쁜 것이므로 block을 늘립니다.

이름은 소유가 넘어갈 때마다 바꿔야 쓸모가 있습니다. ISR이 꺼낸 이름을 그대로 두면 모두 `rx isr`로 보여 아무것도 알 수 없습니다. 그래서 받은 쪽이 `pool_pass()`를 먼저 부릅니다.

고칠 때는 반납하는 곳을 한 군데로 모읍니다. 반복문의 몸통을 함수로 떼어 내고, 그 함수가 어떻게 끝나든 부른 쪽에서 반납합니다. 규칙은 하나로 정합니다. **받은 쪽이 반납하고, 넘기기에 실패하면 넘기려던 쪽이 반납합니다.**

## block을 몇 개 둘까

평균으로 정하면 모자랍니다. 1 ms에 64개가 오고 하나를 200 µs 동안 쥔다면, 평균으로 쥐고 있는 수는 64 × 0.2 = 12.8개입니다. 16개면 충분해 보입니다. 그런데 64개가 1 ms에 고르게 오지 않고 **한꺼번에** 온다면 16개만 받고 48개를 잃습니다. 평균은 똑같습니다.

$$\text{block 수} \ge \text{한꺼번에 올 수 있는 최대} + \text{그때 이미 쥐고 있는 수} + \text{처리가 막힌 동안 더 오는 수}$$

첫 항은 보내는 쪽의 약속에서 찾습니다. 상대가 응답 없이 보낼 수 있는 최대 개수나 DMA가 한 번에 채우는 개수입니다. 약속이 없다면 어떤 수로도 보장할 수 없으므로 버린 수를 세고, 버려도 되는지 정합니다. 앞의 예에서 64개가 200 µs 안에 모두 돌아온다면 1 ms 뒤 다음 묶음이 올 때 쥐고 있는 것은 없습니다. 처리가 막히는 일도 없다면 **64 + 0 + 0 = 64개**이고, 평균의 다섯 배입니다.

셋째 항은 잊기 쉽습니다. 더 급한 task나 스케줄러를 멈춘 구간 때문에 해석 task가 못 도는 동안에도 패킷은 옵니다. tick마다 하나씩만 오는 위의 흐름에서 해석 task를 패킷 12개가 오는 동안 세웠더니, 하나면 되던 pool이 여덟 개로도 모자랐습니다.

```text
stream: dropped 4 of 300, free now 8, lowest 0
```

실제로 얼마나 찼는지는 `lowest`로 확인합니다. 지금까지 빈 block이 가장 적었던 때의 수입니다. 위의 바른 실행에서는 7이었으니 동시에 하나만 썼습니다. 현장에서 이 값이 0에 닿은 적이 있다면 모자라거나 새는 것입니다. 새는 pool은 block을 늘려도 멈추는 날이 늦춰질 뿐입니다.

크기가 여러 가지라면 크기마다 pool을 따로 둡니다. 64바이트 pool이 바닥나도 1,024바이트 pool의 빈 block을 빌리지는 못하므로, 합계가 아니라 pool마다 위의 계산을 합니다.

## ISR과 DMA에서 쓸 때

- **ISR에서는 `FromISR` 함수로 꺼냅니다.** 위의 `pool_put()`은 task용입니다. ISR에서도 반납한다면 critical section과 큐 함수를 ISR용으로 바꾼 짝을 만듭니다([3-09](/blog/embedded/rtos/practical-internals/part3-09-isr-safe-api)). mutex로 지키는 pool은 ISR에서 쓸 수 없습니다.
- **block의 시작과 크기를 정렬에 맞춥니다.** 코드는 `max_align_t`로 시작을 맞추고, 크기 64가 그 배수라 모든 block이 맞습니다. 크기를 60으로 바꾸면 두 번째 block부터 어긋납니다.
- **DMA와 데이터 캐시가 함께 있으면** block을 캐시 라인 크기에 맞춥니다. 라인 하나를 두 block이 나눠 쓰면 한쪽을 위해 캐시를 비우거나 버릴 때 다른 쪽 데이터가 깨집니다([Recipe 2-06](/blog/embedded/modern-recipes/part2-06-arm-cache)).

## 다른 방법과 비교

| 방법 | 기다리기 | 잘못된 반납 | 알맞은 때 |
|---|---|---|---|
| 큐에 포인터만 넣음 | 됨 | 못 잡음 | 반납하는 곳이 하나뿐인 작은 코드 |
| 큐와 이름표(이 글) | 됨 | 대부분 잡음 | ISR과 여러 task가 함께 씀 |
| free list와 critical section | 안 됨 | 검사를 따로 넣어야 함 | 가장 작고 빨라야 함([Embedded C++ 3-03](/blog/embedded/embedded-cpp/part3-03-pool-allocator#pool의-핵심--free-list)) |
| Zephyr `k_mem_slab` | 됨 | assert를 켜면 주소를 검사 | Zephyr를 쓸 때 |

free list는 빈 block 안에 다음 빈 block의 주소를 적어 두는 방법입니다. 따로 드는 메모리가 거의 없는 대신, 반납한 뒤에 쓴 코드가 **목록 자체를** 망가뜨립니다. Zephyr의 [`k_mem_slab`](https://docs.zephyrproject.org/3.7.0/kernel/memory_management/slabs.html)도 빈 block의 앞부분을 이렇게 씁니다. 그래서 버퍼의 시작과 block 크기가 모두 포인터 크기의 배수여야 하고, 어긋나면 초기화가 실패합니다. ISR에서는 기다리는 시간을 `K_NO_WAIT`로 주고 꺼냅니다.

critical section 없이 원자 연산으로 free list의 머리를 바꾸는 방법도 있지만 함정이 있습니다. task가 머리 X와 그다음 Y를 읽고 끊긴 사이에 다른 쪽이 X와 Y를 꺼내고 X만 돌려놓으면, 머리는 다시 X라서 바꾸기가 성공합니다. 이미 남이 쓰는 Y가 머리가 됩니다. ABA 문제라고 합니다. 코어가 하나인 MCU라면 짧은 critical section이 더 쉽고 안전합니다.

## 정리

| 증상 | 볼 것 | 고칠 것 |
|---|---|---|
| 며칠 뒤 할당이 계속 실패함 | 오래 쥔 block의 이름과 시간 간격 | 그 이름의 코드에서 일찍 끝나는 길 |
| 몰릴 때만 실패하고 곧 돌아옴 | `lowest`, 버린 수 | block 수를 최대로 몰리는 수에 맞춤 |
| 두 데이터가 섞임 | `bad_return`. 0이어도 남이 받아 간 뒤의 반납은 세지 못함 | 두 번 반납하는 곳. 큐가 거절한 것만 믿지 않음 |
| 빈 block의 내용이 바뀜 | `late_write`, `late_at` | 반납한 뒤에도 남아 있는 포인터. 바로 앞 block의 끝을 넘겨 쓰는 코드도 의심 |
| 한 번도 실패하지 않는데 메모리가 모자람 | `lowest`가 늘 큼 | block 수를 줄임 |

두 카운터는 0이어야 하는 값입니다. 다만 오르는 순간의 스택이 알려 주는 것이 서로 다릅니다.

- **`bad_return`** 에서 멈추면 **두 번째로** 반납하거나 넘겨받은 쪽이 스택에 있습니다. 첫 번째 반납이 틀린 것일 수도 있으니, 반납할 때 `holder`의 이름을 지우기 전에 다른 배열에 옮겨 두면 둘을 견줄 수 있습니다.
- **`late_write`** 는 그 block을 **다음에 꺼낼 때** 오릅니다. 스택에 있는 것은 우연히 꺼낸 쪽이고, 쓴 코드는 이미 지나갔습니다. `late_at`에서 block 번호와 위치를 얻어, 다시 실행할 때 그 주소에 데이터 watchpoint를 겁니다.

앞의 출력처럼 block 0의 3번 바이트였다면 GDB에서 이렇게 겁니다. 주인이 있을 때 쓴 것과 `0xDD`를 채우는 것은 건너뛰고, 빈 block에 쓴 명령에서만 멈춥니다.

```text
watch mem[0][3] if holder[0] == 0 && mem[0][3] != 0xDD
```

다음 편 [4-06](/blog/embedded/rtos/practical-internals/part4-06-stack-overflow)에서는 task의 스택이 넘친 것을 알아내는 방법을 봅니다.

## 직접 돌려 보기

새 폴더에 `pool.c`와 `pool-test.c`, [1-06의 `build.sh`와 커널 소스](/blog/embedded/rtos/practical-internals/part1-06-sync-basics#직접-돌려-보기), [3-07의 `FreeRTOSConfig.h`](/blog/embedded/rtos/practical-internals/part3-07-queue-impl#직접-돌려-보기)를 둡니다. 설정에서 `configUSE_TICK_HOOK`은 1로 바꿉니다. 1-06의 예제도 이름이 `pool.c`이므로 폴더를 나눠야 합니다.

```bash
sh build.sh pool-test.c -o pool-test && ./pool-test
sh build.sh -DLEAK=1 pool-test.c -o pool-test && ./pool-test
sh build.sh -DSTALL=12 pool-test.c -o pool-test && ./pool-test
```

<details>
<summary>pool.c 전체</summary>

```c title="pool.c"
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>
#include "FreeRTOS.h"
#include "task.h"
#include "queue.h"

#define BLOCKS      8u
#define BLOCK_SIZE  64u                        /* a multiple of the alignment below */
#define FREED       0xDDu                      /* pattern in a block nobody holds */

static _Alignas(max_align_t) uint8_t mem[BLOCKS][BLOCK_SIZE];
static QueueHandle_t free_q;                   /* block numbers, not pointers */
static const char *volatile holder[BLOCKS];    /* NULL: free */
static volatile TickType_t since[BLOCKS];
static volatile uint32_t bad_return, late_write;
static const uint8_t *volatile late_at;        /* the first changed byte, for a watchpoint */
static volatile UBaseType_t min_free = BLOCKS;

void pool_init(void)                           /* before any task or interrupt uses it */
{
    free_q = xQueueCreate(BLOCKS, sizeof(uint8_t));
    configASSERT(free_q != NULL);
    memset(mem, FREED, sizeof mem);
    for (uint8_t i = 0; i < BLOCKS; i++)
        xQueueSend(free_q, &i, 0);
}

static void *hand_out(uint8_t i, const char *who, TickType_t now, UBaseType_t left)
{
    for (unsigned k = 0; k < BLOCK_SIZE; k++)
        if (mem[i][k] != FREED) {              /* changed while nobody held it */
            if (late_write++ == 0) late_at = &mem[i][k];   /* a race can miss a count, not all */
            break;
        }
    since[i] = now;
    holder[i] = who;
    if (left < min_free) min_free = left;      /* a statistic: a race can miss one low value */
    return mem[i];
}

/* The block number, or -1 when p is not the start of a block. */
static int block_of(const void *p)
{
    uintptr_t off = (uintptr_t)p - (uintptr_t)mem;
    return (off < sizeof mem && off % BLOCK_SIZE == 0) ? (int)(off / BLOCK_SIZE) : -1;
}

void *pool_get(const char *who, TickType_t wait)
{
    uint8_t i;
    if (xQueueReceive(free_q, &i, wait) != pdPASS) return NULL;
    return hand_out(i, who, xTaskGetTickCount(), uxQueueMessagesWaiting(free_q));
}

void *pool_get_from_isr(const char *who, BaseType_t *woken)
{
    uint8_t i;
    if (xQueueReceiveFromISR(free_q, &i, woken) != pdPASS) return NULL;
    return hand_out(i, who, xTaskGetTickCountFromISR(), uxQueueMessagesWaitingFromISR(free_q));
}

/* The next stage takes the block over. False: it was already returned, do not touch it. */
bool pool_pass(void *p, const char *who)
{
    int i = block_of(p);
    bool ok = false;
    taskENTER_CRITICAL();
    if (i >= 0 && holder[i] != NULL) {
        since[i] = xTaskGetTickCount();
        holder[i] = who;
        ok = true;
    } else {
        bad_return++;
    }
    taskEXIT_CRITICAL();
    return ok;
}

bool pool_put(void *p)
{
    int i = block_of(p);
    bool ok = false;
    taskENTER_CRITICAL();
    if (i >= 0 && holder[i] != NULL) {
        holder[i] = NULL;
        ok = true;
    } else {
        bad_return++;
    }
    taskEXIT_CRITICAL();
    if (!ok) return false;

    uint8_t n = (uint8_t)i;
    memset(p, FREED, BLOCK_SIZE);
    return xQueueSend(free_q, &n, 0) == pdPASS;
}
```

</details>

<details>
<summary>pool-test.c 전체</summary>

```c title="pool-test.c"
#include <stdio.h>
#include <stdlib.h>
#include "pool.c"

#ifndef LEAK
#define LEAK 0                                 /* 1: the error path forgets to return */
#endif
#ifndef STALL
#define STALL 0                                /* the parser cannot run for this many packets */
#endif

static QueueHandle_t data_q;
static volatile int packets_left, dropped;

/* 1. Free blocks kept as pointers in a queue, with nothing checking returns. */
static void plain_queue(unsigned length, bool other_out)
{
    static uint8_t block[4][64];
    void *p, *other, *got[5];
    int second, allocs = 0, shared = 0;
    QueueHandle_t q = xQueueCreate(length, sizeof(void *));
    for (int i = 0; i < 4; i++) { p = block[i]; xQueueSend(q, &p, 0); }
    if (other_out) xQueueReceive(q, &other, 0);
    xQueueReceive(q, &p, 0);
    xQueueSend(q, &p, 0);
    second = (int)xQueueSend(q, &p, 0);        /* the same block again */
    while (allocs < 5 && xQueueReceive(q, &got[allocs], 0) == pdPASS) allocs++;
    for (int a = 0; a < allocs; a++)
        for (int b = a + 1; b < allocs; b++) shared += got[a] == got[b];
    printf("length %u, %d other out: second return %s, then %d gets, %d shared\n",
           length, other_out, second ? "accepted" : "refused ", allocs, shared);
    vQueueDelete(q);
}

/* 2. The checked pool. */
static void checked(void)
{
    uint8_t *a = pool_get("a", 0);
    int first = pool_put(a), again = pool_put(a), inside = pool_put(a + 1), null = pool_put(NULL);
    printf("checked: return %d, again %d, a+1 %d, NULL %d\n", first, again, inside, null);

    void *q = pool_get("rx", 0);               /* its pointer went into the data queue twice */
    int pass1 = pool_pass(q, "parser"), put1 = pool_put(q), pass2 = pool_pass(q, "parser");
    printf("checked: queued twice: pass %d, put %d, then pass %d\n", pass1, put1, pass2);

    a[3] = 1;                                  /* a write after the return */
    void *all[BLOCKS];
    for (unsigned i = 0; i < BLOCKS; i++) all[i] = pool_get("all", 0);
    unsigned at = (unsigned)(late_at - mem[0]);
    printf("checked: late writes seen %u at block %u byte %u, ninth get %s\n", (unsigned)late_write,
           at / BLOCK_SIZE, at % BLOCK_SIZE, pool_get("ninth", 0) ? "ok" : "NULL");
    printf("checked: stale return while someone else holds it: %d\n", (int)pool_put(a));
    pool_get("next", 0);                       /* the same block, now with two owners */
    for (unsigned i = 0; i < BLOCKS; i++) pool_put(all[i]);
}

/* 3. An interrupt fills blocks, a task parses and returns them. */
void vApplicationTickHook(void)
{
    BaseType_t woken = pdFALSE;
    if (packets_left == 0) return;
    packets_left--;
    uint8_t *p = pool_get_from_isr("rx isr", &woken);
    if (p == NULL) { dropped++; return; }
    p[0] = (uint8_t)(packets_left % 25 == 0);  /* every 25th packet is broken */
    if (xQueueSendFromISR(data_q, &p, &woken) != pdPASS) dropped++;   /* cannot happen: same length */
    portYIELD_FROM_ISR(woken);
}

static void parser(void *arg)
{
    uint8_t *p;
    (void)arg;
    for (;;) {
        xQueueReceive(data_q, &p, portMAX_DELAY);
        if (!pool_pass(p, "parser")) continue; /* already returned: not ours */
        if (p[0] && LEAK) continue;            /* the mistake: an early way out */
        pool_put(p);
    }
}

static void demo(void *arg)
{
    (void)arg;
    plain_queue(8, false);
    plain_queue(4, false);
    plain_queue(4, true);
    pool_init();
    checked();

    min_free = BLOCKS;
    packets_left = 300;
    vTaskSuspendAll();                         /* interrupts still run, tasks do not */
    while (packets_left > 300 - STALL) { }
    xTaskResumeAll();
    vTaskDelay(320);
    printf("stream: dropped %d of 300, free now %d, lowest %d\n",
           dropped, (int)uxQueueMessagesWaiting(free_q), (int)min_free);
    for (unsigned i = 0; i < BLOCKS; i++)
        if (holder[i]) printf("  block %u: %s, for %d ticks\n", i, holder[i],
                              (int)(xTaskGetTickCount() - since[i]));
    exit(0);
}

int main(void)
{
    data_q = xQueueCreate(BLOCKS, sizeof(void *));
    xTaskCreate(parser, "parser", 1024, NULL, 3, NULL);
    xTaskCreate(demo, "demo", 2048, NULL, 2, NULL);
    vTaskStartScheduler();
    return 0;
}
```

</details>

macOS, Apple clang 21.0.0과 FreeRTOS V11.2.0에서 세 번 넘게 돌렸습니다. tick 인터럽트를 수신 인터럽트로 썼습니다. PC가 바쁘면 tick이 몰려서 바른 코드의 `lowest`가 6이 되거나 버린 수가 몇 개 늘어납니다. GDB 명령은 보드에서 써 보지 않았습니다. `pool.c`는 `ARM_CM3` 포트로 컴파일되는 것도 확인했지만 보드에서 돌리지는 않았고, DMA와 캐시는 다루지 않습니다.

## 근거 자료

- FreeRTOS V11.2.0 [`queue.h`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/queue.h): 큐가 값을 복사하는 방식과 ISR용 함수
- Zephyr v3.7.0 [memory slab 문서](https://docs.zephyrproject.org/3.7.0/kernel/memory_management/slabs.html), [`kernel/mem_slab.c`](https://github.com/zephyrproject-rtos/zephyr/blob/v3.7.0/kernel/mem_slab.c): 빈 block의 연결, 정렬 조건, 주소 검사
- GDB [Setting Watchpoints](https://sourceware.org/gdb/current/onlinedocs/gdb.html/Set-Watchpoints.html), [Break Conditions](https://sourceware.org/gdb/current/onlinedocs/gdb.html/Conditions.html): 조건을 붙인 watchpoint

## 관련 항목

- [4-01: 실시간 메모리 요구사항](/blog/embedded/rtos/practical-internals/part4-01-realtime-memory) — heap의 시간과 조각을 직접 재 보기
- [4-04: Static Allocation](/blog/embedded/rtos/practical-internals/part4-04-static-allocation) — pool의 메모리를 링크할 때 잡기
- [1-09: Queue](/blog/embedded/rtos/practical-internals/part1-09-queues) — 값을 복사할지 포인터를 넘길지
- [Embedded C++ 3-03: Pool Allocator](/blog/embedded/embedded-cpp/part3-03-pool-allocator) — 같은 pool에 C++ 객체를 넣고 저절로 반납하기
