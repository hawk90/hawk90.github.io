---
title: "C++ ABI 호환성 — Itanium ABI·name mangling·vtable 레이아웃"
slug: "embedded/embedded-cpp/part1-05-abi-compatibility"
date: 2026-04-28T09:05:00
description: "C로 된 모터 라이브러리를 C++에서 부르자 처음에는 링크가 실패하고, 고친 뒤에는 500 ms가 47105 ms로 전달됐습니다. 이름, 호출 규약, 구조체 배치 가운데 링커가 잡아 주는 것과 놓치는 것을 나누고, 놓치는 것은 빌드에서 멈추게 합니다."
series: "Embedded C++ for Real Systems"
seriesOrder: 5
tags: [cpp, c, embedded, abi, name-mangling, extern-c, calling-convention]
type: tech
topics: ["embedded"]
---

## 한 줄 요약

> **링크가 됐다고 C와 C++가 서로를 바르게 읽는 것은 아닙니다.** 링커는 이름을 맞추고 일부 옵션만 비교합니다. 구조체의 크기와 필드 위치는 두 언어가 함께 읽는 헤더에 `static_assert`로 적어 둡니다.

## 어떤 문제를 푸는가

모터 드라이버 회사가 C 라이브러리를 줬습니다. 설정을 구조체에 담아 함수 하나를 부르면 됩니다.

```c title="motor.h"
#ifndef MOTOR_H
#define MOTOR_H
#include <stdint.h>

typedef struct {
    uint8_t  channel;
    uint16_t ramp_ms;
    uint32_t max_rpm;
} MotorConfig;

void motor_start(const MotorConfig *config);

#endif
```

우리 펌웨어는 C++입니다. 같은 파일에서 무선 프레임도 쓰므로 헤더 두 개를 포함하고, 채널 1을 500 ms에 걸쳐 3000 rpm까지 올리라고 부릅니다.

```cpp title="main.cpp"
#include "radio_frame.h"
#include "motor.h"

static const MotorConfig config{1, 500, 3000};

int main() { motor_start(&config); }
```

두 번 어긋납니다. 처음에는 링크가 실패합니다. 고치고 나면 링크도 되고 경고도 없는데, 라이브러리가 받은 값이 이렇습니다.

```text
ch 1, ramp 47105 ms, max 11 rpm
```

두 문제 모두 ABI가 어긋나서 생깁니다. ABI(Application Binary Interface)는 따로 컴파일한 파일들이 기계어 수준에서 지키는 약속입니다. 여기서는 세 가지를 봅니다.

| 약속 | 어긋나면 |
| --- | --- |
| 함수의 이름을 오브젝트 파일에 어떻게 적는가 | 링크 오류 |
| 인자와 반환값을 어느 레지스터로 주고받는가 | 링크 오류가 나거나, 조용히 틀린 값 |
| 구조체의 필드가 몇 번째 바이트에 있는가 | 조용히 틀린 값 |

보드가 없어도 PC에서 그대로 재현됩니다. 이 글의 `motor.c`는 받은 값을 화면에 찍기만 하는 대역입니다.

```c title="motor.c"
#include <stdio.h>
#include "motor.h"

void motor_start(const MotorConfig *config) {
    printf("ch %u, ramp %u ms, max %lu rpm\n", (unsigned)config->channel,
           (unsigned)config->ramp_ms, (unsigned long)config->max_rpm);
}
```

## 첫 번째: 이름이 달라 링크가 실패한다

C 파일은 C 컴파일러로, C++ 파일은 C++ 컴파일러로 만들어 링크합니다. `motor.h`에 빠진 것이 있어 여기서 멈춥니다. `radio_frame.h`는 뒤에서 봅니다.

```bash
arm-none-eabi-gcc -std=c11   -mcpu=cortex-m4 -mthumb -Wall -Wextra -c motor.c  -o motor.o
arm-none-eabi-g++ -std=c++17 -mcpu=cortex-m4 -mthumb -Wall -Wextra -c main.cpp -o main.o
arm-none-eabi-g++ -mcpu=cortex-m4 -mthumb --specs=nano.specs --specs=nosys.specs main.o motor.o
```

```text
main.cpp:(.text+0x6): undefined reference to `motor_start(MotorConfig const*)'
```

`motor.c`에 분명히 있는 함수가 없다고 합니다. 두 오브젝트가 적어 둔 이름을 보면 이유가 나옵니다. `U`는 다른 파일에서 찾아야 하는 이름, `T`는 이 파일에 있는 함수입니다.

```text
$ arm-none-eabi-nm motor.o | grep motor
00000000 T motor_start
$ arm-none-eabi-nm main.o | grep motor
         U _Z11motor_startPK11MotorConfig
