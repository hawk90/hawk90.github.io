---
title: "임베디드 Bus Architecture — AHB·AXI·CHI 진화와 5-Channel"
slug: "embedded/performance-engineering/part3-01-bus-architecture"
date: 2026-04-25T09:00:00
description: "버스가 대역폭을 어떻게 제한하는지 AXI 읽기 시뮬레이션으로 세어 보고, AMBA 버스의 차이와 ID 순서·QoS·오류 응답을 사양서와 Cortex 코어의 실제 값으로 정리합니다."
series: "Embedded Performance Engineering"
seriesOrder: 19
tags: [bus, ahb, axi, chi, amba]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **메모리 대역폭은 버스 폭만으로 정해지지 않습니다.** 응답을 기다리는 동안 요청을 몇 개나 더 보낼 수 있는지가 함께 정합니다.

[2-04](/blog/embedded/performance-engineering/part2-04-speculative-execution)에서 서로 독립인 load 16개를 겹치자 load당 시간이 16분의 1이 됐습니다. 그 요청들이 코어 밖으로 나가는 길이 버스입니다. 버스가 한 번에 요청 하나만 받는다면 코어가 아무리 많은 load를 겹쳐도 소용이 없습니다.

이 글은 먼저 버스의 종류를 짧게 정리하고, AXI(고성능 버스) 읽기를 시뮬레이션해 동시 요청 수가 대역폭을 어떻게 바꾸는지 셉니다. 그다음 Cortex-M7의 실제 값을 넣어, 버스 폭·clock·지연 중 무엇을 바꿔야 빨라지는지 비교합니다.

## 버스의 종류

AMBA(Advanced Microcontroller Bus Architecture)는 Arm이 정한 칩 내부 버스 규격의 묶음입니다. 버스에서 요청을 보내는 쪽을 **Manager**(CPU, DMA), 받는 쪽을 **Subordinate**(메모리, 주변장치)라고 합니다. 오래된 문서는 같은 것을 master와 slave로 적습니다. AXI 사양서는 Issue H.b부터 새 이름을 씁니다.

| 버스 | 도입 | 특징 |
|---|---|---|
| **APB** (Advanced Peripheral Bus) | AMBA 1 (1990년대 후반) | 레지스터 접근용. 단순하고 파이프라인이 없음 |
| **AHB** (Advanced High-performance Bus) | AMBA 2 (1999) | 주소 단계 뒤에 데이터 단계가 옴. 둘을 겹치는 파이프라인이 있음. 한 번에 Manager 하나를 MUX로 고름 |
| **AHB-Lite** | AMBA 3 (2003) | Manager가 하나뿐인 버스용으로 줄인 AHB |
| **AXI** (Advanced eXtensible Interface) | AMBA 3 (2003) | 고성능·높은 clock 설계용 |
| **ACE** (AXI Coherency Extensions) | AMBA 4 (2011) | 코어 cluster 사이의 캐시 일관성을 하드웨어로 유지. big.LITTLE에 쓰임 |
| **CHI** (Coherent Hub Interface) | AMBA 5 (2014) | 새로 설계한 고속 전송 계층. 혼잡을 줄이는 기능 |

연도와 특징은 Arm의 *Introduction to AMBA AXI4*(102202) 2.3절을 따랐습니다.

![Cortex-M4와 Cortex-A의 버스 비교 — M4는 세 AHB-Lite 포트가 bus matrix를 거쳐 Flash·SRAM·APB로 가고, Cortex-A cluster는 ACE나 CHI로 coherent interconnect에 붙는다](/images/blog/perf-eng/diagrams/part3-01-bus-architecture.svg)

두 그림에서 Manager가 여럿인데 Subordinate를 함께 쓴다는 점은 같습니다. 그 사이를 이어 주는 것이 Cortex-M에서는 bus matrix, Cortex-A에서는 interconnect입니다. 두 구성 모두 느린 주변장치는 APB 뒤에 둡니다.

코어 하나가 여러 버스를 함께 쓰기도 합니다. Cortex-M7의 메모리 포트는 넷입니다(TRM DDI 0489D 1.1).

