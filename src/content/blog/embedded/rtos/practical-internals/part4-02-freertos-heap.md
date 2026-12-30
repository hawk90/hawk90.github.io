---
title: "FreeRTOS Heap_1~5 분석 — 5종 Allocator의 구조와 트레이드오프"
slug: "embedded/rtos/practical-internals/part4-02-freertos-heap"
date: 2026-05-07T09:34:00
description: "FreeRTOS의 heap 파일 다섯 개 가운데 무엇을 빌드에 넣을까요? 같은 할당 패턴을 heap_1, 2, 4, 5에 그대로 돌려 어디서 처음 실패하는지 보고, 원인을 소스에서 찾아 내 제품에 맞는 파일과 확인할 숫자를 정합니다."
series: "Practical RTOS Internals"
seriesOrder: 34
tags: [freertos, heap, allocator]
topics: ["embedded", "embedded/rtos"]
---

## 한 줄 요약

> **반납하지 않으면 heap_1, 반납하면 heap_4, RAM이 떨어져 있으면 heap_5입니다.** heap_4도 만능은 아닙니다. 오래 남는 작은 block이 사이사이 끼면, 빈 공간이 넉넉해도 큰 요청은 실패합니다.

## 어떤 문제를 푸는가

FreeRTOS에서 `xTaskCreate()`나 `pvPortMalloc()`을 부르면 메모리를 줄 코드가 있어야 합니다. 커널은 그것을 고르게 해 둡니다. `portable/MemMang/`에 `heap_1.c`부터 `heap_5.c`까지 다섯 파일이 있고, 이 가운데 **하나만** 빌드에 넣습니다. 함수 이름이 모두 같아서 애플리케이션 코드는 바뀌지 않습니다.

그래서 예제에 들어 있던 파일을 그대로 쓰기 쉽습니다. 메시지를 주고받는 장비를 만들었는데 처음에는 잘 되다가 서른몇 번째 접속에서 `pvPortMalloc()`이 NULL을 돌려줬다고 합시다. 반납은 빠짐없이 했습니다. 파일을 잘못 골랐을까요, 아니면 어느 파일로도 안 되는 일일까요?

이 글은 같은 할당 패턴을 여러 파일에 그대로 돌려 답을 찾습니다. FreeRTOS V11.2.0을 기준으로 합니다. 할당에 걸리는 **시간**은 [4-01](/blog/embedded/rtos/practical-internals/part4-01-realtime-memory)에서 쟀으므로 여기서는 **성공하느냐**를 봅니다.

## 같은 일을 네 파일에 시켰습니다

heap 32 KB에서 다섯 가지 일을 시켰습니다. 커널의 heap 파일은 고치지 않았고 PC에서 돌렸습니다. 숫자는 **처음 실패할 때까지 성공한 횟수**이고, `ok`는 끝까지 간 것입니다. 되풀이하는 일은 10만 번까지 했습니다.

```text
rounds until the first failure   heap_1    heap_2    heap_4    heap_5
boot only                            ok        ok        ok        ok
same size                            31        ok        ok        ok
mixed sizes                           3        34        ok        ok
28 buffers, records kept              0         0         0         0
one 20 KB block                      ok        ok        ok         0
```

| 일 | 내용 |
|---|---|
| `boot only` | 1000바이트를 스무 번 받고 반납하지 않음 |
| `same size` | 512바이트 두 개를 받고 반납하기를 되풀이 |
| `mixed sizes` | 50~1249바이트 메시지 여덟 개를 받고 모두 반납한 뒤, 4000바이트를 한 번 받음 |
| `28 buffers, records kept` | 1000바이트 버퍼와 48바이트 기록을 번갈아 28번 받고, **버퍼만** 반납한 뒤 4000바이트를 받음 |
| `one 20 KB block` | 20 KB를 한 번 받음. heap_5에는 16 KB짜리 RAM 두 곳을 줌 |

처음의 장비는 셋째 줄의 heap_2입니다. PC에서는 34번, Cortex-M3에서는 30번 만에 막혔고, heap_4로 바꾸면 해결됩니다. 하지만 넷째 줄은 heap_4로 바꿔도 막힙니다. 그때는 파일이 아니라 **할당하는 방법**을 바꿔야 합니다.

