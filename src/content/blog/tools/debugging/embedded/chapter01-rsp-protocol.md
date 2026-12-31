---
title: "GDB Remote Serial Protocol 분석 — 디버거-타겟 통신 메커니즘"
slug: "tools/debugging/embedded/chapter01-rsp-protocol"
date: 2026-05-26T09:01:00
description: "브레이크포인트를 걸었는데 오류 없이 지나갑니다. GDB와 스텁이 주고받는 RSP 패킷을 읽어 GDB·스텁·칩 중 누가 원인인지 가리고, PC에서 도는 작은 스텁으로 그 실패와 해결을 재현합니다."
tags: [gdb, rsp, embedded, protocol]
series: "Embedded Debugging"
seriesOrder: 1
draft: false
topics: ["tools", "tools/debugging"]
---

보드에 GDB를 붙이고 flash에 있는 함수에 브레이크포인트를 걸었습니다. GDB는 `Breakpoint 1 at 0x8000004`라고 답했고, `continue`를 했더니 멈추지 않습니다. 오류도 없습니다. 코드가 그곳을 안 지나갔을까요, GDB가 잘못 걸었을까요, 아니면 칩이 거절했을까요?

GDB는 칩을 직접 만지지 않습니다. 가운데에 *스텁*(stub)이라는 프로그램이 있고(OpenOCD, J-Link GDB Server, gdbserver, QEMU의 gdbstub), GDB는 스텁에게 **RSP**(Remote Serial Protocol)라는 짧은 글자 패킷으로 부탁합니다. 그래서 위의 질문은 패킷 로그에서 답이 나옵니다. 이 장은 로그를 읽는 법을 익히고, 브레이크포인트가 조용히 지나가는 상황을 PC에서 재현해 고칩니다. 다음 장부터 나오는 JTAG·SWD, OpenOCD, J-Link는 모두 이 패킷의 아래쪽에서 일어나는 일입니다.

:::tldr
`set debug remote 1`을 켜고 마지막 요청과 그 답을 봅니다. 답은 내용, 빈 응답, `E`로 시작하는 오류, 침묵의 네 가지입니다. `OK`는 스텁이 요청을 처리했다는 뜻이고, 칩이 원하는 대로 되었다는 보장은 아닙니다.
:::

## 실험 환경

