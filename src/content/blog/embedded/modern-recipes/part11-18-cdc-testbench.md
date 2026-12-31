---
title: "시뮬레이션은 통과하는데 보드에서 가끔 틀릴 때 — 클록을 건너는 신호"
slug: "embedded/modern-recipes/part11-18-cdc-testbench"
date: 2026-12-31T15:20:00
description: "시뮬레이션은 늘 통과하는데 FPGA에서는 한 시간에 한 번 값이 틀립니다. 스스로 판정하는 테스트벤치를 만들고, 플립플롭에 무작위 지연 모델을 넣어 클록을 건너는 여러 비트가 깨지는 모습과 gray code, handshake의 차이를 확인합니다."
series: "Modern Embedded Recipes"
seriesOrder: 167
tags: [recipes, fpga, verilog, cdc, simulation]
draft: true
topics: ["embedded"]
---

## 한 줄 요약

> **보통의 RTL 시뮬레이션은 클록이 다른 두 회로 사이에서 생기는 오류를 보여 주지 않습니다.** 여러 비트를 비트마다 동기화하면 섞인 값이 나옵니다. gray code나 handshake로 건너고, 시뮬레이션에는 흔들리는 플립플롭 모델을 넣어 확인합니다.

## 어떤 상황에서 쓰나

ADC에서 받은 데이터의 개수를 100 MHz 클록으로 세고, 약 135 MHz로 도는 다른 회로가 그 값을 읽습니다. 시뮬레이션은 밤새 돌려도 통과합니다. 보드에 올리면 한 시간에 한 번쯤 개수가 엉뚱하게 튑니다. 다시 돌리면 다른 때에 틀립니다.

이럴 때는 테스트를 더 오래 돌려도 소용이 없을 수 있습니다. 시뮬레이터가 그 오류를 **아예 만들지 못하기** 때문입니다. 이 글은 다음을 차례로 합니다.

- 사람이 파형을 보지 않아도 되는 테스트벤치를 만듭니다.
- 왜 통과하는지 보고, 오류가 나도록 모델을 바꿉니다.
- 고친 두 회로가 같은 조건에서 버티는지 봅니다.

Icarus Verilog 13.0과 Verilator 5.054로 macOS에서 실행했습니다. **FPGA 합성과 보드 실행은 하지 않았습니다.** 위의 "한 시간에 한 번"은 상황을 설명하는 말이고 잰 값이 아닙니다.

## 1. 문제의 회로

1비트를 다른 클록으로 넘길 때는 플립플롭 두 개를 거칩니다([11-01](/blog/embedded/modern-recipes/part11-01-fpga-basics)). 이 회로를 비트 수만큼 늘려 8비트 카운터에 쓴 것이 `pass_binary`입니다. 언뜻 보면 규칙을 지켰습니다. 나머지 둘은 뒤에서 볼 고친 회로입니다.

```verilog title="cross.v"
// cross.v: carry an 8-bit counter from clk_a to clk_b in three ways
`timescale 1ns/1ps

module sync2 #(parameter W = 1) (            // two flip-flops per bit
    input  wire         clk,
    input  wire [W-1:0] d,
    output reg  [W-1:0] q
);
    wire [W-1:0] s1;
    first_ff #(.W(W)) u_first (.clk(clk), .d(d), .q(s1));
    always @(posedge clk) q <= s1;
endmodule

module pass_binary (input wire clk_b, input wire [7:0] count_a, output wire [7:0] count_b);
    sync2 #(.W(8)) u (.clk(clk_b), .d(count_a), .q(count_b));      // Bad
endmodule

module pass_gray (input wire clk_a, input wire clk_b,
                  input wire [7:0] count_a, output reg [7:0] count_b);
    reg  [7:0] gray_a = 0;
    wire [7:0] gray_b;
    integer i;
    always @(posedge clk_a) gray_a <= count_a ^ (count_a >> 1);    // register, then cross
    sync2 #(.W(8)) u (.clk(clk_b), .d(gray_a), .q(gray_b));
    always @* for (i = 0; i < 8; i = i + 1) count_b[i] = ^(gray_b >> i);
