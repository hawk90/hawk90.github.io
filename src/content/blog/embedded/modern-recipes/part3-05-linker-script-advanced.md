---
title: "링커 스크립트 고급 — Overlay·BSS·init_array·LMA/VMA"
slug: "embedded/modern-recipes/part3-05-linker-script-advanced"
date: 2026-04-12T09:27:00
description: "링커 스크립트에 섹션을 하나 더하면 부팅 코드도 할 일이 하나 늘어납니다. RAM에서 도는 함수, 두 번째 RAM, init_array, overlay에서 그 짝이 빠지면 무엇이 깨지는지 QEMU로 보고, 빌드할 때 잡는 표와 검사기를 만듭니다."
series: "Modern Embedded Recipes"
seriesOrder: 27
tags: [recipes, toolchain, linker]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **"링커는 주소를 정할 뿐, 그 주소에 값을 가져다 놓지는 않습니다."** 섹션을 하나 더할 때마다 복사할지, 0으로 채울지, 그대로 둘지를 부팅 코드에도 알려야 합니다.

## 어떤 상황에서 쓰나

STM32F405로 모터 제어 펌웨어를 만들었습니다. [3-04](/blog/embedded/modern-recipes/part3-04-linker-script-basics)의 기본 스크립트로 잘 돌았는데, 요구 사항 세 가지가 늘었습니다.

- 펌웨어를 업데이트하느라 플래시를 지우는 1~2초 동안에도 모터를 멈출 수 있어야 합니다. 그래서 `stop_motor()`를 RAM에서 실행하기로 했습니다.
- 128 KB SRAM이 모자랍니다. 제어 계수 `ki`와 기록 배열 `history`를 따로 떨어진 64 KB RAM인 CCM(Core Coupled Memory)으로 옮겼습니다.
- 필터를 C++ 클래스로 바꿨습니다. 크기는 생성자가 `ki * 4`로 계산합니다.

링커 스크립트에 섹션을 추가했고 경고 없이 빌드됐습니다. 부팅 코드(startup code, 리셋 뒤 `main()`보다 먼저 도는 코드)는 3-04 그대로 `.data`를 복사하고 `.bss`를 0으로 채웁니다. 실행하면 이렇게 됩니다.

```text
$ sh run.sh step0.elf
kp          = 0x00000007
duty[3]     = 0x00000000
ki          = 0xdededede
history[9]  = 0xdededede
filter size = 0x00000000
stop_motor  : 0x20000189
HardFault at 0x20000188
CFSR = 0x00010000
```

원래 있던 `kp`와 `duty`는 맞습니다. 새로 더한 것은 모두 틀렸습니다. `ki`는 3이어야 하고 `history`는 0이어야 하고 필터 크기는 12여야 합니다. `stop_motor()`를 부르면 HardFault로 멈춥니다. 마지막 줄의 CFSR은 CPU가 멈춘 이유를 적어 두는 레지스터이고, 읽는 법은 2)절에서 봅니다.

이 글의 질문은 하나입니다. **링커가 주소만 정한다면, 나머지 일은 누가 할까요?** 고장을 하나씩 고치며 답을 찾고, 마지막에는 섹션이 늘어도 부팅 코드를 고치지 않는 구조와 빠뜨린 것을 빌드 때 잡는 검사를 만듭니다.

도구는 Arm GNU Toolchain 14.2.Rel1(GCC 14.2.1, GNU ld 2.43.1)이고, 실행은 QEMU 11.2.0의 `netduinoplus2` 보드 모델(STM32F405)로 했습니다. 실물 보드의 결과가 아닙니다. 실물과 다른 점 세 가지는 미리 알아 둡니다.

- QEMU의 RAM은 0으로 시작합니다. 실물은 전원을 켰을 때의 RAM 값이 정해져 있지 않으므로, `run.sh`가 RAM을 `0xDE`로 채우고 시작합니다.
- QEMU는 CCM에 둔 코드도 실행합니다. 실물의 CCM은 데이터 전용이라 코드를 실행할 수 없습니다.
- QEMU는 플래시를 지우는 동안의 멈춤이나 실행 속도를 흉내 내지 않습니다.

`$`로 시작하는 블록은 모두 직접 실행한 결과입니다. 4)절의 백업 SRAM과 7)절의 `DMA_NC` 조각은 문법을 보여 주는 예이고 이 글의 빌드에는 들어 있지 않습니다. A/B 슬롯은 링크한 파일만 확인했습니다.

전체 파일과 실행 순서는 [글 끝](#전체-코드로-재현하기)에 있습니다.

## 섹션마다 부팅 코드의 짝이 있다

### 1) 링커가 정하는 것, 부팅 코드가 하는 것

섹션에는 주소가 두 개 있습니다. LMA(Load Memory Address)는 플래시에 저장되는 위치이고, VMA(Virtual Memory Address)는 실행할 때 쓰는 위치입니다. 스크립트의 `> SRAM AT > FLASH`는 "주소는 SRAM으로 계산하고, 내용은 플래시에 저장하라"는 뜻입니다.

링커의 일은 여기까지입니다. 전원을 켠 순간 SRAM에는 아무것도 없습니다. 플래시의 내용을 SRAM으로 옮기는 것은 CPU가 실행하는 코드입니다. 이 글에서 만들 완성본 `app.elf`는 부팅할 때 다음처럼 움직입니다.

![왼쪽 플래시에 .init_array, 표, .ramfunc, .data, .ccmdata가 이어서 저장되어 있고, 부팅 코드가 .ramfunc와 .data를 SRAM으로, .ccmdata를 CCM으로 복사하는 그림. .bss와 .ccmbss는 플래시에 짝이 없고 0으로 채운다](/images/blog/modern-recipes/diagrams/part3-05-section-copy-map.svg)

플래시에서는 세 섹션이 `0x08000484`부터 붙어 있지만 실행 위치는 SRAM과 CCM으로 갈라집니다. `.bss`와 `.ccmbss`는 플래시에 저장된 것이 없으니 화살표도 없고, 0으로 채우기만 합니다. SRAM 맨 앞의 `.vector_ram`은 7)절에서 쓸 자리를 미리 비워 둔 것입니다. 그래서 `stop_motor()`의 주소가 `0x20000000`이 아니라 392바이트 뒤인 `0x20000188`입니다.

스크립트에 무엇을 적느냐에 따라 부팅 코드가 맡는 일이 정해집니다.

| 더하는 섹션 | 링커가 하는 일 | 링커가 하지 않는 일 | 빠뜨렸을 때 |
|---|---|---|---|
| RAM에서 도는 함수 | 플래시에 저장, RAM 주소로 연결 | 복사 | 호출하면 HardFault |
| 두 번째 RAM의 초기값 있는 변수 | 플래시에 저장, 주소 배정 | 복사 | 엉뚱한 값 |
| 두 번째 RAM의 초기값 없는 변수 | 주소 배정 | 0으로 채우기 | 0이 아님 |
| 지우지 않을 변수 | 주소 배정 | 그 자리를 건너뛰기 | 리셋할 때마다 사라짐 |
| `.init_array` | 생성자 주소를 한 줄로 모으기 | 차례로 부르기 | 생성자가 실행되지 않음 |
| overlay | 여러 섹션에 같은 주소 배정 | 쓸 것을 그때그때 싣기 | 다른 함수가 실행됨 |

아래에서 한 줄씩 확인합니다.

### 2) RAM에서 실행하는 함수

먼저 왜 필요한지부터 봅니다. STM32F405는 플래시를 지우거나 쓰는 동안 플래시를 읽으면 버스가 멈춥니다. 코드도 데이터도 가져올 수 없습니다(RM0090 3.6). 128 KB 섹터 하나를 지우는 데 32비트 단위로 보통 1초, 길면 2초가 걸립니다(DS8626 표 40). 그동안 돌아야 하는 코드는 RAM에 있어야 합니다. 플래시가 느린 칩에서 읽기 대기(wait state)를 피하려고 쓰기도 하지만, 얼마나 빨라지는지는 칩의 캐시와 플래시 가속기에 달려 있어 그 칩에서 재야 합니다.

함수를 `.ramfunc` 섹션에 넣고, 정말 RAM에서 도는지 보려고 함수 안에서 PC(Program Counter, 지금 실행하는 주소)를 읽습니다.

```c
__attribute__((section(".ramfunc"), noinline)) uint32_t stop_motor(void)
{
    uint32_t pc;
    __asm volatile("mov %0, pc" : "=r"(pc));     /* where am I? */
    duty[0] = 0;
    return pc;
}
```

`noinline`도 필요합니다. 빼고 `-Os`나 `-O2`로 컴파일하면 컴파일러가 이 함수를 `main()` 안에 합쳐서, 호출이 사라지고 본문이 플래시에서 실행됩니다. 링커 스크립트에는 `.data`와 같은 모양으로 적습니다.

```text
.ramfunc :
{
    . = ALIGN(4);
    _sramfunc = .;
    *(.ramfunc*)
    . = ALIGN(4);
    _eramfunc = .;
} > SRAM AT > FLASH
_siramfunc = LOADADDR(.ramfunc);
```

