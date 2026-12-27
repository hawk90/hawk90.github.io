---
title: "타이밍·Race 진단 — Heisenbug 잡는 법"
slug: "embedded/modern-recipes/part10-09-timing-race-diag"
date: 2026-04-19T09:08:00
description: "printf를 넣으면 사라지는 버그를 다룹니다. 컴파일러 탓인지 타이밍 탓인지 가르고, 모든 명령 사이에 인터럽트를 넣는 스크립트로 틈을 찾고, 보드에서 증거를 남기고, 고친 뒤 얼마나 돌려야 믿을 수 있는지 계산합니다."
series: "Modern Embedded Recipes"
seriesOrder: 119
tags: [recipes, debugging, race, timing]
topics: ["embedded"]
---

## 한 줄 요약

> **"`printf`를 넣어 사라진 버그는 고쳐진 것이 아니라 드물어진 것입니다."** 우연히 다시 나타나기를 기다리지 않고, 인터럽트를 모든 자리에 넣어 보고, 틀린 순간의 기록을 남깁니다.

## 어떤 상황에서 쓰나

유량계가 물 1 L마다 펄스를 하나 냅니다. 초당 1 L가 흐르므로 펄스는 1초에 하나입니다. ISR이 `pulses`를 올리고, `main()`은 루프를 돌 때마다 그 값을 가져가며 0으로 만들어 총량에 더합니다. 하루를 돌리면 86,400 L가 나와야 하는데 100 L쯤 적습니다. 원인을 보려고 루프에 `printf`를 한 줄 넣었더니 사흘째 1 L도 틀리지 않습니다.

관찰하면 모습이 바뀌는 버그를 Heisenbug라고 부릅니다. 이렇게 실행 순서에 따라 결과가 달라지는 것이 race condition입니다. 두 쪽이 만나는 순간이 드물어 디버거를 붙이고 기다려서는 잡기 어렵습니다. 이 글은 네 단계로 잡습니다.

- 컴파일러 탓인지 타이밍 탓인지 가릅니다(1절, 2절).
- PC에서 인터럽트를 모든 자리에 넣어 틀리는 자리를 찾습니다(3절).
- 보드에서 실제로 그 일이 있었는지 기록을 남깁니다(4절).
- 고친 다음, 얼마나 돌려야 믿을 수 있는지 정합니다(5절, 6절).

## 1. 컴파일러 탓인지 먼저 봅니다

`printf`로 사라지는 원인에는 타이밍과 관계없는 것이 하나 있습니다. ISR이 바꾸는 변수에 `volatile`이 빠진 경우입니다.

```c
#include <stdint.h>

uint16_t head_plain, tail_plain;
volatile uint16_t head_vol, tail_vol;
void wait_plain(void) { while (head_plain == tail_plain) { } }
void wait_vol(void)   { while (head_vol == tail_vol) { } }
```

`arm-none-eabi-gcc` 16.2.0의 `-O2` 결과입니다.

```text
00000000 <wait_plain>:
   0:	ldr	r3, [pc, #8]	@ (c <wait_plain+0xc>)
   2:	ldrh	r2, [r3, #0]
   4:	ldrh	r3, [r3, #2]
   6:	cmp	r2, r3
   8:	beq.n	6 <wait_plain+0x6>
   a:	bx	lr
   c:	.word	0x00000000

00000010 <wait_vol>:
  10:	ldr	r3, [pc, #8]	@ (1c <wait_vol+0xc>)
  12:	ldrh	r1, [r3, #4]
  14:	ldrh	r2, [r3, #6]
  16:	cmp	r1, r2
  18:	beq.n	12 <wait_vol+0x2>
  1a:	bx	lr
  1c:	.word	0x00000000
```

`wait_plain`은 한 번만 읽고 `cmp`로 되돌아갑니다. ISR이 값을 바꿔도 끝나지 않습니다. `wait_vol`은 매번 `ldrh`로 돌아갑니다. 루프 안에 `printf`가 있으면 컴파일러는 그 함수가 전역 변수를 바꿀 수도 있다고 보고 다시 읽습니다. 그래서 `printf`가 버그를 고친 것처럼 보입니다.

