---
title: "RTOS System Call — SVC·ECALL·User/Kernel 분리·FreeRTOS-MPU"
slug: "embedded/rtos/practical-internals/part4-10-syscall"
date: 2026-05-07T09:42:00
description: "MPU로 막은 user task도 커널에 주소를 넘기면 커널 메모리를 덮을 수 있습니다. system call에 검사를 하나씩 더하며 무엇이 빠져나가는지 보고, FreeRTOS-MPU와 Zephyr가 같은 검사를 어디서 하는지 비교합니다."
series: "Practical RTOS Internals"
seriesOrder: 42
tags: [syscall, svc, ecall, mpu, mmu, privilege, freertos-mpu]
topics: ["embedded", "embedded/rtos"]
---

## 한 줄 요약

> user task의 메모리를 MPU로 막아도, 커널이 user가 준 주소를 믿고 대신 써 주면 소용이 없습니다. system call은 권한을 올리는 명령이 아니라 **요청을 검사하는 문**입니다.

## 어떤 문제를 푸는가

통신으로 받은 데이터를 해석하는 task가 불안해서 권한을 낮췄습니다. MPU(Memory Protection Unit)를 켜서 이 user task는 자기 stack만 쓸 수 있습니다. 커널 변수에 직접 쓰면 그 자리에서 fault가 납니다. 이제 이 task에 센서 값을 읽어 주는 system call을 하나 만들어 줍니다.

```c
/* runs privileged */
int sys_read(int sensor, uint32_t *dst, uint32_t count)
{
    for (uint32_t i = 0; i < count; i++) dst[i] = sample(sensor);
    return 0;
}
```

user task가 `dst`에 커널 변수의 주소를 넣으면 어떻게 될까요? 쓰는 것은 커널이고, 커널은 어디든 쓸 수 있습니다. **MPU는 막지 않습니다.**

![user task가 커널 메모리에 직접 쓰면 MPU가 막는다. 같은 주소를 SVC로 커널에 넘기면 커널이 대신 써서 MPU를 지나간다.](/images/blog/rtos/diagrams/part4-10-confused-kernel.svg)

이 글은 `sys_read()`에 검사를 하나씩 더하면서 어떤 요청이 그래도 빠져나가는지 봅니다. 그다음 FreeRTOS와 Zephyr가 같은 검사를 어디서 하는지 소스에서 찾고, 켜지 않으면 빠지는 검사도 확인합니다.

## 권한을 올리는 길은 하나로 모읍니다

프로세서마다 이름은 달라도 구조는 같습니다. 낮은 권한의 코드가 특별한 명령을 실행하면 예외가 일어나고, 정해진 주소의 handler가 높은 권한으로 실행됩니다. user가 뛰어들 주소를 고를 수는 없습니다.

| | user | 커널 | 넘어가는 명령 |
|---|---|---|---|
| Cortex-M | Thread mode에서 `CONTROL.nPRIV`가 1 | Handler mode, 또는 `nPRIV`가 0인 Thread mode | `SVC` |
| Cortex-A (AArch64) | EL0 | EL1 | `SVC` |
| RISC-V | U-mode | S-mode, 또는 M-mode | `ECALL` |

Cortex-M에서 부르는 쪽은 이렇게 생겼습니다. 번호 1과 레지스터를 쓰는 방법은 이 예에서 정한 약속이고, 하드웨어나 FreeRTOS가 정한 것이 아닙니다.

```c title="svc-call.c"
#include <stddef.h>
static inline int demo_write(int fd, const void *buf, size_t n)
{
    register int r0 __asm__("r0") = fd;
    register const void *r1 __asm__("r1") = buf;
    register size_t r2 __asm__("r2") = n;
    __asm__ volatile("svc #1" : "+r"(r0), "+r"(r1), "+r"(r2)
                     : : "r3", "r12", "cc", "memory");
    return r0;
}
int call_demo_write(int fd, const void *buf, size_t n)
{ return demo_write(fd, buf, n); }
```

