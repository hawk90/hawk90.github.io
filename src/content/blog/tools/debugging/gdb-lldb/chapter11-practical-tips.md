---
title: "GDB·LLDB 실전 팁 — STL·최적화 코드·시간 역행 디버깅"
slug: "tools/debugging/gdb-lldb/chapter11-practical-tips"
date: 2026-05-24T09:11:00
description: "print가 원하는 답을 주지 않을 때 출력 문구로 원인을 가리는 법. 잘린 출력, No symbol, <optimized out>, 멀쩡해 보이는 틀린 값, 그리고 값을 마지막에 바꾼 곳을 거꾸로 찾는 record full까지 다룹니다."
tags: [gdb, STL, Optimization, rr]
series: "GDB and LLDB"
seriesOrder: 11
draft: false
topics: ["tools", "tools/debugging"]
---

원하는 줄에 멈췄고 `print`도 쳤는데, 답이 이상할 때가 있습니다. 끝이 `...`로 잘리거나, `<optimized out>`이 나오거나, 값은 나오는데 말이 안 됩니다. 이때 다시 빌드부터 하면 시간을 버리기 쉽습니다. **출력 문구마다 원인이 다르고, 다시 빌드해야 풀리는 것은 일부뿐**이기 때문입니다.

이 장은 디버거가 준 답을 보고 다음에 할 일을 고르는 방법을 다룹니다.

| 디버거의 답 | 뜻 | 할 일 | 다시 빌드 |
|------|------|------|------|
| 끝이 `...` 또는 `{...}` | 값은 있고 출력만 줄임 | 출력 한도를 바꿈 (1절) | 불필요 |
| `No symbol "x" in current context.` | 이 자리에서 그 이름을 모름 | 멈춘 자리와 빌드 옵션을 확인하고 프레임을 옮김 (2절) | `-g`가 없었거나 매크로일 때 |
| `<optimized out>` | 이 자리에서 값의 위치를 모름 | 자리를 옮기거나 레지스터를 읽음 (3절) | 마지막 수단 |
| 그럴듯하지만 틀린 값 | 너무 일찍 멈췄을 수 있음 | 한 줄 진행하고 다시 봄 (4절) | 불필요 |
| 값은 맞는데 누가 바꿨는지 모름 | `print`로는 알 수 없음 | watchpoint 또는 역방향 실행 (5절) | 불필요 |

함수 이름이 `??`로 나오는 것은 실행 파일이나 디버그 정보가 맞지 않는 문제이므로 [Ch 7](/blog/tools/debugging/gdb-lldb/chapter07-core-dump)에서 다뤘습니다.

## 실습 프로그램

STL 컨테이너, 매크로, 중첩 구조체, 전역 변수를 하나씩 담은 프로그램입니다. 이것을 세 가지로 빌드합니다.

```cpp title="tips.cpp"
// tips.cpp: values that a debugger shows badly
#include <cstdio>
#include <map>
#include <string>
#include <vector>

#define BUF_SIZE 64

struct Leaf { int id; };
struct Mid { Leaf leaf; int weight; };
struct Graph { Mid mid; const char* name; };

int counter = 0;

void bump(int step) {
    for (int i = 0; i < step; i++) counter += i;   // line 16
}

int main() {
    std::vector<int> v = {1, 2, 3};
    v.reserve(4);
    std::map<int, std::string> m = {{1, "one"}, {2, "two"}};
    std::string s = "hello";
    std::vector<int> huge_vector(10000);
    for (int i = 0; i < 10000; i++) huge_vector[i] = i;
    Graph g = {{{7}, 3}, "g"};
    Graph* graph = &g;
    char buf[BUF_SIZE] = {};
    bump(5);
    bump(3);
    std::printf("%d %zu %zu %s %d %d %d\n", counter, v.size(), m.size(),
                s.c_str(), huge_vector[9999], graph->mid.leaf.id, buf[0]);
    return 0;
}
```

