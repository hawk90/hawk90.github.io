---
title: "No-Exception C++ 설계 — 코드 크기·결정성 트레이드오프"
slug: "embedded/embedded-cpp/part3-05-no-exception-design"
date: 2026-04-30T09:23:00
description: "-fno-exceptions로 빌드한 펌웨어가 메시지도 없이 멈추는 이유를 QEMU로 따라가고, 같은 함수를 예외·오류 코드·optional·expected로 바꿔 가며 Cortex-M4의 코드 크기와 명령 수, 호출하는 쪽의 판단을 비교합니다."
series: "Embedded C++ for Real Systems"
seriesOrder: 23
tags: [cpp, embedded, no-exceptions, error-handling, optional, expected]
type: tech
topics: ["embedded"]
---

## 한 줄 요약

> **예외를 끄면 실패가 사라지는 것이 아니라 프로그램을 끝내는 `abort()`로 갑니다.** 계속 돌아야 하는 펌웨어라면 실패를 반환값에 담아야 하고, 어떤 타입에 담을지는 호출한 쪽이 실패 이유에 따라 다르게 움직이는지로 고릅니다.

## 어떤 문제를 푸는가

센서마다 측정 주기를 플래시의 설정 영역에서 읽는 펌웨어가 있습니다. 새 보드에서 센서를 네 개에서 다섯 개로 늘렸는데 설정은 아직 네 칸입니다. `at()`은 범위를 벗어나면 예외를 던지므로, 원래 코드는 그 예외를 잡고 계속 돌았습니다.

```cpp
try { start(id, settings.at(id)); }
catch (...) { put("no slot, keep going\n"); }
```

그런데 이 프로젝트는 코드 크기를 줄이려고 `-fno-exceptions`를 켜기로 했습니다. 컴파일러가 `catch`에서 오류를 내기에 두 줄을 `start(id, settings.at(id));`로 바꿨더니 빌드가 됩니다. 실행하면 이렇습니다.

```text
sensor 0: period 250
sensor 1: period 65535
sensor 2: period 3
sensor 3: period 500
exit=1
```

다섯 번째 센서에서 아무 말 없이 끝났습니다. `exit=1`은 실험용 스크립트가 찍은 줄이라 실제 보드에서는 그것도 보이지 않습니다. 게다가 1번 센서의 65535는 한 번도 쓰지 않은 칸이고, 2번의 3 ms는 이 센서가 낼 수 없는 주기입니다. `at()`은 이 둘을 실패로 보지도 않습니다.

