---
title: "현장 크래시 수백 건 — 무엇부터 고칠지 장치 수로 줄 세우기"
slug: "tools/debugging/postmortem/chapter07-crash-triage-fleet"
date: 2026-12-31T21:10:00
description: "장치 천 대가 현장에 있고 일부가 재부팅됩니다. Cortex-M이 남긴 40바이트 기록을 빌드 ID로 ELF와 짝짓고, 함수 이름으로 묶고, 보고 수가 아니라 장치 수로 세어 먼저 고칠 크래시를 정합니다."
series: "Postmortem Debugging"
seriesOrder: 7
tags: [crash-report, triage, build-id, cortex-m, postmortem]
topics: ["tools", "tools/debugging"]
draft: true
---

장치 천 대가 현장에 나가 있고 그중 일부가 재부팅됩니다. 다행히 장치가 크래시 기록을 보내도록 만들어 두어서, 서버에 보고가 300건 넘게 쌓였습니다. **어느 크래시부터 고쳐야 할까요?**

지금까지의 장은 덤프 하나를 깊이 읽었습니다. 이 장은 반대로 작은 기록 여러 개를 한 줄씩의 목록으로 줄입니다. 기록 하나에서 원인 줄까지 가는 방법은 [Modern Embedded Recipes 10-12](/blog/embedded/modern-recipes/part10-12-postmortem-analysis)에 있으니, 여기서는 그런 기록이 수백 개일 때를 다룹니다.

:::tldr
기록마다 빌드 ID를 넣고, 그 빌드의 ELF로 PC를 함수 이름으로 바꾼 다음 **함수와 fault 종류**로 묶습니다. PC로 묶으면 같은 버그가 빌드마다 갈라집니다. 순서는 보고 수가 아니라 **장치 수**로 정합니다. 재부팅을 되풀이하는 장치 몇 대가 보고의 절반을 넘길 수 있기 때문입니다. 마지막으로 피해의 크기와 새 버전에서만 나는지를 보고 순서를 고칩니다.
:::

기록은 QEMU 11.2.0의 `mps2-an386`(Cortex-M4)에서 펌웨어를 실제로 죽여 얻었습니다. **장치 천 대와 보고 수백 건은 그 기록을 복제해 만든 가상의 것입니다.** 실제 제품의 통계가 아니며, 실제 보드와 통신은 시험하지 않았습니다.

## 장치에는 40바이트만 남깁니다

죽는 순간에 남길 것은 나중에 세고 묶는 데 필요한 값뿐입니다.

```c title="crash.h"
/* crash.h: 40 bytes, no memory contents */
#pragma once
#include <stdint.h>

#define CRASH_MAGIC 0xC0FFEE02u          /* change it when the layout changes */

typedef struct {
    uint32_t magic;                      /* written last */
    uint32_t build[2];                   /* first 8 bytes of the GNU build ID */
    uint32_t uptime_ms;
    uint32_t pc, lr, psr;
    uint32_t cfsr, bfar;
    uint32_t crc;                        /* CRC-32 of build .. bfar */
} crash_t;
```

| 항목 | 나중에 답할 질문 |
| --- | --- |
| `build` | 어느 ELF로 주소를 풀까 |
| `uptime_ms` | 부팅하다 죽었나, 한참 돌다 죽었나 |
| `pc`, `lr` | 어디서 죽었고, 누가 불렀나 |
| `cfsr`, `bfar` | 어떤 종류의 fault이고(CFSR, Configurable Fault Status Register), 어느 주소였나 |
| `magic`, `crc` | 기록이 끝까지 써졌고 그대로인가 |

HardFault 핸들러가 이 구조체를 시작 코드가 지우지 않는 `.noinit`에 채우고 리셋합니다. 다음 부팅에서 `magic`과 CRC가 맞으면 보냅니다. 리셋 원인은 구조체에 없습니다. 죽는 순간에는 모르고, 다시 켜진 뒤 칩의 리셋 플래그에서 읽는 값이기 때문입니다. 그래서 보낼 때 옆에 붙입니다. 이 플래그는 `mps2-an386`에서 만들지 않았으므로 뒤의 보고에서는 가상의 값입니다.

