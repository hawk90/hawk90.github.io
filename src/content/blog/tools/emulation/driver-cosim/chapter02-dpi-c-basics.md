---
title: "SystemVerilog DPI-C 기초 — C와 RTL을 잇는 표준 인터페이스"
slug: "tools/emulation/driver-cosim/chapter02-dpi-c-basics"
date: 2026-05-22T09:02:00
description: "SystemVerilog 테스트벤치에서 C 드라이버를 부르자 시뮬레이션이 12 ns에서 멈췄습니다. DPI-C 호출이 시간을 쓰지 않는다는 규칙에서 출발해 드라이버를 나누는 법, context, 자료형 대응, 주소가 값으로 찍히는 선언 실수를 Verilator로 확인합니다."
series: "Driver-RTL Co-simulation"
seriesOrder: 2
tags: [dpi-c, systemverilog, import-dpi, export-dpi, ffi]
draft: false
topics: ["tools", "tools/emulation"]
---

팀에 이미 SystemVerilog(SV)로 짠 테스트벤치가 있습니다. 클록도 회로도 그 안에 있으니, 보드에서 쓰던 C 드라이버만 불러서 돌려 보고 싶습니다. 드라이버는 흔한 모양입니다. 시작 명령을 쓰고, 끝날 때까지 상태를 읽고, 결과를 가져옵니다.

붙여서 돌리니 시뮬레이션이 끝나지 않습니다. CPU는 100%로 도는데 시뮬레이션 시각은 12 ns에서 한 걸음도 나가지 않습니다. 드라이버도 회로도 고장 나지 않았습니다. 둘을 잇는 방법의 규칙을 어긴 것입니다.

그 방법이 **DPI-C**(Direct Programming Interface for C)입니다. SystemVerilog 표준인 IEEE 1800에 들어 있고, SV와 C가 서로의 함수를 부르게 합니다. 이 글은 멈춘 시뮬레이션을 고치면서 꼭 알아야 할 규칙 네 가지를 확인합니다. 모든 결과는 Verilator 5.054에서 얻었습니다.

[1장](/blog/tools/emulation/driver-cosim/chapter01-why-cosim)에서는 C++가 회로의 핀을 직접 움직였습니다. 여기서는 반대로 SV가 주인이고 C가 불려 갑니다.

## 회로, 테스트벤치, 드라이버

회로는 256비트 블록에 든 32비트 word 여덟 개를 클록마다 하나씩 더합니다. 다 더하면 `done`이 1이 됩니다.

```systemverilog title="adder.sv"
// adder.sv - add the eight words of a block, one word per clock
module adder (
  input  logic         clk, start,
  input  logic [255:0] block,
  output logic [31:0]  sum,
  output logic         done = 0
);
  logic [255:0] left;
  logic [3:0]   count = 0;

  always_ff @(posedge clk)
    if (start) begin
      left <= block; sum <= 0; count <= 8; done <= 0;
    end else if (count != 0) begin
      sum   <= sum + left[31:0];
      left  <= left >> 32;
      count <= count - 1;
      if (count == 1) done <= 1;
    end
endmodule
```

테스트벤치입니다. 두 언어가 만나는 곳은 위쪽의 선언 일곱 줄입니다. C에 없는 기호는 네 가지만 알면 됩니다. `#5`는 시뮬레이션 시간을 5 ns 보내고, `@(posedge clk)`는 클록이 0에서 1로 오를 때까지 기다립니다. `<=`는 클록에 맞춰 값을 한꺼번에 바꾸는 대입이고, `adder dut (.*)`는 이름이 같은 신호끼리 이어 회로 하나를 놓습니다.