보드 없이 따라 할 수 있도록, 명령 네 개만 아는 장난감 Cortex-M과 그 앞의 스텁을 Python으로 만들었습니다. [글 끝의 `stub.py`](#실험-코드) 하나이고, GDB는 진짜입니다. 진짜 스텁의 로그도 두 가지를 함께 봅니다.

| 스텁 | 붙인 GDB | 대상 |
|------|------|------|
| `stub.py` (Python 3.15.3) | GDB 18.1 | 장난감 칩. flash 1 KB, RAM 1 KB |
| QEMU 11.1.3 `qemu-system-arm -M netduinoplus2 -s -S` | GDB 16.3 | Cortex-M4 펌웨어 `fw.elf`([5장](/blog/tools/debugging/embedded/chapter05-elf-map)의 예제) |
| gdbserver 16.3 `gdbserver --multi :2345` | GDB 16.3 | Debian 13 arm64의 프로세스 |

장난감 칩의 flash는 보통의 쓰기를 받아도 내용이 바뀌지 않습니다. 실제 flash도 지우기와 프로그램 절차를 거쳐야 바뀌기 때문입니다. 타이밍, 인터럽트, 실제 칩의 버스 오류는 이 실험으로 알 수 없습니다.

두 터미널에서 이렇게 띄웁니다. GDB는 ARM을 지원하면 되므로 `arm-none-eabi-gdb`도 됩니다. 스텁은 연결 하나를 받고 끝나니 실험마다 다시 띄웁니다.

```bash
LACK=map python3 stub.py        # terminal 1: a stub that does not describe its memory
```

```bash
gdb-multiarch -q -ex 'target remote :3334'    # terminal 2
```

## 패킷 하나 읽기

모든 요청과 응답은 [`$내용#체크섬`](https://sourceware.org/gdb/current/onlinedocs/gdb.html/Overview.html) 모양입니다. 체크섬은 `$`와 `#` 사이의 글자를 모두 더해 256으로 나눈 나머지이고, 16진수 두 자리로 적습니다.

![RSP 패킷은 시작 문자 $, 내용, 끝 문자 #, 체크섬 두 자리로 이루어진다](/images/blog/tools/diagrams/rsp-packet-format.svg)

레지스터를 모두 달라는 요청은 `g` 한 글자입니다. `g`의 ASCII 값이 `0x67`이므로 선 위에는 `$g#67`이 지나갑니다.

받은 쪽은 먼저 `+`(잘 받음)나 `-`(다시 보내 달라)로 확인해 줍니다. 아래 그림의 위쪽은 정상이고, 가운데는 체크섬이 틀려 `-`를 받고 다시 보내는 경우입니다.

![GDB가 qSupported를 보내면 스텁이 +와 응답을 보내고 GDB도 +로 확인한다. 체크섬이 틀린 $g#67에는 -가 돌아오고 GDB가 같은 패킷을 다시 보낸다. QStartNoAckMode에 합의하면 +와 -를 생략한다](/images/blog/tools/diagrams/rsp-handshake.svg)

이 확인은 시리얼선처럼 글자가 깨질 수 있는 통로를 위한 것입니다. TCP에서는 필요가 없으므로, 스텁이 제안하면 끌 수 있습니다. gdbserver와의 통신을 중간에서 그대로 떠 보면 마지막 `+` 다음부터 사라집니다. `->`가 GDB가 보낸 것입니다.

```text
-> +$QStartNoAckMode#b0
<- +$OK#9a
-> +$!#21
<- $OK#9a
```

QEMU 11.1.3은 제안하지 않아서 끝까지 `+`를 주고받았습니다. GDB 쪽에서 협상을 막으려면 연결하기 *전에* `set remote noack-packet off`를 줍니다.

로그는 GDB에서 `set debug remote 1`로 켭니다. LLDB라면 `log enable -f <파일> gdb-remote packets`입니다. GDB는 긴 패킷을 `[457 bytes omitted]`처럼 자르므로, 전체가 필요하면 `set debug remote-packet-max-chars unlimited`를 더합니다.

## 답은 네 가지입니다

요청이 수십 가지여도 답의 종류는 [몇 개뿐](https://sourceware.org/gdb/current/onlinedocs/gdb.html/Standard-Replies.html)입니다.

| 답 | 뜻 | 로그의 모습 |
|------|------|------|
| `OK`나 내용 | 스텁이 처리함 | `Packet received: 0860` |
| 빈 응답(`$#00`) | 스텁이 이 요청을 모름 | `Packet received: ` 뒤에 아무것도 없고, 이어서 `is NOT supported` |
| `E`와 숫자 | 알지만 실패함 | `Packet received: E14` |
| 침묵 | 스텁이나 연결이 멈춤 | `Ignoring packet error, continuing...` |

`E` 뒤의 숫자는 대부분 뜻이 정해져 있지 않습니다. QEMU의 `E14`와 OpenOCD의 `E0E`를 숫자로 비교해도 얻는 것이 없습니다. OpenOCD 0.12.0은 메모리 접근이나 브레이크포인트가 실패하면 이유와 관계없이 `E0E`를 보냅니다([`gdb_error()`](https://github.com/openocd-org/openocd/blob/v0.12.0/src/server/gdb_server.c#L1481-L1486)). 이유는 GDB가 아니라 **OpenOCD의 화면**에 있습니다.

### 같은 문장, 세 가지 원인

GDB의 화면만으로는 네 가지가 구별되지 않습니다. 다음은 모두 `Cannot access memory at address ...`로 끝난 경우입니다.

| 한 일 | 패킷 로그 | 거절한 쪽 |
|------|------|------|
| `LACK=map`으로 띄우고 `x/x 0x60000000` | `m60000000,4`에 `E14` | 스텁(또는 칩) |
| `LACK` 없이 띄우고 `x/x 0x60000000` | **`m` 요청이 없음** | GDB |
| 스텁의 터미널에서 Ctrl-Z를 누르고 `x/x 0x20000000` | `m`을 보냈으나 답이 없음. 화면에 `Ignoring packet error, continuing...`이 먼저 나옴 | 연결 |

두 번째가 뜻밖입니다. 스텁이 메모리 배치를 적은 memory map을 알려 주면, GDB는 거기에 없는 주소를 **묻지도 않고** 거절합니다. `info mem`으로 memory map을 보고, 실제로 있는 주소라면 `set mem inaccessible-by-default off`로 묻게 할 수 있습니다.

반대로 실패가 숨는 경우도 있습니다. OpenOCD 0.12.0은 `m`이 실패하면 기본으로 오류 대신 **0으로 채운 내용**을 보냅니다([`gdb_read_memory_packet()`](https://github.com/openocd-org/openocd/blob/v0.12.0/src/server/gdb_server.c#L1532-L1548)). 주변장치가 온통 0으로 읽혀 의심스럽다면 OpenOCD를 띄우는 명령의 끝에 `-c "gdb_report_data_abort enable"`을 붙입니다. 그러면 읽지 못한 것은 오류로 나옵니다. 이 설정은 시작할 때만 받으므로 `monitor`로는 바꿀 수 없습니다.

## 브레이크포인트가 조용히 지나간 이유

이제 처음의 상황입니다. `LACK=map`으로 띄운 스텁에 붙어 세 번째 명령에 브레이크포인트를 겁니다. 장난감 칩의 프로그램은 `r0`을 하나씩 늘려 RAM에 쓰는 무한 반복이라 `0x08000004`를 반드시 지납니다.

```text
(gdb) break *0x08000004
Breakpoint 1 at 0x8000004
(gdb) continue

Program received signal SIGINT, Interrupt.
0x08000006 in ?? ()
(gdb) info registers pc r0
pc             0x8000006           134217734
r0             0x11046d            1115245
```

멈추지 않아 4초 뒤에 Ctrl-C를 눌렀습니다. 그사이 그 주소를 백만 번 넘게 지났습니다. 스텁이 찍은 로그에서 `continue` 직후를 봅니다. 왼쪽이 요청, 오른쪽이 답입니다.

```text
-> Z0,8000004,2                       <- (empty)
-> m8000004,2                         <- 0860
-> X8000004,0:                        <- (empty)
-> M8000004,2:bebe                    <- OK
-> Hc0                                <- (empty)
-> c                                  <- S02
```

1. `break`를 친 순간에는 브레이크포인트에 관한 패킷이 없었습니다. `Breakpoint 1 at ...`은 GDB가 자기 목록에 적었다는 뜻입니다. 거는 것은 `continue`할 때입니다.
2. `Z0`은 "소프트웨어 브레이크포인트를 걸어 달라"입니다. 스텁이 모른다고 답했습니다.
3. 그러자 GDB가 직접 합니다. 원래 명령(`0860`)을 읽어 두고 그 자리에 `bkpt` 명령(`bebe`)을 씁니다. 패킷은 낮은 주소의 바이트부터 적으므로 `0860`은 명령으로 읽으면 `0x6008`이고, 아래 그림의 6008과 같은 값입니다. 이것이 소프트웨어 브레이크포인트의 원리입니다.
4. 스텁은 쓰기를 칩에 넘기고 `OK`라고 답했습니다. 그런데 그곳은 flash라 바뀌지 않았습니다. GDB는 **다시 읽어 보지 않습니다.**
5. `c`로 달렸고, 돌아온 것은 Ctrl-C의 `S02`(SIGINT)뿐입니다.

![왼쪽은 memory map이 없어 GDB가 flash의 명령을 bkpt로 덮어쓰려 하고 OK를 받았지만 내용이 그대로라 멈추지 않는 과정. 오른쪽은 memory map을 받아 flash임을 알고 Z1로 비교기를 요청해 멈추는 과정](/images/blog/debugging/embedded/diagrams/ch01-silent-breakpoint.svg)

### 정말 걸렸는지 확인합니다

`break` 대신 `x`로 읽어 보는 것은 소용이 없습니다. GDB는 자기가 쓴 `bkpt`를 가리고 원래 명령을 보여 줍니다. 브레이크포인트를 바로 걸게 한 다음, `maint packet`으로 GDB를 거치지 않고 묻습니다.

```text
(gdb) set breakpoint always-inserted on
(gdb) break *0x08000004
Breakpoint 1 at 0x8000004
(gdb) maint packet m8000004,2
sending: m8000004,2
received: "0860"
```

원래 명령이 그대로이니 걸리지 않았습니다. 같은 일을 RAM 주소 `0x20000004`에 하면 `received: "bebe"`가 나옵니다. 확인이 끝나면 `set breakpoint always-inserted off`로 되돌립니다. 하드웨어 브레이크포인트는 메모리를 바꾸지 않으므로 이 방법으로 볼 수 없습니다.

### 고칩니다

flash에서는 명령을 바꾸는 대신 코어 옆의 주소 비교기를 씁니다. 하드웨어 브레이크포인트이고, 패킷으로는 `Z1`입니다. 지금 당장은 `break`를 `hbreak`로 바꾸면 됩니다.

```text
(gdb) hbreak *0x08000004
Hardware assisted breakpoint 1 at 0x8000004
(gdb) continue

Breakpoint 1, 0x08000004 in ?? ()
```

매번 기억하기는 어렵습니다. 스텁이 memory map으로 "여기는 flash"라고 알려 주면 GDB가 알아서 고릅니다. `LACK` 없이 띄운 스텁에 처음과 똑같이 `break`를 칩니다.

```text
(gdb) break *0x08000004
Breakpoint 1 at 0x8000004
Note: automatically using hardware breakpoints for read-only addresses.
(gdb) continue

Breakpoint 1, 0x08000004 in ?? ()
```

`Note:` 한 줄이 정상의 표시입니다. flash에 건 첫 브레이크포인트에 이 줄이 없었다면 memory map부터 봅니다. memory map을 못 주는 스텁이라면 GDB에 직접 적을 수도 있습니다.

```text
(gdb) set mem inaccessible-by-default off
(gdb) mem 0x08000000 0x08000400 ro
```

첫 줄을 빼면 적지 않은 RAM까지 읽을 수 없게 됩니다. `ro`는 GDB의 쓰기도 막으므로 `load`를 하기 전에 `delete mem`으로 지웁니다.

비교기는 수가 정해져 있습니다. 장난감 칩은 두 개라, 세 번째를 걸고 `continue`하면 이번에는 크게 실패합니다.

```text
Warning:
Cannot insert hardware breakpoint 3:Remote failure reply: 01.
```

비교기를 아예 지원하지 않는 스텁(`LACK=Z1`)은 빈 응답을 하고, GDB는 `You may have requested too many hardware breakpoints/watchpoints.`라고 적습니다. **개수를 말하는 문장이지만 원인은 개수가 아닙니다.** 하나만 걸었는데 이 문장이 나오면 로그에서 `Z1`의 답이 비었는지 봅니다.

### OpenOCD에서는

OpenOCD는 `Z0`을 압니다. 그래서 `bkpt`를 쓰는 것도 GDB가 아니라 OpenOCD입니다. 하지만 결과는 같습니다. 0.12.0의 `cortex_m_set_breakpoint()`는 [쓰기가 오류 없이 끝나면 걸린 것으로 적고](https://github.com/openocd-org/openocd/blob/v0.12.0/src/target/cortex_m.c#L1644-L1665), 다시 읽어 확인하지 않습니다. 쓰기에 버스 오류를 내는 칩이면 `E0E`가 오고, 조용히 버리는 칩이면 `OK`가 옵니다.

OpenOCD가 memory map을 주는 것은 **flash bank가 하나 이상 등록되고 `gdb_memory_map`이 켜져 있을 때**입니다. 보드 설정에 `target create`만 있고 `flash bank`가 없으면 주지 않습니다. 접속이 거절됐을 때 OpenOCD가 찍는 다음 문장도 함정입니다.

```text
Connect failed. Consider setting up a gdb-attach event for the target to prepare target for GDB connect, or use 'gdb_memory_map disable'.
```

뒤쪽 권고를 따르면 접속은 되지만 GDB는 flash를 모르게 됩니다. 앞쪽을 먼저 시도하고, 꼭 꺼야 한다면 `monitor gdb_breakpoint_override hard`로 모든 브레이크포인트를 하드웨어로 돌립니다. 이때는 비교기 수만큼만 걸 수 있고, 비교기가 옛 버전(FPB rev.1)인 코어에서는 RAM(`0x20000000`부터)에 올린 코드에 걸 수 없습니다. 끝나면 `monitor gdb_breakpoint_override disable`로 되돌립니다. OpenOCD의 이 절 내용은 0.12.0의 소스를 읽은 것이고 보드에서 실행하지는 않았습니다.

**QEMU에서는 이 문제가 드러나지 않습니다.** QEMU도 memory map을 주지 않지만, [`Z0`과 `Z1`을 똑같이](https://github.com/qemu/qemu/blob/v11.1.3/accel/tcg/tcg-accel-ops.c#L135-L144) 에뮬레이터 안의 목록에 넣습니다. 메모리를 고치지 않으니 flash에서도 멈춥니다. QEMU에서 되던 `break`가 보드에서 안 되는 이유가 될 수 있습니다.

## 연결할 때 오가는 것

스텁이 무엇을 할 수 있는지는 연결 직후에 정해집니다. QEMU에 붙었을 때 GDB 16.3이 보낸 첫 요청들에서 고른 줄입니다.

```text
[remote] Sending packet: $qSupported:multiprocess+;swbreak+;hwbreak+;qRelocInsn+;fork-events+;vfork-events+;exec-events+;vContSupported+;QThreadEvents+;QThreadOptions+;no-resumed+;memory-tagging+;xmlRegisters=i386;error-message+#14
[remote] Packet received: PacketSize=20020;qXfer:features:read+;vContSupported+;multiprocess+
[remote] Sending packet: $vCont?#49
[remote] Packet received: vCont;c;C;s;S
[remote] Sending packet: $vMustReplyEmpty#3a
[remote] Packet received: 
[remote] Sending packet: $qXfer:features:read:target.xml:0,1000#0c
...
[remote] Sending packet: $?#3f
[remote] Packet received: T05core:01;
[remote] Sending packet: $qfThreadInfo#bb
[remote] Packet received: mp01.01
```

`qSupported`로 서로의 기능을 맞추고, `vCont?`로 실행 제어의 종류를 묻고, `qXfer:features:read`로 레지스터의 이름과 순서를 받습니다. 그다음 `?`로 지금 왜 멈춰 있는지, `qfThreadInfo`로 스레드의 목록을 묻습니다. `vMustReplyEmpty`는 스텁이 모르는 요청에 정말 빈 응답을 하는지 보는 시험입니다.

두 번째 줄이 **그 스텁으로 할 수 있는 일의 목록**입니다. 여기에 `qXfer:memory-map:read+`가 없습니다. 같은 GDB에 gdbserver 16.3은 훨씬 길게 답했습니다. 앞부분만 옮깁니다.

```text
PacketSize=2001f;QPassSignals+;QProgramSignals+;QStartupWithShell+;QEnvironmentHexEncoded+;QEnvironmentReset+;QEnvironmentUnset+;QSetWorkingDir+;binary-upload+;QCatchSyscalls+;qXfer:libraries-svr4:read+;...
```

자주 보는 이름과, 없을 때 생기는 일입니다. 뜻은 [E.5 General Query Packets](https://sourceware.org/gdb/current/onlinedocs/gdb.html/General-Query-Packets.html)를 따랐습니다.

| 이름 | 뜻 | QEMU | gdbserver |
|---------|------|:---:|:---:|
| `PacketSize=<16진수>` | 스텁이 받을 수 있는 내용의 최대 길이. `$`, `#`, 체크섬은 빼고 셈 | 131104 | 131103 |
| `qXfer:features:read+` | 레지스터 정의. 없으면 GDB가 기본 배치로 읽음 | O | O |
| `qXfer:memory-map:read+` | flash와 RAM의 위치. 없으면 앞 절의 문제, 그리고 `load`가 flash 절차를 쓰지 않음 | X | X |
| `swbreak+`, `hwbreak+` | 멈춘 이유가 브레이크포인트임을 답에 적음 | X | O |
| `QStartNoAckMode+` | `+`, `-` 생략 | X | O |
| `qXfer:threads:read+` | 스레드 목록을 XML 하나로 받음 | X | O |
| `fork-events+` | 자식 프로세스가 생긴 것을 알림. 없으면 `catch fork`를 못 씀 | X | O |
| `binary-upload+` | 메모리를 16진 글자 대신 바이트로 읽음(`x`) | X | O |
| `vContSupported+` | `vCont?`에 답함 | O | O |

gdbserver에도 memory map이 없지만 문제가 되지 않습니다. Linux 프로세스의 코드는 RAM에 있어 `bkpt`를 쓸 수 있기 때문입니다.

## 자주 보는 패킷

로그에서 모르는 글자를 만났을 때 찾아보는 절입니다. 전체 목록은 [E.3 Packets](https://sourceware.org/gdb/current/onlinedocs/gdb.html/Packets.html)에 있습니다.

### 멈춘 이유 — `S`, `T`, `W`, `X`

`?`나 실행 요청의 답입니다. [정지 응답](https://sourceware.org/gdb/current/onlinedocs/gdb.html/Stop-Reply-Packets.html)이라고 합니다. 앞의 두 자리는 시그널 번호이고, 05가 SIGTRAP, 02가 SIGINT입니다.

| 상황 | 실제로 받은 답 |
|------|-----------|
| `stub.py`에서 브레이크포인트 | `S05` |
| QEMU에서 브레이크포인트 | `T05thread:p01.01;` |
| QEMU에서 쓰기 watchpoint(그 주소에 값을 쓰면 멈춤) | `T05thread:p01.01;watch:20000000;` |
| gdbserver에서 브레이크포인트 | `T05swbreak:;1d:f0f7ffffffff0000;1f:f0f7ffffffff0000;20:2005fcf7ffff0000;thread:p93a.93a;core:1;` |
| gdbserver `--multi`, 아직 프로세스 없음 | `W00` |

`T`는 `S`에 `이름:값;`을 덧붙인 것입니다. `watch`는 걸린 주소, `core`는 그 스레드가 돌던 코어입니다. `1d`, `1f`, `20`처럼 16진수인 이름은 레지스터 번호이고 AArch64에서는 x29, sp, pc입니다. `W`는 프로세스가 종료 코드와 함께 끝났다는 뜻, `X`는 시그널로 죽었다는 뜻입니다. `N`은 다시 돌릴 스레드가 하나도 남지 않았다는 뜻입니다. `library`, `fork`, `vfork`, `exec`는 라이브러리 목록의 변화와 새 프로세스를, `replaylog`는 기록 재생의 끝을 알립니다.

### 레지스터 — `g`, `G`, `p`, `P`

`g`의 답은 레지스터 값을 칩의 바이트 순서 그대로 이어 붙인 것입니다. QEMU의 Cortex-M4가 리셋 직후 보낸 답의 끝부분입니다.

```text
...08240020ffffffff4400000800000041
```

여덟 글자씩 끊어 바이트를 뒤집습니다. `08240020`은 SP `0x20002408`, `ffffffff`는 LR, `44000008`은 PC `0x08000044`, `00000041`은 xPSR `0x41000000`입니다. 어떤 레지스터가 몇 번째인지는 앞에서 받은 `target.xml`이 정합니다.

`p`는 하나만 읽습니다. `$p2b`에 `f8230020`이 왔다면 43번(0x2b) 레지스터가 `0x200023f8`입니다. 이 QEMU에서 43번은 MSP(Main Stack Pointer), 44번은 PSP(Process Stack Pointer)였습니다. Cortex-M은 스택 포인터가 둘이라 GDB가 멈출 때마다 따로 읽습니다. `G`와 `P`는 쓰기입니다.

### 메모리 — `m`, `M`, `x`, `X`

`m주소,길이`는 읽기, `M주소,길이:내용`은 쓰기이고 한 바이트를 두 글자로 적습니다. 대문자 `X`는 바이트를 그대로 보내는 쓰기입니다. 길이가 절반쯤이라 큰 파일을 올릴 때 GDB가 먼저 시도합니다. 앞의 로그에서 `X8000004,0:`은 0바이트를 써 보며 `X`를 아는지 물은 것입니다. 소문자 `x`는 같은 방식의 읽기이고, 스텁이 `binary-upload+`를 알렸을 때 씁니다.

### 실행 — `c`, `s`, `vCont`

`c`는 계속, `s`는 한 명령 실행입니다. 스레드가 여럿이면 `vCont`로 스레드마다 정합니다.

```text
[remote] Sending packet: $vCont;c:p1.-1#0f
[remote] Sending packet: $vCont;s:p1.1#f2
```

위는 프로세스 1의 모든 스레드를 계속, 아래는 스레드 1.1만 한 명령입니다. gdbserver의 `vCont?` 답에는 `t`(정지)와 `r`(주소 범위를 벗어날 때까지 실행)도 있었습니다. **이 요청들의 답은 멈출 때까지 오지 않습니다.** 앞의 표에서 침묵은 고장이었지만 여기서는 정상입니다. Ctrl-C는 패킷이 아니라 바이트 `0x03` 하나로 갑니다.

### 브레이크포인트 — `Z`, `z`

`Z종류,주소,kind`가 걸기, `z`가 풀기입니다.

| 종류 | 뜻 | GDB 명령 |
|:---:|------|------|
| 0 | 소프트웨어. 명령을 바꿔 씀 | `break` |
| 1 | 하드웨어. 비교기 | `hbreak`, memory map이 flash라고 한 곳의 `break` |
| 2, 3, 4 | 쓰기, 읽기, 둘 다를 지켜봄 | `watch`, `rwatch`, `awatch` |

QEMU에 붙은 GDB는 `Z0,80000a8,3`과 `Z1,8000128,2`를 보냈습니다. ARM에서 [kind](https://sourceware.org/gdb/current/onlinedocs/gdb.html/ARM-Breakpoint-Kinds.html) 2는 16비트 Thumb 명령, 3은 32비트 Thumb 명령, 4는 32비트 ARM 명령의 자리입니다. 바이트 수가 아니므로 스텁을 만들 때 3을 3바이트로 읽으면 안 됩니다.

브레이크포인트에 멈춘 뒤 `continue`하면 GDB는 곧바로 달리지 않습니다. 브레이크포인트를 뺀 채 한 명령을 지나가고, 다시 건 다음 달립니다.

```text
[remote] Sending packet: $vCont;s:p1.1#f2
  [remote] Packet received: T05thread:p01.01;
[remote] Sending packet: $Z0,80000a8,3#a6
[remote] Packet received: OK
[remote] Sending packet: $vCont;c:p1.-1#0f
```

같은 자리에서 또 멈추지 않으려는 것입니다. 자주 지나는 곳에 걸면 한 번마다 왕복이 여러 번 생기는 이유이기도 합니다. `Z1` 하나가 실제 칩에서 어떤 레지스터 쓰기가 되는지는 [2장](/blog/tools/debugging/embedded/chapter02-jtag-swd-coresight)에서 끝까지 따라갑니다.

### 스레드 — `H`, `T`, `qfThreadInfo`

`Hg`는 이후의 `g`가 볼 스레드를, `Hc`는 `c`가 움직일 스레드를 고릅니다. `T`는 그 스레드가 살아 있는지, `qC`는 지금 스레드가 누구인지 묻습니다. 목록은 `qfThreadInfo`로 시작해 `qsThreadInfo`로 이어 받고, 답이 `l`(소문자 L)이면 끝입니다. ID는 `p프로세스.스레드`이고 16진수입니다. QEMU는 CPU 하나를 스레드 하나로 보여 줍니다. 그래서 `info threads`에 RTOS의 태스크가 나오지 않아도 고장이 아닙니다. 태스크를 스레드로 바꿔 주는 것은 스텁의 일이고, [Modern Recipes 10-03](/blog/embedded/modern-recipes/part10-03-gdb-remote-debug#rtos의-태스크를-스레드로)에서 다룹니다.

### 그 밖의 요청

| 패킷 | 하는 일 |
|------|------|
| `qXfer:종류:read:이름:위치,길이` | 큰 자료를 나눠 받음. 답이 `m`으로 시작하면 뒤가 더 있고 `l`이면 끝. 종류는 `features`, `memory-map`, `threads`, `libraries-svr4`, `auxv`, `siginfo` 등 |
| `qRcmd,<16진수>` | GDB의 `monitor`. 문장을 그대로 넘기고, 출력은 `O<16진수>`로 여러 번 돌아옴 |
| `!`, `vRun;…`, `vKill;…` | `target extended-remote`에서 연결을 둔 채 프로그램을 다시 띄우고 끝냄 |
| `D` | `detach` |
| `vFlashErase`, `vFlashWrite`, `vFlashDone` | `load`가 flash에 쓰는 방법. memory map이 flash라고 한 곳에만 씀 |
| `F…` | 거꾸로 **스텁이 GDB에게** 파일 입출력을 부탁함 |

`F`는 semihosting(칩의 `printf`를 디버거가 대신 찍어 주는 기능)에서 볼 수 있습니다. QEMU를 `-semihosting-config enable=on,target=gdb`로 띄웠을 때입니다. 정지 응답이 올 자리에 부탁이 왔고, GDB가 메모리를 읽어 화면에 찍은 다음 "5바이트 썼다"고 답합니다.

```text
[remote] Sending packet: $vCont;c:p1.-1#0f
  [remote] Packet received: Fwrite,2,8000150,5
  [remote] Sending packet: $m8000150,5#2c
  [remote] Packet received: 626f6f740a
boot
  [remote] Sending packet: $F5#7b
```

OpenOCD는 기본으로 자기 화면에 찍고, `arm semihosting_fileio enable`을 주면 이 방법을 씁니다.

## 스텁을 직접 만든다면

FPGA의 소프트코어나 새 시뮬레이터에 GDB를 붙이려면 스텁이 필요합니다. 매뉴얼이 정한 최소는 `?`, `g`/`G`, `m`/`M`이고, 스레드가 하나면 실행 제어는 `c`와 `s`로 됩니다. 나머지는 모르면 **빈 응답**을 합니다. 그러면 GDB는 다른 방법을 찾거나, 할 수 없다고 알려 줍니다. `stub.py`가 그 최소에 두 가지만 더한 것입니다.

| 더한 것 | 없으면 |
|------|------|
| `qXfer:features:read` | GDB가 옛 ARM의 레지스터 배치로 읽어 `Truncated register 16 in remote 'g' packet`으로 끝남 |
| `Z1`과 `qXfer:memory-map:read` | flash의 브레이크포인트가 조용히 지나감 |

이 실험에서 얻는 규칙은 하나입니다. **하지 못한 일에 `OK`라고 답하지 않습니다.** flash에 온 `M`이라면 `E`로 답하는 편이 낫습니다. `write()`가 flash에서 `ValueError`를 내게 고치고 처음의 실험을 다시 하면, `continue`가 달리지 않고 이렇게 끝납니다.

```text
Warning:
Cannot insert breakpoint 1.
Cannot access memory at address 0x8000004
```

직접 만들 때 자주 빠뜨리는 것이 이스케이프입니다. 바이트를 그대로 싣는 패킷(`X`, `x`, `qXfer`의 답)에서는 `#`, `$`, `}`가 `}` 다음에 0x20과 XOR한 값으로 옵니다. 0x7d는 `7d 5d`, 0x23은 `7d 03`입니다. 스텁이 보내는 답에서는 `*`도 바꿔야 합니다. 체크섬은 바꾼 **뒤의** 바이트로 셉니다.

`*`가 특별한 이유는 RLE(Run-Length Encoding) 때문입니다. 답에서 같은 글자가 이어지면 `글자*개수`로 줄일 수 있습니다. 개수에는 29를 더해 글자로 적습니다. `0* `는 공백이 32이므로 `0`을 3개 더 붙인 `0000`입니다. GDB의 로그는 이미 푼 것을 보여 주므로 선을 직접 떠야 보입니다. gdbserver가 AArch64의 `$g#67`에 답한 실제 바이트를 풀어 봅니다.

```python title="rle.py"
"""rle.py: check the checksum of one reply, then undo the run-length encoding."""
import re

wire = "$0*}0*}0*}0*}0*}0*'50fcf*\"ff0* c092fdf7f* 0*\"10*}0*}0*}0*}0*}0*}0*}0*}0*}0*}0*s7f0**7f0*>#25"
body, given = wire[1:].rsplit("#", 1)
assert sum(body.encode()) % 256 == int(given, 16)             # over the bytes as sent
plain = re.sub(r"(.)\*(.)", lambda m: m[1] * (1 + ord(m[2]) - 29), body)
print(len(body), "characters on the wire,", len(plain) // 2, "bytes of registers")
```

```text
88 characters on the wire, 820 bytes of registers
```

스텁은 RLE를 쓰지 않아도 됩니다. 쓴다면 개수 글자가 `#`이나 `$`가 되는 6개와 7개, 126을 넘는 값은 피합니다.

## 보안

RSP에는 비밀번호가 없습니다. 포트에 닿는 사람은 메모리를 읽고 쓰고 코어를 멈출 수 있고, `monitor`로 스텁의 명령까지 씁니다.

> ⚠️ QEMU의 `-s`와 `gdbserver --multi :2345`는 둘 다 *모든 인터페이스*에서 접속을 받았습니다(`lsof`, `ss`로 확인).

QEMU는 `-gdb tcp:127.0.0.1:1234`로 띄우면 자기 PC에서만 받습니다. gdbserver는 주소를 적어도 무시하므로 [SSH로 잇습니다](/blog/tools/debugging/gdb-lldb/chapter08-remote-debugging#네트워크로-연결할-때). OpenOCD의 GDB 포트는 3333부터입니다.

## 증상에서 시작하기

| 화면 | 로그에서 볼 것 | 그러면 |
|------|------|------|
| `break`가 그냥 지나감 | `continue` 직후에 `Z1`이 있는지, `Z0`이나 `M`인지 | flash인데 `Z1`이 아니면 `hbreak`. 그래도 안 멈추면 그곳을 지나지 않거나 ELF가 다른 것([GDB and LLDB 8장](/blog/tools/debugging/gdb-lldb/chapter08-remote-debugging#breakpoint를-그냥-지나칠-때)) |
| `Cannot insert hardware breakpoint` | `Z1`의 답이 `E`인지 비었는지 | `E`면 비교기가 모자라거나 칩이 거절. 스텁의 화면을 봄. 비었으면 스텁이 지원하지 않음 |
| `Cannot access memory` | `m` 요청이 있는지, 답이 `E`인지 | 요청이 없으면 `info mem`. `E`면 주소, 전원, 클록 |
| `continue`가 돌아오지 않음 | `c`나 `vCont;c`가 마지막인지 | 정상일 수 있음. Ctrl-C에 `S02`나 `T02`가 오면 스텁은 살아 있고, 멈출 조건이 안 생긴 것 |
| Ctrl-C에도 답이 없음 | `0x03` 뒤로 아무것도 없음 | 스텁이나 프로브가 멈춤. 스텁의 화면을 봄 |
| `load` 뒤에도 옛 펌웨어 | `vFlashErase`가 있는지, `M`이나 `X`뿐인지 | 뒤쪽이면 memory map이 없음. `compare-sections`로 확인 |
| `catch fork`, 스레드 목록이 안 됨 | `qSupported`의 답 | 이름이 없으면 GDB의 설정이 아니라 스텁의 범위 |

네 번째 줄에는 함정이 하나 있습니다. `watch counter`를 걸고 기다려도 안 멈출 때, 컴파일러가 그 변수에 접근하지 않게 만들었을 수 있습니다. 예제 펌웨어의 `for (;;) { counter++; }`는 `-O1`에서 제자리 분기 한 명령(`e7fe`)이 됐습니다. `objdump`로 그 반복에 읽기나 쓰기가 있는지 봅니다.

## 실험 코드

<details>
<summary><code>stub.py</code> — 장난감 Cortex-M과 GDB 스텁</summary>

```python title="stub.py"
"""stub.py: a GDB stub in front of a toy Cortex-M that knows four instructions."""
import os, select, socket, struct, sys

PORT = 3334
FLASH, RAM = 0x08000000, 0x20000000
LACK = os.environ.get("LACK", "").split(",")      # features to switch off
CODE = struct.pack("<4H", 0x2000, 0x3001, 0x6008, 0xE7FC)  # movs, adds, str, b

XML = {"target.xml": """<?xml version="1.0"?><!DOCTYPE target SYSTEM "gdb-target.dtd">
<target><architecture>arm</architecture><feature name="org.gnu.gdb.arm.m-profile">"""
       + "".join(f'<reg name="{n}" bitsize="32"/>' for n in
                 [f"r{i}" for i in range(13)] + ["sp", "lr", "pc", "xpsr"])
       + "</feature></target>",
       "map": f"""<?xml version="1.0"?><!DOCTYPE memory-map PUBLIC
"+//IDN gnu.org//DTD GDB Memory Map V1.0//EN" "http://sourceware.org/gdb/gdb-memory-map.dtd">
<memory-map><memory type="flash" start="{FLASH:#x}" length="0x400">
<property name="blocksize">0x400</property></memory>
<memory type="ram" start="{RAM:#x}" length="0x400"/></memory-map>"""}


class Chip:
    def __init__(self):
        self.mem = {FLASH: bytearray(CODE.ljust(0x400, b"\xff")), RAM: bytearray(0x400)}
        self.reg = [0] * 17
        self.reg[1], self.reg[13], self.reg[15], self.reg[16] = RAM, RAM + 0x400, FLASH, 1 << 24
        self.comparators = set()                  # hardware breakpoints, two at most

    def find(self, addr, size):
        for base, data in self.mem.items():
            if base <= addr and addr + size <= base + len(data):
                return data, addr - base
        raise ValueError("nothing at this address")

    def read(self, addr, size):
        data, at = self.find(addr, size)
        return bytes(data[at:at + size])

    def write(self, addr, new):
        data, at = self.find(addr, len(new))
        if data is not self.mem[FLASH]:           # a plain write does not program flash
            data[at:at + len(new)] = new

    def step(self):
        r, pc = self.reg, self.reg[15]
        op = struct.unpack("<H", self.read(pc, 2))[0]
        if op >> 8 == 0xBE:                       # bkpt: stay here and stop
            return False
        r[15] = pc + 2
        if op == 0x2000: r[0] = 0
        elif op == 0x3001: r[0] = (r[0] + 1) & 0xFFFFFFFF
        elif op == 0x6008: self.write(r[1], struct.pack("<I", r[0]))
        elif op == 0xE7FC: r[15] = pc - 4
        else: raise SystemExit(f"unknown instruction {op:#06x} at {pc:#x}")
        return True

    def run(self, stop_asked):
        while self.step():
            if self.reg[15] in self.comparators: return "S05"
            if stop_asked(): return "S02"
        return "S05"


def answer(chip, p, stop_asked):
    """One request in, one reply out. An empty reply means "I do not know this request"."""
    if p == "?": return "S05"
    if p == "g": return struct.pack("<17I", *chip.reg).hex()
    if p[0] == "G":
        chip.reg[:] = struct.unpack("<17I", bytes.fromhex(p[1:])); return "OK"
    if p[0] == "m":
        addr, size = (int(x, 16) for x in p[1:].split(","))
        return chip.read(addr, size).hex()
    if p[0] == "M":
        where, data = p[1:].split(":")
        chip.write(int(where.split(",")[0], 16), bytes.fromhex(data)); return "OK"
    if p == "c": return chip.run(stop_asked)
    if p == "s": chip.step(); return "S05"
    if p[:2] in ("Z1", "z1") and "Z1" not in LACK:
        addr = int(p.split(",")[1], 16)
        if p[0] == "z": chip.comparators.discard(addr); return "OK"
        if addr not in chip.comparators and len(chip.comparators) == 2: return "E01"
        chip.comparators.add(addr); return "OK"
    if p.startswith("qSupported"):
        return "PacketSize=400;qXfer:features:read+" + (
            "" if "map" in LACK else ";qXfer:memory-map:read+")
    if p.startswith("qXfer:"):
        _, kind, _, name, span = p.split(":")
        at, size = (int(x, 16) for x in span.split(","))
        text = XML["map" if kind == "memory-map" else name]
        return ("m" if at + size < len(text) else "l") + text[at:at + size]
    return ""


def serve(conn, chip):
    buf = b""
    def stop_asked():                             # Ctrl-C arrives as one bare byte, 0x03
        return bool(select.select([conn], [], [], 0)[0]) and conn.recv(1, socket.MSG_PEEK) == b"\x03"
    while data := conn.recv(4096):
        buf += data
        while buf:
            if buf[:1] != b"$":                   # "+", or a late 0x03
                buf = buf[1:]; continue
            end = buf.find(b"#")
            if end < 0 or len(buf) < end + 3: break
            body, given, buf = buf[1:end], int(buf[end + 1:end + 3], 16), buf[end + 3:]
            if sum(body) % 256 != given:
                conn.sendall(b"-"); continue
            conn.sendall(b"+")
            text = body.decode("latin-1")
            try: reply = answer(chip, text, stop_asked)
            except ValueError: reply = "E14"
            print(f"-> {text[:60]:<34} <- {reply[:60] or '(empty)'}", flush=True)
            raw = reply.encode("latin-1")
            conn.sendall(b"$" + raw + b"#%02x" % (sum(raw) % 256))


with socket.create_server(("127.0.0.1", PORT)) as server:
    print(f"port {PORT}, without: {LACK}", flush=True)
    conn, _ = server.accept()
    with conn: serve(conn, Chip())
```

</details>

`LACK`에 `map`이나 `Z1`을 쉼표로 이어 주면 그 기능이 빠집니다. 포트는 자기 PC에서만 열립니다. GDB에서 `quit`하면 스텁도 끝납니다.

## 정리

- `Breakpoint 1 at ...`은 GDB의 목록에 적혔다는 뜻입니다. flash에 걸었다면 `continue` 직후 `Z1`이 나가고 `OK`를 받았는지 봅니다. 예외는 flash의 코드를 직접 고쳐 쓰는 스텁이고, [4장](/blog/tools/debugging/embedded/chapter04-jlink)의 J-Link가 그렇습니다.
- `OK`를 받고도 안 되는 일이 있습니다. flash에 쓴 `bkpt`가 그랬고, 0으로 채워 온 OpenOCD의 읽기도 그렇습니다.
- `qSupported`의 답에 `qXfer:memory-map:read+`가 있는지 한 번 봐 두면 브레이크포인트와 `load`의 문제가 함께 풀립니다.
- `E`를 받았다면 이유는 GDB가 아니라 스텁의 화면에 있습니다.

## 다음 장 예고

`Z1`에 `OK`라고 답하려면 스텁은 칩의 비교기에 주소를 써야 합니다. [2장: JTAG·SWD·CoreSight](/blog/tools/debugging/embedded/chapter02-jtag-swd-coresight)는 그 쓰기가 두 가닥의 선을 지나 칩 안까지 가는 길을 따라갑니다.

## 관련 항목

- [Ch 3: OpenOCD](/blog/tools/debugging/embedded/chapter03-openocd) — flash bank를 등록하는 설정과 굽기
- [GDB and LLDB Ch 8: 원격 디버깅](/blog/tools/debugging/gdb-lldb/chapter08-remote-debugging) — 연결하는 절차와 PC 쪽 파일이 틀렸을 때
- [Modern Recipes 10-03: GDB로 원격 디버깅](/blog/embedded/modern-recipes/part10-03-gdb-remote-debug) — 보드에 붙여 버그 하나를 잡는 과정
- [GDB 매뉴얼 부록 E: Remote Serial Protocol](https://sourceware.org/gdb/current/onlinedocs/gdb.html/Remote-Protocol.html) — 패킷 전체. memory map의 형식은 E.17