endmodule

module pass_handshake (input wire clk_a, input wire clk_b,
                       input wire [7:0] count_a, output reg [7:0] count_b);
    reg  [7:0] hold_a = 0;
    reg        req_a = 0, seen_b = 0;
    wire       req_b, ack_a;
    sync2 #(.W(1)) u_req (.clk(clk_b), .d(req_a),  .q(req_b));
    sync2 #(.W(1)) u_ack (.clk(clk_a), .d(seen_b), .q(ack_a));
    always @(posedge clk_a)
        if (ack_a == req_a) begin            // the other side has taken the last one
            hold_a <= count_a;
            req_a  <= ~req_a;
        end
    initial count_b = 0;
    always @(posedge clk_b)
        if (req_b != seen_b) begin           // hold_a has been still for a while
            count_b <= hold_a;
            seen_b  <= req_b;
        end
endmodule
```

`sync2`의 첫 플립플롭만 `first_ff`라는 모듈로 떼어 두었습니다. 다른 클록의 신호를 직접 받는 곳이 여기뿐이고, 나중에 이 부분만 바꿔 끼우기 위해서입니다.

## 2. 스스로 판정하는 테스트벤치

파형을 눈으로 보는 시험은 한 번은 되지만 매번은 못 합니다. 그래서 테스트벤치가 답을 알고 비교하게 합니다.

카운터라면 규칙이 간단합니다. 받은 값은 보낸 쪽의 **조금 전 값**이어야 합니다. 두 클록을 건너느라 늦어지는 것은 괜찮고, 몇 걸음 이상 뒤처졌거나 앞선 값이면 틀린 것입니다. `count_a - got`을 8비트로 계산하면 앞선 값은 250 같은 큰 수가 되어 한 번의 비교로 둘 다 잡힙니다.

```verilog title="tb.v"
// tb.v: a testbench that decides by itself. The last line is PASS or FAIL.
`timescale 1ns/1ps
module tb;
    reg clk_a = 0, clk_b = 0;
    always #5.0 clk_a = ~clk_a;              // 100 MHz
    always #3.703 clk_b = ~clk_b;              // about 135 MHz, no fixed relation
    reg [7:0] count_a = 0;
    always @(posedge clk_a) count_a <= count_a + 1;

    wire [7:0] got[0:2];
    pass_binary    u0 (.clk_b(clk_b), .count_a(count_a), .count_b(got[0]));
    pass_gray      u1 (.clk_a(clk_a), .clk_b(clk_b), .count_a(count_a), .count_b(got[1]));
    pass_handshake u2 (.clk_a(clk_a), .clk_b(clk_b), .count_a(count_a), .count_b(got[2]));

    integer k, reads = 0, bad[0:2], late[0:2], limit[0:2];
    reg [7:0] age;
    initial for (k = 0; k < 3; k = k + 1) begin
        bad[k] = 0; late[k] = 0; limit[k] = (k == 2) ? 8 : 3;    // the handshake takes longer
    end
    always @(negedge clk_b) if ($realtime > 200) begin
        reads = reads + 1;
        for (k = 0; k < 3; k = k + 1) begin
            age = count_a - got[k];          // how many steps behind; must be small
            if (age > limit[k]) begin
                if (bad[k] == 0)
                    $display("way %0d at %0.1f ns: source %b, received %b", k, $realtime, count_a, got[k]);
                bad[k] = bad[k] + 1;
            end else if (age > late[k]) late[k] = age;
        end
    end
    initial begin
        #1000000;                            // 1 ms
        $display("binary     wrong %0d of %0d reads, up to %0d steps behind", bad[0], reads, late[0]);
        $display("gray       wrong %0d of %0d reads, up to %0d steps behind", bad[1], reads, late[1]);
        $display("handshake  wrong %0d of %0d reads, up to %0d steps behind", bad[2], reads, late[2]);
        if (bad[0] + bad[1] + bad[2] == 0) $display("PASS"); else $display("FAIL");
        $finish;
    end
endmodule
```

