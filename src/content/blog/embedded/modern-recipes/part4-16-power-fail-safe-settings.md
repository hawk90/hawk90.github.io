---
title: "저장하다 전원이 꺼진 뒤 설정이 쓰레기값일 때 — 순번과 CRC를 붙인 기록"
slug: "embedded/modern-recipes/part4-16-power-fail-safe-settings"
date: 2026-12-31T13:00:00
description: "설정 구조체를 저장하는 도중 전원이 꺼지면 다음 부팅에서 절반만 써진 값을 읽습니다. PC의 flash 모델에서 바이트마다 전원을 끊어 재현하고, 순번과 CRC를 붙인 기록을 이어 쓰는 방식으로 옛 설정을 지킵니다."
series: "Modern Embedded Recipes"
seriesOrder: 164
tags: [recipes, flash, crc, power-fail, settings]
draft: true
topics: ["embedded"]
---

## 한 줄 요약

> **옛 기록은 새 기록이 완성될 때까지 지우지 않고, 완성됐는지는 CRC로 확인합니다.** 켤 때는 CRC가 맞는 기록 가운데 순번이 가장 큰 것을 읽습니다.

## 어떤 상황에서 쓰나

장치의 설정은 구조체 하나입니다. 통신 속도, 센서의 보정값 두 개, 장치 이름이 들어 있습니다. 사용자가 저장을 누르고 바로 플러그를 뽑았더니, 다음에 켰을 때 센서값이 엉뚱하고 이름은 깨져 있습니다. 공장 초기화를 해야 돌아옵니다.

[4-13](/blog/embedded/modern-recipes/part4-13-flash-programming)은 STM32F4의 내부 flash에 **값을 하나씩** 저장하면서 같은 문제를 풀었습니다. 그 글의 저장소는 함께 바뀌어야 하는 여러 값을 묶어 주지 않습니다. 여기서는 구조체를 통째로 한 기록에 넣습니다. 저장할 곳은 4 KB씩 지우는 외부 SPI NOR flash로 잡았습니다. 레지스터를 다루는 법과 내부 flash가 지우는 동안 멈추는 문제는 4-13에 있습니다.

실험은 모두 PC에서 했습니다. RAM 배열이 flash를 흉내 내며, 쓰면 비트가 1에서 0으로만 바뀌고 지우면 섹터가 모두 1이 됩니다. 실제 칩에서는 돌리지 않았습니다.

## 지우고 그 자리에 쓰면

가장 먼저 떠오르는 코드입니다. 한 번도 저장한 적이 없는지는 첫 값이 `0xFFFFFFFF`인지로 압니다.

```c
static void save(const settings_t *s) {
    flash_erase(0);
    flash_program(0, s, sizeof *s);
}
static int load(settings_t *s) {
    memcpy(s, flash, sizeof *s);
    if (s->baud != 0xFFFFFFFFu) return 1;
    *s = defaults;
    return 0;
}
```

설정을 200번 저장하면서, 저장할 때마다 가능한 모든 지점에서 전원을 끊었습니다. 쓰기는 한 바이트마다, 지우기는 256바이트마다 한 지점입니다. 그리고 다시 켜서 읽은 값을 나눴습니다.

```text
cuts 8800: old 200  new 0  defaults 3201  garbage 5399
for example: baud 9601 offset -1 gain -1 name "????????????????"
```

이름의 `?`는 출력할 수 없는 `0xFF` 바이트를 바꿔 적은 것입니다. 통신 속도는 새 값인데 보정값은 둘 다 지워진 상태인 -1입니다. **첫 값만 멀쩡해서 `load()`는 성공을 돌려줍니다.** 증상과 똑같습니다.

옛 값이 남은 200번은 지우기를 시작하기 전에 끊은 경우입니다. 지우기 시작하면 옛 값은 이미 없습니다. 읽는 쪽에 검사를 넣으면 쓰레기를 기본값으로 바꿀 수는 있어도, 사용자의 설정은 돌아오지 않습니다.

