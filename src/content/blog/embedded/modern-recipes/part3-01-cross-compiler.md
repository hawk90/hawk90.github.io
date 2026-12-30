---
title: "임베디드 크로스 컴파일러 분석 — GCC·Clang·Sysroot 구성"
slug: "embedded/modern-recipes/part3-01-cross-compiler"
date: 2026-04-12T09:23:00
description: "옆자리에서는 되는 빌드가 내 PC에서는 stdio.h가 없다며 멈추거나, 버전이 같은데 크기가 1.5배입니다. 컴파일러·C 라이브러리·옵션별 폴더로 툴체인을 나눠 무엇이 다른지 찾고, 스크립트 하나로 설치를 확인합니다."
series: "Modern Embedded Recipes"
seriesOrder: 23
tags: [recipes, toolchain, cross-compile]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **"툴체인은 컴파일러 하나가 아니라 컴파일러, 링커, C 라이브러리의 묶음입니다."** 컴파일러 버전이 같아도 라이브러리가 다르면 다른 펌웨어가 나옵니다.

## 어떤 상황에서 쓰나

동료의 PC에서 잘 빌드되는 펌웨어를 새 노트북에서 빌드합니다. `arm-none-eabi-gcc`를 설치했고 `--version`도 잘 나오는데 첫 줄에서 멈춥니다.

```text
hello.c:1:10: fatal error: stdio.h: No such file or directory
```

이번에는 CI 서버입니다. 컴파일러 버전은 동료와 똑같은 14.2.1이고 빌드도 됩니다. 그런데 펌웨어 크기가 다릅니다. `printf` 한 줄짜리 프로그램이 한쪽은 28,944바이트, 다른 쪽은 42,844바이트입니다. 소스도 옵션도 같습니다.

두 경우 모두 컴파일러는 멀쩡합니다. 이 글은 툴체인을 부품으로 나눠 어느 부품이 빠졌거나 다른지 찾습니다. 끝에서 새 PC나 CI에 설치한 직후 돌릴 확인 스크립트를 만듭니다.

## 핵심 개념

### 옵션 두 묶음이 라이브러리를 고릅니다

크로스 컴파일러(cross compiler)는 자기가 도는 기계가 아닌 다른 기계의 코드를 만듭니다. C 파일을 번역하는 데는 컴파일러만 있으면 되지만, `printf`를 부르는 순간 그 기계용으로 미리 번역된 C 라이브러리가 필요합니다.

![hello.c가 컴파일러를 거쳐 hello.o가 되고 링커가 C 라이브러리와 합쳐 app.elf를 만든다. CPU 옵션은 컴파일러와 라이브러리 폴더를 함께 고르고, specs 옵션은 그 폴더에서 어떤 라이브러리를 쓸지 고른다](/images/blog/modern-recipes/diagrams/part3-01-what-options-pick.svg)

위 줄이 컴파일러의 일이고 아래 줄이 라이브러리를 고르는 일입니다. 새 노트북은 아래 줄이 통째로 없었고, CI 서버는 아래 줄의 내용물이 달랐습니다. 네 단계로 나눈 위 줄은 [다음 편](/blog/embedded/modern-recipes/part3-02-compile-pipeline)에서 봅니다.

### 이름이 대상을 말해 줍니다

이름 앞부분을 target triplet이라고 합니다. `-dumpmachine`으로 물으면 자기가 만드는 코드의 대상을 답합니다.

| 이름 | 대상 | 쓰는 곳 |
|---|---|---|
| `arm-none-eabi` | 32비트 Arm, OS 없음 | Cortex-M·R 펌웨어 |
| `arm-linux-gnueabihf` | 32비트 Arm Linux, FPU로 실수 인자를 넘김 | Linux 프로그램 |
| `aarch64-linux-gnu` | 64비트 Arm Linux | Linux 프로그램 |
| `riscv64-unknown-elf` | RISC-V, OS 없음 | RISC-V 펌웨어 |

`eabi`는 EABI(Embedded Application Binary Interface), 즉 함수를 부를 때 인자를 어디에 담고 데이터를 어떻게 놓는지의 약속입니다. `none`과 `linux`를 바꿔 쓰면 안 됩니다. Linux용은 운영체제와 그 라이브러리가 있다고 가정합니다.

