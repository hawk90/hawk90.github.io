---
title: "Linux와 RTOS를 한 칩에 — 하이퍼바이저가 필요한 때와 아닌 때"
slug: "embedded/rtos/practical-internals/part4-14-hypervisor-partitioning"
date: 2026-12-31T16:10:00
description: "같은 메모리를 쓰는 Linux와 RTOS를 어떻게 갈라놓을지 정합니다. QEMU의 EL2에서 도는 작은 하이퍼바이저로 RTOS의 잘못된 쓰기를 stage-2 변환이 막는 것을 확인하고, 그래도 남는 캐시·인터럽트 간섭과 AMP로 충분한 경우를 가립니다."
series: "Practical RTOS Internals"
seriesOrder: 55
tags: [hypervisor, el2, stage-2, partitioning, amp]
draft: true
topics: ["embedded", "embedded/rtos"]
---

## 한 줄 요약

> **하이퍼바이저가 필요한 이유는 두 OS를 함께 띄우기 위해서가 아니라, 한쪽의 실수가 다른 쪽에 닿지 않게 하기 위해서입니다.** 서로 믿을 수 있거나 하드웨어가 이미 나눠 놓았다면 AMP로 충분합니다. 하이퍼바이저를 써도 캐시와 메모리 대역폭의 간섭은 남습니다.

## 어떤 문제를 푸는가

화면과 네트워크는 Linux가 맡고, 모터는 RTOS가 1 ms마다 제어합니다. 지금까지는 칩을 두 개 썼는데 다음 제품은 Cortex-A core 네 개짜리 칩 하나로 합치려 합니다. core 3을 RTOS에 주고 나머지를 Linux에 주면 될 것 같습니다. core마다 OS를 따로 두는 이 방식이 [4-12](/blog/embedded/rtos/practical-internals/part4-12-amp-openamp)의 AMP(Asymmetric Multi-Processing)입니다.

돌기는 합니다. 그런데 두 OS가 같은 DRAM을 봅니다. RTOS의 task 하나가 버퍼 끝을 넘겨 쓰면 Linux의 메모리가 바뀝니다. 반대로 Linux 드라이버의 버그가 모터 제어 코드를 덮을 수도 있습니다. MMU(Memory Management Unit)가 있어도 그 표는 각 OS가 스스로 만듭니다. **자기 표를 잘못 만든 커널은 자기 표가 막아 주지 못합니다.**

이 글은 그 잘못된 쓰기를 직접 만들고, OS보다 한 단계 위에서 막아 봅니다. QEMU 11.2.0의 `virt` 보드(Cortex-A53 하나)에서 `aarch64-elf-gcc` 16.2.0으로 만든 작은 프로그램을 돌렸습니다. "RTOS"는 몇 줄짜리 흉내이고 Linux는 메모리에 값 하나를 둔 것뿐입니다. 시간은 재지 않았으므로 지연에 관한 내용은 문서와 소스에서 가져왔습니다.

## OS 위의 한 단계, EL2

Armv8-A의 CPU는 권한을 EL(Exception Level)로 나눕니다. 애플리케이션이 EL0, OS 커널이 EL1, 하이퍼바이저가 EL2입니다. EL2가 있으면 주소를 두 번 바꿀 수 있습니다.

1. OS가 만든 표가 가상 주소를 **OS가 실제 주소라고 믿는 주소**로 바꿉니다. 1단계 변환(stage 1)입니다.
2. 하이퍼바이저가 만든 표가 그것을 진짜 주소로 바꿉니다. 2단계 변환(stage 2)입니다. 표에 없으면 EL2로 예외가 납니다.

OS는 두 번째 표를 볼 수도 고칠 수도 없습니다. 그래서 OS가 무슨 실수를 해도 받은 메모리를 벗어나지 못합니다.

## 막지 않으면, 막으면

RTOS의 몫은 `0x40200000`부터 2 MB, 바로 뒤 2 MB는 Linux의 것입니다. Linux의 첫 칸에는 `0x600D`를 적어 두었습니다. RTOS는 자기 UART에 `R`을 찍고, 버퍼를 채우다 한 걸음을 더 갑니다.

