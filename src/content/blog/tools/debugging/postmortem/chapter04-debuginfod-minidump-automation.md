---
title: "포스트모템 자동화 — debuginfod·Minidump 파이프라인"
slug: "tools/debugging/postmortem/chapter04-debuginfod-minidump-automation"
date: 2026-06-01T09:04:00
description: "strip한 운영 서버가 죽고 core만 남았을 때, 사람 손 없이 함수 인자와 줄 번호가 있는 보고서를 만듭니다. build-id로 짝을 확인하고, debuginfod로 디버그 정보를 받고, core가 생기면 분석을 부르는 과정과 minidump를 쓸 때를 다룹니다."
tags: [debuginfod, minidump, breakpad, sentry, automation, postmortem]
series: "Postmortem Debugging"
seriesOrder: 4
draft: false
topics: ["tools", "tools/debugging"]
---

새벽에 운영 서버가 죽고 core 하나가 남았습니다. 배포한 실행 파일은 strip해서 디버그 정보가 없고, 그 사이 새 버전이 두 번 더 나갔습니다. 아침에 출근한 사람이 맞는 빌드를 찾아 GDB를 여는 대신, **보고서가 먼저 와 있게** 만들 수 있을까요?

필요한 것은 세 가지입니다. core를 만든 바로 그 빌드의 디버그 정보를 찾을 것, 짝이 틀리면 멈출 것, core가 생기는 순간 이 일을 시작할 것. 이 장은 `0xdeadbeef`를 읽다 죽은 서버의 core 하나를 놓고 세 가지를 차례로 만듭니다.

실행 결과는 Debian 13.7 arm64 QEMU VM(커널 6.12.116, GDB 16.3, binutils 2.44, elfutils 0.192)에서 나온 것입니다.

:::tldr
배포할 때마다 strip하기 전의 빌드를 보관하고, debuginfod로 build-id를 색인합니다. `postmortem.sh`로 보고서를 만들기 전에 `check-core.sh`로 실행 파일의 build-id가 core 안에 있는지 확인합니다. GDB를 batch 모드로 쓸 때는 `-ex`가 아니라 `-iex 'set debuginfod enabled on'`이라야 디버그 정보를 내려받습니다.
:::

## 전체 흐름

![strip하기 전 빌드를 보관소에 두고 debuginfod가 build-id로 색인한다. 배포한 실행 파일이 죽어 남긴 core에도 같은 build-id가 있어, GDB가 그 값으로 debuginfod에 물어 디버그 정보를 받는다](/images/blog/tools/diagrams/build-id-matching.svg)

위쪽 줄은 운영 서버에서, 아래쪽 줄은 빌드 서버에서 일어나는 일입니다. 둘을 잇는 것은 파일 이름도 버전 번호도 아니고 `b4ec55…`라는 **build-id** 하나입니다. 그래서 새 버전이 몇 번 나갔든 옛 core의 짝을 찾습니다.

## build-id로 짝을 찾는다

build-id는 링커가 결과물에 넣는 식별자입니다. strip해도, 파일 이름을 바꿔도 그대로입니다. Debian의 `gcc`는 링크할 때 항상 `--build-id`를 넘깁니다. 직접 만든 툴체인이라면 `readelf -n`으로 있는지부터 봅니다.

```bash
readelf -n ./myapp | grep 'Build ID'
```

아무것도 나오지 않으면 링크 옵션에 `-Wl,--build-id`를 더합니다. 값을 만드는 방식은 고를 수 있습니다.

| 스타일 | 길이 | 성질 |
| --- | --- | --- |
| `sha1` | 160비트 | 생략하면 이것. 결과물이 같으면 값도 같다 |
| `md5`, `xx` | 128비트 | 결과물이 같으면 값도 같다 |
| `uuid` | 128비트 | 링크할 때마다 무작위 |
| `0x<hex>` | 지정한 길이 | 직접 준 값 |

특별한 이유가 없으면 기본값을 씁니다. `uuid`를 고르면 같은 소스를 같은 옵션으로 다시 빌드해도 값이 달라져, 잃어버린 디버그 정보를 재빌드로 복구할 수 없습니다. 해시 방식이라도 툴체인과 빌드 경로까지 같아야 같은 값이 나오므로, 재빌드에 기대지 말고 원본을 보관합니다.