### 배포본마다 들어 있는 것이 다릅니다

같은 `arm-none-eabi-gcc`라도 받는 곳에 따라 내용물이 다릅니다.

| 받는 곳 | 컴파일러와 링커 | C 라이브러리 |
|---|---|---|
| Arm GNU Toolchain (developer.arm.com) | 있음 | newlib, newlib-nano 포함 |
| Homebrew `arm-none-eabi-gcc` | 있음 | **없음** |
| Homebrew cask `gcc-arm-embedded` | Arm GNU Toolchain과 같은 것 | 포함 |
| Debian 13 | `gcc-arm-none-eabi`, `binutils-arm-none-eabi` | `libnewlib-arm-none-eabi`, `picolibc-arm-none-eabi`를 따로 설치 |

도입의 첫 증상이 둘째 줄입니다. Homebrew에는 이름이 비슷한 두 가지가 있고, `brew install arm-none-eabi-gcc`로는 라이브러리가 오지 않습니다. 디버거도 따로입니다. Debian은 `gdb-multiarch`를 씁니다.

나머지 도구는 `binutils`에서 옵니다. `as`와 `ld`가 어셈블러와 링커, `objcopy`가 `.bin`과 `.hex` 변환, `objdump`와 `readelf`가 들여다보기, `nm`과 `size`가 이름과 크기입니다.

### 버전이 같아도 라이브러리가 다르면 크기가 다릅니다

C 라이브러리는 여럿이고, `--specs=`로 고릅니다. specs는 GCC에게 무엇을 어떤 순서로 링크할지 알려 주는 설정 파일입니다. Cortex-M4 hard-float, `-O2`로 같은 `printf` 한 줄을 링크해 `text`를 쟀습니다.

| 라이브러리 | 옵션 | Debian 13, GCC 14.2.1 | Arm GNU 14.2.Rel1, GCC 14.2.1 |
|---|---|---:|---:|
| newlib | `--specs=nosys.specs` | 28,944 | 42,844 |
| newlib-nano | `--specs=nano.specs --specs=nosys.specs` | 7,532 | 5,912 |
| newlib-nano, `%f` 포함 | 위에 `-u _printf_float` 추가 | 22,116 | 17,776 |
| picolibc | `--specs=picolibc.specs --oslib=semihost` | 7,236 | 들어 있지 않음 |

두 열의 GCC는 같은 14.2.1입니다. 다른 것은 newlib입니다. Debian이 4.5.0, Arm이 4.4.0이고, 각자 따로 빌드해 넣었습니다. Arm의 GCC에 Debian의 newlib만 바꿔 넣고 링크했더니 세 줄 모두 Debian 열과 같은 크기가 나왔습니다. **컴파일러 버전만 맞춰서는 같은 펌웨어가 나오지 않습니다.** 어느 쪽이 더 작은지도 줄마다 다르니, 이 숫자로 배포본의 우열을 가리지는 않습니다.

표에서 세로로 읽을 것도 있습니다. newlib-nano는 기본으로 `%f`를 출력하지 못합니다. 필요하면 `-u _printf_float`로 넣는데, `text`가 세 배가 됩니다. 온도 한 줄을 찍으려는 것이라면 정수로 나눠 찍는 편이 쌉니다. picolibc는 같은 시험에서 `%f`를 넣은 것이 7,244바이트로 거의 늘지 않았습니다. 표에 없는 `bss`는 picolibc가 4,104바이트, nano가 504바이트였지만 그대로 비교하면 안 됩니다. picolibc의 링커 스크립트는 스택 4,096바이트를 미리 잡아 두고 `size`가 그것을 `bss`에 넣습니다. 스택을 빼면 8바이트입니다. nano 쪽 숫자에는 스택이 들어 있지 않습니다. nano와 newlib을 가르는 기준은 [3-07](/blog/embedded/modern-recipes/part3-07-c-runtime)에서 이어집니다.

### 같은 라이브러리가 서른아홉 벌 있습니다

라이브러리도 미리 번역한 기계어라 CPU와 FPU 옵션에 맞아야 합니다. 그래서 툴체인은 여러 벌을 갖고 있다가 옵션에 맞는 폴더를 고릅니다. 이것이 multilib입니다. 위의 두 배포본 모두 39벌입니다.

