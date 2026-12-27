---
title: "임베디드 Bus Architecture — AXI 동시 요청 수와 읽기 대역폭"
slug: "embedded/performance-engineering/part3-01-bus-architecture"
date: 2026-04-25T09:00:00
description: "Cortex-M7의 캐시 라인 읽기를 예로 들어 AXI 버스 폭을 두 배로 늘려도 처리량이 5%만 늘어나는 조건을 계산하고, 파형에서 응답이 밀리는 지점을 찾습니다."
series: "Embedded Performance Engineering"
seriesOrder: 19
tags: [bus, ahb, axi, chi, amba]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **버스가 한 번에 8 B를 옮길 수 있어도, 40주기를 기다려 32 B씩 읽는다면 요청 하나로는 한 주기에 평균 0.73 B만 받습니다.**

[2-04 추측 실행](/blog/embedded/performance-engineering/part2-04-speculative-execution)에서 M2 Pro로 연결 리스트를 읽었습니다. 하나를 따라갈 때는 레코드당 130 ns, 리스트를 16개로 나누어 함께 따라갈 때는 8.3 ns가 걸렸습니다. 기다리는 시간을 겹치자 한 건의 몫이 약 16분의 1로 줄었습니다.

그런데 코어가 읽을 주소를 미리 알아도 메모리로 가는 길에서 한 번에 한 건만 받는다면 어떻게 될까요? 이번에는 **요청을 내보낸 뒤 응답이 다 돌아오기 전에 몇 건을 더 보낼 수 있는지** 따져 봅니다. 그 수에 따라 버스를 넓힐 때와 메모리 대기 시간을 줄일 때의 효과가 달라집니다.

## AXI의 다섯 채널

Arm의 칩 내부 연결 규격인 AMBA(Advanced Microcontroller Bus Architecture) 가운데 AXI(Advanced eXtensible Interface)를 보겠습니다. 여기서는 Cortex-M7이 쓰는 AXI4를 기준으로 합니다. 요청하는 쪽을 Manager, 응답하는 쪽을 Subordinate라고 부릅니다. 구판 사양서에는 각각 master와 slave로 나옵니다.

![AXI 다섯 채널 — 읽기는 AR과 R, 쓰기는 AW·W·B를 쓰고 채널마다 따로 진행한다](/images/blog/perf-eng/diagrams/part3-01-axi-channels.svg)

캐시에서 찾지 못한 데이터를 가져올 때는 위 그림의 두 채널만 따라가면 됩니다. 코어가 읽을 주소를 AR로 보내고, 메모리 쪽에서 데이터를 R로 보냅니다. 쓰기는 주소를 AW, 데이터를 W로 보내고 결과를 B로 받습니다.

각 채널에서 보내는 쪽은 `VALID`를, 받는 쪽은 `READY`를 올립니다. **두 신호가 모두 1인 클록의 상승 에지**에서 한 번 전송합니다. 이때 데이터 채널에서 한 번 옮기는 단위를 beat라고 합니다.

| 읽기 채널 | 전송이 일어나는 조건 | 이때 확인할 것 |
|---|---|---|
| AR | `ARVALID && ARREADY` | 새 요청을 한 건 셉니다. |
| R | `RVALID && RREADY` | 데이터를 한 번 받습니다. |
| R의 마지막 전송 | 위 조건에 `RLAST`도 1 | 끝난 요청을 한 건 셉니다. |

주소를 한 번 보내고 데이터를 여러 번에 나눠 받는 전송 묶음을 버스트(burst)라고 합니다. 첫 요청의 마지막 데이터가 돌아오기 전에 다음 주소를 보낼 수 있습니다. 이렇게 접수됐지만 아직 끝나지 않은 요청(outstanding transaction)이 몇 개인지를 이 글에서는 **동시 요청 수**라고 부릅니다.

## 32 B를 읽고 다음 주소를 보내기까지

64비트 버스에서 32 B를 읽으려면 8 B씩 네 번 받아야 합니다. 요청을 보낸 시점을 0으로 놓고, 첫 데이터가 40주기 뒤에 온다고 합시다. 40, 41, 42, 43번째에 8 B씩 받고, 마지막 데이터를 확인한 다음 주기인 44번째에 새 주소를 보냅니다. 그러면 32 ÷ 44 ≈ 0.73 B/주기입니다.

