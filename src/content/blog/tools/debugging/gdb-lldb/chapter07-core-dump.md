---
title: "Core Dump 분석 기법 — coredumpctl·ELF core·디버거 활용"
slug: "tools/debugging/gdb-lldb/chapter07-core-dump"
date: 2026-05-24T09:07:00
description: "서버가 남긴 core 하나를 읽는 순서. core를 찾고, 실행 파일이 맞는지 build-id로 확인하고, 내 코드의 프레임과 si_code로 원인을 좁힌 뒤, core만으로 답할 수 없는 것을 가립니다."
tags: [gdb, core-dump, Crash, ELF]
series: "GDB and LLDB"
seriesOrder: 7
draft: false
topics: ["tools", "tools/debugging"]
---

밤사이 서버가 죽었고, 다시 켜니 멀쩡합니다. 남은 것은 core dump(이하 core) 하나입니다. core는 프로세스가 죽는 순간의 레지스터와 메모리를 담은 파일이라, 디버거로 열면 그 순간의 호출 스택과 변수를 볼 수 있습니다.

그런데 `gdb ./server core`가 스택을 보여 줬다고 해서 그 스택이 맞다는 뜻은 아닙니다. 실행 파일을 잘못 주면 디버거는 그럴듯한 엉뚱한 함수를 보여 줍니다. 이 장은 core를 받았을 때 **무엇부터 보고, 본 것을 어디까지 믿을지**를 네 단계로 정리합니다.

1. core가 정말 저장됐는지 찾습니다.
2. 실행 파일이 core와 짝이 맞는지 확인합니다.
3. 내 코드의 프레임과 시그널 정보로 원인을 좁힙니다.
4. core만으로 답할 수 없는 것을 가려, 다음에 쓸 도구를 고릅니다.

core가 만들어지는 조건과 파일 형식은 [Postmortem Debugging 시리즈](/blog/tools/debugging/postmortem/chapter01-core-generation)가 자세히 다루므로, 여기서는 읽는 데 필요한 만큼만 설명합니다.

## 실습 프로그램

인자에 따라 세 가지로 죽는 프로그램입니다.

```cpp title="server.cpp"
// server.cpp: dies in one of three ways
#include <cstring>
#include <string>
#include <vector>

struct Config {
    std::string name;
    int entries;
};

void load_config(Config& config) {
    std::vector<int> table;
    table.reserve(config.entries);            // line 13: throws when entries < 0
}

void bad_pointer() {
    int* p = (int*)0xdeadbeef;
    *p = 1;                                   // line 18: SEGV_MAPERR
}

void write_rodata() {
    char* s = (char*)"read-only";
    s[0] = 'R';                               // line 23: SEGV_ACCERR
}

int main(int argc, char** argv) {
    Config config{"prod", -1};
    const char* mode = argc > 1 ? argv[1] : "";
    if (!std::strcmp(mode, "length"))
        load_config(config);
    if (!std::strcmp(mode, "maperr"))
        bad_pointer();
    if (!std::strcmp(mode, "accerr"))
        write_rodata();
    return 0;
}
```

```bash
g++ -g -O0 server.cpp -o server
```

macOS 출력은 위 코드를 Apple Silicon의 Apple LLDB(lldb-2103)로 돌려 얻었습니다. Linux 출력은 Debian 13 arm64(커널 6.12.116, systemd 257, GDB 16.3)에서 **이 프로그램의 이전 판**으로 남긴 기록입니다. 죽는 세 함수와 줄 번호는 같고 `main()`만 다시 썼습니다. 그래서 위 코드를 빌드하면 함수 이름, 줄 번호, `entries` 값은 같지만 주소, build-id, core 크기는 다르게 나옵니다. 이전 판의 출력이 나올 때마다 표시해 두겠습니다.

## 1. core를 찾는다

셸이 `(core dumped)`라고 알려 줘도 파일이 있다는 보장은 없습니다. 크기 제한만 바꿔 같은 프로그램을 두 번 죽인 기록입니다(이전 판).

```text
$ ( ulimit -c 0; ./server maperr )
Segmentation fault      (core dumped) ( ulimit -c 0; ./server maperr )
$ ( ulimit -c unlimited; ./server maperr )
Segmentation fault      (core dumped) ( ulimit -c unlimited; ./server maperr )
$ coredumpctl list server
TIME                        PID UID GID SIG     COREFILE EXE                SIZE
Mon 2026-11-16 07:53:56 UTC 658   0   0 SIGSEGV none     /root/ch07/server     -
Mon 2026-11-16 07:53:59 UTC 667   0   0 SIGSEGV present  /root/ch07/server 39.3K
```

