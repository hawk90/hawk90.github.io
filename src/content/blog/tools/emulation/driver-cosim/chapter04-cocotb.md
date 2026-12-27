---
title: "CocoTB 분석 — Python으로 작성하는 RTL Testbench"
slug: "tools/emulation/driver-cosim/chapter04-cocotb"
date: 2026-05-22T09:04:00
description: "C 드라이버를 고치지 않고 Python 테스트에서 RTL에 붙입니다. 틀린 드라이버가 라이브러리의 버스로 통과한 까닭을 요청 간격을 세어 찾고, 확인하지 않고 통과하거나 끝나지 않는 테스트를 막습니다."
series: "Driver-RTL Co-simulation"
seriesOrder: 4
tags: [cocotb, python, testbench, vpi, pytest]
draft: false
topics: ["tools", "tools/emulation"]
---

RTL을 시험하는 코드를 **Python으로** 쓰고, 그 테스트에서 C 드라이버를 그대로 부를 수 있다면 편합니다. 입력을 바꿔 가며 돌리는 일도, 결과를 CI에 올리는 일도 pytest가 해 줍니다. cocotb가 이 일을 하는 라이브러리입니다.

그런데 이렇게 만든 첫 테스트에서 **틀린 드라이버가 통과했습니다.** 이 장은 드라이버를 붙이는 방법과, 그 통과를 어디까지 믿을지를 봅니다.

## 시험할 장치

[5장](/blog/tools/emulation/driver-cosim/chapter05-systemc-tlm)과 [6장](/blog/tools/emulation/driver-cosim/chapter06-bfm)에서도 쓰는 작은 가속기입니다. 레지스터는 셋입니다.

| 주소 | 이름 | 뜻 |
| --- | --- | --- |
| `0x0` | `LEN` | 처리할 길이. 한 개에 한 사이클 |
| `0x4` | `CTRL` | 1을 쓰면 시작 |
| `0x8` | `STATUS` | 비트 0은 완료(`DONE`), 비트 1은 설정 중(`CFG_BUSY`) |

조심할 규칙이 하나 있습니다. `LEN`을 쓰면 3사이클 동안 설정을 처리하고, **그동안 온 시작 명령은 버립니다.** 드라이버는 `CFG_BUSY`가 꺼지기를 기다린 뒤 시작해야 합니다.

실행 환경은 cocotb 2.0.1, cocotbext-axi 0.1.28, Python 3.13, Verilator 5.054, Icarus Verilog 13.0, macOS 27.2.1(Apple M2 Pro)입니다. cocotb 2.0.1은 Python 3.13까지만 지원하므로 가상 환경을 따로 만듭니다.

```bash
python3.13 -m venv venv && . venv/bin/activate
pip install cocotb==2.0.1 cocotbext-axi==0.1.28 pytest
```

## 첫 테스트: 신호를 직접 움직인다

cocotb는 시뮬레이터 안에 Python을 띄웁니다. 테스트는 `async def`로 쓴 **coroutine**, 곧 중간에 멈췄다가 이어서 돌 수 있는 함수입니다. `await RisingEdge(dut.clk)`는 "클록이 올라갈 때까지 나는 쉴 테니 시뮬레이션을 진행하라"는 뜻입니다. `dut`는 시험할 회로(Design Under Test)이고, `dut.addr.value`처럼 신호를 읽고 씁니다. `.value`를 빼먹고 `dut.addr = 1`이라고 쓰면 `AttributeError`가 납니다.

버스 없이 가속기 `accel.sv`의 포트를 바로 움직여 봅니다.

