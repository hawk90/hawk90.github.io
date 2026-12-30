---
title: "End-to-End Driver + RTL Co-simulation — 실전 통합 흐름"
slug: "tools/emulation/driver-cosim/chapter08-end-to-end"
date: 2026-05-22T09:08:00
description: "커널 API로 쓴 드라이버를 고치지 않고 RTL에 붙입니다. 인터럽트 핸들러를 언제 불러야 하는지, 시험대의 규칙에 따라 드라이버 버그가 어떻게 숨는지를 실행 결과로 봅니다."
series: "Driver-RTL Co-simulation"
seriesOrder: 8
tags: [cosim, end-to-end, verilator, driver-integration, ci]
draft: false
topics: ["tools", "tools/emulation"]
---

`readl`과 `writel`, `spin_lock_irqsave`를 쓰는 Linux 드라이버가 있습니다. 이 소스를 고치지 않고 RTL에 붙여 돌리려면 무엇을 갈아 끼워야 할까요? 그리고 RTL의 인터럽트 선이 켜지면 핸들러를 언제 불러야 할까요?

두 번째 질문이 더 어렵습니다. 부르는 시점을 잘못 잡으면 멀쩡한 드라이버가 죽거나, 버그가 있는 드라이버가 통과합니다. 이 장은 작은 장치 하나로 멀쩡한 드라이버가 죽는 경우, 버그를 잡는 경우, 버그를 놓치는 경우를 모두 돌려 봅니다. 파일은 [글 끝](#전체-코드)에 있고 macOS에서 Verilator 5.054로 실행했습니다. Linux에서는 빌드하지 않았습니다.

## 무엇을 붙이나

장치 `aristos1`은 작업을 하나 맡으면 다음 사이클에 끝내고 인터럽트를 겁니다. 버스는 [6장](/blog/tools/emulation/driver-cosim/chapter06-bfm)에서 다룬 AXI4-Lite입니다.

| 오프셋 | 이름 | 뜻 |
|---|---|---|
| `0x00` | `ID` | 읽기 전용. `0xA1A1A101` |
| `0x04` | `SCRATCH` | 읽고 쓰는 시험용 값 |
| `0x08` | `START` | 1을 쓰면 작업 시작 |
| `0x0C` | `STATUS` | 비트 0이 완료. 1을 쓰면 지워짐 |

인터럽트 선 `irq`는 완료 비트가 1인 동안 계속 켜져 있습니다. 이런 방식을 레벨(level) 인터럽트라고 합니다.

![위에서 아래로 시험 코드, aristos1.c, 가짜 커널 헤더, harness.cpp, aristos1.sv가 이어진다. RTL의 irq 선은 harness로 돌아가고, harness는 버스 접근이 끝난 뒤 aristos1.c의 핸들러를 부른다](/images/blog/driver-cosim/diagrams/ch08-cosim-process.svg)

모두 한 프로그램, 한 스레드입니다. 위 그림에서 직접 만드는 것은 파란 상자 둘입니다. 하나는 커널 헤더를 흉내 낸 `kshim`이고, 다른 하나는 함수 호출을 버스 신호로 바꾸는 `harness.cpp`입니다.

## 드라이버는 두고 헤더를 바꿉니다

커널의 `readl`은 헤더에 든 인라인 함수입니다. 링크할 때 바꿔치기할 수 없으므로 헤더를 바꿉니다. `kshim/linux/io.h`를 만들고 컴파일러에 `-Ikshim`을 주면, 드라이버의 `#include <linux/io.h>`가 이 파일을 읽습니다.

```c
static inline u32 readl(const volatile void __iomem *addr) { return cosim_readl((uintptr_t)addr); }
static inline void writel(u32 value, volatile void __iomem *addr) { cosim_writel((uintptr_t)addr, value); }
```

드라이버 소스에는 `#ifdef COSIM`이 들어가지 않습니다. 시험용 분기가 섞이면 시험한 코드와 출시할 코드가 달라지기 때문입니다.

드라이버 전체를 이렇게 옮길 수는 없습니다. `pci_register_driver`나 `request_irq`까지 흉내 내기 시작하면 커널을 새로 쓰게 됩니다. 레지스터를 다루는 핵심 코드를 `aristos1.c`로 떼어 두고, 커널에 등록하는 코드는 다른 파일에 남깁니다. 핵심이 쓰는 헤더만 만듭니다. 여기서는 다섯 개, 모두 합쳐 39줄입니다.

## 핸들러는 언제 부르나

### 신호를 본 즉시 부르면 죽습니다

RTL을 한 사이클 진행하는 함수가 `tick()`입니다. 여기서 `irq`를 보자마자 핸들러를 부르는 것이 자연스러워 보입니다. `-DISR_IN_TICK`으로 그렇게 빌드했습니다.

```text
$ bash build.sh -DISR_IN_TICK && pytest -q -m "not slow"
cosim: register access started inside another access at cycle 5
```

드라이버가 `START`에 쓰면 harness는 버스 신호를 켜고 응답이 올 때까지 `tick()`을 부릅니다. 장치는 그 응답이 끝나기 전에 `irq`를 켭니다. 이때 핸들러가 `STATUS`를 읽으려고 같은 버스 신호를 또 건드립니다. 드라이버의 잘못이 아니라 시험대의 잘못입니다. 실제 CPU에서도 인터럽트는 한 명령의 중간이 아니라 명령과 명령 사이에 들어옵니다.

이 검사가 없었다면 버스 신호가 조용히 섞여 엉뚱한 값이 나왔을 것입니다. harness는 `bus_busy`로 겹친 접근을 찾아 바로 멈춥니다.

### 접근이 끝난 뒤에 부릅니다

그래서 `access()`는 버스를 정리한 다음 마지막에 `deliver_irq()`를 부릅니다. `EDGE_IRQ` 부분은 뒤에서 씁니다.

```cpp
static void deliver_irq() {
  if (!ready || bus_busy || irq_off || in_isr) return;
#ifdef EDGE_IRQ
  const bool rose = dut->irq && !last_irq;
  last_irq = dut->irq;
  if (!rose) return;
#endif
  in_isr = true;
  int calls = 0;
  do {
    if (++calls > 100) die("irq still high after 100 handler calls");
    aristos1_isr(1, &dev);
#ifdef EDGE_IRQ
    last_irq = dut->irq;
    break;
#endif
  } while (dut->irq);                                 // level: call again until it drops
  in_isr = false;
}
```

부르지 않는 조건이 넷입니다. 드라이버 초기화 전, 버스 접근 중, 인터럽트를 막은 구간, 이미 핸들러 안인 경우입니다. 넷 중 셋째가 다음 버그를 찾아냅니다.

## 잠금을 빼면 어떻게 되나

드라이버는 작업을 시작하면서 `busy`를 켜고, 핸들러는 끝나면 `busy`를 끕니다. 두 줄이라 순서가 문제없어 보입니다.

```c
void aristos1_start(struct aristos1 *d)
{
#ifdef BUG_NO_LOCK
	writel(1, d->regs + REG_START);
	d->busy = true;
#else
	unsigned long flags;

	spin_lock_irqsave(&d->lock, flags);
	writel(1, d->regs + REG_START);
	d->busy = true;
	spin_unlock_irqrestore(&d->lock, flags);
#endif
}
```

`-DBUG_NO_LOCK`으로 잠금을 뺐습니다.

```text
$ bash build.sh -DBUG_NO_LOCK && pytest -q -m "not slow"
FF
    def test_one_job(dev):
        dev.cosim_start()
        assert dev.cosim_done() == 1
>       assert dev.cosim_busy() == 0
E       AssertionError: assert 1 == 0
```

작업은 끝났는데(`done`이 1) `busy`가 1로 남았습니다. `writel`이 끝나자마자 인터럽트가 들어와 핸들러가 `busy`를 0으로 만들고, 돌아온 `aristos1_start()`가 다시 1로 덮었습니다. 실제 드라이버라면 다음 작업을 영원히 기다립니다.

`spin_lock_irqsave`는 이 구간에서 인터럽트를 막습니다. 그래서 `kshim`의 잠금도 빈 매크로로 두면 안 됩니다. 빈 매크로라면 올바른 드라이버도 이 버그와 똑같이 실패합니다. [1장](/blog/tools/emulation/driver-cosim/chapter01-why-cosim)의 시험대에서는 잠금이 없어도 틀리지 않았습니다. 거기서는 시험 코드가 드라이버 함수 밖에서 핸들러를 불렀고, 여기서는 드라이버 함수 안의 레지스터 접근 직후에도 부르기 때문입니다. 여기서는 `irq_off`를 켰다가, 풀 때 밀린 인터럽트를 전달합니다. 잠금을 두 번 잡으면 `spinlock taken twice`로 멈춥니다.

이 버그는 장치가 충분히 빨라서 보였습니다. 작업에 100사이클이 걸리는 장치라면 두 줄이 먼저 끝나 이 순서가 나오지 않습니다. 이 시험대는 레지스터에 접근할 때만 시계가 가므로, 그런 장치를 시험하려면 `tick()`과 `deliver_irq()`를 정해진 횟수만큼 부르는 함수를 더해야 합니다. 버스 응답을 늦춰 가며 돌리는 방법은 [6장](/blog/tools/emulation/driver-cosim/chapter06-bfm)에 있습니다.

## 시험대가 버그를 숨기는 경우

핸들러가 `STATUS`에 1을 쓰지 않으면 인터럽트 선이 꺼지지 않습니다. 실제 시스템에서는 핸들러가 끝나자마자 다시 불려 CPU가 거기에 묶입니다. `-DBUG_NO_ACK`로 이 줄을 뺐습니다.

```text
$ bash build.sh -DBUG_NO_ACK && pytest -q -m "not slow"
cosim: irq still high after 100 handler calls at cycle 206
```

`deliver_irq()`는 선이 켜져 있는 동안 핸들러를 다시 부르고, 100번이 넘으면 멈춥니다. 100은 이 시험대가 정한 값입니다.

이번에는 같은 드라이버를 `-DEDGE_IRQ`로 함께 빌드합니다. 선이 0에서 1로 바뀔 때만 핸들러를 한 번 부르는 방식입니다. 시험대를 만들 때 이렇게 쓰기 쉽습니다. 코드가 더 짧고 무한 반복 걱정도 없기 때문입니다.

```text
$ bash build.sh -DBUG_NO_ACK -DEDGE_IRQ && pytest -q -m "not slow"
.F
>       assert dev.cosim_done() == 2
E       AssertionError: assert 1 == 2
```

작업 하나짜리 시험이 통과했습니다. 버그는 그대로인데 `done`은 1이고 `busy`는 0입니다. 둘째 작업에서야 선이 새로 켜지지 않아 드러납니다. 시험이 하나뿐이었다면 이 드라이버는 통과한 채 보드로 갔을 것입니다.

그러니 harness의 인터럽트 방식은 장치의 사양과 인터럽트 컨트롤러 설정에 맞춥니다. 장치 트리나 `request_irq`에 레벨이라고 적을 장치라면 시험대도 레벨이어야 합니다. 그리고 완료, 오류 같은 사건은 두 번 이상 일으켜 봅니다.

## 통과했다는 말의 범위

버그 없는 드라이버는 이렇게 끝납니다.

```text
$ bash build.sh && pytest -q -m "not slow"
..
2 passed, 1 deselected in 0.31s
```

작업 10만 번짜리 `slow` 시험은 600,004사이클이고, 세 번 돌려 0.31~0.59초가 걸렸습니다. 같은 속도라면 1 GHz로 도는 칩의 1초, 곧 10억 사이클에 9~16분이 걸립니다. 몇 초 이상 이어지는 부하 시험은 FPGA로 보냅니다. 이 통과가 말해 주는 것과 말해 주지 않는 것을 나눠 봅니다.

| 확인한 것 | 이 시험대에서는 보이지 않는 것 |
|---|---|
| 오프셋, 비트, 쓰는 순서가 RTL과 맞음 | `probe`, `remove`, 장치 트리처럼 커널에 등록하는 코드 |
| 핸들러가 레지스터 접근 사이에 들어와도 됨 | 일반 메모리만 고치는 두 줄 사이에 들어오는 경우 |
| 인터럽트를 막아야 할 구간을 막음 | 다른 CPU와 동시에 실행되는 경우 |
| 인터럽트 선이 실제로 꺼짐 | PCI처럼 `writel`이 장치에 늦게 도착하는 버스 |

첫 줄 오른쪽은 실제 커널에 올려 봐야 합니다. QEMU의 가상 장치나 FPGA 보드를 씁니다. 마지막 줄도 중요합니다. PCI에서는 핸들러가 `STATUS`를 지우는 쓰기가 도착하기 전에 끝날 수 있어, 같은 인터럽트가 한 번 더 들어오기도 합니다. 여기의 `writel`은 장치가 받은 뒤에야 돌아오므로 이 문제를 볼 수 없습니다. `kshim`은 `__iomem`도 빈 매크로로 두므로 포인터를 잘못 쓴 코드는 커널 빌드의 `sparse` 검사로 찾습니다.

## CI에 올리기

시험이 실패하면 pytest가 0이 아닌 값으로 끝나고, harness가 `die()`로 멈출 때도 3으로 끝납니다. CI는 이 값만 봅니다. `die()`는 프로세스를 끝내므로 뒤의 시험은 돌지 않습니다. `pytest.ini`의 `-s`가 없으면 그 메시지도 pytest가 붙잡은 채 사라집니다.

아래 설정은 실행하지 않았습니다.

```yaml title=".github/workflows/cosim.yml"
name: cosim
on:
  push:
  schedule:
    - cron: "0 18 * * *"   # 03:00 in Korea; schedules run in UTC

jobs:
  cosim:
    runs-on: ubuntu-26.04
    timeout-minutes: 15
    steps:
      - uses: actions/checkout@v4
      - run: sudo apt-get update && sudo apt-get install -y verilator python3-pytest
      - run: verilator --version && bash build.sh
      - run: python3 -m pytest -q -m "not slow"
      - if: github.event_name == 'schedule'
        run: python3 -m pytest -q -m slow
```

`ubuntu-latest` 대신 Ubuntu 버전을 적었습니다. `ubuntu-latest`가 다음 버전으로 옮겨 가면 Verilator 버전도 함께 바뀌기 때문입니다. Ubuntu 26.04의 패키지는 5.032라서 이 글의 5.054와 다릅니다. 처음 올릴 때 여기서 빌드가 멈추면 버전부터 비교합니다.

CI에 올리기 전에 시험이 정말 실패할 수 있는지도 확인합니다. `build.sh`에 `-DBUG_NO_LOCK`과 `-DBUG_NO_ACK`를 하나씩 줘서 빨간불이 켜지는지 봅니다. 늘 초록인 시험은 아무것도 말해 주지 않습니다.

## 막혔을 때

| 메시지나 증상 | 먼저 볼 것 |
|---|---|
| `register access started inside another access` | 핸들러를 `tick()`이나 버스 접근 도중에 부르고 있음. harness를 고침 |
| `irq still high after 100 handler calls` | 핸들러가 원인 비트를 지우는지. 지운다면 오프셋과 비트, 그다음 RTL의 지우기 조건 |
| `no response within 1000 cycles` | 6장의 순서로 어느 통로의 handshake가 끝나지 않았는지 |
| `ID register does not match` | 주소 연결과 리셋. 읽기 통로만의 문제인지 `SCRATCH`로 확인 |
| 하나만 돌리면 통과, 이어 돌리면 실패 | 시험 사이에 남은 상태. `cosim_reset()`이 harness의 변수까지 지우는지 |
| `Attempt to create model using a bad/deleted VerilatedContext pointer` | 모델보다 `VerilatedContext`를 먼저 지움. 모델을 먼저 지움 |
| macOS에서 `Undefined symbols` | `libverilated.a`가 선택적으로 찾는 함수. `build.sh`의 `-undefined dynamic_lookup` |

## 정리

- 드라이버 소스는 그대로 두고 `-I`로 가짜 커널 헤더를 먼저 읽게 합니다. 레지스터를 다루는 핵심만 떼어 냅니다.
- 핸들러는 버스 접근이 끝난 뒤에 부릅니다. 인터럽트를 막은 구간에서는 미뤘다가 풀릴 때 부릅니다.
- 시험대의 인터럽트 방식이 장치와 다르면 버그가 있는 드라이버도 통과합니다.
- 버그를 일부러 넣어 시험이 실패하는 것을 본 다음 CI에 올립니다.

이 시험대를 넘은 드라이버는 다음으로 실제 커널에 올립니다. 어떤 버그를 어디서 돌릴지는 [1장](/blog/tools/emulation/driver-cosim/chapter01-why-cosim)의 순서를 따릅니다. 장치가 계산한 값까지 확인하려면 [7장](/blog/tools/emulation/driver-cosim/chapter07-uvm-c-model)의 기준 모델을 이 harness에 붙입니다.

## 전체 코드

`kshim/linux/` 폴더를 만들고 파일을 제목의 경로대로 저장합니다. C++ 컴파일러와 Verilator, `pytest`가 필요합니다. `bash build.sh`로 빌드하고 `pytest -m "not slow"`로 돌립니다. 10만 번짜리 시험은 `pytest -m slow`입니다. `build.sh` 뒤에 `-D` 옵션을 붙이면 본문의 다른 경우가 됩니다.

<details>
<summary>RTL, 드라이버, 가짜 헤더, harness, 시험, 빌드 스크립트</summary>

```systemverilog title="aristos1.sv"
// aristos1.sv - AXI4-Lite slave: ID, SCRATCH, START, STATUS (write 1 to clear)
module aristos1 (
  input  logic        clk, rst_n,
  input  logic [3:0]  awaddr,  input logic awvalid, output logic awready,
  input  logic [31:0] wdata,   input logic wvalid,  output logic wready,
  output logic        bvalid,  input logic bready,
  input  logic [3:0]  araddr,  input logic arvalid, output logic arready,
  output logic [31:0] rdata,   output logic rvalid, input logic rready,
  output logic        irq
);
  localparam logic [31:0] ID = 32'hA1A1_A101;
  logic [31:0] scratch;
  logic        done;
  logic        write, read;

  assign write   = awvalid && wvalid && !bvalid;   // take address and data together
  assign awready = write;
  assign wready  = write;
  assign read    = arvalid && !rvalid;
  assign arready = read;
  assign irq     = done;                           // level: high until software clears it

  always_ff @(posedge clk)
    if (!rst_n) begin
      scratch <= '0; done <= 1'b0; bvalid <= 1'b0; rvalid <= 1'b0; rdata <= '0;
    end else begin
      if (bvalid && bready) bvalid <= 1'b0;
      if (rvalid && rready) rvalid <= 1'b0;
      if (write) begin
        bvalid <= 1'b1;
        case (awaddr)
          4'h4: scratch <= wdata;
          4'h8: if (wdata[0]) done <= 1'b1;        // START: the job takes one cycle
          4'hC: if (wdata[0]) done <= 1'b0;
          default: ;
        endcase
      end
      if (read) begin
        rvalid <= 1'b1;
        case (araddr)
          4'h0: rdata <= ID;
          4'h4: rdata <= scratch;
          4'hC: rdata <= {31'b0, done};
          default: rdata <= '0;
        endcase
      end
    end
endmodule
```

```c title="aristos1.h"
#ifndef ARISTOS1_H
#define ARISTOS1_H
#include <linux/interrupt.h>
#include <linux/io.h>
#include <linux/spinlock.h>
#include <linux/types.h>

struct aristos1 {
	void __iomem *regs;
	spinlock_t lock;
	bool busy;
	unsigned int done;
};

int aristos1_init(struct aristos1 *d, void __iomem *regs);
void aristos1_start(struct aristos1 *d);
irqreturn_t aristos1_isr(int irq, void *dev_id);
#endif
```

```c title="aristos1.c"
#include "aristos1.h"
#include <linux/errno.h>

#define REG_ID      0x00
#define REG_START   0x08
#define REG_STATUS  0x0C
#define ARISTOS1_ID 0xA1A1A101u

int aristos1_init(struct aristos1 *d, void __iomem *regs)
{
	d->regs = regs;
	d->busy = false;
	d->done = 0;
	spin_lock_init(&d->lock);
	return readl(d->regs + REG_ID) == ARISTOS1_ID ? 0 : -ENODEV;
}

void aristos1_start(struct aristos1 *d)
{
#ifdef BUG_NO_LOCK
	writel(1, d->regs + REG_START);
	d->busy = true;
#else
	unsigned long flags;

	spin_lock_irqsave(&d->lock, flags);
	writel(1, d->regs + REG_START);
	d->busy = true;
	spin_unlock_irqrestore(&d->lock, flags);
#endif
}

irqreturn_t aristos1_isr(int irq, void *dev_id)
{
	struct aristos1 *d = dev_id;

	if (!(readl(d->regs + REG_STATUS) & 1))
		return IRQ_NONE;
#ifndef BUG_NO_ACK
	writel(1, d->regs + REG_STATUS);
#endif
	spin_lock(&d->lock);
	d->busy = false;
	d->done++;
	spin_unlock(&d->lock);
	return IRQ_HANDLED;
}
```

```c title="kshim/linux/types.h"
#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
typedef uint32_t u32;
#define __iomem
```

```c title="kshim/linux/errno.h"
#pragma once
#define ENODEV 19
```

```c title="kshim/linux/io.h"
#pragma once
#include <linux/types.h>
#ifdef __cplusplus
extern "C" {
#endif
u32 cosim_readl(uintptr_t addr);
void cosim_writel(uintptr_t addr, u32 value);
#ifdef __cplusplus
}
#endif
static inline u32 readl(const volatile void __iomem *addr) { return cosim_readl((uintptr_t)addr); }
static inline void writel(u32 value, volatile void __iomem *addr) { cosim_writel((uintptr_t)addr, value); }
```

```c title="kshim/linux/interrupt.h"
#pragma once
typedef enum { IRQ_NONE, IRQ_HANDLED } irqreturn_t;
```

```c title="kshim/linux/spinlock.h"
#pragma once
typedef struct { int held; } spinlock_t;
#ifdef __cplusplus
extern "C" {
#endif
unsigned long cosim_irq_save(void);
void cosim_irq_restore(unsigned long flags);
void cosim_lock(spinlock_t *lock);
void cosim_unlock(spinlock_t *lock);
#ifdef __cplusplus
}
#endif
#define spin_lock_init(l)                 ((l)->held = 0)
#define spin_lock(l)                      cosim_lock(l)
#define spin_unlock(l)                    cosim_unlock(l)
#define spin_lock_irqsave(l, flags)       do { (flags) = cosim_irq_save(); cosim_lock(l); } while (0)
#define spin_unlock_irqrestore(l, flags)  do { cosim_unlock(l); cosim_irq_restore(flags); } while (0)
```

```cpp title="harness.cpp"
// harness.cpp - turns register accesses into AXI4-Lite cycles and delivers the interrupt
#include "Varistos1.h"
extern "C" {
#include "aristos1.h"
}
#include <cstdio>
#include <cstdlib>
#include <memory>

static std::unique_ptr<VerilatedContext> ctx;
static std::unique_ptr<Varistos1> dut;
static struct aristos1 dev;
static bool bus_busy, irq_off, in_isr, ready, last_irq;
static unsigned long cycles;

[[noreturn]] static void die(const char *why) {
  std::fprintf(stderr, "cosim: %s at cycle %lu\n", why, cycles);
  std::exit(3);
}

static void deliver_irq() {
  if (!ready || bus_busy || irq_off || in_isr) return;
#ifdef EDGE_IRQ
  const bool rose = dut->irq && !last_irq;
  last_irq = dut->irq;
  if (!rose) return;
#endif
  in_isr = true;
  int calls = 0;
  do {
    if (++calls > 100) die("irq still high after 100 handler calls");
    aristos1_isr(1, &dev);
#ifdef EDGE_IRQ
    last_irq = dut->irq;
    break;
#endif
  } while (dut->irq);                                 // level: call again until it drops
  in_isr = false;
}

static void tick() {
  dut->clk = 0; dut->eval();
  dut->clk = 1; dut->eval();
  ++cycles;
#ifdef ISR_IN_TICK
  if (ready && dut->irq && !in_isr) { in_isr = true; aristos1_isr(1, &dev); in_isr = false; }
#endif
}

static uint32_t access(bool write, uintptr_t addr, uint32_t value) {
  if (bus_busy) die("register access started inside another access");
  if (addr & ~uintptr_t{0xC}) die("access outside the register block");
  bus_busy = true;
  uint32_t data = 0;
  if (write) {
    dut->awaddr = addr; dut->wdata = value; dut->awvalid = dut->wvalid = 1; dut->bready = 1;
  } else {
    dut->araddr = addr; dut->arvalid = 1; dut->rready = 1;
  }
  bool accepted = false, finished = false;
  for (int n = 0; n < 1000 && !finished; ++n) {
    dut->clk = 0; dut->eval();                        // look at the handshake before the edge
    const bool take = write ? dut->awready && dut->wready : dut->arready;
    const bool reply = write ? dut->bvalid : dut->rvalid;
    if (reply) data = dut->rdata;
    tick();
    if (!accepted && take) { accepted = true; dut->awvalid = dut->wvalid = dut->arvalid = 0; }
    if (reply) finished = true;
  }
  if (!finished) die("no response within 1000 cycles");
  dut->bready = dut->rready = 0;
  bus_busy = false;
  deliver_irq();                                      // like a CPU, between two accesses
  return data;
}

extern "C" {
u32 cosim_readl(uintptr_t addr) { return access(false, addr, 0); }
void cosim_writel(uintptr_t addr, u32 value) { access(true, addr, value); }

unsigned long cosim_irq_save(void) { const bool was = irq_off; irq_off = true; return was; }
void cosim_irq_restore(unsigned long flags) { irq_off = flags; deliver_irq(); }
void cosim_lock(spinlock_t *lock) { if (lock->held) die("spinlock taken twice"); lock->held = 1; }
void cosim_unlock(spinlock_t *lock) { lock->held = 0; }

int cosim_reset(void) {
  dut.reset();                                        // the old model still points at the old context
  ctx = std::make_unique<VerilatedContext>();
  dut = std::make_unique<Varistos1>(ctx.get());
  bus_busy = irq_off = in_isr = ready = last_irq = false; cycles = 0;
  dut->rst_n = 0; tick(); tick(); dut->rst_n = 1;
  const int rc = aristos1_init(&dev, nullptr);        // register block starts at address 0
  ready = rc == 0;
  return rc;
}
void cosim_start(void) { aristos1_start(&dev); }
int cosim_busy(void) { return dev.busy; }
unsigned cosim_done(void) { return dev.done; }
unsigned long cosim_cycles(void) { return cycles; }
}
```

```python title="test_aristos1.py"
import ctypes
import os
import pytest

lib = ctypes.CDLL(os.environ.get("COSIM_LIB", "./libcosim.so"))
lib.cosim_cycles.restype = ctypes.c_ulong

@pytest.fixture
def dev():
    assert lib.cosim_reset() == 0, "ID register does not match"
    return lib

def test_one_job(dev):
    dev.cosim_start()
    assert dev.cosim_done() == 1
    assert dev.cosim_busy() == 0

def test_two_jobs(dev):
    dev.cosim_start()
    dev.cosim_start()
    assert dev.cosim_done() == 2
    assert dev.cosim_busy() == 0

@pytest.mark.slow
def test_many_jobs(dev):
    for _ in range(100_000):
        dev.cosim_start()
    assert dev.cosim_done() == 100_000
    print(f"\n{dev.cosim_cycles()} cycles")
```

```ini title="pytest.ini"
[pytest]
addopts = -s
markers =
    slow: long run, not part of every push
```

```bash title="build.sh"
#!/usr/bin/env bash
# usage: build.sh [-DBUG_NO_LOCK | -DBUG_NO_ACK | -DISR_IN_TICK | -DEDGE_IRQ]...
set -euo pipefail
verilator --cc --build -Wall -CFLAGS -fPIC aristos1.sv > build.log || { cat build.log; exit 1; }
root=$(verilator --getenv VERILATOR_ROOT)/include
case $(uname -s) in
  Darwin) weak=(-Wl,-undefined,dynamic_lookup) ;;   # optional hooks in libverilated.a
  *)      weak=(-pthread) ;;
esac
cc -std=c11 -Wall -Wextra -Werror -Wno-unused-parameter -O2 -fPIC -Ikshim "$@" -c aristos1.c -o aristos1.o
c++ -std=c++17 -O2 -fPIC -shared -Ikshim -I. -Iobj_dir -isystem "$root" -isystem "$root/vltstd" "$@" \
    harness.cpp aristos1.o obj_dir/Varistos1__ALL.a obj_dir/libverilated.a "${weak[@]}" -o libcosim.so
```

</details>

## 참고 자료

- [Bus-Independent Device Accesses](https://docs.kernel.org/driver-api/device-io.html) — `readl`, `writel`의 순서와 늦게 도착하는 쓰기
- [GitHub Actions workflow syntax](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax), [runner images](https://github.com/actions/runner-images)
- [lowRISC Ibex `dv/cosim`](https://github.com/lowRISC/ibex/tree/master/dv/cosim) — 공개된 실제 규모의 예. CPU RTL과 명령어 시뮬레이터 Spike를 한 명령씩 비교
