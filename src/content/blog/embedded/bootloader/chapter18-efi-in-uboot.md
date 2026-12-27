---
title: "U-Boot의 EFI 호환 분석 — bootefi 명령과 EFI loader 동작 원리"
slug: "embedded/bootloader/chapter18-efi-in-uboot"
date: 2026-05-09T09:18:00
description: "U-Boot v2024.04의 EFI Boot Manager가 부팅할 프로그램을 고르는 순서를 BootNext·BootOrder·Boot#### 변수로 따라갑니다. Debian 커널을 QEMU에서 직접 부팅하고, 변수가 남지 않거나 등록하지 않은 항목이 부팅될 때 확인할 곳을 정리합니다."
series: "Bootloader Internals"
seriesOrder: 18
tags: [embedded, bootloader, u-boot, efi, uefi, ebbr]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> U-Boot는 UEFI 펌웨어처럼 EFI 프로그램을 실행할 수 있습니다. 무엇을 실행할지는 `BootNext`, `BootOrder`, `Boot####` 변수가 정합니다. 엉뚱한 것이 부팅되거나 재부팅 뒤 설정이 사라졌다면 이 세 변수와 변수가 저장된 파일을 먼저 확인합니다.

PC에서 운영체제를 설치하면 펌웨어의 부팅 목록에 항목이 하나 생기고, 펌웨어는 그 목록을 보고 부팅합니다. 이 약속이 UEFI(Unified Extensible Firmware Interface)입니다. 보드의 U-Boot가 같은 약속을 지키면 배포판은 보드마다 다른 `bootcmd`를 만들지 않아도 됩니다.

Arm의 EBBR(Embedded Base Boot Requirements)은 임베디드 펌웨어가 제공할 UEFI의 부분 집합을 정합니다. U-Boot v2024.04는 그 v2.1.0을 구현 목표로 삼습니다. 이 글은 등록한 커널이 실제로 부팅되는 과정을 따라가고, 등록한 대로 되지 않을 때 볼 곳을 찾습니다.

| 용어 | 뜻 |
| --- | --- |
| EFI 프로그램 | 펌웨어가 메모리에 올려 실행하는 PE/COFF 형식 파일. GRUB도, EFI stub을 켠 Linux 커널도 여기에 해당 |
| ESP(EFI System Partition) | EFI 프로그램을 두는 FAT 파티션. GPT의 파티션 type으로 구분 |
| Boot Services | 파일 읽기, 메모리 할당처럼 OS가 시작하기 전에만 쓰는 펌웨어 함수 |
| Runtime Services | 변수 읽기처럼 OS가 시작한 뒤에도 쓰는 펌웨어 함수 |
| EFI 변수 | 펌웨어가 보관하는 이름과 값. U-Boot 환경 변수와는 별개 |

실험에는 U-Boot v2024.04의 `qemu_arm64_defconfig`에 `CONFIG_CMD_EFIDEBUG`를 더한 빌드와 QEMU 11.1.3 `virt`를 썼습니다. 디스크는 GPT로 나누고 ESP(파티션 1)와 ext4(파티션 2)를 두었습니다. ESP는 파티션 type을 `EF00`(`sgdisk`의 표기)으로 정하고 `mkfs.fat -F 32`로 포맷했습니다. FAT으로 포맷해도 type이 다르면 U-Boot는 ESP로 보지 않습니다. 커널은 [14장](/blog/embedded/bootloader/chapter14-bootflow-bootmeth)에서 쓴 Debian 13.7 arm64의 것이며 EFI stub이 들어 있습니다.

## Boot Manager가 고르는 순서

`Boot0001` 같은 `Boot####` 변수는 부팅 항목 하나입니다. 실행할 파일의 경로와 넘길 문자열이 들어 있습니다. `####`는 네 자리 16진수입니다. `BootOrder`는 이 번호를 시도할 순서대로 적은 목록이고, `BootNext`는 다음 부팅에 한 번만 쓸 번호입니다.