```c
volatile uint32_t *buffer = (volatile uint32_t *)(RTOS_RAM + 0x100000);
for (uint32_t i = 0; i <= 0x40000; i += 0x10000)
    buffer[i] = 0xBAD;          /* i == 0x40000 is one step too far */
```

먼저 2단계 변환 없이 돌렸습니다.

```text
CurrentEL  0000000000000002
R
entry      0000000000000008
ESR_EL2    000000005a000000
RTOS says: done
Linux data 0000000000000bad
```

**RTOS는 일을 잘 끝냈다고 보고했고 Linux의 데이터는 바뀌었습니다.** 아무 오류도 없습니다. 실제 제품이라면 나중에 Linux가 엉뚱한 곳에서 죽고, 로그에는 RTOS가 나오지 않습니다.

이번에는 표를 켭니다. 4 KB 페이지 형식에서 한 칸이 2 MB인 표를 쓰고, 두 칸만 채웠습니다.

```c
io[0x09000000 >> 21] = 0x09000000 | BLOCK | DEVICE;
ram[(RTOS_RAM >> 21) & 511] = RTOS_RAM | BLOCK | NORMAL;
WRITE(vtcr_el2, 1ull << 31 | 1ull << 6 | 32);   /* 4 KB, start at L1, 4 GB */
WRITE(vttbr_el2, (uintptr_t)l1);
```

`VTTBR_EL2`가 표의 위치이고 `VTCR_EL2`가 표의 모양입니다. 마지막으로 `HCR_EL2`의 비트 0(VM)을 켜면 EL1과 EL0의 모든 접근이 이 표를 거칩니다.

```text
CurrentEL  0000000000000002
R
entry      0000000000000008
ESR_EL2    0000000093800046
address    0000000040400000
ELR_EL2    000000004020003c
RTOS stopped
Linux data 000000000000600d
```

Linux의 데이터가 그대로입니다. 누가 어디에 쓰려 했는지도 나옵니다.

| 출력 | 읽는 법 |
|---|---|
| `entry 8` | EL2 벡터 표의 8번. 아래 EL에서 온 동기 예외 |
| `ESR_EL2` | 비트 31~26이 `0x24`(아래 EL의 데이터 접근 실패), 끝의 6비트 `0x06`은 2단계(level 2) 표에 칸이 없음, 비트 6은 쓰기 |
| `address` | 접근하려던 주소. `HPFAR_EL2`에서 페이지를, `FAR_EL2`에서 아래 12비트를 가져와 합침 |
| `ELR_EL2` | 그 명령의 주소. `addr2line`으로 `guest_main`의 `main.c:19`가 나옴 |

