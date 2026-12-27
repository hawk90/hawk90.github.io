---
title: "Intrusive Containers 분석 — 동적 할당 없는 컨테이너 설계"
slug: "embedded/embedded-cpp/part4-01-intrusive-containers"
date: 2026-05-01T09:29:00
description: "응답을 기다리는 요청을 보낸 순서와 마감 순서, 두 목록에 함께 넣습니다. 연결 정보를 객체 안에 두어 할당과 검색 없이 빼는 법, 같은 객체를 두 번 넣거나 먼저 없앴을 때 목록이 망가지는 모습을 봅니다."
series: "Embedded C++ for Real Systems"
seriesOrder: 29
tags: [cpp, embedded, intrusive, linked-list, container, no-alloc]
type: tech
topics: ["embedded"]
---

## 한 줄 요약

> **Intrusive container는 "다음은 누구"라는 정보를 객체 안에 둡니다.** 목록에 넣을 때 할당이 없고, 객체만 알면 찾지 않고 뺄 수 있습니다. 대신 객체가 목록보다 먼저 사라지지 않게 하는 일은 내 몫입니다.

## 어떤 문제를 푸는가

보드가 다른 칩에 요청을 보내고 응답을 기다립니다. 여러 요청이 동시에 떠 있을 수 있습니다. 두 가지가 필요합니다.

- 연결이 다시 붙으면 **보낸 순서대로** 다시 보냅니다.
- 응답이 없으면 **마감이 가까운 것부터** 시간 초과로 처리합니다.

순서가 두 가지이니 목록도 둘입니다. 그리고 응답이 오면 그 요청을 두 목록에서 모두 빼야 합니다.

`std::list<Request*>` 두 개로 만들면 요청 하나를 넣을 때마다 노드를 두 번 할당합니다. 노드는 앞뒤 노드의 주소와 `Request*`를 담으므로 32비트 Arm에서 12바이트씩, 요청마다 24바이트입니다. 넣다가 메모리가 모자라면 한 목록에만 들어간 요청이 생깁니다. 뺄 때는 처음부터 찾거나, 넣을 때 받은 반복자를 요청마다 따로 간직해야 합니다.

그런데 요청 객체는 이미 있습니다. 앞뒤 주소를 노드가 아니라 **요청 객체 안에** 두면 노드가 필요 없습니다. 이런 목록을 intrusive list라고 합니다. 객체의 정의 안으로 목록이 들어온다(intrude)는 뜻입니다.

## 요청 하나가 두 목록에 들어갑니다

![요청 세 개에 보낸 순서 링크와 마감 순서 링크가 하나씩 있다. 보낸 순서 목록은 요청 1, 2, 3을 잇고, 마감 순서 목록은 마감 틱이 20인 요청 2, 50인 요청 1, 500인 요청 3을 잇는다](/images/blog/embedded-cpp/diagrams/part4-01-intrusive-vs-stdlist.svg)

그림은 앞으로 가는 연결만 그렸습니다. 실제 링크는 앞 객체의 주소도 가지고 있어 가운데에서도 바로 빠집니다.

목록과 링크의 코드입니다. `Tag`는 링크가 여러 개일 때 서로 구분하는 이름입니다. `FORGET`과 `NO_CHECK`는 뒤에서 일부러 망가뜨릴 때만 씁니다.

```cpp title="intrusive-list.h"
#pragma once

template <typename T, typename Tag> class List;

template <typename Tag>
class Link {
public:
    Link() = default;
    Link(const Link&) = delete;                    // a copied link would point into the list
    Link& operator=(const Link&) = delete;
#ifndef FORGET
    ~Link() { unlink(); }                          // a dying object leaves its list
#endif
private:
    template <typename, typename> friend class List;
    void unlink() {
        if (!next_) return;
        prev_->next_ = next_;
        next_->prev_ = prev_;
        prev_ = next_ = nullptr;
    }
    Link* prev_ = nullptr;                         // null: not in a list
    Link* next_ = nullptr;
};

template <typename T, typename Tag>
class List {
public:
    List() { head_.prev_ = head_.next_ = &head_; } // empty: the head points to itself
    ~List() { while (T* item = front()) remove(*item); }

    T* front() { return next_of(head_); }
    T* next(T& item) { return next_of(item); }
    bool push_back(T& item) { return insert(head_, item); }
    bool insert_before(T& pos, T& item) { return insert(pos, item); }
    static bool remove(T& item) {                  // false: it was not in a list
        Link<Tag>& link = item;
        if (!link.next_) return false;
        link.unlink();
        return true;
    }
private:
    T* next_of(Link<Tag>& link) {
        return link.next_ == &head_ ? nullptr : static_cast<T*>(link.next_);
    }
    static bool insert(Link<Tag>& pos, Link<Tag>& link) {
#ifndef NO_CHECK
        if (link.next_) return false;              // already in a list with this tag
#endif
        link.prev_ = pos.prev_;
        link.next_ = &pos;
        pos.prev_->next_ = &link;
        pos.prev_ = &link;
        return true;
    }
    Link<Tag> head_;
};
```

