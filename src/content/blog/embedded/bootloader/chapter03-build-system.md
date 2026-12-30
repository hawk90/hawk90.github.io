---
title: "U-Boot 빌드 시스템 분석 — Kconfig·Makefile·defconfig 동작 추적"
slug: "embedded/bootloader/chapter03-build-system"
date: 2026-05-09T09:03:00
description: "defconfig에 적은 옵션이 이미지에서 효과가 없을 때 어디서 사라졌는지 찾습니다. SPL 로그 옵션 하나를 defconfig, .config, 오브젝트, 바이너리까지 따라가며 단계마다 확인할 파일과 고치는 방법을 정리합니다."
series: "Bootloader Internals"
seriesOrder: 3
tags: [embedded, bootloader, u-boot, kconfig, build]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **defconfig에 적은 줄은 요청이지 결과가 아닙니다.** 전처리기, Kconfig, 단계별 Makefile, 링커를 거치는 동안 경고 없이 사라질 수 있습니다. 결과는 `.config`와 `spl/` 폴더, 완성된 바이너리에서 차례로 확인합니다.

## 어떤 문제를 푸는가

i.MX 8M Mini EVK(NXP의 평가 보드)에서 SPL이 다음 단계로 넘어가지 못합니다. SPL(Secondary Program Loader)은 DRAM을 켜고 U-Boot 본체를 읽어 오는 작은 프로그램으로, 같은 U-Boot 소스에서 따로 빌드합니다. SPL이 무엇을 하다 멈췄는지 보려고 U-Boot의 로그 옵션을 찾아 defconfig 끝에 한 줄을 더했습니다.

```bash
echo 'CONFIG_SPL_LOG=y' >> configs/imx8mm_evk_defconfig
```

빌드는 오류도 경고도 없이 끝났는데 SPL은 한 글자도 더 출력하지 않습니다. **이 한 줄은 어디로 갔을까요? 옵션이 정말 이미지에 들어갔는지 어떻게 확인할까요?**

이 글은 이 한 줄을 끝까지 따라가면서 U-Boot의 빌드 시스템을 봅니다. U-Boot는 v2024.04이고, macOS에서 `aarch64-elf-gcc` 16.2.0으로 SPL을 빌드해 확인했습니다. 보드에서 실행한 결과는 없습니다. 무엇이 출력될지는 바이너리에 든 문자열과 소스로 판단합니다.

![defconfig가 전처리기와 conf를 거쳐 .config 하나가 되고, 같은 .config로 U-Boot 본체와 SPL을 따로 컴파일해 링크하는 흐름. 단계마다 요청과 결과가 어긋나는 이유를 오른쪽에 적었다](/images/blog/bootloader/diagrams/chapter03-build-flow.svg)

## 빌드 명령

U-Boot 소스 폴더에서 실행합니다. 결과물은 소스와 섞이지 않게 `O=`로 지정한 폴더에 만듭니다.

```bash
export CROSS_COMPILE=aarch64-linux-gnu-
make O=../spl-log imx8mm_evk_defconfig
make O=../spl-log -j4 spl/u-boot-spl.bin
```

첫 `make`가 `../spl-log/.config`를 만들고, 두 번째 `make`는 그 `.config`만 읽습니다. **defconfig를 고친 뒤에는 첫 명령부터 다시 실행해야 합니다.** 두 번째 명령만 실행하면 고친 내용이 들어가지 않습니다.

