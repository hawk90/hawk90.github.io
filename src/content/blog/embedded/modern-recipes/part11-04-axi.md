---
title: "AXI 인터페이스 — AXI4·AXI4-Lite·AXI-Stream 비교"
slug: "embedded/modern-recipes/part11-04-axi"
date: 2026-04-20T09:03:00
description: "시뮬레이션은 통과했는데 보드에서 버스가 멈춘 상황을 Icarus Verilog로 재현하고, 신호 여섯 개로 어느 쪽 잘못인지 가립니다. AXI4-Lite 레지스터 회로, 4 KB burst 분할, outstanding 계산, HLS pragma와 Zynq UltraScale+ 포트까지 이어집니다."
series: "Modern Embedded Recipes"
seriesOrder: 126
tags: [recipes, axi, axi-stream, amba, fpga]
topics: ["embedded"]
---

## 한 줄 요약

> **AXI의 모든 통로는 VALID와 READY 두 신호로 데이터를 주고받습니다.** 버스가 멈추면 어느 통로에서 누가 먼저 움직여야 하는지를 봅니다. 레지스터에는 AXI4-Lite, 메모리에는 AXI4, 끊임없이 흐르는 데이터에는 AXI-Stream을 씁니다.

## 어떤 상황에서 쓰나

FPGA 안에 레지스터에 값을 쓰는 회로(master)를 만들었습니다. 직접 만든 레지스터 블록(slave)과 이어 시뮬레이션하면 5 cycle 만에 끝납니다. 보드에서 다른 회사의 IP에 이었더니 첫 쓰기에서 멈춥니다. 오류도 나지 않습니다. **어느 쪽을 고쳐야 할까요?**

AXI(Advanced eXtensible Interface)는 Zynq 같은 SoC FPGA에서 Arm 코어가 있는 쪽(PS)과 FPGA 회로 쪽(PL)을 잇는 버스이기도 합니다. 그래서 PL에 회로를 만들면 거의 항상 만납니다. 이 글은 위의 멈춤을 재현해 규칙을 익힌 뒤, burst와 outstanding으로 속도를 내는 방법으로 넘어갑니다.

