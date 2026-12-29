---
title: "OpenOCD 심화 분석 — Configuration·Adapter·Target 통합"
slug: "tools/debugging/embedded/chapter03-openocd"
date: 2026-05-26T09:03:00
description: "OpenOCD의 program 명령이 펌웨어를 굽는 과정을 설정 파일부터 flash driver까지 따라가고, 굽지 않고도 성공으로 끝나는 경우와 막는 방법을 실험으로 확인합니다."
tags: [openocd, embedded, tcl, flash]
series: "Embedded Debugging"
seriesOrder: 3
draft: false
topics: ["tools", "tools/debugging"]
---

보드에 펌웨어를 굽는 흔한 명령입니다. `program`은 연결된 칩의 flash를 지우므로, 지워도 되는 보드에서만 실행합니다.

```bash
openocd -f interface/stlink.cfg -f target/stm32f4x.cfg -c "program fw.bin reset exit"
```

`** Programming Finished **`가 나오고 종료 코드는 0입니다. 그런데 보드는 옛 펌웨어 그대로 돕니다. 이 명령은 실제로 아무것도 굽지 않았습니다. 왜 그런지, 어떻게 막는지를 알려면 OpenOCD(Open On-Chip Debugger)가 이 한 줄로 무엇을 하는지 알아야 합니다.

이 장은 `program` 한 번을 처음부터 끝까지 따라갑니다. 설정 파일이 무엇을 만들고, 굽기가 어떤 순서로 진행되고, 어디까지 확인해야 "구웠다"고 말할 수 있는지를 봅니다.

:::tldr
OpenOCD는 Tcl 스크립트로 묶인 프로그램이고 `program`도 그 스크립트 중 하나입니다. `verify`를 빼면 flash를 다시 읽지 않으므로, 쓴 값이 틀렸거나 아예 쓰지 않았어도 성공으로 끝납니다. `.bin`에는 주소를 적고, `verify`를 붙이고, 종료 코드를 확인합니다.
:::

## OpenOCD의 층

![OpenOCD 구조. 위의 GDB(3333), telnet(4444), Tcl RPC(6666)가 Tcl 인터프리터로 들어가고, flash driver, target, DAP, adapter driver를 차례로 지나 프로브와 칩에 닿음](/images/blog/tools/diagrams/openocd-architecture.svg)

명령은 위에서 들어와 아래로 내려갑니다. 어디로 들어오든 가운데의 Tcl 인터프리터를 지납니다. 그 아래는 역할이 나뉩니다.

- **flash driver**는 칩마다 다른 굽기 순서를 압니다. STM32F4라면 `stm32f2x`입니다. 이름은 F2지만 F2, F4, F7에 함께 씁니다.
- **target**은 코어를 멈추고, 메모리를 읽고 씁니다.
- **DAP**은 그 읽기와 쓰기를 [2장](/blog/tools/debugging/embedded/chapter02-jtag-swd-coresight)에서 본 DP와 AP 접근으로 바꿉니다.
- **adapter driver**는 프로브에 맞춰 신호를 보냅니다.

프로브가 바뀌면 맨 아래만, 칩이 바뀌면 가운데 세 개만 바뀝니다. 설정 파일이 `interface/`와 `target/`으로 나뉜 이유입니다.

## 설정 파일이 만드는 것

설정 파일도 Tcl 스크립트입니다. `-f`는 파일을, `-c`는 명령 한 줄을 실행하며, 적은 순서대로 진행됩니다. 아래는 배포판에 들어 있는 `target/stm32f4x.cfg`에서 굽기와 관련된 줄입니다.

```tcl
swj_newdap $_CHIPNAME cpu -irlen 4 -ircapture 0x1 -irmask 0xf -expected-id $_CPUTAPID
dap create $_CHIPNAME.dap -chain-position $_CHIPNAME.cpu
target create $_TARGETNAME cortex_m -endian $_ENDIAN -dap $_CHIPNAME.dap
$_TARGETNAME configure -work-area-phys 0x20000000 -work-area-size $_WORKAREASIZE -work-area-backup 0
flash bank $_FLASHNAME stm32f2x 0 0 0 0 $_TARGETNAME
flash bank $_CHIPNAME.otp stm32f2x 0x1fff7800 0 0 0 $_TARGETNAME
```

위에서부터 연결 지점, DAP, 코어, 작업용 RAM, flash를 등록합니다. 마지막 줄의 OTP(One-Time Programmable)는 한 번만 쓸 수 있는 영역입니다. `flash bank`의 숫자가 0인 것은 크기를 비워 두고 칩에서 읽겠다는 뜻입니다.

`-work-area-*`는 굽는 동안 빌려 쓰는 SRAM입니다. `-work-area-backup 0`이면 원래 내용을 되돌려 놓지 않습니다. 굽고 난 뒤 RAM에 남은 값을 보고 문제를 분석하면 안 되는 이유입니다.

