---
title: "ROM부터 init까지 — 부트로더가 채우는 부팅 단계"
slug: "embedded/bootloader/chapter01-boot-problem"
date: 2026-05-09T09:01:00
description: "전원을 켠 CPU는 왜 커널을 바로 실행하지 못할까요? CPU가 가진 것과 Linux가 요구하는 것의 차이를 누가 메우는지, 같은 QEMU에서 부트 체인 세 가지를 비교하며 확인합니다."
series: "Bootloader Internals"
seriesOrder: 1
tags: [embedded, bootloader, u-boot, boot]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **부트로더는 전원을 켠 CPU의 상태와 커널이 요구하는 상태 사이를 메우는 프로그램입니다.** 메울 것이 적으면 하나로 끝나고, DRAM을 켜야 하거나 높은 권한에 남을 프로그램이 필요하면 여러 단계로 나뉩니다.

## 어떤 문제를 푸는가

두 보드의 부팅 로그가 있습니다. 하나는 첫 줄이 `U-Boot 2024.04`이고, 다른 하나는 `Booting Trusted Firmware`로 시작해 `BL2`, `BL31`을 거친 다음에야 U-Boot가 나옵니다. 두 로그 모두 같은 U-Boot 파일을 같은 QEMU에서 실행한 것입니다.

**왜 한쪽은 프로그램 하나로 되고 다른 쪽은 네 개가 필요할까요? 커널을 처음부터 바로 실행하면 안 될까요?** 이 글은 전원을 켠 CPU가 가진 것과 Linux가 요구하는 것을 비교해 부트로더의 일을 찾고, 그 일을 나눠 맡는 방법 세 가지를 실제 로그로 비교합니다.

이 시리즈는 C를 알고 보드에 펌웨어를 올려 본 적이 있는 사람을 대상으로, U-Boot v2024.04와 TF-A(Trusted Firmware-A) v2.15.0을 따라갑니다. 기준은 64비트 Arm인 Armv8-A입니다. 이 글의 로그는 다음 환경에서 받았습니다.

| 항목 | 값 |
| --- | --- |
| QEMU | 11.1.3, `-M virt -cpu cortex-a57 -m 1024` |
| U-Boot | v2024.04 `qemu_arm64_defconfig`, aarch64-elf-gcc 16.2.0 |
| TF-A | v2.15.0 `PLAT=qemu`, 디버그 빌드. 마지막에 위의 U-Boot를 실행 |
| UEFI | QEMU에 든 EDK II(`edk2-stable202408`)와 Debian 13 arm64, 커널 6.12.116. 이 실행만 [Ch 35](/blog/embedded/bootloader/chapter35-uefi-cxl-init)의 가상 머신(`-M virt,gic-version=3,cxl=on -cpu max -smp 4 -m 4g`)을 씀 |

실제 SoC의 이야기는 i.MX 8M Mini의 U-Boot 빌드 결과로 합니다. 하드웨어 보드에서 실행한 기록은 없습니다.

## CPU가 가진 것과 커널이 요구하는 것

