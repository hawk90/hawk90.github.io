---
title: "DMA Completion 메커니즘 — Interrupt·Polling·Completion Ring"
slug: "embedded/modern-recipes/part11-08-dma-completion"
date: 2026-04-20T09:07:00
description: "DMA가 끝나기를 인터럽트로 기다릴지 계속 들여다볼지를 전송 시간과 인터럽트 비용으로 정합니다. 완료를 놓치고 잠드는 틈, timeout 뒤의 뒷정리, 완료 링에서 옛값을 읽는 문제까지 코드와 실험으로 확인합니다."
series: "Modern Embedded Recipes"
seriesOrder: 130
tags: [recipes, dma, completion, interrupt, polling]
topics: ["embedded"]
---

## 한 줄 요약

> **전송 시간이 인터럽트 한 번의 비용보다 짧으면 들여다보고, 길면 인터럽트를 받습니다.** 어느 쪽이든 완료 표시는 전송을 시작하기 **전에** 지우고, 기다리는 시간에는 끝을 둡니다.

## 어떤 상황에서 쓰나

SPI로 flash를 읽는 드라이버를 만들었습니다. DMA를 걸고 상태 비트를 `while`로 들여다봅니다. 4 KB를 읽는 동안 CPU가 아무 일도 못 하기에 인터럽트로 바꿨습니다. 이번에는 다른 문제가 생깁니다.

- 상태 두 바이트를 읽는 짧은 전송이 전보다 느려졌습니다.
- 며칠에 한 번 timeout이 납니다. 그런데 버퍼를 보면 데이터는 다 와 있습니다.

첫째는 기다리는 방법을 잘못 고른 것이고, 둘째는 완료를 놓친 것입니다. 이 글은 고르는 계산부터 하고, 완료를 놓치는 자리를 하나씩 막습니다. 끝에서는 완료가 쉬지 않고 쏟아지는 장치가 쓰는 완료 링(completion ring)을 봅니다.

완료를 아는 방법은 셋입니다.

| 방법 | CPU가 하는 일 | 맞는 곳 |
|---|---|---|
| polling | 상태 레지스터를 계속 읽음 | 짧은 전송, 잠들 수 없는 곳 |
| 인터럽트 | 잠들거나 다른 일을 하다가 불려 옴 | 긴 전송 |
| 완료 링 | 장치가 메모리에 적어 둔 결과를 여러 개씩 거둠 | NIC, NVMe처럼 완료가 이어지는 장치 |

## 들여다볼까, 잠들까

polling이 쓰는 CPU 시간은 전송 시간과 같습니다. 인터럽트가 쓰는 CPU 시간은 전송 길이와 상관없이 일정합니다. 핸들러에 들어가고 나오는 시간, 태스크를 바꾸는 시간을 합친 값입니다. **두 값이 같아지는 길이가 경계입니다.**

STM32F407의 SPI1을 21 MHz로 쓰면 한 바이트가 8 ÷ 21 MHz = 0.381 µs입니다. 인터럽트 비용은 5 µs라고 **가정**하고 계산했습니다.

| 전송 | 전송 시간 | polling의 CPU 시간 | 인터럽트의 CPU 시간 |
|---:|---:|---:|---:|
| 2바이트 | 0.76 µs | 0.76 µs | 5 µs |
| 13바이트 | 4.95 µs | 4.95 µs | 5 µs |
| 256바이트 | 97.5 µs | 97.5 µs | 5 µs |
| 4,096바이트 | 1,560 µs | 1,560 µs | 5 µs |

이 가정에서는 13바이트까지 polling이 낫습니다. 상태 두 바이트를 인터럽트로 바꿔 느려진 것도 이 때문입니다. 완료를 아는 시각도 인터럽트 쪽이 그 비용의 일부만큼 늦습니다.

5 µs 자리에는 자기 보드의 값을 넣습니다. GPIO 하나를 전송을 시작할 때 올리고, 기다리던 코드가 다시 도는 순간 내립니다. 같은 2바이트를 두 방법으로 재서 뺀 값이면 경계를 정하기에 충분합니다. DMA를 설정하는 시간은 양쪽에 똑같이 들어 있어 빠집니다. Cortex-M4의 진입과 복귀만 따로 재는 법은 [PE 3-05](/blog/embedded/performance-engineering/part3-05-interrupt-latency)에 있습니다.

