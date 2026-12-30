---
title: "Template 비용 분석 — 코드 폭증·인스턴스화·디버그 정보 측정"
slug: "embedded/embedded-cpp/part2-07-templates-cost"
date: 2026-04-29T09:15:00
description: "설정을 플래시에 저장하는 템플릿 하나가 타입 여섯 개에 1,036바이트를 썼습니다. nm으로 복사된 함수를 찾고, 타입과 상관없는 부분을 떼어 268바이트로 줄입니다. variant, 공통 기반 클래스, extern template이 각각 무엇을 줄이고 무엇을 늘리는지도 잽니다."
series: "Embedded C++ for Real Systems"
seriesOrder: 15
tags: [cpp, embedded, templates, code-bloat, instantiation, optimization]
type: tech
topics: ["embedded"]
---

## 한 줄 요약

> **템플릿이 플래시를 많이 쓰면, 본문에서 타입이 정말 필요한 줄만 템플릿에 남깁니다.** 나머지를 `.cpp`의 보통 함수로 옮기면 타입이 늘어도 그 부분은 한 벌입니다. 함수가 짧거나 쓰는 타입이 하나라면 그대로 둡니다.

## 어떤 문제를 푸는가

장비의 설정을 플래시에 저장합니다. 네트워크 주소, 모터 속도, 화면 밝기처럼 종류가 여섯 가지이고 저마다 구조체가 다릅니다. 저장하는 순서는 모두 같아서 함수 템플릿 `save()` 하나로 만들었습니다. CRC(오류 검사용 값)를 붙이고, 이미 같은 값이 있으면 쓰지 않고, 잘못 써졌으면 세 번까지 다시 씁니다.

```cpp title="settings_whole.h"
#pragma once
#include <cstring>
#include <type_traits>
#include "flash.h"

template <typename T>
bool save(unsigned slot, const T& value) {
    static_assert(std::is_trivially_copyable_v<T>, "settings are stored byte by byte");
    const auto* bytes = reinterpret_cast<const std::uint8_t*>(&value);

    std::uint16_t crc = 0xFFFF;
    for (std::size_t i = 0; i < sizeof(T); ++i) {
        crc = static_cast<std::uint16_t>(crc ^ (bytes[i] << 8));
        for (int bit = 0; bit < 8; ++bit)
            crc = static_cast<std::uint16_t>(crc & 0x8000 ? (crc << 1) ^ 0x1021 : crc << 1);
    }
    const std::uint8_t* stored = flash_slot(slot);
    for (int writes = 0;; ++writes) {
        if (std::memcmp(stored, bytes, sizeof(T)) == 0
            && std::memcmp(stored + sizeof(T), &crc, sizeof crc) == 0) return true;
        if (writes == 3) return false;
        if (flash_erase(slot) && flash_write(slot, 0, bytes, sizeof(T)))
            flash_write(slot, sizeof(T), &crc, sizeof crc);
    }
}
```

`flash_slot()`은 저장 자리를 읽을 주소를, `flash_erase()`와 `flash_write()`는 그 자리를 지우고 쓴 결과를 돌려줍니다. 반복문은 먼저 비교하고, 다를 때만 세 번까지 지우고 씁니다.

잘 동작합니다. 그런데 설정의 종류를 하나씩 더할 때마다 펌웨어가 170바이트쯤 커지더니, 여섯 종류에서 `save()`와 부르는 코드가 **1,036바이트**를 차지했습니다. 소스에는 함수가 하나뿐인데 왜 여섯 벌이 생겼고, 어디까지 줄일 수 있을까요?

