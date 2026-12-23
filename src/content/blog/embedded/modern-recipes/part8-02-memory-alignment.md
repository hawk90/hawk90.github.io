---
title: "메모리 정렬과 패딩 분석 — Natural·Strict Alignment·Trap"
slug: "embedded/modern-recipes/part8-02-memory-alignment"
date: 2026-04-17T09:01:00
description: "수신 버퍼를 구조체 포인터로 읽는 코드가 왜 Cortex-M4에서는 돌다가 Cortex-M0이나 -O2에서 HardFault로 멈추는지 QEMU로 재현하고, 명령별 정렬 규칙과 바이트 조립·memcpy로 고치는 방법, 구조체 padding을 정리합니다."
series: "Modern Embedded Recipes"
seriesOrder: 90
tags: [recipes, memory, alignment]
topics: ["embedded"]
---

## 한 줄 요약

> **어긋난 주소를 읽어도 되는지는 C 코드가 아니라 컴파일러가 고른 명령이 정합니다.** 그래서 같은 소스가 코어나 최적화 옵션에 따라 돌기도 하고 멈추기도 합니다. 수신한 바이트는 구조체 포인터로 바꾸지 말고, 바이트를 조립하거나 `memcpy`로 옮겨 읽습니다.

## 어떤 상황에서 쓰나

UART로 상태 프레임을 받는 펌웨어가 있다고 합시다. 첫 바이트는 종류, 그 뒤 8바이트는 32비트 정수 두 개입니다. 누군가 수신 버퍼의 둘째 바이트 주소를 구조체 포인터로 바꿔 읽었습니다.

```c
save_status(&s, (const struct status *)&rx[1]);
```

이 코드는 Cortex-M4 보드에서 몇 달 동안 잘 돌았습니다. 그런데 값싼 Cortex-M0 보드로 옮기자 첫 프레임에서 HardFault가 났습니다. M4 보드에서도 릴리스 빌드로 바꾸며 `-O1`을 `-O2`로 올리자 똑같이 멈췄습니다. 소스는 한 글자도 바뀌지 않았습니다.

