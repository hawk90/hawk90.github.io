---
title: "첫 부팅 추적 — 0%부터 login prompt까지의 단계 분석"
slug: "embedded/bsp/chapter10-first-boot"
date: 2026-05-18T09:10:00
description: "첫 부팅이 중간에 멈췄을 때 이미 된 것과 아직 안 된 것을 어떻게 가를까요. TF-A부터 login까지 끝까지 돌린 로그에서 줄마다 무엇이 증명되는지 읽고, 정상 로그와 비교해 처음 달라진 곳을 찾습니다."
series: "BSP Development"
seriesOrder: 10
tags: [embedded, bsp, boot, debugging]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **콘솔의 마지막 줄은 어디서 멈췄는지만이 아니라, 그 앞의 무엇이 이미 됐는지도 알려 줍니다.** 정상 부팅 로그를 하나 저장해 두고, 멈춘 로그와 처음 달라지는 줄부터 봅니다.

## 어떤 문제를 푸는가

새로 만든 보드에 처음 전원을 넣었습니다. 콘솔에 로그가 몇십 줄 나오더니 멈췄습니다. DDR 설정이 틀렸을 수도, 커널 설정이 틀렸을 수도, SD 카드가 문제일 수도 있습니다. 모두 의심하면 며칠이 걸립니다.

**여기까지 나왔다면 무엇은 더 의심하지 않아도 될까요?** 이 글은 끝까지 성공한 부팅 하나를 따라가며 줄마다 무엇이 증명되는지 읽습니다. 실패한 로그의 원인을 찾는 일은 [Ch 11](/blog/embedded/bsp/chapter11-bootlog-debugging)에서 이어집니다.

로그는 QEMU 11.1.3의 `virt` 머신(`secure=on`, Cortex-A57 네 개, 메모리 1 GB)에서 받았습니다. TF-A v2.15.0, U-Boot v2024.04, [Ch 8](/blog/embedded/bsp/chapter08-kernel-config)에서 만든 Linux 6.12, Debian 13 rootfs를 차례로 실행했습니다. 실제 보드와 다른 곳은 i.MX 8M Plus의 소스로 짚습니다.

## 한 번의 부팅을 끝까지 봅니다

부팅은 이어달리기와 같습니다. 앞 주자가 다음 프로그램을 메모리에 올리고 그리로 넘어가면, 앞 주자는 대개 다시 나타나지 않습니다. 주자마다 처음 찍는 줄이 다르므로 누가 바통을 받았는지 알 수 있습니다.

| 호스트 시각 | 단계 | 시리얼에 찍힌 첫 줄 |
|---:|---|---|
| 0.052 s | TF-A BL1 | `NOTICE:  Booting Trusted Firmware` |
| 0.055 s | BL2 | `NOTICE:  BL1: Booting BL2` |
| 0.070 s | BL31 | `NOTICE:  BL1: Booting BL31` |
| 0.075 s | BL33로 나감 | `INFO:    BL31: Preparing for EL3 exit to normal world` |
| 0.085 s | U-Boot proper | `U-Boot 2024.04 (Nov 16 2026 - 07:07:34 +0000)` |
| 2.097 s | TFTP로 커널 38,246,912바이트 적재 끝 | `Bytes transferred = 38246912 (2479a00 hex)` |
| 2.713 s | 커널로 점프 | `Starting kernel ...` |
| 2.742 s | 커널 첫 printk | `Booting Linux on physical CPU 0x0000000000 [0x411fd070]` |
| 3.609 s | init 실행 | `Run /sbin/init as init process` |
| 15.223 s | systemd 목표 도달 | `Reached target multi-user.target - Multi-User System.` |

시각은 QEMU를 띄운 때부터 PC에서 잰 초입니다. QEMU가 CPU의 명령을 소프트웨어로 흉내 내므로(TCG) 보드의 시간과는 다릅니다. 2초 남짓한 U-Boot 구간에는 명령을 손으로 넣고 커널을 네트워크로 받은 시간이 들어 있습니다. 어디서 시간을 줄일지는 [Ch 15](/blog/embedded/bsp/chapter15-boot-time-optimization)에서 이 기록을 다시 씁니다.

