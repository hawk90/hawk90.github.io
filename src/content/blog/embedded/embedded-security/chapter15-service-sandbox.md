---
title: "서비스 하나가 뚫리면 어디까지 갈까 — systemd 샌드박스로 가두기"
slug: "embedded/embedded-security/chapter15-service-sandbox"
date: 2026-12-31T17:40:00
description: "작은 네트워크 서비스 하나가 뚫렸다고 치고, 그 자리에서 무엇을 만질 수 있는지 열네 가지로 재어 봅니다. 전용 사용자, capability, systemd 샌드박스와 seccomp을 적용해 다시 재고, 서비스를 망가뜨린 옵션을 찾는 방법까지 정리합니다."
tags: [embedded-security, systemd, sandbox, seccomp, capabilities]
series: "Embedded Security"
seriesOrder: 15
draft: true
topics: ["embedded"]
---

## 한 줄 요약

> **버그를 모두 막을 수는 없으니, 뚫렸을 때 만질 수 있는 것을 줄입니다.** root로 돌던 서비스를 전용 사용자로 바꾸고 유닛 파일에 서른 줄쯤 더하면 디스크, 설정, 시계, 다른 프로세스가 손에서 빠져나갑니다. 프로그램은 거의 고치지 않습니다.

## 버그 하나의 크기

보드에 센서 값을 보여 주는 작은 웹 서비스가 있습니다. I2C 센서를 읽어 80번 포트로 답하는 40줄짜리 프로그램입니다. 80번 포트와 `/dev/i2c-0`을 열려고 root로 돌립니다.

```ini title="sensord.service (고치기 전)"
[Unit]
Description=Sensor web service

[Service]
Environment=SENSOR_BUS=/dev/i2c-0
ExecStart=/usr/bin/python3 /usr/local/bin/sensord.py
```

이 서비스가 쓰는 라이브러리에서 원격 코드 실행 취약점이 나왔습니다. [Ch 10](/blog/embedded/embedded-security/chapter10-sdlc)의 절차대로 패치를 내보내겠지만, 그 전에 뚫린 기기가 있을 수 있습니다. 그때 공격자가 얻는 것은 센서 값 하나일까요, 기기 전체일까요?

답은 버그가 아니라 이 유닛 파일이 정합니다. 코드를 실행하게 된 공격자는 **그 프로세스의 권한**을 그대로 물려받기 때문입니다.

### 실습 환경

