---
title: "한 바이트를 잃은 뒤로 메시지가 모두 깨질 때 — COBS 프레이밍과 CRC, 재전송"
slug: "embedded/modern-recipes/part4-15-serial-framing-cobs"
date: 2026-12-31T12:00:00
description: "직렬 통신에서 한 바이트를 잃은 뒤 멀쩡한 메시지까지 버려지는 까닭을 PC에서 재현합니다. 길이만 믿는 형식을 COBS와 CRC-16으로 바꿔 다음 메시지부터 되찾고, 재전송이 명령을 두 번 실행하지 않게 순서 번호를 붙입니다."
series: "Modern Embedded Recipes"
seriesOrder: 161
tags: [recipes, uart, protocol, cobs, crc]
draft: true
topics: ["embedded"]
---

## 한 줄 요약

> **메시지의 경계는 데이터에 나올 수 없는 바이트로 표시합니다.** 길이만 믿으면 한 번 어긋난 뒤 언제 맞을지 알 수 없습니다. COBS는 경계를, CRC는 내용을, 순서 번호와 재전송은 빠진 메시지를 맡습니다.

## 어떤 상황에서 쓰나

보드가 UART로 센서값을 PC에 보냅니다. 메시지마다 길이가 달라서 맨 앞에 길이를 적고 끝에는 CRC(Cyclic Redundancy Check)를 붙였습니다. 며칠 동안 잘 돌다가 한 번 바이트를 놓치면, 그 뒤로는 멀쩡히 도착한 메시지까지 한참 버려집니다. 다시 연결하면 낫습니다.

바이트를 놓치는 일 자체는 막기 어렵습니다. 수신이 밀리면 UART가 새 바이트를 버리고([4-07](/blog/embedded/modern-recipes/part4-07-uart-driver)), 선로의 잡음은 비트를 뒤집습니다. 그래서 받는 쪽이 **다음 메시지부터 스스로 돌아오게** 만들어야 합니다.

