---
title: "보드 없이 펌웨어 시험하기 — PC에서 드라이버를 돌리는 법과 그 한계"
slug: "embedded/modern-recipes/part10-13-host-testing"
date: 2026-12-31T10:00:00
description: "센서 프레임을 받는 STM32F4 UART 드라이버를 PC에서 시험합니다. 레지스터와 로직을 자르는 자리, 읽으면 변하는 가짜, 시간과 인터럽트를 넣는 법을 만들고, 드라이버를 열한 가지로 망가뜨려 PC와 QEMU가 무엇을 놓치는지 확인합니다."
series: "Modern Embedded Recipes"
seriesOrder: 153
tags: [recipes, testing, debugging, uart, qemu]
draft: true
topics: ["embedded"]
---

## 한 줄 요약

> **"PC 시험의 통과는 가짜가 아는 만큼만 믿을 수 있습니다."** 레지스터를 읽고 쓰는 자리에서 코드를 자르고, 읽으면 변하는 가짜를 끼웁니다. 그런 다음 드라이버를 일부러 망가뜨려 시험이 알아채는지 확인합니다.

## 어떤 상황에서 쓰나

압력 센서 모듈이 UART로 측정값을 보냅니다. 받는 코드는 다 썼는데 보드는 한 장뿐이고 지금은 동료가 쓰고 있습니다. 보드가 있어도 곤란한 시험이 있습니다. 바이트를 하필 두 명령 사이에 도착시키거나, 전원을 켠 지 49일이 지난 상태를 만드는 일은 책상 위의 보드로도 어렵습니다.

이런 시험은 PC에서 할 수 있습니다. 다만 PC에서 통과했다는 말이 무엇을 뜻하는지는 따로 알아야 합니다. 이 글은 작은 드라이버 하나를 PC에서 돌게 만들고 다음 네 가지를 차례로 답합니다.

- 어디를 잘라야 PC에서 도는가(1절, 2절)
- 가짜 레지스터가 무엇까지 흉내 내야 하는가(3절, 4절)
- 타임아웃과 인터럽트는 어떻게 넣는가(5절, 6절)
- 그래도 PC가 못 보는 버그는 무엇인가(7절~9절)

드라이버의 플래그와 링 버퍼는 [4-07 UART 드라이버](/blog/embedded/modern-recipes/part4-07-uart-driver)의 것과 같습니다. 여기서는 드라이버보다 시험하는 방법을 봅니다. Apple clang 21, GCC 16.2.0(`arm-none-eabi-gcc`), QEMU 11.2.0으로 macOS에서 실행했습니다. **실제 보드에서는 실행하지 않았습니다.**

## 1. PC에서는 왜 안 도나

처음 쓴 코드는 한 함수가 레지스터도 읽고 프레임도 풉니다.

```c title="before.c"
/* before.c: everything in one function, straight on the registers */
#include <stdint.h>

#define USART1_SR (*(volatile uint32_t *)0x40011000u)
#define USART1_DR (*(volatile uint32_t *)0x40011004u)

int read_pressure(void)
{
    uint8_t f[12];
    for (int i = 0; i < 12; i++) {
        while (!(USART1_SR & (1u << 5))) { }
        f[i] = (uint8_t)USART1_DR;
    }
    if (f[0] != 0xA5) return -1;
    return *(int *)&f[3];
}

int main(void) { return read_pressure(); }
```

PC용 컴파일러로 빌드하면 경고도 없이 통과합니다. 실행하면 바로 죽습니다.

```bash
clang -std=c11 -O2 -Wall -Wextra before.c -o before
./before; echo $?
```

```text
139
```

셸에 따라 앞에 `segmentation fault` 같은 말이 붙습니다. 139는 128에 시그널 번호 11(`SIGSEGV`)을 더한 값입니다. `0x40011000`은 STM32F4에서만 USART1이고, PC의 프로그램에는 그 주소에 메모리가 없습니다.

빌드부터 막히는 경우도 있습니다. ST 헤더를 포함하고 `__disable_irq()`를 부르면 PC의 어셈블러가 `cpsid i`를 모르므로 `unrecognized instruction mnemonic`으로 멈춥니다. 주소를 고정해 둔 것과 코어 전용 명령, 이 둘이 PC로 가는 길을 막습니다.

## 2. 어디를 자를까

레지스터를 만지는 부분은 PC에서 돌 수 없으니 갈아 끼울 수 있어야 합니다. 자르는 자리는 셋이고, 위에 있을수록 간단한 대신 시험하지 못하는 코드가 많아집니다.

| 자르는 자리 | 시험에서 바꾸는 것 | 시험하지 못하고 남는 것 |
|---|---|---|
| 받은 바이트를 푸는 함수 | 없음. 배열을 넘기면 됨 | 레지스터를 읽는 순서, 대기, 인터럽트 |
| 레지스터 구조체의 포인터 | RAM에 둔 구조체의 주소를 넘김 | 읽거나 쓸 때 하드웨어가 하는 일 |
| 레지스터를 읽고 쓰는 함수 | 같은 이름의 다른 함수를 링크함 | 명령 자체, 실제 시간, 보드 설정 |

어느 하나를 고를 필요는 없습니다. 이 글의 드라이버는 셋을 다 씁니다. 바이트를 압력과 온도로 바꾸는 `sample_decode()`는 레지스터를 모르는 함수로 떼고, 드라이버는 USART의 주소를 인자로 받고, 레지스터 접근은 `rd()`와 `wr()`를 거칩니다. 시각을 묻는 `now_ms()`도 같은 방법으로 바꿉니다.

![위쪽의 test.c와 scan.c, 그리고 board.c가 모두 가운데의 같은 sensor_rx.c를 부른다. sensor_rx.c 아래의 자르는 선에 rd, wr, now_ms가 있고, 선 아래에는 PC용 가짜 fake_store.c와 fake_sim.c, 칩용 port.h의 인라인 함수 가운데 하나가 끼워진다](/images/blog/modern-recipes/diagrams/part10-13-seam.svg)

점선이 자르는 자리입니다. 점선 위의 `sensor_rx.c`는 PC와 칩에서 한 글자도 다르지 않습니다. 시험용으로 복사한 파일을 시험하면 제품의 코드를 시험한 것이 아니기 때문입니다.

```c title="port.h"
/* port.h: the only file that knows whether this is the chip or the PC */
#pragma once
#include <stdint.h>

struct usart { volatile uint32_t SR, DR, BRR, CR1, CR2, CR3, GTPR; };

#define SR_ORE  (1u << 3)
#define SR_RXNE (1u << 5)

#ifdef HOST                                  /* the fake answers */
uint32_t rd(volatile uint32_t *reg);
void     wr(volatile uint32_t *reg, uint32_t value);
uint32_t now_ms(void);
#else                                        /* the chip answers */
extern volatile uint32_t ms_ticks;           /* SysTick_Handler() adds 1 per ms */
static inline uint32_t rd(volatile uint32_t *reg) { return *reg; }
static inline void     wr(volatile uint32_t *reg, uint32_t value) { *reg = value; }
static inline uint32_t now_ms(void) { return ms_ticks; }
#endif
```

칩에서는 인라인 함수라 비용이 없습니다. `-O2`로 빌드한 `rx_isr()`을 풀어 보면 `SR`과 `DR`을 읽는 자리가 각각 `ldr` 하나입니다.

시험할 드라이버입니다. 프레임은 시작 바이트 `A5`, 길이, 데이터, 합계 순서입니다. `rx_isr()`은 USART 인터럽트가 부르고, `rx_frame()`은 `main()`이 부릅니다.

