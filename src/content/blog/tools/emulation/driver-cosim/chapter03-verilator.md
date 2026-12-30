---
title: "Verilator 분석 — Open Source SystemVerilog Simulator"
slug: "tools/emulation/driver-cosim/chapter03-verilator"
date: 2026-05-22T09:03:00
description: "Verilator는 RTL을 C++ 클래스로 바꿉니다. C 드라이버와 한 프로그램으로 묶고, 클록과 시간을 누가 움직이는지, 초기화가 빠진 RTL을 어떻게 드러내는지를 작은 타이머로 봅니다."
series: "Driver-RTL Co-simulation"
seriesOrder: 3
tags: [verilator, simulator, open-source, c-plus-plus, cosim]
draft: false
topics: ["tools", "tools/emulation"]
---

드라이버는 C로 쓰고 RTL은 SystemVerilog로 씁니다. **Verilator**는 RTL을 C++ 클래스로 바꿔서 둘을 한 프로그램에 넣을 수 있게 해 주는 오픈소스 컴파일러입니다. 드라이버가 레지스터를 읽으면 진짜 RTL이 그 값을 냅니다.

그런데 이렇게 만든 프로그램에는 클록을 움직여 줄 회로가 없습니다. 입력을 바꾸고, 회로를 계산시키고, 시간을 올리는 일을 모두 C++ 코드가 합니다. 순서를 하나 빠뜨리면 **멀쩡한 드라이버가 끝나지도 않은 작업을 끝났다고 읽습니다.** 이 장은 작은 타이머 하나로 그 순서를 익히고, 거꾸로 틀린 RTL이 통과하는 경우까지 봅니다.

## 타이머와 드라이버

장치는 숫자를 하나 받아 0까지 세는 타이머입니다. `LOAD`에 값을 쓰면 매 클록 1씩 줄고, 0이 되면 `STATUS`의 비트 0(`DONE`)과 `irq`가 켜집니다. 읽기는 단순하게 만들었습니다. 주소를 주면 클록을 기다리지 않고 `rdata`가 따라 바뀝니다.

```systemverilog title="timer.sv"
// timer.sv - count down from LOAD, then set DONE and raise irq
module timer (
  input  logic        clk, rst,
  input  logic        we,
  input  logic [3:0]  addr,
  input  logic [31:0] wdata,
  output logic [31:0] rdata,
  output logic        irq
);
  localparam LOAD = 4'h0, COUNT = 4'h4, STATUS = 4'h8;
  logic [31:0] load, count;
  logic        done;

  always_comb
    case (addr)                       // read data follows addr at once
      LOAD:    rdata = load;
      COUNT:   rdata = count;
      STATUS:  rdata = {31'b0, done};
      default: rdata = 0;
    endcase
  assign irq = done;

  always_ff @(posedge clk)
    if (rst) begin
      load <= 0; count <= 0; done <= 0;
    end else if (we && addr == LOAD) begin
      load <= wdata; count <= wdata; done <= 0;
    end else if (count != 0) begin
      count <= count - 1;
      if (count == 1) done <= 1;
    end
endmodule
```

드라이버는 `LOAD`를 쓰고 `DONE`이 켜질 때까지 `STATUS`를 읽습니다. 몇 번을 헛읽었는지 돌려주고, 100번을 넘기면 포기합니다. `reg_read()`와 `reg_write()`는 드라이버가 만들지 않습니다. [1장](/blog/tools/emulation/driver-cosim/chapter01-why-cosim)처럼 시험대가 채워 줄 자리입니다.

```c title="timer_drv.c"
#include "timer_drv.h"
enum { LOAD = 0x0, STATUS = 0x8, DONE = 1u << 0 };

int timer_wait(uint32_t ticks)
{
    int polls = 0;
    reg_write(LOAD, ticks);
    while (!(reg_read(STATUS) & DONE))
        if (++polls > 100)
            return -1;
    return polls;
}
```

## RTL이 C++ 클래스가 된다

