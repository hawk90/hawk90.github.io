---
title: "임베디드 DMA 기초 — Memory-to-Memory·Peripheral·Circular Mode"
slug: "embedded/modern-recipes/part4-10-dma-basics"
date: 2026-04-13T09:44:00
description: "UART 수신을 DMA로 바꾼 뒤 마지막 몇 바이트가 오지 않거나 데이터가 섞이는 네 가지 실수를 모델에서 재현하고, 버퍼가 언제 누구의 것인지로 고친 다음, 덮어쓰기를 알아차리는 수신 함수를 만듭니다."
series: "Modern Embedded Recipes"
seriesOrder: 44
tags: [recipes, bare-metal, dma]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **"DMA에 넘긴 버퍼는 돌려받을 때까지 CPU의 것이 아닙니다."** 언제 넘기고 언제 돌려받는지를 코드로 정해 두면, 가끔 섞이는 데이터와 오지 않는 마지막 바이트의 원인이 드러납니다.

## 어떤 상황에서 쓰나

[4-07](/blog/embedded/modern-recipes/part4-07-uart-driver)에서는 UART를 폴링, 인터럽트, DMA로 받았습니다. 다만 그 DMA 수신 코드는 버퍼가 한 바퀴 덮여도 알아차리지 못합니다. 인터럽트 방식은 바이트마다 CPU를 부릅니다. 115200 baud에서 1 KB를 받으면 88.9 ms 동안 1,024번입니다. DMA(Direct Memory Access)는 이 복사를 대신하는 회로입니다. CPU는 "저기서 여기로 몇 개"라고 적어 주고 다른 일을 합니다.

그래서 수신을 DMA로 바꿨습니다. 긴 메시지는 잘 옵니다. 그런데 `hello`처럼 짧은 명령에는 답이 없고, 바쁠 때는 메시지 중간이 다른 내용과 섞입니다. 오류 플래그는 하나도 서지 않습니다. 인터럽트로 받을 때는 없던 일입니다.

차이는 버퍼를 만지는 쪽이 둘이 되었다는 데 있습니다. 이 글의 질문은 하나입니다. **버퍼는 언제 누구의 것일까요?** 아래 네 가지 실수를 하나씩 재현하면서 답을 찾습니다.

| 실수 | 겉으로 보이는 일 |
|---|---|
| 짧은 메시지를 기다리기만 함 | 데이터는 메모리에 있는데 인터럽트가 오지 않음 |
| DMA보다 늦게 읽음 | 중간이 사라지고 같은 데이터를 두 번 읽음 |
| 보내는 중에 버퍼를 고침 | 앞뒤 값이 섞인, 존재한 적 없는 값이 나감 |
| 개수와 폭을 잘못 적음 | 옆에 있는 변수가 깨짐 |