등록만으로는 칩과 통신하지 않습니다. `init` 명령이 나올 때 연결이 시작되고 서버 포트가 열립니다. 따로 적지 않으면 설정과 `-c`를 모두 처리한 뒤 OpenOCD가 실행합니다. 그래서 `-c "mdw 0x08000000"`처럼 메모리 읽기를 바로 적으면 `invalid command name "mdw"`가 나옵니다. 오타가 아니라 아직 `init` 전이라 명령이 없는 것이므로 `-c "init; mdw 0x08000000"`으로 씁니다. `program`은 안에서 `init`을 부르므로 앞에 적지 않아도 됩니다.

### 보드마다 파일 하나

프로브와 칩의 조합은 보드가 정하므로, 보드마다 파일 하나로 묶어 저장소에 넣어 둡니다. 그러면 모두가 같은 설정으로 굽습니다. 다음은 이 장의 실험에 쓴 파일입니다.

```tcl title="board.cfg"
# board.cfg: the only board-specific file. Everything else ships with OpenOCD.
adapter driver remote_bitbang
remote_bitbang host 127.0.0.1
remote_bitbang port 9824
transport select jtag
set WORKAREASIZE 0
source [find target/stm32f4x.cfg]
# Replace the two stock handlers: this adapter has no clock to change.
stm32f4x.cpu configure -event reset-start {}
stm32f4x.cpu configure -event reset-init { echo "board: clock and memory setup goes here" }
```

실제 보드라면 앞의 네 줄이 `source [find interface/stlink.cfg]` 같은 한 줄이 됩니다. `find`는 검색 디렉터리에서 파일을 찾습니다. 어디를 찾는지는 `openocd -d3`의 `add_script_search_dir()` 줄에 나오고, `-s <디렉터리>`로 더할 수 있습니다.

