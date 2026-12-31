---
title: "임베디드 Bootloader 체인 — BootROM·SPL·U-Boot·Kernel·Secure Boot"
slug: "embedded/modern-recipes/part3-12-bootloader-chain"
date: 2026-04-12T09:34:00
description: "파티션을 만들고 나서 부팅하지 않는 i.MX8M Mini 보드로 BootROM·SPL·U-Boot가 SD 카드의 어디에서 다음 단계를 찾는지 따라가고, 마지막 콘솔 줄로 확인할 위치를 고릅니다. FIT 서명, secure boot, A/B 업데이트의 역할도 정리합니다."
series: "Modern Embedded Recipes"
seriesOrder: 34
tags: [recipes, bootloader, u-boot, secure-boot, spl]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **부팅의 각 단계는 저장 장치의 정해진 위치에서 다음 단계를 읽습니다.** 보드가 부팅 도중 멈추면 마지막으로 나온 줄로 단계를 정하고, 그 단계가 읽으려던 위치의 내용을 확인합니다.

## 어떤 상황에서 쓰나

NXP i.MX8M Mini EVK(이하 i.MX8MM)를 SD 카드로 부팅하려고 합니다. U-Boot 문서대로 카드에 `flash.bin`을 썼고 보드가 켜졌습니다. 그다음 kernel을 넣으려고 같은 카드에 파티션을 만들고 포맷했더니 더는 부팅하지 않습니다. `flash.bin`이 있는 자리는 건드린 적이 없고 파티션 도구도 문제가 없다고 합니다.

무엇이 깨졌는지 알려면 단계마다 카드의 어디를 읽는지 알아야 합니다. 이 글은 이 카드를 따라가며 위치를 계산하고, 덮인 부분을 찾아냅니다. 뒤에서는 같은 순서 위에 놓이는 FIT 서명, secure boot, A/B 업데이트가 각각 무엇을 막아 주는지 봅니다. 소스는 U-Boot v2024.04입니다. 같은 보드를 다루는 [7-01](/blog/embedded/modern-recipes/part7-01-linux-boot-flow)과 [7-02](/blog/embedded/modern-recipes/part7-02-uboot-usage)는 v2025.04라 줄 번호가 다릅니다. 1 KB는 1,024 byte입니다.

## 각 단계는 다음 단계를 어디서 읽나

![BootROM은 SD 카드의 33 KB에서 SPL을, SPL은 384 KB에서 BL31과 U-Boot가 든 u-boot.itb를, U-Boot는 첫 파티션에서 kernel과 DTB를 읽는다. 환경 변수는 4 MB에 있다.](/images/blog/modern-recipes/diagrams/part1-05-bootloader-chain.svg)

부팅이 여러 단계로 나뉘는 이유는 처음에 DRAM을 쓸 수 없기 때문입니다. DRAM은 보드에 달린 부품에 맞게 컨트롤러를 설정하고 신호 타이밍을 맞춘 뒤에야 읽고 쓸 수 있습니다. 전원이 들어온 직후에는 칩 안의 작은 메모리만 쓸 수 있어서 U-Boot 전체를 올릴 수 없습니다. 그래서 작은 프로그램이 먼저 DRAM을 켜고 큰 프로그램을 읽습니다.

| 단계 | 하는 일 | 다음 단계를 읽는 곳 |
| --- | --- | --- |
| BootROM | 부팅할 장치를 고르고 SPL을 칩 안 메모리에 올림 | SD 카드의 33 KB |
| SPL(Secondary Program Loader) | DRAM을 켜고 `u-boot.itb`를 읽음 | 섹터 0x300 |
| TF-A(Trusted Firmware-A) BL31 | 가장 높은 권한(EL3)에 남아 전원 관리 같은 요청을 처리 | 읽지 않음. SPL이 함께 올린 U-Boot로 넘어감 |
| U-Boot | kernel과 DTB(Device Tree Blob)를 읽고 실행 | 명령과 환경 변수가 정한 파티션 |
| Linux kernel | 드라이버를 올리고 root 파일시스템의 init을 실행 | `root=`가 가리키는 장치 |

BootROM과 SPL이 읽는 두 위치는 파일 이름이 아니라 숫자입니다. 파일시스템도 파티션 표도 보지 않습니다.

### BootROM: 칩이 정한 위치