이 글의 질문은 둘입니다. **예외를 끈 프로그램에서 실패는 어디로 가나. 그리고 실패를 어떻게 돌려줘야 하나.** 먼저 멈춘 프로그램이 지나간 함수를 따라가고, 같은 함수를 예외부터 `expected`까지 바꿔 가며 호출하는 쪽을 비교합니다. 그다음 제목의 두 항목을 봅니다. 코드 크기는 재고, 실패 처리 시간은 무엇에 따라 바뀌는지를 명령 수로 살핍니다. 이어서 무엇을 고를지 정하고, 외부 라이브러리와 생성자처럼 실제 코드에서 걸리는 네 곳을 봅니다. 마지막에는 ELF를 검사하는 스크립트를 만듭니다. 고르는 기준만 필요하면 [무엇을 고를까](#무엇을-고를까)로 건너가도 됩니다.

여기서 예외는 C++의 `throw`를 말합니다. HardFault 같은 CPU 예외와는 다른 것이고, `-fno-exceptions`는 CPU 예외에 영향을 주지 않습니다.

## 실험 준비

준비물은 [Part 1-03의 실험 준비](/blog/embedded/embedded-cpp/part1-03-runtime-requirements#실험-준비)와 같습니다. Arm GNU Toolchain 14.2.Rel1(GCC 14.2.1)을 `PATH` 앞에 두고 QEMU 11.2.0의 Cortex-M4 보드 모델에서 실행합니다. 그 글의 `board.h`, `board.cpp`, `port.cpp`, `run.sh`, `verbose.cpp`와 [Part 1-07](/blog/embedded/embedded-cpp/part1-07-linker-scripts#링커-스크립트-예시--sram과-ccm을-분리하기)의 `memory.ld`를 새 폴더에 복사하고, 이 글의 파일도 같은 곳에 둡니다. 스크립트에는 `chmod +x *.sh`를 한 번 실행합니다.

`run.sh`의 첫 인자는 링크할 라이브러리입니다. `nano`는 예외 없이 작게 빌드한 C++ 라이브러리이고 `full`은 예외를 포함한 라이브러리입니다. `run.sh`는 `-fno-exceptions`로 컴파일하며, 뒤에 `-fexceptions`를 붙이면 켜집니다. 아래 출력에서는 크기 두 줄과 링커 경고를 생략합니다.

모든 예제가 함께 쓰는 설정과 출력 함수입니다. 플래시의 설정 영역은 배열로 대신합니다.

```cpp title="settings.h"
#pragma once
#include <array>
#include "board.h"

// Sampling period of each sensor in ms, as stored in the settings sector.
inline std::array<uint16_t, 4> settings = {250, 0xFFFF, 3, 500};  // 0xFFFF: never written
constexpr uint32_t kSensors = 5;           // the board grew, the settings did not
constexpr uint16_t kDefaultPeriod = 100;

enum class ConfigError : uint8_t { NoSuchSlot = 1, Blank, BadValue };

inline void put_sensor(uint32_t id) {
    const char name[] = {'s', 'e', 'n', 's', 'o', 'r', ' ', char('0' + id), 0};
    put(name);
}
inline void start(uint32_t id, uint16_t period) { put_sensor(id); put_num(": period ", period); }
inline void turn_off(uint32_t id, ConfigError why) {
    put_sensor(id); put_num(": off, error ", uint32_t(why));
}
```

도입의 펌웨어입니다. `-DCATCH`를 주면 예외를 잡던 원래 코드가 됩니다.

```cpp title="with_at.cpp"
#include "settings.h"

int main() {
    for (uint32_t id = 0; id < kSensors; ++id) {
#ifdef CATCH
        try { start(id, settings.at(id)); }
        catch (...) { put("no slot, keep going\n"); }
#else
        start(id, settings.at(id));
#endif
    }
    put("all sensors started\n");
    return 0;
}
```

앞의 출력은 `./run.sh nano with_at.cpp`의 결과입니다. 예외를 켜고 `./run.sh full with_at.cpp -DCATCH -fexceptions`로 돌리면 다섯 번째에서 `no slot, keep going`을 찍고 끝까지 갑니다. `-fexceptions`를 빼고 `-DCATCH`만 주면 GCC가 `exception handling disabled, use '-fexceptions' to enable`이라며 멈춥니다. `throw`도 같은 오류가 납니다.

즉 `-fno-exceptions`는 **내가 쓴** `throw`와 `catch`만 찾아 줍니다. 라이브러리를 부르는 `at()`은 그대로 컴파일됩니다.

## 예외를 끄면 실패는 어디로 가나

먼저 도착지가 될 두 함수입니다. `abort()`는 프로그램을 그 자리에서 비정상 종료하는 C 표준 함수입니다. `std::terminate()`는 던진 예외를 받을 `catch`가 없을 때 C++가 부르는 함수이고, 따로 바꾸지 않으면 마지막에 `abort()`를 부릅니다.

멈춘 프로그램이 마지막에 어떤 함수를 지나갔는지 보면 됩니다. 디버거로 한 명령씩 따라가도 되지만, QEMU는 실행한 명령을 모두 기록할 수 있습니다. 아래 스크립트는 `run.sh`가 만든 `out.elf`를 다시 돌리면서 명령마다 한 줄씩 남기고, `path`는 거기서 함수 이름만 순서대로 뽑습니다. `count`는 실행한 명령의 수를 셉니다. 실패 처리 시간이 무엇에 따라 바뀌는지 볼 때 씁니다.

```bash title="trace.sh"
#!/bin/bash
# usage: ./trace.sh path|count     run out.elf again, one log line per instruction
qemu-system-arm -M netduinoplus2 -display none -serial none -monitor none \
  -semihosting-config enable=on,target=native -kernel out.elf \
  -accel tcg,one-insn-per-tb=on -d exec,nochain -D trace.log >/dev/null 2>&1
case $1 in
  path)                                               # functions entered since main last ran
    awk '/^Trace/ { if ($NF == "main") { n = 0; split("", seen) }
                    else if (!seen[$NF]++) name[++n] = $NF }
         END { for (i = 1; i <= n; i++) print name[i] }' trace.log | arm-none-eabi-c++filt ;;
  count)                                              # instructions between calls to mark()
    awk '/^Trace/ { if ($NF == "mark") { if (n) print n; n = 0; on = 1 } else if (on) n++ }' trace.log |
      paste -s -d ' ' - ;;
esac
```

흔히 쓰는 표준 라이브러리 다섯 가지를 일부러 실패시킵니다. `big`은 컴파일러가 값을 미리 알 수 없는 115200입니다. `TL`은 [패턴 4](#패턴-4--tlexpected-c11-이후)에서 씁니다.

`std::optional`은 값이 있거나 비어 있는 상자이고, `std::expected`는 값이나 오류 중 하나를 담는 상자입니다. 둘 다 `value()`로 값을 꺼내는데, 값이 없을 때 꺼내면 실패입니다. 쓰는 법은 [패턴 2](#패턴-2--stdoptional-c17)부터 봅니다.

```cpp title="fail.cpp"
#include <expected>
#include <optional>
#include <string>
#include <vector>
#include "board.h"
#ifdef TL
#include "expected.hpp"                               // tl::expected 1.3.1
#endif

int main() {
    const uint32_t big = read_baud();                 // 115200, unknown to the compiler
#if defined(AT)
    std::vector<uint32_t> v(4);
    put_num("value ", v.at(big));
#elif defined(NEW)
    put_num("address ", reinterpret_cast<uintptr_t>(new uint32_t[big]));   // 450 KB
#elif defined(STOI)
    put_num("value ", std::stoi(big ? "fast" : "250"));
#elif defined(OPTIONAL)
    std::optional<uint32_t> o;
    if (big == 0) o = big;
    put_num("value ", o.value());
#elif defined(EXPECTED)
    std::expected<uint32_t, uint8_t> e = std::unexpected(uint8_t{7});
    if (big == 0) e = big;
    put_num("value ", e.value());
#elif defined(TL)
    tl::expected<uint32_t, uint8_t> e = tl::unexpected(uint8_t{7});
    if (big == 0) e = big;
    put_num("value ", e.value());
#endif
    return 0;
}
```

```text
$ ./run.sh nano fail.cpp -std=c++23 -DAT
exit=1
$ ./trace.sh path
std::__throw_out_of_range_fmt(char const*, ...)
abort
raise
_raise_r
_getpid_r
_getpid
_kill_r
_kill
_exit
```

`vector::at()`은 `std::__throw_out_of_range_fmt()`라는 라이브러리 함수를 부르고, 그 함수가 `abort()`를 부릅니다. `abort()`는 자기 자신에게 종료 신호를 보내려다 보드의 `_exit()`에 닿습니다. `_exit()`가 무한 루프인 보드라면 여기서 영원히 멈춥니다.

이름은 `__throw`인데 던지지 않는 이유는 라이브러리를 빌드한 방식에 있습니다. libstdc++는 던질 자리마다 `_GLIBCXX_THROW_OR_ABORT`라는 매크로를 씁니다. 예외를 켜고 컴파일하면 `throw`가 되고, 끄고 컴파일하면 `__builtin_abort()`가 됩니다. 이 선택은 **그 코드가 컴파일될 때** 정해집니다. `nano`는 예외를 끄고 빌드한 라이브러리라 `abort()`가 들어 있고, `full`에는 `throw`가 들어 있습니다. 내 코드의 `-fno-exceptions`는 이미 빌드된 라이브러리를 바꾸지 못합니다.

```text
$ ./run.sh full fail.cpp -std=c++23 -DAT
terminate called after throwing an instance of 'std::out_of_range'
  what():  vector::_M_range_check: __n (which is 115200) >= this->size() (which is 4)
exit=1
```

`full`은 정말로 예외를 던졌지만 받을 `catch`가 없어 `std::terminate()`로 갔습니다. 메시지가 남는 대신 [뒤에서 볼](#크기는-무엇이-만드나) 80 KB 남짓을 플래시에 얹습니다. 다섯 가지를 모두 돌린 결과입니다.

| 실패 | 처음 부르는 함수 | `nano` | `full` |
| --- | --- | --- | --- |
| `vector::at()` | `std::__throw_out_of_range_fmt()` | 말없이 `abort()` | 던지고 메시지 출력 뒤 `abort()` |
| `new` | `operator new` | 말없이 `abort()` | 던지고 메시지 출력 뒤 `abort()` |
| `std::stoi()` | `std::__throw_invalid_argument()` | 말없이 `abort()` | 던지고 메시지 출력 뒤 `abort()` |
| `optional::value()` | `abort()` | 말없이 `abort()` | **말없이** `abort()` |
| `expected::value()` | `abort()` | 말없이 `abort()` | **말없이** `abort()` |

아래 두 줄은 `full`에서도 조용합니다. `value()`는 헤더에 있는 템플릿이라 내 코드와 함께, 내 옵션으로 컴파일됩니다. 그래서 매크로가 내 함수 안에서 바로 `abort()`가 됩니다.

![실패가 가는 세 갈래 길. 실패를 값으로 반환하면 호출한 쪽이 판단하고 계속 실행한다. at, stoi, new는 라이브러리 함수를 거쳐 nano에서는 바로 abort로, full에서는 예외를 던지고 terminate의 메시지를 출력한 뒤 abort로 간다. optional과 expected의 value는 바로 abort로 간다. abort 다음은 보드의 _exit이고 거기서 멈춘다](/images/blog/embedded-cpp/diagrams/part3-05-failure-paths.svg)

그림의 맨 윗줄만 프로그램이 계속 도는 길입니다. 나머지 두 줄은 출발점이 달라도 모두 `abort()`에서 만납니다.

`abort()`에는 하나 더 조심할 점이 있습니다. C++ 표준은 `abort()`가 소멸자를 부르지 않는다고 정합니다. `return`으로 나가면 모터를 끄거나 잠금을 푸는 소멸자가 돌지만, `at()`이 실패하면 모터가 켜진 채로 멈출 수 있습니다.

### `abort()`에 마지막 말을 남깁니다

남은 `abort()`를 다 없애지 못했다면 적어도 어디서 불렀는지는 알아야 합니다. GNU 링커의 `--wrap=abort`는 `abort()` 호출을 모두 `__wrap_abort()`로 돌립니다. 이미 빌드된 라이브러리 안의 호출도 바뀝니다.

```cpp title="last_words.cpp"
#include "board.h"
extern "C" [[noreturn]] void __wrap_abort() {
    put_num("abort() called just before 0x",
            reinterpret_cast<uintptr_t>(__builtin_return_address(0)) & ~1u, 16);
    _exit(4);
}
```

```text
$ ./run.sh nano fail.cpp -std=c++23 -DOPTIONAL last_words.cpp -Wl,--wrap=abort
abort() called just before 0x800012c
exit=4
$ arm-none-eabi-addr2line -Cfe out.elf 0x800012b
main
??:?
```

출력된 것은 돌아갈 주소, 곧 호출 바로 다음 주소입니다. 1을 빼야 부른 함수 안을 가리킵니다. 함수의 마지막 명령이 `abort()` 호출이면, 1을 안 뺐을 때 엉뚱한 다음 함수가 나옵니다. `at()`이라면 부른 쪽이 라이브러리라 `std::__throw_out_of_range_fmt`까지만 알려 줍니다. 제품에서는 이 자리에서 출력을 안전한 상태로 돌리고 기록을 남긴 뒤 재시작합니다. 재시작 뒤에도 남는 기록은 [Part 3-06](/blog/embedded/embedded-cpp/part3-06-error-handling-patterns#결정-4--fatal-검증할-수-있는-기록을-남기고-reset)에서 만듭니다.

### 멈추는 함수는 미리 검사하는 코드로 바꿉니다

| 실패하면 멈추는 호출 | 대신 쓰는 코드 |
| --- | --- |
| `v.at(i)` | `if (i < v.size())`로 확인한 뒤 `v[i]` |
| `o.value()` | `if (o)`로 확인한 뒤 `*o`, 또는 `o.value_or(기본값)` |
| `s.substr(pos, n)` | `if (pos <= s.size())`로 먼저 확인 |
| `std::stoi(s)` | `std::from_chars()` |
| `new T` | 정적 저장소([Part 3-01](/blog/embedded/embedded-cpp/part3-01-no-dynamic-alloc)), 꼭 필요하면 실패 때 멈추는 `operator new`([Part 1-03](/blog/embedded/embedded-cpp/part1-03-runtime-requirements#new와-delete--null을-돌려주면-안-됩니다)) |

`v.at(i)`를 `v[i]`로만 바꾸면 안 됩니다. 범위를 벗어난 `v[i]`는 미정의 동작이라, 멈추던 버그가 엉뚱한 값을 읽고 계속 도는 버그가 됩니다. 이 규칙은 예외를 켜도 같습니다.

`std::from_chars()`는 C++17의 숫자 변환 함수입니다. 던지지 않고 결과를 오류 번호(`std::errc`)로 돌려주며, 어디까지 읽었는지도 알려 줍니다. 그 위치를 확인해야 `250ms` 같은 입력을 거를 수 있습니다. 여기서 쓴 `std::expected`는 [패턴 3](#패턴-3--stdexpected-c23)에서 설명합니다.

```cpp title="parse.cpp"
#include <charconv>
#include <expected>
#include <string_view>
#include "board.h"

enum class ParseError : uint8_t { NotANumber = 1, TooLarge };
std::expected<int, ParseError> parse(std::string_view text) {
    int value = 0;
    const char* const last = text.data() + text.size();
    const auto [end, ec] = std::from_chars(text.data(), last, value);
    if (ec == std::errc::result_out_of_range) return std::unexpected(ParseError::TooLarge);
    if (ec != std::errc{} || end != last) return std::unexpected(ParseError::NotANumber);
    return value;
}
int main() {
    for (std::string_view text : {"250", "", "fast", "250ms", "99999999999"}) {
        const auto value = parse(text);
        if (value) put_num("value ", *value);
        else put_num("error ", uint32_t(value.error()));
    }
    return 0;
}
```

```text
$ ./run.sh nano parse.cpp -std=c++23
value 250
error 1
error 1
error 1
error 2
exit=0
```

## 같은 함수를 바꿔 가며 비교합니다

이제 도입의 함수를 제대로 만듭니다. `read_period(id)`가 실패하는 이유는 셋이고, 이유마다 할 일이 다릅니다.

| 이유 | 뜻 | 호출한 쪽이 할 일 |
| --- | --- | --- |
| `NoSuchSlot` (1) | 센서는 있는데 설정 칸이 없음 | 센서를 끄고 보고 |
| `Blank` (2) | 한 번도 쓰지 않은 칸 | 기본값 100 ms로 시작 |
| `BadValue` (3) | 값이 깨졌음 | 센서를 끄고 보고 |

예외를 쓴다면 이렇게 적습니다. 이것을 기준으로 삼습니다.

```cpp title="with_throw.cpp"
#include "settings.h"

uint16_t read_period(uint32_t id) {
    if (id >= settings.size()) throw ConfigError::NoSuchSlot;
    const uint16_t period = settings[id];
    if (period == 0xFFFF) throw ConfigError::Blank;
    if (period < 10) throw ConfigError::BadValue;
    return period;
}
int main() {
    for (uint32_t id = 0; id < kSensors; ++id) {
        try {
            start(id, read_period(id));
        } catch (ConfigError e) {
            if (e == ConfigError::Blank) start(id, kDefaultPeriod);
            else turn_off(id, e);
        }
    }
    return 0;
}
```

```text
$ ./run.sh full with_throw.cpp -fexceptions
sensor 0: period 250
sensor 1: period 100
sensor 2: off, error 3
sensor 3: period 500
sensor 4: off, error 1
exit=0
```

이 예제는 `full`로 돌려야 합니다. `nano`로도 링크는 되지만 0번 센서만 찍고 말없이 멈춥니다. `nano`의 라이브러리에는 스택을 되감는 표가 없어 예외가 `catch`까지 가지 못하기 때문입니다([Part 1-03](/blog/embedded/embedded-cpp/part1-03-runtime-requirements#예외와-rtti--라이브러리와-테이블이-모두-필요합니다)).

값과 실패가 다른 길로 나오므로 `read_period()`의 반환 타입은 `uint16_t` 그대로입니다. 대신 선언만 봐서는 실패할 수 있는 함수인지 알 수 없습니다. 이제 예외 없이 같은 출력을 만듭니다.

### 패턴 1 — 오류 코드

가장 먼저 떠오르는 방법은 성공했는지를 `bool`로 돌려주고 값은 참조로 넘기는 것입니다.

```cpp title="with_bool.cpp"
#include "settings.h"

bool read_period(uint32_t id, uint16_t& period) {
    if (id >= settings.size()) return false;
    if (settings[id] == 0xFFFF) return false;
    if (settings[id] < 10) return false;
    period = settings[id];
    return true;
}
int main() {
    for (uint32_t id = 0; id < kSensors; ++id) {
        uint16_t period;
        if (read_period(id, period)) start(id, period);
        else start(id, kDefaultPeriod);
    }
    return 0;
}
```

```text
$ ./run.sh nano with_bool.cpp
sensor 0: period 250
sensor 1: period 100
sensor 2: period 100
sensor 3: period 500
sensor 4: period 100
exit=0
```

멈추지는 않는데 2번과 4번이 틀렸습니다. 설정이 깨진 센서와 설정이 없는 센서가 기본값으로 돌고 있고, 아무도 그 사실을 모릅니다. `false` 하나에 세 이유를 뭉쳤으니 호출한 쪽은 구별할 방법이 없습니다. **이유를 버린 자리는 함수 안인데, 틀린 동작은 함수 밖에서 나옵니다.**

반환 타입을 이유가 든 `enum`으로 바꾸면 고쳐집니다.

```cpp title="with_code.cpp"
#include "settings.h"

// After Ok, the same numbers as ConfigError.
enum class [[nodiscard]] Status : uint8_t { Ok, NoSuchSlot, Blank, BadValue };
Status read_period(uint32_t id, uint16_t& period) {
    if (id >= settings.size()) return Status::NoSuchSlot;
    if (settings[id] == 0xFFFF) return Status::Blank;
    if (settings[id] < 10) return Status::BadValue;
    period = settings[id];
    return Status::Ok;
}
int main() {
    for (uint32_t id = 0; id < kSensors; ++id) {
        uint16_t period = 0;
        const Status status = read_period(id, period);
        if (status == Status::Ok) start(id, period);
        else if (status == Status::Blank) start(id, kDefaultPeriod);
        else turn_off(id, ConfigError(status));
    }
    return 0;
}
```

출력은 예외를 쓴 것과 같습니다. 표준 라이브러리가 필요 없고, 참조를 포인터로, `enum class`를 `enum`으로 바꾸면 C에서도 쓸 수 있는 모양입니다. C23 전의 C라면 `[[nodiscard]]`와 `: uint8_t`도 뺍니다. 약점은 결과가 둘로 나뉘는 것입니다. `status`를 보지 않고 `period`를 써도 컴파일러가 막지 않습니다. 이 코드가 `period`를 0으로 초기화하는 것도 그때 쓰레기 값을 읽지 않기 위해서입니다. `[[nodiscard]]`가 하는 일은 [결과를 버린 호출을 빌드로 막기](#결과를-버린-호출을-빌드로-막기)에서 봅니다.

### 패턴 2 — `std::optional` (C++17)

`std::optional<T>`는 값이 있거나 비어 있는 상자입니다. 값과 성공 여부가 한 객체에 들어가므로 참조 인자가 사라집니다.

```cpp title="with_optional.cpp"
#include <optional>
#include "settings.h"

std::optional<uint16_t> read_period(uint32_t id) {
    if (id >= settings.size()) return std::nullopt;
    if (settings[id] == 0xFFFF) return std::nullopt;
    if (settings[id] < 10) return std::nullopt;
    return settings[id];
}
int main() {
    for (uint32_t id = 0; id < kSensors; ++id)
        start(id, read_period(id).value_or(kDefaultPeriod));
    return 0;
}
```

호출하는 쪽은 한 줄이 됐습니다. 하지만 `./run.sh nano with_optional.cpp`의 출력은 `with_bool.cpp`와 똑같습니다. 비었다는 사실만 있고 이유가 없기 때문입니다.

`optional`은 실패 이유가 하나뿐이거나 이유가 달라도 할 일이 같을 때 맞습니다. "아직 측정값이 없음"이 그런 경우입니다. 이 함수처럼 이유에 따라 할 일이 갈리면 맞지 않습니다.

### 패턴 3 — `std::expected` (C++23)

`std::expected<T, E>`는 값 `T`나 오류 `E` 중 하나를 담습니다. 실패는 `std::unexpected(이유)`로 만듭니다. 아래 파일은 `-DUSE_TL`을 주면 다음 절의 `tl::expected`로 바뀝니다.

```cpp title="with_expected.cpp"
#ifdef USE_TL
#include "expected.hpp"            // tl::expected 1.3.1
namespace lib = tl;
#else
#include <expected>
namespace lib = std;
#endif
#include "settings.h"

lib::expected<uint16_t, ConfigError> read_period(uint32_t id) {
    if (id >= settings.size()) return lib::unexpected(ConfigError::NoSuchSlot);
    if (settings[id] == 0xFFFF) return lib::unexpected(ConfigError::Blank);
    if (settings[id] < 10) return lib::unexpected(ConfigError::BadValue);
    return settings[id];
}
int main() {
    for (uint32_t id = 0; id < kSensors; ++id) {
        const auto period = read_period(id);
        if (period) start(id, *period);
        else if (period.error() == ConfigError::Blank) start(id, kDefaultPeriod);
        else turn_off(id, period.error());
    }
    return 0;
}
```

`./run.sh nano with_expected.cpp -std=c++23`의 출력은 예외를 쓴 것과 같습니다. 선언만 봐도 실패할 수 있고 어떤 이유가 나오는지 압니다. 값은 `*period`로 꺼내며, 그전에 `if (period)`로 확인해야 합니다. 확인하지 않은 `*period`는 미정의 동작이고 `period.value()`는 앞에서 본 대로 `abort()`입니다.

상자의 크기는 담는 것과 상태 표시, 정렬 때문에 생기는 빈칸을 더한 값입니다. 여기에는 다음 절에서 받을 `expected.hpp`도 필요합니다.

```cpp title="sizes.cpp"
#include <expected>
#include <optional>
#include <stdint.h>
#include "expected.hpp"
enum class Small : uint8_t { A };                     // one byte
enum class Wide { A };                                // int by default
struct Log { uint32_t words[64]; };                   // 256 bytes

static_assert(sizeof(std::optional<uint8_t>) == 2 && sizeof(std::optional<float>) == 8);
static_assert(sizeof(std::expected<uint8_t, Small>) == 2);
static_assert(sizeof(std::expected<uint8_t, Wide>) == 8);
static_assert(sizeof(tl::expected<uint8_t, Small>) == 2);
static_assert(sizeof(std::optional<Log>) == 260);
```

`main()`이 없으므로 `arm-none-eabi-g++ -mcpu=cortex-m4 -mthumb -std=c++23 -c sizes.cpp`로 컴파일만 합니다. 이 파일은 Cortex-M4용 GCC 14.2.1, PC의 GCC 16.2.0(libstdc++)과 Clang 23.1.8(libc++)에서 모두 컴파일됐습니다. 오류 `enum`을 `uint8_t` 기반으로 두면 `std::expected<uint8_t, E>`가 2바이트인데, 기반 타입을 적지 않으면 `int`라서 8바이트가 됩니다. 256바이트 구조체를 담은 `optional`은 260바이트입니다. 큰 결과는 호출한 쪽이 준 버퍼에 쓰고, 상태만 오류 코드나 `expected<void, E>`로 돌려주면 이 덩어리를 반환하지 않아도 됩니다.

여러 단계를 잇는 `and_then()`과 오류 타입을 바꾸는 `transform_error()`는 [Part 3-07](/blog/embedded/embedded-cpp/part3-07-expected#monadic-operations-c23)에 있습니다.

### 패턴 4 — `tl::expected` (C++11 이후)

`std::expected`는 C++23 라이브러리 기능입니다. 프로젝트가 C++17에 묶여 있으면 [TartanLlama/expected](https://github.com/TartanLlama/expected)의 헤더 하나로 같은 모양을 쓸 수 있습니다. 버전을 고정해 받습니다.

```bash
curl -fLO https://raw.githubusercontent.com/TartanLlama/expected/v1.3.1/include/tl/expected.hpp
./run.sh nano with_expected.cpp -DUSE_TL
```

출력도 text 크기도 `std::expected`와 같습니다. 다른 점은 실패한 `value()`입니다. `std::expected`는 `abort()`를 부르지만 이 헤더는 예외가 꺼져 있으면 `std::terminate()`를 부릅니다. `full`로 링크할 때 이 차이가 커집니다. `std::terminate()`가 메시지 출력 코드를 끌고 와서 `value()` 한 번에 text가 77,388바이트가 됐습니다(`./run.sh full fail.cpp -std=c++23 -DTL`). 같은 일을 하는 `std::expected`(`-DEXPECTED`)는 554바이트였습니다. `value()` 대신 확인한 뒤 `*`를 쓰면 이 크기 차이는 생기지 않습니다.

## 크기는 무엇이 만드나

이제 제목의 첫 항목입니다. 지금까지 만든 펌웨어의 크기를 나란히 놓습니다. 단위는 바이트이고, RAM은 `.data`와 `.bss`의 합입니다. text는 플래시에 놓이는 코드와 읽기 전용 데이터입니다. `.ARM.exidx`와 `.ARM.extab`은 예외가 지나갈 때 함수를 어떻게 정리할지 적은 표이고 text에 포함됩니다. [아래](#armexidx는-던지지-않아도-생깁니다)에서 다시 봅니다.

| 펌웨어 | 내 코드의 예외 | 라이브러리 | text | RAM | `.ARM.exidx` | `.ARM.extab` |
| --- | --- | --- | ---: | ---: | ---: | ---: |
| `with_at.cpp -DCATCH` | 켬 | `full` | **84,204** | 2,648 | 608 | 444 |
| `with_throw.cpp` | 켬 | `full` | 77,892 | 2,192 | 456 | 292 |
| `with_throw.cpp` + `verbose.cpp` | 켬 | `full` | 15,017 | 1,808 | 448 | 252 |
| `with_at.cpp` | **끔** | `full` | **83,992** | 2,648 | 552 | 392 |
| `with_code.cpp` | 켬 | `full` | 5,155 | 652 | 192 | 12 |
| `with_at.cpp` | 끔 | `nano` | 669 | 92 | 0 | 0 |
| `with_expected.cpp` | 끔 | `nano` | 581 | 8 | 0 | 0 |
| `with_code.cpp` | 끔 | `nano` | 533 | 8 | 0 | 0 |
| `with_optional.cpp` | 끔 | `nano` | 511 | 8 | 0 | 0 |
| `with_bool.cpp` | 끔 | `nano` | 481 | 8 | 0 | 0 |

예외를 던지고 잡는 펌웨어는 표의 RAM에 더해, `main` 전에 비상용 메모리 1,088바이트를 힙에서 받습니다. 아래 네 줄은 `full`로 링크해도 크기가 같습니다. 라이브러리에서 가져오는 것이 없기 때문입니다. 표에서 읽을 것은 두 가지입니다.

**던지는 라이브러리 함수를 부르고 있으면 옵션만으로는 거의 줄지 않습니다.** 도입의 펌웨어는 예외를 켰을 때 84,204바이트, `catch`를 지우고 껐을 때 83,992바이트입니다. 212바이트만 줄었습니다. `full`의 `at()` 하나가 예외 처리 코드를 모두 불러오기 때문입니다.

반대로 던지는 함수를 하나도 부르지 않으면 옵션이 거의 전부를 정합니다. 소멸자가 있는 함수 100개를 만들고, 거기에 `at()` 하나를 더할지 말지를 바꿔 봅니다.

```cpp title="cleanup.cpp"
#include "settings.h"

struct Other { ~Other() { put(""); } };                         // something to clean up
template <int N> __attribute__((noinline)) void unrelated() {
    Other other;
    if constexpr (N > 1) unrelated<N - 1>();
    put("");
}
int main() {
    unrelated<100>();
#ifdef AT
    start(0, settings.at(read_baud() - 115200));
#endif
    return 0;
}
```

| `full`로 링크한 `cleanup.cpp` | `-fexceptions` | `-fno-exceptions` | 차이 |
| --- | ---: | ---: | ---: |
| `at()` 있음 (`-DAT`) | 90,844 | 86,808 | 4,036 |
| `at()` 없음 | 84,236 | 3,131 | **81,105** |

`at()`이 있으면 줄어드는 것은 내 함수 100개의 정리 코드와 표뿐입니다. `at()`이 없으면 80 KB 가까이가 옵션 하나로 사라집니다. 예외를 켜고 컴파일한 함수에 소멸자가 있으면, 되감을 때 그 소멸자를 부르는 정리 코드가 `__gxx_personality_v0`라는 라이브러리 함수를 가리키고, 그것이 종료 처리와 메시지 출력까지 불러오기 때문입니다. **옵션을 끄는 일과 던지는 라이브러리 함수를 치우는 일은 둘 다 해야 합니다.**

**값으로 돌려주는 방법끼리는 차이가 작습니다.** 가장 작은 것과 가장 큰 것이 100바이트 차이입니다. 함수 하나짜리 비교이므로 여기서 순위를 정할 필요는 없습니다. `bool`과 `optional`이 작은 것도 이유를 버린 덕분입니다.

### 맵 파일에서 80 KB의 출처를 찾습니다

`run.sh`가 만드는 `out.map`의 첫 부분에는 라이브러리의 어느 파일을 누가 불렀는지 나옵니다. `./run.sh full with_at.cpp`로 다시 빌드하고 필요한 줄만 봅니다.

```bash
sed 's#[^ ]*/##' out.map |
  grep -A1 -E '^lib.*\((functexcept|eh_throw|eh_terminate|vterminate|cp-demangle|libc_a-sprintf)\.o\)' |
  grep -v '^--'
```

```text
libstdc++.a(functexcept.o)
                              ccjDbidc.o (std::__throw_out_of_range_fmt(char const*, ...))
libstdc++.a(eh_terminate.o)
                              libstdc++.a(eh_alloc.o) (std::terminate())
libstdc++.a(eh_throw.o)
                              libstdc++.a(functexcept.o) (__cxa_throw)
libstdc++.a(vterminate.o)
                              libstdc++.a(eh_terminate.o) (__gnu_cxx::__verbose_terminate_handler())
libstdc++.a(cp-demangle.o)
                              libstdc++.a(vterminate.o) (__cxa_demangle)
libc.a(libc_a-sprintf.o)
                              libstdc++.a(cp-demangle.o) (sprintf)
```

윗줄이 링크된 파일이고 아랫줄이 부른 쪽입니다. `ccjDbidc.o`는 임시 이름이라 매번 다르며 여기서는 `with_at.cpp`입니다. `at()`이 `functexcept.o`를, 그것이 `throw`를 불렀습니다. 그 아래로 종료 처리, 타입 이름 해석기, `sprintf`가 이어지는 것은 [Part 1-03](/blog/embedded/embedded-cpp/part1-03-runtime-requirements#라이브러리-고르기--none-nano-full)에서 함수 안 `static`이 끌고 온 사슬과 같습니다.

파일별 코드 크기는 맵의 뒷부분을 더하면 나옵니다. 여기서는 예외를 던지고 잡는 `with_throw.cpp`로 재고, 프로그램의 출력은 생략합니다.

```bash title="members.sh"
#!/bin/bash
# usage: ./members.sh out.map    code bytes (.text only) per linked file, largest first
awk '
  /^Linker script and memory map/ { on = 1 }
  on && /^ \.text[^ ]*$/ { long_name = 1; next }     # the numbers are on the next line
  on && /^ \.text/ { long_name = 0; size = $3; file = $4 }
  long_name        { long_name = 0; size = $2; file = $3 }
  size             { sub(/.*\//, "", file); print size, file; size = "" }
' "$1" | while read -r size file; do echo "$((size)) $file"; done |
awk '{ sum[$2] += $1; all += $1 }
     END { for (f in sum) if (sum[f]) print sum[f], f; print all, "total" }' | sort -rn
```

```text
$ ./run.sh full with_throw.cpp -fexceptions
$ ./members.sh out.map | head -6
70806 total
28496 libstdc++.a(cp-demangle.o)
8720 libc.a(libc_a-svfprintf.o)
4860 libc.a(libc_a-vfiprintf.o)
4464 libc.a(libc_a-dtoa.o)
2688 libgcc.a(unwind-arm.o)
```

코드 70,806바이트 가운데 위쪽 네 파일이 46,540바이트입니다. 예외를 던지고 잡는 코드가 아니라 **죽을 때 메시지를 찍는 코드**입니다. 던진 자리에서 `catch`까지 함수를 하나씩 거슬러 올라가며 정리하는 일을 되감기(unwind)라고 하는데, 그 일을 하는 `unwind-arm.o`는 2,688바이트뿐입니다. [Part 1-03](/blog/embedded/embedded-cpp/part1-03-runtime-requirements#라이브러리-고르기--none-nano-full)의 `verbose.cpp`를 함께 링크해 메시지 출력을 짧은 함수로 바꾸면, `catch`는 그대로 동작하면서 text가 77,892에서 15,017바이트로 줄어듭니다(`./run.sh full with_throw.cpp verbose.cpp -fexceptions`). `enum`을 던지는 이 펌웨어라면 이 숫자가 예외의 고정 비용에 가깝습니다. `at()`처럼 표준 예외 클래스를 던지면 `verbose.cpp`를 써도 21,573바이트입니다.

### `.ARM.exidx`는 던지지 않아도 생깁니다

`with_code.cpp`에는 `throw`가 없습니다. 그런데 `-fexceptions`를 켜자 533바이트가 5,155바이트가 됐습니다. 예외가 이 함수를 *지나갈 수도* 있으므로 컴파일러가 함수마다 되감는 방법을 적어 두기 때문입니다.

- `.ARM.exidx`는 함수의 시작 주소와 되감는 방법을 8바이트로 적은 목록입니다. 주소 순으로 정렬돼 있습니다.
- `.ARM.extab`은 8바이트에 다 못 적는 내용입니다. 불러야 할 소멸자와 `catch`의 위치가 여기 들어갑니다.

표만이라면 204바이트입니다. 나머지는 그 표를 읽는 libgcc의 되감기 코드이고, 표가 `__aeabi_unwind_cpp_pr0`를 참조하기 때문에 따라옵니다. 소멸자가 있는 함수가 하나라도 섞이면 앞의 `cleanup.cpp`처럼 훨씬 커집니다. 던지는 코드가 없는 프로젝트도 `-fno-exceptions`를 켤 이유가 여기 있습니다.

## 시간은 무엇에 달려 있나

제목의 둘째 항목인 결정성(determinism)은 "이 일이 늦어도 언제 끝나는지 미리 말할 수 있는가"입니다. 빠르냐가 아니라 **시간이 무엇에 따라 바뀌는지 다 아느냐**의 문제입니다.

실패가 여러 함수를 거쳐 올라오는 상황을 만듭니다. `layer<N>`은 정리할 것(`Bus`)을 하나씩 들고 다음 층을 부르고, 맨 아래 `layer<0>`이 실패합니다. `-DTHROW`면 예외로, 아니면 오류 코드로 올립니다. `main()`은 성공 한 번과 실패 두 번을 `mark()` 사이에 끼워 실행합니다.

```cpp title="depth.cpp"
#include "board.h"
#ifndef DEPTH
#define DEPTH 4
#endif
volatile uint32_t released = 0;
struct Bus {                                                    // every layer owes this cleanup
    __attribute__((always_inline)) ~Bus() { released = released + 1; }
};

#ifdef THROW
template <int N> __attribute__((noinline)) uint32_t layer(uint32_t raw) {
    Bus bus;
    return layer<N - 1>(raw) + 1;
}
template <> __attribute__((noinline)) uint32_t layer<0>(uint32_t raw) {
    if (raw == 0) throw 7;
    return raw;
}
uint32_t request(uint32_t raw) {
    try { return layer<DEPTH>(raw); } catch (int) { return 0; }
}
#else
template <int N> __attribute__((noinline)) int layer(uint32_t raw, uint32_t& value) {
    Bus bus;
    if (const int error = layer<N - 1>(raw, value)) return error;
    value += 1;
    return 0;
}
template <> __attribute__((noinline)) int layer<0>(uint32_t raw, uint32_t& value) {
    if (raw == 0) return 7;
    value = raw;
    return 0;
}
uint32_t request(uint32_t raw) {
    uint32_t value;
    return layer<DEPTH>(raw, value) ? 0 : value;
}
#endif
#ifdef EXTRA                                                    // more functions with cleanup
struct Other { ~Other() { put(""); } };
template <int N> __attribute__((noinline)) void unrelated() {
    Other other;
    if constexpr (N > 1) unrelated<N - 1>();
    put("");
}
#endif
extern "C" __attribute__((noinline)) void mark() { __asm__ volatile(""); }

int main() {
    const uint32_t good = read_baud(), bad = good - 115200;
#ifdef EXTRA
    unrelated<EXTRA>();
#endif
    released = 0;
    mark(); const uint32_t a = request(good);
    mark(); const uint32_t b = request(bad);
    mark(); const uint32_t c = request(bad);
    mark();
    put_num("ok ", a != 0 && b == 0 && c == 0);
    put_num("released ", released);
    return 0;
}
```

```text
$ ./run.sh nano depth.cpp
ok 1
released 12
exit=0
$ ./trace.sh count
62 50 48

$ ./run.sh full depth.cpp -DTHROW -fexceptions
ok 1
released 12
exit=0
$ ./trace.sh count
48 11389 11387
```

두 방법 모두 `released`가 12입니다. 네 층이 세 번 불렸으니 소멸자가 빠짐없이 돈 것입니다. **예외를 꺼도 `return`으로 나가면 소멸자는 돕니다.**

`count`의 세 숫자는 성공, 첫 실패, 둘째 실패에 실행한 명령 수입니다. QEMU가 센 명령의 개수이지 실물 보드의 사이클이 아닙니다. 실물에서는 명령마다 걸리는 사이클이 다르고 플래시 대기 시간도 더해집니다. `Bus`의 소멸자에 `always_inline`을 붙인 것은 층 수에 따라 컴파일러가 인라인 여부를 바꾸지 않게 하려는 것입니다. `-DDEPTH=`를 바꿔 가며 잰 결과입니다.

| 거친 층 | 오류 코드, 성공 | 오류 코드, 실패 | 예외, 성공 | 예외, 실패 |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 26 | 23 | 21 | 5,585 |
| 2 | 38 | 32 | 30 | 7,683 |
| 4 | 62 | 50 | 48 | 11,389 |
| 8 | 110 | 86 | 84 | 19,445 |
| 16 | 206 | 158 | 156 | 35,579 |

성공할 때는 예외 쪽이 적습니다. 층마다 9개로, 결과를 검사하는 오류 코드의 12개보다 적습니다. 실패할 때는 크게 갈립니다. 오류 코드는 층마다 9개 늘어나는데 예외는 2,000개쯤 늘어나고, 층이 하나뿐이어도 5,000개를 넘습니다. 되감기가 하는 일을 보면 이유가 나옵니다.

![왼쪽은 오류 코드로, 실패한 layer 0에서 request까지 함수마다 소멸자를 부르고 7을 반환하며 올라간다. 오른쪽은 예외로, 1단계에서 throw 자리부터 catch까지 함수마다 .ARM.exidx를 검색하며 올라가고, 2단계에서 같은 길을 다시 검색하며 소멸자를 부른다](/images/blog/embedded-cpp/diagrams/part3-05-return-vs-unwind.svg)

그림은 `-DDEPTH=2`인 경우입니다. 층이 늘면 가운데 상자와 점이 그만큼 늘어납니다. Arm의 예외 처리 규격인 EHABI(Exception Handling ABI)는 되감기를 두 단계로 나눕니다. 1단계에서는 아무것도 정리하지 않고 받을 `catch`가 있는지만 찾습니다. 2단계에서 같은 길을 다시 가며 소멸자를 부릅니다. 그림의 점마다 libgcc는 `.ARM.exidx`에서 지금 함수를 이진 검색합니다. 그래서 실행하는 명령 수가 특히 다음에 달려 있습니다.

| 명령 수를 바꾸는 것 | 오류 코드 | 예외 | 근거 |
| --- | --- | --- | --- |
| 거친 함수의 수 | 그렇다 | 그렇다. 두 번 지나감 | 위 표(함수 수), EHABI(두 단계) |
| 펌웨어 전체의 함수 수 | 아니다 | 그렇다 | 아래 실험, `search_EIT_table()` |
| 힙의 상태 | 아니다 | 그렇다 | `__cxa_allocate_exception()`이 `malloc()`을 부름 |

아래 두 줄이 예외에만 있는 성질입니다. 그 가운데 함수 수를 실험으로 봅니다. 네 층을 그대로 두고, 소멸자가 있는 상관없는 함수를 `-DEXTRA=`로 늘렸습니다.

| `-DEXTRA=` | `.ARM.exidx` (바이트) | 예외, 실패 | 오류 코드, 실패 |
| ---: | ---: | ---: | ---: |
| 없음 | 496 | 11,389 | 50 |
| 1 | 504 | 11,271 | 50 |
| 100 | 1,296 | 12,265 | 50 |
| 200 | 2,096 | 12,207 | 50 |
| 400 | 3,696 | 12,697 | 50 |

실패 경로는 한 글자도 바꾸지 않았는데 명령 수가 11,271개에서 12,697개까지 움직였습니다. 함수가 많은 쪽이 대체로 크지만 하나 더할 때마다 느는 것은 아니고, 줄어드는 때도 있습니다. 다른 팀이 다른 파일에 함수를 더해도 내 실패 경로가 실행하는 명령 수가 바뀐다는 뜻입니다.

예외가 무작위로 느려지는 것은 아닙니다. QEMU에서 같은 펌웨어를 다시 돌리면 같은 숫자가 나옵니다. 상한을 계산하려면 실패 경로만이 아니라 최종 링크 결과와 힙까지 알아야 한다는 점이 다릅니다. 1 ms 제어 루프 안의 실패라면 오류 코드 쪽이 계산하기 쉽습니다. 부팅 때 설정을 한 번 읽는 자리라면 이 차이는 문제가 되지 않습니다.

## 무엇을 고를까

예외를 쓸 수 있는 프로젝트인지 먼저 봅니다. 코딩 규칙이 예외를 금지하면 둘째 줄은 건너뜁니다. 그다음은 위에서부터 읽다가 처음 맞는 줄을 고릅니다.

| 상황 | 고르는 것 | 이유 |
| --- | --- | --- |
| 실패가 곧 프로그램의 버그임. 이미 확인한 번호가 범위를 벗어난 경우 | 기록하고 재시작 | 호출한 쪽도 할 수 있는 일이 없습니다. `abort()`를 `last_words.cpp`처럼 바꿔 둡니다 |
| 실패가 여러 층을 지나 한곳에서 처리되고, 마감 시간이 없고, 플래시를 15 KB쯤 더 쓸 수 있음 | 예외와 `full` | 중간 층의 검사 코드가 사라집니다. `verbose.cpp`를 함께 쓰고 `nano`는 쓰지 않습니다 |
| C에서도 부르는 함수, 결과가 큰 버퍼 | 오류 코드 | C에는 `optional`과 `expected`가 없고, 큰 값을 상자째 반환하지 않아도 됩니다 |
| 실패 이유가 하나이거나, 이유가 달라도 할 일이 같음 | `std::optional` | 가장 짧고, 버릴 이유가 없습니다 |
| 이유에 따라 할 일이 다름 | `std::expected`, C++23이 없으면 `tl::expected` | 값과 이유가 함께 옵니다. 실패할 수 있음이 선언에 보입니다 |

도입의 `read_period()`는 마지막 줄입니다. 이 펌웨어는 예외를 끄기로 했으므로 둘째 줄은 건너뛰고, 빈 칸은 기본값으로 시작하고 깨진 값은 센서를 꺼야 하기 때문입니다. 한 프로젝트에서 여럿을 섞어도 되지만, 같은 모듈 안에서는 하나로 맞춰야 호출하는 쪽이 헷갈리지 않습니다. 오류마다 재시도할지, 이유를 어느 층까지 올릴지는 [Part 3-06](/blog/embedded/embedded-cpp/part3-06-error-handling-patterns)에서 정합니다.

## 예외를 끈 코드가 만나는 경계

### 예외를 켠 라이브러리와 함께 링크하면

내 코드는 예외를 껐는데 외부 라이브러리가 예외를 던지는 경우입니다. 링크는 경고 없이 됩니다. 아래에서 `bus_lib.cpp`는 던지는 라이브러리, `sample.cpp`는 예외를 끈 내 코드, `app.cpp`는 예외를 켠 호출자입니다. 예외는 라이브러리에서 나와 내 함수를 지나 `app.cpp`의 `catch`로 가려 합니다.

```cpp title="bus_lib.cpp"
#include "board.h"
void read_raw(uint32_t raw) { if (raw == 0) throw 7; }          // a library that throws

bool try_read_raw(uint32_t raw) noexcept {                      // the boundary
    try { read_raw(raw); return true; } catch (...) { return false; }
}
```

`sample()`은 들어올 때 버스를 잠그고 나갈 때 소멸자로 풉니다. `unlock`이 찍히는지가 볼 곳입니다.

```cpp title="sample.cpp"
#include "board.h"
void read_raw(uint32_t raw);
bool try_read_raw(uint32_t raw) noexcept;

struct BusLock {
    BusLock() { put("lock\n"); }
    ~BusLock() { put("unlock\n"); }
};
void sample(uint32_t raw) {                                     // my code
    BusLock lock;
#ifdef BOUNDARY
    if (!try_read_raw(raw)) { put("read failed\n"); return; }
#else
    read_raw(raw);
#endif
    put("sampled\n");
}
```

`app.cpp`는 0을 넘겨 라이브러리가 반드시 던지게 합니다.

```cpp title="app.cpp"
#include "board.h"
void sample(uint32_t raw);
int main() {
    try { sample(read_baud() - 115200); } catch (int) { put("caught\n"); }
    return 0;
}
```

`sample.cpp`만 옵션을 바꿔 컴파일하고 나머지와 링크합니다.

```bash title="mix.sh"
#!/bin/bash
# usage: ./mix.sh options for sample.cpp       everything else is built with -fexceptions
arm-none-eabi-g++ -mcpu=cortex-m4 -mthumb -std=c++17 -Os -fno-rtti "$@" -c sample.cpp -o sample.o &&
  ./run.sh full app.cpp bus_lib.cpp sample.o -fexceptions
```

```text
$ ./mix.sh -fexceptions
lock
unlock
caught
exit=0

$ ./mix.sh -fno-exceptions
lock
terminate called after throwing an instance of 'int'
exit=1

$ ./mix.sh -fno-exceptions -funwind-tables
lock
caught
exit=0
```

둘째 줄은 `catch`가 있는데도 멈췄습니다. `sample()`에 되감는 방법이 없어서입니다. `arm-none-eabi-readelf -u out.elf`로 보면 이 함수의 `.ARM.exidx` 항목이 `0x1 [cantunwind]`, 곧 "되감을 수 없음"입니다.

셋째가 가장 위험합니다. `-funwind-tables`는 코드는 그대로 두고 되감기 표만 만드는 옵션입니다. 멈춘 자리에서 스택을 거슬러 올라가 보려고 켜기도 합니다. 이 툴체인에서 예외는 `sample()`을 지나가 `catch`까지 갔고 프로그램은 정상으로 끝났습니다. 그런데 `unlock`이 없습니다. 예외를 끄고 컴파일한 함수에는 되감을 때 소멸자를 부르는 코드가 없기 때문입니다. **잠금이 걸린 채로 프로그램이 계속 돕니다.**

그래서 예외가 내 코드에 들어오기 전에 값으로 바꿉니다. `bus_lib.cpp`의 `try_read_raw()`가 그 일을 하며, 이 함수가 든 파일은 예외를 켜고 컴파일해야 합니다. `noexcept`는 혹시 빠져나가는 예외가 있어도 여기서 멈추게 합니다. 여기서는 실패하면 할 일이 하나뿐이라 `bool`로 충분합니다. 이유에 따라 할 일이 다르면 예외 타입마다 `catch`를 두고 `std::expected`의 오류로 바꿉니다.

```text
$ ./mix.sh -fno-exceptions -DBOUNDARY
lock
read failed
unlock
exit=0
```

### 생성자가 실패하면

생성자는 반환값이 없어서 예외 없이는 실패를 알릴 방법이 없습니다. 실패 표시를 멤버에 남기는 방법과, 객체를 만들어 주는 함수를 따로 두는 방법을 비교합니다.

```cpp title="ctor.cpp"
#include <expected>
#include "settings.h"

#ifdef FLAG                                           // Bad: a broken object that looks usable
class Sampler {
public:
    explicit Sampler(uint32_t id) : id_(id) {
        if (id >= settings.size()) return;            // no way to return an error from here
        period_ = settings[id];
        ok_ = true;
    }
    bool ok() const { return ok_; }
    void run() const { start(id_, period_); }
private:
    uint32_t id_;
    uint16_t period_ = 0;
    bool ok_ = false;
};
int main() {
    Sampler sampler(4);
    sampler.run();                                    // nobody asked ok()
    return 0;
}
#else                                                 // Good: no setting, no object
class Sampler {
public:
    static std::expected<Sampler, ConfigError> open(uint32_t id) {
        if (id >= settings.size()) return std::unexpected(ConfigError::NoSuchSlot);
        return Sampler(id, settings[id]);
    }
    void run() const { start(id_, period_); }
private:
    Sampler(uint32_t id, uint16_t period) : id_(id), period_(period) {}
    uint32_t id_;
    uint16_t period_;
};
int main() {
    const auto sampler = Sampler::open(4);
    if (sampler) sampler->run();
    else turn_off(4, sampler.error());
    return 0;
}
#endif
```

```text
$ ./run.sh nano ctor.cpp -std=c++23 -DFLAG
sensor 4: period 0
exit=0

$ ./run.sh nano ctor.cpp -std=c++23
sensor 4: off, error 1
exit=0
```

`ok()`를 한 번 잊으면 주기 0으로 센서가 돕니다. `open()`은 실패하면 `Sampler`를 아예 만들지 않고, 생성자가 `private`이라 밖에서 직접 만들 수도 없습니다. 자원을 쥐는 클래스에서 주의할 점은 [Part 2-01](/blog/embedded/embedded-cpp/part2-01-raii-basics#4-constructor에서-실패)에 있습니다.

### 결과를 버린 호출을 빌드로 막기

예외는 무시하면 프로그램이 멈추지만 반환값은 무시해도 조용합니다. 설정 저장이 실패했는데 아무도 보지 않는 식입니다. `[[nodiscard]]`는 반환값을 버리면 경고하라는 표시이고, `-Werror=unused-result`는 그 경고를 오류로 올립니다. 어떤 타입이 걸리는지 봅니다.

```cpp title="ignored.cpp"
#include <expected>
#include <optional>
#include <stdint.h>
enum class PlainStatus : uint8_t { Ok, Timeout };
enum class [[nodiscard]] Status : uint8_t { Ok, Timeout };

bool save_bool(uint32_t id);
PlainStatus save_plain(uint32_t id);
Status save_status(uint32_t id);
std::optional<uint32_t> save_optional(uint32_t id);
std::expected<void, PlainStatus> save_expected(uint32_t id);
[[nodiscard]] std::expected<void, PlainStatus> save_marked(uint32_t id);

void save_all() {
    save_bool(0);
    save_plain(1);
    save_status(2);
    save_optional(3);
    save_expected(4);
    save_marked(5);
    (void)save_status(6);                             // discarded on purpose
}
```

```text
$ arm-none-eabi-g++ -std=c++23 -Werror=unused-result -c ignored.cpp 2>&1 | grep error:
ignored.cpp:17:16: error: ignoring returned value of type 'Status', declared with attribute 'nodiscard' [-Werror=unused-result]
ignored.cpp:20:16: error: ignoring return value of 'std::expected<void, PlainStatus> save_marked(uint32_t)', declared with attribute 'nodiscard' [-Werror=unused-result]
```

걸린 것은 `[[nodiscard]]`를 직접 적은 둘뿐입니다. `bool`도 `optional`도, **`std::expected`도 그냥 지나갔습니다.** GCC 16.2.0에서는 `save_expected()`도 오류가 됩니다. 그 버전의 libstdc++가 `expected` 클래스에 `[[nodiscard]]`를 붙였기 때문입니다. PC 단위 시험은 GCC 16으로, 펌웨어는 14.2로 빌드한다면 PC에서 잡히는 것이 펌웨어 빌드에서는 안 잡힙니다.

직접 만든 오류 타입에는 `Status`처럼 타입에 붙입니다. 그 타입을 반환하는 함수가 모두 걸립니다. `optional`과 GCC 14.2의 `std::expected`를 반환하는 함수에는 함수마다 붙입니다. `tl::expected` 1.3.1은 클래스에 이미 붙어 있어 그냥 버려도 걸립니다. 일부러 버릴 때는 `(void)`를 적습니다.

이 표시는 **버린 호출만** 잡습니다. `auto r = save_marked(5);`처럼 변수에 받아 두고 확인하지 않는 것은 잡지 못합니다.

Clang은 옵션 이름이 다릅니다. Clang 23.1.8은 타입에 붙인 표시를 `-Wunused-value`로 경고합니다. `-Werror=unused-result`만 켜면 `save_status()`는 경고에 그치므로 `-Werror=unused-value`도 함께 줍니다. libc++의 `std::expected`에는 클래스에 붙은 표시가 없어 `save_expected()`는 Clang에서도 지나갑니다.

### 오류 메시지를 `std::string`에 담으면

실패를 자세히 알리려고 오류 타입에 `std::string`을 넣기 쉽습니다. 짧은 문자열은 객체 안에 들어가지만(SSO, Small String Optimization) 그보다 길면 힙에서 메모리를 받습니다. 오류를 알리는 코드가 다시 실패할 수 있게 되는 셈입니다.

```cpp title="message.cpp"
#include <string>
#include "settings.h"
#ifdef STRING
struct Failure { std::string text; };                 // Bad: the text needs the heap
Failure describe(ConfigError) { return {"settings slot was never written"}; }
const char* text_of(const Failure& f) { return f.text.c_str(); }
#else
struct Failure { ConfigError code; };                 // Good: one byte, the text stays in flash
Failure describe(ConfigError e) { return {e}; }
const char* text_of(const Failure& f) {
    switch (f.code) {
    case ConfigError::NoSuchSlot: return "no settings slot for this sensor";
    case ConfigError::Blank:      return "settings slot was never written";
    case ConfigError::BadValue:   return "period is out of range";
    }
    return "unknown";
}
#endif
int main() {
    const Failure f = describe(settings[1] == 0xFFFF ? ConfigError::Blank : ConfigError::BadValue);
    put(text_of(f));
    put_num("\nsizeof ", sizeof(Failure));
    return 0;
}
```

| `nano` 빌드 | text | `sizeof(Failure)` | 힙 함수 |
| --- | ---: | ---: | --- |
| `enum`과 `switch` (`message.cpp`) | 532 | 1 | 없음 |
| `std::string` (`-DSTRING`) | 1,670 | 24 | `_malloc_r`, `_sbrk` 있음 |

오류에는 번호만 담고, 문장은 출력할 때 고릅니다. 문자열 리터럴은 이 링커 스크립트에서 플래시에 놓입니다.

## 내 ELF에 예외가 들어왔는지 검사합니다

지금까지 본 함수는 모두 링크된 ELF에 심벌, 곧 함수와 변수의 이름으로 남습니다([ELF의 심벌 읽기](/blog/embedded/modern-recipes/part3-03-elf-format#심벌과-재배치-이름이-주소가-되는-과정)). 그래서 빌드 끝에 한 번 검사하면, 누군가 `at()`을 쓰거나 라이브러리를 `full`로 바꿨을 때 바로 알 수 있습니다. 조심할 것은 검사가 틀리는 방향입니다. 심벌을 지운 파일에서는 아무 이름도 안 나오는데, 그것을 "깨끗하다"로 읽으면 안 됩니다. 이 스크립트는 시작 주소에 이름이 있는지 먼저 확인하고, 판단할 수 없으면 2로 끝납니다. STM32의 startup 파일처럼 `Reset_Handler`를 약한 심벌(`W`)로 둔 ELF도 받습니다.

```bash title="check_noexcept.sh"
#!/bin/bash
# usage: ./check_noexcept.sh firmware.elf     exit 0: clean, 1: found, 2: could not check
elf=$1; tool=arm-none-eabi
cannot() { echo "cannot check: $1" >&2; exit 2; }
[ $# -eq 1 ] || cannot "pass exactly one ELF file"
command -v $tool-readelf $tool-nm >/dev/null || cannot "$tool tools are not in PATH"
header=$($tool-readelf -h "$elf" 2>/dev/null) || cannot "$elf is not a readable ELF file"
grep -q 'Machine: *ARM$' <<<"$header" || cannot "$elf is not built for Arm"
grep -q 'Type: *EXEC' <<<"$header" || cannot "$elf is not a linked executable"
symbols=$($tool-nm -C "$elf" 2>/dev/null) || cannot "nm failed on $elf"
entry=$(sed -n 's/.*Entry point address: *//p' <<<"$header")
grep -qi "^$(printf %08x $((entry & ~1))) [TW] " <<<"$symbols" ||
    cannot "$elf has no symbol at its entry point: stripped?"

found=0
report() {                                            # title, pattern for defined symbols
    local hits
    hits=$(grep -E "^[0-9a-f]+ [TtWV] ($2)" <<<"$symbols" | cut -d' ' -f3-)
    [ -n "$hits" ] || return
    echo "$1:"; sed 's/^/  /' <<<"$hits"; found=1
}
report "exception runtime" '__cxa_throw$|__gxx_personality_v0$|_Unwind_RaiseException$'
report "library functions that throw or abort" 'std::__throw_'
report "silent stop" 'abort$|std::terminate\(\)$'
[ $found = 0 ] && echo "clean: $elf"
exit $found
```

`run.sh`의 출력은 생략합니다.

```text
$ ./run.sh nano with_code.cpp
$ ./check_noexcept.sh out.elf; echo $?
clean: out.elf
0

$ ./run.sh nano with_at.cpp
$ ./check_noexcept.sh out.elf; echo $?
library functions that throw or abort:
  std::__throw_out_of_range_fmt(char const*, ...)
silent stop:
  abort
1

$ arm-none-eabi-strip out.elf -o stripped.elf
$ ./check_noexcept.sh stripped.elf; echo $?
cannot check: stripped.elf has no symbol at its entry point: stripped?
2
```

`.o` 파일, 다른 CPU의 ELF, 없는 파일, 심벌 표가 잘린 파일에도 2로 끝납니다. 빌드에는 `./check_noexcept.sh out.elf || exit 1`처럼 0이 아니면 모두 실패로 넣습니다.

걸리면 이름에 따라 볼 곳이 다릅니다.

| 나온 이름 | 뜻 | 다음에 볼 곳 |
| --- | --- | --- |
| `__cxa_throw` | 던지는 코드가 링크됨 | `full` 라이브러리, 예외를 켠 외부 라이브러리 |
| `__gxx_personality_v0`는 있고 `__cxa_throw`는 없음 | 던지지는 않지만 소멸자 정리 코드나 `catch`가 있음 | `-fexceptions`로 컴파일한 파일 |
| `_Unwind_RaiseException`은 있고 `__cxa_throw`는 없음 | 던지지는 않지만 되감기 표가 있음 | `-fexceptions`나 `-funwind-tables`로 컴파일한 파일 |
| `std::__throw_…` | 실패하면 멈추는 라이브러리 호출 | 이름이 가리키는 함수. 부른 쪽은 `out.map` |
| `abort`만 | `value()`, `nano`의 `new`, 라이브러리의 종료 코드 중 하나 | 부른 쪽은 `out.map`. `--wrap=abort`로 바꾸면 실패 경로가 남아 있어도 목록에서 사라짐 |

이 검사가 보는 것은 링크된 이름입니다. 실제로 그 길을 가는지는 말해 주지 않고, 특정 이름만 골라 지운 파일이나 `__builtin_trap()`으로 멈추는 코드는 알아채지 못합니다. 그래서 `strip`하기 전의 ELF에 겁니다.

## 정리

- `-fno-exceptions`는 내 코드의 `throw`와 `catch`만 막습니다. `at()`과 `new`의 실패는 `nano`에서 조용한 `abort()`, `full`에서 메시지를 남기는 `terminate()`가 됩니다. `value()`는 둘 다 조용합니다.
- `-fno-exceptions`는 내 코드의 표와 정리 코드만 없앱니다. `full`의 `at()`을 부르는 작은 펌웨어는 예외를 꺼도 212바이트만 줄었습니다. 던지는 라이브러리 함수도 함께 치워야 합니다.
- 오류 코드의 명령 수는 그 경로의 코드만 보면 나옵니다. 예외의 명령 수는 거친 함수 수, 펌웨어 전체의 함수 수, 힙에 달려 있습니다.
- 이유에 따라 할 일이 다르면 `bool`이나 `optional`로 줄이지 않습니다. 버린 이유는 호출한 쪽에서 되살릴 수 없습니다.
- 예외는 내 코드에 들어오기 전에 값으로 바꿉니다. 표만 있고 정리 코드가 없는 함수를 예외가 지나가면 잠금이 풀리지 않습니다.

펌웨어의 크기는 Cortex-M4용 `-Os` 빌드의 값이고, 실행 결과와 명령 수는 QEMU에서 나왔습니다. 실물 보드의 시간은 재지 않았습니다.

## 참고 자료

- GCC 14.2.0 libstdc++: [`c++config`](https://github.com/gcc-mirror/gcc/blob/releases/gcc-14.2.0/libstdc%2B%2B-v3/include/bits/c%2B%2Bconfig#L232-L238) — `_GLIBCXX_THROW_OR_ABORT`, [`functexcept.cc`](https://github.com/gcc-mirror/gcc/blob/releases/gcc-14.2.0/libstdc%2B%2B-v3/src/c%2B%2B11/functexcept.cc) — `std::__throw_*`, [`new_op.cc`](https://github.com/gcc-mirror/gcc/blob/releases/gcc-14.2.0/libstdc%2B%2B-v3/libsupc%2B%2B/new_op.cc) — `operator new`의 실패, [`eh_alloc.cc`](https://github.com/gcc-mirror/gcc/blob/releases/gcc-14.2.0/libstdc%2B%2B-v3/libsupc%2B%2B/eh_alloc.cc) — 예외 객체의 `malloc()`과 비상용 메모리
- GCC 14.2.0 libgcc: [`unwind-arm-common.inc`](https://github.com/gcc-mirror/gcc/blob/releases/gcc-14.2.0/libgcc/unwind-arm-common.inc) — `search_EIT_table()`의 이진 검색, 두 단계 되감기
- [libstdc++ 매뉴얼: Exceptions](https://gcc.gnu.org/onlinedocs/libstdc++/manual/using_exceptions.html) — `-fno-exceptions`로 컴파일한 코드를 예외가 지나갈 때
- [GCC 14.2 매뉴얼: Code Generation Options](https://gcc.gnu.org/onlinedocs/gcc-14.2.0/gcc/Code-Gen-Options.html) — `-fexceptions`, `-funwind-tables`
- [GNU ld 매뉴얼: Options](https://sourceware.org/binutils/docs/ld/Options.html) — `--wrap`
- [Arm EHABI 2024Q3](https://github.com/ARM-software/abi-aa/blob/2024Q3/ehabi32/ehabi32.rst) — `.ARM.exidx`의 정렬과 이진 검색, `EXIDX_CANTUNWIND`, 되감기의 두 단계
- C++23 초안 N4950: [\[sequence.reqmts\]](https://timsong-cpp.github.io/cppwp/n4950/sequence.reqmts) — `at()`, [\[string.substr\]](https://timsong-cpp.github.io/cppwp/n4950/string.substr), [\[charconv.from.chars\]](https://timsong-cpp.github.io/cppwp/n4950/charconv.from.chars), [\[expected.object.obs\]](https://timsong-cpp.github.io/cppwp/n4950/expected.object.obs), [\[support.start.term\]](https://timsong-cpp.github.io/cppwp/n4950/support.start.term) — `abort()`와 소멸자, [\[dcl.attr.nodiscard\]](https://timsong-cpp.github.io/cppwp/n4950/dcl.attr.nodiscard)
- [tl::expected 1.3.1](https://github.com/TartanLlama/expected/tree/v1.3.1) — 예외가 꺼졌을 때의 `value()`

## 관련 항목

- [Part 1-02: 컴파일러 플래그](/blog/embedded/embedded-cpp/part1-02-compiler-flags) — `-fno-exceptions`가 오브젝트 하나에서 줄이는 것
- [Part 1-03: 임베디드 C++ 런타임 요구사항](/blog/embedded/embedded-cpp/part1-03-runtime-requirements) — `nano`와 `full`의 차이, `nano`에서 `catch`가 안 되는 이유
- [Part 2-01: RAII 기초](/blog/embedded/embedded-cpp/part2-01-raii-basics) — 소멸자로 자원을 정리하는 방법
- [Part 3-07: std::expected](/blog/embedded/embedded-cpp/part3-07-expected) — `and_then()`, `transform_error()`, `expected<void, E>`

## 다음 글

[Part 3-06: 에러 처리 정책](/blog/embedded/embedded-cpp/part3-06-error-handling-patterns) — 실패를 돌려받은 다음의 일을 정합니다. 어떤 오류를 몇 번 다시 시도하고, 이유를 어디까지 올리고, 되돌릴 수 없는 실패에서 무엇을 남길지입니다.
