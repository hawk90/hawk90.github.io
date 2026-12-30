---
title: "Buildroot Kconfig 설정 — menuconfig와 defconfig 작성"
slug: "embedded/buildroot/chapter03-kconfig"
date: 2026-05-19T09:03:00
description: "defconfig에 적은 옵션이 오류도 없이 이미지에서 빠지는 이유를 찾습니다. 사라진 줄을 한 번에 찾고, menuconfig 검색으로 맞지 않은 조건을 읽고, 고친 설정을 savedefconfig로 안전하게 저장하는 순서를 따라갑니다."
series: "Buildroot Practical"
seriesOrder: 3
tags: [embedded, buildroot, kconfig, defconfig]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **defconfig에 적었다고 켜진 것이 아닙니다.** Buildroot는 모르는 옵션과 조건이 맞지 않는 옵션을 오류 없이 버립니다. 적용한 뒤 `.config`에 남았는지 확인하고, 사라졌다면 menuconfig의 검색으로 이유를 찾습니다.

## 어떤 문제를 푸는가

보드에 프로그램 다섯 개를 더 넣기로 했습니다. 설정 파일에 다섯 줄을 적고 빌드했더니 끝까지 잘 끝났습니다. 그런데 보드에 올려 보니 **둘만 있고 셋은 없습니다.** 빌드 로그에도 오류가 없습니다. 셋은 어디서 사라졌을까요?

Buildroot의 설정은 리눅스 커널과 같은 도구인 Kconfig가 다룹니다. 이 도구에서 설정 파일은 둘입니다.

- **defconfig**는 사람이 정한 것만 적은 짧은 파일입니다. git에 커밋합니다.
- **`.config`**는 모든 옵션의 값을 적은 긴 파일입니다. defconfig를 펼쳐서 만들고, 빌드는 이것만 봅니다.

![defconfig를 make defconfig로 펼치면 .config가 되고 맞지 않는 줄은 오류 없이 버려짐. menuconfig는 .config를 바꾸고, savedefconfig는 .config에서 기본값과 다른 줄만 defconfig로 저장함. make는 .config로 이미지를 만듦](/images/blog/buildroot/diagrams/chapter03-config-roundtrip.svg)

세 줄은 왼쪽에서 오른쪽으로 가는 화살표에서 빠졌습니다. 이 글은 그 상황을 직접 만들고, 찾고, 고쳐서 다시 저장하는 데까지 갑니다. 기준은 **Buildroot 2026.02.3**입니다. 설정만 다루므로 빌드를 기다릴 필요가 없고, 각 명령은 몇 초면 끝납니다.

## 사라지는 줄을 직접 만들어 보기

QEMU용 defconfig에 다섯 줄을 더합니다. Buildroot 소스가 `~/buildroot`에 있다고 가정합니다. 결과는 따로 만든 `~/k3`에만 쓰므로 소스는 바뀌지 않습니다.

```bash
BR=$HOME/buildroot
mkdir -p ~/k3 && cd ~/k3
cp $BR/configs/qemu_aarch64_virt_defconfig gw_defconfig
cat >> gw_defconfig <<'EOF'
BR2_PACKAGE_OPENSHH=y
BR2_PACKAGE_SYSTEMD=y
BR2_PACKAGE_MOSQUITTO=y
BR2_PACKAGE_FMT=y
BR2_PACKAGE_HTOP=y
EOF
make -C $BR O=$PWD/out defconfig BR2_DEFCONFIG=$PWD/gw_defconfig
```

`O=`는 결과를 둘 폴더이고, `BR2_DEFCONFIG=`는 펼칠 파일입니다. 명령은 성공하고 마지막에 `configuration written to .../out/.config`라고 나옵니다. 빠진 줄에 대한 말은 없습니다.

어느 줄이 사라졌는지는 Buildroot에 든 `check-dotconfig.py`로 봅니다. defconfig의 각 줄이 `.config`에 그대로 있는지 비교하는 작은 스크립트입니다.

```bash
python3 $BR/support/scripts/check-dotconfig.py out/.config gw_defconfig
```

```text
WARN: defconfig gw_defconfig can't be used:
      Missing: BR2_PACKAGE_OPENSHH=y
      Missing: BR2_PACKAGE_SYSTEMD=y
      Missing: BR2_PACKAGE_FMT=y
```

빠진 셋이 바로 나왔습니다. 다 남아 있으면 아무것도 출력하지 않고 0으로 끝납니다. **이 명령을 defconfig를 적용할 때마다 돌리면** 긴 빌드가 끝난 뒤에야 알게 되는 일을 막을 수 있습니다. 변경을 자동으로 빌드하는 CI(Continuous Integration)에 넣는 방법은 [Ch 19](/blog/embedded/buildroot/chapter19-cicd)에 있습니다.

