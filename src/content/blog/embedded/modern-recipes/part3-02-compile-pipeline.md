---
title: "C 컴파일 4단계 — Preprocess·Compile·Assemble·Link 추적"
slug: "embedded/modern-recipes/part3-02-compile-pipeline"
date: 2026-04-12T09:24:00
description: "경고 없이 빌드된 타이머 설정값이 틀렸습니다. .i, .s, .o를 차례로 열어 어느 단계에서 틀어졌는지 찾고, 오류 메시지의 모양만 보고 전처리·컴파일·어셈블·링크를 가르는 법을 정리합니다."
series: "Modern Embedded Recipes"
seriesOrder: 24
tags: [recipes, toolchain, compile]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **"빌드 명령 하나는 네 단계입니다. 오류 메시지의 모양을 보면 멈춘 단계를 알 수 있고, 오류가 없으면 중간 파일을 차례로 열어 틀어진 단계를 찾습니다."**

## 어떤 상황에서 쓰나

타이머를 1 MHz로 돌리려고 분주값을 계산하는 함수를 썼습니다. 시스템 클럭 16 MHz를 16으로 나누니 레지스터에 넣을 값은 15여야 합니다. `-Wall -Wextra`를 켜고 빌드해도 경고 하나 없습니다. 그런데 이 함수가 돌려준 값은 `0xFFFFFFFF`입니다.

소스를 아무리 읽어도 식은 맞아 보입니다. 이럴 때 필요한 것은 소스가 아니라 **컴파일러가 실제로 본 것**입니다. `arm-none-eabi-gcc`는 한 번에 끝나는 것 같지만 안에서는 네 단계를 거치고, 단계마다 파일을 하나씩 남길 수 있습니다. 그 파일을 차례로 열면 어디까지 맞고 어디서부터 틀렸는지 보입니다.

도구는 Arm GNU Toolchain 14.2.Rel1(GCC 14.2.1, GNU ld 2.43.1)입니다. 옵션은 따로 적지 않으면 `-mcpu=cortex-m4 -mthumb -O2 -Wall -Wextra`이고, 명령을 짧게 쓰려고 셸 함수로 묶었습니다. 출력의 긴 경로는 줄였습니다.

```bash
agcc() { arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -O2 -Wall -Wextra "$@"; }
```

## 핵심 개념

![timer.c가 전처리로 timer.i, 컴파일로 timer.s, 어셈블로 timer.o, 링크로 app.elf가 되는 순서. 각 화살표 아래에 그 단계에서 멈췄을 때 나오는 오류 메시지의 모양이 있다](/images/blog/modern-recipes/diagrams/part3-02-four-stages.svg)

위쪽은 파일이 바뀌어 가는 순서이고, 아래쪽은 그 단계에서 멈췄을 때 보이는 메시지의 모양입니다.

| 단계 | 하는 일 | 여기까지만 하는 옵션 | 결과에서 볼 것 |
| --- | --- | --- | --- |
| 전처리(preprocess) | `#include`를 붙여 넣고 매크로를 글자로 바꿈 | `-E` | `.i`: 매크로가 펼쳐진 식, 실제로 쓰인 타입 |
| 컴파일(compile) | C를 어셈블리로 번역하고 최적화 | `-S` | `.s`: 계산된 상수, 사라진 함수 |
| 어셈블(assemble) | 어셈블리를 기계어로 바꿈 | `-c` | `.o`: 있는 이름과 아직 없는 이름 |
| 링크(link) | `.o`와 라이브러리를 합치고 주소를 정함 | 없음 | `.elf`: 최종 주소와 남은 함수 |

`arm-none-eabi-gcc` 자신은 이 일을 하지 않습니다. 옵션을 정리해 다른 프로그램을 차례로 부르는 드라이버(driver)입니다. `-v`를 붙이면 부르는 명령이 그대로 보입니다.

```text
$ agcc -v -c timer.c
 .../cc1 -quiet -v -imultilib thumb/v7e-m/nofp ... timer.c ... -mcpu=cortex-m4 -mthumb -mfloat-abi=soft ... -march=armv7e-m -O2 ... -o /var/.../ccttbSkv.s
 .../as -v -march=armv7e-m -mfloat-abi=soft -meabi=5 -o timer.o /var/.../ccttbSkv.s
```

