---
title: "Compile-time FSM 구현 — 템플릿으로 상태 전이 검증"
slug: "embedded/embedded-cpp/part4-07-compile-time-fsm"
date: 2026-05-01T09:35:00
description: "상태와 이벤트의 짝을 모두 적었는데도 기기가 오류 상태에서 빠져나오지 못합니다. 전이 표에 '언제나 정지할 수 있다' 같은 규칙을 constexpr와 템플릿으로 걸어 빌드에서 찾고, 규칙이 못 잡는 실수도 확인합니다."
series: "Embedded C++ for Real Systems"
seriesOrder: 35
tags: [cpp, embedded, fsm, constexpr, compile-time, template-meta]
type: tech
topics: ["embedded"]
---

## 한 줄 요약

> **짝을 모두 적었다는 것과 옳게 적었다는 것은 다릅니다.** 옳은지는 컴파일러가 모르므로 규칙을 적어 줘야 합니다. "어느 상태에서든 Stop을 누르면 멈춘다"를 `static_assert`로 한 번 적으면, 나중에 상태를 더해도 빌드할 때마다 모든 상태에서 확인합니다. 검사는 펌웨어에 한 바이트도 남기지 않습니다.

## 어떤 문제를 푸는가

[Part 4-06](/blog/embedded/embedded-cpp/part4-06-state-machine)에서는 안내 음성 재생기를 만들고, 상태와 이벤트의 짝을 하나라도 빠뜨리면 빌드가 멈추게 했습니다. 그런데 그 글에서 비교한 여덟 가지 코드가 모두 놓친 실수가 하나 있습니다. 전이가 있어야 할 칸에 "무시"라고 적으면 아무도 알려 주지 않습니다.

그런 일이 실제로 생기는 과정은 자연스럽습니다. SD 카드가 응답하지 않을 때를 위해 상태 `Failed`와 이벤트 `Fail`을 넣습니다. 짝 검사가 `Failed`에서 받을 이벤트 여섯 개를 모두 정하라고 합니다. 재생도 읽기도 하지 않으니 여섯 개 모두 "무시"로 적습니다. 빌드가 통과합니다.

![재생기의 상태 다섯 개. Stopped, Buffering, Playing, Paused 사이의 전이는 그대로이고, Buffering에서 Fail을 받으면 새 상태 Failed로 간다. Failed에서 Stop을 받아 Stopped로 돌아가는 화살표는 빨간 점선이다](/images/blog/embedded-cpp/diagrams/part4-07-trap-state.svg)

카드가 한 번 응답하지 않으면 재생기는 `Failed`로 가고, 어떤 버튼을 눌러도 거기서 나오지 못합니다. 전원을 껐다 켜야 합니다. 그림의 빨간 점선이 빠진 전이입니다. 칸을 하나씩 보면 틀린 곳이 없습니다. 틀린 것은 **칸이 모여 만든 그림**입니다.

이 글은 전이 표에서 이런 잘못을 빌드 중에 찾습니다. 표가 `constexpr`이면 컴파일러가 표를 읽을 수 있고, 따라서 표에 대한 질문에도 답할 수 있습니다.

## 표와 찾는 함수를 함께 씁니다

4-06의 `rows.h`에 `Failed`로 가는 줄과 나오는 줄을 더했습니다. 새로 넣은 것은 아래쪽의 `find()`와 `next()`입니다. 이 표에서 줄이 없는 짝은 무시하기로 정한 것입니다.

```cpp title="rows.h"
#pragma once
#include "player.h"

inline std::uint32_t paused_at;
inline void begin()  { start_output(0); }
inline void pause()  { paused_at = stop_output(); }
inline void resume() { start_output(paused_at); }
inline void finish() { stop_output(); }

using S = State;
using E = Event;
struct Row { State from; Event event; State to; void (*action)(); };
constexpr Row rows[] = {
    {S::Stopped,   E::Play,   S::Buffering, start_read},
    {S::Buffering, E::Ready,  S::Playing,   begin},
    {S::Buffering, E::Stop,   S::Stopped,   stop_read},
    {S::Buffering, E::Fail,   S::Failed,    stop_read},      // the card did not answer
    {S::Playing,   E::Pause,  S::Paused,    pause},
    {S::Playing,   E::Stop,   S::Stopped,   finish},
    {S::Paused,    E::Resume, S::Playing,   resume},
    {S::Paused,    E::Stop,   S::Stopped,   nullptr},
    {S::Failed,    E::Stop,   S::Stopped,   nullptr},
};

constexpr const Row* find(State from, Event event) {         // used by step() and by the rules
    for (const Row& r : rows)
        if (r.from == from && r.event == event) return &r;
    return nullptr;                                          // ignored
}
constexpr State next(State from, Event event) {
    const Row* r = find(from, event);
    return r ? r->to : from;
}
```

