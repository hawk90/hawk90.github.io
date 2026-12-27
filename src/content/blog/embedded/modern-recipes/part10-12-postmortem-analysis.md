---
title: "임베디드 포스트모템 분석 — Core Dump와 Field Crash"
slug: "embedded/modern-recipes/part10-12-postmortem-analysis"
date: 2026-04-19T09:11:00
description: "현장에서 가끔 재부팅되는 장치의 원인을, 다음 부팅에서 읽는 HardFault 기록과 리셋 플래그로 찾습니다. 기록을 .noinit에 남겨 addr2line으로 줄까지 푸는 과정을 QEMU에서 실행하고, 기록이 없을 때 볼 곳과 제품용 기록에 더할 것을 정리합니다."
series: "Modern Embedded Recipes"
seriesOrder: 122
tags: [recipes, debugging, postmortem]
topics: ["embedded"]
---

## 한 줄 요약

> **"현장의 재부팅은 다음 부팅에서 조사합니다."** 멈추는 순간에는 기록만 남기고 리셋합니다. 다시 켜진 뒤 그 기록과 리셋 원인을 함께 읽으면 어디를 볼지 정해집니다.

## 어떤 상황에서 쓰나

고객에게 나간 장치가 며칠에 한 번 재부팅됩니다. 책상에서는 재현되지 않고, 들은 말은 "가끔 꺼졌다 켜져요"뿐입니다. 디버거를 붙일 수도 없습니다.

이 글은 이런 장치가 **스스로 남긴 기록에서 원인 줄까지** 가는 방법을 다룹니다. OS가 없는 MCU가 중심이고, 끝에 Linux 장치의 core dump를 짧게 정리합니다. 디버거를 붙인 채 HardFault를 보고 있다면 [10-04](/blog/embedded/modern-recipes/part10-04-hardfault-analysis)가 맞습니다. CFSR 비트를 읽는 법도 그 글에 있습니다.

## 먼저 볼 두 가지 — 기록과 리셋 원인

재부팅의 원인은 fault만이 아닙니다. 그래서 다시 켜졌을 때 두 가지를 함께 봅니다. 하나는 HardFault 핸들러가 남긴 기록이고, 다른 하나는 STM32F4의 `RCC->CSR`에 남는 리셋 플래그입니다.