둘은 증상으로 갈립니다. **멈춰서 영영 나오지 않으면** 이쪽입니다. 최적화를 끈 빌드에서 사라지는 것도 단서지만, `-O0`은 타이밍도 바꾸므로 증거로는 부족합니다. 의심하는 함수를 `arm-none-eabi-objdump -d`로 풀어 루프 안에 읽는 명령이 있는지 봅니다. **돌기는 하는데 값이 가끔 틀리면** 다음으로 갑니다. 유량계가 그렇습니다.

## 2. printf는 틈을 만나는 횟수를 줄입니다

`main()`은 `pulses`를 읽은 다음 0을 씁니다. 그 사이에 펄스가 오면 ISR이 올린 1을 0으로 덮습니다.

![printf가 없으면 읽기와 쓰기 사이의 틈이 촘촘해 펄스 여섯 개 중 하나가 틈에 맞는다. printf가 있으면 틈이 네 번뿐이라 같은 시각에 온 펄스 여섯 개가 모두 틈을 비켜 간다](/images/blog/modern-recipes/diagrams/part10-09-window-count.svg)

펄스는 두 줄에서 똑같은 시각에 옵니다. 달라진 것은 틈의 개수입니다. 어림셈을 해 보면 얼마나 줄어드는지 보입니다. 펄스가 초당 하나 오고, 틈이 168 MHz에서 2클록(12 ns)이며, 둘의 시각이 서로 관계없다고 놓았습니다.

| 가져가는 횟수 | 잃는 간격 |
|---|---|
| 초당 100,000번(`printf` 없음) | 14분에 하나 |
| 초당 300번(3.3 ms짜리 `printf`) | 3.2일에 하나 |
| 초당 10번(100 ms마다) | 96일에 하나 |

초당 잃는 수는 펄스 1개 × 12 ns × 횟수이고, 간격은 그 역수입니다. 첫 줄이면 하루에 104 L를 잃어 처음에 본 모자란 양과 비슷합니다. `printf`는 버그를 333배 드물게 만들었을 뿐이고, 사흘 동안 맞은 것은 고쳐졌다는 증거가 아닙니다. 2클록은 다음 절의 명령을 보고 어림한 값이고, 실제 폭은 칩의 플래시 대기와 인터럽트가 받아들여지는 시점에 따라 다릅니다.

펄스와 루프가 같은 타이머에서 나온다면 이 계산은 맞지 않습니다. 시각이 늘 같은 관계라서 한 번도 안 틀리거나 매번 틀릴 수 있습니다. 그런 버그는 클록이나 최적화 옵션을 바꾼 날 갑자기 나타납니다.

## 3. 인터럽트를 모든 자리에 넣어 봅니다

만나기를 기다리는 대신 만나게 합니다. 함수가 명령 다섯 개라면 인터럽트가 들어올 자리도 다섯입니다. 전부 해 보면 됩니다.

확인할 코드만 파일 하나로 떼어 냅니다. 유량계의 코드와, 빈 버퍼를 차지하는 코드입니다. 뒤의 것은 `if`로 확인하고 다음 줄에서 차지하는 흔한 모양입니다. 이름이 `_plain`으로 끝나는 것이 고치기 전이고, 나머지는 5절에서 고를 고친 코드입니다.

```c title="race.c"
/* race.c: the shared data, the interrupt, and every way main() touches it */
#include <stdint.h>

volatile uint32_t pulses;                    /* flow meter pulses not yet counted */
volatile uint32_t buf_free = 1;              /* 1: nobody owns the buffer */

void pulse_isr(void) { pulses++; }

uint32_t take_plain(void)
{
    uint32_t n = pulses;
    pulses = 0;
    return n;
}

uint32_t take_masked(void)
{
    uint32_t primask;
    __asm__ volatile("mrs %0, primask\n cpsid i" : "=r"(primask) :: "memory");
    uint32_t n = pulses;
    pulses = 0;
    __asm__ volatile("msr primask, %0" :: "r"(primask) : "memory");
    return n;
}

uint32_t take_atomic(void)
{
    return __atomic_exchange_n(&pulses, 0u, __ATOMIC_RELAXED);
}

uint32_t grab_plain(void)                    /* 1: the buffer is mine */
{
    if (buf_free) {
        buf_free = 0;
        return 1;
    }
    return 0;
}

uint32_t grab_atomic(void)
{
    return __atomic_exchange_n(&buf_free, 0u, __ATOMIC_RELAXED);
}
```