## 옆에 새로 쓰고 순번을 붙이면

옛 값을 지키려면 새 값은 다른 자리에 써야 합니다. 섹터 두 개를 64바이트 칸으로 나누고 앞에서부터 이어 씁니다. 순번이 가장 큰 칸이 최신입니다.

그런데 순번만 보고 고르면 이렇습니다.

```text
cuts 8048: old 1048  new 0  defaults 0  garbage 7000
```

여전히 쓰레기를 읽습니다. 순번이 먼저 써지고 내용은 아직 비어 있을 때 전원이 꺼지면, 쓰다 만 칸이 최신으로 뽑힙니다. 옛 기록은 옆 칸에 그대로 있는데 고르지 않은 것입니다. 자리를 나누는 것과 **완성됐는지 아는 것**은 다른 문제입니다.

## CRC가 맞는 것만 후보로

기록 앞에 CRC-32를 두고, 순번과 길이와 내용을 모두 계산에 넣습니다. 하나라도 덜 써졌으면 값이 맞지 않습니다.

```c
typedef struct {
    uint32_t   crc;                     /* over seq, len and body */
    uint32_t   seq;
    uint32_t   len;                     /* bytes used in body */
    settings_t body;
} record_t;
```

읽는 쪽은 비었거나, 길이가 말이 안 되거나, CRC가 틀린 칸을 건너뜁니다. 길이를 먼저 보는 까닭은 깨진 길이를 믿고 칸 밖까지 읽지 않기 위해서입니다.

```c
    if (r->seq == 0xFFFFFFFFu) return 0;
    if (r->len > SLOT - BODY_AT) return 0;
    if (r->crc != crc32(slot + CRC_AT, BODY_AT - CRC_AT + r->len)) return 0;
```

저장할 때는 최신 칸 바로 뒤의 빈 칸을 씁니다. 섹터가 다 차면 다른 섹터를 지우고 그 첫 칸으로 갑니다. 지금 유효한 기록이 있는 섹터는 지우지 않습니다.

```c
    int to = at + 1;
    while (to % PER_SECTOR != 0 && !is_blank(to)) to++;
    if (to % PER_SECTOR == 0) {         /* sector full: take the other one */
        to %= SLOTS;
        flash_erase((uint32_t)to * SLOT);
    }
    flash_program((uint32_t)to * SLOT, &r, BODY_AT + r.len);
```

`is_blank()`가 필요한 이유는 지난번에 쓰다 만 칸 때문입니다. 그 위에 다시 쓰면 0이 된 비트가 돌아오지 않아 새 기록까지 깨집니다. 같은 시험의 결과입니다.

```text
cuts 8048: old 8048  new 0  defaults 0  garbage 0
next save worked 8048 of 8048
```

어디서 끊어도 옛 설정이 통째로 나왔습니다. 마지막 바이트까지 써야 CRC가 맞으므로, 도중에 끊긴 저장은 모두 "저장하지 않은 것"이 됩니다. 둘째 줄은 끊긴 뒤 다시 켜서 한 번 더 저장하고 읽은 결과입니다. 쓰다 만 칸이 남아 있어도 다음 저장이 막히지 않았습니다.

## 펌웨어를 바꿔 항목이 늘면

쓰레기값은 전원과 상관없이도 생깁니다. 새 펌웨어가 구조체 끝에 항목을 더하면, 옛 기록에는 그 자리가 없습니다. 그래서 길이를 함께 적었습니다. `load()`는 기본값을 먼저 채우고 기록에 있는 만큼만 덮습니다.

```c
    *s = defaults;
    if (find_newest(&r) < 0) return 0;
    memcpy(s, &r.body, r.len <= sizeof *s ? r.len : sizeof *s);
```

통신 속도와 `offset`만 있던 8바이트 기록을 새 코드로 읽은 결과입니다. 없던 항목은 기본값으로 나옵니다.

```text
old record: baud 9600 offset -7 gain 1000 name "new device"
```