메시지는 똑같지만 첫 번째는 `COREFILE`이 `none`입니다. 이 VM에는 `systemd-coredump` 패키지가 깔려 있어, 커널이 core를 파일로 쓰지 않고 이 프로그램에 파이프로 넘깁니다. 넘기는 데 성공했으니 `(core dumped)`가 찍혔고, 받은 쪽이 `ulimit -c 0`을 보고 저장하지 않은 것입니다.

그래서 찾는 순서는 다음과 같습니다.

```bash
cat /proc/sys/kernel/core_pattern     # where the kernel sends cores
coredumpctl list server               # if the pattern starts with |...systemd-coredump
ls -l core*                           # if it is a plain name: the crashed process's directory
```

`core_pattern`이 `|`로 시작하면 뒤에 적힌 프로그램이 core를 받습니다. `core`처럼 이름만 있으면 죽은 프로세스의 작업 디렉터리에 파일이 생깁니다. Debian 13은 `systemd-coredump`를 설치하기 전까지 이름만 있는 쪽입니다.

core가 없다면 다음번을 위해 제한부터 엽니다. 셸의 `ulimit`은 그 셸이 띄운 프로세스에만 적용되므로, systemd 서비스는 unit 파일에서 따로 엽니다.

```bash
ulimit -c unlimited       # this shell and its children only
```

```ini
# in the unit file of the service
[Service]
LimitCORE=infinity
```

그래도 없으면 [Postmortem Ch 1](/blog/tools/debugging/postmortem/chapter01-core-generation#가장-흔한-함정--왜-core가-안-떨어지나)의 원인 목록을 위에서부터 확인합니다. `core_pattern`을 바꾸는 방법도 그 장에 있습니다. 이 값은 시스템 전체에 적용되므로, 바꾸기 전에 원래 값을 적어 둡니다.

찾은 core는 `coredumpctl`로 꺼냅니다. systemd는 모아 둔 core가 정해진 용량(기본은 디스크의 10%, 최대 4 GB)을 넘으면 오래된 것부터 지웁니다. 조사할 core는 바로 꺼내 둡니다.

```bash
coredumpctl dump -o maperr.core 667     # write the core to a file
coredumpctl debug 667                   # or open it in GDB right away
```

:::caution[core에는 비밀이 들어 있습니다]
core는 메모리 사본이라 비밀번호, 토큰, 고객 데이터가 그대로 들어 있을 수 있습니다. 이슈 트래커나 메신저에 올리지 말고, 볼 사람과 지울 날짜를 정해 둡니다.
:::

## 2. 실행 파일이 맞는지 확인한다

core에는 기본 설정에서 실행 파일의 코드가 거의 들어 있지 않습니다. 주소 `0x10000068c`가 어느 함수의 몇 번째 줄인지는 옆에 준 실행 파일과 디버그 정보에서 찾습니다. 그래서 다른 빌드를 주면 같은 주소가 다른 함수로 풀립니다.

### 틀린 실행 파일이 보여 주는 것

직접 틀려 보겠습니다. 이 실험은 macOS에서 바로 해 볼 수 있습니다. LLDB의 `process save-core`로 죽는 순간의 core를 저장하고 다시 엽니다.

```bash
clang++ -std=c++17 -g -O0 server.cpp -o server
lldb --no-lldbinit --batch ./server -o "run maperr" \
     -k "process save-core --style stack maperr.core" -k quit
lldb --no-lldbinit --batch -c maperr.core ./server -o bt
```

`-k`는 프로그램이 죽었을 때만 실행할 명령입니다. 짝이 맞는 실행 파일로 열면 18행이 나옵니다.

```text
* thread #1, stop reason = ESR_EC_DABORT_EL0 (fault address: 0xdeadbeef)
   * frame #0: 0x000000010000068c server`bad_pointer() at server.cpp:18:8
     frame #1: 0x0000000100000780 server`main(argc=2, argv=0x000000016fdfe4e0) at server.cpp:32:9
     frame #2: 0x000000018879cd7c dyld`start + 6652
```

이제 core는 그대로 두고, `load_config()` 앞에 함수 하나를 넣어 같은 이름으로 다시 빌드합니다. 사고 뒤에 저장소를 갱신하고 새로 빌드한 상황입니다.

```bash
cp server.cpp server.v1.cpp
awk '/^void load_config/ {
  print "int sum_entries(const Config& c) {"
  print "    int n = 0;"
  print "    for (int i = 0; i < c.entries; i++) n += i;"
  print "    return n;"
  print "}\n"
} { print }' server.v1.cpp > server.cpp
clang++ -std=c++17 -g -O0 server.cpp -o server
lldb --no-lldbinit --batch -c maperr.core ./server -o bt
```

```text
* thread #1, stop reason = ESR_EC_DABORT_EL0 (fault address: 0xdeadbeef)
   * frame #0: 0x000000010000068c server`std::__1::vector<int, std::__1::allocator<int>>::reserve(this=size=0, __n=6171911392) at vector.h:1081:3
     frame #1: 0x000000018879cd7c dyld`start + 6652
