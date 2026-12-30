---
title: "GDB vs LLDB 분석 — 두 디버거의 설치·차이·선택 기준"
slug: "tools/debugging/gdb-lldb/chapter01-intro-and-install"
date: 2026-05-24T09:01:00
description: "GDB와 LLDB 중 무엇을 깔지 정하고, 같은 프로그램으로 첫 세션을 돌립니다. 붙지 못함·이름을 못 찾음·멈추지 않음·값이 이상함을 두 디버거의 실제 메시지로 가려냅니다."
tags: [gdb, lldb, Setup]
series: "GDB and LLDB"
seriesOrder: 1
draft: false
topics: ["tools", "tools/debugging"]
---

디버거를 깔고 `break factorial`, `run`을 쳤습니다. 멈추지 않고 결과만 찍힌 채 프로그램이 끝납니다. 오류도 없습니다. 디버거가 잘못 깔린 것인지, 빌드가 문제인지, 명령이 틀렸는지 알 수 없습니다.

디버거는 프로그램을 멈추고 변수, 메모리, 호출 순서를 들여다보는 도구입니다. 어디에 `printf`를 넣을지 모르거나, 다시 빌드해서 재현하기 어려운 문제에 씁니다. 대신 멈추기까지 여러 조건이 맞아야 합니다. 이 장은 두 가지를 다룹니다. **GDB와 LLDB 중 무엇을 깔 것인가**, 그리고 **첫 세션이 뜻대로 안 될 때 어디가 막힌 것인가**입니다. C로 간단한 프로그램을 빌드해 본 적이 있으면 따라올 수 있습니다.

GDB 출력은 Debian 13 arm64 가상 머신의 GDB 16.3과 GCC 14.2에서, LLDB 출력은 따로 적지 않으면 macOS 27.2.1 Apple Silicon의 `lldb-2103.0.34.407`과 AppleClang 21에서 얻었습니다. 긴 경로는 `...`로 줄였습니다.

## 무엇을 쓸까

둘은 하는 일이 같고 명령 이름이 다릅니다. 취향보다 **디버깅할 프로그램이 도는 곳**이 먼저 정합니다.

| 디버깅할 대상 | 고를 것 | 이유 |
|---------------|---------|------|
| Linux 프로그램 | GDB, LLDB 둘 다 됨 | 팀에서 쓰는 스크립트나 문서가 있는 쪽. 이 시리즈의 Linux 예제는 GDB가 중심 |
| Apple Silicon Mac의 프로그램 | LLDB | GDB에는 이 환경의 네이티브 지원이 없음 |
| 보드의 펌웨어 | `gdb-multiarch`나 툴체인의 GDB | OpenOCD, J-Link가 여는 GDB 서버에 붙음([Ch 8](/blog/tools/debugging/gdb-lldb/chapter08-remote-debugging)) |

Mac에서 GDB를 피하는 이유는 서명이 번거로워서만은 아닙니다. Homebrew에 GDB 패키지가 있고 설치도 됩니다. 하지만 GDB 소스의 `gdb/configure.nat`은 macOS용 CPU별 네이티브 파일을 x86에만 붙입니다. 16.3과 18.1 모두 aarch64용 항목이 없습니다. 이런 GDB로 원격 보드에는 붙을 수 있어도, 그 Mac에서 도는 프로그램은 디버깅할 수 없습니다. Windows와 iOS 기기는 이 시리즈에서 다루지 않습니다.

### 설치

Debian과 Ubuntu에서는 다음과 같습니다. 보드를 다룰 때만 `gdb-multiarch`를 더합니다. 여러 CPU의 명령을 아는 GDB입니다.

```bash
sudo apt update
sudo apt install gdb
sudo apt install lldb
sudo apt install gdb-multiarch
```

macOS에서는 Xcode를 깔았다면 이미 있습니다. 없으면 명령줄 도구를 설치합니다.

```bash
xcode-select --install
```

`gdb --version`이나 `lldb --version`이 버전을 찍으면 준비가 끝났습니다. 설정 파일은 아직 필요 없습니다.

## 첫 세션

`main`이 한 번 부르면 자기 자신을 네 번 더 부르는 재귀 함수로 연습합니다. `factorial`에서 멈춰 인자를 보고, 누가 불렀는지 보고, 끝까지 보냅니다.

```c title="hello.c"
// hello.c
#include <stdio.h>

int factorial(int n) {
    if (n <= 1) return 1;
    return n * factorial(n - 1);
}

int main() {
    int n = 5;
    int result = factorial(n);
    printf("%d! = %d\n", n, result);
    return 0;
}
```