```text
$ arm-none-eabi-gcc --print-multi-lib | wc -l
39
$ arm-none-eabi-gcc -mcpu=cortex-m4 -mfpu=fpv4-sp-d16 -mfloat-abi=hard -print-multi-directory
thumb/v7e-m+fp/hard
$ arm-none-eabi-gcc -mcpu=cortex-m4 -mfpu=fpv4-sp-d16 -print-multi-directory
thumb/v7e-m/nofp
```

셋째 명령은 `-mfloat-abi`를 빠뜨렸습니다. `-mfpu`로 FPU를 적었는데도 FPU가 없는 폴더를 골랐습니다. 오류도 경고도 없습니다. 실수 계산이 이상하게 느리면 이 줄부터 봅니다.

**링크할 때도 컴파일할 때와 같은 CPU 옵션을 줘야 하는 이유가 여기 있습니다.** 링크 명령에서 옵션을 빼면 링커가 다른 폴더의 라이브러리를 가져옵니다. hard와 soft가 섞이면 다음처럼 멈춥니다. `soft.o`만 `-mfloat-abi=soft`로 만든 경우입니다.

```text
ld: error: mix.elf uses VFP register arguments, soft.o does not
ld: failed to merge target specific data of file soft.o
```

### Linux용에는 sysroot가 필요합니다

Linux 프로그램을 만들 때는 대상 기계의 `/usr/include`와 `/lib`에 해당하는 파일이 내 PC에 있어야 합니다. 그 폴더가 sysroot입니다. 펌웨어용 툴체인에서는 자기 폴더 안의 `arm-none-eabi/`가 그 역할을 합니다.

```text
$ arm-linux-gnueabihf-gcc -print-sysroot
/
$ arm-linux-gnueabihf-gcc -print-file-name=libc.so
/usr/lib/gcc-cross/arm-linux-gnueabihf/14/../../../../arm-linux-gnueabihf/lib/libc.so
```

첫 답이 `/`라고 PC의 라이브러리를 쓰는 것은 아닙니다. 둘째 답처럼 Debian의 크로스 컴파일러는 `/usr/arm-linux-gnueabihf/lib`에 따로 둔 자기 라이브러리를 씁니다. 보드가 Buildroot나 Yocto로 만든 시스템이라면 **그 보드의** sysroot를 `--sysroot=`로 가리킵니다. PC 쪽 glibc가 보드보다 새것이면 빌드는 되는데 보드에서 ``version `GLIBC_2.34' not found`` 같은 메시지를 내고 실행되지 않습니다. Buildroot와 Yocto가 함께 만들어 준 컴파일러를 쓰면 이 짝이 처음부터 맞습니다.

## 코드 / 실제 사용 예

### 설치 확인 스크립트

부품마다 하나씩 물어봅니다. 조심할 것은 GCC의 질문용 옵션이 **못 찾아도 성공으로 끝난다**는 점입니다.

```text
$ arm-none-eabi-gcc -print-file-name=nope.a; echo $?
nope.a
0
```

찾으면 전체 경로를, 못 찾으면 물어본 이름을 그대로 돌려줍니다. 종료 코드만 보는 스크립트는 라이브러리가 없어도 통과합니다. 그래서 돌려준 경로에 파일이 정말 있는지 봅니다.

```bash
#!/bin/sh
# toolcheck.sh: is this toolchain complete for these CPU flags?
# usage: CC=arm-none-eabi-gcc sh toolcheck.sh -mcpu=cortex-m4 -mthumb ...
CC=${CC:-arm-none-eabi-gcc}
W=$(mktemp -d) || exit 2
trap 'rm -rf "$W"' EXIT
SIZE=${CC%gcc}size
bad=0
ok()   { printf 'ok    %-9s %s\n' "$1" "$2"; }
fail() { printf 'FAIL  %-9s %s\n' "$1" "$2"; bad=1; }

[ $# -gt 0 ] || { echo "usage: sh toolcheck.sh CPU-FLAGS..." >&2; exit 2; }
command -v "$CC" >/dev/null || { fail compiler "$CC not found"; exit 1; }

target=$("$CC" -dumpmachine)
case $target in
    arm-none-eabi) ok target "$target, version $("$CC" -dumpfullversion)" ;;
    *)             fail target "$target makes code for another machine" ;;