짝 검사는 4-06과 같아 여기에는 싣지 않았습니다. 함께 쓰려면 4-06의 `ignored` 목록에 새로 생긴 짝 여덟 개를 더합니다. 두 검사를 한 파일에 넣어도 빌드됩니다.

```cpp
    {S::Failed, E::Play}, {S::Failed, E::Pause}, {S::Failed, E::Resume},
    {S::Failed, E::Ready}, {S::Failed, E::Fail},
    {S::Stopped, E::Fail}, {S::Playing, E::Fail}, {S::Paused, E::Fail},
```

펌웨어의 `step()`도 이 `find()`를 부릅니다.

```cpp title="step.cpp"
#include "rows.h"
#include "rules.h"

static State state = State::Stopped;

State step(Event event) {
    if (const Row* r = find(state, event)) {
        if (r->action) r->action();
        state = r->to;
    }
    return state;
}
```

**컴파일러가 검사하는 코드와 칩에서 도는 코드가 같은 함수를 써야 합니다.** 검사용 표를 따로 만들면 검사는 통과하는데 펌웨어는 다르게 움직일 수 있습니다. `step()` 말고 다른 곳에서 `state`를 바꾸지 않아야 하는 것도 같은 까닭입니다.

줄이 많아 차례로 찾는 것이 느리면 4-06의 2차원 배열을 써도 됩니다. 그때는 `find()`도 그 배열을 읽게 고칩니다.

<details>
<summary><code>player.h</code> — 상태, 이벤트, 하드웨어 함수의 선언</summary>

```cpp title="player.h"
#pragma once
#include <cstdint>

enum class State : std::uint8_t { Stopped, Buffering, Playing, Paused, Failed };
enum class Event : std::uint8_t { Play, Pause, Resume, Stop, Ready, Fail };
constexpr int kStates = int(State::Failed) + 1;      // the last state and the last event
constexpr int kEvents = int(Event::Fail) + 1;

State step(Event event);

extern "C" {                          // the hardware side
void start_read();                    // SD card: fill the first buffer
void stop_read();
void start_output(std::uint32_t from);     // speaker on
std::uint32_t stop_output();               // speaker off, returns the position
}
```

</details>

## 규칙을 말로 적고 코드로 옮깁니다

코드보다 문장이 먼저입니다. 이 재생기가 늘 지켜야 하는 것을 적어 봅니다.

1. 모든 상태에 들어갈 수 있다. 못 들어가는 상태가 있으면 전이를 빠뜨린 것이다.
2. 어느 상태에서든 `Stopped`로 돌아올 길이 있다.
3. 어느 상태에서든 `Stop`을 받으면 곧바로 `Stopped`가 된다.
4. 소리는 `Buffering`이나 `Paused`에서만 시작한다. 카드를 읽지 않고 재생하지 않는다.
5. 카드나 스피커를 켜고 끄는 전이에는 할 일이 적혀 있다.

3번이 지켜지면 2번도 지켜집니다. 그래도 나눠 둔 것은 성격이 달라서입니다. 3번은 이 재생기의 요구이고, 2번은 거의 모든 상태 머신에 쓸 수 있습니다. 공장 초기화처럼 도중에 멈추면 안 되는 상태가 생기면 3번에는 예외를 두고 2번은 그대로 둡니다.

아래 코드는 가운데의 `Rules`부터 봅니다. 그 안의 `static_assert` 다섯 개가 위의 1~5번과 순서대로 맞습니다. 앞쪽 함수들은 그 다섯 줄이 묻는 것을 계산하고, 뒤쪽은 모든 상태에 `Rules`를 거는 코드입니다.