빌드 ID는 링커가 넣는 값을 펌웨어가 스스로 읽습니다. 링크할 때 `-Wl,--build-id=sha1`을 주고, 링커 스크립트에 자리를 만듭니다.

```text
.note.gnu.build-id : { __build_id_note = .; KEEP(*(.note.gnu.build-id)) } > FLASH
```

앞의 16바이트는 노트의 머리와 `GNU`라는 이름이고 그다음이 ID입니다. 기록에는 앞의 8바이트만 넣습니다. 버전 번호와 달리 커밋하지 않은 수정이 섞여도 내용이 바뀌면 ID도 바뀝니다.

버전 1.0과 1.1을 빌드해 네 가지 방법으로 죽였습니다. 1.1에는 평균을 구하는 `average()`가 새로 들어갔고, 개수가 0이면 0으로 나눕니다. 한 줄이 기록 하나입니다.

```text
10 payload a1b18987c408850100000005000002f0000003bb61000000000082006000000007f70ca5
10 config a1b18987c408850100000005000002e200000303010000000000820060000000af6a67f0
10 log a1b18987c408850100000005000002e600000319010000000000820060000000f313081b
11 payload d617179b7bfb41c90000000500000312000003df610000000000820060000000112354b7
11 config d617179b7bfb41c90000000500000304000003250100000000008200600000005e8d0722
11 log d617179b7bfb41c900000005000003080000033d010000000000820060000000188f9b18
11 average d617179b7bfb41c900000005000002ec000000000100020002000000000000005ccd5dc9
```

## 한 번만 보내기는 어렵습니다

장치는 서버의 답을 받은 다음에 `magic`을 지웁니다. 먼저 지우면 전송이 실패했을 때 기록을 잃기 때문입니다. 대신 답이 도중에 사라지면 같은 기록이 두 번 갑니다. 그래서 장치에서는 "적어도 한 번" 보내고, **서버에서 똑같은 기록을 하나로 합칩니다.** 장치 이름과 기록 40바이트가 모두 같으면 같은 크래시로 봅니다. 가동 시간이 밀리초까지 들어 있어 다른 크래시가 우연히 같기는 어렵습니다.

네트워크를 켜기 전에 죽는 장치는 보내지도 못합니다. 연속으로 실패한 횟수를 세어, 몇 번을 넘으면 다른 기능을 켜지 않고 기록부터 보내게 합니다.

## PC로 묶고 보고 수로 세면

가상의 장치 천 대를 만듭니다. 620대는 1.0, 380대는 1.1을 씁니다. `fleet.py`가 앞의 기록에 가동 시간을 바꿔 넣고 CRC를 다시 계산해 339건을 만듭니다. 재전송 15건, 깨진 기록, 보관하지 않은 빌드, 기록 없는 워치독 리셋도 섞습니다.

가장 쉬운 방법은 PC가 같은 것끼리 묶고 많은 순서로 놓는 것입니다.

```text
$ python3 collect.py --by-pc
339 reports, 324 after removing repeats
devices reports   1.0   1.1  signature
      3     191     3     -  pc=000002e2
     23      34    23     -  pc=000002f0
     12      24    12     -  pc=000002e6
     14      22     -    14  pc=00000312
     12      19     -    12  pc=000002ec
     16      16     -     -  (no record) reset=IWDG
      7      15     -     7  pc=00000308
      2       2     -     -  (unknown build 123456789abcdef0)
      1       1     -     -  (damaged record)
installed         620   380
```

맨 위는 191건입니다. 그런데 장치는 **3대**입니다. 부팅하다 죽고 다시 부팅하기를 되풀이하면서 보고를 쏟아 냈습니다. 이 목록만 보면 997대와 상관없는 버그를 가장 먼저 고치게 됩니다.

