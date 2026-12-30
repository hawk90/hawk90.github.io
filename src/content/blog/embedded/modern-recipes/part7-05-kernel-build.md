---
title: "임베디드 커널 빌드 — defconfig·menuconfig·Image·deb 패키지"
slug: "embedded/modern-recipes/part7-05-kernel-build"
date: 2026-04-16T09:04:00
description: "돌고 있는 arm64 보드에 없는 드라이버 하나를 켭니다. 보드의 설정에서 시작해 옵션을 바꾸고, x86 PC에서 빌드하고, 옛 커널을 남긴 채 시험 부팅합니다. 켠 옵션이 사라지거나 모듈이 거부될 때 확인할 곳도 함께 봅니다."
series: "Modern Embedded Recipes"
seriesOrder: 79
tags: [recipes, linux, kernel-build]
topics: ["embedded"]
---

## 한 줄 요약

> **"커널과 모듈은 한 벌입니다."** 보드가 쓰던 설정에서 하나만 바꾸고, 새 이름을 붙여 옛것 옆에 둡니다. 안 되면 옛 커널로 돌아갑니다.

## 어떤 상황에서 쓰나

arm64 보드의 I²C 버스에 기압 센서 BMP280을 달았습니다. 리눅스에는 이 센서의 드라이버가 이미 있습니다. 그런데 보드에서는 이렇게 나옵니다.

```text
# modprobe bmp280-i2c
modprobe: FATAL: Module bmp280-i2c not found in directory /lib/modules/6.12.0
```

소스에 있는 드라이버라도 설정에서 켜지 않으면 빌드되지 않습니다. 커널을 다시 만들어야 합니다. 명령은 몇 줄이지만, 실제로 시간을 쓰는 곳은 다음 세 가지입니다.

- 분명히 켰는데 결과물에 드라이버가 없습니다.
- 빌드한 모듈을 보드가 받아 주지 않습니다.
- 새 커널이 부팅되지 않아 보드에 접속할 수 없습니다.

이 글은 이 센서 하나를 끝까지 따라가며 셋을 피합니다. 소스는 kernel.org의 Linux v6.12이고, 빌드 시간과 크기는 Debian 13 arm64 VM(vCPU 6개, gcc 14.2.0)에서 `defconfig`를 빌드해 얻었습니다.

## 핵심 개념: 무엇이 어디로 가나

커널의 설정은 `.config` 파일 하나입니다. 옵션마다 값이 셋입니다.

| 값 | 뜻 | 결과 |
|---|---|---|
| `=y` | 커널 안에 넣음 | `Image`가 커짐. 부팅하자마자 쓸 수 있음 |
| `=m` | 모듈로 만듦 | `.ko` 파일. 루트 파일 시스템이 열린 뒤에 올림 |
| `is not set` | 만들지 않음 | 아무것도 생기지 않음 |

루트 파일 시스템을 읽는 데 필요한 드라이버(eMMC, 파일 시스템)는 `y`여야 합니다. 센서는 나중에 올려도 되므로 `m`으로 합니다.

![PC에서 소스와 .config로 Image와 모듈을 만들고, 보드에서는 Image가 /boot로, 모듈이 /lib/modules의 버전 이름 디렉터리로 간다. 두 곳의 버전 문자열이 같아야 한다](/images/blog/modern-recipes/diagrams/part7-05-two-parts.svg)

결과물은 두 곳으로 나뉘어 갑니다. 커널은 부팅한 뒤 자기 버전 문자열과 같은 이름의 디렉터리에서 모듈을 찾습니다. 한쪽만 바꾸면 모듈을 하나도 찾지 못하거나, 찾아도 거부합니다.

## 1. 정말 다시 빌드해야 하나

보드에서 확인합니다. 커널이 자기 설정을 들고 있으면 `/proc/config.gz`에 있습니다. arm64의 `defconfig`는 이것을 켭니다.

```bash
uname -r
zcat /proc/config.gz | grep BMP280
```

파일이 없으면 `/boot/config-$(uname -r)`을 봅니다. 그것도 없으면 PC로 `Image`를 가져와 소스의 `scripts/extract-ikconfig Image`를 실행해 봅니다.