```cpp title="rules.h"
#pragma once
#include <initializer_list>
#include <utility>
#include "rows.h"

constexpr bool reaches(State from, State to) {
    bool seen[kStates]{};
    seen[int(from)] = true;
    for (bool grew = true; grew;) {                          // stops when a pass adds no state
        grew = false;
        for (const Row& r : rows)
            if (seen[int(r.from)] && !seen[int(r.to)]) seen[int(r.to)] = grew = true;
    }
    return seen[int(to)];
}
constexpr bool goes(State from, State to) {                  // in one transition
    for (const Row& r : rows)
        if (r.from == from && r.to == to) return true;
    return false;
}

enum class Active : std::uint8_t { Nothing, Card, Speaker };
constexpr Active active_in(State s) {                        // what runs while in this state
    return s == S::Buffering ? Active::Card : s == S::Playing ? Active::Speaker : Active::Nothing;
}
constexpr bool switches_devices(State from) {
    for (const Row& r : rows)
        if (r.from == from && active_in(from) != active_in(r.to) && !r.action) return false;
    return true;
}

template <State From> struct Rules {                         // the state appears in the error message
    static_assert(reaches(S::Stopped, From), "nothing leads to this state");
    static_assert(reaches(From, S::Stopped), "no way back to Stopped");
    static_assert(next(From, E::Stop) == S::Stopped, "Stop must lead to Stopped");
    static_assert(From == S::Buffering || From == S::Paused || !goes(From, S::Playing),
                  "sound may start only from Buffering or Paused");
    static_assert(switches_devices(From), "a device changes but the row has no action");
};
template <typename> struct AllRules;
template <int... I> struct AllRules<std::integer_sequence<int, I...>> : Rules<State(I)>... {};
template struct AllRules<std::make_integer_sequence<int, kStates>>;

constexpr State play_back(std::initializer_list<Event> events) {
    State s = S::Stopped;
    for (Event event : events) s = next(s, event);
    return s;
}
static_assert(play_back({E::Play, E::Stop, E::Ready}) == S::Stopped, "Stop pressed while buffering");
static_assert(play_back({E::Play, E::Fail, E::Stop, E::Play}) == S::Buffering, "retry after a card error");
```

- **`reaches()`는** 화살표를 따라가며 갈 수 있는 상태에 표시합니다. `Playing`과 `Paused`처럼 서로 오가는 길이 있어도, 새로 표시한 상태가 없으면 멈추므로 끝없이 돌지 않습니다.
- **`active_in()`은** 상태마다 무엇이 켜져 있어야 하는지를 적은 것입니다. 전이 앞뒤로 이것이 달라지는데 할 일이 `nullptr`이면 끄는 일을 잊은 것입니다.
- **`Rules`는** 상태를 템플릿 인자로 받습니다. 그래서 규칙이 깨지면 오류 메시지에 상태 이름이 나옵니다. 함수 하나에서 모두 검사하면 어느 상태가 문제인지 알 수 없습니다.
- **`AllRules`는** 0부터 마지막 상태까지 `Rules`를 하나씩 상속합니다. 상태를 더하면 검사도 저절로 늘어납니다. `kStates`를 마지막 이름으로 계산하므로, 새 이름을 맨 뒤에 넣었다면 `kStates`도 고칩니다.

`rows.h`에서 `Failed`의 `Stop` 줄을 지워 도입부의 상황을 만들면 빌드가 이렇게 멈춥니다. 오류 줄만 추렸습니다.

```text
rules.h: In instantiation of 'struct Rules<State::Failed>':
rules.h:34:26: error: static assertion failed: no way back to Stopped
rules.h:35:39: error: static assertion failed: Stop must lead to Stopped
rules.h:50:63: error: static assertion failed: retry after a card error
```

### 이야기도 빌드에서 돌려 봅니다

마지막 줄의 오류는 규칙이 아니라 파일 끝의 `play_back()`에서 나왔습니다. 이벤트를 차례로 넣고 마지막 상태를 확인하는 시험인데, 실행 파일을 만들 필요 없이 컴파일러가 돌립니다.

```cpp
static_assert(play_back({E::Play, E::Stop, E::Ready}) == S::Stopped, "Stop pressed while buffering");
```

이 줄은 4-06의 첫머리에 나온 버그 그대로입니다. 읽는 동안 정지를 눌렀는데 잠시 뒤 소리가 나던 순서입니다. 현장에서 버그를 찾으면 그때의 이벤트 순서를 이렇게 한 줄로 남깁니다. 규칙은 모든 상태에 걸리는 조건을, 시험은 특정한 순서 하나를 맡습니다.

