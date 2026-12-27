---
title: "임베디드 스마트 포인터 선택 — 버퍼를 언제까지 살려 둘까"
slug: "embedded/embedded-cpp/part3-09-smart-pointer-choice"
date: 2026-04-30T09:27:00
description: "같은 센서 버퍼를 즉시 읽거나 나중에 전송하는 경우를 비교해 참조, unique_ptr, shared_ptr, weak_ptr를 고르고 마지막 해제가 실행되는 곳을 확인합니다."
series: "Embedded C++ for Real Systems"
seriesOrder: 27
tags: [cpp, embedded, smart-pointer, unique-ptr, shared-ptr, ownership]
type: tech
topics: ["embedded"]
---

## 한 줄 요약

> **버퍼를 읽는 함수가 둘이라고 소유자도 둘일 필요는 없습니다.** 함수가 돌아온 뒤에도 누가 버퍼를 써야 하는지부터 정합니다.

## 어떤 문제를 푸는가

센서가 한 프레임을 채웠습니다. 화면에는 첫 샘플만 표시하고, 프레임 전체는 통신 태스크가 나중에 전송합니다. 화면과 통신이 같은 프레임을 읽으니 둘 다 `std::shared_ptr`을 받아야 할까요?

화면에 숫자를 복사하고 나면 화면 쪽은 프레임을 다시 볼 일이 없습니다. 통신 태스크만 끝까지 들고 있다가 전송이 끝났을 때 반납하면 됩니다. 그런데 저장 태스크가 추가되어 전송과 기록 중 어느 쪽이 먼저 끝날지 모른다면 이야기가 달라집니다.

이 글에서 **소유자**는 객체가 언제까지 살아 있어야 하는지 책임지는 쪽입니다. **빌려 쓰는 쪽**은 누군가 그 수명을 보장하는 동안에만 접근합니다. 아래 그림에서 먼저 소유할지, 빌릴지 고릅니다. 소유한다면 다른 소유자도 동시에 필요한지, 빌린다면 쓰는 도중 객체가 사라질 수 있는지 묻습니다.

![소유자는 단독이면 unique_ptr, 여럿이 각자 수명을 보장해야 하면 shared_ptr을 씁니다. 빌리는 동안 유효하면 참조나 포인터, 사라져도 되는 공유 객체를 관찰하면 weak_ptr을 씁니다.](/images/blog/embedded-cpp/diagrams/part3-09-decision-tree.svg)

객체의 수명이 한 블록이나 클래스의 수명과 같으면 그 자리에 값으로 둡니다. 아래는 프레임이 함수를 건너가야 하고, 프레임 전체를 매번 복사하는 비용을 피하려는 경우입니다.

## 첫 샘플만 읽고 프레임은 넘기기

어느 함수가 프레임을 계속 보관할 수 있는지 선언만 보고 구별해 보겠습니다. 다음은 C++17 예제입니다. `transmit()`은 프레임을 넘겨받은 뒤 전송이 끝날 때까지 소유권을 유지한다고 가정합니다.

```cpp
#include <array>
#include <cstdint>
#include <memory>
#include <utility>

struct Frame {
    std::array<std::uint16_t, 512> samples{};
};

std::uint16_t first_sample(const Frame& frame) {
    return frame.samples.front();
}

void display(std::uint16_t value);
void transmit(std::unique_ptr<Frame> frame);

void dispatch(std::unique_ptr<Frame> frame) {
    if (!frame) return;
    display(first_sample(*frame));
    transmit(std::move(frame));
}
```

`first_sample()`은 `const Frame&`로 빌려 읽고 숫자 하나를 돌려줍니다. `display()`가 받은 숫자는 프레임을 반납한 뒤에도 유효합니다. 이 함수가 주소를 따로 저장하지 않는다는 약속은 구현에서도 지켜야 합니다. 호출자가 프레임을 생략할 수 있어야 한다면 `const Frame*`를 받고 `nullptr`일 때의 동작도 정합니다. 포인터를 받는다는 사실만으로 반납 책임까지 넘어가지는 않습니다.

`transmit()`은 `std::unique_ptr<Frame>`을 값으로 받습니다. 인자를 만들 때 소유권이 옮겨가고 `dispatch()` 안의 `frame`은 비게 됩니다. `std::move` 자체가 데이터를 복사하거나 전송을 시작하지는 않습니다. 이동한 것은 프레임을 관리하는 포인터입니다.