`cc1`이 전처리와 컴파일을 한꺼번에 하고, `as`가 임시 `.s` 파일을 읽어 `.o`를 만듭니다. 링크까지 하면 `collect2`가 한 줄 더 나옵니다. 링커 `ld`를 대신 불러 주는 GCC의 작은 프로그램으로, 링크 오류 끝에 이 이름이 나오는 이유입니다.

적지 않은 옵션이 붙은 것도 보입니다. `-mfloat-abi=soft`는 이 툴체인의 기본값이고, 라이브러리 폴더 `thumb/v7e-m/nofp`는 `-mcpu`와 이 값을 보고 드라이버가 골랐습니다. FPU를 켰다고 생각했는데 여기에 `soft`가 보이면 `-mfloat-abi`가 빠졌거나 전달되지 않은 것입니다. `-mfpu=fpv4-sp-d16`만 적어서는 `soft` 그대로이고, `-mfloat-abi=hard`나 `softfp`를 함께 적어야 합니다. 이 폴더 이름의 뜻은 [3-01](/blog/embedded/modern-recipes/part3-01-cross-compiler)에서 다룹니다.

## 코드 / 실제 사용 예

### 오류가 없는데 값이 틀렸다

문제의 코드입니다.

```c title="clock.h"
#define SYSCLK_HZ 16000000
#define TIMER_HZ  SYSCLK_HZ / 16   /* the timer should count at 1 MHz */
```

```c title="timer.c"
#include <stdint.h>
#include "clock.h"

/* The timer runs at SYSCLK / (prescaler + 1). */
uint32_t timer_prescaler(void) {
    return SYSCLK_HZ / TIMER_HZ - 1;
}
```

`-save-temps`를 붙이면 평소에 지우는 중간 파일이 남습니다.

```text
$ agcc -save-temps -c timer.c
$ ls timer.*
timer.c  timer.i  timer.o  timer.s
```

가운데부터 엽니다. 어셈블리에서 이미 틀렸다면 뒤쪽 단계인 어셈블과 링크는 볼 필요가 없습니다.

```text
$ grep -A5 '^timer_prescaler:' timer.s
timer_prescaler:
	@ args = 0, pretend = 0, frame = 0
	@ frame_needed = 0, uses_anonymous_args = 0
	@ link register save eliminated.
	mov	r0, #-1
	bx	lr
```

컴파일러가 계산을 미리 끝내고 -1을 돌려줍니다. 부호 없는 32비트로 읽으면 `0xFFFFFFFF`, 처음에 본 값입니다. 틀어진 곳은 여기거나 그 앞입니다. 한 단계 앞을 엽니다.

```text
$ tail -3 timer.i
uint32_t timer_prescaler(void) {
    return 16000000 / 16000000 / 16 - 1;
}
```

컴파일러가 받은 식은 `16000000 / 16000000 / 16 - 1`입니다. 나눗셈은 왼쪽부터 하므로 1을 16으로 나눠 0이 되고, 1을 빼서 -1이 됩니다. 컴파일러는 받은 식을 옳게 계산했습니다. 매크로가 값이 아니라 **글자**를 바꿔 넣는다는 점을 놓친 것이 원인입니다. 문법이 맞는 식이라 경고도 없었습니다.

매크로를 괄호로 묶고 같은 두 곳을 다시 봅니다.

```c title="clock.h"
#define SYSCLK_HZ 16000000
#define TIMER_HZ  (SYSCLK_HZ / 16)   /* the timer should count at 1 MHz */
```

```text
$ agcc -save-temps -c timer.c
$ tail -3 timer.i
uint32_t timer_prescaler(void) {
    return 16000000 / (16000000 / 16) - 1;
}
$ arm-none-eabi-objdump -d timer.o --disassemble=timer_prescaler | tail -2
   0:	200f      	movs	r0, #15
   2:	4770      	bx	lr
```

기계어가 15를 돌려줍니다. 여기까지 맞는데 보드의 값이 그대로라면 `.elf`에도 같은 명령을 써서 확인합니다. 헤더만 고쳤을 때 `.o`가 다시 만들어지지 않는 Makefile이면 옛 값이 남습니다. 그 설정은 [3-11](/blog/embedded/modern-recipes/part3-11-make-cmake-cross)에서 다룹니다.

