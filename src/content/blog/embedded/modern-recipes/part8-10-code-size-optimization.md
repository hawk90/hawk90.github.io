---
title: "펌웨어 용량 줄이기 — 컴파일 옵션과 불필요한 코드 제거"
slug: "embedded/modern-recipes/part8-10-code-size-optimization"
date: 2026-04-17T09:09:00
description: "Arm 펌웨어를 같은 소스로 빌드해 -Os·섹션 GC·LTO의 용량 차이를 비교하고, map·nm으로 원인을 찾으며 ELF와 플래시 이미지 크기를 구별합니다."
series: "Modern Embedded Recipes"
seriesOrder: 98
tags: [recipes, performance, code-size]
topics: ["embedded"]
---

## 어떤 용량을 줄이는가

64 KB 플래시를 가진 MCU(Microcontroller Unit)에 70 KB 펌웨어를 넣으려 하면 링크 단계에서 메모리 영역을 초과했다는 오류가 납니다. 이 글에서 줄일 대상은 **기기에 저장하는 실행 이미지의 바이트 수**입니다. 소스 파일을 여러 개로 나누거나 주석을 지워도 이 용량이 곧바로 줄지는 않습니다.

먼저 무엇이 큰지 보고, 미사용 함수와 데이터를 제거한 뒤 크기 최적화와 링크 시 최적화를 비교합니다. 컴파일 옵션의 기본 동작은 [3-09 컴파일러 최적화](/blog/embedded/modern-recipes/part3-09-compiler-optimization)에서 다뤘습니다. 여기서는 같은 프로그램을 빌드한 결과에서 **줄어든 바이트의 원인을 찾는 과정**에 집중합니다.

### ELF 파일과 플래시 사용량

빌드 결과인 ELF(Executable and Linkable Format) 파일에는 실행 코드 외에도 주소·심벌·디버깅 정보가 들어갑니다. 반면 `objcopy -O binary`로 만든 `.bin`은 기기에 적재할 내용을 담습니다. 파일 크기를 비교할 때는 둘 중 어느 것을 보고 있는지 먼저 정합니다.

| 항목 | 담는 내용 | 이 예제에서 차지하는 공간 |
|---|---|---|
| `.text`와 `.rodata` | 명령어와 읽기 전용 데이터 | 플래시 |
| `.data` | 초기값이 있는 변경 가능한 전역 데이터 | 초기값은 플래시, 실행 중 값은 RAM |
| `.bss` | 0으로 시작하는 전역 데이터 | RAM; 시작 코드가 0으로 채움 |
| 디버깅 정보 | 소스 줄·타입 등 디버거용 정보 | ELF 파일; 아래 `.bin`에는 포함되지 않음 |