```bash
gcc -g -O0 hello.c -o hello
```

`-g`는 디버그 정보를 넣으라는 옵션입니다. "이 주소는 `hello.c`의 5번째 줄이고, 변수 `n`은 여기 있다"는 표이고, 형식 이름은 DWARF입니다([Ch 12](/blog/tools/debugging/gdb-lldb/chapter12-dwarf)). `-O0`은 최적화를 끕니다. 둘이 빠지면 어떻게 되는지는 다음 절에서 봅니다.

### GDB

멈출 자리를 breakpoint라고 부릅니다. 한 번 멈춘 뒤 `disable 1`로 꺼 두면, 재귀 호출마다 다시 멈추지 않고 `finish`가 첫 호출의 끝까지 갑니다.

```text
$ gdb -q ./hello
Reading symbols from ./hello...
(gdb) break factorial
Breakpoint 1 at 0x7b4: file hello.c, line 5.
(gdb) run
Starting program: /root/ch01/hello
[Thread debugging using libthread_db enabled]
Using host libthread_db library "/lib/aarch64-linux-gnu/libthread_db.so.1".

Breakpoint 1, factorial (n=5) at hello.c:5
5	    if (n <= 1) return 1;
(gdb) print n
$1 = 5
(gdb) backtrace
#0  factorial (n=5) at hello.c:5
#1  0x0000aaaaaaaa0800 in main () at hello.c:11
(gdb) disable 1
(gdb) finish
Run till exit from #0  factorial (n=5) at hello.c:5
0x0000aaaaaaaa0800 in main () at hello.c:11
11	    int result = factorial(n);
Value returned is $2 = 120
(gdb) continue
Continuing.
5! = 120
[Inferior 1 (process 3169) exited normally]
```

`backtrace`는 아래에서 위로 읽습니다. `main`이 11번째 줄에서 `factorial(5)`를 불렀고 지금 그 안에 있습니다. `finish`가 보여 준 120은 함수가 돌려준 값입니다.

### LLDB

명령을 파일에 적어 두고 `lldb --batch -s intro.lldb ./hello`로 한 번에 돌렸습니다. 한 줄씩 직접 쳐도 같습니다.

```text title="intro.lldb"
breakpoint set --name factorial
run
frame variable n
thread backtrace
breakpoint disable 1
continue
```

```text
(lldb) breakpoint set --name factorial
Breakpoint 1: where = hello`factorial + 16 at hello.c:5:9, address = 0x0000000100000470
(lldb) run
Process 96307 launched: '.../hello' (arm64)
Process 96307 stopped
* thread #1, queue = 'com.apple.main-thread', stop reason = breakpoint 1.1
       frame #0: 0x0000000100000470 hello`factorial(n=5) at hello.c:5:9
   2   	#include <stdio.h>
   3
   4   	int factorial(int n) {
-> 5   	    if (n <= 1) return 1;
    	        ^
   6   	    return n * factorial(n - 1);
   7   	}
   8
Target 0: (hello) stopped.
(lldb) frame variable n
(int) n = 5
(lldb) thread backtrace
* thread #1, queue = 'com.apple.main-thread', stop reason = breakpoint 1.1
   * frame #0: 0x0000000100000470 hello`factorial(n=5) at hello.c:5:9
     frame #1: 0x00000001000004e8 hello`main at hello.c:11:18
     frame #2: 0x00000001895ccd7c dyld`start + 6652
