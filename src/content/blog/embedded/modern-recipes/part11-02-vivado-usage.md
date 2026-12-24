---
title: "Vivado 사용법 — Project·Constraint·Synth·Impl·Bitstream"
slug: "embedded/modern-recipes/part11-02-vivado-usage"
date: 2026-04-20T09:01:00
description: "빌드는 끝났고 타이밍도 통과인데 보드의 값이 틀릴 때 봅니다. 클록 제약, 비동기 입력, 핀처럼 타이밍 리포트가 검사하지 않은 것을 찾고, Vivado 빌드 스크립트가 그 자리에서 멈추게 합니다."
series: "Modern Embedded Recipes"
seriesOrder: 124
tags: [recipes, fpga, vivado, xilinx]
topics: ["embedded"]
---

## 한 줄 요약

> **타이밍 리포트의 통과는 "제약을 적어 준 경로가 맞았다"는 뜻입니다.** 적지 않은 클록, 클록과 상관없이 들어오는 입력, 틀린 핀은 통과에 들어 있지 않습니다. 그래서 숫자를 보기 전에 무엇을 검사했는지부터 봅니다.

## 빌드는 통과했는데 값이 틀립니다

센서가 내는 펄스를 세어 1초에 몇 번인지 구하는 회로를 만들었습니다. 펄스와 펄스 사이를 100 MHz 클록으로 세고, 1억을 그 수로 나눕니다. 시뮬레이션은 모두 맞았고, 빌드 도구는 오류 없이 bitstream을 냈습니다. 그런데 실제 회로의 지연을 넣어 보면 값이 틀립니다. 펄스가 일정하면 맞고, 간격이 바뀌면 틀립니다.

