---
title: "임베디드 스토리지 부팅 분석 — MMC·SCSI·NAND·SPI Flash 비교"
slug: "embedded/bootloader/chapter10-storage-boot"
date: 2026-05-09T09:10:00
description: "잘 되던 부팅 명령을 다른 저장 장치로 옮기면 어디서 실패할까요? U-Boot의 load가 거치는 단계를 순서대로 확인하는 방법과, eMMC·NAND·NOR처럼 load만으로는 안 되는 매체를 안전하게 다루는 방법을 정리합니다."
series: "Bootloader Internals"
seriesOrder: 10
tags: [embedded, bootloader, u-boot, storage, mmc, nand]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **파일을 읽는 명령은 저장 장치가 바뀌어도 거의 같습니다. 달라지는 것은 그 앞과 쓰기입니다.** `load`가 실패하면 명령, 장치, 파티션, 파일, 주소 변수의 순서로 확인합니다. NAND와 NOR에서는 지우지 않으면 쓸 수 없는 경우가 있어 명령도 절차도 따로입니다.

## 어떤 문제를 푸는가

SATA 디스크로 부팅하던 보드를 NVMe로 바꾼다고 해 봅시다. 부팅 명령은 이렇습니다.

```text
load scsi 0:1 ${kernel_addr_r} /boot/Image
load scsi 0:1 ${fdt_addr_r} /boot/board.dtb
booti ${kernel_addr_r} - ${fdt_addr_r}
```

`scsi`를 `nvme`로 바꾸면 끝일까요? 바꿨더니 오류가 나옵니다. 어떤 때는 `Bad device specification`이고, 어떤 때는 오류 대신 `load`의 사용법만 나옵니다. **어디까지 됐고 무엇을 고쳐야 할까요? eMMC나 NAND로 옮긴다면 또 무엇이 달라질까요?**

이 글은 같은 디스크를 SATA, NVMe, virtio로 바꿔 달며 `load`가 거치는 단계를 하나씩 확인합니다. 그다음 이 방법이 통하지 않는 NOR와 NAND를 봅니다. 출력은 U-Boot v2024.04의 `qemu_arm64_defconfig`에 `CONFIG_CMD_MEMTEST`를 더해 빌드하고 QEMU 11.1.3 `virt`(`-cpu cortex-a57 -m 1G`)에서 받았습니다. 디스크는 64 MB 파일입니다. `sgdisk`로 GPT 파티션 두 개를 만들고 첫 파티션을 ext4로 채웠습니다. eMMC, raw NAND, SPI NOR는 이 빌드에 없으므로 소스와 문서로 설명합니다.

## 누가 읽는지부터 나눕니다

저장 장치로 부팅할 때 읽는 프로그램은 둘입니다.

![저장 장치를 읽는 두 단계. 첫째는 ROM이 정해진 위치에서 첫 펌웨어를 읽고 실행한다. 둘째는 U-Boot가 드라이버와 명령으로 파티션이나 고정 위치에서 커널, DTB, initramfs를 RAM에 올린다](/images/blog/bootloader/diagrams/ch10-storage-layout.svg)

위쪽은 SoC에 새겨진 BootROM(이하 ROM)이 첫 펌웨어를 읽는 단계입니다. 어느 장치의 어느 위치를 읽을지 SoC가 정합니다. U-Boot의 환경 변수를 아무리 고쳐도 바뀌지 않고, 부트 스위치나 fuse, 이미지를 쓰는 위치로 맞춥니다([Ch 28](/blog/embedded/bootloader/chapter28-flash-layout)). 아래쪽은 U-Boot가 커널을 읽는 단계입니다. U-Boot에 들어 있는 드라이버와 명령, 환경 변수가 정합니다.

콘솔에 U-Boot 프롬프트가 나왔다면 위쪽은 끝난 것입니다. 이 글은 여기서 시작합니다.

## `load`가 거치는 다섯 단계

