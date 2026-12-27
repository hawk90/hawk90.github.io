---
title: "C 런타임 crt0 분석 — Stack·BSS Zero·Data Copy·atexit"
slug: "embedded/modern-recipes/part3-07-c-runtime"
date: 2026-04-12T09:29:00
description: "newlib의 crt0가 main 앞뒤로 해 주는 일과 해 주지 않는 일(.data 복사)을 명령어로 확인하고, 직접 만든 startup에서 printf·malloc·소멸자가 동작하도록 채워 봅니다."
series: "Modern Embedded Recipes"
seriesOrder: 29
tags: [recipes, toolchain, runtime]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **"crt0는 스택과 `.bss`를 준비하고 `main`을 부르지만, `.data`는 복사하지 않습니다. 플래시에서 부팅하는 펌웨어는 그 자리를 직접 만든 startup이 맡고, 빠뜨린 일만큼 기능이 조용히 사라집니다."**

## 어떤 상황에서 쓰나

[3-06](/blog/embedded/modern-recipes/part3-06-startup-code)에서 만든 `Reset_Handler`로 부팅은 됩니다. 여기에 `printf`와 `malloc`, C++ 전역 객체를 쓰는 코드를 넣으면 새로운 문제가 나옵니다. 링크가 `_write`와 `_sbrk`를 찾다가 실패합니다. 겨우 링크해도 `%f` 자리가 비어 있고, 종료할 때 실행되어야 할 함수가 하나 빠집니다. 오류 메시지는 없습니다.

PC에서는 `main` 앞뒤의 일을 C 런타임(C runtime)이 처리합니다. 그 시작 부분을 담은 파일이 crt0(C runtime 0)입니다. 이 글은 newlib의 crt0가 하는 일을 직접 만든 startup과 한 줄씩 비교합니다. 그다음 빠진 부분을 채운 프로그램을 실행해 무엇이 살아나고 무엇이 여전히 빠지는지 확인합니다.

## 핵심 개념

### 1) crt0는 GCC가 말없이 붙이는 파일입니다

GCC에 `main.c` 하나만 주고 링크해도 실제로는 여러 파일이 함께 들어갑니다. `-v`를 붙이면 `collect2`에 넘긴 목록이 보입니다. `collect2`는 GCC가 링커 `ld`를 부를 때 거치는 프로그램입니다.

```bash
arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -mfpu=fpv4-sp-d16 -mfloat-abi=hard \
  --specs=nosys.specs -v main.c -o main.elf
```

아래는 그 출력에서 파일과 라이브러리만 순서대로 옮긴 것입니다.

```text
.../gcc/arm-none-eabi/14.2.1/thumb/v7e-m+fp/hard/crti.o
.../gcc/arm-none-eabi/14.2.1/thumb/v7e-m+fp/hard/crtbegin.o
.../arm-none-eabi/lib/thumb/v7e-m+fp/hard/crt0.o
/tmp/ccUwv43f.o
--start-group -lgcc -lc --end-group
--start-group -lgcc -lc -lnosys --end-group
.../gcc/arm-none-eabi/14.2.1/thumb/v7e-m+fp/hard/crtend.o
.../gcc/arm-none-eabi/14.2.1/thumb/v7e-m+fp/hard/crtn.o
```

`/tmp/ccUwv43f.o`가 `main.c`를 컴파일한 것입니다. 둘째 그룹은 `--specs=nosys.specs`가 더한 것이고, `-lnosys`에는 뒤에서 다룰 `_write()` 같은 함수의 임시 구현이 있습니다. 나머지의 역할은 다음과 같습니다.

| 파일 | 출처 | 역할 |
| --- | --- | --- |
| `crti.o`, `crtn.o` | GCC | `_init()`과 `_fini()`의 앞부분과 끝부분 |
| `crtbegin.o`, `crtend.o` | GCC | `__dso_handle` 같은 C++ 지원 심벌 |
| `crt0.o` | newlib | 시작점 `_start`, `main` 호출 |

`-nostartfiles`는 이 표의 파일을 모두 뺍니다. 직접 만든 `Reset_Handler`를 쓸 때 주는 옵션이고, 뒤에서 `_init`과 `__dso_handle`을 직접 채우게 되는 이유입니다.

### 2) `_start`가 하는 일과 하지 않는 일

