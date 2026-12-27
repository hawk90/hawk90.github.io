---
title: "U-Boot 환경 변수와 bootcmd — 부팅 시나리오 정의하기"
slug: "embedded/bootloader/chapter13-env-bootcmd"
date: 2026-05-09T09:13:00
description: "새 U-Boot를 구웠는데 예전 bootcmd로 부팅하는 이유를 저장된 환경에서 찾고, 기본값과 비교해 개발 보드와 출하한 제품에서 각각 고치는 방법을 봅니다."
series: "Bootloader Internals"
seriesOrder: 13
tags: [embedded, bootloader, u-boot, env, bootcmd]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **저장된 U-Boot 환경은 새로 구운 U-Boot의 기본값을 통째로 가립니다.** 그래서 소스에서 `bootcmd`를 고쳐도, 한 번이라도 `saveenv`를 한 보드는 예전 명령으로 부팅합니다. 개발 보드는 `env default bootcmd`와 `saveenv`로 고치고, 출하할 제품은 저장된 값 가운데 무엇을 믿을지 빌드할 때 정해 둡니다.

## 어떤 문제를 푸는가

개발하는 동안 kernel을 네트워크로 받으려고 보드의 `bootcmd`를 바꾸고 저장했습니다.

```text
=> setenv bootcmd 'dhcp ${kernel_addr_r} Image && booti ${kernel_addr_r} - ${fdt_addr}'
=> saveenv
```

몇 주 뒤 디스크에서 부팅하도록 소스를 고칩니다. defconfig의 `CONFIG_BOOTCOMMAND`를 `bootflow scan -lb virtio`로 바꾸고, 보드의 환경 파일에 `fdt_addr_r`도 추가했습니다. 새 U-Boot를 굽자 배너의 빌드 날짜는 바뀌었습니다. 그런데 보드는 여전히 DHCP 서버부터 찾고, `printenv fdt_addr_r`은 `not defined`라고 합니다.

빌드가 잘못된 것이 아닙니다. 새 기본값은 바이너리 안에 있지만 쓰이지 않았습니다. 이 글은 `bootcmd`가 어디서 와서 언제 정해지는지 따라가며 이 보드를 고칩니다.

기준은 U-Boot v2024.04의 `qemu_arm64_defconfig`입니다. 프롬프트(`=>`)의 출력은 QEMU 11.1.3 `virt`에 64 MB pflash 파일 두 개와 ext4 USB 디스크를 붙여 얻었습니다. pflash는 `-drive if=pflash,format=raw,unit=0,file=...`과 `unit=1`로 붙입니다. U-Boot는 첫째 파일에, 환경은 둘째 파일에 들어갑니다. `-bios`로만 띄우면 `saveenv`한 값이 QEMU를 끌 때 사라집니다.

## 같은 변수가 세 곳에 있습니다

U-Boot 환경은 `이름=값`을 모아 둔 목록입니다. 이 목록이 세 곳에 따로 있습니다.

![기본값, RAM의 환경, 저장된 환경 사이의 이동. 부팅할 때 CRC가 맞으면 저장된 환경을, 틀리면 기본값을 RAM으로 읽음. setenv는 RAM만 바꾸고 saveenv는 RAM을 저장 장치로, env default는 기본값을 RAM으로 복사함](/images/blog/bootloader/diagrams/chapter13-env-copies.svg)

자동 부팅이 실행하는 것은 가운데, 곧 RAM에 있는 `bootcmd`입니다(`common/autoboot.c`의 `bootdelay_process()`). 저장된 환경이 없으면 RAM은 기본값으로 채워집니다. 빈 flash로 처음 켰을 때의 출력입니다.

```text
Loading Environment from Flash... *** Warning - bad CRC, using default environment
```

CRC(Cyclic Redundancy Check)는 데이터가 바뀌었는지 확인하는 검사 값입니다. 비어 있는 flash에는 맞는 CRC가 있을 리 없으므로 첫 부팅에서는 정상입니다. 이제 값을 하나 저장합니다.

```text
=> setenv greeting hello
=> saveenv
Saving Environment to Flash... Un-Protected 2 sectors
Erasing Flash...
.. done
Erased 2 sectors
Writing to Flash... done
Protected 2 sectors
OK
```

