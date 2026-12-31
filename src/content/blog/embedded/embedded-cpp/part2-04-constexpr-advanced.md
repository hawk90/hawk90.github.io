---
title: "constexpr 고급 활용 — 정렬 테이블·검색·해시 컴파일 타임 생성"
slug: "embedded/embedded-cpp/part2-04-constexpr-advanced"
date: 2026-04-29T09:12:00
description: "임베디드 C++에서 명령 번호 표를 빌드할 때 정렬하고, 실행 중 받은 번호와 이름을 검사하면서 중복과 해시 충돌을 각각 어디서 걸러야 할지 살펴봅니다. 센서 기준값, 핀 마스크, 스택 예산에도 같은 방법을 씁니다."
series: "Embedded C++ for Real Systems"
seriesOrder: 12
tags: [cpp, embedded, constexpr, compile-time, algorithm, std-array]
type: tech
topics: ["embedded"]
---

## 한 줄 요약

> **펌웨어를 만들 때 확정된 명령 목록은 미리 정렬할 수 있습니다.** 장치가 방금 받은 명령이 그 안에 있는지 확인하는 일은 여전히 남습니다.

## 어떤 문제를 푸는가

장치가 받는 명령의 번호를 `5, 2, 8, 1, 4` 순서로 정의했습니다. 다섯 개라면 차례대로 찾아도 되지만, 여기서는 명령이 계속 늘어날 제품이라고 합시다. 개발자는 기능별로 번호를 모아 두고 싶고, 수신 코드는 번호순으로 정렬된 표에서 이진 검색을 하고 싶습니다. 두 표를 손으로 관리하면 새 명령을 한쪽에만 추가하기 쉽습니다.

[Part 2-03의 조회 표](/blog/embedded/embedded-cpp/part2-03-constexpr-basics)처럼 원본에서 필요한 표를 만들 수 있습니다. 명령 번호와 이름을 다룬 뒤에는 같은 방법을 센서 기준값, 핀 마스크, 장치 표, 스택 예산에 적용합니다. 뒤의 네 예제는 서로 독립적이므로 필요한 것만 읽어도 됩니다. 먼저 명령 번호에 한 가지 조건을 더 겁니다. 두 기능에 같은 번호를 붙였다면 펌웨어를 만들 때 오류로 잡겠습니다.

### C++20에서 정렬과 중복 검사를 한 번에 준비합니다

아래 `commands.cpp`의 첫 부분에서 `std::sort`는 원본의 복사본을 정렬합니다. 정렬한 뒤에는 같은 번호가 붙어 있으므로 옆 원소와 한 번씩만 비교하면 됩니다.

```cpp
#include <algorithm>
#include <array>
#include <cstddef>
#include <limits>
using std::size_t;

template<size_t N>
constexpr auto make_table(std::array<int, N> input) {
    std::sort(input.begin(), input.end());
    return input;
}

template<size_t N>
constexpr bool unique_ids(const std::array<int, N>& table) {
    for (size_t i = 1; i < N; ++i)
        if (table[i - 1] == table[i]) return false;
    return true;
}

constexpr auto ids = make_table(std::array{5, 2, 8, 1, 4});
static_assert(unique_ids(ids), "duplicate command ID");
```

`ids`를 `constexpr`로 선언했기 때문에 초기값을 상수식으로 구할 수 있어야 합니다. 마지막 원소를 4에서 2로 바꾸면 정렬 결과는 `1, 2, 2, 5, 8`입니다. `unique_ids`가 두 번째 2를 만나는 순간 `false`를 반환해 검사가 실패합니다. Clang 23.1.8은 `static_assert` 줄을 가리키며 다음 오류를 내고 오브젝트 파일을 만들지 않았습니다.

```text
error: static assertion failed due to requirement 'unique_ids(ids)': duplicate command ID
```

g++-16과 Arm GNU Toolchain 14.2.Rel1도 `static assertion failed: duplicate command ID`로 멈췄습니다. 새 번호를 추가할 때에는 `make_table`에 넘기는 목록 한 곳만 바꿉니다.