i.MX 8M Plus에서는 앞부분의 주자가 다릅니다. SoC의 BootROM과 U-Boot SPL이 BL1과 BL2의 일을 합니다([Ch 7](/blog/embedded/bsp/chapter07-tfa-trustzone)). SPL의 첫 줄은 `U-Boot SPL 2024.04 (...)`이고, BL31부터는 순서가 같습니다. 그림은 이 보드에서 각 주자의 첫 줄이 보였을 때 이미 끝난 일입니다.

![SPL, BL31, U-Boot, 커널, init의 첫 줄이 보이면 이미 된 일. SPL은 ROM의 이미지 읽기와 콘솔, BL31은 SPL의 이미지 읽기, U-Boot는 DRAM과 U-Boot 코드의 실행, 커널은 Image와 DTB 읽기, init은 저장 장치와 파일 시스템](/images/blog/bsp/diagrams/ch10-line-proves.svg)

## 첫 줄이 나오기까지

첫 줄은 가장 많은 것을 증명합니다. i.MX 8M Plus에서 `U-Boot SPL`이 보였다면 전원과 reset이 풀렸고, BootROM이 부트 스위치가 고른 곳에서 이미지를 찾았고, 콘솔 UART의 핀과 클록이 맞습니다. BootROM은 아무것도 찍지 않으므로, 화면이 비어 있으면 이 가운데 어느 것인지 콘솔만으로는 알 수 없습니다. 시리얼 어댑터의 전압과 TX·RX를 엇갈려 이었는지부터 확인합니다. 그다음 부트 스위치([Ch 2](/blog/embedded/bsp/chapter02-datasheet)), 이미지를 쓴 위치([Ch 17](/blog/embedded/bsp/chapter17-image-packaging)), UART의 핀과 클록([Ch 4](/blog/embedded/bsp/chapter04-pinmux-clock))을 차례로 봅니다.