| 포트 | 버스 | 쓰임 |
|---|---|---|
| TCM 인터페이스 | 전용 | TCM(Tightly Coupled Memory, 캐시를 거치지 않는 코어 전용 SRAM) 접근 |
| AXIM | AXI | 캐시 뒤의 메모리 접근 |
| AHBP | AHB-Lite | 지연이 짧은 주변장치 접근 |
| AHBS | AHB-Lite | DMA가 TCM에 들어오는 입구 |

Cortex-M4는 ICode, DCode, System 세 개의 AHB-Lite 포트를 둡니다(M4 TRM 2.2.1). 이 글의 나머지는 대역폭이 문제가 되는 AXI를 중심으로 봅니다.

## AXI의 다섯 채널

AXI는 전송을 다섯 채널로 나눕니다(IHI 0022 Issue L, A1.2).

![AXI 다섯 채널 — 읽기는 AR과 R, 쓰기는 AW·W·B를 쓰고 채널마다 따로 진행한다](/images/blog/perf-eng/diagrams/part3-01-axi-channels.svg)

볼 곳은 두 가지입니다. 첫째, 읽기(파란색)와 쓰기(주황색)가 다른 채널을 쓰므로 동시에 진행할 수 있습니다. 둘째, 요청과 데이터가 다른 채널이라 앞 요청의 데이터가 오기 전에 다음 요청을 보낼 수 있습니다. 이렇게 응답을 기다리는 중인 요청을 **outstanding transaction**이라고 합니다. 이 글에서는 그 개수를 *동시 요청 수*라고 부릅니다.

각 채널은 VALID와 READY 두 신호로 주고받습니다. 보내는 쪽이 VALID를, 받는 쪽이 READY를 올리고, **둘 다 HIGH인 clock edge에서 한 번 전송됩니다**(A2.3). 데이터 채널의 전송 한 번을 beat라고 부릅니다. 채널별 주요 신호는 다음과 같습니다.

| 채널 | 주요 신호 |
|---|---|
| AR | ARID, ARADDR, ARLEN, ARSIZE, ARBURST, ARLOCK, ARCACHE, ARPROT, ARQOS, ARVALID, ARREADY |
| R | RID, RDATA, RRESP, RLAST, RVALID, RREADY |
| AW | AWID, AWADDR, AWLEN, AWSIZE, AWBURST, AWLOCK, AWCACHE, AWPROT, AWQOS, AWVALID, AWREADY |
| W | WDATA, WSTRB, WLAST, WVALID, WREADY |
| B | BID, BRESP, BVALID, BREADY |

신호 이름의 `Ax`는 AR과 AW를 함께 가리킵니다. 예를 들어 `AxLEN`은 `ARLEN`과 `AWLEN`입니다.

## 동시 요청 수가 대역폭을 정한다

![AXI 읽기 타임라인 — 요청이 하나씩이면 44 cycle마다 데이터가 4 beat 오고, 넷을 겹치면 같은 시간에 16 beat가 온다](/images/blog/perf-eng/diagrams/part3-01-outstanding.svg)

위쪽은 요청을 하나 보내고 다 받은 뒤에 다음을 보냅니다. 버스는 대부분의 시간을 놀고 있습니다. 아래쪽은 넷을 겹쳐 같은 시간에 네 배를 받습니다. 메모리가 빨라진 것이 아니라 기다리는 시간이 겹쳤을 뿐입니다.

### 시뮬레이션으로 세어 보기

얼마나 겹쳐야 버스가 꽉 차는지 세어 봅니다. 다음은 AXI 읽기 채널만 흉내 낸 Verilog 테스트벤치입니다. 데이터 버스는 64 bit이고, Subordinate는 요청을 항상 바로 받아 `LATENCY` cycle 뒤부터 매 cycle 한 beat씩 돌려줍니다.

