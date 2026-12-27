---
title: "Bus Contention 진단 — Arbitration·QoS·Starvation 측정"
slug: "embedded/performance-engineering/part3-02-bus-contention"
date: 2026-04-25T09:01:00
description: "DMA를 켜자 손대지 않은 코드가 느려졌을 때, 버스 때문인지 확인하고 우선순위·버스트 길이·전송 간격 가운데 무엇을 바꿀지 Verilog 모델과 STM32H743 문서로 정합니다."
series: "Embedded Performance Engineering"
seriesOrder: 20
tags: [bus, contention, arbitration, qos, starvation]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **CPU의 우선순위를 가장 높여도 이미 시작한 DMA 버스트는 끊지 못합니다.** 그래서 CPU가 한 번에 가장 오래 기다리는 시간은 우선순위보다 버스트 길이가 정합니다. 버스트를 줄이면 평균도 함께 줄어듭니다. 그래도 모자라면 DMA의 전송 간격을 벌리거나 데이터를 다른 메모리로 옮깁니다.

## 어떤 문제를 푸는가

카메라 프레임을 DMA로 복사하기 시작하자 모터 제어 인터럽트가 가끔 늦습니다. 제어 코드는 한 줄도 바꾸지 않았습니다. CPU 사용률도 그대로입니다. DMA는 CPU 일을 덜어 주는 장치인데 왜 CPU가 느려졌을까요?

CPU와 DMA가 같은 메모리를 쓰기 때문입니다. 메모리로 들어가는 문은 하나이고 한 번에 한쪽만 지나갑니다. 이렇게 같은 곳을 두고 기다리는 일을 **경합**(contention), 누가 먼저 지나갈지 정하는 회로를 **중재기**(arbiter)라고 합니다.

[3-01](/blog/embedded/performance-engineering/part3-01-bus-architecture)에서는 CPU 혼자 버스를 쓸 때를 계산했습니다. 이 글은 DMA를 더해 세 가지에 답합니다.

1. CPU가 얼마나 더 기다리는가
2. 우선순위, 버스트 길이, 전송 간격 가운데 무엇을 바꾸면 줄어드는가
3. 느려진 원인이 버스인지 내 보드에서 어떻게 확인하는가

예로 드는 칩은 STM32H743입니다. 64비트 AXI 버스에 달린 AXI SRAM을 넷이 함께 씁니다. Cortex-M7, 메모리 복사용 DMA인 MDMA(Master DMA), 그림을 채우고 복사하는 DMA2D, 화면에 픽셀을 내보내는 LTDC(LCD-TFT Display Controller)입니다.

## 옆에서 복사만 해도 읽기가 늦어집니다

먼저 경합이 얼마나 큰지 봅니다. M2 Pro에서 스레드 하나는 256 MB 안을 무작위로 따라가며 한 번에 하나씩 읽고, 옆의 스레드들은 각자 128 MB를 계속 `memcpy`합니다. 앞의 스레드가 읽기 한 건에 쓴 시간을 두 번씩 쟀습니다(`clang -O2`, 측정 중 load average 10 안팎).

| 복사하는 스레드 | 읽기 한 건 (2회) | 복사 대역폭 합계 (2회) |
|---:|---|---|
| 0 | 121.0, 122.3 ns | — |
| 1 | 165.6, 167.7 ns | 85.6, 80.7 GB/s |
| 2 | 190.5, 224.0 ns | 110.6, 93.9 GB/s |
| 4 | 264.0, 476.5 ns | 116.8, 73.2 GB/s |
| 6 | 299.7, 558.9 ns | 136.8, 86.3 GB/s |

복사하는 스레드가 하나만 있어도 읽기가 37% 늦어지고, 여섯이면 약 2.5~4.6배가 됩니다. 읽는 쪽은 대역폭을 거의 쓰지 않으므로, 제 몫이 모자란 것이 아니라 **남의 요청 뒤에서 줄을 섰다**고 볼 수 있습니다.

이 숫자를 MCU에 옮겨 쓸 수는 없습니다. M2 Pro의 메모리는 DRAM이고 길이도 구조도 다릅니다. 여기서 가져갈 것은 하나입니다. 내 코드가 그대로여도 옆에서 메모리를 쓰면 느려진다는 점입니다. 같은 실험을 해 보려면 [3-12의 `memlat.c`](/blog/embedded/performance-engineering/part3-12-cxl-mem-latency)를 씁니다. `./memlat -m 256`과 `./memlat -m 256 -t 4`를 비교하면 됩니다. 옆 스레드가 복사 대신 읽기를 한다는 점만 다릅니다.