이 글은 이 회로를 세 번 고치면서, 단계마다 **빌드 도구가 무엇을 말했고 무엇을 말하지 않았는지**를 봅니다. Vivado를 돌리는 순서부터 필요하다면 [빌드 스크립트](#빌드-스크립트가-대신-멈추게-합니다)와 [보드에 올리기](#보드에-올리고-안을-들여다보기)를 먼저 봐도 됩니다.

| 단계 | 빌드 도구의 판정 | 펄스 2,000개 가운데 틀린 값 |
|---|---|---:|
| 핀만 적고 클록 주기는 적지 않음 | 통과 | 1,997 |
| 클록 주기를 적음 | **실패** | 1,997 |
| 나눗셈을 여러 클록에 나눔 | 통과 | 350 |
| 입력에 동기화 회로를 넣음 | 통과 | 0 |

통과가 세 번 나왔지만 맞는 회로는 마지막 하나입니다. 그래서 통과라는 말만으로는 부족합니다.

### 무엇으로 돌렸나

대상 보드는 Digilent Arty A7-35입니다. **Vivado는 x86-64용 Windows와 Linux만 지원해서([UG973](https://docs.amd.com/r/en-US/ug973-vivado-release-notes-install-license/Supported-Operating-Systems)) 이 글을 쓴 Mac에서는 돌리지 못했습니다.** 대신 같은 칩 계열을 지원하는 공개 도구로 돌렸습니다. 합성은 Yosys 0.72, 배치와 배선은 openXC7 2026-12-23의 `nextpnr-xilinx`입니다.

- 이 글의 출력과 MHz 값은 모두 공개 도구의 것입니다. Vivado의 숫자는 다를 수 있습니다.
- 보드의 부품은 `xc7a35ticsg324-1L`인데, 공개 도구에는 이 이름이 없어 `xc7a35tcsg324-1`로 돌렸습니다.
- 틀린 값의 개수는 배선 지연을 넣은 시뮬레이션에서 셌습니다. 보드에 올려 보지는 않았습니다.
- Vivado가 하는 일은 AMD 문서 2026.2판으로 확인한 것만 적습니다.

[11-01](/blog/embedded/modern-recipes/part11-01-fpga-basics)의 합성(synthesis), 배치·배선(place & route), 플립플롭(FF)을 알면 읽을 수 있습니다.

## 클록을 적지 않으면 검사할 기준이 없습니다

FPGA 도구는 Verilog만 보고는 보드를 알 수 없습니다. 어느 핀에 무엇이 붙었는지, 클록이 몇 MHz인지는 제약 파일이 알려 줍니다. Vivado의 형식은 **XDC**(Xilinx Design Constraints)입니다. 이 회로에 필요한 내용은 다음과 같습니다. LED 두 개는 결과 `hz`가 1,000과 5,000 이상일 때 각각 켜집니다.

```tcl title="arty.xdc"
set_property -dict { PACKAGE_PIN E3  IOSTANDARD LVCMOS33 } [get_ports CLK100MHZ]
set_property -dict { PACKAGE_PIN G13 IOSTANDARD LVCMOS33 } [get_ports pulse]
set_property -dict { PACKAGE_PIN H5  IOSTANDARD LVCMOS33 } [get_ports {led[0]}]
set_property -dict { PACKAGE_PIN J5  IOSTANDARD LVCMOS33 } [get_ports {led[1]}]
create_clock -name sys_clk -period 10.000 [get_ports CLK100MHZ]
set_false_path -from [get_ports pulse]
```

핀 번호는 Digilent의 [Arty-A7-35-Master.xdc](https://github.com/Digilent/digilent-xdc/blob/c8644a9/Arty-A7-35-Master.xdc)에서 옮겼습니다. 이 파일은 모든 줄이 주석입니다. 쓸 핀의 주석을 풀고, `get_ports` 뒤의 이름을 최상위 모듈의 포트 이름과 똑같이 맞춥니다. 여기서는 `ja[0]`을 `pulse`로 바꿨습니다. `E3`은 100 MHz 클록, `G13`은 Pmod 커넥터 JA의 1번 핀, `H5`와 `J5`는 LED입니다. 마지막 두 줄이 이 글의 주제입니다.

처음에는 마지막 두 줄 없이 핀만 적었습니다. 출력은 이렇습니다.

```text
Warning: Clock net 'clk' has no timing constraint and will be timed at the default 12.00 MHz.
Info: Max frequency for clock 'clk': 12.21 MHz (PASS at 12.00 MHz)
```

이 도구는 모르는 클록을 12 MHz로 가정했고, 그 기준으로 통과입니다. 보드는 100 MHz로 돕니다. **PASS 옆의 숫자가 보드의 클록인지 보지 않으면 이 통과를 믿게 됩니다.** 클록을 적으면 같은 회로, 같은 배선이 실패합니다.

```text
ERROR: Max frequency for clock 'clk': 12.21 MHz (FAIL at 100.00 MHz)
```

주기를 틀리게 적는 것은 더 찾기 어렵습니다. 10 ns를 100 ns로 적자 경고도 없이 `PASS at 10.00 MHz`가 나왔습니다. 도구는 적어 준 주기가 보드와 맞는지 알 수 없습니다.

### Vivado에서는 어디에 나오나

Vivado는 가정한 주파수로 검사하는 대신 **검사에서 뺍니다.** `check_timing`의 설명은 클록이 없는 레지스터를 `no_clock`으로 보고하며, 이때 그 레지스터의 데이터 핀은 setup(값이 다음 클록 전에 도착하는가)과 hold(값이 너무 일찍 바뀌지 않는가)를 검사하지 않는다고 적습니다([UG835](https://docs.amd.com/r/en-US/ug835-vivado-tcl-commands/check_timing)). 그래서 클록이 빠진 부분이 아무리 느려도 나머지가 맞으면 나쁜 숫자가 보이지 않습니다.

- **빠진 클록:** `check_timing`의 `no_clock`이나 `report_methodology`의 `TIMING-17`에 레지스터가 나오는지 봅니다.
- **틀린 주기:** `report_clocks`에 나온 주기를 회로도의 발진기와 사람이 비교합니다.

칩 안에서 새 주파수를 만드는 회로인 MMCM(Mixed-Mode Clock Manager)이나 PLL(Phase-Locked Loop)의 출력 클록은 입력 클록만 적으면 Vivado가 만듭니다(UG903 "Automatically Derived Clocks"). 논리로 나눈 클록은 그 목록에 없으므로 `create_generated_clock`으로 적습니다.

## 왜 실패했고 어떻게 고치나

이제 도구가 진짜 문제를 보여 줍니다. 가장 느린 경로는 `period`에서 나눗셈을 지나 `hz`로 가는 길입니다. 논리에 27.74 ns, 배선에 54.14 ns, 합쳐서 약 81.9 ns가 걸립니다. 주어진 시간은 한 클록, 10 ns입니다.

```verilog
wire [26:0] result = 27'd100_000_000 / period;     // one line, 81.9 ns of logic
always @(posedge clk) if (start) hz <= result;     // sampled 10 ns after period changes
```

Verilog에서는 한 줄이지만 회로로는 뺄셈기 수십 개가 줄줄이 이어진 것입니다. `period`가 바뀌고 10 ns 뒤에 읽으면 계산이 끝나지 않은 값이 `hz`에 들어갑니다. 간격이 일정할 때만 맞은 이유도 여기에 있습니다. `period`가 바뀌지 않으면 지난번 계산이 이미 끝나 있기 때문입니다. 지연을 넣고 간격을 고정하자 틀린 값은 첫 번째 하나뿐이었습니다.

**경로가 느릴 때 볼 순서는 이렇습니다.**

1. **그 일을 정말 한 클록에 끝내야 하는지 봅니다.** 펄스는 수십 µs마다 오므로 나눗셈은 천천히 해도 됩니다. 한 클록에 몫을 한 비트씩 구하게 바꾸자 27클록이 걸리고, 가장 느린 경로는 240 MHz까지 됩니다. CARRY4(덧셈용 회로)도 241개에서 18개로 줄었습니다.
2. **매 클록 새 결과가 필요하다면** 중간에 레지스터를 넣어 파이프라인으로 나눕니다.
3. **배선이 대부분이라면** 한 신호가 너무 많은 곳으로 가는지, 배치가 흩어졌는지 봅니다. 7 series에서는 Vivado가 LUT 지연을 배선 쪽에 더하므로(UG906) 배선 비율이 원래 높게 나옵니다.

도구의 strategy를 바꾸는 것은 그다음입니다. 8배 느린 경로는 배치를 잘한다고 해결되지 않습니다.

### Vivado 리포트의 네 숫자

`report_timing_summary`에서는 다음 네 값을 봅니다(UG906 "Design Timing Summary Section"). slack은 남은 시간입니다. 음수면 그만큼 늦었습니다.

| 값 | 뜻 | 통과 |
|---|---|---|
| WNS(Worst Negative Slack) | 다음 클록까지 도착해야 하는 검사(setup)에서 가장 나쁜 경로의 slack | 0 이상 |
| TNS(Total Negative Slack) | setup을 어긴 끝점들의 slack을 더한 값 | 0 |
| WHS(Worst Hold Slack) | 너무 일찍 바뀌면 안 되는 검사(hold)에서 가장 나쁜 경로의 slack | 0 이상 |
| THS(Total Hold Slack) | hold를 어긴 끝점들의 slack을 더한 값 | 0 |

바로 옆에 **검사한 끝점의 수**(Total Number of Endpoints)도 있습니다. 레지스터가 수백 개인 설계에서 이 수가 몇 개뿐이라면 WNS가 양수여도 의미가 없습니다.

같은 표의 Pulse Width 칸은 클록 펄스의 폭과 주기가 부품의 한계 안에 있는지 봅니다. `build.tcl`은 이 값을 검사하지 않으므로 `timing.rpt`에서 확인합니다.

WNS가 음수라면 같은 리포트의 Timing Details에서 가장 나쁜 경로를 엽니다. 시작 레지스터와 끝 레지스터가 어느 코드인지 알려 주고, `Data Path Delay`는 논리와 배선에 걸린 시간을, `Logic Levels`는 그 사이에 이어진 소자의 수를 보여 줍니다. `Logic Levels`가 크면 위의 1번과 2번을, 배선 비율이 크면 3번을 봅니다.

## 클록과 상관없는 입력은 검사하지 않습니다

나눗셈을 고친 회로는 클록도 적었고 100 MHz를 여유 있게 통과합니다. 그런데도 2,000개 가운데 350개가 틀렸습니다. 이번에는 도구가 경로를 느리다고 하지도, 빠졌다고 경고하지도 않았습니다.

원인은 `pulse`입니다. 센서는 FPGA의 클록을 모르므로 신호가 아무 때나 바뀝니다. 이 회로는 펄스가 왔는지를 `pulse & ~last`로 알아내는데, 이 신호는 여러 플립플롭으로 갑니다. 도착하는 시각은 저마다 다릅니다. 배치·배선 결과에서 읽은 값입니다.

| 입력 버퍼에서 | 도착 시간 |
|---|---:|
| `last` | 3.55 ns |
| `period` 18비트 | 4.34~4.53 ns |
| `ticks` 18비트 | 4.65~5.09 ns |

![클록 상승 에지 A 직전에 pulse가 last에 도착하지만 ticks에는 에지 A 뒤에 도착한다. 에지 A에서 last가 1이 되면 ticks로 가는 신호는 에지 B 전에 다시 0이 되어 ticks는 펄스를 보지 못한다](/images/blog/modern-recipes/diagrams/part11-02-missed-pulse.svg)

그림처럼 `pulse`가 `last`에는 도착하고 `ticks`에는 아직 도착하지 않은 사이에 클록의 상승 에지가 올 수 있습니다. 그러면 `last`는 "펄스를 봤다"고 기억하고, `ticks`는 보지 못합니다. 다음 에지에서는 `last`가 이미 1이라 펄스가 온 것으로 치지 않습니다. 펄스 하나가 사라지고, 다음 간격은 두 배로 길게 나옵니다.

이 차이는 1 ns 남짓이지만 클록이 10 ns이므로 열 번에 한 번꼴로 걸립니다. 한 번 걸리면 대개 그 값과 다음 값이 함께 틀려서 350개가 됐습니다. 도구가 말하지 않은 까닭은 로그에 있었습니다.

```text
Info: set_false_path to or from a port: the timing analysis times no path that starts or ends at a top-level port, nothing to exclude (on line 6)
```

이 도구는 바깥 핀에서 시작하는 경로를 아예 재지 않습니다. 6번째 줄(`set_false_path`)을 지우고 돌려도 판정과 MHz는 같았습니다.

### 플립플롭 하나가 먼저 받게 합니다

고치는 방법은 **바깥 신호를 플립플롭 하나만 받게 하는 것**입니다. 그 출력은 클록에 맞춰 바뀌므로, 뒤에서 여러 곳으로 나뉘어도 한 클록 안에 모두 도착하는지를 도구가 검사할 수 있습니다.

```verilog
(* ASYNC_REG = "TRUE" *) reg s1 = 0, s2 = 0;
always @(posedge clk) begin s1 <= pulse; s2 <= s1; end
```

이것이 [11-01](/blog/embedded/modern-recipes/part11-01-fpga-basics)의 2-FF synchronizer입니다. 같은 지연을 넣고 다시 돌리면 틀린 값이 0개가 됩니다. 두 번째 플립플롭은 `s1`이 바뀌는 순간에 걸려 값이 잠시 정해지지 않는 경우(metastability)에 안정될 시간을 줍니다. 이 시뮬레이션은 그 현상을 흉내 내지 않으므로, 두 단이 왜 필요한지는 여기서 증명하지 않았습니다.

이 방법은 **펄스가 클록 한 주기보다 충분히 길 때** 맞습니다. 여기서는 펄스가 1 µs이고 클록이 10 ns입니다. 펄스를 8 ns로 줄이면 상승 에지 사이에 끼어 사라지는 펄스가 생겨, 동기화 회로가 있어도 751개가 틀립니다. 이렇게 짧은 펄스는 받기 전에 길게 늘여야 합니다.

여러 비트로 된 값은 비트마다 이렇게 받으면 안 됩니다. 비트들이 서로 다른 클록에 넘어와 섞이기 때문입니다. 이때는 handshake나 async FIFO를 씁니다.

### Vivado의 CDC 리포트에도 안 나올 수 있습니다

신호가 서로 다른 클록 사이를 건너는 것을 CDC(Clock Domain Crossing)라고 합니다. 여기서 동기화가 빠진 곳을 찾는 명령은 `report_cdc`입니다. 하지만 이 명령에는 조건이 있습니다. **양쪽의 클록이 모두 정의된 경로만 보고하고, 입출력 포트는 input delay나 output delay를 적었을 때만 봅니다**([UG835](https://docs.amd.com/r/en-US/ug835-vivado-tcl-commands/report_cdc)). 그래서 `pulse`처럼 input delay가 없는 입력은 CDC 리포트가 깨끗해도 검사된 것이 아닙니다.

그래서 두 리포트를 함께 봅니다.

- **`check_timing`의 `no_input_delay`:** input delay를 적지 않은 입력 포트의 목록입니다. 한 줄마다 "동기화했나, 아니면 클록에 맞춰 들어오나"를 답합니다.
- **`report_cdc -details`:** 칩 안에서 클록 사이를 건너는 곳의 목록입니다. 동기화하지 않은 한 비트는 `CDC-1`, 여러 비트는 `CDC-4`로 나오고 둘 다 Critical입니다.

답에 따라 적을 제약이 다릅니다.

| 신호 | 회로 | 제약 |
|---|---|---|
| 버튼, 센서 펄스처럼 클록과 무관 | 2-FF synchronizer | `set_false_path -from [get_ports pulse]` |
| 바깥 칩이 같은 클록에 맞춰 보냄 | 바로 레지스터로 받음 | 그 칩의 데이터시트로 `set_input_delay` |
| 칩 안의 서로 무관한 두 클록 사이 | 한 비트는 2-FF, 여러 비트는 async FIFO | `set_clock_groups -asynchronous` |

FIFO나 IP가 `set_max_delay -datapath_only`를 쓴다면 `set_clock_groups`가 그 제약을 덮으므로 함께 쓰지 않습니다(UG903).

`set_false_path`는 "재지 말라"는 뜻입니다. 동기화 회로가 없는데 이 줄을 적으면 문제를 고친 것이 아니라 가린 것입니다.

## 틀린 핀은 아무도 모릅니다

`pulse`의 핀을 `G13` 대신 `A9`로 바꿨습니다. `A9`는 이 보드에서 USB-UART의 수신선입니다. 도구는 경고 없이 247 MHz로 통과시키고 bitstream까지 만들었습니다. 핀은 실제로 있고 전압 규격도 맞으므로 도구가 의심할 이유가 없습니다.

핀을 **빠뜨린** 경우는 다릅니다. `led[1]`의 줄을 지우자 공개 도구는 오류로 멈췄습니다. Vivado도 위치가 없는 입출력을 critical warning으로 알리고, `write_bitstream`에서 오류로 올려 막습니다(UG906 "Using Report DRCs").

그래서 사람이 볼 것은 빠진 핀이 아니라 틀린 핀입니다. `report_io`가 낸 핀 표를 회로도와 한 줄씩 대조합니다. 다른 보드의 XDC를 복사했다면 부품 이름과 보드 리비전부터 봅니다. 다른 칩이 이미 신호를 내보내는 핀을 출력으로 잡으면 두 출력이 부딪히므로, 대조는 올리기 전에 합니다.

## 통과를 믿기 전에 볼 것

지금까지 나온 것을 증상에서 찾을 수 있게 모으면 이렇습니다.

| 보드의 증상 | 먼저 의심할 것 | Vivado에서 볼 곳 |
|---|---|---|
| 값이 일정하면 맞고 바뀌면 틀림 | 느린 경로를 검사하지 않음 | `check_timing`의 `no_clock`, `report_clocks`의 주기 |
| 드물게 틀리고, 다시 돌리면 다른 곳에서 틀림 | 동기화하지 않은 입력이나 클록 사이 경로 | `no_input_delay` 목록, `report_cdc -details` |
| 코드를 조금 고쳤더니 증상이 바뀜 | 배선이 달라짐. 위의 두 가지 | 위와 같음 |
| 신호가 전혀 들어오지 않음 | 틀린 핀 | `report_io`와 회로도 |
| 고친 것이 반영되지 않음 | 실패한 빌드의 예전 bitstream | run의 `PROGRESS`, 파일 시각 |

처음 세 줄에서는 WNS가 양수여도 안심하지 않습니다. WNS가 음수라면 이 표를 볼 것 없이 그 경로부터 고칩니다.

## 빌드 스크립트가 대신 멈추게 합니다

매번 리포트를 열어 볼 수는 없으므로, 기계가 판단할 수 있는 것은 Tcl 스크립트에 넣습니다. 특히 `wait_on_runs`는 run이 **끝났는지만** 알려 주고 성공했는지는 알려 주지 않습니다([UG835](https://docs.amd.com/r/en-US/ug835-vivado-tcl-commands/wait_on_runs)). 그래서 이 명령만으로는 합성이 실패했는지 스크립트가 알 수 없습니다. 문서는 이 명령을 `wait_on_runs`와 `wait_on_run` 두 이름으로 적습니다.

```tcl title="build.tcl"
# build.tcl: stop before the bitstream when a run or a check fails
proc require_run {name} {
    wait_on_runs $name
    if {[get_property PROGRESS [get_runs $name]] ne "100%"} {
        error "$name failed: [get_property STATUS [get_runs $name]]"
    }
}
file delete -force ./build/top.bit
create_project -force pulse_meter ./build -part xc7a35ticsg324-1L
add_files ./meter.v
add_files -fileset constrs_1 ./arty.xdc
set_property top top [current_fileset]

launch_runs synth_1 -jobs 8
require_run synth_1
launch_runs impl_1 -to_step route_design -jobs 8
require_run impl_1
open_run impl_1

# Reports for a person to read
report_timing_summary -delay_type min_max -report_unconstrained -file ./build/timing.rpt
check_timing -verbose -file ./build/check_timing.rpt
report_cdc -details -file ./build/cdc.rpt
report_io -file ./build/io.rpt
report_utilization -file ./build/util.rpt

# 1. Every register is reached by a clock, and the clock is the one on the board
report_methodology -checks {TIMING-17} -file ./build/no_clock.rpt
if {[llength [get_methodology_violations {TIMING-17*}]] > 0} { error "registers without a clock; see build/no_clock.rpt" }
set clk [get_clocks -quiet sys_clk]
if {[llength $clk] != 1} { error "sys_clk is missing" }
if {[get_property PERIOD $clk] != 10.0} { error "sys_clk is not 10 ns" }

# 2. Constrained paths meet setup (max) and hold (min)
foreach kind {max min} {
    set paths [get_timing_paths -delay_type $kind -sort_by slack -no_report_unconstrained -max_paths 1]
    if {[llength $paths] == 0} { error "no $kind timing paths" }
    if {[get_property SLACK [lindex $paths 0]] < 0.0} { error "$kind timing violation; see build/timing.rpt" }
}
close_design

launch_runs impl_1 -to_step write_bitstream -jobs 8
require_run impl_1
file copy -force ./build/pulse_meter.runs/impl_1/top.bit ./build/top.bit
```

```bash
vivado -mode batch -source build.tcl
```

스크립트의 단계는 GUI의 버튼과 이렇게 짝이 맞습니다.

| 단계 | 스크립트 | GUI | 나오는 것 |
|---|---|---|---|
| 프로젝트 | `create_project`, `add_files` | New Project | `build/pulse_meter.xpr` |
| 합성 | `launch_runs synth_1` | Run Synthesis | LUT와 플립플롭으로 바뀐 회로. 배선 전이라 타이밍은 추정값 |
| 배치·배선 | `launch_runs impl_1 -to_step route_design` | Run Implementation | 판단에 쓰는 타이밍 리포트 |
| bitstream | `launch_runs impl_1 -to_step write_bitstream` | Generate Bitstream | `build/pulse_meter.runs/impl_1/top.bit` |

이 스크립트가 멈추는 경우와 사람이 봐야 하는 경우를 나눴습니다.

- **스크립트가 멈춤:** run 실패, 클록이 없는 레지스터, 100 MHz가 아닌 `sys_clk`, setup과 hold 위반.
- **사람이 읽음:** `check_timing.rpt`의 `no_input_delay`, `cdc.rpt`, `io.rpt`. 맞는지는 보드와 설계 의도를 알아야 판단할 수 있습니다.

클록이 여러 개인 설계에서는 `sys_clk` 검사를 클록마다 반복합니다. `create_project -force`는 같은 이름의 프로젝트를 덮어쓰므로, GUI에서 고친 설정이 있다면 먼저 Tcl로 옮깁니다.

Vivado 없이 확인한 것은 스크립트의 흐름입니다. Vivado 명령을 흉내 낸 함수로 바꿔 `tclsh`에서 돌렸습니다. 정상일 때만 `build/top.bit`이 생기고, run 실패 셋, 클록 없음, 이름 없음, 틀린 주기, 경로 없음, setup 위반, hold 위반에서는 모두 오류로 끝났습니다. 명령이 Vivado에서 실제로 성공하는지는 확인하지 않았습니다.

## 보드에 올리고 안을 들여다보기

스크립트를 통과했다면 보드에 올립니다. 아래는 필요할 때 펼쳐 봅니다.

<details>
<summary>JTAG으로 올리기 — 전원을 끄면 사라짐</summary>

7 series는 설정을 전원이 꺼지면 사라지는 메모리에 담습니다(DS180). 개발 중에는 이 방법으로 충분합니다.

```tcl
open_hw_manager
connect_hw_server
open_hw_target

current_hw_device [lindex [get_hw_devices] 0]
set_property PROGRAM.FILE {./build/top.bit} [current_hw_device]
program_hw_devices [current_hw_device]
```

`[lindex ... 0]`은 첫 번째 장치를 고릅니다. JTAG에 장치가 여럿이면 `get_hw_devices`의 출력을 먼저 봅니다.

</details>

<details>
<summary>SPI flash에 쓰기 — 전원을 켜면 스스로 올라옴</summary>

> ⚠️ 이 절차는 flash의 예전 내용을 지웁니다. 보드의 출고 상태나 다른 데이터를 남겨야 한다면, 아래 순서에서 `program_hw_cfgmem`을 실행하기 바로 전에 `readback_hw_cfgmem -all -format mcs -file backup.mcs $cfgMem`으로 전체를 읽어 둡니다. `-all`이 없으면 새 파일이 차지하는 범위만 읽습니다. 잘못 쓴 bitstream은 JTAG으로 다시 쓸 수 있습니다.

`SPIx4`로 쓰려면 bitstream도 4비트 폭으로 만들어야 합니다. `arty.xdc`에 다음 줄을 더하고 `build.tcl`을 다시 돌립니다(UG908 "7 Series Bitstream Settings").

```tcl
set_property BITSTREAM.CONFIG.SPI_BUSWIDTH 4 [current_design]
```

그다음 `.bit`를 flash 이미지로 바꿉니다. `-size`는 MB 단위이고, 128 Mbit flash면 16입니다.

```tcl
write_cfgmem -force -format MCS -interface SPIx4 -size 16 \
             -loadbit "up 0x0 ./build/top.bit" top.mcs
```

다음으로 flash에 씁니다. 위 JTAG 절의 `open_hw_manager`부터 `current_hw_device`까지 먼저 실행해 둡니다. `create_hw_cfgmem`에는 이름이 아니라 `get_cfgmem_parts`가 돌려준 객체를 넘깁니다.

```tcl
create_hw_cfgmem -hw_device [current_hw_device] \
    [lindex [get_cfgmem_parts {n25q128-3.3v-spi-x1_x2_x4}] 0]
set cfgMem [current_hw_cfgmem]
set_property PROGRAM.FILES [list top.mcs] $cfgMem
set_property PROGRAM.ADDRESS_RANGE {use_file} $cfgMem
set_property PROGRAM.ERASE 1 $cfgMem
set_property PROGRAM.CFG_PROGRAM 1 $cfgMem
set_property PROGRAM.VERIFY 1 $cfgMem

# Load the bitstream that gives access to the flash, then write the flash
create_hw_bitstream -hw_device [current_hw_device] \
    [get_property PROGRAM.HW_CFGMEM_BITFILE [current_hw_device]]
program_hw_devices [current_hw_device]
program_hw_cfgmem $cfgMem
```

flash 부품은 보드마다 다릅니다. Digilent의 board file은 Arty A7-35 E.0의 flash를 Micron `N25Q128A13ESF40`으로 적습니다. 다른 보드라면 회로도의 부품 번호를 UG908 "Artix 7 Configuration Memory Devices" 표와 맞춥니다. `{use_file}`은 파일이 차지하는 범위만 지우고 씁니다. `{entire_device}`는 전체를 지웁니다.

</details>

<details>
<summary>ILA — 돌아가는 회로의 신호 보기</summary>

ILA(Integrated Logic Analyzer)는 FPGA 안에 함께 넣는 logic analyzer입니다. 동기화 회로를 뺀 빌드(`SYNC=0`)에서 `last`, `ticks`, `period`를 잡으면 펄스를 놓치는 순간을 찾을 수 있습니다. `last`가 1이 됐는데 `ticks`가 1로 돌아가지 않은 곳입니다. 볼 신호에 표시를 하고, 합성 뒤 **Set Up Debug** wizard로 ILA를 넣습니다. 보드에 올린 뒤 Hardware Manager에서 trigger 조건을 걸면 그 순간의 파형을 받습니다.

```tcl
set_property MARK_DEBUG true [get_nets last]
set_property MARK_DEBUG true [get_nets {ticks[*]}]
set_property MARK_DEBUG true [get_nets {period[*]}]
```

- **구독 등급을 먼저 봅니다.** 2026년 11월판 UG973에 따르면 Basic 등급에서는 이렇게 끼워 넣는 방식(Debug Insertion Flows)을 쓸 수 없습니다. RTL에 ILA를 직접 넣는 것은 개수와 폭의 제한 안에서 됩니다.
- **ILA도 회로입니다.** 샘플 수(`C_DATA_DEPTH`)를 늘리면 block RAM을 더 씁니다. 배치와 배선이 바뀌므로 드문 오류의 모습도 바뀔 수 있습니다. ILA를 넣었더니 증상이 사라졌다면 고친 것이 아니라 동기화를 의심합니다.

제품용 빌드에서는 ILA용 제약을 따로 두어 뺍니다.

</details>

<details>
<summary>GUI로 할 때, block design, 자원, 빌드 시간</summary>

**GUI에서 같은 일을 하기.** New Project에서 RTL Project를 고르고 소스, XDC, 부품 이름을 차례로 넣습니다. 왼쪽 Flow Navigator의 Run Synthesis, Run Implementation, Generate Bitstream이 스크립트의 `launch_runs`에 해당합니다. 버튼으로 바꾼 설정은 저장소에 남지 않으므로, 정해지면 Tcl로 옮깁니다.

**Block design.** Zynq의 PS나 AXI 주변장치를 묶을 때는 IP Integrator가 편합니다. 순서는 다음과 같습니다(UG994).

1. Create Block Design으로 빈 설계를 만들고 IP를 추가합니다.
2. Run Connection Automation으로 AXI, 클록, 리셋을 잇습니다.
3. Validate Design으로 연결을 검사합니다.
4. Generate Output Products로 합성용 파일을 만들고, Create HDL Wrapper로 최상위 모듈을 만듭니다.

AXI는 [11-04](/blog/embedded/modern-recipes/part11-04-axi), PS와 PL의 연결은 [11-05](/blog/embedded/modern-recipes/part11-05-ps-pl-communication)에서 다룹니다.

**자원.** `report_utilization`은 종류마다 쓴 수와 있는 수를 냅니다. XC7A35T에는 LUT 20,800개, FF 41,600개, 36 Kb BRAM 50개, DSP 90개가 있습니다(LUT와 FF는 DS180 Table 4의 slice 수에 4와 8을 곱한 값). 몇 %까지 안전하다는 기준은 따로 없으므로 타이밍과 함께 봅니다.

**빌드 시간.** 미리 정해진 strategy로 속도와 결과를 바꿉니다. `Flow_RuntimeOptimized`는 성능을 내주고 빠르게 끝내며 `phys_opt_design`을 끕니다. `Performance_ExplorePostRoutePhysOpt`는 배선 뒤에 물리 최적화를 한 번 더 합니다(UG904).

```tcl
set_property strategy Flow_RuntimeOptimized [get_runs impl_1]                  ;# quick check
set_property strategy Performance_ExplorePostRoutePhysOpt [get_runs impl_1]    ;# small violations
```

큰 설계에서는 바뀌지 않는 하위 모듈을 out-of-context로 따로 합성해 두면 매번 다시 합성하지 않아도 됩니다(UG901).

</details>

## 전체 코드로 재현하기

돌려 보지 않는다면 [정리](#정리)로 넘어가도 됩니다. 시뮬레이션은 Icarus Verilog 13.0만 있으면 됩니다. `-D`로 넣는 값이 배치·배선 결과에서 읽은 지연(ns)입니다.

```bash
D=(-DT_LAST=3.55 -DT_TICKS=4.65 -DT_PERIOD=4.34)
sim() { iverilog -g2012 -s tb "$@" -o tb.vvp meter_tb.v meter.v && vvp -n tb.vvp; }
sim -Ptb.SERIAL=0 -Ptb.SYNC=0                              # no delays
sim -Ptb.SERIAL=0 -Ptb.SYNC=0 -DT_DIV=81.9                 # divide in one clock
sim -Ptb.SERIAL=0 -Ptb.SYNC=0 -DT_DIV=81.9 -Ptb.SPREAD=1   # the same, equal distances
sim -Ptb.SYNC=0 "${D[@]}"                                  # serial divider, no synchronizer
sim "${D[@]}"                                              # with the synchronizer
sim "${D[@]}" -Ptb.WIDTH=8                                 # the same, pulses shorter than a clock
```

```text
SERIAL=0 SYNC=0: 2000 pulses, wrong period 0, wrong hz 0
SERIAL=0 SYNC=0: 2000 pulses, wrong period 0, wrong hz 1997
SERIAL=0 SYNC=0: 2000 pulses, wrong period 0, wrong hz 1
SERIAL=1 SYNC=0: 2000 pulses, wrong period 350, wrong hz 350
SERIAL=1 SYNC=1: 2000 pulses, wrong period 0, wrong hz 0
SERIAL=1 SYNC=1: 2000 pulses, wrong period 751, wrong hz 751
```

<details>
<summary>meter.v — 두 가지 나눗셈과 동기화 회로를 고를 수 있는 회로</summary>

```verilog title="meter.v"
// Pulses per second from one sensor wire, using the 100 MHz board clock.
`timescale 1ns/1ps
// Wire delays in ns, for simulation only: iverilog -DT_DIV=81.9
`ifndef T_LAST
`define T_LAST 0
`endif
`ifndef T_TICKS
`define T_TICKS 0
`endif
`ifndef T_PERIOD
`define T_PERIOD 0
`endif
`ifndef T_DIV
`define T_DIV 0
`endif
module top #(
    parameter SERIAL = 1,                 // 1: divide one bit per clock, 0: divide in one clock
    parameter SYNC   = 1                  // 1: two flip-flops on the input
) (
    input  wire       CLK100MHZ,
    input  wire       pulse,
    output wire [1:0] led
);
    wire clk = CLK100MHZ;
    (* ASYNC_REG = "TRUE" *) reg s1 = 0, s2 = 0;
    always @(posedge clk) begin s1 <= pulse; s2 <= s1; end
    wire in = SYNC ? s2 : pulse;

    reg         last   = 0;
    reg  [17:0] ticks  = 0;               // clocks since the last pulse
    reg  [17:0] period = 18'h3ffff;       // clocks between two pulses
    reg         start  = 0;               // a new period is ready
    wire #(`T_LAST)   to_last   = in;
    wire #(`T_TICKS)  to_ticks  = in & ~last;
    wire #(`T_PERIOD) to_period = in & ~last;

    always @(posedge clk) begin
        last  <= to_last;
        ticks <= to_ticks ? 18'd1 : ticks + (ticks != 18'h3ffff);
        if (to_period) period <= ticks;
        start <= to_period;
    end

    reg [26:0] hz = 0;
    generate if (SERIAL) begin
        reg  [4:0]  step = 0;             // 0: idle, 27..1: one quotient bit each
        reg  [26:0] rem = 0, quo = 0;
        wire [27:0] sub = {rem, quo[26]} - period;
        always @(posedge clk)
            if (start) begin
                rem <= 0; quo <= 27'd100_000_000; step <= 5'd27;
            end else if (step != 0) begin
                rem  <= sub[27] ? {rem[25:0], quo[26]} : sub[26:0];
                quo  <= {quo[25:0], ~sub[27]};
                step <= step - 5'd1;
                if (step == 5'd1) hz <= {quo[25:0], ~sub[27]};
            end
    end else begin
        wire [26:0] #(`T_DIV) result = 27'd100_000_000 / period;
        always @(posedge clk) if (start) hz <= result;
    end endgenerate
    assign led = {hz >= 27'd5000, hz >= 27'd1000};
endmodule
```

회로에는 작은 한계가 있습니다. 펄스가 2.6 ms보다 뜸하면 `ticks`가 끝값에 멈추고, 펄스가 멈춰도 `hz`는 마지막 값을 지킵니다.

</details>

<details>
<summary>meter_tb.v — 무작위 간격으로 펄스를 넣고 값을 비교</summary>

```verilog title="meter_tb.v"
// 2,000 pulses at random times. After each one, compare hz with the real distance.
`timescale 1ns/1ps
module tb;
    parameter SERIAL = 1, SYNC = 1, SPREAD = 200000, WIDTH = 1000;   // WIDTH: pulse length in ns
    reg clk = 0, pulse = 0;
    always #5 clk = ~clk;
    top #(.SERIAL(SERIAL), .SYNC(SYNC)) dut (.CLK100MHZ(clk), .pulse(pulse), .led());

    integer i, n, seed = 1, bad_period = 0, bad_hz = 0;
    real gap, clocks;
    initial begin
        #1000 pulse = 1; #1000 pulse = 0;
        for (i = 0; i < 2000; i = i + 1) begin
            gap = 20000 + $urandom(seed) % SPREAD / 10.0;   // 20 to 40 us, in 0.1 ns steps
            #(gap - 1000) pulse = 1;
            #WIDTH pulse = 0;
            #(1000 - WIDTH);                                 // 1 us after the edge the result is stable
            clocks = gap / 10.0;
            n = dut.period;
            if (n < clocks - 1.01 || n > clocks + 1.01) bad_period = bad_period + 1;
            if (dut.hz < 1.0e8 / (clocks + 1.01) - 1 || dut.hz > 1.0e8 / (clocks - 1.01)) bad_hz = bad_hz + 1;
        end
        $display("SERIAL=%0d SYNC=%0d: %0d pulses, wrong period %0d, wrong hz %0d", SERIAL, SYNC, i, bad_period, bad_hz);
        $finish(0);
    end
endmodule
```

</details>

<details>
<summary>합성과 배치·배선 — 표의 MHz를 얻은 명령</summary>

[openXC7 배포판](https://github.com/openXC7/distribution/releases/tag/2026-12-23)을 풀어 `openxc7/`에 두고 돌립니다. 핀만 적은 경우는 `arty.xdc`의 마지막 두 줄을 지운 파일을 씁니다.

```bash
yosys -q -p 'read_verilog meter.v; chparam -set SERIAL 0 -set SYNC 0 top;
             synth_xilinx -arch xc7 -top top; write_json meter.json'
openxc7/bin/nextpnr-xilinx --device xc7a35tcsg324-1 --json meter.json \
    -o xdc=arty.xdc -o fasm=meter.fasm --sdf meter.sdf
```

| `SERIAL` | `SYNC` | XDC | 결과 |
|---:|---:|---|---|
| 0 | 0 | 핀만 | 12.21 MHz (PASS at 12.00 MHz) |
| 0 | 0 | 주기 10 ns | 12.21 MHz (FAIL at 100.00 MHz) |
| 0 | 0 | 주기 100 ns | 12.21 MHz (PASS at 10.00 MHz) |
| 1 | 0 | 주기 10 ns | 240.21 MHz (PASS at 100.00 MHz) |
| 1 | 1 | 주기 10 ns | 202.31 MHz (PASS at 100.00 MHz) |
| 1 | 1 | `pulse`를 `A9`에 | 246.55 MHz (PASS at 100.00 MHz) |

지연은 `meter.sdf`에서 입력 버퍼부터 각 플립플롭까지 더했습니다. 플립플롭의 setup 시간과 metastability는 넣지 않았습니다. 비트마다 다른 지연도 넣지 않고, 나눗셈 결과 전체에 가장 느린 경로의 81.9 ns를 똑같이 넣었습니다. 그래서 틀린 값의 개수는 이 모델의 결과이고, 보드에서는 다를 수 있습니다. 배치·배선은 시작 조건에 따라 달라지므로 도구의 버전이 다르면 값도 조금 다릅니다.

</details>

## 정리

- 통과라는 말은 제약을 적은 경로에만 해당합니다. PASS 옆의 주파수와 `no_clock` 목록을 먼저 봅니다.
- 시뮬레이션이 맞아도 느린 경로는 보이지 않습니다. 값이 바뀔 때만 틀린다면 한 클록에 너무 많은 일을 하고 있는지 봅니다.
- 클록과 무관한 입력은 플립플롭 하나가 먼저 받습니다. `report_cdc`가 깨끗해도 `no_input_delay` 목록을 따로 확인합니다.
- 틀린 핀은 도구가 찾지 못하므로 회로도와 대조합니다.
- 스크립트는 run마다 `PROGRESS`를, bitstream 전에 클록과 slack을 검사합니다.

다음 편은 [PCIe BAR](/blog/embedded/modern-recipes/part11-03-pcie-bar)입니다. FPGA 보드를 PCIe로 꽂았을 때 호스트가 그 안의 레지스터를 어떻게 찾는지 봅니다.

## 참고 자료

- AMD Vivado 문서: UG835 Tcl Command Reference, UG901 Synthesis, UG903 Using Constraints, UG904 Implementation, UG906 Design Analysis and Closure Techniques, UG908 Programming and Debugging, UG973 Release Notes, UG994 IP Integrator (모두 2026.2판)
- AMD DS180, 7 Series FPGAs Data Sheet: Overview
- Digilent [Arty-A7-35-Master.xdc](https://github.com/Digilent/digilent-xdc/blob/master/Arty-A7-35-Master.xdc)
- [openXC7 distribution 2026-12-23](https://github.com/openXC7/distribution/releases/tag/2026-12-23)

## 관련 항목

- [11-01: FPGA 기초](/blog/embedded/modern-recipes/part11-01-fpga-basics) — LUT, 플립플롭, 동기화 회로의 기본
- [11-04: AXI 인터페이스](/blog/embedded/modern-recipes/part11-04-axi) — 회로를 프로세서에 연결하는 버스
- [11-14: Quartus 프로젝트 준비](/blog/embedded/modern-recipes/part11-14-intel-quartus) — Quartus에서 클록 제약과 소스를 프로젝트에 등록하는 방법