```systemverilog title="tb.sv"
`timescale 1ns/1ns
module tb;
  import "DPI-C" context function int  drv_run(input bit [255:0] block);
  import "DPI-C" context function void drv_start(input bit [255:0] block);
  import "DPI-C" context function int  drv_finish();
  export "DPI-C" function dev_start;
  export "DPI-C" function dev_done;
  export "DPI-C" function dev_sum;
  export "DPI-C" function dev_time;

  logic         clk = 0, start = 0, done;
  logic [255:0] block;
  logic [31:0]  sum;
  adder dut (.*);
  always #5 clk = ~clk;
  always @(negedge clk) start = 0;       // one clock is enough to start

  function void dev_start(input bit [255:0] value);
    block = value; start = 1;
  endfunction
  function int dev_done(); return {31'b0, done}; endfunction
  function int dev_sum();  return sum;           endfunction
  function longint dev_time(); return $time;     endfunction

  localparam bit [255:0] DATA =
    256'h00000008_00000007_00000006_00000005_00000004_00000003_00000002_00000001;

  initial begin
    #12;
`ifdef WAIT_IN_C
    $display("[%0t] result %0d", $time, drv_run(DATA));
`else
    drv_start(DATA);
    @(posedge done);
    $display("[%0t] result %0d", $time, drv_finish());
`endif
    $finish;
  end
endmodule
```

- `import "DPI-C"`는 **SV가 부를 C 함수**입니다. 이름과 인자를 SV 쪽 문법으로 적습니다.
- `export "DPI-C"`는 **C가 부를 SV 함수**입니다. 본문은 같은 모듈 안에 있습니다. 여기서는 드라이버의 레지스터 접근 자리에 이 함수들이 들어갑니다.
- `context`는 C 함수가 안에서 export한 함수를 다시 부를 때 필요합니다. 아래에서 빼 봅니다.

드라이버입니다. `drv_run()`이 보드에서 쓰던 모양이고, 나머지 둘은 뒤에서 씁니다.

```c title="drv.c"
#include "Vtb__Dpi.h"
#include <stdint.h>
#include <stdio.h>

static uint32_t expected;

/* The model: the same sum, computed at once. */
static uint32_t model_sum(const svBitVecVal *words)
{
    uint32_t sum = 0;
    for (int i = 0; i < 8; i++)
        sum += words[i];
    return sum;
}

void drv_start(const svBitVecVal *block)
{
    expected = model_sum(block);
    dev_start(block);
    printf("[%lld] C: started, expect %u\n", dev_time(), expected);
}

int drv_finish(void)
{
    uint32_t sum = (uint32_t)dev_sum();
    printf("[%lld] C: finished, %s\n", dev_time(), sum == expected ? "match" : "MISMATCH");
    return (int)sum;
}

/* The driver as it was written for the board: start, wait, read. */
int drv_run(const svBitVecVal *block)
{
    long polls = 0;

    drv_start(block);
    while (!dev_done())
        if (++polls == 100000000) {
            printf("[%lld] C: still not done after %ld polls\n", dev_time(), polls);
            return -1;
        }
    return drv_finish();
}
```

`Vtb__Dpi.h`는 Verilator가 `tb.sv`의 선언을 읽고 만드는 헤더입니다. 무한히 도는 것을 보여 주려고 `drv_run()`에 1억 번의 한도를 넣었습니다. 한도가 없는 드라이버라면 여기서 돌아오지 않습니다.

## 규칙 1. C가 도는 동안 시뮬레이션 시간은 멈춘다

드라이버를 그대로 부르는 쪽으로 빌드합니다.

```bash
verilator --binary -j 2 --timing --top-module tb --Mdir hang -DWAIT_IN_C tb.sv adder.sv drv.c
./hang/Vtb
```

```text
[12] C: started, expect 36
[12] C: still not done after 100000000 polls
[12] result -1
```

대괄호 안은 시뮬레이션 시각(ns)입니다. 1억 번을 읽는 동안 시각은 12 그대로입니다. **`import … function`으로 부른 C 함수는 시간을 쓰지 않습니다.** 함수가 돌아올 때까지 시뮬레이터는 다음 일을 하지 못하고, 그 "다음 일"에 클록을 올리는 것도 들어 있습니다. 클록이 안 올라가니 회로는 더하지 못하고, `done`은 영원히 0입니다.

C 쪽에서 오래 걸리게 해도 소용없습니다. `sleep(1)`은 내 PC의 시간을 1초 쓸 뿐 시뮬레이션 시각은 바꾸지 않습니다.

![위는 C 함수가 done을 계속 읽는 동안 회로가 12 ns에 멈춰 끝나지 않는 경우. 아래는 drv_start()가 12 ns에 돌아간 뒤 회로가 클록 여덟 번 동안 계산하고, 95 ns에 drv_finish()가 불리는 경우.](/images/blog/driver-cosim/diagrams/ch02-time-stands-still.svg)

### 기다리는 자리에서 나눈다

고치는 방법은 기다리는 일을 C에서 빼는 것입니다. `drv_start()`는 시작시키고 바로 돌아갑니다. 기다림은 시간을 움직일 수 있는 SV가 맡고, `done`이 오르면 `drv_finish()`를 부릅니다. `tb.sv`의 `else` 쪽이 이 모양입니다.

```bash
verilator --binary -j 2 --timing --top-module tb --Mdir good tb.sv adder.sv drv.c
./good/Vtb
```

```text
[12] C: started, expect 36
[95] C: finished, match
[95] result 36
```

12 ns에 시작해 15 ns의 클록에 회로가 블록을 받았고, 25 ns부터 여덟 번 더해 95 ns에 끝났습니다. 1부터 8까지의 합 36도 맞습니다.

인터럽트로 도는 드라이버라면 이미 이렇게 나뉘어 있습니다. 시작 함수와 인터럽트 핸들러가 `drv_start()`와 `drv_finish()` 자리에 그대로 들어갑니다. `while`로 기다리는 드라이버라면 Verilator에서는 셋 중에서 고릅니다.

| 드라이버의 모양 | 방법 | 대가 |
|------|------|------|
| 기다리는 곳이 한두 군데 | 이 글처럼 그 자리에서 함수를 나눔 | 보드용과 구조가 달라짐 |
| 기다리는 곳이 많고 고치고 싶지 않음 | C++가 클록을 쥐고, 레지스터를 읽을 때마다 한 사이클을 돌림([3장](/blog/tools/emulation/driver-cosim/chapter03-verilator#하네스-클록을-쥔-c-코드)) | SV 테스트벤치가 주인이 아니게 됨 |
| 기다리지 않고 계산만 함 | 그대로 부름 | 없음 |

셋째가 DPI-C에 가장 잘 맞는 일입니다. `drv.c`의 `model_sum()`이 그 예로, 회로가 여덟 클록에 걸쳐 내는 답을 C가 한 번에 계산해 비교 기준을 만듭니다.

### 두 번째 작업에서만 틀리는 기다림

기다리는 줄을 `wait (done);`으로 쓰고 싶을 수 있습니다. 첫 작업에서는 똑같이 돕니다. `$finish` 앞에 두 번째 작업을 더하면 달라집니다. 값을 한 칸씩 민 블록이라 합은 28입니다.

```systemverilog
    #18 drv_start(DATA << 32);
    wait (done);
    $display("[%0t] result %0d", $time, drv_finish());
```

```text
[95] result 36
[113] C: started, expect 28
[113] C: finished, MISMATCH
[113] result 36
```

`done`은 앞 작업에서 켜진 채 남아 있고, 다음 클록이 와야 지워집니다. `wait (done)`은 이미 1이므로 그 자리에서 지나가 앞 작업의 답을 읽었습니다. 두 곳 모두 `@(posedge done);`으로 두면 0에서 1로 바뀌는 순간을 기다리므로 두 번째도 195 ns에 28로 맞았습니다. 시험은 **같은 작업을 두 번 이어서** 돌려야 이런 것이 보입니다.

## 규칙 2. Verilator에서는 C가 부르는 SV도 기다리지 못한다

"그러면 클록을 기다리는 SV task를 만들어 C에서 부르면 되지 않을까?" 자연스러운 생각입니다. SV에서 `function`은 시간을 쓸 수 없지만, `task`는 `@`나 `#`로 기다릴 수 있기 때문입니다.

```systemverilog
export "DPI-C" task dev_wait_clock;

task dev_wait_clock();
  @(posedge clk);
endtask
```

Verilator는 빌드에서 거절합니다.

```text
%Error-UNSUPPORTED: task.sv:27:5: Unsupported: Timing controls inside DPI-exported tasks
```

이것은 DPI-C가 아니라 Verilator 5.054의 제한입니다. DPI-C에서는 C가 부른 SV task가 클록을 기다릴 수 있고, 그동안 C 코드도 멈춰 있습니다([Sutherland, SNUG 2004](https://rfsoc.mit.edu/6S965/_static/F24/lectures/2004-SNUG-paper_Verilog_PLI_versus_SystemVerilog_DPI.pdf) 6절). 이때는 C 함수도 `import "DPI-C" context task`로 선언합니다. 이를 지원하는 시뮬레이터라면 드라이버를 나누지 않고, `while` 안에서 한 클록을 기다리는 task를 부르면 됩니다. 쓰는 제품의 문서에서 "DPI export task"를 찾아 확인합니다. Verilator에서도 돌려야 하는 코드라면 export는 시간을 쓰지 않는 `function`으로 둡니다.

DPI-C 자체를 모르는 도구도 있습니다. Icarus Verilog 13.0은 `import "DPI-C"` 줄에서 `syntax error`를 내고 끝납니다.

## 규칙 3. export를 부를 C 함수에는 `context`를 붙인다

`tb.sv`의 `drv_start` 선언에서 `context` 한 단어를 지우고 돌립니다. 빌드는 됩니다.

```text
%Error: unknown:0: Testbench C called 'dev_start' but scope wasn't set, perhaps due to dpi import call without 'context', or missing svSetScope (IEEE 1800-2023 35.5.3)
Aborting...
```

같은 모듈이 여러 개 들어 있는 설계를 생각하면 이유가 보입니다. C가 `dev_start()`를 불렀을 때 **어느 모듈의** `dev_start`인지 정해져 있어야 합니다. 그 위치를 scope라고 합니다. `context`를 붙인 import는 자기가 선언된 모듈을 scope로 넘겨주므로, C는 그 모듈의 함수를 부르게 됩니다.

C++의 `main()`처럼 SV가 부르지 않은 코드에서 export 함수를 부를 때도 같은 오류가 납니다. 그때는 `svSetScope()`로 직접 정합니다.

반대쪽 선언이 `pure`입니다. 결과가 인자로만 정해지고 다른 것을 건드리지 않는다는 약속입니다. 여러 스레드로 도는 `--threads` 빌드에서 Verilator는 `pure`인 함수만 동시에 불러도 안전하다고 봅니다. 파일에 쓰거나 전역 변수를 고치는 함수에는 붙이지 않습니다.

## 규칙 4. 자료형은 생성된 헤더에 맞춘다

SV와 C의 자료형이 어떻게 이어지는지는 외우지 않아도 됩니다. 생성된 헤더가 답을 줍니다. `good/Vtb__Dpi.h`의 앞부분입니다.

```text
extern int dev_done();
extern void dev_start(const svBitVecVal* value);
extern int dev_sum();
extern long long dev_time();
```

이 헤더를 C 파일에 넣지 않으면 어떻게 되는지 봅니다. 32비트 값 둘을 C에 넘기는데, 하나는 `bit [31:0]`이고 하나는 `int`입니다.

```systemverilog title="width.sv"
module width;
  import "DPI-C" function void show(input bit [31:0] a, input int b);
  initial begin show(32'd100, 32'd100); $finish; end
endmodule
```

```c title="show_bad.c"
#include <stdint.h>
#include <stdio.h>
void show(uint32_t a, uint32_t b) { printf("a=%u b=%u\n", a, b); }
```

```bash
cc -Wall -Wextra -c show_bad.c -o show_bad.o
verilator --binary -j 2 --top-module width --Mdir bad width.sv "$PWD/show_bad.o"
./bad/Vwidth
```

```text
a=1794138108 b=100
```

경고도 오류도 없이 `a`에 엉뚱한 수가 나왔고, 다시 돌리면 또 다른 수가 나옵니다. 둘 다 32비트지만 SV에서 `int`는 값으로 넘어가고, `[31:0]`처럼 폭을 적은 벡터는 **포인터로** 넘어갑니다. C는 주소를 숫자로 읽은 것입니다.

C 파일 첫 줄에 `#include "Vwidth__Dpi.h"`를 넣고, 헤더가 있는 두 디렉터리를 알려 주며 다시 컴파일합니다. 앞의 빌드가 `bad/`에 헤더를 만들어 두었습니다.

```bash
cc -Wall -Wextra -Ibad -I"$(verilator --getenv VERILATOR_ROOT)/include/vltstd" -c show_bad.c -o show_bad.o
```

이번에는 컴파일러가 잡아냅니다.

```text
show_bad.c:4:6: error: conflicting types for 'show'
```

고치는 방법은 둘입니다. 32비트 값이면 SV 쪽을 `int`나 `int unsigned`로 선언합니다. 벡터로 두어야 하면 C 쪽을 `const svBitVecVal *a`로 받아 `*a`를 읽습니다. 어느 쪽이든 **DPI 함수를 정의하는 C 파일은 모두 생성된 헤더를 포함합니다.**

자주 쓰는 자료형입니다. 오른쪽은 Verilator가 만든 헤더에서 옮겼습니다.

| SV 인자 | C 인자 | 주의할 것 |
|------|------|------|
| `input byte`, `shortint`, `int`, `longint` | `char`, `short`, `int`, `long long` | SV에서는 모두 부호가 있음. C의 `char`에 부호가 없는 PC(arm64 Linux 등)에서는 `(signed char)`로 바꿔 읽음. `int unsigned`는 `unsigned int` |
| `input bit`, `logic` (1비트) | `svBit`, `svLogic` | `uint8_t`와 같음 |
| `input bit [N:0]` | `const svBitVecVal*` | 폭이 32비트 이하여도 포인터 |
| `input logic [N:0]` | `const svLogicVecVal*` | X(정해지지 않은 값)와 Z(아무도 신호를 내지 않음)까지 담으려고 32비트마다 `aval`, `bval` 두 칸 |
| `input real`, `shortreal` | `double`, `double` | Verilator는 경고를 내고 `shortreal`을 `double`로 바꿈 |
| `input string` | `const char*` | C가 돌려주는 문자열은 지역 배열이면 안 됨 |
| `input int v[]` | `const svOpenArrayHandle` | 포인터가 아님. [7장](/blog/tools/emulation/driver-cosim/chapter07-uvm-c-model)에서 다룸 |
| `output int` | `int*` | C가 채워서 돌려줌 |

`aval`과 `bval`은 비트마다 한 쌍입니다. `bval`이 0이면 `aval`이 그 비트의 값이고, `bval`이 1이면 X나 Z입니다. `aval`만 읽는 C 코드는 X를 1로, Z를 0으로 받아들입니다.

### 긴 벡터에서 바이트 꺼내기

256비트 벡터는 32비트 word 여덟 개로 옵니다. `words[0]`이 맨 아래 32비트입니다. SV 코드에서는 큰 자리가 왼쪽에 적히므로 순서가 뒤집혀 보입니다. 아래는 `256'h01234567…CCDDEEFF`를 넘긴 경우입니다.

![256비트 벡터가 왼쪽 bit 255부터 words[7], words[6] 순서로 놓이고 오른쪽 끝 bit 0 쪽이 words[0]이다. words[0]의 값 0xccddeeff를 펼치면 가장 아래 byte 0이 0xff, byte 3이 0xcc다.](/images/blog/driver-cosim/diagrams/ch02-packed-words.svg)

드라이버가 바이트 버퍼를 원한다면 변환 함수를 하나 둡니다. 포인터를 `uint8_t *`로 바꿔 읽으면 PC의 바이트 순서에 따라 결과가 달라지므로, shift로 꺼냅니다.

```c title="unpack-words.c"
#include <stddef.h>
#include <stdint.h>

/* Byte 0 is bits 7:0 of the vector, on any host. */
int unpack_words(const uint32_t words[8], int len, uint8_t out[32])
{
    if (words == NULL || out == NULL || len < 0 || len > 32)
        return 0;
    for (int i = 0; i < len; i++)
        out[i] = (uint8_t)(words[i / 4] >> (8 * (i % 4)));
    return 1;
}
```

SV에서 `input bit [255:0] data`로 선언해 넘기고, 받은 C 함수가 `unpack_words(data, 32, bytes)`를 부른 뒤 `data[0]`, `data[7]`과 바이트를 찍게 했습니다. 위의 벡터를 넘긴 결과입니다.

```text
words[0]=ccddeeff words[7]=01234567
bytes ff ee dd cc ... 01
```

폭이 32의 배수가 아니면 마지막 word의 윗비트는 쓰지 않는 자리입니다. word 수는 `svdpi.h`의 `SV_PACKED_DATA_NELEMS(폭)`으로 구합니다.

## 막혔을 때

| 증상 | 먼저 볼 것 | 고칠 곳 |
|------|------|------|
| 시뮬레이션 시각이 멈추고 CPU만 바쁨 | C 함수 안에 기다리는 루프가 있는가 | 기다리는 자리에서 나누거나 C++가 클록을 쥐게 함 |
| `scope wasn't set` | 그 C 함수의 import에 `context`가 있는가 | `context`를 붙임. SV가 부른 코드가 아니면 `svSetScope()` |
| 값이 돌릴 때마다 다른 큰 수 | SV 쪽이 `[N:0]` 벡터인가 | 생성된 헤더를 포함하고 포인터로 받음 |
| 음수가 나옴 | SV 쪽이 `int`인가 | `int unsigned`로 선언하거나 C에서 `uint32_t`로 바꿈 |
| `Timing controls inside DPI-exported tasks` | export한 task에 `@`나 `#`가 있는가 | 시간을 쓰지 않는 function으로 바꿈 |
| 첫 작업은 맞고 다음 작업부터 틀림 | 앞 작업의 `done`이 남아 있는가 | 바뀌는 순간을 기다림 |

DPI 함수는 시뮬레이터를 돌리는 스레드에서만 부릅니다. 소켓이나 GUI 때문에 다른 스레드가 필요하면, 그 스레드는 요청을 큐에 넣기만 하고 SV가 부른 C 함수가 꺼내 처리합니다.

## 정리

- `function`으로 import한 C 함수는 시뮬레이션 시간을 쓰지 않습니다. 그 안에서 회로를 기다리면 끝나지 않습니다.
- 기다리는 드라이버는 시작과 마무리로 나누고, 기다림은 SV에 맡깁니다. 나누기 어려우면 C++가 클록을 쥐는 방식으로 갑니다.
- C가 다시 SV 함수를 부르면 `context`가 필요합니다.
- 폭을 적은 벡터는 32비트여도 포인터입니다. 생성된 헤더를 포함해야 컴파일러가 실수를 잡습니다.
- 같은 작업을 두 번 이어서 돌려, 앞 작업의 상태가 남아 있는지 확인합니다.

## 다음 장 예고

다음 장은 표의 둘째 방법입니다. **Verilator**가 회로를 C++ 클래스로 바꿔 주면, 드라이버의 `while` 문이 클록을 움직이게 만들 수 있습니다. 드라이버를 나누지 않고 그대로 돌리는 방법입니다.

## 1차 자료와 실행 환경

- Verilator 5.054: [`docs/guide/connecting.rst`](https://github.com/verilator/verilator/blob/v5.054/docs/guide/connecting.rst)의 DPI Context Functions, [`docs/guide/exe_verilator.rst`](https://github.com/verilator/verilator/blob/v5.054/docs/guide/exe_verilator.rst)의 `--threads-dpi`, [`src/V3Timing.cpp`](https://github.com/verilator/verilator/blob/v5.054/src/V3Timing.cpp#L954)의 export task 제한
- Verilator 5.054가 배포하는 `include/vltstd/svdpi.h`(IEEE 1800-2023 Annex I)와 `vpi_user.h`(Annex K): 자료형, scope, `aval`과 `bval`의 뜻

macOS(Apple Silicon)의 Verilator 5.054, Icarus Verilog 13.0, Apple clang으로 돌렸습니다. `drv.c`는 Verilator가 만든 Makefile이 C++로 컴파일합니다. C로 컴파일해야 하는 드라이버는 [3장](/blog/tools/emulation/driver-cosim/chapter03-verilator)의 `build.sh`처럼 `cc -c`로 먼저 만들어 `.o`를 넘깁니다.

## 관련 항목

- [Ch 1: Pre-Silicon Driver Verification](/blog/tools/emulation/driver-cosim/chapter01-why-cosim) — 드라이버를 회로에 붙이면 무엇이 더 보이는지
- [Ch 7: UVM + C Reference Model](/blog/tools/emulation/driver-cosim/chapter07-uvm-c-model) — C로 만든 비교 기준을 길이가 변하는 배열로 부르는 예
- [Ch 8: End-to-End](/blog/tools/emulation/driver-cosim/chapter08-end-to-end#핸들러는-언제-부르나) — 인터럽트 핸들러를 부르는 때
