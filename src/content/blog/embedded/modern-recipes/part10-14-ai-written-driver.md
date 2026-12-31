---
title: "AI가 써 준 드라이버가 컴파일됩니다 — 맞는지는 어떻게 확인하나"
slug: "embedded/modern-recipes/part10-14-ai-written-driver"
date: 2026-12-31T21:00:00
description: "AI 코딩 도우미가 쓴 드라이버는 경고 없이 컴파일돼도 틀릴 수 있습니다. 플래시 섹터를 지우는 함수 하나를 매뉴얼로 만든 가짜 레지스터에 걸어 다른 섹터를 지우는 버그와 숨은 오류를 찾고, 무엇을 주고 어떤 순서로 검토할지 정리합니다."
series: "Modern Embedded Recipes"
seriesOrder: 177
tags: [recipes, testing, code-review, flash, stm32]
topics: ["embedded"]
draft: true
---

## 한 줄 요약

> **"컴파일은 이름이 있는지만 봅니다. 하드웨어가 그렇게 움직이는지는 매뉴얼과 시험이 봅니다."** 시험의 기준은 AI가 쓴 코드가 아니라 매뉴얼의 문장에서 가져옵니다.

## 어떤 상황에서 쓰나

STM32F407의 내부 플래시에 설정과 로그를 저장하려고 합니다. 설정은 섹터 2에, 로그는 섹터 5에 둡니다. AI 코딩 도우미에게 섹터를 지우는 함수를 부탁했더니 몇 초 만에 나왔습니다. 레지스터 이름도 맞아 보이고, 빌드하면 경고가 하나도 없습니다. **이제 이 함수를 써도 될까요?**

이 글은 그 함수를 끝까지 따라갑니다. 먼저 틀린 곳을 시험으로 찾고, 시험이 못 찾는 것을 매뉴얼로 찾은 다음, 다음번에 도우미에게 무엇을 주고 무엇부터 볼지 정리합니다. 어떤 도우미를 쓰든 순서는 같습니다.

예제의 출처를 먼저 밝힙니다. 이 글의 코드는 AI 모델이 썼고, **틀린 곳은 설명하려고 일부러 넣은 것**입니다. 특정 제품이 내놓은 답을 옮긴 것이 아니며, AI가 이런 실수를 얼마나 자주 하는지는 이 글로 알 수 없습니다.

Apple clang 21과 GCC 16.2.0(`arm-none-eabi-gcc`)으로 macOS에서 실행했습니다. **실제 보드와 QEMU에서는 실행하지 않았습니다.**

## 1. 그럴듯한 첫 번째 코드

잠금을 풀고, 섹터 번호를 넣고, 시작하고, 끝나기를 기다린 뒤 다시 잠그는 함수입니다.

```c title="draft1.c"
/* flash_erase.c, first version */
#include "stm32f4xx.h"
#include "flash_erase.h"

int flash_erase_sector(FLASH_TypeDef *f, uint32_t sector, uint32_t timeout_ms)
{
    (void)timeout_ms;
    f->KEYR = 0x45670123u;                       /* unlock FLASH_CR */
    f->KEYR = 0xCDEF89ABu;

    while (f->SR & FLASH_SR_BSY) { }             /* wait for previous operation */

    f->CR |= FLASH_CR_PSIZE_1 | FLASH_CR_SER | (sector << FLASH_CR_SNB_Pos);
    f->CR |= FLASH_CR_STRT;

    while (f->SR & FLASH_SR_BSY) { }             /* wait for completion */

    f->SR |= FLASH_SR_EOP;                       /* clear end-of-operation flag */
    if (f->SR & (FLASH_SR_WRPERR | FLASH_SR_PGAERR | FLASH_SR_PGPERR | FLASH_SR_PGSERR))
        return FLASH_FAILED;

    f->CR &= ~FLASH_CR_SER;
    f->CR |= FLASH_CR_LOCK;                      /* lock again */
    return FLASH_OK;
}
```

`timeout_ms`를 쓰지 않는 것이 눈에 걸리지만 `(void)`로 경고를 없앴습니다. 나머지는 자연스럽게 읽힙니다. ST의 헤더로 빌드합니다.

