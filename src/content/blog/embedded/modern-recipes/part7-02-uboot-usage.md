---
title: "U-Boot 활용 — bootcmd·env·tftp·boot.scr 분석"
slug: "embedded/modern-recipes/part7-02-uboot-usage"
date: 2026-04-16T09:01:00
description: "커널을 고칠 때마다 저장 장치에 쓰지 않고 TFTP로 받아 켜는 보드를 만듭니다. 받기에 실패했을 때 옛 커널이 뜨는 실수를 막고, boot.scr로 부팅 절차를 PC로 옮깁니다."
series: "Modern Embedded Recipes"
seriesOrder: 76
tags: [recipes, linux, u-boot]
topics: ["embedded"]
---

## 한 줄 요약

> **"커널을 고치는 동안에는 저장 장치에 쓰지 말고 네트워크로 받아 켭니다. 그리고 받기에 실패했을 때 무엇이 뜨는지 미리 정해 둡니다."**

## 어떤 상황에서 쓰나

보드의 커널 드라이버를 고치고 있습니다. 한 줄을 고칠 때마다 SD 카드를 뽑아 PC에 꽂고, `Image`를 복사하고, 다시 보드에 꽂습니다. 고치는 시간보다 카드를 옮기는 시간이 길어집니다.

U-Boot는 커널을 실행하기 전에 네트워크에서 파일을 받을 수 있습니다. PC의 폴더에 새 `Image`를 두고 보드를 리셋하면 끝나게 만들어 봅니다. 이 글은 네 단계로 갑니다.

1. 명령을 손으로 쳐서 한 번 부팅합니다.
2. 그 명령을 변수에 담아 켜면 저절로 실행되게 합니다.
3. PC가 꺼져 있을 때도 보드가 켜지게 합니다.
4. 부팅 절차 자체를 PC의 파일로 옮깁니다.

