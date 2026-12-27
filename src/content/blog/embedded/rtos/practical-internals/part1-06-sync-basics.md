---
title: "동기화 기초 분석 — Critical Section·Mutual Exclusion·Race Condition"
slug: "embedded/rtos/practical-internals/part1-06-sync-basics"
date: 2026-05-04T09:06:00
description: "송신 버퍼 두 개를 task 셋이 빌려 쓰는데 가끔 셋이 함께 씁니다. volatile, atomic, critical section을 차례로 넣어 보며 무엇을 한 덩어리로 묶어야 하는지 정하고, 드물게 나는 race를 바로 드러내는 시험을 만듭니다."
series: "Practical RTOS Internals"
seriesOrder: 6
tags: [sync, critical-section, mutex, race-condition, atomic]
draft: false
topics: ["embedded", "embedded/rtos"]
---

## 한 줄 요약

> **지킬 것은 변수가 아니라 약속입니다.** "빌려 간 버퍼는 둘을 넘지 않는다" 같은 약속을 확인하는 순간부터 지키는 순간까지를 한 덩어리로 묶습니다. 변수만 atomic으로 바꾸면 덩어리 사이의 틈이 남습니다.

## 어떤 문제를 푸는가

송신 버퍼가 두 개 있고 task 셋이 빌려 씁니다. 남은 개수를 `tx_free`에 세어 두고, 0보다 크면 하나 빌리고 다 보내면 돌려줍니다.

```c
static volatile int tx_free = 2;

if (tx_free > 0) {
    tx_free--;
    send();                 /* uses one buffer */
    tx_free++;
}
```

며칠 돌리면 두 가지 증상이 나옵니다. 모두 돌려줬는데 `tx_free`가 2가 아니고, 가끔 버퍼 하나에 두 task의 데이터가 섞입니다. `tx_free`를 atomic으로 바꾸니 첫 번째 증상은 사라졌는데 두 번째는 드물게 남습니다. **어디부터 어디까지 묶어야 할까요?**

누가 끼어드는지에 따라 막는 방법을 고르는 일은 [3-01](/blog/embedded/rtos/practical-internals/part3-01-critical-section)에서 다룹니다. 이 글은 그 앞 단계로, 끼어들면 안 되는 구간을 찾습니다. FreeRTOS V11.2.0의 단일 코어 포트를 기준으로 합니다.

## 틈은 두 군데 있습니다

`tx_free--`는 C로는 한 줄이지만 Cortex-M3에서는 읽기, 빼기, 쓰기 세 명령입니다([1-05](/blog/embedded/rtos/practical-internals/part1-05-interrupts-rtos)에서 같은 모양의 `counter++`를 역어셈블했습니다). 그 사이에 다른 task로 바뀌면 한쪽의 변경이 사라집니다. 그림의 위쪽입니다.

![task A와 B가 tx_free를 바꾸는 두 순서. 위: 둘 다 2를 읽고 1을 써서 빼기 하나가 사라짐. 아래: 둘 다 1이 남은 것을 확인한 뒤 각각 atomic으로 빼서 -1이 됨](/images/blog/rtos/diagrams/part1-06-check-then-take.svg)

아래쪽은 빼기를 atomic으로 바꾼 뒤입니다. 값은 정확히 계산되지만, A가 "하나 남았다"고 확인한 뒤 빼기 전에 B가 마지막 하나를 가져갔습니다. A의 확인은 이미 옛 정보입니다.

이렇게 결과가 끼어드는 순서에 따라 달라지는 것을 **race condition**(경쟁 상태)이라고 합니다. 함께 실행되면 깨지는 구간이 **critical section**(임계 구역)이고, 그 구간에 한 번에 하나만 들어가게 하는 약속이 **mutual exclusion**(상호 배제)입니다. FreeRTOS의 `taskENTER_CRITICAL()`은 이 약속을 인터럽트를 막아 지키는 방법 하나의 이름입니다. mutex로 지켜도 그 구간은 critical section입니다.

## 네 가지로 빌려 보기

같은 일을 네 가지 방법으로 만들었습니다. 앞의 `volatile` 코드가 첫 번째이고, 나머지는 이렇습니다.