`.elf`까지 맞는데 레지스터 값만 틀리다면 빌드 문제가 아닙니다. 주변장치 클럭이 켜졌는지, 다른 코드가 덮어쓰는지처럼 실행할 때의 원인을 찾습니다.

### 다른 헤더를 읽고 있었다

`.i`의 식이 소스와 전혀 다르면 엉뚱한 헤더를 읽은 것일 수 있습니다. 이름이 같은 `clock.h`가 `vendor/`와 `app/`에 하나씩 있고, `timer.c`는 `src/`에 있는 경우입니다. `-H`는 읽은 헤더의 경로를 순서대로 보여 줍니다. 점의 개수는 몇 겹 안에서 불렸는지를 뜻합니다.

```text
$ agcc -Ivendor -Iapp -H -c src/timer.c 2>&1 | grep '^\. '
. .../14.2.1/include/stdint.h
. vendor/clock.h
```

`-I`는 앞에 적은 것이 먼저입니다. `"clock.h"`는 소스 파일이 있는 폴더를 먼저 찾고, 없으면 `-I` 순서로 찾습니다. `app/`의 것을 고쳤는데 아무 변화가 없다면 이 줄부터 확인합니다.

값이 어디서 정의됐는지까지 보려면 `-E -dD`로 정의 줄을 함께 남깁니다.

```text
$ agcc -Ivendor -Iapp -E -dD src/timer.c | grep -B1 'define SYSCLK_HZ'
# 1 "vendor/clock.h" 1
#define SYSCLK_HZ 8000000
```

### 메시지가 나왔다면 모양으로 가른다

이번에는 빌드가 멈추는 경우입니다. 네 단계에서 하나씩 일부러 멈춰 보았습니다.

**전처리.** 헤더를 찾지 못했습니다. 소스 줄 번호와 함께 `fatal error`가 나오고 `compilation terminated.`로 끝납니다.

```text
e1.c:1:10: fatal error: pins.h: No such file or directory
```

C 코드가 아니라 `-I` 경로를 봅니다.

**컴파일.** 함수 이름을 `dely_ms`로 잘못 썼습니다. 파일, 줄, 칸이 나오고 소문자 `error:`가 붙습니다.

```text
e2.c:2:5: error: implicit declaration of function 'dely_ms' [-Wimplicit-function-declaration]
```

GCC 14부터 이 오타는 여기서 멈춥니다. 그 전 버전의 기본 설정에서는 경고만 내고 지나갔습니다. GCC 14에서도 `-std=gnu89`로 컴파일하면 `-Wall`을 켰을 때만 경고가 나옵니다. 켜지 않으면 아무 말도 없습니다. 어느 쪽이든 `-c`는 성공하고, 같은 오타가 두 단계 뒤인 링크에서 ``undefined reference to `dely_ms'``로 나타납니다. 그래서 링크 오류를 만나면 위쪽에 지나간 경고부터 읽고, 경고가 없으면 `-Wall`을 켜고 다시 빌드합니다.

이 모양이라고 모두 컴파일 단계는 아닙니다. 헤더의 `#error`도 `파일:줄:칸: error:`로 나옵니다. 두 단계를 모두 `cc1`이 맡기 때문입니다. 헷갈리면 `-E`만 돌려 봅니다. 거기서도 멈추면 전처리 문제입니다.

**어셈블.** Cortex-M4용 코드를 Cortex-M0로 옮겼습니다. 안에 `clz` 명령을 직접 쓴 곳이 있습니다.

```c title="clz.c"
unsigned highest_bit(unsigned x) {
    unsigned n;
    __asm ("clz %0, %1" : "=r" (n) : "r" (x));
    return 31 - n;
}
```

