---
title: "임베디드 State Machine 패턴 — Variant·Visitor·Table-driven 비교"
slug: "embedded/embedded-cpp/part4-06-state-machine"
date: 2026-05-01T09:34:00
description: "음성 재생기에 상태 하나를 넣다가 전이 하나를 빠뜨리면, 정지를 눌러도 소리가 납니다. switch, 표, std::variant, etl::fsm으로 같은 재생기를 만들고 전이를 지워 가며 어느 방식이 빌드에서 알려 주는지, Cortex-M4에서 얼마나 드는지 비교합니다."
series: "Embedded C++ for Real Systems"
seriesOrder: 34
tags: [cpp, embedded, state-machine, fsm, variant, etl, type-safe]
type: tech
topics: ["embedded"]
---

## 한 줄 요약

> **상태 머신은 빠뜨린 전이를 스스로 알려 주지 않습니다. 알려 주게 만들려면 "나머지는 무시"라는 길을 없애야 합니다.** `default` 없는 `switch`, 짝을 모두 검사하는 표, 받아 주는 템플릿이 없는 `std::variant`에서는 전이 하나를 지우면 빌드가 그 이름을 댑니다. `switch`에 `default`를, `variant`에 "현재 상태 유지" 템플릿을 넣거나 표에서 검사를 빼면 다시 조용해집니다. 상태 넷짜리 재생기를 `-Os`로 빌드하니 빈 `step()`보다 늘어난 플래시가 `switch` 116바이트, `variant` 172바이트, 검사하는 표 254바이트, `etl::fsm` 1,830바이트였습니다.

## 어떤 문제를 푸는가

안내 음성을 틀어 주는 기기가 있습니다. 처음에는 상태가 셋이었습니다. 멈춤(`Stopped`), 재생 중(`Playing`), 잠시 멈춤(`Paused`)입니다. 음성 파일을 SD 카드로 옮기면서 읽는 동안 기다리는 상태 `Buffering`과, 다 읽었다는 이벤트 `Ready`를 넣었습니다.

![재생기의 상태 네 개와 전이. Play로 Stopped에서 Buffering으로, Ready로 Playing으로 가고, Pause와 Resume이 Playing과 Paused를 오간다. Playing과 Paused에서는 Stop으로 Stopped에 돌아온다. 새로 넣은 Buffering에서 Stopped로 가는 Stop 화살표는 빨간 점선이다](/images/blog/embedded-cpp/diagrams/part4-06-state-machine.svg)

이벤트마다 함수를 하나씩 둔 코드입니다. 그림의 화살표 가운데 빨간 점선 하나가 이 코드에 없습니다.

```cpp title="ifs.cpp"
#include "player.h"

static State state = State::Stopped;
static uint32_t paused_at;

static void on_play()   { if (state == State::Stopped) { start_read(); state = State::Buffering; } }
static void on_ready()  { if (state == State::Buffering) { start_output(0); state = State::Playing; } }
static void on_pause()  { if (state == State::Playing) { paused_at = stop_output(); state = State::Paused; } }
static void on_resume() { if (state == State::Paused) { start_output(paused_at); state = State::Playing; } }
static void on_stop() {
    if (state == State::Playing) { stop_output(); state = State::Stopped; }
    else if (state == State::Paused) { state = State::Stopped; }
}

State step(Event event) {
    switch (event) {
        case Event::Play:   on_play();   break;
        case Event::Pause:  on_pause();  break;
        case Event::Resume: on_resume(); break;
        case Event::Stop:   on_stop();   break;
        case Event::Ready:  on_ready();  break;
    }
    return state;
}
```

카드가 느린 날, 사용자가 재생을 눌렀다가 곧바로 정지를 누릅니다.

```text
$ ./run.sh none ifs.cpp player.cpp
Play   -> Buffering  reading
Stop   -> Buffering  reading
Ready  -> Playing    -        speaker ON
```

정지를 눌렀는데 잠시 뒤 소리가 납니다. `on_stop()`에 `Buffering`이 없기 때문입니다. 상태를 넣은 사람은 `on_play()`와 `on_ready()`를 고쳤지만, `on_stop()`도 고쳐야 한다는 것은 아무도 알려 주지 않았습니다. `-Wall -Wextra`로 빌드해도 경고가 없습니다.

상태가 4개, 이벤트가 5개면 답해야 할 짝은 20개입니다. 그 가운데 상태가 바뀌는 것은 7개뿐이고 나머지 13개는 "무시"입니다. 무시하기로 **정한** 칸과 **잊은** 칸이 코드에서 똑같이 보이는 것이 문제입니다.

![상태 네 개와 이벤트 다섯 개로 된 20칸 표. 전이가 적힌 칸 여섯, 무시라고 적힌 칸 열셋이 있고, Buffering에서 Stop을 받는 칸 하나만 정하지 않음으로 남아 있다](/images/blog/embedded-cpp/diagrams/part4-06-pairs.svg)

