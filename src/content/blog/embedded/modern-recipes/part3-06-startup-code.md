---
title: "임베디드 스타트업 코드 분석 — Reset_Handler·Vector Table·SystemInit"
slug: "embedded/modern-recipes/part3-06-startup-code"
date: 2026-04-12T09:28:00
description: "리셋부터 main까지 startup 코드가 하는 일을 한 줄씩 읽고, .data 복사·생성자 호출·FPU 설정을 하나씩 뺐을 때 나오는 증상으로 빠진 단계를 찾습니다."
series: "Modern Embedded Recipes"
seriesOrder: 28
tags: [recipes, toolchain, startup]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **"리셋에서 `main`까지 수십 줄의 startup 코드가 스택, RAM, FPU, C++ 생성자를 차례로 준비합니다."** 하나가 빠져도 링크는 되고, 증상은 `main` 이후의 엉뚱한 곳에서 나타납니다.

## 어떤 상황에서 쓰나

`uint32_t boot_magic = 0x5EED1234;`라고 적었는데 `main`에서 읽으면 다른 값이 나옵니다. 컴파일러도 링커도 아무 말을 하지 않습니다. 이런 문제는 변수를 쓰는 코드가 아니라 그보다 먼저 실행된 startup에서 찾아야 합니다. 다음 증상도 출발점이 같습니다.

- 0이어야 할 전역 변수에 쓰레기 값이 들어 있습니다.
- C++ 전역 객체의 생성자가 실행되지 않습니다.
- 정수 계산은 되는데 첫 `float` 연산이나 첫 `printf`에서 HardFault가 납니다.