목록의 머리 `head_`도 링크이고, 빈 목록에서는 자기 자신을 가리킵니다. 처음과 끝이 모두 머리에 이어진 원 모양이라, 맨 앞이나 맨 뒤를 뺄 때도 특별한 처리가 필요 없습니다.

요청은 링크를 두 개 상속합니다.

```cpp title="request.h"
#pragma once
#include <cstdint>
#include "intrusive-list.h"

struct ByOrder;                                    // tags: only the names are used
struct ByDeadline;

struct Request : Link<ByOrder>, Link<ByDeadline> {
    explicit Request(int number) : id(number) {}
    int id;
    std::uint32_t deadline = 0;                    // tick count
};

class Pending {
public:
    bool add(Request& r, std::uint32_t deadline) {
        if (!order_.push_back(r)) return false;    // still waiting for an earlier reply
        r.deadline = deadline;
        Request* pos = timers_.front();
        while (pos && static_cast<std::int32_t>(pos->deadline - deadline) <= 0) pos = timers_.next(*pos);
        return pos ? timers_.insert_before(*pos, r) : timers_.push_back(r);
    }
    bool finish(Request& r) {                      // false: somebody else finished it
        if (!order_.remove(r)) return false;
        timers_.remove(r);
        return true;
    }
    Request* oldest() { return order_.front(); }
    Request* expired(std::uint32_t now) {
        Request* r = timers_.front();
        return r && static_cast<std::int32_t>(now - r->deadline) >= 0 ? r : nullptr;
    }
    List<Request, ByOrder> order_;                 // public here so that main.cpp can print them
    List<Request, ByDeadline> timers_;
};
```

마감을 비교할 때 두 시각을 빼서 부호를 보는 이유는 틱 카운터가 한 바퀴 돌아 0으로 돌아가도 순서가 맞아야 하기 때문입니다. 비교하는 두 시각이 2<sup>31</sup> 틱보다 가까울 때만 맞습니다. `id`로 요청을 찾는 표는 생략했습니다. 응답에 적힌 번호로 `Request` 배열의 칸을 바로 고르면 됩니다.

```cpp title="main.cpp"
#include <cstdio>
#include "request.h"

void show(Pending& p) {
    std::printf("order:");
    for (Request* r = p.order_.front(); r; r = p.order_.next(*r)) std::printf(" %d", r->id);
    std::printf("  timers:");
    for (Request* r = p.timers_.front(); r; r = p.timers_.next(*r)) std::printf(" %d", r->id);
    std::printf("\n");
}

Request read_temp{1}, set_fan{2}, read_log{3};
Pending pending;

int main() {
    pending.add(read_temp, 50);
    pending.add(set_fan, 20);
    pending.add(read_log, 500);
    show(pending);
    std::printf("add again: %d\n", pending.add(set_fan, 90));
    pending.finish(read_temp);                     // the reply for request 1 came
    show(pending);
    while (Request* r = pending.expired(30)) {     // tick 30
        std::printf("timeout %d\n", r->id);
        pending.finish(*r);
    }
    show(pending);
}
```

```text
$ g++-16 -std=c++17 -Wall -Wextra main.cpp -o main && ./main
order: 1 2 3  timers: 2 1 3
add again: 0
order: 2 3  timers: 2 3
timeout 2
order: 3  timers: 3
```