```bash
arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -ffreestanding -DSTM32F407xx \
  -O2 -Wall -Wextra -fanalyzer -Iinc -I. -c draft1.c -o drv.o
```

아무것도 찍히지 않습니다. `-fanalyzer`까지 켰는데도 그렇습니다. 여기서 알 수 있는 것은 `FLASH_CR_SER` 같은 이름이 이 칩의 헤더에 있다는 것뿐입니다. 이름이 있다는 것도 의미는 있습니다. 다른 칩의 레지스터를 가져왔다면 대개 여기서 걸립니다. 하지만 `(1u << 16)`처럼 숫자로 적었다면 그마저도 걸리지 않습니다. 그래서 **비트는 숫자가 아니라 제조사 헤더의 이름으로 쓰게 합니다.**

## 2. 시험의 기준은 매뉴얼에서 가져옵니다

도우미에게 시험까지 부탁하면 보통 정상 동작부터 확인합니다. 섹터 5를 지우고 0이 돌아왔는지 보는 식입니다. 뒤에서 보겠지만 이 코드는 그 시험을 통과합니다. 같은 대화에서 나온 시험은 코드와 **같은 오해를 품을 수 있습니다.** 플래그를 잘못 이해했다면 가짜 레지스터도 잘못 이해한 대로 만들기 때문입니다.

그래서 가짜 레지스터는 코드를 보지 않고 매뉴얼만 보고 만듭니다. RM0090 Rev 23의 3.6절과 3.9절에서 필요한 문장은 여섯 개입니다.

| 매뉴얼의 내용 | 가짜가 하는 일 |
| --- | --- |
| `CR`은 리셋 뒤 잠겨 있고, KEY1과 KEY2를 차례로 써야 풀린다 | 잠긴 동안 `CR`에 쓴 값을 버린다 |
| `SR`의 오류 플래그와 `EOP`는 `rc_w1`, 곧 1을 쓰면 지워진다 | `SR`에 1을 쓴 비트만 0으로 만든다 |
| `CR`의 `SNB`(비트 6:3)가 지울 섹터의 번호다 | `STRT`를 쓸 때의 `SNB`를 보고 그 섹터를 지운다 |
| 보호된 섹터를 지우려 하면 `WRPERR`이 선다 | 지우지 않고 `WRPERR`을 세운다 |
| `EOP`는 `EOPIE`가 1일 때만 선다 | `EOPIE`가 0이면 `EOP`를 세우지 않는다 |
| `BSY`가 1일 때 `CR`에 쓰면 버스가 멈춘다 | 시험을 실패로 끝낸다 |

이 표를 `test.cpp`의 `model_read()`와 `model_write()`로 옮겼습니다. 드라이버는 한 글자도 바꾸지 않습니다. PC에서 빌드할 때만 `stm32f4xx.h`를 같은 이름의 가짜 헤더로 바꿔, `f->SR`을 읽거나 쓰면 가짜 함수가 불리게 합니다. 비트 이름은 제조사 헤더에서 `grep`으로 뽑아 씁니다. 여기서 다시 손으로 적으면 같은 오타를 두 번 할 수 있습니다.

시험은 다섯 개입니다. 정상 동작 하나에, 도우미의 시험에서 빠지기 쉬운 넷을 더했습니다.

- 섹터 5를 지운다.
- **두 번 부른다.** 섹터 2를 지우고 이어서 섹터 5를 지운다.
- **실패시킨다.** 보호된 섹터를 지우고, 실패한 다음에도 다시 쓸 수 있는지 본다.
- **범위를 벗어난다.** 없는 섹터 16을 지운다.
- **끝나지 않는다.** `BSY`가 계속 1이다.

## 3. 실행하면 넷이 실패합니다