```verilog title="axi_read_tb.v"
`timescale 1ns/1ps
// Read channel only: one Manager, one Subordinate with a fixed latency.
module axi_read_tb;
  parameter integer OUTSTANDING = 1;   // requests the Manager may have in flight
  parameter integer BEATS       = 4;   // data transfers per burst (ARLEN + 1)
  parameter integer LATENCY     = 40;  // cycles from AR handshake to first data
  parameter integer BURSTS      = 256; // bursts to read
  parameter integer BYTES       = 8;   // data bus width in bytes

  reg clk = 0, rst = 1;
  always #5 clk = ~clk;

  // Manager: keep ARVALID high while it still may issue.
  integer issued = 0, finished = 0, beats = 0, cycles = 0;
  wire arvalid = !rst && issued < BURSTS && (issued - finished) < OUTSTANDING;
  wire rready  = 1;

  // Subordinate: a FIFO of due times, served in order, one beat per cycle.
  integer due [0:BURSTS-1];
  integer beat = 0;
  wire arready = 1;
  wire rvalid  = finished < issued && cycles >= due[finished];
  wire rlast   = beat == BEATS - 1;

  always @(posedge clk) begin
    if (rst) rst <= 0;
    else begin
      cycles <= cycles + 1;
      if (arvalid && arready) begin
        due[issued] = cycles + LATENCY;
        issued <= issued + 1;
      end
      if (rvalid && rready) begin
        beats <= beats + 1;
        beat  <= rlast ? 0 : beat + 1;
        if (rlast) finished <= finished + 1;
      end
      if (finished == BURSTS) begin
        $display("outstanding %2d  latency %3d  bus %2d bytes  %5.2f bytes/cycle",
                 OUTSTANDING, LATENCY, BYTES, 1.0 * BYTES * beats / cycles);
        $finish(0);
      end
    end
  end
endmodule
```

```bash
# Icarus Verilog 13.0
for n in 1 2 4 7 11 16; do
  iverilog -g2005 -Paxi_read_tb.OUTSTANDING=$n -o t.vvp axi_read_tb.v && vvp -n t.vvp