BootROM은 칩을 만들 때 넣은 코드라 고칠 수 없습니다. 보드의 스위치나 칩 안의 fuse(한 번만 쓸 수 있는 비트)로 부팅 장치를 고르고, 그 장치의 정해진 위치를 읽습니다. 위치는 칩마다 다르며 U-Boot의 보드 문서에 `dd` 명령으로 적혀 있습니다.

| SoC | U-Boot 문서 | 쓰는 위치 |
| --- | --- | --- |
| i.MX8MM EVK | `doc/board/nxp/imx8mm_evk.rst:51` | `flash.bin`을 33 KB에 |
| i.MX8QXP MEK | `doc/board/nxp/imx8qxp_mek.rst` | `flash.bin`을 32 KB에 |
| i.MX6 SabreSD | `doc/board/nxp/mx6sabresd.rst` | `SPL`을 1 KB에, `u-boot-dtb.img`를 69 KB에 |
| Allwinner | `doc/board/allwinner/sunxi.rst` | 8 KB에. H3 이후 칩은 128 KB도 확인 |

### SPL: 빌드 설정이 정한 위치

SPL은 칩 안 메모리에 들어가야 하므로 크기가 제한됩니다. U-Boot의 `CONFIG_SPL_MAX_SIZE` 기본값은 i.MX8MM이 0x27000(156 KB), 칩 안 메모리가 작은 Allwinner 칩 상당수가 0x7FA0(32 KB보다 조금 작음)입니다(`common/spl/Kconfig:77`).

보드 코드의 순서를 보면 SPL의 역할이 드러납니다. `board/freescale/imx8mm_evk/spl.c`의 `board_init_f()`에서 오류 처리와 clock 장치 조회를 뺐습니다. 볼 곳은 콘솔이 켜지는 위치입니다.

```c
void board_init_f(ulong dummy)
{
	arch_cpu_init();
	init_uart_clk(1);
	timer_init();
	memset(__bss_start, 0, __bss_end - __bss_start);   /* clear BSS */
	spl_early_init();                                   /* driver model, DT */
	preloader_console_init();                           /* first console output */
	enable_tzc380();
	power_init_board();                                 /* PMIC */
	spl_dram_init();                                    /* DRAM works from here */
	board_init_r(NULL, 0);                              /* load the next stage */
}
```

`preloader_console_init()`보다 앞에서 멈추면 아무 글자도 나오지 않습니다. `board_init_r()`는 부팅 장치마다 `Trying to boot from MMC1` 같은 줄을 찍고 섹터 0x300을 읽습니다. 이 값은 `imx8mm_evk_defconfig`의 `CONFIG_SYS_MMCSD_RAW_MODE_U_BOOT_SECTOR`입니다.

두 위치는 서로 맞아야 합니다. `flash.bin` 안에서 `u-boot.itb`는 0x57C00에 놓이므로(`arch/arm/dts/imx8mm-u-boot.dtsi`) 카드에서의 위치는 다음과 같습니다.

```text
33 KB           0x08400
+ flash.bin 안  0x57C00
= 카드의 위치   0x60000   (384 KB)
/ 512 byte      0x300     (SPL이 읽는 섹터)
```

`flash.bin`을 33 KB가 아닌 곳에 쓰면 BootROM부터 실패합니다. SPL과 `u-boot.itb`를 따로 쓰면서 0x57C00에 33 KB를 더하지 않으면 SPL까지만 실행됩니다.

## 멈춘 카드에서 덮인 곳 찾기

이제 카드로 돌아갑니다. `flash.bin`의 끝이 어디인지 계산해 봅니다. [Bootloader 2장](/blog/embedded/bootloader/chapter02-u-boot-position)의 빌드에서 이 파일은 1,085,600 byte입니다. BL31을 넣지 않은 빌드이므로 실제로 부팅하는 파일은 이보다 큽니다.

```text
flash.bin 끝 = 33 x 1,024 + 1,085,600 = 1,119,392 byte
1 MB         =                          1,048,576 byte
```

`flash.bin`은 1 MB를 70,816 byte 넘어갑니다. 그런데 파티션 도구는 시작 위치를 정해 주지 않으면 보통 1 MB, 곧 섹터 2048에서 첫 파티션을 시작합니다. util-linux v2.40의 fdisk도 기본값이 1 MB입니다(`libfdisk/src/alignment.c`).