```c title="sensor_rx.c"
/* sensor_rx.c: the same file goes to the PC tests and to the firmware */
#include "sensor_rx.h"

void rx_isr(struct rx *d)
{
    uint32_t sr = rd(&d->u->SR);
    if (!(sr & (SR_RXNE | SR_ORE))) return;
    uint8_t b = (uint8_t)rd(&d->u->DR);      /* SR, then DR: this also clears ORE */
    if (sr & SR_ORE) d->lost++;
    if (!(sr & SR_RXNE)) return;             /* overrun alone: nothing new in DR */

    uint32_t h = d->head;
    if (h - d->tail == RX_SIZE) { d->lost++; return; }
    d->buf[h % RX_SIZE] = b;
    d->head = h + 1;
}

static bool pop(struct rx *d, uint8_t *b)
{
    uint32_t t = d->tail;
    if (t == d->head) return false;
    *b = d->buf[t % RX_SIZE];
    d->tail = t + 1;                         /* from here the ISR may reuse the slot */
    return true;
}

int rx_frame(struct rx *d, uint8_t *data, uint32_t size, uint32_t timeout_ms)
{
    uint32_t start = now_ms(), n = 0, len = 0;
    uint8_t b, sum = 0;

    for (;;) {
        if (!pop(d, &b)) {
            if (now_ms() - start >= timeout_ms) return RX_TIMEOUT;
            continue;
        }
        if (n == 0) {
            if (b == 0xA5) n = 1;
        } else if (n == 1) {
            len = sum = b;
            n = (b == 0 || b > size) ? 0 : 2;
        } else if (n < 2 + len) {
            data[n++ - 2] = b;
            sum += b;
        } else {
            return sum == b ? (int)len : RX_BAD_SUM;
        }
    }
}

static uint32_t le32(const uint8_t *p)
{
    return p[0] | (uint32_t)p[1] << 8 | (uint32_t)p[2] << 16 | (uint32_t)p[3] << 24;
}

bool sample_decode(const uint8_t *data, int len, struct sample *out)
{
    if (len != 9 || data[0] != 1) return false;     /* id 1: pressure, temperature */
    out->pressure_pa = le32(data + 1);
    out->temp_mc = (int32_t)le32(data + 5);
    return true;
}
```