```

### C++는 이름에 인자의 타입을 넣는다

C++에는 이름이 같고 인자가 다른 함수가 여럿 있을 수 있습니다. 링커가 이들을 구분하도록 컴파일러가 인자의 타입까지 이름에 적는데, 이것을 맹글링(mangling)이라고 합니다. C에는 그런 함수가 없으므로 이름을 그대로 씁니다.

| 소스 | 오브젝트 파일의 이름 |
| --- | --- |
| `int add(int, int)` | `_Z3addii` |
| `double add(double, double)` | `_Z3adddd` |
| `namespace motor { int start(int); }` | `_ZN5motor5startEi` |
| `int Counter::add(int)` | `_ZN7Counter3addEi` |
| `extern "C" int add_c(int, int)` | `add_c` |

이 규칙은 [Itanium C++ ABI](https://itanium-cxx-abi.github.io/cxx-abi/abi.html#mangling)에 적혀 있고, GCC와 Clang이 ARM용으로도 씁니다. 이름은 옛 Intel CPU에서 왔을 뿐 그 CPU 전용은 아닙니다. 반환 타입은 보통 함수의 이름에 들어가지 않습니다. `nm -C`를 쓰면 원래 모양으로 풀어 줍니다.

### `extern "C"`로 C의 이름을 쓴다

C++ 컴파일러에게 "이 함수는 C의 약속을 따른다"고 알려 주면 됩니다. C 컴파일러는 `extern "C"`라는 문법을 모르므로 C++일 때만 보이게 감쌉니다. `__cplusplus`는 C++ 컴파일러만 정의하는 매크로입니다.

```c title="motor.h"
#ifndef MOTOR_H
#define MOTOR_H
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct {
    uint8_t  channel;
    uint16_t ramp_ms;
    uint32_t max_rpm;
} MotorConfig;

void motor_start(const MotorConfig *config);

#ifdef __cplusplus
}
#endif

#endif
```

C와 C++가 함께 읽는 헤더는 모두 이 모양으로 씁니다. ST의 HAL 헤더도 같습니다([stm32f4xx_hal.h v1.8.3](https://github.com/STMicroelectronics/stm32f4xx-hal-driver/blob/v1.8.3/Inc/stm32f4xx_hal.h)). 고칠 수 없는 헤더라면 포함하는 줄을 감쌉니다. 그 방법은 뒤의 `motor_abi.h`에 나옵니다.

`extern "C"` 안에서 쓸 수 없는 것도 있습니다. 이름만 같고 인자가 다른 함수 두 개를 두면 `conflicting declaration of C function`, 템플릿을 두면 `template with C linkage` 오류가 납니다. 둘 다 이름 하나로는 구분할 수 없기 때문입니다. 네임스페이스 안에 두는 것은 되지만 이름에는 남지 않습니다. `namespace motor { extern "C" int stop(); }`의 이름은 그냥 `stop`이라, 다른 네임스페이스의 `extern "C" stop`과 같은 함수가 됩니다.

반대로 C에서 C++ 함수를 부를 때도 같은 헤더 모양을 씁니다. 함수를 정의하는 `.cpp`가 그 헤더를 포함하면 정의에도 C의 이름이 붙습니다.

## 두 번째: 링크는 되는데 값이 다르다

이제 링크가 됩니다. PC용으로 만들어 실행하면 처음에 본 값이 나옵니다. GCC는 `-Wall -Wextra`에서도 조용하고, 두 오브젝트의 이름은 똑같습니다.

```text
$ gcc-16 -std=c11 -Wall -Wextra -c motor.c -o motor.o
$ g++-16 -std=c++17 -Wall -Wextra main.cpp motor.o -o app && ./app
ch 1, ramp 47105 ms, max 11 rpm
```

원인은 `main.cpp`가 먼저 포함한 헤더에 있습니다.

```cpp title="radio_frame.h"
#ifndef RADIO_FRAME_H
#define RADIO_FRAME_H
#include <stdint.h>

#pragma pack(push, 1)
struct RadioFrame {
    uint8_t  sync;
    uint16_t length;
    uint32_t crc;
};

#endif
```

`#pragma pack(push, 1)`은 "지금부터 필드 사이를 띄우지 말라"는 뜻입니다. 되돌리는 `#pragma pack(pop)`이 빠졌습니다. 헤더를 포함하면 그 내용이 그대로 이어지므로, 바로 다음에 읽은 `motor.h`의 `MotorConfig`도 띄우지 않은 구조체가 됩니다. `motor.c`는 이 헤더를 모르니 평소대로 `channel` 뒤에 한 바이트를 띄웁니다. 이렇게 비워 둔 바이트를 패딩(padding)이라고 하고, 띄우는 규칙은 [뒤에서](#padding과-alignment) 봅니다.