이 글은 STM32F405(Cortex-M4F)용 startup을 한 줄씩 읽고 실행합니다. 그다음 한 단계씩 빼 보면서 증상과 빠진 단계를 연결합니다. 비교 대상은 ST의 [cmsis-device-f4 v2.6.9](https://github.com/STMicroelectronics/cmsis-device-f4/tree/v2.6.9/Source/Templates)에 든 `startup_stm32f407xx.s`와 `system_stm32f4xx.c`입니다.

## 핵심 개념

### 1) 전원에서 main까지의 순서

처음 두 단계는 하드웨어가, 나머지는 플래시에 있는 코드가 합니다.

1. CPU가 벡터 테이블(vector table)의 첫 칸을 MSP(Main Stack Pointer)에 넣습니다. MSP는 리셋 직후 쓰는 스택 포인터입니다.
2. CPU가 둘째 칸의 주소인 `Reset_Handler`로 갑니다.
3. FPU 접근을 허용하고 `SystemInit()`을 부릅니다.
4. `.data`의 초기값을 플래시에서 RAM으로 복사합니다.
5. `.bss`를 0으로 채웁니다.
6. `__libc_init_array()`가 C++ 전역 객체의 생성자를 부릅니다.
7. `main()`을 부릅니다.

전원을 켠 순간 RAM에 무엇이 들어 있는지는 정해져 있지 않습니다. 그래서 4번과 5번이 필요합니다. 초기값은 플래시에 저장되어 있지만 코드는 RAM의 주소에서 변수를 읽습니다. 뒤의 예제를 빌드하면 두 위치가 다음과 같습니다.

![왼쪽 플래시에 .isr_vector, .text와 .rodata, .init_array, .data의 초기값이 차례로 있다. startup은 초기값을 SRAM 맨 아래 .data로 복사하고, 그 위의 .bss를 0으로 채운다. MSP는 SRAM 꼭대기인 _estack에서 시작한다](/images/blog/modern-recipes/diagrams/part3-06-boot-copy.svg)

그림의 1과 2가 위 목록의 4번과 5번입니다. `_sidata`, `_sdata` 같은 이름은 링커 스크립트가 만든 심벌입니다. startup은 이 심벌을 보고 어디서 어디로 얼마나 옮길지 압니다. 그래서 변수가 늘어도 startup을 고칠 필요가 없습니다.

### 2) Vector table

벡터 테이블은 예외가 났을 때 갈 주소를 모은 표입니다. 리셋도 예외의 하나이므로 첫 명령의 위치도 여기서 정해집니다. ST의 어셈블리 표를 C로 옮기면 앞부분은 이렇습니다.

```c
// First part of the table in startup_stm32f407xx.s, written in C
__attribute__((section(".isr_vector")))
const uint32_t vector_table[] = {
    (uint32_t)&_estack,           // 0x00: Initial MSP
    (uint32_t)Reset_Handler,      // 0x04: Reset
    (uint32_t)NMI_Handler,        // 0x08: NMI
    (uint32_t)HardFault_Handler,  // 0x0C
    (uint32_t)MemManage_Handler,
    (uint32_t)BusFault_Handler,
    (uint32_t)UsageFault_Handler,
    0, 0, 0, 0,
    (uint32_t)SVC_Handler,        // 0x2C
    (uint32_t)DebugMon_Handler,
    0,
    (uint32_t)PendSV_Handler,     // 0x38
    (uint32_t)SysTick_Handler,    // 0x3C
    // ... external IRQ
};
```

Cortex-M4는 리셋 때 표가 주소 `0x00000000`에 있다고 봅니다([Cortex-M4 Devices Generic User Guide](https://developer.arm.com/documentation/dui0553/latest/) 2.3.4). STM32F4는 플래시로 부팅하도록 설정하면 `0x08000000`의 플래시가 `0x00000000`에서도 보입니다. 링커 스크립트가 `.isr_vector`를 플래시 맨 앞에 두는 이유입니다. 나머지 칸의 뜻은 [2-04 예외](/blog/embedded/modern-recipes/part2-04-cortex-m-exceptions)에서 다룹니다.

### 3) Reset_Handler

이 글의 `Reset_Handler`입니다. `.data` 복사와 `.bss` 채우기는 RAM 쪽 주소가 끝 심벌에 닿을 때까지 4바이트씩 도는 반복문입니다. 맨 앞에 `.syntax unified`와 `.thumb` 두 줄을 붙여 `startup.s`로 저장합니다.

```asm
.global Reset_Handler
.type Reset_Handler, %function
Reset_Handler:
    @ Hardware already loaded MSP; set it again for debugger or bootloader entry
    ldr     r0, =_estack
    mov     sp, r0

    @ Allow access to the FPU (cores with an FPU only)
    ldr     r0, =0xE000ED88           @ CPACR
    ldr     r1, [r0]
    orr     r1, r1, #(0xF << 20)
    str     r1, [r0]
    dsb
    isb

    @ Vendor setup. .data and .bss are not ready yet
    bl      SystemInit

    @ Copy .data from flash to RAM
    ldr     r0, =_sidata
    ldr     r1, =_sdata
    ldr     r2, =_edata
copy_data:
    cmp     r1, r2
    ittt    lo
    ldrlo   r3, [r0], #4
    strlo   r3, [r1], #4
    blo     copy_data

    @ Fill .bss with zero
    ldr     r0, =_sbss
    ldr     r1, =_ebss
    mov     r2, #0
zero_bss:
    cmp     r0, r1
    itt     lo
    strlo   r2, [r0], #4
    blo     zero_bss

    @ Constructors of C++ global objects
    bl      __libc_init_array

    bl      main

    @ Stop here if main returns
    b       .
```

ST의 `startup_stm32f407xx.s`도 `SystemInit`, `.data`, `.bss`, `__libc_init_array`, `main` 순서로 갑니다. 차이는 두 가지입니다. ST는 FPU 접근 허용을 `SystemInit()` 안에서 하고, `main`이 돌아오면 멈추는 대신 `bx lr`을 실행합니다.

### 4) `__libc_init_array` — C++ static 생성자

C++ static 객체의 생성자와 `__attribute__((constructor))` 함수는 컴파일러가 `.init_array` 섹션에 함수 포인터로 넣습니다. 누군가 이 포인터들을 `main` 전에 불러 줘야 합니다. 툴체인의 C 라이브러리인 newlib이 그 함수를 제공합니다. `newlib/libc/misc/init.c`의 `__libc_init_array()`는 세 단계입니다.

```c
void
__libc_init_array (void)
{
  size_t count;
  size_t i;

  count = __preinit_array_end - __preinit_array_start;
  for (i = 0; i < count; i++)
    __preinit_array_start[i] ();

#ifdef _HAVE_INIT_FINI
  _init ();
#endif

  count = __init_array_end - __init_array_start;
  for (i = 0; i < count; i++)
    __init_array_start[i] ();
}
```

표의 시작과 끝을 뜻하는 `__init_array_start`와 `__init_array_end`는 링커 스크립트가 정의합니다. [3-04](/blog/embedded/modern-recipes/part3-04-linker-script-basics)의 스크립트에는 이 부분이 없으므로 `.data` 앞에 다음 두 섹션을 넣습니다.

```text
.preinit_array :
{
    PROVIDE_HIDDEN(__preinit_array_start = .);
    KEEP(*(.preinit_array*))
    PROVIDE_HIDDEN(__preinit_array_end = .);
} > FLASH

.init_array :
{
    PROVIDE_HIDDEN(__init_array_start = .);
    KEEP(*(SORT_BY_INIT_PRIORITY(.init_array.*)))
    KEEP(*(.init_array*))
    PROVIDE_HIDDEN(__init_array_end = .);
} > FLASH
```

`KEEP`은 `--gc-sections`가 이 표를 버리지 못하게 합니다. 코드 어디에서도 표의 항목을 이름으로 부르지 않으므로, 링커에는 쓰지 않는 데이터로 보이기 때문입니다.

`_init()`은 GCC의 `crti.o`가 정의합니다. `-nostartfiles`로 링크하면 이 파일도 빠지므로 빈 `_init()`을 직접 둡니다. 없으면 ``undefined reference to `_init'`` 오류가 납니다.

### 5) SystemInit

`SystemInit()`은 Arm의 공통 규격인 CMSIS가 이름을 정하고 칩 제조사가 구현하는 함수입니다. ST v2.6.9의 구현은 FPU와 외부 메모리, 벡터 테이블 위치만 다룹니다. VTOR(Vector Table Offset Register)는 벡터 테이블의 주소를 담는 레지스터입니다.

```c
void SystemInit(void)
{
  /* FPU settings ------------------------------------------------------------*/
  #if (__FPU_PRESENT == 1) && (__FPU_USED == 1)
    SCB->CPACR |= ((3UL << 10*2)|(3UL << 11*2));  /* set CP10 and CP11 Full Access */
  #endif

#if defined (DATA_IN_ExtSRAM) || defined (DATA_IN_ExtSDRAM)
  SystemInit_ExtMemCtl(); 
#endif /* DATA_IN_ExtSRAM || DATA_IN_ExtSDRAM */

  /* Configure the Vector Table location -------------------------------------*/
#if defined(USER_VECT_TAB_ADDRESS)
  SCB->VTOR = VECT_TAB_BASE_ADDRESS | VECT_TAB_OFFSET; /* Vector Table Relocation in Internal SRAM */
#endif /* USER_VECT_TAB_ADDRESS */
}
```

이름만 보면 클록까지 맞춰 줄 것 같지만 이 버전은 PLL을 건드리지 않습니다. 클록을 올리는 코드는 다른 곳에 있어야 합니다. 다른 버전이나 다른 칩의 구현은 다를 수 있으니 프로젝트에 든 파일을 열어 확인합니다.

이 함수는 `.data` 복사보다 먼저 불립니다. 여기서 초기값이 있는 전역 변수를 읽으면 아직 복사되지 않은 값이 나오고, 전역 변수에 쓴 값은 뒤의 복사와 0 채우기로 사라집니다.

## 코드 / 실제 사용 예

같은 순서를 C로도 쓸 수 있습니다. 여기서는 어셈블리와 달라지는 점만 봅니다. 여러 파일에 흩어진 전역 객체가 생성되는 순서는 [Embedded C++ 1-06](/blog/embedded/embedded-cpp/part1-06-startup-code)에서 다룹니다. C는 어셈블리보다 읽기 쉽지만 이 코드는 아직 준비되지 않은 RAM 위에서 실행됩니다. 전역 변수를 쓰지 않고 지역 변수만 쓰는 이유입니다. 생성자는 `.init_array`만 부르는 줄인 형태입니다.

```c
#include <stddef.h>
#include <stdint.h>

extern uint32_t _estack;
extern uint32_t _sidata, _sdata, _edata;
extern uint32_t _sbss, _ebss;
extern void (*__init_array_start[])(void);
extern void (*__init_array_end[])(void);

extern int main(void);
extern void SystemInit(void);

void Default_Handler(void) {
    while (1);
}

void Reset_Handler(void) {
    SystemInit();

    uint32_t *src = &_sidata;
    uint32_t *dst = &_sdata;
    while (dst < &_edata) *dst++ = *src++;

    for (uint32_t *p = &_sbss; p < &_ebss; p++) *p = 0;

    size_t count = __init_array_end - __init_array_start;
    for (size_t i = 0; i < count; i++) {
        __init_array_start[i]();
    }

    main();

    while (1);
}

__attribute__((weak, alias("Default_Handler"))) void NMI_Handler(void);
__attribute__((weak, alias("Default_Handler"))) void HardFault_Handler(void);
// ... weak aliases for the other handlers

__attribute__((section(".isr_vector"), used))
void (* const vector_table[])(void) = {
    (void (*)(void))((uint32_t)&_estack),
    Reset_Handler,
    NMI_Handler,
    HardFault_Handler,
    // ...
};
```

이 버전에는 확인할 점이 둘 있습니다.

- FPU를 켜는 코드가 없습니다. ST의 `SystemInit()`을 함께 쓰면 거기서 켜지고, 직접 만든 `SystemInit()`이라면 넣어야 합니다.
- 최적화하면 두 반복문이 라이브러리 호출로 바뀔 수 있습니다. GCC 14.2.1에서 `-O1`과 `-Os`는 반복문을 그대로 뒀지만 `-O2`는 `memcpy`와 `memset`을 부르는 코드를 만들었습니다. libc 없이 링크하면 두 함수를 찾지 못하는 오류가 납니다. `-fno-tree-loop-distribute-patterns`를 주면 반복문으로 남습니다.

## 측정 / 비교

3)절의 `startup.s`가 순서대로 일하는지 확인합니다. `SystemInit()`, 생성자, `main`이 각각 한 줄씩 찍습니다. 생성자는 `boot_magic`도 찍으므로 `.data` 복사가 생성자보다 먼저 끝났는지 함께 볼 수 있습니다. 아래 코드를 `main.cpp`로 저장합니다.

```cpp
#include <stdint.h>
extern "C" {
void puts_(const char *);
void puthex(const char *, uint32_t);
void exit_(int);
}
extern "C" void SystemInit(void) { puts_("1. SystemInit\n"); }

uint32_t boot_magic = 0x5EED1234;   // .data
uint32_t zero_area[8];              // .bss

class Sensor {
public:
    Sensor() { puthex("2. Sensor() constructor, boot_magic = ", boot_magic); ready = 1; }
    int ready = 0;
};
static Sensor s_sensor;             // constructed by __libc_init_array

extern "C" int main(void) {
    puthex("3. main: s_sensor.ready = ", s_sensor.ready);
    puthex("   zero_area[7] = ", zero_area[7]);
    volatile float f = 1.5f; f *= 2.0f;   // needs CPACR set in Reset_Handler
    puthex("   float 1.5*2 = ", (uint32_t)f);
    exit_(0);
    return 0;
}
```

벡터 테이블은 시스템 예외 16칸만 둔 `vectors.c`입니다. 인터럽트를 쓰는 실제 프로젝트라면 2)절의 표처럼 뒤를 채웁니다.

```c
#include <stdint.h>
extern uint32_t _estack;
extern void Reset_Handler(void), HardFault_Handler(void);
__attribute__((section(".isr_vector"), used))
const void *const vectors[16] = {
    &_estack, Reset_Handler, 0, HardFault_Handler,
};
void __attribute__((weak)) HardFault_Handler(void) { for (;;) { } }
```

출력은 semihosting으로 합니다. `bkpt 0xab` 명령에서 CPU가 멈추면 디버거나 QEMU가 요청을 읽어 대신 출력해 주는 방식입니다. UART를 켜기 전에도 글자를 볼 수 있어 startup을 시험하기 좋습니다. 다음은 `semi.c`입니다. HardFault가 나면 원인 레지스터 두 개를 찍고 끝냅니다. 디버거 없이 보드에서 돌리면 `bkpt` 자체가 HardFault를 일으키므로, 그때는 `puts_()`와 `exit_()`를 UART용으로 바꿉니다.

```c
#include <stdint.h>

static int semi(int op, const void *arg) {
    register int r0 __asm__("r0") = op;
    register const void *r1 __asm__("r1") = arg;
    __asm__ volatile("bkpt 0xab" : "+r"(r0) : "r"(r1) : "memory");
    return r0;
}

void puts_(const char *s) { semi(0x04, s); }          /* SYS_WRITE0 */

void puthex(const char *label, uint32_t value) {
    char text[] = "0x00000000\n";
    for (int i = 0; i < 8; i++)
        text[9 - i] = "0123456789ABCDEF"[(value >> (4 * i)) & 15];
    puts_(label);
    puts_(text);
}

void exit_(int code) {
    uint32_t block[2] = {0x20026u, (uint32_t)code};
    semi(0x20, block);                                /* SYS_EXIT_EXTENDED */
    for (;;) { }
}

void HardFault_Handler(void) {
    puthex("HardFault HFSR = ", *(volatile uint32_t *)0xE000ED2Cu);
    puthex("  CFSR = ", *(volatile uint32_t *)0xE000ED28u);
    exit_(1);
}

void _init(void) { }                                  /* crti.o is not linked */
```

링커 스크립트는 3-04의 전체 스크립트에서 `.data :` 줄 앞에 4)절의 두 섹션을 넣고 `stm32f4-init.ld`로 저장합니다.

```bash
F=(-mcpu=cortex-m4 -mthumb -mfpu=fpv4-sp-d16 -mfloat-abi=hard -O1)
arm-none-eabi-gcc "${F[@]}" -c vectors.c semi.c
arm-none-eabi-g++ "${F[@]}" -fno-exceptions -fno-rtti -c main.cpp
arm-none-eabi-gcc "${F[@]}" -nostartfiles -T stm32f4-init.ld \
    startup.s vectors.o semi.o main.o -o startup.elf
qemu-system-arm -M netduinoplus2 -nographic -monitor none -serial none \
    -semihosting-config enable=on,target=native -kernel startup.elf
```

다음은 같은 `startup.s`와 `main.cpp`를 Debian 13의 `gcc-arm-none-eabi` 14.2.rel1(newlib 4.5.0)로 빌드해 QEMU 11.1.3에서 실행한 출력입니다. 이때 출력 함수와 벡터 테이블은 위에 실은 `semi.c`, `vectors.c`가 아니라 같은 일을 하는 다른 보조 파일이었습니다. 위의 두 파일은 빌드까지만 확인했습니다. 뒤의 함정 절에 나오는 실행 출력도 같은 조건입니다.

```text
1. SystemInit
2. Sensor() constructor, boot_magic = 0x5EED1234
3. main: s_sensor.ready = 0x00000001
   zero_area[7] = 0x00000000
   float 1.5*2 = 0x00000003
```

생성자가 `main`보다 먼저 불렸고, 그 안에서 `boot_magic`의 초기값이 보입니다. `.data` 복사가 생성자보다 먼저 끝났다는 뜻입니다.

QEMU로는 순서와 값만 확인할 수 있습니다. 실제 보드의 RAM은 전원을 켤 때 임의의 값일 수 있으므로 `.bss` 채우기가 빠진 문제는 QEMU에서 우연히 숨을 수 있습니다. 걸리는 시간도 보드에서 재야 합니다.

위치는 실행하지 않고도 확인됩니다. 그림의 주소는 이 명령으로 얻었습니다. Arm GNU Toolchain 14.2.Rel1로 빌드한 값이며 툴체인이 다르면 `.text` 크기와 함께 뒤쪽 주소도 달라집니다.

```bash
arm-none-eabi-nm -n startup.elf | grep -E ' _(sidata|sdata|edata|sbss|ebss|estack)$'
```

```text
080002d8 A _sidata
20000000 D _sdata
20000004 D _edata
20000004 B _sbss
20000028 B _ebss
20020000 R _estack
```

## 자주 보는 함정

> ⚠️ 전역 변수의 초기값이 `main`에서 다릅니다.

`.data` 복사가 빠졌거나 `_sidata`가 엉뚱한 곳을 가리키는 경우입니다. 기준은 ELF 파일에 든 `.data`의 내용입니다. 플래시와 RAM끼리만 비교하면 `_sidata`가 틀린 경우를 놓칩니다. startup이 엉뚱한 바이트를 그대로 복사해 둘이 같아지기 때문입니다.

```bash
arm-none-eabi-objdump -s -j .data startup.elf              # expected bytes
arm-none-eabi-objdump -h startup.elf | grep ' \.data '      # 5th column: LMA
arm-none-eabi-nm startup.elf | grep ' _sidata$'            # must equal the LMA
```

```text
Contents of section .data:
 20000000 3412ed5e                             4..^            
  3 .data         00000004  20000000  080002d8  00002000  2**2
080002d8 A _sidata
```

LMA(Load Memory Address)는 초기값이 저장된 플래시 주소입니다. `_sidata`가 이 값과 다르면 링커 스크립트가 틀렸습니다. 예를 들어 `_sidata = LOADADDR(.data);`를 `_sidata = ADDR(.data);`로 잘못 적으면 저장 주소가 아니라 실행 주소인 `0x20000000`이 됩니다. RAM의 값을 제자리에 다시 쓸 뿐이라 플래시의 초기값은 오지 않습니다. 그래도 링커는 아무 말도 하지 않습니다.

두 주소가 같다면 보드에서 디버거로 `.data` 복사가 끝난 직후를 봅니다.

```text
(gdb) break __libc_init_array
(gdb) continue
(gdb) x/1xw &_sidata
(gdb) x/1xw &_sdata
```

이 예제의 `.data` 첫 4바이트는 `34 12 ed 5e`이고, 리틀 엔디언이므로 두 줄 모두 `0x5eed1234`여야 합니다.

- `&_sidata`의 값이 ELF와 다르면 이미지가 제대로 써지지 않은 것입니다.
- `&_sidata`는 맞는데 `&_sdata`가 다르면 복사가 빠졌거나 틀렸습니다.
- 둘 다 맞으면 그 뒤에 실행된 코드가 값을 바꾼 것입니다.

> ⚠️ 0이어야 할 전역 변수에 값이 들어 있습니다.

C 표준은 초기값을 적지 않은 전역 변수가 0에서 시작한다고 정합니다. 베어메탈에서는 그 약속을 `.bss` 채우기 반복문이 지킵니다. 나중에 다른 코드가 값을 덮어써도 증상은 같으므로 같은 자리(`__libc_init_array`)에서 멈춰 그 변수를 읽습니다. 이때 이미 0이 아니면 `.bss` 채우기의 문제이고, 0이면 그 뒤의 코드를 찾습니다. 전원을 껐다 켤 때와 리셋 버튼만 누를 때의 증상이 다르면 이 단계를 먼저 의심합니다. 리셋만 하면 RAM에 이전 실행의 값이 남아 있을 수 있기 때문입니다.

> ⚠️ 정수 코드는 잘 도는데 첫 `float` 연산에서 멈춥니다.

`-mfloat-abi=hard`로 빌드한 코드는 FPU 명령을 씁니다. 3)절에서 CPACR(Coprocessor Access Control Register)을 바꾸는 `orr` 한 줄을 지우고 실행하면 `main` 앞부분까지는 정상입니다.

```text
3. main: s_sensor.ready = 0x00000001
   zero_area[7] = 0x00000000
HardFault HFSR = 0x40000000
  CFSR = 0x00080000
```

CFSR의 비트 19는 NOCP(No Coprocessor)입니다. 접근이 허용되지 않은 보조 프로세서, 여기서는 FPU의 명령을 실행했다는 표시입니다. HFSR의 비트 30은 다른 fault가 HardFault로 올라왔다는 뜻입니다.

`float`를 쓰지 않는 코드도 걸릴 수 있습니다. Arm GNU Toolchain 14.2.Rel1의 hard-float용 newlib에서는 `printf`가 `%d`만 찍을 때도 지나가는 길에 FPU 명령 `vldr`이 있습니다. 첫 `printf`에서 HardFault가 났다면 `CFSR`부터 읽습니다.

비트 19가 0이라면 다른 원인입니다. 예를 들어 디버거 없이 `bkpt`를 실행하면 HFSR의 비트 31(DEBUGEVT)이 켜집니다. semihosting으로 출력하는 펌웨어를 디버거 없이 켰을 때가 그렇습니다.

> ⚠️ C++ 전역 객체가 0으로만 채워져 있습니다.

`bl __libc_init_array` 한 줄만 지운 빌드의 출력 앞부분입니다. 링크도 실행도 되지만 생성자의 줄이 없고 `ready`도 0입니다.

```text
1. SystemInit
3. main: s_sensor.ready = 0x00000000
```

호출이 있는데도 같은 증상이라면 표의 시작과 끝을 뜻하는 심벌을 확인합니다.

```bash
arm-none-eabi-nm startup.elf | grep ' __init_array_'
```

```text
080002d8 d __init_array_end
080002d4 d __init_array_start
```

두 줄이 모두 나오고 주소가 달라야 합니다. 4)절의 섹션을 링커 스크립트에 넣지 않으면 아무 줄도 나오지 않는데, 그래도 링크는 경고 없이 끝납니다. newlib이 두 심벌을 약한 참조(weak)로 선언해, 정의가 없으면 둘 다 0으로 처리하기 때문입니다. 시작과 끝이 같으니 생성자는 하나도 불리지 않습니다.

`objdump -s -j .init_array`만 봐서는 이 실수를 찾을 수 없습니다. 링커가 스크립트에 없는 섹션도 알아서 배치하므로 생성자의 주소는 그대로 보입니다.

> ⚠️ `main`이 돌아온 뒤를 정해 두지 않습니다.

돌아갈 OS가 없으므로 그다음은 startup이 정합니다. 이 글의 코드는 `b .`에서 멈춥니다. ST의 `bx lr`은 `bl main`이 바꿔 놓은 `lr`로 가므로 정해진 복귀 지점이 없습니다. `main`이 끝날 수 있는 펌웨어라면 정지할지 재시작할지 startup에 적습니다.

## 정리

startup은 증상이 늦게 나타나는 코드입니다. `main`의 코드를 의심하기 전에 증상으로 단계를 좁힙니다.

| 증상 | 빠졌거나 틀린 단계 | 먼저 볼 것 |
|---|---|---|
| 초기값이 있는 전역 변수가 틀림 | `.data` 복사 | `_sidata`가 LMA와 같은지, 그다음 메모리가 ELF의 `.data`와 같은지 |
| 0이어야 할 전역 변수가 0이 아님 | `.bss` 채우기 | `__libc_init_array`에서 멈춰 읽은 값. 0이면 이후의 덮어쓰기 |
| 전역 객체의 생성자가 실행되지 않음 | `__libc_init_array()` | `nm`에 `__init_array_start`와 `__init_array_end`가 있고 서로 다른지 |
| 첫 `float`나 `printf`에서 HardFault | CPACR 설정 | CFSR 비트 19. 0이면 다른 원인 |
| 클록이 예상보다 느림 | `SystemInit()` 밖의 클록 함수 | 프로젝트의 `SystemInit()` 구현 |
| `Reset_Handler`에도 도달하지 못함 | 벡터 테이블 또는 부트 설정 | 플래시 맨 앞 두 칸, BOOT 핀 |

마지막 줄의 두 칸은 `arm-none-eabi-objdump -s -j .isr_vector startup.elf`로 봅니다. 첫 칸은 `_estack`, 둘째 칸은 `Reset_Handler`의 주소에 1을 더한 홀수입니다. 이 1은 Thumb 코드라는 표시이고, 없으면 첫 명령에서 fault가 납니다. 어셈블리에서 `.type Reset_Handler, %function`을 빠뜨리면 링커가 1을 붙이지 않습니다. 두 칸이 맞는데도 시작하지 않으면 BOOT 핀이 플래시가 아닌 시스템 메모리나 SRAM을 고르고 있는지 봅니다.

## 다음 편

[3-07: C 런타임](/blog/embedded/modern-recipes/part3-07-c-runtime)에서는 이 startup에 `printf`와 `malloc`을 얹습니다. 툴체인에 이미 든 startup인 crt0와 비교하면 여기서 빠진 종료 처리도 보입니다.

## 관련 항목

- [3-04: 링커 스크립트 기초](/blog/embedded/modern-recipes/part3-04-linker-script-basics) — `_sidata`와 `_sdata`가 서로 다른 주소가 되는 이유
- [3-05: 링커 스크립트 고급](/blog/embedded/modern-recipes/part3-05-linker-script-advanced) — `.data` 말고도 복사할 섹션이 있을 때의 복사 표
- [Embedded C++ 1-06: 스타트업 코드](/blog/embedded/embedded-cpp/part1-06-startup-code) — 여러 파일의 전역 객체가 생성되는 순서와 그때 생기는 버그
