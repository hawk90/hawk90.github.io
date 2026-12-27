---
title: "UART 하드웨어 동작 분석 — Baud Rate·Framing·FIFO"
slug: "embedded/modern-recipes/part1-04-uart-hardware"
date: 2026-04-10T09:04:00
description: "크리스털 없는 STM32H743 보드로 UART 통신을 해도 되는지 계산으로 답합니다. 수신기가 비트를 읽는 자리에서 오차 한도가 나오는 이유, 연달아 보낼 때만 깨지는 이유, FE와 ORE로 원인을 가르는 법, 16칸 FIFO의 임계값을 정하는 법을 다룹니다."
series: "Modern Embedded Recipes"
seriesOrder: 4
tags: [recipes, uart, hw-basics]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **"UART 수신기는 start 비트에서 한 번 시계를 맞추고 stop 비트까지 자기 클록만 믿고 읽습니다. 그래서 두 보드의 속도 차이가 한 글자 안에서 비트 반 개보다 적게 쌓여야 합니다."**

## 어떤 상황에서 쓰나

STM32H743 보드에서 부품값을 아끼려고 크리스털을 뺐습니다. 클록은 칩 안의 RC 발진기인 HSI로 만듭니다. 책상 위에서 PC와 115200 baud로 잘 통신했습니다. 그런데 같은 보드 두 장을 서로 연결해 뜨거운 기계 옆에 두었더니, 1초에 한 글자씩 보내는 생존 신호는 늘 맞는데 이어서 쏟아내는 로그에서는 글자가 깨집니다.

이 글은 이 보드를 끝까지 따라가며 세 가지에 답합니다.

- 내부 RC로 통신해도 되는가? 어떤 조건까지 되는가?
- 왜 한 글자씩 보내면 되고 이어서 보내면 깨지는가?
- 속도를 올리면 FIFO(받은 글자를 모아 두는 하드웨어 버퍼)를 어떻게 설정해야 글자를 놓치지 않는가?

[1-02](/blog/embedded/modern-recipes/part1-02-clock-timing)는 STM32F407로 오차가 어디서 생기는지 봤습니다. 이번에는 HSI의 온도 범위가 통신이 될 만큼 좁고 FIFO도 있는 STM32H743을 씁니다. 레지스터를 읽고 쓸 줄 알면 충분합니다.

## 한 글자의 모양

![8N1 프레임. 쉬는 선은 1이고, start 비트 0 다음에 데이터 8비트가 LSB부터 나오고 stop 비트 1로 끝난다](/images/blog/modern-recipes/diagrams/part1-04-uart-frame-8n1.svg)

8N1은 데이터 8비트, 패리티 없음, stop 1비트입니다. start 비트까지 더하면 한 글자가 10비트입니다. 데이터는 가장 낮은 비트(LSB)부터 나갑니다. 패리티를 붙인 8E1과 8O1은 11비트입니다.

STM32에서는 패리티가 데이터 자리 하나를 차지합니다. 그래서 8E1을 쓰려면 `CR1`의 `PCE`를 켜면서 `M`도 01(9비트)로 올립니다. `M`을 그대로 두면 데이터가 7비트로 줄어 상대와 맞지 않습니다.

클록 선은 없습니다. 수신기가 시간을 맞출 기회는 start 비트가 1에서 0으로 떨어지는 순간뿐입니다.

## 수신기는 어디를 읽나

수신기는 비트 하나를 16조각으로 나눠 셉니다(`OVER8` = 0). 떨어지는 순간을 본 뒤 먼저 그것이 진짜 start 비트인지 확인합니다.

![비트 하나를 16개로 나눈 start 비트. 3, 5, 7번째 표본과 8, 9, 10번째 표본의 두 묶음에서 각각 둘 이상이 0이어야 start 비트로 받는다](/images/blog/modern-recipes/diagrams/part1-04-uart-oversampling.svg)

데이터 비트와 stop 비트는 가운데의 8, 9, 10번째 표본을 읽어 많은 쪽을 값으로 씁니다. 세 값이 갈리면 `NE`(noise) 플래그가 섭니다. stop 비트 자리가 1이 아니면 `FE`(framing error)가 섭니다.