```bash
g++ -g  -O0 tips.cpp -o tips        # plain debug build
g++ -g3 -Og tips.cpp -o tips-g3     # macros, light optimization
g++ -g  -O2 tips.cpp -o tips-O2     # release-like build
```

GDB 출력은 Debian 13 arm64의 GDB 16.3과 g++ 14.2.0에서 **이 프로그램의 이전 판**으로 남긴 기록입니다. 자료형, 변수, `bump()`와 줄 번호는 같고 `main()`의 나머지는 다시 썼으므로 주소는 다르게 나옵니다. `$1`처럼 붙는 번호는 GDB가 출력마다 매기는 순번인데, 기록에서 필요한 곳만 옮겨 이어지지 않으므로 뺐습니다. LLDB 출력은 위 코드를 그대로 돌린 것입니다. GDB는 프로그램을 띄울 때 주소 무작위화(ASLR)를 끄므로(`show disable-randomization`) GDB 안에서는 주소가 매번 비슷합니다. 디버거 밖에서 실행한 로그의 주소와는 맞지 않습니다.

## 1. 끝이 `...`로 잘린다

값은 메모리에 멀쩡히 있고 GDB가 화면을 아낀 것입니다. GDB는 배열이나 컨테이너의 원소를 기본 200개까지 보여 줍니다. `main`에서 한도를 20개로 줄인 기록입니다(이전 판).

```text
(gdb) set print elements 20
(gdb) print huge_vector
std::vector of length 10000, capacity 10000 = {0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19...}
```

뒤쪽 원소를 보려고 한도를 없앨 필요는 없습니다. 볼 곳만 지정하는 편이 빠릅니다. 아래 명령은 앞에서 10개를 읽습니다.

```text
(gdb) print *huge_vector._M_impl._M_start@10
{0, 1, 2, 3, 4, 5, 6, 7, 8, 9}
```

`_M_impl._M_start`는 `std::vector`의 첫 원소를 가리키는 포인터이고, `@10`은 거기서부터 10개를 배열로 보여 달라는 뜻입니다. `*(huge_vector._M_impl._M_start + 9990)@10`처럼 쓰면 끝부분을 봅니다. 이 이름은 GCC의 표준 라이브러리(libstdc++) 내부 이름이라 다른 라이브러리에서는 다릅니다. `@`는 벡터의 크기를 검사하지 않으므로, 길이를 넘겨 읽으면 남의 메모리가 값처럼 나옵니다.

구조체가 `{...}`로 접혔다면 깊이 한도입니다.

```text
(gdb) set print max-depth 1
(gdb) print *graph
{mid = {...}, name = 0xaaaaaaaa3fe0 "g"}
```

두 한도는 0의 뜻이 반대입니다. `set print elements 0`은 **무제한**이지만 `set print max-depth 0`은 **하나도 펼치지 않음**입니다. 헷갈리지 않으려면 둘 다 `unlimited`라고 적습니다. 한 번만 바꿔 보고 싶을 때는 설정 대신 옵션으로 줍니다.

```gdb
print -elements unlimited -- huge_vector
print -max-depth unlimited -- *graph
```

`std::vector`가 아예 `_M_impl = {...}` 같은 내부 구조로만 나온다면 출력 한도가 아니라 pretty-printer가 없는 것입니다. 등록 방법은 [Ch 9](/blog/tools/debugging/gdb-lldb/chapter09-python-scripting)에 있습니다.

## 2. `No symbol "x" in current context.`

GDB가 지금 멈춘 자리에서 그 이름을 찾지 못했습니다. 먼저 `-g`로 빌드했는지, 원하는 함수에서 정말 멈췄는지 봅니다. `-g`가 없으면 함수 이름은 보여도 변수 이름은 없습니다. `-O2`에서는 호출이 통째로 사라져, breakpoint에 한 번도 멈추지 않고 프로그램이 끝나기도 합니다. [Ch 1](/blog/tools/debugging/gdb-lldb/chapter01-intro-and-install)의 `factorial`이 그랬습니다.