![C++는 channel, ramp_ms, max_rpm을 오프셋 0, 1, 3에 붙여 쓰고 C는 0, 2, 4에서 읽어, 같은 바이트가 ramp 47105와 max 11로 읽히는 그림](/images/blog/embedded-cpp/diagrams/part1-05-layout.svg)

메모리에 있는 바이트는 그대로인데 읽는 자리가 한 칸씩 다릅니다. C는 마지막 필드를 읽으면서 구조체 밖의 바이트까지 하나 읽었습니다. 여기서는 그 값이 0이라 11이 나왔지만, 다른 값이면 훨씬 큰 rpm이 됩니다.

`main.cpp`에서 두 `#include`의 순서를 바꾸면 값이 맞게 나옵니다. 그래서 헤더를 정리하다 생기거나 사라지는 버그가 됩니다. Clang은 이 실수를 알려 줍니다. 제품을 GCC로 만들더라도 PC에서 Clang으로 한 번 컴파일해 볼 이유가 됩니다.

```text
warning: the current #pragma pack alignment value is modified in the included file [-Wpragma-pack]
warning: unterminated '#pragma pack (push, ...)' at end of file [-Wpragma-pack]
```

### 공유 구조체를 검사하는 패턴

컴파일러의 경고에 기대지 않으려면 두 언어가 합의한 배치를 헤더에 적습니다. 벤더의 헤더는 고치지 않고, 우리 헤더 하나로 감쌉니다.

```c title="motor_abi.h"
#ifndef MOTOR_ABI_H
#define MOTOR_ABI_H
#include <assert.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif
#include "motor.h"
#ifdef __cplusplus
}
#endif

static_assert(sizeof(MotorConfig) == 8, "MotorConfig: size");
static_assert(offsetof(MotorConfig, ramp_ms) == 2, "MotorConfig: ramp_ms moved");
static_assert(offsetof(MotorConfig, max_rpm) == 4, "MotorConfig: max_rpm moved");

#endif
```

`offsetof`는 필드가 몇 번째 바이트에서 시작하는지 알려 줍니다. C11에서는 `<assert.h>`를 포함하면 `static_assert`를 C++와 같은 이름으로 쓸 수 있습니다. 표준 헤더를 `extern "C"` 앞에 두는 이유도 있습니다. 벤더 헤더가 다시 포함하더라도 이미 읽은 뒤라 블록 안으로 들어오지 않습니다.

이 헤더를 **양쪽에서** 읽어야 검사가 됩니다. C++에서는 `motor.h` 대신 이것을 포함하고, C 쪽에는 한 줄짜리 파일을 하나 둡니다.

```c title="motor_abi.c"
#include "motor_abi.h"   // built with the same options as motor.c
```

`main.cpp`의 `motor.h`를 `motor_abi.h`로 바꾸자 C 파일은 통과하고 C++ 파일에서 멈춥니다. 첫 오류만 옮겼습니다. 어느 쪽이 어긋났는지도 나옵니다.

```text
motor_abi.h:15:35: error: static assertion failed: MotorConfig: size
   15 | static_assert(sizeof(MotorConfig) == 8, "MotorConfig: size");
      |               ~~~~~~~~~~~~~~~~~~~~^~~~
motor_abi.h:15:35: note: the comparison reduces to '(7 == 8)'
```

`radio_frame.h`의 구조체 뒤에 `#pragma pack(pop)`을 넣으면 두 파일 모두 빌드되고 `ch 1, ramp 500 ms, max 3000 rpm`이 나옵니다.

벤더가 소스 없이 `.a` 파일만 줬다면 `motor_abi.c`는 우리 컴파일러의 C 쪽만 확인합니다. 그 라이브러리를 만든 옵션은 문서나 벤더에게 확인하고, 쓰기 전에 값을 되돌려 주는 함수로 한 번 대조합니다. 이 검사는 바이트 순서나 값의 단위도 봐 주지 않습니다.

### `virtual`이 있는 구조체는 넘기지 않는다

C++에서 `virtual` 함수를 하나 넣으면 필드의 자리가 밀립니다. GCC에 `-fdump-lang-class`를 주면 배치를 볼 수 있습니다.

```cpp
struct Drawable {
    int x, y;
    virtual void draw();
};
```

```text
Vtable for Drawable
Drawable::_ZTV8Drawable: 3 entries
0     (int (*)(...))0
4     (int (*)(...))(& _ZTI8Drawable)
8     (int (*)(...))Drawable::draw

Class Drawable
   size=12 align=4
```