core에도 build-id가 들어 있습니다. 커널이 실행 파일과 라이브러리의 첫 페이지를 core에 함께 저장하기 때문입니다. `eu-unstrip -n --core core`로 뽑으며, 출력 읽는 법은 [Ch 2](/blog/tools/debugging/postmortem/chapter02-elf-core-format#build-id-매칭)에 있습니다.

## 디버그 정보를 떼어 보관한다

배포하기 전에 디버그 정보를 따로 떼어 둡니다. 순서가 중요합니다. strip을 먼저 하면 떼어 낼 것이 남지 않습니다.

```bash
objcopy --only-keep-debug myapp myapp.debug
strip --strip-debug myapp
objcopy --add-gnu-debuglink=myapp.debug myapp
```

`--strip-debug`는 함수 이름이 든 심벌 테이블을 남깁니다. 그래서 디버그 정보를 못 찾은 GDB는 `parse_port ()`까지만 말하고, 찾으면 `parse_port (s=0xffffcbaa0e71 "x") at server.c:13`이라고 인자와 줄 번호까지 말합니다. 보고서가 어느 쪽인지 보면 짝을 찾았는지 바로 알 수 있습니다.

서버가 하나뿐이면 네트워크 없이 파일만 제자리에 두어도 됩니다. 실행 파일이 `/root/c4/myapp`일 때 GDB가 찾아낸 네 위치입니다.

| 위치 | 경로 |
| --- | --- |
| 실행 파일과 같은 디렉터리 | `/root/c4/myapp.debug` |
| 그 아래 `.debug/` | `/root/c4/.debug/myapp.debug` |
| 전역 디렉터리 + 실행 파일 경로 | `/usr/lib/debug/root/c4/myapp.debug` |
| build-id 디렉터리 | `/usr/lib/debug/.build-id/b4/ec559172….debug` |

앞의 셋은 이름으로 찾으므로 버전마다 파일이 덮어써집니다. **여러 버전을 함께 보관하려면 마지막 방식**이 맞습니다. build-id의 앞 두 글자가 디렉터리, 나머지가 파일 이름입니다. 전역 디렉터리는 GDB 설정으로 바꿉니다.

```text
(gdb) show debug-file-directory
The directory where separate debug symbols are searched for is "/usr/lib/debug".
(gdb) set debug-file-directory /opt/symbols:/usr/lib/debug
```

배포판 라이브러리의 디버그 정보도 같은 구조로 설치됩니다. Debian 13에서 glibc는 `libc6-dbg` 패키지이고, `libstdc++6-dbgsym`처럼 이름이 `-dbgsym`으로 끝나는 패키지는 `trixie-debug` 저장소를 추가해야 보입니다.

## debuginfod — 네트워크 자동 다운로드

서버가 여러 대면 파일을 대마다 복사하는 대신 물어보게 합니다. debuginfod는 build-id를 주면 HTTP로 디버그 정보, 실행 파일, 소스를 내주는 서버입니다. GDB와 elfutils 도구가 클라이언트이고, 물어볼 서버는 환경 변수 `DEBUGINFOD_URLS`에 적습니다.

### 사내 서버를 띄운다

공개 서버는 배포판 패키지만 압니다. 자체 빌드는 보관소를 직접 색인합니다.

```bash title="start-debuginfod.sh"
debuginfod -F -d /var/tmp/debuginfod.sqlite -p 8002 /opt/builds
```

`-F`는 뒤에 준 경로에서 ELF와 DWARF 파일을 찾으라는 옵션입니다. `-d`는 색인을 저장할 SQLite 파일, `-p`는 포트(기본 8002)입니다. 소스 코드도 내줄 수 있으므로 외부에서 닿지 않는 망에 둡니다.

`/opt/builds`에 디버그 정보가 있는 빌드를 두고, 운영 쪽에는 strip한 같은 실행 파일을 배포해 죽였습니다. 그 core를 열자 GDB가 71 KB를 받아 인자와 줄 번호를 채웁니다.

```text
$ DEBUGINFOD_URLS=http://127.0.0.1:8002/ gdb -q -nx -batch \
    -iex 'set debuginfod enabled on' -ex 'bt 2' ./myapp2 core
Downloading 71.34 K separate debug info for /root/c4/prod/myapp2...
#0  0x0000aaaae8dc091c in parse_port (s=0xffffe16bde56 "--config=prod.yaml") at server.c:13
#1  0x0000aaaae8dc09cc in main (argc=2, argv=0xffffe16bdb48) at server.c:20
```

첫 줄의 `Downloading`이 성공 신호입니다. 이 줄이 없는데 줄 번호도 없다면 다음 함정에 걸린 것입니다.

### batch 모드의 함정: `-ex`가 아니라 `-iex`

자동화에서는 GDB를 `-batch`로 부릅니다. 이때 `-ex`로 debuginfod를 켜면 이미 늦습니다. `assert`로 죽은 [Ch 3](/blog/tools/debugging/postmortem/chapter03-gdb-core-analysis)의 core를 Debian 공개 서버에 물은 결과입니다.

```text
$ DEBUGINFOD_URLS=https://debuginfod.debian.net gdb -q -nx -batch \
    -ex 'set debuginfod enabled on' -ex 'bt 6' ./patterns core.assert

This GDB supports auto-downloading debuginfo from the following URLs:
  <https://debuginfod.debian.net>
Enable debuginfod for this session? (y or [n]) [answered N; input not from terminal]
Debuginfod has been disabled.
To make this setting permanent, add 'set debuginfod enabled off' to .gdbinit.
...
#3  0x0000ffff8554f8bc [PAC] in ?? () from /lib/aarch64-linux-gnu/libc.so.6
```

GDB는 명령줄의 실행 파일과 core를 `-ex`보다 **먼저** 읽습니다. 그 순간 debuginfod를 쓸지 묻고, 터미널이 없으니 스스로 N이라고 답한 뒤 꺼 버립니다. `-iex`는 파일을 읽기 전에 실행됩니다.

```text
$ DEBUGINFOD_URLS=https://debuginfod.debian.net gdb -q -nx -batch \
    -iex 'set debuginfod enabled on' -ex 'bt 6' ./patterns core.assert
Downloading 8.93 M separate debug info for /lib/aarch64-linux-gnu/libstdc++.so.6...
Downloading 348.56 K separate debug info for /lib/aarch64-linux-gnu/libgcc_s.so.1...
Downloading 5.20 M separate debug info for /lib/aarch64-linux-gnu/libc.so.6...
Downloading 1.15 M separate debug info for /lib/aarch64-linux-gnu/libm.so.6...
Downloading 457.55 K separate debug info for /lib/ld-linux-aarch64.so.1...
Downloading 37.93 K separate debug info for system-supplied DSO at 0xffff859d3000...
...
Download failed: Invalid argument.  Continuing without source file ./nptl/./nptl/pthread_kill.c.
#0  __pthread_kill_implementation (threadid=281472923365408, signo=signo@entry=6, no_tid=no_tid@entry=0) at ./nptl/pthread_kill.c:44
#1  0x0000ffff855a80c4 [PAC] in __pthread_kill_internal (threadid=<optimized out>, signo=6) at ./nptl/pthread_kill.c:89
#2  0x0000ffff85556880 in __GI_raise (sig=sig@entry=6) at ../sysdeps/posix/raise.c:26
#3  0x0000ffff85541a84 [PAC] in __GI_abort () at ./stdlib/abort.c:77
#4  0x0000ffff8554f8bc [PAC] in __assert_fail_base (fmt=<optimized out>, assertion=<optimized out>, file=<optimized out>, line=35, function=<optimized out>) at ./assert/assert.c:118
#5  0x0000aaaabcd81a88 [PAC] in do_validate (x=-1) at patterns.cpp:35
```

`??`였던 `#3`의 자리가 `__assert_fail_base`로 풀렸습니다(위쪽 libc 프레임이 하나 더 나뉘어 번호는 `#4`가 됐습니다). 모듈 여섯 개의 디버그 정보 17 MB를 받느라 처음에는 63초, 캐시가 생긴 두 번째는 1.3초 걸렸습니다. libc의 소스 파일은 내려받지 못해 줄 번호까지만 나왔습니다.

Debian 13은 클라이언트를 설치해도 `DEBUGINFOD_URLS`를 비워 둡니다. 스크립트에서는 셸 설정에 기대지 말고 직접 지정합니다. 여러 서버는 공백으로 나누며, 사내 서버를 앞에 둡니다. 배포판별 공개 서버 주소는 [debuginfod 페이지](https://sourceware.org/elfutils/Debuginfod.html)에 있습니다.

### 캐시와 시간 제한

받은 파일은 `~/.cache/debuginfod_client/<build-id>/`에 쌓입니다. 분석 서버를 오래 돌릴 때 볼 설정은 다음과 같습니다.

| 설정 | 기본값 | 의미 |
| --- | --- | --- |
| `cache_clean_interval_s` (캐시 안 파일) | 86400 (하루) | 정리 주기 |
| `max_unused_age_s` | 604800 (1주) | 이 기간 접근 없는 파일 삭제 |
| `cache_miss_s` | 600 | 실패한 조회를 기억하는 시간 |
| `$DEBUGINFOD_CACHE_PATH` | `$XDG_CACHE_HOME/debuginfod_client` 또는 `~/.cache/debuginfod_client` | 캐시 위치 |
| `$DEBUGINFOD_MAXSIZE` | 0 (제한 없음) | 내려받을 **파일 하나**의 최대 크기 |
| `$DEBUGINFOD_TIMEOUT` | 90초 | 100K를 받기 전까지 기다리는 시간 |

이름과 달리 `DEBUGINFOD_MAXSIZE`는 캐시 한도가 아닙니다. 캐시 전체 크기에는 상한이 없고 시간으로만 정리합니다. 디스크가 걱정되면 `DEBUGINFOD_CACHE_PATH`를 큰 파티션으로 옮기거나 `max_unused_age_s`를 줄입니다.

보관소에 빌드를 뒤늦게 넣었다면 `cache_miss_s`를 봅니다. 이때는 두 가지를 기다려야 합니다. 서버는 기본 5분마다 디렉터리를 다시 훑고, 클라이언트는 "없다"는 답을 받은 때부터 10분 동안 재사용합니다. 급하면 서버 프로세스에 `SIGUSR1`을 보내 바로 훑게 하고, 클라이언트의 `cache_miss_s`를 0으로 바꿉니다.

### GDB 없이 확인한다

디버그 정보가 안 붙을 때 GDB 문제인지 서버 문제인지 가르는 도구가 `debuginfod-find`입니다. build-id나 ELF 파일 경로를 주면 받은 파일의 경로를 찍습니다.

```text
$ debuginfod-find debuginfo b4ec559172d5f1136de14969a1835a793f34953f
/var/tmp/dcache/b4ec559172d5f1136de14969a1835a793f34953f/debuginfo
$ debuginfod-find source b4ec559172d5f1136de14969a1835a793f34953f /root/c4/server.c
/var/tmp/dcache/b4ec559172d5f1136de14969a1835a793f34953f/source-a8185eb5-#root#c4#server.c
$ debuginfod-find debuginfo /root/c4/myapp2
/var/tmp/dcache/b4ec559172d5f1136de14969a1835a793f34953f/debuginfo
```

여기서 경로가 나오는데 GDB가 못 찾으면 `-iex`를 확인하고, 여기서도 안 나오면 서버 주소와 색인을 확인합니다.

## 보고서 스크립트

### 먼저 짝을 확인한다

틀린 실행 파일로 연 core는 오류 대신 **그럴듯한 가짜 콜스택**을 보여 줄 수 있습니다. GDB의 `core file may not match specified executable file` 경고에 기댈 수도 없습니다. GDB 16.3은 build-id가 다르고 *파일 이름도 다를 때만* 이 경고를 냅니다. 운영 서버의 core를 내 PC로 가져와, 이름이 같은 다른 빌드로 여는 경우가 그렇습니다. 상황마다 나오는 경고는 [GDB와 LLDB 7장](/blog/tools/debugging/gdb-lldb/chapter07-core-dump#linux에서는-build-id를-비교한다)에 정리했습니다.

그래서 GDB를 부르기 전에 build-id를 직접 비교합니다.

```bash title="check-core.sh"
#!/usr/bin/env bash
# check-core.sh EXECUTABLE CORE - succeed only if CORE came from EXECUTABLE
set -euo pipefail
exe_id=$(readelf -n "$1" | awk '/Build ID:/ {print $3}')
[[ -n "$exe_id" ]] || { echo "no build-id in $1" >&2; exit 3; }
core_ids=$(eu-unstrip -n --core "$2" | awk '{sub(/@.*/, "", $2); print $2}')
grep -qxF "$exe_id" <<< "$core_ids" || {
    echo "build-id of $1 is not in $2" >&2
    exit 3
}
```

`eu-unstrip` 출력의 둘째 칸은 `build-id@주소` 꼴이라 `@` 뒤를 잘라 냅니다. 종료 코드 3이면 실행 파일이 바뀐 것이니 보관소에서 core의 build-id로 찾습니다. strip한 실행 파일도 debuginfod 서버가 훑는 곳에 두었다면 `debuginfod-find executable <build-id>`로 받습니다. `coredump_filter`의 비트 4를 끈 core에는 build-id가 저장되지 않아, 맞는 파일을 줘도 여기서 멈춥니다.

### 보고서를 만든다

짝이 맞으면 GDB를 한 번 불러 필요한 것을 모두 찍습니다. `-nx`는 사용자의 `.gdbinit`이 결과를 바꾸지 못하게 합니다.

```bash title="postmortem.sh"
#!/usr/bin/env bash
# postmortem.sh — automatic core dump report
set -euo pipefail

if [[ $# -ne 2 ]]; then
    echo "usage: $0 EXECUTABLE CORE" >&2
    exit 2
fi
EXE=$1
CORE=$2
[[ -r "$EXE" && -r "$CORE" ]] || { echo "executable/core not readable" >&2; exit 2; }

export DEBUGINFOD_URLS="${DEBUGINFOD_URLS:-http://127.0.0.1:8002/ https://debuginfod.debian.net}"

gdb -q -nx -batch \
    -iex 'set debuginfod enabled on' \
    -ex 'set pagination off' \
    -ex 'set print pretty on' \
    -ex 'set print elements 100' \
    -ex 'echo \n=== Death info ===\n' \
    -ex 'print $_siginfo._sifields._sigfault' \
    -ex 'echo \n=== Backtrace ===\n' \
    -ex 'bt full 5' \
    -ex 'echo \n=== All threads ===\n' \
    -ex 'thread apply all bt 5' \
    -ex 'echo \n=== Loaded libs ===\n' \
    -ex 'info shared' \
    -ex 'echo \n=== Registers ===\n' \
    -ex 'info registers pc sp x0 x30' \
    "$EXE" "$CORE" 2>&1
```

사내 서버만 지정해 위의 core에 돌린 보고서의 앞부분입니다.

```text
$ DEBUGINFOD_URLS=http://127.0.0.1:8002/ ./postmortem.sh prod/myapp2 prod/core > /root/c4/report.txt
$ cat /root/c4/report.txt
Downloading 71.34 K separate debug info for /root/c4/prod/myapp2...
...
=== Death info ===
$1 = {
  si_addr = 0xdeadbeef
}

=== Backtrace ===
#0  0x0000aaaae8dc091c in parse_port (s=0xffffe16bde56 "--config=prod.yaml") at server.c:13
        bad = 0xdeadbeef
#1  0x0000aaaae8dc09cc in main (argc=2, argv=0xffffe16bdb48) at server.c:20
        t = {281473185083776, 281473176629632}

=== All threads ===

Thread 3 (Thread 0xffff94b4f180 (LWP 12931)):
#0  0x0000ffff953ef228 in ?? () from /lib/aarch64-linux-gnu/libc.so.6
#1  0x0000ffff953e28b8 in ?? () from /lib/aarch64-linux-gnu/libc.so.6
#2  0x0000ffff953e28fc [PAC] in ?? () from /lib/aarch64-linux-gnu/libc.so.6
#3  0x0000ffff9542946c [PAC] in pause () from /lib/aarch64-linux-gnu/libc.so.6
#4  0x0000aaaae8dc08f8 [PAC] in worker (arg=0x0) at server.c:8
...
```

위에서부터 읽습니다. 잘못된 주소는 `0xdeadbeef`이고, 그 주소는 `parse_port`의 지역 변수 `bad`에 있었으며, 인자는 `"--config=prod.yaml"`이었습니다. libc 프레임이 `??`인 것은 공개 서버를 뺐기 때문입니다. 레지스터 이름은 arm64의 것이므로 x86-64에서는 `rip rsp rdi`로 바꿉니다.

보고서에는 인자와 지역 변수의 *값*이 그대로 들어갑니다. 비밀번호나 개인정보가 섞일 수 있으니, core와 같은 권한으로 보관하고 채팅방에는 요약만 보냅니다.

## core가 생기면 부른다

### 운영 서버: systemd path unit

[Ch 1](/blog/tools/debugging/postmortem/chapter01-core-generation)의 systemd-coredump를 쓰는 서버라면, 저장 디렉터리가 바뀔 때 서비스를 부르는 path unit을 둡니다. 파일은 두 개입니다.

```ini title="/etc/systemd/system/postmortem.service"
[Unit]
Description=Postmortem analyzer

[Service]
Type=oneshot
ExecStart=/usr/local/bin/analyze-cores.sh
```

```ini title="/etc/systemd/system/postmortem.path"
[Path]
PathChanged=/var/lib/systemd/coredump
Unit=postmortem.service

[Install]
WantedBy=multi-user.target
```

`systemctl enable --now postmortem.path`로 켭니다. 새 파일 이름만 찍는 시험용 `analyze-cores.sh`를 두고 서버를 죽이자 journal에 다음이 남았습니다.

```text
Starting postmortem.service - Postmortem analyzer...
new core: /var/lib/systemd/coredump/core.server.0.cae0f96507a64bf391aea4deff2b3dc8.13499.1794808979000000.zst
postmortem.service: Deactivated successfully.
Finished postmortem.service - Postmortem analyzer.
```

path unit은 "디렉터리가 바뀌었다"만 알리고 어느 core인지는 알려 주지 않습니다. 실제 `analyze-cores.sh`는 마지막으로 처리한 것 뒤에 생긴 core를 골라야 합니다. PID를 알면 실행 파일 경로와 core를 `coredumpctl`로 꺼내 앞의 두 스크립트에 넘깁니다. PID는 core 파일 이름에 들어 있습니다. 위 예에서는 `13499`입니다.

```bash
pid=13499
work=$(mktemp -d)
exe=$(coredumpctl -q -1 -F COREDUMP_EXE list "$pid")
coredumpctl -q -1 -o "$work/core" dump "$pid"
/usr/local/bin/check-core.sh "$exe" "$work/core" &&
    /usr/local/bin/postmortem.sh "$exe" "$work/core" > "$work/report.txt"
```

systemd-coredump는 core를 압축해 두므로 GDB에 바로 줄 수 없고, `dump`가 풀어 줍니다. PID는 다시 쓰일 수 있어 `-1`로 가장 최근 것만 고릅니다. systemd-coredump는 core 파일을 먼저 저장하고, 스택을 푼 뒤에야 journal에 기록합니다([`coredump.c`](https://github.com/systemd/systemd/blob/v257/src/coredump/coredump.c)). path unit은 파일이 생긴 순간 깨어나고 `coredumpctl`은 journal을 읽으므로, 처음에는 `No coredumps found.`라고 답할 수 있습니다. 몇 초 간격으로 몇 번 다시 물어보게 합니다. 두 스크립트를 절대 경로로 부른 까닭은 systemd 서비스가 `/`에서 시작하기 때문입니다. 죽은 뒤에 새 버전이 배포됐다면 `$exe`는 다른 파일입니다. 이 경우를 `check-core.sh`가 막습니다.

### CI: 테스트가 죽었을 때

CI에서는 core를 작업 디렉터리에 남기고, 테스트가 실패해도 분석 단계를 실행합니다. `ulimit`은 그 셸에만 적용되므로 테스트와 같은 단계에 둡니다.

```yaml title="test.yml"
# .github/workflows/test.yml
- name: Run tests
  run: |
    sudo sysctl -w kernel.core_pattern="$PWD/core.%e.%p"
    ulimit -c unlimited
    ./test_runner

- name: Analyze cores
  if: ${{ !cancelled() }}
  run: |
    shopt -s nullglob
    for core in core.*; do
      echo "=== $core ==="
      gdb -q -nx -batch -ex 'bt' -ex 'thread apply all bt' \
          ./test_runner "$core"
    done
```

`if: !cancelled()`가 핵심입니다. 이 조건이 없으면 테스트가 실패하는 순간 뒤 단계를 건너뛰어 정작 필요할 때 분석이 돌지 않습니다. GitHub 문서도 `always()` 대신 이 식을 권합니다. 분석이 성공해도 앞 단계의 실패는 그대로 남아 작업은 실패로 끝납니다. 두 단계의 셸 명령은 VM에서 차례로 돌려 확인했고, GitHub Actions에서 돌린 결과는 아닙니다.

AddressSanitizer 빌드는 기본 설정에서 core를 남기지 않고, 원인은 stderr의 보고서에 있습니다. 이런 빌드라면 core보다 로그를 먼저 보존합니다. core도 필요할 때의 옵션은 [Ch 1](/blog/tools/debugging/postmortem/chapter01-core-generation#asan--tsan과-core)에 있습니다.

## 같은 사고를 묶는다

같은 버그로 core가 백 개 쌓이면 보고서 백 개가 아니라 "이 버그, 백 번"이 필요합니다. 콜스택에서 앱 코드의 프레임만 골라 문자열 하나로 이으면 그것이 묶는 열쇠, 곧 서명(signature)이 됩니다. `bt`의 글자를 자르면 주소와 `[PAC]` 표시가 섞이므로, GDB의 Python API로 프레임을 하나씩 읽습니다.

```python title="analyze.py"
import json
import gdb

def analyze_core(exe_path, core_path):
    gdb.execute(f"file {exe_path}", to_string=True)
    gdb.execute(f"core-file {core_path}", to_string=True)
    si = gdb.parse_and_eval("$_siginfo")
    frames, f = [], gdb.newest_frame()
    while f is not None and len(frames) < 8:
        sal = f.find_sal()
        where = f"{sal.symtab.filename}:{sal.line}" if sal.symtab else "?"
        frames.append(f"{f.name() or '??'}@{where}")
        f = f.older()
    # Grouping signature: only the frames that have a source line.
    sig = "|".join(x for x in frames if not x.endswith("@?"))
    print(json.dumps({"signo": int(si["si_signo"]), "code": int(si["si_code"]),
                      "signature": sig, "frames": frames}))
```

Ch 3의 core 세 개에 돌린 결과입니다.

```text
$ gdb -q -nx -batch -ex "source analyze.py" -ex 'python analyze_core("patterns", "core.assert")'
{"signo": 6, "code": -6, "signature": "do_validate@patterns.cpp:35|main@patterns.cpp:56", "frames": ["??@?", "raise@?", "abort@?", "??@?", "do_validate@patterns.cpp:35", "main@patterns.cpp:56"]}
$ gdb -q -nx -batch -ex "source analyze.py" -ex 'python analyze_core("patterns", "core.wild")'
{"signo": 11, "code": 1, "signature": "handle_wild@patterns.cpp:21|main@patterns.cpp:53", "frames": ["handle_wild@patterns.cpp:21", "main@patterns.cpp:53"]}
$ gdb -q -nx -batch -ex "source analyze.py" -ex 'python analyze_core("patterns", "core.uaf")'
{"signo": 11, "code": 1, "signature": "use_after_free@patterns.cpp:42|main@patterns.cpp:57", "frames": ["use_after_free@patterns.cpp:42", "main@patterns.cpp:57"]}
```

첫 줄에서 `raise`와 `abort`는 `frames`에는 있지만 `signature`에는 없습니다. 소스 줄이 없는 프레임을 뺐기 때문입니다. **그래서 이 스크립트에는 `-iex`로 debuginfod를 켜지 않습니다.** 켜면 libc 프레임에도 소스 줄이 생겨 서명에 들어가고, 같은 사고가 분석 환경에 따라 둘로 갈라집니다. 앱의 디버그 정보는 앞의 네 위치 가운데 하나로 줍니다.

서명에 줄 번호가 들어가므로 코드가 바뀌면 같은 버그도 새 서명이 됩니다. 버전을 넘어 묶고 싶으면 줄 번호를 빼고 함수 이름만 쓰되, 한 함수 안의 다른 버그가 합쳐지는 것을 감수해야 합니다.

## gcore — 살아 있는 프로세스

서버가 죽지 않고 멈추면 core가 생기지 않으니 위의 자동화도 돌지 않습니다. 이때는 직접 뜹니다.

```bash
gcore -o /tmp/core <pid>      # writes /tmp/core.<pid>
```

뜨는 동안 프로세스가 멈춥니다. [Ch 1](/blog/tools/debugging/postmortem/chapter01-core-generation)의 측정에서는 메모리 1 GB에 1.8초였습니다. 이 시간이 부담되면 `eu-stack`으로 콜스택만 봅니다. Ch 3의 데드락 프로세스에서 `eu-stack -p <pid>`는 21 ms에 끝났습니다. 아래처럼 `-s`와 debuginfod를 더하면 libc의 이름과 소스 줄까지 나오는 대신, 디버그 정보를 처음 받을 때는 그 시간이 더 듭니다.

```text
$ DEBUGINFOD_URLS=https://debuginfod.debian.net eu-stack -s -p 7125
TID 7125:
#0  0x0000ffff9ca9f228 __syscall_cancel_arch
    ../sysdeps/unix/sysv/linux/aarch64/syscall_cancel.S:50
#1  0x0000ffff9ca928b8 __internal_syscall_cancel
    ./nptl/cancellation.c:49:12
#2  0x0000ffff9ca92c50 __GI___futex_abstimed_wait_cancelable64
    ./nptl/futex-internal.c:57:12
#3  0x0000ffff9ca97d54 __pthread_clockjoin_ex
    ./nptl/pthread_join_common.c:108:14
#4  0x0000ffff9cceb5c4 std::thread::join()
    /build/reproducible-path/gcc-14-14.2.0/build/aarch64-linux-gnu/libstdc++-v3/include/aarch64-linux-gnu/bits/gthr-default.h:682:33
#5  0x0000aaaab6d91d30 main
    /root/c3/patterns.cpp:55:96
```

메인 스레드가 `join()`에서 기다린다는 것은 알 수 있습니다. 변수 값은 없으므로 누가 어떤 lock을 쥐었는지 보려면 `gcore`가 필요합니다.

## minidump — 사용자 PC에서 죽는 프로그램

지금까지는 core를 가져올 수 있는 서버의 이야기였습니다. 사용자 PC에서 죽는 앱은 메모리 전체를 서버로 올릴 수 없습니다. **minidump**는 크래시 순간의 스레드·모듈·예외와 스택 일부만 담는 별도 포맷입니다. 같은 `0xdeadbeef` 크래시에서 14,760바이트였습니다.

짝을 찾는 원리는 같고 도구만 다릅니다.

| 하는 일 | 서버 core | Breakpad minidump |
| --- | --- | --- |
| 덤프를 쓴다 | 커널 | 앱에 넣은 `ExceptionHandler` |
| 짝을 찾는 값 | build-id | build-id로 만든 모듈 ID |
| 디버그 정보 | DWARF | `dump_syms`가 만든 `.sym` 텍스트 |
| 콜스택을 푼다 | GDB | `minidump_stackwalk` |

[Breakpad](https://chromium.googlesource.com/breakpad/breakpad/)는 앱 안에서 덤프를 쓰고, 후속인 [Crashpad](https://chromium.googlesource.com/crashpad/crashpad/)는 별도 프로세스가 씁니다. Debian 13에는 Breakpad 패키지가 없어 소스에서 빌드합니다. 앱에 넣을 코드는 객체 하나입니다.

```cpp title="app.cc"
#include <cstdio>
#include "client/linux/handler/exception_handler.h"
static bool on_dump(const google_breakpad::MinidumpDescriptor& d, void*, bool ok) {
    std::printf("minidump: %s ok=%d\n", d.path(), ok);
    return ok;
}
static int parse_port(const char* s) {
    int* bad = reinterpret_cast<int*>(0xdeadbeef);
    return *bad + (s ? s[0] : 0);
}
int main(int argc, char** argv) {
    google_breakpad::MinidumpDescriptor desc("/root/bp/dumps");
    google_breakpad::ExceptionHandler eh(desc, nullptr, on_dump, nullptr, true, -1);
    return parse_port(argc > 1 ? argv[1] : nullptr);
}
```

```bash
g++ -g -O0 -I breakpad/src -o app app.cc breakpad/src/client/linux/libbreakpad_client.a -lpthread
```

실행하면 `dumps/`에 `.dmp` 파일이 생깁니다. 핸들러가 덤프를 쓴 뒤 프로세스는 원래 시그널로 죽으므로, 한도가 열려 있으면 커널 core도 함께 남습니다.

### 심벌 파일을 올려 둔다

빌드할 때 `dump_syms`로 심벌 파일을 만듭니다. 디버그 정보 보관소에 해당하는 단계입니다.

```text
$ dump_syms ./app > app.sym
$ head -3 app.sym
MODULE Linux arm64 DF6C758A457CAAB7DE2075425B4DB2390 app
INFO CODE_ID 8A756CDF7C45B7AADE2075425B4DB23925CEE84E
FILE 0 /root/bp/app.cc
$ wc -l app.sym
11244 app.sym
```

`CODE_ID`는 build-id 그대로입니다. `MODULE` 줄의 ID는 그 앞 16바이트에서 처음 4, 2, 2바이트를 각각 뒤집고(`8A756CDF`가 `DF6C758A`로) 끝에 0을 붙인 값입니다. `minidump_stackwalk`는 이 ID가 든 경로에서 파일을 찾으므로 그 구조로 둡니다.

```bash
id=$(head -1 app.sym | cut -d' ' -f4)
mkdir -p symbols/app/$id && mv app.sym symbols/app/$id/
```

이제 덤프와 `symbols` 디렉터리를 함께 넘깁니다. 레지스터와 나머지 모듈은 생략했습니다.

```text
$ minidump_stackwalk dumps/85cf9437-8eaf-4e1c-5236109a-b8770b1f.dmp symbols
...
Crash reason:  SIGSEGV /SEGV_MAPERR
Crash address: 0xdeadbeef
Process uptime: not available

Thread 0 (crashed)
 0  app!parse_port [app.cc : 9 + 0x4]
     x0 = 0x00000000deadbeef    x1 = 0x0000000000000001
    ...
    Found by: given as instruction pointer in context
 1  app!main [app.cc : 14 + 0x0]
    ...
    Found by: call frame info
 2  libc.so.6 + 0x22258
    ...
    Found by: call frame info

Loaded modules:
0xaaaac8a10000 - 0xaaaac8a27fff  app  ???  (main)
0xffffad4d0000 - 0xffffad55dfff  libm.so.6  ???
0xffffad580000 - 0xffffad71bfff  libc.so.6  ???  (WARNING: No symbols, libc.so.6, D926395F3F9684F2B8173BF3601BBB000)
...
```

`parse_port`의 9번째 줄까지 풀렸습니다. libc의 `WARNING: No symbols`는 libc의 `.sym`을 만들지 않았다는 뜻입니다. 실제로 운영한다면 앱이 쓰는 시스템 라이브러리의 `.sym`도 쌓아 둡니다.

### 서비스에 맡길 때

수집, 심벌 맞추기, 같은 크래시 묶기, 알림을 서비스에 맡길 수도 있습니다. [Sentry](https://docs.sentry.io/platforms/native/guides/minidumps/)는 minidump를 HTTP POST로 받고, [Firebase Crashlytics](https://firebase.google.com/docs/crashlytics)는 모바일 앱 중심입니다. Sentry를 직접 설치하는 [self-hosted](https://github.com/getsentry/self-hosted)는 소규모용이며, 설치 스크립트가 메모리 14,000 MB와 CPU 4개(오류 수집만 하는 구성은 7,000 MB와 2개)를 최소로 검사합니다.

올리기 전에 무엇이 나가는지 정합니다. minidump에는 스택과 환경 변수가 들어 있어 토큰이나 입력값이 섞일 수 있습니다.

## 보고서가 이상할 때

| 보고서의 모습 | 원인 | 확인할 것 |
| --- | --- | --- |
| 앱 프레임에 줄 번호가 없고 `Downloading`도 없다 | debuginfod를 켜지 못했다 | `-ex`가 아니라 `-iex`인지, `DEBUGINFOD_URLS`가 있는지 |
| `Downloading` 없이 줄 번호만 없고 설정은 맞다 | 서버가 그 build-id를 모른다 | `debuginfod-find debuginfo <build-id>`, 서버가 다시 훑었는지(기본 5분), 마지막 실패에서 10분이 지났는지 |
| `build-id of … is not in …` | 실행 파일이 바뀌었다 | 보관소에서 core의 build-id로 찾는다 |
| 앱 프레임은 풀렸고 libc만 `??` | 배포판 서버를 뺐다 | 필요하면 공개 서버를 URL에 더한다 |
| 보고서 자체가 없다 | core가 안 생겼거나 path unit이 꺼졌다 | [Ch 1](/blog/tools/debugging/postmortem/chapter01-core-generation)의 네 관문, `systemctl status postmortem.path` |

## 정리

이 순서로 하나씩 붙이면 중간에 멈춰도 쓸모가 있습니다.

1. 빌드에 build-id가 있는지 확인하고, strip하기 전 결과물을 버전마다 보관합니다. 이것만 해도 옛 core를 손으로 열 수 있습니다.
2. 보관소를 debuginfod로 색인합니다.
3. `check-core.sh`와 `postmortem.sh`로 보고서를 만듭니다. 짝이 틀리면 보고서를 내지 않습니다.
4. path unit이나 CI 단계로 자동으로 부릅니다.
5. core가 많아지면 서명으로 묶습니다.
6. 사용자 PC에서 도는 앱만 minidump로 바꿉니다.

## 다음 장 예고

[Ch 5](/blog/tools/debugging/postmortem/chapter05-cxl-device-postmortem)는 프로그램 하나의 core가 아니라 커널 메모리 전체를 담은 vmcore를 엽니다. CXL 메모리가 사라진 서버에서, 장치가 죽은 것인지 처음부터 올라오지 않은 것인지 가려냅니다.

## 관련 항목

- [Ch 1: core 생성](/blog/tools/debugging/postmortem/chapter01-core-generation) — core가 아예 남지 않을 때
- [Ch 3: GDB로 core 분석](/blog/tools/debugging/postmortem/chapter03-gdb-core-analysis) — 자동 보고서를 받은 뒤 사람이 이어서 보는 방법
- [DWARF and ELF Internals Ch 6](/blog/tools/debugging/dwarf-elf/chapter06-split-dwarf-tools) — 펌웨어의 디버그 정보를 나누고 보관하는 방법
- [GDB 매뉴얼: Separate Debug Files](https://sourceware.org/gdb/current/onlinedocs/gdb.html/Separate-Debug-Files.html), [Debuginfod Settings](https://sourceware.org/gdb/current/onlinedocs/gdb.html/Debuginfod-Settings.html)
- [`debuginfod-client-config(7)`](https://manpages.debian.org/trixie/libdebuginfod-common/debuginfod-client-config.7.en.html), [`coredumpctl(1)`](https://manpages.debian.org/trixie/systemd-coredump/coredumpctl.1.en.html)
- [GitHub Actions: 상태 확인 함수](https://docs.github.com/en/actions/reference/workflows-and-actions/expressions)
