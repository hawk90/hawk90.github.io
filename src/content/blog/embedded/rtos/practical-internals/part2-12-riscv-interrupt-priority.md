---
title: "RISC-V에서는 어느 인터럽트가 먼저 돌까 — CLINT, PLIC, CLIC의 우선순위"
slug: "embedded/rtos/practical-internals/part2-12-riscv-interrupt-priority"
date: 2026-12-31T14:00:00
description: "PLIC에서 UART의 우선순위를 더 높였는데도 UART handler 중간에 RTC와 타이머가 끼어듭니다. QEMU virt에서 순서를 기록하며 mie와 PLIC threshold가 각각 막는 것을 가르고, CLIC이 더하는 것을 규격에서 확인합니다."
series: "Practical RTOS Internals"
seriesOrder: 53
tags: [risc-v, interrupt, plic, clint, clic]
draft: true
topics: ["embedded", "embedded/rtos"]
---

## 한 줄 요약

> **PLIC의 우선순위는 "다음에 누구를 줄까"만 정합니다.** 돌고 있는 handler를 지켜 주지는 않습니다. 더 급한 것만 끼어들게 하려면 handler가 threshold를 직접 올려야 하고, 타이머는 그것으로도 막히지 않습니다.

## 어떤 문제를 푸는가

Cortex-M에서 쓰던 드라이버를 RISC-V로 옮겼습니다. UART에는 우선순위 5, RTC에는 2를 주었습니다. handler가 길어서 급한 인터럽트는 들어오도록 중간에 인터럽트를 다시 켰습니다. 그런데 UART handler 한가운데에서 **덜 급한 RTC handler가 돕니다.** 숫자를 뒤집어 준 것도 아닙니다. PLIC에서는 큰 수가 급한 쪽입니다.

Cortex-M에서는 인터럽트 컨트롤러(NVIC)가 지금 도는 handler의 우선순위를 알고, 그보다 급한 것만 끼워 줍니다. RISC-V에서 가장 흔한 구성은 그렇지 않습니다. 순서를 정하는 곳이 둘로 나뉘고, 끼어드는 것을 막는 일은 소프트웨어 몫입니다.

trap에 들어가고 나오는 과정과 `mepc`는 [2-07](/blog/embedded/rtos/practical-internals/part2-07-riscv-context)에서 봤습니다. 이 글은 QEMU 11.2.0의 `riscv32 virt`에서 hart(하드웨어 스레드, 여기서는 코어 하나) 한 개로 실행한 기록을 따라갑니다. 실제 칩에서는 돌리지 않았습니다.

## 순서를 정하는 곳은 둘입니다

| 어디서 | 무엇이 들어오나 | 순서 | 켜고 끄는 곳 |
|---|---|---|---|
| hart 안 | 외부(MEI), 소프트웨어(MSI), 타이머(MTI) | MEI > MSI > MTI로 고정 | `mie`의 비트, `mstatus`의 MIE |
| PLIC | UART, RTC 같은 장치들 | 장치마다 정한 우선순위 | 장치별 enable, threshold |

hart가 보는 인터럽트는 종류별로 비트 하나씩입니다. `mip`가 도착한 것을, `mie`가 허용한 것을 나타냅니다. 타이머와 소프트웨어 인터럽트는 코어 옆의 **CLINT**(Core-Local Interruptor)가 만듭니다. `mtime`이 `mtimecmp` 이상이면 타이머 비트가 켜집니다.