QEMU를 껐다 켜면 이번에는 `Loading Environment from Flash... OK`가 나오고 `greeting=hello`가 남아 있습니다. `saveenv` 뒤에 `setenv`만 한 값은 사라집니다. **이 `OK`가 앞의 문제를 알아보는 첫 단서입니다.** 이 설정에서는 저장된 환경을 읽었고, 기본값은 쓰지 않았다는 뜻이기 때문입니다. 뒤에서 볼 `CONFIG_ENV_WRITEABLE_LIST`를 켠 보드에서는 뜻이 다릅니다.

### 기본값은 빌드할 때 정해집니다

기본값은 두 곳에서 고칩니다. `bootcmd`와 `bootdelay`는 Kconfig의 `CONFIG_BOOTCOMMAND`와 `CONFIG_BOOTDELAY`에서 옵니다. 주소처럼 보드마다 다른 값은 보드 디렉터리의 `.env` 파일에 적습니다. QEMU 보드는 `board/emulation/qemu-arm/qemu-arm.env`입니다.

```text
...
fdt_addr=0x40000000
scriptaddr=0x40200000
pxefile_addr_r=0x40300000
kernel_addr_r=0x40400000
ramdisk_addr_r=0x44000000
boot_targets=qfw usb scsi virtio nvme dhcp
```

[10장](/blog/embedded/bootloader/chapter10-storage-boot)에서 `load`가 실패한 것은 여기에 `fdt_addr_r`이 없었기 때문입니다. `.env`가 없는 보드는 `include/configs/<보드>.h`의 `CFG_EXTRA_ENV_SETTINGS`를 봅니다. 둘 다 있으면 `include/env_default.h`가 `.env` 뒤에 헤더의 값을 이어 붙입니다. 같은 이름이 양쪽에 있으면 나중에 읽는 헤더의 값이 남으므로, `.env`를 고쳤는데 바뀌지 않으면 헤더를 확인합니다. 오래된 자료에는 `CONFIG_EXTRA_ENV_SETTINGS`라는 옛 이름으로 나옵니다.

부팅 흐름을 바꿀 때 주로 손대는 변수는 다음과 같습니다.

| 변수 | QEMU 기본값 | 역할 |
| --- | --- | --- |
| `bootcmd` | `bootflow scan -lb` | `bootdelay` 뒤에 자동으로 실행 |
| `bootdelay` | `2` | 기다리는 초. `-1`이면 자동 부팅을 하지 않음 |
| `boot_targets` | `qfw usb scsi virtio nvme dhcp` | 표준 부팅이 장치를 훑는 순서 |
| `kernel_addr_r`, `ramdisk_addr_r` | `0x40400000`, `0x44000000` | 파일을 읽어 둘 주소. 값은 보드가 정함 |

## 저장된 환경은 기본값과 섞이지 않습니다

저장된 값과 기본값이 다르면 저장된 값이 이기는 것은 자연스럽습니다. 놓치기 쉬운 것은 그다음입니다. **저장된 환경에 없는 변수도 기본값으로 채워지지 않습니다.** 부팅할 때 환경을 읽는 `env/common.c`의 `env_import()`를 줄여 옮기면 이렇습니다. 주석은 새로 달았습니다.

```c
if (crc32(0, ep->data, ENV_SIZE) != crc) {
	env_set_default("bad CRC", 0);          /* the defaults, all of them */
	return -ENOMSG;
}
if (himport_r(&env_htab, (char *)ep->data, ENV_SIZE, '\0', flags, 0, 0, NULL))
	return 0;                               /* the saved copy, all of it */
```

둘 중 하나만 통째로 들어옵니다. `saveenv`도 고친 변수만이 아니라 RAM의 목록 전체를 씁니다. 그래서 처음 저장한 날의 기본값이 모두 함께 굳습니다. 앞의 보드에 `fdt_addr_r`이 없는 것도 이 때문입니다. 저장한 날에는 그 변수가 없었습니다.

반대 방향의 함정도 있습니다. 저장된 `bootcmd`를 없애면 기본값이 돌아올 것 같지만, `setenv bootcmd`로 지우고 `saveenv`하면 `bootcmd`가 아예 없는 환경이 저장됩니다. 다음 부팅은 자동으로 실행할 것이 없어 프롬프트에서 멈춥니다. Linux에서 `fw_setenv`로 지울 때도 같습니다.