`crt0.S`의 뒷부분입니다. newlib 4.5.0의 `libgloss/arm/crt0.S`에서 옮겼습니다. 파일 앞에서 `_init`은 `__libc_init_array`로, `_fini`는 `__libc_fini_array`로 이름이 바뀝니다. 그래서 `bl FUNCTION (_init)`은 생성자를 부르는 줄입니다.

```asm
	movs	r4, r0
	movs	r5, r1
	...
	ldr	r0, .Lfini
	bl	FUNCTION (atexit)
.Lweak_atexit:
	bl	FUNCTION (_init)
	movs	r0, r4
	movs	r1, r5
	...
	bl	FUNCTION (main)

	bl	FUNCTION (exit)		/* Should not return.  */
```

`r4`와 `r5`에는 `main`에 넘길 `argc`와 `argv`를 보관합니다. 앞부분까지 합치면 스택 설정, `.bss` 지우기, 종료 처리 등록, 생성자 호출, `main`, `exit` 순서입니다.

이 순서에 `.data` 복사가 없습니다. 툴체인에 든 `crt0.o`를 역어셈블해도 `memset`만 있고 플래시에서 RAM으로 옮기는 반복문은 없습니다.

```bash
CRT0=$(arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -mfpu=fpv4-sp-d16 -mfloat-abi=hard -print-file-name=crt0.o)
arm-none-eabi-objdump -dr --no-show-raw-insn "$CRT0" | grep R_ARM
```

```text
			12: R_ARM_THM_CALL	_stack_init
			22: R_ARM_THM_CALL	memset
			46: R_ARM_THM_CALL	atexit
			4a: R_ARM_THM_CALL	__libc_init_array
			52: R_ARM_THM_CALL	main
			56: R_ARM_THM_CALL	exit
			60: R_ARM_ABS32	hardware_init_hook
			64: R_ARM_ABS32	software_init_hook
			68: R_ARM_ABS32	__stack
			6c: R_ARM_ABS32	__bss_start__
			70: R_ARM_ABS32	__bss_end__
			74: R_ARM_ABS32	atexit
			78: R_ARM_ABS32	__libc_fini_array
```

위쪽 여섯 줄이 함수 호출이고, 아래쪽은 링커가 주소를 채울 자리입니다. 디버거나 OS가 실행 파일을 읽어 `.data`를 RAM에 미리 놓아 주는 환경이라면 이것으로 충분합니다. 플래시에서 혼자 부팅하는 MCU에는 그 일을 해 줄 프로그램이 없습니다.

| 할 일 | newlib crt0 | 3-06의 `Reset_Handler` | 이 글의 startup |
|---|---|---|---|
| 스택 | `__stack`, 없으면 `0x80000` | `_estack` | `_estack` |
| `.data` 복사 | **하지 않음** | 함 | 함 |
| `.bss` 0으로 채우기 | 함, `__bss_start__`~`__bss_end__` | 함, `_sbss`~`_ebss` | 함 |
| FPU 켜기 | 하지 않음 | 함 | 함 |
| 생성자 호출 | 함 | 함 | 함 |
| `.fini_array` 종료 함수 등록 | 함, nano는 빠질 수 있음 | 하지 않음 | 하지 않음 |
| `main`이 돌아온 뒤 | `exit()` | 멈춤 | `exit()` |

