---
title: "임베디드 로깅 시스템 설계 — 레벨·버퍼·SWO·Deferred"
slug: "embedded/modern-recipes/part10-11-logging-system"
date: 2026-04-19T09:10:00
description: "ISR에서 불러도 제어 루프가 밀리지 않고, 리셋된 뒤에도 마지막 줄이 남는 로거를 만듭니다. 호출한 자리에서는 문장 대신 16바이트만 RAM에 적고 PC에서 문장으로 되돌립니다. QEMU로 끝까지 돌리고, snprintf와 명령 수를 비교합니다."
series: "Modern Embedded Recipes"
seriesOrder: 121
tags: [recipes, debugging, logging]
topics: ["embedded"]
---

## 한 줄 요약

> **"급한 쪽은 번호와 숫자만 적고, 문장은 PC가 만듭니다."** 로그 한 줄이 RAM에 16바이트를 쓰는 일로 끝나면 ISR에서도 부를 수 있습니다. 보내는 일은 한가할 때 하고, 버퍼에 남은 것은 리셋 뒤에 보냅니다.

## 어떤 상황에서 쓰나

1 ms마다 제어 계산을 하는 모터 보드가 있습니다. 가끔 이상한 길이의 패킷을 받고 재부팅되는데, 무슨 일이 있었는지 알 길이 없습니다. 그래서 `printf`로 이런 줄을 넣었습니다.

```c
printf("bad length %lu at 0x%08lx\r\n", len, addr);
```

두 가지 문제가 생깁니다.

- **제어가 밀립니다.** 이 줄은 31글자입니다. UART가 115200 baud라면 한 글자에 86.8 µs이므로 다 나가는 데 2.7 ms가 걸립니다. 끝날 때까지 기다리는 `printf`를 제어 ISR이나 그만큼 급한 ISR에서 부르면, 그동안 제어 주기를 두 번 넘게 놓칩니다.
- **정작 필요한 줄이 없습니다.** 기다리지 않게 버퍼에 넣고 나중에 보내면, 이번에는 보내기 전에 리셋되어 마지막 몇 줄이 사라집니다.