이때 순서를 바꿔 `transmit()`을 먼저 부르면 어떻게 될까요? 그다음 줄의 `*frame`은 빈 포인터를 역참조합니다. 이동 전 `frame.get()`으로 주소를 적어 두어도 안전해지지 않습니다. `transmit()`이 반환하기 전에 전송을 끝내고 버퍼를 반납할 수 있기 때문입니다. 숫자 하나를 먼저 복사해 두면 이 문제 자체가 사라집니다.

### 풀에서 빌렸다면 어디로 돌려줄까

호출자가 `std::make_unique<Frame>()`으로 프레임을 만들었다면 기본 삭제자(deleter)가 `delete`로 정리합니다. [Part 3-03의 고정 크기 풀](/blog/embedded/embedded-cpp/part3-03-pool-allocator)에서 얻은 프레임은 같은 풀로 돌아가야 합니다. `unique_ptr`의 두 번째 타입 인자에 그 동작을 적습니다.

아래 선언은 풀의 인터페이스만 보여 줍니다. `take()`는 빈 슬롯이 없으면 `nullptr`을, 있으면 초기화된 프레임의 주소를 돌려줍니다. `give()`는 해당 슬롯을 재사용할 수 있게 만듭니다.

```cpp
struct FramePool {
    Frame* take() noexcept;
    void give(Frame*) noexcept;
};

struct ReturnFrame {
    FramePool* pool;
    void operator()(Frame* p) const noexcept { pool->give(p); }
};

using PooledFrame = std::unique_ptr<Frame, ReturnFrame>;

PooledFrame acquire(FramePool& pool) {
    return PooledFrame{pool.take(), ReturnFrame{&pool}};
}
```

`acquire()`가 빈 포인터를 돌려주면 호출자는 프레임을 버리거나 나중에 다시 시도할 수 있습니다. 반면 일반적인 `make_unique`는 메모리가 부족하다고 자동으로 빈 포인터를 돌려주지 않습니다. [Part 3-05의 예외 없는 설계](/blog/embedded/embedded-cpp/part3-05-no-exception-design)에서는 이 차이가 복구 경로를 결정합니다.

`PooledFrame`과 기본 삭제자를 쓰는 `std::unique_ptr<Frame>`은 타입이 다릅니다. 풀을 쓰도록 바꿨다면 위의 `dispatch()`와 `transmit()`도 `PooledFrame`을 받아야 합니다. 또 `ReturnFrame`은 풀의 주소만 기억합니다. **풀은 마지막 프레임이 돌아올 때까지 살아 있어야 합니다.** 지역 변수로 만든 풀에서 빌린 프레임을 함수 밖으로 반환하면 이 조건을 어깁니다.

## 전송과 기록이 서로 기다리지 않을 때

통신과 저장이 둘 다 프레임 전체를 읽어야 하고 끝나는 순서가 매번 달라집니다. 한쪽이 끝날 때까지 다른 쪽이 기다리거나 프레임을 두 벌로 복사해도 괜찮다면 그 방법부터 검토합니다. 한 벌을 동시에 읽고 각자 끝날 때 내려놓아야 할 때 `std::shared_ptr`이 맞습니다.

두 작업이 프레임을 고치지 못하도록 포인터가 가리키는 쪽에 `const`를 붙였습니다. 다음 함수들은 인자를 작업이 끝날 때까지 각자 보관한다고 가정합니다.

```cpp
using Snapshot = std::shared_ptr<const Frame>;
void send_later(Snapshot frame);
void save_later(Snapshot frame);

void publish(Snapshot ready) {
    if (!ready) return;
    send_later(ready);
    save_later(std::move(ready));
}
```

`publish()`에 들어올 때 `ready`만 이 객체를 소유했다고 가정합니다. 두 작업이 아직 끝나지 않았다면 `send_later(ready)`가 소유자를 한 명 늘리고, `save_later()`는 `ready`의 몫을 넘겨받습니다. 두 작업이 프레임을 잡은 채로 함수가 끝나면 소유자가 두 명입니다. 작업 안에서 프레임을 잠깐 읽는 함수까지 `Snapshot`을 값으로 받을 필요는 없습니다. 복사할 때마다 소유자 수를 늘렸다가 줄이므로, 그런 함수는 앞의 `first_sample()`처럼 `const Frame&`를 받습니다.

