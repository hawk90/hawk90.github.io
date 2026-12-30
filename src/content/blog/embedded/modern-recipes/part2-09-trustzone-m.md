---
title: "ARM TrustZone-M 기초 — Secure/Non-Secure·NSC·MPC"
slug: "embedded/modern-recipes/part2-09-trustzone-m"
date: 2026-04-11T09:21:00
description: "TrustZone-M이 켜진 Cortex-M33에서 Secure 코드가 Non-secure 앱을 처음 시작시키는 순서를 따라갑니다. 넘어가자마자 SecureFault가 나거나 인터럽트가 오지 않을 때, 빠뜨린 곳이 어디인지 값으로 찾습니다."
series: "Modern Embedded Recipes"
seriesOrder: 21
tags: [recipes, arm, trustzone]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **TrustZone이 켜진 칩은 모든 주소와 인터럽트가 Secure인 상태로 깨어납니다.** 애플리케이션을 Non-secure에서 돌리려면 메모리, 함수 입구, 인터럽트를 Secure 코드가 하나씩 열어 줘야 합니다. 하나를 빠뜨리면 빠뜨린 곳마다 다른 증상이 나옵니다.

## 어떤 상황에서 쓰나

잘 돌던 애플리케이션이 있습니다. 새 보드는 Cortex-M33이고, 키와 서명 코드는 떼어서 따로 보호하기로 했습니다. 칩의 TrustZone을 켜고 이미지를 둘로 나눴습니다. 그런데 작은 Secure 코드가 애플리케이션으로 넘어가는 순간 **SecureFault가 나고 멈춥니다.** 애플리케이션은 첫 줄도 실행하지 못했습니다.

애플리케이션의 버그가 아닙니다. 그 코드가 놓인 메모리가 아직 Secure여서, 읽고 실행할 권한이 없는 것입니다. 이 글은 QEMU의 `mps2-an505` 보드에서 두 이미지를 만들어 넘어가는 데까지 가고, 막힐 때 무엇을 읽어 원인을 찾는지 정리합니다.

경계가 선 다음의 문제는 다른 글에 있습니다. 경계를 공격해 보는 것은 [Embedded Security Ch 4](/blog/embedded/embedded-security/chapter04-trustzone), 키 저장까지 갖춘 펌웨어를 가져다 쓰는 것은 [12-12의 TF-M](/blog/embedded/modern-recipes/part12-12-tfm-trustzone)입니다.

## 두 상태와 세 가지 메모리

코어는 하나이고, 어느 순간에나 Secure와 Non-secure 가운데 한 상태로 돕니다. 메모리에는 주소마다 성격이 있습니다.

| 메모리 | Non-secure 코드가 하면 |
|---|---|
| Non-secure | 읽고 쓰고 실행할 수 있음 |
| Secure | SecureFault |
| NSC(Non-secure Callable) | `SG`(Secure Gateway) 명령이 있는 자리로 뛰어드는 것만 됨 |

NSC는 Secure 메모리에 낸 문입니다. 문이 아닌 벽으로 들어갈 수는 없습니다.

![Non-secure 코드가 메모리를 읽으면 CPU 안의 SAU와 IDAU, 메모리 앞의 MPC를 차례로 지난다. 앞에서 막히면 SecureFault, 뒤에서 막히면 0이나 버스 오류가 난다. 함수 호출은 NSC의 SG를 거쳐 Secure 함수로 간다](/images/blog/modern-recipes/diagrams/part2-09-gates.svg)

메모리에 닿는 길에는 검사가 **두 번** 있습니다.

첫째는 CPU 안입니다. IDAU(Implementation Defined Attribution Unit)는 칩을 만들 때 정해진 지도이고, SAU(Security Attribution Unit)는 Secure 코드가 적는 지도입니다. 둘이 다르면 **더 엄격한 쪽**이 이깁니다. SAU를 켜기 전에는 모든 주소가 Secure입니다.

둘째는 메모리 앞입니다. AN505에서는 MPC(Memory Protection Controller)가 메모리를 블록으로 나눠 블록마다 Secure인지를 따로 기억합니다. SAU에서 열었어도 여기서 닫혀 있으면 데이터가 나오지 않습니다. 이름은 칩마다 다릅니다. STM32L5는 SRAM 앞의 MPCBB(Block-Based MPC)가 이 일을 합니다.