## 실수를 하나씩 넣어 봅니다

표를 일부러 일곱 군데 고쳐 규칙이 무엇을 말하는지 봤습니다. 지운 줄은 "무시" 목록으로 옮겨 적었다고 보면, 모두 4-06의 짝 검사를 통과하는 실수입니다. "무시"도 결정이고, 잘못된 목적지도 목적지이기 때문입니다.

| 실수 | 걸린 규칙 |
| --- | --- |
| `Failed`에서 `Stop`을 무시 | 2, 3, 시험 |
| `Buffering`에서 `Fail`을 무시 | 1 (`Failed`에 갈 수 없음) |
| `Buffering`에서 `Stop`을 무시 | 3, 시험 |
| `Paused`에서 `Stop`을 누르면 `Buffering`으로 | 3, 5 |
| `Stopped`에서 `Play`를 누르면 바로 `Playing`으로 | 4, 1, 시험 |
| `Playing`에서 `Stop`의 할 일이 `nullptr` | 5 |
| `Playing`에서 `Pause`가 `pause` 대신 `finish`를 부름 | **조용함** |

세 번째 줄이 4-06에서 어떤 방식도 잡지 못한 실수입니다. 컴파일러가 똑똑해진 것이 아니라, 무엇이 옳은지를 우리가 한 줄 더 적었습니다.

마지막 줄은 여전히 지나갑니다. `finish()`도 스피커를 끄지만 위치를 저장하지 않습니다. 이어서 재생하면 예전에 저장한 위치에서 시작합니다. 5번 규칙은 할 일이 **있는지**만 보고 **맞는지**는 보지 않습니다. 함수가 실제로 무슨 일을 하는지는 가짜 하드웨어를 붙여 실행하는 시험으로 확인합니다.

<details>
<summary><code>faults.py</code> — 위 표를 다시 만드는 스크립트와 출력</summary>

```python title="faults.py"
# Break one row at a time: which rule does the compiler report?
import os, re, shutil, subprocess, sys
CXX = sys.argv[1:] or ["g++-16"]
FAULTS = [
    ("none", "", ""),
    ("Failed ignores Stop", r"    \{S::Failed, .*\n", ""),
    ("Buffering ignores Fail", r"    \{S::Buffering, E::Fail.*\n", ""),
    ("Buffering ignores Stop", r"    \{S::Buffering, E::Stop.*\n", ""),
    ("Paused: Stop goes to Buffering", r"(S::Paused,    E::Stop,   )S::Stopped,  ", r"\1S::Buffering,"),
    ("Stopped: Play goes to Playing", r"(S::Stopped,   E::Play,   )S::Buffering,", r"\1S::Playing,  "),
    ("Playing: Stop has no action", r"(S::Playing,   E::Stop,   S::Stopped,   )finish", r"\1nullptr"),
    ("Playing: Pause calls finish()", r"(S::Playing,   E::Pause,  S::Paused,    )pause", r"\1finish"),
]
rows = open("rows.h").read()
rules = open("rules.h").read().splitlines()
os.makedirs("faults", exist_ok=True)
for name in ("player.h", "rules.h", "step.cpp"): shutil.copy(name, "faults")
for fault, pattern, new in FAULTS:
    text, n = re.subn(pattern, new, rows) if pattern else (rows, 1)
    assert n == 1, fault
    open("faults/rows.h", "w").write(text)
    out = subprocess.run(CXX + ["-std=c++17", "-Wall", "-Wextra", "-c", "step.cpp", "-o", "step.o"], cwd="faults",
                         capture_output=True, text=True, env={**os.environ, "LC_ALL": "C"}).stderr
    print(fault)
    state = ""
    for line in out.splitlines():
        if m := re.search(r"instantiation of .*State::(\w+)>", line): state = m[1] + ": "
        if m := re.match(r"rules.h:(\d+):.*static assertion failed: (.*)", line):
            inside = rules[int(m[1]) - 1].startswith(" ")          # in struct Rules, not a script
            print("   ", (state if inside else "") + m[2])
```

g++-16과 Arm GNU Toolchain 14.2.Rel1의 결과가 같습니다.

