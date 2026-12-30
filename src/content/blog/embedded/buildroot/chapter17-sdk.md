---
title: "Buildroot SDK 생성·배포 — make sdk와 application 워크플로"
slug: "embedded/buildroot/chapter17-sdk"
date: 2026-05-19T09:17:00
description: "Buildroot의 make sdk로 앱 개발용 컴파일러를 묶고, 다른 PC에 풀어 CMake·Meson·Autotools로 빌드합니다. 컴파일은 됐는데 보드에서 GLIBC not found로 멈추는 앱을 보드에 올리기 전에 스크립트로 가려냅니다."
series: "Buildroot Practical"
seriesOrder: 17
tags: [embedded, buildroot, sdk, toolchain, application]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **SDK는 특정 보드 이미지와 한 쌍입니다.** `make sdk`는 이미지를 만든 컴파일러와 라이브러리를 그대로 묶습니다. 앱 개발자는 Buildroot 없이 빌드할 수 있지만, 짝이 아닌 이미지에 올린 앱은 컴파일이 잘 됐어도 시작하지 못할 수 있습니다.

## 어떤 문제를 푸는가

보드에 들어갈 앱을 짜는 동료가 있습니다. 커널이나 루트 파일시스템(rootfs)은 고치지 않으므로 Buildroot 트리 전체는 필요 없습니다. 그래서 컴파일러와 라이브러리만 묶은 SDK(Software Development Kit)를 건넸습니다.

동료가 만든 앱 `gateway`는 경고 없이 컴파일됐습니다. 그런데 보드에서는 `main()`에 들어가기도 전에 멈추고, 이런 문구가 나옵니다.

