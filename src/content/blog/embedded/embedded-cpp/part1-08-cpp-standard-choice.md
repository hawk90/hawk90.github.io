---
title: "임베디드 C++ 표준 선택 가이드 — C++11/14/17/20/23 트레이드오프"
slug: "embedded/embedded-cpp/part1-08-cpp-standard-choice"
date: 2026-04-28T09:08:00
description: "C++11 펌웨어에서 std::span을 쓰려고 -std를 올립니다. 필요한 기능으로 표준을 고르고, 베어메탈 툴체인에서 링크까지 되는지 재고, 오류 없이 동작만 바뀌는 코드를 찾는 순서를 정합니다."
series: "Embedded C++ for Real Systems"
seriesOrder: 8
tags: [cpp, embedded, standard, cpp11, cpp17, cpp20, cpp23, compiler-support]
type: tech
topics: ["embedded"]
---

## 한 줄 요약

> **필요한 기능이 처음 들어온 표준을 고르고, 그 기능이 내 툴체인에서 링크까지 되는지 확인한 뒤, `-std`만 바꾼 커밋으로 올립니다.**

## 어떤 문제를 푸는가

C++11로 만든 펌웨어가 있습니다. UART 송신 함수는 `send(const uint8_t* data, size_t len)`인데, 버퍼와 다른 길이를 넘기는 실수가 되풀이됩니다. 포인터와 길이를 한 묶음으로 넘기는 `std::span`을 쓰면 나을 것 같습니다. 찾아보니 C++20 기능입니다. 그러면 `-std=c++11`을 `-std=c++20`으로 바꾸면 될까요?

바꾸기 전에 세 가지를 확인해야 합니다.

1. 그 기능이 정말 C++20까지 올려야 얻을 수 있는 것인가
2. 우리 툴체인의 라이브러리에 있고, 보드에 올릴 만한 크기인가
3. 지금 잘 돌아가는 코드가 새 표준에서도 똑같이 동작하는가

세 번째가 가장 까다롭습니다. 컴파일 오류가 나는 코드는 고치면 되지만, **아무 말 없이 다른 함수를 부르게 되는 코드**도 있습니다. 이 글은 세 질문을 차례로 풀고 끝에 올리는 순서를 정리합니다.

