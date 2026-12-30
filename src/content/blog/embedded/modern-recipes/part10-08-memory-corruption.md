---
title: "메모리 오버플로우·오염 진단 — Canary·MPU·Pattern 분석"
slug: "embedded/modern-recipes/part10-08-memory-corruption"
date: 2026-04-19T09:07:00
description: "아무도 쓰지 않은 변수가 저절로 바뀌는 버그를 디버거 없이 찾습니다. 덮인 값을 바이트로 읽어 출처를 짐작하고, 버퍼 뒤에 MPU로 벽을 세워 쓴 함수의 이름까지 받습니다. 스택, 힙, NULL도 같은 방법으로 QEMU에서 잡아 봅니다."
series: "Modern Embedded Recipes"
seriesOrder: 118
tags: [recipes, debugging, memory]
topics: ["embedded"]
---

## 한 줄 요약

> **"덮인 값은 덮은 쪽의 흔적입니다."** 값을 바이트로 읽어 누구인지 짐작하고, 그 버퍼 뒤에 벽을 세워 쓰는 순간에 멈추게 합니다.

## 어떤 상황에서 쓰나

펌프를 돌리는 보드가 현장에 나가 있습니다. 최고 회전수 `max_rpm`은 부팅할 때 3000으로 정하고 다시는 쓰지 않습니다. 그런데 며칠에 한 번 이런 로그가 옵니다.

```text
max_rpm 168638253
```

코드를 다 뒤져도 `max_rpm`에 쓰는 줄은 부팅할 때의 한 줄뿐입니다. 책상에서는 재현되지 않고, 현장 보드에 디버거를 붙일 수도 없습니다.

이런 버그가 어려운 이유는 **틀린 곳과 드러나는 곳이 다르기 때문**입니다. 다른 함수가 자기 버퍼를 넘겨 쓴 순간에는 아무 일도 없습니다. 한참 뒤 그 자리에 있던 변수를 읽은 쪽에서 문제가 보입니다. 그래서 읽은 쪽의 코드는 아무리 봐도 맞습니다.

