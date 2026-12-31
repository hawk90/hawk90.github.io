---
title: "J-Link 도구 체인 분석 — JLinkExe·RTT·GDB Server 활용"
slug: "tools/debugging/embedded/chapter04-jlink"
date: 2026-05-26T09:04:00
description: "J-Link로 GDB 연결, flash 굽기, RTT 로그, CI 자동 테스트를 할 때 어떤 도구를 쓰는지 정리하고, 테스트 결과를 종료 코드로 돌려주는 펌웨어를 QEMU에서 확인합니다."
tags: [jlink, segger, embedded, rtt]
series: "Embedded Debugging"
seriesOrder: 4
draft: false
topics: ["tools", "tools/debugging"]
---

J-Link는 SEGGER의 디버그 프로브와 그 소프트웨어 도구 체인입니다. [3장의 OpenOCD](/blog/tools/debugging/embedded/chapter03-openocd)가 *공개 소스의 Tcl 데몬*이라면, J-Link는 프로브·DLL·GDB Server·Commander·RTT 도구를 한 벤더가 함께 만든 묶음입니다.

도구가 여러 개라 처음에는 무엇을 실행해야 하는지부터 헷갈립니다. 이 장은 하려는 일을 기준으로 도구를 고릅니다. GDB로 디버깅하기, 스크립트로 굽기, 로그 보기, CI에서 자동으로 시험하기 순서입니다.

![J-Link 도구 연결 구조 — GDB는 GDB Server에, RTT Client는 이미 열린 연결에 붙고, GDB Server·Commander·J-Run·RTT Viewer는 프로브에 직접 연결한다](/images/blog/tools/diagrams/jlink-toolchain.svg)

파란 상자는 프로브에 직접 연결하는 도구입니다. RTT Client는 스스로 연결하지 않고 다른 도구가 열어 둔 연결에 얹힙니다. 그림에는 Commander에 붙은 모습을 그렸지만 GDB Server에도 붙습니다.

:::tldr
GDB를 붙일 때는 J-Link GDB Server(기본 포트 2331), 스크립트로 굽고 확인할 때는 J-Link Commander, 로그를 볼 때는 RTT Viewer, CI에서 테스트할 때는 J-Run을 씁니다. J-Run은 펌웨어가 출력한 `*STOP*<숫자>`를 종료 코드로 돌려주므로 로그를 `grep`하지 않아도 됩니다.
:::

## 이 장의 근거와 한계

J-Link 소프트웨어는 SEGGER의 사용 약관에 동의해야 내려받을 수 있고, 이 장을 쓴 환경에는 J-Link 프로브와 보드도 없습니다. 그래서 **J-Link 명령은 하나도 실행하지 않았습니다.** 명령 이름·옵션·기본값은 2026-12에 확인한 아래 SEGGER 문서에서 가져왔습니다. 직접 실행한 것은 펌웨어 쪽입니다. RTT를 쓰는 테스트 펌웨어를 QEMU 11.2.0의 STM32F405 보드(`netduinoplus2`)에서 돌렸습니다. 예제 명령의 보드는 STM32F407이지만, 두 칩은 flash 시작 주소 0x08000000과 SRAM 시작 주소 0x20000000이 같습니다.

