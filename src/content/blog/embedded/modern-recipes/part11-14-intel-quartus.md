---
title: "Quartus 프로젝트 준비 — 리셋 시험과 QSF·SDC 연결"
slug: "embedded/modern-recipes/part11-14-intel-quartus"
date: 2026-04-20T09:13:00
description: "동기 리셋 분주기를 자동 검사하고 Quartus 프로젝트의 대상 장치·RTL·SDC를 Tcl로 연결하며, 로컬 검사와 Quartus 컴파일·타이밍 확인의 역할을 구별합니다."
series: "Modern Embedded Recipes"
seriesOrder: 136
tags: [recipes, fpga, quartus, intel, altera]
topics: ["embedded"]
---

## RTL을 프로젝트 설정과 함께 넘깁니다

Quartus Prime에 RTL(Register Transfer Level) 파일 하나를 추가해도 대상 장치나 클록 제약이 빠지면 원하는 하드웨어를 검증하기 어렵습니다. 먼저 **동작을 확인한 소스와 그 소스를 해석할 프로젝트 설정을 한 묶음으로 준비**합니다. 이 글에서는 실행 중 리셋할 수 있는 분주기를 시험하고, 대상 장치·소스·클록 파일을 Quartus 프로젝트에 연결합니다.

Quartus 프로젝트는 [QPF(Quartus Prime Project File)](https://docs.altera.com/r/docs/683475/19.4/intel-quartus-prime-standard-edition-user-guide-getting-started/intel-quartus-prime-project-contents)로 프로젝트와 리비전 정보를, QSF(Quartus Prime Settings File)로 리비전의 설정을 관리합니다. 리비전은 한 프로젝트 안에서 구분하는 설정 단위입니다. [QSF 공식 정의](https://resources.altera.com/quartushelp/17.0/reference/glossary/def_qsf.htm)는 설정 파일이 Tcl(Tool Command Language) 문법을 사용하고, `set_global_assignment` 등으로 설정을 기록한다고 설명합니다. 아래 프로젝트 스크립트는 이 명령을 사용합니다.

| 준비물 | 정할 내용 | 이 예제의 파일 |
|---|---|---|
| 합성할 최상위 모듈 | 포트와 모듈 이름 | `top.sv`의 `top` |
| 동작 시험 | 리셋·경계·반복 동작 | `top_tb.sv` |
| 타이밍 요구 | 입력 클록의 주기와 포트 | `top.sdc` |
| 프로젝트 설정 | 장치·최상위 모듈·소스·제약 파일 | `project.tcl`이 QSF에 기록 |

아래 그림은 Quartus가 프로젝트 스크립트를 실행할 때의 입력 관계입니다. `top.sv`와 `top.sdc`는 리비전 설정에 등록하지만, 시험용 `top_tb.sv`는 합성 소스에 넣지 않습니다.

![합성 RTL과 클록 제약 파일 및 대상 장치 설정이 Quartus 프로젝트 스크립트를 통해 QSF에 등록되고, 테스트벤치는 시뮬레이터에만 전달되는 관계](/images/blog/modern-recipes/diagrams/part11-14-project-inputs.svg)

로컬에서 실행한 것은 Icarus 시뮬레이션·Verilator lint와 Tcl 연결 검사입니다. Quartus의 합성·배치배선·타이밍 분석은 별도 단계입니다. 이 구분을 유지하면 시뮬레이터의 PASS를 하드웨어 구현 완료로 읽는 일을 피할 수 있습니다.

## 실행 중에도 초기 상태로 돌아오는 분주기

다음 SystemVerilog 모듈은 `DIVISOR`번의 입력 상승 에지마다 2비트 `led` 값을 1씩 올립니다. 기본값 100과 50 MHz 입력에서는 갱신 간격이 2 µs입니다. `led`는 데이터를 담는 출력이며, 이 신호로 다른 플립플롭의 클록을 만들지는 않습니다.

`DIVISOR`는 1 이상의 정수라는 계약을 둡니다. 1일 때 카운터 폭을 최소 1비트로 잡고, 그 외에는 `$clog2`로 필요한 비트 수를 계산합니다. 100처럼 2의 거듭제곱이 아닌 값도 지정한 횟수에서 0으로 돌려야 하므로, 레지스터의 자연 오버플로 대신 마지막 값을 비교합니다.

```verilog title="top.sv"
`timescale 1ns/1ps
`default_nettype none
module top #(
    parameter integer DIVISOR = 100,
    localparam integer COUNT_BITS = (DIVISOR <= 1) ? 1 : $clog2(DIVISOR)
) (
    input  wire       clk_50,
    input  wire       rst,
    output logic [1:0] led
);
    logic [COUNT_BITS-1:0] div;
    always @(posedge clk_50) begin
        if (rst) begin
            div <= '0;
            led <= '0;
        end else if (div == COUNT_BITS'(DIVISOR - 1)) begin
            div <= '0;
            led <= led + 2'b01;
        end else begin
            div <= div + 1'b1;
        end
    end
endmodule
`default_nettype wire
```

이 리셋은 **상승 에지에서만 적용되는 동기 리셋**입니다. `rst`를 1로 두고 상승 에지를 한 번 받아야 상태가 0이 됩니다. 외부 버튼을 연결할 때는 클록과 무관하게 바뀌는 입력을 동기화하고 바운스를 처리해야 합니다. 여기서는 시험 코드가 하강 에지에서 `rst`를 바꿔 다음 상승 에지까지 안정시키는 계약을 사용합니다.

[11-01 FPGA 기초](/blog/embedded/modern-recipes/part11-01-fpga-basics)의 선언 초기값 예제는 구성 후의 시작 상태를 다룹니다. 이 예제는 **이미 동작한 회로를 실행 중 다시 시작하는 요구**를 다루므로, 선언 초기값 대신 명시적인 리셋 동작을 시험합니다.

### 출력 로그 대신 기대값을 비교합니다

다음 시험은 입력 상승 에지를 세어 예상 `led` 값과 실제 출력을 비교합니다. 리셋 직후, 분주 경계 직전·직후, `11 → 00` 순환, 동작 중 재리셋을 확인합니다. `#1`은 논블로킹 할당(`<=`)으로 예약된 출력 갱신 뒤에 비교하기 위한 시뮬레이션 지연입니다.

```verilog title="top_tb.sv"
`timescale 1ns/1ps
`default_nettype none
module top_tb;
    parameter integer DIVISOR = 100;
    reg clk_50 = 0;
    reg rst = 1;
    wire [1:0] led;
    integer cycles = 0;
    integer i;
    reg [1:0] held;
    always #10 clk_50 = ~clk_50;
    top #(.DIVISOR(DIVISOR)) dut (.clk_50(clk_50), .rst(rst), .led(led));

    task step(input bit reset_value);
        @(negedge clk_50); rst = reset_value;
        @(posedge clk_50); #1;
        if (reset_value) cycles = 0;
        else cycles = cycles + 1;
        if (led !== 2'((cycles / DIVISOR) % 4))
            $fatal(1, "DIVISOR=%0d cycles=%0d led=%b", DIVISOR, cycles, led);
    endtask

    initial begin
        step(1);
        for (i = 0; i < 2 * DIVISOR + 1; i = i + 1) step(0);
        held = led;
        @(negedge clk_50); rst = 1; #1;
        if (led !== held) $fatal(1, "reset changed output before rising edge");
        @(posedge clk_50); #1;
        if (led !== 0) $fatal(1, "reset did not clear output");
        cycles = 0;
        for (i = 0; i < 5 * DIVISOR + 2; i = i + 1) step(0);
        $display("PASS DIVISOR=%0d reset/boundary/wrap", DIVISOR);
        $finish;
    end
endmodule
`default_nettype wire
```

2비트 비교에는 폭을 2로 맞추는 캐스트를 사용합니다. 시험 코드는 내부 `div` 값을 들여다보지 않고, 입력 에지 수와 관찰할 출력만으로 동작을 확인합니다.

## Quartus 설정도 같은 폴더에 둡니다

SDC(Synopsys Design Constraints)는 타이밍 요구를 전달하는 형식입니다. 다음 `top.sdc`에서는 `clk_50` 입력을 20 ns 주기로 지정합니다. 시뮬레이션의 `always #10`은 같은 주기의 시험 자극이고, 실제 칩의 타이밍 요구는 SDC로 별도 전달합니다.

```tcl title="top.sdc"
create_clock -name clk_50 -period 20.000 [get_ports {clk_50}]
```

[Quartus 17.0의 `create_clock` 도움말](https://resources.altera.com/quartushelp/17.0/tafs/tafs/tcl_pkg_sdc_ver_1.5_cmd_create_clock.htm)이 인자와 기본 파형을 설명합니다. `led`는 같은 입력 클록으로 갱신하는 데이터이므로, 분주값 100을 이유로 2 µs짜리 새 클록 제약을 추가하지 않습니다.

다음 `project.tcl`은 새 `counter_lab` 프로젝트를 만들고 대상 제품군과 장치를 환경 변수로 받습니다. 설치한 Quartus의 장치 선택 화면에 나오는 정확한 이름을 사용합니다. 특정 보드의 부품 번호나 핀 배치를 복사하지 않도록 스크립트 안에는 고정하지 않습니다.

```tcl title="project.tcl"
cd [file dirname [info script]]
foreach key {QUARTUS_FAMILY QUARTUS_DEVICE} {
    if {![info exists ::env($key)] || [string trim $::env($key)] eq ""} {
        error "set $key from the installed Quartus device selector"
    }
}
foreach source {top.sv top.sdc} {
    if {![file exists $source]} { error "missing source: $source" }
}
if {[file exists counter_lab.qpf]} { error "counter_lab project already exists" }
package require ::quartus::project
project_new counter_lab
set_global_assignment -name FAMILY $::env(QUARTUS_FAMILY)
set_global_assignment -name DEVICE $::env(QUARTUS_DEVICE)
set_global_assignment -name TOP_LEVEL_ENTITY top
set_global_assignment -name SYSTEMVERILOG_FILE top.sv
set_global_assignment -name SDC_FILE top.sdc
export_assignments
project_close
```

`SYSTEMVERILOG_FILE`과 `SDC_FILE`은 [Pro 25.1.1의 QSF 예제](https://docs.altera.com/r/docs/683143/25.1.1/quartus-prime-pro-edition-user-guide/generating-quartus-prime-settings-files)에서도 소스와 타이밍 파일을 등록하는 항목입니다. 설정 변경은 [`export_assignments`](https://resources.altera.com/quartushelp/17.1/tafs/tafs/tcl_pkg_project_ver_1.0_cmd_export_assignments.htm)로 QSF에 저장한 뒤 프로젝트를 닫습니다. `project_new`에서 리비전을 생략하면 이름은 프로젝트 이름과 같습니다. 따라서 이 예제는 `counter_lab.qpf`와 `counter_lab.qsf`를 다룹니다. [Quartus 17.1의 `project_new` 도움말](https://resources.altera.com/quartushelp/17.1/tafs/tafs/tcl_pkg_project_ver_1.0_cmd_project_new.htm)은 이 기본값과 기존 프로젝트의 처리 방식을 설명합니다. 여기서는 기존 프로젝트가 있으면 덮어쓰지 않고 오류로 끝냅니다.

## 로컬에서 확인하는 범위

저장소 루트에서 다음을 실행하면 스크립트가 본문의 네 파일을 추출합니다. Icarus Verilog 13.0과 Verilator 5.054, Tcl 8.5로 실행하는 예제입니다.

```bash
QUARTUS_WORK=/tmp/modern-quartus \
node scripts/verify-modern-recipes-quartus.mjs
```

로컬 Tcl 검사에서는 Quartus 프로젝트 API(Application Programming Interface)를 테스트 대역으로 바꿔 인자와 파일 참조를 기록합니다. 이는 Tcl 분기와 연결 계약을 확인하는 시험이며, Quartus가 장치나 제약을 받아들였다는 증거는 아닙니다. SDC도 `clk_50`의 존재와 20 ns 지정을 확인하는 제한된 검사입니다.

| 시험 | 기대 결과 |
|---|---|
| 분주값 1·3·100·257 | 리셋·분주 경계·LED 순환 비교 모두 성공 |
| RTL lint | 대상 모듈에서 경고 없음 |
| 종료값을 1 바꾼 변형 | 자동 비교가 불일치를 찾아 실패 |
| 정상 프로젝트 설정 | `top.sv`·`top.sdc` 등록 확인 |
| 장치 미지정·SDC 누락·기존 프로젝트 | 생성 전에 실패 |
| SDC 포트 이름 오타·클록 정의 누락 | 제한된 제약 검사에서 실패 |

다음은 출력의 핵심 줄입니다. 첫 네 줄은 각각 별도로 실행한 시뮬레이션이고, 종료값을 바꾼 변형은 99번째 입력에서 예상보다 일찍 출력이 바뀌어 실패합니다.

```text
PASS DIVISOR=1 reset/boundary/wrap
PASS DIVISOR=3 reset/boundary/wrap
PASS DIVISOR=100 reset/boundary/wrap
PASS DIVISOR=257 reset/boundary/wrap
FATAL: top_tb.sv:20: DIVISOR=100 cycles=99 led=01
PASS ok Tcl=8.5.9 assignments=5 clock=20.000
REJECT missing_sdc: missing source: top.sdc
REJECT bad_port: unknown clock port: wrong_clk
```

정상 출력만 찍던 시험과 달리, 이 시험은 분주 경계가 한 번 틀려도 오류 종료를 냅니다. 실행 중 재리셋까지 확인하므로 구성 직후의 값만 맞는 회로와도 구별할 수 있습니다. Tcl의 다섯 설정 기록은 대상 제품군·장치·최상위 모듈·RTL·SDC를 가리킵니다.

## Quartus 환경에서 이어 실행하기

같은 폴더를 Quartus를 사용할 수 있는 환경으로 옮기고, 대상 제품군과 장치의 정확한 이름을 환경 변수에 설정한 뒤 실행합니다. 다음은 공식 문서에 근거한 실행 절차이며 로컬 실행 결과에는 포함하지 않습니다.

```bash
quartus_sh -t project.tcl
quartus_sh --flow compile counter_lab
```

[Quartus Prime Pro 25.3 Scripting 가이드 2.4절](https://docs.altera.com/r/docs/683432/25.3/quartus-prime-pro-edition-user-guide-scripting/compilation-with-quartus_sh-flow)은 `--flow compile`로 합성·Fitter·타이밍 분석·프로그래밍 파일 생성을 실행하는 흐름을 보여 줍니다. Fitter는 논리를 대상 칩에 배치하고 배선하는 단계입니다. 사용할 에디션과 버전의 장치 지원 및 도움말을 확인해 적용합니다.

| 확인할 자료 | 판단할 내용 |
|---|---|
| 장치와 제품군 | 보드의 부품과 설치된 장치 지원이 일치하는가? |
| QSF 소스 설정 | `top_tb.sv`는 합성 대상에서 빼고 `top.sv`와 `top.sdc`를 등록했는가? |
| Timing Analyzer의 클록·미제약 경로 | `clk_50`이 인식되고 필요한 경로에 요구가 지정됐는가? |
| setup·hold 결과 | 지정 조건에서 타이밍 위반이 남아 있는가? |
| 보드 핀·입출력 규격 | 회로도와 전압 조건에 맞는 배치를 지정했는가? |

이 SDC는 입력 클록만 정의합니다. `rst`와 `led`의 외부 연결에 필요한 입출력 지연·예외, 핀 번호와 입출력 규격은 보드 사양에 맞춰 추가합니다. 미제약 경로가 남아 있다면 일부 슬랙(slack)이 0 이상이라는 사실만으로 타이밍 완료를 판단할 수 없습니다. 슬랙은 지정된 요구 시각에 대한 여유입니다. 합성·배치배선과 보드 조건까지 맞춰야 장치에 쓸 준비가 됩니다.

## 다음 글과 관련 항목

다음은 [Edge Inference 분석](/blog/embedded/modern-recipes/part12-01-edge-inference)입니다. FPGA 구현에서, 입력을 어느 위치에서 추론 처리할지 정하는 설계 판단으로 넘어갑니다.

- [11-01 FPGA 기초](/blog/embedded/modern-recipes/part11-01-fpga-basics) — 동기화 회로와 구성 시 초기 상태를 이어 읽습니다.
- [11-02 Vivado 사용법](/blog/embedded/modern-recipes/part11-02-vivado-usage) — 다른 도구의 제약·합성·배치배선·타이밍 확인 흐름과 비교합니다.
- [11-13 OpenCL on FPGA](/blog/embedded/modern-recipes/part11-13-opencl-fpga) — 소프트웨어 방식의 기술과 RTL에서 준비하는 항목의 차이를 봅니다.
