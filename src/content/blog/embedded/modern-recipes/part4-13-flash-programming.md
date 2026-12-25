---
title: "임베디드 Flash 프로그래밍 — Erase·Program·Read While Write"
slug: "embedded/modern-recipes/part4-13-flash-programming"
date: 2026-04-13T09:47:00
description: "STM32F405/407 내부 flash에 설정을 저장하는 도중 전원이 꺼지면 무엇이 남는지 PC 모델에서 동작마다 끊어 시험하고, 섹터 두 개로 옛 값이나 새 값을 지키는 순서와 지우기 시간, 수명을 정리합니다."
series: "Modern Embedded Recipes"
seriesOrder: 47
tags: [recipes, bare-metal, flash]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **섹터 하나에 설정을 저장하면 지우는 순간 옛 값도 새 값도 없습니다. 섹터 두 개를 두고 "반대쪽을 지운다 → 값을 옮긴다 → 헤더를 마지막에 쓴다" 순서를 지키면, 이 글의 모델에서는 어느 동작에서 전원이 꺼져도 둘 중 하나가 남았습니다.**

## 어떤 상황에서 쓰나

STM32F405/407에는 EEPROM이 없습니다. 보정값이나 통신 속도처럼 전원을 꺼도 남아야 하는 설정은 펌웨어가 들어 있는 내부 flash의 남는 섹터에 저장할 수 있습니다. 문제는 사용자가 저장 버튼을 누르고 바로 전원 플러그를 뽑을 때입니다.

이 글은 다음 질문에 답합니다. **저장하는 도중에 전원이 꺼지면 무엇이 남나요? 언제 꺼져도 옛 값이나 새 값 중 하나가 남게 하려면 어떻게 써야 하나요?**

