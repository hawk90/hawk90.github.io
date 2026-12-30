---
title: "FPGA 기초 분석 — LUT·FF·BRAM·DSP 자원 구조"
slug: "embedded/modern-recipes/part11-01-fpga-basics"
date: 2026-04-20T09:00:00
description: "2 KB 버퍼 하나가 왜 작은 FPGA의 세 배를 차지할까요? Verilog 한 줄이 LUT·FF·BRAM·DSP 가운데 무엇이 되는지 합성해서 세어 보고, 설계가 칩에 들어가는지 계산하는 법을 정리합니다."
series: "Modern Embedded Recipes"
seriesOrder: 123
tags: [recipes, fpga, basics]
topics: ["embedded"]
---

## 한 줄 요약

> **FPGA에는 정해진 부품이 정해진 수만큼 있고, Verilog를 쓰는 모양에 따라 어느 부품이 되는지가 갈립니다.** 부품이 못 하는 일을 한 줄이라도 요구하면 합성 도구는 오류를 내지 않고 다른 부품 수백, 수천 개로 대신 만듭니다.

## 어떤 문제를 푸는가

센서 값을 2 KB만큼 모아 두는 버퍼를 만들었습니다. 시뮬레이션은 맞았는데, 가장 작은 7 series 칩인 XC7S6에 넣으려니 자원이 모자랍니다. Verilog를 칩 안의 부품 목록으로 바꾸는 일을 합성(synthesis)이라고 합니다. C의 컴파일에 해당합니다. 합성 결과를 보니 버퍼 하나가 논리식을 만드는 부품인 LUT를 칩의 세 배, 1비트를 저장하는 플립플롭(FF)을 두 배 쓴다고 합니다. 이 칩에는 메모리가 22 KB나 들어 있습니다. 2 KB가 왜 안 들어갈까요?

FPGA(Field-Programmable Gate Array)는 작은 부품을 잔뜩 깔아 놓고 그 사이의 배선을 바꿔 회로를 만드는 칩입니다. CPU가 명령을 차례로 읽는다면 FPGA는 회로 자체가 바뀝니다. 그래서 여러 일을 같은 클록에 하거나, 입력에서 출력까지 걸리는 클록 수를 늘 같게 하거나, 시중의 칩에 없는 버스를 받아야 할 때 씁니다. 대신 부품의 수가 정해져 있어 **들어가지 않는 설계는 느린 것이 아니라 아예 만들 수 없습니다.**

이 글은 이 버퍼를 네 가지로 고쳐 가며 무엇이 달라지는지 봅니다. 그다음 다른 부품에도 같은 함정이 있는지, 내 설계가 칩에 들어가는지 어떻게 세는지로 이어 갑니다. Verilog를 처음 본다면 두 가지만 알면 읽을 수 있습니다.

- `always @(posedge clk)`는 클록이 0에서 1로 오를 때마다 블록 안을 실행하라는 뜻입니다.
- `<=`는 그 순간에 모든 레지스터를 한꺼번에 바꾸는 대입입니다. `if (we) mem[waddr] <= din;`은 "클록이 오를 때 `we`가 1이면 저장한다"입니다.

합성은 공개 도구인 Yosys 0.71의 `synth_xilinx -family xc7`로 했습니다. Vivado는 이 글을 쓴 Mac에서 돌지 않습니다. 같은 코드라도 Vivado가 내는 개수는 다를 수 있습니다. 그러나 **부품이 할 수 없는 일**은 칩의 성질이라 도구를 바꿔도 같습니다. 그 근거는 AMD 문서로 따로 적었습니다.

## 칩 안에 있는 것

AMD(옛 Xilinx) 7 series를 기준으로 합니다. 부품은 세로 열로 놓여 있고, 한 열에는 같은 종류만 있습니다.

![7 series의 클록 구역 하나. CLB 50개, BRAM 10개, DSP 20개, CLB 50개가 각각 세로 열로 놓이고 가운데 줄에서 클록이 위아래로 퍼진다. CLB 하나는 slice 두 개이고, slice마다 6입력 LUT 네 개와 FF 여덟 개가 있다](/images/blog/modern-recipes/diagrams/part11-01-columns.svg)

