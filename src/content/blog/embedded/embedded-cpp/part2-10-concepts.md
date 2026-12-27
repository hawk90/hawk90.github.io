---
title: "C++20 Concepts 활용 — 템플릿 제약과 가독성 개선"
slug: "embedded/embedded-cpp/part2-10-concepts"
date: 2026-04-29T09:18:00
description: "센서 평균을 내는 템플릿이 성공 여부(bool)를 온도로 읽는 버그를 concept으로 막습니다. 조건을 얼마나 엄격하게 적을지, FIFO가 있는 센서만 빠른 함수로 보내는 방법, 통과했는데도 틀리는 경우를 확인합니다."
series: "Embedded C++ for Real Systems"
seriesOrder: 18
tags: [cpp, embedded, concepts, cpp20, templates, constraints]
type: tech
topics: ["embedded"]
---

## 한 줄 요약

> **concept은 템플릿이 받을 타입의 조건에 붙인 이름입니다.** 컴파일러는 적은 조건만 확인하므로, `read()`를 부를 수 있는지만 물으면 엉뚱한 값을 돌려주는 센서도 통과합니다. 돌려주는 타입까지 적고, 드라이버를 만든 자리에서 `static_assert`로 한 번 더 확인합니다. 단위나 부호처럼 타입에 나타나지 않는 약속은 concept이 지켜 주지 않습니다.

## 어떤 문제를 푸는가

보드에 온도 센서가 둘 있습니다. 하나는 ADC로 읽는 서미스터이고, 하나는 I2C로 연결된 칩입니다. 여덟 번 읽어 평균을 내는 일은 같으니 템플릿 하나로 만들었습니다. 센서는 호스트에서 돌려 볼 수 있게 정해진 값을 돌려주는 대역입니다.

```cpp title="sensors.h"
#pragma once
#include <cstddef>
#include <cstdint>
#include <span>

inline int transfers = 0;                         // how often the bus was used

struct Thermistor {                               // through the ADC
    std::int16_t read() { ++transfers; return 235; }        // 0.1 degC: 23.5 degC
};

struct DigitalTemp {                              // an I2C chip
    bool read() { ++transfers; last_ = 241; return true; }  // true: the chip answered
    std::int16_t value() const { return last_; }            // 0.1 degC
private:
    std::int16_t last_ = 0;
};

struct FifoTemp {                                 // keeps its last samples in a FIFO
    std::int16_t read() { ++transfers; return 228; }
    void read_burst(std::span<std::int16_t> out) {
        ++transfers;
        for (std::int16_t& sample : out) sample = 228;
    }
};
```

```cpp title="first.cpp"
#include <cstdio>
#include "sensors.h"

template <typename S>
std::int16_t average(S& sensor) {                 // mean of eight readings
    std::int32_t sum = 0;
    for (int i = 0; i < 8; ++i) sum += sensor.read();
    return std::int16_t(sum / 8);
}

int main() {
    Thermistor board;
    DigitalTemp outdoor;
    std::printf("board   %d\n", average(board));
    std::printf("outdoor %d\n", average(outdoor));
}
```

```text
$ g++-16 -std=c++20 -Wall -Wextra first.cpp -o first && ./first
board   235
outdoor 1
```

`board`는 23.5도입니다. `outdoor`는 24.1도여야 하는데 0.1도로 나왔습니다. `DigitalTemp::read()`는 온도가 아니라 **칩이 응답했는지**를 `bool`로 돌려줍니다. 여덟 번 모두 성공했으니 1을 여덟 번 더해 8로 나눈 것입니다. 경고도 없습니다. `bool`을 정수에 더하는 것은 C++에서 정상적인 변환이기 때문입니다.

`average()`가 원하는 것은 "`read()`가 0.1도 단위의 `int16_t`를 돌려준다"였습니다. 그런데 코드 어디에도 그 말이 없습니다. `template <typename S>`는 아무 타입이나 받겠다는 뜻이고, 컴파일러는 본문의 식이 말이 되는지만 봅니다. C++20의 concept은 이 조건을 적는 문법입니다.

## Concept 정의