done
```

지연 40 cycle, burst 4 beat(32 byte)로 256번 읽은 결과입니다.

```text
outstanding  1  latency  40  bus  8 bytes   0.73 bytes/cycle
outstanding  2  latency  40  bus  8 bytes   1.45 bytes/cycle
outstanding  4  latency  40  bus  8 bytes   2.90 bytes/cycle
outstanding  7  latency  40  bus  8 bytes   5.00 bytes/cycle
outstanding 11  latency  40  bus  8 bytes   7.70 bytes/cycle
outstanding 16  latency  40  bus  8 bytes   7.70 bytes/cycle
```

동시 요청이 하나면 64-bit 버스가 낼 수 있는 8 byte/cycle의 9%만 씁니다. 11개에서 거의 다 차고, 16개로 늘려도 더 나아지지 않습니다. 이 결과는 식 하나로 설명됩니다. burst 하나가 요청부터 끝까지 걸리는 시간은 `지연 + beat 수`이고, 그동안 동시 요청 수만큼의 burst가 끝납니다.

$$\text{byte/cycle} = \min\left(8,\ \frac{N \times \text{beat} \times 8}{\text{지연} + \text{beat}}\right)$$

N이 4이면 4 × 4 × 8 / 44 = 2.91로, 위의 2.90과 맞습니다. 버스를 채우는 데 필요한 N은 (40 + 4) / 4 = 11입니다. [1-07](/blog/embedded/performance-engineering/part1-07-modeling)의 Little's Law, 즉 bytes-in-flight = 대역폭 × 지연과 같은 이야기입니다.

이 모델에는 다른 Manager와의 경합도, DRAM의 지연 변화도 없습니다. 그래서 실제 칩의 대역폭이 아니라, *그 지연과 동시 요청 수에서* 넘을 수 없는 위쪽 한계로 읽습니다. 같은 모델을 C로 만들어 burst 길이까지 바꿔 본 결과는 [Modern Embedded Recipes의 AXI 글](/blog/embedded/modern-recipes/part11-04-axi)에 있습니다. 이 글은 여기에 실제 코어의 값을 넣어 봅니다.

### 실제 코어는 몇 개까지 보내나

이 수는 코어의 TRM(Technical Reference Manual)에 있습니다. L1 data cache를 포함해 구성한 Cortex-M7의 AXIM은 다음과 같습니다(TRM 5.4.1 표 5-3).

| 종류 | 최대 동시 요청 |
|---|---:|
| data linefill (캐시 line 읽기) | 2 |
| Non-cacheable data read | 4 |
| instruction fetch 또는 linefill | 1 |
| **읽기 합계** | **7** |
| write | 39 |
| **읽기와 쓰기를 함께 낼 때** (write 39 + instruction fetch 1) | **40** |

마지막 줄이 7 + 39가 아닌 것은, write가 최대로 나가 있으면 data read가 기다리기 때문입니다.

캐시를 켠 M7이 큰 배열을 읽을 때 쓰는 것은 data linefill이고, 코어가 동시에 낼 수 있는 것은 2개뿐입니다. 메모리 지연이 40 cycle이라면 시뮬레이션의 2번째 줄, 1.45 byte/cycle이 한계입니다. 버스 폭의 18%입니다.

Cortex-A53은 조금 다릅니다. L1 data cache miss를 동시에 3개까지 처리하고(TRM 6.1), 순차 읽기에서는 prefetcher가 다음 line을 미리 요청합니다. prefetch는 기본 설정에서 5개까지 더 나갈 수 있습니다(`CPUACTLR_EL1.L1PCTL`). 그래서 배열을 순서대로 읽을 때와 주소를 예측하기 어려울 때의 대역폭이 크게 다를 수 있습니다.

### 폭, clock, 지연 중 무엇을 바꿀까

동시 요청이 2개로 고정된 M7에서 무엇을 바꿔야 빨라지는지 같은 코드로 비교합니다. burst는 32 byte로 고정합니다.

| 바꾼 것 | 매개변수 | 결과 (byte / 기준 clock 1 cycle) | 기준 대비 |
|---|---|---:|---:|
| 기준 | `LATENCY=40` | 1.45 | |
| 버스 폭 2배 | `BYTES=16`, `BEATS=2` | 1.52 | +5% |
| 버스 clock 2배, 지연(ns)은 그대로 | `LATENCY=80` | 1.52 | +5% |
| 지연 절반 | `LATENCY=20` | 2.66 | +83% |

세 번째 줄은 clock이 두 배라 같은 시간이 80 cycle이 됩니다. 출력은 0.76 byte/cycle이고, 기준 clock으로 환산하려고 2를 곱했습니다. M7의 AXIM은 64 bit로 고정이므로 두 번째 줄은 비교를 위한 가정입니다.

버스 폭이나 clock 중 하나를 두 배로 늘려도 5%만 빨라집니다. 기다리는 40 cycle은 그대로이고 데이터를 옮기는 4 cycle만 줄기 때문입니다. **동시 요청 수가 적은 코어에서는 지연을 줄이는 쪽이 낫습니다.** 자주 쓰는 데이터를 TCM으로 옮기거나 외부 메모리 대신 내부 SRAM에 두는 것이 그 방법입니다.

반대가 되는 조건도 있습니다. 지연이 외부 메모리가 아니라 버스 cycle 수로 정해지는 구간이라면 clock을 올린 만큼 빨라집니다. 동시 요청이 이미 버스를 채우고 있다면(위에서는 11개 이상) 그때는 폭과 clock이 한계입니다. CPU 대신 DMA에 읽기를 맡기면 코어의 2개 제한도 적용되지 않습니다.

## burst — 요청 하나로 여러 beat

요청 하나로 여러 beat를 받는 것이 **burst**입니다. 지연을 한 번 치르고 받는 양이 늘어나므로, 동시 요청을 늘리는 것과 같은 효과를 냅니다. 동시 요청이 1개이고 지연이 40 cycle일 때 burst를 1, 4, 8 beat로 늘리면 0.20, 0.73, 1.33 byte/cycle이 됩니다. DMA의 burst 설정은 [3-03](/blog/embedded/performance-engineering/part3-03-dma-performance)에서 다룹니다.

burst는 요청 채널의 세 신호로 정합니다.

| 신호 | 인코딩 (AXI Issue L) |
|---|---|
| AxBURST (2 bit, 표 A3.9) | 0b00 FIXED, 0b01 INCR(기본값), 0b10 WRAP, 0b11 reserved |
| AxLEN (8 bit, 표 A3.4) | Length = AxLEN + 1 |
| AxSIZE (3 bit, 표 A3.2) | 0b000 = 1 byte, 0b001 = 2, 0b010 = 4, 0b011 = 8, … 0b111 = 128 byte |

INCR는 beat마다 주소가 이어서 커지고, FIXED는 모든 beat가 같은 주소로 갑니다(FIFO 레지스터용). WRAP은 정해진 범위의 끝에 닿으면 앞으로 돌아갑니다.

길이에는 제약이 있습니다(A3.1.2). WRAP은 2, 4, 8, 16 beat만, FIXED는 16 beat까지 됩니다. 시작한 burst는 중간에 끝낼 수 없고, **어떤 burst도 4 KB 주소 경계를 넘을 수 없습니다.**

Cortex-M7의 linefill로 값을 채워 보겠습니다. M7은 캐시 line을 *WRAP4 64-bit read*로 읽고, 쫓아낸 line은 *INCR4 64-bit write*로 씁니다(TRM 5.4.1). [2-05](/blog/embedded/performance-engineering/part2-05-cache-basics)에서 본 32 byte line을 8 byte씩 네 번 옮기는 것이므로 `ARLEN = 3`, `ARSIZE = 0b011`, `ARBURST = 0b10`입니다. M7은 코어가 기다리는 word의 주소부터 읽기 시작하고(critical word first, TRM 5.8), WRAP이 line 끝에서 앞으로 돌아가 나머지를 채웁니다. 덕분에 코어는 line 전체를 기다리지 않습니다.

## ID가 같으면 순서를 기다린다

동시에 나간 요청의 응답이 어떤 순서로 오는지는 ID가 정합니다. Subordinate는 요청의 `ARID`를 응답의 `RID`에 그대로 돌려줍니다. 같은 ID의 read는 여러 Subordinate로 나뉘어 가더라도 요청한 순서대로 돌아와야 합니다. ID가 다르면 순서가 바뀌거나 beat끼리 섞여도 됩니다(A5.6).

이 규칙의 비용을 재 봅니다. 느린 Subordinate(지연 100 cycle)에 하나를 읽고, 바로 이어 빠른 Subordinate(지연 10 cycle)에 여덟을 읽습니다.

```verilog title="axi_id_tb.v"
`timescale 1ns/1ps
// One slow read, then eight fast reads issued back to back.
module axi_id_tb;
  parameter integer SAME_ID = 1;
  localparam integer N = 9, SLOW = 100, FAST = 10;

  reg clk = 0, rst = 1;
  always #5 clk = ~clk;

  integer cycles = 0, issued = 0, finished = 0, i, pick, fast_last = 0;
  integer due [0:N-1];
  reg     done [0:N-1];
  initial for (i = 0; i < N; i = i + 1) done[i] = 0;

  // Interconnect: return any ready response, but keep request order within an ID.
  always @* begin
    pick = -1;
    for (i = N - 1; i >= 0; i = i - 1)
      if (i < issued && !done[i] && cycles >= due[i] &&
          (!SAME_ID || i == finished)) pick = i;
  end

  always @(posedge clk) begin
    if (rst) rst <= 0;
    else begin
      cycles <= cycles + 1;
      if (issued < N) begin
        due[issued] = cycles + (issued == 0 ? SLOW : FAST);
        issued <= issued + 1;
      end
      if (pick >= 0) begin
        done[pick] <= 1;
        finished   <= finished + 1;
        if (pick == N - 1) fast_last <= cycles;
      end
      if (finished == N) begin
        $display("same_id %0d  last fast read at cycle %3d  all done at %3d",
                 SAME_ID, fast_last, cycles);
        $finish(0);
      end
    end
  end
endmodule
```