카드 대신 64 MB 파일로 같은 순서를 실행해 봤습니다. `flash.bin`은 크기와 `u-boot.itb`의 처음 4 byte만 위 빌드와 같게 만들고 나머지는 임의의 값으로 채운 파일입니다. 보드용 빌드가 없어도 다음 두 줄로 만들 수 있습니다.

```bash
head -c 1085600 /dev/urandom > flash.bin
printf '\320\015\376\355' | dd of=flash.bin bs=1 seek=$((0x57C00)) conv=notrunc
```

네 숫자는 `d0 0d fe ed`를 8진수로 적은 것입니다. 이제 이 파일을 카드에 쓰고 파티션을 만듭니다. `sgdisk`의 `1:0:+32M`에서 0은 시작 위치를 도구에 맡긴다는 뜻입니다.

```bash
truncate -s 64M sd.img
dd if=flash.bin of=sd.img bs=1024 seek=33 conv=notrunc
sgdisk -n 1:0:+32M -t 1:8300 sd.img
mkfs.vfat --offset 2048 sd.img 32768
```

먼저 파티션 표를 확인하고, SPL이 읽는 섹터 0x300(768)의 앞부분을 봅니다.

```bash
sgdisk -p sd.img | tail -1
sgdisk -v sd.img
dd if=sd.img bs=512 skip=768 count=1 2>/dev/null | xxd | head -1
```

```text
   1            2048           67583   32.0 MiB    8300  

No problems found. 65469 free sectors (32.0 MiB) available in 2
segments, the largest of which is 63455 (31.0 MiB) in size.
00000000: d00d feed d942 e118 247b 44d2 4e60 31b3  .....B..${D.N`1.
```

둘 다 정상으로 보입니다. `sgdisk`는 파티션끼리 겹치는지만 볼 뿐, 파티션 밖에 `flash.bin`이 있다는 것을 모릅니다. `d00dfeed`는 `u-boot.itb`의 시작 표시이고, 앞부분은 실제로 멀쩡합니다. 원본 파일과 끝까지 비교해야 차이가 나옵니다.

```bash
dd if=sd.img bs=1024 skip=33 2>/dev/null | cmp -n "$(wc -c < flash.bin)" - flash.bin
```

```text
stdin flash.bin differ: char 1014785, line 4088
```

임의의 값으로 채웠으므로 `d00dfeed` 뒤의 값과 `line` 번호는 실행할 때마다 다르지만, `char` 번호는 같습니다. `cmp`는 1부터 세므로 앞의 1,014,784 byte는 같습니다. 여기에 33 KB를 더하면 정확히 1 MB입니다. `mkfs`가 `u-boot.itb`의 뒷부분을 덮었습니다.

이 카드로 켜면 BootROM과 SPL은 자기 자리를 그대로 읽으므로 SPL 배너까지는 나옵니다. SPL이 손상을 알려 주리라고 기대할 수는 없습니다. SPL은 `CONFIG_SPL_FIT_SIGNATURE`가 켜졌을 때만 이미지의 hash를 확인하는데(`common/spl/spl_fit.c`), 이 보드의 defconfig에는 이 설정이 없습니다. 그래서 깨진 내용을 올리고 그대로 넘어갑니다.

마지막 줄은 `Trying to boot from MMC1`일 가능성이 큽니다. `u-boot.itb`에는 U-Boot, BL31, DTB가 이 순서로 들어 있고(`arch/arm/dts/imx8mm-u-boot.dtsi`), 덮이기 시작한 곳은 그 안의 655,360 byte입니다. 뒤쪽의 BL31이 덮였다면 U-Boot보다 먼저 실행되는 코드가 깨진 것이라 다음 배너가 나오지 않습니다. 정확히 어디가 덮이는지는 U-Boot의 크기, 곧 빌드에 따라 다릅니다.

### 파티션은 8 MB부터

`flash.bin`을 다시 쓰는 것으로는 해결되지 않습니다. 이번에는 `flash.bin`이 파일시스템의 앞부분을 덮습니다. 파티션의 시작을 옮겨야 합니다.

2 MB로 옮기면 `flash.bin`은 피하지만 다음 문제가 남습니다. 이 보드의 U-Boot는 환경 변수를 카드의 4 MB(`CONFIG_ENV_OFFSET=0x400000`)에 저장하므로, 나중에 `saveenv`를 실행하는 순간 파티션 안을 덮습니다. 두 영역을 모두 피하는 위치로 8 MB를 고릅니다. Buildroot 2024.02의 [i.MX8 카드 설정](https://github.com/buildroot/buildroot/blob/2024.02/board/freescale/common/imx/genimage.cfg.template_imx8)도 첫 파티션을 8 MB에 둡니다.

```bash
sgdisk -d 1 -n 1:16384:+32M -t 1:8300 sd.img
dd if=flash.bin of=sd.img bs=1024 seek=33 conv=notrunc
mkfs.vfat --offset 16384 sd.img 32768
```

이미 쓰던 카드라면 파티션 안의 파일을 먼저 백업합니다. 시작 위치를 바꾸면 기존 파일시스템은 읽을 수 없습니다. `-d 1`은 1 MB에서 시작하는 옛 파티션을 지웁니다. 이것을 빼면 `Could not create partition 1 from 16384 to 81919`라며 실패하고 표는 그대로 남습니다. 파티션을 옮겨도 이미 덮인 부분은 돌아오지 않으므로 `flash.bin`도 다시 씁니다.

확인은 두 가지를 함께 합니다. `cmp`만 보면 파티션이 아직 1 MB에 있어도 `flash.bin`을 막 다시 쓴 직후에는 통과합니다.

```bash
sgdisk -p sd.img | tail -1
dd if=sd.img bs=1024 skip=33 2>/dev/null | cmp -n "$(wc -c < flash.bin)" - flash.bin
```

```text
   1           16384           81919   32.0 MiB    8300  