[C++20 초안의 `std::sort`](https://timsong-cpp.github.io/cppwp/n4861/alg.sort)는 위와 같이 실행 정책을 넘기지 않는 호출을 상수식에 쓸 수 있습니다. 컴파일러가 C++20 모드여도 표준 라이브러리가 아직 지원하지 않을 수 있으니, 여러 툴체인을 쓴다면 `<version>`의 `__cpp_lib_constexpr_algorithms`가 정의됐는지 확인합니다.

C++17을 쓰는 프로젝트라면 작은 표를 직접 정렬합니다. 아래 함수를 `make_table` 대신 넣고, `ids`와 뒤에 나올 `sample`을 만드는 호출도 `make_table_17`로 바꿉니다. C++20이라면 이 블록은 붙이지 않습니다. 이웃한 두 값이 거꾸로 놓였으면 맞바꾸는 일을 반복합니다.

```cpp
template<size_t N>
constexpr auto make_table_17(std::array<int, N> table) {
    for (size_t end = N; end > 1; --end)
        for (size_t i = 1; i < end; ++i)
            if (table[i - 1] > table[i]) {
                const int larger = table[i - 1];
                table[i - 1] = table[i];
                table[i] = larger;
            }
    return table;
}
```

빈 표라면 바깥 반복문의 조건이 처음부터 거짓이라 원소를 읽지 않습니다.

### 지금 받은 번호는 실행 중에 찾습니다

같은 파일에 다음 함수를 이어 붙입니다. 정렬된 표에서 인덱스를 돌려주고, 값이 없으면 -1을 돌려줍니다. 배열의 길이가 `int` 범위를 넘으면 인덱스를 잘못 표현할 수 있어 먼저 길이를 제한합니다.

```cpp
template<typename T, size_t N>
constexpr int binary_search(const std::array<T, N>& arr, T value) {
    static_assert(N <= static_cast<size_t>(std::numeric_limits<int>::max()));
    int low = 0;
    int high = static_cast<int>(N) - 1;
    while (low <= high) {
        int mid = low + (high - low) / 2;
        if (arr[mid] == value) return mid;
        if (arr[mid] < value) low = mid + 1;
        else high = mid - 1;
    }
    return -1;
}
```

이제 검색 함수 자체는 고정된 예제 표로 검사하고, 실제 수신 경로에만 `ids`를 씁니다. 다음 부분까지 `commands.cpp`에 이어 붙입니다.

```cpp
constexpr auto sample = make_table(std::array{5, 2, 8, 1, 4});
static_assert(binary_search(sample, 4) == 2);
static_assert(binary_search(sample, 3) == -1);
static_assert(binary_search(std::array<int, 0>{}, 4) == -1);

bool accepts(int received) {
    return binary_search(ids, received) >= 0;
}
```

4는 맨 처음 본 가운데 값과 같습니다. 3을 찾을 때는 4보다 작은 왼쪽 구간으로 옮겨 1, 2를 살핀 뒤 범위가 빕니다. 빈 표라면 `high`가 처음부터 -1이라 원소를 한 번도 읽지 않습니다. `N - 1`을 먼저 계산하면 부호 없는 길이 0이 최댓값으로 돌아가므로 `int`로 바꾸고 1을 뺐습니다.

세 `static_assert` 안에서는 검색 결과까지 빌드할 때 확정합니다. 반면 `accepts(received)`의 인자가 통신으로 받은 번호라면 해당 번호를 찾는 일은 실행 중에 합니다. `constexpr` 함수 하나를 두 시점에 쓸 수 있습니다.

세 부분을 붙인 파일은 `main()`이 없는 모듈입니다. `clang++ -std=c++20 -Wall -Wextra -c commands.cpp`로 오브젝트를 만들 수 있습니다. 표가 커지면 [컴파일러의 상수 평가 한도](/blog/embedded/embedded-cpp/part2-03-constexpr-basics#3-큰-constexpr-lut으로-컴파일-시간-폭증)도 확인합니다.

### 찾은 번호로 처리 함수를 부릅니다

번호를 찾았으면 그 명령을 처리할 함수를 불러야 합니다. 번호만 정렬하고 함수 배열은 원래 순서로 두면, 같은 인덱스로 읽었을 때 4번 명령이 엉뚱한 함수를 호출합니다. 그래서 두 필드를 한 구조체로 묶어 함께 정렬합니다. 다음은 별도 C++20 파일입니다.

```cpp title="handlers.cpp"
#include <algorithm>
#include <array>

struct Command {
    int id;
    void (*run)();
};

void set_rate();
void stop();
void reset();
void start();
void read_once();

constexpr auto commands = [] {
    std::array<Command, 5> table{{
        {5, set_rate}, {2, stop}, {8, reset}, {1, start}, {4, read_once},
    }};
    std::sort(table.begin(), table.end(),
              [](const Command& a, const Command& b) { return a.id < b.id; });
    return table;
}();
static_assert(commands[2].id == 4 && commands[2].run == read_once);

bool dispatch(int received) {
    const auto it = std::lower_bound(
        commands.begin(), commands.end(), received,
        [](const Command& c, int id) { return c.id < id; });
    if (it == commands.end() || it->id != received) return false;
    it->run();
    return true;
}
```

앞의 `binary_search`는 숫자만 있는 표를 찾았습니다. 여기서는 항목마다 `id`만 비교해야 하므로 비교 함수를 받는 표준 `std::lower_bound`를 씁니다. 이 함수는 받은 번호보다 작지 않은 첫 항목을 찾습니다. 3을 받으면 4번 항목을 가리키므로 번호가 정말 같은지 한 번 더 확인합니다. 호스트에서 처리 함수를 붙여 실행하니 4는 `read_once()`를 불렀고, 3은 아무 함수도 부르지 않고 `false`를 돌려줬습니다.

```bash
arm-none-eabi-g++ -std=c++20 -mcpu=cortex-m0 -mthumb -Os -c handlers.cpp -o handlers.o
arm-none-eabi-size -A handlers.o
```

Arm GNU Toolchain 14.2.Rel1에서 `.rodata`는 40 B입니다. 4 B 번호와 4 B 함수 주소가 다섯 쌍 들어 있습니다. `.data`와 `.bss`는 0 B이고 시작할 때 표를 채우는 `.init_array`도 없습니다. 실행 중에는 정렬하지 않고 이 표를 읽기만 합니다.

## 문자열로 들어오는 명령을 구분하려면

수신하는 값이 `event_start` 같은 문자열이라면 `switch`에 문자열을 그대로 쓸 수 없습니다. 이름이 셋뿐이라면 문자열 세 개를 순서대로 비교하는 방법도 충분히 간단합니다. 여기서는 이름을 정수로 바꿔 분기할 때 무엇을 미리 계산할 수 있는지 보겠습니다.

다음 파일은 [FNV-1a](https://www.rfc-editor.org/rfc/rfc9923.html#section-2)로 각 문자의 바이트를 32비트 정수에 반영합니다. 이름 세 개에 쓸 `case` 값은 빌드할 때 정해집니다. 입력은 길이와 문자열을 함께 가리키는 `std::string_view`로 받습니다.

```cpp
#include <cstdint>
#include <string_view>

constexpr std::uint32_t fnv1a(std::string_view name) {
    std::uint32_t h = 2166136261u;
    for (unsigned char c : name) {
        h ^= c;
        h *= 16777619u;
    }
    return h;
}

enum class Event { start, stop, error, unknown };

constexpr Event parse(std::string_view name) {
    switch (fnv1a(name)) {
    case fnv1a("event_start"):
        if (name == "event_start") return Event::start;
        break;
    case fnv1a("event_stop"):
        if (name == "event_stop") return Event::stop;
        break;
    case fnv1a("event_error"):
        if (name == "event_error") return Event::error;
        break;
    }
    return Event::unknown;
}

static_assert(parse("event_stop") == Event::stop);
static_assert(parse("event_stopped") == Event::unknown);
```

해시 값이 같은 경우를 두 가지로 나눠야 합니다. 등록한 두 이름의 값이 같으면 [같은 `switch`에 같은 `case` 값을 두 번 쓸 수 없다는 규칙](https://eel.is/c++draft/stmt.switch) 때문에 빌드가 멈춥니다. 그런 경우에는 해당 이름들을 한 분기 안에서 문자열로 구분하거나, 표를 직접 검색하는 편이 낫습니다.

등록하지 않은 입력이 우연히 같은 값을 내는 경우에는 컴파일러가 알 길이 없습니다. 그래서 해당 `case`에 들어간 뒤에도 원문을 한 번 더 비교합니다. 입력 문자열을 훑고 비교하는 비용은 남습니다. 그래서 이름이 셋뿐인 이 예라면 문자열을 차례대로 비교하는 코드부터 씁니다. 목록이 길어지고 이 부분이 느리다는 측정이 나왔을 때 해시와 비교합니다.

## 센서의 기준값은 미리 바꿀 수 있습니다

명령을 받아 측정을 시작한 뒤 센서 값이 기준을 몇 개 충족하는지 세는 함수가 있다고 합시다. 센서는 실수에 65,536을 곱한 값을 부호 있는 32비트 정수로 보냅니다. 이를 Q16.16 고정소수점이라고 부릅니다. 기준값도 같은 형식으로 준비하면 비교할 때마다 실수로 바꿀 필요가 없습니다.

다음 예는 기준값이 모두 양수이고 65,536을 곱한 값이 `int32_t`에 들어갑니다. 정수로 바꿀 때 소수 부분을 버립니다. 제품에서 기준을 아래로 낮추면 안 된다면 반올림 규칙부터 다시 정해야 합니다.

```cpp
#include <array>
#include <cstdint>
#include <cstddef>

constexpr std::array<float, 8> raw_thresholds = {
    10.5f, 22.3f, 45.7f, 78.1f, 100.0f, 150.5f, 200.0f, 300.0f
};

constexpr auto make_fixed_point() {
    std::array<std::int32_t, raw_thresholds.size()> result{};
    for (std::size_t i = 0; i < result.size(); ++i)
        result[i] = static_cast<std::int32_t>(raw_thresholds[i] * 65536.0f);
    return result;
}

constexpr auto fixed_thresholds = make_fixed_point();
static_assert(fixed_thresholds[0] == 0x000A8000);
```

첫 값은 정확히 10.5 × 65,536 = 688,128입니다. 센서 값이 688,127이면 아직 첫 기준을 넘지 못했고, 688,128이면 `sample_q16 >= fixed_thresholds[0]`이 참입니다.

부동소수점 장치가 없는 Cortex-M0에서 실제로 무엇이 남는지 봅니다. 위 코드에 충족한 기준의 수를 세는 함수를 이어 붙여 `q16.cpp`로 저장합니다.

```cpp
int count_reached(std::int32_t sample_q16) {
    int n = 0;
    for (std::int32_t threshold : fixed_thresholds)
        if (sample_q16 >= threshold) ++n;
    return n;
}
```

```bash
arm-none-eabi-g++ -std=c++17 -mcpu=cortex-m0 -mthumb -Os -c q16.cpp -o q16.o
arm-none-eabi-nm -u q16.o
arm-none-eabi-size -A q16.o
```

Arm GNU Toolchain 14.2.Rel1에서 `nm -u`는 아무것도 출력하지 않았습니다. 밖에서 가져올 함수가 없다는 뜻입니다. `.rodata`에는 4 B짜리 기준값 여덟 개, 총 32 B만 남았습니다. 반대로 센서 값을 `float`로 바꿔 `raw_thresholds`와 비교하면 정수 변환, 곱셈, 비교를 대신할 `__aeabi_i2f`, `__aeabi_fmul`, `__aeabi_fcmpge`가 `nm -u`에 나타납니다. 어떤 표가 최종 펌웨어에 남는지는 [맵 파일](/blog/embedded/embedded-cpp/part1-04-code-size-analysis#누가-불렀는지는-맵-파일로)에서 확인합니다.

## 핀 번호로 레지스터 마스크 만들기

센서 값이 기준을 넘으면 포트 D의 13, 14, 15번 핀에 연결된 LED 세 개를 켠다고 합시다. STM32F407의 `BSRR` 레지스터는 아래쪽 16비트 중 1을 쓴 자리의 핀만 켜고, 0을 쓴 자리는 그대로 둡니다. 그래서 켤 핀의 비트를 모은 값을 한 번만 쓰면 됩니다. 이 값도 빌드할 때 만들면서 핀 번호의 범위를 검사할 수 있습니다. 32비트 값에서 13, 14, 15번 비트만 켜려면 `0x2000 | 0x4000 | 0x8000`을 계산합니다. 다음 코드는 C++17 기준입니다.

```cpp
#include <cstdint>
using std::uint32_t;

[[noreturn]] void invalid_pin();

constexpr uint32_t pin_mask(int pin) {
    if (pin < 0 || pin >= 32) invalid_pin();
    return uint32_t{1} << pin;
}

template<unsigned... Pins>
constexpr uint32_t pins_mask() {
    static_assert(((Pins < 32) && ...), "pin index out of range");
    return ((uint32_t{1} << Pins) | ... | uint32_t{0});
}

constexpr uint32_t kLedMask = pins_mask<13, 14, 15>();
static_assert(kLedMask == 0xE000);
static_assert(pins_mask<>() == 0);

void leds_on() {
    *reinterpret_cast<volatile uint32_t*>(0x40020C18u) = kLedMask;  // GPIOD BSRR
}
```

핀 번호가 소스에 정해져 있으면 `pins_mask`를, 함수 인자로 받으면 `pin_mask`를 씁니다. `leds_on()`을 Cortex-M4용으로 `-Os`로 컴파일하니 시프트와 OR 명령은 없고, 이미 계산된 `0xe000`을 `str` 한 번으로 썼습니다. 세 핀은 미리 출력으로 설정해 두어야 합니다.

`unsigned... Pins`는 부호 없는 정수를 여러 개 받는 매개변수 묶음입니다. `&& ...`는 각각 32보다 작은지 검사한 결과를 모두 합치고, `| ...`는 각 마스크에서 1인 비트를 모읍니다(비트 OR 연산). 이런 표기를 폴드 표현식(fold expression)이라고 합니다. 빈 묶음이면 범위 검사는 참이고 합칠 값은 마지막 0만 남습니다.

여기서 확인한 32는 정수의 비트 수입니다. 예를 들어 STM32F407의 GPIO 포트에는 핀이 많아야 16개입니다. 특정 포트의 핀으로 쓸 때는 [Part 5-02 GPIO 추상화](/blog/embedded/embedded-cpp/part5-02-gpio-abstraction)처럼 핀 범위와 보드의 중복 배정도 검사해야 합니다.

`pin_mask(40)`을 상수식에 쓰면 `constexpr`이 아닌 `invalid_pin()` 호출에 닿아 컴파일이 멈춥니다. 실행 중에 받은 값이라면 그 함수가 실제로 호출되므로, 오류를 기록하고 동작을 중단하는 등 돌아오지 않는 구현을 제공해야 합니다.

오류 분기를 `throw`로 적으면 어떻게 될까요? 이 시리즈의 기본 옵션 `-fno-exceptions`에서는 그 분기를 실행하지 않아도 함수 정의에서 막힙니다. 같은 설정에서 arm-none-eabi-g++ 16.2.0은 `exception handling disabled`, Clang 23.1.8은 `cannot use 'throw' with exceptions disabled`라고 진단했습니다.

## 장치 이름으로 인터럽트 번호 찾기

보드가 정해져 있다면 지원하는 장치 이름과 인터럽트 요청(IRQ) 번호도 고정된 표에 넣을 수 있습니다. 장치가 네 개라면 문자열을 차례대로 비교해도 됩니다. 이 예에서는 `UART1`, `UART2`를 애플리케이션에서 정한 이름으로 씁니다.

```cpp
#include <cstddef>
#include <cstdint>
#include <iterator>
#include <string_view>
using std::size_t;
using std::uintptr_t;

struct DeviceConfig {
    const char* name;
    uintptr_t base_address;
    int irq_number;
    int priority;
};

constexpr DeviceConfig devices[] = {
    {"UART1", 0x40011000, 37, 5},
    {"UART2", 0x40004400, 38, 5},
    {"SPI1",  0x40013000, 35, 6},
    {"I2C1",  0x40005400, 31, 7},
};

constexpr size_t kDeviceCount = std::size(devices);

constexpr int find_irq(std::string_view name) {
    for (size_t i = 0; i < kDeviceCount; ++i) {
        if (devices[i].name == name)
            return devices[i].irq_number;
    }
    return -1;
}

static_assert(find_irq("UART2") == 38);
static_assert(find_irq("missing") == -1);
```

소스에 적힌 이름이라면 결과를 `constexpr int irq = find_irq("UART2");`로 받고 바로 아래에 `static_assert(irq >= 0);`를 둡니다. 이름을 잘못 적으면 -1이 되어 빌드가 멈춥니다. 실행 중에 받은 이름이라면 -1을 인터럽트 번호로 쓰기 전에 검사해야 합니다.

주소와 번호는 [STM32F407 장치 헤더](https://github.com/STMicroelectronics/cmsis-device-f4/blob/v2.6.10/Include/stm32f407xx.h)에 맞췄습니다. `UART2`에 해당하는 하드웨어 이름은 `USART2`입니다. `I2C1`의 31번은 이벤트 인터럽트이고 오류 인터럽트는 32번입니다. 두 종류를 모두 다룬다면 이름도 따로 등록해야 합니다. 우선순위 5, 6, 7은 이 예의 선택입니다.

## 스택 예산을 넘는 설정 막기

태스크 스택을 모두 더한 크기가 메모리를 넘는 설정도 빌드할 때 막을 수 있습니다. 태스크 스택에 쓸 수 있는 메모리는 64 KB, 한 태스크의 스택은 2,048 B로 정했습니다. 태스크가 최대 32개입니다. 제어 블록과 힙은 이 예산에서 제외했습니다.

`TASKS * kStackBytes`를 먼저 계산하면 지나치게 큰 입력에서 곱셈이 표현 범위를 넘을 수 있습니다. 대신 **허용 개수를 먼저 나눠 구하고 입력이 0 이상 32 이하인지** 확인합니다.

```cpp title="budget.cpp"
#ifndef TASKS
#define TASKS 32
#endif
constexpr int kStackBytes = 2048;
constexpr int kStackBudget = 64 * 1024;
static_assert(TASKS >= 0 && TASKS <= kStackBudget / kStackBytes, "stack budget exceeded");
int main() {}
```

```bash
clang++ -std=c++17 -DTASKS=32 -fsyntax-only budget.cpp
g++-16 -std=c++17 -DTASKS=32 -fsyntax-only budget.cpp
clang++ -std=c++17 -DTASKS=33 -fsyntax-only budget.cpp
```

`-fsyntax-only`는 실행 파일을 만들지 않고 상수식 검사까지 합니다. Clang의 실행 기록에서 `TASKS`가 0과 32일 때는 통과했고, -1과 33, 2,147,483,647일 때는 거부됐습니다. 33일 때의 진단 일부입니다.

```text
error: static assertion failed due to requirement '33 <= kStackBudget / kStackBytes': stack budget exceeded
note: expression evaluates to '33 <= 32'
```

검사 메시지에 `stack budget exceeded`를 적어 두면 숫자 32가 무엇의 한계인지 다시 계산할 필요가 없습니다. 이 검사는 예약한 바이트 수만 다룹니다. 인터럽트가 겹치거나 함수 호출이 깊어졌을 때 각 스택이 2,048 B에 들어가는지는 별개의 문제입니다.

## 정리

수신한 번호 4는 이미 정렬된 표에서 찾습니다. 정렬과 중복 검사는 빌드를 마치면 끝나지만 수신한 번호를 찾는 비용은 남습니다. 문자열 명령도 마찬가지로 등록한 이름의 해시만 미리 구하고, 실제로 들어온 이름을 확인한 뒤 처리합니다.

무엇을 미리 계산할지 정했으면 그 계산이 꼭 필요한 자리에 `constexpr` 변수나 `static_assert`를 둡니다. 상수식에서만 쓸 설정과 실행 중에도 받아야 할 입력이 구분됩니다.

## 관련 항목

- [Part 2-03 constexpr 기초](/blog/embedded/embedded-cpp/part2-03-constexpr-basics)에서 초기화 루프가 사라졌는지 오브젝트로 확인합니다.
- [Part 4-07 상태 전이 검증](/blog/embedded/embedded-cpp/part4-07-compile-time-fsm)에서는 명령을 알아낸 뒤 현재 상태에서 그 명령을 받아도 되는지 전이 표로 판단합니다.
- [Part 5-01 레지스터 추상화](/blog/embedded/embedded-cpp/part5-01-register-abstraction)는 미리 정한 주소와 실제 장치 접근을 연결합니다.

## 다음 글

[Part 2-05 consteval과 constinit](/blog/embedded/embedded-cpp/part2-05-consteval-constinit)에서는 설정을 만드는 호출을 상수 평가로 제한하는 방법과, 나중에 바꿀 수 있는 전역 변수의 동적 초기화를 막는 방법을 구분합니다.