| 기록 | 리셋 플래그 | 일어난 일 | 다음에 볼 곳 |
| --- | --- | --- | --- |
| 있음 | `SFTRSTF` | fault가 나서 핸들러가 기록하고 리셋함 | 기록의 PC를 줄로 풂 |
| 없음 | `IWDGRSTF`, `WWDGRSTF` | 코드가 멈췄거나, 핸들러 안에서 다시 fault가 남 | [직전 이벤트](#직전에-무슨-일이-있었나) |
| 없음 | `SFTRSTF` | 코드가 스스로 리셋했거나, 기록이 깨져 버려짐 | `NVIC_SystemReset()`을 부르는 곳 |
| 없음 | `PORRSTF` | 전원이 꺼졌다 켜짐. BOR를 켜지 않았다면 전압이 잠깐 떨어진 것일 수도 있음 | 전원과 커넥터, 부하가 커지는 순간의 전압 |
| 없음 | `PORRSTF` 없이 `BORRSTF` | 전압이 BOR 기준 아래로 떨어짐 | 부하가 커지는 순간의 전압 |
| 없음 | `PINRSTF`만 | 칩 밖에서 NRST를 내림 | 리셋 버튼, NRST에 연결된 회로 |
| 없음 | `LPWRRSTF` | Stop·Standby에 들어가는 대신 리셋됨 | 저전력 모드로 들어가는 코드와 option byte |

둘째 줄에는 함정이 있습니다. **기록하지 않는 HardFault도 워치독 리셋으로 보입니다.** 기본 핸들러는 무한 루프이고, 그동안 워치독의 카운터를 다시 채우지 못하기 때문입니다. 핸들러 안에서 다시 fault가 나도 마찬가지입니다. 코어는 lockup 상태로 멈추고, STM32F4에서 lockup은 리셋을 일으키지 않습니다. 핸들러가 기록하게 만들기 전에는 "워치독 리셋이 많다"를 "코드가 느리다"로 읽으면 안 됩니다.

플래그는 여러 개가 함께 설 수 있습니다.

- 전원을 켰을 때 `RCC->CSR`은 `0x0E000000`입니다. `PORRSTF`, `PINRSTF`, `BORRSTF`가 모두 1입니다. 그래서 `BORRSTF`는 `PORRSTF`가 0일 때만 전압 강하로 봅니다. 이 구분은 BOR(Brownout Reset)를 option byte로 켠 보드에서만 됩니다. STM32F405/407에서는 기본으로 꺼져 있습니다.
- 칩 안에서 난 리셋도 NRST 핀을 잠시 0으로 만듭니다. `PINRSTF`는 다른 플래그가 없을 때만 외부 리셋으로 봅니다.
- 플래그는 `RMVF`를 쓸 때까지 남습니다. 부팅할 때마다 읽고 바로 지워야 지난번 것과 섞이지 않습니다.

읽고 지우는 코드는 [4-12](/blog/embedded/modern-recipes/part4-12-watchdog#reset-원인-확인)에 있습니다. 부트로더가 먼저 지웠다면 애플리케이션에서는 모두 0으로 보입니다.

## 핵심 개념 — 리셋을 넘기는 자리

기록을 보통의 전역 변수에 두면 사라집니다. 리셋 뒤의 시작 코드가 `.data`는 Flash의 초깃값으로 덮고 `.bss`는 0으로 채우기 때문입니다. 그래서 링커 스크립트에 시작 코드가 건드리지 않는 섹션을 따로 만듭니다. 이름은 흔히 `.noinit`입니다.

![RAM의 스택, .noinit, .bss, .data를 세 시점으로 비교. HardFault 핸들러가 .noinit에 기록하고 리셋을 요청하면, 시작 코드는 .data를 복사하고 .bss를 0으로 채우지만 .noinit는 그대로 둠. 이어서 main()이 기록을 읽음](/images/blog/modern-recipes/diagrams/part10-12-record-across-reset.svg)

```text
.noinit (NOLOAD) : { . = ALIGN(4); *(.noinit*) } > RAM
```

`NOLOAD`는 이 섹션을 Flash 이미지에 넣지 말라는 뜻입니다. 지워지지 않는 진짜 이유는 시작 코드가 0으로 채우는 범위 밖에 두었기 때문입니다. 둘의 차이는 [3-05](/blog/embedded/modern-recipes/part3-05-linker-script-advanced#4-지우지-않을-변수)에서 실험으로 볼 수 있습니다.

## MCU mini-dump — QEMU에서 끝까지

일부러 잘못된 주소를 읽는 프로그램으로 전체 과정을 돌려 봅니다. QEMU 11.1.3의 `mps2-an386`(Cortex-M4)에서 실행했습니다. `pr()`은 디버그 통로로 글자를 찍는 작은 출력 함수입니다.

```c title="dump.c"
#include <stdint.h>
void pr(const char *, ...);

#define DUMP_MAGIC 0xC0FFEE00u
typedef struct {
    uint32_t magic;
    uint32_t pc, lr, psr;
    uint32_t cfsr, hfsr, bfar, mmfar;
    uint32_t r0_r3[4], r12;
    uint32_t boots;
} mini_dump_t;
__attribute__((section(".noinit"))) mini_dump_t g_dump;   /* not zeroed by startup */

__attribute__((naked)) void HardFault_Handler(void) {
    __asm volatile("tst lr, #4\n ite eq\n mrseq r0, msp\n mrsne r0, psp\n b hardfault_save_dump\n");
}
void hardfault_save_dump(uint32_t *sp) {
    mini_dump_t *d = &g_dump;
    for (int i = 0; i < 4; i++) d->r0_r3[i] = sp[i];
    d->r12 = sp[4]; d->lr = sp[5]; d->pc = sp[6]; d->psr = sp[7];
    d->cfsr  = *(volatile uint32_t *)0xE000ED28;
    d->hfsr  = *(volatile uint32_t *)0xE000ED2C;
    d->bfar  = *(volatile uint32_t *)0xE000ED38;
    d->mmfar = *(volatile uint32_t *)0xE000ED34;
    d->magic = DUMP_MAGIC;
    __asm volatile("dsb");
    *(volatile uint32_t *)0xE000ED0C = 0x05FA0004;   /* AIRCR: VECTKEY | SYSRESETREQ */
    for (;;) { }
}

struct pkt { uint8_t len; uint8_t *payload; };
__attribute__((noinline)) uint32_t read_payload(const struct pkt *p) {
    return *(volatile uint32_t *)p->payload;          /* payload points at an unmapped address */
}

int main(void) {
    if (g_dump.magic == DUMP_MAGIC) {
        pr("Previous crash: PC=0x%08x LR=0x%08x CFSR=0x%08x BFAR=0x%08x\n",
           g_dump.pc, g_dump.lr, g_dump.cfsr, g_dump.bfar);
        g_dump.magic = 0;
        return 0;
    }
    pr("first boot: running\n");
    struct pkt p = { 4, (uint8_t *)0x60000000u };
    pr("%u\n", read_payload(&p));
    return 0;
}
```

`HardFault_Handler`의 어셈블리는 fault 직전의 레지스터가 저장된 스택이 MSP인지 PSP인지 골라 C 함수에 넘깁니다. `sp[6]`이 PC, `sp[5]`가 LR입니다. 나머지는 fault 상태 레지스터이며, 모두 담은 뒤에 `magic`을 씁니다. 마지막 줄은 칩에 리셋을 요청합니다. CMSIS의 `NVIC_SystemReset()`이 하는 일과 같습니다.

함께 빌드하는 `startup.c`, `sh.c`, 링커 스크립트는 [10-03의 실험 파일](/blog/embedded/modern-recipes/part10-03-gdb-remote-debug#실험에-쓸-파일)로 만들 수 있습니다. 이 머신은 코드가 0번지부터이므로 `FLASH`의 시작을 `0x00000000`으로 바꿔 `an386.ld`로 저장합니다. 파일이 조금만 달라도 코드의 주소는 아래 출력과 달라집니다.

```bash
arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -O1 -g -ffreestanding -nostdlib -Wall \
  -T an386.ld startup.c sh.c dump.c -lgcc -o dump.elf
qemu-system-arm -M mps2-an386 -nographic -monitor none -serial none \
  -semihosting-config enable=on,target=native -kernel dump.elf
```

```text
first boot: running
Previous crash: PC=0x000002ee LR=0x0000031d CFSR=0x00008200 BFAR=0x60000000
```

첫 부팅에서 0x60000000을 읽다가 HardFault가 났습니다. 두 번째 부팅의 `main()`은 `magic`을 보고 지난 기록을 찍었습니다.

QEMU는 리셋할 때 RAM을 지우지 않습니다. 실제 보드에서는 `NVIC_SystemReset()` 뒤에 `.noinit`의 값이 남는지 먼저 시험합니다. 부트로더가 있다면 부트로더도 같은 RAM을 쓰지 않아야 합니다.

## 기록을 코드 줄로 바꿉니다

기록의 PC와 LR을 **그 펌웨어를 만든 ELF**와 함께 `addr2line`에 넣습니다.

```text
$ arm-none-eabi-addr2line -s -f -e dump.elf 0x2ee 0x31d
read_payload
dump.c:34
main
dump.c:45
```

죽은 함수는 `read_payload()`이고, 부른 곳은 `main()`의 45행입니다. CFSR 0x8200은 BFAR에 정확한 주소가 있다는 뜻이므로, 이 함수가 0x60000000을 읽으려 했다는 것까지 알 수 있습니다.

줄 번호는 조금 어긋나 있습니다. 34행은 함수를 닫는 괄호이고, 주소를 읽는 문장은 33행입니다. 최적화한 빌드에서는 컴파일러가 명령을 옮기거나 합쳐서 한두 줄 차이가 날 수 있습니다. **함수 이름을 먼저 믿고 줄 번호는 그 근처로 봅니다.** 정확한 명령은 `arm-none-eabi-objdump -dl dump.elf`에서 0x2ee를 찾아 확인합니다.

여기까지가 "어디서 죽었나"이고, 원인은 그 포인터를 만든 쪽에 있습니다. LR을 따라 45행으로 가면 바로 위에서 `payload`에 0x60000000을 넣고 있습니다. 죽은 함수가 `memcpy()`처럼 여러 곳에서 불리는 것이라면 PC보다 LR이 더 많은 것을 알려 줍니다. 다만 죽은 함수가 그 전에 다른 함수를 불렀다면 LR은 부른 쪽이 아니라 죽은 함수의 안쪽을 가리킬 수 있습니다. PC와 LR을 푼 함수 이름이 같으면 이 경우를 의심합니다.

ELF가 다르면 `addr2line`은 오류 대신 **엉뚱한 줄을 그럴듯하게** 알려 줍니다. 그래서 기록에는 어느 빌드인지도 남겨야 합니다.

## 제품에 넣을 기록

위의 기록은 책상에서 쓰기에는 충분하지만, 현장에 내보내려면 두 가지가 부족합니다. 어느 ELF로 풀지 알 수 없고, `magic`만으로는 내용이 온전한지 알 수 없습니다. 전원을 막 켠 RAM에는 무엇이든 들어 있을 수 있습니다.

```c title="crash_record.h"
#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#define CRASH_MAGIC 0xC0FFEE01u       /* change it when the layout changes */

typedef struct {
    uint32_t magic;                   /* written last */
    uint32_t build_id;                /* which ELF to decode with */
    uint32_t sp;                      /* where the frame was, or should have been */
    uint32_t pc, lr, psr;             /* all 0: the frame could not be read */
    uint32_t cfsr, hfsr, bfar, mmfar;
    uint32_t crc;                     /* covers build_id .. mmfar */
} crash_record_t;

static inline uint32_t crash_crc(const crash_record_t *r)
{
    const uint8_t *p = (const uint8_t *)&r->build_id;
    size_t n = offsetof(crash_record_t, crc) - offsetof(crash_record_t, build_id);
    uint32_t c = 0xFFFFFFFFu;
    while (n--) {
        c ^= *p++;
        for (int k = 0; k < 8; k++) c = (c >> 1) ^ (0xEDB88320u & (0u - (c & 1u)));
    }
    return ~c;
}

/* Call after filling the fields; r->magic must be 0 while filling. */
static inline void crash_commit(crash_record_t *r)
{
    r->crc = crash_crc(r);
    __asm volatile("" ::: "memory");  /* keep the compiler from moving magic up */
    r->magic = CRASH_MAGIC;
}

static inline bool crash_valid(const crash_record_t *r)
{
    return r->magic == CRASH_MAGIC && r->crc == crash_crc(r);
}
```

`magic`을 마지막에 쓰는 순서가 중요합니다. 기록하는 도중에 워치독이 리셋하면 `magic`이 비어 있어 반쪽 기록을 걸러 냅니다. 내용이 바뀐 기록은 CRC(Cyclic Redundancy Check)가 걸러 냅니다. PC에서 이 구조체의 352비트를 하나씩, 그리고 두 개씩 뒤집어 보니 모두 거부했습니다. 앞의 QEMU 출력은 이 구조체가 아니라 `dump.c`의 것입니다.

저장 함수에서 가장 조심할 것은 **스택이 넘쳐서 난 HardFault**입니다. 이때 `sp[6]`을 그대로 읽으면 다시 fault가 나거나, 엉뚱한 값이 올바른 CRC와 함께 저장됩니다. 그래서 [10-04](/blog/embedded/modern-recipes/part10-04-hardfault-analysis#제품에-넣을-핸들러)의 `fault_core_frame()`으로 읽어도 되는지 먼저 확인합니다. 읽을 수 없으면 `pc`, `lr`, `psr`을 0으로 두고 SP와 CFSR만 남깁니다.

```c title="crash.c"
#include "stm32f4xx.h"
#include "crash_record.h"
#include "fault_frame.h"              /* fault_core_frame() from 10-04 */

__attribute__((section(".noinit"))) crash_record_t g_crash;
extern unsigned char __ram_start__, __ram_end__;      /* linker script */

/* frame is NULL when the stacked registers cannot be trusted */
void crash_save(const uint32_t *frame, uint32_t sp)
{
    crash_record_t *r = &g_crash;
    r->magic = 0;
    __asm volatile("" ::: "memory");
    r->build_id = BUILD_ID;
    r->sp = sp;
    r->pc  = frame ? frame[6] : 0;
    r->lr  = frame ? frame[5] : 0;
    r->psr = frame ? frame[7] : 0;
    r->cfsr = SCB->CFSR;  r->hfsr = SCB->HFSR;
    r->bfar = SCB->BFAR;  r->mmfar = SCB->MMFAR;
    crash_commit(r);
    NVIC_SystemReset();
}

/* Replaces hardfault_report() of 10-04; HardFault_Handler() stays the same. */
void hardfault_report(uint32_t *raw, uint32_t exc_return)
{
    const uint32_t *frame = fault_core_frame((uintptr_t)raw, exc_return, SCB->CFSR,
        (uintptr_t)&__ram_start__, (uintptr_t)&__ram_end__);
    crash_save(frame, (uint32_t)(uintptr_t)raw);
}

/* Call once, early in main(). Returns the raw reset flags. */
uint32_t crash_boot(bool *has_record)
{
    uint32_t csr = RCC->CSR;
    RCC->CSR |= RCC_CSR_RMVF;         /* do not mix with the next reset */
    *has_record = crash_valid(&g_crash);
    return csr;
}
```

다음 부팅에서는 `crash_boot()`가 앞의 표에 필요한 두 가지를 함께 돌려줍니다. 플래그는 여기서 지워지므로 4-12의 `get_reset_cause()`를 따로 부르지 않고, 돌려받은 값으로 판단합니다. 기록은 보낸 다음 `g_crash.magic = 0`으로 지웁니다. 이 코드는 빌드하고 PC에서 저장과 검사 부분만 시험했습니다. 보드나 QEMU에서는 실행하지 않았습니다.

`BUILD_ID`는 빌드할 때 넣고, ELF도 같은 이름으로 보관합니다.

```bash
ID=$(git rev-parse --short=8 HEAD)
arm-none-eabi-gcc ... -DBUILD_ID=0x$ID -o fw.elf
cp fw.elf archive/$ID.elf
```

커밋하지 않은 수정이 섞이면 같은 ID의 다른 펌웨어가 생깁니다. 내보내는 빌드는 깨끗한 커밋에서만 만듭니다.

### 직전에 무슨 일이 있었나

기록이 없는 워치독 리셋에서는 PC도 없습니다. 이때 쓸 수 있는 것이 이벤트 기록입니다. 평소에 상태가 바뀔 때마다 짧은 번호를 고리 모양 버퍼에 적어 둡니다. 이 버퍼도 `.noinit`에 두면 **핸들러가 실행되지 않은 리셋 뒤에도** 마지막 이벤트를 볼 수 있습니다.

```c title="trail.c"
#include <stdbool.h>
#include "stm32f4xx.h"

#define TRAIL_N     64u               /* power of two */
#define TRAIL_MAGIC 0x7EA11064u

typedef struct { uint32_t ms; uint16_t code, arg; } event_t;
typedef struct { uint32_t magic, head; event_t e[TRAIL_N]; } trail_t;

__attribute__((section(".noinit"))) static trail_t g_trail;
static trail_t g_prev;                /* copy of the previous boot */
extern volatile uint32_t g_ms;        /* SysTick counter */

void trail_add(uint16_t code, uint16_t arg)
{
    uint32_t pm = __get_PRIMASK();
    __disable_irq();                  /* main and ISRs share head */
    g_trail.e[g_trail.head++ % TRAIL_N] = (event_t){ g_ms, code, arg };
    __set_PRIMASK(pm);
}

/* Call once, before the first trail_add(), with the value from crash_boot().
   Returns the number of old events. */
uint32_t trail_boot(uint32_t csr)
{
    uint32_t n = 0;
    bool power_lost = csr & (RCC_CSR_PORRSTF | RCC_CSR_BORRSTF);
    if (!power_lost && g_trail.magic == TRAIL_MAGIC) {
        g_prev = g_trail;
        n = g_prev.head < TRAIL_N ? g_prev.head : TRAIL_N;
    }
    g_trail.head = 0;
    g_trail.magic = TRAIL_MAGIC;
    return n;
}

/* i = 0 is the newest event of the previous boot. */
const event_t *trail_prev(uint32_t i)
{
    return &g_prev.e[(g_prev.head - 1u - i) % TRAIL_N];
}
```

부팅하면 `trail_boot()`가 지난 이벤트를 `g_prev`로 옮기고 버퍼를 비웁니다. 옮기지 않고 새 이벤트를 쓰면 두 부팅의 기록이 섞입니다. 마지막 이벤트가 "Flash 쓰기 시작"이고 끝났다는 이벤트가 없다면, 멈춘 곳은 그 사이입니다.

이 버퍼에는 CRC가 없습니다. 이벤트마다 계산하면 느려지기 때문입니다. 대신 전원 플래그가 서 있으면 RAM을 믿지 않고 버립니다. 가장 최근의 한 칸은 쓰는 도중에 리셋되어 반만 적혔을 수도 있으므로, 앞뒤 이벤트와 맞는지 봅니다.

이벤트 하나는 8바이트이고 64개면 512바이트입니다. 지난 부팅의 복사본 `g_prev`까지 두므로 RAM은 약 1 KB를 씁니다. 문자열을 그대로 적는 로그보다 작고 빠릅니다. 로그 방식별 비용은 [10-11](/blog/embedded/modern-recipes/part10-11-logging-system)에서 셌습니다. 데이터 캐시가 있는 Cortex-M7에서는 리셋 전에 캐시의 내용을 RAM으로 내보내거나(clean), 이 영역을 캐시하지 않게 설정합니다.

### 전원이 꺼져도 남기려면

`.noinit`는 전원이 꺼지면 사라집니다. 전원까지 넘겨야 하면 STM32F405/407의 4 KB backup SRAM을 씁니다. 쓰기 전에 `PWREN`, `DBP`, `BKPSRAMEN`을 차례로 켜고, 배터리로 유지하려면 backup 레귤레이터도 켭니다. 이 준비는 fault가 난 뒤가 아니라 **정상 부팅에서 미리** 합니다. 핸들러 안에서 할 일은 적을수록 좋습니다.

## 여러 대의 기록을 묶습니다

기록이 수십 개 쌓이면 PC 값으로 세지 않습니다. 같은 버그라도 펌웨어 버전이 바뀌면 PC가 달라집니다. 각 기록을 자기 `build_id`의 ELF로 푼 다음 **함수 이름과 CFSR**로 묶습니다.

줄 번호까지 넣어 묶으면 너무 잘게 나뉠 수 있습니다. 위 프로그램의 `read_payload()`도 명령은 세 개뿐인데 0x2ec는 33행, 0x2ee는 34행입니다. 줄 번호는 묶은 다음 한 건을 자세히 볼 때 씁니다. PC가 공용 함수에 몰려 있으면 LR의 함수로 한 번 더 나눕니다. PC와 LR의 함수가 같은 기록은 부른 쪽을 알 수 없으므로 따로 둡니다. `pc`가 0인 기록은 스택이 깨진 것이니 `sp`로 묶습니다.

묶은 뒤에는 개수만 보지 말고 그 버전을 쓰는 장치의 수로 나눕니다. 많이 팔린 버전은 버그가 적어도 기록이 많습니다.

## Linux 장치라면

Linux에서는 커널이 이 일을 대신합니다. 프로세스가 죽으면 그 순간의 메모리와 레지스터를 core 파일로 남깁니다.

```bash
ulimit -c unlimited
echo "/var/crash/core.%e.%p.%t" | sudo tee /proc/sys/kernel/core_pattern
```

`core_pattern`이 파일 경로이면 `ulimit -c`의 크기 제한을 따릅니다. `|`로 시작하면 적힌 프로그램이 core를 받습니다. Debian 13에서 `systemd-coredump`를 설치하면 이 방식으로 바뀌고, `coredumpctl list`로 목록을 봅니다.

장치에 넣는 실행 파일은 보통 크기를 줄이려고 심볼을 뺍니다. 분석할 때는 심볼이 필요하므로, 빼기 전에 따로 떼어 보관합니다.

```bash
gcc -g -O2 -o my_program main.c
objcopy --only-keep-debug my_program my_program.debug
strip my_program
gdb -s my_program.debug my_program core
```

GDB에서는 `bt`로 죽은 곳의 호출 스택을, `info locals`로 그때의 변수를 봅니다. MCU 기록보다 훨씬 많은 것이 남지만 순서는 같습니다. 죽은 곳을 찾고, 잘못된 값을 만든 쪽으로 올라갑니다. 실제 core를 만들고 여는 과정은 [Postmortem 1장](/blog/tools/debugging/postmortem/chapter01-core-generation)과 [3장](/blog/tools/debugging/postmortem/chapter03-gdb-core-analysis)에, 심볼 관리 자동화는 [4장](/blog/tools/debugging/postmortem/chapter04-debuginfod-minidump-automation)에 있습니다.

## 자주 보는 함정

### 스택이 넘치면 기록할 자리도 위험합니다

그림에서 스택은 `.noinit` 바로 위에 있고 아래로 자랍니다. 스택이 넘쳐 HardFault가 났다면 핸들러도 그 넘친 스택 위에서 실행됩니다. 핸들러가 쓰는 스택이 기록과 겹칠 수 있습니다. 10-04의 제품용 핸들러가 전용 스택으로 옮긴 뒤 시작하는 이유입니다. 책상용 `dump.c`에는 이 보호가 없습니다. 넘치는 순간을 잡으려면 [10-08](/blog/embedded/modern-recipes/part10-08-memory-corruption)의 MPU guard를 씁니다.

### 보내기 전에 지우면 기록을 잃습니다

`magic`을 먼저 지우고 보내면 전송이 실패했을 때 기록이 사라집니다. 서버가 받았다는 답을 확인한 다음 지웁니다. 위 QEMU 예제는 화면에 찍는 것이 전부라 바로 지웠습니다.

### 부팅하자마자 다시 죽습니다

네트워크를 켜기 전에 죽는 버그라면 기록을 보내지 못한 채 재부팅만 되풀이합니다. 연속으로 실패한 횟수도 `.noinit`에 두고, 몇 번을 넘으면 문제의 기능을 켜지 않은 채 기록부터 보냅니다.

### 개발 중에는 리셋하지 않고 멈춥니다

디버거가 붙어 있을 때는 리셋보다 멈추는 편이 낫습니다. 핸들러에서 `CoreDebug->DHCSR`의 `C_DEBUGEN` 비트가 1이면 `__BKPT(0)`으로 멈춥니다.

### 기록에 사용자 데이터가 섞입니다

RAM을 통째로 보내면 비밀번호나 개인 정보가 함께 나갑니다. 보낼 항목을 정해 두고 그것만 담습니다.

## 정리

- 다시 켜지면 HardFault 기록과 리셋 플래그를 함께 읽습니다. 기록이 없다는 것도 단서입니다.
- 기록은 시작 코드가 건드리지 않는 `.noinit`에 두고 `magic`을 마지막에 씁니다. 빌드 ID와 CRC도 넣습니다.
- PC는 그 빌드의 ELF로 풉니다. PC는 죽은 곳이고, 원인은 값을 만든 쪽에 있습니다.
- 워치독 리셋은 PC를 남기지 않습니다. 이벤트 기록을 미리 넣어 두어야 멈춘 구간을 알 수 있습니다.

다음 편부터는 Part 11로 넘어가 [FPGA 기초](/blog/embedded/modern-recipes/part11-01-fpga-basics)를 다룹니다.

## 참고 자료

- [RM0090](https://www.st.com/resource/en/reference_manual/rm0090-stm32f405415-stm32f407417-stm32f427437-and-stm32f429439-advanced-armbased-32bit-mcus-stmicroelectronics.pdf) Rev 23 — 5.2.2절(BOR), 7.1절(리셋의 종류와 NRST), 7.3.21절(`RCC_CSR`), 5.1.2절(backup SRAM)
- [Armv7-M Architecture Reference Manual](https://developer.arm.com/documentation/ddi0403/latest/) DDI 0403E.b — B1.5.6(스택에 저장되는 값), B3.2.6(`SYSRESETREQ`)

## 관련 항목

- [10-04: 하드폴트 분석](/blog/embedded/modern-recipes/part10-04-hardfault-analysis) — CFSR 비트의 뜻과 PC를 믿을 수 있는 경우
- [4-12: 워치독 구현](/blog/embedded/modern-recipes/part4-12-watchdog) — 멈춘 코드를 리셋하는 쪽
- [10-11: 로깅 시스템 설계](/blog/embedded/modern-recipes/part10-11-logging-system) — 이벤트를 더 많이 남겨야 할 때