둘째 줄의 `0x2f0`과 넷째 줄의 `0x312`도 문제입니다. 두 PC는 같은 버그입니다. 1.1에서 앞쪽에 함수가 하나 늘어 뒤의 주소가 모두 밀렸을 뿐입니다. 빌드가 열 개라면 한 버그가 열 줄로 갈라집니다.

## 짝이 맞는 ELF로 이름을 붙입니다

PC를 함수 이름으로 바꾸면 빌드가 달라도 같은 이름이 됩니다. 단, 반드시 그 기록을 만든 빌드의 ELF로 풀어야 합니다. 1.0의 기록에 있던 `0x2f0`을 두 ELF에 물어보면 이렇습니다.

```text
$ arm-none-eabi-addr2line -s -f -e archive/fw-10.elf 0x2f0
read_payload
fw.c:70
$ arm-none-eabi-addr2line -s -f -e archive/fw-11.elf 0x2f0
average
fw.c:61
```

틀린 ELF도 오류를 내지 않습니다. 그럴듯한 다른 함수를 알려 줍니다. 그래서 `collect.py`는 ELF의 빌드 ID를 먼저 읽어 표를 만들고, 표에 없는 ID는 추측하지 않고 `unknown build`로 따로 셉니다. 내보낸 빌드의 ELF는 모두 보관해야 합니다. 많아지면 [Ch 4](/blog/tools/debugging/postmortem/chapter04-debuginfod-minidump-automation)의 방법으로 관리합니다.

묶는 열쇠, 곧 서명(signature)은 다음과 같이 만듭니다.

- **함수 이름과 CFSR**을 씁니다. 줄 번호는 넣지 않습니다. 위쪽에 주석 한 줄만 늘어도 바뀝니다.
- PC가 `copy_words()`처럼 **여러 곳에서 부르는 함수**에 있으면 LR로 부른 쪽을 붙입니다. 붙이지 않으면 설정을 읽다 난 크래시와 로그를 쓰다 난 크래시가 하나로 합쳐집니다.
- LR은 그런 함수에만 씁니다. 1.1의 `average` 기록을 보면 LR 자리가 `00000000`입니다. 컴파일러가 LR을 계산에 쓴 것입니다. 죽은 함수가 이미 다른 함수를 불렀을 때도 LR은 부른 쪽을 가리키지 않습니다.

이 서명에도 한계가 있습니다. 한 함수 안에 같은 종류의 버그가 둘 있으면 합쳐지고, 함수 이름을 바꾸거나 컴파일러가 인라인하면 갈라집니다. 목록을 만들 때는 이 정도로 충분하고, 고치기 전에 묶음에서 두세 건을 꺼내 줄 번호와 `bfar`가 비슷한지 봅니다.

## 장치 수로 다시 셉니다

같은 `reports.txt`를 이번에는 서명으로 묶고, 보고 수 대신 서로 다른 장치의 수로 줄을 세웁니다.

```text
$ python3 collect.py
339 reports, 324 after removing repeats
devices reports   1.0   1.1  signature
     37      56    23    14  read_payload cfsr=00008200
     19      39    12     7  copy_words <- flush_log cfsr=00008200
     16      16     -     -  (no record) reset=IWDG
     12      19     -    12  average cfsr=02000000
      3     191     3     -  copy_words <- load_config cfsr=00008200
      2       2     -     -  (unknown build 123456789abcdef0)
      1       1     -     -  (damaged record)
installed         620   380
```

순서를 정하는 것은 첫 칸의 장치 수입니다. 갈라졌던 두 PC는 `read_payload` 한 줄, 37대가 되어 맨 위로 올라왔습니다. 191건을 보낸 3대는 다섯째 줄로 내려갔습니다. 똑같은 기록을 두 번 받아도 장치 수는 변하지 않으므로, 중복을 다 거르지 못해도 순서는 흔들리지 않습니다.

