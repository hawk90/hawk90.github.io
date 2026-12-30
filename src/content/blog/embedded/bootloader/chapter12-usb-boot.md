---
title: "U-Boot USB 부팅 — fastboot·UMS·USB host 메커니즘"
slug: "embedded/bootloader/chapter12-usb-boot"
date: 2026-05-09T09:12:00
description: "USB 케이블로 보드의 eMMC에 이미지를 쓸 때, PC에 보이는 장치로 부트 ROM과 U-Boot를 구별하고 fastboot가 큰 파일을 나눠 쓰는 과정을 따라갑니다. OKAY가 나왔는데 내용이 다른 경우도 재현합니다."
series: "Bootloader Internals"
seriesOrder: 12
tags: [embedded, bootloader, u-boot, usb, fastboot]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **USB 케이블을 꽂으면 먼저 반대편에 누가 있는지부터 확인합니다.** 부트 ROM인지, U-Boot의 fastboot인지에 따라 쓸 수 있는 도구가 다릅니다. fastboot로 쓴 뒤에는 `OKAY`만 믿지 않습니다. 보낸 파일이 sparse 형식이면 "신경 쓰지 않음"으로 표시된 곳에 옛 데이터가 그대로 남습니다.

## 어떤 문제를 푸는가

i.MX 8M Plus 보드의 eMMC에 새 rootfs를 써야 합니다. NXP의 평가 보드(`imx8mp_evk`)와 같은 설정을 쓰지만 SD 카드 자리는 없고, PC와는 USB 케이블과 시리얼 콘솔로만 이어져 있습니다. 동료가 `fastboot flash rootfs rootfs.img`를 치면 된다고 알려 주었습니다. 그런데 두 번 막힙니다.

1. `fastboot devices`에 아무것도 나오지 않습니다. **보드가 죽은 걸까요, 모드가 다른 걸까요?**
2. 보드를 fastboot 모드로 만들자 쓰기가 `OKAY`로 끝났습니다. 그런데 파티션의 체크섬이 받은 원본과 다릅니다. **잘못 쓴 걸까요?**

기준은 U-Boot v2024.04입니다. 실제 보드 없이 얻은 결과이며, `getvar`와 `stage`는 QEMU에서 실행한 U-Boot와, 쓰기는 PC에서 도는 가짜 보드와 주고받았습니다. 가짜 보드의 스크립트는 글 끝에 있어 `fastboot`와 Python만 있으면 따라 할 수 있습니다.

## 케이블 반대편에 누가 있나

![U-Boot가 실행되기 전에는 Boot ROM의 USB 다운로드 모드가 있고, 실행된 뒤에는 보드가 USB 메모리를 읽는 host이거나 PC에 연결되는 gadget으로 Fastboot, DFU, UMS 가운데 하나를 제공한다](/images/blog/bootloader/diagrams/ch12-usb-boot-modes.svg)

USB는 한쪽이 host(PC처럼 묻는 쪽), 다른 쪽이 device(대답하는 쪽)입니다. PC에 연결할 때 보드는 device이고, U-Boot에서는 이것을 gadget이라고 부릅니다. PC에서 `lsusb`를 치면 지금 누가 대답하는지 보입니다. `imx8mp_evk`의 값은 다음과 같습니다.

| PC에 보이는 것 | 상대 | 할 수 있는 일 |
|---|---|---|
| `1fc9:0146`(`SE Blank 865`) | 부트 ROM. U-Boot는 아직 없음 | NXP의 `uuu`로 U-Boot를 RAM에 올림 |
| `0525:a4a5` | U-Boot의 gadget | 실행 중인 명령에 따라 fastboot, DFU, UMS |
| 새로 생긴 장치 없음 | 아무도 대답하지 않음 | 아래의 순서로 확인 |