순서에는 이유가 있습니다. `WORKAREASIZE`는 `stm32f4x.cfg`가 읽는 변수라 그 앞에 적습니다. 반대로 이벤트 핸들러는 `stm32f4x.cfg`가 이미 등록한 것을 바꾸는 것이라 뒤에 적습니다. 작업 영역을 0으로 둔 까닭은 [뒤에서](#굽기가-느릴-때--작업-영역) 설명합니다.

## `program` 한 번의 순서

`program`은 C로 짠 명령이 아니라 `src/flash/startup.tcl`에 있는 Tcl 프로시저입니다. 하는 일을 순서대로 적으면 이렇습니다.

1. `init`이 아직이면 실행합니다.
2. `reset init`으로 칩을 리셋하고 멈춘 뒤, 보드 초기화를 실행합니다.
3. `flash write_image erase`로 필요한 섹터를 지우고 씁니다.
4. `verify`가 있으면 `verify_image`로 flash를 읽어 파일과 비교합니다.
5. `reset`이 있으면 `reset run`으로 새 펌웨어를 시작합니다.
6. `exit`가 있으면 OpenOCD를 끝냅니다.

실제로 돌려 확인하려고 2장의 가짜 칩에 STM32F405의 flash 제어기를 더했습니다. `fakef4.py`는 잠금 해제 키, 섹터 지우기, "쓰기는 비트를 1에서 0으로만 바꾼다"는 규칙을 흉내 냅니다. OpenOCD와 `stm32f4x.cfg`는 0.12.0 그대로입니다.

```bash
openocd -f board.cfg -c "program fw.bin 0x08000000 verify reset exit"
```

```text
[stm32f4x.cpu] halted due to debug-request, current mode: Thread
xPSR: 0x01000000 pc: 0x08000100 msp: 0x20020000
board: clock and memory setup goes here
** Programming Started **
Info : device id = 0x10076413
Info : flash size = 1024 KiB
Warn : not enough working area available(requested 76)
Warn : no working area available, can't do block memory writes
Warn : couldn't use block writes, falling back to single memory accesses
** Programming Finished **
** Verify Started **
Warn : not enough working area available(requested 52)
** Verified OK **
** Resetting Target **
```

앞의 연결 메시지와 종료 메시지는 생략했습니다. 줄마다 위의 순서와 짝이 맞습니다. `halted`까지가 2단계의 리셋이고, `board: ...`는 `board.cfg`에 넣은 `reset-init` 핸들러가 찍은 줄입니다. `device id`와 `flash size`는 driver가 칩에서 읽은 값입니다. 0이던 `flash bank`의 크기가 여기서 정해집니다.

### 리셋 뒤 정지가 필요한 이유

굽는 동안 옛 펌웨어가 돌고 있으면 안 됩니다. 자기가 실행되는 flash가 지워지고, 워치독이 칩을 리셋할 수도 있습니다. 그래서 `program`은 `reset init`부터 합니다. 리셋 명령은 세 가지입니다.

| 명령 | 리셋 뒤 |
|------|------|
| `reset run` | 바로 실행 |
| `reset halt` | 첫 명령 전에 정지 |
| `reset init` | 정지한 뒤 `reset-init` 이벤트 실행 |

`reset-init`은 클록(clock)이나 외부 메모리처럼 굽기 전에 켜야 하는 것을 설정하는 자리입니다. `stm32f4x.cfg`의 기본 핸들러는 PLL로 코어를 64 MHz로 올리고 디버그 클록도 8 MHz로 올립니다. 디버그 클록만 올리고 PLL 설정을 빠뜨리면 느린 코어가 따라오지 못하므로, 이 핸들러를 바꿀 때는 두 가지를 함께 봅니다.

### 이벤트

OpenOCD는 정해진 시점마다 이벤트를 부르고, 설정 파일은 거기에 코드를 겁니다. 자주 쓰는 것은 다음과 같습니다.

| 이벤트 | 시점 |
|--------|------|
| `examine-end` | 연결해서 코어를 확인한 직후 |
| `reset-start` / `reset-end` | 리셋 처리의 처음 / 끝 |
| `reset-assert-pre` / `reset-assert-post` | 리셋을 걸기 직전 / 직후 |
| `reset-deassert-pre` / `reset-deassert-post` | 리셋을 풀기 직전 / 직후 |
| `reset-init` | `reset init`에서 정지를 확인한 뒤 |
| `gdb-attach` | GDB가 붙을 때 |
| `gdb-flash-erase-start` / `gdb-flash-write-end` | GDB의 `load`가 지우기 시작할 때 / 쓰기를 마쳤을 때 |

지금 걸려 있는 코드는 `cget`으로 봅니다. 아무것도 설정하지 않은 `stm32f4x.cpu`에서 `gdb-attach`는 `halt 1000`, `gdb-flash-erase-start`는 `reset init`, `gdb-flash-write-end`는 `reset halt`입니다. GDB를 붙이기만 했는데 코어가 멈추고, `load`를 치면 쓰기 전과 뒤에 리셋되는 이유입니다. 돌고 있는 시스템을 멈추지 않고 관찰하려면 `gdb-attach`를 바꿔야 합니다.

## 성공이라고 나오는데 굽지 않은 경우

이제 조건을 하나씩 바꿉니다. `cell`은 flash의 한 비트가 늘 0으로 읽히는 칩, `wrp`는 첫 섹터에 쓰기 보호가 걸린 칩입니다. `wrongchip.cfg`는 F4에 F1 설정을 준 것입니다. 메시지는 `**`가 붙은 줄과 오류, 관련 경고만 남겼습니다(90자에서 자름).

```bash
bash cases.sh
```

```text
== good chip, board.cfg: program fw.bin 0x08000000 verify reset exit
** Programming Started **
** Programming Finished **
** Verify Started **
** Verified OK **
** Resetting Target **
exit code 0
== cell chip, board.cfg: program fw.bin 0x08000000 reset exit
** Programming Started **
** Programming Finished **
** Resetting Target **
exit code 0
== cell chip, board.cfg: program fw.bin 0x08000000 verify reset exit
** Programming Started **
** Programming Finished **
** Verify Started **
Error: checksum mismatch - attempting binary compare
** Verify Failed **
exit code 1
== good chip, board.cfg: program fw.bin reset exit
** Programming Started **
Warn : no flash bank found for address 0x00000000
** Programming Finished **
** Resetting Target **
exit code 0
== good chip, board.cfg: program fw.bin verify reset exit
** Programming Started **
Warn : no flash bank found for address 0x00000000
** Programming Finished **
** Verify Started **
Error: checksum mismatch - attempting binary compare
** Verify Failed **
exit code 1
== wrp chip, board.cfg: program fw.bin 0x08000000 verify reset exit
** Programming Started **
Error: stm32x device protected
Error: failed erasing sectors 0 to 0
** Programming Failed **
exit code 1
== good chip, wrongchip.cfg: program fw.bin 0x08000000 verify reset exit
Error: JTAG tap: stm32f1x.cpu  expected 1 of 1: 0x3ba00477 (mfg: 0x23b (ARM Ltd), part: 0x
Error: Trying to use configured scan chain anyway...
Error: JTAG tap: stm32f1x.cpu  expected 1 of 1: 0x3ba00477 (mfg: 0x23b (ARM Ltd), part: 0x
Error: Trying to use configured scan chain anyway...
** Programming Started **
Warn : Cannot identify target as a STM32 family.
Error: auto_probe failed
** Programming Failed **
exit code 1
== good chip, board.cfg: flash_verified fw.bin 0x08000000; shutdown
** Programming Started **
** Programming Finished **
** Verify Started **
** Verified OK **
verified, reset sent: fw.bin
exit code 0
== cell chip, board.cfg: flash_verified fw.bin 0x08000000; shutdown
** Programming Started **
** Programming Finished **
** Verify Started **
Error: checksum mismatch - attempting binary compare
embedded:startup.tcl:1516: Error: ** Verify Failed **
exit code 1
```

종료 코드 0이 네 번 나왔지만 제대로 구운 것은 첫 번째와 여덟 번째뿐입니다. 결과를 원인별로 모으면 다음과 같습니다.

| 실행 | 실제 상태 | `verify` 없이 | `verify` 있으면 |
|------|------|------|------|
| flash 한 비트가 틀림 | 다른 내용이 구워짐 | 성공, 0 | `Verify Failed`, 1 |
| `.bin`에 주소를 안 적음 | 아무것도 안 구워짐 | 성공, 0 | `Verify Failed`, 1 |
| 쓰기 보호 | 안 구워짐 | 지우기에서 실패, 1 | 같음 |
| 다른 칩의 설정 | 안 구워짐 | 칩 확인에서 실패, 1 | 같음 |

두 번째 줄이 처음에 본 명령입니다. ELF나 HEX 파일에는 주소가 들어 있지만 `.bin`은 내용만 있는 파일입니다. 주소를 적지 않으면 OpenOCD는 0번지로 봅니다. STM32F4의 flash bank는 `0x08000000`에 등록돼 있으므로 쓸 곳을 찾지 못하는데, 이를 오류가 아니라 `Warn : no flash bank found` 한 줄로만 알리고 `Programming Finished`로 넘어갑니다.

ELF나 HEX도 안심할 수는 없습니다. 외부 QSPI flash처럼 등록하지 않은 주소의 섹션이 섞여 있으면 그 섹션만 건너뜁니다. `0x08000000`과 `0x90000000`에 나뉜 HEX를 이 가짜 칩에 구웠더니, 같은 경고 한 줄을 남기고 종료 코드 0으로 끝났습니다.

`verify`가 이 경우를 잡는 것은 0번지에서 읽은 값이 파일과 달랐기 때문입니다. 실제 STM32F4는 flash에서 부팅할 때 0번지에 flash가 겹쳐 보입니다. 따라서 이미 같은 펌웨어가 들어 있으면 주소를 빠뜨려도 `Verified OK`가 됩니다. 그때는 flash 내용이 정말 파일과 같으므로 해가 없습니다.

그래서 굽기 명령의 기준은 세 가지입니다.

1. `verify`를 항상 붙입니다.
2. `.bin`이면 주소를 적습니다. 고를 수 있으면 ELF를 씁니다.
3. 스크립트에서는 메시지가 아니라 종료 코드를 봅니다.

`verify`가 확인하는 것은 flash의 내용뿐입니다. 펌웨어가 부팅해서 제대로 도는지는 다른 확인입니다. 시리얼 출력까지 받아 판정하는 스크립트는 [Modern Recipes 10-03](/blog/embedded/modern-recipes/part10-03-gdb-remote-debug)에 있습니다.

### 팀에서 쓰는 명령으로 묶기

사람이 매번 세 가지를 기억하게 하는 대신 프로시저로 만들어 둡니다.

```tcl title="flash-plan.tcl"
# flash-plan.tcl: run the new firmware only after its bytes were read back
proc flash_verified {filename args} {
    program $filename {*}$args verify
    reset run
    echo "verified, reset sent: $filename"
}
```

`program`에 `reset`을 주지 않고 `reset run`을 따로 부르는 것은 순서를 눈에 보이게 하려는 것입니다. `verify`가 실패하면 `program`이 Tcl 오류를 내고, 프로시저는 거기서 끝나므로 다음 줄로 가지 않습니다. 위 실험의 마지막 두 경우가 이 프로시저입니다. 정상 칩에서는 `verified, reset sent`까지 갔고, 고장 난 칩에서는 새 펌웨어를 시작하지 않고 종료 코드 1로 끝났습니다.

```bash
openocd -f board.cfg -f flash-plan.tcl -c "flash_verified build/fw.elf; shutdown"
```

`shutdown`을 잊으면 성공한 뒤 OpenOCD가 서버로 남아 CI(지속 통합) 작업이 끝나지 않습니다.

> ⚠️ 프로브가 여러 개 꽂혀 있으면 `adapter serial <번호>`로 대상을 정합니다. 정하지 않으면 다른 보드의 flash를 지울 수 있습니다.

## 굽기가 느릴 때 — 작업 영역

위 로그에 경고가 있었습니다.

```text
Warn : no working area available, can't do block memory writes
Warn : couldn't use block writes, falling back to single memory accesses
```

`stm32f2x` driver는 보통 PC에서 2바이트씩 쓰지 않습니다. 작은 쓰기 루틴을 작업 영역(SRAM)에 올리고, 그 루틴이 칩 안에서 flash에 쓰게 합니다. PC는 데이터만 SRAM으로 보냅니다. 작업 영역이 없으면 PC가 모든 쓰기를 직접 하는 느린 길로 바뀝니다.

이 실험은 일부러 느린 길을 썼습니다. 가짜 칩은 명령을 실행하지 못해 쓰기 루틴을 돌릴 수 없기 때문입니다. 대신 느린 길의 비용을 셀 수 있습니다. 1 KB짜리 `fw.bin`을 구울 때 OpenOCD는 섹터 하나인 16 KB를 채워 8,192번 썼습니다. 2바이트마다 제어 레지스터 쓰기, 데이터 쓰기, 상태 확인을 하느라 지우기와 검증까지 합쳐 TCK가 약 594만 번 필요했습니다. 2 MHz로 나누면 약 3초입니다. 같은 비율이면 512 KB는 95초쯤 됩니다. 신호만 계산한 값이며 flash가 실제로 쓰는 시간과 USB 지연은 들어 있지 않습니다.

보드에서 이 경고가 보이면 먼저 `-work-area-size`를 확인합니다. 칩의 SRAM보다 크거나 0이면 안 됩니다. 경고 없이 느리다면 `adapter speed`를 봅니다. 단위는 kHz이고 상한일 뿐이라, 프로브가 지원하는 그 이하의 값으로 내려갑니다.

## 켜 둔 OpenOCD에 명령 보내기

`exit` 없이 실행하면 OpenOCD는 서버로 남습니다.

| 포트 | 상대 | 쓰임 |
|------|------|------|
| 3333 | GDB | [1장](/blog/tools/debugging/embedded/chapter01-rsp-protocol)의 RSP. 코어가 여럿이면 3334, 3335로 늘어남 |
| 4444 | 사람 | telnet으로 붙는 Tcl 셸 |
| 6666 | 프로그램 | Tcl RPC. 명령과 응답의 끝을 `0x1a` 바이트로 표시 |

아래 예는 한 터미널에서 `python3 fakef4.py`를, 다른 터미널에서 `openocd -f board.cfg`를 켜 둔 상태에서 실행합니다. 실제 보드라면 자기 설정 파일로 OpenOCD만 켭니다.

프로그램에서 쓸 때는 6666이 편합니다. telnet은 프롬프트가 섞여 응답의 끝을 추측해야 하지만, RPC는 끝이 분명하기 때문입니다.

```python
import socket
s = socket.create_connection(("127.0.0.1", 6666))
for command in ("read_memory 0xE000ED00 32 1", "capture {mdw 0x08000000 2}"):
    s.sendall(command.encode() + b"\x1a")
    answer = b""
    while not answer.endswith(b"\x1a"): answer += s.recv(4096)
    print(answer)
```

```text
b'0x410fc241\x1a'
b'0x08000000: 5a5a5a5a 5a5a5a5a \n\x1a'
```

두 명령의 차이를 봅니다. `read_memory`는 값을 돌려주므로 그대로 쓸 수 있습니다. `mdw`는 화면에 찍는 명령이라 `capture`로 감싸야 글자를 받을 수 있습니다. 스크립트에는 `read_memory`가 맞습니다. 이 포트에는 인증이 없습니다. 접근할 수 있으면 누구나 칩을 지울 수 있으므로 기본값인 localhost 밖으로 열지 않습니다.

손으로 확인할 때 자주 쓰는 명령은 다음과 같습니다. 나머지는 `help <명령>`으로 찾습니다.

```tcl
mdw 0x20000000 16           ;# read words (mdh: halfwords, mdb: bytes)
mww 0x20000100 0xdeadbeef   ;# write a word (mwh, mwb)
reg pc                      ;# one register; plain "reg" lists all
halt
step
resume
flash banks                 ;# bank numbers, addresses, driver names
flash info 0                ;# sectors and their protection
verify_image fw.elf         ;# compare with a file: no flash write, but it borrows SRAM (halt first)
```

마지막 줄은 현장에서 유용합니다. 보드에 든 펌웨어가 이 파일이 맞는지를 굽지 않고 확인합니다. 단, 먼저 `halt`로 멈추고 끝나면 `reset run`으로 다시 시작합니다. `verify_image`는 CRC(Cyclic Redundancy Check)를 계산하는 작은 루틴을 작업 영역(SRAM)에 써서 칩 안에서 돌립니다. 0.12.0은 이 루틴을 쓴 **뒤에** 코어가 멈췄는지 확인하므로, 돌고 있는 보드에서는 펌웨어가 쓰던 메모리를 덮어써 오동작하게 할 수 있습니다. 모터처럼 멈추면 안 되는 것을 움직이는 보드라면 안전한 상태로 만든 다음에 합니다. 굽기 전에는 `flash info 0`도 봅니다. 여기서 쓰기 보호가 걸린 섹터를 미리 알 수 있습니다.

반복하는 확인은 프로시저로 만듭니다. telnet에 글자를 띄울 때는 `puts`가 아니라 `echo`를 씁니다. `puts`는 telnet이 아니라 OpenOCD를 실행한 터미널에 찍힙니다.

```tcl
proc dump_regs {} {
    foreach n {r0 r1 r2 r3 r12 sp lr pc xpsr} { echo [reg $n] }
}
```

## 같은 틀에 더 붙이는 것

여기까지의 구조를 알면 나머지 기능은 설정 몇 줄입니다.

**RTOS 스레드.** `$_TARGETNAME configure -rtos auto`를 켜면 GDB의 `info threads`에 태스크가 나옵니다. OpenOCD가 ELF의 심벌로 커널 자료 구조를 찾아 읽으므로 심벌이 있는 ELF를 GDB에 열어야 합니다. FreeRTOS에서는 `uxTopUsedPriority`가 최적화로 사라지면 목록을 만들지 못합니다. 이 문제는 [7장](/blog/tools/debugging/embedded/chapter07-rtos-troubleshooting)에서 다룹니다. 지원하는 이름은 틀린 이름을 주면 알려 줍니다.

```text
Unknown RTOS type nosuchos, try one of: ThreadX, FreeRTOS, eCos, linux, chibios, Chromium-EC, embKernel, mqx, uCOS-III, nuttx, RIOT, Zephyr, hwthread, , auto or none
```

**RTT.** 펌웨어가 RAM 버퍼에 쓴 로그를 코어를 멈추지 않고 읽는 방식입니다. 세 줄이면 9090 포트로 볼 수 있습니다. 동작은 [6장](/blog/tools/debugging/embedded/chapter06-trace)에 있습니다.

```tcl
rtt setup 0x20000000 0x10000 "SEGGER RTT"   ;# search this RAM range for the control block
rtt start
rtt server start 9090 0                     ;# channel 0 on TCP port 9090
```

**코어가 여러 개인 칩.** `target create`를 코어마다 부르고 `-ap-num`으로 AP를 고릅니다. 아래는 가상의 칩입니다. AP 번호와 리셋 구조는 칩마다 다르므로 배포판의 `target/`에 자기 칩의 파일이 있는지 먼저 찾습니다.

```tcl
target create $_CHIPNAME.a9_0 cortex_a -dap $_CHIPNAME.dap -ap-num 0 -coreid 0
target create $_CHIPNAME.a9_1 cortex_a -dap $_CHIPNAME.dap -ap-num 0 -coreid 1
target create $_CHIPNAME.m3   cortex_m -dap $_CHIPNAME.dap -ap-num 1
target smp $_CHIPNAME.a9_0 $_CHIPNAME.a9_1
```

보통은 코어마다 GDB 포트가 따로 열립니다. 하나의 운영체제가 두 코어를 함께 쓴다면 `target smp`로 묶습니다. 그러면 GDB 연결은 하나가 되고 정지, 재개, 하드웨어 브레이크포인트가 두 코어에 함께 적용됩니다.

## 읽기 보호를 풀기 전에

굽기가 실패할 때 인터넷에서 찾은 해제 명령을 그대로 치는 것이 가장 위험합니다.

> ⚠️ 읽기 보호를 풀면 flash의 내용이 사라집니다. 되돌릴 수 없습니다. 보드에만 있는 보정값이나 키가 있으면 먼저 중단하고 백업이 있는지 확인합니다.

STM32F2, F4, F7에는 `stm32f2x lock 0`과 `stm32f2x unlock 0`이 있습니다. `lock`은 읽기 보호(RDP, Read Protection) Level 1을 켜고, `unlock`은 Level 0으로 내립니다. 이때 칩이 flash와 백업 SRAM을 지웁니다. Level 2는 되돌릴 수 없습니다. 증상으로 레벨을 구분하는 법은 [Modern Recipes 10-02](/blog/embedded/modern-recipes/part10-02-jtag-swd)에 있습니다.

쓰기 보호는 다릅니다. 위 실험의 `stm32x device protected`가 그 메시지이고, 부트로더 섹터를 일부러 보호해 둔 것일 수 있습니다. 풀기 전에 누가 왜 걸었는지 확인합니다.

nRF52는 `target/nrf52.cfg`에 `nrf52_recover`가 있습니다. 잠긴 칩에 붙으면 `nRF52 device has AP lock engaged` 메시지와 함께 이 명령을 안내합니다. 이것도 칩 전체를 지웁니다.

## 메시지로 층 찾기

OpenOCD의 오류는 처음 그림의 어느 층에서 났는지로 나눕니다. 연결 단계의 메시지는 [2장의 표](/blog/tools/debugging/embedded/chapter02-jtag-swd-coresight#층마다-끊어-보기)에 있고, 여기서는 그 앞뒤를 더합니다.

| 메시지 | 층 | 뜻과 할 일 |
|--------|------|-------------|
| `unable to find a matching CMSIS-DAP device` | adapter | USB에서 프로브를 찾지 못함. 케이블, 권한, 다른 프로그램의 점유 확인 |
| `invalid command name "mdw"` | Tcl | `init` 전에 실행함 |
| `expected 1 of 1: 0x3ba00477` | 설정 | 설정한 칩과 연결된 칩이 다름. 뒤의 오류보다 이것을 먼저 해결 |
| `not examined` | target | 코어 확인에 실패한 상태로 명령함. 위쪽의 첫 오류를 봄 |
| `flash driver '...' not found` | flash | `flash bank`의 driver 이름이 틀림 |
| `no flash bank found for address` | flash | 주소가 틀리거나 빠짐. 경고지만 굽지 않았다는 뜻 |
| `stm32x device protected` | flash | 쓰기 보호 |
| `checksum mismatch` | flash | 구운 내용이 파일과 다름. 주소, 전원, flash 수명 확인 |

`expected 1 of 1`은 놓치기 쉽습니다. OpenOCD는 ID가 달라도 멈추지 않고 `Trying to use configured scan chain anyway...`라며 계속합니다. 위 실험에서는 F1 driver가 칩을 알아보지 못해 실패로 끝났지만, 마지막 오류인 `auto_probe failed`만 읽으면 원인이 설정 파일이라는 것을 알기 어렵습니다. 그래서 오류가 여럿이면 맨 위부터 읽습니다.

메시지만으로 모자라면 `-d3`를 붙입니다. 줄마다 소스 파일, 줄 번호, 함수 이름이 나와 소스에서 바로 찾을 수 있습니다. 0.12.0의 최대 레벨은 4이고, 더 큰 값을 주면 `level must be between -3 and 4`가 나옵니다.

## 실험 코드

2장의 `fakechip.py`와 아래 파일, 본문의 `board.cfg`와 `flash-plan.tcl`을 한 디렉터리에 둡니다. OpenOCD 0.12.0(Homebrew `open-ocd` 0.12.0_1)과 Python 3으로 실행했습니다. 전체 실행에는 1분 30초쯤 걸립니다.

```bash
python3 -c "import struct; open('fw.bin','wb').write(struct.pack('<II', 0x20020000, 0x08000101) + bytes(i * 7 & 255 for i in range(1016)))"
bash cases.sh
```

<details>
<summary>fakef4.py — flash 제어기와 boundary scan TAP을 더한 가짜 STM32F405</summary>

```python title="fakef4.py"
#!/usr/bin/env python3
"""fakef4.py: fakechip.py plus the flash controller and second TAP of an STM32F405.
usage: [BREAK=cell|wrp] fakef4.py [PORT] [LOG]"""
import sys
import fakechip
from fakechip import BREAK, Core, DebugPort, Tap, NEXT

KEYR, SR, CR, OPTCR = 0x40023C04, 0x40023C0C, 0x40023C10, 0x40023C14
SECTORS = [16384] * 4 + [65536] + [131072] * 7

class F405(Core):
    def __init__(self):
        super().__init__()
        self.mem.update({0xE0042000: 0x10076413, 0x1FFF7A20: 1024 << 16,   # DBGMCU_IDCODE, flash size in KB
                         CR: 1 << 31, SR: 0, OPTCR: 0x0FFFAAED})
        self.flash, self.keys = bytearray(b"\x5a" * 0x100000), []          # an old firmware is in flash
    def read(self, a):
        if 0x08000000 <= a < 0x08100000:
            o = a - 0x08000000
            return int.from_bytes(self.flash[o:o + 4], "little")
        return super().read(a)
    def write(self, a, v):
        cr = self.mem[CR]
        if a == KEYR:
            self.keys = (self.keys + [v])[-2:]
            if self.keys == [0x45670123, 0xCDEF89AB]: self.mem[CR] &= ~(1 << 31)       # unlock
        elif a == SR:
            self.mem[SR] &= ~v                                             # write 1 to clear
        elif a == CR:
            if cr >> 31: return                                            # locked: ignored
            self.mem[CR] = v & ~(1 << 16)
            if v & 1 << 16 and v & 2:                                      # STRT with SER
                n = v >> 3 & 31
                if BREAK == "wrp" and n == 0: self.mem[SR] |= 1 << 4       # WRPERR
                else:
                    start = sum(SECTORS[:n])
                    self.flash[start:start + SECTORS[n]] = b"\xff" * SECTORS[n]
        elif 0x08000000 <= a < 0x08100000:
            if cr >> 31 or not cr & 1: self.mem[SR] |= 1 << 7; return      # PGSERR: PG is not set
            o = a - 0x08000000
            for i, b in enumerate(v.to_bytes(4, "little")): self.flash[o + i] &= b     # only 1 to 0
            if BREAK == "cell" and o == 0x100: self.flash[o] &= 0xF7       # bit 3 always reads 0
        else:
            super().write(a, v)

class Chain:
    """TDI -> boundary scan TAP (5-bit IR) -> CPU TAP -> TDO"""
    def __init__(self, cpu):
        self.port, self.cpu, self.state, self.ir, self.shift = cpu.port, cpu, "Reset", 1, 0
    def tdo(self):
        return self.cpu.tdo()
    def clock(self, tms, tdi):
        length = 5 if self.state.endswith("IR") else 32 if self.ir == 1 else 1         # IDCODE or BYPASS
        if self.state == "CaptureIR": self.shift = 1
        if self.state == "CaptureDR": self.shift = 0x06413041 if length == 32 else 0
        out = self.shift & 1
        if self.state in ("ShiftIR", "ShiftDR"): self.shift = self.shift >> 1 | tdi << length - 1
        self.cpu.clock(tms, out)
        self.state = NEXT[self.state][tms]
        if self.state == "Reset": self.ir = 1
        if self.state == "UpdateIR": self.ir = self.shift

if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 9824
    with open(sys.argv[2] if len(sys.argv) > 2 else "chip.log", "w", buffering=1) as log:
        print(fakechip.serve(Chain(Tap(DebugPort(F405(), log))), port), "clocks")
```

</details>

<details>
<summary>cases.sh — 조건을 하나씩 바꾸는 스크립트</summary>

```bash title="cases.sh"
#!/bin/bash
# cases.sh: same firmware, one difference per case, a fresh chip every time
run() {     # run FAULT CFG COMMAND
    echo "== $1 chip, $2: $3"
    BREAK=$1 python3 fakef4.py 9824 chip.log > ready.txt & chip=$!
    until grep -qs ready ready.txt; do sleep 0.1; done
    "${OPENOCD:-openocd}" -f "$2" -f flash-plan.tcl -c "$3" > openocd.log 2>&1
    code=$?
    grep -E '\*\* |^Error|^Warn : (no flash|Cannot)|^verified' openocd.log | cut -c1-90
    echo "exit code $code"
    kill $chip 2>/dev/null; wait $chip 2>/dev/null; rm -f ready.txt
}
sed -e 's/stm32f4x.cfg/stm32f1x.cfg/' -e '/^stm32f4x/d' board.cfg > wrongchip.cfg
run good board.cfg 'program fw.bin 0x08000000 verify reset exit'
run cell board.cfg 'program fw.bin 0x08000000 reset exit'
run cell board.cfg 'program fw.bin 0x08000000 verify reset exit'
run good board.cfg 'program fw.bin reset exit'
run good board.cfg 'program fw.bin verify reset exit'
run wrp board.cfg 'program fw.bin 0x08000000 verify reset exit'
run good wrongchip.cfg 'program fw.bin 0x08000000 verify reset exit'
run good board.cfg 'flash_verified fw.bin 0x08000000; shutdown'
run cell board.cfg 'flash_verified fw.bin 0x08000000; shutdown'
```

</details>

이 가짜 칩은 명령을 실행하지 않습니다. 따라서 `reset run` 뒤에 펌웨어가 도는지, 작업 영역을 쓴 빠른 굽기, 실제 flash의 쓰기 시간은 확인하지 못했습니다. `verified, reset sent`는 `reset run`까지 보냈다는 뜻이고, 펌웨어가 살아 있다는 증거가 아닙니다.

## 정리

- `program`은 리셋, 지우고 쓰기, 비교, 재시작을 묶은 Tcl 프로시저입니다. `verify`가 없으면 비교 단계가 없습니다.
- 주소 없는 `.bin`은 경고 한 줄만 남기고 아무것도 굽지 않은 채 성공으로 끝납니다. 주소, `verify`, 종료 코드를 함께 씁니다.
- 설정 파일은 순서대로 실행되는 스크립트입니다. 변수는 `source` 앞에, 이벤트 교체는 뒤에 둡니다.
- 굽기가 느리고 `falling back to single memory accesses`가 보이면 작업 영역부터 확인합니다.
- 오류가 여러 줄이면 맨 위부터 읽습니다. ID가 달라도 OpenOCD는 계속 진행합니다.

## 다음 장 예고

[4장](/blog/tools/debugging/embedded/chapter04-jlink)은 같은 일을 하는 SEGGER의 도구를 봅니다. J-Link Commander로 굽고 확인하는 법과, 하드웨어 브레이크포인트를 다 쓴 뒤에도 flash에 더 거는 기능을 다룹니다.

## 관련 항목

- [Ch 2: JTAG·SWD·CoreSight](/blog/tools/debugging/embedded/chapter02-jtag-swd-coresight) — DAP 아래에서 일어나는 일과 연결 실패 진단
- [Modern Recipes 10-03: GDB 원격 디버깅](/blog/embedded/modern-recipes/part10-03-gdb-remote-debug) — 굽고 나서 시리얼 출력까지 판정하는 스크립트
- [GDB·LLDB 8장: GDB 원격 디버깅](/blog/tools/debugging/gdb-lldb/chapter08-remote-debugging) — GDB 쪽의 연결 순서
- [OpenOCD 0.12.0 `src/flash/startup.tcl`](https://github.com/openocd-org/openocd/blob/v0.12.0/src/flash/startup.tcl) — `program`의 원본
- [OpenOCD 0.12.0 매뉴얼 원본](https://github.com/openocd-org/openocd/blob/v0.12.0/doc/openocd.texi) — 이벤트, 작업 영역, SMP
- [OpenOCD Flash Commands](https://openocd.org/doc/html/Flash-Commands.html) — flash 명령과 driver별 옵션
