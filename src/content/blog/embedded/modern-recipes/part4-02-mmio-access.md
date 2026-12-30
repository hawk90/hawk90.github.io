---
title: "MMIO 레지스터 직접 접근 — volatile·Memory Map·Aliasing 분석"
slug: "embedded/modern-recipes/part4-02-mmio-access"
date: 2026-04-13T09:36:00
description: "디버그 빌드에서 켜지던 LED가 -O2에서는 꺼져 있고, 인터럽트가 바꾼 핀은 가끔 되돌아갑니다. 컴파일러가 만든 명령을 직접 보며 레지스터 접근이 지워지고, 쪼개지고, 덮이는 경우를 찾아 고칩니다."
series: "Modern Embedded Recipes"
seriesOrder: 36
tags: [recipes, bare-metal, mmio]
draft: false
topics: ["embedded"]
---

## 한 줄 요약

> **레지스터에 쓰는 C 한 줄이 버스에서도 한 번의 쓰기라는 보장은 없습니다.** 컴파일러가 지우거나, 여러 조각으로 나누거나, 읽고 쓰는 사이에 인터럽트가 끼어들 수 있습니다. 셋 다 컴파일된 명령을 보면 찾을 수 있습니다.

## 어떤 상황에서 쓰나

[4-01](/blog/embedded/modern-recipes/part4-01-first-baremetal)에서 STM32F411의 LED를 켰습니다. 이제 드라이버를 직접 써 봅니다. 디버그 빌드에서는 잘 되는데 `-O2`로 바꾸자 LED가 깜빡이지 않습니다. 고치고 나니 이번에는 인터럽트가 켠 핀이 가끔 저절로 꺼집니다. 코드를 아무리 읽어도 맞습니다.

주변장치의 레지스터는 메모리처럼 주소로 읽고 씁니다. 이것을 MMIO(Memory-Mapped I/O)라고 합니다. `0x40020014`에 쓰면 GPIOA의 출력 핀이 바뀝니다. 문제는 **C 컴파일러가 이 주소를 보통 변수로 안다는 것**입니다. 보통 변수라면 결과만 같으면 되니 접근을 줄이고 합쳐도 됩니다. 레지스터는 접근 하나하나가 명령입니다.

그래서 이 글은 C 코드가 아니라 컴파일된 명령을 봅니다. 볼 것은 셋입니다.

| 볼 것 | 어긋나면 |
|---|---|
| **횟수.** 쓴 만큼 `str`이 있고 읽는 만큼 `ldr`이 있는가 | 신호가 안 나가거나 기다림이 안 끝남 |
| **폭.** `ldr`, `str`인가 `ldrb`, `strb`인가 | 레지스터가 조각으로 읽히고 쓰임 |
| **틈.** 읽기와 쓰기가 나뉘어 있는가 | 인터럽트가 바꾼 값이 사라짐 |