```

시작 섹터가 16384이고 `cmp`는 아무것도 출력하지 않았습니다.

## 마지막 줄로 확인할 위치 고르기

같은 방법을 다른 증상에도 씁니다. USB-UART를 연결해 전원을 켜기 전부터 로그를 저장합니다. `-L`은 화면을 파일로도 남기는 옵션입니다.

```bash
screen -L /dev/ttyUSB0 115200
```

| 마지막으로 나온 것 | 멈춘 곳 | 먼저 확인할 것 |
| --- | --- | --- |
| 아무것도 없음 | BootROM이 SPL을 못 찾았거나 SPL이 콘솔을 켜기 전 | 부팅 스위치, 카드의 33 KB |
| `U-Boot SPL ...` 배너 | PMIC(전원 관리 칩)나 DRAM 초기화 | DRAM 설정, 전원 |
| `Trying to boot from MMC1` | `u-boot.itb`를 읽는 중이거나 BL31로 넘어간 직후 | 카드의 384 KB부터 `flash.bin`과 비교 |
| `SPL: failed to boot from all boot devices` | 어느 장치에서도 다음 단계를 읽지 못했거나, `u-boot.itb`의 앞부분(FIT 헤더)이 깨짐 | 카드 접촉, 부팅 장치, 카드의 384 KB |
| `u-boot=>` 프롬프트 | U-Boot는 정상. kernel을 못 읽음 | 파티션 번호, 파일 이름, `bootcmd` |

33 KB의 첫 네 byte는 `d1 00 20 41`이어야 합니다. 시작이 0xD1, 넷째가 0x41인 BootROM용 헤더입니다([Bootloader 23장](/blog/embedded/bootloader/chapter23-bootrom-efuse-otp)의 빌드에서 확인한 값). `dd`의 `skip=33`으로 읽어 확인합니다.

셋째와 넷째 줄은 헷갈리기 쉽습니다. 384 KB에 엉뚱한 내용이 있어도 `failed to boot`가 나온다는 보장은 없습니다. `CONFIG_SPL_RAW_IMAGE_SUPPORT`의 기본값이 이 보드에서는 `y`라서, SPL은 시작 표시가 없는 내용을 헤더 없는 U-Boot로 여기고 실행합니다(`common/spl/spl.c`의 `spl_parse_image_header()`). 이때는 `Trying to boot` 뒤가 조용할 수 있습니다.

BL31 이후부터 root 파일시스템까지 줄마다 멈춘 구간은 [7-01](/blog/embedded/modern-recipes/part7-01-linux-boot-flow)의 표에 있습니다.

### 콘솔이 없을 때는 JTAG로

아무것도 나오지 않는다면 SPL의 첫 명령까지 오는지 디버거로 봅니다. 주소는 `CONFIG_SPL_TEXT_BASE`이고 i.MX8MM은 0x7E1000입니다.

```text
(gdb) target remote :3333
(gdb) monitor reset halt
(gdb) hbreak *0x7E1000
(gdb) continue
```

`monitor reset halt`를 빼면 안 됩니다. 이미 켜져 있던 보드는 SPL의 입구를 지난 뒤라 `hbreak`에 걸리지 않고, 멀쩡한 33 KB를 의심하게 됩니다. OpenOCD가 `ran after reset and before halt`라고 경고하면 reset과 정지 사이에 코어가 이미 달린 것입니다(`src/target/aarch64.c`). 이때도 입구를 지났을 수 있으므로 멈추지 않았다는 결과를 믿지 않습니다.

`break`가 아니라 `hbreak`인 이유가 있습니다. `break`는 메모리의 명령을 바꿔 놓는 방식인데, BootROM이 그 뒤에 SPL을 같은 주소에 올리면 바꿔 놓은 명령이 지워집니다. 멈추면 BootROM은 일을 마친 것이고, 위 경고 없이 reset했는데도 멈추지 않으면 카드의 33 KB와 부팅 스위치를 봅니다. 연결 자체가 안 되면 [10-02](/blog/embedded/modern-recipes/part10-02-jtag-swd)를 먼저 봅니다.

## U-Boot가 kernel을 실행하기까지

U-Boot부터는 위치가 환경 변수에 있어 다시 빌드하지 않고 바꿀 수 있습니다. 아래는 `qemu_arm64_defconfig`로 빌드한 U-Boot를 QEMU 11.1.3 `virt`(Cortex-A57, 1 GB)에서 실행하고 자동 부팅을 멈춘 뒤 본 값입니다. 주소는 보드마다 다릅니다.

```text
Hit any key to stop autoboot:  2  0
=> printenv bootcmd bootdelay kernel_addr_r fdt_addr ramdisk_addr_r
bootcmd=bootflow scan -lb
bootdelay=2
kernel_addr_r=0x40400000
fdt_addr=0x40000000
ramdisk_addr_r=0x44000000
```

`bootdelay`초 안에 키를 누르지 않으면 `bootcmd`를 실행합니다. `bootflow scan -lb`는 장치를 차례로 살펴 부팅할 수 있는 것을 찾는 명령입니다. 자동 부팅이 실패하면 같은 일을 손으로 해 봅니다. kernel을 읽고, 명령줄을 정하고, kernel과 DTB의 주소를 넘깁니다.

```text
=> setenv bootargs "console=ttyAMA0 root=/dev/vda2"
=> load virtio 0:1 ${kernel_addr_r} Image
=> booti ${kernel_addr_r} - ${fdt_addr}
```

`load`에서 실패하면 파티션이나 파일 이름 문제이고, `booti` 뒤에서 멈추면 DTB나 `bootargs`를 봅니다. 가운데 `-`는 initrd가 없다는 뜻입니다. `bootflow`가 장치를 고르는 순서는 [Bootloader 14장](/blog/embedded/bootloader/chapter14-bootflow-bootmeth)에 있습니다.

## FIT Image — 함께 읽고 함께 확인하기

kernel과 DTB를 따로 읽으면 버전이 섞일 수 있습니다. FIT(Flattened Image Tree)은 여러 이미지와 그 조합을 파일 하나에 담습니다. 앞에서 본 `u-boot.itb`도 BL31, U-Boot, DTB를 담은 FIT입니다. i.MX8MM의 kernel용 FIT은 이렇게 적습니다. 볼 곳은 서명의 위치입니다. 이미지가 아니라 `conf-1`에 있습니다. `load`와 `entry`는 DRAM 안의 예시 주소이며, FIT 파일을 읽어 둔 자리와 겹치지 않아야 합니다.

```dts
/dts-v1/;
/ {
    description = "kernel and DTB";
    images {
        kernel {
            data = /incbin/("./Image");
            type = "kernel";
            arch = "arm64";
            os = "linux";
            compression = "none";
            load = <0x44000000>;
            entry = <0x44000000>;
            hash-1 { algo = "sha256"; };
        };
        fdt {
            data = /incbin/("./board.dtb");
            type = "flat_dt";
            arch = "arm64";
            compression = "none";
            hash-1 { algo = "sha256"; };
        };
    };
    configurations {
        default = "conf-1";
        conf-1 {
            kernel = "kernel";
            fdt = "fdt";
            signature-1 {
                algo = "sha256,rsa2048";
                key-name-hint = "dev";
                sign-images = "kernel", "fdt";
            };
        };
    };
};
```

이미지마다 따로 서명하면 새 kernel과 옛 DTB처럼 각각은 정상인 이미지를 섞어도 통과합니다. U-Boot의 `doc/usage/fit/signature.rst`는 이것을 mix and match 공격이라고 부르고, 조합을 적은 configuration에 서명하라고 합니다.

```bash
mkimage -f fit.its -K control.dtb -k keys -r image.fit
```

`-k`는 개인키가 있는 디렉터리, `-K`는 공개키를 넣을 U-Boot의 DTB입니다. `-r`은 공개키를 필수로 표시하는 옵션입니다. 빠뜨리면 서명 없는 FIT도 부팅합니다. 키를 만드는 명령과 서명이 없거나 다른 키로 서명한 FIT을 부팅한 결과는 [Bootloader 16장](/blog/embedded/bootloader/chapter16-verified-boot)에 있습니다.

## Secure Boot

FIT 서명은 U-Boot가 kernel을 확인하는 방법입니다. 공격자가 U-Boot 자체를 바꾸면 소용이 없으므로 U-Boot는 SPL이, SPL은 BootROM이 확인해야 합니다. 이렇게 앞 단계가 다음 단계를 확인하는 구성이 secure boot입니다.

| 확인하는 쪽 | 확인하는 대상 | 기준이 되는 키 |
| --- | --- | --- |
| BootROM | SPL | fuse에 넣은 공개키 hash |
| SPL | `u-boot.itb`(BL31, U-Boot) | i.MX8MM은 BootROM의 확인 기능을 다시 호출 |
| U-Boot | FIT의 kernel, DTB | U-Boot의 DTB에 넣은 필수 공개키 |

i.MX8MM에서 BootROM의 확인 기능은 HAB(High Assurance Boot)이고, fuse에 넣는 값은 최상위 공개키의 hash인 SRK(Super Root Key) hash입니다. `CONFIG_IMX_HAB`를 켜고 빌드하면 SPL은 `u-boot.itb`를 읽은 뒤 HAB 함수를 불러 확인합니다(`doc/imx/habv4/guides/mx8m_spl_secure_boot.txt`). 셋 중 하나라도 빠지면 그 아래 단계의 확인은 의미가 없습니다. 고리를 하나 끊어 본 실험은 [Bootloader 27장](/blog/embedded/bootloader/chapter27-chain-of-trust)에 있습니다.

## A/B Boot — 안전 업데이트

앞의 문제는 카드를 PC에 꽂아 고칠 수 있었습니다. 현장에 나간 장비는 그럴 수 없으므로 kernel과 root 파일시스템을 A와 B 두 벌 두고, 새 버전이 부팅하지 못하면 이전 것으로 돌아갑니다. U-Boot는 `CONFIG_BOOTCOUNT_LIMIT`로 부팅 횟수를 셉니다(`doc/README.bootcount`).

- 부팅할 때마다 `bootcount`가 1 늘고, `bootlimit`을 넘으면 `bootcmd` 대신 `altbootcmd`를 실행합니다. `altbootcmd`가 없으면 이전 버전으로 돌아가지 않고 U-Boot 프롬프트에 머뭅니다.
- `bootlimit`을 정하지 않으면 이 기능은 꺼져 있습니다.
- 부팅에 성공했을 때 `bootcount`를 0으로 돌리는 일은 Linux 쪽 프로그램이 해야 합니다.
- 횟수를 환경 변수에 저장하면(`CONFIG_BOOTCOUNT_ENV`) `upgrade_available`이 0이 아닐 때만 저장합니다. 업데이트 직후에만 1로 둡니다.

어느 쪽으로 부팅할지 바꾸는 일은 `altbootcmd`에 직접 적습니다. 다음은 `qemu_arm64_defconfig`에 위 두 설정을 더한 U-Boot에서 kernel 대신 `echo`로 A와 B를 표시한 예입니다. 환경 변수를 저장하도록 QEMU에 두 번째 flash(`-drive if=pflash,unit=1,format=raw,file=env.img`)를 붙였습니다.

```text
=> setenv slot a
=> setenv boot_a 'echo booting slot A'
=> setenv boot_b 'echo booting slot B'
=> setenv bootcmd 'if test ${slot} = a; then run boot_a; else run boot_b; fi'
=> setenv altbootcmd 'if test ${slot} = a; then setenv slot b; else setenv slot a; fi; setenv bootcount 0; setenv upgrade_available 0; saveenv; run bootcmd'
=> setenv bootlimit 3
=> setenv upgrade_available 1
=> saveenv
=> reset
```

Linux까지 가지 않으므로 `bootcount`를 0으로 돌릴 프로그램이 없습니다. 부팅이 계속 실패하는 상황과 같습니다. `reset`을 반복한 로그에서 해당 줄만 뽑았습니다.

```text
booting slot A
booting slot A
Warning: Bootlimit (3) exceeded. Using altbootcmd.
Saving Environment to Flash... Un-Protected 2 sectors
booting slot B
```

`saveenv`를 실행한 부팅이 첫 번째였으므로 A는 두 번 더 시도했고, 네 번째에 B로 넘어갔습니다. U-Boot는 켜질 때 센 횟수를 `bootcount` 변수에 넣어 두므로, `saveenv`가 이 1까지 함께 저장한 것입니다(`include/bootcount.h`의 `bootcount_inc()`).

새 버전에 `bootlimit`만큼의 기회를 모두 주려면 `saveenv` 앞에 `setenv bootcount 0`을 넣습니다. 그러면 다음 부팅부터 1, 2, 3으로 세므로 A를 세 번 시도한 뒤 네 번째 부팅에서 넘어갑니다. 이 순서는 소스에서 읽은 것이고, 위 로그는 이 줄 없이 실행한 결과입니다. 실제 업데이트 스크립트에는 이 줄을 넣습니다.

반대로 정상 부팅한 뒤에도 `bootcount`를 0으로 돌리지 않으면 멀쩡한 새 버전이 버려집니다. 이 처리를 업데이트 도구 RAUC에 맡기는 방법은 [Bootloader 17장](/blog/embedded/bootloader/chapter17-ab-update)에 있습니다.

## 다른 칩으로 옮길 때

단계의 이름과 파일 구성은 칩마다 다릅니다. TF-A v2.15.0 문서(`docs/design/firmware-design.rst`)의 이름에 맞춰 보면 비교하기 쉽습니다.

| TF-A의 이름 | 역할 | i.MX8MM | STM32MP1(Trusted 구성) |
| --- | --- | --- | --- |
| BL1 | 칩의 첫 코드 | BootROM | BootROM |
| BL2 | DRAM을 켜고 나머지를 읽음 | U-Boot SPL | TF-A BL2 |
| BL31 | EL3에 남는 코드 | TF-A BL31 | 없음(32-bit 칩) |
| BL32 | 보안 OS, 선택 사항 | 이 구성에는 없음 | OP-TEE나 SP_MIN |
| BL33 | 일반 부트로더 | U-Boot | U-Boot |

STM32MP1의 BL2는 섹터 번호가 아니라 `fip`라는 이름의 파티션에서 다음 단계를 찾습니다. FIP(Firmware Image Package)는 TF-A가 쓰는 묶음 파일입니다. BL2 자신은 `fsbl1`과 `fsbl2` 두 파티션에 같은 내용으로 넣어 업데이트 중 하나가 깨져도 부팅하게 합니다. SPL로 시작하는 Basic 구성도 STM32MP15x에 남아 있지만, 문서는 ST가 제품용으로 지원하지 않는다고 경고합니다(`doc/board/st/stm32mp1.rst`).

이름이 비슷한 칩도 그대로 옮길 수 없습니다. i.MX8QXP의 `flash.bin`에는 전원과 clock을 관리하는 별도 코어용 firmware(`scfw_tcm.bin`)와 보안 코어용 파일(`ahab-container.img`)이 더 필요합니다(`doc/board/nxp/imx8qxp_mek.rst`). 새 보드에서는 그 보드의 U-Boot 문서에서 `flash.bin`에 들어가는 파일과 `dd` 위치를 먼저 확인하고, defconfig에서 SPL이 읽는 위치와 환경 변수의 위치를 찾습니다.

## 자주 보는 함정

> ⚠️ 다른 칩의 `dd` 명령을 가져다 쓰기

`seek=8`은 Allwinner의 위치입니다. i.MX8MM 카드에 쓰면 BootROM이 33 KB에서 SPL을 찾지 못합니다. 게다가 8 KB는 GPT(GUID Partition Table) 파티션 표가 쓰는 자리라 표도 깨집니다.

> ⚠️ `dd`의 대상 장치를 확인하지 않기

`/dev/sdX`를 잘못 적으면 PC의 디스크를 덮어쓰고, 되돌릴 수 없습니다. 카드를 꽂기 전과 후에 `lsblk`를 실행해 새로 생긴 장치와 크기를 확인합니다.

> ⚠️ console 이름을 다른 보드에서 복사하기

`Starting kernel ...` 뒤가 조용하면 kernel이 멈춘 것이 아니라 다른 UART에 찍고 있을 수 있습니다. QEMU `virt`의 UART는 PL011이고 Linux v6.12의 드라이버(`drivers/tty/serial/amba-pl011.c`)는 장치 이름을 `ttyAMA`로 등록합니다. `console=ttyS0`가 아니라 `console=ttyAMA0`이어야 합니다. i.MX8MM EVK는 `console=ttymxc1,115200`입니다(`include/configs/imx8mm_evk.h`). 다른 보드라면 U-Boot에서 `fdt addr`로 DTB의 주소를 정하고 `fdt print /chosen`을 실행해 `stdout-path`가 어느 UART를 가리키는지 봅니다. QEMU `virt`에서는 `/pl011@9000000`입니다.

> ⚠️ 서명을 확인하기 전에 fuse로 잠그기

SRK hash를 틀리게 구우면 부팅하지 않는 칩이 되고, fuse는 되돌릴 수 없습니다. 서명한 이미지를 부팅해 `hab_status`에 오류 기록(HAB event)이 없는지 확인한 다음에 서명 확인을 강제하는 fuse를 굽습니다(`doc/imx/habv4/guides/mx6_mx7_secure_boot.txt` 1.5~1.7절).

## 정리

- BootROM과 SPL은 파일이 아니라 숫자로 다음 단계를 찾습니다. i.MX8MM의 SD 카드에서는 33 KB와 384 KB입니다.
- 첫 파티션은 `flash.bin`의 끝과 환경 변수를 모두 피해야 합니다. 도구의 기본값인 1 MB는 이 카드에서 `flash.bin`과 겹칩니다.
- 멈추면 마지막 줄로 단계를 정하고, 그 단계가 읽는 위치를 원본 파일과 끝까지 비교합니다. 시작 표시만 보면 놓칠 수 있습니다.
- FIT 서명은 configuration에 하고 `-r`로 필수 키로 표시합니다. U-Boot 자체는 BootROM과 SPL이 확인해야 합니다.
- A/B 업데이트는 두 벌의 파티션, 부팅 횟수, Linux 쪽의 성공 표시가 모두 있어야 이전 버전으로 돌아갑니다.

## 다음 편

[4-01: 첫 bare-metal 프로그램](/blog/embedded/modern-recipes/part4-01-first-baremetal)에서는 Cortex-M으로 돌아갑니다. 내장 flash에서 바로 실행하므로 이 글의 SPL 같은 단계가 필요 없고, vector table과 startup 코드만으로 `main`까지 갑니다.

## 관련 항목

- [7-01: i.MX8M Mini EVK Linux 부팅 흐름](/blog/embedded/modern-recipes/part7-01-linux-boot-flow) — 같은 보드에서 BL31부터 root 파일시스템까지 이어지는 과정
- [7-02: U-Boot 활용](/blog/embedded/modern-recipes/part7-02-uboot-usage) — 환경 변수, 스크립트, 네트워크 부팅
- [7-03: Device Tree 실전](/blog/embedded/modern-recipes/part7-03-device-tree-basics) — U-Boot가 kernel에 넘기는 DTB의 내용
- [Bootloader 4장: Arm 임베디드 부트 단계](/blog/embedded/bootloader/chapter04-boot-stages) — TF-A로 시작하는 구성과 SPL로 시작하는 구성의 비교
- [Bootloader 24장: SPL·TPL 내부](/blog/embedded/bootloader/chapter24-spl-deep) — SPL의 메모리 배치와 DRAM을 켠 뒤의 과정
- [Bootloader 28장: Flash Layout](/blog/embedded/bootloader/chapter28-flash-layout) — GPT와 `flash.bin`이 겹치는 경우와 카드 전체의 위치표