Verilator에 `timer.sv`를 주면 `Vtimer`라는 클래스가 나옵니다. 이름은 최상위 모듈 이름 앞에 `V`를 붙인 것이고, 모듈의 포트는 클래스의 멤버 변수가 됩니다. 생성된 `Vtimer.h`에서 포트 부분만 옮기면 이렇습니다.

```cpp
VL_IN8(&clk,0,0);
VL_IN8(&rst,0,0);
VL_IN8(&we,0,0);
VL_IN8(&addr,3,0);
VL_IN(&wdata,31,0);
VL_OUT(&rdata,31,0);
VL_OUT8(&irq,0,0);
```

`VL_IN8`은 8비트 이하 입력, `VL_IN`은 17~32비트 입력을 선언하는 매크로입니다. 그래서 C++에서는 `dut->addr = 8`처럼 평범한 변수로 다룹니다. 하지만 변수에 값을 넣는 것만으로는 회로가 움직이지 않습니다. `dut->eval()`을 불러야 Verilator가 새 입력으로 회로를 계산합니다. 시간은 `eval()`도 올려 주지 않으므로 `context->timeInc()`로 따로 올립니다.

`eval()`이 하는 일은 클록에 따라 다릅니다. 클록이 0에서 1로 바뀌었으면 먼저 `always_ff`의 레지스터를 바꾸고, 그다음 `always_comb`와 `assign` 같은 조합 논리(combinational logic)를 계산합니다. 클록이 그대로거나 내려갔으면 이 타이머에서는 조합 논리만 다시 계산합니다. 한 사이클은 그래서 두 번의 `eval()`이 됩니다.

![클록 파형 아래에 세 단계가 있다. 먼저 입력을 쓰면 회로는 그대로다. clk를 0으로 두고 eval을 부르면 조합 논리가 따라와 rdata가 바뀐다. clk를 1로 올리고 eval을 부르면 레지스터가 바뀌고 조합 논리가 다시 따라온다. 각 eval 뒤에 시간이 5씩 간다](/images/blog/driver-cosim/diagrams/ch03-one-cycle.svg)

