---
title: "RISC-V Context Switch 분석 — ECALL·mret·CSR"
slug: "embedded/rtos/practical-internals/part2-07-riscv-context"
date: 2026-05-05T09:17:00
description: "RISC-V trap handler에 mepc += 4 한 줄을 넣자 ecall은 돌아오지만 타이머를 켠 뒤 합계가 가끔 틀립니다. 돌아갈 주소와 저장할 레지스터를 정하는 규칙을 세우고 FreeRTOS 포트에서 확인합니다."
series: "Practical RTOS Internals"
seriesOrder: 17
tags: [risc-v, ecall, mret, csr, mscratch, mepc]
draft: false
topics: ["embedded", "embedded/rtos"]
---

## 한 줄 요약

> **RISC-V에서는 레지스터를 저장하는 일도, 돌아갈 주소를 정하는 일도 handler의 몫입니다.** `ecall`이면 다음 명령으로, 인터럽트면 멈춘 그 명령으로 돌아갑니다. 둘을 같게 다루면 한쪽이 어긋납니다.

## 어떤 문제를 푸는가

RISC-V MCU에서 trap handler를 처음 직접 써 봅니다. trap은 예외와 인터럽트를 함께 부르는 말입니다. 시험 삼아 `ecall`을 실행했더니 handler가 끝없이 다시 불립니다. 돌아갈 주소를 4만큼 늘렸더니 잘 돌아옵니다. `ecall`은 4바이트 명령이니 맞는 수정처럼 보입니다.

그런데 타이머 인터럽트를 켜자 다른 계산이 가끔 틀립니다. 배열을 더하는 이 함수의 합계가 100이어야 하는데 60이나 120이 나옵니다.

```c title="sum.c"
#include <stdint.h>

uint32_t sum_words(const uint32_t *p, uint32_t n)
{
    uint32_t sum = 0;
    while (n--) {
        sum += *p++;
    }
    return sum;
}
```

handler는 레지스터를 모두 저장하고 되돌립니다. 틀린 것은 앞에서 넣은 "4만큼 늘리기"입니다. 이 글은 돌아갈 주소의 규칙부터 세우고, 저장할 레지스터를 정한 다음, FreeRTOS의 RISC-V 포트가 같은 일을 어떻게 하는지 봅니다.

대상은 32-bit 정수 명령만 쓰는 RV32I와, 여기에 2바이트 명령을 더한 C 확장입니다. RISC-V의 권한은 높은 쪽부터 M(machine), S(supervisor), U(user)입니다. S-mode는 Linux 같은 OS의 커널이, U-mode는 응용 프로그램이 쓰고, 둘 다 없는 칩도 있습니다. 이 글의 코드는 M-mode에서 돕니다. 규칙은 RISC-V Privileged ISA(v20260120), 포트는 FreeRTOS V11.2.0의 `GCC/RISC-V`가 기준입니다.

## 하드웨어는 CSR만 바꿉니다

Cortex-M은 여덟 word를 스택에 쌓았고([2-05](/blog/embedded/rtos/practical-internals/part2-05-cortex-m-context)), Cortex-A는 모드마다 SP와 LR을 따로 주었습니다([2-06](/blog/embedded/rtos/practical-internals/part2-06-cortex-a-context)). RISC-V는 둘 다 하지 않습니다. trap이 M-mode로 들어오면 하드웨어는 CSR(Control and Status Register)이라는 제어용 레지스터 몇 개만 바꿉니다.

| CSR | 하드웨어가 넣는 값 |
|---|---|
| `mepc` | 멈춘 명령, 또는 예외를 일으킨 명령의 주소 |
| `mcause` | 원인. 최상위 bit가 1이면 인터럽트, 0이면 예외 |
| `mtval` | 예외에 따른 추가 정보. 잘못된 접근의 주소 등 |
| `mstatus` | MIE(인터럽트 허용)를 MPIE에 옮기고 0으로, 이전 권한을 MPP에 |

그다음 `mtvec`에 적힌 주소로 뜁니다. `mtvec`의 모드가 Direct면 모든 trap이 한 곳으로 옵니다. Vectored면 예외는 같은 곳으로, 인터럽트는 거기에 원인 번호 × 4를 더한 곳으로 갑니다.