요청 1의 응답이 왔을 때 `finish()`는 아무것도 찾지 않았습니다. 앞 객체와 뒤 객체를 서로 이어 주고 자기 링크를 비웠을 뿐입니다. 가운데 줄의 `add again: 0`은 아직 기다리는 요청을 다시 넣으려다 거절된 결과입니다.

찾지 않아도 되는 것은 **뺄 때**입니다. 마감 순서로 넣을 때는 자리를 찾아 앞에서부터 훑으므로, 기다리는 요청이 많을수록 `add()`가 오래 걸립니다.

### 얼마나 드는가

위 코드를 Cortex-M4용으로 빌드해 크기를 봤습니다. 도구는 Arm GNU Toolchain 14.2.Rel1, 옵션은 `-Os -std=c++17 -fno-exceptions -fno-rtti`입니다.

| 요청 하나에 드는 RAM | 바이트 |
| --- | ---: |
| 링크 하나(앞, 뒤 주소) | 8 |
| `Request` 전체(링크 둘 + `id` + `deadline`) | 24 |
| `std::list<Request*>` 노드 두 개(비교용, 할당기의 관리 정보 제외) | 24 |

링크가 16바이트이니 노드 방식보다 8바이트 적습니다. 더 큰 차이는 **넣기가 메모리 부족으로 실패하지 않는다**는 것입니다. 링크의 자리는 요청 객체를 만들 때 이미 잡혔습니다. 대신 목록에 들어가지 않은 요청도 링크만큼의 RAM을 늘 씁니다.