같은 메모리가 주소 두 개로 보이는 것도 처음에는 헷갈립니다. AN505에서 `0x10000000`과 `0x00000000`은 같은 SRAM입니다. 앞은 Secure로 부르는 주소, 뒤는 Non-secure로 부르는 주소입니다. 이 글은 메모리를 반으로 나눠 이렇게 씁니다.

| 용도 | 주소 | SAU | MPC |
|---|---|---|---|
| Secure 코드 | `0x10000000`부터 | 그대로 둠(Secure) | Secure |
| 문(NSC) | `0x100F0000`부터 | 구역 2, NSC | Secure |
| Secure RAM | `0x38000000`부터 1 MB | 그대로 둠(Secure) | Secure |
| Non-secure 코드 | `0x00100000`부터 1 MB | 구역 0 | Non-secure |
| Non-secure RAM | `0x28100000`부터 1 MB | 구역 1 | Non-secure |

## Secure 쪽: 열고 넘어가기

`main()`을 위에서 아래로 읽으면 순서가 보입니다. 메모리 앞을 열고, SAU를 적고, 애플리케이션의 벡터 테이블과 스택을 알려 준 다음 넘어갑니다.

```c title="secure.c"
#include <arm_cmse.h>
#include "an505.h"                                 /* includes core_cm33.h */
#define MPC_SSRAM1 0x58007000UL
#define MPC_SSRAM2 0x58008000UL
#define NSCCFG     (*(volatile uint32_t *)0x50080014UL)
#define REG(b, o)  (*(volatile uint32_t *)((b) + (o)))

/* open [off, off+len) of one memory; both must be multiples of 32 blocks */
static void mpc_set_ns(uint32_t mpc, uint32_t off, uint32_t len) {
    uint32_t blk = 1u << ((REG(mpc, 0x14) & 0xF) + 5);   /* BLK_CFG: block size */
    REG(mpc, 0x00) |= 1u << 8;                     /* CTRL: step the index by itself */
    REG(mpc, 0x18) = off / blk / 32;               /* BLK_IDX: first word */
    for (uint32_t w = 0; w < len / blk / 32; w++)
        REG(mpc, 0x1C) = 0xFFFFFFFFu;              /* BLK_LUT: 1 = Non-secure */
}

static void setup_sau(void) {
    /* RLAR holds the start of the last 32-byte unit */
    SAU->RNR = 0;                                  /* Non-secure code */
    SAU->RBAR = 0x00100000;
    SAU->RLAR = 0x001FFFE0 | SAU_RLAR_ENABLE_Msk;
    SAU->RNR = 1;                                  /* Non-secure RAM */
    SAU->RBAR = 0x28100000;
    SAU->RLAR = 0x281FFFE0 | SAU_RLAR_ENABLE_Msk;
    SAU->RNR = 2;                                  /* the door: NSC */
    SAU->RBAR = 0x100F0000;
    SAU->RLAR = 0x100FFFE0 | SAU_RLAR_NSC_Msk | SAU_RLAR_ENABLE_Msk;
    SAU->CTRL = SAU_CTRL_ENABLE_Msk;
    __DSB(); __ISB();
}

int main(void) {
    mpc_set_ns(MPC_SSRAM1, 0x00100000, 0x00100000);
    mpc_set_ns(MPC_SSRAM2, 0x00100000, 0x00100000);
    NSCCFG = 1;                                    /* the IDAU allows NSC in code */
    setup_sau();
    SCB->SHCSR |= SCB_SHCSR_SECUREFAULTENA_Msk;

    const uint32_t *ns_vec = (const uint32_t *)0x00100000;
    SCB_NS->VTOR = 0x00100000;
    __TZ_set_MSP_NS(ns_vec[0]);
    typedef void (*ns_func_t)(void) __attribute__((cmse_nonsecure_call));
    ns_func_t ns_reset = (ns_func_t)cmse_nsfptr_create(ns_vec[1]);
    ns_reset();
    return 1;
}
```

네 곳을 눈여겨봅니다.

