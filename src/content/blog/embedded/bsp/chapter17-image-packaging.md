---
title: "BSP 이미지 패키징 — Flash Layout·Partition·GPT 설계"
slug: "embedded/bsp/chapter17-image-packaging"
date: 2026-05-18T09:17:00
description: "U-Boot·커널·rootfs를 SD 카드 이미지 하나로 묶고 QEMU에서 부팅합니다. 일부러 망가뜨린 카드 아홉 장으로 로그가 멈춘 곳과 틀린 바이트를 잇고, 굽기 전에 이미지만 읽어 배치 실수를 잡는 검사 도구를 만듭니다."
series: "BSP Development"
seriesOrder: 17
tags: [embedded, bsp, image, partition, gpt]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **빌드한 파일이 모두 멀쩡해도, 읽는 쪽이 기대하는 자리에 없으면 보드는 부팅하지 못합니다.** 로그가 멈춘 곳은 어느 영역부터 의심할지 알려 주고, 배치 실수는 대부분 굽기 전에 이미지 파일만 읽어도 찾을 수 있습니다.

## 어떤 문제를 푸는가

U-Boot와 커널, rootfs를 각각 빌드했습니다. U-Boot는 프롬프트까지 떴고, 커널과 rootfs도 QEMU에서 부팅해 봤습니다. 이제 셋을 파일 하나로 묶어 SD 카드에 구웠는데 시리얼 콘솔에 아무 글자도 나오지 않습니다. 오류 메시지가 없으니 어디부터 봐야 할지 알 수 없습니다.

카드에는 "여기부터 부트로더"라고 알려 주는 표시가 없습니다. 전원을 켠 SoC는 정해진 위치의 바이트를 무조건 읽고, 그다음 단계도 자기가 아는 위치만 읽습니다. 편지를 주소가 아니라 "왼쪽에서 세 번째 우편함"으로 배달하는 것과 비슷합니다. 한 칸만 밀려도 받는 사람은 편지가 왔는지조차 모릅니다.

그래서 이 글은 질문 하나를 따라갑니다. **어느 바이트가 어디에 있어야 하고, 틀렸다면 굽기 전에 어떻게 알아내는가?** 먼저 정상 이미지를 만들어 부팅하고, 실제로 하기 쉬운 실수를 하나씩 넣은 카드 아홉 장으로 로그가 어디서 멈추는지 봅니다. 그다음 이미지 파일만 읽어 같은 실수를 찾아내는 `imgcheck.py`를 만듭니다.