```text
$ python3 faults.py arm-none-eabi-g++
none
Failed ignores Stop
    Failed: no way back to Stopped
    Failed: Stop must lead to Stopped
    retry after a card error
Buffering ignores Fail
    Failed: nothing leads to this state
Buffering ignores Stop
    Buffering: Stop must lead to Stopped
    Stop pressed while buffering
Paused: Stop goes to Buffering
    Paused: Stop must lead to Stopped
    Paused: a device changes but the row has no action
Stopped: Play goes to Playing
    Stopped: sound may start only from Buffering or Paused
    Buffering: nothing leads to this state
    Failed: nothing leads to this state
    retry after a card error
Playing: Stop has no action
    Playing: a device changes but the row has no action
Playing: Pause calls finish()
```

</details>

## 규칙이 말해 주지 않는 것

**길이 있다는 것은 그 길로 간다는 뜻이 아닙니다.** 2번 규칙은 `Buffering`에서 `Stopped`로 가는 화살표가 있는지만 봅니다. 카드가 `Ready`도 `Fail`도 보내지 않으면 재생기는 사용자가 `Stop`을 누를 때까지 `Buffering`에 머뭅니다. 규칙은 모두 통과합니다. 기다리는 상태마다 시간 초과 이벤트가 있는지는 따로 봐야 합니다. 이것도 규칙으로 적을 수 있습니다. `Timeout` 이벤트를 만들고 `Buffering`에서 `next()`가 다른 상태를 돌려주는지 검사하면 됩니다.

**표에 없는 조건은 보이지 않습니다.** 전이마다 "배터리가 충분할 때만" 같은 조건 함수를 붙이면, 검사는 그 조건이 언제나 참인 것처럼 길을 따라갑니다. 돌아오는 길이 조건 하나에 달려 있다면 규칙은 통과해도 갇힐 수 있습니다. `Stopped`로 돌아오는 전이에는 조건을 붙이지 않는 편이 안전합니다.

**적지 않은 규칙은 검사하지 않습니다.** 다섯 줄은 이 재생기에서 중요한 것을 고른 것입니다. 규칙이 표를 그대로 옮긴 것처럼 길어지면 같은 실수를 두 곳에 적게 되니, 상태가 늘어도 바뀌지 않을 조건만 남깁니다.

## 비용은 빌드 시간뿐입니다

`step.cpp`를 `rules.h`를 넣고 한 번, 빼고 한 번 컴파일했습니다. 옵션은 `-mcpu=cortex-m4 -mthumb -std=c++17 -Os -fno-exceptions -fno-rtti`입니다. 두 오브젝트 파일은 **바이트까지 같았습니다.** 코드 94바이트와 전이 표 72바이트(아홉 줄, 줄마다 8바이트)는 검사가 아니라 상태 머신의 몫입니다.

표를 `constexpr`로 만든다고 표가 사라지는 것은 아닙니다. 이벤트는 실행 중에 들어오므로 칩에서도 표를 찾아봐야 합니다. 사라지는 것은 검사에만 쓴 `reaches()` 같은 함수입니다.

빌드 시간은 `reaches()`를 어떻게 쓰느냐에 달렸습니다. 상태 100개, 전이 600줄짜리 표를 만들어 1번과 2번 규칙만 걸어 보니, 위 코드는 g++ 14.2에서 CPU 시간으로 0.6초였습니다. 새로 표시한 상태가 없어도 상태 수만큼 되풀이하게 바꾸면(`-DFIXED_ROUNDS`) 27초가 됐습니다. 초 단위 값은 컴퓨터마다 다르지만 차이의 크기는 볼 만합니다. 컴파일러는 `constexpr` 함수를 기계어로 돌리는 것이 아니라 한 단계씩 해석하므로, 헛도는 반복이 그대로 빌드 시간이 됩니다.

<details>
<summary><code>big.py</code> — 큰 표를 만드는 스크립트</summary>

