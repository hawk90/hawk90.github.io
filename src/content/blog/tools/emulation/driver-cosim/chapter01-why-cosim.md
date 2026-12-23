---
title: "Pre-Silicon Driver Verification — RTL Co-simulation이 푸는 문제"
slug: "tools/emulation/driver-cosim/chapter01-why-cosim"
date: 2026-05-22T09:01:00
description: "기능 모델에서 통과한 드라이버가 왜 RTL에서 멈추는지, 같은 C 코드를 C 모델과 Verilator RTL에 붙여 버그 네 개로 비교합니다. 어떤 버그를 기능 모델, co-simulation, FPGA, 실제 칩 가운데 어디서 돌릴지 정하는 순서로 이어집니다."
series: "Driver-RTL Co-simulation"
seriesOrder: 1
tags: [cosim, dpi-c, pre-silicon, verification, npu]
draft: false
topics: ["tools", "tools/emulation"]
---

칩이 아직 나오지 않았는데 드라이버는 써야 합니다. 그래서 레지스터 문서를 보고 C로 흉내 낸 장치에 드라이버를 붙여 봅니다. 시험은 모두 통과합니다. 그런데도 칩에서 깨질 수 있는 버그는 무엇이고, 어디에서 돌려야 미리 보일까요?

이 글은 작은 장치 하나를 C 모델과 하드웨어 설계 코드로 각각 만들고, 똑같은 드라이버를 양쪽에 붙여 버그 네 개를 돌려 봅니다. 하나는 C 모델에서 잡히고, 둘은 작업을 즉시 끝내는 C 모델에서는 보이지 않다가 하드웨어 설계에 붙였을 때 보이고, 하나는 어느 쪽에서도 보이지 않습니다. 그 결과에서 어떤 버그를 어디서 돌릴지 정하는 순서를 끌어냅니다.

## 어떤 문제를 푸는가

칩이 오기 전에 드라이버를 붙일 수 있는 대상은 크게 두 가지입니다.

하나는 **기능 모델**(functional model)입니다. "이 레지스터에 1을 쓰면 작업이 끝나고 완료 비트가 선다"처럼 레지스터의 뜻을 C 함수로 옮긴 프로그램입니다. 에뮬레이터 QEMU의 가상 장치도 여기에 속합니다. 사람이 문서를 읽고 쓴 것이라 칩의 회로와는 따로 만들어집니다.

다른 하나는 **RTL**(Register Transfer Level)입니다. 클록의 한 주기인 사이클(cycle)마다 어떤 값이 어느 레지스터로 옮겨 가는지를 Verilog나 SystemVerilog로 적은 설계이고, 칩은 이 코드에서 만들어집니다. RTL 시뮬레이터는 이 코드를 PC에서 한 사이클씩 계산합니다. 드라이버와 RTL 시뮬레이션을 연결해 함께 돌리는 것을 **co-simulation**(줄여서 cosim)이라 하고, 이 시리즈의 주제입니다. 이 글처럼 둘을 한 프로그램에 넣기도 하고, [5장](/blog/tools/emulation/driver-cosim/chapter05-systemc-tlm)에 나오는 도구처럼 소켓으로 다른 프로그램과 잇기도 합니다.

둘의 가장 큰 차이는 시간입니다. 기능 모델에는 만든 사람이 넣은 시간만 있습니다. RTL은 드라이버가 레지스터를 읽고 쓰는 사이에도 계속 움직입니다. 기능 모델에서 통과한 드라이버가 RTL에서 멈춘다면 이 틈부터 의심합니다.

## 시험대: 같은 드라이버, 두 개의 장치

장치 이름은 `csum`입니다. DMA(Direct Memory Access)로 메모리의 데이터를 직접 읽어 4바이트 word를 모두 더하고, 끝나면 인터럽트(interrupt)를 겁니다. 작업은 하나가 도는 동안 하나를 더 맡길 수 있습니다. 레지스터는 일곱 개입니다.

| 오프셋 | 이름 | 뜻 |
|---|---|---|
| `0x00` | `SRC` | 데이터의 버스 주소 |
| `0x04` | `LEN` | 길이. 단위는 바이트 |
| `0x08` | `SUBMIT` | 1을 쓰면 작업을 맡김 |
| `0x0C` | `STATUS` | 비트 0이 `DONE`. 작업이 끝날 때마다 서고, 1을 쓰면 지워짐. 둘이 같은 사이클에 겹치면 완료가 이김 |
| `0x10` | `COUNT` | 지금까지 끝난 작업 수 |
| `0x14`, `0x18` | `RESULT0`, `RESULT1` | 합계. 작업이 번갈아 씀 |

인터럽트 선은 `DONE`이 1인 동안 켜져 있습니다. 아래 드라이버는 작업을 맡기고, 인터럽트가 오면 `COUNT`를 읽어 끝난 만큼 결과를 거둡니다. `#ifdef BUG_…`는 뒤에서 하나씩 켜 볼 버그입니다. 처음에는 버그가 꺼진 쪽만 읽으면 됩니다.

```c title="driver.c"
#include "csum.h"

int csum_submit(struct csum_dev *d, const uint32_t *buf, uint32_t words)
{
    if (words == 0 || d->submitted - d->reaped == 2)
        return -1;                      /* nothing to do, or both slots in use */
#ifndef BUG_NO_SYNC
    dma_sync_for_device(buf, words * 4);
#endif
    reg_write(REG_SRC, dma_addr(buf));
#ifdef BUG_LEN_WORDS
    reg_write(REG_LEN, words);          /* the register wants bytes */
#else
    reg_write(REG_LEN, words * 4);
#endif
    reg_write(REG_SUBMIT, 1);
    d->submitted++;
    return 0;
}

static void reap(struct csum_dev *d)
{
    uint32_t done = reg_read(REG_COUNT);

    while (d->reaped != done) {
        uint32_t slot = d->reaped & 1;
        d->result[slot] = reg_read(slot ? REG_RESULT1 : REG_RESULT0);
        d->reaped++;
    }
}

void csum_irq(struct csum_dev *d)
{
#ifdef BUG_ACK_LAST
    reap(d);
    reg_write(REG_STATUS, STATUS_DONE);
#else
    reg_write(REG_STATUS, STATUS_DONE);
    reap(d);
#endif
}
```

이 파일 하나를 그대로 두 프로그램에 넣습니다. 장치가 바뀌어도 달라지는 것은 그림 가운데의 포트 함수 뒤쪽뿐입니다.

![위에 드라이버와 시험 코드, 가운데에 포트 함수 네 개가 있다. 포트 함수 아래는 둘로 갈라진다. 왼쪽은 기능 모델 model.c, 오른쪽은 rtl_port.cpp를 거쳐 RTL인 csum.sv로 이어지고 irq가 거꾸로 올라온다](/images/blog/driver-cosim/diagrams/ch01-two-devices.svg)

### 드라이버에서 떼어 내야 하는 부분

Linux 커널 모듈이 이 시험대에서 그대로 도는 것은 아닙니다. 여기에는 커널도, 인터럽트 컨트롤러도, 가상 메모리도 없습니다. 옮겨 올 수 있는 것은 장치의 규칙을 다루는 핵심 코드이고, 하드웨어와 커널에 닿는 곳은 함수로 떼어 내야 합니다. `csum.h`에서 플랫폼마다 새로 구현하는 함수는 이렇습니다.

