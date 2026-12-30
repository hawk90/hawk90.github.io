---
title: "임베디드 Flash Layout 설계 — partition·NAND·eMMC·UBI 비교"
slug: "embedded/bootloader/chapter28-flash-layout"
date: 2026-05-19T09:28:00
description: "파티션을 4 MB에서 시작했더니 설정을 저장할 때마다 rootfs가 깨집니다. i.MX8MM SD 카드에서 누가 어느 자리를 쓰는지 지도로 그리고 겹침을 빌드에서 찾는 방법과, raw flash에서 UBI가 가져가는 공간을 계산하는 방법을 정리합니다."
series: "Bootloader Internals"
seriesOrder: 28
tags: [embedded, bootloader, flash, nand, emmc, ubi, partition]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **저장 장치의 앞부분에는 서로를 모르는 주인이 여럿 있습니다.** BootROM, SPL, U-Boot 환경 변수, 파티션 표가 쓰는 자리를 한 지도에 모으고, 겹치지 않는지 빌드할 때마다 계산으로 확인합니다. raw flash라면 UBI가 가져가는 공간까지 빼고 용량을 정합니다.

## 어떤 문제를 푸는가

i.MX8M Mini(이하 i.MX8MM) EVK 보드의 SD 카드 이미지를 만든다고 해 봅시다. 첫 파티션은 보기 좋게 4 MB에서 시작했습니다. 보드는 잘 부팅하고 파티션 검사 도구도 문제가 없다고 합니다. 그런데 U-Boot에서 `saveenv`로 설정을 저장하면 다음 부팅에서 rootfs를 읽지 못합니다. **누가 rootfs를 덮었을까요? 왜 아무 도구도 말해 주지 않았을까요?**

파티션 표에 적히지 않은 주인이 그 자리를 쓰고 있었습니다. 파티션을 1 MB에서 시작해 부트로더 자체를 덮는 경우는 [Recipe 3-12](/blog/embedded/modern-recipes/part3-12-bootloader-chain)가 다룹니다. 이 글은 카드 앞부분의 주인을 모두 찾아 지도를 그리고, 위의 사고를 이미지 파일에서 재현하고, 빌드에서 막습니다. 뒤에서는 같은 계산을 raw flash에 해 봅니다. 거기서는 겹침에 더해 UBI가 얼마를 가져가는지도 알아야 합니다.

SD 쪽은 U-Boot v2024.04의 `imx8mm_evk_defconfig`를 빌드해 호스트의 파일로 실험했습니다. BL31과 DDR 펌웨어를 넣지 않은 빌드라 배치만 확인할 수 있고 부팅은 하지 못합니다. 실제 카드에는 쓰지 않았습니다.

## 카드 앞부분의 주인을 찾습니다

파티션은 [파티션 표](/blog/embedded/bootloader/chapter10-storage-boot)에 적혀 있으니 찾기 쉽습니다. 문제는 표에 없는 것들입니다. 각각 다른 곳에 자리가 적혀 있습니다.