## 왜 사라졌는지 찾기

이유는 menuconfig의 검색이 알려 줍니다.

```bash
make -C out menuconfig
```

화살표로 움직이고 `Enter`로 하위 메뉴에 들어가며, `Y`와 `N`으로 켜고 끕니다. `?`는 도움말입니다. `/`를 누르고 옵션 이름을 넣습니다. 앞의 `BR2_`는 빼도 됩니다. 결과를 닫거나 화면을 나갈 때는 `Esc`를 두 번 누릅니다.

### 이름이 없는 옵션

`PACKAGE_OPENSHH`를 찾으면 한 줄만 나옵니다.

```text
No matches found.
```

그런 이름의 옵션이 없다는 뜻입니다. 철자를 보니 `OPENSSH`를 잘못 적었습니다. 철자가 맞는데도 없다면 Buildroot의 버전이 다르거나, 회사 패키지를 담은 외부 트리를 연결하지 않은 경우입니다([Ch 6](/blog/embedded/buildroot/chapter06-br2-external)).

### 조건이 맞지 않는 옵션

`fmt`는 C++ 문자열 라이브러리입니다. `PACKAGE_FMT`를 찾으면 이렇게 시작합니다.

```text
Symbol: BR2_PACKAGE_FMT [=n]
Type  : bool
Prompt: fmt
  Location:
    -> Target packages
      -> Libraries
(1)     -> Text and terminal handling
  Defined at package/fmt/Config.in:1
  Depends on: BR2_INSTALL_LIBSTDCPP [=n] && BR2_USE_WCHAR [=y]
```

`Depends on` 줄을 봅니다. `[=n]`은 지금 꺼져 있다는 뜻입니다. `&&`로 이은 조건은 모두 켜져야 하므로, 막고 있는 것은 `BR2_INSTALL_LIBSTDCPP` 하나입니다. C++ 표준 라이브러리입니다.

이 이름도 다시 검색합니다. `Prompt` 줄이 있으면 그 메뉴에서 직접 켤 수 있습니다. 여기서는 `Prompt`가 없고, 대신 `Selected by`의 첫 줄에 `BR2_TOOLCHAIN_BUILDROOT_CXX`가 나옵니다. **사람이 직접 켜는 옵션이 아니라 다른 옵션이 켜 주는 옵션**이라는 뜻입니다. 그래서 실제로 켤 것은 Toolchain 메뉴의 `Enable C++ support`입니다.

`PACKAGE_SYSTEMD`도 `Depends on`의 첫 조건이 `BR2_INIT_SYSTEMD [=n]`입니다. systemd는 커널 다음에 처음 실행되어 나머지를 띄우는 프로그램(init)이라, 패키지로 더하는 것이 아니라 기본값인 BusyBox init과 바꿔야 합니다. System configuration 메뉴의 `Init system`에서 고릅니다. 이것은 부팅 방식을 통째로 바꾸는 결정입니다. 이름만 보고 넣은 줄이라면 켜는 대신 지우는 것이 맞을 수 있습니다.

### 두 화살표: depends on과 select

방금 본 두 관계는 패키지의 `Config.in`에 이렇게 적혀 있습니다.

```text
config BR2_PACKAGE_OPENSSH
	bool "openssh"
	depends on BR2_USE_MMU # fork()
	select BR2_PACKAGE_OPENSSL
	select BR2_PACKAGE_ZLIB
```

- `depends on`은 **내가 켜지기 위한 조건**입니다. 맞지 않으면 메뉴에서 숨고, 파일에 적은 줄도 버려집니다.
- `select`는 **나를 켜면 함께 켜지는 것**입니다. 따로 적지 않아도 됩니다.

그래서 openssh를 켜는 데는 한 줄이면 됩니다. 원래 QEMU 설정에 그 한 줄만 더했더니 `y`인 옵션이 318개에서 364개로 늘었습니다. OpenSSL과 zlib, 그 하위 옵션이 따라 켜진 결과입니다.

### 검사를 통과하거나 다른 모양으로 사라지는 경우

같은 방법으로 세 가지를 더 해 봤습니다. 원인이 달라 고치는 법도 다릅니다.