둘 다 괜찮다면 이름이 있는 프레임으로 갑니다. `bump()` 안에서 `main`의 변수 `v`를 찍으면 이 문구가 나옵니다. `up`으로 `main`에 올라가면 보입니다.

매크로라면 프레임을 옮겨도 소용없습니다. 보통의 `-g`는 매크로를 디버그 정보에 넣지 않습니다. `-g3`로 빌드해야 이름과 정의한 위치가 들어갑니다.

```text
# built with -g
(gdb) print BUF_SIZE
No symbol "BUF_SIZE" in current context.

# built with -g3
(gdb) print BUF_SIZE
64
(gdb) info macro BUF_SIZE
Defined at /root/ch11/tips.cpp:7
#define BUF_SIZE 64
```

`-g3`는 매크로를 보이게 할 뿐, 다음 절의 `<optimized out>`에는 도움이 되지 않습니다.

## 3. `<optimized out>`

변수가 없어진 것이 아니라 **지금 이 명령어 위치에서** 값이 어디 있는지 디버그 정보에 적혀 있지 않다는 뜻입니다. 위치가 바뀌면 답도 바뀔 수 있습니다. 같은 `tips.cpp`를 두 가지로 빌드해 `break bump`로 멈춘 기록입니다(이전 판).

| | `-g -O2` | `-g3 -Og` |
|------|------|------|
| breakpoint 위치 | 2곳 | 1곳 |
| `bump`의 `step` | `<optimized out>` | 5 |
| `main`의 `v` | 읽지 못함 | 보임 |
| `main`의 `g` | `<optimized out>` | `<optimized out>` |

`-O2`의 2곳은 호출 두 번에 하나씩이 아닙니다. 하나는 따로 남아 있는 `bump()` 본체이고, 다른 하나는 30행의 호출 자리에 복사돼 들어간 것입니다(인라인). 29행의 `bump(5)`는 컴파일러가 미리 계산해 합쳐 버려서 멈출 자리가 없습니다. 최적화한 코드에서 breakpoint가 한 번 덜 걸린다면 이런 경우입니다. 그리고 `-Og`에서도 `g`는 보이지 않습니다. `-Og`는 보이는 변수를 늘려 주지만 전부 살려 주지는 않습니다.

그래서 다시 빌드하기 전에 싼 방법부터 씁니다.

1. **자리를 옮깁니다.** `next`로 한 줄 진행하거나 `up`으로 호출한 쪽에서 같은 값을 찾습니다. 인자로 넘긴 값은 호출한 쪽 변수에 남아 있을 때가 많습니다.
2. **함수 입구에서 레지스터를 읽습니다.** arm64의 정수 인자는 `x0`부터 차례로 들어옵니다. `break *bump`처럼 `*`를 붙이면 함수의 첫 명령에 멈추고, 이때 `print $w0`가 첫 번째 `int` 인자입니다. x86-64 Linux에서는 `print $edi`입니다. 인라인된 자리에는 호출이 없으므로 이 방법을 쓸 수 없습니다.
3. **보이는 값에서 거꾸로 계산합니다.** 디스어셈블리를 보고 남은 레지스터에서 역산합니다. [Ch 3](/blog/tools/debugging/gdb-lldb/chapter03-inspecting-state)의 `scale()`이 그 예입니다.
4. **재현할 수 있으면 `-Og`로 다시 빌드합니다.** GCC 14.2 매뉴얼이 편집·컴파일·디버깅을 반복할 때 권하는 최적화 수준입니다.

4번이 마지막인 이유가 있습니다. 다시 빌드한 것은 다른 프로그램입니다. 타이밍이나 초기화되지 않은 변수 때문에 생긴 버그는 `-Og`에서 사라질 수 있고, 이미 받은 core는 새로 빌드한 파일로 읽을 수 없습니다. `-Og`에서 버그가 사라졌다면 고쳐진 것이 아니라 조건이 바뀐 것입니다.