```cpp
template <typename S>
concept Sensor = requires(S& sensor) {
    { sensor.read() } -> std::same_as<std::int16_t>;           // 0.1 degC
};

template <Sensor S>
std::int16_t average(S& sensor);
```

`requires` 뒤의 괄호는 함수의 인자처럼 생겼지만 객체를 만들지는 않습니다. "`S&` 타입의 `sensor`가 있다고 치고"라는 가정입니다. 중괄호 안에는 그것으로 하려는 일을 적습니다. 이 줄은 `sensor.read()`를 부를 수 있고, 그 결과의 타입이 정확히 `std::int16_t`인지 묻습니다. 실제로 부르지는 않고 컴파일할 때 확인만 합니다. `std::same_as`는 두 타입이 같은지 묻는 표준 concept이고 `<concepts>`에 있습니다.

`typename` 자리에 `Sensor`를 적으면 `average()`는 이 조건을 만족하는 타입만 받습니다. `DigitalTemp`를 넘기면 이제 빌드가 멈춥니다. Arm GNU Toolchain 14.2.Rel1의 출력에서 이유가 적힌 줄만 옮겼습니다. 줄 번호는 [뒤에 실은 `average.h`와 `main.cpp`](#fifo가-있는-센서는-다른-함수로-보냅니다)의 것입니다.

```text
main.cpp:24:12: error: no matching function for call to 'average(DigitalTemp&)'
average.h:7:9:   required for the satisfaction of 'Sensor<S>' [with S = DigitalTemp]
average.h:8:18: note: 'sensor.read()' does not satisfy return-type-requirement
```

위에서부터 **내가 고칠 줄**, 만족하지 못한 concept의 이름, 깨진 조건입니다. 전체 출력은 이보다 깁니다. 오버로드가 여럿이면 후보마다 이유를 되풀이하므로, `error:` 줄을 먼저 보고 그다음 `note:`에서 내가 만든 concept의 이름을 찾습니다. Clang 23.1.8은 같은 자리에서 실제 타입까지 알려 줍니다.

```text
./average.h:8:26: note: because 'std::same_as<bool, std::int16_t>' evaluated to false
```

고치는 방법은 `average()`를 바꾸는 것이 아니라 칩을 약속한 모양으로 감싸는 것입니다.

```cpp
struct DigitalSensor {                            // DigitalTemp in the promised shape
    DigitalTemp& chip;
    std::int16_t read() {
        chip.read();                              // no answer: the previous value stays
        return chip.value();
    }
};
```

감싸면서 "응답이 없으면 어떻게 할까"를 정하게 됐습니다. 여기서는 앞의 값을 그대로 씁니다. 실패를 호출한 쪽에 알려야 한다면 `read()`가 `std::optional<std::int16_t>`를 돌려주게 하고, concept도 그렇게 고칩니다.

## 조건을 얼마나 엄격하게 적을까

돌려주는 타입을 검사할 때 `std::same_as` 대신 `std::convertible_to`를 쓰는 예제가 많습니다. "이 타입으로 바꿀 수 있으면 된다"는 뜻입니다. 도입부의 버그에는 소용이 없습니다. `bool`은 `int16_t`로 바꿀 수 있습니다.

| `read()`가 돌려주는 타입 | `convertible_to<int16_t>` | `same_as<int16_t>` |
| --- | --- | --- |
| `int16_t` | 통과 | 통과 |
| `bool` | **통과** | 막음 |
| `float` | **통과** (소수점 아래를 버림) | 막음 |
| `int` | 통과 (큰 값은 잘림) | 막음 |
| `const int16_t&` | 통과 | 막음 |
| `void` | 막음 | 막음 |

값의 뜻이 타입에 걸려 있으면 `same_as`를 씁니다. 대신 끝에서 두 번째 줄처럼 문제없는 드라이버도 막힙니다. `const int16_t&`를 돌려주는 드라이버까지 받고 싶다면 `convertible_to`로 풀지 말고, 받을 타입을 `||`로 이은 concept을 하나 더 만듭니다.

```cpp
template <typename R>
concept Reading = std::same_as<R, std::int16_t> || std::same_as<R, const std::int16_t&>;
template <typename S>
concept Sensor = requires(S& sensor) { { sensor.read() } -> Reading; };
```

반대로 `if`에 넣을 `is_ready()`처럼 참인지 거짓인지만 볼 값이라면 `convertible_to<bool>`로 충분합니다.

### `requires` 안에서 자주 틀리는 곳

`requires` 안에 비교식을 그냥 적으면 **값이 아니라 문법만** 검사합니다.

```cpp
template <typename T> concept NotAtAll = requires { sizeof(T) <= 4; };            // always true
template <typename T> concept Small    = requires { requires sizeof(T) <= 4; };
```

`NotAtAll<double>`은 참입니다. `sizeof(double) <= 4`는 결과가 `false`일 뿐 쓸 수 있는 식이기 때문입니다. `-Wall -Wextra`에서도 경고가 없습니다. 참인지 확인하려면 앞에 `requires`를 한 번 더 붙입니다. 조건이 그것뿐이라면 `concept Small = sizeof(T) <= 4;`가 가장 분명합니다.

멤버 변수를 검사할 때도 한 번쯤 걸립니다. `{ t.value } -> std::same_as<std::int16_t>`는 `value`가 `int16_t`여도 거짓입니다. 이름이 붙은 변수를 가리키는 식이라 참조로 보기 때문입니다. `std::same_as<std::int16_t&>`라고 적습니다.

계산 결과를 검사할 때는 작은 정수를 조심합니다. `int16_t` 둘을 더하면 `int`가 되므로 `{ a + b } -> std::same_as<T>`는 `int16_t`를 막습니다. 이때는 `std::convertible_to<T>`를 씁니다.

`requires` 안에 적을 수 있는 것은 네 가지입니다.

| 모양 | 묻는 것 |
| --- | --- |
| `sensor.start();` | 이 식을 쓸 수 있나 |
| `{ sensor.read() } -> std::same_as<std::int16_t>;` | 쓸 수 있고, 결과의 타입이 맞나 |
| `typename S::value_type;` | 이런 이름의 타입이 안에 있나 |
| `requires sizeof(S) <= 16;` | 이 조건이 참인가 |

## FIFO가 있는 센서는 다른 함수로 보냅니다

센서가 하나 더 생겼습니다. `FifoTemp`는 최근 값을 칩 안의 FIFO에 모아 두고, 버스를 한 번만 써서 여덟 개를 내줍니다. 이런 센서만 따로 처리하도록 조건을 하나 더한 concept을 만듭니다.

```cpp title="average.h"
#pragma once
#include <array>
#include <concepts>
#include "sensors.h"

template <typename S>
concept Sensor = requires(S& sensor) {
    { sensor.read() } -> std::same_as<std::int16_t>;           // 0.1 degC
};

template <typename S>
concept BurstSensor = Sensor<S> && requires(S& sensor, std::span<std::int16_t> out) {
    { sensor.read_burst(out) } -> std::same_as<void>;
};

template <Sensor S>
std::int16_t average(S& sensor) {                              // one transfer per reading
    std::int32_t sum = 0;
    for (int i = 0; i < 8; ++i) sum += sensor.read();
    return std::int16_t(sum / 8);
}

template <BurstSensor S>
std::int16_t average(S& sensor) {                              // one transfer in total
    std::array<std::int16_t, 8> samples{};
    sensor.read_burst(samples);
    std::int32_t sum = 0;
    for (std::int16_t sample : samples) sum += sample;
    return std::int16_t(sum / 8);
}
```

`FifoTemp`는 두 조건을 모두 만족하므로 두 함수를 다 부를 수 있습니다. 이때 컴파일러는 조건의 개수를 세지 않고, **상대의 조건을 모두 포함하면서 더 좁은 쪽**을 고릅니다. `BurstSensor`가 `Sensor<S> &&`로 시작하므로, `Sensor`를 포함하고 하나를 더했다는 것을 압니다. 표준은 이 관계를 포함(subsumption)이라고 부릅니다. 조건이 아예 없는 템플릿이 함께 있다면 조건이 붙은 쪽이 이깁니다.

```text
$ g++-16 -std=c++20 -Wall -Wextra main.cpp -o main && ./main
board    235, 8 transfers
outdoor  241, 8 transfers
fifo     228, 1 transfers
```

`outdoor`가 24.1도로 바로 나오고, `fifo`는 버스를 한 번만 썼습니다.

<details>
<summary><code>main.cpp</code> — <code>-DBAD</code>를 주면 <code>DigitalTemp</code>를 그대로 넘깁니다</summary>

```cpp title="main.cpp"
#include <cstdio>
#include "average.h"

struct DigitalSensor {                            // DigitalTemp in the promised shape
    DigitalTemp& chip;
    std::int16_t read() {
        chip.read();                              // no answer: the previous value stays
        return chip.value();
    }
};

template <Sensor S> void report(const char* name, S sensor) {
    transfers = 0;
    const int value = average(sensor);
    std::printf("%-8s %d, %d transfers\n", name, value, transfers);
}

int main() {
    DigitalTemp chip;
    report("board", Thermistor{});
    report("outdoor", DigitalSensor{chip});
    report("fifo", FifoTemp{});
#ifdef BAD
    average(chip);
#endif
}
```

</details>

### 조건을 다시 적으면 비교하지 못합니다

`Sensor`를 가져다 쓰지 않고 같은 조건을 손으로 다시 적으면 어떻게 될까요.

```cpp
template <typename S>
concept Burst2 = requires(S& sensor, std::span<std::int16_t> out) {
    { sensor.read() } -> std::same_as<std::int16_t>;           // repeats Sensor
    { sensor.read_burst(out) } -> std::same_as<void>;
};
template <Sensor S> int pick(S&) { return 1; }
template <Burst2 S> int pick(S&) { return 2; }
```

`Burst2`는 이름도 있고 조건도 더 많습니다. 그런데 `FifoTemp`를 넘기면 `call of overloaded 'pick(FifoTemp&)' is ambiguous`로 멈춥니다. 컴파일러가 식의 글자를 비교하지 않고 **같은 concept에서 나온 조건인지**만 보기 때문입니다. concept 없이 두 함수에 `requires` 식을 직접 적어도 마찬가지입니다. 그래서 오버로드를 나누는 조건에는 이름을 붙이고, 좁은 concept은 넓은 concept을 **가져다** 씁니다.

## 조용히 느린 쪽으로 갈 때

골라 주는 기능에는 함정이 있습니다. 다른 사람이 FIFO 센서의 드라이버를 새로 만들면서 인자를 포인터와 개수로 받았습니다.

```cpp title="slow.cpp"
#include <cstdio>
#include "average.h"

struct NewFifo {                                  // the driver author chose another signature
    std::int16_t read() { ++transfers; return 228; }
    void read_burst(std::int16_t* out, std::size_t count) {
        ++transfers;
        for (std::size_t i = 0; i < count; ++i) out[i] = 228;
    }
};
#ifdef CHECK
static_assert(BurstSensor<NewFifo>);
#endif

int main() {
    NewFifo fifo;
    std::printf("%d", average(fifo));
    std::printf(", %d transfers\n", transfers);
}
```

```text
$ g++-16 -std=c++20 -Wall -Wextra slow.cpp -o slow && ./slow
228, 8 transfers
```

값은 맞는데 버스를 여덟 번 씁니다. `std::span` 하나로는 이 `read_burst()`를 부를 수 없으니 `BurstSensor`가 아니고, `Sensor`이기는 하니 하나씩 읽는 함수로 갔습니다. 오류가 아니라 정상적인 선택이라 아무도 알려 주지 않습니다.

![average(sensor)를 부르면 먼저 Sensor인지 보고, 아니면 컴파일 오류가 난다. 맞으면 BurstSensor인지 보고, 맞으면 한 번에 읽는 함수로, 아니면 하나씩 읽는 함수로 간다. read_burst의 인자가 다른 NewFifo는 조용히 하나씩 읽는 쪽으로 간다](/images/blog/embedded-cpp/diagrams/part2-10-which-average.svg)

막는 방법은 드라이버를 정의한 바로 아래에 **내가 무엇을 만들었는지** 적는 것입니다. `-DCHECK`로 켜면 이렇게 멈춥니다.

```text
slow.cpp:12:15: error: static assertion failed
average.h:13:24: note: the required expression 'sensor.read_burst(out)' is invalid
```

이 줄은 `average()`를 부르는 코드가 아직 없어도 동작합니다. 드라이버를 고친 사람이 자기 파일에서 바로 오류를 봅니다. 반대쪽도 하나 적어 두면 좋습니다. `static_assert(!Sensor<DigitalTemp>);`는 누군가 concept의 조건을 느슨하게 고쳤을 때 멈춥니다.

## 통과했는데 본문에서 틀릴 때

컴파일러는 **함수 본문이 concept에 적은 것만 쓰는지** 확인하지 않습니다. 가장 큰 값을 찾는 함수를 더하면서, 센서를 고치지 않을 것 같아 `const`를 붙였습니다.

```cpp title="body.cpp"
#include "average.h"

template <Sensor S>
std::int16_t peak(const S& sensor) {              // const, but Sensor asked about S&
    std::int16_t highest = sensor.read();
    for (int i = 1; i < 8; ++i) {
        const std::int16_t sample = sensor.read();
        if (sample > highest) highest = sample;
    }
    return highest;
}
#ifdef CALL
std::int16_t test(Thermistor& t) { return peak(t); }
#endif
```

이 템플릿은 그대로 컴파일됩니다. 부르는 순간(`-DCALL`)에야 오류가 나고, 위치는 부른 줄이 아니라 본문입니다.

```text
body.cpp:5:39: error: passing 'const Thermistor' as 'this' argument discards qualifiers [-fpermissive]
```

`Sensor`는 `S&`로 `read()`를 부를 수 있는지 물었는데 본문은 `const S&`로 불렀습니다. concept을 만족한다는 답과 본문이 컴파일된다는 것은 별개입니다. 오류가 함수 안을 가리키면 센서보다 concept을 먼저 의심합니다. 본문이 하는 일이 concept에 빠져 있을 때가 많습니다. 여기서는 `read()`가 센서의 상태를 바꿀 수 있으므로 `peak()`의 `const`를 떼는 것이 맞습니다. concept을 `const S&`로 고치면 `const`가 아닌 `read()`를 가진 `Thermistor`까지 막힙니다.

이런 어긋남은 템플릿을 만든 사람이 찾아야 합니다. concept에 적은 것만 갖춘 가장 작은 타입을 하나 만들어, 그 타입으로 함수를 한 번씩 만들어 봅니다.

```cpp
struct MinimalSensor {                            // only what Sensor promises
    std::int16_t read();
    MinimalSensor(const MinimalSensor&) = delete;
};
template std::int16_t average(MinimalSensor&);    // compile the body once
```

`Sensor`가 약속하지 않은 복사까지 막아 둔 타입입니다. 누군가 본문에서 센서를 복사하면 `Thermistor`로는 드러나지 않지만 여기서는 `use of deleted function`으로 멈춥니다.

## 조건을 적는 자리

같은 조건을 세 자리에 적을 수 있습니다.

```cpp
template <Sensor S> int f(S& sensor);                                      // one concept
template <typename S> requires Sensor<S> && (sizeof(S) <= 16) int g(S&);   // several conditions
int h(Sensor auto& sensor);                                                // no name needed
```

보통은 첫째를 씁니다. 조건이 둘 이상이고 따로 이름을 붙일 만하지 않으면 둘째입니다. 셋째는 가장 짧지만 타입의 이름이 없습니다. `int two(Sensor auto& x, Sensor auto& y)`는 **서로 다른 센서 둘**을 받습니다. 같은 타입이어야 한다면 첫째 모양으로 적습니다.

C++17에서 같은 조건을 적으면 이렇습니다.

```cpp
template <typename S,
          std::enable_if_t<std::is_same_v<decltype(std::declval<S&>().read()), std::int16_t>, int> = 0>
std::int16_t average(S& sensor);
```

막는 타입은 같지만 무엇을 바라는지 읽어 내기 어렵고, 더 좁은 조건을 저절로 골라 주지도 않습니다. C++17에 머물러야 한다면 [Part 2-09](/blog/embedded/embedded-cpp/part2-09-type-traits)의 방법을 씁니다.

조건을 쓰는 곳이 둘 더 있습니다.

- **함수 안에서 일부만 다를 때:** `if constexpr (BurstSensor<S>)`로 가릅니다. 함수를 둘로 나눌 만큼 다르지 않다면 이쪽이 짧습니다. 조용히 다른 쪽으로 가는 함정은 여기에도 있습니다. [Part 2-09의 `fallback.cpp`](/blog/embedded/embedded-cpp/part2-09-type-traits#잘못-만든-trait는-조용히-false가-됩니다)에서는 `const` 하나를 빠뜨려 엉뚱한 바이트가 나갑니다.
- **CRTP의 기반 클래스:** 기반 클래스를 적는 순간에는 파생 클래스가 완성되지 않아 조건이 늘 거짓입니다. 기반 클래스가 아니라 그 안의 멤버 함수에 겁니다([Part 2-08](/blog/embedded/embedded-cpp/part2-08-static-polymorphism#c20-concepts--crtp)).

## 이미 있는 concept부터 찾습니다

표준 라이브러리에 있는 것은 새로 만들지 않습니다. 펌웨어에서 자주 쓰는 것만 추렸습니다.

| 받고 싶은 것 | concept | 헤더 | 주의 |
| --- | --- | --- | --- |
| 정수 | `std::integral`, `std::unsigned_integral` | `<concepts>` | `bool`과 `char`도 통과 |
| 실수 | `std::floating_point` | `<concepts>` | `double`도 통과 |
| 특정 타입 하나 | `std::same_as<T>` | `<concepts>` | 참조와 `const`까지 같아야 함 |
| 어떤 클래스를 상속한 타입 | `std::derived_from<Base>` | `<concepts>` | `public` 상속만 |
| 콜백 | `std::invocable<Args...>` | `<concepts>` | 반환 타입은 따로 확인 |
| 이어진 메모리의 버퍼 | `std::ranges::contiguous_range` | `<ranges>` | 원소 타입은 따로 확인 |

콜백은 함수 포인터로, 버퍼는 `std::span`으로 받는 편이 나을 때도 많습니다. 템플릿이 아니면 부르는 타입마다 코드가 늘지 않습니다.

## 비용과 준비물

concept은 컴파일할 때 묻고 끝나므로 실행 중에 하는 일이 없습니다. 두 센서의 평균을 내는 함수를 concept이 있을 때와 없을 때로 컴파일해 비교했습니다. 옵션은 `-mcpu=cortex-m4 -mthumb -std=c++20 -Os -fno-exceptions -fno-rtti`입니다. 둘 다 68바이트이고 명령도 같았습니다.

<details>
<summary><code>cost.cpp</code> — <code>-DCONCEPT</code>을 줄 때와 뺄 때를 비교합니다</summary>

```cpp title="cost.cpp"
#include <cstdint>
extern volatile std::uint16_t adc, fifo;
struct Thermistor { std::int16_t read() { return adc; } };
struct FifoTemp { std::int16_t read() { return fifo; } };
#include <concepts>
#ifdef CONCEPT
template <typename S> concept Sensor = requires(S& s) { { s.read() } -> std::same_as<std::int16_t>; };
template <Sensor S>
#else
template <typename S>
#endif
std::int16_t average(S& sensor) {
    std::int32_t sum = 0;
    for (int i = 0; i < 8; ++i) sum += sensor.read();
    return std::int16_t(sum / 8);
}
int run(Thermistor& t, FifoTemp& f) { return average(t) + average(f); }
```

</details>

다만 concept은 함수의 **심볼 이름**에 들어갑니다. `average<Thermistor>`가 인라인되지 않고 남으면 GCC 14.2는 `_Z7averageITk6Sensor10ThermistorEsRT_`처럼 `Sensor`가 든 이름을 만듭니다. 미리 빌드해 둔 라이브러리의 템플릿에 concept을 더했다면 라이브러리도 다시 빌드합니다.

GCC 14.2의 기본값은 C++17이라 `-std=c++20`을 적어야 합니다. 벤더가 준 툴체인이 지원하는지는 `__cpp_concepts` 매크로로 확인합니다. 이 글의 컴파일러는 C++20 모드에서 `202002`를 내고, C++17 모드에서는 매크로가 없습니다.

## 언제 쓰고 무엇은 남는가

concept이 확인하는 것은 타입의 모양입니다. 섭씨 1도 단위의 `int16_t`를 돌려주는 센서는 `Sensor`를 통과하고, 평균은 열 배 틀립니다. 단위까지 막고 싶다면 `int16_t` 대신 `DeciCelsius` 같은 타입을 만들어 돌려주게 합니다. 초기화를 했는지, 버스가 응답하는지는 실행 중에 확인할 일입니다.

| 상황 | 선택 |
| --- | --- |
| 여러 사람이 드라이버를 만들어 넘기는 템플릿 | concept을 만들고, 드라이버 옆에 `static_assert` |
| 타입에 따라 다른 함수를 골라야 함 | 넓은 concept과 그것을 포함하는 좁은 concept |
| 한 파일 안에서 한두 타입으로만 부르는 템플릿 | 없어도 됨. 틀리면 오류가 바로 옆에서 남 |
| 버퍼 크기처럼 값에 대한 조건 | 본문의 `static_assert`에 이유를 문장으로 |
| 실행 중에 드라이버를 바꿔야 함 | 가상 함수. concept은 컴파일할 때만 고름 |
| 정수 하나만 받는 함수 | 템플릿이 필요 없음. `int32_t`로 받음 |

## 정리

- 템플릿이 조용히 틀린 값을 내면, 본문이 바라는 것 가운데 시그니처에 없는 것을 찾습니다.
- 반환 타입의 뜻이 중요하면 `same_as`, 참과 거짓만 보면 `convertible_to<bool>`을 씁니다.
- 오버로드를 나누는 조건에는 이름을 붙이고, 좁은 concept은 넓은 concept을 가져다 만듭니다. 같은 조건을 다시 적으면 모호해집니다.
- 드라이버 옆의 `static_assert`는 느린 함수로 새는 것을 막고, concept이 느슨해지는 것도 알려 줍니다.

## 참고 자료

- C++20 표준 초안 N4861: [\[expr.prim.req\]](https://timsong-cpp.github.io/cppwp/n4861/expr.prim.req) — `requires` 식의 네 가지 조건, [\[temp.constr.atomic\]](https://timsong-cpp.github.io/cppwp/n4861/temp.constr.atomic) — 두 조건을 같다고 보는 기준, [\[temp.constr.order\]](https://timsong-cpp.github.io/cppwp/n4861/temp.constr.order) — 더 좁은 쪽을 고르는 규칙
- [GCC 14.2 매뉴얼, C++ 언어 옵션](https://gcc.gnu.org/onlinedocs/gcc-14.2.0/gcc/C_002b_002b-Dialect-Options.html) — `-fconcepts`와 `-std=c++20`의 관계

## 관련 항목

- [Part 2-09: Type Traits](/blog/embedded/embedded-cpp/part2-09-type-traits) — 조건을 시그니처에 둘 때와 본문에 둘 때의 차이, C++17에서 쓰는 방법
- [Part 5-02: GPIO 추상화](/blog/embedded/embedded-cpp/part5-02-gpio-abstraction) — 핀 타입에 붙인 `OutputPin`, `InputPin`
- [Part 5-03: 주변장치 추상화](/blog/embedded/embedded-cpp/part5-03-peripheral-abstraction) — 기다리는 송신기와 기다리지 않는 송신기를 가르는 concept

## 다음 글

[Part 3-01: 동적 할당 없는 임베디드 C++](/blog/embedded/embedded-cpp/part3-01-no-dynamic-alloc) — Part 3은 메모리 이야기로 시작합니다. `new`와 `malloc` 없이 컨테이너와 객체를 두는 방법을 봅니다.