허용하는 걸음 수는 회로가 늦어지는 만큼 정합니다. 플립플롭 두 단이면 3이고, 답을 주고받는 handshake는 8로 넉넉히 두었습니다. 출력에 `up to N steps behind`를 함께 찍는 것은 이 값이 너무 느슨하지 않은지 보기 위해서입니다.

```verilog title="first_ff.v"
// first_ff.v: the flip-flop that meets the foreign clock. Simulation only when CDC_MODEL is set.
`timescale 1ns/1ps
module first_ff #(parameter W = 1, parameter real WINDOW = 0.2) (
    input  wire         clk,
    input  wire [W-1:0] d,
    output reg  [W-1:0] q
);
    initial q = 0;
`ifdef CDC_MODEL
    genvar i;
    generate for (i = 0; i < W; i = i + 1) begin : g
        reg  old = 0, now = 0;
        real t = -1000.0;
        always @(d[i]) begin old = now; now = d[i]; t = $realtime; end
        always @(posedge clk)                // changed just before the edge: old or new, by chance
            q[i] <= ($realtime - t < WINDOW && $urandom % 2 == 0) ? old : d[i];
    end endgenerate
`else
    always @(posedge clk) q <= d;
`endif
endmodule
```

먼저 `CDC_MODEL` 없이, 평범한 플립플롭으로 돌립니다.

```bash
iverilog -g2012 -Wall -o plain tb.v cross.v first_ff.v
vvp plain
```

```text
binary     wrong 0 of 134998 reads, up to 2 steps behind
gray       wrong 0 of 134998 reads, up to 3 steps behind
handshake  wrong 0 of 134998 reads, up to 7 steps behind
PASS
```

13만 번 읽어 한 번도 틀리지 않았습니다. Verilator로 돌려도 같은 결과입니다.

```bash
verilator --binary --timing -Wno-fatal --top-module tb tb.v cross.v first_ff.v --Mdir vl
./vl/Vtb
```

## 3. 왜 통과하나

RTL 시뮬레이션에서는 카운터의 8비트가 **정확히 같은 순간에** 바뀝니다. 읽는 쪽은 바뀌기 전의 값이나 바뀐 뒤의 값만 봅니다. 그 사이는 없습니다.

실제 칩에서는 두 가지가 다릅니다.

- **비트마다 도착하는 시각이 다릅니다.** 배선의 길이가 다르기 때문입니다. 87(`01010111`)이 88(`01011000`)로 바뀔 때는 네 비트가 한꺼번에 바뀌는데, 읽는 순간이 그 한가운데면 일부만 새 값입니다.
- **읽는 순간에 바뀐 비트는 정해지지 않습니다.** 플립플롭의 출력이 잠시 0도 1도 아니다가 어느 한쪽으로 갑니다. 이것이 metastability입니다. 두 번째 플립플롭은 첫 번째가 정해질 시간을 벌어 줍니다. 하지만 **어느 쪽으로 정해질지는 비트마다 따로입니다.**

두 플립플롭은 비트 하나를 0이나 1로 만들어 줄 뿐, 여덟 비트가 같은 때의 값인지는 책임지지 않습니다.

## 4. 흔들리는 플립플롭을 넣습니다

`first_ff.v`의 `CDC_MODEL` 쪽이 이 둘을 흉내 냅니다. 클록 직전 0.2 ns 안에 바뀐 비트는 옛 값과 새 값 가운데 하나를 비트마다 무작위로 고릅니다. 회로와 테스트벤치는 그대로입니다.

```bash
iverilog -g2012 -DCDC_MODEL -o model tb.v cross.v first_ff.v
vvp model
```