```text
./gateway: .../libc.so.6: version `GLIBC_2.38' not found (required by ./gateway)
```

더 이상한 점도 있습니다. 같은 SDK로 만든 작은 시험 프로그램은 같은 보드에서 잘 돕니다. **SDK가 잘못된 것일까요, 보드가 잘못된 것일까요? 그리고 보드에 올리기 전에 알 수는 없을까요?**

이 글은 SDK를 만들고, 다른 PC에 풀고, 앱을 빌드하고, 보드와 맞는지 확인하는 순서로 갑니다. SDK를 만들고 쓴 결과는 [Ch 4](/blog/embedded/buildroot/chapter04-first-build)와 같은 환경(Buildroot 2026.02.3의 QEMU AArch64 설정, Debian 13 arm64 가상 머신)에서 얻었습니다.

![Buildroot 빌드 한 번에서 SDK와 보드 이미지가 함께 나옴. SDK로 컴파일한 앱에는 필요한 라이브러리와 버전이 적히고, 보드에는 이미지에 든 라이브러리가 있음. 앱을 실행할 때 동적 로더가 둘을 대조함](/images/blog/buildroot/diagrams/chapter17-one-build-two-outputs.svg)

그림의 두 갈래가 같은 빌드에서 나왔다면 오른쪽의 대조는 통과합니다. SDK만 새것으로 바꾸거나 보드만 옛 이미지로 두면 어긋날 수 있습니다.

## make sdk — 무엇이 생기는가

먼저 `menuconfig`의 Host utilities에서 `host environment-setup`(`BR2_PACKAGE_HOST_ENVIRONMENT_SETUP`)을 켭니다. 빌드에 필요한 환경 변수를 한 번에 정하는 스크립트를 SDK에 넣는 옵션이고, 기본은 꺼져 있습니다. C++ 앱도 빌드한다면 `BR2_TOOLCHAIN_BUILDROOT_CXX`도 지금 켭니다. 그다음 `make sdk`를 실행합니다. 이미 빌드가 끝난 트리에서 41초 걸렸습니다.

```text
$ make sdk
>>>   Preparing the SDK
>>>   Generating SDK tarball
$ ls -l output/images/*sdk*
-rw-r--r-- 1 br br 290255986 Nov 16 07:22 output/images/aarch64-buildroot-linux-gnu_sdk-buildroot.tar.gz
```

압축 파일은 290,255,986바이트(약 277 MB)이고 풀면 약 1.1 GB입니다. 내용은 `output/host/`를 통째로 담은 것입니다. 자주 쓰는 곳은 이렇습니다.

| 경로 | 역할 |
|---|---|
| `bin/aarch64-buildroot-linux-gnu-gcc` 등 | PC에서 실행하는 크로스 컴파일러와 도구 |
| `aarch64-buildroot-linux-gnu/sysroot/` | 보드용 헤더와 라이브러리. 빌드할 때 `staging/`으로 보이던 곳 |
| `environment-setup` | `CC`, `CFLAGS`, `PATH` 등을 정하는 스크립트 |
| `share/buildroot/toolchainfile.cmake` | CMake용 설정 |
| `etc/meson/cross-compilation.conf` | Meson용 설정 |
| `relocate-sdk.sh` | 푼 위치에 맞게 경로를 고치는 스크립트 |

컴파일러는 PC에서 실행되는 프로그램이므로 **SDK를 만든 PC와 같은 종류의 PC에서만 돕니다.** 이 SDK의 컴파일러를 `file`로 보면 보드용이라서가 아니라 만든 PC가 arm64라서 `ARM aarch64`라고 나옵니다.

```text
$ file bin/aarch64-buildroot-linux-gnu-gcc.br_real
bin/aarch64-buildroot-linux-gnu-gcc.br_real: ELF 64-bit LSB executable, ARM aarch64, version 1 (GNU/Linux), dynamically linked, interpreter /lib/ld-linux-aarch64.so.1, ...
```

동료의 PC가 x86_64라면 x86_64 PC에서 `make sdk`를 따로 돌립니다. 종류가 같아도 동료의 배포판이 더 오래됐다면 컴파일러 자신이 실행되지 않을 수 있습니다. 그래서 쓸 PC 중 가장 오래된 배포판에서 만듭니다([Ch 11](/blog/embedded/buildroot/chapter11-toolchain#셋째-길-내-toolchain을-한-번만-빌드하기)).

## 푼 다음에는 relocate부터

SDK 안의 텍스트 파일에는 만든 PC의 경로 `/home/br/buildroot/output/host`가 적혀 있습니다. 이 SDK에서는 466개였습니다. 컴파일러 경로를 적은 Meson 설정도 그중 하나라서, 그냥 쓰면 없는 컴파일러를 찾습니다. 푼 자리에서 `relocate-sdk.sh`를 한 번 실행하면 이 경로를 새 위치로 바꿉니다.

```bash
mkdir -p "$HOME/sdk"
tar xzf aarch64-buildroot-linux-gnu_sdk-buildroot.tar.gz -C "$HOME/sdk"
cd "$HOME/sdk/aarch64-buildroot-linux-gnu_sdk-buildroot"
./relocate-sdk.sh
```

SDK를 `/tmp/sdkt`에 풀고 두 번 실행하면 이렇게 나옵니다. 두 번째에는 바꿀 것이 없습니다.

```text
$ ./relocate-sdk.sh
Relocating the buildroot SDK from /home/br/buildroot/output/host to /tmp/sdkt/aarch64-buildroot-linux-gnu_sdk-buildroot ...
$ ./relocate-sdk.sh
This buildroot SDK has already been relocated!
```

나중에 폴더를 옮기거나 이름을 바꾸면 다시 실행합니다. 스크립트는 마지막 위치를 `share/buildroot/sdk-location`에 적어 두므로, 필요한지는 현재 위치와 비교하면 압니다.

```bash
[ "$(cat share/buildroot/sdk-location)" = "$(pwd -P)" ] && echo ok || echo "run ./relocate-sdk.sh"
```

이 스크립트가 바꾸는 것은 **텍스트 파일에 적힌 `output/host` 경로**뿐입니다. 그래서 하나가 남습니다. 커널도 함께 빌드한 설정이라면 `environment-setup`의 `KERNELDIR`은 여전히 만든 PC의 커널 소스를 가리킵니다.

```text
export "KERNELDIR=/home/br/buildroot/output/build/linux-6.18.7/"
```

SDK에는 커널 빌드 트리가 없습니다. 커널 모듈은 SDK가 아니라 Buildroot 안에서 패키지로 빌드합니다.

## 앱 빌드하기

새 셸을 열고 환경 스크립트를 읽어 들입니다. `source`는 스크립트가 정한 변수를 지금 셸에 남기는 명령입니다. bash와 zsh에서만 동작합니다.

```bash
source "$HOME/sdk/aarch64-buildroot-linux-gnu_sdk-buildroot/environment-setup"
$CC $CFLAGS -o /tmp/hi /tmp/hi.c
file /tmp/hi
```

`/tmp/hi.c`는 문장 하나를 찍는 C 파일입니다. `printf '#include <stdio.h>\nint main(void) { puts("hi"); return 0; }\n' > /tmp/hi.c`로 먼저 만듭니다. 결과는 이랬습니다. `ARM aarch64`가 보드용이라는 표시이고, `for GNU/Linux 6.18.0`은 이 glibc가 전제하는 가장 오래된 커널입니다. 더 오래된 커널에서 생기는 문제는 [Ch 11](/blog/embedded/buildroot/chapter11-toolchain#커널-헤더는-어느-버전으로-고르나)에서 다룹니다.

```text
/tmp/hi: ELF 64-bit LSB pie executable, ARM aarch64, version 1 (SYSV), dynamically linked, interpreter /lib/ld-linux-aarch64.so.1, for GNU/Linux 6.18.0, not stripped
```

이 셸에서는 `CC`가 보드용 컴파일러입니다. PC에서 돌릴 프로그램은 다른 셸에서 빌드합니다.

프로젝트가 쓰는 빌드 시스템마다 SDK를 알려 주는 방법이 다릅니다.

| 빌드 시스템 | 설정하는 명령 |
|---|---|
| CMake | `cmake -B build -DCMAKE_TOOLCHAIN_FILE="$TC" -DCMAKE_INSTALL_PREFIX=/usr`. 먼저 `TC="$SDK_PATH/share/buildroot/toolchainfile.cmake"` |
| Meson | `meson setup build --cross-file "$SDK_PATH/etc/meson/cross-compilation.conf" --prefix=/usr` |
| Autotools | `./configure --host=aarch64-buildroot-linux-gnu --prefix=/usr` |
| Makefile | `make CC="$CC" CFLAGS="$CFLAGS" LDFLAGS="$LDFLAGS"` |

`/usr`는 보드에서 설치될 위치입니다. PC에서 `make install`을 할 때는 `DESTDIR="$PWD/install"`을 붙여 PC의 `/usr`에 쓰지 않게 합니다. 설정이 끝나면 나머지는 평소와 같습니다.

### 빌드는 되는데 PC의 라이브러리를 찾는 경우

`environment-setup`은 `cmake`를 위 옵션이 붙은 별칭(alias)으로 바꿔 줍니다. 터미널에서는 `cmake`만 쳐도 됩니다. 그런데 **bash 스크립트 안에서는 별칭이 펼쳐지지 않습니다.** CI에서 돌리는 `build.sh`가 바로 그런 경우입니다. `CC`는 환경 변수라서 컴파일러는 맞지만, CMake가 PC용 빌드로 알고 `/usr/include`나 `/usr/lib`에서 라이브러리를 찾습니다.

별칭과 toolchain file이 실제로 만드는 차이를 작은 `CMakeLists.txt`로 확인했습니다. `zlib.h`를 찾는 `find_path()` 한 줄만 있고, SDK에는 zlib이 없습니다. 2026.02.3의 `environment-setup`과 `toolchainfile.cmake.in`으로 만든 축소판 SDK를 macOS에서 썼습니다.

| `build.sh`에서 부른 명령 | `zlib.h`를 찾은 결과 |
|---|---|
| `cmake`(별칭을 기대함) | PC의 헤더를 찾음. 별칭이 안 펼쳐짐 |
| `cmake -DCMAKE_TOOLCHAIN_FILE=...` | `NOTFOUND` |

여기서는 `NOTFOUND`가 옳은 답입니다. SDK에 없는 라이브러리는 보드에도 없으니 Buildroot 설정에 zlib을 추가해야 합니다. 스크립트에서는 늘 표의 전체 명령을 씁니다.

`pkg-config`도 비슷합니다. SDK의 `pkg-config`는 `PKG_CONFIG_LIBDIR`와 `PKG_CONFIG_SYSROOT_DIR`이 비어 있을 때만 SDK 안을 봅니다. PC의 셸 설정에서 이 값을 정해 두었다면 `unset`합니다.

C++ 앱에서만 컴파일러를 찾지 못한다면 `echo $CXX`를 봅니다. C++를 켜지 않고 만든 SDK는 `CXX=no`를 내보냅니다. 옵션을 켜고 SDK를 다시 만드는 것 말고는 방법이 없습니다.

### VS Code나 CLion에서 쓰려면

IDE도 별칭을 쓰지 않으므로 toolchain file을 직접 알려 줍니다. VS Code의 CMake Tools라면 프로젝트의 `.vscode/settings.json`에 적습니다. 경로는 SDK를 푼 위치로 바꿉니다.

```json title=".vscode/settings.json"
{
    "cmake.configureArgs": [
        "-DCMAKE_TOOLCHAIN_FILE=/opt/sdk/aarch64-buildroot-linux-gnu_sdk-buildroot/share/buildroot/toolchainfile.cmake"
    ]
}
```

CMake를 쓰지 않는 프로젝트에서는 편집기가 PC의 헤더로 빨간 줄을 긋습니다. `.vscode/c_cpp_properties.json`의 `compilerPath`를 SDK의 `bin/aarch64-buildroot-linux-gnu-gcc`로, `intelliSenseMode`를 `linux-gcc-arm64`로 정합니다. CLion에서는 CMake profile의 CMake options에 같은 `-DCMAKE_TOOLCHAIN_FILE=...`을 넣습니다.

## 보드에 올리기 전에 맞춰 보기

처음의 문제로 돌아갑니다. 앱 파일에는 필요한 것의 목록이 들어 있습니다. 어떤 라이브러리가 필요한지(`libc.so.6`), 그 라이브러리가 어느 버전표를 가져야 하는지(`GLIBC_2.38`)입니다. glibc는 함수마다 그 함수가 들어온 버전을 붙여 두고, 링커가 앱이 실제로 쓴 함수의 버전만 앱에 적습니다. 보드에서 앱을 띄우는 동적 로더(dynamic loader)는 이 목록과 보드의 라이브러리를 대조하고, 라이브러리나 버전이 하나라도 없으면 `main()`에 들어가기 전에 멈춥니다. 함수가 없는 경우는 그 함수를 처음 부를 때에야 드러나기도 합니다.

목록은 `readelf`로 볼 수 있으니 PC에서도 같은 대조를 할 수 있습니다. 부록의 `fitcheck.py`가 그 일을 합니다. 앱과 보드의 rootfs를 받아 라이브러리, 버전, 함수 이름을 차례로 찾습니다.

보드용 rootfs는 이미지와 함께 나온 `output/images/rootfs.tar`에서 라이브러리만 풉니다. 이 파일은 `BR2_TARGET_ROOTFS_TAR`를 켰을 때 생깁니다. 기본값은 켜짐이지만 이 글의 QEMU 설정은 꺼 두었으므로, Filesystem images 메뉴에서 `tar the root filesystem`을 켜고 `make`를 다시 실행합니다.

```bash
mkdir -p board
tar xf rootfs.tar -C board ./lib ./usr/lib
python3 fitcheck.py ./gateway board
```

이미지가 없고 보드만 있다면 보드에서 직접 가져옵니다. 현장에 있는 보드가 어떤 이미지인지 모를 때도 이쪽이 확실합니다.

```bash
mkdir -p board
ssh root@192.0.2.10 'tar cf - -C / lib usr/lib' | tar xf - -C board
```

### SDK가 보드보다 새것일 때

직접 해 볼 수 있도록 Debian의 arm64 패키지로 같은 상황을 만듭니다. Debian 13(glibc 2.41)이 새 SDK, Debian 12(glibc 2.36)가 옛 이미지를 얹은 보드 역할입니다. 앱은 Debian 13에서 만든 `sort`입니다. 부록의 `fetch.sh`가 약 96 MB를 풀어 놓습니다. arm64 프로그램을 실행하지 않고 읽기만 하므로 x86_64 PC에서도 됩니다.

```bash
bash fetch.sh
python3 fitcheck.py new-app/usr/bin/sort old
```

```text
FAIL  libc.so.6: no GLIBC_2.38, needed by (program)
FAIL  __isoc23_sscanf: no library has it, needed by (program)
FAIL  __isoc23_strtol: no library has it, needed by (program)
FAIL  __isoc23_strtoul: no library has it, needed by (program)
FAIL  __isoc23_strtoumax: no library has it, needed by (program)
FAIL: 2 libraries checked against old
```

첫 줄이 보드에서 볼 문구와 같은 이유입니다. 나머지 네 줄은 그 버전이 왜 필요했는지 알려 줍니다. `__isoc23_strtol`은 소스에 쓴 적이 없는 이름입니다. glibc 2.38부터 헤더가 조건에 따라 `strtol()` 호출을 이 새 함수로 바꿉니다. C23에서 `0b101` 같은 2진수도 읽게 됐기 때문입니다. **소스를 한 줄도 고치지 않아도 새 SDK로 다시 컴파일하면 요구하는 버전이 올라갈 수 있습니다.**

같은 Debian 13에서 만든 `cat`은 옛 보드에서도 통과합니다.

```text
$ python3 fitcheck.py new-app/usr/bin/cat old
OK: 2 libraries checked against old
```

`cat`은 2.36보다 나중에 들어온 함수를 쓰지 않았습니다. 처음에 작은 시험 프로그램만 돌았던 까닭도 이렇게 설명됩니다. 그러니 작은 프로그램이 돈다고 해서 SDK와 보드가 맞는다고 볼 수 없습니다. **실제로 올릴 앱마다 확인합니다.**

### 보드가 SDK보다 새것일 때

반대 방향은 라이브러리에 따라 갈립니다. 옛 Debian에서 만든 두 프로그램을 새 보드와 대조합니다.

```text
$ python3 fitcheck.py old-app/usr/bin/sort new
OK: 2 libraries checked against new
$ python3 fitcheck.py old-app/usr/bin/openssl new
FAIL  libssl.so.1.1: not on the board, needed by (program)
FAIL  libcrypto.so.1.1: not on the board, needed by (program)
FAIL: 5 libraries checked against new
```

glibc는 새 버전에도 옛 버전표를 남겨 두므로 `sort`는 통과했습니다. OpenSSL은 1.1에서 3으로 오면서 파일 이름이 `libssl.so.1.1`에서 `libssl.so.3`으로 바뀌었습니다. 호환되지 않는 변경이 있으면 이름 끝의 숫자를 올리는 것이 관례입니다. **보드만 업데이트해도 앱을 다시 빌드해야 하는 경우**가 이것입니다.

### 무엇을 바꾸나

| 결과 | 뜻 | 할 일 |
|---|---|---|
| `no GLIBC_...`, `no GLIBCXX_...` | 앱이 보드보다 새 glibc나 libstdc++로 컴파일됨 | 보드 이미지와 짝인 SDK로 다시 빌드. 보드를 올릴 계획이면 이미지를 먼저 배포 |
| `libX.so.N: not on the board` | 라이브러리가 이미지에 없거나 번호가 다름 | `board`에서 `libX.so*`를 찾음. 없으면 Buildroot 설정에 패키지 추가, 번호가 다르면 짝인 SDK로 다시 빌드 |
| `no library has it` | 이름은 같지만 함수가 없는 라이브러리 | 라이브러리의 버전이나 켜진 기능이 다름. 짝인 SDK로 다시 빌드 |
| `Machine`이 다름 | 다른 CPU용 | SDK나 rootfs를 잘못 고름 |
| `OK` | 이름과 버전은 모두 있음 | 보드에서 기능 시험 |

보드의 `libc.so.6`만 새 파일로 바꾸는 것은 해결책이 아닙니다. 보드의 모든 프로그램이 그 파일을 쓰고, 동적 로더와 버전이 어긋나면 셸조차 뜨지 않을 수 있습니다. SDK의 sysroot에 새 라이브러리를 손으로 넣는 것도 마찬가지로 피합니다. 컴파일은 되지만 보드에는 그 파일이 없습니다.

`OK`가 보장하지 않는 것도 있습니다. 실행 중에 `dlopen()`으로 여는 플러그인은 앱의 목록에 없으므로 플러그인 파일도 따로 확인합니다. 이름은 같은데 동작이나 구조체 모양이 바뀐 경우, 커널이 너무 오래된 경우, 설정 파일이 없는 경우도 잡지 못합니다. 보드의 라이브러리를 `/opt` 같은 곳에 두었다면 그 폴더를 셋째 인자로 줍니다. 다만 보드의 로더도 그 폴더를 찾아야 합니다. 앱의 `RUNPATH`나 보드의 `/etc/ld.so.conf`에 있는지 확인합니다.

## 짝을 잃지 않게 이름 붙이기

SDK에는 어느 커밋에서 만들었는지 적힌 파일이 없습니다. 몇 달 뒤 SDK 두 개를 놓고 어느 것이 이 보드의 짝인지 알려면, 만들 때 같은 이름을 양쪽에 남겨야 합니다. 이미지를 묶기 직전에 실행되는 post-build 스크립트([Ch 7](/blog/embedded/buildroot/chapter07-board-customize))에서 한 번에 적습니다. 외부 트리의 이름이 `ACME`인 예입니다.

```bash
#!/bin/sh
# post-build.sh: the same line goes into the rootfs and into the SDK.
set -eu
id="acme-gateway $(git -C "$BR2_EXTERNAL_ACME_PATH" describe --tags --always --dirty)"
echo "$id" > "$TARGET_DIR/etc/acme-release"
mkdir -p "$HOST_DIR/share/buildroot"
echo "$id" > "$HOST_DIR/share/buildroot/acme-release"
```

실행 권한을 주고 `BR2_ROOTFS_POST_BUILD_SCRIPT`에 더합니다. `make sdk`는 이미지를 먼저 끝낸 뒤 `output/host`를 묶으므로 두 파일이 같은 빌드의 이름을 갖습니다. 커밋하지 않은 수정이 있으면 이름 끝에 `-dirty`가 붙으므로, 그런 SDK는 배포하지 않습니다.

압축 파일의 이름은 `BR2_SDK_PREFIX`로 정합니다. 압축을 풀었을 때의 폴더 이름도 이 값이 됩니다. 나중에 파일 이름만 바꾸면 폴더 이름은 그대로 남습니다.

```bash
set -eu
name=acme-gateway-sdk-v1.4.2-$(uname -m)
make sdk BR2_SDK_PREFIX="$name"
cd output/images
sha256sum "$name.tar.gz" > "$name.tar.gz.sha256"
```

`uname -m`은 이 SDK가 도는 PC의 종류입니다. `tar.gz`, `sha256`과 함께 `rootfs.tar`도 같은 폴더에 올리면 앱 개발자가 `fitcheck.py`를 바로 돌릴 수 있습니다. 받은 쪽은 풀기 전에 `sha256sum -c`로 파일이 온전한지 봅니다. CI에서 이 산출물을 이미지와 함께 남기는 방법은 [Ch 19](/blog/embedded/buildroot/chapter19-cicd#산출물-남기기)에 있습니다.

앱을 올리기 전 보드의 `/etc/acme-release`와 SDK의 `share/buildroot/acme-release`를 비교합니다. 같으면 짝입니다. 다르더라도 앱이 못 도는 것은 아니므로, 그때는 `fitcheck.py`로 판단합니다.

## 앱 쪽에서 라이브러리를 자주 바꾼다면

Buildroot SDK는 만든 시점에 고정됩니다. 앱 개발자가 새 라이브러리를 쓰려면 Buildroot 설정에 패키지를 추가하고, 이미지와 SDK를 모두 다시 만들어 나눠야 합니다. 한 달에 한 번이면 괜찮지만 매일이라면 일이 됩니다.

Yocto에도 SDK가 두 가지 있습니다. `populate_sdk`로 만드는 표준 SDK는 Buildroot의 것처럼 컴파일러와 sysroot를 고정해 담습니다. `populate_sdk_ext`로 만드는 확장 SDK(eSDK)는 `devtool`이 들어 있어, 앱 개발자가 자기 PC에서 라이브러리를 추가해 빌드해 볼 수 있습니다. 이것만으로 빌드 시스템을 옮길 이유는 되지 않습니다. 다른 조건까지 함께 따지는 방법은 [Ch 20](/blog/embedded/buildroot/chapter20-yocto-migration)에서 다룹니다.

## 막혔을 때 보는 순서

| 증상 | 확인 | 조치 |
|---|---|---|
| 컴파일러가 `Exec format error` | `file bin/*-gcc.br_real`과 `uname -m` | 이 PC와 같은 종류의 PC에서 만든 SDK 사용 |
| PC에서 컴파일러를 부를 때 `GLIBC_... not found` | 메시지 앞의 프로그램이 `gcc` 쪽 | SDK를 더 오래된 배포판에서 다시 만듦 |
| 보드에서 앱을 부를 때 `GLIBC_... not found` | 메시지 앞의 프로그램이 앱 | `fitcheck.py`로 짝 확인 |
| 만든 PC의 경로가 오류에 나옴 | `share/buildroot/sdk-location` | `relocate-sdk.sh` 실행 |
| 앱이 PC용으로 나옴 | `echo $CC`, `file 앱` | 같은 셸에서 `environment-setup`을 다시 읽음 |
| 링크에서 PC의 `/usr/lib`가 나옴 | 빌드 로그의 `cmake` 명령, `PKG_CONFIG_*` | toolchain file을 직접 지정, 변수 `unset` |

앞의 셋은 비슷해 보여도 고칠 대상이 다릅니다. PC에서 났다면 SDK와 PC, 보드에서 났다면 앱과 이미지를 맞춥니다.

## 정리

처음의 `gateway`는 SDK도 보드도 고장 난 것이 아니었습니다. 둘이 다른 빌드에서 나왔을 뿐입니다. 작은 프로그램이 돈 것은 새 glibc 함수를 쓰지 않았기 때문입니다.

- 만드는 쪽은 SDK와 이미지를 같은 빌드에서 만들고, 양쪽에 같은 이름을 남깁니다.
- 받는 쪽은 풀고 나서 `relocate-sdk.sh`를 실행하고, 스크립트에서는 toolchain file을 직접 적습니다.
- 올리기 전에는 앱마다 보드의 라이브러리와 대조합니다. 통과하면 필요한 라이브러리와 버전이 보드에 있다는 뜻입니다. 실제로 시작하고 동작하는지는 보드에서 시험합니다.

## 다음 편

SDK와 이미지를 짝으로 내보냈다면 그 안의 라이브러리를 계속 돌봐야 합니다. [Ch 18: Security·CVE 추적](/blog/embedded/buildroot/chapter18-security-cve)에서는 배포한 이미지에 든 패키지와 알려진 취약점을 대조합니다.

## 부록: 스크립트

`fitcheck.py`는 Python 3.8 이상과 `readelf`(binutils)가 필요합니다. `readelf`가 없으면 SDK의 `aarch64-buildroot-linux-gnu-readelf`를 `READELF` 환경 변수로 지정합니다. 끝낼 때의 값은 통과가 0, 실패가 1이라서 CI에서 그대로 쓸 수 있습니다.

<details>
<summary>fitcheck.py — 앱이 필요로 하는 것이 보드에 있는지 대조</summary>

```python
#!/usr/bin/env python3
"""Will this program find what it needs on the board?
usage: fitcheck.py PROGRAM ROOTFS_DIR [extra library dirs inside the rootfs]
READELF selects the readelf to use."""
import glob
import os
import re
import sys
from subprocess import check_output

READELF = os.environ.get("READELF", "readelf")
root = sys.argv[2] if len(sys.argv) > 2 else ""
DIRS = [os.path.join(root, d.strip("/")) for d in
        ["lib", "usr/lib", "lib64", "usr/lib64"] + sys.argv[3:]]
DIRS += glob.glob(root + "/usr/lib/*-linux-gnu*") + glob.glob(root + "/lib/*-linux-gnu*")


def look(path):
    text = check_output([READELF, "-W", "-h", "-d", "-V", "--dyn-syms", path], text=True,
                        env={**os.environ, "LC_ALL": "C"})
    defs, needs, where, lib = set(), [], None, None
    for line in text.splitlines():
        if line.startswith("Version "):
            where = line.split()[1]                      # symbols, definition or needs
        if where == "definition" and (m := re.search(r"Name: (\S+)", line)):
            defs.add(m[1])
        elif where == "needs" and (m := re.search(r"File: (\S+)", line)):
            lib = m[1]
        elif where == "needs" and (m := re.search(r"Name: (\S+)\s+Flags: (\S+)", line)):
            if m[2] != "WEAK":
                needs.append((lib, m[1]))
    have, want = set(), set()
    for m in re.finditer(r"^\s*\d+: \S+\s+\S+ \S+\s+(\S+)\s+\S+\s+(\S+) ([^@\s]+)", text, re.M):
        if m[2] != "UND":
            have.add(m[3])
        elif m[1] == "GLOBAL":
            want.add(m[3])
    kind = tuple(re.findall(r"^\s*(?:Class|Machine):\s*(.+?)\s*$", text, re.M))
    return {"kind": kind, "libs": re.findall(r"\(NEEDED\).*\[(.+)\]", text), "defs": defs,
            "needs": needs, "have": have, "want": want}


def find(name):
    for d in DIRS:
        path = os.path.join(d, name)
        if os.path.exists(path):
            return path


if len(sys.argv) < 3:
    sys.exit(__doc__)
loaded, bad = {"(program)": look(sys.argv[1])}, []
first = loaded["(program)"]
if not first["libs"]:
    sys.exit("no shared libraries listed: static program or not a program?")
queue = [("(program)", lib) for lib in first["libs"]]
while queue:
    user, lib = queue.pop(0)
    if lib in loaded:
        continue
    path = find(lib)
    if path is None:
        bad.append(f"{lib}: not on the board, needed by {user}")
        loaded[lib] = None
        continue
    loaded[lib] = look(path)
    if loaded[lib]["kind"] != first["kind"]:
        bad.append(f"{lib}: {loaded[lib]['kind']}, the program is {first['kind']}")
    queue += [(lib, more) for more in loaded[lib]["libs"]]

for user, elf in loaded.items():
    for lib, version in elf["needs"] if elf else []:
        if loaded.get(lib) and loaded[lib]["defs"] and version not in loaded[lib]["defs"]:
            bad.append(f"{lib}: no {version}, needed by {user}")
if None not in loaded.values():
    have = set().union(*(e["have"] for e in loaded.values()))
    for user, elf in loaded.items():
        bad += [f"{sym}: no library has it, needed by {user}" for sym in sorted(elf["want"] - have)]

for line in bad:
    print("FAIL ", line)
print(f"{'FAIL' if bad else 'OK'}: {len(loaded) - 1} libraries checked against {root}")
sys.exit(bool(bad))
```

</details>

<details>
<summary>fetch.sh — 비교에 쓴 Debian arm64 패키지 받기</summary>

```bash
#!/bin/bash
# Debian arm64 packages play the parts: "new" is the SDK side, "old" is the board.
set -eu
site=https://snapshot.debian.org/archive/debian/20261215T000000Z/pool/main
get() {   # get DIR POOL_PATH
    mkdir -p "$1"
    curl -sfL -o pkg.deb "$site/$2"
    ar p pkg.deb data.tar.xz | tar xJf - -C "$1"
    rm pkg.deb
}
get new     g/glibc/libc6_2.41-12+deb13u6_arm64.deb
get old     g/glibc/libc6_2.36-9+deb12u14_arm64.deb
get new-app c/coreutils/coreutils_9.7-3_arm64.deb
get old-app c/coreutils/coreutils_9.1-1_arm64.deb
get new     o/openssl/libssl3t64_3.5.10-1~deb13u1_arm64.deb
get old-app o/openssl/openssl_1.1.1w-0+deb11u1_arm64.deb
```

</details>

## 근거 자료

- Buildroot 2026.02.3 소스: `Makefile`의 `prepare-sdk`와 `sdk`(614~640행), `support/misc/relocate-sdk.sh`, `support/misc/toolchainfile.cmake.in`, `package/environment-setup/`, `package/pkgconf/pkg-config.in`, `package/Makefile.in`(443행의 `CXX=no`), `package/pkg-meson.mk`(266~281행)
- [Buildroot 매뉴얼 — Using the generated toolchain outside Buildroot](https://buildroot.org/downloads/manual/manual.html#_using_the_generated_toolchain_outside_buildroot)
- glibc: [2.38의 `NEWS`](https://github.com/bminor/glibc/blob/glibc-2.38/NEWS)(2진수 입력), [`stdlib.h`](https://github.com/bminor/glibc/blob/glibc-2.38/stdlib/stdlib.h)(213행부터), [2.36의 `elf/dl-version.c`](https://github.com/bminor/glibc/blob/glibc-2.36/elf/dl-version.c)(144행의 오류 문구)
- Yocto Project 5.0 [SDK Manual](https://docs.yoctoproject.org/5.0/sdk-manual/intro.html)의 표준 SDK와 확장 SDK 비교

## 관련 항목

- [Ch 11: Toolchain 선택](/blog/embedded/buildroot/chapter11-toolchain) — 앱 개발용이 아니라 Buildroot가 다시 가져다 쓸 toolchain만 묶는 방법
- [Ch 9: 새 패키지 작성](/blog/embedded/buildroot/chapter09-new-package) — SDK로 개발한 앱을 이미지에 넣는 다음 단계
- [Ch 19: CI/CD 구축](/blog/embedded/buildroot/chapter19-cicd) — 이미지와 SDK를 같은 작업에서 만들어 보관하는 구성
- [GDB/LLDB Ch 8: 원격 디버깅](/blog/tools/debugging/gdb-lldb/chapter08-remote-debugging) — 보드에서 시작한 앱을 PC의 gdb로 따라가는 방법. SDK에 gdb를 함께 넣으려면 `BR2_PACKAGE_HOST_GDB`를 켭니다
- [BSP Development Ch 20: 양산 환경 구축](/blog/embedded/bsp/chapter20-production) — 컴파일러 버전만 달라도 결과물이 바뀌는 실험
