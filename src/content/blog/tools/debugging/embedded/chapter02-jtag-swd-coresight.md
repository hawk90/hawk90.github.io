---
title: "JTAG·SWD·CoreSight 분석 — ARM 디버그 인터페이스 비교"
slug: "tools/debugging/embedded/chapter02-jtag-swd-coresight"
date: 2026-05-26T09:02:00
description: "GDB의 하드웨어 브레이크포인트 요청 하나가 JTAG·SWD 선을 지나 칩의 FPB 레지스터 쓰기가 되기까지 따라가고, 연결이 끊긴 층을 OpenOCD 메시지로 나눕니다."
tags: [jtag, swd, coresight, arm, embedded]
series: "Embedded Debugging"
seriesOrder: 2
draft: false
topics: ["tools", "tools/debugging"]
---

[1장](/blog/tools/debugging/embedded/chapter01-rsp-protocol)에서 GDB는 `Z1,8000128,2`라는 패킷으로 "0x08000128에 하드웨어 브레이크포인트를 걸라"고 요청했습니다. 그런데 칩은 GDB의 패킷을 모릅니다. 칩으로 들어가는 것은 네 가닥(JTAG) 또는 두 가닥(SWD)의 선뿐입니다.

이 장은 그 요청 하나를 칩 안의 레지스터까지 따라갑니다. 길을 알고 나면 연결이 안 될 때 "디버거가 안 붙는다"가 아니라 어느 층에서 끊겼는지를 말할 수 있습니다.

:::tldr
OpenOCD는 `Z1` 하나를 레지스터 쓰기 몇 번으로 바꿉니다. 쓰기는 선(JTAG·SWD), DP(Debug Port), AP(Access Port)를 차례로 지나 FPB(Flash Patch and Breakpoint)라는 비교기에 닿습니다. 층마다 끊겼을 때 남는 메시지가 다르므로, 마지막으로 성공한 줄을 보면 다음에 볼 곳이 정해집니다.
:::

## 요청 하나가 지나는 길

![Z1 요청이 GDB, OpenOCD, JTAG 또는 SWD 선, DP, MEM-AP를 지나 FPB 비교기 0의 값 48000129가 되는 경로. 오른쪽에는 선, DP, AP, FPB에서 끊겼을 때의 증상이 적혀 있음](/images/blog/debugging/embedded/diagrams/ch02-z1-through-layers.svg)

위에서 아래로 읽습니다. 가운데는 같은 요청이 각 층에서 어떤 모습인지, 오른쪽은 그 층에서 끊기면 무엇이 보이는지입니다. 칩 안의 세 칸이 이 장에서 새로 나오는 이름입니다.

- **DP**는 선의 반대쪽 끝입니다. 디버그 회로의 전원을 요청하고, 어느 AP와 이야기할지 고릅니다.
- **AP**는 DP 뒤에 달린 출입문입니다. 이 장에서 쓰는 MEM-AP는 "이 주소에 이 값을 써라"를 칩 내부 버스의 접근으로 바꿉니다. DP와 AP를 묶어 DAP(Debug Access Port)라고 부릅니다.
- **FPB**는 코어 옆에 있는 주소 비교기입니다. 코어가 비교기에 적힌 주소의 명령을 가져오면 멈추게 합니다.

FPB처럼 디버그와 추적(trace)을 맡는 Arm의 회로 묶음을 CoreSight라고 합니다.

## `Z1`이 레지스터 쓰기로 바뀌는 순간