최적화한 코드에서 `next`가 줄을 오르내리면 지금 명령이 소스 몇 행인지 확인합니다. `-O2` 빌드에서 GDB는 다음 줄이 30행이라고 표시했지만, 실제 명령은 인라인된 16행이었습니다(이전 판이라 주소는 다릅니다).

```text
(gdb) info line *$pc
Line 16 of "tips.cpp" starts at address 0xaaaaaaaa0fa4 <main()+740> and ends at 0xaaaaaaaa0fa8 <main()+744>.
```

## 4. 그럴듯하지만 틀린 값

`<optimized out>`보다 위험한 경우입니다. 숫자가 나오니 믿게 됩니다. macOS의 Apple LLDB(lldb-2103)로 확인했습니다. `clang++ -std=c++17 -g -O0 tips.cpp -o tips`로 빌드하고, LLDB의 breakpoint를 함수의 첫 명령에 걸어 봤습니다.

```text
(lldb) settings set target.skip-prologue false
(lldb) b bump
Breakpoint 1: where = tips`bump(int) at tips.cpp:15, address = 0x00000001000005d0
(lldb) run
(lldb) frame variable step
(int) step = 1
(lldb) next
(lldb) frame variable step
(int) step = 5
```

`bump(5)`를 불렀는데 `step`이 1입니다. `-O0` 코드는 인자를 레지스터로 받아 스택에 옮긴 다음 스택에서 읽습니다. 이 준비 코드를 **프롤로그**라고 합니다. 디버그 정보는 `step`이 스택에 있다고 알려 주는데, 첫 명령에서는 아직 옮기기 전이라 그 칸에 남아 있던 값이 보인 것입니다. 한 줄 진행하자 5가 됐습니다.

디버거는 함수 이름으로 breakpoint를 걸 때 보통 프롤로그 뒤에 멈춥니다. LLDB의 `target.skip-prologue`도 기본값이 `true`이고, 그대로 두면 `bump(int) + 8`에 멈춰 처음부터 5가 나옵니다. 그래서 이 문제는 첫 명령에 직접 멈췄을 때 만납니다. `break *bump`처럼 주소로 멈추거나, `stepi`로 함수에 막 들어선 경우입니다. 3절의 2번에서 변수 `step`이 아니라 레지스터 `$w0`를 읽으라고 한 것도 같은 이유입니다.

한 줄 진행해도 값이 이상하면 이번에는 디버거가 아니라 프로그램을 의심합니다. 초기화하지 않은 변수는 디버거가 정확히 읽어도 이상한 값입니다.

## 5. 값은 맞는데 누가 바꿨는지 모른다

프로그램이 끝날 때 `counter`는 13입니다. 이 값을 만든 것이 어느 호출인지 알고 싶습니다.

### 다시 실행할 수 있으면 watchpoint

`main`에 멈춘 뒤 `watch counter`를 걸고 `continue`를 반복하면 **값이 바뀔 때마다** 멈춥니다. 이 프로그램에서는 1, 3, 6, 10, 11, 13으로 여섯 번 멈춥니다. `counter`에 쓰는 것은 여덟 번이지만, `i`가 0일 때는 0을 더해 값이 그대로이므로 지나칩니다. 앞의 넷은 `bump(5)`, 뒤의 둘은 `bump(3)`입니다. 준비할 것이 없으므로 재현되는 버그라면 이것부터 씁니다. 자세한 사용법은 [Ch 5](/blog/tools/debugging/gdb-lldb/chapter05-breakpoints-watchpoints)에 있습니다.

### 이미 지나갔으면 `record full`

값이 바뀌는 횟수가 많고 필요한 것은 **마지막 한 번**이라면 거꾸로 가는 편이 빠릅니다. GDB의 `record full`은 명령을 하나씩 실행하며 바뀐 레지스터와 메모리를 적어 두고, 나중에 그 기록을 되감습니다.

`bump(5)`에 들어가 기록을 켜고, 함수를 끝까지 실행한 뒤 되감은 기록입니다(이전 판).

```text
Breakpoint 1, bump (step=5) at tips.cpp:16
(gdb) record full
(gdb) finish
main () at tips.cpp:30
(gdb) print counter
10
(gdb) watch counter
Hardware watchpoint 2: counter
(gdb) reverse-continue