| 부품 | 하는 일 | 할 수 없는 일 |
|---|---|---|
| LUT(Look-Up Table) | 입력 6개까지의 논리식 하나. 답 64개를 적은 작은 표 | 입력이 7개 이상이면 여러 개를 이어야 함 |
| FF(Flip-Flop) | 클록이 오를 때 1비트를 저장 | 없음. 가장 자유로운 저장소이지만 한 개가 1비트 |
| BRAM(Block RAM) | 36 Kb 메모리. 18 Kb 두 개로 나눠 쓸 수 있음 | **클록 없이 읽기, 내용을 한꺼번에 지우기** |
| DSP48E1 | 25 × 18비트 곱셈과 48비트 누산 | 더 넓은 곱셈을 혼자 하기, **비동기 리셋** |

slice는 LUT 네 개와 FF 여덟 개를 묶은 단위이고, 두 slice가 CLB(Configurable Logic Block)입니다. slice의 약 3분의 1은 SLICEM이라고 해서 LUT를 작은 메모리로도 쓸 수 있습니다(UG474). 나머지 SLICEL의 LUT는 논리만 됩니다.

LUT가 표라는 것은 이런 뜻입니다. 아래 식은 AND, OR, NOT이 섞여 있지만 입력이 네 개뿐이므로 LUT 하나가 됩니다. 식이 복잡한지가 아니라 **입력이 몇 개인지**로 개수가 정해집니다.

```verilog
module lut_demo(input wire a, b, c, d, output wire y);
    assign y = (a & b) | (~c & d);
endmodule
```

## 버퍼 하나를 네 가지로

