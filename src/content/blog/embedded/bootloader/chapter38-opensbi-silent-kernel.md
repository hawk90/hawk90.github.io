---
title: "OpenSBI 배너 뒤로 조용한 RISC-V 보드 — 멈춘 곳 찾기"
slug: "embedded/bootloader/chapter38-opensbi-silent-kernel"
date: 2026-12-31T15:00:00
description: "OpenSBI 배너만 찍고 조용한 RISC-V 보드를 QEMU virt에서 재현합니다. fw_dynamic이 커널에 넘기는 값을 GDB로 보고, 콘솔이 빠진 경우와 디바이스 트리 주소가 틀린 경우를 earlycon=sbi와 PC 값으로 나눕니다."
series: "Bootloader Internals"
seriesOrder: 38
tags: [embedded, bootloader, riscv, opensbi, qemu]
draft: true
topics: ["embedded"]
---

## 한 줄 요약

> **배너 뒤가 조용하다고 커널이 죽은 것은 아닙니다.** 커널 명령줄에 `earlycon=sbi`를 넣어 봅니다. 글자가 나오면 콘솔 설정 문제이고, 그래도 조용하면 OpenSBI가 넘긴 주소와 CPU가 멈춘 자리를 봅니다.

## 증상

RISC-V 보드에 커널을 올렸습니다. OpenSBI가 배너와 표를 길게 찍고, 그 뒤로 아무것도 나오지 않습니다.

```text
Domain0 Next Address        : 0x0000000080200000
Domain0 Next Arg1           : 0x00000000bfe00000
Domain0 Next Mode           : S-mode
...
Boot HART MIDELEG           : 0x0000000000001666
Boot HART MEDELEG           : 0x0000000000f4b509
```

마지막 줄이 `MEDELEG`이니 OpenSBI에서 멈춘 것처럼 보입니다. 정말 그런지 알려면 이 다음에 무슨 일이 일어나는지부터 알아야 합니다.

보드 대신 QEMU의 `virt` 머신을 썼습니다. QEMU 11.2.0에 들어 있는 OpenSBI v1.8.1과 Debian 13 설치용 커널(6.12.117)입니다. **실제 RISC-V 보드에서는 실행하지 않았습니다.** 보드라면 DDR 초기화를 하는 앞 단계가 더 있고 콘솔 이름도 다를 수 있습니다.

## 배너 다음에 일어나는 일

RISC-V CPU에는 권한이 다른 모드가 있습니다. 전원을 켜면 가장 높은 **M-mode**에서 시작하고, 리눅스 커널은 그 아래인 **S-mode**에서 돕니다. OpenSBI는 M-mode에 남아 있다가 커널이 `ecall` 명령으로 부탁하면 일을 해 주는 펌웨어입니다. 이 부탁을 SBI 호출이라고 합니다. Arm의 TF-A BL31과 같은 자리입니다([Ch 2](/blog/embedded/bootloader/chapter02-u-boot-position)).

넘겨주기는 두 번 일어납니다.

| 언제 | `a0` | `a1` | `a2` |
|---|---|---|---|
| 앞 단계 → OpenSBI (`fw_dynamic`) | hart 번호 | 디바이스 트리 주소 | `fw_dynamic_info` 구조체의 주소 |
| OpenSBI → 커널 | hart 번호 | 디바이스 트리 주소 | 약속 없음 |

hart는 RISC-V에서 명령을 실행하는 단위를 부르는 말입니다. 여기서는 CPU 코어 하나로 읽으면 됩니다. OpenSBI에는 다음 단계의 주소를 빌드할 때 정하는 `fw_jump`도 있지만, QEMU에 들어 있는 `fw_dynamic`은 앞 단계가 `a2`로 알려 준 주소로 갑니다. 보드에서는 U-Boot SPL이 그 앞 단계를 맡을 수 있고, QEMU에서는 `0x1000`에 있는 작은 ROM 코드가 맡습니다.

GDB로 두 순간에 멈춰 값을 봅니다. `riscv:rv64`를 아는 GDB면 됩니다. 아래는 GDB 18.1로 돌렸습니다.

```bash
B=https://deb.debian.org/debian/dists/trixie/main/installer-riscv64/current/images
curl -fL -o Image $B/netboot/debian-installer/riscv64/linux

qemu-system-riscv64 -M virt -cpu rv64 -m 1G -display none -serial file:e.log \
    -no-reboot -S -gdb tcp::1234 -kernel Image -append "root=/dev/vda1" &
Q=$!
gdb -nx -batch -x entry.gdb
kill $Q
```