이 글의 질문은 하나입니다. **왜 어떤 때는 되고 어떤 때는 멈추며, 어떻게 고치나.** 먼저 이 사건을 QEMU에서 그대로 재현하고, 어떤 명령이 멈추는지 표로 만듭니다. 그다음 코드를 고치고, 같은 규칙이 구조체 안에 만드는 빈칸(padding)과 더 큰 정렬을 요구하는 방법을 본 뒤, 이런 버그를 [미리 찾는 방법](#버그를-미리-찾는-방법)으로 마칩니다. 지금 HardFault를 고치는 중이라면 [고치는 방법](#고치는-방법-바이트로-읽는다)까지만 읽어도 됩니다.

실험은 PC만 있으면 됩니다. 아래 출력은 모두 QEMU가 낸 것이고 보드에서 잰 값이 아닙니다. 그래서 실제 칩의 규칙은 Arm 매뉴얼에서 확인해 따로 적고, QEMU와 다른 곳은 그 자리에서 밝힙니다. 스택에 저장된 레지스터로 HardFault의 원인을 찾는 절차는 [10-04: HardFault 분석](/blog/embedded/modern-recipes/part10-04-hardfault-analysis)이 자세히 다루므로, 여기서는 정렬 fault에 필요한 만큼만 씁니다.

## 사건 재현: 소스는 같은데 결과가 다르다

프레임의 정수 두 개를 담을 구조체와, 그것을 옮기는 함수의 선언입니다. `load_status()`는 뒤에서 고칠 때 씁니다.

```c title="status.h"
#include <stdint.h>

struct status {
    uint32_t uptime_ms;
    uint32_t rx_frames;
};

void save_status(struct status *out, const struct status *in);
void load_status(struct status *out, const uint8_t *wire);
```

문제의 함수는 필드 두 개를 옮길 뿐입니다. 이 함수만 보면 잘못된 곳이 없습니다. `in`이 올바른 `struct status`를 가리킨다고 믿을 뿐입니다.

```c title="status.c"
#include "status.h"

void save_status(struct status *out, const struct status *in)
{
    out->uptime_ms = in->uptime_ms;
    out->rx_frames = in->rx_frames;
}
```

`main.c`는 UART 대신 미리 적어 둔 프레임 9바이트를 씁니다. `-DTRAP`과 `-DFIXED`는 뒤에서 조건을 바꿀 때 쓰는 스위치입니다.

```c title="main.c"
#include <stdio.h>
#include "board.h"
#include "status.h"

/* One received frame: type, then two little-endian 32-bit fields. */
static _Alignas(4) uint8_t rx[9] = {
    0x01,  0xE8, 0x03, 0x00, 0x00,  0x2A, 0x00, 0x00, 0x00,
};

int main(void)
{
    struct status s = { 0, 0 };

#ifdef TRAP
    CCR |= UNALIGN_TRP;
    __asm volatile("dsb\n isb");
#endif
#ifdef FIXED
    load_status(&s, &rx[1]);
#else
    save_status(&s, (const struct status *)&rx[1]);     /* the bug */
#endif
    if (fault.count == 0) {
        printf("uptime %lu ms, frames %lu\n",
               (unsigned long)s.uptime_ms, (unsigned long)s.rx_frames);
        return 0;
    }
    printf("HardFault: pc %08lx  r1 %08lx",
           (unsigned long)fault.pc, (unsigned long)fault.r1);
#if __ARM_ARCH >= 7
    printf("  CFSR %08lx  HFSR %08lx",
           (unsigned long)fault.cfsr, (unsigned long)fault.hfsr);
#endif
    printf("\n");
    return 1;
}
```

`board.h`, `board.c`, `board.ld`와 셸 함수 `build`, `run`, `dis`는 [글 뒤의 실험 환경](#실험-환경-만들기)에 있습니다. 직접 따라 하려면 그 절의 파일과 함수를 먼저 준비합니다. 실험용 HardFault 핸들러는 첫 fault의 레지스터를 `fault`에 적고, 문제의 명령을 건너뛰어 `main()`이 결과를 출력하게 해 줍니다. 세 가지로 빌드해 돌립니다.

```bash
build cortex-m4 m4-o1 -O1 main.c status.c
build cortex-m4 m4-o2 -O2 main.c status.c
build cortex-m0 m0-o1 -O1 main.c status.c
run mps2-an386 m4-o1      # Cortex-M4
run mps2-an386 m4-o2
run microbit   m0-o1      # Cortex-M0
```

```text
uptime 1000 ms, frames 42
HardFault: pc 00000220  r1 2000011d  CFSR 01000000  HFSR 40000000
HardFault: pc 000001f8  r1 2000011d
```

도입에서 말한 세 가지 결과가 그대로 나왔습니다. 달라진 것은 코어와 최적화 옵션뿐입니다. `pc`는 멈춘 명령의 주소이고, `CFSR`과 `HFSR`은 fault의 원인을 적는 레지스터입니다. 두 레지스터의 값은 [뒤에서](#fault에서-원인까지-거슬러-가기) 풀이하고, 여기서는 `pc`와 `r1`만 봅니다.

### 주소가 어긋났다는 말의 뜻

`r1`은 `save_status()`가 받은 둘째 인자, 곧 `in` 포인터입니다. 값이 `0x2000011d`이니 4의 배수가 아닙니다. 버퍼의 시작 `0x2000011c`는 4의 배수지만, 한 바이트를 건너뛴 `&rx[1]`은 어긋납니다.

**정렬**(alignment)은 어떤 타입의 객체가 놓일 수 있는 주소가 몇의 배수인지를 정한 규칙입니다. 32비트 Arm의 함수 호출 규약인 AAPCS32(Procedure Call Standard for the Arm Architecture)는 아래 기본 타입에 크기와 같은 정렬을 줍니다. 이것을 자연 정렬(natural alignment)이라고 합니다.

| 타입 | 크기 | 자연 정렬 |
|---|---:|---:|
| `uint8_t` | 1바이트 | 1 |
| `uint16_t` | 2바이트 | 2 |
| `uint32_t`, `float`, 포인터 | 4바이트 | 4 |
| `uint64_t`, `double` | 8바이트 | 8 |

책장 한 칸에 책이 네 권씩 들어간다고 생각하면 됩니다. 칸의 처음부터 꽂은 네 권은 한 번에 꺼낼 수 있지만, 둘째 자리부터 꽂으면 네 권이 두 칸에 걸쳐 손이 두 번 갑니다. 아래 그림의 두 필드가 그렇게 걸쳐 있습니다.

![주소 0x2000011c부터 놓인 수신 프레임 9바이트. type 한 바이트 뒤의 uptime_ms와 rx_frames가 모두 4의 배수 경계를 넘어 두 칸에 걸쳐 있는 그림](/images/blog/modern-recipes/diagrams/part8-02-rx-words.svg)

실제 하드웨어도 비슷하게 일합니다. Cortex-M7은 어긋난 접근 하나를 안에서 정렬된 접근 둘 이상으로 나눕니다([Cortex-M7 TRM](https://documentation-service.arm.com/static/5e906dc68259fe2368e2abbe) 2.4.2절). 이렇게 나눠 주는 회로가 있는지는 코어마다 다르고, 있더라도 모든 명령에 쓰이지는 않습니다. M4의 두 결과가 갈린 이유가 여기 있습니다.

### `-O2`가 바꾼 것은 명령이다

M4용으로 빌드한 두 파일에서 `save_status()`의 명령을 꺼내 비교합니다.

```bash
dis m4-o1.elf save_status
dis m4-o2.elf save_status
```

```text
00000220 <save_status>:
     220:	ldr	r3, [r1, #0]
     222:	str	r3, [r0, #0]
     224:	ldr	r3, [r1, #4]
     226:	str	r3, [r0, #4]
     228:	bx	lr
00000220 <save_status>:
     220:	ldrd	r3, r2, [r1]
     224:	strd	r3, r2, [r0]
     228:	bx	lr
```

`-O1`은 4바이트를 읽는 `LDR`을 두 번 썼습니다. `-O2`는 나란한 두 번을 8바이트를 한꺼번에 읽는 `LDRD` 하나로 합쳤습니다. M4에서 `LDR`은 어긋난 주소를 받아 주지만 `LDRD`는 받지 않습니다. 앞의 출력에서 `-O2` 빌드가 멈춘 주소 `00000220`이 바로 이 `LDRD`입니다.

컴파일러가 잘못한 것은 아닙니다. C에서는 정렬이 맞지 않는 포인터로 바꾸는 순간 이미 정의되지 않은 동작입니다([C11 초안 N1570](https://www.open-std.org/jtc1/sc22/wg14/www/docs/n1570.pdf) 6.3.2.3절 7항). 그래서 컴파일러는 `const struct status *`를 받으면 4의 배수라고 믿고 명령을 고릅니다. `-O1`에서 돈 것은 코드가 맞아서가 아니라, 우연히 관대한 명령이 뽑혔기 때문입니다.

그러면 버퍼를 한 바이트 밀어 `&rx[1]`이 4의 배수가 되게 하면 될까요? 이 fault는 사라지지만 C의 규칙은 여전히 어깁니다. `rx`는 `uint8_t` 배열로 선언한 객체라서, `struct status`로 읽으면 C 표준이 동작을 정하지 않습니다(N1570 6.5절 7항의 유효 타입 규칙). GCC는 문자형이 어떤 타입과도 겹칠 수 있다고 보므로([`-fstrict-aliasing`](https://gcc.gnu.org/onlinedocs/gcc-14.2.0/gcc/Optimize-Options.html)) 돌아가겠지만, 표준이 보장하는 동작은 아닙니다. 버퍼 앞에 필드 하나만 늘어도 주소는 다시 어긋납니다. 주소를 맞추는 대신 읽는 방법을 바꿔야 합니다.

우연은 다른 것으로도 뒤집힙니다. Clang 23.1.8은 `-O1`에서도 두 읽기를 `LDRD`로 합쳤습니다. 필드를 하나씩 옮기는 대신 `*out = *in;`이라고 쓰면 GCC도 `-O0`부터 여러 레지스터를 한꺼번에 읽는 `LDM`을 만듭니다. 컴파일러를 바꾸거나 코드를 짧게 다듬기만 해도 멈출 수 있습니다.

## 어떤 명령이 멈추나: Strict Alignment와 Trap

어긋난 주소를 예외 없이 거절하는 규칙을 엄격한 정렬(strict alignment)이라고 부릅니다. Cortex-M0은 모든 명령이 엄격하고, Cortex-M4는 명령에 따라 다릅니다. 말로 외우는 대신 명령을 하나씩 실행해 표를 만들어 봅니다.

아래 프로그램은 정렬된 버퍼에서 1, 2, 4바이트 떨어진 주소를 명령별로 읽습니다. C 컴파일러가 명령을 바꾸지 못하도록 인라인 어셈블리를 씁니다.

```c
/* from probe.c: read 8 bytes at p with exactly one LDRD */
__asm volatile("ldrd r2, r3, [%0]" :: "r"(p) : "r2", "r3");
```

전체 소스 `probe.c`는 [실험 환경](#실험-환경-만들기)에 있습니다. 같은 표를 세 번 만듭니다. 처음은 기본 상태이고, 두 번째는 뒤에서 설명할 `UNALIGN_TRP`를 켠 상태, 세 번째는 버퍼를 Device 메모리로 바꾼 상태입니다.

```bash
build cortex-m0 probe-m0 -O1 probe.c
build cortex-m4 probe-m4 -O1 -mfloat-abi=softfp -mfpu=fpv4-sp-d16 probe.c
run microbit   probe-m0
run mps2-an386 probe-m4
```

Cortex-M0의 출력입니다.

```text
Normal             +1     +2     +4
  LDRH          FAULT     ok     ok
  LDR           FAULT  FAULT     ok
  LDM           FAULT  FAULT     ok
```

Cortex-M4의 출력입니다. `-mcpu=cortex-m7 -mfpu=fpv5-sp-d16`으로 빌드해 Cortex-M7 보드 `mps2-an500`에서 돌려도 똑같이 나옵니다.

```text
Normal             +1     +2     +4
  LDRH             ok     ok     ok
  LDR              ok     ok     ok
  LDM           FAULT  FAULT     ok
  LDRD          FAULT  FAULT     ok
  LDREX         FAULT  FAULT     ok
  VLDR          FAULT  FAULT     ok
UNALIGN_TRP=1      +1     +2     +4
  LDRH          FAULT     ok     ok
  LDR           FAULT  FAULT     ok
  LDM           FAULT  FAULT     ok
  LDRD          FAULT  FAULT     ok
  LDREX         FAULT  FAULT     ok
  VLDR          FAULT  FAULT     ok
Device             +1     +2     +4
  LDRH             ok     ok     ok
  LDR              ok     ok     ok
  LDM           FAULT  FAULT     ok
  LDRD          FAULT  FAULT     ok
  LDREX         FAULT  FAULT     ok
  VLDR          FAULT  FAULT     ok
```

마지막 `Device` 표는 그대로 믿으면 안 됩니다. 이유는 조금 뒤에 설명합니다. 다음 표는 Arm 아키텍처 매뉴얼의 규칙입니다. 이 가운데 QEMU로도 확인한 것은 위에서 실행한 읽기 명령 여섯 개입니다. 저장 명령과 `PUSH`·`POP`, `VLDM`, 그리고 M3와 M0+는 매뉴얼에만 근거합니다.

| 어긋난 주소로 접근한 명령 | Cortex-M0·M0+ (ARMv6-M) | Cortex-M3·M4·M7 (ARMv7-M) | ARMv7-M, `UNALIGN_TRP=1` |
|---|---|---|---|
| `LDRH`·`STRH`, `LDR`·`STR` | HardFault | 허용 | fault |
| `LDM`·`STM`, `PUSH`·`POP` | HardFault | fault | fault |
| `LDRD`·`STRD`, `LDREX`·`STREX` | 명령 없음 | fault | fault |
| `VLDR`·`VSTR`, `VLDM`·`VSTM` | 명령 없음 | fault (FPU가 있을 때) | fault |

ARMv6-M 열은 [ARMv6-M Architecture Reference Manual](https://documentation-service.arm.com/static/5f8ff05ef86e16515cdbf826)(DDI 0419E) A3.2절의 규칙입니다. ARMv7-M 두 열은 [ARMv7-M Architecture Reference Manual](https://documentation-service.arm.com/static/606dc36485368c4c2b1bf62f)(DDI 0403E.e) A3.2.1절에서 왔습니다. 표에서 읽을 것은 세 가지입니다.

- **보통의 `LDR`·`LDRH`와 그 저장 명령만 관대합니다.** 여러 워드(4바이트 단위)를 옮기는 명령은 M4와 M7에서도 엄격합니다. `LDREX`는 하나만 옮기지만, 다른 쪽이 끼어들지 않았는지 확인하며 값을 바꿀 때 쓰는 명령이라 역시 엄격합니다.
- **`float`는 필드 하나만 읽어도 위험합니다.** FPU를 켜고 `-mfloat-abi=hard -O2`로 빌드하면 GCC 14.2는 `*(const float *)p`를 `VLDR` 하나로 바꿉니다. `uint32_t`를 읽던 코드를 `float`로 바꾸는 순간 멈출 수 있습니다.
- **`LDRD`는 8의 배수가 아니라 4의 배수면 됩니다.** `uint64_t`의 자연 정렬은 8이지만, 명령이 요구하는 것은 워드 정렬입니다. 타입의 정렬과 명령의 정렬은 다른 규칙입니다.

### 일부러 엄격하게 만드는 스위치

`UNALIGN_TRP`는 CCR(Configuration and Control Register)의 bit 3입니다. 켜면 M4도 `LDR`과 `LDRH`의 어긋난 접근을 받아 주지 않고 fault를 냅니다. 이렇게 어긋난 접근을 붙잡아 fault로 바꾸는 동작이 제목의 trap입니다. ARMv6-M에서는 이 비트가 항상 1로 읽히니, M4에서 켜면 정렬 규칙만큼은 M0처럼 동작하는 셈입니다.

앞의 `-O1` 빌드에 이 스위치만 더하면, 잘 돌던 코드가 바로 멈춥니다.

```bash
build cortex-m4 m4-trap -O1 -DTRAP main.c status.c
run mps2-an386 m4-trap
```

```text
HardFault: pc 00000238  r1 2000011d  CFSR 01000000  HFSR 40000000
```

숨은 버그를 M4 보드에서 미리 찾는 데 쓸 만합니다. 다만 고친 코드까지 멈출 수 있어서 컴파일 옵션을 함께 바꿔야 합니다. 이 내용은 [버그를 미리 찾는 방법](#버그를-미리-찾는-방법)에서 이어집니다.

### QEMU가 놓치는 것: Device 메모리

주변장치 레지스터가 있는 주소는 Device라는 메모리 종류로 다뤄집니다. [2-05: ARM 메모리 맵](/blog/embedded/modern-recipes/part2-05-arm-memory-map)에서 본 구분입니다. `probe.c`의 마지막 부분은 MPU(Memory Protection Unit)로 `probe` 버퍼를 Device로 바꿉니다. 그런데 QEMU에서는 결과가 일반 메모리와 같았습니다. Arm 문서의 설명은 다릅니다.

| 어긋난 `LDR`이 Device 메모리에 접근하면 | 결과 |
|---|---|
| ARMv7-M 아키텍처 | 결과를 예측할 수 없음(UNPREDICTABLE), A3.5.7절 |
| Cortex-M7 | 정렬 UsageFault, Cortex-M7 TRM 5.5.6절과 5.8.1절 |
| QEMU 11.2.0의 M4, M7 | 그냥 읽힘 |

QEMU 11.2.0은 Cortex-M3·M4·M7의 MPU를 흉내 낼 때 Device 메모리의 정렬을 검사하지 않습니다. 그 검사는 Cortex-A처럼 MMU를 쓰는 코어의 경로에 있습니다([ptw.c 2440~2473행](https://gitlab.com/qemu-project/qemu/-/blob/v11.2.0/target/arm/ptw.c#L2440-2473)). 일반 메모리와 `UNALIGN_TRP`의 결과는 매뉴얼과 같았지만, **에뮬레이터를 통과한 것이 어긋난 레지스터 접근의 안전을 보여 주지는 않습니다.** 레지스터는 데이터시트가 정한 폭과 주소로만 접근합니다.

MPU 설정으로 RAM을 Device나 Strongly-ordered로 바꾼 경우도 마찬가지입니다. 버퍼 영역의 속성을 바꾼 뒤로 멈추기 시작했다면 [2-07: ARM MPU](/blog/embedded/modern-recipes/part2-07-arm-mpu)의 속성 값부터 확인합니다.

### 멈추지 않아도 느리다

M4가 어긋난 `LDR`을 받아 줄 때도 공짜는 아닙니다. Cortex-M4 TRM(100166_0001) 3.3.3절에 따르면 홀수 주소의 워드 접근은 바이트·하프워드·바이트로 나뉘어 2 cycle이 더 들고, 2의 배수 주소의 워드 접근은 하프워드 둘로 나뉘어 1 cycle이 더 듭니다. 메모리에 대기 시간이 있으면 더 늘어납니다.

## fault에서 원인까지 거슬러 가기

보드에서 HardFault를 만났을 때 정렬 문제인지는 레지스터 세 개로 판단합니다. 앞의 `m4-o2` 출력을 순서대로 읽습니다.

1. **`CFSR`의 bit 24가 1인지 봅니다.** `0x01000000`은 bit 24 `UNALIGNED`만 켜진 값입니다. 정렬 위반은 원래 UsageFault, 곧 명령을 잘못 썼을 때 나는 fault입니다. `HFSR`의 `0x40000000`(`FORCED`)은 다른 fault가 HardFault로 올라왔다는 표시입니다. 여기서는 UsageFault를 따로 켜 두지 않았기 때문입니다. 우선순위 때문에 바로 처리하지 못할 때도 켜집니다.
2. **`pc`의 명령을 봅니다.** `0x220`은 `ldrd r3, r2, [r1]`이었습니다. 주소를 담은 레지스터는 대괄호 안의 `r1`입니다.
3. **그 레지스터의 끝자리를 봅니다.** `r1`은 `0x2000011d`입니다. `LDRD`에 필요한 4의 배수가 아닙니다.

BusFault나 MemManage fault는 문제의 주소를 `BFAR`이나 `MMFAR` 레지스터에 남기지만, 정렬 fault에서는 남지 않습니다. `CFSR`에 두 레지스터가 유효하다는 비트(bit 15, bit 7)가 꺼져 있는 것으로 알 수 있습니다. 그래서 주소는 명령이 쓴 레지스터에서 직접 구합니다. 명령에 `[r1, #4]`처럼 offset이 있으면 더합니다. 스택에 저장되는 것은 `r0`~`r3`과 `r12`까지입니다. 대괄호 안이 `r4`~`r11`이면 핸들러에 들어온 직후 디버거로 읽거나, 핸들러가 다른 함수를 부르기 전에 따로 저장해야 합니다.

주소의 마지막 16진수 한 자리만 보면 됩니다.

| 마지막 자리 | 어떤 수의 배수인가 | 이 주소에서 안전한 명령 |
|---|---|---|
| `0`, `8` | 8 | 모두 |
| `4`, `C` | 4 | `LDRD`·`LDM`·`VLDR`까지 모두 |
| `2`, `6`, `A`, `E` | 2 | `LDRH`와 `LDRB` |
| 홀수 | 1 | `LDRB`만 |

`addr2line`은 멈춘 명령의 소스 줄을 알려 줍니다.

```bash
arm-none-eabi-addr2line -s -f -e m4-o2.elf 0x220
```

```text
save_status
status.c:5
```

멈춘 곳은 `status.c`지만 고칠 곳은 그 함수를 부른 `main.c`입니다. `save_status()`는 올바른 포인터를 받기로 되어 있고, 약속을 어긴 쪽은 `&rx[1]`을 구조체 포인터로 바꾼 줄입니다. 그래서 pc의 줄을 찾은 다음에는 어긋난 주소가 어디에서 만들어졌는지 호출한 쪽으로 거슬러 올라갑니다.

Cortex-M0에는 `CFSR`과 `HFSR`이 없습니다. 1번을 건너뛰고 pc의 명령과 레지스터의 끝자리로 판단합니다.

## 고치는 방법: 바이트로 읽는다

어긋난 주소에서 안전한 접근은 바이트 접근입니다. 받은 바이트를 하나씩 읽어 정수로 조립하면 정렬 문제가 사라집니다.

```c title="status_fixed.c"
#include "status.h"

static uint32_t read_le32(const uint8_t *p)
{
    return (uint32_t)p[0]       | (uint32_t)p[1] << 8 |
           (uint32_t)p[2] << 16 | (uint32_t)p[3] << 24;
}

void load_status(struct status *out, const uint8_t *wire)
{
    out->uptime_ms = read_le32(wire);
    out->rx_frames = read_le32(wire + 4);
}
```

```bash
build cortex-m4 fix-m4 -O2 -DFIXED main.c status_fixed.c
build cortex-m0 fix-m0 -O2 -DFIXED main.c status_fixed.c
run mps2-an386 fix-m4
run microbit   fix-m0
```

```text
uptime 1000 ms, frames 42
uptime 1000 ms, frames 42
```

바이트 조립은 두 문제를 함께 풉니다. 하나는 정렬이고, 다른 하나는 바이트 순서(endianness)입니다. 낮은 자리 바이트가 먼저 온다는 약속(little-endian)이 `read_le32()`에 적혀 있어서, CPU의 바이트 순서와 관계없이 같은 값이 나옵니다.

### 컴파일러가 만드는 명령 비교

네 번 읽고 조립하면 느릴 것 같지만 그렇지 않은 경우가 많습니다. 홀수 offset의 `int`를 읽는 네 가지 방법을 나란히 놓고 명령을 비교합니다. `packed`는 필드 사이의 빈칸을 없애라는 GCC와 Clang의 확장입니다.

```c title="packed-access.c"
#include <stddef.h>
#include <stdint.h>
#include <string.h>

struct __attribute__((packed)) packed_sample { char tag; int value; };
_Static_assert(offsetof(struct packed_sample, value) == 1, "packed offset");

int packed_direct(const struct packed_sample *p) { return p->value; }

int packed_copy(const struct packed_sample *p)
{
    int value;
    memcpy(&value, (const unsigned char *)p +
                   offsetof(struct packed_sample, value), sizeof value);
    return value;
}

uint32_t bytes_le32(const unsigned char *p)
{
    return (uint32_t)p[0]       | (uint32_t)p[1] << 8 |
           (uint32_t)p[2] << 16 | (uint32_t)p[3] << 24;
}

int aligned_pointer_read(const int *p) { return *p; }
```

```bash
pa() { arm-none-eabi-gcc -std=c11 -mthumb -O2 -c packed-access.c "$@"; }
pa -mcpu=cortex-m0 -o pa-m0.o
pa -mcpu=cortex-m4 -o pa-m4.o
pa -mcpu=cortex-m4 -mno-unaligned-access -o pa-m4-strict.o
for f in pa-m0 pa-m4 pa-m4-strict; do
  arm-none-eabi-nm -S $f.o        # second column: size in hex
done
dis pa-m4.o bytes_le32
```

`bytes_le32()`는 바이트를 네 번 읽는 C 코드지만, M4용 파일에는 명령 하나만 남았습니다.

```text
00000010 <bytes_le32>:
  10:	ldr	r0, [r0, #0]
  12:	bx	lr
```

세 파일의 크기와 명령을 모으면 다음과 같습니다. 크기에는 복귀 명령이 들어 있습니다.

| 읽는 방법 | Cortex-M0 | Cortex-M4 | M4, `-mno-unaligned-access` |
|---|---|---|---|
| `bytes_le32` (바이트 조립) | `ldrb` 4개, 22바이트 | `ldr` 1개, 4바이트 | `ldrb` 4개, 22바이트 |
| `packed_copy` (`memcpy`) | `memcpy` 호출, 20바이트 | `ldr` 1개, 6바이트 | `memcpy` 호출, 24바이트 |
| `packed_direct` (`p->value`) | `ldrb` 4개, 22바이트 | `ldr` 1개, 6바이트 | `ldrb` 4개, 22바이트 |
| `aligned_pointer_read` (`*p`) | `ldr` 1개, 4바이트 | `ldr` 1개, 4바이트 | `ldr` 1개, 4바이트 |

컴파일러는 바이트를 읽는다는 사실을 알기 때문에, `-O2`로 빌드하면 M4에서는 어긋난 주소를 받아 주는 `LDR`로 합치고 M0에서는 `LDRB`를 남깁니다. 앞의 `load_status()`도 `-O2`에서 `LDRD`가 아니라 `LDR` 두 개로 바뀝니다. 반면 `*p`는 어느 코어에서나 `LDR`입니다. 어긋난 주소라는 정보가 `int *` 타입에 남아 있지 않기 때문입니다.

`-mno-unaligned-access`는 컴파일러에게 "이 코어는 어긋난 접근을 못 한다"고 알리는 옵션입니다. 표의 마지막 줄이 보여 주듯 이미 잘못된 포인터를 고쳐 주지는 않습니다. 그런데 이 옵션을 켜면 앞의 `save_status()`는 `-O2`에서도 멈추지 않습니다. GCC 14.2가 이 옵션 아래에서는 8의 배수가 확실한 주소만 `LDRD`로 합치기 때문입니다([arm.cc 17062~17071행](https://github.com/gcc-mirror/gcc/blob/releases/gcc-14.2.0/gcc/config/arm/arm.cc#L17062-L17071)). 구조체를 통째로 대입하면 여전히 `LDM`이 나오므로, 이것도 우연히 피한 것입니다.

그래서 이렇게 고릅니다.

- **통신 프레임과 파일 형식**은 바이트 조립으로 읽습니다. 바이트 순서까지 코드에 드러납니다.
- **같은 펌웨어 안에서 저장했다가 다시 읽는 값**은 `memcpy`로 정렬된 변수에 옮깁니다. 이때 원본은 `const uint8_t *` 그대로 넘깁니다. `(const struct status *)`로 바꿔 넘기면 컴파일러가 4의 배수라고 믿습니다. 실제로 Clang 23.1.8은 `-O2`에서 이 `memcpy`까지 `LDRD`로 바꿔 똑같이 멈췄습니다. `memcpy`는 바이트 순서를 바꿔 주지 않습니다.
- **`packed` 구조체**의 필드를 직접 읽으면 정렬 문제는 생기지 않습니다. 하지만 수신한 `uint8_t` 배열을 packed 구조체 포인터로 바꿔 읽으면 앞에서 본 유효 타입 규칙은 여전히 어깁니다. 받은 바이트에는 앞의 두 방법을 씁니다. `&p->value`를 `int *`로 넘기면 정렬 문제까지 되살아나 표의 마지막 줄이 됩니다. [Embedded C++ 1-05](/blog/embedded/embedded-cpp/part1-05-abi-compatibility)에 C++ 쪽의 같은 문제가 있습니다.

어느 방법도 길이가 짧은 입력, 레지스터 접근, DMA가 쓰는 중인 버퍼까지 해결해 주지는 않습니다. 버퍼를 누가 만져도 되는지는 [8-04](/blog/embedded/modern-recipes/part8-04-dma-allocator)가 다룹니다.

### 필드가 많은 프레임

필드가 늘어나고 음수가 섞이면 길이 검사와 부호 변환도 필요합니다. 다음은 센서가 보내는 25바이트 프레임입니다. 모든 정수는 little-endian이고, 샘플은 2의 보수로 적힌 16비트 정수입니다.

| offset | 폭 | 필드 |
|---:|---:|---|
| 0 | 1 | 시작 표시 `0xA5` |
| 1 | 2 | 샘플 영역의 길이, 16 |
| 3 | 4 | timestamp |
| 7 | 16 | 부호 있는 샘플 8개 |
| 23 | 2 | CRC |

timestamp는 offset 3, 샘플은 offset 7에 있어 버퍼를 아무리 잘 정렬해도 어긋납니다. 아래 함수는 프레임이 짧거나 앞부분이 맞지 않으면 `false`를 돌려주고 `*out`을 건드리지 않습니다.

```c title="sensor-decode.c"
#include <stddef.h>
#include <stdint.h>
#include <stdbool.h>

enum { SENSOR_WIRE_SIZE = 25, SENSOR_PAYLOAD_SIZE = 16 };
typedef struct {
    uint32_t timestamp;
    int16_t samples[8];
    uint16_t crc;
} sensor_fields;

static uint16_t read_le16(const unsigned char *p)
{
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

static uint32_t read_le32(const unsigned char *p)
{
    return (uint32_t)p[0]       | (uint32_t)p[1] << 8 |
           (uint32_t)p[2] << 16 | (uint32_t)p[3] << 24;
}

bool decode_sensor_fields(const unsigned char *wire, size_t len,
                          sensor_fields *out)
{
    if (!wire || !out || len < SENSOR_WIRE_SIZE || wire[0] != 0xa5 ||
        read_le16(wire + 1) != SENSOR_PAYLOAD_SIZE)
        return false;

    sensor_fields next;
    next.timestamp = read_le32(wire + 3);
    for (size_t i = 0; i < 8; ++i) {
        uint16_t u = read_le16(wire + 7 + 2 * i);
        int32_t value = u <= INT16_MAX ? (int32_t)u : (int32_t)u - 65536;
        next.samples[i] = (int16_t)value;
    }
    next.crc = read_le16(wire + 23);
    *out = next;
    return true;
}
```

음수는 두 단계로 바꿉니다. `0x8000`은 16비트 부호 없는 수로 32768이고, 여기서 65536을 빼면 -32768입니다. 범위 안의 값으로 만든 뒤 `int16_t`에 넣으므로 결과가 컴파일러에 따라 달라지지 않습니다. `(int16_t)u`로 바로 바꾸면 32767보다 큰 값의 결과를 구현이 정합니다(N1570 6.3.1.3절 3항).

홀수 주소에 놓인 프레임을 Cortex-M0에서 해석해 봅니다. 첫 줄은 1바이트가 모자란 프레임입니다.

```c title="sensor-main.c"
#include <stdio.h>
#include "sensor-decode.c"

static _Alignas(4) unsigned char rx[26] = {
    0,                                  /* the frame starts at rx + 1 */
    0xA5,  0x10, 0x00,  0x78, 0x56, 0x34, 0x12,
    0x00, 0x00,  0x01, 0x00,  0xFF, 0x7F,  0x00, 0x80,
    0xFF, 0xFF,  0x64, 0x00,  0x9C, 0xFF,  0x02, 0x00,
    0xCD, 0xAB,
};

int main(void)
{
    sensor_fields f = { .timestamp = 7 };

    bool ok = decode_sensor_fields(rx + 1, 24, &f);
    printf("24 bytes: %d, timestamp still %lu\n", ok, (unsigned long)f.timestamp);

    ok = decode_sensor_fields(rx + 1, 25, &f);
    printf("25 bytes: %d, timestamp %08lx, crc %04x\nsamples",
           ok, (unsigned long)f.timestamp, (unsigned)f.crc);
    for (int i = 0; i < 8; i++)
        printf(" %d", f.samples[i]);
    printf("\n");
    return 0;
}
```

```bash
build cortex-m0 sensor -O2 sensor-main.c
run microbit sensor
```

```text
24 bytes: 0, timestamp still 7
25 bytes: 1, timestamp 12345678, crc abcd
samples 0 1 32767 -32768 -1 100 -100 2
```

짧은 프레임은 거절되고 이전 값 7이 남았습니다. 양 끝 값인 32767과 -32768도 그대로 나옵니다.

이 함수는 CRC를 꺼내기만 합니다. 값을 쓰기 전에 CRC를 계산해 비교하는 일과, 나뉘어 도착한 프레임을 이어 붙이는 일, 샘플이 센서의 허용 범위 안인지 보는 일은 호출하는 쪽에서 합니다.

## 구조체 안의 빈칸: padding

지금까지는 바깥에서 온 바이트를 읽었습니다. 펌웨어 안에서 선언한 구조체는 어긋날 걱정이 없습니다. 컴파일러가 필드마다 정렬을 맞추고, 모자란 만큼 빈칸을 넣기 때문입니다. 이 빈칸이 padding입니다.

아래 두 구조체는 필드가 같고 순서만 다릅니다.

```c title="padding-layout.c"
#include <stddef.h>
#include <stdalign.h>
#include <stdint.h>

struct s1 { char a; int b; char c; };
struct s2 { int b; char a; char c; };
struct natural_sample { char a; int b; long long c; };

_Static_assert(sizeof(int) == 4 && alignof(int) == 4, "target int ABI");
_Static_assert(sizeof(struct s1) == 12, "s1 size");
_Static_assert(offsetof(struct s1, b) == 4, "s1 b");
_Static_assert(offsetof(struct s1, c) == 8, "s1 c");
_Static_assert(sizeof(struct s2) == 8, "s2 size");
_Static_assert(offsetof(struct s2, a) == 4, "s2 a");
_Static_assert(offsetof(struct s2, c) == 5, "s2 c");
_Static_assert(sizeof(struct natural_sample) == 16, "sample size");
_Static_assert(alignof(struct natural_sample) == 8, "sample alignment");
_Static_assert(offsetof(struct natural_sample, c) == 8, "sample c");
```

`_Static_assert`는 조건이 거짓이면 컴파일을 멈춥니다. M0과 M4용으로 모두 통과합니다. 두 구조체를 바이트 단위로 그리면 이렇습니다.

![struct s1은 a 뒤와 c 뒤에 빈칸이 세 바이트씩 있어 12바이트이고, struct s2는 b, a, c 순서로 놓여 끝에만 빈칸 두 바이트가 있어 8바이트인 그림](/images/blog/modern-recipes/diagrams/part8-02-padding.svg)

`s1`의 앞쪽 빈칸은 `b`를 4의 배수로 밀기 위한 것입니다. 끝의 빈칸은 배열 때문입니다. 원소가 이어질 때 다음 원소의 `b`도 4의 배수에 놓이려면 구조체 크기가 4의 배수여야 합니다. 큰 필드를 앞에 둔 `s2`는 앞쪽 빈칸이 사라져, 원소 1,000개짜리 배열이면 4,000바이트를 아낍니다. 구조체 자체의 정렬은 가장 까다로운 필드를 따라갑니다. `long long`이 든 `natural_sample`은 8입니다.

순서 바꾸기는 펌웨어 안에서만 쓰는 구조체에 적용합니다. 플래시에 저장했거나 다른 프로그램과 주고받는 구조체의 순서를 바꾸면 옛 데이터를 읽을 수 없습니다. 그런 구조체는 배치를 검사로 묶어 둡니다.

```c title="frame-layout.c"
#include <stddef.h>
#include <stdint.h>

struct frame {
    uint8_t type, flags;
    uint16_t len;
    uint32_t payload;
};
_Static_assert(sizeof(struct frame) == 8, "frame layout drift");
_Static_assert(offsetof(struct frame, len) == 2, "len position");
_Static_assert(offsetof(struct frame, payload) == 4, "payload position");
```

누군가 필드를 끼워 넣으면 빌드가 멈춥니다. 이 검사는 필드의 위치만 봅니다. 바이트 순서나 값이 올바른지는 알려 주지 않으므로, 수신한 바이트를 이 구조체 포인터로 바꿔도 된다는 뜻은 아닙니다. 빈칸을 찾아 주는 `-Wpadded` 경고는 [Embedded C++ 1-05](/blog/embedded/embedded-cpp/part1-05-abi-compatibility)에 예가 있습니다.

### bit-field는 바깥 형식에 쓰지 않는다

프레임의 한 바이트에 3비트 모드와 5비트 채널이 함께 들어 있으면 bit-field로 쓰고 싶어집니다. 하지만 한 단위 안에서 어느 쪽 비트부터 채우는지는 C 표준이 정하지 않고 구현에 맡깁니다(N1570 6.7.2.1절 11항). AAPCS32도 다른 모듈에 공개하는 인터페이스에는 bit-field와 packed 구조체를 허용하지 않습니다. 마스크와 시프트로 쓰면 비트의 자리가 코드에 드러납니다.

```c
uint8_t mode    = wire[1] & 0x07u;      /* bits 2..0 */
uint8_t channel = wire[1] >> 3;         /* bits 7..3 */
```

## 더 큰 정렬이 필요할 때

DMA 장치가 버퍼의 시작 주소를 8의 배수로 요구하는 것처럼, 자연 정렬보다 큰 정렬이 필요할 때가 있습니다. C11에서는 `<stdalign.h>`의 `alignas`로 지정합니다. 어디에 붙이느냐에 따라 뜻이 달라집니다.

```c title="explicit-alignment.c"
#include <stdint.h>
#include <stddef.h>
#include <stdalign.h>

alignas(8) static unsigned char dma_buf[1024];
struct hot {
    alignas(64) uint32_t value;
};
_Static_assert(alignof(struct hot) == 64, "hot alignment");
_Static_assert(sizeof(struct hot) == 64, "hot array stride");
static struct hot hot_slots[2];

void *dma_storage(void) { return dma_buf; }
void *hot_storage(void) { return hot_slots; }

extern void consume_aligned(void *p, size_t n);
void with_local_buffer(void)
{
    alignas(64) unsigned char local[64];
    consume_aligned(local, sizeof local);
}
```

- **변수에 붙이면** 그 변수의 시작 주소만 맞춥니다. `dma_buf`는 8의 배수에서 시작하고, 원소 간격은 여전히 1바이트입니다.
- **필드에 붙이면** 구조체 타입의 정렬이 바뀝니다. `struct hot`은 4바이트 값 하나를 담지만 크기가 64바이트가 되어, 배열의 모든 원소가 64의 배수에 놓입니다. 값마다 캐시 line을 따로 주는 [8-03](/blog/embedded/modern-recipes/part8-03-cache-alignment)의 방법이 이것입니다.
- **지역 변수에 붙이면** 컴파일러가 스택에서 자리를 맞춥니다. AAPCS32가 함수 경계에서 보장하는 스택 정렬은 8바이트뿐이라, 64를 맞추는 명령이 더 들어갑니다.

> ⚠️ 정렬을 맞춰도 지역 버퍼의 수명은 늘어나지 않습니다. `consume_aligned()`는 돌아오기 전에 버퍼를 다 써야 합니다. 비동기 DMA에 `local`을 넘기고 함수를 끝내면, 장치는 이미 다른 함수가 쓰는 스택을 건드립니다.

힙에서 받을 때는 `aligned_alloc()`을 씁니다. `malloc()`은 기본 타입에 맞는 정렬까지만 보장하기 때문입니다. C11은 크기가 정렬의 배수여야 한다고 정하므로(N1570 7.22.3.1절), 64바이트 정렬로 100바이트가 필요하면 128을 요청합니다. 실패하면 `NULL`을 돌려주므로 쓰기 전에 확인하고, 돌려줄 때는 `free()`를 부릅니다.

아래 프로그램으로 네 가지 자리의 주소를 확인합니다.

```c title="align-main.c"
#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>

void *dma_storage(void);
void *hot_storage(void);
void with_local_buffer(void);

static void show(const char *name, const void *p, unsigned align)
{
    printf("%-9s %p  mod %2u = %u\n", name, p, align,
           (unsigned)((uintptr_t)p % align));
}

void consume_aligned(void *p, size_t n)
{
    (void)n;
    show("local", p, 64);
}

int main(void)
{
    void *heap = aligned_alloc(64, 128);    /* 100 rounded up to 128 */
    if (!heap) {
        printf("aligned_alloc failed\n");
        return 1;
    }

    show("dma_buf", dma_storage(), 8);
    show("hot_slots", hot_storage(), 64);
    with_local_buffer();
    show("heap", heap, 64);
    free(heap);
    return 0;
}
```

```bash
build cortex-m4 align -O2 align-main.c explicit-alignment.c
run mps2-an386 align
arm-none-eabi-nm align.elf | grep -E ' (dma_buf|hot_slots)$'
```

```text
dma_buf   0x20000980  mod  8 = 0
hot_slots 0x20000d80  mod 64 = 0
local     0x21ffff80  mod 64 = 0
heap      0x200013c0  mod 64 = 0
20000980 b dma_buf
20000d80 b hot_slots
```

`local`의 주소는 `board.ld`가 정한 16 KB 밖에 있습니다. `rdimon.specs`의 시작 코드가 QEMU에 메모리 배치를 물어(semihosting의 `SYS_HEAPINFO`) 스택을 다시 잡기 때문입니다. 보드용 시작 코드라면 링커 스크립트의 `stack_top`을 씁니다.

전역 변수의 최종 주소는 링커가 정합니다. 그래서 전용 섹션에 버퍼를 모으는 프로젝트라면 실행하지 않고도 마지막 두 줄처럼 `nm`이나 map 파일로 확인할 수 있습니다. 섹션을 원하는 메모리에 놓는 방법은 [Embedded C++ 1-07](/blog/embedded/embedded-cpp/part1-07-linker-scripts)에 있습니다. 정렬이 맞는 것과 DMA가 그 메모리에 닿을 수 있는 것은 별개의 조건입니다.

## 버그를 미리 찾는 방법

도입의 버그는 M4에서 `-O1`로 빌드하는 동안 드러나지 않았습니다. 드러나게 만드는 방법이 네 가지 있고, 각각 잡는 것이 다릅니다.

### 컴파일러 경고

`-Wall -Wextra`만으로는 이 버그에 경고가 나오지 않습니다. `-Wcast-align=strict`를 더합니다.

```bash
arm-none-eabi-gcc -std=c11 -mcpu=cortex-m4 -mthumb -Wall -Wextra \
  -Wcast-align=strict -c main.c
```

```text
main.c: In function 'main':
main.c:21:21: warning: cast increases required alignment of target type [-Wcast-align]
   21 |     save_status(&s, (const struct status *)&rx[1]);     /* the bug */
      |                     ^
```

GCC에서 `=strict`를 붙이면 어떤 CPU용으로 빌드하든 경고합니다. Clang에는 `=strict`가 없습니다. 대신 `-Wcast-align`만으로 PC용 빌드에서도 같은 변환을 경고하므로, 단위 테스트를 Clang으로 빌드한다면 그쪽을 씁니다. 다만 변환이 눈에 보일 때만 잡습니다. 포인터가 `void *`를 거쳐 오면 경고가 없습니다.

packed 구조체의 필드 주소를 꺼내는 실수는 다른 경고가 잡고, 기본으로 켜져 있습니다.

```c title="packed-pointer.c"
#include <stdint.h>

struct __attribute__((packed)) status_wire {
    uint8_t  type;
    uint32_t uptime_ms;
    uint32_t rx_frames;
};

uint32_t *uptime_ptr(struct status_wire *w) { return &w->uptime_ms; }
```

```bash
arm-none-eabi-gcc -std=c11 -mcpu=cortex-m4 -mthumb -c packed-pointer.c
```

```text
packed-pointer.c: In function 'uptime_ptr':
packed-pointer.c:9:54: warning: taking address of packed member of 'struct status_wire' may result in an unaligned pointer value [-Waddress-of-packed-member]
    9 | uint32_t *uptime_ptr(struct status_wire *w) { return &w->uptime_ms; }
      |                                                      ^~~~~~~~~~~~~
```

### UBSan으로 실행하며 찾기

경고가 놓친 것은 실행하면서 찾습니다. UBSan(Undefined Behavior Sanitizer)의 `alignment` 검사는 포인터를 쓰기 직전에 주소를 확인합니다. `status.c`를 PC용 시험 프로그램과 함께 빌드합니다.

```c title="host.c"
#include <stdio.h>
#include "status.h"

int main(void)
{
    static _Alignas(4) uint8_t rx[9] = { 1, 0xE8, 3, 0, 0, 0x2A, 0, 0, 0 };
    struct status s;

    save_status(&s, (const struct status *)&rx[1]);
    printf("uptime %u ms\n", (unsigned)s.uptime_ms);
    return 0;
}
```

```bash
clang -std=c11 -g -O1 -fsanitize=alignment status.c host.c -o host
./host 2>&1 | grep -E 'runtime error|uptime'
```

```text
status.c:5:26: runtime error: member access within misaligned address 0x0001041180c1 for type 'const struct status', which requires 4 byte alignment
status.c:5:26: runtime error: load of misaligned address 0x0001041180c1 for type 'const uint32_t' (aka 'const unsigned int'), which requires 4 byte alignment
status.c:6:26: runtime error: member access within misaligned address 0x0001041180c1 for type 'const struct status', which requires 4 byte alignment
uptime 1000 ms
```

주소는 실행할 때마다 다릅니다. macOS에 기본으로 든 Apple clang은 6행의 `load of misaligned address`까지 네 줄을 냅니다. 값은 맞게 나왔는데도 어긋난 접근을 줄 번호로 알려 줍니다. PC에서 결과가 맞는 것은 아무것도 보장하지 않는다는 뜻이기도 합니다.

보드에서만 도는 코드라면 메시지 대신 멈추게 할 수 있습니다. `-fsanitize-trap`을 더하면 라이브러리 없이 검사만 들어갑니다.

```bash
build cortex-m4 m4-ubsan -O1 -fsanitize=alignment \
  -fsanitize-trap=alignment main.c status.c
run mps2-an386 m4-ubsan
```

```text
HardFault: pc 00000236  r1 2000011d  CFSR 00010000  HFSR 40000000
```

`CFSR`이 이번에는 `0x00010000`, 정의되지 않은 명령을 뜻하는 `UNDEFINSTR`입니다. 검사에 걸리면 일부러 `udf` 명령을 실행하기 때문입니다. `LDR`이 받아 줬을 접근도 이렇게 잡힙니다.

### `UNALIGN_TRP`를 켜고 시험하기

`UNALIGN_TRP`는 이미 빌드된 라이브러리의 접근까지 하드웨어가 검사하게 합니다. 대신 M4용 컴파일러가 어긋난 `LDR`을 일부러 쓴 올바른 코드도 멈춥니다. 고친 코드를 세 가지로 비교하면 알 수 있습니다.

```bash
build cortex-m4 trap-a -O1 -DFIXED -DTRAP main.c status_fixed.c
build cortex-m4 trap-b -O2 -DFIXED -DTRAP main.c status_fixed.c
build cortex-m4 trap-c -O2 -DFIXED -DTRAP -mno-unaligned-access \
  main.c status_fixed.c
for f in trap-a trap-b trap-c; do run mps2-an386 $f; done
```

```text
uptime 1000 ms, frames 42
HardFault: pc 00000238  r1 2000011d  CFSR 01000000  HFSR 40000000
uptime 1000 ms, frames 42
```

`-O2`는 바이트 조립을 `LDR` 하나로 합쳤으므로 스위치를 켜면 멈춥니다. `UNALIGN_TRP`를 쓰는 빌드는 `-mno-unaligned-access`를 함께 써야 합니다. 이 옵션은 직접 컴파일하는 소스에만 적용된다는 점도 주의합니다. Arm GNU Toolchain에 들어 있는 newlib의 `memcpy()`는 M4용으로 이미 빌드되어 있습니다. 그래서 이 글의 8바이트 구조체를 홀수 주소에서 `memcpy()`로 옮기기만 해도, 스위치를 켠 상태에서는 그 안에서 멈춥니다. 4의 배수 주소에서 3바이트만 복사하는 올바른 호출도 마찬가지입니다. 남은 바이트를 옮기는 `LDRH`가 홀수 주소에 걸리기 때문입니다. fault의 `pc`가 `memcpy()` 안이면 버그라고 단정하지 말고, 호출한 쪽이 바이트 포인터를 넘겼는지 먼저 봅니다.

| 방법 | 잡는 것 | 놓치는 것 |
|---|---|---|
| `-Wcast-align=strict` (Clang은 `-Wcast-align`) | 눈에 보이는 포인터 변환 | `void *`를 거친 변환 |
| `-Waddress-of-packed-member` | packed 필드의 주소 꺼내기 | 그 밖의 어긋난 포인터 |
| UBSan `alignment` | 검사를 넣은 코드가 실행한 어긋난 접근 | 실행하지 않은 경로, 검사 없이 빌드한 라이브러리 |
| `UNALIGN_TRP` + `-mno-unaligned-access` | 라이브러리를 포함한 실제 접근 | 실행하지 않은 경로. 올바른 라이브러리 코드도 멈춤 |

하나만 고른다면 `-Wcast-align=strict`를 프로젝트 전체에 켭니다. Clang으로 빌드하는 부분에는 `-Wcast-align`을 씁니다. 만들어진 코드에는 영향이 없고, 이 글의 사건을 첫날에 잡았을 옵션입니다. 다만 버퍼가 실제로 정렬돼 있어도 경고하므로, 경고가 난 변환마다 주소를 누가 보장하는지 확인합니다. 통신 해석 코드는 PC용 단위 테스트에 UBSan까지 켜 두면 경고가 놓친 경로도 잡힙니다.

## 실험 환경 만들기

컴파일러는 newlib이 들어 있는 [Arm GNU Toolchain](https://developer.arm.com/downloads/-/arm-gnu-toolchain-downloads) 14.2.Rel1이고, QEMU는 11.2.0입니다. PC의 UBSan 실험은 Homebrew의 Clang 23.1.8로 했습니다. 파일은 모두 한 디렉터리에 둡니다. M0과 M4가 같은 파일을 씁니다.

```c title="board.h"
#include <stdint.h>

/* The first fault since count was last set to 0. */
struct fault {
    uint32_t count, pc, r1, cfsr, hfsr;
};
extern volatile struct fault fault;

#define REG(a)      (*(volatile uint32_t *)(a))
#define CCR         REG(0xE000ED14)
#define UNALIGN_TRP (1u << 3)
#define CFSR        REG(0xE000ED28)     /* not in ARMv6-M */
#define HFSR        REG(0xE000ED2C)     /* not in ARMv6-M */
#define CPACR       REG(0xE000ED88)
#define MPU_CTRL    REG(0xE000ED94)
#define MPU_RNR     REG(0xE000ED98)
#define MPU_RBAR    REG(0xE000ED9C)
#define MPU_RASR    REG(0xE000EDA0)
```

핸들러는 스택에 저장된 pc를 다음 명령으로 옮기고 돌아갑니다. 실험을 이어 가려는 장치일 뿐이고, 제품에서는 이렇게 fault를 무시하면 안 됩니다. 건너뛴 명령이 읽었어야 할 값이 쓰레기로 남기 때문입니다.

```c title="board.c"
#include "board.h"

extern uint32_t stack_top[];
extern void _start(void);           /* newlib startup code, calls main() */
volatile struct fault fault;

/* Lab only: note the fault, then step over the instruction that caused it. */
__attribute__((used)) static void record_fault(uint32_t *frame)
{
    const uint16_t *insn = (const uint16_t *)frame[6];

    if (fault.count++ == 0) {       /* keep the first one */
        fault.pc = frame[6];
        fault.r1 = frame[1];
#if __ARM_ARCH >= 7
        fault.cfsr = CFSR;
        fault.hfsr = HFSR;
#endif
    }
    frame[6] += (*insn >= 0xE800u) ? 4u : 2u;   /* 32-bit or 16-bit Thumb */
}

__attribute__((naked)) static void HardFault_Handler(void)
{
    __asm volatile("mov r0, sp\n"
                   "ldr r1, =record_fault\n"
                   "bx  r1\n"
                   ".ltorg");
}

static void Reset_Handler(void)
{
#if __ARM_FP
    CPACR |= 0xFu << 20;            /* FPU on */
    __asm volatile("dsb\n isb");
#endif
    _start();
}

__attribute__((section(".vectors"), used))
static void (*const vectors[])(void) = {
    (void (*)(void))stack_top, Reset_Handler,
    HardFault_Handler,              /* NMI, unused here */
    HardFault_Handler,
};
```

```ld title="board.ld"
MEMORY
{
    CODE (rx) : ORIGIN = 0x00000000, LENGTH = 256K
    RAM  (rw) : ORIGIN = 0x20000000, LENGTH = 16K
}
SECTIONS
{
    .vectors   : { KEEP(*(.vectors)) } > CODE
    .text      : { *(.text*) KEEP(*(.init)) KEEP(*(.fini)) *(.rodata*) } > CODE
    .ARM.exidx : { *(.ARM.exidx*) } > CODE
    .data      : { *(.data*) } > RAM
    .bss       : { __bss_start__ = .; *(.bss*) *(COMMON) __bss_end__ = .; } > RAM
    end = .; __end__ = .;
    stack_top = ORIGIN(RAM) + LENGTH(RAM);
}
```

명령별 표를 만든 프로그램입니다. FPU가 없는 M0에서는 앞의 세 명령만 시험합니다.

```c title="probe.c"
#include <stdio.h>
#include "board.h"

static _Alignas(32) uint32_t probe[8];

static void ldrh(void *p) { __asm volatile("ldrh r3, [%0]" :: "l"(p) : "r3"); }
static void ldr(void *p)  { __asm volatile("ldr r3, [%0]" :: "l"(p) : "r3"); }
static void ldm(void *p)
{
    __asm volatile("ldmia %0!, {r2, r3}" : "+l"(p) :: "r2", "r3");
}
#if __ARM_ARCH >= 7
static void ldrd(void *p)
{
    __asm volatile("ldrd r2, r3, [%0]" :: "r"(p) : "r2", "r3");
}
static void ldrex(void *p)
{
    __asm volatile("ldrex r3, [%0]\n clrex" :: "r"(p) : "r3");
}
static void vldr(void *p) { __asm volatile("vldr s0, [%0]" :: "r"(p) : "s0"); }
#endif

static const struct { const char *name; void (*load)(void *); } insn[] = {
    { "LDRH", ldrh }, { "LDR", ldr }, { "LDM", ldm },
#if __ARM_ARCH >= 7
    { "LDRD", ldrd }, { "LDREX", ldrex }, { "VLDR", vldr },
#endif
};

static void table(const char *title)
{
    static const uint8_t offset[] = { 1, 2, 4 };

    printf("%-14s     +1     +2     +4\n", title);
    for (unsigned i = 0; i < sizeof insn / sizeof insn[0]; i++) {
        printf("  %-12s", insn[i].name);
        for (unsigned k = 0; k < 3; k++) {
            fault.count = 0;
            insn[i].load((uint8_t *)probe + offset[k]);
            printf("  %5s", fault.count ? "FAULT" : "ok");
        }
        printf("\n");
    }
}

int main(void)
{
    table("Normal");
#if __ARM_ARCH >= 7
    CCR |= UNALIGN_TRP;
    __asm volatile("dsb\n isb");
    table("UNALIGN_TRP=1");
    CCR &= ~UNALIGN_TRP;

    MPU_RNR  = 0;                   /* region 0 covers probe[], 32 bytes */
    MPU_RBAR = (uint32_t)probe;
    MPU_RASR = 3u << 24 | 1u << 16  /* read/write; TEX=0 C=0 B=1: Device */
             | 4u << 1 | 1u;        /* size 2^(4+1); region on */
    MPU_CTRL = 1u << 2 | 1u;        /* default map elsewhere; MPU on */
    __asm volatile("dsb\n isb");
    table("Device");
#endif
    return 0;
}
```

본문에서 쓴 셸 함수 세 개입니다. 셸에 붙여 넣습니다.

```bash
build() {   # build <cpu> <name> [options and sources]
  local cpu=$1 out=$2; shift 2
  arm-none-eabi-gcc -std=c11 -g -mcpu=$cpu -mthumb -Wall -Wextra "$@" board.c \
    --specs=rdimon.specs -T board.ld -o $out.elf
}
run() {     # run <machine> <name>
  qemu-system-arm -M $1 -nographic -semihosting -kernel $2.elf
}
dis() {     # dis <file> <function>
  arm-none-eabi-objdump -d --no-show-raw-insn --disassemble=$2 $1 |
    sed -n '/>:$/,/^$/p' | sed '/^$/d'
}
```

이 링커 스크립트는 QEMU가 ELF의 `.data`를 RAM에 바로 올려 주는 것을 이용합니다. 실제 보드에서는 플래시에서 RAM으로 복사하는 시작 코드가 필요합니다([3-06](/blog/embedded/modern-recipes/part3-06-startup-code)).

## 정리

- 어긋난 접근의 결과는 명령이 정합니다. M4는 `LDR`과 `LDRH`만 받아 주고, M0은 아무것도 받아 주지 않습니다.
- `-O2`는 `LDR` 두 개를 `LDRD` 하나로 합칠 수 있습니다. 몇 달 동안 잘 돌았다는 사실은 포인터 변환이 옳다는 증거가 아닙니다.
- `CFSR`이 `0x01000000`이면 pc의 명령을 찾고, 그 명령이 쓴 주소의 끝자리를 봅니다. 고칠 곳은 어긋난 포인터를 만든 쪽입니다.
- 바깥에서 온 바이트는 바이트 조립으로 읽습니다. M4용 GCC는 `-O2`와 `-Os`에서 이것을 `LDR` 하나로 줄입니다.
- 구조체의 빈칸은 같은 규칙을 컴파일러가 대신 지킨 흔적입니다. 큰 필드를 앞에 두면 줄어듭니다.
- 어긋난 레지스터 접근은 QEMU에서 통과해도 M7에서는 fault입니다.

다음 편은 **Cache Line Alignment**입니다. 이 글의 `alignas(64)`를 여러 코어와 DMA가 함께 쓰는 데이터에 적용합니다.

## 관련 항목

- [8-01: 동적 메모리](/blog/embedded/modern-recipes/part8-01-dynamic-memory) — 이전 편. 고정 크기 pool과 arena에서 정렬을 지키며 메모리를 나누는 방법
- [8-03: Cache Line Alignment](/blog/embedded/modern-recipes/part8-03-cache-alignment) — 배열 원소의 간격과 캐시 line을 맞추는 방법
- [10-04: HardFault 분석](/blog/embedded/modern-recipes/part10-04-hardfault-analysis) — 정렬 말고 다른 원인의 fault를 스택 프레임과 `CFSR`로 가려내는 절차
- [9-09: False sharing 해결](/blog/embedded/modern-recipes/part9-09-false-sharing) — 원소 간격을 얼마나 띄울지 측정으로 정하는 방법
- [Embedded C++ 1-05: ABI 호환성](/blog/embedded/embedded-cpp/part1-05-abi-compatibility) — C와 C++가 함께 쓰는 헤더에서 구조체 배치를 맞추는 방법

## 1차 자료

- [ARMv7-M Architecture Reference Manual, DDI 0403E.e](https://documentation-service.arm.com/static/606dc36485368c4c2b1bf62f): A3.2.1절의 명령별 정렬 규칙, A3.5.7절의 Device 메모리 제한, B3.2.8절 `CCR`, B3.2.15절 `CFSR`입니다.
- [ARMv6-M Architecture Reference Manual, DDI 0419E](https://documentation-service.arm.com/static/5f8ff05ef86e16515cdbf826): A3.2절의 정렬 규칙과 B3.2.8절 `CCR`입니다.
- [Cortex-M7 TRM r1p2, DDI 0489F](https://documentation-service.arm.com/static/5e906dc68259fe2368e2abbe): 어긋난 접근을 나누는 방식(2.4.2절)과 Device 메모리의 UsageFault(5.5.6절, 5.8.1절)입니다.
- [Cortex-M4 TRM r0p1, 100166_0001](https://developer.arm.com/documentation/100166/0001/): 3.3.3절의 읽기·쓰기 cycle 수입니다.
- [AAPCS32 2025Q4](https://github.com/ARM-software/abi-aa/blob/2025Q4/aapcs32/aapcs32.rst): 기본 타입의 크기와 정렬, 구조체 배치, 스택 정렬, bit-field입니다.
- [C11 초안 N1570](https://www.open-std.org/jtc1/sc22/wg14/www/docs/n1570.pdf): 6.2.8절 정렬, 6.3.2.3절 포인터 변환, 6.7.2.1절 bit-field, 6.7.5절 `_Alignas`, 7.22.3절 메모리 할당입니다.
- [GCC 14.2 Arm 옵션](https://gcc.gnu.org/onlinedocs/gcc-14.2.0/gcc/ARM-Options.html), [경고 옵션](https://gcc.gnu.org/onlinedocs/gcc-14.2.0/gcc/Warning-Options.html), [검사 옵션](https://gcc.gnu.org/onlinedocs/gcc-14.2.0/gcc/Instrumentation-Options.html), [타입 속성](https://gcc.gnu.org/onlinedocs/gcc-14.2.0/gcc/Common-Type-Attributes.html): `-munaligned-access`, `-Wcast-align`, `-fsanitize=alignment`, `packed`의 정의입니다.