![Boot Manager의 선택 순서. BootNext가 있으면 지운 뒤 그 항목을 시도하고, 없거나 읽기에 실패하면 BootOrder의 번호를 차례로 시도한다. 고른 Boot#### 항목의 EFI 프로그램을 실행하고, 모두 실패하면 프롬프트로 돌아온다](/images/blog/bootloader/diagrams/ch18-efi-boot-flow.svg)

그림에서 다음 항목으로 넘어가는 조건은 **파일을 읽지 못한 경우**입니다. 파일을 읽는 데 성공하면 고르는 일은 끝납니다. 그 뒤에 프로그램이 오류를 내고 돌아오거나 커널이 멈춰도 다음 항목을 시도하지 않습니다. 이 차이는 뒤에서 A/B 업데이트를 볼 때 중요합니다.

## 커널을 등록하고 부팅하기

### ESP에 파일 넣기

ext4 파티션에 있는 커널과 initrd를 읽어 ESP에 복사합니다. 이 빌드는 FAT 쓰기(`CONFIG_FAT_WRITE`)가 켜져 있습니다.

```text
=> load virtio 0:2 ${kernel_addr_r} /vmlinuz
37660608 bytes read in 67 ms (536.1 MiB/s)
=> fatwrite virtio 0:1 ${kernel_addr_r} vmlinuz.efi ${filesize}
37660608 bytes written in 458 ms (78.4 MiB/s)
=> load virtio 0:2 ${ramdisk_addr_r} /initrd.gz
139 bytes read in 0 ms
=> fatwrite virtio 0:1 ${ramdisk_addr_r} initrd.gz ${filesize}
139 bytes written in 6 ms (22.5 KiB/s)
```

initrd는 139바이트뿐이므로 실제 배포판의 것이 아닙니다. 여기서는 커널까지 전달되는지만 봅니다.

### 부팅 항목 만들기

`efidebug`로 1번 항목을 만들고 순서에 넣습니다. `-b`는 실행할 파일, `-i`는 initrd, `-s`는 프로그램에 넘길 문자열입니다. 커널을 직접 실행할 때는 `-s`의 문자열이 커널 명령줄이 됩니다.

```text
=> efidebug boot add -b 1 debian virtio 0:1 vmlinuz.efi -i virtio 0:1 initrd.gz -s 'console=ttyAMA0 earlycon'
=> efidebug boot order 1
```

인터넷에는 `-b` 없이 쓰는 예전 예제가 남아 있습니다. v2024.04에서 그대로 쓰면 사용법만 출력하고 항목을 만들지 않습니다.

`efidebug`를 처음 실행할 때 `Failed to load EFI variables`가 한 번 나왔습니다. 저장된 변수 파일이 아직 없어서이며 첫 실행에서는 정상입니다.

### 실행하고 로그 읽기

`bootefi bootmgr`는 위 그림의 순서대로 항목을 골라 실행합니다. 전원을 켤 때는 이 빌드의 기본 `bootcmd`인 `bootflow scan -lb`가 같은 일을 시작합니다. [14장](/blog/embedded/bootloader/chapter14-bootflow-bootmeth)의 목록에 있던 `efi_mgr`이 `BootOrder`가 있는지 보고, 있으면 Boot Manager를 부릅니다(`boot/bootmeth_efi_mgr.c`). `bootcmd`를 바꿨거나 `bootmeths`에서 `efi_mgr`을 뺀 보드에서는 항목을 등록해도 자동으로 부팅되지 않습니다. 여기서는 로그를 보려고 손으로 실행합니다.

```text
=> bootefi bootmgr
Booting: debian
EFI stub: Booting Linux Kernel...
EFI stub: EFI_RNG_PROTOCOL unavailable
EFI stub: Loaded initrd from LINUX_EFI_INITRD_MEDIA_GUID device path
EFI stub: Using DTB from configuration table
EFI stub: Exiting boot services...
[    0.000000] Linux version 6.12.107+deb13-arm64 ...
[    0.000000] Machine model: linux,dummy-virt
[    0.000000] efi: EFI v2.10 by Das U-Boot
[    0.000000] efi: RTPROP=0x7d565040 SMBIOS 3.0=0x7e6b1000 INITRD=0x7d45a040 MEMRESERVE=0x7d459040
[    0.000000] secureboot: Secure boot disabled
...
[    0.000000] Kernel command line: console=ttyAMA0 earlycon
...
[    0.052035] Remapping and enabling EFI services.
...
[    0.147489] SMBIOS 3.0.0 present.
[    0.147736] DMI: QEMU QEMU Virtual Machine, BIOS
```

첫 줄의 `Booting: debian`이 고른 항목의 이름입니다. 나머지 줄에서는 커널이 필요한 것을 어디에서 받았는지 확인합니다.

| 로그 | 뜻 | 없거나 다르면 |
| --- | --- | --- |
| `Loaded initrd from LINUX_EFI_INITRD_MEDIA_GUID...` | `-i`로 지정한 파일을 U-Boot가 EFI의 `LoadFile2` 프로토콜로 읽어 줌 | 항목에 `-i`가 있는지 확인 |
| `Using DTB from configuration table` | DTB를 EFI 표에서 찾음 | `Generating empty DTB`이면 펌웨어가 DTB를 주지 않은 것 |
| `EFI v2.10 by Das U-Boot` | 커널이 UEFI로 시작함 | `UEFI not found`이면 `booti` 같은 다른 경로로 부팅된 것 |
| `Kernel command line: ...` | `-s`로 준 문자열 | U-Boot의 `bootargs`가 아니라 항목을 고침 |
| `EFI_RNG_PROTOCOL unavailable` | EFI 난수 장치가 없어 stub이 커널의 물리 주소를 무작위로 고르지 못함 | 부팅은 계속됨. 주소 무작위화가 필요하면 난수 장치 드라이버를 추가 |
| `Remapping and enabling EFI services` | 커널이 Runtime Services를 부를 준비를 함 | 커널 명령줄에 `efi=noruntime`이 있는지 확인 |
| `SMBIOS 3.0.0 present` | U-Boot가 만든 보드 정보 표를 커널이 읽음 | 부팅에는 지장이 없음. 제조사와 모델 이름을 읽는 도구에만 영향 |

DTB는 실제 보드에서 자주 틀리는 부분입니다. 주소 없이 `bootefi bootmgr`를 실행하면 v2024.04는 다음 순서로 DTB를 고릅니다.

1. 전원을 켠 뒤 앞서 실행한 `bootefi`가 이미 등록한 DTB
2. `fdt_addr`에 적힌 주소의 DTB
3. U-Boot 자신의 DTB

커널용 DTB를 `${fdt_addr_r}`에 읽어 두기만 해서는 쓰이지 않습니다. `bootefi bootmgr ${fdt_addr_r}`처럼 주소를 넘겨야 합니다. 부팅에 실패해 DTB를 고쳐 읽은 뒤에도 주소를 다시 넘깁니다. 생략하면 1번 때문에 앞의 DTB가 그대로 쓰입니다.

**프롬프트에서는 되던 드라이버가 전원을 다시 켜면 뜨지 않을 수도 있습니다.** 자동 부팅의 `efi_mgr`은 주소를 넘기지 않기 때문입니다. 이때는 DTB를 읽고 주소를 넘겨 실행하는 두 명령을 `bootcmd`에 적습니다. 어느 DTB가 쓰였는지는 로그의 `Machine model`로 확인합니다. 이 순서는 버전마다 다릅니다. v2024.10은 부팅 항목에 적힌 DTB와 부팅 장치에 있는 DTB 파일도 찾습니다.

항목을 만들지 않고 메모리에 올린 프로그램을 한 번만 실행할 수도 있습니다. 커널을 `load`로 읽은 **바로 다음에** `bootefi ${kernel_addr_r}:${filesize}`를 실행합니다. `filesize`는 마지막에 읽은 파일의 크기입니다. 앞의 순서처럼 initrd를 나중에 읽었다면 커널의 크기로 initrd의 139바이트를 넘기게 됩니다. 넘길 문자열은 환경 변수 `bootargs`에서 가져옵니다.

## 변수는 ESP의 파일에 남는다

QEMU를 껐다 켠 뒤 ESP를 보면 `ubootefi.var`가 생겼습니다.

```text
=> ls virtio 0:1
 37660608   vmlinuz.efi
      139   initrd.gz
      616   ubootefi.var

3 file(s), 0 dir(s)
```

기본 설정(`CONFIG_EFI_VARIABLE_FILE_STORE`)에서는 비휘발 속성의 EFI 변수를 이 파일에 저장합니다. 그래서 재부팅 뒤에도 항목이 그대로 있습니다.

```text
=> efidebug boot dump
Boot0000:
attributes: A-- (0x00000001)
  label: virtio 0
  file_path: /VenHw(e61d73b9-...)/VenHw(e61d73b9-...)/VenHw(e61d73b9-...)
  data:
    ...
Boot0001:
attributes: A-- (0x00000001)
  label: debian
  file_path: /HD(1,GPT,2b2f14fc-1b09-455f-9cbc-d93760b30732,0x800,0x20000)/vmlinuz.efi
  initrd_path: /HD(1,GPT,2b2f14fc-1b09-455f-9cbc-d93760b30732,0x800,0x20000)/initrd.gz
  data:
    ...
=> efidebug boot order
 1: Boot0001: debian
=> printenv -e BootOrder
BootOrder:
    8be4df61-93ca-11d2-aa0d-00e098032b8c (EFI_GLOBAL_VARIABLE_GUID)
    NV|BS|RT, DataSize = 0x2
    00000000: 01 00                                            ..
```

`Boot0001`의 경로에는 `virtio 0:1` 대신 GPT 파티션 GUID와 시작·크기 섹터가 들어 있습니다. 디스크 번호가 바뀌어도 같은 파티션을 찾지만, 파티션을 다시 만들어 GUID가 달라지면 찾지 못합니다. `BootOrder`의 `NV|BS|RT`는 비휘발이고 Boot Services와 Runtime Services에서 모두 접근할 수 있다는 뜻입니다.

파일로 저장하기 때문에 생기는 제약이 있습니다.

- ESP가 둘 이상이면 U-Boot가 처음 찾은 ESP 하나만 씁니다. SD 카드와 eMMC에 모두 ESP가 있으면 카드를 꽂았는지에 따라 다른 파일을 읽을 수 있습니다.
- 사본이 없습니다. 쓰는 도중 전원이 꺼져 검사 값(CRC)이 맞지 않으면 파일 전체를 쓰지 않고, 부팅 항목도 함께 사라집니다.
- 누구나 고칠 수 있는 FAT 파일입니다. 값이 믿을 만한지는 보장하지 않습니다.

### 등록하지 않은 항목이 생기는 이유

위 출력에는 만든 적 없는 `Boot0000: virtio 0`이 있습니다. U-Boot는 EFI를 초기화할 때 찾은 디스크마다 이런 항목을 자동으로 만들고 **`BootOrder`의 끝에도 붙입니다.** 이 항목에는 파일 이름이 없어서 디스크의 기본 경로인 `EFI/BOOT/BOOTAA64.EFI`(arm64)를 실행합니다.

실험에서 `BootOrder`에 1번만 남은 것은 `efidebug boot order 1`로 목록 전체를 덮어썼기 때문입니다. 이미 만들어진 항목은 다시 붙이지 않으므로 이 상태가 유지됩니다. 새 디스크를 꽂으면 그 디스크의 항목은 새로 붙습니다. 등록한 항목을 읽지 못하면 그 디스크의 프로그램이 부팅될 수 있다는 뜻입니다. 제품에서는 이것이 허용되는지 정하고, 허용하지 않으려면 UEFI Secure Boot로 서명된 프로그램만 실행하게 해야 합니다.

반대로 변수 파일이 사라졌을 때는 이 동작이 복구 수단이 됩니다. 기본 경로에 부팅 가능한 프로그램을 두면 목록이 비어도 부팅할 수 있습니다. 다만 자동 항목은 initrd와 문자열을 넘기지 않으므로, GRUB처럼 자기 설정 파일을 읽는 프로그램이 적당합니다.

## BootNext로 새 버전을 한 번만 시험하기

[17장](/blog/embedded/bootloader/chapter17-ab-update)에서는 환경 변수의 시도 횟수로 새 슬롯을 시험했습니다. EFI에서는 `BootNext`가 비슷한 일을 합니다. 1번이 지금 쓰는 버전이고 2번이 새 버전이라면 다음과 같이 합니다.

```text
=> efidebug boot order 1
=> efidebug boot next 2
=> bootefi bootmgr
```

U-Boot는 2번을 실행하기 **전에** `BootNext`를 지웁니다. 새 커널이 멈추더라도 watchdog이나 사람이 보드를 재시작하면 다음 부팅은 `BootOrder`의 1번으로 돌아갑니다. 단, 앞에서 본 것처럼 `bootcmd`가 Boot Manager까지 가야 합니다. 2번 파일을 읽지 못하면 재시작 없이 바로 1번을 시도합니다.

이것만으로 무인 A/B 업데이트가 완성되지는 않습니다. v2024.04의 파일 저장 방식은 OS가 시작된 뒤의 변수 쓰기를 지원하지 않습니다. Linux v6.12는 펌웨어가 쓰기를 지원하지 않으면 변수 파일 시스템 `efivarfs`를 읽기 전용으로 마운트합니다. 따라서 Linux에서 `BootNext`를 걸거나, 부팅에 성공한 뒤 `BootOrder`를 2번으로 바꿀 수 없습니다. 무인 업데이트가 필요하면 17장처럼 Linux에서도 쓸 수 있는 U-Boot 환경에 상태를 둡니다.

v2024.07부터는 `CONFIG_EFI_RT_VOLATILE_STORE`를 켜면 Linux가 변수를 바꿀 수 있습니다. 다만 메모리의 값만 바뀝니다. 재부팅 뒤에도 남기려면 Linux가 `ubootefi.var` 파일을 직접 써야 합니다.

위 세 명령의 동작은 v2024.04의 `efi_bootmgr_load()`에서 확인한 순서입니다. 제품에 쓰려면 2번 파일을 지운 경우와 2번 커널을 멈춘 경우를 보드에서 각각 시험합니다.

## 부팅되지 않을 때 메시지로 찾기

Boot Manager는 항목이 실패할 때마다 메시지를 남깁니다. 마지막 줄보다 처음 나온 실패가 원인에 가깝습니다.

| 메시지 | 뜻 | 확인할 것 |
| --- | --- | --- |
| `BootOrder not defined` | 시도할 목록이 없음 | `efidebug boot order`, 디스크가 인식됐는지 |
| `Loading Boot0001 'debian' failed` | 항목은 있지만 파일을 읽거나 해석하지 못함 | 파티션 GUID, 파일 이름, EFI 프로그램이 맞는지 |
| `Can't find initrd specified in Boot####` | `-i`의 파일이 없음. 이 항목은 실행되지 않음 | initrd 경로 |
| `No EFI system partition` | ESP를 찾지 못해 변수를 읽거나 저장할 수 없음 | GPT의 파티션 type |
| `Failed to load EFI variables` | ESP는 찾았지만 변수 파일을 읽지 못함 | 첫 부팅이면 정상. 매번 나오면 저장에 실패하는지 |
| `Failed to persist EFI variables` | 저장 실패. 이번 부팅에만 유효 | ESP type, FAT 상태, 남은 공간 |
| `Invalid EFI variables file` | 변수 파일이 손상됨 | 항목을 다시 만들고, 쓰는 중 전원이 꺼졌는지 |
| `EFI boot manager: Cannot load any image` | 모든 항목을 실행하지 못함 | 바로 위에 나온 메시지부터 |

`efidebug boot add`가 오류 없이 끝나도 저장은 실패했을 수 있습니다. 변수를 메모리에 넣은 뒤 파일에 쓰며, 파일 쓰기가 실패해도 메시지만 남기고 성공으로 처리하기 때문입니다. 설정한 뒤에는 `ls`로 `ubootefi.var`를 확인하고 한 번 재부팅해 봅니다.

## 어느 부팅 경로를 쓸까

같은 커널도 여러 방법으로 부팅할 수 있습니다. 부팅 설정과 서명을 누가 관리하는지에 따라 고릅니다.

| 경로 | 고르기 좋은 경우 | 명령줄과 DTB를 정하는 곳 | 이미지 검사 |
| --- | --- | --- | --- |
| extlinux와 `booti`([14장](/blog/embedded/bootloader/chapter14-bootflow-bootmeth)) | 텍스트 설정 하나로 충분한 개발 보드 | `extlinux.conf` | 없음 |
| FIT과 `bootm`([15장](/blog/embedded/bootloader/chapter15-fit-image), [16장](/blog/embedded/bootloader/chapter16-verified-boot)) | 커널과 DTB를 한 파일로 배포하고 서명도 직접 관리하는 제품 | `bootargs`와 FIT 안의 DTB | FIT 해시와 서명 |
| EFI Boot Manager(이 글) | 배포판이나 GRUB을 고치지 않고 쓰는 보드 | 부팅 항목과 EFI 표 | UEFI Secure Boot를 켰을 때 |

UEFI Secure Boot와 FIT 서명은 키와 형식이 다른 별개의 체계입니다. 하나를 켰다고 다른 경로까지 검사하지는 않습니다. 이 실험의 `secureboot: Secure boot disabled`는 `CONFIG_EFI_SECURE_BOOT`를 켜지 않은 결과입니다. UEFI 쪽 키의 역할과 교체는 [37장](/blog/embedded/bootloader/chapter37-secureboot-cert-rollover)에서 다룹니다.

## 정리

- 부팅 항목을 등록한 뒤에는 `BootOrder` 전체를 확인합니다. 자동으로 만든 디스크 항목도 목록에 들어갈 수 있습니다.
- 재부팅 뒤 설정이 사라지면 명령보다 ESP의 type과 `ubootefi.var`를 먼저 봅니다.
- Boot Manager는 파일을 읽지 못한 실패만 처리합니다. 커널이 멈춘 뒤 되돌아오려면 `BootNext`와 watchdog이 함께 필요합니다.
- 이 버전에서는 Linux가 EFI 변수를 쓰지 못합니다. 업데이트 성공을 Linux에서 기록해야 한다면 다른 저장소를 씁니다.

## 다음 장 예고

EFI로 부팅하면 커널의 EFI stub이 DTB와 메모리를 준비한 뒤 커널 본체로 들어갑니다. `booti`에서는 U-Boot가 그 일을 직접 합니다. [19장](/blog/embedded/bootloader/chapter19-kernel-handoff)에서는 커널의 첫 명령어가 실행되는 순간 레지스터와 메모리가 어떤 상태여야 하는지 봅니다.

## 관련 항목

- [14장: Standard Boot](/blog/embedded/bootloader/chapter14-bootflow-bootmeth) — `bootflow scan`이 EFI 방식을 다른 부팅 방식과 함께 시도하는 순서
- [17장: A/B 업데이트](/blog/embedded/bootloader/chapter17-ab-update) — Linux에서 성공을 기록하는 무인 롤백
- [29장: Distro Boot](/blog/embedded/bootloader/chapter29-distro-boot) — extlinux와 `boot.scr`로 배포판을 부팅하는 다른 약속
- [35장: UEFI에서 CXL 초기화](/blog/embedded/bootloader/chapter35-uefi-cxl-init) — U-Boot 대신 EDK II가 UEFI 펌웨어인 경우
- [EBBR v2.1.0](https://github.com/ARM-software/ebbr/releases/tag/v2.1.0) — 임베디드 펌웨어가 제공할 UEFI 범위
- [U-Boot v2024.04 UEFI 문서](https://docs.u-boot.org/en/v2024.04/develop/uefi/uefi.html) — 설정, Secure Boot, `bootefi` 사용법
- U-Boot v2024.04 소스 [`efi_bootmgr.c`](https://github.com/u-boot/u-boot/blob/v2024.04/lib/efi_loader/efi_bootmgr.c), [`efi_var_file.c`](https://github.com/u-boot/u-boot/blob/v2024.04/lib/efi_loader/efi_var_file.c), [`efi_variable.c`](https://github.com/u-boot/u-boot/blob/v2024.04/lib/efi_loader/efi_variable.c), [`cmd/efidebug.c`](https://github.com/u-boot/u-boot/blob/v2024.04/cmd/efidebug.c) — 선택 순서, 저장, 메시지
- Linux v6.12 [`fs/efivarfs/super.c`](https://github.com/torvalds/linux/blob/v6.12/fs/efivarfs/super.c) — 쓰기를 지원하지 않는 펌웨어에서 읽기 전용 마운트