여기서 level 2는 표를 몇 번째까지 따라갔는지를 말하고, stage 2와는 다른 숫자입니다. 첫 출력의 `0x5a000000`은 비트 31~26이 `0x16`으로, RTOS가 `hvc` 명령으로 하이퍼바이저를 부른 것입니다. 이 값들의 이름은 Linux의 [`esr.h`](https://github.com/torvalds/linux/blob/v6.12/arch/arm64/include/asm/esr.h#L13-L80)에서 찾을 수 있습니다.

UART는 표에 그대로 열어 주었습니다. 이렇게 장치를 한 OS에 통째로 넘기는 것을 pass-through라고 합니다. 접근할 때마다 EL2를 거치지 않으니 빠르지만, 두 OS가 같은 장치를 함께 쓸 수는 없습니다.

### DMA는 이 표를 거치지 않습니다

2단계 변환은 **CPU의 접근**만 봅니다. DMA(Direct Memory Access) 엔진을 RTOS에 넘겼는데 그 엔진이 Linux의 주소로 쓰면 이 표로는 막을 수 없습니다. 장치 쪽에 SMMU(System MMU) 같은 별도의 변환기가 있어야 하고, 하이퍼바이저가 그것도 설정해야 합니다. Xen의 문서는 이런 보호 없이 DMA가 되는 장치를 넘기면 [플랫폼이 안전하지 않다](https://github.com/xen-project/xen/blob/RELEASE-4.20.0/docs/misc/arm/passthrough.txt#L109-L113)고 적습니다. **격리가 목적이라면 칩을 고를 때 넘길 장치가 SMMU 뒤에 있는지부터 확인합니다.**

## 나누기와 번갈아 쓰기

core를 어떻게 줄지는 따로 정합니다.

**나누기(partitioning)**는 core를 OS마다 고정합니다. core 3은 늘 RTOS의 것이라, 하이퍼바이저가 누구를 돌릴지 고르느라 RTOS를 멈추는 일이 없습니다. Jailhouse는 이것만 합니다. [스케줄링을 하지 않고](https://github.com/siemens/jailhouse/blob/v0.12/README.md) CPU와 RAM을 실제보다 많이 나눠 주지도 않습니다. Xen에도 core마다 정해진 것 하나만 돌리는 [`null` 스케줄러](https://github.com/xen-project/xen/blob/RELEASE-4.20.0/xen/common/sched/null.c#L19-L30)가 있고, 설명에 임베디드가 쓰임새로 적혀 있습니다.

**번갈아 쓰기(scheduling)**는 core 하나를 여러 OS가 시간을 나눠 씁니다. core가 모자랄 때 필요하지만 RTOS의 시간 계산이 어려워집니다. RTOS 안에서 가장 급한 task라도, 하이퍼바이저가 다른 OS를 돌리는 동안에는 기다립니다. 최악의 응답 시간에 그 시간이 통째로 더해집니다.

RTOS의 마감이 짧다면 나누기에서 시작합니다. core가 부족해서 나눌 수 없다면, 먼저 마감이 느슨한 일을 Linux 쪽으로 옮길 수 있는지 봅니다.

## 막아도 남는 간섭

메모리를 막고 core를 나눴어도 RTOS의 시간은 Linux의 영향을 받습니다.

**인터럽트.** 하이퍼바이저를 쓰면 장치의 인터럽트가 EL2로 먼저 가는 구성이 흔합니다. Linux에 들어 있는 하이퍼바이저 KVM은 게스트를 돌릴 때 `HCR_EL2`에 [`IMO`와 `FMO`를 켜서](https://github.com/torvalds/linux/blob/v6.12/arch/arm64/include/asm/kvm_arm.h#L97-L100) 그렇게 합니다. EL2가 받아 가상 인터럽트로 바꿔 넘기므로 경로가 길어집니다. 쉬는 방법도 영향을 줍니다. Xen은 게스트의 `wfi`를 기본으로 가로채며, [`vwfi=native`](https://github.com/xen-project/xen/blob/RELEASE-4.20.0/docs/misc/xen-command-line.pandoc#L2875-L2888)로 바꾸면 인터럽트 지연이 크게 준다고 설명합니다. core보다 게스트의 vCPU가 많을 때는 맞지 않는 설정입니다.

**캐시.** Cortex-A53이나 A72는 core들이 L2 캐시를 함께 씁니다. Linux가 큰 파일을 읽으면 RTOS의 코드와 데이터가 L2에서 밀려나고, 같은 제어 루프가 어떤 때는 오래 걸립니다. 2단계 변환은 어느 주소를 볼 수 있는지만 정하므로 이것을 막지 못합니다. Xen 4.20의 [cache coloring](https://github.com/xen-project/xen/blob/RELEASE-4.20.0/docs/misc/cache-coloring.rst)은 물리 주소를 골라 나눠 줘서 OS마다 캐시의 다른 자리를 쓰게 합니다.

**메모리 대역폭.** 캐시를 나눠도 DRAM으로 가는 길은 하나입니다. Linux의 GPU나 카메라가 대역폭을 쓰면 RTOS의 읽기가 기다립니다. 급한 코드와 데이터를 칩 안의 SRAM에 두면 이 길을 피할 수 있습니다.

이 간섭은 AMP에도 똑같이 있습니다. 그래서 어느 쪽을 고르든 **Linux에 부하를 준 상태에서** RTOS의 최악 시간을 잽니다. 조용할 때 잰 값은 제품의 값이 아닙니다.

## 어떻게 고르나

| 상황 | 먼저 볼 것 |
|---|---|
| 칩에 Cortex-M core가 따로 있음 | 그 core에 RTOS를 두는 AMP. 공유 메모리와 장치 접근을 칩의 방화벽으로 막을 수 있는지 확인 |
| PREEMPT_RT로 잰 최악 지연이 마감 안에 들고, RTOS 코드를 새로 짜도 됨 | [PREEMPT_RT](/blog/embedded/rtos/practical-internals/part5-07-preempt-rt-linux). OS 하나로 끝나는지 먼저 측정 |
| Cortex-A만 있고, 두 OS 모두 우리가 만들며 함께 재시작해도 됨 | core를 나눈 AMP |
| Cortex-A만 있고, Linux가 죽거나 뚫려도 RTOS는 계속 돌아야 함 | core를 나누는 하이퍼바이저와 SMMU |
| 인증받은 RTOS 이미지를 고치지 않고 옮겨야 함 | 하이퍼바이저. 인증 기관이 요구하는 근거를 줄 수 있는 제품인지 먼저 확인 |

최악 지연은 같은 커널이라도 보드와 드라이버에 따라 달라지므로, 숫자를 빌려 오지 말고 내 보드에서 잽니다.

넷째 줄에는 조건이 하나 더 있습니다. 전원과 클럭입니다. Linux가 클럭을 끄거나 칩 전체를 재시작할 수 있으면 메모리를 막아도 RTOS가 함께 멈춥니다. 클럭, 전원, 리셋, 워치독을 누가 쥐는지 목록으로 적고, 함께 쓰는 것은 한쪽이나 하이퍼바이저가 맡습니다.

하이퍼바이저 없이 나누는 다른 방법으로 TrustZone도 있습니다. 비밀을 지키는 데 맞춘 두 영역이라 목적이 다르며, [4-11](/blog/embedded/rtos/practical-internals/part4-11-trustzone-tfm)에서 다룹니다.

## 직접 돌려 보기

파일 네 개를 한 디렉터리에 둡니다. `0`은 2단계 변환이 없는 것, `1`은 있는 것이고 둘 다 스스로 끝납니다.

```bash
sh run.sh 0
sh run.sh 1
aarch64-elf-addr2line -f -e hyp1.elf 0x4020003c
```

```bash title="run.sh"
#!/bin/sh
# usage: sh run.sh 0|1     0: no stage-2 translation, 1: with it
aarch64-elf-gcc -DSTAGE2="$1" -O1 -g -Wall -Wextra -ffreestanding -nostdlib \
    -mgeneral-regs-only -mstrict-align -Wl,--no-warn-rwx-segments \
    -T hyp.ld start.S main.c -o "hyp$1.elf" &&
exec qemu-system-aarch64 -M virt,virtualization=on -cpu cortex-a53 -m 64M \
    -display none -serial stdio -monitor none -no-reboot -kernel "hyp$1.elf"
```

<details>
<summary>main.c — 하이퍼바이저와 RTOS 흉내</summary>

```c title="main.c"
/* main.c: a hypervisor of one page. STAGE2=0 leaves the guest unlimited. */
#include <stdint.h>

#define READ(r)  ({ uint64_t v_; __asm__ volatile("mrs %0, " #r : "=r"(v_)); v_; })
#define WRITE(r, v) __asm__ volatile("msr " #r ", %0" :: "r"((uint64_t)(v)))
#define UART (*(volatile uint32_t *)0x09000000)

#define RTOS_RAM  0x40200000ull     /* 2 MB for the RTOS */
#define LINUX_RAM 0x40400000ull     /* the next 2 MB belong to Linux */
#define LINUX_DATA (*(volatile uint32_t *)LINUX_RAM)

/* ---- the "RTOS": runs at EL1, linked into its own 2 MB ---- */
#define GUEST __attribute__((section(".guest"), noinline))
GUEST void guest_main(void) {
    UART = 'R';                     /* its own UART: allowed */
    UART = '\n';
    volatile uint32_t *buffer = (volatile uint32_t *)(RTOS_RAM + 0x100000);
    for (uint32_t i = 0; i <= 0x40000; i += 0x10000)
        buffer[i] = 0xBAD;          /* i == 0x40000 is one step too far */
    __asm__ volatile("hvc #0");     /* tell EL2 that the job is done */
    for (;;) { }
}

/* ---- the hypervisor: runs at EL2 ---- */
static void puts_(const char *s) { while (*s) UART = (uint32_t)*s++; }
static void line(const char *name, uint64_t v) {
    puts_(name);
    for (int i = 60; i >= 0; i -= 4) UART = "0123456789abcdef"[v >> i & 15];
    puts_("\n");
}

static uint64_t l1[4]   __attribute__((aligned(4096)));     /* 1 GB per entry */
static uint64_t io[512] __attribute__((aligned(4096)));     /* 2 MB per entry */
static uint64_t ram[512] __attribute__((aligned(4096)));

#define BLOCK  (1ull | 1ull << 10 | 3ull << 8 | 3ull << 6)  /* AF, shared, R+W */
#define NORMAL (0xFull << 2)
#define DEVICE (0x1ull << 2 | 1ull << 54)                   /* never execute */

static void stage2_on(void) {
    l1[0] = (uintptr_t)io | 3;                              /* 0 .. 1 GB */
    l1[1] = (uintptr_t)ram | 3;                             /* 1 .. 2 GB */
    io[0x09000000 >> 21] = 0x09000000 | BLOCK | DEVICE;
    ram[(RTOS_RAM >> 21) & 511] = RTOS_RAM | BLOCK | NORMAL;
    WRITE(vtcr_el2, 1ull << 31 | 1ull << 6 | 32);   /* 4 KB, start at L1, 4 GB */
    WRITE(vttbr_el2, (uintptr_t)l1);
    __asm__ volatile("dsb ish; isb; tlbi vmalls12e1; dsb ish; isb");
}

void enter_guest(void (*entry)(void), uint64_t stack);

void hyp_main(void) {
    line("CurrentEL  ", READ(CurrentEL) >> 2);
    LINUX_DATA = 0x600D;
    if (STAGE2) stage2_on();
    WRITE(hcr_el2, 1ull << 31 | STAGE2);            /* EL1 is 64-bit; VM bit */
    enter_guest(guest_main, RTOS_RAM + 0x200000);
}

void hyp_trap(uint64_t entry) {
    uint64_t esr = READ(esr_el2);
    line("entry      ", entry);
    line("ESR_EL2    ", esr);
    if (esr >> 26 == 0x24) {                        /* data abort from EL1/EL0 */
        line("address    ", (READ(hpfar_el2) >> 4 << 12) | (READ(far_el2) & 0xFFF));
        line("ELR_EL2    ", READ(elr_el2));
        puts_("RTOS stopped\n");
    } else if (esr >> 26 == 0x16) {
        puts_("RTOS says: done\n");
    }
    line("Linux data ", LINUX_DATA);
    register uint64_t x0 __asm__("x0") = 0x84000008;    /* PSCI SYSTEM_OFF */
    __asm__ volatile("smc #0" : "+r"(x0));
    for (;;) { }
}
```

</details>

<details>
<summary>start.S — EL2 진입과 벡터 표</summary>

```c title="start.S"
/* start.S: EL2 entry, EL2 vector table, way into the guest */
    .section .text.boot, "ax"
    .global _start
_start:
    ldr  x0, =hyp_stack_top
    mov  sp, x0
    ldr  x0, =vectors
    msr  vbar_el2, x0
    isb
    bl   hyp_main
1:  wfi
    b    1b

    .section .text
    .balign 0x800
vectors:                        /* every entry reports and stops */
    .set n, 0
    .rept 16
    .balign 0x80
    mov  x0, #n
    b    to_c
    .set n, n + 1
    .endr
to_c:
    ldr  x1, =hyp_stack_top     /* nothing to return to: start afresh */
    mov  sp, x1
    bl   hyp_trap
    b    .

/* enter_guest(entry, stack): eret to EL1h with interrupts masked */
    .global enter_guest
enter_guest:
    msr  sp_el1, x1
    msr  elr_el2, x0
    mov  x2, #0x3c5
    msr  spsr_el2, x2
    ldr  x2, =0x30d00800        /* SCTLR_EL1: reserved ones, MMU and caches off */
    msr  sctlr_el1, x2
    isb
    eret
```

</details>

<details>
<summary>hyp.ld — 메모리 배치</summary>

```text title="hyp.ld"
ENTRY(_start)
SECTIONS {
    . = 0x40100000;
    .text : { *(.text.boot) *(.text*) }
    .rodata : { *(.rodata*) }
    .data : { *(.data*) }
    .bss : { *(.bss*) *(COMMON) }
    . = ALIGN(16);
    . += 0x4000;
    hyp_stack_top = .;
    . = 0x40200000;             /* the RTOS partition starts here */
    .guest : { *(.guest) }
}
```

</details>

이 프로그램은 core 하나에서 게스트 하나를 한 번 돌리고 끝납니다. 인터럽트 전달, SMMU, 두 번째 core, 진짜 Linux와 RTOS는 없습니다. 또 QEMU는 캐시를 흉내 내지 않으므로, 실제 보드에서는 표를 메모리에 확실히 써 넣는 캐시 정리와 캐시 간섭 측정이 더 필요합니다.

## 정리

- AMP는 두 OS를 함께 띄우고, 하이퍼바이저는 한쪽의 실수를 가둡니다. 필요한 것이 어느 쪽인지 먼저 정합니다.
- 2단계 변환은 CPU의 접근만 막습니다. DMA에는 SMMU가 필요합니다.
- 마감이 짧은 RTOS에는 core를 고정해서 줍니다. 번갈아 쓰면 다른 OS의 시간이 응답 시간에 더해집니다.
- 캐시와 대역폭의 간섭은 남습니다. Linux에 부하를 주고 최악 시간을 잽니다.
- 클럭과 리셋을 함께 쓰면 메모리를 막아도 함께 멈춥니다.

## 근거 자료

- Linux v6.12: [`kvm_arm.h`](https://github.com/torvalds/linux/blob/v6.12/arch/arm64/include/asm/kvm_arm.h)(`HCR_EL2`와 `VTCR_EL2`의 비트), [`esr.h`](https://github.com/torvalds/linux/blob/v6.12/arch/arm64/include/asm/esr.h), [`fault.c`](https://github.com/torvalds/linux/blob/v6.12/arch/arm64/mm/fault.c#L814)(세부 코드 `0x06`)
- Xen 4.20.0: [cache coloring](https://github.com/xen-project/xen/blob/RELEASE-4.20.0/docs/misc/cache-coloring.rst), [`null` 스케줄러](https://github.com/xen-project/xen/blob/RELEASE-4.20.0/xen/common/sched/null.c), [Arm pass-through](https://github.com/xen-project/xen/blob/RELEASE-4.20.0/docs/misc/arm/passthrough.txt), [명령줄 옵션](https://github.com/xen-project/xen/blob/RELEASE-4.20.0/docs/misc/xen-command-line.pandoc)
- [Jailhouse v0.12 README](https://github.com/siemens/jailhouse/blob/v0.12/README.md): 나누기만 하는 하이퍼바이저

## 관련 항목

- [4-12: AMP와 OpenAMP](/blog/embedded/rtos/practical-internals/part4-12-amp-openamp) — 두 OS가 메시지를 주고받는 법
- [4-07: SMP RTOS](/blog/embedded/rtos/practical-internals/part4-07-smp-rtos) — OS 하나가 여러 core를 쓰는 방식
- [5-07: PREEMPT_RT Linux](/blog/embedded/rtos/practical-internals/part5-07-preempt-rt-linux) — Linux 하나로 충분한지 가늠할 때
- [Embedded Security Ch 5: TEE](/blog/embedded/embedded-security/chapter05-tee) — 믿지 않는 OS에게서 비밀을 지킬 때
- Modern Recipes 2-11: AArch64 예외와 GICv3 — 벡터 표와 `ESR`을 EL1에서 다룬 글