`SAME_ID=1`은 아홉 요청이 모두 같은 ID, `SAME_ID=0`은 모두 다른 ID입니다.

```bash
for s in 1 0; do
  iverilog -g2005 -Paxi_id_tb.SAME_ID=$s -o i.vvp axi_id_tb.v && vvp -n i.vvp
done
```

```text
same_id 1  last fast read at cycle 108  all done at 109
same_id 0  last fast read at cycle  18  all done at 101
```

같은 ID를 쓰면 이미 준비된 빠른 응답 여덟 개가 느린 응답 하나를 기다려, 마지막 것이 18 cycle이 아니라 108 cycle에 도착합니다. AXI Manager를 설계하거나 DMA 채널의 ID를 정할 수 있다면, 서로 무관한 요청에는 다른 ID를 줍니다.

## AXI가 필요 없는 곳: AHB-Lite와 APB

AXI는 채널마다 handshake가 있어 회로가 큽니다. 지연이 짧거나 접근이 드문 곳에는 더 단순한 버스를 씁니다. 먼저 AHB-Lite와 AXI의 차이입니다.

| 항목 | AHB-Lite | AXI |
|---|---|---|
| Manager 수 | 1 | 여럿 (interconnect로 연결) |
| 전송 구조 | 주소 단계 → 데이터 단계 | 다섯 채널, 각자 handshake |
| 여러 동시 요청, 순서 바꾼 완료 | 없음 | 있음 |
| INCR burst가 넘을 수 없는 주소 경계 | 1 KB (IHI 0033C 3.6) | 4 KB (A3.1.2) |