```c title="pool.c (발췌)"
static int steps_borrow(void)             /* two atomic steps */
{
    if (atomic_load(&tx_free_a) > 0) {
        GAP();
        atomic_fetch_sub(&tx_free_a, 1);
        return 1;
    }
    return 0;
}
static int cas_borrow(void)               /* one step: take only if unchanged */
{
    int n = atomic_load(&tx_free_a);
    while (n > 0) {
        GAP();
        if (atomic_compare_exchange_weak(&tx_free_a, &n, n - 1)) return 1;
    }
    return 0;
}
static int critical_borrow(void)          /* check and take in one section */
{
    int ok = 0;
    taskENTER_CRITICAL();
    if (tx_free > 0) { tx_free--; ok = 1; }
    taskEXIT_CRITICAL();
    return ok;
}
```

`atomic_compare_exchange_weak()`는 변수가 아직 `n`이면 `n - 1`로 바꾸고 참을 돌려줍니다. 그사이 값이 달라졌으면 바꾸지 않고 `n`에 새 값을 넣어 주므로, 처음부터 다시 확인합니다. 확인과 빼기가 한 덩어리가 됩니다. `GAP()`은 지금은 비어 있고 뒤에서 씁니다.

우선순위가 같은 task 셋이 각 방법으로 5초씩 빌리고 돌려주기를 되풀이합니다. FreeRTOS를 PC에서 돌리는 POSIX 포트이고, 셋은 tick마다 번갈아 실행됩니다. `over the limit`은 이미 둘이 쓰는데 세 번째가 빌린 횟수입니다.

```text
volatile          borrowed 142560410  over the limit 84612598  free at end 10
two atomic steps  borrowed 108631976  over the limit    138  free at end 2
compare-exchange  borrowed 112504808  over the limit      0  free at end 2
critical section  borrowed   5358182  over the limit      0  free at end 2
```

- **`volatile`**: 끝나고 보니 버퍼가 둘인데 열 개가 남았다고 합니다. 빼기가 사라질 때마다 개수가 늘었고, 그 뒤로는 셋이 늘 통과했습니다. 거꾸로 더하기가 사라지면 개수가 줄어, 아무도 쓰지 않는데 빌릴 수 없게 됩니다.
- **atomic 두 번**: 개수는 정확히 2로 돌아왔습니다. 그런데 1억 번 남짓 빌리는 동안 138번은 셋이 함께 썼습니다.
- **나머지 둘**: 한 번도 넘지 않았습니다.

`borrowed`로 방법의 속도를 비교하지는 않습니다. POSIX 포트는 critical section마다 시스템 호출로 시그널을 막아 실제 보드와 비용이 전혀 다릅니다.

Cortex-M3에서도 `volatile`은 도움이 되지 않습니다. 우선순위가 같은 task 둘이 카운터를 20만 번씩 올리는 프로그램을 QEMU `mps2-an385`에서 돌렸습니다.

```c title="race.c (발췌)"
static volatile uint32_t counter;

static void worker(void *arg)             /* two of these, both priority 2 */
{
    (void)arg;
    for (uint32_t i = 0; i < 200000; i++) {
#if PROTECT
        taskENTER_CRITICAL(); counter++; taskEXIT_CRITICAL();
#else
        counter++;
#endif
    }
    /* the second one to finish prints the counter and the tick count */
}
```

```text
PROTECT=0 counter=280950 ticks=64
PROTECT=1 counter=400000 ticks=410
```

40만이 되어야 하는데 12만 번 가까이 사라졌습니다. 잃는 수는 tick이 어느 명령에 떨어지는지에 달려 있어 코드가 조금만 바뀌어도 달라집니다. `taskENTER_CRITICAL()`로 감싸면 하나도 잃지 않는 대신 64 tick이 410 tick이 됐습니다. 이 구성의 tick은 실행한 명령 수에 비례합니다. 올릴 때마다 들어가고 나오는 명령이 그만큼 더해졌다는 뜻이고, 보드에서 걸리는 시간의 비율은 아닙니다.

`volatile`은 컴파일러가 읽기와 쓰기를 없애거나 합치지 못하게 할 뿐, 그 사이에 다른 코드가 들어오는 것은 막지 않습니다.

## 드문 race를 바로 드러내기

위 프로그램을 다섯 번 돌렸을 때 한도를 넘은 횟수는 이랬습니다.

| 방법 | 1회 | 2회 | 3회 | 4회 | 5회 |
|---|---:|---:|---:|---:|---:|
| atomic 두 번 | 138 | 128 | 175 | **0** | 12 |
| compare-exchange | 0 | 0 | 0 | 0 | 0 |