Hardware watchpoint 2: counter

Old value = 10
New value = 6
0x0000aaaaaaaa1590 in bump (step=5) at tips.cpp:16
```

시간을 거꾸로 가므로 `Old`가 나중 값, `New`가 이전 값입니다. `counter`를 6에서 10으로 바꾼 마지막 쓰기를 `reverse-continue` 한 번으로 찾았습니다. 여기서 `print i`를 하면 그때의 루프 변수를 볼 수 있습니다. 한 번 더 `reverse-continue`하면 3에서 6이 된 쓰기로 갑니다.

되감을 수 있는 것은 **기록을 켠 뒤의 실행뿐**입니다. 기록의 처음까지 가면 `Reached end of recorded history; stopping.`이 나옵니다. 문제가 생긴 다음에 켜면 늦습니다. 모든 환경에서 되는 것도 아닙니다. GDB가 지원하는 CPU와 Linux에서만 되고, 기록할 줄 모르는 명령을 만나면 오류를 내고 멈춥니다. non-stop이나 비동기 실행 모드에서도 쓸 수 없습니다.

기록은 매우 느립니다. 20만 번 도는 C 루프를 세 번씩 실행한 중앙값입니다.

| 실행 | 시간 | 기록한 명령 수 |
|------|--------|----------------|
| 기록 없음 | 0.083초 | — |
| `record full` | 147.159초 | 3,202,078 |

이 실행에서는 약 1,800배입니다. 한도도 있습니다. 기본으로 최근 200,000개 명령만 보관하고, 가득 차면 멈춰서 계속할지 묻습니다. 계속하면 오래된 기록부터 지웁니다. 위 루프는 `set record full insn-number-max unlimited`로 한도를 풀고 쟀습니다. 그래서 프로그램 전체가 아니라 **의심하는 함수 바로 앞에서 켜고, 지나면 `record stop`으로 끕니다.** 다른 스레드와의 타이밍이 얽힌 버그는 느려진 만큼 재현되지 않을 수도 있습니다.

### 긴 실행이나 가끔 나는 버그는 rr

[rr](https://rr-project.org/)은 실행 전체를 먼저 기록하고, 그 기록을 GDB에서 몇 번이고 되감는 별도 도구입니다. 한 번만 잡아 기록하면 같은 실행이 매번 똑같이 재생되므로, 열 번에 한 번 나는 버그에 맞습니다. Linux에서 하드웨어 성능 카운터를 쓸 수 있어야 하고 지원하는 CPU가 정해져 있습니다. 쓰는 법과 제약은 [Ch 6](/blog/tools/debugging/gdb-lldb/chapter06-multithread-multiprocess)에 정리했습니다.

## 답을 덜 헤매게 하는 설정

### `.gdbinit`

매번 치는 설정은 `~/.gdbinit`에 넣습니다. 기본값과 다른 것만 골랐습니다.

```gdb
# keep command history between sessions
set history save on
set history size 10000

# one member or element per line, with its index
set print pretty on
set print array on
set print array-indexes on