보드에서는 선 위로 무엇이 지나갔는지 보기 어렵습니다. 그래서 칩 쪽을 작은 프로그램으로 바꿨습니다. OpenOCD 0.12.0은 `remote_bitbang` 드라이버로 핀 상태를 TCP로 주고받을 수 있습니다. `fakechip.py`는 그 신호를 받아 JTAG 상태 머신, DP, AP, 레지스터 몇 개를 흉내 내고, DP와 AP에 들어온 접근을 전부 기록합니다. GDB 대신 `z1.py`가 1장의 형식으로 패킷을 보냅니다. 코드는 [끝부분](#실험-코드)에 있습니다.

```bash
python3 z1.py Z1,8000128,2 Z1,800012a,2 z1,8000128,2
```

```text
Z1,8000128,2 -> OK
    DP write SELECT    00000000
    AP write TAR       e0002008
    AP write DRW       48000129
    DP read  CTRL/STAT f0000000
    DP read  RDBUFF    f0000000
    AP write TAR       e0002000
    AP write DRW       00000003
    DP read  CTRL/STAT f0000000
    DP read  RDBUFF    f0000000
    AP write TAR       e0002000
    AP read  DRW       00000261
    DP read  RDBUFF    00000261
    DP read  CTRL/STAT f0000000
    DP read  RDBUFF    f0000000
Z1,800012a,2 -> OK
    AP write TAR       e000200c
    AP write DRW       88000129
    DP read  CTRL/STAT f0000000
    DP read  RDBUFF    f0000000
z1,8000128,2 -> OK
    AP write TAR       e0002008
    AP write DRW       00000000
    DP read  CTRL/STAT f0000000
    DP read  RDBUFF    f0000000
```

OpenOCD와 레지스터 접근은 실제이고, 칩은 흉내입니다. 이 가짜 칩은 명령을 실행하지 않으므로 브레이크포인트에서 멈추는 모습은 볼 수 없습니다. 기록을 읽기 쉽게 OpenOCD가 주기적으로 상태를 읽는 동작은 `poll off`로 껐습니다. 전압, 파형, 실제 칩의 응답 시간도 이 실험으로는 알 수 없습니다.

기록에서 `Z1`의 핵심은 두 쌍입니다. TAR(Transfer Address Register)에 주소를 쓰고 DRW(Data Read/Write)에 값을 쓰면 버스 쓰기 한 번이 됩니다.

1. `0xE0002008`에 `0x48000129`를 씁니다. FPB의 첫 비교기 `FP_COMP0`입니다.
2. `0xE0002000`에 3을 씁니다. FPB 전체를 켜는 `FP_CTRL`입니다. 3의 비트 0이 켜는 비트이고, 비트 1은 KEY입니다. KEY가 0인 쓰기는 칩이 무시합니다. 다시 읽은 `0x261`의 비트 0이 1이므로 켜졌습니다.

`0x48000129`는 주소 `0x08000128`에 두 가지를 더한 값입니다. 비트 0은 이 비교기를 켭니다. 비트 30은 "이 워드의 *아래쪽* 하프워드에서 멈춰라"입니다. Thumb 명령은 2바이트 단위로 놓이는데 이 비교기는 4바이트 워드의 주소만 저장하기 때문에, 워드 안의 위치를 따로 적어야 합니다. 두 번째 요청이 그 증거입니다. `0x0800012A`는 같은 워드의 위쪽 하프워드라 비트 31이 켜진 `0x88000129`가 됐고, 두 번째 비교기(`0xE000200C`)로 갔습니다. FPB는 이미 켜져 있으므로 `FP_CTRL`은 다시 쓰지 않았습니다. 마지막 `z1`은 첫 비교기를 0으로 지웁니다.

이 인코딩은 `FP_CTRL`의 개정 필드(비트 [31:28])가 0인 FPB의 것입니다. OpenOCD의 `cortex_m_set_breakpoint()`는 이 필드가 1이면 비트 30과 31을 쓰지 않고 주소에 1만 더합니다. 개정 0에서는 주소가 `0x1FFFFFFF`를 넘으면 `cannot handle HW breakpoint above address 0x1FFFFFFE` 오류를 냅니다. 비트 [31:29]가 주소가 아니기 때문입니다. 그래서 `0x20000000`부터 시작하는 RAM에서 코드를 돌린다면 이런 칩에서는 소프트웨어 브레이크포인트를 씁니다.

나머지 줄은 확인입니다. `CTRL/STAT`을 읽는 것은 앞의 접근에서 오류 표시가 섰는지 보기 위해서입니다.

## 선 — 같은 쓰기를 JTAG와 SWD로 보내기

위 기록의 한 줄이 선 위에서는 비트 수십 개입니다. JTAG와 SWD는 이 비트를 보내는 방법이 다를 뿐, 그 뒤의 DP와 AP는 같은 구조입니다.

### JTAG는 상태를 옮겨 가며 시프트한다

JTAG는 IEEE 1149.1이 정한 TAP(Test Access Port) 구조입니다. 원래 기판의 배선을 검사하는 boundary scan을 위해 만들어졌고, Arm의 JTAG-DP가 이를 빌려 씁니다. 신호는 다음과 같습니다. 괄호 안의 표와 절 번호는 Arm의 디버그 인터페이스 명세 ADIv5(IHI 0031G)의 것입니다(Table B3-2).

| 핀 | 방향(칩 기준) | 의미 |
|---|------|------|
| TCK | 입력 | 디버거가 공급하는 클록(clock) |
| TMS | 입력 | 다음 상태를 고름 |
| TDI | 입력 | 데이터 입력 |
| TDO | 출력 | 데이터 출력 |
| TRST | 입력, 선택 사항 | TAP 비동기 리셋 |

![TMS 값에 따라 Test-Logic-Reset, Run-Test/Idle, Select-DR-Scan을 지나 왼쪽의 DR 경로 또는 오른쪽의 IR 경로로 가는 TAP 상태 머신. Pause와 Exit2 상태는 생략](/images/blog/tools/diagrams/jtag-tap-state-machine.svg)

그림에서 볼 곳은 두 갈래입니다. 오른쪽 IR(명령 레지스터) 경로로 "이제부터 AP에 접근한다"를 고르고, 왼쪽 DR(데이터 레지스터) 경로로 실제 값을 밀어 넣습니다. TMS를 1로 둔 채 TCK를 다섯 번 보내면 어느 상태에서든 Test-Logic-Reset으로 돌아갑니다(B3.2.3). TRST 핀이 없는 네 가닥 JTAG도 리셋할 수 있는 이유입니다.

아래는 리셋한 뒤 4비트 IR을 넣는 순서입니다. 예시 값 `0b0000`은 ADIv5가 boundary scan용 EXTEST 자리로 둔 값입니다.

![TMS=1을 다섯 번 보내 Reset, Run-Test/Idle에서 Select-DR-Scan·Select-IR-Scan·Capture-IR를 거쳐 Shift-IR에서 TDI 4비트를 시프트하고 Exit1-IR·Update-IR 뒤 Run-Test/Idle로 복귀하는 순서](/images/blog/debugging/embedded/diagrams/ch02-jtag-tap-sequence.svg)

Arm JTAG-DP의 IR 명령은 Table B3-3에 있습니다.

| 4비트 IR | 명령 | DR 길이 | 용도 |
|---------|------|--------|------|
| `0b1000` | ABORT | 35 | 진행 중인 AP 접근 중단 |
| `0b1010` | DPACC(DP access) | 35 | DP 레지스터 접근 |
| `0b1011` | APACC(AP access) | 35 | AP 레지스터 접근 |
| `0b1110` | IDCODE | 32 | TAP 식별 |
| `0b1111` | BYPASS | 1 | 체인에서 이 TAP을 건너뜀 |
| `0b0xxx` | IMPLEMENTATION DEFINED | — | boundary scan 등 (Table B3-4) |

DPACC와 APACC의 35비트는 데이터 32비트, 주소 2비트(`A[3:2]`), 읽기·쓰기 1비트입니다. 기록의 `AP write TAR e0002008`은 APACC를 고른 뒤 35비트를 한 번 미는 동작입니다.

리셋 직후에는 IDCODE가 골라져 있어 DR만 밀어도 IDCODE가 나옵니다(B3.3.3). OpenOCD가 처음 찍는 값이 이것입니다. `0x4BA00477`을 나누면 다음과 같습니다(B3.4.4).

| 비트 | 필드 | `0x4BA00477`에서 |
|------|------|------|
| [31:28] | VERSION | `0x4` |
| [27:12] | PARTNO | `0xBA00` |
| [11:1] | DESIGNER | `0x23B`, Arm의 JEP106 제조사 코드 |
| [0] | 항상 1 | 1 |

이 값은 Arm JTAG-DP의 ID이지 칩 모델의 ID가 아닙니다. 그래서 `0x4BA00477`이 읽혔다고 STM32F4라고 단정할 수는 없습니다.

TAP 여러 개는 TDO와 TDI를 이어 한 체인(daisy chain)으로 묶을 수 있습니다. 이때 디버거는 TAP마다 IR 길이를 알아야 원하는 TAP에만 명령을 넣고 나머지는 BYPASS로 둘 수 있습니다. OpenOCD의 `stm32f4x.cfg`가 IR 길이 4인 CPU TAP과 길이 5인 boundary scan TAP을 따로 선언하는 이유입니다.

```tcl
swj_newdap $_CHIPNAME cpu -irlen 4 -ircapture 0x1 -irmask 0xf -expected-id $_CPUTAPID
jtag newtap $_CHIPNAME bs -irlen 5
```

### SWD는 패킷을 주고받는다

SWD(Serial Wire Debug)는 클록 SWCLK와 양방향 데이터 SWDIO 두 가닥을 씁니다. 상태 머신을 옮겨 다니는 대신 접근마다 짧은 요청을 보냅니다.

![SWD 접근 하나의 구성. 8비트 요청, 방향을 바꾸는 1클록, 3비트 ACK, 32비트 데이터와 패리티](/images/blog/tools/diagrams/swd-packet-format.svg)

요청 8비트는 왼쪽부터 선에 나갑니다. `Start`는 1, `APnDP`는 AP면 1, `RnW`는 읽기면 1입니다. `A2`와 `A3`은 레지스터 주소의 비트 2와 3이고, `Par`는 앞의 네 비트의 패리티입니다. 그다음 데이터 선의 방향을 바꾸고(turnaround) 칩이 ACK 3비트로 답합니다. 쓰기는 방향을 한 번 더 바꾼 뒤 데이터를 보냅니다. turnaround가 1클록이면 쓰기와 읽기 모두 46클록입니다.

기록에 나온 접근을 두 방식의 비트로 계산해 보면 이렇습니다.

```js title="wire.mjs"
// wire.mjs: the bits that carry one register access, on JTAG and on SWD
const parity = v => { let p = 0; for (; v; v >>>= 1) p ^= v & 1; return p; };

// JTAG: one 35-bit DR scan. IR has already selected DPACC or APACC.
const scan = ({ read, addr, data = 0 }) =>
    BigInt(data) << 3n | BigInt(addr >> 2 & 3) << 1n | BigInt(read);

// SWD: an 8-bit request, sent from bit 0 upwards
const request = ({ ap, read, addr }) => {
    const four = ap | read << 1 | (addr >> 2 & 3) << 2;
    return 1 | four << 1 | parity(four) << 5 | 1 << 7;          // start, 4 bits, parity, stop 0, park 1
};
const lsbFirst = v => v.toString(2).padStart(8, '0').split('').reverse().join('');

for (const [name, a] of [
    ['DP write SELECT', { ap: 0, read: 0, addr: 0x8, data: 0x00000000 }],
    ['AP write TAR   ', { ap: 1, read: 0, addr: 0x4, data: 0xe0002008 }],
    ['AP write DRW   ', { ap: 1, read: 0, addr: 0xc, data: 0x48000129 }],
    ['DP read  RDBUFF', { ap: 0, read: 1, addr: 0xc }],
]) {
    const r = request(a);
    console.log(name, a.ap ? 'APACC' : 'DPACC', '0x' + scan(a).toString(16).padStart(9, '0'),
        ' SWD 0x' + r.toString(16), lsbFirst(r), a.read ? '' : `data parity ${parity(a.data)}`);
}
```

```text
DP write SELECT DPACC 0x000000004  SWD 0xb1 10001101 data parity 0
AP write TAR    APACC 0x700010042  SWD 0x8b 11010001 data parity 1
AP write DRW    APACC 0x24000094e  SWD 0xbb 11011101 data parity 0
DP read  RDBUFF DPACC 0x000000007  SWD 0xbd 10111101
```

`0x`로 시작하는 첫 값이 JTAG DR에 들어가는 35비트이고, 그다음이 SWD 요청 바이트와 그 바이트가 선에 나가는 순서입니다. 로직 분석기에서 SWD를 볼 때는 비트 순서에 주의합니다. ACK의 OK는 값으로 `0b001`이지만 선에는 1, 0, 0 순서로 나타납니다(B4.1.5).

ACK 값은 JTAG와 SWD가 다릅니다. 한쪽의 OK를 다른 쪽 표로 읽으면 WAIT로 오해합니다.

| 응답 | SWD | JTAG-DP | 뜻 |
|------|------|------|------|
| OK | `0b001` | `0b010` | 받아들임. JTAG는 OK와 FAULT를 구분하지 않으므로 `CTRL/STAT`을 읽어 확인 |
| WAIT | `0b010` | `0b001` | 앞의 접근이 아직 끝나지 않음. 같은 요청을 다시 보냄 |
| FAULT | `0b100` | `0b010` | 앞에서 난 오류 표시가 남아 있음. 지우기 전에는 계속 FAULT |

### 전환과 선택

같은 핀에서 두 방식을 모두 지원하는 포트를 SWJ-DP라고 합니다. TMS가 SWDIO, TCK가 SWCLK를 겸합니다. JTAG에서 SWD로 바꾸는 순서는 ADIv5 B5.2.2에 있습니다.

1. SWDIO를 1로 두고 50클록 이상 보냅니다.
2. 16비트 선택 시퀀스 `0111 1001 1110 0111`을 왼쪽부터 보냅니다.
3. 다시 SWDIO를 1로 두고 50클록 이상 보냅니다.

선택 시퀀스는 LSB부터 보내는 표기로 `0xE79E`, MSB부터 보내는 표기로 `0x79E7`입니다. [CMSIS-DAP의 DAP_SWJ_Sequence](https://arm-software.github.io/CMSIS-DAP/latest/group__DAP__SWJ__Sequence.html)는 LSB부터 보내므로 앞의 표기를 씁니다. 두 표기를 섞으면 칩은 전환되지 않습니다.

새 보드의 커넥터를 정한다면 다음 기준으로 고릅니다.

| 상황 | 선택 | 이유 |
|------|------|------|
| Cortex-M 하나를 디버그 | SWD | 두 가닥이면 되고, TDO 핀은 SWO 출력으로 쓸 수 있음(STM32F4 등) |
| 여러 칩이나 TAP을 한 커넥터로 묶음 | JTAG | 체인으로 이을 수 있음. SWD로 한 선에 여럿을 달려면 칩이 SWD 버전 2의 multi-drop을 지원해야 함 |
| 양산에서 boundary scan으로 납땜 검사 | JTAG | boundary scan은 JTAG의 기능 |
| 결정하기 어려움 | JTAG 핀을 모두 뺌 | SWJ-DP면 같은 커넥터로 SWD도 됨 |

속도는 이 표에 넣지 않았습니다. 최대 클록은 칩 데이터시트와 배선이 정합니다.

## DP와 AP — 두 단계 주소

디버거가 칩의 4 GB 주소 공간을 다루는데, 선으로 보내는 주소는 `A[3:2]` 두 비트뿐입니다. 부족한 주소는 레지스터에 미리 써 둡니다. DP의 SELECT에 "어느 AP의 어느 뱅크"를, MEM-AP의 TAR에 "버스의 어느 주소"를 적습니다.

DP 레지스터는 ADIv5 Table B2-4에 있습니다. 표는 DP 버전 1 기준입니다.

| 주소 | 읽기 | 쓰기 |
|--------|------|------|
| `0x0` | DPIDR(DP 식별자) | ABORT (SW-DP) |
| `0x4` | CTRL/STAT (DPBANKSEL=0) | CTRL/STAT |
| `0x8` | RESEND (SW-DP) | SELECT |
| `0xC` | RDBUFF | — |

SELECT의 [31:24]가 AP 번호, [7:4]가 뱅크 번호입니다(B2.2.9). `A[3:2]`가 네 개 중 하나를 고르므로 뱅크 하나는 16바이트입니다. 예를 들어 AP 레지스터 `0xFC`를 읽으려면 SELECT에 `0x000000F0`을 쓰고 `A[3:2]`에 `0b11`을 보냅니다. ADIv6는 AP를 고르는 방식이 다르므로 이 규칙을 그대로 쓰지 않습니다.

MEM-AP에서 자주 보는 레지스터는 네 개입니다.

| 오프셋 | 이름 | 역할 |
|--------|------|------|
| `0x00` | CSW(Control/Status Word) | 접근 크기, 주소 자동 증가 |
| `0x04` | TAR | 접근할 주소 |
| `0x0C` | DRW | 데이터. 읽거나 쓰는 순간 버스 접근이 일어남 |
| `0xFC` | IDR | AP 식별자 |

그래서 임의의 한 워드를 읽는 순서는 SELECT, CSW, TAR, DRW입니다. 이미 맞는 값이 들어 있으면 OpenOCD는 다시 쓰지 않습니다. 앞의 두 번째 `Z1`에 SELECT가 없는 이유입니다. 연속한 주소는 CSW의 자동 증가를 켜면 TAR를 한 번만 쓰고 DRW를 반복합니다.

주의할 점은 AP 읽기의 결과가 늦게 온다는 것입니다. ADIv5는 이를 posted라고 부르며, 결과가 *다음 전송*에서 돌아옵니다(B4.2). 기록에서 `AP read DRW` 뒤에 늘 `DP read RDBUFF`가 따라오는 이유입니다. 기록은 가짜 칩 안에서 적은 것이라 `AP read DRW` 줄에 값이 이미 보이지만, 디버거가 그 값을 받는 것은 다음 줄입니다. JTAG에서는 `CTRL/STAT`을 읽을 때도 같아서 그 뒤에도 `RDBUFF`가 붙습니다. 디버거를 직접 만들 때 이것을 빼먹으면 첫 값은 쓰레기이고 그 뒤로 값이 한 칸씩 밀립니다. 값 자체는 그럴듯해서 눈치채기 어렵습니다. 그래서 먼저 값을 아는 주소, 예를 들어 코어 식별자인 CPUID(`0xE000ED00`)를 두 번 읽어 확인합니다.

## 코어 옆의 회로 — 멈추고, 비교하고, 세기

MEM-AP를 지나면 나머지는 메모리 맵 레지스터입니다. Cortex-M4에서 주소는 다음과 같습니다(Arm이 배포하는 CMSIS 헤더 `core_cm4.h`, Cortex-M4 TRM(Technical Reference Manual)의 ROM table).

| 블록 | 주소 | 역할 |
|------|--------|------|
| SCB(System Control Block) | `0xE000ED00` | CPUID, 리셋 요청 등 |
| CoreDebug | `0xE000EDF0` | 정지, 한 명령 실행, 레지스터 접근 |
| FPB | `0xE0002000` | 명령 주소 비교기(브레이크포인트) |
| DWT(Data Watchpoint and Trace) | `0xE0001000` | 데이터 주소 비교기(워치포인트), 사이클 카운터 |
| ITM(Instrumentation Trace Macrocell) | `0xE0000000` | 소프트웨어가 쓰는 추적 출력 |
| TPIU(Trace Port Interface Unit) | `0xE0040000` | 추적 데이터를 핀으로 내보냄 |
| ETM(Embedded Trace Macrocell) | `0xE0041000` | 실행한 명령의 흐름 추적(구현 선택) |

칩마다 들어 있는 블록이 다릅니다. ROM table이 그 목록이며, TPIU가 없으면 해당 항목이 `0xFFF41002`, ETM이 없으면 `0xFFF42002`로 읽힙니다.

### DHCSR — 코어를 멈추는 레지스터

디버거가 코어를 멈추고 상태를 보는 레지스터가 DHCSR(Debug Halting Control and Status Register, `0xE000EDF0`)입니다. 같은 비트 자리가 읽을 때와 쓸 때 다른 뜻을 가집니다.

| 비트 | 이름 | 의미 |
|------|------|------|
| [31:16] (쓰기) | DBGKEY | `0xA05F`를 함께 써야 아래 제어 비트가 바뀜 |
| [25] (읽기) | S_RESET_ST | 마지막으로 읽은 뒤 리셋이 있었음 |
| [24] (읽기) | S_RETIRE_ST | 마지막으로 읽은 뒤 명령이 완료됨 |
| [19] (읽기) | S_LOCKUP | lockup 상태 |
| [18] (읽기) | S_SLEEP | sleep 상태 |
| [17] (읽기) | S_HALT | 코어가 멈춤 |
| [16] (읽기) | S_REGRDY | 레지스터 전송이 끝남 |
| [5] | C_SNAPSTALL | 끝나지 않는 버스 접근 끊기 |
| [3] | C_MASKINTS | 한 명령 실행 중 인터럽트 막기 |
| [2] | C_STEP | 한 명령 실행 |
| [1] | C_HALT | 정지 요청 |
| [0] | C_DEBUGEN | 디버그 켜기 |

C_HALT는 요청이고 S_HALT는 결과입니다. `0x00030003`은 요청하고 멈춘 상태, `0x00010003`은 요청했지만 아직 멈추지 않은 상태입니다. 비트 17 하나가 두 경우를 가릅니다.

브레이크포인트에서 멈춘 뒤에는 이렇게 진행됩니다.

1. 코어가 비교기에 적힌 주소의 명령을 실행하려 하면 디버그 상태로 들어가고 S_HALT가 1이 됩니다.
2. OpenOCD는 DHCSR을 주기적으로 읽다가 S_HALT를 보고 GDB에 정지를 알립니다.
3. GDB가 레지스터를 요청하면 OpenOCD가 DCRSR(`0xE000EDF4`)에 번호를 쓰고, S_REGRDY를 확인한 뒤, DCRDR(`0xE000EDF8`)에서 값을 읽습니다. 이 과정을 레지스터마다 되풀이합니다.
4. `continue`가 오면 C_HALT를 0으로 씁니다.

3번 때문에 멈출 때마다 접근 수십 번이 오갑니다. 한 명령씩 실행할 때 화면이 느린 이유가 여기에 있습니다.

### FPB — 브레이크포인트의 개수

Cortex-M4 TRM 8.3은 FPB를 두 구성으로 정의합니다. 명령 비교기 6개에 literal 비교기 2개를 둔 구성과, 명령 비교기 2개만 둔 구성입니다. Cortex-M7은 4개 또는 8개입니다(DDI 0489D 9.3). 그래서 코어 이름만으로 개수를 정하지 않고 `FP_CTRL`을 읽습니다. OpenOCD가 연결할 때 찍는 `target has 6 breakpoints, 4 watchpoints`가 `FP_CTRL`과 `DWT_CTRL`에서 읽은 값입니다.

사용자가 거는 브레이크포인트 가운데 비교기를 쓰는 것은 `Z1`(하드웨어 브레이크포인트)입니다. `Z0`(소프트웨어 브레이크포인트)은 명령 자리에 BKPT 명령을 써넣습니다. 비교기를 쓰지 않지만 보통의 메모리 쓰기가 통하는 RAM에서만 간단합니다. GDB는 스텁이 알려 준 메모리 맵을 보고 고르며, flash로 표시된 영역의 `break`는 하드웨어 브레이크포인트가 됩니다([GDB 매뉴얼](https://sourceware.org/gdb/current/onlinedocs/gdb.html/Set-Breaks.html)의 `breakpoint auto-hw`). `break`를 여러 개 걸다가 갑자기 실패하면 이 개수를 먼저 셉니다. OpenOCD도 비교기를 하나 빌립니다. 0.12.0의 기본 설정(`cortex_m maskisr auto`)은 한 명령씩 실행할 때 밀린 인터럽트를 먼저 처리하려고 지금 PC에 임시 하드웨어 브레이크포인트를 걸었다가 지웁니다. 남은 비교기가 없으면 이 과정 없이 한 명령을 실행하므로, 다음 줄이 아니라 인터럽트 핸들러에서 멈출 수 있습니다.

### DWT — 워치포인트와 사이클 카운터

워치포인트는 DWT의 비교기를 씁니다. Cortex-M4는 1개 또는 4개이고 `DWT_CTRL` [31:28]에 개수가 있습니다. 1장의 `Z2,20000000,4`가 실제 칩에서는 `DWT_COMP0`, `DWT_MASK0`, `DWT_FUNCTION0`(`0xE0001020`부터) 설정이 됩니다.

같은 블록의 `DWT_CYCCNT`(`0xE0001004`)는 코어 클록을 세는 32비트 카운터입니다. 펌웨어가 구간 시간을 재는 데 쓸 수 있습니다. DWT를 쓰려면 먼저 DEMCR의 TRCENA를 켜야 합니다.

```c
CoreDebug->DEMCR |= CoreDebug_DEMCR_TRCENA_Msk;
DWT->CTRL |= DWT_CTRL_CYCCNTENA_Msk;
uint32_t start = DWT->CYCCNT;
do_work();
uint32_t cycles = DWT->CYCCNT - start;   // correct across one wraparound
```

168 MHz 코어라면 168사이클이 1 µs입니다. 32비트 카운터는 약 25.6초마다 한 바퀴 돌므로 그보다 긴 구간은 잴 수 없습니다.

### QEMU에는 이 회로가 없다

1장의 QEMU `netduinoplus2`(Cortex-M4)를 `-s -S`로 띄워 GDB로 같은 주소를 읽으면 다음과 같습니다(QEMU 11.1.3, GDB 16.3).

```text
0xe000ed00:	0x410fc240
0xe000edf0:	0x00000000
0xe0001000:	0x00000000
0xe0002000:	0x00000000
0xe0000e80:	0x00000000
0xe00ff000:	0x00000000
```

CPUID는 Cortex-M4 r0p0로 정상입니다. 하지만 코어가 멈춰 있는데도 DHCSR이 0이고 DWT, FPB, ITM, ROM table도 모두 0입니다. QEMU는 에뮬레이터 바깥에서 실행을 멈추기 때문입니다. 1장에서 `Z1`이 통한 것은 QEMU 내부 기능 덕분이지 FPB가 동작해서가 아닙니다. 따라서 "QEMU에서 브레이크포인트를 스무 개 걸었다"는 결과를 실제 칩에 적용할 수 없습니다.

## 추적 출력 — SWO, ITM, ETM

지금까지는 코어를 멈추고 보는 길이었습니다. 추적은 코어를 세우지 않고 칩이 스스로 데이터를 내보내는 길입니다. 여기서는 위치만 정리하고 사용법은 [6장](/blog/tools/debugging/embedded/chapter06-trace)에서 다룹니다.

ITM에는 stimulus port라는 레지스터가 있습니다. 펌웨어가 여기에 쓴 값이 패킷이 되어 TPIU를 거쳐 SWO(Serial Wire Output) 한 가닥으로 나갑니다. 포트를 읽어 비트 0이 1이면 쓸 자리가 있다는 뜻입니다.

```c
#define ITM_PORT_U32(n)  (*((volatile uint32_t *)(0xE0000000 + 4*(n))))
#define ITM_PORT_U8(n)   (*((volatile uint8_t  *)(0xE0000000 + 4*(n))))
#define ITM_TER          (*((volatile uint32_t *)(0xE0000E00)))   // Trace Enable
#define ITM_TCR          (*((volatile uint32_t *)(0xE0000E80)))   // Trace Control

void itm_putchar(char c) {
    if (!(ITM_TCR & 1)) return;          // ITM is off
    if (!(ITM_TER & 1)) return;          // port 0 is off
    while ((ITM_PORT_U32(0) & 1) == 0);  // wait for FIFO space, without a limit
    ITM_PORT_U8(0) = c;
}
```

이 루프에는 기한이 없으므로 인터럽트나 제품 코드에는 6장의 기한을 둔 함수를 씁니다. Cortex-M0와 M0+에는 ITM이 없습니다. CMSIS의 `core_cm0.h`에도 `ITM_Type`이 정의돼 있지 않습니다.

SWO의 비트율은 TPIU에 들어오는 클록 TRACECLKIN을 `ACPR` 레지스터의 값 + 1로 나눈 것입니다. 받는 쪽도 이 클록을 알아야 하므로 OpenOCD에 `-traceclk`로 알려 줍니다. 실제 클록과 다르면 글자가 깨집니다. 다음은 OpenOCD 0.12.0 [매뉴얼](https://github.com/openocd-org/openocd/blob/v0.12.0/doc/openocd.texi)의 STM32L152 예입니다.

```bash
openocd -f interface/stlink.cfg \
-c "transport select hla_swd" \
-f target/stm32l1.cfg \
-c "stm32l1.tpiu configure -protocol uart" \
-c "stm32l1.tpiu configure -traceclk 24000000 -pin-freq 12000000" \
-c "stm32l1.tpiu enable"
```

이 버전의 `interface/stlink.cfg`는 ST-Link를 HLA(High-Level Adapter) 방식으로 열기 때문에 전송 방식 이름이 `hla_swd`입니다. 옛 명령 `tpiu config`는 경고를 남기고 새 명령으로 변환됩니다.

ETM은 실행한 명령의 흐름 자체를 내보냅니다. 데이터가 많아 여러 가닥의 병렬 출력과 전용 캡처 장비가 필요합니다. 칩에 ETM이 있는지, 핀이 나와 있는지를 먼저 확인합니다.

## 층마다 끊어 보기

이제 처음 그림의 오른쪽 칸을 확인합니다. `fakechip.py`의 층을 하나씩 고장 내고 같은 명령을 실행했습니다. 아래는 `layers.sh`가 남긴 `Error` 줄과 연결 과정의 `Info` 줄 전부입니다(90자에서 자름).

```text
== none
exit code 0
Info : JTAG tap: chip.cpu tap/device found: 0x4ba00477 (mfg: 0x23b (ARM Ltd), part: 0xba00
Info : [chip.cpu] Cortex-M4 r0p1 processor detected
Info : [chip.cpu] target has 6 breakpoints, 4 watchpoints
== tdo
exit code 1
Error: JTAG scan chain interrogation failed: all zeroes
Error: Check JTAG interface, timings, target power, etc.
Error: Trying to use configured scan chain anyway...
Error: chip.cpu: IR capture error; saw 0x00 not 0x01
Error: Invalid ACK (0) in DAP response
== irlen
exit code 1
Info : JTAG tap: chip.cpu tap/device found: 0x4ba00477 (mfg: 0x23b (ARM Ltd), part: 0xba00
Error: Invalid ACK (4) in DAP response
== power
exit code 1
Info : JTAG tap: chip.cpu tap/device found: 0x4ba00477 (mfg: 0x23b (ARM Ltd), part: 0xba00
== ap
exit code 1
Info : JTAG tap: chip.cpu tap/device found: 0x4ba00477 (mfg: 0x23b (ARM Ltd), part: 0xba00
Error: [chip.cpu] Could not find MEM-AP to control the core
Error: Target not examined yet
== bus
exit code 1
Info : JTAG tap: chip.cpu tap/device found: 0x4ba00477 (mfg: 0x23b (ARM Ltd), part: 0xba00
Info : [chip.cpu] Cortex-M4 r0p1 processor detected
Info : [chip.cpu] target has 6 breakpoints, 4 watchpoints
Error: JTAG-DP STICKY ERROR
Error: Failed to read memory at 0x50000000
== halt
exit code 1
Info : JTAG tap: chip.cpu tap/device found: 0x4ba00477 (mfg: 0x23b (ARM Ltd), part: 0xba00
Info : [chip.cpu] Cortex-M4 r0p1 processor detected
Info : [chip.cpu] target has 6 breakpoints, 4 watchpoints
Error: timed out while waiting for target halted
== seven
exit code 1
Info : JTAG tap: chip.cpu tap/device found: 0x4ba00477 (mfg: 0x23b (ARM Ltd), part: 0xba00
Info : [chip.cpu] Cortex-M4 r0p1 processor detected
Info : [chip.cpu] target has 6 breakpoints, 4 watchpoints
Error: [chip.cpu] Can not find free FPB Comparator!
Error: can't add breakpoint: resource not available
```

읽는 법은 하나입니다. 마지막으로 성공한 줄을 찾고 그 바로 다음 층을 봅니다.

| 마지막 성공 | 다음에 나온 것 | 끊긴 층 | 먼저 볼 것 |
|------|------|------|------|
| 없음 | `all zeroes` (또는 `all ones`) | 선 | 전원, 기준 전압(Vref), GND, TDO 배선, 핀을 다른 기능으로 바꾼 펌웨어 |
| `JTAG tap` | `Invalid ACK` | 선과 DP 사이 | `-irlen`, 체인의 TAP 수, 클록 속도 |
| `JTAG tap` | 아무 오류 없이 종료 | DP 전원 | `-d3`로 다시 실행해 `CDBGPWRUPACK` 뒤의 `timeout` 확인 |
| `JTAG tap` | `Could not find MEM-AP` | AP | 디버그를 막는 보호 설정이나 인증, 칩에 맞는 AP 번호 |
| `processor detected` | `STICKY ERROR`와 `Failed to read` | 버스 | 그 주소의 주변장치 클록·전원, 주소 자체. flash 주소면 읽기 보호 |
| `processor detected` | `timed out while waiting for target halted` | 코어 | 리셋에 묶인 코어, 끝나지 않는 버스 접근 |
| `processor detected` | `Can not find free FPB Comparator!` | FPB | 걸어 둔 브레이크포인트 수. 연결 문제가 아님 |

실험에서 알게 된 함정이 둘 있습니다. 첫째, DP 전원 응답이 없으면 OpenOCD 0.12.0은 이유를 한 줄도 찍지 않고 종료 코드 1로 끝납니다. IDCODE까지 나왔으니 연결은 됐다고 생각하기 쉬운 경우입니다. `-d3`를 붙이면 다음 줄이 보입니다.

```text
Debug: 71 6 arm_adi_v5.c:711 dap_dp_init(): DAP: wait CDBGPWRUPACK
Debug: 72 6 arm_adi_v5.h:639 dap_dp_poll_register(): DAP: poll 4, mask 0x20000000, value 0x20000000
Debug: 73 140 arm_adi_v5.h:652 dap_dp_poll_register(): DAP: poll 4 timeout
```

둘째, `Invalid ACK`는 IR 길이가 틀렸을 때도, 선이 끊겼을 때도 나왔습니다. 둘을 가르는 것은 그 앞에 `JTAG tap` 줄이 있는지와 괄호 안의 값입니다. 다만 신호 품질이 나쁜 실제 보드라면 IDCODE는 읽히고 뒤의 ACK만 깨질 수 있습니다. 그래서 `-irlen`이 맞다면 `adapter speed`를 낮춰 다시 해 봅니다. 낮췄을 때 붙으면 배선 쪽입니다.

이 메시지들은 JTAG로 붙을 때의 것입니다. SWD에서는 IDCODE 대신 DPIDR을 읽습니다. 0.12.0에서는 `SWD DPIDR 0x...` 줄이 나오면 선과 DP까지 닿은 것이고, `Error connecting DP: cannot read IDR`로 끝나면 DP의 첫 응답을 받지 못한 것입니다. 끊긴 선, 꺼진 전원, SWD 핀을 다른 용도로 바꾼 펌웨어가 모두 같은 줄로 끝납니다. SWD로 붙는 STM32에서 전원, 속도, 리셋(`connect_assert_srst`)을 하나씩 확인하는 절차는 [Modern Recipes 10-02](/blog/embedded/modern-recipes/part10-02-jtag-swd)에 있습니다. AP가 여러 개이고 인증과 전원 영역이 나뉜 SoC라면 확인할 문이 더 많지만, 층을 나누어 보는 순서는 같습니다.

## 프로브 종류

프로브는 PC의 USB와 칩의 선 사이를 잇습니다. 위의 층 가운데 "선"을 만드는 장치이고, 그 위의 절차는 대개 PC의 프로그램이 맡습니다.

| 프로브 | 인터페이스 | 특징 |
|--------|------------|------|
| ST-LINK | SWD/JTAG | OpenOCD 0.12.0에서 `interface/stlink.cfg`는 HLA, `stlink-dap.cfg`는 DAP 직접 접근. 이후 개발판에서는 `stlink.cfg`가 DAP 방식이고 HLA가 `stlink-hla.cfg` |
| CMSIS-DAP / DAPLink | SWD/JTAG | Arm이 프로토콜을 공개([CMSIS-DAP](https://arm-software.github.io/CMSIS-DAP/latest/)) |
| J-Link | SWD/JTAG | SEGGER 제품. [4장](/blog/tools/debugging/embedded/chapter04-jlink)에서 다룸 |
| J-Trace | SWD/JTAG + trace | Cortex-M ETM 추적을 받음([J-Trace](https://www.segger.com/products/debug-probes/j-trace/)) |
| Black Magic Probe | SWD/JTAG | 펌웨어 안에 GDB 서버가 있어 OpenOCD가 필요 없음([black-magic.org](https://black-magic.org/)) |
| FT2232 계열 + 회로 | SWD/JTAG | OpenOCD의 `ftdi` 드라이버로 구동 |

HLA는 프로브가 DP와 AP 접근을 대신 해 주는 방식입니다. 편하지만 이 장에서 본 접근을 직접 할 수 없습니다. DAP을 직접 다뤄야 한다면 0.12.0에서는 `stlink-dap.cfg`를 고릅니다.

## 실험 코드

파일 네 개를 한 디렉터리에 두고 실행합니다. OpenOCD 0.12.0(Homebrew `open-ocd` 0.12.0_1)과 Python 3을 썼습니다. `openocd`가 `PATH`에 없으면 환경 변수 `OPENOCD`에 경로를 적습니다. 보드와 프로브는 필요하지 않습니다.

<details>
<summary>fakechip.py — 디버그 포트만 있는 가짜 Cortex-M4</summary>

```python title="fakechip.py"
#!/usr/bin/env python3
"""fakechip.py: enough of a Cortex-M4 debug port for OpenOCD to attach to, over TCP.
usage: fakechip.py [PORT] [LOG]     every DP and AP access goes to LOG
BREAK=tdo|power|ap|halt breaks one layer (environment variable)"""
import os, socket, sys

NEXT = {  # TAP state: (next if TMS=0, next if TMS=1)
    "Reset": ("Idle", "Reset"), "Idle": ("Idle", "SelectDR"),
    "SelectDR": ("CaptureDR", "SelectIR"), "SelectIR": ("CaptureIR", "Reset"),
    **{f"{a}{r}": tuple(s if s in ("Idle", "SelectDR") else s + r for s in n)
       for r in ("DR", "IR") for a, n in {
        "Capture": ("Shift", "Exit1"), "Shift": ("Shift", "Exit1"), "Exit1": ("Pause", "Update"),
        "Pause": ("Pause", "Exit2"), "Exit2": ("Shift", "Update"), "Update": ("Idle", "SelectDR")}.items()}}
OK_FAULT, WAIT = 0b010, 0b001
DP = {0: "ABORT", 4: "CTRL/STAT", 8: "SELECT", 12: "RDBUFF"}
AP = {0x00: "CSW", 0x04: "TAR", 0x0C: "DRW", 0x10: "BD0", 0x14: "BD1", 0x18: "BD2", 0x1C: "BD3",
      0xF8: "BASE", 0xFC: "IDR"}
FPB, DHCSR, DCRSR, DCRDR, AIRCR = 0xE0002000, 0xE000EDF0, 0xE000EDF4, 0xE000EDF8, 0xE000ED0C

BREAK = os.environ.get("BREAK", "")

class Core:
    """Memory as the debugger sees it. No instruction is ever executed."""
    comparators = 6
    def __init__(self):
        self.mem = {0xE000ED00: 0x410FC241,                                # CPUID: Cortex-M4 r0p1
                    FPB: self.comparators << 4 | 2 << 8, 0xE0001000: 0x40000000,
                    0xE00FFFE0: 0x11, 0xE00FFFE4: 0x04, 0xE00FFFE8: 0x0A, 0xE00FFFFC: 0xB1}
        self.regs = [0x100 + i for i in range(256)]
        self.regs[13], self.regs[15], self.regs[16] = 0x20020000, 0x08000100, 0x01000000
        self.control, self.sticky = 0, 0
    def read(self, a):
        if a == DHCSR:
            halted = self.control >> 1 & 1 and BREAK != "halt"
            value = self.control | 1 << 16 | halted << 17 | self.sticky
            self.sticky = 0
            return value
        return self.mem.get(a, 0)
    def write(self, a, v):
        if a == DHCSR:
            if v >> 16 == 0xA05F: self.control = v & 0xF                   # ignored without the key
        elif a == DCRSR:
            if v >> 16 & 1: self.regs[v & 0x7F] = self.mem.get(DCRDR, 0)
            else: self.mem[DCRDR] = self.regs[v & 0x7F]
        elif a == FPB:
            self.mem[a] = self.mem[a] & ~3 | v & 1
        elif a == AIRCR:
            if v & 4: self.reset()                                         # SYSRESETREQ
        elif a not in (0xE000ED00, 0xE0001000):
            self.mem[a] = v
    def reset(self):
        self.sticky = 1 << 25                                              # S_RESET_ST
        if self.mem.get(0xE000EDFC, 0) & 1: self.control |= 2              # vector catch: halt

class DebugPort:
    def __init__(self, core, log):
        self.core, self.log = core, log
        self.ctrl = self.select = self.csw = self.tar = self.result = 0
        self.csw = 0x23000052
    def ap(self, reg, write, v):
        size = 1 << (self.csw & 7)
        if reg in (0x0C, 0x10, 0x14, 0x18, 0x1C):
            a = self.tar if reg == 0x0C else self.tar & ~15 | reg - 0x10
            word, lane = a & ~3, (a & 3) * 8
            if a >> 28 == 5:                                               # nothing answers at 0x5.......
                self.ctrl |= 0x20                                          # STICKYERR
                return 0
            if write:
                mask = (1 << 8 * size) - 1 << lane
                self.core.write(word, v if size == 4 else self.core.read(word) & ~mask | v & mask)
            else:
                v = self.core.read(word)
            if reg == 0x0C and self.csw >> 4 & 3: self.tar = self.tar + size & 0xFFFFFFFF
            return v
        if write:
            if reg == 0x00: self.csw = 0x23000040 | v & 7 | (v >> 4 & 3 and 1) << 4   # no packed mode
            if reg == 0x04: self.tar = v
            return 0
        return {0x00: self.csw, 0x04: self.tar, 0xF8: 0xE00FF003, 0xFC: 0x24770011}.get(reg, 0)
    def access(self, is_ap, a, read, v):
        """One request. The answer to a read is delivered by the NEXT request."""
        result = 0
        if is_ap:
            reg = self.select & 0xF0 | a
            if self.select >> 24 == 0 and BREAK != "ap":                   # only AP 0 exists
                result = self.ap(reg, not read, v)
            name = AP.get(reg, f"{reg:#x}")
        else:
            name = DP[a]
            if a == 4 and not read: self.ctrl = v & 0x50000000 | self.ctrl & ~v & 0x20   # write 1 to clear
            if a == 4 and read: result = self.ctrl | (BREAK != "power") * (self.ctrl & 0x50000000) << 1
            if a == 8 and not read: self.select = v
            if a == 12 and read: result = self.result
        self.log.write(f"{'AP' if is_ap else 'DP'} {'read ' if read else 'write'} {name:9} "
                       f"{result if read else v:08x}\n")
        self.result = result

class Tap:
    """One TAP. IR 0b1010 and 0b1011 are DPACC and APACC, 0b1110 is IDCODE, the rest is BYPASS."""
    def __init__(self, port, idcode=0x4BA00477):
        self.port, self.idcode, self.state, self.ir, self.shift = port, idcode, "Reset", 0b1110, 0
    def tdo(self):
        return self.shift & 1 if BREAK != "tdo" else 0
    def clock(self, tms, tdi):
        length = 4 if self.state.endswith("IR") else {0b1110: 32, 0b1010: 35, 0b1011: 35}.get(self.ir, 1)
        if self.state == "CaptureIR": self.shift = 0b0001
        if self.state == "CaptureDR":
            self.shift = {32: self.idcode, 35: self.port.result << 3 | OK_FAULT}.get(length, 0)
        if self.state in ("ShiftIR", "ShiftDR"): self.shift = self.shift >> 1 | tdi << length - 1
        self.state = NEXT[self.state][tms]
        if self.state == "Reset": self.ir = 0b1110
        if self.state == "UpdateIR": self.ir = self.shift
        if self.state == "UpdateDR" and length == 35:
            self.port.access(self.ir == 0b1011, (self.shift >> 1 & 3) << 2, self.shift & 1, self.shift >> 3)

def serve(tap, port):
    """OpenOCD's remote_bitbang: '0'..'7' set TCK, TMS, TDI; 'R' asks for TDO."""
    server = socket.create_server(("127.0.0.1", port))
    print("ready", flush=True)
    link, _ = server.accept()
    tck = clocks = 0
    while data := link.recv(65536):
        answer = b""
        for c in data:
            if 48 <= c <= 55:
                pins = c - 48
                if pins >> 2 and not tck:
                    tap.clock(pins >> 1 & 1, pins & 1); clocks += 1
                tck = pins >> 2
            elif c == ord("R"): answer += b"01"[tap.tdo():][:1]
            elif c == ord("Q"): break
            elif c == ord("B"): tap.port.log.write(f"-- {clocks} clocks\n")
        if answer: link.sendall(answer)
    return clocks

if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 9824
    with open(sys.argv[2] if len(sys.argv) > 2 else "chip.log", "w", buffering=1) as log:
        print(serve(Tap(DebugPort(Core(), log)), port), "clocks")
```

</details>

<details>
<summary>fake.cfg, z1.py, layers.sh — OpenOCD 설정과 실행 스크립트</summary>

```tcl title="fake.cfg"
# fake.cfg: OpenOCD 0.12.0 talking to fakechip.py
adapter driver remote_bitbang
remote_bitbang host 127.0.0.1
remote_bitbang port 9824
transport select jtag
jtag newtap chip cpu -irlen 4 -expected-id 0x4ba00477
dap create chip.dap -chain-position chip.cpu
target create chip.cpu cortex_m -dap chip.dap
gdb_port disabled
telnet_port disabled
tcl_port disabled
```

```python title="z1.py"
#!/usr/bin/env python3
"""z1.py PACKET...: send raw GDB packets to OpenOCD and show what each did to the chip."""
import os, socket, subprocess, sys, time

def reply(link):
    data = b""
    while b"#" not in data or len(data.split(b"#", 1)[1]) < 2: data += link.recv(4096)
    link.sendall(b"+")
    return data.strip(b"+$").split(b"#")[0].decode()

chip = subprocess.Popen([sys.executable, "fakechip.py", "9824", "chip.log"], stdout=subprocess.PIPE)
chip.stdout.readline()                                                     # "ready"
ocd = subprocess.Popen([os.environ.get("OPENOCD", "openocd"), "-f", "fake.cfg", "-c", "gdb_port 3339",
                        "-c", "init; halt; poll off"], stderr=open("openocd.log", "w"))
try:
    while True:
        try: link = socket.create_connection(("127.0.0.1", 3339)); break
        except OSError:
            if ocd.poll() is not None: sys.exit(open("openocd.log").read())
            time.sleep(0.1)
    link.sendall(b"+"); time.sleep(0.5)
    for packet in sys.argv[1:]:
        before = len(open("chip.log").read())
        link.sendall(b"$%s#%02x" % (packet.encode(), sum(packet.encode()) & 255))
        print(f"{packet} -> {reply(link)}")
        for line in open("chip.log").read()[before:].splitlines():
            if not line.startswith("--"): print("   ", line)
finally:
    ocd.terminate(); chip.terminate(); ocd.wait(); chip.wait()
```

```bash title="layers.sh"
#!/bin/bash
# layers.sh: break one layer at a time and keep the Error lines and the Info lines about the attach
try() {     # try NAME CFG COMMANDS
    echo "== $1"
    BREAK=$1 python3 fakechip.py 9824 chip.log > ready.txt & chip=$!
    until grep -qs ready ready.txt; do sleep 0.1; done
    "${OPENOCD:-openocd}" -f "$2" -c "$3; shutdown" > openocd.log 2>&1
    echo "exit code $?"
    grep -E '^(Error|Info : (JTAG tap|\[chip))' openocd.log | cut -c1-90
    kill $chip 2>/dev/null; wait $chip 2>/dev/null; rm -f ready.txt
}
bp='init; halt; bp 0x08000128 2 hw'
sed 's/-irlen 4/-irlen 5/' fake.cfg > irlen5.cfg
try none fake.cfg "$bp"
try tdo fake.cfg "$bp"
try irlen irlen5.cfg "$bp"
try power fake.cfg "$bp"
try ap fake.cfg "$bp"
try bus fake.cfg 'init; halt; mdw 0x50000000'
try halt fake.cfg "$bp"
try seven fake.cfg 'init; halt; for {set i 0} {$i < 7} {incr i} { bp [expr {0x08000100 + 8*$i}] 2 hw }'
```

</details>

`BREAK=power python3 fakechip.py 9824`를 한 터미널에서, `openocd -d3 -f fake.cfg -c init`을 다른 터미널에서 실행하면 한 층만 골라 볼 수도 있습니다.

## 정리

- 하드웨어 브레이크포인트 하나는 `FP_COMP0`에 주소를, `FP_CTRL`에 켜기 비트를 쓰는 일입니다. GDB, OpenOCD, 선, DP, AP는 그 쓰기를 전달하는 층입니다.
- JTAG와 SWD는 전달 방법만 다릅니다. 칩 하나면 SWD, 체인이나 boundary scan이 필요하면 JTAG를 고릅니다.
- AP 읽기의 결과는 다음 전송에서 옵니다. 직접 구현한다면 값을 아는 CPUID로 먼저 확인합니다.
- 브레이크포인트와 워치포인트의 개수는 코어 이름이 아니라 그 칩의 `FP_CTRL`과 `DWT_CTRL`이 말해 줍니다.
- 연결이 안 되면 마지막으로 성공한 줄을 찾습니다. IDCODE 뒤에 아무 오류 없이 끝나면 DP 전원이고, `-d3`로 확인합니다.

## 다음 장 예고

이 장에서는 OpenOCD를 결과만 내는 도구로 썼습니다. [3장](/blog/tools/debugging/embedded/chapter03-openocd)은 그 안을 봅니다. 설정 파일이 어떻게 DAP과 타깃을 만드는지, flash 굽기를 어떻게 스크립트로 묶는지를 다룹니다.

## 관련 항목

- [Ch 1: RSP 프로토콜](/blog/tools/debugging/embedded/chapter01-rsp-protocol) — `Z1` 패킷의 형식과 실제 로그
- [Modern Recipes 10-02: JTAG·SWD 안 붙을 때](/blog/embedded/modern-recipes/part10-02-jtag-swd) — STM32를 SWD로 붙일 때의 점검 순서
- [Performance Engineering: ARM DS·Lauterbach](/blog/embedded/performance-engineering/part5-06-arm-ds-lauterbach) — ETM 기록으로 늦은 순간 직전에 실행한 코드를 찾는 법
- [Arm Debug Interface Architecture Specification ADIv5.0 to ADIv5.2 (IHI 0031G)](https://documentation-service.arm.com/static/622222b2e6f58973271ebc21) — JTAG-DP, SW-DP, MEM-AP
- [Cortex-M4 Technical Reference Manual (DDI 0439B)](https://developer.arm.com/documentation/ddi0439/b/) — FPB·DWT 구성, ROM table
- [ARMv7-M Architecture Reference Manual](https://developer.arm.com/documentation/ddi0403/latest/) — 디버그 레지스터 정의
- [CMSIS 5.9.0 core_cm4.h](https://github.com/ARM-software/CMSIS_5/blob/5.9.0/CMSIS/Core/Include/core_cm4.h) — 레지스터 주소와 비트
- [OpenOCD 0.12.0 cortex_m.c](https://github.com/openocd-org/openocd/blob/v0.12.0/src/target/cortex_m.c) — `cortex_m_set_breakpoint()`