틀린 코드도 네 번째에는 0이었습니다. 이 5초만 봤다면 고쳤다고 믿었을 것입니다. 틈이 명령 몇 개뿐이라 tick이 그 자리에 떨어져야만 드러나고, 컴퓨터가 얼마나 바쁜지에 따라 횟수도 달라집니다.

오래 돌리는 대신 **의심하는 틈에서 일부러 양보합니다.** 확인과 빼기 사이에 `taskYIELD()`를 넣으면 같은 우선순위의 task가 그 자리에서 실행됩니다. 버퍼를 쥔 동안에도 양보하게 해, 송신이 끝나기를 기다리는 상황을 만듭니다. `build.sh`와 `pool.c`는 [글 끝](#직접-돌려-보기)에 있습니다.

```bash
sh build.sh '-DGAP()=taskYIELD()' '-DHOLD()=taskYIELD()' pool.c -o pool-gap && ./pool-gap
```

```text
volatile          borrowed     15194  over the limit   4982  free at end 2
two atomic steps  borrowed     15172  over the limit   4991  free at end 2
compare-exchange  borrowed    160084  over the limit      0  free at end 2
critical section  borrowed      9985  over the limit      0  free at end 2
```

atomic 두 번은 세 번에 한 번꼴로 한도를 넘습니다. 네 번 돌려 4,090~4,992번이었습니다. 같은 자리에 틈을 벌린 compare-exchange는 네 번 모두 0입니다. **틈을 벌렸을 때 틀린 코드는 깨지고 고친 코드는 버티는지** 둘 다 봐야 고쳤다고 할 수 있습니다. critical section 안에는 양보를 넣지 않았으므로, 그 줄은 틈을 벌린 시험을 통과했다는 뜻이 아닙니다.

`volatile`의 `free at end`가 이번에는 2인 것도 볼 만합니다. 양보를 넣은 자리는 확인과 빼기 사이이지, `tx_free--`의 세 명령 사이가 아닙니다. 이 시험은 **벌린 틈만** 검사합니다. 0이 나왔다고 다른 틈까지 없는 것은 아닙니다.

내 코드에 쓸 때는 세 가지를 맞춥니다.

- `taskYIELD()`는 상대의 우선순위가 **같을 때** 씁니다. 더 높은 상대는 돌 수 있었다면 이미 돌고 있을 테니, 양보해도 그 자리에 끼어드는 일이 드뭅니다. 더 낮은 상대에게는 넘어가지 않습니다. 두 경우 모두 시험하는 동안 `vTaskDelay(1)`로 잠들어 상대가 깨어날 시간을 줍니다. 상대가 인터럽트이면 그 자리에서 `NVIC_SetPendingIRQ()`와 `__DSB()`, `__ISB()`로 인터럽트를 일으킵니다.
- 원래 전환될 수 없는 자리에는 넣지 않습니다. critical section 안에서는 포트마다 결과가 다릅니다. Cortex-M은 구간을 나온 뒤에야 전환하므로 시험이 되지 않고, POSIX 포트는 그 자리에서 전환해 없던 race를 만듭니다. `configUSE_PREEMPTION`이 0인 구성에서도 없던 race가 생깁니다.
- 시험이 끝나면 뺍니다. 출시할 빌드에서는 `GAP()`이 비어 있어야 합니다.

## 무엇을 한 덩어리로 묶을까

변수를 하나씩 보지 말고, 언제나 참이어야 하는 문장을 먼저 적습니다. 그 문장이 잠깐 거짓이 되거나 확인한 내용이 낡을 수 있는 구간이 덩어리입니다.

| 지킬 약속 | 덩어리 | task끼리 쓸 것 |
|---|---|---|
| 측정값 하나를 최신으로 읽음 (정렬된 32-bit) | 읽기 한 번, 쓰기 한 번 | 따로 묶지 않음. `atomic_load`/`atomic_store` |
| 횟수를 빠짐없이 셈 | 읽기부터 쓰기까지 | `atomic_fetch_add` |
| 남았을 때만 빌림 | 확인부터 빼기까지 | compare-exchange나 critical section |
| 두 값이 늘 짝이 맞음 | 두 값을 모두 읽거나 쓸 때까지 | critical section이나 mutex |
| 한 task의 SPI 전송이 섞이지 않음 | 전송 시작부터 완료까지 | mutex |
| 데이터가 다 준비된 뒤 알림 | 순서만 지키면 됨 | release/acquire나 큐 |

네 번째 줄에서는 변수를 각각 atomic으로 만들어도 소용이 없습니다. 둘 사이의 틈은 그대로이기 때문입니다. 다섯 번째 줄에서 critical section을 쓰지 않는 것은 전송이 끝날 때까지 인터럽트가 밀리기 때문입니다. mutex는 기다리는 task를 재우고 다른 일을 계속하게 합니다([1-08](/blog/embedded/rtos/practical-internals/part1-08-mutex)).

인터럽트도 같은 데이터를 만진다면 mutex는 쓸 수 없습니다. 코어가 둘 이상이거나 DMA(Direct Memory Access)가 쓰는 데이터라면 인터럽트를 막는 것만으로도 부족합니다. 상대별 선택은 [3-01의 표](/blog/embedded/rtos/practical-internals/part3-01-critical-section#정리)에 있습니다.

덩어리는 약속을 지키는 데 필요한 만큼만 잡습니다. 앞의 예에서 `send()`까지 묶으면 버퍼가 둘인데 한 번에 하나만 보내게 됩니다. 빌리는 순간과 돌려주는 순간만 묶고, 빌린 버퍼는 주인이 정해졌으므로 잠그지 않고 씁니다.

사실 이 예의 `tx_free`는 직접 만들 필요가 없습니다. 최댓값이 2인 counting semaphore가 확인과 빼기를 묶어 주고, 남은 것이 없으면 task를 재우기까지 합니다([1-07](/blog/embedded/rtos/practical-internals/part1-07-semaphore#count로-할-수-있는-다른-일)). 위 코드처럼 실패하자마자 다시 확인하며 도는 것보다 낫습니다.

## Cortex-M0에서는 atomic이 링크되지 않을 수 있습니다

Cortex-M3는 `cas_borrow()`를 `ldrex`와 `strex`로 만듭니다. 두 명령 사이에 인터럽트가 끼어들면 `strex`는 저장하지 않고 실패를 알리므로(Armv7-M Architecture Reference Manual, DDI 0403 A3.4.4), 코드가 다시 시도합니다. Cortex-M0에는 이 명령이 없습니다. 같은 함수를 두 코어용으로 링크해 봅니다.

```c title="borrow.c"
#include <stdatomic.h>
static atomic_int tx_free_a;
int cas_borrow(void)
{
    int n = atomic_load(&tx_free_a);
    while (n > 0) {
        if (atomic_compare_exchange_weak(&tx_free_a, &n, n - 1)) return 1;
    }
    return 0;
}
int main(void) { return cas_borrow(); }
```

```bash
arm-none-eabi-gcc -mcpu=cortex-m3 -mthumb -O2 -nostdlib -e main borrow.c -lgcc -o m3.elf
arm-none-eabi-gcc -mcpu=cortex-m0 -mthumb -O2 -nostdlib -e main borrow.c -lgcc -o m0.elf
```

arm-none-eabi-gcc 16.2.0에서 첫 줄은 통과하고 둘째 줄은 이 메시지로 멈춥니다.

```text
undefined reference to `__atomic_compare_exchange_4'
```

GCC는 그 크기의 연산을 명령으로 만들 수 없으면 [외부 함수를 부릅니다](https://gcc.gnu.org/onlinedocs/gcc/_005f_005fatomic-Builtins.html). 툴체인이나 칩 제조사의 라이브러리가 이 함수를 준다면 링크는 되지만, 안에서 무엇으로 보호하는지 확인해야 인터럽트에서 써도 되는지 알 수 있습니다. Cortex-M0에서는 `taskENTER_CRITICAL()`로 묶는 편이 분명합니다. FreeRTOS의 [`atomic.h`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/atomic.h#L118-L143)에 있는 `Atomic_CompareAndSwap_u32()`도 안에서 인터럽트를 막는 방식입니다.

## 데이터를 쓰고 깃발로 알릴 때

약속이 순서에 관한 것이면 묶지 않고도 지킬 수 있습니다. 측정값 두 개를 쓴 뒤 `ready`를 세우고, 받는 쪽은 `ready`를 본 뒤에 읽는 경우입니다. 깃발을 `volatile`로 만들면 될 것 같습니다.

```c title="order.c"
#include <stdatomic.h>
int sample[2];
volatile int ready_v;
atomic_int ready_a;

void publish_volatile(int a)
{
    sample[0] = a; sample[1] = a * 3;
    ready_v = 1;
}
void publish_release(int a)
{
    sample[0] = a; sample[1] = a * 3;
    atomic_store_explicit(&ready_a, 1, memory_order_release);
}
```

arm-none-eabi-gcc 16.2.0으로 `-mcpu=cortex-m7 -mthumb -O2`를 주면 `publish_volatile()`은 이렇게 됩니다. `r3`이 `sample`의 주소이고, `sample[1]`은 +4, `ready_v`는 +8에 있습니다.

```asm
str  r0, [r3, #0]      @ sample[0]
str  r1, [r3, #8]      @ ready_v = 1
str  r2, [r3, #4]      @ sample[1], after the flag
```

깃발이 `sample[1]`보다 **먼저** 저장됩니다. 이 두 명령 사이에 인터럽트가 `ready_v`를 보면 옛 `sample[1]`을 읽습니다. 컴파일러는 `volatile` 접근끼리의 순서만 지키고 일반 변수는 그 앞뒤로 옮길 수 있습니다. 같은 파일을 `-mcpu=cortex-m3`로 컴파일하면 우연히 순서가 맞습니다. 칩이나 옵션을 바꾼 뒤 갑자기 깨지는 코드가 이런 모양입니다.

`publish_release()`에서는 두 값을 모두 저장한 뒤 `dmb`가 오고, 마지막에 깃발을 저장합니다. **release**로 쓰면 그 앞의 쓰기가 깃발 뒤로 밀리지 않고, 읽는 쪽이 **acquire**로 깃발을 보면 뒤의 읽기가 깃발보다 앞서지 않습니다. 둘을 짝으로 씁니다.

```c title="publication.c"
#include <pthread.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>

static int sample[2];
static atomic_int ready;

static void *producer(void *arg)
{
    (void)arg;
    sample[0] = 14;
    sample[1] = 42;
    atomic_store_explicit(&ready, 1, memory_order_release);
    return NULL;
}
static void *consumer(void *arg)
{
    (void)arg;
    while (!atomic_load_explicit(&ready, memory_order_acquire)) {}
    if (sample[0] != 14 || sample[1] != 42) abort();
    return NULL;
}
int main(void)
{
    pthread_t a, b;
    if (pthread_create(&a, NULL, consumer, NULL) != 0) return 1;
    if (pthread_create(&b, NULL, producer, NULL) != 0) return 1;
    pthread_join(a, NULL);
    pthread_join(b, NULL);
    puts("PASS one-shot release/acquire publication");
}
```

```bash
clang -std=c11 -Wall -Wextra -Werror -pthread publication.c -o publication
./publication
```

PC에서 돌리면 `PASS one-shot release/acquire publication`이 나옵니다. 통과 자체가 증명은 아니고, 순서는 C11의 release/acquire 규칙이 약속합니다. 이 코드는 **한 번만** 알립니다. 받는 쪽이 읽는 동안 `sample`을 다시 쓰면 두 값의 짝이 깨지므로, 되풀이해서 넘길 때는 [큐](/blog/embedded/rtos/practical-internals/part1-09-queues)를 쓰거나 표의 네 번째 줄로 돌아갑니다. 순서 규칙의 자세한 내용은 [Performance Engineering 4-08](/blog/embedded/performance-engineering/part4-08-memory-ordering)에 있습니다. DMA가 채운 버퍼는 이 방법만으로 넘길 수 없습니다. DMA는 release로 깃발을 쓰지 않으므로, 완료 인터럽트나 상태 레지스터로 끝난 것을 먼저 확인합니다. Cortex-M7처럼 데이터 캐시가 있는 코어에서는 캐시 관리도 필요합니다.

## 자주 하는 실수

> ⚠️ 공유 변수에 `volatile`만 붙임

값이 레지스터에 묵지 않게 할 뿐입니다. `tx_free--`의 틈도, 다른 변수와의 순서도 지키지 못합니다.

> ⚠️ 보호하지 않은 접근을 한 곳 남겨 둠

`critical_borrow()`를 쓰면서 돌려줄 때 그냥 `tx_free++`를 하면 그 줄의 틈이 그대로 남습니다. 변수 이름으로 검색해 읽고 쓰는 곳을 모두 찾고, 접근하는 함수를 한 파일에 `static` 변수와 함께 모아 둡니다.

> ⚠️ critical section 안에서 출력하거나 기다림

구간이 길어진 만큼 인터럽트가 늦어집니다. 값만 복사하고 나와서 출력합니다. `vTaskDelay()`처럼 잠드는 함수도 부르지 않습니다. Cortex-M에서는 그 자리에서 잠들지 않고 전환이 구간의 끝까지 미뤄져, 기다린 줄 알고 다음 줄을 실행합니다. 얼마까지 막아도 되는지는 [3-01](/blog/embedded/rtos/practical-internals/part3-01-critical-section#얼마나-오래-막아도-되는가)에서 계산합니다.

> ⚠️ 여러 코어에서 변수를 나눴는데 느려짐

코어마다 자기 카운터만 올려도 두 카운터가 같은 캐시 라인에 있으면 서로 느려집니다. 값은 틀리지 않으므로 race와 다른 문제입니다. 여러 코어가 캐시를 두고 일하는 칩에서만 생기며, [Performance Engineering 4-02](/blog/embedded/performance-engineering/part4-02-false-sharing)에서 재고 고칩니다.

## 정리

- 개수가 틀리면 빼기나 더하기 하나가 사라진 것이고, 개수는 맞는데 한도를 넘으면 확인이 낡은 것입니다.
- 앞의 것은 변수를 atomic으로 바꾸면 낫습니다. 뒤의 것은 확인과 변경을 한 덩어리로 묶어야 낫습니다.
- 드문 race는 의심하는 틈에서 양보해 드러냅니다. 틀린 코드가 깨지고 고친 코드가 버티는 것을 함께 확인합니다.
- 깃발로 알릴 때는 `volatile`이 아니라 release와 acquire를 씁니다.

다음 편은 **semaphore**입니다. 이 글의 `tx_free`처럼 개수를 세면서, 없을 때는 task를 재우는 도구입니다.

## 직접 돌려 보기

`FreeRTOSConfig.h`는 [3-07](/blog/embedded/rtos/practical-internals/part3-07-queue-impl#직접-돌려-보기)의 것을 그대로 씁니다. 빌드 명령이 길어 `build.sh`에 적어 둡니다.

```bash title="build.sh"
P=k/portable/ThirdParty/GCC/Posix
cc -O2 -Wall -D_DARWIN_C_SOURCE -I. -Ik/include -I$P "$@" k/tasks.c k/queue.c k/list.c \
   k/portable/MemMang/heap_3.c $P/port.c $P/utils/wait_for_event.c -pthread
```

```bash
git clone --depth 1 -b V11.2.0 https://github.com/FreeRTOS/FreeRTOS-Kernel k
sh build.sh pool.c -o pool && ./pool
```

<details>
<summary>pool.c 전체</summary>

```c title="pool.c"
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include "FreeRTOS.h"
#include "task.h"

#ifndef GAP
#define GAP()                             /* runs between the check and the take */
#endif
#ifndef HOLD
#define HOLD() for (volatile int i = 0; i < 20; i++) {}     /* fill and send */
#endif
enum { POOL = 2, TASKS = 3 };

static volatile int tx_free;               /* buffers left */
static atomic_int   tx_free_a;             /* the same count as an atomic */
static atomic_int   users;                 /* buffers really in use */

static int plain_borrow(void)             /* volatile, no protection */
{
    if (tx_free > 0) { GAP(); tx_free--; return 1; }
    return 0;
}
static void plain_give_back(void) { tx_free++; }

static int steps_borrow(void)             /* two atomic steps */
{
    if (atomic_load(&tx_free_a) > 0) {
        GAP();
        atomic_fetch_sub(&tx_free_a, 1);
        return 1;
    }
    return 0;
}
static int cas_borrow(void)               /* one step: take only if unchanged */
{
    int n = atomic_load(&tx_free_a);
    while (n > 0) {
        GAP();
        if (atomic_compare_exchange_weak(&tx_free_a, &n, n - 1)) return 1;
    }
    return 0;
}
static void atomic_give_back(void) { atomic_fetch_add(&tx_free_a, 1); }

static int critical_borrow(void)          /* check and take in one section */
{
    int ok = 0;
    taskENTER_CRITICAL();
    if (tx_free > 0) { tx_free--; ok = 1; }
    taskEXIT_CRITICAL();
    return ok;
}
static void critical_give_back(void)
{
    taskENTER_CRITICAL();
    tx_free++;
    taskEXIT_CRITICAL();
}

static const struct version {
    const char *name;
    int  (*borrow)(void);
    void (*give_back)(void);
} versions[] = {
    { "volatile",         plain_borrow,    plain_give_back },
    { "two atomic steps", steps_borrow,    atomic_give_back },
    { "compare-exchange", cas_borrow,      atomic_give_back },
    { "critical section", critical_borrow, critical_give_back },
};
static const struct version *v;
static volatile int stop, running;
static atomic_uint borrowed, shared;

static void sender(void *arg)             /* priority 1, time-sliced */
{
    (void)arg;
    while (!stop) {
        if (!v->borrow()) continue;
        if (atomic_fetch_add(&users, 1) >= POOL) atomic_fetch_add(&shared, 1);
        HOLD();
        atomic_fetch_sub(&users, 1);
        v->give_back();
        atomic_fetch_add(&borrowed, 1);
    }
    taskENTER_CRITICAL(); running--; taskEXIT_CRITICAL();
    vTaskSuspend(NULL);
}
static void control(void *arg)            /* priority 2 */
{
    (void)arg;
    for (unsigned k = 0; k < sizeof versions / sizeof versions[0]; k++) {
        v = &versions[k];
        tx_free = POOL; tx_free_a = POOL;
        users = 0; borrowed = 0; shared = 0; stop = 0; running = TASKS;
        for (int i = 0; i < TASKS; i++)
            xTaskCreate(sender, "tx", configMINIMAL_STACK_SIZE, NULL, 1, NULL);
        vTaskDelay(pdMS_TO_TICKS(5000));
        stop = 1;
        while (running) vTaskDelay(1);
        int left = (v->borrow == plain_borrow || v->borrow == critical_borrow)
                       ? tx_free : atomic_load(&tx_free_a);
        printf("%-16s  borrowed %9u  over the limit %6u  free at end %d\n",
               v->name, atomic_load(&borrowed), atomic_load(&shared), left);
    }
    exit(0);
}
int main(void)
{
    xTaskCreate(control, "control", configMINIMAL_STACK_SIZE, NULL, 2, NULL);
    vTaskStartScheduler();
    return 0;
}
```

</details>

PC의 결과는 macOS 27.2.1, M2 Pro, Apple clang 21.0.0에서 얻었습니다. 다른 작업이 함께 도는 상태였습니다. 틈의 길이와 전환 횟수가 보드와 다르므로 횟수를 그대로 옮겨 쓰지 않습니다. 옮겨 쓸 수 있는 것은 어느 방법이 깨지고 어느 방법이 버티는가입니다. `race.c`의 결과는 FreeRTOS V11.2.0 `ARM_CM3`, arm-none-eabi-gcc 16.2.0 `-O2`, QEMU 11.2.0 `mps2-an385 -icount shift=5`에서 두 번 같게 나왔습니다. 두 task의 우선순위는 2입니다. 보드용으로 빌드하려면 startup 파일과 링커 스크립트가 더 필요하고, 한 벌이 [3-04](/blog/embedded/rtos/practical-internals/part3-04-priority-inversion#전체-코드로-재현하기)에 있습니다.

## 근거 자료

- [C11 초안 N1570](https://www.open-std.org/jtc1/sc22/wg14/www/docs/n1570.pdf) 5.1.2.4(data race와 순서), 7.17.7.4(compare-exchange)
- [GCC `__atomic` 내장 함수](https://gcc.gnu.org/onlinedocs/gcc/_005f_005fatomic-Builtins.html): 명령으로 만들 수 없을 때 외부 함수를 부르는 조건
- FreeRTOS V11.2.0 [`atomic.h`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/atomic.h), [`semphr.h` L703](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/semphr.h#L703)(mutex는 ISR에서 쓸 수 없음)

## 관련 항목

- [1-05: 인터럽트와 RTOS](/blog/embedded/rtos/practical-internals/part1-05-interrupts-rtos) — `counter++`가 세 명령으로 나뉘는 역어셈블리
- [1-07: Semaphore 개념](/blog/embedded/rtos/practical-internals/part1-07-semaphore) — 다음 편. 개수를 세고 기다리는 도구
- [3-01: Critical Section 구현](/blog/embedded/rtos/practical-internals/part3-01-critical-section) — 끼어드는 상대별로 막는 방법과 막아도 되는 시간
- [Performance Engineering 4-01: Concurrency 기초](/blog/embedded/performance-engineering/part4-01-concurrency-basics) — 여러 코어의 Linux에서 같은 손실을 잰 결과
