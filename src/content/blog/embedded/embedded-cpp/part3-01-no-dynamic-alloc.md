---
title: "동적 할당 없는 임베디드 C++ — placement new·정적 객체·풀"
slug: "embedded/embedded-cpp/part3-01-no-dynamic-alloc"
date: 2026-04-30T09:19:00
description: "힙을 쓰지 않기로 한 펌웨어에서 어느 함수가 할당하는지 링커로 찾고, vector·string·function·printf를 하나씩 바꿉니다. 가득 찼을 때의 동작까지 정합니다."
series: "Embedded C++ for Real Systems"
seriesOrder: 19
tags: [cpp, embedded, no-heap, static-allocation, std-array, etl]
type: tech
topics: ["embedded"]
---

## 한 줄 요약

> **힙을 뺀다는 것은 최대 개수와 가득 찼을 때의 동작을 미리 정하는 일입니다.** 누가 할당하는지는 코드를 읽어 짐작하지 말고 링커에게 묻습니다.

## 어떤 문제를 푸는가

"이 펌웨어는 힙을 쓰지 않는다"는 규칙이 생겼습니다. 코드에는 `new`도 `malloc`도 없습니다. 그런데 링크된 ELF에는 `_malloc_r`가 들어 있습니다. 누가 불렀을까요?

장시간 도는 기기에서 힙(heap)을 피하는 이유는 세 가지입니다.

1. **조각납니다.** 크고 작은 할당과 해제가 섞이면 빈 공간의 합은 넉넉해도 이어진 큰 자리가 없어 실패합니다(fragmentation).
2. **시간이 일정하지 않습니다.** 빈자리를 찾는 시간이 그때까지의 할당 이력에 따라 달라집니다.
3. **늦게 실패합니다.** 책상 위 시험은 통과하고 몇 주 뒤 현장에서 메모리가 떨어질 수 있습니다.