**이 줄이 DRAM까지 증명하지는 않습니다.** EVK의 SPL은 [배너를 찍은 뒤에 DRAM을 켭니다](https://github.com/u-boot/u-boot/blob/v2024.04/board/freescale/imx8mp_evk/spl.c). 배너 다음에 멈췄거나 `Training FAILED`가 보이면 [Ch 5](/blog/embedded/bsp/chapter05-ddr-params)로 돌아갑니다.

QEMU에는 BootROM이 없어 TF-A의 BL1이 첫 주자입니다.

```text
NOTICE:  Booting Trusted Firmware
NOTICE:  BL1: v2.15.0(debug):
...
INFO:    BL1: Loading BL2
NOTICE:  BL1: Booting BL2
NOTICE:  BL2: v2.15.0(debug):
...
INFO:    BL2: Loading image id 5
INFO:    Loading image id=5 at address 0x60000000
```

`image id 5`는 U-Boot입니다. TF-A는 이미지마다 번호를 붙이고, Linux를 부팅하는 부트로더인 BL33이 5번입니다. BL31(3번)까지 함께 나오는 로그는 [Bootloader Ch 1](/blog/embedded/bootloader/chapter01-boot-problem)에 있습니다.

## BL31에서 U-Boot로

BL31은 가장 높은 권한(EL3)에 남아 코어 켜기와 reset 요청을 받는 프로그램입니다. 할 일을 마치면 다음 주소를 찍고 넘어갑니다.

```text
NOTICE:  BL1: Booting BL31
...
NOTICE:  BL31: v2.15.0(debug):
INFO:    ARM GICv2 driver initialized
INFO:    BL31: Initializing runtime services
...
INFO:    BL31: Preparing for EL3 exit to normal world
INFO:    Entry point address = 0x60000000
INFO:    SPSR = 0x3c5
```

debug로 빌드한 BL31이라 `INFO` 줄이 보입니다. 기본인 release 빌드에서는 `NOTICE` 줄만 나옵니다. `Entry point address`는 U-Boot를 읽어 둔 주소여야 합니다. 이 QEMU용 U-Boot는 어느 주소에 올려도 도는 위치 독립 빌드라 이 조건만 맞으면 됩니다. i.MX 8M Plus EVK의 U-Boot는 `CONFIG_TEXT_BASE`인 `0x40200000`에서 돌도록 만들어지므로 그 값과도 같아야 합니다.

BL31의 줄이 없는데 U-Boot 배너가 나왔다면 셋 중 하나입니다. BL31이 다른 UART에 찍었거나, `LOG_LEVEL`을 낮춰 빌드했거나, `u-boot.itb`에 `atf`가 아예 없는 경우입니다. 마지막이면 SPL이 [U-Boot로 바로 넘어가고](https://github.com/u-boot/u-boot/blob/v2024.04/common/spl/spl_fit.c#L786-L843), 코어를 켜 줄 BL31이 없어 커널에서야 문제가 드러납니다. U-Boot가 떴다고 BL31까지 믿지는 않습니다.

```text
U-Boot 2024.04 (Nov 16 2026 - 07:07:34 +0000)

DRAM:  1 GiB
Core:  51 devices, 14 uclasses, devicetree: board
Flash: 32 MiB
Loading Environment from Flash... *** Warning - bad CRC, using default environment

In:    serial,usbkbd
...
Net:   eth0: virtio-net#32
...
Hit any key to stop autoboot:  2  0
```

U-Boot 배너가 보이면 DRAM이 동작합니다. U-Boot는 DRAM에서 실행되고, 곧 자신을 DRAM의 위쪽으로 옮긴 다음 나머지 장치를 켭니다. 다만 크기가 맞는지는 따로 봅니다. `DRAM:` 줄의 숫자가 회로도의 용량과 다르면 뒤에서 커널이 없는 메모리를 쓰려다 멈춥니다.

`bad CRC, using default environment`는 고장이 아닙니다. 환경 변수를 한 번도 저장하지 않은 보드에서 나오는 줄입니다. 저장한 적이 있는데 나온다면 [Ch 6](/blog/embedded/bsp/chapter06-u-boot-porting)의 저장 위치를 확인합니다.

## U-Boot에서 커널로

U-Boot가 커널과 DTB를 메모리에 읽고 `booti`로 넘깁니다. 커널 인자는 `bootargs` 변수에 담습니다. 이 부팅에 준 값은 다음과 같고, 부팅 뒤 `/proc/cmdline`에도 같은 문자열이 있었습니다.

```text
console=ttyAMA0 earlycon root=PARTUUID=1f342af3-3c35-4bc7-9e48-59628a9a5f7a rootwait ro
```

```text
=> booti ${kernel_addr_r} - ${fdtcontroladdr}
## Flattened Device Tree blob at 7e693910
   Booting using the fdt blob at 0x7e693910
...
   Loading Device Tree to 000000007d686000, end 000000007d68b462 ... OK
...
Starting kernel ...
```

`Starting kernel ...`은 U-Boot가 찍는 마지막 줄입니다. **커널이 시작했다는 증거가 아니라 U-Boot가 할 일을 마쳤다는 증거입니다.** `booti`는 이 줄 앞에서 [커널 파일의 표식을 확인하므로](https://github.com/u-boot/u-boot/blob/v2024.04/arch/arm/lib/image.c#L41-L46), 엉뚱한 파일을 읽었다면 `Bad Linux ARM64 Image magic!`에서 멈춥니다. DTB의 형식도 이때 확인합니다. 여기까지 왔다면 저장 장치나 네트워크에서 파일을 읽는 것도 됩니다.

커널이 정말 시작했는지는 다음 줄로 압니다.

```text
[    0.000000] Booting Linux on physical CPU 0x0000000000 [0x411fd070]
[    0.000000] Linux version 6.12.0 (root@localhost) (gcc (Debian 14.2.0-19) 14.2.0, GNU ld (GNU Binutils for Debian) 2.44) #1 SMP PREEMPT Mon Nov 16 08:10:06 UTC 2026
...
[    0.000000] Machine model: linux,dummy-virt
...
[    0.000000] earlycon: pl11 at MMIO 0x0000000009000000 (options '')
[    0.000000] printk: legacy bootconsole [pl11] enabled
```

이 가운데 `Machine model`을 꼭 읽습니다. 커널이 받은 DTB에 적힌 보드 이름입니다. 새 보드인데 EVK의 이름이 나온다면 DTB를 바꿔 넣지 않은 것이고, 뒤에서 생길 이상한 고장 여럿이 이 한 줄로 설명됩니다. `Linux version` 줄의 빌드 날짜로는 방금 만든 커널인지 확인합니다.

이 줄들이 일찍 보이는 것은 커널 인자에 `earlycon`을 넣었기 때문입니다. `earlycon`은 정식 UART 드라이버가 올라오기 전에 쓰는 임시 콘솔입니다. 없으면 커널이 멀쩡히 돌아도 한동안 조용하고, 콘솔 이름까지 틀리면 끝까지 조용합니다. 첫 부팅에는 언제나 넣습니다.

## 커널에서 login까지

정식 콘솔 드라이버가 올라오면 임시 콘솔은 꺼집니다. 여기서 화면이 끊기면 커널이 아니라 `console=`에 적은 이름을 의심합니다.

```text
[    0.218514] printk: legacy bootconsole [pl11] disabled
...
[    0.445550] virtio_blk virtio0: [vda] 16777216 512-byte logical blocks (8.59 GB/8.00 GiB)
[    0.458936]  vda: vda1 vda15
```

`vda: vda1 vda15`는 디스크와 파티션 표를 모두 읽었다는 뜻입니다. i.MX에서는 `mmcblk1: p1 p2`와 같은 모양입니다. 이 줄 없이 root를 찾지 못한다는 오류가 나오면 `root=`의 값보다 저장 장치를 먼저 봅니다. 장치가 늦게 나타나는 것이라면 커널 인자의 `rootwait`가 기다려 줍니다. 이미 넣었는데도 나타나지 않으면 드라이버와 DT를 봅니다.

```text
[    0.599186] EXT4-fs (vda1): INFO: recovery required on readonly filesystem
...
[    0.665036] EXT4-fs (vda1): recovery complete
[    0.666980] EXT4-fs (vda1): mounted filesystem 6ab127dd-2315-4d4b-9afe-d56a5d309f78 ro with ordered data mode. Quota mode: none.
[    0.667422] VFS: Mounted root (ext4 filesystem) readonly on device 254:1.
...
[    0.755344] Freeing unused kernel memory: 2880K
[    0.756240] Run /sbin/init as init process
```

`Mounted root`까지 오면 저장 장치와 파일 시스템 드라이버가 모두 됩니다. 앞의 `recovery required`는 이 디스크를 쓰던 가상 머신을 강제로 껐기 때문에 나왔습니다. 정상 종료한 디스크에는 없습니다. 보드에서 부팅할 때마다 보인다면 매번 전원을 그냥 끊고 있다는 뜻입니다.

`Run /sbin/init`은 커널이 사용자 공간으로 바통을 넘긴 줄입니다. `Starting kernel ...`과 마찬가지로 받은 쪽이 잘 도는지는 아직 모릅니다. systemd의 첫 줄이 그것을 확인해 줍니다.

```text
[    1.124174] systemd[1]: systemd 257.13-1~deb13u1 running in system mode (+PAM +AUDIT ...)
[    1.125286] systemd[1]: Detected architecture arm64.

Welcome to Debian GNU/Linux 13 (trixie)!

[    1.139284] systemd[1]: Hostname set to <localhost>.
...
[  OK  ] Reached target multi-user.target - Multi-User System.
...
Debian GNU/Linux 13 localhost ttyAMA0

localhost login:
```

`multi-user.target`에 닿았는데 login이 없다면 시리얼에 login을 띄우는 `serial-getty@ttyAMA0.service`를 봅니다. `@` 뒤의 이름이 콘솔 장치와 같아야 합니다. i.MX 8M Plus EVK라면 `ttymxc1`입니다.

## 마지막 줄로 의심할 곳을 줄입니다

지금까지 읽은 것을 뒤집으면 표가 됩니다. 가운데 칸은 더 의심하지 않아도 되는 것입니다. i.MX 8M Plus를 기준으로 적었습니다.

| 마지막으로 나온 줄 | 이미 된 것 | 먼저 볼 곳 |
|---|---|---|
| 아무것도 없음 | 없음 | 전원과 reset, 부트 스위치, 이미지 위치, UART 핀과 클록 |
| `U-Boot SPL ...` | ROM, 콘솔 | 전원 칩(PMIC) 설정, DRAM([Ch 5](/blog/embedded/bsp/chapter05-ddr-params)) |
| `Trying to boot from BOOTROM` | DRAM 초기화 단계를 지나감 | `u-boot.itb`와 BL31([Ch 7](/blog/embedded/bsp/chapter07-tfa-trustzone)) |
| `NOTICE:  BL31: ...` | SPL의 이미지 읽기 | U-Boot 주소와 콘솔 |
| `U-Boot 2024.04 ...`와 그 아래 몇 줄 | DRAM, U-Boot 읽기 | `DRAM:`의 크기, 환경의 `bootcmd`, 커널과 DTB의 위치와 파일 이름 |
| `Starting kernel ...` | U-Boot 전체, 커널 파일과 DTB의 형식 | [Ch 11의 첫 갈래](/blog/embedded/bsp/chapter11-bootlog-debugging) |
| `psci: probing for conduit method from DT.` | DTB 읽기 | PSCI의 `method`([Ch 9](/blog/embedded/bsp/chapter09-smp-bringup)) |
| `... bootconsole [...] disabled` | 커널 초기화의 앞부분 | `console=`의 이름, UART 드라이버 |
| `Waiting for root device ...` | 커널 초기화의 대부분, 콘솔 | `root=`의 값, 저장 장치 드라이버와 디바이스 트리([Ch 8](/blog/embedded/bsp/chapter08-kernel-config)) |
| `mmcblk1: p1 p2` | 저장 장치와 파티션 표 읽기 | `root=`의 값, 파일 시스템 드라이버 |
| `Run /sbin/init as init process` | 저장 장치, root 파일 시스템 | rootfs 안의 init, 콘솔 이름 |
| `Reached target multi-user.target` | 부팅 전체 | `serial-getty@<콘솔>.service` |

`Trying to boot from BOOTROM`에서 멈췄다면 `u-boot.itb`에 BL31(`atf`)이 들어 있는지, 그 `load`와 `entry`가 모두 `0x970000`인지 봅니다. TF-A가 i.MX 8M Plus의 BL31 자리(`BL31_BASE`)로 정한 주소입니다. 다른 주소면 실행 중인 SPL을 덮을 수 있습니다.

"DRAM 초기화 단계를 지나감"은 DRAM이 멀쩡하다는 말이 아닙니다. 설정이 아슬아슬하면 이 줄을 지나 커널에서 엉뚱하게 죽습니다. 죽는 자리가 부팅할 때마다 바뀌면 표의 줄과 상관없이 DRAM부터 다시 봅니다.

## 정상 로그를 저장해 비교합니다

표는 어느 보드에나 맞게 적은 것이라 거칩니다. 내 보드가 한 번이라도 끝까지 부팅했다면 더 좋은 기준이 생깁니다. 시리얼 프로그램의 기록 기능으로 그 로그를 저장합니다.

두 로그를 `diff`로 바로 비교하면 모든 줄이 다르다고 나옵니다. 시각과 주소가 부팅할 때마다 바뀌기 때문입니다. 아래 스크립트는 숫자를 지운 뒤, 두 로그에 함께 나온 마지막 줄을 찾고, 그 앞에서 빠진 줄과 그 뒤에 나왔어야 할 줄을 보여 줍니다.

```python title="lastgood.py"
# usage: python3 lastgood.py good.log bad.log
import re, sys


def lines(path):
    out = []
    for raw in open(path, errors="replace"):
        text = re.sub(r"^\[ *\d+\.\d+\] ", "", raw.strip())  # drop the kernel time
        text = re.sub(r"0x[0-9a-fA-F]+|\b[0-9a-f]{8,}\b|\d+", "N", text)  # numbers change every boot
        if text:
            out.append((text, raw.rstrip()))
    return out


good, bad = lines(sys.argv[1]), lines(sys.argv[2])
seen = {text for text, _ in bad}
last = max((i for i, (text, _) in enumerate(good) if text in seen), default=-1)
for text, raw in good[: max(last, 0)]:
    if text not in seen:
        print("missing before it:", raw)
if last >= 0:
    print("last common line :", good[last][1])
for text, raw in good[last + 1 : last + 4]:
    print("missing after it :", raw)
known = {text for text, _ in good}
for text, raw in bad:
    if text not in known:
        print("only in bad log  :", raw)
```

사용법을 보이려고 이 글과 다음 글에 실린 조각으로 만든 두 파일을 넣었습니다. `good.log`는 이 글의 조각을 이은 것입니다. `bad.log`는 `vda1 vda15` 줄까지는 같고, 그 뒤에 [Ch 11](/blog/embedded/bsp/chapter11-bootlog-debugging)에서 `root=`를 빼고 부팅한 panic 조각을 이었습니다.

```text
$ python3 lastgood.py good.log bad.log | head -7
last common line : [    0.458936]  vda: vda1 vda15
missing after it : [    0.599186] EXT4-fs (vda1): INFO: recovery required on readonly filesystem
missing after it : [    0.665036] EXT4-fs (vda1): recovery complete
missing after it : [    0.666980] EXT4-fs (vda1): mounted filesystem 6ab127dd-2315-4d4b-9afe-d56a5d309f78 ro with ordered data mode. Quota mode: none.
only in bad log  : [    0.603386] VFS: Cannot open root device "" or unknown-block(0,0): error -6
only in bad log  : [    0.604370] Kernel panic - not syncing: VFS: Unable to mount root fs on unknown-block(0,0)
only in bad log  : [    0.604734] CPU: 2 UID: 0 PID: 1 Comm: swapper/0 Not tainted 6.12.0 #1
```

`missing before it`이 한 줄도 없으므로 여기까지는 빠진 줄이 없습니다. 디스크와 파티션은 보였고(`vda1 vda15`) 그다음에 할 mount가 없습니다. 저장 장치가 아니라 `root=`를 볼 차례라는 것이 panic 메시지를 해석하기 전에 드러납니다. 숫자를 모두 지우므로 용량이나 주소가 달라진 것은 찾지 못합니다. 메모리 크기와 `Machine model`은 눈으로 봅니다. 여러 코어가 동시에 찍는 줄은 순서가 바뀔 수 있으니, 결과가 이상하면 두 로그의 그 부분을 직접 펼쳐 봅니다.

> ⚠️ 정상 로그는 커널 인자에 `quiet`를 넣지 않고 받습니다. 넣으면 비교할 줄이 대부분 사라집니다. 저장할 때는 U-Boot와 커널의 버전, `printenv` 결과도 함께 둡니다.

## 정리

- 단계의 첫 줄은 앞 단계가 일을 마쳤다는 증거입니다. 첫 줄이 나온 단계보다 앞은 뒤로 미룹니다.
- `Starting kernel ...`과 `Run /sbin/init`은 넘긴 쪽의 말입니다. 받은 쪽이 시작했는지는 그다음 줄로 확인합니다.
- 첫 부팅에서는 `DRAM:`의 크기, `Linux version`의 날짜, `Machine model`의 이름을 읽습니다. 틀린 파일로 디버깅하는 일을 막아 줍니다.
- 한 번 성공하면 로그를 저장합니다. 다음에 멈췄을 때 빠진 줄과 마지막으로 같았던 줄부터 봅니다.

## 다음 편 예고

[Ch 11: 부트로그 디버깅](/blog/embedded/bsp/chapter11-bootlog-debugging)에서는 `Starting kernel ...` 뒤로 화면이 조용할 때, 커널이 죽은 것인지 콘솔만 안 보이는 것인지 가르는 법부터 다룹니다.

## 관련 항목

- [Ch 9: Multi-core SMP bring-up](/blog/embedded/bsp/chapter09-smp-bringup) — 부팅은 됐는데 코어 수가 모자랄 때
- [Ch 15: 부트 시간 최적화](/blog/embedded/bsp/chapter15-boot-time-optimization) — 같은 부팅에서 시간을 쓰는 곳
- [Recipe 7-01: Linux 부팅 흐름](/blog/embedded/modern-recipes/part7-01-linux-boot-flow) — i.MX8M Mini에서 단계 사이에 넘기는 값과 initramfs
- [Bootloader Ch 4: Arm 부트 단계](/blog/embedded/bootloader/chapter04-boot-stages) — BL1·BL2·SPL이 나뉜 까닭과 메모리 배치
