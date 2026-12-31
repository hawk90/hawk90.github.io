---
title: "GDB 원격 디버깅 — OpenOCD·J-Link·target remote 구성"
slug: "embedded/modern-recipes/part10-03-gdb-remote-debug"
date: 2026-04-19T09:02:00
description: "변수 값이 엉뚱하게 바뀔 때 GDB를 보드에 붙이고 watchpoint로 쓴 코드를 찾습니다. 멈춘 줄이 범인이 아닌 이유, 자주 쓰이는 변수를 좁히는 법, watchpoint가 걸리지 않을 때 확인할 것과 OpenOCD·pyOCD·SWO 설정을 다룹니다."
series: "Modern Embedded Recipes"
seriesOrder: 113
tags: [recipes, debugging, gdb, openocd]
topics: ["embedded"]
---

## 한 줄 요약

> **"값이 언제 망가졌는지 모르겠으면, 그 주소에 쓰는 순간 멈추게 합니다."** GDB를 보드에 붙이고 watchpoint를 걸면 됩니다. 다만 쓴 명령을 지나서 멈추고, DMA처럼 코어가 아닌 장치가 쓴 것은 잡히지 않을 수 있습니다.

## 어떤 상황에서 쓰나

접속자 수를 세는 `user_count`가 5였는데 어느 순간 1879048197이 되어 있습니다. 이 변수를 고치는 코드를 모두 찾아 읽어 봐도 이런 값을 넣는 곳은 없습니다. 범인은 이 변수의 이름조차 쓰지 않는 코드일 가능성이 큽니다. 코드를 검색해서는 찾기 어렵습니다.

이 글은 IDE 없이 GDB를 STM32F407 보드에 붙이고, **이 변수에 쓴 명령을 찾는 데까지** 갑니다. 뒤쪽에는 붙인 다음에 더할 설정을 모았습니다. 프로브가 아예 붙지 않는다면 [10-02](/blog/embedded/modern-recipes/part10-02-jtag-swd)를 먼저 봅니다.

범인을 찾는 과정은 보드 없이 따라 할 수 있습니다. QEMU도 OpenOCD처럼 GDB 서버 역할을 하므로, 접속하는 주소만 다르고 GDB의 명령은 보드에서와 같습니다. 아래 출력은 GDB 18.1을 QEMU 11.2.0에 붙여 얻은 것입니다. 프로브와 보드가 필요한 설정은 각 도구의 문서를 따랐습니다.

## 핵심 개념 — 누가 멈춰 주는가

GDB는 보드에 직접 닿지 못합니다. GDB가 "이 주소에 쓰면 멈춰 달라"고 TCP로 요청하면, OpenOCD가 이를 SWD(Serial Wire Debug) 신호로 바꿔 칩 안의 비교기에 주소를 써 넣습니다. GDB와 서버가 주고받는 규약을 RSP(Remote Serial Protocol)라고 합니다.

![GDB는 TCP 3333으로 OpenOCD에, OpenOCD는 SWD로 Cortex-M4에 연결됨. 코어 안의 DWT 비교기는 코어가 SRAM의 user_count에 쓰는 주소를 비교함. DMA의 쓰기는 코어 밖에서 SRAM으로 바로 가서 DWT를 지나지 않을 것으로 추론됨](/images/blog/modern-recipes/diagrams/part10-03-watch-path.svg)