규칙은 AXI3, AXI4, AXI4-Lite를 한 권에 담은 [Arm IHI 0022E](https://documentation-service.arm.com/static/6425706579edab6d64fb6f54)를 따릅니다. Verilog는 Icarus Verilog 13.0, C는 Apple clang 21로 PC에서 실행했습니다. Vitis HLS(C++ 코드를 회로로 바꾸는 AMD 도구)의 코드는 UG1399 v2026.2의 문법에 맞춰 적었고 합성하지 않았습니다. 새 판의 규격은 master와 slave를 Manager와 Subordinate라고 부릅니다.

## 셋 가운데 무엇을 쓸까

| 종류 | 주소 | 한 요청에 보내는 양 | 쓰는 곳 |
|------|------|------|---------|
| AXI4-Lite | 있음 | 한 번. 폭은 32 또는 64비트 | 제어 레지스터 |
| AXI4 | 있음 | 연속으로 최대 256번 | DDR, DMA |
| AXI-Stream | 없음 | 정해진 끝이 없음. 필요하면 `TLAST`로 끝을 표시 | 영상, 패킷, 센서 값 |

고르는 기준은 두 가지입니다. 받는 쪽이 **주소를 알아야 하는가**, 그리고 **많이 옮기는가**입니다. 32비트 AXI4-Lite로 4 KB를 옮기면 요청이 1,024번 필요합니다. 설정값 몇 개에는 충분하고 프레임 버퍼에는 맞지 않습니다.

AXI4와 AXI4-Lite는 통로(channel)가 다섯 개입니다. 읽기에 둘, 쓰기에 셋입니다.

![AXI의 다섯 channel. 읽기는 주소 AR과 데이터 R, 쓰기는 주소 AW와 데이터 W와 응답 B를 쓴다. AR, AW, W는 master가 보내고 R과 B는 slave가 보낸다](/images/blog/modern-recipes/diagrams/part5-06-axi-channels.svg)

통로마다 보내는 쪽은 VALID를, 받는 쪽은 READY를 켭니다. 클록의 상승 에지에서 **둘 다 1이면 한 건이 넘어갑니다**. 이것이 handshake이고, 이렇게 넘어가는 한 건을 beat라고 합니다. 받는 쪽이 바쁘면 READY를 내려 기다리게 합니다. 지켜야 할 규칙은 둘입니다(A3.2.1, A3.3.1).

1. 보내는 쪽은 READY를 기다렸다가 VALID를 켜면 안 됩니다. 반대로 받는 쪽은 VALID를 보고 나서 READY를 켜도 됩니다.
2. 한 번 켠 VALID는 넘어갈 때까지 끄지 않고, 함께 보내는 값도 바꾸지 않습니다.

## 레지스터 블록 만들기

32비트 레지스터 네 개를 가진 AXI4-Lite slave입니다. 주소와 데이터가 다른 때에 와도 각각 받아 두었다가, 둘 다 모이면 씁니다. `WSTRB`는 네 바이트 가운데 무엇을 바꿀지 알려 주는 비트입니다.

```verilog title="axil_regs.v"
module axil_regs (
    input  wire        aclk, aresetn,
    input  wire [3:0]  s_awaddr,  input wire s_awvalid, output reg s_awready,
    input  wire [31:0] s_wdata,   input wire [3:0] s_wstrb,
    input  wire        s_wvalid,  output reg s_wready,
    output reg  [1:0]  s_bresp,   output reg s_bvalid,  input wire s_bready,
    input  wire [3:0]  s_araddr,  input wire s_arvalid, output reg s_arready,
    output reg  [31:0] s_rdata,   output reg [1:0] s_rresp,
    output reg         s_rvalid,  input wire s_rready
);
    reg [31:0] regs [0:3];
    reg [3:0]  awaddr_q;
    reg        aw_got, w_got;
    reg [31:0] wdata_q;
    reg [3:0]  wstrb_q;
    integer i;

    always @(posedge aclk) begin
        if (!aresetn) begin
            s_awready <= 1'b1; s_wready <= 1'b1; s_bvalid <= 1'b0; s_bresp <= 2'b00;
            aw_got <= 1'b0; w_got <= 1'b0;
            for (i = 0; i < 4; i = i + 1) regs[i] <= 32'h0;
        end else begin
            if (s_awvalid && s_awready) begin awaddr_q <= s_awaddr; aw_got <= 1'b1; s_awready <= 1'b0; end
            if (s_wvalid  && s_wready)  begin wdata_q <= s_wdata; wstrb_q <= s_wstrb; w_got <= 1'b1; s_wready <= 1'b0; end
            if (aw_got && w_got && !s_bvalid) begin
                for (i = 0; i < 4; i = i + 1)
                    if (wstrb_q[i]) regs[awaddr_q[3:2]][8*i +: 8] <= wdata_q[8*i +: 8];
                s_bvalid <= 1'b1; s_bresp <= 2'b00;   // OKAY
                aw_got <= 1'b0; w_got <= 1'b0;
            end
            if (s_bvalid && s_bready) begin s_bvalid <= 1'b0; s_awready <= 1'b1; s_wready <= 1'b1; end
        end
    end

    always @(posedge aclk) begin
        if (!aresetn) begin
            s_arready <= 1'b1; s_rvalid <= 1'b0; s_rresp <= 2'b00; s_rdata <= 32'h0;
        end else begin
            if (s_arvalid && s_arready) begin
                s_rdata <= regs[s_araddr[3:2]]; s_rresp <= 2'b00;
                s_rvalid <= 1'b1; s_arready <= 1'b0;
            end
            if (s_rvalid && s_rready) begin s_rvalid <= 1'b0; s_arready <= 1'b1; end
        end
    end
endmodule
```

주소를 데이터보다 3 cycle 먼저, 또는 늦게 보내고, 세 번째 쓰기는 `WSTRB`를 `0001`로 주었습니다. 응답을 받는 READY도 일부러 늦게 켭니다. 시험 회로 `tb_regs.v`는 [글 끝](#전체-코드)에 있습니다.

```bash
iverilog -g2012 -s tb -o regs tb_regs.v axil_regs.v && vvp -n regs
```

```text
0x0 = 0xdeadbeef
0x4 = 0x123456ff
0x8 = 0x00000000
```

`0x4`에는 `0x12345678`을 쓴 뒤 맨 아래 바이트만 `ff`로 덮었으므로 `0x123456ff`가 맞습니다. 이 블록은 쓰기와 읽기를 하나씩 처리합니다. 쓴 값을 바로 읽어 확인하려면 **B 응답을 받은 뒤에** 읽기를 보냅니다. 읽기와 쓰기 사이에는 순서가 정해져 있지 않습니다.

없는 주소에 대한 처리는 넣지 않았습니다. 주소는 4비트만 받으므로 `0x10`은 `0x0`과 같은 레지스터로 갑니다. 여기에 넓은 주소 구간을 배정하면 같은 레지스터가 되풀이해 보입니다.

## 시뮬레이션은 통과했는데 보드에서 멈춥니다

이제 처음의 상황입니다. master 세 가지와 slave 두 가지를 엮어 레지스터에 한 번 씁니다.

- master 0: 주소와 데이터를 바로 내놓습니다.
- master 1: 주소가 받아들여진 뒤에 데이터를 내놓습니다. 순서대로 하는 것 같아 자연스러워 보입니다.
- master 2: READY가 켜진 것을 보고 VALID를 켭니다.
- slave 0: 위의 `axil_regs`. READY를 미리 켜 두고 기다립니다.
- slave 1: 주소와 데이터가 **둘 다** 온 것을 보고 READY를 켭니다.

```bash
bash run.sh
```

```text
slave 0, master 0
  done in 3 cycles
slave 0, master 1
  done in 5 cycles
slave 0, master 2
  done in 3 cycles
slave 1, master 0
  done in 3 cycles
slave 1, master 1
  stuck: AW 1/0  W 0/0  B 0/1 (valid/ready), done 0 0 0
  master has not offered the data
slave 1, master 2
  nothing offered: idle, or a master that waits for READY
```

slave 0과 이으면 세 master가 모두 통과합니다. 잘못된 master 1과 2는 slave 1을 만나야 멈춥니다. master 1과 slave 1은 이렇게 서로를 기다립니다.

![쓰기가 멈춘 고리. master는 AWREADY를 봐야 WVALID를 켜고, slave는 WVALID까지 봐야 AWREADY를 켠다. master 쪽이 규격 위반이고 slave 쪽은 규격에 맞는다](/images/blog/modern-recipes/diagrams/part11-04-write-deadlock.svg)

slave 1도 이상해 보이지만 잘못은 master에 있습니다. 규격은 slave가 AWVALID와 WVALID를 모두 기다렸다가 AWREADY를 켜도 된다고 하고, master가 AWREADY를 기다렸다가 WVALID를 켜는 것은 [이 멈춤을 예로 들며 금지합니다](https://documentation-service.arm.com/static/6425706579edab6d64fb6f54)(A3.3.1). **slave를 고치면 이번에는 넘어가도, 다음 IP에서 다시 멈춥니다.** 자기가 만든 slave 하나로만 시험하면 이 버그는 보이지 않으니, READY를 미리 켜는 slave와 늦게 켜는 slave를 모두 붙여 봅니다.

### 신호 여섯 개로 누구 차례인지 가립니다

글 끝의 `axi_watch.v`는 16 cycle 동안 아무것도 넘어가지 않으면 `stuck`으로 시작하는 두 줄을 찍습니다. 주소도 데이터도 나온 것이 없으면 쉬는 버스인지 READY를 기다리는 master인지 신호만으로 알 수 없으므로 `nothing offered`라고만 적습니다. 위의 마지막 경우가 그렇습니다. 쓰기를 시켰는데 이 줄이 나왔다면 master를 봅니다. 보드에서는 [ILA](/blog/embedded/modern-recipes/part11-02-vivado-usage) 같은 내장 파형 도구로 같은 신호를 봅니다. 먼저 AW와 W가 지금까지 **몇 번 넘어갔는지**를 셉니다. 지금의 값만으로는 데이터를 아직 안 보냈는지, 이미 보냈는지를 가를 수 없습니다.

| 멈춘 때의 신호 | 넘어간 횟수 | 움직여야 할 쪽 |
|---|---|---|
| AWVALID=0 | AW가 아직 | 쓰기를 시켰다면 master. 주소를 내놓지 않음. 앞 단계를 봄 |
| WVALID=0 | W가 아직 | master. 데이터를 내놓지 않음. AWREADY가 0이어도 마찬가지 |
| 아직 안 넘어간 쪽이 모두 VALID=1, READY=0 | 하나 또는 둘이 아직 | slave. 받지 않음. 클록과 reset부터 확인 |
| BVALID=0 | 둘 다 넘어감 | slave. 응답을 주지 않음 |
| BVALID=1, BREADY=0 | 둘 다 넘어감 | master. 응답을 받지 않음 |

읽기는 더 짧습니다. ARVALID=1, ARREADY=0이면 slave가 주소를 받지 않은 것이고, 주소가 넘어갔는데 RVALID=0이면 slave가 데이터를 주지 않은 것입니다.

이 표는 **데이터를 한 번만 보내는 쓰기를 두 회로가 직접 주고받을 때**의 판정입니다. 두 가지가 달라지면 이렇게 봅니다.

- **데이터를 이어 보낼 때.** 여러 번 이어 보내는 [burst](#axi4--burst와-4-kb-경계)에서는 master가 마지막 데이터에 `WLAST`를 켜고, slave는 그것을 본 뒤에 응답합니다(A3.3.1). 표의 "W가 넘어감"은 `WLAST`가 켜진 데이터까지 넘어갔다는 뜻이 됩니다. master가 `WLAST`를 빠뜨리면 데이터가 다 갔는데 BVALID가 0이라 slave 탓처럼 보입니다. `axi_watch.v`는 `WLAST`로 횟수를 세므로, 4 beat를 `WLAST` 없이 보내면 `master sent 4 beats, none with WLAST`를 찍습니다. 읽기에서는 반대로 slave가 마지막 데이터에 `RLAST`를 켭니다.
- **사이에 interconnect가 있을 때.** interconnect는 여러 master와 slave를 이어 주는 회로입니다. 이때는 **양쪽에서 각각** 봅니다. master 쪽은 "slave가 받지 않음"인데 slave 쪽에는 요청이 도착하지도 않았다면, 멈춘 곳은 그 사이입니다. AXI에는 정해진 시간 제한이 없어서 기다리는 쪽은 끝없이 기다립니다. 그래서 CPU가 읽던 레지스터에서 멈추면 프로그램에서는 오류 대신 정지로 보입니다.

여러 지연을 자동으로 섞어 이런 버그를 찾는 방법은 [Driver Co-simulation의 BFM 글](/blog/tools/emulation/driver-cosim/chapter06-bfm)에서 다룹니다.

## HLS에서 AXI4-Lite 포트 만들기

Vitis HLS에서는 회로를 직접 쓰지 않고, 함수 인자에 어떤 포트로 낼지 적습니다.

```cpp
void accel(int *in, int *out, int n, int mode) {
#pragma HLS INTERFACE mode=m_axi     port=in   offset=slave bundle=gmem
#pragma HLS INTERFACE mode=m_axi     port=out  offset=slave bundle=gmem
#pragma HLS INTERFACE mode=s_axilite port=in   bundle=ctrl
#pragma HLS INTERFACE mode=s_axilite port=out  bundle=ctrl
#pragma HLS INTERFACE mode=s_axilite port=n    bundle=ctrl
#pragma HLS INTERFACE mode=s_axilite port=mode bundle=ctrl
#pragma HLS INTERFACE mode=s_axilite port=return bundle=ctrl
    /* ... */
}
```

`m_axi`는 회로가 DDR을 직접 읽고 쓰는 AXI4 master, `s_axilite`는 CPU가 값을 써 주는 AXI4-Lite slave입니다. `in`과 `out`에 둘 다 적은 이유가 있습니다. 데이터는 `m_axi`로 오가지만, **DDR의 어디를 읽을지**는 CPU가 레지스터로 알려 주어야 합니다. `offset=slave`가 그 뜻입니다. `s_axilite` 줄을 빼면 주소 레지스터가 `ctrl`이 아닌 기본 묶음에 생길 수 있습니다(UG1399 p.183~184).

만들어진 레지스터의 앞부분은 이렇습니다(UG1399 p.181~182, 기본 제어 방식 `ap_ctrl_hs`일 때).

| Offset | 레지스터 | 주요 비트 |
|---|---|---|
| 0x00 | 제어 | bit0 `ap_start`, bit1 `ap_done`, bit2 `ap_idle`, bit3 `ap_ready` |
| 0x04 | 전체 인터럽트 켜기 | bit0 |
| 0x08 | 인터럽트별 켜기 | bit0 `ap_done`, bit1 `ap_ready` |
| 0x0C | 인터럽트 상태 | bit0 `ap_done`, bit1 `ap_ready` |
| 0x10~ | 인자 | HLS가 배정 |

`ap_ctrl_none`, `ap_ctrl_chain`이나 자동 재시작을 쓰면 달라집니다. 인자의 offset은 함수마다 다르므로 추측하지 않고, HLS가 함께 만드는 `x<top>_hw.h`의 매크로를 씁니다(p.185~187).

## AXI4 — burst와 4 KB 경계

AXI4는 주소 하나로 여러 beat를 이어 보냅니다. 이것이 burst입니다. 주소를 덜 보내니 데이터 통로가 쉬는 시간이 줄어듭니다. burst에는 세 종류가 있습니다.

| 종류 | 주소 | 길이 | 쓰임 |
|---|---|---|---|
| INCR | beat마다 늘어남 | 1~256 | 메모리 복사 |
| FIXED | 그대로 | 1~16 | FIFO 레지스터 |
| WRAP | 늘다가 경계에서 처음으로 돌아감 | 2, 4, 8, 16 | cache line 채우기 |

길이는 1을 뺀 값을 `AxLEN` 신호(읽기는 `ARLEN`, 쓰기는 `AWLEN`)에 적습니다. 256 beat면 255입니다. 그리고 **어떤 burst도 4 KB 주소 경계를 넘으면 안 됩니다**(A3.4.1). 한 burst가 두 slave에 걸치는 것을 막기 위해서입니다. HLS는 알아서 나누지만, master를 직접 만들면 이 계산도 만들어야 합니다.

```c title="split_burst.c"
// split_burst.c — aligned INCR only; validate before writing any output
#include <stdint.h>
#include <stddef.h>

struct burst { uint64_t addr; uint32_t beats; };
static int split_burst(uint64_t addr, uint32_t bytes, uint32_t beat_bytes,
                       uint32_t max_beats, struct burst *out, size_t capacity,
                       size_t *used)
{
    if (!used) return -1;
    *used = 0;
    if (!beat_bytes || beat_bytes > 128 || (beat_bytes & (beat_bytes - 1)) ||
        !max_beats || max_beats > 256 || addr % beat_bytes || bytes % beat_bytes ||
        (bytes && (uint64_t)(bytes - 1) > UINT64_MAX - addr)) return -1;
    if (bytes && !out) return -1;
    /* First pass checks capacity; failures leave out[] unchanged. */
    for (unsigned pass = 0; pass < 2; ++pass) {
        uint64_t at = addr;
        uint32_t left = bytes;
        size_t n = 0;
        while (left) {
            if (n == capacity) return -2;
            uint32_t chunk = 4096u - (uint32_t)(at & 0xfffu);
            if (chunk > left) chunk = left;
            if (chunk > max_beats * beat_bytes) chunk = max_beats * beat_bytes;
            if (pass) out[n] = (struct burst){at, chunk / beat_bytes};
            ++n;
            left -= chunk;
            if (left) at += chunk;
        }
        if (pass) *used = n;
    }
    return 0;
}
```

시작 주소와 길이가 beat 크기에 맞는 INCR만 다룹니다. 맞지 않는 입력에는 -1, 출력 배열이 모자라면 -2를 돌려주고 배열은 건드리지 않습니다. 시작이 어긋난 전송은 첫 beat와 끝 beat의 `WSTRB`를 따로 만들어야 하며 여기에는 없습니다. 64비트 버스(beat당 8 B)로 세 경우를 넣어 봅니다.

```bash
cc -std=c11 -O2 -Wall -Wextra split_main.c -o split
./split 0x0ff0 64 256
./split 0 4096 256
./split 0 4096 16
```

```text
2 burst(s)
  0x00ff0    2 beats, last byte 0x00fff
  0x01000    6 beats, last byte 0x0102f
2 burst(s)
  0x00000  256 beats, last byte 0x007ff
  0x00800  256 beats, last byte 0x00fff
32 burst(s)
  0x00000   16 beats, last byte 0x0007f
  0x00080   16 beats, last byte 0x000ff
  0x00100   16 beats, last byte 0x0017f
```

첫째는 64 B뿐인데도 `0x1000`에서 둘로 나뉩니다. 버퍼를 어디에 두느냐에 따라 요청 수가 달라지므로, 자주 옮기는 버퍼는 정렬해 둡니다. 셋째는 burst가 16 beat로 막힌 길에서 같은 4 KB가 32개로 쪼개지는 모습입니다. 출력은 앞의 셋까지만 찍습니다.

### HLS에서 burst 길이 지정

`m_axi` 포트가 내는 burst의 최대 길이는 pragma로 정합니다. 기본값은 16입니다(UG1399 p.279).

```cpp
#pragma HLS INTERFACE mode=m_axi port=buf offset=slave bundle=gmem \
    max_read_burst_length=256 max_write_burst_length=256
```

256으로 적어도 가는 길이 받아 주지 않으면 소용이 없습니다. Zynq UltraScale+에서 PL이 DDR에 접근하는 HP와 HPC 포트는 안에서 AXI3로 바뀌므로 [16 beat가 최대입니다](https://docs.amd.com/r/en-US/ug1085-zynq-ultrascale-trm/PL-PS-Interface-Specifics)(UG1085 p.1225). 위의 셋째 경우가 이것입니다.

## Outstanding — 답을 기다리는 동안 다음 요청 보내기

메모리는 요청을 받고 한참 뒤에 답합니다. 하나를 보내고 답이 올 때까지 기다리면 그동안 버스가 놉니다. AXI에서는 답을 받기 전에 다음 주소를 보낼 수 있고, 이렇게 아직 답이 오지 않은 요청을 outstanding이라고 합니다. 몇 개까지 되는지는 양쪽 회로와 그 사이의 interconnect가 정합니다.

작은 C 모델로 효과를 봅니다. 요청마다 정확히 32 cycle 뒤에 데이터가 오고, 256 beat를 읽습니다. `BL`은 burst 길이, `NOUT`은 동시에 띄우는 요청 수입니다. DDR은 지연이 매번 다르므로, 이 숫자는 실제 보드의 속도가 아니라 두 값의 관계를 보기 위한 것입니다.

```bash
cc -std=c11 -O2 -Wall -Wextra ost_model.c -o ost && ./ost
```

```c title="ost_model.c"
// ost_model.c — deterministic cycle model, not a DDR or AXI RTL implementation
#include <stdio.h>
#include <stdint.h>
static unsigned cycles(unsigned bl, unsigned nout) {
    unsigned ready[256] = {0}, left[256] = {0};
    unsigned issued = 0, done = 0, total = 256 / bl, t = 0;
    while (done < total) {
        if (issued < total && issued - done < nout) {
            ready[issued] = t + 32;
            left[issued++] = bl;
        }
        if (done < issued && t >= ready[done] && --left[done] == 0) ++done;
        ++t;
    }
    return t;
}
int main(void) {
    const unsigned bl[] = {1,1,1,16,16}, nout[] = {1,4,16,1,4};
    puts("LAT=32 cycles, 256 beats total");
    for (unsigned i = 0; i < 5; ++i) {
        unsigned t = cycles(bl[i], nout[i]);
        printf("BL=%u NOUT=%u: %u cycles, %.3f beats/cycle\n", bl[i], nout[i], t, 256.0 / t);
    }
}
```

```text
LAT=32 cycles, 256 beats total
BL=1 NOUT=1: 8448 cycles, 0.030 beats/cycle
BL=1 NOUT=4: 2115 cycles, 0.121 beats/cycle
BL=1 NOUT=16: 543 cycles, 0.471 beats/cycle
BL=16 NOUT=1: 768 cycles, 0.333 beats/cycle
BL=16 NOUT=4: 288 cycles, 0.889 beats/cycle
```

첫 줄은 요청 하나에 33 cycle씩 256번이라 8,448 cycle입니다. 버스가 쉬지 않으려면 떠 있는 데이터의 양이 지연을 덮어야 합니다. 곧 **`NOUT × BL`이 `지연 + BL`보다 크거나 같으면 됩니다.** 지연이 늘 같고, 주소를 매 cycle 하나씩 보낼 수 있고, 데이터도 매 cycle 한 beat씩 오고, 받는 쪽이 RREADY를 내리지 않는다고 볼 때의 식입니다. 지연이 들쭉날쭉한 DDR에서는 이 값을 출발점으로 삼고 파형으로 확인합니다. 이 예에서 BL이 16이면 48 이상이어야 하므로 `NOUT`은 3이면 되고, 4로 늘려도 더 빨라지지 않습니다. burst가 16으로 막힌 포트라면 길이 대신 개수를 늘립니다.

내 회로에서는 먼저 지연을 잽니다. 파형에서 ARVALID와 ARREADY가 만난 때부터 첫 RVALID까지의 cycle 수입니다. 그 값을 위의 식에 넣습니다. HLS에서는 `num_read_outstanding`과 `num_write_outstanding`으로 정하고 기본값은 16입니다. 크게 잡으면 `num_read_outstanding × max_read_burst_length × 데이터 폭`만큼의 FIFO가 회로에 생깁니다(UG1399 p.279).

```cpp
#pragma HLS INTERFACE mode=m_axi port=buf offset=slave bundle=gmem \
    num_read_outstanding=4 max_read_burst_length=16
```

### ID와 순서

여러 요청을 띄우면 답이 어떤 순서로 오는지가 문제가 됩니다(A5.3).

- ID가 같은 읽기는 요청한 순서대로 옵니다. 빠른 slave의 답이 먼저 준비되어도, 앞서 보낸 느린 slave의 답을 기다립니다.
- ID가 다르면 어느 쪽이 먼저 올지 정해져 있지 않습니다. 서로 기다릴 필요가 없는 요청에는 다른 ID를 줍니다.
- 읽기와 쓰기 사이에는 ID가 같아도 순서가 없습니다. 쓴 값을 읽으려면 B 응답을 받은 뒤 읽습니다.

급한 요청을 표시하는 4비트 `AxQOS`도 있습니다. 규격은 큰 값을 높은 우선순위로 쓰라고 권할 뿐 정확한 쓰임을 정하지 않습니다(A8.1.1). 값을 넣기 전에 interconnect와 메모리 컨트롤러가 이 값을 보는지 칩 문서에서 확인합니다.

## AXI-Stream — TLAST로 끝 표시

AXI-Stream에는 주소가 없고 데이터만 VALID와 READY로 흐릅니다. 받는 쪽이 패킷의 끝을 알아야 하면 마지막 beat에 `TLAST`를 켭니다. `TLAST`는 선택 신호이므로 두 회로가 모두 쓰는지 확인합니다.

```cpp
#include <hls_stream.h>
#include <ap_axi_sdata.h>

typedef ap_axiu<32, 1, 1, 1> pkt_t;     /* 32-bit data, 1-bit TUSER/TID/TDEST */

void parser(hls::stream<pkt_t> &in, hls::stream<pkt_t> &out) {
#pragma HLS INTERFACE mode=axis port=in
#pragma HLS INTERFACE mode=axis port=out
#pragma HLS INTERFACE mode=s_axilite port=return bundle=ctrl

    pkt_t p;
    do {
#pragma HLS PIPELINE II=1
        p = in.read();
        p.data ^= 0xCAFEBABE;               // assumes every TKEEP bit is 1
        out.write(p);
    } while (!p.last);
}
```

`II=1`은 매 cycle 새 데이터를 받겠다는 목표입니다. 이 함수는 `TLAST`가 와야 끝납니다. 보내는 쪽이 `last`를 켜지 않으면 데이터는 잘 지나가는데 `ap_done`이 오지 않습니다. **값은 맞는데 끝나지 않는다면** `TLAST`부터 봅니다. `p`를 그대로 다시 보내므로 `last`와 `keep`도 함께 전달됩니다. 새 변수를 만들어 보낼 때는 이 값들을 직접 채웁니다.

## Zynq UltraScale+ PS-PL 포트

PL의 회로를 PS에 이을 때 고를 수 있는 포트입니다(UG1085 v2.6 p.58, Table 18). coherent는 CPU cache에 있는 최신 값까지 하드웨어가 맞춰 준다는 뜻입니다.

| 포트 | master | 가는 곳과 특징 |
|------|------|------|
| `S_AXI_HP{0:3}_FPD` | PL | DDR. coherent 아님 |
| `S_AXI_HPC{0,1}_FPD` | PL | CPU cache와 coherent. L2에 새로 채우지 않음 |
| `S_AXI_ACP_FPD` | PL | coherent하고 L2에 채움. 64 B와 16 B 요청만 받음(p.1235) |
| `S_AXI_ACE_FPD` | PL | PL 쪽 cache까지 양방향 coherent. master가 burst를 16 이하로 내야 함(p.1233) |
| `S_AXI_LPD` | PL | 저전력 영역(LPD)의 주변장치. coherent 아님 |
| `M_AXI_HPM{0,1}_FPD` | PS | CPU가 PL의 레지스터를 읽고 씀 |
| `M_AXI_HPM0_LPD` | PS | 위와 같음. burst 16까지(p.1231) |

큰 데이터를 DDR로 흘린다면 HP, CPU와 자주 주고받는다면 HPC를 먼저 봅니다. HP로 쓴 데이터는 CPU가 읽기 전에 cache를 무효화해야 합니다. HPC를 골라도 요청의 속성과 시스템 설정이 맞아야 coherent가 됩니다. Linux 드라이버에서는 포트 이름을 근거로 cache 처리를 빼지 않고 DMA API의 규칙을 따릅니다. Zynq-7000의 포트와 실제 연결은 [다음 편](/blog/embedded/modern-recipes/part11-05-ps-pl-communication)에서 다룹니다.

## 자주 보는 함정

| 증상 | 의심할 것 | 확인 |
|---|---|---|
| 내 slave와는 되는데 다른 IP에서 첫 쓰기부터 멈춤 | master가 READY를 기다림 | WVALID가 AWREADY 뒤에 켜지는지 |
| 가끔 값이 틀림 | 넘어가기 전에 VALID를 끄거나 값을 바꿈 | READY가 0인 동안 신호가 그대로인지 |
| 특정 주소의 버퍼에서만 오류 | burst가 4 KB 경계를 넘음 | 시작 주소와 길이를 `split`에 넣어 봄 |
| burst를 256으로 했는데 빨라지지 않음 | 포트가 16까지만 받음 | 파형의 `ARLEN`과 칩 문서 |
| 버스가 자주 쉼 | outstanding이 지연을 덮지 못함 | 지연을 재서 `NOUT × BL`과 비교 |
| 스트림은 흐르는데 회로가 끝나지 않음 | `TLAST`가 없음 | 마지막 beat의 `TLAST` |

첫 줄의 실수는 코드에서 이런 모양입니다.

```verilog
assign m_wvalid = have_data & aw_accepted;    // Bad: data waits for the address
assign m_wvalid = have_data;                  // Good
```

## 정리

- 레지스터는 AXI4-Lite, 메모리는 AXI4, 주소 없는 흐름은 AXI-Stream입니다.
- VALID는 READY를 기다리지 않고 켜고, 넘어갈 때까지 그대로 둡니다. AWREADY를 기다렸다가 WVALID를 켜는 것도 위반입니다.
- 멈추면 AW와 W가 넘어간 횟수와 지금의 VALID/READY로 누구 차례인지 가립니다.
- burst는 4 KB 경계를 넘지 않습니다. 포트가 받는 길이는 칩 문서에서 확인합니다.
- `NOUT × BL`이 `지연 + BL`에 닿을 때까지만 늘립니다. 그 뒤로는 회로만 커집니다.
- 쓰고 나서 읽으려면 B 응답을 기다립니다.

다음 편은 **PS-PL 통신**입니다.

## 전체 코드

파일을 한 디렉터리에 두고 본문의 명령을 실행합니다. `axi_watch.v`는 시뮬레이션용입니다. AXI4-Lite에는 `WLAST`가 없으므로 그 자리에 `1'b1`을 잇습니다. 다른 회로를 볼 때는 `LIMIT`를 그 회로의 가장 긴 정상 지연보다 크게 잡습니다. 요청을 하나씩 보내는 master를 가정합니다.

```verilog title="axi_watch.v"
// Prints which side owes the next move when a write makes no progress.
// AXI4-Lite has no WLAST: connect 1'b1. One request at a time, no interconnect in between.
module axi_watch #(parameter LIMIT = 16) (
    input wire aclk, aresetn,
    input wire awvalid, awready, wvalid, wready, wlast, bvalid, bready
);
    integer aw = 0, w = 0, b = 0;              // finished addresses, data bursts, responses
    integer beats = 0, quiet = 0;              // beats since the last WLAST, quiet cycles
    wire move = (awvalid && awready) || (wvalid && wready) || (bvalid && bready);
    wire open = awvalid || wvalid || bvalid || aw != b || w != b || beats != 0;
    always @(posedge aclk) if (aresetn) begin
        if (awvalid && awready) aw <= aw + 1;
        if (wvalid && wready) begin
            if (wlast) w <= w + 1;
            beats <= wlast ? 0 : beats + 1;
        end
        if (bvalid && bready) b <= b + 1;
        quiet <= move ? 0 : quiet + 1;
        if (quiet == LIMIT && !open)
            $display("  nothing offered: idle, or a master that waits for READY");
        else if (quiet == LIMIT) begin
            $display("  stuck: AW %b/%b  W %b/%b  B %b/%b (valid/ready), done %0d %0d %0d",
                     awvalid, awready, wvalid, wready, bvalid, bready, aw, w, b);
            if (bvalid)                     $display("  master must take the response");
            else if (aw > b && w > b)       $display("  slave owes the response");
            else if (aw == b && !awvalid)   $display("  master has not offered the address");
            else if (w == b && !wvalid && beats != 0)
                $display("  master sent %0d beats, none with WLAST", beats);
            else if (w == b && !wvalid)     $display("  master has not offered the data");
            else                            $display("  slave does not take what is offered");
        end
    end
endmodule
```

```verilog title="axil_strict.v"
// Takes a write only when address and data are both offered. This is allowed.
module axil_strict (
    input  wire        aclk, aresetn,
    input  wire        s_awvalid, output wire s_awready,
    input  wire [31:0] s_wdata, input wire s_wvalid, output wire s_wready,
    output reg         s_bvalid, input wire s_bready,
    output reg  [31:0] value
);
    reg ready;
    assign s_awready = ready;
    assign s_wready  = ready;
    always @(posedge aclk) begin
        if (!aresetn) begin
            ready <= 1'b0; s_bvalid <= 1'b0; value <= 32'h0;
        end else begin
            ready <= s_awvalid && s_wvalid && !ready && !s_bvalid;
            if (ready) begin value <= s_wdata; s_bvalid <= 1'b1; end
            if (s_bvalid && s_bready) s_bvalid <= 1'b0;
        end
    end
endmodule
```

```verilog title="tb_write.v"
// One register write: three masters, two slaves. +master=0|1|2
module tb;
    parameter STRICT = 0;
    reg clk = 0, rstn = 0;
    always #5 clk = ~clk;
    reg awvalid = 0, wvalid = 0, bready = 1;
    wire awready, wready, bvalid;
    integer master = 0, cycles = 0;

    generate if (STRICT) begin : g
        axil_strict dut (.aclk(clk), .aresetn(rstn), .s_awvalid(awvalid), .s_awready(awready),
            .s_wdata(32'hcafe), .s_wvalid(wvalid), .s_wready(wready),
            .s_bvalid(bvalid), .s_bready(bready), .value());
    end else begin : g
        axil_regs dut (.aclk(clk), .aresetn(rstn),
            .s_awaddr(4'h0), .s_awvalid(awvalid), .s_awready(awready),
            .s_wdata(32'hcafe), .s_wstrb(4'hf), .s_wvalid(wvalid), .s_wready(wready),
            .s_bresp(), .s_bvalid(bvalid), .s_bready(bready),
            .s_araddr(4'h0), .s_arvalid(1'b0), .s_arready(),
            .s_rdata(), .s_rresp(), .s_rvalid(), .s_rready(1'b1));
    end endgenerate
    axi_watch watch (clk, rstn, awvalid, awready, wvalid, wready, 1'b1, bvalid, bready);

    reg aw_done = 0, w_done = 0;
    always @(posedge clk) if (rstn) begin
        cycles <= cycles + 1;
        if (awvalid && awready) begin awvalid <= 0; aw_done <= 1; end
        else if (!aw_done && !awvalid)
            awvalid <= (master != 2) || awready;               // 2: waits for READY
        if (wvalid && wready) begin wvalid <= 0; w_done <= 1; end
        else if (!w_done && !wvalid)
            wvalid <= (master == 0) || (master == 1 && aw_done) // 1: address first
                      || (master == 2 && wready);
        if (bvalid && bready) begin
            $display("  done in %0d cycles", cycles); $finish(0);
        end
        if (cycles == 40) $finish(0);
    end
    initial begin
        if (!$value$plusargs("master=%d", master)) master = 0;
        repeat (2) @(negedge clk);
        rstn = 1;
    end
endmodule
```

```bash title="run.sh"
# usage: bash run.sh   needs Icarus Verilog
for strict in 0 1; do
    iverilog -g2012 -Wall -Ptb.STRICT=$strict -s tb -o write$strict \
        tb_write.v axi_watch.v axil_regs.v axil_strict.v 2>warnings.txt || exit 1
    for master in 0 1 2; do
        echo "slave $strict, master $master"
        vvp -n write$strict +master=$master
    done
done
```

```verilog title="tb_regs.v"
// Address and data arrive at different times, one byte lane, late READY.
module tb;
    reg clk = 0, rstn = 0;
    always #5 clk = ~clk;
    reg [3:0] awaddr = 0, araddr = 0, wstrb = 0;
    reg [31:0] wdata = 0;
    reg awvalid = 0, wvalid = 0, bready = 0, arvalid = 0, rready = 0;
    wire awready, wready, bvalid, arready, rvalid;
    wire [1:0] bresp, rresp;
    wire [31:0] rdata;
    axil_regs dut (clk, rstn, awaddr, awvalid, awready, wdata, wstrb, wvalid, wready,
                   bresp, bvalid, bready, araddr, arvalid, arready, rdata, rresp, rvalid, rready);

    task send_addr(input [3:0] a, input integer late); begin
        repeat (late) @(negedge clk);
        awaddr = a; awvalid = 1;
        do @(posedge clk); while (!awready);
        @(negedge clk) awvalid = 0;
    end endtask
    task send_data(input [31:0] d, input [3:0] s, input integer late); begin
        repeat (late) @(negedge clk);
        wdata = d; wstrb = s; wvalid = 1;
        do @(posedge clk); while (!wready);
        @(negedge clk) wvalid = 0;
    end endtask
    task write(input [3:0] a, input [31:0] d, input [3:0] s, input integer al, dl, bl); begin
        fork send_addr(a, al); send_data(d, s, dl); join
        while (!bvalid) @(negedge clk);
        repeat (bl) @(negedge clk) if (!bvalid) $fatal(1, "BVALID dropped");
        bready = 1; @(negedge clk) bready = 0;
    end endtask
    task read(input [3:0] a, input integer late); reg [31:0] seen; begin
        araddr = a; arvalid = 1;
        do @(posedge clk); while (!arready);
        @(negedge clk) arvalid = 0;
        while (!rvalid) @(negedge clk);
        seen = rdata;
        repeat (late) @(negedge clk) if (!rvalid || rdata !== seen) $fatal(1, "R changed");
        $display("0x%h = 0x%h", a, rdata);
        rready = 1; @(negedge clk) rready = 0;
    end endtask
    initial begin
        repeat (2) @(negedge clk);
        rstn = 1; @(negedge clk);
        write(4'h0, 32'hdeadbeef, 4'hf, 0, 3, 0);   // data 3 cycles after address
        write(4'h4, 32'h12345678, 4'hf, 3, 0, 2);   // address 3 cycles after data
        write(4'h4, 32'hffffffff, 4'b0001, 0, 0, 1); // lowest byte only
        read(4'h0, 0); read(4'h4, 2); read(4'h8, 3);
        $finish(0);
    end
endmodule
```

```c title="split_main.c"
// split_main.c - usage: ./split ADDR BYTES MAX_BEATS   (8 bytes per beat)
#include <stdio.h>
#include <stdlib.h>
#include "split_burst.c"

int main(int argc, char **argv)
{
    static struct burst out[1024];
    size_t n;
    if (argc != 4) return 2;
    uint64_t addr = strtoull(argv[1], NULL, 0);
    uint32_t bytes = (uint32_t)strtoul(argv[2], NULL, 0);
    uint32_t max = (uint32_t)strtoul(argv[3], NULL, 0);
    int rc = split_burst(addr, bytes, 8, max, out, 1024, &n);
    if (rc) { printf("rejected: %d\n", rc); return 1; }
    printf("%zu burst(s)\n", n);
    for (size_t i = 0; i < n && i < 3; ++i)
        printf("  0x%05llx  %3u beats, last byte 0x%05llx\n",
               (unsigned long long)out[i].addr, (unsigned)out[i].beats,
               (unsigned long long)(out[i].addr + out[i].beats * 8u - 1));
    return 0;
}
```

## 관련 항목

- [11-05: PS-PL 통신](/blog/embedded/modern-recipes/part11-05-ps-pl-communication) — 이 포트들을 Zynq-7000에서 실제로 잇기
- [11-07: Submission Queue·Completion Queue](/blog/embedded/modern-recipes/part11-07-cq-sq) — AXI로 옮기는 명령 큐의 구조
- [11-11: HLS 최적화](/blog/embedded/modern-recipes/part11-11-hls-optimization) — `m_axi`가 병목일 때 고칠 곳
- [Performance Engineering 3-01: Bus Architecture](/blog/embedded/performance-engineering/part3-01-bus-architecture) — CPU 쪽에서 본 같은 버스