아래 스크립트는 이 파일을 실제 Cortex-M4 명령으로 컴파일하고, CPU 에뮬레이터인 Unicorn에서 한 명령씩 실행합니다. k번째 명령 앞에서 ISR을 실행하고 끝까지 돌린 뒤 결과가 맞는지 봅니다. 그것을 k = 0부터 함수가 끝날 때까지 되풀이합니다. 코드에서는 `interrupt()`를 봅니다. 차례가 되면 레지스터를 저장하고, ISR을 끝까지 실행하고, 레지스터를 되돌립니다. 실제 코어가 인터럽트에 들어가고 나올 때 하는 일을 흉내 낸 것입니다. `PRIMASK`가 1이면 풀릴 때까지 미룹니다.

```python title="scan.py"
"""scan.py: run a function once per instruction, with the interrupt at that point."""
import subprocess
import struct
from unicorn import Uc, UC_ARCH_ARM, UC_MODE_THUMB, UC_MODE_MCLASS
from unicorn.arm_const import *

GCC = "arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -O2 -Wall -Wextra -ffreestanding -nostdlib"
RAM, END = 0x20000000, 0x00F00000            # END: a return address we never execute
REGS = [UC_ARM_REG_R0, UC_ARM_REG_R1, UC_ARM_REG_R2, UC_ARM_REG_R3, UC_ARM_REG_R12,
        UC_ARM_REG_LR, UC_ARM_REG_PC, UC_ARM_REG_XPSR]

subprocess.run(f"{GCC} -Ttext=0x8000 -Tdata={RAM:#x} -Wl,-e,0 race.c -o race.elf",
               shell=True, check=True, stderr=subprocess.DEVNULL)
subprocess.run("arm-none-eabi-objcopy -O binary -j .text race.elf race.bin", shell=True, check=True)
CODE = open("race.bin", "rb").read()
SYM = {}
for line in subprocess.check_output(["arm-none-eabi-nm", "race.elf"], text=True).splitlines():
    address, _, name = line.split()
    SYM[name] = int(address, 16)

def word(uc, name, value=None):
    if value is not None:
        uc.mem_write(SYM[name], struct.pack("<I", value))
    return struct.unpack("<I", uc.mem_read(SYM[name], 4))[0]

def call(uc, name, before_step=None):
    """Run one function to its end and return r0."""
    uc.reg_write(UC_ARM_REG_LR, END | 1)
    pc, n = SYM[name] & ~1, 0
    while pc != END:
        if before_step:
            before_step(n, pc)
        uc.emu_start(pc | 1, END, count=1)
        pc, n = uc.reg_read(UC_ARM_REG_PC) & ~1, n + 1
    return uc.reg_read(UC_ARM_REG_R0)

def scan(main_part, isr_part, prepare, correct):
    """Try every point; return (points tried, {point: address} where the result is wrong)."""
    wrong, k = {}, 0
    while True:
        uc = Uc(UC_ARCH_ARM, UC_MODE_THUMB | UC_MODE_MCLASS)
        uc.ctl_set_cpu_model(UC_CPU_ARM_CORTEX_M4)
        uc.mem_map(0, 0x1000000)
        uc.mem_map(RAM, 0x10000)
        uc.mem_write(0x8000, CODE)
        uc.reg_write(UC_ARM_REG_MSP, RAM + 0x8000)
        prepare(uc)
        state = {"at": None, "isr": None}

        def interrupt(n, pc):
            if n < k or state["at"] is not None or uc.reg_read(UC_ARM_REG_PRIMASK):
                return                       # not yet, already done, or masked: stays pending
            state["at"] = pc
            saved = [uc.reg_read(r) for r in REGS]
            state["isr"] = call(uc, isr_part)
            for r, v in zip(REGS, saved):
                uc.reg_write(r, v)

        result = call(uc, main_part, interrupt)
        if state["at"] is None:              # k is past the last instruction
            return k, wrong
        if not correct(uc, result, state["isr"]):
            wrong[k] = state["at"] - (SYM[main_part] & ~1)
        k += 1

def report(name, *arguments):
    points, wrong = scan(name, *arguments)
    where = ", ".join(f"+{offset:#x}" for offset in wrong.values()) or "none"
    print(f"{name:12} {points:2} points, wrong at: {where}")

if __name__ == "__main__":
    for name in ("take_plain", "take_masked", "take_atomic"):
        report(name, "pulse_isr", lambda uc: word(uc, "pulses", 5),
               lambda uc, taken, _: taken + word(uc, "pulses") == 6)
    for name in ("grab_plain", "grab_atomic"):
        report(name, name, lambda uc: word(uc, "buf_free", 1),
               lambda uc, main_got, isr_got: main_got + isr_got == 1)
```

