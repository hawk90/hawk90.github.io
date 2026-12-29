---
title: "Core Dump 생성 메커니즘 — kernel의 dump path 분석"
slug: "tools/debugging/postmortem/chapter01-core-generation"
date: 2026-06-01T09:01:00
description: "서비스가 죽었는데 core가 없을 때 시그널, dumpable, 한도, core_pattern 중 어느 관문에서 사라졌는지 찾고, 다음에 죽을 때 core가 남을지 미리 점검합니다."
tags: [core-dump, linux, ulimit, systemd]
series: "Postmortem Debugging"
seriesOrder: 1
draft: false
topics: ["tools", "tools/debugging"]
---

밤사이 서비스가 SIGSEGV로 죽었습니다. core dump는 프로세스가 죽는 순간의 메모리와 레지스터를 담은 파일이라, 이것만 있으면 재현하지 못해도 원인을 좇을 수 있습니다. 그런데 파일이 없습니다. **어디에서 사라졌고, 다음에는 남게 하려면 무엇을 고쳐야 할까요?**

이 시리즈는 core를 만들고, 구조를 읽고, 분석하는 과정을 차례로 다룹니다. 첫 장은 커널이 core를 만들기까지 확인하는 네 관문을 따라가며 위 질문에 답합니다. 이미 있는 core를 여는 방법은 [GDB·LLDB Ch 7](/blog/tools/debugging/gdb-lldb/chapter07-core-dump)에 있습니다.

:::tldr
core는 시그널, dumpable, 한도, 저장할 곳의 네 관문을 모두 지나야 남습니다. 커널은 이 가운데 대부분을 **아무 로그 없이** 포기합니다. 그래서 먼저 `systemd` 로그의 `code=killed`와 `code=dumped`를 구분해 커널에서 막혔는지, 넘겨받은 쪽에서 버렸는지 가립니다. 한 관문을 고쳤다고 끝이 아니므로, 네 관문을 한꺼번에 점검합니다.
:::