```python title="big.py"
# print a table of 100 states and 600 rows, with rules 1 and 2 only
n = 100
rows = []
for i in range(n):
    rows += [(i, 0, (i + 1) % n), (i, 1, 0)]                       # a long chain, and a way back
    rows += [(i, e, (i * 7 + e) % n) for e in range(2, 6)]
print('#include <utility>')
print('enum class State : unsigned char {', ', '.join(f's{i}' for i in range(n)), '};')
print('struct Row { State from; int event; State to; };')
print('constexpr Row rows[] = {', ', '.join(f'{{State({a}), {e}, State({b})}}' for a, e, b in rows), '};')
print('''constexpr int kStates = %d;
constexpr bool reaches(State from, State to) {
    bool seen[kStates]{};
    seen[int(from)] = true;
#ifdef FIXED_ROUNDS
    for (int round = 0; round < kStates; ++round)
        for (const Row& r : rows)
            if (seen[int(r.from)]) seen[int(r.to)] = true;
#else
    for (bool grew = true; grew;) {
        grew = false;
        for (const Row& r : rows)
            if (seen[int(r.from)] && !seen[int(r.to)]) seen[int(r.to)] = grew = true;
    }
#endif
    return seen[int(to)];
}
template <State From> struct Rules {
    static_assert(reaches(State(0), From) && reaches(From, State(0)));
};
template <typename> struct AllRules;
template <int... I> struct AllRules<std::integer_sequence<int, I...>> : Rules<State(I)>... {};
template struct AllRules<std::make_integer_sequence<int, kStates>>;''' % n)
```

```bash
python3 big.py > big.cpp
time arm-none-eabi-g++ -std=c++17 -c big.cpp
time arm-none-eabi-g++ -std=c++17 -DFIXED_ROUNDS -c big.cpp
```

</details>

## 전이마다 템플릿을 부르는 방법은

템플릿으로 만든 FSM(Finite State Machine, 유한 상태 머신)을 찾으면 상태와 이벤트를 모두 템플릿 인자로 받는 예제가 자주 나옵니다. 이 글의 표로 만들면 이렇습니다.

```cpp title="fixed.cpp"
#include "rows.h"
template <State From, Event On>
constexpr State go() {
    static_assert(find(From, On) != nullptr, "no such transition");
    return next(From, On);
}
constexpr State a = go<S::Stopped, E::Play>();       // Buffering
#ifdef BAD
constexpr State b = go<S::Stopped, E::Ready>();      // rejected
#endif
```

```text
fixed.cpp:4:34: error: static assertion failed: no such transition
```

허용하지 않은 전이를 **적는 순간** 막으니 강력해 보입니다. 그런데 `go<현재 상태, 이벤트>()`라고 쓰려면 두 값을 코드를 쓸 때 알아야 합니다. 버튼과 인터럽트로 들어오는 이벤트는 실행 중에야 압니다. 그래서 재생기의 `step()`을 이 방법으로 만들 수는 없습니다.

전원을 켜고 클록, 메모리, 통신을 차례로 여는 부팅 순서처럼 코드에 순서가 고정된 곳에는 맞습니다. 실행 중에 들어온 이벤트가 그 상태에서 허용되지 않는다면, 막는 것은 `step()`의 일입니다. 무시할지, 기록할지, 멈출지를 거기서 정합니다.

## 라이브러리를 쓴다면

