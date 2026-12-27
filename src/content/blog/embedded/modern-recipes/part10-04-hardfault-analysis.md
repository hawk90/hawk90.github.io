---
title: "Cortex-M 하드폴트 분석 — Stacked Frame·CFSR 읽기"
slug: "embedded/modern-recipes/part10-04-hardfault-analysis"
date: 2026-04-19T09:03:00
description: "HardFault_Handler에서 멈춘 Cortex-M의 원인 줄을 찾는 순서입니다. 스택에 저장된 PC와 CFSR을 읽고, 언제 PC를 믿고 언제 LR이나 다른 단서를 봐야 하는지 QEMU에서 일으킨 fault의 출력으로 확인합니다."
series: "Modern Embedded Recipes"
seriesOrder: 114
tags: [recipes, debugging, hardfault, cortex-m]
topics: ["embedded"]
---

## 한 줄 요약

> **"HardFault에서는 스택에 저장된 PC를 읽고, CFSR로 그 PC를 믿어도 되는지 확인합니다."** PC가 곧바로 원인 줄인 경우도 있지만, 뛰어간 주소이거나 이미 지나친 뒤이거나 아예 저장되지 않은 경우도 있습니다.

## 어떤 상황에서 쓰나

펌웨어가 멈춰 디버거로 세워 보니 `HardFault_Handler`의 무한 루프입니다. PC는 핸들러 안을 가리키고 있어 어디서 죽었는지 알려 주지 않습니다. 이 글은 여기서 **원인이 된 줄까지** 가는 순서를 따라갑니다.

QEMU 11.1.3의 `mps2-an386`(Cortex-M4)에서 일부러 fault를 일으킨 출력을 사용합니다. 대상은 Cortex-M3와 M4입니다. M0와 M0+에는 CFSR이 없고, TrustZone을 쓰는 ARMv8-M은 스택을 고르는 방법이 다릅니다. 이미 재부팅된 뒤라면 [10-12](/blog/embedded/modern-recipes/part10-12-postmortem-analysis)의 기록 방법을 먼저 봅니다.

## 핵심 개념 — Stacked Frame

예외가 발생하면 CPU는 핸들러로 가기 전에 레지스터 여덟 개를 스택에 저장합니다. 나중에 돌아가기 위해서입니다. fault가 난 순간의 PC도 여기에 있습니다.

![HardFault에 들어갈 때 스택에 쌓이는 값. sp[0]부터 R0, R1, R2, R3, R12, LR, PC, xPSR 순서이고, FP를 쓰고 있었다면 그 위에 18워드가 더 있음. 핸들러의 LR인 EXC_RETURN의 bit 2가 0이면 MSP, 1이면 PSP에서 찾음](/images/blog/modern-recipes/diagrams/part10-04-stack-frame.svg)

스택은 둘일 수 있습니다. 핸들러와 RTOS 없는 코드는 MSP를, RTOS의 태스크는 보통 PSP를 씁니다. 핸들러에 들어온 순간의 LR에는 돌아갈 주소 대신 `EXC_RETURN`이라는 표시가 들어 있습니다. 이 값의 **bit 2가 0이면 MSP, 1이면 PSP**에 저장된 것입니다.

FP(부동소수점) 레지스터가 함께 저장되어도 `sp[6]`이 PC라는 점은 같습니다. FP 영역은 높은 주소 쪽에 붙습니다. fault 직전의 SP를 계산할 때는 저장된 xPSR의 bit 9도 봅니다. 1이면 CPU가 8바이트 정렬을 맞추려고 4바이트를 더 비워 둔 것입니다.

### 디버거가 붙어 있다면

핸들러 코드를 고치지 않아도 됩니다. GDB는 `EXC_RETURN`을 해석해 fault 이전의 호출 스택까지 이어 줍니다. 아래는 명령의 순서이며, 이 글에서 실행한 출력은 아닙니다.

```text
(gdb) backtrace                  # frames below <signal handler called> are the culprit
(gdb) p/x $lr                    # EXC_RETURN: bit 2 picks the stack
(gdb) x/8wx $msp                 # or $psp: R0 R1 R2 R3 R12 LR PC xPSR
(gdb) p/x *(unsigned int *)0xE000ED28    # CFSR
```

