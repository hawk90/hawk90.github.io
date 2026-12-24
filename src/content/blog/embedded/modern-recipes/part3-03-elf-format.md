---
title: "ELF 파일 구조 분석 — Section·Segment·Symbol Table·DWARF"
slug: "embedded/modern-recipes/part3-03-elf-format"
date: 2026-04-12T09:25:00
description: "빌드는 성공했는데 보드가 멈추거나 전역 변수의 초기값이 틀리는 결함 여섯 가지를, 플래시에 쓰기 전에 ELF의 어느 표에서 찾는지 QEMU 실행과 함께 따라가고 CI에서 돌릴 검사기를 만듭니다."
series: "Modern Embedded Recipes"
seriesOrder: 25
tags: [recipes, toolchain, elf]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **"링크가 성공했다는 말은 보드가 켜진다는 뜻이 아닙니다."** 부팅을 막는 실수 가운데 여럿은 `.elf`의 표에 이미 적혀 있습니다. 어느 표의 어느 칸을 볼지 알면 플래시에 쓰기 전에 찾을 수 있습니다.

## 어떤 상황에서 쓰나

팬을 제어하는 작은 펌웨어를 만들었습니다. 컴파일러도 링커도 경고 하나 없이 끝났고 `.elf`가 나왔습니다. 그런데 보드에 쓰면 켜지자마자 멈춥니다. 어떤 빌드는 켜지기는 하는데 `uint32_t gain = 7;`이라고 적은 전역 변수가 0으로 읽힙니다. LED도 UART도 조용하니 어디부터 볼지 막막합니다.