```text title="entry.gdb"
set confirm off
set architecture riscv:rv64
target remote :1234
hbreak *0x80000000
continue
info registers pc a0 a1 a2 priv
x/6gx $a2
delete
hbreak *0x80200000
continue
info registers pc a0 a1 satp priv
x/4bx $a1
detach
```

`0x80000000`은 `virt`의 RAM이 시작하는 곳이고 OpenSBI가 여기에 있습니다. 출력에서 필요한 줄만 옮깁니다.

```text
pc             0x80000000	0x80000000
a0             0x0	0
a1             0xbfe00000	3219128320
a2             0x1028	4136
priv           0x3	prv:3 [Machine]
0x1028:	0x000000004942534f	0x0000000000000002
0x1038:	0x0000000080200000	0x0000000000000001
0x1048:	0x0000000000000000	0x0000000000000000
```

`a2`가 가리키는 구조체를 앞에서부터 읽으면 표식(`OSBI`라는 글자), 버전 2, **다음 주소 `0x80200000`**, **다음 모드 1(S-mode)**, 옵션, 먼저 부팅할 hart입니다. 배너의 `Next Address`와 `Next Mode`가 여기서 온 값입니다.

```text
pc             0x80200000	0x80200000
a0             0x0	0
a1             0xbfe00000	3219128320
satp           0x0	0
priv           0x1	prv:1 [Supervisor]
0xbfe00000:	0xd0	0x0d	0xfe	0xed
```

커널의 첫 명령입니다. 모드가 S로 바뀌었고, `a1`이 가리키는 곳에는 디바이스 트리의 표식인 `d0 0d fe ed`가 있습니다. `satp`가 0이면 MMU가 꺼진 상태입니다. 커널 문서가 요구하는 레지스터 조건과 맞습니다.

OpenSBI는 배너를 다 찍은 뒤 `mret` 명령으로 커널에 넘어갔습니다. 지금부터는 커널 쪽을 봅니다.

## 첫째 경우: 커널은 도는데 콘솔이 없다

QEMU가 만든 디바이스 트리에서 `/chosen`의 `stdout-path` 한 줄을 지워 증상을 만들었습니다. 새 보드의 디바이스 트리를 처음 쓸 때 빠뜨리기 쉬운 줄입니다.

```bash
qemu-system-riscv64 -M virt,dumpdtb=virt.dtb -cpu rv64 -smp 2 -m 1G -display none
dtc -I dtb -O dts virt.dtb | grep -v stdout-path > board.dts
dtc -I dts -O dtb board.dts -o board.dtb
sh run.sh a.log 25 -kernel Image -dtb board.dtb -append "root=/dev/vda1"
```

`run.sh`는 QEMU를 켜고, 정한 시간 뒤에 모니터로 레지스터를 적은 다음 끄는 스크립트입니다.

```sh title="run.sh"
#!/bin/sh
# usage: sh run.sh LOG SECONDS [more QEMU options]     serial output goes to LOG
log=$1; sec=$2; shift 2
qemu-system-riscv64 -M virt -cpu rv64 -smp 2 -m 1G -display none \
    -serial "file:$log" -monitor unix:mon.sock,server,nowait -no-reboot "$@" &
pid=$!
sleep "$sec"
printf 'info registers\n' | nc -U -w 1 mon.sock | tr -d '\r' >"$log.regs"
kill $pid 2>/dev/null; wait $pid 2>/dev/null; true
```

`a.log`는 64줄이고 `MEDELEG`에서 끝납니다. 그런데 `a.log.regs`에 적힌 레지스터는 다른 말을 합니다.

```text
 pc            ffffffff8000a2b0
 satp          a000000000081fcb
```

PC가 `ffffffff8...`인 커널의 가상 주소이고 `satp`도 0이 아닙니다. **커널이 MMU를 켜고 더 진행했습니다.** 이제 명령줄에 `earlycon=sbi`를 더합니다.

```bash
sh run.sh b.log 25 -kernel Image -dtb board.dtb -append "root=/dev/vda1 earlycon=sbi"
```