AHB-Lite는 앞 전송의 데이터 단계와 다음 전송의 주소 단계를 겹치는 것까지만 합니다(IHI 0033C 3.1). 앞 데이터가 늦으면 뒤도 함께 늦어집니다. 지연이 1~2 cycle인 내부 SRAM이라면 이것으로 충분하고 회로도 단순합니다. 지연이 수십 cycle인 외부 메모리에서는 앞의 시뮬레이션처럼 겹칠 수 있는 요청 수가 대역폭을 가르므로 AXI가 유리합니다.

**APB**는 더 단순합니다. 파이프라인이 없고, 전송마다 최소 두 cycle이 듭니다(IHI 0024E 1.1, 3.1).

- **Setup phase:** `PSEL`이 올라가고 `PADDR`, `PWRITE`, `PWDATA`가 유효합니다.
- **Access phase:** `PENABLE`이 올라갑니다. 받는 쪽(APB 용어로 Completer)이 `PREADY`를 LOW로 두면 이 단계가 길어집니다.

그래서 레지스터 하나를 읽고 쓰는 데 *APB clock으로* 최소 두 cycle이 듭니다. APB clock이 CPU보다 느리면 CPU cycle로는 더 많습니다. APB clock을 정하는 방법은 [3-08](/blog/embedded/performance-engineering/part3-08-peripheral-clock)에서, 레지스터 접근을 합치거나 줄여도 되는지는 [3-07](/blog/embedded/performance-engineering/part3-07-mmio)에서 다룹니다.

## Cortex-A의 버스 계층과 NoC

![Cortex-A53 구성의 버스 계층 예 — 코어마다 L1이 있고 cluster가 L2를 공유하며, ACE나 CHI로 coherent interconnect와 메모리 컨트롤러를 거쳐 DRAM에 닿는다](/images/blog/perf-eng/diagrams/part3-01-cortex-a-hierarchy.svg)

그림은 Cortex-A53으로 만들 수 있는 구성의 한 예입니다. L2는 선택 사항이고, cluster 밖으로 나가는 인터페이스는 ACE와 CHI 중 하나로 구현합니다(TRM 2.1.7). 캐시에서 못 찾은 요청만 아래로 내려갑니다. 아래쪽 interconnect가 무엇인지는 그 SoC의 문서에 있습니다. CCI-400이라는 실제 제품의 구성은 [3-02](/blog/embedded/performance-engineering/part3-02-bus-contention)에서 봅니다.

코어가 많아지면 interconnect 하나에 모두 붙이기 어려워집니다. 그래서 작은 스위치를 여러 개 두고 그물처럼 잇는데, 이것을 **NoC**(Network-on-Chip)라고 합니다.

![NoC mesh 예시 — crosspoint 아홉 개가 격자로 이어지고, CPU cluster·메모리 컨트롤러·I/O가 가장자리에 붙는다](/images/blog/perf-eng/diagrams/part3-01-noc.svg)