이 표는 64비트 PC의 결과입니다. 같은 `five.c`를 QEMU의 Cortex-M3에서 돌리면 두 칸이 달라지지만, heap_2를 heap_4로 바꾼다는 결론과 넷째 줄은 heap_4로도 막힌다는 결론은 같습니다. 달라지는 두 칸과 까닭은 [글 끝](#직접-돌려-보기)에 있습니다. 이제 줄마다 이유를 소스에서 봅니다.

heap_3은 C 라이브러리의 `malloc()`을 부를 뿐이라 이 표에서 뺐습니다. PC에서 돌리면 macOS의 `malloc()`을 시험하는 셈이 됩니다.

## Heap_1 — Bump Allocator, free 없음

큰 배열 하나를 앞에서부터 잘라 줍니다. 어디까지 줬는지 적은 숫자 하나가 관리 정보의 전부입니다. 찾는 과정이 없어 늘 같은 시간이 걸리고, block마다 붙는 머리말도 없습니다. 32비트 Cortex-M에서 100바이트 요청은 8의 배수로 올린 104바이트만 씁니다.

대신 돌려받지 않습니다. `vPortFree()`의 본문은 `configASSERT( pv == NULL )`이 전부입니다. Cortex-M3에서 실제로 반납해 보면 멈춥니다.

```text
  vPortFree(non-NULL) on heap_1:
ASSERT FAIL pv == NULL at ../src/freertos-V11.2.0/portable/MemMang/heap_1.c:151
```

`configASSERT`를 정의하지 않은 빌드에서는 **조용히 아무 일도 하지 않습니다.** 반납한 줄 아는 메모리가 계속 줄어듭니다. 표의 `31`과 `3`이 그 결과입니다. 그래서 heap_1을 쓸 때는 개발 중에 assert를 꼭 켭니다. task를 지우면 커널이 스택과 TCB를 반납하므로 `vTaskDelete()`도 쓰지 않습니다.

부팅할 때 task와 큐를 만들고 끝까지 쓰는 제품이라면 이것으로 충분합니다. 반납이 없으니 조각날 일도 없습니다.

## Heap_2 — Best Fit, Coalesce 없음

빈 block을 **크기 순서**로 줄 세워 두고, 들어맞는 것 가운데 가장 작은 것을 줍니다. 크면 잘라서 나머지를 다시 줄에 넣습니다. 문제는 반납할 때입니다. **옆 block이 비어 있어도 합치지 않습니다.**

![A와 B를 반납한 뒤의 메모리. heap_2는 512바이트 빈 자리 두 개로 남아 900바이트 요청이 실패한다. heap_4는 하나로 합쳐 성공한다. heap_5는 RAM 경계의 표시 때문에 맞붙은 두 자리를 합치지 못한다](/images/blog/rtos/diagrams/part4-02-merge.svg)

Cortex-M3에서 heap을 512바이트 block으로 가득 채운 뒤 이웃한 둘을 반납하고 900바이트를 요청했더니, 그림처럼 heap_2는 실패하고 heap_4는 성공했습니다.

그래서 heap_2에서 한 번 잘린 block은 다시 커지지 않습니다. 크기가 제각각인 메시지를 주고받을수록 큰 block이 작은 조각으로 바뀌고, 34번 만에 4000바이트를 담을 조각이 하나도 남지 않았습니다. 모두 반납한 상태인데도 그렇습니다. 언제나 같은 크기만 쓰면 잘릴 일이 없어 `same size`는 끝까지 갑니다.

새 제품에 고를 이유는 없습니다. 파일의 머리 주석도 합치기까지 하는 구현으로 heap_4를 가리킵니다. 물려받은 프로젝트에 heap_2가 들어 있고 가끔 할당이 실패한다면, heap_4로 바꾸는 것이 첫 번째 시도입니다. 함수가 같으므로 파일만 바꿔 넣으면 됩니다.

## Heap_3 — Standard libc malloc Wrapper

C 라이브러리의 `malloc()`과 `free()`를 부르고, 그동안 `vTaskSuspendAll()`로 다른 task가 끼어들지 못하게 합니다. 그래서 다른 파일과 두 가지가 다릅니다.

- **heap의 크기를 링커 스크립트가 정합니다.** `configTOTAL_HEAP_SIZE`를 바꿔도 아무 일이 없습니다.
- **`malloc()`을 직접 부르는 코드는 지켜 주지 못합니다.** 이 wrapper를 거친 호출끼리만 순서를 지킵니다. 라이브러리 안에서 부르는 `malloc()`도 마찬가지입니다. 그런 코드가 있다면 C 라이브러리가 주는 잠금 함수를 따로 채워야 합니다. newlib이라면 `__malloc_lock()`과 `__malloc_unlock()`입니다.

이미 `malloc()`을 많이 쓰는 라이브러리와 한 heap을 나눠 써야 할 때 고릅니다. 조각나는 정도와 걸리는 시간은 라이브러리에 달려 있습니다.

## Heap_4 — First Fit + Coalesce

빈 block을 **주소 순서**로 줄 세웁니다. 이 차이가 합치기를 쉽게 만듭니다. 반납하는 block을 제 주소의 자리에 끼우면 바로 앞과 뒤가 이웃입니다. 끝과 시작이 맞닿아 있으면 하나로 만듭니다. 할당은 줄의 앞에서부터 보다가 처음으로 충분히 큰 block을 줍니다.

`mixed sizes`를 끝낸 뒤의 상태가 그 효과입니다. 10만 번을 돌고도 처음처럼 block 하나로 돌아왔습니다.

```text
$ ./five4 2 v
        ok   free 32752, largest 32752, blocks 1
```

### 합칠 이웃이 없으면 heap_4도 실패합니다

넷째 일을 끝낸 뒤의 상태입니다.

```text
$ ./five4 3 v
         0   free 30960, largest 2512, blocks 29
```

30 KB가 비어 있는데 가장 큰 자리는 2.5 KB입니다. 1000바이트 버퍼 사이마다 48바이트 기록이 살아 있어 합칠 이웃이 없습니다. 이것을 외부 단편화(external fragmentation)라고 합니다. 기록은 다 합해 1.3 KB밖에 안 되는데 30 KB를 못 쓰게 만들었습니다.

이때 heap을 키우는 것은 미루는 방법일 뿐입니다. 순서대로 봅니다.

1. **오래 남는 것을 먼저 받습니다.** 앞의 일에서 기록 28개를 버퍼보다 먼저 받도록 바꿔 돌리면 기록은 heap의 앞쪽에 모이고, 버퍼를 반납한 자리는 모두 이어집니다. 비어 있는 30,960바이트는 같지만 한 덩어리라 4000바이트가 들어갑니다. 기록을 담을 자리를 부팅할 때 배열로 잡아도 같습니다.
2. **크기가 정해진 버퍼는 따로 둡니다.** [memory pool](/blog/embedded/rtos/practical-internals/part4-05-memory-pool)에서 꺼내고 돌려놓으면 heap을 자르지 않습니다.
3. **크고 드문 요청은 미리 받아 둡니다.** 4000바이트가 꼭 필요하다면 부팅할 때 한 번 받아 계속 씁니다.

### block마다 붙는 몫

heap_4는 block 앞에 크기와 다음 block의 주소를 적은 머리말을 둡니다. 32비트 Cortex-M에서 8바이트입니다. QEMU의 Cortex-M3에서 재면 100바이트 요청은 112바이트를, 1바이트 요청은 16바이트를 씁니다. 작은 것을 많이 받을수록 낭비가 큽니다. 64비트 PC에서는 머리말이 16바이트라 앞의 실험보다 Cortex-M에서 조금 더 들어갑니다. 처음 실패하는 횟수가 달라지는 까닭이기도 합니다.

머리말은 사용자 데이터 바로 앞에 있습니다. 앞 block에서 배열을 넘겨 쓰면 이 머리말이 깨지고, 한참 뒤의 `vPortFree()`나 `pvPortMalloc()`에서 assert나 fault가 날 수 있습니다. 이때는 멈춘 줄보다 **바로 앞 block을 쓰는 코드**를 먼저 의심합니다.

task와 큐까지 만든 Cortex-M3의 64 KB heap에서도 결과는 같았습니다. 54,320바이트가 비었는데 54조각이라 2000바이트를 받지 못했습니다. 조각난 모습은 [4-01의 그림](/blog/embedded/rtos/practical-internals/part4-01-realtime-memory#fragmentation)에 있습니다.

## Heap_5 — Multi-Region (Non-contiguous)

heap_4와 같은 방법을 떨어져 있는 여러 RAM에 씁니다. 안쪽 SRAM과 바깥 SDRAM처럼 주소가 이어지지 않는 칩에서 씁니다. 어디를 쓸지 직접 알려 줍니다.

```c
static uint8_t ram_a[16 * 1024] __attribute__((section(".sram1")));
static uint8_t ram_b[16 * 1024] __attribute__((section(".sram2")));

const HeapRegion_t regions[] = {        /* lowest address first */
    { ram_a, sizeof ram_a },
    { ram_b, sizeof ram_b },
    { NULL, 0 }                         /* end of the list */
};
vPortDefineHeapRegions(regions);        /* before any pvPortMalloc() */
```

`.sram1`과 `.sram2`는 링커 스크립트에 만들어 둔 구역의 이름입니다. 틀리기 쉬운 곳이 셋입니다.

**순서.** 주소가 낮은 것부터 적어야 합니다. 배열을 선언한 순서로 적었더니 링커가 거꾸로 배치해서 이렇게 멈췄습니다. 주소는 map 파일에서 확인합니다.

```text
region 0 at 0x2000c408 size 16384
region 1 at 0x20008408 size 16384
region 2 at 0x20000408 size 32768
ASSERT FAIL ( size_t ) xAddress > ( size_t ) pxEnd at ../src/freertos-V11.2.0/portable/MemMang/heap_5.c:607
```

`configASSERT`를 끈 빌드에서는 이 검사도 사라집니다. 순서가 틀리거나 영역이 겹쳐도 멈추지 않으므로 개발 중에는 켜 둡니다.

**시점.** `xTaskCreate()`나 큐 만들기보다 먼저 불러야 합니다. 이 함수들도 heap을 씁니다.

**경계.** RAM 두 곳을 합해 32 KB여도 20 KB 하나를 받을 수 없습니다. 영역의 끝마다 크기 0인 표시가 있어, 주소가 맞붙어 있더라도 합치지 않습니다. 표의 마지막 `0`입니다. 가장 큰 요청이 한 영역에 들어가는지 봅니다.

어느 RAM에서 줄지는 고를 수 없습니다. 주소가 낮은 쪽부터 보고 처음 맞는 자리를 줍니다. DMA가 닿는 RAM이나 빠른 RAM이 꼭 필요한 버퍼라면 그 영역은 heap_5에 넣지 말고 따로 씁니다([Modern Recipes 8-04](/blog/embedded/modern-recipes/part8-04-dma-allocator)). 전체 크기는 영역의 합이고, 여기서도 `configTOTAL_HEAP_SIZE`는 쓰이지 않습니다.

## 다섯 구현 한눈에

| 파일 | 반납 | 옆과 합치기 | 찾는 방법 | 고를 때 |
|---|---|---|---|---|
| heap_1 | 안 됨 | 없음 | 찾지 않음 | 부팅할 때만 받음 |
| heap_2 | 됨 | **안 함** | 크기순에서 처음 맞는 것 | 새로 고를 이유 없음 |
| heap_3 | 됨 | C 라이브러리에 따름 | C 라이브러리에 따름 | `malloc()`을 쓰는 라이브러리와 heap을 나눠 씀 |
| heap_4 | 됨 | 함 | 주소순에서 처음 맞는 것 | 받고 반납함. 대부분의 제품 |
| heap_5 | 됨 | 영역 안에서만 | 주소순에서 처음 맞는 것 | 떨어진 RAM을 함께 씀 |

2, 4, 5는 찾는 시간이 빈 block의 수에 따라 늘어납니다. 실시간 task에서 할당한다면 [4-01](/blog/embedded/rtos/practical-internals/part4-01-realtime-memory)의 방법으로 최악을 계산합니다.

지금 프로젝트에 무엇이 들어 있는지 모르면 map 파일에서 `pvPortMalloc`을 찾습니다. 어느 `heap_N.o`에서 왔는지 나옵니다. 두 파일이 함께 들어가면 link할 때 `pvPortMalloc`이 두 번 정의됐다는 오류가 납니다. 폴더째 빌드에 넣었을 때 흔합니다.

## Heap 상태 측정

할당이 실패하면 "모자란 것"과 "조각난 것"부터 가립니다. heap_4와 heap_5에는 이 둘을 한 번에 알려 주는 함수가 있습니다.

```c
HeapStats_t s;
vPortGetHeapStats(&s);
printf("free %u, largest %u, blocks %u, lowest ever %u\n",
       (unsigned)s.xAvailableHeapSpaceInBytes,
       (unsigned)s.xSizeOfLargestFreeBlockInBytes,
       (unsigned)s.xNumberOfFreeBlocks,
       (unsigned)s.xMinimumEverFreeBytesRemaining);
```

| 보이는 것 | 뜻 | 할 일 |
|---|---|---|
| `free`는 큰데 `largest`가 요청보다 작음 | 조각남 | 위의 세 가지. heap을 키우는 것은 나중 |
| `free`도 작고, 같은 일을 되풀이할 때마다 줄어듦 | 반납을 빠뜨림 | 성공한 할당과 반납의 수(`xNumberOfSuccessfulAllocations`, `xNumberOfSuccessfulFrees`)를 견줌 |
| `free`가 작지만 일정함 | 원래 모자람 | heap을 키우거나 덜 씀 |
| `lowest ever`가 0에 가까움 | 한때 거의 바닥남 | 가장 바쁜 때를 다시 만들어 봄 |

`largest`는 머리말까지 포함한 크기입니다. 요청에 8바이트를 더해 8의 배수로 올린 값과 견줍니다. heap_5에서는 `blocks`에 영역의 경계 표시도 들어가서, 조각나지 않아도 1보다 큽니다. 이 함수도 스케줄러를 멈추고 줄 전체를 훑으니 실시간 task에서 자주 부르지 않습니다.

## Malloc Failure Hook

`configUSE_MALLOC_FAILED_HOOK`을 1로 두면 실패한 순간 `vApplicationMallocFailedHook()`이 불립니다. 할당을 부른 task에서 그대로 실행되므로, 여기에 브레이크포인트를 걸면 누가 얼마를 달라고 했는지 호출 스택에 나옵니다. 디버거가 없는 제품에서는 위의 상태를 여기서 적습니다. hook에는 요청한 크기가 넘어오지 않으므로, 크기는 NULL을 받은 쪽에서 적습니다.

hook에서 돌아오면 부른 쪽은 **여전히 NULL을 받습니다.** hook이 있어도 NULL 검사는 해야 합니다. `xTaskCreate()`와 `xQueueCreate()`의 결과도 마찬가지입니다. 부팅 때 만든 큐의 핸들이 NULL인데 그대로 쓰면, 할당 실패가 아니라 나중에 큐를 쓰는 곳의 assert나 fault로 보입니다.

ISR(Interrupt Service Routine)에서는 `pvPortMalloc()`과 `vPortFree()`를 부르지 않습니다. 스케줄러를 멈추는 것으로는 인터럽트를 막지 못하므로, 줄을 고치던 중에 끼어들면 heap이 깨집니다. 미리 받아 둔 버퍼를 씁니다.

## 정리

- 반납하지 않으면 heap_1, 반납하면 heap_4, 떨어진 RAM을 함께 쓰면 heap_5입니다. heap_2는 heap_4로 바꿉니다.
- 할당이 실패하면 `free`와 `largest`를 같이 봅니다. 총량만 보면 조각난 것을 놓칩니다.
- 오래 남는 작은 block 28개, 1.3 KB가 30 KB를 못 쓰게 만들었습니다. heap_2를 heap_4로 바꿔도 풀리지 않습니다. 오래 남는 것을 먼저 받고, 크기가 같은 것은 pool로 옮깁니다.

다음 편 [4-03](/blog/embedded/rtos/practical-internals/part4-03-tlsf)에서는 빈 block이 아무리 많아도 찾는 횟수가 늘지 않는 TLSF를 봅니다. 조각나는 문제가 아니라 **시간**이 걱정일 때의 선택입니다.

## 직접 돌려 보기

```bash
git clone --depth 1 -b V11.2.0 https://github.com/FreeRTOS/FreeRTOS-Kernel k
sh five.sh
./five4 3 v
```

`five4`의 첫 인자는 일의 번호(0~4)이고, 둘째 인자를 주면 heap의 상태도 찍습니다. 커널 없이 heap 파일만 쓰므로 스케줄러를 멈추는 함수는 빈 함수로 대신했습니다.

표에서 PC와 Cortex-M3가 다른 칸은 둘입니다. heap_2는 셋째 줄에서 34번이 아니라 30번 만에 막혔고, heap_5는 넷째 줄에서 `ok`였습니다. 머리말의 크기가 달라 block이 놓이는 자리가 바뀌기 때문입니다.

`keep_small()`의 `48`을 `24`로 바꾸면 PC에서도 heap_5가 `ok`가 됩니다. 첫 RAM의 끝에 1000바이트가 안 들어가는 자투리가 생기면 작은 기록이 그곳으로 모입니다. 그동안 둘째 RAM에는 버퍼만 이어 놓여, 반납한 뒤 하나로 합쳐집니다. 자투리가 먼저 차면 다시 막힙니다. PC에서는 기록이 48이나 64바이트일 때, Cortex-M3에서는 64바이트일 때 그랬습니다. 24바이트에서는 heap_1도 `ok`입니다. 머리말이 없어 반납을 못 받아도 모두 32 KB 안에 들어갑니다.

**한 번 통과한 배치가 다음에도 통과한다는 뜻은 아닙니다.** 단편화는 시험 한 번으로 안전하다고 말하기 어려운 까닭입니다.

<details>
<summary>FreeRTOSConfig.h, five.c, five.sh</summary>

```c title="FreeRTOSConfig.h"
#include <stdlib.h>
#define configUSE_PREEMPTION              1
#define configUSE_IDLE_HOOK               0
#define configUSE_TICK_HOOK               0
#define configTICK_RATE_HZ                1000
#define configMAX_PRIORITIES              8
#define configMINIMAL_STACK_SIZE          1024
#define configTOTAL_HEAP_SIZE             (32 * 1024)
#define configTICK_TYPE_WIDTH_IN_BITS     TICK_TYPE_WIDTH_64_BITS
#define configUSE_MALLOC_FAILED_HOOK      0
#define configASSERT(x)                   do { if (!(x)) abort(); } while (0)
```

```c title="five.c"
// Run the same five workloads on one of heap_1, 2, 4 or 5 from FreeRTOS.
// The heap file is used unchanged; the scheduler is replaced by empty functions
// because only one thread allocates here.
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include "FreeRTOS.h"
#include "task.h"

void vTaskSuspendAll(void) { }
BaseType_t xTaskResumeAll(void) { return pdFALSE; }
void vPortEnterCritical(void) { }
void vPortExitCritical(void) { }

enum { LIMIT = 100000, BIG = 4000 };
static uint32_t seed = 1;
static unsigned rnd(unsigned n) { seed = seed * 1103515245u + 12345u; return (seed >> 16) % n; }

// heap_1 stops in configASSERT when memory is returned; other code sees a leak.
static void put(void *p) { if (HEAP != 1) vPortFree(p); }

static int boot_only(void)              // 20 objects, never returned
{
    for (int i = 0; i < 20; i++) if (!pvPortMalloc(1000)) return i;
    return LIMIT;
}
static int same_size(void)              // take and return 512 bytes
{
    for (int i = 0; i < LIMIT; i++) {
        void *a = pvPortMalloc(512), *b = pvPortMalloc(512);
        if (!a || !b) return i;
        put(a); put(b);
    }
    return LIMIT;
}
static int mixed(void)                  // 8 messages of 50 to 1250 bytes, then BIG
{
    void *m[8];
    for (int i = 0; i < LIMIT; i++) {
        for (int j = 0; j < 8; j++)
            if (!(m[j] = pvPortMalloc(50 + rnd(1200)))) return i;
        for (int j = 0; j < 8; j++) put(m[j]);
        void *big = pvPortMalloc(BIG);
        if (!big) return i;
        put(big);
    }
    return LIMIT;
}
static int keep_small(void)             // 28 sessions: buffer returned, record kept
{
    void *buf[28];
    for (int j = 0; j < 28; j++)
        if (!(buf[j] = pvPortMalloc(1000)) || !pvPortMalloc(48)) return -1;
    for (int j = 0; j < 28; j++) put(buf[j]);
    return pvPortMalloc(BIG) ? LIMIT : 0;
}
static int one_big(void)                // one block of 20 KB
{
    return pvPortMalloc(20 * 1024) ? LIMIT : 0;
}

int main(int argc, char **argv)
{
#if HEAP == 5
    static uint8_t ram[2][16 * 1024] __attribute__((aligned(16)));
    HeapRegion_t r[] = {{ram[0], sizeof ram[0]}, {ram[1], sizeof ram[1]}, {NULL, 0}};
    vPortDefineHeapRegions(r);
#endif
    int which = argc > 1 ? argv[1][0] - '0' : 0;
    int n = which == 0 ? boot_only() : which == 1 ? same_size() : which == 2 ? mixed()
          : which == 3 ? keep_small() : one_big();
    if (n == LIMIT) printf("%10s", "ok"); else printf("%10d", n);
#if HEAP >= 4
    if (argc > 2) {
        HeapStats_t s;
        vPortGetHeapStats(&s);
        printf("   free %zu, largest %zu, blocks %zu", s.xAvailableHeapSpaceInBytes,
               s.xSizeOfLargestFreeBlockInBytes, s.xNumberOfFreeBlocks);
    }
#endif
    return 0;
}
```

```bash title="five.sh"
P=k/portable/ThirdParty/GCC/Posix
echo "rounds until the first failure   heap_1    heap_2    heap_4    heap_5"
for n in 1 2 4 5; do
    cc -O1 -Wall -Wextra -DHEAP=$n -I. -Ik/include -I$P \
       five.c k/portable/MemMang/heap_$n.c -o five$n || exit 1
done
i=0
for name in "boot only" "same size" "mixed sizes" "28 buffers, records kept" "one 20 KB block"; do
    printf '%-29s' "$name"
    for n in 1 2 4 5; do ./five$n $i; done
    echo
    i=$((i + 1))
done
```

</details>

PC의 출력은 macOS 27.2.1(Apple Silicon)의 Apple clang 21.0.0에서 얻었습니다. Cortex-M3의 크기와 assert는 QEMU 11.1.3 `mps2-an385`, `ARM_CM3` 포트, `arm-none-eabi-gcc` 16.2.0에서 얻은 것입니다. heap_3은 돌리지 않고 소스만 읽었습니다.

## 근거 자료

- FreeRTOS V11.2.0 [`portable/MemMang/`](https://github.com/FreeRTOS/FreeRTOS-Kernel/tree/V11.2.0/portable/MemMang): 다섯 파일
  - [`heap_1.c` 143~151행](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/MemMang/heap_1.c#L143-L151): 반납의 assert
  - [`heap_2.c` 29~33행](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/MemMang/heap_2.c#L29-L33): 합치지 않는다는 설명
  - [`heap_4.c` 504행부터](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/MemMang/heap_4.c#L504): 앞뒤와 합치는 `prvInsertBlockIntoFreeList()`
  - [`heap_5.c` 607행](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/MemMang/heap_5.c#L607), [696~698행](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/MemMang/heap_5.c#L696-L698): 주소 순서 검사, 경계 표시를 세는 통계

## 관련 항목

- [4-01: 실시간 메모리 요구사항](/blog/embedded/rtos/practical-internals/part4-01-realtime-memory) — 빈 block이 늘 때 할당 시간이 얼마나 길어지는지
- [4-04: Static Allocation](/blog/embedded/rtos/practical-internals/part4-04-static-allocation) — heap 파일을 하나도 넣지 않고 빌드하는 법
- [4-05: Memory Pool](/blog/embedded/rtos/practical-internals/part4-05-memory-pool) — 크기가 같은 버퍼를 heap 밖에서 돌려 쓰는 법
- [Modern Recipes 8-01: 동적 메모리](/blog/embedded/modern-recipes/part8-01-dynamic-memory) — RTOS가 없을 때까지 넓힌 할당 방법의 비교