여기서 오차의 한도가 나옵니다. 두 보드의 속도가 다르면 읽는 자리가 비트마다 조금씩 밀리고, 가장 많이 밀리는 곳은 마지막인 stop 비트입니다.

![속도가 같으면 표본 셋이 모든 비트의 가운데에 있다. 보내는 쪽이 5% 빠르면 비트마다 어긋남이 쌓여 stop 비트에서는 마지막 두 표본이 다음 글자로 넘어간다](/images/blog/modern-recipes/diagrams/part1-04-sample-drift.svg)

stop 비트의 가운데는 시작에서 9.5비트 떨어져 있습니다. 여기서 반 비트를 벗어나면 이웃 비트를 읽으므로 한도는 어림잡아 0.5 ÷ 9.5 = 5.3%입니다. 실제로는 표본이 셋이고 시작을 알아차리는 데도 최대 1/16비트가 늦으므로 더 작습니다. ST가 보장하는 값은 다음과 같습니다(RM0433 48.5.8절, `OVER8` = 0).

| 형식 | `BRR`의 아래 4비트 | `ONEBIT` = 0 | `ONEBIT` = 1 |
|---|---|---:|---:|
| 8N1 (10비트) | 0이 아님 | **3.33%** | 3.88% |
| 8N1 (10비트) | 0 | 3.75% | 4.375% |
| 8E1, 8O1 (11비트) | 0이 아님 | **3.03%** | 3.53% |
| 8E1, 8O1 (11비트) | 0 | 3.41% | 3.97% |

글자가 길수록 더 많이 쌓이므로 한도가 작습니다. `ONEBIT`를 1로 두면 가운데 표본 하나만 봐서 한도가 늘지만, 잡음을 다수결로 거르지 못합니다. 8조각으로 나누는 `OVER8` = 1은 8N1에서 2%까지 줄어듭니다.

## 연달아 보낼 때만 깨지는 이유

그림의 아래쪽을 다시 봅니다. 읽는 자리가 stop 비트를 지나쳤을 때 거기에 무엇이 있을까요? 바로 다음 글자가 이어지면 그 글자의 start 비트인 0이 있습니다. 다음 글자가 없으면 쉬는 선의 1이 있으므로 아무 일도 없습니다.

위의 읽는 규칙을 그대로 옮긴 모델로 확인합니다. `T=25.0` 줄을 80글자만큼 보내되, 한 번은 빈틈없이, 한 번은 글자마다 1비트를 쉬며 보냅니다.

```python title="uart_rx.py"
MSG = b"T=25.0\r\n"

def level(t, gap, count):
    """RX level at time t, counted in transmitter bits from the first start bit."""
    if t < 0 or t >= count * (10 + gap):
        return 1                        # idle line
    n, bit = divmod(t, 10 + gap)
    if bit < 1:
        return 0                        # start bit
    if bit < 9:
        return MSG[int(n) % len(MSG)] >> int(bit - 1) & 1   # D0 first
    return 1                            # stop bit, then the pause

def receive(error, gap, count, phase):
    """error = how much faster the transmitter is than the receiver (0.03 = 3%)."""
    step = (1 + error) / 16             # one receiver sample, in transmitter bits
    at = lambda i: level((i + phase) * step - 1, gap, count)
    k, out, framing = 0, [], 0
    while k * step - 1 < count * (10 + gap):
        if not (at(k) == 1 and at(k + 1) == 0):
            k += 1                      # wait for a falling edge
            continue
        k += 1                          # sample 1 of the start bit
        bits = [sum(at(k + 16 * b + s) for s in (7, 8, 9)) >= 2 for b in range(10)]
        out.append(sum(bits[1 + i] << i for i in range(8)))
        framing += not bits[9]          # the stop bit was read as 0
        k += 16 * 9 + 9                 # sample 10 of the stop bit
    return bytes(out), framing

def verdict(error, gap, count=80, phases=16):
    want = (MSG * count)[:count]
    runs = [receive(error, gap, count, p / phases) for p in range(phases)]
    return ("ok " if all(got == want for got, _ in runs) else "BAD",
            sum(f for _, f in runs))

if __name__ == "__main__":
    print(" error   back to back   1 bit pause     (BAD: a wrong byte, FE: framing errors)")
    for percent in (-6, -5, -4, -3.33, 0, 3.33, 4, 5, 6):
        a, b = verdict(percent / 100, 0), verdict(percent / 100, 1)
        print(f"{percent:+5.2f}%   {a[0]} FE {a[1]:4}    {b[0]} FE {b[1]:4}")
    print(receive(0.045, 0, 16, 0.3)[0])
    print(receive(0.045, 1, 16, 0.3)[0])
```