끝낼 때 쓰는 명령이 `mret`입니다. PC를 `mepc`로 바꾸고, MIE와 권한을 MPIE와 MPP에서 되돌립니다. **`x1`부터 `x31`까지는 들어올 때도 나갈 때도 건드리지 않습니다.**

이름이 비슷한 `mie`는 인터럽트의 종류마다 허용 여부를 정하는 별도의 CSR이고, `mstatus`의 MIE는 전체를 한 번에 막는 bit입니다.

## 돌아갈 주소는 원인마다 다릅니다

`mepc`에는 언제나 멈춘 명령의 주소가 들어 있습니다. 그 명령을 다시 실행해야 하는지가 원인마다 다릅니다. 규격은 `ecall`의 경우 다음 명령이 아니라 `ecall` 자신의 주소를 넣는다고 따로 적습니다(2.1.3.1절).

![ecall은 mepc가 ecall 자신을 가리켜 4를 더해야 다음 명령으로 간다. 인터럽트는 mepc가 아직 실행하지 않은 mv를 가리킨다. 2바이트 명령이 섞인 코드에서 4를 더하면 4바이트 명령 bne의 한가운데로 간다](/images/blog/rtos/diagrams/part2-07-mepc-plus-four.svg)

| 원인 | `mepc`가 가리키는 명령 | 돌아갈 곳 |
|---|---|---|
| 인터럽트 | 아직 실행하지 않음 | 그대로 |
| `ecall` | 요청은 이미 전달됨 | `mepc` + 4 |
| `ebreak` | 할 일을 마침 | `mepc` + 그 명령의 길이(2 또는 4) |
| 잘못된 접근을 고쳐 준 뒤 다시 실행 | 실패함 | 그대로 |
| 잘못된 명령을 건너뜀 | 실패함 | `mepc` + 그 명령의 길이(2 또는 4) |

`ecall`은 2바이트 형식이 없어 늘 4입니다. `ebreak`에는 2바이트 형식인 `c.ebreak`가 있고, `mepc`에는 역시 자기 주소가 들어갑니다. `ebreak`와 마지막 줄은 C 확장이 있으면 길이를 읽어야 합니다. 그 주소의 첫 16-bit에서 하위 2 bit가 `11`이면 4바이트, 아니면 2바이트 명령입니다.

### 4를 더한 인터럽트에서 생기는 일

`sum_words()`를 C 확장이 있는 코어용으로 빌드하면 반복문은 이렇습니다. 왼쪽이 주소이고, 네 자리 숫자는 2바이트, 여덟 자리는 4바이트 명령입니다.

```bash
clang --target=riscv32-unknown-elf -march=rv32imc_zicsr -mabi=ilp32 \
    -O2 -ffreestanding -c sum.c -o sum.o
llvm-objdump -d sum.o
```

```text
       a: 4214         	lw	a3, 0x0(a2)
       c: 00460713     	addi	a4, a2, 0x4
      10: 9536         	add	a0, a0, a3
      12: 863a         	mv	a2, a4
      14: feb71be3     	bne	a4, a1, 0xa <sum_words+0xa>
      18: 8082         	ret
      1a: 4501         	li	a0, 0x0
      1c: 8082         	ret
```

배열이 {10, 20, 30, 40}이고 셋째 바퀴에서 인터럽트가 한 번 걸렸다고 합시다. handler가 4를 더해 돌아가면 걸린 자리마다 결과가 다릅니다. 명령을 하나씩 따라간 계산값이고, 옳은 답은 100입니다.

| 인터럽트가 걸린 명령 | 돌아간 주소 | 실제로 일어난 일 | 합계 |
|---|---|---|---:|
| `0x0a` `lw` | `0x0e` | 앞 바퀴의 20을 한 번 더 더함 | 120 |
| `0x0c` `addi` | `0x10` | 포인터가 그대로라 30을 두 번 더함 | 130 |
| `0x10` `add` | `0x14` | 덧셈과 `mv`를 건너뛰지만 같은 원소를 다시 읽음 | 100 |
| `0x12` `mv` | `0x16` | `bne`의 뒷부분이 다른 명령으로 읽혀 `0x1a`로 이어짐 | 0 |
| `0x14` `bne` | `0x18` | 반복문을 일찍 나감 | 60 |