`backtrace`가 이어지면 그 결과를 먼저 봅니다. 끊기면 셋째 줄처럼 직접 읽습니다. 이때 핸들러가 C 함수라면 스택이 그림보다 더 내려가 있을 수 있습니다. ST의 예제에 있는 `while (1)`뿐인 핸들러도 `-O0`에서는 `push {r7}`부터 실행하므로, fault가 MSP를 쓰던 중에 났다면 PC는 일곱째가 아니라 **여덟째 값**에 있습니다. PSP에 저장된 값은 밀리지 않습니다.

핸들러에 들어가기 직전에 세우면 이런 문제가 없습니다. OpenOCD에서는 `monitor cortex_m vector_catch hard_err`를 걸어 두고 재현합니다.

## Step 1 — Handler에서 SP 잡기

디버거가 없을 때는 핸들러가 직접 출력해야 합니다. C 함수가 스택을 건드리기 전에 SP를 잡아야 하므로 앞부분은 어셈블리로 씁니다.

```c
__attribute__((naked)) void HardFault_Handler(void) {
    __asm volatile (
        "tst   lr, #4           \n"   /* bit 2: 0 = MSP, 1 = PSP */
        "ite   eq               \n"
        "mrseq r0, msp          \n"
        "mrsne r0, psp          \n"
        "mov   r1, lr           \n"   /* EXC_RETURN */
        "b     hardfault_report \n");
}

void hardfault_report(uint32_t *sp, uint32_t exc_return) {
    pr("HARDFAULT  EXC_RETURN=0x%08x\n", exc_return);
    pr("PC   = 0x%08x  LR = 0x%08x  xPSR = 0x%08x\n", sp[6], sp[5], sp[7]);
    pr("CFSR = 0x%08x  HFSR = 0x%08x\n", *(volatile uint32_t *)0xE000ED28, *(volatile uint32_t *)0xE000ED2C);
    pr("MMFAR= 0x%08x  BFAR = 0x%08x\n", *(volatile uint32_t *)0xE000ED34, *(volatile uint32_t *)0xE000ED38);
    sh_exit(1);
}
```

`naked`는 컴파일러가 앞뒤에 다른 명령을 넣지 못하게 합니다. `tst`부터 네 줄이 bit 2를 보고 MSP나 PSP를 `r0`에 넣고, 그 값이 C 함수의 첫 인자 `sp`가 됩니다. `pr()`은 디버그 통로로 출력하는 작은 함수이고, `sh_exit()`는 QEMU를 끝냅니다. 보드에서는 이미 켜 둔 UART로 한 글자씩 보내는 함수로 바꿉니다.

startup 파일의 `HardFault_Handler`는 보통 weak로 선언되어 있어, 같은 이름의 함수를 만들면 이것이 대신 연결됩니다.

## Step 2 — CFSR 비트 해석

PC를 줄로 바꾸기 전에 CFSR(Configurable Fault Status Register, `0xE000ED28`)을 봅니다. 어떤 종류의 fault인지에 따라 **저장된 PC의 뜻이 달라지기** 때문입니다.