- `CTRL`의 비트 8을 켜면 `BLK_LUT`에 쓸 때마다 다음 칸으로 넘어갑니다. SSE-200 TRM(문서 101104)의 리셋값은 0인데 QEMU는 켜진 채 시작합니다. **QEMU에서만 시험하면 이 줄을 빠뜨린 것을 모릅니다.**
- 스택 포인터와 `VTOR`은 Secure용과 Non-secure용이 **따로 있습니다.** `SCB_NS`와 `__TZ_set_MSP_NS()`는 Secure 코드가 Non-secure 쪽 것을 고치는 방법입니다. `SCB->VTOR`에 쓰면 자기 벡터 테이블이 바뀝니다.
- `ns_vec[1]`은 벡터 테이블의 둘째 칸에 **적힌 값**입니다. 그 칸의 주소로 뛰면 데이터를 명령으로 실행합니다.
- `cmse_nonsecure_call`을 붙인 함수 포인터로 불러야 컴파일러가 `BLXNS`로 상태를 바꾸고, 부르기 전에 레지스터에 남은 Secure 값을 지웁니다. 보통 포인터로 부르면 Secure 상태로 Non-secure 메모리를 실행하려 한 것이 되어 막힙니다.

## 문 만들기: Non-secure가 부를 함수

Secure 함수에 `cmse_nonsecure_entry`를 붙이고 `-mcmse`로 컴파일합니다.

```c
static const int secret_key = 7;
/* entry function: the veneer with SG goes to .gnu.sgstubs (NSC) */
__attribute__((cmse_nonsecure_entry))
int secure_compute(int x) {
    return x * 2 + secret_key;
}
```

링커는 함수마다 작은 입구(veneer)를 만들어 NSC에 모읍니다. 실제로 생긴 코드입니다.

```text
100f0000 <secure_compute>:
100f0000:	e97f e97f 	sg
100f0004:	f710 b8de 	b.w	100001c4 <__acle_se_secure_compute>
100001c4 <__acle_se_secure_compute>:
100001c4:	0040      	lsls	r0, r0, #1
100001c6:	3007      	adds	r0, #7
100001c8:	4671      	mov	r1, lr
100001ca:	4672      	mov	r2, lr
100001cc:	4673      	mov	r3, lr
100001ce:	46f4      	mov	ip, lr
100001d0:	f38e 8c00 	msr	CPSR_fs, lr
100001d4:	4774      	bxns	lr
```

문에는 명령 둘뿐입니다. `sg`가 상태를 Secure로 바꾸고 본체로 뜁니다. 본체 끝에서는 `r1`부터 `r3`까지와 `ip`를 덮어쓴 뒤 `bxns`로 돌아갑니다. 계산하다 남은 값을 Non-secure가 보지 못하게 하려는 것입니다. 어셈블리로 직접 쓴 함수라면 이 청소도 직접 해야 합니다.

Non-secure 쪽에서는 보통 함수처럼 부릅니다. 이어서 일부러 Secure RAM을 읽어 봅니다. `puthex()`는 이름과 값을 찍는 보조 함수입니다.

```c
#include <stdint.h>
void puts_(const char *); void puthex(const char *, uint32_t);
extern int secure_compute(int x);     /* from the Secure import library */
int main(void) {
    int result = secure_compute(10);  /* BL to the veneer in NSC, SG switches to Secure */
    puthex("NS: secure_compute(10) = ", (uint32_t)result);
    puts_("NS: reading Secure RAM 0x38000000 ...\n");
    volatile uint32_t v = *(volatile uint32_t *)0x38000000;
    (void)v;
    return 0;
}
```

## 빌드하고 돌리기

이미지는 두 개입니다. Secure를 먼저 링크하면 문의 주소만 담은 `secure_lib.o`가 나오고, Non-secure를 링크할 때 이것을 넣습니다. **Secure를 다시 빌드해 문의 주소가 바뀌면 Non-secure도 다시 링크해야 합니다.** `--section-start`는 문이 놓일 자리를 정합니다. 링커 스크립트에서 영역만 지정했을 때는 GNU ld 2.47이 `no address assigned to the veneers output section .gnu.sgstubs`로 멈췄습니다. Secure에만 있는 `-lgcc`는 `cmse_nonsecure_call`로 부를 때 쓰는 `__gnu_cmse_nonsecure_call`을 가져옵니다.