| 나온 값 | 할 일 |
|---|---|
| `CONFIG_BMP280=y` | 이미 들어 있습니다. 배선과 디바이스 트리를 봅니다 |
| `CONFIG_BMP280=m` | 빌드는 됐는데 파일이 설치되지 않았습니다. 그 커널의 모듈을 다시 설치합니다 |
| `# CONFIG_BMP280 is not set` | 이 글대로 합니다. 보드의 커널과 같은 소스와 컴파일러가 있으면 3번까지 한 뒤 [모듈만 바꾸는 길](#모듈만-바꿔도-되나)이 되는지 먼저 봅니다 |

## 2. 보드의 설정에서 시작합니다

보드가 **지금 쓰는 소스**가 필요합니다. 보드 제조사가 고친 커널이라면 그 저장소의 같은 태그를 받습니다. 예를 들어 NXP는 `linux-imx` 저장소에 `lf-6.12.20-2.0.0` 같은 태그를 답니다. kernel.org의 소스로 바꾸면 제조사만 가진 드라이버가 사라져 센서를 켜려다 화면이나 네트워크를 잃을 수 있습니다. 여기서는 v6.12를 그대로 쓰는 보드입니다.

```bash
wget https://cdn.kernel.org/pub/linux/kernel/v6.x/linux-6.12.tar.xz
wget https://cdn.kernel.org/pub/linux/kernel/v6.x/sha256sums.asc
grep " linux-6.12.tar.xz$" sha256sums.asc | sha256sum -c -
tar xf linux-6.12.tar.xz && cd linux-6.12
```

x86 PC에서 arm64용을 만들려면 변수 두 개를 줍니다. 터미널마다 한 번 설정해 둡니다.

```bash
sudo apt install build-essential gcc-aarch64-linux-gnu make flex bison bc libssl-dev libelf-dev
export ARCH=arm64 CROSS_COMPILE=aarch64-linux-gnu-
scp board:/proc/config.gz . && zcat config.gz > .config
cp .config before.config
make olddefconfig
scripts/diffconfig before.config .config
```

`ARCH`를 빠뜨리면 make는 PC의 종류를 씁니다. x86 PC라면 x86 설정으로 다시 계산해 **보드의 설정이 망가집니다.** 오류는 나지 않습니다. 이때는 `before.config`에서 다시 시작합니다.

`olddefconfig`는 빠진 항목을 기본값으로 채웁니다. 같은 소스라면 마지막 명령의 출력이 거의 없습니다. 컴파일러가 달라 바뀐 몇 줄(`CC_VERSION_TEXT` 등)은 괜찮습니다. 수십 줄이 바뀌면 소스의 버전이 보드와 다른 것이므로 여기서 멈추고 태그를 다시 확인합니다.

보드가 없이 연습하거나 처음부터 만드는 보드라면 `make defconfig`로 시작합니다. arm64의 `defconfig` 하나가 여러 회사의 칩을 함께 켜므로 11,170줄이나 되고 빌드도 오래 걸립니다.

## 3. 옵션을 켜고 남아 있는지 봅니다

`make menuconfig`에서 `/`를 누르고 `BMP280`을 찾으면 위치와 의존 관계가 나옵니다. 거기서 `m`을 눌러도 되고, 명령으로 할 수도 있습니다.

```bash
cp .config before.config
scripts/config --module BMP280 --set-str LOCALVERSION "-bmp1"
make olddefconfig
scripts/diffconfig before.config .config
```

```text
 BMP280 n -> m
 LOCALVERSION "" -> "-bmp1"
+BMP280_I2C m
+BMP280_SPI m
```

I²C와 SPI용은 켜지 않았는데도 따라왔습니다. `BMP280`이 `select`로 함께 켜기 때문입니다.

이 확인을 빼면 안 됩니다. `scripts/config`는 글자만 바꾸고, 맞는 이름인지도 켤 수 있는지도 검사하지 않습니다. 판단은 `olddefconfig`가 하는데, **받아들이지 않은 줄을 말없이 지우거나 바꿉니다.** v6.12의 `defconfig`에서 일부러 틀려 본 결과입니다.

| 한 일 | `olddefconfig` 뒤 | 이유 |
|---|---|---|
| `--module BMP208` (오타) | 줄이 없음 | 그런 옵션이 없음 |
| `IIO`를 끄고 `--module BMP280` | 줄이 없음 | `BMP280`은 `IIO` 메뉴 안에 있음 |
| `IIO`를 `m`으로 두고 `--enable BMP280` | `CONFIG_BMP280=m` | 기대는 쪽은 `m`보다 높아질 수 없음 |

세 경우 모두 `make`는 성공하고 경고도 없었습니다. "켰는데 드라이버가 없다"의 첫 번째 원인입니다. 옵션이 사라졌으면 `menuconfig`의 `/` 검색에서 `Depends on` 줄을 보고, `n`인 것을 먼저 켭니다.

켠 옵션을 팀에 남기는 방법은 [BSP 8장](/blog/embedded/bsp/chapter08-kernel-config)의 조각 파일이 알맞습니다. `make savedefconfig`로 남긴다면 **바꾸기 전과 후를 둘 다** 만들어 비교합니다. 소스에 들어 있는 `defconfig`와 비교하면 이 한 줄에 상관없는 줄이 70줄 섞였고, 전후끼리 비교하면 `CONFIG_BMP280=m` 한 줄만 나왔습니다.

### 이름을 바꾸는 이유

`LOCALVERSION`은 버전 문자열 뒤에 붙는 이름입니다. 이것을 바꾸지 않으면 새 모듈이 옛 모듈과 같은 디렉터리에 덮어써져, 새 커널이 실패했을 때 돌아갈 옛 커널의 모듈까지 바뀝니다. 이름이 다르면 두 벌이 나란히 남습니다.

```bash
make -s syncconfig kernelrelease
```

```text
6.12.0-bmp1
```

`syncconfig` 없이 `kernelrelease`만 부르면 지난번 이름이 나올 수 있습니다. git으로 받은 소스에서는 뒤에 더 붙기도 합니다. `LOCALVERSION_AUTO`가 켜져 있으면 커밋 번호와 `-dirty`가, 꺼져 있으면 태그가 아닐 때 `+`가 붙습니다. 보드에 설치할 디렉터리 이름은 늘 이 명령의 출력으로 확인합니다.

## 4. 빌드합니다

커널, 모듈, 디바이스 트리를 한 번에 만듭니다.
```bash
make -j"$(nproc)" Image modules dtbs
```

VM에서는 이렇게 걸렸습니다.

```text
real	11m22.550s
user	53m26.111s
sys	4m47.814s
```

`user`는 모든 CPU가 쓴 시간의 합입니다. `user`가 `real`의 4.7배이므로 vCPU 6개 가운데 평균 다섯 개쯤(`sys`를 더하면 5.1) 일한 것입니다. 이 배수가 코어 수보다 훨씬 작으면 `-j`가 작거나 디스크를 기다리는 것입니다. 한 번 빌드한 뒤 옵션 하나를 바꾸면 바뀐 곳만 다시 만듭니다.

드라이버가 정말 만들어졌는지 여기서 확인합니다.

```bash
ls drivers/iio/pressure/bmp280*.ko
modinfo -F vermagic drivers/iio/pressure/bmp280.ko      # must start with 6.12.0-bmp1
```

결과물의 크기입니다. `defconfig` 전체를 만든 값이라 실제 제품의 설정에서는 훨씬 작습니다.

| 파일 | 내용 | 크기 |
|---|---|---|
| `arch/arm64/boot/Image` | 커널. 보드에 넣는 것 | 36.5 MB |
| `arch/arm64/boot/Image.gz` | 압축한 커널. 대상 없이 `make`만 치면 만듦 | 13.2 MB |
| `arch/arm64/boot/dts/**/*.dtb` | 디바이스 트리 | 1,191개 |
| `*.ko` | 모듈 | 1,309개, 333 MB |
| `vmlinux` | 심벌과 디버그 정보가 있는 ELF. 보드에 넣지 않고 보관 | 147 MB |

`vmlinux`와 `System.map`은 이 `Image`와 짝입니다. 나중에 커널이 죽었을 때 주소를 함수 이름으로 바꾸려면 필요하므로 버전 이름과 함께 보관합니다.

## 5. 옛 커널 옆에 설치합니다

모듈은 PC의 임시 디렉터리에 먼저 모읍니다.

```bash
rm -rf staging && mkdir staging
make INSTALL_MOD_PATH="$PWD/staging" INSTALL_MOD_STRIP=1 modules_install
rel=$(make -s kernelrelease)
rm -f "staging/lib/modules/$rel/build"
tar -C staging/lib/modules -czf modules-bmp1.tar.gz "$rel"
scp arch/arm64/boot/Image board:/boot/Image-bmp1
scp modules-bmp1.tar.gz board:/tmp/
ssh board 'tar -C /lib/modules --no-same-owner -xzf /tmp/modules-bmp1.tar.gz && sync && ls /lib/modules'
```

- `INSTALL_MOD_PATH`를 빠뜨리면 PC의 `/lib/modules`에 설치합니다. `sudo`까지 붙였다면 PC에 arm64 모듈이 섞입니다.
- `INSTALL_MOD_STRIP=1`은 모듈에서 디버그 정보를 뺍니다. 이것 없이 설치한 디렉터리는 340 MB였습니다. 작은 보드에는 들어가지 않을 수 있습니다.
- `build`는 PC의 소스를 가리키는 링크라 보드에서는 끊어진 링크입니다.
- 모듈의 목록(`modules.dep`)은 `modules_install`이 이미 만들었습니다. 보드에서 `depmod`를 따로 실행하지 않아도 됩니다.
- 묶음에는 버전 이름의 디렉터리만 넣습니다. `lib`부터 묶어 `/`에 풀면, `/lib`이 `/usr/lib`을 가리키는 링크인 배포판에서 `tar`가 그 링크를 디렉터리로 바꿉니다. 원래 라이브러리가 보이지 않게 되어 시스템이 망가집니다.

디바이스 트리는 옛것을 그대로 씁니다. 센서를 적으려면 [7-03](/blog/embedded/modern-recipes/part7-03-device-tree-basics)과 [7-04](/blog/embedded/modern-recipes/part7-04-device-tree-overlay)를 따릅니다.

## 6. 한 번만 새 커널로 부팅합니다

`/boot`의 원래 `Image`는 그대로 두었습니다. U-Boot 프롬프트에서 이번 한 번만 새 파일을 읽습니다. `saveenv`를 하지 않으므로, 실패하면 **전원을 껐다 켜는 것으로 옛 커널에 돌아갑니다.**

```text
=> printenv bootcmd bootargs
=> setenv bootargs console=ttymxc1,115200 root=/dev/mmcblk2p2 rootwait
=> load mmc 2:2 ${kernel_addr_r} /boot/Image-bmp1
=> load mmc 2:2 ${fdt_addr_r} /boot/myboard.dtb
=> booti ${kernel_addr_r} - ${fdt_addr_r}
```

장치 번호, 콘솔, 파일 이름은 보드마다 다릅니다. 첫 줄에 나온 원래 값을 보고 채웁니다. `extlinux.conf`로 부팅하는 보드라면 파일에 항목을 하나 더하고, `default`는 옛 커널로 남겨 둡니다. 이 명령들의 뜻은 [7-02](/blog/embedded/modern-recipes/part7-02-uboot-usage)에 있습니다. 시리얼 콘솔에 접근할 수 없는 보드에서는 이 방법을 쓸 수 없습니다. 실패를 세어 되돌아가는 장치가 먼저 필요합니다([BSP 18장](/blog/embedded/bsp/chapter18-ota-recovery)).

부팅되면 순서대로 확인합니다.

```bash
uname -r                                          # 6.12.0-bmp1
modprobe bmp280-i2c && lsmod | grep bmp280
echo bmp280 0x76 > /sys/bus/i2c/devices/i2c-1/new_device
cat /sys/bus/iio/devices/iio:device*/name
```

셋째 줄은 디바이스 트리를 고치기 전에 시험하는 방법입니다. 1번 버스의 0x76에 센서가 있다고 커널에 알려 줍니다. 버스 번호와 주소는 회로도에서 찾고, root로 실행합니다. 마지막 줄에 `bmp280`이 나오면 드라이버가 센서와 통신한 것입니다. 이 결과를 확인한 뒤에 디바이스 트리에 적고, 새 커널을 기본으로 바꿉니다.

이 절의 명령은 보드에서 실행하지 않았습니다.

## 모듈만 바꿔도 되나

매번 커널까지 바꾸는 것은 번거롭습니다. 조건이 맞으면 `.ko` 세 개만 복사해도 됩니다. 앞의 `diffconfig`에서 이름을 빼고 바뀐 것이 `n -> m`과 `+... m`뿐이면 후보입니다. 센서처럼 혼자 떨어진 드라이버는 대개 여기에 듭니다. 이때는 `LOCALVERSION`을 **바꾸지 않고** 빌드합니다. `CONFIG_MODVERSIONS`가 꺼진 커널은 이름이 다른 모듈을 거부하기 때문입니다. `drivers/iio/pressure/`의 `bmp280.ko`, `bmp280-i2c.ko`, `bmp280-spi.ko`를 보드의 `/lib/modules/$(uname -r)/kernel/drivers/iio/pressure/`에 복사합니다. 디렉터리가 없으면 만듭니다. 그다음 보드에서 `depmod -a`와 `modprobe bmp280-i2c`를 실행합니다.

`m`으로 켜기만 해도 커널 안의 구조체가 바뀌는 옵션도 있습니다. `NF_CONNTRACK`은 `struct sk_buff`에 필드를 더합니다([`skbuff.h`](https://github.com/torvalds/linux/blob/v6.12/include/linux/skbuff.h#L912-L914)). 네트워크나 버스 같은 공통 기능이 목록에 있거나 `y`로 바뀐 줄이 하나라도 있으면 커널도 함께 바꿉니다. 소스나 컴파일러가 보드의 커널과 같다고 확신할 수 없을 때도 마찬가지입니다.

내가 쓴 드라이버처럼 커널 소스 밖에 있는 모듈은 이렇게 빌드합니다.

```bash
make -C ~/linux-6.12 M="$PWD" modules
```

앞의 `ARCH`와 `CROSS_COMPILE`이 설정된 터미널에서, 보드의 커널을 빌드한 그 디렉터리를 가리켜야 합니다. Makefile을 쓰는 법은 [7-06](/blog/embedded/modern-recipes/part7-06-kernel-module)에서 다룹니다.

## 증상에서 원인으로

메시지나 증상을 찾아 오른쪽부터 확인합니다.
| 증상 | 먼저 볼 것 |
|---|---|
| `.ko`가 없음 | `.config`에 줄이 남았는지. 오타와 `Depends on` |
| `Module ... not found in directory` | `uname -r`과 `/lib/modules/` 아래의 이름이 같은지 |
| `Invalid module format` | `dmesg`의 마지막 줄. `modinfo -F vermagic`과 `uname -r` |
| `version magic ... should be ...` | 다른 이름이나 설정으로 빌드한 모듈 |
| `Unknown symbol` | `insmod` 대신 `modprobe`를 썼는지. 기대는 모듈이 빠짐 |
| 새 커널인데 루트 파일 시스템을 못 찾음 | 저장 장치의 드라이버가 `m`인지. `before.config`와 비교 |
| 모듈은 올라갔는데 장치가 없음 | 디바이스 트리의 `compatible`과 주소, 배선 |
| 컴파일러가 `-m...` 옵션을 모른다고 함 | `ARCH`와 `CROSS_COMPILE` 가운데 하나만 설정됨 |

`Invalid module format`의 이유는 여러 가지라서 `dmesg`를 꼭 봅니다. v6.12로 만든 모듈을 Debian의 커널(6.12.116)에 올렸더니 버전이 아니라 구조체의 크기가 다르다고 나왔습니다.

```text
insmod: ERROR: could not insert module /root/p7/703/src/demo_v2.ko: Invalid module format
[ 3671.622591] module demo_v2: .gnu.linkonce.this_module section size must match the kernel's built struct module size at run time
```

커널은 버전 문자열보다 이 크기를 먼저 검사합니다. 설정이 다르면 `struct module`의 크기도 달라집니다. 어느 메시지든 해결은 같습니다. 그 커널을 빌드한 소스와 설정으로 다시 빌드합니다. `insmod -f`로 억지로 올리면 구조체의 배치가 다른 채로 실행되어 다른 곳에서 커널이 죽을 수 있습니다.

`make clean`은 `.config`를 남기지만 **`make mrproper`는 `.config`까지 지웁니다.** `before.config`와 새 `.config`는 소스 디렉터리 밖에도 복사해 둡니다.

## Debian 계열이라면 패키지로 설치합니다

보드가 Debian이나 Ubuntu로 돈다면 복사 대신 패키지를 만듭니다. 설치하고 지우는 일을 패키지 관리자가 맡고, 옛 커널도 함께 남습니다.

```bash
make -j"$(nproc)" bindeb-pkg
```

VM에서 이미 빌드한 소스로 1분 52초가 걸렸고, 상위 디렉터리에 네 개가 생겼습니다.

| 패키지 | 내용 | 크기 |
|---|---|---|
| `linux-image-6.12.0` | 커널과 모듈. 보드에 설치하는 것 | 27.4 MB |
| `linux-headers-6.12.0` | 보드에서 모듈을 빌드할 때 필요 | 8.0 MB |
| `linux-image-6.12.0-dbg` | 디버그 심벌 | 83.9 MB |
| `linux-libc-dev` | 사용자 프로그램용 헤더. 보통 필요 없음 | 1.3 MB |

보드에서 `dpkg -i linux-image-*.deb`로 설치합니다. 배포판의 부팅 설정이 새 커널을 **기본으로 바꿀 수 있습니다.** 재부팅하기 전에 부팅 메뉴에서 옛 커널을 고를 수 있는지 확인합니다. RPM을 쓰는 배포판에는 `make rpm-pkg`가 있습니다. 설치와 RPM은 실행해 보지 않았습니다.

## 다시 빌드하는 시간을 줄이려면

같은 디렉터리에서 다시 `make`하면 바뀐 파일만 컴파일합니다. 브랜치를 오가거나 `make clean`을 자주 한다면 컴파일 결과를 저장해 두는 ccache가 도움이 됩니다. `make CC="ccache aarch64-linux-gnu-gcc"`처럼 씁니다. `drivers/iio/`의 `.o`를 지우고 다시 만드는 데 걸린 시간입니다(VM, 매번 지운 뒤 한 번씩 측정).

| 실행 | 시간 |
|---|---:|
| 바뀐 것이 없을 때 | 0.30 s |
| `gcc` | 2.33 s |
| `ccache gcc`, 처음 | 5.46 s |
| `ccache gcc`, 두 번째 | 0.31 s |

처음에는 저장하느라 두 배 넘게 걸렸습니다. 한 번만 빌드하는 CI 서버에서 캐시를 보관하지 않는다면 쓰지 않는 편이 낫습니다. 작은 디렉터리의 값이므로 전체 빌드의 효과로 읽지 않습니다.

## 정리

- 보드의 `/proc/config.gz`에서 시작해 하나만 바꿉니다. `make olddefconfig` 뒤에 그 줄이 남아 있는지 꼭 확인합니다.
- `LOCALVERSION`을 바꿔 커널과 모듈을 옛것 옆에 둡니다. `saveenv` 없이 시험 부팅하면 전원을 껐다 켜서 돌아갈 수 있습니다.
- 센서 드라이버처럼 혼자 떨어진 옵션만 `n -> m`으로 바뀌었으면 같은 이름으로 빌드해 모듈만 복사할 수 있습니다. 공통 기능이나 `y`가 바뀌었으면 커널도 바꿉니다.
- 모듈이 거부되면 `dmesg`, `modinfo -F vermagic`, `uname -r`을 비교합니다.

다음 편은 [7-06: 커널 모듈 기초](/blog/embedded/modern-recipes/part7-06-kernel-module)입니다. 소스에 없는 드라이버를 직접 써서 올립니다.

## 참고 자료

- Linux v6.12 — [`Documentation/kbuild/kbuild.rst`](https://github.com/torvalds/linux/blob/v6.12/Documentation/kbuild/kbuild.rst)(`INSTALL_MOD_PATH`, `INSTALL_MOD_STRIP`), [`scripts/setlocalversion`](https://github.com/torvalds/linux/blob/v6.12/scripts/setlocalversion), [`scripts/Makefile.modinst`](https://github.com/torvalds/linux/blob/v6.12/scripts/Makefile.modinst), [`kernel/module/main.c`](https://github.com/torvalds/linux/blob/v6.12/kernel/module/main.c)(모듈 검사의 순서), [`drivers/iio/pressure/Kconfig`](https://github.com/torvalds/linux/blob/v6.12/drivers/iio/pressure/Kconfig)
- [`Documentation/i2c/instantiating-devices.rst`](https://github.com/torvalds/linux/blob/v6.12/Documentation/i2c/instantiating-devices.rst) — `new_device`로 시험하기

## 관련 항목

- [7-02: U-Boot 사용법](/blog/embedded/modern-recipes/part7-02-uboot-usage) — 네트워크로 새 커널을 받아 부팅하면 `/boot`를 건드리지 않아도 됩니다
- [7-03: 디바이스 트리](/blog/embedded/modern-recipes/part7-03-device-tree-basics) — 드라이버는 있는데 장치가 나타나지 않을 때
- [BSP 8장: 커널 설정](/blog/embedded/bsp/chapter08-kernel-config) — 새 보드의 설정을 정하고 조각 파일로 관리할 때
- [7-14: Buildroot](/blog/embedded/modern-recipes/part7-14-rootfs-buildroot) — 커널과 루트 파일 시스템을 한 번에 만들 때