비교기는 DWT(Data Watchpoint and Trace)라는 코어 안의 장치에 있습니다. 코어가 접근하는 주소를 하드웨어가 비교하므로 평소 실행은 느려지지 않습니다. 대신 개수가 정해져 있습니다. Cortex-M4는 칩에 따라 **네 개이거나 한 개**입니다. 그림 아래쪽의 DMA는 코어를 거치지 않고 메모리에 씁니다. 이 차이는 [범인이 안 잡힐 때](#범인이-안-잡힐-때) 다시 봅니다.

## GDB를 붙입니다

OpenOCD에는 프로브(`interface/`)와 칩(`target/`)의 설정 파일을 하나씩 줍니다.

```bash
# STM32F4 Discovery (ST-Link)
openocd -f interface/stlink.cfg -f target/stm32f4x.cfg

# Raspberry Pi Pico
openocd -f interface/cmsis-dap.cfg -f target/rp2040.cfg

# Nordic nRF52 (J-Link starts in JTAG mode, the chip has only SWD)
openocd -f interface/jlink.cfg -c "transport select swd" -f target/nrf52.cfg
```

`Listening on port 3333 for gdb connections`가 나오면 다른 터미널에서 붙입니다. 이 줄이 없으면 GDB가 아니라 OpenOCD의 오류부터 봅니다.

```text
$ arm-none-eabi-gdb firmware.elf
(gdb) target extended-remote :3333
(gdb) monitor reset halt
(gdb) compare-sections -r
(gdb) continue
```

`monitor` 뒤의 문장은 GDB가 해석하지 않고 서버에 그대로 넘깁니다. `reset halt`는 OpenOCD의 명령이라 다른 서버에서는 다를 수 있습니다. 나머지는 GDB의 명령입니다.

`compare-sections -r`은 ELF의 읽기 전용 내용과 칩의 Flash가 같은지 비교합니다. 새로 빌드하고 굽지 않았다면 여기서 `MIS-MATCHED`가 나옵니다. 이 상태로 디버깅하면 변수의 주소도 줄 번호도 모두 다른 펌웨어의 것입니다.

> ⚠️ `load`는 ELF를 칩의 Flash에 굽는 명령입니다. 문제가 재현되는 펌웨어를 지우지 않도록, 새로 굽기로 정했을 때만 실행합니다.

### pyOCD를 쓸 때

pyOCD도 같은 포트에 GDB 서버를 엽니다. 서버만 바뀌고 `target extended-remote :3333`은 그대로입니다. STM32F407은 pyOCD 0.36.0에 내장되어 있지 않아 칩 정보를 먼저 설치합니다.

```bash
pip install pyocd
pyocd pack find stm32f407           # exact part names
pyocd pack install stm32f407vg
pyocd gdbserver --target stm32f407vg
```

Python에서 프로브를 직접 다루려면 [pyOCD의 API 예제](https://github.com/pyocd/pyOCD/blob/v0.36.0/docs/api_examples.md)를 봅니다. J-Link GDB Server로 붙는 방법은 [Embedded Debugging Ch 4](/blog/tools/debugging/embedded/chapter04-jlink)에, RSP 패킷은 [Ch 1](/blog/tools/debugging/embedded/chapter01-rsp-protocol)에 있습니다.

## 범인을 찾습니다

처음의 증상을 작은 프로그램으로 만들었습니다. 8바이트 버퍼 바로 뒤에 `user_count`가 있고, 복사 함수는 길이를 확인하지 않습니다.

```c title="wp.c"
#include <stdint.h>
#include <stddef.h>
void pr(const char *, ...);
struct session {
    uint8_t  rx_buf[8];
    uint32_t user_count;            /* sits right after rx_buf */
};
struct session g_sess = { .user_count = 5 };

/* bug: copies len bytes even when len > sizeof rx_buf */
void process_input(const uint8_t *data, int len) {
    for (int i = 0; i < len; i++)
        g_sess.rx_buf[i] = data[i];
}

int main(void) {
    static const uint8_t pkt[12] = { 1, 2, 3, 4, 5, 6, 7, 8, 0x05, 0x00, 0x00, 0x70 };
    process_input(pkt, 8);          /* fine */
    process_input(pkt, 12);         /* overruns into user_count */
    pr("user_count = %u (0x%08x)\n", g_sess.user_count, g_sess.user_count);
    return 0;
}
```

그냥 실행하면 `user_count = 1879048197 (0x70000005)`가 나옵니다. 배열의 끝을 넘어 쓰는 것은 C에서 정의되지 않은 동작입니다. 컴파일러나 최적화 수준이 달라지면 결과도 달라질 수 있습니다.

부팅 코드와 출력 함수 `pr()`을 더해 `-O0`으로 빌드합니다. 필요한 파일과 빌드 명령은 [이 절의 끝](#실험에-쓸-파일)에 있습니다. GDB에 줄 명령은 파일에 적어 둡니다.

```text title="find.gdb"
set pagination off
target remote 127.0.0.1:3342
break main
continue
watch g_sess.user_count
continue
info locals
x/8i $pc-12
backtrace
```

QEMU를 멈춘 채로 띄우고(`-S`) GDB를 붙입니다. 보드의 펌웨어라면 `target remote` 줄을 앞 절의 `target extended-remote :3333`과 `monitor reset halt`로 바꾸고 변수 이름만 고칩니다.

```bash
qemu-system-arm -M netduinoplus2 -display none -serial none -monitor none \
  -semihosting-config enable=on,target=native -kernel wp.elf -S -gdb tcp:127.0.0.1:3342 &
arm-none-eabi-gdb -nx -batch -x find.gdb wp.elf
kill $!
```

앞뒤의 연결·종료 메시지를 뺀 출력입니다. GDB가 끝나며 연결을 끊으면 프로그램이 마저 실행되어 `user_count = 1879048197`도 찍힙니다. QEMU가 먼저 끝났다면 `kill`이 `No such process`라고 답하지만 문제는 아닙니다.

```text
Breakpoint 1, main () at wp.c:18
18	    process_input(pkt, 8);          /* fine */
Hardware watchpoint 2: g_sess.user_count

Hardware watchpoint 2: g_sess.user_count

Old value = 5
New value = 1879048197
process_input (data=0x80003ac <pkt> "\001\002\003\004\005\006\a\b\005", len=12) at wp.c:12
12	    for (int i = 0; i < len; i++)
i = 11
   0x800031a <process_input+22>:	ldrb	r1, [r3, #0]
   0x800031c <process_input+24>:	ldr	r2, [pc, #32]	@ (0x8000340 <process_input+60>)
   0x800031e <process_input+26>:	ldr	r3, [r7, #12]
   0x8000320 <process_input+28>:	add	r3, r2
   0x8000322 <process_input+30>:	mov	r2, r1
   0x8000324 <process_input+32>:	strb	r2, [r3, #0]
=> 0x8000326 <process_input+34>:	ldr	r3, [r7, #12]
   0x8000328 <process_input+36>:	adds	r3, #1
#0  process_input (data=0x80003ac <pkt> "\001\002\003\004\005\006\a\b\005", len=12) at wp.c:12
#1  0x08000358 in main () at wp.c:19
```

한 번에 범인 앞까지 왔습니다. `process_input()`이 `len=12`로 불렸고, `i`가 11일 때 값이 5에서 1879048197로 바뀌었습니다. 이 출력에서 그냥 지나치기 쉬운 것이 세 가지 있습니다.

### 리셋 직후의 첫 정지는 범인이 아닙니다

`break main`을 먼저 건 이유가 있습니다. 리셋 직후에 watchpoint를 걸면 startup 코드가 전역 변수의 초깃값을 복사하는 순간, 곧 0이 5로 바뀌는 정상적인 쓰기부터 잡힙니다. `main`까지 간 다음 걸면 이 정지를 건너뜁니다. `main` 전에 이미 값이 망가진다면 반대로 리셋 직후에 걸고 첫 정지를 넘깁니다.

### 값이 그대로인 쓰기가 세 번 있습니다

GDB의 `watch`는 **값이 바뀌었을 때만** 멈춥니다. `watch`를 읽기와 쓰기에 모두 멈추는 `awatch`로 바꾸고, 멈출 때마다 `print i`로 값을 보면 같은 호출에서 네 번 멈춥니다.

| `i` | 쓴 바이트 | GDB가 보여 준 값 |
| ---: | --- | --- |
| 8 | 0x05 | `Value = 5` |
| 9 | 0x00 | `Value = 5` |
| 10 | 0x00 | `Value = 5` |
| 11 | 0x70 | `Old value = 5`, `New value = 1879048197` |

앞의 세 번은 원래 값과 같은 바이트를 써서 `user_count`가 5 그대로였습니다. `watch`만 보면 넘침이 11에서 시작된 것으로 보이지만, 실제로는 **8부터 이미 남의 자리에 쓰고 있었습니다.** 넘친 길이를 알고 싶을 때는 `awatch`로 처음부터 봅니다. LLDB는 `-w modify`가 GDB의 `watch`와 같고, `-w write`는 값이 같은 쓰기에도 멈춥니다.

### 멈춘 곳은 쓴 명령보다 뒤입니다

출력에는 `wp.c`의 12행에서 멈췄다고 나옵니다. 12행은 `for` 문이고, 여기서 `user_count`에 쓸 리는 없습니다. `x/8i` 출력에서 `=>` 바로 앞의 명령을 보면 답이 나옵니다. `strb r2, [r3, #0]`이 13행의 `g_sess.rx_buf[i] = data[i]`이고, 멈춘 곳은 이어지는 `i++`의 첫 명령입니다.

watchpoint는 쓰기가 끝난 뒤에 걸립니다. ARMv7-M 구조는 멈춘 위치가 **쓴 명령보다 뒤**라고만 정하고, 몇 명령 뒤인지는 칩에 맡깁니다. 여기에 GDB가 멈춘 뒤 한 명령을 더 실행해서 [두 명령 뒤가 보이는 경우](https://interrupt.nordicsemi.com/blog/cortex-m-watchpoints)도 있습니다. 쓰기 바로 다음에 함수가 끝나면 호출한 쪽의 줄이 나올 수도 있습니다. 그래서 줄 번호를 믿기 전에 `x/8i $pc-12`로 앞의 명령들을 펼쳐 `str` 계열을 찾습니다. Thumb 명령은 2바이트와 4바이트가 섞여 있어 시작 주소가 어긋나면 첫 줄이 이상하게 풀립니다. 이때는 함수 전체를 `disassemble`로 봅니다.

### 부른 쪽까지 올라갑니다

`backtrace`의 `#1`은 `main()`의 19행, `process_input(pkt, 12)`입니다. 버퍼는 8바이트인데 12를 넘겼습니다. 고칠 곳은 `user_count`가 아니라 길이를 확인하지 않은 복사입니다.

```c
#include <stdbool.h>

bool process_input(const uint8_t *data, size_t len)
{
    if (len > sizeof g_sess.rx_buf || (data == NULL && len != 0)) return false;
    for (size_t i = 0; i < len; i++) g_sess.rx_buf[i] = data[i];
    return true;
}
```

길이가 넘으면 아무것도 쓰지 않고 `false`를 돌려줍니다. 부르는 쪽은 이 값을 보고 패킷을 버립니다. 이 실험에는 C 라이브러리가 없어 반복문을 썼습니다. 라이브러리를 연결하는 펌웨어라면 검사 뒤에 `memcpy()`를 써도 됩니다.

고친 함수로 바꿔 빌드하고 같은 입력으로 watchpoint를 다시 겁니다. 이번에는 한 번도 멈추지 않고 끝까지 가야 합니다.

```text
Hardware watchpoint 2: g_sess.user_count
[Inferior 1 (process 1) exited normally]
```

QEMU 쪽에는 `user_count = 5 (0x00000005)`가 찍힙니다. 프로그램이 끝나 멈춘 자리가 없으므로, `find.gdb`는 다음 줄인 `info locals`에서 `No frame selected.`로 끝납니다. 여기서는 이것이 정상입니다.

### 실험에 쓸 파일

`wp.c`를 QEMU에서 돌리려면 부팅 코드, 출력 함수, 링커 스크립트가 더 필요합니다. 아래 세 파일이면 됩니다. 위의 출력도 이 파일을 arm-none-eabi-gcc 16.2.0으로 빌드해 얻었습니다. 컴파일러 버전이 다르면 주소가 조금 다르게 나옵니다.

<details>
<summary><code>startup.c</code>, <code>sh.c</code>, <code>link.ld</code> — 부팅, 출력, 메모리 배치</summary>

```c title="startup.c"
#include <stdint.h>
extern uint32_t _sidata, _sdata, _edata, _sbss, _ebss, _estack;
int main(void);
void sh_exit(int code);

void Reset_Handler(void)
{
    uint32_t *s = &_sidata;
    for (uint32_t *d = &_sdata; d < &_edata; ) *d++ = *s++;
    for (uint32_t *d = &_sbss; d < &_ebss; ) *d++ = 0;
    sh_exit(main());
}

void Default_Handler(void) { for (;;) { } }
#define WEAK __attribute__((weak, alias("Default_Handler")))
void HardFault_Handler(void) WEAK;
void EXTI0_IRQHandler(void) WEAK;
void EXTI1_IRQHandler(void) WEAK;

__attribute__((section(".vectors"), used))
void (*const vectors[16 + 8])(void) = {
    [0] = (void (*)(void))&_estack,
    [1] = Reset_Handler,
    [2] = Default_Handler,
    [3] = HardFault_Handler,
    [4 ... 21] = Default_Handler,
    [16 + 6] = EXTI0_IRQHandler,      /* IRQ 6 on STM32F4 */
    [16 + 7] = EXTI1_IRQHandler,
};
```

`sh.c`는 semihosting을 씁니다. 펌웨어가 `bkpt 0xab`에서 멈추면 QEMU나 디버거가 대신 글자를 찍어 주는 방식입니다.

```c title="sh.c"
#include <stdarg.h>
#include <stdint.h>

/* Semihosting: the debugger or QEMU serves the request at BKPT 0xAB. */
static int sh(int op, const void *arg)
{
    register int r0 __asm("r0") = op;
    register const void *r1 __asm("r1") = arg;
    __asm volatile("bkpt 0xab" : "+r"(r0) : "r"(r1) : "memory");
    return r0;
}

void sh_exit(int code)
{
    uint32_t arg[2] = { 0x20026u, (uint32_t)code };   /* ADP_Stopped_ApplicationExit */
    sh(0x20, arg);                                    /* SYS_EXIT_EXTENDED */
    for (;;) { }
}

/* %d, %u and %x, with optional zero padding such as %08x */
void pr(const char *f, ...)
{
    char out[256];
    unsigned n = 0;
    va_list ap;
    va_start(ap, f);
    for (; *f && n < sizeof out - 1; f++) {
        if (*f != '%') { out[n++] = *f; continue; }
        unsigned width = 0;
        while (*++f >= '0' && *f <= '9') width = width * 10 + (unsigned)(*f - '0');
        unsigned x = va_arg(ap, unsigned), base = *f == 'x' ? 16 : 10, k = 0;
        char tmp[16];
        if (*f == 'd' && (int)x < 0) { out[n++] = '-'; x = 0u - x; }
        do { tmp[k++] = "0123456789abcdef"[x % base]; x /= base; } while (x);
        while (k < width && k < sizeof tmp) tmp[k++] = '0';
        while (k && n < sizeof out - 1) out[n++] = tmp[--k];
    }
    out[n] = 0;
    va_end(ap);
    sh(0x04, out);                                    /* SYS_WRITE0 */
}
```

```text title="link.ld"
ENTRY(Reset_Handler)
MEMORY
{
    FLASH (rx)  : ORIGIN = 0x08000000, LENGTH = 1M     /* mps2-an386: 0x00000000 */
    RAM   (rwx) : ORIGIN = 0x20000000, LENGTH = 128K
}
SECTIONS
{
    .text : { KEEP(*(.vectors)) *(.text*) *(.rodata*) . = ALIGN(4); } > FLASH
    .data : { . = ALIGN(4); _sdata = .; *(.data*) . = ALIGN(4); _edata = .; } > RAM AT > FLASH
    _sidata = LOADADDR(.data);
    .bss (NOLOAD) : { _sbss = .; *(.bss*) *(COMMON) . = ALIGN(4); _ebss = .; } > RAM
    .noinit (NOLOAD) : { . = ALIGN(4); *(.noinit*) } > RAM
    __ram_start__ = ORIGIN(RAM);
    __ram_end__ = ORIGIN(RAM) + LENGTH(RAM);
    _estack = __ram_end__;
}
```

</details>

```bash
arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -O0 -g -ffreestanding -nostdlib -Wall \
  -T link.ld startup.c sh.c wp.c -lgcc -o wp.elf
```

## 정상적으로도 자주 바뀌는 변수라면

실제 `user_count`는 접속할 때마다 바뀝니다. 그때마다 멈추면 범인까지 가기 어렵습니다. 말이 안 되는 값을 조건으로 겁니다.

```text
(gdb) watch g_sess.user_count if g_sess.user_count > 1000
```

어떤 값이 이상한지 모르면 멈추지 말고 기록하게 합니다. 멈출 때마다 위치와 값을 찍고 계속 실행합니다.

```text
(gdb) watch g_sess.user_count
(gdb) commands
> silent
> printf "pc=0x%08x lr=0x%08x count=%u\n", $pc, $lr, g_sess.user_count
> continue
> end
```

앞의 프로그램에서는 다음 한 줄이 찍히고 멈추지 않은 채 끝났습니다.

```text
pc=0x08000326 lr=0x08000359 count=1879048197
```

나온 `pc`는 `arm-none-eabi-addr2line -f -e firmware.elf <주소>`로 함수 이름을 찾습니다. `pc`는 쓴 명령보다 뒤이므로, 함수의 끝에서 썼다면 부른 쪽의 이름이 나올 수 있습니다. `lr`은 부른 쪽을 짐작하는 단서입니다. 그 함수가 다른 함수를 부른 뒤라면 `lr`이 바뀌어 있으므로, 정확히 보려면 `commands`에 `backtrace`를 넣습니다. 정상적인 쓰기와 다른 함수가 섞여 있는지 봅니다.

두 방법 모두 **코어를 쓰기마다 멈췄다가 다시 돌립니다.** 비교기는 주소만 보고, 조건은 멈춘 뒤 GDB가 계산하기 때문입니다. 초당 수천 번 바뀌는 변수라면 실행이 눈에 띄게 느려지고, 타이밍에 따라 생기는 버그는 사라질 수도 있습니다. 그럴 때는 `watch` 대신 [10-08](/blog/embedded/modern-recipes/part10-08-memory-corruption)의 방법으로 **같은 구조체 안에서** 버퍼와 변수 사이에 감시값을 두고 어느 구간에서 깨지는지 좁힙니다.

## 범인이 안 잡힐 때

값은 바뀌었는데 watchpoint가 한 번도 걸리지 않았다면 다음 순서로 봅니다.

| 확인할 것 | 보는 방법 | 원인 |
| --- | --- | --- |
| 정말 하드웨어 watchpoint인가 | `watch`의 답이 `Hardware watchpoint 2:`인지 | `Hardware`가 없으면 GDB가 한 명령씩 실행하며 비교함. [GDB 매뉴얼](https://sourceware.org/gdb/current/onlinedocs/gdb.html/Set-Watchpoints.html)은 수백 배 느리다고 설명 |
| 등록에 성공했나 | `continue` 뒤 `Could not insert` 경고 | 비교기를 다 썼거나, 감시할 크기가 2의 거듭제곱이 아니거나, 주소가 그 크기로 정렬되지 않음 |
| 주소가 맞나 | `compare-sections -r`, `print &g_sess.user_count` | 칩의 펌웨어와 ELF가 다름 |
| 지역 변수인가 | `Watchpoint 2 deleted` 메시지 | 함수가 끝나며 함께 지워짐. `watch -l`로 주소에 검. 주소만 안다면 `watch *(unsigned int *)0x20001234` |
| DMA가 쓰는가 | 근처에 DMA 버퍼가 있는지 | 비교기는 코어 안에 있어 DMA의 쓰기는 못 볼 것으로 추정 |

마지막 줄이 가장 헷갈립니다. DWT는 코어가 실행한 명령의 접근을 비교합니다. STM32F407의 DMA는 코어와 나란히 버스에 붙은 별도의 장치라서, DMA가 버퍼의 끝을 넘어 `user_count`를 덮으면 watchpoint는 조용한데 값만 바뀔 것입니다. 이것은 Arm의 DWT 설명과 STM32F407의 버스 구조를 합쳐 추론한 것이며, 보드에서 재 본 결과는 아닙니다.

앞의 네 줄을 모두 확인했는데도 조용하다면 이것이 단서가 됩니다. **코어가 쓴 것이 아닐 가능성이 크므로** ELF의 심벌 표에서 바로 앞에 어떤 버퍼가 있는지 찾습니다. 심벌 표에는 구조체의 멤버가 나오지 않으므로 `user_count`가 아니라 구조체 변수 `g_sess`로 찾습니다. 구조체 안의 순서는 GDB의 `ptype /o struct session`으로 봅니다.

```bash
arm-none-eabi-nm -n firmware.elf | grep -B3 -A1 g_sess
```

앞에 DMA 버퍼가 있으면 그 스트림을 잠시 꺼 봅니다. 값이 더는 망가지지 않으면 전송 개수와 데이터 폭을 버퍼의 크기와 대조합니다. 폭이 32비트인데 개수에 바이트 수를 넣으면 네 배를 씁니다. DMA 설정은 [4-10](/blog/embedded/modern-recipes/part4-10-dma-basics)에 있습니다.

칩의 비교기 개수는 OpenOCD가 붙을 때 `target has 6 breakpoints, 4 watchpoints`처럼 알려 줍니다. GDB는 이 수를 스스로 알지 못하므로, 로그에 나온 값을 적어 줍니다.

```text
(gdb) set remote hardware-breakpoint-limit 6
(gdb) set remote hardware-watchpoint-limit 4
```

breakpoint도 Flash에서는 하드웨어를 씁니다. Cortex-M4의 명령 비교기는 여섯 개이거나 두 개라서, 안 쓰는 breakpoint를 지우지 않으면 새 것을 걸지 못합니다.

## 멈추고 싶은 줄에 안 멈출 때

`-O2`로 빌드하면 소스에는 있는데 명령은 없는 줄이 생깁니다. 다음 함수를 `arm-none-eabi-gcc` 16.2.0으로 빌드해 줄마다 명령이 있는지 봤습니다.

```c title="opt.c"
unsigned compute(unsigned x) {
    unsigned a = x * 2u;
    unsigned b = a + 1u;
    return b;
}
```

```text
$ arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -O2 -g -c opt.c -o opt_O2.o
$ arm-none-eabi-objdump -d -l --no-show-raw-insn opt_O2.o
opt.c:2
   0:	lsls	r0, r0, #1
opt.c:5
   2:	adds	r0, #1
   4:	bx	lr
```

앞의 머리말, 파일의 경로, 끝의 `nop`은 뺐습니다.

`-O0`에서는 다섯 줄 모두 명령이 있지만 `-O2`에는 2행과 5행뿐입니다. `-Og`도 이 함수에서는 같았습니다. 3행에 breakpoint를 걸면 디버거마다 다르게 답합니다. GDB 15.2는 3행에 걸었다고 하지만 주소는 2행의 0x0입니다. LLDB는 명령이 있는 다음 줄인 5행으로 옮깁니다. 어느 쪽도 고장은 아니지만, 멈췄을 때 `b`가 계산된 뒤라고 믿으면 안 됩니다.

줄이 어느 주소에 해당하는지는 GDB의 `info line opt.c:3`으로 확인합니다. 명령이 없는 줄이면 `contains no code`라고 알려 줍니다. 한 줄씩 따라가야 한다면 그 파일만 `-O0`으로 빌드합니다. 다만 최적화를 끄면 변수의 배치와 타이밍이 바뀌어 증상이 사라질 수 있습니다. watchpoint는 줄이 아니라 주소를 보므로 **문제가 재현되는 `-O2` 빌드에 그대로** 쓸 수 있습니다.

## 자주 쓰는 명령

위에서 쓴 것까지 포함해 GDB와 LLDB의 명령을 나란히 적었습니다.

| GDB | 하는 일 | LLDB |
| --- | --- | --- |
| `break main` / `break uart.c:42` | 함수·줄에 breakpoint | `breakpoint set -n main` / `breakpoint set -f uart.c -l 42` |
| `watch g_counter` | 값이 바뀌는 쓰기에서 정지 | `watchpoint set expression -w modify -- &g_counter` |
| `rwatch` / `awatch` | 읽기 / 읽기·쓰기 watchpoint | `-w read` / `-w read_write` |
| `step` / `next` / `stepi` / `nexti` | 줄·명령 단위 실행 | `step` / `next` / `si` / `ni` |
| `print/x g_status` | 16진 출력 | `p/x g_status` |
| `x/16x 0x20000000` | 메모리 dump | `memory read -s4 -fx -c16 0x20000000` |
| `info registers` | 레지스터 | `register read` |
| `backtrace` / `frame 3` | 호출 스택 | `bt` / `frame select 3` |

`step`은 부르는 함수 안으로 들어가고, `next`는 함수 호출을 한 줄로 지나갑니다. `stepi`와 `nexti`는 명령 하나씩 움직입니다.

`backtrace`가 엉뚱한 주소를 보이거나 중간에 끊기면 스택이 덮였을 수 있습니다. GDB는 스택에 저장된 복귀 주소를 따라 올라가기 때문입니다. 스택의 끝을 지키는 방법은 [10-08](/blog/embedded/modern-recipes/part10-08-memory-corruption)에 있습니다.

## 붙인 다음에 더할 것

모두 필요한 설정은 아닙니다. 지금 불편한 것부터 골라 더합니다.

### 매번 치는 명령은 `.gdbinit`에

`.gdbinit`은 GDB가 시작할 때 읽는 파일입니다. 여러 명령을 `define`으로 묶어 이름을 붙일 수 있습니다.

```text
set confirm off
set print pretty on
set history save on

define connect_target
    target extended-remote :3333
    monitor reset halt
    compare-sections -r
end

define dump_regs
    printf "PC   = 0x%08x\n", $pc
    printf "LR   = 0x%08x\n", $lr
    printf "MSP  = 0x%08x\n", $msp
    printf "PSP  = 0x%08x\n", $psp
    printf "CFSR = 0x%08x\n", *(unsigned int *)0xE000ED28
end
```

`connect_target`에는 `load`를 넣지 않았습니다. 붙을 때마다 펌웨어를 덮어쓰지 않기 위해서입니다. CFSR(Configurable Fault Status Register)은 HardFault의 원인을 담는 레지스터이고 읽는 법은 [10-04](/blog/embedded/modern-recipes/part10-04-hardfault-analysis)에 있습니다.

프로젝트 폴더에 둔 `.gdbinit`은 그냥은 읽히지 않습니다. 홈 폴더의 `~/.gdbinit`에 `add-auto-load-safe-path /path/to/project`를 넣어 허용합니다. `dump_regs`에 상태 레지스터도 넣으려면 이름을 확인합니다. OpenOCD 0.12.0에서는 `$xPSR`이고 그 뒤의 개발 버전에서는 `$xpsr`입니다. GDB는 대소문자를 구분합니다.

### RTOS의 태스크를 스레드로

RTOS를 쓰면 `backtrace`는 지금 실행 중인 태스크만 보여 줍니다. OpenOCD에 다음 설정을 더하면 모든 태스크가 스레드로 보입니다. 기본은 꺼져 있습니다.

```text
$_TARGETNAME configure -rtos auto
```

`info threads`로 태스크를 보고, `thread 3`과 `backtrace`로 그 태스크가 어디서 기다리는지 봅니다. FreeRTOS라면 정해진 심벌이 ELF에 있어야 합니다. 필요한 심벌과 안 될 때 볼 곳은 [Embedded Debugging 7장](/blog/tools/debugging/embedded/chapter07-rtos-troubleshooting)에 있습니다.

### 주변장치 레지스터를 이름으로

SVD(System View Description)는 칩의 레지스터 이름과 주소를 적은 파일입니다. GDB에서는 [PyCortexMDebug](https://github.com/bnahill/PyCortexMDebug)로 읽습니다. 이 확장은 Python을 지원하는 GDB가 필요합니다.

```text
(gdb) source /path/to/gdb.py
(gdb) svd_load STM32F407.svd
(gdb) svd USART1 SR
```

읽기만 해도 값이 바뀌는 레지스터에 주의합니다. USART의 `DR`을 디버거로 읽으면 펌웨어가 읽을 바이트를 가져가 버립니다.

### 멈추지 않고 출력 보기

SWO(Serial Wire Output)는 핀 하나로 로그를 내보내는 기능입니다. OpenOCD에서는 이 신호를 만드는 TPIU(Trace Port Interface Unit)를 설정합니다.

```bash
openocd -f interface/stlink.cfg -c "transport select hla_swd" -f target/stm32f4x.cfg \
  -c "stm32f4x.tpiu configure -protocol uart -output :3344" \
  -c "stm32f4x.tpiu configure -traceclk 168000000 -pin-freq 2000000" \
  -c "stm32f4x.tpiu enable"
```

펌웨어는 CMSIS의 `ITM_SendChar()`로 글자를 씁니다. 이 함수가 쓰는 ITM(Instrumentation Trace Macrocell) 0번 포트는 OpenOCD가 자동으로 켭니다. `-traceclk`에는 실제 코어 클록을 넣습니다. 위 값은 168 MHz로 설정한 경우입니다. 다르면 전송 속도가 어긋나 글자가 깨집니다. 3344번 포트로 나오는 바이트는 ITM 패킷이므로 `itmdump`로 풀어야 글자가 됩니다.

J-Link가 있다면 RTT(Real-Time Transfer)도 쓸 수 있습니다. 핀을 쓰지 않고 RAM의 버퍼를 프로브가 읽어 갑니다. 방법별 차이는 [Embedded Debugging 6장](/blog/tools/debugging/embedded/chapter06-trace)에서 비교합니다.

### VS Code에서

cortex-debug 확장은 OpenOCD와 GDB를 대신 띄워 줍니다. 설정은 터미널에서 쓴 것과 같습니다.

```json
{
    "version": "0.2.0",
    "configurations": [{
        "name": "Cortex Debug",
        "type": "cortex-debug",
        "request": "launch",
        "executable": "build/firmware.elf",
        "servertype": "openocd",
        "configFiles": [
            "interface/stlink.cfg",
            "target/stm32f4x.cfg"
        ],
        "svdFile": "STM32F407.svd"
    }]
}
```

`servertype`에 `pyocd`나 `jlink`를 넣어 서버를 바꿀 수 있습니다. `svdFile`은 레지스터 창이 읽는 파일입니다. 터미널에서는 되는데 편집기에서 안 되는 경우는 [GDB 프런트엔드 비교](/blog/tools/debugging/gdb-extension/chapter06-frontends)에서 가립니다.

### 굽고 확인하기를 스크립트로

버그를 고친 뒤에는 같은 시험을 자동으로 반복합니다. 아래 스크립트는 OpenOCD가 준비될 때까지 기다리고, 코어를 멈추고 펌웨어를 굽습니다. 그다음 UART에 쌓인 글자를 버리고 리셋합니다. 새 펌웨어가 `ALL PASS` 한 줄을 내보내야 성공입니다.

순서와 명령을 넘기는 방식이 모두 중요합니다. UART를 먼저 비우면 아직 돌고 있던 옛 펌웨어의 `ALL PASS`를 새 결과로 착각합니다. GDB 명령을 `-ex`로 여러 개 넘기면 `load`가 실패해도 다음 명령으로 넘어가고, 마지막 명령이 성공하면 종료 코드는 0입니다. 그래서 명령을 파일에 적어 `-x`로 넘깁니다. 이때는 첫 오류에서 멈춥니다.

> ⚠️ 이 스크립트는 연결된 보드의 Flash를 덮어씁니다. 보드가 여러 개라면 프로브와 포트를 구분해 지정합니다.

<details>
<summary><code>flash_and_test.py</code> — 굽기, 출력 수집, 판정, 정리</summary>

```python
# flash_and_test.py — bounded readiness/capture; pyserial required
import argparse
import pathlib
import socket
import subprocess
import tempfile
import threading
import time
import serial

p = argparse.ArgumentParser()
p.add_argument("--port", required=True)
p.add_argument("--elf", required=True)
p.add_argument("--openocd", default="openocd")
p.add_argument("--gdb", default="arm-none-eabi-gdb")
a = p.parse_args()
if not pathlib.Path(a.elf).is_file():
    raise SystemExit("ELF not found")
stop = threading.Event()
lines = []
with tempfile.TemporaryDirectory() as directory, (pathlib.Path(directory)/"server.log").open("w") as log, serial.Serial(a.port, 115200, timeout=0.1) as uart:
    server = subprocess.Popen([a.openocd, "-f", "interface/stlink.cfg", "-f", "target/stm32f4x.cfg"],
                              stdout=log, stderr=subprocess.STDOUT)
    reader = None
    try:
        deadline = time.monotonic() + 10
        while True:
            if server.poll() is not None:
                raise RuntimeError("OpenOCD exited before ready")
            text = (pathlib.Path(directory)/"server.log").read_text(errors="replace")
            if "Listening on port 3333 for gdb connections" in text:
                with socket.create_connection(("127.0.0.1", 3333), timeout=1):
                    break
            if time.monotonic() >= deadline:
                raise TimeoutError("OpenOCD readiness timeout")
            time.sleep(0.05)
        def capture():
            deadline = time.monotonic() + 30
            pending = b""
            while not stop.is_set() and time.monotonic() < deadline:
                pending += uart.read(1024)
                if len(pending) > 4096 or len(lines) > 1000:
                    lines.append("CAPTURE ERROR")
                    return
                while b"\n" in pending:
                    raw, pending = pending.split(b"\n", 1)
                    line = raw.decode("utf-8", errors="replace").strip()
                    if line:
                        lines.append(line)
                        if line in ("ALL PASS", "ALL FAIL"):
                            return
        def run_gdb(name, *commands):             # -x stops at the first failing command
            script = pathlib.Path(directory)/name
            script.write_text("\n".join(("set remotetimeout 5",
                "target extended-remote 127.0.0.1:3333") + commands + ("disconnect",)) + "\n")
            subprocess.run([a.gdb, "-nx", "-batch", "-x", str(script)], check=True, timeout=20)
        run_gdb("flash.gdb", "monitor reset halt", "load " + str(pathlib.Path(a.elf).resolve()))
        uart.reset_input_buffer()             # core is halted: drop what the old firmware sent
        reader = threading.Thread(target=capture)
        reader.start()                        # capture before the new firmware runs
        run_gdb("run.gdb", "monitor reset run")
        reader.join(timeout=31)
        if reader.is_alive() or "ALL PASS" not in lines or "ALL FAIL" in lines:
            raise RuntimeError("missing or failed test result: " + repr(lines))
        print("ALL PASS")
    finally:
        stop.set()
        if reader is not None:
            reader.join(timeout=1)
        if server.poll() is None:
            server.terminate()
            try:
                server.wait(timeout=3)
            except subprocess.TimeoutExpired:
                server.kill()
                server.wait()

```

</details>

```bash
python3 flash_and_test.py --port /dev/ttyUSB0 --elf build/firmware.elf
```

실패로 처리하는 경우는 네 가지입니다. OpenOCD가 먼저 죽거나, GDB가 오류로 끝나거나, `ALL FAIL`이 나오거나, 30초 안에 결과가 없을 때입니다. 굽기 실패는 GDB 오류에 들어갑니다. 진짜 Arm GDB 15.2와 가짜 OpenOCD로 성공, 네 가지 실패, 굽기 실패, 옛 펌웨어가 `ALL PASS`를 보낸 경우를 돌렸고, 성공만 0으로 끝났습니다. 실제 보드로는 돌리지 않았습니다.

## 정리

- 범인을 모르는 값의 변화는 코드 검색보다 watchpoint가 빠릅니다. 이름을 쓰지 않고 덮는 코드도 잡습니다.
- 멈춘 줄이 아니라 그 앞의 저장 명령을 봅니다. 그다음 `backtrace`로 잘못된 인자를 넘긴 곳까지 올라갑니다.
- 자주 바뀌는 변수에는 조건을 겁니다. 쓰기마다 코어가 멈추므로 타이밍 버그에는 맞지 않습니다.
- 값은 바뀌는데 watchpoint가 조용하면 ELF가 맞는지 확인하고, 맞으면 DMA를 의심합니다.

다음 편은 [하드폴트 분석](/blog/embedded/modern-recipes/part10-04-hardfault-analysis)입니다. 덮인 값이 포인터였다면 엉뚱한 주소에 접근해 HardFault로 끝납니다. 그때 남은 기록에서 시작하는 방법을 다룹니다.

## 참고 자료

- [GDB: Setting Watchpoints](https://sourceware.org/gdb/current/onlinedocs/gdb.html/Set-Watchpoints.html) — `watch`가 멈추는 조건, 소프트웨어 watchpoint, 지역 변수
- [OpenOCD User's Guide](https://openocd.org/doc/html/GDB-and-OpenOCD.html) 0.12.0 — GDB와 연결, 비교기 개수, RTOS 지원
- [Armv7-M Architecture Reference Manual](https://developer.arm.com/documentation/ddi0403/latest/) DDI 0403E.e C1.8.1 — watchpoint에서 멈추는 위치
- [Cortex-M4 Technical Reference Manual](https://developer.arm.com/documentation/ddi0439/latest/) DDI 0439 8장 — breakpoint와 watchpoint의 개수

## 관련 항목

- [10-02: JTAG·SWD 안 붙을 때](/blog/embedded/modern-recipes/part10-02-jtag-swd) — OpenOCD가 칩을 찾지 못하는 경우
- [10-08: 메모리 오염 진단](/blog/embedded/modern-recipes/part10-08-memory-corruption) — 디버거 없이 덮어쓰기를 잡는 방법
- [GDB의 breakpoint와 watchpoint](/blog/tools/debugging/gdb-lldb/chapter05-breakpoints-watchpoints) — 하드웨어와 소프트웨어 방식의 속도 차이