이 파일은 이미 맞는 드라이버입니다. 뒤에서 한 곳씩 망가뜨립니다. 헤더와 시험 파일은 길어서 [글 끝](#전체-파일)에 두었습니다. 같은 폴더에 저장하고 따라 하면 됩니다.

## 3. 외우기만 하는 가짜는 틀린 드라이버를 통과시킵니다

가장 먼저 떠오르는 가짜는 RAM에 둔 구조체입니다. 쓴 값을 외우고, 읽으면 그 값을 돌려줍니다.

```c
/* from fake_store.c */
uint32_t rd(volatile uint32_t *reg) { return *reg; }
void wr(volatile uint32_t *reg, uint32_t value) { *reg = value; }
```

`test.c`에 시험 일곱 개를 넣고 이 가짜와 링크합니다. 시험 틀은 `CHECK()` 매크로와 `setjmp()`로 만든 수십 줄이고 외부 라이브러리는 쓰지 않습니다.

```bash
clang -std=c11 -DHOST -O2 -g -Wall -Wextra test.c fake_store.c sensor_rx.c -o t_store
./t_store
```

```text
ok   frame
ok   bad_sum
ok   too_long
ok   timeout
ok   clock_wrap
  test.c:84: !irq_pending()
FAIL overrun
  test.c:104: late_at > 2
FAIL late_byte
7 run, 2 failed
```

마지막 `late_byte`는 레지스터 접근마다 끼어들 수 있어야 하는 시험이라 이 가짜로는 할 수 없습니다. 문제는 `overrun`입니다. 앞 바이트를 읽기 전에 다음 바이트가 와서 `ORE`가 선 상황을 만들고, ISR이 돈 뒤 인터럽트 요청이 사라졌는지 봅니다. **드라이버는 맞는데 시험이 실패합니다.** STM32F4의 `ORE`는 `SR`을 읽고 이어서 `DR`을 읽으면 하드웨어가 지웁니다. 외우기만 하는 가짜는 `DR`을 읽어도 아무 일이 없습니다.

여기서 초록색을 보려고 드라이버를 고치기 쉽습니다. "지워지지 않으면 0을 써서 지우자"는 생각이 자연스럽기 때문입니다.

```c
    /* ORE cleared by a write: wrong on STM32F4 */
    if (sr & SR_ORE) { d->lost++; wr(&d->u->SR, sr & ~SR_ORE); }
    if (!(sr & SR_RXNE)) return;
    uint8_t b = (uint8_t)rd(&d->u->DR);
```

```text
ok   overrun
```

통과합니다. 그런데 RM0090의 `USART_SR` 표에서 `ORE`는 읽기 전용(`r`)입니다. 0을 써도 지워지지 않습니다. 가짜가 하드웨어와 다르게 움직이면 시험은 틀린 드라이버 쪽으로 사람을 끌고 갑니다.

그렇다고 외우는 가짜가 쓸모없지는 않습니다. 읽어도 상태가 변하지 않는 레지스터, 이를테면 GPIO의 `MODER`에 맞는 값을 썼는지 볼 때는 충분합니다. 읽거나 쓸 때 하드웨어가 무언가를 하는 레지스터에는 모자랍니다. 리퍼런스 매뉴얼의 비트 표에서 `rw`가 아닌 글자(`r`, `rc_w0`, `rc_w1`)나 "read … followed by"라는 문장이 보이면 다음 절의 가짜가 필요합니다.

## 4. 읽으면 변하는 가짜를 만듭니다

매뉴얼의 문장을 그대로 코드로 옮깁니다. 필요한 것은 네 문장입니다.

| RM0090의 규칙 | 가짜에서 하는 일 |
|---|---|
| `DR`을 읽으면 `RXNE`가 지워짐 | `rd(&DR)`이 `RXNE`를 지움 |
| `ORE`는 `SR`을 읽고 이어서 `DR`을 읽어야 지워짐 | 마지막에 읽어 간 `SR` 값을 기억했다가, 그때 `ORE`가 있었으면 지움 |
| `RXNE`가 선 채 다음 바이트가 오면 새 바이트를 잃고 `ORE`가 섬 | `hw_byte()`가 `DR`은 그대로 두고 `ORE`를 세움 |
| `RXNE`는 0을 써서 지울 수 있고 `ORE`는 읽기 전용 | `wr(&SR, …)`은 `RXNE`만 지움 |

```c title="fake_sim.c"
/* fake_sim.c: a USART receiver that changes when it is read (RM0090 30.3.3, 30.6.1) */
#include "fake.h"

void (*before_reg)(void);
static uint32_t sr, dr, sr_seen;

uint32_t rd(volatile uint32_t *reg)
{
    if (before_reg) before_reg();
    if (reg == &dev.SR) return sr_seen = sr;
    if (reg == &dev.DR) {
        sr &= ~(SR_RXNE | (sr_seen & SR_ORE));   /* ORE: only if SR was read with it set */
        sr_seen = 0;
        return dr;
    }
    fail("read of a register the model does not have", __FILE__, __LINE__);
}

void wr(volatile uint32_t *reg, uint32_t value)
{
    if (before_reg) before_reg();
    CHECK(reg == &dev.SR);
    sr &= value | ~SR_RXNE;                  /* RXNE: rc_w0. ORE: read-only */
}

void hw_reset(void) { sr = dr = sr_seen = 0; }

void hw_byte(uint8_t b)
{
    if (sr & SR_RXNE) { sr |= SR_ORE; return; }  /* the new byte is lost, DR stays */
    dr = b;
    sr |= SR_RXNE;
}

bool irq_pending(void) { return sr & (SR_RXNE | SR_ORE); }

void irq_run(void)
{
    for (int i = 0; irq_pending(); i++) {
        if (i == 10) fail("the interrupt never goes away", __FILE__, __LINE__);
        rx_isr(&rx);
    }
}
```

`irq_run()`은 NVIC를 대신합니다. 요청이 남아 있으면 ISR을 다시 부르고, 열 번을 불러도 사라지지 않으면 실패로 봅니다. 모델에 없는 레지스터를 읽었을 때 0을 돌려주지 않고 실패하는 것도 중요합니다. 조용히 0을 돌려주면 그 레지스터를 쓰는 코드는 시험하지 않은 채 통과합니다.

이제 `before_reg`에 함수를 걸면 레지스터 접근의 바로 앞에서 무엇이든 일으킬 수 있습니다. `late_byte`는 둘째 바이트를 첫 번째 접근 앞에, 다음에는 두 번째 접근 앞에 도착시키는 식으로 모든 자리를 시험합니다. 확인하는 것은 둘입니다. 인터럽트 요청이 사라졌는지, 그리고 받은 수와 잃은 수의 합이 온 바이트의 수와 같은지입니다.

```bash
clang -std=c11 -DHOST -O2 -g -Wall -Wextra test.c fake_sim.c sensor_rx.c -o t_sim
./t_sim
```

맞는 드라이버는 일곱 개를 모두 통과하고, 앞 절의 `ORE`에 0을 쓰는 드라이버는 여기서 걸립니다.

```text
ok   overrun
  fake_sim.c:40: the interrupt never goes away
FAIL late_byte
7 run, 1 failed
```

`overrun`은 이번에도 통과했습니다. `RXNE`와 `ORE`가 함께 서 있으면 뒤이어 `DR`을 읽으므로, 0을 쓴 줄과 관계없이 지워집니다. 그래서 이 드라이버는 보드에서도 대개 멀쩡합니다. `SR`을 읽은 뒤 `DR`을 읽기 전에 바이트가 도착하면 `RXNE`는 0인데 `ORE`만 남습니다. 매뉴얼의 30.3.3절이 이 경우를 따로 적어 두었습니다. 그때 이 드라이버는 `DR`을 읽지 않고 돌아가고, ISR이 끝없이 되풀이됩니다. 보드에서는 바이트가 그 틈에 맞아야만 나는 버그가 PC에서는 매번 같은 자리에서 납니다.

이 가짜도 매뉴얼을 읽은 만큼만 압니다. `FE`, `NF`, `PE`, `IDLE`과 송신은 넣지 않았습니다. 그것을 쓰는 드라이버라면 규칙도 더 옮겨야 합니다.

## 5. 시간은 시험이 움직입니다

타임아웃을 시험하려고 실제로 기다릴 필요는 없습니다. `now_ms()`도 가짜이므로 부를 때마다 1 ms가 지난 것으로 칩니다. 보낼 바이트가 남아 있으면 그때 하나를 도착시킵니다.

```c
/* from test.c */
uint32_t now_ms(void)                        /* the driver asks only when it has to wait */
{
    if (++clock_calls > 100000) fail("still waiting after 100000 clock reads", __FILE__, __LINE__);
    if (wire_left) { hw_byte(*wire++); wire_left--; irq_run(); }
    return clock_ms++;
}
```

첫 줄은 시험이 끝나지 않는 일을 막습니다. 타임아웃이 고장 난 드라이버는 `rx_frame()`에서 돌아오지 않는데, 시험이 함께 멈추면 무엇이 틀렸는지 볼 수 없습니다. 같은 이유로 늘 0을 돌려주는 가짜 시계는 쓰지 않습니다. 맞는 드라이버도 영원히 기다립니다.

시계를 마음대로 정할 수 있으니 시작하는 시각도 고릅니다. 1 ms마다 세는 32비트 값은 49.7일마다 0으로 돌아갑니다. `clock_wrap`은 그 8 ms 전에서 시작합니다. 타임아웃을 아래처럼 더해서 비교하면 이 시험만 실패합니다.

```c
if (now_ms() >= start + timeout_ms) return RX_TIMEOUT;   /* Bad: start + timeout_ms wraps to a small number */
if (now_ms() - start >= timeout_ms) return RX_TIMEOUT;   /* Good */
```

시각을 0에서 시작하는 `timeout` 시험은 두 줄을 구분하지 못합니다. **경계가 있는 값은 경계의 바로 앞에서 시작하는 시험을 하나 더 둡니다.**

## 6. 인터럽트를 두 접근 사이에 넣습니다

4절에서는 하드웨어를 레지스터 접근 사이에 끼웠습니다. `main()`과 ISR이 함께 쓰는 링 버퍼는 레지스터가 아니라 그냥 변수여서 `rd()`를 거치지 않습니다. 변수마다 함수를 씌우면 드라이버가 시험 때문에 읽기 어려워집니다.

clang에는 메모리를 읽고 쓰는 자리마다 함수를 불러 주는 옵션이 있습니다. 드라이버는 고치지 않고 `sensor_rx.c`만 이 옵션으로 빌드합니다. `scan.c`는 불릴 때마다 수를 세다가 정해진 차례에 바이트 하나를 도착시키고 ISR을 실행합니다. 그것을 첫 번째 접근부터 마지막 접근까지 되풀이합니다.

```bash
clang -std=c11 -DHOST -O2 -g -Wall -Wextra \
  -fsanitize-coverage=trace-pc,trace-loads,trace-stores -c sensor_rx.c -o scan_rx.o
clang -std=c11 -DHOST -O2 -g -Wall -Wextra scan.c fake_sim.c scan_rx.o -o t_scan
./t_scan
```

```text
40 bytes waiting: 197 places, wrong at 0
64 bytes waiting: 317 places, wrong at 0
```

`pop()`의 두 줄을 바꿔 봅니다. 칸을 먼저 돌려주고 값을 나중에 꺼내는 순서입니다.

```c
    d->tail = t + 1;                         /* Bad: the slot is free before it was read */
    *b = d->buf[t % RX_SIZE];
```

```text
40 bytes waiting: 197 places, wrong at 0
64 bytes waiting: 317 places, wrong at 1
```

317자리 가운데 한 자리에서만 틀립니다. 버퍼 64칸이 가득 찬 상태에서 칸을 막 돌려주었을 때 인터럽트가 들어오면, ISR이 그 칸에 새 바이트를 쓰고 `main()`은 그것을 옛 바이트로 압니다. **40바이트만 기다릴 때는 모든 자리를 시험해도 찾지 못합니다.** 인터럽트의 자리만큼 처음 상태도 중요하므로 버퍼는 빈 것, 중간, 가득 찬 것을 따로 시험합니다.

이 방법이 보는 것은 PC용으로 컴파일한 순서입니다. `volatile`이 붙은 접근끼리는 순서가 지켜지지만 나머지는 칩에서 다르게 놓일 수 있습니다. 인터럽트도 한 번만 들어오고, ISR을 다른 ISR이 끊는 일은 없습니다. 칩의 명령 하나하나 사이에 넣어 보려면 [10-09의 Unicorn 스크립트](/blog/embedded/modern-recipes/part10-09-timing-race-diag#3-인터럽트를-모든-자리에-넣어-봅니다)를 씁니다. gcc에는 읽고 쓰는 자리마다 부르는 이 옵션이 없어 이 단계는 clang이 필요합니다.

## 7. 드라이버를 일부러 망가뜨립니다

시험이 모두 통과했을 때 남는 질문은 "틀렸다면 알아챘을까"입니다. 확인하는 방법은 틀리게 만들어 보는 것입니다. `break.py`는 코드를 임시 폴더에 복사하고, 결함을 하나씩 넣은 다음 검사 여섯 가지를 돌립니다.

| 이름 | 넣은 결함 |
|---|---|
| `ore_write` | `ORE`를 0을 써서 지움(3절) |
| `status_late` | `DR`을 먼저 읽고 `SR`을 나중에 읽음 |
| `no_length` | 길이가 버퍼보다 큰지 확인하는 조건을 뺌 |
| `clock_add` | 시작 시각에 타임아웃을 더해서 비교(5절) |
| `free_first` | 값을 꺼내기 전에 칸을 돌려줌(6절) |
| `no_volatile` | ISR이 쓰는 `head`에서 `volatile`을 뺌 |
| `reg_order` | 레지스터 구조체에서 `DR`과 `BRR`의 자리를 바꿈 |
| `cast_field` | 데이터의 중간을 구조체 포인터로 바꿔 필드를 하나씩 읽음 |
| `cast_whole` | 같은 포인터로 구조체를 통째로 복사함 |
| `no_nvic` | 보드 파일에서 USART1 인터럽트를 켜는 줄을 지움 |
| `bad_baud` | 보드 파일에서 속도를 115200 대신 9600으로 계산함 |

```bash
python3 break.py
```

```text
defect      store       sim         scan    sanitizer   layout  qemu
none        -           -           -       -           -       -
ore_write   -           late_byte   -       late_byte   -       -
status_late -           frame +5    -       frame +5    -       rx_frame = -1; bytes put in the ring = 0
no_length   too_long    too_long    -       stopped     -       -
clock_add   clock_wrap  clock_wrap  -       clock_wrap  -       -
free_first  -           -           caught  -           -       -
no_volatile -           -           -       -           -       rx_frame = -1; bytes put in the ring = 13
reg_order   -           -           -       -           caught  hangs
cast_field  -           -           -       stopped     -       -
cast_whole  -           -           -       -           -       rx_frame = 9; fault, CFSR = 16777216
no_nvic     -           -           -       -           -       rx_frame = -1; bytes put in the ring = 0
bad_baud    -           -           -       -           -       -
```

`-`는 그 검사가 통과했다는 뜻, 곧 결함을 놓쳤다는 뜻입니다. `frame +5`는 `frame`과 다른 시험 다섯이 실패했다는 뜻입니다.

- `store`: 외우기만 하는 가짜입니다. 맞는 드라이버도 떨어지는 두 시험은 뺐습니다.
- `sim`: 읽으면 변하는 가짜와 시험 일곱 개입니다.
- `scan`: 6절의 인터럽트 넣기입니다.
- `sanitizer`: `sim`을 AddressSanitizer와 UndefinedBehaviorSanitizer로 다시 빌드한 것입니다. `stopped`는 sanitizer가 프로그램을 멈췄다는 뜻입니다.
- `layout`: 레지스터 구조체의 오프셋을 컴파일할 때 확인하는 `layout.c`입니다.
- `qemu`: 같은 드라이버를 보드 파일과 함께 Cortex-M4용으로 빌드해 QEMU의 STM32F405 보드에서 돌리고 프레임을 하나 보낸 것입니다.

어느 검사도 열한 가지 가운데 다섯을 넘게 잡지 못했습니다. `ore_write`, `no_length`, `clock_add`, `free_first`, `cast_field`는 PC에서만 잡혔고, `no_volatile`, `cast_whole`, `no_nvic`은 QEMU에서만 잡혔습니다. QEMU가 더 진짜 같다고 PC 시험을 대신하지는 못합니다. 마지막 줄은 아무도 잡지 못했습니다.

`no_length`에서는 sanitizer가 알려 주는 것이 다릅니다. `too_long` 시험은 긴 프레임이 거절되지 않았다는 것만 알리고, AddressSanitizer는 `rx_frame()`이 버퍼 밖에 쓴 줄(`sensor_rx.c:43`)을 짚습니다. 다만 길이가 틀린 프레임을 보내는 시험이 있어야 그 줄이 실행됩니다. sanitizer는 실행된 코드만 검사합니다.

## 8. PC가 못 보는 것

PC에서 놓친 결함은 우연히 빠진 것이 아닙니다. 까닭이 있으므로 시험을 더 써도 대부분 그대로입니다.

### volatile과 최적화

`no_volatile`을 칩용으로 빌드하면 `head`를 읽는 `ldr r1, [r0, #68]`이 기다리는 루프 밖으로 나갑니다. 루프 안에는 `tail`과 `ms_ticks`를 읽는 명령만 남습니다. QEMU의 출력이 그 모습입니다. ISR은 링 버퍼에 13바이트를 다 넣었는데 `rx_frame()`은 타임아웃(`-1`)으로 돌아왔습니다.

PC에서도 똑같이 `-O2`였지만 통과했습니다. PC에서는 ISR이 아무 때나 끼어들지 않고 `now_ms()` 안에서 평범한 함수로 불립니다. 컴파일러는 다른 파일에 있는 그 함수가 `head`를 바꿀 수도 있다고 보고 다시 읽습니다. **시험하려고 끼운 함수가 버그를 가립니다.** ISR과 함께 쓰는 변수에 `volatile`이 있는지는 코드에서 확인하고, 칩용 빌드를 역어셈블해 루프 안에 읽는 명령이 있는지 봅니다.

### 레지스터 구조체

드라이버와 가짜가 같은 `port.h`를 쓰므로 구조체가 틀리면 둘이 함께 틀리고 서로 맞습니다. 이런 오류는 시험이 아니라 매뉴얼의 숫자와 비교해야 보입니다.

```c title="layout.c"
/* layout.c: compile it with BOTH compilers; there is nothing to run */
#include <stddef.h>
#include "port.h"

#define AT(member, offset) _Static_assert(offsetof(struct usart, member) == (offset), #member)
AT(SR,  0x00); AT(DR,  0x04); AT(BRR, 0x08);            /* RM0090 30.6.8 */
AT(CR1, 0x0C); AT(CR2, 0x10); AT(CR3, 0x14); AT(GTPR, 0x18);
```

실행할 것이 없고 컴파일만 하면 됩니다. PC와 칩의 컴파일러로 **둘 다** 빌드합니다.

```bash
clang -std=c11 -DHOST -Wall -Wextra -c layout.c
arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -ffreestanding -Wall -Wextra -c layout.c
```

자료형의 크기가 서로 다르기 때문입니다. 필드를 `uint32_t` 대신 `unsigned long`으로 적으면 칩에서는 4바이트라 맞고, 64비트 PC(macOS, Linux)에서는 8바이트라 `DR`의 오프셋이 8이 됩니다. 포인터도 그렇습니다. `struct rx`는 PC에서 88바이트, Cortex-M4에서 80바이트입니다. 그래서 구조체의 크기나 포인터 크기를 숫자로 적어 둔 코드, 주소를 `uint32_t`에 담는 코드(DMA 설정)는 PC의 결과로 판단하지 않습니다.

### 정렬

`cast_field`와 `cast_whole`은 같은 실수를 두 모양으로 쓴 것입니다. 데이터의 둘째 바이트부터 4바이트 값이 시작하므로 주소가 4의 배수가 아닙니다. 두 검사가 하나씩만 잡았습니다.

| 결함 | UndefinedBehaviorSanitizer | Cortex-M4용 명령과 QEMU |
|---|---|---|
| `cast_field` | `misaligned address`로 멈춤 | `ldr` 두 번. 어긋난 주소를 허용하므로 값이 맞게 나옴 |
| `cast_whole` | 지나침. 이 clang은 구조체 통째 복사를 검사하지 않았음 | `ldmia` 하나. 어긋난 주소를 허용하지 않아 fault |

`CFSR`의 16777216은 `0x01000000`, 곧 `UNALIGNED` 비트입니다. 어느 명령이 걸리는지는 [8-02](/blog/embedded/modern-recipes/part8-02-memory-alignment)에 있습니다. `cast_field`도 안전한 코드가 아닙니다. 어긋난 `ldr`를 받아 주지 않는 Cortex-M0+로 옮기거나, 컴파일러가 두 읽기를 한 명령으로 합치면 fault가 납니다. 원래 드라이버의 `le32()`처럼 바이트를 하나씩 읽어 모으면 어느 쪽에서도 문제가 없습니다. 1절의 `before.c`에도 같은 실수가 있었습니다. `arm-none-eabi-gcc`의 `-Wcast-align=strict`는 `cast_whole`에 경고를 냈고, `const void *`를 거쳐 바꾼 `cast_field`에는 내지 않았습니다.

### 보드 파일과 QEMU의 한계

클록, 핀, NVIC를 켜는 코드는 `board.c`에 있고 PC에서는 컴파일조차 하지 않습니다. `no_nvic`을 QEMU가 잡은 것은 QEMU에 NVIC가 있기 때문입니다. `status_late`도 QEMU의 출력이 똑같지만, 그쪽은 PC에서 먼저 잡혔습니다. PC 시험을 통과한 드라이버가 QEMU에서 한 바이트도 받지 못하면 보드 파일부터 봅니다.

QEMU도 모델입니다. 결과를 하드웨어의 증거로 읽기 전에 그 장치를 어디까지 흉내 내는지 확인합니다. [QEMU 11.2.0의 STM32 USART](https://gitlab.com/qemu-project/qemu/-/blob/v11.2.0/hw/char/stm32f2xx_usart.c)는 `RXNE`가 서 있는 동안 다음 바이트를 받지 않고 기다립니다. 그래서 `ORE`가 생기지 않고 `ore_write`도 통과합니다. `BRR`은 저장만 하고 전송 속도에 쓰지 않으므로 `bad_baud`도 통과합니다.

115200 baud에서 한 바이트는 10비트이므로 86.8 µs마다 하나씩 옵니다(계산값). 다른 ISR이 그보다 오래 막으면 바이트를 잃는데, 그 시간은 PC에서도 QEMU에서도 알 수 없습니다. 우선순위를 잘못 정해 생기는 문제, 선로의 잡음, 센서가 문서와 다르게 보내는 일도 마찬가지입니다. 이것은 보드와 로직 애널라이저의 몫입니다.

## 9. 어디서 시험할지 정하기

버그의 종류를 보고 가장 싼 곳을 고릅니다. 위쪽 줄일수록 자주, 자동으로 돌립니다.

| 의심하는 것 | PC | QEMU | 보드 |
|---|---|---|---|
| 프레임 해석, 합계, 상태 전이 | **여기서** | 필요 없음 | 센서가 정말 그렇게 보내는지 한 번 |
| 플래그를 지우는 순서, 오류 처리 | **읽으면 변하는 가짜로** | 그 플래그를 모델이 만들 때만 | 매뉴얼 해석이 맞는지 확인 |
| 타임아웃, 카운터가 한 바퀴 도는 순간 | **가짜 시계로** | 시작값을 바꾸면 가능 | 오래 걸림 |
| ISR과 `main()`이 부딪침 | **모든 자리에 넣기** | 우연히만 | 우연히만. 기록을 남겨 확인 |
| 배열 넘침, 잘못된 포인터 | **sanitizer로** | 일부만 fault | 일부만 fault |
| 레지스터 오프셋, 자료형 크기 | `layout.c` | 두 컴파일러로 빌드 | 필요 없음 |
| `volatile` 누락, 정렬 fault | 못 봄. 정렬은 sanitizer가 일부 | **칩용 코드로** | 가능 |
| 벡터 표, NVIC, 시작 코드 | 못 봄 | **모델이 있는 것만** | 핀과 클록까지 |
| 핀 번호, 클록, baud, 인터럽트 지연, 우선순위 | 못 봄 | 대부분 못 봄 | **여기서만** |

보드를 잠깐만 쓸 수 있다면 마지막 두 줄에 시간을 씁니다. 나머지는 보드를 받기 전에 끝낼 수 있습니다. 반대로 보드에서 새 버그를 찾으면 고치기 전에 PC 시험으로 먼저 재현해 봅니다. 재현되면 회귀 시험으로 남기고, 재현되지 않으면 가짜에 빠진 규칙이 무엇인지 찾습니다.

시험을 CI에 올릴 때는 세 가지를 지킵니다.

- 시험이 하나도 돌지 않은 것을 실패로 봅니다. `test.c`는 이름을 잘못 적으면 0이 아닌 값으로 끝납니다. `ctest`에 등록할 때의 함정은 [CMake 테스트와 CTest](/blog/tools/build/cmake/chapter06-testing)에 있습니다.
- sanitizer 빌드와 칩용 빌드를 둘 다 넣습니다. 옵션은 [CMake·CI 통합](/blog/tools/debugging/sanitizers/chapter05-cmake-ci)에 있습니다.
- 드라이버를 크게 고친 날에는 `break.py`의 결함도 새 코드에 맞춥니다. 결함을 넣을 자리를 찾지 못하면 스크립트가 멈춥니다.

### 시험 도구는 언제 바꾸나

시험 틀이 파일마다 복사되기 시작하면 라이브러리로 옮깁니다. [Unity](https://github.com/ThrowTheSwitch/Unity/tree/v2.6.1)는 C 파일 하나와 헤더 둘이라 C 프로젝트에 넣기 쉽습니다. [CppUTest](https://cpputest.github.io/manual.html)는 C++로 쓰였고 C 코드도 시험하며 메모리 누수 검사가 들어 있습니다. 어느 쪽이든 바뀌는 것은 `CHECK()`와 실행기뿐이고, `fake_sim.c`는 그대로 직접 써야 합니다.

[CMock](https://github.com/ThrowTheSwitch/CMock/blob/v2.6.0/docs/CMock_Summary.md)처럼 헤더에서 가짜 함수를 만들어 주는 도구도 있습니다. "이 인자로 몇 번 불리는지"를 미리 적어 두고 비교하는 방식입니다. LED를 켜는 함수를 불렀는지 볼 때는 편합니다. 레지스터에 쓰면 드라이버를 옳게 다시 써도 부르는 순서가 바뀌어 시험이 깨지기 쉽습니다. 읽으면 변하는 장치는 순서를 적는 대신 규칙을 흉내 내는 쪽이 오래갑니다.

## 전체 파일

앞에서 전부 보여 준 `port.h`, `sensor_rx.c`, `fake_sim.c`, `layout.c`에 아래 파일을 더해 한 폴더에 둡니다. PC 시험은 C 컴파일러만 있으면 되고, `break.py`를 끝까지 돌리려면 Python 3, `clang`, `arm-none-eabi-gcc`, `qemu-system-arm`이 모두 필요합니다. 제 컴퓨터(Apple M2 Pro)에서 1분쯤 걸렸습니다.

<details>
<summary>sensor_rx.h — 드라이버의 헤더</summary>

```c title="sensor_rx.h"
/* sensor_rx.h: frame = A5, length, data, sum of length and data (8 bits) */
#pragma once
#include <stdbool.h>
#include "port.h"

#define RX_SIZE 64u                          /* power of two */
enum { RX_TIMEOUT = -1, RX_BAD_SUM = -2 };

struct rx {
    struct usart     *u;
    volatile uint8_t  buf[RX_SIZE];
    volatile uint32_t head;                  /* written by the ISR only */
    volatile uint32_t tail;                  /* written by main() only */
    volatile uint32_t lost;                  /* events, not bytes */
};

struct sample { uint32_t pressure_pa; int32_t temp_mc; };

void rx_isr(struct rx *d);
int  rx_frame(struct rx *d, uint8_t *data, uint32_t size, uint32_t timeout_ms);
bool sample_decode(const uint8_t *data, int len, struct sample *out);
```

</details>

<details>
<summary>fake.h, fake_store.c — 가짜의 공통 헤더와 외우기만 하는 가짜</summary>

```c title="fake.h"
/* fake.h: what a test may ask of either fake */
#pragma once
#include "sensor_rx.h"

extern struct usart dev;                     /* the "registers" */
extern struct rx rx;                         /* the driver under test */
extern uint32_t clock_ms;
extern void (*before_reg)(void);             /* called before every register access */

void hw_reset(void);
void hw_byte(uint8_t b);                     /* one byte has arrived on the pin */
bool irq_pending(void);
void irq_run(void);                          /* what the NVIC does */

_Noreturn void fail(const char *what, const char *file, int line);
#define CHECK(x) do { if (!(x)) fail(#x, __FILE__, __LINE__); } while (0)
```

```c title="fake_store.c"
/* fake_store.c: registers that only remember what was written */
#include "fake.h"

void (*before_reg)(void);

uint32_t rd(volatile uint32_t *reg) { return *reg; }
void wr(volatile uint32_t *reg, uint32_t value) { *reg = value; }

void hw_reset(void) { dev = (struct usart){0}; }

void hw_byte(uint8_t b)
{
    if (dev.SR & SR_RXNE) { dev.SR |= SR_ORE; return; }
    dev.DR = b;
    dev.SR |= SR_RXNE;
}

bool irq_pending(void) { return dev.SR & (SR_RXNE | SR_ORE); }

void irq_run(void)
{
    if (!irq_pending()) return;
    rx_isr(&rx);
    dev.SR &= ~SR_RXNE;                      /* reading DR cannot do it here */
}
```

</details>

<details>
<summary>test.c — 시험 틀, 가짜 시계, 시험 일곱 개</summary>

```c title="test.c"
/* test.c: the runner, the clock and the tests; link it with one of the two fakes */
#include <setjmp.h>
#include <stdio.h>
#include <string.h>
#include "fake.h"

struct usart dev;
struct rx rx;
uint32_t clock_ms;
static uint32_t clock_calls;
static const uint8_t *wire;                  /* bytes still to come */
static int wire_left;
static jmp_buf end_of_test;

_Noreturn void fail(const char *what, const char *file, int line)
{
    printf("  %s:%d: %s\n", file, line, what);
    longjmp(end_of_test, 1);
}

uint32_t now_ms(void)                        /* the driver asks only when it has to wait */
{
    if (++clock_calls > 100000) fail("still waiting after 100000 clock reads", __FILE__, __LINE__);
    if (wire_left) { hw_byte(*wire++); wire_left--; irq_run(); }
    return clock_ms++;
}

static void send(const uint8_t *bytes, int n) { wire = bytes; wire_left = n; }

/* noise, then id 1, 101325 Pa, -7250 mdegC */
static const uint8_t good[] = { 0x00, 0xA5, 9, 1, 0xCD, 0x8B, 0x01, 0x00,
                                0xAE, 0xE3, 0xFF, 0xFF, 0xF2 };

static void test_frame(void)
{
    uint8_t data[16];
    struct sample s;
    send(good, sizeof good);
    CHECK(rx_frame(&rx, data, sizeof data, 100) == 9);
    CHECK(sample_decode(data, 9, &s));
    CHECK(s.pressure_pa == 101325 && s.temp_mc == -7250);
    CHECK(rx.lost == 0);
}

static void test_bad_sum(void)
{
    uint8_t bad[sizeof good], data[16];
    memcpy(bad, good, sizeof good);
    bad[5] ^= 0x10;
    send(bad, sizeof bad);
    CHECK(rx_frame(&rx, data, sizeof data, 100) == RX_BAD_SUM);
}

static void test_too_long(void)              /* a length that does not fit, then a good frame */
{
    uint8_t line[40] = { 0xA5, 200 }, data[16];
    memcpy(line + sizeof line - sizeof good, good, sizeof good);
    send(line, sizeof line);
    CHECK(rx_frame(&rx, data, sizeof data, 100) == 9);
}

static void test_timeout(void)
{
    uint8_t data[16];
    send(good, 6);                           /* the cable comes off in the middle */
    CHECK(rx_frame(&rx, data, sizeof data, 100) == RX_TIMEOUT);
    CHECK(clock_ms == 101);
}

static void test_clock_wrap(void)
{
    uint8_t data[16];
    clock_ms = 0xFFFFFFF8u;                  /* 49.7 days after power-on */
    send(good, sizeof good);
    CHECK(rx_frame(&rx, data, sizeof data, 100) == 9);
}

static void test_overrun(void)
{
    hw_byte(0x11);
    hw_byte(0x22);                           /* nobody has read 0x11 yet */
    irq_run();
    CHECK(rx.head == 1 && rx.buf[0] == 0x11 && rx.lost == 1);
    CHECK(!irq_pending());
}

static int reg_no, late_at;
static void late_byte(void) { if (++reg_no == late_at) hw_byte(0x22); }

static void test_late_byte(void)             /* the second byte, before access 1, 2, ... */
{
    for (late_at = 1; ; late_at++) {
        hw_reset();
        rx = (struct rx){ .u = &dev };
        reg_no = 0;
        before_reg = late_byte;
        hw_byte(0x11);
        irq_run();
        before_reg = 0;
        if (reg_no < late_at) break;         /* past the last access: all tried */
        CHECK(!irq_pending());
        CHECK(rx.head + rx.lost == 2);
    }
    CHECK(late_at > 2);
}

int main(int argc, char **argv)
{
    static const struct { const char *name; void (*run)(void); } tests[] = {
        { "frame", test_frame },           { "bad_sum", test_bad_sum },
        { "too_long", test_too_long },     { "timeout", test_timeout },
        { "clock_wrap", test_clock_wrap }, { "overrun", test_overrun },
        { "late_byte", test_late_byte },
    };
    int failed = 0, ran = 0;
    for (unsigned i = 0; i < sizeof tests / sizeof tests[0]; i++) {
        bool wanted = argc == 1;
        for (int a = 1; a < argc; a++) wanted |= !strcmp(argv[a], tests[i].name);
        if (!wanted) continue;
        hw_reset();
        rx = (struct rx){ .u = &dev };
        clock_ms = clock_calls = 0;
        wire_left = 0;
        before_reg = 0;
        ran++;
        if (setjmp(end_of_test) == 0) { tests[i].run(); printf("ok   %s\n", tests[i].name); }
        else                          { failed++;       printf("FAIL %s\n", tests[i].name); }
    }
    printf("%d run, %d failed\n", ran, failed);
    return failed || !ran || (argc > 1 && ran != argc - 1);
}
```

</details>

<details>
<summary>scan.c — 모든 접근 앞에 인터럽트 넣기</summary>

```c title="scan.c"
/* scan.c: put the interrupt before every load and store of sensor_rx.c, one run each */
#include <setjmp.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "fake.h"

struct usart dev;
struct rx rx;
uint32_t clock_ms;
static int access_no, irq_at;
static bool in_isr;

_Noreturn void fail(const char *what, const char *file, int line)
{
    printf("%s:%d: %s\n", file, line, what);
    _Exit(1);
}
uint32_t now_ms(void) { return clock_ms++; }

static void access(void)
{
    if (in_isr || ++access_no != irq_at) return;
    in_isr = true;                           /* one byte arrives and its interrupt runs */
    hw_byte(0xEE);
    irq_run();
    in_isr = false;
}

/* clang calls these before each load and store of the file built with the options below */
void __sanitizer_cov_trace_pc(void) {}
void __sanitizer_cov_load1(uint8_t *a)   { (void)a; access(); }
void __sanitizer_cov_load4(uint32_t *a)  { (void)a; access(); }
void __sanitizer_cov_load8(uint64_t *a)  { (void)a; access(); }
void __sanitizer_cov_store1(uint8_t *a)  { (void)a; access(); }
void __sanitizer_cov_store4(uint32_t *a) { (void)a; access(); }
void __sanitizer_cov_store8(uint64_t *a) { (void)a; access(); }

static int scan(uint32_t waiting)            /* bytes already in the ring */
{
    int len = (int)waiting - 3, wrong = 0;
    uint8_t want[RX_SIZE], got[RX_SIZE], sum = (uint8_t)len;

    for (irq_at = 1; ; irq_at++) {
        hw_reset();
        rx = (struct rx){ .u = &dev };
        rx.buf[0] = 0xA5;
        rx.buf[1] = (uint8_t)len;
        sum = (uint8_t)len;
        for (int i = 0; i < len; i++) { rx.buf[i + 2] = want[i] = (uint8_t)i; sum += want[i]; }
        rx.buf[len + 2] = sum;
        rx.head = waiting;
        access_no = 0;
        int n = rx_frame(&rx, got, sizeof got, 5);
        if (access_no < irq_at) break;       /* past the last access: all tried */
        if (n != len || memcmp(got, want, (size_t)len)) wrong++;
    }
    printf("%2u bytes waiting: %3d places, wrong at %d\n", waiting, irq_at - 1, wrong);
    return wrong || irq_at < 100;
}

int main(void)
{
    int bad = scan(40);
    bad |= scan(RX_SIZE);                    /* not one free slot */
    return bad;
}
```

</details>

<details>
<summary>board.c, board.ld — QEMU에서 돌리는 보드 파일</summary>

링커 스크립트와 시작 코드는 이 시험에 필요한 만큼만 있습니다. 제품에는 [3-04](/blog/embedded/modern-recipes/part3-04-linker-script-basics)의 것을 씁니다. 출력은 semihosting으로 내보내므로 디버거 없이 실제 보드에 올리면 `bkpt`에서 fault가 납니다.

```c title="board.c"
/* board.c: what the PC tests never see: clocks, pins, NVIC, vectors, SysTick */
#include "sensor_rx.h"

#define REG(a) (*(volatile uint32_t *)(a))
#define USART1 ((struct usart *)0x40011000u)

volatile uint32_t ms_ticks;
static struct rx rx;

static void host_call(int op, const void *arg)          /* semihosting */
{
    register int r0 __asm__("r0") = op;
    register const void *r1 __asm__("r1") = arg;
    __asm__ volatile("bkpt 0xAB" : "+r"(r0) : "r"(r1) : "memory");
}
static void put(const char *s) { host_call(0x04, s); }  /* SYS_WRITE0 */
static void put_num(const char *name, int32_t v)
{
    char s[12];
    uint32_t u = v < 0 ? -(uint32_t)v : (uint32_t)v, i = sizeof s - 1;
    s[i] = 0;
    do { s[--i] = (char)('0' + u % 10); } while (u /= 10);
    if (v < 0) s[--i] = '-';
    put(name); put(s + i); put("\n");
}
static _Noreturn void stop(void)
{
    host_call(0x18, (void *)0x20026);                   /* SYS_EXIT, normal exit */
    for (;;) { }
}

static void systick(void) { ms_ticks++; }
static void usart1(void)  { rx_isr(&rx); }
static void fault(void)   { put_num("fault, CFSR = ", (int32_t)REG(0xE000ED28)); stop(); }

int main(void)
{
    uint8_t data[16];
    struct sample s;

    REG(0x40023844) |= 1u << 4;                         /* RCC_APB2ENR: USART1 */
    REG(0x40023830) |= 1u << 0;                         /* RCC_AHB1ENR: GPIOA */
    REG(0x40020000) |= 2u << 20;                        /* PA10: alternate function */
    REG(0x40020024) |= 7u << 8;                         /* PA10: AF7 = USART1_RX */
    REG(0xE000E014) = 16000 - 1;                        /* SysTick: 1 ms at 16 MHz HSI */
    REG(0xE000E018) = 0;
    REG(0xE000E010) = 7;
    rx.u = USART1;
    USART1->BRR = (16000000u + 115200u / 2) / 115200u;
    USART1->CR1 = 1u << 13 | 1u << 5 | 1u << 2;         /* UE, RXNEIE, RE */
    REG(0xE000E104) = 1u << (37 - 32);                  /* NVIC_ISER1: USART1 */

    put("ready\n");
    int n = rx_frame(&rx, data, sizeof data, 3000);
    put_num("rx_frame = ", n);
    if (n > 0 && sample_decode(data, n, &s)) {
        put_num("pressure_pa = ", (int32_t)s.pressure_pa);
        put_num("temp_mc = ", s.temp_mc);
    } else {
        put_num("bytes put in the ring = ", (int32_t)rx.head);
    }
    stop();
}

__attribute__((naked, used)) void reset(void)
{
    __asm__("ldr r0, =0x20000000\n ldr r1, =0x20001000\n movs r2, #0\n"
            "1: str r2, [r0], #4\n cmp r0, r1\n blo 1b\n b main");
}

__attribute__((section(".vectors"), used))
static void (*const vectors[16 + 38])(void) = {
    (void (*)(void))0x20020000u, reset, fault, fault, fault, fault, fault,
    [15] = systick, [16 + 37] = usart1,
};
```

```text title="board.ld"
/* board.ld: STM32F405, enough for this test (no .data copy: there are no initialized variables) */
ENTRY(reset)
MEMORY { FLASH (rx) : ORIGIN = 0x08000000, LENGTH = 1M
         RAM (rwx)  : ORIGIN = 0x20000000, LENGTH = 128K }
SECTIONS {
  .text : { KEEP(*(.vectors)) *(.text*) *(.rodata*) } > FLASH
  .bss (NOLOAD) : { *(.bss*) *(COMMON) } > RAM
  ASSERT(SIZEOF(.data) == 0, "initialized variables are not copied")
  .data : { *(.data*) } > RAM
  /DISCARD/ : { *(.ARM.exidx*) }
}
```

직접 돌리려면 다음과 같이 합니다. `sleep 1`은 USART가 켜질 때까지 기다리는 시간입니다. 켜지기 전에 온 바이트는 QEMU가 버립니다.

```bash
arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -O2 -ffreestanding -Wall -Wextra \
  -nostdlib -T board.ld board.c sensor_rx.c -lgcc -o board.elf
(sleep 1; printf '\x00\xA5\x09\x01\xCD\x8B\x01\x00\xAE\xE3\xFF\xFF\xF2'; sleep 1) |
  qemu-system-arm -M netduinoplus2 -display none -monitor none -serial stdio \
    -semihosting -kernel board.elf
```

```text
ready
rx_frame = 9
pressure_pa = 101325
temp_mc = -7250
```

</details>

<details>
<summary>break.py — 결함을 하나씩 넣고 검사 여섯 가지를 돌리기</summary>

```python title="break.py"
"""break.py: put one defect at a time into a copy of the code and see which check notices"""
import pathlib
import shutil
import subprocess
import tempfile

FILES = ("port.h sensor_rx.h sensor_rx.c fake.h fake_store.c fake_sim.c "
         "test.c scan.c layout.c board.c board.ld").split()
CC = "clang -std=c11 -DHOST -O2 -g -Wall -Wextra"
SAN = "-fsanitize=address,undefined -fno-sanitize-recover=all"
COV = "-fsanitize-coverage=trace-pc,trace-loads,trace-stores"
ARM = "arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -O2 -ffreestanding -Wall -Wextra"
QEMU = ("qemu-system-arm -M netduinoplus2 -display none -monitor none -serial stdio "
        "-semihosting -kernel board.elf")
FRAME = bytes.fromhex("00 A5 09 01 CD 8B 01 00 AE E3 FF FF F2")

READ_SR = "    uint32_t sr = rd(&d->u->SR);\n    if (!(sr & (SR_RXNE | SR_ORE))) return;\n"
READ_DR = "    uint8_t b = (uint8_t)rd(&d->u->DR);      /* SR, then DR: this also clears ORE */\n"
COUNT = "    if (sr & SR_ORE) d->lost++;\n"
COPY = "    *b = d->buf[t % RX_SIZE];\n"
FREE = "    d->tail = t + 1;                         /* from here the ISR may reuse the slot */\n"
DECODE = "    out->pressure_pa = le32(data + 1);\n    out->temp_mc = (int32_t)le32(data + 5);\n"

DEFECTS = {
    "none": [],
    "ore_write": [("sensor_rx.c", READ_DR + COUNT,
                   "    if (sr & SR_ORE) { d->lost++; wr(&d->u->SR, sr & ~SR_ORE); }\n"
                   "    if (!(sr & SR_RXNE)) return;\n" + READ_DR)],
    "status_late": [("sensor_rx.c", READ_SR + READ_DR, READ_DR + READ_SR)],
    "no_length": [("sensor_rx.c", "(b == 0 || b > size)", "(b == 0)")],
    "clock_add": [("sensor_rx.c", "now_ms() - start >= timeout_ms", "now_ms() >= start + timeout_ms")],
    "free_first": [("sensor_rx.c", COPY + FREE, FREE + COPY)],
    "no_volatile": [("sensor_rx.h", "volatile uint32_t head;", "uint32_t head;")],
    "reg_order": [("port.h", "SR, DR, BRR,", "SR, BRR, DR,")],
    "cast_field": [("sensor_rx.c", DECODE,
                    "    const struct sample *in = (const void *)(data + 1);\n"
                    "    out->pressure_pa = in->pressure_pa;\n    out->temp_mc = in->temp_mc;\n")],
    "cast_whole": [("sensor_rx.c", DECODE, "    *out = *(const struct sample *)(data + 1);\n")],
    "no_nvic": [("board.c", "    REG(0xE000E104) = 1u << (37 - 32);", "    ")],
    "bad_baud": [("board.c", "115200u / 2) / 115200u", "115200u / 2) / 9600u")],
}


def sh(command, cwd):
    return subprocess.run(command, shell=True, cwd=cwd, text=True,
                          stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=120)


def build(command, cwd):
    result = sh(command, cwd)
    if result.returncode:
        raise SystemExit(command + "\n" + result.stdout)


def tests(program, cwd):
    result = sh(program, cwd)
    names = [line.split()[1] for line in result.stdout.splitlines() if line.startswith("FAIL")]
    if result.returncode and not names:
        names = ["stopped"]                  # a sanitizer ended the program
    return names[0] + (f" +{len(names) - 1}" if len(names) > 1 else "") if names else ""


def board(cwd):
    build(f"{ARM} -nostdlib -T board.ld board.c sensor_rx.c -lgcc -o board.elf", cwd)
    with subprocess.Popen(QEMU.split(), cwd=cwd, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL,
                          stderr=subprocess.PIPE) as qemu:
        if qemu.stderr.readline() != b"ready\n":
            raise SystemExit("the image did not start")
        qemu.stdin.write(FRAME)
        qemu.stdin.flush()
        try:
            out = qemu.communicate(timeout=30)[1].decode()
        except subprocess.TimeoutExpired:
            qemu.kill()
            return "hangs"
    if out == "rx_frame = 9\npressure_pa = 101325\ntemp_mc = -7250\n":
        return ""
    return "; ".join(out.splitlines())


def check(edits):
    with tempfile.TemporaryDirectory() as cwd:
        for name in FILES:
            shutil.copy(name, cwd)
        for name, old, new in edits:
            path = pathlib.Path(cwd, name)
            text = path.read_text()
            if text.count(old) != 1:
                raise SystemExit(f"{name}: cannot place the defect")
            path.write_text(text.replace(old, new))
        build(f"{CC} test.c fake_store.c sensor_rx.c -o t_store", cwd)
        build(f"{CC} test.c fake_sim.c sensor_rx.c -o t_sim", cwd)
        build(f"{CC} {SAN} test.c fake_sim.c sensor_rx.c -o t_san", cwd)
        build(f"{CC} {COV} -c sensor_rx.c -o scan_rx.o", cwd)
        build(f"{CC} scan.c fake_sim.c scan_rx.o -o t_scan", cwd)
        return [tests("./t_store frame bad_sum too_long timeout clock_wrap", cwd),
                tests("./t_sim", cwd),
                "caught" if sh("./t_scan", cwd).returncode else "",
                tests("./t_san", cwd),
                "caught" if sh(f"{CC} -c layout.c", cwd).returncode else "",
                board(cwd)]


print(f"{'defect':12}{'store':12}{'sim':12}{'scan':8}{'sanitizer':12}{'layout':8}qemu")
for name, edits in DEFECTS.items():
    s = [cell or "-" for cell in check(edits)]
    print(f"{name:12}{s[0]:12}{s[1]:12}{s[2]:8}{s[3]:12}{s[4]:8}{s[5]}", flush=True)
```

</details>

## 정리

- 레지스터 접근과 시계를 함수로 자르면 드라이버 파일을 고치지 않고 PC와 칩에서 함께 씁니다.
- 가짜는 매뉴얼의 규칙을 옮긴 만큼만 시험합니다. 읽으면 변하는 레지스터에 외우기만 하는 가짜를 쓰면 맞는 드라이버가 떨어지고 틀린 드라이버가 통과합니다.
- 인터럽트는 모든 자리에, 버퍼가 가득 찬 상태에서도 넣어 봅니다.
- 시험이 통과하면 드라이버를 망가뜨려 시험이 실패하는지 봅니다.
- 칩용 명령은 QEMU에서, 핀과 클록과 시간은 보드에서 확인합니다.

## 참고 자료

- [RM0090](https://www.st.com/resource/en/reference_manual/rm0090-stm32f405415-stm32f407417-stm32f427437-and-stm32f429439-advanced-armbased-32bit-mcus-stmicroelectronics.pdf) Rev 23 — 30.3.3절은 `ORE`가 서고 지워지는 조건, 30.6.1절은 `USART_SR`의 비트별 접근 방식, 30.6.8절은 레지스터 오프셋
- [Clang SanitizerCoverage](https://clang.llvm.org/docs/SanitizerCoverage.html) — `trace-loads`, `trace-stores`와 부르는 함수의 이름
- [Unity v2.6.1](https://github.com/ThrowTheSwitch/Unity/tree/v2.6.1), [CMock v2.6.0](https://github.com/ThrowTheSwitch/CMock/tree/v2.6.0), [CppUTest](https://cpputest.github.io/manual.html) — C 시험 도구

## 관련 항목

- [4-07: UART 드라이버](/blog/embedded/modern-recipes/part4-07-uart-driver) — 송신과 DMA까지 있는 드라이버와 그 모델
- [10-09: 타이밍·Race 진단](/blog/embedded/modern-recipes/part10-09-timing-race-diag) — 칩의 명령 사이에 인터럽트를 넣고 보드에서 증거를 남기는 법
- [4-13: Flash 프로그래밍](/blog/embedded/modern-recipes/part4-13-flash-programming) — 같은 방법으로 전원이 끊기는 순간을 모두 시험한 예
- [Embedded C++ 5-04: HAL 설계 패턴](/blog/embedded/embedded-cpp/part5-04-hal-design-patterns) — 자르는 자리에 구현을 끼우는 네 방법과 비용
