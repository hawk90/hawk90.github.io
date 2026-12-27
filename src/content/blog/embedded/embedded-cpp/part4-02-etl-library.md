---
title: "ETL 라이브러리 — 고정 용량 컨테이너와 용량 초과를 잡는 설정"
slug: "embedded/embedded-cpp/part4-02-etl-library"
date: 2026-05-01T09:30:00
description: "ETL(Embedded Template Library) 20.49.0의 고정 용량 컨테이너가 저장소를 어디에 두는지, 그리고 아무 설정 없이 쓰면 용량을 넘는 push_back이 검사 없이 저장소 밖에 쓴다는 점을 설정 일곱 가지로 실행해 보이고, 예외 없는 펌웨어에서 고를 설정을 정합니다."
series: "Embedded C++ for Real Systems"
seriesOrder: 30
tags: [cpp, embedded, etl, stl-alternative, error-handling]
type: tech
topics: ["embedded"]
---

## 한 줄 요약

> **ETL 컨테이너는 용량을 템플릿 인자로 받아 저장소를 객체 안에 둡니다.** 다만 ETL 20.49.0을 아무 설정 없이 쓰면 용량을 넘는 `push_back`을 검사하지 않으므로, 검사 매크로와 오류 처리 방식을 프로젝트에서 직접 골라야 합니다.

## 어떤 문제를 푸는가

[Part 3-01](/blog/embedded/embedded-cpp/part3-01-no-dynamic-alloc)에서 본 것처럼 `std::vector`·`std::map` 같은 표준 컨테이너는 기본 allocator로 heap에서 저장소를 얻습니다. heap을 쓰지 않기로 한 펌웨어에서는 이 컨테이너를 쓸 수 없고, 고정 크기 배열을 직접 관리하면 개수·경계 검사 코드가 곳곳에 흩어집니다. [Part 4-01](/blog/embedded/embedded-cpp/part4-01-intrusive-containers)의 intrusive 컨테이너는 객체가 이미 다른 곳에 있을 때 쓰는 방법이고, 이 글의 ETL(Embedded Template Library)은 컨테이너가 원소를 *직접 담되* 용량을 컴파일 시간에 정하는 방법입니다.