원인은 하나인데 결과가 다섯 가지이고, 그중 하나는 맞는 답입니다. 그 자리도 마지막 바퀴에서 걸리면 40이 빠져 60이 됩니다. 표의 다섯 자리에서는 fault가 나지 않습니다. 첫 바퀴의 `lw`나 `addi`에서 걸리면 `a4`에 아직 주소가 들어 있지 않아 엉뚱한 주소를 읽고, 그때는 fault가 날 수도 있습니다. 그래서 타이머를 켠 뒤에 **가끔, 매번 다르게** 틀리는 계산을 보면 레지스터 저장보다 `mepc`를 먼저 의심합니다. `mepc`를 그대로 두면 이 반복문의 20개 지점 어디에서 걸려도 합계는 100입니다.

### 원인을 보고 나누기

고친 handler의 몸체입니다. 저장된 `mepc`는 스택의 124바이트 위치에 있습니다. 배치는 다음 절에서 봅니다.

```asm title="trap-body.S"
.text
.global trap_body
trap_body:
    csrr a0, mcause
    bltz a0, 2f             # interrupt: keep the saved mepc
    li   t0, 11
    bne  a0, t0, 1f
    lw   t0, 124(sp)        # ecall from M-mode: resume after it
    addi t0, t0, 4
    sw   t0, 124(sp)
    ret
1:  tail trap_fatal         # does not return: print mcause, mepc, mtval
2:  tail handle_interrupt   # C function: clear the interrupt source
```

`bltz`가 원인을 나눕니다. `mcause`를 부호 있는 수로 보면 인터럽트는 최상위 bit 때문에 음수입니다. 예외 11은 M-mode에서 실행한 `ecall`입니다. 그 밖의 예외는 돌아가지 않고 멈춥니다. 원인을 모르는 채 4를 더해 넘어가면 앞의 표와 같은 일이 생깁니다. `trap_fatal`과 `handle_interrupt`는 직접 만들 함수입니다. machine timer처럼 조건이 남아 있는 동안 계속 요청하는 인터럽트는, 원인을 없애지 않고 돌아가면 `mret` 직후에 다시 걸립니다.

## 저장할 것은 31개와 CSR 둘입니다

인터럽트는 함수 호출이 아니라 명령과 명령 사이에 끼어듭니다. 컴파일러가 임시값으로 쓰던 레지스터에도 살아 있는 값이 있으므로, 호출 규약에서 "부른 쪽이 저장"하기로 한 것까지 모두 저장합니다.

| 레지스터 | 역할 | 저장 |
|---|---|---|
| `x0` | 항상 0 | 필요 없음 |
| `x1` (`ra`) | 복귀 주소 | 필요 |
| `x2` (`sp`) | 스택 | 원래 값을 따로 계산해 저장 |
| `x3` (`gp`), `x4` (`tp`) | 전역 변수와 thread-local 변수의 기준 주소 | 아래에서 설명 |
| `x5`-`x31` | 임시값, 인자, 보존할 값 | 필요 |
| `mepc`, `mstatus` | 돌아갈 주소와 상태 | 중첩되거나 task를 바꾸면 필요 |

들어온 순간에는 자유롭게 쓸 레지스터가 하나도 없습니다. 그래서 순서가 중요합니다.

```asm
    addi sp, sp, -144      # 33 words + padding: keep sp 16-byte aligned
    sw x5, 16(sp)          # free x5 first
    addi x5, sp, 144       # the interrupted sp
    sw x5, 4(sp)
    sw x1, 0(sp)           # then the rest, in any order
```

`x5`를 먼저 저장해야 비로소 `x5`로 다른 계산을 할 수 있습니다. 33 word는 132바이트이고, 호출 규약이 스택을 16바이트 배수로 맞추라고 하므로 144바이트를 잡습니다. 되돌릴 때는 반대로 `sp`를 맨 마지막에 읽습니다. 먼저 바꾸면 나머지를 읽을 주소를 잃습니다.