![동시 요청이 하나면 44주기마다 네 번 전송한다. 넷까지 허용하면 첫 응답 뒤에 세 요청의 데이터가 이어진다.](/images/blog/perf-eng/diagrams/part3-01-outstanding.svg)

그림의 아래쪽처럼 0, 1, 2, 3번째 주기에 주소를 하나씩 보냈다고 합시다. 두 번째 요청은 41번째에 데이터가 준비돼도 첫 요청이 R 채널을 쓰고 있어 44번째에야 보낼 수 있습니다. 요청을 더 겹칠수록 R 채널이 비는 시간이 줄어듭니다.

### 버스를 채우려면 몇 건이 필요할까

빈틈없이 받으려면 네 번 전송할 때마다 다음 요청의 데이터가 준비되어야 합니다. 한 요청이 차지한 자리를 44주기 뒤에 다시 쓸 수 있으므로 **44 ÷ 4 = 11건**을 겹치면 됩니다. 처음 열한 건은 0번째부터 10번째 주기까지 하나씩 나갑니다. 마지막 요청의 데이터는 50번째에 준비되지만, 앞의 열 건이 R 채널을 쓰므로 80번째에야 나옵니다. 열두 번째 요청은 첫 요청이 끝난 다음인 44번째에 나가고 데이터는 84번째에 준비됩니다. 바로 그때 앞의 열한 건이 모두 끝나 R 채널이 빕니다. 그 뒤로도 이렇게 맞물려 빈 주기가 생기지 않습니다.

동시에 열어 둘 수 있는 요청 수를 `N`이라 하면 이 모델에서 오래 읽을 때의 상한을 다음과 같이 구할 수 있습니다.

$$\min\left(8,\ \frac{N \times 32}{40 + 4}\right)\quad\text{B/주기}$$

왼쪽 8은 R 채널이 한 주기에 옮기는 양입니다. 오른쪽은 44주기마다 최대 `N`건씩 32 B를 받는다고 계산한 값입니다. [1-07 성능 모델링](/blog/embedded/performance-engineering/part1-07-modeling)의 리틀의 법칙을 적용해, 응답을 기다리며 묶여 있는 데이터 양으로 처리량을 추정한 것입니다.

### 256건을 읽으면 8 B/주기가 나올까

다음 Verilog 모델에서 `issued - finished`가 동시에 열린 요청 수입니다. 메모리 쪽은 주소를 항상 받으며 각 요청의 데이터가 준비될 시각을 `due`에 넣습니다. 데이터는 요청 순서대로 한 주기에 한 번씩만 내보냅니다. 실제 주소나 데이터 값은 생략했습니다.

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

Icarus Verilog 13.0으로 동시 요청 상한만 바꾼 결과를 비교합니다.

```bash
# Icarus Verilog 13.0
for n in 1 2 4 7 11 16; do
  iverilog -g2005 -Paxi_read_tb.OUTSTANDING=$n -o t.vvp axi_read_tb.v && vvp -n t.vvp
done
```

```text
outstanding  1  latency  40  bus  8 bytes   0.73 bytes/cycle
outstanding  2  latency  40  bus  8 bytes   1.45 bytes/cycle
outstanding  4  latency  40  bus  8 bytes   2.90 bytes/cycle
outstanding  7  latency  40  bus  8 bytes   5.00 bytes/cycle
outstanding 11  latency  40  bus  8 bytes   7.70 bytes/cycle
outstanding 16  latency  40  bus  8 bytes   7.70 bytes/cycle
```

네 건일 때 식으로 구한 상한은 128 ÷ 44 ≈ 2.91 B/주기입니다. 출력에는 2.90이 찍혔습니다. 열한 건부터는 8에 못 미치는 7.70에서 멈춥니다. 어디서 차이가 난 걸까요?

256건은 모두 8,192 B입니다. R 채널이 한 번도 쉬지 않고 일해도 1,024주기가 걸립니다. 여기에 **첫 데이터가 오기까지의 40주기**가 더해집니다. 따라서 이 구간의 평균은 8,192 ÷ 1,064 ≈ 7.70 B/주기입니다. 동시 요청을 16건으로 늘려도 시작할 때 기다린 40주기는 사라지지 않습니다.