이 글의 질문은 이것입니다. **어떤 방식으로 써야 빈칸이 빌드에서 드러나고, 그 값은 얼마인가.** 같은 재생기를 `switch`, 표, `std::variant`, `etl::fsm`으로 만들고, 전이를 하나씩 지우면서 컴파일러가 무슨 말을 하는지 봅니다. 결과부터 보려면 [네 가지 실수를 넣습니다](#네-가지-실수를-넣습니다)와 [무엇을 고를까](#무엇을-고를까)로 건너가도 됩니다.

상태를 `bool` 여러 개로 나타내는 코드는 비교에서 뺐습니다. `playing`과 `paused`가 함께 참이 되는, 있을 수 없는 상태까지 담을 수 있기 때문입니다. 아래 방식은 모두 상태를 값 하나로 둡니다.

## 실험 준비

준비물은 [Part 1-03의 실험 준비](/blog/embedded/embedded-cpp/part1-03-runtime-requirements#실험-준비)와 같습니다. Arm GNU Toolchain 14.2.Rel1(GCC 14.2.1)로 빌드하고 QEMU 11.2.0의 Cortex-M4 보드 모델에서 실행합니다. 그 글의 `board.h`, `board.cpp`, `port.cpp`, `run.sh`와 [Part 1-07](/blog/embedded/embedded-cpp/part1-07-linker-scripts#링커-스크립트-예시--sram과-ccm을-분리하기)의 `memory.ld`를 새 폴더에 두고, 이 글의 파일도 같은 곳에 둡니다. ETL은 [20.49.0](https://github.com/ETLCPP/etl/releases/tag/20.49.0)을 받아 압축을 풀고, 그 안의 `include`가 `etl/include`가 되게 놓습니다.

모든 방식이 같은 헤더를 쓰고 `step()` 하나만 다르게 만듭니다. `step()`은 이벤트를 받아 할 일을 하고 새 상태를 돌려줍니다.

```cpp title="player.h"
#pragma once
#include "board.h"

enum class State : uint8_t { Stopped, Buffering, Playing, Paused };
enum class Event : uint8_t { Play, Pause, Resume, Stop, Ready };
constexpr int kStates = int(State::Paused) + 1;      // the last state and the last event
constexpr int kEvents = int(Event::Ready) + 1;

State step(Event event);              // each version of the machine defines this

extern "C" {                          // the hardware side, faked in player.cpp
void start_read();                    // SD card: fill the first buffer
void stop_read();
void start_output(uint32_t from);     // speaker on
uint32_t stop_output();               // speaker off, returns the position
}
```

SD 카드와 스피커는 변수로 대신합니다. 이 글이 확인할 것은 **어떤 순서로 무엇을 켜고 끄는가**입니다.

<details>
<summary><code>player.cpp</code> — 가짜 하드웨어와, 재생·정지·읽기 완료를 차례로 보내는 <code>main()</code></summary>

```cpp title="player.cpp"
#include "player.h"

static bool reading, speaker;
extern "C" {
void start_read() { reading = true; }
void stop_read() { reading = false; }
void start_output(uint32_t) { reading = false; speaker = true; }
uint32_t stop_output() { speaker = false; return 480; }
}

int main() {                          // the user changes their mind while the card is slow
    static const char* const events[] = {"Play  ", "Pause ", "Resume", "Stop  ", "Ready "};
    static const char* const states[] = {"Stopped  ", "Buffering", "Playing  ", "Paused   "};
    static const Event script[] = {Event::Play, Event::Stop, Event::Ready};
    for (Event event : script) {
        const State now = step(event);
        put(events[int(event)]); put(" -> "); put(states[int(now)]);
        put(reading ? "  reading" : "  -      "); put(speaker ? "  speaker ON\n" : "\n");
    }
    return 0;
}
```

</details>

아래에서 실행 결과를 실을 때는 `run.sh`가 찍는 크기 두 줄과 `exit=0`, 링커의 반복 경고를 뺐습니다.

## `switch` — `default`를 쓰지 않습니다

바깥 `switch`는 상태를, 안쪽 `switch`는 이벤트를 고릅니다. 무시할 이벤트도 이름을 적습니다.

```cpp title="switch.cpp"
#include "player.h"

static State state = State::Stopped;
static uint32_t paused_at;

State step(Event event) {
    switch (state) {
        case State::Stopped:
            switch (event) {
                case Event::Play:   start_read(); state = State::Buffering; break;
                case Event::Pause: case Event::Resume: case Event::Stop: case Event::Ready: break;
            }
            break;
        case State::Buffering:
            switch (event) {
                case Event::Ready:  start_output(0); state = State::Playing; break;
                case Event::Stop:   stop_read(); state = State::Stopped; break;
                case Event::Play: case Event::Pause: case Event::Resume: break;
            }
            break;
        case State::Playing:
            switch (event) {
                case Event::Pause:  paused_at = stop_output(); state = State::Paused; break;
                case Event::Stop:   stop_output(); state = State::Stopped; break;
                case Event::Play: case Event::Resume: case Event::Ready: break;
            }
            break;
        case State::Paused:
            switch (event) {
                case Event::Resume: start_output(paused_at); state = State::Playing; break;
                case Event::Stop:   state = State::Stopped; break;
                case Event::Play: case Event::Pause: case Event::Ready: break;
            }
            break;
    }
    return state;
}
```

이제 `Buffering`의 `case Event::Stop:` 줄을 지우고 `./run.sh nano switch.cpp player.cpp -Wall`로 빌드합니다. `run.sh`에는 경고 옵션이 없어서 `-Wall`을 붙여야 합니다. 다음에는 그 줄을 되돌리고 `Buffering` 묶음을 통째로 지웁니다.

```text
switch.cpp:15:20: warning: enumeration value 'Stop' not handled in switch [-Wswitch]
switch.cpp:7:12: warning: enumeration value 'Buffering' not handled in switch [-Wswitch]
```

`-Wall`에 든 `-Wswitch`가 빠진 이름을 댑니다. 경고는 지나치기 쉬우니 빌드에 `-Werror=switch`를 넣어 오류로 바꿉니다.

이 경고에는 조건이 있습니다. GCC 매뉴얼은 `default`가 있으면 경고하지 않는다고 적습니다. 실제로 무시하는 줄을 `default: break;`로 바꾸면 같은 실수에 아무 말이 없고, 정지를 눌러도 소리가 납니다. **`default`는 "나머지는 이렇게 한다"는 뜻이라, 잊은 것까지 정한 것으로 만듭니다.** 이미 `default`가 많은 코드라면 `-Wswitch-enum`을 켜 볼 수 있습니다. `default`가 있어도 빠진 이름을 모두 알려 줍니다. 대신 일부러 줄여 쓴 곳까지 나옵니다. 이 파일을 `default`로 줄인 판에서는 13건이었습니다.

그러면 메모리가 깨져 상태가 7 같은 값이 되면 어떻게 될까요. 어느 `case`에도 맞지 않아 `switch`를 지나칩니다. 그 처리는 `default`가 아니라 `switch` **뒤**에 둡니다. 위 코드는 바깥 `case`가 `break`로 끝나 정상 경로도 `switch` 뒤에 닿습니다. 바깥 `case` 끝의 `break;` 네 개를 `return state;`로 바꾸면 `switch` 뒤에 닿는 것은 잘못된 값뿐입니다. 그 자리에서 로그를 남기고 `Stopped`로 돌리거나 재시작합니다.

## 표 — 줄을 찾는 코드는 빈칸을 모릅니다

전이를 표에 적으면 그림의 화살표와 표의 줄이 하나씩 맞아 검토하기 쉽습니다. 마지막 칸은 전이할 때 부를 함수입니다.

```cpp title="rows.h"
#pragma once
#include "player.h"

static uint32_t paused_at;
static void begin()  { start_output(0); }
static void pause()  { paused_at = stop_output(); }
static void resume() { start_output(paused_at); }
static void finish() { stop_output(); }

using S = State;
using E = Event;
struct Row { State from; Event event; State to; void (*action)(); };
constexpr Row rows[] = {
    {S::Stopped,   E::Play,   S::Buffering, start_read},
    {S::Buffering, E::Ready,  S::Playing,   begin},
    {S::Buffering, E::Stop,   S::Stopped,   stop_read},
    {S::Playing,   E::Pause,  S::Paused,    pause},
    {S::Playing,   E::Stop,   S::Stopped,   finish},
    {S::Paused,    E::Resume, S::Playing,   resume},
    {S::Paused,    E::Stop,   S::Stopped,   nullptr},
};
```

```cpp title="table.cpp"
#include "rows.h"

static State state = State::Stopped;

State step(Event event) {
    for (const Row& r : rows) {
        if (r.from == state && r.event == event) {
            if (r.action) r.action();
            state = r.to;
            break;
        }
    }
    return state;                     // no row: the event is ignored
}
```

`Buffering`과 `Stop`이 적힌 줄을 지워 봅니다. 경고가 없고, 실행하면 도입부와 같이 소리가 납니다. 이 코드에서 줄이 없다는 것은 "무시"입니다. 표로 옮긴 것만으로는 나아지지 않습니다.

칸마다 자리가 있는 2차원 배열은 더 나쁩니다. 초기값을 적지 않은 원소는 0으로 채워지고, 이 재생기에서 0은 `Stopped`입니다. `Buffering` 줄의 마지막 칸인 `Ready`를 빼고 `Play`, `Ready`를 보냈습니다.

```text
Play   -> Buffering  reading
Ready  -> Stopped    reading
```

읽기는 켜진 채 상태만 `Stopped`가 됐습니다. 무시도 아니고 엉뚱한 전이입니다. 이 배열의 칸은 다음 상태와 부를 함수, 두 값으로 되어 있습니다. 다른 칸을 모두 채우고 마지막 칸 하나만 빼면 `-Wall -Wextra`에서도 경고가 없습니다.

### 무시도 표에 적고, 짝을 모두 셉니다

빈칸을 드러내려면 무시하기로 정한 짝도 적어야 합니다. 그리고 20개 짝이 저마다 정확히 한 번 나오는지 컴파일러에게 세게 합니다.

```cpp title="checked.cpp"
#include "rows.h"

struct Pair { State from; Event event; };
constexpr Pair ignored[] = {          // decided: nothing happens here
    {S::Stopped, E::Pause}, {S::Stopped, E::Resume}, {S::Stopped, E::Stop}, {S::Stopped, E::Ready},
    {S::Buffering, E::Play}, {S::Buffering, E::Pause}, {S::Buffering, E::Resume},
    {S::Playing, E::Play}, {S::Playing, E::Resume}, {S::Playing, E::Ready},
    {S::Paused, E::Play}, {S::Paused, E::Pause}, {S::Paused, E::Ready},
};
constexpr int times_listed(State from, Event event) {
    int n = 0;
    for (const Row& r : rows) n += r.from == from && r.event == event;
    for (const Pair& p : ignored) n += p.from == from && p.event == event;
    return n;
}
template <State From, Event On> struct Listed {      // its name appears in the error message
    static_assert(times_listed(From, On) == 1, "list each (state, event) pair exactly once");
};
template <int N, int... I> struct AllPairs : AllPairs<N - 1, N - 1, I...> {};
template <int... I> struct AllPairs<0, I...> : Listed<State(I / kEvents), Event(I % kEvents)>... {};
template struct AllPairs<kStates * kEvents>;

struct Cell { State to; void (*action)(); };
struct Grid { Cell cell[kStates][kEvents]; };
constexpr Grid make_grid() {          // runs in the compiler, the result goes to flash
    Grid g{};
    for (const Pair& p : ignored) g.cell[int(p.from)][int(p.event)] = {p.from, nullptr};
    for (const Row& r : rows) g.cell[int(r.from)][int(r.event)] = {r.to, r.action};
    return g;
}
constexpr Grid grid = make_grid();
static State state = State::Stopped;

State step(Event event) {
    const Cell& c = grid.cell[int(state)][int(event)];
    if (c.action) c.action();
    return state = c.to;
}
```

- **`times_listed()`는** 짝 하나가 두 목록에 몇 번 나오는지 셉니다. `constexpr` 함수라 컴파일 중에 돕니다([Part 2-03](/blog/embedded/embedded-cpp/part2-03-constexpr-basics)).
- **`Listed`는** 그 수가 1이 아니면 빌드를 멈춥니다. 상태와 이벤트를 템플릿 인자로 받는 까닭은 오류 메시지에 이름이 찍히게 하려는 것입니다.
- **`AllPairs`는** 0부터 19까지 번호를 만들어 짝마다 `Listed`를 하나씩 상속합니다. 번호를 이벤트 수로 나눈 몫이 상태, 나머지가 이벤트입니다.
- **`make_grid()`는** 두 목록을 2차원 배열로 폅니다. 줄을 차례로 찾는 대신 칸을 바로 읽습니다. 모든 칸이 채워진다는 것은 위의 검사가 보장합니다.

`rows.h`에서 같은 줄을 지우면 이렇게 멈춥니다.

```text
checked.cpp: In instantiation of 'struct Listed<State::Buffering, Event::Stop>':
checked.cpp:17:42: error: static assertion failed: list each (state, event) pair exactly once
```

같은 짝을 두 번 적어도 멈춥니다. `table.cpp`였다면 먼저 나온 줄이 조용히 이겼을 것입니다.

구멍이 하나 있습니다. 검사하는 범위는 `kStates`와 `kEvents`이고, 이 둘은 마지막 이름으로 계산합니다. `Paused` 뒤에 `Seeking`을 넣고 `kStates`를 고치지 않으면 새 상태는 검사 범위 밖이라 빌드가 조용히 통과합니다. 새 이름은 마지막 것보다 앞에 넣거나, `kStates`를 `enum` 바로 아래에 두어 함께 고칩니다. `switch`에는 이 문제가 없었습니다.

배열은 범위도 검사하지 않습니다. 이벤트가 통신으로 들어온 숫자라면 `Event`로 바꾸기 전에 `kEvents`보다 작은지 봅니다. 상태 값이 깨진 경우도 같습니다. `switch`는 지나치지만 배열은 범위 밖을 읽습니다.

## `std::variant` — 데이터가 상태를 따라다닙니다

앞의 두 방식에는 `paused_at`이라는 변수가 따로 있습니다. `Paused`일 때만 뜻이 있는데, `Stopped`에서 읽어도 막는 것이 없습니다. `std::variant`는 상태마다 타입을 만들고 그 상태의 데이터를 안에 둡니다. 여러 타입 가운데 하나만 담는 상자이고, 어느 것이 들었는지 번호로 기억합니다.

```cpp title="variant.cpp"
#include <variant>
#include "player.h"

struct Stopped {};                    // one type per state, holding the data of that state
struct Buffering {};
struct Playing {};
struct Paused { uint32_t at; };
using Machine = std::variant<Stopped, Buffering, Playing, Paused>;     // same order as State

struct Play {};                       // one type per event
struct Pause {};
struct Resume {};
struct Stop {};
struct Ready {};

static Machine on(Stopped, Play)       { start_read(); return Buffering{}; }
static Machine on(Buffering, Ready)    { start_output(0); return Playing{}; }
static Machine on(Buffering, Stop)     { stop_read(); return Stopped{}; }
static Machine on(Playing, Pause)      { return Paused{stop_output()}; }
static Machine on(Playing, Stop)       { stop_output(); return Stopped{}; }
static Machine on(Paused p, Resume)    { start_output(p.at); return Playing{}; }
static Machine on(Paused, Stop)        { return Stopped{}; }
#ifdef FALLBACK
template <typename S, typename E> static Machine on(S s, E) { return s; }
#else
static Machine on(Stopped s, Pause)    { return s; }                   // decided: nothing happens
static Machine on(Stopped s, Resume)   { return s; }
static Machine on(Stopped s, Stop)     { return s; }
static Machine on(Stopped s, Ready)    { return s; }
static Machine on(Buffering s, Play)   { return s; }
static Machine on(Buffering s, Pause)  { return s; }
static Machine on(Buffering s, Resume) { return s; }
static Machine on(Playing s, Play)     { return s; }
static Machine on(Playing s, Resume)   { return s; }
static Machine on(Playing s, Ready)    { return s; }
static Machine on(Paused s, Play)      { return s; }
static Machine on(Paused s, Pause)     { return s; }
static Machine on(Paused s, Ready)     { return s; }
#endif

static Machine machine;               // starts as the first type, Stopped

template <typename E> static void send(E event) {
    machine = std::visit([event](auto state) { return on(state, event); }, machine);
}
State step(Event event) {
    switch (event) {                  // from the enum in the queue to a type
        case Event::Play:   send(Play{});   break;
        case Event::Pause:  send(Pause{});  break;
        case Event::Resume: send(Resume{}); break;
        case Event::Stop:   send(Stop{});   break;
        case Event::Ready:  send(Ready{});  break;
    }
    return State(machine.index());
}
```

`std::visit`은 상자에 든 것의 타입에 맞춰 람다를 부릅니다. C++에서는 인자의 타입이 다르면 같은 이름의 함수를 여러 개 둘 수 있습니다. 이것을 오버로드(overload)라고 합니다. 람다가 상태와 이벤트를 넘기면 컴파일러가 스무 개의 `on()` 가운데 타입이 맞는 것을 고릅니다.

표준은 상자에 담길 수 있는 **모든** 타입에 대해 이 호출이 맞아야 한다고 정합니다. 지금 무엇이 들었는지와 상관없이 하나라도 안 되면 빌드가 멈춥니다. `on(Buffering, Stop)`을 지웠습니다.

```text
variant.cpp:43:57: error: no matching function for call to 'on(Buffering&, const Stop&)'
```

메시지 전체는 256줄이고, 위의 한 줄이 그 안에 있습니다. `no matching function`으로 찾습니다.

이 방식에도 `default`가 있습니다. `-DFALLBACK`을 켜면 무시하는 함수 13개 대신 아무 짝이나 받는 템플릿 하나를 씁니다. 코드는 짧아지지만, `on(Buffering, Stop)`을 지워도 템플릿이 받아 주어 조용해집니다. `if constexpr`로 나누고 마지막 `else`에서 상태를 그대로 돌려주는 흔한 예제도 같습니다.

데이터 쪽 이득은 따로 있습니다. `p.at`은 `Paused`를 받는 함수에서만 읽을 수 있고, `Paused{}`를 만들 때 위치를 함께 적게 됩니다. 크기는 가장 큰 타입에 번호와 정렬을 더한 값입니다. `Machine`은 8바이트로, 상태와 `paused_at`을 따로 둔 것과 같았습니다. 상태마다 큰 데이터를 두면 한 벌 크기만 차지하는 만큼 이득이 커집니다. 연결마다 버퍼를 든 통신 상태가 그런 예입니다.

`step()`의 반환값은 `machine.index()`를 `State`로 바꾼 것이라, `Machine`에 적은 순서가 `State`와 같아야 합니다. 순서가 어긋나거나 `State`에만 이름을 더해도 컴파일러는 알려 주지 않습니다. 개수는 `static_assert(std::variant_size_v<Machine> == kStates);`로 맞출 수 있지만 순서는 직접 확인합니다. 바깥에 상태를 알릴 일이 없다면 `State`는 필요 없습니다.

## `etl::fsm` — 모르는 이벤트는 실행 중에 압니다

ETL은 표준 라이브러리를 쓰기 어려운 펌웨어용 라이브러리입니다([Part 4-02](/blog/embedded/embedded-cpp/part4-02-etl-library)). `etl::fsm`에서는 상태가 클래스이고, 처리할 이벤트를 템플릿 인자로 적습니다.

```cpp
struct Buffering : etl::fsm_state<Player, Buffering, id(State::Buffering), Ready, Stop> {
    Next on_event(const Ready&) { start_output(0); return id(State::Playing); }
    Next on_event(const Stop&) { stop_read(); return id(State::Stopped); }
    Next on_event_unknown(const etl::imessage&) { return STATE_ID; }
};
```

`Stop`을 목록에 적고 `on_event()`를 만들지 않으면 컴파일 오류입니다. 목록에서도 빠지면 이야기가 다릅니다. 적지 않은 이벤트는 모두 `on_event_unknown()`으로 가고, 이 함수는 상태마다 반드시 있어야 합니다. 위처럼 현재 상태를 돌려주면 빠뜨린 `Stop`이 조용히 사라집니다. **`on_event_unknown()`이 바로 `default`입니다.** 그래서 이 함수에는 `return STATE_ID;`(자기 상태 번호, 곧 '그대로')만 적지 말고, 개발 중에는 멈추거나 로그를 남기게 합니다. 무시하기로 정한 이벤트는 목록에 적고 상태를 그대로 돌려주면 둘이 나뉩니다. `Buffering`이라면 상속 목록을 `Ready, Stop, Play, Pause, Resume`으로 늘리고, `on_event_unknown()`을 다음 네 줄로 바꿉니다.

```cpp
    Next on_event(const Play&) { return STATE_ID; }     // decided: ignored
    Next on_event(const Pause&) { return STATE_ID; }
    Next on_event(const Resume&) { return STATE_ID; }
    Next on_event_unknown(const etl::imessage&) { put("event not listed\n"); return STATE_ID; }
```

아래 접어 둔 전체 코드는 비교를 위해 조용한 형태로 두었습니다. 드러나게 바꿔도 그 줄을 실제로 지나가야 드러나므로, 시험에서 그 짝을 보내야 합니다.

<details>
<summary><code>etl.cpp</code> 전체</summary>

```cpp title="etl.cpp"
#include <etl/fsm.h>
#include "player.h"

struct Play : etl::message<1> {};
struct Pause : etl::message<2> {};
struct Resume : etl::message<3> {};
struct Stop : etl::message<4> {};
struct Ready : etl::message<5> {};
using Next = etl::fsm_state_id_t;
constexpr Next id(State s) { return Next(s); }

struct Player : etl::fsm { Player() : etl::fsm(0) {} uint32_t paused_at = 0; };

struct Stopped : etl::fsm_state<Player, Stopped, id(State::Stopped), Play> {
    Next on_event(const Play&) { start_read(); return id(State::Buffering); }
    Next on_event_unknown(const etl::imessage&) { return STATE_ID; }
};
struct Buffering : etl::fsm_state<Player, Buffering, id(State::Buffering), Ready, Stop> {
    Next on_event(const Ready&) { start_output(0); return id(State::Playing); }
    Next on_event(const Stop&) { stop_read(); return id(State::Stopped); }
    Next on_event_unknown(const etl::imessage&) { return STATE_ID; }
};
struct Playing : etl::fsm_state<Player, Playing, id(State::Playing), Pause, Stop> {
    Next on_event(const Pause&) { get_fsm_context().paused_at = stop_output(); return id(State::Paused); }
    Next on_event(const Stop&) { stop_output(); return id(State::Stopped); }
    Next on_event_unknown(const etl::imessage&) { return STATE_ID; }
};
struct Paused : etl::fsm_state<Player, Paused, id(State::Paused), Resume, Stop> {
    Next on_event(const Resume&) { start_output(get_fsm_context().paused_at); return id(State::Playing); }
    Next on_event(const Stop&) { return id(State::Stopped); }
    Next on_event_unknown(const etl::imessage&) { return STATE_ID; }
};

static etl::fsm_state_pack<Stopped, Buffering, Playing, Paused> states;
static Player player;

State step(Event event) {
    if (!player.is_started()) { player.set_states(states); player.start(); }
    switch (event) {
        case Event::Play:   player.receive(Play{});   break;
        case Event::Pause:  player.receive(Pause{});  break;
        case Event::Resume: player.receive(Resume{}); break;
        case Event::Stop:   player.receive(Stop{});   break;
        case Event::Ready:  player.receive(Ready{});  break;
    }
    return State(player.get_state_id());
}
```

</details>

`etl::fsm_state_pack`은 상태 객체를 한데 모으고, 번호의 순서가 맞는지 컴파일 중에 확인합니다. 포인터 배열을 직접 넘기면 이 확인이 실행 중의 `ETL_ASSERT`로 밀리고, 아무 설정 없는 빌드에서는 `ETL_ASSERT`가 아무 일도 하지 않습니다. 뒤에 나올 `tree.cpp`는 포인터 배열을 쓰므로, 배열의 순서를 `Id`와 직접 맞춰야 합니다.

## 네 가지 실수를 넣습니다

같은 실수를 여덟 가지 코드에 넣고 `-Wall -Wextra`로 빌드했습니다. "경고"와 "오류"는 빠진 상태나 이벤트의 이름이 메시지에 나왔다는 뜻이고, "조용함"은 그 이름이 나오지 않았다는 뜻입니다. 줄 찾기 표에서 새 상태의 줄을 모두 빼면 `begin()`을 쓰지 않는다는 경고가 나오지만, 상태 이름은 없습니다.

| 방식 | 새 상태를 처리하지 않음 | 짝 하나를 빠뜨림 | 새 이벤트를 처리하지 않음 | "무시"로 잘못 정함 |
| --- | --- | --- | --- | --- |
| 이벤트마다 `if` | 조용함 | 조용함 | 조용함 | 조용함 |
| `switch` + `default` | 조용함 | 조용함 | 조용함 | 조용함 |
| **`switch`, `default` 없음** | 경고 | 경고 | 경고 | 조용함 |
| 표, 줄 찾기 | 조용함 | 조용함 | 조용함 | 조용함 |
| **표 + 짝 검사** | 오류 | 오류 | 오류 | 조용함 |
| `variant` + 받아 주는 템플릿 | 조용함 | 조용함 | 조용함 | 조용함 |
| **`variant`, 짝마다 함수** | 오류 | 오류 | 오류 | 조용함 |
| `etl::fsm` | 조용함 | 조용함 | 조용함 | 조용함 |

`switch`, 표, `variant`의 결과를 가른 것은 방식의 이름이 아니라 **나머지를 받아 주는 길이 있느냐**입니다. 새 이벤트 `Underrun`을 넣을 때는 큐의 번호를 타입으로 바꾸는 `switch`까지 고친 상태로 쟀습니다. 고치지 않았다면 `variant`와 ETL에서도 그 `switch`가 먼저 경고합니다.

`variant`의 새 상태는 `Machine`에 타입까지 넣은 상태로 쟀습니다. `enum`에만 넣고 `Machine`에 넣지 않으면 `variant`도 조용합니다. 도입부의 `ifs.cpp`에는 `Buffering`의 `Stop`이 처음부터 없습니다. 그래서 그 줄은 새 이벤트 열만 코드를 고쳤고, 나머지 세 열은 원본을 그대로 빌드했습니다.

마지막 열은 모두 조용합니다. `Buffering`에서 `Stop`을 무시한다고 적으면 빌드는 통과하고 소리가 납니다. 컴파일러가 해 주는 일은 **정하게 만드는 것**까지입니다. 옳게 정했는지는 20칸짜리 표를 놓고 사람이 보고, 짝마다 보내 보는 시험으로 확인합니다.

<details>
<summary><code>matrix.py</code> — 위 표를 다시 만드는 스크립트. 읽지 않고 돌려도 됩니다</summary>

정규식으로 줄을 지우거나 고친 사본을 `matrix/`에 만들고 빌드합니다. 이 글의 소스를 고쳤다면 패턴도 맞춰야 합니다. 맞는 줄이 없으면 실수를 넣지 못한 채 `silent`가 나옵니다.

```python title="matrix.py"
# Eight ways to write the machine, four mistakes: does the compiler name the missing part?
import os, re, shutil, subprocess, sys
ETL = os.path.abspath(sys.argv[1])            # the include directory of ETL 20.49.0
GXX = ["arm-none-eabi-g++", "-mcpu=cortex-m4", "-mthumb", "-std=c++17", "-Os", "-Wall", "-Wextra",
       "-fno-exceptions", "-fno-rtti", "-I" + ETL, "-c", "-o", "way.o"]
DEFAULT = [(r"case Event::\w+: case .*break;", "default: break;"),
           (r"(            break;\n)(    \}\n    return)", r"\1        default: break;\n\2")]
WAYS = {"if per event": ("ifs.cpp", []), "switch + default": ("switch.cpp", DEFAULT),
        "switch": ("switch.cpp", []), "table": ("table.cpp", []), "checked table": ("checked.cpp", []),
        "variant + fallback": ("variant.cpp", [(r"#ifdef FALLBACK", "#if 1")]), "variant": ("variant.cpp", []),
        "etl::fsm": ("etl.cpp", [])}
STATE = [(r"(?s)        case State::Buffering:\n.*?\n            break;\n", ""),              # switch
         (r"\n    \{S::Buffering, E::[^\n]*", ""),                                          # tables
         (r"static Machine on\(Buffering[^\n]*\n", ""),                                       # variant
         (r"(?s)(id\(State::Buffering\)), Ready, Stop> \{.*?(    Next on_event_unk)", r"\1> {\n\2")]
PAIR = [(r" *case Event::Stop: +stop_read[^\n]*\n", ""), (r"\n    \{S::Buffering, E::Stop[^\n]*", ""),
        (r"static Machine on\(Buffering, Stop\)[^\n]*\n", ""),
        (r"Ready, Stop>", "Ready>"), (r"    Next on_event\(const Stop&\) \{ stop_read[^\n]*\n", "")]
EVENT = [(r"Stop, Ready \};", "Stop, Ready, Underrun };"), (r"int\(Event::Ready\)", "int(Event::Underrun)"),
         (r"struct Ready( : etl::message<5>)? \{\};", lambda m: m[0] + "\nstruct Underrun" + (" : etl::message<6>" if m[1] else "") + " {};"),
         (r"\n( *)case Event::Ready:  (on_ready\(\)|send\(Ready\{\}\)|player.receive\(Ready\{\}\));  break;",
          lambda m: m[0] + "\n" + m[1] + "case Event::Underrun: " + ("" if "on_" in m[2] else m[2].replace("Ready", "Underrun") + "; ") + "break;")]
WRONG = PAIR[:1] + [(r"case Event::Play: case Event::Pause: case Event::Resume: break;",       # decided wrongly
          "case Event::Play: case Event::Pause: case Event::Resume: case Event::Stop: break;"),
         PAIR[1], (r"\{S::Buffering, E::Resume\},", "{S::Buffering, E::Resume}, {S::Buffering, E::Stop},"),
         (r"on\(Buffering, Stop\)     \{[^\n]*", "on(Buffering s, Stop)   { return s; }")] + PAIR[3:]
MISTAKES = {"state": (STATE, "Buffering"), "pair": (PAIR, "Stop"), "event": (EVENT, "Underrun"),
            "wrong": (WRONG, "Stop"), "none": ([], "")}
FILES = ["player.h", "rows.h", "board.h"]
os.makedirs("matrix", exist_ok=True)
print(f"{'':20}" + "".join(f"{m:9}" for m in MISTAKES))
for way, (source, change) in WAYS.items():
    row = ""
    for edits, word in MISTAKES.values():
        for name in FILES + [source]:
            text = open(name).read()
            for pattern, new in (change if name == source else []) + edits:
                text = re.sub(pattern, new, text)
            open(f"matrix/{name}", "w").write(text)
        out = subprocess.run(GXX + [source], cwd="matrix", capture_output=True, text=True,
                             env={**os.environ, "LC_ALL": "C"})
        named = word and re.search(rf"\b{word}\b", out.stderr)
        row += f"{'error' if out.returncode else 'warning' if named else 'silent':9}"
    print(f"{way:20}{row}")
```

```text
$ python3 matrix.py etl/include
                    state    pair     event    wrong    none
if per event        silent   silent   silent   silent   silent
switch + default    silent   silent   silent   silent   silent
switch              warning  warning  warning  silent   silent
table               silent   silent   silent   silent   silent
checked table       error    error    error    silent   silent
variant + fallback  silent   silent   silent   silent   silent
variant             error    error    error    silent   silent
etl::fsm            silent   silent   silent   silent   silent
```

</details>

## 비용은 얼마인가

무시하는 짝까지 20칸을 모두 지나는 이벤트 24개를 보내고 쟀습니다. 플래시와 RAM은 아무 일도 하지 않는 `step()`과의 차이이고, 명령 수는 카드와 스피커 함수를 뺀 `step()`의 몫입니다.

| 방식, `-Os` | 플래시 | RAM | 스택 | 이벤트당 명령 |
| --- | ---: | ---: | ---: | ---: |
| 이벤트마다 `if` | 96 B | 8 B | 8 B | 12 |
| `switch` | 116 B | 8 B | 16 B | 14 |
| 표, 줄 찾기 | 146 B | 8 B | 24 B | 52 |
| 표 + 짝 검사 | 254 B | 8 B | 32 B | 17 |
| `variant` | 172 B | 8 B | 24 B | 16 |
| `etl::fsm` | 1,830 B | 236 B | 64 B | 81 |

- **짝을 빠짐없이 적는 값은 0입니다.** 무시하는 함수 13개를 둔 `variant`와 템플릿 하나로 줄인 `variant`는 플래시와 명령 수가 같았습니다. 짝 검사도 컴파일 중에 끝납니다. 254바이트 가운데 160바이트는 20칸짜리 배열(칸마다 8바이트)입니다.
- **줄을 찾는 표는 줄이 늘수록 느려집니다.** 맞는 줄이 없으면 끝까지 봅니다. 배열은 칸을 바로 읽어 줄 수와 무관합니다.
- **`variant`는 `-Og`에서 커집니다.** `./cost.sh -Og`로 재니 플래시 796바이트, 이벤트당 40명령이었습니다. `switch`는 144바이트, 14명령으로 거의 그대로입니다. 디버그 빌드의 플래시가 빠듯하면 먼저 재 봅니다.
- **`etl::fsm`의 1,830바이트는 상태가 넷일 때의 값입니다.** 메시지와 상태마다 가상 함수 표가 있고, 전역 객체의 생성자와 소멸자 등록도 들어갑니다. 가상 소멸자가 `operator delete`를 가리켜 newlib의 `free()`까지 링크됩니다. 빈 `operator delete`로 바꿔 링크하니 플래시 280바이트, RAM 88바이트가 줄었습니다. 이미 `free()`를 쓰는 펌웨어라면 이만큼은 새로 들지 않습니다. 상태가 늘 때 얼마나 커지는지는 재지 않았습니다.

명령 수는 QEMU가 센 개수이지 실제 칩의 사이클이 아닙니다. 보드에서 걸리는 시간은 재지 않았습니다. 버튼처럼 이벤트가 드문 기기라면 명령 수십 개의 차이보다 플래시와 실수를 막는 힘을 먼저 봅니다. 바이트마다 `step()`을 부르는 파서라면 명령 수가 중요해집니다.

<details>
<summary><code>cost_main.cpp</code>, <code>none.cpp</code>, <code>count.py</code>, <code>cost.sh</code> — 크기, 스택, 명령 수</summary>

```cpp title="cost_main.cpp"
#include "player.h"
extern "C" {
void start_read() {}
void stop_read() {}
void start_output(uint32_t) {}
uint32_t stop_output() { return 480; }
__attribute__((noinline)) void measure() { __asm__ volatile(""); }     // count from here
}
int main() {
    using E = Event;
    static const E walk[] = {         // visits all 20 pairs; 11 of the 24 steps change the state
        E::Pause, E::Resume, E::Stop, E::Ready, E::Play,      // Stopped
        E::Play, E::Pause, E::Resume, E::Stop,                // Buffering
        E::Play, E::Ready,
        E::Play, E::Resume, E::Ready, E::Pause,               // Playing
        E::Play, E::Pause, E::Ready, E::Resume,               // Paused
        E::Pause, E::Stop, E::Play, E::Ready, E::Stop};
    step(E::Pause);                   // the ETL version starts its machine here
    uint32_t* top;
    __asm__ volatile("mov %0, sp" : "=r"(top));
    for (int i = 1; i <= 256; ++i) top[-i] = 0xa5a5a5a5;               // paint the free stack
    measure();
    State last{};
    for (E event : walk) last = step(event);
    int used = 256;
    while (used && reinterpret_cast<volatile uint32_t*>(top)[-used] == 0xa5a5a5a5) --used;
    put_num("stack=", uint32_t(used) * 4);
    return int(last);
}
```

```cpp title="none.cpp"
#include "player.h"
State step(Event) { return State::Stopped; }
```

```python title="count.py"
import re, sys
skip = {"main", "start_read", "stop_read", "start_output", "stop_output"}
n, on = 0, False                      # instructions executed by the machine itself
for line in open(sys.argv[1], errors="replace"):
    m = re.match(r"Trace .*\] ?(\S*)$", line)
    if not m: continue
    if m[1] == "measure": on = True
    elif m[1] == "put_num": break
    elif on and m[1] not in skip: n += 1
print(n)
```

```bash title="cost.sh"
#!/bin/bash
# usage: ./cost.sh -Os     flash and RAM beyond an empty step(), stack, instructions for 24 steps
F=(-mcpu=cortex-m4 -mthumb -std=c++17 "$1" -ffunction-sections -fdata-sections
   -fno-exceptions -fno-rtti -Ietl/include)
L=(-T memory.ld -nostartfiles --specs=nano.specs --specs=nosys.specs
   -Wl,--gc-sections,--defsym=end=_end,--no-warn-rwx-segments,--no-warnings
   -Wl,-u,start_read,-u,stop_read,-u,start_output,-u,stop_output)
for way in none ifs switch table checked variant etl; do
  arm-none-eabi-g++ "${F[@]}" board.cpp port.cpp cost_main.cpp $way.cpp "${L[@]}" \
    -o cost.elf 2>link.log || { cat link.log; exit 1; }
  read -r text data bss _ < <(arm-none-eabi-size cost.elf | tail -1)
  [ $way = none ] && { flash=$((text + data)); ram=$((data + bss)); }
  rm -f exec.log
  stack=$(qemu-system-arm -M netduinoplus2 -nographic -semihosting-config enable=on,target=native \
    -accel tcg,one-insn-per-tb=on -d exec,nochain -D exec.log -kernel cost.elf 2>&1)
  printf '%-8s flash=%-5d ram=%-4d %-9s executed=%s\n' $way $((text + data - flash)) \
    $((data + bss - ram)) "$stack" "$(python3 count.py exec.log)"
done
```

```text
$ ./cost.sh -Os
none     flash=0     ram=0    stack=0   executed=48
ifs      flash=96    ram=8    stack=8   executed=292
switch   flash=116   ram=8    stack=16  executed=344
table    flash=146   ram=8    stack=24  executed=1241
checked  flash=254   ram=8    stack=32  executed=412
variant  flash=172   ram=8    stack=24  executed=385
etl      flash=1830  ram=236  stack=64  executed=1943
```

</details>

## 공통 답은 부모 상태에 둡니다

`Stop`에 대한 답은 `Buffering`, `Playing`, `Paused`에서 모두 같습니다. 하던 일을 정리하고 `Stopped`로 갑니다. 같은 답을 세 번 적으니 하나를 빠뜨릴 수 있었습니다. 계층 상태 머신(HSM, Hierarchical State Machine)은 세 상태를 부모로 묶고 답을 부모에 한 번 적습니다. 자식이 모르는 이벤트는 부모에게 넘어갑니다.

![Buffering, Playing, Paused를 품은 부모 상태 Active. Stop 화살표는 자식마다 있지 않고 Active에서 Stopped로 하나만 나간다](/images/blog/embedded-cpp/diagrams/part4-06-hsm-hierarchy.svg)

`etl::hfsm`으로 만들면 이렇습니다. `Buffering`에는 `Stop`이 없습니다. 읽기를 켜는 일은 상태에 **들어올 때** 불리는 `on_enter_state()`로, 끄는 일은 **떠날 때** 불리는 `on_exit_state()`로 옮겼습니다. `No_State_Change`는 상태를 바꾸지 않는다는 뜻의 반환값입니다.

```cpp
struct Active : etl::fsm_state<Player, Active, kActive, Stop> {        // parent of the other three
    Next on_event(const Stop&) { return kStopped; }
    Next on_event_unknown(const etl::imessage&) { return No_State_Change; }
};
struct Buffering : etl::fsm_state<Player, Buffering, kBuffering, Ready> {      // no Stop here
    Next on_enter_state() { start_read(); return No_State_Change; }
    void on_exit_state() { stop_read(); }
    Next on_event(const Ready&) { return kPlaying; }
    Next on_event_unknown(const etl::imessage&) { return No_State_Change; }
};
```

```text
$ ./run.sh nano tree.cpp player.cpp -Ietl/include
Play   -> Buffering  reading
Stop   -> Stopped    -
Ready  -> Stopped    -
```

<details>
<summary><code>tree.cpp</code> 전체</summary>

```cpp title="tree.cpp"
#include <etl/hfsm.h>
#include "player.h"

struct Play : etl::message<1> {};
struct Pause : etl::message<2> {};
struct Resume : etl::message<3> {};
struct Stop : etl::message<4> {};
struct Ready : etl::message<5> {};
using Next = etl::fsm_state_id_t;
enum Id : Next { kStopped, kBuffering, kPlaying, kPaused, kActive };   // the first four match State

struct Player : etl::hfsm { Player() : etl::hfsm(0) {} uint32_t at = 0; };

struct Stopped : etl::fsm_state<Player, Stopped, kStopped, Play> {
    Next on_event(const Play&) { get_fsm_context().at = 0; return kBuffering; }
    Next on_event_unknown(const etl::imessage&) { return STATE_ID; }
};
struct Active : etl::fsm_state<Player, Active, kActive, Stop> {        // parent of the other three
    Next on_event(const Stop&) { return kStopped; }
    Next on_event_unknown(const etl::imessage&) { return No_State_Change; }
};
struct Buffering : etl::fsm_state<Player, Buffering, kBuffering, Ready> {      // no Stop here
    Next on_enter_state() { start_read(); return No_State_Change; }
    void on_exit_state() { stop_read(); }
    Next on_event(const Ready&) { return kPlaying; }
    Next on_event_unknown(const etl::imessage&) { return No_State_Change; }
};
struct Playing : etl::fsm_state<Player, Playing, kPlaying, Pause> {
    Next on_enter_state() { start_output(get_fsm_context().at); return No_State_Change; }
    void on_exit_state() { get_fsm_context().at = stop_output(); }
    Next on_event(const Pause&) { return kPaused; }
    Next on_event_unknown(const etl::imessage&) { return No_State_Change; }
};
struct Paused : etl::fsm_state<Player, Paused, kPaused, Resume> {
    Next on_event(const Resume&) { return kPlaying; }
    Next on_event_unknown(const etl::imessage&) { return No_State_Change; }
};

static Stopped stopped;
static Active active;
static Buffering buffering;
static Playing playing;
static Paused paused;
static etl::ifsm_state* states[] = {&stopped, &buffering, &playing, &paused, &active};
static etl::ifsm_state* children[] = {&buffering, &playing, &paused};
static Player player;

State step(Event event) {
    if (!player.is_started()) {
        active.set_child_states(children, 3);
        player.set_states(states, 5);
        player.start();
    }
    switch (event) {
        case Event::Play:   player.receive(Play{});   break;
        case Event::Pause:  player.receive(Pause{});  break;
        case Event::Resume: player.receive(Resume{}); break;
        case Event::Stop:   player.receive(Stop{});   break;
        case Event::Ready:  player.receive(Ready{});  break;
    }
    return State(player.get_state_id());
}
```

</details>

앞의 방식이 빈칸을 **드러낸다면**, 계층은 빈칸에 쓸 만한 **기본값을 줍니다.** 새 자식을 넣고 아무것도 적지 않아도 `Stop`은 듣습니다. 대신 부모의 답이 새 자식에게 맞지 않아도 역시 조용합니다. 여러 상태가 같은 이벤트에 같은 답을 할 때 쓰고, 공통 답이 없다면 평평한 상태 머신으로 충분합니다. 이 파일의 플래시와 명령 수는 따로 비교하지 않았습니다.

`switch`로도 흉내 낼 수 있습니다. `Stop`처럼 답이 같은 이벤트를 상태 `switch`보다 먼저 처리하고, 정리는 떠나는 상태에 따라 하는 함수 하나로 모읍니다.

## 자주 하는 실수

### 할 일 안에서 다시 `step()`을 부릅니다

카드에 이미 데이터가 있어 `start_read()`가 곧바로 `step(Event::Ready)`를 불렀다고 합시다. 그때 상태는 아직 `Stopped`입니다. `Ready`는 무시되고, 돌아온 바깥 `step()`이 상태를 `Buffering`으로 바꿉니다. `Ready`는 다시 오지 않으므로 재생기는 거기서 멈춥니다. 표, `variant`, `etl::fsm`까지 다섯 가지로 돌려도 결과가 같았습니다. ETL에는 이런 재진입을 잡는 검사가 있지만 `ETL_ASSERT`라서, 설정을 켜야 동작합니다. 할 일 안에서는 `step()`을 부르지 말고 **이벤트를 큐에 넣습니다.**

### 인터럽트와 메인 루프가 함께 `step()`을 부릅니다

`Ready`는 보통 인터럽트에서 생깁니다. 핸들러가 `step()`을 직접 부르면, 메인 루프가 상태를 읽고 바꾸는 사이에 끼어들 수 있습니다. 핸들러는 큐에 넣기만 하고 `step()`은 한 곳에서만 부릅니다. 

핸들러만 넣고 메인 루프만 꺼내는 큐는 [Part 4-04](/blog/embedded/embedded-cpp/part4-04-lock-free-container)에 있습니다. 넣는 쪽이 하나여야 하는 큐이므로, 할 일 함수가 넣는 이벤트에는 메인 루프 전용 큐를 따로 둡니다. RTOS의 큐는 [RTOS 1-09](/blog/embedded/rtos/practical-internals/part1-09-queues)에 있습니다.

### 전이를 여러 곳에서 바꿉니다

`state = …`가 여러 파일에 흩어지면 표도 경고도 소용이 없습니다. `state`를 `static`으로 가두고 `step()`만 바꾸게 합니다. 그러면 기록할 곳도 하나가 됩니다. `player.cpp`의 `main()`처럼 `step()`을 부르는 자리에서 이벤트와 새 상태를 찍으면, 모든 전이가 순서대로 남습니다. 도입부의 출력 세 줄이 그 기록입니다.

## 무엇을 고를까

| 상황 | 선택 | 알아 둘 것 |
| --- | --- | --- |
| 상태마다 데이터가 거의 없음. C 파일과 함께 씀 | **`default` 없는 `switch`** + `-Werror=switch` | 외부에서 들어온 값은 `switch` 뒤에서 처리 |
| 전이를 표로 검토하거나 문서와 맞춰야 함 | 표 + 짝 검사 | `kStates`, `kEvents`를 enum과 함께 고침 |
| 상태마다 다른 데이터가 있음. C++17 | **`variant`**, 받아 주는 템플릿 없이 | 오류 메시지가 김. 디버그 빌드의 크기를 잼 |
| 상태마다 파일을 나누고, 들어올 때와 나갈 때 할 일이 많음 | `etl::fsm` | 모르는 이벤트를 로그나 정지로 드러냄. 상태 넷에서 플래시 1,830 B |
| 여러 상태가 같은 이벤트에 같은 답을 함 | `etl::hfsm` 같은 계층 | 부모의 답이 맞지 않아도 조용함 |

새 코드라면 **`default` 없는 `switch`에서 시작합니다.** 도구를 더할 필요가 없고 이 비교에서 가장 작은 축입니다. 상태별 변수가 늘어 "이 값은 이 상태에서만 쓴다"는 주석이 생기면 `variant`로 옮깁니다.

어느 쪽이든 순서는 같습니다. 상태와 이벤트로 표를 그리고, 칸마다 전이나 "무시"를 적고, 그대로 코드로 옮긴 다음, 일부러 하나를 지워 빌드가 멈추는지 봅니다. 멈추지 않으면 어딘가에 `default`가 있습니다.

## 정리

- 빠뜨린 전이는 "무시"와 똑같이 동작합니다. 무시도 코드에 적어야 둘이 나뉩니다.
- `default`, 줄이 없으면 넘어가는 표, 아무 짝이나 받는 템플릿, `on_event_unknown()`은 같은 구멍입니다.
- `switch`는 `-Werror=switch`로, 표는 `static_assert`로, `variant`는 짝마다 둔 함수로 빈칸을 막습니다. 이 검사의 실행 비용은 없습니다.
- 잘못 정한 "무시"는 어떤 방식도 잡지 못합니다. 표를 검토하고 짝마다 시험합니다.
- `step()`은 한 곳에서만 부르고, 인터럽트와 할 일 함수는 큐에 넣기만 합니다.

## 참고 자료

- GCC 14.2 매뉴얼, [Warning Options](https://gcc.gnu.org/onlinedocs/gcc-14.2.0/gcc/Warning-Options.html#index-Wswitch) — `-Wswitch`, `-Wswitch-enum`, `default`가 경고를 막는 조건
- C++23 초안 N4950: [\[variant.visit\]](https://timsong-cpp.github.io/cppwp/n4950/variant.visit#5) — 모든 타입에 대해 호출이 맞아야 함, [\[dcl.init.aggr\]](https://timsong-cpp.github.io/cppwp/n4950/dcl.init.aggr#5) — 적지 않은 배열 원소의 초기화
- ETL 20.49.0 [`fsm.h`](https://github.com/ETLCPP/etl/blob/20.49.0/include/etl/fsm.h#L789-L816) — 목록에 없는 이벤트가 부모나 `on_event_unknown()`으로 가는 곳, [상태 순서 검사](https://github.com/ETLCPP/etl/blob/20.49.0/include/etl/fsm.h#L462-L476), [`hfsm.h`](https://github.com/ETLCPP/etl/blob/20.49.0/include/etl/hfsm.h) — 들어가고 나오는 함수를 부르는 순서

## 관련 항목

- [Part 3-08: No-RTTI 설계](/blog/embedded/embedded-cpp/part3-08-no-rtti-design) — 상태가 아니라 객체의 종류를 `enum`과 `std::variant`로 나누는 방법
- [Part 4-02: ETL 라이브러리](/blog/embedded/embedded-cpp/part4-02-etl-library) — `ETL_ASSERT`를 켜는 설정
- [Part 4-05: Type-safe Flags](/blog/embedded/embedded-cpp/part4-05-type-safe-flags) — 여럿이 함께 켜지는 값

## 다음 글

[Part 4-07: Compile-time FSM](/blog/embedded/embedded-cpp/part4-07-compile-time-fsm) — 여기서는 짝이 모두 적혔는지 세었습니다. 다음 글은 갈 수 없는 상태나 허용하지 않은 전이까지 컴파일 중에 검사합니다.