이 계산이 맞지 않는 경우도 있습니다.

- **걸리는 시간을 모를 때.** UART 수신이나 flash의 지우기처럼 상대가 끝을 정하면 길이로 계산할 수 없습니다. 인터럽트를 받습니다.
- **잠들 수 없는 곳.** 인터럽트 핸들러나 spinlock을 쥔 구간에서는 짧든 길든 polling뿐입니다. 그래서 그런 곳에서는 긴 전송을 시작하지 않습니다.
- **지연이 CPU보다 중요할 때.** 코어 하나를 통째로 내줄 수 있으면 긴 전송도 들여다봅니다. DPDK와 SPDK가 이렇게 합니다.
- **전력을 아낄 때.** polling은 CPU 시간이 같아도 코어를 깨워 둡니다. 배터리 장치라면 경계보다 짧아도 재우는 쪽을 재 봅니다.

## 잰 값으로 확인하기 — QEMU edu 장치

긴 전송의 차이는 직접 볼 수 있습니다. QEMU의 교육용 PCI 장치 `edu`는 전송마다 끝나기까지 100 ms를 기다리도록 만들어져 있습니다([`hw/misc/edu.c`](https://gitlab.com/qemu-project/qemu/-/blob/v11.1.0/hw/misc/edu.c)의 `dma_rw()`). 같은 4 KB를 두 방법으로 기다렸습니다. 기다리는 부분만 옮기면 이렇습니다.

```c
if (use_irq) {
	wait_for_completion(&dma_done);      /* ISR calls complete() */
} else {
	while (readq(bar + EDU_DMA_CMD) & DMA_RUN)
		polls++;                         /* CPU spins on MMIO */
}
```

`insmod`를 `/usr/bin/time`으로 감싸 번갈아 세 번씩 돌린 것 가운데 첫 쌍입니다. QEMU 11.1.3, Debian 13 arm64, 커널 6.12.116입니다.

```text
insmod mode=irq: 0.10 s elapsed, 0.00 s user, 0.00 s sys
[   51.243326] edu_cmpl 0000:00:04.0: mode=irq len=4096 done after 103412 us, status reads=0
insmod mode=poll: 0.10 s elapsed, 0.00 s user, 0.10 s sys
[   51.394648] edu_cmpl 0000:00:04.0: mode=poll len=4096 done after 104652 us, status reads=88057
```

걸린 시간은 같고 `sys`만 다릅니다. polling은 0.10초를 모두 CPU로 썼습니다. 나머지 두 쌍도 같았고, 상태를 읽은 횟수는 8만 6천~8만 8천 번이었습니다. 100 ms도, 읽기 한 번의 1.2 µs도 QEMU가 만든 값이므로 실제 카드의 성능으로 읽지 않습니다. 여기서 볼 것은 **기다린 시간이 그대로 CPU 시간이 되느냐**입니다.

## 완료를 놓치고 잠드는 틈

이제 며칠에 한 번 나는 timeout입니다. 인터럽트로 기다리는 가장 단순한 코드는 `while (!rx_done) __WFI();`입니다. `WFI`는 인터럽트가 올 때까지 코어를 재우는 명령입니다. 확인한 직후, 잠들기 직전에 DMA가 끝나면 어떻게 될까요?

![DMA가 확인과 WFI 사이에 끝나는 두 경우. 그냥 확인하고 잠들면 핸들러가 먼저 끝나 깨울 것이 없다. 인터럽트를 막고 확인하면 WFI가 바로 깨어나고, 막은 것을 풀 때 핸들러가 돌아 다시 확인할 때 끝난다](/images/blog/modern-recipes/diagrams/part11-08-wakeup-gap.svg)

윗줄에서는 핸들러가 이미 끝났으므로 코어를 깨울 것이 없습니다. SysTick이 돌고 있다면 다음 tick에 깨어나 최대 1 ms 늦을 뿐이라 눈에 띄지 않습니다. 전력을 아끼려고 tick을 멈추면 달라집니다. 다음에 깨어날 때는 이미 timeout이 지난 뒤입니다.

아랫줄은 인터럽트를 막은 채 확인하고 잠듭니다. PRIMASK로 막아 두어도 인터럽트가 들어오면 `WFI`는 깨어나고, 핸들러는 막은 것을 풀 때 실행됩니다(Arm DUI 0553B, "Wakeup from WFI or sleep-on-exit"). 그래서 틈이 사라집니다.

자리가 이것 하나일까요? DMA가 끝나는 시점을 모든 단계 사이에 한 번씩 놓아 봤습니다.

```python title="wait_model.py"
"""Place one DMA interrupt between every pair of steps and see who sleeps through it."""
VARIANTS = {
    "check, sleep":         ["clear", "start", "check", "sleep"],
    "mask, check, sleep":   ["clear", "start", "mask", "check", "sleep", "unmask"],
    "clear after start":    ["start", "clear", "mask", "check", "sleep", "unmask"],
}

def run(steps, when):
    flag = pending = masked = False
    first, loop = steps[:2], steps[2:]
    order = first + loop * 3
    for i in range(len(order) + 1):
        if i == when:
            pending = True                    # the DMA finishes here
        if pending and not masked:
            pending, flag = False, True       # the ISR runs at once
        if i == len(order):
            break
        step = order[i]
        if step == "clear":
            flag = False
        elif step == "mask":
            masked = True
        elif step == "unmask":
            masked = False
        elif step == "check" and flag:
            return "ok"
        elif step == "sleep" and not pending:
            if i < when:
                pending = True                # WFI ends when the DMA finishes
                when = -1
                if not masked:
                    pending, flag = False, True
            else:
                return "asleep"               # already handled, nobody will wake us
    return "ok"

for name, steps in VARIANTS.items():
    order = steps[:2] + steps[2:]
    first = order.index("start") + 1
    bad = [f"{order[i-1]} -> {order[i]}" for i in range(first, len(order))
           if run(steps, i) == "asleep"]
    print(f"{name:20} {'sleeps through it at: ' + ', '.join(bad) if bad else 'never misses'}")
```

```text
$ python3 wait_model.py
check, sleep         sleeps through it at: check -> sleep
mask, check, sleep   never misses
clear after start    sleeps through it at: start -> clear
```

셋째 줄이 또 하나의 틈입니다. 전송을 시작한 **다음에** 완료 표시를 지우면, 그 사이에 끝난 전송의 표시까지 지웁니다. 긴 전송에서는 드물고 짧은 전송에서 더 자주 생깁니다. 이 모델은 전송 하나와 인터럽트 하나만 다룹니다.

Linux에서도 똑같습니다. `reinit_completion()`은 시작 레지스터를 치기 전에 부릅니다. 확인과 잠들기 사이의 틈은 `wait_for_completion_timeout()`이 막아 주므로 직접 신경 쓰지 않아도 됩니다.

## 코드 1 — STM32F407

SPI1 수신 DMA(DMA2 스트림 0, 채널 3)를 시작하고, 멈추고, 두 방법으로 기다리는 파일입니다. SPI 설정과 클록을 만드는 송신 쪽은 빠져 있습니다. SPI는 [1-05](/blog/embedded/modern-recipes/part1-05-spi-hardware), 스트림 설정은 [4-10](/blog/embedded/modern-recipes/part4-10-dma-basics#시작하는-순서)에 있습니다.

```c title="dma_wait.c"
// dma_wait.c - wait for SPI1 RX DMA on STM32F407 (DMA2 stream 0, channel 3)
#include <stdbool.h>
#include <stdint.h>
#include "stm32f4xx.h"

#define S0_ALL (DMA_LIFCR_CTCIF0 | DMA_LIFCR_CHTIF0 | DMA_LIFCR_CTEIF0 | \
                DMA_LIFCR_CDMEIF0 | DMA_LIFCR_CFEIF0)

enum rx_result { RX_OK, RX_ERROR, RX_TIMEOUT };

uint32_t now_ms(void);                          /* advanced by SysTick */

static volatile bool rx_done, rx_error;

void DMA2_Stream0_IRQHandler(void)
{
    uint32_t s = DMA2->LISR;
    DMA2->LIFCR = S0_ALL;
    if (s & DMA_LISR_TEIF0) rx_error = true;
    if (s & DMA_LISR_TCIF0) rx_done = true;
}

void rx_stop(void)
{
    DMA2_Stream0->CR &= ~(DMA_SxCR_EN | DMA_SxCR_TCIE | DMA_SxCR_TEIE);
    while (DMA2_Stream0->CR & DMA_SxCR_EN) {}   /* the last item may still move */
    DMA2->LIFCR = S0_ALL;
    NVIC_ClearPendingIRQ(DMA2_Stream0_IRQn);
    rx_done = rx_error = false;                 /* forget the old transfer */
}

void rx_start(void *buf, uint16_t n, bool use_irq)
{
    rx_stop();                                  /* clears before EN, never after */
    DMA2_Stream0->PAR  = (uint32_t)&SPI1->DR;
    DMA2_Stream0->M0AR = (uint32_t)buf;
    DMA2_Stream0->NDTR = n;
    DMA2_Stream0->FCR  = 0;
    DMA2_Stream0->CR   = (3u << DMA_SxCR_CHSEL_Pos) | DMA_SxCR_MINC |
                         (use_irq ? DMA_SxCR_TCIE | DMA_SxCR_TEIE : 0u);
    DMA2_Stream0->CR  |= DMA_SxCR_EN;
}

enum rx_result rx_wait_poll(uint32_t timeout_ms)
{
    uint32_t start = now_ms();
    for (;;) {
        uint32_t s = DMA2->LISR;
        if (s & DMA_LISR_TEIF0) return RX_ERROR;
        if (s & DMA_LISR_TCIF0) return RX_OK;
        if (now_ms() - start >= timeout_ms) return RX_TIMEOUT;
    }
}

enum rx_result rx_wait_irq(uint32_t timeout_ms)
{
    uint32_t start = now_ms();
    for (;;) {
        __disable_irq();                        /* closes the gap before WFI */
        bool over = rx_done || rx_error;
        bool late = now_ms() - start >= timeout_ms;
        if (!over && !late) {
            __DSB();
            __WFI();                            /* a pending IRQ still wakes it */
        }
        __enable_irq();                         /* the handler runs here */
        __ISB();
        if (over) return rx_error ? RX_ERROR : RX_OK;
        if (late) return RX_TIMEOUT;
    }
}
```

눈여겨볼 곳은 네 군데입니다.

- `rx_start()`는 `rx_stop()`부터 부릅니다. 지우기가 언제나 `EN`보다 앞에 옵니다.
- 핸들러는 플래그를 읽고 확인한 뒤에만 `rx_done`을 세웁니다. 멈추는 도중에 남은 인터럽트가 한 번 더 들어와도 없던 완료를 만들지 않습니다.
- `TEIF`는 전송 오류입니다. 이 비트를 보지 않으면 잘못된 주소를 적었을 때 timeout까지 기다립니다.
- polling에도 timeout이 있습니다. SPI 클록이 나오지 않으면 DMA는 영원히 끝나지 않습니다.

`rx_wait_irq()`를 쓸 수 있는 조건이 둘 있습니다. 첫째, 잠든 코어를 주기적으로 깨울 인터럽트가 있어야 timeout을 확인합니다. 여기서는 SysTick입니다. SysTick을 멈추는 제품이라면 잠든 동안에도 도는 타이머로 깨우고, `now_ms()`도 그 타이머로 셉니다. 둘째, 인터럽트를 이미 막은 구간이나 핸들러 안에서는 부르지 않습니다. 이 함수는 끝에서 `__enable_irq()`로 인터럽트를 열어 버립니다.

부르는 쪽은 길이로 고릅니다. `buf`는 DMA가 닿는 SRAM에 있어야 합니다.

```c
#define POLL_MAX 13u                            /* from your own measurement */

bool irq = n > POLL_MAX;
rx_start(buf, n, irq);
/* start the SPI clock here */
enum rx_result r = irq ? rx_wait_irq(10) : rx_wait_poll(10);
if (r != RX_OK)
    rx_stop();                                  /* buf is not ours until this */
```

> ⚠️ **timeout은 기다리기를 그만뒀다는 뜻이고, DMA가 멈췄다는 뜻이 아닙니다.** `rx_stop()` 없이 돌아가면 `buf`가 지역 변수일 때 이미 다른 함수가 쓰는 스택에 데이터가 들어옵니다. 증상은 전혀 상관없는 곳에서 나타납니다.

`arm-none-eabi-gcc` 16.2.0으로 `-O2 -Wall -Wextra` 경고 없이 빌드했습니다. 기다림과 뒷정리의 순서는 PC에서 레지스터를 흉내 내어 완료, 오류, timeout, 늦게 온 완료를 넣어 시험했습니다. 보드에서는 돌리지 않았습니다.

## 코드 2 — Linux 드라이버

같은 규칙을 커널 함수로 옮깁니다. 핸들러는 장치의 인터럽트를 끄고(ack) `complete()`만 부릅니다. 구조체 선언과 `probe()`는 생략했습니다.

```c
static irqreturn_t edu_isr(int irq, void *data)
{
	struct edu_dma *e = data;
	u32 st = readl(e->bar + EDU_IRQ_STATUS);

	if (!st)
		return IRQ_NONE;                 /* shared line: not ours */
	writel(st, e->bar + EDU_IRQ_ACK);
	complete(&e->done);
	return IRQ_HANDLED;
}
```

전송을 걸고 기다리는 쪽입니다.

```c
static int edu_dma_run(struct edu_dma *e, u64 src, u64 dst, u32 len, bool sleep)
{
	u64 cmd;

	reinit_completion(&e->done);             /* before RUN, never after */
	writeq(src, e->bar + EDU_DMA_SRC);
	writeq(dst, e->bar + EDU_DMA_DST);
	writeq(len, e->bar + EDU_DMA_CNT);
	writeq(EDU_DMA_RUN | (sleep ? EDU_DMA_IRQ : 0), e->bar + EDU_DMA_CMD);

	if (!sleep)                              /* edu always takes 100 ms */
		return readq_poll_timeout_atomic(e->bar + EDU_DMA_CMD, cmd,
						 !(cmd & EDU_DMA_RUN), 0, 200000);

	if (wait_for_completion_timeout(&e->done, msecs_to_jiffies(1000)))
		return 0;

	if (readq(e->bar + EDU_DMA_CMD) & EDU_DMA_RUN)
		return -ETIMEDOUT;               /* still running: stop it first */
	dev_warn(e->dev, "DMA finished but its interrupt never came\n");
	writel(readl(e->bar + EDU_IRQ_STATUS), e->bar + EDU_IRQ_ACK);
	return 0;
}
```

들여다보는 쪽의 제한이 200 ms인 것은 edu가 언제나 100 ms를 쓰기 때문입니다. 실제 장치에서는 계산한 전송 시간보다 조금 길게 잡습니다. 그 값이 몇십 µs를 넘는다면 들여다볼 전송이 아닙니다.

timeout 뒤에 장치의 상태를 한 번 더 읽는 것이 요점입니다. 같은 timeout이라도 고칠 곳이 다르기 때문입니다.

| timeout 뒤에 읽은 상태 | 뜻 | 볼 곳 |
|---|---|---|
| 아직 실행 중 | 장치가 끝내지 못함 | 시작 순서, 주소, 장치의 클록. 버퍼는 장치를 멈춘 뒤에 풂 |
| 끝났음 | 데이터는 왔고 인터럽트만 오지 않음 | `/proc/interrupts`의 숫자. 늘지 않으면 인터럽트 허용 비트와 Bus Master([11-03](/blog/embedded/modern-recipes/part11-03-pcie-bar#dma는-끝났다는데-버퍼가-그대로일-때)), 늘었으면 핸들러 |
| `0xffffffff` | 장치가 대답하지 않음 | [11-03의 진단 순서](/blog/embedded/modern-recipes/part11-03-pcie-bar#0xffffffff의-이유를-드라이버가-말하게-합니다) |

도입의 "데이터는 다 왔는데 timeout"은 둘째 줄입니다. 경고를 남기고 성공으로 처리하면 서비스는 이어지고, 로그에 원인을 찾을 단서가 남습니다. 경고 없이 넘어가면 전송마다 1초씩 느린 장치가 됩니다.

코드는 `0xffffffff`를 따로 가르지 않으므로 RUN 비트가 켜진 것으로 보고 `-ETIMEDOUT`을 돌려줍니다. 이 함수는 v6.12에 맞춰 컴파일하고 PC의 흉내 장치로 네 경우를 시험했습니다. VM에서는 돌리지 않았습니다.

완료했다는 표시가 데이터가 맞다는 보장은 아닙니다. 첫 시험에서는 [11-03의 왕복 비교](/blog/embedded/modern-recipes/part11-03-pcie-bar#0이-아닌-값으로-채우고-시작합니다)로 버퍼 전체를 봅니다.

## 완료가 쏟아지면 링으로 받습니다

전송 하나를 기다리는 이야기는 여기까지입니다. 초당 수십만 건이 끝나는 장치에서는 전송마다 5 µs를 쓸 수 없습니다. 20만 건이면 CPU 하나가 꽉 찹니다. 그래서 장치가 결과를 호스트 메모리의 링에 적고, CPU는 한 번 깨어날 때 여러 개를 거둡니다. 레지스터를 읽지 않아도 되는 것도 이득입니다.

칸이 새로 쓰였는지는 칸 안의 표시로 압니다. NVMe는 바퀴마다 뒤집히는 phase bit을, 많은 NIC는 DD(Descriptor Done) 비트를 씁니다. 링을 만드는 법과 phase의 동작은 [앞 편](/blog/embedded/modern-recipes/part11-07-cq-sq)에 있습니다. 여기서는 읽는 순서 하나만 봅니다.

### phase를 본 뒤 payload를 읽을 때 barrier가 필요한 이유

코드에 "표시를 확인하고, 나머지를 읽는다"고 적어도 CPU는 두 읽기의 순서를 바꿀 수 있습니다. 나머지를 먼저 읽고 표시를 나중에 읽으면, 새 표시와 함께 지난 바퀴의 값을 얻습니다.

장치 대신 스레드가 링을 채우게 하고 세어 봤습니다. `fence=1`은 두 읽기 사이에 순서를 지키게 하는 명령을 넣은 것입니다. 전체 코드는 [뒤에](#실험-코드) 있습니다.

```bash
cc -std=c11 -O2 -Wall -Wextra -o cq_ring cq_ring.c -lpthread
for i in 1 2 3; do ./cq_ring 0; ./cq_ring 1; done
```

```text
fence=0 entries=200000000 stale=114867
fence=1 entries=200000000 stale=0
fence=0 entries=200000000 stale=127857
fence=1 entries=200000000 stale=0
fence=0 entries=200000000 stale=126983
fence=1 entries=200000000 stale=0
```

Apple M2 Pro에서 2억 개 가운데 12만 개쯤이 옛값이었습니다. 만 번에 여섯 번꼴이라 짧은 시험은 통과합니다. 장치가 아니라 CPU 스레드가 쓴 링이므로 실제 카드에서 몇 번 나올지는 이 숫자로 알 수 없습니다. 읽는 쪽 CPU가 순서를 바꾼다는 점은 같습니다. x86 PC에서 0이 나왔다고 안심할 수도 없습니다. x86은 읽기끼리의 순서를 지켜 주므로 커널의 `dma_rmb()`도 컴파일러만 막습니다([`barrier.h`](https://github.com/torvalds/linux/blob/v6.12/arch/x86/include/asm/barrier.h)). 같은 코드를 Arm으로 옮기면 그때 드러납니다.

Linux에서 이 자리에 쓰는 것이 `dma_rmb()`입니다. arm64에서는 `dmb oshld` 명령이 됩니다([`barrier.h`](https://github.com/torvalds/linux/blob/v6.12/arch/arm64/include/asm/barrier.h#L65)). Intel NIC 드라이버 e1000e의 수신 함수가 좋은 본보기입니다. 길게 이어지는 처리를 빼고 뼈대만 옮깁니다([`netdev.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/net/ethernet/intel/e1000e/netdev.c#L914)의 `e1000_clean_rx_irq()`).

```c
while (staterr & E1000_RXD_STAT_DD) {        /* device is done with this slot */
	if (*work_done >= work_to_do)
		break;                               /* budget used up */
	(*work_done)++;
	dma_rmb();                               /* DD first, then the rest */
	/* ... read length, hand the buffer to the stack, refill ... */
	staterr = le32_to_cpu(next_rxd->wb.upper.status_error);
}
```

거둔 칸은 장치에 돌려줘야 합니다. 잊으면 링이 찬 뒤 완료가 더 오지 않습니다. 몇 개에서 멈추는지로 원인을 찾는 법은 [앞 편의 고장 실험](/blog/embedded/modern-recipes/part11-07-cq-sq#한-줄씩-망가뜨려-봅니다)에 있습니다.

### 바쁠 때는 poll, 한가할 때는 IRQ

링이 있어도 처음의 질문은 남습니다. 완료가 이어지는 동안은 들여다보는 편이 싸고, 끊기면 잠드는 편이 쌉니다. Linux 네트워크 드라이버는 둘을 오갑니다. 이 구조를 NAPI라고 합니다. 인터럽트가 오면 장치의 인터럽트를 막고 poll 함수를 예약합니다. poll 함수의 뼈대는 이렇습니다.

```c
static int my_napi_poll(struct napi_struct *napi, int budget)
{
	struct my_queue *q = container_of(napi, struct my_queue, napi);
	int done;

	if (budget == 0)
		return 0;                       /* RX must not run with budget 0 */
	done = my_reap_rx(q, budget);           /* at most budget packets */
	if (done < budget && napi_complete_done(napi, done))
		my_unmask_rx_irq(q);            /* idle again: back to IRQ */
	return done;                            /* == budget: poll me again */
}
```

`budget`은 한 번에 거둘 개수이고 기본값은 [64](https://github.com/torvalds/linux/blob/v6.12/include/linux/netdevice.h#L2620)입니다. 다 거두고도 남았을 때만 인터럽트를 다시 엽니다([`napi.rst`](https://github.com/torvalds/linux/blob/v6.12/Documentation/networking/napi.rst)). e1000e의 [`e1000e_poll()`](https://github.com/torvalds/linux/blob/v6.12/drivers/net/ethernet/intel/e1000e/netdev.c#L2658)이 이 형태입니다.

여기에도 확인과 잠들기 사이의 틈이 있습니다. 링이 빈 것을 보고 인터럽트를 여는 사이에 온 완료입니다. 막혀 있던 동안의 인터럽트를 장치가 기억했다가 열 때 걸어 주면 괜찮고, 그렇지 않으면 연 다음 링을 한 번 더 봐야 합니다. 두 경우를 나눠 센 실험은 [PE 3-06](/blog/embedded/performance-engineering/part3-06-interrupt-storm#인터럽트를-다시-열-때-한-건을-놓칠-수-있다)에 있습니다.

### 장치가 인터럽트를 모으게 하기

몇 개가 끝나거나 몇 µs가 지날 때까지 인터럽트를 미루는 기능도 있습니다. Linux에서는 `ethtool -C`로 정합니다. 지원하는지는 해 봐야 압니다. 같은 VM의 e1000e(`enp0s5`)와 virtio-net(`enp0s1`)입니다.

```text
$ ethtool -C enp0s5 rx-usecs 64
$ ethtool -c enp0s5 | grep '^rx-usecs:'
rx-usecs:	64
$ ethtool -C enp0s1 rx-usecs 64 rx-frames 32
netlink error: Operation not supported
```

값을 크게 하면 인터럽트는 줄고 첫 패킷은 그만큼 기다릴 수 있습니다. e1000e는 10~10000 µs를 받습니다([`e1000.h`](https://github.com/torvalds/linux/blob/v6.12/drivers/net/ethernet/intel/e1000e/e1000.h#L55)). 그보다 작은 0, 1, 3, 4는 시간이 아니라 동작 방식의 번호입니다([`e1000e.rst`](https://github.com/torvalds/linux/blob/v6.12/Documentation/networking/device_drivers/ethernet/intel/e1000e.rst)). 기본값 3을 3 µs로 읽지 않습니다.

## 끝이 없는 전송 — 원형 버퍼

UART 수신처럼 끝을 정하지 않은 전송은 버퍼를 고리로 돌립니다. 완료 대신 절반을 채웠을 때와 끝까지 채웠을 때 알림을 받습니다. ST HAL에서는 콜백 두 개입니다.

```c
hdma_usart2_rx.Init.Mode = DMA_CIRCULAR;       /* set before HAL_DMA_Init() */
/* ... */
HAL_UART_Receive_DMA(&huart2, rx_buf, 4096);

void HAL_UART_RxHalfCpltCallback(UART_HandleTypeDef *h)
{
    if (h == &huart2) notify_rx_half(0, 2048);     /* first half is ready */
}

void HAL_UART_RxCpltCallback(UART_HandleTypeDef *h)
{
    if (h == &huart2) notify_rx_half(2048, 2048);  /* second half is ready */
}
```

1 Mbps라면 바이트마다 초당 100,000번 걸릴 인터럽트가 100,000 ÷ 2,048 = 약 49번으로 줄어듭니다. 대신 마감이 생깁니다. 알림을 받은 절반은 DMA가 한 바퀴를 돌아 다시 쓰기 전, 여기서는 20.5 ms 안에 비워야 합니다. 절반보다 짧은 메시지는 알림이 오지 않는 문제와, 마감을 넘긴 것을 알아차리는 코드는 [4-10](/blog/embedded/modern-recipes/part4-10-dma-basics#규칙이-깨지는-네-경우)에 있습니다.

## 실험 코드

<details>
<summary>cq_ring.c — phase와 payload의 읽는 순서</summary>

```c title="cq_ring.c"
/* cq_ring.c - a thread plays the device: payload first, then the phase bit */
#include <pthread.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>

#define SLOTS 256u

static struct { _Atomic uint64_t payload; _Atomic uint32_t phase; } cq[SLOTS];
static _Atomic uint64_t head_db;                     /* slots the host gave back */
static uint64_t total;

static void *device(void *arg)
{
    (void)arg;
    for (uint64_t n = 0; n < total; n++) {
        while (n - atomic_load_explicit(&head_db, memory_order_acquire) >= SLOTS)
            ;                                        /* ring full */
        uint32_t i = n % SLOTS;
        atomic_store_explicit(&cq[i].payload, n, memory_order_relaxed);
        atomic_store_explicit(&cq[i].phase, !((n / SLOTS) & 1), memory_order_release);
    }
    return NULL;
}

int main(int argc, char **argv)
{
    int fence = argc > 1 && atoi(argv[1]);
    uint64_t stale = 0;
    pthread_t t;

    total = argc > 2 ? strtoull(argv[2], NULL, 0) : 200000000;
    if (pthread_create(&t, NULL, device, NULL))
        return 1;
    for (uint64_t n = 0; n < total; n++) {
        uint32_t i = n % SLOTS, want = !((n / SLOTS) & 1);
        while (atomic_load_explicit(&cq[i].phase, memory_order_relaxed) != want)
            ;                                        /* not written yet */
        if (fence)
            atomic_thread_fence(memory_order_acquire);   /* dma_rmb() stand-in */
        else
            atomic_signal_fence(memory_order_seq_cst);   /* stops the compiler only */
        if (atomic_load_explicit(&cq[i].payload, memory_order_relaxed) != n)
            stale++;
        atomic_store_explicit(&head_db, n + 1, memory_order_release);
    }
    pthread_join(t, NULL);
    printf("fence=%d entries=%llu stale=%llu\n", fence,
           (unsigned long long)total, (unsigned long long)stale);
    return 0;
}
```

</details>

## 정리

| 상황 | 고를 방법 |
|---|---|
| 걸리는 시간을 알고, 인터럽트 비용보다 짧음 | polling. timeout은 둠 |
| 더 길거나 언제 끝날지 모름 | 인터럽트와 timeout |
| 완료가 이어짐 | 완료 링을 poll로 거두고, 비면 인터럽트로 돌아감 |
| 끝이 없음 | 원형 버퍼와 절반, 전체 알림 |

- 완료 표시는 시작하기 전에 지웁니다. 확인하고 잠드는 사이는 인터럽트를 막아 틈을 없앱니다.
- timeout이 나면 장치의 상태를 읽습니다. 끝나 있으면 인터럽트 쪽을, 실행 중이면 장치 쪽을 봅니다.
- 장치를 멈추기 전에는 버퍼를 다시 쓰지 않습니다.
- 링에서는 표시를 확인하고, `dma_rmb()`를 두고, 나머지를 읽습니다.

## 다음 편

[11-09: PCIe Streaming](/blog/embedded/modern-recipes/part11-09-pcie-streaming)에서는 완료 링과 인터럽트 묶기를 PCIe 캡처 카드에 적용해, 링크 속도만큼 받으려면 무엇부터 고쳐야 하는지 계산합니다.

## 관련 항목

- [11-07: CQ·SQ](/blog/embedded/modern-recipes/part11-07-cq-sq) — 앞 편. 완료 링을 직접 만들고 망가뜨려 봅니다
- [8-04: DMA Allocator](/blog/embedded/modern-recipes/part8-04-dma-allocator) — 완료를 확인한 뒤 버퍼를 CPU가 읽을 수 있게 돌려받는 순서
- [PE 3-06: Interrupt Storm](/blog/embedded/performance-engineering/part3-06-interrupt-storm) — 인터럽트가 너무 많을 때 무너지는 지점의 계산
