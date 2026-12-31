---
title: "Static Allocation — 정적 storage와 초기화·heap 경계"
slug: "embedded/rtos/practical-internals/part4-04-static-allocation"
date: 2026-05-07T09:36:00
description: "FreeRTOS 객체를 모두 정적으로 바꿨는데도 이미지에는 malloc이 남아 있습니다. 누가 끌고 왔는지 찾아 없애고, 다시 들어오면 링크가 실패하게 만듭니다. 정적 할당이 없애 주는 고장과 그대로 남는 고장도 나눕니다."
series: "Practical RTOS Internals"
seriesOrder: 36
tags: [static, deterministic, misra, do-178c, linker]
topics: ["embedded", "embedded/rtos"]
---

## 한 줄 요약

> **정적 할당은 "메모리가 모자라다"는 고장을 실행 중에서 링크할 때로 옮깁니다.** 다만 커널의 heap을 끈 것이 heap이 없다는 뜻은 아닙니다. C 라이브러리까지 확인하고, 링커가 대신 지키게 합니다. 스택 크기는 여전히 내가 정해야 합니다.

## 어떤 문제를 푸는가

센서 값을 읽는 task와 로그를 만드는 task가 있는 펌웨어입니다. 오래 돌리는 제품이라 heap을 쓰지 않기로 했습니다. task, queue, 스택을 모두 배열로 바꾸고 `configSUPPORT_DYNAMIC_ALLOCATION`을 0으로 두었습니다. `heap_4.c`도 빌드에서 뺐습니다. 경고 없이 링크됩니다. 그런데 이미지를 들여다보면 이렇습니다.

```text
$ arm-none-eabi-nm app.elf | grep -E " (_malloc_r|_dtoa_r|_sbrk)$"
08002530 T _dtoa_r
080033fc T _malloc_r
08004f90 T _sbrk
```

heap을 없앤 줄 알았는데 `malloc`이 들어 있습니다. 범인은 로그의 한 줄이었습니다.

```c
snprintf( line, sizeof line, "%.1f C", (double) r.celsius );
```