```text
$ arm-none-eabi-gcc -mcpu=cortex-m0 -mthumb -O2 -c clz.c
/var/.../ccNgymKf.s: Assembler messages:
/var/.../ccNgymKf.s:28: Error: selected processor does not support `clz r3,r0' in Thumb mode
```

`Assembler messages:`와 대문자 `Error:`가 `as`의 표시입니다. 컴파일러는 `__asm` 안의 글자를 해석하지 않고 그대로 넘기므로 `-S`와 `-fsyntax-only`는 성공합니다. 28번 줄은 `clz.c`가 아니라 이미 지워진 임시 파일의 줄입니다. `-save-temps`로 남기면 원래 자리를 찾을 수 있습니다.

```text
$ arm-none-eabi-gcc -mcpu=cortex-m0 -mthumb -O2 -save-temps -c clz.c
...
$ sed -n '27,28p' clz.s
@ 3 "clz.c" 1
	clz r3, r0
```

바로 위의 `@ 3 "clz.c"`가 소스의 3번 줄이라는 표시입니다. Cortex-M0에는 이 명령이 없으니, `__builtin_clz()`를 써서 컴파일러에게 코어에 맞는 방법을 맡깁니다.

**링크.** `delay_ms()`의 선언은 있는데 몸통이 없습니다. `undefined reference`와 `collect2: error: ld returned 1 exit status`가 나옵니다.

```text
ld: e4.o: in function `main':
e4.c:(.text.startup+0x6): undefined reference to `delay_ms'
collect2: error: ld returned 1 exit status
```

`e4.c`라고 적혀 있지만 그 파일의 문법 문제는 아닙니다. 이름을 채워 줄 파일이 없다는 뜻입니다.

### 링크 오류는 `nm`으로 좁힌다

`.o`는 자기가 가진 이름과 남에게 기대하는 이름의 목록을 갖고 있습니다. `nm`으로 봅니다. `T`는 여기에 있는 함수, `U`는 다른 파일에서 와야 하는 이름입니다.

```c title="e4.c"
void delay_ms(unsigned ms);
int main(void) {
    delay_ms(500);
    for (;;) {}
}
```

```c title="delay.c"
void delay_ms(unsigned ms) {
    for (volatile unsigned i = 0; i < ms * 1000; i++) {}
}
```

```text
$ agcc -c e4.c
$ arm-none-eabi-nm e4.o
         U delay_ms