둘을 함께 푸는 로거를 만듭니다. 파일은 `log.h`와 `log.c`, PC에서 쓰는 `logcat.py`까지 세 개입니다. UART를 기다리지 않게 만드는 방법 자체는 [4-07](/blog/embedded/modern-recipes/part4-07-uart-driver#2-interrupt--ring-buffer)에 있습니다. 여기서는 그 위에 얹을 로그를 다룹니다.

## 핵심 개념 — 한 줄을 네 단계로 나눕니다

`printf` 한 번에는 네 가지 일이 섞여 있습니다. 찍을지 정하고, 문장을 만들고, 어딘가에 두고, 내보냅니다. 급한 쪽에 꼭 남아야 하는 것은 "찍을지 정하기"와 "두기"뿐입니다.

![ISR과 main(), 태스크가 LOG()로 RAM의 링 버퍼 64칸에 16바이트씩 적는다. 한가할 때 log_flush()가 UART, SWO, RTT로 보내고, PC의 logcat.py가 ELF의 .logfmt에 있는 문장 원본을 찾아 글로 바꾼다](/images/blog/modern-recipes/diagrams/part10-11-record-path.svg)

| 단계 | 어디서 | 이 글의 코드 |
|---|---|---|
| 찍을지 정하기(레벨, 태그) | 부른 자리 | `LOG()` 매크로 |
| RAM에 두기 | 부른 자리 | `log_put()` |
| 내보내기 | 한가할 때 | `log_flush()` |
| 문장 만들기 | PC | `logcat.py` |

나중에 보내는 방식을 deferred logging이라고 부릅니다. 문장까지 PC로 미룰 수 있는 이유는, `"bad length %lu at 0x%08lx"`가 빌드할 때 이미 정해진 글자이기 때문입니다. 실행 중에 새로 생기는 것은 숫자 두 개뿐입니다. 그래서 장치는 **몇 번 문장인지와 숫자 두 개**만 보내고, 문장 원본은 PC에 있는 ELF 파일에서 찾습니다.

## 찍을지 정하기 — 레벨과 태그

레벨은 두 곳에서 거릅니다. `LOG_COMPILED`보다 자세한 호출은 컴파일러가 지웁니다. 남은 호출은 실행 중에 `log_level`과 `log_tags`를 보고 거릅니다. 태그는 어느 부분의 로그인지를 나타냅니다. 비트를 하나씩 나눠 가지므로, 네트워크 로그만 보고 싶을 때 `log_tags`를 `1u << TAG_NET`으로 바꾸면 됩니다.

```c title="log.h"
#pragma once
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

enum { LOG_ERR, LOG_WARN, LOG_INFO, LOG_DBG };
enum { TAG_SYS, TAG_CTRL, TAG_NET };          /* one bit each in log_tags */

#ifndef BUILD_ID
#define BUILD_ID 0xDEADC0DE                   /* pass -DBUILD_ID=0x... from your build */
#endif
#ifndef LOG_COMPILED
#define LOG_COMPILED LOG_INFO                 /* calls above this level leave no code */
#endif

struct log_rec {                              /* 16 bytes, little-endian */
    uint8_t  sync, meta;                      /* 0xA5, level << 4 | tag */
    uint16_t id;                              /* where the format string is in .logfmt */
    uint32_t time;
    uint32_t arg[2];
};

extern int      log_level;                    /* change both while running */
extern uint32_t log_tags;
void     log_init(void);
void     log_put(uint32_t meta, const char *fmt, uint32_t a, uint32_t b);
void     log_flush(void);                     /* one caller only: idle or main() */
uint32_t log_now(void);                       /* you write this one */
int      log_tx(const void *p, uint32_t n);   /* and this: n, or anything else if no room */

static inline uint32_t log_int(uint32_t x) { return x; }
static inline uint32_t log_flt(float x) { uint32_t u; memcpy(&u, &x, 4); return u; }
#define LOG_ARG(x) _Generic((x), float: log_flt, double: log_flt, default: log_int)(x)

#define LOG_0(m, f)       log_put(m, f, 0, 0)
#define LOG_1(m, f, a)    log_put(m, f, LOG_ARG(a), 0)
#define LOG_2(m, f, a, b) log_put(m, f, LOG_ARG(a), LOG_ARG(b))
#define LOG_PICK(_0, _1, _2, name, ...) name

#define LOG(lvl, tag, fmt, ...) do {                                              \
    if ((lvl) <= LOG_COMPILED && (lvl) <= log_level && (log_tags >> (tag) & 1)) { \
        static const char f_[] __attribute__((section(".logfmt"))) = fmt;         \
        if (0) printf(fmt, ##__VA_ARGS__);    /* the compiler checks the types */ \
        LOG_PICK(0, ##__VA_ARGS__, LOG_2, LOG_1, LOG_0)                           \
            ((lvl) << 4 | (tag), f_, ##__VA_ARGS__);                              \
    }                                                                             \
} while (0)
```

`LOG()` 안에서 눈여겨볼 줄은 셋입니다.

- `static const char f_[]`는 문장을 `.logfmt`라는 별도 섹션에 둡니다. 이 배열의 주소가 곧 문장의 번호입니다.
- `if (0) printf(...)`는 실행되지 않습니다. `%d`에 `float`를 넣는 식의 잘못을 컴파일러가 경고하게 하려고 둡니다(`-Wall`).
- `LOG_ARG()`는 `float`라면 비트를 그대로 옮깁니다. `double`은 `float`로 줄여서 옮깁니다. 그냥 `uint32_t`로 바꾸면 23.5가 23이 됩니다. `_Generic`은 C11 기능이라 C++ 파일에서는 이 헤더를 쓸 수 없습니다.

숫자는 두 개까지입니다. 하나 더 넣으면 `called object is not a function`이라는 오류가 납니다. 두 줄로 나눕니다.

## RAM에 두기 — 한 줄에 16바이트

RAM에는 64칸짜리 링 버퍼가 있습니다. `log_put()`이 `head` 쪽에 한 칸을 채우고, `log_flush()`가 `tail` 쪽에서 한 칸을 꺼내 보냅니다.
```c title="log.c"
#include "log.h"

#define LOG_N     64u                         /* records, power of two: 1 KB */
#define LOG_MAGIC (0x10C0FFEEu ^ (BUILD_ID))  /* another firmware's records do not count */

#define STR_(x) #x
#define STR(x)  STR_(x)

static struct {
    uint32_t magic, head, tail;               /* head and tail only count up */
    struct log_rec r[LOG_N];
} g __attribute__((section(".noinit")));      /* startup code does not clear it */

int      log_level = LOG_INFO;
uint32_t log_tags = ~0u;

static inline uint32_t lock(void)
{
    uint32_t primask;
    __asm volatile("mrs %0, primask\n cpsid i" : "=r"(primask) :: "memory");
    return primask;
}
static inline void unlock(uint32_t primask)
{
    __asm volatile("msr primask, %0" :: "r"(primask) : "memory");
}

void log_init(void)                           /* before the first LOG() */
{
    if (g.magic != LOG_MAGIC) {               /* power-on or new firmware */
        g.head = g.tail = 0;
        g.magic = LOG_MAGIC;
    }                                         /* else a reset: keep what was not sent */
    static const char boot[] __attribute__((section(".logfmt.boot"))) =
        "boot, build " STR(BUILD_ID) " = 0x%08X";   /* first in .logfmt: same id in every build */
    log_put(LOG_INFO << 4 | TAG_SYS, boot, BUILD_ID, 0);
}

void log_put(uint32_t meta, const char *fmt, uint32_t a, uint32_t b)
{
    uint32_t key = lock();
    struct log_rec *r = &g.r[g.head % LOG_N];
    r->sync = 0xA5;
    r->meta = (uint8_t)meta;
    r->id = (uint16_t)(uintptr_t)fmt;
    r->time = log_now();
    r->arg[0] = a;
    r->arg[1] = b;
    __asm volatile("" ::: "memory");          /* the record first, then head */
    g.head++;
    unlock(key);
}

void log_flush(void)
{
    static const char lost_fmt[] __attribute__((section(".logfmt"))) = "%u records lost";
    for (;;) {
        struct log_rec out;
        uint32_t key = lock();
        uint32_t used = g.head - g.tail, lost = used > LOG_N ? used - LOG_N : 0;
        if (used) out = g.r[(g.tail + lost) % LOG_N];
        unlock(key);
        if (used == 0) return;
        if (lost) {                           /* tell the reader before going on */
            out.meta = LOG_WARN << 4 | TAG_SYS;
            out.id = (uint16_t)(uintptr_t)lost_fmt;
            out.arg[0] = lost;
        }
        if (log_tx(&out, sizeof out) != (int)sizeof out) return;   /* try again later */
        g.tail += lost ? lost : 1;            /* ISRs never write tail */
    }
}
```

이 로거를 여러 곳에서 불러도 되는 까닭과, 리셋 뒤에 남는 까닭이 모두 이 파일에 있습니다.

- **함께 불러도 됩니다.** `log_put()`은 칸을 고르고 채우고 `head`를 올릴 때까지 인터럽트를 막습니다. ISR과 태스크 여럿이 불러도 같은 칸을 두 번 쓰지 않습니다. 이미 막혀 있던 곳에서 불러도 원래 상태로 되돌립니다. 코어가 둘인 칩에서는 다른 코어를 막지 못하므로 이 코드로는 부족합니다.
- **가득 차면 오래된 것을 덮습니다.** 사고 직전의 줄이 더 중요하기 때문입니다. `head`와 `tail`은 줄어들지 않고 늘기만 하므로, 둘의 차이가 64를 넘은 만큼이 잃은 개수입니다. `log_flush()`는 그 수를 로그 한 줄로 알립니다.
- **리셋되어도 남습니다.** `.noinit`는 시작 코드가 0으로 채우지 않는 섹션입니다. 링커 스크립트에 없다면 [10-12](/blog/embedded/modern-recipes/part10-12-postmortem-analysis#핵심-개념--리셋을-넘기는-자리)의 `.noinit` 한 줄을 `.bss` 뒤에 넣습니다. `log_init()`은 `magic`이 맞으면 `head`와 `tail`을 그대로 둡니다. 그래서 `log_tx()`에 아직 넘기지 않은 줄은 다음 부팅에서 이어서 나갑니다.

`magic`에는 `BUILD_ID`를 섞었습니다. 펌웨어를 바꾸면 문장의 번호도 바뀌므로, 예전 펌웨어가 남긴 줄을 새 문장으로 풀면 안 됩니다. ID가 다르면 버퍼를 비웁니다. 값은 [10-12](/blog/embedded/modern-recipes/part10-12-postmortem-analysis#제품에-넣을-기록)처럼 커밋 ID로 넣습니다.

## 내보내기 — UART, SWO, RTT

로거는 `log_tx()`가 **전부 받거나 하나도 받지 않는다**고 가정합니다. 반만 받으면 그 줄을 다시 보낼 때 앞부분이 겹칩니다. `log_flush()`는 받지 않았다는 답을 들으면 기다리지 않고 돌아갔다가 다음에 다시 보냅니다. 통로마다 이 함수를 하나씩 만듭니다.

### UART

4-07의 `uart_write()`는 자리가 모자라면 아무것도 넣지 않고 -1을 돌려주므로 그대로 이을 수 있습니다. `log_init()`은 `main()`에서 한 번 부릅니다. 클록과 UART를 초기화한 뒤, `LOG()`를 부르는 인터럽트를 켜기 전입니다. 그보다 먼저 남긴 줄은 버퍼를 비울 때 사라질 수 있습니다.

```c title="board.c"
int uart_write(const char *s, uint32_t n);    /* from 4-07: n, or -1 if there is no room */

int      log_tx(const void *p, uint32_t n) { return uart_write(p, n); }
uint32_t log_now(void) { return HAL_GetTick(); }

void app_loop(void)
{
    for (;;) {
        /* ... the real work ... */
        log_flush();
        __WFI();                              /* wakes at the next tick at the latest */
    }
}
```

`log_flush()`와 `__WFI()` 사이에 ISR이 줄을 남기면 그 줄은 다음 인터럽트에 깨어났을 때 나갑니다. 1 ms마다 tick이 도는 보드라면 늦어야 1 ms입니다. RTOS라면 가장 낮은 우선순위의 태스크 하나가 10 ms마다 `log_flush()`를 부릅니다. 둘 이상이 부르면 `tail`이 어긋납니다.

리셋을 넘기는 것은 `log.c`의 버퍼에 남은 줄뿐입니다. `uart_write()`가 받은 줄은 4-07의 `tx_buf`로 옮겨지고, 이 버퍼는 부팅할 때 지워집니다. `UART_TX_SIZE`가 256이면 선으로 나가지 않은 마지막 16줄, 22 ms 분량까지 사라질 수 있습니다. 로그 전용 UART라면 `UART_TX_SIZE`를 32로 줄입니다. 그러면 잃을 수 있는 것이 두 줄로 줄고, 나머지는 `.noinit`에서 기다립니다.

이 UART에는 로그만 보냅니다. PC에서는 바이트를 바꾸지 않고 받아야 합니다. Linux라면 이렇게 받고, 충분히 모였으면 Ctrl-C로 멈춥니다.

```bash
stty -F /dev/ttyUSB0 115200 raw -echo
cat /dev/ttyUSB0 > log.bin
```

### SWO

SWO는 디버그 커넥터의 핀 하나로 로그를 내보내는 기능입니다. 펌웨어가 ITM(Instrumentation Trace Macrocell)의 0번 포트에 값을 쓰면 하드웨어가 내보냅니다. UART를 이미 다른 데 쓰고 있고 프로브가 연결되어 있을 때 고릅니다.

```c
int log_tx(const void *p, uint32_t n)         /* n is a multiple of 4 */
{
    const uint32_t *w = p;
    if (!(ITM->TCR & 1) || !(ITM->TER & 1)) return -1;       /* nobody turned the ITM on */
    if (!(ITM->PORT[0].u32 & 1)) return -1;                  /* no room for the first word */
    for (uint32_t i = 0; i < n / 4; i++) {
        while (!(ITM->PORT[0].u32 & 1)) { }                  /* about 25 us a word at 2 MHz */
        ITM->PORT[0].u32 = w[i];
    }
    return (int)n;
}
```

포트를 읽어 0번 비트가 1이면 한 워드를 받을 자리가 있다는 뜻입니다. 첫 워드의 자리가 없으면 바로 돌아가고, 시작한 뒤에는 네 워드를 다 보낼 때까지 기다립니다. 기다리는 쪽은 `log_flush()`를 부른 한가한 코드이므로 제어 루프는 밀리지 않습니다. 프로브가 ITM을 켜지 않았다면 -1을 돌려주고, 줄은 버퍼에 남습니다.

켜는 명령은 [10-03](/blog/embedded/modern-recipes/part10-03-gdb-remote-debug#멈추지-않고-출력-보기)에 있습니다. 3344번 포트로 나오는 바이트를 `nc localhost 3344 > swo.bin`으로 받으면, 워드마다 앞에 ITM 머리 바이트가 하나씩 붙어 있습니다. `logcat.py`에 `--itm`을 주면 떼어 냅니다.

### RTT

RTT(Real-Time Transfer)는 SEGGER의 방식입니다. 펌웨어는 RAM의 버퍼에 쓰기만 하고 프로브가 그 버퍼를 읽어 갑니다. 핀이 더 필요하지 않습니다. 기본 모드에서는 자리가 모자라면 통째로 버리고 0을 돌려주므로 역시 그대로 이을 수 있습니다.

```c
int log_tx(const void *p, uint32_t n) { return (int)SEGGER_RTT_Write(0, p, n); }
```

모드가 다르면 일부만 쓰거나 기다립니다. 모드별 동작은 [Embedded Debugging 6장](/blog/tools/debugging/embedded/chapter06-trace#버퍼-모드--실제로-돌려-보기)에서 직접 돌려 봤습니다.

### 어느 것을 고를까

| 상황 | 고를 것 |
|---|---|
| 현장에 나간 장치 | UART. SWO와 RTT는 프로브가 있어야 읽힘 |
| 책상 위, 핀이 남음 | SWO 또는 UART |
| 책상 위, 남는 핀이 없음 | RTT |
| 보낼 곳이 없음 | 보내지 않고 버퍼에 둠. 문제가 생긴 뒤 디버거나 다음 부팅에서 읽음 |

## 문장 만들기 — ELF에서 되찾습니다

문장 원본을 플래시에 넣지 않고 ELF에만 남기는 일은 링커가 합니다. 링커 스크립트의 `SECTIONS` 안 마지막에 한 줄을 넣고, 그 아래에 크기 검사를 둡니다.

```text
  .logfmt 0 (INFO) : { BYTE(0) KEEP(*(.logfmt.boot)) KEEP(*(.logfmt)) }
}
ASSERT(SIZEOF(.logfmt) <= 0x10000, "too many format strings for a 16-bit id")
```

`INFO`는 보드에 올리지 않는 섹션이라는 뜻입니다. 주소를 0부터 매기므로 문장의 번호가 16비트에 들어갑니다. 부팅 문장은 `.logfmt.boot`에 두어 늘 맨 앞에 놓습니다. 번호가 빌드마다 같아야 다른 펌웨어의 ELF로도 이 줄을 읽고 ID를 비교할 수 있습니다. 이 줄은 레벨 설정과 상관없이 남깁니다.

<details>
<summary><code>logcat.py</code> — 받은 바이트를 문장으로 바꾸는 스크립트</summary>

```python title="logcat.py"
"""logcat.py [--itm] fw.elf log.bin: turn 16-byte log records back into text."""
import re
import struct
import sys

LEVEL, TAG = "EWID", ["sys", "ctrl", "net"]
SPEC = re.compile(r"%[-+ #0]*\d*(?:\.\d+)?l?(.)")

def section(elf, name):
    """(address, bytes) of one section of a 32-bit little-endian ELF."""
    d = open(elf, "rb").read()
    table, (count, names) = struct.unpack_from("<I", d, 32)[0], struct.unpack_from("<HH", d, 48)
    heads = [struct.unpack_from("<10I", d, table + 40 * i) for i in range(count)]
    for h in heads:
        start = heads[names][4] + h[0]
        if d[start:d.index(b"\0", start)] == name:
            return h[3], d[h[4]:h[4] + h[5]]
    sys.exit(f"logcat: no {name.decode()} section in {elf}")

def formats(elf):
    """{id: format}; stop if a format needs a pointer or more than 32 bits."""
    address, strings = section(elf, b".logfmt")
    table = {}
    for m in re.finditer(rb"[^\0]+", strings):
        text = m.group().decode()
        for kind in SPEC.findall(text):
            if kind not in "duxXcfeg%":
                sys.exit(f"logcat: cannot decode %{kind} in {text!r}")
        table[(address + m.start()) & 0xFFFF] = text
    return table

def render(text, args):
    values = iter(args)
    def one(m):
        if m[1] == "%":
            return "%"
        kind = "f" if m[1] in "feg" else "i" if m[1] == "d" else "I"
        return m[0] % struct.unpack("<" + kind, struct.pack("<I", next(values)))
    return SPEC.sub(one, text)

def unwrap(data):
    """Keep what the firmware wrote to ITM port 0; drop the other trace packets."""
    out, i = bytearray(), 0
    while i < len(data):
        head, i = data[i], i + 1
        size = (0, 1, 2, 4)[head & 3]
        if size:
            if head >> 2 == 0:
                out += data[i:i + size]
            i += size
        elif head != 0x80:                    # 0x80 ends a synchronization packet
            while head & 0x80 and i < len(data):
                head, i = data[i], i + 1
    return bytes(out)

args = [a for a in sys.argv[1:] if a != "--itm"]
table, data = formats(args[0]), open(args[1], "rb").read()
if len(args) != len(sys.argv) - 1:
    data = unwrap(data)
at = skipped = 0
known = False                                 # has a boot record named this ELF?
while at + 16 <= len(data):
    sync, meta, ident, time, a, b = struct.unpack_from("<BBHIII", data, at)
    whole = sync == 0xA5 and data[at + 16:at + 17] in (b"", b"\xA5")   # next one starts there
    if not whole or ident not in table or meta >> 4 > 3 or meta & 15 >= len(TAG):
        at, skipped = at + 1, skipped + 1
        continue
    if skipped:
        print(f"-- {skipped} bytes skipped --")
        skipped = 0
    text = render(table[ident], (a, b))
    if m := re.match(r"boot, build (\w+) = (\w+)$", text):
        if int(m[1], 16) != int(m[2], 16):
            sys.exit(f"logcat: the device runs {m[2]}, this ELF is {m[1]}")
        known = True
    print(f"{time:8} {LEVEL[meta >> 4]} {TAG[meta & 15]:4} {text}")
    at += 16
if skipped + len(data) - at:
    print(f"-- {skipped + len(data) - at} bytes left over --")
if not known:
    print("-- no boot record: check that this is the right ELF --")
```

</details>

틀린 답을 그럴듯하게 내놓지 않도록 세 가지를 확인합니다.

- 부팅할 때 찍는 줄에는 빌드 ID가 두 번 들어 있습니다. 하나는 ELF의 문장에 박힌 값이고, 하나는 장치가 보낸 값입니다. 다르면 멈춥니다.
- 바이트가 하나 빠지면 뒤가 모두 한 칸씩 밀립니다. 그래서 16바이트 뒤에서 다음 줄이 시작하는지 보고, 아니면 한 바이트씩 넘기며 다시 맞춥니다. 숫자의 비트가 뒤집힌 것은 찾지 못합니다.
- 풀 수 없는 형식(`%s`, `%lld`)이 있으면 시작하지 않습니다.

## QEMU에서 끝까지 돌려 봅니다

보드 없이 전체를 시험합니다. 첫 부팅에서 1 kHz 인터럽트가 100 ms마다 한 줄씩 남기고, `main()`은 버퍼보다 많은 100줄을 한꺼번에 남깁니다. 마지막 줄은 **보내기 전에** 리셋합니다.

```c title="demo.c"
#include "log.h"
#define REG(a) (*(volatile uint32_t *)(a))
static volatile uint32_t ms;

uint32_t log_now(void) { return ms; }
int log_tx(const void *p, uint32_t n)         /* QEMU's UART takes a byte at once */
{
    const uint8_t *b = p;
    for (uint32_t i = 0; i < n; i++) REG(0x40004000) = b[i];
    return (int)n;
}

void SysTick_Handler(void)                    /* the 1 kHz control loop */
{
    ms++;
    if (ms % 100 == 0) LOG(LOG_INFO, TAG_CTRL, "duty %d, temp %.1f C", -30, 23.5f);
    LOG(LOG_DBG, TAG_CTRL, "error %d", 7);    /* removed: above LOG_COMPILED */
}

static uint32_t boots __attribute__((section(".noinit")));

int main(void)
{
    REG(0x40004008) = 1;                      /* UART0: transmitter on */
    log_init();
    if (boots != 0xB007) {         /* first boot */
        boots = 0xB007;
        REG(0xE000E014) = 25000 - 1;          /* SysTick: 1 ms at 25 MHz */
        REG(0xE000E018) = 0;
        REG(0xE000E010) = 7;
        while (ms < 250) log_flush();
        for (int i = 0; i < 100; i++) LOG(LOG_INFO, TAG_NET, "packet %d", i);
        log_flush();
        LOG(LOG_ERR, TAG_NET, "bad length %u at 0x%08x", 1500u, 0x20001234u);
        REG(0xE000ED0C) = 0x05FA0004;         /* reset before anything is sent */
        for (;;) { }
    }
    log_flush();
    boots = 0;
    return 0;
}
```

<details>
<summary><code>boot.c</code>, <code>demo.ld</code> — 시작 코드와 메모리 배치</summary>

```c title="boot.c"
#include <stdint.h>
extern uint32_t _sidata, _sdata, _edata, _sbss, _ebss, _estack;
int main(void);
void SysTick_Handler(void);

__attribute__((noinline)) void quit(void)     /* semihosting SYS_EXIT_EXTENDED */
{
    static const uint32_t arg[2] = { 0x20026u, 0 };
    register int r0 __asm("r0") = 0x20;
    register const void *r1 __asm("r1") = arg;
    __asm volatile("bkpt 0xab" :: "r"(r0), "r"(r1) : "memory");
}
void Reset_Handler(void)
{
    uint32_t *s = &_sidata;
    for (uint32_t *d = &_sdata; d < &_edata; ) *d++ = *s++;
    for (uint32_t *d = &_sbss; d < &_ebss; ) *d++ = 0;
    main();
    quit();
    for (;;) { }
}
static void hang(void) { for (;;) { } }

__attribute__((section(".vectors"), used))
void (*const vectors[16])(void) = {
    [0] = (void (*)(void))&_estack, [1] = Reset_Handler,
    [2 ... 14] = hang, [15] = SysTick_Handler,
};
```

```text title="demo.ld"
MEMORY { FLASH (rx) : ORIGIN = 0, LENGTH = 256K
         RAM (rwx)  : ORIGIN = 0x20000000, LENGTH = 64K }
ENTRY(Reset_Handler)
_estack = ORIGIN(RAM) + LENGTH(RAM);
SECTIONS {
  .text   : { KEEP(*(.vectors)) *(.text*) *(.rodata*) . = ALIGN(4); } > FLASH
  .data   : { _sdata = .; *(.data*) . = ALIGN(4); _edata = .; } > RAM AT > FLASH
  _sidata = LOADADDR(.data);
  .bss (NOLOAD)    : { _sbss = .; *(.bss* COMMON) . = ALIGN(4); _ebss = .; } > RAM
  .noinit (NOLOAD) : { *(.noinit*) } > RAM
  .logfmt 0 (INFO) : { BYTE(0) KEEP(*(.logfmt.boot)) KEEP(*(.logfmt)) }
}
ASSERT(SIZEOF(.logfmt) <= 0x10000, "too many format strings for a 16-bit id")
```

</details>

```bash
arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -Os -g -Wall -Wextra -DBUILD_ID=0x1A2B3C4D \
  -nostartfiles --specs=nano.specs -T demo.ld boot.c log.c demo.c -o demo.elf
qemu-system-arm -M mps2-an386 -icount shift=auto -display none -monitor none \
  -serial file:log.bin -semihosting-config enable=on,target=native -kernel demo.elf
python3 logcat.py demo.elf log.bin
```

Arm GNU Toolchain 14.2와 QEMU 11.2.0에서 나온 출력입니다. 가운데의 `packet 37`부터 `packet 98`까지는 줄였습니다.

```text
       0 I sys  boot, build 0x1A2B3C4D = 0x1A2B3C4D
     100 I ctrl duty -30, temp 23.5 C
     200 I ctrl duty -30, temp 23.5 C
     250 W sys  36 records lost
     250 I net  packet 36
...
     250 I net  packet 99
     250 E net  bad length 1500 at 0x20001234
       0 I sys  boot, build 0x1A2B3C4D = 0x1A2B3C4D
```

첫 열은 ms, 둘째 열은 레벨의 첫 글자입니다. 네 가지를 확인합니다.

- `duty`는 음수로, `temp`는 소수점까지 돌아왔습니다.
- 64칸에 100줄을 넣어 36줄을 잃었고, 그 수가 로그에 나옵니다. 남은 것은 뒤쪽 64줄입니다.
- `bad length`는 리셋 전에 보내지 못한 줄입니다. 두 번째 부팅에서 가장 먼저 나왔습니다. 그다음에 시각이 0으로 돌아가므로 리셋된 자리도 보입니다.
- 다른 `BUILD_ID`로 빌드한 ELF를 주면 `logcat: the device runs 0x1A2B3C4D, this ELF is 0x55556666`을 찍고 멈춥니다.

플래시에 올라가는 바이너리는 684바이트이고 그 안에 `packet`이라는 글자는 없습니다. 이 시험의 UART는 바이트를 기다림 없이 받으므로 전송 속도는 시험하지 못합니다. 리셋 뒤에 RAM이 남는지도 QEMU로는 알 수 없습니다. 보드에서는 `NVIC_SystemReset()`을 불러 마지막 줄이 나오는지 직접 확인합니다. SWO 코드는 컴파일만 했고, `--itm`은 PC에서 만든 ITM 패킷으로 시험했습니다.

## 얼마나 싼가

같은 내용을 남기는 방법을 부른 쪽의 명령 수로 비교합니다. 같은 컴파일러의 `-Os`로 Cortex-M4용으로 빌드하고, CPU 에뮬레이터 Unicorn 2.1.4에서 셌습니다.

| 방법 | 실행한 명령 |
|---|---|
| 레벨에서 걸러진 `LOG()` | 5개 |
| **`LOG()` 한 줄** | **39개** |
| 같은 16바이트를 바이트 단위 버퍼에 넣기 | 127개 |
| `snprintf()`로 문장을 만들어 바이트 단위 버퍼에 넣기 | 1,516개 |
| `snprintf()`로 `temp %.1f C`를 만들어 넣기 | 3,201개 |

비용은 대부분 문장을 만드는 데 들어갑니다. 버퍼에 넣고 나중에 보내더라도 `snprintf()`를 ISR에서 부르면 명령 1,500개만큼 ISR이 길어집니다. 셋째 줄은 버퍼의 모양도 비용이라는 것을 보여 줍니다. 한 바이트씩 넣으면 바이트마다 `head`를 읽고 쓰지만, 칸 하나를 통째로 잡으면 그 일을 한 번만 합니다.

`LOG()`가 인터럽트를 막는 구간은 명령 19개입니다. 명령 수는 시간이 아닙니다. 플래시 대기와 버스에 따라 달라지므로 실제 시간은 보드에서 `DWT->CYCCNT`로 잽니다([Embedded Performance Engineering 1-03](/blog/embedded/performance-engineering/part1-03-measurement)).

<details>
<summary><code>cost.c</code>, <code>count.py</code> — 표를 만든 코드</summary>

```c title="cost.c"
/* cost.c: one function per way of leaving the same line in RAM */
#include "log.h"

uint32_t log_now(void) { return *(volatile uint32_t *)0xE0001004; }   /* DWT->CYCCNT */
int log_tx(const void *p, uint32_t n) { (void)p; return (int)n; }
void SysTick_Handler(void) { }

volatile uint32_t len = 1500, addr = 0x20001234;
volatile float temp = 23.5f;
char text[64];

void *_sbrk(int n) { static char heap[2048], *top = heap; char *p = top; top += n; return p; }

static uint8_t ring[1024];
static volatile uint32_t head;
static void push_bytes(const void *p, uint32_t n)            /* a ring of bytes */
{
    const uint8_t *b = p;
    for (uint32_t i = 0; i < n; i++) ring[head++ % sizeof ring] = b[i];
}

void case_filtered(void)  { LOG(LOG_WARN, TAG_NET, "bad length %lu at 0x%08lx", len, addr); }
void case_record(void)    { LOG(LOG_ERR,  TAG_NET, "bad length %lu at 0x%08lx", len, addr); }
void case_record_bytes(void)
{
    struct log_rec r = { 0xA5, 2, 1, log_now(), { len, addr } };
    push_bytes(&r, sizeof r);
}
void case_text(void)
{
    int n = snprintf(text, sizeof text, "bad length %lu at 0x%08lx\r\n", len, addr);
    push_bytes(text, (uint32_t)n);
}
void case_text_float(void)
{
    int n = snprintf(text, sizeof text, "temp %.1f C\r\n", (double)temp);
    push_bytes(text, (uint32_t)n);
}

int main(void)
{
    log_level = LOG_ERR;                      /* so that the WARN call is filtered */
    log_init();
    case_filtered(); case_record(); case_record_bytes(); case_text(); case_text_float();
    return 0;
}
```

```python title="count.py"
"""count.py: run cost.elf in Unicorn and count the instructions of each case."""
import subprocess
from unicorn import Uc, UC_ARCH_ARM, UC_HOOK_CODE, UC_MODE_MCLASS, UC_MODE_THUMB
from unicorn.arm_const import (UC_ARM_REG_LR, UC_ARM_REG_MSP, UC_ARM_REG_PRIMASK,
                               UC_CPU_ARM_CORTEX_M4)

subprocess.run("arm-none-eabi-objcopy -O binary cost.elf cost.bin", shell=True, check=True)
sym = {}
for line in subprocess.check_output(["arm-none-eabi-nm", "cost.elf"], text=True).splitlines():
    if len(line.split()) == 3:
        sym[line.split()[2]] = int(line.split()[0], 16)

END = 0x00F00000                              # a return address we never execute
uc = Uc(UC_ARCH_ARM, UC_MODE_THUMB | UC_MODE_MCLASS)
uc.ctl_set_cpu_model(UC_CPU_ARM_CORTEX_M4)
for base, size in ((0, 0x1000000), (0x20000000, 0x20000), (0xE0001000, 0x1000)):
    uc.mem_map(base, size)
uc.mem_write(0, open("cost.bin", "rb").read())
count = {"all": 0, "masked": 0}

def step(uc, address, size, _):
    count["all"] += 1
    count["masked"] += uc.reg_read(UC_ARM_REG_PRIMASK) & 1

def call(name):
    count.update(all=0, masked=0)
    uc.reg_write(UC_ARM_REG_LR, END | 1)
    uc.emu_start(sym[name] | 1, END)

def boot():
    """Reset_Handler up to main(): .data, .bss and one pass over every case."""
    uc.reg_write(UC_ARM_REG_MSP, sym["_estack"])
    uc.emu_start(sym["Reset_Handler"] | 1, sym["quit"] & ~1)

uc.hook_add(UC_HOOK_CODE, step)
boot()
for name in ("filtered", "record", "record_bytes", "text", "text_float"):
    call("case_" + name)
    print(f"{name:13} {count['all']:5} instructions, {count['masked']:2} with interrupts masked")
```

```bash
arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -Os -g -Wall -Wextra -nostartfiles --specs=nano.specs \
  -T demo.ld boot.c log.c cost.c -u _printf_float -lc -lnosys -o cost.elf
python3 -m venv venv
venv/bin/pip install unicorn==2.1.4
venv/bin/python count.py
```

링커가 `_close is not implemented` 같은 경고를 몇 줄 찍습니다. 쓰지 않는 함수라 결과에는 영향이 없습니다.

</details>

## 버퍼와 양 정하기

버퍼는 몰려온 줄을 잠깐 받아 둘 뿐이고, 계속 들어오는 양은 통로의 속도를 넘을 수 없습니다. 둘을 따로 계산합니다. 115200 baud에서 16바이트는 1.39 ms입니다.

| 물음 | 계산 | 결과 |
|---|---|---|
| 계속 남겨도 되는 양 | 1초 ÷ 1.39 ms | 초당 720줄 |
| 1 ms마다 한 줄 | 1,000 - 720 | 초당 280줄을 잃음 |
| 가득 찬 64칸을 비우는 시간 | 64 × 1.39 ms | 89 ms |

1 kHz 루프에서 매번 한 줄을 남기면 버퍼를 아무리 키워도 결국 잃습니다. 이때는 버퍼가 아니라 양을 고칩니다. 열 번에 한 번만 남기거나, 값이 바뀔 때만 남기거나, baud를 올립니다. 반대로 평소에는 조용하다가 한 번에 몰린다면 몰리는 줄 수보다 버퍼를 크게 잡습니다. `LOG_N`을 256으로 올리면 RAM 4 KB를 씁니다.

평소에 무엇을 켜 둘지는 이렇게 정합니다.

| 레벨 | 남길 것 | 제품에서 |
|---|---|---|
| `LOG_ERR` | 기능을 못 했음 | 항상 켬 |
| `LOG_WARN` | 스스로 복구했지만 자꾸 나면 문제 | 항상 켬 |
| `LOG_INFO` | 상태가 바뀜(부팅, 연결, 모드) | 켬. 초당 몇 줄까지 |
| `LOG_DBG` | 매번 달라지는 값 | 컴파일에서 뺌 |

## 자주 보는 함정

### 결과가 이상할 때

`logcat.py`가 끝에 찍는 말과 나오는 줄로 원인을 좁힙니다.
| 증상 | 원인 | 할 일 |
|---|---|---|
| `bytes skipped`가 계속 나옴 | 같은 UART에 `printf`가 섞임, baud가 다름, 받는 쪽이 줄바꿈을 바꿈 | UART를 로그 전용으로 두고, 받을 때 `raw`를 줌 |
| `bytes skipped`가 처음에 한 번 나옴 | 줄 가운데부터 받기 시작함 | 정상 |
| `no boot record` | 부팅한 뒤에 받기 시작했거나 ELF가 다름 | 보드를 리셋하고 다시 받음 |
| `records lost`가 자주 나옴 | 양이 통로보다 많음 | 앞 절의 계산 |
| 한 줄도 없음 | `log_init()`이나 `log_flush()`를 부르지 않음, `log_tx()`가 계속 거절함 | 디버거로 `g.head`와 `g.tail`을 봄. `head`만 늘면 보내는 쪽 문제 |
| 플래시가 줄지 않음 | 링커 스크립트에 `.logfmt` 줄이 없음 | `arm-none-eabi-size -A`에서 `.logfmt`의 주소가 0인지 봄 |

### `%s`는 되지 않습니다

글자의 주소만 넘어가고, PC에는 그 주소의 내용이 없습니다. 상태 이름처럼 정해진 글자라면 번호를 `%d`로 남깁니다. 실행 중에 만들어진 글자가 필요하면 그 줄만 `printf`로 찍되, 급하지 않은 곳에서 다른 통로로 보냅니다.

### 임계 구역 안의 로그

인터럽트를 막은 채 `printf`를 부르면, 인터럽트나 DMA로 보내는 UART는 버퍼를 비우지 못합니다. 자리가 날 때까지 기다리는 드라이버라면 그대로 멈춥니다. `LOG()`는 RAM에만 쓰므로 그 안에서 불러도 됩니다. `log_flush()`는 밖에서 부릅니다.

### 전원이 꺼지면 사라집니다

`.noinit`는 리셋만 넘깁니다. 전원까지 넘기려면 이 버퍼를 STM32F405/407의 backup SRAM에 둡니다. 1 KB 남짓이라 4 KB 안에 들어갑니다. 쓰기 전에 켜는 순서는 [10-12](/blog/embedded/modern-recipes/part10-12-postmortem-analysis#전원이-꺼져도-남기려면)에 있습니다. 데이터 캐시를 켠 Cortex-M7에서는 캐시에만 있던 줄이 리셋으로 사라지므로 이 영역을 캐시하지 않게 설정합니다.

### 로그에 비밀이 섞입니다

문장은 ELF에만 있어도 숫자는 선으로 그대로 나갑니다. 키나 인증 값은 남기지 않습니다.

## 정리

- 급한 쪽에서는 레벨을 보고 16바이트를 RAM에 적는 일만 합니다. 이 글의 코드로 명령 39개였고, `snprintf()`로는 1,516개였습니다.
- 문장은 ELF의 `.logfmt`에 두고 PC에서 되찾습니다. 플래시도 줄어듭니다. 그 대신 **그 펌웨어의 ELF를 반드시 보관해야** 합니다.
- 버퍼를 `.noinit`에 두면 아직 통로에 넘기지 않은 줄이 리셋 뒤에 나옵니다.
- 버퍼는 몰린 양을, 통로의 속도는 계속 들어오는 양을 정합니다. 잃었다면 잃은 수를 로그에 남깁니다.

다음 편은 [10-12: 포스트모템 분석](/blog/embedded/modern-recipes/part10-12-postmortem-analysis)입니다. 로그가 "무슨 일이 있었나"라면, 그 글은 HardFault 때 "어디서 죽었나"를 남기고 읽습니다.

## 참고 자료

- [Armv7-M Architecture Reference Manual](https://developer.arm.com/documentation/ddi0403/latest/) DDI 0403E.b — C1.7.3(ITM 포트의 `FIFOREADY`), D4(ITM 패킷의 모양)
- [GNU ld 문서의 Output Section Type](https://sourceware.org/binutils/docs/ld/Output-Section-Type.html) — `INFO`의 뜻
- SEGGER RTT V6.40의 `SEGGER_RTT.c` — `SEGGER_RTT_MODE_NO_BLOCK_SKIP`에서 돌려주는 값

## 관련 항목

- [4-07: UART 드라이버](/blog/embedded/modern-recipes/part4-07-uart-driver) — `log_tx()` 아래에서 바이트를 내보내는 쪽
- [10-09: 타이밍/race 진단](/blog/embedded/modern-recipes/part10-09-timing-race-diag) — 틀린 순간에 멈추는 기록과, `printf`가 버그를 숨기는 이유
- [10-12: 포스트모템 분석](/blog/embedded/modern-recipes/part10-12-postmortem-analysis) — HardFault의 레지스터를 남길 때
- [RTOS Internals 2-11: RTOS Tracing과 Observability](/blog/embedded/rtos/practical-internals/part2-11-tracing-observability) — 태스크가 바뀐 순서까지 볼 때