esac

echo 'int answer(void) { return 42; }' > "$W/a.c"
if "$CC" "$@" -ffreestanding -c "$W/a.c" -o "$W/a.o" 2> "$W/log"
then ok flags "$*"
else fail flags "$(grep -m1 error "$W/log")"; exit 1    # nothing below would mean anything
fi

# These two print a bare name or a dot, with exit code 0, when they find nothing.
dir=$("$CC" "$@" -print-multi-directory)
lib=$("$CC" "$@" -print-file-name=libc.a)
if [ -z "$dir" ] || [ "$dir" = . ]; then fail multilib "no library built for these flags"
else ok multilib "$dir"; fi
case $lib in
    */"$dir"/libc.a) ok libc.a "found" ;;
    */libc.a)        fail libc.a "$dir is missing, GCC falls back to $lib" ;;
    *)               fail libc.a "not installed" ;;
esac

printf '#include <stdio.h>\n#ifdef _NEWLIB_VERSION\nlibc newlib _NEWLIB_VERSION\n#else\nlibc other\n#endif\n' > "$W/v.c"
if "$CC" "$@" -E -P "$W/v.c" > "$W/v.i" 2>/dev/null
then ok headers "$(grep '^libc ' "$W/v.i" | tr -d '"')"
else fail headers "no stdio.h"; fi

printf '#include <stdio.h>\nint main(void) { return printf("%%d\\n", 42); }\n' > "$W/h.c"
if "$CC" "$@" --specs=nano.specs --specs=nosys.specs "$W/h.c" -o "$W/h.elf" 2> "$W/log"
then ok link "newlib-nano, text $("$SIZE" "$W/h.elf" | awk 'NR == 2 { print $1 }')"
else fail link "$(grep -m1 -i -E 'error|cannot' "$W/log")"
fi
exit $bad
```

확인할 CPU 옵션을 그대로 넘깁니다. 프로젝트의 빌드 파일에 있는 것을 복사합니다.

```bash
sh toolcheck.sh -mcpu=cortex-m4 -mthumb -mfpu=fpv4-sp-d16 -mfloat-abi=hard; echo "exit $?"
```

Arm GNU Toolchain 14.2.Rel1(macOS)의 결과입니다.

```text
ok    target    arm-none-eabi, version 14.2.1
ok    flags     -mcpu=cortex-m4 -mthumb -mfpu=fpv4-sp-d16 -mfloat-abi=hard
ok    multilib  thumb/v7e-m+fp/hard
ok    libc.a    found
ok    headers   libc newlib 4.4.0
ok    link      newlib-nano, text 5904
exit 0
```

도입의 새 노트북, 즉 Homebrew의 `arm-none-eabi-gcc` 16.2.0에서는 이렇게 나옵니다.

```text
ok    target    arm-none-eabi, version 16.2.0
ok    flags     -mcpu=cortex-m4 -mthumb -mfpu=fpv4-sp-d16 -mfloat-abi=hard
ok    multilib  thumb/v7e-m+fp/hard
FAIL  libc.a    not installed
FAIL  headers   no stdio.h
FAIL  link      arm-none-eabi-gcc: fatal error: cannot read spec file 'nano.specs': No such file or directory
exit 1
```

`multilib` 줄이 `ok`인데 라이브러리는 없습니다. 폴더 이름은 옵션으로 계산한 것이라 실제로 폴더가 있는지는 말해 주지 않기 때문입니다. 그래서 `libc.a` 줄은 찾은 파일이 **그 폴더 안에** 있는지까지 봅니다. 폴더 하나만 빠진 설치라면 GCC가 말없이 맨 위 폴더의 `libc.a`를 쓰기 때문입니다. `-mcpu=cortex-m4 -mthumb`로 시험하니 링크까지 되었지만, 그 안은 Cortex-M이 실행하지 못하는 ARM 명령이었습니다.

고치려면 라이브러리가 든 배포본을 설치합니다. macOS에서는 `brew install --cask gcc-arm-embedded`, Debian에서는 `sudo apt install gcc-arm-none-eabi libnewlib-arm-none-eabi`입니다. 두 배포본이 함께 있으면 `command -v arm-none-eabi-gcc`로 어느 쪽이 불리는지 보고 스크립트를 다시 돌립니다.

모두 `ok`여도 `multilib`의 경로는 읽습니다. FPU를 쓰려는데 끝이 `nofp`면 넘긴 옵션에 `-mfloat-abi=hard`가 빠진 것이고, 스크립트는 이것을 오류로 보지 않습니다. `link`의 숫자는 라이브러리까지 포함한 크기라, 두 PC에서 다르면 라이브러리가 다르다는 신호가 됩니다. `-O2` 없이 링크하므로 앞 표의 5,912와는 조금 다릅니다. 같은 스크립트의 결과끼리 비교합니다.

CI에서는 빌드 전에 이 스크립트를 돌리고 출력을 로그에 남깁니다. 나중에 크기가 달라졌을 때 바뀐 부품을 로그에서 찾을 수 있습니다. 이 스크립트가 보지 않는 것도 있습니다. 링커 스크립트와 시작 코드는 프로젝트의 것이고, 만든 펌웨어가 보드에서 도는지는 별개입니다.

### 손으로 물어볼 때

| 질문 | 명령 |
|---|---|
| 어느 기계의 코드를 만드나 | `arm-none-eabi-gcc -dumpmachine` |
| PATH에서 어느 것이 불리나 | `command -v arm-none-eabi-gcc` |
| 어느 폴더의 라이브러리를 고르나 | `arm-none-eabi-gcc $CPU -print-multi-directory` |
| 그 파일이 있나 | `ls -l "$(arm-none-eabi-gcc $CPU -print-file-name=libc.a)"` |
| `.o`가 어느 CPU·FPU용인가 | `arm-none-eabi-readelf -A main.o` |

`$CPU`는 CPU 옵션 전체입니다. zsh에서는 변수를 낱말로 나누지 않으므로 `${=CPU}`로 적습니다.

### Clang을 쓴다면

GCC는 대상마다 컴파일러가 따로지만, Clang은 하나가 여러 대상을 만듭니다. 대상은 `--target`으로 고릅니다. 대신 펌웨어용 C 라이브러리는 갖고 있지 않아서, GCC 툴체인의 것을 빌려 씁니다.

```bash
SYS=$(arm-none-eabi-gcc -print-sysroot)
clang --target=arm-none-eabi --sysroot="$SYS" \
    -mcpu=cortex-m4 -mthumb -mfpu=fpv4-sp-d16 -mfloat-abi=hard -O2 -c hello.c -o hello.o
arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -mfpu=fpv4-sp-d16 -mfloat-abi=hard \
    --specs=nano.specs --specs=nosys.specs hello.o -o hello.elf
```

이 예는 Arm GNU Toolchain 기준입니다. Debian의 `arm-none-eabi-gcc`는 기본 sysroot 없이 빌드되어 `SYS`가 빈 값이 됩니다. 이때는 `--sysroot` 대신 `-isystem /usr/include/newlib`를 줍니다.

`--sysroot`를 빼면 도입과 똑같은 `'stdio.h' file not found`가 나옵니다. 링크를 GCC에 맡긴 것은 multilib 폴더를 고르고 나눗셈 같은 보조 함수가 든 `libgcc.a`를 넣는 일을 GCC가 알고 있기 때문입니다. 이 PC의 Clang으로 링크까지 시켰더니 자기 보조 라이브러리 `libclang_rt.builtins.a`를 찾지 못해 멈췄습니다. `hello.c`는 다음과 같습니다.

```c
#include <stdio.h>

int main(void) {
    printf("hello %d\n", 42);
    return 0;
}
```

Apple Clang 21과 위의 GCC로 만든 `hello.elf`의 `text`는 5,912바이트로, 표의 nano 줄과 같았습니다. 크기를 정한 것은 `main`이 아니라 라이브러리였습니다. 경고를 두 컴파일러로 받아 보고 싶을 때는 이렇게 컴파일만 해도 쓸모가 있습니다.

### CMake에 넘기기

CMake에는 툴체인 파일로 같은 정보를 줍니다.

```cmake
set(CMAKE_SYSTEM_NAME Generic)
set(CMAKE_SYSTEM_PROCESSOR arm)