## 시작한 버스트는 끝까지 갑니다

MCU로 돌아옵니다. DMA는 데이터를 하나씩 옮기지 않고 여러 번을 묶은 버스트(burst)로 옮깁니다. AXI에서는 한 번 시작한 버스트를 [도중에 끝낼 수 없습니다](https://documentation-service.arm.com/static/6425706579edab6d64fb6f54)(IHI 0022E A3.4.1절). 중재기가 고를 기회는 버스트와 버스트 사이에만 옵니다.

![DMA 버스트가 16번 전송일 때는 시작 직후에 온 CPU 요청이 최우선이어도 14주기를 기다리고, 4번 전송으로 나누면 2주기만 기다리는 시간표](/images/blog/perf-eng/diagrams/part3-02-burst-wait.svg)

위쪽 그림에서 CPU의 우선순위는 가장 높습니다. 그래도 요청이 DMA 버스트의 앞부분에 도착하면 끝날 때까지 기다립니다. 엘리베이터 문이 닫힌 뒤에 도착한 것과 같습니다. 줄의 맨 앞에 서도 이미 떠난 엘리베이터는 다녀와야 합니다. 아래쪽처럼 버스트를 넷으로 나누면 고를 기회가 네 배로 자주 옵니다.

### 모델로 세 가지를 바꿔 봅니다

그림을 Verilog로 옮겨 오래 돌려 봅니다. 문은 하나이고, DMA는 버스트를 마치자마자 다음 것을 요청합니다. CPU는 32 B 캐시 라인을 4번에 나눠 읽고, 잠깐 계산한 뒤 또 읽습니다. 메모리의 응답 시간은 뺐습니다. 출력에 나오는 `waits`는 경합 때문에 **더해진** 시간만입니다.

```verilog title="bus_share_tb.v"
`timescale 1ns/1ps
// One memory port shared by a CPU (master 0) and busy DMA masters (1..DMAS).
module bus_share_tb;
  parameter integer POLICY = 1;     // 0: CPU first, 1: least recently used, 2: DMA first
  parameter integer DMAS   = 1;
  parameter integer BEATS  = 16;    // transfers per DMA burst
  parameter integer GAP    = 0;     // idle cycles a DMA inserts after each burst
  parameter integer RUN    = 1;     // back-to-back reads before the CPU computes
  localparam integer LINE = 4, CYCLES = 100000;   // CPU reads 32 bytes = 4 transfers

  reg clk = 0;
  always #5 clk = ~clk;

  integer t = 0, left = 0, who = -1, m, pick;
  integer ready [0:7], last [0:7];  // next request time, last grant time
  integer reads = 0, waits = 0, worst = 0, moved = 0;
  initial for (m = 0; m < 8; m = m + 1) begin ready[m] = m ? 0 : 10; last[m] = m - 8; end

  always @(posedge clk) begin
    if (left == 0) begin            // a burst that has started is never cut
      pick = -1;
      for (m = 0; m <= DMAS; m = m + 1)
        if (t >= ready[m]) begin
          if (pick < 0) pick = m;
          else if (POLICY == 2 && pick == 0) pick = m;
          else if (!(POLICY == 0 && pick == 0) && last[m] < last[pick]) pick = m;
        end
      who = pick;
      if (who == 0) begin
        reads = reads + 1; waits = waits + t - ready[0];
        if (t - ready[0] > worst) worst = t - ready[0];
        left = LINE; ready[0] = t + LINE;
        if (reads % RUN == 0) ready[0] = ready[0] + 8 + reads % 23;   // compute
      end else if (who > 0) begin
        left = BEATS; ready[who] = t + BEATS + GAP;
      end
      if (who >= 0) last[who] = t;
    end
    if (left > 0) left = left - 1;
    if (who > 0) moved = moved + 1;
    t = t + 1;
    if (t == CYCLES) begin
      if (reads == 0) $write("CPU never served       ");
      else $write("CPU waits %5.1f, max %3d", 1.0 * waits / reads, worst);
      $display("  DMA %5.1f%%", 100.0 * moved / t);
      $finish(0);
    end
  end
endmodule
```

`POLICY`는 우선순위, `BEATS`는 버스트 길이, `GAP`은 DMA가 버스트 뒤에 쉬는 시간입니다. `RUN`은 CPU가 계산하기 전에 이어서 읽는 라인 수로, 먼저 1로 둡니다. 하나씩 바꿔 실행합니다.

```bash
# Icarus Verilog 13.0. Repeat with other values, e.g. -Pbus_share_tb.GAP=48
iverilog -g2005 -Pbus_share_tb.POLICY=0 -Pbus_share_tb.BEATS=16 -o b.vvp bus_share_tb.v
vvp -n b.vvp
```

```text
CPU waits   6.7, max  15  DMA  86.5%
```

열한 가지 조건의 결과를 모았습니다. 단위는 버스 클록 주기이고, 마지막 열은 DMA가 문을 쓴 시간의 비율입니다.

| 먼저 보내는 쪽 | DMA 수 | 버스트 | 쉬는 시간 | CPU 평균 대기 | 최대 대기 | DMA 몫 |
|---|---:|---:|---:|---:|---:|---:|
| DMA | 1 | 16 | 0 | 끝까지 못 읽음 | — | 100% |
| 가장 오래 못 쓴 쪽 | 1 | 16 | 0 | 6.7 | 15 | 86.5% |
| CPU | 1 | 16 | 0 | 6.7 | 15 | 86.5% |
| 가장 오래 못 쓴 쪽 | 2 | 16 | 0 | 13.0 | 24 | 88.9% |
| CPU | 2 | 16 | 0 | 6.7 | 15 | 86.5% |
| CPU | 1 | 4 | 0 | 1.5 | 3 | 83.7% |
| CPU | 1 | 64 | 0 | 45.0 | 56 | 94.1% |
| CPU | 1 | 256 | 0 | 237.1 | 248 | 98.5% |
| CPU | 1 | 16 | 16 | 5.2 | 15 | 49.3% |
| CPU | 1 | 16 | 48 | 2.2 | 13 | 24.8% |
| CPU | 1 | 4 | 12 | 0.9 | 3 | 24.8% |

### 우선순위: 굶는 것은 막지만 최대는 못 줄입니다

첫 줄에서 CPU는 한 번도 읽지 못했습니다. 쉬지 않는 DMA가 늘 먼저이기 때문입니다. 이렇게 한쪽이 끝없이 밀리는 상태를 굶주림(starvation)이라고 합니다. 번갈아 쓰게만 해도 이 문제는 사라집니다.

그다음 효과는 **CPU가 읽기를 얼마나 몰아서 하는지**에 달렸습니다. 위의 표에서는 DMA가 하나일 때 CPU를 최우선으로 올려도 6.7과 15가 그대로입니다. 이 CPU는 한 라인을 읽을 때마다 8주기 이상 계산하므로, 그사이에 DMA가 다음 버스트를 이미 시작합니다. 새치기할 순간이 없습니다.

캐시 미스가 몰리면 달라집니다. `RUN=4`로 두어 네 라인을 이어서 읽게 했습니다. 버스트는 16번 전송, DMA는 하나입니다.

| 먼저 보내는 쪽 | CPU 평균 대기 | 최대 대기 | DMA 몫 |
|---|---:|---:|---:|
| 가장 오래 못 쓴 쪽 | 13.7 | 16 | 82.2% |
| CPU | 1.7 | 15 | 61.7% |

번갈아 쓰면 CPU는 라인마다 DMA 버스트 하나를 기다립니다. CPU가 최우선이면 처음 한 번만 기다리고 나머지 셋은 바로 이어서 읽습니다. 평균이 8분의 1로 줄어든 대신 DMA의 몫도 줄었습니다. DMA가 둘일 때도 같은 까닭으로 효과가 있습니다. 번갈아 쓰면 두 버스트를 다 기다리는 일이 생기고, CPU를 올리면 하나로 줄어듭니다.

어느 경우든 **최대 대기는 거의 그대로입니다.** 이미 시작한 버스트는 우선순위로 끊지 못하기 때문입니다.

### 버스트 길이: 최대와 평균을 함께 줄입니다

CPU가 최우선이라면 가장 나쁜 경우는 버스트가 막 시작한 직후에 도착하는 것이고, 대기는 버스트 길이보다 1주기 짧습니다. 16번 전송에서 15주기, 4번 전송에서 3주기입니다. 64와 256에서 최대가 조금 작은 것은 이 모델의 CPU가 앞의 읽기 뒤에 8주기 이상 계산해서, 버스트의 맨 앞에는 도착하지 않기 때문입니다. DMA가 둘일 때 최대가 32가 아니라 24인 것도 같은 까닭입니다.

평균도 함께 줄어듭니다. 16번에서 4번으로 줄이자 6.7이 1.5가 됐는데, DMA의 몫은 86.5%에서 83.7%로 거의 그대로입니다. DMA가 문을 똑같이 오래 써도, 한 번 마주쳤을 때 남은 버스트가 짧기 때문입니다.

버스 클록이 200 MHz라면 256번짜리 버스트의 248주기는 1.24 µs입니다. 캐시에서 못 찾은 라인이 20개인 인터럽트 처리 코드가 매번 이만큼 기다리면 25 µs가 늘어납니다. 16번이면 20개를 모두 최대로 기다려도 1.5 µs입니다(계산).

버스트를 줄인다고 공짜는 아닙니다. 이 모델은 메모리의 응답 시간을 뺐지만, 3-01에서 본 것처럼 요청을 몇 개씩 겹치지 못하는 DMA는 버스트가 짧을수록 기다리는 시간의 비중이 커집니다. DMA가 제때 끝나는지 함께 봅니다.

### 전송 간격: 평균 대기를 줄입니다

DMA가 버스트마다 48주기를 쉬게 하면 평균은 6.7에서 2.2로 줄지만 최대는 15에서 13으로 거의 그대로입니다. 빈 문을 만날 확률은 높아졌어도, 버스트와 마주치면 똑같이 기다리기 때문입니다. 간격을 벌린 만큼 DMA도 느려집니다.

그러니 평균 대기는 두 가지가 함께 정합니다. **버스트와 마주칠 확률과, 마주쳤을 때 남은 길이**입니다. 표의 마지막 두 줄이 이것을 보여 줍니다. DMA의 몫은 24.8%로 같은데, 16번 뒤에 48주기를 쉬면 평균 2.2, 최대 13이고, 4번 뒤에 12주기를 쉬면 0.9와 3입니다. 같은 양을 옮긴다면 짧게 나누는 쪽이 둘 다 낫습니다. **버스트를 먼저 줄이고, 평균이 아직 크면 간격을 벌립니다.**

## STM32H743에서 바꿀 수 있는 것

앞의 세 가지가 실제 칩에서 어떤 설정인지 [RM0433](https://www.st.com/resource/en/reference_manual/rm0433-stm32h742-stm32h743753-and-stm32h750-value-line-advanced-armbased-32bit-mcus-stmicroelectronics.pdf) Rev 9에서 찾습니다. 아래 설정은 컴파일만 확인했고 보드에서 실행하지는 않았습니다.

### 버스트부터 줄입니다

MDMA는 `MDMA_CxTCR`의 `SBURST`와 `DBURST`로 버스트 길이를 정합니다. 값 N은 2의 N제곱 번 전송입니다. 바이트가 아니라 **횟수**라는 점이 중요합니다. 버스트 하나는 128 B까지인데(14.2절), 64비트씩 옮기면 16번이고 32비트씩 옮기면 32번입니다. 같은 128 B라도 문을 두 배 오래 막습니다. 그래서 데이터 폭인 `SSIZE`와 `DSIZE`를 먼저 64비트로 맞추고 횟수를 줄입니다.

```c
/* 64-bit data, 4 transfers per burst (2^2). Write only while the channel's EN is 0. */
MDMA_Channel0->CTCR =
    (3u << MDMA_CTCR_SSIZE_Pos)   | (3u << MDMA_CTCR_DSIZE_Pos)   |  /* 8 bytes */
    (3u << MDMA_CTCR_SINCOS_Pos)  | (3u << MDMA_CTCR_DINCOS_Pos)  |  /* step 8 bytes */
    (2u << MDMA_CTCR_SINC_Pos)    | (2u << MDMA_CTCR_DINC_Pos)    |  /* count up */
    (2u << MDMA_CTCR_SBURST_Pos)  | (2u << MDMA_CTCR_DBURST_Pos)  |  /* 4 transfers */
    (127u << MDMA_CTCR_TLEN_Pos)  | MDMA_CTCR_SWRM;                  /* 128 B, software start */
```

`TLEN`은 한 번에 옮기는 묶음의 byte 수에서 1을 뺀 값이고, 버스트는 이 묶음보다 짧아야 합니다. 64비트 전송은 AXI 쪽 메모리에서만 됩니다. TCM이나 AHB 쪽에 쓰면 전송 오류가 납니다(14.5.6절).

모델의 256번 같은 상황은 이 DMA에서는 생기지 않습니다. 다른 칩의 DMA라면 AXI4가 허용하는 256번까지 갈 수 있으므로 확인합니다.

### DMA2D는 간격을 직접 줍니다

DMA2D에는 이 용도의 레지스터가 따로 있습니다(18.3.18절). 연속한 두 접근 사이에 최소 몇 클록을 쉴지 0~255로 적습니다.

```c
/* At least 64 AXI clocks between two DMA2D accesses. */
DMA2D->AMTCR = (64u << DMA2D_AMTCR_DT_Pos) | DMA2D_AMTCR_EN;
```

동작하는 중에 바꿔도 다음 전송부터 적용됩니다. 화면 전환 때만 느려도 된다면 그때만 간격을 벌릴 수 있습니다.

### 우선순위는 마지막에 올립니다

이 칩의 AXI 중재기는 QoS(Quality of Service) 값이 큰 쪽을 먼저 보내고, 같으면 가장 오래 못 쓴 쪽을 고릅니다(2.2.3절). 값은 0~15이고 리셋 뒤에는 모두 0입니다. 그러니 처음 상태는 표의 '가장 오래 못 쓴 쪽'입니다.

```c
/* Reads: display first, then the CPU. The other masters stay at 0. */
GPV->AXI_INI6_READ_QOS = 2;   /* LTDC */
GPV->AXI_INI2_READ_QOS = 1;   /* Cortex-M7 */
```

> ⚠️ CPU를 화면보다 높이면 화면이 깨질 수 있습니다.

RM0433은 자주 접근하는 CPU에 높은 값을 주면 낮은 쪽이 그 메모리를 못 쓰게 될 수 있다고 적습니다. LTDC는 정해진 시각까지 픽셀을 받아야 하므로 먼저 보내고, 늦어도 되는 복사용 DMA를 뒤로 둡니다. 모두 15로 올리면 모두 0인 것과 같습니다.

QoS는 두 요청이 **동시에 들어올 때**만 비교합니다. 이미 메모리가 받아 둔 요청은 앞지르지 못합니다. 표 5에 따르면 AXI SRAM은 읽기를 두 건까지 받아 둡니다. 그렇다면 DMA의 읽기 두 건이 먼저 들어가 있을 때 CPU는 버스트 하나가 아니라 둘을 기다릴 수 있습니다. 기다리는 시간은 RM0433이 직접 적은 내용이 아니라 표 5에서 끌어낸 추론입니다.

### 아예 다른 메모리로 보냅니다

가장 확실한 방법은 문을 나누는 것입니다. 인터럽트가 쓰는 데이터를 DTCM(Data Tightly-Coupled Memory)에 두면 CPU는 전용 통로로 읽으므로 AXI에서 기다리지 않습니다.

```c
/* The linker script must place .dtcm at 0x20000000. */
__attribute__((section(".dtcm"))) static volatile uint32_t motor_state[256];
```

섹션 이름은 프로젝트의 링커 스크립트에 맞춥니다. 링커 스크립트에 없는 이름을 쓰면 엉뚱한 메모리에 놓일 수 있으니 map 파일에서 주소를 확인합니다. 시작 코드가 이 섹션을 0으로 지우거나 초깃값을 복사하는지도 봅니다.

DMA 버퍼를 D2 영역의 SRAM으로 옮기는 방법도 있습니다. 이때는 DMA와 CPU가 지나는 길을 RM0433의 버스 그림에서 따라가, 같은 문을 다시 만나지 않는지 봅니다.

DTCM도 완전히 혼자 쓰는 곳은 아닙니다. MDMA는 AHBS라는 포트로 TCM에 들어올 수 있습니다. 그때 누가 먼저인지는 Cortex-M7의 `CM7_AHBSCR`이 정합니다([TRM](https://documentation-service.arm.com/static/5e906da3c8052b1608760e3d) 3.3.12절 표 3-15).

| 필드 | 뜻 | 리셋 값 |
|---|---|---|
| `CTL` | 어느 쪽을 뒤로 미룰지. `0b00`은 DMA 쪽, `0b01`은 CPU 쪽, `0b10`은 급한 코드를 실행할 때만 DMA 쪽, `0b11`은 칩의 입력 신호가 정함 | `0b00` |
| `TPRI` | `CTL`이 `0b10`일 때 '급한 코드'로 볼 실행 우선순위의 경계 | — |
| `INITCOUNT` | 뒤로 미루는 정도. 1이면 번갈아 쓰고, 클수록 더 밀림 | 1 |

리셋 상태에서는 CPU와 DMA가 번갈아 씁니다. 제어 인터럽트가 도는 동안만 CPU를 먼저 보내려면 `CTL`을 `0b10`으로 두고 `TPRI`에 그 인터럽트의 우선순위를 적습니다. `INITCOUNT`는 0으로 두지 않습니다. TRM에 따르면 뒤로 미루려던 쪽이 오히려 늘 이겨서 반대쪽이 멈출 수 있습니다.

## 버스 때문인지 확인하기

바꾸기 전에 원인부터 확인합니다. 다음 함수는 메모리를 한 라인에 한 번씩 읽으며 걸린 CPU 주기의 최소·평균·최대를 돌려줍니다. 문제의 데이터와 **같은 메모리**에 64 KB 배열을 잡아 넘깁니다. 배열이 데이터 캐시보다 훨씬 커야, 되풀이해 불러도 대부분의 읽기가 메모리까지 갑니다.

```c title="bus_probe.c"
#include "stm32h7xx.h"

struct probe { uint32_t min, avg, max; };

/* Time single reads that must reach the memory behind `area`, in CPU cycles. */
struct probe bus_probe(const volatile uint32_t *area, uint32_t bytes)
{
    struct probe r = { UINT32_MAX, 0, 0 };
    uint32_t sum = 0, n = 0;

    CoreDebug->DEMCR |= CoreDebug_DEMCR_TRCENA_Msk;
    DWT->LAR = 0xC5ACCE55;                       /* unlock, if the core has a lock */
    DWT->CTRL |= DWT_CTRL_CYCCNTENA_Msk;

    for (uint32_t i = 0; i < bytes / 4; i += 8) {  /* one read per 32-byte line */
        __disable_irq();
        __DSB();
        uint32_t t0 = DWT->CYCCNT;
        (void)area[i];
        __DSB();                                 /* wait until the data arrived */
        uint32_t dt = DWT->CYCCNT - t0;
        __enable_irq();
        if (dt < r.min) r.min = dt;
        if (dt > r.max) r.max = dt;
        sum += dt;
        n++;
    }
    r.avg = n ? sum / n : 0;
    return r;
}
```

`__DSB()`는 읽기가 끝날 때까지 기다리게 합니다. 이것이 없으면 데이터가 도착하기 전에 시간을 읽습니다. 읽기 한 번 동안 인터럽트를 막은 것은 다른 인터럽트가 끼어든 시간을 빼기 위해서입니다. 이 코드도 `arm-none-eabi-gcc -O2`로 컴파일해 두 `dsb` 사이에 읽기가 하나만 있는 것을 확인했고, 보드에서 실행하지는 않았습니다.

DMA를 끄고 한 번, 켜고 한 번 부릅니다. 절댓값에는 측정 코드의 몫이 섞여 있으니 두 결과의 차이를 봅니다.

| DMA를 켰을 때 | 뜻 | 먼저 할 일 |
|---|---|---|
| 셋 다 그대로 | 이 메모리의 경합이 아님 | 다른 메모리에서 다시 재고, 캐시와 [인터럽트 지연](/blog/embedded/performance-engineering/part3-05-interrupt-latency)을 봅니다 |
| 최대만 늘어남 | 가끔 버스트와 마주침 | 늘어난 양을 버스트 길이와 비교하고 버스트를 줄입니다 |
| 평균과 최대가 함께 늘어남 | 버스트와 자주 마주침 | 버스트를 줄이고, 모자라면 간격을 벌리거나 버퍼를 다른 메모리로 옮깁니다 |
| 최대가 버스트 길이의 몇 배 | 여러 DMA를 차례로 기다리거나, DMA 하나의 요청이 먼저 쌓여 있음 | DMA를 하나씩 꺼 봅니다. 여럿이 원인이면 CPU의 QoS를 올리고, 하나뿐이면 버스트를 줄입니다 |

늘어난 양은 CPU 주기로 나옵니다. CPU가 400 MHz이고 AXI가 200 MHz라면 버스트 16번은 CPU 주기로 32입니다.

Linux가 도는 Cortex-A에서는 `perf`로 버스 이벤트를 셀 수 있습니다. Cortex-A53이라면 `BUS_ACCESS`가 0x19, `BUS_CYCLES`가 0x1D입니다. 다만 `BUS_ACCESS ÷ BUS_CYCLES`를 버스 사용률로 읽으면 안 됩니다. 주기마다 이 코어가 몇 번 접근했는지일 뿐이고, 남이 버스를 쓴 시간은 들어 있지 않습니다. 여기서도 위의 방법처럼 옆의 부하를 켜고 끄며 읽기 시간을 재는 편이 직접적입니다. 바꿀 설정은 코어가 아니라 칩의 내부 연결망에 있습니다. 예를 들어 Arm CCI-400은 대역폭과 지연을 조절하는 회로를 둡니다([Arm 블로그](https://developer.arm.com/community/arm-community-blogs/b/architectures-and-processors-blog/posts/extended-system-coherency---part-2---implementation-big-little-gpu-compute-and-enterprise)). 내 SoC의 레지스터는 제조사 문서에서 찾습니다.

## 이 모델이 다루지 않는 것

이 모델은 버스트를 통째로 하나씩 처리합니다. AXI는 ID가 다른 읽기의 데이터를 섞어 보내는 것도 허용하므로(IHI 0022E A5.3절), 그렇게 만든 칩에서는 CPU가 더 일찍 받을 수 있습니다. 반대로 외부 SDRAM이라면 다른 row를 여는 시간이 더해져 버스트 길이만으로 최대를 구할 수 없습니다. 그래서 모델은 **무엇을 바꿔 볼지** 고르는 데 쓰고, 값은 `bus_probe()`로 확인합니다.

## 정리

- 내 코드가 그대로인데 DMA를 켠 뒤 느려졌다면, 같은 메모리의 읽기 시간을 DMA를 끄고 켜며 비교합니다.
- 최대 대기는 버스트 길이가 정합니다. 평균 대기는 버스트 길이와 DMA가 버스를 쓰는 비율이 함께 정합니다. 우선순위는 CPU의 읽기가 몰리거나 DMA가 여럿일 때 평균을 줄입니다.
- 버스트를 줄이고, 간격을 벌리고, 그래도 모자라면 메모리를 나눕니다. QoS는 화면처럼 마감이 있는 장치를 먼저 챙긴 뒤에 올립니다.

다음 [3-03: DMA 전송 설계](/blog/embedded/performance-engineering/part3-03-dma-performance)에서는 반대쪽, 곧 DMA가 제때 끝나도록 버스트와 버퍼를 정하는 방법을 봅니다.

## 관련 항목

- [3-01: 임베디드 Bus Architecture](/blog/embedded/performance-engineering/part3-01-bus-architecture) — 요청을 몇 건 겹쳐야 버스가 차는지
- [2-08: 메모리 대역폭 분석](/blog/embedded/performance-engineering/part2-08-memory-bandwidth) — 메모리 자체의 상한을 재는 방법
- [Modern Embedded Recipes: AXI 인터페이스](/blog/embedded/modern-recipes/part11-04-axi) — FPGA에서 직접 만드는 DMA의 버스트 길이

## 참고 자료

- [STM32H743 RM0433](https://www.st.com/resource/en/reference_manual/rm0433-stm32h742-stm32h743753-and-stm32h750-value-line-advanced-armbased-32bit-mcus-stmicroelectronics.pdf) Rev 9 — 2.2.3절(중재와 QoS, 표 4·5), 14.2절과 14.5.6절(MDMA 버스트), 18.3.18절(DMA2D 간격)
- [AMBA AXI and ACE Protocol Specification, IHI 0022E](https://documentation-service.arm.com/static/6425706579edab6d64fb6f54) — A3.4.1절(버스트), A5.3절(읽기 데이터 순서), A8.1절(QoS)
- [Cortex-M7 TRM, DDI 0489D](https://documentation-service.arm.com/static/5e906da3c8052b1608760e3d) — 3.3.12절, 5.6.3절(TCM 중재)
- Cortex-A53 TRM, DDI 0500E — 12.9절 표 12-28(`BUS_ACCESS`, `BUS_CYCLES`)
