---
title: "AArch64 베어메탈이 첫 인터럽트에서 멈출 때 — VBAR_EL1, ESR_EL1, GICv3"
slug: "embedded/modern-recipes/part2-11-aarch64-exceptions-gicv3"
date: 2026-12-31T12:10:00
description: "AArch64 베어메탈 프로그램이 타이머 인터럽트를 켜자마자 말없이 멈춥니다. QEMU virt에서 원인을 확인하고, 예외 벡터 표를 놓아 ESR·ELR·FAR로 잘못된 접근을 찾은 뒤, GICv3 타이머 인터럽트를 받고 끝내는 데까지 갑니다."
series: "Modern Embedded Recipes"
seriesOrder: 162
tags: [recipes, aarch64, exception, gicv3, qemu]
draft: true
topics: ["embedded"]
---

## 한 줄 요약

> **AArch64에서는 `VBAR_EL1`에 벡터 표를 놓기 전까지 어떤 예외도 알아볼 수 없습니다.** 표부터 놓고 `ESR_EL1`, `ELR_EL1`, `FAR_EL1`을 찍게 만든 다음 인터럽트를 켭니다. 인터럽트는 받을 때 `IAR`를 읽고 끝날 때 `EOIR`에 씁니다.

## 어떤 상황에서 쓰나

Cortex-M만 다루다가 Cortex-A 보드에서 OS 없이 첫 프로그램을 돌립니다. UART에 `hello`는 찍힙니다. 타이머 인터럽트를 켜자 그 뒤로 아무것도 나오지 않습니다. 오류 메시지도, 재부팅도 없습니다.

Cortex-M에서는 벡터 표가 처음부터 정해진 자리에 있고, 칸마다 함수 주소가 들어 있으며, 코어가 레지스터 일부를 스택에 저장해 줍니다([2-04](/blog/embedded/modern-recipes/part2-04-cortex-m-exceptions)). AArch64는 셋 다 다릅니다.

| | Cortex-M | AArch64 |
|---|---|---|
| 표의 위치 | 리셋 때 정해짐, `VTOR`로 옮김 | `VBAR_EL1`에 직접 써야 함 |
| 표의 내용 | 함수 주소 | **명령**. 칸 하나가 128바이트 |
| 칸의 구분 | 인터럽트 번호마다 하나 | 예외의 종류와 어디서 왔는지로 16개 |
| 레지스터 저장 | 코어가 8개를 저장 | 코드가 전부 저장 |
| 인터럽트 번호 | 칸으로 알 수 있음 | GIC에서 읽음 |

이 글은 QEMU 11.2.0의 `virt` 보드(Cortex-A53 하나, GICv3)에서 멈춘 프로그램을 고칩니다. 컴파일러는 `aarch64-elf-gcc` 16.2.0입니다. 실제 보드에서는 실행하지 않았고, 주소는 모두 `virt`의 것입니다. 이 설정의 QEMU는 EL1에서 시작하지만, 실제 보드는 EL2나 EL3에서 시작할 수 있습니다. 그때는 `CurrentEL`을 먼저 확인합니다.

## 왜 말없이 멈추나

표를 놓지 않고 타이머를 켠 것이 `STEP 1`입니다. QEMU에 `-d int`를 주면 CPU가 받은 예외가 모두 남습니다. 두 번째 예외까지 옮기면 이렇습니다.

```text
Taking exception 5 [IRQ] on CPU 0
...from EL1 to EL1
...with ESR 0x0/0x3810000
...with SPSR 0x80000345
...with ELR 0x40101238
...to EL1 PC 0x280 PSTATE 0x3c5
Taking exception 1 [Undefined Instruction] on CPU 0
...from EL1 to EL1
...with ESR 0x0/0x2000000
...with SPSR 0x3c5
...with ELR 0x280
...to EL1 PC 0x200 PSTATE 0x3c5
```

인터럽트는 잘 왔습니다. 그런데 `VBAR_EL1`이 0이라 CPU는 `0x280`으로 뛰었습니다. 이 보드의 0번지는 빈 플래시라 거기에는 명령이 없습니다. 그래서 두 번째 예외가 났고, 이번에는 `0x200`으로 뛰어 또 같은 예외가 납니다. 그 뒤로는 `0x200`에서 끝없이 되풀이합니다.

