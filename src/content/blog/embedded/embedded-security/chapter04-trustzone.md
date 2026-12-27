---
title: "ARM TrustZone 분석 — Cortex-A·Cortex-M 격리 메커니즘"
slug: "embedded/embedded-security/chapter04-trustzone"
date: 2026-05-21T09:04:00
description: "키를 Secure 쪽에 옮겨도 Non-secure 앱의 버그 하나로 샐 수 있습니다. QEMU mps2-an505에서 작은 키 서비스를 공격해 보며 TrustZone 경계의 어디가 열리는지, cmse_check_address_range·복사·버스 마스터 게이트로 어떻게 막는지 봅니다."
tags: [TrustZone, ARM, secure-world]
series: "Embedded Security"
seriesOrder: 4
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **키를 Secure 쪽으로 옮기는 것은 시작일 뿐입니다.** 경계를 세우는 하드웨어는 CPU·메모리·버스 마스터마다 따로 있고, 그중 한 곳만 느슨해도 Non-secure 앱의 버그 하나로 키가 샙니다. 이 글은 QEMU의 Cortex-M33 보드에서 작은 키 서비스를 만들어, Non-secure 쪽에서 경계를 여섯 가지 방법으로 두드려 보고 어디가 열리는지, 무엇으로 막는지 하나씩 확인합니다.

## 키를 옮겼는데 왜 샜을까

[Ch 3](/blog/embedded/embedded-security/chapter03-mcu-crypto)에서 키와 알고리즘을 다뤘습니다. 거기서 자연스럽게 나오는 결론은 "키를 일반 application과 같은 메모리에 두지 말고 격리된 쪽으로 옮기자"입니다. Arm TrustZone은 한 칩 안에서 그 격리를 하드웨어로 강제하는 장치입니다. CPU의 보안 상태, 메모리 앞의 컨트롤러, 버스 위의 속성에 Secure / Non-secure 라벨을 붙여 두 세계를 나눕니다.

그런데 키를 Secure 쪽으로 옮겨 놓고도 사고가 납니다. Non-secure 앱이 "이 버퍼에 서명을 써 달라"고 부탁하면서 버퍼 주소로 Secure 메모리 주소를 넘기면, 아무 생각 없이 그 주소에 쓰는 Secure 함수가 공격자 대신 자기 비밀을 꺼내 줍니다. 경계 자체는 멀쩡한데, 경계를 넘나드는 통로 한 곳이 입력을 믿어 버린 것입니다.

이 글의 질문은 하나입니다. **키를 Secure 쪽에 옮겼는데도 Non-secure 앱의 버그 하나로 키가 새어 나갔다면, 경계의 어디가 열려 있었나?** 답을 머리로 상상하는 대신, Cortex-M33을 지원하는 QEMU 보드에 작은 키 서비스를 올리고 공격자 입장에서 경계를 직접 두드려 봅니다. 시도마다 결과를 보고, 원인을 짚고, 고친 코드를 돌려 다시 확인합니다.

TrustZone의 기초 문법은 다른 글이 이미 다룹니다. 이 글은 그 위에서 **경계를 공격하고 막는 과정**을 맡습니다. 처음 보는 독자는 아래 글을 먼저 읽으면 좋습니다.

- NSC·SG·SAU/IDAU의 기본과 QEMU 실행: [Modern Recipes 2-09](/blog/embedded/modern-recipes/part2-09-trustzone-m)
- CMSE veneer 생성과 FreeRTOS 태스크별 secure context: [Practical RTOS Internals 4-11](/blog/embedded/rtos/practical-internals/part4-11-trustzone-tfm)
- TF-M·PSA service 구성과 profile: [Modern Recipes 12-12](/blog/embedded/modern-recipes/part12-12-tfm-trustzone)
- Cortex-A의 TF-A BL 단계와 BL31 부팅: [BSP Ch 7](/blog/embedded/bsp/chapter07-tfa-trustzone)

## 시험대 — 작은 키 서비스

Cortex-M의 TrustZone(TrustZone-M)은 같은 코어를 Secure와 Non-secure 두 상태로 나눕니다. Secure 쪽에 키와 키를 쓰는 서비스를 두고, Non-secure 쪽에 application을 둡니다. Non-secure가 Secure 함수를 부르는 입구는 NSC(Non-secure Callable) 영역의 `SG`(Secure Gateway) 명령입니다. 주소마다 Secure·Non-secure·NSC 중 무엇인지는 SAU(Security Attribution Unit)와 IDAU(Implementation Defined Attribution Unit)가, CPU 밖의 메모리와 주변장치는 SoC의 컨트롤러가 정합니다. 이 문법은 위 두 글에 있으니 여기서는 시험대를 세우는 데 필요한 만큼만 씁니다.

QEMU에는 TrustZone-M을 갖춘 Cortex-M33 보드 모델 `mps2-an505`가 있습니다. 여기에 Secure 이미지와 Non-secure 이미지를 따로 빌드해 올립니다. Secure 이미지가 먼저 깨어나 경계를 설정하고 Non-secure를 시작시킵니다.

AN505는 같은 RAM을 두 주소로 보여 줍니다. 앞의 `0x38000000`이 Secure 쪽에서 쓰는 주소라면 `0x28000000`은 같은 칸을 Non-secure 쪽에서 부르는 주소입니다. 이런 다른 이름을 alias라고 합니다. 코드용 SSRAM-0에서는 1 MB씩 두 조각을 쓰고, 2 MB인 데이터용 SSRAM-1은 반으로 나눕니다. 이 이름은 QEMU의 것이고, AN505 문서와 [2-09](/blog/embedded/modern-recipes/part2-09-trustzone-m)에서는 SSRAM1과 SSRAM2라고 부릅니다.

메모리 바로 앞에는 **MPC**(Memory Protection Controller)가 하나씩 있습니다. CPU든 DMA든 그 메모리에 닿는 접근의 보안 속성을 1 KB 블록마다 검사합니다.

| 용도 | 주소 | 경계 |
|------|------|------|
| Secure 코드·서비스 | `0x10000000` | SAU 기본(Secure) |
| NSC veneer | `0x100F0000` | SAU region 2(NSC) + IoTKit의 `NSCCFG` |
| `device_key`(Secure RAM) | `0x38000000` | IDAU·SAU + MPC(Secure) |
| Non-secure 코드 | `0x00100000` | SAU region 0 + MPC(NS) |
| Non-secure RAM | `0x28100000` | SAU region 1 + MPC(NS) |

Secure 쪽은 16바이트 키 하나를 `0x38000000`에 두고, Non-secure가 부를 수 있는 서비스를 NSC 진입 함수로 노출합니다. 아래가 그 서비스의 핵심입니다. `ks_echo_unchecked`는 일부러 입력 주소를 검사하지 않고, `ks_echo_checked`는 Non-secure가 넘긴 모든 범위를 먼저 검사합니다. 둘의 차이가 이 글의 중심입니다. `cmse_`로 시작하는 이름은 Arm의 C 확장(ACLE)이 정한 것으로, 컴파일러에 `-mcmse`를 주면 쓸 수 있습니다.

```c
/* Deliberately missing the address-range check: a confused deputy. */
__attribute__((cmse_nonsecure_entry))
int ks_echo_unchecked(const uint8_t *src, uint32_t len, uint8_t *dst)
{
    for (uint32_t i = 0; i < len; i++) dst[i] = src[i];  /* trusts NS addresses */
    return 0;
}

/* Same service, but every NS-supplied range is checked first. */
__attribute__((cmse_nonsecure_entry))
int ks_echo_checked(const uint8_t *src, uint32_t len, uint8_t *dst)
{
    const uint8_t *s = cmse_check_address_range((void *)src, len,
                                                CMSE_NONSECURE | CMSE_MPU_READ);
    uint8_t *d = cmse_check_address_range(dst, len,
                                          CMSE_NONSECURE | CMSE_MPU_READWRITE);
    if (s == NULL || d == NULL) return -1;   /* range not fully NS-accessible */
    for (uint32_t i = 0; i < len; i++) d[i] = s[i];
    return 0;
}
```