`ldr`은 메모리를 레지스터로 읽는 Arm 명령이고 `str`은 쓰는 명령입니다. 끝에 `b`가 붙으면 1바이트, `h`가 붙으면 2바이트입니다. 전체 코드와 명령은 [글 끝](#직접-컴파일해-보기)에 있습니다. 보드 없이 컴파일러만 있으면 따라 할 수 있습니다.

## 핵심 개념

### `volatile`이 막는 것

LED를 켰다 끄는 함수를 둘 만들었습니다. 다른 것은 `volatile` 하나입니다. `u32`는 32비트 `unsigned int`를 줄여 적은 이름입니다. 명령을 짧게 보려고 켜고 끄는 사이의 기다림은 뺐습니다. 실제로 눈에 보이게 깜빡이려면 사이에 [4-01](/blog/embedded/modern-recipes/part4-01-first-baremetal#2-main--led-toggle)의 delay를 넣습니다.

```c
void blink_plain(void)                          // no volatile
{
    u32 *odr = (u32 *)0x40020014;
    *odr = 0x20;
    *odr = 0x00;
}

void blink_volatile(void)
{
    volatile u32 *odr = (volatile u32 *)0x40020014;
    *odr = 0x20;
    *odr = 0x00;
}
```

`-O2`로 컴파일해 쓰는 명령만 추렸습니다.

```text
<blink_plain>:
   4:	str	r2, [r3, #20]
<blink_volatile>:
  12:	str	r1, [r3, #20]
  14:	str	r2, [r3, #20]
```

`volatile`이 없는 쪽은 `str`이 하나입니다. 컴파일러가 보기에 첫 번째 쓰기는 곧바로 덮이니 쓸모가 없습니다. 그래서 켜는 쓰기가 지워졌습니다. `-O0`에서는 둘 다 남으므로 디버그 빌드에서는 드러나지 않습니다.

기다리는 반복문은 더 나쁩니다. UART에 글자가 들어왔다는 표시를 기다리는 코드입니다.

```c
void wait_plain(void)                           // no volatile
{
    u32 *sr = (u32 *)0x40011000;                // USART1 SR
    while ((*sr & (1u << 5)) == 0) { }
}
```

```text
<wait_plain>:
  1e:	ldr	r3, [r3, #0]
  22:	bpl.n	26 <wait_plain+0xa>
  26:	b.n	26 <wait_plain+0xa>
```

중간의 비트 검사와 되돌아가는 명령은 뺐습니다. `bpl.n`은 검사한 비트가 0일 때 `26`번으로 가라는 명령이고, `26`번 줄은 자기 자신으로 뛰는 명령입니다. 한 번 읽어 0이면 **다시 읽지 않고 영원히 돕니다.** 디버거로 보면 표시는 서 있는데 코드는 멈춰 있습니다.

`volatile`은 "이 값은 프로그램 밖에서 바뀔 수 있으니 적힌 대로 접근하라"는 약속입니다. C11은 volatile 객체에 대한 접근을 적힌 순서와 횟수대로 하라고 정합니다(6.7.3p7). 읽기만 해도 뜻이 있는 레지스터에도 필요합니다. STM32F4의 USART는 데이터 레지스터를 읽으면 수신 표시가 지워지는데, 값을 안 쓰는 읽기는 `volatile`이 없으면 사라집니다.

`volatile`이 해 주지 않는 것도 있습니다. **접근의 폭과, 읽고 쓰는 사이의 틈은 그대로입니다.** 다음 두 절이 그것입니다.

### MMIO struct 패턴

레지스터가 많아지면 주소를 하나씩 적는 대신 구조체로 묶습니다. CMSIS 헤더의 방식입니다. CMSIS(Common Microcontroller Software Interface Standard)는 Arm이 정한 헤더의 규칙입니다.

```c
typedef struct {
    volatile uint32_t MODER;     // 0x00
    volatile uint32_t OTYPER;    // 0x04
    volatile uint32_t OSPEEDR;   // 0x08
    volatile uint32_t PUPDR;     // 0x0C
    volatile uint32_t IDR;       // 0x10
    volatile uint32_t ODR;       // 0x14
    volatile uint32_t BSRR;      // 0x18
    volatile uint32_t LCKR;      // 0x1C
    volatile uint32_t AFR[2];    // 0x20, 0x24
} GPIO_TypeDef;

#define GPIOA  ((GPIO_TypeDef *)0x40020000)
```

`volatile`이 멤버마다 붙어 있어 쓰는 쪽에서 빠뜨릴 수 없습니다. ST의 헤더에서는 `__IO`라는 이름으로 적혀 있습니다. 

구조체를 직접 만들 때 흔한 실수는 비어 있는 칸을 빠뜨리는 것입니다. 그 뒤의 레지스터가 모두 4바이트씩 밀립니다. 컴파일할 때 확인하게 해 둡니다.

```c
_Static_assert(offsetof(GPIO_TypeDef, ODR)  == 0x14, "ODR");
_Static_assert(offsetof(GPIO_TypeDef, BSRR) == 0x18, "BSRR");
```

**`packed`는 붙이지 않습니다.** 빈칸이 끼지 않게 하려고 `__attribute__((packed))`를 붙이고 싶어지지만, 이것은 "이 구조체는 아무 주소에나 있을 수 있다"는 뜻도 됩니다. 같은 32비트 쓰기 하나가 이렇게 됩니다.

```c
struct __attribute__((packed)) regs { volatile u32 moder, otyper, ospeedr; };
void speed_packed(struct regs *gpio) { gpio->ospeedr = 0x400; }
```

```text
<speed_packed>:
  56:	ldrb	r2, [r0, #8]
  58:	strb	r3, [r0, #8]
  5c:	ldrb	r1, [r0, #9]
  5e:	strb	r2, [r0, #9]
  60:	ldrb	r2, [r0, #10]
  62:	strb	r3, [r0, #10]
  64:	ldrb	r2, [r0, #11]
  66:	strb	r3, [r0, #11]
```

쓰기 한 번이 **1바이트씩 네 번**이 되었고, 시킨 적 없는 읽기까지 네 번 끼었습니다. 레지스터가 반쯤 바뀐 순간이 세 번 생기고, 읽으면 지워지는 표시가 있었다면 그것도 지워집니다. GCC 14.2와 16.2가 모두 이렇게 만듭니다. 늘 이렇게 나오지는 않습니다. 주소를 `0x40020000`처럼 상수로 적으면 GCC도 `str` 하나를 쓰고, clang은 포인터로 받아도 `str` 하나입니다. 그래서 한 곳에서 괜찮았다고 안심할 수 없습니다. 주소를 인자로 받는 드라이버 함수로 옮기는 순간 바뀝니다. `uint32_t`만 늘어놓은 구조체에는 원래 빈칸이 생기지 않으니 `packed`는 얻는 것도 없습니다.

### Access width와 bit-field

레지스터의 두 비트만 바꾸고 싶을 때 C의 비트 필드(`: 2`)가 편해 보입니다. 핀 1의 모드를 바꾸는 코드를 세 가지로 썼습니다.

```c
struct bits { volatile u32 pin0 : 2, pin1 : 2; };
void mode_bitfield(void) { ((struct bits *)0x40020000)->pin1 = 1; }

struct bits_full { volatile u32 pin0 : 2, pin1 : 2, rest : 28; };
void mode_bitfield_full(void) { ((struct bits_full *)0x40020000)->pin1 = 1; }

void mode_mask(void)
{
    volatile u32 *moder = (volatile u32 *)0x40020000;
    *moder = (*moder & ~(3u << 2)) | (1u << 2);
}
```

| 쓴 방법 | GCC 16.2.0 | clang 23.1.8 |
|---|---|---|
| 비트 필드 | `ldrb`, `strb` (**1바이트**) | `ldr`, `str` |
| 비트 필드, 나머지 28비트도 선언 | `ldr`, `str` | `ldr`, `str` |
| 마스크와 시프트 | `ldr`, `str` | `ldr`, `str` |

`volatile u32`라고 적었는데도 GCC는 1바이트로 읽고 썼습니다. GCC 매뉴얼은 선언하지 않은 비트를 건드리는 쓰기를 만들 수 없기 때문이라고 설명하고, 레지스터라면 모든 비트를 선언하라고 권합니다. 선언된 타입의 폭으로 접근하게 하는 옵션 `-fstrict-volatile-bitfields`를 줘도 이 코드는 GCC 14.2와 16.2에서 그대로 1바이트였습니다. C 표준도 비트의 순서와 접근 폭을 컴파일러에 맡깁니다(6.7.2.1p11). **같은 헤더가 컴파일러에 따라 다른 접근을 만드니 마스크와 시프트로 씁니다.** 셋째 줄만 어디서나 같습니다.

폭이 다르면 왜 문제일까요? 레지스터마다 받아 주는 폭이 정해져 있기 때문입니다. 레퍼런스 매뉴얼의 각 주변장치 레지스터 설명 앞부분에 적혀 있습니다. 4바이트만 받는 레지스터를 좁게 읽어 HardFault가 난 실험은 [Performance Engineering 3-07](/blog/embedded/performance-engineering/part3-07-mmio)에 있습니다. 거꾸로 SPI의 데이터 레지스터처럼 일부러 1바이트로 써야 하는 곳도 있습니다. 어느 쪽이든 **폭은 내가 정해야 합니다.**

### Memory Barrier

횟수와 폭이 맞아도 순서와 시점이 남습니다. Cortex-M은 주변장치 영역(`0x40000000`부터)을 RAM과 다른 종류의 메모리로 다룹니다. 자세한 구분은 [2-05](/blog/embedded/modern-recipes/part2-05-arm-memory-map)에 있고, 여기서는 규칙만 씁니다(DDI 0403E.b A3.7.2).

- **레지스터끼리는 적은 순서대로 갑니다.** `GPIOA`에 쓰고 `USART1`에 쓰면 그 순서입니다. barrier가 필요 없습니다.
- **RAM과 레지스터 사이는 보장되지 않습니다.** RAM의 버퍼를 채우고 DMA에 시작을 쓴다면 사이에 `__DSB()`를 둡니다. 컴파일러도 volatile이 아닌 버퍼 쓰기를 뒤로 옮길 수 있는데, CMSIS의 `__DSB()`는 그것도 막습니다. 자세한 것은 [2-10](/blog/embedded/modern-recipes/part2-10-memory-barrier)에 있습니다.

처음 겪는 사고는 클록입니다. 주변장치의 클록을 켠 바로 다음 명령에서 그 장치를 만지면 아직 준비가 안 됐을 수 있습니다. ST의 HAL은 켠 레지스터를 **한 번 되읽어** 시간을 줍니다.

```c
RCC->AHB1ENR |= RCC_AHB1ENR_GPIOAEN;
(void)RCC->AHB1ENR;                 // read back: the enable has reached the RCC
GPIOA->MODER = (GPIOA->MODER & ~GPIO_MODER_MODER5) | GPIO_MODER_MODER5_0;
```

DSB는 여기에 맞는 도구가 아닙니다. 코어가 기다릴 뿐, 주변장치 안의 준비가 끝났는지는 모릅니다.

## 코드 예제

### 1. 주소를 하나씩 적기

레지스터가 몇 개뿐이면 이것으로 충분합니다. PA5를 출력으로 두고 켰다 끕니다.

```c
#define GPIOA_MODER    (*(volatile uint32_t *)0x40020000)
#define GPIOA_BSRR     (*(volatile uint32_t *)0x40020018)

GPIOA_MODER = (GPIOA_MODER & ~(3u << 10)) | (1u << 10);   // PA5 output
GPIOA_BSRR  = 1u << 5;                                    // PA5 on
GPIOA_BSRR  = 1u << (5 + 16);                             // PA5 off
```

### 2. ST 헤더의 구조체로 쓰기

같은 일을 헤더의 이름으로 합니다. 주소를 직접 적지 않으니 오타가 컴파일 오류로 드러납니다.

```c
#include "stm32f411xe.h"

GPIOA->MODER = (GPIOA->MODER & ~GPIO_MODER_MODER5) | GPIO_MODER_MODER5_0;
GPIOA->BSRR  = GPIO_BSRR_BS5;       // PA5 on
GPIOA->BSRR  = GPIO_BSRR_BR5;       // PA5 off
```

`MODER`를 고치는 줄은 읽고 고쳐서 쓰고, `BSRR` 줄은 쓰기만 합니다. 이 차이가 다음 절의 주제입니다.

### 3. Read-modify-write의 함정

두 번째 고장, 인터럽트가 켠 핀이 꺼지는 문제입니다. main은 PA5를 뒤집고 인터럽트 함수는 PA6을 켭니다.

```c
GPIOA->ODR ^= (1u << 5);            // main
```

```text
<toggle_rmw>:
   2:	ldr	r3, [r2, #20]
   4:	eor.w	r3, r3, #32
   8:	str	r3, [r2, #20]
```

C로는 한 줄이지만 읽고, 고치고, 쓰는 세 명령입니다. 이 사이에 인터럽트가 끼면 이렇게 됩니다.

![main이 ODR에서 00을 읽은 뒤 인터럽트가 PA6을 켜서 ODR이 40이 된다. main은 옛 값으로 만든 20을 그대로 써서 PA6이 사라진다](/images/blog/modern-recipes/diagrams/part4-02-lost-update.svg)

main은 인터럽트가 오기 전에 읽은 값을 들고 있다가 그대로 씁니다. 인터럽트가 올 수 있는 자리를 하나씩 모두 넣어 봤습니다. PC에서 세 명령을 흉내 낸 결과입니다.

```text
ODR ^= PA5 (ldr, eor, str)
  interrupt before ldr  ODR 60  PA6 set
  interrupt ldr | eor   ODR 20  PA6 LOST
  interrupt eor | str   ODR 20  PA6 LOST
  interrupt after str   ODR 60  PA6 set
BSRR = PA5 (one str)
  interrupt before str  ODR 60  PA6 set
  interrupt after str   ODR 60  PA6 set
```

네 자리 가운데 둘에서 잃습니다. 명령 두 개 사이의 짧은 틈이라 드물게만 나고, 디버거로 한 줄씩 멈추며 보면 잘 나지 않습니다.

실제 명령으로도 확인했습니다. QEMU의 Cortex-M4 보드(`mps2-an386`)에서 RAM 변수를 레지스터 대신 두고, main이 60,000번 더하는 동안 SysTick 인터럽트도 같은 변수의 윗부분에 더하게 했습니다.

```text
unlocked: isr=75 isr_seen=30 main_seen=60000 (main expect 60000)
locked  : isr=105 isr_seen=105 main_seen=60000 (main expect 60000)
```

첫 줄에서 인터럽트는 75번 더했는데 남은 것은 30번입니다. 45번이 사라졌습니다. 둘째 줄은 더하는 동안 인터럽트를 막은 것이고 하나도 잃지 않았습니다. 시험에서는 처음에 인터럽트가 늘 켜져 있어 끝에서 바로 켰습니다. 제품 코드에는 아래의 2번처럼 원래 상태로 되돌립니다. 잃는 비율은 시험용 반복문과 QEMU의 시간 설정이 만든 것이라 실제 제품의 빈도로 읽지 않습니다.

막는 방법은 셋이고, 위에서부터 고릅니다.

1. **읽지 않고 쓰는 레지스터를 씁니다.** GPIO에는 BSRR이 있습니다. 아래 16비트에 1을 쓰면 핀이 켜지고 위 16비트에 쓰면 꺼집니다. 0을 쓴 핀은 그대로입니다. `str` 하나라 틈이 없습니다.
2. **그런 레지스터가 없으면 잠깐 인터럽트를 막습니다.** 막기 전의 상태로 되돌려야 합니다. 무조건 켜면, 이미 막아 둔 코드 안에서 불렸을 때 그 보호까지 풀립니다.

   ```c
   uint32_t old = __get_PRIMASK();
   __disable_irq();
   GPIOA->MODER |= 1u << 10;
   __set_PRIMASK(old);
   ```

3. **나눠 쓰지 않습니다.** 초기화는 인터럽트를 켜기 전에 끝내고, 그 뒤에는 한쪽에서만 바꿉니다.

`|=`가 틀리는 경우가 하나 더 있습니다. 1을 쓰면 지워지는 표시 레지스터에 `SR |= flag`를 쓰면, 읽어 온 다른 표시까지 1로 다시 써서 함께 지웁니다. 인터럽트를 막아도 똑같습니다. 이런 레지스터에는 `SR = flag`로 대입합니다. 실험은 [Performance Engineering 3-07](/blog/embedded/performance-engineering/part3-07-mmio)에, STM32의 두 가지 지우는 방식은 [4-05](/blog/embedded/modern-recipes/part4-05-interrupt-handling)에 있습니다.

### 4. Bit-band alias

Cortex-M3와 M4 가운데 일부에는 **비트 하나를 워드 하나처럼 쓰는 별명 주소**(alias)가 있습니다. 별명 주소에 1을 쓰면 버스가 그 비트만 바꾸므로 `str` 하나로 끝납니다. BSRR 같은 레지스터가 없는 곳에서 쓸 수 있습니다.

별명 주소 = 별명 영역의 시작 + 바이트 거리 × 32 + 비트 번호 × 4

F411의 주변장치 별명 영역은 `0x42000000`에서 시작합니다. GPIOA ODR의 5번 비트는 `0x42000000 + 0x20014 × 32 + 5 × 4 = 0x42400294`입니다. 앞의 QEMU 실험에서 main의 쓰기를 별명 주소로 바꿨습니다.

```text
&reg=20000000 alias(bit5)=22000014
after alias write 1: reg=00000020 alias read=1
bit-band: isr=60 isr_seen=60
```

인터럽트의 60번이 모두 남았습니다. 다만 이 기능은 Cortex-M4에서도 칩 회사가 고르는 선택 사항이고 Cortex-M7으로 옮길 코드에는 쓸 수 없습니다. 다른 칩으로 옮길 코드라면 앞의 방법을 씁니다. 별명 주소의 계산과 제한은 [2-05](/blog/embedded/modern-recipes/part2-05-arm-memory-map)에 더 있습니다.

## 고장에서 원인 찾기

| 보이는 것 | 먼저 볼 것 | 고칠 곳 |
|---|---|---|
| `-O0`에서는 되고 `-O2`에서는 안 됨 | 그 함수의 `str` 개수 | `volatile` |
| 표시가 섰는데 기다림이 안 끝남 | 반복문 안에 `ldr`이 있는가, `b.n`이 자기 자신을 가리키는가 | `volatile` |
| 레지스터 접근에서 fault, 또는 일부 비트만 바뀜 | `ldrb`, `strb`가 있는가 | 비트 필드와 `packed`를 없앰 |
| 쓴 값이 전혀 안 들어감 | 디버거로 그 장치의 클록 켜기 비트 | 클록을 켜고 되읽은 뒤 접근 |
| 다른 코드가 바꾼 비트가 가끔 되돌아감 | `ldr`과 `str`이 나뉜 곳을 인터럽트와 같이 쓰는가 | BSRR, 또는 잠깐 막기 |
| 표시 하나를 지웠는데 다른 표시도 사라짐 | `\|=`로 지우는가 | 대입으로 |
| 디버거로 멈추면 표시가 사라짐 | 디버거의 레지스터 창이 읽어서 지움 | 그 장치의 창을 닫고 봄 |

함수 하나의 명령만 보는 방법입니다.

```bash
arm-none-eabi-objdump -d --no-show-raw-insn --disassemble=blink_plain lose.o
```

## 정리

- 접근은 **횟수, 폭, 틈**의 셋으로 봅니다. `volatile`은 횟수만 지킵니다.
- 레지스터 구조체는 `volatile uint32_t`를 늘어놓고 `_Static_assert`로 위치를 확인합니다. `packed`와 비트 필드는 폭을 컴파일러에 맡기게 됩니다.
- 인터럽트와 나눠 쓰는 레지스터는 BSRR처럼 한 번에 쓰는 것을 고르고, 없으면 인터럽트를 잠깐 막습니다.
- 클록을 켠 다음에는 되읽고 나서 장치를 만집니다.

다음 편 [4-03](/blog/embedded/modern-recipes/part4-03-gpio-driver)에서는 여기서 본 MODER와 BSRR을 포함해 GPIO의 레지스터로 드라이버를 만듭니다.

## 직접 컴파일해 보기

```bash
arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -O2 -Wall -Wextra -c lose.c
arm-none-eabi-objdump -d --no-show-raw-insn lose.o
cc -std=c11 -Wall -Wextra gap.c -o gap && ./gap
```

`-O2`를 `-O0`으로 바꿔 `blink_plain`과 `wait_plain`을 다시 보면 사라졌던 접근이 돌아옵니다. 쓰는 컴파일러의 판이 다르면 레지스터 번호나 폭이 다르게 나올 수 있습니다. 그래서 내 컴파일러로 봐야 합니다.

<details>
<summary>lose.c와 gap.c</summary>

```c title="lose.c"
// The same GPIO registers declared in different ways, and one flag to wait for.
typedef unsigned int u32;                       // 32 bits on Arm

void blink_plain(void)                          // no volatile
{
    u32 *odr = (u32 *)0x40020014;
    *odr = 0x20;
    *odr = 0x00;
}

void blink_volatile(void)
{
    volatile u32 *odr = (volatile u32 *)0x40020014;
    *odr = 0x20;
    *odr = 0x00;
}

void wait_plain(void)                           // no volatile
{
    u32 *sr = (u32 *)0x40011000;                // USART1 SR
    while ((*sr & (1u << 5)) == 0) { }
}

struct bits { volatile u32 pin0 : 2, pin1 : 2; };
void mode_bitfield(void) { ((struct bits *)0x40020000)->pin1 = 1; }

struct bits_full { volatile u32 pin0 : 2, pin1 : 2, rest : 28; };
void mode_bitfield_full(void) { ((struct bits_full *)0x40020000)->pin1 = 1; }

struct __attribute__((packed)) regs { volatile u32 moder, otyper, ospeedr; };
void speed_packed(struct regs *gpio) { gpio->ospeedr = 0x400; }

void mode_mask(void)
{
    volatile u32 *moder = (volatile u32 *)0x40020000;
    *moder = (*moder & ~(3u << 2)) | (1u << 2);
}
```

```c title="gap.c"
// Where may an interrupt fall so that its change to a register is lost?
// The three instructions of `ODR ^= PA5` are done one at a time; the interrupt,
// which sets PA6 in the same register, is tried in every gap.
#include <stdio.h>
#include <stdint.h>

static uint32_t odr;
static void isr_plain(void) { odr |= 1u << 6; }

int main(void)
{
    static const char *where[] = {"before ldr", "ldr | eor", "eor | str", "after str"};

    puts("ODR ^= PA5 (ldr, eor, str)");
    for (int gap = 0; gap < 4; gap++) {
        uint32_t r3;
        odr = 0;
        if (gap == 0) isr_plain();
        r3 = odr;                               // ldr
        if (gap == 1) isr_plain();
        r3 ^= 1u << 5;                          // eor
        if (gap == 2) isr_plain();
        odr = r3;                               // str
        if (gap == 3) isr_plain();
        printf("  interrupt %-10s  ODR %02x  PA6 %s\n", where[gap], (unsigned)odr,
               odr & 1u << 6 ? "set" : "LOST");
    }
    puts("BSRR = PA5 (one str)");
    for (int gap = 0; gap < 2; gap++) {
        odr = 0;
        if (gap == 0) isr_plain();
        odr |= 1u << 5;                         // done inside the GPIO, no gap
        if (gap == 1) isr_plain();
        printf("  interrupt %-10s  ODR %02x  PA6 %s\n", gap ? "after str" : "before str",
               (unsigned)odr, odr & 1u << 6 ? "set" : "LOST");
    }
    return 0;
}
```

</details>

QEMU 실험은 보드 지원 파일 셋과 시험 파일 둘입니다. `-icount shift=0`은 명령 하나를 1 ns로 쳐서 매번 같은 결과가 나오게 합니다. 이 옵션이 없으면 횟수가 실행마다 달라집니다.

```bash
FLAGS="-mcpu=cortex-m4 -mthumb -ffreestanding -nostdlib -O2 -T mps2.ld"
arm-none-eabi-gcc $(echo $FLAGS) -o race.elf startup.c race.c
arm-none-eabi-gcc $(echo $FLAGS) -o bitband.elf startup.c bitband.c
qemu-system-arm -M mps2-an386 -nographic -semihosting -kernel race.elf -icount shift=0
qemu-system-arm -M mps2-an386 -nographic -semihosting -kernel bitband.elf -icount shift=0
```

<details>
<summary>mps2.ld, startup.c, uart.h, race.c, bitband.c</summary>

```text title="mps2.ld"
MEMORY { FLASH (rx) : ORIGIN = 0x00000000, LENGTH = 4M
         RAM  (rwx) : ORIGIN = 0x20000000, LENGTH = 4M }
_estack = ORIGIN(RAM) + LENGTH(RAM);
SECTIONS {
  .isr_vector : { KEEP(*(.isr_vector)) } > FLASH
  .text : { *(.text*) *(.rodata*) } > FLASH
  _sidata = LOADADDR(.data);
  .data : { _sdata = .; *(.data*) _edata = .; } > RAM AT > FLASH
  .bss : { _sbss = .; *(.bss*) *(COMMON) _ebss = .; } > RAM
}
```

```c title="startup.c"
#include <stdint.h>
extern uint32_t _estack, _sidata, _sdata, _edata, _sbss, _ebss;
int main(void);
void Reset_Handler(void);
static void Default_Handler(void) { for (;;) {} }
void NMI_Handler(void)        __attribute__((weak, alias("Default_Handler")));
void HardFault_Handler(void)  __attribute__((weak, alias("Default_Handler")));
void SVC_Handler(void)        __attribute__((weak, alias("Default_Handler")));
void PendSV_Handler(void)     __attribute__((weak, alias("Default_Handler")));
void SysTick_Handler(void)    __attribute__((weak, alias("Default_Handler")));
void IRQ_Handler(void)        __attribute__((weak, alias("Default_Handler")));
__attribute__((section(".isr_vector"), used))
void (* const vectors[16 + 32])(void) = {
    (void (*)(void))&_estack, Reset_Handler, NMI_Handler, HardFault_Handler,
    Default_Handler, Default_Handler, Default_Handler, 0, 0, 0, 0,
    SVC_Handler, Default_Handler, 0, PendSV_Handler, SysTick_Handler,
    [16 ... 47] = IRQ_Handler,
};
void Reset_Handler(void) {
    uint32_t *s = &_sidata, *d = &_sdata;
    while (d < &_edata) *d++ = *s++;
    for (d = &_sbss; d < &_ebss; ) *d++ = 0;
    main();
    for (;;) {}
}
```

```c title="uart.h"
#include <stdint.h>
/* CMSDK APB UART0 on QEMU mps2-an385/an386 */
#define UART0_DATA  (*(volatile uint32_t *)0x40004000)
#define UART0_STATE (*(volatile uint32_t *)0x40004004)
#define UART0_CTRL  (*(volatile uint32_t *)0x40004008)
#define UART0_BAUD  (*(volatile uint32_t *)0x40004010)
static inline void uart_init(void) { UART0_BAUD = 16; UART0_CTRL = 1; }
static inline void uart_putc(char c) { while (UART0_STATE & 1) {} UART0_DATA = (uint32_t)c; }
static inline void uart_puts(const char *s) { while (*s) uart_putc(*s++); }
static inline void uart_hex(uint32_t v) { for (int i = 28; i >= 0; i -= 4) uart_putc("0123456789abcdef"[(v >> i) & 0xf]); }
static inline void uart_dec(uint32_t v) { char b[11]; int i = 10; b[i] = 0; do { b[--i] = '0' + v % 10; v /= 10; } while (v); uart_puts(&b[i]); }
static inline void qemu_exit(void) { /* semihosting SYS_EXIT */
    register uint32_t r0 __asm("r0") = 0x18; register uint32_t r1 __asm("r1") = 0x20026;
    __asm volatile ("bkpt 0xab" : : "r"(r0), "r"(r1) : "memory"); }
```

```c title="race.c"
#include <stdint.h>
#include "uart.h"
#define SYST_CSR (*(volatile uint32_t *)0xE000E010)
#define SYST_RVR (*(volatile uint32_t *)0xE000E014)
#define SYST_CVR (*(volatile uint32_t *)0xE000E018)

volatile uint32_t reg;          /* a RAM word that stands in for ODR */
volatile uint32_t isr_count;

void SysTick_Handler(void) {    /* counts in bits 16 and up */
    reg += 0x10000;
    isr_count++;
}

static void run(int locked) {
    reg = 0; isr_count = 0;
    SYST_RVR = 99; SYST_CVR = 0; SYST_CSR = 7;   /* CPU clock, IRQ, enable */
    for (uint32_t i = 0; i < 60000; i++) {
        if (locked) __asm volatile ("cpsid i" ::: "memory");
        reg += 1;                                  /* counts in the low 16 bits */
        if (locked) __asm volatile ("cpsie i" ::: "memory");
    }
    SYST_CSR = 0;
    uint32_t r = reg, n = isr_count;
    uart_puts(locked ? "locked  : " : "unlocked: ");
    uart_puts("isr="); uart_dec(n);
    uart_puts(" isr_seen="); uart_dec(r >> 16);
    uart_puts(" main_seen="); uart_dec(r & 0xffff);
    uart_puts(" (main expect 60000)\n");
}

int main(void) {
    uart_init();
    run(0);
    run(1);
    qemu_exit();
    return 0;
}
```

```c title="bitband.c"
#include <stdint.h>
#include "uart.h"
#define SYST_CSR (*(volatile uint32_t *)0xE000E010)
#define SYST_RVR (*(volatile uint32_t *)0xE000E014)
#define SYST_CVR (*(volatile uint32_t *)0xE000E018)
/* M4 TRM 3.7: bit_word_addr = 0x22000000 + byte_offset*32 + bit*4 */
#define BITBAND_SRAM(addr, bit) \
    (*(volatile uint32_t *)(0x22000000u + (((uint32_t)(addr) - 0x20000000u) * 32u) + (bit) * 4u))

volatile uint32_t reg;
volatile uint32_t isr_count;
void SysTick_Handler(void) { reg += 0x10000; isr_count++; }

int main(void) {
    uart_init();
    uart_puts("&reg="); uart_hex((uint32_t)&reg);
    uart_puts(" alias(bit5)="); uart_hex((uint32_t)&BITBAND_SRAM(&reg, 5)); uart_puts("\n");
    BITBAND_SRAM(&reg, 5) = 1;
    uart_puts("after alias write 1: reg="); uart_hex(reg);
    uart_puts(" alias read="); uart_dec(BITBAND_SRAM(&reg, 5)); uart_puts("\n");

    reg = 0; isr_count = 0;
    SYST_RVR = 99; SYST_CVR = 0; SYST_CSR = 7;
    for (uint32_t i = 0; i < 60000; i++) {
        BITBAND_SRAM(&reg, 5) = 1;
        BITBAND_SRAM(&reg, 5) = 0;
    }
    SYST_CSR = 0;
    uart_puts("bit-band: isr="); uart_dec(isr_count);
    uart_puts(" isr_seen="); uart_dec(reg >> 16); uart_puts("\n");
    qemu_exit();
    return 0;
}
```

</details>

## 참고 자료

- ISO C11 초안 [N1570](https://www.open-std.org/jtc1/sc22/wg14/www/docs/n1570.pdf) 6.7.3p7(`volatile`), 6.7.2.1p11(비트 필드의 순서)
- GCC [Code Gen Options](https://gcc.gnu.org/onlinedocs/gcc/Code-Gen-Options.html): `-fstrict-volatile-bitfields` 항목의 설명
- Arm ARMv7-M Architecture Reference Manual(DDI 0403E.b) A3.7.2(접근 순서), A3.7.3(DSB), Table B3-1(메모리 지도)
- ST [`stm32f411xe.h`](https://github.com/STMicroelectronics/cmsis-device-f4/blob/v2.6.10/Include/stm32f411xe.h), [`stm32f4xx_hal_rcc.h`](https://github.com/STMicroelectronics/stm32f4xx-hal-driver/blob/v1.8.6/Inc/stm32f4xx_hal_rcc.h): 구조체와 클록을 켠 뒤의 되읽기

## 관련 항목

- [2-05: ARM 메모리 맵](/blog/embedded/modern-recipes/part2-05-arm-memory-map) — 주변장치 영역이 RAM과 다르게 다뤄지는 이유
- [2-10: Memory Barrier 실전](/blog/embedded/modern-recipes/part2-10-memory-barrier) — RAM의 버퍼와 장치를 함께 쓸 때의 순서
- [Performance Engineering 3-07: MMIO](/blog/embedded/performance-engineering/part3-07-mmio) — 읽으면 지워지는 표시와 접근 폭을 실제 코어 레지스터로 시험한 결과
- [Embedded C++ 5-01: 레지스터 추상화](/blog/embedded/embedded-cpp/part5-01-register-abstraction) — 이 실수들을 컴파일러가 막게 만드는 법