길이가 고정된 명령이라면 [시작 표시와 체크섬으로 다시 맞추는 방법](/blog/embedded/rtos/practical-internals/part3-11-stream-message-buffer#고치는-방법은-둘입니다)이 있습니다. 이 글은 길이가 변하는 메시지를 다루고, 잃은 메시지를 다시 받는 데까지 갑니다.

실제 UART 대신 PC에서 바이트를 받는 함수에 하나씩 넣었습니다. Apple clang 21, macOS에서 실행했습니다. 시간과 인터럽트는 흉내 내지 않으므로 타임아웃 값은 여기서 나오지 않습니다.

## 길이만 믿으면

첫 형식은 이렇습니다. 데이터의 첫 바이트는 메시지 번호입니다.

| 자리 | 길이 | 데이터 | CRC-16 |
|---|---|---|---|
| 크기 | 1바이트 | 5~16바이트 | 2바이트 |

받는 쪽은 첫 바이트를 길이로 읽고, 그만큼 모이면 CRC를 검사합니다. 틀리면 버리고 다음 바이트부터 새 메시지로 봅니다.

```c
static void rx_length(uint8_t c) {
    static uint8_t f[BUF];
    static size_t n;
    f[n++] = c;
    if (n == (size_t)f[0] + 3) { check(f + 1, n - 1); n = 0; }
}
```

메시지 200개를 보내면서 50번에만 고장을 냈습니다. `lose`는 가운데 한 바이트를 뺀 것이고, `flip-first`와 `flip-last`는 첫 바이트와 끝 바이트에서 비트 하나를 뒤집은 것입니다.

```text
length none       good 200  bad  0  missing: none
length lose       good 106  bad 16  missing: 50-143
length flip-first good 174  bad  5  missing: 50-75
length flip-last  good 199  bad  1  missing: 50
```

**한 바이트를 잃고 메시지 94개를 버렸습니다.** 50번이 한 바이트 짧아졌으니 받는 쪽은 51번의 첫 바이트까지 50번으로 가져갑니다. 51번의 길이가 사라졌고, 다음 바이트인 메시지 번호 51을 길이로 읽습니다. 그 뒤로는 데이터가 계속 길이 노릇을 합니다.

144번에서 돌아온 것은 우연입니다. 잘못 자른 끝이 마침 진짜 경계와 겹쳤을 뿐이라, 데이터가 바뀌면 이 횟수도 바뀝니다. CRC는 제 일을 했습니다. 깨진 메시지를 통과시키지 않았지만 **어디서 다시 시작할지는 알려 주지 못합니다.**

끝 바이트만 뒤집힌 경우에는 하나만 잃었습니다. 길이가 맞아서 자르는 자리가 그대로였기 때문입니다. 비트를 뒤집는 시험만 하면 이 문제를 못 볼 수 있습니다.

## 0을 경계로만 쓰기: COBS

경계 바이트를 하나 정하고, 데이터에는 그 값이 절대 나오지 않게 하면 됩니다. COBS(Consistent Overhead Byte Stuffing)는 데이터에서 `0x00`을 없애는 방법입니다. 데이터를 0이 나오는 자리에서 끊고, 0 대신 **다음 0까지의 거리**를 적습니다.

예를 들어 `11 00 22 33`은 `02 11 03 22 33`이 됩니다. 앞의 `02`는 두 칸 뒤에 0이 있었다는 뜻이고, 그 자리의 `03`은 세 칸 뒤, 곧 데이터의 끝을 가리킵니다. 보낼 때는 뒤에 경계 `00`을 붙입니다.

거리는 한 바이트라 255까지만 적을 수 있어서, 0이 없는 데이터가 길면 중간에 하나씩 더 들어갑니다. 늘어나는 양은 한 바이트에, 데이터 254바이트마다 많아야 한 바이트를 더한 만큼입니다([Cheshire·Baker](http://www.stuartcheshire.org/papers/COBSforToN.pdf)). 최악의 크기를 미리 알 수 있어 버퍼를 고정 크기로 잡기 좋습니다.

```c
/* COBS: the output holds no 0x00. Needs n + n/254 + 1 bytes at out. */
static size_t cobs_encode(const uint8_t *in, size_t n, uint8_t *out) {
    size_t w = 1, code_at = 0;
    uint8_t code = 1;                       /* distance to the next zero */
    for (size_t i = 0; i < n; i++) {
        if (in[i] != 0) {
            out[w++] = in[i];
            code++;
        }
        if (in[i] == 0 || (code == 0xFF && i + 1 < n)) {
            out[code_at] = code;
            code_at = w++;
            code = 1;
        }
    }
    out[code_at] = code;
    return w;
}
```

받는 쪽은 0이 올 때까지 모았다가 풉니다. 길이는 보내지 않습니다.

```c
static void rx_cobs(uint8_t c) {
    static uint8_t f[BUF], d[BUF];
    static size_t n;
    static int too_long;
    if (c != 0) {
        if (n < 40) f[n++] = c; else too_long = 1;
        return;
    }
    if (n > 0) {                            /* two zeros in a row: nothing */
        if (too_long) bad++; else check(d, cobs_decode(f, n, d));
    }
    n = 0;
    too_long = 0;
}
```

40은 이 프로토콜의 가장 긴 메시지보다 넉넉하게 잡은 상한입니다. 경계를 잃어 메시지가 이어 붙거나 선로에 잡음이 계속 들어와도 버퍼를 넘기지 않습니다. 같은 고장을 넣었습니다.

```text
cobs   none       good 200  bad  0  missing: none
cobs   lose       good 199  bad  1  missing: 50
cobs   flip-first good 199  bad  1  missing: 50
cobs   flip-last  good 198  bad  1  missing: 50-51
```

이제 고장 난 메시지만 잃습니다. 예외는 `flip-last`입니다. 이번에는 끝 바이트가 경계 `00`이라 50번과 51번이 하나로 붙었고, 둘을 함께 버렸습니다. 메시지 **앞에도** `00`을 하나 보내면 이것도 하나로 줄어듭니다.

```text
cobs+  flip-last  good 199  bad  1  missing: 50
```

앞의 `00`은 드물게 보내는 장치에서 특히 쓸모가 있습니다. 쉬는 동안 들어온 잡음이 다음 메시지의 앞에 붙지 않게 끊어 주기 때문입니다.

### CRC는 여전히 필요합니다

COBS는 경계만 찾습니다. 데이터의 비트가 뒤집혀도 0만 나오지 않으면 그대로 풀립니다. 그래서 데이터에 CRC-16을 붙인 뒤 전체를 COBS로 바꿉니다. 받을 때는 반대로 풀고 나서 검사합니다.

CRC-16은 계산법이 여럿이라 이름만으로는 맞지 않습니다. 이 글의 것은 다항식 `0x1021`, 초깃값 `0xFFFF`인 [CRC-16/IBM-3740](https://reveng.sourceforge.io/crc-catalogue/16.htm#crc.cat.crc-16-ibm-3740)입니다. 문자열 `123456789`를 넣어 `0x29B1`이 나오는지로 양쪽이 같은지 확인합니다.

## 잃은 메시지를 다시 받기

센서값이라면 하나쯤 잃어도 다음 값이 옵니다. 메시지 번호가 건너뛴 것을 세어 두면 충분합니다. "모터를 10칸 움직여라" 같은 명령은 다릅니다. 받았다는 답(ACK)을 받고, 답이 없으면 다시 보내야 합니다.

여기에 함정이 있습니다. 답이 없을 때 **명령이 사라졌는지 답이 사라졌는지 보내는 쪽은 구별하지 못합니다.** 10칸 이동을 열 번 보내면서 명령 하나와 답 하나를 없앴습니다.

```text
no retry       position  90 (want 100)  frames 10  host saw 2 failed
retry          position 110 (want 100)  frames 12  host saw 0 failed
retry + seq    position 100 (want 100)  frames 12  host saw 0 failed
```

재전송만 넣으면 보내는 쪽은 모두 성공했다고 보는데 모터는 한 번 더 움직였습니다. 답만 사라진 명령을 두 번 실행했기 때문입니다. 순서 번호가 직전과 같으면 실행하지 않되, **답은 다시 보냅니다.** 답까지 생략하면 보내는 쪽은 이미 실행된 명령을 실패로 봅니다.

```c
static bool device(int seq) {
    if (!check_seq || seq != last_seq) {
        position += 10;
        last_seq = seq;
    }
    return !ack_lost();         /* a duplicate gets an ACK too */
}
```

이 코드는 한 번에 하나만 보내고 답을 기다리는 방식에 맞습니다. 실제로 쓸 때 세 가지를 더 정합니다.

- **ACK에도 번호를 넣습니다.** 늦게 온 이전 답을 이번 답으로 착각하지 않기 위해서입니다.
- **타임아웃은 가장 긴 왕복보다 길게 잡습니다.** 명령과 답이 선로에서 걸리는 시간에 장치가 처리하는 시간을 더합니다. 115200 baud, 8N1이면 한 바이트가 약 87 µs입니다.
- **다시 켰을 때의 번호를 정합니다.** 한쪽만 재부팅하면 새 명령의 번호가 직전 번호와 우연히 같아 조용히 무시될 수 있습니다. 연결할 때 번호를 새로 맞추는 메시지를 둡니다.

## 무엇을 고를까

| 상황 | 고를 것 |
|---|---|
| 사람이 터미널로 읽는 로그 | 줄바꿈으로 나눈 텍스트 |
| 텍스트 명령, 가끔 틀려도 됨 | 줄바꿈과 줄마다 체크섬 |
| 이진 데이터, 다음 값이 곧 옴 | COBS + CRC-16 + 메시지 번호 |
| 빠지면 안 되는 명령 | 위에 ACK, 재전송, 중복 검사 |
| 이미 정해진 형식이 길이만 씀 | 바이트 사이의 최대 간격을 정하고, 넘으면 처음부터 다시 받음 |

마지막 줄은 형식을 바꿀 수 없을 때의 차선책입니다. 메시지 사이에 쉬는 시간이 있어야 통하고, 쉬지 않고 이어 보내는 장치에는 맞지 않습니다.

## 직접 돌려 보기

파일 두 개를 저장하고 아래처럼 빌드합니다. `./framing`은 인수가 없으면 CRC의 확인값과 1~600바이트의 COBS 왕복을 검사합니다.

```bash
clang -std=c11 -O1 -g -Wall -Wextra -fsanitize=address,undefined framing.c -o framing
clang -std=c11 -O1 -g -Wall -Wextra -fsanitize=address,undefined arq.c -o arq
./framing
for f in none lose flip-first flip-last; do
  for m in length cobs cobs+; do ./framing $m $f; done
done
./arq
```

<details>
<summary>framing.c 전체</summary>

```c title="framing.c"
/* framing.c: the same messages, the same line faults, two framings */
#include <stdint.h>
#include <stdio.h>
#include <string.h>

enum { MESSAGES = 200, MAX_BODY = 32, BUF = 300 };

/* CRC-16/IBM-3740: poly 0x1021, init 0xFFFF, no reflection */
static uint16_t crc16(const uint8_t *p, size_t n) {
    uint16_t crc = 0xFFFF;
    while (n--) {
        crc ^= (uint16_t)(*p++ << 8);
        for (int i = 0; i < 8; i++)
            crc = (uint16_t)((crc & 0x8000) ? (crc << 1) ^ 0x1021 : crc << 1);
    }
    return crc;
}

/* COBS: the output holds no 0x00. Needs n + n/254 + 1 bytes at out. */
static size_t cobs_encode(const uint8_t *in, size_t n, uint8_t *out) {
    size_t w = 1, code_at = 0;
    uint8_t code = 1;                       /* distance to the next zero */
    for (size_t i = 0; i < n; i++) {
        if (in[i] != 0) {
            out[w++] = in[i];
            code++;
        }
        if (in[i] == 0 || (code == 0xFF && i + 1 < n)) {
            out[code_at] = code;
            code_at = w++;
            code = 1;
        }
    }
    out[code_at] = code;
    return w;
}

/* Returns the decoded size, or 0 when the block is not valid COBS. */
static size_t cobs_decode(const uint8_t *in, size_t n, uint8_t *out) {
    size_t r = 0, w = 0;
    while (r < n) {
        uint8_t code = in[r++];
        if (code == 0 || code - 1u > n - r) return 0;
        for (uint8_t i = 1; i < code; i++) {
            if (in[r] == 0) return 0;
            out[w++] = in[r++];
        }
        if (code != 0xFF && r < n) out[w++] = 0;
    }
    return w;
}

/* body: sequence number, then sensor values (many of them zero) */
static size_t make_body(int seq, uint8_t *b) {
    size_t n = 5 + (size_t)(seq * 7 % 12);
    b[0] = (uint8_t)seq;
    for (size_t i = 1; i < n; i++)
        b[i] = (i % 3 == 0) ? 0 : (uint8_t)(seq * 31 + (int)i * 17);
    return n;
}

static int good, bad;
static uint8_t seen[256];

static void check(const uint8_t *b, size_t n) {   /* body + CRC, big endian */
    if (n < 3 || crc16(b, n - 2) != (b[n - 2] << 8 | b[n - 1])) { bad++; return; }
    good++;
    seen[b[0]] = 1;
}

/* wire format 1: length, body, CRC */
static void rx_length(uint8_t c) {
    static uint8_t f[BUF];
    static size_t n;
    f[n++] = c;
    if (n == (size_t)f[0] + 3) { check(f + 1, n - 1); n = 0; }
}

/* wire format 2: COBS(body, CRC), 0x00 */
static void rx_cobs(uint8_t c) {
    static uint8_t f[BUF], d[BUF];
    static size_t n;
    static int too_long;
    if (c != 0) {
        if (n < 40) f[n++] = c; else too_long = 1;
        return;
    }
    if (n > 0) {                            /* two zeros in a row: nothing */
        if (too_long) bad++; else check(d, cobs_decode(f, n, d));
    }
    n = 0;
    too_long = 0;
}

static size_t frame(int cobs, int seq, uint8_t *out) {
    uint8_t b[MAX_BODY];
    size_t n = make_body(seq, b);
    uint16_t crc = crc16(b, n);
    b[n] = (uint8_t)(crc >> 8);
    b[n + 1] = (uint8_t)crc;
    if (cobs) {
        size_t w = cobs_encode(b, n + 2, out);
        out[w++] = 0;
        return w;
    }
    out[0] = (uint8_t)n;
    memcpy(out + 1, b, n + 2);
    return n + 3;
}

static int selftest(void) {
    static uint8_t in[600], enc[610], dec[610];
    if (crc16((const uint8_t *)"123456789", 9) != 0x29B1) return 1;
    for (size_t n = 1; n <= sizeof in; n++)
        for (int kind = 0; kind < 3; kind++) {      /* no, some, only zeros */
            for (size_t i = 0; i < n; i++)
                in[i] = kind == 0 ? 0x55 : kind == 1 ? (uint8_t)(i % 5) : 0;
            size_t w = cobs_encode(in, n, enc);
            if (memchr(enc, 0, w) || w > n + n / 254 + 1) return 1;
            if (cobs_decode(enc, w, dec) != n || memcmp(in, dec, n)) return 1;
        }
    puts("selftest ok");
    return 0;
}

int main(int argc, char **argv) {
    if (argc == 1) return selftest();
    int cobs = strncmp(argv[1], "cobs", 4) == 0;
    int lead = strcmp(argv[1], "cobs+") == 0;       /* 0x00 in front as well */
    const char *fault = argc > 2 ? argv[2] : "none";
    uint8_t w[BUF];
    for (int seq = 0; seq < MESSAGES; seq++) {
        size_t n = frame(cobs, seq, w);
        if (seq == 50) {
            if (!strcmp(fault, "lose")) { memmove(w + 4, w + 5, n - 5); n--; }
            if (!strcmp(fault, "flip-first")) w[0] ^= 0x40;
            if (!strcmp(fault, "flip-last")) w[n - 1] ^= 0x40;
        }
        if (lead) rx_cobs(0);
        for (size_t i = 0; i < n; i++) (cobs ? rx_cobs : rx_length)(w[i]);
    }
    printf("%-6s %-10s good %3d  bad %2d  missing:", argv[1], fault, good, bad);
    int from = -1, shown = 0;
    for (int s = 0; s <= MESSAGES; s++) {
        if (s < MESSAGES && !seen[s]) { if (from < 0) from = s; continue; }
        if (from >= 0) {
            printf(from == s - 1 ? " %d" : " %d-%d", from, s - 1);
            from = -1;
            shown = 1;
        }
    }
    puts(shown ? "" : " none");
    return 0;
}
```

</details>

<details>
<summary>arq.c 전체</summary>

```c title="arq.c"
/* arq.c: ten "move 10 steps" commands over a line that loses two frames */
#include <stdbool.h>
#include <stdio.h>

static int position, last_seq, data_sent, ack_sent;
static bool check_seq;

/* The 4th data frame and the 7th ACK disappear on the line. */
static bool data_lost(void) { return ++data_sent == 4; }
static bool ack_lost(void)  { return ++ack_sent == 7; }

/* device: returns true when its ACK arrives back at the host */
static bool device(int seq) {
    if (!check_seq || seq != last_seq) {
        position += 10;
        last_seq = seq;
    }
    return !ack_lost();         /* a duplicate gets an ACK too */
}

/* host: one command, up to `tries` attempts */
static bool send(int seq, int tries) {
    while (tries-- > 0)
        if (!data_lost() && device(seq)) return true;
        /* a real host waits here until its timeout expires */
    return false;
}

static void run(const char *name, int tries, bool seq_on) {
    int failed = 0;
    position = data_sent = ack_sent = 0;
    last_seq = -1;
    check_seq = seq_on;
    for (int i = 0; i < 10; i++)
        if (!send(i & 0xFF, tries)) failed++;
    printf("%-14s position %3d (want 100)  frames %2d  host saw %d failed\n",
           name, position, data_sent, failed);
}

int main(void) {
    run("no retry", 1, false);
    run("retry", 3, false);
    run("retry + seq", 3, true);
}
```

</details>

## 정리

- 길이만 있는 형식은 바이트를 잃으면 데이터를 길이로 읽습니다. 언제 돌아올지는 데이터에 달렸습니다.
- COBS는 데이터에서 0을 없애므로 다음 `00`에서 다시 시작합니다.
- 경계가 맞아도 내용은 틀릴 수 있어 CRC를 함께 씁니다.
- 재전송을 넣으면 중복 실행이 따라옵니다. 순서 번호로 거르고 답은 다시 보냅니다.
- 수신 코드는 비트 뒤집기뿐 아니라 **바이트를 빼는 고장**으로도 시험합니다.

## 참고 자료

- [Consistent Overhead Byte Stuffing](http://www.stuartcheshire.org/papers/COBSforToN.pdf) — S. Cheshire, M. Baker. 변환 규칙과 최악의 증가량
- [Catalogue of parametrised CRC algorithms](https://reveng.sourceforge.io/crc-catalogue/16.htm) — CRC-16의 종류별 매개변수와 확인값

## 관련 항목

- [1-04: UART 하드웨어](/blog/embedded/modern-recipes/part1-04-uart-hardware) — 비트가 깨지는 원인을 FE와 ORE로 가르는 법
- [4-07: UART 드라이버](/blog/embedded/modern-recipes/part4-07-uart-driver) — 바이트를 잃지 않게 받는 쪽
- [RTOS 3-11: stream buffer와 message buffer](/blog/embedded/rtos/practical-internals/part3-11-stream-message-buffer) — 받은 바이트를 task로 넘기면서 경계를 지키는 법
- 10-13: 보드 없이 펌웨어 시험하기 — 이런 수신 코드를 PC에서 시험하는 법
