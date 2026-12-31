---
title: "raw NAND에 왜 ext4를 쓰지 않을까 — UBI와 UBIFS가 대신하는 일"
slug: "embedded/bsp/chapter22-nand-ubi-ubifs"
date: 2026-12-31T14:20:00
description: "raw NAND에 ext4를 올리면 만들기와 마운트는 성공하고 불량 블록에 닿을 때 데이터를 잃습니다. nandsim으로 그 실패를 보고, 같은 칩에 UBI와 UBIFS를 올려 불량 블록, 비트 뒤집힘, 전원 차단을 어떻게 넘기는지와 자주 나는 오류를 정리합니다."
series: "BSP Development"
seriesOrder: 22
tags: [embedded, bsp, nand, ubi, ubifs, mtd]
draft: true
topics: ["embedded"]
---

## 한 줄 요약

> **eMMC와 SD에서는 칩 안의 컨트롤러가 하던 일을, raw NAND에서는 UBI가 합니다.** 불량 블록을 피하고, 지우는 횟수를 고르게 나누고, 비트가 뒤집힌 데이터를 옮깁니다. UBIFS는 그 위에서만 동작하는 파일 시스템입니다.

## 새 보드의 저장 장치가 `/dev/mmcblk0`가 아닐 때

원가를 줄인 보드에 eMMC 대신 raw NAND가 달려 왔습니다. 부팅하면 `/dev/mmcblk0`는 없고 `/dev/mtd0`가 보입니다. 그 옆에 `/dev/mtdblock0`도 있습니다. 블록 장치이니 `mkfs.ext4`가 됩니다. 마운트도 되고 파일도 써집니다. 그대로 출하해도 될까요?

NAND는 디스크와 세 가지가 다릅니다([커널 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/filesystems/ubifs.rst)).

- **지워야 다시 쓸 수 있고, 지우는 단위가 큽니다.** 흔히 128 KB입니다. 이 단위를 지움 블록(eraseblock)이라고 합니다.
- **지울 수 있는 횟수가 정해져 있습니다.** 한곳만 고쳐 쓰면 그곳이 먼저 닳습니다.
- **블록이 불량이 됩니다.** 새 칩에도 몇 개는 있고, 쓰는 동안 늘어납니다.

eMMC에도 같은 문제가 있지만 칩 안의 컨트롤러가 감춥니다. raw NAND에서는 드러납니다.

### 실습 환경