```

주소 `0x10000068c`는 같은데 함수가 `vector::reserve()`로 바뀌었습니다. 인자 `__n=6171911392`까지 나와서, 모르고 보면 "크기 계산이 잘못돼 `reserve()`에서 죽었다"고 결론 내리기 쉽습니다. 하지만 이 실행에서 `reserve()`는 불린 적이 없습니다. 6171911392를 16진수로 바꾸면 `0x16fdfe4e0`, 곧 앞의 출력에 있던 `main`의 `argv`입니다. 디버거가 틀린 설계도로 스택의 다른 칸을 읽은 것입니다. `main`이 스택에서 사라진 것도 이상 신호입니다.

LLDB는 이 사실을 알려 주기는 합니다. 스택보다 위, 다른 경고 사이에 한 줄이 있습니다.

```text
Unable to find file .../server with UUID 9F93F2E6-7AEF-482F-ADEF-DD3EDFD7D9B9 at address 0x100000000
```

UUID는 macOS 실행 파일에 붙는 빌드 식별자입니다. `dwarfdump --uuid server`가 이 값과 다르면 짝이 아닙니다. 확인이 끝났으면 `server.v1.cpp`를 되돌려 다시 빌드합니다.

### Linux에서는 build-id를 비교한다

Linux에서 같은 역할을 하는 값이 *build-id*입니다. 링커가 실행 파일에 넣는 식별자이고, 기본 설정이면 core에도 사본이 남습니다. 두 값을 나란히 찍어 비교합니다(`eu-unstrip`은 `elfutils` 패키지에 있습니다).

```bash
eu-unstrip -n --core maperr.core      # build-id of every module in the core
readelf -n server | grep "Build ID"   # build-id of the file in my hand
```

첫 명령의 `server` 줄에 있는 16진수가 둘째 명령의 값과 같으면 됩니다. [Postmortem Ch 2](/blog/tools/debugging/postmortem/chapter02-elf-core-format#build-id-매칭)에 실제 출력이 있습니다.

GDB의 경고만 기다리면 안 됩니다. GDB 16.3은 core를 열 때 두 가지를 따로 검사합니다. 하나는 **core에 적힌 경로**에 지금 있는 파일의 build-id이고, 다른 하나는 **내가 준 파일**입니다. 뒤의 검사는 build-id가 다르면 파일 이름만 비교합니다. 소스(`gdb/corelow.c`, `gdb/corefile.c`, `bfd/elfcore.h`)를 읽어 정리한 네 경우입니다. 실행해 본 표는 아닙니다.

| 내가 준 파일 | GDB 16.3의 경고 |
|------|------|
| 죽은 프로그램이 있던 자리에 **다시 빌드한** 파일 | `File … doesn't match build-id from core-file during file-backed mapping processing` |
| **다른 자리에서** 가져온, 이름이 같은 다른 빌드 | 이 파일이 틀렸다는 경고 없음 |
| 이름이 다른 다른 빌드 | `core file may not match specified executable file.` |
| 맞는 파일인데 수정 시각이 core보다 늦음 | `exec file is newer than core file.` |