```text
way 0 at 6006.3 ns: source 01011001, received 01011111
binary     wrong 436 of 134998 reads, up to 3 steps behind
gray       wrong 0 of 134998 reads, up to 3 steps behind
handshake  wrong 0 of 134998 reads, up to 7 steps behind
FAIL
```

`pass_binary`가 틀립니다. 첫 줄의 `01011111`은 95입니다. 카운터는 아직 89인데 읽는 쪽은 95를 봤습니다. 87에서 88로 넘어가는 순간에 걸려, 넷째 비트는 88의 1을 받고 아래 세 비트는 87의 `111`을 받은 값입니다. 카운터는 95를 거친 적이 없습니다.

FIFO의 쓰기 위치를 이렇게 넘겼다면 읽는 쪽은 아직 쓰지 않은 칸을 데이터로 읽습니다. 증상은 한참 뒤, 다른 자리에서 나타납니다.

0.2 ns는 어떤 칩의 값이 아니라 정한 값입니다. 줄이면 틀리는 횟수도 거의 비례해서 줄었습니다.

| 흔들리는 구간 | 134998번 가운데 틀린 읽기 |
|---:|---:|
| 0.2 ns | 436 |
| 0.1 ns | 207 |
| 0.02 ns | 44 |

구간이 아주 짧고 값이 가끔만 바뀌는 회로라면 오류도 드물어집니다. 드물 뿐 없어지지는 않습니다. **이 횟수로 보드의 고장 주기를 계산할 수는 없습니다.** 이 모델은 오류가 날 수 있는 구조인지를 알려 줄 뿐입니다.

두 클록의 주기도 살펴야 합니다. 처음에는 `#3.7`로 두었는데, 구간을 0.02 ns로 줄이자 틀린 읽기가 하나도 나오지 않았습니다. 주기가 10 ns와 7.4 ns면 두 클록의 간격이 0.2 ns 단위로만 나오기 때문입니다. `#3.703`처럼 딱 떨어지지 않는 값으로 바꾸니 여러 간격을 골고루 지나갔습니다.

## 5. 고치는 두 가지

### gray code: 한 번에 한 비트만 바뀌게

gray code는 이웃한 두 수가 한 비트만 다른 표기입니다. 바뀌는 비트가 하나면 무작위로 골라도 결과는 옛 값이거나 새 값입니다. 둘 다 맞는 답입니다.

`pass_gray`에서 지켜야 할 것은 `gray_a`라는 레지스터입니다. 이진수를 gray로 바꾸는 XOR의 출력을 바로 넘기면, 실제 회로에서는 입력 비트들이 조금씩 다르게 도착하는 동안 출력이 여러 번 흔들릴 수 있습니다. 레지스터에 담으면 클록마다 한 비트만 바뀝니다. RTL 시뮬레이션에는 이 흔들림이 없어서, 레지스터를 빼도 시험은 알려 주지 않습니다.

1씩 늘거나 주는 값에만 쓸 수 있습니다. 3에서 7로 뛰는 값은 gray로 바꿔도 여러 비트가 바뀝니다. 비동기 FIFO의 읽기와 쓰기 위치가 맞는 자리입니다.

### handshake: 멈춰 두고 알린다

`pass_handshake`는 값을 `hold_a`에 고정해 두고 "새 값이 있다"는 1비트만 건넵니다. 읽는 쪽이 그 신호를 받았을 때는 데이터가 바뀐 지 두 클록쯤 지난 뒤입니다. 가져갔다는 답이 돌아와야 다음 값을 담습니다.

아무 값이나 넘길 수 있는 대신 느립니다. 위 출력에서 handshake는 7걸음까지 늦었고, 그 사이의 값은 건너뜁니다. 모든 값을 빠짐없이 빠르게 넘기려면 비동기 FIFO가 필요합니다.