이 방법은 항목을 **끝에만** 더할 때 통합니다. 순서나 뜻을 바꾸려면 형식 번호를 기록에 넣고 변환 코드를 둡니다.

## 얼마나 오래 쓸 수 있나

이어 쓰면 덜 지웁니다. 6,400번 저장하는 동안 처음 코드는 6,400번, 고친 코드는 100번 지웠습니다. 한 섹터에 64칸이 들어가기 때문입니다.

예로 든 W25Q128JV는 섹터마다 최소 10만 번의 쓰기·지우기를 보장합니다. 섹터가 둘이므로 저장할 수 있는 횟수는 100,000 × 64 × 2, 약 1,280만 번으로 계산됩니다.

| 저장 간격 | 한 자리에 지우고 쓰기 | 두 섹터에 이어 쓰기 |
|---|---|---|
| 1분마다 | 69일 | 24년 |
| 1초마다 | 28시간 | 148일 |

모자라면 섹터를 늘립니다. `SECTORS`를 8로 하면 수명도 네 배입니다. 값이 바뀌지 않았으면 저장하지 않는 검사 한 줄이 더 큰 효과를 낼 때도 많습니다.

## 어떤 방식을 고를까

| 상황 | 고를 것 |
|---|---|
| 값이 서로 독립이고 하나씩 바뀜 | 4-13의 키와 값 기록 |
| 여러 값이 함께 맞아야 함 | 이 글의 구조체 기록 |
| ESP32 계열 | 직접 만들기 전에 [NVS](/blog/embedded/riscv/esp32-c3-mastering/chapter03-memory-flash) |
| 파일이 필요함 | 전원 차단을 견디는 파일 시스템(LittleFS 등) |
| 1초보다 자주 바뀌는 값 | FRAM이나 배터리로 지키는 RAM |

실제 보드로 옮길 때는 세 가지를 더 봅니다.

- **모델은 비트를 0 아니면 1로만 둡니다.** 실제로는 덜 써진 비트가 지금은 맞게 읽히고 나중에 달라질 수 있습니다. 전압이 떨어지기 시작하면 새 저장을 시작하지 않게 합니다.
- **CRC는 쓰다 만 기록을 거르는 용도입니다.** 누가 일부러 고친 값은 막지 못합니다.
- **저장은 한 곳에서만 부릅니다.** 두 task가 동시에 부르면 같은 칸에 씁니다.

## 직접 돌려 보기

`METHOD`가 1이면 처음 코드, 2면 순번만, 3이면 CRC까지 봅니다.

```bash
for m in 1 2 3; do
  clang -std=c11 -O1 -g -Wall -Wextra -fsanitize=address,undefined \
      -DMETHOD=$m settings.c -o settings$m && ./settings$m
done
```

Apple clang 21, macOS에서 실행했습니다. 옮겨 갈 칩의 드라이버로 바꿀 것은 `flash_program()`, `flash_erase()`와 `flash[]`를 직접 읽는 곳입니다. SPI NOR의 쓰기 명령은 256바이트 페이지를 넘지 못하지만, 64바이트 칸은 페이지를 넘어가지 않습니다.

<details>
<summary>settings.c 전체</summary>