위 실험을 Linux에서 해서 그 자리에서 다시 빌드했다면 첫째 줄의 경고가 나옵니다. 위험한 것은 둘째 줄입니다. 배포 서버에서 난 core를 내 PC로 가져와 내가 빌드한 `server`로 여는 경우입니다. core에 적힌 경로가 내 PC에 없으면 `Can't open file …` 경고가 나오지만, 내가 준 파일이 틀렸다는 말은 아닙니다. 거꾸로 넷째 줄처럼 맞는 파일도 복사하면서 수정 시각이 바뀌면 경고가 나옵니다. **판단은 경고가 아니라 build-id로 합니다.**

core에는 프로그램 이름이 15자까지만 남습니다. 이름이 그보다 길면 이름이 같은 다른 빌드에도 셋째 줄의 경고가 나옵니다.

실행 파일이 어디 있는지 모르면 core만 줘 봅니다. `gdb -c maperr.core`는 core에 적힌 실행 경로와 core가 있는 디렉터리 등에서 build-id가 같은 파일을 찾아 엽니다. 맞는 파일이 없으면 열지 않으므로 이름만 같은 파일을 직접 주는 것보다 안전합니다.

build-id는 "같은 빌드에서 나왔다"는 표시이지 파일이 온전하다는 보증은 아닙니다. 링크 뒤에 파일을 고쳐도 값은 남습니다.

### 스택에 `??`가 나올 때

배포용 실행 파일은 보통 디버그 정보를 떼어 냅니다(strip). 짝은 맞지만 이름을 찾을 데가 없어 `??`가 나옵니다. 빌드할 때 떼어 둔 디버그 파일이 있으면 build-id 경로에 두고 GDB에 알려 줍니다.

```bash
objcopy --only-keep-debug server server.debug     # debug information only
strip -o server.stripped server                   # what you ship
id=$(readelf -n server | awk '/Build ID/ {print $3}')
dir=/opt/symbols/.build-id/$(echo $id | cut -c1-2)
sudo mkdir -p $dir
sudo cp server.debug $dir/$(echo $id | cut -c3-).debug
```

디버그 파일을 찾게 하기 전과 후의 기록입니다(이전 판).

```text
$ gdb -q -batch ./server.stripped maperr.core -ex bt
#0  0x0000aaaad0011218 in ?? ()
$ gdb -q -batch -iex "set debug-file-directory /opt/symbols" ./server.stripped maperr.core -ex bt
#0  0x0000aaaad0011218 in bad_pointer () at server.cpp:18
#1  0x0000aaaad001131c in main (argc=2, argv=0xfffff3c60128) at server.cpp:32
```

build-id의 앞 두 글자가 디렉터리, 나머지가 파일 이름입니다. `-iex`는 실행 파일을 읽기 **전에** 실행할 명령이라, 디버그 파일 경로처럼 읽는 순간에 쓰이는 설정은 `-ex`가 아니라 여기에 줍니다. 이 방법 말고 실행 파일에 디버그 파일 이름을 적어 두는 방법은 [Ch 1](/blog/tools/debugging/gdb-lldb/chapter01-intro-and-install)에 있습니다.

`??`가 배포판 패키지의 프레임이라면 내 디버그 파일로는 풀리지 않습니다. 이때는 build-id로 디버그 정보를 내려받는 debuginfod를 씁니다. `sleep`을 죽여 얻은 core를 두 설정으로 연 결과에서 세 프레임만 옮깁니다.

```text
$ gdb -q -batch -iex "set debuginfod enabled off" /usr/bin/sleep sleep.segv.core -ex bt
#3  0x0000aaaab7dd6cb4 [PAC] in ?? ()
#4  0x0000aaaab7dd661c [PAC] in ?? ()
#5  0x0000aaaab7dd23f4 [PAC] in ?? ()

$ DEBUGINFOD_URLS=https://debuginfod.debian.net gdb -q -batch -iex "set debuginfod enabled on" /usr/bin/sleep sleep.segv.core -ex bt
#3  0x0000aaaab7dd6cb4 [PAC] in rpl_nanosleep (requested_delay=requested_delay@entry=0xffffcefb6918, remaining_delay=remaining_delay@entry=0xffffcefb6918) at lib/nanosleep.c:80
#4  0x0000aaaab7dd661c [PAC] in xnanosleep (seconds=seconds@entry=100.00000000000004) at lib/xnanosleep.c:69
#5  0x0000aaaab7dd23f4 [PAC] in main (argc=<optimized out>, argv=<optimized out>) at src/sleep.c:141
```

