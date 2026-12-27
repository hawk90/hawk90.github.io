---
title: "임베디드 C++ vs C — 런타임·코드 크기·ABI 관점 비교"
slug: "embedded/embedded-cpp/part1-01-cpp-vs-c"
date: 2026-04-28T09:01:00
description: "Cortex-M4에서 C 함수 세 개를 C++로 바꿔 같은 명령이 나오는지 비교하고, 예외 처리와 가상 호출, 라이브러리에서 늘어난 비용을 오브젝트와 링크 결과로 구분합니다."
series: "Embedded C++ for Real Systems"
seriesOrder: 1
tags: [cpp, c, embedded, overhead, zero-cost, comparison]
type: tech
topics: ["embedded"]
---

## 한 줄 요약

> **함수 하나를 바꾼 비용은 그 함수의 명령에서, 라이브러리를 들인 비용은 링크가 끝난 펌웨어에서 찾습니다.**

## 어떤 문제를 푸는가

C로 만든 센서 보드에서 핀 번호를 잘못 쓰는 실수가 반복됩니다. 핀 번호를 C++ 템플릿의 인자로 받아 컴파일할 때 검사하자는 제안이 나왔습니다. 그러자 “핀 하나 켜는데 객체를 만들고 함수를 한 번 더 부르면 느려지지 않을까?”라는 질문이 따라옵니다.

이 질문에 답하려면 먼저 두 코드가 같은 레지스터에 같은 값을 쓰는지부터 봅니다. 그다음 컴파일러가 객체와 함수 호출을 어떻게 처리했는지 확인합니다. 그런데 이 비교를 마친 뒤 펌웨어에 로그 한 줄을 더했더니 플래시가 모자란다면, 그때는 찾아볼 곳이 달라집니다.

흔히 말하는 **추상화의 추가 비용을 없앤다**는 원칙(zero-overhead principle)은 같은 일을 손으로 구현했을 때와 비교합니다. 핀을 켜려면 어느 쪽이든 레지스터에 한 번은 써야 합니다. 이때 클래스를 썼기 때문에 더 남는 일이 있는지가 첫 번째 질문입니다.

## 핀을 켜는 명령이 달라질까