Arm CMN-600(Coherent Mesh Network)은 crosspoint(XP)를 직사각형 격자로 놓고, XP마다 CHI 장치가 붙는 포트를 두 개까지 둡니다(Linux `arm-cmn.rst`). 그림의 XP 수와 배치는 예시입니다. 격자가 아닌 것도 있습니다. CCN-504는 XP 11개를 고리로 이은 ring bus입니다(`arm-ccn.rst`).

## QoS — 누구를 먼저 보낼까

CPU와 DMA가 같은 DRAM에 동시에 접근하면 interconnect가 순서를 정합니다. 요청에 붙는 4 bit의 QoS(Quality of Service) 값 `AxQOS`가 그 힌트입니다. AXI 사양은 정확한 쓰임을 정하지 않지만 **값이 클수록 우선순위가 높은 것으로** 쓰기를 권합니다. 또 많은 interconnect가 Manager별 QoS 값을 정하는 레지스터를 둘 것으로 예상합니다(A4.8.1). 경합이 실제로 얼마나 느리게 만드는지는 3-02에서 잽니다.

## 오류 응답

쓰기의 결과는 B 채널의 `BRESP`로, 읽기의 결과는 R 채널의 `RRESP`로 돌아옵니다. 다음은 `BRESP`입니다(Issue L 표 A3.28). 최근 판에서는 3 bit까지 늘어 0b100 이상의 값도 있지만 여기서는 기본 네 가지만 봅니다. exclusive write는 여러 Manager가 같은 주소를 두고 다툴 때 lock을 만드는 데 쓰는 쓰기입니다.

| BRESP | Label | 의미 |
|---|---|---|
| 0b000 | OKAY | 일반 write 성공(exclusive write라면 실패) |
| 0b001 | EXOKAY | exclusive write 성공 |
| 0b010 | SLVERR | 끝점에 도달했지만 성공하지 못함. read-only나 전원이 꺼진 기능에 접근한 경우 등 |
| 0b011 | DECERR | write할 수 있는 지점에 도달하지 못함. 주소가 잘못 decode된 경우 등 |

Cortex-M7에서 외부 AXI의 SLVERR와 DECERR는 명령 fetch와 데이터 접근 모두에서 fault가 됩니다(TRM 5.2). BusFault를 따로 켜지 않았다면(`SHCSR.BUSFAULTENA`) HardFault로 들어옵니다. 원인을 찾는 방법은 읽기와 쓰기가 다릅니다.

- **읽기(load):** 접근한 주소가 `BFAR`에 남습니다(ARMv7-M ARM B1.5.14, precise bus error).
- **쓰기(store):** M7의 store는 모두 비동기 fault라 주소가 남지 않습니다(TRM 5.2.1). 대신 `CM7_ABFSR`의 `AXIMTYPE`이 SLVERR(0b10)인지 DECERR(0b11)인지 알려 줍니다(TRM 3.3.9).

DECERR라면 주소가 틀렸는지, SLVERR라면 그 장치의 전원이나 clock이 꺼졌는지부터 봅니다.

## 실제 칩에서 관찰하기

버스가 왜 느린지는 handshake 신호의 조합으로 알 수 있습니다.

| 관찰할 것 | 의미 |
|---|---|
| VALID가 HIGH인데 READY가 LOW | 받는 쪽이 못 받음(backpressure) |
| READY가 HIGH인데 VALID가 LOW | 보내는 쪽에 보낼 것이 없음(idle) |
| 동시에 열린 transaction 수 | concurrency 수준 |
| AxLEN 분포 | linefill burst인지 단일 전송인지 |

이런 신호는 RTL(회로를 기술한 코드) 시뮬레이션이나, SoC에 들어 있는 버스 모니터와 interconnect PMU(예: CMN의 PMU, `arm-cmn.rst`)로 봅니다. 이 글에서는 실제 칩의 버스를 관찰하지 않았습니다. 코어 쪽에서 셀 수 있는 버스 이벤트는 3-02에, PMU를 쓰는 방법은 [2-10](/blog/embedded/performance-engineering/part2-10-pmu)에 있습니다.

## 자주 하는 실수

> ⚠️ 버스 폭 × clock을 대역폭으로 계산