```c
uint32_t reg_read(uint32_t off);
void     reg_write(uint32_t off, uint32_t val);
uint32_t dma_addr(const void *buf);
void     dma_sync_for_device(const void *buf, uint32_t bytes);
```

반대로 `csum_irq()`는 드라이버가 내놓고 플랫폼이 부르는 함수입니다. 이 시험대에서는 시험 코드가 레지스터 접근과 접근 사이에만 인터럽트 선을 보고 부릅니다. 실제 Linux 드라이버라면 각 자리에 이런 것이 옵니다.

| 이 글 | Linux 드라이버 | 시험대에 없는 것 |
|---|---|---|
| `reg_read`, `reg_write` | [`readl`, `writel`](https://github.com/torvalds/linux/blob/v6.12/Documentation/driver-api/device-io.rst?plain=1#L54-L83) | 늦게 도착하는 쓰기 |
| `dma_addr` | [`dma_map_single`](https://github.com/torvalds/linux/blob/v6.12/Documentation/core-api/dma-api-howto.rst?plain=1#L516-L560)이 준 주소 | 장치용 주소 변환, 주소 폭 제한, 중간 버퍼 |
| `dma_sync_for_device` | [`dma_sync_single_for_device`](https://github.com/torvalds/linux/blob/v6.12/Documentation/core-api/dma-api-howto.rst?plain=1#L627-L647) | CPU 캐시 |
| `csum_irq` 호출 | `request_irq`로 등록한 핸들러 | 다른 CPU와의 동시 실행 |

장치 등록, `ioctl`, 전원 관리처럼 커널과 약속하는 코드는 떼어 내지 않고 커널 쪽에 남깁니다. 표의 마지막 열은 뒤에서 다시 나옵니다. 떼어 낸 자리에 없는 것은 시험대가 보여 줄 수 없는 것이기도 합니다.

### 두 포트의 차이

기능 모델에서 `SUBMIT`에 1을 쓰면 `reg_write()`가 돌아오기 전에 합계 계산이 끝나고 `DONE`이 섭니다. 함수 호출 한 번이 곧 작업 한 건이고, 사이클이라는 것이 없습니다. 비교를 쉽게 하려고 일부러 약하게 만든 것은 아닙니다. QEMU의 Xilinx ZDMA 모델도 제어 레지스터에 쓰면 [그 쓰기를 처리하는 함수 안에서](https://github.com/qemu/qemu/blob/v11.1.0/hw/dma/xlnx-zdma.c#L536-L594) 전송을 끝까지 처리합니다.

RTL 쪽의 `reg_write()`는 신호(signal)를 움직입니다. 아래는 `rtl_port.cpp`의 핵심으로, 레지스터 접근 한 번을 두 사이클로 바꿉니다. `tick()`은 클록을 한 사이클 진행하는 함수입니다.

```cpp
static uint32_t bus(bool wr, uint32_t off, uint32_t val)
{
    dut.bus_en = 1; dut.bus_wr = wr; dut.bus_addr = off; dut.bus_wdata = val;
    tick();
    dut.bus_en = 0; dut.bus_wr = 0;
    tick();
    return dut.bus_rdata;
}
```

이 두 사이클 동안 장치도 두 걸음 나아갑니다. 앞서 맡긴 작업이 계속 돌고, 그 사이에 끝나기도 합니다. 이렇게 함수 호출을 버스 신호의 순서로 바꾸는 코드를 **BFM**(Bus Functional Model)이라고 합니다. 여기서는 가장 단순한 버스를 썼고, AXI(Advanced eXtensible Interface) 버스용은 [6장](/blog/tools/emulation/driver-cosim/chapter06-bfm)에서 SystemVerilog로, [8장](/blog/tools/emulation/driver-cosim/chapter08-end-to-end)에서 C++로 만듭니다.

`dut`는 Verilator가 `csum.sv`를 번역해 만든 C++ 객체입니다. 입력 핀에 값을 넣고 클록을 움직이면 출력 핀의 값이 바뀝니다. 번역이 어떻게 이루어지는지는 [3장](/blog/tools/emulation/driver-cosim/chapter03-verilator)에 있습니다.

## 버그 넷을 두 곳에서 돌린다

시험은 16 word짜리 작업과 곧바로 이어지는 작업 하나를 맡기고, 합계를 시험 코드가 따로 계산한 값과 비교합니다. 두 번째 작업의 길이를 1에서 8 word까지 바꿔 여덟 번 돌립니다. [파일](#직접-돌려-보기)을 한 폴더에 모으고, 버그가 없는 판부터 확인합니다.

```bash
sh build.sh good
./good-model | tail -1
./good-rtl | tail -1
```

```text
failed: 0 of 8
failed: 0 of 8
```

### 길이를 word로 적은 드라이버

`LEN`의 단위는 바이트인데 word 수를 그대로 쓴 버그입니다.

```bash
sh build.sh words -DBUG_LEN_WORDS
./words-model | tail -3
```

```text
job2= 7 words: BAD SUM  got 0a000fbe 01064d93, want 8800d618 1c2c4014
job2= 8 words: BAD SUM  got 0a000fbe 030c9cb9, want 8800d618 243298ac
failed: 8 of 8
```

기능 모델에서 여덟 번 모두 틀립니다. 레지스터에 쓴 값의 뜻이 틀렸으니 언제 쓰느냐는 상관이 없습니다. 드라이버가 엉뚱한 레지스터를 고르거나 결과를 엉뚱한 칸에서 읽는 버그도 마찬가지입니다. 이런 버그를 잡으려고 RTL을 기다릴 이유는 없습니다.

예외는 드라이버와 모델이 함께 쓰는 `csum.h`의 오타입니다. `REG_COUNT`를 `0x1C`로 잘못 적으면 기능 모델도 같은 오타를 따라가 여덟 번 모두 통과합니다. 오프셋을 따로 적은 `csum.sv`에 붙이면 여덟 번 모두 멈춥니다.

여기서 기댓값을 `test.c`가 직접 계산한다는 점이 중요합니다. 기댓값을 모델에서 가져오면 모델과 드라이버가 문서를 똑같이 잘못 읽었을 때 비교가 통과합니다.

### 완료 비트를 나중에 지운 드라이버

이번에는 인터럽트 핸들러의 순서를 바꿉니다. 끝난 작업을 다 거둔 다음 `DONE`을 지웁니다. 할 일을 마치고 표시를 지우는 것이라 자연스러워 보입니다.

```bash
sh build.sh last -DBUG_ACK_LAST
./last-model | tail -1
./last-rtl
```

```text
failed: 0 of 8
job2= 1 words: TIMEOUT  reaped=1 COUNT=2 DONE=0
job2= 2 words: TIMEOUT  reaped=1 COUNT=2 DONE=0
job2= 3 words: TIMEOUT  reaped=1 COUNT=2 DONE=0
job2= 4 words: TIMEOUT  reaped=1 COUNT=2 DONE=0
job2= 5 words: ok
job2= 6 words: ok
job2= 7 words: ok
job2= 8 words: ok
failed: 4 of 8
```

첫 줄은 기능 모델, 나머지는 RTL입니다. 기능 모델은 모두 통과했는데 RTL에서는 두 번째 작업이 짧을 때만 멈춥니다. 장치는 작업 두 개를 끝냈다고 하는데(`COUNT=2`) 드라이버는 하나만 거뒀고(`reaped=1`), `DONE`이 0이라 인터럽트도 다시 오지 않습니다. 작업이 계속 들어오면 다음 완료 때 밀린 것까지 함께 거두므로 지연으로만 보이고, 마지막 작업에서 걸리면 멈춥니다.

RTL 시뮬레이션은 모든 신호의 값을 시간 순서대로 파일에 남길 수 있습니다. 이 기록이 파형(waveform)이고, 여기서는 VCD(Value Change Dump)라는 텍스트 형식으로 남깁니다. 실패한 4 word 경우만 다시 돌려 첫 인터럽트 앞뒤를 봅니다. `wave.py`는 파형 파일에서 필요한 신호만 골라 찍는 스크립트입니다.

```bash
VCD=last.vcd ./last-rtl 4
python3 wave.py last.vcd
```

```text
job2= 4 words: TIMEOUT  reaped=1 COUNT=2 DONE=0
failed: 1 of 1
cycle  bus            left  count  DONE
   -1                    4      0     0
    0  read COUNT       16      1     1
    1                   12      1     1
    2  read RESULT0      8      1     1
    3                    4      1     1
    4  write STATUS      -      2     1
    5                    -      2     0
    6                    -      2     0
    7                    -      2     0
    8                    -      2     0
    9                    -      2     0
```

사이클 0은 작업 1이 막 끝나 `DONE`이 선 때이고, `left`는 돌고 있는 작업에 남은 바이트입니다. 드라이버는 사이클 0에 `COUNT`를 읽어 1을 얻습니다. 결과를 읽는 동안 작업 2가 끝나 사이클 4에는 `count`가 2입니다. 바로 그 사이클에 드라이버가 `DONE`을 지웁니다. 지운 것은 작업 1의 표시라고 생각했지만 작업 2의 표시도 같은 비트였습니다.

고친 드라이버는 먼저 지우고 나중에 셉니다. 두 순서의 파형을 나란히 놓으면 이렇습니다. 빨간 점선이 작업 2가 끝난 때입니다.

![사이클 0~9의 시간 그림. 나중에 지우면 COUNT를 1로 읽은 뒤 작업 2가 사이클 4 시작에 끝나고, 곧바로 DONE을 지워 0으로 남는다. 먼저 지우면 작업 2가 DONE을 다시 세우고, 드라이버가 한 번 더 불려 COUNT를 2로 읽는다](/images/blog/driver-cosim/diagrams/ch01-lost-interrupt.svg)

먼저 지우면 그 뒤에 끝난 작업은 `DONE`을 다시 세웁니다. 이미 `COUNT`에 잡혀 거둔 작업이라면 핸들러가 한 번 헛걸음할 뿐 잃는 것은 없습니다. Linux의 Xilinx AXI DMA 드라이버도 상태를 읽고 [인터럽트를 먼저 지운 다음](https://github.com/torvalds/linux/blob/v6.12/drivers/dma/xilinx/xilinx_dma.c#L1878-L1884) [끝난 작업을 정리합니다](https://github.com/torvalds/linux/blob/v6.12/drivers/dma/xilinx/xilinx_dma.c#L1910-L1917).

5 word부터 통과한 것은 안전해서가 아니라 운이 좋아서입니다. 작업 2가 지우기와 같은 사이클이나 그 뒤에 끝났을 뿐입니다. 같은 사이클에 겹치면 새 완료가 이기도록 `csum.sv`에 적혀 있습니다. 칩에서는 레지스터 접근에 걸리는 시간도, 메모리 속도도 달라 위험한 길이가 달라집니다. 가끔 멈춘다는 보고로만 나타나기 쉬운 버그입니다.

핸들러가 늦게 불려도 위험한 길이가 달라집니다. 시험 코드가 `csum_irq()`를 네 사이클 늦게 부르게 바꾸면 5~8 word가 실패하고, 여덟 사이클 늦추면 여덟 길이가 모두 통과합니다. 버그는 그대로인데 시험 범위를 벗어난 것입니다. 그래서 길이, 메모리 지연과 함께 인터럽트 지연도 바꿔 가며 돌립니다. 고친 드라이버는 0~14 사이클 가운데 시험한 여덟 값에서 모두 통과했습니다.

### 준비되지 않은 데이터를 더한 RTL

세 번째 버그는 드라이버가 아니라 하드웨어 설계에 있습니다. 메모리는 데이터가 준비된 사이클에만 `mem_ready`를 1로 올립니다. 아래에서 `beat`는 이번 사이클에 데이터가 도착했다는 신호이고, `csum.sv`는 `add`가 1인 사이클마다 메모리 값을 합계에 더합니다. 버그가 있는 `add`는 `mem_ready`를 보지 않습니다.

```systemverilog
  wire beat = busy && mem_ready;
`ifdef BUG_SUM_EARLY
  wire add  = busy;                       // adds mem_rdata before it is ready
`else
  wire add  = beat;
`endif
```

이 옵션을 켜고 네 번 돌립니다. 뒤의 두 번은 메모리를 늦춘 조건입니다.

```bash
sh build.sh early -DBUG_SUM_EARLY
./early-model | tail -1
./early-rtl | tail -1
STALL=3 ./early-rtl | tail -2
STALL=3 ./good-rtl | tail -1
```

```text
failed: 0 of 8
failed: 0 of 8
job2= 8 words: BAD SUM  got 9ec10ea1 9ee99468, want 8800d618 243298ac
failed: 8 of 8
failed: 0 of 8
```

기능 모델은 `csum.sv`를 쓰지 않으니 통과하는 것이 당연합니다. 눈여겨볼 것은 둘째 줄입니다. RTL에 붙였는데도 통과했습니다. 시험대의 메모리가 언제나 바로 답했기 때문입니다. `STALL=3`으로 세 사이클에 한 번씩 메모리를 늦추면 그제야 모든 합계가 틀리고, 고친 RTL은 같은 조건에서 통과합니다.

RTL에 붙인다고 버그가 저절로 보이지는 않습니다. 장치 바깥의 메모리와 버스를 얼마나 까다롭게 움직이는지가 시험의 질을 정합니다. `rtl_port.cpp`가 준비되지 않은 사이클에 일부러 `0xdeadbeef`를 내보내는 것도 그래서입니다. 이 값을 0으로 바꾸면 더해도 합계가 변하지 않아, 메모리를 늦춰도 여덟 번 모두 통과합니다.

시뮬레이터가 보여 주지 못하는 것도 있습니다. Verilator는 신호를 거의 0과 1로만 계산하는 [2-state 시뮬레이터](https://github.com/verilator/verilator/blob/v5.054/docs/guide/languages.rst?plain=1#L249)라, 초기화하지 않은 값이 따로 표시되지 않습니다. `csum.sv`에서 `sum`의 리셋을 지워도 이 시험은 모두 통과했고, Verilator가 초깃값을 무작위로 채우게 하자(`randReset(2)`) 첫 합계가 틀렸습니다.

### 캐시 정리를 빠뜨린 드라이버

마지막은 `dma_sync_for_device()` 호출을 뺀 드라이버입니다.

```bash
sh build.sh nosync -DBUG_NO_SYNC
./nosync-model | tail -1
./nosync-rtl | tail -1
```

```text
failed: 0 of 8
failed: 0 of 8
```

둘 다 통과합니다. 두 포트 모두 이 함수가 비어 있기 때문입니다. CPU가 쓴 데이터가 아직 캐시에만 있고 메모리에는 옛 값이 남아 있는 일은 캐시가 없는 시험대에서 일어날 수 없습니다. 커널 문서는 같은 버퍼를 여러 번 쓰면서 중간에 내용을 고친다면 CPU와 장치가 올바른 데이터를 보도록 [동기화하라고](https://github.com/torvalds/linux/blob/v6.12/Documentation/core-api/dma-api-howto.rst?plain=1#L627-L630) 적습니다. 여기서는 버퍼를 한 번 매핑해 두고 여러 작업에 다시 쓰는 드라이버를 가정합니다. 작업마다 `dma_map_single`을 새로 부른다면 매핑이 동기화를 겸합니다. 매핑을 유지한 채 내용을 바꾸면서 이 한 줄을 빠뜨리면, 하드웨어가 캐시를 맞춰 주지 않는 칩의 장치는 옛 데이터를 더할 수 있습니다. 캐시가 일관된 기계에서도 커널이 [중간 버퍼를 거쳐](<https://github.com/torvalds/linux/blob/v6.12/Documentation/core-api/swiotlb.rst?plain=1#L77-L82>) DMA를 하면 이 호출이 복사를 맡으므로 같은 일이 생깁니다.

커널의 `CONFIG_DMA_API_DEBUG`도 이 버그는 알려 주지 않습니다. [동기화 함수가 불렸을 때](<https://github.com/torvalds/linux/blob/v6.12/kernel/dma/debug.c#L1095-L1168) 주소, 길이, 방향이 매핑과 맞는지 볼 뿐, 불렀어야 할 호출이 없다는 것은 모릅니다. 매핑을 잘못 쓴 버그에는 쓸모가 있으므로 켜 두되, 통과를 동기화가 맞다는 증거로 삼지는 않습니다.

잠금도 같은 처지입니다. 커널에서는 `csum_submit()` 도중에 인터럽트가 들어오거나 다른 CPU에서 `csum_irq()`가 돌 수 있어 `submitted`와 `reaped`를 지켜야 합니다. 이 시험대는 스레드가 하나라 잠금이 없어도 틀리지 않습니다. 이런 버그는 [정하는 순서](#어디서-돌릴지-정하는-순서)의 4번에서 다룹니다.

늦게 도착하는 쓰기도 없습니다. PCI 같은 버스에서는 `writel`이 돌아온 뒤에도 값이 아직 장치에 닿지 않았을 수 있고, 커널 문서는 닿은 것을 확인하려면 [같은 장치를 읽으라고](https://github.com/torvalds/linux/blob/v6.12/Documentation/driver-api/device-io.rst?plain=1#L73-L78) 합니다. 고친 `csum_irq()`는 `DONE`을 지운 뒤 `COUNT`를 읽으므로 이 조건도 채우지만, 그 사실을 이 시험대가 확인해 준 것은 아닙니다.

### 결과를 한자리에

| 버그 | 기능 모델 | RTL | RTL, 메모리를 늦춤 | 드러난 조건 |
|---|---|---|---|---|
| 길이 단위 (드라이버) | 8/8 실패 | 8/8 실패 | 8/8 실패 | 값의 뜻 |
| 지우는 순서 (드라이버) | 통과 | 4/8 실패 | 2/8 실패 | 접근 사이에 끝난 작업 |
| 이른 덧셈 (RTL) | 통과 | 통과 | 8/8 실패 | 늦은 메모리 |
| 캐시 정리 (드라이버) | 통과 | 통과 | 통과 | 시험대에 없음 |

길이 버그는 두 곳에서 모두 실패하지만 모습이 다릅니다. 길이가 4의 배수가 아닐 때 모델은 틀린 합계를 내고, RTL은 작업을 끝내지 못해 `TIMEOUT`이 됩니다. 문서가 금지한 입력에서 모델과 RTL이 같이 움직인다고 기대할 수는 없습니다.

메모리를 늦춘 열은 `STALL=3`입니다. 지우는 순서 버그는 여기서 오히려 덜 실패합니다. 메모리가 느려지면 작업 2도 늦게 끝나 위험한 구간을 벗어나는 경우가 생깁니다. 조건 하나로 모든 버그를 드러낼 수는 없으므로 길이와 지연을 함께 바꿔 가며 돌립니다.

## 기능 모델에 시간을 넣으면

지우는 순서 버그를 꼭 RTL에서만 찾을 수 있는 것은 아닙니다. `model.c`는 `MODEL_DELAY`를 주면 작업을 바로 끝내지 않고 레지스터 접근이 그만큼 지난 뒤에 끝냅니다.

```bash
for d in 0 1 2 3 4 5; do echo "delay=$d $(MODEL_DELAY=$d ./last-model | tail -1)"; done
```

```text
delay=0 failed: 0 of 8
delay=1 failed: 0 of 8
delay=2 failed: 8 of 8
delay=3 failed: 8 of 8
delay=4 failed: 0 of 8
delay=5 failed: 0 of 8
```

지연이 2나 3이면 작업 2가 `COUNT`를 읽은 뒤, `DONE`이 지워지기 전에 끝나서 같은 버그가 드러납니다. 0과 1이면 `COUNT`를 읽기 전에 이미 끝나 있고, 4 이상이면 지운 뒤에 끝나 `DONE`이 다시 섭니다. 위험한 값은 핸들러가 레지스터에 접근하는 횟수와 불리는 시점이 정하므로, 한 값만 고르지 말고 범위를 훑습니다. RTL보다 먼저, 노트북에서 1초도 안 걸려 찾은 셈입니다. 고친 드라이버는 여섯 지연에서 모두 통과합니다. 그러니 기능 모델을 만든다면 완료 시점을 바꿀 손잡이를 처음부터 넣어 두는 편이 좋습니다.

그래도 RTL이 필요한 까닭은 두 가지입니다. 첫째, 이 손잡이는 "작업이 접근 사이에 끝날 수 있다"를 이미 떠올린 사람만 넣습니다. QEMU의 교육용 장치 `edu`도 DMA 완료를 늦추지만 길이와 상관없이 [100 ms 뒤로 고정](https://github.com/qemu/qemu/blob/v11.1.0/hw/misc/edu.c#L190-L192)하고, 그때 데이터를 [한 번에 복사합니다](https://github.com/qemu/qemu/blob/v11.1.0/hw/misc/edu.c#L142-L176). RTL에서는 완료 시점을 따로 정해 주지 않아도 4 word 작업이 네 사이클 뒤에 끝납니다. 다만 그런 길이를 넣는 것은 여전히 시험의 몫입니다. 두 작업이 모두 16 word였다면 이 버그는 RTL에서도 통과합니다. 둘째, 이른 덧셈 같은 RTL의 실수는 어떤 손잡이를 달아도 C 모델에 나타나지 않습니다.

## 네 자리가 보여 주는 것

칩이 가까워지면 실제 회로에서 돌리는 자리가 생깁니다. **FPGA**(Field-Programmable Gate Array) 프로토타입은 같은 RTL을, 회로를 바꿔 넣을 수 있는 칩에 올려 실제 클록으로 돌립니다. 마지막은 실제 칩입니다. 네 자리는 장치의 정체가 서로 달라서 보이는 것도 다르고, 그래서 하나가 다른 하나를 대신하지 못합니다. RTL을 전용 장비에 올리는 하드웨어 에뮬레이터도 있지만 여기서는 비교하지 않습니다.

쓸 수 있는 때도 다릅니다. 기능 모델은 레지스터 문서만 있으면 만들 수 있고, co-simulation은 RTL이 있어야 합니다. FPGA는 그 RTL을 FPGA용으로 합성할 수 있어야 합니다. 시뮬레이션은 보드가 없는 CI 서버에서도 돌지만, FPGA 시험은 보드가 연결된 서버가 있어야 하고 보드 수만큼만 동시에 돌립니다.

| 자리 | 장치의 정체 | 보이는 것 | 안 보이는 것 |
|---|---|---|---|
| 기능 모델 | 사람이 쓴 C 코드 | 값의 뜻. QEMU라면 OS와 응용까지 | 넣지 않은 시간, RTL의 실수 |
| RTL co-simulation | 칩이 될 설계 | 모든 신호의 매 사이클 | 긴 실행, 넣지 않은 캐시와 OS |
| FPGA 프로토타입 | 같은 설계를 옮긴 회로 | 긴 실행, OS 부팅, 외부 장치 | 미리 고르지 않은 내부 신호 |
| 실제 칩 | 제조된 회로 | 진짜 캐시, 버스, 부하 | 디버그용으로 내놓지 않은 내부 |

속도 차이는 설계 크기에 따라 크게 달라집니다. [3장](/blog/tools/emulation/driver-cosim/chapter03-verilator#waveform--vcd-vs-fst)의 32비트 카운터는 Apple M2 Pro에서 1초에 1,600만 사이클 넘게 돌았습니다. 반면 RISC-V 칩을 통째로 만드는 Chipyard의 1.13.0 문서는 [소프트웨어 RTL 시뮬레이터가 1 kHz 수준](https://github.com/ucb-bar/chipyard/blob/1.13.0/docs/Simulation/index.rst?plain=1#L9-L13)이라고 적습니다. 1 GHz로 돌 칩의 1초가 10억 사이클이므로, 1 kHz라면 100만 초, 열하루가 넘습니다. 이만한 크기의 설계에서 OS 부팅을 여기서 돌리지 않는 이유입니다.

같은 문서는 FireSim으로 FPGA에서 가속한 시뮬레이션이 100 MHz 수준이라 OS 부팅과 전체 작업에 맞지만, 컴파일에 여러 시간이 걸리고 내부를 보기는 더 어렵다고 비교합니다. FPGA 프로토타입의 속도를 잰 값은 아닙니다.

FPGA에서 내부 신호를 보는 한 가지 방법은 로직 분석기 회로를 설계에 함께 넣는 것입니다. AMD의 Vivado 문서 UG908에 따르면 이 회로는 [디버그하려고 고른 신호](https://docs.amd.com/r/2023.2-English/ug908-vivado-programming-debugging/Using-the-Netlist-Insertion-Debug-Probing-Flow)에 맞춰 만들어집니다. 회로의 폭이나 깊이를 바꾸려면 [배치와 배선이 끝난 설계를 다시 구현](https://docs.amd.com/r/2023.2-English/ug908-vivado-programming-debugging/Incremental-Compile-with-Debug-Core-ILA-Modifications)하고, 이미 넣은 회로에 연결된 신호만 바꿀 때는 [나머지 설계를 그대로 두고 그 연결만 고치는 흐름](https://docs.amd.com/r/2023.2-English/ug908-vivado-programming-debugging/Using-Vivado-ECO-Flow-to-Replace-Existing-Debug-Probes)도 있습니다. 어느 쪽이든 다시 돌리기만 하면 다른 신호를 볼 수 있는 시뮬레이션보다 번거롭습니다.

디버그 회로를 따로 넣지 않은 칩에서 지우는 순서 버그를 만났다면, 볼 수 있는 것은 `reaped=1 COUNT=2 DONE=0`처럼 드라이버가 남긴 기록과 읽을 수 있는 레지스터뿐입니다. 남은 바이트 수인 `left`는 레지스터로 내놓지 않았으니 읽을 길이 없습니다. 그나마 이 버그는 드라이버를 고치면 됩니다. 이른 덧셈은 이미 만든 칩에서 RTL을 고쳐 해결할 수 없고, 드라이버가 그 조건을 피해 갈 수 있을 때만 우회합니다. RTL의 버그일수록 칩이 나오기 전에 찾아야 하는 이유입니다.

## 어디서 돌릴지 정하는 순서

새 버그를 의심하거나 시험을 하나 더할 때 위에서부터 묻고, 처음 "예"가 나온 자리에서 돌립니다. 한 자리에서 통과했다고 뒤의 질문을 건너뛰지는 않습니다. 통과는 그 자리에 있는 조건에서만 맞다는 뜻입니다.

1. **언제 읽고 쓰든 틀리는가?** 단위, 비트의 뜻, 오류 처리가 여기에 듭니다. 기능 모델에서 돌립니다. RTL이 없어도 돌릴 수 있고, 여기서 틀리면 뒤의 자리로 갈 필요가 없습니다. 정상 입력만 넣지 말고 범위를 넘는 주소와 길이도 넣어 드라이버가 오류를 어떻게 돌려주는지 봅니다. 장치 등록이나 `ioctl`처럼 커널과 맞물리는 코드는 QEMU처럼 OS까지 올릴 수 있는 기능 모델에서 돌립니다. 모델과 드라이버가 같은 헤더를 쓴다면 오프셋 오타는 여기서 드러나지 않으므로, RTL이 나오면 같은 시험을 한 번 더 돌립니다.
2. **드라이버와 장치가 겹쳐 움직일 때만 틀리는가?** 인터럽트, 완료 비트, 큐가 여기에 듭니다. 기능 모델에 지연을 넣어 먼저 훑고, 같은 시험을 RTL co-simulation에서 메모리와 버스를 늦춰 가며 돌립니다. RTL 자체를 의심할 때는 처음부터 여기입니다. RTL이 이미 있고 기능 모델이 없다면, 모델을 새로 쓰기보다 RTL에 바로 붙이는 편이 빠를 수 있습니다.
3. **오래 돌리거나, 실제 외부 장치나 RTL 위에서 도는 OS가 있어야 나타나는가?** FPGA 프로토타입에서 재현합니다. 원인을 찾을 때는 실패한 순서를 짧게 줄여 2번으로 가져옵니다. 지우는 순서 버그도 작업 두 개로 줄어들었기에 파형 열 줄로 설명됐습니다.
4. **여러 CPU나 잠금에 달렸는가?** 커널을 부팅할 수 있는 QEMU에서 CPU를 둘 이상 켜고 [KCSAN](https://github.com/torvalds/linux/blob/v6.12/Documentation/dev-tools/kcsan.rst)과 [lockdep](https://github.com/torvalds/linux/blob/v6.12/Documentation/locking/lockdep-design.rst)을 먼저 돌립니다. KCSAN은 여러 CPU가 보호 없이 같은 값을 건드리는 곳을, lockdep은 잠금을 잘못 쓰는 순서를 찾아 줍니다. RTL도 보드도 필요 없습니다. 둘 다 실행된 코드에서만 찾고, 빠진 메모리 배리어는 일부만 찾습니다.
5. **캐시나 실제 버스의 순서에 달렸는가?** 그 부품이 들어 있는 자리라야 보입니다. 해당 CPU까지 올린 FPGA나 실제 칩입니다. 돌리기 전에 커널의 DMA와 레지스터 접근 규칙을 코드 리뷰에서 먼저 확인합니다.

앞의 세 버그는 1번과 2번에서, 캐시 정리는 5번에서 걸립니다. 자리를 하나만 고르는 것이 아니라 같은 `driver.c`를 옮겨 다니게 만드는 것이 목적이고, 포트 함수를 떼어 낸 이유도 그것입니다.

대신 장치가 여러 벌이 됩니다. `LEN`의 단위를 바꾸면 `csum.h`, `model.c`, `csum.sv`를 함께 고쳐야 하고, 버스가 바뀌면 `rtl_port.cpp`도 다시 씁니다. 기능 모델이 RTL보다 뒤처지면 통과했다는 결과가 뜻을 잃으므로, 두 프로그램에 같은 시험을 자동으로 돌려 어긋난 쪽을 바로 찾는 것이 유지 방법입니다. 실패를 다시 만들려면 RTL, 드라이버, 포트 코드의 버전과 함께 시뮬레이터와 컴파일러의 버전, 옵션도 적어 둡니다.

이 글의 실험에도 한계가 있습니다. 버스는 레지스터 접근이 늘 두 사이클인 단순한 것이고, FPGA와 실제 칩은 문서로만 비교했습니다. 실패한 길이 1~4 word는 이 시험대의 값이지 다른 장치에 옮겨 쓸 수 있는 숫자가 아닙니다.

## 직접 돌려 보기

macOS 27.2.1(Apple M2 Pro)에서 Verilator 5.054와 Apple clang 21.0.0으로 돌렸습니다. Verilator는 `brew install verilator`로 설치합니다. `build.sh`의 `--trace-vcd`는 5.036에서 생긴 옵션이고 Ubuntu 24.04의 패키지는 5.020이므로, 거기서는 더 새로운 판을 설치합니다. 필요한 파일은 앞에 나온 `driver.c`와 아래 일곱 개이고, 모두 한 폴더에 둡니다. `build.sh`는 이름과 버그 옵션을 받아 `이름-model`과 `이름-rtl` 두 프로그램을 만듭니다.

```bash title="build.sh"
#!/bin/sh
# usage: ./build.sh NAME [-DBUG_...]   -> ./NAME-model and ./NAME-rtl
set -e
name=$1; shift
cc -std=c11 -Wall -Wextra -Werror "$@" driver.c test.c model.c -o "$name-model"
verilator --cc --exe --build --trace-vcd -Wall --top-module csum "$@" \
  ${1:+-CFLAGS "$*"} --Mdir "obj-$name" -o "../$name-rtl" \
  csum.sv rtl_port.cpp driver.c test.c >"$name-build.log" 2>&1 || { cat "$name-build.log"; exit 1; }
```

RTL입니다. 레지스터 처리, 작업 대기열, 합계 계산이 한 `always_ff` 안에 있습니다.

<details>
<summary>csum.sv</summary>

```systemverilog title="csum.sv"
`timescale 1ns/1ps
module csum (
  input  logic        clk, rst,
  // register bus: one request per cycle, read data valid one cycle later
  input  logic        bus_en, bus_wr,
  input  logic [4:0]  bus_addr,
  input  logic [31:0] bus_wdata,
  output logic [31:0] bus_rdata,
  output logic        irq,
  // memory read port: mem_rdata counts only in cycles where mem_ready is 1
  output logic        mem_req,
  output logic [31:0] mem_addr,
  input  logic        mem_ready,
  input  logic [31:0] mem_rdata
);
  logic [31:0] src, len, count, sum;
  logic [31:0] result [2];
  logic        done, busy, waiting;
  logic [31:0] addr, left, next_addr, next_len;

  wire beat = busy && mem_ready;
`ifdef BUG_SUM_EARLY
  wire add  = busy;                       // adds mem_rdata before it is ready
`else
  wire add  = beat;
`endif
  wire last   = beat && left == 4;
  wire submit = bus_en && bus_wr && bus_addr == 5'h08 && bus_wdata[0];
  wire clear  = bus_en && bus_wr && bus_addr == 5'h0C && bus_wdata[0];

  assign irq      = done;
  assign mem_req  = busy;
  assign mem_addr = addr;

  always_ff @(posedge clk) begin
    if (rst) begin
      {src, len, count, sum, addr, left, next_addr, next_len} <= '0;
      {done, busy, waiting} <= '0;
      result[0] <= '0;
      result[1] <= '0;
      bus_rdata <= '0;
    end else begin
      if (bus_en && bus_wr && bus_addr == 5'h00) src <= bus_wdata;
      if (bus_en && bus_wr && bus_addr == 5'h04) len <= bus_wdata;
      if (bus_en && !bus_wr)
        case (bus_addr)
          5'h0C:   bus_rdata <= {31'b0, done};
          5'h10:   bus_rdata <= count;
          5'h14:   bus_rdata <= result[0];
          5'h18:   bus_rdata <= result[1];
          default: bus_rdata <= '0;
        endcase

      if (last)       done <= 1'b1;       // a new completion wins over a clear
      else if (clear) done <= 1'b0;

      if (add) sum <= sum + mem_rdata;
      if (beat) begin
        addr <= addr + 4;
        left <= left - 4;
      end
      if (last) begin
        result[count[0]] <= sum + mem_rdata;
        count   <= count + 1;
        sum     <= '0;
        busy    <= waiting;               // start the waiting job, if any
        addr    <= next_addr;
        left    <= next_len;
        waiting <= 1'b0;
      end
      if (submit) begin
        if (!busy || (last && !waiting)) begin
          busy <= 1'b1;
          addr <= src;
          left <= len;
        end else begin
          waiting   <= 1'b1;
          next_addr <= src;
          next_len  <= len;
        end
      end
    end
  end
endmodule
```

</details>

헤더와 두 포트입니다. `model.c`와 `rtl_port.cpp`가 같은 함수를 어떻게 다르게 채우는지 비교하며 읽으면 됩니다.

<details>
<summary>csum.h</summary>

```c title="csum.h"
/* Register map (byte offsets) and the functions each platform must supply. */
#ifndef CSUM_H
#define CSUM_H
#include <stdint.h>
#ifdef __cplusplus
extern "C" {
#endif

#define REG_SRC     0x00  /* bus address of the buffer */
#define REG_LEN     0x04  /* length in bytes, multiple of 4, not 0 */
#define REG_SUBMIT  0x08  /* write 1: queue a job (one running, one waiting) */
#define REG_STATUS  0x0C  /* bit 0 DONE: set by every finished job, write 1 to clear */
#define REG_COUNT   0x10  /* number of finished jobs since reset */
#define REG_RESULT0 0x14  /* sum of jobs 0, 2, 4, ... */
#define REG_RESULT1 0x18  /* sum of jobs 1, 3, 5, ... */
#define STATUS_DONE 1u

/* Port layer: the only part that changes between platforms. */
uint32_t reg_read(uint32_t off);
void     reg_write(uint32_t off, uint32_t val);
uint32_t dma_addr(const void *buf);
void     dma_sync_for_device(const void *buf, uint32_t bytes);

/* Driver core: the same source on every platform. */
struct csum_dev {
    uint32_t submitted;
    uint32_t reaped;
    uint32_t result[2];
};
int  csum_submit(struct csum_dev *d, const uint32_t *buf, uint32_t words);
void csum_irq(struct csum_dev *d);

/* Test support, also supplied by each platform. */
#define DMA_WORDS 4096
extern uint32_t dma_mem[DMA_WORDS];
void port_reset(void);
int  port_irq(void);    /* level of the interrupt line */
void port_idle(void);   /* let the device run a little */
void port_finish(void);

#ifdef __cplusplus
}
#endif
#endif
```

</details>

<details>
<summary>model.c</summary>

```c title="model.c"
#include <stdlib.h>
#include <string.h>
#include "csum.h"

/* Functional model: register meaning only. MODEL_DELAY=n finishes a job n
 * register accesses (or idle steps) after it starts; the default is at once. */
static struct {
    uint32_t src, len, status, count, result[2];
    struct { uint32_t src, len; } job[2];
    int queued, wait;
} m;
static int delay;

static void finish_job(void)
{
    uint32_t s = 0;

    for (uint32_t i = 0; i < m.job[0].len / 4; i++)
        s += dma_mem[m.job[0].src / 4 + i];
    m.result[m.count++ & 1] = s;
    m.status |= STATUS_DONE;
    m.job[0] = m.job[1];
    m.queued--;
    m.wait = delay;
}

static void step(void)
{
    if (m.queued && --m.wait <= 0)
        finish_job();
}

uint32_t reg_read(uint32_t off)
{
    step();
    switch (off) {
    case REG_STATUS:  return m.status;
    case REG_COUNT:   return m.count;
    case REG_RESULT0: return m.result[0];
    case REG_RESULT1: return m.result[1];
    default:          return 0;
    }
}

void reg_write(uint32_t off, uint32_t val)
{
    step();
    switch (off) {
    case REG_SRC:    m.src = val; break;
    case REG_LEN:    m.len = val; break;
    case REG_STATUS: m.status &= ~val; break;
    case REG_SUBMIT:
        if (!m.queued)
            m.wait = delay;
        m.job[m.queued].src = m.src;
        m.job[m.queued++].len = m.len;
        if (delay == 0)
            finish_job();
        break;
    }
}

uint32_t dma_addr(const void *buf) { return (uint32_t)((const char *)buf - (const char *)dma_mem); }
void dma_sync_for_device(const void *buf, uint32_t bytes) { (void)buf; (void)bytes; }

void port_reset(void)
{
    const char *s = getenv("MODEL_DELAY");
    delay = s ? atoi(s) : 0;
    memset(&m, 0, sizeof m);
}
int  port_irq(void)    { return m.status & STATUS_DONE; }
void port_idle(void)   { step(); }
void port_finish(void) { }
```

</details>

<details>
<summary>rtl_port.cpp</summary>

```cpp title="rtl_port.cpp"
#include <cstdlib>
#include "Vcsum.h"
#include "verilated.h"
#include "verilated_vcd_c.h"
#include "csum.h"

static VerilatedContext ctx;
static Vcsum dut{&ctx};
static VerilatedVcdC *vcd;
static unsigned long cycle;
static int stall;                         // STALL=n: memory is late every n-th cycle

// One clock cycle: settle inputs while clk is low, then the rising edge.
static void tick()
{
    dut.clk = 0;
    dut.mem_ready = !(stall && cycle % stall == 0);
    dut.mem_rdata = dut.mem_ready ? dma_mem[dut.mem_addr / 4 % DMA_WORDS] : 0xdeadbeef;
    dut.eval();
    if (vcd) vcd->dump(ctx.time());
    ctx.timeInc(5000);                    // time unit is 1 ps: 10 ns per cycle
    dut.clk = 1;
    dut.eval();
    if (vcd) vcd->dump(ctx.time());
    ctx.timeInc(5000);
    ++cycle;
}

// One register access takes two cycles: the request, then the data.
static uint32_t bus(bool wr, uint32_t off, uint32_t val)
{
    dut.bus_en = 1; dut.bus_wr = wr; dut.bus_addr = off; dut.bus_wdata = val;
    tick();
    dut.bus_en = 0; dut.bus_wr = 0;
    tick();
    return dut.bus_rdata;
}

uint32_t reg_read(uint32_t off) { return bus(false, off, 0); }
void reg_write(uint32_t off, uint32_t val) { bus(true, off, val); }

uint32_t dma_addr(const void *buf) { return (uint32_t)((const char *)buf - (const char *)dma_mem); }
void dma_sync_for_device(const void *buf, uint32_t bytes) { (void)buf; (void)bytes; }

void port_reset(void)
{
    if (const char *s = getenv("STALL")) stall = atoi(s);
    if (const char *f = getenv("VCD"); f && !vcd) {
        ctx.traceEverOn(true);
        vcd = new VerilatedVcdC;
        dut.trace(vcd, 1);
        vcd->open(f);
    }
    dut.rst = 1; tick(); tick();
    dut.rst = 0; tick();
}
int  port_irq(void)    { return dut.irq; }
void port_idle(void)   { tick(); }
void port_finish(void) { if (vcd) vcd->close(); dut.final(); }
```

</details>

시험 코드와 파형을 읽는 스크립트입니다.

<details>
<summary>test.c</summary>

```c title="test.c"
#include <stdio.h>
#include <stdlib.h>
#include "csum.h"

uint32_t dma_mem[DMA_WORDS];

static uint32_t sum(const uint32_t *p, uint32_t words)
{
    uint32_t s = 0;
    while (words--)
        s += *p++;
    return s;
}

/* Two back-to-back jobs: 16 words, then n words. Returns 0 on success. */
static int run_case(uint32_t n)
{
    struct csum_dev d = {0};
    const uint32_t *a = dma_mem, *b = dma_mem + 1024;
    int left = 1000;

    port_reset();
    csum_submit(&d, a, 16);
    csum_submit(&d, b, n);
    while (d.reaped != d.submitted && left--) {
        if (port_irq())
            csum_irq(&d);
        else
            port_idle();
    }
    printf("job2=%2u words: ", n);
    if (d.reaped != d.submitted) {
        printf("TIMEOUT  reaped=%u COUNT=%u DONE=%u\n",
               d.reaped, reg_read(REG_COUNT), reg_read(REG_STATUS));
        return 1;
    }
    if (d.result[0] != sum(a, 16) || d.result[1] != sum(b, n)) {
        printf("BAD SUM  got %08x %08x, want %08x %08x\n",
               d.result[0], d.result[1], sum(a, 16), sum(b, n));
        return 1;
    }
    printf("ok\n");
    return 0;
}

int main(int argc, char **argv)
{
    uint32_t first = argc > 1 ? (uint32_t)atoi(argv[1]) : 1;
    uint32_t last = argc > 1 ? first : 8;
    int failed = 0;

    for (uint32_t i = 0; i < DMA_WORDS; i++)
        dma_mem[i] = 0x01000193u * (i + 1);
    for (uint32_t n = first; n <= last; n++)
        failed += run_case(n);
    port_finish();
    printf("failed: %d of %u\n", failed, last - first + 1);
    return failed != 0;
}
```

</details>

<details>
<summary>wave.py</summary>

```python title="wave.py"
#!/usr/bin/env python3
"""Print the register-bus cycles around the first interrupt in a VCD file."""
import sys

REGS = {0x00: "SRC", 0x04: "LEN", 0x08: "SUBMIT", 0x0C: "STATUS",
        0x10: "COUNT", 0x14: "RESULT0", 0x18: "RESULT1"}
ids, now, rows, t = {}, {}, {}, 0
for line in open(sys.argv[1]):
    w = line.split()
    if not w:
        continue
    if w[0] == "$var":
        ids.setdefault(w[4], w[3])          # first scope wins
    elif line[0] == "#":
        t = int(line[1:])
    elif line[0] == "b":
        now[w[1]] = int(w[0][1:], 2)
    elif line[0] in "01":
        now[w[0][1:]] = int(line[0])
    if line[0] in "#b01":
        rows[t] = dict(now)

# clk is low at every multiple of 10 ns: values the next rising edge will see
low = [rows[k] for k in sorted(rows) if k % 10000 == 0]
get = lambda r, name: r[ids[name]]
start = next(i for i, r in enumerate(low) if get(r, "done"))
print("cycle  bus            left  count  DONE")
for i, r in enumerate(low[start - 1:start + 10], -1):
    bus = ""
    if get(r, "bus_en"):
        bus = ("write " if get(r, "bus_wr") else "read ") + REGS[get(r, "bus_addr")]
    left = get(r, "left") if get(r, "busy") else "-"
    print(f"{i:5}  {bus:13} {left:>5} {get(r, 'count'):6} {get(r, 'done'):5}")
```

</details>

빌드가 멈추면 이름이 `-build.log`로 끝나는 파일에 Verilator의 메시지가 있습니다. `csum.sv`에서 `beat`까지 `mem_ready`를 보지 않게 바꿔 보면 `UNUSEDSIGNAL` 경고로 빌드가 멈춥니다. `-Wall`이 쓰이지 않는 입력을 찾아 준 것입니다. 이른 덧셈 버그는 신호를 한 곳에서는 쓰고 있어 이 검사를 지나갑니다.

## 이 시리즈에서 갈 곳

이 글의 부품을 하나씩 실제 크기로 키우는 것이 나머지 장입니다. 순서대로 읽어도 되고, 막힌 곳부터 골라도 됩니다.

| 궁금한 것 | 장 |
|---|---|
| RTL 쪽에서 C 함수를 부르는 표준 방법 | [2장 DPI-C](/blog/tools/emulation/driver-cosim/chapter02-dpi-c-basics) |
| RTL이 C++ 객체가 되는 과정, 파형 형식 | [3장 Verilator](/blog/tools/emulation/driver-cosim/chapter03-verilator) |
| 시험을 Python으로 쓰기 | [4장 cocotb](/blog/tools/emulation/driver-cosim/chapter04-cocotb) |
| 기능 모델에 시간을 체계적으로 넣기 | [5장 SystemC TLM](/blog/tools/emulation/driver-cosim/chapter05-systemc-tlm) |
| AXI 버스를 다루는 BFM을 SystemVerilog로 쓰기 | [6장 BFM](/blog/tools/emulation/driver-cosim/chapter06-bfm) |
| 기댓값을 만드는 기준 모델 | [7장 UVM과 C 모델](/blog/tools/emulation/driver-cosim/chapter07-uvm-c-model) |
| AXI를 다루는 C++ 포트, `readl`을 쓰는 드라이버, pytest와 CI | [8장 통합](/blog/tools/emulation/driver-cosim/chapter08-end-to-end) |

9~16장은 버그를 찾고 좁히는 방법을 다루는 후반부입니다. 플랫폼 고르기(9), 파형 읽기(10), 어서션과 커버리지(11), FPGA(12)와 에뮬레이터(13), 모델과 RTL의 불일치(14), 실패 분류(15), 칩이 나온 뒤로 넘기기(16) 순서이고, 링크가 없는 장은 준비 중입니다.

## 정리

- 기능 모델은 값의 뜻을 틀린 버그를 잡습니다. 시간은 만든 사람이 넣은 만큼만 있으므로, 완료를 늦추는 손잡이를 달아야 순서 버그까지 봅니다.
- RTL co-simulation은 드라이버가 레지스터에 접근하는 사이에 장치가 움직이는 것을 보여 줍니다. 완료 비트는 먼저 지우고 나중에 셉니다.
- RTL에 붙였어도 메모리와 버스가 얌전하면 RTL의 버그는 숨습니다.
- 포트에서 비워 둔 함수는 그 시험대가 검증하지 못한 것의 목록입니다. 캐시는 그 부품이 있는 자리로, 동시 실행은 CPU가 둘 이상인 커널로 넘깁니다.

## 다음 장 예고

이 글은 C++ 쪽에서 핀을 직접 움직였습니다. 다음 장은 반대로 SystemVerilog 코드가 C 함수를 부르게 하는 표준 인터페이스 DPI-C를 다룹니다. 자료형이 어떻게 대응하고 어떤 호출이 허용되는지를 Verilator에서 확인합니다.

## 1차 자료

- [Linux v6.12](https://github.com/torvalds/linux/tree/v6.12): `Documentation/core-api/dma-api-howto.rst`, `Documentation/driver-api/device-io.rst`, `drivers/dma/xilinx/xilinx_dma.c`, `kernel/dma/debug.c`, `Documentation/dev-tools/kcsan.rst`, `Documentation/locking/lockdep-design.rst`
- [QEMU v11.1.0 `hw/misc/edu.c`](https://github.com/qemu/qemu/blob/v11.1.0/hw/misc/edu.c): 레지스터 접근 callback과 DMA 타이머. `hw/dma/xlnx-zdma.c`: 레지스터 쓰기 안에서 끝나는 전송
- [Chipyard 1.13.0 Simulation](https://github.com/ucb-bar/chipyard/blob/1.13.0/docs/Simulation/index.rst): 소프트웨어 시뮬레이션과 FPGA 가속의 비교
- [AMD UG908 2023.2](https://docs.amd.com/r/2023.2-English/ug908-vivado-programming-debugging/Using-the-Netlist-Insertion-Debug-Probing-Flow): Vivado의 디버그 신호 삽입

## 관련 항목

- [Ch 2: SystemVerilog DPI-C 기초](/blog/tools/emulation/driver-cosim/chapter02-dpi-c-basics) — C와 RTL을 잇는 다른 길
- [Ch 8: End-to-End Driver + RTL Co-simulation](/blog/tools/emulation/driver-cosim/chapter08-end-to-end) — 인터럽트 핸들러를 버스 접근 도중에 부르면 생기는 문제까지 다루는 통합 예
- [PCIe Ch 11: DMA·IOMMU](/blog/embedded/hardware/pcie/chapter11-linux-dma) — 이 글에서 비워 둔 DMA 포트가 실제 커널에서 하는 일. 주소 매핑, 방향, CPU가 버퍼를 돌려받는 시점