여기서 멈춘 것이 처음의 `step0.elf`입니다. `HardFault at 0x20000188`은 `stop_motor`의 첫 명령 자리입니다. 심벌 주소 `0x20000189`의 끝자리 1은 Thumb 명령이라는 표시이므로 뺍니다. CFSR(Configurable Fault Status Register, HardFault의 원인을 비트로 알려 주는 레지스터)의 `0x00010000`은 비트 16 `UNDEFINSTR`, 정의되지 않은 명령입니다. 그 자리에 함수가 아니라 `run.sh`가 채운 `0xDEDE`가 있었고, 이 값은 Thumb에서 정의되지 않은 명령입니다. 비트를 읽는 법은 [10-04](/blog/embedded/modern-recipes/part10-04-hardfault-analysis#step-2--cfsr-비트-해석)에 있습니다.

멈추는 주소를 그대로 믿으면 안 됩니다. 같은 파일을 0으로 채운 RAM에서 돌리면 마지막 두 줄이 달라집니다.

```text
$ sh run.sh step0.elf zero
...
HardFault at 0x2001fffc
CFSR = 0x00010000
```

`0x0000`은 아무 일도 하지 않는 정상 명령(`movs r0, r0`)이라, CPU가 빈 RAM을 끝까지 미끄러져 내려가다가 스택에 닿아서야 멈췄습니다. 쓰레기 값이 우연히 읽기 명령이면 CFSR에 BusFault 비트(예: `0x00008200`의 `PRECISERR`와 `BFARVALID`)가 서기도 합니다. **RAM 주소에서 멈췄다면 CFSR 값보다 먼저 그 함수가 복사됐는지 봅니다.**

고침은 부팅 코드의 두 줄입니다. `copy(시작, 끝, 저장 위치)`와 뒤에 나올 `zero(시작, 끝)`은 3-04의 `copy_data()`와 `zero_bss()`가 주소를 인자로 받도록 바꾼 함수입니다.

```c
copy(&_sramfunc, &_eramfunc, &_siramfunc);
__asm volatile("dsb\n isb");
```

`dsb`는 복사한 값이 메모리에 다 쓰일 때까지 기다리고, `isb`는 미리 가져온 명령을 버리고 다시 읽게 합니다. 코드를 데이터처럼 쓴 뒤에는 이 순서가 필요합니다. 캐시가 있는 Cortex-M7에서는 데이터 캐시를 메모리로 내리고 명령 캐시를 비우는 일이 사이에 더 들어갑니다([2-06](/blog/embedded/modern-recipes/part2-06-arm-cache)).

```text
$ sh run.sh step1.elf
...
ki          = 0xdededede
history[9]  = 0xdededede
filter size = 0x00000000
stop_motor  : 0x20000189
  runs at     0x2000018c
```

PC가 RAM 주소입니다. `0x2000018c`가 함수 시작보다 4 큰 것은 Thumb에서 PC를 읽으면 그 명령의 주소에 4를 더한 값이 나오기 때문입니다.

RAM에 있는 함수라도 **플래시에 있는 함수를 부르면 소용이 없습니다.** `stop_motor()`에 `print("motor off\n")` 한 줄을 넣은 `call.elf`를 보면 링커가 다리 역할의 코드를 끼워 넣습니다.

```text
$ arm-none-eabi-objdump -d -j .ramfunc call.elf | tail -3
200001a8 <__print_veneer>:
200001a8:	f85f f000 	ldr.w	pc, [pc]	@ 200001ac <__print_veneer+0x4>
200001ac:	08000273 	.word	0x08000273
```

veneer는 `bl` 명령이 한 번에 닿지 못하는 먼 주소로 건너뛰는 짧은 코드입니다. `0x08000273`은 플래시입니다. 빌드도 되고 평소에는 잘 돌지만, 플래시를 지우는 동안 부르면 거기서 멈춥니다. `.ramfunc`를 역어셈블해 `veneer`와 `0x08`로 시작하는 상수가 있는지 봅니다. 함수 포인터로 부르면 veneer 없이 플래시 주소만 상수로 남기 때문입니다. 문자열 상수의 주소 `0x08000398`도 같은 이유로 문제가 됩니다.

### 3) 두 번째 RAM의 .data와 .bss

CCM은 `0x10000000`에 있는 별도의 RAM입니다. 3-04의 부팅 코드는 `_sdata`~`_edata`와 `_sbss`~`_ebss`만 압니다. 다른 RAM에 둔 변수는 그 범위에 없으니, `.data`와 `.bss`에 하던 일을 CCM에도 한 번씩 더 합니다.

변수에는 `__attribute__((section(".ccmdata")))`나 `section(".ccmbss")`를 붙이고, 스크립트에는 `.ramfunc`와 같은 모양으로 두 섹션을 더합니다.

```text
.ccmdata :
{
    . = ALIGN(4);
    _sccmdata = .;
    *(.ccmdata*)
    . = ALIGN(4);
    _eccmdata = .;
} > CCM AT > FLASH
_siccmdata = LOADADDR(.ccmdata);
```

`.ccmbss`는 `(NOLOAD)`를 붙이고 `> CCM`으로 끝냅니다. 저장할 초기값이 없어서 `AT > FLASH`도 필요 없습니다. `(NOLOAD)`의 뜻은 4)절에서 봅니다. 부팅 코드에는 두 줄이 늘어납니다.

```c
copy(&_sccmdata, &_eccmdata, &_siccmdata);
zero(&_sccmbss, &_eccmbss);
```

```text
$ sh run.sh step2.elf
...
ki          = 0x00000003
history[9]  = 0x00000000
filter size = 0x00000000
...
```

이 실수는 책상 위에서 잘 숨습니다. 앞에서 0으로 채운 RAM으로 `step0.elf`를 돌렸을 때 `history[9]`는 0이었습니다. 코드가 맞아서가 아니라 RAM이 우연히 0이었기 때문입니다. 보드에서도 디버거로 리셋만 하면 앞서 돌던 펌웨어가 남긴 값이 보일 수 있습니다. 전원을 완전히 껐다 켜고 확인합니다.

STM32CubeIDE가 만들어 주는 STM32F407 스크립트에도 CCM용 `.ccmram` 섹션이 있습니다. 바로 위 주석에 초기값 있는 변수를 두려면 부팅 코드를 고쳐 초기값을 복사해야 한다고 적혀 있습니다. 섹션이 준비되어 있어도 복사는 준비되어 있지 않습니다.