set(CMAKE_C_COMPILER arm-none-eabi-gcc)
set(CMAKE_CXX_COMPILER arm-none-eabi-g++)
set(CMAKE_ASM_COMPILER arm-none-eabi-gcc)
set(CMAKE_OBJCOPY arm-none-eabi-objcopy)
set(CMAKE_SIZE arm-none-eabi-size)

set(CMAKE_C_FLAGS_INIT "-mcpu=cortex-m4 -mthumb")
set(CMAKE_TRY_COMPILE_TARGET_TYPE STATIC_LIBRARY)
```

이 예에는 FPU 옵션이 없어 라이브러리는 `thumb/v7e-m/nofp`에서 옵니다. FPU를 쓰는 프로젝트라면 `-mfpu`와 `-mfloat-abi`까지 C, C++, 링크에 똑같이 넘깁니다.

마지막 줄은 CMake가 컴파일러를 시험할 때 실행 파일 대신 라이브러리를 만들게 합니다. 링커 스크립트와 시작 코드가 아직 없어 실행 파일 시험은 실패할 수 있기 때문입니다. 자세한 사용은 [3-11](/blog/embedded/modern-recipes/part3-11-make-cmake-cross)에서 다룹니다.

## 예제 재현

위의 확인 스크립트, multilib 출력, Clang 예제, 크기 표의 Arm 열은 macOS arm64에서 Arm GNU Toolchain 14.2.Rel1로 얻었습니다. 크기 표의 Debian 열과 Linux sysroot 출력은 Debian 13 arm64에서 패키지 `gcc-arm-none-eabi` 14.2.rel1-1, `libnewlib-arm-none-eabi` 4.5.0.20241231-1, `picolibc-arm-none-eabi` 1.8.10-2로 얻었습니다. Arm 열은 `hello.c`를 표의 옵션으로 링크해 `arm-none-eabi-size`로 다시 잴 수 있습니다. `%f` 줄만 출력 문장을 `printf("pi %f\n", 3.14159)`로 바꿨습니다.

```bash
arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -mfpu=fpv4-sp-d16 -mfloat-abi=hard -O2 \
    --specs=nano.specs --specs=nosys.specs hello.c -o hello.elf
arm-none-eabi-size hello.elf
```

picolibc 줄은 메모리 주소를 함께 넘겨 만들었습니다. picolibc가 자기 링커 스크립트를 갖고 있기 때문입니다.

```bash
arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -mfpu=fpv4-sp-d16 -mfloat-abi=hard -O2 \
    --specs=picolibc.specs --oslib=semihost \
    -Wl,--defsym=__flash=0x0,--defsym=__flash_size=0x400000 \
    -Wl,--defsym=__ram=0x20000000,--defsym=__ram_size=0x10000 \
    hello.c -o h-pico.elf