이 글의 질문은 하나입니다. **플래시에 쓰기 전에 `.elf`만 보고 무엇이 잘못됐는지 알 수 있을까요?** 정상 펌웨어 하나와, 거기서 한 줄이나 옵션 하나만 바꾼 고장 펌웨어 여섯 개로 답을 찾습니다. 가운데 칸의 낱말은 실험에서 하나씩 설명하니 지금은 오른쪽 칸의 증상만 봅니다. 지금 멈춘 보드가 있다면 [증상별 표](#정리)부터 봐도 됩니다.

| 파일 | 바꾼 것 | 켜면 생기는 일 |
|---|---|---|
| `bad1.elf` | CPU가 켜질 때 읽는 주소표(벡터 테이블)가 다른 자리에 놓임 | 아무 출력 없이 멈춤 |
| `bad2.elf` | 어셈블리 `Reset_Handler`에 `.type` 한 줄이 빠짐 | 첫 명령에서 HardFault |
| `bad3.elf` | 인터럽트 핸들러의 이름이 틀림 | 첫 타이머 인터럽트에서 멈춤 |
| `bad4.elf` | 파일 하나를 FPU가 있는 코어용으로 컴파일 | 실수 계산에서 HardFault |
| `bad5.elf` | 링커 스크립트에서 `AT > FLASH`가 빠짐 | 초기값이 사라짐 |
| `bad6.elf` | 스크립트에 없는 섹션에 변수를 둠 | 그 변수만 초기값이 0 |

HardFault는 CPU가 실행할 수 없는 명령이나 쓸 수 없는 주소를 만났을 때 들어가는 예외입니다. 이 예제의 핸들러는 그때 멈춘 주소를 UART로 출력합니다. 여섯 개 모두 링커가 오류도 경고도 내지 않습니다.

도구는 Arm GNU Toolchain 14.2.Rel1(GCC 14.2.1, GNU ld 2.43.1)이고, 실행은 QEMU 11.2.0의 `mps2-an385` 보드 모델로 했습니다. Cortex-M3 보드이고 0번지부터 코드, `0x20000000`부터 RAM입니다. STM32F4와 시작 주소는 달라도 표를 읽는 법은 같습니다. 아래 실행 결과는 모두 이 모델에서 나온 것이고 실물 보드의 결과가 아닙니다. 전체 파일은 [글 끝](#전체-코드로-재현하기)에 있습니다. 새 폴더에 저장하고 다음을 실행하면 `good.elf`와 고장 난 여섯 개가 생깁니다.

```bash
sh build.sh
sh run.sh good.elf
```

`run.sh`는 펌웨어를 1초 돌린 뒤 세 가지를 보여 줍니다. 리셋 때 읽은 값, UART 출력, 마지막에 CPU가 있던 주소(`R15`, 곧 PC)와 상태 레지스터(`XPSR`)입니다.

```text
Loaded reset SP 0x20020000 PC 0x1a9 from vector table
fan controller 1.2
target_rpm=1500
gain=7
smooth=1125
timer ok
R15=0000022c
XPSR=41000000
```

`R15`는 할 일을 마치고 쉬는 루프 안이라 `0000022e`로 나올 때도 있습니다.

## 정상 ELF 먼저 읽기

ELF(Executable and Linkable Format)는 기계어와 데이터에 "이것이 무엇이고 어디로 가는가"를 적은 표를 붙인 파일입니다. 고장 난 파일을 알아보려면 정상일 때의 값을 먼저 알아야 합니다. 표는 네 개만 보면 됩니다.

| 표 | 보는 명령 | 답하는 질문 |
|---|---|---|
| ELF header | `readelf -h` | 어떤 CPU용 파일인가 |
| program header | `readelf -l` | 어떤 바이트를 어느 주소에 놓는가 |
| section header | `readelf -S` | 그 바이트는 무엇인가 |
| 심벌 테이블(symbol table) | `readelf -s`, `nm` | 이 이름은 몇 번지인가 |

명령 앞에는 모두 `arm-none-eabi-`를 붙입니다.

### ELF header: 이 칩의 파일인가

```text
$ arm-none-eabi-readelf -h good.elf
  Class:                             ELF32
  Data:                              2's complement, little endian
  Type:                              EXEC (Executable file)
  Machine:                           ARM
  Entry point address:               0x1a9
  Flags:                             0x5000200, Version5 EABI, soft-float ABI
```

위 출력은 볼 줄만 남긴 것입니다. `Type`이 `EXEC`이면 링크까지 끝난 파일이고, `.o`라면 `REL`입니다. `Entry point`는 링커 스크립트의 `ENTRY(Reset_Handler)`가 정한 시작 주소입니다. `0x1a9`가 홀수인 까닭은 두 번째 실험에서 설명합니다.

Cortex-M은 켜질 때 이 값을 읽지 않습니다. CPU는 플래시에 있는 **벡터 테이블**(vector table)만 봅니다. 벡터 테이블은 주소를 늘어놓은 배열로, 첫 칸은 스택 포인터의 처음 값, 둘째 칸은 `Reset_Handler`의 주소, 그 뒤는 예외와 인터럽트 핸들러의 주소입니다([4-01](/blog/embedded/modern-recipes/part4-01-first-baremetal#최소-boot-흐름)). `Entry point`가 맞아도 벡터 테이블이 틀리면 보드는 켜지지 않습니다.

### 섹션과 세그먼트: 무엇이 어디로 가나

링커는 같은 종류의 내용을 **섹션**(section)이라는 묶음으로 모읍니다. 어느 섹션을 어느 주소에 둘지는 **링커 스크립트**(`link.ld`)라는 파일에 적습니다. startup 코드가 쓰는 `_sdata`, `_edata` 같은 경계 이름도 이 파일이 만듭니다. 아래 출력에서 `Off`는 파일 안의 위치, `Addr`는 실행할 때의 주소입니다.

```text
$ arm-none-eabi-readelf -SW good.elf
  [Nr] Name              Type            Addr     Off    Size   ES Flg Lk Inf Al
  [ 1] .vectors          PROGBITS        00000000 001000 0000c0 00   A  0   0  4
  [ 2] .text             PROGBITS        000000c0 0010c0 00057c 00  AX  0   0  4
  [ 3] .rodata           PROGBITS        0000063c 00163c 000064 00   A  0   0  1
  [ 4] .data             PROGBITS        20000000 002000 000008 00  WA  0   0  4
  [ 5] .bss              NOBITS          20000008 002008 000204 00  WA  0   0  4
  [ 6] .debug_info       PROGBITS        00000000 002008 000647 00      0   0  1
  ...
  [17] .symtab           SYMTAB          00000000 003598 000550 10     18  45  4
```

| 섹션 | 내용 | `Type`과 `Flg` | 실행할 때 있는 곳 |
|---|---|---|---|
| `.vectors` | 벡터 테이블. 이름은 프로젝트마다 다름 | `PROGBITS`, `A` | 플래시 |
| `.text` | 기계어 | `PROGBITS`, `AX` | 플래시 |
| `.rodata` | 상수와 문자열 | `PROGBITS`, `A` | 플래시 |
| `.data` | 초기값이 있는 전역 변수 | `PROGBITS`, `WA` | RAM. 초기값은 플래시 |
| `.bss` | 0으로 시작하는 전역 변수 | `NOBITS`, `WA` | RAM |
| `.debug_*` | 디버그 정보 | `PROGBITS`, `A` 없음 | 올라가지 않음 |

`A`(alloc)는 실행할 때 메모리를 차지한다는 표시이고, `W`는 쓸 수 있는 데이터, `X`는 실행하는 코드입니다. `.debug_*`와 `.symtab`에는 `A`가 없으니 보드에 올라가지 않습니다. `NOBITS`는 [규격](https://gabi.xinuos.com/elf/03-sheader.html)의 표현으로 "크기는 있어도 파일에서 자리를 차지하지 않는" 섹션입니다. 0만 516바이트 저장할 이유가 없으니 `.bss`는 크기만 적어 둡니다. `.heap`이나 `.stack`이라는 이름을 본 적이 있다면, 그것은 ELF가 정한 섹션이 아니라 링커 스크립트를 쓴 사람이 만든 이름입니다.

플래시에 쓰는 도구는 섹션보다 큰 단위인 **세그먼트**(segment)를 봅니다. program header의 `LOAD` 한 줄이 "파일의 이 바이트들을 이 주소에 놓아라"라는 지시 하나입니다.

```text
$ arm-none-eabi-readelf -lW good.elf
  Type           Offset   VirtAddr   PhysAddr   FileSiz MemSiz  Flg Align
  LOAD           0x001000 0x00000000 0x00000000 0x006a0 0x006a0 R E 0x1000
  LOAD           0x002000 0x20000000 0x000006a0 0x00008 0x0020c RW  0x1000

 Section to Segment mapping:
   00     .vectors .text .rodata
   01     .data .bss
```

둘째 줄에는 주소가 두 개 있습니다. `VirtAddr` `0x20000000`은 실행할 때 변수가 있을 RAM이고, `PhysAddr` `0x6a0`은 초기값을 저장할 플래시입니다. 링커 문서는 앞을 VMA(Virtual Memory Address), 뒤를 LMA(Load Memory Address)라고 부릅니다. RAM은 전원을 끄면 지워지므로 초기값 1500과 7은 플래시에 두고, 켜질 때 startup 코드가 RAM으로 복사합니다. `FileSiz`가 8인데 `MemSiz`가 `0x20c`인 것은 뒤에 `.bss` `0x204`바이트가 붙기 때문입니다.

![파일 good.elf, 플래시, RAM에 섹션이 놓인 모습. LOAD 0이 파일 offset 0x1000의 .vectors, .text, .rodata를 플래시 0번지에 놓고, LOAD 1이 offset 0x2000의 .data 초기값 8바이트를 플래시 0x6a0에 놓는다. startup이 이것을 RAM 0x20000000으로 복사하고, .bss는 RAM에만 있다](/images/blog/modern-recipes/diagrams/part3-03-elf-three-spaces.svg)

주황색 칸을 왼쪽에서 오른쪽으로 따라가면 `.data`가 세 번 나옵니다. 파일에 한 번, 플래시에 한 번, RAM에 한 번입니다. 첫 화살표는 플래시에 쓰는 도구가, 둘째 화살표는 펌웨어에 든 startup 코드가 맡습니다. 초기값이 틀리는 결함은 이 두 화살표 중 하나가 끊긴 것입니다.

`PhysAddr`를 플래시 주소로 읽는 것은 GNU ld가 LMA를 이 칸에 적기 때문입니다. ELF [규격](https://gabi.xinuos.com/elf/07-pheader.html)은 이 칸을 물리 주소를 쓰는 시스템을 위해 비워 두고, 일반 응용 프로그램에서는 내용을 정하지 않습니다. 그래서 Linux 실행 파일의 `PhysAddr`에서는 이런 뜻을 읽으면 안 됩니다. 링커 스크립트에서 두 주소를 정하는 문법은 [3-04](/blog/embedded/modern-recipes/part3-04-linker-script-basics#4--vma와-at--lma)에, 복사 코드는 [3-06](/blog/embedded/modern-recipes/part3-06-startup-code#3-reset_handler)에 있습니다.

### 심벌과 재배치: 이름이 주소가 되는 과정

함수와 변수의 이름을 **심벌**(symbol)이라고 합니다. 파일을 하나씩 컴파일할 때는 다른 파일의 함수가 몇 번지에 놓일지 모릅니다. `main.o`의 심벌을 보면 그 상태가 그대로 드러납니다.

```text
$ arm-none-eabi-nm main.o
         U __aeabi_f2uiz
         U __aeabi_ui2f
00000004 D gain
00000004 B history
00000000 T main
         U print
         U print_number
         U smooth
00000000 D target_rpm
00000000 b ticks
00000000 T TIMER0_Handler
00000000 R version
```

글자는 어느 섹션에 있는지를 뜻합니다. `T`는 코드, `D`는 `.data`, `B`는 `.bss`, `R`은 읽기 전용입니다. `U`는 이 파일에 없으니 링커가 찾아야 한다는 표시입니다. `b`처럼 소문자면 `static`이라 다른 파일에서 쓸 수 없는 이름입니다. `static` 함수인 `start_timer()`는 목록에 없습니다. `main()` 안에 펼쳐져 따로 남지 않았기 때문입니다.

주소를 모르는 자리에는 "나중에 여기를 채워라"라는 쪽지를 남깁니다. 이것이 **재배치**(relocation) 항목입니다. `startup.o`의 벡터 테이블은 거의 모든 칸이 쪽지입니다.

```text
$ arm-none-eabi-readelf -rW startup.o
Relocation section '.rel.vectors' at offset 0x1154 contains 11 entries:
 Offset     Info    Type                Sym. Value  Symbol's Name
00000000  00002702 R_ARM_ABS32            00000000   _estack
00000004  00002802 R_ARM_ABS32            00000000   Reset_Handler
00000008  00001802 R_ARM_ABS32            00000001   Default_Handler
...
00000060  00001902 R_ARM_ABS32            00000001   TIMER0_Handler
```

`R_ARM_ABS32`는 심벌의 32비트 주소를 그 자리에 쓰라는 뜻입니다. Thumb 함수면 맨 아래 비트를 1로 만드는데, 두 번째 실험에서 봅니다. 링커가 쪽지를 모두 처리하면 벡터 테이블이 완성됩니다. **벡터 테이블의 칸은 이름으로 연결되므로, 이름이 틀리면 칸도 틀립니다.** 세 번째 실험이 바로 이 경우입니다.

함수를 부르는 자리에는 다른 종류가 붙습니다. `main.o`의 `smooth` 호출은 `R_ARM_THM_CALL`이고, 여기서 함수까지의 거리를 `BL` 명령 안에 채우라는 뜻입니다. `-g`로 빌드하면 `.rel.debug_info`처럼 디버그 정보용 쪽지도 생깁니다. `main.o`의 81개 가운데 65개가 이것이니, 코드를 볼 때는 `.rel.text`로 시작하는 묶음만 봅니다.

`main.o`의 재배치에는 `target_rpm`이나 `gain`이 나오지 않고 `.data`, `.bss`라는 섹션 이름이 나옵니다. 어셈블러가 같은 파일 안의 변수를 "`.data` 시작에서 몇 바이트 뒤"로 바꿔 적었기 때문입니다. 원하는 변수 이름이 안 보여도 빠진 것이 아닙니다. 그 "몇 바이트"를 채울 자리에 미리 적어 두는 방식이 REL이고, 그래서 이 도구의 섹션 이름은 `.rel.`로 시작합니다. Arm의 [ELF 규격](https://github.com/ARM-software/abi-aa/blob/2026Q3/aaelf32/aaelf32.rst)은 항목 안에 따로 적는 RELA도 허용합니다.

## 멈춘다: 주소나 명령이 틀렸다

네 결함은 모두 CPU가 읽는 주소나 실행하는 명령이 틀린 경우입니다. 증상을 본 다음 표에서 원인을 찾습니다.

### 1. 벡터 테이블이 0번지에 없다

```text
$ sh run.sh bad1.elf
Loaded reset SP 0xb508e7fe PC 0x4b0b4a0a from vector table
R15=21129c00
XPSR=41000003
```

UART 출력이 한 줄도 없습니다. 스택 포인터는 RAM 주소여야 하는데 `0xb508e7fe`가 들어갔습니다. CPU가 엉뚱한 것을 벡터 테이블로 읽었다는 뜻입니다. 그 뒤로는 아무 데나 떠돌기 때문에 `R15`는 실행할 때마다 다릅니다. CPU가 이 값으로 어떻게 멈추는지는 [4-01의 함정](/blog/embedded/modern-recipes/part4-01-first-baremetal#자주-보는-함정)에서 단계별로 따라갑니다. 여기서는 섹션 표에서 0번지에 무엇이 있는지 봅니다.

```text
$ arm-none-eabi-readelf -SW bad1.elf
  [ 1] .text             PROGBITS        00000000 001000 00057c 00  AX  0   0  4
  [ 2] .rodata           PROGBITS        0000057c 00157c 000064 00   A  0   0  1
  [ 3] .isr_vector       PROGBITS        000005e0 0015e0 0000c0 00   A  0   0  4
```

0번지에는 코드가 있고, 벡터 테이블은 `.isr_vector`라는 이름으로 `0x5e0`에 밀려나 있습니다. startup 파일은 `.isr_vector`라고 썼는데 링커 스크립트는 `.vectors`만 찾았습니다. 다른 회사의 startup 파일과 링커 스크립트를 섞으면 생기는 일입니다. 링커는 스크립트에 없는 섹션을 버리지 않고 알맞아 보이는 자리에 놓습니다. 이런 섹션을 고아 섹션(orphan section)이라고 합니다.

`--gc-sections`를 쓰는데 스크립트에 `KEEP`이 없으면 벡터 테이블이 아예 사라집니다. 스크립트에 따라 섹션 표에서 이름까지 없어지기도 하고, [3-04의 실행](/blog/embedded/modern-recipes/part3-04-linker-script-basics#자주-보는-함정)처럼 이름과 주소는 남고 `Size`만 0이 되기도 합니다.

**확인할 칸:** `readelf -S`에서 벡터 테이블의 `Addr`가 플래시의 첫 주소이고 `Size`가 0이 아닌가.

### 2. `Reset_Handler`의 주소가 짝수다

```text
$ sh run.sh bad2.elf
Loaded reset SP 0x20020000 PC 0x1a8 from vector table
HardFault at 0x000001a8
R15=000001a2
XPSR=41000003
```

벡터 테이블도 제자리이고 스택 포인터도 맞습니다. 정상은 `PC 0x1a9`였는데 여기는 `0x1a8`입니다. 1 차이가 전부입니다.

Cortex-M은 Thumb라는 명령 집합만 실행합니다. 함수로 뛸 때 주소의 맨 아래 비트가 1이면 "Thumb 코드"라는 표시이고, 실제로는 그 비트를 뺀 주소에서 실행합니다. 0이면 CPU가 실행할 수 없는 상태로 들어가 첫 명령에서 fault가 납니다. 이 비트를 Thumb bit라고 합니다.

C 함수는 컴파일러가 알아서 표시합니다. 어셈블리에서는 `.type Reset_Handler, %function`이라고 적어야 어셈블러가 함수로 압니다. 그 줄을 지운 결과가 심벌 테이블에 남습니다.

```text
$ arm-none-eabi-readelf -sW good.elf | grep Reset_Handler
    62: 000001a9     0 FUNC    GLOBAL DEFAULT    2 Reset_Handler
$ arm-none-eabi-readelf -sW bad2.elf | grep Reset_Handler
    62: 000001a8     0 NOTYPE  GLOBAL DEFAULT    2 Reset_Handler
```

Arm의 ELF 규격에서 `R_ARM_ABS32`를 계산할 때 Thumb bit를 더하는 조건이 "심벌의 종류가 `FUNC`이고 Thumb 명령을 가리킬 때"입니다. `NOTYPE`이면 링커는 짝수 주소를 그대로 씁니다. `nm`은 이 비트를 지우고 보여 주므로 두 파일 모두 `000001a8 T Reset_Handler`로 나옵니다. **이 결함을 볼 때는 `nm`이 아니라 `readelf -s`를 씁니다.**

**확인할 칸:** `readelf -s`에서 핸들러의 `Type`이 `FUNC`이고 `Value`가 홀수인가.

### 3. 인터럽트 핸들러가 연결되지 않았다

```text
$ sh run.sh bad3.elf
Loaded reset SP 0x20020000 PC 0x1a9 from vector table
fan controller 1.2
target_rpm=1500
gain=7
smooth=1125
R15=000000c0
XPSR=81000018
```

`timer ok`가 나오지 않고 `0xc0`에 멈춰 있습니다. `XPSR`의 아래 9비트는 지금 처리 중인 예외의 번호입니다. `0x18`은 24이고, 인터럽트 번호는 여기서 16을 뺀 8, 곧 TIMER0입니다.

startup 파일에는 모든 인터럽트의 기본 핸들러가 있습니다. 대개 무한 루프이고, `weak`라고 표시합니다. **약한 심벌**(weak symbol)은 같은 이름의 보통 정의가 있으면 자리를 내주는 정의입니다. 그래서 `TIMER0_Handler`를 직접 만들면 그것이 들어가고, 만들지 않으면 기본 핸들러가 남습니다. 이름을 틀려도 오류가 아닙니다. 링커가 보기에는 아무도 부르지 않는 함수가 하나 늘었을 뿐입니다.

```text
$ arm-none-eabi-nm good.elf | grep TIMER0
000001b4 T TIMER0_Handler
$ arm-none-eabi-nm bad3.elf | grep TIMER0
000000c0 W TIMER0_Handler
000001b4 T TIMER0_IRQHandler
```

`W`가 weak입니다. `main.c`의 함수 이름이 `TIMER0_IRQHandler`라서 벡터 테이블이 찾는 `TIMER0_Handler`는 기본 핸들러 `0xc0`에 그대로 남았습니다. ST의 STM32F4 startup 파일은 `USART1_IRQHandler`처럼 `IRQHandler`로 끝나는 이름을 쓰고 이 예제는 그렇지 않으니, 코드를 옮기다 보면 쉽게 틀립니다.

**확인할 칸:** 켜 둔 인터럽트의 핸들러가 `nm`에서 `W`가 아니라 `T`인가. `-flto`로 빌드하면 둘 다 `t`가 될 수 있으니, 그때는 주소가 `Default_Handler`와 다른지 봅니다.

### 4. 다른 코어용으로 컴파일한 파일이 섞였다

```text
$ sh run.sh bad4.elf
Loaded reset SP 0x20020000 PC 0x1a9 from vector table
fan controller 1.2
target_rpm=1500
gain=7
HardFault at 0x00000254
R15=000001a2
XPSR=41000003
```

실수를 계산하는 `smooth()`에서 멈췄습니다. `filter.c`만 Cortex-M4 FPU 옵션으로 컴파일했기 때문입니다. FPU(Floating-Point Unit)는 실수 연산 회로인데 Cortex-M3에는 없습니다. 미리 컴파일된 라이브러리를 잘못 골라도 같은 일이 생깁니다.

ELF header는 여전히 `soft-float ABI`라고 적습니다. 이 표시는 실수를 **어디에 담아 넘기는가**만 말하기 때문입니다. `-mfloat-abi=softfp`는 FPU 명령을 쓰면서도 값은 정수 레지스터로 넘기므로 표시가 바뀌지 않습니다. 어떤 명령을 썼는지는 빌드 속성(build attributes)에 있습니다.

```text
$ arm-none-eabi-readelf -A good.elf | grep _arch:
  Tag_CPU_arch: v7
$ arm-none-eabi-readelf -A bad4.elf | grep _arch:
  Tag_CPU_arch: v7E-M
  Tag_FP_arch: VFPv4-D16
```

Cortex-M3는 `v7`이고 `v7E-M`은 Cortex-M4와 M7입니다. `Tag_FP_arch`가 있으면 FPU용으로 빌드한 파일이 섞였다는 뜻입니다.

링커가 막아 주는 경우도 있습니다. `-mfloat-abi=hard`는 값을 FPU 레지스터로 넘기므로 나머지 파일과 약속이 다르고, 이때는 링크가 실패합니다.

```text
$ arm-none-eabi-gcc -mcpu=cortex-m4 -mfpu=fpv4-sp-d16 -mfloat-abi=hard -mthumb -Os -ffreestanding -c filter.c -o filter-hard.o
$ arm-none-eabi-gcc -mcpu=cortex-m3 -mthumb -nostdlib -T link.ld startup.o reset.o main.o filter-hard.o -lgcc -o hard.elf
ld: error: filter-hard.o uses VFP register arguments, hard.elf does not
```

링커는 **함수끼리 값을 넘기는 약속이 맞는지**를 볼 뿐, 그 명령을 실제 칩이 실행할 수 있는지는 모릅니다. 위 출력은 첫 줄만 남기고 `ld` 앞의 긴 경로를 줄였습니다.

**확인할 칸:** `readelf -A`의 `Tag_CPU_arch`와 `Tag_FP_arch`가 칩과 맞는가.

## 멈추지 않는데 초기값이 틀린다

이번 두 결함은 끝까지 돌기 때문에 멈춘 주소가 단서로 남지 않습니다. 그림의 주황색 화살표 두 개를 떠올리면 원인이 둘로 나뉩니다.

### 5. 초기값이 플래시에 없다

이번에는 표부터 봅니다. QEMU로 그대로 돌리면 증상이 나타나지 않기 때문입니다.

```text
$ arm-none-eabi-readelf -lW bad5.elf
  Type           Offset   VirtAddr   PhysAddr   FileSiz MemSiz  Flg Align
  LOAD           0x001000 0x00000000 0x00000000 0x006a0 0x006a0 R E 0x1000
  LOAD           0x002000 0x20000000 0x20000000 0x00008 0x0020c RW  0x1000
```

둘째 줄의 `PhysAddr`가 `0x6a0`이 아니라 RAM인 `0x20000000`입니다. 링커 스크립트의 `.data`에서 `AT > FLASH`가 빠지자 링커가 저장할 곳과 실행할 곳을 같은 주소로 정했습니다. 그림의 첫 화살표가 플래시를 거치지 않고 RAM으로 바로 간 셈입니다.

이 결함은 **시험하는 방법에 따라 숨습니다.** `sh run.sh bad5.elf`의 출력은 `gain=7`까지 정상과 같습니다. QEMU는 ELF를 받으면 세그먼트를 [`PhysAddr`에 적힌 곳](https://gitlab.com/qemu-project/qemu/-/blob/v11.2.0/include/hw/elf_ops.h.inc#L519)에 올려 주므로, 초기값이 처음부터 RAM에 들어 있습니다. GDB의 `load`도 파일에 적힌 주소에 씁니다. 디버거로 올린 직후에는 멀쩡하다가 전원을 껐다 켜면 깨지는 펌웨어가 이렇게 만들어집니다.

실물처럼 시험하려면 플래시에 들어갈 바이트만 줍니다. `objcopy -O binary`는 가장 낮은 저장 주소부터 메모리를 그대로 뜬 파일을 만듭니다.

```text
$ arm-none-eabi-objcopy -O binary good.elf good.bin
$ arm-none-eabi-objcopy -O binary bad5.elf bad5.bin
$ wc -c good.bin bad5.bin
    1704 good.bin
 536870920 bad5.bin
 536872624 total
```

1.7 KB여야 할 파일이 512 MB가 됐습니다. 0번지부터 `0x20000008`까지를 한 파일에 담느라 사이를 0으로 채웠기 때문입니다. **bin 파일이 터무니없이 크면 저장 주소부터 의심합니다.** 앞의 1 MB, 곧 플래시에 들어가는 만큼만 잘라 돌리면 보드에서 볼 증상이 나옵니다.

```text
$ head -c 1048576 bad5.bin > flash5.bin
$ sh run.sh flash5.bin
Loaded reset SP 0x20020000 PC 0x1a9 from vector table
fan controller 1.2
target_rpm=0
gain=0
smooth=750
timer ok
R15=0000022c
XPSR=41000000
```

QEMU의 RAM은 0으로 시작해서 0이 나왔습니다. 초기값이 플래시에 없으니 startup이 복사할 1500과 7도 없습니다. 실물에서는 출하 전에 전원을 완전히 껐다 켜서 한 번 더 봅니다. 확인이 끝나면 `bad5.bin`은 지웁니다.

**확인할 칸:** `readelf -l`에서 `FileSiz`가 0이 아닌 모든 `LOAD`의 `PhysAddr`가 플래시 안인가.

### 6. 저장은 됐는데 복사하지 않는다

```text
$ sh run.sh bad6.elf
Loaded reset SP 0x20020000 PC 0x1a9 from vector table
fan controller 1.2
target_rpm=1500
gain=0
smooth=1125
timer ok
R15=0000022e
XPSR=41000000
```

`target_rpm`은 맞고 `gain`만 0입니다. 보정값을 따로 모으려고 `gain`에 `__attribute__((section(".calib")))`를 붙였는데 링커 스크립트에는 `.calib`가 없습니다. 첫 실험과 같은 고아 섹션입니다.

```text
$ arm-none-eabi-readelf -SW bad6.elf
  [ 4] .data             PROGBITS        20000000 002000 000004 00  WA  0   0  4
  [ 5] .calib            PROGBITS        20000004 002004 000004 00  WA  0   0  4
  [ 6] .bss              NOBITS          20000008 002008 000204 00  WA  0   0  4
$ arm-none-eabi-nm bad6.elf | grep -E '_[se]data|gain'
20000004 D _edata
20000000 D _sdata
20000004 D gain
```

`PhysAddr`는 정상입니다. 초기값 7도 플래시에 들어갑니다. 그런데 startup은 `_sdata`부터 `_edata` 앞까지만 복사하고, `gain`은 `_edata`가 가리키는 `0x20000004`에 있습니다. 바로 다음 칸이라 복사에서 빠졌습니다. 그림의 둘째 화살표가 끊긴 경우입니다. RAM에서 실행할 함수를 별도 섹션에 두고 복사를 잊어도 같은 모양이 됩니다([3-05](/blog/embedded/modern-recipes/part3-05-linker-script-advanced#2-ram에서-실행하는-함수)).

**확인할 칸:** RAM에 있는 `PROGBITS` 섹션이 모두 `_sdata`와 `_edata` 사이인가.

## 멈춘 주소를 소스 줄로: DWARF

`bad4`는 `HardFault at 0x00000254`를 남겼습니다. 이 숫자를 소스 줄로 바꾸는 정보가 `.debug_*` 섹션에 있고, 그 형식의 이름이 DWARF입니다. `-g`로 컴파일하면 생깁니다.

```text
$ arm-none-eabi-addr2line -s -f -e bad4.elf 0x254
smooth
filter.c:4
```

`smooth()`의 첫머리입니다. 그 주소의 명령까지 보면 이유가 드러납니다.

```text
$ arm-none-eabi-objdump -d --disassemble=smooth bad4.elf
00000254 <smooth>:
 254:	ee07 1a90 	vmov	s15, r1
 258:	eeb5 7a00 	vmov.f32	s14, #80	@ 0x3e800000  0.250
```

`s15`는 FPU 레지스터입니다. FPU가 없는 칩에서 첫 FPU 명령을 만나 멈췄습니다. `bad3`이 멈춘 `0xc0`도 같은 방법으로 `Default_Handler`의 `startup.c:18`로 바뀝니다.

`addr2line`이 찾아보는 것은 "이 주소부터는 몇째 줄"이라고 적은 표입니다.

```text
$ arm-none-eabi-readelf --debug-dump=decodedline bad4.elf | grep '^filter.c'
filter.c                                   4               0x254               x
filter.c                                   5               0x254       1       x
filter.c                                   4               0x254       2
filter.c                                   5               0x258
filter.c                                   4               0x25c
...
```

줄 번호가 4와 5를 오가는 것은 최적화가 두 줄의 명령을 섞었기 때문입니다. 그래서 `-Os`에서 나온 줄 번호는 정확한 한 줄이 아니라 그 근처로 읽습니다. 표가 압축되어 저장되는 방식은 [DWARF 3장](/blog/tools/debugging/dwarf-elf/chapter03-debug-line#addr2line의-안쪽)에, 변수와 타입 정보는 [DWARF 2장](/blog/tools/debugging/dwarf-elf/chapter02-dwarf-overview)에 있습니다. fault에서 주소를 꺼내는 코드는 [10-04](/blog/embedded/modern-recipes/part10-04-hardfault-analysis#step-1--handler에서-sp-잡기)에서 다룹니다.

이 정보는 보드에 올라가지 않습니다. 플래시 용량을 아끼려고 `-g`를 뺄 필요가 없습니다. 반대로 `strip`으로 지운 파일만 남기면 주소를 풀 수 없습니다.

```text
$ arm-none-eabi-strip -o stripped.elf good.elf
$ arm-none-eabi-nm stripped.elf
arm-none-eabi-nm: stripped.elf: no symbols
$ arm-none-eabi-addr2line -s -f -e stripped.elf 0x22c
??
??:0
```

strip은 플래시 내용을 바꾸지 않습니다. 두 파일에서 뽑은 bin은 한 바이트도 다르지 않습니다. 출하한 펌웨어마다 **strip하기 전의 `.elf`를 함께 보관합니다.** 같은 소스라도 다시 빌드하면 도구 버전이나 옵션 차이로 주소가 달라질 수 있습니다.

## 파일 크기는 플래시 사용량이 아니다

다섯 번째 실험에서 bin이 512 MB가 됐습니다. 정상일 때 ELF와 플래시 사용량이 얼마나 다른지도 알아 둡니다. `good.elf`는 16,620바이트인데 플래시에 들어가는 것은 1,704바이트입니다. 나머지가 무엇인지 나눠 보면 다음과 같습니다.

| 내용 | 크기 (B) | 플래시에 들어가나 |
|---|---:|---|
| `.vectors`, `.text`, `.rodata`, `.data` | 1,704 | 예 |
| `.debug_*` | 5,396 | 아니요 |
| 심벌 테이블과 이름 | 1,888 | 아니요 |
| 헤더와 그 밖의 섹션 | 1,239 | 아니요 |
| 빈칸 | 6,393 | 아니요 |

가장 큰 것은 디버그 정보가 아니라 **빈칸**입니다. 그림의 회색 빈칸 두 개가 대부분입니다. 링커는 운영체제가 파일을 페이지 단위로 메모리에 연결하는 경우를 생각해, 세그먼트의 파일 위치를 `Align`(여기서는 `0x1000`)에 맞춥니다. MCU에서는 쓸모가 없지만 해롭지도 않습니다.

<details>
<summary>정렬 단위를 바꾸면 파일이 얼마나 달라지나</summary>

이 단위는 도구 배포판마다 다릅니다. 같은 `.o`를 64 KB 단위인 `-Wl,-z,max-page-size=65536`으로 링크하면 139,500바이트가 되고, strip해도 131,624바이트가 남습니다. 페이지 정렬을 끄는 `-Wl,-n`을 주면 10,236바이트입니다.

</details>

플래시와 RAM 사용량은 파일 크기가 아니라 섹션으로 셉니다.

```text
$ arm-none-eabi-size -A good.elf
section           size        addr
.vectors           192           0
.text             1404         192
.rodata            100        1596
.data                8   536870912
.bss               516   536870920
.debug_info       1607           0
...
$ arm-none-eabi-nm -S --size-sort good.elf | tail -3
00000278 00000168 W __mulsf3
000003e0 0000016c T __aeabi_frsub
2000000c 00000200 B history
```

플래시는 `.data`까지의 합 1,704바이트이고, RAM은 `.data`와 `.bss`의 합 524바이트입니다. `.data`는 양쪽에 다 들어갑니다. `nm`의 둘째 열은 크기입니다. 새 버전의 `nm`에서는 `_estack`처럼 크기가 없는 링커 심벌이 터무니없는 크기로 맨 끝에 나오기도 합니다. 변수가 아니므로 건너뜁니다. RAM에서 가장 큰 것은 512바이트인 `history` 배열이고, 코드에서 큰 둘은 직접 쓰지 않은 이름입니다. FPU가 없는 코어에서 실수 덧셈·뺄셈과 곱셈을 대신하는 libgcc의 함수입니다. 큰 심벌을 줄이는 방법은 [Embedded C++ 1-04](/blog/embedded/embedded-cpp/part1-04-code-size-analysis#워크플로-1--어디서-크기가-오는가)에, 어느 라이브러리가 왜 끌려왔는지는 [3-10](/blog/embedded/modern-recipes/part3-10-map-file-analysis#archive-member-절)에 있습니다.

## 플래시에 쓰기 전에 자동으로 검사한다

여섯 개의 확인할 칸을 매번 눈으로 보면 언젠가 빠뜨립니다. `elfcheck.py`는 ELF를 직접 읽어 같은 칸을 확인합니다. Python 표준 라이브러리만 쓰는 파일 하나이고, 칩의 메모리 크기와 코어, 켜 둔 인터럽트 번호를 받습니다. `check.sh`는 이 예제의 값으로 부르고 종료 코드를 보여 줍니다.

```text
$ sh check.sh good.elf bad1.elf bad2.elf bad3.elf bad4.elf bad5.elf bad6.elf
good.elf: ok
exit 0
bad1.elf: vector table vectors is at 0x000005e0, not 0x00000000
exit 1
bad2.elf: vector 1 = 0x000001a8 (Reset_Handler) has no Thumb bit
exit 1
bad3.elf: vector 24 = 0x000000c1 (TIMER0_Handler, SysTick_Handler, Default_Handler) is still the default handler
exit 1
bad4.elf: code was built for another core (Tag_CPU_arch 13)
bad4.elf: code was built for an FPU (Tag_FP_arch 6)
exit 1
bad5.elf: load address 0x20000000 (8 bytes) is not in flash
exit 1
bad6.elf: .calib (4 bytes at 0x20000004) is outside the area that startup copies
exit 1
```

검사기가 가장 하지 말아야 할 일은 읽지 못한 파일에 `ok`라고 하는 것입니다. 그래서 결과를 셋으로 나눕니다. 0은 모든 검사를 통과했다는 뜻, 1은 결함을 찾았다는 뜻, 2는 판단할 수 없다는 뜻입니다. CI(Continuous Integration)는 0이 아니면 멈추므로 1과 2 모두 통과하지 못합니다. 이상한 파일을 만들어 확인합니다.

```bash
head -c 9000 good.elf > cut.elf
arm-none-eabi-strip --strip-section-headers -o nosections.elf good.elf
{ head -c 4 good.elf; printf '\002'; tail -c +6 good.elf; } > class64.elf
arm-none-eabi-gcc -mcpu=cortex-m3 -mthumb -mbig-endian -ffreestanding -c filter.c -o big.elf
sh check.sh cut.elf stripped.elf nosections.elf class64.elf big.elf main.o
```

```text
cut.elf: cannot check: section header runs past the end of the file
exit 2
stripped.elf: cannot check: no symbol table (stripped?)
exit 2
nosections.elf: cannot check: no usable section headers
exit 2
class64.elf: cannot check: not a 32-bit ELF file
exit 2
big.elf: cannot check: not little-endian
exit 2
main.o: cannot check: not a linked executable (e_type 1)
exit 2
```

차례로 복사하다 잘린 파일, strip한 파일, 섹션 표가 없는 파일, 64비트라고 적힌 파일, big-endian 파일, 링크하지 않은 `.o`입니다. `good.elf`를 0바이트부터 1바이트 모자란 길이까지 모든 길이로 잘라 넣어도 `ok`는 한 번도 나오지 않았습니다.

### 자기 펌웨어에 맞추기

STM32F4처럼 플래시가 `0x08000000`에서 시작하고 벡터 테이블 이름이 다른 프로젝트라면 Makefile에 이렇게 넣습니다. 플래시에 쓰는 규칙이 `check`에 의존하면 결함이 있는 파일은 보드까지 가지 못합니다.

```makefile
.PHONY: check flash
check: app.elf
	python3 elfcheck.py app.elf --flash 0x08000000:1M --ram 0x20000000:128K \
	    --cpu cortex-m4 --fpu --irq 37 --table g_pfnVectors
flash: check
	# your flashing command here
```

`--irq`는 켜 둔 인터럽트마다 하나씩 적습니다. SysTick처럼 코어에 든 예외는 CMSIS가 쓰는 음수 번호로 적습니다. SysTick은 `--irq -1`입니다. RTOS를 쓴다면 PendSV(`-2`)와 SVCall(`-5`)도 넣습니다. `--fpu`는 칩에 FPU가 있고 startup이 그것을 켤 때만 줍니다.

부트로더 뒤에 놓는 펌웨어는 `--flash`의 시작 주소를 그 자리로 바꿉니다. 그 주소가 `readelf -l`의 `Align` 배수가 아니면 링커가 ELF header까지 첫 `LOAD`에 넣어, 검사기가 앞쪽 주소를 결함으로 보고합니다. `-Wl,-n`으로 링크하면 사라집니다. startup이 `.data` 말고 다른 영역도 복사한다면 시작, 끝, 저장 위치의 심벌 세 개를 `--copy _sdata _edata _sidata --copy _sramfunc _eramfunc _siramfunc`처럼 이어 적습니다.

### 이 검사가 보지 못하는 것

`ok`는 부팅을 보장하지 않습니다. ELF에 적히지 않는 것은 알 수 없습니다.

- startup이 정말 복사하는지는 모릅니다. 복사할 범위만 보고, 그 코드가 맞는지는 보지 않습니다.
- 클록과 핀 설정, 스택이 충분한지, FPU를 켜는 코드가 있는지는 실행해야 압니다.
- FPU의 종류는 구별하지 않습니다. double 연산용 코드를 float만 되는 FPU에 올리는 실수는 놓칩니다.
- 0으로 시작해야 할 변수가 `.bss` 밖의 섹션에 놓인 것은 찾지 못합니다. 일부러 초기화하지 않는 섹션과 구별할 수 없기 때문입니다. `readelf -S`에서 RAM의 `NOBITS` 섹션이 `_sbss`와 `_ebss` 사이인지 직접 봅니다.
- 플래시 영역은 하나만 받습니다. 옵션 바이트나 외부 플래시에 넣는 섹션이 있으면 결함으로 나옵니다.
- 어떤 섹션이 고아인지는 ELF에 남지 않습니다. 이 도구는 주소가 틀린 결과로만 찾습니다.
- 보드의 플래시 내용이 이 ELF와 같은지는 플래시에 쓰는 도구의 verify 기능으로 확인합니다.
- Cortex-M23과 M33 같은 Armv8-M 코어는 `--cpu` 목록에 없습니다.

고아 섹션은 링커에 직접 물어보는 편이 확실합니다. `-Wl,--orphan-handling=warn`을 주면 이름을 알려 줍니다. 다만 `.comment`와 `.ARM.attributes`처럼 원래 스크립트에 적지 않는 섹션도 나오고, `-g`로 빌드하면 `.debug_*`까지 나오므로 걸러서 봅니다.

```text
$ arm-none-eabi-gcc -mcpu=cortex-m3 -mthumb -nostdlib -T link.ld -Wl,--orphan-handling=warn \
    startup-1.o reset.o main-6.o filter.o -lgcc -o orphan.elf 2>&1 | grep -E 'isr_vector|calib'
ld: warning: orphan section `.isr_vector' from `startup-1.o' being placed in section `.isr_vector'
ld: warning: orphan section `.calib' from `main-6.o' being placed in section `.calib'
```

## 자주 보는 함정

> ⚠️ `.elf`를 그대로 플래시에 쓰기

`.elf`의 첫 네 바이트는 벡터 테이블이 아니라 ELF임을 알리는 `7f 45 4c 46`(`\x7f`와 `ELF`)입니다. 주소를 직접 지정해 바이트를 쓰는 도구에는 `objcopy -O binary`나 `-O ihex`의 결과를 줍니다. GDB의 `load`처럼 ELF를 읽을 줄 아는 도구에는 `.elf`를 줍니다. `good.elf`를 hex로 바꾸면 4,846바이트인 글자 파일이지만 플래시에 들어가는 것은 똑같이 1,704바이트입니다. bin에는 주소가 없고 hex에는 있다는 차이는 [Embedded Debugging 5장](/blog/tools/debugging/embedded/chapter05-elf-map#hex--bin-변환)에서 다룹니다.

> ⚠️ `.data`의 저장 주소가 4의 배수가 아님

`.rodata`의 문자열이 홀수 길이로 끝나면 그 바로 뒤에 오는 `.data`의 저장 주소도 어긋날 수 있습니다. 이 예제의 `link.ld`에서 `.rodata` 끝의 `. = ALIGN(4);`를 빼면 `PhysAddr`가 `0x69f`가 됩니다. 4바이트씩 읽는 복사 코드는 Cortex-M3에서는 돌지만 Cortex-M0에서는 [첫 읽기에서 HardFault](/blog/embedded/modern-recipes/part8-02-memory-alignment#어떤-명령이-멈추나-strict-alignment와-trap)가 납니다. `elfcheck.py`는 `cortex-m0`과 `cortex-m0plus`에서 이것도 결함으로 봅니다.

## 전체 코드로 재현하기

파일 열 개를 한 폴더에 저장합니다. `arm-none-eabi-gcc`와 `qemu-system-arm`, `python3`이 필요합니다. 도구 버전이 다르면 주소와 크기는 달라지지만 확인할 칸은 같습니다.

```bash
sh build.sh
for f in good bad1 bad2 bad3 bad4 bad5 bad6; do echo "== $f"; sh run.sh $f.elf; done
sh check.sh good.elf bad1.elf bad2.elf bad3.elf bad4.elf bad5.elf bad6.elf
```

<details>
<summary>펌웨어: board.h, main.c, filter.c, startup.c, reset.s, link.ld</summary>

```c title="board.h"
#include <stdint.h>
#define REG(address) (*(volatile uint32_t *)(address))
void print(const char *text);
void print_number(const char *label, uint32_t value);
void print_hex(const char *label, uint32_t value);
float smooth(float previous, float sample);
```

```c title="main.c"
#include "board.h"

const char version[] = "fan controller 1.2\n";     /* .rodata */
uint32_t target_rpm = 1500;                         /* .data */
uint32_t gain = 7;                                  /* .data */
uint32_t history[128];                              /* .bss */
static volatile uint32_t ticks;                     /* .bss, local symbol */

void TIMER0_Handler(void)
{
    REG(0x4000000C) = 1;                            /* clear the timer interrupt */
    ticks = ticks + 1;
}

static void start_timer(void)
{
    REG(0x40000008) = 25000 - 1;                    /* 1 ms at 25 MHz */
    REG(0x40000000) = 9;                            /* enable, interrupt on */
    REG(0xE000E100) = 1u << 8;                      /* NVIC: IRQ 8 is TIMER0 */
}

int main(void)
{
    print(version);
    print_number("target_rpm=", target_rpm);
    print_number("gain=", gain);
    history[0] = (uint32_t)smooth(1000.0f, (float)target_rpm);
    print_number("smooth=", history[0]);
    start_timer();
    while (ticks < 3) __asm volatile("wfi");
    print("timer ok\n");
    for (;;) __asm volatile("wfi");
}
```

```c title="filter.c"
#include "board.h"

float smooth(float previous, float sample)
{
    return previous * 0.75f + sample * 0.25f;
}
```

```c title="startup.c"
#include "board.h"
extern uint32_t _estack, _sidata, _sdata, _edata, _sbss, _ebss;
int main(void);
void Reset_Handler(void);
void HardFault_Handler(void);

void startup(void)
{
    const uint32_t *from = &_sidata;
    for (uint32_t *to = &_sdata; to < &_edata; to++) *to = *from++;
    for (uint32_t *to = &_sbss; to < &_ebss; to++) *to = 0;
    main();
    for (;;) {}
}

void Default_Handler(void)
{
    for (;;) {}
}
void SysTick_Handler(void) __attribute__((weak, alias("Default_Handler")));
void TIMER0_Handler(void)  __attribute__((weak, alias("Default_Handler")));

void fault_report(const uint32_t *frame)            /* frame[6] is the stacked PC */
{
    print_hex("HardFault at ", frame[6]);
    for (;;) {}
}

__attribute__((section(".vectors"), used))
const void *const vectors[16 + 32] = {
    &_estack, Reset_Handler,
    [2] = Default_Handler, HardFault_Handler, Default_Handler, Default_Handler,
          Default_Handler,
    [11] = Default_Handler, [14] = Default_Handler, SysTick_Handler,
    [16 + 8] = TIMER0_Handler,
};

void print(const char *text)
{
    REG(0x40004008) = 1;                            /* UART0: enable transmit */
    while (*text) {
        while (REG(0x40004004) & 1u) {}             /* wait while the buffer is full */
        REG(0x40004000) = (unsigned char)*text++;
    }
}

void print_number(const char *label, uint32_t value)
{
    char text[12];
    char *p = &text[11];
    *p = 0;
    *--p = '\n';
    do { *--p = (char)('0' + value % 10); value /= 10; } while (value);
    print(label);
    print(p);
}

void print_hex(const char *label, uint32_t value)
{
    char text[12] = "0x00000000\n";
    for (int i = 9; i > 1; i--, value >>= 4) text[i] = "0123456789abcdef"[value & 15];
    print(label);
    print(text);
}
```

```asm title="reset.s"
    .syntax unified
    .thumb
    .text
    .global Reset_Handler
    .type Reset_Handler, %function
Reset_Handler:
    b     startup

    .global HardFault_Handler
    .type HardFault_Handler, %function
HardFault_Handler:
    mov   r0, sp
    b     fault_report
```

```text title="link.ld"
ENTRY(Reset_Handler)
MEMORY {
  FLASH (rx)  : ORIGIN = 0x00000000, LENGTH = 1M
  RAM   (rwx) : ORIGIN = 0x20000000, LENGTH = 128K
}
_estack = ORIGIN(RAM) + LENGTH(RAM);
SECTIONS {
  .vectors : { KEEP(*(.vectors)) } > FLASH
  .text    : { *(.text*) } > FLASH
  .rodata  : { *(.rodata*) . = ALIGN(4); } > FLASH
  .data    : { . = ALIGN(4); _sdata = .; *(.data*) . = ALIGN(4); _edata = .; } > RAM AT > FLASH
  _sidata  = LOADADDR(.data);
  .bss     : { . = ALIGN(4); _sbss = .; *(.bss* COMMON) . = ALIGN(4); _ebss = .; } > RAM
}
```

</details>

<details>
<summary>빌드와 실행: build.sh, run.sh, check.sh</summary>

```bash title="build.sh"
#!/bin/sh
# build.sh: one good image, and six that differ from it by one line or one option
set -e
cc() { arm-none-eabi-gcc -mthumb -Os -g -Wall -ffreestanding "-ffile-prefix-map=$PWD=." "$@"; }
m3() { cc -mcpu=cortex-m3 "$@"; }
link() { out=$1; script=$2; shift 2; m3 -nostdlib -T "$script" "$@" -lgcc -o "$out"; }

for f in main.c filter.c startup.c reset.s; do m3 -c $f -o ${f%.*}.o; done
link good.elf link.ld startup.o reset.o main.o filter.o

# 1: the script waits for a section name that the startup file does not use
sed 's/"\.vectors"/".isr_vector"/' startup.c > startup-1.c
m3 -c startup-1.c -o startup-1.o
link bad1.elf link.ld startup-1.o reset.o main.o filter.o
# 2: the assembler is not told that Reset_Handler is a function
sed '/\.type Reset_Handler/d' reset.s > reset-2.s
m3 -c reset-2.s -o reset-2.o
link bad2.elf link.ld startup.o reset-2.o main.o filter.o
# 3: the interrupt handler has another name
sed 's/TIMER0_Handler/TIMER0_IRQHandler/' main.c > main-3.c
m3 -c main-3.c -o main-3.o
link bad3.elf link.ld startup.o reset.o main-3.o filter.o
# 4: one source file was compiled for a core with an FPU
cc -mcpu=cortex-m4 -mfpu=fpv4-sp-d16 -mfloat-abi=softfp -c filter.c -o filter-4.o
link bad4.elf link.ld startup.o reset.o main.o filter-4.o
# 5: .data has no load address in flash
sed 's/ AT > FLASH//' link.ld > link-5.ld
link bad5.elf link-5.ld startup.o reset.o main.o filter.o
# 6: an initialized variable sits in a section that the script does not mention
sed 's/^uint32_t gain/__attribute__((section(".calib"))) &/' main.c > main-6.c
m3 -c main-6.c -o main-6.o
link bad6.elf link.ld startup.o reset.o main-6.o filter.o
```

```bash title="run.sh"
#!/bin/sh
# run.sh: run an image for a second; show the reset values, the UART output,
# and where the CPU is at the end
{ sleep 1; echo "info registers"; echo quit; } |
    qemu-system-arm -M mps2-an385 -display none -serial file:uart.txt -monitor stdio \
        -d int -D cpu.log -kernel "$1" > monitor.txt 2>&1
grep 'Loaded reset' cpu.log | tail -1
cat uart.txt
grep -o 'R15=[0-9a-f]*' monitor.txt | tail -1
grep -o 'XPSR=[0-9a-f]*' monitor.txt | tail -1
```

```bash title="check.sh"
#!/bin/sh
# check.sh: check every file named on the command line, show the exit status
for f in "$@"; do
    python3 elfcheck.py "$f" --flash 0:1M --ram 0x20000000:128K --cpu cortex-m3 --irq 8
    echo "exit $?"
done
```

</details>

<details>
<summary>검사기: elfcheck.py</summary>

```python title="elfcheck.py"
"""elfcheck.py: find mistakes that stop a Cortex-M image from booting, before flashing it.

exit status: 0 = every check passed, 1 = a mistake was found, 2 = could not check
"""
import argparse, struct, sys
from collections import namedtuple
from itertools import combinations

Section = namedtuple("Section", "name type flags addr offset size link info align entsize")
Segment = namedtuple("Segment", "type offset vaddr paddr filesz memsz flags align")
Symbol = namedtuple("Symbol", "name value size bind type shndx")
NOBITS, ALLOC, EXEC, WEAK, ABS = 8, 2, 4, 2, 0xfff1
# Tag_CPU_arch values that each core can run: 10 v7, 11 v6-M, 12 v6S-M, 13 v7E-M
CORES = {"cortex-m0": {11, 12}, "cortex-m0plus": {11, 12}, "cortex-m3": {10, 11, 12},
         "cortex-m4": {10, 11, 12, 13}, "cortex-m7": {10, 11, 12, 13}}

COPY = ["_sdata", "_edata", "_sidata"]

class CannotCheck(Exception):
    pass

def need(condition, message):
    if not condition:
        raise CannotCheck(message)

def cut(data, offset, size, what):
    need(offset + size <= len(data), f"{what} runs past the end of the file")
    return data[offset:offset + size]

def text_at(table, offset):
    end = table.find(b"\0", offset)
    need(offset < len(table) and end >= 0, "broken string table")
    return table[offset:end].decode("utf-8", "replace")

class Elf:
    def __init__(self, data):
        need(data[:4] == b"\x7fELF", "not an ELF file")
        need(data[4:5] == b"\1", "not a 32-bit ELF file")
        need(data[5:6] == b"\1", "not little-endian")
        head = struct.unpack("<HHIIIIIHHHHHH", cut(data, 16, 36, "ELF header"))
        kind, machine, _, _, phoff, shoff, _, _, phsize, phnum, shsize, shnum, names = head
        need(machine == 40, f"not an Arm file (e_machine {machine})")
        need(kind == 2, f"not a linked executable (e_type {kind})")
        need(phnum and phsize == 32, "no usable program headers")
        need(shoff and shnum and shsize == 40 and names < shnum, "no usable section headers")
        segments = [Segment(*struct.unpack("<8I", cut(data, phoff + 32 * i, 32, "program header")))
                    for i in range(phnum)]
        raw = [struct.unpack("<10I", cut(data, shoff + 40 * i, 40, "section header"))
               for i in range(shnum)]
        self.bytes = [b"" if r[1] == NOBITS else cut(data, r[4], r[5], f"section {i}")
                      for i, r in enumerate(raw)]
        self.sections = [Section(text_at(self.bytes[names], r[0]), *r[1:]) for r in raw]
        self.loads = [s for s in segments if s.type == 1 and s.memsz]
        for s in self.loads:
            need(s.filesz <= s.memsz, "segment is larger in the file than in memory")
            cut(data, s.offset, s.filesz, "segment")
        self.data = data
        tables = [i for i, s in enumerate(self.sections) if s.type == 2]
        need(len(tables) == 1, "no symbol table (stripped?)")
        table = self.sections[tables[0]]
        need(table.entsize == 16 and table.size % 16 == 0 and table.link < shnum,
             "broken symbol table")
        rows = struct.iter_unpack("<IIIBBH", self.bytes[tables[0]])
        self.symbols = [Symbol(text_at(self.bytes[table.link], name), value, size,
                               info >> 4, info & 15, index)
                        for name, value, size, info, _, index in rows]

    def symbol(self, name, hint=""):
        found = [s for s in self.symbols if s.name == name and s.shndx]
        need(len(found) == 1, f"{len(found)} symbols named {name}{hint}")
        return found[0]

    def load_address(self, section):
        for s in self.loads:
            skip = section.offset - s.offset
            if 0 <= skip <= s.filesz - section.size and section.addr - s.vaddr == skip:
                return s.paddr + skip
        raise CannotCheck(f"section {section.name} is in no LOAD segment")

    def stored_at(self, address, size):
        for s in self.loads:
            if s.paddr <= address and address + size <= s.paddr + s.filesz:
                return self.data[s.offset + address - s.paddr:][:size]
        return None

def build_attributes(elf):
    found = [b for s, b in zip(elf.sections, elf.bytes) if s.name == ".ARM.attributes"]
    need(len(found) == 1 and found[0][:1] == b"A", "no .ARM.attributes section")
    data, at, tags = found[0], 1, {}
    def number():
        nonlocal at
        value = shift = 0
        while True:
            byte = cut(data, at, 1, "attribute")[0]
            at += 1
            value |= (byte & 127) << shift
            shift += 7
            if byte < 128:
                return value
    while at < len(data):
        end = at + struct.unpack("<I", cut(data, at, 4, "attribute"))[0]
        vendor = text_at(data, at + 4)
        need(at + 5 + len(vendor) <= end <= len(data), "broken .ARM.attributes")
        at += 5 + len(vendor)
        if vendor == "aeabi":
            start = at
            need(number() == 1, "attributes that do not cover the whole file")
            need(start + struct.unpack("<I", cut(data, at, 4, "attribute"))[0] == end,
                 "attributes that do not cover the whole file")
            at += 4
            while at < end:
                tag = number()
                if tag not in (4, 5) and (tag <= 32 or tag % 2 == 0):
                    tags[tag] = number()
                if tag in (4, 5, 32) or (tag > 32 and tag % 2):
                    at += len(text_at(data, at).encode()) + 1
        need(at <= end, "broken .ARM.attributes")
        at = end
    need(6 in tags, "no Tag_CPU_arch")
    return tags

def inside(address, size, area):
    return area[0] <= address and address + size <= area[1]

def check(elf, args):
    bad, flash = [], args.flash
    in_ram = lambda address, size: any(inside(address, size, ram) for ram in args.ram)
    for s in elf.loads:                                     # where each segment goes
        if s.filesz and not inside(s.paddr, s.filesz, flash):
            bad.append(f"load address 0x{s.paddr:08x} ({s.filesz} bytes) is not in flash")
        if not in_ram(s.vaddr, s.memsz) and not (
                inside(s.vaddr, s.memsz, flash) and s.vaddr == s.paddr):
            bad.append(f"run address 0x{s.vaddr:08x} ({s.memsz} bytes) is in neither RAM nor flash")
    for a, b in combinations([s for s in elf.loads if s.filesz], 2):
        if a.paddr < b.paddr + b.filesz and b.paddr < a.paddr + a.filesz:
            bad.append(f"two segments are both stored at 0x{max(a.paddr, b.paddr):08x}")

    table = elf.symbol(args.table, " (removed by --gc-sections? other name? use --table)")
    size = table.size
    if not size and table.shndx < len(elf.sections):        # .size was written before the label
        home = elf.sections[table.shndx]
        size = home.addr + home.size - table.value
    need(size >= 64 and size % 4 == 0, f"size of {table.name} is {size}")
    stored = elf.stored_at(flash[0], size)
    if table.value != flash[0] or stored is None:
        bad.append(f"vector table {table.name} is at 0x{table.value:08x}, not 0x{flash[0]:08x}")
    else:
        words = struct.unpack(f"<{size // 4}I", stored)
        if words[0] % 8 or not in_ram(words[0] - 8, 8):
            bad.append(f"initial stack pointer 0x{words[0]:08x} is not usable")
        code = [(s.addr, s.addr + s.size) for s in elf.sections
                if s.flags & EXEC and s.flags & ALLOC]
        for n, word in enumerate(words[1:], 1):
            names = [s for s in elf.symbols if s.name and s.shndx and s.type in (0, 2)
                     and s.value & ~1 == word & ~1 and not s.name.startswith("$")]
            shown = [s.name for s in names[:3]] + (["..."] if len(names) > 3 else [])
            label = f"vector {n} = 0x{word:08x} ({', '.join(shown) or 'no symbol'})"
            needed = n in (1, 2, 3) or n - 16 in args.irq
            if word == 0:
                if needed:
                    bad.append(f"vector {n} is empty")
            elif not needed and any(s.shndx == ABS and s.value == word for s in names) and not any(
                    inside(word & ~1, 2, area) for area in code):
                continue                                    # a constant, not a handler
            elif not word & 1:
                bad.append(f"{label} has no Thumb bit")
            elif not names or not any(inside(word & ~1, 2, area) for area in code):
                bad.append(f"{label} does not point to a function")
            elif n == 1 and args.reset not in [s.name for s in names]:
                bad.append(f"{label} is not {args.reset}")
            elif n - 16 in args.irq and any(
                    s.bind == WEAK or s.name == args.default for s in names):
                bad.append(f"{label} is still the default handler")
        for irq in args.irq:
            if 16 + irq >= len(words):
                bad.append(f"vector table ends before IRQ {irq}")

    copies = [[elf.symbol(name).value for name in names] for names in args.copy or [COPY]]
    for s in elf.sections:                                  # what startup has to copy
        if not s.flags & ALLOC or s.type == NOBITS or not s.size:
            continue
        stored = elf.load_address(s)
        if in_ram(s.addr, 1):
            home = [c for c in copies if inside(s.addr, s.size, (c[0], c[1]))]
            if not home:
                bad.append(f"{s.name} ({s.size} bytes at 0x{s.addr:08x}) is outside the area "
                           "that startup copies")
            elif stored - home[0][2] != s.addr - home[0][0]:
                bad.append(f"{s.name} is not stored where startup copies it from")
    if "m0" in args.cpu and any(c[0] != c[1] and c[2] % 4 for c in copies):
        bad.append("startup copies from an address that is not a multiple of 4")

    tags = build_attributes(elf)                            # what the code was built for
    if tags[6] not in CORES[args.cpu] or (tags[6] == 10 and tags.get(7) != ord("M")):
        bad.append(f"code was built for another core (Tag_CPU_arch {tags[6]})")
    if tags.get(10, 0) and not args.fpu:
        bad.append(f"code was built for an FPU (Tag_FP_arch {tags[10]})")
    return bad

def area(text):
    start, size = text.split(":")
    unit = {"K": 1024, "M": 1024 ** 2}.get(size[-1:].upper(), 1)
    start = int(start, 0)
    return start, start + int(size[:-1] if unit > 1 else size, 0) * unit

def main():
    p = argparse.ArgumentParser()
    p.add_argument("elf")
    p.add_argument("--flash", type=area, required=True, metavar="START:SIZE")
    p.add_argument("--ram", type=area, required=True, action="append", metavar="START:SIZE")
    p.add_argument("--cpu", choices=CORES, required=True)
    p.add_argument("--fpu", action="store_true", help="the chip has an FPU and startup enables it")
    p.add_argument("--irq", type=int, action="append", default=[], metavar="N",
                   help="this interrupt must not have the default handler")
    p.add_argument("--table", default="vectors")
    p.add_argument("--reset", default="Reset_Handler")
    p.add_argument("--default", default="Default_Handler")
    p.add_argument("--copy", nargs=3, action="append", metavar=("START", "END", "LOAD"),
                   help=f"symbols of one area that startup copies (default: {' '.join(COPY)})")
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

</details>

## 정리

| 증상 | 명령 | 정상일 때 |
|---|---|---|
| 아무 출력 없이 멈춤 | `readelf -S` | 벡터 테이블의 `Addr`가 플래시의 첫 주소이고 `Size`가 0이 아님 |
| 첫 명령에서 HardFault | `readelf -s` | 핸들러가 `FUNC`이고 `Value`가 홀수 |
| 인터럽트를 켜면 멈춤 | `nm` | 핸들러가 `W`가 아니라 `T` |
| 실수 계산에서 HardFault | `readelf -A` | `Tag_CPU_arch`와 `Tag_FP_arch`가 칩과 일치 |
| 초기값이 모두 틀림 | `readelf -l` | 저장할 내용이 있는 `LOAD`의 `PhysAddr`가 플래시 안 |
| 변수 몇 개만 초기값이 틀림 | `readelf -S`, `nm` | RAM의 `PROGBITS` 섹션이 `_sdata`와 `_edata` 사이 |

처음 질문의 답은 **이 여섯 가지는 알 수 있다**입니다. 링커는 이름이 모두 풀렸는지와 파일끼리 약속이 맞는지만 보고, 그 결과를 칩이 읽을 수 있는지는 보지 않습니다. 그 답은 ELF의 표에 남아 있으므로 플래시에 쓰기 전에 검사할 수 있습니다. 클록 설정이나 스택 크기처럼 ELF에 없는 것은 보드에서 확인합니다.

다음 편은 **링커 스크립트 기초**입니다. 이 글에서 결과로만 본 주소를 `MEMORY`와 `SECTIONS`로 직접 정합니다.

## 근거 자료

- ELF gABI 4.3 초안: [섹션](https://gabi.xinuos.com/elf/03-sheader.html)(`SHT_NOBITS`), [심벌 테이블](https://gabi.xinuos.com/elf/05-symtab.html)(약한 심벌의 우선순위), [program header](https://gabi.xinuos.com/elf/07-pheader.html)(`p_paddr`)
- Arm ABI 2026Q3: [ELF for the Arm Architecture](https://github.com/ARM-software/abi-aa/blob/2026Q3/aaelf32/aaelf32.rst)(`e_flags`의 float ABI, Thumb 심벌의 값, `R_ARM_ABS32`의 계산식, REL과 RELA), [Addenda](https://github.com/ARM-software/abi-aa/blob/2026Q3/addenda32/addenda32.rst)(빌드 속성의 번호와 값)
- STM32F4의 예(cmsis_device_f4 v2.6.9): [`stm32f407xx.h`](https://github.com/STMicroelectronics/cmsis_device_f4/blob/v2.6.9/Include/stm32f407xx.h)(`USART1_IRQn = 37`, `SysTick_IRQn = -1`, `PendSV_IRQn = -2`, `SVCall_IRQn = -5`), [`startup_stm32f407xx.s`](https://github.com/STMicroelectronics/cmsis_device_f4/blob/v2.6.9/Source/Templates/gcc/startup_stm32f407xx.s)(`g_pfnVectors`)
- GNU binutils 매뉴얼: ld의 [Orphan Sections](https://sourceware.org/binutils/docs/ld/Orphan-Sections.html)와 [Output Section LMA](https://sourceware.org/binutils/docs/ld/Output-Section-LMA.html), [objcopy](https://sourceware.org/binutils/docs/binutils/objcopy.html)(`binary` 출력의 시작 주소)
- ARMv7-M Architecture Reference Manual(DDI 0403E.b) B1.5.3, B1.5.5: 벡터 테이블의 구성과 리셋 때 읽는 두 칸
- QEMU v11.2.0: [`elf_ops.h.inc`](https://gitlab.com/qemu-project/qemu/-/blob/v11.2.0/include/hw/elf_ops.h.inc#L519)(세그먼트를 `PhysAddr`에 올림), [`target/arm/cpu.c`](https://gitlab.com/qemu-project/qemu/-/blob/v11.2.0/target/arm/cpu.c#L559-L584)(리셋 때 벡터 테이블의 두 칸을 읽음)

## 관련 항목

- [3-02: 컴파일 4단계](/blog/embedded/modern-recipes/part3-02-compile-pipeline) — `.c`가 `.o`를 거쳐 `.elf`가 되는 과정과 각 단계의 도구
- [3-04: 링커 스크립트 기초](/blog/embedded/modern-recipes/part3-04-linker-script-basics) — 섹션의 주소를 정하는 문법, `KEEP`과 고아 섹션 경고
- [3-06: 스타트업 코드 분석](/blog/embedded/modern-recipes/part3-06-startup-code) — `.data` 복사와 `.bss` 초기화, FPU를 켜는 코드
- [3-10: 맵 파일 분석](/blog/embedded/modern-recipes/part3-10-map-file-analysis) — ELF에 남지 않는 정보, 곧 어느 파일의 섹션이 왜 들어왔는지
- [Embedded Debugging 5장: ELF와 MAP 파일 분석](/blog/tools/debugging/embedded/chapter05-elf-map) — RAM이 모자랄 때의 링크 오류와 디버그 정보를 따로 떼어 보관하는 방법
- [DWARF and ELF Internals 1장: ELF 포맷 분해](/blog/tools/debugging/dwarf-elf/chapter01-elf-overview) — 각 표의 필드를 구조체로 하나씩 읽고 싶을 때