칩은 STM32F407이고 실행은 에뮬레이터 Renode 1.17.1로 했습니다. Renode에 들어 있는 STM32F4 DMA 모델은 원형 모드와 절반 완료 표시를 구현하지 않습니다([`STM32DMA.cs` L88, L201](https://github.com/renode/renode-infrastructure/blob/137582ff0564c25f0bf3ea24870018c87a66f88c/src/Emulator/Peripherals/Peripherals/DMA/STM32DMA.cs#L88-L201)). 그래서 레퍼런스 매뉴얼 RM0090의 규칙대로 DMA2 모델을 새로 써서 바꿔 끼웠습니다. 아래 출력은 **매뉴얼의 규칙을 따르면 이 펌웨어가 어떻게 되는가**를 보여 줄 뿐, 실물 칩을 잰 값이 아닙니다. 모델에서 뺀 것은 [글 끝](#전체-코드로-재현하기)에 파일과 함께 적었습니다.

## DMA에 일을 맡기는 법

### 데이터와 신호가 가는 길

![USART1의 DR에서 DMA2 스트림 5를 거쳐 SRAM의 rx[16]으로 바이트가 가고, CPU는 그 버퍼에서 복사해 간다. USART1은 DMA에 요청을, CPU에 IDLE 인터럽트를 보내고 DMA는 CPU에 HT와 TC 인터럽트를 보낸다. CCM data RAM에는 CPU만 닿는다](/images/blog/modern-recipes/diagrams/part4-10-dma-path.svg)

굵은 실선이 데이터, 점선이 신호입니다. 바이트가 오면 USART1은 CPU 대신 DMA에 요청을 보냅니다. DMA는 `DR`을 읽어 SRAM에 쓰고, 남은 개수를 적은 `NDTR`(number of data register)을 1 줄입니다. 바이트가 버퍼까지 가는 길에 CPU는 없습니다. CPU는 나중에 오는 인터럽트로만 소식을 듣습니다. HT는 버퍼를 절반 채웠다는, TC는 끝까지 채웠다는, IDLE은 선로가 조용해졌다는 알림입니다. 하나씩 필요한 자리에서 다시 봅니다.

왼쪽 아래의 CCM(Core Coupled Memory) data RAM에는 화살표가 CPU에서만 갑니다. RM0090 2.3.1절은 `0x10000000`의 이 64 KB를 "accessible only by the CPU"라고 적습니다. 링커 스크립트가 변수를 여기에 놓았다면 그 버퍼로는 DMA를 쓸 수 없습니다.

### 스트림과 채널

STM32F407에는 DMA 컨트롤러가 둘 있고, 컨트롤러마다 **스트림**(stream)이 여덟 개씩 있습니다. 스트림 하나가 전송 하나를 맡습니다. 어느 주변장치의 요청을 들을지는 스트림의 `CHSEL` 비트로 **채널**(channel) 0 ~ 7 가운데 하나를 고릅니다. 짝은 칩에 고정되어 있어서 표에서 찾아야 합니다. RM0090 Table 44에서 자주 쓰는 줄만 옮기면 이렇습니다.

| 요청 | DMA2 스트림 | 채널 |
|---|---|---:|
| USART1 수신 | 2 또는 5 | 4 |
| USART1 송신 | 7 | 4 |
| SPI1 수신 | 0 또는 2 | 3 |
| SPI1 송신 | 3 또는 5 | 3 |
| ADC1 | 0 또는 4 | 0 |

스트림 하나는 한 번에 한 채널만 듣습니다. USART1 수신에 스트림 5를 쓰면 SPI1 송신은 스트림 3으로 가야 합니다. 새 주변장치를 붙일 때마다 이 표에서 겹치는 스트림이 없는지 봅니다. 번호는 칩마다 다르므로 다른 보드의 예제에서 그대로 옮기지 않습니다.

### 방향은 세 가지, 주소는 두 개

주소를 적는 레지스터는 `PAR`과 `M0AR`입니다. 이름은 주변장치(peripheral)와 메모리(memory)이지만, 실제 역할은 방향이 정합니다(RM0090 Table 45).

| 방향 | `DIR` | 읽는 곳 | 쓰는 곳 | 예 |
|---|---:|---|---|---|
| 주변장치 → 메모리 | 0 | `PAR` | `M0AR` | UART 수신, ADC |
| 메모리 → 주변장치 | 1 | `M0AR` | `PAR` | UART 송신, DAC |
| 메모리 → 메모리 | 2 | `PAR` | `M0AR` | 큰 배열 복사 |

앞의 둘은 주변장치가 요청할 때마다 하나씩 옮기고, 셋째는 켜자마자 끝까지 옮깁니다.

### 시작하는 순서

USART1 수신을 시작하는 코드입니다. **멈추고, 지우고, 적고, 켜는** 순서를 보면 됩니다. 버퍼는 과정이 눈에 보이도록 16바이트로 작게 잡았습니다.

```c
/* labs.c (excerpt) */
DMA2_Stream5->CR &= ~(DMA_SxCR_EN | DMA_SxCR_HTIE | DMA_SxCR_TCIE);
while (DMA2_Stream5->CR & DMA_SxCR_EN) {}        /* wait until it really stops */
USART1->CR3 &= ~USART_CR3_DMAR;
DMA2->HIFCR = S5_ALL;                            /* stopping sets TCIF as well */
NVIC_ClearPendingIRQ(DMA2_Stream5_IRQn);

DMA2_Stream5->PAR  = (uint32_t)&USART1->DR;      /* from */
DMA2_Stream5->M0AR = (uint32_t)mem.rx;           /* to */
DMA2_Stream5->NDTR = RX_LEN;                     /* items, not bytes */
DMA2_Stream5->FCR  = 0;                          /* direct mode */
DMA2_Stream5->CR   = (4u << DMA_SxCR_CHSEL_Pos)
                   | DMA_SxCR_MINC | DMA_SxCR_CIRC
                   | DMA_SxCR_HTIE | DMA_SxCR_TCIE | extra;
DMA2_Stream5->CR  |= DMA_SxCR_EN;
```

- **멈추기:** `EN`에 0을 써도 진행 중인 전송이 끝나야 실제로 0이 됩니다. 그 전에 설정을 바꾸는 것은 금지되어 있습니다(10.3.17절, 10.5.5절). HAL의 `HAL_DMA_Abort()`도 `EN`이 0이 되기를 기다립니다.
- **지우기:** 도중에 멈춰도 완료 플래그 `TCIF`가 섭니다(10.3.14절). 인터럽트를 켜 둔 채 멈추면 오지도 않은 완료를 한 번 처리하게 되므로, 인터럽트부터 끄고 플래그를 지웁니다. `S5_ALL`은 스트림 5의 플래그 다섯 개를 모은 매크로입니다.
- **적기:** `CHSEL`은 위 표의 채널 번호입니다. `MINC`는 하나 쓸 때마다 메모리 주소를 다음 칸으로 옮기라는 뜻입니다. `PINC`는 켜지 않습니다. UART의 `DR`은 늘 같은 자리이기 때문입니다. `CIRC`와, 인터럽트를 켜는 `HTIE`·`TCIE`는 바로 다음 절에서 풉니다. `FCR`에 0을 적으면 요청 하나에 항목 하나를 곧바로 옮기는 **직접 모드**(direct mode)가 됩니다. `extra`는 뒤의 실험에서 폭을 바꿀 때 씁니다.
- **켜기:** USART 쪽에서도 `CR3`의 `DMAR`을 켜야 요청이 나갑니다.

## 버퍼 절반의 주인

UART로 언제 무엇이 올지 모르므로 수신은 멈추지 않아야 합니다. `CIRC`를 켜면 **원형 모드**(circular mode)가 됩니다. `NDTR`이 0이 되면 처음 값으로 돌아가고, DMA는 버퍼의 첫 칸부터 다시 씁니다.

CPU에는 한 바퀴에 두 번 알려 줍니다. 절반을 채우면 HT(Half Transfer), 끝까지 채우면 TC(Transfer Complete)입니다. 32바이트를 쉬지 않고 보내고, 인터럽트가 올 때마다 다 찬 절반을 읽어 봤습니다. 시각은 첫 바이트가 선로에 나온 때부터입니다.

```text
$ sh run.sh lab_turns
  696 us  HT  first half  ABCDEFGH
 1390 us  TC  second half IJKLMNOP
 2084 us  HT  first half  QRSTUVWX
 2779 us  TC  second half YZ012345
end
```

HT는 "앞 절반을 다 썼다"인 동시에 "이제 뒤 절반을 쓰기 시작한다"입니다. TC는 그 반대입니다. 그래서 인터럽트가 올 때마다 두 절반의 주인이 맞바뀝니다. 그릇 두 개를 번갈아 쓰는 것과 같아서, DMA가 하나를 채우는 동안 CPU는 나머지 하나만 비울 수 있습니다.

![앞 절반과 뒤 절반의 주인이 HT와 TC마다 바뀌는 시간표. 0.70 ms의 HT에서 앞 절반이 CPU로, 1.39 ms의 TC에서 뒤 절반이 CPU로 넘어간다. 한 바이트에 0.15 ms를 쓰는 CPU는 앞 절반을 1.90 ms까지 읽어 1.39 ms부터 DMA의 구간을 침범하고, 뒤 절반도 2.08 ms부터 침범한다. 뒤 절반 읽기는 그림 밖의 3.10 ms까지 이어진다](/images/blog/modern-recipes/diagrams/part4-10-buffer-owner-timeline.svg)

그림의 위쪽이 방금 실행한 결과입니다. 초록색이 CPU가 읽어도 되는 때입니다. 인터럽트에는 "이제 읽어도 된다"만 적혀 있고 **언제까지인지는 적혀 있지 않습니다.** 마감은 다음 인터럽트이고, 여기서는 8바이트가 오는 시간인 0.69 ms입니다. DMA는 CPU가 다 읽었는지 확인하지 않습니다. 아래쪽은 이 마감을 넘긴 CPU로, 둘째 실수에서 다시 봅니다. 뒤 절반을 읽는 일은 그림 밖의 3.10 ms까지 이어집니다.

보내기까지 합치면 규칙은 네 줄입니다.

| 전송 | DMA의 것이 되는 때 | CPU의 것이 되는 때 |
|---|---|---|
| 한 번 받기 | `EN`을 켤 때 | TC |
| 원형으로 받으며 절반씩 읽기 | 앞 절반은 처음 `EN`을 켤 때와 TC, 뒤 절반은 HT | 앞 절반은 HT, 뒤 절반은 TC |
| 원형으로 받으며 `NDTR`로 세기 | 한 바퀴 뒤 같은 칸에 다시 쓸 때 | DMA가 그 칸을 쓰고 지나간 때 |
| 보내기 | `EN`을 켤 때 | TC |

## 규칙이 깨지는 네 경우

### 1. 절반보다 짧은 메시지

`hello` 다섯 바이트를 보내고 100 ms를 기다렸습니다.

```text
$ sh run.sh lab_short
after 100 ms: HT 0, TC 0, NDTR 11
in memory:    hello...........
end
```

다섯 바이트는 이미 메모리에 있고 `NDTR`도 16에서 11로 줄었습니다. 그런데 여덟 개를 채우지 못했으니 HT가 오지 않습니다. 다음 메시지가 와서 절반을 채울 때까지 `hello`는 버퍼에 앉아 있습니다. 긴 메시지의 마지막 몇 바이트가 늦게 오는 것도 같은 이유입니다.

UART에는 이럴 때 쓰는 신호가 있습니다. 바이트가 온 뒤 선로가 한 프레임 동안 조용하면 **IDLE** 플래그가 서고, `CR1`의 `IDLEIE`를 켜면 인터럽트가 됩니다. 이 플래그는 `SR`을 읽고 `DR`을 읽어야 지워집니다(RM0090 30.6.1절).

```c
/* labs.c (excerpt) */
void USART1_IRQHandler(void)
{
    if (USART1->SR & USART_SR_IDLE) {
        (void)USART1->DR;                            /* SR then DR clears IDLE */
        rx_event = true;
    }
}
```

**HT, TC, IDLE은 모두 "가서 보라"는 신호로만 씁니다.** 몇 개가 왔는지는 `NDTR`에서 계산합니다. 이때부터 주인은 절반이 아니라 **바이트마다** 따집니다. DMA가 이미 쓰고 지나간 칸은 HT 전이라도 CPU가 읽어도 됩니다. 그 칸은 DMA가 한 바퀴를 돌아 다시 쓸 때 DMA의 것이 됩니다.

그러면 세 인터럽트는 "새로 온 것이 있다"는 표시만 남기면 되고, IDLE이 메시지의 끝이라고 믿을 필요도 없습니다. 보내는 쪽이 메시지 중간에 잠깐 쉬어도 IDLE은 섭니다. 메시지의 끝은 길이나 구분 문자로 정합니다.

### 2. DMA보다 늦게 읽는 CPU

이번에는 인터럽트를 받은 뒤 바이트 하나를 해석하는 데 0.15 ms가 걸리는 코드입니다. 절반을 처리하는 데 1.2 ms가 드니 마감 0.69 ms를 넘깁니다. 알파벳 대문자와 소문자를 이어 48바이트를 보냈습니다.

```text
$ sh run.sh lab_slow
first  half,  695..1896 us: ABCDEFGH
second half, 1896..3096 us: IJKLMdef
first  half, 3096..4296 us: ghijklmn
first  half, 4296..5496 us: ghijklmn
second half, 5496..6696 us: opqrstuv
end
```

둘째 줄에서 `M` 다음에 `d`가 나옵니다. 앞 그림의 붉은 구간입니다. CPU가 뒤 절반을 읽는 도중에 DMA가 다음 바퀴의 글자를 같은 자리에 썼습니다. `N`부터 `c`까지 16바이트가 사라졌고, `g`부터 `n`까지는 두 번 읽었습니다. 첫 줄은 맞아 보이지만 이미 1.39 ms부터 DMA의 구간을 읽고 있었습니다. CPU가 이미 읽고 지나간 칸만 DMA가 덮고 있어서 운 좋게 맞았을 뿐입니다.

이 상황을 알려 주는 플래그는 DMA에 없습니다. DMA가 보기에는 받은 바이트를 모두 제때 썼습니다. USART의 overrun 플래그 `ORE`도 도움이 되지 않습니다. `ORE`는 `DR`을 제때 비우지 못했을 때 서는데, DMA가 제때 비웠기 때문입니다. 이것은 매뉴얼의 정의에서 나온 결론입니다. 이 모델은 `ORE`를 아예 세우지 않으므로 실험으로 확인한 것은 아닙니다.

고칠 때는 먼저 마감을 계산합니다. **마감은 절반의 바이트 수 × 한 바이트 시간**입니다. 256바이트 버퍼라면 128 × 86.8 µs ≈ 11.1 ms입니다. 가장 오래 걸리는 일(플래시 지우기, 인터럽트를 막은 구간)이 이보다 길면 버퍼를 키웁니다. 해석은 나중으로 미루고 절반을 다른 배열로 옮기기만 하면 마감을 지키기 쉽습니다. 그래도 늦는 날이 있으므로, 늦었다는 사실을 알아차리는 함수를 [뒤에서](#덮어쓰기를-알아차리는-함수) 만듭니다.

### 3. 보내는 중에 고친 버퍼

보내기에서는 방향이 바뀌어 DMA가 버퍼를 읽습니다. 온도를 문자열로 만들어 보내는 코드가 21.5를 보낸 직후, 같은 버퍼에 다음 값 98.7을 만들었습니다.

```c
/* labs.c (excerpt) */
/* Bad: the DMA is still reading line */
tx_start(line, (uint32_t)snprintf(line, sizeof line, "T=21.5 C;"));
snprintf(line, sizeof line, "T=98.7 C;");        /* next value, same buffer */
```

```text
$ sh run.sh lab_tx
changed too early: T=28.7 C;
buffer on stack:   T=2######
waited for TC:     T=21.5 C;T=98.7 C;
end
```

받는 쪽에는 28.7이 도착했습니다. **한 번도 잰 적이 없는 값인데 그럴듯해 보입니다.** `T`와 `=`은 USART가 바로 가져갔고, `2`는 DMA가 다음 요청에 대비해 미리 읽어 두었습니다(10.3.12절의 직접 모드 설명). 나머지는 요청이 올 때 읽으므로 이미 바뀐 내용입니다. 어디까지가 옛 값인지는 버퍼를 고친 시점과 그때 USART가 비어 있었는지에 따라 달라집니다.

둘째 줄은 버퍼가 함수의 지역 배열인 경우입니다. 전송을 시작하고 함수가 돌아오면 그 스택 자리는 다음 함수가 씁니다. DMA는 그 사실을 모르고 같은 주소를 계속 읽었습니다. 받기에서 같은 실수를 하면 거꾸로 DMA가 다른 함수의 변수를 덮어씁니다. 이런 버그는 엉뚱한 함수에서 터집니다. DMA 버퍼는 `static`이나 전역으로 둡니다.

고치는 방법은 돌려받을 때까지 기다리는 것입니다. TC 인터럽트가 `tx_busy`를 지웁니다.

```c
/* labs.c (excerpt) */
/* Good: wait for the buffer to come back before touching it */
while (wait && tx_busy) {}
int n = snprintf(line, sizeof line, "T=%d.%d C;", tenths / 10, tenths % 10);
tx_start(line, (uint32_t)n);
```

기다리는 시간이 아까우면 버퍼를 둘 두고 번갈아 씁니다. DMA의 TC는 마지막 바이트를 `DR`에 넣었다는 뜻이지 선로로 다 나갔다는 뜻이 아닙니다. RS-485 송신을 끄거나 저전력으로 들어가기 전에는 USART의 `TC`까지 봅니다. 그러려면 새로 보내기 전에 지난번 `TC`를 지워 두어야 합니다(30.3.13절). `tx_start()`는 `EN`을 켜기 전에 이 일을 합니다([4-07의 함정](/blog/embedded/modern-recipes/part4-07-uart-driver#자주-보는-함정)).

### 4. 개수와 폭

`NDTR`은 바이트 수가 아니라 **항목 수**이고, 항목 하나의 크기는 `PSIZE`가 정합니다. 16바이트 버퍼에 `NDTR`은 16 그대로 두고 `PSIZE`만 half-word(2바이트)로 바꿔 봤습니다. 버퍼 바로 뒤에는 `s` 열여섯 개로 채운 `settings`가 있습니다.

```text
$ sh run.sh lab_width
rx:       A.B.C.D.E.F.G.H.
settings: I.J.K.L.M.N.O.P.
end
```

글자마다 0(출력의 점)이 하나씩 붙어 32바이트가 됐고, 뒤의 16바이트가 `settings`를 지웠습니다. DMA는 배열의 크기를 모르므로 16번을 다 채울 때까지 씁니다. 컴파일러도 경고하지 않습니다.

ADC에서는 같은 실수가 다른 모습으로 나옵니다. `uint16_t adc_buf[256]`에 `NDTR = sizeof adc_buf`라고 적으면 512개를 옮기라는 뜻이 되어 버퍼의 두 배를 씁니다. `sizeof adc_buf / sizeof adc_buf[0]`이 맞습니다.

폭에는 두 규칙이 더 있습니다.

- **정렬:** 폭이 2나 4바이트면 `PAR`과 `M0AR`의 주소도 그 배수여야 합니다(10.3.6절). `uint8_t` 배열을 워드로 옮긴다면 `__attribute__((aligned(4)))`를 붙입니다.
- **양쪽 폭:** 기본값인 직접 모드에서는 `MSIZE`에 무엇을 적든 `PSIZE`와 같아집니다(10.3.10절). 바이트로 받아 워드로 모아 쓰려면 FIFO를 켜야 합니다.

FIFO(First In, First Out)는 스트림마다 있는 16바이트짜리 임시 저장소입니다. `FCR`의 `DMDIS`를 켜면 정한 만큼 모아서 메모리에 쓰므로 메모리에 접근하는 횟수가 줄어듭니다. 이 글의 수신에는 쓰지 않습니다. `NDTR`은 주변장치에서 읽은 개수를 셉니다. FIFO를 켜면 `NDTR`은 줄었는데 그 바이트가 아직 FIFO에 있고 메모리에는 없을 수 있어서, `NDTR`로 개수를 세는 방법이 깨집니다.

FIFO에 모은 것을 4, 8, 16개씩 끊지 않고 이어 보내는 방식이 **버스트**(burst)입니다. FIFO를 켜야 쓸 수 있고, 이어 보내는 동안 다른 장치는 버스를 기다립니다. 성능에 주는 영향은 [Perf Eng 3-03](/blog/embedded/performance-engineering/part3-03-dma-performance#버스트는-데이터-양과-버스-점유를-함께-바꿉니다)에서 다룹니다.

## 덮어쓰기를 알아차리는 함수

### `NDTR`만으로는 모른다

원형 버퍼에서 새로 온 개수를 구하는 흔한 방법은 `NDTR`로 쓰기 위치를 구해 지난번에 읽은 위치를 빼는 것입니다. [4-07의 DMA 코드](/blog/embedded/modern-recipes/part4-07-uart-driver#3-dma-uart)도 이 방법입니다. 벽시계의 분침만 보고 지난 시간을 재는 것과 같습니다. 한 바퀴를 돌면 0분이 지난 것처럼 보입니다. 읽지 않고 기다린 바이트 수를 바꿔 가며 두 방법에 물어봤습니다.

```text
$ sh run.sh lab_laps
arrived  NDTR only  rxring_take
      5          5  5
     15         15  15
     16          0  -1, dropped 16
     21          5  -1, dropped 21
     37          5  -1, dropped 37
     37          5  -1, dropped 21   (interrupts were off)
end
```

`NDTR`만 보면 정확히 한 바퀴인 16바이트가 "새 데이터 없음"이 되고, 21과 37은 똑같이 5가 됩니다. 빠진 것은 바퀴 수입니다. TC 인터럽트에서 바퀴를 세면 `바퀴 수 × 16 + 위치`가 지금까지 쓴 총 개수이고, 여기서 읽은 총 개수를 빼면 밀린 양이 나옵니다. **밀린 양이 버퍼 크기보다 작을 때만 데이터가 온전합니다.**

### 코드

`rxring_take()`는 새로 온 바이트를 `out`에 복사하고 개수를 돌려줍니다. 일은 네 단계입니다.

1. 총 개수에서 `taken`을 빼 밀린 양을 구합니다.
2. 밀린 양이 버퍼보다 적으면 복사합니다.
3. 복사하는 동안에도 DMA는 계속 썼으므로, 밀린 양을 **한 번 더** 확인합니다.
4. 버퍼 크기에 닿았으면 복사한 것을 버리고 `RX_LOST`를 돌려줍니다.

기억하는 값은 다섯 개입니다. 앞의 둘만 알아도 흐름을 읽을 수 있고, 나머지는 드문 경우를 위한 것입니다.

| 이름 | 뜻 | 바꾸는 곳 |
|---|---|---|
| `laps` | DMA가 끝까지 채운 횟수 | TC 인터럽트 |
| `taken` | 지금까지 꺼내 간 총 개수 | `rxring_take()` |
| `seen` | 마지막으로 계산한 총 개수. 새 값이 이보다 작으면 바퀴를 덜 센 것 | `written()` |
| `late` | 바퀴 수를 믿을 수 없다는 표시 | 인터럽트, `written()` |
| `lost` | 지금까지 버린 개수 | `rxring_take()` |

```c title="rxring.c"
/* rxring.c */
#include "rxring.h"
#ifndef RX_LEFT                          /* the host test replaces these three */
#define RX_LEFT(r)     (*(r)->ndtr)
#define RX_FLAGS(r)    ((*(r)->status >> (r)->shift) & (RX_HT | RX_TC))
#define RX_CLEAR(r, f) (*(r)->clear = (f) << (r)->shift)
#endif

void rxring_reset(rxring_t *r)
{
    r->laps = r->taken = r->seen = r->lost = 0;
    r->late = false;
}

void rxring_isr(rxring_t *r)
{
    uint32_t flags = RX_FLAGS(r);
    RX_CLEAR(r, flags);
    if (flags & RX_TC) r->laps = r->laps + 1;
    /* both flags, or a new one before the clear: a turn may be missing */
    if (flags == (RX_HT | RX_TC) || RX_FLAGS(r)) r->late = true;
}

/* Bytes the DMA has stored since the start. Wraps at 2^32, which is harmless. */
static uint32_t written(rxring_t *r)
{
    uint32_t laps, left, flags;
    do {                                 /* retry if anything changed in between */
        laps  = r->laps;
        flags = RX_FLAGS(r);
        left  = RX_LEFT(r);
        if (RX_FLAGS(r) == (RX_HT | RX_TC)) r->late = true;
    } while (flags != RX_FLAGS(r) || laps != r->laps);

    if (flags & RX_TC) laps++;           /* turn ended, interrupt still waiting */
    uint32_t now = laps * r->size + (r->size - left);
    if ((int32_t)(now - r->seen) < 0) now += r->size;   /* TCIF not visible yet */
    r->seen = now;
    return now;
}

int rxring_take(rxring_t *r, uint8_t *out, uint32_t max)
{
    uint32_t n = written(r) - r->taken;
    if (n < r->size && !r->late) {
        if (n > max) n = max;
        for (uint32_t i = 0; i < n; i++)
            out[i] = r->buf[(r->taken + i) & (r->size - 1)];
        /* the DMA kept writing during the copy: is the oldest byte still ours? */
        uint32_t behind = written(r) - r->taken;
        if (behind < r->size && !r->late) {
            r->taken += n;
            return (int)n;
        }
    }
    r->late = false;                     /* clear first, then take the new position */
    uint32_t now = written(r);
    r->lost += now - r->taken;
    r->taken = now;
    return RX_LOST;
}
```

밀린 양을 셀 때 틀리기 쉬운 곳이 셋 있습니다.

- **딱 한 바퀴도 유실로 봅니다.** FIFO를 끈 이 설정에서 DMA는 메모리에 쓴 다음 `NDTR`을 줄입니다(10.3.2절). 밀린 양이 정확히 16으로 보이는 순간, 열일곱째 바이트가 이미 가장 오래된 칸을 덮었을 수 있습니다. 그래서 `<=`가 아니라 `<`입니다.
- **바퀴가 끝났는데 아직 세지 않은 순간이 있습니다.** `NDTR`은 처음 값으로 돌아갔고 TC 인터럽트는 아직 실행되지 않은 때입니다. TC 플래그가 서 있으면 `written()`이 한 바퀴를 대신 더합니다. 플래그마저 아직 보이지 않으면 총 개수가 전보다 줄어든 것처럼 보이므로 그때도 한 바퀴를 더합니다.
- **인터럽트가 오래 막히면 바퀴를 놓칩니다.** TC가 두 번 와도 플래그는 하나입니다. 그런데 한 바퀴 넘게 막혔다면 그사이 HT와 TC가 모두 지나갔으므로 두 플래그가 **함께** 서 있습니다. 인터럽트 함수가 플래그를 읽고 지우는 사이에 붙잡혀 있었다면 처음 읽을 때 없던 플래그가 남습니다. 두 경우 모두 바퀴 수를 믿지 않고 유실로 처리합니다.

마지막 줄의 실험이 셋째 경우입니다. 37바이트가 오는 동안 인터럽트를 막았더니 바퀴를 하나 덜 세어 21이라고 했지만, 유실은 알아차렸습니다. 이런 경우 `lost`는 "적어도 이만큼"입니다.

### 부르는 쪽

먼저 `ring`에 버퍼와 스트림 5의 레지스터를 알려 줍니다. 두 인터럽트는 표시만 남기고, 복사는 `main()` 한 곳에서만 합니다.

```c
static uint8_t rx[256];
static rxring_t ring = {
    .buf = rx, .size = sizeof rx, .ndtr = &DMA2_Stream5->NDTR,
    .status = &DMA2->HISR, .clear = &DMA2->HIFCR,    /* streams 4..7 */
    .shift = 6,                                      /* stream 5, see rxring.h */
};
static volatile bool rx_event;

void DMA2_Stream5_IRQHandler(void)                   /* HT and TC */
{
    rxring_isr(&ring);
    rx_event = true;
}

void USART1_IRQHandler(void)                         /* IDLE */
{
    if (USART1->SR & USART_SR_IDLE) {
        (void)USART1->DR;
        rx_event = true;
    }
}

/* main loop */
uint8_t chunk[64];
int n;
if (rx_event) {
    rx_event = false;
    while ((n = rxring_take(&ring, chunk, sizeof chunk)) != 0) {
        if (n == RX_LOST) parser_reset();        /* skip to the next frame header */
        else              parser_feed(chunk, (uint32_t)n);
    }
}
```

스트림을 켜기 전에 `rxring_reset(&ring)`을 부르고, `CR1`의 `IDLEIE`와 `NVIC_EnableIRQ()`로 두 인터럽트를 켭니다.

`parser_reset()`과 `parser_feed()`는 각자의 프로토콜에 맞게 만드는 함수입니다. 유실된 바이트는 되찾을 수 없습니다. 해석하던 메시지를 버리고 다음 메시지의 시작을 찾습니다. 그래서 메시지에는 시작 표시와 길이, CRC(Cyclic Redundancy Check) 같은 검사 값을 넣습니다.

1 ~ 12바이트 메시지 495개와, 40바이트를 받는 동안 `main()`이 5 ms 자리를 비우는 경우 다섯 번을 섞어 돌렸습니다.

```text
$ sh run.sh lab_ring
sent 3459, good 3259, wrong 0
lost 200 bytes in 5 reports
end
```

받은 3,259바이트는 모두 맞고, 버린 200바이트(40 × 5)는 모두 보고됐습니다. 40바이트가 밀렸을 때 마지막 몇 바이트는 아직 버퍼에 남아 있습니다. 그래도 함께 버립니다. 앞이 잘린 메시지의 뒷부분만으로는 해석하기 어렵고, 읽는 동안 또 덮일 수 있기 때문입니다.

### 얼마나 믿을 수 있나

경계는 운 좋게 피해 가기 쉬우므로 PC에서 `rxring.c`만 떼어 따로 시험했습니다. `test_rxring.c`는 레지스터를 읽는 사이마다 DMA가 0, 1, 5, 17바이트씩 나아가게 합니다. 여기에 밀린 양 0 ~ 40바이트, 총 개수가 2^32를 넘는 경우, 그리고 인터럽트가 처음부터 막힌 경우, 도중에 막힌 경우, 인터럽트 함수가 한 바퀴 넘게 붙잡힌 경우를 조합합니다. 약 8,600만 가지에서 틀린 데이터를 정상이라고 돌려준 경우는 0이었습니다.

시험이 허술해서 통과한 것은 아닌지 보려고 함수를 여섯 가지로 망가뜨렸습니다. 한 바퀴를 허용하거나, 복사 뒤의 확인을 빼거나, 두 플래그가 함께 선 것을 무시하거나, 세지 않은 바퀴를 무시하는 식입니다. 여섯 가지 모두에서 틀린 결과가 나왔습니다. 어디를 바꿨고 몇 번 틀렸는지는 [글 끝](#전체-코드로-재현하기)의 `test.sh`와 출력에 있습니다.

쓰기 전에 지킬 것은 셋입니다.

- 버퍼 크기는 2의 거듭제곱으로 잡습니다.
- HT와 TC 인터럽트를 둘 다 켭니다. TC만 켜면 HT 플래그가 TC 때까지 남아 늘 유실로 나옵니다.
- `rxring_take()`는 한 곳에서만 부릅니다. `main()`이 가장 단순합니다. DMA 인터럽트보다 우선순위가 높은 인터럽트에서는 부르지 않습니다. `rxring_isr()`이 플래그를 지우고 바퀴를 세기 직전에 끼어들면, 끝난 바퀴가 어디에도 남아 있지 않기 때문입니다.

알아 둘 한계는 둘입니다.

- 인터럽트가 반 바퀴 넘게 늦으면 데이터가 멀쩡해도 유실이라고 할 수 있습니다. 놓치는 것보다 버리는 쪽을 골랐습니다.
- DMA에 닿기 전에 사라진 바이트는 모릅니다. 그쪽은 USART의 `ORE`(제때 못 비움), `FE`(프레임 오류), `NF`(잡음) 플래그로 봅니다. DMA로 받을 때 이 오류의 인터럽트는 `CR3`의 `EIE`로 켭니다. IDLE을 지우려고 `SR`과 `DR`을 차례로 읽으면 이 플래그들도 함께 지워지므로, `SR`은 한 번만 변수에 읽어 두고 IDLE과 오류를 같이 확인합니다.

길이가 일정하고 쉬지 않고 오는 데이터라면 HT와 TC에서 절반씩 옮기는 것으로 충분합니다. 짧은 메시지가 언제 올지 모르거나, 늦었다는 사실을 꼭 알아야 할 때 이 함수를 씁니다.

HAL을 쓴다면 `HAL_UARTEx_ReceiveToIdle_DMA()`가 HT, TC, IDLE을 묶어 줍니다. 콜백의 `Size`는 새로 온 개수가 아니라 **버퍼 처음부터의 위치**입니다. HT에서는 절반, TC에서는 전체 크기, IDLE에서는 전체 크기에서 남은 개수를 뺀 값이 들어옵니다. 버퍼가 딱 찼거나 새로 온 것이 없으면 IDLE의 콜백은 부르지 않습니다(`stm32f4xx_hal_uart.c` v1.8.3의 [IDLE](https://github.com/STMicroelectronics/stm32f4xx-hal-driver/blob/v1.8.3/Src/stm32f4xx_hal_uart.c#L2478-L2530), [TC](https://github.com/STMicroelectronics/stm32f4xx-hal-driver/blob/v1.8.3/Src/stm32f4xx_hal_uart.c#L3073-L3084), [HT](https://github.com/STMicroelectronics/stm32f4xx-hal-driver/blob/v1.8.3/Src/stm32f4xx_hal_uart.c#L3112-L3123)). 지난번 위치를 빼야 하고, 바퀴 수는 주지 않으므로 덮어쓰기를 알아차리는 일은 여전히 직접 해야 합니다.

## 다른 전송과 다른 칩에서

질문은 그대로이고 달라지는 것은 주인이 바뀌는 신호입니다. ADC에서는 HT와 TC만으로 충분하고, 메모리 복사에서는 두 버퍼를 한꺼번에 넘기며, 캐시가 있는 칩에서는 주인을 바꿀 때 할 일이 하나 늘어납니다. UART만 필요하면 [점검 순서](#점검-순서)로 건너뛰어도 됩니다.

### ADC → memory: 연속 변환 결과 받기

ADC(Analog-to-Digital Converter)를 연속 변환으로 켜면 결과가 끊임없이 나옵니다. UART와 달리 늘 가득 차서 오므로 IDLE이 필요 없고, 절반씩 처리하는 방식이 잘 맞습니다. 여기서는 절반마다 `half_ready`로 주인을 적어 둡니다. DMA가 어떤 절반에 다시 들어가는데 아직 돌려받지 못했으면 늦은 것입니다.

```c title="adc.c"
/* adc.c: continuous conversion into a circular buffer, one half at a time */
#include <stdbool.h>
#include "stm32f4xx.h"

#define ADC_LEN 256u
static volatile uint16_t adc_buf[ADC_LEN];           /* 512 bytes, 256 items */
static volatile bool half_ready[2], half_late[2];

/* after adc_init() of 1-07; continuous, so the ADC never waits for the CPU */
void adc_dma_start(void)
{
    RCC->AHB1ENR |= RCC_AHB1ENR_DMA2EN;
    DMA2_Stream0->CR &= ~(DMA_SxCR_EN | DMA_SxCR_HTIE | DMA_SxCR_TCIE);
    while (DMA2_Stream0->CR & DMA_SxCR_EN) {}
    DMA2->LIFCR = DMA_LIFCR_CTCIF0 | DMA_LIFCR_CHTIF0 | DMA_LIFCR_CTEIF0
                | DMA_LIFCR_CDMEIF0 | DMA_LIFCR_CFEIF0;
    DMA2_Stream0->PAR  = (uint32_t)&ADC1->DR;
    DMA2_Stream0->M0AR = (uint32_t)adc_buf;
    DMA2_Stream0->NDTR = ADC_LEN;                    /* not sizeof adc_buf */
    DMA2_Stream0->FCR  = 0;
    DMA2_Stream0->CR   = (0u << DMA_SxCR_CHSEL_Pos)  /* channel 0 = ADC1 */
                       | DMA_SxCR_PSIZE_0 | DMA_SxCR_MSIZE_0      /* half-words */
                       | DMA_SxCR_MINC | DMA_SxCR_CIRC | DMA_SxCR_HTIE | DMA_SxCR_TCIE;
    DMA2_Stream0->CR  |= DMA_SxCR_EN;
    NVIC_EnableIRQ(DMA2_Stream0_IRQn);

    ADC1->CR2 |= ADC_CR2_DMA | ADC_CR2_DDS | ADC_CR2_CONT;
    ADC1->CR2 |= ADC_CR2_SWSTART;
}

void DMA2_Stream0_IRQHandler(void)
{
    uint32_t flags = DMA2->LISR & (DMA_LISR_HTIF0 | DMA_LISR_TCIF0);
    DMA2->LIFCR = flags;                             /* same bit positions in LIFCR */
    if (flags == (DMA_LISR_HTIF0 | DMA_LISR_TCIF0))  /* half a turn late: order unknown */
        half_late[0] = half_late[1] = true;
    if (flags & DMA_LISR_HTIF0) {                    /* the DMA enters the second half */
        if (half_ready[1]) half_late[1] = true;
        half_ready[0] = true;
    }
    if (flags & DMA_LISR_TCIF0) {                    /* the DMA is back in the first half */
        if (half_ready[0]) half_late[0] = true;
        half_ready[1] = true;
    }
}

/* returns the finished half; call adc_give_back() when done with it */
const volatile uint16_t *adc_take(int half)
{
    return half_ready[half] ? &adc_buf[half * (ADC_LEN / 2)] : 0;
}

bool adc_give_back(int half)                         /* false: samples were overwritten */
{
    half_ready[half] = false;
    bool ok = !half_late[half];
    half_late[half] = false;
    return ok;
}
```

쓰는 쪽은 빌린 절반을 다 계산한 뒤 돌려주고, `false`가 오면 그 계산을 버립니다.

```c
for (int half = 0; half < 2; half++) {
    const volatile uint16_t *s = adc_take(half);
    if (!s) continue;
    uint32_t sum = 0;
    for (uint32_t i = 0; i < ADC_LEN / 2; i++) sum += s[i];
    if (adc_give_back(half)) average = sum / (ADC_LEN / 2);   /* else: too late, drop it */
}
```

채널과 스트림은 앞의 표에서, 폭은 `ADC1->DR`과 `uint16_t`에 맞춰 양쪽 모두 half-word로 골랐습니다. `DDS`를 켜지 않으면 `NDTR`개를 옮긴 뒤 ADC가 더는 요청하지 않으므로 원형 모드가 첫 바퀴에서 멈춥니다(13.8.1절). 핀과 샘플 시간은 [1-07의 `adc_init()`](/blog/embedded/modern-recipes/part1-07-adc-principles#코드--실제-사용-예)이 맡습니다. 다만 그 코드의 클럭은 PCLK2가 60 MHz일 때의 값입니다. 이 글처럼 84 MHz라면 ADC 클럭이 최대 36 MHz를 넘지 않도록 `ADC123_COMMON->CCR = ADC_CCR_ADCPRE_0;`으로 4로 나눕니다(21 MHz).

DMA가 ADC의 결과를 제때 가져가지 못하면 `SR`의 `OVR`이 서고 요청이 끊깁니다. 이때는 스트림을 끄고 `EN`이 0이 되기를 기다린 다음, DMA의 `NDTR`과 주소를 다시 적고, `OVR`을 지우고, 변환을 다시 시작합니다. 이 보드 모델에는 ADC가 없어 이 파일은 경고 없이 빌드되는 것까지만 확인했습니다.

### 메모리에서 메모리로

`memcpy()`처럼 배열을 복사할 수도 있습니다. 주변장치의 요청이 없으니 채널은 상관없고, 켜는 순간 시작합니다. 제약은 셋입니다. DMA2만 할 수 있고, 원형 모드를 쓸 수 없고, 직접 모드가 아니라 FIFO를 켜야 합니다(10.3.6절).

```c
/* labs.c (excerpt) */
DMA2_Stream0->PAR  = (uint32_t)src;              /* PAR is the source here */
DMA2_Stream0->M0AR = (uint32_t)dst;
DMA2_Stream0->NDTR = words;
DMA2_Stream0->FCR  = DMA_SxFCR_DMDIS | DMA_SxFCR_FTH;
DMA2_Stream0->CR   = DMA_SxCR_DIR_1 | DMA_SxCR_PINC | DMA_SxCR_MINC
                   | DMA_SxCR_PSIZE_1 | DMA_SxCR_MSIZE_1;
__DSB();                                         /* src must be in memory first */
DMA2_Stream0->CR  |= DMA_SxCR_EN;
```

읽는 쪽도 다음 칸으로 가야 하므로 `PINC`까지 켭니다. `words`는 바이트 수를 4로 나눈 값이고, `NDTR`이 16비트라 한 번에 65,535개까지입니다. 이 코드는 앞의 ADC와 같은 스트림 0을 씁니다. 둘을 함께 쓰려면 메모리 복사를 DMA2의 비어 있는 다른 스트림으로 옮기고, 지우는 플래그도 그 스트림의 것으로 바꿉니다.

여덟 워드를 복사하고 바로 뒤의 워드가 그대로인지 봤습니다.

```text
$ sh run.sh lab_copy
done 1, same 1, next word eeee
end
```

`done`은 오류 없이 끝났다는, `same`은 두 배열이 같다는 표시이고, 바로 뒤 워드의 `eeee`는 미리 적어 둔 값 그대로입니다. 완료될 때까지 `src`와 `dst`는 모두 DMA의 것입니다. 발췌에서는 뺐지만 `dma_copy_words()`는 완료 플래그가 설 때까지 제자리에서 기다립니다. 이렇게 쓰면 CPU가 얻는 것은 별로 없습니다. 어느 크기부터 이득인지는 [Perf Eng 3-04](/blog/embedded/performance-engineering/part3-04-dma-vs-cpu#break-even--식으로-보기)에서 계산합니다.

### 캐시가 있는 코어

STM32F407의 Cortex-M4에는 데이터 캐시가 없습니다. STM32F7이나 H7의 Cortex-M7처럼 캐시가 있으면 버퍼의 사본이 하나 더 생깁니다. DMA는 메모리를 보고 CPU는 캐시를 보므로, 주인을 바꿀 때마다 둘을 맞추는 일이 더해집니다.

| 넘기는 방향 | 더할 일 | CMSIS 함수 |
|---|---|---|
| CPU → DMA(보내기 전) | 캐시의 내용을 메모리로 내림 | `SCB_CleanDCache_by_Addr()` |
| DMA → CPU(읽기 전) | 캐시의 옛 사본을 버림 | `SCB_InvalidateDCache_by_Addr()` |

`rxring_take()`에는 첫 번째 `written()` 뒤, 복사하기 직전에 버퍼 전체의 invalidate를 넣습니다. 읽을 때마다 해야 합니다. 조금 전에 읽어 캐시에 남은 줄의 뒤쪽을 DMA가 그사이 채웠을 수 있기 때문입니다. 복사와 두 번째 `written()` 사이에는 `__DMB()`를 넣어, 메모리를 읽는 일과 `NDTR`을 읽는 일의 순서를 지킵니다.

두 함수는 32바이트 줄 단위로 움직입니다([`armv7m_cachel1.h` L348 ~ L404](https://github.com/ARM-software/CMSIS_6/blob/v6.1.0/CMSIS/Core/Include/m-profile/armv7m_cachel1.h#L348-L404)). 버퍼가 다른 변수와 한 줄을 나눠 쓰면 invalidate가 그 변수의 새 값까지 버립니다. 버퍼의 시작 주소를 32바이트로 정렬하고 크기를 32의 배수로 맞춥니다. 받기 전에도 invalidate가 필요한 이유와 MPU로 캐시를 끄는 방법은 [2-06](/blog/embedded/modern-recipes/part2-06-arm-cache#dma-방향별-순서)에, DMA가 닿는 RAM을 고르는 방법은 [8-04](/blog/embedded/modern-recipes/part8-04-dma-allocator#장치가-닿는-ram-고르기)에 있습니다.

## 점검 순서

증상에서 거꾸로 찾아가는 표입니다. 디버거로 멈춰 `NDTR`을 두 번 읽어 보는 것이 첫 단계입니다. 줄어들고 있으면 DMA는 돌고 있고, 문제는 주인을 주고받는 쪽입니다.

| 증상 | 볼 곳 |
|---|---|
| `NDTR`이 처음 값 그대로 | `RCC->AHB1ENR`의 `DMA2EN`, 스트림의 `EN`, 주변장치의 요청 비트(`DMAR`, `DMAT`, ADC의 `DMA`), 스트림과 채널의 짝 |
| 바로 꺼지고 전송 오류 플래그 `TEIF`가 섬 | 버스 오류(10.3.18절). `PAR`과 `M0AR`의 주소, 버퍼가 CCM에 있는지 |
| 켰는데 바로 완료 인터럽트가 옴 | 켜기 전에 플래그를 지웠는지 |
| 한 바퀴 뒤에 멈춤 | `CIRC`, ADC라면 `DDS` |
| 짧은 메시지나 끝부분이 늦음 | IDLE 인터럽트 |
| 가끔 중간이 비거나 되풀이됨 | 절반을 처리하는 시간과 마감, `lost` |
| 보낸 문자열이 다음 값과 섞임 | TC를 기다리는지, 버퍼가 스택에 있는지 |
| 버퍼 옆 변수가 깨짐 | `NDTR`이 항목 수인지, `PSIZE` |
| 캐시가 있는 칩에서만 틀림 | clean과 invalidate, 32바이트 정렬 |

주변장치를 끌 때는 스트림부터 끄고 `EN`이 0이 된 것을 확인한 다음 주변장치를 끕니다. RM0090 10.3.17절이 경고로 적은 순서입니다.

## 전체 코드로 재현하기

아래 파일과 앞의 `rxring.c`, `adc.c`를 새 폴더에 저장합니다. 필요한 것은 Arm GNU Toolchain 14.2.Rel1, [Renode 1.17.1](https://github.com/renode/renode/releases/tag/v1.17.1), PC용 C 컴파일러입니다. `renode`와 `arm-none-eabi-gcc`가 `PATH`에 있어야 합니다. macOS의 Renode는 `Renode.app/Contents/MacOS` 안에 있습니다. Renode가 실행할 때 레지스터 이름표를 내려받으므로 인터넷 연결도 필요합니다.

```bash
git clone --depth 1 -b v6.1.0 https://github.com/ARM-software/CMSIS_6
git clone --depth 1 -b v2.6.10 https://github.com/STMicroelectronics/cmsis-device-f4
for lab in turns short slow laps tx width copy ring; do sh run.sh lab_$lab; done
sh test.sh
arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -O2 -Wall -Wextra -DSTM32F407xx \
  -Icmsis-device-f4/Include -ICMSIS_6/CMSIS/Core/Include -c adc.c
```

`sh run.sh lab_turns -O0`처럼 최적화 수준을 바꿀 수 있습니다. `-O0`과 `-Os`에서도 시각이 몇 µs 달라질 뿐 데이터와 판정은 같았습니다.

모델이 실물과 다른 점은 다음과 같습니다.

- DMA 모델에는 FIFO, 버스트, 우선순위, 더블 버퍼, 오류 플래그가 없습니다. 버스를 다투느라 늦어지는 일도 없습니다.
- 보내기 요청의 간격은 87 µs로 정해 두었습니다. Renode의 USART가 바이트를 즉시 내보내고 송신 요청을 만들지 않기 때문입니다.
- USART 모델은 `ORE`를 세우지 않습니다([`STM32_UART.cs` L179](https://github.com/renode/renode-infrastructure/blob/137582ff0564c25f0bf3ea24870018c87a66f88c/src/Emulator/Peripherals/Peripherals/UART/STM32_UART.cs#L179)). 받는 속도와 IDLE의 시점은 baud rate를 따릅니다.
- USART6이 상대편 역할을 합니다. 실물에서는 [4-04](/blog/embedded/modern-recipes/part4-04-clock-setup)의 클럭 설정과 [4-07](/blog/embedded/modern-recipes/part4-07-uart-driver#1-polling-uart)의 핀 설정이 더 필요합니다.

<details>
<summary>실행: run.sh, build.sh, run.resc, f407.repl</summary>

```bash title="run.sh"
# sh run.sh lab_turns [-O0]
set -e
sh build.sh "$@"
rm -f out.txt
renode --config renode.cfg --plain --disable-gui --console run.resc < /dev/null > renode.log 2>&1
cat out.txt
```

```bash title="build.sh"
# sh build.sh lab_turns [-O0]
set -e
arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -mfloat-abi=soft ${2:--O2} -g -Wall -Wextra \
  -ffreestanding -ffunction-sections -fdata-sections -DSTM32F407xx -DLAB=$1 \
  -Icmsis-device-f4/Include -ICMSIS_6/CMSIS/Core/Include \
  -nostartfiles --specs=nano.specs --specs=nosys.specs -Wl,--gc-sections,--no-warn-rwx-segments \
  -T link.ld board.c labs.c rxring.c -o lab.elf
```

```text title="run.resc"
include @Rm0090Dma.cs
mach create "f407"
machine LoadPlatformDescription @f407.repl
emulation SetGlobalQuantum "0.000001"
emulation CreateUARTHub "wire"
connector Connect sysbus.usart1 wire
connector Connect sysbus.usart6 wire
sysbus.usart2 CreateFileBackend $CWD/out.txt true
sysbus LoadELF @lab.elf
emulation RunFor "0.6"
quit
```

```text title="f407.repl"
using "platforms/cpus/stm32f4.repl"

usart1:
    frequency: 84000000
    DMARequest -> dma2rm@44           // USART1_RX: stream 5, channel 4

usart6: UART.STM32_UART @ sysbus <0x40011400, +0x100>
    frequency: 84000000
    -> nvic@71

timer2:
    frequency: 84000000

dma2: @none

dma2rm: DMA.Rm0090Dma @ sysbus 0x40026400
    txByteMicroseconds: 87
    [0-7] -> nvic@[56-60,68-70]
```

</details>

<details>
<summary>DMA2 모델: Rm0090Dma.cs</summary>

```csharp title="Rm0090Dma.cs"
// STM32F405/407 DMA2 for Renode 1.17.1, written from RM0090 Rev 23 chapter 10.
// Covers: CHSEL, circular mode, HTIF/TCIF, direct mode, memory-to-memory.
// Leaves out: FIFO thresholds, bursts, double buffer, priorities, error flags.
using System;
using System.Collections.Generic;
using System.Linq;
using Antmicro.Renode.Core;
using Antmicro.Renode.Logging;
using Antmicro.Renode.Peripherals.Bus;
using Antmicro.Renode.Time;

namespace Antmicro.Renode.Peripherals.DMA
{
    public class Rm0090Dma : IDoubleWordPeripheral, IKnownSize, IGPIOReceiver, INumberedGPIOOutput
    {
        // txByteMicroseconds: how often the USART asks for the next byte
        public Rm0090Dma(IMachine machine, ulong txByteMicroseconds)
        {
            this.machine = machine;
            bus = machine.GetSystemBus(this);
            txByte = TimeInterval.FromMicroseconds(txByteMicroseconds);
            streams = Enumerable.Range(0, 8).Select(_ => new Stream()).ToArray();
            Connections = streams.Select((s, i) => new { s, i })
                                 .ToDictionary(x => x.i, x => (IGPIO)x.s.Irq);
        }

        public IReadOnlyDictionary<int, IGPIO> Connections { get; }
        public long Size => 0x400;

        public void Reset()
        {
            foreach(var s in streams) { s.Cr = s.Ndtr = s.Reload = s.Par = s.M0ar = s.Flags = 0; s.Fcr = 0x21; s.Run++; }
            Update();
        }

        // Request line number = stream * 8 + channel. Other channels are ignored (10.3.3).
        public void OnGPIO(int line, bool level)
        {
            var s = streams[line / 8];
            if(level && (s.Cr & En) != 0 && Dir(s) == 0 && ((s.Cr >> 25) & 7) == line % 8)
            {
                Store(s, s.M0ar, Load(s, s.Par));
                Count(s);
            }
        }

        public uint ReadDoubleWord(long offset)
        {
            if(offset < 0x10) return offset < 8 ? Status((int)offset) : 0;
            var s = streams[(offset - 0x10) / 0x18];
            switch((offset - 0x10) % 0x18)
            {
            case 0x00: return s.Cr;
            case 0x04: return s.Ndtr;
            case 0x08: return s.Par;
            case 0x0C: return s.M0ar;
            case 0x14: return s.Fcr;
            default:   return 0;
            }
        }

        public void WriteDoubleWord(long offset, uint value)
        {
            if(offset < 0x10)                                   // LIFCR, HIFCR
            {
                for(var i = 0; offset >= 8 && i < 4; i++)
                    streams[i + (offset == 12 ? 4 : 0)].Flags &= ~((value >> Shift[i]) & 0x3D);
                Update();
                return;
            }
            var s = streams[(offset - 0x10) / 0x18];
            var reg = (offset - 0x10) % 0x18;
            var running = (s.Cr & En) != 0;
            if(reg == 0 && running)                             // only enables may change now
            {
                s.Cr = (s.Cr & ~0x1Fu) | (value & 0x1F);
                if((value & En) == 0) { s.Run++; s.Flags |= Tc; }    // 10.3.14
            }
            else if(reg == 0)
            {
                s.Cr = value;
                if((value & En) != 0) Start(s);
            }
            else if(running) this.Log(LogLevel.Warning, "register 0x{0:X} is protected while EN=1", offset);
            else if(reg == 0x04) s.Ndtr = s.Reload = value & 0xFFFF;
            else if(reg == 0x08) s.Par = value;
            else if(reg == 0x0C) s.M0ar = value;
            else if(reg == 0x14) s.Fcr = value;
            Update();
        }

        private void Start(Stream s)
        {
            if(s.Ndtr == 0) s.Ndtr = s.Reload;                  // 10.5.6
            if(s.Ndtr == 0) return;
            s.Run++;
            if(Dir(s) == 1)
            {
                s.Preload = Load(s, s.M0ar);                    // direct mode reads one item ahead
                Request(s, s.Run, 0);
            }
            else if(Dir(s) == 2)
            {
                if((s.Cr & Circ) != 0 || (s.Fcr & 4) == 0)
                    this.Log(LogLevel.Warning, "memory-to-memory needs CIRC=0 and DMDIS=1");
                while((s.Cr & En) != 0) { Store(s, s.M0ar, Load(s, s.Par)); Count(s); }
            }
        }

        // The USART takes byte 0 into the shift register and byte 1 into DR at once,
        // then asks again once per byte time.
        private void Request(Stream s, int run, int n)
        {
            if(run != s.Run || (s.Cr & En) == 0) return;
            Store(s, s.Par, s.Preload);
            Count(s);
            Update();
            if((s.Cr & En) == 0) return;
            s.Preload = Load(s, s.M0ar);
            if(n == 0) Request(s, run, 1);
            else machine.ScheduleAction(txByte, _ => Request(s, run, n + 1));
        }

        private void Count(Stream s)                            // load, store, then NDTR-- (10.3.2)
        {
            s.Ndtr--;
            if(s.Ndtr == s.Reload / 2) s.Flags |= Ht;
            if(s.Ndtr == 0)
            {
                s.Flags |= Tc;
                if((s.Cr & Circ) != 0) s.Ndtr = s.Reload;       // 10.3.8
                else s.Cr &= ~En;                               // 10.3.13
            }
            Update();
        }

        // Both sides use PSIZE: in direct mode MSIZE is forced to it (10.3.10).
        private uint Load(Stream s, uint address)
        {
            var size = (s.Cr >> 11) & 3;
            address += Step(s, address == s.Par ? Pinc : Minc);
            return size == 0 ? bus.ReadByte(address) : size == 1 ? bus.ReadWord(address) : bus.ReadDoubleWord(address);
        }

        private void Store(Stream s, uint address, uint value)
        {
            var size = (s.Cr >> 11) & 3;
            address += Step(s, address == s.Par ? Pinc : Minc);
            if(size == 0) bus.WriteByte(address, (byte)value);
            else if(size == 1) bus.WriteWord(address, (ushort)value);
            else bus.WriteDoubleWord(address, value);
        }

        private static uint Step(Stream s, uint increment) =>
            (s.Cr & increment) == 0 ? 0 : (s.Reload - s.Ndtr) << (int)((s.Cr >> 11) & 3);

        private uint Status(int offset)
        {
            uint v = 0;
            for(var i = 0; i < 4; i++) v |= streams[i + offset].Flags << Shift[i];
            return v;
        }

        private void Update()
        {
            foreach(var s in streams)
                s.Irq.Set((s.Flags & Ht) != 0 && (s.Cr & 8) != 0 || (s.Flags & Tc) != 0 && (s.Cr & 16) != 0);
        }

        private static uint Dir(Stream s) => (s.Cr >> 6) & 3;

        private class Stream
        {
            public uint Cr, Ndtr, Reload, Par, M0ar, Fcr = 0x21, Flags, Preload;
            public int Run;
            public GPIO Irq = new GPIO();
        }

        private const uint En = 1, Circ = 1 << 8, Pinc = 1 << 9, Minc = 1 << 10, Ht = 0x10, Tc = 0x20;
        private static readonly int[] Shift = { 0, 6, 16, 22 };
        private readonly IMachine machine;
        private readonly IBusController bus;
        private readonly TimeInterval txByte;
        private readonly Stream[] streams;
    }
}
```

</details>

<details>
<summary>펌웨어: rxring.h, labs.c, board.h, board.c, link.ld</summary>

```c title="rxring.h"
/* rxring.h: read a circular DMA buffer and notice when it was overwritten */
#ifndef RXRING_H
#define RXRING_H
#include <stdbool.h>
#include <stdint.h>

#define RX_HT   0x10u                    /* HTIFx and TCIFx after shifting */
#define RX_TC   0x20u
#define RX_LOST (-1)

typedef struct {
    const volatile uint8_t *buf;
    uint32_t size;                       /* power of two, same value as NDTR */
    volatile uint32_t *ndtr, *status, *clear;
    uint32_t shift;                      /* flag position of the stream: 0, 6, 16 or 22 */
    volatile uint32_t laps;              /* full turns, counted by the interrupt */
    volatile bool late;                  /* a turn may be missing from laps */
    uint32_t taken;                      /* bytes handed to the caller so far */
    uint32_t seen;                       /* highest count returned by written() */
    uint32_t lost;                       /* bytes dropped so far */
} rxring_t;

void rxring_reset(rxring_t *r);          /* while the stream is stopped */
void rxring_isr(rxring_t *r);            /* from DMAx_Streamy_IRQHandler */
int  rxring_take(rxring_t *r, uint8_t *out, uint32_t max);
#endif
```

```c title="labs.c"
/* labs.c: one experiment per build, chosen with -DLAB=lab_xxx */
#include <stdbool.h>
#include <stdio.h>
#include <string.h>
#include "board.h"
#include "rxring.h"

#define RX_LEN 16u
static struct {
    volatile uint8_t rx[RX_LEN];
    volatile uint8_t settings[RX_LEN];   /* the variable that lives next door */
} mem __attribute__((aligned(4)));

static rxring_t ring = {
    .buf = mem.rx, .size = RX_LEN, .ndtr = &DMA2_Stream5->NDTR,
    .status = &DMA2->HISR, .clear = &DMA2->HIFCR, .shift = 6,
};
static uint32_t t0;

/* ---- receive: USART1_RX = DMA2 stream 5, channel 4 ---- */
#define S5_ALL (DMA_HIFCR_CTCIF5 | DMA_HIFCR_CHTIF5 | DMA_HIFCR_CTEIF5 | \
                DMA_HIFCR_CDMEIF5 | DMA_HIFCR_CFEIF5)

static void rx_start(uint32_t extra)
{
    DMA2_Stream5->CR &= ~(DMA_SxCR_EN | DMA_SxCR_HTIE | DMA_SxCR_TCIE);
    while (DMA2_Stream5->CR & DMA_SxCR_EN) {}        /* wait until it really stops */
    USART1->CR3 &= ~USART_CR3_DMAR;
    DMA2->HIFCR = S5_ALL;                            /* stopping sets TCIF as well */
    NVIC_ClearPendingIRQ(DMA2_Stream5_IRQn);
    rxring_reset(&ring);

    DMA2_Stream5->PAR  = (uint32_t)&USART1->DR;      /* from */
    DMA2_Stream5->M0AR = (uint32_t)mem.rx;           /* to */
    DMA2_Stream5->NDTR = RX_LEN;                     /* items, not bytes */
    DMA2_Stream5->FCR  = 0;                          /* direct mode */
    DMA2_Stream5->CR   = (4u << DMA_SxCR_CHSEL_Pos)
                       | DMA_SxCR_MINC | DMA_SxCR_CIRC
                       | DMA_SxCR_HTIE | DMA_SxCR_TCIE | extra;
    DMA2_Stream5->CR  |= DMA_SxCR_EN;

    USART1->BRR = BAUD_115200;
    USART1->CR1 = USART_CR1_UE | USART_CR1_TE | USART_CR1_RE;
    USART1->CR3 |= USART_CR3_DMAR;
    NVIC_EnableIRQ(DMA2_Stream5_IRQn);
}

/* ---- interrupts: note what happened, let main() work ---- */
static volatile uint32_t half_at, full_at;           /* time of the last event, 0 = none */
static volatile bool rx_event;

void DMA2_Stream5_IRQHandler(void)
{
    uint32_t t = now_us(), flags = DMA2->HISR;
    rxring_isr(&ring);
    if (flags & DMA_HISR_HTIF5) half_at = t;
    if (flags & DMA_HISR_TCIF5) full_at = t;
    rx_event = true;
}

void USART1_IRQHandler(void)
{
    if (USART1->SR & USART_SR_IDLE) {
        (void)USART1->DR;                            /* SR then DR clears IDLE */
        rx_event = true;
    }
}

static void show(const char *name, const volatile uint8_t *p, uint32_t n)
{
    pr("%s", name);
    for (uint32_t i = 0; i < n; i++) pr("%c", p[i] >= ' ' && p[i] < 127 ? p[i] : '.');
    pr("\n");
}

/* ---- experiments ---- */
void lab_turns(void)                                 /* who owns which half, and when */
{
    rx_start(0);
    t0 = now_us();
    peer_send("ABCDEFGHIJKLMNOPQRSTUVWXYZ012345", 32);
    for (int events = 0; events < 4; ) {
        if (half_at) { pr("%5lu us  HT  ", half_at - t0); half_at = 0; events++;
                       show("first half  ", mem.rx, 8); }
        if (full_at) { pr("%5lu us  TC  ", full_at - t0); full_at = 0; events++;
                       show("second half ", mem.rx + 8, 8); }
    }
}

void lab_short(void)                                 /* message shorter than a half */
{
    rx_start(0);
    peer_send("hello", 5);
    wait_us(100000);
    pr("after 100 ms: HT %d, TC %d, NDTR %lu\n", half_at != 0, full_at != 0, DMA2_Stream5->NDTR);
    show("in memory:    ", mem.rx, RX_LEN);
}

void lab_slow(void)                                  /* main() is slower than the line */
{
    static struct { bool first; uint32_t from, to; uint8_t got[8]; } log[8];
    int reads = 0;
    rx_start(0);
    t0 = now_us();
    peer_send("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuv", 48);
    while (now_us() - t0 < 8000 && reads < 8) {
        bool first = half_at != 0;
        if (!first && !full_at) continue;
        if (first) half_at = 0; else full_at = 0;
        log[reads].first = first;
        log[reads].from = now_us() - t0;
        for (uint32_t i = 0; i < 8; i++) {
            log[reads].got[i] = mem.rx[first ? i : 8 + i];
            wait_us(150);                            /* parse one byte */
        }
        log[reads++].to = now_us() - t0;
    }
    for (int i = 0; i < reads; i++) {
        pr("%s half, %4lu..%4lu us: ", log[i].first ? "first " : "second", log[i].from, log[i].to);
        show("", log[i].got, 8);
    }
}

static uint32_t position_only(uint32_t read_pos)     /* how much is new, from NDTR alone */
{
    uint32_t write_pos = RX_LEN - DMA2_Stream5->NDTR;
    return (write_pos - read_pos) & (RX_LEN - 1);
}

void lab_laps(void)                                  /* arrived vs. what each reader says */
{
    static const uint8_t arrived[] = { 5, 15, 16, 21, 37, 37 };
    uint8_t out[RX_LEN];
    pr("arrived  NDTR only  rxring_take\n");
    for (unsigned k = 0; k < sizeof arrived; k++) {
        bool blocked = k == 5;                       /* the DMA interrupt cannot run */
        rx_start(0);
        if (blocked) __disable_irq();
        for (uint32_t i = 0; i < arrived[k]; i++) peer_send("x", 1);
        wait_us((arrived[k] + 2u) * BYTE_US);
        uint32_t naive = position_only(0);
        __enable_irq();
        int r = rxring_take(&ring, out, sizeof out);
        pr("%7u  %9lu  %d", arrived[k], naive, r);
        if (r < 0) pr(", dropped %lu", ring.lost);
        pr("%s\n", blocked ? "   (interrupts were off)" : "");
    }
}

/* ---- transmit: USART1_TX = DMA2 stream 7, channel 4 ---- */
#define S7_ALL (DMA_HIFCR_CTCIF7 | DMA_HIFCR_CHTIF7 | DMA_HIFCR_CTEIF7 | \
                DMA_HIFCR_CDMEIF7 | DMA_HIFCR_CFEIF7)
static volatile bool tx_busy;

void DMA2_Stream7_IRQHandler(void)
{
    DMA2->HIFCR = S7_ALL;
    tx_busy = false;                                 /* finished, or stopped by an error */
}

static void tx_start(const char *text, uint32_t len)
{
    tx_busy = true;
    DMA2->HIFCR = S7_ALL;
    DMA2_Stream7->PAR  = (uint32_t)&USART1->DR;      /* to */
    DMA2_Stream7->M0AR = (uint32_t)text;             /* from */
    DMA2_Stream7->NDTR = len;
    DMA2_Stream7->CR   = (4u << DMA_SxCR_CHSEL_Pos)
                       | DMA_SxCR_DIR_0 | DMA_SxCR_MINC | DMA_SxCR_TCIE | DMA_SxCR_TEIE;
    USART1->SR = ~USART_SR_TC;                       /* forget the TC of the last message */
    __DSB();                                         /* text must be in memory first */
    DMA2_Stream7->CR  |= DMA_SxCR_EN;
}

static void tx_init(void)
{
    USART1->BRR = BAUD_115200;
    USART1->CR1 = USART_CR1_UE | USART_CR1_TE | USART_CR1_RE;
    USART1->CR3 |= USART_CR3_DMAT;
    NVIC_EnableIRQ(DMA2_Stream7_IRQn);
}

static void on_the_wire(const char *name)
{
    char seen[64];
    wait_us(3000);
    uint32_t n = peer_received(seen, sizeof seen);
    show(name, (uint8_t *)seen, n);
}

static char line[16];
static void report(int tenths, bool wait)
{
    while (wait && tx_busy) {}
    int n = snprintf(line, sizeof line, "T=%d.%d C;", tenths / 10, tenths % 10);
    tx_start(line, (uint32_t)n);
}

static void __attribute__((noinline)) report_from_stack(void)
{
    char text[16];
    int n = snprintf(text, sizeof text, "T=21.5 C;");
    __asm volatile("" : : "r"(text) : "memory");     /* the DMA will read text */
    tx_start(text, (uint32_t)n);
}                                                    /* text is gone, the DMA is not */

static void __attribute__((noinline)) other_work(void)
{
    volatile char scratch[48];
    for (unsigned i = 0; i < sizeof scratch; i++) scratch[i] = '#';
}

void lab_tx(void)                                    /* the buffer changes while it is sent */
{
    tx_init();
    tx_start(line, (uint32_t)snprintf(line, sizeof line, "T=21.5 C;"));
    snprintf(line, sizeof line, "T=98.7 C;");        /* next value, same buffer */
    on_the_wire("changed too early: ");
    report_from_stack();
    other_work();
    on_the_wire("buffer on stack:   ");
    tx_busy = false;
    report(215, true);
    report(987, true);
    on_the_wire("waited for TC:     ");
}

void lab_width(void)                                 /* NDTR counts items, not bytes */
{
    memset((void *)mem.settings, 's', RX_LEN);
    rx_start(DMA_SxCR_PSIZE_0);                      /* half-word on both sides */
    peer_send("ABCDEFGHIJKLMNOP", 16);
    wait_us(18 * BYTE_US);
    show("rx:       ", mem.rx, RX_LEN);
    show("settings: ", mem.settings, RX_LEN);
}

/* ---- memory to memory: DMA2 only, FIFO mode, not circular ---- */
bool dma_copy_words(uint32_t *dst, const uint32_t *src, uint16_t words)
{
    if (words == 0) return true;                     /* NDTR = 0 would never finish */
    DMA2_Stream0->CR &= ~DMA_SxCR_EN;
    while (DMA2_Stream0->CR & DMA_SxCR_EN) {}
    DMA2->LIFCR = DMA_LIFCR_CTCIF0 | DMA_LIFCR_CHTIF0 | DMA_LIFCR_CTEIF0
                | DMA_LIFCR_CDMEIF0 | DMA_LIFCR_CFEIF0;
    DMA2_Stream0->PAR  = (uint32_t)src;              /* PAR is the source here */
    DMA2_Stream0->M0AR = (uint32_t)dst;
    DMA2_Stream0->NDTR = words;
    DMA2_Stream0->FCR  = DMA_SxFCR_DMDIS | DMA_SxFCR_FTH;
    DMA2_Stream0->CR   = DMA_SxCR_DIR_1 | DMA_SxCR_PINC | DMA_SxCR_MINC
                       | DMA_SxCR_PSIZE_1 | DMA_SxCR_MSIZE_1;
    __DSB();                                         /* src must be in memory first */
    DMA2_Stream0->CR  |= DMA_SxCR_EN;
    uint32_t flags;
    do flags = DMA2->LISR; while (!(flags & (DMA_LISR_TCIF0 | DMA_LISR_TEIF0)));
    __DMB();                                         /* read dst only after the flag */
    return !(flags & DMA_LISR_TEIF0);
}

void lab_copy(void)
{
    static uint32_t src[8], dst[10];
    for (int i = 0; i < 8; i++) src[i] = 0x1000u + (uint32_t)i;
    dst[8] = dst[9] = 0xEEEE;
    bool ok = dma_copy_words(dst, src, sizeof src / sizeof src[0]);
    pr("done %d, same %d, next word %04lx\n", ok, memcmp(src, dst, sizeof src) == 0, dst[8]);
}

static uint32_t sent, good, bad, losses;
static uint8_t expect;

static void drain(void)
{
    uint8_t out[8];
    int n;
    for (;;) {
        uint32_t before = ring.lost;
        n = rxring_take(&ring, out, sizeof out);
        if (n == 0) return;
        if (n == RX_LOST) { expect += (uint8_t)(ring.lost - before); losses++; }
        for (int i = 0; i < n; i++) { if (out[i] == expect++) good++; else bad++; }
    }
}

void lab_ring(void)                                  /* the finished driver under load */
{
    uint32_t seed = 410;
    rx_start(0);
    USART1->CR1 |= USART_CR1_IDLEIE;                 /* tell us about short messages */
    NVIC_EnableIRQ(USART1_IRQn);
    for (int message = 1; message <= 500; message++) {
        bool stall = message % 100 == 0;             /* main() is away for 5 ms */
        seed = seed * 1103515245u + 12345u;
        uint32_t len = stall ? 40 : 1 + (seed >> 16) % 12;
        for (uint32_t i = 0; i < len; i++, sent++) { uint8_t b = (uint8_t)sent; peer_send(&b, 1); }
        if (stall) wait_us(5000);
        for (uint32_t t = now_us(); now_us() - t < (len + 3) * BYTE_US; )
            if (rx_event) { rx_event = false; drain(); }
    }
    pr("sent %lu, good %lu, wrong %lu\n", sent, good, bad);
    pr("lost %lu bytes in %lu reports\n", ring.lost, losses);
}

int main(void)
{
    board_init();
    LAB();
    pr("end\n");
    return 0;
}
```

```c title="board.h"
/* board.h: helpers shared by the experiments */
#ifndef BOARD_H
#define BOARD_H
#include <stdint.h>
#include "stm32f4xx.h"

#define BAUD_115200 729u                 /* PCLK2 84 MHz / 115200, see 4-07 */
#define BYTE_US     87u                  /* 10 bits at 115200 baud */

void     board_init(void);
void     pr(const char *fmt, ...);       /* report on USART2 */
uint32_t now_us(void);
void     wait_us(uint32_t us);           /* stands for other work */
void     peer_send(const void *data, uint32_t len);   /* USART6 -> USART1 RX */
uint32_t peer_received(char *out, uint32_t max);      /* USART1 TX -> USART6 */
#endif
```

```c title="board.c"
/* board.c: startup and helpers for the Renode STM32F4 platform */
#include <stdarg.h>
#include <stdio.h>
#include "board.h"

extern uint32_t _sdata, _edata, _sidata, _sbss, _ebss, _estack;
int main(void);
void DMA2_Stream5_IRQHandler(void), DMA2_Stream7_IRQHandler(void), USART1_IRQHandler(void);
static void fault(void) { for (;;) {} }

void Reset_Handler(void)
{
    uint32_t *src = &_sidata;
    for (uint32_t *p = &_sdata; p < &_edata; p++) *p = *src++;
    for (uint32_t *p = &_sbss; p < &_ebss; p++) *p = 0;
    main();
    for (;;) __WFI();
}
__attribute__((section(".vectors"), used))
const void *const vectors[16 + 82] = {
    &_estack, Reset_Handler, fault, fault, fault, fault, fault,
    [16 + USART1_IRQn]      = USART1_IRQHandler,
    [16 + DMA2_Stream5_IRQn] = DMA2_Stream5_IRQHandler,
    [16 + DMA2_Stream7_IRQn] = DMA2_Stream7_IRQHandler,
};

void board_init(void)
{
    /* A board also needs the 168 MHz clock (4-04) and the pins (4-07). */
    RCC->AHB1ENR |= RCC_AHB1ENR_DMA2EN;
    RCC->APB1ENR |= RCC_APB1ENR_USART2EN | RCC_APB1ENR_TIM2EN;
    RCC->APB2ENR |= RCC_APB2ENR_USART1EN | RCC_APB2ENR_USART6EN;
    USART2->BRR = 365;
    USART2->CR1 = USART_CR1_UE | USART_CR1_TE;
    USART6->BRR = BAUD_115200;
    USART6->CR1 = USART_CR1_UE | USART_CR1_TE | USART_CR1_RE;
    TIM2->PSC = 83;                      /* 1 MHz */
    TIM2->ARR = 0xFFFFFFFFu;
    TIM2->EGR = TIM_EGR_UG;
    TIM2->CR1 = TIM_CR1_CEN;
}

uint32_t now_us(void) { return TIM2->CNT; }
void wait_us(uint32_t us) { for (uint32_t t = now_us(); now_us() - t < us; ) {} }

void pr(const char *fmt, ...)
{
    char line[160];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(line, sizeof line, fmt, ap);
    va_end(ap);
    for (const char *p = line; *p; p++) {
        while (!(USART2->SR & USART_SR_TXE)) {}
        USART2->DR = (uint8_t)*p;
    }
}

void peer_send(const void *data, uint32_t len)
{
    for (const uint8_t *p = data; len--; p++) {
        while (!(USART6->SR & USART_SR_TXE)) {}
        USART6->DR = *p;
    }
}

uint32_t peer_received(char *out, uint32_t max)
{
    uint32_t n = 0;
    while (n < max - 1 && (USART6->SR & USART_SR_RXNE)) out[n++] = (char)USART6->DR;
    out[n] = 0;
    return n;
}
```

```text title="link.ld"
ENTRY(Reset_Handler)
MEMORY {
  FLASH (rx)  : ORIGIN = 0x08000000, LENGTH = 1M
  RAM   (rwx) : ORIGIN = 0x20000000, LENGTH = 112K
}
_estack = ORIGIN(RAM) + LENGTH(RAM);
SECTIONS {
  .text : { KEEP(*(.vectors)) *(.text* .rodata*) } > FLASH
  .ARM.exidx : { *(.ARM.exidx*) } > FLASH
  .data : { . = ALIGN(4); _sdata = .; *(.data*) . = ALIGN(4); _edata = .; } > RAM AT > FLASH
  _sidata = LOADADDR(.data);
  .bss (NOLOAD) : { . = ALIGN(4); _sbss = .; *(.bss* COMMON) . = ALIGN(8); _ebss = .; } > RAM
  end = .;
}
```

</details>

<details>
<summary>PC에서 돌리는 시험: test_rxring.c, test.sh</summary>

```c title="test_rxring.c"
/* test_rxring.c: rxring.c against a DMA model that may move before every register read */
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include "rxring.h"

enum { SIZE = 16, SLOTS = 6 };
static uint8_t mem[SIZE];
static uint32_t made, status, hidden;    /* bytes stored, ISR bits, TCIF not visible yet */
static int irq_on, early, delayed;       /* how the hardware timing can differ */
static int gap;                          /* bytes between read and clear in the ISR */
static int step[SLOTS], slot, in_isr;
static rxring_t r;

static uint8_t value(uint32_t i) { return (uint8_t)(i * 37 >> 2); }
static void interrupt(void)
{
    if (in_isr) return;
    for (in_isr = 1; irq_on && status; ) rxring_isr(&r);
    in_isr = 0;
}
static void dma_byte(void)
{
    status |= hidden; hidden = 0;
    mem[made % SIZE] = value(made);
    made++;
    if (made % SIZE == SIZE / 2) status |= RX_HT;
    if (made % SIZE == 0) { if (delayed) hidden = RX_TC; else status |= RX_TC; }
    interrupt();
}
static void dma_moves(void)
{
    if (in_isr) return;
    for (int n = slot < SLOTS ? step[slot] : 0; n--; ) dma_byte();
    if (++slot % 5 == 0) { status |= hidden; hidden = 0; interrupt(); }
    if (early) mem[made % SIZE] = value(made);   /* stored, NDTR not updated yet */
}
static void clear(uint32_t flags)
{
    int n = gap;
    for (gap = 0; n--; ) dma_byte();     /* a higher interrupt held us here */
    status &= ~flags;
}
static uint32_t read_left(void)  { dma_moves(); return SIZE - made % SIZE; }
static uint32_t read_flags(void) { dma_moves(); return status; }
#define RX_LEFT(r)     read_left()
#define RX_FLAGS(r)    read_flags()
#define RX_CLEAR(r, f) clear(f)
#include "rxring.c"

int main(void)
{
    static const int steps[4] = { 0, 1, 5, 17 };
    unsigned long cases = 0, wrong = 0, reported = 0, needless = 0;
    for (int irq = 0; irq < 4; irq++)      /* off, on, off after 8 bytes, on with a gap */
    for (int mode = 0; mode < 4; mode++)
    for (int wrap = 0; wrap < 2; wrap++)               /* count from 0, or across 2^32 */
    for (uint32_t taken = 0; taken < SIZE; taken++)
    for (uint32_t backlog = 0; backlog <= 40; backlog++)
    for (int code = 0; code < 1 << (2 * SLOTS); code++, cases++) {
        memset(&r, 0, sizeof r);
        r.buf = mem; r.size = SIZE;
        status = hidden = 0; gap = 0;
        irq_on = 1; early = delayed = 0;
        made = wrap ? 0u - 2 * SIZE : 0;
        r.laps = made / SIZE;
        for (uint32_t i = 0; i < taken; i++) dma_byte();
        r.taken = r.seen = made;
        irq_on = irq != 0; early = mode & 1; delayed = mode >> 1;
        gap = irq == 3 ? SIZE + 1 : 0;
        uint32_t first = made;
        for (uint32_t i = 0; i < backlog; i++) { if (irq == 2 && i == 8) irq_on = 0; dma_byte(); }
        if (irq == 2) irq_on = 0;
        for (int i = 0; i < SLOTS; i++) step[i] = steps[code >> (2 * i) & 3];
        slot = 0;

        uint8_t out[SIZE];
        int n = rxring_take(&r, out, SIZE);
        for (int i = 0; i < n; i++) wrong += out[i] != value(first + (uint32_t)i);
        if (n != RX_LOST) continue;
        reported++;
        needless += made - first < SIZE;
        wrong += r.lost > made - first;                /* a lower bound, never too high */
        slot = SLOTS;
        n = rxring_take(&r, out, SIZE);                /* reading resumes at the right byte */
        for (int i = 0; i < n; i++) wrong += out[i] != value(made - (uint32_t)n + (uint32_t)i);
    }
    printf("%lu cases, %lu wrong, %lu losses reported (%lu needless)\n",
           cases, wrong, reported, needless);
    return wrong != 0;
}
```

```bash title="test.sh"
# sh test.sh: the driver first, then six ways to break it
try() { cc -O2 -Wall -Wextra -o t test_rxring.c && ./t; }
try
cp rxring.c rxring.ok
broken() { echo "- $1"; sed "$2" rxring.ok > rxring.c; try; cp rxring.ok rxring.c; }
broken "a full turn still counts as safe"   's/< r->size/<= r->size/'
broken "no second look after the copy"      's/if (behind < r->size \&\& !r->late)/if (behind + 1)/'
broken "ignore HT and TC seen together"     's/r->late = true/(void)0/'
broken "ignore a turn the interrupt has not counted"   's/if (flags & RX_TC) laps++/(void)0/'
broken "ignore a flag that arrives inside the interrupt" 's/ || RX_FLAGS(r)) r->late/) r->late/'
broken "ignore a count that went backwards"         's/(int32_t)(now - r->seen) < 0/0/'
rm rxring.ok
```

`test.sh`의 출력입니다. M2 Pro에서 2분 남짓 걸렸습니다. 첫 줄이 원래 코드이고, 나머지는 망가뜨린 코드입니다. `wrong`이 0이 아니면 시험이 결함을 잡은 것입니다. `needless`는 데이터가 멀쩡한데 유실이라고 한 횟수입니다.

```text
85983232 cases, 0 wrong, 84903300 losses reported (262940 needless)
- a full turn still counts as safe
85983232 cases, 30560 wrong, 84782672 losses reported (262940 needless)
- no second look after the copy
85983232 cases, 1152016 wrong, 83025880 losses reported (168088 needless)
- ignore HT and TC seen together
85983232 cases, 59212202 wrong, 77909020 losses reported (0 needless)
- ignore a turn the interrupt has not counted
85983232 cases, 199784 wrong, 84821524 losses reported (262940 needless)
- ignore a flag that arrives inside the interrupt
85983232 cases, 1619236 wrong, 84726700 losses reported (262940 needless)
- ignore a count that went backwards
85983232 cases, 12340 wrong, 84916556 losses reported (288888 needless)
```

</details>

## 정리

- DMA에 넘긴 버퍼는 돌려받기 전까지 읽지도 고치지도 않습니다. 절반씩 읽으면 HT와 TC가, `NDTR`로 세면 DMA가 지나간 위치가 돌려받았다는 표시입니다. 돌려받은 절반에는 마감이 있고, 그 길이는 절반의 바이트 수 × 한 바이트 시간입니다.
- 인터럽트는 "가서 보라"는 신호로만 씁니다. 짧은 메시지를 위해 IDLE을 더하고, 개수는 `NDTR`과 바퀴 수로 셉니다.
- 덮어쓰기에는 오류 플래그가 없습니다. 복사한 뒤 밀린 양이 버퍼 크기보다 작은지 다시 확인해야 알 수 있습니다.
- `NDTR`은 바이트가 아니라 항목의 수입니다. 버퍼는 `static`으로, 폭에 맞춰 정렬하고, DMA가 닿는 SRAM에 둡니다.

다음 편은 **저전력 모드**입니다. CPU가 할 일이 없을 때 Sleep, Stop, Standby 가운데 무엇으로 쉬고 무엇으로 깨울지 고릅니다.

## 근거 자료

- ST [RM0090 Rev 23](https://www.st.com/resource/en/reference_manual/dm00031020.pdf): 2.3.1절(CCM), 10.3.2 ~ 10.3.18절(DMA의 동작, Table 43 ~ 50), 10.5절(레지스터), 13.8.1절(ADC와 DMA), 30.3.13절과 30.6.1절(USART와 DMA, IDLE)
- STM32F4 HAL v1.8.3: [`stm32f4xx_hal_dma.c` L513 ~ L572](https://github.com/STMicroelectronics/stm32f4xx-hal-driver/blob/v1.8.3/Src/stm32f4xx_hal_dma.c#L513-L572)(`HAL_DMA_Abort()`: 인터럽트를 끄고, 멈추고, 기다리고, 지우는 순서), [`stm32f4xx_hal_dma.h` L69 ~ L95](https://github.com/STMicroelectronics/stm32f4xx-hal-driver/blob/v1.8.3/Inc/stm32f4xx_hal_dma.h#L69-L95)(원형 모드, 직접 모드, 버스트의 제약)
- [CMSIS device header `stm32f407xx.h` v2.6.10](https://github.com/STMicroelectronics/cmsis-device-f4/blob/v2.6.10/Include/stm32f407xx.h#L5811-L5850)(`DMA_SxCR`의 비트 위치)
- Renode 1.17.1의 [`STM32DMA.cs`](https://github.com/renode/renode-infrastructure/blob/137582ff0564c25f0bf3ea24870018c87a66f88c/src/Emulator/Peripherals/Peripherals/DMA/STM32DMA.cs), [`STM32_UART.cs`](https://github.com/renode/renode-infrastructure/blob/137582ff0564c25f0bf3ea24870018c87a66f88c/src/Emulator/Peripherals/Peripherals/UART/STM32_UART.cs)

## 관련 항목

- [4-07: UART 드라이버](/blog/embedded/modern-recipes/part4-07-uart-driver) — 같은 USART1을 폴링·인터럽트·DMA로 다루는 코드와 방식을 고르는 계산
- [2-06: ARM 캐시](/blog/embedded/modern-recipes/part2-06-arm-cache) — 캐시가 있는 코어에서 주인을 바꿀 때의 순서와 이유
- [8-04: DMA-Friendly Allocator](/blog/embedded/modern-recipes/part8-04-dma-allocator) — 버퍼가 여러 개일 때 주인을 상태로 기록하는 pool
- [11-08: DMA Completion](/blog/embedded/modern-recipes/part11-08-dma-completion) — 완료를 인터럽트로 받을지 폴링으로 볼지, 고리 모양 큐로 받을지
- [9-01: Lock-free ring](/blog/embedded/modern-recipes/part9-01-lock-free-ring) — 쓰는 쪽도 CPU일 때의 ring buffer와, DMA가 쓰는 쪽일 때 달라지는 조건
- [Perf Eng 3-03: DMA 전송 설계](/blog/embedded/performance-engineering/part3-03-dma-performance) — 더블 버퍼의 재사용 시한과 버스트, 연결 목록
- [12-10: Zero-Copy 카메라](/blog/embedded/modern-recipes/part12-10-zero-copy-camera) — 여러 장치가 버퍼 하나를 돌려 쓰는 Linux의 경우