```text
[    0.000000] Linux version 6.12.117+deb13-riscv64 (debian-kernel@lists.debian.org) ...
[    0.000000] SBI DBCN extension detected
[    0.000000] earlycon: sbi0 at I/O port 0x0 (options '')
[    0.000000] printk: legacy bootconsole [sbi0] enabled
...
[    0.006479] printk: legacy console [tty0] enabled
[    0.007023] printk: legacy bootconsole [sbi0] disabled
```

`earlycon=sbi`는 커널의 UART 드라이버를 쓰지 않습니다. 커널이 `ecall`로 부탁하면 OpenSBI가 자기 UART에 대신 써 줍니다. 배너가 보였다면 그 UART는 이미 동작하므로, 새 보드에서 가장 먼저 써 볼 만합니다. 커널에 `CONFIG_SERIAL_EARLYCON_RISCV_SBI`가 켜져 있어야 합니다.

마지막 두 줄이 원인을 알려 줍니다. 이 커널에는 화면용 콘솔 `tty0`이 있습니다. 어떤 콘솔을 쓰라는 말이 없으니 먼저 등록된 `tty0`을 골랐고, 진짜 콘솔이 생겼다고 보아 임시 콘솔인 `sbi0`을 껐습니다. 그 뒤의 글자는 시리얼로 나오지 않습니다.

고치는 방법은 둘 중 하나입니다.

- 디바이스 트리의 `/chosen`에 `stdout-path = "/soc/serial@10000000";`을 넣습니다.
- 명령줄에 `console=ttyS0,115200`을 넣습니다. 이름은 UART 드라이버마다 다릅니다.

`stdout-path`가 있는 원래 디바이스 트리와 `console=`을 넣은 명령줄로 각각 돌려 보니 둘 다 끝까지 나왔습니다. 아래는 `console=` 쪽입니다.

```text
[    3.008556] 10000000.serial: ttyS0 at MMIO 0x10000000 (irq = 12, base_baud = 230400) is a 16550A
[    3.021579] printk: legacy console [ttyS0] enabled
...
[    4.807741] VFS: Cannot open root device "/dev/vda1" or unknown-block(0,0): error -19
[    4.824100] Kernel panic - not syncing: VFS: Unable to mount root fs on unknown-block(0,0)
```

디스크를 주지 않았으니 이 패닉은 맞는 결과입니다. 콘솔이 없을 때는 이런 패닉이 나도 화면이 조용합니다. **콘솔을 먼저 살려야 다음 문제가 보입니다.**

`tty0`이 등록된 뒤부터 `ttyS0`이 생기기 전 사이에 죽는다면 `earlycon=sbi`에 `keep_bootcon`을 더합니다. 진짜 콘솔이 등록된 뒤에도 임시 콘솔을 끄지 않는 옵션입니다. 이 옵션은 돌려 보지 않았습니다.

## 둘째 경우: earlycon도 조용하다

이번에는 디바이스 트리 주소를 틀리게 했습니다. 커널 입구에서 멈춘 GDB로 `a1`을 0으로 바꾸고 보냈습니다. 위 `entry.gdb`의 `detach` 앞에 아래 한 줄을 넣고, QEMU의 `-append`에는 `console=ttyS0,115200 earlycon=sbi`를 모두 주었습니다. 레지스터를 읽으려고 `run.sh`와 같은 `-monitor` 옵션도 더했습니다.

```text
set $a1 = 0
```

`earlycon=sbi`를 넣었는데도 배너 뒤로 한 글자도 없습니다. **명령줄도 디바이스 트리 안에 들어 있기 때문입니다.** `-append`의 내용은 `/chosen`의 `bootargs`에 적혀 넘어갑니다. 디바이스 트리를 못 읽으면 `earlycon`이라는 말도 듣지 못합니다.

20초 뒤의 레지스터입니다.

```text
 pc            00000000802010c0
 sepc          0000000081082698
 scause        0000000000000005
 stval         0000000000000004
 satp          0000000000000000
```

첫째 경우와 달리 PC가 물리 주소이고 `satp`가 0입니다. MMU를 켜기도 전에 멈췄습니다. `scause` 5는 읽기가 거부됐다는 뜻(load access fault)이고, `stval`은 읽으려던 주소입니다. 주소 4는 `a1`에 넣은 0에서 4바이트 뒤이고, 디바이스 트리 헤더에서는 전체 크기를 적는 칸입니다.

PC가 있는 `0x802010c0`을 풀어 보면 바로 앞 명령으로 돌아가는 `j`입니다. `head.S`는 이 시점의 예외 처리 주소를 `.Lsecondary_park`이라는 무한 반복으로 정해 둡니다. 아무 말 없이 그 자리에서 돕니다.