# no "Type <RET> for more" and no "are you sure?" questions
set pagination off
set confirm off
```

벡터가 번호와 함께 한 줄에 하나씩 나옵니다.

```text
(gdb) print v
std::vector of length 3, capacity 4 = {
  [0] = 1,
  [1] = 2,
  [2] = 3
}
```

구조체를 펼치는 것은 `print pretty`, 배열과 벡터를 펼치는 것은 `print array`입니다. `set confirm off`는 실행 중인 프로그램을 끝낼 때도 묻지 않습니다. 운영 중인 프로세스에 붙는 일이 있다면 이 줄은 뺍니다.

### 같은 질문은 스크립트로

같은 자리에 멈춰 같은 값을 보는 일이 세 번째라면 파일로 남깁니다. `-batch`는 명령을 다 실행하고 GDB를 끝냅니다.

```gdb title="counter.gdb"
break bump
run
finish
print counter
```

```bash
gdb -q -batch -x counter.gdb ./tips
```

CI(자동 빌드·테스트 서버)에서 콜스택을 남길 때도 같은 방식입니다. `gdb -q -batch -ex run -ex bt --args ./my_prog arg1`은 프로그램이 죽으면 그 자리의 스택을 찍고 끝납니다. 다만 이 명령의 종료 코드로 프로그램의 성공과 실패를 판단하지 않습니다. 테스트의 합격 여부는 디버거 없이 실행한 결과로 정합니다.

### 빌드 옵션

| 목적 | 옵션 |
|------|------|
| 평소 디버깅 | `-O0 -g3` |
| 최적화한 코드에서만 나는 버그 | `-O2 -g3`로 먼저 보고, 재현되면 `-Og -g3` |
| 배포 | `-O2 -g`로 빌드한 뒤 디버그 정보를 떼어 보관 |

배포용도 `-g`를 붙여 빌드합니다. 디버그 정보는 배포 파일에서 떼어 낼 수 있고, 떼어 둔 파일이 있어야 사고 때 이름과 줄 번호를 볼 수 있습니다. 떼는 명령은 [Ch 1](/blog/tools/debugging/gdb-lldb/chapter01-intro-and-install)에 있습니다.

## 정리

디버거의 답이 이상하면 문구부터 읽습니다.

- `...`와 `{...}`는 출력 한도입니다. 볼 범위를 지정하거나 `-elements`, `-max-depth`를 줍니다.
- `No symbol`은 `-g`와 멈춘 자리부터 확인하고 프레임을 옮깁니다. 매크로면 `-g3`로 빌드합니다.
- `<optimized out>`은 자리를 옮기고, 레지스터를 읽고, 그래도 안 되면 `-Og`로 다시 빌드합니다. `-Og`도 모든 변수를 살리지는 않습니다.
- 함수 첫 명령에서 본 인자 값은 믿지 않습니다. 한 줄 진행하고 다시 봅니다.
- 누가 바꿨는지는 재현되면 `watch`, 짧은 구간의 마지막 쓰기는 `record full`, 가끔 나는 버그는 rr로 찾습니다.

## 다음 장 예고

[Ch 12: DWARF 디버그 정보](/blog/tools/debugging/gdb-lldb/chapter12-dwarf)는 `<optimized out>`이 나오는 이유를 디버그 정보에서 직접 확인합니다. 변수마다 "어느 명령 구간에서는 어느 레지스터에 있다"는 목록이 적혀 있고, 그 목록의 빈 구간이 이 장에서 본 문구가 됩니다.

## 관련 항목

- [Ch 3: 디버거로 상태 들여다보기](/blog/tools/debugging/gdb-lldb/chapter03-inspecting-state) — 레지스터에서 사라진 값을 역산하는 예
- [Ch 5: Breakpoint와 Watchpoint](/blog/tools/debugging/gdb-lldb/chapter05-breakpoints-watchpoints) — watchpoint의 범위와 하드웨어 한도
- [Ch 7: Core Dump 분석](/blog/tools/debugging/gdb-lldb/chapter07-core-dump) — 프로그램이 이미 죽었을 때
- [ASan과 UBSan 실전 설정](/blog/tools/debugging/sanitizers/chapter02-asan-ubsan) — 값이 망가지는 순간을 실행 중에 잡는 도구
- [GDB 매뉴얼: Print Settings](https://sourceware.org/gdb/current/onlinedocs/gdb.html/Print-Settings.html), [Process Record and Replay](https://sourceware.org/gdb/current/onlinedocs/gdb.html/Process-Record-and-Replay.html)