```bash
python3 -m venv venv
venv/bin/pip install unicorn==2.1.4
venv/bin/python scan.py
```

```text
take_plain    5 points, wrong at: +0x6
take_masked   8 points, wrong at: none
take_atomic   7 points, wrong at: none
grab_plain    7 points, wrong at: +0x4, +0x6, +0x8
grab_atomic   7 points, wrong at: none
```

숫자는 함수의 시작에서 떨어진 바이트입니다. `take_plain`을 풀어 보면 어디인지 나옵니다.

```text
00008010 <take_plain>:
    8010:	ldr	r3, [pc, #8]	@ (801c <take_plain+0xc>)
    8012:	movs	r2, #0
    8014:	ldr	r0, [r3, #0]
    8016:	str	r2, [r3, #0]
    8018:	bx	lr
```

`+0x6`은 `str`의 바로 앞, 곧 읽은 뒤 쓰기 전입니다. 다섯 자리 가운데 하나입니다. 드물게 나던 버그가 매번 같은 자리에서 나는 버그가 됐습니다. `grab_plain`은 세 자리에서 틀립니다. 확인한 다음부터 0을 쓸 때까지 언제 들어와도 ISR과 `main()`이 모두 버퍼를 자기 것으로 압니다.

자기 코드에 쓰려면 `race.c`의 함수와, 마지막의 "결과가 맞는가"를 정하는 식을 바꿉니다. 유량계에서는 **가져간 수와 남은 수의 합이 온 펄스의 수**입니다. 이런 식을 세울 수 있으면 이 방법을 쓸 수 있고, 회귀 시험으로 남겨 둘 수도 있습니다.

못 찾는 것도 있습니다.

- 인터럽트를 한 번만 넣습니다. 두 번 겹치거나, 더 급한 ISR이 ISR을 끊어야 나는 버그는 놓칩니다.
- `main()`과 ISR 하나만 봅니다. 태스크 둘이나 코어 둘이 부딪치는 경우는 다루지 않습니다.
- 처음 값 하나에서만 시작합니다. 버퍼가 비었을 때와 가득 찼을 때처럼 상태에 따라 길이 갈리는 코드는 처음 값을 바꿔 가며 다시 돌립니다.
- 명령과 명령 사이만 봅니다. 64비트 값을 옮기는 `strd`처럼 명령 하나가 중간에 끊기는 경우는 보지 못합니다([6-09](/blog/embedded/modern-recipes/part6-09-isr-api)).
- 주변장치, DMA, 캐시는 없습니다. 레지스터를 건드리는 부분은 떼어 내야 합니다.
- 컴파일러나 옵션이 바뀌면 명령도 바뀝니다. 제품과 같은 옵션으로 돌립니다.

## 4. 보드에서 증거를 남깁니다

스크립트는 그런 일이 **일어날 수 있다**는 것을 보여 줍니다. 현장의 손실이 그것 때문인지는 보드에서 확인합니다.

### 목격자를 둡니다