`[PAC]`는 오류가 아닙니다. arm64의 포인터 인증 기능이 복귀 주소에 붙인 서명을 GDB가 떼고 보여 준다는 표시입니다. 어느 라이브러리의 디버그 정보가 빠졌는지는 `info sharedlibrary`에서 `(*)`가 붙은 줄로 확인합니다. debuginfod의 서버 지정과 캐시는 [Postmortem Ch 4](/blog/tools/debugging/postmortem/chapter04-debuginfod-minidump-automation#debuginfod--네트워크-자동-다운로드)에서 다룹니다.

## 3. 원인을 좁힌다

### 맨 위가 아니라 내 코드의 첫 프레임을 본다

`./server length`로 죽인 뒤 `coredumpctl dump -o length.core <PID>`로 꺼낸 core입니다(이전 판). 짝은 확인했으니 이제 스택을 읽습니다.

```text
$ gdb -q ./server length.core
Core was generated by `./server length'.
Program terminated with signal SIGABRT, Aborted.
(gdb) bt
#0  __pthread_kill_implementation (threadid=281473741455392, signo=signo@entry=6, no_tid=no_tid@entry=0) at ./nptl/pthread_kill.c:44
...
#7  0x0000ffffb64099e8 [PAC] in __cxa_throw () from /lib/aarch64-linux-gnu/libstdc++.so.6
#8  0x0000ffffb6400dc8 [PAC] in std::__throw_length_error(char const*) () from /lib/aarch64-linux-gnu/libstdc++.so.6
#9  0x0000aaaac6b215f8 [PAC] in std::vector<int, std::allocator<int> >::reserve (this=0xffffdbc6d888, __n=18446744073709551615) at /usr/include/c++/14/bits/vector.tcc:71
#10 0x0000aaaac6b211d4 in load_config (config=...) at server.cpp:13
#11 0x0000aaaac6b212f4 in main (argc=2, argv=0xffffdbc6da88) at server.cpp:30
```

`#0`은 프로세스를 끝낸 자리일 뿐입니다. SIGABRT는 `abort()`가 스스로 보낸 시그널이라 위쪽은 늘 라이브러리 코드입니다. 아래로 내려가며 읽으면 예외를 던졌고(`#7`), 길이 오류였고(`#8`), `reserve()`가 너무 큰 값을 받았습니다(`#9`). 내 소스 파일 이름이 처음 나오는 `#10`이 조사를 시작할 자리입니다.

```text
(gdb) frame 10
(gdb) print config
$1 = (Config &) @0xffffdbc6d8d0: {name = "prod", entries = -1}
```

`entries`가 -1이었습니다. `reserve()`는 부호 없는 `size_t`를 받으므로 -1이 18446744073709551615로 바뀌었고, 그래서 `#9`의 `__n`이 그 값입니다. 스레드가 여럿인 프로그램이라면 `thread apply all bt`로 다른 스레드의 스택도 함께 저장해 둡니다.

### SIGSEGV는 주소와 `si_code`를 함께 본다

메모리 오류로 죽었으면 커널이 남긴 시그널 정보가 `$_siginfo`에 있습니다. 볼 값은 둘입니다. `si_addr`는 접근하려던 주소, `si_code`는 거절된 이유입니다.

`maperr.core`에서 `si_code`는 1, `si_addr`는 `0xdeadbeef`였습니다. `accerr.core`는 이렇게 나왔습니다(이전 판).

```text
$ gdb -q -batch ./server accerr.core -ex 'print $_siginfo.si_code' -ex 'x/s $_siginfo._sifields._sigfault.si_addr'
$1 = 2
0xaaaadcf61d48:	"read-only"
```

두 core 모두 "Segmentation fault"지만 고칠 곳이 다릅니다. `maperr`은 그 주소에 아무것도 없었고, `accerr`은 메모리는 있는데 쓰기가 금지된 자리였습니다. 그 자리를 문자열로 찍으니 쓰려던 상수 `"read-only"`가 그대로 나옵니다.

| `si_code` | `si_addr` | 뜻 | 먼저 볼 것 |
|-----------|-----------|------|------|
| 1 `SEGV_MAPERR` | 0 또는 아주 작은 값 | 매핑이 없는 주소 | NULL 포인터. 작은 값은 구조체 멤버의 위치일 수 있음 |
| 1 `SEGV_MAPERR` | 그 밖의 값 | 매핑이 없는 주소 | 초기화하지 않았거나 덮어써진 포인터, `munmap`한 메모리, 메인 스레드의 스택이 넘침 |
| 2 `SEGV_ACCERR` | 유효해 보이는 값 | 매핑은 있지만 권한 없음 | 상수에 쓰기, 데이터 영역을 코드로 실행, `pthread`로 만든 스레드의 스택이 넘침(스택 끝에 접근 금지 영역이 있음) |
| 128 `SI_KERNEL` | 0 | 커널이 접근 주소를 알려 주지 않음 | `x/i $pc`로 명령을 찾고 그 명령이 쓴 레지스터 |

마지막 줄은 x86에서 만납니다. 주소로 쓸 수 없는 형태의 값(예: `0x4141414141414141`)으로 메모리에 접근하면 CPU가 페이지 폴트가 아닌 일반 보호 예외를 내고, Linux 6.12는 주소 없이 `SI_KERNEL`로 SIGSEGV를 보냅니다. 이때의 `si_addr` 0을 NULL 포인터로 읽으면 안 됩니다. 그 접근이 스택 레지스터 `rsp`나 `rbp`를 거쳤다면 SIGSEGV가 아니라 SIGBUS로 죽습니다. 나머지 시그널의 `si_code`는 [Postmortem Ch 3](/blog/tools/debugging/postmortem/chapter03-gdb-core-analysis#si_code-해독)에 있습니다.

## 4. core가 답하지 못하는 것

지금까지 알아낸 것은 "`entries`가 -1이어서 죽었다"입니다. 다음 질문은 "누가 -1을 넣었나"인데, 이 core에는 답이 없습니다. core는 한 순간의 사진이라 그 전에 일어난 일은 담지 않습니다. 진행 명령도 쓸 수 없습니다.

```text
(gdb) continue
The program is not being run.
```

값이 안 보이는 이유는 하나가 아니므로, 증상으로 구분합니다.

| 증상 | 이유 | 다음에 할 일 |
|------|------|------|
| 값은 보이는데 언제 바뀌었는지 모름 | core에는 과거가 없음 | 재현해서 [watchpoint](/blog/tools/debugging/gdb-lldb/chapter05-breakpoints-watchpoints)를 걸거나 [시간 역행 디버깅](/blog/tools/debugging/gdb-lldb/chapter11-practical-tips). 재현이 안 되면 값이 들어오는 곳에 검사와 로그 추가 |
| 포인터가 엉뚱한 값, 또는 힙 검사에서 abort | 죽은 곳과 망가뜨린 곳이 다를 수 있음 | [ASan](/blog/tools/debugging/sanitizers/chapter02-asan-ubsan)(메모리 오류를 실행 중에 잡는 컴파일러 기능)으로 재현 |
| `<optimized out>` | 그 지점에서 값의 위치가 디버그 정보에 없음 | 호출한 쪽 프레임의 변수와 레지스터에서 역산([Ch 3](/blog/tools/debugging/gdb-lldb/chapter03-inspecting-state)) |
| `Cannot access memory at address …` | 주소가 틀렸거나, 그 영역이 core에 저장되지 않음 | 아래의 `coredump_filter` 확인 |

### 저장되지 않은 메모리

core가 메모리를 전부 담는 것은 아닙니다. `/proc/<pid>/coredump_filter`가 담을 종류를 정합니다. 파일 64 MB를 `MAP_SHARED`로 매핑하고 힙 16 MB를 채운 뒤 죽는 프로그램으로, 필터만 바꿔 core 크기를 비교한 기록입니다. `server`와는 다른 프로그램입니다(1 MB = 1,048,576바이트).

| `coredump_filter` | core 크기 | 들어 있는 것 |
|---|---|---|
| `0x33` (기본값) | 17,203,200바이트 (16.4 MB) | 힙과 스택. 매핑한 파일은 빠짐 |
| `0x3f` | 86,224,896바이트 (82.2 MB) | 매핑한 파일 64 MB까지 |

기본값에서 빠진 파일 매핑은 디스크의 원본 파일을 보면 됩니다. 다만 원본은 그 뒤에 바뀌었을 수 있습니다. 죽는 순간의 내용이 꼭 필요하면 필터를 넓혀 다시 재현해야 합니다. 필터는 자식 프로세스로 이어지므로 셸에서 바꾸고 실행합니다.

```bash
( echo 0x3f > /proc/self/coredump_filter; exec ./server maperr )
```

비트별 뜻은 [Postmortem Ch 1](/blog/tools/debugging/postmortem/chapter01-core-generation#coredump_filter--영역-선택)에 있습니다.

### 죽지 않았거나, ASan을 쓸 때

프로세스가 죽지 않고 멈춰만 있으면 `gcore <pid>`로 core를 뜹니다. 저장하는 동안 프로세스가 멈췄다가 이어서 돕니다. 메모리가 클수록 오래 멈추므로 운영 서버라면 [Postmortem Ch 4](/blog/tools/debugging/postmortem/chapter04-debuginfod-minidump-automation#gcore--살아-있는-프로세스)의 정지 시간을 먼저 봅니다.

ASan으로 빌드한 프로그램은 오류를 찾아도 core를 남기지 않는 것이 기본입니다. 해제한 메모리를 읽는 한 줄짜리 프로그램 `uaf`를 GCC 14.2의 `-fsanitize=address`로 빌드해 돌린 기록입니다. 기본값에서는 종료 코드 1로 끝났고, 두 옵션을 함께 줬을 때 core가 남았습니다.

```text
$ ./uaf; echo "exit=$?"
exit=1
$ ASAN_OPTIONS=abort_on_error=1:disable_coredump=0 ./uaf; echo "exit=$?"
Aborted                 (core dumped)
exit=134
```

보통은 ASan 보고서에 할당·해제·접근 위치가 모두 있으니 core까지는 필요 없습니다. 보고서에 없는 변수 값을 봐야 할 때만 켭니다.

## 정리

`length` 사고를 처음부터 다시 따라가면 이렇습니다. `coredumpctl list`에서 `present`를 확인했고, build-id로 실행 파일의 짝을 맞췄고, SIGABRT라서 `#0`을 지나 내 코드의 첫 프레임 `#10`으로 갔고, `entries = -1`을 찾았습니다. -1이 어디서 왔는지는 core에 없으므로, 설정을 읽는 곳에 범위 검사와 로그를 넣는 것이 다음 일입니다.

- `(core dumped)`는 저장됐다는 뜻이 아닙니다. `coredumpctl list`의 `COREFILE`이나 실제 파일을 봅니다.
- 스택을 믿기 전에 build-id를 비교합니다. 이름이 같은 다른 빌드는 GDB가 경고하지 않을 수 있고, 그럴듯한 틀린 스택이 나옵니다.
- SIGABRT는 내 코드의 첫 프레임부터, SIGSEGV는 `si_code`와 `si_addr`부터 봅니다.
- core는 "그 순간 무엇이었나"에 답합니다. "언제, 누가"는 재현과 로그로 찾습니다.

배포할 때마다 실행 파일과 디버그 파일을 build-id로 찾을 수 있게 보관해 두면, 다음 사고에서는 2단계가 명령 두 줄로 끝납니다.

## 다음 장 예고

[Ch 8: 원격 디버깅](/blog/tools/debugging/gdb-lldb/chapter08-remote-debugging)은 gdbserver·lldb-server로 다른 머신의 프로세스를 디버깅하는 법과, OpenOCD·J-Link로 베어메탈 MCU에 GDB를 붙이는 순서를 다룹니다.

## 관련 항목

- [Ch 4: Backtrace와 프레임](/blog/tools/debugging/gdb-lldb/chapter04-backtrace-frames) — 프레임을 오가며 읽는 법
- [Ch 12: DWARF](/blog/tools/debugging/gdb-lldb/chapter12-dwarf) — 주소가 함수와 줄로 풀리는 원리
- [Postmortem Ch 2: ELF core 포맷](/blog/tools/debugging/postmortem/chapter02-elf-core-format) — core 안의 노트와 메모리 영역
- [Postmortem Ch 3: GDB로 core 분석](/blog/tools/debugging/postmortem/chapter03-gdb-core-analysis) — 손상된 스택, 데드락, heap 손상 등 유형별 사례
- [core(5)](https://man7.org/linux/man-pages/man5/core.5.html), [systemd-coredump(8)](https://www.freedesktop.org/software/systemd/man/systemd-coredump.html)