셸 출력은 Debian 13.7 arm64 가상 머신(커널 6.12.116, systemd 257.13, GCC 14.2.0)의 기록입니다. 커널 동작은 같은 버전의 [`fs/coredump.c`](https://github.com/gregkh/linux/blob/v6.12.116/fs/coredump.c)로 확인했습니다. 다른 방법으로 얻은 출력은 그 자리에 적었습니다.

## 먼저 어떻게 죽었는지 본다

core를 찾기 전에, core가 생길 수 있는 죽음이었는지부터 봅니다. systemd는 서비스가 끝날 때마다 이유를 남깁니다.

```bash
journalctl -u app.service | grep 'exited, code='
```

| 로그의 `code=`와 `status=` | 뜻 | 다음에 볼 곳 |
|---|---|---|
| `code=exited` | 스스로 종료함. 시그널로 죽지 않았음 | 프로그램 로그. 오류 처리기가 `exit()`를 불렀을 수 있음 |
| `code=killed, status=9/KILL` | 밖에서 강제로 죽임 | 메모리 부족(OOM)이나 정지 시간 초과. `journalctl -k \| grep -i 'out of memory'`로 확인. 컨테이너나 서비스의 메모리 한도로 죽으면 `Memory cgroup out of memory`로 적힘 |
| `code=killed, status=11/SEGV` | SIGSEGV로 죽었고 커널이 core를 쓰지 않음 | 아래의 네 관문 |
| `code=dumped, status=11/SEGV` | 커널이 core를 쓰기 시작함 | 파일 위치, 또는 넘겨받은 프로그램의 로그 |

아래 두 줄이 이 글의 갈림길입니다. 셸이 찍는 `(core dumped)`도 `code=dumped`와 같은 정보로, 부모가 `wait()`로 받는 상태의 core 비트에서 옵니다. 이 비트는 커널이 쓰기 시작했다는 뜻이지, 온전한 파일이 남았다는 증거는 아닙니다.

## core가 지나는 네 관문

커널의 `do_coredump()`가 확인하는 순서를 그림으로 옮겼습니다.

![시그널과 dumpable을 지나면 core_pattern에 따라 갈린다. 파일 쪽은 한도와 디렉터리, 파이프 쪽은 동시 처리 수와 핸들러의 판단을 지나야 core가 남는다. 파일 쪽의 한도와 디렉터리에서 막히면 커널 로그가 없다](/images/blog/debugging/postmortem/diagrams/ch01-core-gates.svg)

붉은 글씨를 봅니다. dumpable이 꺼졌거나, 한도가 모자라거나, 파일을 열지 못하면 커널은 조용히 돌아갑니다. `dmesg`에 아무것도 없는 것이 이상한 일이 아니며, 로그를 기다리기보다 네 관문의 설정을 직접 읽어야 합니다.

### 1. 시그널

기본 동작이 Core인 시그널만 core를 만듭니다. `ulimit -c unlimited`에서 하나씩 보내 확인했습니다.

| 시그널 | 번호 | 종료 코드 | core | 흔한 원인 |
|--------|------|-----------|------|-----------|
| SIGSEGV | 11 | 139 | 생김 | NULL 역참조, 매핑되지 않은 주소 |
| SIGABRT | 6 | 134 | 생김 | `abort()`, `assert()`, 잡지 않은 C++ 예외 |
| SIGFPE | 8 | 136 | 생김 | x86의 정수 0 나누기 |
| SIGBUS | 7 | 135 | 생김 | 잘린 mmap 파일 접근, 정렬 위반 |
| SIGILL | 4 | 132 | 생김 | 손상된 코드, 잘못된 함수 포인터 |
| SIGSYS | 31 | 159 | 생김 | seccomp 위반 |
| SIGQUIT | 3 | 131 | 생김 | 터미널의 Ctrl-\ |
| SIGTRAP | 5 | 133 | 생김 | 디버거 없이 실행된 breakpoint 명령 |
| SIGXCPU | 24 | 152 | 생김 | `RLIMIT_CPU` 초과 |
| SIGXFSZ | 25 | 153 | 생김 | `RLIMIT_FSIZE` 초과 |
| SIGTERM | 15 | 143 | 없음 | 기본 동작이 Term |
| SIGINT | 2 | 130 | 없음 | 기본 동작이 Term |

종료 코드는 셸이 128에 시그널 번호를 더해 보여 주는 값입니다.

프로그램이 SIGSEGV를 직접 잡으면 이야기가 달라집니다. 크래시 리포터나 언어 런타임이 핸들러를 등록하고, 그 안에서 로그를 찍은 뒤 `_exit()`를 부르면 core가 생기지 않습니다. 이때 systemd 로그는 `code=exited`입니다. 핸들러가 기본 동작을 되살리고 시그널을 다시 일으키면 core가 남습니다.

무시(`SIG_IGN`)는 경우가 나뉩니다. 잘못된 메모리 접근처럼 CPU가 일으킨 오류라면, 커널이 무시 설정을 기본 동작으로 되돌리고 죽입니다. 하지만 `kill -QUIT`처럼 다른 프로세스가 보낸 시그널은 그대로 무시됩니다. 비대화형 bash가 `&`로 띄운 자식이 그런 경우로, SIGINT와 SIGQUIT를 무시한 채 시작합니다. 멈춘 서비스에 SIGQUIT를 보내 core를 뜨려 한다면 먼저 확인할 일입니다.

### 2. dumpable

프로세스마다 메모리를 밖에 내보여도 되는지 나타내는 값이 있습니다. 비밀번호나 키를 다루는 프로그램은 이것을 스스로 끕니다.

```c title="nodump.c"
#include <stdio.h>
#include <sys/prctl.h>

int main(int argc, char **argv) {
    if (argc > 1 && prctl(PR_SET_DUMPABLE, 0) == -1) return 1;
    printf("PR_GET_DUMPABLE=%d, set 2 -> %d\n",
           prctl(PR_GET_DUMPABLE), prctl(PR_SET_DUMPABLE, 2));
    fflush(stdout);
    *(volatile int *)0 = 0;
}
```

```text
$ ./nodump
PR_GET_DUMPABLE=1, set 2 -> -1
Segmentation fault (core dumped)
$ ./nodump off
PR_GET_DUMPABLE=0, set 2 -> -1
Segmentation fault
```

끈 쪽은 core가 없습니다. 값 2도 있지만 프로그램이 직접 고를 수는 없어서, 값 2는 거부됐습니다(-1).

값 2는 커널이 정합니다. setuid 프로그램, file capability가 붙은 프로그램, 읽기 권한 없이 실행만 되는 프로그램을 띄우면 커널이 dumpable을 `fs.suid_dumpable` 값으로 바꿉니다. root로 시작한 daemon이 스스로 `setuid()`를 불러 권한을 내려놓을 때도 그렇습니다. unit의 `User=`는 다릅니다. systemd가 사용자를 바꾼 뒤에 프로그램을 실행하므로 dumpable이 1로 시작합니다. 일반 사용자가 root 소유 setuid 프로그램을 실행해 비교했습니다.

| `fs.suid_dumpable` | `core_pattern` | 결과 |
| --- | --- | --- |
| 0 | `core` | core 없음 |
| 2 | `core` (상대 경로) | core 없음. 커널 로그 `this process can only dump core to a fully qualified path, skipping core dump` |
| 2 | `/var/crash/core.%e.%p` | core 생김. 소유자 root, 권한 0600 |

값 2는 절대 경로나 파이프로만 dump를 허용한다는 뜻입니다. 이때 커널은 죽는 프로세스가 아니라 root의 권한으로, 호스트의 `/`에서 경로를 찾아 엽니다. 다른 사용자의 파일을 덮지 않으려고, 같은 이름의 파일이 이미 있으면 포기합니다. 그래서 이름에 PID를 넣습니다. 서비스가 1024보다 작은 포트를 쓰려고 실행 파일에 `setcap`을 걸었다면 이 관문에 해당합니다. 그런 서비스에서 core가 없다면 `sysctl fs.suid_dumpable`부터 봅니다.

### 3. 한도 (파일 방식)

`RLIMIT_CORE`는 core 파일의 최대 크기입니다. 프로세스에 적용되는 soft 값과, 일반 사용자가 올릴 수 있는 상한인 hard 값이 있습니다. Debian 13 기본 이미지에서 soft는 0, hard는 unlimited였습니다. 커널은 soft가 한 페이지(보통 4 KB)보다 작으면 포기합니다.

셸의 `ulimit -c unlimited`는 그 셸과 자식에만 적용됩니다. systemd가 띄운 서비스는 셸을 거치지 않으므로 unit에 적습니다.

```ini
[Service]
LimitCORE=infinity
```

로그인하는 사용자에게 계속 적용하려면 `/etc/security/limits.d/`에 `* soft core unlimited`를 둡니다.

0이 아니라고 충분한 것도 아닙니다. 한도를 4 KB로 두고 같은 프로그램을 죽이면 286,720바이트여야 할 core가 4,128바이트에서 잘립니다. 커널은 실제로 쓴 바이트만 한도와 비교하고 정렬 때문에 건너뛴 자리는 세지 않으므로, 파일이 한도보다 조금 클 수 있습니다. 셸은 두 번 모두 `(core dumped)`를 찍었습니다.

```text
$ ls -l core.*
-rw------- 1 root root 286720 Nov 16 05:46 core.2147
-rw------- 1 root root   4128 Nov 16 05:46 core.2148
```

> ⚠️ core에는 프로세스 메모리가 그대로 들어갑니다. 비밀번호, 토큰, 고객 데이터도 함께입니다. 한도를 열기 전에 저장할 디렉터리의 권한과 지울 날짜를 정합니다.

### 4. 저장할 곳 (파일 방식)

`/proc/sys/kernel/core_pattern`이 파일 이름을 정합니다. 커널 기본값은 `core`이고, `core_uses_pid`가 1이면 `core.<pid>`가 됩니다. 경로가 상대적이면 **죽는 프로세스의 작업 디렉터리**에 생깁니다.

dumpable이 1이면 커널은 이 파일을 죽는 프로세스의 권한으로 엽니다. 디렉터리가 없거나 쓸 수 없으면 끝이고, 로그도 없습니다. 절대 경로로 적어도 그 프로세스가 보는 파일 시스템 안에서 찾습니다. 그래서 `/tmp/core.%p`로 정한 서버에서 unit에 `PrivateTmp=yes`가 있으면 core는 그 서비스 전용 `/tmp`에 생깁니다. `ProtectSystem=strict`이면 대부분의 디렉터리가 읽기 전용이라 열지 못합니다. 디스크가 가득 차면 파일은 생기지만 잘립니다.

`/proc`에 쓴 값은 재부팅하면 사라집니다. 남기려면 `/etc/sysctl.d/`에 파일로 적습니다. systemd가 부팅할 때 이 디렉터리를 읽습니다. 디렉터리의 권한 1733은 누구나 파일을 만들 수 있지만 목록은 root만 보게 합니다.

```bash
sysctl kernel.core_pattern                      # write down the old value first
sudo install -d -m 1733 /var/crash
echo 'kernel.core_pattern=/var/crash/core.%e.%P' | sudo tee /etc/sysctl.d/60-core.conf
sudo sysctl -p /etc/sysctl.d/60-core.conf
```

> ⚠️ 이 값은 서버의 모든 프로세스와 컨테이너에 적용됩니다. 이미 `|`로 시작하는 값이 있으면 그 핸들러가 더는 core를 받지 못하므로, 바꾸기 전에 누가 쓰는지 확인합니다. 되돌릴 때는 이 파일을 지우고 적어 둔 값을 `sysctl -w`로 다시 넣습니다.

이름에는 지정자를 넣을 수 있습니다. 거의 다 넣어 본 결과입니다.

```text
# echo "/var/crash/core.%e.%p.%P.%s.%t.%E.%c.%d.%C" > /proc/sys/kernel/core_pattern
# bash -c "ulimit -c unlimited; exec ./a_really_long_program_name"
# ls /var/crash/
core.a_really_long_p.2154.2154.11.1794807999.!root!c1!a_really_long_program_name.18446744073709551615.1.1
```

| 지정자 | 의미 |
|------|------|
| `%p` / `%P` | PID. 프로세스가 속한 PID namespace 기준 / 호스트 기준 |
| `%i` / `%I` | dump를 일으킨 스레드의 TID. 같은 구분 |
| `%u` / `%g` | 실제 UID / GID |
| `%s` / `%t` | 시그널 번호 / dump 시각(UNIX epoch 초) |
| `%h` | 호스트 이름 |
| `%e` | `comm` 값. 15글자에서 잘림 |
| `%f` / `%E` | 실행 파일 이름 / 전체 경로(`/`는 `!`로 바뀜) |
| `%c` / `%d` / `%C` | soft 한도 / dumpable 값 / 실행 중이던 CPU |
| `%F` | 파이프 방식에서 죽는 프로세스를 가리키는 pidfd의 번호. 6.12.116에는 있고 6.12에는 없음 |

namespace는 PID 번호나 마운트를 프로세스 무리마다 따로 보이게 하는 커널 기능이고, 컨테이너가 이것으로 만들어집니다. 컨테이너마다 PID 1, 2가 반복되므로 파일 이름에는 `%P`를 씁니다. `core_pattern` 자체는 호스트에 하나뿐입니다. 컨테이너 안에서 바꿀 수 있다면 호스트 설정을 바꾸는 것입니다.

### 파이프 방식은 관문이 다르다

`core_pattern`이 `|`로 시작하면 커널이 그 뒤의 프로그램을 호스트의 root로 실행하고 core를 표준 입력으로 보냅니다. 받은 인자와 크기를 기록하는 핸들러를 걸고, 한도를 0으로 둔 채 죽였습니다.

```bash title="/usr/local/bin/core-handler"
#!/bin/sh
# log the arguments and the stdin size that a core_pattern handler receives
{ echo "argv: $*"; echo "uid=$(id -u) cwd=$(pwd)"; echo "bytes=$(wc -c)"; } > /var/crash/handler.log
```

```text
# echo "|/usr/local/bin/core-handler %p %P %i %I %e %s %c" > /proc/sys/kernel/core_pattern
# bash -c "ulimit -c 0; exec ./segv"
# cat /var/crash/handler.log
argv: 2159 2159 2159 2159 segv 11 0
uid=0 cwd=/
bytes=286720
```

한도가 0인데 전부 들어왔습니다. 커널은 파이프에 한도를 적용하지 않고 `%c`로 알려 주기만 합니다. 디렉터리 권한도 죽은 프로세스와 상관이 없습니다. 따를지 말지는 핸들러가 정합니다.

대신 `core_pipe_limit`이라는 관문이 있습니다. 동시에 처리할 dump 수이고, 넘으면 버립니다. 다행히 이 경우는 커널 로그가 남습니다.

```text
[  210.259659] coredump: 2218(segv): over core_pipe_limit, skipping core dump
```

값 0은 수를 제한하지 않는 대신, 핸들러가 끝날 때까지 기다리지도 않습니다. core를 다 읽은 뒤 2초 쉬고 `/proc/<pid>/comm`을 읽는 핸들러로 차이를 쟀습니다.

```text
limit=0 segv-exit-after=0.00s bytes=286720 comm=cat: /proc/2194/comm: No such file or directory
limit=1 segv-exit-after=2.00s bytes=286720 comm=segv
```

핸들러를 직접 만들어 `/proc/<pid>`를 읽으려면 1 이상이 필요합니다. 어느 값이든 핸들러가 표준 입력을 읽지 않고 멈추면, 죽는 프로세스도 그 자리에 묶이고 서비스 재시작도 밀립니다.

## 서비스 하나를 끝까지 따라가기

처음의 서비스로 돌아갑니다. unit은 이렇고, 서버는 `systemd-coredump`를 설치하지 않은 Debian 13입니다.

```ini
[Service]
User=app
ExecStart=/usr/local/bin/app
```

로그가 `code=killed, status=11/SEGV`였으니 커널의 관문에서 막혔습니다. 관문을 하나씩 추측하지 않고 한꺼번에 읽는 스크립트를 만들었습니다. 다시 떠 있는 서비스의 `/proc/<pid>`를 읽어, 지금 SIGSEGV를 만나면 어느 관문에서 막힐지 찾습니다. 프로세스를 멈추거나 건드리지 않습니다.

<details>
<summary>corecheck.py</summary>

```python title="corecheck.py"
#!/usr/bin/env python3
"""corecheck.py PID - would this running process leave a core if it hit SIGSEGV now?
Run as root. A second argument replaces / so that a saved copy of /proc can be checked."""
import os
import sys

pid, root = sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else "/"
proc = os.path.join(root, "proc", pid)
blocked = []

def read(*parts):
    with open(os.path.join(*parts)) as f:
        return f.read()

def gate(name, ok, detail):
    print(f"{'pass' if ok else 'STOP'}  {name:<10}{detail}")
    if not ok:
        blocked.append(name)

status = dict(line.split(":\t", 1) for line in read(proc, "status").splitlines() if ":\t" in line)
euid, egid = int(status["Uid"].split()[1]), int(status["Gid"].split()[1])
groups = {egid, *map(int, status["Groups"].split())}
soft = next(l for l in read(proc, "limits").splitlines() if l.startswith("Max core file size")).split()[4]
pattern = read(root, "proc/sys/kernel/core_pattern").strip()
allowed = soft == "unlimited" or int(soft) >= os.sysconf("SC_PAGE_SIZE")

caught = int(status["SigCgt"], 16) >> (11 - 1) & 1            # bit N-1 is signal N
gate("signal", not caught, "SIGSEGV has a handler; read what it does" if caught else "SIGSEGV keeps its default action")

owner = os.stat(os.path.join(proc, "limits")).st_uid          # root owns it unless dumpable is 1
as_root = False                                               # with dumpable 2 the kernel itself writes, as root
if euid == 0:
    print("  ?   dumpable  cannot be told from outside for a root process")
elif owner != euid and pattern.startswith(("|", "/")) and read(root, "proc/sys/fs/suid_dumpable").strip() == "2":
    as_root = True
    print("  ?   dumpable  2 leaves a core (setuid, setcap, dropped root), 0 does not (PR_SET_DUMPABLE)")
else:
    gate("dumpable", owner == euid, "1" if owner == euid else "not 1: setuid, setcap, dropped root or PR_SET_DUMPABLE")

if pattern.startswith("|"):
    handler = pattern[1:].split()[0]
    gate("handler", os.access(os.path.join(root, handler.lstrip("/")), os.X_OK), handler)
    if "systemd-coredump" in handler:
        gate("limit", allowed, f"soft {soft}: systemd-coredump follows it")
    else:
        print(f"  ?   limit     soft {soft}: the kernel ignores it, the handler may not")
else:
    gate("limit", allowed, f"soft {soft}")
    base = os.path.join(proc, "root" if pattern.startswith("/") else "cwd")   # as the process sees them
    folder = os.path.dirname(pattern).strip("/")
    where = os.path.join(root if as_root else base, folder)
    shown = os.path.dirname(pattern) or os.readlink(os.path.join(proc, "cwd"))
    if not os.path.isdir(where):
        gate("directory", False, f"{shown} does not exist for this process")
    else:
        def may(path, want):                                  # want: 1 = pass through, 3 = also create files
            st = os.stat(path)
            shift = 6 if st.st_uid == euid else 3 if st.st_gid in groups else 0
            return euid == 0 or as_root or st.st_mode >> shift & want == want
        names = folder.split("/")
        ok = may(where, 3) and all(may(os.path.join(base, *names[:i]), 1) for i in range(1, len(names)))
        ok = ok and not os.statvfs(where).f_flag & os.ST_RDONLY
        gate("directory", ok, f"{shown} is {'' if ok else 'not '}writable for uid {0 if as_root else euid}")

print("no core: " + ", ".join(blocked) if blocked else "no blocker found; kill it once on a test host to be sure")
sys.exit(bool(blocked))
```

</details>

실제 서버에서는 `sudo python3 corecheck.py $(systemctl show -P MainPID app.service)`로 실행합니다. 아래는 위 unit이 만들 상태를 흉내 낸 `/proc` 파일을 두고 돌린 출력입니다. 실제 서비스의 기록이 아닙니다.

```text
# python3 corecheck.py 700        # as shipped: LimitCORE not set
pass  signal    SIGSEGV keeps its default action
pass  dumpable  1
STOP  limit     soft 0
STOP  directory / is not writable for uid 990
no core: limit, directory
# python3 corecheck.py 700        # after LimitCORE=infinity
pass  signal    SIGSEGV keeps its default action
pass  dumpable  1
pass  limit     soft unlimited
STOP  directory / is not writable for uid 990
no core: directory
# python3 corecheck.py 700        # after WorkingDirectory=/var/lib/app
pass  signal    SIGSEGV keeps its default action
pass  dumpable  1
pass  limit     soft unlimited
pass  directory /var/lib/app is writable for uid 990
no blocker found; kill it once on a test host to be sure
```

첫 결과에 막힌 곳이 둘입니다. 검색에서 흔히 나오는 대로 `LimitCORE=infinity`만 넣고 기다렸다면, 다음에 죽었을 때도 core가 없었을 것입니다. systemd 서비스의 작업 디렉터리는 따로 적지 않으면 `/`이고, `app` 사용자는 여기에 쓸 수 없기 때문입니다. 두 관문을 함께 엽니다.

```ini
[Service]
User=app
ExecStart=/usr/local/bin/app
LimitCORE=infinity
StateDirectory=app
WorkingDirectory=/var/lib/app
```

`StateDirectory=app`은 `/var/lib/app`을 `app` 사용자 소유로 만들어 줍니다. 프로그램이 상대 경로로 파일을 여닫는다면 `WorkingDirectory`를 바꿀 때 함께 영향을 받으니 확인합니다. 서비스가 여럿이면 unit마다 고치기보다 다음 절의 `systemd-coredump`가 낫습니다.

unit을 고친 뒤 `systemctl daemon-reload`와 `systemctl restart app.service`를 실행하고, `corecheck.py`를 새 PID로 다시 돌립니다. 그다음 한 번 일부러 죽여 확인합니다. 시험 서버에서 `systemctl kill -s SEGV app.service`를 보내고, 로그가 `code=dumped`로 바뀌었는지와 파일이 생겼는지를 봅니다.

막힌 곳이 없다는 출력은 core가 남는다는 보장이 아닙니다. 스크립트가 보지 못하는 것이 있습니다.

- ACL이나 SELinux 같은 추가 권한
- 디스크 여유 공간과 `RLIMIT_FSIZE`
- `systemd-coredump`의 `Storage=none`과 크기 제한
- root 프로세스의 dumpable. 사용자를 바꾼 프로세스도 `fs.suid_dumpable`이 2이면 밖에서 0과 2를 구분할 수 없어 `?`로 적습니다.

컨테이너 안이 아니라 호스트에서 실행합니다. 핸들러가 호스트에서 돌고, `core_pattern`도 호스트의 값이기 때문입니다. `STOP  signal`은 핸들러가 있다는 뜻일 뿐이라, 핸들러가 시그널을 다시 일으키면 core가 남습니다.

## systemd-coredump에 맡기기

`apt install systemd-coredump` 한 번으로 네 관문의 설정이 함께 바뀝니다. 설치 전후를 읽은 값입니다.

| 항목 | 설치 전 | 설치 후 |
| --- | --- | --- |
| `kernel.core_pattern` | `core` | 파이프(아래) |
| `kernel.core_pipe_limit` | 0 | 16 |
| `fs.suid_dumpable` | 0 | 2 |
| 서비스의 기본 soft 한도 | 0 | infinity |
| 로그인 셸의 soft 한도 | 0 | infinity |

```text
|/usr/lib/systemd/systemd-coredump %P %u %g %s %t %c %h %d %F
```

core는 root만 관리하는 `/var/lib/systemd/coredump/`에 압축되어 모입니다. 286,720바이트가 약 16 KB가 됐습니다. 디렉터리 관문이 사라지고, setuid 프로그램도 남습니다. 프로세스가 죽은 자리와 무관하게 `coredumpctl`로 찾을 수 있다는 점도 큽니다.

**한도 관문은 남아 있습니다.** 커널은 한도를 무시하지만 systemd-coredump가 `%c`를 보고 따릅니다. `ulimit -c 0` 셸, `ulimit -c unlimited` 셸, 서비스에서 한 번씩 죽인 목록입니다.

```text
$ coredumpctl list
TIME                         PID UID GID SIG     COREFILE EXE                   SIZE
Mon 2026-11-16 05:52:44 UTC 2762   0   0 SIGSEGV none     /usr/local/bin/server    -
Mon 2026-11-16 05:52:44 UTC 2766   0   0 SIGSEGV present  /usr/local/bin/server  16K
Mon 2026-11-16 05:52:44 UTC 2806   0   0 SIGSEGV present  /usr/local/bin/server  16K
```

첫 줄은 `none`이고, journal에 이유가 있습니다.

```text
systemd-coredump[2764]: Resource limits disable core dumping for process 2762 (server).
systemd-coredump[2764]: Process 2762 (server) of user 0 terminated abnormally without generating a coredump.
```

`COREFILE`이 `missing`이면 저장했다가 지운 것입니다. `/etc/systemd/coredump.conf.d/`에 둔 설정으로 크기와 보관량을 바꿉니다. 자주 바꾸는 값만 적습니다.

| 키 | 기본값 | 의미 |
| --- | --- | --- |
| `Storage=` | `external` | `external`은 파일로, `journal`은 journal 안에, `none`은 저장하지 않음 |
| `ProcessSizeMax=` | 32G (64비트) | 이보다 큰 core는 스택 트레이스를 만들지 않음 |
| `ExternalSizeMax=` | 32G (64비트) | 파일로 저장할 최대 크기 |
| `MaxUse=` | 디스크의 10%, 최대 4 GB | 넘으면 오래된 core부터 지움 |
| `KeepFree=` | 디스크의 15%, 최대 4 GB | 남겨 둘 여유 공간 |

보관량과 별개로 2주가 지난 파일은 `systemd-tmpfiles`가 지웁니다. 조사할 core는 `coredumpctl dump -o`로 꺼내 둡니다. `coredumpctl`로 목록을 거를 때는 PID나 실행 파일 이름을 그대로 적거나, `COREDUMP_UNIT=app.service`처럼 journal 필드 이름을 씁니다. `PID=2766` 같은 짧은 이름은 `No coredumps found.`로 끝나므로 core가 없다고 오해하기 쉽습니다.

## coredump_filter — 영역 선택

core가 남았는데 필요한 메모리가 빠져 있을 수도 있습니다. `/proc/<pid>/coredump_filter`가 어떤 종류의 메모리를 담을지 비트로 고릅니다. Debian 13의 기본값은 `0x33`입니다.

| 비트 | 영역 | `0x33`에 포함 |
|------|------|---|
| 0 | anonymous private (heap, stack) | 예 |
| 1 | anonymous shared | 예 |
| 2 | file-backed private (`.so`의 코드, `MAP_PRIVATE` 파일) | |
| 3 | file-backed shared | |
| 4 | ELF headers | 예 |
| 5 | private huge pages | 예 |
| 6 | shared huge pages | |
| 7 / 8 | private / shared DAX pages | |

파일에서 온 내용은 디스크에서 다시 구할 수 있어 뺍니다. 다만 `MAP_PRIVATE` 매핑이라도 프로그램이 쓴 적이 있으면 비트 0으로 담깁니다. 장치 레지스터를 매핑한 영역은 어떤 비트를 켜도 담기지 않습니다.

anonymous 메모리를 채우고 256 MB 파일을 `MAP_PRIVATE`로 읽은 뒤 `abort()`하는 프로그램으로 크기를 쟀습니다.

| 필터 | anonymous | 옵션 | core 크기 |
| --- | --- | --- | --- |
| `0x33` | 64 MB | | 67,395,584 B |
| `0x37` (비트 2 추가) | 64 MB | | 337,743,872 B |
| `0x33` | 1024 MB | | 1,074,028,544 B |
| `0x33` | 1024 MB | `MADV_DONTDUMP` | 286,720 B |

큰 캐시를 heap에 두는 프로그램은 필터로 줄일 수 없습니다. 그 영역에만 `madvise(MADV_DONTDUMP)`를 겁니다. 비트 0을 끄면 스택까지 사라져 콜스택을 볼 수 없습니다.

필터는 `fork()`와 `execve()`를 지나도 이어지므로 셸에서 값을 쓰고 실행하면 됩니다. systemd 서비스는 unit에 `CoredumpFilter=default private-file-backed`처럼 적습니다. 이 서비스의 필터는 `00000037`이었습니다.

```bash
sh -c 'echo 0x37 > /proc/self/coredump_filter; exec ./big 64 data.bin'
```

## core가 재시작을 늦추는 만큼

core를 쓰는 동안 프로세스는 끝나지 않고, systemd도 서비스를 다시 띄우지 않습니다. 2 GB를 채우고 `abort()`하는 프로그램으로 쟀습니다. 메모리를 채우는 시간이 포함되어 있으므로 `0x00` 행과의 차이를 봅니다.

| 필터 | core 크기 | 실행 전체 시간 (세 번) |
| --- | --- | --- |
| `0x00` | 24,576 B | 0.23 s, 0.09 s, 0.10 s |
| `0x33` | 2,147,770,368 B | 5.28 s, 3.59 s, 1.63 s |

이 가상 머신에서는 약 1.5~5초가 더 걸렸습니다. 디스크마다 다르므로 자기 서버에서 재야 합니다. 재시작이 급한 서비스라면 core를 끄기 전에, 큰 캐시에 `MADV_DONTDUMP`를 거는 쪽을 먼저 봅니다. 살아 있는 프로세스에서 `gcore`로 뜰 때도 멈춥니다. 메모리 1 GB를 쓰는 프로세스가 1.8초 멈췄습니다.

## ASan / TSan과 core

[ASan](/blog/tools/debugging/sanitizers/chapter02-asan-ubsan)으로 빌드한 프로그램은 앞의 관문을 다 열어도 core가 없습니다. 막는 쪽이 커널이 아니라 라이브러리이기 때문입니다. 해제한 메모리를 읽는 프로그램을 `ulimit -c unlimited`에서 옵션만 바꿔 돌렸습니다.

| `ASAN_OPTIONS` | 종료 코드 | core |
| --- | --- | --- |
| (없음) | 1 | 없음 |
| `abort_on_error=1` | 134 | 없음 |
| `abort_on_error=1:disable_coredump=0` | 134 | 48,123,904 B (디스크 사용 6,760 KB) |
| 위에 `use_madv_dontdump=0` 추가 | — | 120초 뒤에도 쓰는 중이라 강제 종료 |

첫 줄은 시그널 관문입니다. 보고서를 찍고 `_exit()`로 끝나므로 시그널이 없습니다. 둘째 줄은 한도 관문입니다. libasan이 시작할 때 자기 soft 한도를 0으로 내립니다. 그래서 두 옵션이 다 필요합니다.

마지막 옵션은 켜지 않습니다. ASan이 메모리 상태를 기록하려고 예약한 거대한 주소 영역까지 core에 담게 되어, 강제로 끝냈을 때 겉보기 크기가 7.1 TB였습니다.

## 가장 흔한 함정 — 왜 core가 안 떨어지나

증거에서 원인으로 가는 순서입니다. 위에서부터 봅니다.

| 증거 | 막힌 곳 | 고치는 법 |
|---|---|---|
| `code=exited` | 시그널. 핸들러나 ASan이 `_exit()`로 끝냄 | 핸들러가 시그널을 다시 일으키게 함. ASan은 두 옵션 |
| `code=killed`이고 `9/KILL`, `15/TERM` | 시그널. core를 만들지 않는 종류 | 죽인 쪽을 찾음. 멈춤을 조사하려면 `gcore` |
| `code=killed`, `11/SEGV`, 커널 로그에 `core_pipe_limit` | 파이프 처리 수 | 값을 올리거나, 연달아 죽는 원인을 먼저 고침 |
| `code=killed`, `11/SEGV`, 커널 로그에 `fully qualified path` | dumpable 2와 상대 경로 | `core_pattern`을 절대 경로나 파이프로 |
| `code=killed`, `11/SEGV`, 커널 로그에 `pipe failed` | 핸들러를 실행하지 못함 | `core_pattern`에 적힌 프로그램이 있는지 확인 |
| `code=killed`, `11/SEGV`, 커널 로그 없음 | dumpable 0, 한도, 디렉터리 중 하나 | `corecheck.py`로 셋을 구분 |
| `code=dumped`, `coredumpctl`이 `none` | 핸들러가 한도 0을 따름 | unit에 `LimitCORE=infinity` |
| `code=dumped`, `coredumpctl`이 `missing` | 저장 뒤 지워짐 | `MaxUse=`, `KeepFree=`를 늘리고 바로 꺼냄 |
| `code=dumped`인데 파일 방식 | 다른 곳에 있거나 잘림 | 작업 디렉터리, `PrivateTmp`, 파일 크기와 한도 확인 |

한 번에 모으는 명령입니다.

```bash
journalctl -u app.service | grep 'exited, code='   # how did it die?
journalctl -k | grep -i coredump                   # did the kernel complain?
sysctl kernel.core_pattern fs.suid_dumpable kernel.core_pipe_limit
coredumpctl list                                   # only with systemd-coredump
```

자식 프로세스만 죽었다면 `exited, code=` 줄이 없습니다. 부모는 계속 돌고, core는 자식의 PID로 생깁니다. `systemd-coredump`를 쓴다면 `coredumpctl list`에 그 PID가 보입니다. 파일 방식이라면 부모가 `waitpid()`로 받은 상태를 `WCOREDUMP()`로 확인해 로그에 남기게 합니다.

## 정리

- `code=killed`면 커널의 관문에서, `code=dumped`면 그 뒤에서 사라졌습니다. 여기서 볼 곳이 반으로 줄어듭니다.
- dumpable, 한도, 디렉터리에서 막히면 로그가 없습니다. 설정을 직접 읽습니다.
- `LimitCORE=infinity`만으로는 모자랄 수 있습니다. 파일 방식에서는 죽는 프로세스가 쓸 수 있는 디렉터리도 필요합니다.
- 파이프 방식은 커널이 한도를 무시하지만 systemd-coredump가 다시 따릅니다.
- 다음에 죽기를 기다리지 말고, 고친 뒤 시험 서버에서 한 번 죽여 확인합니다.

## 다음 장 예고

Ch 2에서는 이렇게 만든 core 파일을 열어, 죽은 이유와 레지스터와 메모리가 파일의 어디에 들어 있는지 따라갑니다.

## 관련 항목

- [Ch 2: ELF core 포맷](/blog/tools/debugging/postmortem/chapter02-elf-core-format) — 이 장에서 만든 core의 내부 구조
- [GDB·LLDB Ch 7: core dump](/blog/tools/debugging/gdb-lldb/chapter07-core-dump) — core를 열어 원인을 좁히는 순서
- [Ch 4: debuginfod와 자동화](/blog/tools/debugging/postmortem/chapter04-debuginfod-minidump-automation) — 운영 서버의 core를 자동으로 분석하는 방법
- [Linux 6.12.116 `fs/coredump.c`](https://github.com/gregkh/linux/blob/v6.12.116/fs/coredump.c) — `do_coredump()`와 `format_corename()`
- [`core(5)`](https://man7.org/linux/man-pages/man5/core.5.html), [`signal(7)`](https://man7.org/linux/man-pages/man7/signal.7.html), [`PR_SET_DUMPABLE(2const)`](https://man7.org/linux/man-pages/man2/PR_SET_DUMPABLE.2const.html)
- [`coredump.conf(5)`](https://www.freedesktop.org/software/systemd/man/257/coredump.conf.html), [`systemd.exec(5)`](https://www.freedesktop.org/software/systemd/man/257/systemd.exec.html) — `LimitCORE=`, `WorkingDirectory=`, `CoredumpFilter=`