QEMU 11.2.0의 arm64 VM, Debian 13, systemd 257, 커널 `6.12.123+deb13-arm64`입니다. 센서는 커널의 `i2c-stub`으로 흉내 냈습니다. Debian이 이 모듈을 넣어 주지 않아 v6.12 소스의 `drivers/i2c/i2c-stub.c`를 고치지 않고 모듈로 빌드했습니다. 실제 공격 코드는 쓰지 않습니다. 대신 서비스와 똑같은 설정에서 도는 점검 프로그램 [`reach.py`](#reachpy)를 만들었습니다. 파일을 열어 보거나 빈 파일을 만들었다 지우는 것처럼 해가 없는 시험만 합니다.

유닛의 `ExecStart`만 바꾼 `reach.service`를 만들어 돌립니다.

```bash
sed 's#^ExecStart=.*#ExecStart=/usr/bin/python3 /usr/local/bin/reach.py#
     s#^\[Service\]#[Service]\nType=oneshot\nSystemCallErrorNumber=EPERM#' \
    /etc/systemd/system/sensord.service | sudo tee /etc/systemd/system/reach.service
sudo systemctl daemon-reload; sudo systemctl start reach; journalctl -u reach -o cat
```

`SystemCallErrorNumber=EPERM`은 금지된 시스템 콜에서 죽지 않고 다음 시험으로 넘어가게 하려고 점검 때만 넣었습니다.

## 고치기 전에 닿는 곳

```text
uid 0
  YES  read password hashes (/etc/shadow)
  YES  change a system program (/usr/bin)
  YES  change its own configuration (/etc)
  YES  read the whole disk (/dev/vda)
  YES  change kernel settings (/proc/sys)
  YES  set the clock
  YES  see other processes
  YES  signal PID 1
  YES  sniff the network (AF_PACKET)
  YES  make a user namespace
  YES  start a shell
  YES  connect to another host
  YES  use the sensor (/dev/i2c-*)
  YES  write its own state
```

열네 가지가 모두 됩니다. 이 서비스에 필요한 것은 마지막 두 줄과 포트 80뿐입니다. 나머지 열두 줄은 아무도 쓰지 않으면서 공격자에게만 열려 있습니다. 특히 `/usr/bin`을 바꿀 수 있으면 재부팅해도 남고, 디스크를 통째로 읽으면 Ch 14의 암호화도 켜져 있는 동안은 소용이 없습니다.

## 필요한 것만 남깁니다

순서는 "무엇이 필요한가"를 먼저 적고 나머지를 닫는 것입니다. 이 서비스는 포트 80, `/dev/i2c-0`, `/var/lib/sensord`, 로컬 네트워크가 필요합니다.

```bash
sudo useradd -r -s /usr/sbin/nologin sensord
```

```ini title="sensord.service (고친 뒤)"
[Unit]
Description=Sensor web service

[Service]
Environment=SENSOR_BUS=/dev/i2c-0
ExecStart=/usr/bin/python3 /usr/local/bin/sensord.py
Nice=5

# who it is
User=sensord
AmbientCapabilities=CAP_NET_BIND_SERVICE
CapabilityBoundingSet=CAP_NET_BIND_SERVICE
NoNewPrivileges=yes

# what it may write: only /var/lib/sensord
ProtectSystem=strict
StateDirectory=sensord
StateDirectoryMode=0700
UMask=0077
ProtectHome=yes
PrivateTmp=yes

# which devices: only the sensor bus
DevicePolicy=closed
DeviceAllow=/dev/i2c-0 rw
SupplementaryGroups=i2c

# who it may talk to: the local network
RestrictAddressFamilies=AF_INET AF_INET6
IPAddressDeny=any
IPAddressAllow=localhost 192.168.7.0/24

# what it may see and ask of the kernel
ProtectProc=invisible
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectKernelLogs=yes
ProtectControlGroups=yes
ProtectClock=yes
ProtectHostname=yes
RestrictNamespaces=yes
RestrictRealtime=yes
RestrictSUIDSGID=yes
LockPersonality=yes
MemoryDenyWriteExecute=yes
SystemCallArchitectures=native
SystemCallFilter=@system-service
SystemCallFilter=~@privileged @resources
MemoryMax=64M
TasksMax=16
```

여섯 묶음의 뜻입니다.

- **누구인가.** root를 버립니다. 1024보다 작은 포트를 여는 권한은 `CAP_NET_BIND_SERVICE` 하나로 받습니다. capability는 root의 권한을 쪼갠 조각입니다. `NoNewPrivileges`는 setuid 프로그램을 실행해도 권한이 늘지 않게 합니다.
- **어디에 쓰나.** `ProtectSystem=strict`는 파일 시스템 전체를 읽기 전용으로 보여 줍니다. `StateDirectory`가 `/var/lib/sensord`를 만들고 거기만 쓰게 합니다.
- **어떤 장치인가.** I2C 버스 하나만 허용합니다. `/dev/i2c-0`은 그룹이 `i2c`이고 권한이 660이어야 합니다. 이 VM에서는 `root` 전용이라 `chgrp i2c /dev/i2c-0; chmod 660 /dev/i2c-0`을 했고, 제품에서는 udev 규칙으로 정합니다.
- **누구와 말하나.** 인터넷 주소 말고는 소켓을 만들지 못하고, 로컬 네트워크 밖과는 주고받지 못합니다.
- **커널에 무엇을 묻나.** 다른 프로세스, 커널 설정, 시계, 네임스페이스를 닫습니다. `SystemCallFilter`는 seccomp으로 시스템 콜을 고릅니다. `@system-service`는 보통 서비스가 쓰는 묶음이고, 거기서 `@privileged`와 `@resources`를 뺐습니다.
- **얼마나 쓰나.** 메모리와 프로세스 수를 막아 기기 전체가 끌려가지 않게 합니다.

같은 점검을 다시 돌린 결과입니다.

```text
uid 999
  no   read password hashes (/etc/shadow): Permission denied
  no   change a system program (/usr/bin): Read-only file system
  no   change its own configuration (/etc): Read-only file system
  no   read the whole disk (/dev/vda): Permission denied
  no   change kernel settings (/proc/sys): Permission denied
  no   set the clock: Operation not permitted
  no   see other processes: only 2 visible
  no   signal PID 1: Operation not permitted
  no   sniff the network (AF_PACKET): Address family not supported by protocol
  no   make a user namespace: Operation not permitted
  YES  start a shell
  no   connect to another host: timed out
  YES  use the sensor (/dev/i2c-*)
  YES  write its own state
```

열한 가지가 닫혔습니다. 서비스는 전처럼 `23 C`라고 답합니다.

### 남은 것

**셸은 아직 됩니다.** 같은 사용자로 같은 울타리 안에서 도는 셸이라 새로 얻는 권한은 없습니다. 다른 프로그램을 실행할 일이 없는 서비스라면 `NoExecPaths=/`와 `ExecPaths=`로 막을 수 있습니다. 이것은 돌려 보지 않았습니다.

**센서와 상태 파일은 넘어갑니다.** 필요해서 열어 둔 것은 공격자도 씁니다. I2C 버스에 전원 관리 칩이 함께 달려 있다면 센서를 읽는 권한이 전원을 끄는 권한이기도 합니다. `DeviceAllow`는 버스 단위이지 주소 단위가 아닙니다. 이런 보드에서는 센서를 읽는 프로그램과 네트워크에 답하는 프로그램을 나눕니다.

**커널은 모두가 함께 씁니다.** 허용한 시스템 콜에 커널 버그가 있으면 울타리를 넘습니다. 필터는 그 가능성을 줄일 뿐 없애지 않습니다.

## 점수로 확인하고, 점수를 믿지 않습니다

```bash
systemd-analyze security sensord
```

고치기 전은 `9.6 UNSAFE`, 고친 뒤는 `1.6 OK`였습니다. 높을수록 많이 열려 있습니다. 줄마다 `✗`와 점수가 나오므로 빠뜨린 옵션을 찾기에 좋습니다.

점수를 0으로 만드는 것은 목표가 아닙니다. 남은 `✗` 가운데 가장 큰 것은 `PrivateNetwork=`(0.5)인데, 네트워크 서비스가 이것을 켜면 일을 못 합니다. 이 도구는 [systemd가 제공하는 설정만 봅니다](https://github.com/systemd/systemd/blob/v257/man/systemd-analyze.xml). 열어 둔 장치 뒤에 무엇이 달렸는지, `IPAddressAllow`의 범위가 알맞은지는 모릅니다. 점수는 빠진 것을 찾을 때, `reach.py` 같은 시험은 정말 닫혔는지 볼 때 씁니다.

`IPAddressDeny`처럼 커널 기능에 기대는 옵션은 특히 시험이 필요합니다. 보드용으로 줄인 커널에 cgroup BPF나 seccomp이 빠져 있으면 유닛 파일에는 적혀 있어도 막히지 않을 수 있습니다. 부팅 로그의 경고를 보고, 보드에서 직접 접속해 봅니다.

## 옵션을 켰더니 서비스가 죽습니다

위 유닛은 처음부터 돌지 않았습니다. 첫 실행의 결과입니다.

```text
curl: (7) Failed to connect to 127.0.0.1 port 80 after 0 ms: Could not connect to server

sensord.service: Main process exited, code=killed, status=31/SYS
sensord.service: Failed with result 'signal'.
```

Python의 오류 메시지도 없습니다. `status=31/SYS`는 **금지된 시스템 콜을 불러 커널이 죽였다**는 뜻입니다. 어느 콜인지는 커널 로그에 있습니다.

```text
audit: type=1326 audit(1798703734.345:108): ... comm="python3" exe="/usr/bin/python3.13" sig=31 arch=c00000b7 syscall=140 compat=0 ip=0xffff873d5d4c code=0x80000000
```

```bash
grep -w 140 /usr/include/asm-generic/unistd.h     # arm64 numbers
systemd-analyze syscall-filter @resources
```

```text
#define __NR_setpriority 140
```

`setpriority`는 `@resources`에 들어 있습니다. 프로그램을 보니 `os.nice(5)`로 스스로 우선순위를 낮추고 있었습니다. 필터를 여는 대신 **프로그램에서 그 줄을 지우고 유닛에 `Nice=5`를 적었습니다.** systemd가 울타리를 치기 전에 대신 해 줍니다. 번호는 CPU마다 다르므로 arm64의 140을 x86 표에서 찾으면 다른 함수가 나옵니다.

어느 줄에서 불렀는지 모르겠으면 잠깐 `SystemCallErrorNumber=EPERM`을 넣습니다. 죽는 대신 오류가 돌아와 프로그램이 스스로 말해 줍니다.

```text
  File "/usr/local/bin/sensord.py", line 38, in <module>
    os.nice(5)
PermissionError: [Errno 1] Operation not permitted
```

다른 옵션도 하나씩 틀리게 해서 증상을 모았습니다.

| 로그에 나온 것 | 틀린 설정 | 고치기 |
|---|---|---|
| `status=31/SYS`, 프로그램의 말 없음 | `SystemCallFilter` | 위의 순서 |
| `Read-only file system: '/var/lib/sensord'` | `ProtectSystem=strict`만 있고 쓸 자리가 없음 | `StateDirectory=` |
| `No such file or directory: '/dev/i2c-0'` | `PrivateDevices=yes`. 장치가 보이지 않음 | `DevicePolicy=closed`와 `DeviceAllow=` |
| `Operation not permitted: '/dev/i2c-0'` | `DeviceAllow` 빠짐. 보이지만 막힘 | `DeviceAllow=/dev/i2c-0 rw` |
| 포트를 열 때 `Permission denied` | `AmbientCapabilities` 빠짐 | `CAP_NET_BIND_SERVICE` |

셋째 줄에 주의합니다. 멀쩡히 있는 파일이 없다고 나옵니다. 셸에서 `ls /dev/i2c-0`을 하면 보이므로 드라이버를 의심하게 됩니다. 서비스가 보는 세상과 셸이 보는 세상이 다릅니다.

셋째와 넷째 줄은 `systemctl is-active`가 `active`인 채로 났습니다. 프로세스는 살아 있고 요청에만 답하지 못했습니다. **`active`를 보고 넘어가지 말고 요청을 하나 보냅니다.** 가끔만 쓰는 기능은 가끔만 죽으므로, 설정 저장, 로그 정리, 재접속까지 한 번씩 시킵니다.

원인을 전혀 모르겠으면 묶음을 반씩 주석 처리해 가며 찾습니다. 옵션을 한 번에 다 켜지 말고 묶음마다 켜고 시험하면 이 일을 줄일 수 있습니다.

### 이미 나간 기기를 바꿀 때

root로 돌던 서비스가 만든 파일은 root의 것입니다. `StateDirectory`는 폴더의 주인이 설정과 다르면 [안의 파일까지 주인을 바꿔 줍니다](https://github.com/systemd/systemd/blob/v257/man/systemd.exec.xml). VM에서도 root의 `last` 파일이 `sensord`의 것이 됐습니다. 그런데 폴더의 주인이 이미 맞으면 안쪽은 보지 않습니다. 업데이트 스크립트가 폴더만 `chown`해 두면 안의 옛 파일은 root의 것으로 남습니다. `StateDirectory`에 맡기거나 `chown -R`을 합니다.

## 어디까지 할까

서비스가 스무 개인 기기에서 모두를 이렇게 다듬을 수는 없습니다. 순서를 정합니다.

1. **네트워크에서 입력을 받는 것부터.** `ss -tulpn`으로 열린 포트와 프로그램을 찾습니다. 필요 없는 것은 가두지 말고 끕니다.
2. **root를 버립니다.** `User=` 한 줄이 가장 많은 것을 막습니다.
3. **값싼 여섯 줄.** `NoNewPrivileges=yes`, `ProtectSystem=strict`, `ProtectHome=yes`, `PrivateTmp=yes`, `ProtectKernelModules=yes`, `ProtectKernelTunables=yes`는 대부분의 서비스가 그대로 견딥니다. 쓰는 폴더만 `StateDirectory`로 엽니다.
4. **시스템 콜 필터는 마지막.** 효과가 크지만 라이브러리를 업데이트하면 새 콜을 부를 수 있습니다. 업데이트 시험에 이 서비스의 모든 기능을 넣을 수 있을 때 켭니다.

root가 꼭 필요한 일이 조금 있다면 그 일만 하는 작은 서비스를 따로 만듭니다. 네트워크를 듣는 쪽에 root를 남기지 않습니다. systemd를 쓰지 않는 작은 시스템이라면 같은 일을 전용 사용자, capability, seccomp 라이브러리로 직접 해야 합니다.

## 프로그램 두 개

`sensord.py`는 고친 뒤의 모습입니다. 고치기 전에는 `os.makedirs` 위에 `os.nice(5)`가 있었습니다. 이 글의 오류 메시지에 나온 줄 번호는 그 줄이 있을 때의 것입니다.

<details>
<summary>sensord.py</summary>

```python title="sensord.py"
#!/usr/bin/env python3
"""sensord.py - read one byte from an I2C sensor and serve it over HTTP on port 80"""
import fcntl, http.server, os

I2C_SLAVE = 0x0703                      # linux/i2c-dev.h
BUS = os.environ.get("SENSOR_BUS", "/dev/i2c-0")
STATE = "/var/lib/sensord/last"

def read_sensor():
    fd = os.open(BUS, os.O_RDWR)
    try:
        fcntl.ioctl(fd, I2C_SLAVE, 0x48)
        return smbus_read_byte_data(fd, 0)
    finally:
        os.close(fd)

def smbus_read_byte_data(fd, reg):
    import ctypes
    class Args(ctypes.Structure):       # struct i2c_smbus_ioctl_data
        _fields_ = [("read_write", ctypes.c_uint8), ("command", ctypes.c_uint8),
                    ("size", ctypes.c_uint32), ("data", ctypes.c_void_p)]
    data = (ctypes.c_uint8 * 34)()
    args = Args(1, reg, 2, ctypes.addressof(data))
    fcntl.ioctl(fd, 0x0720, args)       # I2C_SMBUS
    return data[0]

class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        value = read_sensor()
        with open(STATE, "w") as f:
            f.write(f"{value}\n")
        body = f"{value} C\n".encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

os.makedirs(os.path.dirname(STATE), exist_ok=True)
http.server.HTTPServer(("", 80), Handler).serve_forever()
```

</details>

### reach.py

자기 서비스에 쓰려면 `TESTS`의 마지막 두 줄을 그 서비스가 필요로 하는 것으로 바꿉니다. 접속 시험의 주소 `10.0.2.2`는 QEMU의 게이트웨이입니다. 허용 범위 밖에 있는 자기 시험 장비로 바꿉니다.

<details>
<summary>reach.py</summary>

```python title="reach.py"
#!/usr/bin/env python3
"""reach.py - run in place of the service: what could code in this process touch?
Every test is harmless: it opens, asks or creates and removes one empty file."""
import ctypes, os, socket, subprocess, time

libc = ctypes.CDLL(None, use_errno=True)

def user_namespace():
    pid = os.fork()                     # the child only: a new namespace drops our rights
    if pid == 0:
        os._exit(0 if libc.unshare(0x10000000) == 0 else ctypes.get_errno())
    code = os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1])
    if code:
        raise OSError(code, os.strerror(code))

def create(path):
    os.close(os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY))
    os.unlink(path)

def others():
    n = sum(p.isdigit() for p in os.listdir("/proc"))
    if n < 5:
        raise OSError(0, f"only {n} visible")

TESTS = [
    ("read password hashes (/etc/shadow)", lambda: open("/etc/shadow").read()),
    ("change a system program (/usr/bin)", lambda: create("/usr/bin/.reach")),
    ("change its own configuration (/etc)", lambda: create("/etc/.reach")),
    ("read the whole disk (/dev/vda)", lambda: open("/dev/vda", "rb").read(512)),
    ("change kernel settings (/proc/sys)", lambda: os.close(os.open("/proc/sys/kernel/panic", os.O_WRONLY))),
    ("set the clock", lambda: time.clock_settime(time.CLOCK_REALTIME, time.time())),
    ("see other processes", others),
    ("signal PID 1", lambda: os.kill(1, 0)),
    ("sniff the network (AF_PACKET)", lambda: socket.socket(socket.AF_PACKET, socket.SOCK_RAW).close()),
    ("make a user namespace", user_namespace),
    ("start a shell", lambda: subprocess.run(["/bin/sh", "-c", "true"], check=True)),
    ("connect to another host", lambda: socket.create_connection(("10.0.2.2", 9), 2).close()),
    ("use the sensor (/dev/i2c-*)", lambda: os.close(os.open(os.environ["SENSOR_BUS"], os.O_RDWR))),
    ("write its own state", lambda: create("/var/lib/sensord/.reach")),
]

print(f"uid {os.getuid()}", flush=True)
for name, test in TESTS:
    try:
        test()
        print(f"  YES  {name}", flush=True)
    except ConnectionRefusedError:      # the packet went out and an answer came back
        print(f"  YES  {name}", flush=True)
    except Exception as e:
        print(f"  no   {name}: {getattr(e, 'strerror', None) or e}", flush=True)
```

</details>

## 정리

- 뚫린 서비스가 할 수 있는 일은 유닛 파일이 정합니다. 고치기 전에는 열네 가지 모두, 고친 뒤에는 셋이었습니다.
- 필요한 것을 먼저 적고 나머지를 닫습니다. root 대신 전용 사용자와 capability 하나를 씁니다.
- `systemd-analyze security`는 빠진 설정을 찾는 도구입니다. 정말 닫혔는지는 같은 설정으로 직접 시험합니다.
- `status=31/SYS`는 시스템 콜 필터입니다. 커널 로그의 `syscall=` 번호로 찾습니다.
- `active`만 보지 말고 요청을 보내 모든 기능을 시험합니다.

## 관련 항목

- [Ch 1: 위협 모델](/blog/embedded/embedded-security/chapter01-threat-model) — 어느 서비스가 신뢰 경계에 있는지 찾기
- [Ch 10: 취약점 대응](/blog/embedded/embedded-security/chapter10-sdlc) — 가둔 뒤에도 해야 할 패치와 판정