받는 쪽은 하드웨어가 stack에 저장해 둔 r0~r3에서 인자를 꺼냅니다. 저장한 stack이 MSP인지 PSP인지는 LR의 bit 2가 알려 줍니다([2-05](/blog/embedded/rtos/practical-internals/part2-05-cortex-m-context#exc_return은-돌아가는-방법을-적은-값입니다)).

```c title="svc-handler.c"
#include <stdint.h>
#include <stddef.h>

int write_checked(int fd, uint32_t buf, uint32_t n);   /* checks, then does the work */

void svc_c(uint32_t *frame)                    /* r0-r3, r12, lr, pc, xpsr */
{
    const uint8_t *next = (const uint8_t *)frame[6];
    uint8_t number = next[-2];                 /* low byte of the 16-bit svc */
    frame[0] = number == 1 ? (uint32_t)write_checked((int)frame[0], frame[1], frame[2])
                           : (uint32_t)-1;     /* unknown number */
}

__attribute__((naked)) void SVC_Handler(void)
{
    __asm volatile("tst lr, #4\n ite eq\n mrseq r0, msp\n mrsne r0, psp\n"
                   "push {r4, lr}\n bl svc_c\n pop {r4, pc}\n");
}
```

번호는 `svc` 명령 자체에 들어 있어 `PC` 바로 앞 2바이트에서 읽습니다. 저장된 r0에 값을 쓰면 돌아갔을 때 반환값이 됩니다. 이 방식에서는 `write_checked()`가 예외 handler 안에서 돕니다. 그래서 오래 걸리는 일을 하면 안 되고, 큐가 비었을 때처럼 기다릴 수도 없습니다. 뒤에서 볼 FreeRTOS는 이 문제를 다르게 풉니다.

여기까지가 문을 만드는 일입니다. **아직 검사는 하나도 하지 않았습니다.** `frame[1]`에는 user가 넣은 값이 그대로 들어 있습니다.

## 검사를 하나씩 더해 봅니다

PC에서 도는 모형입니다. 1 KB짜리 배열을 메모리로 삼고 user의 영역은 `0x100`부터 `0x17F`까지입니다. 나쁜 요청 다섯 가지를 보내고, 영역 밖이 바뀌거나 남의 센서 값을 받아 가면 `HARM`으로 적습니다. 오른쪽으로 갈수록 검사가 하나씩 늘어납니다.

```c title="gate.c"
/* A system call that fills a user buffer with samples, with five checks added
 * one by one. Addresses are 32-bit offsets into mem[], as on an MCU. */
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

enum { USER_LO = 0x100, USER_HI = 0x180, OTHER = 0x180, KERNEL = 0x300, SIZE = 0x400 };
enum { REQ = 0x100, BUF = 0x120 };             /* both inside the user's region */
static uint32_t mem[SIZE / 4];

struct request { uint32_t sensor, dst, count; };   /* lives in user memory */

static uint32_t load(uint32_t addr) { return mem[addr / 4]; }

static struct request fetch(uint32_t addr)
{
    return (struct request){ load(addr), load(addr + 4), load(addr + 8) };
}

/* True if [start, start + len) lies inside the caller's region. Cannot wrap. */
static bool user_range(uint32_t start, uint32_t len)
{
    return start >= USER_LO && start <= USER_HI && len <= USER_HI - start;
}

static bool change_request;                    /* another user task runs in between */
static void other_task(void) { if (change_request) mem[(REQ + 8) / 4] = 40; }

/* Each level adds one check to the level before. */
enum { NONE, START, END, WRAP, OWNER, COPY };

static int sys_read(uint32_t req_addr, int level)
{
    struct request r = fetch(req_addr);
    uint32_t bytes = r.count * 4;              /* may wrap */

    if (level == START && !(r.dst >= USER_LO && r.dst < USER_HI)) return -1;
    if (level >= END && !user_range(r.dst, bytes)) return -1;
    if (level >= WRAP && r.count > UINT32_MAX / 4) return -1;
    if (level >= OWNER && r.sensor != 1) return -1;     /* this task owns sensor 1 */

    other_task();
    if (level < COPY) r = fetch(req_addr);     /* bug: reads the request again */

    for (uint32_t i = 0; i < r.count && r.dst / 4 + i < SIZE / 4; i++)
        mem[r.dst / 4 + i] = 0x5A000000u + r.sensor;
    return 0;
}

int main(void)
{
    static const struct { const char *name; struct request r; bool change; } tests[] = {
        { "normal request",           { 1, BUF, 8 },            false },
        { "dst is kernel memory",     { 1, KERNEL, 1 },         false },
        { "end leaves the region",    { 1, BUF, 40 },           false },
        { "count * 4 wraps to 4",     { 1, BUF, 0x40000001u },  false },
        { "sensor of another task",   { 2, BUF, 8 },            false },
        { "count changed after check", { 1, BUF, 8 },           true },
    };
    printf("%-26s  none start   end  wrap owner  copy\n", "");
    for (unsigned t = 0; t < sizeof tests / sizeof tests[0]; t++) {
        printf("%-26s", tests[t].name);
        for (int level = NONE; level <= COPY; level++) {
            memset(mem, 0, sizeof mem);
            memcpy(&mem[REQ / 4], &tests[t].r, sizeof tests[t].r);
            change_request = tests[t].change;
            int ret = sys_read(REQ, level);
            bool leak = load(BUF) == 0x5A000002u;      /* got another task's data */
            bool damage = load(OTHER) != 0 || load(KERNEL) != 0;
            printf("%6s", damage || leak ? "HARM" : ret == 0 ? "ok" : "deny");
        }
        printf("\n");
    }
    return 0;
}
```

```text
$ cc -std=c11 -O2 -Wall -Wextra gate.c -o gate && ./gate
                            none start   end  wrap owner  copy
normal request                ok    ok    ok    ok    ok    ok
dst is kernel memory        HARM  deny  deny  deny  deny  deny
end leaves the region       HARM  HARM  deny  deny  deny  deny
count * 4 wraps to 4        HARM  HARM  HARM  deny  deny  deny
sensor of another task      HARM  HARM  HARM  HARM  deny  deny
count changed after check   HARM  HARM  HARM  HARM  HARM    ok
```

계단 모양입니다. 검사 하나가 한 줄씩 막고, 나머지는 그대로 통과합니다.

1. **시작 주소** (`start`). 커널 주소를 바로 넣은 요청만 막습니다. 자기 영역 안에서 시작해 밖까지 쓰는 요청은 지나갑니다.
2. **끝 주소** (`end`). `user_range()`는 `start + len`을 계산하지 않고 `len <= USER_HI - start`로 비교합니다. 더하면 32비트를 넘어 작은 수가 될 수 있기 때문입니다.
3. **길이의 곱셈** (`wrap`). 끝까지 검사했는데도 뚫립니다. `count`가 `0x40000001`이면 `count * 4`는 32비트에서 4가 됩니다. 검사는 4바이트로 하고 복사는 10억 번 하게 됩니다. 곱하기 전에 개수를 제한합니다. 실제 코드라면 `count`의 최댓값을 작게 정하는 것이 더 쉽습니다.
4. **대상의 권한** (`owner`). 메모리는 멀쩡하지만 남의 센서를 읽었습니다. 주소 검사로는 잡을 수 없습니다. "이 task가 이 센서를 써도 되는가"를 따로 묻습니다.
5. **복사한 값만 사용** (`copy`). 요청 구조체가 user 메모리에 있으면, 검사한 뒤 읽기 전에 다른 task가 값을 바꿀 수 있습니다. 검사는 8로 하고 실행은 40으로 합니다. 이것을 TOCTOU(Time Of Check to Time Of Use)라고 합니다. 요청을 커널 메모리로 **한 번만** 복사하고, 검사와 실행 모두 그 사본을 씁니다.

마지막 칸만 `deny`가 아니라 `ok`입니다. 공격이 실패한 것이 아니라 처음 복사한 정상 요청을 그대로 처리한 것입니다.

인자를 모두 레지스터로 받으면 5번은 사라집니다. 하지만 포인터가 가리키는 **내용**을 보고 커널이 판단한다면 그 내용은 여전히 복사해야 합니다. 요청을 바꾸는 쪽은 task만이 아닙니다. user가 시작한 DMA도 같은 메모리에 쓸 수 있습니다.

이 표가 다섯 가지면 충분하다는 뜻은 아닙니다. 부르는 순서가 틀린 요청이나 너무 자주 부르는 요청은 여기에 없습니다. 모형은 요청 구조체의 주소와 `dst`의 정렬도 검사하지 않습니다. 4의 배수가 아닌 `dst`를 받으면 커널이 두 word를 한 번에 쓰는 명령(`STRD`)에서 fault가 날 수 있습니다.

## FreeRTOS-MPU

FreeRTOS **V11.2.0**의 `ARM_CM3_MPU` 포트에서 user task가 `xQueueSend()`를 부르면 실제로는 `MPU_xQueueGenericSend()`가 불립니다. 이 함수는 `CONTROL` bit 0을 보고 [user라면 `svc`를 실행합니다](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM3_MPU/mpu_wrappers_v2_asm.c#L942-L958). handler는 일을 직접 하지 않습니다. [stack을 system call용으로 바꾸고 `nPRIV`를 지운 뒤](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM3_MPU/port.c#L515-L560) 돌아갑니다. 그래서 커널 함수는 Thread mode에서 돌고, 큐가 비면 기다릴 수도 있습니다.

이 handler의 우선순위는 버전에 따라 다릅니다. V11.2.0은 [가장 높은 0으로 둡니다](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM3_MPU/port.c#L866). handler가 도는 짧은 동안에는 커널이 막지 않기로 한 급한 인터럽트도 기다립니다. V11.3.2부터는 [`configMAX_SYSCALL_INTERRUPT_PRIORITY` 바로 위로 낮췄습니다](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.3.4/portable/GCC/ARM_CM3_MPU/port.c#L886). 그보다 급한 인터럽트의 지연이 중요한 제품이라면 버전을 확인합니다.

앞의 검사가 어디 있는지 찾아보면 이렇습니다.

| 검사 | FreeRTOS V11.2.0 | Zephyr v3.7.0 |
|---|---|---|
| 번호 | SVC handler가 범위를 확인. 꺼 둔 API는 표가 0이라 실행하지 않음 | SVC handler가 범위를 확인 |
| 부른 곳 | `svc`가 system call 전용 flash 영역에서 나왔는지 확인 | 확인하지 않음. 어디서 불렀든 인자를 검사 |
| 시작과 끝, 덧셈 넘침 | [`xPortIsAuthorizedToAccessBuffer()`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM3_MPU/port.c#L1370-L1420) | [`K_SYSCALL_MEMORY_READ()`, `K_SYSCALL_MEMORY_WRITE()`](https://github.com/zephyrproject-rtos/zephyr/blob/v3.7.0/include/zephyr/internal/syscall_handler.h#L410-L475) |
| 길이의 곱셈 | 큐에서는 user에게 길이를 받지 않음. 큐에 적힌 항목 크기를 씀 | `K_SYSCALL_MEMORY_ARRAY()` |
| 대상의 권한 | access control list. **기본값은 꺼짐** | `K_SYSCALL_OBJ()`. user mode를 켜면 늘 검사 |
| 복사 | API마다 다름 | `k_usermode_from_copy()`를 쓰도록 문서가 요구 |
| 거절할 때 | 실패값을 돌려줌 | 그 스레드를 끝냄 |

### 켜지 않으면 빠지는 검사

`configENABLE_ACCESS_CONTROL_LIST`의 [기본값은 0](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/FreeRTOS.h#L83-L86)입니다. 이때 권한을 묻는 함수는 [언제나 `pdTRUE`를 돌려줍니다](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM3_MPU/port.c#L1563-L1570). 모형의 `wrap` 열과 같은 상태입니다. 핸들은 주소가 아니라 [표의 번호](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/Common/mpu_wrappers_v2.c#L95-L114)라서 커널 메모리를 가리키게 만들 수는 없습니다. 하지만 1, 2, 3을 차례로 넣어 보면 남의 큐에 쓸 수 있습니다.

user task를 믿지 않으려고 권한을 낮췄다면 이 설정도 1로 켭니다. 그리고 task를 만든 뒤 `vGrantAccessToQueue()`처럼 쓸 객체를 하나씩 허락합니다. Zephyr에서는 권한이 있는 스레드가 `k_object_access_grant()`로 같은 일을 합니다. 권한이 없으면 fault가 아니라 `xQueueSend()`가 `pdFAIL`을 돌려주므로 "큐가 가득 찼다"로 착각하기 쉽습니다. 반환값을 볼 때 함께 의심합니다.

### 문과 자물쇠를 함께 확인하기

user task를 만드는 코드입니다. `uxPriority`에 `portPRIVILEGE_BIT`를 **넣지 않아야** user가 됩니다.

```c title="restricted-task.c"
#include "FreeRTOS.h"
#include "task.h"
/* 1024-byte aligned stack; place it to match the board linker/MPU layout. */
static StackType_t user_stack[256] __attribute__((aligned(1024)));
BaseType_t create_unprivileged_task(TaskFunction_t entry, TaskHandle_t *out)
{
    if (entry == NULL || out == NULL) return pdFAIL;
    TaskParameters_t params = {
        .pvTaskCode = entry, .pcName = "user", .usStackDepth = 256,
        .pvParameters = NULL, .uxPriority = 2, /* no portPRIVILEGE_BIT */
        .puxStackBuffer = user_stack,
        .xRegions = { { NULL, 0, 0 }, { NULL, 0, 0 }, { NULL, 0, 0 } }
    };
    return xTaskCreateRestricted(&params, out);
}
```

QEMU 11.1.3 `mps2-an385`에서 이 함수로 만든 task가 큐에 하나를 보내고, 이어서 커널 쪽 변수에 직접 쓰게 한 결과입니다. 큐 핸들은 `pvParameters`로 넘기도록 그 칸만 바꿨습니다. 시험 프로그램과 링커 스크립트는 길어서 싣지 않았습니다.

```text
user task: CONTROL=0x3 (nPRIV=1)
user task: xQueueSend via MPU wrapper -> 1, messages waiting=1
user task: now writing PRIVILEGED_DATA kernel_secret at 0x20000000
  faulting PC=0x00009730
MemManage CFSR=0x00000082 MMFAR=0x20000000
```

문으로 보낸 요청은 처리됐고, 직접 쓰기는 `MMFAR`에 적힌 그 주소에서 막혔습니다. CFSR(Configurable Fault Status Register)의 `0x82`는 데이터 접근 위반이고 `MMFAR`의 주소가 유효하다는 뜻입니다.

옮길 때 두 곳에서 걸렸습니다.

- **전역 변수도 못 읽습니다.** 핸들을 전역 변수에 두었더니 큐에 닿기도 전에 그 변수의 주소에서 같은 fault가 났습니다. user task에 열린 것은 flash, 자기 stack, 그리고 `xRegions`로 준 세 영역입니다. **주변장치 영역 `0x40000000`~`0x5FFFFFFF`도 [기본으로 열려 있습니다](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM3_MPU/port.c#L1153-L1160).** DMA 컨트롤러가 그 안에 있다면 user task가 DMA로 커널 메모리에 쓸 수 있습니다. DMA는 MPU를 지나지 않습니다.
- **system call 표가 0이었습니다.** `uxSystemCallImplementations[]`는 초깃값이 있는데 `PRIVILEGED_DATA`에 들어갑니다. 링커 스크립트에서 이 section을 NOLOAD로 두면 표가 빕니다. 표가 0이면 handler는 커널 함수를 부르지 않고 그냥 돌아갑니다. 그런데 `svc` 뒤에는 돌아가는 명령이 없습니다. 그래서 컴파일된 코드에서 바로 다음에 놓인 함수인 `MPU_xQueueReceive`를 이어서 실행합니다. 다른 초깃값처럼 flash에서 복사되게 합니다. 설정에서 꺼 둔 API는 경우가 다릅니다. 표의 칸과 함께 wrapper 함수도 빠지므로, user task가 부르면 실행되기 전에 링크 오류가 납니다.

예전 방식의 wrapper(`configUSE_MPU_WRAPPERS_V1`이 1)를 쓰는 프로젝트라면 `configENFORCE_SYSTEM_CALLS_FROM_KERNEL_ONLY`도 1로 둡니다. 0이면 [아무 곳에서나 `svc`로 권한을 올릴 수 있습니다](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM3_MPU/port.c#L458-L467). 정의하지 않으면 경고와 함께 0이 됩니다.

## 직접 만든 system call에 넣을 것

FreeRTOS와 Zephyr가 지켜 주는 것은 커널의 API입니다. 드라이버를 위해 직접 만든 system call은 검사도 직접 넣습니다. 순서대로 확인합니다.

1. 번호가 표 안에 있는가. 배열을 읽거나 bit를 밀기 **전에** 봅니다.
2. 구조체로 받았다면 커널 stack에 한 번만 복사했는가. 그 구조체의 주소도 먼저 검사합니다.
3. 개수에 작은 최댓값이 있는가.
4. 시작과 끝이 모두 부른 task의 영역 안인가. 커널이 **쓸** 곳이면 쓰기 권한까지 봅니다. 32비트 값을 쓸 곳이면 주소가 4의 배수인지도 봅니다.
5. 이 task가 이 장치를 써도 되는가.
6. 거절했을 때 무엇이 남는가. 실패값만 돌려주면 조용히 묻히므로 횟수를 셉니다.

FreeRTOS라면 4번에 위의 `xPortIsAuthorizedToAccessBuffer()`를 쓸 수 있습니다. 스케줄러가 시작하기 전과 privileged task에게는 늘 허락하므로 시험은 반드시 user task에서 합니다. 그리고 정상 요청보다 **나쁜 요청을 먼저** 시험합니다. 모형의 나쁜 요청 다섯 가지를 그대로 보냅니다. 앞의 네 가지는 거절되어야 하고, 마지막은 바뀐 40개가 아니라 처음 복사한 8개만 처리되어야 합니다.

## 모든 task를 user로 만들지 않아도 됩니다

영역은 task마다 세 개뿐이고 전역 변수 하나도 따로 열어 줘야 합니다. 그래서 밖에서 온 데이터를 해석하거나 남이 만든 코드를 돌리는 task부터 user로 만듭니다. 커널과 드라이버를 만지는 task는 privileged로 둡니다. privileged task의 버그는 그대로 커널을 망가뜨릴 수 있으므로 그쪽 코드를 작게 유지합니다.

기본 FreeRTOS의 RISC-V 포트는 task도 M-mode에서 돌립니다. `ECALL`은 [task를 바꾸는 데만](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/RISC-V/portASM.S#L371-L376) 쓰므로 이 포트에는 user와 커널의 경계가 없습니다. 직접 만든다면 `ECALL`의 `mepc`는 `ECALL` 자신을 가리키므로 돌아가기 전에 4를 더해야 합니다. U-mode에서 부른 `ECALL`은 `mcause`가 8입니다. S-mode가 있는 칩이라면 이 `ECALL`을 M-mode와 S-mode 중 어디서 받을지를 `medeleg`의 8번 bit가 정합니다.

## 정리

- MPU는 user의 접근만 막습니다. 커널이 대신 하는 접근은 커널이 검사해야 합니다.
- 시작, 끝, 곱셈의 넘침, 대상의 권한, 검사 뒤의 변경을 각각 막습니다. 하나로 다른 것을 대신할 수 없습니다.
- FreeRTOS V11.2.0에서 객체별 권한은 `configENABLE_ACCESS_CONTROL_LIST`를 켜야 검사합니다.
- 주변장치 영역이 열려 있으면 DMA로 돌아갈 수 있습니다.
- 정상 요청이 되는지보다 나쁜 요청이 거절되는지를 먼저 시험합니다.

이 경계의 안쪽, 곧 커널이 뚫리면 그 안의 비밀도 함께 샙니다. [4-11](/blog/embedded/rtos/practical-internals/part4-11-trustzone-tfm)에서는 커널도 볼 수 없는 영역을 따로 둡니다.

## 근거 자료

- FreeRTOS V11.2.0 [`ARM_CM3_MPU/port.c`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/ARM_CM3_MPU/port.c): SVC handler의 번호 검사(L345-L370), 부른 곳과 꺼진 API 검사(L503-L518), 버퍼 검사(L1370-L1420), 객체 권한(L1524-L1570). [`mpu_wrappers_v2.c`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/Common/mpu_wrappers_v2.c#L2175): 큐 보내기의 검사 순서.
- Zephyr v3.7.0 [`syscalls.rst`](https://github.com/zephyrproject-rtos/zephyr/blob/v3.7.0/doc/kernel/usermode/syscalls.rst): 검증 함수, TOCTOU와 복사. [`kernelobjects.rst`](https://github.com/zephyrproject-rtos/zephyr/blob/v3.7.0/doc/kernel/usermode/kernelobjects.rst): 객체 권한을 주는 방법.
- [RISC-V Machine-Level ISA v20260120](https://docs.riscv.org/reference/isa/v20260120/priv/machine.html): `ECALL`의 `mcause`와 `mepc`.
- 실행 환경: `gate.c`는 Apple clang 21.0.0. `svc-call.c`, `svc-handler.c`, `restricted-task.c`는 `arm-none-eabi-gcc` 16.2.0으로 컴파일했습니다. FreeRTOS-MPU 출력은 같은 컴파일러와 QEMU 11.1.3 `mps2-an385`에서 나왔습니다. Zephyr와 RISC-V는 소스와 문서만 봤습니다.

## 관련 항목

- [Modern Recipes 2-07: ARM MPU](/blog/embedded/modern-recipes/part2-07-arm-mpu): 영역의 크기와 권한을 레지스터에 넣는 방법.
- [2-05: Cortex-M Context Switch](/blog/embedded/rtos/practical-internals/part2-05-cortex-m-context): SVC가 저장하는 stack의 모양.
- [4-06: Stack Overflow 탐지](/blog/embedded/rtos/practical-internals/part4-06-stack-overflow): 권한을 나누지 않았을 때 task 하나가 커널 메모리를 덮는 과정.
- [5-06: NuttX](/blog/embedded/rtos/practical-internals/part5-06-nuttx): 앱 전체를 user로 두는 RTOS의 system call.