아래 C 코드는 정수에 1을 더하는 함수와 GPIO(General-Purpose Input/Output) 핀을 켜고 끄는 함수 두 개입니다. STM32F407의 A 포트(GPIOA)에는 출력 값을 바꾸는 `BSRR`(Bit Set/Reset Register)가 있습니다. 아래쪽 16비트에 1을 쓰면 해당 핀의 출력 값이 1이 되고, 위쪽에 쓰면 0이 됩니다. 5번 핀이라면 각각 5번과 21번 비트에 1을 씁니다. 레지스터 배치는 [STMicroelectronics RM0090의 GPIO 장](https://www.st.com/resource/en/reference_manual/rm0090-stm32f407-advanced-armbased-32bit-mcus-stmicroelectronics.pdf)을 따릅니다.

> ⚠️ 이 예제는 Cortex-M4용으로 컴파일한 결과만 비교합니다. PC에서 핀 함수를 실행하면 장치 주소에 잘못 접근합니다. 실제 보드에서 실행하려면 해당 보드의 배선, 주변장치 클록과 핀 모드 설정도 필요합니다.

```c title="comparison.c"
typedef unsigned int u32;
_Static_assert(sizeof(u32) == 4, "32-bit MMIO access required");
int add_one(int x) { return x + 1; }
void blink_on(void) { *(volatile u32*)0x40020018u = 1u << 5; }
void blink_off(void) { *(volatile u32*)0x40020018u = 1u << 21; }
```

C++에서는 첫 함수에 `Counter` 객체를 만들고, 핀 함수에는 주소와 핀 번호를 타입에 넣습니다. 기본 빌드에서 `static_assert`는 두 번 쓰입니다. 한 번은 레지스터에 쓸 정수의 크기를, 다른 한 번은 핀 번호를 확인합니다.

```cpp title="comparison.cpp"
using u32 = unsigned int;
static_assert(sizeof(u32) == 4);
struct Counter {
    int value;
    explicit Counter(int v) : value(v) {}
    int add_one() const { return value + 1; }
};
template<unsigned Address, unsigned Pin>
struct Gpio {
    static_assert(Pin < 16, "GPIO pin must be below 16");
    static void on() { *reinterpret_cast<volatile u32*>(Address + 0x18u) = 1u << Pin; }
    static void off() { *reinterpret_cast<volatile u32*>(Address + 0x18u) = 1u << (Pin + 16); }
};
using Led = Gpio<0x40020000u, 5>;
extern "C" int add_one(int x) { Counter c(x); return c.add_one(); }
extern "C" void blink_on() { Led::on(); }
extern "C" void blink_off() { Led::off(); }
#ifdef INVALID_PIN
static_assert(sizeof(Gpio<0x40020000u, 16>) > 0);
#endif
```

두 파일을 각각 컴파일하고 명령이 들어 있는 `.text` 섹션만 뽑습니다. [Clang의 교차 컴파일](https://clang.llvm.org/docs/CrossCompilation.html)에서 `--target`은 코드가 실행될 환경을 지정합니다. 두 빌드 모두 Cortex-M4에 같은 최적화 수준을 적용합니다.

```bash
clang --target=arm-none-eabi -mcpu=cortex-m4 -mthumb -O2 -ffreestanding -std=c11 -c comparison.c -o c.o
clang++ --target=arm-none-eabi -mcpu=cortex-m4 -mthumb -O2 -ffreestanding -std=c++17 -c comparison.cpp -o cpp.o
llvm-objdump -d c.o cpp.o
llvm-objcopy --dump-section .text=c.text c.o
llvm-objcopy --dump-section .text=cpp.text cpp.o
cmp c.text cpp.text
```

Homebrew Clang 23.1.8에서 `cmp`는 아무것도 출력하지 않고 종료 코드 0을 돌려줬습니다. 길이뿐 아니라 세 함수가 들어 있는 `.text`의 바이트까지 같았습니다. C++ 쪽 오브젝트를 `llvm-objdump`로 본 `blink_on`입니다.

```text
00000004 <blink_on>:
       4: 2018         	movs	r0, #0x18
       6: f2c4 0002    	movt	r0, #0x4002
       a: 2120         	movs	r1, #0x20
       c: 6001         	str	r1, [r0]
       e: 4770         	bx	lr
```

앞의 두 줄이 주소 `0x40020018`을 만들고, 다음 두 줄이 `0x20`을 씁니다. `Led::on()`을 부르는 명령은 없습니다. 다른 두 함수도 마찬가지입니다.

| 함수 | C++에서 추가로 보이는 것 | C와 C++에서 똑같이 나온 명령 |
| --- | --- | --- |
| `add_one` | 지역 객체와 생성자, 멤버 함수 | `adds r0, #0x1` 뒤 바로 반환 |
| `blink_on` | `Led::on()` 호출 | `0x40020018`에 `0x20`을 쓰는 `str` 한 번 |
| `blink_off` | `Led::off()` 호출 | 같은 주소에 `0x200000`을 쓰는 `str` 한 번 |

그러면 C++로 바꿔 얻은 것은 무엇일까요? 같은 파일을 아래처럼 컴파일하면 마지막 세 줄이 활성화되어 16번 핀으로 `Gpio`를 만들려고 합니다.

```bash
clang++ --target=arm-none-eabi -mcpu=cortex-m4 -mthumb -O2 -ffreestanding \
    -std=c++17 -DINVALID_PIN -c comparison.cpp -o bad.o
```

이때 `GPIO pin must be below 16`이라는 진단이 나옵니다. 실행 중 검사 명령을 더하지 않고 핀 번호 실수를 빌드 단계에서 잡았습니다. C에서도 `_Static_assert`로 같은 제약을 검사할 수 있습니다. 여기서는 템플릿을 쓰는 모든 핀에 같은 검사를 적용했습니다.

## C에서 이 함수를 그대로 부를 수 있을까

바이트가 같아도 C 코드와 합칠 때는 별도의 약속이 필요합니다. ABI(Application Binary Interface)는 컴파일한 모듈끼리 함수 이름, 인자를 주고받는 법, 데이터 배치 등을 맞추는 규칙입니다. 앞의 C++ 구현에 `extern "C"`를 붙인 이유가 여기에 있습니다.

C 쪽에서 `blink_on()`을 호출하려면 양쪽이 같은 함수를 가리켜야 합니다. 다음 헤더는 C로 컴파일할 때 일반 함수 선언을, C++로 컴파일할 때 [C 언어 연결 지정](https://eel.is/c++draft/dcl.link)을 제공합니다. 실제 프로젝트에서는 이 헤더를 호출부와 구현부 양쪽에 넣고 C와 C++ 구현 중 하나만 링크합니다.

```c title="led.h"
#ifndef LED_H
#define LED_H
#ifdef __cplusplus
extern "C" {
#endif

void blink_on(void);
void blink_off(void);

#ifdef __cplusplus
}
#endif
#endif
```

`llvm-nm c.o cpp.o`로 두 파일에 `blink_on`과 `blink_off`가 같은 이름으로 나오는지 봅니다. 이 두 함수에는 인자도 반환값도 없고 `Gpio` 클래스가 경계 밖으로 나가지도 않습니다. 덕분에 C 쪽에서는 클래스의 크기나 생성 방법을 몰라도 됩니다.

나중에 센서 설정 구조체까지 주고받으면 이름이 맞아도 필드의 위치가 다를 수 있습니다. `extern "C"`가 정렬이나 패딩을 맞춰 주지는 않습니다. 이때는 [Part 1-05 ABI 호환성](/blog/embedded/embedded-cpp/part1-05-abi-compatibility)처럼 양쪽에서 필드 위치와 크기, 호출 규약까지 대조합니다.

## 같은 코드라도 비용이 남는 곳이 다릅니다

핀 예제는 컴파일할 때 주소와 동작이 모두 정해졌습니다. 호출할 함수가 실행 도중에 정해지거나 실패했을 때 정리할 자원이 생기면 살펴볼 곳이 늘어납니다. 아래 그림은 비용을 확인할 곳에 따라 기능을 세 묶음으로 나눕니다. 왼쪽은 손으로 짠 코드와 명령을 비교할 것, 가운데는 객체와 호출을 볼 것, 오른쪽은 라이브러리와 실패 경로까지 볼 것입니다. 왼쪽은 핀 예제에서 확인했으니 오른쪽의 예외 처리, RTTI, iostream을 먼저 재고 가운데의 가상 함수와 `std::function`으로 넘어갑니다. `std::shared_ptr`과 동적 할당은 뒤의 함정 절에서 짚습니다.

![클래스와 템플릿은 명령 비교, 가상 함수와 std::function, shared_ptr은 객체와 호출, 예외와 RTTI, iostream, 동적 할당은 라이브러리와 실패 경로 묶음에 있습니다.](/images/blog/embedded-cpp/diagrams/part1-01-cpp-overhead.svg)

### 1. 예외 처리

`guarded()`의 본문에는 `throw`가 없습니다. 그래도 `work()`를 호출했다가 예외로 빠져나오면 이미 만들어 둔 지역 객체 `g`를 정리해야 합니다. 컴파일러는 이 길을 어디에 남길까요?

다음 파일은 `int`를 던지는 경우, 오류 코드를 돌려주는 경우, 다른 함수를 호출하면서 자원을 관리하는 경우를 한 오브젝트에 담습니다. 나눗셈은 결과가 `int` 범위에 들고 `out`에 쓸 수 있다고 가정합니다. `work()`와 소멸자는 다른 파일에서 제공할 함수입니다.

```cpp title="exc.cpp"
struct Guard { ~Guard(); };
void work();
int divide_exc(int a, int b) { if (b == 0) throw 1; return a / b; }
int divide_code(int a, int b, int* out) { if (b == 0) return -1; *out = a / b; return 0; }
void guarded() { Guard g; work(); }
```

이 절과 뒤의 타입 정보, 가상 함수 예제에는 `arm-none-eabi-g++` 16.2.0을 씁니다. `size -A`는 섹션별 크기를, `nm -u`는 이 파일에서 사용하지만 정의하지 않은 심벌을 보여 줍니다.

```bash
arm-none-eabi-g++ -mcpu=cortex-m4 -mthumb -std=c++17 -Os \
    -fno-rtti -fexceptions -c exc.cpp -o exc.o
arm-none-eabi-size -A exc.o
arm-none-eabi-nm -u exc.o
```

출력에서 관련 부분만 추리면 다음과 같습니다.

```text
section           size
.text               80
.ARM.extab          20
.ARM.exidx          24

U _Z4workv
U _ZN5GuardD1Ev
U __aeabi_unwind_cpp_pr0
U __cxa_allocate_exception
U __cxa_end_cleanup
U __cxa_throw
U __gxx_personality_v0
U _ZTIi
```

`_Z4workv`와 `_ZN5GuardD1Ev`는 앞서 선언만 한 두 함수입니다. `__cxa_throw`처럼 예외를 처리하는 함수도 여기에 섞여 있습니다. 링커는 나중에 이 이름들의 정의를 다른 오브젝트와 라이브러리에서 찾아야 합니다. 따라서 위쪽의 80 B만 보고 예외 처리에 필요한 플래시 용량을 알 수는 없습니다.

`Guard` 선언과 `work()` 선언, 마지막 `guarded()` 정의만 별도 파일에 남기면 `throw`가 없는 함수의 차이를 볼 수 있습니다.

```bash
sed -n '1,2p;5p' exc.cpp > guarded.cpp
for mode in -fexceptions -fno-exceptions; do
  arm-none-eabi-g++ -mcpu=cortex-m4 -mthumb -std=c++17 -Os \
      -fno-rtti $mode -c guarded.cpp -o guarded.o
  arm-none-eabi-size -A guarded.o
done
```

| `guarded()`만 컴파일한 설정 | `.text` | `.ARM.extab` | `.ARM.exidx` |
| --- | ---: | ---: | ---: |
| `-fexceptions` | 26 B | 20 B | 8 B |
| `-fno-exceptions` | 16 B | 없음 | 없음 |

`work()`가 정상 반환하면 `guarded()`를 나갈 때 `g`를 정리합니다. 예외를 던져 호출한 쪽의 처리기로 돌아갈 때도 `g`를 정리해야 합니다. 이렇게 호출 경로를 거슬러 올라가며 지역 객체를 정리하는 과정을 되감기(unwinding)라고 합니다. 이 예제에서 예외 처리를 켜면 `.text`가 10 B 늘고, 되감기에 쓸 정보가 `.ARM.exidx`와 `.ARM.extab`에 합계 28 B 생깁니다.

`throw`가 남아 있는 원래 `exc.cpp`에 `-fno-exceptions`를 주면 `exception handling disabled` 오류가 납니다. 이 경로를 없애려면 호출자가 실패를 받아 처리할 방법도 함께 정해야 합니다. 오류 코드와 `std::optional`, C++23의 `std::expected`를 같은 함수에 적용한 결과는 [Part 3-05](/blog/embedded/embedded-cpp/part3-05-no-exception-design)에 있습니다.

### 2. RTTI

센서 두 개가 모두 `read()`를 지원합니다. 지금 꽂힌 센서가 온도계인지 압력계인지 몰라도 값을 읽을 수 있습니다. 그런데 센서의 구체적인 타입까지 알아내야 한다면 컴파일러가 남긴 타입 정보를 사용합니다. 이것이 RTTI(Run-Time Type Information)입니다.

다음 코드에서 `via_base()`는 두 센서를 모두 받을 수 있고, `via_final()`은 `Temp`만 받습니다. 두 함수를 그대로 둔 채 타입 정보 생성 옵션만 바꿔 보겠습니다.

```cpp title="rtti-layout.cpp"
struct Sensor { virtual int read() const = 0; protected: ~Sensor() = default; };
struct Temp final : Sensor { int read() const override { return 25; } };
struct Press final : Sensor { int read() const override { return 1000; } };
Temp temperature;
Press pressure;
extern "C" Sensor* select_sensor(bool use_temp) {
    return use_temp ? static_cast<Sensor*>(&temperature) : static_cast<Sensor*>(&pressure);
}
extern "C" int via_base(const Sensor& s) { return s.read(); }
extern "C" int via_final(const Temp& t) { return t.read(); }
```

`nm`에서 `_ZTI`로 시작하는 타입 정보, `_ZTS`로 시작하는 타입 이름, `_ZTV`로 시작하는 가상 함수 표를 구분해 봅니다. 마지막 명령은 아래의 가상 함수 비교에도 사용합니다.

```bash
arm-none-eabi-g++ -mcpu=cortex-m4 -mthumb -std=c++17 -Os -fno-exceptions -frtti -c rtti-layout.cpp -o rtti.o
arm-none-eabi-g++ -mcpu=cortex-m4 -mthumb -std=c++17 -Os -fno-exceptions -fno-rtti -c rtti-layout.cpp -o no-rtti.o
arm-none-eabi-size -A rtti.o no-rtti.o
arm-none-eabi-nm -S rtti.o no-rtti.o
arm-none-eabi-objdump -d rtti.o
```

| 설정 | `.rodata`로 시작하는 섹션 합계 | `.text` | `Temp`의 가상 함수 표 |
| --- | ---: | ---: | --- |
| `-frtti` | 77 B | 36 B | 있음 |
| `-fno-rtti` | 24 B | 36 B | 있음 |

읽기 전용 데이터가 53 B 줄었습니다. `.text`는 그대로이고 가상 함수 표도 남았습니다. `.text` 열은 그 이름의 섹션 하나만 센 값입니다. `.text.`로 시작하는 별도 함수 섹션까지 합친 값이나 최종 펌웨어의 크기와는 구분합니다.

따라서 “가상 함수를 호출해야 한다”와 “실행 중에 타입을 판별해야 한다”는 별개의 요구입니다. 예컨대 `Sensor*`에서 `Temp*`로 바꿀 수 있는지 `dynamic_cast`로 확인하려면 런타임 타입 정보가 필요합니다. 단순히 `Temp*`를 기반 타입인 `Sensor*`로 넘기는 데는 필요하지 않습니다. `dynamic_cast`를 없애고 타입을 구분하는 방법은 [Part 3-08 RTTI 없는 설계](/blog/embedded/embedded-cpp/part3-08-no-rtti-design)에서 비교합니다. [GCC(GNU Compiler Collection)의 `-fno-rtti` 설명](https://gcc.gnu.org/onlinedocs/gcc/C_002b_002b-Dialect-Options.html#index-fno-rtti)에는 두 설정을 섞어 빌드할 때의 제약도 나옵니다.

### 3. iostream

센서 값을 출력하는 코드를 처음 넣은 뒤 펌웨어가 커졌다면 맵 파일에서 새로 들어온 라이브러리를 찾습니다. 숫자를 문자열로 바꾸는 코드, 출력 형식과 지역 설정을 처리하는 코드도 함께 들어올 수 있습니다.

같은 문장 `temp=25`를 출력하는 프로그램을 두 가지로 만듭니다.

```cpp title="hello-cout.cpp"
#include <iostream>
int main() { std::cout << "temp=" << 25 << '\n'; }
```

```cpp title="hello-printf.cpp"
#include <cstdio>
int main() { std::printf("temp=%d\n", 25); }
```

이번에는 Arm GNU Toolchain 14.2.Rel1로 Cortex-M4용 실행 파일까지 링크합니다. 앞에서 쓴 Homebrew의 16.2.0에는 `<iostream>` 같은 C++ 표준 라이브러리가 들어 있지 않기 때문입니다. 컴파일러 버전이 다르므로 이 표의 숫자는 표 안에서만 비교합니다. `nosys.specs`는 문자를 실제로 내보내는 `_write()` 등을 빈 함수로 채웁니다. 이 함수들이 구현되지 않았다는 링커 경고가 나오지만 크기를 비교하는 데는 문제가 없습니다. `nano.specs`는 크기를 줄인 C 라이브러리인 newlib-nano를 고릅니다.

```bash
FLAGS="-std=c++17 -mcpu=cortex-m4 -mthumb -Os -ffunction-sections -fdata-sections -Wl,--gc-sections"
arm-none-eabi-g++ $FLAGS --specs=nosys.specs hello-cout.cpp -o cout.elf
arm-none-eabi-g++ $FLAGS --specs=nosys.specs hello-printf.cpp -o printf.elf
arm-none-eabi-g++ $FLAGS --specs=nano.specs --specs=nosys.specs hello-printf.cpp -o printf-nano.elf
arm-none-eabi-size cout.elf printf.elf printf-nano.elf
```

`size` 출력에서 `text` 열만 옮겼습니다.

| 출력 경로 | C 라이브러리 | `text` |
| --- | --- | ---: |
| `std::cout` | newlib | 399,220 B |
| `printf` | newlib | 36,796 B |
| `printf` | newlib-nano | 8,664 B |

같은 문장을 출력하는데 `std::cout`이 362,424 B 더 큽니다. 다만 이 차이를 C++ 언어의 비용으로 읽지는 않습니다. `hello-printf.cpp`도 C++ 파일이고, **`printf`만 쓴 두 프로그램도 라이브러리를 바꾸자 28,132 B가 달라졌습니다.** 크기를 정한 것은 링크된 라이브러리입니다. 프로젝트에서는 같은 내용을 같은 장치에 출력하게 하고, 출력 기능을 끈 기준 빌드와도 비교합니다.

예외를 던지는 프로그램도 출력 경로에 영향을 받습니다. [Part 3-05 예외 없는 C++ 설계](/blog/embedded/embedded-cpp/part3-05-no-exception-design#크기는-무엇이-만드나)에서는 예외를 던지고 잡는 코드는 그대로 두고 종료 메시지를 출력하는 부분을 짧은 함수로 바꿨습니다. `text`가 77,892 B에서 15,017 B로 줄었습니다. 예외를 쓰는 펌웨어가 커졌다고 해서 예외 처리 표부터 지우면 이 원인을 놓칩니다.

### 4. 가상 함수

앞서 남겨 둔 `rtti-layout.cpp`의 두 호출을 봅니다. `via_base()`는 어떤 센서가 들어올지 모르므로 객체에서 가상 함수 표의 주소를 읽고, 표에서 `read()`의 주소를 읽어 그곳으로 분기합니다. 이 경로가 첫 함수의 `ldr` 두 개와 `bx r3`입니다.

```text
00000018 <via_base>:      # const Sensor& s → s.read()
  18:	ldr	r3, [r0, #0]
  1a:	ldr	r3, [r3, #0]
  1c:	bx	r3

0000001e <via_final>:     # struct Temp final, const Temp& t → t.read()
  1e:	movs	r0, #25
  20:	bx	lr
```

`Temp`는 `final`이라 더 파생될 수 없습니다. 컴파일러가 호출할 함수를 확정할 수 있어 두 번째 함수에는 25를 반환하는 명령만 남았습니다. 이런 최적화를 탈가상화(devirtualization)라고 합니다. 첫 함수도 호출하는 곳에서 구체적인 타입이 드러나면 결과가 달라질 수 있습니다.

### 5. `std::function`

센서를 다 읽고 호출할 함수를 저장한다고 하겠습니다. `std::function<int()>`에 서로 다른 람다를 넣어도 호출하는 쪽은 `f()`만 쓰면 됩니다. 이렇게 구체적인 타입을 감추더라도 람다가 붙잡아 둔 값은 어딘가에 저장해야 합니다.

`operator new`를 직접 정의해 람다를 담을 때 몇 번 불리는지 셉니다.

<details>
<summary>할당 횟수를 세는 프로그램 전체</summary>

```cpp title="function-alloc.cpp"
#include <cstdio>
#include <cstdlib>
#include <functional>
#include <new>

static int news = 0;
void* operator new(std::size_t n) {
    ++news;
    if (void* p = std::malloc(n)) return p;
    std::abort();
}
void operator delete(void* p) noexcept { std::free(p); }
void operator delete(void* p, std::size_t) noexcept { std::free(p); }

template <typename F>
void report(const char* name, F lambda) {
    news = 0;
    std::function<int()> f = lambda;
    const int calls = news;   // read before printf can allocate
    std::printf("%-28s sizeof(lambda)=%2zu  operator new calls=%d\n",
                name, sizeof(lambda), calls);
}

int main() {
    std::printf("sizeof(std::function<int()>)=%zu\n", sizeof(std::function<int()>));
    long a = 1, b = 2;
    struct Big { long v[3]; } big{{1, 2, 3}};
    report("no capture", [] { return 1; });
    report("capture 2 x long (16B)", [a, b] { return static_cast<int>(a + b); });
    report("capture Big (24B)", [big] { return static_cast<int>(big.v[0]); });
}
```

</details>

`g++-16 -std=c++17 -O2 function-alloc.cpp -o function-alloc && ./function-alloc`을 macOS arm64에서 실행한 결과입니다.

```text
sizeof(std::function<int()>)=32
no capture                   sizeof(lambda)= 1  operator new calls=0
capture 2 x long (16B)       sizeof(lambda)=16  operator new calls=0
capture Big (24B)            sizeof(lambda)=24  operator new calls=1
```

16 B를 담았을 때는 내부 공간에 들어갔고 24 B를 담았을 때는 한 번 할당했습니다. [libstdc++의 `__stored_locally` 조건](https://gcc.gnu.org/onlinedocs/libstdc++/latest-doxygen/a00710_source.html)에는 크기 외에도 정렬과 저장 위치를 옮겨도 되는지가 들어갑니다. 같은 크기라도 타입에 따라 결과가 달라질 수 있습니다.

포인터가 4 B인 Cortex-M4에서는 경계가 더 낮습니다. `int` 배열을 붙잡는 람다를 Arm GNU Toolchain 14.2.Rel1로 컴파일하니 8 B까지는 `operator new`를 부르는 코드가 없었고 12 B에서 생겼습니다. 할당을 피하려면 값을 여러 개 붙잡는 대신 그 값을 가진 객체의 주소 하나만 붙잡습니다. 이때 객체는 콜백이 끝날 때까지 살아 있어야 합니다. 멤버 함수 하나만 부르면 된다면 [Part 4-02의 `etl::delegate`](/blog/embedded/embedded-cpp/part4-02-etl-library)도 후보입니다. 대상 객체와 중계 함수의 포인터 두 개만 담습니다.

## 코드 크기를 비교할 때 남길 자료

핀을 제어하는 모듈 하나를 바꾸는 상황으로 돌아가겠습니다. C로 만든 기존 버전, C++로 핀만 바꾼 버전, 거기에 로그까지 넣은 버전을 따로 빌드합니다. 한꺼번에 바꾸면 어디에서 늘었는지 알 수 없습니다.

| 비교 | 바꾸는 것 | 차이를 찾을 곳 |
| --- | --- | --- |
| 기존 C와 새 핀 모듈 | 같은 주소에 쓰는 구현 | `objdump -d`에서 호출과 메모리 접근 |
| 새 핀 모듈과 로그 추가 버전 | 출력 한 곳 | 맵 파일에서 처음 들어온 라이브러리와 심벌 |
| 두 펌웨어가 같은 기능을 할 때 | 한 번에 한 컴파일 옵션 | 플래시 적재 크기, 정적 RAM, 실행 중 스택과 힙의 최고 사용량 |

각 빌드마다 도구 버전, 칩, 컴파일·링크 옵션, 링커 스크립트와 최종 ELF(Executable and Linkable Format) 파일을 보관합니다. ELF에는 디버깅 정보와 빈 공간도 있습니다. [Modern Embedded Recipes의 ELF 파일 구조 분석](/blog/embedded/modern-recipes/part3-03-elf-format#파일-크기는-플래시-사용량이-아니다)에서 파일은 16,620 B지만 플래시에 들어가는 부분은 1,704 B입니다.

## 자주 보는 함정과 안티패턴

### 1. 예외를 껐으니 실패도 처리됐다고 생각합니다

`-fno-exceptions`는 `throw`를 오류 코드 반환으로 고쳐 주지 않습니다. 할당 실패처럼 라이브러리 안에서 시작한 오류가 호출자에게 돌아오는지, 프로그램이 멈추는지 확인합니다.

### 2. `std::vector`에 쓸 공간을 미리 잡으면 끝이라고 생각합니다

용량 안에서 원소를 추가하면 벡터 자체의 재할당은 피할 수 있습니다. 그래도 원소가 `std::string`이라면 각 문자열이 별도 공간을 구할 수 있습니다. 운용 중 할당을 금지한다면 원소가 자라는 경로와 용량을 넘었을 때의 동작까지 정합니다.

### 3. 한 번의 간접 호출을 보고 모든 클래스를 바꿉니다

실행 중 센서를 교체해야 하는 곳에는 그 선택을 수행할 코드가 필요합니다. 반대로 보드마다 센서 타입이 빌드 때 정해진다면 [Part 2-08의 정적 다형성](/blog/embedded/embedded-cpp/part2-08-static-polymorphism)과 비교할 수 있습니다. 두 경우 모두 실제 호출 지점의 명령을 봅니다.

### 4. 로그 한 줄마다 같은 비용을 더합니다

첫 로그가 이미 숫자 변환 함수를 가져왔다면 두 번째 로그는 같은 함수를 재사용할 수 있습니다. 반대로 처음으로 부동소수점 출력을 넣으면 새로운 경로가 생길 수 있습니다. 형식 하나를 추가하기 전과 후의 맵을 비교합니다.

### 5. `std::shared_ptr`로 모든 소유권 표현

macOS arm64의 g++-16에서 정수 하나를 소유하는 포인터를 만들 때 `std::shared_ptr<int>(new int(1))`은 `operator new`를 두 번, `std::make_shared<int>(1)`은 한 번 호출했습니다. 객체와 소유자 수를 기록하는 제어 블록의 저장 공간을 따로 구하느냐가 다릅니다.

하지만 두 방식 모두 소유자가 늘고 줄 때 그 수를 관리해야 합니다. 그저 센서 값을 한 번 읽을 함수라면 `const Sensor&`로 빌려주면 됩니다. [Part 3-09 스마트 포인터 선택](/blog/embedded/embedded-cpp/part3-09-smart-pointer-choice)에서는 두 태스크가 같은 데이터를 읽을 때 소유자도 두 명이어야 하는지 따져 봅니다.

### 6. C++ 표준 라이브러리 전부 사용 가능하다고 가정

`-std=c++17`을 받는 컴파일러라도 운영체제 없이 동작하는 환경에 스레드 라이브러리가 있다는 보장은 없습니다. [C++ 작업 초안의 독립 실행 환경 요구사항](https://eel.is/c++draft/compliance)에 있는 헤더 표에는 `<array>`, `<atomic>`, `<optional>`, `<span>`이 있고 `<thread>`, `<filesystem>`, `<chrono>`는 없습니다. 초안은 계속 바뀌므로 사용하는 표준 판본과 함께 읽습니다. 헤더가 있어도 필요한 생성자나 함수가 빠진 경우는 [Part 1-03 런타임 요구사항](/blog/embedded/embedded-cpp/part1-03-runtime-requirements)에서 확인할 수 있습니다.

## 어디까지 C로 남길까

기존 C 드라이버가 잘 동작하고 바꾸고 싶은 곳이 핀 번호 검사뿐이라면, C 코드에 검사를 추가하는 것으로 끝낼 수 있습니다. 제품이 따라야 하는 코딩 규칙이나 인증 절차가 C만 전제한다면, C++ 코드를 검토할 규칙과 도구부터 준비할 수 있는지 확인하고 범위를 정합니다. 여러 보드의 주소와 핀 조합을 같은 방식으로 관리해야 한다면 C++ 구현을 `blink_on()`과 `blink_off()` 뒤에 두고 C 호출부를 유지할 수 있습니다.

부팅 초기에 실행되는 코드는 별도로 봅니다. 예를 들어 전역 객체의 생성자가 핀을 설정하는데 그보다 먼저 인터럽트를 켜면, 핸들러가 아직 설정되지 않은 핀을 쓰게 됩니다. 이런 순서를 보장하기 어려운 구간은 기존의 명시적인 C 초기화 함수를 유지하고, [스타트업 코드](/blog/embedded/embedded-cpp/part1-06-startup-code)가 초기화를 마친 지점부터 새 객체를 사용합니다.

## 정리

핀 번호를 빌드 때 검사하는 선택과 로그 라이브러리를 바꾸는 선택은 서로 독립적입니다. 첫 번째는 같은 주소에 같은 값을 쓰면서 잘못된 핀을 거부하는지로 판단할 수 있습니다. 두 번째는 출력 요구를 맞추고 최종 링크 결과를 비교해야 합니다. 둘을 나누면 펌웨어가 커졌을 때 되돌릴 변경도 작아집니다.

## 1차 자료

- [C++ Core Guidelines의 자원 관리 규칙](https://isocpp.github.io/CppCoreGuidelines/CppCoreGuidelines#S-resource) 중 R.20과 R.21은 단독 소유와 공유 소유를 구분합니다.
- [GCC 코드 생성 옵션](https://gcc.gnu.org/onlinedocs/gcc/Code-Gen-Options.html#index-fexceptions)은 예외를 전달하는 데 필요한 추가 코드와 되감기 정보를 설명합니다.

## 관련 항목

- [Part 1-04 코드 크기 분석](/blog/embedded/embedded-cpp/part1-04-code-size-analysis)에서 맵 파일과 `nm`으로 큰 심벌이 들어온 경로를 찾습니다.
- [Part 1-05 ABI 호환성](/blog/embedded/embedded-cpp/part1-05-abi-compatibility)에서 C와 C++가 같은 구조체를 다르게 읽을 때의 문제를 확인합니다.
- [Part 3-05 예외 없는 설계](/blog/embedded/embedded-cpp/part3-05-no-exception-design)에서 실패를 호출자에게 돌려주는 방법별로 크기와 동작을 비교합니다.

## 다음 글

[Part 1-02 컴파일러 플래그](/blog/embedded/embedded-cpp/part1-02-compiler-flags)에서는 같은 모듈을 두고 최적화와 런타임 옵션을 하나씩 바꿉니다. 섹션이 줄어든 경우와 링크 단계에서 함수가 통째로 사라진 경우를 구별합니다.