| defconfig에 적은 것 | 적용할 때 | 결과와 고치는 법 |
|---|---|---|
| `BR2_INIT_SYSTEMD=y` 뒤에 `BR2_INIT_BUSYBOX=y` | `warning: override: ... changes choice state` | 하나만 고르는 메뉴라 뒤의 줄이 이김. 한 줄만 남김 |
| `BR2_TARGET_GENERIC_HOSTNAME=gateway` | 아무 말 없음 | 문자열에 따옴표가 없어 버려지고 기본값 `"buildroot"`가 됨. `"gateway"`로 적음 |
| `BR2_PACKAGE_CVS=y`(없어진 패키지) | 아무 말 없음. 검사도 통과 | 다음 `make`가 `You have legacy configuration in your .config!`로 멈춤 |

마지막 줄은 Buildroot를 새 버전으로 올린 뒤 자주 만납니다. 없어지거나 이름이 바뀐 옵션은 얼마 동안 `Legacy config options` 메뉴에 남습니다. 그 메뉴에서 켜진 항목의 도움말(`?`)을 읽으면 대신 쓸 옵션이 나옵니다. 바꾼 뒤에는 옛 옵션을 끕니다.

## 고쳐서 저장하기

`gw_defconfig`의 끝을 이렇게 고칩니다. 이번에는 systemd로 바꾸기로 정했다고 하겠습니다.

```text
BR2_PACKAGE_OPENSSH=y
BR2_INIT_SYSTEMD=y
BR2_PACKAGE_FMT=y
BR2_TOOLCHAIN_BUILDROOT_CXX=y
BR2_PACKAGE_MOSQUITTO=y
BR2_PACKAGE_HTOP=y
```

`BR2_PACKAGE_SYSTEMD=y`는 뺐습니다. `BR2_INIT_SYSTEMD`가 `select`로 켜 줍니다. 줄의 순서는 상관없어서, C++를 켜는 줄이 `fmt`보다 뒤에 있어도 됩니다.

**고친 defconfig는 다시 적용해야 합니다.** `.config`가 이미 있으면 `make`는 defconfig를 다시 읽지 않습니다. 앞의 `make ... defconfig` 명령을 한 번 더 실행하고 검사합니다. 이번에는 아무것도 나오지 않습니다. 실제로 빌드할 목록에도 들었는지 봅니다.

```text
$ make -s -C out show-targets | tr ' ' '\n' | grep -E '^(fmt|openssh|systemd)$'
fmt
openssh
systemd
```

> ⚠️ 다시 적용하면 menuconfig에서 바꾸고 저장하지 않은 것은 사라집니다. 남길 것이 있다면 아래의 `savedefconfig`를 먼저 합니다.