Linux v6.12는 arm64 커널을 시작하기 전에 갖춰야 할 것을 [`booting.rst`](https://docs.kernel.org/6.12/arch/arm64/booting.html)에 적어 두었습니다. 전원을 막 켠 상태와 나란히 놓으면 빈 곳이 보입니다.

| 커널이 요구하는 것 | 전원을 켠 직후 | 메우는 일 |
| --- | --- | --- |
| RAM이 모두 초기화됨 | 실제 보드의 DRAM은 아직 쓸 수 없음 | **DRAM 초기화** |
| 커널이 RAM에 있음 | 커널은 eMMC나 SD, 네트워크에 있음 | **이미지 찾기와 적재** |
| `x0`에 DTB의 물리 주소, `x1`~`x3`은 0 | 정해진 값이 없음 | **커널에 넘길 값 준비** |
| MMU가 꺼짐, 인터럽트가 막힘, non-secure EL2나 EL1 | CPU가 정한 권한에서 시작 | **CPU 상태 맞추기** |

DTB(Device Tree Blob)는 보드에 무엇이 달렸는지 적은 데이터이고, EL(Exception level)은 CPU의 권한 단계입니다. EL0이 앱, EL1이 운영체제, EL2가 가상화, EL3이 가장 높은 보안 펌웨어의 자리입니다.

커널을 0번지에 두고 바로 실행할 수 없는 이유가 이 표입니다. 커널은 RAM도, DTB 주소도 이미 있다고 믿고 시작합니다. 여기에 요구 사항에는 없는 일이 하나 더 붙습니다. 저장 장치가 여럿이거나 커널이 두 벌이면 **어느 것으로 부팅할지**를 누군가 정해야 합니다. U-Boot에서는 환경 변수와 부팅 순서가 이 일을 합니다([Ch 13](/blog/embedded/bootloader/chapter13-env-bootcmd)).

부트로더가 여러 개라면 이 다섯 가지를 나눠 맡은 것입니다. 이제부터 로그를 볼 때는 "이 프로그램이 다섯 가운데 무엇을 했나"를 묻습니다.

## 첫 명령어의 권한은 CPU가 정합니다

표의 마지막 줄부터 봅니다. "Armv8은 EL3에서 시작한다"고들 하지만 정확하지 않습니다. **그 CPU가 구현한 EL 가운데 가장 높은 곳에서 시작합니다.** EL2와 EL3은 없어도 되는 선택 사항입니다.

QEMU의 `virt` 머신은 옵션으로 이 둘을 넣고 뺄 수 있습니다. `-S`로 첫 명령어를 실행하기 전에 멈추고, monitor의 `info registers`로 PSTATE를 읽었습니다. PSTATE는 CPU의 현재 권한과 인터럽트 마스크 같은 상태를 모은 값입니다. 아래 명령에서 `-M`의 값만 바꿔 세 번 실행합니다. `(qemu)`가 나오면 `info registers`를 치고 `q`로 끝냅니다.

```bash
qemu-system-aarch64 -M virt,secure=on -cpu cortex-a57 -m 1024 -S \
    -display none -serial none -monitor stdio
```

```text
=== -M virt
PSTATE=00000000400003c5 -Z-- EL1h    FPU disabled
=== -M virt,virtualization=on
PSTATE=00000000400003c9 -Z-- EL2h     FPCR=00000000 FPSR=00000000
=== -M virt,secure=on
PSTATE=00000000400003cd -Z-- EL3h     FPCR=00000000 FPSR=00000000
```

맨 아래 4비트가 EL입니다. `0x5`는 EL1, `0x9`는 EL2, `0xd`는 EL3입니다. 뒤의 `h`는 그 EL의 전용 스택을 쓴다는 뜻입니다. 기본 `virt`에는 EL2와 EL3이 없어 EL1에서 시작했습니다. 비트 6부터 9까지가 모두 1인 것(`0x3c0`)은 인터럽트가 막혀 있다는 뜻입니다.

첫 명령어의 주소는 세 경우 모두 0이었습니다. QEMU의 `virt`는 `-bios`로 준 파일을 0번지의 flash에 둡니다. 실제 SoC에서는 칩을 만들 때 새겨 넣은 코드인 BootROM이 먼저 실행됩니다. BootROM은 고칠 수 없습니다. boot mode 핀과 fuse를 읽어 다음 프로그램이 든 장치를 고르고, SoC 안의 작은 메모리인 SRAM에 올려 실행합니다([Ch 23](/blog/embedded/bootloader/chapter23-bootrom-efuse-otp)).

## 메울 것이 적으면 하나로 끝납니다

`-M virt -bios u-boot.bin`으로 켜면 0번지의 첫 명령어가 곧 U-Boot입니다.

```text
U-Boot 2024.04 (Nov 15 2026 - 20:43:03 +0900)
DRAM:  1 GiB
Core:  51 devices, 14 uclasses, devicetree: board
Flash: 64 MiB
...
=> bdinfo
...
relocaddr   = 0x000000007f6d7000
fdt_blob    = 0x000000007e596d90
```

`...`는 줄인 부분입니다. 이 로그에서 다섯 가지 일이 어떻게 됐는지 봅니다.

- **DRAM 초기화**는 없습니다. 에뮬레이터의 RAM은 처음부터 쓸 수 있어서, U-Boot는 크기만 읽어 `DRAM:  1 GiB`를 찍습니다.
- **DTB**는 QEMU가 만들어 RAM의 시작인 `0x40000000`에 둡니다. U-Boot는 [이것을 받아](https://github.com/u-boot/u-boot/blob/v2024.04/board/emulation/qemu-arm/qemu-arm.c) RAM 위쪽의 `0x7e596d90`으로 복사해 씁니다.
- **CPU 상태**는 이미 EL1이라 내려갈 필요가 없습니다.

남은 것은 커널을 찾아 올리고 `x0`에 DTB의 주소를 넣는 일입니다. 프로그램 하나로 충분합니다. 부트로더가 언제나 여러 단계인 것은 아닙니다.

## 높은 권한에 남을 것이 있으면 나뉩니다

이번에는 `-M virt,secure=on`으로 EL3을 켭니다. 첫 명령어가 EL3에서 실행되므로 누군가 non-secure EL1이나 EL2로 내려가야 하고, EL3에 남아 커널의 요청을 받을 프로그램도 둘 수 있습니다. 커널이 다른 CPU 코어를 켜 달라고 하는 요청이 대표적입니다. TF-A가 이 일을 맡습니다.

TF-A의 BL1을 0번지에, 나머지 이미지를 묶은 FIP(Firmware Image Package)를 flash에 넣고 같은 U-Boot를 실행했습니다. CPU의 결함을 피하는 코드가 남긴 줄 등은 뺐습니다.

```text
NOTICE:  Booting Trusted Firmware
NOTICE:  BL1: v2.15.0(debug):v2.15.0
INFO:    BL1: Loading BL2
NOTICE:  BL1: Booting BL2
INFO:    Entry point address = 0xe05b000
INFO:    SPSR = 0x3c5
NOTICE:  BL2: v2.15.0(debug):v2.15.0
INFO:    Loading image id=3 at address 0xe090000
INFO:    Loading image id=5 at address 0x60000000
NOTICE:  BL1: Booting BL31
INFO:    Entry point address = 0xe090000
INFO:    SPSR = 0x3cd
NOTICE:  BL31: v2.15.0(debug):v2.15.0
...
INFO:    BL31: Preparing for EL3 exit to normal world
INFO:    Entry point address = 0x60000000
INFO:    SPSR = 0x3c5
U-Boot 2024.04 (Nov 15 2026 - 20:43:03 +0900)
```

단계마다 다음 프로그램의 시작 주소와 SPSR을 찍습니다. SPSR(Saved Program Status Register)은 점프한 뒤 PSTATE가 될 값입니다. 그러니 앞에서처럼 맨 아래 4비트를 읽으면 다음 프로그램의 EL이 나옵니다. 손으로 읽는 대신 로그를 표로 바꾸는 짧은 스크립트입니다.

```python title="bootwalk.py"
# usage: python3 bootwalk.py console.log
import re, sys

MODE = {0x4: "EL1t", 0x5: "EL1h", 0x8: "EL2t", 0x9: "EL2h", 0xC: "EL3t", 0xD: "EL3h"}
who = target = address = None
for line in open(sys.argv[1], errors="replace"):
    if m := re.match(r"\w+: +(BL\w+): (.*)", line):
        who, text = m.groups()
        if m := re.match(r"Booting (\w+)", text):
            target = m[1]
        elif "exit to normal world" in text:
            target = "BL33"
    elif m := re.search(r"Entry point address = (0x[0-9a-f]+)", line):
        address = m[1]
    elif m := re.search(r"SPSR = (0x[0-9a-f]+)", line):
        mode = MODE.get(int(m[1], 16) & 0xF, "?")
        print(f"{who} -> {target}: jump to {address}, starts in {mode}")
        target = address = None
if target:
    print(f"{who} -> {target}: no entry point printed (cut off here, or a release build)")
seen = re.findall(r"^U-Boot (?:SPL )?\d{4}\.\d\d", open(sys.argv[1], errors="replace").read(), re.M)
print("U-Boot banner:", seen[-1] if seen else "none")
```

위의 로그에 넣으면 이렇게 나옵니다.

```text
$ python3 bootwalk.py tfa.log
BL1 -> BL2: jump to 0xe05b000, starts in EL1h
BL1 -> BL31: jump to 0xe090000, starts in EL3h
BL31 -> BL33: jump to 0x60000000, starts in EL1h
U-Boot banner: U-Boot 2024.04
```

BL33은 TF-A가 마지막에 실행하는 프로그램을 부르는 이름이고, 여기서는 U-Boot입니다. 넷이 맡은 일은 다음과 같습니다.

| 프로그램 | EL | 맡은 일 |
| --- | --- | --- |
| BL1 | EL3 | BL2를 읽고, EL을 바꿔 실행 |
| BL2 | secure EL1 | BL31(`id=3`)과 U-Boot(`id=5`)를 메모리에 올림 |
| BL31 | EL3 | 끝나지 않고 남음. U-Boot를 non-secure EL1로 내보냄 |
| U-Boot | non-secure EL1 | 커널을 찾아 올리고 실행 |

두 가지가 눈에 띕니다. BL31은 BL2가 올렸는데 로그는 `BL1: Booting BL31`입니다. BL2는 EL1이라 스스로 EL3 프로그램으로 갈 수 없어서, [BL1에게 실행을 부탁합니다](https://github.com/TrustedFirmware-A/trusted-firmware-a/blob/v2.15.0/bl2/bl2_main.c#L147).

BL2와 U-Boot는 SPSR이 `0x3c5`로 같지만 하나는 secure이고 하나는 non-secure입니다. 이 구분은 SPSR에 없습니다. EL3이 다른 레지스터로 정합니다([Ch 4](/blog/embedded/bootloader/chapter04-boot-stages)). `bootwalk.py`의 출력에도 그래서 구분이 나오지 않습니다.

이 줄들은 디버그 빌드의 것입니다. 기본인 release 빌드에서는 주소와 SPSR이 나오지 않으므로 스크립트가 할 수 있는 일도 적습니다.

## UEFI는 같은 일을 다르게 나눕니다

서버와 PC에서는 UEFI 펌웨어가 앞자리를 맡습니다. QEMU에 든 EDK II로 Debian 13을 부팅하고, 단계마다 한 줄씩 골랐습니다.

```text
UEFI firmware (version edk2-stable202408-prebuilt.qemu.org built at 16:28:50 on Sep 12 2024)
Loading Linux 6.12.116+deb13-arm64 ...
Loading initial ramdisk ...
EFI stub: Booting Linux Kernel...
EFI stub: Loaded initrd from LINUX_EFI_INITRD_MEDIA_GUID device path
EFI stub: Generating empty DTB
EFI stub: Exiting boot services...
[    0.000000] Booting Linux on physical CPU 0x0000000000 [0x000f0510]
[    2.006025] Freeing unused kernel memory: 3136K
[    2.271662] Run /init as init process
[    5.462069] systemd[1]: systemd 257.13-1~deb13u1 running in system mode (...)
Welcome to Debian GNU/Linux 13 (trixie)!
```

`Loading Linux`와 `Loading initial ramdisk`는 배포판이 쓰는 부트로더 GRUB이, `EFI stub:`은 커널 파일 자신이 찍은 줄입니다. 커널은 UEFI 프로그램으로도 실행되도록 만들어져 있어, 앞에서 본 CPU 상태 맞추기를 스스로 합니다. 커널을 저장 장치에서 읽은 것은 여기서도 커널이 아니라 GRUB입니다.

EDK II와 GRUB 사이에는 shim이 하나 더 있습니다. 서명을 확인하는 작은 프로그램인데 아무것도 찍지 않아 로그에는 없습니다. **로그에 없는 단계도 있습니다.** `Generating empty DTB`는 이 가상 머신이 하드웨어 정보를 DTB 대신 ACPI라는 표로 넘겼기 때문에 나옵니다. 이 경로는 [Ch 18](/blog/embedded/bootloader/chapter18-efi-in-uboot)과 [Ch 35](/blog/embedded/bootloader/chapter35-uefi-cxl-init)에서 이어집니다.

## 내 보드는 몇 단계가 필요한가

세 실험과 실제 SoC를 나란히 놓으면 이렇습니다.

![부트 체인 네 가지. QEMU의 U-Boot 하나, QEMU의 TF-A는 BL1·BL2·BL31·U-Boot, QEMU의 UEFI는 EDK II·shim·GRUB, i.MX 8M Mini는 BootROM·SPL·BL31·U-Boot를 거쳐 Linux로 간다](/images/blog/bootloader/diagrams/ch01-four-chains.svg)

i.MX 8M Mini에는 DRAM을 켜는 프로그램이 따로 있습니다. SPL(Secondary Program Loader)은 U-Boot를 빌드하면 함께 나오는 작은 앞부분입니다. DRAM을 켜기 전에는 SRAM밖에 없는데 U-Boot 전체는 거기에 들어가지 않으므로 나눈 것입니다. BL1과 BL2의 일은 BootROM과 SPL이 하므로 TF-A에서는 BL31만 가져옵니다.

새 보드의 체인은 다음을 차례로 물으면 정해집니다.

1. **DRAM을 켜야 하는가?** 켜야 하고 부트로더가 SRAM에 다 들어가지 않으면 SPL이나 BL2 같은 앞 단계를 둡니다.
2. **EL3이 있고, 커널이 그곳의 서비스를 쓰는가?** 쓴다면 BL31을 둡니다. 코어를 켜고 끄는 요청의 규격이 PSCI(Power State Coordination Interface)입니다. 실제 보드에서 DTB의 `psci` 노드에 `method = "smc"`가 적혀 있으면 EL3에 응답할 프로그램이 있어야 합니다.
3. **운영체제가 무엇을 기대하는가?** 배포판의 설치 이미지처럼 UEFI를 기대하면 EDK II를 쓰거나 U-Boot의 UEFI 기능을 켭니다. DTB로 부팅하는 임베디드 Linux면 U-Boot로 충분합니다.

실제로는 처음부터 조립하지 않고 SoC 회사가 지원하는 구성에서 출발합니다. 위의 질문은 그 구성의 각 단계가 왜 있는지, 빼도 되는지를 판단할 때 씁니다. 예를 들어 부팅 시간을 줄이려고 U-Boot 본체를 건너뛰는 [Falcon Mode](/blog/embedded/bootloader/chapter05-falcon-mode)는, SPL이 커널을 올리고 넘길 값을 준비하는 일까지 맡을 수 있을 때만 됩니다.

RISC-V에서는 BL31의 자리를 OpenSBI가 맡습니다([Ch 2](/blog/embedded/bootloader/chapter02-u-boot-position)). 32비트 Arm, RISC-V, x86의 커널이 요구하는 상태는 [Ch 19](/blog/embedded/bootloader/chapter19-kernel-handoff)에서 비교합니다.

## 멈춘 부팅에 이 표를 씁니다

보드가 멈추면 마지막 줄을 찍은 프로그램을 찾고, 그 프로그램이 하던 일을 봅니다. 앞의 TF-A 로그가 `BL1: Booting BL31`에서 끊겼다고 가정하고 그 앞까지만 잘라 스크립트에 넣어 봤습니다.

```text
$ python3 bootwalk.py cut.log
BL1 -> BL2: jump to 0xe05b000, starts in EL1h
BL1 -> BL31: no entry point printed (cut off here, or a release build)
U-Boot banner: none
```

BL2까지는 실행됐으니 BL1과 flash 읽기는 의심하지 않아도 됩니다. 볼 곳은 BL31의 이미지와 주소입니다. U-Boot의 설정이나 커널을 고쳐도 달라지지 않습니다.

| 마지막에 말한 것 | 그 뒤에 하던 일 | 먼저 볼 곳 |
| --- | --- | --- |
| 아무도 없음 | BootROM의 이미지 읽기, 콘솔 켜기 | boot mode, 이미지를 쓴 위치, UART |
| SPL | DRAM 켜기, 다음 이미지 읽기 | DDR 설정([Ch 9](/blog/embedded/bootloader/chapter09-dram-init)), 이미지의 위치([Ch 28](/blog/embedded/bootloader/chapter28-flash-layout)) |
| BL31 | U-Boot로 내려가기 | U-Boot의 주소, U-Boot의 콘솔 |
| U-Boot | 커널 찾기와 적재 | 저장 장치([Ch 10](/blog/embedded/bootloader/chapter10-storage-boot)), 환경 변수 |
| U-Boot의 `Starting kernel ...` | CPU 상태를 맞추고 점프 | DTB, 커널의 콘솔([Ch 19](/blog/embedded/bootloader/chapter19-kernel-handoff)) |

로그 한 줄마다 무엇이 증명되는지 자세히 읽는 방법은 [BSP Ch 10](/blog/embedded/bsp/chapter10-first-boot)에 있습니다.

부팅 시간을 잴 때도 단계의 경계가 중요합니다. 위 UEFI 로그에서 커널 시계는 `/init`을 2.27초, systemd를 5.46초로 적었습니다. 이 시계는 커널이 시작한 뒤부터 갑니다. 그 앞의 펌웨어와 부트로더가 쓴 시간은 들어 있지 않으므로 따로 재야 합니다. 방법은 [BSP Ch 15](/blog/embedded/bsp/chapter15-boot-time-optimization)에서 다룹니다.

## 정리

- 부트로더는 DRAM 초기화, 이미지 적재, 커널에 넘길 값 준비, CPU 상태 맞추기, 부팅 대상 고르기를 맡습니다.
- 첫 명령어의 EL은 CPU가 구현한 가장 높은 EL입니다. EL3이 없으면 EL3 프로그램도 필요 없습니다.
- 단계 수는 DRAM을 켜야 하는지, EL3에 남을 프로그램이 필요한지, 운영체제가 UEFI를 기대하는지로 정해집니다.
- 멈춘 부팅은 마지막에 말한 프로그램이 맡은 일부터 봅니다. shim처럼 아무 말도 하지 않는 단계가 있다는 점도 기억합니다.

## 다음 편

[Ch 2: Das U-Boot vs TF-A vs EDK II](/blog/embedded/bootloader/chapter02-u-boot-position)에서는 이 글에 나온 프로젝트들이 어느 자리를 맡는지 봅니다. i.MX 8M Mini의 부트 이미지 하나를 만들 때 어느 프로젝트의 파일이 필요한지 확인하고, RISC-V의 OpenSBI도 실행합니다.

## 관련 항목

- [Ch 4: Arm 임베디드 부트 단계](/blog/embedded/bootloader/chapter04-boot-stages) — 로그의 주소 `0xe05b000`과 `0xe090000`이 어디서 계산되는지
- [Ch 19: Linux Kernel Boot ABI](/blog/embedded/bootloader/chapter19-kernel-handoff) — 커널의 첫 명령어에서 멈춰 `x0`~`x3`을 직접 읽는 과정
- [BSP Ch 6: U-Boot 새 보드 포팅](/blog/embedded/bsp/chapter06-u-boot-porting) — 이 체인을 새 보드에 맞추고, 남은 옛 값을 찾는 방법
- [Embedded Security Ch 2: Secure Boot 체인](/blog/embedded/embedded-security/chapter02-secure-boot) — 앞 단계가 다음 단계의 서명을 확인하게 만드는 방법
- [Linux v6.12: Booting AArch64 Linux](https://docs.kernel.org/6.12/arch/arm64/booting.html) — 커널이 요구하는 상태의 원문
- [TF-A v2.15.0: QEMU virt](https://github.com/TrustedFirmware-A/trusted-firmware-a/blob/v2.15.0/docs/plat/qemu.rst) — BL1과 FIP를 만들어 실행하는 명령
- [U-Boot v2024.04: QEMU ARM](https://docs.u-boot.org/en/v2024.04/board/emulation/qemu-arm.html) — `qemu_arm64_defconfig`를 빌드하고 실행하는 명령
- [Arm: AArch64 Exception model](https://developer.arm.com/-/media/Arm%20Developer%20Community/PDF/Learn%20the%20Architecture/Exception%20model.pdf) — EL과 reset의 설명