이 글은 이 펌웨어를 정말로 heap 없이 만들고, 다음에 누가 다시 넣으면 빌드가 막도록 합니다. FreeRTOS V11.2.0의 Cortex-M4F 포트와 Arm GNU Toolchain 14.2.Rel1로 빌드했습니다. 전체 파일은 [글 끝](#직접-돌려-보기)에 있습니다. 링크한 결과를 읽는 글이며, 보드에서 실행하지는 않았습니다.

## 자리를 내가 줍니다

동적 할당과 정적 할당은 같은 객체를 만듭니다. 다른 것은 메모리를 누가 주느냐입니다. `xQueueCreate()`는 커널의 heap에서 가져오고, `xQueueCreateStatic()`은 내가 준 배열을 씁니다.

```c
static StaticQueue_t readings_control;                          /* the kernel's bookkeeping */
static uint8_t readings_storage[ 16 * sizeof( Reading ) ];      /* the items themselves */

readings = xQueueCreateStatic( 16, sizeof( Reading ), readings_storage, &readings_control );
```

mutex와 semaphore는 담을 데이터가 없으므로 관리용 구조체 하나만 줍니다. event group의 `xEventGroupCreateStatic()`도 같습니다.

```c
static StaticSemaphore_t bus_control;

bus = xSemaphoreCreateMutexStatic( &bus_control );
```

task에는 둘을 줍니다. TCB(Task Control Block, task의 상태를 적은 구조체)가 될 `StaticTask_t` 하나와 스택 배열 하나입니다. 스택 크기의 단위는 바이트가 아니라 **word**입니다. Cortex-M에서는 4바이트이므로 512는 2 KB입니다. Zephyr의 `K_THREAD_DEFINE()`은 [바이트로 받으므로](https://github.com/zephyrproject-rtos/zephyr/blob/v3.7.0/include/zephyr/kernel.h#L767) 숫자를 그대로 옮기면 4배가 틀립니다.

```c
static StaticTask_t log_tcb;
static StackType_t log_stack[ STACK ];                          /* words, not bytes */

xTaskCreateStatic( log_task, "log", STACK, NULL, 1, log_stack, &log_tcb );
```

얻는 것은 두 가지입니다.

**모자라면 링크가 실패합니다.** 스택을 두 배, 다섯 배로 키우다가 RAM 20 KB를 넘기면 이미지가 만들어지지 않습니다. `noheap.ld`와 `-DNO_HEAP`은 뒤에서 heap을 없앤 판이고, 여기서는 `STACK`만 봅니다.

```text
$ sh build.sh noheap.ld -DNO_HEAP -DSTACK=2560
ld: app.elf section `.bss' will not fit in region `RAM'
ld: region `RAM' overflowed by 3437 bytes
```

heap을 쓸 때는 같은 실수가 빌드를 통과합니다. heap 배열의 크기는 그대로이기 때문입니다. 대신 보드에서 `xTaskCreate()`가 실패를 돌려주고, 그 반환값을 보지 않으면 task 하나가 없는 채로 돕니다.

**어디에 얼마를 쓰는지 이름으로 보입니다.** 큰 것 다섯 개입니다. 둘째 칸이 16진수 바이트 수입니다.

```text
$ arm-none-eabi-nm -S --size-sort app.elf | grep " b " | tail -5
2000184c 00000064 b pxReadyTasksLists
20001594 00000200 b uxIdleTaskStack.2
20001148 00000400 b uxTimerTaskStack.0
200000b0 00000800 b log_stack
200008b0 00000800 b sensor_stack
```

## Idle·Timer Task의 Storage

위의 목록에는 만든 적 없는 스택이 둘 있습니다. 커널이 스스로 만드는 idle task와 timer task의 것입니다. 이들도 정적이어야 하므로 자리를 정해야 합니다. 정하지 않으면 `vApplicationGetIdleTaskMemory`가 없다는 링크 오류가 납니다.

| 방법 | 설정 | 고를 때 |
|---|---|---|
| 커널에 맡김 | [`configKERNEL_PROVIDED_STATIC_MEMORY`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L8740-L8778)를 1로 | 보통은 이쪽. MPU 포트에서는 [쓸 수 없음](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L47-L49) |
| 함수 두 개를 직접 작성 | 기본값(0) | 스택을 특정 RAM에 두거나 V11 이전 커널을 쓸 때 |

직접 쓰는 함수는 이런 모양입니다. timer용 `vApplicationGetTimerTaskMemory()`도 같습니다.

```c
void vApplicationGetIdleTaskMemory( StaticTask_t **tcb, StackType_t **stack,
                                    configSTACK_DEPTH_TYPE *words )
{
    static StaticTask_t idle_tcb;
    static StackType_t idle_stack[ configMINIMAL_STACK_SIZE ];
    *tcb = &idle_tcb;
    *stack = idle_stack;
    *words = configMINIMAL_STACK_SIZE;
}
```

셋째 인자의 형은 커널 버전마다 다릅니다. [V10.4.3](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V10.4.3/include/task.h#L1644-L1646)은 `uint32_t *`라서 위의 코드가 `conflicting types` 오류를 냅니다. 쓰는 커널의 `task.h`에 있는 선언을 베낍니다.

timer task의 스택은 `configTIMER_TASK_STACK_DEPTH`로 정합니다. timer 콜백이 모두 이 스택에서 돌기 때문에 콜백이 깊어지면 여기를 키웁니다.

## 남은 heap을 찾습니다

`configSUPPORT_DYNAMIC_ALLOCATION`을 0으로 두면 `xTaskCreate()`의 선언이 사라집니다. 부르면 컴파일이 멈추므로 커널 쪽은 확실합니다. C 라이브러리는 이 설정을 모릅니다.

누가 `malloc`을 끌고 왔는지는 map 파일의 앞부분에 있습니다. 여기에는 파일마다 처음 끌고 온 쪽 하나만 나옵니다. 부르는 함수를 모두 뽑으려면 [Embedded C++ 3-01](/blog/embedded/embedded-cpp/part3-01-no-dynamic-alloc#누가-할당하는지-링커에게-묻기)의 스크립트를 씁니다. 위는 들어온 파일이고, 아래는 그것을 필요로 한 파일입니다. 경로는 줄였습니다.

```text
$ grep -A1 "^/.*mallocr.o)$" app.map
.../libc_nano.a(libc_a-mallocr.o)
        .../libc_nano.a(libc_a-nano-svfprintf.o) (_malloc_r)
```

`svfprintf`는 `snprintf()`의 속입니다. 여기서 두 가지를 구분해야 합니다.

- **들어 있다고 해서 꼭 불리는 것은 아닙니다.** newlib-nano의 `snprintf()`에는 `asprintf()`와 함께 쓰는 할당 코드가 있어서, 정수만 찍어도 `_malloc_r`이 이미지에 들어옵니다.
- **이 경우는 불립니다.** `%.1f`는 실수를 십진수로 바꾸는 `_dtoa_r()`을 지나는데, 이 함수가 계산에 쓸 큰 정수를 heap에서 가져옵니다.

불리면 어떻게 될까요? newlib은 `_sbrk()`를 불러 메모리를 얻습니다. 예제처럼 `nosys.specs`가 주는 `_sbrk()`는 링커 스크립트의 `end`부터 주소를 늘려 줄 뿐, **RAM이 끝났는지 확인하지 않습니다.** 역어셈블하면 더하고 저장하고 돌아가는 명령뿐입니다. 정적으로 배치를 마친 RAM 뒤쪽을 아무도 모르게 쓰는 셈입니다. 보드 제조사가 준 `_sbrk()`는 다를 수 있으니 읽어 봅니다.

게다가 `malloc()`은 여러 task가 함께 부르면 잠금이 필요합니다. 기본 `__malloc_lock()`은 FreeRTOS를 모릅니다([4-02](/blog/embedded/rtos/practical-internals/part4-02-freertos-heap)).

### 없애고, 다시 못 들어오게 합니다

온도는 소수 한 자리면 충분하므로 10배 한 정수로 바꿔 직접 찍습니다. `205`를 `20.5 C`로 쓰는 열 줄 남짓한 함수입니다. 반올림하지 않고 버리므로 `%.1f`와 마지막 자리가 0.1 다를 수 있습니다. 결과를 비교합니다.

| | `snprintf`와 `%.1f` | 직접 만든 함수 |
|---|---:|---:|
| Flash | 20,884바이트 | 5,604바이트 |
| RAM | 8,328바이트 | 7,533바이트 |
| `malloc`, `sbrk`가 든 심벌 | 11개 | **0개** |

한 번 없앤 것은 다시 들어옵니다. 다음 사람이 디버그용 `printf()` 한 줄을 더하면 끝입니다. 그래서 링커 스크립트에 한 줄을 넣습니다.

```text
ASSERT( !DEFINED( _malloc_r ) && !DEFINED( pvPortMalloc ), "something in this image uses a heap" )
```

`snprintf`를 쓴 원래 코드를 이 스크립트로 빌드하면 이미지가 나오지 않습니다.

```text
$ sh build.sh noheap.ld -u _printf_float
ld: something in this image uses a heap
collect2: error: ld returned 1 exit status
```

`_malloc_r`은 newlib의 이름입니다. 다른 C 라이브러리라면 `nm`으로 이름을 먼저 확인합니다. 초기화할 때만 heap을 허용하는 정책이라면 이 줄은 너무 엄격합니다. 그때는 [호출을 가로채 초기화 뒤에만 막는 방법](/blog/embedded/embedded-cpp/part3-01-no-dynamic-alloc#초기화-때만-허용한다면)을 씁니다. C++의 `new`와 컨테이너를 바꾸는 방법도 그 글에 있습니다.

## 같은 자리를 두 번 주면

정적 할당에는 heap에 없던 실수가 하나 있습니다. UART가 두 개라서 task를 만드는 함수를 하나 두었습니다.

```c
static TaskHandle_t start_uart( const char *name, int priority )
{
    static StaticTask_t tcb;              /* one pair for every call: this is the bug */
    static StackType_t stack[ 128 ];
    return xTaskCreateStatic( body, name, 128, NULL, priority, stack, &tcb );
}
```

`static` 지역 변수는 부를 때마다 새로 생기지 않습니다. 두 번 부르면 두 task가 같은 TCB와 스택을 씁니다. `xTaskCreateStatic()`은 배열이 비어 있는지 알 방법이 없어 두 번 다 성공합니다. 실제 커널 코드를 PC에서 돌린 결과입니다.

```text
$ ./shared
same task: yes
uart1 is called uart2, priority 2
tasks counted by the kernel: 2
first item of ready list 3 says it is in list 2
```

커널은 task가 둘이라고 세지만 실제로는 하나입니다. 게다가 우선순위 3의 list에는 아직 이 TCB가 걸려 있는데, TCB는 자기가 2의 list에 있다고 합니다. list가 깨진 것이고, 증상은 나중에 엉뚱한 곳에서 HardFault나 멈춤으로 나옵니다. `configASSERT()`도 이 실행에서는 걸리지 않았습니다.

여러 개를 만들 함수라면 자리를 밖에서 받습니다. 만든 뒤에 핸들이 서로 다른지 `configASSERT()`로 한 번 확인하는 것도 쌉니다.

```c
typedef struct { StaticTask_t tcb; StackType_t stack[ 128 ]; } UartTask;
static UartTask uart1_task, uart2_task;

TaskHandle_t start_uart( UartTask *t, const char *name, int priority );
```

같은 이유로 함수 안의 `static`이 아닌 지역 배열을 넘기면 안 됩니다. 함수가 끝나면 그 자리는 다른 호출의 스택이 됩니다. **자리는 객체보다 오래 살아야 합니다.** 지운 task의 자리를 다시 쓰는 경우도 조심합니다. 자기 자신을 지운 task의 TCB는 idle task가 정리를 마칠 때까지 커널이 쓰고 있습니다.

## Stack Size 계산 — -fstack-usage

정적으로 바꿔도 스택의 크기는 맞혀야 합니다. 스택 배열은 링크할 때 자리가 정해질 뿐, 넘치면 바로 옆의 변수를 덮는 것은 똑같습니다. 앞의 `log_stack`은 512 word, 곧 2 KB입니다. 근거 없이 넣은 값이니 계산해 봅니다.

`-fstack-usage`를 붙여 컴파일하면 파일마다 `.su`가 생기고, 함수가 쓰는 바이트가 적힙니다. 가장 깊은 호출 길을 따라 더합니다.

```text
$ sh build.sh noheap.ld -DNO_HEAP -fstack-usage
$ grep log_task app.elf-app.su
app.c:39:13:log_task	32	static
$ grep xQueueReceive app.elf-queue.su | head -1
FreeRTOS-Kernel/queue.c:1505:12:xQueueReceive	40	static
$ grep -E "(xTaskResumeAll|xTaskIncrementTick).part" app.elf-tasks.su
FreeRTOS-Kernel/tasks.c:4725:12:xTaskIncrementTick.part.0	48	static
FreeRTOS-Kernel/tasks.c:4011:12:xTaskResumeAll.part.0	48	static
```

| 몫 | 바이트 |
|---|---:|
| `log_task` → `xQueueReceive` → `xTaskResumeAll` → `xTaskIncrementTick` | 32 + 40 + 48 + 48 = 168 |
| task를 바꿀 때 저장하는 레지스터. 실수를 쓰는 task라 51 word | 204 |
| 합계 | **372바이트 = 93 word** |

512 word 가운데 93 word입니다. 이 값은 빌드 옵션에 따라 달라집니다. `-fdata-sections` 하나만 빼도 48이 32와 28로 줄었으니, 제품에 쓸 옵션 그대로 잽니다. 여기에는 맨 끝의 작은 함수들이 빠져 있습니다. 67 word를 여유로 더해 160 word로 시작하면 task 하나에서 1.4 KB가 남습니다. 160이 충분한지는 실행해서 남은 양을 재고 정합니다. 원래의 `snprintf`를 썼다면 `_printf_float()`와 `_dtoa_r()` 두 함수만으로 224바이트가 더 듭니다(역어셈블해서 센 값).

`.su`의 셋째 칸도 봅니다. `static`이면 적힌 값이 전부이고, `dynamic`이면 실행할 때 더 늘어날 수 있습니다. `dynamic,bounded`는 적힌 값이 상한입니다. 함수 포인터, 재귀, 이미 컴파일된 라이브러리는 `.su`에 나오지 않으므로 따로 더합니다. 계산한 값을 실행해서 확인하고 넘침을 잡는 방법은 [4-06](/blog/embedded/rtos/practical-internals/part4-06-stack-overflow)에 있습니다.

## 자리가 있어도 초기화는 따로입니다

정적 변수의 자리는 링크할 때 정해지지만, 값은 부팅할 때 startup 코드가 채웁니다. startup이 모르는 곳에 두면 채워지지 않습니다.

| 둔 것 | 빠지기 쉬운 것 | 증상 |
|---|---|---|
| `NOLOAD` section의 변수(빠른 RAM, 외부 SDRAM) | 0으로 채우기. startup은 보통 `.bss`만 지움 | 전원을 켤 때마다 다른 값 |
| C++ 전역 객체 | `.init_array`의 생성자 부르기 | 멤버가 모두 0 |
| 외부 SDRAM의 배열 | 메모리 컨트롤러를 먼저 켜기 | 첫 접근에서 fault 또는 쓰레기 값 |

FreeRTOS에 넘기는 TCB와 스택은 커널이 만들 때 초기화하므로 첫째 줄의 영향을 받지 않습니다. 직접 읽는 버퍼와 상태 변수가 문제입니다. section을 나누는 법은 [Embedded C++ 1-07](/blog/embedded/embedded-cpp/part1-07-linker-scripts), 생성자 순서는 [1-06](/blog/embedded/embedded-cpp/part1-06-startup-code)에서 다룹니다.

## 무엇이 없어지고 무엇이 남나

| 고장 | 정적으로 바꾸면 |
|---|---|
| 실행 중에 메모리가 모자람 | 없어짐. 링크가 실패함 |
| 조각나서 할당 실패 | 없어짐 |
| 할당에 걸리는 시간이 들쭉날쭉함 | 없어짐 |
| 스택 넘침 | **그대로** |
| 배열 범위를 벗어난 쓰기 | **그대로** |
| 같은 자리를 두 번 쓰기 | **새로 생김** |

치르는 값은 RAM입니다. 가끔만 쓰는 것도 늘 자리를 차지합니다. 이렇게 정합니다.

- **개수가 정해져 있고 끝까지 사는 것**(task, queue, mutex)은 정적으로 둡니다.
- **크기는 같은데 개수가 오르내리는 것**(패킷, 메시지)은 정적 배열을 나눠 쓰는 [memory pool](/blog/embedded/rtos/practical-internals/part4-05-memory-pool)로 둡니다. 바닥났을 때 할 일을 정해야 합니다.
- **크기도 개수도 미리 알 수 없는 것**만 heap에 둡니다. 어떤 heap을 쓸지는 [4-02](/blog/embedded/rtos/practical-internals/part4-02-freertos-heap)에 있습니다. 이때는 위의 `ASSERT`를 쓸 수 없습니다.

MISRA나 DO-178C 같은 규격에 맞춰야 한다면 무엇을 증거로 낼지는 해당 문서와 심사 기관에 확인합니다. 이 글의 `ASSERT`, `nm` 출력, `.su`는 "heap을 쓰지 않는다"와 "스택이 충분하다"를 보일 때 쓸 수 있는 자료입니다.

## 정리

- 커널의 heap을 끄는 것과 이미지에 heap이 없는 것은 다릅니다. `nm`과 map 파일로 확인하고 `ASSERT`로 지킵니다.
- 정적 할당은 메모리 부족을 링크할 때 알려 줍니다. 스택이 모자란 것은 알려 주지 않습니다.
- 만드는 함수 안에 `static` 자리를 두고 두 번 부르면 두 task가 같은 자리를 씁니다.

[다음 편](/blog/embedded/rtos/practical-internals/part4-05-memory-pool)에서는 고정 크기 block을 돌려 쓰면서 반납을 빠뜨리거나 두 번 한 곳을 찾습니다.

## 직접 돌려 보기

`app.c`는 task 두 개짜리 펌웨어입니다. startup과 벡터 테이블이 없어서 보드에 올릴 수는 없고, 링크 결과를 보는 데 씁니다.

```c title="app.c"
#include <stdio.h>
#include "FreeRTOS.h"
#include "task.h"
#include "queue.h"

#ifndef STACK
#define STACK 512                                       /* words, not bytes */
#endif
typedef struct { float celsius; } Reading;

static StaticTask_t sensor_tcb, log_tcb;
static StackType_t sensor_stack[ STACK ], log_stack[ STACK ];
static StaticQueue_t readings_control;
static uint8_t readings_storage[ 16 * sizeof( Reading ) ];
static QueueHandle_t readings;
char line[ 32 ];                                        /* a UART driver would send this */

static void sensor( void *arg )
{
    (void) arg;
    for( Reading r = { 20.5f };; r.celsius += 0.5f )
    {
        xQueueSend( readings, &r, portMAX_DELAY );
        vTaskDelay( 100 );
    }
}
#ifdef NO_HEAP
static void format_tenths( char *out, int tenths )      /* 205 -> "20.5 C" */
{
    char digits[ 12 ];
    int n = 0;
    unsigned v = tenths < 0 ? 0u - (unsigned) tenths : (unsigned) tenths;
    do { digits[ n++ ] = (char) ( '0' + v % 10 ); v /= 10; } while( v || n < 2 );
    if( tenths < 0 ) *out++ = '-';
    while( n > 1 ) *out++ = digits[ --n ];
    *out++ = '.'; *out++ = digits[ 0 ]; *out++ = ' '; *out++ = 'C'; *out = 0;
}
#endif
static void log_task( void *arg )
{
    (void) arg;
    for( Reading r;; )
    {
        xQueueReceive( readings, &r, portMAX_DELAY );
#ifdef NO_HEAP
        format_tenths( line, (int) ( r.celsius * 10.0f ) );
#else
        snprintf( line, sizeof line, "%.1f C", (double) r.celsius );
#endif
    }
}

int main( void )
{
    readings = xQueueCreateStatic( 16, sizeof( Reading ), readings_storage, &readings_control );
    xTaskCreateStatic( sensor, "sensor", STACK, NULL, 2, sensor_stack, &sensor_tcb );
    xTaskCreateStatic( log_task, "log", STACK, NULL, 1, log_stack, &log_tcb );
    vTaskStartScheduler();
    for( ;; ) { }
}
```

```c title="FreeRTOSConfig.h"
#include <assert.h>
#define configUSE_PREEMPTION                    1
#define configUSE_IDLE_HOOK                     0
#define configUSE_TICK_HOOK                     0
#define configUSE_TIMERS                        1
#define configTIMER_TASK_PRIORITY               3
#define configTIMER_QUEUE_LENGTH                4
#define configTIMER_TASK_STACK_DEPTH            256
#define configCPU_CLOCK_HZ                      100000000
#define configTICK_RATE_HZ                      1000
#define configTICK_TYPE_WIDTH_IN_BITS           TICK_TYPE_WIDTH_32_BITS
#define configMAX_PRIORITIES                    5
#define configMINIMAL_STACK_SIZE                128
#define configKERNEL_INTERRUPT_PRIORITY         0xf0
#define configMAX_SYSCALL_INTERRUPT_PRIORITY    0x50
#define configASSERT( x )                       do { if( !( x ) ) for( ;; ) { } } while( 0 )
#define INCLUDE_vTaskDelay                      1

#define configSUPPORT_STATIC_ALLOCATION         1
#define configSUPPORT_DYNAMIC_ALLOCATION        0
#define configKERNEL_PROVIDED_STATIC_MEMORY     1
```

```text title="board.ld"
MEMORY
{
    FLASH (rx)  : ORIGIN = 0x08000000, LENGTH = 128K
    RAM   (rwx) : ORIGIN = 0x20000000, LENGTH = 20K
}
ENTRY( main )
SECTIONS
{
    .text  : { *(.text* .rodata*) } > FLASH
    .ARM.exidx : { *(.ARM.exidx*) } > FLASH
    .data  : { *(.data*) } > RAM AT > FLASH
    .bss   : { *(.bss* COMMON) } > RAM
    .main_stack (NOLOAD) : { . = . + 1K; } > RAM        /* main() and interrupts */
    end = .;                                            /* newlib's _sbrk() starts its heap here */
}
```

```bash title="build.sh"
# usage: sh build.sh LINKER_SCRIPT [extra flags]
A=${A:-arm-none-eabi-}
K=FreeRTOS-Kernel
SCRIPT=$1; shift
${A}gcc -mcpu=cortex-m4 -mthumb -mfloat-abi=hard -mfpu=fpv4-sp-d16 -O2 -ffunction-sections -fdata-sections \
    -I. -I$K/include -I$K/portable/GCC/ARM_CM4F "$@" \
    app.c $K/tasks.c $K/queue.c $K/list.c $K/timers.c $K/portable/GCC/ARM_CM4F/port.c \
    -specs=nano.specs -specs=nosys.specs -nostartfiles -T $SCRIPT -Wl,--gc-sections \
    -Wl,--print-memory-usage -Wl,-Map=app.map -o app.elf
```

`noheap.ld`는 `board.ld` 끝에 `ASSERT` 한 줄을 더한 것입니다. newlib-nano는 `-u _printf_float`를 줘야 `%f`를 찍습니다.

```bash
git clone --depth 1 -b V11.2.0 https://github.com/FreeRTOS/FreeRTOS-Kernel.git
cp board.ld noheap.ld
echo 'ASSERT( !DEFINED( _malloc_r ) && !DEFINED( pvPortMalloc ), "something in this image uses a heap" )' >> noheap.ld

sh build.sh board.ld -u _printf_float      # links, with malloc inside
sh build.sh noheap.ld -u _printf_float     # refused
sh build.sh noheap.ld -DNO_HEAP            # links, no heap
sh build.sh noheap.ld -DNO_HEAP -DSTACK=2560   # refused: RAM overflow
```

`nosys.specs`를 쓰면 `_write is not implemented` 같은 경고가 함께 나옵니다. 화면에 찍을 장치가 없다는 뜻이고, 예제에는 상관없습니다.

같은 자리를 두 번 주는 예제는 PC에서 돌립니다. [2-02](/blog/embedded/rtos/practical-internals/part2-02-blocked-list#직접-돌려-보기)의 `host.h`와 [2-01](/blog/embedded/rtos/practical-internals/part2-01-ready-list#재현-커널을-pc에서-돌리기)의 `FreeRTOSConfig.h`를 다른 디렉터리에 두고 씁니다.

```c title="shared.c"
#include "host.h"

static TaskHandle_t start_uart( const char *name, int priority )
{
    static StaticTask_t tcb;              /* one pair for every call: this is the bug */
    static StackType_t stack[ 128 ];
    return xTaskCreateStatic( body, name, 128, NULL, priority, stack, &tcb );
}

int main( void )
{
    TaskHandle_t uart1 = start_uart( "uart1", 3 );
    TaskHandle_t uart2 = start_uart( "uart2", 2 );
    printf( "same task: %s\n", uart1 == uart2 ? "yes" : "no" );
    printf( "uart1 is called %s, priority %lu\n", pcTaskGetName( uart1 ), uart1->uxPriority );
    printf( "tasks counted by the kernel: %lu\n", uxTaskGetNumberOfTasks() );
    ListItem_t *first = listGET_HEAD_ENTRY( &pxReadyTasksLists[ 3 ] );
    printf( "first item of ready list 3 says it is in list %d\n", (int) ( ( List_t * ) first->pxContainer - pxReadyTasksLists ) );
}
```

```bash
clang -std=c11 -DconfigSUPPORT_STATIC_ALLOCATION=1 -DconfigKERNEL_PROVIDED_STATIC_MEMORY=1 \
    -I. -IFreeRTOS-Kernel/include -IFreeRTOS-Kernel shared.c FreeRTOS-Kernel/list.c -o shared && ./shared
```

## 근거 자료

- [FreeRTOS V11.2.0 `tasks.c`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c): 정적 생성(L1331), 커널이 주는 자리(L8740). [`task.h`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/task.h#L384): 동적 API의 조건부 선언
- [GNU ld: `ASSERT`](https://sourceware.org/binutils/docs/ld/Miscellaneous-Commands.html), [`DEFINED`](https://sourceware.org/binutils/docs/ld/Builtin-Functions.html), [`NOLOAD`](https://sourceware.org/binutils/docs/ld/Output-Section-Type.html)
- [GCC 14.2: `-fstack-usage`](https://gcc.gnu.org/onlinedocs/gcc-14.2.0/gcc/Developer-Options.html)

## 관련 항목

- [4-01: 실시간 메모리 요구사항](/blog/embedded/rtos/practical-internals/part4-01-realtime-memory) — heap의 할당 시간이 얼마나 길어질 수 있는지
- [4-06: Stack Overflow 탐지](/blog/embedded/rtos/practical-internals/part4-06-stack-overflow) — 계산한 스택 크기를 실행해서 확인하기
- [Embedded C++ 3-01](/blog/embedded/embedded-cpp/part3-01-no-dynamic-alloc) — `new`, `vector`, `std::function`이 숨긴 할당 찾기