```bash
F="-mcpu=cortex-m33 -mthumb -mfloat-abi=soft -ffreestanding -O1 -g -I. -ICMSIS_5/CMSIS/Core/Include -nostdlib"
# Secure image + import library for the NS side
arm-none-eabi-gcc $F -mcmse -T s.ld \
    -Wl,--cmse-implib,--out-implib=secure_lib.o,--section-start=.gnu.sgstubs=0x100F0000 \
    harness/startup.c harness/semi.c secure.c -lgcc -o secure.elf
# Non-secure image linked against the import library
arm-none-eabi-gcc $F -T ns.ld harness/startup.c harness/semi.c nonsecure.c secure_lib.o -o nonsecure.elf

qemu-system-arm -M mps2-an505 -nographic -monitor none -serial none \
  -semihosting-config enable=on,target=native,userspace=on \
  -kernel secure.elf -device loader,file=nonsecure.elf
```

GCC 16.2.0, CMSIS 5.9.0, QEMU 11.1.3입니다. 시작 코드와 링커 스크립트, `an505.h`는 여기 싣지 않았습니다. [Embedded Security Ch 4 끝의 코드](/blog/embedded/embedded-security/chapter04-trustzone#전체-코드로-재현하기)가 같은 메모리 배치를 쓰므로 `an505.h`, `s.ld`, `ns.ld`, `startup_s.c`, `startup_ns.c`, `semi.c`를 그대로 가져올 수 있습니다. 그때는 이 글의 `main`을 `secure_main`과 `ns_main`으로, `puts_`와 `puthex`를 `s_puts`와 `s_puthex`로 바꿉니다. 이렇게 바꾼 것은 빌드까지 확인했습니다. 아래 출력은 이 글의 코드에 확인용 출력을 더해 돌린 것입니다.

```text
SAU_TYPE.SREGION = 0x00000008
MPU_TYPE (S).DREGION = 0x00000008
MPU_TYPE (NS).DREGION = 0x00000008
SSRAM1 MPC CTRL at reset = 0x00000100
SSRAM1 MPC block size = 0x00000400
cmse_TT(secure_compute).S = 0x00000001
NS vec[0] (MSP_NS) = 0x28200000
NS vec[1] (Reset)  = 0x001000C3
S: jumping to NS reset
NS: secure_compute(10) = 0x0000001B
NS: reading Secure RAM 0x38000000 ...
SecureFault SFSR = 0x00000008
  SFAR = 0x00000000
```

마지막 네 줄을 봅니다. `10 * 2 + 7`인 27(`0x1B`)을 문을 거쳐 받았고, Secure RAM은 읽지 못하고 SecureFault가 났습니다. 실제 칩이라면 `SFAR`(Secure Fault Address Register)에 읽으려던 `0x38000000`이 남아야 합니다. QEMU의 이 경로는 채우지 않습니다.

그런데 이 문은 안전할까요? Non-secure가 `secure_compute(0)`을 부르면 `secret_key`가 그대로 나옵니다. 하드웨어는 문으로 들어왔는지만 봅니다. **무엇을 내보낼지는 함수가 정합니다.** 포인터를 받는 함수는 더 조심해야 하며, 그 공격과 방어는 [Embedded Security Ch 4](/blog/embedded/embedded-security/chapter04-trustzone#시도-3--심부름꾼-속이기-confused-deputy)에 있습니다.

## 넘어가자마자 멈출 때

SecureFault 핸들러에서 `SCB->SFSR`(Secure Fault Status Register)을 읽습니다. 핸들러는 Secure 벡터 테이블의 7번입니다. 앞에서 가져온 `startup_s.c`의 `SecureFault_Handler()`가 그 예입니다. `SECUREFAULTENA`를 켜지 않으면 Secure HardFault로 오지만 `SFSR`은 똑같이 남습니다.

| `SFSR`의 비트 | 뜻 | 먼저 볼 곳 |
|---|---|---|
| `0x01` `INVEP` | Non-secure가 문이 아닌 Secure 주소로 뛰었음 | 넘어갈 때라면 `ns_vec[1]`의 값과 그 주소의 SAU 구역. 호출이라면 문의 SAU 구역과 `NSCCFG` |
| `0x08` `AUVIOL` | Non-secure가 Secure 주소를 읽거나 씀 | 그 주소의 SAU 구역. 스택이나 주변장치 주소가 빠지지 않았는지 |
| `0x10` `INVTRAN` | Secure가 상태를 바꾸지 않고 Non-secure를 실행함 | `cmse_nonsecure_call`을 붙였는지 |
| `0x40` `SFARVALID` | `SFAR`의 주소를 믿어도 됨 | `SFAR` |

여러 비트가 함께 켜질 수 있고, 1을 써서 지울 때까지 남습니다.

### MPC가 닫혀 있으면 엉뚱한 증상이 나옵니다

SAU가 막으면 바로 SecureFault가 납니다. MPC가 막으면 다릅니다. 설정에 따라 버스 오류가 나거나, **아무 오류 없이 0이 읽힙니다.**

이 예제를 만들 때 실제로 걸렸습니다. `BLK_LUT`의 엉뚱한 칸에 써서 Non-secure 메모리가 닫힌 채였습니다. `ns_vec[0]`과 `ns_vec[1]`이 모두 0으로 읽혔고, 0번지로 뛰어 `SFSR`은 `0x49`, 즉 `SFARVALID`(`0x40`), `AUVIOL`(`0x08`), `INVEP`(`0x01`)였습니다. `INVEP`만 보면 문을 의심하게 되지만, 원인은 읽은 값이 0이라는 데 있었습니다.

그래서 뛰기 전에 확인합니다. `main()`에서 `setup_sau()` 다음, `SCB_NS->VTOR`을 쓰기 전에 아래 함수를 부르고, 0이 아니면 넘어가지 않고 그 값을 찍습니다. `cmse_TT()`는 그 주소를 SAU와 IDAU가 어떻게 보는지 묻는 함수입니다. MPC는 여기 나오지 않으므로 값도 함께 봅니다.

```c
/* call after setup_sau(), before touching MSP_NS: 0 means "go" */
static int ns_image_problem(const uint32_t *vec) {
    if (cmse_TT((void *)vec).flags.secure) return 1;     /* SAU or IDAU still says Secure */
    uint32_t sp = vec[0], reset = vec[1];
    if (sp == 0 && reset == 0) return 2;                 /* MPC closed, or nothing there */
    if (sp <= 0x28100000 || sp > 0x28200000 || (sp & 7)) return 3;
    if (!(reset & 1) || reset < 0x00100000 || reset > 0x001FFFFF) return 4;
    volatile uint32_t *top = (volatile uint32_t *)(sp - 4);
    if (cmse_TT((void *)top).flags.secure) return 5;     /* RAM: SAU still closed */
    *top = 0x5AA5A55Au;
    if (*top != 0x5AA5A55Au) return 5;                   /* RAM: MPC still closed */
    return 0;
}
```

| 답 | 뜻 | 고칠 곳 |
|---:|---|---|
| 1 | SAU나 IDAU가 Secure라고 함 | SAU 구역의 시작과 끝, `CTRL`의 `ENABLE` |
| 2 | 둘 다 0 | MPC. 아니면 Non-secure 이미지를 굽지 않음 |
| 3 | 스택 주소가 Non-secure RAM 밖 | Non-secure의 링커 스크립트 |
| 4 | 시작 주소가 이상함 | 이미지를 구운 위치. 지운 플래시라면 `0xFFFFFFFF`로 읽혀 3에서 걸림 |
| 5 | 스택이 놓일 RAM에 쓴 값이 돌아오지 않음 | RAM 쪽 SAU 구역과 MPC |

QEMU에서 여는 줄을 하나씩 빼고 돌렸습니다. 코드 쪽 MPC를 빼면 2, RAM 쪽 MPC나 SAU 구역을 빼면 5가 나왔습니다. RAM 쪽 MPC만 빠뜨린 채 그냥 넘어가면 애플리케이션이 조금 돌다가 `0x01`로 멈춰 더 헷갈립니다. MPC가 버스 오류를 내도록 설정했다면 2나 5가 나오기 전에 읽거나 쓰는 줄에서 BusFault가 납니다. 범위의 숫자는 자기 메모리 배치로 바꿉니다.

### 문을 거치지 않으면

Non-secure 쪽에서 `secure_compute`의 문 대신 본체를 부르게 바꿔 돌렸습니다.

```text
NS: calling the Secure body directly, bypassing the SG veneer
SecureFault SFSR = 0x00000001
  SFAR = 0x00000000
```

공격이 아니어도 같은 증상이 납니다. 문의 SAU 구역이나 `NSCCFG = 1` 줄을 빼고 돌리니, 둘 다 문을 부르는 순간 `SFSR`이 `0x00000001`이었습니다.

`cmse_nonsecure_entry`를 빠뜨린 실수는 여기까지 오지 않습니다. 문이 생기지 않아 Secure를 링크할 때 `no symbol found for import library`로 멈춥니다. 속성은 붙였는데 그 파일을 `-mcmse` 없이 컴파일해도 같은 곳에서 멈추고, 그 전에 이 경고가 나옵니다.

```text
nomcmse.c:2:1: warning: 'cmse_nonsecure_entry' attribute ignored without '-mcmse' option [-Wattributes]
```

가장 조용한 실수는 옛 `secure_lib.o`입니다. Secure에 함수를 더하면 문의 순서가 바뀔 수 있습니다. 이때 Non-secure를 다시 링크하지 않으면 옛 주소에 **다른 함수의 문**이 있습니다. 이렇게 만들어 돌리니 fault 없이 엉뚱한 함수가 불려, `secure_compute(10)`이 27 대신 10을 돌려줬습니다.

## 넘어갔는데 인터럽트가 오지 않을 때

애플리케이션이 돌고 `printf`도 나옵니다. 그런데 UART 인터럽트가 오지 않습니다. `NVIC_EnableIRQ()`를 분명히 불렀는데 바로 다음 줄에서 `ISER`를 읽으면 0입니다.

장치 인터럽트도 **리셋 뒤에는 모두 Secure 것**입니다. 어느 쪽 것인지는 `NVIC->ITNS`(Interrupt Target Non-secure)의 비트가 정하고, 리셋값은 0입니다. Secure 것인 인터럽트의 허용 비트를 Non-secure가 건드리면 쓴 값은 버려지고 0으로 읽힙니다. 오류는 나지 않습니다([Cortex-M33 TRM](https://developer.arm.com/documentation/100230/latest/)의 NVIC 절).

그래서 넘어가기 전에 Secure 쪽에서 넘겨줍니다. FPU(Floating-Point Unit)도 마찬가지입니다. `NSACR`의 리셋값이 0이라, 넘기지 않으면 Non-secure의 첫 `float` 계산이 Secure 쪽의 UsageFault(`NOCP`)로 끝납니다. Secure에서 UsageFault를 켜지 않았다면 Secure HardFault로 오고, `SCB->CFSR`에 `NOCP`가 남습니다.

```c
static void give_to_ns(IRQn_Type irq) {
    NVIC_DisableIRQ(irq);
    NVIC_ClearPendingIRQ(irq);
    NVIC_SetTargetState(irq);            /* ITNS bit = 1: this interrupt is Non-secure */
}

static void give_fpu_to_ns(void) {
    SCB->CPACR |= 0xFu << 20;            /* Secure side first: CP10, CP11 */
    SCB->NSACR |= SCB_NSACR_CP10_Msk | SCB_NSACR_CP11_Msk;
    __DSB(); __ISB();
}
```

애플리케이션은 평소대로 `SCB->CPACR`에서 FPU를 켭니다. 이 두 함수는 빌드만 했고 실행하지 않았습니다. TF-M v2.1.0은 [STM32L5에서](https://github.com/TrustedFirmware-M/trusted-firmware-m/blob/TF-Mv2.1.0/platform/ext/target/stm/common/stm32l5xx/secure/target_cfg.c#L75-L83) 먼저 모든 인터럽트를 Non-secure로 넘깁니다. 어느 쪽이든 키를 다루는 장치의 인터럽트는 Secure에 남깁니다.

주변장치의 레지스터도 메모리와 같은 두 관문을 지납니다. SAU에 주변장치의 Non-secure 주소 구역을 넣고, 칩의 주변장치 보안 설정에서 그 장치를 엽니다. AN505에서는 PPC(Peripheral Protection Controller), STM32L5에서는 GTZC(Global TrustZone Controller)가 맡습니다.

우선순위도 봅니다. 기본으로는 우선순위가 0인 Non-secure 인터럽트가 우선순위 `0x40`인 Secure 인터럽트보다 앞섭니다. 애플리케이션이 Secure 작업을 계속 끊게 두고 싶지 않다면 `AIRCR`의 `PRIS`를 켭니다. 그러면 Non-secure의 우선순위는 절반으로 나눈 뒤 `0x80`을 더해 비교하므로, 0이 `0x80`이 되어 뒤로 밀립니다.

## 실제 칩으로 옮길 때

QEMU에서 된 코드는 순서를 확인해 줄 뿐입니다. 칩에서는 다음을 데이터시트와 참조 매뉴얼에서 찾습니다.

| 찾을 것 | 이 글의 AN505 | STM32L5의 예 |
|---|---|---|
| TrustZone을 켜는 곳 | 설정할 것 없음 | 옵션 바이트 `TZEN` |
| SRAM 앞의 검사 | MPC | GTZC의 MPCBB |
| 플래시의 Secure 구역 | 플래시 없이 SRAM에서 실행 | 옵션 바이트 `SECWM` |
| 주변장치 앞의 검사 | PPC | GTZC의 TZSC |
| SAU 구역 수 | 8 | `SAU->TYPE`으로 읽음 |

> ⚠️ 옵션 바이트를 바꾸기 전에 되돌리는 절차부터 읽습니다. 옵션 바이트는 전원을 꺼도 남습니다. TF-M이 STM32용으로 [`regression.sh`](https://github.com/TrustedFirmware-M/trusted-firmware-m/blob/TF-Mv2.1.0/platform/ext/target/stm/common/scripts/regression.sh)를 따로 두는 이유이기도 하고, 이 스크립트는 플래시를 모두 지웁니다.

구역 수는 설계에 영향을 줍니다. Cortex-M33은 SAU 구역이 없거나, 4개이거나, 8개일 수 있습니다. 코드, RAM, 문, 주변장치만 열어도 넷이므로 Non-secure 메모리를 여러 조각으로 흩어 놓지 않는 편이 좋습니다.

문을 지나는 데 걸리는 시간은 여기 싣지 않았습니다. QEMU로는 잴 수 없고 TRM에도 없습니다. 자주 부르는 함수라면 보드에서 [`DWT_CYCCNT`](/blog/embedded/modern-recipes/part4-06-systick-timer)로 호출 앞뒤를 재고, 너무 느리면 여러 번 부르는 대신 한 번에 묶어 부탁합니다.

## 정리

넘어가기 전에 Secure 코드가 여는 것을 순서대로 적으면 이렇습니다.

1. 메모리 앞의 검사(MPC)에서 Non-secure의 코드와 RAM을 엽니다.
2. SAU에 코드, RAM, 주변장치, 문을 적고 켭니다.
3. 인터럽트와 FPU를 넘깁니다.
4. 벡터 테이블의 두 값을 확인하고 `VTOR`와 `MSP`를 정한 뒤 넘어갑니다.

멈추면 `SFSR`을, 읽은 값이 0이면 MPC를, 인터럽트가 조용하면 `ITNS`를 봅니다.

## 다음 편

SAU를 켠 뒤에 `__DSB(); __ISB();`가 있었습니다. [2-10: Memory Barrier 실전](/blog/embedded/modern-recipes/part2-10-memory-barrier)에서는 이 명령을 언제, 왜 넣는지 다룹니다.

## 관련 항목

- [2-04: Cortex-M 예외 처리](/blog/embedded/modern-recipes/part2-04-cortex-m-exceptions) — 벡터 테이블과 우선순위의 기본
- [2-05: 메모리 맵](/blog/embedded/modern-recipes/part2-05-arm-memory-map) — fault가 난 주소로 원인을 좁히는 방법
- [Practical RTOS Internals 4-11](/blog/embedded/rtos/practical-internals/part4-11-trustzone-tfm) — RTOS의 태스크마다 Secure 스택을 따로 두는 방법