### 보드에서 꺼내 비교하기

보드 한 대라면 프롬프트에서 확인하면 됩니다. `env default bootcmd`는 RAM의 값만 기본값으로 바꾸므로, 저장하지 않으면 다시 켰을 때 그대로 돌아옵니다.

```text
=> printenv bootcmd
=> env default bootcmd
=> printenv bootcmd
```

앞의 보드라면 첫 `printenv`는 저장된 `bootcmd=dhcp ...`를, 둘째는 새 기본값인 `bootcmd=bootflow scan -lb virtio`를 보여 줍니다. 이렇게 두 값이 다르면 저장된 환경이 새 기본값을 가리고 있던 것입니다. 변수가 많거나 보드가 여러 대라면 저장된 내용을 꺼내 비교하는 편이 빠릅니다. 형식은 단순합니다. 기본값을 `saveenv`한 직후의 flash 파일 앞부분입니다.

```text
$ xxd -l 48 flash1.img
00000000: 4fac b6ef 6172 6368 3d61 726d 0062 6175  O...arch=arm.bau
00000010: 6472 6174 653d 3131 3532 3030 0062 6f61  drate=115200.boa
00000020: 7264 3d71 656d 752d 6172 6d00 626f 6172  rd=qemu-arm.boar
```

앞 4 byte가 CRC32이고, 이 보드에서는 `0xefb6ac4f`를 little-endian으로 적은 것입니다. 그 뒤로 `이름=값`이 0 하나로 구분되어 이어집니다. CRC는 변수가 끝나는 곳까지가 아니라 **영역 끝까지** 계산합니다. 영역의 크기가 `CONFIG_ENV_SIZE`이고 QEMU에서는 `0x40000`, 곧 256 KB입니다.