허용 범위는 프로젝트가 정합니다. 흔한 규칙은 둘입니다. 이 글은 첫 번째를 기본으로 하고, 두 번째는 [따로](#초기화-때만-허용한다면) 다룹니다.

- **전혀 쓰지 않는다.** 힙 함수가 링크되면 빌드가 실패합니다.
- **초기화 때만 쓴다.** 초기화가 끝난 뒤의 할당은 오류입니다.

## 힙을 쓰는 센서 모듈

온도를 기록하고, 한계를 넘으면 경보 문구를 만드는 모듈입니다. PC에서 흔히 쓰는 도구로 작성했습니다.

```cpp title="sensor.cpp"
#include <cstdio>
#include <functional>
#include <string>
#include <vector>

struct Reading { unsigned time_ms; int value; };

std::vector<Reading> history;
std::function<void(int)> on_reading;
char alarm_text[24];

void set_alarm(int limit, int hysteresis, int channel) {
    on_reading = [=](int value) {
        if (value > limit + hysteresis)
            std::snprintf(alarm_text, sizeof alarm_text, "ch%d high", channel);
    };
}
void add_reading(unsigned time_ms, int value) {
    history.push_back({time_ms, value});
    if (on_reading) on_reading(value);
}
std::string describe(const Reading& r) {
    return "t=" + std::to_string(r.time_ms) + " v=" + std::to_string(r.value);
}

int main() {
    set_alarm(80, 5, 2);
    for (int i = 0; i < 20; ++i) add_reading(i * 100, 70 + i);
    std::string text = describe(history.back());
    return text.size() == 11 && alarm_text[0] == 'c' ? 0 : 1;
}
```

어디서 할당하는지 바로 보이나요? 링커로 목록을 뽑아 비교해 봅니다.

## 누가 할당하는지 링커에게 묻기

GNU 링커의 `--wrap=malloc`은 `malloc`을 부르는 자리를 `__wrap_malloc`으로 바꿉니다. 이 함수를 만들지 않고 링크하면, 링커는 "없는 함수를 여기서 불렀다"며 호출한 곳을 하나씩 알려 줍니다. 오류를 일부러 내서 목록으로 쓰는 것입니다.

```bash title="who-allocates.sh"
#!/usr/bin/env bash
# usage: bash who-allocates.sh <the command that links your firmware>
names="malloc calloc realloc _malloc_r _calloc_r _realloc_r
       pvPortMalloc pvPortCalloc _Znwj _Znaj _ZnwjSt11align_val_t _ZnajSt11align_val_t
       _ZnwjRKSt9nothrow_t _ZnajRKSt9nothrow_t"
wrap="-Wl"
for name in $names; do wrap="$wrap,--wrap=$name"; done

elf=$(mktemp)
if log=$("$@" -o "$elf" "$wrap" 2>&1); then
    rm -f "$elf"; echo "no heap references"; exit 0
fi
rm -f "$elf"
printf '%s\n' "$log" | grep -E 'undefined ref|error:|cannot find' |
    sed -E 's#^.*/ld: ##; s#^[^ ]*/[^ /]*\.o:##; s#:\(\.text\.([^+[)]*)[^)]*\):# in \1:#; s#__wrap_##' |
    arm-none-eabi-c++filt
exit 1
```

`_Znwj` 등 여섯 개는 32비트 Arm에서 `operator new`의 여러 형태를 컴파일러가 줄여 쓴 이름입니다. `_malloc_r`는 newlib(Arm GNU 툴체인의 C 라이브러리)이 안에서 쓰는 할당 함수, `pvPortMalloc`과 `pvPortCalloc`은 FreeRTOS의 할당 함수입니다. 펌웨어를 링크하는 명령을 그대로 뒤에 붙여 실행합니다.

```bash
bash who-allocates.sh arm-none-eabi-g++ -std=c++17 -mcpu=cortex-m4 -mthumb -Os \
  -ffunction-sections -fdata-sections -fno-exceptions -fno-rtti -Wl,--gc-sections \
  --specs=nano.specs --specs=nosys.specs sensor.cpp
```

Arm GNU 14.2의 결과입니다. 긴 템플릿 이름은 `…`로 줄였습니다.

```text
string-inst.cc in std::string…::_S_allocate(…): undefined reference to `operator new(unsigned int)'
sensor.cpp in …set_alarm(int, int, int)::{lambda(int)#1}…::_M_manager(…): undefined reference to `operator new(unsigned int)'
sensor.cpp in set_alarm(int, int, int): undefined reference to `operator new(unsigned int)'
sensor.cpp in add_reading(unsigned int, int): undefined reference to `operator new(unsigned int)'
nano-svfprintf.c in __ssputs_r: undefined reference to `_malloc_r'
nano-svfprintf.c in __ssputs_r: undefined reference to `_realloc_r'
nano-svfprintf.c in _svfprintf_r: undefined reference to `_malloc_r'
collect2: error: ld returned 1 exit status
```

| 부른 곳 | 원인 | 실제로 할당하나 |
| --- | --- | --- |
| `add_reading()` | `history.push_back()` | 용량이 찰 때마다 |
| `set_alarm()`과 `_M_manager` | 람다를 `std::function`에 넣거나 복사 | 이 툴체인에서는 넣을 때마다 |
| `std::string` | `describe()`의 문자열 | 15글자를 넘을 때 |
| `__ssputs_r`, `_svfprintf_r` | `snprintf()` | 정수와 문자열만 찍으면 하지 않음 |

목록은 "부를 수 있는 곳"이지 "매번 부르는 곳"이 아닙니다. `snprintf()`가 그런 경우입니다. newlib 4.4.0의 해당 코드는 `asprintf` 계열처럼 버퍼를 스스로 늘리는 함수일 때만 할당합니다(`nano-vfprintf.c` 183행). 다만 `%f`는 다릅니다. 실수를 십진수로 바꾸면서 `mprec.c`의 `_Balloc()`이 `_calloc_r()`를 부릅니다. `nano.specs`로 링크하면 `%f`는 기본으로 찍히지 않고, `-u _printf_float`를 줘야 찍힙니다. 이 옵션을 넣는 순간 목록에 `mprec.c in _Balloc`이 나타납니다. **"`snprintf`는 버퍼를 주니까 안전하다"는 `%f`를 찍기 시작하면 틀립니다.**

목록을 읽을 때 조심할 점이 넷 있습니다.

- **`more undefined references … follow`가 나오면 끝이 아닙니다.** GNU 링커는 같은 함수를 부르는 곳을 연달아 다섯 개까지만 적습니다. 나온 것을 고치고 다시 돌립니다.
- **LTO(Link-Time Optimization)를 켠 링크에는 쓰지 않습니다.** `-flto`는 여러 파일을 한 덩어리로 다시 컴파일하므로 다른 파일의 할당 함수도 같은 파일 안의 호출이 됩니다. `main()`이 `pvPortMalloc()`을 부르는데도 `no heap references`가 나왔습니다. 검사할 때는 `-flto`를 빼고 모든 파일을 새로 컴파일합니다.
- **같은 파일 안의 호출은 빠집니다.** `--wrap`은 다른 오브젝트 파일에서 찾아야 하는 이름만 바꿉니다. FreeRTOS `heap_4.c`의 `pvPortCalloc()`은 같은 파일의 `pvPortMalloc()`을 부르므로, `pvPortMalloc`만 적으면 `pvPortCalloc()`을 쓰는 코드가 나오지 않습니다. 그래서 둘 다 적었습니다. 직접 만든 할당 함수가 있으면 그 이름도 `names`에 넣습니다.
- **쓰지 않는 함수는 나오지 않습니다.** `-ffunction-sections`와 `--gc-sections`가 버린 코드이므로 문제가 아닙니다. 두 옵션이 없으면 함수 이름 대신 `.text+0x…`가 나옵니다.

## 하나씩 바꾸기

바꾸기 전에 숫자 하나와 동작 하나를 정합니다. **최대 몇 개인가, 가득 차면 어떻게 하나.** 힙을 쓸 때는 미뤄 두었던 질문입니다.

| 쓰던 것 | 바꿀 것 | 가득 차면 |
| --- | --- | --- |
| `std::vector` | `std::array`와 개수, `etl::vector`, C++26 `std::inplace_vector` | 거절, 가장 오래된 것 덮기, 멈춤 중에서 직접 고름 |
| `std::map`, `std::list`, `std::deque`, `std::unordered_map` | `etl::map`, `etl::list`, `etl::deque`, `etl::unordered_map`. 원소가 몇 개뿐이면 `std::array`를 앞에서부터 찾기 | 거절. 넣기 전에 `full()`을 확인 |
| 만들어서 넘기는 `std::string` | 고정 길이 버퍼, `etl::string` | 잘림. 잘렸다는 표시를 남김 |
| 읽기만 하는 `const std::string&` | `std::string_view` | 해당 없음 |
| `std::function` | 함수 포인터와 상태 구조체, `etl::delegate` | 해당 없음 |
| `new T` 한 개 | 전역 객체, `std::optional`, placement new | 해당 없음 |
| `new T` 여러 개, 순서 없이 반납 | [풀](/blog/embedded/embedded-cpp/part3-03-pool-allocator) | 빈자리 없음을 알림 |
| `printf("%f")` | 정수로 바꿔 찍기(23.5도를 235로) | 해당 없음 |

ETL은 Embedded Template Library, 곧 용량을 타입에 적는 임베디드용 컨테이너 모음입니다.

### std::vector 대신

기록은 최근 16개만 있으면 됩니다. 가득 차면 가장 오래된 것을 덮고 횟수를 셉니다.

```cpp title="history.h"
#pragma once
#include <array>
#include <cstddef>

struct Reading { unsigned time_ms; int value; };

class History {                                   // keeps the newest 16 readings
public:
    void add(Reading r) {
        slots_[next_] = r;
        next_ = (next_ + 1) % slots_.size();
        if (count_ < slots_.size()) ++count_;
        else ++overwritten_;
    }
    const Reading& newest() const { return slots_[(next_ + slots_.size() - 1) % slots_.size()]; }
    std::size_t size() const { return count_; }
    unsigned overwritten() const { return overwritten_; }

private:
    std::array<Reading, 16> slots_{};
    std::size_t next_ = 0, count_ = 0;
    unsigned overwritten_ = 0;
};
```

원소가 `std::array` 안에 들어 있으므로, `History`를 전역으로 두면 RAM 사용량이 링크할 때 정해집니다. 덮으면 안 되는 자료라면 `add()`가 `bool`을 돌려주게 하고 거절합니다. `etl::vector<Reading, 16>`을 쓰면 직접 개수를 세지 않아도 되지만 `push_back()` 전에 `full()`을 확인해야 합니다. 넘쳤을 때의 동작이 설정마다 다릅니다([Part 4-02](/blog/embedded/embedded-cpp/part4-02-etl-library#용량을-넘으면--설정-일곱-가지로-실행)).

`std::pmr::vector`에 고정 버퍼를 물리는 방법도 실행 중에는 힙을 쓰지 않습니다. 하지만 위 스크립트에 넣으면 `memory_resource.cc`가 `operator new`를 부른다고 나옵니다. 라이브러리가 기본 힙 자원을 함께 들고 오기 때문입니다. 링크까지 금지하는 규칙이라면 맞지 않습니다. 사용법은 [Part 3-04](/blog/embedded/embedded-cpp/part3-04-pmr)에 있습니다.

### std::string 대신

받기만 하는 함수라면 매개변수를 `std::string_view`로 바꾸면 끝납니다. 글자를 복사하지 않고 시작 주소와 길이만 넘깁니다. 원본이 사라진 뒤까지 들고 있으면 안 됩니다.

새로 만드는 문자열에는 고정 버퍼가 필요합니다. 넘치면 자르고 `cut`을 켭니다. 정수는 C++17의 `std::to_chars()`로 씁니다. 버퍼 안에만 쓰고, 자리가 모자라면 오류를 돌려줍니다.

```cpp title="text.h"
#pragma once
#include <array>
#include <charconv>
#include <cstddef>
#include <system_error>

struct Text {                                     // cuts what does not fit and remembers it
    std::array<char, 24> data{};
    std::size_t size = 0;
    bool cut = false;
    void add(const char* s) {
        for (; *s; ++s) {
            if (size == data.size()) { cut = true; return; }
            data[size++] = *s;
        }
    }
    template <typename Int> void add_number(Int n) {
        const auto r = std::to_chars(data.data() + size, data.data() + data.size(), n);
        if (r.ec == std::errc{}) size = r.ptr - data.data();
        else cut = true;
    }
};
```

`add()`는 들어가는 글자까지만 남기고, `add_number()`는 자리가 모자라면 숫자를 통째로 뺍니다. `cut`을 확인하지 않으면 "ch12!"가 "ch!"로 찍혀도 모릅니다. 화면 문구는 잘려도 되지만 명령이나 파일 이름이라면 실패로 처리합니다.

## std::function 대신

`std::function`은 작은 람다를 자기 안에 담고, 크면 힙에 둡니다. "작은"의 기준은 라이브러리와 CPU마다 다릅니다. `sensor.cpp`의 람다는 `int` 세 개, 12바이트를 캡처했습니다.

| 환경 | 이 람다를 담을 때 |
| --- | --- |
| M2 Pro, libstdc++(GCC 16)와 libc++(Clang 21) | 할당 없음 |
| Cortex-M4, libstdc++(GCC 14.2) | **할당함.** `int` 두 개면 안 함 |

**PC에서 할당 횟수를 세어 0이 나와도 보드에서는 할당할 수 있습니다.** libstdc++의 내부 공간이 64비트에서는 16바이트, Cortex-M4에서는 8바이트이기 때문입니다. 캡처가 없는 람다나 함수 포인터는 할당하지 않습니다. 함수 포인터는 표준도 생성할 때 예외를 던지지 않는다고 정하므로 메모리 부족으로 실패할 여지가 없습니다([func.wrap.func.con]).

경보 규칙은 하나뿐이니, 캡처하던 값을 이름 있는 구조체로 옮기고 함수 포인터로 부릅니다. 쓰는 코드는 아래 `sensor_fixed.cpp`에 있습니다.

```cpp
struct AlarmRule { int limit, hysteresis, channel; };     // was captured by the lambda
void (*on_reading)(const AlarmRule&, int) = nullptr;
```

멤버 함수를 연결하고 싶으면 `etl::delegate`가 편합니다. 포인터 두 개만 담으므로 할당하지 않는 대신, 가리키는 객체가 먼저 사라지지 않게 해야 합니다.

## new T 대신

### 전역 객체와 std::optional

객체가 하나이고 늘 있으면 전역으로 둡니다. 주소나 설정을 나중에 알게 되어 생성을 미뤄야 한다면 `std::optional`을 씁니다. 값을 담을 자리가 객체 안에 있으므로 할당하지 않습니다.

```cpp
std::optional<Sensor> sensor;     // the space exists, the object does not yet

void init(int address) { sensor.emplace(address); }
```

### placement new

placement new는 이미 있는 메모리에 생성자만 실행합니다. 풀이나 `std::optional`이 안에서 하는 일입니다. 직접 쓸 때는 세 가지를 책임집니다. 자리의 크기와 정렬이 맞아야 하고, 그 자리를 다른 객체가 쓰고 있지 않아야 하고, 끝나면 소멸자를 직접 불러야 합니다. 아래 코드는 살아 있는 객체 수로 그 약속을 확인합니다.

```cpp title="fixed-storage.cpp"
#include <array>
#include <cassert>
#include <cstddef>
#include <new>
#include <optional>
struct Reading {
    static inline int live = 0;
    int value;
    explicit Reading(int v) noexcept : value(v) { ++live; }
    ~Reading() noexcept { --live; }
};
int main() {
    alignas(Reading) std::array<std::byte, sizeof(Reading)> bytes{};
    auto* r = new (bytes.data()) Reading(42);
    assert(r->value == 42 && Reading::live == 1);
    r->~Reading();
    assert(Reading::live == 0);
    std::optional<Reading> current;
    current.emplace(7);
    assert(current->value == 7 && Reading::live == 1);
    current.reset();
    assert(!current && Reading::live == 0);
}
```

메모리 오류를 잡는 검사(ASan, UBSan)를 켜고 실행합니다.

```bash
clang++ -std=c++17 -Wall -Wextra -fsanitize=address,undefined fixed-storage.cpp -o fixed-storage
./fixed-storage && echo ok
```

여러 개를 만들고 없애야 하면 placement new를 직접 흩어 놓지 말고 [풀](/blog/embedded/embedded-cpp/part3-03-pool-allocator)을 씁니다. 풀도 바닥날 수 있으므로 빈자리가 없을 때의 처리는 여전히 필요합니다.

## 다시 링크해서 확인

`history.h`와 `text.h`를 쓰도록 모듈을 고쳤습니다. `main()`은 최근 16개만 남았는지, 문구가 맞는지 확인합니다.

```cpp title="sensor_fixed.cpp"
#include <cstring>
#include "history.h"
#include "text.h"

struct AlarmRule { int limit, hysteresis, channel; };

History history;
AlarmRule rule;                                   // was captured by the lambda
Text alarm_text;
void (*on_reading)(const AlarmRule&, int) = nullptr;

void check_alarm(const AlarmRule& r, int value) {
    if (value <= r.limit + r.hysteresis) return;
    alarm_text = {};
    alarm_text.add("ch"); alarm_text.add_number(r.channel); alarm_text.add(" high");
}
void set_alarm(int limit, int hysteresis, int channel) {
    rule = {limit, hysteresis, channel};
    on_reading = check_alarm;
}
void add_reading(unsigned time_ms, int value) {
    history.add({time_ms, value});
    if (on_reading) on_reading(rule, value);
}
Text describe(const Reading& r) {
    Text text;
    text.add("t="); text.add_number(r.time_ms); text.add(" v="); text.add_number(r.value);
    return text;
}

int main() {
    set_alarm(80, 5, 2);
    for (int i = 0; i < 20; ++i) add_reading(i * 100, 70 + i);
    const Text text = describe(history.newest());
    const bool ok = history.size() == 16 && history.overwritten() == 4 &&
                    text.size == 11 && !text.cut && std::memcmp(text.data.data(), "t=1900 v=89", 11) == 0 &&
                    std::memcmp(alarm_text.data.data(), "ch2 high", 8) == 0;
    return ok ? 0 : 1;
}
```

이 프로그램은 맞으면 종료 코드 0을, 틀리면 1을 냅니다. PC에서 먼저 확인합니다.

```text
$ clang++ -std=c++17 -Wall -Wextra sensor_fixed.cpp -o sensor_fixed
$ ./sensor_fixed; echo "exit $?"
exit 0
```

그다음 앞의 명령에서 파일 이름만 바꿔 다시 링크합니다.

```text
no heap references
```

링크된 `text`(코드와 상수)는 5,758바이트에서 1,396바이트로 줄었습니다. `snprintf()`와 할당 코드가 함께 빠졌습니다. 이 스크립트는 `names`에 적은 함수의 참조가 남으면 종료 코드 1을 냅니다. LTO를 끈 검사용 빌드로 CI(Continuous Integration)에 넣습니다. [Part 3-02의 `nm` 검사](/blog/embedded/embedded-cpp/part3-02-custom-allocator-basics#힙이-정말-빠졌는지-확인합니다)는 완성된 ELF에 힙이 들어 있는지만 보고, 이 스크립트는 누가 불렀는지까지 알려 줍니다.

`snprintf()`를 꼭 써야 한다면 이 검사는 늘 실패합니다. 그때는 `nano-svfprintf.c`의 세 줄만 예외로 두고 `%f`를 금지하거나, `printf`를 할당하지 않는 구현으로 바꿉니다. 예외를 둔다면 `names`에 `asprintf vasprintf asnprintf vasnprintf`를 더합니다. 이 함수들은 정말로 할당하는데, 목록에는 같은 세 줄로만 나와 예외에 함께 가려집니다. 다른 줄까지 넓게 지우는 필터는 만들지 않습니다. 새로 생긴 할당도 함께 가려집니다.

### 초기화 때만 허용한다면

이 규칙에서는 할당 함수가 링크되는 것이 정상이라 위 검사를 쓸 수 없습니다. 대신 초기화가 끝나는 순간 문을 닫고, 그 뒤의 할당을 잡습니다. PC에서는 `operator new`를 바꿔 끼우면 됩니다. 인자를 하나라도 주면 초기화 때 자리를 미리 잡습니다.

```cpp title="init_gate.cpp"
#include <cstdio>
#include <cstdlib>
#include <new>

bool heap_closed = false;                         // true once initialization is over

void* operator new(std::size_t n) {
    if (heap_closed) { std::printf("heap used after init: %zu bytes\n", n); std::exit(3); }
    if (void* p = std::malloc(n)) return p;
    std::exit(4);
}
void operator delete(void* p) noexcept { std::free(p); }
void operator delete(void* p, std::size_t) noexcept { std::free(p); }

#define main sensor_main                          // reuse the module, not its main
#include "sensor.cpp"
#undef main

int main(int argc, char**) {
    if (argc > 1) history.reserve(20);
    set_alarm(80, 5, 2);
    heap_closed = true;
    for (int i = 0; i < 20; ++i) add_reading(i * 100, 70 + i);
    std::printf("%zu readings, no late allocation\n", history.size());
}
```

```text
$ clang++ -std=c++17 -Wall -Wextra init_gate.cpp -o init_gate
$ ./init_gate
heap used after init: 8 bytes
$ ./init_gate reserve
20 readings, no late allocation
```

첫 실행은 첫 번째 `push_back()`에서 걸렸습니다. 초기화 때 `reserve(20)`으로 자리를 잡으면 통과합니다. 21번째 원소가 들어오면 다시 할당하므로, 개수를 제한하는 코드는 여전히 필요합니다.

이 방법은 실행한 경로만 봅니다. 바꿔 끼운 `operator new` 하나만 지키므로 `malloc()`이나 `strdup()`을 직접 부르는 코드, `alignas(64)`처럼 정렬을 크게 잡은 타입의 `new`는 통과합니다. 게다가 PC에서는 앞의 `std::function`처럼 보드와 결과가 다를 수 있으니 보드 빌드에도 문을 답니다. newlib에서는 `new`, `malloc()`, `calloc()`, `strdup()`이 모두 `_malloc_r()`를 지납니다. `realloc()`은 자리를 옮기지 않고 늘릴 때 `_malloc_r()`를 부르지 않으므로 함께 막습니다. `-Wl,--wrap=_malloc_r,--wrap=_realloc_r`로 링크합니다.

```cpp title="heap_gate.cpp"
#include <cstddef>
struct _reent;
void fatal(const char* why);                      // log, then reset: must not return

bool heap_closed = false;                         // set to true at the end of init()

extern "C" void* __real__malloc_r(_reent* r, std::size_t n);
extern "C" void* __real__realloc_r(_reent* r, void* p, std::size_t n);

extern "C" void* __wrap__malloc_r(_reent* r, std::size_t n) {
    if (heap_closed) fatal("heap used after init");
    return __real__malloc_r(r, n);
}
extern "C" void* __wrap__realloc_r(_reent* r, void* p, std::size_t n) {
    if (heap_closed) fatal("heap used after init");
    return __real__realloc_r(r, p, n);
}
```

위 함수들을 부르는 파일과 함께 Cortex-M4용으로 링크해, 호출이 `__wrap_` 함수로 가는 것까지 확인했습니다. 보드에서 실행하지는 않았습니다. FreeRTOS의 `pvPortMalloc()`은 newlib을 거치지 않으므로 이 문을 지나지 않습니다. 태스크를 초기화 때만 만든다는 규칙이라면 문을 하나 더 답니다. `-Wl,--wrap=pvPortMalloc,--wrap=pvPortCalloc`을 더해 링크합니다.

```cpp title="port_gate.cpp"
#include <cstddef>
void fatal(const char* why);
extern bool heap_closed;                          // the flag in heap_gate.cpp

extern "C" void* __real_pvPortMalloc(std::size_t n);
extern "C" void* __real_pvPortCalloc(std::size_t count, std::size_t n);

extern "C" void* __wrap_pvPortMalloc(std::size_t n) {
    if (heap_closed) fatal("FreeRTOS heap used after init");
    return __real_pvPortMalloc(n);
}
extern "C" void* __wrap_pvPortCalloc(std::size_t count, std::size_t n) {
    if (heap_closed) fatal("FreeRTOS heap used after init");
    return __real_pvPortCalloc(count, n);
}
```

이것도 FreeRTOS V11.2.0의 Cortex-M4 포트와 링크해, `xTaskCreate()`와 `pvPortCalloc()` 호출이 `__wrap_` 함수로 가는 것까지만 확인했습니다.

## Stack vs static vs heap

힙을 뺀 객체는 스택이나 정적 메모리로 갑니다. 넘쳤을 때 알 수 있는 시점이 다릅니다.

| 위치 | 수명 | 넘치면 |
| --- | --- | --- |
| **정적** (`.data`, `.bss`) | 프로그램 전체 | **링크가 실패함** |
| **스택** | 함수가 끝날 때까지 | 실행 중에 옆 메모리를 덮음 |
| **힙** | 해제할 때까지 | 실행 중에 할당이 실패함 |

큰 배열은 정적 메모리에 둡니다. `std::array<Reading, 1000>`을 함수 안에 두면 8,000바이트가 스택에 잡힙니다. 정적 메모리도 공짜는 아니므로 `--print-memory-usage`로 사용률을 남깁니다([Part 1-07](/blog/embedded/embedded-cpp/part1-07-linker-scripts)).

## 자주 보는 함정

### 1. 바깥만 고정 용량으로 바꾸기

`etl::vector<std::string, 8>`은 여덟 자리를 안에 두지만, 각 문자열은 15글자를 넘으면 할당합니다. 원소 타입의 안쪽까지 봐야 합니다. 스크립트에는 `std::string`이 그대로 나옵니다.

### 2. 이름에 vector나 string이 없는 할당

`std::stable_sort()`는 임시 공간을 할당합니다. 실패해도 예외를 던지지 않는 `new`를 쓰므로 목록에는 `operator new(unsigned int, std::nothrow_t const&)`로 나옵니다. `std::make_shared()`도 할당합니다. `puts()`와 `printf()`는 처음 출력할 때 `stdout`의 버퍼를 할당할 수 있습니다(newlib `makebuf.c`). 목록에 `__smakebuf_r`가 나오면 이 경우입니다.

### 3. RTOS의 힙을 잊기

FreeRTOS의 `heap_4.c`는 `malloc()` 대신 `ucHeap` 배열에서 나눠 줍니다. `_malloc_r`만 찾는 검사로는 `xTaskCreate()`의 할당이 보이지 않습니다. 스크립트에 `pvPortMalloc`과 `pvPortCalloc`을 넣은 이유입니다. 정적으로만 만들려면 `configSUPPORT_STATIC_ALLOCATION`을 1로 켜고 `xTaskCreateStatic()`을 씁니다. `configSUPPORT_DYNAMIC_ALLOCATION`을 0으로 두면 `xTaskCreate()`가 아예 빠집니다. 정적 할당을 켜면 커널의 idle 태스크가 쓸 메모리도 정해야 합니다. 직접 주는 방법과 커널에 맡기는 방법은 [Practical RTOS Internals 4-04](/blog/embedded/rtos/practical-internals/part4-04-static-allocation#idletimer-task의-storage)에 있습니다.

### 4. 자기 자신을 담는 구조체

트리의 노드가 자식을 값으로 담으면 크기가 끝없이 커지므로 컴파일되지 않습니다. 자식은 풀의 칸 번호나 포인터로 가리킵니다.

```cpp
struct Node {
    std::array<std::uint8_t, 4> children;   // slot numbers in a pool, 0xFF means none
};
```

## 정리

1. 규칙을 먼저 고릅니다. 힙을 아예 금지할지, 초기화 때만 허용할지에 따라 검사가 다릅니다.
2. `who-allocates.sh`로 부르는 곳을 찾습니다. `follow`가 보이면 고친 뒤 다시 돌립니다.
3. 각 자리에 최대 개수와 가득 찼을 때의 동작을 정하고, 그에 맞는 타입으로 바꿉니다.
4. 금지라면 스크립트를, 초기화 한정이라면 문을 닫는 검사를 빌드와 시험에 넣습니다. PC의 할당 횟수만으로 보드를 판단하지 않습니다.
5. 개수가 정해지지 않고 크기도 제각각이면 이 방법으로 풀리지 않습니다. [Modern Recipes 8-01](/blog/embedded/modern-recipes/part8-01-dynamic-memory#크기와-수명으로-전략-고르기)에서 할당 전략을 고릅니다.

## 1차 자료

- [GNU ld 문서, `--wrap`](https://sourceware.org/binutils/docs/ld/Options.html) — 정의되지 않은 참조만 바꾼다는 규칙
- [newlib 4.4.0](https://sourceware.org/git/?p=newlib-cygwin.git;a=tree;f=newlib/libc;hb=refs/tags/newlib-4.4.0) — `stdio/nano-vfprintf.c`, `stdio/makebuf.c`, `stdlib/mprec.c`
- [FreeRTOS-Kernel V11.2.0, heap_4.c](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/portable/MemMang/heap_4.c) — `ucHeap`과 `pvPortCalloc()`
- [C++ 초안, func.wrap.func.con](https://eel.is/c++draft/func.wrap.func.con) — 함수 포인터를 담을 때의 약속
- [C++ 초안, charconv.to.chars](https://eel.is/c++draft/charconv.to.chars) — `std::to_chars()`의 오류 반환

## 관련 항목

- [Part 3-02: Custom Allocator 기초](/blog/embedded/embedded-cpp/part3-02-custom-allocator-basics#힙이-정말-빠졌는지-확인합니다) — 예외를 켠 라이브러리가 힙을 끌고 오는 경로
- [Part 3-03: Pool Allocator](/blog/embedded/embedded-cpp/part3-03-pool-allocator) — 객체를 순서 없이 만들고 반납할 때
- [Part 4-01: Intrusive Containers](/blog/embedded/embedded-cpp/part4-01-intrusive-containers) — 연결 정보를 객체 안에 두어 노드 할당을 없애는 리스트
- [Part 4-02: ETL 라이브러리](/blog/embedded/embedded-cpp/part4-02-etl-library) — 용량을 넘었을 때의 설정

## 다음 글

[Part 3-02: Custom Allocator 기초](/blog/embedded/embedded-cpp/part3-02-custom-allocator-basics) — `std::vector`를 정해 둔 4 KB 버퍼 안에서만 쓰는 allocator를 만들고, 버퍼의 절반이 사라지는 까닭을 로그로 봅니다.