| 문서 | 다루는 것 |
|------|-----------|
| [J-Link GDB Server](https://kb.segger.com/J-Link_GDB_Server) | 명령줄 옵션, monitor 명령, 포트 |
| [J-Link Commander](https://kb.segger.com/J-Link_Commander) | Commander 명령과 batch 옵션 |
| [J-Run](https://kb.segger.com/J-Run) | 자동 테스트 실행과 종료 코드 |
| [RTT](https://kb.segger.com/RTT) | control block 검색, 버퍼 모드, Telnet 채널 |
| [RTT Viewer](https://kb.segger.com/J-Link_RTT_Viewer), [RTT Client](https://kb.segger.com/J-Link_RTT_Client) | 호스트 쪽 로그 도구 |
| [Unlimited Flash Breakpoints](https://www.segger.com/products/debug-probes/j-link/technology/flash-breakpoints/) | flash BP 동작과 라이선스 |

## 설치와 프로브 선택

```bash
# macOS (Homebrew cask)
brew install --cask segger-jlink
```

2026-11에 `brew info --cask segger-jlink`가 보여 준 cask는 `segger-jlink (Segger J-Link Command Line Tools): 9.94`였습니다. 이 cask로 설치하면 SEGGER 약관에 동의한 것으로 처리되므로 먼저 약관을 읽습니다. Linux는 SEGGER 다운로드 페이지에서 약관에 동의하고 패키지를 받습니다.

모델마다 지원 인터페이스·trace 캡처·Ethernet·포함 소프트웨어 라이선스가 다릅니다. [J-Link 제품 목록](https://www.segger.com/products/debug-probes/j-link/)에서 확인합니다. 뒤에서 볼 flash BP와 Ozone의 라이선스가 모델에 따라 갈리므로, 그 기능이 필요한지 먼저 정하고 모델을 고릅니다.

## GDB로 디버깅하기 — J-Link GDB Server

GDB Server는 GDB와 프로브 사이에서 명령을 옮기는 데몬입니다. SWD로 연결된 STM32F407 보드라면 다음처럼 띄웁니다.

```bash
JLinkGDBServer -device STM32F407VG -if SWD -endian little -speed 4000 \
  -strict -LocalhostOnly 1
```

화면 없이 명령줄로만 도는 CL 버전에서는 `-device`, `-if`, `-endian`, `-speed`를 꼭 줘야 합니다. 이 명령에서 빠뜨리기 쉬운 옵션이 셋 있습니다.

- **`-if SWD`:** 기본값이 JTAG입니다. 다른 값으로 FINE, 2-wire-JTAG-PIC32도 있습니다. SWD만 뽑아 둔 보드에서 이 옵션을 빼면 연결되지 않습니다.
- **`-LocalhostOnly 1`:** Linux와 macOS에서는 기본적으로 *모든 주소*에서 접속을 받습니다. 같은 네트워크의 누구나 타깃 메모리를 읽고 쓸 수 있다는 뜻입니다. 이유는 [1장](/blog/tools/debugging/embedded/chapter01-rsp-protocol)의 보안 절에서 다뤘습니다.
- **`-strict`:** 장치 이름이 없거나 틀리면 종료합니다. 이 옵션이 없으면 Linux와 macOS에서는 이름을 "Unspecified"로 두고 그대로 진행합니다.

`-device`에는 SEGGER [Supported Devices](https://www.segger.com/supported-devices/jlink/) 목록에 있는 이름을 씁니다. 이 이름이 flash 알고리즘과 RAM 영역을 정하고, 뒤에서 볼 RTT 자동 검색도 이 RAM 영역을 씁니다. `Cortex-M4`처럼 코어 이름만 적으면 이런 정보를 알 수 없습니다.

기본 포트는 다음과 같습니다. GDB Server를 여러 개 띄울 때는 앞의 셋을 서버마다 다르게 지정해야 하고, RTT도 쓴다면 `-RTTTelnetPort`까지 나눕니다.

| 옵션 | 기본값 | 용도 |
|------|--------|------|
| `-port` | 2331 | GDB RSP |
| `-swoport` | 2332 | SWO raw 출력 |
| `-telnetport` | 2333 | printf 출력(semihosting, 해석된 SWO) |
| `-RTTTelnetPort` | 19021 | RTT Telnet 채널 |

semihosting은 펌웨어가 디버거를 통해 PC의 화면이나 파일을 쓰는 방식입니다. [6장](/blog/tools/debugging/embedded/chapter06-trace)에서 다룹니다.

아래는 필요할 때만 더하는 옵션입니다. CI에서 GDB 스크립트를 한 번 돌리고 끝낼 때는 `-singlerun`, 태스크마다 스택을 볼 때는 `-rtos`, 구운 내용까지 비교할 때는 `-vd`를 봅니다.

| 옵션 | 의미 (문서 기준) |
|------|------|
| `-speed <kHz>` | 초기 속도. `adaptive`, `auto` 또는 kHz 정수 |
| `-rtos <file>` | RTOS 플러그인. embOS와 FreeRTOS 플러그인이 `GDBServer` 디렉터리에 기본 포함 |
| `-singlerun` / `-s` | 모든 클라이언트가 끊기면 종료, 타깃 연결 실패 시 즉시 종료 |
| `-noreset` | 연결할 때 리셋하지 않고 CPU만 멈춤. [멈춘 보드에서 로그를 꺼낼 때](#멈춘-보드에서-로그-꺼내기) 씀 |
| `-vd` / `-novd` | 다운로드한 데이터 검증 켜기 / 끄기(기본) |
| `-ir` / `-noir` | 시작 시 CPU 레지스터 초기화 / 하지 않음 |
| `-jlinkscriptfile <f>` | J-Link script 파일 |
| `-timeout <ms>` | 타깃 연결 대기. GUI 버전 5초, CL 버전 0 |

### GDB 연결

SEGGER 문서에 실린 GDB 세션 예입니다.

```text
(gdb) file C:/temp/Blinky.elf
Reading symbols from C:/temp/Blinky.elf...done.
(gdb) target remote localhost:2331
Remote debugging using localhost:2331
0x00000000 in ?? ()
(gdb) monitor reset
Resetting target
(gdb) load
Loading section .isr_vector, size 0x188 lma 0x8000000
Loading section .text, size 0x568 lma 0x8000188
Loading section .init_array, size 0x8 lma 0x80006f0
Loading section .fini_array, size 0x4 lma 0x80006f8
Loading section .data, size 0x428 lma 0x80006fc
Start address 0x8000485, load size 2852
Transfer rate: 146 KB/sec, 570 bytes/write.
(gdb) break main
Breakpoint 1 at 0x800037a: file Src\main.c, line 38.
```

`.data` 줄에서 lma(Load Memory Address, 굽는 주소)가 flash(0x80006fc)인 점을 봅니다. `.data`는 실행 중에는 RAM에 있는 변수인데 초깃값은 flash에 굽습니다. 이 구분은 [5장](/blog/tools/debugging/embedded/chapter05-elf-map)에서 다룹니다.

GDB 안에서 `monitor`를 앞에 붙이면 GDB Server의 명령을 부릅니다. flash 지우기(`flash erase`), semihosting 설정, SWO 설정, 디버그 포트 레지스터 읽기(`ReadDP`)까지 있고, 전체 목록은 [GDB Server 문서](https://kb.segger.com/J-Link_GDB_Server)에 있습니다. 자주 쓰는 것은 다음과 같습니다. `#` 뒤는 설명이므로 입력하지 않습니다. `monitor` 뒤에 적은 글은 모두 GDB Server로 갑니다.

```text
(gdb) monitor reset                         # reset the target
(gdb) monitor halt                          # stop the CPU
(gdb) monitor go                            # let it run
(gdb) monitor regs                          # show CPU registers
(gdb) monitor memU32 0x20000000             # read one 32-bit word
(gdb) monitor exec SetRTTAddr 0x20000000    # pass a J-Link command string
```

`monitor exec`는 J-Link *command string*을 넘기는 통로입니다. 위 `SetRTTAddr`는 RTT 문서에 나오는 command string입니다. Commander의 명령 집합과 GDB Server의 monitor 명령은 서로 다른 목록이므로, Commander 명령이 monitor에서 그대로 된다고 가정하지 않습니다.

## 스크립트로 굽기 — J-Link Commander

J-Link Commander(Linux·macOS 실행 파일 `JLinkExe`)는 프로브를 직접 다루는 대화형 셸입니다. OpenOCD의 telnet 4444와 비슷한 자리지만 Tcl이 아니라 자체 명령 언어입니다. 자주 쓰는 명령을 골랐습니다. 괄호는 짧은 이름입니다.

| 명령 | 동작 |
|------|------|
| `Device <name>` | 연결할 장치 선택 |
| `SelectInterface` (`SI`) | 인터페이스 선택 (SWD/JTAG) |
| `Speed` | 인터페이스 속도 |
| `Connect` (`Con`) | 타깃 연결 |
| `Reset` (`R`) / `Halt` (`H`) / `Go` (`G`) | 리셋·정지·실행 |
| `Regs` / `RReg` / `WReg` | 레지스터 전체 표시·읽기·쓰기 |
| `Mem32` / `Write4` (`W4`) | 32비트 메모리 읽기·쓰기 |
| `Erase` / `LoadFile` / `VerifyBin` / `SaveBin` | flash 지우기·쓰기·raw binary 비교·덤프 |
| `ExitOnError` (`EoE`) / `Exit` | 오류 시 종료 / 종료 |

자동화할 때는 명령을 한 줄씩 적은 파일을 넘깁니다. 아래는 굽고 확인한 뒤 실행하는 파일입니다.

```text title="flash.jlink"
ExitOnError 1
r
h
loadfile firmware.bin 0x08000000
verifybin firmware.bin 0x08000000
r
g
exit
```

```bash
JLinkExe -device STM32F407VG -if SWD -speed 4000 -AutoConnect 1 -NoGui 1 \
  -CommandFile flash.jlink
```

이 명령은 칩에 있던 펌웨어를 덮어씁니다. 첫 줄의 `ExitOnError 1`은 오류가 나면 Commander를 끝내게 합니다. 문서에 기본값이 적혀 있지 않으므로 항상 넣습니다. [릴리스 노트](https://www.segger.com/downloads/jlink/ReleaseNotes_JLink.html)에 따르면 V9.32 전에는 이 설정을 켜도 굽기 오류에서 멈추지 않는 경우가 있었습니다. 프로브를 여러 개 꽂았다면 `-USB <SerialNo>`로 하나를 고릅니다.

### BIN과 ELF를 섞지 않기

`loadfile`은 `.bin`, `.elf`, `.hex`, `.srec`을 모두 받고, 기본으로 쓴 내용을 검증합니다. 그래도 위 파일에서 `verifybin`을 따로 부르는 것은, 굽기가 끝난 뒤 타깃 메모리를 한 번 더 읽어 파일과 비교하기 위해서입니다. ELF와 HEX에는 주소가 들어 있지만 BIN에는 없으므로 주소를 꼭 적습니다. **BIN의 주소를 빼면 0x0으로 가정합니다.**

`verifybin`은 이름대로 BIN 파일을 비교하는 명령입니다. ELF에는 flash에 굽지 않는 헤더와 심볼도 들어 있으므로 넘기지 않습니다. 또 이 명령은 메모리를 읽어 비교하기만 하고 flash 인터페이스를 초기화하지 않습니다. 외부 QSPI flash라면 `loadfile`이 성공한 직후에도 `verifybin`은 실패할 수 있습니다.

빌드 스크립트에서 파일을 바꿔 넘기는 실수를 막으려면 명령 파일을 만들 때 검사합니다. 다음은 ELF가 들어오면 거부하고, BIN이면 위의 `flash.jlink`를 출력하는 스크립트입니다.

```js title="jlink-plan.mjs"
import { readFileSync } from 'node:fs';

const ELF_MAGIC = Buffer.from([0x7f, 0x45, 0x4c, 0x46]); // "\x7fELF"
const [file, addr] = process.argv.slice(2);

const head = readFileSync(file).subarray(0, 4);
if (!/^0x[0-9a-f]+$/i.test(addr ?? '')) throw new Error('usage: jlink-plan.mjs <file.bin> <0xADDR>');
if (head.length < 4 || head.equals(ELF_MAGIC)) throw new Error(`${file} is not a raw binary`);

console.log(['ExitOnError 1', 'r', 'h', `loadfile ${file} ${addr}`,
  `verifybin ${file} ${addr}`, 'r', 'g', 'exit'].join('\n'));
```

```bash
node jlink-plan.mjs firmware.bin 0x08000000 > flash.jlink &&
  JLinkExe -device STM32F407VG -if SWD -speed 4000 -AutoConnect 1 -NoGui 1 \
    -CommandFile flash.jlink
```

`&&`로 묶는 이유가 있습니다. 검사에 실패해도 셸은 `flash.jlink`를 빈 파일로 만들어 두므로, 묶지 않으면 Commander가 그 빈 파일을 받습니다.

Node 24에서 BIN을 넘기면 위의 8줄이 나오고, ELF를 넘기면 `is not a raw binary` 오류로 끝나는 것을 확인했습니다. 주소가 그 칩에 맞는지, 벡터 테이블이 올바른지는 검사하지 않습니다.

## 로그 보기 — RTT

RTT(Real-Time Transfer)는 펌웨어가 RAM의 버퍼에 로그를 쓰면 프로브가 CPU를 멈추지 않고 읽어 가는 방식입니다. 펌웨어에는 `SEGGER_RTT.c`와 `SEGGER_RTT.h`를 넣고 다음처럼 부릅니다.

```c
#include "SEGGER_RTT.h"

static char ch1_buf[1024];

// Channel 0 is ready to use.
SEGGER_RTT_printf(0, "tick=%u\n", HAL_GetTick());

// Every other channel needs a buffer first.
SEGGER_RTT_ConfigUpBuffer(1, "Sensor", ch1_buf, sizeof ch1_buf,
                          SEGGER_RTT_MODE_NO_BLOCK_SKIP);
SEGGER_RTT_Write(1, sensor_data, 256);
```

자동으로 준비되는 것은 채널 0뿐입니다. 채널 1에 버퍼를 등록하지 않고 쓰면 오류가 나지 않아서 알아채기 어렵습니다. QEMU에서 등록을 빼고 돌리자 `SEGGER_RTT_Write`는 256을 돌려줬지만 버퍼 주소와 크기는 0이었습니다. 성공한 것처럼 보이지만 호스트가 읽을 데이터가 없습니다.

버퍼 구조와 가득 찼을 때의 동작, UART와의 비교는 [6장](/blog/tools/debugging/embedded/chapter06-trace)에 있습니다. 여기서는 J-Link 쪽에서 로그가 안 보일 때 확인할 것을 봅니다.

### 어떤 도구로 볼까

- **RTT Viewer(GUI):** 두 가지로 연결합니다. *stand-alone*은 프로브에 직접 연결하므로 이것만 띄우면 됩니다. *attach mode*는 디버거가 이미 연 J-Link 연결에 얹힙니다. GDB로 디버깅하면서 로그를 볼 때 씁니다.
- **RTT Client(명령줄):** 스스로 연결을 열지 않습니다. Commander나 GDB Server가 연결을 열어 둔 상태에서 써야 하고, 채널 0만 지원합니다.
- **Telnet:** J-Link 연결이 살아 있는 동안 localhost:19021에 서버가 열립니다. 스크립트에서 로그를 읽을 때 편합니다.

### 로그가 안 나오면 control block부터

control block은 타깃 RAM에 있는 RTT 버퍼의 목록입니다. J-Link는 이것을 찾아야 로그를 읽을 수 있고, 다음 순서로 찾습니다.

1. 벡터 테이블의 오프셋 0x20에 적힌 주소를 봅니다. RTT용 주소라는 표시로 실제 주소에 2를 더해 적어 둡니다.
2. 없으면 `-device` 이름으로 아는 RAM 영역에서 `SEGGER RTT`라는 문자열을 검색합니다.

많은 칩에서 RAM의 일부만 검색 대상이고, 큰 RAM에서는 검색에 30초 넘게 걸릴 수 있습니다. control block이 검색 영역 밖에 있으면 로그가 아예 나오지 않습니다. 이때는 ELF에서 주소를 찾아 직접 알려 줍니다.

```bash
arm-none-eabi-nm firmware.elf | grep _SEGGER_RTT
# 20000000 B _SEGGER_RTT
```

```text
(gdb) monitor exec SetRTTAddr 0x20000000
```

범위로 알려 주려면 `SetRTTSearchRanges`를 씁니다. 매번 지정하기 번거로우면 1번 방법을 쓰도록 벡터 테이블에 주소를 넣습니다. Cortex-M4의 오프셋 0x20은 예약된 자리입니다. 다음은 [5장](/blog/tools/debugging/embedded/chapter05-elf-map)의 `startup.c`에서 벡터 테이블을 바꾼 예입니다. `_SEGGER_RTT`를 알 수 있도록 파일 맨 위에 `#include "SEGGER_RTT.h"`도 넣습니다.

```c
__attribute__((section(".isr_vector"), used))
const void *const g_vectors[16] = {
    &_estack, Reset_Handler, Default_Handler, HardFault_Handler,
    0, 0, 0, 0,
    (const char *)&_SEGGER_RTT + 2,   /* offset 0x20: control block address + 2 */
};
```

이 코드를 빌드한 ELF에서 0x08000020의 값이 `0x20000002`인 것을 확인했습니다. 이 자리를 이미 쓰는 칩도 있습니다. NXP의 Master Boot Image 형식은 오프셋 0x20에 이미지 길이를 적습니다. 칩의 부팅 문서를 먼저 봅니다.

### 멈춘 보드에서 로그 꺼내기

펌웨어가 멈춰 버린 뒤에도 RTT 버퍼는 RAM에 남아 있습니다. 전원을 끄면 지워지고, 리셋하면 시작 코드가 그 자리를 다시 초기화합니다. 그래서 **리셋하지 않고 붙어** RAM부터 저장합니다. GDB Server의 `-noreset`은 연결할 때 리셋하지 않고 CPU만 멈춥니다([문서](https://kb.segger.com/J-Link_GDB_Server)의 `-noreset` 항목).

```bash
JLinkGDBServer -device STM32F407VG -if SWD -endian little -speed 4000 \
  -strict -LocalhostOnly 1 -noreset
```

다른 터미널에서 GDB로 붙어 STM32F407의 SRAM 128 KB를 파일로 저장합니다. 앞의 GDB 예에 있던 `monitor reset`과 `load`는 부르지 않습니다.

```bash
arm-none-eabi-gdb -batch -ex 'target remote localhost:2331' \
  -ex 'dump binary memory ram.bin 0x20000000 0x20020000' firmware.elf
```

Commander의 `savebin ram.bin 0x20000000 0x20000`도 같은 범위를 저장합니다. 다만 Commander 문서에서는 연결할 때 리셋하지 않게 하는 옵션을 찾지 못했습니다. 앞의 `flash.jlink`는 `r`로 리셋부터 하므로 여기에는 쓰지 않습니다.

다음 스크립트는 그 파일에서 control block을 찾아 아직 읽지 않은 로그를 출력합니다. J-Link가 하는 2번 검색과 같은 일입니다. 32비트 little-endian 타깃과 RTT V8.58.0의 구조를 기준으로 합니다.

```python title="rtt_dump.py"
"""Print what is left in RTT up-buffer 0 of a RAM dump."""
import struct
import sys

path, base = sys.argv[1], int(sys.argv[2], 0)
ram = open(path, "rb").read()

cb = ram.find(b"SEGGER RTT\0")
if cb < 0:
    sys.exit("no RTT control block in this range")
max_up, max_down = struct.unpack_from("<2i", ram, cb + 16)
# SEGGER_RTT_BUFFER_UP: sName, pBuffer, SizeOfBuffer, WrOff, RdOff, Flags
_, buf, size, wr, rd, _ = struct.unpack_from("<6I", ram, cb + 24)
print(f"control block 0x{base + cb:08x}, up {max_up}, down {max_down}, "
      f"size {size}, WrOff {wr}, RdOff {rd}")
data = ram[buf - base:buf - base + size]
unread = data[rd:wr] if wr >= rd else data[rd:] + data[:wr]
print(unread.decode("utf-8", "replace"), end="")
```

```bash
python3 rtt_dump.py ram.bin 0x20000000
```

`WrOff`는 펌웨어가 다음에 쓸 위치이고 `RdOff`는 호스트가 다음에 읽을 위치입니다. RTT Viewer가 이미 가져간 로그는 `RdOff`를 지나갔으므로 출력되지 않습니다. 또 기본 모드는 버퍼가 차면 *새 로그*를 버립니다. 호스트가 읽지 않던 보드라면 남아 있는 것은 멈추기 직전이 아니라 부팅 뒤 처음 쌓인 로그입니다([6장](/blog/tools/debugging/embedded/chapter06-trace)). 실행 결과는 바로 아래 테스트 펌웨어로 확인합니다.

## CI에서 자동으로 시험하기 — J-Run

J-Run은 ELF를 타깃에 올려 실행하고, 출력을 받고, 테스트가 끝나면 결과를 종료 코드로 돌려주는 도구입니다. 문서의 사용법은 `JRun [options] elf-file`이고, Linux 패키지에는 실행 파일이 `JRunExe`라는 이름으로 들어 있습니다.

| 옵션 | 기본값 | 의미 |
|------|--------|------|
| `--device <str>` | STM32F407IE | 장치 이름 |
| `--if SWD/JTAG` | SWD | 인터페이스 |
| `--speed <khz>` | 4000 | 속도 |
| `--rtt` / `--nortt` | Auto | RTT 강제 켜기 / 끄기 |
| `--semihost` / `--nosemihost` | Auto | semihosting 강제 켜기 / 끄기 |
| `--wexit <str>` | `*STOP*` | 종료 문자열 |
| `--log <file>` | Off | 출력을 파일에도 저장 |
| `--nogui` | Off | 대화 상자를 띄우지 않음 |

### 펌웨어가 결과를 알려 주는 방법

펌웨어가 `*STOP*`을 출력하면 J-Run이 끝납니다. 바로 뒤에 숫자를 붙이면 그 숫자가 종료 코드가 됩니다. semihosting의 종료 호출로도 같은 일을 할 수 있습니다. 다음은 CRC-8 함수를 시험하고 실패 개수를 돌려주는 펌웨어입니다.

```c title="test_main.c"
#include <stdint.h>
#include "SEGGER_RTT.h"

/* CRC-8, polynomial 0x07: the code under test. */
static uint8_t crc8(const uint8_t *p, unsigned n) {
    uint8_t crc = 0;
    while (n--) {
        crc ^= *p++;
        for (int i = 0; i < 8; i++)
            crc = (uint8_t)((crc & 0x80u) ? (crc << 1) ^ CRC_POLY : crc << 1);
    }
    return crc;
}

static int check(const char *name, uint32_t got, uint32_t want) {
    SEGGER_RTT_printf(0, "%s %s: got 0x%x, want 0x%x\n",
                      got == want ? "PASS" : "FAIL", name, got, want);
    return got != want;
}

int main(void) {
    int failures = 0;
    failures += check("empty", crc8((const uint8_t *)"", 0), 0x00);
    failures += check("123456789", crc8((const uint8_t *)"123456789", 9), 0xF4);
    SEGGER_RTT_printf(0, "*STOP*%d\n", failures);  /* J-Run exits with this number */
    for (;;) { }
}
```

`CRC_POLY`는 버그를 흉내 내려고 빌드할 때 정하게 했습니다. 프로브가 없어도 QEMU에서 따라 할 수 있습니다. [5장](/blog/tools/debugging/embedded/chapter05-elf-map)의 `startup.c`와 `fw.ld`, 위의 두 파일, [SEGGER RTT 소스](https://github.com/SEGGERMicro/RTT) V8.58.0을 한 디렉터리에 둡니다.

```bash
# Arm GNU Toolchain 14.2.Rel1; RTT/ is the cloned SEGGERMicro/RTT repository
arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -Os -Wall -DCRC_POLY=0x07u \
  -IRTT/RTT -IRTT/Config startup.c test_main.c \
  RTT/RTT/SEGGER_RTT.c RTT/RTT/SEGGER_RTT_printf.c \
  -nostartfiles --specs=nano.specs -T fw.ld -o test.elf

# Run for one second, save 128 KB of RAM, quit
(sleep 1; echo 'pmemsave 0x20000000 0x20000 ram.bin'; echo quit) |
  qemu-system-arm -M netduinoplus2 -display none -serial null \
    -monitor stdio -kernel test.elf > /dev/null
python3 rtt_dump.py ram.bin 0x20000000
```

올바른 값 0x07로 빌드한 결과입니다.

```text
control block 0x20000000, up 3, down 3, size 1024, WrOff 74, RdOff 0
PASS empty: got 0x0, want 0x0
PASS 123456789: got 0xF4, want 0xF4
*STOP*0
```

틀린 값 0x31로 바꿔 빌드한 결과입니다.

```text
control block 0x20000000, up 3, down 3, size 1024, WrOff 74, RdOff 0
PASS empty: got 0x0, want 0x0
FAIL 123456789: got 0xA2, want 0xF4
*STOP*1
```

J-Run은 이 마지막 줄을 보고 첫 번째 빌드에는 0을, 두 번째 빌드에는 1을 돌려줍니다. 이 부분은 J-Run 문서의 설명이고, 여기서 확인한 것은 펌웨어가 그 형식대로 출력한다는 것까지입니다.

### CI 스크립트

```bash title="hw-test.sh"
timeout 60 JRunExe --device STM32F407VG --if SWD --nogui --log test.log test.elf
status=$?
case $status in
  0)   echo "PASS" ;;
  124) echo "TIMEOUT: firmware never printed *STOP*" ;;
  125|126|127) echo "SETUP ERROR: could not run J-Run" ;;
  255) echo "J-Run error: check the probe and test.log" ;;
  *)   echo "FAIL: $status test(s)" ;;
esac
exit $status
```

여기서 네 가지를 조심합니다.

- **파이프로 넘기지 않습니다.** `JRunExe ... | tee test.log`의 종료 코드는 `tee`의 것이라 테스트가 실패해도 0이 됩니다. 그래서 `--log`를 씁니다.
- **시간제한을 둡니다.** 펌웨어가 HardFault로 멈추면 `*STOP*`이 나오지 않습니다. J-Run의 옵션 표에는 시간제한이 없으므로 `timeout`으로 감쌉니다. `timeout`은 시간이 다 되면 124를 돌려줍니다.
- **큰 숫자를 돌려주지 않습니다.** Linux와 macOS의 셸은 종료 코드의 아래 8비트만 봅니다. 실패가 256개면 0이 되어 통과로 보입니다. 실패가 많을 수 있다면 펌웨어에서 100 정도로 제한합니다. 124~127과 255는 위처럼 다른 뜻으로 쓰이기 때문입니다.
- **J-Run 자체의 오류와 구분합니다.** 프로브 연결 같은 호스트 쪽 오류는 −1이고, 셸에서는 255로 보입니다.

`verifybin`이 성공해도 펌웨어가 부팅한다는 뜻은 아닙니다. 굽기 검증과 이 테스트 결과는 따로 기록합니다.

## Unlimited Flash Breakpoints

브레이크포인트(BP)는 보통 CPU의 하드웨어 BP를 씁니다. 개수가 정해져 있어서, Cortex-M4라면 [2장](/blog/tools/debugging/embedded/chapter02-jtag-swd-coresight)에서 본 FPB(Flash Patch and Breakpoint) 구성에 따라 6개 또는 2개입니다. SEGGER의 이 기능은 하드웨어 BP를 다 쓴 뒤에도 flash에 BP를 더 걸게 해 줍니다.

- J-Link는 하드웨어 BP를 먼저 쓰고, 다 쓰면 flash BP로 넘어갑니다.
- flash BP를 걸거나 풀 때 J-Link 소프트웨어가 *flash sector를 다시 프로그래밍*합니다. 이 작업은 RAM에 올린 전용 코드 모듈이 합니다.
- sector 프로그래밍은 필요할 때만, 대개 타깃 실행을 시작하는 시점에 몰아서 합니다. 같은 sector의 여러 BP는 한 번에 처리하고, 프로그램 메모리 내용은 캐시합니다.
- 하드웨어 BP를 자주, 특히 source-level step 중에 활용하고, 내장 명령어 시뮬레이터로 flash 작업 수를 더 줄입니다.
- FPB가 닿지 않는 외부 메모리(memory-mapped QSPI 등)에도 BP를 걸 수 있습니다. 대부분의 Cortex-M3/M4에서는 외부 메모리에 하드웨어 BP를 걸 수 없습니다.

![J-Link Unlimited Flash Breakpoints 판단 흐름 — 하드웨어 BP를 걸 수 있으면 그것을 쓰고, 다 썼거나 외부 메모리라 걸 수 없으면 flash sector를 다시 프로그래밍하는 flash BP로 넘어간다](/images/blog/tools/diagrams/jlink-unlimited-fbp.svg)

그림에서 볼 곳은 오른쪽 가지입니다. 내부 flash에서는 하드웨어 BP가 다 차야 flash sector를 다시 쓰므로, BP가 적을 때는 flash가 바뀌지 않습니다. 하드웨어 BP를 걸 수 없는 외부 flash라면 BP가 하나뿐이어도 flash BP를 써야 합니다. BP를 많이 걸고 자주 바꾸면 flash의 쓰기 수명을 씁니다. 수명이 짧은 flash라면 쓰지 않는 BP를 지웁니다.

GDB Server에서는 `monitor flash breakpoints = <value>`로 켜고 끕니다. 기본으로 켜져 있고 평가 용도로 쓸 수 있습니다.

라이선스는 *J-Link 한 대마다* 붙고, J-Link BASE보다 상위의 J-Link·J-Trace 모델에는 포함돼 있습니다. [J-Link EDU Mini](https://www.segger.com/products/debug-probes/j-link/models/j-link-edu-mini/) 페이지는 이 기능을 포함한 J-Link 관련 소프트웨어 라이선스가 무료로 들어 있다고 적지만, EDU Mini 자체는 비영리 교육 목적으로만 쓸 수 있습니다.

## 그 밖의 도구와 기능

### Ozone — GUI 디버거

[Ozone](https://www.segger.com/products/development-tools/ozone-j-link-debugger/)은 SEGGER의 GUI 디버거입니다. 상업적으로 쓰려면 SEGGER Commercial-use License가 필요하고, 이 라이선스는 영구입니다. *J-Link PLUS, J-Link Ultra, J-Link Pro, J-Trace PRO*에는 포함돼 있고, 다른 프로브로 상업적으로 쓰려면 따로 사야 합니다.

### J-Trace — 명령 trace

[J-Trace](https://www.segger.com/products/debug-probes/j-trace/)는 실행한 명령의 기록을 실시간으로 받아 오는 *streaming trace probe*입니다. Cortex-M·A·R의 ETM Trace를 지원하고, live code coverage와 live code profiling을 할 수 있습니다. ITM/SWO와 ETM의 차이는 [6장](/blog/tools/debugging/embedded/chapter06-trace)에 정리했습니다.

### Adaptive Clocking

RTCK(타깃이 돌려주는 클록)를 제공하는 JTAG 타깃에서는 그 클록에 맞춰 속도를 조절하는 adaptive clocking을 쓸 수 있습니다. GDB Server에서는 `-speed adaptive`로 켭니다. 타깃이 지원하지 않으면 고정 속도를 씁니다.

### 잠긴 칩

칩의 읽기 보호를 푸는 방법은 칩마다 다릅니다. 3장에서 본 OpenOCD의 `nrf52_recover`는 nRF52의 CTRL-AP로 ERASEALL을 걸어 잠금을 풉니다. J-Link에도 모든 칩에 통하는 unlock 명령은 없습니다.

- **STM32:** 잠긴 칩에 연결하면 Commander와 J-Flash가 [잠금을 풀지 묻습니다](https://kb.segger.com/ST_STM32). 대부분의 경우 승인하면 flash 전체가 지워집니다(mass erase). 이 선택을 저장해 둘 수 있으므로, 다른 사람이 설정한 PC에서는 묻지 않고 지울 수도 있습니다.
- **TI TM4C:** Commander에서 JTAG를 고르고 [`unlock LM3Sxxx`](https://kb.segger.com/TM4C_Security)를 실행합니다.

## OpenOCD와 J-Link 선택

| 상황 | 고를 것 |
|------|---------|
| 칩 설정과 드라이버를 소스로 추적하고 고쳐야 함 | OpenOCD |
| ST-LINK, CMSIS-DAP 등 여러 프로브를 같은 설정으로 씀 | OpenOCD |
| flash에 BP를 많이 걸어야 함 | J-Link (라이선스 포함 모델) |
| CI에서 테스트 결과를 종료 코드로 받아야 함 | J-Link (J-Run) |

굽는 속도로 고르려면 같은 타깃·전원·케이블·인터페이스 속도·flash 영역·이미지·erase/verify 범위에서 직접 비교합니다. 위 SEGGER 예의 `Transfer rate: 146 KB/sec`도 그 환경에서 나온 한 번의 값입니다.

## 정리

- GDB Server는 `-if SWD`, `-LocalhostOnly 1`, `-strict`를 함께 줍니다. 기본값은 JTAG이고 Linux·macOS에서는 모든 주소에서 접속을 받습니다.
- Commander의 `loadfile`은 ELF도 받지만 `verifybin`은 BIN 전용입니다. BIN은 주소를 빼면 0x0으로 갑니다.
- RTT는 채널 0만 바로 쓸 수 있고, 다른 채널은 버퍼를 먼저 등록합니다. 로그가 안 나오면 `nm`으로 `_SEGGER_RTT`의 주소를 찾아 `SetRTTAddr`로 알려 줍니다.
- 멈춘 보드의 RTT 로그는 RAM을 저장해 꺼낼 수 있습니다.
- J-Run은 `*STOP*<숫자>`를 종료 코드로 돌려줍니다. 시간제한을 두고, 파이프로 넘기지 않습니다.
- flash BP는 하드웨어 BP를 다 썼거나 걸 수 없는 곳에서 flash sector를 다시 써서 겁니다. Ozone과 flash BP의 라이선스는 프로브 모델에 따라 다릅니다.

## 다음 장 예고

[Ch 5](/blog/tools/debugging/embedded/chapter05-elf-map)에서는 이 장에서 굽던 ELF 안을 봅니다. LMA/VMA, 링커 스크립트, MAP 파일로 메모리를 진단합니다.

## 관련 항목

- [Ch 3: OpenOCD 심화 분석](/blog/tools/debugging/embedded/chapter03-openocd) — 같은 자리의 오픈 소스 데몬
- [Ch 6: 임베디드 Trace 비교](/blog/tools/debugging/embedded/chapter06-trace) — RTT 버퍼의 구조와 가득 찼을 때의 동작
- [GDB 원격 디버깅](/blog/tools/debugging/gdb-lldb/chapter08-remote-debugging) — GDB 쪽 연결 순서와 명령
- [SEGGER Knowledge Base](https://kb.segger.com/), [Ozone](https://www.segger.com/products/development-tools/ozone-j-link-debugger/) — 이 장이 인용한 제품 문서