`Vtable for Drawable` 아래의 세 줄은 표의 칸입니다. 앞의 두 칸은 여러 클래스를 상속할 때 객체의 시작을 찾는 값과 타입 정보의 주소이고, 셋째 칸이 `draw()`의 주소입니다([Part 1-04](/blog/embedded/embedded-cpp/part1-04-code-size-analysis#워크플로-4--vtable-크기-추적)). 객체 쪽도 달라집니다. `int` 두 개는 8바이트인데 Cortex-M4에서 12바이트가 됐습니다. 맨 앞에 숨은 포인터 vptr이 들어가기 때문입니다. vptr은 이 타입의 가상 함수 주소를 모은 표(vtable)를 가리킵니다. C가 이 메모리를 `x`, `y`만 있는 구조체로 읽으면 `x` 자리에서 vptr을 읽습니다.

C와 나누는 구조체에는 `virtual`을 쓰지 않습니다. C++ 파일에서 `static_assert(std::is_standard_layout_v<Drawable>);`을 적어 두면 `virtual`이 들어온 순간 빌드가 멈춥니다. [표준 배치](https://timsong-cpp.github.io/cppwp/n4659/class#7) 타입인지 묻는 검사입니다. 이것은 "C에도 있을 수 있는 모양인가"를 볼 뿐이라, `pack`으로 어긋난 구조체도 통과합니다. 크기와 오프셋 검사를 대신하지 못합니다.

## 세 번째: 인자가 오가는 레지스터

함수를 부르는 쪽과 불리는 쪽은 인자를 어디에 둘지도 약속합니다. 이것이 호출 규약(calling convention)입니다. 32비트 ARM의 규약은 [AAPCS32](https://github.com/ARM-software/abi-aa/blob/2024Q3/aapcs32/aapcs32.rst)에 있고, 정수와 포인터는 이렇게 다닙니다.

| 레지스터 | 역할 |
| --- | --- |
| `r0`~`r3` | 앞쪽 인자. 넘치는 인자는 스택에 둠 |
| `r0`, `r1` | 반환값. 32비트까지는 `r0` 하나, 64비트는 둘 다 |
| `r4`~`r8`, `r10`, `r11`, `sp` | 불린 함수가 원래 값으로 돌려놓아야 함 |
| `r9` | 플랫폼이 정함 |
| `r12` | 자유롭게 써도 됨 |
| `lr` | 돌아갈 주소 |

C와 C++ 컴파일러는 같은 규약을 쓰므로 보통 신경 쓸 일이 없습니다. 멤버 함수도 마찬가지인데, 인자가 하나 숨어 있을 뿐입니다.

```cpp
class Counter {
public:
    int add(int x);
private:
    int value;
};
int Counter::add(int x) { return value + x; }
```

```text
<_ZN7Counter3addEi>:
    ldr     r0, [r0, #0]
    add     r0, r1
    bx      lr
```

`x`가 `r0`이 아니라 `r1`에 있습니다. `r0`에는 객체의 주소 `this`가 왔습니다. 그래서 멤버 함수의 주소는 C의 함수 포인터 자리에 넣을 수 없습니다.

### 소수를 넘기는 자리는 옵션이 정한다

`float`은 옵션에 따라 자리가 달라집니다. `float motor_ratio(float percent)`가 `percent * 0.01f`를 돌려줄 때 만들어지는 명령입니다.

```text
# -mfloat-abi=hard -mfpu=fpv4-sp-d16      # -mfloat-abi=soft
vldr      s15, [pc, #8]                   push  {r3, lr}
vmul.f32  s0, s0, s15                     ldr   r1, [pc, #8]
bx        lr                              bl    __aeabi_fmul
                                          pop   {r3, pc}
```

`hard`는 FPU의 `s0`에서 인자를 찾고, `soft`는 `r0`에서 찾습니다. 섞이면 서로 엉뚱한 자리를 읽습니다. `softfp`는 FPU 명령을 쓰면서도 인자는 `r0`로 주고받으므로 `soft`와는 섞을 수 있습니다([GCC ARM 옵션](https://gcc.gnu.org/onlinedocs/gcc-14.2.0/gcc/ARM-Options.html)).

## 링커가 잡는 것과 놓치는 것

`float` 문제는 링커가 잡아 줍니다. ARM용 오브젝트에는 어떤 옵션으로 만들었는지가 적혀 있고 링커가 이를 비교하기 때문입니다. 하지만 모든 약속이 적혀 있지는 않습니다. C 파일과 C++ 파일의 옵션이나 선언을 한 가지씩 일부러 어긋나게 만들어 링크한 결과입니다. GNU ld의 메시지는 핵심만 옮겼습니다.

| 어긋난 것 | 링크할 때 |
| --- | --- |
| `extern "C"` 누락 | 오류. `undefined reference` |
| `-mfloat-abi=hard`와 `soft` | 오류. `uses VFP register arguments, r.o does not` |
| `-fshort-enums`와 `-fno-short-enums` | **경고.** `use of enum values across objects may fail` |
| `-fshort-wchar` 유무 | **경고.** `use of wchar_t values across objects may fail` |
| `#pragma pack`, `packed` | 아무 말 없음 |
| `extern "C"` 함수의 인자 개수나 타입 | 아무 말 없음 |

`enum`의 크기는 놓치기 쉽습니다. `arm-none-eabi-gcc`는 값이 모두 1바이트에 들어가는 `enum`을 1바이트로 만들지만, `-fno-short-enums`를 주면 4바이트입니다. 구조체에 `enum` 필드가 있으면 그 뒤가 모두 밀립니다. 경고로 끝나므로 빌드는 성공합니다. C++라면 `enum class Mode : uint8_t`처럼 크기를 적을 수 있지만 C11에는 없는 문법이라, 공유 구조체의 필드는 `uint8_t`로 두는 쪽이 안전합니다.

마지막 줄은 벤더가 라이브러리를 올렸을 때 생깁니다. 새 라이브러리의 `motor_set(channel, ramp, rpm)`을 옛 헤더의 `motor_set(channel, rpm)`으로 부르면 어떻게 될까요?

```text
ch 1 ramp 3000 rpm 1836902280
```

rpm을 넘긴 자리를 ramp로 읽고, 마지막 인자는 레지스터에 남아 있던 값을 읽습니다. 그래서 rpm은 실행할 때마다 달랐습니다. C++ 함수였다면 이름에 타입이 들어 있어 링크가 실패했을 텐데, `extern "C"`는 그 보호까지 끕니다. **함수를 정의하는 `.c`도 자기 헤더를 포함해야 합니다.** 그래야 선언과 정의가 어긋났을 때 컴파일이 멈춥니다. 라이브러리를 올릴 때는 헤더와 `.a`를 함께 바꿉니다.

받은 `.a`가 어떤 약속으로 만들어졌는지는 직접 읽을 수 있습니다.

```text
$ arm-none-eabi-readelf -A libmotor.a | grep -E 'VFP_args|enum_size|wchar'
  Tag_ABI_PCS_wchar_t: 4
  Tag_ABI_enum_size: small
  Tag_ABI_VFP_args: VFP registers
```

`Tag_ABI_VFP_args: VFP registers`는 `hard`로 만들었다는 뜻입니다. `soft`나 `softfp`면 이 줄이 없습니다. `enum_size`는 `small`이 1바이트부터, `int`가 4바이트입니다.

빌드 스크립트에서는 약속을 바꾸는 옵션과 C++에만 쓰는 옵션을 나눠 적습니다. `arm-none-eabi-gcc`와 `arm-none-eabi-g++`를 고르는 toolchain 파일은 이 예에서 뺐습니다. 그 파일은 `-DCMAKE_TOOLCHAIN_FILE=`로 따로 줍니다.

```cmake title="CMakeLists.txt"
cmake_minimum_required(VERSION 3.20)
project(firmware C CXX)

# These change the ABI: every C and C++ file gets the same ones.
add_compile_options(-mcpu=cortex-m4 -mthumb -mfloat-abi=hard -mfpu=fpv4-sp-d16)

# These are about the C++ language only.
add_compile_options("$<$<COMPILE_LANGUAGE:CXX>:-fno-exceptions;-fno-rtti>")

add_library(motor STATIC motor.c motor_abi.c)      # motor_abi.c checks the C side
add_library(app STATIC main.cpp)
target_compile_features(app PRIVATE cxx_std_17)
target_link_libraries(app PRIVATE motor)
```

링크 경고를 없애겠다고 C 파일을 C++로 컴파일하지는 않습니다. `int* p = malloc(4);`처럼 C에서만 맞는 코드가 오류가 됩니다.

## C에서 C++ 객체를 쓰게 하려면

반대 방향도 있습니다. C로 된 진단 셸이 우리 C++ 객체의 고장 횟수를 읽어야 합니다. C는 클래스의 배치를 모르고 알 필요도 없습니다. 이름만 알려 주고 내용은 숨긴 포인터를 줍니다. 이런 포인터를 불투명 포인터(opaque pointer)라고 합니다.

```c title="fault_log.h"
#ifndef FAULT_LOG_H
#define FAULT_LOG_H
#ifdef __cplusplus
extern "C" {
#endif

typedef struct FaultLog FaultLog;                 /* C sees the name, not the members */

FaultLog *fault_log(void);
int fault_log_count(const FaultLog *log, int channel);   /* -1: no such channel */

#ifdef __cplusplus
}
#endif
#endif
```

C에서 `FaultLog l;`처럼 객체를 직접 만들려 하면 `storage size of 'l' isn't known` 오류가 납니다. 크기를 모르니 배치가 어긋날 일도 없고, C++ 쪽은 멤버를 마음대로 바꿔도 됩니다.

### 콜백에는 객체의 주소를 함께 넘긴다

고장은 모터 라이브러리가 콜백으로 알려 줍니다. 등록할 때 넘긴 `user`를 부를 때 그대로 돌려주는 모양입니다. C 라이브러리의 콜백에서 흔히 봅니다.

```c title="motor_events.h"
#ifndef MOTOR_EVENTS_H
#define MOTOR_EVENTS_H
#ifdef __cplusplus
extern "C" {
#endif

typedef void (*MotorFault)(void *user, int channel);

void motor_on_fault(MotorFault callback, void *user);
void motor_fault_interrupt(int channel);          /* the library's interrupt handler calls this */

#ifdef __cplusplus
}
#endif
#endif
```

이제 C++ 쪽입니다. `extern "C"` 함수가 `user`를 원래 타입으로 되돌려 멤버 함수를 부릅니다.

```cpp title="fault_log.cpp"
#include <array>
#include "fault_log.h"
#include "motor_events.h"

struct FaultLog {
    void add(int channel) {
        if (valid(channel)) ++counts_[channel];
    }
    int count(int channel) const { return valid(channel) ? counts_[channel] : -1; }

private:
    static bool valid(int channel) { return channel >= 0 && channel < 4; }
    std::array<int, 4> counts_{};
};

static FaultLog instance;                         // lives as long as the firmware

extern "C" {

static void on_motor_fault(void* user, int channel) {
    static_cast<FaultLog*>(user)->add(channel);
}

FaultLog* fault_log(void) { return &instance; }

int fault_log_count(const FaultLog* log, int channel) { return log->count(channel); }

}   // extern "C"

void watch_faults() { motor_on_fault(on_motor_fault, &instance); }
```

라이브러리와 셸의 대역을 붙여 채널 1의 고장을 두 번 일으키면 C 셸이 이렇게 읽습니다.

```text
channel 1: 2, channel 9: -1
```

여기서 지킬 것이 다섯입니다.

- **콜백은 `extern "C"` 함수로 둡니다.** `&FaultLog::add`를 넘기면 `this` 때문에 `cannot convert` 오류가 납니다. `static` 멤버 함수와 캡처가 없는 람다는 GCC와 Clang이 경고 없이 받아 줍니다. 그러나 C++ 표준은 C의 함수와 C++의 함수를 [서로 다른 타입](https://timsong-cpp.github.io/cppwp/n4659/dcl.link#1)으로 보므로 다른 컴파일러까지 보장되지는 않습니다.
- **`user`를 받지 않는 콜백이라면** `extern "C"` 함수가 전역 객체를 직접 부릅니다. 여기서는 `instance.add(channel)`처럼 적습니다. 객체가 여럿이면 콜백이 주는 핸들이나 채널 번호로 표에서 찾습니다.
- **객체가 콜백보다 오래 살아야 합니다.** 지역 변수의 주소를 등록하면 함수가 끝난 뒤 사라진 자리를 고칩니다. 객체를 없애야 한다면 먼저 등록을 풀고, 이미 실행 중인 콜백이 끝났는지까지 확인합니다.
- **예외가 C 함수를 지나가게 하지 않습니다.** C 파일은 보통 예외가 지나갈 때 쓰는 정보 없이 컴파일됩니다([`-fexceptions`](https://gcc.gnu.org/onlinedocs/gcc-14.2.0/gcc/Code-Gen-Options.html)). 예외를 켜고 쓰는 프로젝트라면 `extern "C"` 함수 안에서 모두 잡아 오류 코드로 바꿉니다.
- **콜백이 인터럽트에서 불리면** `counts_`는 두 곳에서 동시에 만지는 값이 됩니다. PC 예제는 이것을 다루지 않습니다. 제품에서는 [Part 4-03](/blog/embedded/embedded-cpp/part4-03-lock-free-basics)의 `std::atomic`을 씁니다.

C에 객체를 만들고 지우는 함수까지 준다면 지우는 일도 같은 라이브러리의 함수에 맡깁니다. C++의 `new`로 만든 것을 C의 `free()`로 지우면 안 됩니다.

## Padding과 Alignment

마지막으로 배치가 정해지는 규칙입니다. `uint16_t`는 2의 배수, `uint32_t`는 4의 배수인 주소에 놓입니다. 이것이 정렬(alignment)이고, 자리를 맞추려고 비워 둔 바이트가 패딩(padding)입니다. `MotorConfig`의 `channel` 뒤 한 바이트가 패딩이었습니다. 그래서 순서만 바꿔도 크기가 달라집니다.

```cpp title="pad.cpp"
struct Bad  { char a; int b; char c; int d; };   // 16 bytes
struct Good { int b; int d; char a; char c; };   // 12 bytes
```

어디에 패딩이 들어갔는지는 `-Wpadded`가 알려 줍니다.

```text
$ arm-none-eabi-g++ -mcpu=cortex-m4 -mthumb -Wpadded -c pad.cpp
pad.cpp:1:27: warning: padding struct to align 'Bad::b' [-Wpadded]
pad.cpp:1:42: warning: padding struct to align 'Bad::d' [-Wpadded]
pad.cpp:2:8: warning: padding struct size to alignment boundary with 2 bytes [-Wpadded]
```

`Good`에도 끝에 두 바이트가 남습니다. 배열로 놓았을 때 다음 원소의 `b`를 4의 배수에 맞추려는 것입니다. 순서를 바꾸는 일은 우리 코드 안에서만 쓰는 구조체에 합니다. 벤더의 구조체나 이미 저장된 데이터의 순서를 바꾸면 이 글의 버그를 직접 만드는 셈입니다.

### `packed`와 `#pragma pack`의 위험

`__attribute__((packed))`는 구조체 하나에만 붙으므로 `#pragma pack`처럼 다음 헤더로 새지 않습니다. 경고에서도 차이가 납니다. 두 방법으로 같은 구조체를 만들고 `length`의 주소를 `uint16_t*`로 꺼내 봤습니다.

| 만든 방법 | `return &f.length;`에 대한 GCC와 Clang의 반응 |
| --- | --- |
| `struct __attribute__((packed)) B` | `taking address of packed member … may result in an unaligned pointer value` |
| `#pragma pack(push, 1)` | 경고 없음 |

`f.length`로 직접 읽을 때는 컴파일러가 어긋난 자리임을 알고 맞는 명령을 고릅니다. 포인터로 꺼내면 그 정보가 사라집니다. 코어와 명령에 따라 HardFault가 날 수 있습니다. 통신으로 받은 바이트는 구조체 포인터로 바꾸지 말고 `memcpy`나 바이트 조립으로 읽습니다. 코어별로 무엇이 멈추는지와 읽는 방법의 비교는 [Modern Recipes 8-02](/blog/embedded/modern-recipes/part8-02-memory-alignment)에 있습니다.

## 어긋난 곳 찾기

| 증상 | 먼저 볼 것 |
| --- | --- |
| `undefined reference`에 인자 타입까지 나옴 | C++가 맹글된 이름을 찾는 중. 헤더에 `extern "C"`가 있는지 봄 |
| `undefined reference`에 이름만 나옴 | C의 이름을 찾는 중. 정의한 `.cpp`가 헤더를 포함하는지, 그 파일이나 `.a`를 링크했는지 봄 |
| `uses VFP register arguments` | 메시지에 나온 파일의 `-mfloat-abi`. `readelf -A`로 확인 |
| 첫 필드는 맞고 뒤가 틀림 | 구조체 배치. 양쪽에서 `sizeof`와 `offsetof` 비교 |
| 첫 필드부터 틀리고 큰 수가 나옴 | `virtual`이 들어갔는지, 포인터를 잘못 넘겼는지 |
| 인자가 한 칸씩 밀림 | 헤더와 라이브러리의 버전 |
| 1이 256이나 16777216으로 나옴 | 배치가 아니라 바이트 순서 |

## 정리

- C와 C++가 함께 읽는 헤더는 `extern "C"`로 감쌉니다. 이름과 호출 규약을 맞출 뿐, 구조체 배치와 인자 개수는 검사하지 않습니다.
- 공유하는 구조체는 크기와 필드 위치를 `static_assert`로 적고, 그 헤더를 C와 C++ 양쪽에서 컴파일합니다.
- 링크 경고도 읽습니다. `enum` 크기가 어긋난 것은 오류가 아니라 경고로만 나옵니다.
- C++ 객체는 불투명 포인터로 주고, 콜백에는 `extern "C"` 함수와 객체의 주소를 함께 등록합니다.
- 소스가 없는 라이브러리는 `readelf -A`로 어떤 옵션으로 만들었는지부터 확인합니다.

## 재현에 쓴 파일

ARM용 결과는 Arm GNU Toolchain 14.2.Rel1(GCC 14.2.1), 실행 결과는 Apple Silicon Mac의 g++-16(16.2.0)에서 얻었습니다. ARM용으로 만든 것은 링크와 역어셈블까지만 했고 보드에서 실행하지는 않았습니다. `Drawable`은 포인터가 8바이트인 이 Mac에서는 16바이트입니다.

<details>
<summary>링크 결과표와 콜백에 쓴 나머지 파일</summary>

```cpp title="names.cpp"
int add(int a, int b) { return a + b; }
double add(double a, double b) { return a + b; }
namespace motor { int start(int channel) { return channel; } }
class Counter { public: int add(int x); private: int value; };
int Counter::add(int x) { return value + x; }
extern "C" int add_c(int a, int b) { return a + b; }
namespace motor { extern "C" int stop() { return 0; } }
```

```c title="ratio.h"
#ifdef __cplusplus
extern "C" {
#endif
typedef enum { STOP, RUN } Mode;
typedef struct { Mode mode; unsigned char channel; } Drive;
void motor_drive(const Drive *d);
float motor_ratio(float percent);
#ifdef __cplusplus
}
#endif
```

```c title="ratio.c"
#include "ratio.h"
volatile int seen;
void motor_drive(const Drive *d) { seen = d->mode + d->channel; }
float motor_ratio(float percent) { return percent * 0.01f; }
```

```cpp title="app.cpp"
#include "ratio.h"
const Drive d{RUN, 3};
volatile float r = 5;
int main() { motor_drive(&d); r = motor_ratio(r); return sizeof(Drive); }
```

```bash title="mix.sh"
#!/bin/bash
# usage: ./mix.sh "options for ratio.c" "options for app.cpp"
base="-mcpu=cortex-m4 -mthumb -Os"
arm-none-eabi-gcc $base $1 -c ratio.c -o r.o || exit 1
arm-none-eabi-g++ $base -fno-exceptions $2 -c app.cpp -o a.o || exit 1
arm-none-eabi-g++ $base $2 -nostdlib -Wl,-e,main a.o r.o -lgcc -o mix.elf && echo linked
```

```bash
chmod +x mix.sh
./mix.sh "" "-mfloat-abi=hard -mfpu=fpv4-sp-d16"            # error
./mix.sh "-mfloat-abi=softfp -mfpu=fpv4-sp-d16" ""          # linked
./mix.sh "" "-fno-short-enums"                              # warning, linked
./mix.sh "-fshort-wchar" ""                                 # warning, linked
```

```c title="motor_events.c"
#include "motor_events.h"

static MotorFault saved_callback;
static void *saved_user;

void motor_on_fault(MotorFault callback, void *user) {   /* call before interrupts are on */
    saved_user = user;
    saved_callback = callback;
}
void motor_fault_interrupt(int channel) {
    if (saved_callback) saved_callback(saved_user, channel);
}
```

```c title="shell.c"
#include <stdio.h>
#include "fault_log.h"

void shell_faults(void) {
    const FaultLog *log = fault_log();
    printf("channel 1: %d, channel 9: %d\n", fault_log_count(log, 1), fault_log_count(log, 9));
}
```

```cpp title="faults_main.cpp"
#include "motor_events.h"

extern "C" void shell_faults(void);
void watch_faults();

int main() {
    watch_faults();
    motor_fault_interrupt(1);
    motor_fault_interrupt(1);
    shell_faults();
}
```

```bash
gcc-16 -std=c11 -Wall -Wextra -c motor_events.c shell.c
g++-16 -std=c++17 -Wall -Wextra faults_main.cpp fault_log.cpp motor_events.o shell.o -o faults
./faults
```

인자 개수가 어긋난 예는 아래 두 파일입니다. 일부러 헤더를 나누지 않았습니다.

```c title="new_library.c"
#include <stdio.h>
void motor_set(int channel, int ramp, int rpm) {
    printf("ch %d ramp %d rpm %d\n", channel, ramp, rpm);
}
```

```cpp title="old_caller.cpp"
extern "C" void motor_set(int channel, int rpm);   // from last year's header
int main() { motor_set(1, 3000); }
```

</details>

## 관련 항목

- [Part 1-04: 코드 크기 분석](/blog/embedded/embedded-cpp/part1-04-code-size-analysis) — `nm`의 나머지 옵션과 맵 파일
- [Part 1-01: 임베디드 C++ vs C](/blog/embedded/embedded-cpp/part1-01-cpp-vs-c) — C 프로젝트에 C++ 파일 하나를 처음 섞을 때
- [Part 5-03: Peripheral 추상화](/blog/embedded/embedded-cpp/part5-03-peripheral-abstraction) — 주변장치 드라이버를 C++ 클래스로 만드는 방법
- [Modern Recipes 8-02: 메모리 정렬](/blog/embedded/modern-recipes/part8-02-memory-alignment) — 어긋난 주소에서 멈추는 명령과 안전하게 읽는 방법

## 다음 글

[Part 1-06: 스타트업 코드](/blog/embedded/embedded-cpp/part1-06-startup-code) — 소스를 라이브러리로 옮기거나 LTO를 켰을 때 전역 객체 하나가 0이 되는 버그를 따라갑니다. 생성자가 불리는 순서를 ELF에서 읽고, 순서에 기대지 않게 고칩니다.