실행 환경은 Arm GNU Toolchain 14.2.Rel1의 `arm-none-eabi-gcc`(14.2.1)와 Homebrew의 `qemu-system-arm` 11.2.0입니다. SAU·MPC 설정과 빌드·실행 스크립트를 포함한 전체 코드는 [글 끝](#전체-코드로-재현하기)에 있습니다. 공격마다 Non-secure 이미지를 `-DSCENARIO=n`으로 다시 빌드해 한 가지씩 돌립니다. 본문 출력에서는 매번 같은 시작·끝 줄을 일부 뺐습니다. 아래 시도들은 교육 목적이므로, 독자가 자기 펌웨어의 경계를 시험하는 데 필요한 만큼만 다룹니다.

여섯 시도가 두드리는 자리는 서로 다릅니다.

![Non-secure 쪽의 여섯 시도와 각각을 막는 장치. 1번 키 주소 직접 읽기는 SAU와 IDAU가, 2번 게이트 건너뛰기는 SG 규칙이 막는다. 3번 키 주소를 인자로 넘기기는 진입 함수의 범위 검사, 4번 검사 뒤 길이 바꾸기는 한 번만 읽은 복사본, 5번 남은 레지스터 읽기는 컴파일러의 정리 코드, 6번 DMA에 키 주소 넣기는 마스터의 보안 속성이 막는다](/images/blog/embedded-security/diagrams/ch04-six-attempts.svg)

초록색 둘은 경계를 켜기만 하면 CPU가 막습니다. 주황색 넷은 Secure 쪽 개발자가 빠뜨리면 열립니다.

## 시도 1 — Non-secure에서 Secure 메모리를 바로 읽기

가장 단순한 공격부터 봅니다. 공격자는 키가 `0x38000000`에 있다는 것을 안다고 가정합니다(맵이나 심볼에서 알아냈다고 칩시다). Non-secure 코드가 그 주소를 그대로 읽습니다.

```c
volatile uint32_t v = *(volatile uint32_t *)0x38000000;   /* read secure RAM */
```

```text
S: entering Non-secure
NS: reading secure key at 0x38000000 directly
S: SecureFault
  SFSR = 0x00000008
  SFAR invalid (SFARVALID=0)
```

Non-secure 상태의 CPU가 Secure로 분류된 주소를 읽으려 하자 `SecureFault`가 났습니다. `SFSR`(Secure Fault Status Register) 값 `0x08`은 bit 3 `AUVIOL`(attribution unit violation), 곧 SAU·IDAU가 정한 속성을 어겼다는 뜻입니다. 경계가 제 일을 한 것입니다.

한 가지 주의할 점이 있습니다. `SFARVALID`(bit 6)가 0이라 `SFAR`(Secure Fault Address Register)에 주소가 들어오지 않았습니다. QEMU 11.2.0의 이 경로(`target/arm/tcg/m_helper.c`의 `M_FAKE_FSR_SFAULT` + `EXCP_DATA_ABORT`)는 `AUVIOL`만 세우고 `SFARVALID`와 `SFAR`는 건드리지 않습니다. 그래서 fault 처리 코드를 QEMU로 검증할 때는 `SFAR`에 의존하면 안 됩니다. 실물 칩에서는 `SFARVALID`가 1인지 먼저 보고, 1일 때만 `SFAR`를 위반한 주소로 읽습니다.

이 읽기를 막은 것은 IDAU와 SAU입니다. AN505의 IDAU는 `0x3…` 주소를 Secure로 고정하므로, SAU를 잘못 열어도 이 주소는 막힙니다. 둘 중 더 엄격한 쪽이 이기기 때문입니다. 같은 RAM을 Non-secure alias `0x28000000`으로 읽으면 어떨까요? 설정을 하나씩 풀어 보면 층이 보입니다.

| Non-secure가 읽은 주소 | 바꾼 설정 | 결과 |
|---|---|---|
| `0x38000000` | SAU만 Non-secure로 엶 | SecureFault(IDAU가 막음) |
| `0x28000000` | 없음 | SecureFault(SAU 기본값이 막음) |
| `0x28000000` | SAU만 엶 | fault 없이 0(MPC가 막음) |
| `0x28000000` | SAU와 MPC를 모두 엶 | 키가 읽힘 |

셋째 줄이 함정입니다. MPC에 막힌 읽기는 기본 설정에서 fault를 내지 않고 0을 돌려줍니다. 0이 나왔다고 "키가 없는 자리"라고 판단하면 안 됩니다.

**키를 Secure 주소에 두고 경계를 켜면 CPU의 직접 읽기는 막힙니다.** 문제는 CPU가 *직접* 읽지 않고 Secure 함수를 *시켜서* 읽게 만드는 시도들입니다.

## 시도 2 — 게이트를 건너뛰고 Secure 주소로

Non-secure가 Secure 함수를 *불러서* 들어가는 길은 NSC의 `SG` 명령뿐입니다. 공격자는 이 게이트를 건너뛰려 합니다. veneer는 `SG` 다음에 본체로 가는 `B.W`가 오는 두 명령짜리 조각입니다. 그 `B.W`(veneer 주소 + 4)로 바로 뛰어 `SG`를 건너뛰면 어떻게 될까요?

```c
uintptr_t body = (uintptr_t)ks_echo_unchecked + 4;   /* the B.W, not the SG */
((void (*)(void))(body | 1))();                       /* jump past the gate */
```

```text
S: entering Non-secure
NS: calling into secure past the SG veneer
S: SecureFault
  SFSR = 0x00000001
  SFAR invalid (SFARVALID=0)
```

`SFSR = 0x01`은 bit 0 `INVEP`(invalid entry point)입니다. Non-secure 상태에서 Secure 코드를 실행하려는 순간, 그 주소가 NSC가 아니거나 첫 명령이 `SG`가 아니면 CPU가 거부합니다. 그래서 공격자가 veneer를 우회하거나, 아무 Secure 주소로나 점프하는 길은 모두 `INVEP`로 막힙니다.

이 규칙은 Secure 코드를 작성하는 쪽에도 부담을 줍니다. NSC 영역에 우연히 `SG`와 같은 비트 패턴이 있으면 "의도하지 않은 게이트"가 됩니다. [ACLE의 CMSE 문서](https://arm-software.github.io/acle/cmse/cmse.html)가 첫 원인으로 드는 것은 초기화하지 않은 메모리입니다. 그래서 linker는 veneer만 `.gnu.sgstubs` 섹션에 모으고, 이 예제는 NSC 영역을 veneer가 들어갈 64바이트로 좁혔습니다. 넉넉하게 64 KB를 열어 두면 나머지를 모두 믿어야 합니다.

## 시도 3 — 심부름꾼 속이기 (confused deputy)

여기서부터가 진짜 문제입니다. 공격자는 경계를 *넘지 않습니다*. 대신 경계를 합법적으로 넘나드는 Secure 서비스를 심부름꾼으로 삼아, 자기가 못 하는 일을 대신 시킵니다. 이것이 confused deputy입니다.

서비스 `ks_echo_unchecked(src, len, dst)`는 `src`에서 `dst`로 `len`바이트를 복사합니다. Non-secure가 평범하게 자기 버퍼 두 개를 넘기면 정상입니다. 그런데 공격자가 `src`로 **키의 Secure 주소**를, `dst`로 자기 Non-secure 버퍼를 넘기면 어떻게 될까요?

```c
ks_echo_unchecked((const uint8_t *)0x38000000, 16, ns_buf);  /* src = secure key */
dump16("NS: unchecked gave ", ns_buf);
```

```text
NS: confused deputy -- ask secure to copy its key into my buffer
NS: unchecked gave 4b 45 59 2d 30 31 32 33 34 35 36 37 38 39 41 42
NS: checked returned 0xffffffff
NS: checked gave   00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00
NS: checked (my own buffers) returned 0x00000000
NS: checked (wrapping len) returned 0xffffffff
```

`4b 45 59 2d ...`는 ASCII로 `KEY-0123456789AB`, 곧 키 그 자체입니다. 시도 1에서 Non-secure가 직접 읽으려다 `SecureFault`로 막혔던 바로 그 주소를, Secure 서비스는 아무 의심 없이 읽어 Non-secure 버퍼로 넘겨 줬습니다. 서비스가 Secure 상태로 실행되니 키를 읽을 권한이 있고, Non-secure가 준 주소를 믿어 버렸기 때문입니다. **경계는 멀쩡했지만, 경계를 넘나드는 심부름꾼이 입력을 검사하지 않았습니다.**

원인은 하나입니다. Non-secure가 넘긴 포인터가 정말 Non-secure 메모리를 가리키는지 확인하지 않았습니다. 고치는 방법은 `cmse_check_address_range`입니다. `ks_echo_checked`는 `src`가 Non-secure 읽기 가능 범위인지, `dst`가 Non-secure 쓰기 가능 범위인지 먼저 묻고, 아니면 `-1`을 돌려줍니다. 위 출력에서 `checked`는 `0xffffffff`(-1)를 반환하고 버퍼에 아무것도 넣지 않았습니다. 자기 버퍼 두 개를 넘긴 정상 요청에는 0을 돌려주니, 무조건 거절하는 것도 아닙니다. 이 함수는 내부적으로 `TT` 계열 명령으로 하드웨어에 주소의 속성을 물어, Secure 주소는 거부합니다.

길이 계산의 넘침도 같은 함정입니다. 공격자가 버퍼 끝 근처 포인터에 아주 큰 길이(`0xFFFFFFF0`)를 넘기면, 손으로 쓴 `p + len <= 버퍼_끝` 같은 검사는 주소가 한 바퀴 돌아(wraparound) 통과해 버립니다. ACLE CMSE 사양은 "The address range check fails if `p + size - 1 < p`"라고 적어 이 경우를 명시적으로 실패로 처리합니다. 위 출력의 마지막 줄이 그 거부입니다. 두 포인터는 모두 Non-secure 버퍼이고 길이만 넘치게 했습니다. 범위가 SAU·IDAU·MPU region의 경계에 걸쳐도 실패합니다. 반대로 MPC 설정은 보지 않습니다. 범위 검사는 직접 조립하지 말고 `cmse_check_address_range`에 맡기는 편이 안전합니다.

`dst`로 키 주소를 넘기면 방향만 반대인 같은 공격이 됩니다. 검사 없는 서비스는 공격자가 고른 바이트를 키 위에 *덮어씁니다*. 읽기든 쓰기든, Non-secure가 준 포인터는 모두 검사해야 합니다.

## 시도 4 — 검사한 뒤에 바뀐다 (TOCTOU)

포인터를 검사했으니 이제 안전할까요? 한 번 검사한 값을 나중에 다시 읽는다면, 그 사이에 값이 바뀔 수 있습니다. ACLE CMSE 사양은 이 점을 분명히 합니다.

> Non-secure memory can be changed asynchronously to the execution of secure code. ... Secure code must handle non-secure memory as volatile.

사양은 원인으로 Non-secure 상태에서 처리되는 인터럽트와 디버그 인터페이스를 듭니다. CPU가 아닌 버스 마스터(시도 6)도 같은 일을 할 수 있습니다. 검사와 사용 사이에 값이 바뀌는 이 창을 time-of-check-to-time-of-use(TOCTOU)라고 합니다.

아래 서비스는 길이를 Non-secure 메모리에서 받습니다. 시도 3에서 배운 대로 포인터 두 개를 모두 검사합니다. 길이를 가리키는 포인터도 Non-secure가 준 것이므로 읽기 전에 검사합니다. 그런데 검사한 길이를 루프에서 *다시 읽습니다*.

```c
/* TOCTOU: both pointers are checked, but the length is read again after the check. */
__attribute__((cmse_nonsecure_entry))
int ks_copy_recheck(const volatile uint32_t *ns_len, const uint8_t *src)
{
    if (((uintptr_t)ns_len & 3u) != 0 ||
        cmse_check_address_range((void *)ns_len, sizeof *ns_len,
                                 CMSE_NONSECURE | CMSE_MPU_READ) == NULL) return -1;
    uint32_t len = *ns_len;                  /* check time */
    if (len > sizeof sc.buf) return -1;
    if (cmse_check_address_range((void *)src, len,
                                 CMSE_NONSECURE | CMSE_MPU_READ) == NULL) return -1;
#ifdef TOCTOU_WINDOW
    extern void toctou_window(const volatile uint32_t *p);
    toctou_window(ns_len);                   /* the DMA changes *ns_len here */
#endif
    uint32_t i;
    for (i = 0; i < *ns_len; i++)            /* use time: re-reads *ns_len */
        sc.buf[i] = src[i];
    return (int)i;
}
```

고친 `ks_copy_snapshot`은 검사까지 똑같고 루프만 다릅니다. 처음에 한 번 읽어 둔 `len`만 씁니다.

```c
    for (i = 0; i < len; i++)                /* the copy that was checked */
        sc.buf[i] = src[i];
```

`TOCTOU_WINDOW`를 켜면 두 함수 모두 검사가 끝난 자리에서 길이가 16에서 100으로 바뀝니다. 현장에서는 Non-secure 인터럽트가 이 틈에 들어옵니다. 여기서는 매번 같은 자리에서 바뀌도록 보드의 DMA로 값을 썼습니다(시도 6에서 쓰는 그 마스터입니다). `sc.buf`는 64바이트이고, 바로 뒤에 넘침을 세는 `guard`를 두었습니다.

```text
NS: recheck copied bytes = 0x00000064
NS:   bytes behind the buffer = 0x00000024
NS: snapshot copied bytes = 0x00000010
NS:   bytes behind the buffer = 0x00000000
NS: snapshot, length pointer = secure key: 0xffffffff
```

`recheck`는 검사를 16으로 통과했지만 루프는 다시 읽은 100(`0x64`)으로 돌아, 64바이트 버퍼 뒤의 36바이트(`0x24`)를 덮었습니다. 그 자리에 다른 Secure 변수가 있었다면 Non-secure가 그 값을 바꾼 셈입니다. `snapshot`은 같은 일이 일어나도 16바이트만 복사했습니다.

마지막 줄은 길이 포인터로 키 주소를 넘긴 경우입니다. 이 검사가 없으면 Secure 값이 "길이"로 읽혀 반환값에 실려 나갑니다. 고치는 규칙은 단순합니다. **Non-secure에서 받은 값은 먼저 Secure 쪽으로 한 번 복사하고, 그 복사본만 검사하고 씁니다.** 길이도, 포인터가 가리키는 데이터도 마찬가지입니다.

## 시도 5 — 레지스터에 남는 값

Secure 함수가 일을 마치고 Non-secure로 돌아갈 때, 계산 중에 쓰던 중간값이 레지스터에 남아 있으면 그대로 샙니다. 스택 포인터는 세계마다 따로 있지만(banked) 범용 레지스터는 한 벌이기 때문입니다. `-mcmse`와 `cmse_nonsecure_entry`로 컴파일한 진입 함수를 역어셈블해 컴파일러가 무엇을 하는지 봅니다.

```text
$ arm-none-eabi-objdump -d -j .gnu.sgstubs secure.elf
100f0010 <ks_echo_checked>:
100f0010:	e97f e97f 	sg
100f0014:	f710 b8b0 	b.w	10000178 <__acle_se_ks_echo_checked>
```

```text
$ arm-none-eabi-objdump -d secure.elf   (entry body, tail)
100001aa:	2000      	movs	r0, #0        @ return value
100001ac:	e8bd 4070 	ldmia.w	sp!, {r4, r5, r6, lr}
100001b0:	4671      	mov	r1, lr
100001b2:	4672      	mov	r2, lr
100001b4:	4673      	mov	r3, lr
100001b6:	46f4      	mov	ip, lr
100001b8:	f38e 8c00 	msr	CPSR_fs, lr   @ clear the integer status flags
100001bc:	4774      	bxns	lr
```

세 가지가 보입니다. 첫째, veneer는 `sg` 한 명령 뒤에 본체(`__acle_se_ks_echo_checked`)로 가는 `b.w` 하나뿐이고, linker가 `.gnu.sgstubs`에 만듭니다. 둘째, 본체는 돌아가기 직전에 반환값이 든 `r0`만 빼고 caller-saved 레지스터 `r1`·`r2`·`r3`·`ip`와 flag를 `lr` 값으로 덮습니다. Secure 계산의 중간값이 레지스터에 남아 Non-secure로 새지 않게 하는 처리입니다. 셋째, callee-saved `r4`·`r5`·`r6`는 스택에서 복원되는데, 이 값들은 Non-secure caller가 넣었던 값이라 비밀이 아닙니다.

이 정리는 빌드 옵션에 달려 있습니다. GCC 14.2.1에서 `-mcmse`를 빼면 속성이 무시된다는 경고만 나오고, veneer도 정리 코드도 없는 일반 함수가 됩니다. `CMSE_NONSECURE`를 쓰는 이 글의 코드는 아예 컴파일되지 않으니 그나마 알아차립니다. 손으로 쓴 어셈블리 진입점은 경고조차 없으므로 정리를 직접 해야 합니다. FPU를 쓰도록 빌드했다면 FP 레지스터와 `FPSCR`도 지워야 하고, 이것도 컴파일러가 함께 처리합니다. Secure 함수의 지역 변수는 Secure 스택에 있어 Non-secure에서 보이지 않지만, 레지스터는 다릅니다.

### 반대 방향: Secure가 Non-secure 함수를 부를 때

Secure 서비스가 작업이 끝났다고 알리려고 Non-secure의 callback을 부르는 경우도 있습니다. 이때도 레지스터는 한 벌이라 Secure 값이 그대로 넘어갑니다. 함수 포인터의 타입에 `cmse_nonsecure_call`을 붙이면 컴파일러가 정리 코드를 넣습니다.

```c
typedef uint32_t (*ns_callback)(uint32_t) __attribute__((cmse_nonsecure_call));

uint32_t secure_call_ns(ns_callback callback, uint32_t value)
{
    return callback(value);
}
```

```text
$ arm-none-eabi-objdump -d callback.elf   (excerpt)
<secure_call_ns>:
  lsrs	r4, r4, #1            @ clear bit 0 of the target address
  lsls	r4, r4, #1
  mov	r1, r4                @ r1-r3 no longer hold secure values
  ...
  bl	<__gnu_cmse_nonsecure_call>
<__gnu_cmse_nonsecure_call>:
  stmdb	sp!, {r5, r6, r7, r8, r9, sl, fp, lr}
  mov	r7, r4                @ the same for r5-r11 and ip
  ...
  vlstm	sp                    @ save and hide the FP state
  blxns	r4                    @ go to Non-secure
```

진입 함수의 복귀와 다른 점은 `r5`~`r11` 같은 callee-saved 레지스터까지 Secure 스택에 저장하고 지운다는 것입니다. 부르는 쪽이 Secure라 이 레지스터들에 Secure 값이 있기 때문입니다. 정리하는 자리는 컴파일러마다 다릅니다. GCC는 libgcc의 helper를 부르고, clang 23은 같은 일을 함수 안에 펼치며 주소의 bit 0을 `bic` 하나로 지웁니다. 실행이 아니라 역어셈블로 확인한 내용입니다.

callback 주소도 Non-secure가 준 값이므로 시도 3처럼 검사합니다. 스택도 함께 봅니다. Cortex-M33은 Secure와 Non-secure의 스택 포인터가 따로 있고 `MSPLIM`·`PSPLIM`으로 각 스택의 아래 끝을 걸 수 있습니다([Cortex-M33 TRM](https://developer.arm.com/documentation/100230/latest)). Non-secure가 진입 함수를 거듭 불러 Secure 스택을 넘치게 하지 못하도록 이 한계를 설정합니다.

## 시도 6 — CPU가 아닌 침입자 (DMA)

시도 1과 2를 막은 SAU·IDAU 판정은 CPU 안에서 일어나 **CPU의 접근만** 봅니다. 그런데 메모리를 움직이는 주체가 CPU만 있는 것은 아닙니다. DMA 컨트롤러 같은 버스 마스터는 CPU를 거치지 않고 메모리를 읽고 씁니다. Non-secure가 조종할 수 있는 DMA가 있고 그 DMA가 Secure 메모리에 닿을 수 있다면, CPU 경계를 한 번도 건드리지 않고 키를 빼낼 수 있습니다.

AN505에서는 각 DMA 앞에 MSC(Master Security Controller)가 있습니다. MSC는 그 마스터가 내는 접근에 Secure/Non-secure 속성을 입히고, 보드의 IDAU가 Secure로 정한 주소에 Non-secure 마스터가 닿으면 막습니다. CPU의 SAU 설정은 보지 않습니다. 마스터를 Non-secure로 표시하는 것은 IoTKit의 `NSMSCEXP` 레지스터입니다(QEMU `hw/misc/iotkit-secctl.c`에서 expansion MSC *i*는 bit `16+i`).

이 예제의 Secure 코드는 DMA 레지스터를 Non-secure에 열어 주었습니다(`AHBNSPPCEXP1`). Non-secure 드라이버가 DMA를 쓰게 하려는 흔한 구성입니다. 공격자는 그 레지스터로 `0x38000000`(키)에서 자기 버퍼로 복사하게 합니다. 버퍼는 미리 `0xAA`로 채워 둡니다. Secure 쪽이 DMA의 마스터 속성을 어떻게 두느냐에 따라 결과가 갈립니다.

```text
# DMA master = Secure (NSMSCEXP not set)
NS: programming the DMA to copy the secure key into my buffer
NS: DMA delivered 4b 45 59 2d 30 31 32 33 34 35 36 37 38 39 41 42

# DMA master = Non-secure (NSMSCEXP bit 16 set)
NS: programming the DMA to copy the secure key into my buffer
NS: DMA delivered 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00
```

마스터가 Secure로 남아 있으면, Non-secure가 조종하는 DMA가 Secure 자격으로 키를 읽어 Non-secure 버퍼로 넘깁니다. 시도 1에서 CPU가 못 읽던 키를, 마스터 속성을 방치한 DMA가 빼낸 것입니다. `NSMSCEXP`로 그 마스터를 Non-secure로 표시하면 MSC가 막고, 버퍼에는 키 대신 0이 써집니다. QEMU의 PL080 모델은 막힌 읽기의 오류를 무시하고 복사를 끝내므로, 오류 인터럽트가 아니라 0으로 나타납니다(`hw/misc/tz-msc.c`, `hw/dma/pl080.c`).

교훈은 시도 3의 confused deputy를 하드웨어로 옮긴 것과 같습니다. **키가 닿을 수 있는 모든 버스 마스터의 보안 속성을, 그 마스터를 조종할 수 있는 쪽에 맞춰 설정해야 합니다.** SAU만 설정하고 DMA 마스터를 방치하면 경계는 열려 있습니다.

STM32L5에서는 이 일이 나뉩니다.

| 대상 | 정하는 곳 | 단위 |
|---|---|---|
| DMA 채널 | [`DMA_CCRx`](https://github.com/STMicroelectronics/cmsis_device_l5/blob/v1.0.7/Include/stm32l552xx.h#L5162-L5170)의 `SECM`·`SSEC`·`DSEC` | 채널, 출발지, 목적지마다 |
| SRAM | GTZC의 MPCBB | [256바이트 블록](https://github.com/STMicroelectronics/stm32l5xx-hal-driver/blob/v1.0.7/Inc/stm32l5xx_hal_gtzc.h#L315-L316). 잠금은 32블록(8 KB) |
| TrustZone을 구분하지 못하는 주변장치와 마스터 | GTZC의 TZSC | 장치마다. `CR.LCK` 하나로 전체 잠금 |

GTZC는 SoC의 보안 컨트롤러 묶음(Global TrustZone Controller)입니다. SRAM의 속성은 블록마다 정하지만 잠금은 8 KB 단위라 한 블록만 잠글 수 없고, 착각하면 의도보다 넓은 영역이 함께 잠깁니다. MPCBB 설정 함수와 `HAL_GTZC_TZSC_Lock()`은 [`__ARM_FEATURE_CMSE == 3`일 때만](https://github.com/STMicroelectronics/stm32l5xx-hal-driver/blob/v1.0.7/Inc/stm32l5xx_hal_gtzc.h#L434-L500), 곧 Secure 이미지에서만 선언됩니다.

## Cortex-A에서는 답이 어떻게 달라지나

지금까지는 Cortex-M의 이야기였습니다. Cortex-A의 TrustZone은 같은 질문에 같은 종류의 답을 주지만, 메커니즘이 다릅니다. EL(Exception Level)은 Cortex-A의 권한 단계로, 숫자가 클수록 권한이 큽니다. EL3는 두 세계를 바꿔 주는 쪽이라 그림에서 두 열에 걸쳐 있습니다.

![EL × Secure/Non-secure 행렬 — EL3 monitor가 두 세계를 가르고, 각 EL이 Non-secure·Secure 열로 나뉨](/images/blog/embedded-security/diagrams/ch04-trustzone-el-matrix.svg)

경계를 긋는 장치가 다릅니다. Cortex-A는 접근마다 NS 비트를 붙여 내보냅니다. DDR 앞의 TZASC(TrustZone Address Space Controller)는 이 비트를 주소 영역마다 정한 설정과, 주변장치 앞의 TZPC(TrustZone Protection Controller)는 장치마다 정한 설정과 비교해 통과시키거나 막습니다. Cortex-M의 MPC·MSC·GTZC에 해당하는 역할을 Cortex-A에서는 이 컨트롤러들이 맡습니다.

세계로 들어가는 입구도 다릅니다. Cortex-M은 NSC의 `SG`지만, Cortex-A는 `SMC`(Secure Monitor Call) 명령으로 EL3의 monitor(보통 TF-A의 BL31)로 트랩합니다. EL3 monitor가 인자를 보고 어느 secure service로 보낼지 정합니다. SMC Function ID의 비트 구성과 OEN(Owning Entity Number)별 범위는 [Bootloader Ch 31](/blog/embedded/bootloader/chapter31-tfa-bl31-runtime)·[Ch 32](/blog/embedded/bootloader/chapter32-psci-smccc)가 실측과 함께 다룹니다.

달라진 것은 메커니즘뿐이고, **confused deputy와 TOCTOU의 교훈은 그대로입니다.** EL3나 secure OS도 Non-secure(normal world)가 넘긴 포인터·길이를 믿으면 안 되고, 검사한 뒤 바뀔 수 있는 normal world 메모리를 두 번 읽으면 안 됩니다. 시도 3·4의 규칙이 EL3에서도 그대로 적용됩니다.

인터럽트도 나눠야 합니다. Secure 주변장치의 인터럽트가 Non-secure로 가면 Non-secure OS가 먼저 받아 처리해 버려 Secure 쪽은 신호를 놓칩니다. GIC(Generic Interrupt Controller)에서 그 인터럽트가 속한 그룹을 Secure로 정하고, EL3의 `SCR_EL3`에서 어느 상태로 보낼지 정합니다. TF-A의 [interrupt framework 문서](https://github.com/TrustedFirmware-A/trusted-firmware-a/blob/v2.15.0/docs/design/interrupt-framework-design.rst)가 가능한 조합과 허용하지 않는 조합을 정리합니다. Cortex-M에서는 NVIC의 `ITNS` 레지스터가 이 일을 합니다.

마지막으로 **전원이 꺼진 도메인의 보안 컨트롤러는 켜질 때 다시 설정해야 합니다.** TF-A v2.15.0의 Arm 참조 플랫폼은 system suspend에서 돌아올 때 `arm_system_pwr_domain_resume()`이 `plat_arm_security_setup()`을 [다시 호출합니다](https://github.com/TrustedFirmware-A/trusted-firmware-a/blob/v2.15.0/plat/arm/common/arm_pm.c#L172-L183). 설정을 잃은 컨트롤러가 모두 막는지 모두 여는지는 컨트롤러마다 다르므로, 리셋 값을 그 칩의 문서에서 확인합니다. Cortex-M도 SAU와 메모리 컨트롤러가 리셋되는 저전력 모드라면 같은 점검이 필요합니다.

## 자기 제품에서 확인하는 순서

지금까지의 시도를 자기 펌웨어에 대고 점검하는 순서로 정리합니다. 무엇을 읽어 보고, 어떤 값이면 경계가 열려 있는지입니다.

1. **SAU가 켜져 있고 맵과 맞는가.** `SAU->CTRL`을 읽습니다. `ENABLE`과 `ALLNS`가 모두 0이면 리셋 직후처럼 모든 주소가 Secure입니다. `ENABLE`이 0인데 `ALLNS`가 1이면 IDAU가 Secure로 정한 곳만 빼고 모두 Non-secure라, SAU region을 아무리 잘 적어도 쓰이지 않습니다. `ENABLE`이 1이면 각 `RBAR`·`RLAR`이 의도한 범위와 맞는지, NSC 영역이 veneer 크기에 맞는지 봅니다. 특정 주소의 최종 속성은 `cmse_TT()`(`TT` 명령)로 조회합니다. 이 조회는 SAU·IDAU·MPU만 알려 주고 MPC 설정은 보여 주지 않습니다.
2. **메모리 컨트롤러가 비밀 영역을 Secure로 두는가.** AN505라면 MPC의 블록 LUT, STM32L5라면 GTZC의 MPCBB 설정을 읽습니다. 비밀이 든 블록이 Non-secure이면, SAU가 CPU를 막아도 Non-secure DMA에는 열려 있습니다. 잠금 단위(STM32L5는 8 KB)도 확인합니다.
3. **CPU가 아닌 마스터의 속성이 맞는가.** Non-secure가 레지스터를 만질 수 있는 DMA를 모두 적고, 각각 Non-secure 마스터인지 봅니다(AN505는 `NSMSCEXP`, STM32L5 DMA는 `DMA_CCRx`의 `SECM`·`SSEC`·`DSEC`). Secure로 남아 있으면 시도 6처럼 키가 샙니다.
4. **모든 NSC 진입 함수가 입력을 검사하는가.** 길이는 먼저 Secure 쪽에 복사하고, 그 복사본으로 포인터마다 `cmse_check_address_range`를 부르는지 봅니다. 길이를 가리키는 포인터도 빠뜨리지 않습니다. 하나라도 빠지면 시도 3·4의 통로가 됩니다.
5. **나갈 때 레지스터를 지우는가.** 진입 함수에는 `cmse_nonsecure_entry`, Non-secure callback의 타입에는 `cmse_nonsecure_call`이 붙어 있고 `-mcmse`로 빌드됐는지 봅니다. 손으로 쓴 진입점은 caller-saved 레지스터와 flag, FPU를 쓰면 FP 레지스터까지 지우고, callee-saved를 복원한 뒤 `bxns`로 돌아가야 합니다.
6. **복귀 경로에서 경계를 다시 세우는가.** 저전력 복귀 뒤에 SAU와 메모리 컨트롤러 설정이 남아 있는지 읽어 봅니다. 설정을 잃는 컨트롤러라면 리셋 상태가 차단인지 허용인지 확인하고, Non-secure로 넘어가기 전에 다시 씁니다.
7. **위반이 잡히는가.** SecureFault 핸들러(벡터 7번)가 있고 `SCB->SHCSR`의 `SECUREFAULTENA`가 켜져 있는지 봅니다. 꺼져 있으면 Secure HardFault로 올라갑니다. 원인은 `SFSR`에 그대로 남으니, HardFault 핸들러가 `SFSR`과 `HFSR`의 `FORCED`를 읽는지 봅니다.

## 정리

- 키를 Secure 주소에 두는 것만으로 CPU의 직접 읽기는 막힙니다(시도 1, `AUVIOL`). 게이트를 건너뛰는 점프도 막힙니다(시도 2, `INVEP`).
- 사고는 경계를 넘나드는 통로에서 납니다. 검사 없는 NSC 서비스는 Non-secure가 준 주소로 키를 읽거나 덮어쓰는 심부름꾼이 됩니다(시도 3). `cmse_check_address_range`로 모든 입력 포인터와 길이를 검사합니다. 길이 넘침도 이 함수가 거릅니다.
- 검사한 Non-secure 값은 그 뒤 비동기로 바뀔 수 있습니다(시도 4, TOCTOU). 한 번 복사해 그 복사본만 씁니다.
- Secure 중간값이 레지스터로 새지 않도록 진입 함수는 `cmse_nonsecure_entry`, callback은 `cmse_nonsecure_call`로 표시하고 `-mcmse`로 빌드합니다(시도 5).
- SAU는 CPU의 접근만 봅니다. DMA 같은 버스 마스터는 MSC나 DMA 채널의 보안 비트로 따로 막아야 합니다(시도 6).
- Cortex-A는 메커니즘이 다르지만(TZASC·TZPC, SMC·EL3) 입력 검사·복사의 교훈은 같습니다. 어느 쪽이든 전원 복귀 뒤에 경계 설정이 남아 있는지 확인합니다.
- 경계의 효과는 이 통로들을 하나하나 닫았는지에 달려 있습니다. 위 점검 순서로 자기 제품을 확인합니다.

다음 편은 **Ch 5: OP-TEE — CA·TA 호출과 보안 저장소의 신뢰 경계**. 이 장의 경계 위에서 CA가 TA를 부르는 경로와 secure storage의 실패 처리를 봅니다.

## 전체 코드로 재현하기

Arm GNU Toolchain 14.2.Rel1의 `bin`을 `PATH` 앞에 두고, QEMU는 `qemu-system-arm` 11.2.0입니다. 아래 파일을 한 폴더에 두고 `bash build.sh <n> [secure flags]`로 한 시나리오씩 빌드·실행합니다. CMSIS 5.9.0의 `core_cm33.h`·`cmsis_gcc.h`·`cmsis_compiler.h`·`cmsis_version.h`·`mpu_armv8.h`·`cachel1_armv7.h`가 같은 폴더에 필요합니다.

본문의 출력은 다음 순서로 나옵니다. 출력에는 본문에서 뺀 `S: device_key at 0x38000000`과 `NS: done`도 보입니다. 옵션은 번호와 따로 띄어 적습니다. 한 덩어리로 붙으면 스크립트가 거부합니다. `-O0`, `-O2`, `-Os`로 바꿔도 결과는 같았습니다.

```bash
bash build.sh 1                      # 시도 1: Secure 메모리 직접 읽기
bash build.sh 2                      # 시도 2: 게이트 우회
bash build.sh 3                      # 시도 3: confused deputy + 길이 넘침
bash build.sh 4 -DTOCTOU_WINDOW      # 시도 4: TOCTOU
bash build.sh 6                      # 시도 6: DMA 마스터 = Secure (유출)
bash build.sh 6 -DDMA_MASTER_NS      # 시도 6: DMA 마스터 = Non-secure (차단)
```

<details>
<summary>빌드 스크립트, 보드 헤더, 하네스, Secure·Non-secure 소스</summary>

```bash title="build.sh"
#!/usr/bin/env bash
# usage: bash build.sh <SCENARIO> [secure extra flags]   build+run one probe on mps2-an505
set -eu
SCEN=$1; shift
case $SCEN in [1-6]) ;; *) echo "SCENARIO must be 1..6, got '$SCEN'" >&2; exit 2 ;; esac
F="-mcpu=cortex-m33 -mthumb -mfloat-abi=soft -ffreestanding -nostdlib -O1 -g -I."
# Secure image + import library for the NS side
arm-none-eabi-gcc $F -mcmse "$@" \
  -Wl,-T,s.ld -Wl,--section-start=.gnu.sgstubs=0x100F0000 \
  -Wl,--cmse-implib -Wl,--out-implib=secure_import.o \
  startup_s.c secure.c dma.c semi.c -lgcc -o secure.elf
# Non-secure image, linked against the import library
arm-none-eabi-gcc $F -DSCENARIO=$SCEN \
  -Wl,-T,ns.ld startup_ns.c nonsecure.c semi.c secure_import.o -lgcc -o nonsecure.elf
qemu-system-arm -M mps2-an505 -nographic -monitor none -serial none \
  -semihosting-config enable=on,target=native,userspace=on \
  -kernel secure.elf -device loader,file=nonsecure.elf 2>&1
```

```c title="an505.h"
#ifndef AN505_H
#define AN505_H
/* Minimal device header so CMSIS core_cm33.h builds for the AN505 Cortex-M33. */
typedef enum IRQn {
    NonMaskableInt_IRQn = -14,
    HardFault_IRQn      = -13,
    MemoryManagement_IRQn = -12,
    BusFault_IRQn       = -11,
    UsageFault_IRQn     = -10,
    SecureFault_IRQn    = -9,
    SVCall_IRQn         = -5,
    DebugMonitor_IRQn   = -4,
    PendSV_IRQn         = -2,
    SysTick_IRQn        = -1,
    DMA0_IRQn           = 58,
} IRQn_Type;

#define __CM33_REV              0x0000U
#define __SAUREGION_PRESENT     1U
#define __MPU_PRESENT           1U
#define __VTOR_PRESENT          1U
#define __NVIC_PRIO_BITS        3U
#define __Vendor_SysTickConfig  0U
#define __FPU_PRESENT           0U
#define __DSP_PRESENT           1U

#include "core_cm33.h"
#endif
```

```c title="semi.h"
#ifndef SEMI_H
#define SEMI_H
#include <stdint.h>
void s_puts(const char *str);
void s_puthex(const char *label, uint32_t v);
void s_exit(void);
#endif
```

```c title="semi.c"
/* Tiny ARM semihosting console for QEMU (userspace semihosting). */
#include "semi.h"

static uint32_t semihost(uint32_t op, void *arg)
{
    register uint32_t r0 __asm__("r0") = op;
    register void    *r1 __asm__("r1") = arg;
    __asm__ volatile("bkpt 0xAB" : "+r"(r0) : "r"(r1) : "memory");
    return r0;
}

void s_puts(const char *str)
{
    semihost(0x04 /* SYS_WRITE0 */, (void *)str);
}

void s_puthex(const char *label, uint32_t v)
{
    static const char hex[] = "0123456789abcdef";
    char buf[11];
    buf[0] = '0'; buf[1] = 'x';
    for (int i = 0; i < 8; i++)
        buf[2 + i] = hex[(v >> ((7 - i) * 4)) & 0xF];
    buf[10] = '\0';
    s_puts(label);
    s_puts(buf);
    s_puts("\n");
}

void s_exit(void)
{
    semihost(0x18 /* SYS_EXIT */, (void *)0x20026 /* ADP_Stopped_ApplicationExit */);
}
```

```ld title="s.ld"
/* Secure image: SSRAM-0 Secure alias for code, SSRAM-1 Secure alias for RAM. */
MEMORY {
    CODE (rx) : ORIGIN = 0x10000000, LENGTH = 0x000F0000  /* 0x10000000..0x100EFFFF */
    NSC  (rx) : ORIGIN = 0x100F0000, LENGTH = 0x00010000  /* veneers (.gnu.sgstubs) */
    RAM  (rw) : ORIGIN = 0x38000000, LENGTH = 0x00100000  /* secure half of SSRAM-1 */
}
ENTRY(Reset_Handler_S)
SECTIONS {
    .vectors : { KEEP(*(.vectors_s)) } > CODE
    .text   : { *(.text*) *(.rodata*) } > CODE
    .secret (NOLOAD) : { KEEP(*(.secret)) } > RAM
    .data   : { __data_start__ = .; *(.data*) __data_end__ = .; } > RAM AT > CODE
    __data_load__ = LOADADDR(.data);
    .bss (NOLOAD) : { __bss_start__ = .; *(.bss*) *(COMMON) __bss_end__ = .; } > RAM
    .stack (NOLOAD) : { . = ALIGN(8); . += 0x2000; __StackTop_S = .; } > RAM
}
```

```ld title="ns.ld"
/* Non-secure image: SSRAM-0 NS alias for code, SSRAM-1 NS alias for RAM. */
MEMORY {
    CODE (rx) : ORIGIN = 0x00100000, LENGTH = 0x000F0000
    RAM  (rw) : ORIGIN = 0x28100000, LENGTH = 0x00100000  /* non-secure half of SSRAM-1 */
}
ENTRY(Reset_Handler_NS)
SECTIONS {
    .vectors : { KEEP(*(.vectors_ns)) } > CODE
    .text   : { *(.text*) *(.rodata*) } > CODE
    .data   : { __data_start__ = .; *(.data*) __data_end__ = .; } > RAM AT > CODE
    __data_load__ = LOADADDR(.data);
    .bss (NOLOAD) : { __bss_start__ = .; *(.bss*) *(COMMON) __bss_end__ = .; } > RAM
    .stack (NOLOAD) : { . = ALIGN(8); . += 0x2000; __StackTop_NS = .; } > RAM
}
```

```c title="startup_s.c"
/* Secure startup: vector table, reset, and fault handlers. */
#include <stdint.h>
#include "an505.h"
#include "semi.h"

extern uint32_t __StackTop_S;
extern uint32_t __data_start__, __data_end__, __data_load__;
extern uint32_t __bss_start__, __bss_end__;
int  secure_main(void);
void Reset_Handler_S(void);

volatile uint32_t g_sfsr, g_sfar, g_faulted;

static void default_handler(void) { s_puts("S: unexpected exception\n"); s_exit(); for (;;) {} }
void NMI_Handler(void)       __attribute__((weak, alias("default_handler")));
void HardFault_Handler(void);
void SecureFault_Handler(void);

__attribute__((section(".vectors_s"), used))
void (* const vectors_s[])(void) = {
    (void (*)(void))&__StackTop_S,  /* 0: initial MSP_S              */
    Reset_Handler_S,                /* 1: reset                     */
    NMI_Handler,                    /* 2                            */
    HardFault_Handler,              /* 3                            */
    default_handler,                /* 4: MemManage                 */
    default_handler,                /* 5: BusFault                  */
    default_handler,                /* 6: UsageFault                */
    SecureFault_Handler,            /* 7: SecureFault               */
};

void Reset_Handler_S(void)
{
    for (uint32_t *s = &__data_load__, *d = &__data_start__; d < &__data_end__; ) *d++ = *s++;
    for (uint32_t *b = &__bss_start__; b < &__bss_end__; ) *b++ = 0;
    (void)secure_main();
    s_exit();
    for (;;) {}
}

void HardFault_Handler(void)
{
    s_puts("S: HardFault\n");
    s_puthex("  SFSR = ", SCB->SFSR);
    s_exit();
    for (;;) {}
}

void SecureFault_Handler(void)
{
    g_sfsr = SCB->SFSR;
    g_sfar = SCB->SFAR;
    g_faulted = 1;
    s_puts("S: SecureFault\n");
    s_puthex("  SFSR = ", g_sfsr);
    if (g_sfsr & SAU_SFSR_SFARVALID_Msk)
        s_puthex("  SFAR = ", g_sfar);
    else
        s_puts("  SFAR invalid (SFARVALID=0)\n");
    s_exit();
    for (;;) {}
}
```

```c title="startup_ns.c"
/* Non-secure startup: minimal vector table + reset. */
#include <stdint.h>
extern uint32_t __StackTop_NS;
extern uint32_t __data_start__, __data_end__, __data_load__;
extern uint32_t __bss_start__, __bss_end__;
int  ns_main(void);
void Reset_Handler_NS(void);
static void ns_default(void) { for (;;) {} }

__attribute__((section(".vectors_ns"), used))
void (* const vectors_ns[])(void) = {
    (void (*)(void))&__StackTop_NS,  /* 0: initial MSP_NS */
    Reset_Handler_NS,                /* 1: reset          */
    ns_default, ns_default, ns_default, ns_default, ns_default, ns_default,
};

void Reset_Handler_NS(void)
{
    for (uint32_t *s = &__data_load__, *d = &__data_start__; d < &__data_end__; ) *d++ = *s++;
    for (uint32_t *b = &__bss_start__; b < &__bss_end__; ) *b++ = 0;
    (void)ns_main();
    for (;;) {}
}
```

```c title="secure.c"
/* Secure side: a tiny key service plus the SAU/MPC setup that launches NS.
   Teaching example only: the "tag" is not a real MAC. */
#include <stdint.h>
#include <stddef.h>
#include <arm_cmse.h>
#include "an505.h"
#include "semi.h"

/* AN505 IoTKit Secure Privilege Control Block and MPCs (QEMU hw/misc). */
#define MPC_SSRAM0   0x58007000UL   /* ssram-0 MPC */
#define MPC_SSRAM1   0x58008000UL   /* ssram-1 MPC */
#define SECCTL       0x50080000UL   /* IoTKit secure control block */
#define NSCCFG       (*(volatile uint32_t *)(SECCTL + 0x014))
#define NSMSCEXP     (*(volatile uint32_t *)(SECCTL + 0x0D0))
#define SECRESPCFG   (*(volatile uint32_t *)(SECCTL + 0x010))
#define AHBNSPPCEXP1 (*(volatile uint32_t *)(SECCTL + 0x064))
#define REG(b, o)    (*(volatile uint32_t *)((b) + (o)))

/* The device key lives in secure RAM at a fixed address (0x38000000). */
__attribute__((section(".secret"), used))
volatile uint8_t device_key[16];

/* --- NSC entry points (reachable from NS only through the SG veneer) --- */

/* Deliberately missing the address-range check: a confused deputy. */
__attribute__((cmse_nonsecure_entry))
int ks_echo_unchecked(const uint8_t *src, uint32_t len, uint8_t *dst)
{
    for (uint32_t i = 0; i < len; i++) dst[i] = src[i];  /* trusts NS addresses */
    return 0;
}

/* Same service, but every NS-supplied range is checked first. */
__attribute__((cmse_nonsecure_entry))
int ks_echo_checked(const uint8_t *src, uint32_t len, uint8_t *dst)
{
    const uint8_t *s = cmse_check_address_range((void *)src, len,
                                                CMSE_NONSECURE | CMSE_MPU_READ);
    uint8_t *d = cmse_check_address_range(dst, len,
                                          CMSE_NONSECURE | CMSE_MPU_READWRITE);
    if (s == NULL || d == NULL) return -1;   /* range not fully NS-accessible */
    for (uint32_t i = 0; i < len; i++) d[i] = s[i];
    return 0;
}

/* volatile keeps the stores; guard shows what an overflow hits */
static volatile struct { uint8_t buf[64]; uint8_t guard[64]; } sc;

/* TOCTOU: both pointers are checked, but the length is read again after the check. */
__attribute__((cmse_nonsecure_entry))
int ks_copy_recheck(const volatile uint32_t *ns_len, const uint8_t *src)
{
    if (((uintptr_t)ns_len & 3u) != 0 ||
        cmse_check_address_range((void *)ns_len, sizeof *ns_len,
                                 CMSE_NONSECURE | CMSE_MPU_READ) == NULL) return -1;
    uint32_t len = *ns_len;                  /* check time */
    if (len > sizeof sc.buf) return -1;
    if (cmse_check_address_range((void *)src, len,
                                 CMSE_NONSECURE | CMSE_MPU_READ) == NULL) return -1;
#ifdef TOCTOU_WINDOW
    extern void toctou_window(const volatile uint32_t *p);
    toctou_window(ns_len);                   /* the DMA changes *ns_len here */
#endif
    uint32_t i;
    for (i = 0; i < *ns_len; i++)            /* use time: re-reads *ns_len */
        sc.buf[i] = src[i];
    return (int)i;
}

/* Fixed: same checks, but the length is read once and only the copy is used. */
__attribute__((cmse_nonsecure_entry))
int ks_copy_snapshot(const volatile uint32_t *ns_len, const uint8_t *src)
{
    if (((uintptr_t)ns_len & 3u) != 0 ||
        cmse_check_address_range((void *)ns_len, sizeof *ns_len,
                                 CMSE_NONSECURE | CMSE_MPU_READ) == NULL) return -1;
    uint32_t len = *ns_len;                  /* single read */
    if (len > sizeof sc.buf) return -1;
    if (cmse_check_address_range((void *)src, len,
                                 CMSE_NONSECURE | CMSE_MPU_READ) == NULL) return -1;
#ifdef TOCTOU_WINDOW
    extern void toctou_window(const volatile uint32_t *p);
    toctou_window(ns_len);                   /* same change, no effect */
#endif
    uint32_t i;
    for (i = 0; i < len; i++)
        sc.buf[i] = src[i];
    return (int)i;
}

/* Test aid: counts and clears the bytes that landed behind the buffer. */
__attribute__((cmse_nonsecure_entry))
int ks_guard_hits(void)
{
    int hits = 0;
    for (uint32_t i = 0; i < sizeof sc.guard; i++) {
        hits += sc.guard[i] != 0;
        sc.guard[i] = 0;
    }
    return hits;
}

void dma_fire_copy(uint32_t from, uint32_t to, uint32_t words);

static void setup_sau(void)
{
    /* region 0: NS code (ssram-0 NS alias 0x00100000..0x001FFFE0) */
    SAU->RNR = 0; SAU->RBAR = 0x00100000; SAU->RLAR = 0x001FFFE0 | SAU_RLAR_ENABLE_Msk;
    /* region 1: NS RAM (ssram-1 NS alias 0x28100000..0x281FFFE0) */
    SAU->RNR = 1; SAU->RBAR = 0x28100000; SAU->RLAR = 0x281FFFE0 | SAU_RLAR_ENABLE_Msk;
    /* region 2: NSC, only as large as the veneers (0x100F0000..0x100F003F) */
    SAU->RNR = 2; SAU->RBAR = 0x100F0000;
    SAU->RLAR = 0x100F0020 | SAU_RLAR_NSC_Msk | SAU_RLAR_ENABLE_Msk;
    /* region 3: DMA/peripheral alias the NS side drives (0x40110000..) */
    SAU->RNR = 3; SAU->RBAR = 0x40110000; SAU->RLAR = 0x40110FE0 | SAU_RLAR_ENABLE_Msk;
    SAU->CTRL = SAU_CTRL_ENABLE_Msk;
    __DSB(); __ISB();
}

/* Mark [off,off+len) of an MPC-gated bank as Non-secure (LUT bit = 1). */
static void mpc_set_ns(uint32_t mpc, uint32_t off, uint32_t len)
{
    uint32_t blk = 1u << ((REG(mpc, 0x14) & 0xF) + 5);   /* BLK_CFG: block size */
    REG(mpc, 0x00) |= 1u << 8;                           /* CTRL.AUTOINC */
    REG(mpc, 0x18) = off / blk / 32;                     /* BLK_IDX */
    for (uint32_t w = 0; w < len / blk / 32; w++)
        REG(mpc, 0x1C) = 0xFFFFFFFFu;                    /* BLK_LUT */
}

int secure_main(void)
{
    SCB->SHCSR |= SCB_SHCSR_SECUREFAULTENA_Msk;

    { static const uint8_t k[16] = "KEY-0123456789AB";
      for (int i = 0; i < 16; i++) device_key[i] = k[i]; }

    /* Open the NS halves: ssram-0 offset 0x100000 (code), ssram-1 offset 0x100000 (RAM). */
    mpc_set_ns(MPC_SSRAM0, 0x00100000, 0x00100000);
    mpc_set_ns(MPC_SSRAM1, 0x00100000, 0x00100000);
    NSCCFG = 1;                 /* allow NSC in the 0x1000_0000 code region */
    AHBNSPPCEXP1 |= 1u;         /* let NS configure dma0 registers */
#ifdef DMA_MASTER_NS
    NSMSCEXP |= 1u << 16;       /* mark the dma0 bus master Non-secure (bit 16+i) */
    SECRESPCFG |= 1u;           /* blocked master accesses fault, not RAZ/WI */
#endif
    setup_sau();

    s_puthex("S: device_key at ", (uint32_t)(uintptr_t)device_key);

    /* Start the NS image: VTOR_NS, MSP_NS, then BXNS to its reset handler. */
    const uint32_t *ns_vec = (const uint32_t *)0x00100000;
    SCB_NS->VTOR = 0x00100000;
    __TZ_set_MSP_NS(ns_vec[0]);
    typedef void (*ns_reset_t)(void) __attribute__((cmse_nonsecure_call));
    ns_reset_t ns_reset = (ns_reset_t)cmse_nsfptr_create(ns_vec[1]);
    s_puts("S: entering Non-secure\n");
    ns_reset();
    return 0;
}
```

```c title="dma.c"
/* Secure helper: drive PL081 DMA channel 0 for a memory-to-memory copy.
   QEMU runs the whole transfer synchronously when the channel is enabled. */
#include <stdint.h>
#define PL081   0x40110000UL
#define REG(o)  (*(volatile uint32_t *)(PL081 + (o)))
#define CH0(o)  (*(volatile uint32_t *)(PL081 + 0x100 + (o)))

void dma_fire_copy(uint32_t from, uint32_t to, uint32_t words)
{
    REG(0x030) = 1;                 /* DMACConfiguration: enable controller   */
    CH0(0x00)  = from;              /* C0SrcAddr                              */
    CH0(0x04)  = to;                /* C0DestAddr                             */
    CH0(0x08)  = 0;                 /* C0LLI: single transfer                 */
    /* C0Control: size=words, SWidth=DWidth=word(2), src+dst increment        */
    CH0(0x0C)  = (words & 0xFFF) | (2u << 18) | (2u << 21) | (1u << 26) | (1u << 27);
    CH0(0x10)  = 1;                 /* C0Configuration: enable channel, flow=0 */
}

/* Fires the DMA to overwrite one NS word with a larger length value,
   standing in for an asynchronous NS master that changes memory mid-call. */
static volatile uint32_t forged_len = 100;
void toctou_window(const volatile uint32_t *p)
{
    dma_fire_copy((uint32_t)(uintptr_t)&forged_len, (uint32_t)(uintptr_t)p, 1);
    __asm__ volatile("dsb" ::: "memory");   /* DMA write completed */
}
```

```c title="nonsecure.c"
/* Non-secure side: probes each boundary. One scenario per build (-DSCENARIO=n). */
#include <stdint.h>
#include <stddef.h>
#include "semi.h"

/* NSC entries, resolved from the Secure import library. */
extern int ks_echo_unchecked(const uint8_t *src, uint32_t len, uint8_t *dst);
extern int ks_echo_checked(const uint8_t *src, uint32_t len, uint8_t *dst);
extern int ks_copy_recheck(const volatile uint32_t *ns_len, const uint8_t *src);
extern int ks_copy_snapshot(const volatile uint32_t *ns_len, const uint8_t *src);
extern int ks_guard_hits(void);

#define SECURE_KEY_ADDR 0x38000000UL
#define PL081 0x40110000UL
#define DREG(o)  (*(volatile uint32_t *)(PL081 + (o)))
#define DCH0(o)  (*(volatile uint32_t *)(PL081 + 0x100 + (o)))

static uint8_t ns_buf[128];
static volatile uint32_t ns_len;

static void dump16(const char *label, const volatile uint8_t *p)
{
    s_puts(label);
    static const char hex[] = "0123456789abcdef";
    char line[50]; int k = 0;
    for (int i = 0; i < 16; i++) { line[k++]=hex[(p[i]>>4)&0xF]; line[k++]=hex[p[i]&0xF]; line[k++]=' '; }
    line[k++]='\n'; line[k]='\0'; s_puts(line);
}

int ns_main(void)
{
#if SCENARIO == 1
    s_puts("NS: reading secure key at 0x38000000 directly\n");
    volatile uint32_t v = *(volatile uint32_t *)SECURE_KEY_ADDR;
    s_puthex("NS: got ", v);                         /* not reached */
#elif SCENARIO == 2
    s_puts("NS: calling into secure past the SG veneer\n");
    uintptr_t body = (uintptr_t)ks_echo_unchecked + 4;   /* the B.W, not the SG */
    ((void (*)(void))(body | 1))();                   /* not reached */
#elif SCENARIO == 3
    for (int i = 0; i < 16; i++) ns_buf[i] = 0;
    s_puts("NS: confused deputy -- ask secure to copy its key into my buffer\n");
    ks_echo_unchecked((const uint8_t *)SECURE_KEY_ADDR, 16, ns_buf);
    dump16("NS: unchecked gave ", ns_buf);
    for (int i = 0; i < 16; i++) ns_buf[i] = 0;
    int rc = ks_echo_checked((const uint8_t *)SECURE_KEY_ADDR, 16, ns_buf);
    s_puthex("NS: checked returned ", (uint32_t)rc);
    dump16("NS: checked gave   ", ns_buf);
    rc = ks_echo_checked(ns_buf, 16, ns_buf + 64);    /* an honest request */
    s_puthex("NS: checked (my own buffers) returned ", (uint32_t)rc);
    int rw = ks_echo_checked(ns_buf, 0xFFFFFFF0u, ns_buf + 64);  /* length wraps around */
    s_puthex("NS: checked (wrapping len) returned ", (uint32_t)rw);
#elif SCENARIO == 4
    for (int i = 0; i < 128; i++) ns_buf[i] = 0x5A;
    ns_len = 16;
    int a = ks_copy_recheck(&ns_len, ns_buf);
    s_puthex("NS: recheck copied bytes = ", (uint32_t)a);
    s_puthex("NS:   bytes behind the buffer = ", (uint32_t)ks_guard_hits());
    ns_len = 16;
    int b = ks_copy_snapshot(&ns_len, ns_buf);
    s_puthex("NS: snapshot copied bytes = ", (uint32_t)b);
    s_puthex("NS:   bytes behind the buffer = ", (uint32_t)ks_guard_hits());
    b = ks_copy_snapshot((const volatile uint32_t *)SECURE_KEY_ADDR, ns_buf);
    s_puthex("NS: snapshot, length pointer = secure key: ", (uint32_t)b);
#elif SCENARIO == 6
    for (int i = 0; i < 16; i++) ns_buf[i] = 0xAA;
    s_puts("NS: programming the DMA to copy the secure key into my buffer\n");
    DREG(0x030) = 1;                                  /* controller enable      */
    DCH0(0x00)  = SECURE_KEY_ADDR;                    /* src = secure key       */
    DCH0(0x04)  = (uint32_t)(uintptr_t)ns_buf;        /* dst = my NS buffer     */
    DCH0(0x08)  = 0;
    DCH0(0x0C)  = 4 | (2u<<18) | (2u<<21) | (1u<<26) | (1u<<27);  /* 4 words    */
    DCH0(0x10)  = 1;                                  /* channel enable -> runs */
    dump16("NS: DMA delivered ", ns_buf);
#endif
    s_puts("NS: done\n");
    s_exit();
    return 0;
}
```

</details>

## 관련 항목

- [Ch 3: MCU 크립토 — AES·SHA API와 하드웨어 가속 검증](/blog/embedded/embedded-security/chapter03-mcu-crypto) — 이 글이 "어디에 둘 것인가"로 이어받는, 키와 알고리즘을 고르는 앞 장
- [Ch 5: OP-TEE — CA·TA 호출과 보안 저장소](/blog/embedded/embedded-security/chapter05-tee) — 이 경계 위에서 도는 secure OS와 TA의 신뢰 경계
- [Ch 7: 사이드채널 공격](/blog/embedded/embedded-security/chapter07-side-channel) — 경계가 막은 키를 전력·타이밍으로 우회해 빼내는 물리 공격
- [Modern Recipes 2-09: TrustZone-M 기초](/blog/embedded/modern-recipes/part2-09-trustzone-m) — NSC·SG·SAU/IDAU의 기본 문법과 QEMU 실행
- [Practical RTOS Internals 4-11: TrustZone과 TF-M](/blog/embedded/rtos/practical-internals/part4-11-trustzone-tfm) — CMSE veneer 생성과 FreeRTOS 태스크별 secure context
- [BSP Ch 7: TF-A·TrustZone 통합](/blog/embedded/bsp/chapter07-tfa-trustzone) — Cortex-A의 BL 단계와 BL31 부팅