| CFSR에 선 비트 | 저장된 PC | 원인을 찾을 곳 |
| --- | --- | --- |
| `PRECISERR`와 `BFARVALID` | 실패한 명령 | PC의 줄. 접근한 주소는 BFAR |
| `DACCVIOL`과 `MMARVALID` | 실패한 명령 | PC의 줄. 접근한 주소는 MMFAR |
| `DIVBYZERO`, `NOCP` | 실패한 명령 | PC의 줄 |
| `UNALIGNED` | 실패한 명령 | PC의 줄. 어떤 명령이 걸리는지는 [표 아래](#정렬과-exc_return이-걸린-경우) |
| `INVSTATE`, `IBUSERR`, `IACCVIOL` | 대개 **뛰어간 주소** | 함수 포인터를 불렀다면 LR. 돌아오다 났다면 방금 끝난 함수의 스택 |
| `INVPC` | 예외가 **처음 끼어든 자리** | MSP와 PSP를 모두 봄. LR을 망가뜨린 핸들러나 문맥 전환 코드 |
| `UNDEFINSTR` | 해석하지 못한 명령 | PC가 함수 안이면 그 줄, 아니면 LR |
| `IMPRECISERR` | **실패한 명령보다 뒤** | [아래 절](#imprecise-bfsr--가장-까다로움) |
| `STKERR`, `MSTKERR` | **믿을 수 없음** | 스택 넘침. SP가 링커 스크립트나 태스크에 준 스택 범위 안인지 봄 |
| `UNSTKERR`, `MUNSTKERR` | **믿을 수 없음** | 예외가 도는 동안 SP나 스택을 망가뜨린 코드 |

BFAR과 MMFAR은 주소를 담는 레지스터입니다. `BFARVALID`나 `MMARVALID`가 0이면 그 안의 값은 이번 fault와 관계가 없습니다. 그 주소가 메모리 맵의 어디인지는 [2-05](/blog/embedded/modern-recipes/part2-05-arm-memory-map)에서 판정합니다.

HFSR(`0xE000ED2C`)도 함께 찍습니다. bit 30 `FORCED`가 1이면 원래 BusFault, UsageFault, MemManage였는데 HardFault로 올라왔다는 뜻입니다. 그 핸들러를 켜지 않았거나, 켰어도 실행 중이던 코드의 우선순위가 같거나 더 높아서 들어가지 못한 경우입니다. 진짜 종류는 CFSR에 있습니다.

CFSR이 0이면 HFSR의 다른 두 비트를 봅니다.

- **bit 31 `DEBUGEVT`:** 디버거 없이 `BKPT`를 실행했습니다. semihosting 출력을 넣은 펌웨어를 디버거 없이 돌리면 이렇게 됩니다. 자세한 설명은 [10-05](/blog/embedded/modern-recipes/part10-05-uart-not-printing#semihosting--디버거가-붙어-있을-때만)에 있습니다.
- **bit 1 `VECTTBL`:** 예외가 났는데 벡터 테이블을 읽지 못했습니다. `VTOR`이 가리키는 주소를 확인합니다.

### 정렬과 EXC_RETURN이 걸린 경우

`UNALIGNED`는 명령에 따라 다릅니다. 여러 워드를 다루는 `LDRD`·`STRD`, `LDM`·`STM`, `PUSH`·`POP`, FP의 `VLDR`·`VSTR`, 그리고 `LDREX`·`STREX`는 주소가 어긋나면 **언제나** fault를 냅니다. 보통의 `LDR`과 `STR`은 `CCR`의 `UNALIGN_TRP`를 켰을 때만 냅니다.

`LR`이 부른 곳을 가리키는 것은 `BLX`로 부른 경우입니다. 스택에 저장한 복귀 주소가 덮였다면 `POP {PC}`나 `BX LR`에서 엉뚱한 곳으로 뜁니다. 이때 LR은 부른 곳을 알려 주지 않습니다. 방금 끝난 함수의 지역 배열부터 봅니다.

저장된 PC가 `0xFFFFFFFC`처럼 보일 때도 있습니다. 예외 핸들러가 아닌 코드가 `EXC_RETURN` 값으로 뛴 것입니다. 핸들러 밖에서는 이 값이 보통 주소로 취급되고, 그 영역에서는 명령을 실행할 수 없어 `IACCVIOL`이나 `INVSTATE`가 섭니다.

### 전체 비트

CFSR은 세 레지스터를 이어 붙인 것입니다. 위에서부터 UFSR(UsageFault), BFSR(BusFault), MMFSR(MemManage)입니다.

| Sub-register | 비트 | 이름 | 의미 |
|--------------|------|------|------|
| UFSR `[31:16]` | bit 16 | `UNDEFINSTR` | 정의되지 않은 명령 |
| UFSR `[31:16]` | bit 17 | `INVSTATE` | Thumb 비트 0 |
| UFSR `[31:16]` | bit 18 | `INVPC` | 예외에서 돌아갈 때 EXC_RETURN이 잘못됨 |
| UFSR `[31:16]` | bit 19 | `NOCP` | 코프로세서 없음 |
| UFSR `[31:16]` | bit 24 | `UNALIGNED` | 정렬되지 않은 접근 |
| UFSR `[31:16]` | bit 25 | `DIVBYZERO` | 0으로 나눔 |
| BFSR `[15:8]` | bit 8 | `IBUSERR` | 명령을 가져오다 실패 |
| BFSR `[15:8]` | bit 9 | `PRECISERR` | 데이터 접근 실패. PC와 주소가 정확함 |
| BFSR `[15:8]` | bit 10 | `IMPRECISERR` | 데이터 접근 실패. PC와 주소가 정확하지 않음 |
| BFSR `[15:8]` | bit 11 | `UNSTKERR` | 예외에서 돌아갈 때 스택을 읽다 실패 |
| BFSR `[15:8]` | bit 12 | `STKERR` | 예외에 들어갈 때 스택에 쓰다 실패 |
| BFSR `[15:8]` | bit 13 | `LSPERR` | FP 레지스터를 나중에 저장하다 실패 |
| BFSR `[15:8]` | bit 15 | `BFARVALID` | BFAR에 주소 적힘 |
| MMFSR `[7:0]` | bit 0 | `IACCVIOL` | 실행이 금지된 곳에서 명령을 가져옴 |
| MMFSR `[7:0]` | bit 1 | `DACCVIOL` | MPU가 막은 데이터 접근 |
| MMFSR `[7:0]` | bit 3 | `MUNSTKERR` | 예외에서 돌아갈 때 MPU 위반 |
| MMFSR `[7:0]` | bit 4 | `MSTKERR` | 예외에 들어갈 때 MPU 위반 |
| MMFSR `[7:0]` | bit 5 | `MLSPERR` | FP 레지스터를 나중에 저장하다 MPU 위반 |
| MMFSR `[7:0]` | bit 7 | `MMARVALID` | MMFAR에 주소 적힘 |

### 다섯 가지 fault를 실제로 일으켜 보기

위의 핸들러를 넣은 `hf.c`를 `-DCASE=N`으로 다섯 번 빌드해 돌렸습니다. `hf.c`는 이 절의 끝에 접어 두었습니다. 부팅 코드와 링커 스크립트는 [10-03의 실험 파일](/blog/embedded/modern-recipes/part10-03-gdb-remote-debug#실험에-쓸-파일)로 대신할 수 있습니다. `FLASH`의 시작을 `0x00000000`으로 바꿔 `an386.ld`로 저장합니다. 주소는 아래와 다르게 나옵니다.

| CASE | 코드 | 의도 |
| --- | --- | --- |
| 1 | `queue_pop()`이 빈 큐에서 `q->head->next`를 읽음 | NULL 읽기 (0x0, 0x4) |
| 2 | `((struct item *)0)->next = ...` | NULL 쓰기 |
| 3 | `*(volatile uint32_t *)0x60000000` 읽기 | 매핑되지 않은 주소 |
| 4 | `write_null_next` 주소의 bit 0을 지운 함수 포인터 호출 | Thumb 비트 누락 |
| 5 | `CCR.DIV_0_TRP`를 켜고 `1 / 0` | 0으로 나누기 |

```bash
arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -O1 -g -ffreestanding -nostdlib -DCASE=$c \
  -T an386.ld startup.c sh.c hf.c -lgcc -o hf$c.elf
qemu-system-arm -M mps2-an386 -nographic -monitor none -serial none \
  -semihosting-config enable=on,target=native -kernel hf$c.elf
```

```text
=== CASE 1
case 1
queue_pop(empty) returned 67
=== CASE 2
case 2
=== CASE 3
case 3
HARDFAULT  EXC_RETURN=0xfffffff9
PC   = 0x000002fa  LR = 0x00000325  xPSR = 0x61000000
CFSR = 0x00008200  HFSR = 0x40000000
MMFAR= 0x00000000  BFAR = 0x60000000
=== CASE 4
case 4
HARDFAULT  EXC_RETURN=0xfffffff9
PC   = 0x00000280  LR = 0x00000309  xPSR = 0x60000000
CFSR = 0x00020000  HFSR = 0x40000000
MMFAR= 0x00000000  BFAR = 0x00000000
=== CASE 5
case 5
HARDFAULT  EXC_RETURN=0xfffffff9
PC   = 0x00000310  LR = 0x00000339  xPSR = 0x21000000
CFSR = 0x02000000  HFSR = 0x40000000
MMFAR= 0x00000000  BFAR = 0x00000000
```

출력이 셋으로 갈립니다.

**CASE 3과 5는 PC가 답입니다.** 3은 CFSR 0x8200, 곧 `PRECISERR`와 `BFARVALID`입니다. 0x2fa의 명령이 BFAR의 0x60000000을 읽다가 실패했습니다. 5는 bit 25 `DIVBYZERO`이고 0x310이 나누는 명령입니다. 0으로 나누기는 `CCR`의 `DIV_0_TRP`를 켜야만 fault가 됩니다. 끄면 결과가 0인 채로 지나갑니다.

**CASE 4는 LR이 답입니다.** bit 17 `INVSTATE`입니다. Cortex-M의 함수 포인터는 bit 0이 1이어야 하는데 이것이 0이었습니다. 저장된 PC 0x280은 잘못 부른 줄이 아니라 뛰어간 함수의 시작 주소입니다. 부른 곳은 LR의 0x309로 찾습니다. LR은 돌아올 주소라서 부른 명령의 **바로 다음**을 가리킵니다. 끝자리의 1은 Thumb 표시입니다.

**CASE 1과 2는 fault가 나지 않았습니다.** 빈 큐에서 `NULL->next`를 읽었는데 67이라는 값이 돌아왔습니다. 이 머신의 0번지에는 벡터 테이블이 있고, 0x4에는 리셋 핸들러의 주소 0x43, 곧 67이 들어 있습니다. CASE 2의 쓰기도 QEMU에서는 아무 표시 없이 지나갔습니다. STM32F405/407도 0번지에 Flash나 다른 메모리가 연결되므로 같은 일이 생길 수 있습니다. "HardFault가 없으니 NULL 접근은 없다"고 판단하면 안 됩니다. NULL 접근을 잡으려면 MPU로 0번지를 막습니다. 방법은 [10-08](/blog/embedded/modern-recipes/part10-08-memory-corruption)에 있습니다.

C에서 NULL 역참조와 0으로 나누기는 정의되지 않은 동작입니다. 컴파일러가 코드를 다르게 바꿀 수 있으므로 다른 빌드에서 같은 결과를 기대하지 않습니다.

<details>
<summary><code>hf.c</code> — 다섯 가지 fault를 일으키는 코드</summary>

위 출력을 만든 원본이 남아 있지 않아 다시 쓴 파일입니다. 아래의 `addr2line` 출력과 줄 번호를 맞췄지만 주소는 다릅니다. 다섯 경우의 빌드와 fault를 낼 명령까지만 확인했고, QEMU에서 실행하지는 않았습니다.

```c title="hf.c"
#include <stdint.h>
void pr(const char *, ...);
void sh_exit(int code);
#ifndef CASE
#define CASE 1                    /* 1..5, set with -DCASE=N */
#endif

__attribute__((naked)) void HardFault_Handler(void) {
    __asm volatile (
        "tst   lr, #4           \n"   /* bit 2: 0 = MSP, 1 = PSP */
        "ite   eq               \n"
        "mrseq r0, msp          \n"
        "mrsne r0, psp          \n"
        "mov   r1, lr           \n"   /* EXC_RETURN */
        "b     hardfault_report \n");
}

void hardfault_report(uint32_t *sp, uint32_t exc_return) {
    pr("HARDFAULT  EXC_RETURN=0x%08x\n", exc_return);
    pr("PC   = 0x%08x  LR = 0x%08x  xPSR = 0x%08x\n", sp[6], sp[5], sp[7]);
    pr("CFSR = 0x%08x  HFSR = 0x%08x\n", *(volatile uint32_t *)0xE000ED28, *(volatile uint32_t *)0xE000ED2C);
    pr("MMFAR= 0x%08x  BFAR = 0x%08x\n", *(volatile uint32_t *)0xE000ED34, *(volatile uint32_t *)0xE000ED38);
    sh_exit(1);
}

struct item  { uint32_t value; struct item *next; };
struct queue { struct item *head; };
#define NOINLINE __attribute__((noinline))

NOINLINE struct item *queue_pop(struct queue *q) {
    return ((volatile struct item *)q->head)->next;        /* empty queue: reads address 4 */
}

NOINLINE void write_null_next(void) {
    ((volatile struct item *)0)->next = 0;
}

NOINLINE uint32_t read_unmapped(void) {
    return *(volatile uint32_t *)0x60000000;
}

NOINLINE void call_even_ptr(void) {
    void (*volatile f)(void) = (void (*)(void))((uintptr_t)write_null_next & ~1u);
    f();                                                   /* bit 0 is 0: INVSTATE */
}
NOINLINE int divide(int a, int b) {
    return a / b;
}

int main(void) {
    pr("case %d\n", CASE);
#if CASE == 1
    struct queue q = { 0 };
    pr("queue_pop(empty) returned %u\n", (unsigned)(uintptr_t)queue_pop(&q));
#elif CASE == 2
    write_null_next();
#elif CASE == 3
    pr("%u\n", read_unmapped());
#elif CASE == 4
    call_even_ptr();
#elif CASE == 5
    *(volatile uint32_t *)0xE000ED14 |= 1u << 4;           /* CCR.DIV_0_TRP */
    pr("%d\n", divide(1, 0));
#endif
    return 0;
}
```

</details>

## Step 3 — PC를 source line으로

저장된 주소를 **지금 칩에서 도는 펌웨어의 ELF**와 함께 `addr2line`에 넣습니다.

```text
$ arm-none-eabi-addr2line -s -e hf3.elf -f 0x000002fa
read_unmapped
hf.c:40
$ arm-none-eabi-addr2line -s -e hf4.elf -f 0x00000280
write_null_next
hf.c:35
$ arm-none-eabi-addr2line -s -e hf5.elf -f 0x00000310
divide
hf.c:48
```

CASE 3과 5는 fault를 낸 함수와 줄이 바로 나왔습니다. CASE 4에서 나온 `write_null_next`는 피해자입니다. LR의 0x309를 넣어야 잘못 부른 `call_even_ptr()`이 나옵니다. LR을 풀면 호출의 다음 줄이 나올 수 있으므로 그 바로 앞의 호출을 봅니다. GDB에서는 `list *0x2fa`가 같은 일을 합니다.

줄을 찾은 다음에는 그 줄의 값이 어디서 왔는지 거슬러 올라갑니다. CASE 3이라면 "0x60000000을 읽은 줄"이 아니라 "포인터에 0x60000000을 넣은 줄"이 고칠 곳입니다. 저장된 R0~R3에 그 값이나 관련된 인자가 남아 있는지도 봅니다. 최적화한 빌드의 줄 번호는 한두 줄 어긋날 수 있으므로, 의심되면 `arm-none-eabi-objdump -dS`로 그 주소의 명령을 직접 봅니다.

## Imprecise BFSR — 가장 까다로움

CFSR이 `0x00000400`이면 bit 10 `IMPRECISERR`만 선 것입니다. BFAR은 채워지지 않고 PC도 정확하지 않습니다.

쓰기 명령은 값을 버퍼에 맡기고 끝날 수 있습니다. CPU가 다음 명령들을 실행하는 동안 버스에서 실패가 돌아오면, 저장된 PC는 이미 그 쓰기를 지난 뒤입니다. 원인은 **PC보다 앞에서 실행된 쓰기** 중 하나입니다.

Cortex-M4에서는 이 버퍼를 끄고 다시 재현합니다.

```c
/* Debug only: ACTLR.DISDEFWBUF, no write buffer for the default memory map */
*(volatile uint32_t *)0xE000E008 |= (1u << 1);
```

ACTLR(Auxiliary Control Register)의 이 비트를 켜면 bus fault가 모두 `PRECISERR`로 바뀝니다. 다른 코어에는 그대로 적용되지 않습니다. 대신 쓰기가 끝날 때까지 다음 명령이 기다리므로 느려집니다. 타이밍이 바뀌어 증상이 사라질 수도 있습니다. 원인을 찾으면 지웁니다. CASE 3의 읽기를 쓰기로 바꿔도 QEMU는 `PRECISERR`로 보고했습니다. 이 버퍼를 흉내 내지 않기 때문이라, `IMPRECISERR`는 보드에서만 볼 수 있습니다.

## 제품에 넣을 핸들러

위의 핸들러는 스택이 멀쩡하다고 믿습니다. 스택이 넘쳐서 난 HardFault라면 `sp[6]`을 읽는 순간 또 fault가 날 수 있습니다. 핸들러 안에서 HardFault가 또 나면 CPU는 lockup 상태로 멈추고 아무것도 남기지 못합니다.

그래서 제품용은 두 가지를 더합니다. 위의 출력은 Step 1의 핸들러로 얻은 것이고, 아래 핸들러의 출력은 아닙니다.

- **전용 스택으로 옮깁니다.** 원래 SP를 `r0`에 보관한 다음 MSP를 따로 잡아 둔 512바이트로 바꿉니다.
- **읽기 전에 확인합니다.** `STKERR`처럼 저장에 실패한 비트가 있거나 SP가 RAM 밖이면 `sp[6]`을 읽지 않습니다.

<details>
<summary><code>fault_frame.h</code>, <code>fault_handler.c</code> — 전용 스택과 SP 검사를 넣은 핸들러</summary>

`fault_frame.h`는 SP와 `EXC_RETURN`, CFSR을 보고 읽어도 되는 스택인지 판단합니다.

```c
// fault_frame.h — ARMv7-M core-frame selection; RAM range supplied by the platform
#pragma once
#include <stdint.h>
#include <stddef.h>

static inline const uint32_t *fault_core_frame(uintptr_t raw, uint32_t exc_return,
                                              uint32_t cfsr, uintptr_t lo, uintptr_t hi)
{
    switch (exc_return) {
    case 0xffffffe1u: case 0xffffffe9u: case 0xffffffedu:
    case 0xfffffff1u: case 0xfffffff9u: case 0xfffffffdu: break;
    default: return NULL;
    }
    const uint32_t stack_errors = (1u<<3)|(1u<<4)|(1u<<5)|(1u<<11)|(1u<<12)|(1u<<13);
    if (cfsr & stack_errors) return NULL;         // unstack/stack/lazy-state errors
    size_t fp_words = (exc_return & (1u << 4)) ? 0u : 18u;
    size_t bytes = (fp_words + 8u) * sizeof(uint32_t);
    if ((raw & 3u) || hi < lo || raw < lo || raw > hi || bytes > hi - raw) return NULL;
    return (const uint32_t *)raw;               // core registers precede the FP area
}
```

`fault_handler.c`는 스택을 바꾼 다음 그 함수로 확인하고 출력합니다.

```c
// fault_handler.c — capture original SP before switching to a reserved handler stack
#include "fault_frame.h"
void pr(const char *, ...);
void sh_exit(int code);
extern unsigned char __ram_start__, __ram_end__;
__attribute__((used, aligned(8))) static uint32_t fault_stack[128];

__attribute__((naked)) void HardFault_Handler(void) {
    __asm volatile (
        "tst   lr, #4           \n"
        "ite   eq               \n"
        "mrseq r0, msp          \n"
        "mrsne r0, psp          \n"
        "mov   r1, lr           \n"
        "ldr   r2, =fault_stack+512 \n"
        "msr   msp, r2          \n"
        "b     hardfault_report \n");
}

void hardfault_report(uint32_t *raw, uint32_t exc_return) {
    uint32_t cfsr = *(volatile uint32_t *)0xE000ED28;
    uint32_t hfsr = *(volatile uint32_t *)0xE000ED2C;
    const uint32_t *core = fault_core_frame((uintptr_t)raw, exc_return, cfsr,
        (uintptr_t)&__ram_start__, (uintptr_t)&__ram_end__);
    pr("HARDFAULT EXC_RETURN=0x%08x CFSR=0x%08x HFSR=0x%08x\n", exc_return, cfsr, hfsr);
    if (core) pr("PC=0x%08x LR=0x%08x xPSR=0x%08x\n", core[6], core[5], core[7]);
    else pr("frame unavailable; raw SP=0x%08x\n", (unsigned)(uintptr_t)raw);
    if (cfsr & (1u<<7)) pr("MMFAR=0x%08x\n", *(volatile uint32_t *)0xE000ED34);
    if (cfsr & (1u<<15)) pr("BFAR=0x%08x\n", *(volatile uint32_t *)0xE000ED38);
    sh_exit(1);                               // emulator harness only
}
```

</details>

`__ram_start__`와 `__ram_end__`는 링커 스크립트에서 RAM의 시작과 끝으로 정의합니다. STM32F407에서 스택을 CCM RAM(`0x10000000`)에 두었다면 그 범위도 허용하도록 고칩니다. 그대로 두면 멀쩡한 스택도 거부합니다. 이 검사는 주소의 범위만 봅니다. 범위 안이라도 MPU가 막은 곳이면 읽다가 다시 fault가 날 수 있습니다. 512바이트가 충분한지는 핸들러가 부르는 함수까지 넣어 확인합니다. 이 파일은 FP 명령을 쓰지 않게 빌드합니다.

핸들러가 할 일은 적을수록 좋습니다. fault가 UART 드라이버에서 났다면 같은 드라이버로 찍다가 다시 죽을 수 있습니다. 기다리는 반복문에는 횟수 제한을 둡니다. **RAM에 먼저 저장하고, 출력은 그다음**입니다. 저장한 것을 리셋 뒤에 읽는 방법과 빌드 번호를 함께 남기는 방법은 [10-12](/blog/embedded/modern-recipes/part10-12-postmortem-analysis#제품에-넣을-기록)에 있습니다. 전원이 꺼져도 남겨야 해서 backup SRAM을 쓴다면, 켜는 작업은 정상 부팅에서 미리 해 둡니다. 데이터 캐시가 있는 Cortex-M7에서는 리셋 전에 캐시의 내용을 RAM으로 내보냅니다.

## 자주 보는 함정

### 지난번 비트가 남아 있습니다

CFSR의 비트는 1을 써야 지워집니다. 리셋하지 않고 fault를 여러 번 재현하면 앞의 비트와 섞입니다. 읽은 다음 같은 값을 다시 씁니다.

```c
uint32_t cfsr = *(volatile uint32_t *)0xE000ED28;
*(volatile uint32_t *)0xE000ED28 = cfsr;    /* write 1 to clear */
```

### 태스크에서 났는데 MSP를 읽습니다

RTOS에서 `$msp`를 읽으면 그럴듯한 숫자 여덟 개가 나오지만 태스크의 것이 아닙니다. `EXC_RETURN`이 `0xFFFFFFFD`나 `0xFFFFFFED`라면 PSP를 봅니다. FP가 있는 Cortex-M4에서 나올 수 있는 값은 다음과 같습니다.

| EXC_RETURN | 복귀 모드 | 스택 | 저장 형태 |
| --- | --- | --- | --- |
| `0xFFFFFFE1` | Handler | Main(MSP) | Extended(FP 포함) |
| `0xFFFFFFE9` | Thread | Main | Extended |
| `0xFFFFFFED` | Thread | Process(PSP) | Extended |
| `0xFFFFFFF1` | Handler | Main | Basic |
| `0xFFFFFFF9` | Thread | Main | Basic |
| `0xFFFFFFFD` | Thread | Process | Basic |

태스크에서 난 fault를 같은 방법으로 푼 출력은 [Embedded Debugging 7장](/blog/tools/debugging/embedded/chapter07-rtos-troubleshooting)에 있습니다.

### 문맥 전환 코드에서 `INVPC`가 납니다

표에 없는 `EXC_RETURN`으로 돌아가려 하면 `INVPC`가 섭니다. HardFault 핸들러의 LR에는 그 잘못된 값이 그대로 들어 있습니다. 그래서 bit 2로 고른 스택이 틀릴 수 있으니 MSP와 PSP를 모두 읽어 봅니다. RTOS의 문맥 전환 코드를 직접 고쳤다면 LR을 저장하고 되돌리는 부분부터 봅니다.

## 정리

- `EXC_RETURN`의 bit 2로 MSP나 PSP를 고르고, 그 스택의 일곱째 값에서 PC를 읽습니다.
- PC를 줄로 바꾸기 전에 CFSR을 봅니다. 함수 포인터를 잘못 부른 경우는 LR, `IMPRECISERR`는 PC보다 앞의 쓰기, `STKERR`는 스택 넘침을 의심합니다.
- `addr2line`이 알려 주는 것은 죽은 줄입니다. 고칠 곳은 그 값을 만든 줄입니다.
- fault가 없다고 NULL 접근이 없는 것은 아닙니다. 0번지를 읽을 수 있는 칩에서는 엉뚱한 값이 조용히 돌아옵니다.

다음 편은 [UART 안 찍힐 때](/blog/embedded/modern-recipes/part10-05-uart-not-printing)입니다. 핸들러가 찍은 글자가 나오지 않는다면 그쪽부터 확인합니다.

## 참고 자료

- [Armv7-M Architecture Reference Manual](https://developer.arm.com/documentation/ddi0403/latest/) DDI 0403E.b — A3.2.1(정렬), B1.5.6~B1.5.8(저장되는 값과 `EXC_RETURN`), B1.5.14(fault별 동작), B3.2.15~B3.2.16(CFSR, HFSR)
- [Cortex-M4 Technical Reference Manual](https://developer.arm.com/documentation/ddi0439/latest/) DDI 0439 — 3.5절(쓰기 버퍼), 4.3.1절(ACTLR)

## 관련 항목

- [10-03: GDB 원격 디버깅](/blog/embedded/modern-recipes/part10-03-gdb-remote-debug) — 잘못된 값을 포인터에 넣은 코드를 watchpoint로 찾을 때
- [10-08: 메모리 오염 진단](/blog/embedded/modern-recipes/part10-08-memory-corruption) — 스택 넘침과 NULL 접근을 일찍 잡는 방법
- [8-02: 메모리 정렬](/blog/embedded/modern-recipes/part8-02-memory-alignment) — `UNALIGNED`가 나는 명령과 나지 않는 명령