ETL은 MIT 라이선스의 header-only 라이브러리(헤더만 include하면 되고 따로 빌드·링크할 파일이 없음)이고, 이 글은 [20.49.0](https://github.com/ETLCPP/etl/releases/tag/20.49.0)의 헤더로 확인했습니다. 예제는 Homebrew Clang 23.1.7과 GCC 16.2.0에서 ASan(AddressSanitizer)·UBSan(UndefinedBehaviorSanitizer)을 켜고 host(macOS arm64)에서 실행했습니다. ASan은 배열 밖 메모리를 읽거나 쓰는 순간 프로그램을 멈추고 위치를 알려 주는 컴파일러 검사라, 보드에서는 조용히 지나갈 초과가 host에서는 보입니다. Cortex-M 보드에서는 실행하지 않았고 코드 크기와 RAM도 재지 않았습니다. 그래서 이 글의 크기 값 가운데 포인터가 들어간 것은 64-bit host 값입니다.

## 저장소는 객체 안에 있다

ETL 컨테이너는 용량 N을 템플릿 인자로 받고, 그만큼의 저장소를 객체 안에 둡니다. 그래서 컨테이너를 전역으로 두면 정적 메모리에, 함수 안에 두면 stack에 저장소가 놓입니다. 용량이 다른 컨테이너를 한 함수로 다루려면 용량이 빠진 기반 클래스(`etl::ivector<T>` 등)를 참조로 받습니다.

아래 예제는 세 가지를 확인합니다. 용량 4와 16인 vector를 한 함수로 채우고, 크기 차이가 원소 12개 분량인지 봅니다. 8글자 string에 더 긴 문자열을 넣어 잘림을 확인하고, `etl::delegate`로 멤버 함수를 부릅니다.

```cpp title="storage.cpp"
#include <etl/delegate.h>
#include <etl/string.h>
#include <etl/vector.h>
#include <etl/version.h>
#include <cstdio>

static_assert(ETL_VERSION_MAJOR == 20 && ETL_VERSION_MINOR == 49);

// Takes a vector of any capacity: ivector is the capacity-free base.
void fill_with_index(etl::ivector<int>& v) {
    while (!v.full()) v.push_back(static_cast<int>(v.size()));
}

struct Display {
    int shown = 0;
    void show(int value) { shown = value; }
};

int main() {
    etl::vector<int, 4> small;
    etl::vector<int, 16> large;
    fill_with_index(small);
    fill_with_index(large);
    std::printf("small %zu/%zu, large %zu/%zu, sizeof difference %zu\n",
                small.size(), small.capacity(), large.size(), large.capacity(),
                sizeof large - sizeof small);

    etl::string<8> label = "temperature";
    std::printf("label \"%s\" size %zu truncated %d\n", label.c_str(), label.size(),
                label.is_truncated());

    Display display;
    auto on_value = etl::delegate<void(int)>::create<Display, &Display::show>(display);
    on_value(42);
    std::printf("display %d, sizeof delegate %zu\n", display.shown, sizeof on_value);
}
```

```text
small 4/4, large 16/16, sizeof difference 48
label "temperat" size 8 truncated 1
display 42, sizeof delegate 16
```

두 vector의 `sizeof` 차이 48바이트는 `int`(4바이트) 12개, 곧 용량 차이만큼의 저장소입니다. 이 값은 heap이 아니라 객체 안에 있습니다. `fill_with_index()`는 `etl::ivector<int>&`를 받으므로 용량마다 함수를 따로 만들지 않습니다.

`etl::string<8>`은 8글자까지만 담고, 넘친 입력은 잘라 낸 뒤 `is_truncated()`로 알려 줍니다. 이 검사는 `ETL_DISABLE_STRING_TRUNCATION_CHECKS`를 정의하지 않는 한 켜져 있습니다(`platform.h`). 잘림은 오류로 멈추지 않으므로, 잘리면 안 되는 문자열(파일 경로, 명령)은 넣은 뒤 `is_truncated()`를 확인합니다.

`etl::delegate`는 `std::function` 대신 쓰는 호출 객체로, 대상 객체 포인터(자유 함수면 그 함수 포인터)와 그 대상을 실제로 불러 주는 작은 중계 함수(stub)의 포인터 두 개만 담습니다(`private/delegate_cpp11.h`의 `invocation_element`). 위 출력의 16바이트는 64-bit host에서 포인터 두 개 크기입니다. delegate는 대상 객체를 소유하지 않으므로, `display`가 사라진 뒤 `on_value`를 부르면 사라진 객체를 가리킵니다.

ETL에는 이 밖에도 `etl::list`·`etl::map`·`etl::queue` 같은 고정 용량 컨테이너와, 등록할 수 있는 observer 수를 템플릿 인자로 받는 `etl::observable`(`observer.h`), message ID로 처리 함수를 고르는 `etl::message_router`(`message_router.h`)가 있습니다. 상태 머신을 만드는 `etl::fsm`은 [Part 4-06](/blog/embedded/embedded-cpp/part4-06-state-machine)에서 enum·`std::variant` 방식과 함께 비교합니다.

## 용량을 넘으면 — 설정 일곱 가지로 실행

`std::vector`는 용량이 차면 heap에서 더 얻으면 되지만, 고정 용량 컨테이너는 넘칠 때 무엇을 할지 정해야 합니다. ETL 20.49.0의 `push_back`은 이렇게 시작합니다(`vector.h` 456행).

```cpp
ETL_ASSERT_CHECK_PUSH_POP_OR_RETURN(size() != CAPACITY, ETL_ERROR(vector_full));
```

이 한 줄이 무엇이 되는지는 매크로 두 단계로 정해집니다. 먼저 `ETL_CHECK_PUSH_POP`을 정의하지 않으면 이 매크로는 빈 매크로이고, 검사 자체가 사라집니다(`error_handler.h` 537–543행). 정의하면 `ETL_ASSERT_OR_RETURN`이 되고, 그 동작은 다시 오류 처리 매크로에 따라 갈립니다.

용량 4인 vector에 다섯 번 `push_back`하는 프로그램을 설정만 바꿔 실행해 보았습니다.

```cpp title="overflow.cpp"
#include <etl/vector.h>
#include <cstdio>

#if defined(ETL_LOG_ERRORS)
void on_etl_error(const etl::exception& e) {
    std::printf("etl error: %s (%s:%d)\n", e.what(), e.file_name(), e.line_number());
}
#endif

int main() {
#if defined(ETL_LOG_ERRORS)
    etl::error_handler::set_callback<on_etl_error>();
#endif
    etl::vector<int, 4> v;
    for (int i = 0; i < 5; ++i) {
#if defined(ETL_THROW_EXCEPTIONS)
        try { v.push_back(i); } catch (const etl::vector_full& e) {
            std::printf("caught: %s\n", e.what());
        }
#else
        v.push_back(i);
#endif
    }
    std::printf("size %zu\n", v.size());
}
```

표의 설정 열은 아래 명령의 `-D` 자리에 들어갑니다. 설정마다 따로 빌드해 실행했습니다.

```bash
clang++ -std=c++17 -g -fsanitize=address,undefined -I<etl-20.49.0>/include \
    -DETL_CHECK_PUSH_POP -DETL_LOG_ERRORS overflow.cpp -o overflow && ./overflow
```

| 설정(`-D…`) | 다섯 번째 `push_back`에서 일어난 일 | 출력 |
|---|---|---|
| 없음 | 검사 없이 저장소 밖에 씀. ASan이 중단(exit 134) | `ERROR: AddressSanitizer: stack-buffer-overflow` … `WRITE of size 4` |
| `ETL_CHECK_PUSH_POP` | 아무 알림 없이 반환 | `size 4` |
| `ETL_CHECK_PUSH_POP` `ETL_LOG_ERRORS` | callback 호출 뒤 반환 | `etl error: 17A (:-1)` |
| 위 + `ETL_VERBOSE_ERRORS` | callback에 오류 이름·파일·줄 전달 | `etl error: vector:full (…/etl/vector.h:456)` |
| `ETL_CHECK_PUSH_POP` `ETL_THROW_EXCEPTIONS` | `etl::vector_full` 예외 | `caught: 17A` |
| `ETL_CHECK_PUSH_POP` `DEBUG` | `assert` 실패로 중단(exit 134) | `Assertion failed: (false), function push_back, file vector.h, line 456.` |
| `ETL_CHECK_PUSH_POP` `DEBUG` `NDEBUG` | `assert`가 사라져 아무 알림 없이 반환 | `size 4` |

첫 줄이 이 글에서 가장 중요한 결과입니다. 아무 매크로도 정의하지 않으면 용량 검사가 컴파일되지 않고, 다섯 번째 원소가 vector 객체 바로 뒤의 메모리를 덮어씁니다. host에서는 ASan이 잡았지만, 보드에서는 옆에 있던 변수가 조용히 바뀝니다.

나머지 줄은 `error_handler.h`의 분기를 그대로 보여 줍니다. 오류 처리 매크로를 고르지 않으면 `ETL_DEBUG`가 있을 때만 `assert`를 쓰고, 없으면 검사에 걸려도 그냥 반환합니다. `platform.h`는 `DEBUG`나 `_DEBUG`가 정의되면 `ETL_DEBUG`를 켜므로(75–84행), IDE의 Debug 빌드 설정이 ETL의 동작까지 바꿉니다.

출력의 `17A`는 파일 ID 17(`vector`)과 오류 순번 A를 붙인 짧은 코드입니다. `vector_full`은 `ETL_ERROR_TEXT`로 긴 이름과 짧은 코드를 함께 갖고(`private/vector_base.h` 70행), 기본은 짧은 코드를 고릅니다. `ETL_VERBOSE_ERRORS`를 정의해야 긴 이름과 파일·줄이 들어가고(`error_handler.h` 568–586행), 대신 파일 이름 문자열이 flash에 들어갑니다. 아래 `array_out_of_range`처럼 처음부터 긴 이름만 가진 오류도 있습니다.

## 로그만 켜면 안전한가 — `at()`의 경우

`push_back`은 검사에 걸리면 *반환*하는 매크로(`ETL_ASSERT_OR_RETURN`)를 씁니다. 그런데 모든 함수가 그렇지는 않습니다. `etl::array::at()`은 그냥 `ETL_ASSERT`를 쓰고, 다음 줄에서 원소를 돌려줍니다(`array.h` 117–122행).

```cpp
ETL_NODISCARD ETL_CONSTEXPR14 reference at(size_t i)
{
  ETL_ASSERT(i < SIZE, ETL_ERROR(array_out_of_range));

  return _buffer[i];
}
```

`ETL_LOG_ERRORS`에서 `ETL_ASSERT`는 callback을 부르고 끝납니다. callback이 돌아오면 `return _buffer[i]`가 그대로 실행됩니다. 로그를 켠 설정에서 범위 밖 `at()`을 불러 보았습니다.

```cpp title="at.cpp"
#include <etl/array.h>
#include <cstdio>

void on_etl_error(const etl::exception& e) {
    std::fprintf(stderr, "etl error: %s\n", e.what());
}

int main() {
    etl::error_handler::set_callback<on_etl_error>();
    etl::array<int, 4> a{1, 2, 3, 4};
    std::size_t i = 4;                         // one past the end
    std::printf("a.at(4) = %d\n", a.at(i));
}
```

```text
etl error: array:range
==7611==ERROR: AddressSanitizer: stack-buffer-overflow on address 0x00016b126090 ...
READ of size 4 at 0x00016b126090 thread T0
    #0 0x000104cd8bb4 in main at.cpp:12
```

로그는 남았지만 범위 밖 읽기도 일어났습니다. 그러니 `ETL_LOG_ERRORS`를 쓸 때 callback이 돌아와도 되는지는 함수마다 다릅니다. `push_back`처럼 반환하는 함수는 안전하게 멈추고, `at()`처럼 계속 진행하는 함수는 그렇지 않습니다. `std::array::at()`은 범위 밖이면 예외를 던지고, [Part 1-02](/blog/embedded/embedded-cpp/part1-02-compiler-flags#주의--stl-함수가-던지는-예외)에서 본 것처럼 `-fno-exceptions` 빌드에서는 프로그램이 중단됩니다. libstdc++는 `std::terminate`를 거치고 libc++는 바로 abort합니다. 반면 `etl::array::at()`은 설정에 따라 그냥 읽습니다.

`operator[]`의 범위 검사는 `ETL_CHECK_INDEX_OPERATOR`를 정의해야 켜지고(`error_handler.h` 546–554행), 켜도 `at()`과 같은 `ETL_ASSERT` 계열이라 같은 문제가 있습니다.

## 예외 없는 펌웨어에서 고르는 설정

위 결과로 정리하면, `-fno-exceptions` 펌웨어에서는 다음 조합을 씁니다. 범위 초과를 놓치지 않고, 멈추는 지점은 프로젝트가 정합니다.

1. `ETL_CHECK_PUSH_POP`을 켭니다. 이것이 없으면 `push_back`·`pop` 계열은 검사 자체가 없습니다. 인덱스로 접근하는 코드가 많다면 `ETL_CHECK_INDEX_OPERATOR`도 켭니다.
2. `ETL_LOG_ERRORS`로 callback을 등록하고, callback 안에서 *돌아오지 않는* 처리를 합니다. 범위 초과는 이미 계약이 깨진 상태이므로, [Part 3-06](/blog/embedded/embedded-cpp/part3-06-error-handling-patterns)의 `fatal_error()`처럼 기록을 남기고 reset하는 쪽이 `at()` 같은 함수에서도 안전합니다.
3. 이 매크로들은 모든 번역 단위에 같은 값으로 들어가야 합니다. 파일마다 다르면 같은 멤버 함수가 번역 단위마다 다른 정의를 갖게 되어 ODR(One Definition Rule) 위반, 곧 미정의 동작이 됩니다([basic.def.odr]). 검사를 켠 파일과 끈 파일을 Clang으로 함께 링크해 보면 링크 순서에 따라 한쪽 정의만 남아, 검사를 켠 파일에서도 용량 초과가 그대로 일어났습니다. 빌드 시스템의 전역 정의나 ETL이 읽는 `etl_profile.h` 한 곳에 둡니다.

정상 경로에서는 `full()`·`empty()`를 먼저 확인하는 코드가 여전히 필요합니다. `push_back`은 값을 돌려주지 않으므로, 검사를 켜도 호출자는 실패를 반환값으로 알 수 없습니다. 위 `fill_with_index()`처럼 `full()`을 보고 멈추는 것이 계약이고, ETL 검사는 그 계약이 깨졌을 때를 잡는 안전망입니다.

## 자주 보는 함정

- **ETL 컨테이너를 STL 컨테이너에 담습니다.** `std::vector<etl::string<32>>`는 바깥 `std::vector`가 heap을 쓰므로 heap을 피하려던 목적이 사라집니다.
- **큰 용량을 태스크 지역 변수로 둡니다.** 저장소가 객체 안에 있으므로 `etl::vector<Sample, 1000>`을 태스크 함수 안에 두면 그 태스크 stack을 원소 1000개 분량만큼 씁니다. 큰 컨테이너는 정적 저장 기간으로 두고 링커 map에서 크기를 확인합니다.
- **Debug 빌드에서 잡히던 초과가 Release에서 사라집니다.** `DEBUG`가 정의된 빌드에서는 `assert`가 잡고, Release에서는 `NDEBUG`로 `assert`가 사라지거나 `ETL_DEBUG`가 꺼져 조용히 반환합니다. 위 표의 마지막 두 줄이 그 경우입니다. 오류 처리 매크로를 명시하면 빌드 종류와 상관없이 같은 동작을 합니다.

## 정리

- ETL 컨테이너는 용량을 템플릿 인자로 받아 저장소를 객체 안에 두고, `etl::ivector<T>` 같은 기반 클래스로 용량이 다른 컨테이너를 한 함수에서 다룹니다.
- ETL 20.49.0을 아무 설정 없이 쓰면 `push_back`의 용량 검사가 컴파일되지 않아, 넘친 원소가 객체 밖 메모리를 덮어씁니다.
- `ETL_CHECK_PUSH_POP`으로 검사를 켜고, 오류 처리는 `ETL_LOG_ERRORS`나 `ETL_THROW_EXCEPTIONS`로 명시해 Debug·Release가 같은 동작을 하게 합니다.
- 로그 callback이 돌아오면 `at()`처럼 계속 진행하는 함수는 범위 밖에 접근하므로, 예외 없는 펌웨어에서는 callback이 돌아오지 않게 합니다.

## 1차 자료

- [ETL 20.49.0 release](https://github.com/ETLCPP/etl/releases/tag/20.49.0)
- [error_handler.h](https://github.com/ETLCPP/etl/blob/20.49.0/include/etl/error_handler.h): `ETL_ASSERT` 분기(305–534행), push/pop 검사(537–543행), 인덱스 검사(546–554행), 오류 문자열(568–586행)
- [platform.h](https://github.com/ETLCPP/etl/blob/20.49.0/include/etl/platform.h): `ETL_DEBUG`(75–84행), string 잘림 검사(229–235행)
- [vector.h](https://github.com/ETLCPP/etl/blob/20.49.0/include/etl/vector.h) 454–458행, [array.h](https://github.com/ETLCPP/etl/blob/20.49.0/include/etl/array.h) 117–122행, [private/vector_base.h](https://github.com/ETLCPP/etl/blob/20.49.0/include/etl/private/vector_base.h) 70행, [private/delegate_cpp11.h](https://github.com/ETLCPP/etl/blob/20.49.0/include/etl/private/delegate_cpp11.h)
- [C++17 N4659 [basic.def.odr]](https://timsong-cpp.github.io/cppwp/n4659/basic.def.odr) — 번역 단위마다 다른 템플릿 정의

## 관련 항목

- [Part 3-01: 동적 할당 없이](/blog/embedded/embedded-cpp/part3-01-no-dynamic-alloc) — 표준 컨테이너가 heap을 쓰는 이유와 대안
- [Part 4-01: Intrusive Containers](/blog/embedded/embedded-cpp/part4-01-intrusive-containers) — 원소를 담지 않고 이미 있는 객체를 엮는 방식
- [Part 3-06: 에러 처리 정책](/blog/embedded/embedded-cpp/part3-06-error-handling-patterns) — ETL 오류 callback에서 부를 `fatal_error()`와 crash 기록
- [Part 4-06: State Machine](/blog/embedded/embedded-cpp/part4-06-state-machine) — `etl::fsm`을 enum·`std::variant`와 비교
- [Practical RTOS Internals 4-13: RTOS에서 C++](/blog/embedded/rtos/practical-internals/part4-13-cpp-in-rtos) — ETL을 RTOS task에서 쓸 때의 stack과 값만 복사하는 정적 queue

## 다음 글

[Part 4-03: Lock-free 기초](/blog/embedded/embedded-cpp/part4-03-lock-free-basics)는 ETL 컨테이너처럼 고정된 저장소를 여러 실행 흐름이 함께 쓸 때, mutex 없이 atomic과 CAS(compare-and-swap)로 접근하는 방법을 다룹니다.
