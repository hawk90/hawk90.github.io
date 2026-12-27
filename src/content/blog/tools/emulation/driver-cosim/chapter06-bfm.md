---
title: "C로 구현하는 Bus Functional Model — Driver 검증용 BFM 설계"
slug: "tools/emulation/driver-cosim/chapter06-bfm"
date: 2026-05-22T09:06:00
description: "드라이버의 쓰기 한 번을 AXI4-Lite 신호로 바꾸는 BFM을 C++로 만듭니다. BFM의 속도만 바꿔도 RTL의 버그와 드라이버의 버그가 번갈아 숨는 것을 재현하고, 무엇을 바꿔 가며 돌릴지 정합니다."
series: "Driver-RTL Co-simulation"
seriesOrder: 6
tags: [bfm, axi, pcie, protocol-checker]
draft: false
topics: ["tools", "tools/emulation"]
---

드라이버는 레지스터에 값을 쓸 때 주소와 값만 적습니다. RTL의 버스 포트에는 신호가 열 개 넘게 있고, 정해진 순서로 움직여야 합니다. 둘 사이를 이어 주는 것이 **BFM**(Bus Functional Model)입니다. 통역사와 같아서, 드라이버의 "0x4에 1을 써 줘"를 버스 신호로 옮깁니다.

그런데 통역사가 늘 같은 속도로만 말한다면 어떨까요? **BFM으로 돌린 테스트가 통과했다면 버스 연결은 맞는 것일까요?** 이 장에서는 BFM을 하나 만들고, 신호를 보내는 때만 바꿔 봅니다. 그것만으로 RTL의 버그가 드러나기도 하고, 드라이버의 버그가 숨기도 합니다.