이미 빌드한 폴더에서 이렇게 C++나 CPU, init을 바꿨다면 `make clean` 뒤 전체를 다시 빌드합니다. Buildroot는 설정이 바뀐 것을 보고 필요한 부분만 골라 다시 빌드해 주지 않습니다. 패키지를 더하기만 했다면 보통 `make`로 충분합니다([매뉴얼의 기준](https://buildroot.org/downloads/manual/manual.html#full-rebuild)).

### menuconfig에서 바꾼 것을 defconfig로 옮기기

화면에서 바꾼 것은 `.config`에만 있습니다. `savedefconfig`가 기본값과 다른 줄만 골라 defconfig로 되돌립니다.

```bash
make -C out savedefconfig BR2_DEFCONFIG=$PWD/new_defconfig
diff gw_defconfig new_defconfig
```

고치지 않은 QEMU 설정으로 왕복하면 얼마나 줄어드는지 보입니다. 18줄이 5,149줄의 `.config`로 펼쳐졌다가 원본과 똑같은 18줄로 돌아왔습니다. openssh를 켜고 저장하면 한 줄만 늘어납니다. `y`가 46개 늘었어도 나머지는 다음에 펼칠 때 `select`와 기본값으로 다시 켜지기 때문입니다. 그래서 커밋할 파일은 `.config`가 아니라 defconfig입니다. 리뷰하는 사람이 **정한 것만** 볼 수 있습니다.

저장할 때 조심할 것이 둘 있습니다.

첫째, **`BR2_DEFCONFIG`를 빼면 적용했던 파일을 덮어씁니다.** Buildroot는 어느 파일을 펼쳤는지 `.config`에 기억합니다. `make qemu_aarch64_virt_defconfig`로 시작했다면 Buildroot 소스의 원본이 바뀝니다. 그래서 위처럼 새 이름을 주고 `diff`로 본 다음 바꿉니다.

둘째, **이미 사라진 줄은 저장하면 완전히 없어집니다.** 처음의 틀린 `gw_defconfig`를 적용한 상태에서 저장해 봤더니 `mosquitto`와 `htop`만 남고 나머지 셋은 파일에서도 지워졌습니다. 다음 사람은 셋을 넣으려 했다는 것조차 모릅니다. 저장하기 전에 `check-dotconfig.py`를 먼저 돌립니다.

`diff`에서 줄의 위치만 바뀌는 것은 괜찮습니다. `savedefconfig`는 메뉴 순서로 적습니다. `select`로 켜지는 옵션을 손으로 더 적을 필요도 없습니다. 다음에 저장할 때 빠지기 때문입니다.

## 어느 메뉴에서 무엇을 정하나

찾을 옵션의 이름을 모르면 메뉴에서 시작합니다. `qemu_aarch64_virt_defconfig`에서 각 메뉴의 값이 무엇인지 함께 적었습니다.

| 메뉴 | 정하는 것 | QEMU 설정의 값 |
|---|---|---|
| Target options | CPU 종류. 모든 컴파일 옵션이 여기서 나옴 | AArch64, 기본값 Cortex-A53 |
| Toolchain | 컴파일러를 직접 빌드할지 받을지, C 라이브러리, C++ ([Ch 11](/blog/embedded/buildroot/chapter11-toolchain)) | 직접 빌드. GCC 14.3.0, glibc |
| Build options | 받는 곳, 병렬 작업 수, ccache ([Ch 14](/blog/embedded/buildroot/chapter14-build-caching)) | `dl/`에 저장, CPU 수에 맞춤, ccache 꺼짐 |
| System configuration | 호스트 이름, root 비밀번호, init, `/dev` 관리 ([Ch 7](/blog/embedded/buildroot/chapter07-board-customize)) | `buildroot`, 비밀번호 없음, BusyBox, devtmpfs |
| Kernel | 커널 버전, 설정 파일, 디바이스 트리 ([Ch 12](/blog/embedded/buildroot/chapter12-kernel-customize)) | 6.18.7 |
| Target packages | 보드에 넣을 프로그램과 라이브러리 | BusyBox와 네트워크를 켜는 스크립트 |
| Filesystem images | 루트 파일시스템의 형식과 크기 ([Ch 8](/blog/embedded/buildroot/chapter08-filesystems)) | ext4, 60 MB |
| Bootloaders | U-Boot 등 ([Ch 13](/blog/embedded/buildroot/chapter13-uboot-integration)) | 없음. QEMU가 커널을 직접 올림 |
| Host utilities | 보드가 아니라 PC에서 쓸 도구. SD 카드 이미지를 만드는 genimage 등 | QEMU |
| Legacy config options | 없어지거나 이름이 바뀐 옵션 | 비어 있어야 함 |

> ⚠️ root 비밀번호의 기본값은 빈 문자열입니다. 바꾸지 않으면 누구나 비밀번호 없이 root로 로그인할 수 있습니다. 제품 이미지에는 `BR2_TARGET_GENERIC_ROOT_PASSWD`를 정하거나 root 로그인을 끕니다.

`/dev` 관리의 기본값은 커널이 장치 파일만 만드는 devtmpfs입니다. USB를 꽂을 때 스크립트를 실행해야 한다면 mdev나 eudev를 고릅니다.

커널, U-Boot, BusyBox는 자기 Kconfig를 따로 갖습니다. Buildroot의 menuconfig에는 그 안의 옵션이 없습니다. 커널 드라이버를 켜려면 `make linux-menuconfig`, U-Boot 명령을 켜려면 `make uboot-menuconfig`를 씁니다. 여기서 바꾼 것은 Buildroot의 `.config`가 아니라 `output/build/` 아래의 그 프로그램 폴더에 있어 `make clean`에 지워지므로 따로 저장합니다. U-Boot는 `make uboot-savedefconfig`가 그 폴더에 `defconfig`를 만듭니다. `BR2_TARGET_UBOOT_CUSTOM_CONFIG_FILE`로 내 파일을 지정해 두었다면 `make uboot-update-defconfig`가 그 파일까지 고칩니다. 커널은 [Ch 12](/blog/embedded/buildroot/chapter12-kernel-customize)에서 다룹니다.

## 개발용과 제품용을 나눌 때

개발용 이미지에만 ssh를 넣고 싶다면 defconfig를 두 벌 복사하는 대신, 공통 파일에 조각(fragment)을 더합니다. Buildroot에 든 `merge_config.sh`가 합쳐 줍니다. 다음은 Debian 13에서 실행한 결과입니다. 앞의 실험과 섞이지 않게 `mkdir -p ~/in ~/out-merge`로 새 폴더를 만들고, 조각 파일은 `~/in`에 두었습니다. macOS에서는 이 스크립트가 GNU용 `cp`와 `mktemp`를 전제해 실패했습니다.

```text
$ cat ~/in/with-ssh.config
BR2_PACKAGE_OPENSSH=y
BR2_PACKAGE_DROPBEAR=y
$ cd ~/out-merge
$ ~/buildroot/support/kconfig/merge_config.sh -m \
      ~/buildroot/configs/qemu_aarch64_virt_defconfig ~/in/with-ssh.config
Using /home/br/buildroot/configs/qemu_aarch64_virt_defconfig as base
Merging /home/br/in/with-ssh.config
#
# merged configuration written to .config (needs make)
#
$ make -C ~/buildroot O=$PWD olddefconfig
$ grep -E '^BR2_PACKAGE_(OPENSSH|DROPBEAR)=' .config
BR2_PACKAGE_DROPBEAR=y
BR2_PACKAGE_OPENSSH=y
```

`-m`은 파일을 이어 붙이기만 합니다. 뒤의 `olddefconfig`가 조건을 따져 `.config`를 완성하고, 맞지 않는 줄은 이때도 말없이 버려집니다. 그래서 **조각도 같은 방법으로 검사합니다.** 같은 폴더에서 `python3 ~/buildroot/support/scripts/check-dotconfig.py .config ~/in/with-ssh.config`를 실행하고, 아무것도 나오지 않으면 됩니다.

이렇게 만든 폴더에서는 `savedefconfig`를 하지 않습니다. 공통 부분과 조각이 한 파일로 합쳐집니다. 바꿀 것은 원래의 두 파일에 직접 적습니다.

## 정리

처음의 셋은 이유가 모두 달랐습니다. 하나는 철자가 틀렸고, 하나는 C++가 꺼져 있었고, 하나는 init을 바꿔야 켜지는 것이었습니다. 증상은 모두 "오류 없이 없음"이었습니다. 다음 순서로 가립니다.

1. defconfig를 다시 적용했는지 확인합니다. 파일만 고쳐서는 `.config`가 바뀌지 않습니다.
2. `check-dotconfig.py`로 사라진 줄을 찾습니다.
3. menuconfig에서 `/`로 검색합니다. 없으면 이름이나 버전, 있으면 `Depends on`의 `[=n]`을 봅니다.
4. 줄이 `.config`에 남았는데도 보드에 없다면 설정이 아니라 빌드 쪽 문제입니다. `make show-targets`에 있는지 보고, 있다면 [Ch 2](/blog/embedded/buildroot/chapter02-directory-structure#문제가-생기면-어디를-보나)의 순서로 갑니다.

## 다음 장 예고

[Ch 4: 첫 빌드](/blog/embedded/buildroot/chapter04-first-build)에서는 여기서 쓴 `qemu_aarch64_virt_defconfig`를 끝까지 빌드해 QEMU에서 부팅합니다.

## 근거 자료

- 설정 결과는 Buildroot 2026.02.3을 macOS의 GNU make 4.4.1로 실행한 것입니다. PC의 종류에 따라 고를 수 있는 옵션이 달라 `.config`의 줄 수는 다를 수 있습니다. Debian 13 arm64에서는 5,230줄이었습니다.
- 소스: `Makefile` 1045~1068행(defconfig와 savedefconfig), `Makefile.legacy` 9행, `support/scripts/check-dotconfig.py`, `support/kconfig/merge_config.sh`, `system/Config.in`, `package/fmt/Config.in`, `package/openssh/Config.in`, `package/gcc/Config.in.host` 84행
- [Buildroot 매뉴얼 — 전체를 다시 빌드해야 하는 때](https://buildroot.org/downloads/manual/manual.html#full-rebuild)

## 관련 항목

- [Ch 2: 디렉터리 구조](/blog/embedded/buildroot/chapter02-directory-structure) — defconfig와 `output/`이 어디에 있고 무엇을 지워도 되는지
- [Ch 5: 패키지 시스템](/blog/embedded/buildroot/chapter05-package-system) — `Config.in`과 짝이 되는 `.mk` 파일이 하는 일
- [Ch 6: 외부 트리](/blog/embedded/buildroot/chapter06-br2-external) — 내 defconfig를 Buildroot 소스 밖에 두는 방법
- [BSP Development Ch 8: Linux 커널 BSP 설정](/blog/embedded/bsp/chapter08-kernel-config) — 같은 Kconfig를 커널에서 쓸 때의 저장과 병합