(lldb) breakpoint disable 1
1 breakpoints disabled.
(lldb) continue
5! = 120
Process 96307 resuming
Process 96307 exited with status = 0 (0x00000000)
```

같은 자리에서 같은 값을 봤습니다. LLDB는 줄 번호 뒤에 열 번호를 붙이고(`hello.c:5:9`), `main`을 부른 시스템 쪽 프레임까지 보여 줍니다. GDB는 기본 설정에서 `main`까지만 보여 줍니다.

### 명령 대조표

LLDB의 명령은 `명사 동사` 꼴이 원래 이름이고, GDB와 같은 짧은 이름은 별명입니다. `help n`을 치면 `'n' is an abbreviation for 'thread step-over'`처럼 원래 이름이 나옵니다.

| 하려는 일 | GDB | LLDB |
|-----------|-----|------|
| 열기 | `gdb ./hello` | `lldb ./hello` |
| 실행, 계속 | `run`, `continue` | 같음 |
| 멈출 자리 | `break factorial` | `b factorial` 또는 `breakpoint set --name factorial` |
| 한 줄, 함수 안으로, 함수 끝까지 | `next`, `step`, `finish` | 같음 |
| 변수 | `print n` | `print n`, 식을 계산하지 않고 읽기만 할 때 `frame variable n` |
| 호출 순서 | `backtrace` (`bt`) | `bt` |
| breakpoint 끄기 | `disable 1` | `breakpoint disable 1` |
| 끝내기 | `quit` | 같음 |

손으로 칠 때는 별명이면 충분합니다. 파일에 적어 두고 돌릴 때는 원래 이름을 씁니다. 별명이 펼쳐지는 내용은 플랫폼마다 다를 수 있습니다. `run`만 해도 macOS의 LLDB와 Debian의 LLDB 19.1.7이 서로 다른 옵션을 붙입니다. 명령마다 자세한 동작은 [Ch 2](/blog/tools/debugging/gdb-lldb/chapter02-basic-commands)에서 봅니다.

## 뜻대로 안 될 때 — 네 자리

첫 세션이 되려면 순서대로 네 가지가 맞아야 합니다. 디버거가 프로그램을 **붙잡고**, `factorial`이라는 **이름을 찾고**, 실행이 그 자리를 **지나가고**, 멈춘 곳에서 **값을 읽을 수** 있어야 합니다. 앞의 것이 안 되면 뒤는 볼 필요가 없습니다.

### 1. 붙잡지 못한다

디버거가 마음대로 남의 프로그램을 멈추는 것은 아닙니다. 운영체제에 부탁하고 허락을 받습니다.

![디버거가 hello를 붙잡는 경로. Linux에서는 GDB가 ptrace로 커널에 요청하고 커널이 허락을 검사한다. macOS에서는 LLDB가 원격 프로토콜로 debugserver에 시키고, debugserver가 macOS의 허락을 받아 hello를 제어한다](/images/blog/gdb-lldb/diagrams/ch01-who-holds-process.svg)

Linux의 GDB와 LLDB는 `ptrace`라는 시스템 호출을 씁니다. 디버거가 프로그램을 직접 실행할 때는 대개 문제가 없습니다. 이미 돌고 있는 프로그램에 `-p`로 붙을 때 막히곤 합니다. 같은 사용자의 프로세스인데도 거절당한 예입니다.

```text
$ gdb -q -batch -p 3309
ptrace: Operation not permitted.
```

이때 `cat /proc/sys/kernel/yama/ptrace_scope`를 봅니다. 0이면 같은 사용자의 프로세스에 붙을 수 있고, 1이면 디버거가 직접 띄운 프로그램에만 붙을 수 있고, 2이면 관리자만 됩니다. 배포판마다 기본값이 달라, 이 Debian 가상 머신은 원래 0이었고 위 출력은 1로 바꿔 얻은 것입니다. 해결은 부담이 적은 순서로 고릅니다.

1. `gdb ./hello`처럼 디버거에서 처음부터 실행합니다. 값이 0이나 1일 때 됩니다. 2이면 이것도 관리자 권한이 필요하고, 3이면 안 됩니다.
2. 꼭 붙어야 하면 그 한 번만 `sudo gdb -p 3309`로 붙습니다. 값이 3이면 관리자도 붙을 수 없고, 재부팅하기 전에는 바꿀 수도 없습니다.
3. `ptrace_scope`를 0으로 내리는 것은 그 컴퓨터의 모든 프로그램에 적용됩니다. 여럿이 쓰는 컴퓨터나 서버에서는 하지 않습니다. 개인 실습 환경에서 바꿨다면 끝나고 되돌립니다.

macOS의 LLDB는 `debugserver`라는 프로그램을 따로 띄워 일을 시킵니다. 멈춰 둔 상태에서 `ps`를 보면 `hello`의 부모가 `lldb`가 아니라 `debugserver`입니다. 여기서도 허락이 필요합니다. 내가 빌드한 프로그램에는 붙었지만, 시스템에 들어 있는 `/bin/sleep`은 붙기도 실행하기도 거절됐습니다.

```text
(lldb) process attach --pid 44260
error: attach failed: attach failed (Not allowed to attach to process. ...
```

연습은 직접 빌드한 프로그램으로 합니다. 시스템 프로그램이 안 된다고 디버거 설치를 의심할 필요는 없습니다.

### 2. 이름을 찾지 못한다

같은 `hello.c`를 세 가지로 빌드해 `factorial`이나 `main`에 breakpoint를 걸었습니다. 이름은 두 군데에 있습니다. 함수 이름과 주소만 담은 **심볼 테이블**은 `-g` 없이도 들어가고, 줄 번호와 변수는 **디버그 정보**에만 있습니다. `strip`은 둘 다 지웁니다.

| 빌드 | GDB | LLDB |
|------|-----|------|
| `-g -O0` | 멈추고 소스 줄과 `n`이 보임 | 같음 |
| `-O0` (`-g` 없음) | 멈추지만 줄 번호가 없음. `next`는 `Single stepping until exit from function main, which has no line number information.` | 멈추지만 소스 대신 어셈블리가 나옴 |
| `-g` 없이 빌드하고 `strip` | `Function "main" not defined.` | `Breakpoint 1: no locations (pending).` |
| 파일을 안 줌 (`gdb`, `lldb`만 실행) | `No symbol table is loaded.  Use the "file" command.` | `Breakpoint set in dummy target, will get copied into future targets.` |

LLDB의 셋째 줄은 오류로 멈추지 않습니다. `no locations`와 뒤이어 나오는 `WARNING:  Unable to resolve breakpoint to any actual locations.`는 **걸리지 않았다**는 뜻이고, 그대로 `run`하면 끝까지 달립니다. 넷째 줄은 `run`에서 `error: invalid target`으로 끝납니다. breakpoint를 건 직후의 한 줄에 `where = hello`와 소스 줄 번호가 나왔는지 꼭 봅니다. GDB에서는 `Breakpoint 1 at 0x7b4: file hello.c, line 5.`처럼 파일과 줄이 나와야 합니다. 이름에 오타를 내도 셋째 줄과 같은 메시지가 나오므로, 다시 빌드하기 전에 철자부터 확인합니다.

이름이 하나도 없는 곳에서 `next`를 치면 GDB가 `Cannot find bounds of current function`이라고 합니다. 함수가 어디서 끝나는지 몰라 "다음 줄"을 정할 수 없다는 뜻입니다. 기계어 한 명령씩 가는 `stepi`는 됩니다.

### 3. 걸렸는데 멈추지 않는다

처음에 본 증상입니다. `-g -O2`로 빌드하면 두 디버거 모두 breakpoint가 걸렸다고 하는데, 실행하면 그냥 끝납니다.

```text
(lldb) breakpoint set --name factorial
Breakpoint 1: where = hello-O2`factorial at hello.c:5:11, address = 0x00000001000004b0
(lldb) run
5! = 120
Process 44136 launched: '.../hello-O2' (arm64)
Process 44136 exited with status = 0 (0x00000000)
```

컴파일러가 `factorial(5)`를 미리 계산했습니다. GCC로 만든 파일을 `objdump -d hello-O2`로 풀어 `main`을 보면, 함수 호출 없이 120을 바로 `printf`에 넘깁니다.

```text
 684:	mov	w2, #0x78                  	// #120
 688:	mov	w1, #0x5                   	// #5
```

`factorial`의 코드는 파일에 남아 있어 breakpoint는 걸리지만 아무도 부르지 않습니다. `main`에 걸어서 멈추는지 보면 구별됩니다. `main`에서는 멈추는데 이 함수에서만 안 멈추면, 최적화로 호출이 사라졌거나 그 입력에서 정말 부르지 않은 것입니다. `-O0`으로 다시 빌드해 멈추면 앞의 경우입니다.

### 4. 멈췄는데 값이 이상하다

최적화를 켠 빌드에서는 변수가 레지스터로 옮겨 다니거나 없어지고, 줄 순서도 뒤섞여 보입니다. GCC로 만든 네 빌드를 GDB에서 비교했습니다.

| 빌드 | 멈춘 자리 | `print n` |
|------|-----------|-----------|
| `-g -O0` | `factorial (n=5) at hello.c:5` | `$1 = 5` |
| `-g -Og` | `factorial (n=n@entry=5) at hello.c:5` | `$1 = 5` |
| `-g -O1` | `factorial (n=n@entry=5) at hello.c:5` | `$1 = 5` |
| `-g -O2` | 멈추지 않음 | 볼 자리가 없음 |

`n@entry`는 "함수에 들어올 때의 값"이라는 표시입니다. LLDB는 최적화된 파일에서 멈추면 `was compiled with optimization - stepping may behave oddly; variables may not be available.`이라고 먼저 알려 줍니다. GDB에서는 읽을 수 없는 변수가 `<optimized out>`으로 나옵니다. 읽는 방법은 [Ch 11](/blog/tools/debugging/gdb-lldb/chapter11-practical-tips)에 있습니다.

그러니 논리 버그를 쫓을 때는 `-g -O0`으로 시작합니다. 다만 `-O0`에서 사라지는 버그도 있습니다. 초기화하지 않은 변수나 스레드 사이의 경합은 최적화에 따라 드러났다 숨었다 합니다. 그때는 문제가 나는 빌드에 `-g`만 더해서 봅니다. `-g`는 `-O2`와 함께 쓸 수 있습니다. `-O0`은 너무 느리고 `-O2`는 보기 어렵다면 GCC의 `-Og`를 씁니다. 디버깅을 방해하는 최적화를 뺀 수준입니다.

## 배포한 파일도 디버깅할 수 있게 둔다

배포용에는 디버그 정보를 빼고 싶고, 사고가 나면 이름과 줄 번호가 필요합니다. 그래서 `-g`로 빌드한 다음 **떼어서 보관**합니다. 순서가 중요합니다. `strip`을 먼저 하면 떼어 낼 것이 남지 않습니다.

```bash
gcc -g -O2 hello.c -o myapp
objcopy --only-keep-debug myapp myapp.debug
strip myapp
objcopy --add-gnu-debuglink=myapp.debug myapp
```

마지막 줄은 실행 파일에 디버그 파일의 이름을 적습니다. GDB는 그 이름을 실행 파일과 같은 폴더, 그 아래의 `.debug`, 시스템의 디버그 폴더 순서로 찾습니다. 같은 폴더에 있으면 줄 번호가 나오고, 실행 파일만 다른 곳으로 옮기면 앞 절의 셋째 줄과 같은 상태가 됩니다. 아래 출력은 `hello.c`를 `main.c`로 복사해 빌드한 것이라 파일 이름이 `main.c`로 나옵니다. 위 명령대로 했다면 `hello.c`가 보입니다. 줄 앞의 `#`은 root 셸의 프롬프트입니다.

```text
# cd /root/ch01 && gdb -q -batch -ex "info line main" ./myapp
Line 12 of "main.c" starts at address 0x680 <main> and ends at 0x684 <main+4>.
# cp myapp /root/other/ && cd /root/other && gdb -q -batch -ex "info line main" ./myapp
Function "main" not defined.
```

macOS에서는 `dsymutil`이 디버그 정보를 `.dSYM` 묶음으로 모읍니다. 이것도 `strip`보다 먼저 합니다.

```bash
clang -g -O2 -c hello.c -o hello.o
clang hello.o -o app
dsymutil app -o app.dSYM
strip app
dwarfdump --uuid app app.dSYM
```

마지막 명령이 찍는 두 UUID가 같아야 짝이 맞습니다. `strip`한 `app`만 있으면 `no locations (pending)`이 나왔고, 옆에 `app.dSYM`을 두자 `where = app`과 함께 `hello.c:12:5`를 찾았습니다.

**다시 빌드한 파일로는 대신할 수 없습니다.** 소스가 같아도 옵션이나 컴파일러가 다르면 주소가 달라집니다. 배포할 때마다 그 파일에서 떼어 낸 것을 함께 보관합니다. 많은 빌드를 관리하는 build-id 방식은 [Ch 7](/blog/tools/debugging/gdb-lldb/chapter07-core-dump)과 [DWARF & ELF Ch 6](/blog/tools/debugging/dwarf-elf/chapter06-split-dwarf-tools)에서 다룹니다.

## 정리

| 보이는 것 | 막힌 자리 | 다음에 할 일 |
|-----------|-----------|--------------|
| `Operation not permitted`, `Not allowed to attach` | 붙잡기 | 디버거에서 직접 실행. 내가 빌드한 프로그램인지 확인 |
| `not defined`, `no locations (pending)` | 이름 | 철자 확인, `strip` 여부 확인, 떼어 둔 디버그 파일을 옆에 둠 |
| 멈추지만 소스 줄이 안 나옴 | 이름(디버그 정보) | `-g`로 다시 빌드 |
| breakpoint는 걸렸는데 그냥 끝남 | 실행 경로 | `main`에서 멈추는지 보고, `-O0`과 비교 |
| `<optimized out>`, 줄이 뒤섞임 | 값 | `-O0`이나 `-Og`. 버그가 사라지면 원래 빌드에 `-g`만 |

Mac의 프로그램은 LLDB, 보드는 GDB, Linux는 팀에서 쓰는 쪽입니다. 어느 쪽이든 breakpoint를 건 직후의 한 줄에 소스 파일과 줄 번호가 있는지 보는 습관이 가장 많은 시간을 아껴 줍니다.

## 이 시리즈의 순서

기본 명령과 상태 보기(Ch 2~4)를 먼저 읽고, 나머지는 필요할 때 골라 읽어도 됩니다.

| 장 | 이런 때 |
|----|---------|
| [Ch 2](/blog/tools/debugging/gdb-lldb/chapter02-basic-commands), [Ch 3](/blog/tools/debugging/gdb-lldb/chapter03-inspecting-state), [Ch 4](/blog/tools/debugging/gdb-lldb/chapter04-backtrace-frames) | 명령, 변수와 메모리, 호출 순서 |
| [Ch 5](/blog/tools/debugging/gdb-lldb/chapter05-breakpoints-watchpoints) | 조건이 맞을 때만 멈추기, 값이 바뀌는 순간 잡기 |
| [Ch 6](/blog/tools/debugging/gdb-lldb/chapter06-multithread-multiprocess) | 스레드와 자식 프로세스 |
| [Ch 7](/blog/tools/debugging/gdb-lldb/chapter07-core-dump) | 이미 죽은 프로그램 |
| [Ch 8](/blog/tools/debugging/gdb-lldb/chapter08-remote-debugging) | 다른 컴퓨터나 보드 |
| [Ch 9](/blog/tools/debugging/gdb-lldb/chapter09-python-scripting), [Ch 10](/blog/tools/debugging/gdb-lldb/chapter10-tui-frontends) | 반복 작업 자동화, 편한 화면 |
| [Ch 11](/blog/tools/debugging/gdb-lldb/chapter11-practical-tips), [Ch 12](/blog/tools/debugging/gdb-lldb/chapter12-dwarf) | 최적화된 코드, 디버그 정보의 속 |

## 다음 장 예고

[Ch 2: 기본 명령](/blog/tools/debugging/gdb-lldb/chapter02-basic-commands)에서는 이 장에서 한 번씩 써 본 명령을 하나씩 뜯어봅니다. `step`과 `next`와 `finish`가 어디서 멈추는지, `break`에 무엇을 적을 수 있는지 봅니다.

## 참고 자료

- [ptrace(2)](https://man7.org/linux/man-pages/man2/ptrace.2.html) — 디버거가 프로세스를 멈추고 읽는 시스템 호출
- [Yama](https://www.kernel.org/doc/html/latest/admin-guide/LSM/Yama.html) — `ptrace_scope` 0~3의 뜻
- [GCC 14.2 Optimize Options](https://gcc.gnu.org/onlinedocs/gcc-14.2.0/gcc/Optimize-Options.html) — `-O0`과 `-Og`
- [GDB Manual, Separate Debug Files](https://sourceware.org/gdb/current/onlinedocs/gdb.html/Separate-Debug-Files.html) — 디버그 파일을 찾는 순서
- [GDB to LLDB Command Map](https://lldb.llvm.org/use/map.html) — 더 긴 명령 대조표

## 관련 항목

- [ELF 포맷 분해](/blog/tools/debugging/dwarf-elf/chapter01-elf-overview) — 심볼 테이블과 디버그 정보가 파일 어디에 있는지
- [Embedded Ch 1: RSP](/blog/tools/debugging/embedded/chapter01-rsp-protocol) — GDB가 보드와 주고받는 프로토콜
- [Core dump 생성](/blog/tools/debugging/postmortem/chapter01-core-generation) — 디버거를 붙일 틈 없이 죽는 프로그램
- [ASan과 UBSan 실전 설정](/blog/tools/debugging/sanitizers/chapter02-asan-ubsan), [Valgrind Memcheck](/blog/tools/debugging/valgrind/chapter02-memcheck) — 멈출 자리를 모를 때 메모리 오류를 찾아 주는 도구
- [커널 디버깅](/blog/tools/debugging/kernel/chapter01-user-kernel-boundary), [Python 디버깅](/blog/tools/debugging/python/chapter01-pdb-basics), [메모리 진단](/blog/tools/debugging/memory/chapter01-memory-accounting), [GDB 확장](/blog/tools/debugging/gdb-extension/chapter01-python-api-basics) — 대상이 다르거나 GDB를 넓혀 쓸 때