레지스터를 다루는 드라이버와 설정 저장소를 만들고, PC에서 도는 flash 모델에 붙여 전원을 끊어 봅니다. 저장을 이루는 동작마다 일곱 가지 모습으로 끊은 뒤 다시 켜서 값을 읽습니다. 같은 소스를 Cortex-M4용으로도 빌드합니다. **실제 보드에서는 실행하지 않았습니다.** 모델이 다루지 않는 것은 [아래](#모델이-다루지-않는-것)에 적었습니다. 16 KB 섹터 두 개를 비울 수 없거나 0.5초를 멈출 때가 없는 제품이라면 [이 방식을 써도 되는지](#이-방식을-써도-되는지-정하기)부터 봅니다.

펌웨어 이미지를 통째로 바꾸는 일은 [Embedded Security Ch 6](/blog/embedded/embedded-security/chapter06-ota-update)이, SD 카드의 파일 저장은 [5-13](/blog/embedded/modern-recipes/part5-13-sd-card-fatfs)이 다룹니다.

## Flash의 규칙 — 지우면 1, 쓰면 0

RAM처럼 덮어쓸 수 있다면 고민할 일이 없습니다. Flash에서는 쓰기가 비트를 1에서 0으로만 바꿉니다. 0을 1로 되돌리려면 지워야 하고, 지우기는 섹터 단위로만 됩니다. 값 하나를 고치려고 16 KB를 지우는 셈입니다.

STM32F405/407의 1 MB는 크기가 다른 섹터 12개로 나뉩니다.

| 섹터 | 시작 주소 | 크기 |
|------|-----------|------|
| 0, 1, 2, 3 | `0x08000000`부터 `0x4000` 간격 | 16 KB씩 |
| 4 | `0x08010000` | 64 KB |
| 5~11 | `0x08020000`부터 `0x20000` 간격 | 128 KB씩 |

지우는 시간은 섹터 크기와 PSIZE(Program Size, 한 번에 쓰는 폭)에 따라 다릅니다. 표의 값은 전형값 / 최대값입니다.

| 동작 | x8 | x16 | x32 |
|------|----|-----|-----|
| 한 번 쓰기 | 16 / 100 µs | 16 / 100 µs | 16 / 100 µs |
| 16 KB 지우기 | 400 / 800 ms | 300 / 600 ms | 250 / 500 ms |
| 64 KB 지우기 | 1200 / 2400 ms | 700 / 1400 ms | 550 / 1100 ms |
| 128 KB 지우기 | 2 / 4 s | 1.3 / 2.6 s | 1 / 2 s |

전형값으로 견주면 지우기가 쓰기보다 만 배 넘게 느립니다. 그래서 설정에는 가장 작은 16 KB 섹터를 쓰고, 지우는 횟수를 줄이는 쪽으로 설계합니다. 섹터 0에는 리셋 벡터가 있으므로 여기서는 섹터 1과 2를 씁니다.

PSIZE는 전원 전압이 정합니다.

| VDD | PSIZE 최대 | HAL의 `VoltageRange` |
|-----|-----------|----------------------|
| 1.8~2.1 V | x8 | `FLASH_VOLTAGE_RANGE_1` |
| 2.1~2.7 V | x16 | `FLASH_VOLTAGE_RANGE_2` |
| 2.7~3.6 V | x32 | `FLASH_VOLTAGE_RANGE_3` |
| 2.7~3.6 V + 외부 VPP | x64 | `FLASH_VOLTAGE_RANGE_4` |

표보다 큰 폭을 쓰면 더 나쁜 일이 생깁니다. ST의 레퍼런스 매뉴얼 RM0090은 이때 읽어 보면 맞게 써진 것처럼 보여도 그 값이 유지되지 않을 수 있다고 적습니다. 쓰고 바로 읽어 비교하는 검사로는 잡히지 않습니다.

## 드라이버 — 지우기와 쓰기

이제 이 규칙을 코드로 옮깁니다. 아래 코드는 VDD가 2.7 V 이상인 보드를 전제로 x32를 씁니다.

> ⚠️ `flash_erase()`는 섹터 하나를 통째로 지웁니다. 지운 내용은 되돌릴 수 없습니다. 번호를 잘못 주면 펌웨어가 지워지고, 그때는 디버거나 시스템 메모리의 부트로더로 펌웨어를 다시 써야 합니다. 보정값이 든 보드라면 먼저 해당 섹터를 디버거로 읽어 파일로 남깁니다.

지우기는 섹터 번호를 고른 뒤 `STRT`를 켜고, 쓰기는 `PG`를 켠 뒤 그 주소에 값을 대입합니다. 쓰기 함수에서는 첫 줄의 검사를 눈여겨봅니다.

```c
int flash_erase(uint32_t sector) {
    begin();
    wr32(FLASH_CR, CR_X32 | CR_SER | sector << 3);
    wr32(FLASH_CR, CR_X32 | CR_SER | sector << 3 | CR_STRT);
    int result = finish();
    drop_caches();
    return result;
}

int flash_program(uint32_t addr, uint32_t value) {
    if ((rd32(addr) & value) != value)
        return -1;                      /* would need a 0 to become 1 */
    begin();
    wr32(FLASH_CR, CR_X32 | CR_PG);
    wr32(addr, value);
    if (finish() != 0)
        return -1;
    return rd32(addr) == value ? 0 : -1;
}
```

- `begin()`은 앞 동작이 끝나기를 기다렸다가 `FLASH_CR`의 잠금을 풉니다. 잠금을 푸는 값 두 개를 `FLASH_KEYR`에 틀린 순서로 쓰면 버스 오류가 나고 다음 리셋까지 잠기므로, 이미 풀려 있으면 쓰지 않습니다.
- `finish()`는 `BSY`가 내려가기를 기다려 오류 비트를 확인하고 다시 잠급니다.
- `drop_caches()`는 지운 뒤 I/D 캐시를 비웁니다. 쓰기는 데이터 캐시도 함께 고치지만 지우기는 그렇지 않습니다. RM0090은 캐시를 끈 상태에서만 비우라고 합니다.

<details>
<summary><code>hw.h</code>와 <code>flash.c</code> 전체</summary>

```c title="hw.h"
#pragma once
#include <stdint.h>
#ifdef HOST                             /* on the PC the model answers */
uint32_t rd32(uint32_t addr);
void wr32(uint32_t addr, uint32_t value);
#else                                   /* on the chip: real registers */
static inline uint32_t rd32(uint32_t addr) {
    return *(volatile uint32_t *)addr;
}
static inline void wr32(uint32_t addr, uint32_t value) {
    *(volatile uint32_t *)addr = value;
    __asm volatile("dsb");              /* finish this store first */
}
#endif
int flash_erase(uint32_t sector);       /* 0 = ok, -1 = failed */
int flash_program(uint32_t addr, uint32_t value);
int store_open(void);                   /* 0 = ok, 1 = was empty, -1 = failed */
int store_get(uint32_t key, uint16_t *value);
int store_set(uint32_t key, uint16_t value);
int store_tidy(uint32_t min_free);      /* 0 = ok, -1 = failed */
```

```c title="flash.c"
#include "hw.h"
#define FLASH_ACR  0x40023C00u
#define FLASH_KEYR 0x40023C04u
#define FLASH_SR   0x40023C0Cu
#define FLASH_CR   0x40023C10u
#define SR_BSY     (1u << 16)
#define SR_ERRORS  0xF0u                /* WRPERR PGAERR PGPERR PGSERR */
#define CR_PG      (1u << 0)
#define CR_SER     (1u << 1)
#define CR_X32     (2u << 8)            /* PSIZE: needs VDD 2.7-3.6 V */
#define CR_STRT    (1u << 16)
#define CR_LOCK    (1u << 31)
#define ACR_ICEN   (1u << 9)
#define ACR_DCEN   (1u << 10)
#define ACR_ICRST  (1u << 11)
#define ACR_DCRST  (1u << 12)

static void begin(void) {
    while (rd32(FLASH_SR) & SR_BSY) {}
    if (rd32(FLASH_CR) & CR_LOCK) {     /* a wrong key locks until reset */
        wr32(FLASH_KEYR, 0x45670123u);
        wr32(FLASH_KEYR, 0xCDEF89ABu);
    }
    wr32(FLASH_SR, SR_ERRORS);          /* write 1 to clear old errors */
}

static int finish(void) {
    while (rd32(FLASH_SR) & SR_BSY) {}
    uint32_t errors = rd32(FLASH_SR) & SR_ERRORS;
    wr32(FLASH_CR, CR_LOCK);            /* clears PG and SER too */
    return errors ? -1 : 0;
}

static void drop_caches(void) {         /* erase does not update them */
    uint32_t acr = rd32(FLASH_ACR);
    uint32_t off = acr & ~(ACR_ICEN | ACR_DCEN);
    wr32(FLASH_ACR, off);               /* reset only while disabled */
    wr32(FLASH_ACR, off | ACR_ICRST | ACR_DCRST);
    wr32(FLASH_ACR, off);
    wr32(FLASH_ACR, acr);
}

int flash_erase(uint32_t sector) {
    begin();
    wr32(FLASH_CR, CR_X32 | CR_SER | sector << 3);
    wr32(FLASH_CR, CR_X32 | CR_SER | sector << 3 | CR_STRT);
    int result = finish();
    drop_caches();
    return result;
}

int flash_program(uint32_t addr, uint32_t value) {
    if ((rd32(addr) & value) != value)
        return -1;                      /* would need a 0 to become 1 */
    begin();
    wr32(FLASH_CR, CR_X32 | CR_PG);
    wr32(addr, value);
    if (finish() != 0)
        return -1;
    return rd32(addr) == value ? 0 : -1;
}
```

</details>

`HOST`를 정의하고 빌드하면 `rd32()`와 `wr32()`를 레지스터 대신 모델이 받습니다. 드라이버와 저장소는 한 줄도 바뀌지 않습니다. 이 모델로 규칙부터 확인한 결과입니다. 소스와 실행 방법은 [뒤](#모든-지점에서-전원-끊기)에 있습니다.

```text
write while locked     SR=0x80
after erase            0xFFFFFFFF
program 0x12345678     0  0x12345678
program 0x0000FFFF     -1  0x12345678
same, without a check  SR=0x00  0x00005678
erase, cache kept      0x00005678
erase, cache reset     0xFFFFFFFF
```

다섯째 줄이 조심할 곳입니다. `0x12345678` 위에 `0x0000FFFF`를 쓰면 두 값의 AND인 `0x00005678`이 남는데 오류 비트는 하나도 켜지지 않습니다. RM0090의 오류 목록에 "0을 1로 바꾸려 했다"는 항목이 없기 때문입니다. 그래서 드라이버가 쓰기 전에 직접 검사합니다. 여섯째 줄은 캐시를 비우지 않아 이미 지운 값이 그대로 읽히는 경우입니다.

## 떠올리기 쉬운 두 방법이 잃는 것

드라이버가 있으니 저장 방법을 정할 차례입니다. 먼저 떠오르는 방법은 두 가지입니다.

1. **다시 쓰기**: 섹터를 지우고 설정 전체를 새로 씁니다.
2. **한 섹터 로그**: 바뀐 값을 뒤에 덧붙입니다. 같은 키가 여러 번 나오면 가장 뒤의 기록이 현재 값입니다. 섹터가 꽉 차면 최신 값을 RAM에 두고 지운 다음 다시 씁니다.

덧붙일 때는 8바이트 슬롯 하나를 씁니다. 첫 워드에 키와 값을, 둘째 워드에 첫 워드를 뒤집은 값(`~word`)을 넣습니다. 첫 워드만 써지고 전원이 꺼지면 짝이 맞지 않아 읽을 때 버려집니다. 키 0의 값을 1000에서 1032로 바꾼 뒤, 키 1을 바꾸다 전원이 꺼진 모습입니다.

| 슬롯 | 첫 워드(키, 값) | 둘째 워드 | 읽을 때 |
|------|-----------------|-----------|---------|
| 1 | `0x000003E8` (0, 1000) | `0xFFFFFC17` | 옛 값 |
| 2 | `0x000103E9` (1, 1001) | `0xFFFEFC16` | 키 1의 현재 값 |
| 3 | `0x00000408` (0, 1032) | `0xFFFFFBF7` | 키 0의 현재 값 |
| 4 | `0x00010409` (1, 1033) | `0xFFFFFFFF` | 짝이 안 맞아 버림 |
| 5 | `0xFFFFFFFF` | `0xFFFFFFFF` | 빈 자리 |

설정 32개를 채운 뒤 저장할 때마다 모든 쓰기와 지우기 지점에서 전원을 끊었습니다.

| 방법 | 끊은 때 | 시험 | 옛 값 | 새 값 | 설정을 잃음 |
|------|---------|------|-------|-------|-------------|
| 다시 쓰기 | 저장마다 | 14,560 | 64 | 32 | **14,464** |
| 한 섹터 로그 | 기록 하나를 덧붙일 때 | 29,386 | 27,172 | 2,214 | 0 |
| 한 섹터 로그 | 꽉 차서 지울 때 | 469 | 1 | 5 | **463** |

"잃음"은 바꾸지 않은 설정까지 하나라도 사라지거나 틀린 값이 된 경우입니다. 시험 횟수의 비율은 실제 고장 확률이 아닙니다. 지점마다 한 번씩 골고루 끊었을 뿐, 지우기 250 ms와 쓰기 16 µs의 길이 차이는 반영하지 않았습니다.

한 섹터 로그는 덧붙이는 동안 안전합니다. 옛 기록을 건드리지 않기 때문입니다. 그런데 꽉 찬 순간에는 다시 쓰기와 같은 처지가 됩니다. 지운 뒤 다시 쓰기 전까지 값은 RAM에만 있습니다. 이 순간은 저장 2,016번에 한 번만 오므로 책상 위의 시험에서는 놓치기 쉽습니다.

## 섹터 두 개와 마지막에 쓰는 헤더

잃는 이유가 분명해졌으니 고칠 곳도 하나입니다. **유효한 값이 든 섹터는 새 섹터가 완성될 때까지 지우지 않습니다.** 섹터마다 첫 슬롯을 헤더로 쓰고, 여기에 순번을 적습니다. 부팅할 때는 헤더가 온전한 섹터 중 순번이 큰 쪽을 읽습니다.

![꽉 찬 섹터 A에서 B로 옮기는 세 단계. B를 지우고 값을 옮기는 동안에는 순번 3인 A가 유효하고, B의 헤더에 순번 4를 다 쓴 뒤에는 B가 유효하다](/images/blog/modern-recipes/diagrams/part4-13-two-sector-switch.svg)

파란 섹터가 부팅할 때 읽는 쪽입니다. B를 지우고 값을 옮기는 동안 B에는 온전한 헤더가 없거나, 순번이 작은 옛 헤더만 있습니다. 그래서 언제 꺼져도 A를 읽고, 헤더가 완성되는 순간 B로 넘어갑니다. 헤더도 값과 뒤집은 값의 짝이라, 쓰다 만 헤더는 없는 것으로 칩니다.

여기에 함정이 하나 있습니다. B를 지우다 꺼져서 첫 워드는 다 지워진 `0xFFFFFFFF`, 둘째 워드는 `0`으로 남으면 짝이 맞습니다. 게다가 순번이 가장 크므로 부팅할 때 빈 섹터 B가 뽑힙니다. 그래서 `read_header()`는 순번이 `0`이거나 `0xFFFFFFFF`인 헤더를 버립니다.

`store.c`에서 섹터를 옮기는 부분입니다. `to`는 반대쪽 섹터이고, `cached[]`와 `known[]`은 부팅할 때 RAM에 읽어 둔 값과 그 값이 있는지를 나타냅니다. `write_pair()`는 슬롯 하나에 워드와 그것을 뒤집은 값을 씁니다. 헤더를 쓰는 `if`가 복사 반복문 뒤에 있는지 봅니다.

```c
    if (flash_erase(to) != 0)
        return -1;
    for (uint32_t k = 0; k < KEYS; k++) {
        if (k != key && !known[k])
            continue;
        uint16_t v = k == key ? value : cached[k];
        if (write_pair(to, slot++, k << 16 | v) != 0)
            return -1;
    }
    if (write_pair(to, 0, seq + 1) != 0) /* from here on, "to" is active */
        return -1;
    active = to;
    seq++;
    next_slot = slot;
```

지우는 일이 맨 앞에 있는 것도 이유가 있습니다. 앞서 옮기다 꺼졌다면 반대쪽에는 쓰다 만 기록이 남아 있습니다. 겉으로 비어 보여도 믿지 않고, 쓰기 직전에 반드시 지웁니다. 다 옮긴 뒤 옛 섹터를 지울 필요는 없습니다. 순번이 작아 읽히지 않습니다.

<details>
<summary><code>store.c</code> 전체</summary>

```c title="store.c"
#include "hw.h"
#define SECTOR_A 1u                     /* 0x08004000, 16 KB */
#define SECTOR_B 2u                     /* 0x08008000, 16 KB */
#define SLOTS    2048u                  /* 8 bytes each, slot 0 = header */
#define KEYS     32u
#define BLANK    0xFFFFFFFFu
#ifndef OTHER
#define OTHER(s) ((s) == SECTOR_A ? SECTOR_B : SECTOR_A)
#endif

static uint32_t active, seq, next_slot;
static uint16_t cached[KEYS];
static uint8_t  known[KEYS];

static uint32_t slot_addr(uint32_t sector, uint32_t slot) {
    return 0x08000000u + sector * 0x4000u + slot * 8u;
}

/* A slot counts only if its second word is the inverse of the first. */
static int write_pair(uint32_t sector, uint32_t slot, uint32_t word) {
    uint32_t addr = slot_addr(sector, slot);
    if (flash_program(addr, word) != 0)
        return -1;
    return flash_program(addr + 4, ~word);
}

static int read_pair(uint32_t sector, uint32_t slot, uint32_t *word) {
    uint32_t addr = slot_addr(sector, slot);
    *word = rd32(addr);
    return rd32(addr + 4) == ~*word;
}

/* An interrupted erase can leave FFFFFFFF/0 or 0/FFFFFFFF: no sequence. */
static int read_header(uint32_t sector, uint32_t *word) {
    return read_pair(sector, 0, word) && *word != 0 && *word != BLANK;
}

int store_open(void) {
    uint32_t a, b, word;
    int a_ok = read_header(SECTOR_A, &a);
    int b_ok = read_header(SECTOR_B, &b);

    for (uint32_t k = 0; k < KEYS; k++)
        known[k] = 0;
    next_slot = 1;
    if (!a_ok && !b_ok) {               /* first boot, or both are gone */
        active = SECTOR_A;
        seq = 1;
        if (flash_erase(active) != 0 || write_pair(active, 0, seq) != 0)
            return -1;
        return 1;
    }
    active = (a_ok && (!b_ok || a > b)) ? SECTOR_A : SECTOR_B;
    seq = active == SECTOR_A ? a : b;
    for (uint32_t i = 1; i < SLOTS; i++) {
        int ok = read_pair(active, i, &word);
        if (word != BLANK || rd32(slot_addr(active, i) + 4) != BLANK)
            next_slot = i + 1;          /* never reuse a torn slot */
        if (ok && word >> 16 < KEYS) {
            cached[word >> 16] = (uint16_t)word;
            known[word >> 16] = 1;
        }
    }
    return 0;
}

int store_get(uint32_t key, uint16_t *value) {
    if (key >= KEYS || !known[key])
        return -1;
    *value = cached[key];
    return 0;
}

/* Move the latest values, the new one included, to the other sector. */
static int compact(uint32_t key, uint16_t value) {
    uint32_t to = OTHER(active), slot = 1;

    if (flash_erase(to) != 0)
        return -1;
    for (uint32_t k = 0; k < KEYS; k++) {
        if (k != key && !known[k])
            continue;
        uint16_t v = k == key ? value : cached[k];
        if (write_pair(to, slot++, k << 16 | v) != 0)
            return -1;
    }
    if (write_pair(to, 0, seq + 1) != 0) /* from here on, "to" is active */
        return -1;
    active = to;
    seq++;
    next_slot = slot;
    return 0;
}

int store_set(uint32_t key, uint16_t value) {
    int result;
    if (key >= KEYS)
        return -1;
    if (known[key] && cached[key] == value)
        return 0;                       /* nothing changed, no wear */
    if (next_slot == SLOTS)
        result = compact(key, value);
    else
        result = write_pair(active, next_slot++, key << 16 | value);
    if (result == 0) {
        cached[key] = value;
        known[key] = 1;
    }
    return result;
}

/* Call at boot: make room now, so that no save has to erase later. */
int store_tidy(uint32_t min_free) {
    if (min_free > SLOTS - 1 - KEYS)
        return -1;                      /* would erase at every boot */
    if (SLOTS - next_slot >= min_free)
        return 0;
    return compact(KEYS, 0);            /* KEYS: no value changes */
}
```

</details>

그 밖에 눈여겨볼 곳은 셋입니다.

- `store_open()`은 비어 있지 않은 마지막 슬롯의 **다음**부터 씁니다. 쓰다 만 슬롯에는 이미 0이 된 비트가 있어 다른 값을 쓸 수 없습니다. 드라이버가 거절하므로 그 뒤의 저장이 막힙니다.
- 두 헤더가 모두 깨졌으면 새로 만들고 1을 돌려줍니다. 처음 켠 보드라면 정상이고, 쓰던 보드라면 설정을 잃은 것이므로 기록을 남깁니다. 기본값은 이 반환값이 아니라 키마다 `store_get()`이 -1인지 보고 넣습니다. 기본값을 쓰다 꺼지면 다음 부팅에서는 0이 돌아오지만 일부 키가 비어 있기 때문입니다.
- 값이 그대로면 쓰지 않습니다. 저장 버튼을 여러 번 눌러도 수명이 줄지 않습니다.

## 모든 지점에서 전원 끊기

이 순서가 정말 버티는지 같은 시험을 돌립니다. 쓰기가 끊긴 모습은 일곱 가지입니다. 시작도 못 함, 아래 절반만, 위 절반만, 무작위 비트 세 가지, 그리고 다 써짐입니다. 지우기도 일곱 가지입니다. 그대로, 앞 절반만 지워짐, 뒤 절반만 지워짐, 모두 0, 일부 비트만 1이 됨, 다 지워진 것처럼 보임, 그리고 한 워드 걸러 하나만 지워지고 나머지는 0임입니다.

<details>
<summary>모델(<code>model.h</code>, <code>model.c</code>)과 규칙 확인(<code>rules.c</code>)</summary>

```c title="model.h"
#pragma once
#include <setjmp.h>
#include <stdint.h>
#define ARRAY_WORDS (0xC000 / 4)        /* sectors 0-2 are enough here */
extern uint32_t cell[ARRAY_WORDS];      /* survives a power cut */
extern jmp_buf  power_off;
extern long     ops, cut_at;            /* cut_at = 0: never cut */
extern int      cut_kind;               /* 0-6, see erase() and program() */
extern uint32_t rng, erases;
extern double   typ_us, max_us;         /* DS8626 table 40, x32 */
void power_on(void);                    /* registers and caches start over */
```

```c title="model.c"
/* STM32F405/407 flash controller, only what RM0090 Rev 23 3.6 describes */
#include <stdio.h>
#include <stdlib.h>
#include "hw.h"
#include "model.h"
enum { ACR, KEYR, OPTKEYR, SR, CR };
uint32_t cell[ARRAY_WORDS], rng = 1, erases;
jmp_buf power_off;
long ops, cut_at;
int cut_kind;
double typ_us, max_us;
static uint32_t reg[5], key_step, tick;
static struct { uint32_t tag, used, data[4]; } line[8]; /* data cache */

static uint32_t rnd(void) {
    rng ^= rng << 13; rng ^= rng >> 17; rng ^= rng << 5;
    return rng;
}
void power_on(void) {
    reg[ACR] = reg[SR] = 0;
    reg[CR] = 1u << 31;
    key_step = 0;
    for (int i = 0; i < 8; i++) line[i].tag = ~0u;
}
static int cut_now(void) { return ++ops == cut_at; }

static void erase(uint32_t sector) {
    if (sector > 2) { printf("sector %u is not modelled\n", sector); exit(2); }
    uint32_t *w = &cell[sector * 0x1000];
    int cut = cut_now();
    erases++;
    for (uint32_t i = 0; i < 0x1000; i++) {
        if (!cut) { w[i] = ~0u; continue; }
        switch (cut_kind) {
        case 0: break;                              /* not begun */
        case 1: if (i < 0x800) w[i] = ~0u; break;   /* first half blank */
        case 2: if (i >= 0x800) w[i] = ~0u; break;  /* second half blank */
        case 3: w[i] = 0; break;                    /* all zero */
        case 4: w[i] |= rnd(); break;               /* some bits rose */
        case 5: w[i] = ~0u; break;                  /* looks finished */
        case 6: w[i] = i & 1 ? 0 : ~0u; break;      /* words at different speeds */
        }
    }
    if (cut) longjmp(power_off, 1);
    typ_us += 250e3; max_us += 500e3;
}

static void program(uint32_t addr, uint32_t value) {
    uint32_t *w = &cell[(addr - 0x08000000u) / 4];
    if (!(reg[CR] & 1)) { reg[SR] |= 1u << 7; return; }             /* PGSERR */
    if ((reg[CR] >> 8 & 3) != 2) { reg[SR] |= 1u << 6; return; }    /* PGPERR */
    if (cut_now()) {
        uint32_t reached[] = { 0, 0xFFFF, 0xFFFF0000, rnd(), rnd(), ~0u, rnd() };
        *w &= value | ~reached[cut_kind];
        longjmp(power_off, 1);
    }
    *w &= value;                        /* program only clears bits */
    for (int i = 0; i < 8; i++)         /* and also updates the cache */
        if (line[i].tag == addr >> 4) line[i].data[addr >> 2 & 3] = *w;
    typ_us += 16; max_us += 100;
}

uint32_t rd32(uint32_t addr) {
    if (addr >= 0x40000000u) return reg[(addr & 0xFF) / 4];
    uint32_t *w = &cell[(addr - 0x08000000u) / 4];
    if (!(reg[ACR] >> 10 & 1)) return *w;
    int slot = 0;
    for (int i = 0; i < 8; i++) {
        if (line[i].tag == addr >> 4) {
            line[i].used = ++tick;
            return line[i].data[addr >> 2 & 3];
        }
        if (line[i].used < line[slot].used) slot = i;
    }
    line[slot].tag = addr >> 4;
    line[slot].used = ++tick;
    for (int i = 0; i < 4; i++)
        line[slot].data[i] = cell[((addr & ~15u) - 0x08000000u) / 4 + i];
    return *w;
}

void wr32(uint32_t addr, uint32_t value) {
    if (addr < 0x40000000u) { program(addr, value); return; }
    switch ((addr & 0xFF) / 4) {
    case ACR:
        if ((value >> 12 & 1) && !(reg[ACR] >> 10 & 1))
            for (int i = 0; i < 8; i++) line[i].tag = ~0u;
        reg[ACR] = value;
        break;
    case KEYR:
        if (value != (key_step ? 0xCDEF89ABu : 0x45670123u)) {
            printf("wrong key: bus error, locked until reset\n");
            exit(2);
        }
        if (key_step ^= 1) break;
        reg[CR] &= ~(1u << 31);
        break;
    case SR: reg[SR] &= ~value; break;
    case CR:
        if (reg[CR] >> 31) break;       /* locked: the write has no effect */
        reg[CR] = value & ~(1u << 16);
        if ((value >> 16 & 1) && (value >> 1 & 1)) erase(value >> 3 & 15);
        break;
    }
}
```

```c title="rules.c"
#include <stdio.h>
#include "hw.h"
#include "model.h"
#define A 0x08004000u
int main(void) {
    power_on();
    wr32(A, 0);
    printf("write while locked     SR=0x%02X\n", rd32(0x40023C0C));
    flash_erase(1);
    printf("after erase            0x%08X\n", rd32(A));
    int result = flash_program(A, 0x12345678);
    printf("program 0x12345678     %d  0x%08X\n", result, rd32(A));
    result = flash_program(A, 0x0000FFFF);
    printf("program 0x0000FFFF     %d  0x%08X\n", result, rd32(A));
    wr32(0x40023C04, 0x45670123); wr32(0x40023C04, 0xCDEF89AB);
    wr32(0x40023C10, 0x201);            /* PG, x32, no check at all */
    wr32(A, 0x0000FFFF);
    printf("same, without a check  SR=0x%02X  0x%08X\n",
           rd32(0x40023C0C), rd32(A));
    wr32(0x40023C00, 1u << 10);         /* data cache on */
    rd32(A);
    wr32(0x40023C10, 0x20A);            /* erase sector 1, */
    wr32(0x40023C10, 0x1020A);          /* caches not reset */
    printf("erase, cache kept      0x%08X\n", rd32(A));
    flash_erase(1);
    printf("erase, cache reset     0x%08X\n", rd32(A));
}
```

</details>

<details>
<summary>비교용 <code>rewrite.c</code>, 전원 차단 시험 <code>powercut.c</code>, <code>run.sh</code></summary>

```c title="rewrite.c"
/* The obvious way: erase one sector and write every setting again. */
#include "hw.h"
#define KEYS 32u
#define BASE 0x08004000u
static uint16_t cached[KEYS];
static uint8_t  known[KEYS];

int store_open(void) {
    int found = 0;
    for (uint32_t k = 0; k < KEYS; k++) {
        uint32_t word = rd32(BASE + k * 8);
        known[k] = rd32(BASE + k * 8 + 4) == ~word && word >> 16 == k;
        cached[k] = (uint16_t)word;
        found |= known[k];
    }
    return !found;
}
int store_get(uint32_t key, uint16_t *value) {
    if (key >= KEYS || !known[key])
        return -1;
    *value = cached[key];
    return 0;
}
int store_set(uint32_t key, uint16_t value) {
    if (key >= KEYS)
        return -1;
    cached[key] = value;
    known[key] = 1;
    if (flash_erase(1) != 0)
        return -1;
    for (uint32_t k = 0; k < KEYS; k++) {
        uint32_t word = k << 16 | cached[k];
        if (known[k] && (flash_program(BASE + k * 8, word) != 0 ||
                         flash_program(BASE + k * 8 + 4, ~word) != 0))
            return -1;
    }
    return 0;
}
int store_tidy(uint32_t min_free) { (void)min_free; return 0; }
```

```c title="powercut.c"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "hw.h"
#include "model.h"
#define KEYS 32u
struct moment { uint32_t cell[ARRAY_WORDS]; uint16_t want[KEYS], next; uint32_t key; };
struct count { long trials, was_old, was_new, lost, stuck; };
static struct moment now, big;          /* big = the save that erased */

static void must(int ok, const char *what) {
    if (!ok) { printf("FAILED without a power cut: %s\n", what); exit(1); }
}
static int boot(void) {
    power_on();
    wr32(0x40023C00, 1u << 10);         /* data cache on */
    return store_open();
}
/* 0 = every setting old, 1 = only this one new, -1 = anything else */
static int state(const struct moment *m) {
    int result = 0;
    for (uint32_t k = 0; k < KEYS; k++) {
        uint16_t v;
        if (store_get(k, &v) != 0) return -1;
        if (v == m->want[k]) continue;
        if (k != m->key || v != m->next) return -1;
        result = 1;
    }
    return result;
}
/* Boot, save (or tidy), lose power at operation "at". 0 = never got there. */
static int cut(const struct moment *m, long at, int kind, int tidy) {
    if (setjmp(power_off)) { cut_at = 0; return 1; }
    ops = 0; cut_at = at; cut_kind = kind;
    boot();
    if (tidy) store_tidy(2015); else store_set(m->key, m->next);
    cut_at = 0;
    return 0;
}
/* Power is back: what is there, and can another value be saved now? */
static void judge(const struct moment *m, struct count *c) {
    static struct moment again;
    boot();
    int s = state(m);
    c->trials++;
    if (s < 0) { c->lost++; return; }
    if (s) c->was_new++; else c->was_old++;
    again = *m;
    again.next ^= 0x5555;
    if (store_set(m->key, again.next) != 0 || boot() != 0 || state(&again) != 1)
        c->stuck++;
}
/* Every operation, seven ways to stop in the middle of it. */
static void sweep(const struct moment *m, int tidy, struct count *c) {
    int kind = 0;
    for (long at = 1; ; at += ++kind == 7, kind %= 7) {
        memcpy(cell, m->cell, sizeof cell);
        if (!cut(m, at, kind, tidy)) return;
        judge(m, c);
    }
}
static void sweep_twice(const struct moment *m, struct count *c) {
    static struct moment half;
    int kind = 0;
    for (long at = 1; ; at += ++kind == 7, kind %= 7) {
        memcpy(cell, m->cell, sizeof cell);
        if (!cut(m, at, kind, 0)) return;
        half = *m;
        memcpy(half.cell, cell, sizeof cell);
        sweep(&half, 0, c);             /* cut the retry as well */
    }
}
static void report(const char *name, const struct count *c) {
    if (c->trials)
        printf("%-20s %7ld %7ld %7ld %7ld %7ld\n", name,
               c->trials, c->was_old, c->was_new, c->lost, c->stuck);
}

int main(int argc, char **argv) {
    int saves = atoi(argv[1]), last = 0, gap = 0;
    struct count record = { 0 }, erase = { 0 }, tidy = { 0 }, twice = { 0 };
    double t[2] = { 0 }, m[2] = { 0 };

    memset(cell, 0xFF, sizeof cell);
    boot();
    for (uint32_t k = 0; k < KEYS; k++)
        must(store_set(k, now.want[k] = (uint16_t)(1000 + k)) == 0, "fill");
    for (int i = 1; i <= saves; i++) {
        static uint32_t done[ARRAY_WORDS];
        now.key = (uint32_t)i % KEYS;
        now.next = (uint16_t)(now.want[now.key] + KEYS);
        memcpy(now.cell, cell, sizeof cell);

        must(boot() == 0, "open");
        uint32_t before = erases;
        typ_us = max_us = 0;
        must(store_set(now.key, now.next) == 0, "save");
        int erased = erases != before;
        t[erased] = typ_us; m[erased] = max_us;
        must(boot() == 0 && state(&now) == 1, "read back");
        memcpy(done, cell, sizeof cell);
        if (erased) { gap = last ? i - last : 0; last = i; big = now; }

        struct count c = { 0 }, *sum = erased ? &erase : &record;
        sweep(&now, 0, &c);
        sum->trials += c.trials; sum->was_old += c.was_old;
        sum->was_new += c.was_new; sum->lost += c.lost; sum->stuck += c.stuck;
        memcpy(cell, done, sizeof cell);
        now.want[now.key] = now.next;
    }
    if (argc > 2) {
        sweep_twice(&big, &twice);
        sweep(&big, 1, &tidy);
    }
    printf("%-20s %7s %7s %7s %7s %7s\n", "power cut while",
           "trials", "old", "new", "lost", "stuck");
    report("adding one record", &record);
    report("saving with an erase", &erase);
    report("  and its retry", &twice);
    report("tidying at boot", &tidy);
    if (record.trials)
        printf("one record     %7.3f ms typical, %7.3f ms at most\n",
               t[0] / 1e3, m[0] / 1e3);
    if (erase.trials)
        printf("with an erase  %7.3f ms typical, %7.3f ms at most\n",
               t[1] / 1e3, m[1] / 1e3);
    if (gap > 1) printf("one erase every %d saves\n", gap);
}
```

```bash title="run.sh"
set -e
CC=${CC:-cc}; F="-std=gnu11 -O2 -Wall -Wextra -DHOST"
$CC $F -o rules rules.c model.c flash.c
$CC $F -o two powercut.c model.c flash.c store.c
$CC $F '-DOTHER(s)=(s)' -o one powercut.c model.c flash.c store.c
$CC $F -o rewrite powercut.c model.c flash.c rewrite.c
# the same store, but the header is written before the values
awk '/"to" is active/ {skip=2} skip {skip--; next}
     /k < KEYS; k\+\+/ && copy {print "    if (write_pair(to, 0, seq + 1) != 0) return -1;"; copy=0}
     /static int compact/ {copy=1} {print}' store.c > early.c
$CC $F -o early powercut.c model.c flash.c early.c
echo "== rules"; ./rules
echo "== rewrite one sector"; ./rewrite 32
echo "== log in one sector"; ./one 2100
echo "== log in two sectors, header first"; ./early 2100
echo "== log in two sectors, header last"; ./two 4100 all
```

</details>

파일 아홉 개를 한 폴더에 두고 실행합니다. 가상의 flash 배열만 쓰므로 보드나 PC의 파일은 지워지지 않습니다. Apple M2 Pro에서 CPU 시간으로 47초쯤 걸렸습니다.

```bash
bash run.sh
```

두 섹터 방식의 결과입니다.

```text
== log in two sectors, header last
power cut while       trials     old     new    lost   stuck
adding one record      57372   53065    4307       0       0
saving with an erase     938     931       7       0       0
  and its retry       219023  217736    1287       0       0
tidying at boot          469     469       0       0       0
one record       0.032 ms typical,   0.200 ms at most
with an erase  251.056 ms typical, 506.600 ms at most
one erase every 2016 saves
```

`lost`가 모두 0입니다. `stuck`은 다시 켠 뒤 다른 값을 저장하려 할 때 막히는 경우인데 이것도 0입니다. `and its retry`는 섹터를 옮기다 꺼지고, 다시 켜서 저장하다 또 꺼진 조합입니다. 옮기는 동안 지우고 쓰는 곳은 늘 반대쪽 섹터뿐이고, 유효한 섹터는 건드리지 않습니다.

시험이 결함을 잡아내는지는 일부러 코드를 망가뜨려 봤습니다. `read_header()`에서 순번이 `0`과 `0xFFFFFFFF`인지 보는 두 조건을 빼면 지우는 저장에서 2번, 그 재시도에서 501번 설정을 잃었습니다. 헤더 검사를 빼먹어도 938번 가운데 936번은 멀쩡해 보인다는 뜻입니다. 쓰다 만 슬롯을 건너뛰지 않게 바꾸면 300번 저장하는 시험에서 4,200번 가운데 3,239번이 `stuck`이었습니다.

순서가 핵심인지도 확인했습니다. `run.sh`는 헤더 쓰기를 복사 앞으로 옮긴 판을 만들어 같은 시험을 합니다.

| 헤더를 쓰는 때 | 꽉 차서 옮길 때의 시험 | 옛 값 | 새 값 | 설정을 잃음 |
|----------------|------------------------|-------|-------|-------------|
| 값을 옮긴 뒤 | 938 | 931 | 7 | 0 |
| 값을 옮기기 전 | 469 | 18 | 1 | **450** |

위 판은 섹터를 두 번, 아래 판은 한 번 옮기게 해서 시험 횟수가 다릅니다. 섹터를 둘 쓰더라도 순서가 틀리면 한 섹터와 다를 바 없습니다. 비어 있는 새 섹터가 먼저 유효해지기 때문입니다.

드라이버와 저장소는 Arm GNU 14.2.Rel1로 `-O2` 빌드했을 때 코드 1012바이트, RAM 108바이트입니다. 이 바이너리를 보드를 흉내 내는 에뮬레이터 Renode 1.17.1의 STM32F4에서도 돌려, 지우기 두 번을 넘기는 4,200번 저장과 다시 부팅한 뒤의 읽기가 맞는 것을 확인했습니다. 다만 Renode는 전원 차단 시험에 쓸 수 없습니다. 지우기는 흉내 내지만 쓰기는 RAM처럼 처리해서, 지우지 않은 워드에 `0x12340000`을 쓰고 `0x00005678`을 쓰면 AND인 `0x00000000`이 아니라 `0x00005678`이 읽혔습니다.

### 모델이 다루지 않는 것

- **어중간한 비트.** 모델의 비트는 꺼진 순간 0이나 1로 정해집니다. 쓰다 만 비트가 지금은 맞게 읽히다가 나중에 다른 값으로 읽히는 경우는 다루지 않습니다. 헤더가 실제로 이렇게 되면 새 섹터로 넘어간 뒤의 저장이 옛 값으로 돌아가고, 그사이 옛 섹터까지 지웠다면 설정을 모두 잃습니다.
- **다른 곳의 손상.** 모델에서는 쓰던 워드와 지우던 섹터만 망가집니다. RM0090은 동작 중에 리셋되면 flash의 내용을 보장하지 않는다고만 적고, 손상이 그 섹터에 그친다고 말하지 않습니다.
- **전압과 온도, 닳은 셀.** 쓰기와 지우기는 항상 성공합니다.
- **기다림과 일부 오류.** 모델의 `BSY`는 늘 0이고 `WRPERR`와 `PGAERR`는 켜지지 않습니다. `BSY`를 기다리는 코드와 오류를 처리하는 코드는 RM0090의 순서대로 썼을 뿐 시험하지 않았습니다. 드라이버의 `BSY` 대기에는 제한 시간도 없습니다.

그래서 이 결과는 **모델에 넣은 고장에서는 저장 순서가 버틴다**는 증거이지, 칩이 버틴다는 증거가 아닙니다. 제품이라면 릴레이나 전원 장치로 보드의 전원을 저장 중에 되풀이해 끊고 같은 판정을 해 봅니다. 저장 직전에 GPIO를 올려 두면 끊는 시점을 맞출 수 있습니다. 손상이 설정 섹터에 그친다는 보장이 없으므로, 디버거로 다시 구울 수 있는 시험용 보드를 쓰고 flash 전체를 미리 읽어 파일로 남깁니다.

보드에 처음 올렸다면 그 전에 정상 동작부터 봅니다.

> ⚠️ 아래 1번은 섹터 1을 지웁니다. 링커 스크립트를 고치지 않은 펌웨어는 섹터 0부터 이어서 놓이므로, 16 KB가 넘으면 섹터 1에도 코드가 있습니다. 먼저 [링커 영역을 나누고](#자주-보는-함정), map 파일에서 `0x08004000`~`0x0800BFFF`에 아무것도 없는지 확인합니다.

1. `flash_erase(1)` 뒤 `0x08004000`~`0x08007FFF`가 모두 `0xFF`인지 디버거로 읽습니다.
2. `store_set()`으로 값을 쓰고 리셋한 뒤 `store_get()`으로 같은 값이 나오는지 봅니다.
3. 지우기 앞뒤에서 GPIO를 뒤집어 오실로스코프로 길이를 잽니다. x32라면 250 ms 안팎, 길어도 500 ms입니다. `millis()`로는 잴 수 없습니다. 지우는 동안 SysTick 핸들러도 멈추기 때문입니다.

## 지우는 동안 CPU는 멈춘다

전원 문제를 풀어도 시간 문제가 남습니다. 기록 하나는 길어야 0.2 ms인데, 2,016번에 한 번은 250 ms, 최악에는 507 ms가 걸립니다. STM32F405/407은 지우거나 쓰는 동안 flash를 읽으려 하면 끝날 때까지 버스가 멈춥니다. 코드도 flash에서 읽으므로 CPU가 통째로 서고, 인터럽트 핸들러도 돌지 못합니다.

그동안 생기는 일은 이렇습니다.

- **SysTick이 밀립니다.** 대기 상태는 한 비트라 1 ms 틱이 250번 지나도 핸들러는 한 번만 불립니다. [4-06](/blog/embedded/modern-recipes/part4-06-systick-timer)의 시각은 그만큼 늦어집니다.
- **UART 수신이 넘칩니다.** 인터럽트로 한 바이트씩 받는다면 꺼낼 코드가 돌지 못해 뒤이어 온 바이트를 잃습니다.
- **IWDG(Independent Watchdog)는 계속 셉니다.** [4-12](/blog/embedded/modern-recipes/part4-12-watchdog)의 예제는 가장 빠를 때 0.681초 만에 리셋합니다. 저장 직전에 갱신하면 16 KB 지우기(최대 507 ms)는 넘기지만, 128 KB 지우기(최대 2초)는 넘기지 못합니다. 지우던 도중에 리셋되고, 다음 부팅에서 같은 일이 되풀이될 수 있습니다.

가장 간단한 해결은 멈춰도 되는 때에 미리 지우는 것입니다. 부팅 직후, 모터나 통신을 켜기 전에 남은 자리가 적으면 섹터를 옮겨 둡니다.

```c
int store_tidy(uint32_t min_free) {
    if (min_free > SLOTS - 1 - KEYS)
        return -1;                      /* would erase at every boot */
    if (SLOTS - next_slot >= min_free)
        return 0;
    return compact(KEYS, 0);            /* KEYS: no value changes */
}
```

`min_free`에는 다음 부팅까지 저장할 횟수보다 넉넉한 값을 넣습니다. 하루 100번 저장하고 적어도 일주일에 한 번 재부팅한다면 700보다 큰 1,000이 알맞습니다. 옮긴 직후의 빈 슬롯이 2,015개이므로 그보다 큰 값은 부팅할 때마다 지우게 됩니다. 이 함수는 그런 값을 거절합니다. 재부팅 없이 몇 달을 도는 장치라면 모터가 선 때처럼 멈춰도 되는 시점에 부릅니다.

지우는 동안에도 인터럽트를 받아야 한다면 벡터 테이블, 핸들러, 핸들러가 부르는 함수와 상수, 그리고 지우기를 시작하고 기다리는 함수까지 모두 SRAM에 두어야 합니다. 하나라도 flash에 있으면 그 자리에서 멈춥니다. 함수와 벡터 테이블을 SRAM에 두는 방법은 [3-05](/blog/embedded/modern-recipes/part3-05-linker-script-advanced)에 있습니다. CCM RAM은 데이터 버스에만 연결되어 있어 코드를 둘 수 없습니다.

## 전압이 떨어지는 동안 저장하지 않기

플러그를 뽑아도 전압은 단번에 0이 되지 않습니다. 3.3 V에서 내려오는 동안 CPU는 계속 돌고, 그 사이에 새 저장을 시작할 수 있습니다. x32 쓰기에는 2.7 V 이상이 필요한데, 공장 출하 상태의 칩은 BOR(Brownout Reset)이 꺼져 있어 1.68 V(전형값) 근처까지 내려가야 리셋됩니다. 그 사이의 저장은 앞에서 말한 "맞게 써진 것처럼 보이지만 유지되지 않을 수 있는" 값을 만듭니다. 쓴 직후에는 읽어서 비교하는 검사도, 짝을 맞추는 검사도 이것을 잡지 못합니다.

막는 방법은 둘입니다.

| 방법 | 동작 | 문턱(내려갈 때) | 고르는 기준 |
|------|------|-----------------|-------------|
| BOR level 3 | 문턱 아래에서 칩을 리셋 | 2.75~2.88 V | 2.7 V 아래에서 할 일이 없는 제품 |
| PVD(Programmable Voltage Detector) | `PWR_CR`의 `PLS`와 `PVDE`로 미리 켜 두고, 저장 전에 `PWR_CSR`의 `PVDO`가 1이면(문턱보다 낮으면) 미룸 | `PLS` = 7에서 2.95~3.09 V | 낮은 전압에서도 계속 돌아야 하는 제품 |

BOR는 저장 도중에도 리셋을 겁니다. 그때 남는 상태는 두 섹터 순서로 대비하지만, 앞에서 적은 어중간한 비트까지 막지는 못합니다. PVD는 저장을 시작하기 전에만 막아 주므로, 확인한 뒤 전압이 2.7 V까지 내려가는 시간이 저장 시간보다 길어야 합니다. 기록 하나는 0.2 ms면 되지만 지우기까지 하려면 507 ms가 필요합니다. 공급 전압이 3.3 V보다 낮은 보드라면 BOR가 풀리는 문턱(최대 2.97 V)과 PVD 문턱이 평소 전압보다 충분히 아래인지 먼저 확인합니다.

> ⚠️ BOR는 option byte로 정합니다. option byte는 프로그램과 따로 저장되는 칩의 설정값입니다. BOR를 정하는 `FLASH_OPTCR` 레지스터에는 읽기 보호(RDP)도 함께 있습니다. RDP를 level 2(`0xCC`)로 쓰면 디버그 포트가 영영 닫히고 **되돌릴 수 없습니다.** level 1에서 level 0으로 내리면 flash 전체가 지워집니다. BOR만 바꿀 때도 먼저 현재 값을 읽고, RDP가 그대로인지 확인한 뒤 씁니다. BOR 자체는 RDP level 2가 아니라면 다시 바꿀 수 있습니다.

이 절의 설정은 문서에서 옮긴 것이고 실행하지 않았습니다.

## 이 방식을 써도 되는지 정하기

설정을 내부 flash에 두어도 되는지 위에서부터 차례로 묻습니다. 하나라도 걸리면 오른쪽을 먼저 해결합니다.

| 질문 | 아니라면 |
|------|----------|
| 16 KB 섹터 두 개를 비울 수 있나? | 외부 EEPROM이나 FRAM에 둔다. 한 섹터로는 꽉 찰 때 잃는다 |
| 길면 0.5초 멈춰도 되는 때가 있나? | 외부 메모리에 두거나, 아래의 두 뱅크 칩을 쓴다 |
| 평생 저장할 횟수가 수명 안인가? | 덜 자주 저장하거나 [백업 SRAM](/blog/embedded/modern-recipes/part3-05-linker-script-advanced)·FRAM에 둔다 |
| 값 하나씩 바뀌어도 되나? | 함께 바뀌어야 할 값을 한 기록으로 묶는다 |

마지막 질문은 놓치기 쉽습니다. 이 저장소가 지키는 것은 **키 하나**입니다. IP 주소와 넷마스크를 키 두 개로 나눠 저장하다 꺼지면 새 주소에 옛 넷마스크가 남습니다. 저마다 온전한 값이라 어떤 검사에도 걸리지 않습니다. 함께 쓰는 값은 슬롯을 키워 한 기록에 넣고, 뒤집은 값 대신 CRC로 전체를 확인합니다.

수명은 계산할 수 있습니다. DS8626이 보장하는 지우기 횟수는 섹터마다 최소 10,000번입니다. 키가 K개면 섹터를 옮길 때 K개 슬롯을 쓰므로, 지우기 한 번에 저장 2,048 − K번을 합니다.

$$
\text{저장 횟수} = 10{,}000 \times 2 \times (2{,}048 - K)
$$

키가 32개면 약 4,032만 번입니다.

| 저장 간격 | 다시 쓰기(1만 번) | 두 섹터 로그(4,032만 번) |
|-----------|-------------------|--------------------------|
| 1분마다 | 6.9일 | 76.7년 |
| 1초마다 | 2.8시간 | 1.3년 |

사용자가 바꾸는 설정이라면 넉넉하고, 1초마다 적는 누적 가동 시간이라면 1년 남짓에 닳습니다. 보존 기간도 함께 봅니다. DS8626은 1,000번 지운 뒤 85 °C에서 30년, 10,000번 지운 뒤 55 °C에서 20년을 보장합니다. 자주 지우면서 뜨거운 곳에 두는 제품은 두 조건을 모두 벗어날 수 있습니다.

직접 만들고 싶지 않다면 STM32CubeF4에 들어 있는 `EEPROM_Emulation` 예제도 두 페이지를 번갈아 씁니다. U-Boot도 환경 변수를 [두 벌로 번갈아 저장](/blog/embedded/bootloader/chapter13-env-bootcmd)해 같은 문제를 풉니다. 가져다 쓰더라도 섹터 번호와 `VoltageRange`가 보드와 맞는지 확인합니다.

## 지우면서 읽기 — 두 뱅크가 있는 칩

STM32F42x/F43x 중 뱅크가 둘인 칩은 한 뱅크를 지우거나 쓰는 동안 다른 뱅크에서 코드를 계속 실행합니다. 이것이 RWW(Read While Write)입니다. 코드는 뱅크 1에, 설정은 뱅크 2에 두면 앞에서 본 멈춤이 사라집니다. 두 뱅크를 동시에 쓰거나 지울 수는 없습니다.

2 MB 제품은 늘 두 뱅크이고, 1 MB 제품은 option byte의 `DB1M`으로 두 뱅크를 골라야 하며, 512 KB 제품은 뱅크가 하나입니다.

STM32F405/407에는 이 기능이 없습니다. 섹터를 둘로 나누면 전원 문제는 풀리지만 멈춤은 그대로입니다. 새 펌웨어를 내려받아 저장할 때도 마찬가지라, 받는 일과 지우는 일이 겹치지 않도록 먼저 지우고 나서 받습니다. 이미지는 절대 주소로 링크되므로 두 자리에서 실행하려면 자리마다 따로 링크합니다. 이미지 두 벌을 바꾸고 되돌리는 방법은 [Bootloader Ch 17](/blog/embedded/bootloader/chapter17-ab-update)에 있습니다.

## 자주 보는 함정

> ⚠️ 설정 섹터에 코드가 들어간다

링커는 섹터 1, 2를 비워 둬야 한다는 것을 모릅니다. 영역을 나누지 않으면 펌웨어가 커진 어느 날 그 자리에 코드가 놓이고, 첫 지우기가 코드를 지웁니다. 링커 스크립트에서 영역을 나눕니다. 칩은 섹터 0의 벡터 테이블로 부팅하므로 `BOOT`에는 부트로더를 두고, 부트로더가 `APP`으로 넘어가면서 VTOR를 `0x0800C000`으로 바꿉니다([2-04](/blog/embedded/modern-recipes/part2-04-cortex-m-exceptions#bootloader에서-application으로-넘기기)). 부트로더가 없다면 벡터 테이블과 시작 코드를 `BOOT`에, 나머지 코드를 `APP`에 놓습니다.

```text
MEMORY {
    BOOT (rx)     : ORIGIN = 0x08000000, LENGTH = 16K   /* sector 0 */
    SETTINGS (r)  : ORIGIN = 0x08004000, LENGTH = 32K   /* sectors 1, 2 */
    APP (rx)      : ORIGIN = 0x0800C000, LENGTH = 976K  /* sectors 3-11 */
}
```

> ⚠️ 펌웨어를 구울 때 설정까지 지운다

디버거에서 전체 지우기(mass erase)를 고르면 설정 섹터도 지워집니다. 공장에서 넣은 보정값이 있다면 필요한 섹터만 지우도록 굽는 설정을 확인합니다.

> ⚠️ 두 태스크가 함께 저장한다

`next_slot`과 `FLASH_CR`은 하나뿐입니다. 저장하는 중에 다른 태스크나 인터럽트 핸들러가 또 저장하면 같은 슬롯에 두 값이 섞입니다. 저장은 태스크 하나에 맡기거나 mutex로 묶고, 인터럽트 핸들러에서는 저장하지 않습니다.

> ⚠️ 실패한 저장을 성공으로 여긴다

`store_set()`이 -1을 돌려주면 저장됐다고 볼 수 없습니다. 지금은 옛 값이 읽히지만, 다시 켜면 새 값이 읽힐 수도 있습니다. 화면에 "저장됨"을 띄우기 전에 반환값을 확인합니다.

## 정리

- 쓰기는 1을 0으로만 바꾸고, 0을 1로 바꾸려 해도 오류가 나지 않습니다. 쓰기 전에 직접 검사합니다.
- 한 섹터에 저장하면 지운 뒤 다시 쓰기 전에 전원이 꺼질 때 설정을 모두 잃습니다. 섹터 둘을 두고, 헤더를 **마지막에** 씁니다.
- 지우는 동안 CPU가 최대 0.5초 멈춥니다. 부팅할 때처럼 멈춰도 되는 때에 미리 옮겨 둡니다.
- 전압이 2.7 V 아래로 내려간 뒤의 저장은 쓴 직후의 검사로 걸러지지 않습니다. BOR나 PVD로 막습니다.
- 이 저장소는 키 하나씩만 지킵니다. 함께 바뀌어야 하는 값은 한 기록에 넣습니다.

다음 편 [4-14: DDR 초기화 실패 진단](/blog/embedded/modern-recipes/part4-14-ddr-init-failure)은 칩 안 메모리를 벗어나, Linux SoC가 외부 DDR을 초기화하다 실패할 때 원인을 좁히는 방법을 다룹니다.

## 관련 항목

- [4-04: 클럭 설정](/blog/embedded/modern-recipes/part4-04-clock-setup) — flash를 읽을 때의 wait state 설정
- [4-12: 워치독 (IWDG/WWDG)](/blog/embedded/modern-recipes/part4-12-watchdog) — 지우는 시간보다 긴 제한 시간 정하기
- [2-04: Cortex-M4 예외 처리](/blog/embedded/modern-recipes/part2-04-cortex-m-exceptions#bootloader에서-application으로-넘기기) — 섹터 0의 부트로더가 앱으로 넘어가는 과정
- [2-05: ARM 메모리 맵](/blog/embedded/modern-recipes/part2-05-arm-memory-map) — flash 주소에 그냥 대입하면 일어나는 일

## 1차 자료

- ST, RM0090 Rev 23: 2.1.2절(D-bus와 CCM), Table 5(섹터), 3.6절(지우기·쓰기·RWW), 3.7.3절(RDP), 3.9.5절·3.9.7절(`FLASH_SR`, `FLASH_CR`), `FLASH_OPTCR`의 `BOR_LEV`
- ST, DS8626 Rev 12: Table 19(BOR·PVD 문턱), Table 40(쓰기·지우기 시간), Table 42(수명과 보존 기간)
- ST, STM32CubeF4 v1.28.3: [`EEPROM_Emulation/Src/eeprom.c`](https://github.com/STMicroelectronics/STM32CubeF4/blob/v1.28.3/Projects/STM32F4-Discovery/Applications/EEPROM/EEPROM_Emulation/Src/eeprom.c)
- Renode 1.17.1: [`STM32F4_FlashController.cs`](https://github.com/renode/renode-infrastructure/blob/137582ff0564c25f0bf3ea24870018c87a66f88c/src/Emulator/Peripherals/Peripherals/MTD/STM32F4_FlashController.cs) — 지우기만 구현하고 `PG`·`BSY`·오류 비트는 처리하지 않음
