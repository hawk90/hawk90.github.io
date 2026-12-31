---
title: "정적 분석 도구, 무엇을 CI에 넣을까 — clang-tidy·cppcheck·GCC -fanalyzer"
slug: "tools/debugging/sanitizers/chapter07-static-analysis"
date: 2026-12-31T12:40:00
description: "일부러 결함 일곱 개를 심은 C 파일을 clang-tidy, cppcheck, GCC -fanalyzer로 검사해 누가 무엇을 찾는지 비교합니다. 셋이 함께 틀린 오탐을 없애고, 오래된 코드의 경고는 기준 목록에 묶어 새로 생긴 것만 CI에서 막습니다."
tags: [static-analysis, clang-tidy, cppcheck, GCC, CI]
series: "Sanitizers"
seriesOrder: 7
draft: true
topics: ["tools", "tools/debugging"]
---

## 이 장의 목표

[Ch 1](/blog/tools/debugging/sanitizers/chapter01-intro)부터 다룬 sanitizer는 코드를 돌려야 잘못을 봅니다. 파일을 못 열었을 때의 처리처럼 좀처럼 실행되지 않는 코드는 테스트에서 빠지기 쉽습니다. 정적 분석은 코드를 돌리지 않고 읽어서 그런 경로까지 따라갑니다.

도구는 여럿이고, 오래된 프로젝트에 하나만 켜도 경고가 수백 개씩 나옵니다. 그래서 두 가지가 궁금해집니다.

1. 어느 도구를 CI에 넣어야 하나?
2. 이미 있는 경고는 어떻게 하나?

답을 찾으려고 결함을 알고 있는 파일 하나를 세 도구에 넣었습니다. clang-tidy 23.1.8(Homebrew LLVM), cppcheck 2.23.0, GCC 16.2.0이고 macOS에서 실행했습니다.

## 결함을 심은 파일

`D1`부터 `D7`까지가 결함이고, 마지막 `first_entry`는 맞는 코드입니다. `fatal()`은 오류를 남기고 보드를 재시작하는 함수라 돌아오지 않습니다.

```c title="sensor.c"
/* sensor.c: seven known defects (D1..D7) and one correct function */
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define SLOTS 8

static int history[SLOTS];

/* D1: index 8 is one past the end */
int history_sum(void) {
    int sum = 0;
    for (int i = 0; i <= SLOTS; i++)
        sum += history[i];
    return sum;
}

/* D2: the error path forgets the buffer */
char *load_config(const char *path) {
    char *buf = malloc(128);
    if (!buf) return NULL;
    FILE *f = fopen(path, "r");
    if (!f) return NULL;
    size_t n = fread(buf, 1, 127, f);
    buf[n] = '\0';
    fclose(f);
    return buf;
}

/* D3: malloc can fail */
int *new_table(size_t n) {
    int *t = malloc(n * sizeof *t);
    t[0] = 0;
    return t;
}

/* D4: used after free */
int close_table(int *t) {
    free(t);
    return t[0];
}

/* D5: '=' where '==' was meant */
int is_ready(int state) {
    if ((state = 3))
        return 1;
    return 0;
}

/* D6: mode 2 leaves scale unset */
int scaled(int raw, int mode) {
    int scale;
    if (mode == 0) scale = 1;
    else if (mode == 1) scale = 10;
    return raw * scale;
}

/* D7: the size of the pointer, not of the array */
void clear(int *table) {
    memset(table, 0, sizeof(table));
}

/* no defect: fatal() resets the board and never returns */
#ifdef ANNOTATED
_Noreturn
#endif
void fatal(const char *why);

int first_entry(size_t n) {
    int *t = calloc(n, sizeof *t);
    if (!t) fatal("no memory");
    int v = t[0];
    free(t);
    return v;
}
```

## 누가 무엇을 찾았나

세 도구를 이렇게 불렀습니다.

```bash
CHECKS='-*,bugprone-*,clang-analyzer-*,-bugprone-easily-swappable-parameters'
/opt/homebrew/opt/llvm/bin/clang-tidy --quiet --checks="$CHECKS" sensor.c -- -std=c11
cppcheck --std=c11 --enable=warning,style sensor.c
gcc-16 -std=c11 -O1 -fanalyzer -c sensor.c -o /dev/null
```