`mstatus`에는 들어온 직후의 값, 즉 MIE가 0인 값을 되돌려 씁니다. MIE를 1로 써 버리면 `mret`에 닿기 전에 인터럽트가 걸릴 수 있고, 그 인터럽트가 방금 복원한 `mepc`를 덮어씁니다. 허용 여부는 MPIE에 남아 있어 `mret`가 알아서 되돌립니다.

<details>
<summary>rv32-trap.S: 저장과 복원 전체</summary>

```asm title="rv32-trap.S"
.text
.balign 4
.global rv32_trap
rv32_trap:
    addi sp, sp, -144
    sw x5, 16(sp)
    addi x5, sp, 144
    sw x5, 4(sp)
    sw x1, 0(sp)
    sw x3, 8(sp)
    sw x4, 12(sp)
    sw x6, 20(sp)
    sw x7, 24(sp)
    sw x8, 28(sp)
    sw x9, 32(sp)
    sw x10, 36(sp)
    sw x11, 40(sp)
    sw x12, 44(sp)
    sw x13, 48(sp)
    sw x14, 52(sp)
    sw x15, 56(sp)
    sw x16, 60(sp)
    sw x17, 64(sp)
    sw x18, 68(sp)
    sw x19, 72(sp)
    sw x20, 76(sp)
    sw x21, 80(sp)
    sw x22, 84(sp)
    sw x23, 88(sp)
    sw x24, 92(sp)
    sw x25, 96(sp)
    sw x26, 100(sp)
    sw x27, 104(sp)
    sw x28, 108(sp)
    sw x29, 112(sp)
    sw x30, 116(sp)
    sw x31, 120(sp)
    csrr x5, mepc
    sw x5, 124(sp)
    csrr x5, mstatus
    sw x5, 128(sp)
    call trap_body
    lw x5, 124(sp)
    csrw mepc, x5
    lw x5, 128(sp)
    csrw mstatus, x5
    lw x1, 0(sp)
    lw x3, 8(sp)
    lw x4, 12(sp)
    lw x5, 16(sp)
    lw x6, 20(sp)
    lw x7, 24(sp)
    lw x8, 28(sp)
    lw x9, 32(sp)
    lw x10, 36(sp)
    lw x11, 40(sp)
    lw x12, 44(sp)
    lw x13, 48(sp)
    lw x14, 52(sp)
    lw x15, 56(sp)
    lw x16, 60(sp)
    lw x17, 64(sp)
    lw x18, 68(sp)
    lw x19, 72(sp)
    lw x20, 76(sp)
    lw x21, 80(sp)
    lw x22, 84(sp)
    lw x23, 88(sp)
    lw x24, 92(sp)
    lw x25, 96(sp)
    lw x26, 100(sp)
    lw x27, 104(sp)
    lw x28, 108(sp)
    lw x29, 112(sp)
    lw x30, 116(sp)
    lw x31, 120(sp)
    lw sp, 4(sp)
    mret
```

</details>

이 handler는 `mtvec`에 주소를 써야 불립니다. `ecall`을 실행하거나 인터럽트를 켜기 전에 시작 코드에서 한 번 넣습니다.

```asm
    la   t0, rv32_trap      # .balign 4 keeps the low two bits 0
    csrw mtvec, t0          # low two bits 00: Direct mode
```

`mtvec`의 하위 2 bit는 주소가 아니라 모드입니다. `00`이 Direct이고 `01`이 Vectored입니다. handler의 주소가 4의 배수여야 이 두 bit가 0이 되므로 `rv32-trap.S`에 `.balign 4`가 있습니다. Vectored만 지원하는 칩에는 이대로 쓸 수 없습니다.

이 코드는 M-mode에서 돌던 코드가 멈췄고 그 `sp`가 쓸 만하다고 믿습니다. `trap_body` 안에서 인터럽트를 다시 켜지 않고, FP 레지스터는 다루지 않습니다.