00000000 T main
```

이제 `delay_ms`가 `T`로 있는 파일을 링크 명령에 넣었는지 확인하면 됩니다. 그런데 넣었는데도 같은 오류가 나는 경우가 있습니다. `delay.o`를 라이브러리로 묶어 순서만 바꿔 보았습니다. `-nostdlib` 뒤의 옵션은 보드용 링커 스크립트 없이 시험하려고 시작 이름과 주소를 준 것입니다.

```text
$ agcc -c delay.c && arm-none-eabi-ar rcs libdelay.a delay.o
$ agcc -nostdlib -Wl,-e,main -Wl,-Ttext=0x08000000 -L. -ldelay e4.o -o app.elf
ld: e4.o: in function `main':
e4.c:(.text.startup+0x6): undefined reference to `delay_ms'
$ agcc -nostdlib -Wl,-e,main -Wl,-Ttext=0x08000000 e4.o -L. -ldelay -o app.elf
$ arm-none-eabi-nm app.elf | grep -E 'main|delay'
0800000c T delay_ms
08000000 T main
```

링커는 적힌 순서대로 읽습니다. 라이브러리에서는 **그때까지 필요하다고 알려진** 것만 꺼냅니다. `-ldelay`가 앞에 있으면 아직 아무도 `delay_ms`를 찾지 않아서 그냥 지나갑니다. 라이브러리는 그것을 쓰는 `.o` 뒤에 적습니다. 라이브러리에서 무엇이 왜 꺼내졌는지는 링커가 쓰는 map 파일에 남고, 읽는 법은 [3-10](/blog/embedded/modern-recipes/part3-10-map-file-analysis)에 있습니다.

링크 오류의 나머지는 문구가 원인을 말해 줍니다.

| 메시지 | 원인 | 할 일 |
| --- | --- | --- |
| ``undefined reference to `delay_ms'`` | 파일이 빠졌거나, 순서가 앞이거나, 이름이 다름 | `nm`으로 `T`가 있는 파일을 찾고 명령의 순서 확인 |
| ``undefined reference to `delay_ms(unsigned int)'`` | C++ 코드가 C 함수를 부름. 괄호 안에 타입이 보임 | 선언을 `extern "C"`로 감쌈 |
| ``multiple definition of `g_count'`` | 변수나 함수의 몸통이 헤더에 있어 여러 `.o`에 생김 | 헤더에는 `extern` 선언만, 몸통은 `.c` 하나에 |
| `cannot find -ldelay` | `libdelay.a`가 있는 폴더를 모름 | `-L폴더` 추가 |
| ``undefined reference to `main'``와 `_exit` | `.o`만 만들 생각이었는데 `-c`를 빠뜨려 링크까지 감 | `-c` 추가 |

마지막 줄의 `_exit`는 `-c`를 제대로 쓰는 프로젝트에서도 나올 수 있습니다. C 라이브러리가 기대하는 함수로, 채우는 방법은 [3-07](/blog/embedded/modern-recipes/part3-07-c-runtime)에 있습니다. 메모리가 모자란다는 `will not fit in region`은 [3-08](/blog/embedded/modern-recipes/part3-08-memory-layout)에서 다룹니다.

### `.s`에 함수가 없다

최적화를 확인하려고 `.s`를 열었는데 함수 이름이 보이지 않을 때가 있습니다.

```c title="area.c"
static int square(int x) { return x * x; }
int area(int side) { return square(side); }
```

```text
$ agcc -S area.c && grep ':$' area.s
area:
$ agcc -c -fopt-info-inline area.c
area.c:2:29: optimized:  Inlining square/0 into area/1.
```

`square()`의 내용이 부른 곳으로 들어갔고, `static`이라 다른 파일이 부를 일도 없어 몸통이 지워졌습니다. 이를 인라인(inline)이라고 합니다. `-fopt-info-inline`이 그 결정을 말로 알려 줍니다. 코드가 없어진 것이 아니므로 `area:` 안을 봅니다. `-O0`으로 빌드하면 `square:`가 따로 남습니다. 최적화 수준에 따른 차이는 [3-09](/blog/embedded/modern-recipes/part3-09-compiler-optimization)에서 이어집니다.

## 측정 / 비교

증상에서 시작해 무엇을 열지 고르는 표입니다.

| 보이는 것 | 단계 | 다음에 할 일 |
| --- | --- | --- |
| `fatal error: ... No such file or directory` | 전처리 | `-I` 경로, `-H` |
| `파일.c:줄:칸: error:` | 대개 컴파일, `#error`는 전처리 | 그 줄. 매크로가 있으면 `-E`로 펼쳐 봄 |
| `Assembler messages:`, `Error:` | 어셈블 | `-save-temps` 후 `.s`의 그 줄. `-mcpu` 확인 |
| `undefined reference`, `ld returned 1` | 링크 | `nm`, 명령에 적은 순서 |
| 오류 없음, 값이 틀림 | 아직 모름 | `.s`를 먼저 열고, 틀렸으면 `.i`로, 맞으면 `.elf`로 |

단계를 가를 때 쓰는 옵션을 모았습니다.

| 옵션 | 하는 일 |
| --- | --- |
| `-save-temps=obj` | `.i`와 `.s`를 `-o`로 지정한 폴더에 남김 |
| `-E -dM` | 정의된 매크로를 모두 나열. `grep`과 함께 사용 |
| `-H` | 읽은 헤더의 경로 |
| `-fsyntax-only` | 문법과 타입만 검사하고 파일을 만들지 않음 |
| `-v` | 단계마다 부르는 명령. `-###`은 실행하지 않고 보여 주기만 함 |

## 자주 보는 함정

> ⚠️ LTO를 켜면 단계의 경계가 옮겨 갑니다

LTO(Link-Time Optimization)는 명령어를 만드는 일을 링크할 때로 미룹니다. 문법과 타입 오류는 여전히 `-c`에서 나오고, 명령어를 만들어 봐야 드러나는 오류만 링크로 옮겨 갑니다. 앞의 `clz.c`를 Cortex-M0용으로 `-flto`를 붙여 컴파일하면 `-c`가 성공합니다. 오류는 링크할 때 나오고, 마지막 줄만 보면 `collect2: error`라 링크 문제처럼 보입니다. 그 위의 `Assembler messages:`가 진짜 원인입니다. `.s`를 열어도 명령 대신 `.gnu.lto_`로 시작하는 데이터가 있습니다. 단계를 추적할 때는 `-fno-lto`로 끄고, LTO 최적화 때문에 생긴 문제라면 `.elf`를 봅니다.