`--` 뒤는 clang-tidy에 주는 컴파일 옵션입니다. 이 버전은 `--checks`를 주지 않으면 `no checks enabled`라며 끝났으므로 켤 검사를 직접 적습니다. Linux에서는 `gcc-16` 대신 설치된 GCC의 이름을 씁니다.

앞의 두 열은 분석 도구를 쓰지 않고 보통 경고만 켠 결과입니다.

| 결함 | clang `-Wall -Wextra` | GCC `-O2 -Wall -Wextra` | clang-tidy | cppcheck | GCC `-O1 -fanalyzer` |
|---|---|---|---|---|---|
| D1 배열 끝을 한 칸 넘음 | | O | | O | O (분석기가 아닌 경고) |
| D2 오류 경로의 누수 | | | O | O | O |
| D3 `malloc` 실패를 안 봄 | | | | O | O |
| D4 해제 뒤 사용 | | O | O | O | O |
| D5 `==` 대신 `=` | | | O | 간접 | |
| D6 초기화 안 된 변수 | O | O | O | O | O |
| D7 포인터의 크기로 지움 | O | O | | O | |

이 표에서 순서가 나옵니다.

**보통 경고부터 켭니다.** 일곱 가운데 넷을 컴파일러 두 개의 `-Wall -Wextra`가 이미 찾았습니다. 따로 설치할 것도 없습니다. 다만 GCC는 최적화 없이 빌드하면 D1과 D6을 놓쳤습니다.

**한 도구가 다른 도구를 대신하지 못합니다.** D5를 바로 짚은 것은 clang-tidy뿐입니다. 괄호를 두 번 써서 컴파일러가 "일부러 썼다"고 받아들였기 때문입니다. cppcheck은 "넣은 값을 쓰지 않는다"고만 했습니다. D3은 clang-tidy가 놓쳤습니다.

**옵션도 결과를 바꿉니다.** GCC는 D2를 `-O1`에서는 찾고 최적화 없이는 찾지 못했습니다.