네 건씩 겹칠 때는 64묶음을 처리합니다. 마지막 묶음도 첫 요청이 끝난 뒤 세 건을 마저 받아야 하므로 총 64 × 44 + 12 = 2,828주기입니다. 8,192 ÷ 2,828 ≈ 2.90으로 출력과 맞습니다.

## Cortex-M7에서 버스 폭을 두 배로 늘린다면

실제 코어가 열한 건을 내보낼 수 있는지부터 확인합니다. [Cortex-M7 기술 참조 설명서 표 5-3](https://documentation-service.arm.com/static/5e906da3c8052b1608760e3d#page=69)에서 1차 데이터 캐시를 갖춘 구성의 AXI 포트(AXIM)를 찾습니다.

| 요청 종류 | 최대 동시 요청 수 |
|---|---:|
| 데이터 캐시 라인 채우기(linefill) | 2 |
| 캐시하지 않는 데이터 읽기 | 4 |
| 명령어 읽기 또는 명령 캐시 라인 채우기 | 1 |
| 읽기 합계 | 7 |
| 쓰기 합계 | 39 |
| 읽기와 쓰기를 합친 최대치 | 40 |

맨 아래 숫자만 보면 열한 건을 보내기에 넉넉해 보입니다. 하지만 40건은 쓰기 39건과 명령어 읽기 한 건의 조합입니다. 쓰기가 한도에 이르면 데이터 읽기는 기다립니다.

큰 배열을 캐시에 채우며 순회하는 코드라면 **맨 위의 두 건**을 봅니다. Cortex-M7은 [32 B 캐시 라인](/blog/embedded/performance-engineering/part2-05-cache-basics)을 8 B씩 네 번 읽습니다. 앞의 모델에 이 두 가지 제약과 가상의 지연 40주기를 넣으면 1.45 B/주기, 즉 8 B/주기의 약 18%입니다. 실제 칩에서 측정한 지연이나 대역폭은 아닙니다.

### 버스 폭과 클록, 지연을 하나씩 바꿔 봅니다

같은 모델에서 `OUTSTANDING=2`로 두고 요청 한 건의 크기도 32 B로 유지합니다. 위 명령에서 `-Paxi_read_tb.LATENCY=20`처럼 매개변수를 추가하면 됩니다. Cortex-M7의 AXIM은 64비트로 고정되어 있으므로 두 번째 줄은 설계 대안을 비교하기 위한 가정입니다.

| 바꾼 조건 | 매개변수 | 기준 클록 한 주기당 | 기준 대비 |
|---|---|---:|---:|
| 기준 | `LATENCY=40` | 1.45 B | — |
| 버스 폭 두 배 | `BYTES=16`, `BEATS=2` | 1.52 B | +5% |
| 버스 클록 두 배, 대기 시간 유지 | `LATENCY=80` | 1.52 B | +5% |
| 대기 시간 절반 | `LATENCY=20` | 2.66 B | +83% |

폭을 두 배로 넓히면 32 B를 두 번에 받습니다. 기다리는 40주기는 그대로여서 44주기가 42주기로 줄어들 뿐입니다. 클록을 두 배로 높인 경우에도 메모리에서 기다리는 시간이 같다면 더 빠른 클록으로 80주기를 기다립니다. 출력 0.76 B/주기에 2를 곱해야 같은 시간 동안 받은 양을 비교할 수 있습니다. 반대로 기다리는 시간이 버스 주기 수로 정해지는 구간이라면 클록을 높인 만큼 대기 시간도 짧아집니다.

이 조건에서는 자주 읽는 작은 표를 지연이 짧은 내부 메모리로 옮기는 실험부터 해 볼 만합니다. 큰 배열이라면 직접 메모리 접근(DMA) 컨트롤러에 읽기를 맡기는 방법도 있습니다. 다만 버퍼가 캐시되는 메모리에 있으면 코어와 DMA가 서로 다른 값을 볼 수 있습니다. 전송 방향에 맞춰 캐시를 정리하거나 무효화하는 방법은 [2-07 캐시 라인](/blog/embedded/performance-engineering/part2-07-cache-line)에서 확인합니다. 두 건은 Cortex-M7의 데이터 캐시에 걸린 제한이므로 DMA에는 적용되지 않습니다. 대신 그 컨트롤러가 동시에 낼 수 있는 요청 수와 버스트 길이로 다시 계산합니다.

반대로 이미 R 채널에 매 주기 데이터가 온다면 폭을 늘릴 여지가 있습니다. 이때도 더 넓은 버스를 채울 만큼 요청을 낼 수 있는지 다시 계산해야 합니다.

## 버스트 길이와 주소 순서

동시 요청을 한 건으로 고정해도 요청 한 번에 많이 받으면 기다리는 시간이 덜 아깝습니다. 지연이 40주기라면 8 B씩 한 번 받을 때는 8 ÷ 41 ≈ 0.20 B/주기, 여덟 번 받을 때는 64 ÷ 48 ≈ 1.33 B/주기입니다. DMA 컨트롤러에서 버스트 길이를 고를 때도 같은 계산을 합니다. 설정을 바꿔도 데이터가 빠짐없이 복사되는지는 [3-03 DMA 전송 설계](/blog/embedded/performance-engineering/part3-03-dma-performance)에서 확인합니다.

AXI4에서 한 요청이 옮길 데이터의 양과 주소 순서는 세 신호로 정합니다. 표의 `Ax`는 읽기 주소 채널의 `AR`과 쓰기 주소 채널의 `AW`를 함께 가리킵니다.

| 신호 | 읽는 법 | Cortex-M7의 캐시 라인 읽기 |
|---|---|---|
| `AxLEN` | 전송 횟수에서 1을 뺀 값 | `ARLEN = 3` → 네 번 |
| `AxSIZE` | 2의 지수로 표시한 전송당 바이트 수 | `ARSIZE = 3` → 8 B |
| `AxBURST` | 고정(FIXED), 증가(INCR), 순환(WRAP) | `ARBURST = 0b10` → WRAP |

32 B 라인의 첫 주소가 `0x1000`인데 코어가 당장 필요한 값은 `0x1018`에 있다고 합시다. WRAP으로 그 주소부터 읽으면 다음 주소는 `0x1000`, `0x1008`, `0x1010`입니다. 코어가 먼저 요청한 값을 라인 끝까지 기다리지 않고 받을 수 있습니다.

WRAP에는 2, 4, 8, 16회 전송만 허용됩니다. FIXED는 최대 16회, AXI4의 INCR는 최대 256회입니다. 한 버스트로 4 KB 주소 경계를 넘을 수도 없습니다. 8 B씩 16번 읽는 INCR가 `0x0FC0`에서 시작하면 `0x1000`까지 64 B밖에 남지 않습니다. **여덟 번씩 두 요청으로** 나눠야 합니다.

## 빠른 메모리의 응답도 늦어지는 경우

서로 다른 메모리로 요청을 보내도 응답을 모두 따로 받을 수 있는 것은 아닙니다. AXI4에서 읽기 요청에 붙이는 식별자 `ARID`는 응답의 `RID`로 돌아옵니다. 코어가 같은 ID로 보낸 읽기의 응답은 코어에 요청 순서대로 도착해야 합니다. 서로 다른 ID를 쓰면 준비된 쪽부터 돌려줄 수 있습니다.

처음에는 100주기가 걸리는 메모리에 한 건, 이어서 10주기가 걸리는 메모리에 여덟 건을 보냅니다. 주기마다 한 건을 보내므로 마지막 요청은 8번째 주기에 나갑니다. 요청마다 데이터는 한 번만 받습니다.

아래 모델의 `pick`은 이번 주기에 돌려줄 응답 번호입니다. `SAME_ID=1`이면 앞선 요청이 끝날 때까지 기다립니다. `SAME_ID=0`이면 준비된 요청 가운데 번호가 가장 작은 것을 고릅니다.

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

같은 모델을 두 설정으로 실행한 결과입니다.

```bash
for s in 1 0; do
  iverilog -g2005 -Paxi_id_tb.SAME_ID=$s -o i.vvp axi_id_tb.v && vvp -n i.vvp
done
```

```text
same_id 1  last fast read at cycle 108  all done at 109
same_id 0  last fast read at cycle  18  all done at 101
```

ID를 나누면 마지막 빠른 요청은 8 + 10 = 18번째 주기에 돌아옵니다. ID가 같으면 100번째에 첫 응답을 받은 다음 101번째부터 108번째까지 나머지가 돌아옵니다. `all done`은 마지막 전송이 끝난 다음 주기에 검사하므로 각각 101과 109입니다.

**빠른 쪽의 마지막 응답은 90주기 앞당겨졌습니다.** 그 데이터만으로 다음 계산을 시작할 수 있다면 90주기를 벌었습니다. 아홉 응답이 다 필요하다면 8주기만 줄어듭니다. ID는 C 코드가 아니라 요청을 내보내는 하드웨어가 붙입니다. 이미 만들어진 칩에서는 어떤 요청이 같은 ID를 쓰는지 설명서에서 찾아 지연의 원인을 가리는 데 씁니다. FPGA에서 Manager를 직접 만든다면 ID를 나누는 설계를 시험할 수 있습니다. 이때 연결 회로도 준비된 응답을 먼저 돌려주는지 확인해야 합니다.

## AHB-Lite와 APB에서는 무엇이 겹칠까

코어가 어떤 장치에 접근하느냐에 따라 지나가는 버스가 달라집니다. 아래 그림의 왼쪽은 Cortex-M4, 오른쪽은 Cortex-A를 쓴 구성의 예입니다. `bus matrix`와 `coherent interconnect`는 여러 곳에서 온 요청을 목적지로 이어 주는 연결 회로입니다. `coherent`가 붙은 쪽은 코어 묶음(cluster)들의 캐시 내용이 어긋나지 않게 맞추는 일도 합니다.

![Cortex-M4와 Cortex-A의 버스 비교 — M4는 세 AHB-Lite 포트가 bus matrix를 거쳐 Flash·SRAM·APB로 가고, Cortex-A cluster는 ACE나 CHI로 coherent interconnect에 붙는다](/images/blog/perf-eng/diagrams/part3-01-bus-architecture.svg)

AHB-Lite(Advanced High-performance Bus의 단일 Manager 버전)는 먼저 보낸 요청의 데이터 단계와 다음 요청의 주소 단계를 겹칩니다. 앞 데이터가 늦으면 다음 주소도 함께 기다립니다. AXI처럼 여러 주소를 미리 접수해 놓고 응답 순서를 바꿀 수 없습니다. 주소가 증가하는 버스트가 넘을 수 없는 경계도 AHB-Lite에서는 1 KB입니다.

주변장치 레지스터에 주로 쓰는 APB(Advanced Peripheral Bus)는 전송에 **최소 2단계(Setup·Access)**가 필요합니다.

1. 준비 단계에서 `PSEL`로 장치를 고르고 `PADDR`에 주소를, `PWRITE`에 방향을 표시합니다. 쓰기라면 `PWDATA`도 준비합니다.
2. 접근 단계에서 `PENABLE`을 올립니다. `PREADY`가 0인 동안에는 기다리고, 1일 때 전송을 마칩니다.

읽기 한 번에 최소 두 주기, 읽고 다시 쓰려면 최소 네 주기입니다. 모두 [주변장치 쪽 버스 클록](/blog/embedded/performance-engineering/part3-08-peripheral-clock) 기준입니다. 레지스터 접근 횟수를 줄일 때는 [3-07 MMIO 접근 검증](/blog/embedded/performance-engineering/part3-07-mmio)에서 다룬 읽기 부작용부터 확인합니다.

## 코어와 메모리 사이의 다른 길

Cortex-M7에는 앞에서 계산한 AXIM 말고도 메모리와 장치에 접근하는 포트가 더 있습니다.

| 포트 | 버스 | 쓰임 |
|---|---|---|
| TCM(Tightly Coupled Memory) 포트 | 전용 | 코어 옆에 붙인 빠른 메모리에 접근 |
| AXIM | AXI | 캐시에서 찾지 못한 데이터와 그 밖의 메모리에 접근 |
| AHBP | AHB-Lite | 지연이 짧아야 하는 주변장치에 접근 |
| AHBS | AHB-Lite | DMA 같은 외부 Manager가 TCM에 접근하는 입구 |

내부의 작은 표를 TCM에 놓으면 코어가 읽을 때 앞서 계산한 AXI 캐시 라인 채우기 경로를 거치지 않습니다. 옮길 수 있는 양은 칩에 들어 있는 TCM 크기까지입니다. DMA가 AHBS로 같은 TCM에 접근하면 코어와 겹칠 때 중재가 필요합니다.

![Cortex-A53 구성의 버스 계층 예 — 코어마다 L1이 있고 cluster가 L2를 공유하며, ACE나 CHI로 coherent interconnect와 메모리 컨트롤러를 거쳐 DRAM에 닿는다](/images/blog/perf-eng/diagrams/part3-01-cortex-a-hierarchy.svg)

Cortex-A53에서는 여러 코어가 2차 캐시를 공유할 수 있습니다. 이 그림처럼 2차 캐시를 둔 구성이라면 1차 캐시에서 찾지 못한 데이터도 그 안에서 받을 수 있습니다. 1차 캐시를 채운 횟수로 외부 메모리에서 읽은 양을 바로 계산하기 어려운 이유입니다. 코어 묶음 밖은 ACE(AXI Coherency Extensions) 또는 CHI(Coherent Hub Interface)로 연결합니다.

코어와 메모리 컨트롤러 사이에 작은 스위치를 여럿 둔 연결망을 NoC(Network-on-Chip)라고 부릅니다.

![NoC mesh 예시 — crosspoint 아홉 개가 격자로 이어지고, CPU cluster·메모리 컨트롤러·I/O가 가장자리에 붙는다](/images/blog/perf-eng/diagrams/part3-01-noc.svg)

Arm CMN-600은 스위치에 해당하는 교차점(XP)을 격자로 배치하고, CCN-504는 11개를 고리로 잇습니다. 요청이 거치는 교차점의 수는 코어와 메모리 컨트롤러의 위치에 따라 다릅니다. 앞의 모델에서는 대기 시간을 40주기로 고정했지만, 이런 연결망에서는 출발지와 목적지마다 따로 재야 합니다.

CPU와 DMA가 같은 길을 쓰면 누구를 먼저 보낼지 정해야 합니다. AXI 요청에 붙는 4비트 값 `AxQOS`(Quality of Service)가 그 단서입니다. 규격은 큰 값에 높은 우선순위를 줄 것을 권합니다. 실제 순서와 대기 시간은 칩의 중재 정책에 달려 있습니다.

## 파형에서 병목을 찾는 순서

두 건까지 읽을 수 있는 설계에서 R 채널이 자주 빈다고 합시다. 먼저 `AR`에서 접수한 수에서 `R`의 마지막 전송 수를 뺍니다. 그다음 데이터가 오지 않는 주기의 신호를 봅니다.

| 파형에 보이는 것 | 다음에 확인할 것 |
|---|---|
| 열린 요청이 0이고 `ARVALID = 0` | 다음 주소를 계산하려면 앞서 읽은 값이 필요한가? |
| `ARVALID = 1`인데 `ARREADY = 0` | 어느 연결 구간이 다음 주소를 받지 못하는가? |
| 두 건이 열린 채 `RREADY = 1`, `RVALID = 0` | 메모리가 처리 중인가, 같은 ID의 앞 응답을 기다리는가? |
| `RVALID = 1`인데 `RREADY = 0` | 데이터를 받는 쪽에 빈 공간이 있는가? |

이 표는 해당 인터페이스의 파형을 볼 수 있을 때 씁니다. 실물 칩에서 성능 감시 장치(PMU, Performance Monitoring Unit)만 보인다면 장치가 실제로 세는 이벤트부터 확인합니다. 예를 들어 CMN-600의 교차점에서 센 이벤트만으로 매 주기의 AXI 신호를 복원할 수는 없습니다. 코어 쪽 이벤트를 읽는 절차는 [2-10 PMU](/blog/embedded/performance-engineering/part2-10-pmu)에 있습니다.

### 응답은 왔는데 읽기에 실패했다면

`RVALID`와 `RREADY`가 모두 1이어도 읽기에 실패할 수 있습니다. AXI4에서는 읽기 데이터마다 `RRESP`를, 한 버스트의 쓰기 결과로 `BRESP`를 확인합니다.

| 값 | 이름 | 의미 |
|---|---|---|
| `0b00` | OKAY | 일반 접근 성공. 배타적 쓰기라면 갱신 실패 |
| `0b01` | EXOKAY | 배타적 접근 성공 |
| `0b10` | SLVERR | 대상에 도달했으나 요청을 처리하지 못함 |
| `0b11` | DECERR | 주소에 대응하는 대상을 찾지 못하는 등의 오류 |

Cortex-M7에서는 이런 외부 오류가 버스 예외(BusFault)를 일으킬 수 있습니다. BusFault가 비활성 상태라면 HardFault로 승격됩니다. 주소를 조사할 때는 먼저 버스 오류 상태 레지스터(`BFSR`)를 읽습니다.

- **데이터 읽기**에서 `PRECISERR`와 `BFARVALID`가 모두 1이면 `BFAR`에서 오류 주소를 확인합니다.
- **비동기 쓰기 오류**는 `BFAR`로 주소를 확정할 수 없습니다. `IMPRECISERR`가 1이면 `CM7_ABFSR`을 봅니다. 이 레지스터의 `AXIM` 비트가 1일 때만 `AXIMTYPE`으로 SLVERR와 DECERR를 구분합니다.

DECERR라면 주소와 메모리 맵이 맞는지부터 봅니다. SLVERR라면 그 장치의 전원과 클록이 켜져 있는지, 읽기 전용 위치에 쓰지 않았는지를 봅니다.

## 정리

64비트 AXI 버스에서 32 B씩 읽을 때, 대기 시간이 40주기라면 동시 요청 열한 건이 있어야 첫 응답 이후 매 주기 데이터를 받습니다. Cortex-M7의 데이터 캐시 라인 읽기처럼 두 건으로 제한된 경우에는 같은 모델에서 폭을 두 배로 넓혀도 약 5%만 빨라졌습니다.

실제 장치에서는 우선 열린 요청을 세고, 주소를 못 보내는지 데이터가 못 돌아오는지 확인합니다. 그다음 응답의 순서가 중요한지, 모든 응답을 받은 시간이 중요한지를 구분하면 바꿀 조건이 좁혀집니다.

다음 [3-02 버스 경합](/blog/embedded/performance-engineering/part3-02-bus-contention)에서는 이 모델에서 뺀 다른 사용자를 추가합니다. M2 Pro에서 다른 스레드가 메모리를 복사하는 동안 읽기 한 건의 시간이 어떻게 달라지는지 봅니다.

## 관련 항목

- [Modern Embedded Recipes의 AXI 인터페이스](/blog/embedded/modern-recipes/part11-04-axi)에는 4 KB 경계에서 버스트를 나누는 C 코드와 버스트 길이별 비교가 있습니다.
- [3-03 DMA 전송 설계](/blog/embedded/performance-engineering/part3-03-dma-performance)에서는 DMA 컨트롤러가 지원하는 전송 폭과 길이를 확인합니다.

## 참고 자료

- [Arm AMBA AXI and ACE Protocol Specification, IHI 0022E](https://documentation-service.arm.com/static/6425706579edab6d64fb6f54) A3장 전송과 응답, A5·A6장 ID와 순서 보장, A8장 QoS
- [Cortex-M7 Technical Reference Manual, DDI 0489D](https://documentation-service.arm.com/static/5e906da3c8052b1608760e3d) 1.3절 인터페이스, 3.3.9절 오류 레지스터, 5.2절 예외, 5.4.1절 동시 요청과 버스트
- [Cortex-M7 Devices Generic User Guide](https://documentation-service.arm.com/static/61efd6602dd99944d051417b#page=258)의 버스 오류 상태 레지스터와 [Cortex-A53 설명서](https://documentation-service.arm.com/static/5e907590c8052b1608761100#page=29)의 메모리 구성
- [AHB 규격 IHI 0033C](https://documentation-service.arm.com/static/6141bf0d674a052ae36ca811) 3.1절과 3.6절, [APB 규격 IHI 0024E](https://documentation-service.arm.com/static/63fe2c1356ea36189d4e79f3) 3장
- Linux v6.12의 [CMN](https://github.com/torvalds/linux/blob/v6.12/Documentation/admin-guide/perf/arm-cmn.rst)과 [CCN](https://github.com/torvalds/linux/blob/v6.12/Documentation/admin-guide/perf/arm-ccn.rst) 성능 카운터 설명