```python title="test_accel.py"
# test_accel.py - drives the register port of accel.sv directly
import cocotb
from cocotb.clock import Clock
from cocotb.triggers import ClockCycles, FallingEdge, ReadOnly, RisingEdge

LEN, CTRL, STATUS = 0x0, 0x4, 0x8


async def reset(dut):
    Clock(dut.clk, 10, unit="ns").start()
    dut.write.value = 0
    dut.addr.value = STATUS
    dut.rst.value = 1
    await ClockCycles(dut.clk, 2)
    await FallingEdge(dut.clk)           # change inputs away from the sampling edge
    dut.rst.value = 0


async def write(dut, addr, value):
    dut.write.value = 1
    dut.addr.value = addr
    dut.wdata.value = value
    await FallingEdge(dut.clk)           # one rising edge has passed
    dut.write.value = 0
    dut.addr.value = STATUS


@cocotb.test()
async def done_after_five_cycles(dut):
    await reset(dut)
    await write(dut, LEN, 5)
    for _ in range(3):                   # the block needs 3 cycles after LEN
        await FallingEdge(dut.clk)
    await write(dut, CTRL, 1)
    for cycle in range(1, 7):
        await RisingEdge(dut.clk)
        before = int(dut.rdata.value)
        await ReadOnly()
        after = int(dut.rdata.value)
        dut._log.info("cycle %d: STATUS at the edge %d, after it %d", cycle, before, after)
        assert after == (cycle >= 5)
```

입력은 클록이 **내려갈 때** 바꿉니다. 회로는 올라갈 때 입력을 읽으므로, 반 사이클 떨어뜨려 놓으면 바꾸기 전 값을 읽었는지 바꾼 값을 읽었는지 헷갈릴 일이 없습니다.

```bash
make COCOTB_TOPLEVEL=accel COCOTB_TEST_MODULES=test_accel
```