ROM의 번호는 [`uuu`의 장치 목록](https://github.com/nxp-imx/mfgtools/blob/uuu_1.5.201/libuuu/config.cpp#L53)(같은 칩을 쓰는 [DH electronics 보드의 기록](https://github.com/dh-electronics/meta-dhsom-imx-bsp/blob/51591849bcc1131cc9fcc1c33348ccce391dbf96/doc/imx8mp-dhcom-pdk2.md)에도 나옵니다)에, U-Boot의 번호는 [`imx8mp_evk_defconfig`](https://github.com/u-boot/u-boot/blob/v2024.04/configs/imx8mp_evk_defconfig)의 `CONFIG_USB_GADGET_VENDOR_NUM`과 `PRODUCT_NUM`에 있습니다. 다른 보드라면 이 두 자리에서 찾습니다.

**번호가 `0525:a4a5`여도 fastboot라는 뜻은 아닙니다.** U-Boot는 세 기능에 [같은 번호](https://github.com/u-boot/u-boot/blob/v2024.04/drivers/usb/gadget/g_dnl.c#L65-L66)를 씁니다. `fastboot devices`에 나오면 fastboot이고, PC에 디스크가 생기면 UMS입니다. 보드의 콘솔에 마지막으로 친 명령을 보는 것이 가장 빠릅니다.

아무것도 보이지 않을 때는 이 순서로 봅니다.

1. **케이블을 꽂은 포트가 맞습니까?** 이 보드의 USB 두 개 가운데 하나는 device tree에서 [`peripheral`](https://github.com/u-boot/u-boot/blob/v2024.04/arch/arm/dts/imx8mp-evk-u-boot.dtsi#L108-L111), 다른 하나는 [`host`](https://github.com/u-boot/u-boot/blob/v2024.04/arch/arm/dts/imx8mp-evk.dts#L412-L417)로 정해져 있습니다. host 쪽에 PC를 꽂으면 U-Boot가 살아 있어도 PC에는 보이지 않습니다. 충전 전용 케이블도 같은 증상입니다.
2. **U-Boot 프롬프트가 있습니까?** 있다면 보드는 정상이고 모드만 다릅니다. `fastboot usb 0`을 칩니다. 프롬프트가 떴다고 저절로 fastboot가 되지는 않습니다.
3. **콘솔에도 아무것도 없습니까?** 그렇다면 ROM으로 내려갑니다. 부트 핀을 칩 문서의 serial download 값으로 바꾸고 전원을 다시 넣으면 `1fc9:0146`이 보여야 합니다. 이때 `uuu -v flash.bin`으로 U-Boot를 RAM에 올린 뒤 2번으로 갑니다.

ROM의 다운로드 모드는 eMMC의 U-Boot까지 지웠을 때 남는 마지막 길입니다. **eMMC에 쓰기 전에 이 모드로 한 번 들어가 봅니다.** 부트 핀을 바꿀 수 없는 양산 보드라면 여기서 미리 알게 됩니다. ROM이 이미지를 찾는 순서는 [Ch 23](/blog/embedded/bootloader/chapter23-bootrom-efuse-otp)에 있습니다.

> ⚠️ 여기부터 나오는 `fastboot flash`와 UMS로 하는 `dd`는 대상의 내용을 바로 덮어쓰며 되돌릴 수 없습니다. 파티션의 이름과 크기를 확인하고, 필요한 데이터는 먼저 복사해 둡니다. UMS에서는 `dd`의 대상을 틀리면 PC의 디스크가 지워집니다. `ums`를 실행하기 전과 후에 `lsblk`를 쳐서 새로 생긴 디스크만 씁니다.

## 쓰기 전에 보드에게 묻기

`fastboot`는 PC가 짧은 명령을 보내고 보드가 `OKAY`, `FAIL`, `DATA`로 답하는 프로토콜입니다. 읽기만 하는 `getvar`로 먼저 묻습니다. 아래는 QEMU의 U-Boot(`qemu_arm64_defconfig`에 `CONFIG_UDP_FUNCTION_FASTBOOT`를 더함)를 `fastboot udp`로 기다리게 하고 얻은 답입니다. QEMU에는 USB gadget이 없어 UDP로 이었습니다. U-Boot 프롬프트에서 `setenv autoload no`, `dhcp`, `fastboot udp`를 차례로 치면 `Listening for fastboot command on 10.0.2.15`가 나오고, QEMU의 UDP 5554번 포트를 PC로 넘겨 두면 아래 명령이 닿습니다. 답을 만드는 [코드](https://github.com/u-boot/u-boot/blob/v2024.04/drivers/fastboot/fb_getvar.c)는 USB일 때와 같습니다.

```text
$ fastboot -s udp:127.0.0.1 getvar product
product: qemu-arm
$ fastboot -s udp:127.0.0.1 getvar max-download-size
max-download-size: 0x07000000
$ fastboot -s udp:127.0.0.1 getvar serialno
getvar:serialno                                    FAILED (remote: 'Value not set')
```

| 변수 | 값이 오는 곳 | 쓰기 전에 보는 이유 |
|---|---|---|
| `product` | 환경 변수 `board` | 다른 보드에 쓰는 실수를 막음 |
| `max-download-size` | `CONFIG_FASTBOOT_BUF_SIZE` | 한 번에 받을 수 있는 크기 |
| `serialno` | 환경 변수 `serial#` | 한 PC에 여러 대를 꽂았을 때 구별. 비어 있으면 `FAIL` |
| `partition-size:rootfs` | eMMC의 파티션 표 | 이름이 맞는지, 이미지가 들어가는지 |

마지막 줄은 eMMC 쓰기 기능을 켠 빌드에만 있습니다. QEMU 빌드에는 없어 실행하지 않았습니다. 스크립트로 검사할 때는 종료 코드만 보지 않습니다. `fastboot` 37.0.1에서는 `getvar`가 `FAIL`을 받아도 종료 코드가 0이었습니다. 출력된 값을 비교합니다.

## 큰 파일은 조각으로 나뉩니다

보드는 받은 데이터를 RAM의 버퍼에 다 받은 다음에 eMMC에 씁니다. 이미지가 버퍼보다 크면 어떻게 될까요? 버퍼가 16 MB, `rootfs` 파티션이 64 MB인 가짜 보드에 48 MB짜리 이미지를 보냅니다. 이미지는 앞 20 MB와 40 MB 지점의 4 MB에만 데이터가 있고 나머지는 0입니다. 파티션에는 미리 `OLD!`를 가득 채웠습니다.

```bash
python3 mkimg.py                               # new.img, new.simg, part.bin
python3 fakeboard.py part.bin 0x1000000        # keep it running, use another terminal
```

```bash
fastboot -s tcp:127.0.0.1 flash rootfs new.img
head -c 50331648 part.bin | cmp - new.img && echo same
```

```text
Fetching super (offset=0, size=100000)             FAILED (...'unrecognized command')
Failed to fetch first 1048576 bytes of super partition
Invalid sparse file format at header magic
Sending sparse 'rootfs' 1/2 (16380 KB)             OKAY [  0.009s]
Writing 'rootfs'                                   OKAY [  0.004s]
Sending sparse 'rootfs' 2/2 (8196 KB)              OKAY [  0.004s]
Writing 'rootfs'                                   OKAY [  0.010s]
Finished. Total time: 0.055s
same
```

첫 줄의 괄호 안은 줄였습니다. 앞의 세 줄은 실패가 아닙니다. Android 기기에만 있는 `super` 파티션을 물어보고, 파일이 sparse 형식인지 확인해 본 흔적입니다. 시간은 PC 안에서 잰 것이라 실제 보드의 속도와 관계가 없습니다.

같은 때 가짜 보드는 이렇게 받았습니다.

```text
...
download:00fff034
flash:rootfs
  sparse: data 16380 KB, fill 0 KB, skipped 32772 KB
download:00801060
flash:rootfs
  sparse: data 8196 KB, fill 24576 KB, skipped 16380 KB
```

`fastboot`는 `max-download-size`를 물어본 뒤 이미지를 **sparse 형식**의 조각 두 개로 바꿔 보냈습니다. sparse는 이미지를 세 종류의 구간으로 적는 형식입니다.

| 구간 | 파일에 담긴 것 | 보드가 하는 일 |
|---|---|---|
| data | 내용 그대로 | 그대로 씀 |
| fill | 4바이트 값 하나 | 그 값으로 구간을 채워 씀 |
| skip(don't care) | 길이만 | **건너뜀. 아무것도 쓰지 않음** |

48 MB를 보내는 데 24 MB만 전송한 것은 0으로 찬 24 MB가 fill이 되었기 때문입니다. 첫 조각의 skip은 "다음 조각이 쓸 자리"라는 뜻입니다. 두 조각을 다 쓰면 원본과 같아집니다.

버퍼가 커지면 조각 수가 줄 뿐 결과는 같습니다. 그러니 `max-download-size`가 이미지보다 작다고 걱정하지 않아도 됩니다. 이 분할은 `flash`에만 있습니다. 파일을 RAM에 올리기만 하는 `stage`로 같은 파일을 보내면 보드가 거절합니다.

```text
Sending 'new.img' (49152 KB)                       FAILED (remote: '03000000')
fastboot: error: Command failed
```

괄호 안의 `03000000`은 오류 번호가 아니라 PC가 보내려던 크기(48 MB)입니다. U-Boot는 버퍼보다 큰 요청을 [그 숫자를 돌려주며](https://github.com/u-boot/u-boot/blob/v2024.04/drivers/fastboot/fb_command.c) 거절합니다.

## `OKAY`인데 체크섬이 다릅니다

이번에는 같은 내용을 처음부터 sparse 파일로 만들어 둔 `new.simg`를 씁니다. 빌드 시스템이 배포하는 이미지가 이런 형식일 때가 많습니다. 파티션은 다시 `OLD!`로 채웠습니다.

```bash
python3 mkimg.py                               # refill part.bin
fastboot -s tcp:127.0.0.1 flash rootfs new.simg
head -c 50331648 part.bin | cmp - new.img
xxd -s 20971520 -l 16 part.bin
```

```text
...
Writing 'rootfs'                                   OKAY [  0.002s]
Finished. Total time: 0.016s
stdin new.img differ: char 20971521, line 81664
01400000: 4f4c 4421 4f4c 4421 4f4c 4421 4f4c 4421  OLD!OLD!OLD!OLD!
```

`line` 뒤의 숫자는 실행할 때마다 다릅니다. 모든 단계가 `OKAY`인데 20 MB 지점부터 옛 데이터가 남아 있습니다. 이 파일은 빈 구간을 fill이 아니라 skip으로 적었기 때문입니다. 원본 이미지를 바로 보낸 앞의 경우와 달리, 보드는 그 자리에 아무것도 쓰지 않습니다. v2024.04의 [`write_sparse_image()`](https://github.com/u-boot/u-boot/blob/v2024.04/lib/image-sparse.c)를 PC에서 컴파일해 같은 조각을 넣어도 파티션의 내용이 바이트 단위로 같았습니다.

**이것이 문제인지는 그 구간을 누가 읽느냐에 달려 있습니다.**

| 경우 | 문제가 되나 | 할 일 |
|---|---|---|
| 파일 시스템이 쓰지 않는 빈 블록 | 아니요. 읽지 않는 자리 | 그대로 둠 |
| 0이어야 하는 구간을 도구가 skip으로 적음 | 예. 0 대신 옛 데이터를 읽음 | 이미지를 다시 만듦 |
| 파티션 전체의 해시를 비교하거나 dm-verity로 검사 | 예. 내용이 맞아도 해시가 다름 | 풀어낸 원본 이미지를 보냄 |

그러니 처음의 보드에서 보낸 파일이 sparse였다면 쓰기가 잘못된 것이 아닐 수 있습니다. 확인하려면 원본으로 풀어 다시 보냅니다.

```bash
simg2img rootfs.img rootfs.raw
fastboot flash rootfs rootfs.raw
```

원본을 보내면 0이 fill로 전송되어 덮어씁니다. 그래도 체크섬이 다르면 그때는 전송이나 eMMC를 의심합니다. 체크섬은 파티션 전체가 아니라 **이미지 길이만큼만** 계산해야 합니다. 보드의 Linux에서는 다음과 같습니다.

```bash
# 48 = image size in MB, use the real partition name of your board
dd if=/dev/disk/by-partlabel/rootfs bs=1M count=48 | sha256sum
```

먼저 `fastboot erase`를 하는 것은 확실한 방법이 아닙니다. 지운 eMMC가 0으로 읽히는지 1로 읽히는지는 칩마다 다르고, [Linux도 칩에게 물어봅니다](https://github.com/torvalds/linux/blob/v6.12/drivers/mmc/core/mmc.c#L580-L583). 파일이 sparse인지 알아보고 푸는 방법, 구멍에 옛 데이터가 남아도 되는 조건은 [BSP Ch 17](/blog/embedded/bsp/chapter17-image-packaging#쓰던-카드에서는-옛-데이터가-남습니다)에서 다룹니다.

데이터가 파티션 밖으로 나가는 이미지는 원본이든 sparse든 거절됩니다. 다만 나눠 보낸 경우에는 앞 조각이 이미 쓰인 다음에 거절될 수 있습니다. 실패한 파티션으로 부팅하지 않습니다.

## 버퍼는 어디에 두나

보드를 새로 포팅한다면 버퍼의 자리도 정해야 합니다. QEMU에서 버퍼를 `0x50000000`에 두고 64 KB 파일을 `fastboot stage`로 보낸 뒤 보드에서 확인했습니다.

```text
=> crc32 0x50000000 0x10000
crc32 for 50000000 ... 5000ffff ==> 3e6034f5
```

PC에서 계산한 CRC32도 `3e6034f5`였습니다. 받은 데이터가 `CONFIG_FASTBOOT_BUF_ADDR`에 그대로 놓인다는 뜻입니다. U-Boot는 이 범위가 비어 있는지 검사하지 않습니다. `BUF_ADDR + BUF_SIZE`가 [Ch 8](/blog/embedded/bootloader/chapter08-board-init#새-자리는-어떻게-정해지나)에서 본 `bdinfo`의 `sp start`보다 아래에 있어야 합니다. 스택은 그 주소에서 더 아래로 자라므로 여유도 둡니다. `imx8mp_evk`는 `0x42800000`부터 512 MB(`0x20000000`)를 씁니다. 같은 칩이라도 RAM이 더 작은 보드에 이 값을 복사하면 넘칠 수 있습니다.

## fastboot 말고 다른 방법

| 방법 | 보드에서 치는 명령 | 맞는 상황 | 조심할 것 |
|---|---|---|---|
| fastboot | `fastboot usb 0` | 파티션 하나를 바꿈. 자동화 | 파티션 이름을 틀리면 다른 곳을 덮음 |
| UMS(USB Mass Storage) | `ums 0 mmc 2` | eMMC를 PC의 디스크처럼 열어 파일을 꺼내거나 `dd`로 씀 | PC에서 먼저 꺼내기(eject) |
| DFU(Device Firmware Upgrade) | `dfu 0 mmc 2` | 정해 둔 자리에만 쓰게 함. 표준 USB 규격 | `dfu_alt_info`에 자리를 미리 적어야 함 |
| USB 메모리 | `usb start`, `load usb 0:1 ...` | PC 없이 현장에서 | 보드의 host 포트를 씀 |

- `mmc 2`는 `imx8mp_evk`의 eMMC 번호입니다. 다른 보드에서는 `mmc list`로 확인합니다.
- **UMS를 끝낼 때는 PC의 꺼내기가 먼저, 보드의 Ctrl+C가 나중입니다.** 순서를 바꾸면 PC가 아직 쓰지 않고 들고 있던 데이터가 사라집니다.
- UMS는 `CONFIG_CMD_USB_MASS_STORAGE`, DFU는 `CONFIG_CMD_DFU`가 켜져 있어야 합니다. `imx8mp_evk`의 기본 설정에는 UMS만 있습니다. DFU의 문법은 [공식 문서](https://github.com/u-boot/u-boot/blob/v2024.04/doc/usage/dfu.rst)에 있습니다.

USB 메모리를 꽂으면 [Ch 10](/blog/embedded/bootloader/chapter10-storage-boot)의 저장 장치와 같은 방법으로 읽습니다. QEMU에서 실행한 결과입니다.

```text
=> usb start
=> usb storage
  Device 0: Vendor: QEMU     Rev: 2.5+ Prod: QEMU HARDDISK
            Type: Hard Disk
            Capacity: 64.0 MB = 0.0 GB (131072 x 512)
=> load usb 0:1 ${kernel_addr_r} /boot/hello.txt
35 bytes read in 3 ms (10.7 KiB/s)
```

`usb start`가 아무 말도 하지 않은 것은 부팅 중에 이미 시작했기 때문입니다. QEMU용 보드 코드는 USB 키보드를 콘솔로 쓰려고 `board_late_init()`에서 [USB를 켭니다](https://github.com/u-boot/u-boot/blob/v2024.04/board/emulation/qemu-arm/qemu-arm.c#L118-L120). 메모리를 나중에 꽂았다면 `usb reset`으로 다시 찾습니다. 부팅하려면 `hello.txt` 대신 커널과 DTB를 같은 `load usb 0:1` 명령으로 서로 다른 주소에 올리고 `booti`로 넘깁니다. 주소를 정하는 방법은 [Ch 19](/blog/embedded/bootloader/chapter19-kernel-handoff)에 있습니다.

## 증상으로 찾기

| 증상 | 의심할 것 | 확인 |
|---|---|---|
| `lsusb`에 새 장치가 없음 | 포트, 케이블, 모드 | `peripheral` 포트인지. 콘솔에 프롬프트가 있는지 |
| `lsusb`에는 있는데 `fastboot devices`가 빔 | 상대가 ROM이거나 UMS | USB 번호와 콘솔의 마지막 명령 |
| `fastboot devices`가 `no permissions`라고 함 | PC의 USB 장치 권한 | udev 규칙. 급하면 `sudo` |
| `FAILED (remote: '03000000')`처럼 숫자만 나옴 | `stage`한 파일이 버퍼보다 큼 | `getvar max-download-size` |
| `Request would exceed partition size!`, `too large for partition` | 이미지가 파티션보다 큼 | `getvar partition-size:rootfs` |
| `OKAY`인데 체크섬이 다름 | sparse의 skip 구간. 비교한 길이 | 원본으로 풀어 다시 보냄 |
| 큰 이미지를 받는 도중 보드가 멈춤 | 버퍼가 U-Boot와 겹침 | `bdinfo`의 `sp start`와 버퍼의 끝 |

## 정리

- `lsusb`의 번호로 ROM과 U-Boot를 구별합니다. U-Boot의 세 기능은 번호가 같으므로 콘솔에서 확인합니다.
- eMMC에 쓰기 전에 ROM의 다운로드 모드로 들어갈 수 있는지 먼저 시험합니다.
- `fastboot flash`는 버퍼보다 큰 이미지를 알아서 나눕니다. `stage`는 나누지 않습니다.
- 이미 sparse인 파일을 쓰면 skip 구간에 옛 데이터가 남습니다. 내용을 해시로 검사할 이미지는 원본으로 보냅니다.

## 다음 편

[Ch 13: 환경 변수와 bootcmd](/blog/embedded/bootloader/chapter13-env-bootcmd)에서는 지금까지 손으로 친 명령을 부팅할 때 저절로 실행하게 합니다.

## 부록: 가짜 보드

두 파일을 빈 디렉터리에 두고 실행합니다. `fastboot`는 [Android platform-tools](https://developer.android.com/tools/releases/platform-tools)에 들어 있습니다. 5554번 포트를 쓰므로 Android 에뮬레이터가 켜져 있으면 끕니다. 파티션 표, 전송 속도, eMMC의 오류는 흉내 내지 않습니다.

<details>
<summary>mkimg.py와 fakeboard.py</summary>

```python title="mkimg.py"
#!/usr/bin/env python3
"""Make test files: new.img, the same image as new.simg, and an old partition."""
import os
import struct

MB = 1 << 20
BLK = 4096
data = [(0, 20), (40, 4)]            # (offset, length) in MB, the rest is zero

with open("new.img", "wb") as f:
    f.truncate(48 * MB)
    for at, n in data:
        f.seek(at * MB)
        f.write(os.urandom(n * MB))

img = open("new.img", "rb").read()
chunks, at = [], 0
for start, n in data + [(48, 0)]:
    if start * MB > at:              # unused area: "don't care"
        chunks.append(struct.pack("<HHII", 0xCAC3, 0, (start * MB - at) // BLK, 12))
    if n:
        body = img[start * MB:(start + n) * MB]
        chunks.append(struct.pack("<HHII", 0xCAC1, 0, len(body) // BLK,
                                  12 + len(body)) + body)
    at = (start + n) * MB
with open("new.simg", "wb") as f:
    f.write(struct.pack("<IHHHHIIII", 0xED26FF3A, 1, 0, 28, 12, BLK,
                        len(img) // BLK, len(chunks), 0))
    f.writelines(chunks)

with open("part.bin", "wb") as f:    # 64 MB partition full of old data
    f.write(b"OLD!" * (16 * MB))
```

```python title="fakeboard.py"
#!/usr/bin/env python3
"""Pretend to be a board in U-Boot fastboot mode, over TCP.
usage: python3 fakeboard.py PARTITION_FILE BUFFER_SIZE
The file stands for one eMMC partition named "rootfs"."""
import os
import socket
import struct
import sys

path, bufsize = sys.argv[1], int(sys.argv[2], 0)
disk = open(path, "r+b")
size = os.path.getsize(path)
RAW, FILL, SKIP, CRC = 0xCAC1, 0xCAC2, 0xCAC3, 0xCAC4


def write_sparse(img):
    """Same decisions as write_sparse_image() in lib/image-sparse.c."""
    _, _, _, hdr, chdr, blk, _, nchunks, _ = struct.unpack_from("<IHHHHIIII", img)
    pos, at, done = hdr, 0, {RAW: 0, FILL: 0, SKIP: 0}
    for _ in range(nchunks):
        kind, _, blocks, _ = struct.unpack_from("<HHII", img, pos)
        pos += chdr
        n = blocks * blk
        if kind in (RAW, FILL) and at + n > size:
            return "FAILRequest would exceed partition size!"
        disk.seek(at)
        if kind == RAW:
            disk.write(img[pos:pos + n])
            pos += n
        elif kind == FILL:
            disk.write(img[pos:pos + 4] * (n // 4))
            pos += 4
        elif kind == CRC:
            pos += 4
            continue
        elif kind != SKIP:
            return "FAILUnknown chunk type"
        done[kind] += n          # SKIP moves on without writing
        at += n
    print("  sparse: data %d KB, fill %d KB, skipped %d KB"
          % tuple(done[k] // 1024 for k in (RAW, FILL, SKIP)), flush=True)
    return "OKAY"


def flash(img):
    if img[:4] == b"\x3a\xff\x26\xed":
        reply = write_sparse(img)
    elif len(img) > size:
        reply = "FAILtoo large for partition"
    else:
        disk.seek(0)
        disk.write(img)
        reply = "OKAY"
    disk.flush()
    return reply


def serve(conn):
    def take(n):
        data = bytearray()
        while len(data) < n:
            part = conn.recv(min(n - len(data), 1 << 20))
            if not part:
                raise EOFError
            data += part
        return bytes(data)

    def message():
        return take(struct.unpack(">Q", take(8))[0])

    def send(text):
        conn.sendall(struct.pack(">Q", len(text)) + text.encode())

    take(4)
    conn.sendall(b"FB01")
    known = {"max-download-size": "0x%08x" % bufsize, "version": "0.4",
             "product": "fake", "current-slot": "a", "is-userspace": "no",
             "has-slot:rootfs": "no", "partition-size:rootfs": "0x%016x" % size}
    buffer = b""
    while True:
        cmd = message().decode()
        if cmd.startswith("getvar:"):
            value = known.get(cmd[7:])
            send("OKAY" + value if value else "FAILVariable not implemented")
            continue
        print(cmd, flush=True)
        if cmd.startswith("download:"):
            want = int(cmd[9:], 16)
            if want > bufsize:
                send("FAIL" + cmd[9:])
                continue
            send("DATA" + cmd[9:])
            data = b""
            while len(data) < want:
                data += message()
            buffer = data
            send("OKAY")
        elif cmd == "flash:rootfs":
            send(flash(buffer))
        else:
            send("FAILunrecognized command")


server = socket.create_server(("127.0.0.1", 5554))
while True:
    conn, _ = server.accept()
    try:
        serve(conn)
    except EOFError:
        conn.close()
```

</details>

## 근거 자료

- U-Boot v2024.04 [`lib/image-sparse.c`](https://github.com/u-boot/u-boot/blob/v2024.04/lib/image-sparse.c), [`drivers/fastboot/fb_mmc.c`](https://github.com/u-boot/u-boot/blob/v2024.04/drivers/fastboot/fb_mmc.c), [Fastboot 문서](https://github.com/u-boot/u-boot/blob/v2024.04/doc/android/fastboot.rst)
- AOSP [`fastboot.cpp`](https://android.googlesource.com/platform/system/core/+/a3b721a32242006b59cb12bd62c9133632af3a2d/fastboot/fastboot.cpp): `max-download-size`로 조각을 나누는 부분
- 실행 환경: QEMU 11.1.3과 `fastboot` 37.0.1(`getvar`, 64 KB `stage`), `fastboot` 37.0.3과 Python 3(가짜 보드)

## 관련 항목

- [Ch 28: Flash Layout 설계](/blog/embedded/bootloader/chapter28-flash-layout) — 파티션의 자리와 크기를 정하는 방법
- [Ch 11: 네트워크 부팅](/blog/embedded/bootloader/chapter11-network-boot) — USB 대신 네트워크로 이미지를 올릴 때
- [BSP Ch 17: 이미지 패키징](/blog/embedded/bsp/chapter17-image-packaging) — 카드에 쓰는 이미지를 만들고 검사하는 방법