```c title="settings.c"
/* settings.c: save one struct in NOR flash, cut the power at every step */
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

/* ---- flash model: program clears bits, erase sets a whole sector ---- */
enum { SECTOR = 4096, SECTORS = 2, SIZE = SECTOR * SECTORS };
static uint8_t flash[SIZE];
static long steps_left = -1;            /* -1: the power stays on */
static int powered = 1, erases;

static int step(void) {                 /* 0: this step does not happen */
    if (steps_left == 0) powered = 0;
    if (steps_left > 0) steps_left--;
    return powered;
}

static void flash_program(uint32_t at, const void *src, size_t n) {
    const uint8_t *p = src;
    for (size_t i = 0; i < n; i++)
        if (step()) flash[at + i] &= p[i];
}

static void flash_erase(uint32_t at) {  /* 16 steps of 256 bytes */
    for (int i = 0; i < SECTOR; i += 256)
        if (step()) memset(flash + at + i, 0xFF, 256);
    erases += powered;
}

/* ---- what the product wants to keep ---- */
typedef struct {
    uint32_t baud;
    int32_t  offset;                    /* offset and gain belong together */
    int32_t  gain;
    char     name[16];
} settings_t;

static const settings_t defaults = { 115200, 0, 1000, "new device" };

static uint32_t crc32(const void *data, size_t n) {
    const uint8_t *p = data;
    uint32_t crc = 0xFFFFFFFFu;
    while (n--) {
        crc ^= *p++;
        for (int i = 0; i < 8; i++)
            crc = (crc >> 1) ^ (0xEDB88320u & (0u - (crc & 1)));
    }
    return ~crc;
}

#if METHOD == 1                         /* erase, then write in place */
static void save(const settings_t *s) {
    flash_erase(0);
    flash_program(0, s, sizeof *s);
}
static int load(settings_t *s) {
    memcpy(s, flash, sizeof *s);
    if (s->baud != 0xFFFFFFFFu) return 1;
    *s = defaults;
    return 0;
}
#else                                   /* 2: no CRC check, 3: the real one */
typedef struct {
    uint32_t   crc;                     /* over seq, len and body */
    uint32_t   seq;
    uint32_t   len;                     /* bytes used in body */
    settings_t body;
} record_t;

enum { SLOT = 64, SLOTS = SIZE / SLOT, PER_SECTOR = SECTOR / SLOT,
       BODY_AT = offsetof(record_t, body), CRC_AT = offsetof(record_t, seq) };
_Static_assert(sizeof(record_t) <= SLOT, "record does not fit in a slot");

static int read_slot(int i, record_t *r) {
    const uint8_t *slot = flash + i * SLOT;
    memcpy(r, slot, sizeof *r);
    if (r->seq == 0xFFFFFFFFu) return 0;
#if METHOD == 3
    if (r->len > SLOT - BODY_AT) return 0;
    if (r->crc != crc32(slot + CRC_AT, BODY_AT - CRC_AT + r->len)) return 0;
#endif
    return 1;
}

static int find_newest(record_t *best) {
    record_t r;
    int at = -1;
    for (int i = 0; i < SLOTS; i++)
        if (read_slot(i, &r) && (at < 0 || r.seq > best->seq)) {
            *best = r;
            at = i;
        }
    return at;
}

static int is_blank(int i) {
    for (int b = 0; b < SLOT; b++)
        if (flash[i * SLOT + b] != 0xFF) return 0;
    return 1;
}

static void save(const settings_t *s) {
    record_t r, old;
    int at = find_newest(&old);
    memset(&r, 0, sizeof r);
    r.seq = at < 0 ? 1 : old.seq + 1;
    r.len = sizeof *s;
    r.body = *s;
    r.crc = crc32(&r.seq, BODY_AT - CRC_AT + r.len);

    /* next blank slot in the same sector; a torn slot is skipped */
    int to = at + 1;
    while (to % PER_SECTOR != 0 && !is_blank(to)) to++;
    if (to % PER_SECTOR == 0) {         /* sector full: take the other one */
        to %= SLOTS;
        flash_erase((uint32_t)to * SLOT);
    }
    flash_program((uint32_t)to * SLOT, &r, BODY_AT + r.len);
}

static int load(settings_t *s) {
    record_t r;
    *s = defaults;
    if (find_newest(&r) < 0) return 0;
    memcpy(s, &r.body, r.len <= sizeof *s ? r.len : sizeof *s);
    return 1;
}
#endif

/* ---- the test: every save, every step ---- */
static settings_t make(int i) {
    settings_t s = { 9600u + (uint32_t)i, 1000 + i, -1000 - i, "" };
    snprintf(s.name, sizeof s.name, "unit-%d", i);
    return s;
}
static int same(const settings_t *a, const settings_t *b) {
    return memcmp(a, b, sizeof *a) == 0;
}

int main(void) {
    static uint8_t before[SIZE];
    long cuts = 0, n_old = 0, n_new = 0, n_def = 0, n_bad = 0, again = 0;
    settings_t got, bad = {0};
    if (crc32("123456789", 9) != 0xCBF43926u) return 1;
    memset(flash, 0xFF, SIZE);
    settings_t cur = make(0);
    save(&cur);
    for (int i = 1; i <= 200; i++) {
        settings_t next = make(i), third = make(1000 + i);
        memcpy(before, flash, SIZE);
        for (long cut = 0; ; cut++) {
            memcpy(flash, before, SIZE);
            steps_left = cut;
            save(&next);
            int finished = powered;
            steps_left = -1;            /* power is back: boot */
            powered = 1;
            if (finished) break;
            cuts++;
            int found = load(&got);
            if (!found) n_def++;
            else if (same(&got, &cur)) n_old++;
            else if (same(&got, &next)) n_new++;
            else {
                n_bad++;                /* keep one sample to print */
                if (i == 1 && bad.baud != next.baud) bad = got;
            }
            save(&third);               /* the device must still save */
            load(&got);
            again += same(&got, &third);
        }
        cur = next;
    }
    printf("cuts %ld: old %ld  new %ld  defaults %ld  garbage %ld\n",
           cuts, n_old, n_new, n_def, n_bad);
    printf("next save worked %ld of %ld\n", again, cuts);
    if (n_bad)
        printf("for example: baud %u offset %d gain %d name \"%.16s\"\n",
               bad.baud, bad.offset, bad.gain, bad.name);
    erases = 0;
    for (int i = 0; i < 6400; i++) save(&cur);
    printf("6400 saves: %d erases\n", erases);
#if METHOD == 3
    record_t v1 = { 0, 1, 8, { 9600, -7, 0, "" } };     /* no gain, no name */
    v1.crc = crc32(&v1.seq, BODY_AT - CRC_AT + v1.len);
    memset(flash, 0xFF, SIZE);
    flash_program(0, &v1, BODY_AT + v1.len);
    load(&got);
    printf("old record: baud %u offset %d gain %d name \"%s\"\n",
           got.baud, got.offset, got.gain, got.name);
#endif
    return 0;
}
```