`Makefile`은 [전체 코드](#전체-코드)에 있습니다. 아래 로그는 필요한 열만 남겼습니다.

```text
 70.00ns  cycle 1: STATUS at the edge 0, after it 0
...
100.00ns  cycle 4: STATUS at the edge 0, after it 0
110.00ns  cycle 5: STATUS at the edge 0, after it 1
120.00ns  cycle 6: STATUS at the edge 1, after it 1
** test_accel.done_after_five_cycles   PASS         120.00
```

### 같은 시각에 두 값이 있다

`cycle 5` 줄을 봅니다. 시각은 똑같이 110 ns인데 `STATUS`가 0이기도 하고 1이기도 합니다. `RisingEdge` 직후에는 플립플롭이 아직 갱신되지 않아 **에지 전의 값**이 보입니다. `ReadOnly()`는 그 시각의 계산이 모두 끝날 때까지 기다리므로 **에지 뒤의 값**이 보입니다.

두 값은 쓰임이 다릅니다. 버스에서는 보내는 쪽이 `VALID`를, 받는 쪽이 `READY`를 켜고, 클록이 올라갈 때 둘 다 1이면 한 건이 넘어갑니다. 그 순간 회로가 본 값은 에지 전의 값입니다.

| 알고 싶은 것 | 읽는 때 |
| --- | --- |
| 이 에지에서 데이터가 넘어갔나 (`VALID`와 `READY`) | `RisingEdge` 직후. 회로가 본 것과 같은 값 |
| 이 에지가 만든 결과가 무엇인가 | `ReadOnly()` 뒤, 또는 다음 `FallingEdge` |

바꿔 읽으면 한 사이클 어긋납니다. 위 테스트에서 `before`로 판정하면 멀쩡한 회로가 5번째 사이클에서 실패합니다. `ReadOnly()` 뒤에는 같은 시각에 값을 쓸 수 없으므로, 쓰려면 다음 에지까지 기다립니다.

### 리셋 전의 값은 시뮬레이터마다 다르다

리셋을 하지 않고 `rdata`를 읽어 봤습니다.

```text
# Verilator
rdata 00000000000000000000000000000000
# Icarus
rdata 000000000000000000000000000000XX
ValueError: Can't convert LogicArray to int: it contains non-0/1 values
```

Verilator는 0과 1만 다루므로 정해지지 않은 값도 0으로 보였습니다. Icarus는 모른다는 뜻의 `X`를 보여 주고, `int()`로 바꾸면 오류가 납니다. **리셋을 빠뜨린 테스트나 회로는 Verilator에서만 조용히 통과할 수 있습니다.** 두 시뮬레이터로 모두 돌리는 이유 가운데 하나입니다.

## C 드라이버를 그대로 붙인다

이제 버스 포트 `port3.sv`를 앞에 붙이고, C 드라이버 `accel_driver.c`를 돌립니다. 둘 다 6장에서 만드는 파일이고 여기서는 가져다 쓰기만 하므로, 6장을 먼저 읽지 않아도 됩니다. 버스를 직접 만드는 과정이 길어 그쪽에 모아 두었습니다. 드라이버는 `mmio_write`와 `mmio_read`만 부르고, 상대가 누구인지 모릅니다.

```c
int accel_run(uint32_t len, bool wait_config) {
    uint32_t status;
    if (mmio_write(LEN, len)) return -1;
    if (wait_config)
        do { if (mmio_read(STATUS, &status)) return -1; } while (status & CFG_BUSY);
    if (mmio_write(CTRL, START)) return -1;
    // ... read STATUS up to 1000 times: return 0 on DONE, otherwise -2
}
```

`wait_config`가 거짓이면 가운데의 기다리는 줄을 건너뜁니다. 앞에서 본 규칙을 어기는 드라이버입니다. 버스 오류는 -1, 끝나지 않으면 -2를 돌려줍니다.

문제는 기다리는 방식입니다. C 함수는 `mmio_read`가 **값을 갖고 돌아올 때까지** 멈춰 있어야 합니다. 그런데 값은 시뮬레이션 시간이 흘러야 나오고, 시간은 Python이 `await`로 양보해야 흐릅니다. C가 멈춘 채로 있으면 아무것도 움직이지 않습니다.

cocotb는 이 둘을 잇는 함수를 한 쌍 줍니다.

- **`bridge`**: 멈춰서 기다리는 함수를 다른 스레드에서 돌리고, 테스트가 `await`할 수 있게 합니다.
- **`resume`**: 그 스레드에서 coroutine을 보통 함수처럼 부르게 합니다. 끝날 때까지 스레드만 멈추고 시뮬레이션은 흐릅니다.

![시뮬레이터 프로세스 안의 세 부분. bridge가 만든 스레드에서 C 드라이버가 돌다가 resume으로 Python coroutine을 부르고 멈춘다. coroutine은 에지를 기다리며 양보하고, 그동안 RTL의 시간이 흐른다](/images/blog/driver-cosim/diagrams/ch04-cocotb-arch.svg)

```python
@resume
async def bus_read(addr):
    return await with_timeout(bus.read(addr), 10, "us")

@READ                                    # ctypes: callable from C
def mmio_read(addr, out):
    try:
        out[0] = bus_read(addr)
        return 0
    except BaseException:
        dut._log.exception("mmio_read 0x%x failed", addr)
        return -1

@bridge
def accel_run():
    return driver.accel_run(500, wait_config)

rc = await accel_run()
```

C에서 Python으로 가는 길은 ctypes의 콜백입니다. ctypes는 Python에서 C 라이브러리를 부르는 표준 모듈이고, Python 함수를 C의 함수 포인터로 바꿔 넘길 수도 있습니다. `driver.accel_run`을 `bridge`에 바로 넣으면 `'_FuncPtr' object has no attribute '__qualname__'`라는 오류가 나므로 Python 함수로 한 번 감쌉니다. `mmio_read`의 `try`와 `with_timeout`은 뒤에서 이유를 봅니다.

진짜 리눅스 드라이버의 `writel`은 헤더에 든 인라인 함수라서 이렇게 갈아 끼울 수 없습니다. 헤더를 바꾸는 방법은 [8장](/blog/tools/emulation/driver-cosim/chapter08-end-to-end)에 있습니다.

## 틀린 드라이버가 통과했다

버스를 움직이는 일은 공개 라이브러리 cocotbext-axi에 맡겼습니다. `AxiLiteMaster`에 주소와 값을 주면 AXI4-Lite의 신호를 알아서 주고받습니다. 드라이버는 `CFG_BUSY`를 기다리지 않는 **틀린** 것(`wait_config=False`)과 고친 것(`True`)을 모두 돌립니다.

```text
** test_driver.run/bus_type=LibraryBus/wait_config=False   PASS        5130.00
** test_driver.run/bus_type=LibraryBus/wait_config=True    PASS        5180.00
```

둘 다 통과합니다. 이대로라면 버그를 놓칩니다. 레지스터에 실제로 값이 써진 사이클을 찍어 보니 이유가 나옵니다.

```text
cycle 3: register 0x0 written
cycle 7: register 0x4 written
```

`LEN`과 `CTRL` 사이가 4사이클입니다. 버려지는 구간은 3사이클이니 **라이브러리가 쉬는 한 사이클이 버그를 가렸습니다.** 라이브러리가 틀린 것은 아닙니다. 요청 사이를 쉬는 것은 버스 규칙에 어긋나지 않습니다.

그래서 응답을 받은 바로 다음 사이클에 새 요청을 내는 버스를 직접 만듭니다.

```python
async def write(self, addr, value):
    dut = self.dut
    dut.awaddr.value = addr
    dut.wdata.value = value
    dut.awvalid.value = dut.wvalid.value = dut.bready.value = 1
    while True:
        await RisingEdge(dut.clk)    # reads now give the values the edge sampled
        if dut.awready.value == 1:
            dut.awvalid.value = 0
        if dut.wready.value == 1:
            dut.wvalid.value = 0
        if dut.bvalid.value == 1:
            dut.bready.value = 0
            return
```

`awready`를 `RisingEdge` 직후에 읽는 것은 앞의 표대로입니다. 넘어갔는지는 에지 전의 값으로 판단합니다. 두 버스와 두 드라이버를 모두 돌립니다. `@cocotb.parametrize`에 목록을 주면 조합마다 테스트가 하나씩 생깁니다.

```text
** test_driver.run/bus_type=LibraryBus/wait_config=False   PASS        5130.00
** test_driver.run/bus_type=LibraryBus/wait_config=True    PASS        5180.00
** test_driver.run/bus_type=FastBus/wait_config=False      FAIL       30080.00
** test_driver.run/bus_type=FastBus/wait_config=True       PASS        5150.00
** TESTS=4 PASS=3 FAIL=1 SKIP=0                                       45540.00
```

`FastBus`에서는 두 쓰기의 간격이 3사이클이고, 틀린 드라이버가 `accel_run returned -2`(끝나지 않음)로 실패합니다. 고친 드라이버는 양쪽에서 통과합니다. Icarus로 돌려도 네 결과가 같습니다.

느린 버스가 드라이버의 버그를 가리는 일은 C++로 만든 버스에서도 똑같이 일어납니다. 반대로 느린 버스라야 드러나는 RTL 버그도 있습니다. 어떤 지연을 돌려야 하는지는 [6장](/blog/tools/emulation/driver-cosim/chapter06-bfm)에서 다룹니다. 여기서 다른 점은 **버스를 내가 만들지 않았다**는 것입니다. 가져다 쓴 라이브러리의 간격은 재 보기 전에는 모릅니다.

### 어떤 간격을 시험했는지 센다

그래서 간격을 눈으로 찾는 대신 세어 둡니다. cocotb-coverage 라이브러리는 함수가 불릴 때마다 인자를 정해 둔 칸에 나눠 셉니다. `log_writes()`가 레지스터에 쓰는 사이클을 이미 보고 있으니 몇 줄만 더합니다.

```bash
pip install cocotb-coverage==2.0
```

```python
from cocotb_coverage.coverage import CoverPoint, coverage_db

@CoverPoint("writes.gap", xf=lambda cycles: min(cycles, 5), bins=[1, 2, 3, 4, 5])
def sample_gap(cycles):
    pass

async def log_writes(dut):
    cycle, last = 0, None
    while True:
        await RisingEdge(dut.clk)
        cycle += 1
        if dut.write.value == 1:
            if last is not None:
                sample_gap(cycle - last)
            last = cycle

# at the end of run(), after "rc = await accel_run()"
dut._log.info("gaps %s", dict(coverage_db["writes.gap"].detailed_coverage))
```

이름에는 점이 하나 이상 있어야 합니다. `xf`는 받은 값을 칸의 값으로 바꾸는 함수이고, 여기서는 5 이상을 한 칸에 모읍니다. 버스마다 따로 돌립니다. 틀린 드라이버와 고친 드라이버의 횟수가 함께 쌓이므로 마지막에 찍힌 줄만 옮깁니다.

```text
$ COCOTB_TEST_FILTER=LibraryBus make
gaps {1: 0, 2: 0, 3: 0, 4: 1, 5: 1}
$ COCOTB_TEST_FILTER=FastBus make
gaps {1: 0, 2: 0, 3: 1, 4: 0, 5: 1}
```

라이브러리의 버스는 3 이하가 모두 0입니다. 장치의 규칙은 "3사이클 안에 온 시작은 버린다"인데 **그 구간을 한 번도 시험하지 않은 것**입니다. 테스트가 전부 통과해도 이 칸이 0이면 통과를 믿지 않습니다. 무엇을 셀지 고르는 방법은 [11장](/blog/tools/emulation/driver-cosim/chapter11-sva-coverage)에 있습니다.

## 확인하지 않고 통과하는 테스트

위 코드의 `try`와 시간 제한은 일부러 망가뜨려 본 뒤에 넣은 것입니다.

### 콜백에서 난 오류는 사라진다

`mmio_read`에서 `try`를 빼고, 값을 받은 다음 줄에 반드시 걸릴 검사 `assert out[0] & 1 == 0`을 넣었습니다. `DONE`이 켜지면 실패해야 합니다.

```text
Exception ignored on calling ctypes callback function <function run.<locals>.mmio_read at 0x1079c05e0>:
AssertionError: DONE must not be set
...
** test_driver.run/bus_type=FastBus/wait_config=True       PASS        5150.00
```

검사가 실패했는데 테스트는 통과했습니다. C를 거쳐 불린 Python 함수의 예외는 C를 넘어 올라갈 수 없습니다. ctypes는 메시지만 찍고 C에는 0을 돌려줬고, 이 드라이버에서 0은 성공입니다. 그래서 예외를 잡아 **드라이버가 아는 오류 값**(-1)으로 바꿉니다.

### 멈춘 버스에서는 테스트가 끝나지 않는다

`port3.sv`에서 응답을 없애 봤습니다(`bvalid <= 1`을 `bvalid <= 0`으로). `@cocotb.test(timeout_time=100, timeout_unit="us")`가 있으니 괜찮을 것 같지만, 요청별 시간 제한이 없고 `except Exception`으로 잡던 판에서는 모든 테스트가 실패로 찍힌 뒤에도 **프로세스가 끝나지 않았습니다.** 테스트는 취소됐는데 드라이버 스레드가 다음 `mmio_read`를 부르고 영영 기다렸기 때문입니다.

두 가지를 넣으니 끝났습니다.

- 요청 하나마다 `with_timeout(…, 10, "us")`를 겁니다. 멈추면 `mmio_write 0x0 failed`가 찍혀 **어느 레지스터에서** 멈췄는지도 나옵니다.
- `except Exception`이 아니라 `except BaseException`으로 잡습니다. 테스트가 취소될 때 오는 `CancelledError`는 `Exception`이 아닙니다. 이것까지 -1로 바꿔야 `CFG_BUSY`를 끝없이 기다리던 드라이버도 돌아옵니다.

이 둘로도 못 막는 경우가 있습니다. 드라이버가 레지스터를 읽지 않고 **변수만 보며 도는** 경우입니다. 인터럽트가 바꿔 줄 변수를 기다리는 코드가 그렇습니다. C가 돌아오지 않으면 시뮬레이션 시간이 멈추고, 시뮬레이션 시간으로 재는 제한은 영영 오지 않습니다. 이것은 바깥에서 실제 시간으로 끊습니다.

```bash
timeout 600 pytest -q test_pytest.py    # GNU coreutils; exit code 124 when it fires
```

드라이버에 끝나지 않는 `while`을 넣고 제한을 25초로 줄여 돌리니 124로 끝났고, 남은 시뮬레이터 프로세스도 없었습니다.

### 0개를 돌려도 성공이다

테스트 이름을 골라 돌릴 때 `run`을 `rnu`로 잘못 적었습니다.

```text
$ COCOTB_TEST_FILTER=rnu make; echo $?
0.00ns WARNING  cocotb.regression   No tests left after filtering with: rnu
0
```

경고 한 줄과 종료 코드 0입니다. CI에서는 초록불입니다. 그래서 pytest 쪽에서 **몇 개가 돌았는지** 셉니다.

## pytest로 묶기

`make` 대신 cocotb의 runner를 쓰면 빌드와 실행을 pytest에서 할 수 있습니다. 시뮬레이터 둘과 테스트 모듈 둘을 조합합니다.

```python title="test_pytest.py"
# test_pytest.py - builds and runs both tests: pytest test_pytest.py
import subprocess
import xml.etree.ElementTree as ET

import pytest
from cocotb_tools.runner import get_runner


@pytest.mark.parametrize("sim", ["verilator", "icarus"])
@pytest.mark.parametrize("top, module, count", [
    ("accel", "test_accel", 1),
    ("axil_accel", "test_driver", 4),
])
def test_rtl(sim, top, module, count):
    subprocess.run(["cc", "-shared", "-fPIC", "accel_driver.c", "shim.c",
                    "-o", "libdriver.so"], check=True)
    runner = get_runner(sim)
    runner.build(sources=["port3.sv", "accel.sv"], hdl_toplevel=top,
                 build_dir=f"build_{sim}_{top}", always=True, timescale=("1ns", "1ps"))
    results = runner.test(hdl_toplevel=top, test_module=module, test_dir=".")
    ran = [case for case in ET.parse(results).iter("testcase") if case.find("skipped") is None]
    assert len(ran) == count, f"{len(ran)} tests ran, expected {count}"
```

```text
$ pytest -q test_pytest.py
FAILED test_pytest.py::test_rtl[axil_accel-test_driver-4-verilator] - SystemE...
FAILED test_pytest.py::test_rtl[axil_accel-test_driver-4-icarus] - SystemExit: 1
2 failed, 2 passed in 6.05s
```

cocotb 테스트가 하나라도 실패하면 runner가 `SystemExit`을 내고 pytest가 실패합니다. 지금은 틀린 드라이버가 목록에 있으니 실패가 맞습니다. `wait_config=[True]`만 남기고 개수를 4에서 2로 고치면 `4 passed`가 나옵니다. 이름을 `rnu`로 잘못 준 경우도 이제 `0 tests ran, expected 1`로 실패합니다.

한 모듈의 테스트들은 시뮬레이션 하나에서 **이어서** 돕니다. 앞 테스트가 남긴 레지스터 값이 그대로 있으므로 테스트마다 리셋부터 합니다.

## 언제 cocotb를 고를까

| 상황 | 알맞은 것 |
| --- | --- |
| 입력 조합이 많고, 정답을 Python으로 계산하거나 버스 라이브러리가 필요함 | cocotb |
| C 드라이버를 오래, 많이 돌림 | [3장](/blog/tools/emulation/driver-cosim/chapter03-verilator)과 [6장](/blog/tools/emulation/driver-cosim/chapter06-bfm)처럼 C++에서 Verilator를 직접 |
| 이미 SystemVerilog와 UVM 환경이 있음 | [7장](/blog/tools/emulation/driver-cosim/chapter07-uvm-c-model) |

가장 큰 차이는 속도입니다. 고친 드라이버로 길이 500짜리 일을 되풀이해 쟀습니다. 6장의 `bfm.cpp`에서는 `accel_run()`을 부르는 줄을 2만 번 도는 반복문으로 감쌌고, cocotb에서는 `bridge`로 감싼 함수 안에서 50번 불렀습니다.

| | 전체 시간 | 한 번에 |
| --- | --- | --- |
| C++ BFM, 2만 번 | 0.70~0.94초 | 35~47 µs |
| cocotb, 50번 | 1.45~6.4초 | 29~128 ms |

약 600배에서 3,700배 차이입니다. 다른 작업이 많이 도는 PC라 흔들림이 크고, cocotb의 첫 실행 한 번은 31초가 걸려 뺐습니다. 클록만 기다리게 하면 같은 길이가 0.15초에 끝났으니, 느린 이유는 사이클마다 깨는 일보다 **Python에서 신호를 읽고 쓰는 일과 C 스레드와 오가는 일**입니다. 레지스터를 덜 읽는 드라이버라면 차이가 줄어듭니다.

SystemVerilog의 task는 cocotb에서 부를 수 없습니다. `dut` 아래로 보이는 것은 신호와 모듈뿐이므로, 필요하면 신호로 요청하고 신호로 완료를 받습니다.

## 정리

- 넘어갔는지는 `RisingEdge` 직후의 값으로, 결과는 `ReadOnly()` 뒤의 값으로 봅니다.
- `bridge`와 `resume`으로 C 드라이버를 고치지 않고 붙일 수 있습니다.
- 가져다 쓴 버스로 통과했다면 요청 사이의 간격을 셉니다. 장치의 규칙이 걸린 간격이 0번이면 더 빠른 버스로도 돌립니다.
- 콜백의 예외는 오류 값으로 바꾸고, 요청마다 시간 제한을 두고, 돌아간 테스트 수를 셉니다. CI에는 실제 시간으로 재는 제한을 하나 더 둡니다.

이 테스트는 읽기와 쓰기를 겹쳐 보내지 않고, 드라이버도 하나만 돌립니다. 인터럽트로 깨어나는 드라이버는 8장에서 다룹니다.

## 전체 코드

`test_accel.py`와 `test_pytest.py`는 본문에 있습니다. 아래 파일과 함께 한 폴더에 두고, `accel.sv`는 [5장의 전체 코드](/blog/tools/emulation/driver-cosim/chapter05-systemc-tlm#전체-코드)에서, `port3.sv`와 `accel_driver.c`, `accel_driver.h`는 [6장의 전체 코드](/blog/tools/emulation/driver-cosim/chapter06-bfm#전체-코드)에서 가져옵니다.

```bash
cc -shared -fPIC accel_driver.c shim.c -o libdriver.so
make                  # Verilator
make SIM=icarus
```

<details>
<summary>shim.c, test_driver.py, Makefile</summary>

```c title="shim.c"
// shim.c - mmio_write/mmio_read for the driver, forwarded to Python
#include "accel_driver.h"

static int (*write_fn)(uint32_t, uint32_t);
static int (*read_fn)(uint32_t, uint32_t *);

void set_mmio(int (*w)(uint32_t, uint32_t), int (*r)(uint32_t, uint32_t *)) {
    write_fn = w;
    read_fn = r;
}
int mmio_write(uint32_t addr, uint32_t value) { return write_fn(addr, value); }
int mmio_read(uint32_t addr, uint32_t *value) { return read_fn(addr, value); }
```

```python title="test_driver.py"
# test_driver.py - runs the C driver, unmodified, against the RTL
import ctypes

import cocotb
from cocotb.clock import Clock
from cocotb.task import bridge, resume
from cocotb.triggers import ClockCycles, FallingEdge, RisingEdge, with_timeout
from cocotbext.axi import AxiLiteBus, AxiLiteMaster

WRITE = ctypes.CFUNCTYPE(ctypes.c_int, ctypes.c_uint32, ctypes.c_uint32)
READ = ctypes.CFUNCTYPE(ctypes.c_int, ctypes.c_uint32, ctypes.POINTER(ctypes.c_uint32))
driver = ctypes.CDLL("./libdriver.so")
driver.accel_run.argtypes = [ctypes.c_uint32, ctypes.c_bool]


class LibraryBus:
    """cocotbext-axi moves the data."""

    def __init__(self, dut):
        self.axi = AxiLiteMaster(AxiLiteBus.from_prefix(dut, ""), dut.clk, dut.rst)

    async def write(self, addr, value):
        await self.axi.write_dword(addr, value)

    async def read(self, addr):
        return await self.axi.read_dword(addr)


class FastBus:
    """Asks again in the very cycle after an answer."""

    def __init__(self, dut):
        self.dut = dut
        for name in ("awvalid", "wvalid", "bready", "arvalid", "rready"):
            getattr(dut, name).value = 0

    async def write(self, addr, value):
        dut = self.dut
        dut.awaddr.value = addr
        dut.wdata.value = value
        dut.awvalid.value = dut.wvalid.value = dut.bready.value = 1
        while True:
            await RisingEdge(dut.clk)    # reads now give the values the edge sampled
            if dut.awready.value == 1:
                dut.awvalid.value = 0
            if dut.wready.value == 1:
                dut.wvalid.value = 0
            if dut.bvalid.value == 1:
                dut.bready.value = 0
                return

    async def read(self, addr):
        dut = self.dut
        dut.araddr.value = addr
        dut.arvalid.value = dut.rready.value = 1
        while True:
            await RisingEdge(dut.clk)
            if dut.arready.value == 1:
                dut.arvalid.value = 0
            if dut.rvalid.value == 1:
                dut.rready.value = 0
                return int(dut.rdata.value)


async def log_writes(dut):
    cycle = 0
    while True:
        await RisingEdge(dut.clk)
        cycle += 1
        if dut.write.value == 1:
            dut._log.info("cycle %d: register 0x%x written", cycle, int(dut.addr.value))


@cocotb.test(timeout_time=100, timeout_unit="us")
@cocotb.parametrize(bus_type=[LibraryBus, FastBus], wait_config=[False, True])
async def run(dut, bus_type, wait_config):
    Clock(dut.clk, 10, unit="ns").start()
    bus = bus_type(dut)
    dut.rst.value = 1
    await ClockCycles(dut.clk, 2)
    await FallingEdge(dut.clk)
    dut.rst.value = 0
    cocotb.start_soon(log_writes(dut))

    @resume
    async def bus_write(addr, value):
        await with_timeout(bus.write(addr, value), 10, "us")

    @resume
    async def bus_read(addr):
        return await with_timeout(bus.read(addr), 10, "us")

    @WRITE
    def mmio_write(addr, value):
        try:
            bus_write(addr, value)
            return 0
        except BaseException:            # ctypes would drop it and return 0
            dut._log.exception("mmio_write 0x%x failed", addr)
            return -1

    @READ
    def mmio_read(addr, out):
        try:
            out[0] = bus_read(addr)
            return 0
        except BaseException:
            dut._log.exception("mmio_read 0x%x failed", addr)
            return -1

    @bridge
    def accel_run():
        return driver.accel_run(500, wait_config)

    driver.set_mmio(mmio_write, mmio_read)
    rc = await accel_run()
    assert rc == 0, f"accel_run returned {rc}"
```

```makefile title="Makefile"
SIM ?= verilator
TOPLEVEL_LANG = verilog
VERILOG_SOURCES = $(PWD)/port3.sv $(PWD)/accel.sv
COCOTB_TOPLEVEL ?= axil_accel
COCOTB_TEST_MODULES ?= test_driver
SIM_BUILD = make_$(SIM)_$(COCOTB_TOPLEVEL)
include $(shell cocotb-config --makefiles)/Makefile.sim
```

</details>

## 다음 장 예고

신호와 클록을 하나하나 계산하면 정확하지만 느립니다. [5장](/blog/tools/emulation/driver-cosim/chapter05-systemc-tlm)은 읽기 한 번을 함수 호출 한 번으로 줄인 SystemC TLM 모델에 같은 드라이버를 붙이고, 그 모델이 언제 거짓말을 하는지 봅니다.

## 1차 자료

- [cocotb 2.0: Timing Model](https://docs.cocotb.org/en/v2.0.0/timing_model.html) — `RisingEdge`와 `ReadOnly`에서 보이는 값, `ReadOnly`에서 쓰기 금지
- cocotb 2.0.1 소스 `cocotb/_bridge.py`의 `bridge`, `resume` 설명과 `cocotb/_scheduler.py`
- [cocotb 2.0: Python Runner](https://docs.cocotb.org/en/v2.0.0/runner.html)
- [Python: ctypes 콜백 함수](https://docs.python.org/3.13/library/ctypes.html#callback-functions)

## 관련 항목

- [Ch 3: Verilator](/blog/tools/emulation/driver-cosim/chapter03-verilator) — cocotb 없이 C++로 클록을 돌리는 방법
- [Ch 6: BFM](/blog/tools/emulation/driver-cosim/chapter06-bfm) — 버스의 지연을 바꿔 RTL과 드라이버의 버그를 나눠 찾기
- [Ch 15: 실패 분류](/blog/tools/emulation/driver-cosim/chapter15-failure-triage) — 많은 테스트가 한꺼번에 실패했을 때