예제 보드는 QEMU의 `virt`입니다. 실물 보드에서 달라지는 것은 [따로 모았습니다](#실물-보드에서-달라지는-것).

## 실습 환경

U-Boot v2025.04를 `qemu_arm64_defconfig`로 빌드했습니다(Debian 13 arm64, gcc 14.2.0). 커널은 Linux v6.12의 arm64 `defconfig`이고, QEMU는 11.1.3입니다. 따로 밝히지 않은 출력은 이 환경에서 나온 것입니다.

명령을 `&&`와 `||`로 잇는 부분은 다른 방법으로 확인했습니다. U-Boot v2025.04의 명령 해석기(기본값인 `common/cli_hush.c`)만 떼어 PC에서 컴파일하고, `dhcp`·`tftp`·`booti` 자리에는 성공과 실패를 마음대로 정하는 가짜 명령을 넣었습니다. 어떤 명령이 어떤 순서로 실행되는지는 이 방법으로 알 수 있지만, 실제 전송과 부팅은 일어나지 않습니다.

```bash
truncate -s 64m flash1.img
qemu-system-aarch64 -M virt -cpu cortex-a57 -m 1G -nographic \
  -bios u-boot.bin -drive if=pflash,format=raw,index=1,file=flash1.img \
  -nic user,model=virtio-net-pci,tftp=$PWD/tftp
```

`flash1.img`는 U-Boot의 설정이 저장되는 플래시입니다. 마지막 줄의 `tftp=`는 QEMU 안에 TFTP 서버를 띄웁니다. TFTP(Trivial File Transfer Protocol)는 이름만 대면 파일을 보내 주는 단순한 전송 방식입니다. 보드에서 본 서버 주소는 `10.0.2.2`이고, `tftp` 폴더에 넣은 파일이 그대로 보입니다. 커널 `Image`와, 루트 파일 시스템으로 쓸 작은 압축 파일 `initramfs.cpio.gz`를 넣었습니다.

`initramfs.cpio.gz`는 정적으로 빌드한 busybox와 `/init` 스크립트를 `cpio`로 묶은 것입니다. 만드는 명령은 [7-01의 재현 절](/blog/embedded/modern-recipes/part7-01-linux-boot-flow#qemu-virt에서-커널-쪽-줄-재현하기)에서 "arm64 busybox"로 시작하는 부분입니다. 거기서 나온 `initramfs-good.cpio.gz`의 이름을 바꿔 `tftp` 폴더에 둡니다. 그 명령은 PC에 설치된 `/bin/busybox`를 복사하므로 arm64 Linux에서 실행합니다. x86 PC에서 만들면 `/init`을 실행하지 못해 커널이 패닉합니다.

## 1단계: 손으로 한 번 부팅합니다

켜자마자 아무 키나 누르면 자동 부팅이 멈추고 `=>` 프롬프트가 나옵니다. 먼저 주소를 받습니다.

```text
=> setenv autoload no
=> dhcp
BOOTP broadcast 1
DHCP client bound to address 10.0.2.15 (2 ms)
=> printenv ipaddr serverip
ipaddr=10.0.2.15
serverip=10.0.2.2
```

`autoload no`가 없으면 `dhcp`는 주소를 받은 뒤 파일까지 받으려 합니다. 주소만 필요하므로 꺼 둡니다.

이제 두 파일을 받아 실행합니다. 받을 자리는 U-Boot가 미리 정해 둔 변수에 있습니다.

```text
=> printenv kernel_addr_r ramdisk_addr_r
kernel_addr_r=0x40400000
ramdisk_addr_r=0x44000000
=> setenv bootargs console=ttyAMA0 rdinit=/init
=> tftp ${kernel_addr_r} Image
=> tftp ${ramdisk_addr_r} initramfs.cpio.gz
=> booti ${kernel_addr_r} ${ramdisk_addr_r}:${filesize} ${fdtcontroladdr}
```

| 부분 | 뜻 |
|---|---|
| `bootargs` | 커널에 넘길 명령줄. 콘솔 장치와 처음 실행할 프로그램 |
| `booti` | arm64 `Image`를 실행하는 명령. 인자는 커널, 초기 루트 파일 시스템, 디바이스 트리 |
| `${filesize}` | **바로 앞에** 받은 파일의 크기. 그래서 `initramfs`를 마지막에 받습니다 |
| `${fdtcontroladdr}` | U-Boot가 지금 쓰고 있는 디바이스 트리의 주소. QEMU가 만들어 준 것이라 따로 받지 않습니다 |

세 명령의 출력은 [4단계](#4단계-부팅-절차를-pc의-파일로-옮깁니다)에서 같은 명령을 스크립트로 실행하며 봅니다.

디바이스 트리는 보드에 어떤 장치가 어디에 있는지 적은 표입니다. 자세한 것은 [7-03](/blog/embedded/modern-recipes/part7-03-device-tree-basics)에서 봅니다.

## 2단계: 켜면 저절로 실행되게 합니다

U-Boot의 설정은 `이름=값`으로 된 환경 변수입니다. 켜고 나서 아무 키도 누르지 않으면 `bootdelay` 초를 기다린 뒤 `bootcmd`에 담긴 명령을 실행합니다. 그러니 앞의 명령을 변수에 담고 `bootcmd`에서 부르면 됩니다.

```text
=> setenv netboot 'setenv autoload no; dhcp && tftp ${kernel_addr_r} Image && tftp ${ramdisk_addr_r} initramfs.cpio.gz && setenv bootargs console=ttyAMA0 rdinit=/init && booti ${kernel_addr_r} ${ramdisk_addr_r}:${filesize} ${fdtcontroladdr}'
=> run netboot
```

`run netboot`로 먼저 확인하고, 되면 `bootcmd`에 넣습니다. `bootargs`는 두 파일을 다 받은 뒤에 정합니다. 앞에서 정하면 받기에 실패했을 때 이 명령줄이 메모리에 남아, 저장 장치에 있는 다른 시스템의 부팅에 섞일 수 있습니다.

### 작은따옴표로 감쌉니다

따옴표를 빼면 엉뚱한 일이 생깁니다. 직접 해 본 결과입니다.

```text
=> setenv cmdtest echo first; echo second
second
=> printenv cmdtest
cmdtest=echo first
=> setenv cmdtest 'echo first; echo second'
=> printenv cmdtest
cmdtest=echo first; echo second
```

`;`에서 명령이 끊겨 뒷부분은 저장되지 않고 그 자리에서 실행됐습니다. 뒷부분이 `reset`이었다면 보드가 바로 재시작합니다. 큰따옴표는 이 문제는 막지만 `${filesize}`를 저장하는 순간의 값으로 바꿔 버립니다. 나중에 실행할 명령은 작은따옴표로 감쌉니다. 두 따옴표를 비교한 출력은 [Bootloader 13장](/blog/embedded/bootloader/chapter13-env-bootcmd)에 있습니다.

공백도 주의합니다. 따옴표 없이 `setenv x a   b`라고 하면 `x=a b`가 됩니다. 연속된 공백은 한 칸으로 줄어듭니다.

### setenv는 메모리만 바꿉니다

`setenv`로 바꾼 값은 `saveenv`를 해야 저장 장치에 남습니다.

```text
=> setenv greeting "hello world"
=> saveenv
Saving Environment to Flash... Un-Protected 2 sectors
Erasing Flash...
.. done
Erased 2 sectors
Writing to Flash... done
Protected 2 sectors
OK
```

같은 `flash1.img`로 다시 켜면 `Loading Environment from Flash... OK`가 나오고 `greeting`이 남아 있습니다. 저장한 적이 없는 새 플래시라면 이 자리에 `*** Warning - bad CRC, using default environment`가 나옵니다. 고장이 아니라 저장된 값이 없으니 기본값을 쓴다는 뜻입니다.

`saveenv`는 방금 바꾼 변수만이 아니라 **지금 메모리에 있는 변수를 모두** 저장합니다. `dhcp`가 채운 `ipaddr`와 `serverip`도 함께 들어갑니다. 저장하기 전에 `printenv`로 한 번 훑습니다.

> ⚠️ `env default -a`는 메모리의 변수를 기본값으로 되돌립니다. 이어서 `saveenv`까지 하면 저장돼 있던 값은 되돌릴 수 없습니다. 실물 보드에서는 MAC 주소 같은 보드별 값이 여기 있을 수 있으니, `printenv` 출력을 먼저 파일로 남깁니다.

## 3단계: 받기에 실패했을 때를 정합니다

명령을 `;`로 이어도 평소에는 잘 됩니다. 문제는 실패한 날 드러납니다. `;`는 앞 명령이 실패해도 다음 명령을 실행합니다. 파일 이름을 잘못 적었거나 PC가 꺼져 있으면 `tftp`는 실패하는데, `booti`는 그대로 실행됩니다. 메모리에 지난번에 받은 커널이 남아 있다면 **옛 커널이 멀쩡하게 부팅됩니다.** 고친 코드가 왜 효과가 없는지 한참을 찾게 됩니다.

![받기에 실패했을 때의 두 결과. 세미콜론으로 이으면 tftp가 실패해도 booti가 실행돼 메모리에 남은 옛 커널이 뜬다. 앰퍼샌드 두 개로 이으면 booti를 건너뛰고 저장 장치의 커널로 부팅한다](/images/blog/modern-recipes/diagrams/part7-02-netboot-chain.svg)

`&&`는 앞이 성공했을 때만 다음으로 갑니다. `tftp`는 실패하면 실패를 돌려주므로(`cmd/net.c`의 `netboot_common()`) 거기서 멈춥니다. 전체가 실패했을 때 할 일은 `||` 뒤에 둡니다.

```text
=> setenv bootcmd 'run netboot || bootflow scan -lb'
=> saveenv
```

`bootflow scan -lb`는 이 보드의 원래 `bootcmd`입니다. 저장 장치를 차례로 훑어 부팅할 수 있는 것을 찾습니다. 다른 보드라면 `printenv bootcmd`로 나온 원래 값을 `||` 뒤에 넣습니다.

명령 해석기에서 `tftp Image`를 실패하게 두고 실행한 순서입니다. 대괄호는 가짜 명령이 찍은 줄입니다.

```text
=> run bootcmd
  [ok dhcp]
  [FAIL tftp 0x40400000 Image]
  [ok bootflow scan -lb]
```

`dhcp`, 둘째 `tftp`, `booti`를 차례로 실패시켜도 모두 `bootflow`로 넘어갔습니다.

### 한 줄에 풀어 쓰면 넘어가지 않습니다

`netboot`를 변수로 나눈 데는 이유가 있습니다. 같은 명령을 `bootcmd` 한 줄에 풀어 쓰면 이렇게 됩니다.

```text
=> dhcp && tftp ${kernel_addr_r} Image && booti ${kernel_addr_r} || bootflow scan -lb
  [ok dhcp]
  [FAIL tftp 0x40400000 Image]
```

**`||` 뒤가 실행되지 않았습니다.** Linux의 `bash`라면 `bootflow`까지 갔을 것입니다. U-Boot가 기본으로 쓰는 해석기는 `&&` 앞이 실패하면 다음 `;`가 나올 때까지 모두 건너뜁니다(`run_list_real()`). `||`도 예외가 아닙니다. 그래서 `&&`로 이은 묶음은 변수에 담고, 밖에서 `run 이름 || 대비책`으로 부릅니다. 새 해석기(`CONFIG_HUSH_MODERN_PARSER`)를 골라 빌드한 U-Boot는 `bash`처럼 `||` 뒤를 실행합니다. 같은 줄을 v2025.04와 v2026.10의 새 해석기에 넣어 확인했습니다. 두 버전 모두 기본값은 옛 해석기이고, 변수로 나눈 모양은 어느 쪽에서도 `bootflow`로 넘어갑니다.

### 이 방법으로 막지 못하는 것

- **넘어가기까지 시간이 걸립니다.** 무엇이 꺼졌는지에 따라 다릅니다. v2025.04의 기본값으로 계산한 시간이고 재어 본 값은 아닙니다.

  | 응답하지 않는 것 | 기다리는 시간 | 끝날 때 나오는 말 |
  |---|---|---|
  | DHCP 서버 | 약 30초 | `Retry time exceeded` |
  | TFTP를 켜 둔 PC 자체 | 4 × 5 = 약 20초 | `ARP Retry count exceeded` |
  | PC는 켜져 있고 TFTP 서버만 | 11 × 5 = 약 55초 | `Retry count exceeded` |

  파일만 없을 때는 서버가 곧바로 알려 주므로 기다리지 않습니다. 환경 변수 `netretry`가 `yes`인 보드는 첫째와 셋째 경우에 끝없이 다시 시도하므로 `||` 뒤로 가지 않습니다(`net/net.c`의 `net_start_again()`).
- **덜 복사된 파일은 거르지 못합니다.** 새 `Image`를 TFTP 폴더에 복사하는 도중에 보드를 켜면 0바이트나 앞부분만 있는 파일을 받을 수 있습니다. U-Boot는 0바이트를 받아도 성공으로 치므로(`cmd/net.c`) `booti`가 메모리에 남은 옛 커널을 실행할 수 있습니다. 앞부분만 받아도 `booti`는 헤더의 표시만 확인하고 실행합니다. 다른 이름으로 복사한 뒤 같은 폴더에서 이름을 바꾸면 이런 틈이 없습니다. 아래의 `/srv/tftp`는 자기 TFTP 폴더로 바꿉니다.

  ```bash
  cp Image /srv/tftp/Image.new && mv /srv/tftp/Image.new /srv/tftp/Image
  ```

- **커널이 뜬 뒤의 실패는 잡지 못합니다.** `booti`가 성공하면 U-Boot는 사라집니다. 새 커널이 패닉을 내면 `||` 뒤로 돌아올 수 없습니다. 개발 중에는 리셋하고 키를 눌러 프롬프트에서 `bootflow scan -lb`를 직접 칩니다. 제품이라면 [부팅 횟수를 세는 방법](#제품에서는-실패-횟수를-셉니다)이 필요합니다.

그래서 개발하는 동안에는 `bootdelay`를 0으로 만들지 않습니다. 0이어도 키로 멈출 수는 있지만 때를 맞추기 어렵습니다. `-2`로 두면 키를 아예 보지 않습니다(`boot/Kconfig`).

## 4단계: 부팅 절차를 PC의 파일로 옮깁니다

커널 명령줄에 옵션 하나를 더할 때마다 보드의 콘솔에서 `setenv`를 하고 저장하는 것도 번거롭습니다. 명령을 파일로 만들어 커널과 같은 폴더에 두면 보드의 변수는 그대로 두고 PC에서만 고칠 수 있습니다. 먼저 한 줄에 명령 하나씩 적어 동작을 봅니다. 이 판은 받기에 실패해도 다음 줄로 갑니다. 계속 쓸 `boot.cmd`는 이 절의 끝에 있는 `&&` 판입니다.

```text title="boot.cmd (연습용)"
echo "boot.scr: loading Image and initramfs over TFTP"
setenv bootargs console=ttyAMA0 rdinit=/init
tftp ${kernel_addr_r} Image
tftp ${ramdisk_addr_r} initramfs.cpio.gz
booti ${kernel_addr_r} ${ramdisk_addr_r}:${filesize} ${fdtcontroladdr}
```

텍스트 파일은 바로 실행되지 않습니다. U-Boot를 빌드할 때 함께 생기는 `mkimage`로 헤더를 붙입니다.

```bash
tools/mkimage -A arm64 -O linux -T script -C none -d boot.cmd boot.scr
```

보드에서는 이 파일을 받아 `source`로 실행합니다. 커널을 받는 동안의 출력은 줄였습니다.

```text
=> tftp ${scriptaddr} boot.scr
...
Bytes transferred = 312 (138 hex)
=> source ${scriptaddr}
## Executing script at 40200000
boot.scr: loading Image and initramfs over TFTP
...
Bytes transferred = 38246912 (2479a00 hex)
...
Bytes transferred = 1017676 (f874c hex)
## Flattened Device Tree blob at 7e578df0
   Booting using the fdt blob at 0x7e578df0
...
Starting kernel ...
```

```text
[    0.000000] Kernel command line: console=ttyAMA0 rdinit=/init
[    0.651217] Run /init as init process
hello from /init, PID 1
```

스크립트가 정한 명령줄이 커널까지 갔습니다. 이제 `boot.cmd`를 계속 쓸 판으로 바꿉니다. 받기와 `booti`를 `&&`로 잇고 `mkimage`를 다시 실행합니다.

```text title="boot.cmd"
tftp ${kernel_addr_r} Image && tftp ${ramdisk_addr_r} initramfs.cpio.gz && setenv bootargs console=ttyAMA0 rdinit=/init && booti ${kernel_addr_r} ${ramdisk_addr_r}:${filesize} ${fdtcontroladdr}
```

보드에서는 `netboot`를 스크립트를 받는 명령으로 바꿉니다. `bootcmd`는 3단계 그대로 둡니다.

```text
=> setenv netboot 'setenv autoload no; dhcp && tftp ${scriptaddr} boot.scr && source ${scriptaddr}'
=> saveenv
```

스크립트가 실패로 끝나면 `source`도 실패를 돌려주므로 `||` 뒤의 저장 장치로 넘어갑니다. 명령 해석기에서 스크립트 안의 `tftp Image`를 실패시켜 `bootflow`까지 가는 것을 확인했습니다.

`boot.cmd`를 고친 뒤 `mkimage`를 다시 돌리지 않으면 옛 `boot.scr`가 실행됩니다. 커널을 빌드하는 스크립트에 `mkimage` 줄을 함께 넣어 두면 잊지 않습니다.

이 파일을 SD 카드의 부팅 파티션에 두어도 됩니다. `bootflow scan`은 각 파티션의 `/`와 `/boot/`에서 `boot.scr.uimg`와 `boot.scr`를 찾습니다(`boot/bootmeth_script.c`, `boot/bootstd-uclass.c`).

## 실물 보드에서 달라지는 것

먼저 QEMU가 대신 띄워 주던 TFTP 서버를 PC에 직접 띄웁니다. Debian 13이라면 `tftpd-hpa` 패키지를 설치하고 `/srv/tftp`에 `Image`를 둡니다. 폴더를 바꾸려면 `/etc/default/tftpd-hpa`의 `TFTP_DIRECTORY`를 고칩니다. PC의 방화벽이 UDP 69번 포트를 막지 않는지도 봅니다.

명령의 순서는 같고 값이 달라집니다. 자주 바뀌는 것은 다섯 가지입니다.

| 달라지는 것 | 확인할 방법 | 할 일 |
|---|---|---|
| TFTP 서버의 주소 | `dhcp` 뒤의 `printenv serverip` | 틀리면 파일 이름에 주소를 붙임 |
| 디바이스 트리 | `printenv fdt_addr_r` | 빌드한 `.dtb`를 받아 `booti`의 셋째 인자로 넘김 |
| 콘솔 이름 | 지금 쓰는 커널의 `/proc/cmdline` | `ttyAMA0`를 그 이름으로 바꿈 |
| 루트 파일 시스템 | 같은 파일의 `root=` | `initramfs` 대신 저장 장치의 파티션을 지정 |
| 받을 자리의 크기 | 두 주소의 차이 | 커널이 그보다 작은지 확인 |

**서버 주소**는 순서가 중요합니다. `serverip`를 먼저 적고 `dhcp`를 하면, DHCP 응답에 든 주소가 적어 둔 값을 덮어씁니다. 공유기가 자기 주소를 넣어 보내면 U-Boot는 공유기에게 `Image`를 달라고 합니다. 공유기가 답하지 않으면 앞의 표처럼 약 55초를 기다립니다. v2025.04의 기본 동작이고, `CONFIG_BOOTP_PREFER_SERVERIP`를 켜면 바뀝니다(`cmd/Kconfig`). 설정을 바꾸지 않고 피하려면 파일 이름에 주소를 붙입니다.

```text
tftp ${kernel_addr_r} 192.168.0.10:Image
```

**커널만 네트워크로 받고 루트는 SD 카드의 것을 쓰는** 구성이 흔합니다. 초기 루트 파일 시스템이 없으니 그 자리에 `-`를 넣습니다.

```text
tftp ${kernel_addr_r} Image && tftp ${fdt_addr_r} board.dtb && setenv bootargs console=ttymxc1,115200 root=/dev/mmcblk1p2 rootwait && booti ${kernel_addr_r} - ${fdt_addr_r}
```

콘솔과 파티션 이름은 예입니다. 이때 커널 모듈은 여전히 SD 카드의 `/lib/modules`에서 읽습니다. 새 커널과 버전이 다르면 모듈이 올라오지 않으므로, 고치는 드라이버는 커널에 포함(`=y`)해 두거나 모듈도 함께 복사합니다.

**받을 자리**는 계산해 봅니다. 이 QEMU에서 커널은 `0x40400000`, 초기 루트 파일 시스템은 `0x44000000`에 놓입니다. 차이는 `0x3C00000`, 60 MB입니다. 이 글의 `Image`는 약 36 MB라 괜찮지만, 디버그 옵션을 켜서 60 MB를 넘으면 나중에 받는 `initramfs`가 커널의 뒷부분을 덮어씁니다. 받는 동안에는 오류가 나지 않고, `booti`가 `ERROR: RD image overlaps OS image`를 찍고 멈춥니다(`boot/bootm.c`의 `check_overlap()`). 이때는 `ramdisk_addr_r`를 더 뒤로 옮깁니다. 비교하는 크기는 파일 크기가 아니라 커널 헤더에 적힌 `image_size`입니다. 실행할 때 쓸 메모리까지 더한 값이라 파일보다 클 수 있으니 여유를 남겨 둡니다.

## 고쳤는데 그대로라면

| 본 것 | 먼저 의심할 것 | 확인 |
|---|---|---|
| 새 커널인데 동작이 옛날 그대로 | `tftp`가 실패하고 옛 커널이 뜸 | 콘솔의 `Bytes transferred`가 PC의 파일 크기와 같은지, 커널의 `uname -a` 날짜 |
| 새 커널인데 동작이 옛날 그대로 | TFTP 폴더에 복사하지 않음 | PC에서 두 파일의 체크섬 비교 |
| 스크립트를 고쳤는데 그대로 | `mkimage`를 다시 하지 않음 | `source`가 찍는 `echo` 줄에 날짜를 넣어 봄 |
| 받기에 실패한 뒤 프롬프트에서 멈춤 | `&&`와 `||`를 한 줄에 섞음 | `printenv bootcmd` |
| 다시 켜면 변수가 옛 값 | `saveenv`를 하지 않음 | 켤 때 나오는 `Loading Environment from ...` |
| `Not retrying...` | 서버에 그 이름의 파일이 없음 | 대소문자, 폴더 위치 |
| 켜고 20초~1분 뒤에야 부팅 | 네트워크를 기다리다 넘어감 | `exceeded`로 끝나는 줄을 [시간 표](#이-방법으로-막지-못하는-것)와 비교 |
| `Bad Linux ARM64 Image magic!` | 그 주소에 arm64 `Image`가 없음 | `vmlinux`를 넣지 않았는지, 받기에 실패하지 않았는지 |
| `kernel_comp_addr_r or kernel_comp_size is not provided!` | `Image.gz`처럼 압축한 커널을 넣음 | 압축하지 않은 `Image`를 넣거나 두 변수를 정함 |

첫 줄은 파일의 크기만으로 다 걸러지지 않습니다. 한 줄만 고친 커널은 크기가 같을 수 있습니다. 커널이 찍는 빌드 시각까지 봐야 확실합니다.

## 제품에서는 실패 횟수를 셉니다

현장에 나간 제품에는 키를 눌러 줄 사람이 없습니다. U-Boot는 부팅할 때마다 횟수를 세다가 정한 수를 넘으면 다른 명령을 실행할 수 있습니다. 새 펌웨어와 옛 펌웨어를 두 자리에 나눠 두고, 새것이 거듭 실패하면 옛것으로 돌아가는 방식에 씁니다. 두 자리를 나누는 구조는 [3-12](/blog/embedded/modern-recipes/part3-12-bootloader-chain)에, 전체 구성과 실행 결과는 [Bootloader 17장](/blog/embedded/bootloader/chapter17-ab-update)에 있습니다.

여기서는 `CONFIG_BOOTCOUNT_LIMIT`과 `CONFIG_BOOTCOUNT_ENV`를 켜고 다시 빌드한 뒤 확인할 세 가지만 적습니다. `bootcmd`는 새것을, `altbootcmd`는 옛것을 부팅하는 명령이고, `bootlimit`은 2로 두었습니다.

- **`upgrade_available`을 1로 저장해야 횟수를 셉니다.** 이 값이 0이거나 없으면 `CONFIG_BOOTCOUNT_ENV`는 횟수를 저장하지도 읽지도 않습니다(`drivers/bootcount/bootcount_env.c`). 그러면 몇 번을 실패해도 `altbootcmd`로 가지 않습니다. 새 펌웨어를 설치할 때 1로 바꾸고, 정상으로 켜진 것을 확인한 뒤 0으로 되돌립니다.
- **설정하면서 `bootcount`도 0으로 저장해야 합니다.** 설정을 입력하는 그 부팅에서도 메모리의 `bootcount`는 이미 1입니다. `setenv bootcount 0` 없이 `saveenv`를 했더니 새것을 두 번이 아니라 한 번만 시도하고 `altbootcmd`로 넘어갔습니다.
- **`altbootcmd`가 `bootcmd`도 바꿔 저장해야 합니다.** `altbootcmd`에서 `upgrade_available`과 `bootcount`만 0으로 저장하고 `bootcmd`를 그대로 두었더니, 다음에 켤 때 실패하는 새것으로 되돌아가 끝없이 재시작했습니다.

## 네트워크가 없거나 다른 방식이 필요하다면

- **USB 케이블만 있다면** fastboot를 씁니다. PC의 `fastboot` 명령으로 보드에 파일을 보내고 저장 장치에 쓸 수 있습니다. 다만 v2025.04에서 쓸 수 있는 대상은 MMC와 NAND입니다(`drivers/fastboot/Kconfig`). 보내는 이름은 파일 이름이 아니라 파티션 이름입니다. 이름이 다르면 `fastboot_partition_alias_boot=LNX`처럼 별명을 줍니다. 명령과 응답은 [Bootloader 12장](/blog/embedded/bootloader/chapter12-usb-boot)에 있습니다.
- **Debian 같은 배포판을 그대로 켜려면** UEFI 방식을 씁니다. UEFI는 PC가 운영체제를 찾아 실행하는 규약이고, U-Boot도 그 역할을 할 수 있습니다. Debian 13 arm64 이미지를 디스크로 붙였더니 `bootflow scan`이 `/EFI/BOOT/BOOTAA64.EFI`를 찾았고, 이 파일을 `bootefi`로 실행해 커널까지 갔습니다. 이때 커널 명령줄은 U-Boot의 `bootargs`가 아니라 Debian의 부트로더인 GRUB의 설정이 정했습니다. 자세한 것은 [Bootloader 18장](/blog/embedded/bootloader/chapter18-efi-in-uboot)에서 다룹니다.

<details>
<summary>보드 점검용 명령을 U-Boot에 추가하기</summary>

환경 변수로 부족하면 C로 명령을 만듭니다. 다음을 `cmd/health.c`로 저장하고 `cmd/Makefile`에 `obj-y += health.o`를 더해 빌드했습니다.

```c title="cmd/health.c"
// SPDX-License-Identifier: GPL-2.0+
#include <command.h>
#include <stdio.h>

static int do_health(struct cmd_tbl *cmdtp, int flag, int argc, char *const argv[])
{
	printf("health OK\n");
	return CMD_RET_SUCCESS;
}

U_BOOT_CMD(health, 1, 0, do_health, "show device health", "");
```

```text
=> health
health OK
=> help health
health - show device health
health 
```

`U_BOOT_CMD`의 둘째 인자는 명령 이름을 포함한 최대 인자 수입니다. 셋째 인자 `0`은 Enter만 눌렀을 때 다시 실행하지 않는다는 뜻입니다.

</details>

## 정리

- 커널을 고치는 동안에는 `dhcp`, `tftp`, `booti`로 받아 켭니다. 저장 장치는 건드리지 않습니다.
- 받기와 실행은 `;`가 아니라 `&&`로 잇습니다. 실패한 날 옛 커널이 뜨는 것을 막습니다.
- `&&` 묶음은 변수에 담고 `run netboot || 원래 bootcmd`로 부릅니다. 기본 해석기에서는 한 줄에 풀어 쓰면 `||` 뒤가 실행되지 않습니다. 커널이 뜬 뒤의 실패는 이 방법으로 막지 못합니다.
- 나중에 실행할 명령은 작은따옴표로 감싸고, `saveenv`로 저장합니다.
- `boot.scr`를 쓰면 부팅 절차를 PC에서 고칩니다. 고칠 때마다 `mkimage`를 다시 합니다.

다음 편은 [7-03: Device Tree 실전](/blog/embedded/modern-recipes/part7-03-device-tree-basics)입니다. `booti`의 마지막 인자로 넘긴 디바이스 트리를 직접 읽고 고칩니다.

## 관련 항목

- [7-01: i.MX8M Mini EVK Linux 부팅 흐름](/blog/embedded/modern-recipes/part7-01-linux-boot-flow) — `booti` 뒤에 커널이 콘솔에 남기는 줄로 멈춘 단계를 찾는 방법
- [7-05: 커널 빌드](/blog/embedded/modern-recipes/part7-05-kernel-build) — TFTP 폴더에 넣을 `Image`를 만드는 과정
- [7-14: 루트 파일시스템 (Buildroot 기초)](/blog/embedded/modern-recipes/part7-14-rootfs-buildroot) — 루트 파일시스템 이미지를 만들고 내 프로그램을 넣는 방법
- [Bootloader 11장](/blog/embedded/bootloader/chapter11-network-boot) — TFTP가 주고받는 패킷과 PXE
- [Bootloader 13장](/blog/embedded/bootloader/chapter13-env-bootcmd) — 출하한 보드의 환경 변수를 고치는 방법