디버거를 붙일 수 있다면 [10-03의 watchpoint](/blog/embedded/modern-recipes/part10-03-gdb-remote-debug#범인을-찾습니다)가 가장 빠릅니다. 이 글은 붙일 수 없을 때의 순서입니다.

1. 덮인 값을 읽어 무엇이 덮었는지 짐작합니다.
2. 메모리에서 바로 앞에 무엇이 있는지 봅니다.
3. 그 뒤에 벽을 세워 쓰는 순간에 멈춥니다.
4. 같은 코드를 PC에서 돌려 확인하고 고칩니다.

## 1. 덮인 값을 읽습니다

168638253은 회전수로 보면 말이 안 되는 값입니다. 16진수로 바꾸면 `0x0a0d372d`이고, 메모리에 놓인 순서대로 한 바이트씩 읽으면 `2d 37 0d 0a`입니다. 글자로는 `-7`과 줄바꿈입니다.

```bash
python3 -c "print((168638253).to_bytes(4, 'little'))"
```

```text
b'-7\r\n'
```

누군가 `-7`로 끝나는 문자열을 이 자리까지 썼습니다. 숫자를 다루는 코드는 용의선에서 빠지고, 줄바꿈으로 끝나는 글자를 받는 코드만 남습니다. 자주 나오는 모양은 이렇습니다.

| 덮인 값 | 흔한 출처 |
|---|---|
| `0x0a0d372d`처럼 바이트가 모두 글자 | 문자열 버퍼. 어느 메시지인지까지 보임 |
| `0x20001a00`처럼 RAM의 주소 | 포인터. 구조체나 스택이 덮음 |
| `0x080012a5`처럼 플래시의 주소이고 홀수 | 함수의 복귀 주소. 스택이 내려와 덮음 |
| `0xa5a5a5a5`, `0xdddddddd` | 스택이나 해제한 블록을 채운 값. 이미 버린 메모리를 읽는 중 |
| `0x00000000` | `memset()`의 크기가 틀림, 초기화를 두 번 함 |
| 비트 하나만 다름 | 다른 비트를 고치던 [읽고 고쳐 쓰기](/blog/embedded/modern-recipes/part4-02-mmio-access#3-read-modify-write의-함정)가 겹침 |
| 있을 법한 값인데 틀림 | 오염이 아니라 정상 코드의 계산이나 [race](/blog/embedded/modern-recipes/part10-09-timing-race-diag) |

표는 짐작의 출발점이지 증거가 아닙니다. 그래서 **로그에는 이상한 값을 고치지 말고 그대로 16진수로 남깁니다.** 범위를 벗어났다고 기본값으로 바꾸기만 하면 이 단서가 사라집니다.

## 2. 바로 앞에 누가 있는지 봅니다

버퍼를 넘겨 쓰면 보통 주소가 커지는 쪽으로 넘칩니다. 덮인 변수의 바로 앞을 봅니다. 현장에 나간 그 펌웨어의 ELF를 씁니다.

```bash
arm-none-eabi-nm -n firmware.elf | grep -B1 -A1 ' max_rpm$'
```

```text
20001880 B hello
20001890 B max_rpm
20001894 b all
```

`max_rpm` 바로 앞에 16바이트짜리 `hello`가 있습니다. 상대가 접속할 때 보내는 이름을 받아 두는 구조체입니다. 줄바꿈으로 끝나는 글자를 담는 버퍼이니 앞의 짐작과 맞습니다.

```c title="hello.h"
#pragma once
#include <stdint.h>

#define NAME_MAX 16u

#ifdef WALL                                   /* the buffer ends where the wall begins */
struct hello_mem {
    uint8_t lead[32 - NAME_MAX];
    char    peer_name[NAME_MAX];
    uint8_t wall[32];                         /* no access: see mpu.c */
} __attribute__((aligned(32)));
#else
struct hello_mem {
    char     peer_name[NAME_MAX];
};
#endif

extern struct hello_mem hello;
extern uint32_t max_rpm;
void on_hello(const uint8_t *pkt);
```

`WALL`은 다음 절에서 씁니다. 지금은 `#else` 쪽입니다. 받는 함수는 이렇습니다.

```c title="hello.c"
/* hello.c: keeps the name that the other side sends when it connects */
#include <string.h>
#include "hello.h"

struct hello_mem hello;
uint32_t max_rpm;                             /* used by the motor, not by this file */

void on_hello(const uint8_t *pkt)             /* pkt: one length byte, then the name */
{
    uint8_t len = pkt[0];
    memcpy(hello.peer_name, pkt + 1, len);    /* the bug: len comes from outside */
}
```

길이가 20인 이름이 오면 네 바이트가 `max_rpm`으로 넘어갑니다.

![위는 peer_name 16바이트 뒤에 max_rpm이 붙어 있어 20바이트를 복사하면 -7과 줄바꿈이 max_rpm을 덮는 모습. 아래는 peer_name 뒤에 접근 금지 32바이트를 두어 17번째 바이트에서 fault가 나는 모습](/images/blog/modern-recipes/diagrams/part10-08-next-door.svg)

두 변수는 소스에서 서로 관계가 없습니다. 나란히 놓은 것은 링커입니다. 그래서 다른 곳의 코드를 고치거나 최적화 옵션을 바꾸면 배치가 달라져 **증상이 다른 변수로 옮겨 가거나 사라집니다.** 버그는 그대로입니다. 바로 앞에 그럴듯한 버퍼가 없으면 앞쪽으로 더 올라가고, DMA가 쓰는 버퍼도 후보에 넣습니다.

## 3. 쓰는 순간에 멈춥니다

여기까지는 정황입니다. MPU(Memory Protection Unit)로 버퍼 뒤에 접근할 수 없는 구역을 두면, 넘쳐 쓰는 그 명령에서 fault가 납니다. 그러면 어떤 함수인지 주소로 남습니다. MPU는 Cortex-M4에 흔히 들어 있고 STM32F4에도 있습니다.

구역은 32바이트 이상이고 크기가 2의 거듭제곱이며, 시작 주소가 그 크기의 배수여야 합니다. `hello.h`의 `WALL` 쪽이 이 조건을 맞춥니다. 앞을 16바이트 비워 `peer_name`의 **끝이** 32의 배수에 오게 했습니다. 처음을 맞추면 끝과 벽 사이에 틈이 생겨, 조금 넘친 것을 놓칩니다.

```c title="mpu.h"
#pragma once
#include <stdint.h>

enum mpu_access { MPU_NONE = 0, MPU_READ_ONLY = 6 };      /* RASR.AP */

/* start must be a multiple of size; size is a power of two, 32 or more */
void mpu_protect(uint32_t region, uintptr_t start, uint32_t size, enum mpu_access access);
void mpu_open(uint32_t region);                           /* region off again */
```

레지스터에 쓰는 순서는 구역을 끄고, 시작 주소와 속성을 쓰고, MPU를 켜는 것입니다.

```c title="mpu.c"
/* mpu.c: Armv7-M MPU (Cortex-M3, M4, M7) */
#include "mpu.h"

#define REG(a)   (*(volatile uint32_t *)(a))
#define MPU_CTRL REG(0xE000ED94)
#define MPU_RNR  REG(0xE000ED98)
#define MPU_RBAR REG(0xE000ED9C)
#define MPU_RASR REG(0xE000EDA0)

static void sync(void) { __asm volatile("dsb\n isb" ::: "memory"); }

void mpu_open(uint32_t region)
{
    MPU_RNR = region;
    MPU_RASR = 0;
    sync();
}

void mpu_protect(uint32_t region, uintptr_t start, uint32_t size, enum mpu_access access)
{
    uint32_t log2 = 31u - (uint32_t)__builtin_clz(size);
    mpu_open(region);
    MPU_RBAR = (uint32_t)start;
    MPU_RASR = 1u << 28 | (uint32_t)access << 24 | (log2 - 1u) << 1 | 1u;  /* XN, AP, SIZE, on */
    MPU_CTRL = 5;                             /* on; the rest of memory as before */
    sync();
}
```

`MPU_CTRL`에 쓰는 5는 두 비트입니다. MPU를 켜고, 구역을 정하지 않은 나머지 메모리는 원래대로 쓰게 합니다. 뒤의 비트가 없으면 켜는 순간 모든 접근이 막힙니다. HardFault 핸들러 안에서는 MPU가 꺼진 것처럼 동작하게 두었습니다. 그래야 핸들러가 벽 근처의 메모리도 읽을 수 있습니다.

부팅할 때 한 줄을 더합니다.

```c
mpu_protect(0, (uintptr_t)hello.wall, 32, MPU_NONE);
```

같은 이름을 다시 보내면 이번에는 `max_rpm`이 바뀌기 전에 멈춥니다. QEMU의 Cortex-M4에서 나온 출력입니다. 이 줄은 글 끝의 시험 파일에 든 HardFault 핸들러가 찍습니다. 보드에서는 [10-04의 핸들러](/blog/embedded/modern-recipes/part10-04-hardfault-analysis#제품에-넣을-핸들러)를 먼저 넣습니다. 출력하는 핸들러가 없으면 CPU가 말없이 멈춥니다.

```text
fault: CFSR 0x00000082 address 0x200018c0 pc 0x00000d4a lr 0x000002a3
```

`CFSR`의 0x82는 데이터 접근이 막혔고 주소가 유효하다는 뜻입니다. 0x200018c0은 벽의 첫 바이트입니다. `pc`와 `lr`을 ELF로 풉니다.

```text
$ arm-none-eabi-addr2line -s -f -e c1.elf 0xd4a 0x2a3
memcpy
??:?
on_hello
hello.c:12
```

쓴 것은 `memcpy()`이고 부른 것은 `on_hello()`입니다. 라이브러리 함수에서 멈추는 일이 많으므로 `lr`을 꼭 함께 남깁니다. 12행은 `memcpy()`를 부른 다음 줄입니다. 현장 보드에서는 이 네 값을 [10-12의 기록](/blog/embedded/modern-recipes/part10-12-postmortem-analysis#제품에-넣을-기록)에 남기고 다음 부팅에서 읽습니다.

### 용의자를 모르면 변수를 상자에 넣습니다

앞에 의심할 버퍼가 없을 때도 있습니다. 엉뚱한 포인터가 가끔 쓰는 경우입니다. 그때는 버퍼가 아니라 변수를 막습니다. 변수를 32바이트짜리 읽기 전용 구역으로 옮깁니다.

```c
static struct { uint32_t max_rpm, unused[7]; } box __attribute__((aligned(32))) = { 3000, { 0 } };

mpu_protect(1, (uintptr_t)&box, sizeof box, MPU_READ_ONLY);
```

읽기는 그대로 되고, 쓰면 앞과 같은 fault가 나서 쓴 줄이 나옵니다. 값을 정말 바꿔야 할 때는 `mpu_open(1)`로 열고 쓴 다음 다시 막습니다.

주의할 점이 있습니다. 변수를 옮기면 그 자리에는 다른 것이 들어옵니다. 버퍼가 넘치는 버그였다면 **이제 다른 변수가 조용히 덮입니다.** 상자는 중요한 값을 지키는 방법이고, 넘치는 버퍼를 찾는 방법은 벽입니다. 둘을 함께 둡니다.

### MPU가 없으면 표시를 심습니다

Cortex-M0처럼 MPU가 없는 칩에서는 버퍼와 변수 사이에 정해 둔 값을 하나 끼웁니다. 순서가 바뀌지 않게 한 구조체에 넣습니다. 따로 선언한 전역 변수는 링커가 어디에 놓을지 알 수 없습니다.

```c
struct { char name[NAME_MAX]; uint32_t mark, max_rpm; } peer = { "", 0x5AFE5AFEu, 3000 };

static int last_good;

void check_mark(int line)
{
    if (peer.mark == 0x5AFE5AFEu) { last_good = line; return; }
    printf("mark 0x%08lx: broken between line %d and line %d\n", peer.mark, last_good, line);
    for (;;) __asm volatile("udf #0");
}
#define CHECK() check_mark(__LINE__)
```

`CHECK()`를 일의 경계마다 넣으면 깨진 구간이 나옵니다.

```text
mark 0x0a0d372d: broken between line 77 and line 79
```

처음에는 메인 루프의 단계 사이에만 넣고, 나온 구간 안에 다시 넣어 좁힙니다. 쓴 순간이 아니라 다음 검사에서 알게 되므로, 그사이에 ISR이 썼다면 그 구간의 코드가 아닐 수 있습니다. 덮인 `mark`의 값도 앞의 표로 읽습니다.

### 네 바이트만 지켜보려면 DWT

변수를 옮길 수 없다면 DWT(Data Watchpoint and Trace)를 씁니다. 디버거의 watchpoint가 쓰는 비교기인데, 펌웨어가 직접 켤 수도 있습니다. 쓰는 명령 뒤에 DebugMonitor 예외가 납니다.

```c title="watch.c"
#include "stm32f4xx.h"

extern uint32_t max_rpm;
void on_wild_write(const uint32_t *frame);    /* frame[6]: just after the write */

void watch_max_rpm(void)
{
    CoreDebug->DEMCR |= CoreDebug_DEMCR_TRCENA_Msk | CoreDebug_DEMCR_MON_EN_Msk;
    DWT->COMP0     = (uint32_t)&max_rpm;
    DWT->MASK0     = 2;                       /* ignore 2 address bits: the whole word */
    DWT->FUNCTION0 = 6;                       /* 0b0110: event on write */
}

__attribute__((naked)) void DebugMon_Handler(void)
{
    __asm volatile("tst lr, #4\n ite eq\n mrseq r0, msp\n mrsne r0, psp\n b on_wild_write\n");
}
```

`DWT_FUNCTION`의 6(`0b0110`)이 쓰기입니다. 5는 읽기라 헷갈리기 쉽습니다. 정상적으로 쓰는 곳이 있으면 그때도 예외가 나므로, 핸들러에서 PC를 보고 걸러야 합니다. 디버거가 붙어 있으면 예외 대신 CPU가 멈춥니다. QEMU는 이 비교기를 흉내 내지 않아 이 코드는 빌드까지만 확인했습니다. `on_wild_write()`는 직접 만듭니다.

이 예외보다 급하거나 같은 ISR이 쓰면 CPU는 **아무 표시 없이 넘어갑니다.** 리셋 뒤에는 우선순위가 모두 0이라 ISR의 쓰기를 전부 놓칩니다. `NVIC_SetPriority(DebugMonitor_IRQn, 0)`으로 두고 의심하는 ISR은 1 이상으로 낮춥니다. 인터럽트를 막은 구간의 쓰기도 놓칩니다.

## 4. PC에서 확인하고 고칩니다

`hello.c`에는 레지스터를 만지는 코드가 없습니다. 이런 파일은 PC에서 AddressSanitizer(ASan)로 돌려 볼 수 있습니다. 현장에서 받은 이름을 그대로 넣습니다.

```c title="asan_main.c"
#include <stdio.h>
#include "hello.h"
int main(void)
{
    static const uint8_t packet[] = "\x14" "boiler-room-pump-7\r\n";
    on_hello(packet);
    printf("%.16s\n", hello.peer_name);
    return 0;
}
```

```bash
clang -g -O1 -fno-common -fsanitize=address -fno-omit-frame-pointer hello.c asan_main.c -o asan
./asan
```

```text
==72549==ERROR: AddressSanitizer: global-buffer-overflow on address 0x0001029f4150 at pc 0x0001032b6cc4 bp 0x00016d4120b0 sp 0x00016d411860
WRITE of size 20 at 0x0001029f4150 thread T0
    #0 0x0001032b6cc0 in __asan_memcpy+0x330 (libclang_rt.asan_osx_dynamic.dylib:arm64e+0x3ecc0)
    #1 0x0001029ec848 in on_hello hello.c:11
...
0x0001029f4150 is located 0 bytes after global variable 'hello' defined in 'hello.c' (0x0001029f4140) of size 16
```

Apple clang 21.0.0의 출력에서 필요한 줄만 옮겼습니다. 쓴 줄(`hello.c:11`)과 넘친 변수(`hello`), 쓴 크기(20)가 한 번에 나옵니다.

`-fno-common`을 빼면 같은 컴파일러가 **아무것도 찾지 못하고 `boiler-room-pump`를 찍었습니다.** 초기값 없는 전역 변수를 다른 방식으로 배치해 ASan이 주위에 감시 구역을 두지 못했기 때문입니다. Homebrew의 clang은 이 옵션이 기본이라 바로 찾았습니다. ASan이 조용할 때는 일부러 넘치는 코드를 하나 넣어 도구가 살아 있는지부터 확인합니다.

고치는 줄은 복사하기 전의 길이 검사입니다.

```c
if (len > sizeof hello.peer_name) return;     /* refuse, do not shorten silently */
```

버퍼를 32바이트로 늘리는 것은 고친 것이 아닙니다. 길이는 밖에서 오므로 다음에는 40이 옵니다. 고친 뒤에는 길이 0, 16, 17, 255를 넣는 시험을 남깁니다. 이 줄을 넣은 `hello.c`는 네 길이에서 모두 ASan이 조용했고, 뺀 것은 17과 255에서 멈췄습니다.

## 스택이 범인일 때

덮인 값이 복귀 주소이거나, 덮인 변수가 RAM에서 스택 바로 아래에 있으면 스택을 의심합니다. 두 가지가 다릅니다.

**스택 전체가 넘친 경우.** 스택의 맨 아래에 벽을 둡니다. `__stack_bottom__`은 링커 스크립트가 32의 배수로 맞춘 이름입니다.

```c
mpu_protect(2, (uintptr_t)__stack_bottom__, 32, MPU_NONE);
```

끝없이 자기를 부르는 함수를 돌린 결과입니다.

```text
fault: CFSR 0x00000092 address 0x20001a1c
```

이번에는 `pc`가 없습니다. 0x92는 앞의 0x82에 `MSTKERR`이 더해진 값이고, 레지스터를 저장할 스택도 막혀서 저장하지 못했다는 뜻입니다. 이때 저장된 PC를 읽으면 엉뚱한 값입니다. 핸들러도 넘친 스택을 쓰면 안 되므로 따로 마련한 스택으로 옮긴 뒤 시작합니다. 벽보다 큰 지역 배열은 벽을 건너뛸 수 있습니다. 벽의 크기와 RTOS의 태스크별 처리는 [RTOS Internals 4-06](/blog/embedded/rtos/practical-internals/part4-06-stack-overflow#mpu로-hardware-보호)에, 얼마나 썼는지 재는 방법은 [8-09](/blog/embedded/modern-recipes/part8-09-stack-analysis)에 있습니다.

**지역 배열 하나가 넘친 경우.** 스택의 끝까지 가지 않으므로 벽에 닿지 않습니다. 컴파일러의 `-fstack-protector-strong`이 배열 뒤에 값(canary)을 두고 함수가 끝날 때 확인합니다. 틀리면 부르는 함수를 직접 만들면 범인의 이름을 남길 수 있습니다.

```c
uintptr_t __stack_chk_guard = 0x00F3A55Au;    /* a product fills it with a random number */
_Noreturn void __stack_chk_fail(void)
{
    printf("stack: buffer overrun, returned to 0x%08lx\n", (uint32_t)__builtin_return_address(0));
    for (;;) __asm volatile("udf #0");
}
```

```text
stack: buffer overrun, returned to 0x00000207
```

이 주소를 `addr2line`에 넣으면 배열을 넘긴 `first_letter()`가 나옵니다. 이 옵션을 링크 명령에도 주면 `cannot find -lssp`로 실패합니다. 툴체인에 그 라이브러리가 없기 때문입니다. 컴파일할 때만 주거나, `-nostdlib`로 라이브러리를 직접 적습니다.

## 힙이 범인일 때

힙의 블록은 실행할 때마다 자리가 달라 `nm`으로 이웃을 볼 수 없습니다. 대신 블록마다 앞뒤에 표시를 두고, **누가 할당했는지** 적어 둡니다. 해제한 블록은 바로 돌려주지 않고 정해진 값으로 채운 채 몇 개를 붙들고 있습니다. 거기에 누가 쓰면 채운 값이 바뀝니다.

`malloc()`과 `free()`를 쓰는 파일에서 `dbgheap.h`를 가장 나중에 포함하면 됩니다. 10바이트 블록에 11바이트를 쓰고, 다른 블록을 두 번 해제한 다음 거기에 또 쓴 결과의 처음 여섯 줄입니다.

```text
heap: block of 10 from main.c:81 written past the end
damaged: 1
heap: main.c:81 freed twice
heap: block of 20 from main.c:81 written after free
heap: block of 10 from main.c:81 written past the end
damaged: 2
```

나오는 줄 번호는 쓴 곳이 아니라 **할당한 곳**입니다. 그 블록을 쓰는 코드가 어디까지인지는 거기서 따라갑니다. `dbg_heap_check()`를 앞의 `CHECK()`처럼 여러 곳에 넣으면 언제 깨졌는지도 좁혀집니다. 블록마다 28바이트를 더 쓰고 붙들어 둔 블록만큼 힙이 줄어드므로 디버그 빌드에만 넣습니다. ISR과 여러 태스크에서 함께 부르는 경우는 다루지 않습니다.

<details>
<summary><code>dbgheap.h</code>, <code>dbgheap.c</code> — 표시를 두는 malloc</summary>

```c title="dbgheap.h"
#pragma once
#include <stddef.h>

void *dbg_malloc(size_t n, const char *file, int line);
void  dbg_free(void *p);
int   dbg_heap_check(void);                   /* number of damaged blocks; prints each one */
#define malloc(n) dbg_malloc(n, __FILE__, __LINE__)
#define free(p)   dbg_free(p)
```

```c title="dbgheap.c"
/* dbgheap.c: marks around every block, and freed blocks kept for a while */
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define FRONT 0xF407B10Cu
#define FREED 0xDD                            /* what a freed block is filled with */
#define KEEP  4                               /* freed blocks held back */

struct block {                                /* 24 bytes in front of the data */
    struct block *next;
    const char *file;
    int      line, freed;
    uint32_t size, front;
};
static const uint8_t back[4] = { 0xB4, 0xC4, 0xE4, 0xD4 };
static struct block *all;                     /* live and held-back blocks, newest first */
static int held;

static uint8_t *data(struct block *b) { return (uint8_t *)(b + 1); }

static int check(const struct block *b)
{
    const uint8_t *d = (const uint8_t *)(b + 1);
    const char *what = NULL;
    if (b->front != FRONT) { printf("heap: header at %p destroyed\n", (void *)b); return 1; }
    if (memcmp(d + b->size, back, sizeof back)) what = "written past the end";
    for (uint32_t i = 0; b->freed && i < b->size; i++)
        if (d[i] != FREED) what = "written after free";
    if (what) printf("heap: block of %lu from %s:%d %s\n", (unsigned long)b->size, b->file, b->line, what);
    return what != NULL;
}

int dbg_heap_check(void)
{
    int bad = 0;
    for (struct block *b = all; b; b = b->next) {
        bad += check(b);
        if (b->front != FRONT) break;         /* its next pointer cannot be trusted */
    }
    return bad;
}

void *dbg_malloc(size_t n, const char *file, int line)
{
    struct block *b = malloc(sizeof *b + n + sizeof back);
    if (!b) return NULL;
    *b = (struct block){ all, file, line, 0, (uint32_t)n, FRONT };
    memcpy(data(b) + n, back, sizeof back);
    all = b;
    return data(b);
}

void dbg_free(void *p)
{
    if (!p) return;
    struct block *b = (struct block *)p - 1;
    if (check(b)) return;                     /* damaged: leave it for the report */
    if (b->freed) { printf("heap: %s:%d freed twice\n", b->file, b->line); return; }
    memset(p, FREED, b->size);
    b->freed = 1;
    if (++held <= KEEP) return;
    struct block **last = NULL;               /* really free the oldest one held back */
    for (struct block **q = &all; *q; q = &(*q)->next)
        if ((*q)->freed) last = q;
    b = *last;
    check(b);                                 /* the last chance to notice */
    *last = b->next;
    held--;
    b->front = 0;
    free(b);
}
```

</details>

## NULL 포인터를 잡는 벽

STM32F4의 0번지에는 플래시가 연결되어 있어서 NULL에서 읽어도 fault가 나지 않습니다. 값이 돌아오므로 한참 뒤에 이상해집니다. 0번지에도 벽을 둡니다.

```c
mpu_protect(3, 0, 32, MPU_NONE);
```

```text
fault: CFSR 0x00000082 address 0x00000004 pc 0x00000274 lr 0x00000303
```

주소 0x4는 NULL로 읽은 구조체 안에서 `value`의 위치입니다. 벽이 벡터 테이블을 덮고 있지만 CPU가 예외 때 벡터를 읽는 것은 막히지 않아 핸들러가 실행됐습니다. 큰 구조체의 뒤쪽 멤버는 32바이트를 넘으므로 이 벽으로는 잡히지 않습니다.

## 어느 방법이 무엇을 놓치나

디버깅이 끝난 뒤 무엇을 제품에 남길지도 여기서 고릅니다.
| 방법 | 알려 주는 때 | 놓치는 것 | 제품에 남길까 |
|---|---|---|---|
| 버퍼 뒤의 벽 | 쓰는 순간 | 벽을 건너뛴 쓰기, DMA | 남김. 실행 비용은 켤 때뿐 |
| 읽기 전용 상자 | 쓰는 순간 | DMA | 남김. 바꿀 때마다 열고 닫음 |
| 표시와 `CHECK()` | 다음 검사 | 표시를 건너뛴 쓰기, 원래 값과 같은 쓰기 | 중요한 구조체 몇 개만 |
| DWT 감시 | 쓴 직후 | 이 예외보다 급하거나 같은 ISR, 인터럽트를 막은 구간, DMA | 뺌. 비교기를 디버거와 나눠 씀 |
| 스택 아래의 벽 | 넘치는 순간 | 벽보다 큰 배열 | 남김 |
| `-fstack-protector-strong` | 함수가 끝날 때 | 배열 앞쪽, 끝나지 않는 함수 | 남김. 배열을 가진 함수가 조금 느려짐 |
| `dbgheap` | 검사하거나 해제할 때 | 붙들어 두기가 끝난 블록 | 뺌 |
| ASan | 쓰는 순간 | PC에서 돌지 않는 코드 | PC의 시험에 |

MPU는 코어가 하는 접근만 봅니다. **DMA가 쓰면 벽도 상자도 조용합니다.** 벽을 두었는데도 값이 바뀌면 DMA를 먼저 의심하고, 전송 개수의 단위가 바이트인지 데이터 폭인지 확인합니다([4-10](/blog/embedded/modern-recipes/part4-10-dma-basics)).

구역의 수는 정해져 있습니다. Cortex-M4의 MPU는 8개이고, 번호가 큰 구역이 우선합니다. FreeRTOS의 MPU 포트는 구역을 스스로 쓰므로 이 코드와 섞지 않습니다. Cortex-M23과 M33은 MPU 레지스터의 모양이 달라 `mpu.c`를 그대로 쓸 수 없습니다.

## 오염처럼 보이지만 아닌 것

- **캐시.** 데이터 캐시가 있는 Cortex-M7에서 DMA가 채운 버퍼를 그냥 읽으면 옛 값이 보입니다. 메모리의 값은 맞습니다. 읽기 전에 캐시를 무효화하면 사라지는지 봅니다([2-06](/blog/embedded/modern-recipes/part2-06-arm-cache)).
- **타입이 다른 포인터.** `float` 변수를 `uint32_t *`로 읽고 쓰면 C의 규칙(C11 6.5절 7항)에 어긋나, 최적화한 빌드에서 컴파일러가 순서를 바꾸거나 읽기를 생략할 수 있습니다. `-fno-strict-aliasing`으로 빌드해 증상이 사라지면 이쪽입니다. 비트를 옮길 때는 `memcpy()`를 씁니다. `uint8_t *`로 바이트를 읽는 것은 허용됩니다.
- **`volatile` 누락.** ISR이 바꾼 값이 안 바뀐 것처럼 보입니다([10-09](/blog/embedded/modern-recipes/part10-09-timing-race-diag#1-컴파일러-탓인지-먼저-봅니다)).

## 직접 돌려 보기

위의 출력은 모두 Arm GNU Toolchain 14.2로 빌드하고 QEMU 11.2.0의 `mps2-an386`(Cortex-M4)에서 실행한 것입니다. `hello.h`, `hello.c`, `mpu.h`, `mpu.c`, `dbgheap.h`, `dbgheap.c`와 아래 파일을 한 폴더에 둡니다.

<details>
<summary><code>main.c</code>, <code>boot.c</code>, <code>lab.ld</code> — 경우를 고르는 프로그램과 시작 코드</summary>

```c title="main.c"
/* main.c: build with -DCASE=0 ... 7 */
#include <stdio.h>
#include "hello.h"
#include "mpu.h"
#if CASE == 7
#include <string.h>
#include "dbgheap.h"
#endif

extern uint8_t __stack_bottom__[];            /* lowest 32 bytes of the stack */

__attribute__((noinline)) int deep(int n)     /* eats the stack */
{
    if (n == 100000) return 0;
    volatile char line[24] = { (char)n };
    return deep(n + 1) + line[0];
}

/* the same bug, but in a local buffer */
__attribute__((noinline)) char first_letter(const uint8_t *pkt)
{
    char name[NAME_MAX];
    for (int i = 0; i < pkt[0]; i++) ((volatile char *)name)[i] = (char)pkt[1 + i];
    return name[0];
}
uintptr_t __stack_chk_guard = 0x00F3A55Au;    /* a product fills it with a random number */
_Noreturn void __stack_chk_fail(void)
{
    printf("stack: buffer overrun, returned to 0x%08lx\n", (uint32_t)__builtin_return_address(0));
    for (;;) __asm volatile("udf #0");
}

/* a mark between two members, and the last place where it was still intact */
struct { char name[NAME_MAX]; uint32_t mark, max_rpm; } peer = { "", 0x5AFE5AFEu, 3000 };
int last_good;
void check_mark(int line)
{
    if (peer.mark == 0x5AFE5AFEu) { last_good = line; return; }
    printf("mark 0x%08lx: broken between line %d and line %d\n", peer.mark, last_good, line);
    for (;;) __asm volatile("udf #0");
}
#define CHECK() check_mark(__LINE__)

/* what the UART delivered: length 20, then 20 characters */
const uint8_t packet[] = "\x14" "boiler-room-pump-7\r\n";

int main(void)
{
    max_rpm = 3000;
    printf("max_rpm %lu\n", max_rpm);
#if CASE == 0                                 /* nothing in place */
    on_hello(packet);
    printf("max_rpm %lu = 0x%08lx\n", max_rpm, max_rpm);
#elif CASE == 1                               /* a wall behind the buffer (-DWALL) */
    mpu_protect(0, (uintptr_t)hello.wall, 32, MPU_NONE);
    on_hello(packet);
#elif CASE == 2                               /* the variable in a locked box */
    static struct { uint32_t max_rpm, unused[7]; } box __attribute__((aligned(32))) = { 3000, { 0 } };
    mpu_protect(1, (uintptr_t)&box, sizeof box, MPU_READ_ONLY);
    printf("box %lu\n", box.max_rpm);         /* reading is fine */
    uint32_t *wild = &box.max_rpm;
    __asm volatile("" : "+r"(wild));          /* hide where the pointer came from */
    *wild = 0;
#elif CASE == 3                               /* a wall under the stack */
    mpu_protect(2, (uintptr_t)__stack_bottom__, 32, MPU_NONE);
    deep(0);
#elif CASE == 4                               /* a wall over address 0 */
    mpu_protect(3, 0, 32, MPU_NONE);
    struct { void *next; int value; } *item = 0;
    __asm volatile("" : "+r"(item));
    printf("value %d\n", item->value);
#elif CASE == 5                               /* -fstack-protector-strong */
    printf("%c\n", first_letter(packet));
#elif CASE == 6                               /* a mark, for chips without an MPU */
    CHECK();
    puts("read the temperature");
    CHECK();
    for (int i = 0; i < packet[0]; i++) ((volatile char *)peer.name)[i] = (char)packet[1 + i];
    CHECK();
#elif CASE == 7                               /* heap */
    char *a = malloc(10), *b = malloc(20);
    memset(a, 'A', 11);                       /* one too many */
    printf("damaged: %d\n", dbg_heap_check());
    free(b);
    free(b);
    b[3] = 0;                                 /* already freed */
    printf("damaged: %d\n", dbg_heap_check());
    for (int i = 0; i < 6; i++) free(malloc(8));
#endif
    printf("still running\n");
    return 0;
}
```

```c title="boot.c"
/* boot.c: start-up, HardFault report and printf for QEMU (semihosting) */
#include <stdint.h>
#include <stdio.h>
extern uint32_t _sidata, _sdata, _edata, _sbss, _ebss, _estack;
int main(void);

static int host(int op, const void *arg)
{
    register int r0 __asm("r0") = op;
    register const void *r1 __asm("r1") = arg;
    __asm volatile("bkpt 0xab" : "+r"(r0) : "r"(r1) : "memory");
    return r0;
}
static void quit(int code)
{
    const uint32_t arg[2] = { 0x20026u, (uint32_t)code };
    host(0x20, arg);
    for (;;) { }
}
int _write(int fd, const char *p, int n)
{
    (void)fd;
    for (int i = 0; i < n; i++) host(3, p + i);
    return n;
}
void *_sbrk(int n)
{
    static char heap[4096], *top = heap;
    char *p = top;
    if (n > heap + sizeof heap - top) return (void *)-1;
    top += n;
    return p;
}

void Reset_Handler(void)
{
    uint32_t *s = &_sidata;
    for (uint32_t *d = &_sdata; d < &_edata; ) *d++ = *s++;
    for (uint32_t *d = &_sbss; d < &_ebss; ) *d++ = 0;
    setvbuf(stdout, 0, _IONBF, 0);
    quit(main());
}

void report(const uint32_t *frame)            /* r0-r3, r12, lr, pc, xpsr */
{
    uint32_t cfsr = *(volatile uint32_t *)0xE000ED28;
    printf("fault: CFSR 0x%08lx", cfsr);
    if (cfsr & 0x80) printf(" address 0x%08lx", *(volatile uint32_t *)0xE000ED34);
    if (!(cfsr & 0x1010)) printf(" pc 0x%08lx lr 0x%08lx", frame[6], frame[5]);
    printf("\n");
    quit(1);
}
uint32_t fault_stack[512], *const fault_top = fault_stack + 512;
__attribute__((naked)) void HardFault_Handler(void)
{
    __asm volatile("mov r0, sp\n ldr r1, =fault_top\n ldr r1, [r1]\n mov sp, r1\n"
                   "b report\n");           /* the old stack may be full */
}
static void hang(void) { for (;;) { } }

__attribute__((section(".vectors"), used))
void (*const vectors[16])(void) = {
    [0] = (void (*)(void))&_estack, [1] = Reset_Handler, [2] = hang,
    [3] = HardFault_Handler, [4 ... 15] = hang,
};
```

```text title="lab.ld"
MEMORY { FLASH (rx) : ORIGIN = 0, LENGTH = 256K
         RAM (rwx)  : ORIGIN = 0x20000000, LENGTH = 64K }
ENTRY(Reset_Handler)
SECTIONS {
  .text : { KEEP(*(.vectors)) *(.text*) *(.rodata*) *(.ARM.*) . = ALIGN(4); } > FLASH
  .data : { _sdata = .; *(.data*) . = ALIGN(4); _edata = .; } > RAM AT > FLASH
  _sidata = LOADADDR(.data);
  .bss (NOLOAD) : { _sbss = .; *(.bss* COMMON) . = ALIGN(4); _ebss = .; } > RAM
  .stack (NOLOAD) : { . = ALIGN(32); __stack_bottom__ = .; . += 2K; _estack = .; } > RAM
}
```

</details>

`c`를 0부터 7까지 바꿉니다. 1번만 `-DWALL`을 더합니다.

```bash
c=1; wall=-DWALL                  # for the other cases: wall=-UWALL
arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -Og -g -Wall -Wextra -fstack-protector-strong \
  -nostdlib --specs=nano.specs -T lab.ld -DCASE=$c $wall \
  boot.c main.c hello.c mpu.c dbgheap.c -lc_nano -lnosys -lgcc -o c$c.elf
qemu-system-arm -M mps2-an386 -display none -monitor none -serial null \
  -semihosting-config enable=on,target=native -kernel c$c.elf
```

| `c` | 하는 일 |
|---|---|
| 0 | 아무 장치도 없이 이름을 받음 |
| 1 | 버퍼 뒤의 벽 |
| 2 | 읽기 전용 상자 |
| 3 | 스택 아래의 벽 |
| 4 | 0번지의 벽 |
| 5 | 지역 배열과 `-fstack-protector-strong` |
| 6 | 표시와 `CHECK()` |
| 7 | 힙 |

링커의 `is not implemented` 경고는 쓰지 않는 함수에 대한 것입니다. 이 실험은 도구가 넘침을 잡는지를 보여 줍니다. 실제 STM32F4 보드에서는 실행하지 않았습니다. DMA의 쓰기도 시험하지 않았습니다.

## 정리

- 덮인 값을 16진수와 글자로 읽습니다. 로그에 원래 값을 그대로 남겨야 할 수 있습니다.
- `nm -n`으로 바로 앞의 버퍼를 찾고, 그 버퍼의 끝을 32의 배수에 맞춰 벽을 세웁니다. 쓴 함수의 이름이 `pc`와 `lr`로 나옵니다.
- 변수만 옮기면 증상이 옮겨 갈 뿐입니다. 고치는 곳은 길이를 확인하지 않은 복사입니다.
- 벽이 조용한데 값이 바뀌면 DMA를 봅니다.

다음 편은 [10-09: 타이밍·race 진단](/blog/embedded/modern-recipes/part10-09-timing-race-diag)입니다. 메모리를 넘겨 쓴 곳이 없는데도 값이 가끔 틀리는 경우를 다룹니다.

## 참고 자료

- [Armv7-M Architecture Reference Manual](https://developer.arm.com/documentation/ddi0403/latest/) DDI 0403E.b — B3.5(MPU의 구역과 `RASR`, HardFault 핸들러에서의 동작), B3.2.15(`CFSR`), C1.8과 Table C1-14(DWT 비교기)
- [AddressSanitizer 문서](https://clang.llvm.org/docs/AddressSanitizer.html) — 빌드 옵션과 찾는 오류의 종류

## 관련 항목

- [10-03: GDB로 원격 디버깅](/blog/embedded/modern-recipes/part10-03-gdb-remote-debug) — 디버거를 붙일 수 있을 때
- [10-04: 하드폴트 분석](/blog/embedded/modern-recipes/part10-04-hardfault-analysis) — `CFSR`의 나머지 비트와 제품용 핸들러
- [8-09: 스택 분석](/blog/embedded/modern-recipes/part8-09-stack-analysis) — 스택을 얼마로 잡을지
- [2-07: MPU](/blog/embedded/modern-recipes/part2-07-arm-mpu) — 구역의 속성과 크기를 정하는 규칙