오브젝트 파일에 할당 함수는 없었지만 `__aeabi_atexit`이 남았습니다. 소멸자가 있는 전역 객체를 프로그램이 끝날 때 정리하려고 등록하는 함수입니다. 끝나지 않는 펌웨어에서 이 등록을 다루는 방법은 [Part 1-02](/blog/embedded/embedded-cpp/part1-02-compiler-flags#-fno-use-cxa-atexit--등록-방식-변경)에 있습니다.

## 링크에서 객체로 돌아가기

목록이 아는 것은 `Link<ByDeadline>*`뿐인데 필요한 것은 `Request*`입니다. C++ 상속을 쓰면 `static_cast<Request*>(link)`가 이 일을 합니다. 두 번째 링크는 객체 시작에서 8바이트 뒤에 있으니 컴파일러가 8을 뺍니다. 목록에 `Request`의 링크만 들어온다는 약속은 `List<Request, ByDeadline>`의 `push_back(Request&)`가 지킵니다.

C에는 상속이 없어 Linux 커널은 `list_head`를 멤버로 두고 매크로로 뺍니다.

```c
/* Linux v6.12, include/linux/container_of.h (type check left out) */
#define container_of(ptr, type, member) ({                              \
        void *__mptr = (void *)(ptr);                                   \
        ((type *)(__mptr - offsetof(type, member))); })
```

`offsetof`는 구조체 시작에서 멤버까지의 거리입니다. 같은 뺄셈이지만 C++에서는 표준 배치가 아닌 클래스에 `offsetof`를 쓰는 것이 [구현에 따라 지원 여부가 달라지므로](https://eel.is/c++draft/support.types.layout), 위의 상속 방식이 안전합니다.

FreeRTOS도 같은 구조입니다. 태스크를 나타내는 TCB(Task Control Block) 안에 `xStateListItem`과 `xEventListItem`이 [나란히 있습니다](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/tasks.c#L386-L387). 큐를 기다리는 태스크는 시간 초과를 위한 목록과 그 큐의 대기 목록에 함께 들어갑니다. 이 글의 요청과 같은 상황입니다. FreeRTOS는 뺄셈 대신 항목마다 주인의 주소 `pvOwner`와 들어 있는 목록의 주소 `pxContainer`를 [저장합니다](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/include/list.h#L144-L153). RAM을 더 쓰는 대신 어느 목록에 있는지도 알 수 있습니다.

## 목록이 망가지는 세 가지 길

할당을 없앤 대가는 규칙입니다. 규칙을 어기면 어떻게 보이는지 직접 만들어 봅니다.

```cpp title="traps.cpp"
#include <cstdio>
#include <cstdlib>
#include "intrusive-list.h"

struct Tag;
struct Item : Link<Tag> { explicit Item(int n) : id(n) {} int id; };
using Items = List<Item, Tag>;

void show(const char* name, Items& list) {
    std::printf("%s:", name);
    int steps = 0;
    for (Item* i = list.front(); i && steps < 6; i = list.next(*i), ++steps) std::printf(" %d", i->id);
    std::printf(steps == 6 ? " ... never ends\n" : "\n");
}

int main() {
#if defined(TWICE)
    Item a{1}, b{2}, c{3};
    Items list;
    list.push_back(a); list.push_back(b); list.push_back(c);
    bool again = list.push_back(a);                // a is already at the front
    std::printf("second push: %d\n", again);
    show("list", list);
    std::fflush(stdout);
    std::_Exit(0);                                 // without the check even ~List() never ends
#elif defined(SCOPE)
    Items list;
    Item a{1};
    list.push_back(a);
    { Item b{2}; list.push_back(b); show("inside", list); }
    show("after", list);
#elif defined(LOOP)
    Item a{1}, b{2}, c{3}, d{4};
    Items list;
    list.push_back(a); list.push_back(b); list.push_back(c); list.push_back(d);
    for (Item* i = list.front(); i;) {             // remove everything from 2 up
        Item* next = list.next(*i);                // Good: read before remove() clears the link
        if (i->id >= 2) list.remove(*i);
#ifdef LATE
        next = list.next(*i);                      // Bad: the link is already empty
#endif
        i = next;
    }
    show("left", list);
#endif
#ifdef COPY
    Item x{1}; Item y = x;
#endif
}
```

### 1. 이미 들어 있는 객체를 또 넣기

`NO_CHECK`로 검사를 빼고 1, 2, 3이 든 목록에 1을 다시 넣었습니다.

```text
$ g++-16 -std=c++17 -DTWICE -DNO_CHECK traps.cpp -o twice && ./twice
second push: 1
list: 1
```

2와 3이 사라졌습니다. 1의 "다음"이 목록의 끝으로 바뀌어서, 앞에서 따라가면 1 다음이 바로 끝입니다. 링크는 하나인데 자리를 두 곳 가지려 했기 때문입니다. **넣은 객체가 목록에서 저절로 없어지면 두 번 넣기를 먼저 의심합니다.** 검사를 켜면 `second push: 0`과 `list: 1 2 3`이 나옵니다. 같은 태그를 쓰는 다른 목록에 넣을 때도 똑같이 거절됩니다. 정말 두 목록에 있어야 한다면 태그를 하나 더 만듭니다.

### 2. 목록보다 먼저 사라지는 객체

안쪽 블록의 지역 변수 `b`를 목록에 넣고 블록을 나왔습니다. `FORGET`은 링크의 소멸자를 뺀 것입니다.

```text
$ g++-16 -std=c++17 -g -fsanitize=address -DSCOPE -DFORGET traps.cpp -o scope && ./scope
==774==ERROR: AddressSanitizer: stack-use-after-scope on address 0x00016d3ae040
READ of size 4 at 0x00016d3ae040 thread T0
    #0 0x000102a50a0c in show(char const*, List<Item, Tag>&) traps.cpp:12
```

목록은 이미 없는 `b`를 읽었습니다. 보드에는 이런 검사기가 없으니 그 자리에 다른 변수가 들어올 때까지 멀쩡해 보이다가 엉뚱한 주소를 따라갑니다. 소멸자를 되살리면 `after: 1`이 나옵니다. `b`가 사라지면서 스스로 빠졌습니다.

이 소멸자가 모든 경우를 막지는 못합니다. 풀에 메모리만 돌려주고 소멸자를 부르지 않으면 링크가 그대로 남습니다. 다른 태스크가 목록을 훑는 중에 객체가 사라지는 것도 막지 못합니다. 그래서 요청처럼 오래 쓰는 객체는 전역이나 풀에 두고, `finish()`를 부른 뒤에만 다시 쓰는 것이 기본입니다.

### 3. 빼면서 다음으로 넘어가기

2 이상을 모두 빼는 반복문입니다. `LATE`는 뺀 **다음에** 다음 객체를 묻습니다.

```text
$ g++-16 -std=c++17 -DLOOP -DLATE traps.cpp -o loop && ./loop
left: 1 3 4
$ g++-16 -std=c++17 -DLOOP traps.cpp -o loop && ./loop
left: 1
```

2를 빼면서 링크를 비웠으니 "다음"을 물어도 답이 없고, 반복문은 오류 없이 끝납니다. 빼기 전에 다음 객체를 적어 둡니다. Linux의 `list_for_each_entry_safe`가 이 순서를 대신해 주는 매크로입니다. 이름의 `safe`는 **지금 보는 객체를 빼도 된다**는 뜻일 뿐, 적어 둔 다음 객체까지 다른 코드가 빼거나 인터럽트가 끼어드는 것은 막지 못합니다.

## 인터럽트와 함께 쓸 때

객체 하나를 넣으려면 주소 네 개를 고칩니다. 두 개를 고쳤을 때 인터럽트가 들어와 같은 목록에서 무언가를 빼면 앞쪽 연결과 뒤쪽 연결이 서로 달라집니다. 이 글의 `Pending`은 목록 두 개를 함께 고치므로 `add()`와 `finish()`, `expired()`부터 `finish()`까지를 각각 **한 번에** 보호해야 합니다.

- 태스크끼리만 쓰면 mutex로 감쌉니다.
- ISR도 쓰면 그동안 해당 인터럽트를 막습니다. `add()`가 목록을 훑는 만큼 인터럽트가 늦어지니, ISR은 요청 번호만 큐에 넣고 목록은 태스크 하나가 고치는 편이 낫습니다([Part 4-04](/blog/embedded/embedded-cpp/part4-04-lock-free-container#임베디드--isr과-태스크-잇기)).

시간 초과를 보는 태스크와 응답을 받는 태스크가 다르면 한 요청을 둘이 처리할 수도 있습니다. 그래서 **목록에서 뺀 쪽만 처리합니다.** 찾기와 빼기는 한 번 잠근 안에서 하고, 오래 걸리는 처리는 잠금을 푼 뒤에 합니다.

```cpp title="race.cpp"
#include <cstdio>
#include <mutex>
#include "request.h"

Pending pending;
std::mutex lock;

void on_timer(std::uint32_t now) {                 // timer task
    Request* late;
    {
        std::lock_guard<std::mutex> guard(lock);
        late = pending.expired(now);
        if (late) pending.finish(*late);           // found and removed under one lock
    }
    if (late) std::printf("request %d timed out\n", late->id);
}

void on_reply(Request& r) {                        // receive task
    bool mine;
    {
        std::lock_guard<std::mutex> guard(lock);
        mine = pending.finish(r);
    }
    std::printf("request %d %s\n", r.id, mine ? "answered" : "reply too late, dropped");
}

int main() {
    Request a{1}, b{2};
    pending.add(a, 20);
    pending.add(b, 20);
    on_timer(20);                                  // request 1: the timer comes first
    on_reply(a);
    on_reply(b);                                   // request 2: the reply comes first
    on_timer(20);
}
```

```text
$ g++-16 -std=c++17 -Wall -Wextra race.cpp -o race && ./race
request 1 timed out
request 1 reply too late, dropped
request 2 answered
```

두 순서 모두 요청마다 한 번만 처리됩니다. RTOS에서는 `std::mutex` 자리에 그 RTOS의 mutex를 씁니다. 처리가 끝나기 전에 같은 `Request` 객체로 새 요청을 보내지 않습니다. 늦게 온 응답이 새 요청의 응답으로 보일 수 있기 때문입니다. 객체를 곧바로 다시 써야 한다면 보낼 때마다 바뀌는 번호를 요청과 응답에 넣어 비교합니다.

## 라이브러리를 쓴다면

직접 만든 목록은 원리를 보는 데 좋지만, 제품에는 시험된 라이브러리가 낫습니다. 같은 실수를 두 라이브러리에 넣어 봤습니다.

| 실수 | Boost.Intrusive 1.87.0 | ETL 20.49.0 |
| --- | --- | --- |
| 같은 객체를 두 번 넣음 | `assert`로 멈춤 | 오류 설정이 없으면 조용히 무시. `DEBUG` 빌드에서는 `assert`로 멈춤 |
| 들어 있는 객체가 먼저 사라짐 | `assert`로 멈춤. `auto_unlink` 링크와 `constant_time_size<false>` 목록으로 바꾸면 스스로 빠짐 | 검사 없음. 주소 검사기(`-fsanitize=address`)로 빌드하면 `stack-use-after-scope` 보고 |
| 들어 있는 객체를 복사 | 새 객체는 목록에 없음 | 링크 주소까지 복사되어 `is_linked()`가 참 |

Boost의 검사는 `BOOST_ASSERT`라서 `NDEBUG`로 빌드하면 사라집니다. 그 상태로 1, 2, 3이 든 목록에 같은 객체를 다시 넣어 봤습니다. 처음이나 가운데 객체를 넣으면 앞의 함정 1처럼 그 뒤가 사라졌고, **마지막 객체를 넣으면 목록을 훑는 반복문이 끝나지 않았습니다.** 마지막 객체의 "다음"이 자기 자신이 되기 때문입니다. ETL도 `ETL_NO_CHECKS`를 켜면 마찬가지였습니다. 설정마다 무엇이 달라지는지는 [Part 4-02](/blog/embedded/embedded-cpp/part4-02-etl-library)에서 다룹니다. ETL의 링크를 쓰는 클래스는 복사를 직접 막습니다.

### 두 목록을 Boost로 옮기기

앞의 `Request`를 Boost의 링크(hook)로 바꾼 모습입니다. `bi`는 `boost::intrusive`의 줄임 이름입니다. 태그로 링크를 나누는 방법은 같고, 목록의 타입에 어느 링크를 쓸지 적습니다.

```cpp title="boost-request.h"
#pragma once
#include <boost/intrusive/list.hpp>
#include <cstdint>
namespace bi = boost::intrusive;

struct ByOrder;
struct ByDeadline;
using OrderHook = bi::list_base_hook<bi::tag<ByOrder>>;
using TimerHook = bi::list_base_hook<bi::tag<ByDeadline>>;

struct Request : OrderHook, TimerHook {
    int id = 0;
    std::uint32_t deadline = 0;
};

using OrderList = bi::list<Request, bi::base_hook<OrderHook>>;
using TimerList = bi::list<Request, bi::base_hook<TimerHook>>;

inline bool finish(OrderList& order, TimerList& timers, Request& r) {
    if (!r.OrderHook::is_linked()) return false;
    order.erase(order.iterator_to(r));             // no search
    timers.erase(timers.iterator_to(r));
    return true;
}
```

`iterator_to()`는 객체에서 반복자를 바로 만듭니다. 목록에 들어 있는 객체에만 쓸 수 있어 `is_linked()`를 먼저 봅니다. 이 함수도 앞의 잠금 안에서 부릅니다.

### 풀에서 꺼낸 이벤트를 Boost 목록에 넣기

요청 수가 실행 중에 바뀐다면 객체는 풀에서 꺼내고 순서는 목록이 맡습니다. `ObjectPool`은 [Part 3-03](/blog/embedded/embedded-cpp/part3-03-pool-allocator)의 풀입니다.

```cpp
struct Event : public bi::list_base_hook<> {
    int type;
    uint32_t data;
    Event(int kind, uint32_t value) noexcept : type(kind), data(value) {}
};

ObjectPool<Event, 64> event_pool;
bi::list<Event> event_queue;

void post_event(int type, uint32_t data) {
    auto* e = event_pool.construct(type, data);
    if (e) {
        event_queue.push_back(*e);
    }
}

void process_events() {
    while (!event_queue.empty()) {
        auto& e = event_queue.front();
        event_queue.pop_front();               // leave the list first
        handle_event(e);                       // must not throw
        event_pool.destroy(&e);                // then give the slot back
    }
}
```

순서가 중요합니다. 목록에서 빼고, 쓰고, 풀에 돌려줍니다. `event_queue.clear()`만 부르면 목록은 비지만 이벤트는 풀로 돌아가지 않습니다. 목록은 객체를 소유하지 않기 때문입니다. 이 예에서는 풀이 가득 차면 이벤트를 조용히 버리니, 실제 코드에서는 버린 수를 세어 둡니다.

Boost에는 정렬된 트리(`bi::set`)와 해시(`bi::unordered_set`)도 있습니다. 기다리는 요청이 많아 마감 순서로 넣는 시간이 문제라면 트리가 후보입니다. 비교에 쓰는 값은 들어 있는 동안 바꾸지 않습니다. 해시는 버킷 배열을 직접 마련해 넘겨야 합니다.

## 무엇을 고를까

| 상황 | 고를 것 |
| --- | --- |
| 많아야 열 개 남짓이고 자주 훑지 않음 | 배열과 사용 중 표시. 링크도 규칙도 필요 없음 |
| 값을 넣고 순서대로 꺼내기만 함 | 고정 크기 큐나 링 버퍼 |
| 이미 있는 객체를 가운데에서 자주 뺌 | intrusive list |
| 객체 하나가 여러 목록에 함께 들어감 | 태그를 나눈 intrusive list |
| 객체의 정의를 고칠 수 없음 | 포인터를 담는 고정 용량 컨테이너(`etl::list<Request*, N>` 등) |
| 목록이 원소를 소유하고 복사해야 함 | [ETL](/blog/embedded/embedded-cpp/part4-02-etl-library)의 고정 용량 컨테이너 |

첫 줄을 먼저 확인합니다. 요청이 여덟 개라면 배열을 처음부터 끝까지 봐도 여덟 번입니다. 목록 두 개를 맞춰 두는 코드보다 틀릴 곳이 적습니다.

## 정리

- 연결 정보를 객체 안에 두면 넣을 때 할당이 없고, 객체만 알면 찾지 않고 뺍니다.
- 링크 하나는 목록 하나에만 들어갑니다. 두 목록에 넣으려면 링크도 둘입니다.
- 객체가 목록에서 저절로 사라지면 두 번 넣기를, 반복이 일찍 끝나면 뺀 뒤에 다음을 묻는 코드를, 엉뚱한 값이 나오면 먼저 사라진 객체를 의심합니다.
- 넣을 때의 검사는 두 번 넣기를, 링크의 소멸자는 먼저 사라지는 객체를 막습니다. 여러 곳에서 동시에 고치는 것은 막지 못하므로 mutex나 인터럽트 차단이 따로 필요합니다.
- 라이브러리의 검사는 빌드 설정에 따라 사라집니다. 제품 설정에서 같은 객체를 두 번 넣어 보고 결과를 확인합니다.

## 참고 자료

- Linux v6.12: [`list.h`](https://github.com/torvalds/linux/blob/v6.12/include/linux/list.h), [`container_of.h`](https://github.com/torvalds/linux/blob/v6.12/include/linux/container_of.h)
- FreeRTOS V11.2.0: [`list.c`의 `uxListRemove()`](https://github.com/FreeRTOS/FreeRTOS-Kernel/blob/V11.2.0/list.c#L217-L221) — 항목이 들어 있는 목록을 스스로 아는 구조
- Boost.Intrusive 1.87.0: [safe hook](https://www.boost.org/doc/libs/1_87_0/doc/html/intrusive/safe_hook.html) — 넣을 때와 사라질 때의 검사, [auto-unlink hook](https://www.boost.org/doc/libs/1_87_0/doc/html/intrusive/auto_unlink_hooks.html) — 스스로 빠지는 링크와 여러 스레드에서의 한계
- ETL 20.49.0: [`intrusive_links.h`](https://github.com/ETLCPP/etl/blob/20.49.0/include/etl/intrusive_links.h), [`intrusive_list.h`](https://github.com/ETLCPP/etl/blob/20.49.0/include/etl/intrusive_list.h)

## 관련 항목

- [Part 2-08: CRTP 패턴 분석](/blog/embedded/embedded-cpp/part2-08-static-polymorphism) — 기반 클래스에서 `static_cast`로 실제 객체를 찾는 같은 방법
- [Part 3-01: 동적 할당 없이](/blog/embedded/embedded-cpp/part3-01-no-dynamic-alloc) — 펌웨어에서 누가 할당하는지 찾기
- [Part 3-10: Ownership 모델](/blog/embedded/embedded-cpp/part3-10-ownership-model) — 목록이 빌린 객체를 누가 돌려주는지 정하기

## 다음 글

[Part 4-02: ETL 라이브러리](/blog/embedded/embedded-cpp/part4-02-etl-library) — 원소를 객체 안에 직접 담는 고정 용량 컨테이너를 봅니다. 용량을 넘는 `push_back`이 설정마다 어떻게 되는지 실행해 봅니다.
