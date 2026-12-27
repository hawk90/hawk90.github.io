---
title: "GDB 원격 디버깅 — gdbserver·OpenOCD·J-Link 통합"
slug: "tools/debugging/gdb-lldb/chapter08-remote-debugging"
date: 2026-05-24T09:08:00
description: "보드의 프로세스를 내 PC의 GDB로 봅니다. 무엇이 어느 쪽에 있어야 하는지 나누고, breakpoint가 조용히 지나가는 상황을 재현해 원인을 찾습니다. 붙이는 방식과 끝내는 방식, LLDB와 OpenOCD·J-Link까지 다룹니다."
tags: [gdb, remote-debug, gdbserver, OpenOCD, JTAG, ARM]
series: "GDB and LLDB"
seriesOrder: 8
draft: false
topics: ["tools", "tools/debugging"]
---

내 PC에서는 잘 도는 프로그램이 보드에서만 이상합니다. 보드에는 GDB를 깔 자리도 소스도 없고, 실행 파일은 용량을 줄이려고 디버그 정보를 떼어 냈습니다(strip). 이럴 때는 보드에 작은 서버 하나만 띄우고 GDB는 내 PC에서 돌립니다.

연결은 명령 두 줄이면 됩니다. 어려운 것은 그다음입니다. 분명히 붙었는데 breakpoint를 그냥 지나치거나, 스택에 `??`만 나오곤 합니다. 이 장은 **무엇이 어느 쪽에 있어야 하는지**를 먼저 나누고, 그 구분으로 **안 될 때 어느 쪽을 봐야 하는지**를 찾습니다. MCU를 쓴다면 바로 아래 절만 읽고 [MCU에서는 스텁이 PC에 있습니다](#mcu에서는-스텁이-pc에-있습니다)로 건너뛰어도 됩니다.

Linux 출력은 Debian 13 arm64 가상 머신 한 대 안에서 서버와 GDB 16.3을 localhost로 이어 얻었고, macOS 출력은 Apple LLDB(lldb-2103)의 것입니다. 프로그램은 [Ch 1](/blog/tools/debugging/gdb-lldb/chapter01-intro-and-install)의 `hello.c`이고, `factorial(5)`를 계산해 찍습니다.

## 누가 무엇을 갖고 있나

보드 쪽에서 프로세스를 붙잡는 프로그램을 스텁(stub)이라고 합니다. Linux 보드에서는 `gdbserver`가 그 일을 합니다.

![왼쪽 내 PC에는 디버그 정보가 있는 hello와 소스, 라이브러리 사본이 있고 GDB가 이를 읽어 이름을 주소로 바꾼다. 오른쪽 보드에는 strip한 hello 프로세스와 gdbserver가 있다. 둘 사이에는 RSP로 멈출 주소와 멈췄다는 응답이 오간다](/images/blog/gdb-lldb/diagrams/ch08-who-has-what.svg)

함수 이름, 줄 번호, 변수의 타입은 모두 내 PC의 파일에서 나옵니다. gdbserver는 이름을 모릅니다. 그래서 보드의 실행 파일은 strip되어 있어도 괜찮고, 반대로 **내 PC의 파일이 틀리면 연결이 멀쩡해도 엉뚱한 것을 봅니다.**

둘이 주고받는 규약이 RSP(Remote Serial Protocol)입니다. `set debug remote 1`을 켜면 오가는 내용이 보입니다. `break factorial`과 `continue`를 했을 때의 기록에서 세 줄을 골랐습니다.

```text
[remote] Sending packet: $Z0,aaaaaaaa07b4,4#1b
[remote] Sending packet: $vCont;c:p437.-1#7c
[remote] Packet received: T05swbreak:;1d:a0faffffffff0000;1f:a0faffffffff0000;20:b407aaaaaaaa0000;thread:p437.437;core:4;
```

- `Z0`은 "이 주소에 breakpoint를 걸어 달라"는 요청입니다. `factorial`이라는 이름은 보내지 않습니다. GDB가 이미 `0xaaaaaaaa07b4`로 바꿨습니다.
- `vCont;c`는 "계속 실행하라"입니다.
- `T05`는 "시그널 5(SIGTRAP)로 멈췄다"는 답입니다. `20:` 뒤가 멈춘 주소이고, 바이트를 거꾸로 읽으면 `0xaaaaaaaa07b4`, 곧 breakpoint를 건 자리입니다.

이름을 주소로 바꾸는 순간에 파일이 틀렸다면 `Z0`의 주소도 틀립니다. gdbserver는 받은 주소가 함수의 시작인지 아닌지 알 길이 없습니다. 패킷의 형식과 나머지 종류는 [Embedded Debugging 1장](/blog/tools/debugging/embedded/chapter01-rsp-protocol)에 있습니다.

## 붙이기

보드에서 서버를 띄웁니다. 프로그램을 새로 시작할 수도 있고, 이미 도는 프로세스에 붙을 수도 있습니다.

```text
$ gdbserver :2345 ./hello
Process ./hello created; pid = 1079
Listening on port 2345

$ gdbserver --attach :2348 1133
Attached; pid = 1133
Listening on port 2348
```

첫 번째는 프로그램을 첫 명령에서 세워 두고 기다립니다. `main`에 들어가기 전이라 시작하자마자 죽는 문제도 볼 수 있습니다. 두 번째는 돌던 프로세스를 **그 자리에서 멈춥니다.** 서비스 중인 프로세스라면 붙어 있는 동안 응답이 없고, 주기적으로 신호를 줘야 하는 워치독이 있다면 보드가 재시작될 수 있습니다.

내 PC에서는 디버그 정보가 있는 실행 파일을 주고 연결합니다. PC와 보드의 CPU가 다르면 `gdb` 대신 `gdb-multiarch`나 크로스 툴체인의 GDB를 씁니다.

```text
$ gdb -q ./hello
(gdb) target remote :2345
_start () at ../sysdeps/aarch64/dl-start.S:23
(gdb) break factorial
(gdb) continue
Breakpoint 1, factorial (n=5) at hello.c:5
```

보드가 따로 있다면 `target remote 192.168.0.10:2345`처럼 주소를 적습니다. 여기부터 `bt`, `print`, `watch`는 로컬과 같습니다. 이미 도는 중이므로 `run`이 아니라 `continue`로 시작합니다.

### 라이브러리는 sysroot로

프로그램이 쓰는 라이브러리도 **보드의 것**이 필요합니다. 따로 정하지 않으면 GDB가 연결을 통해 보드에서 읽어 옵니다.

```text
Reading /lib/ld-linux-aarch64.so.1 from remote target...
warning: File transfers from remote targets can be slow. Use "set sysroot" to access files locally instead.
```

느린 것만 참으면 이대로도 맞게 동작합니다. 매번 기다리기 싫다면 보드의 루트 파일 시스템을 PC에 복사해 두고 연결 **전에** 알려 줍니다.

```text
(gdb) set sysroot /opt/target-rootfs
(gdb) target remote :2345
(gdb) info sharedlibrary
```

`info sharedlibrary`의 경로가 `/opt/target-rootfs/...`로 나오면 됩니다. 여기에 PC의 `/`를 주면 이름만 같은 다른 라이브러리를 읽습니다. 파일 하나만 필요하면 `remote get <보드 경로> <PC 경로>`로 가져옵니다.

### 끝낼 때 프로세스는 어떻게 되나

운영 중인 프로세스에 붙었다면 연결하는 법보다 끊는 법이 더 중요합니다. gdbserver가 **띄운** 프로세스인지 **붙은** 프로세스인지에 따라 다릅니다. 아래 표는 gdbserver의 것입니다. MCU의 OpenOCD는 [뒤에서](#mcu에서는-스텁이-pc에-있습니다) 봅니다.

| GDB에서 한 일 | `gdbserver :2345 ./hello` | `gdbserver --attach :2345 <pid>` |
|------|------|------|
| `detach` | 계속 실행 | 계속 실행 |
| `quit` | **프로세스를 죽임** | 놓아주고 계속 실행 |
| 연결이 닫힘(GDB가 죽음 등) | gdbserver가 남아 다시 연결을 기다림 | 같음 |

GDB 16.3의 `quit`은 "will be killed"와 "will be detached" 가운데 무엇을 할지 묻기 전에 알려 줍니다. 스크립트로 돌리면 이 질문이 지나가 버리므로, 살려 둘 프로세스라면 `detach`를 명시합니다. 연결이 닫혔을 때 프로세스가 멈춘 상태였다면 멈춘 채로 남습니다. 다시 붙어서 `detach`해야 풀립니다. 첫 연결만 받는 `--once`를 줬다면 다시 기다리지 않고, gdbserver가 끝나면서 띄운 것은 죽이고 붙은 것은 놓아줍니다.

**케이블이 빠진 경우는 다릅니다.** 연결이 닫혔다는 신호가 보드에 오지 않으므로 gdbserver는 아직 붙어 있다고 여깁니다. 한 번에 하나만 받으니 그동안 새 연결도 받지 않습니다. 끊긴 것을 알아채는 일은 TCP의 keepalive에 맡겨져 있고, Linux 기본값으로는 2시간이 지나야 확인을 시작합니다. 다시 붙지 않으면 보드에서 gdbserver를 직접 내립니다. 이때 멈춰 있던 프로세스가 어떻게 되는지는 시험하지 않았으니, 운영 중인 보드라면 케이블을 뽑기 전에 `detach`합니다.

### 여러 번 다시 돌려야 한다면

`target remote`에서는 프로그램이 끝나면 gdbserver도 끝납니다. 고쳐 가며 여러 번 돌릴 때는 서버를 `--multi`로 띄우고 `target extended-remote`로 붙습니다. 연결을 유지한 채 `run`을 다시 할 수 있습니다.

```text
$ gdbserver --multi :2346

(gdb) target extended-remote :2346
(gdb) set remote exec-file /root/ch08/hello
(gdb) break factorial
(gdb) run
Breakpoint 1, factorial (n=5) at hello.c:5
(gdb) kill
[Inferior 1 (process 1104) killed]
(gdb) run
Breakpoint 1, factorial (n=5) at hello.c:5
(gdb) monitor exit
```

`set remote exec-file`은 **보드에서의** 경로입니다. `run`으로 띄운 프로세스는 `quit`하면 죽지만 서버는 남습니다. 저절로 끝나지 않으므로 마지막에 `monitor exit`로 내립니다. `monitor` 뒤의 문장은 GDB가 해석하지 않고 스텁에 그대로 넘깁니다. `target remote`로 붙은 채 `run`을 하면 `The "remote" target does not support "run".`이 나옵니다.

### 네트워크로 연결할 때

:::caution[gdbserver에는 비밀번호가 없습니다]
포트에 닿는 사람은 누구나 gdbserver를 띄운 사용자의 권한으로 보드를 다룰 수 있습니다. `127.0.0.1:2345`라고 적어도 소용없습니다. 16.3은 호스트 부분을 무시하고 모든 주소에서 연결을 받습니다.
:::

SSH가 되는 보드라면 포트를 아예 열지 않는 방법이 있습니다. 주소 자리에 `-`를 주면 gdbserver가 표준 입출력으로 통신하므로, SSH가 그 통로가 됩니다.

```text
(gdb) target remote | ssh -T user@board gdbserver - /usr/bin/hello
```

SSH를 뺀 `target remote | gdbserver - ./hello`로 같은 방식의 연결을 확인했습니다. 이때 프로그램의 표준 입력은 `/dev/null`이 됩니다. 키보드 입력을 받는 프로그램이면 `ssh -L 2345:localhost:2345 user@board`로 포트를 넘깁니다. 이 방법은 보드의 2345번이 여전히 열려 있으므로 방화벽으로 막아야 합니다.

## breakpoint를 그냥 지나칠 때

원격에서 자주 겪는 실패를 직접 만들어 보겠습니다. macOS의 Xcode에는 LLDB의 스텁인 `debugserver`가 들어 있어, 보드 없이 한 컴퓨터에서 두 역할을 나눌 수 있습니다. Ch 1의 `hello.c`를 `board/`에는 strip해서 두고, `new/`에는 함수 하나를 더한 새 빌드를 둡니다. 배포한 뒤 소스를 고치고 다시 빌드한 상황입니다.

```bash
mkdir -p board new
clang -g -O0 hello.c -o hello
strip -o board/hello hello

awk '/^int factorial/ {print "int square(int v) {\n    return v * v;\n}\n"} {print}' hello.c > new/hello.c
clang -g -O0 new/hello.c -o new/hello
```

"보드"에서 `board/hello`를 띄우고, "내 PC"에서는 실수로 새 빌드를 줍니다.

```bash
stub=$(xcode-select -p)/../SharedFrameworks/LLDB.framework/Resources/debugserver
$stub 127.0.0.1:2351 ./board/hello &
sleep 1
lldb --no-lldbinit --batch ./new/hello -o "gdb-remote 127.0.0.1:2351" \
     -o "image list -u -f hello" -o "breakpoint set -n factorial" -o continue
dwarfdump --uuid hello new/hello
```

```text
(lldb) image list -u -f hello
[  0] 86A62680-F783-4CD9-AD0D-70BEDC00B31E .../board/hello
(lldb) breakpoint set -n factorial
Breakpoint 1: no locations (pending).
WARNING:  Unable to resolve breakpoint to any actual locations.
(lldb) continue
5! = 120
Process 69172 resuming
Process 69172 exited with status = 0 (0x00000000)
UUID: 86A62680-F783-4CD9-AD0D-70BEDC00B31E (arm64) hello
UUID: 8D553064-2710-43F8-8140-1C845190F62A (arm64) new/hello
```

프로그램이 멈추지 않고 끝까지 갔습니다. `new/hello`에 `factorial`이 분명히 있는데도 그렇습니다. 이유는 `image list`에 있습니다. 내가 준 파일은 `new/hello`인데 LLDB가 쓰고 있는 것은 `board/hello`입니다. 두 파일의 UUID(빌드 식별자)가 다르니까 내 파일을 버리고 보드의 파일을 읽은 것입니다. 그 파일은 strip되어 `factorial`이라는 이름이 없습니다.

마지막 두 줄은 셸에서 얻은 UUID입니다. 보드와 짝이 맞는 것은 `new/hello`가 아니라 strip하기 전의 `hello`입니다. UUID는 빌드하면 달라지므로 숫자가 아니라 **두 값이 같은지**를 봅니다. 짝이 맞는 `hello`로 다시 붙으면 멈춥니다.

```bash
$stub 127.0.0.1:2351 ./board/hello &
sleep 1
lldb --no-lldbinit --batch ./hello -o "gdb-remote 127.0.0.1:2351" \
     -o "breakpoint set -n factorial" -o continue -o "frame variable n"
```

```text
Breakpoint 1: where = hello`factorial + 16 at hello.c:5:9, address = 0x00000001021bc470
...
(lldb) frame variable n
(int) n = 5
```

strip은 UUID를 바꾸지 않습니다. 그래서 배포할 때 strip하기 전의 파일을 보관해 두면 언제든 짝을 찾을 수 있습니다.

### GDB는 다르게 실패합니다

GDB 16.3은 같은 상황에서 내 파일을 버리지 않고 경고합니다. Linux에서 UUID에 해당하는 값은 build-id입니다.

```text
warning: Build ID mismatch between current exec-file /home/me/new/hello
and automatically determined exec-file /usr/bin/hello
exec-file-mismatch handling is currently "ask"
```

첫 줄이 내가 준 파일, 둘째 줄이 보드에서 도는 파일입니다. 이어서 보드 쪽 파일을 읽겠느냐고 묻는데, GDB는 그 경로를 **내 PC에서** 찾습니다. 없으면 실패하고, 있다면 이름만 같은 PC용 프로그램일 수 있습니다. `y`로 넘기지 말고 짝이 맞는 파일로 다시 시작합니다. 경고를 무시하고 계속하면 틀린 주소에 breakpoint가 걸립니다. 다른 함수에서 멈추거나 아예 멈추지 않습니다. x86처럼 명령마다 길이가 다른 CPU에서는 명령의 중간을 덮어써 프로그램이 죽을 수도 있습니다.

[Ch 7](/blog/tools/debugging/gdb-lldb/chapter07-core-dump)의 core는 틀린 파일을 줘도 경고가 없을 수 있었습니다. 원격은 보드의 파일을 직접 읽어 비교하므로 조금 낫습니다. 그래도 경고가 없다고 맞는 것은 아닙니다. 어느 한쪽에 build-id가 없거나 스텁이 파일을 읽어 주지 못하면 조용히 넘어갑니다. OpenOCD로 붙은 MCU가 그런 경우입니다. 의심스러우면 직접 비교합니다.

```text
(gdb) remote get /usr/bin/hello hello.board
(gdb) shell readelf -n hello.board | grep "Build ID"
(gdb) shell readelf -n hello | grep "Build ID"
```

## 증상으로 어느 쪽인지 가린다

연결, GDB, 실행 파일, 라이브러리 순서로 봅니다. 앞이 틀리면 뒤의 증상은 믿을 수 없기 때문입니다.

| 증상 | 틀린 곳 | 다음에 할 일 |
|------|------|------|
| 15초쯤 뒤 `could not connect: Connection timed out.` | 연결 | 보드에서 `ss -ltn`(없으면 `netstat -ltn`)으로 포트가 열렸는지 봄. 열렸으면 주소와 방화벽 |
| `unknown architecture "aarch64"` 또는 `Remote 'g' packet reply is too long` | GDB | 보드의 CPU를 지원하는 GDB로 바꿈(`gdb-multiarch`) |
| `Build ID mismatch`, 멈추지 않는 breakpoint, 내 함수가 `??` | 실행 파일 | build-id가 같은, strip하기 전 파일을 줌 |
| `Could not load shared library symbols` 또는 `(wrong library or version mismatch?)`, 라이브러리 함수만 `??` | sysroot | `info sharedlibrary`로 읽은 경로를 보고 보드의 사본으로 바꿈 |
| 함수와 줄 번호는 맞는데 소스가 안 보임 | 소스 경로 | 빌드한 컴퓨터의 경로가 적혀 있음. `set substitute-path <빌드 경로> <내 경로>` |

첫 줄은 오해하기 쉽습니다. 서버가 아예 없으면 연결이 바로 거절되지만, GDB는 서버가 곧 뜰 수도 있다고 보고 15초 동안 다시 시도합니다. 그래서 **서버를 안 띄운 것과 방화벽이 막은 것이 같은 메시지로 끝납니다.** 구분은 보드에서 합니다.

실행 파일도 라이브러리도 맞는데 breakpoint에 멈추지 않는다면 `info breakpoints`부터 칩니다. 주소 칸이 `<PENDING>`이면 GDB가 그 이름을 **아직 찾지 못한** 것입니다. 이름을 잘못 적었거나, 그 함수가 든 라이브러리가 아직 올라오지 않았습니다. 주소가 적혀 있다면 그때는 정말로 그 코드가 실행되지 않은 것인지 의심할 차례입니다. `fork`한 자식이 실행했을 수도 있습니다. GDB는 기본적으로 부모만 따라가며, 바꾸는 방법은 [Ch 6](/blog/tools/debugging/gdb-lldb/chapter06-multithread-multiprocess)에 있습니다.

## 보드 없이 연습하기

CPU가 다른 경우는 QEMU로 흉내 낼 수 있습니다. `qemu-arm`은 32비트 ARM 프로그램을 PC에서 실행해 주고, `-g`를 주면 gdbserver처럼 첫 명령에 세워 둔 채 RSP 연결을 기다립니다. QEMU 10.0.13의 기록입니다.

```text
$ arm-linux-gnueabihf-gcc -g -O0 -static hello.c -o hello-arm
$ qemu-arm -g 1234 ./hello-arm &
$ gdb-multiarch -q ./hello-arm
(gdb) set architecture arm
The target architecture is set to "arm".
(gdb) target remote :1234
0x00010258 in _start ()
(gdb) break factorial
Breakpoint 1 at 0x10360: file hello.c, line 5.
(gdb) continue
Breakpoint 1, factorial (n=5) at hello.c:5
(gdb) info registers r0 sp pc cpsr
r0             0x5                 5
sp             0x40800bf0          0x40800bf0
pc             0x10360             0x10360 <factorial+8>
cpsr           0xd0030             852016
```

`-static`으로 빌드해서 sysroot가 필요 없습니다. 첫 인자가 `r0`에 5로 들어 있는 것까지 보드에서와 같은 방법으로 읽습니다.

## LLDB로 붙기

Linux 보드에는 `gdbserver` 대신 `lldb-server`를 띄웁니다. 앞의 실험처럼 `gdb-remote`로 붙습니다. LLDB 19.1.7의 기록입니다.

```text
$ lldb-server gdbserver 127.0.0.1:2351 ./hello &
$ lldb ./hello
(lldb) gdb-remote 127.0.0.1:2351
(lldb) b factorial
(lldb) continue
* thread #1, name = 'hello', stop reason = breakpoint 1.1
    frame #0: 0x0000aaaaaaaa07b4 hello`factorial(n=5) at hello.c:5:8
```

규약이 같아서 LLDB를 GDB의 gdbserver에 붙여도 같은 자리에 멈췄습니다. 다만 `process kill`은 `failed to send k packet`으로 실패했습니다. 특별한 이유가 없으면 같은 쪽끼리 짝을 맞춥니다.

실행 파일을 보드에 복사하는 일까지 맡기려면 *platform* 모드를 씁니다. 보드에 작업 디렉터리를 만들고 서버를 띄웁니다.

```bash
mkdir -p /tmp/lldb-target
lldb-server platform --listen "*:1234" --server
```

```text
(lldb) platform select remote-linux
(lldb) platform connect connect://board:1234
(lldb) platform settings -w /tmp/lldb-target
(lldb) target create --remote-file /tmp/lldb-target/hello ./hello
(lldb) breakpoint set -n factorial
(lldb) run
```

`./hello`가 PC의 파일, `--remote-file`이 보드에 놓일 자리입니다. 한 컴퓨터에서 연습한다면 두 경로를 반드시 다르게 줍니다. 같은 파일을 가리키게 했더니 실행에 실패하면서 **원본까지 지워졌습니다.** `*:1234`도 비밀번호 없이 열리므로 앞의 주의가 그대로 적용됩니다.

Debian처럼 이름에 버전이 붙은 `lldb-server-19`만 있으면 platform 서버가 디버그용 서버를 찾지 못해 `run`이 실패할 수 있습니다. 위치를 알려 주고 띄웁니다.

```bash
LLDB_DEBUGSERVER_PATH="$(command -v lldb-server-19)" \
  lldb-server-19 platform --listen "*:1234" --server
```

## MCU에서는 스텁이 PC에 있습니다

Cortex-M 같은 MCU에는 gdbserver를 띄울 OS가 없습니다. 대신 PC에서 도는 OpenOCD나 J-Link GDB Server가 스텁이 되어, 프로브를 통해 칩을 멈추고 읽습니다. GDB가 보기에는 상대가 바뀐 것뿐입니다.

![OpenOCD 계층 — GDB가 TCP 3333으로 RSP를 보내면 GDB server, target·flash 드라이버, adapter 드라이버를 거쳐 프로브와 MCU에 닿고, target과 interface 설정 파일이 각 계층을 고른다](/images/blog/gdb-lldb/diagrams/ch08-openocd-stack.svg)

OpenOCD에는 프로브 설정(`interface/`)과 칩 설정(`target/`)을 하나씩 줍니다. 프로브를 꽂지 않고 실행하면 설정은 읽고 프로브를 여는 데서 멈춥니다(0.12.0).

```text
$ openocd -f interface/stlink.cfg -f target/stm32f4x.cfg
Open On-Chip Debugger 0.12.0
Info : auto-selecting first available session transport "hla_swd". To override use 'transport select <transport>'.
Info : The selected transport took over low-level target control. The results might differ compared to plain JTAG/SWD
Info : Listening on port 6666 for tcl connections
Info : Listening on port 4444 for telnet connections
Info : clock speed 2000 kHz
Error: open failed
```

이 상태에서는 GDB용 3333번이 열리지 않습니다. GDB에서 연결이 안 되면 GDB가 아니라 이 로그부터 봅니다. 프로브가 있고 **새 펌웨어를 넣어** 처음부터 볼 때는 다음 순서로 붙습니다. 매뉴얼을 따른 것이고, 보드에서 실행한 기록은 아닙니다.

```text
$ arm-none-eabi-gdb firmware.elf
(gdb) target extended-remote localhost:3333
(gdb) monitor reset halt
(gdb) load
(gdb) continue
```

:::caution[load는 칩의 flash를 덮어씁니다]
Linux 보드와 가장 다른 점입니다. 칩에 이미 든 펌웨어의 문제를 보려는 것이라면 `load`를 빼고, 그 펌웨어를 만든 ELF를 줍니다.
:::

보드가 **굳어 있는 지금 상태**를 보려면 `monitor reset halt`도 빼야 합니다. 리셋하면 코어가 처음부터 다시 시작해 어디서 굳었는지가 사라집니다. 리셋 없이 멈추기만 합니다.

```text
$ arm-none-eabi-gdb firmware.elf
(gdb) target extended-remote localhost:3333
(gdb) monitor halt
(gdb) backtrace
(gdb) monitor resume
(gdb) detach
```

OpenOCD는 따로 바꾸지 않았다면 GDB가 붙을 때 이미 코어를 멈춥니다. `monitor halt`는 이미 멈춰 있어도 해가 없습니다. **끝낼 때도 gdbserver와 다릅니다.** OpenOCD 0.12.0은 설정에서 따로 정하지 않았다면 `detach`나 `quit`을 해도 코어를 다시 돌리지 않습니다. 계속 돌게 두려면 끊기 전에 `monitor resume`을 합니다.

J-Link는 서버와 포트, 리셋 명령이 다릅니다.

```bash
JLinkGDBServer -device STM32F407VG -if SWD -speed 1000 -LocalhostOnly 1
```

```text
$ arm-none-eabi-gdb firmware.elf
(gdb) target remote localhost:2331
(gdb) monitor reset
(gdb) load
(gdb) continue
```

SEGGER의 [J-Link GDB Server 문서](https://kb.segger.com/J-Link_GDB_Server)를 따른 순서이고, 이것도 실행한 기록은 아닙니다. 부품 이름과 속도는 보드에 맞게 바꿉니다. 굳은 상태를 볼 때는 여기서도 `monitor reset`과 `load`를 뺍니다. 그리고 서버를 `-noir`로 띄웁니다. 같은 문서에 따르면 J-Link 서버는 시작할 때 CPU 레지스터를 초기화하는 것(`-ir`)이 기본값이라, 그대로 두면 멈춘 위치(PC)를 잃을 수 있습니다.

앞에서 나눈 것을 MCU까지 넓히면 다음과 같습니다.

| | gdbserver | OpenOCD | J-Link GDB Server |
|---|---|---|---|
| 도는 곳 | 보드 | PC | PC |
| 멈추는 대상 | 프로세스 하나 | 칩의 코어 | 칩의 코어 |
| 기본 포트 | 없음(직접 정함) | 3333 | 2331 |
| `monitor`로 리셋 | 없음 | `monitor reset halt` | `monitor reset` |
| 프로그램을 넣는 법 | 파일 복사 | `load` | `load` |
| 내 파일과 비교할 대상 | 보드의 실행 파일(build-id) | 파일이 없음, flash의 내용뿐 | 파일이 없음, flash의 내용뿐 |

마지막 줄 때문에 MCU에서는 연결한 직후 `compare-sections -r`로 칩의 내용과 ELF를 직접 비교합니다. `MIS-MATCHED`가 나오면 먼저 다른 펌웨어인지 의심합니다. 다만 빌드한 뒤에 CRC나 서명을 써넣는 펌웨어는 같은 빌드라도 그 구역이 다르게 나옵니다. 어느 구역인지 함께 봅니다. 이 확인을 포함해 보드에 붙여 버그를 잡는 과정은 [Modern Recipes 10-03](/blog/embedded/modern-recipes/part10-03-gdb-remote-debug)에 있습니다. 배선과 디버그 회로는 [Embedded Debugging 2장](/blog/tools/debugging/embedded/chapter02-jtag-swd-coresight), 서버별 설정은 [3장 OpenOCD](/blog/tools/debugging/embedded/chapter03-openocd)와 [4장 J-Link](/blog/tools/debugging/embedded/chapter04-jlink)에서 다룹니다.

## 정리

- 이름과 소스는 내 PC에, 프로세스는 보드에 있습니다. 스텁은 주소만 받으므로 내 파일이 틀려도 연결은 멀쩡합니다.
- breakpoint가 조용히 지나가면 코드를 의심하기 전에 지금 쓰는 실행 파일의 식별자를 봅니다. LLDB는 `image list -u`, Linux는 `readelf -n`입니다.
- 안 될 때는 연결 → GDB의 CPU 지원 → 실행 파일 → 라이브러리 순서로 좁힙니다.
- 살려 둘 프로세스는 `--attach`로 붙고 `detach`로 끝냅니다. 여러 번 돌릴 때는 `--multi`와 `extended-remote`, SSH가 되면 `-`로 포트 없이 연결합니다.
- MCU는 스텁이 PC에 있을 뿐 구조가 같습니다. 파일이 맞는지 알려 주지 않으므로 `compare-sections -r`로 확인합니다.

배포할 때 strip하기 전의 실행 파일을 함께 보관하는 것이 이 장에서 가장 값싼 준비입니다. 그 파일이 없으면 연결이 되어도 볼 수 있는 것은 주소와 레지스터뿐입니다.

## 다음 장 예고

[Ch 9: Python 스크립팅](/blog/tools/debugging/gdb-lldb/chapter09-python-scripting)은 매번 손으로 치던 확인을 명령 하나로 묶는 GDB·LLDB의 Python API를 다룹니다.

## 관련 항목

- [Ch 7: core dump 분석](/blog/tools/debugging/gdb-lldb/chapter07-core-dump) — 붙을 수 없을 때, 이미 죽은 프로세스를 읽는 법
- [Ch 12: DWARF](/blog/tools/debugging/gdb-lldb/chapter12-dwarf) — 이름이 주소로 바뀌는 원리
- [GDB 매뉴얼: Debugging Remote Programs](https://sourceware.org/gdb/current/onlinedocs/gdb.html/Remote-Debugging.html) — 연결 방식과 gdbserver 옵션
- [LLDB: Remote Debugging](https://lldb.llvm.org/use/remote.html) — platform 모드의 전체 절차
- [OpenOCD 매뉴얼: GDB and OpenOCD](https://openocd.org/doc/html/GDB-and-OpenOCD.html), [J-Link GDB Server](https://kb.segger.com/J-Link_GDB_Server) — 서버별 GDB 연결