`1.0`과 `1.1` 칸은 마지막 줄의 설치 대수와 함께 읽습니다. `read_payload`는 620대 중 23대와 380대 중 14대로 둘 다 3.7%입니다. 버전과 상관없이 나는 버그입니다. `average`는 1.0에 없고 1.1에서 3.2%입니다.

## 순서를 마지막으로 고칩니다

장치 수는 출발점입니다. 여기에 두 가지를 더 물어봅니다. **사용자가 얼마나 크게 잃는가**, 그리고 **앞으로 늘어나는가**입니다.

| 묶음 | 장치 | 더 볼 것 | 할 일 |
| --- | --- | --- | --- |
| `average` | 12 | 1.1에서만 난다. 나머지 620대도 올리면 비율이 같을 때 약 32대로 는다(계산값) | **1.1 배포를 멈추고** 고친다 |
| `copy_words <- load_config` | 3 | 가동 시간이 30초를 못 넘는다. 이 장치들은 쓸 수 없다 | 3대를 먼저 살린다. 설정을 기본값으로 되돌리는 길이 있는지 본다 |
| `read_payload` | 37 | 가장 많고 두 버전에 다 있다 | 다음 수정판의 첫 번째 |
| `copy_words <- flush_log` | 19 | 로그를 잃는다 | 그다음 |
| 기록 없는 워치독 리셋 | 16 | PC가 없어 원인이 하나인지도 모른다 | 고치기 전에 기록부터 늘린다 |

코드를 고칠 순서로는 `read_payload`가 처음입니다. 하지만 오늘 할 일의 처음은 배포를 멈추는 것입니다. 피해가 늘어나는 것을 막는 일은 고치는 일보다 빠르기 때문입니다. 고친 버전을 내보낸 다음에는 같은 표에서 그 버전의 칸이 0인지 봅니다. 설치한 지 며칠 안 됐다면 0이 당연할 수 있으니, 설치 대수와 가동 시간이 이전만큼 쌓인 뒤에 판단합니다.

## 오지 않은 보고

목록은 도착한 보고만 셉니다. 가장 심하게 망가진 장치가 목록에 없을 수 있습니다.

| 보고가 없는 이유 | 알아채는 방법 |
| --- | --- |
| 워치독이 리셋해 핸들러가 돌지 않았다 | 기록이 없어도 리셋 플래그를 보낸다. 앞의 `(no record)` 줄이다 |
| 전원이 꺼져 `.noinit`가 사라졌다 | 전원 리셋 플래그의 횟수를 본다. 사용자가 끈 것과는 구별되지 않는다 |
| 네트워크를 켜기 전에 계속 죽는다 | 마지막 연락 시각이 오래된 장치를 찾는다 |
| 한 자리뿐인 기록을 다음 크래시가 덮었다 | 기록할 때 이미 유효한 기록이 있었는지 세어 함께 보낸다 |
| 스택이 깨져 핸들러가 다시 죽었다 | 전용 스택에서 핸들러를 돌린다. 이 장의 예제에는 없다 |

그래서 크래시와 별도로, 장치가 정기적으로 **부팅 횟수와 펌웨어 버전**을 보내게 합니다. 부팅은 30번 늘었는데 크래시 기록은 2건이라면, 볼 것은 목록의 맨 위가 아니라 사라진 28번입니다. 이 값이 있으면 `(no record)` 줄의 버전 칸도 채울 수 있습니다.

실제 Cortex-M4에서는 쓰기로 난 버스 fault가 늦게 보고되어 PC가 이미 지나간 뒤일 수 있습니다. QEMU의 `flush_log` 기록은 정확한 주소를 담았지만, 보드에서는 CFSR이 `IMPRECISERR`이고 PC가 다른 함수일 수 있습니다. 이런 기록은 함수 이름을 믿지 않고 [10-04](/blog/embedded/modern-recipes/part10-04-hardfault-analysis)의 방법으로 따로 봅니다.