그 값은 beat가 매 cycle 올 때의 최댓값입니다. 동시 요청 수, burst 길이, 지연을 위 식에 넣어 더 낮은 쪽을 봅니다.

> ⚠️ burst가 4 KB 경계를 넘음

64-bit INCR16은 128 byte입니다. 8 byte로 정렬된 시작 주소에서 다음 4 KB 경계까지 128 byte가 남지 않으면 둘로 나눠야 합니다. AXI Manager를 직접 설계하거나 DMA descriptor를 직접 만들 때 확인합니다. DMA 컨트롤러가 알아서 나누는지는 그 문서에 있습니다.

> ⚠️ 같은 ID로 여러 Subordinate에 요청

빠른 응답이 느린 응답을 기다립니다. 위 실험에서는 18 cycle이 108 cycle이 됐습니다.

> ⚠️ APB 주변장치에 burst를 기대

APB는 전송마다 최소 두 cycle입니다. AXI에서 APB로 가는 bridge 너머의 레지스터를 연달아 쓰면 그만큼 쌓입니다.

## 정리

- 대역폭의 한계는 `동시 요청 수 × burst 크기 / (지연 + beat 수)`와 버스 폭 중 작은 쪽입니다.
- 지연 40 cycle, 32 byte burst라면 64-bit 버스를 채우는 데 동시 요청 11개가 필요합니다. 같은 조건에서 data linefill이 2개뿐인 Cortex-M7은 버스 폭의 18%까지만 씁니다.
- 동시 요청 수가 적은 코어에서는 버스 폭이나 clock보다 지연을 줄이는 쪽이 효과가 큽니다(위 조건에서 +5% 대 +83%).
- AXI는 다섯 채널로 읽기와 쓰기, 요청과 데이터를 나눠 요청을 겹칩니다. AHB-Lite는 다음 전송의 주소 단계 하나까지만 겹치고, APB는 겹침 없이 전송마다 최소 두 cycle입니다.
- 같은 ID의 응답은 순서를 지킵니다. 무관한 요청에는 다른 ID를 씁니다.
- burst가 넘을 수 없는 주소 경계는 AXI가 4 KB, AHB가 1 KB입니다.

다음 편에서는 여러 Manager가 같은 메모리를 다툴 때 얼마나 느려지는지, **Bus Contention**을 측정합니다.

## 관련 항목

- [3-02: Bus Contention](/blog/embedded/performance-engineering/part3-02-bus-contention) — 이 글의 모델에 없는 경합을 M2 Pro에서 측정
- [2-10: PMU](/blog/embedded/performance-engineering/part2-10-pmu) — 코어 쪽에서 이벤트를 세는 방법
- [Modern Embedded Recipes: AXI](/blog/embedded/modern-recipes/part11-04-axi) — AXI4-Lite Subordinate RTL, 4 KB 경계에서 burst를 나누는 C 함수, burst 길이를 바꾼 처리율 비교

## 참고 자료

- AMBA AXI Protocol Specification (ARM IHI 0022, Issue L): A1.2, A2.3, A3.1.1~A3.1.4, A3.3.1, A4.8.1, A5.6
- AMBA AHB Protocol Specification (ARM IHI 0033C): 3.1, 3.6
- AMBA APB Protocol Specification (ARM IHI 0024E): 1.1, 3.1
- [Arm, Introduction to AMBA AXI4 (102202 Issue 01)](https://developer.arm.com/-/media/Arm%20Developer%20Community/PDF/Learn%20the%20Architecture/102202_0100_01_Introduction_to_AMBA_AXI.pdf) 2.3
- Cortex-M7 Technical Reference Manual (DDI 0489D) 1.1, 3.3.9, 5.2, 5.4.1 표 5-3, 5.8; Cortex-M4 TRM (DDI 0439B) 2.2.1; Cortex-A53 TRM (DDI 0500E) 2.1.7, 4.3(CPUACTLR_EL1), 6.1
- ARMv7-M Architecture Reference Manual (DDI 0403E) B1.5.14
- Linux v6.12 `Documentation/admin-guide/perf/arm-cmn.rst`, `arm-ccn.rst`
- Icarus Verilog 13.0 (시뮬레이션)