보드에서 이런 일이 생기면 넘겨주는 쪽을 봅니다. 디바이스 트리를 안 올렸거나, 커널이나 initrd가 그 위를 덮었거나, 주소가 RAM 밖인 경우를 의심합니다. 커널 입구에서 `a1`이 가리키는 곳에 `d0 0d fe ed`가 있는지부터 확인합니다.

## 어디서부터 볼까

| 보이는 것 | 뜻 | 다음에 할 일 |
|---|---|---|
| 배너도 없음 | OpenSBI까지 못 왔거나 OpenSBI의 UART 설정이 틀림 | 앞 단계(SPL, DDR), 보드의 UART 주소 |
| `Next Address`가 0이거나 커널 자리가 아님 | 넘겨받은 주소가 틀림 | `fw_dynamic_info`를 채운 앞 단계의 설정 |
| `Next Mode`가 S-mode가 아님 | S-mode용으로 빌드한 커널이 돌지 못함 | 같은 곳 |
| `earlycon=sbi`로 글자가 나옴 | 커널이 시작됨 | `console=`, `stdout-path`, UART 드라이버 |
| 그래도 조용하고 PC가 물리 주소 | MMU를 켜기 전에 멈췄을 가능성이 큼 | `a1`의 디바이스 트리, 커널을 올린 주소 |
| 그래도 조용하고 PC가 `ffffffff...` | MMU는 켰음 | 커널에 SBI earlycon이 있는지, 명령줄이 전달됐는지 |

커널을 올리는 주소는 rv64에서 2 MB 경계여야 합니다. 여기의 `0x80200000`은 RAM 시작에서 2 MB 뒤이고, 그 앞은 OpenSBI가 씁니다.

QEMU에서는 모니터의 `info registers`로 PC를 봤지만 보드에서는 보통 JTAG이 필요합니다. JTAG이 없다면 위쪽 네 줄까지 확인하고, 커널로 넘어가기 전에 부트로더에서 디바이스 트리 주소의 앞 4바이트를 메모리 덤프로 봅니다.

## 정리

- OpenSBI 배너의 마지막 줄만으로는 멈춘 곳을 알 수 없습니다. 이 실험에서는 그 뒤에 커널로 넘어갔습니다.
- 커널은 `a0`에 hart 번호, `a1`에 디바이스 트리 주소를 받고 S-mode에서 시작합니다.
- `earlycon=sbi`는 OpenSBI의 UART를 빌려 쓰므로 커널의 UART 드라이버 없이도 나옵니다.
- `earlycon`까지 조용하면 디바이스 트리 자체가 전달되지 않았을 수 있습니다. 명령줄이 그 안에 있습니다.

## 근거 자료

- OpenSBI v1.8.1: [`docs/firmware/fw_dynamic.md`](https://github.com/riscv-software-src/opensbi/blob/v1.8.1/docs/firmware/fw_dynamic.md), [`include/sbi/fw_dynamic.h`](https://github.com/riscv-software-src/opensbi/blob/v1.8.1/include/sbi/fw_dynamic.h) — `a2`와 구조체의 칸
- Linux v6.12: [`Documentation/arch/riscv/boot.rst`](https://docs.kernel.org/6.12/arch/riscv/boot.html) — 레지스터, `satp`, 2 MB 경계
- Linux v6.12: [`drivers/tty/serial/earlycon-riscv-sbi.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/tty/serial/earlycon-riscv-sbi.c), [`kernel/printk/printk.c`](https://github.com/torvalds/linux/blob/v6.12/kernel/printk/printk.c), [`arch/riscv/kernel/head.S`](https://github.com/torvalds/linux/blob/v6.12/arch/riscv/kernel/head.S) — SBI 콘솔, 콘솔 고르기, `.Lsecondary_park`

## 관련 항목

- [Ch 2: Das U-Boot vs TF-A vs EDK II](/blog/embedded/bootloader/chapter02-u-boot-position) — OpenSBI와 TF-A가 맡는 자리
- [Ch 4: 부트 단계](/blog/embedded/bootloader/chapter04-boot-stages) — 마지막 줄로 멈춘 단계를 찾는 법
- [Ch 19: Linux Kernel Boot ABI](/blog/embedded/bootloader/chapter19-kernel-handoff) — 다른 아키텍처의 같은 순간