`python3 uart_rx.py`의 출력입니다. `FE`는 시작 시점을 16가지로 바꿔 보낸 1,280글자 가운데 `FE`가 선 개수입니다.

```text
 error   back to back   1 bit pause     (BAD: a wrong byte, FE: framing errors)
-6.00%   BAD FE 1280    BAD FE 1280
-5.00%   ok  FE    0    ok  FE    0
-4.00%   ok  FE    0    ok  FE    0
-3.33%   ok  FE    0    ok  FE    0
+0.00%   ok  FE    0    ok  FE    0
+3.33%   ok  FE    0    ok  FE    0
+4.00%   BAD FE  378    ok  FE    0
+5.00%   BAD FE  511    ok  FE    0
+6.00%   BAD FE  608    BAD FE    0
b'TO\xa6\x93\tj\nU\x925\tj\n'
b'T=25.0\r\nT=25.0\r\n'
```

보내는 쪽이 4% 빠르면 빈틈없이 보낼 때만 깨집니다. 마지막 두 줄은 4.5%에서 받은 내용입니다. 첫 글자 `T`는 맞았는데 뒤가 무너졌습니다. stop 비트 자리에서 이미 다음 start 비트에 들어가 버려, 그 글자의 중간에서 떨어지는 곳을 시작으로 잘못 잡기 때문입니다. **한 글자씩 보내면 멀쩡하고 로그를 쏟으면 깨지는** 증상이 이것입니다.

가르는 것은 메시지의 길이가 아니라 **글자 사이의 틈**입니다. 같은 모델로 짧은 메시지를 보내며 시작 시점을 64가지로 바꿔 봤습니다. 온전히 받은 횟수입니다.

| 메시지 | 4% 빠름, 빈틈없이 | 4.5% 빠름, 빈틈없이 | 둘 다, 1비트씩 쉬며 |
|---:|---:|---:|---:|
| 1글자 | 64 | 64 | 64 |
| 2글자 | 54 | 7 | 64 |
| 4글자 | 35 | 0 | 64 |
| 8글자 | 0 | 0 | 64 |

네 글자짜리 명령도 이어서 보내면 깨집니다. 짧은 명령 몇 번이 통과했다고 안심할 수 없습니다. 한도인 3.33%에서는 여덟 글자를 빈틈없이 보내도 64번 모두 온전했습니다.

보내는 쪽이 느릴 때는 다릅니다. −6%에서는 쉬어도 모든 글자에 `FE`가 섭니다. stop 비트 자리에서 아직 마지막 데이터 비트를 읽는데, ASCII 글자는 그 비트가 늘 0입니다.

이 모델은 읽는 규칙만 옮긴 것입니다. 깨지기 시작하는 값은 표의 3.33%보다 조금 크게 나오며, 잡음과 신호의 기울기가 들어가지 않습니다. 설계에는 표의 값을 씁니다.

## 내부 RC로 통신해도 되나

표의 한도 안에 다음이 모두 들어가야 합니다. 보내는 쪽 클록의 오차, 받는 쪽 클록의 오차, `BRR`을 정수로 만들며 생긴 오차, 선로와 트랜시버가 신호의 폭을 바꾸는 오차입니다.

### 발진기의 오차

HSI의 데이터시트 값입니다(DS12110 Rev 11 Table 37).