[Boost.SML](https://github.com/boost-ext/sml/tree/v1.1.11)은 전이 표를 C++ 식으로 적으면 템플릿으로 상태 머신을 만들어 주는 헤더 하나짜리 라이브러리입니다. 이름과 달리 Boost 배포판에는 들어 있지 않습니다.

```cpp
return make_transition_table(
    *"stopped"_s  + event<Play>  = "buffering"_s,
    "buffering"_s + event<Ready> = "playing"_s,
    "buffering"_s + event<Stop>  = "stopped"_s,
    "buffering"_s + event<Fail>  = "failed"_s,
    "playing"_s   + event<Stop>  = "stopped"_s,
    "lost"_s      + event<Stop>  = "stopped"_s);
```

이 표에는 들어가는 길이 없는 `lost`와 나오는 길이 없는 `failed`가 있습니다. v1.1.11로 빌드하면 g++-16과 Clang 23.1.8의 `-Wall -Wextra`에서 이 두 상태를 알려 주는 경고가 없습니다. g++-16에서 최적화를 끄면 헤더 안쪽의 `-Wmaybe-uninitialized` 하나가 나오지만 표와는 상관없습니다. 실행해서 `Play`, `Fail`, `Stop`을 보내면 `Stop`은 처리되지 않고 `failed`에 머뭅니다. **표를 컴파일 중에 처리하는 라이브러리라고 해서 표가 옳은지까지 봐 주지는 않습니다.**

조건 함수와 하위 상태 머신이 필요하면 이런 라이브러리가 직접 만들 코드를 줄여 줍니다. 부모 상태에 공통 답을 두는 `etl::hfsm`은 [Part 4-06: State Machine](/blog/embedded/embedded-cpp/part4-06-state-machine#공통-답은-부모-상태에-둡니다)에서 다룹니다. 길을 검사하려면 전이 목록을 `constexpr` 배열로 하나 더 두거나, SML이 타입으로 내놓는 목록(`sm<…>::transitions`)을 템플릿으로 훑어야 합니다. 앞의 방법은 두 표가 어긋날 수 있고, 뒤의 방법은 검사 코드가 어려워집니다. 검사가 중요한 상태 머신이라면 직접 만든 표가 낫습니다.

## 내 상태 머신에 적용하는 순서

1. 짝을 모두 적게 만듭니다. `switch`라면 `-Werror=switch`, 표라면 4-06의 짝 검사입니다. 규칙은 빠뜨린 칸을 모두 찾아 주지 않으므로 둘을 함께 씁니다.
2. 전이를 `constexpr` 표로 옮기고 `step()`이 그 표를 읽게 합니다. `switch`로 두고 싶다면 다음 상태만 계산하는 `constexpr` 함수로 떼어 냅니다. 이때 `reaches()`와 `goes()`는 표의 줄 대신 모든 이벤트를 하나씩 그 함수에 넣어 보게 고칩니다. 할 일이 적혔는지 보는 5번은 표가 없으면 걸 수 없습니다.
3. 1번과 2번 규칙부터 겁니다. 상태 머신이 무엇이든 거의 그대로 쓸 수 있습니다. 전원을 끌 때까지 머무는 상태처럼 일부러 나오지 않는 곳은 이름을 적어 예외로 둡니다.
4. 안전과 관련된 요구를 하나씩 더합니다. "언제든 멈춘다", "문이 열리면 모터를 켜지 않는다" 같은 문장입니다.
5. **줄을 하나 지워 빌드가 멈추는지 확인합니다.** 멈추지 않는 규칙은 없는 것과 같습니다.

상태가 셋이고 전이가 네댓 개라면 1번까지만 해도 됩니다. 그림 한 장으로 갇힌 상태가 눈에 보입니다. 상태를 자주 더하거나, 여러 사람이 표를 고치거나, 갇히면 사람이 가서 전원을 껐다 켜야 하는 기기라면 나머지도 할 값어치가 있습니다.

## 정리

- 짝 검사는 빈칸을, 규칙은 잘못 채운 칸을 찾습니다.
- 규칙은 상태마다 템플릿으로 나눠 걸어야 오류 메시지에 상태 이름이 나옵니다.
- 검사와 `step()`이 같은 표와 같은 함수를 쓸 때만 검사 결과를 믿을 수 있습니다.
- 길이 있는지는 알 수 있지만 이벤트가 오는지, 할 일이 맞는지는 알 수 없습니다. 시간 초과와 실행 시험이 따로 필요합니다.

## 참고 자료

- C++17 표준 초안 N4659: [\[expr.const\]](https://timsong-cpp.github.io/cppwp/n4659/expr.const) — 컴파일 중에 계산할 수 있는 식, [\[dcl.constexpr\]](https://timsong-cpp.github.io/cppwp/n4659/dcl.constexpr) — 실행 중에도 부를 수 있는 `constexpr` 함수, [\[temp.explicit\]](https://timsong-cpp.github.io/cppwp/n4659/temp.explicit) — `template struct AllRules<…>;`가 검사를 실제로 돌게 하는 규칙
- [Boost.SML v1.1.11](https://github.com/boost-ext/sml/tree/v1.1.11)

## 관련 항목

- [Part 4-06: State Machine](/blog/embedded/embedded-cpp/part4-06-state-machine) — 빠뜨린 짝을 빌드에서 찾는 방법과 방식별 크기
- [Part 2-04: constexpr 고급](/blog/embedded/embedded-cpp/part2-04-constexpr-advanced) — 표를 컴파일 중에 만들고 중복을 찾는 방법
- [Part 2-07: Template 비용](/blog/embedded/embedded-cpp/part2-07-templates-cost) — 템플릿이 코드 크기와 빌드 시간에 남기는 것

## 다음 글

[Part 4-08: Singleton 대안](/blog/embedded/embedded-cpp/part4-08-singleton-alternatives) — `start_read()`와 `stop_output()`은 전역 함수라 시험에서 바꿔 끼우기 어렵습니다. 하드웨어를 쓰는 객체를 밖에서 넘겨받는 방법을 봅니다.