버퍼의 핵심은 몇 줄입니다. `HOW`를 바꿔 가며 합성했습니다. 전체 코드는 [아래](#전체-코드)에 있습니다.

```verilog
    always @(posedge clk) begin
        if (HOW == 2 && rst)
            for (i = 0; i < 2048; i = i + 1) mem[i] <= 8'd0;
        else if (w_en)
            mem[w_addr] <= w_data;
        q <= mem[raddr];
        // ... sweep counter elided
    end
    assign dout = (HOW == 1) ? mem[raddr] : q;
```

| `HOW` | 다른 점 | LUT | FF | 36 Kb BRAM | XC7S6에 |
|---|---|---:|---:|---:|---|
| 0 | 읽은 값을 레지스터 `q`에 받음 | 0 | 0 | 0.5 | 들어감 |
| 1 | 주소를 주면 클록 없이 바로 읽음 | 554 | 0 | 0 | LUT의 15% |
| 2 | 리셋할 때 전체를 0으로 지움 | 11,390 | 16,392 | 0 | **3배가 필요** |
| 3 | 리셋한 뒤 한 칸씩 차례로 지움 | 23 | 12 | 0.5 | 들어감 |

처음의 버퍼는 `HOW`가 2였습니다. 코드에서 다른 것은 두 줄인데 결과는 BRAM 반 개와 FF 16,392개입니다. 이유는 BRAM의 문이 하나씩만 열리기 때문입니다. BRAM의 개수는 용량과 폭으로 정해집니다. 2,048 × 8비트는 16 Kb라 18 Kb짜리 반쪽에 들어가고, 그래서 표에 0.5로 나옵니다. 36 Kb 하나는 4,096칸 × 9비트, 2,048 × 18, 1,024 × 36, 512 × 72처럼 정해진 모양으로만 씁니다. 가장 넓은 72비트는 한쪽 포트로 쓰고 다른 쪽으로 읽는 구성에서만 됩니다. 그래서 깊이가 얕아도 폭이 72비트를 넘으면 두 개가 듭니다. BRAM은 클록마다 포트당 한 주소를 읽거나 씁니다. "지금 2,048칸을 모두 0으로"라는 요구를 받아 줄 선이 없습니다. BRAM에도 리셋 입력이 있지만 [출력 쪽 레지스터만](https://docs.amd.com/v/u/en-US/ug473_7Series_Memory_Resources) 지웁니다(UG473). 그래서 합성 도구는 모든 비트를 한꺼번에 지울 수 있는 부품인 FF로 2,048 × 8비트를 만들고, 그 가운데 한 칸을 고르는 회로를 LUT로 붙였습니다. 문법은 맞으므로 오류도 없습니다.

### 읽기를 레지스터에 받으면 한 클록 늦습니다

`HOW`가 1인 버퍼도 BRAM을 못 씁니다. BRAM은 읽기도 클록에 맞춰서만 하기 때문입니다. 그래서 LUT를 메모리로 쓰는 SLICEM을 빌렸습니다. 554개 가운데 384개가 메모리인데, XC7S6에서 메모리로 쓸 수 있는 LUT는 1,120개뿐이라 그쪽으로는 34%입니다. 전체의 15%만 보고 여유가 있다고 여기면 비슷한 버퍼 셋째에서 막힙니다.

0으로 바꾸면 해결되지만 공짜는 아닙니다. **읽은 값이 한 클록 늦게 나옵니다.** 주소 5와 6에 각각 `11`과 `22`를 넣고 읽은 시뮬레이션 결과입니다.

```text
read      HOW 0  HOW 1
addr 5    11     11
addr 6    11     22     address just changed
addr 6    22     22     one clock later
after reset, addr 6: HOW 0 22, HOW 3 00 (2048 clocks)
```

주소를 6으로 바꾼 직후에 `HOW 0`은 아직 5번의 값을 내고 있습니다. 이 값을 쓰는 회로는 한 클록 기다려야 합니다. 뒤쪽을 그대로 두고 이 줄만 바꾸면 자원은 줄고 값은 하나씩 밀립니다.

### 정말 지워야 하는지부터 봅니다

마지막 줄을 보면 `HOW 0`은 리셋한 뒤에도 옛 값 `22`를 그대로 들고 있습니다. 이것이 문제인지는 쓰임새에 달려 있습니다.

- **쓴 만큼만 읽는 버퍼**라면 지울 필요가 없습니다. 몇 개를 썼는지 세는 카운터만 리셋하면 옛 값은 읽히지 않습니다. 센서 버퍼는 대개 여기에 듭니다.
- **안 쓴 칸도 읽는 표**라면 `HOW` 3처럼 한 칸씩 지웁니다. 2,048클록, 100 MHz에서 약 20 µs가 걸리고, 그동안 `busy`가 1입니다. 이때 들어온 쓰기는 무시되므로 앞의 회로가 기다려야 합니다.

## 다른 부품에도 같은 함정이 있습니다

곱셈과 지연 회로도 한 곳씩만 바꿔 봤습니다.

| 회로 | 바꾼 것 | 결과 | 이유 |
|---|---|---|---|
| 16 × 16 곱셈 누산 | 기준 | DSP 1 | 누산 레지스터까지 DSP 안에 들어감 |
| | 리셋을 비동기로 | DSP 1, FF 48 | DSP의 레지스터는 동기 리셋만 됨(UG479). 48비트가 밖으로 나옴 |
| 25 × 18 곱셈 누산 | 기준 | DSP 1 | 곱셈기의 한계 크기 |
| | 26 × 18로 | DSP 2, LUT 48, FF 48 | 1비트가 넘쳐 둘로 나눠 곱하고 더함 |
| 1비트를 32클록 늦추기 | 기준 | LUT 1 | SLICEM의 LUT가 32비트 시프트 레지스터가 됨 |
| | 리셋 때 전체를 지움 | FF 32 | 이 시프트 레지스터는 리셋이 안 됨(UG474) |

모두 같은 이야기입니다. **큰 부품일수록 리셋이나 폭에 조건이 있고, 조건을 벗어나면 낱개의 FF와 LUT로 돌아갑니다.** 그래서 습관처럼 모든 레지스터에 리셋을 넣지 않습니다. 리셋이 필요한 것은 처음 값이 틀리면 안 되는 레지스터, 곧 상태와 카운터와 "값이 유효함" 표시입니다. 데이터가 지나가는 레지스터는 유효 표시가 0이면 아무도 읽지 않습니다.

곱셈의 폭은 부호가 있는 수의 기준입니다. 부호 없는 수는 맨 앞에 0을 붙여야 하므로 24 × 17까지가 DSP 하나입니다.

계산이 가끔 필요한 것이라면 26비트가 DSP 둘이 되어도 괜찮습니다. 표는 피하라는 목록이 아니라 **모르고 넘지 말라는 경계**입니다.

## 칩에 들어가는지 셉니다

합성 도구는 `RAM64M`이나 `SRLC32E` 같은 부품 이름으로 결과를 냅니다. 이것이 LUT 몇 개인지는 UG474의 표를 봐야 합니다. [아래의](#전체-코드) `fit.py`가 이 일을 대신 합니다. 처음의 버퍼는 이렇게 나옵니다.

```text
$ python3 fit.py buffer HOW=2
buffer HOW=2
                   used     XC7S6   XC7A35T
LUT               11390    303.6%     54.8%
of them memory        0      0.0%      0.0%
FF                16392    218.4%     39.4%
BRAM36                0      0.0%      0.0%
DSP                   0      0.0%      0.0%
```

A35T에서는 2 KB 버퍼 하나로 LUT의 절반이 사라지는데도 **빌드가 됩니다.** 큰 칩에서는 이 실수가 오류가 아니라 "왠지 빡빡한 설계"로 나타납니다.

합성은 배선 전의 개수입니다. 100%에 못 미쳐도 배치와 배선에서 실패하거나 느려질 수 있으므로, 최종 판단은 [11-02](/blog/embedded/modern-recipes/part11-02-vivado-usage)의 타이밍 리포트로 합니다.

### Logic Cells는 LUT의 수가 아닙니다

칩을 고를 때 흔한 실수입니다. 제품 표의 맨 앞에 나오는 Logic Cells는 LUT를 옛날 방식으로 환산한 값으로, LUT의 1.6배입니다(UG474). XC7A35T의 표에는 Logic Cells가 33,280으로 적혀 있지만 LUT는 20,800개입니다.

| 디바이스 | LUT | FF | 36 Kb BRAM | DSP |
|---|---:|---:|---:|---:|
| Spartan-7 XC7S6 | 3,752 | 7,504 | 5 | 10 |
| Artix-7 XC7A35T | 20,800 | 41,600 | 50 | 90 |
| Zynq-7000 Z-7020 | 53,200 | 106,400 | 140 | 220 |
| Zynq UltraScale+ ZU3EG | 70,560 | 141,120 | 216 | 360 |

### 감을 잡는 기준: CPU 하나

작은 32비트 RISC-V 코어인 [PicoRV32](https://github.com/YosysHQ/picorv32)(커밋 `ef203c2`, 기본 설정)를 같은 방법으로 세면 LUT 1,084개, FF 574개입니다. XC7S6에서도 LUT의 29%입니다. **2 KB 버퍼를 잘못 쓰면 CPU 열 개만큼을 쓰는 셈입니다.** 이렇게 FPGA의 LUT로 만든 CPU를 soft core라고 합니다. Zynq처럼 Arm 코어가 따로 새겨진 칩도 있고, 이때 CPU 쪽을 PS(processing system), FPGA 쪽을 PL(programmable logic)이라고 부릅니다. 둘을 잇는 방법은 [11-05](/blog/embedded/modern-recipes/part11-05-ps-pl-communication)에 있습니다.

처리량의 상한도 부품 수로 셉니다. Z-7020의 DSP 220개가 100 MHz에서 매 클록 곱하고 더하면 초당 220억 번입니다. 실제로는 데이터를 그만큼 빨리 넣어 줄 수 있는지가 먼저 막힙니다.

### 카운터는 셈이 맞는지 보기 좋습니다

26비트 카운터의 맨 윗비트로 LED를 켜는 회로입니다.

```verilog
module blink(
    input  wire clk,    // 100 MHz
    output wire led
);
    reg [25:0] cnt = 0;
    always @(posedge clk) cnt <= cnt + 1;
    assign led = cnt[25];
endmodule
```

FF 26개와 `CARRY4` 7개가 나옵니다. `CARRY4`는 덧셈의 올림을 네 비트씩 빠르게 넘기는 전용 회로이고, slice마다 하나씩 있습니다. 26비트를 넷씩 덮으니 일곱 개입니다. LED는 2의 26제곱 클록마다 한 번, 약 1.49 Hz로 깜빡입니다. `= 0`은 칩에 회로를 올릴 때 들어가는 처음 값이므로 이런 카운터에는 리셋이 없어도 됩니다.

## 클록이 둘이면 신호를 그냥 넘기지 않습니다

그림의 가운데 줄에서 보듯 클록은 구역마다 전용 배선으로 퍼집니다. 7 series의 클록 구역(clock region) 하나는 높이가 CLB 50개이고, 칩에 따라 1개에서 24개까지 있습니다(UG472). 전용 배선 덕분에 같은 클록을 쓰는 FF들은 거의 동시에 움직입니다.

클록이 서로 다르면 이 약속이 없습니다. 받는 쪽 FF가 값을 읽는 순간에 신호가 바뀌면 출력이 한동안 0도 1도 아닐 수 있습니다. 이것을 [metastability](/blog/embedded/modern-recipes/part1-02-clock-timing#setup-time과-hold-time)라고 합니다. 서로 다른 클록 사이로 신호를 넘기는 일은 CDC(Clock Domain Crossing)라고 부르고, 1비트라면 FF 두 개를 거치게 합니다. 첫째가 흔들려도 둘째가 읽기 전에 안정될 시간을 주는 것입니다.

```verilog
module sync2 (
    input  wire clk_b,
    input  wire async_in,   // 1-bit level from another clock
    output wire sync_out
);
    (* ASYNC_REG = "TRUE" *) reg s1;
    (* ASYNC_REG = "TRUE" *) reg s2;
    always @(posedge clk_b) begin
        s1 <= async_in;
        s2 <= s1;
    end
    assign sync_out = s2;
endmodule
```

`ASYNC_REG`는 이 둘이 동기화용이라고 Vivado에 알려, 최적화로 없어지지 않게 하는 표시입니다(UG901). 이 회로는 확률을 낮출 뿐 없애지는 못합니다. 그리고 두 경우에는 맞지 않습니다.

- **받는 클록보다 짧은 펄스**는 사이에 끼어 사라집니다. 신호를 뒤집어 알리거나(toggle) 받았다는 답을 기다립니다.
- **여러 비트**를 비트마다 이렇게 받으면 일부만 새 값인 순간이 생깁니다. 데이터가 이어지면 쓰는 쪽과 읽는 쪽의 클록이 다른 버퍼인 비동기 FIFO를 씁니다. 가끔 하나씩 보낸다면 값을 고정해 둔 채 '보냈다'와 '받았다' 신호 1비트씩만 위의 회로로 넘기는 handshake를 씁니다.

이 회로를 빠뜨려도 합성과 보통의 시뮬레이션은 통과합니다. 실제로 값이 사라지는 모습은 [11-02](/blog/embedded/modern-recipes/part11-02-vivado-usage#클록과-상관없는-입력은-검사하지-않습니다)에서 배선 지연을 넣어 재현했습니다.

### 바깥에서 오는 리셋은 풀릴 때가 위험합니다

리셋 버튼도 클록과 상관없이 들어옵니다. 거는 것은 언제든 괜찮지만, 푸는 순간이 클록과 겹치면 어떤 FF는 이번 클록에, 어떤 FF는 다음 클록에 풀립니다. 그래서 **걸 때는 바로, 풀 때는 클록에 맞춥니다.**

```verilog
module rst_sync (
    input  wire clk,
    input  wire arst_n,     // asynchronous reset, active low
    output wire rst_n       // asserts at once, releases on clk
);
    (* ASYNC_REG = "TRUE" *) reg r1;
    (* ASYNC_REG = "TRUE" *) reg r2;
    always @(posedge clk or negedge arst_n) begin
        if (!arst_n) begin
            r1 <= 1'b0;
            r2 <= 1'b0;
        end else begin
            r1 <= 1'b1;
            r2 <= r1;
        end
    end
    assign rst_n = r2;
endmodule
```

클록이 5, 15, 25, 35 ns에 오를 때 23 ns에 풀고 63 ns에 다시 걸면 이렇게 됩니다. Icarus Verilog로 돌렸고, 시각만 바꿔 넣는 짧은 시험 코드는 싣지 않았습니다.

```text
0 ns arst_n=0 rst_n=x
5 ns arst_n=0 rst_n=0
23 ns arst_n=1 rst_n=0
35 ns arst_n=1 rst_n=1
63 ns arst_n=0 rst_n=0
```

풀린 것은 두 번째 상승 에지인 35 ns이고, 다시 걸린 것은 63 ns 그대로입니다. 이렇게 만든 `rst_n`을 DSP에 들어갈 누산기에 비동기 리셋으로 연결하면 앞의 표처럼 FF가 밖으로 나옵니다. 그런 곳에는 `always @(posedge clk)` 안에서 `if (!rst_n)`으로 씁니다.

## I/O Bank

바깥 핀은 50개 안팎씩 bank로 묶이고, **한 bank의 핀은 모두 같은 전원 전압(VCCO)을 씁니다.** 그래서 3.3 V 출력과 1.8 V 출력을 한 bank에 둘 수 없습니다. HR bank는 3.3 V까지, HP bank는 1.8 V까지입니다(UG471).

> ⚠️ 보드를 만들기 전에 정해야 합니다. 핀을 어느 bank에 둘지는 배선이 끝나면 코드로 바꿀 수 없고, 맞지 않는 VCCO는 칩을 손상시킬 수 있다고 UG471이 경고합니다.

입력만 하는 핀은 규격에 따라 예외가 있으므로 UG471의 표에서 그 I/O 규격의 VCCO 조건을 확인합니다.

## 도구가 막아 주는 것과 아닌 것

버퍼의 예처럼 합성이 끝났다는 것은 회로로 만들 수 있다는 말일 뿐입니다. 출력이 자기 입력으로 되돌아오는 회로를 일부러 넣어 봤습니다.

```verilog
module loop_demo(output reg [7:0] x);
    always @(*) x = x + 1;
endmodule
```

| 도구 | 반응 |
|---|---|
| Verilator 5.054 `-Wall` | `UNOPTFLAT` 경고, 종료 코드 1 |
| Yosys 0.71 | `found logic loop` 경고 뒤 오류로 중단 |
| Vivado(문서) | `TIMING-23`으로 보고하고 고리를 한 곳 끊어 계속 분석(UG906) |

도구마다 다르므로 멈춰 주기를 기대하지 않습니다. 합성 전에 Verilator로 한 번 거르면 이런 실수를 싸게 잡습니다.

이 뒤의 순서는 부품을 자리에 놓고(배치), 선을 잇고(배선), 모든 신호가 클록 안에 도착하는지 검사하고(타이밍 분석), 칩에 올릴 파일(bitstream)을 만드는 것입니다. 클록과 핀을 잘못 적었을 때 어디까지 걸러지는지는 [11-02](/blog/embedded/modern-recipes/part11-02-vivado-usage)의 주제입니다.

## 자원이 이상할 때 찾는 순서

합성 결과가 예상과 다르면 큰 숫자부터 거꾸로 찾습니다.

| 보이는 것 | 먼저 의심할 것 | 고칠 곳 |
|---|---|---|
| BRAM이 0이고 FF가 수천 개 | 메모리 배열을 리셋에서 지움 | 카운터만 리셋하거나 한 칸씩 지움 |
| BRAM이 0이고 메모리로 쓴 LUT가 수백 개 | 클록 없이 읽음 | 읽은 값을 레지스터에 받고 뒤를 한 클록 늦춤 |
| 메모리로 쓴 LUT가 몇 개 | 정상. 작은 배열은 LUT가 알맞음 | 없음. 32 × 8비트 버퍼는 LUT 8개 |
| DSP가 곱셈 수보다 많음 | 폭이 25 × 18을 넘음 | 계수의 폭을 줄일 수 있는지 봄 |
| DSP 옆에 누산기 폭만큼 FF | 비동기 리셋 | 동기 리셋으로 |
| 지연 회로가 FF로 나옴 | 모든 단에 리셋 | 유효 표시만 리셋 |
| 있어야 할 회로가 0 | 출력을 아무도 쓰지 않아 지워짐 | 출력을 바깥 핀이나 다음 회로까지 이음 |

## 정리

- 처음의 버퍼가 안 들어간 까닭은 크기가 아니라 "리셋하면 전부 0"이라는 한 줄입니다. 그 줄을 빼거나 한 칸씩 지우게 하면 BRAM 반 개입니다.
- 읽기를 레지스터에 받으면 BRAM을 쓰지만 값이 한 클록 늦습니다. 자원만 보고 바꾸면 값이 밀립니다.
- 칩을 고를 때는 Logic Cells가 아니라 LUT를 보고, 메모리로 쓸 수 있는 LUT는 따로 셉니다.
- 클록이 다른 1비트는 FF 두 개, 여러 비트는 비동기 FIFO나 handshake로 넘깁니다. 빠뜨려도 도구는 오류를 내지 않습니다.

다음 편 [11-02](/blog/embedded/modern-recipes/part11-02-vivado-usage)에서는 회로가 칩에 들어간 다음, 빌드가 통과했는데 값이 틀리는 까닭을 찾습니다.

## 전체 코드

새 폴더에 파일을 두고 실행합니다. `yowasp-yosys`는 설치가 간단한 Yosys 배포판이고, 시뮬레이션에는 Icarus Verilog 13.0을 썼습니다. `HOW=2`는 다른 것보다 오래 걸려 여기서는 약 40초였습니다.

```bash
python3 -m venv venv && . venv/bin/activate
pip install yowasp-yosys==0.71.0.0.post1285

for how in 0 1 2 3; do python3 fit.py buffer HOW=$how; done
python3 fit.py mac
python3 fit.py mac ARST=1
python3 fit.py mac A=26 B=18
python3 fit.py delay
python3 fit.py delay CLR=1

iverilog -g2012 -o tb tb.v buffer.v && vvp -n tb
```

`fit.py`는 모르는 부품이 나오면 세지 않고 멈춥니다. 조용히 빼면 실제보다 작게 나오기 때문입니다. 그때는 UG474나 UG953에서 그 부품이 무엇인지 보고 표에 더합니다.

<details>
<summary>fit.py, buffer.v, mac.v, delay.v, tb.v</summary>

```python title="fit.py"
# fit.py - synthesize one module for 7 series and compare it with two parts
# usage: python3 fit.py buffer [HOW=1 ...]      reads buffer.v, needs yowasp-yosys
import json, os, subprocess, sys

top, params = sys.argv[1], [p.split("=") for p in sys.argv[2:]]
if os.path.exists("stat.json"):
    os.remove("stat.json")                          # never read an older result
chparam = "".join(f"chparam -set {k} {v} {top}; " for k, v in params)
subprocess.run(["yowasp-yosys", "-q", "-p", f"read_verilog {top}.v; {chparam}"
                f"synth_xilinx -family xc7 -top {top}; tee -q -o stat.json stat -json"],
               check=True)
cells = json.load(open("stat.json"))["design"]["num_cells_by_type"]

# LUTs used as memory: UG474 table 2-3; only a part of the slices can do this
MEM = {"RAM32M": 4, "RAM64M": 4, "RAM256X1S": 4, "SRL16E": 1, "SRLC32E": 1}
use = dict.fromkeys(["LUT", "of them memory", "FF", "BRAM36", "DSP"], 0)
for name, n in cells.items():
    if name in MEM:
        use["LUT"] += MEM[name] * n
        use["of them memory"] += MEM[name] * n
    elif name.startswith("LUT") or name == "INV":
        use["LUT"] += n
    elif name in ("FDRE", "FDSE", "FDCE", "FDPE"):
        use["FF"] += n
    elif name in ("RAMB36E1", "RAMB18E1"):
        use["BRAM36"] += n if name == "RAMB36E1" else n / 2
    elif name == "DSP48E1":
        use["DSP"] += n
    elif name not in ("BUFG", "IBUF", "OBUF", "CARRY4", "MUXF7", "MUXF8"):
        raise SystemExit(f"do not know how to count {name}")

parts = {"XC7S6": (3752, 1120, 7504, 5, 10), "XC7A35T": (20800, 6400, 41600, 50, 90)}
print(top, *sys.argv[2:])
print(f"{'':15}{'used':>8}" + "".join(f"{p:>10}" for p in parts))
for i, (kind, n) in enumerate(use.items()):
    share = [f"{100 * n / size[i]:.1f}%" for size in parts.values()]
    print(f"{kind:15}{n:>8g}" + "".join(f"{s:>10}" for s in share))
```

```verilog title="buffer.v"
// 2 KB sample buffer, write port and read port on one clock
// HOW: 0 registered read, 1 combinational read, 2 cleared at once, 3 cleared by a sweep
module buffer #(parameter HOW = 0) (
    input  wire        clk, rst, we,
    input  wire [10:0] waddr, raddr,
    input  wire [7:0]  din,
    output wire [7:0]  dout,
    output wire        busy             // HOW 3: writes are ignored while 1
);
    reg [7:0]  mem [0:2047];
    reg [7:0]  q;
    reg [11:0] sweep = 0;               // bit 11 = 1: sweep finished
    integer    i;

    assign busy = (HOW == 3) && !sweep[11];
    wire        w_en   = we || busy;
    wire [10:0] w_addr = busy ? sweep[10:0] : waddr;
    wire [7:0]  w_data = busy ? 8'd0 : din;

    always @(posedge clk) begin
        if (HOW == 2 && rst)
            for (i = 0; i < 2048; i = i + 1) mem[i] <= 8'd0;
        else if (w_en)
            mem[w_addr] <= w_data;
        q <= mem[raddr];
        if (rst)       sweep <= 0;
        else if (busy) sweep <= sweep + 1;
    end
    assign dout = (HOW == 1) ? mem[raddr] : q;
endmodule
```

```verilog title="mac.v"
// Multiply and accumulate. A, B: operand widths. ARST = 1: asynchronous reset
module mac #(parameter A = 16, B = 16, ARST = 0) (
    input  wire                clk, rst,
    input  wire signed [A-1:0] a,
    input  wire signed [B-1:0] b,
    output reg  signed [47:0]  acc
);
    generate if (ARST) begin : g_async
        always @(posedge clk or posedge rst)
            if (rst) acc <= 48'sd0; else acc <= acc + a * b;
    end else begin : g_sync
        always @(posedge clk)
            if (rst) acc <= 48'sd0; else acc <= acc + a * b;
    end endgenerate
endmodule
```

```verilog title="delay.v"
// Delay one bit by 32 clocks. CLR = 1: reset clears every stage
module delay #(parameter CLR = 0) (input wire clk, rst, d, output wire q);
    reg [31:0] s;
    always @(posedge clk)
        if (CLR && rst) s <= 32'd0; else s <= {s[30:0], d};
    assign q = s[31];
endmodule
```

```verilog title="tb.v"
// Read the same address from the registered (HOW 0) and combinational (HOW 1) buffer,
// then reset the swept one (HOW 3) and read an old sample back.
`timescale 1ns/1ns
module tb;
    reg clk = 0, rst = 0, we = 0;
    reg [10:0] waddr = 0, raddr = 0;
    reg [7:0]  din = 0;
    wire [7:0] d0, d1, d3;
    wire b0, b1, b3;
    integer n;
    always #5 clk = ~clk;
    buffer #(.HOW(0)) u0(clk, rst, we, waddr, raddr, din, d0, b0);
    buffer #(.HOW(1)) u1(clk, rst, we, waddr, raddr, din, d1, b1);
    buffer #(.HOW(3)) u3(clk, rst, we, waddr, raddr, din, d3, b3);
    initial begin
        @(negedge clk); while (b3) @(negedge clk);          // power-up sweep
        we = 1; waddr = 5; din = 8'h11; @(negedge clk);
        waddr = 6; din = 8'h22; @(negedge clk);
        we = 0; raddr = 5; @(negedge clk);
        $display("read      HOW 0  HOW 1");
        $display("addr %0d    %h     %h", raddr, d0, d1);
        raddr = 6; #1;
        $display("addr %0d    %h     %h     address just changed", raddr, d0, d1);
        @(negedge clk);
        $display("addr %0d    %h     %h     one clock later", raddr, d0, d1);
        rst = 1; @(negedge clk); rst = 0; n = 0;
        while (b3) begin @(negedge clk); n = n + 1; end
        @(negedge clk);
        $display("after reset, addr 6: HOW 0 %h, HOW 3 %h (%0d clocks)", d0, d3, n);
        $finish(0);
    end
endmodule
```

</details>

## 참고 자료

- AMD [UG474 v1.8](https://docs.amd.com/v/u/en-US/ug474_7Series_CLB): slice의 구성, SLICEM의 수, LUT 메모리의 크기, 시프트 레지스터의 제한
- AMD [UG473 v1.14](https://docs.amd.com/v/u/en-US/ug473_7Series_Memory_Resources): BRAM의 포트와 리셋
- AMD [UG479 v1.10](https://docs.amd.com/v/u/en-US/ug479_7Series_DSP48E1): DSP48E1의 폭과 동기 리셋
- AMD [UG472 v1.14](https://docs.amd.com/v/u/en-US/ug472_7Series_Clocking): 클록 구역
- AMD UG471 v1.10(I/O bank), UG901과 UG906 v2026.1(`ASYNC_REG`, `TIMING-23`)
- 디바이스 표: AMD DS180 v2.6.1, DS190 v1.11.1, DS891 v1.11.1

## 관련 항목

- [11-02: Vivado 사용법](/blog/embedded/modern-recipes/part11-02-vivado-usage) — 통과한 빌드를 어디까지 믿을지
- [11-04: AXI 인터페이스](/blog/embedded/modern-recipes/part11-04-axi) — 만든 회로를 CPU나 다른 회로에 잇는 약속
- [11-10: HLS](/blog/embedded/modern-recipes/part11-10-hls) — C++로 쓴 곱셈이 DSP 몇 개가 되는지
- [11-14: Quartus 프로젝트 준비](/blog/embedded/modern-recipes/part11-14-intel-quartus) — 실행 중의 리셋을 testbench로 시험하기