| 항목 | 조건 | 최소 | 최대 |
|---|---|---:|---:|
| 주파수 | 3.3 V, 30 °C | 63.7 MHz (−0.47%) | 64.3 MHz (+0.47%) |
| 온도에 따른 변화 | −20~105 °C | −1% | +1% |
| 온도에 따른 변화 | −40 °C~최고 온도 | −2% | +1% |
| 전압에 따른 변화 | 1.62~3.6 V | −0.12% | +0.03% |

온도는 공기가 아니라 칩 내부의 온도(T_J)입니다. 가장 나쁜 경우를 보려고 셋을 같은 방향으로 더합니다. −20~105 °C에서는 −1.59~+1.50%, 전체 온도에서는 −2.59~+1.50%입니다. 데이터시트는 온도에 따른 변화에 30 °C에서의 편차 ±0.47%가 이미 들어 있는지 밝히지 않습니다. 여기서는 들어 있지 않다고 보고 큰 쪽으로 계산합니다.

### BRR의 오차

`BRR`은 커널 클록을 baud로 나눈 값입니다. 커널 클록은 USART가 비트의 길이를 재는 클록으로, STM32H7에서는 레지스터를 읽고 쓰는 버스 클록과 따로 고릅니다. 이 글에서는 HSI를 넣습니다. 버리지 말고 반올림합니다. 64 MHz에서는 이렇게 됩니다.

| baud | `BRR` | 실제 속도의 오차 |
|---:|---:|---:|
| 9600 | 6667 | −0.005% |
| 115200 | 556 | −0.08% |
| 921600 | 69 | +0.64% |
| 3000000 | 21 | +1.59% |

빠를수록 `BRR`이 작아져 오차가 커집니다. 3 Mbaud에서는 클록이 정확해도 한도의 절반 가까이를 여기서 씁니다. 반대로 두 보드가 같은 클록과 같은 `BRR`을 쓰면 둘이 같은 만큼 틀리므로 이 오차는 서로 지워집니다.

### 판정

115200 baud, `ONEBIT` = 0입니다. 선로의 오차는 0, PC 쪽 변환기는 정확하다고 놓고 더했습니다.

| 연결 | 칩 온도 | 속도 차이의 합 | 8N1 (3.33%) | 8E1 (3.03%) |
|---|---|---:|---|---|
| HSI 보드 ↔ PC | 전체 | 2.67% | 됨, 0.66%p 남음 | 됨, 0.36%p 남음 |
| HSI 보드 ↔ HSI 보드 | −20~105 °C | 3.09% | 됨, 0.24%p 남음 | **안 됨** |
| HSI 보드 ↔ HSI 보드 | 전체 | 4.09% | **안 됨** | **안 됨** |

단순히 더하지 않고 두 속도의 비를 정확히 구하면 2.74%, 3.14%, 4.20%가 되지만 판정은 모두 같습니다.