Linux 커널과 달리 `ARCH=`는 넘기지 않습니다. U-Boot는 [`.config`의 `CONFIG_SYS_ARCH`에서 아키텍처를 읽습니다](https://github.com/u-boot/u-boot/blob/v2024.04/config.mk#L22). macOS에서는 호스트용 도구의 옵션을 몇 개 꺼야 빌드됩니다. 그 스크립트는 [Ch 9](/blog/embedded/bootloader/chapter09-dram-init#전체-코드로-재현하기)의 `build.sh`입니다.

마지막 인자를 빼면 U-Boot 본체와 `flash.bin`까지 만듭니다. 이때는 DDR 펌웨어와 BL31이 필요합니다([Ch 2](/blog/embedded/bootloader/chapter02-u-boot-position)).

## 1단계: `.config`에 들어갔는가

defconfig는 기본값과 다른 옵션만 적은 짧은 파일입니다. `imx8mm_evk_defconfig`는 120줄이고, 여기에 기본값을 채운 `.config`는 2,149줄입니다. 답은 긴 쪽에 있습니다.

```text
$ grep LOG ../spl-log/.config
CONFIG_LOGLEVEL=4
CONFIG_SPL_LOGLEVEL=4
# CONFIG_LOG is not set
# CONFIG_CMD_LOG is not set
```

`CONFIG_SPL_LOG`는 꺼진 것이 아니라 줄 자체가 없습니다. 이유는 [옵션의 정의](https://github.com/u-boot/u-boot/blob/v2024.04/common/Kconfig#L432-L434)에 있습니다.

```text title="common/Kconfig"
config SPL_LOG
	bool "Enable logging support in SPL"
	depends on LOG && SPL
```

`depends on`은 이 옵션을 켤 수 있는 조건입니다. `CONFIG_LOG`가 꺼져 있으니 조건이 맞지 않았고, `make ..._defconfig`는 요청을 조용히 버렸습니다. defconfig에 적힌 이름과 값이 최종 결과와 달라도 [`conf_read()`](https://github.com/u-boot/u-boot/blob/v2024.04/scripts/kconfig/confdata.c#L441-L483)는 개수만 세고 알리지 않습니다.

### 자주 만나는 이유 여섯 가지

같은 방법으로 여러 줄을 넣어 보면 사라지는 모습이 조금씩 다릅니다.

| 이유 | 넣어 본 줄 | `.config`의 결과 | 고치는 방법 |
|---|---|---|---|
| 조건이 맞지 않음 | `CONFIG_SPL_LOG=y` | 줄이 없음 | `depends on`의 옵션도 적음 |
| 없는 이름(오타, 옛 이름) | `CONFIG_SPL_LOGGING=y` | 줄이 없음 | Kconfig에서 새 이름을 찾음 |
| 다른 옵션이 `select`로 켬 | `# CONFIG_FSL_ESDHC_IMX is not set` | `=y`로 남음 | `select`한 쪽을 끔 |
| 사용자가 정할 수 없는 옵션 | `CONFIG_SPL_LOGLEVEL=7` | `=4`로 남음 | 기본값을 주는 `CONFIG_LOGLEVEL`을 고침 |
| 전처리기가 줄을 바꿈 | `# CONFIG_CMD_CRC32 is not set` | `=y`가 됨 | [`CROSS_COMPILE`을 줌](#cross_compile-없이-적용하면-끄라는-줄이-사라집니다) |
| defconfig를 다시 적용하지 않음 | 어떤 줄이든 | 이전 값 그대로 | `make ..._defconfig`부터 다시 |

세 번째 행의 `select`는 `depends on`의 반대 방향입니다. 이 옵션이 켜질 때 다른 옵션을 강제로 켭니다. EVK에서는 SD 컨트롤러 옵션 `FSL_USDHC`가 [`select FSL_ESDHC_IMX`](https://github.com/u-boot/u-boot/blob/v2024.04/drivers/mmc/Kconfig#L879-L882)를 갖고 있어서, 뒤의 것만 끌 수 없습니다. `select`는 켜는 대상의 `depends on`을 확인하지 않으므로, 내 드라이버의 Kconfig에 쓸 때는 조건이 맞는지 직접 봐야 합니다.

네 번째 행의 `SPL_LOGLEVEL`은 정의에 `int`만 있고 설명 문자열이 없습니다. Kconfig는 이런 옵션을 메뉴에 보여 주지 않고 사용자가 준 값도 받지 않습니다.

여섯 가운데 화면에 흔적이 남은 것은 전처리기의 경우뿐이었습니다. 그래서 눈으로 찾는 대신 스크립트로 나눕니다. U-Boot 소스 폴더에 두고, 빌드 폴더와 넣으려던 줄을 그대로 넘깁니다.

```bash title="whynot.sh"
#!/bin/sh
# usage, in the U-Boot source folder: sh whynot.sh BUILD_DIR 'CONFIG_FOO=y'
out=$1 want=$2
name=${want#\# }; name=${name%%[= ]*}
base=${name#CONFIG_}
off="# $name is not set" have=$want
[ "$want" = "$name=n" ] && have=$off
for f in "$out/generated_defconfig" "$out/.config"; do
  [ -f "$f" ] || { echo "no $f: run make O=$out <board>_defconfig first"; exit 2; }
done

if ! grep -rqE "^[[:space:]]*(menu)?config $base[[:space:]]*\$" --include='Kconfig*' .; then
  echo "$name: no Kconfig file defines this name"; exit 1
fi
if grep -qxF -- "$have" "$out/.config"; then
  echo "in .config: $have"; rc=0
elif [ "$have" = "$off" ] && ! grep -q "^$name=" "$out/.config"; then
  echo "off: no line for $name, its depends on is not met"; rc=0
else
  rc=1
  echo "in .config: $(grep -E "^(# )?$name[= ]" "$out/.config" || echo "no line for $name")"
  if grep -qxF -- "$want" "$out/generated_defconfig"; then
    echo "requested, but overruled: check depends on, select, range, prompt,"
    echo "  another entry of the same choice, or a later line for this name"
  else
    echo "not in generated_defconfig: changed by the preprocessor, or defconfig not run again"
  fi
fi
stem=$(echo "$base" | sed -E 's/^(SPL|TPL|VPL)_//')
echo "same option in every stage:"
grep -E "^(# )?CONFIG_((SPL|TPL|VPL)_)?$stem[= ]" "$out/.config" | sed 's/^/  /'
exit $rc
```

`generated_defconfig`는 전처리기를 지난 defconfig입니다. 여기에 줄이 있는데 `.config`가 다르면 Kconfig가 거절한 것이고, 여기에도 없으면 그 전에 바뀐 것입니다. 처음의 빌드에 써 보면 이렇습니다.

```text
$ sh whynot.sh ../spl-log 'CONFIG_SPL_LOG=y'
in .config: no line for CONFIG_SPL_LOG
requested, but overruled: check depends on, select, range, prompt,
  another entry of the same choice, or a later line for this name
same option in every stage:
  # CONFIG_LOG is not set
```

어느 조건이 막는지는 `make O=../spl-log menuconfig`에서 `/`를 누르고 이름을 검색하면 `Depends on:` 줄에 현재 값과 함께 나옵니다. 이 스크립트가 끝에 `0`을 돌려줘도 `.config`까지 들어갔다는 뜻일 뿐입니다. 다음 단계가 남아 있습니다.

### `CROSS_COMPILE` 없이 적용하면 "끄라"는 줄이 사라집니다

U-Boot는 defconfig를 읽기 전에 [C 전처리기에 통과시킵니다](https://github.com/u-boot/u-boot/blob/v2024.04/scripts/kconfig/Makefile#L95-L97). defconfig 안에서 `#include`로 다른 조각을 가져올 수 있게 하려는 것입니다. 전처리기는 `$(CROSS_COMPILE)gcc -E`이므로, 컴파일하기 전인 이 단계부터 컴파일러가 결과에 영향을 줍니다.

macOS에서 `CROSS_COMPILE`을 빠뜨리면 `gcc`라는 이름의 Apple clang이 이 일을 맡습니다. clang은 `#`으로 시작하는 줄 앞에 공백을 넣었고, Kconfig는 그 줄을 알아보지 못했습니다.

```text
$ make O=../clang imx8mm_evk_defconfig
...
generated_defconfig:40:warning: unexpected data:  # CONFIG_SPL_SHARES_INIT_SP_ADDR is not set
generated_defconfig:51:warning: unexpected data:  # CONFIG_CMD_EXPORTENV is not set
generated_defconfig:52:warning: unexpected data:  # CONFIG_CMD_IMPORTENV is not set
generated_defconfig:53:warning: unexpected data:  # CONFIG_CMD_CRC32 is not set
generated_defconfig:117:warning: unexpected data:  # CONFIG_USB_STORAGE is not set
```

"끄라"는 지시 다섯 개가 기본값으로 돌아갔습니다. 첫 줄의 피해가 가장 큽니다. `SPL_SHARES_INIT_SP_ADDR`가 켜지면서 이 옵션이 꺼져 있을 때만 쓰는 `CONFIG_SPL_STACK=0x920000`도 함께 버려졌습니다. 그 결과 SPL의 스택이 `0x401FFE50`, 즉 아직 켜지지 않은 DRAM으로 갔습니다([Ch 24](/blog/embedded/bootloader/chapter24-spl-deep)). 스택 줄에 대해서는 경고도 나오지 않습니다. 그래도 빌드는 성공합니다.

### `savedefconfig`로 되돌려 비교합니다

`make savedefconfig`는 `.config`를 다시 짧은 형식으로 줄여 빌드 폴더의 `defconfig`에 씁니다. 원래 파일과 비교하면 버려진 줄이 `-`로 나타납니다.

```text
$ make O=../spl-log savedefconfig
$ diff -u configs/imx8mm_evk_defconfig ../spl-log/defconfig
...
 CONFIG_IMX_WATCHDOG=y
-CONFIG_SPL_LOG=y
```

줄 하나를 의심할 때는 `whynot.sh`가, 파일 전체를 볼 때는 이 비교가 편합니다. 옵션은 Kconfig에 나온 순서로 정리되므로, 끝에 덧붙인 줄은 살아남아도 위치가 바뀌어 차이로 보입니다. 결과를 `configs/`로 복사해 커밋하면 됩니다. 알파벳순으로 정렬하지 않습니다. 이 비교를 CI에 넣는 방법과 비교가 못 보는 것은 [Ch 30](/blog/embedded/bootloader/chapter30-bootloader-ci)에서 다룹니다.

## 2단계: SPL에 들어갔는가

조건을 알았으니 이번에는 `CONFIG_LOG=y`만 넣어 봅니다. `.config`에 들어갔고, `whynot.sh`도 `0`을 돌려줍니다. 하지만 SPL은 원래 빌드와 크기가 같습니다. 출력의 마지막 부분이 이유입니다.

```text
in .config: CONFIG_LOG=y
same option in every stage:
  CONFIG_LOG=y
  # CONFIG_SPL_LOG is not set
```

U-Boot는 `.config` 하나로 프로그램을 여러 개 만듭니다. `CONFIG_LOG`는 U-Boot 본체의 것이고 SPL은 `CONFIG_SPL_LOG`를 봅니다. 이 구분은 [`common/Makefile`](https://github.com/u-boot/u-boot/blob/v2024.04/common/Makefile#L99-L101)의 변수 하나로 이뤄집니다.

```make title="common/Makefile"
obj-$(CONFIG_$(SPL_TPL_)LOG) += log.o
obj-$(CONFIG_$(SPL_TPL_)LOG_CONSOLE) += log_console.o
```

[`$(SPL_TPL_)`](https://github.com/u-boot/u-boot/blob/v2024.04/scripts/Kbuild.include#L323-L337)는 본체를 빌드할 때 빈 문자열이고, SPL을 빌드할 때 `SPL_`입니다. TPL과 VPL은 일부 보드가 SPL 앞에 두는 단계이고([Ch 4](/blog/embedded/bootloader/chapter04-boot-stages)), 그때는 `TPL_`, `VPL_`이 됩니다. 비슷하게 생긴 `$(SPL_)`는 이 셋을 구분하지 않고 모두 `SPL_`입니다. C 코드에서는 [`CONFIG_IS_ENABLED(LOG)`](https://github.com/u-boot/u-boot/blob/v2024.04/include/linux/kconfig.h)가 같은 일을 합니다.

SPL의 오브젝트는 `spl/` 폴더에 따로 생깁니다. 같은 소스를 다른 설정으로 한 번 더 컴파일한 것이므로, 여기에 파일이 없으면 SPL에도 없습니다.

하지만 **있다고 들어간 것은 아닙니다.** 이유는 둘입니다. 옵션을 꺼도 같은 폴더에는 예전 `log.o`가 남고, 링커는 아무도 부르지 않는 함수를 버리기도 합니다. EVK 빌드에는 `spl/drivers/misc/mxc_ocotp.o`가 있지만 SPL에는 그 함수가 하나도 없습니다. 그래서 새 폴더에서 빌드해 비교하고, 크기도 함께 봅니다.

| defconfig에 더한 줄 | `spl/common/log.o` | SPL 코드와 데이터 |
|---|---|---:|
| 없음 | 없음 | 144,386바이트 |
| `CONFIG_LOG=y` | 없음 | 144,386바이트 |
| `CONFIG_LOG=y`, `CONFIG_SPL_LOG=y` | 있음 | 149,276바이트 |

크기는 `aarch64-elf-size`의 `text`와 `data`를 더한 값입니다. [Ch 24](/blog/embedded/bootloader/chapter24-spl-deep)의 144,400바이트는 같은 SPL을 마지막 심볼의 주소로 잰 값이라 조금 다릅니다. 모든 옵션에 `SPL_` 짝이 있지는 않습니다. 짝이 없으면 Makefile에서 그 파일이 `$(CONFIG_FOO)`와 `$(CONFIG_$(SPL_TPL_)FOO)` 가운데 무엇으로 묶였는지 봅니다. 앞의 것이면 두 프로그램에 모두 들어갑니다. 새 드라이버를 넣을 때도 `obj-y`로 적으면 끌 수 없으므로 이 모양을 따릅니다.

## 3단계: 원하는 메시지가 들어갔는가

이제 `CONFIG_LOG=y`와 `CONFIG_SPL_LOG=y`가 모두 `.config`에 있고 `log.o`도 SPL에 있습니다. 그런데 이 이미지는 **로그를 켜기 전보다 덜 말합니다.**

SPL이 다음 단계로 넘어가지 못하는 원인 하나는 BL31 없이 만든 이미지입니다. SPL에는 이때 나올 경고가 이미 있습니다. FIT에서 읽을 조각의 크기가 0이면 [`Skip load '...': image size is 0!`](https://github.com/u-boot/u-boot/blob/v2024.04/common/spl/spl_fit.c#L257-L261)을 찍는 코드입니다. 바이너리에 이 문자열이 있는지 봅니다.

```bash
strings ../spl-log/spl/u-boot-spl.bin | grep 'image size is 0'
```

| defconfig에 더한 줄 | 경고 문자열 |
|---|---|
| 없음 | 있음 |
| `CONFIG_LOG=y`, `CONFIG_SPL_LOG=y` | **없음** |
| 위에 `CONFIG_SPL_LOG_MAX_LEVEL=6`을 더함 | 있음 |

U-Boot의 로그 레벨은 숫자가 작을수록 심각합니다. 오류가 3, 경고가 4, 정보가 6, 디버그가 7이고, 정한 숫자보다 큰 메시지를 버립니다. 로그 기능이 꺼져 있으면 U-Boot는 [INFO(6)까지의 메시지를 그냥 `printf()`로 찍습니다](https://github.com/u-boot/u-boot/blob/v2024.04/include/log.h#L220-L225). 켜면 기준이 `CONFIG_SPL_LOG_MAX_LEVEL`로 바뀌는데, SPL의 기본값은 [3, 즉 오류까지](https://github.com/u-boot/u-boot/blob/v2024.04/common/Kconfig#L443-L446)입니다. 이 메시지는 경고(4)라서 컴파일할 때 빠졌습니다. 본체의 기본값은 6이라 두 단계가 다릅니다.

디버그 메시지까지 보려고 7로 올려도 한 번 더 걸립니다. 문자열은 바이너리에 들어가지만, 출력할 때 `CONFIG_LOG_DEFAULT_LEVEL`과 다시 비교하고 [더 자세한 메시지는 버립니다](https://github.com/u-boot/u-boot/blob/v2024.04/common/log.c#L163-L168). 이 값의 기본은 6이고 SPL용이 따로 없습니다. 7로 올리려면 [상한인](https://github.com/u-boot/u-boot/blob/v2024.04/common/Kconfig#L369-L372) 본체의 `CONFIG_LOG_MAX_LEVEL`도 7이어야 합니다. 즉 **바이너리에 문자열이 있다는 것도 출력된다는 증거는 아닙니다.** 없으면 절대 나오지 않는다는 것만 확실합니다.

그래서 처음의 문제에는 이렇게 답합니다.

- 경고와 정보 메시지만 필요하면 `CONFIG_SPL_LOG`를 켜지 않습니다. 원래 나오는 메시지입니다. 그런데도 화면이 조용하면 콘솔을 켜기 전에 멈췄거나, 그 코드까지 가지 못한 것입니다.
- 의심되는 파일이 정해졌으면 그 파일만 `DEBUG`로 컴파일합니다. 옵션도 defconfig도 건드리지 않습니다. 방법은 [Ch 9](/blog/embedded/bootloader/chapter09-dram-init#pc를-볼-수-없으면-debug를-켭니다)에 있습니다.
- 분류나 형식 같은 로그 기능이 필요할 때만 `CONFIG_LOG`, `CONFIG_SPL_LOG`, `CONFIG_SPL_LOG_MAX_LEVEL=6`을 함께 적습니다.

## 4단계: SPL에 자리가 있는가

SPL은 DRAM이 켜지기 전에 SoC 안의 작은 메모리에서 실행됩니다. 옵션을 켤 때마다 이 자리가 줄어듭니다. EVK의 한도는 `CONFIG_SPL_MAX_SIZE=0x27000`(159,744바이트)이고, [링커 스크립트](https://github.com/u-boot/u-boot/blob/v2024.04/arch/arm/cpu/armv8/u-boot-spl.lds#L14-L17)가 이 값을 메모리 영역의 길이로 씁니다.

```text title="arch/arm/cpu/armv8/u-boot-spl.lds"
MEMORY { .sram : ORIGIN = IMAGE_TEXT_BASE,
		LENGTH = IMAGE_MAX_SIZE }
```

코드와 데이터가 이 길이를 넘으면 링크가 실패합니다. 그런데 링크가 끝난 뒤에 SPL용 디바이스 트리가 뒤에 붙습니다. 이 부분은 링커가 세지 않습니다. 앞의 설정들을 나란히 놓으면 차이가 드러납니다. 여유는 `0x27000`에서 뺀 값입니다.

| 설정 | 코드와 데이터 | 여유 | `spl/u-boot-spl.bin` | 여유 |
|---|---:|---:|---:|---:|
| 원래 EVK | 144,386 | 15,358 | 152,599 | 7,145 |
| `SPL_LOG`, 레벨 3 | 149,276 | 10,468 | 157,479 | 2,265 |
| `SPL_LOG`, 레벨 6 | 149,542 | 10,202 | 157,743 | 2,001 |
| `SPL_LOG`, 레벨 7 | 155,160 | 4,584 | 163,359 | **-3,615** |

마지막 줄은 파일이 한도를 넘었는데도 빌드가 성공했습니다. 완성된 파일까지 검사하려면 `CONFIG_SPL_SIZE_LIMIT`을 적습니다. 이 보드의 기본값은 `0x0`이고 검사하지 않는다는 뜻입니다. `0x27000`을 적고 다시 빌드하면 멈춥니다.

```text
spl/u-boot-spl.bin exceeds file size limit:
  limit:  0x27000 bytes
  actual: 0x27e1f bytes
  excess: 0xe1f bytes
```

이 파일 뒤에는 DDR 펌웨어도 붙습니다. 실제 한도는 SoC의 메모리 배치에서 계산해야 하며, [Ch 24](/blog/embedded/bootloader/chapter24-spl-deep)에서 이 보드의 배치를 봅니다. 자리가 모자라면 한도를 늘리기 전에 쓰지 않는 `CONFIG_SPL_` 옵션부터 끕니다.

## 어느 파일을 고칠 것인가

옵션을 찾다 보면 설정이 아니라 코드를 고쳐야 할 때도 있습니다. 자주 여는 곳은 다음과 같습니다.

| 경로 | 내용 |
|---|---|
| `configs/` | 보드별 defconfig |
| `board/<vendor>/<board>/` | 보드 코드. EVK는 `board/freescale/imx8mm_evk/` |
| `arch/arm/mach-imx/imx8m/` | SoC 계열 코드(클록, 메모리 맵) |
| `arch/arm/dts/` | 디바이스 트리 소스 |
| `include/configs/` | 보드 헤더. Kconfig로 옮기지 않은 `CFG_` 값과 기본 환경 변수 |
| `common/`, `common/spl/` | 본체와 SPL의 공통 흐름 |
| `drivers/`, `fs/`, `net/`, `cmd/` | 드라이버, 파일 시스템, 네트워크, 명령 |
| `tools/` | PC에서 실행하는 도구(`mkimage`, binman) |

새 보드를 넣을 때 이 가운데 어디를 복사하고 고치는지는 [BSP Ch 6](/blog/embedded/bsp/chapter06-u-boot-porting)에서 끝까지 따라갑니다.

디바이스 트리도 옵션에 따라 들어가는 곳이 달라집니다. EVK의 `u-boot.bin`은 뒤에 자기 디바이스 트리를 붙이고 있습니다. 반면 이 시리즈가 자주 쓰는 `qemu_arm64`는 QEMU가 만들어 주는 것을 받으므로(`CONFIG_OF_BOARD=y`) `CONFIG_OF_OMIT_DTB=y`이고, `u-boot.bin`에 디바이스 트리가 없습니다. 받는 과정은 [Ch 6](/blog/embedded/bootloader/chapter06-device-tree)에서 봅니다.

## 자주 하는 실수

- **보드를 바꾸면서 같은 `O=` 폴더를 씁니다.** `.config`는 바뀌지만 앞 보드의 생성 파일이 남습니다. 보드와 설정마다 폴더를 따로 둡니다. 이 글의 비교도 설정마다 폴더를 나눠서 할 수 있었습니다.
- **`.config`만 고치고 끝냅니다.** 지금 빌드에는 들어가지만 다음에 defconfig를 적용하면 사라집니다. `savedefconfig`의 결과를 `configs/`에 남깁니다.
- **빌드 성공을 확인으로 삼습니다.** 이 글의 실패는 모두 빌드가 성공한 상태였습니다.

## 정리

- 옵션이 효과가 없으면 `.config`, 새 폴더에서 빌드한 `spl/`의 오브젝트, 바이너리의 문자열, 파일 크기 순서로 봅니다.
- `.config`에 줄이 없으면 조건이나 이름의 문제이고, 값이 다르면 `select`나 전처리기, 설명 문자열이 없는 옵션을 의심합니다. `whynot.sh`가 이것을 나눕니다.
- `CONFIG_FOO`는 본체용입니다. SPL에는 `CONFIG_SPL_FOO`가 따로 있는지 봅니다.
- 켰다고 더 나아지는 것은 아닙니다. `CONFIG_SPL_LOG=y`만 켜면 SPL의 경고가 오히려 사라집니다.
- 링커는 디바이스 트리가 붙은 최종 파일을 검사하지 않습니다. `CONFIG_SPL_SIZE_LIMIT`을 적어 둡니다.
- defconfig를 적용할 때도 `CROSS_COMPILE`을 줍니다.

## 다음 편

[Ch 4: Arm 임베디드 부트 단계](/blog/embedded/bootloader/chapter04-boot-stages)에서는 이렇게 만든 SPL과 본체가 메모리의 어디에 놓이는지, 그 사이에 TF-A의 BL31이 어떻게 들어오는지 봅니다.

## 근거 자료

U-Boot v2024.04의 소스입니다.

- 옵션 처리: [`scripts/kconfig/Makefile`](https://github.com/u-boot/u-boot/blob/v2024.04/scripts/kconfig/Makefile#L95-L97)(defconfig 전처리), [`scripts/kconfig/confdata.c`](https://github.com/u-boot/u-boot/blob/v2024.04/scripts/kconfig/confdata.c#L346-L430)(없는 이름은 조용히 넘기고, 알아보지 못한 줄만 `unexpected data`로 경고)
- 로그: [`include/log.h`](https://github.com/u-boot/u-boot/blob/v2024.04/include/log.h#L163-L225), [`doc/develop/logging.rst`](https://github.com/u-boot/u-boot/blob/v2024.04/doc/develop/logging.rst)
- 크기 검사: [`scripts/Makefile.spl`](https://github.com/u-boot/u-boot/blob/v2024.04/scripts/Makefile.spl#L198-L200)(`IMAGE_MAX_SIZE`), [`Makefile`](https://github.com/u-boot/u-boot/blob/v2024.04/Makefile#L372-L382)(`size_check`)
- [U-Boot v2024.04: Building with GCC](https://docs.u-boot.org/en/v2024.04/build/gcc.html)

## 관련 항목

- [Ch 9: DDR Controller 프로그래밍](/blog/embedded/bootloader/chapter09-dram-init) — SPL이 조용히 멈춘 자리를 PC나 `DEBUG` 출력으로 찾는 방법
- [Ch 24: SPL·TPL 내부 해부](/blog/embedded/bootloader/chapter24-spl-deep) — 이 글의 SPL이 메모리에 놓이는 자리와 큰 함수 찾기
- [Ch 30: 부트로더 CI](/blog/embedded/bootloader/chapter30-bootloader-ci) — defconfig 비교와 크기 검사를 자동으로 돌리기
- [BSP Ch 6: U-Boot 새 보드 포팅](/blog/embedded/bsp/chapter06-u-boot-porting) — 옵션은 맞는데 값이 옛 보드의 것일 때 찾는 방법
- [Buildroot Ch 3: Kconfig](/blog/embedded/buildroot/chapter03-kconfig) — 같은 설정 언어를 Buildroot에서 쓸 때