ISR만 올리는 `isr_total`을 하나 더 둡니다. 쓰는 쪽이 하나라 어긋나지 않습니다. `main()`이 가져간 총합과 남은 값을 더해 이 값과 다르면 그 순간 잃은 것입니다. 하루 뒤의 총량이 아니라 **틀린 바로 그 루프**에서 알게 됩니다.

### 틀린 순간에 기록을 멈춥니다

무슨 순서로 일어났는지는 RAM에 적습니다. 바퀴처럼 도는 버퍼에 계속 쓰다가, 틀린 것을 알면 멈춥니다. 그러면 직전의 256개가 남습니다.

```c title="trace.h"
/* trace.h */
#pragma once
#include <stdint.h>

enum { EV_READ = 1, EV_ZERO, EV_ISR };

extern volatile uint32_t trace_stop;         /* 1: keep what is in the buffer */
void trace_log(uint32_t what, uint32_t value);
```

```c title="trace.c"
/* trace.c: DWT->CYCCNT must already be running */
#include "stm32f4xx.h"
#include "trace.h"

#define TRACE_N 256u                         /* power of two */

struct trace_event { uint32_t cyc, what, value; };
volatile struct trace_event trace[TRACE_N];
volatile uint32_t trace_n, trace_stop;

void trace_log(uint32_t what, uint32_t value)
{
    if (trace_stop) return;
    uint32_t primask = __get_PRIMASK();
    __disable_irq();
    uint32_t i = trace_n;                    /* slot and time are taken together, */
    trace_n = i + 1;                         /* so the slots are in time order */
    uint32_t cyc = DWT->CYCCNT;
    __set_PRIMASK(primask);
    trace[i % TRACE_N].cyc = cyc;
    trace[i % TRACE_N].what = what;
    trace[i % TRACE_N].value = value;
}
```