그림의 2번이 중요합니다. 입력을 바꾸면서 클록까지 한꺼번에 올리면, 조합 논리가 새 입력을 따라오기 전의 값으로 레지스터가 바뀔 수 있습니다. [Verilator 문서](https://github.com/verilator/verilator/blob/v5.054/docs/guide/connecting.rst#wrappers-and-model-evaluation-loop)도 클록을 바꾸기 전에 다른 입력을 먼저 넣고 `eval()`을 따로 부르라고 권합니다. 모든 레지스터가 상승 에지만 쓴다면 클록을 내릴 때 입력을 함께 바꿔도 됩니다. 아래 하네스가 그 방법입니다.

## 하네스: 클록을 쥔 C++ 코드

하네스(harness)는 드라이버와 회로 사이에서 둘을 이어 주는 코드입니다. `step()`이 회로를 계산하고 시간을 5만큼 올립니다. `tick()`이 이것을 두 번 불러 한 사이클을 만들고, 레지스터 접근 함수가 `tick()`을 부릅니다.

```cpp title="main.cpp"
#include "Vtimer.h"
#include "timer_drv.h"
#include "verilated.h"
#include "verilated_vcd_c.h"
#include <cstdio>
#include <memory>

static std::unique_ptr<VerilatedContext> context;
static std::unique_ptr<Vtimer> dut;
static std::unique_ptr<VerilatedVcdC> trace;

static void step() {                 // settle, then let 5 time units pass
    dut->eval();
    if (trace) trace->dump(context->time());
    context->timeInc(5);
}

static void tick() {                 // one clock cycle
    dut->clk = 0; step();
    dut->clk = 1; step();
}

void reg_write(uint32_t addr, uint32_t value) {
    dut->addr = addr; dut->wdata = value; dut->we = 1;
    tick();
    dut->we = 0;
}

extern "C" void irq_seen() {         // called from irq_watch.sv, inside eval()
    std::printf("irq seen at t=%llu\n",
                static_cast<unsigned long long>(context->time()));
}

uint32_t reg_read(uint32_t addr) {
    dut->addr = addr;
#ifndef BUG_NO_EVAL
    dut->eval();                     // let addr reach rdata
#endif
    uint32_t value = dut->rdata;
    tick();
    return value;
}

int main(int argc, char** argv) {
    context = std::make_unique<VerilatedContext>();
    context->commandArgs(argc, argv);
    context->traceEverOn(true);
    dut = std::make_unique<Vtimer>(context.get());
    if (context->commandArgsPlusMatch("wave")[0]) {
        trace = std::make_unique<VerilatedVcdC>();
        dut->trace(trace.get(), 99);
        trace->open("wave.vcd");
    }

    dut->rst = 1; tick(); tick(); dut->rst = 0;
    int polls = timer_wait(5);
    std::printf("polls=%d irq=%d\n", polls, dut->irq);

    if (trace) trace->close();
    dut->final();
    trace.reset(); dut.reset(); context.reset();   // the context goes last
    return polls != 5;                             // LOAD was 5; any other count is a failure
}
```

드라이버의 `while` 문이 회로의 시간을 움직이는 셈입니다. 드라이버가 `STATUS`를 한 번 읽을 때마다 타이머도 한 칸 줄어듭니다. 맨 끝에서는 `trace`, 모델, `context` 순서로 직접 지웁니다. 전역 변수라서 그냥 두면 `main()`이 끝난 뒤에 지워지는데, `+wave`로 돌렸을 때 결과를 다 찍고 나서 `mutex lock failed`로 죽었습니다. `trace`만 `main()` 안에서 지워도 이 오류는 사라집니다.

빌드는 스크립트로 묶습니다. 드라이버는 C 컴파일러로 먼저 컴파일합니다. `timer_drv.c`를 그대로 넘기면 Verilator가 만든 Makefile이 C++ 컴파일러로 처리하기 때문입니다.

```bash title="build.sh"
# usage: sh build.sh <output dir> <sources and options>
out=$1; shift
cc -O2 -c timer_drv.c -o timer_drv.o &&
verilator --cc --exe --build --trace --assert --top-module timer \
  --Mdir "$out" "$@" main.cpp "$PWD/timer_drv.o"
```

`--cc`는 C++ 클래스를 만들라는 뜻이고, `--exe --build`는 뒤에 적은 C++ 파일과 묶어 실행 파일까지 만들라는 뜻입니다. [헤더](#나머지-파일)까지 한 폴더에 두고 돌립니다. macOS에서는 `brew install verilator`, Ubuntu에서는 `sudo apt install verilator`로 설치합니다.

```bash
sh build.sh good timer.sv
./good/Vtimer +wave
```

마지막 줄에 이렇게 나옵니다.

```text
polls=5 irq=1
```

5를 썼더니 다섯 번 헛읽고 여섯 번째에 `DONE`을 봤습니다. `+wave`를 줬으므로 `wave.vcd`도 생깁니다.

### `eval()` 하나를 빼면

`reg_read()`는 주소를 넣은 뒤 `eval()`을 부르고 나서 `rdata`를 읽습니다. 바로 뒤의 `tick()`에도 `eval()`이 있으니 없어도 될 것 같습니다. 빼고 돌려 봅니다.

```bash
sh build.sh noeval timer.sv -CFLAGS -DBUG_NO_EVAL
./noeval/Vtimer
```

```text
polls=0 irq=0
```

드라이버는 첫 읽기에서 끝났다고 판단했는데 `irq`는 아직 0입니다. 주소를 `STATUS`로 바꿨지만 회로를 계산하지 않아서, `rdata`에는 직전에 쓴 `LOAD`의 값이 남아 있습니다. 그 값이 5, 2진수로 `101`이라 비트 0이 1입니다. 드라이버는 이것을 `DONE`으로 읽었습니다. 드라이버의 반환값만 보면 성공입니다. 그래서 하네스는 읽은 횟수가 5가 아니면 1로 끝나게 했습니다.

`timer_wait(5)`를 `timer_wait(4)`로, `main()` 끝의 5도 4로 바꾸면 버그가 있어도 없어도 똑같이 `polls=4 irq=1`이 나옵니다. 4는 비트 0이 0이라 우연히 맞습니다. 드라이버가 이상한 값을 읽으면 드라이버를 고치기 전에, 하네스가 입력을 바꾸고 출력을 읽는 사이에 `eval()`을 불렀는지 봅니다.

## RTL이 C 함수를 부르게 하려면

지금까지는 C++가 회로를 움직였습니다. 반대로 회로에서 일이 생겼을 때 C 함수를 부르고 싶을 때는 [2장](/blog/tools/emulation/driver-cosim/chapter02-dpi-c-basics)의 DPI-C를 씁니다. Verilator에서는 따로 라이브러리를 만들 필요가 없습니다. `import "DPI-C"`로 선언한 함수를 같은 프로그램의 C나 C++ 파일에 두면 링크됩니다.

아래 모듈은 `irq`가 켜지는 순간 `irq_seen()`을 부릅니다. 마지막 줄의 `bind`가 이 모듈을 `timer` 안에 끼워 넣으므로 `timer.sv`는 고치지 않습니다. 가운데의 `assert property`는 다음 절에서 씁니다.

```systemverilog title="irq_watch.sv"
// irq_watch.sv - attached to timer from outside, so timer.sv stays unchanged
module irq_watch (input logic clk, rst, irq);
  import "DPI-C" function void irq_seen();

  logic irq_q = 0;
  always_ff @(posedge clk) begin
    irq_q <= irq;
    if (irq && !irq_q) irq_seen();
  end

  reset_clears_irq: assert property (@(posedge clk) rst |=> !irq)
    else $error("irq is high after reset");
endmodule

bind timer irq_watch watch (.*);
```

빌드할 때 파일 이름만 하나 더 적습니다.

```bash
sh build.sh watch timer.sv irq_watch.sv
./watch/Vtimer
```

```text
irq seen at t=85
polls=5 irq=1
```

`irq_seen()`은 `eval()`이 아직 끝나지 않은 때에 불립니다. 여기서 드라이버의 인터럽트 핸들러를 곧바로 부르면, 핸들러의 `reg_read()`가 다시 `eval()`을 부르게 됩니다. 그래서 이 함수는 기록만 해야 합니다. 핸들러를 언제 부르면 되는지는 [8장](/blog/tools/emulation/driver-cosim/chapter08-end-to-end#핸들러는-언제-부르나)에서 다룹니다.

드라이버를 어느 쪽에서 부를지는 드라이버의 모양으로 정합니다. `while`로 완료를 기다리는 드라이버는 이 장처럼 C++에서 부릅니다. DPI로 불린 C 함수가 도는 동안에는 회로의 시간이 멈추므로, 그 안에서 기다리면 영원히 끝나지 않습니다. DPI는 회로에서 생긴 일을 알리거나 값 하나를 계산해 받을 때 씁니다.

## 초기화가 빠진 RTL이 통과한다

이번에는 RTL을 틀리게 만듭니다. 리셋에서 `done`을 0으로 만드는 부분을 지웁니다. 실제 칩이라면 전원을 켰을 때 `done`이 0일지 1일지 알 수 없습니다.

```bash
sed 's/count <= 0; done <= 0;/count <= 0;/' timer.sv > noreset.sv
sh build.sh noreset noreset.sv irq_watch.sv
./noreset/Vtimer
```

```text
irq seen at t=85
polls=5 irq=1
```

정상일 때와 똑같습니다. SystemVerilog의 신호에는 0과 1 말고도 "모르는 값" `X`가 있어서, `X`를 다루는 시뮬레이터라면 초기화하지 않은 `done`이 `X`로 보입니다. Verilator는 신호를 대부분 0과 1로만 다루고, 초기화하지 않은 레지스터는 기본으로 0에서 시작합니다. 빠진 리셋을 0이 가려 준 것입니다.

대신 시작값을 바꿔 돌릴 수 있습니다. `+verilator+rand+reset+1`은 모두 1로 시작하게 합니다. 다시 빌드할 필요는 없습니다.

```bash
./noreset/Vtimer +verilator+rand+reset+1
```

```text
irq seen at t=5
[15] %Error: irq_watch.sv:12: Assertion failed in TOP.timer.watch.reset_clears_irq: irq is high after reset
%Error: irq_watch.sv:12: Verilog $stop
Aborting...
```

잡아낸 것은 `irq_watch.sv`의 `reset_clears_irq`입니다. "클록이 올라갈 때 `rst`가 1이었으면 다음 클록에서 `irq`는 0이어야 한다"는 규칙을 적은 것으로, 이렇게 회로가 지켜야 할 규칙을 적어 두고 어기면 멈추게 하는 문장을 assertion이라고 합니다. 시작값만 바꾸고 이 검사가 없으면 드라이버는 그대로 `polls=5`를 돌려주고 끝납니다. `LOAD`에 쓰는 순간 `done`이 지워지기 때문입니다.

리셋이 제대로 된 `watch`에 같은 옵션을 주면 어떻게 될까요?

```text
irq seen at t=5
irq seen at t=85
polls=5 irq=1
```

assertion은 통과합니다. `t=5`의 한 줄은 첫 상승 에지에서, 리셋이 적용되기 직전의 `irq`를 보고 부른 것입니다. 이 알림을 드라이버까지 전달할 생각이라면 리셋 중에는 부르지 않도록 `!rst`를 조건에 넣습니다.

[Verilator 문서](https://github.com/verilator/verilator/blob/v5.054/docs/guide/languages.rst#unknown-states)는 전부 0, 전부 1, 그리고 여러 번의 무작위로 돌려 결과가 같은지 비교하라고 권합니다. 무작위는 `+verilator+rand+reset+2 +verilator+seed+7`처럼 줍니다. 한 번으로는 부족합니다. 리셋이 빠진 `noreset`은 seed 1에서 assertion에 걸리지만 7에서는 통과합니다. `done`이 마침 0으로 시작했기 때문입니다. 실패를 다시 만들 수 있게 seed 번호를 기록해 둡니다. 이 옵션들은 `main()`이 `commandArgs()`를 불러야 전달됩니다.

Verilator는 assertion과 기능 커버리지(covergroup)를 일부만 지원하므로, 복잡한 문법은 쓰는 버전에서 먼저 돌려 봅니다. 5.054에서는 coverpoint 하나를 둔 covergroup을 `--coverage-user`로 빌드해 돌리고, `verilator_coverage coverage.dat`로 채운 비율을 볼 수 있었습니다.

## RTL 안에 `#5`가 있으면

클록을 SystemVerilog로 만드는 테스트벤치도 많습니다. `always #5 clk = ~clk;`처럼 지연을 적은 코드입니다. 이런 파일을 그냥 넘기면 빌드가 멈춥니다.

```text
%Error-NEEDTIMINGOPT: tdelay.sv:4:10: Use --timing or --no-timing to specify how delays should be handled
```

지연을 지키려면 `--timing`을 주고, C++20 코루틴을 지원하는 컴파일러로 빌드합니다. `--no-timing`은 지연을 무시하므로, 위의 클록이라면 C++에서 직접 움직여야 합니다. `--timing`에서는 다음에 일이 생길 시각을 회로가 알고 있습니다. 그래서 루프도 시간을 일정하게 올리지 않고 그 시각으로 건너뜁니다.

```cpp
while (!context->gotFinish()) {
    top->eval();
    if (!top->eventsPending()) break;       // no delay is waiting
    context->time(top->nextTimeSlot());     // jump to the next event
}
```

[예제](#나머지-파일)는 5 ns마다 클록을 뒤집고 100 ns에 끝납니다. `eval()`은 21번 불렸습니다. 시작할 때 한 번과 5 ns마다 한 번씩 스무 번입니다. C++ 코드가 전혀 필요 없는 테스트벤치라면 `verilator --binary`가 이런 루프까지 만들어 줍니다.

새로 만드는 드라이버 시험대라면 C++가 클록을 쥐는 앞의 방식으로 시작합니다. 드라이버의 레지스터 접근과 사이클의 관계가 코드에 그대로 보이기 때문입니다. `--timing`은 지연이 든 기존 테스트벤치나 모델을 가져와야 할 때 씁니다.

## Waveform — VCD vs FST

값이 틀렸을 때 언제부터 틀렸는지는 파형(waveform)에서 봅니다. 파형을 남기려면 세 가지가 모두 필요합니다. 빌드에 `--trace`를 주고, `traceEverOn(true)`를 부르고, `main.cpp`처럼 `open()`, `dump()`, `close()`를 부릅니다. 앞에서 만든 `wave.vcd`를 GTKWave 같은 뷰어로 열거나, 글자로 된 파일이므로 그대로 읽어도 됩니다.

```text
#25
b101 #
b101 $
1%
b101 *
```

시각 25에 `load`(`#`)와 `count`(`$`)가 5가 되고 `clk`(`%`)가 1이 됐다는 뜻입니다. 파일 앞부분에 어떤 기호가 어떤 신호인지 적혀 있습니다. 마지막 줄의 `*`는 `rdata`입니다. 앞의 버그에서 드라이버가 `DONE`으로 잘못 읽은 5가 이것입니다.

VCD(Value Change Dump)는 이렇게 읽기 쉬운 대신 큽니다. FST(Fast Signal Trace)는 같은 내용을 압축한 형식입니다. 32비트 카운터를 100만 사이클 돌려 비교했습니다. Apple M2 Pro에서 Verilator와 C++ 컴파일러 모두 `-O3`로 빌드해 다섯 번씩 쟀고, 다른 작업이 함께 도는 컴퓨터였습니다.

| 파형 | 1초에 돈 사이클(가장 느림~가장 빠름) | 파일 크기 |
|---|---|---|
| 없음 | 2,287만~2,383만 | — |
| VCD | 562만~653만 | 46,729,578바이트 |
| FST | 508만~528만 | 5,010,354바이트 |

파형을 켜면 이 카운터는 네 배쯤 느려집니다. FST는 파일을 9분의 1로 줄였지만 이 측정에서는 VCD보다 조금 느렸습니다. 파형을 끈 것과의 차이에 비하면 둘의 차이는 작으므로, 형식은 속도가 아니라 파일 크기로 고릅니다. 신호가 몇 개뿐인 회로의 값이라 큰 설계의 비율은 직접 재야 합니다. 평소에는 파형 없이 돌리고, 실패한 시험만 파형을 켜서 다시 돌립니다. 짧은 시험은 VCD로 충분하고, 파일이 부담스러워지면 FST로 바꿉니다. 기록할 양을 줄이려면 `dump()`를 문제가 난 시각 근처에서만 부르거나, `dut->trace(trace.get(), 99)`의 99를 줄여 위쪽 계층의 신호만 남깁니다.

FST로 바꿀 때는 `--trace-fst`를 주고, 헤더를 `verilated_fst_c.h`로, 클래스를 `VerilatedFstC`로 바꿉니다. Homebrew로 설치한 macOS에서는 `lz4.h`를 찾지 못해 빌드가 멈추므로 경로를 함께 줍니다.

```bash
verilator --cc --exe --build -O3 -CFLAGS -O3 --trace-fst --Mdir fst \
  -CFLAGS -I/opt/homebrew/include -LDFLAGS "-L/opt/homebrew/lib -llz4" \
  counter.sv bench.cpp
```

## 막혔을 때

이 장에서 만난 증상과 함께, 하네스를 처음 만들 때 빠뜨리기 쉬운 것을 모았습니다.

| 메시지나 증상 | 원인과 할 일 |
|---|---|
| 드라이버가 직전 레지스터의 값을 읽음 | 주소를 바꾼 뒤 `eval()`을 부르지 않음 |
| 레지스터 값이 전혀 바뀌지 않음 | `clk`를 0과 1로 번갈아 두고 그때마다 `eval()`을 부르는지 확인 |
| `previous dump at t=0, requesting t=0, dump call ignored` | `timeInc()`를 부르지 않아 첫 기록만 남음 |
| 파형 파일이 없음 | `--trace`, `traceEverOn(true)`, `open()` 가운데 빠진 것이 있는지 확인 |
| `NEEDTIMINGOPT` | RTL에 지연이 있음. `--timing`이나 `--no-timing`을 고름 |
| `'lz4.h' file not found` | FST 빌드에 lz4 경로가 없음 |
| 결과는 맞는데 끝날 때 `mutex lock failed` | 파형 객체가 `main()`이 끝난 뒤에 지워짐. `main()` 안에서 `trace`부터 지움 |
| `bad/deleted VerilatedContext pointer` | 모델보다 `VerilatedContext`를 먼저 지움 |
| 시뮬레이션은 통과하는데 보드에서 처음 값이 이상함 | `+verilator+rand+reset+1`과 무작위로 다시 돌림 |

CI에서도 같은 명령을 돌리고 실행 파일의 종료 코드를 봅니다. 배포판마다 Verilator 버전이 달라서 결과가 달라질 수 있으니 실행 환경의 버전을 고정합니다. 설정 파일은 [8장](/blog/tools/emulation/driver-cosim/chapter08-end-to-end#ci에-올리기)에 있습니다.

## 정리

- Verilator는 RTL 모듈을 C++ 클래스로 바꿉니다. 포트는 변수가 되고, `eval()`을 불러야 회로가 계산됩니다.
- 한 사이클은 클록을 내린 `eval()`과 올린 `eval()` 두 번입니다. 입력을 바꾸고 바로 출력을 읽으려면 그 사이에도 `eval()`이 필요합니다.
- 완료를 기다리는 드라이버는 C++에서 부르고, DPI-C는 회로에서 생긴 일을 알릴 때 씁니다.
- 초기화하지 않은 레지스터는 0으로 시작해 버그를 가립니다. 시작값을 1과 무작위로 바꿔 돌립니다.

## 다음 장 예고

[다음 장](/blog/tools/emulation/driver-cosim/chapter04-cocotb)에서는 `main.cpp`의 자리를 Python이 맡습니다. cocotb로 시험을 쓰고 C 드라이버를 붙인 뒤, 틀린 드라이버가 통과하는 경우를 찾습니다.

## 나머지 파일

`timer.sv`, `timer_drv.c`, `main.cpp`, `build.sh`, `irq_watch.sv`는 본문에 있습니다. `timer_drv.h`를 더하면 타이머 예제가 모두 갖춰집니다.

```c title="timer_drv.h"
#pragma once
#include <stdint.h>
#ifdef __cplusplus
extern "C" {
#endif
uint32_t reg_read(uint32_t addr);              /* the harness provides these two */
void     reg_write(uint32_t addr, uint32_t value);
int timer_wait(uint32_t ticks);                /* returns the number of polls */
#ifdef __cplusplus
}
#endif
```

<details>
<summary>지연 예제와 파형 속도 측정</summary>

지연 예제는 `verilator --cc --exe --build --timing tdelay.sv tmain.cpp`로 빌드해 `./obj_dir/Vtdelay`로 돌립니다.

```systemverilog title="tdelay.sv"
`timescale 1ns/1ps
module tdelay;
  logic clk = 0;
  always #5 clk = ~clk;
  int edges = 0;
  always @(posedge clk) edges++;
  initial begin
    #100;
    $display("[%0t] edges=%0d", $time, edges);
    $finish;
  end
endmodule
```

```cpp title="tmain.cpp"
#include "Vtdelay.h"
#include "verilated.h"
#include <cstdio>
#include <memory>

int main() {
    auto context = std::make_unique<VerilatedContext>();
    auto top = std::make_unique<Vtdelay>(context.get());
    int evals = 0;
    while (!context->gotFinish()) {
        top->eval(); ++evals;
        if (!top->eventsPending()) break;
        context->time(top->nextTimeSlot());
    }
    std::printf("evals=%d time=%llu\n", evals, (unsigned long long)context->time());
    top->final();
}
```

속도 측정은 `verilator --cc --exe --build -O3 -CFLAGS -O3 --Mdir none counter.sv bench.cpp`로 빌드해 `./none/Vcounter`로 돌립니다. VCD는 여기에 `--trace`를 더하고, FST는 본문의 명령을 씁니다.

```systemverilog title="counter.sv"
module counter (input logic clk, rst, output logic [31:0] count);
  always_ff @(posedge clk)
    if (rst) count <= 0;
    else     count <= count + 1;
endmodule
```

```cpp title="bench.cpp"
#include "Vcounter.h"
#include "verilated.h"
#include <chrono>
#include <cstdio>
#include <memory>
#if VM_TRACE_FST
#include "verilated_fst_c.h"
using Trace = VerilatedFstC;
#elif VM_TRACE_VCD
#include "verilated_vcd_c.h"
using Trace = VerilatedVcdC;
#endif

int main() {
    auto context = std::make_unique<VerilatedContext>();
    context->traceEverOn(true);
    auto dut = std::make_unique<Vcounter>(context.get());
#if VM_TRACE
    Trace trace;
    dut->trace(&trace, 8);
    trace.open("bench.out");
#endif
    dut->rst = 0;
    const int cycles = 1'000'000;
    auto begin = std::chrono::steady_clock::now();
    for (int i = 0; i < 2 * cycles; ++i) {
        dut->clk = i & 1;
        context->timeInc(5);
        dut->eval();
#if VM_TRACE
        trace.dump(context->time());
#endif
    }
#if VM_TRACE
    trace.close();
#endif
    std::chrono::duration<double> spent = std::chrono::steady_clock::now() - begin;
    std::printf("%.2f Mcycle/s count=%u\n", cycles / spent.count() / 1e6, dut->count);
}
```

</details>

## 1차 자료와 실행 환경

- [Connecting to Verilated Models](https://github.com/verilator/verilator/blob/v5.054/docs/guide/connecting.rst): `eval()`의 계산 순서, `eventsPending()`과 `nextTimeSlot()`, DPI
- [Input Languages](https://github.com/verilator/verilator/blob/v5.054/docs/guide/languages.rst): `--timing`, 0과 1만 다루는 방식, assertion과 커버리지의 지원 범위
- [Simulation Runtime Arguments](https://github.com/verilator/verilator/blob/v5.054/docs/guide/exe_sim.rst): `+verilator+rand+reset`과 seed
- [Verilator Arguments](https://github.com/verilator/verilator/blob/v5.054/docs/guide/exe_verilator.rst): 빌드 옵션. 5.036부터 `--trace-vcd`가 `--trace`를 대신하고 5.038부터 `--assert`가 기본으로 켜지지만, `build.sh`에는 이전 판에서도 통하는 옵션을 적었습니다
- [Verilator README](https://github.com/verilator/verilator/blob/v5.054/README.rst): 라이선스는 `LGPL-3.0-only OR Artistic-2.0`

모든 출력은 macOS 27.2.1(Apple M2 Pro)의 Homebrew Verilator 5.054에서 얻었습니다. Linux에서는 돌리지 않았습니다.

## 관련 항목

- [Ch 2: SystemVerilog DPI-C 기초](/blog/tools/emulation/driver-cosim/chapter02-dpi-c-basics): `import`와 `export`의 규칙, 자료형이 C로 어떻게 넘어가는지
- [Ch 6: C로 구현하는 Bus Functional Model](/blog/tools/emulation/driver-cosim/chapter06-bfm): `reg_read()`와 `reg_write()`를 AXI 버스로 바꾸는 방법
- [Ch 8: End-to-End Driver + RTL Co-simulation](/blog/tools/emulation/driver-cosim/chapter08-end-to-end): Linux 드라이버와 인터럽트까지 붙인 시험대
- [Ch 1: Pre-Silicon Driver Verification](/blog/tools/emulation/driver-cosim/chapter01-why-cosim): 같은 드라이버를 기능 모델과 RTL에 붙여 어떤 버그가 어디서 잡히는지 비교