CCM에는 제약이 두 가지 더 있습니다. CPU의 데이터 버스에만 연결되어 있어서 **DMA(Direct Memory Access)가 접근할 수 없고, 코드도 실행할 수 없습니다**(RM0090 2.1, 2.3.1). DMA 버퍼와 `.ramfunc`는 SRAM에 둡니다. 링커는 이 제약을 모르므로 오류를 내지 않습니다. CCM을 나눠 쓰는 다른 예는 [Embedded C++ 1-07](/blog/embedded/embedded-cpp/part1-07-linker-scripts#링커-스크립트-예시--sram과-ccm을-분리하기)에 있습니다.

### 4) 지우지 않을 변수

반대로 부팅 코드가 손대면 안 되는 변수도 있습니다. 리셋을 몇 번 했는지, 마지막 오류가 무엇이었는지 남기는 기록입니다. `.bss`에 두면 부팅할 때마다 0이 됩니다.

```text
.noinit (NOLOAD) : { . = ALIGN(4); *(.noinit*) . = ALIGN(4); } > SRAM
```

부팅 횟수를 세고 세 번이 될 때까지 스스로 리셋하는 `resets.c`를, 기록의 위치만 바꿔 두 번 빌드했습니다. 여기서는 `zero`로 돌립니다. `run.sh`의 `0xDE`는 QEMU가 리셋할 때마다 다시 채우므로, 그대로 돌리면 `.noinit`의 기록까지 덮어 계속 1이 나옵니다. 이 실험이 보여 주는 것은 부팅 코드가 `.noinit`를 건드리지 않는다는 점이고, 실물 SRAM이 리셋을 견디는지는 아닙니다.

```text
$ sh run.sh resets.elf zero
boots = 0x00000001
boots = 0x00000002
boots = 0x00000003
$ sh run.sh resets-bss.elf zero | head -3
boots = 0x00000001
boots = 0x00000001
boots = 0x00000001
```

`.bss`에 둔 쪽은 끝없이 첫 부팅입니다. 여기서 두 가지를 구분합니다.

- **`NOLOAD`는 플래시에 저장하지 말라는 뜻입니다.** ELF에서 섹션 종류가 `NOBITS`(파일에 내용이 없음)가 됩니다. 부팅 코드에게 하는 말이 아닙니다.
- **지워지지 않는 이유는 부팅 코드의 범위 밖에 있기 때문입니다.** `NOLOAD`인 `.ccmbss`는 0으로 채웠고, `NOLOAD`인 `.noinit`는 건너뛰었습니다.

전원을 처음 켰을 때는 이 자리에 무엇이 있는지 모릅니다. 그래서 `resets.c`는 약속한 값(magic)이 있을 때만 기록을 믿고, 그 값은 기록을 다 쓴 뒤 마지막에 적습니다. magic은 기록이 쓰였다는 표시일 뿐 내용이 온전하다는 보장은 아니므로, 값이 중요하면 CRC(Cyclic Redundancy Check)도 함께 저장해 맞춰 봅니다. HardFault 기록을 이 방식으로 남기는 예는 [10-12](/blog/embedded/modern-recipes/part10-12-postmortem-analysis#mcu-mini-dump--qemu에서-끝까지)에 있습니다.

전원이 꺼져도 남겨야 하면 STM32F405의 4 KB 백업 SRAM을 씁니다. 스크립트는 똑같이 간단합니다.

```text
MEMORY   { BACKUP (rw) : ORIGIN = 0x40024000, LENGTH = 4K }
SECTIONS { .backup (NOLOAD) : { *(.backup*) } > BACKUP }
```

이번에도 나머지는 코드의 몫입니다. `PWREN`으로 전원 제어기의 클록을, `DBP` 비트로 쓰기를, `BKPSRAMEN`으로 백업 SRAM의 클록을 켜야 접근할 수 있습니다. 전원이 꺼진 동안 내용을 지키려면 배터리(VBAT)와 백업 레귤레이터(`BRE` 비트)도 필요합니다(RM0090 5.1.2). 뒤에서 만들 검사기에는 `--ram 0x40024000:4K --untouched .noinit .vector_ram .backup`을 더해 알립니다.

### 5) .init_array: 생성자를 부르는 목록

전역 객체의 생성자는 `main()` 전에 실행되어야 합니다. 컴파일러는 파일마다 초기화 함수를 만들고 그 주소를 `.init_array` 섹션에 넣습니다. 링커는 그 주소들을 한 줄로 모으고 양 끝에 심벌을 붙입니다.

```text
.init_array :
{
    PROVIDE_HIDDEN(__init_array_start = .);
    KEEP(*(SORT_BY_INIT_PRIORITY(.init_array.*)))
    KEEP(*(.init_array))
    PROVIDE_HIDDEN(__init_array_end = .);
} > FLASH
```

`SORT_BY_INIT_PRIORITY`는 우선순위를 붙인 생성자를 번호 순서로 놓고, `PROVIDE_HIDDEN`은 다른 곳에 정의가 없을 때만 양 끝의 심벌을 만듭니다.

링커의 일은 목록을 만드는 데서 끝나므로 누군가 처음부터 끝까지 불러야 합니다. newlib의 `__libc_init_array()`가 그 일을 합니다. `step2.elf`에는 이 호출이 없어서 `filter size`가 0이었습니다. 한 줄을 더하면 고쳐집니다.

```text
$ sh run.sh step3.elf
...
filter size = 0x0000000c
stop_motor  : 0x20000189
  runs at     0x2000018c
```

부르는 **순서**도 중요합니다. 이 생성자는 CCM에 있는 `ki`를 읽습니다. CCM을 복사하기 전에 생성자를 부른 `early.elf`는 이렇게 됩니다.

```text
$ sh run.sh early.elf
...
ki          = 0x00000003
history[9]  = 0x00000000
filter size = 0x7b7b7b78
...
```

`main()`에서 본 `ki`는 3인데 필터는 `0xdededede * 4`의 아래 32비트입니다. 값을 읽은 시점이 복사 전이었습니다. 나중에 출력해 보면 재료가 모두 정상이라 원인을 찾기 어렵습니다. **모든 복사와 0 채우기를 끝낸 다음 생성자를 부릅니다.**

함수 안쪽의 동작은 [3-06](/blog/embedded/modern-recipes/part3-06-startup-code#4-__libc_init_array--c-static-생성자)에서, 여러 파일의 생성자 사이 순서는 [Embedded C++ 1-06](/blog/embedded/embedded-cpp/part1-06-startup-code#static-초기화-순서--다른-tu-사이)에서 다룹니다.

### 6) overlay: 한 자리를 번갈아 쓰기

자가 진단과 보정은 동시에 돌 일이 없습니다. 둘 다 RAM에서 돌아야 하는데 RAM이 모자라면 같은 자리를 번갈아 쓰게 할 수 있습니다. 이것이 overlay입니다.

```text
OVERLAY : NOCROSSREFS
{
    .ovl_test { *(.ovl_test*) . = ALIGN(4); }
    .ovl_cal  { *(.ovl_cal*)  . = ALIGN(4); }
} > SRAM AT > FLASH
_overlay = ADDR(.ovl_test);
```

`OVERLAY`는 안의 섹션들에 같은 VMA를 주고 LMA는 이어 붙입니다.

![플래시의 0x080004a8과 0x080004b0에 두 섹션이 따로 저장되어 있고, load()가 그중 하나를 RAM의 같은 주소 0x20000188로 복사하는 그림](/images/blog/modern-recipes/diagrams/part3-05-overlay-slot.svg)

여기서는 부팅 코드가 할 일이 없습니다. 부팅 때 한 번 복사하고 끝나는 것이 아니라, 쓸 때마다 프로그램이 직접 실어야 합니다. 링커는 섹션마다 플래시에서의 시작과 끝을 `__load_start_ovl_test`, `__load_stop_ovl_test`처럼 심벌로 만들어 줍니다.

```c
load(__load_start_ovl_test, __load_stop_ovl_test);
print_hex("self_test()            = ", self_test());
print_hex("calibrate(), not loaded = ", calibrate());
load(__load_start_ovl_cal, __load_stop_ovl_cal);
print_hex("calibrate(), loaded     = ", calibrate());
```

```text
$ sh run.sh service.elf
self_test at 0x20000189
calibrate at 0x20000189
self_test()            = 0x00007e57
calibrate(), not loaded = 0x00007e57
calibrate(), loaded     = 0x0000ca1b
```

넷째 줄을 봅니다. 보정 함수를 불렀는데 진단 함수의 값이 돌아왔습니다. HardFault도 경고도 없이 **다른 함수가 실행됐습니다.** 주소가 같으니 CPU는 구별할 방법이 없습니다. 그래서 지켜야 할 것이 셋입니다.

- **싣는 동안 인터럽트를 막습니다.** 반쯤 복사된 함수를 핸들러가 부르면 두 함수가 섞인 명령을 실행합니다. `load()`는 인터럽트를 한꺼번에 막는 레지스터 `PRIMASK`의 값을 저장하고, 막은 채 복사한 뒤, 저장한 값으로 되돌립니다.
- **인터럽트 핸들러는 overlay 함수를 부르지 않게 합니다.** 막는 것은 복사하는 동안만 지켜 줍니다. 복사가 끝난 뒤 핸들러가 전에 있던 함수를 부르면 위의 넷째 줄이 됩니다.
- **두 섹션이 서로를 부르지 않게 합니다.** `NOCROSSREFS`를 적으면 링커가 `prohibited cross reference` 오류로 막아 줍니다.

LMA를 멀리 떨어뜨리면 이미지가 커집니다. overlay의 LMA만 `AT (0x08080000)`으로 바꾼 `far.elf`와 비교합니다.

```text
$ arm-none-eabi-objcopy -O binary service.elf service.bin
$ arm-none-eabi-objcopy -O binary far.elf far.bin
$ wc -c service.bin far.bin
    1212 service.bin
  524304 far.bin
  525516 total
```

`.bin`에는 주소가 없어서 `0x08000000`부터 마지막 바이트까지의 빈틈을 모두 채워 넣어야 하기 때문입니다. 업데이트 파일로 `.bin`을 보낸다면 LMA를 붙여 둡니다.

### 7) CPU와 MPU, 부트로더에도 알려야 하는 섹션

지금까지는 부팅 코드나 프로그램이 값을 옮기면 끝났습니다. 남은 셋은 정한 주소를 CPU, MPU, 부트로더에게도 알려야 합니다. 지금 쓰지 않는다면 [부팅 코드를 더는 고치지 않으려면](#부팅-코드를-더는-고치지-않으려면)으로 건너뛰어도 됩니다.

#### 벡터 테이블은 CPU에게 알린다

플래시를 지우는 동안 인터럽트를 받으려면 `stop_motor()`만 RAM에 있어서는 부족합니다. CPU는 핸들러 주소를 벡터 테이블에서 읽는데, 그 표가 플래시에 있으면 거기서 멈춥니다. 표도 RAM으로 옮기고 VTOR(Vector Table Offset Register)에 새 주소를 적습니다.

```text
.vector_ram (NOLOAD) :
{
    . = ALIGN(512);
    _vector_ram = .;
    . += SIZEOF(.isr_vector);
} > SRAM
```

```c
for (int i = 0; i < 98; i++) _vector_ram[i] = (uint32_t)vectors[i];
_vector_ram[15] = (uint32_t)ram_tick;         /* exception 15 is SysTick */
__asm volatile("dsb");
REG(0xE000ED08) = (uint32_t)_vector_ram;      /* VTOR */
__asm volatile("dsb\n isb");
```

```text
$ sh run.sh vectors.elf
VTOR  = 0x20000000
ticks = 0x00000001
```

RAM 표에만 등록한 `ram_tick()`이 불렸습니다. 숫자 두 개를 틀리기 쉽습니다. 복사할 개수는 코어 예외 16개와 STM32F405의 인터럽트 82개를 더한 **98개**입니다. 넉넉하게 256개를 복사하면 표 뒤에 있는 코드까지 핸들러 주소로 들어가고, RAM에서는 98칸짜리 자리를 넘쳐 뒤의 함수와 변수를 덮어씁니다. 정렬은 98개를 2의 거듭제곱으로 올린 128개에 4바이트를 곱한 **512바이트**입니다([2-04](/blog/embedded/modern-recipes/part2-04-cortex-m-exceptions#1-vector-table)). 이 예제는 켜 둔 인터럽트가 없을 때 표를 바꿉니다. 동작 중에 바꾼다면 표를 완성하고 VTOR를 쓸 때까지 인터럽트를 막습니다.

지우기를 시작하고 끝나기를 기다리는 루프도, 그동안 불릴 핸들러가 읽는 상수도 RAM에 있어야 합니다. 하나라도 플래시에 있으면 그 지점에서 멈춥니다.

#### 캐시하지 않을 DMA 버퍼는 MPU에게 알린다

캐시가 있는 Cortex-M7에서는 DMA 버퍼를 따로 모아 캐시를 끄는 방법이 있습니다. `0x20020000`부터 64 KB를 그 용도로 쓴다면 이렇게 적습니다.

```text
MEMORY   { DMA_NC (rw) : ORIGIN = 0x20020000, LENGTH = 64K }
SECTIONS { .dma_buffer (NOLOAD) : { . = ALIGN(32); *(.dma_buffer*) . = ALIGN(32); } > DMA_NC }
```

이름을 `DMA_NC`로 지어도 캐시는 꺼지지 않습니다. 같은 주소와 크기로 MPU(Memory Protection Unit) 영역을 설정해야 합니다. 설정 코드는 [2-06](/blog/embedded/modern-recipes/part2-06-arm-cache#mpu-non-cacheable-region)에, 영역의 속성은 [2-05](/blog/embedded/modern-recipes/part2-05-arm-memory-map#5-mpu로-attribute-override)에 있습니다. 32바이트 정렬은 Cortex-M7의 캐시 라인 크기입니다.

#### A/B 슬롯은 부트로더에게 알린다

업데이트가 실패해도 이전 펌웨어로 돌아가려고 플래시를 두 자리로 나누면, 같은 소스를 자리마다 한 번씩 링크해야 합니다. 섹션 배치인 `app.ld`는 그대로 두고 메모리 지도만 바꿉니다.

```text
BOOT   (rx)  : ORIGIN = 0x08000000, LENGTH = 128K    /* sectors 0-4 */
SLOT_A (rx)  : ORIGIN = 0x08020000, LENGTH = 384K    /* sectors 5-7 */
SLOT_B (rx)  : ORIGIN = 0x08080000, LENGTH = 384K    /* sectors 8-10 */
...
REGION_ALIAS("FLASH", SLOT_A)
```

`REGION_ALIAS`는 `FLASH`라는 이름이 어느 영역을 가리킬지 정합니다. B용 지도는 이 한 줄만 `SLOT_B`로 바꾼 것입니다. 두 결과의 첫 8바이트는 다음과 같습니다.

```text
$ for s in a b; do arm-none-eabi-objcopy -O binary slot-$s.elf slot-$s.bin; xxd -e -l 8 slot-$s.bin; done
00000000: 20020000 080202e9                    ... ....
00000000: 20020000 080802e9                    ... ....
```

둘째 값이 `Reset_Handler`의 주소입니다. A용 파일을 B 자리에 쓰면 부트로더가 B로 점프해도 코드는 A 자리에서 실행됩니다. A가 옛 버전이면 업데이트했는데 옛 버전이 도는 것처럼 보입니다. 부트로더는 쓰기 전에 이 값이 그 슬롯 안인지 확인하고, 점프할 때 VTOR도 그 슬롯의 주소로 바꿉니다([2-04](/blog/embedded/modern-recipes/part2-04-cortex-m-exceptions#bootloader에서-application으로-넘기기)).

경계는 플래시를 지우는 단위인 섹터에 맞춥니다. STM32F405의 섹터는 앞쪽이 16 KB와 64 KB, 섹터 5부터 128 KB입니다(RM0090 표 5). 경계가 섹터 가운데 있으면 B를 지울 때 A의 끝도 함께 지워집니다.

## 부팅 코드를 더는 고치지 않으려면

섹션을 더할 때마다 부팅 코드에 두 줄씩 늘어났습니다. 스크립트와 C 파일을 함께 고쳐야 하니 언젠가 한쪽을 잊습니다. 할 일의 목록을 링커가 만들게 하면 한 파일만 고치면 됩니다.

```text
.copy_table :
{
    . = ALIGN(4);
    __copy_table_start__ = .;
    LONG(LOADADDR(.ramfunc)) LONG(ADDR(.ramfunc)) LONG(SIZEOF(.ramfunc) / 4)
    LONG(LOADADDR(.data))    LONG(ADDR(.data))    LONG(SIZEOF(.data) / 4)
    LONG(LOADADDR(.ccmdata)) LONG(ADDR(.ccmdata)) LONG(SIZEOF(.ccmdata) / 4)
    __copy_table_end__ = .;
} > FLASH
```

`LONG()`은 그 자리에 4바이트 값을 써넣습니다. 한 줄이 "어디서, 어디로, 몇 워드"입니다. 0으로 채울 표는 "어디를, 몇 워드"이고 `.bss`와 `.ccmbss` 두 줄입니다. 부팅 코드는 표를 돌기만 합니다.

```c title="boot-table.c"
#include "board.h"
typedef struct { const uint32_t *from; uint32_t *to; uint32_t words; } copy_row_t;
typedef struct { uint32_t *to; uint32_t words; } zero_row_t;
extern const copy_row_t __copy_table_start__[], __copy_table_end__[];
extern const zero_row_t __zero_table_start__[], __zero_table_end__[];
void __libc_init_array(void);

void boot(void)
{
    for (const copy_row_t *r = __copy_table_start__; r < __copy_table_end__; r++)
        for (uint32_t i = 0; i < r->words; i++) r->to[i] = r->from[i];
    for (const zero_row_t *r = __zero_table_start__; r < __zero_table_end__; r++)
        for (uint32_t i = 0; i < r->words; i++) r->to[i] = 0;
    __asm volatile("dsb\n isb");                /* one of the copies was code */
    __libc_init_array();
}
```

`app.elf`는 이 부팅 코드로 빌드했고, 출력은 `step3.elf`와 같습니다. 앞에서 본 `service.elf`, `vectors.elf`, `resets.elf`도 같은 파일을 씁니다. 세 번째 RAM이 생기면 스크립트에 섹션과 표 한 줄을 더하고, 뒤에서 만들 `check.sh`에도 `--ram` 하나를 더합니다.

이 구조는 널리 쓰입니다. 다만 **이름이 같아도 크기의 단위가 다릅니다.**

| 표를 쓰는 곳 | 심벌 | 크기의 단위 | `.bss`를 지우는 곳 |
|---|---|---|---|
| CMSIS 5.9.0의 `__cmsis_start()`와 `gcc_arm.ld` | `__copy_table_start__` 등 | **워드**(4바이트) | 라이브러리의 `_start()` |
| Arm GNU Toolchain에 든 예제 `multi-ram.ld`와 `startup_ARMCM4.S` | `__copy_table_start__` 등 | **바이트** | 표를 도는 부팅 코드 |
| 이 글 | 같음 | 워드 | 표를 도는 부팅 코드 |

두 예제의 스크립트와 부팅 코드를 섞으면 링크는 됩니다. 바이트로 적은 표를 워드로 읽으면 네 배를 복사하고, 반대면 4분의 1만 복사합니다. 네 배 쪽은 특히 조용합니다. `.ramfunc` 줄을 바이트로 적은 스크립트로 빌드해 돌려도 이 예제의 출력은 정상과 똑같았습니다. 뒤따르는 `.data` 복사와 `.bss` 채우기가 넘친 자국을 덮었기 때문입니다. 그 뒤에 `.noinit`가 있었다면 기록이 망가집니다. 이런 실수는 실행 결과가 아니라 ELF에서 찾아야 합니다.

표를 만들 만큼 섹션이 많지 않다면 더 간단한 길도 있습니다. STM32CubeF4의 스크립트는 `*(.RamFunc)`를 `.data` 안에 넣습니다. RAM 함수가 `.data`와 함께 복사되므로 부팅 코드를 고칠 필요가 없습니다. RAM이 하나이고 함수 몇 개만 옮긴다면 이쪽을 권합니다. 두 번째 RAM이 생기면 표로 바꿉니다.

## 빌드할 때 잡는다

### 링커에게 시키는 검사

`ASSERT`는 조건이 거짓이면 링크를 실패시킵니다. 섹션의 주소와 크기로 말할 수 있는 약속을 적습니다.

```text
ASSERT(SIZEOF(.isr_vector) == 98 * 4, "vector table: wrong size, or KEEP is missing")
ASSERT(SIZEOF(.init_array) > 0, "no constructors: KEEP is missing")
ASSERT(ORIGIN(FLASH) % 128K == 0, "image does not start on a 128 KB sector")
ASSERT(ADDR(.noinit) + SIZEOF(.noinit) + 2K <= _estack, "less than 2 KB of SRAM is left for the stack")
```

첫 두 줄은 `KEEP`을 빠뜨린 실수를 잡고, 마지막 줄은 변수가 늘어 스택 자리가 모자라면 알려 줍니다. `--gc-sections`는 아무도 참조하지 않는 섹션을 지우는데, 벡터 테이블과 `.init_array`는 코드가 직접 참조하지 않습니다([3-04](/blog/embedded/modern-recipes/part3-04-linker-script-basics#자주-보는-함정)). 둘째 줄은 전역 생성자가 있는 프로젝트에만 넣습니다. 목록이 통째로 비었을 때만 잡으므로, 우선순위를 준 생성자만 사라진 것은 알려 주지 못합니다.

### ELF를 읽는 검사

`ASSERT`는 "표에 빠진 섹션이 있는가"를 묻지 못합니다. 빠진 섹션의 이름을 알아야 적을 수 있기 때문입니다. `bootcheck.py`는 완성된 ELF에서 거꾸로 확인합니다. RAM에 놓인 섹션을 모두 찾고, 각각에 짝이 있는지 두 표와 맞춰 봅니다.

- 내용이 있는 섹션(`PROGBITS`)은 복사 표에 있고, 출발 주소가 LMA와 같아야 합니다.
- 내용이 없는 섹션(`NOBITS`)은 0으로 채울 표에 있어야 합니다.
- `.noinit`와 `.vector_ram`은 어느 표에도 없어야 합니다. overlay는 이름을 알려 준 섹션만 예외로 둡니다.
- 내용의 저장 위치가 RAM이면 안 됩니다. `AT > FLASH`를 빠뜨리면 그렇게 됩니다.
- 표의 각 줄은 섹션의 경계에서 시작하고 끝나야 하고, 서로 겹치지 않아야 합니다.
- RAM으로 보이는데 `--ram`으로 알려 주지 않은 섹션이 있으면 그것도 보고합니다.

ELF를 읽는 부분은 [3-03](/blog/embedded/modern-recipes/part3-03-elf-format#플래시에-쓰기-전에-자동으로-검사한다)의 `elfcheck.py`를 그대로 가져다 씁니다. 3-03의 검사가 저장 위치와 벡터, 심벌을 본다면, 이쪽은 부팅 코드의 표를 봅니다. 3-03의 `elfcheck.py`는 RAM 영역을 하나만 받아서, `app.elf`에 직접 돌리면 CCM 주소를 결함이라고 합니다. RAM이 둘이면 `bootcheck.py`를 씁니다.

이 검사기는 이 글의 규칙, 곧 워드 단위 표와 `.bss`까지 표에 넣는 방식만 압니다. 바이트 단위 표나, `.bss`를 라이브러리가 지우는 CMSIS 방식의 정상 ELF는 실수로 보고합니다.

```text
$ for f in app resets vectors slot-a slot-b; do sh check.sh $f.elf; done
app.elf: ok
resets.elf: ok
vectors.elf: ok
slot-a.elf: ok
slot-b.elf: ok
$ sh check.sh service.elf --overlay .ovl_test .ovl_cal
service.elf: ok
```

통과만 하는 검사는 믿을 수 없으니 고의로 깨뜨려 봅니다. `break.sh`는 스크립트나 소스를 한 군데씩 바꿔 링크하고 검사합니다. `overlay`만은 고장이 아니라, 정상인 `service.elf`와 같은 파일에서 `--overlay`를 빼고 검사한 경우입니다. 넷만 골라 보면 이렇습니다.

```text
$ sh break.sh | grep -A1 -E 'no-copy-row|== bytes|no-at|no-keep' | grep -v '^--'
== no-copy-row
bad-no-copy-row.elf: .ramfunc (16 bytes at 0x20000188) is not in the copy table
== no-zero-row
== bytes
bad-bytes.elf: copy row 0x20000188-0x200001c8 does not match any section (bytes instead of words?)
== no-at
bad-no-at.elf: .ramfunc (16 bytes at 0x20000188) is stored in RAM, not in flash (AT > FLASH?)
== no-noload
== no-keep
ld: no constructors: KEEP is missing
```

<details>
<summary>열두 가지 전체 출력</summary>

```text
$ sh break.sh
== no-copy-row
bad-no-copy-row.elf: .ramfunc (16 bytes at 0x20000188) is not in the copy table
== no-zero-row
bad-no-zero-row.elf: .ccmbss (1024 bytes at 0x10000004) is not in the zero table
== bytes
bad-bytes.elf: copy row 0x20000188-0x200001c8 does not match any section (bytes instead of words?)
bad-bytes.elf: two rows write to 0x20000198
bad-bytes.elf: two rows write to 0x2000019c
== wrong-from
bad-wrong-from.elf: .data (4 bytes at 0x20000198) is copied from the wrong address
== no-at
bad-no-at.elf: .ramfunc (16 bytes at 0x20000188) is stored in RAM, not in flash (AT > FLASH?)
== no-noload
bad-no-noload.elf: .ccmbss (1024 bytes at 0x10000004) is zeroed at boot but also stored in flash (NOLOAD?)
== noinit-zero
bad-noinit-zero.elf: .noinit (8 bytes at 0x2000018c) must be left alone, but the zero table covers it
== orphan
bad-orphan.elf: .calib (4 bytes at 0x20000198) is not in the copy table
== overlay
bad-overlay.elf: .ovl_test (8 bytes at 0x20000188) is not in the copy table
bad-overlay.elf: .ovl_cal (8 bytes at 0x20000188) is not in the copy table
== no-keep
ld: no constructors: KEEP is missing
== no-vectors
ld: vector table: wrong size, or KEEP is missing
== no-align
bad-no-align.elf: .data (9 bytes at 0x20000198) is not in the copy table
bad-no-align.elf: .ovl_test (3 bytes at 0x200001a1) is not in the zero table
bad-no-align.elf: .ovl_cal (3 bytes at 0x200001a1) is not in the zero table
bad-no-align.elf: copy row 0x20000198-0x200001a0 does not match any section (bytes instead of words?)
```

`no-align`에서 함께 나온 `.ovl_test`와 `.ovl_cal`은 어긋난 `.data`의 끝을 4바이트로 맞추느라 생긴 빈칸 3바이트입니다.

</details>

열두 가지 모두 걸렸습니다. `no-keep`과 `no-vectors`는 `ASSERT`가, 나머지는 `bootcheck.py`가 잡았습니다. 실행해서는 보이지 않던 `bytes`도 잡혔습니다. `orphan`은 스크립트에 없는 이름 `.calib`를 쓴 경우이고, 링커도 `-Wl,--orphan-handling=warn`을 주면 알려 줍니다. 다만 이 스크립트에서는 `.debug_*`나 `.comment`처럼 보드에 올라가지 않는 섹션까지 줄줄이 나와서 `.calib` 한 줄이 묻힙니다.

종료 코드는 통과가 0, 실수를 찾으면 1, 심벌이 지워졌거나 파일이 잘려 확인할 수 없으면 2입니다. 0일 때만 다음 단계로 넘어가게 CI에 넣습니다. 이 검사가 보는 것은 **표**이고, 부팅 코드가 그 표를 쓰는지는 모릅니다. 처음에 고장 난 `step0.elf`도 같은 `app.ld`로 링크해 표가 들어 있으므로 `sh check.sh step0.elf`는 `ok`라고 합니다. 생성자를 너무 일찍 부른 `early.elf`나, 크기를 다른 단위로 읽는 부팅 코드도 마찬가지입니다. 부팅 코드를 바꿨다면 한 번은 실행해 확인합니다.

## 자주 보는 함정

> ⚠️ `NOLOAD` 섹션의 변수에 초기값을 준다

```text
$ sh run.sh lost.elf | head -1
kp          = 0x00000000
$ sh check.sh lost.elf
lost.elf: ok
```

`kp = 7`인 변수를 `NOLOAD`인 `.ccmbss`에 넣었더니 7이 사라졌습니다. 컴파일러도 링커도 경고하지 않았고, 완성된 ELF에는 흔적이 없어 검사기도 통과합니다. 초기값이 있으면 `AT > FLASH`를 쓰는 섹션에 둡니다.

이름을 잘 지으면 컴파일할 때 막을 수 있습니다. `.bss.`로 시작하거나 정확히 `.noinit`이면 GCC 14.2가 `only zero initializers are allowed in section '.noinit'` 오류를 냅니다. `.noinit.boot`처럼 점으로 이은 이름은 어셈블러가 막습니다. `.noinit_boot`나 `.bss_ccm`처럼 밑줄로 이으면 아무도 막지 않습니다. `.bss.`로 시작하는 이름은 스크립트의 `*(.bss*)`에도 걸리므로, 두 번째 RAM의 섹션을 `.bss`보다 앞에 적어야 합니다.

> ⚠️ 0으로 시작할 섹션에 `NOLOAD`를 빠뜨린다

`break.sh`의 `no-noload`입니다. 동작은 정상이지만 0만 1 KB가 플래시에 저장됩니다. `app.elf`의 `.bin`은 1,180바이트이고 이쪽은 2,204바이트입니다. `.ccmbss`처럼 GCC가 모르는 이름을 붙이면, 초기값이 없어도 "내용 있는 섹션"으로 만들기 때문입니다. GCC 14.2가 내용 없는 섹션으로 아는 이름은 `.bss`, `.bss.*`, `.sbss`, `.noinit`, `.noinit.*` 정도입니다. 배열이 64 KB면 플래시도 64 KB가 듭니다.

> ⚠️ 섹션 끝을 4바이트로 맞추지 않는다

`break.sh`의 `no-align`입니다. 크기가 9바이트인데 워드 수로 나누면 2가 되어 마지막 1바이트가 복사되지 않습니다. 섹션의 시작과 끝에 `. = ALIGN(4);`를 둘 다 적습니다.

> ⚠️ A/B 빌드마다 VTOR 주소를 매크로로 적는다

매크로와 링커 스크립트가 어긋나면 다른 슬롯의 핸들러가 불립니다. `VTOR = (uint32_t)vectors;`처럼 심벌을 쓰면 링크한 슬롯의 주소가 저절로 들어갑니다.

## 이 글에서 쓴 명령

| 적는 것 | 뜻 | 함께 해야 할 일 |
|---|---|---|
| `> SRAM AT > FLASH` | 실행은 SRAM, 저장은 플래시 | 복사 |
| `AT (주소)` | 저장 위치를 직접 지정 | `.bin` 크기 확인 |
| `LOADADDR(.x)`, `ADDR(.x)`, `SIZEOF(.x)` | 저장 주소, 실행 주소, 크기 | 표나 심벌로 부팅 코드에 전달 |
| `(NOLOAD)` | 파일에 내용을 넣지 않음 | 0으로 채울지 그대로 둘지 결정 |
| `KEEP(...)` | `--gc-sections`가 지우지 않음 | 없음 |
| `PROVIDE(이름 = ...)` | 다른 곳에 정의가 없을 때만 심벌을 만듦 | 없음 |
| `OVERLAY`, `NOCROSSREFS` | 같은 실행 주소, 서로 부르기 금지 | 쓸 때마다 싣기 |
| `REGION_ALIAS("FLASH", SLOT_A)` | 영역에 다른 이름을 붙임 | 슬롯마다 따로 링크 |
| `ASSERT(조건, "메시지")` | 거짓이면 링크 실패 | 없음 |

## 전체 코드로 재현하기

아래 파일을 새 폴더에 저장하고, 3-03의 [`elfcheck.py`](/blog/embedded/modern-recipes/part3-03-elf-format#전체-코드로-재현하기)를 같은 폴더에 둡니다. `arm-none-eabi-gcc`, `qemu-system-arm`, `python3`가 필요합니다.

`app.ld`에는 3-04에서 스택과 힙 자리를 예약하던 `._user_heap_stack`이 없고, 마지막 `ASSERT`가 스택 2 KB만 확인합니다. 힙을 쓰는 프로젝트라면 `.noinit` 뒤에 그 섹션을 다시 넣습니다.

```bash
sh build.sh
sh run.sh step0.elf
sh run.sh app.elf
sh check.sh app.elf
sh break.sh
```

`sh build.sh -O2`처럼 최적화 수준을 줄 수 있습니다. `-O0`부터 `-O3`과 `-Os`까지 고장과 고침의 결과는 같았습니다. `-O0`에서는 PC를 읽는 명령이 함수 뒤쪽에 있어 `runs at`이 `0x20000192`로 나옵니다. 코드 크기에 따라 플래시 쪽 주소도 조금씩 달라집니다. `--no-warn-rwx-segments`는 쓰기와 실행이 모두 되는 세그먼트가 있다는 경고를 끄는 옵션입니다. 이 스크립트에서는 두 세그먼트가 여기에 걸립니다. 플래시에서는 쓰기 표시가 붙은 `.init_array`와 표가 `.text`와 묶이고, RAM에서는 `.ramfunc`와 `.data`가 묶입니다.

<details>
<summary>링커 스크립트: mem.ld, slot-a.ld, app.ld</summary>

```text title="mem.ld"
/* mem.ld: STM32F405, one image */
MEMORY
{
    FLASH (rx)  : ORIGIN = 0x08000000, LENGTH = 1024K
    SRAM  (rwx) : ORIGIN = 0x20000000, LENGTH = 128K
    CCM   (rw)  : ORIGIN = 0x10000000, LENGTH = 64K
}
```

```text title="slot-a.ld"
/* slot-a.ld: STM32F405, two images; every border is a sector border (RM0090 table 5) */
MEMORY
{
    BOOT   (rx)  : ORIGIN = 0x08000000, LENGTH = 128K    /* sectors 0-4 */
    SLOT_A (rx)  : ORIGIN = 0x08020000, LENGTH = 384K    /* sectors 5-7 */
    SLOT_B (rx)  : ORIGIN = 0x08080000, LENGTH = 384K    /* sectors 8-10 */
    SRAM   (rwx) : ORIGIN = 0x20000000, LENGTH = 128K
    CCM    (rw)  : ORIGIN = 0x10000000, LENGTH = 64K
}
REGION_ALIAS("FLASH", SLOT_A)
```

```text title="app.ld"
/* app.ld: sections only; the memory map comes from mem.ld or slot-*.ld */
ENTRY(Reset_Handler)
_estack = ORIGIN(SRAM) + LENGTH(SRAM);

SECTIONS
{
    .isr_vector : { KEEP(*(.isr_vector)) } > FLASH
    .text       : { *(.text*) . = ALIGN(4); } > FLASH
    .rodata     : { *(.rodata*) . = ALIGN(4); } > FLASH

    .init_array :
    {
        PROVIDE_HIDDEN(__init_array_start = .);
        KEEP(*(SORT_BY_INIT_PRIORITY(.init_array.*)))
        KEEP(*(.init_array))
        PROVIDE_HIDDEN(__init_array_end = .);
    } > FLASH

    .copy_table :
    {
        . = ALIGN(4);
        __copy_table_start__ = .;
        LONG(LOADADDR(.ramfunc)) LONG(ADDR(.ramfunc)) LONG(SIZEOF(.ramfunc) / 4)
        LONG(LOADADDR(.data))    LONG(ADDR(.data))    LONG(SIZEOF(.data) / 4)
        LONG(LOADADDR(.ccmdata)) LONG(ADDR(.ccmdata)) LONG(SIZEOF(.ccmdata) / 4)
        __copy_table_end__ = .;
    } > FLASH

    .zero_table :
    {
        __zero_table_start__ = .;
        LONG(ADDR(.bss))    LONG(SIZEOF(.bss) / 4)
        LONG(ADDR(.ccmbss)) LONG(SIZEOF(.ccmbss) / 4)
        __zero_table_end__ = .;
    } > FLASH

    .vector_ram (NOLOAD) :
    {
        . = ALIGN(512);
        _vector_ram = .;
        . += SIZEOF(.isr_vector);
    } > SRAM

    .ramfunc :
    {
        . = ALIGN(4);
        _sramfunc = .;
        *(.ramfunc*)
        . = ALIGN(4);
        _eramfunc = .;
    } > SRAM AT > FLASH
    _siramfunc = LOADADDR(.ramfunc);

    .data :
    {
        . = ALIGN(4);
        _sdata = .;
        *(.data*)
        . = ALIGN(4);
        _edata = .;
    } > SRAM AT > FLASH
    _sidata = LOADADDR(.data);

    OVERLAY : NOCROSSREFS
    {
        .ovl_test { *(.ovl_test*) . = ALIGN(4); }
        .ovl_cal  { *(.ovl_cal*)  . = ALIGN(4); }
    } > SRAM AT > FLASH
    _overlay = ADDR(.ovl_test);

    .bss :
    {
        . = ALIGN(4);
        _sbss = .;
        *(.bss* COMMON)
        . = ALIGN(4);
        _ebss = .;
    } > SRAM

    .noinit (NOLOAD) : { . = ALIGN(4); *(.noinit*) . = ALIGN(4); } > SRAM

    .ccmdata :
    {
        . = ALIGN(4);
        _sccmdata = .;
        *(.ccmdata*)
        . = ALIGN(4);
        _eccmdata = .;
    } > CCM AT > FLASH
    _siccmdata = LOADADDR(.ccmdata);

    .ccmbss (NOLOAD) :
    {
        . = ALIGN(4);
        _sccmbss = .;
        *(.ccmbss*)
        . = ALIGN(4);
        _eccmbss = .;
    } > CCM
}

ASSERT(SIZEOF(.isr_vector) == 98 * 4, "vector table: wrong size, or KEEP is missing")
ASSERT(SIZEOF(.init_array) > 0, "no constructors: KEEP is missing")
ASSERT(ORIGIN(FLASH) % 128K == 0, "image does not start on a 128 KB sector")
ASSERT(ADDR(.noinit) + SIZEOF(.noinit) + 2K <= _estack, "less than 2 KB of SRAM is left for the stack")
```

</details>

<details>
<summary>펌웨어: board.h, board.c, boot-hand.c, main.c, filter.h, filter.cpp</summary>

`boot-hand.c`는 `STEP`에 따라 한 줄씩 늘어나는 부팅 코드입니다. 표를 쓰는 `boot-table.c`는 본문에 있습니다.

```c title="board.h"
#ifndef BOARD_H
#define BOARD_H
#include <stdint.h>
#ifdef __cplusplus
extern "C" {
#endif
#define REG(address) (*(volatile uint32_t *)(address))
void print(const char *text);
void print_hex(const char *label, uint32_t value);
void finish(uint32_t status) __attribute__((noreturn));
void boot(void);
int main(void);
extern const void *const vectors[98];
#ifdef __cplusplus
}
#endif
#endif
```

```c title="board.c"
#include "board.h"
extern uint32_t _estack;

static uint32_t semihost(uint32_t op, const void *arg)
{
    register uint32_t r0 __asm("r0") = op;
    register const void *r1 __asm("r1") = arg;
    __asm volatile("bkpt 0xab" : "+r"(r0) : "r"(r1) : "memory");
    return r0;
}

void print(const char *text) { semihost(0x04, text); }

void print_hex(const char *label, uint32_t value)
{
    char text[12] = "0x00000000\n";
    for (int i = 9; i > 1; i--, value >>= 4) text[i] = "0123456789abcdef"[value & 15];
    print(label);
    print(text);
}

void finish(uint32_t status)
{
    const uint32_t block[2] = { 0x20026, status };
    semihost(0x20, block);
    for (;;) {}
}

void fault_report(const uint32_t *frame)          /* frame[6] is the stacked PC */
{
    print_hex("HardFault at ", frame[6]);
    print_hex("CFSR = ", REG(0xE000ED28));
    finish(1);
}

__attribute__((naked)) void HardFault_Handler(void)
{
    __asm volatile("mov r0, sp\n b fault_report");
}

void Default_Handler(void) { print("unexpected interrupt\n"); finish(1); }
void Reset_Handler(void)   { boot(); main(); finish(0); }
void _init(void) {}                               /* __libc_init_array calls it */

void SysTick_Handler(void) __attribute__((weak, alias("Default_Handler")));

/* STM32F405: 16 core entries and 82 interrupts */
__attribute__((section(".isr_vector"), used))
const void *const vectors[98] = {
    &_estack, Reset_Handler, Default_Handler, HardFault_Handler,
    [4 ... 6] = Default_Handler, [11 ... 12] = Default_Handler,
    [14] = Default_Handler, [15] = SysTick_Handler,
    [16 ... 97] = Default_Handler,
};
```

```c title="boot-hand.c"
#include "board.h"
extern uint32_t _sdata, _edata, _sidata, _sbss, _ebss;
extern uint32_t _sramfunc, _eramfunc, _siramfunc;
extern uint32_t _sccmdata, _eccmdata, _siccmdata, _sccmbss, _eccmbss;
void __libc_init_array(void);

static void copy(uint32_t *to, const uint32_t *end, const uint32_t *from)
{
    while (to < end) *to++ = *from++;
}
static void zero(uint32_t *to, const uint32_t *end)
{
    while (to < end) *to++ = 0;
}

void boot(void)
{
    copy(&_sdata, &_edata, &_sidata);             /* the two lines of recipe 3-04 */
    zero(&_sbss, &_ebss);
#if STEP >= 1                                     /* 2) function in RAM */
    copy(&_sramfunc, &_eramfunc, &_siramfunc);
    __asm volatile("dsb\n isb");
#endif
#if STEP >= 2                                     /* 3) second RAM */
    copy(&_sccmdata, &_eccmdata, &_siccmdata);
    zero(&_sccmbss, &_eccmbss);
#endif
#if STEP >= 3                                     /* 5) constructors */
    __libc_init_array();
#endif
}
```

```c title="main.c"
#include "board.h"
#include "filter.h"

uint32_t kp = 7;                                                   /* .data */
uint32_t duty[4];                                                  /* .bss */
__attribute__((section(".ccmbss")))  uint32_t history[256];        /* in CCM */

__attribute__((section(".ramfunc"), noinline)) uint32_t stop_motor(void)
{
    uint32_t pc;
    __asm volatile("mov %0, pc" : "=r"(pc));                       /* where am I? */
    duty[0] = 0;
    return pc;
}

int main(void)
{
    print_hex("kp          = ", kp);
    print_hex("duty[3]     = ", duty[3]);
    print_hex("ki          = ", ki);
    print_hex("history[9]  = ", history[9]);
    print_hex("filter size = ", filter_size());
    print_hex("stop_motor  : ", (uint32_t)stop_motor);
    print_hex("  runs at     ", stop_motor());
}
```

```c title="filter.h"
#include <stdint.h>
#ifdef __cplusplus
extern "C" {
#endif
extern uint32_t ki;
uint32_t filter_size(void);
#ifdef __cplusplus
}
#endif
```

```cpp title="filter.cpp"
#include "filter.h"

__attribute__((section(".ccmdata"))) uint32_t ki = 3;      // .data of the second RAM

class Filter {
public:
    Filter() : size_(ki * 4) {}      // reads ki, so it must run after the copy
    uint32_t size() const { return size_; }
private:
    uint32_t size_;
};
static Filter filter;                // .bss, filled in by the constructor

uint32_t filter_size(void) { return filter.size(); }
```

</details>

<details>
<summary>실험: resets.c, service.c, vectors-ram.c</summary>

```c title="resets.c"
#include "board.h"
#ifndef WHERE
#define WHERE ".noinit"
#endif
#define MAGIC 0xB0075AFEu

__attribute__((section(WHERE))) struct { uint32_t magic, boots; } record;

int main(void)
{
    if (record.magic != MAGIC) {                  /* first power-up: RAM is unknown */
        record.boots = 0;
        __asm volatile("dsb" : : : "memory");     /* the magic goes in last */
        record.magic = MAGIC;
    }
    record.boots++;
    print_hex("boots = ", record.boots);
    if (record.boots < 3) {
        __asm volatile("dsb" : : : "memory");     /* finish the writes before the reset */
        REG(0xE000ED0C) = 0x05FA0004;             /* AIRCR: SYSRESETREQ */
        __asm volatile("dsb");
        for (;;) {}
    }
}
```

```c title="service.c"
#include "board.h"
extern uint32_t _overlay[];
extern const uint32_t __load_start_ovl_test[], __load_stop_ovl_test[];
extern const uint32_t __load_start_ovl_cal[],  __load_stop_ovl_cal[];

__attribute__((section(".ovl_test"), noipa)) uint32_t self_test(void) { return 0x7e57; }
__attribute__((section(".ovl_cal"), noipa))  uint32_t calibrate(void) { return 0xca1b; }

static void load(const uint32_t *from, const uint32_t *end)
{
    uint32_t *to = _overlay;
    uint32_t primask;
    __asm volatile("mrs %0, primask\n cpsid i" : "=r"(primask) : : "memory");
    while (from < end) *to++ = *from++;
    __asm volatile("dsb\n isb\n msr primask, %0" : : "r"(primask) : "memory");
}

int main(void)
{
    print_hex("self_test at ", (uint32_t)self_test);
    print_hex("calibrate at ", (uint32_t)calibrate);
    load(__load_start_ovl_test, __load_stop_ovl_test);
    print_hex("self_test()            = ", self_test());
    print_hex("calibrate(), not loaded = ", calibrate());
    load(__load_start_ovl_cal, __load_stop_ovl_cal);
    print_hex("calibrate(), loaded     = ", calibrate());
}
```

```c title="vectors-ram.c"
#include "board.h"
extern uint32_t _vector_ram[];
static volatile uint32_t ticks;

__attribute__((section(".ramfunc"))) static void ram_tick(void)
{
    REG(0xE000E010) = 0;                          /* one interrupt is enough */
    ticks = ticks + 1;
}

int main(void)
{
    for (int i = 0; i < 98; i++) _vector_ram[i] = (uint32_t)vectors[i];
    _vector_ram[15] = (uint32_t)ram_tick;         /* exception 15 is SysTick */
    __asm volatile("dsb");
    REG(0xE000ED08) = (uint32_t)_vector_ram;      /* VTOR */
    __asm volatile("dsb\n isb");

    REG(0xE000E014) = 16000 - 1;                  /* SysTick reload: 1 ms at 16 MHz */
    REG(0xE000E018) = 0;
    REG(0xE000E010) = 7;                          /* CPU clock, interrupt on, start */
    while (ticks == 0) {}
    print_hex("VTOR  = ", REG(0xE000ED08));
    print_hex("ticks = ", ticks);
}
```

</details>

<details>
<summary>빌드와 실행: build.sh, run.sh</summary>

```bash title="build.sh"
#!/bin/sh
# build.sh [-O level]: the images of this recipe
set -e
FLAGS="-mcpu=cortex-m4 -mthumb ${1:--Os} -g -Wall -Wextra -ffunction-sections -fdata-sections"
cc() { arm-none-eabi-gcc $FLAGS "$@"; }
link() {
    out=$1; memory=$2; sections=$3; shift 3
    cc -nostartfiles --specs=nano.specs -T "$memory" -T "$sections" \
        -Wl,--gc-sections,--no-warn-rwx-segments "$@" board.o filter.o -o "$out"
}

for f in board boot-table main resets service vectors-ram; do cc -c $f.c -o $f.o; done
arm-none-eabi-g++ $FLAGS -fno-exceptions -fno-rtti -c filter.cpp -o filter.o

# the boot code of 3-04, then one more line at a time
for n in 0 1 2 3; do
    cc -DSTEP=$n -c boot-hand.c -o boot-$n.o
    link step$n.elf mem.ld app.ld boot-$n.o main.o
done
# constructors run before the second RAM is ready
sed 's/^    zero(&_sbss, &_ebss);/&\n    __libc_init_array();/' boot-hand.c > boot-early.c
cc -DSTEP=2 -c boot-early.c -o boot-early.o
link early.elf mem.ld app.ld boot-early.o main.o

# one boot code for everything below
link app.elf     mem.ld app.ld boot-table.o main.o
link service.elf mem.ld app.ld boot-table.o service.o
link vectors.elf mem.ld app.ld boot-table.o vectors-ram.o
link resets.elf  mem.ld app.ld boot-table.o resets.o
cc -DWHERE='".bss.record"' -c resets.c -o resets-bss.o
link resets-bss.elf mem.ld app.ld boot-table.o resets-bss.o

# the same program for two flash slots
sed 's/"FLASH", SLOT_A/"FLASH", SLOT_B/' slot-a.ld > slot-b.ld
link slot-a.elf slot-a.ld app.ld boot-table.o main.o
link slot-b.elf slot-b.ld app.ld boot-table.o main.o

# three quiet mistakes
sed 's/^uint32_t kp = 7;/__attribute__((section(".ccmbss"))) &/' main.c > main-lost.c
cc -c main-lost.c -o main-lost.o
link lost.elf mem.ld app.ld boot-table.o main-lost.o
sed 's/^    duty\[0\] = 0;/&\n    print("motor off\\n");/' main.c > main-call.c
cc -c main-call.c -o main-call.o
link call.elf mem.ld app.ld boot-table.o main-call.o
sed '/OVERLAY/,/FLASH/{s/NOCROSSREFS/NOCROSSREFS AT (0x08080000)/;s/ AT > FLASH//;}' app.ld > far.ld
link far.elf mem.ld far.ld boot-table.o service.o
```

```bash title="run.sh"
#!/bin/sh
# run.sh image.elf [zero]: run what would be in flash, with junk (or zeros) in RAM
arm-none-eabi-objcopy -O binary "$1" flash.bin
junk=
if [ "$2" != zero ]; then
    head -c 131072 /dev/zero | LC_ALL=C tr '\0' '\336' > junk-sram.bin
    head -c 65536 junk-sram.bin > junk-ccm.bin
    junk="-device loader,file=junk-sram.bin,addr=0x20000000,force-raw=on
          -device loader,file=junk-ccm.bin,addr=0x10000000,force-raw=on"
fi
qemu-system-arm -M netduinoplus2 -display none -serial none -monitor none \
    -semihosting-config enable=on,target=native $junk -kernel flash.bin > out.txt 2>&1 &
sleep 1
kill $! 2>/dev/null
head -n 8 out.txt
```

</details>

<details>
<summary>검사: bootcheck.py, check.sh, break.sh</summary>

```python title="bootcheck.py"
"""bootcheck.py: does the boot code's table cover every section that lives in RAM?

exit status: 0 = every section is accounted for, 1 = a mistake was found, 2 = could not check
needs elfcheck.py from recipe 3-03 in the same directory
"""
import argparse, struct, sys
from itertools import combinations
from elfcheck import ALLOC, NOBITS, CannotCheck, Elf, area, inside, need

def table(elf, name, columns):
    start, end = (elf.symbol(f"__{name}_table_{edge}__").value for edge in ("start", "end"))
    size = end - start
    need(0 <= size and size % (4 * columns) == 0, f"{name} table is {size} bytes long")
    data = elf.stored_at(start, size) if size else b""
    need(data is not None, f"{name} table is not in flash")
    return [row for row in struct.iter_unpack(f"<{columns}I", data) if row[-1]]

def check(elf, args):
    bad = []
    copies = [(to, to + 4 * words, source) for source, to, words in table(elf, "copy", 3)]
    zeros = [(to, to + 4 * words) for to, words in table(elf, "zero", 2)]
    rows = [("copy", c[0], c[1]) for c in copies] + [("zero", z[0], z[1]) for z in zeros]
    in_ram = [s for s in elf.sections if s.flags & ALLOC and s.size
              and any(inside(s.addr, 1, ram) for ram in args.ram)]
    for s in elf.sections:                          # a RAM that the caller forgot to name
        if s.flags & ALLOC and s.size and s not in in_ram and (
                s.type == NOBITS or elf.load_address(s) != s.addr):
            bad.append(f"{s.name} (0x{s.addr:08x}) is not in any --ram")
    for s in in_ram:
        touched = [kind for kind, a, b in rows if a < s.addr + s.size and s.addr < b]
        where = f"{s.name} ({s.size} bytes at 0x{s.addr:08x})"
        if s.name in args.untouched or s.name in args.overlay:
            if touched:
                bad.append(f"{where} must be left alone, but the {touched[0]} table covers it")
            if s.name in args.untouched and s.type != NOBITS:
                bad.append(f"{where} has contents that nobody copies")
        elif s.type == NOBITS:
            if not any(inside(s.addr, s.size, z) for z in zeros):
                bad.append(f"{where} is not in the zero table")
        else:
            home = [c for c in copies if inside(s.addr, s.size, c)]
            if any(inside(s.addr, s.size, z) for z in zeros):
                bad.append(f"{where} is zeroed at boot but also stored in flash (NOLOAD?)")
            elif not home:
                bad.append(f"{where} is not in the copy table")
            elif any(inside(elf.load_address(s), 1, ram) for ram in args.ram):
                bad.append(f"{where} is stored in RAM, not in flash (AT > FLASH?)")
            elif home[0][2] + s.addr - home[0][0] != elf.load_address(s):
                bad.append(f"{where} is copied from the wrong address")
    for kind, a, b in rows:                         # a row must end where a section ends
        if not (any(s.addr == a for s in in_ram) and any(s.addr + s.size == b for s in in_ram)):
            bad.append(f"{kind} row 0x{a:08x}-0x{b:08x} does not match any section "
                       "(bytes instead of words?)")
    for (_, a, b), (_, c, d) in combinations(rows, 2):
        if a < d and c < b:
            bad.append(f"two rows write to 0x{max(a, c):08x}")
    if len({s.addr for s in in_ram if s.name in args.overlay}) > 1:
        bad.append("overlay sections do not share one address")
    return bad

def main():
    p = argparse.ArgumentParser()
    p.add_argument("elf")
    p.add_argument("--ram", type=area, required=True, action="append", metavar="START:SIZE")
    p.add_argument("--untouched", nargs="*", default=[".noinit", ".vector_ram"],
                   help="sections that boot must neither copy nor zero")
    p.add_argument("--overlay", nargs="*", default=[], help="sections that the program loads itself")
    args = p.parse_args()
    try:
        with open(args.elf, "rb") as f:
            bad = check(Elf(f.read()), args)
    except (CannotCheck, OSError) as error:
        print(f"{args.elf}: cannot check: {error}")
        return 2
    for line in bad:
        print(f"{args.elf}: {line}")
    if not bad:
        print(f"{args.elf}: ok")
    return 1 if bad else 0

if __name__ == "__main__":
    sys.exit(main())
```

```bash title="check.sh"
#!/bin/sh
# check.sh image.elf [bootcheck options]: bootcheck.py with the RAM of the STM32F405
python3 bootcheck.py "$@" --ram 0x20000000:128K --ram 0x10000000:64K
```

```bash title="break.sh"
#!/bin/sh
# break.sh: break app.ld or main.c in one place, then ask the linker and check.sh
FLAGS="-mcpu=cortex-m4 -mthumb -Os -g -ffunction-sections -fdata-sections"
try() {
    name=$1; objects=$2
    echo "== $name"
    arm-none-eabi-gcc $FLAGS -nostartfiles --specs=nano.specs -T mem.ld -T "bad-$name.ld" \
        -Wl,--gc-sections,--no-warn-rwx-segments $objects board.o filter.o \
        -o "bad-$name.elf" 2> link.txt || { grep -o 'ld: .*' link.txt; return; }
    sh check.sh "bad-$name.elf"
}
edit() { sed "$2" app.ld > "bad-$1.ld"; cmp -s app.ld "bad-$1.ld" && echo "$1: nothing changed"; }

edit no-copy-row '/LONG(LOADADDR(.ramfunc))/d';                  try no-copy-row "boot-table.o main.o"
edit no-zero-row '/LONG(ADDR(.ccmbss))/d';                       try no-zero-row "boot-table.o main.o"
edit bytes       's|LONG(SIZEOF(.ramfunc) / 4)|LONG(SIZEOF(.ramfunc))|'; try bytes "boot-table.o main.o"
edit wrong-from  's/LONG(LOADADDR(.data)) /LONG(ADDR(.data))/';  try wrong-from "boot-table.o main.o"
edit no-at       '/_eramfunc = .;/{n;s/ AT > FLASH//;}';        try no-at "boot-table.o main.o"
edit no-noload   's/.ccmbss (NOLOAD)/.ccmbss/';                  try no-noload "boot-table.o main.o"
edit noinit-zero 's|LONG(SIZEOF(.bss) / 4)|LONG((SIZEOF(.bss) + SIZEOF(.noinit)) / 4)|'
try noinit-zero "boot-table.o resets.o"
cp app.ld bad-orphan.ld
sed 's/^uint32_t kp/__attribute__((section(".calib"))) &/' main.c > main-orphan.c
arm-none-eabi-gcc $FLAGS -c main-orphan.c -o main-orphan.o;      try orphan "boot-table.o main-orphan.o"
cp app.ld bad-overlay.ld;                                        try overlay "boot-table.o service.o"
edit no-keep     's/KEEP(\(.*init_array.*\))$/\1/';              try no-keep "boot-table.o main.o"
edit no-vectors  's/KEEP(\(\*(.isr_vector)\))/\1/';              try no-vectors "boot-table.o main.o"
edit no-align    '/\*(\.data\*)/{n;d;}'
echo 'char name[5] = "pump";' > name.c
sed 's/^int main(void)/extern char name[];\n&/; s/^    print_hex("kp  /    print(name);\n&/' main.c > main-name.c
arm-none-eabi-gcc $FLAGS -c name.c -o name.o
arm-none-eabi-gcc $FLAGS -c main-name.c -o main-name.o;          try no-align "boot-table.o main-name.o name.o"
```

</details>

## 정리

- 링커는 주소를 정하고 내용을 파일에 담습니다. 복사하고, 0으로 채우고, 생성자를 부르는 일은 부팅 코드가 합니다. 섹션을 더하면 그 짝부터 정합니다.
- RAM 주소에서 HardFault가 나면 그 함수가 복사됐는지 먼저 봅니다. CFSR과 멈춘 주소는 RAM에 남아 있던 값에 따라 달라집니다.
- 생성자는 모든 RAM이 준비된 뒤에 부릅니다. 먼저 부르면 재료는 정상인데 결과만 틀립니다.
- `NOLOAD`는 파일에 담지 않는다는 뜻일 뿐, 값이 유지된다는 뜻도 0이 된다는 뜻도 아닙니다.
- overlay에서 싣지 않은 함수를 부르면 멈추지 않고 다른 함수가 실행됩니다.
- RAM이 둘 이상이면 복사 표와 0으로 채울 표를 링커가 만들게 하고, 완성된 ELF에서 빠진 섹션이 없는지 검사합니다. 표를 다른 코드에서 가져올 때는 크기가 워드인지 바이트인지 확인합니다.

다음 편은 **스타트업 코드 분석**입니다. 이 글의 `boot()`에 `SystemInit()`과 FPU 설정까지 더한 전체 순서를, ST의 `Reset_Handler`와 견주며 따라갑니다.

## 근거 자료

- GNU ld 매뉴얼: [Output Section Type](https://sourceware.org/binutils/docs/ld/Output-Section-Type.html)(`NOLOAD`), [Output Section LMA](https://sourceware.org/binutils/docs/ld/Output-Section-LMA.html)(`AT`, `AT >`), [Overlay Description](https://sourceware.org/binutils/docs/ld/Overlay-Description.html)(같은 VMA, 이어지는 LMA, `__load_start_` 심벌), [REGION_ALIAS](https://sourceware.org/binutils/docs/ld/REGION_005fALIAS.html)
- CMSIS 5.9.0: [`cmsis_gcc.h`](https://github.com/ARM-software/CMSIS_5/blob/5.9.0/CMSIS/Core/Include/cmsis_gcc.h#L131-L166)(표를 도는 `__cmsis_start()`), [`gcc_arm.ld`](https://github.com/ARM-software/CMSIS_5/blob/5.9.0/Device/ARM/ARMCM4/Source/GCC/gcc_arm.ld#L151-L179)(워드 단위 표)
- Arm GNU Toolchain 14.2.Rel1에 든 `share/gcc-arm-none-eabi/samples/`: `ldscripts/multi-ram.ld` 88~116행(바이트 단위 표), `startup/startup_ARMCM4.S` 101~137행과 171~197행(표를 도는 코드)
- newlib 4.4.0 [`init.c`](https://github.com/mirror/newlib-cygwin/blob/newlib-4.4.0/newlib/libc/misc/init.c)(`__libc_init_array()`)
- STM32CubeF4 v1.28.1 [`STM32F407VGTX_FLASH.ld`](https://github.com/STMicroelectronics/STM32CubeF4/blob/v1.28.1/Projects/STM32F4-Discovery/Examples/GPIO/GPIO_EXTI/STM32CubeIDE/STM32F407VGTX_FLASH.ld#L135-L170)(`.data` 안의 `.RamFunc`, `.ccmram`의 주의문)
- ST RM0090 Rev 23: 2.1과 2.3.1(CCM의 연결), 표 5(섹터), 3.6(지우는 동안의 읽기), 5.1.2(백업 SRAM). ST DS8626 Rev 12: 표 40(지우는 시간). 주소는 [`stm32f405xx.h` v2.6.9](https://github.com/STMicroelectronics/cmsis_device_f4/blob/v2.6.9/Include/stm32f405xx.h#L810-L824), 마지막 인터럽트 번호 81은 [같은 파일의 154행](https://github.com/STMicroelectronics/cmsis_device_f4/blob/v2.6.9/Include/stm32f405xx.h#L154)
- Arm DDI 0403E.b(ARMv7-M Architecture Reference Manual): B2의 예제 B2-1(코드를 쓴 뒤의 순서), B3.2.5(VTOR), B3.2.15(CFSR)
- QEMU v11.2.0 [`stm32f405_soc.c`](https://gitlab.com/qemu-project/qemu/-/blob/v11.2.0/hw/arm/stm32f405_soc.c#L124-L151)(플래시, SRAM, CCM의 모델)

## 관련 항목

- [3-03: ELF 파일 구조 분석](/blog/embedded/modern-recipes/part3-03-elf-format) — 섹션과 세그먼트를 읽는 법, 저장 위치가 틀린 ELF를 찾는 검사기
- [3-04: 링커 스크립트 기초](/blog/embedded/modern-recipes/part3-04-linker-script-basics) — `MEMORY`와 `SECTIONS`, `.data` 하나만 있을 때의 복사
- [3-06: 스타트업 코드 분석](/blog/embedded/modern-recipes/part3-06-startup-code) — 이 글의 부팅 코드가 들어가는 자리와 `SystemInit()`의 순서
- [3-08: 메모리 레이아웃](/blog/embedded/modern-recipes/part3-08-memory-layout) — 섹션을 놓고 남은 RAM을 스택과 힙에 나누는 방법
- [3-12: Bootloader 체인](/blog/embedded/modern-recipes/part3-12-bootloader-chain#ab-boot--안전-업데이트) — Cortex-A의 U-Boot가 A/B를 고르고, 부팅에 실패하면 되돌리는 방법
- [Embedded C++ 1-07: 링커 스크립트](/blog/embedded/embedded-cpp/part1-07-linker-scripts) — 템플릿과 예외가 더하는 섹션