> ⚠️ 어셈블리 파일의 확장자 `.s`와 `.S`는 다릅니다

대문자 `.S`만 전처리를 거칩니다. `#define VAL 5`가 있는 파일을 `.s`로 저장하면 `as`가 `VAL`을 모르는 이름으로 보고 ``Error: undefined symbol VAL used as an immediate value``로 멈춥니다. 같은 내용을 `.S`로 저장하면 통과합니다.

> ⚠️ `uint32_t`를 `%u`로 찍으면 경고가 납니다

이 도구의 `.i`를 보면 `uint32_t`는 `long unsigned int`입니다. 크기는 `unsigned int`와 같은 32비트지만 C에서는 다른 타입이라 `-Wall`이 경고합니다. `<inttypes.h>`의 `PRIu32`를 씁니다. 타입 이름의 정체가 궁금할 때도 `.i`가 답을 줍니다.

> ⚠️ 첫 오류부터 읽습니다

타입 이름 하나를 잘못 쓰면 그 타입을 쓰는 줄마다 오류가 따라 나옵니다. 여러 파일을 동시에 빌드하면 순서도 섞입니다. `make -j1`로 다시 돌려 맨 위의 오류부터 고칩니다.

## 정리

- 메시지의 모양이 단계를 알려 줍니다. `fatal error`의 헤더 이름, `파일:줄:칸: error:`, `Assembler messages:`, `undefined reference`가 각각의 표시입니다.
- 오류 없이 값만 틀리면 `.s`부터 엽니다. 거기서 틀렸으면 `.i`로 거슬러 가고, 맞으면 `.elf`로 내려갑니다.
- 매크로는 글자를 바꿔 넣습니다. 식을 담은 매크로는 괄호로 묶습니다.
- 라이브러리는 그것을 쓰는 `.o` 뒤에 적습니다.
- LTO를 켠 빌드에서도 문법과 타입 오류는 `-c`에서 나옵니다. 어셈블 오류는 링크할 때 나옵니다.

다음 편 [3-03: ELF 파일 구조](/blog/embedded/modern-recipes/part3-03-elf-format)에서는 마지막 결과물인 `.elf`를 엽니다. 이번에 `nm`으로 본 이름과 주소가 그 안에 어떻게 들어 있는지, 보드가 멈췄을 때 무엇을 확인하는지 봅니다.

## 근거 자료

- [GCC 14.2: Overall Options](https://gcc.gnu.org/onlinedocs/gcc-14.2.0/gcc/Overall-Options.html) — `-E`, `-S`, `-c`, `-v`와 `.s`·`.S`의 구분
- [GCC 14.2: Developer Options](https://gcc.gnu.org/onlinedocs/gcc-14.2.0/gcc/Developer-Options.html) — `-save-temps`, `-fopt-info`
- [GCC 14.2: Link Options](https://gcc.gnu.org/onlinedocs/gcc-14.2.0/gcc/Link-Options.html) — `-l`을 적는 위치
- [Porting to GCC 14](https://gcc.gnu.org/gcc-14/porting_to.html) — 선언하지 않은 함수 호출이 오류가 된 변경

## 관련 항목

- [3-01: 크로스 컴파일러](/blog/embedded/modern-recipes/part3-01-cross-compiler) — 드라이버가 고르는 라이브러리 폴더와 도구의 구성
- [3-03: ELF 파일 구조](/blog/embedded/modern-recipes/part3-03-elf-format) — 링크가 끝난 파일에서 주소와 섹션 확인하기
- [3-04: 링커 스크립트 기초](/blog/embedded/modern-recipes/part3-04-linker-script-basics) — 이 글에서 미룬, 보드에 맞는 주소 정하기
- [3-09: 컴파일러 최적화](/blog/embedded/modern-recipes/part3-09-compiler-optimization) — `.s`가 `-O` 수준마다 달라지는 이유
- [Embedded C++ for Real Systems: 컴파일러 플래그](/blog/embedded/embedded-cpp/part1-02-compiler-flags) — 단계마다 어떤 경고와 옵션을 켤지