이 예제의 플래시에는 벡터 테이블(리셋과 인터럽트 때 CPU가 읽는 처리 함수 주소 표, [3-06 시작 코드](/blog/embedded/modern-recipes/part3-06-startup-code) 참고)과 별도 보정 데이터 섹션도 들어갑니다. 섹션(section)은 링커가 배치하는 코드·데이터 묶음입니다. [GNU size의 기본 출력](https://sourceware.org/binutils/docs-2.43/binutils/size.html)에서 `text` 열은 `.text` 하나만 가리키지 않고 읽기 전용 섹션들을 합산합니다. 따라서 `text` 열과 `.text` 섹션을 구별합니다.

여기서는 `.data`의 초기값을 플래시에 이어 배치하고 `.bin`을 만듭니다. 일반 프로젝트에서는 섹션 사이의 빈 주소 구간이나 이미지 헤더·서명·패딩이 파일을 더 크게 만들 수 있습니다. 실제 슬롯에 넣을 최종 파일과 링커의 메모리 배치를 함께 봅니다. 배치를 읽는 법은 [3-10 링커 map 파일](/blog/embedded/modern-recipes/part3-10-map-file-analysis)에 있습니다.

## 작은 프로그램으로 비교하기

불필요한 진단 함수와 256 B 테이블을 남겨 둔 프로그램을 사용합니다. 실행 경로는 `app()` → `encode()` → `finish()`이며 입력 7을 22로 변환합니다. `finish()`와 시작 코드, 링커 스크립트는 아래 실행 스크립트가 생성합니다.

다음을 `main.c`로 저장합니다. 입력을 `volatile`로 두어 컴파일러가 입력 7만으로 결과 전체를 상수로 치환하지 못하게 합니다. `calibration`은 하드웨어가 읽는 보정 데이터를 흉내 낸 것으로, C 코드에서는 참조하지 않습니다.

```c title="main.c"
#include <stdint.h>

extern uint32_t encode(uint32_t value);
extern void finish(uint32_t result);
volatile uint32_t input = 7;
volatile uint32_t result;
__attribute__((used, section(".calibration")))
const uint32_t calibration[4] = {11, 22, 33, 44};

void app(void) {
    result = encode(input);
    finish(result);
}
```

다음 `codec.c`에는 사용하는 함수와 사용하지 않는 함수를 함께 둡니다. 기본 빌드에서 둘이 같은 코드 섹션에 들어가면 링커가 미사용 함수만 떼어 버리기 어렵습니다.

```c title="codec.c"
#include <stdint.h>

const uint8_t unused_lookup[256] = {1, 2, 3, 4};

uint32_t encode(uint32_t value) {
    return value * 3u + 1u;
}

uint32_t unused_diagnostic(uint32_t index) {
    return unused_lookup[index & 255u];
}
```

### 실행 명령과 환경

이 블로그의 [GitHub 저장소](https://github.com/hawk90/hawk90.github.io)를 받은 뒤 루트에서 아래 명령을 실행하면, 스크립트가 본문의 두 C 파일을 그대로 추출합니다. 시작 코드와 링커 스크립트는 [`scripts/verify-modern-recipes-code-size.mjs`](https://github.com/hawk90/hawk90.github.io/blob/main/scripts/verify-modern-recipes-code-size.mjs)에 들어 있습니다. 각 빌드를 별도 파일로 만들고 `.map`, 심벌 목록, 전체 명령 로그를 작업 폴더에 남깁니다. 기존 펌웨어 파일을 덮어쓰지 않습니다.

```bash
ARM_TOOLCHAIN_BIN=/path/to/arm-gnu-toolchain/bin \
CODE_SIZE_WORK=/tmp/modern-code-size \
node scripts/verify-modern-recipes-code-size.mjs
```

아래 결과는 Arm GNU Toolchain 14.2.Rel1의 GCC 14.2.1과 GNU ld 2.43.1, Cortex-M3용 `-mcpu=cortex-m3 -mthumb` 설정으로 얻었습니다. 표준 라이브러리는 연결하지 않습니다(`-nostdlib`). 모든 C 파일에는 `-g -ffreestanding`을 주고, 디버깅 정보에 남는 작업 경로는 `-fdebug-prefix-map`으로 `/example`에 맞췄습니다. QEMU 11.1.4의 `mps2-an385`에서 각 ELF를 실행해 `result=22`와 정상 종료를 확인합니다. 이 실행은 예제 입력의 결과 확인이며, 실물 보드의 속도나 모든 입력에 대한 동등성을 뜻하지 않습니다.

| 구성 | 읽기 전용 `text`(B) | `data`(B) | `bss`(B) | `.bin`(B) |
|---|---:|---:|---:|---:|
| 기준 `-O2` | 448 | 4 | 4 | 452 |
| `-Os` | 447 | 4 | 4 | 452 |
| `-Os` + 거친 섹션 GC | 431 | 4 | 4 | 435 |
| `-Os` + 개별 섹션 GC | 163 | 4 | 4 | 167 |
| 개별 섹션 GC + LTO | 151 | 4 | 4 | 155 |
| 개별 섹션 GC + 보정 데이터 유지 | 179 | 4 | 4 | 184 |

`-O2`에서 `-Os`로 바꾸면 `text`가 1 B 줄지만 `.bin`은 452 B로 같습니다. 끝의 정렬 여백이 차이를 흡수하기 때문입니다. 또 보정 데이터를 유지하면 `text`는 16 B, `.bin`은 정렬 여백까지 17 B 늘어납니다. 이런 차이 때문에 기본 `size` 합계와 최종 파일을 둘 다 봅니다.

보정 데이터 유지 구성은 최적화 단계에 이어 붙인 것이 아니라, 섹션 GC 구성의 링커 스크립트에서 보정 섹션을 지우지 말라고 표시한 비교입니다(아래 `KEEP` 절). 표의 값에는 시작 코드와 시험 종료 코드도 포함됩니다. 예제의 사용하지 않는 테이블을 의도적으로 크게 두었으므로 절감률을 제품 전체에 적용하지 않습니다.

## 무엇이 사라졌는지 확인하기

표에서 파일 크기가 줄었다면 같은 작업 폴더의 심벌 목록과 map으로 이유를 좁힙니다. 다음 명령은 스크립트가 만든 산출물에 실행합니다.

```bash
cd /tmp/modern-code-size
arm-none-eabi-size gc.elf
arm-none-eabi-nm -S --size-sort os.elf
arm-none-eabi-nm -S --size-sort gc.elf
arm-none-eabi-objdump -d lto.elf
```

`nm`의 `-S`는 심벌 크기를, `--size-sort`는 크기순 정렬을 요청합니다. 주소와 크기는 기본적으로 16진수로 표시됩니다. `os.elf`에 대한 `nm` 출력에서 `unused_lookup` 크기는 `00000100`, 즉 256 B입니다. `gc.elf`에 대한 출력에서는 이 테이블과 `unused_diagnostic`이 사라집니다(스크립트가 남긴 `os.nm`·`gc.nm`에도 같은 결과가 있습니다).

링커가 무엇을 버렸는지는 map 파일에서 바로 확인할 수 있습니다. 다음은 `gc.map`의 `Discarded input sections` 목록에서 크기가 0이 아닌 줄만 옮긴 것입니다.

```text
 .calibration   0x00000000       0x10 gc-main.o
 .text.unused_diagnostic
                0x00000000        0xc gc-codec.o
 .rodata.unused_lookup
                0x00000000      0x100 gc-codec.o
```

진단 함수(0xc = 12 B)와 테이블(0x100 = 256 B)이 버려졌고, 참조가 없는 보정 데이터(0x10 = 16 B)도 함께 버려졌습니다. 보정 데이터가 사라진 것은 의도한 결과가 아니며, 아래 `KEEP` 절에서 이 문제를 다룹니다.

### 함수별 섹션과 섹션 GC

GC(Garbage Collection)는 여기서 사용하지 않는 입력 섹션을 링크 결과에서 제거하는 기능입니다. 시작점(root)인 진입 함수와 명시적으로 유지한 섹션에서 참조를 따라가며 남길 대상을 찾습니다. 이 예제에서는 `Reset_Handler`가 `app()`을 참조하고, `app()`이 `encode()`를 참조합니다.

아래 그림의 위쪽 연결은 실제 실행에 쓰이는 참조입니다. `unused_diagnostic()`이 테이블을 참조해도 시작점에서 그 함수에 도달하지 않으면 두 섹션 모두 제거할 수 있습니다. 맨 아래의 보정 데이터는 코드가 참조하지 않으므로, 링커 스크립트에서 따로 유지하도록 표시해야 남습니다.

![시작 함수에서 app과 encode로 이어지는 참조는 유지되고, 연결되지 않은 진단 함수와 테이블은 제거되며 보정 데이터는 KEEP으로 유지하는 관계](/images/blog/modern-recipes/diagrams/part8-10-section-gc.svg)

`-ffunction-sections`는 함수를 각각의 입력 섹션에, `-fdata-sections`는 데이터를 각각의 입력 섹션에 둡니다([3-10](/blog/embedded/modern-recipes/part3-10-map-file-analysis)에서 이 옵션으로 섹션 이름이 바뀌는 것을 봤습니다). 최종 링크의 `--gc-sections`와 함께 사용해야 개별 함수·데이터를 제거할 수 있습니다. 표의 ‘거친 섹션 GC’ 구성은 분리 옵션 없이 GC만 켠 결과로, 살아 있는 `encode()`와 같은 `.text`에 묶인 진단 함수가 테이블까지 붙잡습니다. 이 구성에서 줄어든 16 B는 자기 섹션에 따로 있던 `calibration` 배열이고, 아래 `KEEP` 절에서 이 데이터를 되살립니다.

다음은 예제의 개별 섹션 GC 빌드에 사용하는 명령입니다. 시작 코드는 별도로 어셈블하며, 여기서 `linker.ld`는 스크립트가 생성한 파일입니다.

```bash
arm-none-eabi-gcc -mcpu=cortex-m3 -mthumb -Os -g -fdebug-prefix-map="$PWD"=/example -ffreestanding \
    -ffunction-sections -fdata-sections -c main.c -o gc-main.o
arm-none-eabi-gcc -mcpu=cortex-m3 -mthumb -Os -g -fdebug-prefix-map="$PWD"=/example -ffreestanding \
    -ffunction-sections -fdata-sections -c codec.c -o gc-codec.o
arm-none-eabi-gcc -mcpu=cortex-m3 -mthumb -Os -nostdlib \
    -Tlinker.ld startup.o gc-main.o gc-codec.o \
    -Wl,--gc-sections,--print-gc-sections,-Map=gc.map,--build-id=none \
    -o gc.elf
```

### 외부에서 읽는 데이터는 `KEEP`으로 유지하기

`calibration`에는 GCC의 `used` 속성이 있습니다. [GCC의 `used` 속성](https://gcc.gnu.org/onlinedocs/gcc-14.2.0/gcc/Common-Variable-Attributes.html#index-used-variable-attribute)은 컴파일러에 데이터를 생성하도록 요구하지만, 링커가 참조 없는 섹션을 제거하는 것까지 막아 주지는 않습니다. 실제로 섹션 GC 구성에서는 이 데이터가 사라집니다.

보정 데이터를 하드웨어나 부트로더가 읽는다면 링커도 그 계약을 알아야 합니다. 예제의 `linker.ld`에서 다음처럼 보정 섹션의 입력 패턴을 `KEEP()`으로 감싸면 16 B가 유지됩니다. [GNU ld의 KEEP 설명](https://sourceware.org/binutils/docs-2.43/ld/Input-Section-Keep.html)이 이 사용법을 정의합니다.

```ld
.calibration : { KEEP(*(.calibration)) } > FLASH
```

예제 스크립트는 이 변형을 `keep.ld`로 생성합니다. 실제 벡터 테이블·인터럽트 처리 경로·외부에서 읽는 메타데이터도 프로젝트의 링커 스크립트와 시작 코드가 정한 방식으로 보존해야 합니다. 빌드에 성공했다는 사실만으로 이런 외부 계약이 유지됐다고 판단할 수는 없습니다.

### LTO로 파일 경계를 넘는 최적화

LTO(Link-Time Optimization)는 여러 소스 파일의 중간 표현을 링크 시점에 함께 최적화합니다. 이 예제에서는 `encode()`가 다른 C 파일에 있어 일반 빌드에는 별도 함수로 남습니다. LTO 구성에서는 그 호출을 합쳐 별도 `encode` 심벌이 사라집니다. `lto.elf`의 역어셈블에서 입력을 읽고 계산하는 명령은 계속 확인할 수 있습니다.

실행 스크립트는 **두 C 파일의 컴파일과 최종 GCC 링크 모두에 `-flto`와 같은 최적화 옵션**을 전달합니다. GCC 14.2의 [LTO 사용법](https://gcc.gnu.org/onlinedocs/gcc-14.2.0/gcc/Optimize-Options.html#index-flto)이 권하는 방식입니다. `-Os`의 크기 우선 최적화와 LTO의 파일 간 최적화는 역할이 다르며, 이 예제에서 각각 바뀐 바이트 수는 표의 인접 구성을 비교해 읽습니다.

## ELF를 줄여도 플래시 이미지는 그대로인 경우

디버깅 정보를 제거하는 `strip --strip-debug`를 섹션 GC 결과의 복사본에 적용합니다. 원본 ELF는 소스 줄과 주소를 연결하는 디버깅에 필요하므로 보관합니다.

```bash
arm-none-eabi-strip --strip-debug -o gc-stripped.elf gc.elf
arm-none-eabi-objcopy -O binary gc.elf gc.bin
arm-none-eabi-objcopy -O binary gc-stripped.elf gc-stripped.bin
cmp gc.bin gc-stripped.bin
```

ELF는 11,984 B에서 9,380 B로 줄었지만, 두 `.bin`은 모두 167 B이고 내용도 같았습니다.

`cmp`가 출력 없이 성공하면 두 파일의 모든 바이트가 같습니다. 이번에는 ELF 전송·보관 용량만 줄었고 플래시 이미지에는 변화가 없습니다. [GNU objcopy 설명](https://sourceware.org/binutils/docs-2.43/binutils/objcopy.html)은 raw binary 변환에서 심벌과 재배치 정보를 버리고 적재 주소에 따라 내용을 출력한다고 설명합니다.

## 제품에 적용할 때의 순서

먼저 실제 제품의 릴리스 빌드 설정으로 기준 ELF·map·최종 이미지를 보관합니다. `size`와 큰 심벌 목록에서 함수·테이블·라이브러리 중 무엇이 지배적인지 찾고, 한 설정씩 바꾼 이미지와 비교합니다. 디버깅용 `-O0` 결과는 별도 기준으로 둡니다.

미사용 함수·데이터가 크면 개별 섹션과 GC를 적용합니다. 외부 참조가 유지되는지 확인한 뒤 `-O2`와 `-Os`, 이어 LTO를 비교합니다. 크기가 줄었으면 제품의 기능 시험과 시간 제약을 다시 확인합니다. LTO를 쓰는 프로젝트는 컴파일뿐 아니라 최종 링크에도 같은 설정이 전달되는지 빌드 로그를 점검합니다.

`printf` 같은 라이브러리 경로가 크기를 지배한다면 map에서 연결 원인을 먼저 찾습니다. newlib-nano는 GNU Arm 도구 모음이 제공하는 작은 C 라이브러리 구성입니다. 이 글의 예제는 표준 라이브러리를 연결하지 않으므로 newlib-nano나 다른 `printf` 구현의 절감량을 이 표에서 읽을 수 없습니다. 교체할 때는 정수·실수 서식과 오류 출력 등 제품이 쓰는 기능을 시험합니다.

### 줄어든 크기만 보고 승인하지 않기

함수를 RAM에서 실행하도록 별도 섹션(프로젝트마다 `.ramfunc` 같은 이름을 씁니다)에 넣는 설정은 실행 주소를 바꿉니다. 시작 코드가 플래시에서 명령어를 복사하는 구조라면 플래시에도 원본이 필요하므로 용량 절감으로 계산하지 않습니다. 초기값이 있던 데이터를 `.bss`로 옮겨 이미지를 줄였다면, 그 값을 실행 중에 다시 채우는 코드가 있는지 확인합니다.

또 `-Os`는 코드 크기를 우선하는 최적화이며 실행시간 개선과는 별개입니다. LTO 빌드에서 `encode` 심벌이 사라져도 계산은 남았듯이, 심벌 개수나 소스 줄 수로는 크기와 동작을 판단할 수 없습니다. 최종 이미지와 실행 결과로 판단합니다.

## 정리

플래시 용량을 줄일 때는 **얼마나 줄었는지와 왜 줄었는지를 함께 확인**합니다. 예제에서는 개별 섹션 GC로 진단 함수·테이블을 제거했고, LTO로 파일 사이의 호출을 합쳤습니다. `KEEP`은 외부에서 읽는 데이터를 보존했고, 디버깅 정보 제거는 ELF 크기만 바꿨습니다.

다음 글은 [전력 최적화](/blog/embedded/modern-recipes/part8-11-power-optimization)입니다. 여기서 줄인 저장 공간과 별개로, 대기 진입의 경합과 절전 전환 비용을 검증합니다.

## 관련 항목

- [8-09 스택 분석](/blog/embedded/modern-recipes/part8-09-stack-analysis) — 플래시와 별개인 실행 중 스택 예산을 확인합니다.
- [3-09 컴파일러 최적화](/blog/embedded/modern-recipes/part3-09-compiler-optimization) — 최적화 옵션과 생성 명령어를 비교하는 기초를 읽습니다.
- [C++ 코드 크기 분석](/blog/embedded/embedded-cpp/part1-04-code-size-analysis) — map·nm 분석을 넘어 컴파일 단위와 심벌별 증감을 좁히는 방법을 읽습니다.