NAND 칩이 없으므로 커널의 시뮬레이터 `nandsim`을 씁니다. 64 MB, 지움 블록 128 KB, 페이지 2 KB인 칩을 RAM에 만듭니다. QEMU 11.2.0의 arm64 VM, Debian 13, 커널 `6.12.123+deb13-arm64`, mtd-utils 2.3.0으로 돌렸습니다. RAM이라 속도와 수명은 실제 칩과 관계가 없고, 이 글에서 재지 않았습니다. 준비 명령은 [글 끝](#실습-준비)에 있습니다.

블록 100번과 101번이 처음부터 불량인 칩입니다.

```text
# insmod nandsim.ko id_bytes=0x20,0xa2,0x00,0x15 badblocks=100,101
# cat /proc/mtd
dev:    size   erasesize  name
mtd0: 04000000 00020000 "NAND simulator partition 0"
```

## ext4를 올려 봅니다

```text
# mkfs.ext4 -q -F /dev/mtdblock0; echo $?
0
# mount /dev/mtdblock0 /mnt2; echo $?
0
# dd if=/dev/urandom of=/mnt2/f bs=1M count=30
31457280 bytes (31 MB, 30 MiB) copied, 0.10268 s, 306 MB/s
# sync -f /mnt2
sync: error syncing '/mnt2': Input/output error
```

`mkfs`, `mount`, `dd`가 모두 성공했고 `sync`에서야 실패했습니다. `dd`의 데이터는 아직 메모리에 있었기 때문입니다. 커널 로그에 이유가 있습니다.

```text
mtdblock: MTD device 'NAND simulator partition 0' is NAND, please consider using UBI block devices instead.
nand: nand_erase_nand: attempt to erase a bad block at 0x00c80000
mtdblock: erase of region [0xc80000, 0x20000] on "NAND simulator partition 0" failed
I/O error, dev mtdblock0, sector 25853 op 0x1:(WRITE) flags 0x4000 phys_seg 2 prio class 2
EXT4-fs (mtdblock0): failed to convert unwritten extents to written extents -- potential data loss!  (inode 13, error -5)
```

`0xc80000`은 100번 블록입니다(100 × 128 KB). `mtdblock`은 NAND를 디스크처럼 보이게만 하고, 불량 블록을 다른 곳으로 돌려 주지 않습니다. 파일을 적게 쓰는 동안에는 문제가 없다가 그 자리에 닿는 날 데이터를 잃습니다. 칩마다 불량의 자리가 다르므로 개발 보드에서는 되고 일부 제품에서만 실패합니다.

불량이 없는 칩이라도 오래 쓸 수 없습니다. `mtdblock`은 512바이트를 바꿀 때도 [지움 블록 전체를 지우고 다시 씁니다](https://github.com/torvalds/linux/blob/v6.12/drivers/mtd/mtdblock.c#L44-L75). 같은 자리의 저널을 계속 고쳐 쓰는 ext4에서는 그 블록이 먼저 닳고, 지운 뒤 다시 쓰기 전에 전원이 꺼지면 블록 하나를 통째로 잃습니다.

## UBI를 사이에 넣습니다

UBI는 물리 블록(PEB) 위에 번호표를 새로 붙인 논리 블록(LEB)을 만듭니다. 위쪽은 LEB만 보고, 어느 PEB에 있는지는 UBI가 바꿉니다. 불량 블록은 쓰지 않고, 많이 지운 블록과 적게 지운 블록의 데이터를 바꿔 놓습니다.

> ⚠️ `ubiformat`은 그 MTD 파티션의 내용을 모두 지웁니다. `/proc/mtd`에서 번호와 이름을 먼저 확인합니다.

```bash
ubiformat /dev/mtd0 -y            # write a UBI header into every good block
ubiattach -m 0                    # /dev/ubi0 appears
ubimkvol /dev/ubi0 -N data -s 32MiB
ubimkvol /dev/ubi0 -N log -s 8MiB
mount -t ubifs ubi0:data /mnt2    # an empty volume is formatted here
```

```text
ubiformat: 2 bad eraseblocks found, numbers: 100, 101
...
ubi0: PEB size: 131072 bytes (128 KiB), LEB size: 129024 bytes
ubi0: VID header offset: 512 (aligned 512), data offset: 2048
ubi0: good PEBs: 510, bad PEBs: 2, corrupted PEBs: 0
ubi0: available PEBs: 498, total reserved PEBs: 12, PEBs reserved for bad PEB handling: 8
...
UBIFS (ubi0:0): default file-system created
UBIFS (ubi0:0): FS size: 32385024 bytes (30 MiB, 251 LEBs), max 261 LEBs, journal size 1677312 bytes (1 MiB, 13 LEBs)
```

`mtdblock`은 쓰지 않습니다. UBI는 `/dev/mtd0`에, UBIFS는 UBI 볼륨에 직접 붙습니다. 볼륨은 파티션과 비슷하지만 자리가 정해져 있지 않아, 두 볼륨이 칩 전체를 함께 쓰며 닳습니다. 앞으로 생길 불량에 쓸 블록 8개도 함께 씁니다. 이 예약을 계산하는 방법은 [Bootloader Ch 28](/blog/embedded/bootloader/chapter28-flash-layout)에 있습니다.

### 비트가 뒤집히면

NAND는 읽을 때 비트 몇 개가 틀릴 수 있어 오류 정정 코드(ECC)를 함께 저장합니다. ECC가 고칠 수 있는 동안 데이터를 새 블록으로 옮겨 두어야 합니다. `nandsim`에 `bitflips=1`을 주어 페이지를 읽을 때 무작위로 비트를 뒤집게 하고, 30 MB를 쓰고 다시 읽기를 열두 번 했습니다.

```text
ubi0: fixable bit-flip detected at PEB 140
ubi0: schedule PEB 140 for scrubbing
ubi0: scrubbed PEB 140 (LEB 0:17), data moved to PEB 384
```

이런 일이 수백 번 있었지만 읽은 데이터는 열두 번 모두 원본과 같았습니다. 옮긴 뒤에도 파일이 보는 번호는 `LEB 0:17` 그대로입니다. 실제 칩에서는 이보다 훨씬 드물어야 합니다. 로그에 자주 보이면 칩의 수명과 컨트롤러의 ECC·타이밍 설정을 의심합니다.

쓰는 도중 새로 불량이 되는 블록도 시험하려 했지만, 이 실험에서는 만들지 못했습니다. UBI는 지우기에 실패한 블록을 [불량으로 표시하고](https://github.com/torvalds/linux/blob/v6.12/drivers/mtd/ubi/io.c#L628) 예약한 블록에서 채웁니다.

## 쓰는 도중 전원이 꺼지면

UBI에는 전원 차단을 흉내 내는 시험 기능이 있습니다. 정한 횟수만큼 쓰고 나면 그 뒤로는 아무것도 쓰지 않습니다. 플래시에는 그 순간까지의 내용만 남습니다.

먼저 설정 파일을 새 이름으로 쓰고 바꿔 치웠습니다. 그다음 20번째 헤더 쓰기에서 끊기게 하고 큰 파일을 복사했습니다.

```bash
echo ok-v2 > /mnt2/settings.new; sync -f /mnt2
mv /mnt2/settings.new /mnt2/settings; sync -f /mnt2
D=/sys/kernel/debug/ubi/ubi0
echo 20 > $D/tst_emulate_power_cut_min
echo 20 > $D/tst_emulate_power_cut_max
echo 2 > $D/tst_emulate_power_cut        # 2: while writing a VID header
cp /root/big /mnt2/big; echo "cp $?"
sync -f /mnt2
```

```text
cp 0
sync: error syncing '/mnt2': Read-only file system
```

떼었다가 다시 붙이고 마운트합니다.

```text
UBIFS (ubi0:0): recovery needed
UBIFS (ubi0:0): recovery completed
# ls -l /mnt2
-rw-r--r-- 1 root root 8388608 Dec 31 06:53 big
-rw-r--r-- 1 root root       6 Dec 31 06:53 settings
# cat /mnt2/settings
ok-v2
# cmp /root/big /mnt2/big
/root/big /mnt2/big differ: byte 2400257, line 9394
```

복구는 저절로 됐고 `fsck` 같은 도구는 필요 없었습니다. `sync`를 마친 `settings`는 온전합니다. 하지만 `big`을 봅니다. **크기는 8 MB로 맞는데 내용은 중간부터 다릅니다.** UBIFS가 지키는 것은 파일 시스템의 구조와 `sync`가 끝난 데이터입니다. 파일의 크기나 존재만 보고 완성됐다고 판단하면 안 됩니다. 새 이름으로 쓰고, `fsync`하고, 이름을 바꾸는 순서는 ext4에서와 똑같이 필요합니다.

이 시험은 블록 쓰기 사이에서 끊습니다. 실제로는 페이지를 쓰는 중간에도 전압이 떨어집니다. 제품에서는 보드의 전원을 직접 끊는 시험이 따로 필요합니다.

## 부팅이 느려지는 이유

UBI는 붙일 때(attach) [모든 PEB의 헤더를 읽어](https://github.com/torvalds/linux/blob/v6.12/drivers/mtd/ubi/attach.c#L1392-L1400) 어느 LEB가 어디 있는지 알아냅니다. 그래서 시간이 칩의 블록 수에 비례합니다. 512블록인 이 칩보다 4,096블록인 512 MB 칩은 여덟 배를 읽습니다. 실제 값은 칩과 컨트롤러가 정하므로 보드의 부팅 로그에서 `attaching mtd`와 `attached mtd` 사이를 잽니다.

줄이는 기능으로 `CONFIG_MTD_UBI_FASTMAP`이 있습니다. v6.12의 [Kconfig](https://github.com/torvalds/linux/blob/v6.12/drivers/mtd/ubi/Kconfig#L60-L72)는 아직 실험 기능이고 플래시에 쓰는 형식이 바뀔 수 있다고 적습니다. 이 글에서는 켜 보지 않았습니다.

## 자주 나는 오류

앞의 네 줄은 모두 일부러 만들어 확인했습니다.

| 메시지 | 원인 | 고치는 법 |
|---|---|---|
| `mount: unknown filesystem type 'ubifs'` | `/proc/filesystems`에 `ubifs`가 있는데도 나온다면 UBI를 붙이지 않은 것 | `ubiattach -m <번호>`. rootfs라면 커널 명령줄에 `ubi.mtd=` |
| `LEB size mismatch: 126976 in superblock, 129024 real` | `mkfs.ubifs -e`가 칩과 다름 | `ubinfo /dev/ubi0`의 `Logical eraseblock size`를 씀 |
| `bad VID header offset 512, expected 2048` | 만들 때와 붙일 때의 헤더 위치가 다름 | `ubiattach -O`를 빼거나 `ubiformat`, `ubinize`와 맞춤 |
| `sync`가 `Read-only file system` | 쓰기 오류 뒤 UBI가 읽기 전용으로 바뀜 | 로그에서 첫 `ubi0 error`나 `UBIFS error`를 찾음 |
| 부팅 로그의 `bad PEBs`가 출하 때보다 늘어남 | 칩이 닳는 중 | 예약 블록이 0이 되기 전에 교체 |

LEB 크기가 126,976인 예제가 많은 것은 서브페이지 쓰기를 쓰지 않는 칩을 기준으로 했기 때문입니다. 헤더 두 개가 페이지 두 개를 차지해 4 KB를 뺍니다. 이 칩은 512바이트 서브페이지를 써서 2 KB만 뺍니다. 인터넷의 `-e` 값을 옮겨 적지 말고 내 칩의 값을 봅니다. 이미지를 만들고 굽는 방법은 [Ch 17](/blog/embedded/bsp/chapter17-image-packaging)에 있습니다.

## 무엇을 쓸까

| 저장 장치 | 구성 |
|---|---|
| eMMC, SD, USB | ext4 등 블록 장치용 파일 시스템 |
| raw NAND, 읽고 쓰는 데이터 | UBI 볼륨 위에 UBIFS |
| raw NAND, 읽기 전용 rootfs | UBI 볼륨을 `ubiblock`으로 열고 squashfs. 이 글에서는 돌려 보지 않음 |
| BootROM이 직접 읽는 첫 부트로더 | UBI 밖의 별도 파티션. 형식은 SoC 문서를 따름 |

가르는 기준은 "불량 블록을 누가 관리하는가"입니다. 칩이 `/dev/mmcblk`로 보이면 칩이 하고, `/dev/mtd`로 보이면 우리가 합니다. UBI를 eMMC 위에 올릴 이유는 없습니다.

## 실습 준비

`CONFIG_MTD_NAND_NANDSIM`이 켜진 커널이라면 `modprobe nandsim`이면 됩니다. Debian 13 arm64 커널에는 raw NAND 코드가 통째로 빠져 있어, v6.12 소스의 `drivers/mtd/nand`에서 파일을 꺼내 모듈로 빌드했습니다. 소스는 고치지 않았고 `Makefile`만 새로 썼습니다.

```bash
sudo apt install build-essential mtd-utils linux-headers-$(uname -r)
N=linux-6.12/drivers/mtd/nand
mkdir nand && cp $N/{core,bbt,ecc,ecc-sw-hamming,ecc-sw-bch}.c $N/raw/*.[ch] nand/
cd nand       # put the Makefile below here
make -C /lib/modules/$(uname -r)/build M=$PWD modules
sudo modprobe -a mtd bch mtdblock ubi ubifs
sudo insmod nandcore.ko && sudo insmod nand.ko
```

```make title="Makefile"
ccflags-y := -DCONFIG_MTD_NAND_CORE_MODULE=1 -DCONFIG_MTD_NAND_ECC=1 -DCONFIG_MTD_NAND_ECC_SW_HAMMING=1
obj-m := nandcore.o nand.o nandsim.o
nandcore-y := core.o bbt.o ecc.o ecc-sw-hamming.o ecc-sw-bch.o
nand-y := $(patsubst %.c,%.o,$(notdir $(wildcard $(src)/nand_*.c)))
```

## 정리

- raw NAND의 `/dev/mtdblock0`에 ext4를 올리면 처음에는 됩니다. 불량 블록에 닿는 날 실패합니다.
- UBI가 불량 블록, 마모, 비트 뒤집힘을 맡고 UBIFS는 그 위에서 전원 차단을 견딥니다.
- UBIFS도 `fsync`하지 않은 파일은 지켜 주지 않습니다. 크기가 맞아도 내용이 다를 수 있습니다.
- 붙이는 시간은 블록 수에 비례합니다. 큰 칩에서는 부팅 시간 계획에 넣습니다.

## 근거 자료

- Linux v6.12: [UBIFS 문서](https://github.com/torvalds/linux/blob/v6.12/Documentation/filesystems/ubifs.rst), [`mtdblock.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/mtd/mtdblock.c), [`ubi/attach.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/mtd/ubi/attach.c), [`ubi/debug.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/mtd/ubi/debug.c), [`nandsim.c`](https://github.com/torvalds/linux/blob/v6.12/drivers/mtd/nand/raw/nandsim.c)

## 관련 항목

- [Ch 17: 이미지 패키징](/blog/embedded/bsp/chapter17-image-packaging) — UBI 이미지를 만드는 옵션과 굽는 명령
- [Ch 15: 부팅 시간 최적화](/blog/embedded/bsp/chapter15-boot-time-optimization) — 붙이는 시간을 부팅 시간 안에서 볼 때
- [Bootloader Ch 28: Flash Layout 설계](/blog/embedded/bootloader/chapter28-flash-layout) — UBI가 가져가는 공간을 계산할 때