| 주인 | 시작 | 끝 | 자리가 적힌 곳 |
| --- | --- | --- | --- |
| GPT | `0x0` | `0x4400` | 규격. 항목 128개 × 128바이트가 LBA 2부터 놓임 |
| `flash.bin` | `0x8400` | `0x1114b0` | BootROM. 보드 문서의 [`seek=33`](https://github.com/u-boot/u-boot/blob/v2024.04/doc/board/nxp/imx8mm_evk.rst) |
| 그 안의 FIT | `0x60000` | | SPL. `CONFIG_SYS_MMCSD_RAW_MODE_U_BOOT_SECTOR=0x300` × 512 |
| 환경 변수 | `0x400000` | `0x401000` | U-Boot. `CONFIG_ENV_OFFSET`, `CONFIG_ENV_SIZE` |
| 첫 파티션 | 이미지를 만드는 사람이 정함 | | GPT |

`flash.bin`은 SPL과 FIT를 묶은 파일입니다. FIT(Flattened Image Tree)는 여러 이미지를 담는 형식이고, 여기에는 U-Boot 본체와 BL31이 들어갑니다([Ch 15](/blog/embedded/bootloader/chapter15-fit-image)). BootROM은 SPL의 자리만 알고, SPL은 FIT의 자리만 압니다. 두 자리가 파일 안에서 맞아야 하므로 `flash.bin`은 정확히 33 KB에 써야 합니다. 1 KB만 밀려도 SPL이 `0x60000`에서 FIT를 찾지 못합니다([Ch 24](/blog/embedded/bootloader/chapter24-spl-deep)).

`flash.bin`의 끝은 고정된 값이 아닙니다. 이 빌드의 파일은 1,085,616바이트이고, [Ch 2](/blog/embedded/bootloader/chapter02-u-boot-position)의 빌드에서는 1,085,600바이트(`0x1090a0`)였습니다. BL31을 넣으면 더 커집니다. 그래서 지도에 숫자를 적어 두지 않고 매번 파일에서 읽어야 합니다. 이 배치에서는 환경 변수 앞까지 약 2.9 MB가 비어 있어 여유가 있습니다.

환경 변수가 정말 이 카드에 있는지도 봅니다. `CONFIG_SYS_MMC_ENV_DEV=1`은 mmc 1번이고, EVK의 디바이스 트리에서 1번은 SD 슬롯입니다. eMMC로 부팅해도 이 값은 저절로 바뀌지 않습니다. eMMC로 부팅하는 제품이라면 `CONFIG_SYS_MMC_ENV_DEV`를 eMMC의 번호로 바꾸고, 환경 변수를 eMMC의 지도에 넣습니다.

![카드 앞부분의 배치 셋. 올바른 배치는 GPT, flash.bin, 환경 변수, 파티션이 떨어져 있다. 파티션을 4 MB에서 시작하면 환경 변수와 같은 4 KB를 쓴다. flash.bin을 1 KB에 쓰면 GPT의 파티션 항목이 덮인다](/images/blog/bootloader/diagrams/ch28-card-map.svg)

4 MB는 `0x400000`입니다. 사고의 원인은 두 번째 줄입니다. 파티션과 환경 변수가 같은 4 KB에서 시작합니다.

## 사고를 파일로 재현합니다

실제 카드가 없어도 됩니다. 64 MB 파일을 카드라고 생각하고 같은 명령을 실행합니다. `sgdisk`는 1.0.10을 썼습니다.

```bash
truncate -s 64M sd.img
sgdisk -n 1:8192:+32M -t 1:8300 sd.img                    # sector 8192 = 4 MB
dd if=flash.bin of=sd.img bs=1024 seek=33 conv=notrunc
mke2fs -q -t ext4 -E offset=4194304 sd.img 32M
sgdisk -v sd.img
```

```text
No problems found. 65469 free sectors (32.0 MiB) available in 2
segments, the largest of which is 57311 (28.0 MiB) in size.
```

`sgdisk`는 문제가 없다고 합니다. 파티션끼리는 겹치지 않으니 맞는 말입니다. 환경 변수가 있다는 것을 모를 뿐입니다.

이제 `saveenv`가 하는 일을 흉내 냅니다. U-Boot 빌드에 들어 있는 `mkenvimage`로 4 KB짜리 환경을 만들어 같은 자리에 쓰고, 파티션만 잘라 내어 읽습니다.

```bash
echo 'bootdelay=2' > env.txt
tools/mkenvimage -s 0x1000 -o env.bin env.txt
dd if=env.bin of=sd.img bs=1024 seek=4096 conv=notrunc
dd if=sd.img of=part1.img bs=512 skip=8192 count=65536
dumpe2fs -h part1.img
```

```text
dumpe2fs: Bad magic number in super-block while trying to open part1.img
Couldn't find valid filesystem superblock.
```

ext4는 파일 시스템 전체의 정보를 담은 슈퍼블록(superblock)을 파티션의 1 KB 위치에 둡니다. 환경 변수 4 KB가 그 위를 덮었습니다. ext4는 슈퍼블록의 사본을 다른 곳에도 두므로 `e2fsck`로 되살릴 수 있는 경우가 있습니다. 그러나 다음 `saveenv`에서 또 깨집니다. 반대 순서도 문제입니다. 파티션을 포맷하면 이번에는 저장해 둔 환경이 사라집니다.

고칠 곳은 파일 시스템이 아니라 배치입니다. 쓰던 카드라면 파일부터 백업합니다. 시작 위치를 바꾸면 기존 파일 시스템은 읽을 수 없습니다. 첫 파티션을 `0x401000` 뒤로 옮깁니다. 이 글은 8 MB를 골랐습니다. 환경 변수가 커지거나 사본을 하나 더 두어도 자리가 있고, 큰 단위에 맞춰져 있습니다.

## 빌드에서 겹침을 찾습니다

사람이 표를 보고 확인하면 `flash.bin`이 커지거나 설정이 바뀔 때 놓칩니다. 자리는 이미 `.config`와 파일 크기, 이미지의 GPT에 적혀 있습니다. 거기서 읽어 비교하면 표를 따로 관리하지 않아도 됩니다.

```python title="rawmap.py"
"""usage: python3 rawmap.py .config flash.bin sd.img boot-offset-in-KB"""
import re, struct, sys, zlib

SECTOR, KB = 512, 1024
config, boot, image = sys.argv[1:4]
BOOT_OFFSET = int(sys.argv[4]) * KB             # the seek= value in the board document
values = dict(re.findall(r"^CONFIG_(\w+)=(0x[0-9a-fA-F]+|\d+)$", open(config).read(), re.M))
number = lambda name: int(values[name], 0)

with open(image, "rb") as f:
    f.seek(SECTOR)
    head = f.read(92)
    if head[:8] != b"EFI PART":
        sys.exit("no GPT header at sector 1")
    first, count, size, crc = struct.unpack_from("<QIII", head, 72)
    backup, last_usable = struct.unpack_from("<Q8xQ", head, 32)
    f.seek(first * SECTOR)
    table = f.read(count * size)
    if zlib.crc32(table) != crc:
        sys.exit("GPT entries are damaged: something was written over them")
    loader = open(boot, "rb").read()
    f.seek(BOOT_OFFSET)
    written = f.read(len(loader)) == loader

regions = [("GPT", 0, first * SECTOR + count * size),
           ("flash.bin", BOOT_OFFSET, BOOT_OFFSET + len(loader)),
           ("environment", number("ENV_OFFSET"), number("ENV_OFFSET") + number("ENV_SIZE")),
           ("backup GPT", (last_usable + 1) * SECTOR, (backup + 1) * SECTOR)]
if "ENV_OFFSET_REDUND" in values:
    start = number("ENV_OFFSET_REDUND")
    regions.append(("environment copy", start, start + number("ENV_SIZE")))
for i in range(count):
    entry = table[i * size:(i + 1) * size]
    if any(entry[:16]):
        start, last = struct.unpack_from("<QQ", entry, 32)
        regions.append((f"partition {i + 1}", start * SECTOR, (last + 1) * SECTOR))

regions.sort(key=lambda r: r[1])
for name, start, end in regions:
    print(f"{start:#010x}  {end:#010x}  {name}")
bad = [(a, b) for i, a in enumerate(regions) for b in regions[i + 1:] if b[1] < a[2]]
for a, b in bad:
    print(f"OVERLAP: {a[0]} and {b[0]}, {min(a[2], b[2]) - b[1]} bytes from {b[1]:#x}")
fit = number("SYS_MMCSD_RAW_MODE_U_BOOT_SECTOR") * SECTOR
at = fit - BOOT_OFFSET
if at < 0 or loader[at:at + 4] != b"\xd0\x0d\xfe\xed":
    bad.append("fit")
    print(f"NO FIT: SPL will read {fit:#x}, but flash.bin has no FIT there")
if not written:
    bad.append("written")
    print(f"NOT WRITTEN: the image does not hold flash.bin at {BOOT_OFFSET:#x}")
sys.exit(bool(bad))
```

앞의 이미지를 넣으면 겹친 곳을 말해 줍니다.

```text
$ python3 rawmap.py .config flash.bin sd.img 33
0x00000000  0x00004400  GPT
0x00008400  0x001114b0  flash.bin
0x00400000  0x00401000  environment
0x00400000  0x02400000  partition 1
0x03ffbe00  0x04000000  backup GPT
OVERLAP: environment and partition 1, 4096 bytes from 0x400000
```

마지막 줄은 GPT가 디스크 끝에 두는 사본입니다. 파티션을 8 MB(섹터 16384)로 옮기면 통과하고 종료 코드는 0입니다.

```text
0x00000000  0x00004400  GPT
0x00008400  0x001114b0  flash.bin
0x00400000  0x00401000  environment
0x00800000  0x02800000  partition 1
0x03ffbe00  0x04000000  backup GPT
```

스크립트는 겹침 말고 두 가지를 더 봅니다. 하나는 `flash.bin`이 이미지의 그 자리에 정말 쓰였는지입니다. `dd`를 빠뜨렸거나 `seek=`를 틀리면 `NOT WRITTEN`이 나옵니다. 다른 하나는 SPL이 읽을 `0x60000`에 FIT의 시작 표시가 오는지입니다. 이름이 비슷한 i.MX8M Plus EVK의 `flash.bin`을 33 KB로 넣어 보니 여기서 걸렸습니다.

```text
NO FIT: SPL will read 0x60000, but flash.bin has no FIT there
```

i.MX8M Plus의 [보드 문서](https://github.com/u-boot/u-boot/blob/v2024.04/doc/board/nxp/imx8mp_evk.rst)는 33이 아니라 32를 씁니다. `seek=32`로 다시 쓰고 마지막 인자도 32로 바꾸면 통과합니다. 같은 제품군이라도 BootROM이 읽는 자리는 다릅니다.

이 스크립트는 환경 변수가 MMC의 고정 위치에 있는 설정을 가정합니다. 환경 변수의 사본(`CONFIG_ENV_OFFSET_REDUND`)을 두면 그 자리도 함께 봅니다. `.config`에 자리가 적히지 않은 펌웨어를 더 넣는 보드라면 `regions`에 한 줄씩 더합니다. 자리를 파일로 적어 이미지와 카드를 대조하는 더 큰 검사기는 [BSP Ch 17](/blog/embedded/bsp/chapter17-image-packaging)에 있습니다.

## 부트로더가 파티션 표를 덮는 경우

그림의 세 번째 줄은 부트로더의 자리를 틀린 경우입니다. 파티션을 8 MB에 둔 새 이미지에 `seek=33` 대신 `seek=1`로 쓰면 `sgdisk -v`가 이렇게 말합니다.

```text
Caution! After loading partitions, the CRC doesn't check out!
Warning! Main partition table CRC mismatch! Loaded backup partition table
instead of main partition table!
Warning! One or more CRCs don't match. You should repair the disk!
Main header: OK
Backup header: OK
Main partition table: ERROR
Backup partition table: OK
...
```

`rawmap.py`도 `GPT entries are damaged`로 멈춥니다. 1 KB는 LBA 2이고, 파티션 항목이 시작하는 자리입니다. GPT는 디스크 끝에 사본을 두기 때문에 도구는 사본으로 버텼습니다. 그래서 파티션은 보이는데 경고가 나오는 어중간한 상태가 됩니다.

여기서 파티션 표를 복구하면 어떻게 될까요? `gdisk`의 복구 메뉴로 주 표를 다시 쓰게 했더니 `sgdisk -v`는 깨끗해졌습니다. 대신 `flash.bin`의 앞 16 KB가 덮였습니다. **둘이 같은 자리를 쓰는 한 한쪽을 고치면 다른 쪽이 깨집니다.** 먼저 `flash.bin`을 맞는 자리에 쓰고, 그다음 표를 복구해야 합니다.

### BootROM이 GPT 안쪽을 읽는 SoC

자리를 옮길 수 없는 경우도 있습니다. Allwinner의 BootROM은 SD 카드의 8 KB에서 부트 이미지를 찾습니다. 기본 GPT가 차지하는 17 KB(`0x4400`) 안쪽입니다. U-Boot는 부트로더를 옮기는 대신 GPT를 줄입니다. [`disk/Kconfig`](https://github.com/u-boot/u-boot/blob/v2024.04/disk/Kconfig#L104-L116)의 항목 수가 이 SoC에서만 56개입니다. 56 × 128바이트는 7 KB이고, 1 KB에서 시작하니 정확히 8 KB에서 끝납니다.

H3 이후의 SoC는 [128 KB도 확인합니다](https://github.com/u-boot/u-boot/blob/v2024.04/doc/board/allwinner/sunxi.rst). 거기에 쓰면 GPT를 줄이지 않아도 됩니다. 배치를 정할 때 BootROM의 자리를 가장 먼저 찾는 이유가 이것입니다. 다른 자리는 설정으로 바꿀 수 있지만 이것만은 바꿀 수 없습니다.

## 실제 카드에 쓰기 전에

`dd`는 대상이 맞는지 묻지 않습니다. 번호를 하나 틀리면 노트북의 디스크를 덮습니다. 카드를 꽂기 전과 후에 `lsblk`를 실행해 새로 생긴 장치를 찾고, 크기와 모델이 카드와 맞는지 봅니다.

```bash
lsblk -o NAME,SIZE,MODEL,TRAN,MOUNTPOINTS
```

> ⚠️ 파티션이 아니라 장치 전체(`/dev/sdX`)에 써야 하므로 실수의 피해가 큽니다. 마운트된 파티션이 있는 장치에는 쓰지 않습니다. 보드 위의 eMMC라면 USB 다운로드로 되살릴 수 있는지 먼저 시험합니다([Ch 12](/blog/embedded/bootloader/chapter12-usb-boot)).

eMMC에는 지도가 하나 더 필요합니다. user area 말고도 boot partition이 따로 있고, 어느 쪽에서 부팅할지는 GPT가 아니라 eMMC의 설정이 정합니다. 값의 뜻과 확인하는 명령은 [Ch 10](/blog/embedded/bootloader/chapter10-storage-boot)에 있습니다. `mmc partconf`로 바꾼 값은 전원을 꺼도 남으므로, 공장에서 한 번 정하고 그 뒤로는 읽기만 합니다. i.MX8MM이 eMMC의 어느 자리를 읽는지는 SoC 문서에서 따로 확인합니다. SD 카드의 33 KB를 그대로 옮기지 않습니다.

## raw flash에서는 UBI의 몫을 뺍니다

SD와 eMMC에서는 32 MB 파티션을 만들면 32 MB를 쓸 수 있습니다. raw NAND와 NOR에서는 다릅니다. 불량 블록을 피하고 지우기 횟수를 고르게 나누는 일(wear leveling)을 소프트웨어가 해야 하고, 그 일을 하는 UBI가 공간을 가져갑니다.

UBI는 지우는 단위인 물리 블록(PEB, Physical Eraseblock)마다 앞에 헤더 두 개를 둡니다. 몇 번 지웠는지 적는 EC(Erase Counter) 헤더와, 어느 볼륨의 몇 번째 블록인지 적는 VID(Volume Identifier) 헤더입니다. 나머지가 실제로 쓸 수 있는 논리 블록(LEB, Logical Eraseblock)입니다.

QEMU `virt`의 두 번째 NOR에서 재 봤습니다. U-Boot v2024.04 `qemu_arm64`에 `CONFIG_MTD`, `CONFIG_FLASH_CFI_MTD`, `CONFIG_CMD_MTDPARTS`, `CONFIG_CMD_UBI`, `CONFIG_MTD_UBI`를 켰습니다. raw flash를 다루는 계층이 MTD(Memory Technology Device)이고, 파티션은 표가 아니라 `mtdparts` 변수에 적습니다. `1m(env),32m(ubi)`는 앞에서부터 1 MB와 32 MB를 나눠 이름을 붙이라는 뜻입니다. 이 flash는 32 MB이므로 일부러 넘치게 적었습니다.

```text
=> setenv mtdids nor1=nor1
=> setenv mtdparts mtdparts=nor1:1m(env),32m(ubi)
=> mtdparts
nor1: partitioning exceeds flash size
=> ubi part ubi
mtd: partition "ubi" extends beyond the end of device "nor1" -- size truncated to 0x1f00000
ubi0: attaching mtd3
ubi0: scanning is finished
ubi0: empty MTD device detected
ubi0: attached mtd3 (name "ubi", size 31 MiB)
ubi0: PEB size: 131072 bytes (128 KiB), LEB size: 130944 bytes
ubi0: min./max. I/O unit sizes: 1/1, sub-page size 1
ubi0: VID header offset: 64 (aligned 64), data offset: 128
ubi0: good PEBs: 248, bad PEBs: 0, corrupted PEBs: 0
ubi0: user volume: 0, internal volumes: 1, max. volumes count: 128
ubi0: max/mean erase counter: 0/0, WL threshold: 4096, image sequence number: 0
ubi0: available PEBs: 244, total reserved PEBs: 4, PEBs reserved for bad PEB handling: 0
```

먼저 `mtdparts` 뒤의 경고를 봅니다. 합이 33 MB라 장치보다 큽니다. U-Boot는 `partitioning exceeds flash size`라고 하고는 **멈추지 않고 31 MB로 잘라서 진행했습니다.** 화면을 보는 사람이 없으면 지나갑니다. 양산에서는 이 합도 빌드에서 확인해야 합니다.

나머지 숫자가 UBI의 몫입니다.

| 항목 | 값 | 이유 |
| --- | --- | --- |
| 블록 하나 | 131,072 → 130,944바이트 | 헤더 두 개가 64바이트씩 |
| 예약 블록 | 4개 | 볼륨 표 2개, wear leveling 1개, 블록을 통째로 바꿀 때 1개 |
| 불량 블록용 예약 | 0개 | NOR에는 필요 없음 |
| 쓸 수 있는 블록 | 244개 | 248 − 4 |

### NAND에서는 두 가지가 커집니다

첫째는 헤더입니다. NAND는 page 단위로 쓰므로 헤더도 page를 차지합니다. page가 2 KB이고 블록이 128 KB라면, 한 page를 나눠 쓸 수 있는 부품(sub-page 쓰기)에서는 헤더 두 개가 한 page에 들어가 2 KB를 잃습니다. 나눠 쓸 수 없으면 page 두 개, 곧 4 KB를 잃습니다.

둘째는 불량 블록용 예약입니다. [`MTD_UBI_BEB_LIMIT`](https://github.com/torvalds/linux/blob/v6.12/drivers/mtd/ubi/Kconfig#L31-L58)의 기본값은 블록 1024개당 20개입니다. 중요한 것은 기준이 **파티션이 아니라 칩 전체**라는 점입니다. 불량이 모두 이 파티션에 몰리는 최악의 경우를 준비하기 때문입니다. 계산은 [`build.c`](https://github.com/u-boot/u-boot/blob/v2024.04/drivers/mtd/ubi/build.c#L602-L628)의 식을 따릅니다.

```python title="ubispace.py"
"""usage: python3 ubispace.py chip-MB partition-MB block-KB header-bytes bad-per-1024"""
import sys

chip, part, block, header, bad = (int(a) for a in sys.argv[1:])
chip_blocks, blocks = (mb * 1024 // block for mb in (chip, part))
leb = block * 1024 - header
reserve = -(-chip_blocks * bad // 1024)         # rounded up, from the whole chip
usable = blocks - 4 - reserve                   # 2 volume table + 1 wear + 1 atomic change
print(f"LEB {leb} bytes, {blocks} blocks, reserved 4 + {reserve}, usable {usable}")
print(f"{usable * leb} bytes, overhead {1 - usable * leb / (blocks * block * 1024):.1%}")
```

앞의 NOR를 넣어 측정값과 맞는지 먼저 확인합니다. 그다음 256 MB NAND를 통째로 쓸 때와 32 MB만 떼어 쓸 때를 비교합니다.

```text
$ python3 ubispace.py 32 31 128 128 0
LEB 130944 bytes, 248 blocks, reserved 4 + 0, usable 244
31950336 bytes, overhead 1.7%
$ python3 ubispace.py 256 256 128 2048 20
LEB 129024 bytes, 2048 blocks, reserved 4 + 40, usable 2004
258564096 bytes, overhead 3.7%
$ python3 ubispace.py 256 32 128 2048 20
LEB 129024 bytes, 256 blocks, reserved 4 + 40, usable 212
27353088 bytes, overhead 18.5%
```

첫 결과의 244개가 QEMU에서 잰 값과 같습니다. NAND의 두 결과는 계산한 값이고 부품에서 재지 않았습니다.

32 MB 파티션에서도 40개를 예약하므로 18.5%를 잃습니다. rootfs와 데이터를 작은 UBI 파티션 둘로 나누면 이 예약을 두 번 합니다. 그래서 NAND에서는 **UBI 파티션을 하나만 크게 만들고 그 안에서 볼륨으로 나눕니다.** 볼륨은 예약을 함께 씁니다. 부트로더처럼 BootROM이 직접 읽는 것만 UBI 밖에 둡니다. 남은 용량은 그 위의 파일 시스템이 또 조금 가져가므로, 이미지 크기에 딱 맞추지 않습니다.

## 배치를 정하는 순서

1. BootROM이 읽는 자리를 SoC와 보드 문서에서 찾습니다. 바꿀 수 없으므로 가장 먼저 놓습니다.
2. SPL이 읽는 자리와 환경 변수의 자리를 `.config`에서 찾아 그 뒤에 놓습니다. `flash.bin`이 커질 여유를 둡니다.
3. 첫 파티션을 마지막 고정 영역보다 뒤에 놓습니다.
4. raw flash라면 MTD 파티션의 합을 장치 크기와 비교하고, UBI의 몫을 뺀 용량에 이미지가 들어가는지 봅니다.
5. `rawmap.py`를 이미지 빌드의 마지막에 넣고, 종료 코드가 0이 아니면 빌드를 멈춥니다. `sgdisk -v`도 함께 돌린다면 종료 코드를 믿지 않습니다. 문제를 찾아도 0을 돌려주므로 출력에 `No problems found`가 있는지 검사합니다. GPT가 아예 없는 파일에도 같은 말을 하므로 `rawmap.py`를 대신하지는 못합니다.

이미 나간 제품에서 문제가 생겼다면 바뀐 자리의 첫 몇 바이트를 봅니다. 파티션 앞에 `bootdelay=` 같은 글자가 보이면 환경 변수가 덮은 것이고, GPT 항목 자리에 알 수 없는 값이 있으면 부트로더가 덮은 것입니다.

## 정리

- `sgdisk -v`의 "문제없음"은 파티션끼리의 이야기입니다. BootROM, SPL, 환경 변수의 자리는 따로 비교해야 합니다.
- i.MX8MM SD 카드에서 첫 파티션은 `0x401000` 뒤에 둡니다. 4 MB에서 시작하면 `saveenv`가 ext4의 슈퍼블록을 덮습니다.
- 부트로더가 GPT를 덮었다면 부트로더를 맞는 자리에 다시 쓴 뒤 GPT를 복구합니다.
- NAND의 불량 블록용 예약은 칩 전체 기준이라 작은 UBI 파티션일수록 손해가 큽니다. 볼륨으로 나눕니다.

## 다음 편

다음 편은 [Ch 29: Distro Boot 표준화](/blog/embedded/bootloader/chapter29-distro-boot)입니다. 여기서 자리를 정한 파티션 안에서 U-Boot가 커널과 설정 파일을 어떤 규칙으로 찾는지 봅니다.

## 관련 항목

- [Ch 10: 저장 장치 부팅](/blog/embedded/bootloader/chapter10-storage-boot) — 매체별 명령, `mmc partconf` 값, 쓰기 전 확인
- [Ch 13: env와 bootcmd](/blog/embedded/bootloader/chapter13-env-bootcmd) — 환경 변수의 저장 형식과 사본을 두는 방법
- [Ch 17: A/B 업데이트](/blog/embedded/bootloader/chapter17-ab-update) — 커널과 rootfs를 두 벌 두고, 새 버전이 실패하면 되돌아가는 방법
- [Ch 24: SPL·TPL 내부 해부](/blog/embedded/bootloader/chapter24-spl-deep) — SPL이 섹터 `0x300`의 FIT를 읽는 과정
- [BSP Ch 17: 이미지 패키징](/blog/embedded/bsp/chapter17-image-packaging) — 이 배치대로 이미지를 조립하고 카드에 구운 뒤 다시 확인하는 방법
- [Linux: UBI File System](https://docs.kernel.org/filesystems/ubifs.html) — UBI 볼륨 위에서 쓰는 파일 시스템
- [Linux MTD: UBI 문서](http://www.linux-mtd.infradead.org/doc/ubi.html) — 헤더와 예약 블록의 설계 이유