장치가 수십 개라도 hart에 닿는 선은 외부 인터럽트 하나입니다. 그 앞에서 하나를 고르는 것이 **PLIC**(Platform-Level Interrupt Controller)입니다. hart 안의 순서는 [Privileged ISA](https://docs.riscv.org/reference/isa/v20260120/priv/machine.html)에 정해져 있고 숫자로 바꿀 수 없습니다. 장치가 타이머보다 늘 앞섭니다.

## PLIC에서 하나를 받고 끝내기

외부 인터럽트가 걸리면 handler는 어느 장치인지부터 물어야 합니다. 주소 하나를 읽고 쓰는 것으로 끝납니다.

1. **claim**: 레지스터를 읽으면 기다리는 것 중 가장 급한 장치의 번호가 나옵니다. 우선순위가 같으면 번호가 작은 쪽이고, 없으면 0입니다.
2. 장치가 요청을 거두게 합니다. 받은 데이터를 읽거나 상태를 지웁니다.
3. **complete**: 같은 주소에 그 번호를 씁니다. 그때까지 PLIC은 같은 장치의 다음 요청을 받아 주지 않습니다.

```c
static void external(void) {
    uint32_t id = CLAIM;                /* highest priority, 0: nothing */
    if (id == 0) return;
    note(id == ID_UART ? "uart in" : "rtc in");
    if (id == ID_UART) stop_uart(); else stop_rtc();
    /* ... */
    note(id == ID_UART ? "uart out" : "rtc out");
    if (!skip_complete) CLAIM = id;
}
```

`note()`는 순서를 배열에 적기만 합니다. handler 안에서 UART로 출력하면 시험하려는 UART를 건드리기 때문입니다. 인터럽트를 막아 둔 채 셋을 모두 걸어 놓고 한꺼번에 풀었습니다.

```text
all pending     : uart in, uart out, rtc in, rtc out, timer
same priority   : uart in, uart out, rtc in, rtc out
threshold 2     : uart in, uart out
threshold 0     : rtc in, rtc out
```

- 첫 줄은 규칙 그대로입니다. 우선순위 5인 UART, 2인 RTC, 마지막이 타이머입니다.
- 우선순위를 둘 다 5로 하면 번호가 작은 UART(10번)가 RTC(11번)보다 먼저입니다.
- **threshold는 그 값 이하를 막습니다.** 2로 두면 우선순위 2인 RTC가 막히고, 0으로 내리면 기다리던 RTC가 들어옵니다. 사라진 것이 아니라 미뤄진 것입니다.

### complete를 빠뜨리면

"처음 한 번만 되고 그 뒤로 조용하다"면 complete부터 봅니다.

```text
no complete, 1st: uart in, uart out
no complete, 2nd: 
```

두 번째 요청은 hart까지 오지 않습니다. `mie`도 PLIC의 enable도 그대로 켜져 있어 설정만 봐서는 이유를 찾기 어렵습니다.

## handler 안에서 인터럽트를 다시 켜면

hart는 trap에 들어올 때 MIE를 끕니다. 그대로 두면 handler는 끊기지 않고, 아무리 급한 인터럽트도 기다립니다. 급한 것을 받으려고 MIE를 켠 코드입니다. 켜는 동안 RTC와 타이머가 도착합니다.

```c
        uint32_t epc = csr_read(mepc), status = csr_read(mstatus);
        uint32_t old = THRESHOLD;
        if (raise_threshold) THRESHOLD = PRIORITY(id);
        fire_rtc();                     /* both arrive while we work */
        fire_timer();
        csr_set(mstatus, MIE_BIT);
        for (volatile int i = 0; i < 1000; i++) {}
        csr_clear(mstatus, MIE_BIT);
        THRESHOLD = old;
        csr_write(mepc, epc);
        csr_write(mstatus, status);
```

`mepc`와 `mstatus`는 끼어든 trap이 덮어쓰므로 켜기 전에 저장합니다. threshold를 올리는 줄이 없을 때와 있을 때입니다.

```text
nested          : uart in, rtc in, rtc out, timer, uart out
nested, raised  : uart in, timer, uart out, rtc in, rtc out
```

첫 줄이 처음의 증상입니다. UART를 claim한 순간 PLIC은 그 요청을 넘겨준 것으로 칩니다. 남은 것 중 가장 급한 것이 RTC이고 threshold는 0이니, RTC를 내보냅니다. **PLIC은 지금 무엇이 돌고 있는지 고려하지 않습니다.** 규격도 PLIC에는 preemption이나 중첩이라는 개념이 없어 코어 쪽에서 다뤄야 한다고 적습니다.

threshold를 UART의 우선순위 5로 올리면 5 이하가 모두 막힙니다. RTC는 UART가 끝난 뒤에 돌고, 우선순위 6이나 7인 장치가 있었다면 여전히 끼어들 수 있습니다.

타이머는 둘째 줄에서도 끼어들었습니다. PLIC을 거치지 않으니 threshold와 상관이 없습니다. 타이머까지 막으려면 MIE를 켜기 전에 `mie`의 MTIE를 끄고, 나올 때 되돌립니다. RTOS의 tick이 바로 이 타이머일 때가 많습니다. 끼어든 tick이 task를 바꾸려 들 수 있으므로, 중첩을 직접 만들기 전에 포트가 허용하는지 확인합니다.

FreeRTOS V11.2.0의 RISC-V 포트에서 critical section은 `mstatus`의 MIE를 끕니다([`portmacro.h`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/RISC-V/portmacro.h#L114-L115)). Cortex-M 포트가 BASEPRI로 덜 급한 것만 막던 것과 다릅니다. critical section이 길면 가장 급한 장치도 그만큼 기다립니다.

## QEMU의 기본값은 순서가 다릅니다

처음에는 `-cpu` 없이 실행했는데 첫 줄이 규격과 어긋났습니다.

```text
all pending     : timer, uart in, uart out, rtc in, rtc out
```

프로그램이 아니라 QEMU 쪽 차이입니다. QEMU 11.2.0은 AIA(Advanced Interrupt Architecture) 확장이 꺼진 CPU에서 [원인 번호가 가장 작은 것](https://github.com/qemu/qemu/blob/v11.2.0/target/riscv/cpu.c#L875-L890)을 고릅니다. 타이머가 7, 외부가 11이라 타이머가 앞섭니다. `-cpu rv32,smaia=on`을 주면 규격의 순서로 고르므로 위의 결과는 모두 이 옵션으로 얻었습니다. **동시에 걸린 인터럽트의 순서에 기대는 코드는 QEMU만으로 확인했다고 볼 수 없습니다.**

## CLIC이 더하는 것

여기까지는 handler가 threshold를 읽고, 올리고, 되돌렸습니다. **CLIC**(Core-Local Interrupt Controller)은 이 일을 하드웨어로 옮기려고 만든 규격입니다. QEMU virt에는 없어 실행하지 않았고, [v0.9 초안](https://github.com/riscv/riscv-fast-interrupt/blob/v0.9/src/clic.adoc)에서 옮깁니다.

| | CLINT + PLIC | CLIC v0.9 |
|---|---|---|
| 순서를 정하는 대상 | PLIC에 물린 장치만 | 타이머와 소프트웨어 인터럽트까지 |
| 끼어들기 | 소프트웨어가 threshold로 만듦 | level이 더 높으면 하드웨어가 허용 |
| 지금 도는 handler의 급한 정도 | 어디에도 없음 | `mintstatus`에 있음 |
| 일부만 막기 | PLIC threshold | `mintthresh` |
| handler로 가는 길 | 공통 입구에서 번호를 물음 | 원하는 인터럽트는 표에서 바로 |

v0.9의 값에는 level과 priority가 함께 들어 있습니다. **level만 끼어들기를 정하고,** priority는 같은 level이 여럿 기다릴 때 순서만 정합니다. Cortex-M의 preemption priority와 subpriority를 나눈 것과 닮았습니다. handler에 들어오면 MIE가 꺼지는 것은 여전하므로, 끼어들게 하려면 `mepc`와 `mcause`를 저장하고 MIE를 켜야 합니다.

이 규격은 아직 확정되지 않았고 도중에 방향이 바뀌었습니다. 같은 저장소의 [v0.21](https://github.com/riscv/riscv-fast-interrupt/tree/v0.21)(2026년 11월)은 AIA에 맞춘 **ACLIC**이며, CSR의 이름과 우선순위의 방향까지 다릅니다. 여기서는 작은 수가 급합니다. 칩의 문서에 "CLIC"이라고 적혀 있으면 어느 판인지, 레지스터가 무엇인지를 그 칩의 매뉴얼에서 확인합니다.

## 칩을 받으면 확인할 것

| 질문 | 볼 곳 |
|---|---|
| 컨트롤러가 무엇인가 | 매뉴얼. PLIC, CLIC, 또는 제조사 고유. [ESP32-C3](/blog/embedded/riscv/esp32-c3-mastering/chapter02-riscv-core)는 고유 방식 |
| 큰 수가 급한가, 작은 수가 급한가 | PLIC은 큰 수. 다른 것은 매뉴얼 |
| 우선순위가 몇 비트인가 | 큰 값을 쓰고 다시 읽음. QEMU virt는 3비트라 0~7 |
| threshold와 같은 값은 막히나 | PLIC은 막힘. ESP32-C3는 threshold보다 낮은 것만 막힘 |
| 내 hart의 context 번호는 | PLIC 규격은 정하지 않음. 칩 문서나 device tree |

증상에서 거꾸로 찾는다면 이렇습니다.

| 증상 | 먼저 볼 것 |
|---|---|
| 한 번만 오고 안 옴 | complete를 썼는지, 같은 번호를 썼는지 |
| 덜 급한 장치가 끼어듦 | MIE를 켜기 전에 threshold를 올렸는지 |
| threshold를 올려도 tick이 끼어듦 | 정상. 막으려면 `mie`의 MTIE |
| 한 번도 안 옴 | 장치 우선순위가 0인지. PLIC에서 0은 "울리지 않음" |

## 직접 돌려 보기

RISC-V용 clang과 `ld.lld`가 필요합니다. Homebrew의 LLVM clang 23.1.8과 LLD 23.1.1로 빌드했습니다. Apple clang으로는 되지 않습니다.

```bash
F="--target=riscv32-unknown-elf -march=rv32imac_zicsr -mabi=ilp32 -mcmodel=medany"
sh -c "clang $F -O2 -ffreestanding -Wall -Wextra -c irq.c -o irq.o"
sh -c "clang $F -c start.S -o start.o"
ld.lld -Ttext=0x80000000 -e _start start.o irq.o -o irq.elf
qemu-system-riscv32 -M virt -cpu rv32,smaia=on -bios none -nographic -kernel irq.elf
```

프로그램이 끝나면 QEMU도 스스로 꺼집니다. 인터럽트 셋은 손으로 겁니다. UART는 "보낼 자리가 비었음" 인터럽트를 켜고, RTC와 타이머는 이미 지난 시각으로 맞춥니다.

<details>
<summary>start.S와 irq.c 전체</summary>

```asm title="start.S"
.section .text.start
.global _start
_start:
    la   sp, stack_top
    call main
1:  j    1b
.bss
.balign 16
    .space 4096
stack_top:
```

```c title="irq.c"
/* irq.c: who runs first on RISC-V? QEMU riscv32 virt, one hart, M-mode */
#include <stdint.h>

#define REG32(a)   (*(volatile uint32_t *)(uintptr_t)(a))
#define REG8(a)    (*(volatile uint8_t *)(uintptr_t)(a))
#define UART       0x10000000u          /* PLIC source 10 */
#define RTC        0x00101000u          /* PLIC source 11 */
#define MTIMECMP   0x02004000u
#define MTIME      0x0200BFF8u
#define PLIC       0x0C000000u          /* context 0: hart 0, M-mode */
#define PRIORITY(id) REG32(PLIC + 4u * (id))
#define ENABLE     REG32(PLIC + 0x2000u)
#define THRESHOLD  REG32(PLIC + 0x200000u)
#define CLAIM      REG32(PLIC + 0x200004u)      /* write: complete */

#define csr_read(r) ({ uint32_t v_; \
    __asm volatile("csrr %0, " #r : "=r"(v_)); v_; })
#define csr_write(r, v) __asm volatile("csrw " #r ", %0" :: "r"(v))
#define csr_set(r, v)   __asm volatile("csrs " #r ", %0" :: "r"(v))
#define csr_clear(r, v) __asm volatile("csrc " #r ", %0" :: "r"(v))

enum { MIE_BIT = 1 << 3, MTIE = 1 << 7, MEIE = 1 << 11 };
enum { ID_UART = 10, ID_RTC = 11 };

static const char *volatile events[16];
static volatile unsigned count;
static volatile int nest, raise_threshold, skip_complete;

static void note(const char *s) { if (count < 16) events[count++] = s; }

/* ---- three interrupt sources that we can fire by hand ---- */
static void fire_uart(void)  { REG8(UART + 1) = 2; }   /* transmitter empty */
static void fire_rtc(void) {
    REG32(RTC + 0x10) = 1;              /* enable, then an alarm in the past */
    REG32(RTC + 0x0C) = 0;
    REG32(RTC + 0x08) = 0;
}
static void fire_timer(void) { REG32(MTIMECMP + 4) = 0; REG32(MTIMECMP) = 0; }
static void stop_uart(void)  { REG8(UART + 1) = 0; }
static void stop_rtc(void)   { REG32(RTC + 0x1C) = 1; }
static void stop_timer(void) { REG32(MTIMECMP + 4) = 0xFFFFFFFFu; }

static void external(void) {
    uint32_t id = CLAIM;                /* highest priority, 0: nothing */
    if (id == 0) return;
    note(id == ID_UART ? "uart in" : "rtc in");
    if (id == ID_UART) stop_uart(); else stop_rtc();

    if (nest && id == ID_UART) {        /* let other interrupts in */
        uint32_t epc = csr_read(mepc), status = csr_read(mstatus);
        uint32_t old = THRESHOLD;
        if (raise_threshold) THRESHOLD = PRIORITY(id);
        fire_rtc();                     /* both arrive while we work */
        fire_timer();
        csr_set(mstatus, MIE_BIT);
        for (volatile int i = 0; i < 1000; i++) {}
        csr_clear(mstatus, MIE_BIT);
        THRESHOLD = old;
        csr_write(mepc, epc);
        csr_write(mstatus, status);
    }
    note(id == ID_UART ? "uart out" : "rtc out");
    if (!skip_complete) CLAIM = id;
}

__attribute__((interrupt("machine"), aligned(4)))
void trap(void) {
    uint32_t cause = csr_read(mcause);
    if (cause == 0x8000000Bu) external();
    else if (cause == 0x80000007u) { stop_timer(); note("timer"); }
    else { REG32(0x100000) = 0x3333; for (;;) {} }      /* fault: stop */
}

static void put(const char *s) {
    while (*s) {
        while (!(REG8(UART + 5) & 0x20)) {}
        REG8(UART) = (uint8_t)*s++;
    }
}

/* Interrupts on for a moment, then print what happened. */
static void run(const char *name) {
    csr_set(mstatus, MIE_BIT);
    for (volatile int i = 0; i < 1000; i++) {}
    csr_clear(mstatus, MIE_BIT);
    put(name);
    for (unsigned i = 0; i < count; i++) { put(i ? ", " : ""); put(events[i]); }
    put("\n");
    count = 0;
}

int main(void) {
    csr_write(mtvec, (uintptr_t)trap);  /* low two bits 0: Direct */
    stop_timer();
    PRIORITY(ID_UART) = 5;
    PRIORITY(ID_RTC) = 2;
    ENABLE = 1u << ID_UART | 1u << ID_RTC;
    THRESHOLD = 0;
    csr_write(mie, MTIE | MEIE);

    fire_timer(); fire_rtc(); fire_uart();
    run("all pending     : ");

    PRIORITY(ID_RTC) = 5;               /* a tie: the lower id wins */
    fire_rtc(); fire_uart();
    run("same priority   : ");
    PRIORITY(ID_RTC) = 2;

    THRESHOLD = 2;
    fire_rtc(); fire_uart();
    run("threshold 2     : ");
    THRESHOLD = 0;
    run("threshold 0     : ");

    nest = 1;
    fire_uart();
    run("nested          : ");
    raise_threshold = 1;
    fire_uart();
    run("nested, raised  : ");
    nest = 0;

    skip_complete = 1;
    fire_uart();
    run("no complete, 1st: ");
    fire_uart();
    run("no complete, 2nd: ");

    REG32(0x100000) = 0x5555;           /* QEMU: power off */
    for (;;) {}
}
```

</details>

## 정리

- hart 안의 순서는 외부, 소프트웨어, 타이머로 고정이고, 장치끼리의 순서는 PLIC이 정합니다.
- claim으로 번호를 받고 complete로 끝을 알립니다. complete를 빼면 그 장치는 다시 오지 않습니다.
- PLIC은 도는 handler를 지켜 주지 않습니다. MIE를 켜기 전에 threshold를 올립니다.
- threshold는 타이머를 막지 못합니다.
- CLIC은 끼어들기를 하드웨어로 옮기지만 판마다 다르므로 칩 매뉴얼이 기준입니다.

## 1차 자료

- [RISC-V Privileged ISA v20260120, Machine-Level ISA](https://docs.riscv.org/reference/isa/v20260120/priv/machine.html): `mip`와 `mie`, 동시에 걸린 인터럽트의 순서
- [RISC-V PLIC 1.0.0](https://github.com/riscv/riscv-plic-spec/blob/1.0.0/riscv-plic.adoc): 주소 배치, 우선순위, threshold, claim과 complete
- [CLIC v0.9](https://github.com/riscv/riscv-fast-interrupt/blob/v0.9/src/clic.adoc), [ACLIC v0.21](https://github.com/riscv/riscv-fast-interrupt/blob/v0.21/src/aclic.adoc)
- QEMU v11.2.0 [`virt.h`](https://github.com/qemu/qemu/blob/v11.2.0/include/hw/riscv/virt.h)(장치 번호), [`sifive_plic.c`](https://github.com/qemu/qemu/blob/v11.2.0/hw/intc/sifive_plic.c), [`cpu.c`](https://github.com/qemu/qemu/blob/v11.2.0/target/riscv/cpu.c)

## 관련 항목

- [2-05: Cortex-M Context Switch](/blog/embedded/rtos/practical-internals/part2-05-cortex-m-context) — BASEPRI로 일부만 막는 방법
- [2-07: RISC-V Context Switch](/blog/embedded/rtos/practical-internals/part2-07-riscv-context) — trap에 들어가고 나올 때 저장할 것
- [2-08: Tick과 타이머](/blog/embedded/rtos/practical-internals/part2-08-tick-timer) — `mtime`과 `mtimecmp`로 tick 만들기