</details>

## 정리

- 지우고 같은 자리에 쓰면 그 사이에는 옛 값도 새 값도 없습니다.
- 자리를 나누고 순번을 붙여도, 완성됐는지 모르면 쓰다 만 기록을 고릅니다.
- CRC가 맞는 것 가운데 순번이 가장 큰 기록을 읽습니다.
- 쓰다 만 칸에는 다시 쓰지 않습니다.
- 길이를 함께 적으면 항목이 늘어난 펌웨어도 옛 설정을 읽습니다.

## 참고 자료

- Winbond, [W25Q128JV Revision I](https://www.winbond.com/resource-files/W25Q128JV%20RevI%2008232021%20Plus.pdf) — 4 KB 섹터, 256바이트 페이지, 섹터마다 최소 10만 번의 쓰기·지우기
- [CRC 목록의 CRC-32/ISO-HDLC](https://reveng.sourceforge.io/crc-catalogue/17plus.htm#crc.cat.crc-32-iso-hdlc) — 이 글의 CRC. `123456789`를 넣으면 `0xCBF43926`

## 관련 항목

- [4-13: Flash 프로그래밍](/blog/embedded/modern-recipes/part4-13-flash-programming) — STM32F4 내부 flash에 키와 값을 저장하는 방법, 지우는 동안의 멈춤
- [5-14: RTC 활용](/blog/embedded/modern-recipes/part5-14-rtc-utilization) — 배터리로 지키는 백업 레지스터
- [ESP32-C3 Ch 3](/blog/embedded/riscv/esp32-c3-mastering/chapter03-memory-flash) — NVS, SPIFFS, LittleFS를 같은 방법으로 끊어 본 결과