| 넘길 것 | 방법 |
|---|---|
| 1비트, 받는 클록보다 충분히 긴 신호 | 플립플롭 두 개 |
| 1씩 변하는 위치나 개수 | gray code + 플립플롭 두 개 |
| 가끔 바뀌는 설정값, 여러 비트의 결과 | handshake |
| 쉬지 않고 오는 데이터 | 비동기 FIFO. 직접 만들기보다 벤더나 검증된 IP |

## 6. 시뮬레이션이 끝나고 할 일

이 테스트벤치는 내가 `first_ff`를 거치게 한 신호만 흔듭니다. 동기화 회로를 아예 빠뜨린 신호는 흔들리지 않으므로 여전히 통과합니다. 그래서 다음 두 가지가 더 필요합니다. 여기서는 둘 다 실행하지 않았습니다.

- **정적 검사와 타이밍 제약.** Vivado의 `report_cdc`는 클록을 건너는 곳을 회로에서 찾아 줍니다. 여러 비트를 동기화 없이 넘긴 곳은 Critical로 나옵니다. gray code도 비트들이 도착하는 차이가 보내는 쪽 한 주기보다 커지면 두 번의 변화가 섞일 수 있으니, 그 경로의 지연에 상한을 둡니다. 두 클록을 무관하다고만 선언하면 이 지연은 검사되지 않습니다. 명령과 조건은 [11-02](/blog/embedded/modern-recipes/part11-02-vivado-usage)에 있습니다.
- **칩 안의 파형.** 보드에서는 ILA로 봅니다. 트리거를 "이상한 값"이 아니라 테스트벤치와 같은 규칙, 곧 "직전에 받은 값보다 줄었거나 너무 많이 늘었다"로 거는 편이 원인에 가깝습니다. ILA는 받는 쪽 클록으로 정해진 뒤의 값을 기록하므로 metastability 자체를 보여 주지는 않습니다.

타이밍 검사가 통과했다는 말도 조심해서 읽습니다. 서로 무관한 클록으로 선언한 경로는 검사에서 빠지므로, 통과가 이 글의 문제까지 확인했다는 뜻은 아닙니다.

## 정리

- 늘 통과하는 시뮬레이션에는 이 오류를 만들 방법이 없었습니다. 첫 플립플롭만 바꿔 끼우자 같은 테스트벤치가 바로 찾았습니다.
- 플립플롭 두 개는 비트 하나를 안정시킵니다. 여러 비트가 같은 순간의 값인지는 지켜 주지 않습니다.
- 1씩 변하는 값은 gray code로, 나머지는 값을 멈춰 두는 handshake나 비동기 FIFO로 넘깁니다.
- 모델은 내가 표시한 곳만 봅니다. 빠뜨린 곳은 CDC 리포트로 찾습니다.

## 참고 자료

- [Icarus Verilog 문서](https://steveicarus.github.io/iverilog/), [Verilator 문서](https://verilator.org/guide/latest/) — 실행에 쓴 두 시뮬레이터
- AMD Vivado 문서 UG835(`report_cdc`), UG901(`ASYNC_REG`) — 조건은 [11-02](/blog/embedded/modern-recipes/part11-02-vivado-usage)와 [11-01](/blog/embedded/modern-recipes/part11-01-fpga-basics)에서 다룹니다

## 관련 항목

- [11-01: FPGA 기초](/blog/embedded/modern-recipes/part11-01-fpga-basics) — 플립플롭 두 개짜리 동기화 회로와 리셋
- [11-02: Vivado 사용법](/blog/embedded/modern-recipes/part11-02-vivado-usage) — 배선 지연을 넣은 시뮬레이션, `report_cdc`, ILA
- [11-04: AXI 인터페이스](/blog/embedded/modern-recipes/part11-04-axi) — 같은 클록 안에서 값을 주고받는 약속
- [Driver Co-sim Ch 3: Verilator](/blog/tools/emulation/driver-cosim/chapter03-verilator) — C++에서 RTL을 돌리는 테스트벤치