[글 끝](#전체-파일)의 `build.sh`로 `draft1.c`를 빌드하고 실행한 결과입니다.

```text
ok   erases_sector_5
     line 80: only(2, 5)
FAIL erases_2_then_5
     line 84: flash_erase_sector(&dev, 5, 100) == FLASH_FAILED
     line 87: only(6, 6)
FAIL reports_protected_sector
     line 90: flash_erase_sector(&dev, 16, 100) == FLASH_BAD_ARG
     line 91: only(-1, -1)
FAIL rejects_sector_16
     endless loop
FAIL gives_up_when_busy_stays
4 failed
```

`only(2, 5)`는 "섹터 2와 5만 한 번씩 지워졌는가"를 묻습니다. 정상 동작 시험만 있었다면 첫 줄의 `ok`만 보고 끝났을 것입니다.

### 두 번째 호출이 다른 섹터를 지웁니다

`SNB`를 `|=`로 넣은 것이 원인입니다. 함수는 끝날 때 `SER`만 지우고 `SNB`는 남겨 둡니다. 다음 호출에서 남은 값 2(`0010`)에 5(`0101`)를 OR하면 7(`0111`)이 됩니다. **로그를 지우라고 했는데 섹터 7이 지워지고, 함수는 성공을 돌려줍니다.** 섹터 7에 펌웨어의 일부가 있었다면 그 자리에서 망가집니다.

여러 비트로 된 필드는 OR로 바꿀 수 없습니다. 먼저 그 필드를 0으로 만들거나 전체 값을 새로 씁니다.

### 지우지 못했는데 성공이라고 합니다

보호된 섹터를 지웠는데 `FLASH_FAILED`가 돌아오지 않았습니다. 범인은 이 줄입니다.

```c
f->SR |= FLASH_SR_EOP;
```

`|=`는 읽고, OR하고, 다시 씁니다. 읽은 값에 `WRPERR`이 1로 들어 있고, 그 1을 그대로 다시 쓰니 `WRPERR`도 지워집니다. 오류를 확인하는 `if`는 바로 다음 줄에 있습니다. 확인하기 직전에 증거를 지운 셈입니다. 1을 써서 지우는 레지스터에는 **`|=`를 쓰지 않고 지울 비트만 대입합니다.** ST의 HAL도 `__HAL_FLASH_CLEAR_FLAG()`에서 `FLASH->SR = (__FLAG__)`로 씁니다.

### 두 줄을 고치면 가려졌던 버그가 나옵니다

두 곳의 `|=`를 `=`로 바꿔 `draft2.c`로 저장하고 다시 돌립니다. 섹터 시험은 통과하고, 보호된 섹터 시험은 다른 줄에서 실패합니다.

```text
ok   erases_2_then_5
     line 85: m.cr & FLASH_CR_LOCK
     line 86: flash_erase_sector(&dev, 6, 100) == FLASH_OK
FAIL reports_protected_sector
```

이제 오류를 알아보니 `return FLASH_FAILED`가 실행됩니다. 그런데 그 길에는 다시 잠그는 줄도, 오류 플래그를 지우는 줄도 없습니다. 플래시는 풀린 채로 남고, 다음 번의 멀쩡한 지우기까지 남은 플래그 때문에 실패로 보고됩니다. 앞의 버그가 이 길을 한 번도 지나지 않게 막고 있었습니다. **하나를 고칠 때마다 시험을 처음부터 다시 돌려야 하는 이유입니다.**

나머지 둘은 단순합니다. 섹터 16은 필드의 네 비트를 넘어 예약 비트인 7번에 1을 씁니다. 가짜는 예약 비트를 무시하므로 섹터 0을 지웠습니다. 실제 칩이 어떻게 하는지는 매뉴얼에 없습니다. 그러니 레지스터를 건드리기 전에 거절합니다. `BSY` 대기에는 시간 제한을 넣습니다.

예약 비트에서는 헤더도 그대로 믿으면 안 됩니다. `stm32f407xx.h`(v2.6.10)의 `FLASH_CR_SNB_Msk`는 `0x1F << 3`으로 다섯 비트입니다. RM0090에서 다섯 비트는 STM32F42x/43x의 것이고, STM32F405/407은 네 비트에 7번이 예약입니다. 헤더와 매뉴얼이 다르면 **내 칩의 레지스터 표**를 따르고, 차이를 주석으로 남깁니다.

## 4. 고친 코드

앞에서 찾은 것을 모두 고치고, 지운 뒤 캐시를 비우는 함수를 더했습니다. 캐시 이야기는 5절에서 합니다.

```c title="fixed.c"
/* flash_erase.c, after the review */
#include "stm32f4xx.h"
#include "flash_erase.h"

#define ERRORS (FLASH_SR_WRPERR | FLASH_SR_PGAERR | FLASH_SR_PGPERR | FLASH_SR_PGSERR)

static int wait_idle(FLASH_TypeDef *f, uint32_t timeout_ms)
{
    uint32_t start = now_ms();
    while (f->SR & FLASH_SR_BSY)
        if (now_ms() - start >= timeout_ms) return FLASH_TIMEOUT;
    return FLASH_OK;
}

static void flush_caches(FLASH_TypeDef *f)       /* a cache may be reset only while it is off */
{
    uint32_t on = f->ACR & (FLASH_ACR_ICEN | FLASH_ACR_DCEN);
    f->ACR &= ~(FLASH_ACR_ICEN | FLASH_ACR_DCEN);
    f->ACR |= FLASH_ACR_ICRST | FLASH_ACR_DCRST;
    f->ACR &= ~(FLASH_ACR_ICRST | FLASH_ACR_DCRST);
    f->ACR |= on;
}

int flash_erase_sector(FLASH_TypeDef *f, uint32_t sector, uint32_t timeout_ms)
{
    if (sector > 11u) return FLASH_BAD_ARG;      /* STM32F405/407: sectors 0 to 11 */
    if (wait_idle(f, timeout_ms) != FLASH_OK) return FLASH_TIMEOUT;

    if (f->CR & FLASH_CR_LOCK) {
        f->KEYR = 0x45670123u;
        f->KEYR = 0xCDEF89ABu;
    }
    f->SR = FLASH_SR_EOP | ERRORS;               /* rc_w1: plain write, old flags only */

    f->CR = FLASH_CR_PSIZE_1 | FLASH_CR_SER | (sector << FLASH_CR_SNB_Pos);
    f->CR |= FLASH_CR_STRT;

    /* Still busy: a write to CR would stall the bus, so leave CR alone. */
    if (wait_idle(f, timeout_ms) != FLASH_OK) return FLASH_TIMEOUT;

    uint32_t failed = f->SR & ERRORS;            /* read the result before clearing it */
    f->SR = failed;
    f->CR &= ~(FLASH_CR_SER | FLASH_CR_SNB);
    f->CR |= FLASH_CR_LOCK;                      /* on success and on failure */
    flush_caches(f);
    return failed ? FLASH_FAILED : FLASH_OK;
}
```

같은 시험이 모두 통과합니다.

```text
ok   erases_sector_5
ok   erases_2_then_5
ok   reports_protected_sector
ok   rejects_sector_16
ok   gives_up_when_busy_stays
0 failed
```

시간 초과 뒤에 `CR`을 잠그지 않는 것은 빠뜨린 것이 아닙니다. `BSY`가 1일 때 `CR`에 쓰면 버스가 멈추기 때문에, "실패하면 잠근다"를 기계적으로 넣으면 시간 제한이 소용없어집니다. `FLASH_TIMEOUT`을 받은 쪽은 플래시를 더 쓰지 않고 오류로 다룹니다.

## 5. 시험이 못 본 것은 읽어서 찾습니다

`flush_caches()`는 어느 시험도 요구하지 않았습니다. 빼도 다섯 개가 모두 통과합니다. 매뉴얼의 "Programming and caches" 항목을 읽어야 나옵니다. 지운 섹터의 옛 내용이 캐시에 남을 수 있으니, 캐시를 끈 상태에서 비우라는 내용입니다. 가짜는 **내가 옮긴 문장만큼만** 알고 있습니다.

같은 항목에는 `DCRST`와 `ICRST`가 `FLASH_CR`에 있다고 적혀 있습니다. 레지스터 표를 보면 두 비트는 `FLASH_ACR`에 있습니다. 매뉴얼의 설명 한 단락만 도우미에게 주면 이런 어긋남도 코드로 들어옵니다. 설명과 레지스터 표를 함께 줘야 합니다.

가짜로는 볼 수 없는 것도 남습니다.

- **CPU가 멈춥니다.** STM32F407은 지우는 동안 플래시를 읽을 수 없습니다. 이 함수가 플래시에서 실행되면 다음 명령을 가져올 때 기다리게 되고, 플래시에 있는 인터럽트 핸들러도 늦어집니다. 그동안 `now_ms()`를 올리는 SysTick도 밀리므로, 시간 제한이 제때 동작하려면 이 코드와 관련 핸들러가 RAM에 있어야 합니다.
- **전압입니다.** `PSIZE`는 공급 전압이 허락하는 값이어야 합니다. 코드의 x32가 내 보드에 맞는지는 회로도와 데이터시트로 확인합니다.
- **`volatile`과 최적화입니다.** ST의 헤더는 레지스터를 `__IO`(`volatile`)로 선언하지만, 가짜 헤더에서는 함수 호출이라 `volatile`이 빠져도 드러나지 않습니다.

보드에서는 섹터 2와 5에 무늬를 써 두고 하나씩 지운 다음, 플래시 전체를 읽어 다른 섹터가 그대로인지 비교합니다. 이 시험은 아직 하지 않았습니다. PC와 QEMU, 보드 가운데 어디서 무엇을 시험할지는 이 시리즈의 호스트 시험 편(10-13)이 더 자세히 다룹니다.

## 6. 검토하는 순서

싸게 확인할 수 있고, 틀리면 뒤의 확인이 헛수고가 되는 것부터 봅니다.

| 순서 | 볼 것 | 확인하는 방법 |
| --- | --- | --- |
| 1 | 레지스터와 비트의 이름 | 제조사 헤더로 빌드한다. 숫자로 적힌 주소와 비트를 찾아 이름으로 바꾼다 |
| 2 | 필드와 예약 비트 | 내 칩의 레지스터 표와 비트 폭을 비교한다. 필드를 OR로만 넣은 곳을 찾는다 |
| 3 | 1을 써서 지우는 플래그 | 표에서 `rc_w1`인 레지스터에 `\|=`나 `&=`를 쓴 곳을 찾는다 |
| 4 | 순서와 조건 | 매뉴얼의 절차 번호를 코드 옆에 적어 본다. "only if", "must", "before"가 든 문장을 하나씩 대조한다 |
| 5 | 기다리는 곳 | 모든 `while`에 끝나는 조건이 있는지, 시간을 재는 시계가 그때도 가는지 본다 |
| 6 | 오류가 나가는 길 | `return`마다 잠금, 플래그, 인터럽트 상태가 어떻게 남는지 적는다 |
| 7 | 인터럽트와 함께 쓰는 값 | ISR과 `main()`이 함께 고치는 변수와 레지스터를 표시한다. `volatile`은 읽고 고쳐 쓰는 동작을 하나로 묶어 주지 않는다 |
| 8 | 배리어 | DMA를 시작하기 전, 인터럽트를 끈 뒤처럼 순서가 중요한 곳에 근거가 있는지 본다. 이유 없이 뿌려진 `__DSB()`도 묻는다 |

7번의 틈은 눈으로 찾기 어렵습니다. 인터럽트를 모든 명령 사이에 넣어 보는 방법은 [10-09](/blog/embedded/modern-recipes/part10-09-timing-race-diag)에 있습니다. 누가 어느 변수를 쓰는지 나눈 예는 [4-07의 링 버퍼](/blog/embedded/modern-recipes/part4-07-uart-driver)를 보면 됩니다.

도우미에게 검토를 부탁하는 것도 좋지만, "맞나요?"보다 "`rc_w1` 레지스터에 읽고 고쳐 쓰는 곳을 모두 찾아 줄 번호로 답하세요"가 낫습니다. 답을 매뉴얼과 바로 대조할 수 있기 때문입니다.

## 7. 처음부터 무엇을 줄까

1절의 코드에는 실패했을 때 어떻게 해야 하는지가 어디에도 정해져 있지 않았습니다. 요청에 다음과 같이 적으면 틀렸을 때 비교할 기준도 함께 생깁니다.

```text
Target: STM32F407VG, bare metal, called from main() only, never from an ISR.
Sources: attached RM0090 Rev 23 sections 3.6.1-3.6.4 and the FLASH_ACR/SR/CR
  register tables for STM32F405xx/07xx; attached stm32f407xx.h (v2.6.10).
Task: int flash_erase_sector(FLASH_TypeDef *f, uint32_t sector, uint32_t timeout_ms)
Errors: bad sector -> FLASH_BAD_ARG with no register access;
  protection error -> FLASH_FAILED, flags cleared, CR locked again;
  BSY too long -> FLASH_TIMEOUT.
Do not touch: option bytes, interrupts, any register outside FLASH.
Use only bit names from the attached header. Next to each step, name the
  manual section it comes from. If the documents do not say, write UNKNOWN.
```

마지막 두 줄이 검토 시간을 줄여 줍니다. 다만 적힌 절 번호도 틀릴 수 있으니 직접 펴서 확인합니다. 이 요청문은 이 글의 결과를 거꾸로 정리한 것이고, 도우미에게 넣어 결과를 비교해 보지는 않았습니다.

**보내도 되는 자료인지**를 먼저 봅니다. 키, 비밀번호, 고객 데이터는 넣지 않고, NDA(Non-Disclosure Agreement, 비밀유지계약)를 맺고 받은 데이터시트와 회사 코드는 그 도구에 보내도 되는지 계약과 회사 규정으로 확인합니다.

**라이선스**도 확인합니다. 받은 코드가 공개된 코드와 비슷할 수 있으므로 외부 코드를 들일 때와 같은 검사를 거치고, 어떤 도구를 썼는지 커밋에 남깁니다. 판단이 서지 않으면 회사의 라이선스 담당자에게 묻습니다.

## 8. 누가 책임지나

코드를 넣은 사람입니다. Linux 커널의 `coding-assistants.rst`(v7.4)는 이것을 분명하게 적었습니다. AI가 만든 코드를 검토하고, 라이선스를 지키고, `Signed-off-by`를 붙이고, 기여에 전적으로 책임지는 것은 제출하는 사람입니다. AI는 `Signed-off-by`를 붙일 수 없습니다.

회사 코드에도 같은 기준을 쓸 수 있습니다. **각 줄이 왜 필요한지 매뉴얼의 어느 절로 설명할 수 없으면 아직 넣지 않습니다.** 제품이 나간 뒤 문제가 생겼을 때 어떤 기록이 필요한지는 [Embedded Security 10장](/blog/embedded/embedded-security/chapter10-sdlc)에서 다룹니다.

## 전체 파일

`draft1.c`와 `fixed.c`는 본문에 있습니다. `inc/`에는 ST의 [cmsis-device-f4 v2.6.10](https://github.com/STMicroelectronics/cmsis-device-f4/tree/v2.6.10/Include)의 헤더와 Arm CMSIS의 `core_cm4.h`, 그리고 그 파일이 부르는 헤더를 둡니다.

<details>
<summary><code>flash_erase.h</code>, <code>fake/stm32f4xx.h</code>, <code>test.cpp</code>, <code>build.sh</code></summary>

```c title="flash_erase.h"
/* flash_erase.h */
#pragma once
#include "stm32f4xx.h"

enum { FLASH_OK = 0, FLASH_FAILED = -1, FLASH_TIMEOUT = -2, FLASH_BAD_ARG = -3 };

uint32_t now_ms(void);                           /* provided by the application */
int flash_erase_sector(FLASH_TypeDef *f, uint32_t sector, uint32_t timeout_ms);
```

```cpp title="fake/stm32f4xx.h"
// fake/stm32f4xx.h: same names as the vendor header, but every access calls the model
#pragma once
#include <stdint.h>
#include "flash_bits.h"                          // copied out of the vendor header by grep

enum { R_ACR, R_KEYR, R_SR, R_CR };
uint32_t model_read(int reg);
void     model_write(int reg, uint32_t value);

template <int R> struct Reg {
    operator uint32_t() const { return model_read(R); }
    void operator=(uint32_t v)  { model_write(R, v); }
    void operator|=(uint32_t v) { model_write(R, model_read(R) | v); }
    void operator&=(uint32_t v) { model_write(R, model_read(R) & v); }
};
struct FLASH_TypeDef { Reg<R_ACR> ACR; Reg<R_KEYR> KEYR; Reg<R_SR> SR; Reg<R_CR> CR; };
```

```cpp title="test.cpp"
// test.cpp: model of the STM32F407 flash interface, written from RM0090 3.6 and 3.9
#include <stdio.h>
#include "flash_erase.h"

static struct {
    uint32_t acr, sr, cr, ms;
    int keys, busy_reads, erased[12], protected_sector;
    bool stuck;
} m;

static const uint32_t W1C = FLASH_SR_EOP | FLASH_SR_WRPERR | FLASH_SR_PGAERR
                          | FLASH_SR_PGPERR | FLASH_SR_PGSERR;

static void start_erase()
{
    uint32_t s = (m.cr >> 3) & 15u;              // SNB[3:0], bits 6:3
    if (s > 11 || (int)s == m.protected_sector) {
        m.sr |= FLASH_SR_WRPERR;
        m.cr &= ~FLASH_CR_STRT;
        return;
    }
    m.erased[s]++;
    m.sr |= FLASH_SR_BSY;
    m.busy_reads = 3;
}

uint32_t model_read(int reg)
{
    if (reg == R_ACR) return m.acr;
    if (reg == R_CR)  return m.cr;
    if (reg != R_SR)  return 0;
    m.ms++;
    if (m.ms > 100000) throw "endless loop";
    uint32_t v = m.sr;
    if ((m.sr & FLASH_SR_BSY) && !m.stuck && --m.busy_reads == 0) {
        m.sr &= ~FLASH_SR_BSY;
        m.cr &= ~FLASH_CR_STRT;
        if (m.cr & FLASH_CR_EOPIE) m.sr |= FLASH_SR_EOP;
    }
    return v;
}

void model_write(int reg, uint32_t v)
{
    if (reg == R_ACR) m.acr = v;
    if (reg == R_SR)  m.sr &= ~(v & W1C);        // writing 1 clears, writing 0 does nothing
    if (reg == R_KEYR) {
        m.keys = (v == 0x45670123u) ? 1 : (m.keys == 1 && v == 0xCDEF89ABu) ? 2 : 0;
        if (m.keys == 2) m.cr &= ~FLASH_CR_LOCK;
    }
    if (reg == R_CR) {
        if (m.sr & FLASH_SR_BSY) throw "CR written while BSY";
        if (m.cr & FLASH_CR_LOCK) return;
        m.cr = v;
        if ((v & FLASH_CR_STRT) && (v & FLASH_CR_SER)) start_erase();
    }
}

uint32_t now_ms(void) { return m.ms; }

static FLASH_TypeDef dev;
static int failed;
#define CHECK(x) do { if (!(x)) { printf("     line %d: %s\n", __LINE__, #x); ok = false; } } while (0)
#define TEST(name) static void name(bool &ok)

static int only(int a, int b)                    // 1 if exactly these sectors were erased
{
    for (int s = 0; s < 12; s++)
        if (m.erased[s] != ((s == a || s == b) ? 1 : 0)) return 0;
    return 1;
}

TEST(erases_sector_5) {
    CHECK(flash_erase_sector(&dev, 5, 100) == FLASH_OK);
    CHECK(only(5, 5));
}
TEST(erases_2_then_5) {
    CHECK(flash_erase_sector(&dev, 2, 100) == FLASH_OK);
    CHECK(flash_erase_sector(&dev, 5, 100) == FLASH_OK);
    CHECK(only(2, 5));
}
TEST(reports_protected_sector) {
    m.protected_sector = 5;
    CHECK(flash_erase_sector(&dev, 5, 100) == FLASH_FAILED);
    CHECK(m.cr & FLASH_CR_LOCK);
    CHECK(flash_erase_sector(&dev, 6, 100) == FLASH_OK);
    CHECK(only(6, 6));
}
TEST(rejects_sector_16) {
    CHECK(flash_erase_sector(&dev, 16, 100) == FLASH_BAD_ARG);
    CHECK(only(-1, -1));
}
TEST(gives_up_when_busy_stays) {
    m.stuck = true;
    CHECK(flash_erase_sector(&dev, 5, 100) == FLASH_TIMEOUT);
}

static void run(const char *name, void (*t)(bool &))
{
    bool ok = true;
    m = {};
    m.cr = FLASH_CR_LOCK;                        // reset value 0x80000000
    m.protected_sector = -1;
    try { t(ok); } catch (const char *why) { printf("     %s\n", why); ok = false; }
    printf("%s %s\n", ok ? "ok  " : "FAIL", name);
    failed += !ok;
}
#define RUN(t) run(#t, t)

int main()
{
    RUN(erases_sector_5);
    RUN(erases_2_then_5);
    RUN(reports_protected_sector);
    RUN(rejects_sector_16);
    RUN(gives_up_when_busy_stays);
    printf("%d failed\n", failed);
    return failed != 0;
}
```

`build.sh`는 헤더의 `UL`을 `U`로 바꿉니다. `unsigned long`이 PC에서는 64비트라, 그대로 두면 칩에서는 없는 경고가 나옵니다.

```bash title="build.sh"
#!/bin/sh
set -e
grep -E '^#define FLASH_(ACR|SR|CR)_' inc/stm32f407xx.h | sed 's/UL/U/g' > fake/flash_bits.h
arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -ffreestanding -DSTM32F407xx -O2 -Wall -Wextra -fanalyzer -Iinc -I. -c "$1" -o drv.o
clang++ -std=c++17 -O1 -g -Wall -Wextra -Ifake -I. -x c++ "$1" test.cpp -o t
./t
```

`sh build.sh draft1.c`와 `sh build.sh fixed.c`로 실행합니다.

</details>

## 정리

- 경고 없는 빌드는 이름이 맞다는 뜻입니다. 순서, 플래그, 필드의 폭은 매뉴얼과 비교합니다.
- 가짜 레지스터와 시험은 코드가 아니라 매뉴얼의 문장에서 만듭니다.
- 정상 동작 말고 두 번 부르기, 실패시키기, 범위 벗어나기, 끝나지 않기를 시험합니다.
- 버그 하나가 다른 버그를 가립니다. 고칠 때마다 처음부터 다시 돌립니다.
- 시험은 옮겨 적은 문장만큼만 압니다. 나머지는 관련 절을 끝까지 읽고, 보드에서 확인합니다.

## 참고 자료

- [RM0090](https://www.st.com/resource/en/reference_manual/rm0090-stm32f405415-stm32f407417-stm32f427437-and-stm32f429439-advanced-armbased-32bit-mcus-stmicroelectronics.pdf) Rev 23 — 3.6.1절(잠금 해제), 3.6.3절(섹터 지우기), 3.6.4절(캐시), 3.6.6절과 3.9절(`FLASH_ACR`, `FLASH_SR`, `FLASH_CR`)
- [stm32f4xx-hal-driver v1.8.6](https://github.com/STMicroelectronics/stm32f4xx-hal-driver/blob/v1.8.6/Src/stm32f4xx_hal_flash_ex.c) — `FLASH_FlushCaches()`와 지운 뒤 `SER`, `SNB`를 함께 비우는 부분
- Linux v7.4 [AI Coding Assistants](https://github.com/torvalds/linux/blob/v7.4/Documentation/process/coding-assistants.rst) — 2026년 12월 31일에 읽음

## 관련 항목

- [10-09: 타이밍·Race 진단](/blog/embedded/modern-recipes/part10-09-timing-race-diag) — 인터럽트와 함께 쓰는 값의 틈 찾기
- [10-12: 포스트모템 분석](/blog/embedded/modern-recipes/part10-12-postmortem-analysis) — 시험을 빠져나간 버그가 현장에서 났을 때
- [4-07: UART 드라이버](/blog/embedded/modern-recipes/part4-07-uart-driver) — 읽는 순서로 지워지는 플래그의 예
- [Embedded Security 10장](/blog/embedded/embedded-security/chapter10-sdlc) — 누가 무엇을 근거로 출고했는지 남기기