nano에서 등록이 빠질 수 있는 이유는 종료 코드를 줄이려고 `atexit`과 `_fini`를 약한 참조(weak)로 두기 때문입니다. 프로그램의 다른 곳이 끌어오지 않으면 주소가 0이 되고, crt0는 등록을 건너뜁니다. 두 라이브러리에서 실제로 무엇이 불리는지는 [Embedded C++ 1-03](/blog/embedded/embedded-cpp/part1-03-runtime-requirements#부트-시퀀스--무엇이-언제-실행되는가)에서 비교합니다.

crt0를 STM32F4에 그대로 쓰면 먼저 `__bss_start__`가 없다는 링크 오류가 납니다. 심벌 이름만 맞춰 링크를 통과시켜도 문제가 둘 남습니다. 다음 순서는 역어셈블한 코드를 따라가 얻은 것이며, 보드에서 실행한 결과가 아닙니다.

1. **스택이 먼저 문제입니다.** `__stack`을 정하지 않으면 스택이 `0x80000`에서 시작합니다. 플래시로 부팅한 STM32F4에서 이 근처는 SRAM이 아니라 `0x08000000`의 플래시가 비쳐 보이는 영역입니다. 함수가 복귀 주소를 스택에 넣어도 저장되지 않으므로 돌아갈 수 없습니다. 복귀 주소를 처음 저장하는 곳은 newlib에서는 `.bss`를 지우는 `memset`, nano에서는 그보다 뒤에 부르는 `atexit()`이나 `__libc_init_array()`입니다. 어느 쪽이든 `main`에 도달하지 못합니다.
2. **`.data`는 그다음입니다.** `__stack`을 SRAM 끝으로 정하면 `main`까지 갑니다. 이제 초기값이 있는 전역 변수에 엉뚱한 값이 들어 있습니다.

`.data` 복사를 넣을 자리로 `hardware_init_hook`이 있습니다. 이 이름의 함수를 정의하면 crt0가 `.bss`를 지운 다음, 생성자를 부르기 전에 호출합니다. 다만 심벌 이름과 스택까지 맞춰야 하므로 `Reset_Handler` 하나에 순서를 모두 적는 편이 읽기 쉽습니다. ST의 startup도 crt0 없이 이렇게 합니다.

### 3) 생성자와 종료 함수는 표에 모입니다

`main` 전에 실행할 함수의 주소는 `.init_array` 섹션에, 끝날 때 실행할 함수의 주소는 `.fini_array` 섹션에 모입니다. C++ 전역 객체의 생성자는 컴파일러가 알아서 넣고, C 함수는 속성으로 넣습니다.

```c
__attribute__((constructor))
void my_init(void) { printf("called before main\n"); }

__attribute__((destructor))
void my_fini(void) { printf("called at exit\n"); }
```

표를 만드는 것은 링커이고, 표의 함수를 부르는 것은 startup입니다. 한쪽만 있으면 아무 일도 일어나지 않습니다. 링커 스크립트에는 시작과 끝을 표시하는 심벌이 필요합니다.

```text
.init_array :
{
    PROVIDE_HIDDEN(__init_array_start = .);
    KEEP(*(SORT_BY_INIT_PRIORITY(.init_array.*)))
    KEEP(*(.init_array*))
    PROVIDE_HIDDEN(__init_array_end = .);
} > FLASH
```

`constructor(101)`처럼 우선순위를 주면 `.init_array.00101`처럼 번호가 붙은 섹션에 들어갑니다. [`SORT_BY_INIT_PRIORITY`](https://sourceware.org/binutils/docs/ld/Input-Section-Wildcards.html)는 이 번호를 숫자로 비교해 작은 것부터 놓습니다. 쓸 수 있는 번호는 101부터 65535까지이고, 0부터 100까지는 컴파일러와 런타임의 몫입니다.

부르는 함수는 newlib의 `__libc_init_array()`와 `__libc_fini_array()`입니다. 앞의 함수는 `.preinit_array`, `_init()`, `.init_array` 순서로 실행합니다. 전체 코드는 [3-06의 4)절](/blog/embedded/modern-recipes/part3-06-startup-code#4-__libc_init_array--c-static-생성자)에 있습니다. 뒤의 함수는 `.fini_array`를 끝에서부터 거꾸로 실행합니다. 이것은 누군가 `atexit()`에 등록해 두거나 직접 불러야 실행됩니다.

## 코드 / 실제 사용 예

### 1. libc가 부탁하는 함수 채우기

newlib의 `printf`는 글자를 만든 뒤 `_write()`에 넘기고, `malloc`은 메모리가 더 필요하면 `_sbrk()`를 부릅니다. PC에서는 OS가 맡는 일이라 newlib은 이 함수들을 비워 둡니다. 이렇게 비어 있는 자리를 채우는 짧은 함수를 stub이라고 합니다.

출력에는 UART 대신 semihosting을 씁니다. 펌웨어가 `bkpt 0xab` 명령에서 멈추면 디버거나 QEMU가 레지스터에 적힌 요청을 읽고 대신 처리하는 방식입니다. 실제 보드에서는 `_write()`의 안쪽만 UART 전송으로 바꿉니다. STM32F4에서 `USART1`을 이미 켰다면 다음과 같습니다. 초기화는 [4-07](/blog/embedded/modern-recipes/part4-07-uart-driver)에 있습니다.

```c
#include "stm32f4xx.h"

int _write(int fd, const char *buf, int len) {
    (void)fd;
    for (int i = 0; i < len; i++) {
        while (!(USART1->SR & USART_SR_TXE)) { }   /* wait for an empty DR */
        USART1->DR = (uint8_t)buf[i];
    }
    return len;
}
```

아래는 이 글에서 실행하는 semihosting판 전체입니다.

```c
#include <errno.h>
#include <stdint.h>
#include <sys/stat.h>
#include <unistd.h>
/* semihosting SYS_WRITE0 (0x04) stands in for a UART here */
static int semi(int op, void *arg) {
    register int r0 __asm__("r0") = op;
    register void *r1 __asm__("r1") = arg;
    __asm__ volatile("bkpt 0xab" : "+r"(r0) : "r"(r1) : "memory");
    return r0;
}
int _write(int fd, const char *buf, int len) {
    char chunk[65];
    (void)fd;
    for (int i = 0; i < len; i += 64) {
        int n = len - i < 64 ? len - i : 64;
        for (int k = 0; k < n; k++) chunk[k] = buf[i + k];
        chunk[n] = 0;
        semi(0x04, chunk);
    }
    return len;
}
extern char end;                      /* heap start from the linker script */
extern char _estack;
#define STACK_RESERVE 0x400u
static uintptr_t heap_end;
void *_sbrk(int incr) {
    uintptr_t base = (uintptr_t)&end;
    uintptr_t limit = (uintptr_t)&_estack - STACK_RESERVE;
    if (!heap_end) heap_end = base;
    uintptr_t prev = heap_end;
    if (incr >= 0) {
        uintptr_t n = (unsigned)incr;
        if (heap_end > limit || n > limit - heap_end) goto oom;
        heap_end += n;
    } else {
        uintptr_t n = (uintptr_t)(-(incr + 1)) + 1u;
        if (n > heap_end - base) goto oom;
        heap_end -= n;
    }
    return (void *)prev;
oom:
    errno = ENOMEM;
    return (void *)-1;
}
void _exit(int code) {
    uint32_t block[2] = {0x20026u, (uint32_t)code};
    semi(0x20, block);              /* SYS_EXIT_EXTENDED: reason + status */
    for (;;) {}
}
int _close(int fd)                  { (void)fd; return -1; }
int _lseek(int fd, int off, int w)  { (void)fd; (void)off; (void)w; return 0; }
int _read(int fd, char *buf, int n) { (void)fd; (void)buf; (void)n; return 0; }
int _fstat(int fd, struct stat *st) { (void)fd; st->st_mode = S_IFCHR; return 0; }
int _isatty(int fd)                 { (void)fd; return 1; }
int _kill(int pid, int sig)         { (void)pid; (void)sig; return -1; }
int _getpid(void)                   { return 1; }
void _init(void) {}
void _fini(void) {}
void *__dso_handle = 0;              /* normally defined by crtbegin.o; -nostartfiles drops it */
```

가장 신경 쓸 함수는 `_sbrk()`입니다. heap은 `end`에서 위로 자라고 스택은 RAM 끝에서 아래로 자랍니다. 여기서는 스택에 1 KB를 남긴 곳을 상한으로 둡니다. 넘는 요청에는 `heap_end`를 바꾸지 않고 `ENOMEM`을 돌려줍니다. 비교를 덧셈보다 먼저 하므로 아주 큰 값이 넘쳐서 통과하는 일도 없습니다. 여러 태스크가 `malloc`을 부르면 잠금이 더 필요합니다.

출력과 종료는 QEMU에 맞춘 것입니다. `SYS_WRITE0`은 0바이트를 만나면 멈추므로 글자만 내보낼 수 있습니다. 임의의 바이트를 보내려면 길이를 받는 `SYS_WRITE`나 UART를 씁니다. 종료 코드를 넘기는 `SYS_EXIT_EXTENDED`는 디버거나 에뮬레이터가 지원해야 합니다([Arm Semihosting 명세](https://github.com/ARM-software/abi-aa/blob/main/semihosting/semihosting.rst)).

끝의 세 줄은 `-nostartfiles`로 빠진 파일의 몫입니다. `_init()`과 `_fini()`는 `crti.o`가, `__dso_handle`은 `crtbegin.o`가 정의하던 것입니다. C++ 전역 객체의 소멸자를 등록하는 코드가 `__dso_handle`을 참조하므로, 없으면 이렇게 실패합니다.

```text
main.cpp:(.text+0x9c): undefined reference to `__dso_handle'
ld: full.elf: hidden symbol `__dso_handle' isn't defined
```

### 2. main 앞뒤를 찍는 프로그램

우선순위가 다른 생성자 둘, C++ 전역 객체, `atexit` 등록, `destructor` 함수를 모두 넣었습니다. RAM보다 큰 200 KB도 요청해 `_sbrk()`의 상한을 확인합니다.

```cpp
#include <stdio.h>
#include <stdlib.h>

extern "C" __attribute__((constructor(101))) void early_init(void)  { printf("ctor 101 early_init\n"); }
extern "C" __attribute__((constructor(200))) void normal_init(void) { printf("ctor 200 normal_init\n"); }
extern "C" __attribute__((destructor))       void my_fini(void)     { printf("destructor my_fini\n"); }

class Sensor {
public:
    Sensor()  { printf("Sensor::Sensor (no priority)\n"); }
    ~Sensor() { printf("Sensor::~Sensor\n"); }
};
static Sensor s_sensor;

static void bye(void) { printf("atexit handler\n"); }

int main(void) {
    atexit(bye);
    printf("main: hello %d, pi %f\n", 42, 3.14159);
    void *big = malloc(200 * 1024);   /* more than the RAM: _sbrk must refuse */
    printf("malloc(200 KB) = %p\n", big);
    return 0;                          /* startup calls exit(0) */
}
```

startup은 3-06의 `startup.s`에서 `SystemInit` 호출을 빼고, `bl main` 다음에 `bl exit`를 더합니다. `main`의 반환값은 `r0`에 있고 `exit`의 첫 인자도 `r0`이므로 그대로 이어집니다. `vectors.c`와 `stm32f4-init.ld`는 [3-06의 측정 절](/blog/embedded/modern-recipes/part3-06-startup-code#측정--비교)에 있는 파일입니다. 위의 두 코드는 `syscalls.c`와 `main.cpp`로 저장합니다.

```bash
awk '/bl +SystemInit/ { next } { print } /bl +main/ { print "    bl      exit" }' \
  ../startup/startup.s > startup.s

F=(-mcpu=cortex-m4 -mthumb -mfpu=fpv4-sp-d16 -mfloat-abi=hard -O1)
L=(-nostartfiles -T stm32f4-init.ld startup.o vectors.o syscalls.o main.o)
arm-none-eabi-gcc "${F[@]}" -c startup.s vectors.c syscalls.c
arm-none-eabi-g++ "${F[@]}" -fno-exceptions -fno-rtti -c main.cpp
arm-none-eabi-gcc "${F[@]}" "${L[@]}" -o full.elf
arm-none-eabi-gcc "${F[@]}" --specs=nano.specs "${L[@]}" -o nano.elf
arm-none-eabi-gcc "${F[@]}" --specs=nano.specs -u _printf_float "${L[@]}" -o nano-float.elf

qemu-system-arm -M netduinoplus2 -nographic -monitor none -serial none \
  -semihosting-config enable=on,target=native -kernel full.elf
```

`../startup/startup.s`는 3-06의 파일이 있는 경로로 바꿉니다. 예외와 표준 C++ 라이브러리를 쓰지 않으므로 링크는 `gcc`로 해도 됩니다. 아래는 `full.elf`의 출력입니다. 실행할 때 쓴 벡터 테이블은 3-06에 실은 `vectors.c`가 아니라 같은 일을 하는 다른 파일이었습니다.

```text
ctor 101 early_init
ctor 200 normal_init
Sensor::Sensor (no priority)
main: hello 42, pi 3.141590
malloc(200 KB) = 0x0
atexit handler
Sensor::~Sensor
```

- 생성자는 우선순위 101, 200, 번호 없는 C++ 객체 순서로 실행됐습니다. 마지막 둘의 순서는 이 툴체인의 결과입니다. GCC 매뉴얼은 [C++ 전역 객체와 `constructor` 함수 사이의 순서를 정하지 않습니다](https://gcc.gnu.org/onlinedocs/gcc-14.2.0/gcc/Common-Function-Attributes.html).
- `malloc`은 스택을 덮는 대신 `NULL`을 돌려줬습니다.
- `exit()`는 나중에 등록된 `bye`를 먼저, 먼저 등록된 `Sensor`의 소멸자를 나중에 불렀습니다.
- **`destructor my_fini`가 없습니다.** 이 startup은 crt0와 달리 `__libc_fini_array()`를 `atexit()`에 등록하지 않기 때문입니다. C++ 소멸자는 다른 길로 등록되므로 나왔습니다.

`nano.elf`에서는 두 줄만 다릅니다.

```text
main: hello 42, pi 
malloc(200 KB) = 0
```

널 포인터를 `0x0` 대신 `0`으로 찍는 것은 표기 차이입니다. 문제는 `pi` 뒤의 빈칸입니다. newlib-nano의 `printf`에는 실수 변환이 기본으로 빠져 있습니다. `-u _printf_float`로 그 코드를 끌어온 `nano-float.elf`는 `pi 3.141590`을 찍습니다.

### 3. 빠진 종료 함수를 되살리려면

대부분의 펌웨어는 `main`에서 돌아오지 않으므로 종료 함수가 실행될 일이 없습니다. 테스트용 펌웨어처럼 끝이 있는 프로그램에서 `.fini_array`까지 필요하면 두 가지를 함께 넣습니다. 링커 스크립트에 `.init_array`와 같은 모양의 `.fini_array` 섹션을 만들고, `bl main` 앞에서 등록합니다. 섹션을 빠뜨리면 등록해도 불리는 함수가 없습니다. `__fini_array_start`와 `__fini_array_end`가 정의되지 않아 둘 다 0이 되고, 링크 경고도 나오지 않습니다.

```asm
    ldr     r0, =__libc_fini_array
    bl      atexit
    bl      __libc_init_array
    bl      main
    bl      exit
```

crt0와 같은 순서입니다. 등록이 생성자보다 앞이므로 실행은 가장 나중입니다. 전역 객체의 소멸자가 끝난 뒤 `.fini_array`의 함수가 불리므로, 앞의 출력이라면 `Sensor::~Sensor` 다음에 `destructor my_fini`가 나와야 합니다. 이 변형은 빌드까지만 하고 실행하지 않아 출력을 싣지 않았습니다. 순서는 `atexit()`이 나중에 등록한 것부터 부른다는 규칙에서 나온 것입니다.

## 측정 / 비교

실행 출력은 Debian 13의 `gcc-arm-none-eabi` 14.2.rel1(newlib 4.5.0)로 빌드해 QEMU 11.1.3에서 얻었습니다. 크기는 같은 소스를 Arm GNU Toolchain 14.2.Rel1(newlib 4.4.0)로 빌드해 `arm-none-eabi-size`로 쟀습니다. 단위는 바이트입니다.

| 빌드 | text | data | bss |
| --- | ---: | ---: | ---: |
| newlib | 43,320 | 2,032 | 2,816 |
| newlib-nano | 6,844 | 116 | 2,296 |
| newlib-nano와 `-u _printf_float` | 18,620 | 480 | 2,300 |

nano는 플래시를 36 KB쯤 아꼈고, 실수 출력 하나를 더하는 데 12 KB 가까이 들었습니다. 이 값은 라이브러리를 어떤 설정으로 빌드했는지에 따라 달라집니다. GCC 버전이 같아도 배포본이 다르면 예산으로 옮겨 쓰지 말고 다시 잽니다.

링크 옵션은 다음 기준으로 고릅니다.

| 옵션 | 하는 일 | 쓸 때 |
| --- | --- | --- |
| `--specs=nano.specs` | 작은 newlib으로 바꿈 | 플래시가 빠듯한 MCU의 기본값 |
| `-u _printf_float` | nano의 `printf`에 실수 변환을 넣음 | `%f`가 꼭 필요할 때 |
| `--specs=nosys.specs` | 실패만 돌려주는 stub으로 채움 | 링크 확인. `_write`가 실패하므로 출력은 나오지 않음([3-01](/blog/embedded/modern-recipes/part3-01-cross-compiler)) |
| `--specs=rdimon.specs` | semihosting으로 입출력함 | 디버거를 붙인 시험 |
| `-Wl,--wrap=malloc` | `malloc` 호출을 `__wrap_malloc`으로 돌림. 원래 함수는 `__real_malloc`으로 부름 | 내 코드의 `malloc` 호출을 추적할 때 |

`--wrap=malloc`으로 heap 사용을 모두 셀 수는 없습니다. newlib 안의 `printf`와 `strdup` 같은 함수는 `malloc`이 아니라 `_malloc_r`을 직접 부르기 때문입니다. 라이브러리의 사용량까지 보려면 heap이 자랄 때마다 거치는 `_sbrk()`에서 최고 높이를 기록합니다.

## 자주 보는 함정

> ⚠️ 링크가 되니 `_sbrk()`도 안전하다고 봅니다.

`nosys.specs`의 `_sbrk()`는 요청만큼 포인터를 올릴 뿐 상한을 확인하지 않습니다. heap이 스택을 덮어도 `malloc`은 성공합니다. `nm`이나 map 파일에서 `_sbrk`가 내 파일에서 왔는지 확인합니다.

> ⚠️ 생성자에서 `printf`를 부르는데 UART는 `main`에서 켭니다.

위 출력의 첫 세 줄은 `main`보다 먼저 나왔습니다. `_write()`가 UART를 쓴다면 그 글자는 꺼진 UART로 갑니다. 송신 가능 플래그를 기다리는 코드라면 거기서 멈출 수 있습니다. UART 초기화를 우선순위가 더 작은 `constructor`로 옮기거나, 생성자에서는 출력하지 않습니다.

> ⚠️ 우선순위 없는 생성자의 순서에 기댑니다.

파일을 추가하거나 링크 순서를 바꾸면 달라질 수 있습니다. 순서가 필요하면 우선순위를 적거나 `main`에서 초기화 함수를 차례로 부릅니다.

> ⚠️ `%f` 자리가 비어 있어 변수 값을 의심합니다.

nano를 쓰는지 먼저 확인합니다. 정수로 바꿔 `%d`로 찍어 보면 값의 문제인지 `printf`의 문제인지 바로 갈립니다.

> ⚠️ PC에서 쓰던 crt0 지식을 그대로 옮깁니다.

2)절의 표처럼 `.data` 복사와 FPU는 newlib crt0의 일이 아닙니다. startup을 바꿨다면 초기값이 있는 전역 변수 하나를 `main` 첫 줄에서 확인하는 것이 가장 빠른 검사입니다.

## 정리

증상에서 시작하면 볼 곳이 정해집니다.

| 증상 | 빠진 것 |
|---|---|
| 초기값이 있는 전역 변수가 틀림 | `.data` 복사. crt0에는 없음 |
| 전역 객체가 0인 채로 쓰임 | `__libc_init_array()` 호출 또는 `.init_array` 섹션 |
| `_write`, `_sbrk`를 찾지 못하는 링크 오류 | `syscalls.c`의 함수들 |
| `_init`, `__dso_handle`을 찾지 못하는 링크 오류 | `-nostartfiles`로 빠진 `crti.o`, `crtbegin.o`의 정의 |
| `%f` 자리가 빔 | `-u _printf_float` |
| `destructor` 함수만 실행되지 않음 | `atexit(__libc_fini_array)` 등록 또는 링커 스크립트의 `.fini_array` 섹션 |
| crt0를 썼는데 `main`에 도달하지 못함 | SRAM 안의 주소로 정한 `__stack` |

## 다음 편

여기서 `_sbrk()`는 heap과 스택 사이에 1 KB를 남겼습니다. [3-08: 메모리 레이아웃](/blog/embedded/modern-recipes/part3-08-memory-layout)에서는 이 둘과 `.data`, `.bss`가 RAM을 어떻게 나눠 쓰는지 전체를 봅니다.

## 관련 항목

- [3-04: 링커 스크립트 기초](/blog/embedded/modern-recipes/part3-04-linker-script-basics) — `end`와 `_estack`을 정하는 스크립트를 처음부터 읽을 때
- [3-06: 스타트업 코드 분석](/blog/embedded/modern-recipes/part3-06-startup-code) — 이 글이 고쳐 쓴 `Reset_Handler`와 `.data` 복사
- [Embedded C++ 1-03: 런타임 요구사항](/blog/embedded/embedded-cpp/part1-03-runtime-requirements) — 예외, `new`, 가상 함수까지 쓸 때 더 필요한 함수