템플릿은 쓰는 타입마다 함수를 따로 만듭니다. 만들어진 함수 하나를 인스턴스라고 합니다([Part 2-06](/blog/embedded/embedded-cpp/part2-06-templates-basics#함수-템플릿)). 이렇게 비슷한 코드가 여러 벌 생겨 이미지가 커지는 것을 코드 폭증(code bloat)이라고 부릅니다. 이 글은 어느 템플릿이 범인인지 찾고, 흔히 권하는 방법 네 가지가 각각 무엇을 줄이는지 같은 옵션으로 재서 고릅니다.

## 어느 템플릿이 복사됐는지 찾기

추측하지 않고 `nm`부터 봅니다. 여섯 종류를 저장하는 `menu.cpp`를 컴파일한 결과에서 `save`만 골랐습니다. 이 글의 파일은 모두 [글 끝](#재현에-쓴-파일)에 있습니다.

```text
$ arm-none-eabi-nm -S --size-sort -C whole.o | grep 'save<'
00000000 0000009c W bool save<Trim>(unsigned int, Trim const&)
00000000 0000009c W bool save<Alarm>(unsigned int, Alarm const&)
00000000 0000009c W bool save<Motor>(unsigned int, Motor const&)
00000000 0000009c W bool save<Display>(unsigned int, Display const&)
00000000 0000009e W bool save<Radio>(unsigned int, Radio const&)
00000000 0000009e W bool save<Network>(unsigned int, Network const&)
```

둘째 열이 16진수 크기입니다. 여섯 개 모두 156바이트 아니면 158바이트입니다. **크기가 거의 같은 인스턴스가 줄지어 있으면 타입과 상관없는 코드가 복사됐다는 신호입니다.** 타입마다 하는 일이 달랐다면 크기도 제각각이었을 것입니다.

실제 펌웨어에는 템플릿이 많아 눈으로 묶기 어렵습니다. 이름에서 `<…>` 안을 지우고 같은 이름끼리 더하는 스크립트를 씁니다.

```python title="instances.py"
#!/usr/bin/env python3
# usage: python3 instances.py firmware.elf      template functions, most repeated bytes first
import collections, re, subprocess, sys

out = subprocess.run(['arm-none-eabi-nm', '-S', '-C', sys.argv[1]],
                     check=True, capture_output=True, text=True).stdout
sizes = collections.defaultdict(list)
for size, name in re.findall(r'^\w+ (\w+) [tTwW] (.+)$', out, re.M):
    if '<' not in name or 'operator' in name:
        continue
    while True:                                         # Ring<Log<int>, 8>::push -> Ring<>::push
        shorter = re.sub(r'<[^<>]+>', '<>', name.replace('<>', '\0')).replace('\0', '')
        if shorter == name:
            break
        name = shorter
    sizes[name.split('(')[0]].append(int(size, 16))

print('count  total  largest  repeated')
for name, group in sorted(sizes.items(), key=lambda item: max(item[1]) - sum(item[1])):
    print(f'{len(group):5d} {sum(group):6d} {max(group):8d} {sum(group) - max(group):9d}  {name}')
```

링크를 마친 ELF에 씁니다. 오브젝트 파일 여러 개에 쓰면 링커가 버릴 사본까지 셉니다.

```text
$ python3 instances.py whole.elf
count  total  largest  repeated
    6    940      158       782  bool save
```

`repeated`는 가장 큰 인스턴스 하나만 남긴다고 쳤을 때 없어질 바이트입니다. 이름을 단순하게 자르려고 `operator`가 들어간 함수는 세지 않습니다. 정확한 예상치가 아니라 **어디부터 볼지 정하는 순서**로 씁니다. 이 값이 수십 바이트라면 여기서 멈추고, 플래시를 쓰는 다른 원인을 [Part 1-04](/blog/embedded/embedded-cpp/part1-04-code-size-analysis)의 방법으로 찾습니다.

목록에 없다고 복사가 없는 것은 아닙니다. 부르는 함수 안에 펼쳐 넣은(인라인된) 인스턴스는 이름이 사라집니다. 이 프로그램도 `-flto`로 링크하면 `save`가 두 개만 보입니다. 나머지 넷은 부르는 쪽에 들어가 있습니다. 그 둘도 주소가 같아 실제로는 한 벌입니다. 스크립트는 이름마다 세므로 이때 `repeated`가 실제보다 크게 나옵니다. 그래서 고친 효과는 이 목록이 아니라 `size`로 확인합니다.

## 패턴 1 — 비-템플릿 helper로 공통 부분 분리

`save()`의 본문에서 `T`가 나오는 곳을 세어 봅니다. `static_assert`, 주소를 바이트 포인터로 바꾸는 줄, 그리고 `sizeof(T)`뿐입니다. CRC를 구하고 비교하고 다시 쓰는 코드는 **주소와 크기만 알면** 됩니다. 그 부분을 보통 함수로 옮깁니다.

```cpp title="settings_split.h"
#pragma once
#include <type_traits>
#include "flash.h"

bool save_bytes(unsigned slot, const void* data, std::size_t size);   // one copy, in settings.cpp

template <typename T>
bool save(unsigned slot, const T& value) {
    static_assert(std::is_trivially_copyable_v<T>, "settings are stored byte by byte");
    return save_bytes(slot, &value, sizeof(T));
}
```

`settings.cpp`의 `save_bytes()`는 앞의 본문에서 `sizeof(T)`를 `size`로 바꾼 것입니다. 쓰는 쪽의 `save(1, motor)`는 그대로입니다. 타입 검사와 크기 계산은 템플릿이 계속 맡으므로, 부르는 사람이 크기를 잘못 넘길 일도 없습니다. `save_bytes()`를 직접 부르게 하는 것과 다른 점입니다.

![타입 여섯 개일 때의 플래시. 전체를 템플릿으로 두면 172바이트쯤 되는 덩어리가 여섯 개라 1,036바이트다. 나누면 16바이트짜리 여섯 개와 172바이트 한 벌로 268바이트다](/images/blog/embedded-cpp/diagrams/part2-07-split.svg)

타입을 하나씩 늘리며 두 방식을 쟀습니다. 단위는 바이트이고, 부르는 함수까지 더한 값입니다.

| 타입 수 | `-Os` 전체가 템플릿 | `-Os` 나눔 | `-O2` 전체가 템플릿 | `-O2` 나눔 |
| ---: | ---: | ---: | ---: | ---: |
| 1 | **174** | 188 | **184** | 208 |
| 2 | 346 | **204** | 364 | **224** |
| 3 | 518 | **220** | 568 | **240** |
| 6 | 1,036 | **268** | 1,112 | **288** |

타입 하나를 더하는 값이 172바이트에서 16바이트로 줄었습니다. 타입이 하나일 때는 나눈 쪽이 14바이트 큽니다. 함수를 한 번 더 부르는 값입니다. 이 예에서는 두 번째 타입부터 이득입니다. GCC 16.2의 `-O2`에서는 함수 하나가 훨씬 커져 숫자가 달라지지만(여섯 개에 1,560바이트와 792바이트), 두 번째 타입부터 이득인 것은 같았습니다.

줄였는데 동작이 바뀌면 소용이 없습니다. 메모리로 흉내 낸 플래시에 두 버전을 PC에서 돌려 비교했습니다.

```text
$ g++-16 -std=c++17 -Wall -Wextra main.cpp menu.cpp -o whole && ./whole > whole.txt
$ g++-16 -std=c++17 -Wall -Wextra -DSPLIT main.cpp menu.cpp settings.cpp -o split && ./split > split.txt
$ cat whole.txt; cmp whole.txt split.txt && echo same
first           saved 6, erased 6, flash 8b394136
again           saved 6, erased 0, flash 8b394136
two bad writes  saved 6, erased 3, flash 8727c1b0
three           saved 5, erased 3, flash c3495693
same
```

처음 저장, 바뀐 것이 없을 때, 쓰기가 두 번 실패하고 세 번째에 성공할 때, 세 번 모두 실패할 때입니다. 마지막 열은 플래시 내용 전체에서 구한 값이라 두 버전이 쓴 바이트가 같다는 뜻입니다. 마지막 줄처럼 세 번 모두 실패하면 이미 지운 뒤라 이전 설정도 남지 않습니다. 제품이라면 두 자리에 번갈아 쓰는 방법이 필요합니다.

### 공통 함수는 `.cpp`에 둡니다

`save_bytes()`를 `inline`으로 헤더에 두면 어떻게 될까요. 타입 여섯 개로 쟀습니다.

| `save_bytes()`의 자리 | `-Os` | `-O2` | `-O3` |
| --- | ---: | ---: | ---: |
| `settings.cpp` | 268 | 288 | 504 |
| 헤더의 `inline` 함수 | 292 | 1,032 | 2,696 |

`-O2`에서는 나눈 보람이 거의 없습니다. 본문이 보이면 컴파일러가 속도를 위해 부르는 곳마다 다시 펼쳐 넣기 때문입니다. `.cpp`에 두면 다른 파일에서는 본문이 보이지 않아 한 벌로 남습니다. 헤더에만 둘 수 있다면 `__attribute__((noinline))`을 붙이는 방법이 있습니다.

### 나누지 못하는 부분

`T`가 정말 필요한 줄은 템플릿에 남습니다. `value > limit`처럼 타입에 따라 명령이 달라지는 비교, 생성자와 대입, 타입에 맞는 함수를 고르는 호출이 그렇습니다. 이런 줄이 본문에 섞여 있으면 그 결과만 먼저 구해 넘깁니다. 임곗값을 넘었는지가 필요하다면 `report_level(value > limit)`처럼 `bool`로 바꿔 보통 함수에 줍니다.

`void*`와 크기로 넘기는 방법은 `memcpy`로 복사해도 되는 타입에만 씁니다. 위의 `static_assert`가 그 조건입니다. 다만 이 검사는 패딩까지 보지 않습니다. `Alarm`처럼 필드 뒤에 빈 바이트가 있는 구조체는 값이 같아도 그 바이트가 다를 수 있고, 그러면 `save()`는 바뀐 것으로 보고 다시 씁니다. 저장할 구조체는 빈 자리를 `reserved` 필드로 채워 둡니다([Part 1-05의 패딩](/blog/embedded/embedded-cpp/part1-05-abi-compatibility#padding과-alignment)). `std::string`처럼 포인터를 들고 있는 타입은 바이트를 저장해도 내용이 저장되지 않습니다.

## 패턴 2 — 닫힌 타입 집합의 `std::variant`

인터럽트 여러 곳에서 사건을 모아 메인 루프가 처리한다고 합시다. 사건의 종류마다 링 버퍼를 따로 두면 `push()`와 `pop()`도 종류마다 생깁니다. `std::variant<Key, Sample, Fault>`는 셋 중 하나를 담는 타입입니다. 이것을 원소로 쓰면 링 버퍼가 하나로 줄어듭니다.

```cpp
using Event = std::variant<Key, Sample, Fault>;
RingBuffer<Event, 16> events;

bool post(const Event& event) { return events.push(event); }
void poll() {
    Event event;
    while (events.pop(event)) std::visit([](const auto& e) { handle(e); }, event);
}
```

`RingBuffer`는 Part 2-06의 것이고, `std::visit`은 들어 있는 타입에 맞는 `handle()`을 고릅니다. 버퍼를 따로 둔 것과 비교하면 이렇습니다. 칸은 종류마다 16개, 합친 쪽은 전체에 16개입니다.

| | `-Os` 플래시 | `-O2` 플래시 | RAM |
| --- | ---: | ---: | ---: |
| 종류마다 링 버퍼 | 340 | 424 | 312 |
| `variant` 링 버퍼 하나 | 224 | 332 | 200 |

숫자보다 먼저 볼 것은 **동작이 달라진다**는 점입니다. 측정값, 고장, 키, 측정값 순서로 넣고 `poll()`을 불렀습니다.

```text
separate: key 5  adc 100  adc 101  fault 2000
variant:  adc 100  fault 2000  key 5  adc 101
```

버퍼가 따로면 종류끼리 모여 나오고, 하나면 들어온 순서대로 나옵니다. 순서가 중요하면 `variant`가 맞고, 고장을 먼저 처리해야 하면 버퍼를 나눕니다. 자리도 함께 씁니다. 이 링 버퍼는 16칸에 15개까지 담으므로, 측정값이 몰려 15개를 채우면 고장도 들어가지 못합니다. 표에서 RAM이 준 것도 칸이 모두 48개에서 16개로 줄었기 때문입니다. 칸 하나는 가장 큰 종류에 맞춰지므로, 32칸으로만 늘려도 392바이트로 따로 둔 312바이트보다 큽니다.

`RingBuffer`는 한 흐름에서만 쓸 수 있습니다. 실제로 인터럽트에서 넣는다면 두 방식 모두 [Part 4-04](/blog/embedded/embedded-cpp/part4-04-lock-free-container#spsc-ring-buffer--가장-기본)의 버퍼로 바꿉니다. 넣는 인터럽트가 여럿이고 서로 끼어들 수 있으면 합친 버퍼에는 인터럽트를 막는 보호도 필요합니다. 종류마다 버퍼가 따로일 때는 없던 비용입니다.

## 패턴 3 — 크기만 다른 클래스의 공통 부분

`RingBuffer<LogEntry, 16>`과 `RingBuffer<LogEntry, 128>`은 원소가 같고 칸 수만 다른데도 함수가 따로 생깁니다. 칸 수를 실행 중의 값으로 받는 `RingCore<T>`를 만들고, 배열만 `RingBuffer<T, N>`에 둡니다. 배열의 위치를 알리는 방법은 둘입니다.

- **주소를 저장하기**: `RingCore`가 배열의 주소와 마스크를 멤버로 갖습니다.
- **주소를 넘기기**: `RingBuffer`가 부를 때마다 배열과 마스크를 인자로 줍니다.

둘째 방법의 코드입니다. 넣는 쪽만 옮겼습니다.

```cpp
template <typename T>
class RingCore {
protected:
    bool push(T* slots, std::size_t mask, const T& value) {      // one copy per T
        const std::size_t next = (head_ + 1) & mask;
        if (next == tail_) return false;
        slots[head_] = value;
        head_ = next;
        return true;
    }
private:
    std::size_t head_ = 0, tail_ = 0;
};
template <typename T, std::size_t N>
class RingBuffer : RingCore<T> {
public:
    bool push(const T& value) { return RingCore<T>::push(buffer_, N - 1, value); }
private:
    T buffer_[N]{};
};
```

16, 32, 64, 128칸짜리를 하나씩 전역 변수로 두고 쟀습니다.

| 방식 | `-Os` 플래시 | `-O2` 플래시 | RAM |
| --- | ---: | ---: | ---: |
| 크기마다 따로 | 416 | 400 | 1,952 |
| 주소를 저장, `constexpr` 생성자 | **2,196** | **2,400** | 1,984 |
| 주소를 저장, 보통 생성자 | 336 | 528 | 1,984 |
| 주소를 넘김 | 284 | 392 | 1,952 |

둘째 줄이 함정입니다. 코드를 줄이려다 플래시가 다섯 배가 됐습니다. 배열의 주소는 0이 아닌 초깃값이고, `constexpr` 생성자는 그 값을 컴파일할 때 정합니다. 그러면 객체 전체가 0으로 시작하는 `.bss`가 아니라 초깃값을 플래시에 담는 `.data`로 갑니다. **비어 있는 칸 1,920바이트까지 플래시에 0으로 담깁니다.** `constexpr`을 떼면 `.bss`로 돌아오지만, 이번에는 부팅할 때 주소를 써넣는 코드가 생깁니다. 저장과 초깃값의 관계는 [Part 1-07](/blog/embedded/embedded-cpp/part1-07-linker-scripts#객체-하나를-세-조각으로-나눠-추적하기)에서 다뤘습니다.

주소를 넘기면 객체에 더하는 것이 없어 RAM도 그대로입니다. 복사와 이동도 안전합니다. 주소를 저장한 객체를 복사하면 사본이 **원본의 배열**을 가리키므로 복사를 막아야 합니다.

그래도 네 크기에 132바이트를 줄였을 뿐이고, `-O2`에서는 8바이트입니다. 함수가 짧아 컴파일러가 다시 펼쳐 넣었습니다. 링 버퍼처럼 작은 클래스라면 손대지 않는 편이 낫고, 멤버 함수가 길 때 씁니다.

## 패턴 4 — `extern template`은 빌드 시간용입니다

`save()`를 `menu.cpp`와 `console.cpp`에서 함께 쓰면 두 오브젝트 파일에 같은 인스턴스가 여섯 개씩 들어갑니다. 그래도 최종 이미지에는 한 벌만 남습니다. 링커가 이름이 같은 사본을 하나만 두고 버리기 때문입니다([Part 1-07](/blog/embedded/embedded-cpp/part1-07-linker-scripts#comdat-그룹--파일마다-생긴-vtable을-하나로)).

다만 컴파일러는 버려질 코드를 파일마다 만듭니다. `extern template`은 "이 인스턴스는 다른 파일이 만든다"고 알려 그 일을 없앱니다.

```cpp title="settings_extern.h"
#pragma once
#include "settings_types.h"
#include "settings_whole.h"

extern template bool save(unsigned, const Network&);           // someone else compiles these
extern template bool save(unsigned, const Motor&);
extern template bool save(unsigned, const Display&);
extern template bool save(unsigned, const Trim&);
extern template bool save(unsigned, const Alarm&);
extern template bool save(unsigned, const Radio&);
```

`settings_instances.cpp` 한 곳에는 `extern` 없이 `template bool save(unsigned, const Network&);`처럼 적어 실제로 만들게 합니다. 이것을 명시적 인스턴스화라고 합니다. 결과입니다.

| | `menu.o` | `console.o` | `settings_instances.o` | ELF의 `save` 인스턴스 |
| --- | ---: | ---: | ---: | ---: |
| 그냥 씀 | 1,036 | 1,036 | 없음 | 6개, 940 |
| `extern template` | 72 | 72 | 940 | 6개, 940 |

오브젝트 파일은 작아졌지만 **펌웨어에 들어가는 `save`는 똑같이 940바이트**입니다. 플래시를 줄이려고 쓰는 방법이 아닙니다. 새 타입을 쓰면서 `settings_instances.cpp`에 적는 것을 잊으면 `extern` 선언만 있는 타입은 링크에서 멈춥니다.

```text
menu.cpp:(.text._Z12save_networkv+0x4): undefined reference to `bool save<Network>(unsigned int, Network const&)'
```

클래스 템플릿을 `template class RingBuffer<LogEntry, 64>;`로 통째로 만들면 **쓰지 않는 멤버 함수까지 생깁니다**. 평소에는 부른 멤버만 만들어집니다. `-ffunction-sections`와 `--gc-sections`를 함께 쓰면 링커가 버리지만, 빠져 있으면 플래시가 오히려 늘어납니다.

## 빌드 시간과 디버그 정보

플래시에는 나타나지 않는 비용이 둘 더 있습니다.

### 빌드 시간

파일 하나를 컴파일하는 데 쓴 CPU 시간입니다. 빌드 전체의 시간을 뜻하지는 않지만 무엇이 무거운지는 보입니다. Apple M2 Pro에서 15번 돌린 것 중 가장 작은 값입니다.

| `#include` 한 줄만 있는 파일 | 시간 |
| --- | ---: |
| 빈 파일 | 24 ms |
| `<type_traits>` | 29 ms |
| `<variant>` | 42 ms |
| `<functional>` | 100 ms |
| `<iostream>` | 130 ms |

| `save()`를 쓰는 `menu.cpp` | 시간 |
| --- | ---: |
| 전체가 템플릿, 타입 6개 | 67 ms |
| `extern template` | 38 ms |
| 패턴 1로 나눔 | 35 ms |

템플릿 여섯 벌을 만드는 것보다 `<functional>`을 읽는 것이 더 오래 걸렸습니다. 여러 파일이 읽는 헤더에 무거운 표준 헤더가 있으면 그것부터 뺍니다. 패턴 1로 나누면 `extern template`만큼 빨라지므로, 플래시와 빌드 시간을 둘 다 줄이려면 패턴 1이 먼저입니다.

뺄 수 없는 헤더는 미리 컴파일해 둡니다(PCH, Precompiled Header). `<functional>`과 `<variant>`를 읽는 파일이 110 ms에서 28 ms로 줄었습니다.

```bash
FLAGS="-std=c++17 -mcpu=cortex-m4 -mthumb -Os -fno-exceptions -fno-rtti"
arm-none-eabi-g++ $FLAGS -x c++-header common.h -o common.h.gch
arm-none-eabi-g++ $FLAGS -Winvalid-pch -c app.cpp          # app.cpp includes common.h first
```

zsh에서는 `$FLAGS`를 `${=FLAGS}`로 적습니다. 옵션이 다르면 GCC는 미리 만든 파일을 쓰지 않고 보통 헤더를 다시 읽습니다. `-Winvalid-pch`가 그때 알려 줍니다. PCH에 넣은 헤더가 바뀌면 그것을 쓰는 파일을 모두 다시 컴파일하므로, 자주 고치는 프로젝트 헤더는 넣지 않습니다. CMake에서는 `target_precompile_headers()`가 같은 일을 합니다. 여러 `.cpp`를 하나로 합치는 unity build(CMake의 `UNITY_BUILD`)와 C++20 모듈도 후보이지만 이 글에서는 재지 않았습니다. unity build는 파일마다 있던 같은 이름의 `static` 함수가 충돌할 수 있습니다.

### 디버그 정보

`-g`를 주면 인스턴스마다 디버그 정보도 따로 생깁니다. 오브젝트 파일의 `.debug_*` 섹션을 더한 값이고 단위는 바이트입니다. 파일 경로도 들어 있어 폴더에 따라 조금씩 달라집니다.

| | 타입 1개 | 타입 6개 |
| --- | ---: | ---: |
| 전체가 템플릿 | 약 5,400 | 약 11,000 |
| 나눔(`settings.o`의 약 5,000 포함) | 약 9,100 | 약 10,700 |

타입 하나를 더할 때 늘어나는 디버그 정보는 전체가 템플릿이면 약 1,100바이트, 나누면 약 330바이트입니다. 이 섹션들은 플래시에 쓰지 않습니다. ELF 파일이 커지고 디버거가 여는 시간이 길어질 뿐입니다([Part 1-02](/blog/embedded/embedded-cpp/part1-02-compiler-flags#디버그-정보---g3--gdwarf-4)). 그러니 ELF 파일의 크기를 보고 플래시를 걱정하지 않습니다.

## 놓치기 쉬운 것

- **부르지 않은 가상 멤버 함수도 만들어질 수 있습니다.** 클래스 템플릿의 보통 멤버는 부를 때만 생기지만, 가상 함수는 vtable에 주소를 적어야 해서 GCC가 만듭니다. `Holder<int>`의 `used()`만 부른 파일에서 `unused_plain()`은 없었고 `virtual unused_virtual()`은 있었습니다. 표준은 이 경우를 컴파일러에 맡깁니다. 가상 함수가 있는 클래스 템플릿은 타입마다 vtable과 가상 함수 전부가 늘어난다고 봅니다.
- **`auto` 매개변수도 템플릿입니다.** `[](const auto& e) { … }`는 받는 타입마다 본문이 하나씩 생깁니다. 본문이 길면 패턴 1과 같은 방법으로 줄입니다.
- **이름이 다른 같은 타입은 한 벌입니다.** `using Rpm = std::uint32_t;`는 별명일 뿐이라 `save<Rpm>`이 따로 생기지 않습니다. 반대로 내용이 같은 구조체라도 이름이 다르면 인스턴스는 둘입니다. `-flto`로 링크하면 GCC가 기계어가 같은 둘을 하나로 합치기도 합니다.
- **인스턴스의 `T`가 무엇인지 모르겠으면 컴파일을 멈춰 봅니다.** 본문에 `static_assert(sizeof(T) == 0, "which T?");`를 잠깐 넣으면 오류의 `[with T = Motor]`와 `required from here`가 타입과 부른 곳을 알려 줍니다.

가상 함수를 템플릿으로 바꿔 줄이는 방법과 반대로 바꾸는 경우는 다음 글에서 크기를 재며 비교합니다.

## 무엇부터 할까

| `instances.py`와 소스에서 본 것 | 할 일 |
| --- | --- |
| `repeated`가 수십 바이트 | 그대로 둠 |
| 크기가 비슷한 인스턴스가 여럿, 본문은 주소와 크기만 씀 | 패턴 1. 공통 함수는 `.cpp`에 |
| 타입마다 크기가 크게 다름 | 타입에 따라 하는 일이 다른 것. 나누기 전에 겹치는 줄이 있는지 확인 |
| 이름이 같고 숫자 인자만 다름 | 멤버 함수가 길면 패턴 3에서 주소를 넘기는 쪽, 짧으면 그대로 |
| 타입마다 큐나 버퍼가 하나씩 | 처리 순서가 바뀌어도 되면 패턴 2 |
| 플래시는 괜찮고 빌드가 느림 | 무거운 헤더부터, 그다음 패턴 1이나 `extern template` |

어느 것을 하든 고친 뒤에는 **제품과 같은 최적화 옵션으로** `size`를 다시 잽니다. 이 글에서도 `-Os`에서 줄어든 것이 `-O2`에서는 그대로인 경우가 두 번 있었습니다.

## 재현에 쓴 파일

숫자는 Arm GNU Toolchain 14.2.Rel1(GCC 14.2.1)로 만든 오브젝트와 ELF에서 읽었습니다. 옵션은 `-std=c++17 -mcpu=cortex-m4 -mthumb -fno-exceptions -fno-rtti`이고, 링크해서 실행한 것은 PC용 빌드뿐입니다. ARM용 ELF는 크기만 읽었습니다.

<details>
<summary>패턴 1: settings_types.h, flash.h, settings.cpp, menu.cpp, main.cpp, sizes.sh</summary>

```cpp title="settings_types.h"
#pragma once
#include <cstdint>

struct Network { std::uint8_t ip[4], mask[4], gateway[4]; };
struct Motor   { std::uint32_t max_rpm, ramp_ms; };
struct Display { std::uint8_t brightness, language, timeout_s; };
struct Trim    { float offset, gain; };
struct Alarm   { std::int16_t low, high; std::uint8_t enabled; };
struct Radio   { std::uint32_t channel; std::uint8_t key[16]; };
```

```cpp title="flash.h"
#pragma once
#include <cstddef>
#include <cstdint>

const std::uint8_t* flash_slot(unsigned slot);                 // read address of a slot
bool flash_erase(unsigned slot);
bool flash_write(unsigned slot, std::size_t offset, const void* data, std::size_t size);
```

```cpp title="settings.cpp"
#include <cstring>
#include "settings_split.h"

bool save_bytes(unsigned slot, const void* data, std::size_t size) {
    const auto* bytes = static_cast<const std::uint8_t*>(data);

    std::uint16_t crc = 0xFFFF;
    for (std::size_t i = 0; i < size; ++i) {
        crc = static_cast<std::uint16_t>(crc ^ (bytes[i] << 8));
        for (int bit = 0; bit < 8; ++bit)
            crc = static_cast<std::uint16_t>(crc & 0x8000 ? (crc << 1) ^ 0x1021 : crc << 1);
    }
    const std::uint8_t* stored = flash_slot(slot);
    for (int writes = 0;; ++writes) {
        if (std::memcmp(stored, bytes, size) == 0
            && std::memcmp(stored + size, &crc, sizeof crc) == 0) return true;
        if (writes == 3) return false;
        if (flash_erase(slot) && flash_write(slot, 0, bytes, size))
            flash_write(slot, size, &crc, sizeof crc);
    }
}
```

```cpp title="menu.cpp"
#include "settings_types.h"
#if defined(SPLIT)
#include "settings_split.h"
#elif defined(EXTERN)
#include "settings_extern.h"
#else
#include "settings_whole.h"
#endif
#ifndef TYPES
#define TYPES 6
#endif

extern Network network;
extern Motor motor;
extern Display display;
extern Trim trim;
extern Alarm alarm_limits;
extern Radio radio;

bool save_network() { return save(0, network); }
#if TYPES > 1
bool save_motor() { return save(1, motor); }
#endif
#if TYPES > 2
bool save_display() { return save(2, display); }
#endif
#if TYPES > 3
bool save_trim() { return save(3, trim); }
#endif
#if TYPES > 4
bool save_alarm() { return save(4, alarm_limits); }
#endif
#if TYPES > 5
bool save_radio() { return save(5, radio); }
#endif
```

```cpp title="main.cpp"
#include <cstdio>
#include <cstring>
#include "flash.h"
#include "settings_types.h"

Network network{{192, 168, 0, 10}, {255, 255, 255, 0}, {192, 168, 0, 1}};
Motor motor{3000, 500};
Display display{80, 1, 30};
Trim trim{0.5f, 1.02f};
Alarm alarm_limits{-10, 60, 1};
Radio radio{11, {1, 2, 3}};

bool save_network(); bool save_motor(); bool save_display();
bool save_trim(); bool save_alarm(); bool save_radio();

static std::uint8_t memory[6][32];                             // stands in for the flash
static int erases, bad_writes;
const std::uint8_t* flash_slot(unsigned slot) { return memory[slot]; }
bool flash_erase(unsigned slot) { ++erases; std::memset(memory[slot], 0xFF, 32); return true; }
bool flash_write(unsigned slot, std::size_t offset, const void* data, std::size_t size) {
    if (bad_writes > 0) { --bad_writes; return false; }
    std::memcpy(memory[slot] + offset, data, size);
    return true;
}
static void save_all(const char* when) {
    erases = 0;
    const int saved = save_network() + save_motor() + save_display()
                    + save_trim() + save_alarm() + save_radio();
    unsigned sum = 0;
    for (auto& slot : memory) for (std::uint8_t byte : slot) sum = sum * 31 + byte;
    std::printf("%-15s saved %d, erased %d, flash %08x\n", when, saved, erases, sum);
}
int main() {
    save_all("first");
    save_all("again");
    motor.max_rpm = 3200;
    bad_writes = 2;
    save_all("two bad writes");
    motor.max_rpm = 3400;
    bad_writes = 3;
    save_all("three");
}
```

```bash title="sizes.sh"
#!/bin/bash
# usage: ./sizes.sh -Os      flash bytes with one to six setting types: template whole, then split
CXX="arm-none-eabi-g++ -std=c++17 -mcpu=cortex-m4 -mthumb -fno-exceptions -fno-rtti -Wall -Wextra $1"
bytes() { arm-none-eabi-size "$@" | awk 'NR > 1 { sum += $1 } END { print sum }'; }
for types in 1 2 3 4 5 6; do
    $CXX -DTYPES=$types -c menu.cpp -o whole.o || exit 1
    $CXX -DTYPES=$types -DSPLIT -c menu.cpp -o thin.o || exit 1
    $CXX -c settings.cpp -o settings.o || exit 1
    echo "$types: $(bytes whole.o) $(bytes thin.o settings.o)"
done
```

```text
$ chmod +x sizes.sh && ./sizes.sh -Os
1: 174 188
2: 346 204
3: 518 220
4: 690 236
5: 862 252
6: 1036 268
```

`instances.py`에 넣은 ELF는 이렇게 만듭니다. newlib이 `_close is not implemented` 같은 경고를 내지만 크기를 읽는 데는 상관없습니다.

```bash
arm-none-eabi-g++ -std=c++17 -mcpu=cortex-m4 -mthumb -fno-exceptions -fno-rtti -Os \
    -ffunction-sections -fdata-sections -Wl,--gc-sections \
    --specs=nano.specs --specs=nosys.specs main.cpp menu.cpp -o whole.elf
```

패턴 4의 `console.cpp`는 `sed 's/bool save_/bool console_/' menu.cpp > console.cpp`로 만듭니다. `-DEXTERN`을 주면 두 파일이 `settings_extern.h`를 씁니다.

</details>

<details>
<summary>패턴 2와 3: events.cpp, sized.cpp</summary>

`ring_buffer.h`는 [Part 2-06](/blog/embedded/embedded-cpp/part2-06-templates-basics#클래스-템플릿으로-링-버퍼를-하나로-합칩니다)의 것입니다.

```cpp title="events.cpp"
#include <cstdint>
#include "ring_buffer.h"

struct Key    { std::uint8_t code; bool pressed; };
struct Sample { std::uint32_t time_ms; std::int16_t value; };
struct Fault  { std::uint16_t code; std::uint32_t address; };
void handle(const Key&); void handle(const Sample&); void handle(const Fault&);

#ifdef VARIANT
#include <variant>
using Event = std::variant<Key, Sample, Fault>;
RingBuffer<Event, 16> events;

bool post(const Event& event) { return events.push(event); }
void poll() {
    Event event;
    while (events.pop(event)) std::visit([](const auto& e) { handle(e); }, event);
}
#else
RingBuffer<Key, 16> keys;
RingBuffer<Sample, 16> samples;
RingBuffer<Fault, 16> faults;

bool post(const Key& e) { return keys.push(e); }
bool post(const Sample& e) { return samples.push(e); }
bool post(const Fault& e) { return faults.push(e); }
void poll() {
    Key key; Sample sample; Fault fault;
    while (keys.pop(key)) handle(key);
    while (samples.pop(sample)) handle(sample);
    while (faults.pop(fault)) handle(fault);
}
#endif
void on_key(std::uint8_t code) { post(Key{code, true}); }
void on_adc(std::uint32_t now, std::int16_t value) { post(Sample{now, value}); }
void on_fault(std::uint32_t address) { post(Fault{7, address}); }
```

PC에서는 `handle()` 세 개와 `main()`을 더해 돌렸습니다.

```cpp title="events_test.cpp"
#include <cstdio>
#include "events.cpp"
void handle(const Key& e) { std::printf("key %d  ", e.code); }
void handle(const Sample& e) { std::printf("adc %d  ", e.value); }
void handle(const Fault& e) { std::printf("fault %lx  ", (unsigned long)e.address); }
int main() { on_adc(1, 100); on_fault(0x2000); on_key(5); on_adc(2, 101); poll(); std::puts(""); }
```

```cpp title="sized.cpp"
#include <cstddef>
#include <cstdint>
struct LogEntry { std::uint32_t time_ms; std::uint8_t code; };
#if defined(ADDRESS)                               // ADDRESS=constexpr: constant-initialized
template <typename T>
class RingCore {
public:
    bool push(const T& value) {
        const std::size_t next = (head_ + 1) & mask_;
        if (next == tail_) return false;
        slots_[head_] = value;
        head_ = next;
        return true;
    }
    bool pop(T& value) {
        if (tail_ == head_) return false;
        value = slots_[tail_];
        tail_ = (tail_ + 1) & mask_;
        return true;
    }
protected:
    ADDRESS RingCore(T* slots, std::size_t size) : slots_(slots), mask_(size - 1) {}
    RingCore(const RingCore&) = delete;
    RingCore& operator=(const RingCore&) = delete;
private:
    T* slots_;
    std::size_t mask_;
    std::size_t head_ = 0, tail_ = 0;
};
template <typename T, std::size_t N>
class RingBuffer : public RingCore<T> {
    static_assert(N > 1 && (N & (N - 1)) == 0, "N must be a power of two, 2 or more");
public:
    ADDRESS RingBuffer() : RingCore<T>(buffer_, N) {}
private:
    T buffer_[N]{};
};
#elif defined(ARGS)
template <typename T>
class RingCore {
protected:
    bool push(T* slots, std::size_t mask, const T& value) {
        const std::size_t next = (head_ + 1) & mask;
        if (next == tail_) return false;
        slots[head_] = value;
        head_ = next;
        return true;
    }
    bool pop(const T* slots, std::size_t mask, T& value) {
        if (tail_ == head_) return false;
        value = slots[tail_];
        tail_ = (tail_ + 1) & mask;
        return true;
    }
private:
    std::size_t head_ = 0, tail_ = 0;
};
template <typename T, std::size_t N>
class RingBuffer : RingCore<T> {
    static_assert(N > 1 && (N & (N - 1)) == 0, "N must be a power of two, 2 or more");
public:
    bool push(const T& value) { return RingCore<T>::push(buffer_, N - 1, value); }
    bool pop(T& value) { return RingCore<T>::pop(buffer_, N - 1, value); }
private:
    T buffer_[N]{};
};
#else
#include "ring_buffer.h"
#endif

#define USE(N) RingBuffer<LogEntry, N> ring##N; \
    bool put##N(const LogEntry& e) { return ring##N.push(e); } \
    bool get##N(LogEntry& e) { return ring##N.pop(e); }
USE(16) USE(32) USE(64) USE(128)
```

```bash
CXX="arm-none-eabi-g++ -std=c++17 -mcpu=cortex-m4 -mthumb -fno-exceptions -fno-rtti -Os"
for option in -DWHOLE -DADDRESS=constexpr -DADDRESS= -DARGS; do
    $CXX $option -c sized.cpp -o sized.o && arm-none-eabi-size sized.o | tail -1
done
```

표의 플래시는 `text + data`, RAM은 `bss`에 초깃값이 있는 객체를 더한 값입니다. 보통 생성자의 `data` 4바이트는 부팅 때 부를 함수의 주소(`.init_array`)라 RAM에서 뺐습니다.

</details>

## 정리

- 크기가 비슷한 인스턴스가 줄지어 있으면 타입과 상관없는 코드가 복사된 것입니다. `nm`에서 같은 템플릿끼리 묶어 봅니다.
- 주소와 크기만 쓰는 부분을 `.cpp`의 보통 함수로 옮깁니다. 타입 검사는 템플릿에 남깁니다. 이 예에서는 1,036바이트가 268바이트가 됐습니다.
- 줄이는 방법마다 다른 것이 바뀝니다. `variant`는 처리 순서와 자리를, 주소를 저장하는 기반 클래스는 RAM과 `.data`를 바꿉니다.
- `extern template`과 PCH는 빌드 시간만 줄입니다.

## 참고 자료

- C++17 표준 초안 N4659: [\[temp.inst\]](https://timsong-cpp.github.io/cppwp/n4659/temp.inst) 9항 — 부르지 않은 멤버와 가상 함수, [\[temp.explicit\]](https://timsong-cpp.github.io/cppwp/n4659/temp.explicit) 8~10항 — 명시적 인스턴스화와 `extern template`
- GCC 14.2 문서: [Precompiled Headers](https://gcc.gnu.org/onlinedocs/gcc-14.2.0/gcc/Precompiled-Headers.html) — 미리 만든 헤더가 쓰이는 조건

## 관련 항목

- [Part 1-04: 코드 크기 분석](/blog/embedded/embedded-cpp/part1-04-code-size-analysis) — 템플릿이 아닌 원인까지 포함해 커진 바이트를 추적하는 순서
- [Part 2-06: Templates 기초](/blog/embedded/embedded-cpp/part2-06-templates-basics) — 인스턴스가 생기는 때와 정의를 헤더에 두는 이유
- [Part 4-02: ETL 라이브러리](/blog/embedded/embedded-cpp/part4-02-etl-library) — 크기를 인자로 받는 컨테이너를 여러 벌 쓸 때

## 다음 글

[Part 2-08: CRTP 패턴 분석](/blog/embedded/embedded-cpp/part2-08-static-polymorphism) — 가상 함수를 템플릿으로 바꾸면 언제 작아지고 언제 커지는지 포트 수를 늘리며 잽니다.