처음의 보드가 어느 줄인지는 칩 온도가 정합니다. 105 °C를 넘었다면 마지막 줄이라 8N1도 보장되지 않습니다. PC와는 되고 두 장끼리는 안 되는 까닭이 여기 있습니다. 105 °C를 넘지 않았다면 둘째 줄이라 8N1은 되어야 하므로, 다른 원인이 있는지 [비트 폭부터](#글자가-깨질-때-fe와-ore로-가르기) 잽니다.

30 °C의 편차가 온도 변화에 이미 들어 있다면 판정이 바뀝니다. 두 HSI 보드의 차이는 −20~105 °C에서 2.15%, 전체 온도에서 3.15%입니다. 그러면 8N1은 전체 온도에서도 0.18%p를 남기고 되고, 8E1은 −20~105 °C에서만 됩니다. 어느 쪽인지 데이터시트로는 알 수 없으므로 설계에는 표의 큰 값을 씁니다.

표에서 '안 됨'은 **보장할 수 없다**는 뜻입니다. 두 칩의 오차가 우연히 같은 쪽이면 잘 통신합니다. 그래서 책상 위의 두 장이 된다고 해서 양산품이 되는 것은 아닙니다. '됨'도 남은 여유 안에 선로의 오차와 상대편의 오차가 들어갈 때만 맞습니다. 0.24%p는 긴 선이나 절연 소자를 하나 넣으면 사라질 수 있습니다.

### 안 될 때 무엇을 바꾸나

| 방법 | 효과 | 치르는 값 |
|---|---|---|
| 한쪽에 크리스털을 단다 | 4.09% → 2.67% | 부품과 면적 |
| 패리티를 빼고 CRC로 검사한다 | 한도 3.03% → 3.33% | 프로토콜 변경 |
| `ONEBIT` = 1 | 한도 3.33% → 3.88% | 잡음에 약해짐. 4.09%는 여전히 안 됨 |
| 자동 baud 감지(`ABREN`) | 상대의 속도에 맞춰 `BRR`을 정함 | 정해진 첫 글자가 필요. 그 뒤 온도가 변하면 다시 맞춰야 함 |
| 보내는 쪽을 stop 2비트로 | 모델의 '1비트 쉬기'와 같음 | 10% 느려짐. ST의 한도 표는 그대로이므로 응급 처치로만 |

**baud를 낮추는 것은 HSI의 오차에 도움이 되지 않습니다.** 오차가 비율이라 9600 baud에서도 4.09%는 4.09%입니다. 낮춰서 줄어드는 것은 `BRR`의 오차와 선로의 오차입니다. 속도를 낮췄더니 나아졌다면 원인은 발진기가 아니라 그쪽입니다.

## FIFO로 놓치지 않기

오차를 해결한 뒤 921600 baud로 올렸다고 합시다. 한 글자가 10.85 µs마다 들어옵니다. FIFO가 없으면 그 안에 매번 읽어야 합니다. STM32H7의 USART에는 받는 쪽과 보내는 쪽에 각각 16칸짜리 FIFO가 있어서, 몇 칸이 찼을 때 인터럽트를 낼지 고를 수 있습니다.

임계값은 양쪽을 함께 봅니다. 높이면 인터럽트가 줄지만, 인터럽트가 난 뒤 넘치기까지의 여유도 줄어듭니다. 921600 baud, 8N1로 계산한 값입니다.

| `RXFTCFG` | 임계값 | 인터럽트 간격 | 16글자가 찰 때까지 |
|---|---:|---:|---:|
| 001 | 4칸 | 43.4 µs | 130.2 µs |
| 010 | 8칸 | 86.8 µs | 86.8 µs |
| 100 | 14칸 | 151.9 µs | 21.7 µs |

실제로 넘치는 것은 그보다 두 글자, 21.7 µs 뒤입니다. 17번째 글자까지는 들어갈 자리가 있고 18번째를 받은 뒤에 `ORE`가 섭니다(RM0433의 `RXFT` 설명). 이 두 글자는 여유로 남겨 둡니다. 오른쪽 칸이 USART 인터럽트가 가장 오래 막히는 시간보다 커야 합니다. 다른 ISR이 50 µs를 쓸 수 있다면 14칸은 고를 수 없습니다. 모르겠으면 가운데인 8칸에서 시작합니다.

### 남은 꼬리

13글자가 오면 8글자에서 인터럽트가 나고 5글자는 FIFO에 남습니다. 임계값에 못 미치므로 다음 글자가 올 때까지 아무도 깨워 주지 않습니다. receiver timeout이 이 꼬리를 처리합니다. 선이 `RTOR`에 적은 비트 수보다 오래 조용하면 `RTOF`가 서고 인터럽트가 납니다.

```c title="usart1_fifo.c"
#include "stm32h7xx.h"

void rx_push(uint8_t byte);             /* your ring buffer */
void rx_message_end(void);

volatile uint32_t rx_framing, rx_overrun;

/* Before the call: HSI is on, and the pins are in their USART1 alternate function. */
void usart1_init(uint32_t baud)
{
    const uint32_t ker_ck = 64000000U;                      /* HSI, not divided */

    RCC->D2CCIP2R = (RCC->D2CCIP2R & ~RCC_D2CCIP2R_USART16SEL)
                  | (3U << RCC_D2CCIP2R_USART16SEL_Pos);    /* 011: hsi_ker_ck */
    RCC->APB2ENR |= RCC_APB2ENR_USART1EN;
    (void)RCC->APB2ENR;

    USART1->CR1 = 0;                                        /* UE = 0, 8N1, OVER8 = 0 */
    USART1->PRESC = 0;
    USART1->BRR = (ker_ck + baud / 2U) / baud;              /* rounded */
    USART1->RTOR = 20U;                                     /* 2 characters of 8N1 */
    USART1->CR2 = USART_CR2_RTOEN;                          /* 1 stop bit */
    USART1->CR3 = (2U << USART_CR3_RXFTCFG_Pos)             /* 010: 8 of 16 */
                | USART_CR3_RXFTIE;                         /* OVRDIS stays 0 */
    USART1->CR1 = USART_CR1_FIFOEN | USART_CR1_RTOIE | USART_CR1_TE | USART_CR1_RE;
    USART1->CR1 |= USART_CR1_UE;
    NVIC_EnableIRQ(USART1_IRQn);
}

void USART1_IRQHandler(void)
{
    uint32_t isr = USART1->ISR;
    uint32_t message_end = isr & USART_ISR_RTOF;

    while (isr & USART_ISR_RXNE_RXFNE) {
        if (isr & USART_ISR_FE) {                           /* belongs to this byte */
            USART1->ICR = USART_ICR_FECF;
            rx_framing++;
        }
        rx_push((uint8_t)USART1->RDR);
        isr = USART1->ISR;
    }
    if (isr & USART_ISR_ORE) {
        USART1->ICR = USART_ICR_ORECF;
        rx_overrun++;
    }
    if (message_end) {
        USART1->ICR = USART_ICR_RTOCF;
        rx_message_end();
    }
}
```

- `FE`는 FIFO의 글자마다 따라다닙니다. 그래서 `RDR`을 읽기 전에 `ISR`을 봅니다.
- `OVRDIS`를 1로 두면 `ORE`가 서지 않을 뿐 아니라 FIFO도 쓰이지 않습니다. `ORE` 인터럽트를 없애려고 켜면 안 되는 비트입니다.
- `RTOR` = 20은 두 글자 시간으로, 921600 baud에서 21.7 µs입니다. 보내는 쪽이 글자 사이에서 이보다 오래 쉬면 메시지 하나가 둘로 나뉩니다. PC의 USB 변환기처럼 중간에 쉴 수 있는 상대라면 늘립니다. 메시지 경계를 이 시간만으로 정하지 말고 길이나 줄바꿈도 확인합니다.

이 파일은 cmsis-device-h7 v1.10.8 헤더와 `arm-none-eabi-gcc` 16.2.0으로 경고 없이 빌드했습니다. 보드에서는 실행하지 않았습니다.

```bash
arm-none-eabi-gcc -mcpu=cortex-m7 -mthumb -O2 -ffreestanding -Wall -Wextra -DSTM32H743xx \
  -I cmsis-device-h7/Include -I CMSIS_6/CMSIS/Core/Include -c usart1_fifo.c
```

## 글자가 깨질 때: FE와 ORE로 가르기

늦게 읽어 잃는 것과 속도가 어긋난 것은 증상이 비슷합니다. 둘 다 연달아 보낼 때만 나타납니다. 앞의 코드가 세는 두 값으로 가릅니다.

| 증상 | `rx_framing` | `rx_overrun` | 먼저 볼 곳 |
|---|---|---|---|
| 연달아 보낼 때만 깨짐 | 늘어남 | 그대로 | 보내는 쪽이 빠름. 비트 폭을 잼 |
| 연달아 보낼 때만 글자가 빠짐 | 그대로 | 늘어남 | 읽는 쪽이 늦음. FIFO 임계값과 막는 ISR |
| 한 글자씩 보내도 깨짐 | 늘어남 | 그대로 | baud 설정이나 클록 값이 크게 틀림 |
| 한 글자씩 보내도 특정 글자만 이상함 | 그 글자에서만 늘거나 그대로 | 그대로 | 데이터 길이나 패리티가 다름 |
| 온도나 속도와 상관없이 가끔 | 가끔 | 그대로 | 잡음, 접지, 선로 |

`FE`가 0이라고 속도가 맞는 것은 아닙니다. 모델의 +6%에서는 1비트씩 쉬며 보내면 글자가 틀려도 `FE`가 한 번도 서지 않습니다. 마지막 데이터 비트까지 밀렸는데 stop 자리에는 쉬는 선의 1이 있기 때문입니다. 플래그는 어디부터 볼지를 정하고, 확정은 비트 폭으로 합니다.

보내는 쪽이 `U`(0x55)를 계속 보내면 0과 1이 번갈아 나옵니다. 로직 애널라이저로 10비트의 길이를 재서 10으로 나눕니다. 115200 baud라면 10비트가 86.8 µs, 한 비트가 8.68 µs입니다. 10비트가 84.3 µs라면 3% 빠른 것입니다. 받는 쪽 보드도 `U`를 보내게 해서 같은 방법으로 재고, 두 값의 비를 표의 한도와 비교합니다. 한 글자도 안 나온다면 [10-05](/blog/embedded/modern-recipes/part10-05-uart-not-printing)의 순서가 먼저입니다.

## 정리

- 수신기는 글자마다 한 번만 시간을 맞춥니다. 8N1의 한도는 3.33%, 패리티를 붙이면 3.03%입니다.
- STM32H743의 HSI는 정확한 상대와는 전체 온도에서 됩니다. HSI끼리는 데이터시트를 나쁜 쪽으로 읽으면 −20~105 °C의 8N1까지만 되고 여유가 0.24%p뿐입니다.
- 보내는 쪽이 조금 빠르면 연달아 보낼 때만 깨집니다. 한 글자씩 쳐 보는 시험으로는 찾지 못합니다.
- baud를 낮춰도 발진기의 오차는 줄지 않습니다.
- FIFO 임계값은 16글자가 찰 때까지 남은 시간이 가장 긴 인터럽트 지연보다 크게 잡고, 꼬리는 receiver timeout으로 꺼냅니다.

다음 편 [SPI 하드웨어 분석](/blog/embedded/modern-recipes/part1-05-spi-hardware)에서는 클록 선을 함께 보내 이 오차 문제가 없는 대신 다른 조건이 생기는 버스를 봅니다.

## 참고 자료

ST의 링크는 늘 최신 판을 엽니다. 표와 절의 번호는 적힌 판을 기준으로 합니다.

- [RM0433](https://www.st.com/resource/en/reference_manual/rm0433-stm32h742-stm32h743753-and-stm32h750-value-line-advanced-armbased-32bit-mcus-stmicroelectronics.pdf) Rev 9 — 48.5.4절 FIFO, 48.5.6절 표본과 `FE`, 48.5.7절 `BRR`, 48.5.8절과 Table 406·407 허용 오차, 48.5.9절 자동 baud 감지, 48.5.16절 receiver timeout
- [DS12110](https://www.st.com/resource/en/datasheet/stm32h743vi.pdf) Rev 11 — Table 37 HSI
- [cmsis-device-h7](https://github.com/STMicroelectronics/cmsis-device-h7) — 레지스터와 비트의 이름

## 관련 항목

- [1-02: 클록과 타이밍](/blog/embedded/modern-recipes/part1-02-clock-timing) — STM32F407의 발진기와 `BRR` 오차
- [1-11: RS-485·RS-422](/blog/embedded/modern-recipes/part1-11-rs485-rs422) — UART 신호를 긴 선으로 보낼 때
- [4-07: UART 드라이버](/blog/embedded/modern-recipes/part4-07-uart-driver) — FIFO가 없는 STM32F4에서 폴링, 인터럽트, DMA 고르기
- [10-05: UART가 안 찍힐 때](/blog/embedded/modern-recipes/part10-05-uart-not-printing) — 글자가 어디까지 갔는지 순서대로 찾기