cppcheck이 가장 많이 찾았지만 이 파일은 함수가 짧고 결함이 뻔합니다. 순위로 읽지 말고, 자기 코드에서 겪은 버그를 이렇게 작은 파일로 만들어 도구가 찾는지 봅니다. GCC의 `-fanalyzer`는 16 버전 문서가 [C 코드에만 맞는다](https://gcc.gnu.org/onlinedocs/gcc-16.1.0/gcc/Static-Analyzer-Options.html)고 적고 있으니, C++ 프로젝트라면 나머지 둘을 봅니다.

## 셋이 함께 틀린 곳

맞는 코드인 `first_entry`를 세 도구가 모두 지적했습니다.

```text
sensor.c:73:13: warning: Array access (from variable 't') results in a null pointer dereference [clang-analyzer-core.NullDereference]
sensor.c:73: warning: If memory allocation fails, then there is a possible null pointer dereference: t [nullPointerOutOfMemory]
sensor.c:73:9: warning: dereference of NULL 't' [CWE-476] [-Wanalyzer-null-dereference]
```

도구는 `fatal()`의 본문을 볼 수 없으니 돌아올 수 있다고 봅니다. 그러면 `t`가 `NULL`인 채로 73번째 줄에 갑니다. 도구가 어리석은 것이 아니라 **코드에 적히지 않은 사실을 모르는 것**입니다. 적어 주면 됩니다.

```c
_Noreturn void fatal(const char *why);
```

`-DANNOTATED`로 이 표시를 켜자 세 도구의 경고가 모두 사라졌고, D1부터 D7까지의 결과는 그대로였습니다. 오탐이 보이면 다음 순서로 처리합니다.

1. **정말 오탐인지 확인합니다.** `fatal()`이 테스트용 빌드에서는 돌아오게 바뀌어 있을 수도 있습니다.
2. **도구가 알 수 있게 코드에 적습니다.** `_Noreturn`, `const`, 범위 검사가 여기에 듭니다. 읽는 사람에게도 도움이 됩니다.
3. **그 줄만 끕니다.** clang-tidy는 `// NOLINT(검사이름)`, cppcheck은 `--inline-suppr`를 주고 `// cppcheck-suppress 이름`을 씁니다. 까닭을 함께 적습니다.
4. **검사를 통째로 끕니다.** 우리 코드에서 늘 헛도는 검사만 끕니다. 앞의 명령에서 뺀 `easily-swappable-parameters`가 그런 예입니다. `int` 두 개가 나란한 함수마다 경고합니다.

처음부터 모든 검사를 켜지 않습니다. clang-tidy에 `--checks='*'`를 주자 이 짧은 파일에서 경고가 40개 넘게 나왔습니다. 대부분 이름과 형식의 취향이라 진짜 결함이 묻힙니다.

## 오래된 코드에는 기준 목록을 둡니다

경고가 300개인 프로젝트에서 "0개여야 통과"를 걸면 아무도 병합하지 못합니다. 그렇다고 경고를 실패로 치지 않으면 301번째도 아무도 보지 않습니다. 지금 있는 것을 **기준 목록(baseline)**에 적어 두고 새로 생긴 것만 막습니다.

```bash title="check.sh"
#!/bin/sh
# usage: ./check.sh FILE.c...           fail on findings that are not in baseline.txt
#        ./check.sh --update FILE.c...  accept the present findings
export LC_ALL=C
update=0
[ "$1" = "--update" ] && { update=1; shift; }
[ $# -gt 0 ] || { echo "no files given"; exit 2; }

# Ask for line numbers, then cut them off. They move with every edit above,
# but without them cppcheck prints two equal messages only once.
cppcheck -q --std=c11 --enable=warning,style --inline-suppr \
    --template='{file}:{line}: {id}: {message}' --template-location='' \
    "$@" 2> now.raw || { cat now.raw; echo "cppcheck did not run"; exit 2; }
sed -e '/^$/d' -e 's/:[0-9][0-9]*: /: /' now.raw | sort > now.txt

if [ $update = 1 ]; then cp now.txt baseline.txt; wc -l < baseline.txt; exit 0; fi
[ -f baseline.txt ] || { echo "no baseline.txt"; exit 2; }

comm -13 baseline.txt now.txt > new.txt     # counts repeated lines too
comm -23 baseline.txt now.txt > gone.txt
[ -s gone.txt ] && { echo "fixed, remove from baseline.txt:"; cat gone.txt; }
[ -s new.txt ] || { echo "no new findings"; exit 0; }
echo "new findings:"; cat new.txt; exit 1
```

처음 한 번 `--update`로 목록을 만들고 저장소에 넣습니다. 이 파일에서는 결함 일곱 개와 오탐 하나로 여덟 줄입니다. 그다음 파일 위쪽에 결함이 있는 함수를 하나 더했습니다.

```c
int last_sample(void) {
    return history[SLOTS];
}
```

```text
new findings:
sensor.c: arrayIndexOutOfBounds: Array 'history[8]' accessed at index 8, which is out of bounds.
```

새 결함 하나만 잡고 1로 끝났습니다. **줄 번호를 목록에 넣으면 안 됩니다.** 같은 변경을 줄 번호까지 비교하면 아래로 밀린 옛 경고까지 아홉 줄이 모두 새것으로 나왔습니다.

그렇다고 cppcheck에 줄 번호를 빼고 찍으라고 하면 더 나쁩니다. 처음에 그렇게 만들었더니 이 새 결함을 넣고도 `no new findings`가 나왔습니다. D1과 글자가 똑같은 메시지라 cppcheck이 하나만 찍었기 때문입니다. 그래서 스크립트는 줄 번호까지 받은 뒤에 지웁니다. **검사를 CI에 넣기 전에 결함을 하나 심어 정말 실패하는지 확인합니다.**

D2를 고치면 목록에서 지우라고 알려 줍니다.

```text
fixed, remove from baseline.txt:
sensor.c: memleak: Memory leak: buf
no new findings
```

지우지 않으면 나중에 같은 누수가 다시 생겨도 통과합니다. 목록은 줄어들기만 해야 하므로, `--update`로 늘어난 변경은 리뷰에서 까닭을 묻습니다.

이 방법에도 빈틈은 있습니다. 한 파일에서 옛 경고를 고치면서 글자가 같은 새 경고를 만들면 서로 상쇄되어 보이지 않습니다. 파일 이름이나 변수 이름을 바꾸면 옛 경고가 새것으로 나옵니다.

## CI에 넣는 순서

한꺼번에 켜지 않고, 앞 단계의 경고가 정리된 뒤에 다음으로 갑니다.

| 단계 | 넣을 것 | 실패로 칠 것 |
|---|---|---|
| 1 | `-Wall -Wextra`. 최적화를 켠 빌드로 | 새 프로젝트면 전부(`-Werror`), 오래된 것이면 고친 종류부터 `-Werror=이름` |
| 2 | cppcheck과 기준 목록 | 새로 생긴 것 |
| 3 | clang-tidy의 `bugprone-*`와 `clang-analyzer-*` | 새로 생긴 것 |
| 4 | C 코드면 GCC `-fanalyzer`를 밤 작업에 | 처음에는 보고만 |

세 도구 모두 **경고가 있어도 종료 코드는 0**이었습니다. 스크립트 없이 바로 쓸 때는 clang-tidy에 `--warnings-as-errors='*'`, cppcheck에 `--error-exitcode=1`, GCC에 `-Werror`를 줘야 CI가 멈춥니다.

`-fanalyzer`를 밤으로 보낸 까닭은 GCC 문서가 다른 경고보다 훨씬 비싸다고 적고 있어서입니다. 큰 프로젝트에서 걸리는 시간은 재지 않았습니다. 도구의 버전도 고정합니다. 새 버전은 새 검사를 들고 오므로, 아무도 코드를 고치지 않은 날에 CI가 실패할 수 있습니다.

펌웨어는 PC와 다른 옵션으로 빌드합니다. 분석할 때도 같은 매크로와 헤더 경로를 줘야 실제로 쓰는 `#ifdef` 쪽을 봅니다. clang-tidy는 CMake가 `CMAKE_EXPORT_COMPILE_COMMANDS=ON`으로 만드는 `compile_commands.json`을 `-p`로 받습니다.

## Sanitizer를 대신하지는 않습니다

| | 정적 분석 | Sanitizer |
|---|---|---|
| 보는 것 | 실행하지 않은 경로까지 | 실행한 경로만 |
| 틀린 경고 | 있음. 위의 `fatal()` | 드묾. 실제로 일어난 일을 보고함 |
| 놓치는 것 | 여러 파일에 걸친 흐름, 입력에 따라 달라지는 크기 | 테스트가 닿지 않은 코드 |

둘은 서로 빈 곳을 메웁니다. 정적 분석으로 오류 경로를, sanitizer로 테스트와 퍼저가 지나는 경로를 봅니다.

## 정리

- 분석 도구보다 `-Wall -Wextra`와 최적화 빌드가 먼저입니다.
- 도구마다 찾는 것이 달라서, 겪은 버그를 작은 파일로 만들어 비교하고 고릅니다.
- 오탐은 끄기 전에 `_Noreturn`처럼 코드에 사실을 적어 없앨 수 있는지 봅니다.
- 오래된 경고는 줄 번호를 뺀 기준 목록에 묶고 새것만 막습니다.
- 결함을 하나 심어 CI가 정말 실패하는지 확인합니다.

## 참고 자료

- [GCC 16.1: Static Analyzer Options](https://gcc.gnu.org/onlinedocs/gcc-16.1.0/gcc/Static-Analyzer-Options.html) — 비용, C 전용이라는 제한, 검사 목록
- [clang-tidy 23.1.0](https://releases.llvm.org/23.1.0/tools/clang/tools/extra/docs/clang-tidy/index.html) — 검사 고르기와 `NOLINT`
- [Cppcheck 2.23.0 manual](https://github.com/danmar/cppcheck/blob/2.23.0/man/manual.md) — `--template`과 줄 단위로 끄는 법

## 관련 항목

- [Ch 1: Sanitizer 종류 비교](/blog/tools/debugging/sanitizers/chapter01-intro) — 실행하면서 찾는 도구들
- [Ch 5: Sanitizer를 CMake와 CI에 통합](/blog/tools/debugging/sanitizers/chapter05-cmake-ci) — 같은 CI에 sanitizer job을 두는 법
- Ch 6: libFuzzer로 깨지는 입력 찾기 — 테스트가 닿지 않는 경로를 실행으로 여는 법