**밖에서 보면 멈춘 것이지만 CPU는 쉬지 않고 예외를 받고 있었습니다.** 실제 칩에서 `VBAR_EL1`의 처음 값과 그 주소에 있는 내용은 보드마다 다르므로 증상도 달라질 수 있습니다. 디버거로 멈췄을 때 PC의 끝 세 자리가 `200`이나 `280`이면 벡터 표부터 의심합니다.

## 벡터 표를 놓습니다

표는 16칸입니다. 네 칸씩 네 묶음이고, 묶음마다 동기 예외, IRQ, FIQ, SError 순서입니다. 리눅스의 표도 [같은 순서](https://github.com/torvalds/linux/blob/v6.12/arch/arm64/kernel/entry.S#L518-L539)입니다.

| 묶음 | 시작 | 어디서 왔나 |
|---|---|---|
| 0~3 | `0x000` | 같은 EL, 스택은 `SP_EL0` |
| 4~7 | `0x200` | 같은 EL, 스택은 그 EL의 것(`SP_EL1`) |
| 8~11 | `0x400` | 아래 EL, 64비트 |
| 12~15 | `0x600` | 아래 EL, 32비트 |

EL1에서만 도는 이 프로그램은 두 번째 묶음만 씁니다. `0x200`이 동기 예외(4번), `0x280`이 IRQ(5번)입니다. 앞의 로그에 나온 두 주소가 여기서 나왔습니다.

표는 2048바이트 경계에 놓습니다. `VBAR_EL1`의 아래 11비트는 주소로 쓰이지 않아서, 경계가 맞지 않으면 엉뚱한 곳이 표가 됩니다. 칸 하나는 명령 32개까지 들어갑니다. 번호만 정하고 공통 코드로 넘깁니다.

```c
    .macro entry number
    .balign 0x80                /* 32 instructions per entry */
    sub  sp, sp, #176
    stp  x0, x1, [sp, #0]
    mov  x0, #\number
    b    save_and_call
    .endm

    .section .text
    .balign 0x800               /* VBAR_EL1 bits 10:0 are reserved */
vectors:
    .set n, 0
    .rept 16
    entry n
    .set n, n + 1
    .endr
```

`save_and_call`은 C 함수가 바꿀 수 있는 `x0`~`x18`과 `x30`, 돌아갈 주소 `ELR_EL1`, 상태 `SPSR_EL1`을 저장하고 C 함수를 부릅니다. 돌아올 때는 되돌리고 `eret`를 실행합니다. 부동소수점 레지스터는 저장하지 않으므로 `-mgeneral-regs-only`로 컴파일러가 쓰지 못하게 막았습니다.

## 예외가 나면 세 레지스터를 봅니다

쓰지 않는 칸에도 모두 같은 보고 함수를 연결합니다. 인터럽트를 켜기 전에 이것부터 만들면 그다음 실수는 스스로 말합니다. `STEP 2`는 수신한 패킷의 1번 바이트부터 32비트 값을 읽는 흔한 코드입니다.

```c
return *(const volatile uint32_t *)p;       /* p may be odd */
```

```text
hello

unexpected exception
entry 0x0000000000000004
ESR   0x0000000096000021
ELR   0x0000000040101080
FAR   0x0000000040101231
```

| 레지스터 | 뜻 | 이번 값 |
|---|---|---|
| `ESR_EL1` | 원인. 비트 31~26이 종류(EC), 아래 비트가 세부 | EC `0x25`, 세부 코드 `0x21` |
| `ELR_EL1` | 예외가 난 명령의 주소 | `0x40101080` |
| `FAR_EL1` | 접근하려던 주소 | `0x40101231`, 홀수 |

`0x96000021`을 26비트 밀면 `0x25`입니다. 자주 만나는 EC는 다음과 같습니다. 값은 리눅스의 [`esr.h`](https://github.com/torvalds/linux/blob/v6.12/arch/arm64/include/asm/esr.h#L13-L48)에서 확인할 수 있습니다.

| EC | 뜻 | 먼저 볼 것 |
|---|---|---|
| `0x00` | 알 수 없는 명령 | `ELR`이 코드 영역인가 |
| `0x07` | 부동소수점 사용이 막힘 | `-mgeneral-regs-only`, `CPACR_EL1` |
| `0x21` | 같은 EL의 명령 읽기 실패 | 잘못된 함수 포인터, 깨진 `x30` |
| `0x25` | 같은 EL의 데이터 접근 실패 | `FAR`와 세부 코드 |

데이터 접근의 세부 코드는 아래 6비트이고, `0x21`은 정렬 오류입니다([`fault.c`](https://github.com/torvalds/linux/blob/v6.12/arch/arm64/mm/fault.c#L841)). 코드의 자리는 `ELR`로 찾습니다. ELF 파일은 멈춘 프로그램을 만든 바로 그것이어야 합니다.

```bash
aarch64-elf-addr2line -f -e step2.elf 0x40101080
```

```text
field
main.c:84
```

경로는 줄였습니다. 최적화한 코드라 줄 번호는 `field`의 닫는 괄호를 가리킵니다. 함수 이름까지 함께 봅니다. 이 코드는 리눅스에서는 멀쩡히 돕니다. 지금은 MMU가 꺼져 있어서 문제입니다. MMU를 끄면 데이터 메모리를 장치(Device) 메모리로 다루고, 장치 메모리에서는 정렬이 어긋난 접근이 예외가 됩니다. QEMU도 이 규칙을 [그대로 검사합니다](https://gitlab.com/qemu-project/qemu/-/blob/v11.2.0/target/arm/tcg/hflags.c#L31-70). 한 바이트씩 읽으면 MMU와 상관없이 맞습니다.

```c
return p[0] | (uint32_t)p[1] << 8 | (uint32_t)p[2] << 16 | (uint32_t)p[3] << 24;
```

```text
hello
field 0x0000000005040302
```

컴파일러가 스스로 어긋난 접근을 만들 수도 있으므로 빌드에 `-mstrict-align`을 넣었습니다. 이 옵션이 있어도 위의 포인터 변환은 막지 못합니다. 변환 자체가 "정렬이 맞다"는 약속이기 때문입니다.

## 타이머 인터럽트를 받습니다

인터럽트가 CPU까지 오려면 네 군데가 열려 있어야 합니다. 하나라도 닫혀 있으면 예외조차 나지 않습니다.

| 순서 | 어디 | 하는 일 |
|---|---|---|
| 1 | 타이머 `CNTP_CTL_EL0` | 요청을 냄 |
| 2 | GIC 분배기와 재분배기 | 그 번호를 켜고 그룹과 우선순위를 정함 |
| 3 | GIC의 CPU 인터페이스 `ICC_*` | 우선순위 문턱을 열고 그룹 1을 켬 |
| 4 | CPU의 `DAIF` | IRQ 마스크를 풂 |

`virt`에서 EL1 물리 타이머의 번호는 30입니다([`bsa.h`](https://gitlab.com/qemu-project/qemu/-/blob/v11.2.0/include/hw/arm/bsa.h#L33)). 16~31번은 CPU마다 따로 있는 인터럽트(PPI)라서, GICv3에서는 분배기(GICD)가 아니라 그 CPU의 **재분배기(GICR)**에서 켭니다. GICv2 예제를 옮기면 여기서 자주 막힙니다.

```c
static void gic_init(void) {
    REG32(GICD + 0x000) = (1u << 4) | (1u << 1);    /* CTLR: affinity routing, group 1 */
    REG32(GICR + 0x014) &= ~(1u << 1);              /* WAKER: this CPU is awake */
    while (REG32(GICR + 0x014) & (1u << 2)) { }
    REG32(SGI + 0x080) |= 1u << TIMER;              /* IGROUPR0: group 1 */
    *(volatile uint8_t *)(uintptr_t)(SGI + 0x400 + TIMER) = 0x80;   /* priority */
    REG32(SGI + 0x100) = 1u << TIMER;               /* ISENABLER0 */
    WRITE(S3_0_C12_C12_5, 1);                       /* ICC_SRE_EL1 */
    ISB();
    WRITE(S3_0_C4_C6_0, 0xFF);                      /* ICC_PMR_EL1: let all through */
    WRITE(S3_0_C12_C12_7, 1);                       /* ICC_IGRPEN1_EL1 */
    ISB();
}
```

처리기는 세 가지를 차례로 합니다. `ICC_IAR1_EL1`을 읽어 번호를 받고, 장치의 요청을 없애고, `ICC_EOIR1_EL1`에 같은 번호를 써서 끝냅니다. 1020~1023은 처리할 것이 없다는 뜻이라 끝낼 필요도 없습니다.

```c
static void on_irq(void) {
    uint32_t id = (uint32_t)READ(S3_0_C12_C12_0);   /* ICC_IAR1_EL1: acknowledge */
    if (id >= 1020 && id <= 1023) return;           /* spurious: nothing to end */
    if (id == TIMER) {
        ticks++;
        timer_start();                              /* also drops the request */
    }
#if STEP != 3
    WRITE(S3_0_C12_C12_1, id);                      /* ICC_EOIR1_EL1: done */
#endif
}
```

10 ms마다 다섯 번을 기다리되 0.5초가 지나면 포기하게 했습니다. `STEP 3`은 `EOIR` 쓰기를 뺀 것이고 `STEP 4`가 완성본입니다.

```text
hello
ticks 0x0000000000000001
```

```text
hello
ticks 0x0000000000000005
```

**첫 인터럽트만 오고 그 뒤로 조용하면 `EOIR`을 빠뜨렸는지 봅니다.** GIC는 그 인터럽트가 아직 처리 중이라고 보고, 우선순위가 같거나 낮은 것을 내보내지 않습니다. 반대로 타이머를 다시 맞추지 않으면 요청이 남아 있어 처리기가 쉬지 않고 불립니다. 이 경우는 돌려 보지 않았습니다.

## 멈췄을 때 찾는 순서

| 보이는 것 | 의심할 것 |
|---|---|
| PC가 표 시작 + `0x200` 근처에서 맴돎 | `VBAR_EL1`을 안 썼거나, 처리기 안에서 다시 예외 |
| 보고 함수가 `entry 4`를 찍음 | `ESR`의 EC, 그다음 `ELR`과 `FAR` |
| 예외가 전혀 없고 `ticks`가 0 | 위 표의 네 군데. `ISTATUS`(`CNTP_CTL_EL0`의 비트 2)가 1이면 타이머는 제 일을 했음 |
| `ticks`가 1에서 멈춤 | `EOIR` |
| 보고 함수의 번호가 8 이상 | 예외가 EL0에서 옴 |

보고 함수조차 못 찍는 경우도 있습니다. 스택 포인터가 깨졌다면 표의 첫 `stp`에서 다시 예외가 나므로, 이때는 QEMU의 `-d int`나 디버거로 첫 예외를 봅니다.

## 직접 돌려 보기

파일 다섯 개를 한 디렉터리에 둡니다. `STEP 1`은 끝나지 않으므로 터미널에서 Ctrl-C로 멈춥니다. 로그가 빠르게 커지니 1초쯤이면 충분합니다.

```bash
for n in 1 2 3 4 5; do sh build.sh $n; done
sh run.sh 4
sh run.sh 1 -d int -D int1.log
head -12 int1.log
```

```bash title="build.sh"
#!/bin/sh
# usage: ./build.sh STEP
aarch64-elf-gcc -DSTEP="$1" -O1 -g -Wall -Wextra -ffreestanding -nostdlib \
    -mgeneral-regs-only -mstrict-align -Wl,--no-warn-rwx-segments \
    -T virt.ld start.S main.c -o "step$1.elf"
```

```bash title="run.sh"
#!/bin/sh
# usage: ./run.sh STEP [extra QEMU options]
n=$1; shift
exec qemu-system-aarch64 -M virt,gic-version=3 -cpu cortex-a53 -m 64M \
    -display none -serial stdio -monitor none -no-reboot -kernel "step$n.elf" "$@"
```

<details>
<summary>start.S 전체</summary>

```c title="start.S"
/* start.S: entry, vector table, register save */
    .section .text.boot, "ax"
    .global _start
_start:
    adrp x0, stack_top
    add  x0, x0, :lo12:stack_top
    mov  sp, x0
#if STEP >= 2
    adrp x0, vectors
    add  x0, x0, :lo12:vectors
    msr  vbar_el1, x0
    isb                         /* later exceptions use the new table */
#endif
    bl   main
1:  wfi
    b    1b

    .macro entry number
    .balign 0x80                /* 32 instructions per entry */
    sub  sp, sp, #176
    stp  x0, x1, [sp, #0]
    mov  x0, #\number
    b    save_and_call
    .endm

    .section .text
    .balign 0x800               /* VBAR_EL1 bits 10:0 are reserved */
vectors:
    .set n, 0
    .rept 16
    entry n
    .set n, n + 1
    .endr

save_and_call:
    stp  x2, x3, [sp, #16]
    stp  x4, x5, [sp, #32]
    stp  x6, x7, [sp, #48]
    stp  x8, x9, [sp, #64]
    stp  x10, x11, [sp, #80]
    stp  x12, x13, [sp, #96]
    stp  x14, x15, [sp, #112]
    stp  x16, x17, [sp, #128]
    stp  x18, x30, [sp, #144]
    mrs  x1, elr_el1
    mrs  x2, spsr_el1
    stp  x1, x2, [sp, #160]
    bl   on_exception           /* x0 = entry number */
    ldp  x1, x2, [sp, #160]
    msr  elr_el1, x1
    msr  spsr_el1, x2
    ldp  x2, x3, [sp, #16]
    ldp  x4, x5, [sp, #32]
    ldp  x6, x7, [sp, #48]
    ldp  x8, x9, [sp, #64]
    ldp  x10, x11, [sp, #80]
    ldp  x12, x13, [sp, #96]
    ldp  x14, x15, [sp, #112]
    ldp  x16, x17, [sp, #128]
    ldp  x18, x30, [sp, #144]
    ldp  x0, x1, [sp, #0]
    add  sp, sp, #176
    eret
```

</details>

<details>
<summary>main.c 전체</summary>

```c title="main.c"
/* main.c: STEP 1 no table, 2 a fault, 3 no EOI, 4 working timer,
   5 the fault of step 2 repaired */
#include <stdint.h>

#define REG32(a) (*(volatile uint32_t *)(uintptr_t)(a))
#define READ(r)  ({ uint64_t v_; __asm__ volatile("mrs %0, " #r : "=r"(v_)); v_; })
#define WRITE(r, v) __asm__ volatile("msr " #r ", %0" :: "r"((uint64_t)(v)))
#define ISB()    __asm__ volatile("isb")

/* QEMU "virt" addresses; another board has other ones */
#define UART0 0x09000000u
#define GICD  0x08000000u
#define GICR  0x080A0000u               /* redistributor of CPU 0 */
#define SGI   (GICR + 0x10000u)
#define TIMER 30u                       /* EL1 physical timer, a PPI */

static volatile int ticks;

static void puts_(const char *s) { while (*s) REG32(UART0) = (uint8_t)*s++; }

static void hex(const char *name, uint64_t v) {
    puts_(name);
    puts_("0x");
    for (int i = 60; i >= 0; i -= 4)
        REG32(UART0) = (uint8_t)"0123456789abcdef"[(v >> i) & 15];
    puts_("\n");
}

static void power_off(void) {           /* PSCI SYSTEM_OFF */
    register uint64_t x0 __asm__("x0") = 0x84000008u;
    __asm__ volatile("hvc #0" : "+r"(x0));
}

__attribute__((unused)) static void gic_init(void) {
    REG32(GICD + 0x000) = (1u << 4) | (1u << 1);    /* CTLR: affinity routing, group 1 */
    REG32(GICR + 0x014) &= ~(1u << 1);              /* WAKER: this CPU is awake */
    while (REG32(GICR + 0x014) & (1u << 2)) { }
    REG32(SGI + 0x080) |= 1u << TIMER;              /* IGROUPR0: group 1 */
    *(volatile uint8_t *)(uintptr_t)(SGI + 0x400 + TIMER) = 0x80;   /* priority */
    REG32(SGI + 0x100) = 1u << TIMER;               /* ISENABLER0 */
    WRITE(S3_0_C12_C12_5, 1);                       /* ICC_SRE_EL1 */
    ISB();
    WRITE(S3_0_C4_C6_0, 0xFF);                      /* ICC_PMR_EL1: let all through */
    WRITE(S3_0_C12_C12_7, 1);                       /* ICC_IGRPEN1_EL1 */
    ISB();
}

static void timer_start(void) {
    WRITE(cntp_tval_el0, READ(cntfrq_el0) / 100);   /* 10 ms from now */
    WRITE(cntp_ctl_el0, 1);
    ISB();
}

static void on_irq(void) {
    uint32_t id = (uint32_t)READ(S3_0_C12_C12_0);   /* ICC_IAR1_EL1: acknowledge */
    if (id >= 1020 && id <= 1023) return;           /* spurious: nothing to end */
    if (id == TIMER) {
        ticks++;
        timer_start();                              /* also drops the request */
    }
#if STEP != 3
    WRITE(S3_0_C12_C12_1, id);                      /* ICC_EOIR1_EL1: done */
#endif
}

void on_exception(uint64_t entry) {
    if (entry == 5) { on_irq(); return; }           /* same EL, SP_ELx, IRQ */
    puts_("\nunexpected exception\n");
    hex("entry ", entry);
    hex("ESR   ", READ(esr_el1));
    hex("ELR   ", READ(elr_el1));
    hex("FAR   ", READ(far_el1));
    power_off();
}

#if STEP == 2 || STEP == 5
static uint8_t packet[8] __attribute__((aligned(8))) = { 1, 2, 3, 4, 5, 6, 7, 8 };
__attribute__((noinline)) static uint32_t field(const volatile uint8_t *p) {
#if STEP == 2
    return *(const volatile uint32_t *)p;       /* p may be odd */
#else
    return p[0] | (uint32_t)p[1] << 8 | (uint32_t)p[2] << 16 | (uint32_t)p[3] << 24;
#endif
}
#endif

int main(void) {
    puts_("hello\n");
#if STEP == 2 || STEP == 5
    hex("field ", field(packet + 1));
#else
    gic_init();
    timer_start();
    __asm__ volatile("msr daifclr, #2");            /* open IRQ */
    uint64_t end = READ(cntpct_el0) + READ(cntfrq_el0) / 2;
    while (ticks < 5 && READ(cntpct_el0) < end) { }
    hex("ticks ", (uint64_t)ticks);
#endif
    power_off();
    return 0;
}
```

</details>

<details>
<summary>virt.ld 전체</summary>

```text title="virt.ld"
ENTRY(_start)
SECTIONS {
    . = 0x40100000;
    .text : { *(.text.boot) *(.text*) }
    .rodata : { *(.rodata*) }
    .data : { *(.data*) }
    .bss : { *(.bss*) *(COMMON) }
    . = ALIGN(16);
    . += 0x4000;
    stack_top = .;
}
```

</details>

이 코드에는 다른 CPU를 깨우는 일, 처리 중에 다른 인터럽트를 받는 일, MMU를 켜는 일이 없습니다. 시작 코드가 `.bss`를 0으로 지우지도 않습니다. QEMU의 ELF 로더가 그 자리를 0으로 채워 주기 때문에 여기서는 문제가 없지만, 플래시에서 시작하는 보드라면 직접 지워야 합니다.

## 정리

- 벡터 표를 놓고 `isb`까지 한 뒤에 인터럽트를 켭니다.
- 칸에는 주소가 아니라 명령이 들어가고, 표는 2048바이트 경계에 놓습니다.
- 예외가 나면 `ESR`로 종류를, `ELR`로 코드를, `FAR`로 주소를 찾습니다.
- MMU를 켜기 전에는 정렬이 어긋난 접근이 예외가 됩니다.
- PPI는 재분배기에서 켜고, 받은 인터럽트는 `EOIR`로 끝냅니다.

## 참고 자료

- [Linux v6.12 `entry.S`](https://github.com/torvalds/linux/blob/v6.12/arch/arm64/kernel/entry.S#L518-L539), [`esr.h`](https://github.com/torvalds/linux/blob/v6.12/arch/arm64/include/asm/esr.h#L13-L74) — 벡터 표의 순서와 EC 값
- [Linux v6.12 `arm-gic-v3.h`](https://github.com/torvalds/linux/blob/v6.12/include/linux/irqchip/arm-gic-v3.h#L118-L149) — 분배기와 재분배기의 레지스터 위치와 비트
- [QEMU 11.2.0 `virt.c`](https://gitlab.com/qemu-project/qemu/-/blob/v11.2.0/hw/arm/virt.c#L176-223) — 이 글이 쓴 주소

## 관련 항목

- [2-04: Cortex-M 예외 처리](/blog/embedded/modern-recipes/part2-04-cortex-m-exceptions) — 비교 대상인 Cortex-M의 예외 진입
- [2-08: ARM MMU](/blog/embedded/modern-recipes/part2-08-arm-mmu) — MMU를 켠 뒤의 데이터 접근 실패
- [RTOS 2-06: ARMv7-A Context Switch](/blog/embedded/rtos/practical-internals/part2-06-cortex-a-context) — 32비트 Cortex-A에서 IRQ로 task를 바꾸는 법
- [Bootloader 19: Linux Kernel Boot ABI](/blog/embedded/bootloader/chapter19-kernel-handoff) — EL1과 EL2 가운데 어디서 시작하는가