```

Part 3의 나머지 글에 나오는 코드는 저장소의 [검증 스크립트](https://github.com/hawk90/hawk90.github.io/blob/main/scripts/verify-modern-recipes-toolchain.mjs) 하나로 돌려 볼 수 있습니다. 본문에서 코드를 꺼내 빌드하고 QEMU로 실행합니다. C 라이브러리가 든 Arm GNU Toolchain과 `qemu-system-arm`, Clang, Make, CMake, Ninja가 필요합니다. 저장소 루트에서 실행하고, 결과는 지정한 임시 폴더에 남습니다.

```bash
ARM_TOOLCHAIN_BIN=/path/to/arm-gnu-toolchain/bin \
MODERN_TOOLCHAIN_WORK=/tmp/modern-toolchain-check \
node scripts/verify-modern-recipes-toolchain.mjs
```

## 자주 보는 함정

> ⚠️ PC용 gcc에 Cortex-M 옵션을 줌

Makefile에서 `CC`를 정하지 않으면 make의 기본값인 PC의 `cc`가 불립니다. arm64 Debian에서는 이렇게 멈춥니다.

```text
cc1: error: unknown value ‘cortex-m4’ for ‘-mcpu’
```

CPU 옵션 없이 부르면 멈추지도 않고 PC용 `.o`가 나옵니다. `readelf -h`의 `Machine`이 `ARM`인지 봅니다.

> ⚠️ `nosys.specs`로 링크하고 출력이 안 나온다고 헤맴

이 옵션은 `_write`를 비롯한 OS 기능의 자리를 실패만 돌려주는 함수로 채웁니다. 링크할 때 `_write is not implemented and will always fail`이라는 경고가 나옵니다. `printf`가 조용한 것은 정상입니다. UART로 보내는 `_write`를 만드는 방법은 [3-07](/blog/embedded/modern-recipes/part3-07-c-runtime)에 있습니다.

> ⚠️ GCC를 올렸더니 옛 코드가 안 됨

언어의 기본 버전도 컴파일러를 따라 바뀝니다. 옵션 없이 물어보면 GCC 14.2.1은 C17과 C++17, 16.2.0은 C23과 C++20으로 답합니다. C23에서는 `void start_motor();`가 "인자 없음"이라는 뜻이 되어, 전에는 되던 `start_motor(3)`이 오류가 됩니다. `-std=gnu17`처럼 버전을 빌드 파일에 적어 두면 컴파일러를 올려도 뜻이 바뀌지 않습니다.

> ⚠️ M7용으로 만든 것을 M4에 올림

`-mfpu=fpv5-d16`으로 빌드하면 라이브러리도 `thumb/v7e-m+dp/hard`에서 옵니다. double을 계산하는 FPU 명령이 들어 있어 M4에서는 실행하지 못합니다. 내 코드에 double이 없어도 라이브러리 안에 있을 수 있습니다. 코어마다의 FPU는 [2-01](/blog/embedded/modern-recipes/part2-01-cortex-m-comparison)에 있습니다.

## 정리

| 증상 | 다른 부품 | 할 일 |
|---|---|---|
| `stdio.h`나 `nano.specs`가 없음 | C 라이브러리가 없는 배포본 | 라이브러리가 든 배포본으로 바꾸거나 패키지 추가 |
| 버전이 같은데 크기가 다름 | C 라이브러리 | 배포본 이름까지 고정 |
| 실수 계산이 느리거나 VFP 링크 오류 | multilib 폴더 | 컴파일과 링크에 같은 CPU 옵션 |
| 빌드는 되는데 보드 Linux에서 실행 안 됨 | sysroot | 보드를 만든 Buildroot·Yocto의 컴파일러 |

- 팀에서 맞출 것은 GCC 버전 번호가 아니라 **배포본의 이름과 버전**입니다.
- 질문용 옵션은 못 찾아도 0으로 끝납니다. 스크립트에서는 옵션에 맞는 폴더의 파일인지까지 봅니다.

다음 편은 [3-02: 컴파일 4단계](/blog/embedded/modern-recipes/part3-02-compile-pipeline)입니다. 그림의 윗줄을 단계마다 열어, 경고 없이 틀린 값이 나온 빌드의 원인을 찾습니다.

## 참고 자료

- [GCC Developer Options](https://gcc.gnu.org/onlinedocs/gcc/Developer-Options.html) — `-print-file-name`, `-print-multi-directory`
- [GCC ARM Options](https://gcc.gnu.org/onlinedocs/gcc/ARM-Options.html) — `-mfloat-abi`와 `-mfpu`
- [CMake `CMAKE_TRY_COMPILE_TARGET_TYPE`](https://cmake.org/cmake/help/latest/variable/CMAKE_TRY_COMPILE_TARGET_TYPE.html)
- [Homebrew `arm-none-eabi-gcc`](https://formulae.brew.sh/formula/arm-none-eabi-gcc), [`gcc-arm-embedded`](https://formulae.brew.sh/cask/gcc-arm-embedded)

## 관련 항목

- [3-06: 스타트업 코드 분석](/blog/embedded/modern-recipes/part3-06-startup-code) — 라이브러리 앞에서 도는 시작 코드
- [3-11: Make와 CMake](/blog/embedded/modern-recipes/part3-11-make-cmake-cross) — 이 옵션들을 빌드 파일에 넣는 방법
- [Embedded C++: 컴파일러 플래그](/blog/embedded/embedded-cpp/part1-02-compiler-flags) — 최적화와 경고 옵션