[5장](/blog/tools/emulation/driver-cosim/chapter05-systemc-tlm)의 가속기 `accel.sv`를 그대로 쓰고, 앞에 버스 포트를 붙입니다. 실행 환경은 Verilator 5.054, macOS 27.2.1(Apple M2 Pro, clang 21)입니다. 코드는 [전체 코드](#전체-코드)에 모두 있습니다.

## 쓰기 한 번에 세 번 악수한다

5장에서는 `write`를 한 사이클 켜면 쓰기가 끝났습니다. 실제 칩의 버스는 받는 쪽이 바쁠 수 있어서 그렇게 하지 않습니다. 이 장에서 쓰는 **AXI4-Lite**는 Arm의 AXI 버스에서 레지스터 접근에 필요한 것만 남긴 규격입니다. 쓰기는 세 통로(channel)로 나뉩니다.

| 통로 | 보내는 쪽 | 내용 |
| --- | --- | --- |
| AW | 드라이버 쪽 | 쓸 주소 |
| W | 드라이버 쪽 | 쓸 값 |
| B | 장치 쪽 | 끝났다는 응답 |

통로마다 `VALID`와 `READY`가 한 쌍씩 있습니다. 보내는 쪽은 보낼 것이 있으면 `VALID`를 켜고, 받는 쪽은 받을 수 있으면 `READY`를 켭니다. 클록의 상승 에지에서 **둘 다 1이면 한 건이 넘어갑니다.** 이것을 handshake라고 합니다. 읽기도 같은 방식이고 주소(AR)와 데이터(R) 두 통로를 씁니다.

![쓰기 한 번의 파형. AWVALID가 먼저 켜져 주소가 넘어가고, 두 사이클 뒤 WVALID가 켜져 데이터가 넘어간다. 장치는 BVALID를 켠 뒤 BREADY가 켜질 때까지 유지하고, 둘 다 1인 에지에서 응답이 넘어간다](/images/blog/driver-cosim/diagrams/ch06-write-channels.svg)

규격은 다음을 정해 둡니다(Arm IHI 0022E A3.2.1, A3.3.1). 이 장에서 만날 RTL과 BFM의 버그는 대부분 이 가운데 하나를 어긴 것입니다. 드라이버의 버그는 다릅니다. 버스 규격은 지키지만 장치가 정한 규칙을 어깁니다.

1. 한번 켠 `VALID`는 handshake가 끝날 때까지 끄지 않습니다.
2. 보내는 쪽은 `READY`를 보고 나서 `VALID`를 켜면 안 됩니다. AW가 받아들여지기를 기다렸다가 W를 내보내서도 안 됩니다.
3. 주소와 값은 어느 쪽이 먼저 와도 됩니다.
4. 장치는 AW와 W가 **모두** 넘어간 뒤에 `BVALID`를 켭니다.

## BFM 만들기

드라이버는 `mmio_write`와 `mmio_read`만 부릅니다. 상대가 칩인지 시뮬레이터인지 모릅니다.

```c
int accel_run(uint32_t len, bool wait_config) {
    uint32_t status;
    if (mmio_write(LEN, len)) return -1;
    if (wait_config)
        do { if (mmio_read(STATUS, &status)) return -1; } while (status & CFG_BUSY);
    if (mmio_write(CTRL, START)) return -1;
    // ... poll STATUS until DONE
}
```

BFM은 이 두 함수의 내용입니다. [3장](/blog/tools/emulation/driver-cosim/chapter03-verilator)처럼 Verilator가 RTL을 C++ 클래스로 바꿔 주므로, 신호를 변수처럼 쓰고 클록도 직접 돌립니다. 쓰기 하나가 끝날 때까지 다음을 되풀이합니다.

```cpp
for (int t = 0; t < LIMIT; ++t) {
  dut.awvalid = !aw_done && t >= opt.aw;
  dut.wvalid  = !w_done && t >= opt.w && (!opt.serial || aw_done);
  dut.bready  = aw_done && w_done && b_wait-- <= 0;
  settle();
  const bool aw = dut.awvalid && dut.awready;      // sampled before the edge
  const bool w  = dut.wvalid && dut.wready;
  const bool b  = dut.bvalid && dut.bready;
  edge();
  aw_done |= aw;
  w_done |= w;
  if (b) { dut.bready = 0; return 0; }
}
```

세 가지를 봅니다.

- **AW와 W를 따로 기억합니다.** 어느 쪽이 먼저 끝날지 모르기 때문입니다.
- **handshake는 에지 직전의 값으로 판단합니다.** 클록을 올린 뒤에 `awready`를 읽으면 이미 다음 사이클의 값입니다. 넘어간 주소를 안 넘어갔다고 볼 수 있습니다.
- **기다림에 끝이 있습니다.** 1,000사이클 안에 끝나지 않으면 오류를 돌려줍니다. 한도가 없으면 테스트가 멈춘 채 아무 말도 하지 않습니다.

`opt`는 각 신호를 몇 사이클 늦출지 정하는 값입니다. 명령줄에서 AW, W, B의 순서로 줍니다. 위 그림은 `0 2 1`입니다. 이 값이 이 장의 주인공입니다.

드라이버와 BFM을 잇는 방법은 이것만은 아닙니다.

| 방법 | 드라이버를 고치나 | 알맞은 때 |
| --- | --- | --- |
| 테스트가 BFM 함수를 직접 부름 | 드라이버 없이 버스만 시험 | RTL의 버스 포트를 처음 확인할 때 |
| 레지스터 접근 함수만 바꿔 연결 (이 장) | 접근 함수만 바꿈 | 드라이버의 C 코드를 그대로 시험할 때 |
| 레지스터 주소를 접근 금지 메모리로 두고, 접근할 때 나는 fault를 가로챔 | 고치지 않음 | 접근 함수를 거치지 않는 코드. 가로챈 명령을 해석해야 해서 가장 복잡함. 이 시리즈에서는 만들지 않음 |

BFM을 SystemVerilog의 task로 쓰고 C에서 DPI-C로 부르는 방법도 떠오를 수 있습니다. [2장](/blog/tools/emulation/driver-cosim/chapter02-dpi-c-basics)에서 본 것처럼 Verilator 5.054는 클록을 기다리는 task를 C에서 부르지 못하게 합니다. 그래서 C++ 쪽에서 클록을 돌립니다.

## RTL의 버그는 느린 BFM이 찾는다

버스 포트 `axil_accel.sv`를 처음에 이렇게 만들었습니다. 언제든 받고, 값이 오면 쓰고, 다음 사이클에 응답합니다.

```systemverilog
assign awready = 1;
assign wready  = 1;
assign write   = wvalid;
// in always_ff
if (awvalid) aw_last <= awaddr;
bvalid <= wvalid;
```

이 장의 드라이버 가운데 `fixed`는 `CFG_BUSY`를 기다리는 옳은 드라이버이고, `old`는 기다리지 않는 드라이버입니다. 먼저 옳은 드라이버로 돌립니다. `serial`은 AW가 끝난 뒤에 W를 내보내는, 가장 단순하게 만든 BFM입니다.

```text
$ bash build.sh
$ ./obj_dir/Vaxil_accel fixed serial
pass
$ ./obj_dir/Vaxil_accel fixed 0 0 0
pass
```

둘 다 통과합니다. 이제 응답을 받는 `BREADY`만 3사이클 늦춥니다.

```text
$ ./obj_dir/Vaxil_accel fixed 0 0 3
[45] %Error: axil_monitor.sv:24: Assertion failed in TOP.axil_accel.u_monitor.b_held: BVALID dropped before BREADY
%Error: axil_monitor.sv:24: Verilog $stop
Aborting...
```

이 RTL은 응답을 한 사이클만 보여 주고 거둡니다. BFM이 늘 바로 받아 줄 때는 드러날 수 없는 버그입니다. 이번에는 주소를 값보다 늦게 보냅니다.

```text
$ ./obj_dir/Vaxil_accel fixed 3 0 0
[35] %Error: axil_monitor.sv:26: Assertion failed in TOP.axil_accel.u_monitor.b_last: BVALID before both AW and W
%Error: axil_monitor.sv:26: Verilog $stop
Aborting...
```

주소가 오기도 전에 응답했습니다. 더 나쁜 일도 있습니다. 주소를 모르니 `aw_last`에 남아 있던 **지난번 주소에 값을 씁니다.** 주소가 값보다 늦게 올 수 있다는 것은 규격에 예로 나오는 상황입니다. AW 쪽 연결에 레지스터 단이 더 많으면 생깁니다.

지연을 0~3으로 바꿔 64가지를 모두 돌리면 이 RTL이 언제 통과하는지 보입니다.

```text
$ bash sweep.sh fixed | cut -d' ' -f4- | sort | uniq -c
  10 pass
  30 u_monitor.b_held
  24 u_monitor.b_last
```

통과한 10가지는 주소가 값보다 늦지 않고 `BREADY`도 바로 켜진 경우입니다. 처음에 고른 두 BFM이 모두 여기에 듭니다.

### 고치면 이번에는 BFM이 멈춘다

`axil_accel.sv`를 `port2.sv`로 복사해 고칩니다. 주소와 값이 둘 다 왔을 때 함께 받고, 응답은 `BREADY`를 볼 때까지 유지합니다.

```systemverilog
logic ready;                       // cleared by rst like bvalid
assign awready = ready;
assign wready  = ready;
assign write   = ready;
// in always_ff, replaces "bvalid <= wvalid;"
ready <= awvalid && wvalid && !ready && !bvalid;   // take both in the same cycle
if (ready) bvalid <= 1;
else if (bready) bvalid <= 0;
```

`ready`를 한 사이클 뒤에 나오는 레지스터로 둔 데는 이유가 있습니다. `assign awready = awvalid && wvalid`처럼 쓰면 입력이 같은 사이클에 출력으로 새어 나갑니다. 규격은 입력에서 출력으로 바로 이어지는 조합 경로를 금지합니다(IHI 0022E A3.1.1). 이런 경로는 시뮬레이션에서는 통과하고, 양쪽이 서로의 `VALID`와 `READY`를 바로 이어 쓰면 신호가 고리를 이룹니다.

```text
$ bash build.sh port2.sv
$ bash sweep.sh fixed | cut -d' ' -f4- | sort | uniq -c
  64 pass
$ ./obj_dir/Vaxil_accel fixed serial
[10020] BFM: write 0x0 timed out, aw 0, w 0
FAIL: bus
```

64가지가 모두 통과하는데, 처음부터 통과하던 `serial`이 멈췄습니다. RTL은 W가 와야 AW를 받고, BFM은 AW가 받아들여져야 W를 보냅니다. **서로 기다리느라 아무것도 넘어가지 않습니다**(`aw 0, w 0`). 이런 상태를 deadlock이라고 합니다.

누가 틀렸을까요? 규격은 받는 쪽이 `VALID`를 기다려도 된다고 하고, 보내는 쪽이 `READY`를 기다리면 안 된다고 합니다. 틀린 것은 BFM입니다. RTL을 되돌리면 테스트는 다시 통과하지만 버그 두 개도 돌아옵니다.

### 64가지로도 못 찾은 버그

64가지가 모두 통과했으니 RTL은 이제 맞을까요? 지금까지의 BFM은 한 번에 요청 하나만 보냈습니다. AXI4-Lite에서 읽기와 쓰기는 통로가 따로라서 동시에 올 수 있습니다. 쓰기를 시작하고 몇 사이클 뒤에 `STATUS` 읽기를 끼워 넣는 값을 네 번째 인자로 줍니다.

```text
$ for r in 0 1 2 3; do echo "read at $r"; bash sweep.sh fixed $r | cut -d' ' -f4- | sort | uniq -c; done
read at 0
  64 pass
read at 1
   4 FAIL: never done
  60 pass
read at 2
  12 FAIL: never done
  52 pass
read at 3
  20 FAIL: never done
  44 pass
```

256가지 가운데 36가지에서 옳은 드라이버가 끝나지 않습니다. assertion도 조용합니다. 버스의 handshake는 모두 맞기 때문입니다. 원인은 처음부터 있던 이 줄입니다.

```systemverilog
assign addr = arvalid ? araddr : awvalid ? awaddr : aw_last;
```

레지스터 블록의 주소 입력이 하나뿐인데 읽기 주소를 먼저 고릅니다. 쓰기와 같은 사이클에 읽기가 오면 `LEN`이나 `CTRL`에 갈 값이 `STATUS`로 가서 사라집니다. 쓰는 사이클에는 쓰기 주소를 고르고, 읽기는 기다리게 합니다.

```systemverilog
logic ar_ready;                    // cleared by rst
assign arready = ar_ready;
assign addr    = write ? awaddr : araddr;
// in always_ff
ar_ready <= arvalid && !ar_ready && !rvalid
         && !(awvalid && wvalid && !ready && !bvalid);   // wait only while a write is taken
```

이렇게 고친 전체 파일이 `port3.sv`입니다.

```text
$ bash build.sh port3.sv
$ for r in 0 1 2 3; do bash sweep.sh fixed $r; done | cut -d' ' -f4- | sort | uniq -c
 256 pass
```

읽기를 막는 조건 끝의 `!ready && !bvalid`도 필요합니다. 이것을 빼고 쓰기를 5,000사이클 동안 쉬지 않고 보내 보니, 쓰기가 1,667번 끝나는 동안 읽기는 한 번도 받아들여지지 않았습니다. 넣은 뒤에는 세 번째 사이클에 받아들여졌습니다. 이렇게 한쪽이 계속 밀려나는 것을 starvation이라고 합니다.

지연을 늘리는 것과 **요청을 겹치는 것은 다른 시험**입니다. 앞의 것으로는 뒤의 버그를 찾을 수 없었습니다.

## 드라이버의 버그는 빠른 BFM이 찾는다

그러면 늘 느리게 돌리면 될까요? RTL은 `port3.sv`로 두고, 이번에는 틀린 드라이버 `old`를 돌립니다. `LEN`을 쓴 뒤 3사이클 동안은 시작 명령이 버려지는데, `old`는 기다리지 않습니다.

```text
$ ./obj_dir/Vaxil_accel old 0 0 0
FAIL: never done
$ ./obj_dir/Vaxil_accel old 0 0 3
pass
```

BFM이 느려지자 **틀린 드라이버가 통과합니다.** 응답을 늦게 받는 동안 설정이 끝나 버렸기 때문입니다. 64가지를 다 돌려도 실패하는 것은 하나뿐입니다.

```text
$ bash sweep.sh old | grep FAIL
0 0 0 FAIL: never done
```

어느 통로든 한 사이클만 늦으면 이 버그는 숨습니다. 그래서 두 가지를 함께 돌립니다.

| 돌리는 방법 | 잘 드러나는 것 | 숨는 것 |
| --- | --- | --- |
| 지연 없이 가장 빠르게 | 명령 사이에 기다리지 않는 드라이버 | 늦은 `READY`, 뒤바뀐 순서를 못 견디는 RTL |
| 통로마다 다르게 늦춤 | 늦은 `READY`, 뒤바뀐 순서를 못 견디는 RTL | 명령 사이에 기다리지 않는 드라이버 |

BFM이 `CFG_BUSY`를 대신 기다려 주는 것도 같은 이유로 안 됩니다. 테스트는 편해지지만 드라이버의 버그가 영영 보이지 않습니다. BFM은 버스 규칙만 지키고, 장치의 규칙은 드라이버에게 맡깁니다.

## monitor가 하는 일

앞의 오류 메시지는 BFM이 아니라 `axil_monitor.sv`가 냈습니다. monitor는 신호를 보기만 하고 만들지 않습니다. 규칙은 **assertion**으로 적습니다.

```systemverilog
b_held: assert property (bvalid && !bready |=> bvalid)
  else $error("BVALID dropped before BREADY");
```

`|=>`는 "왼쪽이 참이면 다음 사이클에 오른쪽도 참"이라는 뜻입니다. 응답을 켰는데 아직 받아 가지 않았다면 다음 사이클에도 켜져 있어야 합니다. 이것이 없으면 어떻게 될까요? 고치기 전의 RTL로 다시 빌드하고, 같은 실행에서 assertion만 끕니다.

```text
$ bash build.sh axil_accel.sv
$ ./obj_dir/Vaxil_accel fixed 0 0 3 +verilator+noassert
[10020] BFM: write 0x0 timed out, aw 1, w 1
FAIL: bus
$ ./obj_dir/Vaxil_accel fixed 3 0 0 +verilator+noassert
[10020] BFM: write 0x0 timed out, aw 1, w 1
FAIL: bus
```

대괄호 안의 시각은 한 사이클을 10으로 셉니다. assertion은 버그가 난 45와 35에서 멈췄고 이유도 말해 줬습니다. BFM은 10020까지 기다린 뒤 응답이 없다고만 합니다. 버그는 둘인데 메시지는 똑같습니다.

monitor는 `bind`로 붙입니다. RTL 파일을 고치지 않고 모듈 안에 끼워 넣는 문법입니다. 같은 monitor가 `AWVALID`와 `WVALID`도 보므로 BFM이 규칙을 어겨도 잡습니다. 다만 다 잡지는 못합니다. 이 monitor는 쓰기 통로만 보고 읽기 통로(AR, R)는 보지 않습니다. `serial`의 잘못은 "보내야 할 것을 보내지 않은 것"이라서 신호만 봐서는 위반인지 알 수 없습니다. 이런 것은 시간 제한이 잡습니다. **둘 다 필요합니다.**

응답이 아예 오지 않는 RTL도 BFM의 시간 제한까지 가야 알 수 있습니다. 장치의 사양에 응답 한도가 있다면 그것도 규칙으로 적습니다. AXI 규격에는 이런 한도가 없으므로 16은 이 글에서 정한 값입니다.

```systemverilog
b_late: assert property (aw_count > b_count && w_count > b_count |-> ##[0:16] bvalid)
  else $error("no BVALID within 16 cycles of AW and W");
```

`##[0:16]`은 지금부터 16사이클 안에 한 번은 참이어야 한다는 뜻입니다. `port3.sv`의 `if (ready) bvalid <= 1;`을 `if (ready) bvalid <= 0;`으로 바꿔 응답을 없애 봤습니다.

```text
$ ./obj_dir/Vaxil_accel fixed 0 0 0
[205] %Error: axil_monitor.sv:28: Assertion failed in TOP.axil_accel.u_monitor.b_late: no BVALID within 16 cycles of AW and W
%Error: axil_monitor.sv:28: Verilog $stop
Aborting...
```

10020이 아니라 205에서 멈춥니다. 응답을 `port3.sv`보다 늦춰 보면 16사이클까지는 통과하고 17사이클부터 걸립니다.

## 통과하지 못했을 때

시간 초과 메시지의 `aw`와 `w`는 그 통로의 handshake가 끝났는지를 뜻합니다. 어디까지 갔는지가 첫 단서입니다.

| 증상 | 먼저 볼 것 | 고칠 곳 |
| --- | --- | --- |
| `aw 0, w 0`에서 시간 초과 | BFM이 `VALID` 둘을 모두 켰는지. 켰다면 RTL이 `READY`를 안 줌 | 안 켰으면 BFM, 켰으면 RTL |
| `aw 1, w 1`에서 시간 초과 | `BVALID`가 켜졌다가 먼저 꺼졌는지, 한 번도 안 켜졌는지 | RTL |
| 지연을 주면 실패, 0이면 통과 | 어느 통로의 지연인지 하나씩 0으로 되돌림 | 규격과 비교해 어긴 쪽 |
| 지연이 0이면 실패, 주면 통과 | 드라이버가 명령 사이에 기다려야 하는지 | 대개 드라이버. 연속된 쓰기를 못 받는 RTL일 수도 있음 |
| 버스 오류 없이 `never done` | 시작 명령이 받아들여졌는지 | 레지스터 설명서와 비교 |

`aw 1, w 1`은 BFM이 보기에 AW와 W가 넘어갔다는 뜻입니다. BFM이 에지 뒤의 값을 읽는 실수를 했다면 이 숫자부터 틀리므로, 파형에서 에지 직전의 값과 한 번 맞춰 봅니다.

## 직접 만들지 않아도 될 때

BFM은 맡은 자리에 따라 이름이 다릅니다. 이 장에서 만든 것은 요청을 보내는 **master BFM**입니다. 장치가 스스로 메모리를 읽고 쓰는 DMA라면 반대로 요청을 받아 줄 **slave BFM**이 필요합니다. 새 규격은 두 쪽을 Manager와 Subordinate라고 부릅니다.

DMA는 보통 AXI4-Lite가 아니라 AXI4로 여러 값을 한 번에 보냅니다. 주소 하나에 값이 여러 개 이어지고(burst), 여러 요청이 동시에 떠 있을 수도 있습니다. slave BFM은 메모리 범위를 넘는 주소, 바이트별 쓰기 표시(`WSTRB`), 마지막 값 표시(`WLAST`)를 모두 처리해야 합니다. 여기까지 직접 만들기보다 공개된 것을 먼저 봅니다. [4장](/blog/tools/emulation/driver-cosim/chapter04-cocotb)의 cocotb에서 쓰는 라이브러리가 있습니다.

| 버스 | 라이브러리 | 비고 |
| --- | --- | --- |
| AXI4, AXI4-Lite, AXI-Stream | [cocotbext-axi](https://github.com/alexforencich/cocotbext-axi) | 4장에서 `AxiLiteMaster`를 실행 |
| PCIe | [cocotbext-pcie](https://github.com/alexforencich/cocotbext-pcie) | 실행하지 않음 |
| Ethernet | [cocotbext-eth](https://github.com/alexforencich/cocotbext-eth) | 실행하지 않음 |

가져다 쓸 때도 확인할 것은 같습니다. 통로마다 지연을 줄 수 있는지, 끝없이 기다리지 않는지, 오류 응답을 테스트에 돌려주는지 봅니다. 시험에 쓰는 언어가 C이고 버스가 AXI4-Lite 정도로 단순하면 이 장처럼 직접 만드는 편이 짧습니다.

실제 리눅스 드라이버는 `mmio_write` 대신 `writel`을 부릅니다. 이 함수를 BFM으로 돌리는 헤더는 [8장](/blog/tools/emulation/driver-cosim/chapter08-end-to-end)에서 만듭니다.

## 정리

- BFM으로 통과했다는 말은 **그 BFM의 타이밍에서** 통과했다는 뜻입니다.
- 통로마다 지연을 바꾸면 RTL의 버그가 드러나고, 지연을 없애면 기다리지 않는 드라이버가 드러납니다. 둘 다 돌립니다.
- 멈췄을 때는 규격을 보고 어긴 쪽을 고칩니다. 통과하게 만드는 쪽이 아닙니다.
- 요청을 하나씩만 보내면 읽기와 쓰기가 겹칠 때의 버그는 보이지 않습니다. 겹치는 시험을 따로 둡니다.
- assertion은 버그가 난 자리에서 멈추고, 시간 제한은 아무 일도 일어나지 않는 경우를 잡습니다.

지연 0~3을 다 돌렸다고 증명이 끝난 것은 아닙니다. 이 BFM은 읽기 데이터를 받는 `RREADY`를 늦추지 않고, 쓰기 하나에 `STATUS` 읽기 하나만 겹칩니다. 드라이버나 버스가 그보다 많이 겹쳐 보낸다면 그 경우를 더해야 합니다.

버스가 맞아도 장치가 **계산을** 틀릴 수 있습니다. 다음 장에서는 정답을 계산하는 C 모델을 두고 결과를 비교하는 [UVM과 기준 모델](/blog/tools/emulation/driver-cosim/chapter07-uvm-c-model)을 봅니다.

## 전체 코드

아래 파일을 한 폴더에 저장하고 `bash build.sh`로 빌드합니다. `axil_accel.sv`는 **버그가 있는 처음 포트**이고, `port3.sv`가 끝까지 고친 것입니다. 가져다 쓸 때는 `port3.sv`를 씁니다. `port2.sv`는 본문을 따라 직접 만듭니다. `build.sh`에 파일 이름을 주면 그 포트로 빌드하고, 주지 않으면 `axil_accel.sv`를 씁니다. `accel.sv`는 5장의 것과 같습니다. 빌드할 때 `.c`를 C++로 취급한다는 경고가 한 줄 나오는데, 헤더에 `extern "C"`가 있으므로 그대로 두어도 됩니다.

<details>
<summary>BFM, 드라이버, RTL, monitor와 스크립트</summary>

```cpp title="bfm.cpp"
// bfm.cpp - usage: ./obj_dir/Vaxil_accel old|fixed AW_DELAY W_DELAY B_DELAY [READ_AT] | serial
#include "Vaxil_accel.h"
#include "accel_driver.h"
#include <cstdio>
#include <cstdlib>
#include <cstring>

static VerilatedContext ctx;
static Vaxil_accel dut{&ctx};
static struct { int aw, w, b; bool serial; } opt;    // cycles to wait before each signal
static int read_at = -1;                             // cycle of a write that also starts a read
static const int LIMIT = 1000;                       // cycles before the BFM gives up

static void settle() { dut.clk = 0; dut.eval(); }    // inputs applied, ready/valid visible
static void edge()   { ctx.timeInc(5); dut.clk = 1; dut.eval(); ctx.timeInc(5); }

extern "C" int mmio_write(uint32_t addr, uint32_t value) {
  bool aw_done = false, w_done = false, b_done = false;
  bool ar_done = read_at < 0, r_done = ar_done;      // the extra read of STATUS
  int b_wait = opt.b;
  dut.awaddr = addr;
  dut.wdata = value;
  if (!r_done) dut.araddr = 0x8;
  for (int t = 0; t < LIMIT; ++t) {
    dut.awvalid = !aw_done && t >= opt.aw;
    dut.wvalid  = !w_done && t >= opt.w && (!opt.serial || aw_done);
    dut.bready  = aw_done && w_done && !b_done && b_wait-- <= 0;
    dut.arvalid = !ar_done && t >= read_at;
    dut.rready  = !r_done;
    settle();
    const bool aw = dut.awvalid && dut.awready;      // sampled before the edge
    const bool w  = dut.wvalid && dut.wready;
    const bool b  = dut.bvalid && dut.bready;
    const bool ar = dut.arvalid && dut.arready;
    const bool r  = dut.rvalid && dut.rready;
    edge();
    aw_done |= aw;
    w_done |= w;
    b_done |= b;
    ar_done |= ar;
    r_done |= r;
    if (b_done && r_done) { dut.bready = 0; dut.rready = 0; return 0; }
  }
  std::printf("[%llu] BFM: write 0x%x timed out, aw %d, w %d\n",
              (unsigned long long)ctx.time(), addr, aw_done, w_done);
  return -1;
}

extern "C" int mmio_read(uint32_t addr, uint32_t *value) {
  bool ar_done = false;
  dut.araddr = addr;
  for (int t = 0; t < LIMIT; ++t) {
    dut.arvalid = !ar_done;
    dut.rready = 1;
    settle();
    const bool ar = dut.arvalid && dut.arready;
    const bool r  = dut.rvalid && dut.rready;
    const uint32_t data = dut.rdata;
    edge();
    ar_done |= ar;
    if (r) { dut.rready = 0; *value = data; return 0; }
  }
  std::printf("[%llu] BFM: read 0x%x timed out\n", (unsigned long long)ctx.time(), addr);
  return -1;
}

int main(int argc, char **argv) {
  if (argc < 3) return 2;
  ctx.commandArgs(argc, argv);
  opt.serial = !std::strcmp(argv[2], "serial");
  if (!opt.serial && argc >= 5) { opt.aw = atoi(argv[2]); opt.w = atoi(argv[3]); opt.b = atoi(argv[4]); }
  if (!opt.serial && argc >= 6 && argv[5][0] != '+') read_at = atoi(argv[5]);
  dut.rst = 1; settle(); edge(); settle(); edge();
  dut.rst = 0;
  const int rc = accel_run(500, !std::strcmp(argv[1], "fixed"));
  std::printf("%s\n", rc == 0 ? "pass" : rc == -2 ? "FAIL: never done" : "FAIL: bus");
  return rc != 0;
}
```
```c title="accel_driver.h"
#pragma once
#include <stdbool.h>
#include <stdint.h>
#ifdef __cplusplus
extern "C" {
#endif
int mmio_write(uint32_t addr, uint32_t value);      // implemented by the BFM
int mmio_read(uint32_t addr, uint32_t *value);
int accel_run(uint32_t len, bool wait_config);      // 0, or a negative number
#ifdef __cplusplus
}
#endif
```
```c title="accel_driver.c"
// accel_driver.c - the driver under test; it only sees registers
#include "accel_driver.h"

enum { LEN = 0x0, CTRL = 0x4, STATUS = 0x8 };
enum { START = 1 };                    // CTRL
enum { DONE = 1, CFG_BUSY = 2 };       // STATUS

int accel_run(uint32_t len, bool wait_config) {
    uint32_t status;
    if (mmio_write(LEN, len)) return -1;
    if (wait_config)
        do { if (mmio_read(STATUS, &status)) return -1; } while (status & CFG_BUSY);
    if (mmio_write(CTRL, START)) return -1;
    for (int polls = 0; polls < 1000; polls++) {
        if (mmio_read(STATUS, &status)) return -1;
        if (status & DONE) return 0;
    }
    return -2;                         // the block never finished
}
```
```systemverilog title="axil_accel.sv"
// axil_accel.sv - AXI4-Lite port in front of chapter 5's accel
module axil_accel (
  input  logic        clk, rst,
  input  logic        awvalid, output logic awready, input logic [3:0]  awaddr,
  input  logic        wvalid,  output logic wready,  input logic [31:0] wdata,
  output logic        bvalid,  input  logic bready,
  input  logic        arvalid, output logic arready, input logic [3:0]  araddr,
  output logic        rvalid,  input  logic rready,  output logic [31:0] rdata
);
  logic        write;
  logic [3:0]  addr, aw_last;
  logic [31:0] value;

  assign awready = 1;
  assign wready  = 1;
  assign arready = !rvalid;
  assign write   = wvalid;
  assign addr    = arvalid ? araddr : awvalid ? awaddr : aw_last;

  accel u_accel (.clk, .rst, .write, .addr, .wdata, .rdata(value));

  always_ff @(posedge clk)
    if (rst) begin
      bvalid <= 0; rvalid <= 0; aw_last <= 0;
    end else begin
      if (awvalid) aw_last <= awaddr;
      bvalid <= wvalid;
      if (arvalid && arready) begin rvalid <= 1; rdata <= value; end
      else if (rready) rvalid <= 0;
    end
endmodule
```
```systemverilog title="port3.sv"
// port3.sv - the repaired port; same module name as axil_accel.sv
module axil_accel (
  input  logic        clk, rst,
  input  logic        awvalid, output logic awready, input logic [3:0]  awaddr,
  input  logic        wvalid,  output logic wready,  input logic [31:0] wdata,
  output logic        bvalid,  input  logic bready,
  input  logic        arvalid, output logic arready, input logic [3:0]  araddr,
  output logic        rvalid,  input  logic rready,  output logic [31:0] rdata
);
  logic        write;
  logic [3:0]  addr;
  logic [31:0] value;

  logic        ready;
  assign awready = ready;
  assign wready  = ready;
  logic        ar_ready;
  assign arready = ar_ready;
  assign write   = ready;
  assign addr    = write ? awaddr : araddr;

  accel u_accel (.clk, .rst, .write, .addr, .wdata, .rdata(value));

  always_ff @(posedge clk)
    if (rst) begin
      ready <= 0; ar_ready <= 0; bvalid <= 0; rvalid <= 0;
    end else begin
      ready <= awvalid && wvalid && !ready && !bvalid;   // take both in the same cycle
      if (ready) bvalid <= 1;
      else if (bready) bvalid <= 0;
      ar_ready <= arvalid && !ar_ready && !rvalid
         && !(awvalid && wvalid && !ready && !bvalid);   // wait only while a write is taken
      if (arvalid && arready) begin rvalid <= 1; rdata <= value; end
      else if (rready) rvalid <= 0;
    end
endmodule
```
```systemverilog title="axil_monitor.sv"
// axil_monitor.sv - watches the bus, drives nothing
module axil_monitor (
  input logic clk, rst,
  input logic awvalid, awready, input logic [3:0]  awaddr,
  input logic wvalid,  wready,  input logic [31:0] wdata,
  input logic bvalid,  bready
);
  int aw_count, w_count, b_count;
  always_ff @(posedge clk)
    if (rst) begin aw_count <= 0; w_count <= 0; b_count <= 0; end
    else begin
      aw_count <= aw_count + int'(awvalid && awready);
      w_count  <= w_count  + int'(wvalid && wready);
      b_count  <= b_count  + int'(bvalid && bready);
    end

  default clocking @(posedge clk); endclocking
  default disable iff (rst);
  aw_stable: assert property (awvalid && !awready |=> awvalid && $stable(awaddr))
    else $error("AWVALID or AWADDR changed before AWREADY");
  w_stable: assert property (wvalid && !wready |=> wvalid && $stable(wdata))
    else $error("WVALID or WDATA changed before WREADY");
  b_held: assert property (bvalid && !bready |=> bvalid)
    else $error("BVALID dropped before BREADY");
  b_last: assert property (bvalid |-> aw_count > b_count && w_count > b_count)
    else $error("BVALID before both AW and W");
  b_late: assert property (aw_count > b_count && w_count > b_count |-> ##[0:16] bvalid)
    else $error("no BVALID within 16 cycles of AW and W");
endmodule

bind axil_accel axil_monitor u_monitor (.*);
```
```systemverilog title="accel.sv"
// accel.sv - the real block: LEN needs 3 cycles, and START is dropped meanwhile
module accel (
  input  logic        clk, rst,
  input  logic        write,
  input  logic [3:0]  addr,
  input  logic [31:0] wdata,
  output logic [31:0] rdata
);
  logic [31:0] len, left;
  logic [1:0]  cfg;
  logic        busy, done;

  assign rdata = (addr == 4'h8) ? {30'b0, cfg != 0, done} : 32'b0;

  always_ff @(posedge clk) begin
    if (rst) begin
      len <= 0; left <= 0; cfg <= 0; busy <= 0; done <= 0;
    end else begin
      if (cfg != 0) cfg <= cfg - 1;
      if (busy) begin
        left <= left - 1;
        if (left == 1) begin busy <= 0; done <= 1; end
      end
      if (write && addr == 4'h0) begin len <= wdata; cfg <= 3; end
      if (write && addr == 4'h4 && wdata[0] && cfg == 0) begin
        left <= len; busy <= 1; done <= 0;
      end
    end
  end
endmodule
```
```bash title="build.sh"
# usage: bash build.sh [PORT_FILE]
verilator --cc --exe --build --assert -Wno-fatal --top-module axil_accel -CFLAGS "-std=c++17 -I$PWD" \
    "${1:-axil_accel.sv}" accel.sv axil_monitor.sv bfm.cpp accel_driver.c > build.log
```
```bash title="sweep.sh"
# usage: bash sweep.sh old|fixed [READ_AT]   try every delay from 0 to 3 on AW, W and B
for aw in 0 1 2 3; do for w in 0 1 2 3; do for b in 0 1 2 3; do
  result=$(./obj_dir/Vaxil_accel $1 $aw $w $b $2 2>&1 | grep -oE '^pass|^FAIL.*|u_monitor\.[a-z_]+')
  echo "$aw $w $b $result"
done; done; done
```
</details>

버스 포트에서 `AWPROT`, `ARPROT`, `WSTRB`, `BRESP`, `RRESP`는 뺐습니다. 실제 AXI4-Lite 장치에 붙일 때는 필요합니다. 특히 BFM은 `BRESP`와 `RRESP`를 읽어 오류 응답을 드라이버에 돌려줘야 합니다. 그러지 않으면 없는 주소에 써도 성공으로 보입니다.

## 1차 자료와 실행 환경

- [Arm AMBA AXI and ACE Protocol Specification, IHI 0022E](https://documentation-service.arm.com/static/6425706579edab6d64fb6f54): A3.1.1 조합 경로 금지, A3.2.1 handshake, A3.3과 A3.3.1 통로 사이의 관계, B1.1 AXI4-Lite

시뮬레이터는 Verilator만 실행했습니다. slave BFM과 DMA는 이 장에서 만들지 않았습니다.

## 관련 항목

- [Ch 5: SystemC TLM](/blog/tools/emulation/driver-cosim/chapter05-systemc-tlm) — 버스 신호를 생략하고 같은 가속기를 빠르게 돌리기
- [Ch 7: UVM C Reference Model](/blog/tools/emulation/driver-cosim/chapter07-uvm-c-model) — 계산 결과를 기준 모델과 비교하기
- [Ch 8: End-to-End](/blog/tools/emulation/driver-cosim/chapter08-end-to-end) — BFM을 드라이버, pytest와 묶기
- [Performance Engineering: AXI 동시 요청 수와 읽기 대역폭](/blog/embedded/performance-engineering/part3-01-bus-architecture) — 여러 요청을 겹쳐 보낼 때의 AXI