아래 스크립트는 저장된 환경의 CRC를 확인하고, 새 빌드의 기본값과 다른 변수만 보여 줍니다. `read_saved()`가 `header`를 4와 5로 두 번 시도하는 이유는 [뒤에서](#저장하다가-전원이-꺼지면) 설명합니다.

```python title="envdiff.py"
#!/usr/bin/env python3
"""Compare a saved U-Boot environment with the defaults of a new build."""
import sys
import zlib

def parse(blob):
    items = (e.split("=", 1) for e in blob.split("\0") if "=" in e)
    return dict(items)

def read_saved(path):
    raw = open(path, "rb").read()              # exactly CONFIG_ENV_SIZE bytes
    stored = int.from_bytes(raw[:4], "little")
    for header, layout in ((4, "single"), (5, "redundant")):
        if zlib.crc32(raw[header:]) == stored:
            text = raw[header:].split(b"\0\0", 1)[0].decode()
            if layout == "redundant":
                layout += f" (flags {raw[4]})"
            return layout, parse(text)
    sys.exit(f"{path}: bad CRC (wrong offset or size, or no environment)")

def main(default_txt, saved_bin):
    default = parse(open(default_txt).read().replace("\n", "\0"))
    layout, saved = read_saved(saved_bin)
    print(f"{layout} layout, {len(saved)} variables saved")
    for name in sorted(default.keys() | saved.keys()):
        new, old = default.get(name), saved.get(name)
        if new != old:
            print(f"{name}\n  new default: {new}\n  saved:       {old}")

main(*sys.argv[1:])
```

기본값 목록은 U-Boot 빌드 시스템이 만들어 줍니다. 보드 쪽은 환경이 있는 위치에서 `CONFIG_ENV_SIZE`만큼 정확히 잘라 냅니다. 위치는 그 보드를 빌드한 `.config`에서 `grep ENV_ .config`로 찾습니다. `CONFIG_ENV_IS_IN_`으로 시작하고 `=y`인 줄이 저장 장치를 알려 줍니다.

| 보드 | 저장 장치 | 시작 위치 | 크기 |
| --- | --- | --- | --- |
| `qemu_arm64` | `CONFIG_ENV_IS_IN_FLASH` | `CONFIG_ENV_ADDR=0x4000000` | `0x40000`(256 KB) |
| `imx8mm_evk` | `CONFIG_ENV_IS_IN_MMC` | `CONFIG_ENV_OFFSET=0x400000` | `0x1000`(4 KB) |

`CONFIG_ENV_OFFSET`은 장치의 처음부터 센 위치이므로 그대로 씁니다. `CONFIG_ENV_ADDR`은 CPU가 보는 주소이므로 flash의 시작 주소를 뺍니다. QEMU에서는 둘째 pflash가 `0x4000000`에서 시작하므로 파일의 맨 앞입니다.

```bash
make CROSS_COMPILE=aarch64-elf- u-boot-initial-env
head -c $((0x40000)) flash1.img > saved.bin
python3 envdiff.py u-boot-initial-env saved.bin
```

앞의 상황을 그대로 만들어 돌린 결과입니다. 기본값은 `bootcmd`와 `fdt_addr_r`을 고친 새 빌드에서 뽑았습니다. `saved.bin`은 예전 기본값에 DHCP용 `bootcmd`와 MAC 주소를 더해 U-Boot의 `mkenvimage`로 만들었습니다.

```text
single layout, 22 variables saved
bootcmd
  new default: bootflow scan -lb virtio
  saved:       dhcp ${kernel_addr_r} Image && booti ${kernel_addr_r} - ${fdt_addr}
ethaddr
  new default: None
  saved:       02:00:00:00:00:01
fdt_addr_r
  new default: 0x43e00000
  saved:       None
```

세 변수를 다루는 방법이 모두 다릅니다. `bootcmd`는 새 값으로 바꿔야 하고, `fdt_addr_r`은 추가해야 하며, `ethaddr`은 이 보드만의 값이라 그대로 지켜야 합니다.

## 고치는 방법은 보드가 어디에 있느냐로 갈립니다

### 책상 위의 개발 보드

고치기 전에 `printenv` 출력을 파일로 남겨 둡니다. 잘못 지운 값을 이 파일로 되살릴 수 있습니다. 그다음 바꿀 변수의 이름을 주고 저장합니다.

```text
=> env default bootcmd fdt_addr_r
=> printenv bootcmd fdt_addr_r ethaddr
=> saveenv
```

`printenv`에서 볼 값은 다음과 같습니다. 앞의 비교 결과에서 정리한 것입니다.

| 변수 | 고치기 전 | 고친 뒤 |
| --- | --- | --- |
| `bootcmd` | `dhcp ${kernel_addr_r} Image && ...` | `bootflow scan -lb virtio` |
| `fdt_addr_r` | `not defined` | `0x43e00000` |
| `ethaddr` | `02:00:00:00:00:01` | 그대로 |

셋이 맞으면 저장하고 다시 켭니다. 이제 `OK`가 나오면서도 새 `bootcmd`가 실행됩니다.

`env default -a`도 자주 권하지만, 모든 변수를 기본값으로 되돌립니다. 여기에 `saveenv`까지 하면 `ethaddr`처럼 보드마다 다른 값이 지워집니다. MAC 주소가 SoC의 fuse에도 있고 이더넷 드라이버가 그 값을 읽는 보드라면 U-Boot가 `ethaddr`을 다시 채웁니다. 환경에만 저장한 값이라면 따로 적어 둔 사본이 없는 한 되찾을 수 없습니다. 이름을 준 `env default`는 기본값에 없는 변수를 건드리지 않습니다. 직접 만든 `greeting` 같은 변수는 `setenv greeting`으로 지웁니다.

### 이미 출하한 제품

현장의 보드마다 프롬프트에 접속할 수는 없습니다. 그래서 저장된 값 가운데 무엇을 믿을지 처음부터 정해 둡니다. v2024.04에는 이 일을 하는 `CONFIG_ENV_WRITEABLE_LIST`가 있습니다. 켜면 부팅할 때 **기본값을 먼저 깔고, 저장된 환경에서는 쓰기 허용(`w`) 표시가 있는 변수만 가져옵니다**(`env/env.c`의 `env_load()`). 목록은 보드 헤더에 적습니다.

```c title="include/configs/<board>.h"
/* Only these survive from the saved environment. */
#define CFG_ENV_FLAGS_LIST_STATIC "ethaddr:mw,bootcount:dw,upgrade_available:dw"
```

콜론 뒤의 첫 글자는 값의 종류입니다. `m`은 MAC 주소, `d`는 10진수, `s`는 문자열입니다. 둘째 글자 `w`가 쓰기 허용입니다. 앞의 저장 환경을 v2024.04의 환경 코드(`lib/hashtable.c`, `env/flags.c`)에 읽히면 두 설정의 차이는 이렇습니다. 이 코드만 PC에서 컴파일해 얻은 결과이고, 부팅 전체를 돌린 것은 아닙니다.

| 변수 | 기본 설정 | `ENV_WRITEABLE_LIST` |
| --- | --- | --- |
| `bootcmd` | 저장된 DHCP 명령 | 새 기본값 |
| `fdt_addr_r` | 없음 | 새 기본값 `0x43e00000` |
| `ethaddr` | 저장된 값 | 저장된 값. 목록에서 빼면 사라짐 |

이제 `bootcmd`는 U-Boot를 업데이트할 때 함께 바뀝니다. 부팅 로그의 `OK`도 뜻이 달라집니다. 저장된 환경을 읽는 데 성공했다는 뜻일 뿐, `bootcmd`가 거기서 왔다는 뜻은 아닙니다. 켜기 전에 지켜야 할 변수를 모두 적었는지 확인합니다. 업데이트 도구가 쓰는 [17장](/blog/embedded/bootloader/chapter17-ab-update)의 슬롯 변수도 목록에 없으면 재부팅할 때마다 사라지거나 기본값으로 돌아갑니다. RAUC를 쓴다면 앞의 목록에 다음을 이어 붙입니다. 슬롯 이름이 `A`, `B`일 때의 예입니다.

```text
BOOT_ORDER:sw,BOOT_A_LEFT:sw,BOOT_B_LEFT:sw
```

같은 시험에서 이 세 이름이 없으면 `BOOT_ORDER`와 `BOOT_A_LEFT`가 사라졌고, 넣으면 저장한 값이 남았습니다.

> ⚠️ 이 설정을 콘솔 잠금으로 쓰면 안 됩니다. Kconfig 도움말에는 목록에 없는 변수를 실행 중에도 만들 수 없다고 적혀 있습니다. 그러나 v2024.04의 `env_flags_validate()`가 `w` 표시를 보고 거부하는 것은 저장 장치에서 가져온 값뿐입니다. 같은 시험에서 목록에 없는 `verify`를 `setenv`로 만들 수 있었습니다. 서명 검사를 끄는 `verify=n`의 위험은 [29장](/blog/embedded/bootloader/chapter29-distro-boot)에서 다룹니다.

다른 방법은 자주 바뀔 내용을 `bootcmd`에 두지 않는 것입니다. `bootcmd`는 디스크에서 스크립트를 찾는 한 줄로 고정하고, 실제 부팅 절차는 OS와 함께 배포하는 `boot.scr`에 적습니다. 이 방법은 [부팅 절차를 파일로 옮기기](#부팅-절차를-파일로-옮기기)에서 봅니다.

## 값을 바꿔도 그대로라면 따옴표를 봅니다

저장된 환경 말고도 옛 값이 남는 이유가 하나 더 있습니다. 변수 안에서 다른 변수를 쓸 때, 그 값이 언제 펼쳐지는지가 따옴표에 달려 있습니다. U-Boot 프롬프트에서 명령을 해석하는 것은 hush라는 작은 셸입니다.

```text
=> setenv x 1
=> setenv show_single 'echo x=${x}'
=> setenv show_double "echo x=${x}"
=> setenv x 2
=> run show_single
x=2
=> run show_double
x=1
=> printenv show_single show_double
show_single=echo x=${x}
show_double=echo x=1
```

작은따옴표로 저장하면 `${x}`가 글자 그대로 남아 `run`할 때의 값을 읽습니다. 큰따옴표로 저장하면 `setenv`를 실행하는 순간 `1`로 바뀌어 굳습니다. `setenv bootcmd "... root=${rootdev} ..."`라고 쓴 뒤 `rootdev`를 바꿔도 `bootcmd`가 그대로인 것이 이 경우입니다. `bootcmd`처럼 나중에 실행할 명령은 작은따옴표로 저장합니다. 의심스러우면 `printenv`로 `${...}`가 남아 있는지 봅니다.

지우기와 비우기도 다릅니다. `setenv del_me`는 변수를 없애고, `setenv empty_me ""`는 빈 값을 남깁니다. `test -n "${var}"`에서는 둘이 같지만 `env exists`에서는 다르게 나옵니다.

## 부팅 절차를 파일로 옮기기

### 실패하면 다음 경로로

부팅 경로가 여럿이면 명령의 성공과 실패를 `||`로 잇습니다. 첫 경로가 없는 파일을 읽게 해 봤습니다.

```text
=> setenv try_a 'load usb 0:1 ${kernel_addr_r} /boot/missing'
=> setenv try_b 'load usb 0:1 ${kernel_addr_r} /boot/hello.txt'
=> run try_a || run try_b
Failed to load '/boot/missing'
35 bytes read in 1 ms (34.2 KiB/s)
=> echo rc=$?
rc=0
```

각 경로 안에서는 `load ... && load ... && booti ...`처럼 `&&`로 묶습니다. `;`로 이으면 앞의 `load`가 실패해도 `booti`가 실행되어, 메모리에 남아 있던 옛 kernel을 부팅할 수 있습니다. `&&`와 `||`를 한 줄에 섞지는 않습니다. 기본 해석기에서는 앞이 실패해도 `||` 뒤가 실행되지 않으므로, 위처럼 변수로 나누고 `run`으로 잇습니다. 확인한 과정은 [Modern Embedded Recipes 7-02](/blog/embedded/modern-recipes/part7-02-uboot-usage#한-줄에-풀어-쓰면-넘어가지-않습니다)에 있습니다.

### `boot.scr`는 헤더가 있어야 합니다

이런 명령을 환경 대신 디스크의 파일에 두면 OS를 업데이트할 때 부팅 절차도 함께 바뀝니다. 다만 텍스트 파일은 그대로 실행되지 않습니다.

```text
=> load usb 0:1 ${kernel_addr_r} /boot/boot.cmd
173 bytes read in 0 ms
=> source ${kernel_addr_r}
## Executing script at 40400000
Wrong image format for "source" command
```

U-Boot 빌드가 함께 만드는 `tools/mkimage`로 헤더를 붙입니다.

```bash
tools/mkimage -A arm64 -O linux -T script -C none -d boot.cmd boot.scr
```

`boot.cmd`는 173 byte인데 `mkimage`는 `Data Size: 181 Bytes`라고 출력합니다. 스크립트 앞에 길이를 적는 4 byte 숫자 두 개가 붙기 때문입니다. 헤더 64 byte까지 더한 `boot.scr`는 245 byte입니다.

이 173 byte 파일은 시험용이라 kernel을 부팅하지 않습니다. `${devtype} ${devnum}:${distro_bootpart}`를 출력하고, 같은 디스크에서 파일을 읽은 뒤 `${filesize}`를 출력합니다. 손으로 실행하면 이렇습니다.

```text
=> load usb 0:1 ${kernel_addr_r} /boot/boot.scr
245 bytes read in 0 ms
=> source ${kernel_addr_r}
## Executing script at 40400000
== boot.scr running from  :
35 bytes read in 0 ms
loaded 23 bytes
```

`running from` 뒤가 비었습니다. 스크립트가 어느 장치에 있었는지 알려 주는 변수를 아무도 채우지 않았기 때문입니다. `loaded 23`은 `filesize`가 16진수라서 그렇습니다(`0x23` = 35).

### 표준 부팅은 위치를 채워 줍니다

같은 파일을 QEMU의 기본 `bootcmd`가 쓰는 `bootflow scan`에 맡깁니다. 이 명령은 장치를 훑어 부팅할 수 있는 파일을 찾고, `-b`를 주면 찾는 대로 실행합니다. 구조는 [14장](/blog/embedded/bootloader/chapter14-bootflow-bootmeth)에서 봅니다.

```text
=> bootflow scan -b usb
** Booting bootflow 'usb_mass_storage.lun0.bootdev.part_1' with script
== boot.scr running from usb 0:1
35 bytes read in 1 ms (34.2 KiB/s)
loaded 23 bytes
Boot failed (err=-14)
```

이번에는 `usb 0:1`이 나왔습니다. `boot/bootmeth_script.c`가 스크립트를 실행하기 전에 `devtype`, `devnum`, `distro_bootpart`, `prefix`를 채웁니다. `load ${devtype} ${devnum}:${distro_bootpart} ...`로 적은 스크립트는 USB에서 eMMC로 옮겨도 고칠 필요가 없습니다. 손으로 시험할 때는 이 변수들을 먼저 `setenv`합니다.

kernel을 부팅하는 `boot.cmd`는 이 변수를 써서 다음처럼 시작합니다. 실행해 본 스크립트가 아니라 모양을 보인 예이며, `root=`와 `console=`은 보드에 맞게 바꿉니다.

```bash title="boot.cmd"
setenv bootargs "root=/dev/sda1 rootwait rw console=ttyAMA0"
load ${devtype} ${devnum}:${distro_bootpart} ${kernel_addr_r} ${prefix}Image && booti ${kernel_addr_r} - ${fdt_addr}
```

`${prefix}`는 `boot.scr`를 찾은 디렉터리입니다. `/boot/boot.scr`를 찾았다면 `/boot/Image`를 읽습니다.

마지막 줄의 `err=-14`는 스크립트가 kernel을 실행하지 않고 끝났다는 뜻입니다. `booti`에 성공하면 U-Boot로 돌아오지 않습니다. 그래서 `bootflow_boot()`는 돌아온 것 자체를 실패로 봅니다. 이 스크립트에는 `booti`가 없으니 당연한 결과이고, 실제 제품에서 이 줄이 보이면 스크립트의 마지막 명령까지 갔는지부터 확인합니다.

옛 보드에서는 `bootcmd`가 `run distro_bootcmd`일 수 있습니다. 같은 `boot.scr`를 찾지만 순서와 방법이 다르므로 [29장](/blog/embedded/bootloader/chapter29-distro-boot)의 비교를 봅니다.

## 저장하다가 전원이 꺼지면

저장된 환경에 꼭 필요한 값이 있다면 `saveenv` 도중의 전원 차단도 생각해야 합니다. flash는 지운 다음에 씁니다. 지운 직후 전원이 꺼지면 다음 부팅은 `bad CRC`를 내고 기본값을 씁니다. MAC 주소와 슬롯 상태가 함께 사라집니다.

`CONFIG_SYS_REDUNDAND_ENVIRONMENT`는 사본을 두 개 둡니다. flash에 저장할 때는 쓰지 않던 쪽을 지우고 새 내용을 쓴 다음, 옛 사본에 폐기 표시를 합니다(`env/flash.c`). 두 사본을 서로 다른 sector에 두면, 저장 도중에 전원이 꺼져도 CRC가 맞는 사본이 하나는 남습니다.

![환경 저장 형식. 사본이 하나면 CRC32 4 byte 뒤 4번 byte부터 변수가 시작하고, 사본이 두 개면 각 사본에 1 byte flags가 끼어 5번 byte부터 변수가 시작함](/images/blog/bootloader/diagrams/chapter13-env-layout.svg)

그림에서 볼 곳은 변수가 시작하는 위치입니다. flags 1 byte가 끼면서 CRC를 계산하는 범위도 한 칸 밀립니다. 그래서 **출하한 뒤에 이 옵션을 켜면 이미 저장된 환경은 CRC가 틀린 것으로 보이고, 기본값으로 부팅합니다.** `envdiff.py`가 4와 5를 모두 시도하는 이유이기도 합니다. 처음부터 켜서 출하하거나, 켜는 업데이트에서 지킬 값을 새 형식으로 옮겨 써야 합니다.

사본이 둘인 보드에서 `envdiff.py`를 쓸 때는 두 사본을 모두 꺼내 비교합니다. 폐기 표시는 flags만 바꾸고 CRC는 flags를 빼고 계산하므로, 옛 사본도 CRC가 맞습니다. 한쪽만 보면 쓰지 않는 값을 보고 있을 수 있습니다. 도구가 출력하는 flags로 어느 쪽을 쓰는지 가립니다.

- **NOR flash(`ENV_IS_IN_FLASH`):** `1`이 지금 쓰는 사본이고 `0`이 폐기한 사본입니다.
- **MMC:** 저장할 때마다 1씩 늘어나는 번호라서 큰 쪽을 씁니다. `255` 다음은 `0`이므로, 둘이 `255`와 `0`이면 `0`이 새 사본입니다.

자주 저장하는 것도 피합니다. QEMU의 기본 환경은 439 byte인데 `saveenv`는 128 KB sector 두 개를 지우고 다시 씁니다. 부팅할 때마다 저장하면 그만큼 flash가 닳습니다. 부팅 횟수를 세는 값은 업데이트 직후에만 저장하거나, RTC처럼 환경 밖에 둡니다([17장](/blog/embedded/bootloader/chapter17-ab-update)).

## 증상으로 고르기

값이 기대와 다를 때 어느 사본부터 볼지 정리하면 다음과 같습니다.

| 증상 | 의심할 것 | 먼저 할 일 |
| --- | --- | --- |
| 새로 구워도 예전 `bootcmd`가 실행됨 | 저장된 환경이 기본값을 가림 | `env default bootcmd` 뒤 `printenv`로 비교 |
| `.env`에 추가한 변수가 `not defined` | 같은 원인 | `env default <이름>`, 확인하고 `saveenv` |
| 다시 켜면 설정이 사라짐 | `saveenv`를 하지 않음 | 부팅 로그의 `Loading Environment` 줄 확인 |
| 쓰던 보드에서 `bad CRC`가 나옴 | 저장 중 전원 차단, `CONFIG_ENV_SIZE`나 위치, redundant 설정이 바뀜 | 두 빌드의 `.config`에서 `ENV_` 항목 비교 |
| 변수를 바꿨는데 `bootcmd`가 옛 값을 씀 | 큰따옴표로 저장함 | `printenv bootcmd`에 `${...}`가 남았는지 확인 |
| `bootcmd`가 아니라 `altbootcmd`가 실행됨 | 부팅 횟수 `bootcount`가 한도 `bootlimit`을 넘어 대체 명령으로 바뀜([17장](/blog/embedded/bootloader/chapter17-ab-update)) | `printenv bootcount bootlimit altbootcmd` |
| `Boot failed (err=-14)` | 스크립트가 kernel을 실행하지 않고 끝남 | 마지막 `booti`까지 갔는지 확인 |

## 정리

부팅 로그의 `Loading Environment` 줄이 갈림길입니다. `ENV_WRITEABLE_LIST`를 켜지 않은 보드에서 `OK`가 나왔다면, 읽은 값은 모두 저장 장치에서 왔고 새로 빌드한 기본값은 보이지 않습니다. 켠 보드라면 목록에 있는 변수만 저장 장치에서 옵니다. 소스를 다시 의심하기 전에 저장된 값부터 비교합니다.

제품을 설계할 때는 변수를 둘로 나눕니다. MAC 주소와 슬롯 상태처럼 보드마다 다른 값은 저장해서 지키고, `bootcmd`와 주소처럼 U-Boot 버전을 따라가야 하는 값은 저장된 환경에서 읽지 않게 합니다.

## 다음 장 예고

이 글에서 `bootflow scan`은 장치를 훑어 `boot.scr`를 찾았습니다. [14장](/blog/embedded/bootloader/chapter14-bootflow-bootmeth)에서는 장치와 파일 형식이 여러 개일 때 어떤 순서로 찾고 무엇을 먼저 부팅하는지 봅니다.

## 관련 항목

- [10장: 스토리지 부트](/blog/embedded/bootloader/chapter10-storage-boot) — `load`로 kernel과 DTB를 읽고 주소를 정하는 방법
- [17장: A/B 업데이트](/blog/embedded/bootloader/chapter17-ab-update) — 저장된 환경에 슬롯 상태를 두고 되돌아가는 방법
- [20장: RAUC와 SWUpdate](/blog/embedded/bootloader/chapter20-rauc-swupdate) — Linux에서 같은 환경을 읽고 쓰는 `fw_printenv` 설정
- [Modern Embedded Recipes 7-02: U-Boot 활용](/blog/embedded/modern-recipes/part7-02-uboot-usage) — TFTP로 새 커널을 켜고, 받기에 실패했을 때를 대비하는 명령
- [U-Boot v2024.04 `doc/usage/environment.rst`](https://github.com/u-boot/u-boot/blob/v2024.04/doc/usage/environment.rst) — `.env` 파일 문법과 변수 목록
- [U-Boot v2024.04 `env/common.c`](https://github.com/u-boot/u-boot/blob/v2024.04/env/common.c), [`env/env.c`](https://github.com/u-boot/u-boot/blob/v2024.04/env/env.c), [`env/flags.c`](https://github.com/u-boot/u-boot/blob/v2024.04/env/flags.c) — 저장된 환경을 읽고 거르는 코드