`load scsi 0:1 ${kernel_addr_r} /boot/Image`가 성공하려면 다음이 모두 맞아야 합니다. 앞에서부터 확인하면 실패한 곳에서 멈춥니다. 2번과 3번에서 실패하면 표의 메시지 뒤에 `Can't set block device`가 한 줄 더 붙습니다. 메시지는 `load`가 내는 것이고 v2024.04의 [`disk/part.c`](https://github.com/u-boot/u-boot/blob/v2024.04/disk/part.c#L427-L640)와 [`fs/fs.c`](https://github.com/u-boot/u-boot/blob/v2024.04/fs/fs.c#L728-L810)에 있는 것입니다.

| 단계 | 확인하는 명령 | 틀렸을 때 | 고칠 곳 |
| --- | --- | --- | --- |
| 1. 명령이 있는가 | `nvme` | `Unknown command 'nvme'` | defconfig의 `CONFIG_CMD_NVME`와 드라이버 |
| 2. 장치가 보이는가 | `nvme scan`, `nvme info` | `** Bad device specification nvme 0 **` | 스캔 순서, 전원, 디바이스 트리 |
| 3. 파티션이 있는가 | `part list nvme 0` | `** No partition table - nvme 0 **`, `** Invalid partition 3 **` | 파티션 번호, 이미지를 쓴 위치 |
| 4. 파일을 읽을 수 있는가 | `ls nvme 0:1 /boot` | 파일이 없으면 `Failed to load '/boot/Image'`, 파일 시스템을 못 읽으면 `**` 줄 없이 `Can't set block device`만 출력 | 경로, 파일 시스템 드라이버와 포맷 |
| 5. 주소 변수가 있는가 | `printenv fdt_addr_r` | `load`의 사용법만 출력 | 보드의 환경 변수 |

1번은 건너뛰기 쉽습니다. 드라이버가 빌드에 없어도 `load nvme 0:1 ...`은 2번과 같은 `Bad device specification`을 냅니다. `nvme`라고만 쳐 보면 둘이 구분됩니다. 명령이 있으면 사용법이 나오고, 없으면 `Unknown command`가 나옵니다. 명령은 있는데 `nvme scan` 뒤에도 장치가 없으면 PCIe 컨트롤러의 드라이버도 확인합니다. 이 QEMU 빌드에서 `mmc list`가 `Unknown command 'mmc'`로 끝나는 것도 설정에서 MMC를 켜지 않았기 때문입니다.

앞의 네 단계는 저장 장치와 관련이 있고 다섯째는 관련이 없습니다. 그래서 장치를 바꾸며 다른 보드의 명령까지 가져왔을 때 다섯째를 가장 늦게 의심하게 됩니다.

### 장치: 스캔해야 보입니다

SATA는 U-Boot에서 `scsi` 명령으로 다룹니다. SATA 컨트롤러인 AHCI의 드라이버가 SCSI 계층 아래에 붙어 있기 때문입니다.

```text
=> scsi scan
scanning bus for devices...
Target spinup took 0 ms.
SATA link 1 timeout.
...
SATA link 5 timeout.
AHCI 0001.0000 32 slots 6 ports 1.5 Gbps 0x3f impl SATA mode
flags: 64bit ncq only
  Device 0: (0:0) Vendor: ATA Prod.: QEMU HARDDISK Rev: 2.5+
            Type: Hard Disk
            Capacity: 64.0 MB = 0.0 GB (131072 x 512)
```

`SATA link timeout`은 오류처럼 보이지만 정상입니다. 이 컨트롤러에는 포트가 여섯 개 있고 디스크는 0번에만 달았습니다. 나머지 다섯 포트에 아무것도 없다는 뜻입니다. 디스크를 꽂은 포트에서 나온다면 그때 케이블과 전원을 봅니다.

NVMe와 virtio도 이름만 다릅니다.

```text
=> nvme scan
=> nvme info
Device 0: Vendor: 0x1b36 Rev: 11.1.3   Prod: deadbeef
            Type: Hard Disk
            Capacity: 64.0 MB = 0.0 GB (131072 x 512)
=> virtio scan
=> virtio info
Device 0: QEMU VirtIO Block Device
            Type: Hard Disk
            Capacity: 64.0 MB = 0.0 GB (131072 x 512)
```

여기서 용량을 읽습니다. `131072 x 512`는 512바이트 블록이 131,072개, 곧 64 MB라는 뜻입니다. 장치가 여럿일 때 번호를 잘못 골랐는지 이 값으로 알 수 있습니다. 블록이 언제나 512바이트인 것은 아닙니다. QEMU에 4 KB 블록을 쓰는 8 MB짜리 NVMe를 따로 달았더니 `2048 x 4096`으로 나왔습니다. 블록 번호로 읽고 쓰는 명령이라면 같은 숫자가 여덟 배 떨어진 곳을 가리키게 됩니다.

### 파티션과 파일: 이때부터 같습니다

장치를 찾은 뒤에는 모두 같은 코드를 씁니다. U-Boot는 eMMC, SD, SATA, NVMe, USB, virtio를 **블록 장치(block device)** 라는 한 종류로 다루기 때문입니다.

```text
=> part list scsi 0

Partition Map for SCSI device 0  --   Partition Type: EFI

Part	Start LBA	End LBA		Name
	Attributes
	Type GUID
	Partition GUID
  1	0x00000800	0x000187ff	"boot"
	attrs:	0x0000000000000000
	type:	0fc63daf-8483-4772-8e79-3d69d8477de4
	guid:	b1986114-8420-4843-891c-805c52c7b5e4
  2	0x00018800	0x0001ffde	"data"
...
```

`Partition Type: EFI`는 파티션 표가 GPT(GUID Partition Table)라는 뜻입니다. LBA(Logical Block Address)는 블록 번호이므로 첫 파티션은 `0x800` × 512바이트, 곧 1 MB에서 시작합니다. 같은 디스크를 NVMe로 달고 `part list nvme 0`을 실행해도 파티션의 위치가 같았습니다.

파일은 `<종류> <장치>:<파티션>`으로 가리킵니다.

```text
=> ls scsi 0:1 /boot
<DIR>       1024 .
<DIR>       1024 ..
         1048576 board.dtb
              35 hello.txt
=> load virtio 0:1 ${kernel_addr_r} /boot/hello.txt
35 bytes read in 4 ms (7.8 KiB/s)
=> md.b ${kernel_addr_r} 0x23
40400000: 68 65 6c 6c 6f 20 66 72 6f 6d 20 65 78 74 34 20  hello from ext4
40400010: 6f 6e 20 47 50 54 20 70 61 72 74 69 74 69 6f 6e  on GPT partition
40400020: 20 31 0a                                          1.
```

SATA로 목록을 보고 virtio로 읽었는데 내용이 같습니다. 그러니 부팅 명령에서 바꿀 것은 `scsi`라는 단어 하나가 맞습니다. 단, 위의 표에서 1번과 2번이 되어 있을 때의 이야기입니다. `nvme scan`을 빠뜨리면 아직 장치가 없으므로 `Bad device specification`이 나옵니다.

자동 부팅을 쓴다면 순서도 봅니다. U-Boot는 `boot_targets`에 [적힌 순서대로](https://github.com/u-boot/u-boot/blob/v2024.04/doc/develop/bootstd.rst) 장치를 찾습니다.

```text
=> printenv boot_targets
boot_targets=qfw usb scsi virtio nvme dhcp
```

SATA와 NVMe에 모두 커널이 있으면 앞에 있는 `scsi`가 선택됩니다. NVMe로 옮긴 뒤에도 옛 커널이 뜬다면 `load`가 아니라 이 순서가 원인입니다. 옛 디스크를 떼거나 `nvme`를 앞에 적습니다.

### 주소 변수: 비었다고 알려 주지 않습니다

이제 사용법만 나오던 경우입니다. 장치와 파일이 모두 맞는데 이렇게 실패했습니다.

```text
=> load scsi 0:1 ${fdt_addr_r} /boot/board.dtb
load - load binary file from a filesystem

Usage:
load <interface> [<dev[:part]> [<addr> [<filename> [bytes [pos]]]]]
...
=> fdt addr ${fdt_addr_r}
=> fdt header
No FDT memory address configured. Please configure
the FDT address via "fdt addr <address>" command.
Aborting!
```

원인은 `fdt_addr_r`이 없다는 것입니다. 없는 변수는 빈 글자로 바뀌므로 U-Boot가 받은 명령은 `load scsi 0:1 /boot/board.dtb`입니다. 주소가 올 자리에 경로가 왔고, 16진수로 읽을 수 없으니 [사용법을 출력하고 끝냅니다](https://github.com/u-boot/u-boot/blob/v2024.04/fs/fs.c#L746-L760). 어느 변수가 비었는지는 말해 주지 않습니다.

그다음 줄은 더 조용합니다. `fdt addr`은 주소 없이 실행되어 **아무 메시지도 내지 않았고**, `fdt header`에서야 실패가 보입니다.

`kernel_addr_r`과 `fdt_addr_r`은 [관례로 정한 이름](https://github.com/u-boot/u-boot/blob/v2024.04/doc/usage/environment.rst)일 뿐이고 값은 보드가 정합니다. QEMU 보드의 기본 환경에는 QEMU가 만든 DTB의 주소인 `fdt_addr`은 있지만 `fdt_addr_r`은 없습니다. 값을 정하고 다시 실행하면 됩니다.

```text
=> echo [${fdt_addr_r}]
[]
=> setenv fdt_addr_r 0x43e00000
=> load scsi 0:1 ${fdt_addr_r} /boot/board.dtb
1048576 bytes read in 5 ms (200 MiB/s)
=> printenv filesize
filesize=100000
=> fdt addr ${fdt_addr_r}
Working FDT set to 43e00000
=> fdt header
magic:			0xd00dfeed
totalsize:		0x100000 (1048576)
...
```

`0x43e00000`은 커널을 두는 `0x40400000`과 initramfs를 두는 `0x44000000` 사이에서 골랐습니다. DTB는 8바이트로 나누어떨어지는 주소에 두어야 합니다.

`filesize`에는 함정이 하나 더 있습니다. 값은 16진수이고(`0x100000`은 1,048,576), `load`가 [성공했을 때만 바뀝니다](https://github.com/u-boot/u-boot/blob/v2024.04/fs/fs.c#L787-L807). 실패하면 앞에서 읽은 파일의 크기가 그대로 남습니다. 실패를 확인하지 않고 다음 명령에서 `${filesize}`를 쓰면 엉뚱한 크기로 복사하거나 기록합니다.

그래서 부팅 명령에는 두 가지를 넣습니다. 변수가 있는지 먼저 확인하고, 명령을 `&&`로 이어 실패하면 멈추게 합니다.

```text
setenv load_kernel 'load nvme 0:1 ${kernel_addr_r} /boot/Image'
setenv load_fdt 'load nvme 0:1 ${fdt_addr_r} /boot/board.dtb'
setenv boot_nvme 'nvme scan && run load_kernel && run load_fdt && booti ${kernel_addr_r} - ${fdt_addr_r}'
setenv bootcmd 'if test -n "${fdt_addr_r}"; then run boot_nvme; else echo fdt_addr_r is not set; fi'
```

작은따옴표로 감싸야 변수가 저장할 때가 아니라 실행할 때 값으로 바뀝니다. `nvme scan`도 명령 안에 넣습니다. 손으로 스캔해 둔 상태에서는 이것이 빠져도 성공하지만, 재부팅하면 장치가 다시 보이지 않아 `Bad device specification`으로 실패합니다. 그래서 `saveenv`를 하기 전에 보드를 재부팅하고, 스캔하지 않은 상태에서 네 줄을 입력해 `run bootcmd`로 시험합니다. 저장하지 않았다면 재부팅으로 되돌아갑니다. 이 네 줄은 보드에서 실행해 본 것이 아닙니다.

## 매체마다 다른 것은 쓰기입니다

읽기만 한다면 여기까지로 충분합니다. 커널을 갱신하거나 부트로더를 바꾸려고 쓰기 시작하면 매체의 차이가 드러납니다.

| 매체 | 명령 | 쓰기 전에 지워야 하나 | 불량 블록은 누가 처리하나 |
| --- | --- | --- | --- |
| eMMC, SD | `mmc` | 아니오 | 장치 안의 컨트롤러 |
| SATA, NVMe | `scsi`, `nvme` | 아니오 | 장치 안의 컨트롤러 |
| raw NAND | `nand` | 예 | 소프트웨어 |
| SPI NOR | `sf` | 0을 1로 되돌릴 때 | 대개 해당 없음 |
| parallel NOR | `flinfo`, `erase`, `cp` | 0을 1로 되돌릴 때 | 대개 해당 없음 |

eMMC와 SSD 안에 든 것도 NAND flash입니다. 다만 안에 든 컨트롤러가 지우기와 불량 블록을 감추고 "아무 블록이나 덮어써도 되는 디스크"처럼 보여 줍니다. raw NAND와 NOR에는 그 컨트롤러가 없습니다. Linux와 U-Boot는 이런 부품을 블록 장치와 구분해 MTD(Memory Technology Device)로 다룹니다.

### eMMC: 디스크가 여러 개 들어 있습니다

eMMC는 블록 장치라서 앞의 다섯 단계가 그대로 통합니다. 다른 점은 부품 하나에 영역이 여럿이라는 것입니다. 파일이 있는 user area와 별도로 boot partition이 두 개 있습니다. GPT로 나눈 파티션이 아니라 부품이 처음부터 나눠 둔 영역입니다.

ROM이 어느 영역에서 첫 펌웨어를 읽을지는 `PARTITION_CONFIG` 레지스터가 정합니다. `mmc partconf <장치>`는 현재 값을 보여 줍니다.

| `boot_partition` | 뜻 ([v2024.04 `mmc.rst`](https://github.com/u-boot/u-boot/blob/v2024.04/doc/usage/cmd/mmc.rst)) |
| --- | --- |
| `0x0` | eMMC로 부팅하지 않음 (기본값) |
| `0x1` | boot partition 1 |
| `0x2` | boot partition 2 |
| `0x7` | user area |

부트로더를 새로 썼는데 옛 버전이 뜬다면 이 값과 쓴 곳이 다른지 봅니다. 쓰기 전에는 대상이 맞는지 세 가지를 확인합니다.

```text
=> mmc list
=> mmc dev 2
=> mmc info
=> mmc partconf 2
```

`mmc list`로 번호를 보고, `mmc info`의 용량과 종류로 그 번호가 정말 eMMC인지 확인합니다. SD 카드와 eMMC의 번호는 보드마다 다릅니다. 예의 `2`를 그대로 쓰지 않습니다.

> ⚠️ `mmc partconf`에 값을 셋 더 주면 레지스터가 **바뀝니다**. 전원을 꺼도 남습니다. ROM이 요구하는 값을 SoC 문서에서 확인한 뒤에만 씁니다. 잘못 바꾸면 ROM이 첫 펌웨어를 찾지 못해 USB 다운로드([Ch 12](/blog/embedded/bootloader/chapter12-usb-boot))로만 되살릴 수 있습니다. USB로 들어가는 방법을 먼저 시험해 두고 바꿉니다. `mmc rst-function`은 한 번만 쓸 수 있는 값이라 되돌릴 수 없습니다.

### NOR: 1을 0으로만 바꿀 수 있습니다

NOR flash는 지우면 모든 비트가 1이 되고, 쓰기는 1을 0으로만 바꿉니다. QEMU의 parallel NOR에서 지우지 않고 한 바이트를 이어서 써 봤습니다.

| 있던 값 | 쓴 값 | 비트의 변화 | 결과 |
| --- | --- | --- | --- |
| `0xff` | `0xf0` | 1을 0으로 | 성공 |
| `0xf0` | `0xe0` | 1을 0으로 | 성공 |
| `0xe0` | `0xf0` | 0을 1로 되돌려야 함 | `Flash not Erased` |

"쓰기 전에는 반드시 지운다"가 아니라 "0을 1로 되돌릴 때 지운다"가 정확합니다. 드라이버도 [쓰기 전에 같은 검사를 합니다](https://github.com/u-boot/u-boot/blob/v2024.04/drivers/mtd/cfi_flash.c#L791-L812). 있던 값과 쓸 값을 AND 한 결과가 쓸 값과 같으면 통과입니다.

이 규칙으로 이미지를 갱신할 때 어느 구역을 지워야 하는지 미리 알 수 있습니다. 지우는 단위를 섹터(sector)라고 하며, 한 바이트만 되돌리려고 해도 섹터 전체를 지웁니다.

```python title="needs_erase.py"
# usage: python3 needs_erase.py old.bin new.bin sector_size
import sys

old, new = (open(p, "rb").read() for p in sys.argv[1:3])
size = int(sys.argv[3], 0)
if len(old) != len(new):
    sys.exit(f"sizes differ: {len(old)} and {len(new)} bytes")
for start in range(0, len(new), size):
    a, b = old[start:start + size], new[start:start + size]
    if a == b:
        action = "keep"
    elif all(x & y == y for x, y in zip(a, b)):    # only 1 -> 0 changes
        action = "program"
    else:
        action = "erase, then program"
    print(f"{start:#08x}  {action}")
```

섹터 네 개짜리 파일 두 개로 돌려 봤습니다. 1번 섹터는 `f0`을 `e0`으로, 2번은 `e0`을 `f0`으로 바꿨고, 3번은 빈 곳에 글자를 넣었습니다.

```text
$ python3 needs_erase.py old.bin new.bin 0x20000
0x000000  keep
0x020000  program
0x040000  erase, then program
0x060000  program
```

`old.bin`은 flash에서 읽어 낸 현재 내용이어야 합니다. 예전에 구운 파일을 쓰면 그사이 바뀐 것을 놓칩니다. 이 규칙은 비트마다 다시 쓸 수 있는 NOR에만 맞습니다. ECC(오류 정정 코드)를 함께 저장하는 부품이나 일부 마이크로컨트롤러의 내장 flash는 한 번 쓴 자리에 다시 쓰지 못하게 합니다. 부품 문서에서 확인하고, 모르면 지우고 씁니다. 섹터 크기가 섞인 부품이라면 구역마다 나눠 실행합니다.

섹터의 크기와 보호 상태는 `flinfo`가 보여 줍니다.

```text
=> flinfo

Bank # 1: CFI conformant flash (16 x 16)  Size: 32 MB in 256 Sectors
  Intel Extended command set, Manufacturer ID: 0x89, Device ID: 0x0018
  Erase timeout: 16384 ms, write timeout: 3 ms
  Buffer write timeout: 3 ms, buffer size: 2048 bytes

  Sector Start Addresses:
  00000000   RO   00020000   RO   00040000   RO   00060000   RO   00080000   RO
  000A0000   RO   000C0000   RO   000E0000   RO   00100000        00120000
...
Bank # 2: CFI conformant flash (16 x 16)  Size: 32 MB in 256 Sectors
...
  04000000   RO   04020000   RO   04040000        04060000        04080000
```

시작 주소가 `0x20000`씩 늘어나므로 섹터는 128 KB입니다. `RO`는 U-Boot가 스스로 걸어 둔 쓰기 보호입니다. 첫 번째 칩의 앞 1 MB는 U-Boot 자신이고, 두 번째 칩의 앞 256 KB는 환경 변수입니다.

> ⚠️ `protect off`로 `RO`를 풀면 U-Boot 자신을 지울 수 있습니다. 지운 뒤 전원이 꺼지면 그 flash로는 더 부팅하지 못합니다. 지우기 전에 `flinfo`로 주소가 어느 칩의 어느 섹터인지 확인하고, 디버거나 다른 부트 장치로 되살릴 방법이 있을 때만 풉니다.

SPI NOR는 `sf probe`로 칩을 고른 다음 `sf read`, `sf erase`, `sf write`를 씁니다. 고르지 않고 쓰면 ``No SPI flash selected. Please run `sf probe'``가 나옵니다. `sf probe`가 찍는 칩 이름과 크기를 회로도와 비교한 뒤 지웁니다.

### raw NAND: 불량 블록을 세면서 읽습니다

NAND는 새 부품에도 불량 블록이 있습니다. `nand bad`가 그 목록을 보여 줍니다. U-Boot의 `nand read`와 `nand write`는 [불량 블록을 건너뜁니다](https://github.com/u-boot/u-boot/blob/v2024.04/cmd/nand.c#L929-L957). 그래서 파일 위치를 주소로 계산하면 안 됩니다. 앞에 불량 블록이 하나 생기면 뒤의 내용이 한 블록씩 밀리기 때문입니다.

부트로더처럼 ROM이 읽는 것만 고정된 자리에 두고, 나머지는 UBI라는 계층에 맡깁니다. UBI는 불량 블록을 피하고 지우기 횟수를 고르게 나눕니다. 대신 용량을 조금 씁니다. 얼마나 쓰는지는 [Ch 28](/blog/embedded/bootloader/chapter28-flash-layout)에서 잽니다.

> ⚠️ `nand scrub`은 공장에서 찍은 불량 표시까지 지웁니다. 지우면 어느 블록이 불량이었는지 알 수 없게 됩니다. 불량 목록이 이상해 보여도 이 명령으로 해결하지 않습니다.

## 옮기기 전에 확인할 것

저장 장치를 바꿀 때는 읽는 쪽과 쓰는 쪽을 따로 확인합니다.

| 옮겨 갈 곳 | 바뀌는 것 | 그대로인 것 |
| --- | --- | --- |
| 다른 블록 장치 | 드라이버 설정, 스캔 명령, 종류 이름, `boot_targets` | `load`, 파티션, 파일 경로 |
| eMMC | 위의 것과 함께 boot partition, ROM이 읽는 위치 | `load`, 파티션, 파일 경로 |
| raw NAND | 거의 전부. UBI와 그 위의 파일 시스템으로 다시 설계 | 커널과 DTB 파일 |
| NOR | 지우기와 쓰기 절차, 고정된 주소 | 커널과 DTB 파일 |

커널의 `root=`도 함께 바꿉니다. U-Boot가 `nvme`로 커널을 읽었다고 해서 커널이 root를 NVMe에서 찾는 것은 아닙니다. 장치 이름 대신 `root=PARTUUID=...`를 쓰면 블록 장치끼리 옮길 때 고치지 않아도 됩니다.

## 정리

- `load`가 실패하면 명령, 장치, 파티션, 파일, 주소 변수의 순서로 확인합니다. 사용법만 나오면 빈 변수를 의심합니다.
- 블록 장치끼리 옮길 때는 종류 이름과 스캔 명령, 자동 부팅 순서를 바꿉니다.
- `filesize`는 16진수이고 실패해도 옛 값이 남습니다. 명령을 `&&`로 잇습니다.
- eMMC에 쓰기 전에는 번호, 용량, `partconf`를 확인하고, 되살릴 방법을 먼저 시험합니다.
- NOR는 0을 1로 되돌릴 때 섹터를 지웁니다. NAND는 불량 블록 때문에 UBI에 맡깁니다.

## 다음 장 예고

다음 글에서는 저장 장치 대신 네트워크에서 커널을 받습니다. `dhcp` 명령이 주소만 받지 않고 파일까지 받으려 하는 이유와, 전송이 느린 원인을 같은 QEMU에서 확인합니다.

## 관련 항목

- [Ch 11: 네트워크 부트](/blog/embedded/bootloader/chapter11-network-boot) — 저장 장치에 쓰지 않고 커널을 바꿔 가며 시험하는 방법
- [Ch 12: USB 부트와 download mode](/blog/embedded/bootloader/chapter12-usb-boot) — eMMC에 잘못 썼을 때 되살리는 길
- [Ch 13: 환경 변수와 bootcmd](/blog/embedded/bootloader/chapter13-env-bootcmd) — 여기서 고친 명령을 저장하고, 옛 값이 남는 문제를 피하는 방법
- [Ch 28: Flash 레이아웃](/blog/embedded/bootloader/chapter28-flash-layout) — 부트로더와 환경 변수, 파티션의 자리를 겹치지 않게 정하는 방법
- [Buildroot Ch 8: 파일 시스템](/blog/embedded/buildroot/chapter08-filesystems) — 매체에 맞는 root 파일 시스템을 고르는 방법
- [Infineon: NOR Flash FAQ](https://community.infineon.com/t5/Knowledge-Base-Articles/NOR-Flash-FAQs/ta-p/255345) — 지우기와 쓰기가 비트를 바꾸는 방향