보드용 빌드는 [Part 1-03](/blog/embedded/embedded-cpp/part1-03-runtime-requirements#실험-준비)과 같은 Arm GNU Toolchain 14.2.Rel1(GCC 14.2.1)로, PC에서 돌리는 예제는 g++-16으로 합니다.

## 무엇이 필요한지부터 정하기

표준마다 기능이 수십 개씩 들어왔지만 펌웨어를 올리게 만드는 것은 몇 개입니다. 올리지 않고 대신할 방법이 있는지도 함께 봅니다.

| 하려는 일 | 기능 | 처음 들어온 표준 | 올리지 않는다면 |
| --- | --- | --- | --- |
| 포인터와 길이를 한 인자로 | `std::span` | C++20 | 배열이면 `template <size_t N> void send(const uint8_t (&data)[N])` |
| "값이 없음"을 반환 | `std::optional` | C++17 | `bool`을 돌려주고 값은 포인터 인자로 |
| 실패한 이유까지 반환 | `std::expected` | C++23 | [`tl::expected`](/blog/embedded/embedded-cpp/part3-05-no-exception-design#패턴-4--tlexpected-c11-이후)(C++11부터) |
| 템플릿이 받을 타입의 조건 | [concept](/blog/embedded/embedded-cpp/part2-10-concepts) | C++20 | `enable_if`나 `static_assert`([Part 2-09](/blog/embedded/embedded-cpp/part2-09-type-traits)) |
| 타입에 따라 코드 고르기 | `if constexpr` | C++17 | 함수를 나눠 오버로드 |
| 컴파일할 때 표 만들기 | 반복문이 든 `constexpr` 함수 | C++14 | 재귀 `constexpr` 함수, 생성 스크립트 |
| 전역 변수의 실행 중 초기화 막기 | [`constinit`](/blog/embedded/embedded-cpp/part2-05-consteval-constinit) | C++20 | 값을 바꾸지 않을 변수라면 `constexpr` |
| 버린 반환값 경고 | `[[nodiscard]]` | C++17 | GCC·Clang의 `__attribute__((warn_unused_result))` |

앞의 `send()`는 어떨까요? 늘 배열을 통째로 보낸다면 길이를 스스로 알아내는 첫 줄의 템플릿으로 충분하고, C++11에 머물러도 됩니다. DMA 버퍼에서 받은 만큼만 잘라 보내야 한다면 길이가 실행 중에 정해지므로 `std::span`이 맞습니다.

```cpp
// Bad: nothing ties len to the buffer
void send(const std::uint8_t* data, std::size_t len);
send(rx, sizeof(tx));

// Good: C++20, the length travels with the pointer
void send(std::span<const std::uint8_t> data);
send(tx);                                  // the whole array
send(std::span(rx).first(received));       // the part that arrived
```

`std::span`은 메모리를 소유하지 않습니다. 원래 배열이 사라진 뒤까지 보관하면 안 되고, `data[i]`가 범위를 벗어나도 막아 주지 않습니다. 줄어드는 것은 길이를 따로 적는 실수입니다.

이렇게 **필요한 기능이 처음 들어온 표준**이 하한입니다. 이미 도는 펌웨어라면 하한에서 멈춥니다. 더 올려도 얻는 것 없이 확인할 코드만 늘어납니다. 새 프로젝트에는 고칠 옛 코드가 없으니 사정이 다릅니다. 이때는 C++17에서 시작하는 것이 무난합니다. GCC 11부터 15까지의 기본값이고, 안전 분야의 [MISRA C++:2023](https://misra.org.uk/product/misra-cpp2023/)도 C++17을 대상으로 합니다. `std::span`이나 concept을 쓸 계획이고 아래 확인을 통과했다면 처음부터 C++20으로 시작합니다.

## 툴체인에서 링크까지 해 보기

`-std=c++23`을 받아들이는 컴파일러라도 C++23 라이브러리가 모두 있지는 않습니다. 언어 기능은 컴파일러에, `std::span`이나 `std::expected`는 함께 배포된 표준 라이브러리에 들어 있기 때문입니다. 게다가 표준 라이브러리는 운영체제가 있다고 보고 만든 부분이 많습니다.

지원 표를 읽는 것보다 써 보는 편이 빠릅니다. 관심 있는 기능을 한 번씩 부르는 파일을 만듭니다. 결과에 나오는 `text`는 플래시에 들어가는 코드와 상수의 크기(바이트)입니다.

```cpp title="probe.cpp"
#if defined(SPAN)
#include <span>
int numbers[] = {20, 22};
int main() { std::span<int> s(numbers); return s[0] + s[1]; }
#elif defined(EXPECTED)
#include <expected>
volatile int input;
std::expected<int, int> half(int x) { if (x % 2) return std::unexpected(5); return x / 2; }
int main() { auto r = half(input); return r ? *r : r.error(); }
#elif defined(JTHREAD)
#include <thread>
int main() { std::jthread worker([] {}); }
#elif defined(MDSPAN)
#include <mdspan>
int main() {}
#elif defined(FILESYSTEM)
#include <filesystem>
int main() { return std::filesystem::exists("/log"); }
#elif defined(PRINT)
#include <print>
int main() { std::println("t={}", 25); }
#else
int main() {}
#endif
```

```bash title="probe.sh"
#!/bin/bash
# usage: ./probe.sh c++23      compile, link, then print the text size of each feature
CXX="arm-none-eabi-g++ -std=$1 -mcpu=cortex-m4 -mthumb -Os -ffunction-sections -fdata-sections"
for f in BASE SPAN EXPECTED JTHREAD MDSPAN FILESYSTEM PRINT; do
    rm -f $f.o $f.elf
    if ! $CXX -D$f -c probe.cpp -o $f.o > $f.log 2>&1; then
        printf '%-11s %s\n' $f "$(grep -m1 -o 'error: .*' $f.log)"
    elif ! $CXX --specs=nosys.specs -Wl,--gc-sections $f.o -o $f.elf > $f.log 2>&1; then
        printf '%-11s link failed, see %s.log\n' $f $f
    else
        printf '%-11s text %s\n' $f "$(arm-none-eabi-size $f.elf | awk 'NR == 2 { print $1 }')"
    fi
done
```

```text
$ chmod +x probe.sh && ./probe.sh c++23
BASE        text 972
SPAN        text 984
EXPECTED    text 1020
JTHREAD     error: 'jthread' is not a member of 'std'
MDSPAN      error: mdspan: No such file or directory
FILESYSTEM  text 91468
PRINT       text 555180
```

여섯 기능 모두 C++23까지의 표준에 있지만 결과는 네 갈래입니다.

| 결과 | 기능 | 판단 |
| --- | --- | --- |
| 작게 링크됨 | `span`, `expected` | 씁니다. 빈 프로그램보다 12바이트, 48바이트 큽니다 |
| 컴파일 안 됨 | `jthread`, `mdspan` | 이 툴체인에는 없습니다. `jthread`는 스레드를 지원하지 않게 빌드한 라이브러리라서, `mdspan`은 GCC 14에 아직 없어서입니다 |
| 링크되지만 큼 | `print` | 한 줄에 `text`가 약 542 KB(555,180바이트)입니다. 플래시 512 KB 칩에는 들어가지 않습니다 |
| 링크되지만 동작 안 함 | `filesystem` | 물어볼 파일 시스템이 없습니다 |

마지막 줄이 가장 속기 쉽습니다. 링크는 성공했지만 `FILESYSTEM.log`를 보면 링커가 이유를 남겼습니다.

```text
$ grep -o '_stat is not.*' FILESYSTEM.log
_stat is not implemented and will always fail
```

`nosys.specs`가 채워 준 `_stat()`은 언제나 실패하는 빈 함수입니다. [Part 1-03](/blog/embedded/embedded-cpp/part1-03-runtime-requirements#2-stdfilesystem이-링크되니-된다고-생각)에서 이 호출을 실행했을 때는 예외로 끝났습니다. 링크 로그를 버리지 말고 읽습니다.

### 소스에는 기능 매크로로 남깁니다

확인한 결과는 코드에 적어 둡니다. 누군가 `-std`를 낮추거나 라이브러리가 오래된 툴체인으로 바꾸면 첫 줄에서 멈춥니다.

```cpp title="require.h"
#include <version>
#if !defined(__cpp_lib_span) || __cpp_lib_span < 202002L
#error "std::span is required: use -std=c++20 or later"
#endif
```

`<version>` 헤더 자체가 C++20에서 들어왔습니다. 그보다 오래된 라이브러리에서는 헤더가 없다는 오류로 멈추므로, 어느 쪽이든 빌드는 실패합니다.

매크로가 있다는 것은 **헤더에 구현이 있다**는 뜻일 뿐입니다. 이 툴체인은 C++17 모드에서 `__cpp_lib_filesystem`도 `201703`으로 정의합니다. 크기와 동작은 위처럼 링크해 보거나 보드에서 돌려 봐야 압니다.

## 기존 코드에서 걸리는 곳

이제 세 번째 질문입니다. C++11에서 경고 없이 컴파일되던 코드 조각을 한 파일에 모았습니다.

```cpp title="legacy.cpp"
#include <cstdint>

struct Config {
    int baud;
    constexpr int divisor() { return 16000000 / baud; }
};
constexpr Config uart{115200};
int uart_divisor() { return uart.divisor(); }

std::uint32_t read_primask() {
    register std::uint32_t value;
    __asm volatile("mrs %0, primask" : "=r"(value));
    return value;
}

volatile std::uint32_t tick;
void SysTick_Handler() { ++tick; }

volatile std::uint32_t port_out;
void led_on() { port_out |= 1u << 5; }

const char* degree() { return u8"\u00b0C"; }
```

`-std`만 바꿔 가며 다섯 번 컴파일하고 `error`와 `warning` 줄만 봅니다.

```bash
for s in 11 14 17 20 23; do
    echo "== C++$s"
    arm-none-eabi-g++ -std=c++$s -mcpu=cortex-m4 -mthumb -Os -Wall -Wextra \
        -c legacy.cpp -o legacy.o 2>&1 | grep -E 'error|warning'
done
```

| 줄 | C++11 | C++14 | C++17 | C++20, 23 |
| --- | --- | --- | --- | --- |
| `uart.divisor()` | 통과 | **오류** | **오류** | **오류** |
| `register` | 통과 | 통과 | 경고 | 경고 |
| `++tick` | 통과 | 통과 | 통과 | 경고 |
| `port_out \|= …` | 통과 | 통과 | 통과 | 통과 |
| `u8"…"` | 통과 | 통과 | 통과 | **오류** |

하나씩 이유와 고치는 법을 봅니다.

### C++14 — 작은 개선

`constexpr` 함수에서 반복문과 지역 변수를 쓸 수 있게 되고, `auto`를 받는 람다와 `0b1010` 표기가 들어왔습니다. 그 대신 `constexpr` 멤버 함수가 자동으로 `const`가 되던 규칙이 [없어졌습니다](https://eel.is/c++draft/diff.cpp11). `uart`는 상수 객체라 `const`가 아닌 `divisor()`를 부를 수 없습니다.

```text
error: passing 'const Config' as 'this' argument discards qualifiers
```

`constexpr int divisor() const`로 `const`를 직접 붙입니다. 이 표기는 C++11에서도 맞습니다.

### C++17 — register 키워드가 사라집니다

`std::optional`, `std::string_view`, `if constexpr`, `[[nodiscard]]`, 헤더에 정의하는 `inline` 변수가 들어왔습니다. `register`는 [삭제](https://eel.is/c++draft/diff.cpp14)됐습니다. 오래된 코드의 인라인 어셈블리 근처에 남아 있곤 합니다. GCC 14.2는 경고로 넘어가지만 Clang 23.1.8은 같은 줄을 오류로 처리합니다. 키워드만 지우면 됩니다. `register uint32_t v asm("r0")`처럼 특정 레지스터를 지정한 GNU 확장 변수는 다릅니다. 여기서 `register`를 지우면 의미가 바뀌므로 그대로 둡니다.

### C++20 — volatile 증가와 u8 문자열

concept, `std::span`, `constinit`, `std::bit_cast`가 들어왔습니다. 이 파일에서 걸리는 것은 두 가지입니다.

`++tick`은 읽기와 쓰기가 따로 일어나는데 한 동작처럼 보여서, C++20이 쓰지 말라고 표시(deprecated)했습니다. `tick = tick + 1;`로 풀어 쓰면 경고가 사라집니다. 표기만 분명해질 뿐 인터럽트가 사이에 끼어드는 문제는 그대로입니다. `port_out |= …` 같은 비트 연산도 처음에는 함께 표시됐다가 나중에 다시 허용됐습니다. GCC가 바뀐 규칙을 구현한 것은 [13부터](https://gcc.gnu.org/projects/cxx-status.html)입니다. 그보다 오래된 GCC에서 C++20을 켜면 이 줄에도 같은 경고가 붙습니다.

`u8"…"`은 타입이 `const char`에서 `const char8_t`로 [바뀌었습니다](https://eel.is/c++draft/diff.cpp17). 소스 파일과 출력이 모두 UTF-8이면 접두사를 지우고 `"\u00b0C"`로 씁니다.

다른 코드에서는 중괄호 초기화도 걸립니다. `struct Pin { Pin() = delete; int port, num; };`처럼 생성자를 선언한 구조체를 `Pin led{0, 5};`로 채우면 C++17까지는 통과하고 C++20에서는 오류입니다. 생성자를 직접 만들거나 선언을 지웁니다.

### C++23 — 이 파일에서는 새로 걸리는 것이 없습니다

`std::expected`, `std::byteswap`, `if consteval`, 명시적 객체 매개변수(deducing `this`)가 들어왔습니다. `legacy.cpp`의 결과는 C++20과 같았습니다. 다만 GCC 14.2 매뉴얼은 [C++20을 실험적(experimental), C++23을 매우 실험적](https://gcc.gnu.org/onlinedocs/gcc-14.2.0/gcc/C-Dialect-Options.html)이라고 적고, 이후 버전에서 호환되지 않게 바뀔 수 있다고 밝힙니다. 그래서 이 표준으로 미리 빌드해 둔 C++ 라이브러리(`.a`)는 컴파일러를 올릴 때 함께 다시 빌드합니다. [GCC 16.2 매뉴얼](https://gcc.gnu.org/onlinedocs/gcc-16.2.0/gcc/C-Dialect-Options.html)에서는 C++20의 이 문구가 모듈에만 남았고 C++23은 여전히 실험적입니다.

네 곳을 고친 파일은 다섯 표준 모두에서 `-Wall -Wextra -Werror`로 통과했고 `.text`도 바이트까지 같았습니다. `-std`를 올린다고 코드가 커지는 것은 아닙니다. 크기는 새로 부르는 라이브러리에서 늘어납니다.

## 오류 없이 동작이 바뀌는 곳

이번에는 컴파일이 되는 코드입니다. 이 펌웨어는 힙 사용을 한곳에서 관리하려고 `operator new`를 직접 정의했습니다. 여기서는 불린 횟수를 셉니다. `DmaBuffer`는 캐시 라인에 맞추려고 64바이트로 정렬했습니다.

```cpp title="dma.cpp"
#include <cstddef>
#include <cstdio>
#include <cstdlib>
#include <new>
#include <stdlib.h>                                // aligned_alloc without std::

int project_new_calls = 0;
void* operator new(std::size_t size) {
    ++project_new_calls;
    if (void* p = std::malloc(size)) return p;
    std::abort();
}
void operator delete(void* p) noexcept { std::free(p); }
void operator delete(void* p, std::size_t) noexcept { std::free(p); }

#if defined(FIX) && defined(__cpp_aligned_new)
void* operator new(std::size_t size, std::align_val_t alignment) {
    ++project_new_calls;
    const auto a = static_cast<std::size_t>(alignment);
    if (void* p = aligned_alloc(a, (size + a - 1) / a * a)) return p;
    std::abort();
}
void operator delete(void* p, std::align_val_t) noexcept { std::free(p); }
void operator delete(void* p, std::size_t, std::align_val_t) noexcept { std::free(p); }
#endif

struct alignas(64) DmaBuffer { unsigned char data[64]; };

int main() {
    auto* p = new DmaBuffer;
    std::printf("project operator new: %d call(s)\n", project_new_calls);
    delete p;
}
```

```text
$ g++-16 -std=c++14 dma.cpp -o dma14 && ./dma14
project operator new: 1 call(s)
$ g++-16 -std=c++17 dma.cpp -o dma17 && ./dma17
project operator new: 0 call(s)
$ g++-16 -std=c++17 -DFIX dma.cpp -o dmafix && ./dmafix
project operator new: 1 call(s)
```

C++17로 올리자 우리 `operator new`가 불리지 않습니다. C++17은 정렬 요구가 큰 타입을 위해 정렬 값을 함께 받는 `operator new(size_t, align_val_t)`를 [따로 만들었고](https://eel.is/c++draft/diff.cpp14), `new DmaBuffer`는 이제 그쪽을 부릅니다. 우리가 정의하지 않았으니 라이브러리의 것이 링크됩니다. 풀에서 꺼내던 버퍼가 힙에서 나오거나, "초기화 뒤에는 할당 금지"를 지키던 검사가 뚫립니다. 새 표준에서는 경고도 없습니다.

Cortex-M4 빌드도 같습니다. 기본 정렬이 8바이트라 `alignas(16)`부터 해당합니다. `new`로 만드는 함수가 있는 오브젝트에서 부르는 이름을 찾아봅니다.

```text
$ arm-none-eabi-nm -u driver.o | grep -E '_Zn[wa]'
         U _ZnwjSt11align_val_t
```

C++14에서는 `_Znwj`였습니다. 고치는 방법은 `-DFIX` 부분처럼 정렬 값을 받는 `new`와 `delete`도 정의하는 것입니다. `std::aligned_alloc`이라고 쓰면 Arm GNU 14.2.Rel1에서는 `'aligned_alloc' is not a member of 'std'`로 멈춥니다. 이 툴체인의 라이브러리가 그 이름을 `std` 안에 넣지 않았기 때문입니다. `<stdlib.h>`의 이름을 그대로 쓰면 PC와 Cortex-M4 양쪽에서 링크됩니다. 배열을 만든다면 `new[]`는 기본 구현이 `new`를 부르므로 그대로 이어집니다. 옛 코드가 옳았던 것도 아닙니다. C++14의 `operator new(size_t)`는 64바이트 정렬을 모르므로 어긋난 주소를 줄 수 있었습니다. GCC는 그때 이미 경고를 냅니다. `-Wall`에 들어 있습니다.

```text
warning: 'new' of type 'DmaBuffer' with extended alignment 64 [-Waligned-new=]
```

올리고 나면 사라지는 경고입니다. 그래서 **올리기 전 마지막 빌드의 경고부터 읽습니다.**

`u8` 문자열도 받는 함수에 따라 조용히 바뀝니다. `log(const char*)`와 `log(bool)`이 함께 있으면 `log(u8"…")`는 C++17에서 앞의 것을, C++20에서는 뒤의 것을 부릅니다. `const char8_t*`는 `const char*`로 바뀌지 못하지만 모든 포인터는 `bool`로 바뀌기 때문입니다. g++-16과 Clang 23.1.8 모두 `-Wall -Wextra`에서 경고하지 않았습니다. 소스에서 `u8"`를 검색해 확인합니다.

다른 프로젝트에서 만날 만한 것이 둘 더 있습니다. 첫째는 C++20의 `==`입니다. 컴파일러가 `a == b`를 `b == a`로 뒤집은 것도 후보로 봅니다. 그래서 순서만 바꿔 넘기던 함수가 자기 자신을 부를 수 있습니다.

```cpp title="compare.cpp"
#include <cstdio>
struct Tick { unsigned t; operator unsigned() const { return t; } };
bool operator==(unsigned a, Tick b) { return b == a; }   // C++20: calls itself

int main() { std::printf("%d\n", 5u == Tick{5}); }
```

C++17에서는 `b`를 숫자로 바꿔 비교하고 1을 출력합니다. C++20에서는 끝없이 자기를 부르다 스택이 넘쳐 죽습니다. 빌드는 되지만 GCC와 Clang이 경고는 합니다. `return b.t == a;`처럼 비교할 값을 직접 적습니다.

둘째는 C++17의 `noexcept`입니다. 함수 타입의 일부가 되어, `void reg(void (*cb)() noexcept)`의 링크 이름이 `_Z3regPFvvE`에서 `_Z3regPDoFvvE`로 바뀝니다. C++14로 빌드해 둔 `.a`를 C++17 코드와 섞으면 컴파일은 되고 링크에서 `undefined reference`가 납니다. 라이브러리도 새 표준으로 다시 빌드합니다.

## 올리는 순서

1. **지금 표준에서 경고를 비웁니다.** `-Wall -Wextra`로 빌드해 `-Waligned-new` 같은 경고를 먼저 해결합니다.
2. **새 표준에서도 컴파일되게 고칩니다.** `const`를 붙이고 `register`를 지우는 수정은 옛 표준에서도 유효하므로 `-std`를 바꾸기 전에 먼저 커밋할 수 있습니다.
3. **`-std`만 바꾼 커밋을 만듭니다.** 새 기능은 넣지 않습니다. 동작이 달라졌을 때 원인이 이 한 줄로 좁혀집니다.
4. **앞뒤 펌웨어를 비교합니다.** `size`로 크기를, `nm`으로 새로 생기거나 사라진 심볼을 봅니다. `align_val_t`가 든 이름이 새로 보이면 앞 절의 경우입니다.
5. **보드 시험을 통과한 뒤 새 기능을 씁니다.**

`-std`는 프로젝트의 모든 C++ 파일에 똑같이 줍니다. 헤더가 `__cplusplus` 값에 따라 구조체나 인라인 함수를 다르게 정의하면, 파일마다 표준이 다를 때 같은 이름이 서로 다른 것을 뜻하게 됩니다.

4번에서 문제가 나왔는데 바로 고칠 수 없다면 3번 커밋만 되돌립니다. 새 기능을 섞지 않은 이유입니다.

## `-std`를 적지 않으면

컴파일러마다 기본값이 다릅니다. `echo __cplusplus | arm-none-eabi-g++ -x c++ -E -P -`처럼 옵션 없이 출력해 봤습니다.

| 컴파일러 | `__cplusplus` | 표준 |
| --- | --- | --- |
| Apple clang 21 | `201402L` | C++14 |
| Arm GNU 14.2.Rel1, Homebrew Clang 23.1.8 | `201703L` | C++17 |
| arm-none-eabi-g++ 16.2.0, g++-16 | `202002L` | C++20 |

`-std` 없이 빌드하던 프로젝트는 컴파일러를 바꾸는 날 표준도 함께 바뀝니다. 앞 절의 변화를 모르는 사이에 겪게 되므로 `-std`는 늘 적습니다.

GCC의 기본값은 정확히는 `gnu++17`, `gnu++20`처럼 GNU 확장을 켠 쪽입니다. `-std=c++17`로 바꿔도 `__attribute__`와 `__asm`처럼 밑줄 두 개로 시작하는 확장은 그대로 쓸 수 있습니다. 밑줄 없는 `asm`은 C++의 정식 키워드라 역시 됩니다. 다만 `M_PI`처럼 표준에 없는 이름은 라이브러리가 감출 수 있습니다. Arm GNU 14.2.Rel1에서 `<cmath>`의 `M_PI`는 `-std=gnu++17`이면 보이고 `-std=c++17`이면 `not declared` 오류가 납니다. 확장을 덜 쓰고 싶다면 `c++NN`, 벤더 헤더가 `gnu++`를 요구하면 `gnu++NN`을 고릅니다.

## 코딩 지침이 정해져 있다면

자동차나 의료처럼 코딩 지침을 따르는 제품은 지침이 표준을 정합니다. AUTOSAR C++14 지침은 C++14를, MISRA C++:2023은 C++17을 대상으로 합니다. 지침보다 높은 표준의 기능에는 따를 규칙이 없습니다. 이때는 기능이 탐나도 지침의 표준에 머물거나, 벗어나는 이유와 확인 방법을 문서로 남기는 절차(deviation)를 밟습니다.

지침을 지키는 것과 컴파일러를 믿어도 된다는 근거를 갖추는 것은 별개입니다. 자동차의 ISO 26262나 항공의 DO-178C를 따르는 제품이라면 컴파일러 버전과 옵션이 검증 기록에 묶여 있을 수 있습니다. `-std`를 바꾸는 일도 옵션 변경이므로 안전 담당자와 먼저 확인합니다.

## 자주 보는 함정

### 1. 새 기능과 `-std` 변경을 한 커밋에 넣기

보드가 멈췄을 때 새로 쓴 `std::span` 탓인지 `operator new`가 바뀐 탓인지 알 수 없습니다. 커밋을 나눕니다.

### 2. PC에서 되니 보드에서도 된다고 생각하기

PC의 g++-16에는 `<mdspan>`도 `std::jthread`도 있습니다. 같은 GCC 계열이라도 라이브러리 버전과 빌드 설정이 다릅니다. `probe.sh`는 보드용 컴파일러로 돌립니다.

### 3. 오래된 표준에 계속 머물기

C++03에는 `nullptr`, `enum class`, `override`, `std::unique_ptr`, `std::array`, `static_assert`가 없습니다. 실수를 컴파일할 때 잡아 주는 기능들입니다. 컴파일러가 C++11을 지원하고 묶인 지침이 없다면 C++11까지는 올릴 이유가 충분합니다.

### 4. 팀이 모르는 기능을 한꺼번에 열기

`-std=c++20`을 켜는 순간 코루틴과 모듈까지 모두 쓸 수 있게 됩니다. 코루틴은 상태를 저장할 메모리를 [할당 함수로 얻으므로](https://eel.is/c++draft/dcl.fct.def.coroutine) 힙을 금지한 펌웨어에는 그냥 쓸 수 없습니다. 팀 규칙에 "지금 쓰기로 한 기능"을 적고 하나씩 늘립니다.

## 정리

| 상황 | 고를 표준 |
| --- | --- |
| 도는 펌웨어에 기능 하나가 필요함 | 그 기능이 처음 들어온 표준. 대신할 방법이 있으면 그대로 |
| 새 프로젝트, 정해진 지침 없음 | C++17. `span`이나 concept을 쓰고 확인을 통과했다면 C++20 |
| 코딩 지침이 있음 | 지침이 대상으로 삼은 표준 |
| `expected` 하나 때문에 C++23을 고민함 | 지금 표준에 머물고 `tl::expected`를 씀. C++23의 다른 기능도 필요할 때만 올림 |

- 라이브러리 기능은 매크로만 보지 말고 보드용 툴체인으로 링크해 크기와 로그를 봅니다.
- 컴파일 오류보다 오류 없이 바뀌는 `operator new`, `u8` 문자열, 순서를 뒤집는 `==`를 먼저 찾습니다.
- 문제가 생기면 `-std`만 바꾼 커밋을 되돌려 원인을 가립니다.

## 1차 자료

- C++ 초안의 호환성 부록: [C++11에서 바뀐 것](https://eel.is/c++draft/diff.cpp11), [C++14에서 바뀐 것](https://eel.is/c++draft/diff.cpp14), [C++17에서 바뀐 것](https://eel.is/c++draft/diff.cpp17) — 올릴 때 걸리는 코드의 공식 목록
- [GCC의 C++ 지원 표](https://gcc.gnu.org/projects/cxx-status.html)와 [Clang의 지원 표](https://clang.llvm.org/cxx_status.html) — 언어 기능별 버전
- [cppreference의 컴파일러 지원 표](https://en.cppreference.com/w/cpp/compiler_support) — 라이브러리 기능별 버전
- GCC [14.2](https://gcc.gnu.org/onlinedocs/gcc-14.2.0/gcc/C-Dialect-Options.html), [16.2](https://gcc.gnu.org/onlinedocs/gcc-16.2.0/gcc/C-Dialect-Options.html) 매뉴얼 — `-std` 값과 기본값, `-Waligned-new`

## 관련 항목

- [Part 1-07: 링커 스크립트](/blog/embedded/embedded-cpp/part1-07-linker-scripts) — 이전 글. C++ 객체의 초깃값과 vtable이 놓이는 곳
- [Part 1-02: 컴파일러 플래그](/blog/embedded/embedded-cpp/part1-02-compiler-flags) — `-std`와 함께 정할 예외·RTTI 옵션
- [Part 1-04: 코드 크기 분석](/blog/embedded/embedded-cpp/part1-04-code-size-analysis) — `size`와 `nm`으로 앞뒤 펌웨어 비교하기
- [Part 3-01: 동적 할당 없는 C++](/blog/embedded/embedded-cpp/part3-01-no-dynamic-alloc) — 힙 할당이 새어 나가는지 빌드에서 막는 방법
- [Part 3-07: std::expected](/blog/embedded/embedded-cpp/part3-07-expected) — C++23을 켜면 얻는 결과 타입

## 다음 글 (Part 2 시작)

[Part 2-01: RAII 기초](/blog/embedded/embedded-cpp/part2-01-raii-basics) — 중간에 `return`이 끼어들어 센서 전원이 켜진 채 남는 문제를, 자원의 반납을 객체의 소멸자에 맡겨 풉니다.