저장과 복원은 QEMU 11.1.3의 `riscv32 virt`에서 확인했습니다. clang 23.1.5로 `rv32im_zicsr`용으로 빌드했고, `mtvec`은 Direct 모드입니다. 레지스터마다 다른 값을 넣고 `ecall`을 실행한 뒤 31개를 원래 값과 비교하는 시험입니다. 이때의 `trap_body`는 `mcause`를 기록하고 저장된 `mepc`에 4를 더하는 일만 했습니다.

```text
mcause=0x0000000b mismatched registers after mret=0x00000000
```

`0xb`는 11, M-mode의 `ecall`입니다. 어긋난 레지스터는 없었습니다. 인터럽트 쪽은 이 시험에 들어 있지 않습니다.

## FreeRTOS는 어떻게 나누나

FreeRTOS 포트에서 `taskYIELD()`는 `ecall` 하나입니다. trap handler는 위와 같은 갈림길을 갖고 있습니다. [`portASM.S` L332-L348](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/RISC-V/portASM.S#L332-L348)에서 주석을 뺀 것입니다.

```asm
    portcontextSAVE_CONTEXT_INTERNAL
    csrr a0, mcause
    csrr a1, mepc
    bge a0, x0, synchronous_exception
asynchronous_interrupt:
    store_x a1, 0( sp )
    load_x sp, xISRStackTop
    j handle_interrupt
synchronous_exception:
    addi a1, a1, 4
    store_x a1, 0( sp )
    load_x sp, xISRStackTop
    j handle_exception
```

예외면 4를 더하고 인터럽트면 그대로 저장합니다. 여기의 `handle_interrupt`는 포트 안에 있는 라벨이고, 앞의 `trap-body.S`가 부르는 C 함수와는 다른 코드입니다. 다만 **모든 예외**에 4를 더합니다. `ecall`이 아닌 예외는 `freertos_risc_v_application_exception_handler()`로 가는데, 기본 구현은 그 자리에서 멈춥니다. 이 함수를 직접 만들어 돌아오게 하면 문제의 명령에서 늘 4바이트 뒤로 갑니다. 2바이트 명령이었다면 다음 명령까지 건너뛰거나 명령의 한가운데로 갑니다. 원인을 기록하고 멈추거나 다시 시작하는 용도로 쓰는 편이 안전합니다.

저장된 배치는 이렇습니다. RV32I에서 31 word, 124바이트입니다([`portContext.h` L67-L114](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/RISC-V/portContext.h#L67-L114)). FP를 쓰지 않는 task가 Cortex-M4F에서는 17 word, Cortex-A9에서는 18 word였으니 task마다 스택을 더 잡아야 합니다.

| word | 내용 |
|---|---|
| +0 | `mepc` |
| +1 | `x1` |
| +2 ~ +28 | `x5`-`x31` |
| +29 | critical nesting |
| +30 | `mstatus` |

이 표는 V11.2.0의 것입니다. [V11.3.0](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.3.0/portable/GCC/RISC-V/portContext.h#L274-L328)에서는 크기가 같지만 +1이 `mstatus`, +2가 `x1`, +3부터 +29가 `x5`-`x31`, +30이 critical nesting입니다. `mepc`는 두 버전 모두 +0입니다.

`sp`는 TCB에 따로 적으므로 여기에 없습니다. 멈춘 보드에서 잠든 task의 PC를 보려면 `pxTopOfStack`이 가리키는 첫 word를 읽으면 됩니다. 레지스터가 적은 RV32E는 15 word이고, RV64는 한 칸이 8바이트입니다. 앞의 `rv32-trap.S`와는 순서가 다르므로 두 배치를 섞지 않습니다.

그다음은 원인에 따라 갈립니다. `ecall`이면 `vTaskSwitchContext()`로 다음 task를 고릅니다. machine timer 인터럽트면 다음 비교값을 쓰고 `xTaskIncrementTick()`을 부른 뒤, 필요하면 같은 함수로 고릅니다. 나머지 인터럽트는 `freertos_risc_v_application_interrupt_handler()`로 갑니다. 끝은 모두 같습니다. `pxCurrentTCB`에서 `sp`를 읽고 복원한 뒤 `mret`합니다.

이 구조라서 ISR 안의 `portYIELD_FROM_ISR()`도 Cortex-M과 다릅니다. PendSV를 요청해 두는 대신 그 자리에서 `vTaskSwitchContext()`를 부릅니다. `pxCurrentTCB`만 바뀌고, 실제로 옮겨 가는 것은 handler의 끝에서 `sp`를 읽을 때입니다.

### FP 레지스터는 저장하지 않습니다

V11.2.0의 RISC-V 포트에는 FP 레지스터를 저장하는 코드가 없습니다. FP 확장(F, D)이 있는 칩에서 두 task가 `float`를 쓰면 2-06의 Cortex-A9와 같은 고장이 납니다. 이번에는 신고할 함수도 없습니다. 고를 수 있는 길은 셋입니다.

- V11.3.0부터는 `configENABLE_FPU`를 1로 두면 포트가 저장합니다([`portContext.h` L32](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.3.0/portable/GCC/RISC-V/portContext.h#L32)). 기본값은 0입니다.
- V11.2.0에 머문다면 칩별 헤더의 `portasmSAVE_ADDITIONAL_REGISTERS`와 `portasmRESTORE_ADDITIONAL_REGISTERS` 매크로에 직접 써넣고, 늘어난 word 수를 `portasmADDITIONAL_CONTEXT_SIZE`에 적습니다.
- FP를 쓰지 않는다면 `-march`에서 F와 D를 뺍니다. 그러면 컴파일러가 FP 명령을 만들지 않습니다.

`gp`와 `tp`도 저장하지 않습니다. 포트는 두 값이 모든 task에서 같다고 봅니다. `gp`는 링크할 때 정해지는 값이라 문제가 없습니다. `tp`를 기준으로 하는 thread-local 변수를 쓴다면 모든 task가 같은 변수를 보게 됩니다.

## 스택을 바꿀 때: `mscratch`

앞의 `rv32-trap.S`는 멈춘 코드의 `sp`를 그대로 썼습니다. 이 값을 믿을 수 없으면 저장할 자리부터 문제입니다. 권한이 낮은 U-mode의 프로그램은 `sp`에 아무 주소나 넣을 수 있습니다. 이때 쓰는 것이 소프트웨어가 용도를 정하는 CSR인 `mscratch`입니다.

```asm
    csrrw sp, mscratch, sp    # sp <- handler's stack, mscratch <- interrupted sp
```

한 명령으로 둘을 맞바꾸므로 다른 레지스터를 건드리지 않습니다. 대신 약속이 두 가지 생깁니다. 이 뒤에 `x2`를 저장하면 handler의 스택 주소가 저장되므로, 원래 값은 `mscratch`에서 읽어야 합니다. 그리고 handler 안에서 trap이 또 걸려 다시 맞바꾸면 `sp`에 멈춘 프로그램의 값이 돌아옵니다. Linux는 S-mode에 있는 같은 용도의 `sscratch`를 커널에 있는 동안 0으로 둡니다. `sp` 대신 `tp`와 맞바꾸고, 나온 값이 0이면 커널에서 온 trap으로 구분합니다([`entry.S` L95-L105](https://github.com/torvalds/linux/blob/v6.12/arch/riscv/kernel/entry.S#L95-L105)).

| 상황 | 방법 |
|---|---|
| 모든 코드가 M-mode, task 스택을 믿음 | task 스택에 저장한 다음 ISR 스택으로 옮김. FreeRTOS가 이 방식이고 `mscratch`를 쓰지 않음 |
| U-mode 프로그램이 있음 | `mscratch`로 먼저 스택을 바꾸고 저장 |

첫 방식에서는 **task마다 124바이트의 자리**가 스택에 남아 있어야 합니다. ISR의 지역 변수는 ISR 스택을 쓰므로 task 스택에 더하지 않습니다.

## 새 칩에 옮길 때 확인할 것

명령 집합이 같아도 trap이 들어오는 길은 칩마다 다릅니다.

| 확인할 것 | 이유 |
|---|---|
| `mtvec`을 누가 쓰는가 | 포트는 `mtvec`을 쓰지 않음. 시작 코드가 `freertos_risc_v_trap_handler`의 주소를 넣어야 함 |
| Vectored 모드인가 | 예외, 타이머, 나머지 인터럽트의 입구가 다름. 포트는 `freertos_risc_v_exception_handler` 등 세 함수를 따로 줌 |
| machine timer가 표준 주소에 있는가 | `configMTIME_BASE_ADDRESS`와 `configMTIMECMP_BASE_ADDRESS`를 0으로 두면 tick을 직접 만들어야 함([2-08](/blog/embedded/rtos/practical-internals/part2-08-tick-timer)) |
| 칩만의 레지스터가 있는가 | 칩별 헤더의 추가 저장 매크로 |
| 인터럽트 컨트롤러(PLIC, CLIC 등) | 어떤 장치가 불렀는지 읽고 끝났다고 알리는 일은 응용의 handler가 함 |

예를 들어 ESP32-C3는 `mtvec`이 Vectored만 지원합니다([ESP32-C3 Ch 2](/blog/embedded/riscv/esp32-c3-mastering/chapter02-riscv-core)). ESP-IDF는 이 포트 대신 자기 코드로 들어옵니다.

## 정리

| 증상 | 먼저 볼 것 |
|---|---|
| `ecall` 뒤 handler가 끝없이 불림 | 저장된 `mepc`에 4를 더했는지 |
| 인터럽트를 켠 뒤 계산이 가끔, 다르게 틀림 | 인터럽트에도 4를 더하는지. 그다음 빠진 레지스터 |
| `mret` 직후 같은 인터럽트가 다시 걸림 | 장치의 인터럽트를 껐는지 |
| 드물게 엉뚱한 주소로 돌아감 | 복원할 때 `mstatus`의 MIE를 1로 썼는지 |
| 두 task의 `float`가 섞임 | FreeRTOS 버전과 `configENABLE_FPU` |
| 스케줄러를 시작하자마자 멈춤 | `mcause`와 `mepc`. `mtvec`과 타이머 주소 |

`mcause`부터 읽고 그에 맞는 주소로 돌아갑니다. 레지스터를 빠짐없이 저장해도 돌아갈 곳이 틀리면 결과는 똑같이 망가집니다.

다음 편은 tick과 타이머입니다. 이 글에서 비교값을 쓰던 machine timer가 주기를 만드는 방법을 봅니다.

## 1차 자료

- [RISC-V Privileged ISA v20260120, Machine-Level ISA](https://docs.riscv.org/reference/isa/v20260120/priv/machine.html): `mstatus`의 MIE·MPIE, `mtvec`, `mscratch`, `mepc`, 2.1.3.1절(`ecall`), 2.1.3.2절(`mret`)
- [RISC-V Unprivileged ISA v20260120](https://docs.riscv.org/reference/isa/v20260120/unpriv/intro.html): 명령 길이의 표시
- [RISC-V psABI](https://github.com/riscv-non-isa/riscv-elf-psabi-doc/blob/v1.0/riscv-cc.adoc): 레지스터의 역할, 16바이트 스택 정렬
- FreeRTOS V11.2.0 [`portASM.S`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/RISC-V/portASM.S), [`portContext.h`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/RISC-V/portContext.h), [`portmacro.h`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/GCC/RISC-V/portmacro.h)

역어셈블리는 Homebrew의 LLVM clang 23.1.8로 얻었습니다. macOS에 들어 있는 Apple clang은 RISC-V용 코드를 만들지 못합니다. 합계 표는 이 명령들의 순서를 따라 계산한 값이고, 보드에서 인터럽트를 걸어 잰 결과가 아닙니다.

## 관련 항목

- [2-06: ARMv7-A Context Switch](/blog/embedded/rtos/practical-internals/part2-06-cortex-a-context) — FP 레지스터가 저장되지 않을 때 생기는 고장
- [2-08: Tick과 타이머](/blog/embedded/rtos/practical-internals/part2-08-tick-timer) — `mtime`과 `mtimecmp`로 tick 만들기
- [4-10: Syscall](/blog/embedded/rtos/practical-internals/part4-10-syscall) — user가 준 주소와 길이를 커널이 검사하는 방법
- [ESP32-C3 Mastering](/blog/embedded/riscv/esp32-c3-mastering/chapter01-overview) — 실제 RISC-V MCU 하나를 처음부터