| 먼저 끝난 작업 | 그때 남은 소유자 | 마지막 참조를 놓는 곳 |
| --- | --- | --- |
| 전송 | 저장 태스크 | 기록을 마친 저장 태스크 |
| 기록 | 통신 태스크 | 전송을 마친 통신 태스크 |

여기서 놓치기 쉬운 비용은 **마지막 해제를 누가 실행하느냐**입니다. [`shared_ptr` 소멸 규칙](https://eel.is/c++draft/util.smartptr.shared.dest)에 따라 다른 소유자가 없으면 그 자리에서 삭제자를 호출합니다. 삭제자가 풀의 잠금을 잡는다면 두 태스크 모두 그 잠금을 잡을 수 있어야 합니다.

전송 완료 인터럽트에서 마지막 참조를 놓는 설계도 마찬가지입니다. 참조 횟수를 안전하게 갱신하는 환경이라도 잠금과 메모리 반환까지 인터럽트 안에서 허용된다는 뜻은 아닙니다. 완료 처리는 태스크에 알리고, 태스크가 전송 완료를 확인한 뒤 자기 몫을 놓게 만들면 해제 위치를 제한할 수 있습니다.

### 참조 횟수가 원자적인지 먼저 확인하기

소유자 수와 삭제 방법 같은 관리 정보는 제어 블록(control block)에 둡니다. 운영체제가 있는 PC라면 두 스레드가 같은 제어 블록을 공유하는 **서로 다른 포인터 객체**를 각자 복사하고 내려놓아도 됩니다. 라이브러리가 소유자 수를 원자적으로 고치기 때문입니다. 베어메탈 툴체인에서는 이 전제가 깨질 수 있습니다.

Arm GNU Toolchain 14.2.Rel1의 `arm-none-eabi-g++ -v`는 `Thread model: single`을 출력합니다. 스레드가 하나라고 보고 만든 이 표준 라이브러리는 소유자 수를 평범하게 읽고 더해서 다시 씁니다. `shared_ptr`을 복사하는 함수를 Cortex-M4용으로 컴파일하면 횟수를 늘리는 부분이 다음 세 명령입니다.

```text
ldr   r2, [r3, #4]
adds  r2, #1
str   r2, [r3, #4]
```

`ldr`과 `str` 사이에 다른 태스크가 끼어들어 같은 횟수를 고치면 한쪽의 변경이 사라집니다. 늘린 횟수가 사라지면 아직 쓰는 프레임을 반납하고, 줄인 횟수가 사라지면 다 쓴 프레임이 풀로 돌아오지 않습니다. RTOS를 얹어도 컴파일러와 함께 온 라이브러리는 그대로이므로 저절로 해결되지 않습니다.

이런 툴체인에서는 첫 번째 방법부터 검토합니다. 두 번째 방법은 `Snapshot`을 복사하거나 놓는 곳을 하나만 빠뜨려도 횟수가 다시 어긋납니다.

- **소유자를 한 태스크로 모읍니다.** 통신과 저장 태스크에는 `const Frame*`만 넘기고, 두 작업의 완료 알림을 모두 받은 태스크가 프레임을 반납합니다. 이때는 `unique_ptr`로 충분합니다.
- **소유자 수를 바꾸는 모든 곳을 같은 임계 구역으로 감쌉니다.** 복사와 해제, 뒤에서 볼 `weak_ptr`의 복사와 `lock()`까지 포함합니다. 마지막 해제라면 삭제자도 그 안에서 실행되므로 삭제자는 짧아야 하고, 임계 구역에서 부를 수 없는 잠금을 잡으면 안 됩니다.

원자적으로 세는 환경에서도 같은 포인터 변수에 한쪽이 대입하는 동안 다른 쪽이 읽거나, 같은 프레임을 동시에 고치면 별도 동기화가 필요합니다. `const Frame`으로 넘겨도 생산자가 다른 경로로 원본을 덮어쓰면 안 됩니다.

## 늦게 도착한 미리보기 요청은 건너뛰기

화면에 마지막 프레임을 확대해 보여 주는 기능이 생겼습니다. 전송과 기록이 끝나 버퍼를 반납한 뒤라면 미리보기를 건너뛰어도 됩니다. 화면 때문에 다음 촬영에 쓸 버퍼가 모자라서는 안 됩니다.

이때 화면에는 `std::weak_ptr`을 남깁니다. `weak_ptr`은 프레임이 사라지는 것을 막지 않습니다. 화면을 그릴 때 [`lock()`](https://eel.is/c++draft/util.smartptr.weak.obs)을 호출하면 아직 살아 있는지 확인하는 일과 잠시 소유권을 얻는 일이 한 번에 일어납니다. 이 보장도 [참조 횟수를 원자적으로 고치는 라이브러리](#참조-횟수가-원자적인지-먼저-확인하기)에서만 여러 태스크 사이에 성립합니다.

```cpp
void preview(std::weak_ptr<const Frame> last) {
    if (auto pin = last.lock()) {
        display(first_sample(*pin));
    }
}
```

- `lock()`이 먼저 성공하면 전송과 기록이 끝나도 `pin`이 블록을 벗어날 때까지 프레임이 남습니다. 이때는 화면을 그리는 태스크가 마지막 소유자가 될 수도 있습니다.
- 마지막 소유자가 먼저 사라지면 `lock()`이 빈 포인터를 돌려주므로 화면을 갱신하지 않습니다.

`expired()`의 결과만 보고 전에 저장한 주소를 쓰면, 검사와 사용 사이에 마지막 소유자가 사라질 수 있습니다. 반대로 반드시 표시해야 하는 프레임을 `weak_ptr`로만 보관하면 표시를 놓칠 수 있습니다. 작업을 건너뛰어도 된다는 조건이 중요합니다.

### 객체가 사라져도 남는 메모리

프레임을 소유한 곳이 하나도 없어도 `last.lock()`을 호출할 수 있습니다. 객체를 다 정리하고도 `weak_ptr`이 남아 있는 동안에는 만료 여부를 판단할 제어 블록이 남아 있기 때문입니다.

[Part 1-01의 호스트 측정](/blog/embedded/embedded-cpp/part1-01-cpp-vs-c#5-stdshared_ptr로-모든-소유권-표현)에서 `std::shared_ptr<int>(new int(1))`은 `operator new`를 두 번, `std::make_shared<int>(1)`은 한 번 호출했습니다. [표준 초안의 생성 규칙](https://eel.is/c++draft/util.smartptr.shared.create)은 한 번에 할당하는 구현을 권장합니다. 실제 할당 횟수는 구현과 할당자에 달려 있습니다.

풀에서 꺼낸 프레임도 이 할당을 피하지 못합니다. `PooledFrame`을 `Snapshot`으로 옮기면 프레임은 풀에 그대로 있지만 제어 블록은 새로 만듭니다. 앞의 코드를 Arm GNU Toolchain 14.2.Rel1로 Cortex-M4용으로 컴파일하니 이 변환에서 `operator new`로 20 B를 요청했습니다. **힙을 쓰지 않으려고 풀을 만들었다면 제어 블록이 들어갈 자리도 정해야 합니다.** [할당자까지 받는 `shared_ptr` 생성자](https://eel.is/c++draft/util.smartptr.shared.const)가 그 자리를 지정합니다. 객체도 함께 만든다면 `std::allocate_shared`를 씁니다.

```cpp
template<typename Allocator>
Snapshot share(PooledFrame frame, const Allocator& blocks) {
    if (!frame) return {};
    const ReturnFrame give_back = frame.get_deleter();
    return Snapshot(frame.release(), give_back, blocks);
}
```

`release()`는 주소를 돌려주면서 `frame`을 비웁니다. 여기에 `get()`을 쓰면 `frame`도 소유자로 남아, 함수를 벗어날 때 공유 중인 슬롯을 먼저 반납하고 나중에 한 번 더 반납합니다. 첫 줄의 검사도 필요합니다. 빈 포인터로 만든 `shared_ptr`도 삭제자를 기억했다가 `give(nullptr)`을 부르기 때문입니다.

제어 블록용 고정 슬롯 두 개를 둔 할당자를 넘겨 호스트에서 실행했습니다. `Snapshot` 두 개가 모두 사라졌을 때 프레임 슬롯은 정확히 한 번 반납됐고, `operator new`는 한 번도 불리지 않았습니다.

`Frame`처럼 큰 배열을 객체 안에 넣고 제어 블록과 객체를 한 번에 할당하면, `weak_ptr`이 남아 있는 동안 **배열이 차지하던 공간까지** 반환이 늦어질 수 있습니다. 반면 `share()`로 만든 `Snapshot`은 프레임과 제어 블록이 따로 있습니다. 마지막 소유자가 사라지면 삭제자가 슬롯을 풀에 돌려주므로, `weak_ptr`이 남아 있어도 슬롯은 다음 촬영에 쓸 수 있습니다. 앞의 실행에서도 `weak_ptr`을 남긴 채 같은 슬롯을 다시 빌릴 수 있었고, 제어 블록만 `weak_ptr`이 사라질 때까지 남았습니다. 그래서 제어 블록 슬롯은 프레임 수보다 넉넉히 잡습니다. 미리보기 때문에 버퍼가 부족하다면 객체의 소멸과 저장 공간의 반환 중 어느 쪽이 늦었는지 구별합니다.

### 서로를 계속 살려 두는 경우

다음 두 구조체는 서로를 소유합니다.

```cpp
struct Preview;
struct Camera { std::shared_ptr<Preview> preview; };
struct Preview { std::shared_ptr<Camera> camera; };  // Bad: keeps the camera alive
```

카메라가 미리보기 작업을 소유하고 그 작업이 다시 카메라를 `shared_ptr`로 보관하면, 외부에서 둘을 모두 놓아도 각 객체에는 소유자가 하나씩 남습니다. 이때 작업이 이미 사라진 카메라를 건너뛰어도 된다면 `Preview::camera`를 `std::weak_ptr<Camera>`로 바꿉니다. 아래의 두 호스트 컴파일러로 객체 두 개가 서로를 소유하게 만든 시험에서 블록을 벗어난 뒤에도 2개가 남았습니다. 한쪽을 `weak_ptr`로 바꾸자 0개가 남았습니다.

## 포인터 크기와 객체 수명을 따로 확인하기

포인터 배열의 공간을 잡을 때는 `sizeof`가 쓸모 있습니다. 호스트 열은 2026-11-16에 macOS arm64에서 Homebrew Clang 23.1.5(libc++)와 g++-16(libstdc++)으로 확인한 값입니다. Cortex-M4 열은 Arm GNU Toolchain 14.2.Rel1로 컴파일해 얻었습니다. 표준이 보장하는 고정 크기는 아닙니다.

| 변수 하나 | 64비트 호스트 | Cortex-M4 |
| --- | ---: | ---: |
| `std::unique_ptr<int>` | 8 B | 4 B |
| `std::shared_ptr<int>` | 16 B | 8 B |
| `std::weak_ptr<int>` | 16 B | 8 B |

가령 Cortex-M4에서 같은 프레임을 가리키는 공유 포인터 16개를 배열로 만들면 포인터 배열만 16 × 8 = 128 B입니다. 한 소유자에게서 복사한 포인터들이므로 제어 블록과 프레임 본체는 한 벌씩 더 듭니다. 각각 다른 프레임을 가리키는 16개도 포인터 배열은 128 B지만 본체와 제어 블록은 16벌이 필요합니다. 단독 소유 쪽도 풀 주소를 기억하는 삭제자를 넣으면 [Part 2-02의 크기 표](/blog/embedded/embedded-cpp/part2-02-raii-patterns#함수-포인터-deleter--runtime-비용-발생)처럼 포인터 하나보다 커질 수 있습니다.

### 마지막 소유자가 사라지는 줄 찾기

아래 독립 파일은 두 가지를 셉니다. 전반부에서는 소유권을 옮겨도 `CountDelete`가 한 번만 불리는지, 후반부에서는 `owner.reset()` 뒤에 누가 객체를 살려 두는지 봅니다.

```cpp title="smart-pointers.cpp"
#include <cassert>
#include <memory>
struct Resource {
    static inline int live = 0;
    Resource() { ++live; }
    ~Resource() { --live; }
};
struct CountDelete {
    int* released;
    void operator()(Resource* p) const noexcept { ++*released; delete p; }
};
int main() {
    int released = 0;
    {
        std::unique_ptr<Resource, CountDelete> first(new Resource, {&released});
#ifdef COPY_OWNER
        auto copy = first;
#endif
        auto second = std::move(first);
        assert(!first && second && Resource::live == 1);
        second.reset();
        assert(Resource::live == 0 && released == 1);
    }
    assert(released == 1);
    std::weak_ptr<Resource> observer;
    {
        auto owner = std::make_shared<Resource>();
        observer = owner;
        auto pin = observer.lock();
        owner.reset();
        assert(pin && !observer.expired() && Resource::live == 1);
    }
    assert(observer.expired() && Resource::live == 0);
}
```

다음 명령은 C++17과 주소·정의되지 않은 동작 검사기를 켭니다. 마지막 명령은 복사를 시도하는 줄을 일부러 켜서 컴파일 오류를 확인합니다.

```bash
clang++ -std=c++17 -Wall -Wextra -fsanitize=address,undefined smart-pointers.cpp -o smart-pointers
./smart-pointers
clang++ -std=c++17 -DCOPY_OWNER -fsyntax-only smart-pointers.cpp
```

같은 명령을 `g++-16`으로도 실행했습니다. 두 컴파일러로 만든 프로그램 모두 출력 없이 종료 코드 0으로 끝났습니다. `COPY_OWNER`를 켰을 때는 두 컴파일러 모두 `unique_ptr`의 복사 생성자가 삭제되어 있다는 오류를 냈습니다. 실물 보드에서의 실행 시간이나 참조 횟수 갱신 비용은 측정하지 않았습니다.

특히 두 번째 블록의 `owner.reset()` 뒤를 봅니다. `pin`이 아직 소유자라서 `Resource::live`는 1입니다. 닫는 중괄호에서 `pin`도 사라지면 0이 되고, 바깥의 `observer`는 만료된 상태만 관찰합니다. 이 차이가 미리보기 태스크까지 마지막 해제를 맡을 수 있는 이유입니다.

## 포인터가 필요 없는 선택 기능

로거처럼 한 객체에 딸린 선택 기능을 켜고 끌 때는 `std::optional<Logger>`도 후보입니다. 꺼져 있을 때도 멤버 안에 `Logger`가 들어갈 자리가 있습니다. 반면 `unique_ptr<Logger>` 멤버에는 포인터와 삭제자만 두고 켤 때 따로 저장 공간을 구합니다. `optional`을 선택해도 `Logger` 생성자 안에서 하는 추가 할당까지 없어지지는 않습니다.

## 정리

소유권을 넘겨야 한다면 `std::unique_ptr`에서 시작합니다. 끝나는 순서를 미리 알 수 없는 소유자가 둘 이상일 때만 `std::shared_ptr`로 바꿉니다. 센서 예제의 선택을 함수가 할 일로 정리하면 다음과 같습니다.

| 함수가 할 일 | 받을 타입 | 호출 뒤의 책임 |
| --- | --- | --- |
| 첫 샘플을 즉시 복사합니다 | `const Frame&` | 호출자가 계속 소유합니다. |
| 프레임을 혼자 넘겨받습니다 | `std::unique_ptr<Frame>` 또는 `PooledFrame` | 받은 쪽이 정해진 방법으로 반납합니다. |
| 전송과 저장을 독립적으로 끝냅니다 | `std::shared_ptr<const Frame>` | 마지막 소유자가 정리를 맡습니다. 참조 횟수가 원자적인지 먼저 확인합니다. |
| 프레임이 남아 있을 때만 표시합니다 | `std::weak_ptr<const Frame>` | `lock()`에 성공한 동안만 소유합니다. |

## 관련 항목

- [Part 2-01 RAII 기초](/blog/embedded/embedded-cpp/part2-01-raii-basics)는 함수가 중간에 반환해도 지역 객체가 자원을 정리하는 과정을 보여 줍니다.
- [Part 3-03 풀 할당자](/blog/embedded/embedded-cpp/part3-03-pool-allocator)는 빈 슬롯이 없을 때와 같은 슬롯을 다시 쓸 때의 동작을 다룹니다.
- [Practical RTOS Internals의 큐와 메시지 패싱](/blog/embedded/rtos/practical-internals/part1-09-queues)은 큐가 포인터 값만 복사할 때 남는 책임을 설명합니다.
- [C++ Core Guidelines의 R.20~R.24와 R.30](https://isocpp.github.io/CppCoreGuidelines/CppCoreGuidelines#S-resource)은 소유권을 나타내는 타입과 함수 인자를 고르는 기준입니다.

## 다음 글

[Part 3-10 소유권 모델](/blog/embedded/embedded-cpp/part3-10-ownership-model)에서는 전송을 맡을 태스크의 큐가 꽉 찬 순간을 봅니다. 프레임을 넘기지 못했을 때 어느 쪽이 풀에 돌려줘야 하는지 코드로 확인합니다.