이 함수도 ISR과 `main()`이 함께 부르므로 같은 버그를 가질 수 있습니다. 그래서 칸을 차지하고 시각을 읽는 네 줄은 인터럽트를 막고 합니다. 원래의 `PRIMASK`를 되돌리므로 ISR에서 불러도 됩니다. `CYCCNT`는 코어 클록을 세는 카운터이고, 켜는 방법은 [10-07](/blog/embedded/modern-recipes/part10-07-interrupt-debugging#누가-얼마나-막는지-잽니다)에 있습니다.

```c title="meter.c"
/* meter.c: the same bug, with a witness and a trace around it */
#include "stm32f4xx.h"
#include "trace.h"

volatile uint32_t pulses, isr_total;         /* isr_total: only the ISR writes it */
uint32_t taken_total;                        /* only main() writes it */

void pulse_isr(void)
{
    pulses++;
    isr_total++;
    trace_log(EV_ISR, pulses);
}

uint32_t take_traced(void)
{
    uint32_t n = pulses;
    trace_log(EV_READ, n);
    pulses = 0;
    trace_log(EV_ZERO, 0);
    taken_total += n;
    return n;
}

void check_pulses(void)                      /* main() calls it after every take */
{
    uint32_t primask = __get_PRIMASK();
    __disable_irq();
    if (isr_total != taken_total + pulses) trace_stop = 1;
    __set_PRIMASK(primask);
}
```

멈춘 뒤 디버거로 `trace`를 보고 `cyc`의 순서로 읽습니다. `trace_n`을 256으로 나눈 나머지가 가장 오래된 칸입니다. 마지막 바퀴의 세 줄에서 **순서가 아니라 값**을 비교합니다. `EV_READ`의 값은 `main()`이 읽은 수, `EV_ISR`의 값은 ISR이 올린 뒤의 수입니다. 5를 읽은 바퀴라면 이렇게 남습니다.

| 남은 순서와 값 | 펄스가 온 때 | 뜻 |
|---|---|---|
| `EV_ISR` 5, `EV_READ` 5, `EV_ZERO` | 읽기 전 | 정상 |
| **`EV_ISR` 6**, `EV_READ` 5, `EV_ZERO` | 읽은 뒤, 읽었다고 적기 전 | 잃음 |
| `EV_READ` 5, **`EV_ISR` 6**, `EV_ZERO` | 읽었다고 적은 뒤, 0을 쓰기 전 | 잃음 |
| `EV_READ` 5, `EV_ISR` 1, `EV_ZERO` | 0을 쓴 뒤, 썼다고 적기 전 | 정상. 다음에 가져감 |
| `EV_READ` 5, `EV_ZERO`, `EV_ISR` 1 | 0을 썼다고 적은 뒤 | 정상. 다음에 가져감 |

**`EV_ISR`의 값이 같은 바퀴의 `EV_READ`보다 1 크면 잃은 것입니다.** ISR은 5를 6으로 올렸는데 `main()`은 5만 가져가고 0으로 덮었습니다. 읽는 명령과 그것을 적는 코드가 따로라 둘 사이에도 펄스가 올 수 있습니다. 그래서 순서만 보면 둘째 줄을 놓치고 넷째 줄을 잃은 것으로 잘못 봅니다.

유량계처럼 펄스가 드물면 읽은 값은 대개 0입니다. 그때는 셋째 줄과 넷째 줄의 `EV_ISR`이 모두 1이라 값으로도 갈리지 않습니다. 그래도 `check_pulses()`는 실제로 잃었을 때만 기록을 멈추므로, 멈춘 버퍼의 마지막 바퀴라면 잃은 쪽입니다.

두 파일을 `arm-none-eabi-gcc` 16.2.0의 `-O2`로 빌드해, PC의 Unicorn에서 `take_traced()`의 명령 하나하나의 앞에 펄스를 한 번씩 넣어 봤습니다. 53자리 가운데 25자리에서 펄스를 잃었고, 그중 9자리가 둘째 줄, 16자리가 셋째 줄이었습니다. 7자리는 넷째 줄처럼 남았지만 잃지 않았습니다. 보드에서는 실행하지 않았습니다.

`trace_log()`를 틈 안에 넣었으므로 틈이 넓어져 버그가 더 자주 납니다. 여기서는 반가운 일입니다. 일부러 더 넓히려면 읽기와 쓰기 사이에 짧은 지연을 넣습니다. **틈 안의 지연으로 자주 나고 틈 밖의 지연으로 드물어진다면** 그 틈이 원인이라는 강한 증거입니다.

### 무엇으로 볼지 고릅니다

관찰하는 데 드는 시간이 곧 타이밍을 바꾸는 정도입니다.

| 방법 | `main()`이나 ISR이 치르는 시간 | 알맞은 때 |
|---|---|---|
| 폴링 `printf` | 40글자에 3.3 ms(115200 baud) | 타이밍 버그에는 쓰지 않음 |
| RAM 기록(앞의 `trace_log()`) | 명령 수십 개 | 순서와 값이 필요할 때 |
| SWO | 레지스터 쓰기. 자리가 없으면 버려야 함 | 오래 지켜볼 때 |
| RTT | RAM의 버퍼에 쓰기. 가득 차면 버리거나 기다림 | SWO 핀이 없을 때. 프로브가 RAM을 읽어 감 |
| GPIO 핀 | `BSRR` 쓰기 한 번 | 다른 신호와 함께 볼 때 |
| 명령 trace(ETM) | 없음. 코어 밖의 회로가 기록 | 칩에 핀이 있고 지원하는 프로브가 있을 때 |

SWO로 보낼 때는 자리가 날 때까지 기다리는 `ITM_SendChar()` 대신 [기다리지 않는 함수](/blog/embedded/rtos/practical-internals/part2-11-tracing-observability#itm으로-보낼-때-기다리지-않기)를 쓰고 버린 개수를 셉니다. 설정은 [10-03](/blog/embedded/modern-recipes/part10-03-gdb-remote-debug#멈추지-않고-출력-보기)에 있습니다. GPIO는 ISR에 핀 하나, 틈에 핀 하나를 두고 두 펄스가 겹치는 순간에 로직 애널라이저를 멈춥니다. 중단점은 틈에서 멈춰 있는 동안 펄스를 쌓아 두므로 타이밍 버그에서는 순서를 믿을 수 없습니다.

## 5. 고칩니다

위에서부터 되는 것을 고릅니다.

| 방법 | 고를 때 | 한계 |
|---|---|---|
| 쓰는 쪽을 하나로 나눔 | 개수, 링 버퍼 | 두 쪽이 모두 고쳐야 하는 값에는 안 됨 |
| 원자적 교환 | 변수 하나를 가져가며 바꿈 | 변수 둘을 함께 맞출 수는 없음 |
| 인터럽트를 잠깐 막음 | 변수 여럿을 함께 읽거나 고침 | 막는 동안 다른 ISR도 늦어짐 |

유량계라면 첫째가 가장 간단합니다. ISR만 `pulses`를 올리고 `main()`은 0으로 만들지 않습니다. 지난번 값을 기억했다가 빼면 됩니다. 이유와 링 버퍼 코드는 [6-09](/blog/embedded/modern-recipes/part6-09-isr-api)에 있습니다.

둘째는 `take_atomic()`과 `grab_atomic()`입니다. `__atomic_exchange_n()`은 옛 값을 꺼내며 새 값을 넣는 일을 끊기지 않게 하는 GCC의 내장 함수입니다. Cortex-M4에서는 `ldrex`와 `strex`가 됩니다. `ldrex`로 읽은 뒤 예외가 끼어들면 `strex`는 쓰지 않고 1을 돌려주고, 코드는 처음부터 다시 합니다. 틈이 없어지는 것이 아니라 틈에 누가 들어오면 알아차리는 것입니다. Cortex-M0와 M0+에는 이 명령이 없으므로 셋째를 씁니다.

셋째가 `take_masked()`입니다. 이미 막혀 있었는지를 `PRIMASK`에서 읽어 둔 다음 막고, 끝나면 그 상태로 되돌립니다. 막는 구간에는 읽기와 쓰기만 두고 계산은 밖에서 합니다. 더 급한 ISR은 그대로 들여보내고 싶다면 `BASEPRI`에 함께 쓰는 ISR의 우선순위를 씁니다. 그 우선순위와 그보다 덜 급한 인터럽트가 막힙니다. Cortex-M0와 M0+에는 `BASEPRI`가 없습니다.

### 이것으로는 고쳐지지 않습니다

- **`volatile`.** `pulses`는 처음부터 `volatile`이었습니다. 매번 읽고 쓰게 할 뿐 둘을 묶지 않습니다.
- **`__DMB()`.** 메모리 접근의 순서를 지키는 명령이지 인터럽트를 막는 명령이 아닙니다. 순서가 문제인 경우는 [2-10](/blog/embedded/modern-recipes/part2-10-memory-barrier)에서 다룹니다.
- **RTOS의 mutex.** 같은 mutex를 잡는 태스크끼리만 막습니다. ISR은 mutex를 잡을 수 없으므로 그대로 끼어듭니다.

> ⚠️ 인터럽트를 막은 채 `HAL_Delay()`

STM32 HAL의 `HAL_Delay()`는 SysTick 인터럽트가 올리는 값을 기다립니다. 막은 구간에서 부르면 끝나지 않습니다. 고치려고 넣은 구간이 새로운 멈춤을 만드는 흔한 경우입니다.

## 6. 고쳐졌는지 얼마나 돌려 봐야 하나

`printf`를 넣고 사흘 동안 문제가 없었습니다. 믿어도 될까요? 평균 3.2일에 한 번 나는 버그라면, **고치지 않았어도 사흘 동안 안 날 확률이 39%**입니다.

[10-01](/blog/embedded/modern-recipes/part10-01-debug-mindset#몇-번-돌려야-하나)에서는 한 번 실행할 때 실패할 확률로 **횟수**를 정했습니다. 유량계처럼 쉬지 않고 도는 장치에서는 **시간**으로 정합니다. 사건이 서로 관계없이 평균 간격 M으로 일어난다면, 시간 T 동안 한 번도 안 날 확률은 e^(−T/M)입니다.

| 조용했던 시간 | 안 고쳐졌는데도 조용할 확률 |
|---:|---:|
| M (3.2일) | 37% |
| 3 × M (9.6일) | 5% |
| 5 × M (16일) | 0.7% |

그래서 **고치기 전의 간격을 먼저 재고, 적어도 그 세 배를** 돌립니다. 더 돌려야 하는 경우가 둘 있습니다.

- **실패를 몇 번 못 보고 M을 정했을 때.** M도 잰 값이라 틀릴 수 있습니다. 한 번 보고 정한 M이면 세 배를 돌려도 5%가 아니라 25%가 남습니다. 다섯 번이면 10%, 열 번이면 7%입니다. 실패를 n번 보고 정했을 때 (1 + 3/n)^(−n)으로 계산한 값입니다.
- **실패가 몰려서 날 때.** 앞의 식은 사건이 서로 관계없을 때만 맞습니다. 한동안 잇따라 나고 오래 조용한 버그라면 평균의 세 배가 그냥 조용한 때일 수 있습니다.

열흘을 기다릴 수 없다면 고치기 전 코드에서 간격을 줄여 놓습니다. `printf`를 빼기만 해도 M이 14분이라 세 배는 42분입니다. 더 줄이려면 틈에 지연을 넣거나, 펄스를 빠르게 넣거나, 루프에서 다른 일을 뺍니다. 자주 나게 만든 조건을 **그대로 둔 채** 고친 코드를 돌려야 비교가 됩니다.

3절의 스크립트는 이 확률이 필요 없습니다. 모든 자리를 해 봤기 때문입니다. 다만 떼어 낸 함수에, 정한 처음 값에서, 인터럽트가 한 번 들어오는 경우에만 그렇습니다. 스크립트로 틈이 없어진 것을, 보드에서 현장의 손실이 그 틈 때문이었는지를 확인합니다.

## 정리

- 멈춰서 안 나오면 `volatile`을, 값이 가끔 틀리면 읽기와 쓰기 사이의 틈을 의심합니다.
- `printf`는 틈을 만나는 횟수를 줄입니다. 사라진 것이 아니라 드물어진 것입니다.
- 의심하는 함수를 떼어 모든 명령 앞에 인터럽트를 넣으면 틀리는 자리가 매번 같게 나옵니다.
- 보드에서는 쓰는 쪽이 하나인 목격자 카운터로 틀린 순간을 알고, 거기서 기록을 멈춥니다.
- 고친 뒤에는 같은 조건에서 적어도 고치기 전 평균 간격의 세 배를 돌립니다. 실패를 몇 번 못 봤거나 몰려서 나면 더 돌립니다.

다음 편 [통신 프로토콜 분석](/blog/embedded/modern-recipes/part10-10-protocol-analyzer)에서는 칩 밖의 선에서 순서와 시간을 봅니다.

## 참고 자료

- Armv7-M Architecture Reference Manual (DDI 0403E) — A3.4절 `LDREX`와 `STREX`, A3.5.3절 원자적 접근, B1.5.6절 예외가 들어올 때 독점 표시를 지움
- [Unicorn 2.1.4](https://github.com/unicorn-engine/unicorn/tree/2.1.4) — `scan.py`가 쓰는 에뮬레이터. `strex`의 성공 여부를 실제 칩과 다른 방식으로 정하므로, 독점 표시의 동작은 위 매뉴얼을 근거로 삼습니다

## 관련 항목

- [6-09: ISR API](/blog/embedded/modern-recipes/part6-09-isr-api) — 쓰는 쪽을 하나로 나누는 법, 64비트 값이 섞이는 경우
- [10-07: 인터럽트 누락과 중복](/blog/embedded/modern-recipes/part10-07-interrupt-debugging) — 인터럽트 자체가 빠지거나 더 들어오는 경우
- [10-08: 메모리 오염](/blog/embedded/modern-recipes/part10-08-memory-corruption) — 아무도 쓰지 않아야 할 값이 바뀌는 경우
- [10-11: 로깅 시스템](/blog/embedded/modern-recipes/part10-11-logging-system) — 평소에 켜 두는 기록