## 메모리 내용은 보내지 않습니다

스택이나 버퍼를 함께 보내면 원인을 찾기는 쉬워집니다. 그 안에는 Wi-Fi 비밀번호, 토큰, 사용자가 입력한 값도 있을 수 있습니다. 이 기록에 `r0`~`r3`도 넣지 않은 이유입니다. 레지스터에는 주소뿐 아니라 처리하던 데이터도 들어갑니다.

장치 번호도 고객 명단과 이으면 사람을 가리킵니다. 장치 수를 세는 데는 진짜 일련번호가 필요 없으므로 따로 만든 번호를 쓰고, 둘을 잇는 표는 다른 곳에 둡니다. 전송은 암호화하고 보관 기간을 정해 지웁니다. 메모리가 꼭 필요하면 동의를 받은 장치 몇 대에서만 켭니다. 어떤 고지와 동의가 필요한지는 제품을 파는 지역의 규정으로 확인합니다.

## 전체 파일

`startup.c`와 `sh.c`는 [10-03의 실험 파일](/blog/embedded/modern-recipes/part10-03-gdb-remote-debug#실험에-쓸-파일)에서 조금 고칩니다. `startup.c`에는 `SysTick_Handler`를 weak로 선언하고 벡터 15번에 넣습니다. 원본의 `[4 ... 21]`은 `[4 ... 14]`와 `[16 ... 21]`로 나눕니다. `sh.c`의 끝에는 다음 함수를 더합니다.

```c
int sh_arg(char *buf, uint32_t size)
{
    uint32_t a[2] = { (uint32_t)buf, size };
    return sh(0x15, a);                               /* SYS_GET_CMDLINE */
}
```

<details>
<summary><code>fw.c</code>, <code>fw.ld</code>, <code>run.sh</code> — 기록을 만드는 펌웨어</summary>

```c title="fw.c"
/* fw.c: four ways to crash, chosen on the QEMU command line */
#include "crash.h"

void pr(const char *f, ...);
int  sh_arg(char *buf, uint32_t size);

__attribute__((section(".noinit"))) static crash_t g_crash;
extern const uint8_t __build_id_note[];  /* linker script: note header, "GNU", then the ID */
static volatile uint32_t ms;

void SysTick_Handler(void) { ms++; }

static uint32_t crc32(const void *data, uint32_t n)
{
    const uint8_t *p = data;
    uint32_t c = 0xFFFFFFFFu;
    while (n--) {
        c ^= *p++;
        for (int k = 0; k < 8; k++) c = (c >> 1) ^ (0xEDB88320u & (0u - (c & 1u)));
    }
    return ~c;
}
static uint32_t crash_crc(void)
{
    return crc32(g_crash.build, (uint32_t)((uint8_t *)&g_crash.crc - (uint8_t *)g_crash.build));
}

__attribute__((naked)) void HardFault_Handler(void)
{
    __asm volatile("tst lr, #4\n ite eq\n mrseq r0, msp\n mrsne r0, psp\n b crash_save\n");
}
__attribute__((used)) void crash_save(const uint32_t *frame)
{
    g_crash.magic = 0;
    __asm volatile("" ::: "memory");
    const uint32_t *id = (const uint32_t *)(__build_id_note + 16);
    g_crash.build[0] = id[0];
    g_crash.build[1] = id[1];
    g_crash.uptime_ms = ms;
    g_crash.lr = frame[5];
    g_crash.pc = frame[6];
    g_crash.psr = frame[7];
    g_crash.cfsr = *(volatile uint32_t *)0xE000ED28;
    g_crash.bfar = *(volatile uint32_t *)0xE000ED38;
    g_crash.crc = crash_crc();
    __asm volatile("dsb" ::: "memory");
    g_crash.magic = CRASH_MAGIC;
    __asm volatile("dsb" ::: "memory");
    *(volatile uint32_t *)0xE000ED0C = 0x05FA0004;      /* request a system reset */
    for (;;) { }
}

#define NOINLINE __attribute__((noinline))

#if VERSION >= 11                        /* new in 1.1: moves everything after it */
NOINLINE uint32_t average(const uint32_t *v, uint32_t n)
{
    uint32_t sum = 0;
    for (uint32_t i = 0; i < n; i++) sum += v[i];
    return sum / n;                      /* bug: n can be 0 */
}
#endif

NOINLINE uint32_t copy_words(volatile uint32_t *d, const volatile uint32_t *s, uint32_t n)
{
    uint32_t i;
    for (i = 0; i < n; i++) d[i] = s[i];
    return i;
}
NOINLINE uint32_t read_payload(const uint32_t *p) { return *(const volatile uint32_t *)p; }

static uint32_t ram[8];
NOINLINE uint32_t load_config(uint32_t from) { return copy_words(ram, (uint32_t *)from, 8) + ram[0]; }
NOINLINE uint32_t flush_log(uint32_t to)     { return copy_words((uint32_t *)to, ram, 8) + ram[1]; }

int main(void)
{
    if (g_crash.magic == CRASH_MAGIC && g_crash.crc == crash_crc()) {
        const uint32_t *w = (const uint32_t *)&g_crash;
        for (uint32_t i = 1; i < sizeof g_crash / 4; i++) pr("%08x", w[i]);
        pr("\n");
        g_crash.magic = 0;               /* a product clears it after the server's answer */
        return 0;
    }
    *(volatile uint32_t *)0xE000ED14 |= 1u << 4;        /* CCR.DIV_0_TRP */
    *(volatile uint32_t *)0xE000E014 = 25000u - 1u;     /* SysTick: 1 ms at 25 MHz */
    *(volatile uint32_t *)0xE000E010 = 7u;
    while (ms < 5) { }

    char arg[32];
    sh_arg(arg, sizeof arg);
    uint32_t r = 0;
    switch (arg[0]) {
    case 'p': r = read_payload((uint32_t *)0x60000000u); break;
    case 'c': r = load_config(0x60000000u); break;
    case 'l': r = flush_log(0x60000000u); break;
#if VERSION >= 11
    case 'a': r = average(ram, ram[7]); break;
#endif
    }
    pr("no crash %u\n", r);
    return 1;
}
```

```text title="fw.ld"
ENTRY(Reset_Handler)
MEMORY
{
    FLASH (rx)  : ORIGIN = 0x00000000, LENGTH = 1M
    RAM   (rwx) : ORIGIN = 0x20000000, LENGTH = 128K
}
SECTIONS
{
    .text : { KEEP(*(.vectors)) *(.text*) *(.rodata*) . = ALIGN(4); } > FLASH
    .note.gnu.build-id : { __build_id_note = .; KEEP(*(.note.gnu.build-id)) } > FLASH
    .data : { . = ALIGN(4); _sdata = .; *(.data*) . = ALIGN(4); _edata = .; } > RAM AT > FLASH
    _sidata = LOADADDR(.data);
    .bss (NOLOAD) : { _sbss = .; *(.bss*) *(COMMON) . = ALIGN(4); _ebss = .; } > RAM
    .noinit (NOLOAD) : { . = ALIGN(4); *(.noinit*) } > RAM
    __ram_start__ = ORIGIN(RAM);
    __ram_end__ = ORIGIN(RAM) + LENGTH(RAM);
    _estack = __ram_end__;
}
```

```bash title="run.sh"
#!/bin/sh
# run.sh: build both versions, crash each one in QEMU, collect the records
set -e
mkdir -p archive; : > records.txt
for v in 10 11; do
    arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -O1 -g -ffreestanding -nostdlib -Wall -Wextra \
      -DVERSION=$v -Wl,--build-id=sha1 -T fw.ld startup.c sh.c fw.c -lgcc -o archive/fw-$v.elf
    for bug in payload config log average; do
        [ $v$bug = 10average ] && continue
        rec=$(qemu-system-arm -M mps2-an386 -nographic -monitor none -serial none \
          -semihosting-config enable=on,target=native,arg=$bug -kernel archive/fw-$v.elf 2>&1)
        echo "$v $bug $rec" | tee -a records.txt
    done
done
```

</details>

<details>
<summary><code>fleet.py</code>, <code>collect.py</code> — 가상의 보고와 목록</summary>

```python title="fleet.py"
# fleet.py: SYNTHETIC reports. The numbers of devices below are invented.
import random, struct, sys, zlib

random.seed(7)
rec = {}
for line in open("records.txt"):
    v, bug, hexes = line.split()
    rec[int(v), bug] = [int(hexes[i:i+8], 16) for i in range(0, len(hexes), 8)]

devices = [f"d{i:04d}" for i in random.sample(range(10000), 1000)]
base = {10: devices[:620], 11: devices[620:]}          # 620 devices on 1.0, 380 on 1.1
out = []

def report(dev, v, bug, reset="SFT"):
    w = rec[v, bug][:-1]
    w[2] = random.randrange(2_000, 30_000) if bug == "config" else random.randrange(60_000, 900_000_000)
    w.append(zlib.crc32(struct.pack("<8I", *w)))
    out.append(f"{dev} {reset} " + "".join(f"{x:08x}" for x in w))

#           version, bug, devices, reports per device
for v, bug, n, times in [(10, "payload", 23, (1, 2)), (11, "payload", 14, (1, 2)),
                         (10, "log", 12, (1, 3)),     (11, "log", 7, (1, 3)),
                         (11, "average", 12, (1, 2)),
                         (10, "config", 3, (50, 70))]:  # cannot finish booting
    for dev in random.sample(base[v], n):
        for _ in range(random.randint(*times)):
            report(dev, v, bug)

for dev in random.sample(base[10] + base[11], 16):       # watchdog reset, no record
    out.append(f"{dev} IWDG -")
rec[99, "payload"] = [0x12345678, 0x9ABCDEF0] + rec[10, "payload"][2:]
for dev in random.sample(base[10], 2):                    # a build nobody archived
    report(dev, 99, "payload")
out.append(out[0][:-1] + ("0" if out[0][-1] != "0" else "1"))   # damaged on the way
out += random.sample(out[:60], 15)                        # sent again: the answer was lost
random.shuffle(out)
open("reports.txt", "w").write("\n".join(out) + "\n")
with open("installed.txt", "w") as f:
    for v in (10, 11):
        f.write(f"{rec[v, 'payload'][0]:08x}{rec[v, 'payload'][1]:08x} {v//10}.{v%10} {len(base[v])}\n")
print(len(out), "reports")
```

```python title="collect.py"
# collect.py: crash reports in, list ordered by number of devices out
import collections, glob, re, struct, subprocess, sys, zlib

COMMON = {"copy_words", "memcpy", "memset", "strlen"}    # look at the caller instead

def tool(name, *args):
    return subprocess.run(["arm-none-eabi-" + name, *args], check=True,
                          capture_output=True, text=True).stdout

elf = {}                                                 # build ID -> file
for path in glob.glob("archive/*.elf"):
    m = re.search(r"Build ID: ([0-9a-f]{16})", tool("readelf", "-n", path))
    if m:
        elf[struct.pack("<2I", *struct.unpack(">2I", bytes.fromhex(m[1]))).hex()] = path

cache = {}
def func(build, addr):
    if (build, addr) not in cache:
        cache[build, addr] = tool("addr2line", "-f", "-e", elf[build], hex(addr)).split("\n")[0]
    return cache[build, addr]

def signature(build, pc, lr, cfsr):
    name = func(build, pc)
    if name in COMMON:                                   # LR is the next instruction: step back
        name += " <- " + func(build, (lr & ~1) - 2)
    return f"{name} cfsr={cfsr:08x}"

installed = {}
for line in open("installed.txt"):
    build, version, n = line.split()
    installed[build] = (version, int(n))
versions = [v for v, _ in installed.values()]

by_pc = "--by-pc" in sys.argv
reports, seen = 0, set()
devs = collections.defaultdict(lambda: collections.defaultdict(set))   # key -> version -> devices
count = collections.Counter()
for line in open("reports.txt"):
    reports += 1
    if line in seen: continue                            # the same record sent twice
    seen.add(line)
    dev, reset, hexes = line.split()
    version = "?"
    if hexes == "-":
        key = f"(no record) reset={reset}"
    else:
        w = [int(hexes[i:i+8], 16) for i in range(0, len(hexes), 8)]
        build, (pc, lr, _, cfsr) = hexes[:16], w[3:7]
        if len(w) != 9 or zlib.crc32(struct.pack("<8I", *w[:8])) != w[8]:
            key = "(damaged record)"
        elif build not in elf:
            key = f"(unknown build {build})"
        else:
            version = installed[build][0]
            key = f"pc={pc:08x}" if by_pc else signature(build, pc, lr, cfsr)
    devs[key][version].add(dev)
    count[key] += 1

print(f"{reports} reports, {len(seen)} after removing repeats")
print(f"{'devices':>7} {'reports':>7} " + " ".join(f"{v:>5}" for v in versions) + "  signature")
total = {k: len(set().union(*d.values())) for k, d in devs.items()}
order = count if by_pc else total
for k in sorted(devs, key=lambda k: (-order[k], k)):
    print(f"{total[k]:7} {count[k]:7} " + " ".join(f"{len(devs[k][v]) or '-':>5}" for v in versions) + "  " + k)
print("installed" + " " * 7 + " ".join(f"{n:>5}" for _, n in installed.values()))
```

</details>

한 폴더에 모아 차례로 실행합니다. 컴파일러가 다르면 PC와 빌드 ID는 위의 출력과 달라집니다. 두 번째 목록의 장치 수는 같아야 합니다.

```bash
sh run.sh
python3 fleet.py
python3 collect.py --by-pc
python3 collect.py
```

## 정리

- 기록에는 빌드 ID, PC, LR, fault 종류, 가동 시간을 넣고 리셋 원인은 다음 부팅에서 붙입니다.
- 틀린 ELF는 오류 없이 다른 함수를 알려 줍니다. 빌드 ID가 맞는 ELF로만 풉니다.
- 함수와 fault 종류로 묶고 장치 수로 셉니다. PC는 빌드마다 갈라지고, 보고 수는 재부팅을 되풀이하는 장치에 끌려갑니다.
- 새 버전에서만 나는 크래시와 장치를 못 쓰게 하는 크래시는 수가 적어도 먼저 막습니다.
- 부팅 횟수를 따로 받아 오지 않은 보고를 찾습니다.

## 관련 항목

- [Ch 4: 포스트모템 자동화](/blog/tools/debugging/postmortem/chapter04-debuginfod-minidump-automation) — Linux의 core를 build-id로 짝짓고 콜스택으로 묶는 방법
- [Modern Embedded Recipes 10-12](/blog/embedded/modern-recipes/part10-12-postmortem-analysis) — 기록 하나를 남기고 읽는 과정, 리셋 플래그의 뜻
- [Modern Embedded Recipes 10-04](/blog/embedded/modern-recipes/part10-04-hardfault-analysis) — PC를 믿을 수 있는지 CFSR로 가리기
- [Arm Semihosting](https://github.com/ARM-software/abi-aa/blob/main/semihosting/semihosting.rst) — `SYS_GET_CMDLINE`(0x15)
- [GNU ld: `--build-id`](https://sourceware.org/binutils/docs/ld/Options.html) — 빌드 ID를 만드는 방식