보드는 Allwinner H3 SoC를 쓰는 Orange Pi PC이고 QEMU의 `orangepi-pc`로 실행합니다. [Ch 16](/blog/embedded/bsp/chapter16-rootfs)의 `virt` 보드에서 바꾼 이유가 있습니다. `virt`는 카드의 부트로더 위치를 읽지 않지만, `orangepi-pc`는 실제 H3처럼 SD 카드의 8 KB 위치에서 첫 코드를 가져옵니다. 이 글에 나오는 8 KB는 H3의 값이고, 다른 SoC의 값은 [따로 모았습니다](#다른-soc는-다른-자리를-읽습니다). 파일 전체와 준비 명령은 [글 끝](#전체-코드로-재현하기)에 있습니다.

## 무엇이 어디에 있어야 하는가

먼저 파티션을 어디에 적을지 정해야 합니다. 저장 장치에 따라 고를 수 있는 방식이 다릅니다.

| 방식 | 파티션 정보가 있는 곳 | 쓰는 곳 |
|------|------|------|
| MBR | 0번 섹터 안의 기본 항목 네 개 | 단순한 SD 카드 |
| GPT | 1번 섹터의 헤더와 따로 놓인 항목 배열 | SD 카드, eMMC |
| MTD 파티션 | 카드가 아니라 커널 명령줄이나 디바이스 트리 | raw NAND, NOR |

이 글은 GPT(GUID Partition Table)를 씁니다. 파티션을 다섯 개 만들고, 이름과 고유 번호로 서로 구별해야 하기 때문입니다. 고유 번호는 PARTUUID라고 하며, 커널에 `root=PARTUUID=...`로 넘기면 장치 이름이 `mmcblk0`에서 `mmcblk1`로 바뀌어도 같은 파티션을 찾습니다.

GPT는 디스크를 512바이트 섹터로 나누고 LBA(Logical Block Address)라는 번호를 붙여 씁니다. 기본 배치는 다음과 같습니다.

| LBA | 카드에서의 위치 | 내용 |
|------|------|------|
| 0 | 0 | 보호용 MBR(protective MBR) |
| 1 | 512바이트 | 헤더. 항목 배열의 위치와 체크섬이 들어 있음 |
| 2~33 | 1~17 KB | 항목 배열. 128바이트짜리 항목 128개 |
| 마지막 33개 | 카드의 끝 | 백업(backup) 항목 배열과 백업 헤더 |

보호용 MBR은 디스크 전체를 파티션 하나가 차지한 것처럼 적어 둔 옛 형식의 표입니다. GPT를 모르는 도구가 빈 디스크로 여기고 새 표를 쓰는 일을 막습니다.

여기서 H3의 문제가 드러납니다. 부트 ROM(boot ROM)은 SoC 안에 새겨져 전원을 켜면 가장 먼저 도는 코드로, [Ch 6](/blog/embedded/bsp/chapter06-u-boot-porting)에서 BootROM이라고 부른 것입니다. H3의 부트 ROM이 읽는 8 KB는 기본 항목 배열 1~17 KB의 **한가운데**입니다. 둘을 모두 기본 위치에 두면 나중에 쓴 쪽이 먼저 쓴 쪽을 덮습니다. 다행히 헤더가 항목 배열의 위치를 따로 적어 두므로 배열을 옮길 수 있습니다. 이 글은 1 MB로 옮깁니다. 항목 수를 56개로 줄여 8 KB 앞에서 끝내는 방법은 [Bootloader Ch 28](/blog/embedded/bootloader/chapter28-flash-layout)에 있습니다.

![SD 카드의 바이트 배치와 읽는 순서. 부트 ROM은 8 KB의 SPL을, SPL은 40 KB의 U-Boot 본체를, U-Boot는 GPT에서 찾은 boot-a를, 커널은 PARTUUID로 찾은 rootfs-a를 읽고, 각 단계가 실패했을 때 콘솔에 남는 로그가 오른쪽에 있다](/images/blog/bsp/diagrams/ch17-card-map.svg)

왼쪽은 완성된 카드이고 가운데는 읽는 순서입니다. SPL(Secondary Program Loader)은 부트 ROM이 처음 실행하는 작은 U-Boot입니다. 1번과 2번은 GPT를 보지 않고 숫자로 정한 위치만 읽습니다. 3번부터 GPT를 읽어 파티션을 찾습니다. 오른쪽 붉은 글씨가 이 글의 지도입니다. 로그가 멈춘 줄을 보면 어느 상자의 바이트부터 의심할지 정할 수 있습니다. 3번이나 4번에서 멈췄다면 화살표가 이어진 파티션보다 GPT 헤더와 항목 배열을 먼저 봅니다. 파티션을 찾는 데 둘 다 쓰기 때문입니다.

boot와 rootfs가 두 벌인 이유는 업데이트 때문입니다. 함께 쓰는 boot와 rootfs 한 쌍을 슬롯(slot)이라고 하고, 이 카드에는 A와 B가 있습니다. 쓰고 있는 A 슬롯은 그대로 두고 B 슬롯에 새 버전을 쓴 뒤 B로 부팅하면, 도중에 전원이 꺼져도 A가 남습니다. `data`는 업데이트해도 지우지 않을 자료를 두는 곳입니다.

## genimage로 이미지 조립

`genimage`는 설정 파일 하나를 읽어 파티션 이미지와 디스크 이미지를 만드는 도구입니다. Buildroot의 BeagleBone 이미지도 이 도구로 조립합니다([Buildroot Ch 10](/blog/embedded/buildroot/chapter10-real-board)). 아래 설정에서는 `u-boot`의 `offset`과 `gpt-location`을 눈여겨보면 됩니다.

```text title="sdcard.cfg"
image boot-a.vfat {
    vfat {
        files = {"zImage", "sun8i-h3-orangepi-pc.dtb"}
        file extlinux/extlinux.conf { image = "extlinux-a.conf" }
    }
    size = 16M
}

image boot-b.vfat {
    vfat {
        files = {"zImage", "sun8i-h3-orangepi-pc.dtb"}
        file extlinux/extlinux.conf { image = "extlinux-b.conf" }
    }
    size = 16M
}

image rootfs.ext4 {
    ext4 { use-mke2fs = true }
    size = 32M
}

image sdcard.img {
    hdimage {
        partition-table-type = "gpt"
        gpt-location = 1M
    }

    partition u-boot {
        in-partition-table = false
        image = "u-boot-sunxi-with-spl.bin"
        offset = 8K
    }

    partition boot-a {
        partition-type-uuid = L
        bootable = true
        image = "boot-a.vfat"
        offset = 4M
    }

    partition boot-b {
        partition-type-uuid = L
        image = "boot-b.vfat"
    }

    partition rootfs-a {
        partition-type-uuid = L
        partition-uuid = "a51a0000-0000-4000-8000-00000000000a"
        image = "rootfs.ext4"
    }

    partition rootfs-b {
        partition-type-uuid = L
        partition-uuid = "a51a0000-0000-4000-8000-00000000000b"
        image = "rootfs.ext4"
    }

    partition data {
        partition-type-uuid = L
        size = 8M
    }
}
```

앞의 세 블록은 파티션에 넣을 파일을 만들고 마지막 블록이 카드를 조립합니다. 결정이 필요한 곳은 네 군데입니다.

- **`in-partition-table = false`**: U-Boot를 8 KB에 쓰지만 GPT에는 적지 않습니다. 부트 ROM은 GPT를 읽지 않으므로 파티션일 필요가 없습니다.
- **`gpt-location = 1M`**: 항목 배열을 1 MB로 옮깁니다. 헤더는 LBA 1에 그대로 있습니다.
- **`bootable = true`**: GPT 항목에 부팅용 표시를 켭니다. 이 U-Boot는 표시가 있는 파티션에서만 부팅 파일을 찾고, 표시가 하나도 없으면 1번 파티션을 봅니다. 그래서 표시를 B로 옮긴 뒤 B가 실패해도 A로 저절로 돌아가지 않습니다.
- **`partition-uuid`**: rootfs 두 개의 PARTUUID를 고정합니다. 적지 않으면 값을 미리 알 수 없어 커널 명령줄에 넣지 못합니다. 이름이 비슷한 `partition-type-uuid`는 파티션마다 다른 번호가 아니라 파티션의 종류입니다. `L`은 Linux 파일 시스템이고, 뒤에 나오는 `sgdisk` 출력에서는 Code `8300`으로 보입니다.

boot 파티션마다 `extlinux/extlinux.conf`가 하나씩 들어갑니다. U-Boot는 이 파일을 읽고 어느 커널을 어떤 명령줄로 시작할지 정합니다. A 슬롯의 파일은 다음과 같고, B 슬롯은 PARTUUID의 끝 글자와 `slot=b`만 다릅니다.

```text
default mybsp
label mybsp
  kernel /zImage
  fdt /sun8i-h3-orangepi-pc.dtb
  append console=ttyS0,115200 root=PARTUUID=a51a0000-0000-4000-8000-00000000000a rootwait ro slot=a
```

rootfs는 BusyBox와 스크립트 하나로 만든 시험용입니다. 부팅하면 커널 명령줄의 `slot`과, 실제로 `/`에 붙은 파티션의 이름을 출력하고 다시 시작합니다. 둘이 어긋나는 실수를 뒤에서 잡기 위해서입니다.

이미지를 만들고 `sgdisk`로 배치를 확인합니다.

```text
$ ./parts.sh && ./build.sh
$ sgdisk -p out/sdcard.img
Disk out/sdcard.img: 221224 sectors, 108.0 MiB
...
Partition table holds up to 128 entries
Main partition table begins at sector 2048 and ends at sector 2079
First usable sector is 8192, last usable sector is 221190
...
Number  Start (sector)    End (sector)  Size       Code  Name
   1            8192           40959   16.0 MiB    8300  boot-a
   2           40960           73727   16.0 MiB    8300  boot-b
   3           73728          139263   32.0 MiB    8300  rootfs-a
   4          139264          204799   32.0 MiB    8300  rootfs-b
   5          204800          221183   8.0 MiB     8300  data
```

항목 배열이 섹터 2048(1 MB)에 있고 첫 파티션은 섹터 8192(4 MB)에서 시작합니다. 다만 `sgdisk`는 8 KB의 U-Boot를 보여 주지 않습니다. GPT에 없는 내용이므로 `sgdisk`는 알 수 없습니다.

이제 128 MB짜리 빈 카드 파일에 이미지를 쓰고 부팅합니다. `boot.sh`는 전체 로그를 `boot.log`에 남기고 단계를 알 수 있는 줄만 골라 보여 줍니다.

```text
$ ./card.sh card.img 128M out/sdcard.img
$ ./boot.sh card.img
U-Boot SPL 2025.01-3+deb13u1 (Jun 24 2026 - 09:07:15 +0000)
U-Boot 2025.01-3+deb13u1 (Jun 24 2026 - 09:07:15 +0000) Allwinner Technology
Retrieving file: /extlinux/extlinux.conf
Starting kernel ...
[    2.249759] mmcblk0: mmc0:e9f9 QEMU! 128 MiB
[    2.349871] GPT:Primary header thinks Alt. header is not at the end of the disk.
[    2.350799] GPT:221223 != 262143
[    2.351097] GPT:Alternate GPT header not at the end of the disk.
[    2.351561] GPT:221223 != 262143
[    2.353962] GPT: Use GNU Parted to correct GPT errors.
[    2.355307]  mmcblk0: p1 p2 p3 p4 p5
[    2.570217] EXT4-fs (mmcblk0p3): mounted filesystem ... ro with ordered data mode. Quota mode: disabled.
[    2.574928] VFS: Mounted root (ext4 filesystem) readonly on device 179:3.
mybsp 1.5.0: boot files from slot a, root filesystem from rootfs-a
```

그림의 네 단계가 차례로 나왔고 마지막 줄에서 두 슬롯이 일치합니다. 그런데 커널이 GPT를 두고 불평하며 GNU Parted로 고치라고 권합니다. 이미지는 108 MB인데 카드는 128 MB라서, 이미지 끝에 있던 백업 GPT가 카드의 끝이 아닌 중간에 놓였기 때문입니다. 부팅에는 문제가 없습니다. 하지만 이 권고를 그대로 따르면 다음 카드가 됩니다.

## 로그가 멈춘 곳으로 틀린 바이트 찾기

`bad.sh`는 정상 배치에서 한 군데씩 틀린 카드를 아홉 장 만듭니다. 번호는 만드는 순서이고, 여기서는 일찍 멈추는 카드부터 봅니다. 하나씩 부팅해서 마지막으로 나온 줄을 봅니다.

### 첫 줄도 나오지 않습니다

부트 ROM이 8 KB에서 실행할 코드를 찾지 못한 경우입니다. 카드 세 장이 여기서 멈췄습니다.

```text
$ ./boot.sh bad1.img
(no output)
```

**1번은 커널의 권고대로 GPT를 고친 카드입니다.** Parted 3.6에서 `Fix`를 고르면 백업 GPT만 카드 끝으로 옮기는 것이 아닙니다. 헤더를 새로 쓰면서 항목 배열의 위치를 항상 LBA 2로 적습니다. 1 MB로 옮겨 둔 배열이 1~17 KB로 돌아오고, 8 KB에 있던 SPL의 앞부분이 지워집니다. 조금 전까지 부팅하던 카드가 경고를 없애려다 침묵합니다.

백업 GPT만 옮기려면 `sfdisk`를 씁니다. 항목 배열은 1 MB에 그대로 남고 커널의 경고도 사라집니다.

```bash
sfdisk --relocate gpt-bak-std card.img
```

**2번은 다른 SoC의 위치에 쓴 카드입니다.** i.MX 8M Mini 문서에 있는 33 KB에 H3용 U-Boot를 쓰고 8 KB 자리는 비워 두었습니다. 파일은 온전하지만 H3는 그 자리를 보지 않습니다. **3번은 Android sparse 형식의 파일을 그대로 쓴 카드입니다.** 이 형식은 빈 곳을 줄여 적은 것이어서 앞부분부터 원래 이미지와 다릅니다. 풀어서 쓰는 방법은 [굽기](#카드에-굽고-다시-읽습니다)에서 다룹니다.

QEMU와 실제 H3는 여기서 조금 다릅니다. QEMU는 8 KB에서 32 KB를 읽어 확인 없이 실행합니다. 실제 H3의 부트 ROM은 SPL 앞머리의 표식(`eGON.BT0`)을 확인하고, 없으면 128 KB 위치도 봅니다. 부팅할 매체를 하나도 못 찾으면 USB로 명령을 기다리는 FEL 모드로 들어갑니다. 따라서 콘솔이 조용한 H3 보드를 PC에 USB로 연결했을 때 FEL 장치가 보인다면, 전원이나 콘솔보다 카드의 배치를 먼저 의심할 수 있습니다.

> **메모**: H3 이후의 SoC라면 U-Boot를 128 KB에 두어 기본 GPT와 겹치지 않게 할 수도 있습니다. U-Boot 문서도 이 위치가 더 안전하다고 설명합니다. QEMU는 128 KB를 읽지 않으므로 이 글에서는 배열을 옮겼습니다.

### `U-Boot SPL` 한 줄만 나옵니다

SPL은 살아 있는데 40 KB부터 이어지는 U-Boot 본체가 깨진 경우입니다.

```text
$ ./boot.sh bad4.img
U-Boot SPL 2025.01-3+deb13u1 (Jun 24 2026 - 09:07:15 +0000)
```

**4번은 U-Boot 환경 변수를 544 KB에 초기화한 카드입니다.** 544 KB는 2018년 1월에 나온 U-Boot가 Allwinner 보드에서 기본값으로 쓰던 환경 위치(`0x88000`)입니다. 이 글의 U-Boot는 554 KB(`0x8a980`)에서 끝나므로 뒤쪽 10 KB가 덮입니다. 예전에는 맞던 굽기 스크립트를 그대로 쓰는데 U-Boot가 그사이 커졌다면 이런 일이 생깁니다. SPL은 이 빌드에서 본체의 체크섬을 확인하지 않아 오류 메시지도 없습니다.

이렇게 GPT에 보이지 않는 영역은 U-Boot만이 아닙니다. 환경 변수를 카드의 고정 위치에 저장하는 보드라면 그 영역도 배치에 넣어 겹치지 않는지 봐야 합니다.

### U-Boot는 떴는데 커널을 못 찾습니다

U-Boot가 GPT를 받아들이지 않은 경우입니다. 5번과 6번이 같은 모습을 보였습니다. `boot.log`의 해당 부분입니다.

```text
switch to partitions #0, OK
mmc0 is current device
** Invalid partition 1 **
Couldn't find partition mmc 0:1
```

**5번은 순서를 거꾸로 한 카드입니다.** 기본 위치에 GPT를 만들고 나중에 U-Boot를 8 KB에 썼습니다. 이번에는 U-Boot가 항목 배열을 덮어 체크섬이 틀립니다. 1번과 같은 충돌인데 나중에 쓴 쪽이 바뀌어 멈추는 곳도 달라졌습니다. U-Boot는 이때 카드의 **마지막 섹터**에서 백업을 찾습니다. 이 카드의 백업은 108 MB 근처에 있어 찾지 못했습니다.

**6번은 이미지보다 작은 64 MB 카드입니다.** GPT는 온전하지만 파티션이 카드 밖까지 이어진다고 적혀 있어 U-Boot와 커널 모두 표 전체를 거절합니다. 같은 "8 GB" 카드도 제조사에 따라 실제 크기가 다를 수 있으므로, 카드에 꽉 차는 이미지는 만들지 않는 편이 안전합니다.

### 커널은 시작했는데 rootfs에서 멈춥니다

**9번은 5번과 같지만 백업 GPT를 미리 카드 끝으로 옮겨 둔 카드입니다.** U-Boot는 백업을 찾아 커널까지 시작하는데, 커널은 rootfs를 기다리며 멈춥니다.

```text
$ ./boot.sh bad9.img
...
Starting kernel ...
[    2.488343] mmcblk0: mmc0:7aca QEMU! 128 MiB
[    2.727908] Waiting for root device PARTUUID=a51a0000-0000-4000-8000-00000000000a...
```

Linux는 앞쪽 GPT가 깨지면 기본 설정에서 백업을 찾아보지 않습니다. 앞쪽 헤더가 멀쩡할 때만 그 헤더가 가리키는 백업을 읽고, 앞쪽이 깨졌을 때 디스크 끝을 찾아보는 것은 커널 명령줄에 `gpt`를 준 경우뿐입니다. `mmcblk0: p1 p2 ...` 줄이 없다는 것이 단서입니다. 파티션이 하나도 만들어지지 않았으니 `rootwait`는 끝없이 기다립니다.

**7번은 32 MB 파티션에 40 MB로 커진 파일 시스템을 쓴 카드입니다.** `dd`는 파티션의 경계를 모르므로 오류 없이 다음 파티션까지 씁니다.

```text
$ ./boot.sh bad7.img
...
[    2.397625] EXT4-fs (mmcblk0p3): bad geometry: block count 40960 exceeds size of device (32768 blocks)
[    2.408110] Kernel panic - not syncing: VFS: Unable to mount root fs on "PARTUUID=a51a0000-0000-4000-8000-00000000000a" or unknown-block(179,3)
```

A 슬롯만 망가진 것이 아닙니다. 넘친 8 MB가 `rootfs-b`의 앞부분을 덮었으므로 돌아갈 슬롯도 함께 잃었습니다.

### 부팅은 끝났는데 다른 슬롯입니다

**8번은 끝까지 부팅합니다.** B 슬롯으로 전환했는데, B의 `extlinux.conf`를 A에서 복사하고 PARTUUID를 바꾸지 않은 카드입니다.

```text
$ ./boot.sh bad8.img
...
mybsp 1.5.0: boot files from slot b, root filesystem from rootfs-a
```

커널은 B의 것이고 rootfs는 A의 것입니다. 두 슬롯의 내용이 같은 출하 직후에는 아무 증상이 없습니다. 첫 업데이트에서 B에 새 버전을 쓰면 새 커널이 옛 rootfs로 부팅하고, 마운트된 rootfs로 현재 슬롯을 판단하는 업데이트 프로그램은 B로 부팅했는데도 A라고 봅니다. 가장 늦게 발견되는 실수라서 로그가 아닌 파일을 보고 찾아야 합니다.

## genimage가 막는 실수와 막지 못하는 실수

앞의 실수 가운데 일부는 `genimage`가 이미지를 만들 때 거절합니다. 설정에서 `gpt-location`을 지우거나, `boot-a`를 512 KB에서 시작하거나, 32 MB로 정한 `rootfs-a`에 40 MB 파일을 넣으면 각각 다음 오류로 멈춥니다.

```text
ERROR: hdimage(sdcard.img): partition [GPT array] (offset 0x400, size 0x4000) overlaps previous partition u-boot (offset 0x2000, size 0x88980)
ERROR: hdimage(sdcard.img): partition boot-a (offset 0x80000, size 0x1000000) overlaps previous partition u-boot (offset 0x2000, size 0x88980)
ERROR: hdimage(sdcard.img): part rootfs-a size (33554432) too small for big.ext4 (41943040)
```

그러니 이미지는 여러 번의 `dd`가 아니라 이런 도구로 한 번에 만드는 편이 좋습니다. 하지만 `genimage`가 볼 수 있는 것은 설정 파일에 적은 내용뿐입니다. 8 KB가 이 SoC에 맞는지, 설정에 적지 않은 환경 영역이 있는지, 두 슬롯의 PARTUUID가 맞는지, 구울 카드가 충분히 큰지는 모릅니다. 만든 뒤에 다른 도구가 고친 것도 알 수 없습니다.

## 이미지 파일만 읽어 검사하기

그래서 "무엇이 어디에 있어야 하는가"를 따로 적어 두고, 완성된 이미지의 바이트와 비교합니다. 기대값은 `layout.toml`에 적습니다.

```toml title="layout.toml"
# What must be where on the card. imgcheck.py compares the bytes with these files.
active = "boot-a"               # the one partition that U-Boot should try first

[[raw]]                         # outside every partition, read by the H3 boot ROM
name = "u-boot"
offset = 0x2000
file = "in/u-boot-sunxi-with-spl.bin"

[[partition]]
name = "boot-a"
file = "out/boot-a.vfat"
root = "rootfs-a"               # the partition that root=PARTUUID= has to name

[[partition]]
name = "boot-b"
file = "out/boot-b.vfat"
root = "rootfs-b"

[[partition]]
name = "rootfs-a"
file = "out/rootfs.ext4"

[[partition]]
name = "rootfs-b"
file = "out/rootfs.ext4"

[[partition]]
name = "data"
```

`imgcheck.py`는 부팅 순서대로 확인합니다. 파이썬 표준 라이브러리만 쓰고 이미지는 읽기만 합니다.

1. 파일이 Android sparse 형식이 아닌지 보고, GPT 밖의 영역이 적힌 위치에 있는지 원본 파일과 비교합니다.
2. 보호용 MBR이 있는지 보고, GPT 헤더와 항목 배열의 체크섬을 다시 계산합니다. 파티션마다 카드 안에 들어가는지, 백업이 카드 끝에 있는지도 봅니다.
3. GPT와 U-Boot, 파티션을 시작 위치 순서로 늘어놓고 겹치는 곳을 찾습니다.
4. 원본 파일이 파티션보다 크지 않은지, 파일 시스템이 스스로 적어 둔 크기가 파티션을 넘지 않는지 보고, 내용도 원본 파일과 비교합니다.
5. boot 파티션 안에서 `root=PARTUUID=`를 찾아 같은 슬롯의 rootfs를 가리키는지, 부팅용 표시가 한 파티션에만 있는지 확인합니다.

정상 이미지는 모두 통과합니다.

```text
$ python3 imgcheck.py layout.toml out/sdcard.img; echo "exit $?"
ok    u-boot holds in/u-boot-sunxi-with-spl.bin
ok    primary GPT
ok    partitions fit the card
ok    partition names
ok    every PARTUUID is unique
ok    no overlap
ok    boot-a holds out/boot-a.vfat
ok    boot-a boots rootfs-a
ok    boot-b holds out/boot-b.vfat
ok    boot-b boots rootfs-b
ok    rootfs-a holds out/rootfs.ext4
ok    rootfs-b holds out/rootfs.ext4
ok    active slot is boot-a
exit 0
```

망가뜨린 카드 아홉 장은 모두 거절합니다. `FAIL` 줄만 모았습니다.

```text
$ for i in 1 2 3 4 5 6 7 8 9; do echo "bad$i"; python3 imgcheck.py layout.toml bad$i.img 2>&1 | grep FAIL; done
bad1
FAIL  u-boot holds in/u-boot-sunxi-with-spl.bin: first difference at byte 0x2000
FAIL  no overlap: GPT entries ends at 0x4400, u-boot starts at 0x2000
bad2
FAIL  u-boot holds in/u-boot-sunxi-with-spl.bin: first difference at byte 0x2000
bad3
FAIL  this is an Android sparse image, convert it with simg2img first
bad4
FAIL  u-boot holds in/u-boot-sunxi-with-spl.bin: first difference at byte 0x88000
bad5
FAIL  primary GPT: partition entries at sector 2 are damaged
bad6
FAIL  partitions fit the card: the table needs 113249792 bytes, the card has 67108864
FAIL  rootfs-a holds out/rootfs.ext4: the card ends at 0x4000000
FAIL  rootfs-b holds out/rootfs.ext4: the card ends at 0x4000000
bad7
FAIL  rootfs-a file system fits: it needs 41943040 bytes, the partition has 33554432
FAIL  rootfs-a holds out/rootfs.ext4: first difference at byte 0x2400000
FAIL  rootfs-b holds out/rootfs.ext4: first difference at byte 0x4400000
bad8
FAIL  boot-b holds out/boot-b.vfat: first difference at byte 0x140c000
FAIL  boot-b boots rootfs-b: it names rootfs-a
FAIL  active slot is boot-a: marked bootable: boot-b
bad9
FAIL  primary GPT: partition entries at sector 2 are damaged
```

부팅 로그와 비교하면 차이가 큽니다. 1, 2, 3번은 콘솔에서 똑같이 침묵했지만 여기서는 이유가 셋 다 다릅니다. 끝까지 부팅했던 8번도 걸립니다. 8번에서 원본과 비교한 줄이 함께 실패한 것은 카드를 만든 뒤에 파일을 바꿨기 때문입니다. `active slot` 줄은 `layout.toml`에 첫 부팅 슬롯을 `boot-a`로 적어 두었는데 부팅용 표시가 `boot-b`에 있어서 실패했습니다. 일부러 B로 바꾼 카드라면 `active`도 함께 바꿉니다. 잘못 복사한 `extlinux.conf`로 처음부터 이미지를 만들었다면 비교는 통과하고 `boots rootfs-b` 줄만 실패합니다.

6번 같은 실수는 카드가 없어도 찾을 수 있습니다. 구울 카드의 크기를 바이트로 덧붙이면 됩니다.

```text
$ python3 imgcheck.py layout.toml out/sdcard.img 67108864 | grep FAIL
FAIL  partitions fit the card: the table needs 113249792 bytes, the card has 67108864
```

이 도구가 보지 못하는 것도 분명합니다. `layout.toml`에 적은 `0x2000`이 이 SoC에 맞는지는 문서를 보고 확인해야 합니다. U-Boot가 이 보드용으로 빌드됐는지, 커널에 필요한 드라이버가 있는지도 부팅해 봐야 압니다.

도구를 단순하게 만들면서 생긴 한계도 있습니다. 512바이트 섹터만 다룹니다. boot 파티션은 `extlinux.conf`를 해석하지 않고 `root=PARTUUID=` 문자열만 찾으므로, 지워진 파일이나 주석에 남은 값도 셉니다.

### 다른 SoC는 다른 자리를 읽습니다

아래는 U-Boot 문서의 SD 카드 기록 방법에서 읽은 위치입니다. AM335x만 [Buildroot Ch 10](/blog/embedded/buildroot/chapter10-real-board)의 BeagleBone 이미지에서 가져왔습니다. 셋째 열은 기본 위치의 128항목 GPT(17 KB까지)와 겹치는지 보여 줍니다.

| SoC | 처음 읽는 것 | 기본 GPT와 |
|-----|----------|------|
| i.MX 6UL, 6ULL | 6UL은 `SPL`, 6ULL은 `u-boot-dtb.imx`, 1 KB | **겹침** |
| Allwinner H3 | `u-boot-sunxi-with-spl.bin`, 8 KB(다음은 128 KB) | **8 KB는 겹침** |
| i.MX 8M Plus | `flash.bin`, 32 KB | 겹치지 않음 |
| i.MX 8M Mini | `flash.bin`, 33 KB | 겹치지 않음 |
| Rockchip | `u-boot-rockchip.bin`, 섹터 64(32 KB) | 겹치지 않음 |
| STM32MP1 | GPT 파티션 `fsbl1`, `fsbl2` | GPT가 꼭 있어야 함 |
| TI AM335x | FAT 파티션 안의 `MLO` 파일 | 파티션으로 찾음 |

같은 i.MX 8M 이름을 쓰는 두 SoC도 1 KB가 다릅니다. 비슷한 보드의 명령을 복사하지 말고 자기 SoC의 문서를 봐야 합니다. 표는 SD 카드 기준이고, eMMC의 boot 파티션에서 부팅하면 위치가 또 달라질 수 있습니다.

검사 방법은 어느 SoC든 같습니다. 예를 들어 i.MX 8M Plus EVK는 32 KB의 `flash.bin`과 별도로 4 MB(`0x400000`)에 4 KB짜리 U-Boot 환경을 둡니다. 이 글의 카드처럼 `boot-a`를 4 MB에서 시작하면 겹칩니다. `genimage`는 환경 영역을 모르므로 그대로 만들지만, `layout.toml`에 크기만 적어 두면 검사에서 걸립니다.

```toml
[[raw]]
name = "flash.bin"
offset = 0x8000
file = "in/flash.bin"

[[raw]]
name = "U-Boot environment"
offset = 0x400000
size = 0x1000
```

```text
FAIL  no overlap: U-Boot environment ends at 0x401000, boot-a starts at 0x400000
```

`flash.bin` 자리에 [Ch 6](/blog/embedded/bsp/chapter06-u-boot-porting)의 파일과 크기가 같은 임의 데이터를 넣어 배치만 확인한 결과입니다. `boot-a`를 8 MB로 옮기면 통과합니다. 이 보드에서는 기본 GPT가 겹치지 않으므로 `gpt-location`도 필요 없습니다.

## 카드에 굽고 다시 읽습니다

이미지가 통과했으면 카드에 굽습니다. `/dev/sdX`는 카드 리더의 장치 이름으로 바꿉니다.

> ⚠️ 장치 이름을 틀리면 PC의 디스크를 덮어쓰고 되돌릴 수 없습니다. 카드를 꽂기 전과 후에 `lsblk`를 실행해 새로 나타난 장치인지, 크기가 카드와 맞는지 확인합니다. `/dev/sdX1` 같은 파티션이 아니라 장치 전체를 지정하고, 자동으로 마운트된 파티션은 먼저 해제합니다.

`bmaptool`은 이미지 파일에 실제로 기록된 블록만 골라 쓰고, 쓰면서 이미지의 체크섬도 확인합니다.

```bash
bmaptool create -o out/sdcard.img.bmap out/sdcard.img
sudo bmaptool copy out/sdcard.img /dev/sdX
sudo sfdisk --relocate gpt-bak-std /dev/sdX
```

이 이미지는 108 MB 가운데 23 MB(21.3%)만 씁니다. `bmaptool`이 없으면 전체를 쓰는 `dd`로도 됩니다.

```bash
sudo dd if=out/sdcard.img of=/dev/sdX bs=4M conv=fsync status=progress
```

마지막 `sfdisk`가 백업 GPT를 카드 끝으로 옮깁니다. 카드를 뺐다가 다시 꽂은 뒤 장치를 직접 검사합니다. 장치가 마운트되어 있거나 다른 프로그램이 열고 있으면, 카드가 아니라 PC 메모리에 남은 내용을 읽을 수 있기 때문입니다. 처음 부팅하면 파일 시스템이 바뀔 수 있으므로 부팅하기 전에 검사합니다.

```bash
sudo python3 imgcheck.py layout.toml /dev/sdX
```

### 쓰던 카드에서는 옛 데이터가 남습니다

`bmaptool`이 건너뛴 자리에는 카드의 옛 데이터가 그대로 있습니다. 어떤 영향이 있는지 보려고 글자 `y`로 가득 채운 128 MB 파일을 loop 장치로 연결해 카드처럼 구웠습니다.

```text
$ python3 imgcheck.py layout.toml used.img | grep warn
warn  no backup GPT in the last sector: run sfdisk --relocate gpt-bak-std on the card
warn  boot-a: 2676 blocks that are zero in the file hold old data
warn  boot-b: 2676 blocks that are zero in the file hold old data
warn  rootfs-a: 6743 blocks that are zero in the file hold old data
warn  rootfs-b: 6743 blocks that are zero in the file hold old data
```

이 카드는 정상으로 부팅했고 `rootfs-a`를 꺼내 `e2fsck -fn`으로 검사해도 깨끗했습니다. 옛 데이터가 남은 곳은 원본 파일에서 한 번도 쓰지 않은 구멍(hole)이기 때문입니다. 그래서 `imgcheck.py`는 구멍의 차이만 경고로 다룹니다. 0이라고 기록된 블록은 0이어야 하므로 다르면 실패입니다. 원본 파일을 `cp --sparse=never`처럼 구멍 없이 복사하면 이 구별이 사라지므로 `build.sh`가 만든 파일과 비교합니다.

`dd`로 전체를 썼거나 0으로 지운 카드에서는 이 경고가 나올 이유가 없습니다. 그때 나오면 쓰기가 잘못된 것으로 보고 다시 굽습니다.

조심할 곳은 `data`입니다. 설정에 넣을 파일을 적지 않았으므로 `bmaptool`은 이 파티션에 아무것도 쓰지 않습니다. 카드에 옛 이미지의 `data`가 같은 자리에 있었다면 새 제품이 그 내용을 그대로 읽습니다. `imgcheck.py`도 비교할 원본 파일이 없는 `data`의 내용은 검사하지 않습니다. 다시 쓰는 카드라면 `data`를 새로 포맷하거나 굽기 전에 카드를 지웁니다.

### Android sparse 이미지로 받았다면

Android의 `fastboot`는 큰 이미지를 보낼 때 빈 블록을 줄여 적는 sparse 형식을 씁니다. 파일의 첫 4바이트가 `3a ff 26 ed`(리틀 엔디언으로 `0xED26FF3A`)이면 이 형식이고, `file` 명령으로도 알 수 있습니다. `dd`로 쓰거나 직접 마운트할 수는 없으므로 먼저 풉니다.

```bash
img2simg out/sdcard.img sdcard.simg
simg2img sdcard.simg back.img
cmp out/sdcard.img back.img && echo identical
```

이 이미지는 108 MB에서 15 MB로 줄었고, 되돌린 파일은 원본과 같았습니다. 줄어드는 비율은 이미지에 빈 곳이 얼마나 많은지에 달렸습니다. `fastboot`로 전송하고 쓰는 과정은 [Bootloader Ch 12](/blog/embedded/bootloader/chapter12-usb-boot)에서 다룹니다.

## 양산 라인의 flashing 도구

카드를 빼서 PC에 꽂을 수 없는 보드라면 USB로 굽습니다. 부트 ROM의 다운로드 모드가 직접 명령을 받는 SoC에서는 저장 장치가 비어 있거나 배치가 틀려도 시작할 수 있습니다. 표의 `fastboot`는 다릅니다. U-Boot가 이미 떠 있어야 합니다. `sunxi-fel`은 SPI 플래시에 직접 쓰거나 U-Boot를 RAM에 올리는 데 씁니다.

| 도구 | 대상 | 참고할 문서 |
|------|-----|-------------|
| `uuu` | NXP i.MX | [NXP mfgtools](https://github.com/nxp-imx/mfgtools) |
| `sunxi-fel` | Allwinner | [U-Boot의 FEL 설명](https://docs.u-boot.org/en/v2025.01/board/allwinner/sunxi.html) |
| STM32CubeProgrammer | STM32MP1 | [U-Boot의 STM32MP1 설명](https://docs.u-boot.org/en/v2024.04/board/st/stm32mp1.html) |
| `rkdeveloptool` | Rockchip | [U-Boot의 rockusb 설명](https://github.com/u-boot/u-boot/blob/v2024.04/doc/README.rockusb) |
| `fastboot` | U-Boot의 fastboot 기능을 켠 보드 | [Bootloader Ch 12](/blog/embedded/bootloader/chapter12-usb-boot) |

도구가 달라도 쓰는 것은 같은 이미지이므로 굽기 전 검사는 그대로 적용됩니다. 여러 대에 굽고 다시 읽어 기록하는 공장 절차는 [Ch 20](/blog/embedded/bsp/chapter20-production)에서 만듭니다.

## raw NAND와 NOR에는 읽을 표가 없습니다

SD 카드와 eMMC는 컨트롤러가 불량 블록을 감춰 줍니다. raw NAND와 NOR는 칩이 그대로 드러나므로 Linux에서 MTD(Memory Technology Device)라는 다른 계층으로 다루고 GPT도 쓰지 않습니다. 파티션 배치는 플래시가 아니라 커널 명령줄이나 디바이스 트리에 있습니다.

```text
mtdparts=spi-nor:512K(u-boot),128K(env),4M(kernel),-(rootfs)
```

앞의 `spi-nor`는 예시이고, 실제로는 커널이 붙인 MTD 장치 이름과 같아야 합니다. 크기만 적으면 앞 파티션 바로 뒤에 이어지고, `-`는 남은 공간 전부입니다. 같은 내용을 디바이스 트리의 `fixed-partitions`로 적는 방법은 [Ch 12](/blog/embedded/bsp/chapter12-driver-add)에 있습니다.

이 글의 질문으로 돌아오면 raw 플래시가 더 까다롭습니다. **이미지 파일만 봐서는 파티션 경계를 알 수 없습니다.** U-Boot와 커널이 서로 다른 `mtdparts`를 갖고 있어도 플래시에는 흔적이 없습니다. 배치를 한 파일에 적고 양쪽 설정을 거기서 만들어야 합니다.

NAND의 rootfs는 불량 블록과 마모를 관리하는 UBI(Unsorted Block Images) 위에 UBIFS(UBI File System)로 올립니다. 이미지를 만들 때 넣는 값 가운데 페이지와 물리 블록 크기는 칩의 데이터시트에서 가져오고, 나머지는 거기서 계산합니다.

| 값 | 옵션 |
|------|------|
| 최소 입출력 단위(NAND 페이지) | `mkfs.ubifs -m`, `ubinize -m` |
| 물리 블록 크기 | `ubinize -p` |
| 서브페이지 크기(칩이 지원할 때) | `ubinize -s` |
| 논리 블록 크기. 물리 블록에서 UBI 헤더가 차지하는 페이지를 뺀 값 | `mkfs.ubifs -e` |
| 파일 시스템이 커질 수 있는 최대 크기(논리 블록 수). UBI 볼륨 크기에 맞춤 | `mkfs.ubifs -c` |

> ⚠️ UBI 이미지는 `ubiformat /dev/mtdN -f rootfs.ubi`로 씁니다. 이 명령은 그 MTD 파티션을 지우므로 `/proc/mtd`에서 번호와 이름을 먼저 확인합니다. `dd`는 NAND의 불량 블록을 처리하지 못하고, `flash_erase`와 `nandwrite`로 UBIFS가 든 이미지를 쓰는 방법은 MTD 프로젝트가 쓰지 말라고 안내합니다. `flash_erase`는 블록별로 지운 횟수 기록까지 지우지만 `ubiformat`은 그 기록을 보존합니다.

UBI가 가져가는 공간과 NAND의 블록 계산은 [Bootloader Ch 28](/blog/embedded/bootloader/chapter28-flash-layout)에 있습니다. 이 절의 명령은 raw 플래시가 없어 실행하지 않았습니다.

## A/B 전환에서 배치가 책임지는 것

이 글은 `bootable` 표시로 슬롯을 골랐습니다. 제품에서는 새 슬롯이 몇 번 실패하면 옛 슬롯으로 돌아가는 기능이 필요하고, 보통 U-Boot 환경 변수에 슬롯 이름과 시도 횟수를 적습니다. 부트로더가 횟수를 세어 슬롯을 바꾸는 과정은 [Bootloader Ch 17](/blog/embedded/bootloader/chapter17-ab-update)에, 새 버전을 다른 슬롯에 설치하는 과정은 [Buildroot Ch 16](/blog/embedded/buildroot/chapter16-ota)에 있습니다. 배치를 정하는 지금 결정할 것이 세 가지 있습니다.

- **환경 변수는 슬롯 밖에 둡니다.** U-Boot는 rootfs를 고르기 **전에** 슬롯 이름을 읽어야 합니다. 슬롯 안에 두면 어느 쪽을 읽을지부터 알 수 없고, 업데이트할 때 함께 지워집니다. 두 슬롯에 따로 두면 서로 다른 기록이 남아 어느 쪽으로 부팅할지도 어긋납니다.
- **환경의 위치도 `layout.toml`에 적습니다.** 4번 카드처럼 GPT에 보이지 않는 영역이 겹치는 일을 막습니다.
- **rootfs는 파티션 번호가 아니라 PARTUUID로 잇습니다.** 파티션을 하나 더 넣으면 번호가 밀립니다. U-Boot 스크립트가 boot 파티션을 `mmc 0:2`처럼 번호로 읽는다면 배치를 바꿀 때 함께 고칩니다. 이 글의 배치에서는 `boot-a`가 1번, `boot-b`가 2번입니다.

시도 횟수를 세고, 부팅에 성공한 뒤 0으로 돌리는 일은 배치가 아니라 U-Boot와 Linux가 맡습니다. U-Boot의 `bootcount`를 QEMU로 확인한 과정은 [Bootloader Ch 17](/blog/embedded/bootloader/chapter17-ab-update)에 있습니다.

## 굽기 전과 구운 뒤에 확인하는 순서

자기 보드의 이미지에 적용할 때는 이 순서로 확인합니다.

**굽기 전**

1. SoC 문서에서 부트 ROM이 읽는 위치를 찾습니다. SD 카드와 eMMC의 값이 다른지도 봅니다.
2. U-Boot 설정에서 `CONFIG_ENV_OFFSET`과 `CONFIG_ENV_SIZE`를 찾아, 환경을 카드의 고정 위치에 저장하는 보드라면 `layout.toml`에 적습니다.
3. U-Boot의 끝, GPT 항목 배열, 첫 파티션 사이에 여유를 둡니다. U-Boot는 버전을 올리면 커집니다.
4. 구울 장치 가운데 가장 작은 것의 크기를 `sudo blockdev --getsize64 /dev/sdX`로 재고, 그 값을 넣어 `imgcheck.py`를 실행합니다.

**구운 뒤**

5. `sfdisk --relocate gpt-bak-std`로 백업 GPT를 옮깁니다.
6. 카드를 다시 꽂고 장치를 대상으로 `imgcheck.py`를 실행합니다.
7. 부팅해서 로그를 보고, `/proc/cmdline`의 슬롯과 `findmnt /`가 보여 주는 파티션이 같은 쪽인지 확인합니다. B 슬롯으로도 한 번 부팅합니다. 이 글의 카드라면 `sudo sgdisk -A 1:clear:2 -A 2:set:2 /dev/sdX`로 부팅용 표시를 `boot-b`로 옮깁니다. 이 상태로 `imgcheck.py`를 실행하려면 `layout.toml`의 `active`도 `boot-b`로 바꿉니다.

**그래도 멈추면**

| 마지막으로 나온 것 | 먼저 볼 바이트 |
|------|------|
| 아무것도 없음 | 부트 ROM이 읽는 위치. GPT 도구가 덮지 않았는지, sparse 파일이 아닌지 |
| `U-Boot SPL` | U-Boot 본체. 환경 영역이나 첫 파티션과 겹치지 않는지 |
| `U-Boot`, `Invalid partition` | GPT 헤더와 항목 배열, 카드 크기 |
| `Waiting for root device` | 바로 위에 `mmcblk0: p1 p2 ...`가 있는지. 없으면 GPT, 있으면 PARTUUID |
| `Unable to mount root fs` | rootfs의 크기와 내용 |
| 로그인까지 정상 | 커널과 rootfs의 슬롯이 같은지 |

## 자주 하는 실수

**파티션 도구를 U-Boot보다 나중에 실행합니다.** 1번 카드에서 본 것처럼 GPT를 새로 쓰는 도구는 옮겨 둔 항목 배열을 기본 위치로 되돌릴 수 있습니다. 파티션을 고쳤다면 `imgcheck.py`를 다시 실행합니다.

**`root=/dev/mmcblk0p3`처럼 장치 이름을 적습니다.** SD와 eMMC가 함께 있는 보드에서는 번호가 바뀔 수 있으므로 PARTUUID를 씁니다.

**콘솔이 조용하면 U-Boot부터 다시 빌드합니다.** 파일이 멀쩡해도 자리가 틀리면 결과는 같습니다. 빌드하기 전에 카드의 바이트를 파일과 비교합니다.

## 전체 코드로 재현하기

Debian 13(arm64)의 QEMU 10.0과 genimage 18에서 실행했습니다. macOS라면 Linux 가상 머신을 먼저 만듭니다. 아래 파일을 빈 폴더에 저장하고 차례로 실행합니다. 커널을 내려받아 빌드하므로 디스크를 6 GB쯤 비워 둡니다. 일반 사용자의 `PATH`에는 `sgdisk`와 `sfdisk`가 있는 `/usr/sbin`이 없을 수 있어 먼저 더합니다.

```bash
export PATH=$PATH:/usr/sbin
chmod +x *.sh
./setup.sh
./parts.sh && ./build.sh
./card.sh card.img 128M out/sdcard.img && ./boot.sh card.img
./bad.sh
```

부팅에 실패하는 카드는 `boot.sh`가 40초 뒤에 멈춥니다. 카드 크기를 64 MB나 128 MB로 정한 것은 QEMU가 2의 거듭제곱 크기의 SD 카드만 받기 때문입니다. 쓰던 카드 실험은 다음과 같습니다.

```bash
yes | head -c 128M > used.img
loop=$(sudo losetup -f --show used.img)
bmaptool create -o out/sdcard.img.bmap out/sdcard.img
sudo bmaptool copy out/sdcard.img "$loop"
sudo losetup -d "$loop"
```

U-Boot는 Debian이 배포하는 Orange Pi PC Plus용을 씁니다. Orange Pi PC와 같은 H3 보드이고 QEMU에서 그대로 부팅합니다.

<details>
<summary>준비, 조립, 부팅, 고장 카드, 검사 도구 전문</summary>

```bash title="setup.sh"
#!/bin/bash
# usage: setup.sh    install the tools, fetch U-Boot and BusyBox, build the kernel
set -euo pipefail
sudo dpkg --add-architecture armhf
sudo apt-get update
sudo apt-get install -y android-sdk-libsparse-utils bc bison bmap-tools curl dosfstools \
    e2fsprogs fdisk flex gcc gcc-arm-linux-gnueabihf gdisk genimage libc6-dev libssl-dev \
    make mtools parted python3 qemu-system-arm u-boot-tools xz-utils

# unpack the 32-bit Arm packages here instead of installing them
apt-get download u-boot-sunxi:armhf busybox-static:armhf
for deb in *_armhf.deb; do dpkg-deb -x "$deb" debs; done

[ -f linux-6.18.66.tar.xz ] || curl -fLO https://cdn.kernel.org/pub/linux/kernel/v6.x/linux-6.18.66.tar.xz
tar xf linux-6.18.66.tar.xz
export ARCH=arm CROSS_COMPILE=arm-linux-gnueabihf-
make -C linux-6.18.66 sunxi_defconfig
make -C linux-6.18.66 -j"$(nproc)" zImage allwinner/sun8i-h3-orangepi-pc.dtb
```

```bash title="parts.sh"
#!/bin/bash
# usage: parts.sh    collect what the earlier builds produced into in/
set -euo pipefail
K=linux-6.18.66/arch/arm/boot
A=a51a0000-0000-4000-8000-00000000000a B=a51a0000-0000-4000-8000-00000000000b
rm -rf in root; mkdir -p in root/{bin,dev,etc,proc,sys}
cp debs/usr/lib/u-boot/orangepi_pc_plus/u-boot-sunxi-with-spl.bin in/
cp $K/zImage $K/dts/allwinner/sun8i-h3-orangepi-pc.dtb in/

# one boot configuration per slot; only the slot letter and the PARTUUID differ
for s in a b; do
    [ $s = a ] && id=$A || id=$B
    cat > in/extlinux-$s.conf <<EOF
default mybsp
label mybsp
  kernel /zImage
  fdt /sun8i-h3-orangepi-pc.dtb
  append console=ttyS0,115200 root=PARTUUID=$id rootwait ro slot=$s
EOF
done

# a root filesystem that only says where it came from
cp debs/usr/bin/busybox root/bin/
for c in sh cat mount sed reboot; do ln -s busybox root/bin/$c; done
echo 1.5.0 > root/etc/version
cat > root/init <<'EOF'
#!/bin/sh
mount -t proc proc /proc; mount -t sysfs sysfs /sys
dev=$(sed -n 's|^[0-9]* [0-9]* \([0-9:]*\) / / .*|\1|p' /proc/self/mountinfo)
part=$(sed -n 's/^PARTNAME=//p' /sys/dev/block/$dev/uevent)
echo "mybsp $(cat /etc/version): boot files from slot $slot, root filesystem from $part"
reboot -f
EOF
chmod +x root/init; mkdir -p root/sbin; ln -s ../init root/sbin/init
```

```bash title="build.sh"
#!/bin/bash
# usage: build.sh [CONFIG]    make out/sdcard.img from in/ and root/
export PATH=$PATH:/usr/sbin
rm -rf out tmp; mkdir -p out
genimage --config "${1:-sdcard.cfg}" --inputpath in --outputpath out --rootpath root --tmppath tmp \
    > build.log 2>&1 || { grep ERROR build.log; exit 1; }
```

```bash title="card.sh"
#!/bin/bash
# usage: card.sh CARD SIZE [IMAGE]    a new card of SIZE with IMAGE written to its start
rm -f "$1"; truncate -s "$2" "$1"
[ -z "$3" ] || dd if="$3" of="$1" bs=1M conv=notrunc status=none
```

```bash title="boot.sh"
#!/bin/bash
# usage: boot.sh CARD    boot a card file on the QEMU Orange Pi PC; full log in boot.log
timeout 40 qemu-system-arm -M orangepi-pc -nic none -display none -monitor none -serial stdio \
    -no-reboot -drive if=sd,format=raw,file="$1" < /dev/null 2> qemu.log | tr -d '\r' > boot.log
[ -s boot.log ] || { echo "(no output)"; exit; }
grep -aE '^U-Boot|GPT|^\*\* |^Retrieving.*conf|Starting kernel|mmcblk0: |EXT4-fs|VFS|Waiting for root|panic -|^mybsp' boot.log
```

```bash title="bad.sh"
#!/bin/bash
# usage: bad.sh    nine cards that each break the layout in one place
export PATH=$PATH:/usr/sbin
good=out/sdcard.img boot=in/u-boot-sunxi-with-spl.bin
put() { dd if="$1" of="$2" bs=1K seek="$3" conv=notrunc status=none; }

# 1: follow the kernel's advice and let parted repair the GPT
./card.sh bad1.img 128M $good
echo Fix | parted ---pretend-input-tty bad1.img print > parted.log 2>&1

# 2: write the boot loader where an i.MX 8M Mini would look for it
./card.sh bad2.img 128M $good
dd if=/dev/zero of=bad2.img bs=1K seek=8 count=1000 conv=notrunc status=none
put $boot bad2.img 33

# 3: write an Android sparse image as if it were a raw one
img2simg $good sdcard.simg
./card.sh bad3.img 128M sdcard.simg

# 4: an old script initializes the U-Boot environment at 544 KB
echo bootdelay=2 | mkenvimage -s 0x20000 -o env.bin -
./card.sh bad4.img 128M $good
put env.bin bad4.img 544

# 5: partition the card the default way, then add the boot loader
sed '/gpt-location/d; /partition u-boot/,/}/d' sdcard.cfg > std.cfg
rm -rf std tmp; mkdir std
genimage --config std.cfg --inputpath in --outputpath std --rootpath root --tmppath tmp > std.log 2>&1
./card.sh bad5.img 128M std/sdcard.img
put $boot bad5.img 8

# 6: a card that is smaller than the image
./card.sh bad6.img 64M
dd if=$good of=bad6.img bs=1M count=64 conv=notrunc status=none

# 7: replace rootfs-a by a file system that has grown to 40 MB
rm -f big.ext4; mke2fs -q -t ext4 -d root big.ext4 40M
./card.sh bad7.img 128M $good
put big.ext4 bad7.img 36864

# 8: switch to slot B, whose boot configuration was copied from slot A
sed 's/slot=a/slot=b/' in/extlinux-a.conf > copy.conf
./card.sh bad8.img 128M $good
mcopy -o -i bad8.img@@20M copy.conf ::extlinux/extlinux.conf
sgdisk -A 1:clear:2 -A 2:set:2 bad8.img > sgdisk.log 2>&1

# 9: like 5, but the backup GPT was moved to the end of the card in between
./card.sh bad9.img 128M std/sdcard.img
sfdisk --relocate gpt-bak-std bad9.img > sfdisk.log 2>&1
put $boot bad9.img 8
```

```python title="imgcheck.py"
#!/usr/bin/env python3
"""usage: imgcheck.py LAYOUT IMAGE [CARD-BYTES]

Read a disk image, or a card after writing, and compare it with LAYOUT.
CARD-BYTES asks whether the image will still work on a card of that size."""
import os, re, struct, sys, tomllib, uuid, zlib

SECTOR, BLOCK, MB = 512, 4096, 1 << 20
ESP = uuid.UUID("c12a7328-f81f-11d2-ba4b-00a0c93ec93b").bytes_le     # EFI system partition
SPARSE = b"\x3a\xff\x26\xed"
failed = False

def report(good, text, why=""):
    global failed
    failed |= not good
    print(f"{'ok  ' if good else 'FAIL'}  {text}{'' if good or not why else ': ' + why}")

def warn(text):
    print(f"warn  {text}")

def at(offset, size):
    disk.seek(offset)
    return disk.read(size)

def read_gpt(lba):
    """Return (header, entry array) if both checksums hold, else say what is wrong."""
    h = at(lba * SECTOR, SECTOR)
    if h[:8] != b"EFI PART":
        return None, "no GPT header"
    size, crc = struct.unpack_from("<II", h, 12)
    if not 92 <= size <= SECTOR or zlib.crc32(h[:16] + bytes(4) + h[20:size]) != crc:
        return None, "header checksum is wrong"
    names = "my alternate first last guid entries count entry_size crc"
    g = dict(zip(names.split(), struct.unpack_from("<QQQQ16sQIII", h, 24)))
    if g["my"] != lba or g["entry_size"] != 128 or g["count"] > 1024:
        return None, "header fields make no sense"
    table = at(g["entries"] * SECTOR, g["count"] * 128)
    if zlib.crc32(table) != g["crc"]:
        return None, f"partition entries at sector {g['entries']} are damaged"
    return g, table

def protective_mbr():
    """U-Boot and Linux look at the GPT only if sector 0 says that there is one."""
    s = at(0, SECTOR)
    return s[510:] == b"\x55\xaa" and any(s[i + 4] == 0xEE and s[i + 8:i + 12] == b"\1\0\0\0"
                                         for i in range(446, 510, 16))

def fs_size(offset):
    """Size that an ext4 or FAT file system believes it has, or None."""
    sb = at(offset + 1024, 1024)
    if sb[56:58] == b"\x53\xef":
        return struct.unpack_from("<I", sb, 4)[0] << (10 + struct.unpack_from("<I", sb, 24)[0])
    bs = at(offset, SECTOR)
    if bs[510:] == b"\x55\xaa" and bs[54:57] == b"FAT" or bs[82:85] == b"FAT":
        sectors = struct.unpack_from("<H", bs, 19)[0] or struct.unpack_from("<I", bs, 32)[0]
        return sectors * struct.unpack_from("<H", bs, 11)[0]

def hole(f, pos):
    """True if nothing was ever written to this block of a sparse file."""
    try:
        return os.lseek(f.fileno(), pos, os.SEEK_DATA) >= pos + BLOCK
    except OSError:
        return True         # no data between pos and the end of the file

def compare(name, path, offset, room):
    """The file must be at offset. Only its holes may differ: bmaptool does not write them."""
    stale = pos = 0
    size = os.path.getsize(path)
    if not 0 < size <= room:
        return report(False, f"{name} holds {path}", f"the file has {size} bytes, there is room for {room}")
    with open(path, "rb", buffering=0) as f:
        if f.read(4) == SPARSE:
            return report(False, f"{name} holds {path}", "the file is an Android sparse image")
        f.seek(0)
        while want := f.read(BLOCK):
            got = at(offset + pos, len(want))
            if len(got) < len(want):
                return report(False, f"{name} holds {path}", f"the card ends at {end:#x}")
            if got != want:
                if any(want) or not hole(f, pos):
                    return report(False, f"{name} holds {path}", f"first difference at byte {offset + pos:#x}")
                stale += 1
            pos += len(want)
            f.seek(pos)
    report(True, f"{name} holds {path}")
    if stale:
        warn(f"{name}: {stale} blocks that are zero in the file hold old data")

layout = tomllib.load(open(sys.argv[1], "rb"))
for table, known in ((layout, "active raw partition"), *((r, "name offset size file") for r in layout.get("raw", [])),
                     *((p, "name file root") for p in layout["partition"])):
    if unknown := set(table) - set(known.split()):
        sys.exit(f"FAIL  {sys.argv[1]}: unknown key {', '.join(sorted(unknown))}")
disk = open(sys.argv[2], "rb")
end = disk.seek(0, os.SEEK_END)
card = int(sys.argv[3]) if len(sys.argv) > 3 else end

if at(0, 4) == SPARSE:
    sys.exit("FAIL  this is an Android sparse image, convert it with simg2img first")

# 1. raw areas first: they matter before anybody reads the partition table
used = [("GPT header", 0, 2 * SECTOR)]
for r in layout.get("raw", []):
    size = r["size"] if "size" in r else os.path.getsize(r["file"])
    used.append((r["name"], r["offset"], r["offset"] + size))
    if "file" in r:
        compare(r["name"], r["file"], r["offset"], size)

# 2. the partition table, and what it claims
gpt, table = read_gpt(1)
if gpt and not protective_mbr():
    gpt, table = None, "sector 0 has no protective MBR"
report(gpt is not None, "primary GPT", table)
parts, bootable, found, ids, outside = {}, [], [], [], []
if gpt:
    used.append(("GPT entries", gpt["entries"] * SECTOR, gpt["entries"] * SECTOR + len(table)))
    for i in range(0, len(table), 128):
        kind, guid, first, last, flags = struct.unpack_from("<16s16sQQQ", table, i)
        if not any(kind):       # an unused entry, whatever else it says
            continue
        name = table[i + 56:i + 128].decode("utf-16-le").split("\0")[0]
        parts[name] = (str(uuid.UUID(bytes_le=guid)), first * SECTOR, (last + 1) * SECTOR)
        used.append((name, *parts[name][1:]))
        found.append(name)
        ids.append(guid)
        if not gpt["first"] <= first <= last <= gpt["last"]:
            outside.append(name)
        if flags & 4 or kind == ESP:    # U-Boot scans both
            bootable.append(name)
        if first * SECTOR % MB:
            warn(f"{name} does not start on a 1 MB boundary")
    need = (gpt["last"] + 1) * SECTOR
    report(need <= min(card, end), "partitions fit the card",
           f"the table needs {need} bytes, the {'card' if need > card else 'image'} has {card if need > card else end}")
    if outside:
        report(False, "partitions are inside the usable area", ", ".join(outside))
    backup, _ = read_gpt(card // SECTOR - 1)
    if backup:
        used.append(("backup GPT", backup["entries"] * SECTOR, card))
    else:
        warn("no backup GPT in the last sector: run sfdisk --relocate gpt-bak-std on the card")
    names = [p["name"] for p in layout["partition"]]
    report(found == names, "partition names", f"found {', '.join(found)}")
    report(len(ids) == len(set(ids)), "every PARTUUID is unique")

# 3. nobody shares a byte
used.sort(key=lambda u: u[1])
clash = [f"{a[0]} ends at {a[2]:#x}, {b[0]} starts at {b[1]:#x}"
         for a, b in zip(used, used[1:]) if a[2] > b[1]]
report(not clash, "no overlap", "; ".join(clash))

# 4 and 5. what is inside the partitions, and which root each slot boots
for p in layout["partition"] if gpt else []:
    name = p["name"]
    if name not in parts:
        continue
    _, start, stop = parts[name]
    if (size := fs_size(start)) and size > stop - start:
        report(False, f"{name} file system fits", f"it needs {size} bytes, the partition has {stop - start}")
    if "file" in p:
        compare(name, p["file"], start, stop - start)
    if "root" in p:
        uuids = {m.decode().lower() for m in re.findall(rb"root=PARTUUID=([0-9A-Fa-f-]{36})", at(start, stop - start))}
        owner = [n for n in parts if parts[n][0] in uuids]
        report(owner == [p["root"]] and len(uuids) == 1, f"{name} boots {p['root']}",
               f"it names {', '.join(owner) or 'no partition on this card'}")
if gpt and "active" in layout:
    report(bootable == [layout["active"]], f"active slot is {layout['active']}",
           f"marked bootable: {', '.join(bootable) or 'none'}")
sys.exit(failed)
```

</details>

## 정리

- 부트 ROM과 SPL은 정해진 위치만 읽고, U-Boot와 커널은 GPT로 파티션을 찾습니다. 그래서 로그가 멈춘 줄을 보면 어느 영역부터 의심할지 정할 수 있습니다. 같은 자리에서 멈춘 카드의 원인은 바이트를 비교해야 갈립니다.
- H3의 8 KB는 기본 GPT 항목 배열과 겹칩니다. 배열을 옮기고, 옮긴 뒤에는 그 위치를 되돌리는 도구를 조심합니다.
- 조립 도구는 설정에 적힌 것만 검사합니다. 기대하는 배치를 따로 적고 완성된 이미지와 비교하면 부팅에 성공하는 실수까지 찾을 수 있습니다.
- 카드 크기와 백업 GPT는 이미지가 아니라 구울 장치에 달린 문제이므로 구운 뒤에도 한 번 더 검사합니다.

## 다음 편 예고

이제 두 슬롯이 제자리에 있습니다. [Ch 18](/blog/embedded/bsp/chapter18-ota-recovery)에서는 그 두 슬롯이 모두 부팅에 실패했을 때 보드가 어떻게 되는지 따라가고, 찾아가지 않고도 되살릴 수 있게 recovery를 준비합니다.

## 근거 자료

- Allwinner의 부트 위치와 FEL, GPT와의 충돌: [U-Boot v2025.01 sunxi 문서](https://docs.u-boot.org/en/v2025.01/board/allwinner/sunxi.html). 옛 환경 위치 `0x88000`: [U-Boot v2018.01 `env/Kconfig`](https://github.com/u-boot/u-boot/blob/v2018.01/env/Kconfig#L399-L413)
- 다른 SoC의 위치: U-Boot v2024.04의 [i.MX 6UL EVK](https://docs.u-boot.org/en/v2024.04/board/nxp/mx6ul_14x14_evk.html), [i.MX 6ULL EVK](https://docs.u-boot.org/en/v2024.04/board/nxp/mx6ullevk.html), [i.MX 8M Plus EVK](https://docs.u-boot.org/en/v2024.04/board/nxp/imx8mp_evk.html), [i.MX 8M Mini EVK](https://docs.u-boot.org/en/v2024.04/board/nxp/imx8mm_evk.html), [Rockchip](https://docs.u-boot.org/en/v2024.04/board/rockchip/rockchip.html), [STM32MP1](https://docs.u-boot.org/en/v2024.04/board/st/stm32mp1.html)
- QEMU가 부트 ROM을 흉내 내는 코드: [QEMU 10.0 `allwinner-h3.c`](https://github.com/qemu/qemu/blob/v10.0.0/hw/arm/allwinner-h3.c#L179-L192)
- GPT를 읽고 거절하는 조건: [Linux 6.18 `block/partitions/efi.c`](https://github.com/torvalds/linux/blob/v6.18/block/partitions/efi.c)의 `is_gpt_valid()`와 `find_valid_gpt()`, [U-Boot v2025.01 `disk/part_efi.c`](https://github.com/u-boot/u-boot/blob/v2025.01/disk/part_efi.c)
- 항목 배열을 LBA 2로 적는 코드: [GNU Parted 3.6](https://ftp.gnu.org/gnu/parted/parted-3.6.tar.xz)의 `libparted/labels/gpt.c` 1215행. 백업만 옮기기: [`sfdisk(8)`](https://man7.org/linux/man-pages/man8/sfdisk.8.html)의 `--relocate`
- 이미지 도구: [genimage 18 설정](https://github.com/pengutronix/genimage/blob/v18/README.rst), [bmaptool 3.9.0](https://github.com/yoctoproject/bmaptool/blob/v3.9.0/README.md), [Android sparse 형식의 헤더](https://android.googlesource.com/platform/system/core/+/refs/heads/main/libsparse/sparse_format.h)
- raw 플래시: [`mtdparts` 문법](https://github.com/torvalds/linux/blob/v6.18/drivers/mtd/parsers/cmdlinepart.c#L8-L36), [UBI 이미지를 쓰는 방법](http://www.linux-mtd.infradead.org/faq/ubi.html)

## 관련 항목

- [Ch 16: RootFS 통합](/blog/embedded/bsp/chapter16-rootfs) — 여기서 파티션에 넣은 rootfs와 커널을 빌드 시스템으로 만드는 과정
- [Ch 18: OTA와 Field Recovery](/blog/embedded/bsp/chapter18-ota-recovery) — 두 슬롯이 모두 실패했을 때 되살리는 방법
- [Bootloader Ch 28: Flash Layout 설계](/blog/embedded/bootloader/chapter28-flash-layout) — i.MX 8M Mini의 카드 지도와 UBI가 가져가는 공간
- [Bootloader Ch 13: U-Boot 환경 변수와 bootcmd](/blog/embedded/bootloader/chapter13-env-bootcmd) — 환경이 저장되는 형식과 사본을 두 개 두는 방법
- [Buildroot Ch 7: 보드 Customize](/blog/embedded/buildroot/chapter07-board-customize) — `genimage`를 Buildroot의 마지막 단계에서 실행하기
